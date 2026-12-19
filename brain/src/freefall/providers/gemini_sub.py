"""Google Gemini subscription provider with automatic Antigravity CLI (`agy`) routing
and official Gemini CLI (`gemini`) fallback.

Allows users with a Google account / Google AI Pro / Ultra / Workspace plan to run
Skyfall AUTOMATICALLY using their already-signed-in Antigravity CLI (`agy.exe` via
locked-down ACP stdio JSON-RPC) — falling back gracefully to the official Gemini CLI
(`gemini`) if `agy` is unavailable or signed out — with ZERO API keys.

Security guarantees:
- Strips `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and all other API keys / tokens / secrets
  from the subprocess environment so it ALWAYS uses the user's Google account
  subscription and never incurs API billing.
- Verifies binary and directory ownership via `trusted_executable` / `_safe_owner`.
- Never reads OAuth credential files or prints account emails/tokens; `agy` auth state
  comes strictly from `agy login --status` exit code.
- In `agy` mode: delegates to `AgySubscriptionProvider` (`agy acp --sandbox`, inline
  base64 images, zero tools, fail-closed on any tool or permission request).
- In `gemini` CLI fallback mode: runs in an isolated empty temp directory with
  `--skip-trust --approval-mode plan`, cleans up temp JPEG frames immediately, and
  fails closed if any tool execution is attempted.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any, AsyncIterator, Sequence

from ..commands import NORM1000, model_space
from .agy_sub import (
    AgySubscriptionProvider,
    _SECRET_ENV_RE,
    _STRIP_KEYS,
    agy_login_status,
    find_agy,
    resolve_model,
)
from .base import Frame, Message, ProviderError, StreamTiming, ToolSpec
from .chatgpt import _ENV_KEEP, _candidate_dirs, _path_dirs, _safe_owner, ownership_issue, trusted_executable

_VALID_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")


def find_gemini(env: dict[str, str] | None = None, home: Path | None = None) -> str | None:
    if ownership_issue():
        return None
    env = os.environ if env is None else env
    explicit = (env.get("SKYFALL_GEMINI_BIN") or "").strip()
    if explicit:
        p = os.path.expanduser(explicit)
        return trusted_executable(p) if os.path.isabs(p) else None

    names = ("gemini.exe", "gemini.cmd", "gemini") if os.name == "nt" else ("gemini",)
    extra_dirs: list[str] = []
    node_exe = shutil.which("node")
    if node_exe:
        extra_dirs.append(os.path.dirname(node_exe))
    seen: set[str] = set()
    for folder in [*_candidate_dirs(home or Path.home()), *extra_dirs, *_path_dirs(env)]:
        if folder in seen or not os.path.isdir(folder) or not _safe_owner(Path(folder)):
            continue
        seen.add(folder)
        for name in names:
            found = trusted_executable(os.path.join(folder, name))
            if found:
                return found
    return None


def _clean_env(cli_path: str, env: dict[str, str] | None = None) -> dict[str, str]:
    src = os.environ if env is None else env
    out = {
        k: v
        for k, v in src.items()
        if (k in _ENV_KEEP or (os.name == "nt" and k.upper() in _ENV_KEEP) or k.startswith("LC_"))
        and k.upper() not in _STRIP_KEYS
        and not _SECRET_ENV_RE.search(k)
    }
    out["PATH"] = os.pathsep.join(
        dict.fromkeys([os.path.dirname(cli_path), src.get("PATH", "")])
    )
    for key in _STRIP_KEYS:
        out.pop(key, None)
    return out


def is_agy_authenticated(
    agy_path: str | None = None,
    *,
    env: dict[str, str] | None = None,
    home: Path | None = None,
    use_cache: bool = True,
) -> bool:
    """True when a trusted `agy` CLI is installed and `agy login --status` reports signed-in."""
    exe = agy_path or find_agy(env=env, home=home)
    if not exe:
        return False
    return agy_login_status(exe, use_cache=use_cache and env is None and home is None) == "signed-in"


def _gemini_cli_has_oauth(home: Path | None = None) -> bool:
    gdir = (home or Path.home()) / ".gemini"
    return (gdir / "oauth_creds.json").is_file() or (gdir / "google_accounts.json").is_file()


def check_health(
    *,
    backend: str = "auto",
    env: dict[str, str] | None = None,
    home: Path | None = None,
    use_cache: bool = False,
) -> dict[str, Any]:
    """Check Google / Gemini subscription connection status without reading secrets."""
    mode = (backend or "auto").strip().lower()
    agy_bin: str | None = None
    agy_state = "missing"
    if mode in ("auto", "agy"):
        agy_bin = find_agy(env=env, home=home)
        if agy_bin:
            agy_state = agy_login_status(agy_bin, use_cache=use_cache and env is None and home is None)
            if agy_state == "signed-in":
                return {
                    "connected": True,
                    "backend": "agy",
                    "binary": agy_bin,
                    "status": "signed-in",
                }
        if mode == "agy":
            return {
                "connected": False,
                "backend": "agy" if agy_bin else None,
                "binary": agy_bin,
                "status": agy_state,
            }

    gem_bin: str | None = None
    if mode in ("auto", "gemini"):
        gem_bin = find_gemini(env=env, home=home)
        if gem_bin and _gemini_cli_has_oauth(home):
            return {
                "connected": True,
                "backend": "gemini",
                "binary": gem_bin,
                "status": "signed-in",
            }

    if agy_bin:
        return {"connected": False, "backend": "agy", "binary": agy_bin, "status": agy_state}
    if gem_bin:
        return {"connected": False, "backend": "gemini", "binary": gem_bin, "status": "signed-out"}
    return {"connected": False, "backend": None, "binary": None, "status": "missing"}


def _resolve_argv(cli_path: str, cli_args: list[str]) -> list[str]:
    """Avoid cmd.exe shell parsing on Windows `.cmd` shims when Node + entry script exist."""
    if os.name == "nt" and cli_path.lower().endswith((".cmd", ".bat")):
        cli_dir = Path(cli_path).parent
        entry_candidates = [
            cli_dir / "node_modules" / "@google" / "gemini-cli" / "dist" / "index.js",
            cli_dir / "node_modules" / "@google" / "gemini-cli" / "bundle" / "gemini.js",
        ]
        node_bin = cli_dir / "node.exe"
        node_exe = str(node_bin) if node_bin.is_file() else shutil.which("node")
        if node_exe:
            for entry in entry_candidates:
                if entry.is_file():
                    return [node_exe, str(entry), *cli_args]
        return ["cmd.exe", "/d", "/s", "/c", cli_path, *cli_args]
    return [cli_path, *cli_args]


def parse_stream_json_line(line: str) -> tuple[str, str | dict | None]:
    """Parse one JSONL event from `gemini --output-format stream-json`.

    Returns `(kind, payload)` where `kind` is one of:
    - `"delta"`: incremental assistant text chunk
    - `"assistant"`: non-delta assistant text message
    - `"result"`: final result dict
    - `"error"`: error message string
    - `"tool_use"`: unexpected tool attempt (fail closed)
    - `"ignore"`: metadata (`init`, user echo, blank/malformed)
    """
    raw = (line or "").strip()
    if not raw or not raw.startswith("{"):
        return ("ignore", None)
    try:
        ev = json.loads(raw)
    except json.JSONDecodeError:
        return ("ignore", None)
    if not isinstance(ev, dict):
        return ("ignore", None)
    kind = ev.get("type")
    if kind == "message" and ev.get("role") == "assistant":
        content = ev.get("content")
        if isinstance(content, str) and content:
            return ("delta" if ev.get("delta") else "assistant", content)
    elif kind == "result":
        return ("result", ev)
    elif kind == "error":
        msg = ev.get("message") or ev.get("error") or "Gemini subscription error"
        return ("error", str(msg))
    elif kind == "tool_use":
        return ("tool_use", str(ev.get("tool_name") or ev.get("name") or "tool"))
    return ("ignore", None)


class GeminiSubscriptionProvider:
    supports_images = True
    supports_audio_in = False
    coordinate_space = NORM1000

    def __init__(
        self,
        model: str = "auto",
        *,
        cli_path: str | None = None,
        prefer_agy: bool = True,
        vendor: str = "gemini-sub",
    ):
        self.model = (model or "auto").strip()
        if not _VALID_MODEL_RE.match(self.model):
            raise ProviderError(f"Invalid Google Gemini model name: {self.model[:64]!r}")
        self.vendor = (vendor or "gemini-sub").strip().lower()
        self.name = f"{self.vendor}:{self.model}"
        self.coordinate_space = model_space(resolve_model(self.model))
        self._cli_path = cli_path
        self._prefer_agy = prefer_agy
        self.timing = StreamTiming()

    def _should_use_agy(self) -> bool:
        env_backend = (os.environ.get("SKYFALL_GEMINI_BACKEND") or "").strip().lower()
        if env_backend == "gemini":
            return False
        if env_backend == "agy":
            return True
        return self._prefer_agy

    def health(self) -> dict[str, Any]:
        """Return structured health/connection status for this provider."""
        env_backend = (os.environ.get("SKYFALL_GEMINI_BACKEND") or "").strip().lower()
        mode = env_backend if env_backend in ("auto", "agy", "gemini") else ("auto" if self._prefer_agy else "gemini")
        return check_health(backend=mode)

    async def stream(
        self,
        messages: list[Message],
        *,
        images: Sequence[Frame] = (),
        tools: Sequence[ToolSpec] = (),
        max_tokens: int = 800,
    ) -> AsyncIterator[str]:
        if self._should_use_agy() and not self._cli_path:
            agy_bin = find_agy()
            if agy_bin and await asyncio.to_thread(agy_login_status, agy_bin) == "signed-in":
                agy_model = resolve_model(self.model)
                sub = AgySubscriptionProvider(agy_model, cli_path=agy_bin)
                self.coordinate_space = sub.coordinate_space
                try:
                    async for chunk in sub.stream(messages, images=images, tools=tools, max_tokens=max_tokens):
                        self.timing = sub.timing
                        yield chunk
                finally:
                    self.timing = sub.timing
                return
            if (os.environ.get("SKYFALL_GEMINI_BACKEND") or "").strip().lower() == "agy":
                if not agy_bin:
                    raise ProviderError(
                        "Antigravity CLI (`agy`) not found. Install Antigravity CLI or check SKYFALL_AGY_BIN."
                    )
                raise ProviderError(
                    "Antigravity CLI (`agy`) is not signed in. Run `agy login` to connect your Google account."
                )

        cli = self._cli_path or find_gemini()
        if not cli:
            if find_agy():
                raise ProviderError(
                    "Antigravity CLI (`agy`) is installed but not signed in. Run `agy login` to connect your Google account."
                )
            raise ProviderError(
                "Google Gemini CLI not found. Sign in with Antigravity CLI (`agy`) or click 'Sign In' on the Google Gemini card in Your AI."
            )

        self.timing = StreamTiming()
        prompt_parts = []
        for m in messages:
            prompt_parts.append(f"[{m.role.upper()}]\n{m.content}")
        stdin_text = "\n\n".join(prompt_parts)

        with tempfile.TemporaryDirectory(prefix="skyfall-gemini-", ignore_cleanup_errors=True) as tmp_dir:
            attach_refs = []
            frame_paths: list[str] = []
            proc: asyncio.subprocess.Process | None = None
            try:
                for idx, frame in enumerate(images):
                    fname = f"frame_{idx}.jpg"
                    fpath = os.path.join(tmp_dir, fname)
                    fd = os.open(fpath, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                    with os.fdopen(fd, "wb") as fh:
                        fh.write(frame.jpeg)
                    frame_paths.append(fpath)
                    attach_refs.append(f"@{fname}")

                short_prompt = " ".join([*attach_refs, "Follow the instructions and context provided on stdin."]).strip()
                cli_args = [
                    "-p",
                    short_prompt,
                    "--output-format",
                    "stream-json",
                    "--skip-trust",
                    "--approval-mode",
                    "plan",
                ]
                if self.model and self.model != "auto":
                    cli_args += ["-m", self.model]

                argv = _resolve_argv(cli, cli_args)
                creationflags = 0x08000000 if os.name == "nt" else 0
                proc = await asyncio.create_subprocess_exec(
                    *argv,
                    cwd=tmp_dir,
                    env=_clean_env(cli),
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.PIPE,
                    limit=32 * 1024 * 1024,
                    creationflags=creationflags,
                )
                assert proc.stdin is not None and proc.stdout is not None
                proc.stdin.write(stdin_text.encode("utf-8"))
                await proc.stdin.drain()
                proc.stdin.close()

                yielded_delta = False
                fallback_text = ""
                async for raw_line in proc.stdout:
                    kind, payload = parse_stream_json_line(raw_line.decode("utf-8", "replace"))
                    if kind == "delta" and isinstance(payload, str):
                        if not yielded_delta:
                            self.timing.mark_headers()
                            yielded_delta = True
                        self.timing.mark_token()
                        yield payload
                    elif kind == "assistant" and isinstance(payload, str) and not yielded_delta:
                        fallback_text += payload
                    elif kind == "tool_use":
                        raise ProviderError(
                            f"Gemini CLI attempted an unauthorized tool call ({payload}); stopped for safety."
                        )
                    elif kind == "error":
                        raise ProviderError(f"Google Gemini plan error: {payload}")
                    elif kind == "result" and isinstance(payload, dict):
                        if payload.get("status") == "error":
                            raise ProviderError(
                                f"Google Gemini plan error: {payload.get('error') or 'sign in required'}"
                            )
                        stats = payload.get("stats") or {}
                        self.timing.input_tokens = stats.get("input_tokens")
                        self.timing.output_tokens = stats.get("output_tokens")
                        if not yielded_delta and fallback_text:
                            self.timing.mark_headers()
                            self.timing.mark_token()
                            yield fallback_text
                        self.timing.mark_done()
                        return

                rc = await proc.wait()
                if rc != 0:
                    err_txt = (await proc.stderr.read()).decode("utf-8", "replace").strip() if proc.stderr else ""
                    raise ProviderError(f"Google Gemini CLI exited ({rc}): {err_txt[:220]}")
                if not yielded_delta and fallback_text:
                    self.timing.mark_headers()
                    self.timing.mark_token()
                    yield fallback_text
                self.timing.mark_done()
            finally:
                if proc is not None and proc.returncode is None:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    await proc.wait()
                for fpath in frame_paths:
                    try:
                        os.unlink(fpath)
                    except OSError:
                        pass


def create(model: str, config, *, vendor: str = "gemini-sub") -> GeminiSubscriptionProvider:
    return GeminiSubscriptionProvider(model or "auto", vendor=vendor or "gemini-sub")
