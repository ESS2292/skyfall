"""Claude Pro / Max subscription provider via the user's signed-in Claude Code CLI.

Runs `claude` completely locked down:
- `--tools ""` (zero file/shell/web tools)
- `--strict-mcp-config --mcp-config '{"mcpServers":{}}'` (zero MCP servers)
- `--setting-sources local` in an isolated empty temp directory (zero hooks/project settings)
- `--no-session-persistence` (ephemeral, nothing written to history)
- Strips `ANTHROPIC_API_KEY` from the subprocess env so it ALWAYS uses the user's
  existing Claude.ai subscription (`claude auth login`) and never incurs separate API billing.
"""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
from pathlib import Path
from typing import AsyncIterator, Sequence

from .base import Frame, Message, ProviderError, StreamTiming, ToolSpec
from .chatgpt import _ENV_KEEP, _candidate_dirs, _path_dirs, _safe_owner, ownership_issue, trusted_executable

_EMPTY_MCP = '{"mcpServers":{}}'


def find_claude(env: dict[str, str] | None = None, home: Path | None = None) -> str | None:
    if ownership_issue():
        return None
    env = os.environ if env is None else env
    explicit = (env.get("SKYFALL_CLAUDE_BIN") or "").strip()
    if explicit:
        p = os.path.expanduser(explicit)
        return trusted_executable(p) if os.path.isabs(p) else None
    names = ("claude.exe", "claude.cmd", "claude") if os.name == "nt" else ("claude",)
    seen: set[str] = set()
    for folder in [*_candidate_dirs(home or Path.home()), *_path_dirs(env)]:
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
    out["PATH"] = os.pathsep.join(
        dict.fromkeys([os.path.dirname(cli_path), os.environ.get("PATH", "")])
    )
    # Explicitly ensure API keys are never passed so Claude always uses the Claude.ai subscription.
    out.pop("ANTHROPIC_API_KEY", None)
    out.pop("CLAUDE_API_KEY", None)
    return out


def build_stream_message(messages: list[Message], images: Sequence[Frame]) -> dict:
    """Build one Anthropic stream-json user envelope with optional JPEG images."""
    parts: list[dict] = []
    for f in images:
        parts.append(
            {
                "type": "image",
                "source": {"type": "base64", "media_type": f.mime, "data": f.b64()},
            }
        )
    user_chunks = []
    for m in messages:
        if m.role == "system":
            continue
        prefix = "Assistant: " if m.role == "assistant" else ""
        user_chunks.append(prefix + m.content)
    parts.append({"type": "text", "text": "\n\n".join(user_chunks) or "Inspect the screen."})
    return {"type": "user", "message": {"role": "user", "content": parts}}


class ClaudeSubscriptionProvider:
    supports_images = True
    supports_audio_in = False

    def __init__(self, model: str = "haiku", *, cli_path: str | None = None):
        self.model = (model or "haiku").strip()
        self.name = f"claude-sub:{self.model}"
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
        cli = self._cli_path or find_claude()
        if not cli:
            raise ProviderError(
                "Claude CLI not found. Install Claude Code and click 'Sign in with Claude' in Your AI."
            )

        self.timing = StreamTiming()
        system_prompt = "\n\n".join(m.content for m in messages if m.role == "system").strip()
        payload = json.dumps(build_stream_message(messages, images)) + "\n"

        argv = [
            cli,
            "--print",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--tools",
            "",
            "--strict-mcp-config",
            "--mcp-config",
            _EMPTY_MCP,
            "--setting-sources",
            "local",
            "--no-session-persistence",
            "--model",
            self.model,
        ]
        if system_prompt:
            argv += ["--system-prompt", system_prompt]

        with tempfile.TemporaryDirectory(prefix="skyfall-claude-") as empty_cwd:
            creationflags = getattr(asyncio.subprocess, "CREATE_NO_WINDOW", 0) or (0x08000000 if os.name == "nt" else 0)
            proc = await asyncio.create_subprocess_exec(
                *argv,
                cwd=empty_cwd,
                env=_clean_env(cli),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                creationflags=creationflags,
            )
            assert proc.stdin is not None and proc.stdout is not None
            try:
                proc.stdin.write(payload.encode("utf-8"))
                await proc.stdin.drain()
                proc.stdin.close()

                yielded_delta = False
                fallback_text = ""
                async for raw_line in proc.stdout:
                    line = raw_line.decode("utf-8", "replace").strip()
                    if not line:
                        continue
                    try:
                        ev = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    kind = ev.get("type")
                    if kind == "stream_event":
                        inner = ev.get("event") or {}
                        if inner.get("type") == "content_block_delta":
                            delta = inner.get("delta") or {}
                            if delta.get("type") == "text_delta" and delta.get("text"):
                                if not yielded_delta:
                                    self.timing.mark_headers()
                                self.timing.mark_token()
                                yielded_delta = True
                                yield delta["text"]
                    elif kind == "assistant" and not yielded_delta:
                        msg = ev.get("message") or {}
                        for blk in msg.get("content") or []:
                            if isinstance(blk, dict) and blk.get("type") == "text" and blk.get("text"):
                                fallback_text += blk["text"]
                    elif kind == "result":
                        if ev.get("is_error"):
                            raise ProviderError(f"Claude plan error: {ev.get('result') or 'sign in required'}")
                        usage = ev.get("usage") or {}
                        self.timing.input_tokens = usage.get("input_tokens")
                        self.timing.output_tokens = usage.get("output_tokens")
                        if not yielded_delta and (fallback_text or ev.get("result")):
                            self.timing.mark_headers()
                            self.timing.mark_token()
                            yield fallback_text or str(ev.get("result") or "")
                        self.timing.mark_done()
                        return

                rc = await proc.wait()
                if rc != 0:
                    err_txt = (await proc.stderr.read()).decode("utf-8", "replace").strip() if proc.stderr else ""
                    raise ProviderError(f"Claude subscription CLI exited ({rc}): {err_txt[:220]}")
            finally:
                if proc.returncode is None:
                    try:
                        proc.kill()
                    except ProcessLookupError:
                        pass
                    await proc.wait()


def create(model: str, config) -> ClaudeSubscriptionProvider:
    return ClaudeSubscriptionProvider(model or "haiku")
