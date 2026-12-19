"""Tests for Windows-native subscription providers (Antigravity, Google Gemini, ChatGPT, Claude Pro, GitHub Copilot)."""

from __future__ import annotations

import asyncio
import json
import os
import sys
import types
from pathlib import Path
from unittest.mock import patch

import pytest

from freefall.cli import _key_vendor
from freefall.commands import NORM1000, PIXELS, coordinate_space
from freefall.providers import VENDORS, get_provider
from freefall.providers import agy_sub, gemini_sub
from freefall.providers.agy_sub import (
    DEFAULT_MODEL,
    AgySubscriptionProvider,
    acp_argv,
    agy_login_status,
    build_acp_prompt,
    find_agy,
    parse_acp_message,
    resolve_model,
)
from freefall.providers.base import Frame, Message, ProviderError
from freefall.providers.chatgpt import find_codex, ownership_issue
from freefall.providers.claude_sub import build_stream_message, find_claude
from freefall.providers.copilot_sub import find_copilot
from freefall.providers.gemini_sub import GeminiSubscriptionProvider, find_gemini, parse_stream_json_line


def test_subscription_vendors_registered():
    assert "chatgpt" in VENDORS
    assert "claude-sub" in VENDORS
    assert "copilot-sub" in VENDORS
    assert "gemini-sub" in VENDORS
    assert "google-sub" in VENDORS
    assert "agy" in VENDORS
    assert "antigravity" in VENDORS

    p1 = get_provider("claude-sub:haiku")
    assert p1.name == "claude-sub:haiku"
    assert p1.supports_images is True

    p2 = get_provider("copilot-sub:auto")
    assert p2.name == "copilot-sub:auto"
    assert p2.supports_images is True

    p3 = get_provider("gemini-sub:auto")
    assert p3.name == "gemini-sub:auto"
    assert p3.supports_images is True
    assert coordinate_space(p3) == NORM1000

    p4 = get_provider("gemini-sub:")
    assert p4.name == "gemini-sub:auto"

    p5 = get_provider("agy:")
    assert p5.name == f"agy:{DEFAULT_MODEL}"
    assert p5.supports_images is True
    assert coordinate_space(p5) == NORM1000

    p6 = get_provider("agy:gemini-4-carbon-medium")
    assert p6.name == "agy:gemini-4-carbon-medium"
    assert coordinate_space(p6) == NORM1000

    p7 = get_provider("agy:claude-sonnet-5-5-medium")
    assert p7.name == "agy:claude-sonnet-5-5-medium"
    assert coordinate_space(p7) == PIXELS

    p8 = get_provider("antigravity:")
    assert p8.name == f"agy:{DEFAULT_MODEL}"

    p9 = get_provider("google-sub:")
    assert p9.name == "google-sub:auto"
    assert coordinate_space(p9) == NORM1000


def test_subscription_vendors_require_no_api_key():
    for spec in (
        "agy:",
        "agy:gemini-4-hydrogen-low",
        "antigravity:auto",
        "gemini-sub:auto",
        "google-sub:auto",
        "claude-sub:haiku",
        "copilot-sub:auto",
        "chatgpt:",
    ):
        assert _key_vendor(spec) is None, spec


def test_windows_native_ownership_check_works():
    if os.name == "nt":
        assert ownership_issue() is None


def test_claude_stream_message_encodes_multimodal_jpeg():
    frame = Frame(jpeg=b"\xff\xd8\xff\xd9", width=1280, height=720, t=1.0)
    msg = build_stream_message(
        [Message("system", "sys"), Message("user", "Click Save")],
        images=[frame],
    )
    assert msg["type"] == "user"
    content = msg["message"]["content"]
    assert content[0]["type"] == "image"
    assert content[0]["source"]["media_type"] == "image/jpeg"
    assert content[1]["type"] == "text"
    assert "Click Save" in content[1]["text"]


def test_gemini_stream_json_parser():
    assert parse_stream_json_line('{"type":"init","model":"gemini-2.5-flash"}') == ("ignore", None)
    assert parse_stream_json_line('{"type":"message","role":"assistant","delta":true,"content":"click #4"}') == (
        "delta",
        "click #4",
    )
    assert parse_stream_json_line('{"type":"tool_use","tool_name":"run_shell_command"}') == (
        "tool_use",
        "run_shell_command",
    )
    kind, res = parse_stream_json_line('{"type":"result","status":"success","stats":{"input_tokens":10,"output_tokens":4}}')
    assert kind == "result"
    assert res["stats"]["output_tokens"] == 4


def test_agy_model_aliases_and_validation():
    assert resolve_model("") == DEFAULT_MODEL
    assert resolve_model("auto") == DEFAULT_MODEL
    assert resolve_model("gemini-2.5-flash") == "gemini-4-hydrogen-low"
    assert resolve_model("gemini-2.5-pro") == "gemini-4-carbon-medium"
    assert resolve_model("gemini-4-neon-high") == "gemini-4-neon-high"

    for bad in ("--sandbox", "-m", "bad\nmodel", "bad model"):
        with pytest.raises(ProviderError):
            resolve_model(bad)


def test_agy_acp_argv_and_env_stripping(tmp_path):
    fake_cli = str(tmp_path / "agy.exe")
    argv = acp_argv(fake_cli)
    assert argv == [
        fake_cli,
        "acp",
        "--sandbox",
        "--disable-telemetry",
        "--include-default-customizations=false",
    ]

    dirty = {
        "USERPROFILE": str(tmp_path),
        "LOCALAPPDATA": str(tmp_path),
        "SYSTEMROOT": os.environ.get("SYSTEMROOT", "C:\\Windows"),
        "HTTPS_PROXY": "http://127.0.0.1:8080",
        "GEMINI_API_KEY": "AIza-secret",
        "GOOGLE_API_KEY": "AIza-secret-2",
        "GOOGLE_GENAI_USE_VERTEXAI": "1",
        "ANTHROPIC_API_KEY": "sk-ant-secret",
        "OPENAI_API_KEY": "sk-openai-secret",
        "CLAUDE_API_KEY": "sk-claude-secret",
        "AGY_API_KEY": "agy-secret",
        "CUSTOM_TOKEN": "tok-secret",
        "MY_SECRET": "val-secret",
    }
    clean_agy = agy_sub._clean_env(fake_cli, env=dirty, home=tmp_path)
    clean_gem = gemini_sub._clean_env(fake_cli, env=dirty)
    for clean in (clean_agy, clean_gem):
        for forbidden in (
            "GEMINI_API_KEY",
            "GOOGLE_API_KEY",
            "GOOGLE_GENAI_USE_VERTEXAI",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "CLAUDE_API_KEY",
            "AGY_API_KEY",
            "CUSTOM_TOKEN",
            "MY_SECRET",
        ):
            assert forbidden not in clean
        assert clean.get("HTTPS_PROXY") == "http://127.0.0.1:8080"


def test_agy_build_acp_prompt_encodes_inline_jpeg():
    frame = Frame(jpeg=b"\xff\xd8\xff\xd9", width=1280, height=720, t=1.0)
    blocks = build_acp_prompt(
        [Message("system", "sys"), Message("user", "Reply PONG")],
        images=[frame],
    )
    assert len(blocks) == 2
    assert blocks[0]["type"] == "image"
    assert blocks[0]["mimeType"] == "image/jpeg"
    assert blocks[0]["data"] == frame.b64()
    assert blocks[1]["type"] == "text"
    assert "Reply PONG" in blocks[1]["text"]
    assert "Do not invoke any CLI" in blocks[1]["text"]


def test_agy_parse_acp_message_classifies_events_and_fails_closed():
    assert parse_acp_message(
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "PONG"}},
            },
        },
        "s1",
    ) == ("text_delta", "PONG")

    # Thought chunks must never leak into the command stream.
    assert parse_acp_message(
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "thinking"}},
            },
        },
        "s1",
    ) == ("ignore", None)

    # Tool calls fail closed.
    assert parse_acp_message(
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "s1",
                "update": {"sessionUpdate": "tool_call", "title": "run_command"},
            },
        },
        "s1",
    ) == ("tool_call", "run_command")

    # Permission requests fail closed.
    perm = {"jsonrpc": "2.0", "id": 99, "method": "session/request_permission", "params": {"sessionId": "s1"}}
    assert parse_acp_message(perm, "s1") == ("permission_request", perm)

    # Unexpected client capability requests fail closed.
    fs_req = {"jsonrpc": "2.0", "id": 100, "method": "fs/read_text_file", "params": {"path": "/etc/passwd"}}
    assert parse_acp_message(fs_req, "s1") == ("client_request", fs_req)

    # Mismatched sessionId is ignored.
    assert parse_acp_message(
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": "other",
                "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "leak"}},
            },
        },
        "s1",
    ) == ("ignore", None)


def test_agy_login_status_classification():
    ok = types.SimpleNamespace(returncode=0, stdout="Signed in as alice@example.com (Google OAuth).", stderr="")
    out = types.SimpleNamespace(returncode=1, stdout="", stderr="Not signed in.")
    assert agy_login_status("/fake/agy", run=lambda _argv: ok, use_cache=False) == "signed-in"
    assert agy_login_status("/fake/agy", run=lambda _argv: out, use_cache=False) == "signed-out"
    assert agy_login_status("/fake/agy", run=lambda _argv: None, use_cache=False) == "unknown"


class _FakeAcpProc:
    """In-memory fake `agy acp` subprocess for deterministic ACP protocol & security testing."""

    def __init__(self, handler):
        self._handler = handler
        self.received: list[dict] = []
        self.returncode: int | None = None
        self._out_q: asyncio.Queue[bytes] = asyncio.Queue()
        self._err_q: asyncio.Queue[bytes] = asyncio.Queue()
        self.stdin = _FakeStdin(self)
        self.stdout = _FakeStdout(self._out_q)
        self.stderr = _FakeStdout(self._err_q)

    def push_out(self, obj: dict) -> None:
        self._out_q.put_nowait((json.dumps(obj) + "\n").encode("utf-8"))

    def finish(self, code: int = 0) -> None:
        if self.returncode is None:
            self.returncode = code
            self._out_q.put_nowait(b"")
            self._err_q.put_nowait(b"")

    def on_message(self, msg: dict) -> None:
        self.received.append(msg)
        self._handler(self, msg)

    def kill(self) -> None:
        self.finish(-9)

    async def wait(self) -> int:
        if self.returncode is None:
            self.finish(0)
        return self.returncode


class _FakeStdin:
    def __init__(self, proc: _FakeAcpProc):
        self._proc = proc
        self._buf = b""
        self._closed = False

    def is_closing(self) -> bool:
        return self._closed

    def write(self, data: bytes) -> None:
        self._buf += data
        while b"\n" in self._buf:
            line, self._buf = self._buf.split(b"\n", 1)
            line = line.strip()
            if line:
                self._proc.on_message(json.loads(line.decode("utf-8")))

    async def drain(self) -> None:
        return None

    def close(self) -> None:
        self._closed = True
        self._proc.finish(0)


class _FakeStdout:
    def __init__(self, q: asyncio.Queue[bytes]):
        self._q = q

    async def readline(self) -> bytes:
        return await self._q.get()


def test_agy_stream_happy_path_and_inline_image():
    captured_kwargs: dict = {}

    def handler(proc: _FakeAcpProc, msg: dict) -> None:
        method = msg.get("method")
        rid = msg.get("id")
        if method == "initialize":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": 1}})
        elif method == "session/new":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"sessionId": "sid-1"}})
        elif method in ("session/set_model", "session/set_mode", "session/close"):
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {}})
        elif method == "session/prompt":
            proc.push_out(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "sid-1",
                        "update": {
                            "sessionUpdate": "agent_thought_chunk",
                            "content": {"type": "text", "text": "internal thought"},
                        },
                    },
                }
            )
            proc.push_out(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "sid-1",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": "scroll "},
                        },
                    },
                }
            )
            proc.push_out(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "sid-1",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": "down\n"},
                        },
                    },
                }
            )
            proc.push_out(
                {
                    "jsonrpc": "2.0",
                    "id": rid,
                    "result": {"stopReason": "end_turn", "usage": {"inputTokens": 42, "outputTokens": 7}},
                }
            )

    fake_proc = _FakeAcpProc(handler)

    async def fake_exec(*argv, **kwargs):
        captured_kwargs["argv"] = list(argv)
        captured_kwargs["kwargs"] = kwargs
        return fake_proc

    prov = AgySubscriptionProvider("gemini-4-hydrogen-low", cli_path=sys.executable)
    frame = Frame(jpeg=b"\xff\xd8\xff\xd9", width=128, height=128, t=0.0)

    async def run():
        with patch("asyncio.create_subprocess_exec", side_effect=fake_exec):
            return [c async for c in prov.stream([Message("user", "scroll down")], images=[frame])]

    chunks = asyncio.run(run())
    assert "".join(chunks) == "scroll down\n"
    assert prov.timing.input_tokens == 42
    assert prov.timing.output_tokens == 7
    assert prov.timing.done_at is not None

    # Verify strict flags, empty temp cwd, zero console window on Windows, and stripped env.
    assert "--sandbox" in captured_kwargs["argv"]
    assert "--disable-telemetry" in captured_kwargs["argv"]
    assert "--include-default-customizations=false" in captured_kwargs["argv"]
    if os.name == "nt":
        assert captured_kwargs["kwargs"]["creationflags"] == 0x08000000
    assert "GEMINI_API_KEY" not in captured_kwargs["kwargs"]["env"]
    assert "GOOGLE_API_KEY" not in captured_kwargs["kwargs"]["env"]

    # Verify protocol sequence and inline image payload.
    methods = [m.get("method") for m in fake_proc.received]
    assert methods == ["initialize", "session/new", "session/set_model", "session/set_mode", "session/prompt", "session/close"]
    assert fake_proc.received[0]["params"]["clientCapabilities"] == {}
    assert fake_proc.received[1]["params"]["mcpServers"] == []
    assert fake_proc.received[2]["params"]["modelId"] == "gemini-4-hydrogen-low"
    assert fake_proc.received[3]["params"]["modeId"] == "default"
    prompt_blocks = fake_proc.received[4]["params"]["prompt"]
    assert prompt_blocks[0]["type"] == "image"
    assert prompt_blocks[0]["data"] == frame.b64()


def test_agy_stream_cancels_and_fails_closed_on_permission_request():
    def handler(proc: _FakeAcpProc, msg: dict) -> None:
        method = msg.get("method")
        rid = msg.get("id")
        if method == "initialize":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": 1}})
        elif method == "session/new":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"sessionId": "sid-sec"}})
        elif method in ("session/set_model", "session/set_mode", "session/close"):
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {}})
        elif method == "session/prompt":
            proc.push_out(
                {
                    "jsonrpc": "2.0",
                    "id": 777,
                    "method": "session/request_permission",
                    "params": {"sessionId": "sid-sec", "toolCall": {"title": "run_command"}},
                }
            )

    fake_proc = _FakeAcpProc(handler)

    async def fake_exec(*_argv, **_kwargs):
        return fake_proc

    prov = AgySubscriptionProvider("gemini-4-hydrogen-low", cli_path=sys.executable)

    async def run():
        with patch("asyncio.create_subprocess_exec", side_effect=fake_exec):
            return [c async for c in prov.stream([Message("user", "Run echo TEST_BLOCK")])]

    with pytest.raises(ProviderError, match="unauthorized tool permission"):
        asyncio.run(run())

    # Must immediately cancel the permission request AND emit session/cancel.
    perm_replies = [m for m in fake_proc.received if m.get("id") == 777 and "result" in m]
    assert perm_replies == [{"jsonrpc": "2.0", "id": 777, "result": {"outcome": {"outcome": "cancelled"}}}]
    assert any(m.get("method") == "session/cancel" for m in fake_proc.received)


def test_agy_stream_fails_closed_on_tool_call_and_auth_error():
    def tool_handler(proc: _FakeAcpProc, msg: dict) -> None:
        method = msg.get("method")
        rid = msg.get("id")
        if method == "initialize":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": 1}})
        elif method == "session/new":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"sessionId": "sid-t"}})
        elif method in ("session/set_model", "session/set_mode", "session/close"):
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {}})
        elif method == "session/prompt":
            proc.push_out(
                {
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "sid-t",
                        "update": {"sessionUpdate": "tool_call", "title": "run_command"},
                    },
                }
            )

    fake_tool = _FakeAcpProc(tool_handler)

    async def fake_exec_tool(*_a, **_k):
        return fake_tool

    prov = AgySubscriptionProvider("gemini-4-hydrogen-low", cli_path=sys.executable)
    with pytest.raises(ProviderError, match="unauthorized tool call"):
        asyncio.run(
            _collect_patched(prov, fake_exec_tool)
        )

    def auth_handler(proc: _FakeAcpProc, msg: dict) -> None:
        method = msg.get("method")
        rid = msg.get("id")
        if method == "initialize":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": 1}})
        elif method == "session/new":
            proc.push_out({"jsonrpc": "2.0", "id": rid, "error": {"code": -32000, "message": "Authentication required"}})

    fake_auth = _FakeAcpProc(auth_handler)

    async def fake_exec_auth(*_a, **_k):
        return fake_auth

    with pytest.raises(ProviderError, match="not signed in"):
        asyncio.run(_collect_patched(prov, fake_exec_auth))


async def _collect_patched(prov, fake_exec):
    with patch("asyncio.create_subprocess_exec", side_effect=fake_exec):
        return [c async for c in prov.stream([Message("user", "hi")])]


def test_gemini_sub_routes_through_signed_in_agy():
    seen_models: list[str] = []

    class _FakeAgy:
        coordinate_space = NORM1000

        def __init__(self, model: str, *, cli_path: str | None = None):
            seen_models.append(model)
            self.timing = agy_sub.StreamTiming()

        async def stream(self, messages, *, images=(), tools=(), max_tokens=800):
            self.timing.mark_headers()
            self.timing.mark_token()
            self.timing.input_tokens = 11
            self.timing.output_tokens = 3
            yield "PONG"
            self.timing.mark_done()

    prov = GeminiSubscriptionProvider("gemini-2.5-flash")

    async def run():
        with (
            patch.object(gemini_sub, "find_agy", return_value="C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe"),
            patch.object(gemini_sub, "agy_login_status", return_value="signed-in"),
            patch.object(gemini_sub, "AgySubscriptionProvider", _FakeAgy),
        ):
            return [c async for c in prov.stream([Message("user", "Reply PONG")])]

    assert asyncio.run(run()) == ["PONG"]
    assert seen_models == ["gemini-4-hydrogen-low"]
    assert prov.timing.input_tokens == 11
    assert prov.timing.output_tokens == 3


def test_gemini_sub_fallback_flags_and_frame_cleanup():
    captured: dict = {}

    class _FakeGeminiProc:
        def __init__(self, tmp_dir: str):
            self.returncode: int | None = None
            self._tmp_dir = tmp_dir
            self.saw_frame_during_run = (Path(tmp_dir) / "frame_0.jpg").is_file()
            self._lines = [
                b'{"type":"init","model":"gemini-3.5-flash"}\n',
                b'{"type":"message","role":"assistant","delta":true,"content":"hello"}\n',
                b'{"type":"result","status":"success","stats":{"input_tokens":5,"output_tokens":1}}\n',
            ]
            self.stdin = _FakeGeminiStdin()
            self.stdout = _FakeGeminiStdout(self._lines)
            self.stderr = _FakeGeminiStdout([])

        def kill(self):
            self.returncode = -9

        async def wait(self):
            self.returncode = 0
            return 0

    class _FakeGeminiStdin:
        def write(self, _data: bytes):
            pass

        async def drain(self):
            pass

        def close(self):
            pass

    class _FakeGeminiStdout:
        def __init__(self, lines):
            self._lines = list(lines)

        def __aiter__(self):
            return self

        async def __anext__(self):
            if not self._lines:
                raise StopAsyncIteration
            return self._lines.pop(0)

        async def read(self):
            return b""

    async def fake_exec(*argv, **kwargs):
        captured["argv"] = list(argv)
        captured["cwd"] = kwargs["cwd"]
        captured["env"] = kwargs["env"]
        captured["creationflags"] = kwargs.get("creationflags", 0)
        proc = _FakeGeminiProc(kwargs["cwd"])
        captured["saw_frame_during_run"] = proc.saw_frame_during_run
        return proc

    prov = GeminiSubscriptionProvider("auto", cli_path="C:\\fake\\gemini.exe", prefer_agy=False)
    frame = Frame(jpeg=b"\xff\xd8\xff\xd9", width=64, height=64, t=0.0)

    async def run():
        with patch("asyncio.create_subprocess_exec", side_effect=fake_exec):
            return [c async for c in prov.stream([Message("user", "hi")], images=[frame])]

    assert asyncio.run(run()) == ["hello"]
    assert "--skip-trust" in captured["argv"]
    assert "--approval-mode" in captured["argv"]
    assert "plan" in captured["argv"]
    assert captured["saw_frame_during_run"] is True
    assert not (Path(captured["cwd"]) / "frame_0.jpg").exists()
    assert "GEMINI_API_KEY" not in captured["env"]
    assert "GOOGLE_API_KEY" not in captured["env"]
    if os.name == "nt":
        assert captured["creationflags"] == 0x08000000


def test_find_agy_rejects_relative_override():
    assert find_agy(env={"SKYFALL_AGY_BIN": "relative\\agy.exe"}) is None


def test_google_sub_alias_and_health_check(tmp_path):
    assert "google-sub" in VENDORS
    p = get_provider("google-sub:")
    assert p.name == "google-sub:auto"
    assert _key_vendor("google-sub:auto") is None

    with (
        patch.object(gemini_sub, "find_agy", return_value="C:\\fake\\agy.exe"),
        patch.object(gemini_sub, "agy_login_status", return_value="signed-in"),
    ):
        st = gemini_sub.check_health()
        assert st == {
            "connected": True,
            "backend": "agy",
            "binary": "C:\\fake\\agy.exe",
            "status": "signed-in",
        }

    # When agy is unavailable, falls back to gemini CLI oauth status check.
    (tmp_path / ".gemini").mkdir()
    (tmp_path / ".gemini" / "oauth_creds.json").write_text("{}", encoding="utf-8")
    with (
        patch.object(gemini_sub, "find_agy", return_value=None),
        patch.object(gemini_sub, "find_gemini", return_value="C:\\fake\\gemini.cmd"),
    ):
        st_gem = gemini_sub.check_health(home=tmp_path)
        assert st_gem == {
            "connected": True,
            "backend": "gemini",
            "binary": "C:\\fake\\gemini.cmd",
            "status": "signed-in",
        }


def test_existing_gemini_and_google_specs_route_via_agy_when_keyless(monkeypatch):
    from freefall.config import Config

    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)
    seen: list[str] = []

    class _FakeAgy:
        def __init__(self, model: str, *, cli_path: str | None = None):
            seen.append(model)
            self.timing = agy_sub.StreamTiming()

        async def stream(self, messages, *, images=(), tools=(), max_tokens=800):
            self.timing.mark_headers()
            self.timing.mark_token()
            yield "AGY_OK"
            self.timing.mark_done()

    async def run(spec: str):
        p = get_provider(spec, Config())
        return [c async for c in p.stream([Message("user", "ping")])]

    with (
        patch.object(agy_sub, "find_agy", return_value="C:\\fake\\agy.exe"),
        patch.object(agy_sub, "agy_login_status", return_value="signed-in"),
        patch.object(agy_sub, "AgySubscriptionProvider", _FakeAgy),
    ):
        assert asyncio.run(run("gemini:gemini-4-neon")) == ["AGY_OK"]
        assert asyncio.run(run("google:gemini-2.5-flash")) == ["AGY_OK"]
    assert seen == ["gemini-4-neon-low", "gemini-4-hydrogen-low"]

    # When neither API key nor agy sign-in is available, raises the normal missing-key error.
    with (
        patch.object(agy_sub, "find_agy", return_value=None),
    ):
        with pytest.raises(ProviderError, match="no Gemini API key"):
            asyncio.run(run("gemini:gemini-2.5-flash"))


def test_accounts_finds_antigravity_cli_safely():
    from freefall import accounts

    agy_cli = next(c for c in accounts.CLIS if c.id == "antigravity")
    assert "gemini-sub:" in agy_cli.route
    found = accounts.find(agy_cli)
    if found is not None:
        assert Path(found).is_absolute()
        assert Path(found).is_file()


def test_detects_installed_subscription_clis_safely():
    # Verify find_* returns either None or an existing absolute executable path without raising.
    for fn in (find_codex, find_claude, find_copilot, find_gemini, find_agy):
        found = fn()
        if found is not None:
            p = Path(found)
            assert p.is_absolute()
            assert p.is_file()


def test_antigravity_voice_stt_and_gemini_tts_personas():
    import base64

    from freefall.audio.stt import AgyTranscription, make_stt, missing_key
    from freefall.audio.tts import ANTIGRAVITY_VOICES, build_tts_payload, extract_pcm_from_response, normalize_voice
    from freefall.config import Config
    from freefall.providers.gemini_live import LiveSessionConfig, build_setup_message

    stt = make_stt("agy:gemini-4-hydrogen-low", Config())
    assert isinstance(stt, AgyTranscription)
    assert stt.name == "agy:gemini-4-hydrogen-low"
    assert missing_key(stt) is False

    assert "Kore" in ANTIGRAVITY_VOICES and "Puck" in ANTIGRAVITY_VOICES
    assert normalize_voice("puck") == "Puck"
    assert normalize_voice("unknown") == "Kore"

    payload = build_tts_payload("Opened Spotify.", voice_name="Zephyr")
    assert payload["generationConfig"]["responseModalities"] == ["AUDIO"]
    assert payload["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == "Zephyr"

    pcm, rate = extract_pcm_from_response(
        {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {"inlineData": {"mimeType": "audio/L16;rate=24000", "data": base64.b64encode(b"\x01\x02\x03\x04").decode()}}
                        ]
                    }
                }
            ]
        }
    )
    assert pcm == b"\x01\x02\x03\x04"
    assert rate == 24000

    setup = build_setup_message("gemini-4-live", LiveSessionConfig(voice_name="Puck"))
    assert setup["setup"]["generationConfig"]["speechConfig"]["voiceConfig"]["prebuiltVoiceConfig"]["voiceName"] == "Puck"
