"""Antigravity CLI (`agy`) subscription provider via locked-down ACP stdio JSON-RPC.

Allows users with a Google / Antigravity account (`agy login`) to run Skyfall
using their existing Google subscription with zero API keys and zero API billing.

Security guarantees:
- Discovers `agy` only in trusted, owner-verified directories (`%LOCALAPPDATA%\\agy\\bin`,
  candidate dirs, absolute PATH entries) or an absolute `SKYFALL_AGY_BIN` override.
- Strips `GEMINI_API_KEY`, `GOOGLE_API_KEY`, and all other API keys / tokens / secrets
  from the subprocess environment (strict allowlist + explicit key stripping).
- Never reads OAuth credential files and never logs or returns user email / token data.
- Runs `agy acp --sandbox --disable-telemetry --include-default-customizations=false`
  in a fresh isolated empty temp directory with `clientCapabilities: {}`, `mcpServers: []`,
  and `modeId: "default"`.
- Passes screen JPEG frames inline as base64 in `session/prompt` (zero frames written
  to disk, zero tools needed).
- Fails closed immediately if the server requests permission (`session/request_permission`),
  sends any client-capability RPC request, or emits any `tool_call` update.
- Uses `CREATE_NO_WINDOW` (`0x08000000`) on Windows so zero console windows flash.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import tempfile
import time
from collections import deque
from pathlib import Path
from typing import Any, AsyncIterator, Callable, Sequence

from .. import __version__
from ..commands import model_space
from .base import Frame, Message, ProviderError, StreamTiming, ToolSpec
from .chatgpt import _ENV_KEEP, _candidate_dirs, _path_dirs, _safe_owner, ownership_issue, trusted_executable

DEFAULT_MODEL = "gemini-4-hydrogen-low"

# Recommended models available on Antigravity Google plans (`agy models`).
RECOMMENDED_MODELS: tuple[str, ...] = (
    "gemini-4-hydrogen-low",
    "gemini-4-hydrogen-medium",
    "gemini-4-carbon-medium",
    "gemini-4-neon-medium",
    "gemini-4-neon-high",
)

# Friendly and legacy Gemini aliases mapped to Antigravity model slugs.
MODEL_ALIASES: dict[str, str] = {
    "": DEFAULT_MODEL,
    "auto": DEFAULT_MODEL,
    "default": DEFAULT_MODEL,
    "fast": "gemini-4-hydrogen-low",
    "flash": "gemini-4-hydrogen-low",
    "hydrogen": "gemini-4-hydrogen-low",
    "gemini-2.5-flash": "gemini-4-hydrogen-low",
    "gemini-2.5-flash-lite": "gemini-4-hydrogen-low",
    "gemini-3.5-flash": "gemini-4-hydrogen-low",
    "gemini-3.5-flash-lite": "gemini-4-hydrogen-low",
    "gemini-3.8-flash": "gemini-4-hydrogen-low",
    "gemini-3.1-flash-lite": "gemini-4-hydrogen-low",
    "gemini-4-hydrogen": "gemini-4-hydrogen-low",
    "balanced": "gemini-4-carbon-medium",
    "carbon": "gemini-4-carbon-medium",
    "gemini-4-carbon": "gemini-4-carbon-low",
    "pro": "gemini-4-carbon-medium",
    "gemini-2.5-pro": "gemini-4-carbon-medium",
    "gemini-3-pro": "gemini-4-carbon-medium",
    "gemini-3.1-pro": "gemini-4-carbon-medium",
    "smart": "gemini-4-neon-medium",
    "neon": "gemini-4-neon-medium",
    "gemini-4-neon": "gemini-4-neon-low",
    "helium": "gemini-helium-low",
    "gemini-helium": "gemini-helium-low",
}

_STRIP_KEYS = frozenset(
    {
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "GOOGLE_GENAI_USE_VERTEXAI",
        "GOOGLE_CLOUD_PROJECT",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "ANTHROPIC_API_KEY",
        "CLAUDE_API_KEY",
        "OPENAI_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
        "AGY_API_KEY",
        "ANTIGRAVITY_API_KEY",
    }
)
_SECRET_ENV_RE = re.compile(r"(?:_API_KEY|_TOKEN|_SECRET)$", re.IGNORECASE)
_VALID_MODEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$")

_NO_TOOLS_PREAMBLE = (
    "IMPORTANT: Do not invoke any CLI, shell, file, web, or MCP tools. "
    "Reply directly with plain text only, following the instructions below.\n\n"
)

SIGN_IN_HINT = "Click 'Sign In' on the Google Gemini card in Your AI or run `agy login`."
INSTALL_HINT = (
    "Antigravity CLI (`agy`) not found. Install Antigravity CLI and run `agy login`, "
    "or set SKYFALL_AGY_BIN to its absolute path."
)

# Short-lived positive status cache so `gemini-sub:` does not re-spawn `agy login --status`
# on every single turn. Signed-out results are never cached so login takes effect immediately.
_STATUS_CACHE: dict[str, tuple[float, str]] = {}
_STATUS_CACHE_TTL_S = 60.0


def resolve_model(model: str) -> str:
    """Resolve empty, `auto`, or legacy Gemini names to an Antigravity model slug."""
    raw = (model or "").strip()
    resolved = MODEL_ALIASES.get(raw.lower(), raw)
    if not _VALID_MODEL_RE.match(resolved):
        raise ProviderError(f"Invalid Antigravity model name: {resolved[:64]!r}")
    return resolved


def _agy_candidate_dirs(env: dict[str, str], home: Path) -> list[str]:
    dirs: list[str] = []
    if os.name == "nt":
        local_app = (env.get("LOCALAPPDATA") or "").strip()
        if local_app:
            dirs.append(str(Path(local_app) / "agy" / "bin"))
        dirs.append(str(home / "AppData" / "Local" / "agy" / "bin"))
    dirs.extend(_candidate_dirs(home))
    return dirs


def find_agy(env: dict[str, str] | None = None, home: Path | None = None) -> str | None:
    """Return trusted absolute path to `agy` CLI, or None. Checks ownership strictly."""
    if ownership_issue():
        return None
    env = os.environ if env is None else env
    explicit = (env.get("SKYFALL_AGY_BIN") or "").strip()
    if explicit:
        p = os.path.expanduser(explicit)
        return trusted_executable(p) if os.path.isabs(p) else None

    names = ("agy.exe", "agy.cmd", "agy") if os.name == "nt" else ("agy",)
    seen: set[str] = set()
    for folder in [*_agy_candidate_dirs(env, home or Path.home()), *_path_dirs(env)]:
        if folder in seen or not os.path.isdir(folder) or not _safe_owner(Path(folder)):
            continue
        seen.add(folder)
        for name in names:
            found = trusted_executable(os.path.join(folder, name))
            if found:
                return found
    return None


def _clean_env(cli_path: str, env: dict[str, str] | None = None, home: Path | None = None) -> dict[str, str]:
    """Build a trimmed subprocess environment with ZERO API keys or secrets."""
    src = os.environ if env is None else env
    out = {
        k: v
        for k, v in src.items()
        if (k in _ENV_KEEP or (os.name == "nt" and k.upper() in _ENV_KEEP) or k.startswith("LC_"))
        and k.upper() not in _STRIP_KEYS
        and not _SECRET_ENV_RE.search(k)
    }
    folders: list[str] = [
        os.path.dirname(cli_path),
        os.path.dirname(os.path.realpath(cli_path)),
        *_agy_candidate_dirs(src, home or Path.home()),
    ]
    if os.name == "nt":
        sys_root = (src.get("SystemRoot") or src.get("SYSTEMROOT") or src.get("WINDIR") or "").strip()
        if sys_root:
            folders.extend([os.path.join(sys_root, "System32"), sys_root])
    else:
        folders.extend(["/usr/bin", "/bin", "/usr/sbin", "/sbin"])

    safe_path: list[str] = []
    for folder in folders:
        if folder and folder not in safe_path and os.path.isdir(folder) and _safe_owner(Path(folder)):
            safe_path.append(folder)
    out["PATH"] = os.pathsep.join(safe_path)
    return out


def acp_argv(cli_path: str) -> list[str]:
    """Locked-down documented Antigravity ACP command line."""
    return [
        cli_path,
        "acp",
        "--sandbox",
        "--disable-telemetry",
        "--include-default-customizations=false",
    ]


def _run_status(argv: list[str], env: dict[str, str], timeout: float = 5.0) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(
            argv,
            capture_output=True,
            text=True,
            timeout=timeout,
            stdin=subprocess.DEVNULL,
            env=env,
            cwd=str(Path.home()),
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
    except (OSError, subprocess.SubprocessError):
        return None


def agy_login_status(
    cli_path: str,
    *,
    run: Callable[..., Any] | None = None,
    use_cache: bool = True,
) -> str:
    """Return `"signed-in"`, `"signed-out"`, or `"unknown"` via `agy login --status`.

    Never reads credential files and never returns or logs the user's email/stdout.
    """
    now = time.monotonic()
    if use_cache and run is None:
        cached = _STATUS_CACHE.get(cli_path)
        if cached is not None and (now - cached[0]) < _STATUS_CACHE_TTL_S:
            return cached[1]

    runner = run or _run_status
    env = _clean_env(cli_path)
    proc = runner([cli_path, "login", "--status"], env=env) if run is None else runner([cli_path, "login", "--status"])
    if proc is None:
        return "unknown"
    text = f"{proc.stdout or ''}\n{proc.stderr or ''}".lower()
    if proc.returncode == 0 and "signed in" in text:
        if use_cache and run is None:
            _STATUS_CACHE[cli_path] = (now, "signed-in")
        return "signed-in"
    if proc.returncode != 0 or "not signed in" in text or "signed out" in text:
        _STATUS_CACHE.pop(cli_path, None)
        return "signed-out"
    return "unknown"


def build_acp_prompt(messages: Sequence[Message], images: Sequence[Frame]) -> list[dict[str, Any]]:
    """Build ACP `session/prompt` content blocks with inline base64 JPEG frames."""
    blocks: list[dict[str, Any]] = []
    for frame in images:
        blocks.append(
            {
                "type": "image",
                "mimeType": frame.mime,
                "data": frame.b64(),
            }
        )
    parts: list[str] = []
    for m in messages:
        if not m.content:
            continue
        parts.append(f"[{m.role.upper()}]\n{m.content}")
    body = "\n\n".join(parts) or "Inspect the screen."
    blocks.append({"type": "text", "text": _NO_TOOLS_PREAMBLE + body})
    return blocks


def parse_acp_message(msg: dict[str, Any], expected_session_id: str | None = None) -> tuple[str, Any]:
    """Classify one decoded JSON-RPC 2.0 object from `agy acp`.

    Returns `(kind, payload)` where `kind` is one of:
    - `"response"`: JSON-RPC response dict (has `id`, no `method`)
    - `"permission_request"`: server `session/request_permission` request (fail closed)
    - `"client_request"`: any other server->client RPC request (fail closed)
    - `"text_delta"`: incremental assistant text chunk from `agent_message_chunk`
    - `"tool_call"`: unauthorized `tool_call` / `tool_call_update` notification (fail closed)
    - `"ignore"`: thoughts, mode/command metadata, or updates for another session
    """
    if not isinstance(msg, dict):
        return ("ignore", None)
    method = msg.get("method")
    has_id = "id" in msg and msg["id"] is not None

    if method is None:
        if has_id:
            return ("response", msg)
        return ("ignore", None)

    if has_id:
        if method == "session/request_permission":
            return ("permission_request", msg)
        return ("client_request", msg)

    if method != "session/update":
        return ("ignore", None)

    params = msg.get("params")
    if not isinstance(params, dict):
        return ("ignore", None)
    if expected_session_id is not None:
        sid = params.get("sessionId")
        if sid is not None and sid != expected_session_id:
            return ("ignore", None)

    update = params.get("update")
    if not isinstance(update, dict):
        return ("ignore", None)
    update_kind = update.get("sessionUpdate")

    if update_kind == "agent_message_chunk":
        content = update.get("content")
        if isinstance(content, dict) and content.get("type") == "text":
            text = content.get("text")
            if isinstance(text, str) and text:
                return ("text_delta", text)
        return ("ignore", None)

    if update_kind in ("tool_call", "tool_call_update"):
        name = update.get("title") or update.get("toolCallId") or "tool"
        return ("tool_call", str(name))

    # Intentionally ignore `agent_thought_chunk`, `available_commands_update`, etc.
    return ("ignore", None)


def _format_rpc_error(err: Any, cli_path: str) -> ProviderError:
    if isinstance(err, dict):
        code = err.get("code")
        msg = str(err.get("message") or "unknown error").strip()
    else:
        code = None
        msg = str(err or "unknown error").strip()
    low = msg.lower()
    if code == -32000 or "authentication required" in low or "not signed in" in low or "unauthenticated" in low:
        _STATUS_CACHE.pop(cli_path, None)
        return ProviderError(f"Antigravity CLI is not signed in. {SIGN_IN_HINT}")
    return ProviderError(f"Antigravity plan error: {msg[:240]}")


class AgySubscriptionProvider:
    """Google / Antigravity subscription provider backed by locked-down `agy acp`."""

    supports_images = True
    supports_audio_in = False

    def __init__(self, model: str = DEFAULT_MODEL, *, cli_path: str | None = None):
        self.model = resolve_model(model)
        self.name = f"agy:{self.model}"
        self.coordinate_space = model_space(self.model)
        self._cli_path = cli_path
        self.timing = StreamTiming()

    def health(self, *, use_cache: bool = False) -> dict[str, Any]:
        """Check whether `agy` is installed and authenticated without reading secrets."""
        cli = self._cli_path or find_agy()
        if not cli:
            return {"connected": False, "backend": None, "binary": None, "status": "missing"}
        status = agy_login_status(cli, use_cache=use_cache)
        return {
            "connected": status == "signed-in",
            "backend": "agy",
            "binary": cli,
            "status": status,
        }

    async def stream(
        self,
        messages: list[Message],
        *,
        images: Sequence[Frame] = (),
        tools: Sequence[ToolSpec] = (),
        max_tokens: int = 800,
    ) -> AsyncIterator[str]:
        cli = self._cli_path or find_agy()
        if not cli:
            raise ProviderError(INSTALL_HINT)

        self.timing = StreamTiming()
        prompt_blocks = build_acp_prompt(messages, images)
        argv = acp_argv(cli)

        with tempfile.TemporaryDirectory(prefix="skyfall-agy-", ignore_cleanup_errors=True) as tmp_dir:
            creationflags = 0x08000000 if os.name == "nt" else 0
            try:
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
            except OSError as exc:
                raise ProviderError(f"Could not start Antigravity CLI ({exc.strerror or exc})") from exc

            assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None
            err_lines: deque[str] = deque(maxlen=20)

            async def _drain_stderr() -> None:
                assert proc.stderr is not None
                while raw := await proc.stderr.readline():
                    err_lines.append(raw.decode("utf-8", "replace").rstrip())

            def _stderr_tail() -> str:
                return " | ".join(list(err_lines)[-3:])[-300:]

            async def _send(payload: dict[str, Any]) -> None:
                if proc.stdin is None or proc.stdin.is_closing():
                    raise ProviderError("Antigravity CLI closed its input pipe.")
                line = json.dumps(payload, separators=(",", ":")) + "\n"
                proc.stdin.write(line.encode("utf-8"))
                try:
                    await proc.stdin.drain()
                except (BrokenPipeError, ConnectionResetError) as exc:
                    tail = _stderr_tail()
                    raise ProviderError(
                        "Antigravity CLI stopped unexpectedly" + (f": {tail}" if tail else ".")
                    ) from exc

            async def _recv(timeout: float) -> dict[str, Any] | None:
                assert proc.stdout is not None
                async with asyncio.timeout(timeout):
                    while True:
                        try:
                            raw = await proc.stdout.readline()
                        except (ValueError, asyncio.LimitOverrunError):
                            continue
                        if not raw:
                            return None
                        text = raw.decode("utf-8", "replace").strip()
                        if not text or not text.startswith("{"):
                            continue
                        try:
                            obj = json.loads(text)
                        except json.JSONDecodeError:
                            continue
                        if isinstance(obj, dict):
                            return obj

            async def _send_best_effort(payload: dict[str, Any]) -> None:
                try:
                    if proc.stdin is not None and not proc.stdin.is_closing():
                        proc.stdin.write((json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8"))
                        await proc.stdin.drain()
                except (OSError, BrokenPipeError, ConnectionResetError):
                    pass

            async def _handle_unexpected_request(kind: str, req: dict[str, Any], sid: str | None) -> None:
                req_id = req.get("id")
                if kind == "permission_request":
                    await _send_best_effort(
                        {
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "result": {"outcome": {"outcome": "cancelled"}},
                        }
                    )
                    if sid:
                        await _send_best_effort(
                            {"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": sid}}
                        )
                    raise ProviderError(
                        "Antigravity CLI requested unauthorized tool permission; stopped for safety."
                    )
                await _send_best_effort(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "error": {"code": -32601, "message": "Client capabilities disabled by Skyfall"},
                    }
                )
                if sid:
                    await _send_best_effort(
                        {"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": sid}}
                    )
                method = req.get("method") or "unknown"
                raise ProviderError(
                    f"Antigravity CLI attempted an unauthorized client request ({method}); stopped for safety."
                )

            req_seq = 0

            async def _rpc(method: str, params: dict[str, Any], timeout: float, sid: str | None = None) -> dict[str, Any]:
                nonlocal req_seq
                req_seq += 1
                rid = req_seq
                await _send({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
                try:
                    while True:
                        msg = await _recv(timeout)
                        if msg is None:
                            tail = _stderr_tail()
                            raise ProviderError(
                                f"Antigravity CLI exited during {method}" + (f": {tail}" if tail else ".")
                            )
                        kind, payload = parse_acp_message(msg, sid)
                        if kind in ("permission_request", "client_request"):
                            await _handle_unexpected_request(kind, payload, sid)
                        if kind == "tool_call":
                            if sid:
                                await _send_best_effort(
                                    {"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": sid}}
                                )
                            raise ProviderError(
                                f"Antigravity CLI attempted an unauthorized tool call ({payload}); stopped for safety."
                            )
                        if kind == "response" and payload.get("id") == rid:
                            if "error" in payload:
                                raise _format_rpc_error(payload["error"], cli)
                            res = payload.get("result")
                            return res if isinstance(res, dict) else {}
                except TimeoutError as exc:
                    raise ProviderError(f"Antigravity CLI timed out during {method} ({timeout:.0f}s).") from exc

            err_task = asyncio.create_task(_drain_stderr())
            sid: str | None = None
            turn_finished = False
            try:
                await _rpc(
                    "initialize",
                    {
                        "protocolVersion": 1,
                        "clientCapabilities": {},
                        "clientInfo": {"name": "skyfall", "version": __version__},
                    },
                    timeout=20.0,
                )
                session_res = await _rpc(
                    "session/new",
                    {"cwd": tmp_dir, "mcpServers": []},
                    timeout=30.0,
                )
                sid = str(session_res.get("sessionId") or "").strip()
                if not sid:
                    raise ProviderError("Antigravity CLI did not return a sessionId.")

                try:
                    await _rpc("session/set_model", {"sessionId": sid, "modelId": self.model}, timeout=15.0, sid=sid)
                except ProviderError as exc:
                    if self.model != DEFAULT_MODEL and "model" in str(exc).lower() and "not signed in" not in str(exc).lower():
                        await _rpc("session/set_model", {"sessionId": sid, "modelId": DEFAULT_MODEL}, timeout=15.0, sid=sid)
                    else:
                        raise
                await _rpc("session/set_mode", {"sessionId": sid, "modeId": "default"}, timeout=15.0, sid=sid)

                req_seq += 1
                prompt_id = req_seq
                await _send(
                    {
                        "jsonrpc": "2.0",
                        "id": prompt_id,
                        "method": "session/prompt",
                        "params": {"sessionId": sid, "prompt": prompt_blocks},
                    }
                )

                yielded_any = False
                while True:
                    try:
                        msg = await _recv(120.0)
                    except TimeoutError as exc:
                        raise ProviderError("Antigravity CLI timed out waiting for model response.") from exc
                    if msg is None:
                        tail = _stderr_tail()
                        raise ProviderError(
                            "Antigravity CLI exited before completing the turn" + (f": {tail}" if tail else ".")
                        )

                    kind, payload = parse_acp_message(msg, sid)
                    if kind == "text_delta" and isinstance(payload, str):
                        if not yielded_any:
                            self.timing.mark_headers()
                            yielded_any = True
                        self.timing.mark_token()
                        yield payload
                    elif kind in ("permission_request", "client_request"):
                        await _handle_unexpected_request(kind, payload, sid)
                    elif kind == "tool_call":
                        await _send_best_effort(
                            {"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": sid}}
                        )
                        raise ProviderError(
                            f"Antigravity CLI attempted an unauthorized tool call ({payload}); stopped for safety."
                        )
                    elif kind == "response" and payload.get("id") == prompt_id:
                        if "error" in payload:
                            raise _format_rpc_error(payload["error"], cli)
                        result = payload.get("result") or {}
                        usage = result.get("usage") if isinstance(result, dict) else None
                        if isinstance(usage, dict):
                            self.timing.input_tokens = usage.get("inputTokens")
                            self.timing.output_tokens = usage.get("outputTokens")
                        stop_reason = result.get("stopReason") if isinstance(result, dict) else None
                        if stop_reason == "max_tokens":
                            self.timing.truncated = True
                        elif stop_reason == "refusal" and not yielded_any:
                            raise ProviderError("Antigravity model refused the request.")
                        self.timing.mark_done()
                        turn_finished = True
                        return
            finally:
                if sid and proc.returncode is None:
                    if not turn_finished:
                        await _send_best_effort(
                            {"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": sid}}
                        )
                    req_seq += 1
                    await _send_best_effort(
                        {
                            "jsonrpc": "2.0",
                            "id": req_seq,
                            "method": "session/close",
                            "params": {"sessionId": sid},
                        }
                    )
                if proc.stdin is not None and not proc.stdin.is_closing():
                    try:
                        proc.stdin.close()
                    except OSError:
                        pass
                if proc.returncode is None:
                    try:
                        async with asyncio.timeout(2.0):
                            await proc.wait()
                    except (TimeoutError, ProcessLookupError, OSError):
                        try:
                            proc.kill()
                            await proc.wait()
                        except ProcessLookupError:
                            pass
                err_task.cancel()
                try:
                    await err_task
                except asyncio.CancelledError:
                    pass


def create(model: str, config) -> AgySubscriptionProvider:
    return AgySubscriptionProvider(model or DEFAULT_MODEL)
