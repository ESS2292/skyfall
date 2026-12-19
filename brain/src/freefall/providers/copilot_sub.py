"""GitHub Copilot subscription provider via the user's signed-in Copilot CLI.

Runs `copilot` locked down (`--available-tools ""`, no `--allow-all-tools`, silent prompt mode)
with screen JPEG attachments written to an owner-only temp directory and deleted immediately.
"""

from __future__ import annotations

import asyncio
import os
import tempfile
from pathlib import Path
from typing import AsyncIterator, Sequence

from .base import Frame, Message, ProviderError, StreamTiming, ToolSpec
from .chatgpt import _ENV_KEEP, _candidate_dirs, _path_dirs, _safe_owner, ownership_issue, trusted_executable


def find_copilot(env: dict[str, str] | None = None, home: Path | None = None) -> str | None:
    if ownership_issue():
        return None
    env = os.environ if env is None else env
    explicit = (env.get("SKYFALL_COPILOT_BIN") or "").strip()
    if explicit:
        p = os.path.expanduser(explicit)
        return trusted_executable(p) if os.path.isabs(p) else None

    dirs = list(_candidate_dirs(home or Path.home()))
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA")
        if local_app:
            dirs.insert(0, str(Path(local_app) / "Programs/Microsoft VS Code/bin/copilot-shim"))
    dirs += _path_dirs(env)

    names = ("copilot.exe", "copilot.cmd", "copilot") if os.name == "nt" else ("copilot",)
    seen: set[str] = set()
    for folder in dirs:
        if folder in seen or not os.path.isdir(folder) or not _safe_owner(Path(folder)):
            continue
        seen.add(folder)
        for name in names:
            found = trusted_executable(os.path.join(folder, name))
            if found:
                return found
    return None


def _clean_env(cli_path: str) -> dict[str, str]:
    out = {k: v for k, v in os.environ.items() if k in _ENV_KEEP or k.startswith("LC_")}
    out["PATH"] = os.pathsep.join(dict.fromkeys([os.path.dirname(cli_path), os.environ.get("PATH", "")]))
    return out


class CopilotSubscriptionProvider:
    supports_images = True
    supports_audio_in = False

    def __init__(self, model: str = "auto", *, cli_path: str | None = None):
        self.model = (model or "auto").strip()
        self.name = f"copilot-sub:{self.model}"
        self._cli_path = cli_path
        self.timing = StreamTiming()

    async def stream(
        self,
        messages: list[Message],
        *,
        images: Sequence[Frame] = (),
        tools: Sequence[ToolSpec] = (),
        max_tokens: int = 800,
    ) -> AsyncIterator[str]:
        cli = self._cli_path or find_copilot()
        if not cli:
            raise ProviderError("GitHub Copilot CLI not found. Sign in to GitHub Copilot in VS Code or run `copilot login`.")

        self.timing = StreamTiming()
        prompt_parts = []
        for m in messages:
            role = m.role.upper()
            prompt_parts.append(f"[{role}]\n{m.content}")
        full_prompt = "\n\n".join(prompt_parts)

        with tempfile.TemporaryDirectory(prefix="skyfall-copilot-") as tmp_dir:
            argv = [cli, "-p", full_prompt, "--silent", "--stream", "on", "--available-tools", ""]
            if self.model and self.model != "auto":
                argv += ["--model", self.model]
            for idx, frame in enumerate(images):
                img_path = os.path.join(tmp_dir, f"frame_{idx}.jpg")
                with open(img_path, "wb") as fh:
                    fh.write(frame.jpeg)
                argv += ["--attachment", img_path]

            creationflags = 0x08000000 if os.name == "nt" else 0
            proc = await asyncio.create_subprocess_exec(
                *argv,
                cwd=tmp_dir,
                env=_clean_env(cli),
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                creationflags=creationflags,
            )
            assert proc.stdout is not None
            try:
                saw_any = False
                while True:
                    chunk = await proc.stdout.read(256)
                    if not chunk:
                        break
                    text = chunk.decode("utf-8", "replace")
                    if text:
                        if not saw_any:
                            self.timing.mark_headers()
                            saw_any = True
                        self.timing.mark_token()
                        yield text
                rc = await proc.wait()
                if rc != 0:
                    err_txt = (await proc.stderr.read()).decode("utf-8", "replace").strip() if proc.stderr else ""
                    raise ProviderError(f"GitHub Copilot CLI exited ({rc}): {err_txt[:220]}")
                self.timing.mark_done()
            finally:
                if proc.returncode is None:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    await proc.wait()


def create(model: str, config) -> CopilotSubscriptionProvider:
    return CopilotSubscriptionProvider(model or "auto")
