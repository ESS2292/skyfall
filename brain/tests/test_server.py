"""No TCP, external services or real OS input. Exercise actual WebSocket frames."""

import asyncio
import json
from contextlib import asynccontextmanager
from io import BytesIO

import pytest
from PIL import Image
from mcp.shared.memory import create_connected_server_and_client_session

from brain_host import as_brain_host
from ws_test_server import APP_OWNER_TOKEN, owner_fields, socket_dir, ws_connection

from freefall.config import Config
from freefall.mcp import build
from freefall.decide.fake import FakeDecider
from freefall.providers.fake import FakeProvider
from freefall.server import Hub
from freefall.server.session import HEADER, Session
from freefall.server.dispatch import WireGate, stale
from freefall.commands import parse_line

# Use a shortcut that triggers the real platform's confirmation rule.
# A Mac delete shortcut the gate always asks about; the tests using it run as a
# Mac brain (brain_host.as_brain_host), on every runner.
DELETE = "press cmd+delete"


def frame(seq=17, color="white"):
    buf = BytesIO()
    Image.new("RGB", (128, 96), color).save(buf, "JPEG")
    return HEADER.pack(1, 0.5, seq) + buf.getvalue()


async def send(ws, kind, **data):
    await ws.send(json.dumps(dict(type=kind, data=data)))


async def until(ws, kind, **fields):
    async with asyncio.timeout(3):
        while True:
            event = json.loads(await ws.recv())
            assert event["session"] and event["id"] and event["ts"] >= 0
            data = event["data"]
            if event["type"] == kind and fields.items() <= data.items():
                return data
            assert event["type"] != "computer.commands", event


@asynccontextmanager
async def client(mode="dry-run", **create):
    """A session from the app that started the brain (it proves the owner
    token); owner_token=None: any client of a brain started by hand (no
    owner token), which serves every local client."""
    token = create.pop("owner_token", APP_OWNER_TOKEN)
    hub = Hub(
        Config(provider="fake", decider="fake", stt="fake:search"),
        owner_token=None if token is None else APP_OWNER_TOKEN,
    )
    if token is not None:
        create.update(owner_fields(token))
    with socket_dir() as tmp:
        async with ws_connection(hub.websocket, tmp + "/ws") as ws:
            await send(
                ws,
                "session.create",
                mode=mode,
                modes=["dry-run", "background", "drive"],
                **create,
            )
            await until(ws, "session.created", brain="freefall/0.2")
            await until(ws, "computer.label.updated", label="Listening")
            await ws.send(frame())
            await send(ws, "media.frame.meta", seq=17, display=7)
            s = next(iter(hub.sessions))
            await s.ring.wait_first()
            yield ws, s


async def ack(ws, c, ok=True):
    await send(
        ws,
        "computer.command.results",
        results=[dict(cmd_id=c["cmd_id"], at=1, ok=ok, error="" if ok else "stale_target")],
    )


def test_streaming_and_audio(monkeypatch):
    ready = asyncio.Event()

    class Planner(FakeProvider):
        async def stream(self, *a, **kw):
            yield "click 4"
            yield " 6\n"
            await ready.wait()
            yield 'done "ok"'

    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: Planner())

    async def run():
        async with client() as (ws, s):
            # Not silence: the brain skips transcribing a silent recording.
            await ws.send(HEADER.pack(2, 0, 1) + b"\x00\x10\x00\xf0" * 40)
            await send(ws, "input.audio.end")
            await until(ws, "task.updated", title="search")
            await until(ws, "computer.safety.started")
            await until(ws, "computer.safety.finished", outcome="allow")
            c = (await until(ws, "computer.commands"))["cmds"][0]
            assert c["seq"] == 17 and c["target"] == dict(x=4, y=6, display=7)
            await ack(ws, c)
            assert (await until(ws, "clock.report"))["disp"] >= 0
            ready.set()
            await ack(ws, (await until(ws, "computer.commands"))["cmds"][0])
            await until(ws, "task.updated", state="done")

    asyncio.run(run())


def test_nack_stops_pending_and_requires_fresh_frame():
    async def run():
        async with client() as (ws, s):
            await send(ws, "input.text.append", text="test")
            await until(ws, "computer.commands")
            await send(ws, "computer.input.nack", scope="user-input", cmd_ids=[])
            await until(ws, "computer.label.updated", label="Paused")
            await until(ws, "task.updated", state="stopped")
            assert not s.pending and s.job.done()
            await send(ws, "input.text.append", text="retry")
            await until(ws, "computer.label.updated", label="Thinking")
            # The ring stamps frames with SessionClock.now(), which on Windows
            # only ticks every ~15.6 ms: wait one tick so this frame is newer.
            await asyncio.sleep(0.02)
            await ws.send(frame(18))
            assert (await until(ws, "computer.commands"))["cmds"][0]["seq"] == 18

    asyncio.run(run())


def test_held_modifier_runs_without_confirmation_but_delete_asks(monkeypatch):
    as_brain_host(monkeypatch, "macos")

    async def run():
        async with client("background") as (ws, s):
            # Holding keys is not irreversible: no prompt (a prompt would
            # stall here until the 3 s timeout).
            lines = ["hold cmd", "press t", "release cmd"]  # cmd+t: cmd+q would ask (it quits)
            work = asyncio.create_task(s.call("act", lines=lines))
            for line in lines:
                command = (await until(ws, "computer.commands"))["cmds"][0]
                assert command["line"] == line
                await ack(ws, command)
            assert all("denied" not in r for r in await work)
            assert not s.held
            # Deleting still asks, and a no is a no.
            work = asyncio.create_task(s.call("act", lines=[DELETE]))
            q = await until(ws, "confirm.request")
            await send(ws, "confirm.reply", confirm_id=q["confirm_id"], approved=False)
            assert "denied" in (await work)[-1]

    asyncio.run(run())


def test_confirmations_off_never_asks():
    async def run():
        async with client("background", confirmations=False) as (ws, s):
            assert s.confirmations is False and s.capture_mode == "screen"
            work = asyncio.create_task(s.call("act", lines=[DELETE]))
            command = (await until(ws, "computer.commands"))["cmds"][0]
            assert command["line"] == DELETE
            await ack(ws, command)
            assert (await work) == [f"{DELETE} (ok)"]

    asyncio.run(run())


def test_consent_confirmation_and_revocation(monkeypatch):
    as_brain_host(monkeypatch, "macos")

    async def run():
        async with client() as (ws, s):
            with pytest.raises(ValueError):
                await s.call("set_mode", mode="drive")
            await send(ws, "client.state", drive_consent=True)
            await send(ws, "bad")
            await until(ws, "error")
            await s.call("set_mode", mode="drive")
            work = asyncio.create_task(s.call("act", lines=[DELETE]))
            q = await until(ws, "confirm.request")
            await send(ws, "confirm.reply", confirm_id=q["confirm_id"], approved=False)
            assert "denied" in (await work)[0]
            work = asyncio.create_task(s.call("act", lines=[DELETE]))
            await until(ws, "confirm.request")
            await send(ws, "client.state", drive_consent=False)
            with pytest.raises(ValueError):
                await work
            await until(ws, "computer.label.updated", label="Paused")
            assert not s.pending

    asyncio.run(run())


def test_drive_consent_omitted_from_planner_hints():
    async def run():
        async with client() as (ws, s):
            await send(ws, "client.state", drive_consent=False, frontmost_app="Notes")
            await asyncio.sleep(0.05)
            hints = "\n".join(s.brain(planning=False).hints)
            assert "drive_consent" not in hints
            assert "Notes" in hints

    asyncio.run(run())


def test_stale_replans(monkeypatch):
    planner = FakeProvider(script=["click 2 3\npress space\n", 'done "new"'])
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: planner)

    async def run():
        async with client() as (ws, s):
            await send(ws, "input.text.append", text="test")
            c = (await until(ws, "computer.commands"))["cmds"][0]
            await ws.send(frame(18, "red"))
            await ack(ws, c, False)
            c = (await until(ws, "computer.commands"))["cmds"][0]
            assert c["seq"] == 18 and c["line"] == 'done "new"'
            await ack(ws, c)
            await until(ws, "task.updated", state="done")

    asyncio.run(run())


def test_wire_gate_honors_risk_check_off_in_dry_run_only():
    decider = FakeDecider({"risk": 4})
    s = Session(Config(decider="fake", risk_check="off"))
    try:
        s.cmd_id = "c_test"
        assert s.mode == "dry-run"
        gate = WireGate(s, decider)
        assert gate.mode == "off"
        verdict = asyncio.run(gate.check(parse_line('type "hello"')))
        assert verdict.action == "allow" and decider.calls == []
    finally:
        s.tasks.close()


@pytest.mark.parametrize("mode", ["background", "drive"])
def test_wire_gate_still_asks_in_live_modes_with_risk_check_off(mode):
    # A config file must not turn off the send/delete/pay confirmation when input is real.
    decider = FakeDecider({"risk": 4})
    s = Session(Config(decider="fake", risk_check="off"))
    try:
        s.cmd_id = "c_test"
        s.mode = mode
        gate = WireGate(s, decider)
        assert gate.mode == "mutating" and gate.live
        asked = []

        async def confirm(cmd, verdict):
            asked.append(cmd.raw)
            return False

        gate.confirm = confirm
        verdict = asyncio.run(gate.check(parse_line("click 10 10")))
        assert decider.calls and asked == ["click 10 10"]
        assert verdict.action == "deny" and "not confirmed" in verdict.reason
    finally:
        s.tasks.close()


def test_region_freshness():
    s = Session(Config())
    s.media(frame())
    old = s.ring.newest()
    cmd = parse_line("click 5 5")
    s.media(frame(18))
    assert not stale(cmd, old, s.ring.newest(), old.t + 2)
    s.media(frame(19, "red"))
    assert not stale(cmd, old, s.ring.newest(), old.t + 1)
    assert stale(cmd, old, s.ring.newest(), old.t + 2)
    s.tasks.close()


def test_brain_rejects_browser_origins_and_bad_handshakes(monkeypatch):
    from pathlib import Path
    from websockets.asyncio.client import connect
    from websockets.asyncio.server import serve as listen
    from websockets.exceptions import InvalidStatus, ConnectionClosedError
    from freefall import server

    async def run():
        ready = asyncio.get_running_loop().create_future()

        @asynccontextmanager
        async def capture_port(*args, **kwargs):
            async with listen(*args, **kwargs) as listener:
                ready.set_result(listener.sockets[0].getsockname()[1])
                yield listener

        monkeypatch.setattr(server, "listen", capture_port)
        monkeypatch.setattr(server, "socket_path", lambda port: Path(directory) / "test.sock")
        task = asyncio.create_task(server.serve("127.0.0.1", 0, Config()))
        try:
            uri = f"ws://127.0.0.1:{await asyncio.wait_for(ready, 5)}/v1/session"
            with pytest.raises(InvalidStatus) as error:
                await connect(uri, origin="https://example.invalid", proxy=None)
            assert error.value.response.status_code == 403
            for bad in (b"{}", '{"type":"session.create","data":null}', "[" * 2000):
                async with connect(uri, proxy=None) as ws:
                    await ws.send(bad)
                    with pytest.raises(ConnectionClosedError):
                        await ws.recv()
                    assert ws.close_code == 1008
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    with socket_dir() as directory:
        asyncio.run(run())


def test_http_auth(monkeypatch):
    import httpx
    import secrets

    monkeypatch.delenv("FREEFALL_MCP_TOKEN", raising=False)
    with pytest.raises(ValueError, match="FREEFALL_MCP_TOKEN"):
        build(http=True).streamable_http_app()
    token = secrets.token_hex(32)
    monkeypatch.setenv("FREEFALL_MCP_TOKEN", token)

    async def run():
        app = build(http=True).streamable_http_app()
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8766") as c,
        ):
            auth = ("Authorization", "Bearer " + token)
            for headers in ([], [("Authorization", "Bearer wrong")], [auth, auth]):
                assert (await c.post("/mcp", headers=headers)).status_code == 401
            response = await c.post(
                "/mcp",
                headers=[auth, ("Accept", "application/json, text/event-stream")],
                json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
            )
            assert response.status_code == 200 and "freefall_observe" in response.text

    asyncio.run(run())


def test_sdk_tools():
    async def run():
        async with (
            client() as (ws, s),
            create_connected_server_and_client_session(build(s)) as c,
        ):
            tools = (await c.list_tools()).tools
            names = {tool.name for tool in tools}
            assert len(names) == len(tools) == 27 and "skyfall_coach" in names
            assert all(t.description and t.inputSchema for t in tools)
            assert (await c.call_tool("freefall_observe", {})).content[1].mimeType == "image/jpeg"
            assert (await c.call_tool("freefall_set_mode", {"mode": "drive"})).isError
            q = dict(name="ok", kind="predicate", instructions="Ready?")
            assert "probability" in (await c.call_tool("freefall_decide", {"questions": [q]})).content[0].text
            assert "denied" in (await c.call_tool("freefall_act", {"lines": ['type "sudo test"']})).content[0].text
            assert (await c.call_tool("freefall_act", {"lines": ["click 500 500"]})).isError
            result = await c.call_tool("freefall_run_task", {"text": "hello"})
            key = json.loads(result.content[0].text)["task_id"]
            await until(ws, "computer.commands")
            assert not (await c.call_tool("freefall_stop", {})).isError
            assert "stopped" in (await c.call_tool("freefall_task_status", {"id": key})).content[0].text
            assert "hello" in (await c.call_tool("freefall_tasks", {})).content[0].text

    asyncio.run(run())


def test_local_observe_uses_capture_settings(monkeypatch):
    from base64 import b64decode

    from freefall.capture.capturer import Capturer
    from freefall.capture.gate import downscale
    from freefall.types import DisplayGeometry

    screen = Image.new("RGB", (128, 96), "white")
    display = DisplayGeometry(1, 0, 0, 128, 96, 1)

    class Backend:
        name = "synthetic"

        def grab(self, display, max_edge):
            return downscale(screen, max_edge)

    def capture_one(self):
        self.capture_once()
        return self

    monkeypatch.setattr("freefall.capture.displays.pick_display", lambda _: display)
    monkeypatch.setattr("freefall.capture.backends.make_backend", lambda *_: Backend())
    monkeypatch.setattr(Capturer, "start", capture_one)

    async def run():
        cfg = Config(
            fps=1.0,
            max_edge=64,
            jpeg_quality=50,
            change_threshold=4.0,
            heartbeat_s=5.0,
        )
        session = Session(cfg)
        async with create_connected_server_and_client_session(build(session)) as client:
            result = await client.call_tool("freefall_observe", {})
        assert not result.isError
        with Image.open(BytesIO(b64decode(result.content[1].data))) as image:
            assert image.size == (64, 48)
        assert session.capture.fps == cfg.fps
        assert session.capture.jpeg_quality == cfg.jpeg_quality
        assert session.capture.gate.threshold == cfg.change_threshold
        assert session.capture.gate.heartbeat_s == cfg.heartbeat_s

    asyncio.run(run())


def test_fallback_starts_capture_and_simulates(monkeypatch, tmp_path):
    from freefall.mcp import Bridge
    from freefall.capture.capturer import Capturer
    from freefall.types import DisplayGeometry, Frame

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr("freefall.mcp.socket_path", lambda _: "unused")
    monkeypatch.setattr("freefall.mcp.load_config", lambda: Config(provider="fake", decider="fake"))
    display = DisplayGeometry(1, 0, 0, 128, 96, 1)
    monkeypatch.setattr("freefall.capture.displays.pick_display", lambda _: display)
    monkeypatch.setattr("freefall.capture.backends.make_backend", lambda *_: None)

    def fake_start(self):
        self.ring.push(Frame(frame()[13:], 128, 96, 0, display=display))
        return self

    monkeypatch.setattr(Capturer, "start", fake_start)

    async def run():
        bridge = Bridge()
        try:
            assert (await bridge.call("observe"))["mode"] == "dry-run"
            assert "simulated" in (await bridge.call("act", lines=["click 2 3"]))[0]
            for mode in ("background", "drive"):
                with pytest.raises(ValueError):
                    await bridge.call("set_mode", mode=mode)
        finally:
            await bridge.close()

    asyncio.run(run())


def test_confirmation_approval_and_task_events(monkeypatch):
    as_brain_host(monkeypatch, "macos")
    # A background task needs a non-scripted planner (fake: runs in dry-run only),
    # so stand one in under a real-looking spec.
    monkeypatch.setattr("freefall.server.session.get_provider", lambda *_: FakeProvider())
    monkeypatch.setenv(
        "OPENROUTER_API_KEY", "test-key"
    )  # stand-in planner: no real key, but a task's start checks that one is set (missing_key)

    async def run():
        async with client("background") as (ws, s):
            s.cfg.provider = "openrouter:test/planner"
            work = asyncio.create_task(s.call("act", lines=[DELETE]))
            q = await until(ws, "confirm.request")
            await send(ws, "confirm.reply", confirm_id=q["confirm_id"], approved=True)
            c = (await until(ws, "computer.commands"))["cmds"][0]
            assert c["mode"] == "background" and c["frame_seq"] == 17
            await ack(ws, c)
            assert (await work) == [f"{DELETE} (ok)"]
            task = s.tasks.add("one")
            await send(ws, "task.dismiss", task_id=task.id)
            await until(ws, "task.updated", state="stopped")
            await send(ws, "task.activate", task_id=task.id)
            await until(ws, "task.updated", state="active")
            await until(ws, "computer.commands")
            await send(ws, "task.finish", task_id=task.id)
            await until(ws, "task.updated", state="done")

    asyncio.run(run())


def test_malformed_media_does_not_end_session():
    async def run():
        async with client() as (ws, s):
            for bad in (
                b"bad",
                HEADER.pack(1, float("nan"), 18) + frame(18)[HEADER.size :],
                '{"type":"client.state","data":{"held":null}}',
                '{"type":"client.state","data":[]}',
                "[" * 2000 + "]" * 2000,
                frame(16),
                HEADER.pack(2, 1, 2) + b"x",
                HEADER.pack(1, 1, 18) + b"bad",
            ):
                await ws.send(bad)
                await until(ws, "error", code="bad_event")
            await ws.send(frame(18))
            await send(ws, "input.text.append", text="continue")
            assert (await until(ws, "computer.commands"))["cmds"][0]["seq"] == 18

    asyncio.run(run())


def test_inspect_overlay_and_say():
    async def run():
        async with client() as (ws, s):
            result = asyncio.create_task(s.call("act", lines=["inspect 1 2 30 40", 'say "look"']))
            ink = await until(ws, "ink.draw", shape="rect")
            assert ink["params"]["w"] == 30
            await ack(ws, (await until(ws, "computer.commands"))["cmds"][0])
            await until(ws, "say", text="look")
            await ack(ws, (await until(ws, "computer.commands"))["cmds"][0])
            assert len(await result) == 2

    asyncio.run(run())


def test_port_probes_do_not_log_handshake_tracebacks(monkeypatch):
    """The app checks the port with a bare connect-and-close; plain HTTP
    clients send Connection: close. Neither is worth a traceback in
    brain.log. A malformed request still is."""
    import logging
    from pathlib import Path
    from websockets.asyncio.server import serve as listen
    from freefall import server

    records: list[logging.LogRecord] = []

    class Keep(logging.Handler):
        def emit(self, record):
            records.append(record)

    handler = Keep()
    log = server.ws_logger()
    log.addHandler(handler)

    async def run():
        ready = asyncio.get_running_loop().create_future()

        @asynccontextmanager
        async def capture_port(*args, **kwargs):
            async with listen(*args, **kwargs) as listener:
                ready.set_result(listener.sockets[0].getsockname()[1])
                yield listener

        monkeypatch.setattr(server, "listen", capture_port)
        monkeypatch.setattr(server, "socket_path", lambda port: Path(directory) / "test.sock")
        task = asyncio.create_task(server.serve("127.0.0.1", 0, Config()))
        try:
            port = await asyncio.wait_for(ready, 5)

            async def send(data: bytes) -> None:
                reader, writer = await asyncio.open_connection("127.0.0.1", port)
                if data:
                    writer.write(data)
                    await writer.drain()
                    await reader.read(100)
                writer.close()
                await writer.wait_closed()

            await send(b"")  # BrainProcess.listening: connect, close
            await send(b"GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
            await asyncio.sleep(0.2)
            assert [r.getMessage() for r in records] == []
            await send(b"NOT HTTP\r\n\r\n")  # a broken client, not a probe
            for _ in range(50):
                if records:
                    break
                await asyncio.sleep(0.02)
            assert [r.getMessage() for r in records] == ["opening handshake failed"]
            assert records[0].exc_info is not None
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    try:
        with socket_dir() as directory:
            asyncio.run(run())
    finally:
        log.removeHandler(handler)


@pytest.mark.parametrize(
    "stt, label",
    [
        ("openai:gpt-4o-mini-transcribe", "OpenAI"),
        ("groq:whisper-large-v3-turbo", "Groq"),
        ("gemini:gemini-3.5-flash-lite", "Gemini"),
        ("deepseek:asr", "DeepSeek"),
    ],
)
def test_missing_speech_key_names_the_configured_vendor(monkeypatch, stt, label):
    async def run():
        async with client() as (ws, s):
            s.cfg.stt = stt
            monkeypatch.setattr(Config, "api_key", lambda self, vendor: None)
            # Not silence: the brain never transcribes a silent recording.
            await ws.send(HEADER.pack(2, 0, 1) + b"\x00\x10\x00\xf0" * 40)
            await send(ws, "input.audio.end")
            message = (await until(ws, "error", code="audio"))["message"]
            assert label in message and message.endswith("See Settings.") and len(message) <= 40

    asyncio.run(run())


def test_push_to_talk_over_the_cap_says_so_and_sends_nothing(monkeypatch):
    """Past 120 s (DeepSeek's cap, and the most the brain keeps) push to talk
    used to answer every extra chunk with "Invalid event or busy session".
    Now the rest is dropped quietly, the end says so plainly, and no audio
    leaves the Mac."""
    from freefall.audio import stt as stt_mod

    sent = []
    monkeypatch.setattr(stt_mod, "client", lambda *_a, **_k: sent.append(1))  # any request would land here

    async def run():
        async with client() as (ws, s):
            s.cfg.stt = "deepseek:asr"
            monkeypatch.setattr(Config, "api_key", lambda self, vendor: "test-key" if vendor == "deepseek" else None)
            # 121 s at 24 kHz, 16-bit mono: audible, sent in chunks like the app does.
            chunk = b"\x00\x10\x00\xf0" * 12000  # 1 s
            for i in range(121):
                await ws.send(HEADER.pack(2, i * 1000, i + 1) + chunk)
            await send(ws, "input.audio.end")
            message = (await until(ws, "error", code="audio"))["message"]
            assert message == "Over 120 s. Say it in parts."  # the detail is in brain.log
            # The next push to talk works again.
            assert not s.audio_overflow and not s.audio

    asyncio.run(run())
    assert sent == []


@pytest.mark.parametrize("display", [{}, 1, {"id": True}, {"id": -1}, {"id": 2**32}])
def test_session_create_rejects_malformed_displays(display):
    async def run():
        session = Session(Config())
        try:
            with pytest.raises(ValueError):
                await session.create({"modes": ["dry-run"], "displays": [display]})
        finally:
            await session.close()

    asyncio.run(run())


def test_mcp_app_panel_resource_and_meta():
    import re

    async def run():
        async with (
            client() as (_ws, s),
            create_connected_server_and_client_session(build(s)) as c,
        ):
            tools_res = await c.list_tools()
            tools_by_name = {
                t.name: t.model_dump(mode="json", by_alias=True, exclude_none=True)
                for t in tools_res.tools
            }

            panel = tools_by_name["skyfall_panel"]
            assert panel["title"] == "Skyfall"
            assert not panel["inputSchema"].get("required")
            assert panel["_meta"]["ui"]["resourceUri"] == "ui://skyfall/panel.html"
            entrypoints = panel["_meta"]["com.google.antigravity/ui"]["entrypoints"]
            assert {"type": "aux_pane", "title": "Skyfall", "hideFloatingComposer": True} in entrypoints
            assert {"type": "global", "title": "Skyfall"} in entrypoints

            for app_only in ("skyfall_panel_state", "skyfall_screenshot"):
                assert tools_by_name[app_only]["_meta"] == {"ui": {"visibility": ["app"]}}

            for interactive in (
                "skyfall_do",
                "skyfall_tabs",
                "skyfall_status",
                "skyfall_windows",
                "freefall_set_mode",
                "freefall_stop",
                "skyfall_shield",
            ):
                vis = tools_by_name[interactive].get("_meta", {}).get("ui", {}).get("visibility")
                assert vis is None or "app" in vis

            resources_res = await c.list_resources()
            res_by_uri = {
                str(r.uri): r.model_dump(mode="json", by_alias=True, exclude_none=True)
                for r in resources_res.resources
            }
            panel_res = res_by_uri["ui://skyfall/panel.html"]
            assert panel_res["mimeType"] == "text/html;profile=mcp-app"
            assert panel_res["_meta"] == {"ui": {"prefersBorder": False}}

            read_res = await c.read_resource("ui://skyfall/panel.html")
            block = read_res.contents[0]
            assert block.mimeType == "text/html;profile=mcp-app"
            html = block.text
            assert html and len(html.encode("utf-8")) < 500 * 1024
            assert not re.search(r"<script[^>]+src=", html, re.IGNORECASE)
            assert not re.search(r"<link[^>]+href=['\"]https?:", html, re.IGNORECASE)
            assert "ui/initialize" in html and "ui/notifications/initialized" in html
            assert "--color-background-primary" in html
            assert "Skyfall stays silent" in html
            assert "Screen-edge glow" in html
            assert "Cursor physics" in html

    asyncio.run(run())


def test_skyfall_panel_tabs_shield_and_do_bridge(monkeypatch):
    import freefall.mcp as mcp_mod

    recorded: list[tuple[str, str, dict | None, dict | None]] = []

    async def fake_ensure(*, wait_s: float = 12.0):
        return {"ok": True, "running": True}

    async def fake_bridge(endpoint, payload=None, *, method="POST", params=None, timeout=35.0):
        recorded.append((method.upper(), endpoint, payload, params))
        if endpoint == "/v1/status":
            return {
                "ok": True,
                "running": True,
                "voiceSilenced": True,
                "micCaptureEnabled": False,
                "mode": "drive",
                "provider": "gemini",
                "planLabel": "Google Gemini",
                "connected": True,
                "displaysCount": 2,
                "activeApp": "Chrome",
                "windowTitle": "Antigravity — Chrome",
                "driveConsent": True,
                "numbersVisible": False,
                "shield": {"shielded": False, "paused": False, "autoShielded": False, "shieldEnabled": True, "reason": ""},
            }
        if endpoint == "/v1/windows":
            return {
                "ok": True,
                "activeApp": "Chrome",
                "openWindows": [{"hwnd": 101, "pid": 12, "appName": "Chrome", "title": "GitHub"}],
                "topControls": [{"n": 1, "role": "Button", "title": "Submit", "enabled": True}],
                "browserTabs": [{"hwnd": 101, "browser": "chrome", "index": 1, "title": "GitHub", "selected": True}],
            }
        if endpoint == "/v1/tabs":
            return {
                "ok": True,
                "tabs": [
                    {"hwnd": 101, "browser": "chrome", "index": 1, "title": "GitHub", "selected": True},
                    {"hwnd": 101, "browser": "chrome", "index": 2, "title": "YouTube", "selected": False},
                ],
                "count": 2,
                "elapsedMs": 14,
            }
        if endpoint == "/v1/tabs/close":
            return {"ok": True, "closedCount": 1, "closedTitles": ["YouTube"], "remainingTabs": [], "elapsedMs": 22}
        if endpoint == "/v1/tabs/select":
            return {"ok": True, "tab": {"hwnd": 101, "browser": "chrome", "index": 1, "title": "GitHub", "selected": True}, "elapsedMs": 11}
        if endpoint == "/v1/activity":
            return {
                "ok": True,
                "totalActions": 3,
                "zeroTokenPct": 100,
                "p50Ms": 14,
                "timeline": [{"at": 1700000000000, "lane": "L0", "action": "switch to Chrome", "ok": True, "elapsedMs": 14, "detail": "Chrome"}],
            }
        if endpoint == "/v1/screenshot":
            return {
                "ok": True,
                "shielded": False,
                "reason": "",
                "jpegBase64": "AAAA",
                "dataUrl": "data:image/jpeg;base64,AAAA",
                "width": 1280,
                "height": 720,
                "activeApp": "Chrome",
                "passwordRectsMasked": 1,
                "capturedAt": 1700000000000,
            }
        if endpoint == "/v1/shield":
            paused_val = True if payload and payload.get("paused") else False
            return {"ok": True, "paused": paused_val, "shielded": paused_val, "autoShielded": False, "shieldEnabled": True, "reason": ""}
        if endpoint == "/v1/do":
            return {"ok": True, "lane": "L0", "mode": (payload or {}).get("mode") or "drive", "elapsedMs": 12, "reply": "Switched to Chrome.", "appName": "Chrome"}
        if endpoint == "/v1/batch":
            cmds = (payload or {}).get("commands") or []
            return {"ok": True, "total": len(cmds), "succeeded": len(cmds), "parallelCount": len(cmds), "elapsedMs": 19}
        if endpoint == "/v1/workspaces":
            return {"ok": True, "workspaces": [{"name": "coding"}, {"name": "focus"}], "placed": 2}
        if endpoint == "/v1/workflows":
            return {"ok": True, "workflows": [{"name": "tidy tabs", "steps": ["close duplicate tabs"]}], "pull": {"imported": 1}, "push": {"pushed": 1}}
        if endpoint == "/v1/audio":
            return {"ok": True, "volume": 55, "muted": False}
        if endpoint == "/v1/clipboard":
            return {"ok": True, "count": 1, "items": [{"index": 1, "preview": "hello"}]}
        if endpoint == "/v1/routines":
            return {"ok": True, "routines": [{"name": "tidy", "command": "close duplicate tabs", "intervalMin": 30}]}
        return None

    monkeypatch.setattr(mcp_mod, "_ensure_desktop_running", fake_ensure)
    monkeypatch.setattr(mcp_mod, "_call_desktop_bridge", fake_bridge)

    async def run():
        async with (
            client() as (_ws, s),
            create_connected_server_and_client_session(build(s)) as c,
        ):
            panel_res = await c.call_tool("skyfall_panel", {})
            assert not panel_res.isError
            assert "Full Control" in panel_res.content[0].text
            assert panel_res.structuredContent["running"] is True
            assert panel_res.structuredContent["voiceSilenced"] is True
            assert len(panel_res.structuredContent["tabs"]) == 2
            assert len(panel_res.structuredContent["openWindows"]) == 1

            state_res = await c.call_tool("skyfall_panel_state", {})
            assert not state_res.isError
            assert state_res.structuredContent["activity"]["totalActions"] == 3

            shot_res = await c.call_tool("skyfall_screenshot", {})
            assert not shot_res.isError
            assert shot_res.structuredContent["dataUrl"] == "data:image/jpeg;base64,AAAA"

            assert not (await c.call_tool("skyfall_tabs", {"action": "list"})).isError
            assert not (await c.call_tool("skyfall_tabs", {"action": "close_active"})).isError
            assert not (await c.call_tool("skyfall_tabs", {"action": "close_except_first", "keep_first": 3})).isError
            assert not (await c.call_tool("skyfall_tabs", {"action": "close_index", "index": 2, "browser": "chrome"})).isError
            assert not (await c.call_tool("skyfall_tabs", {"action": "close_query", "query": "instagram"})).isError
            assert not (await c.call_tool("skyfall_tabs", {"action": "select", "index": 1})).isError
            assert (await c.call_tool("skyfall_tabs", {"action": "close_except_first"})).isError
            assert (await c.call_tool("skyfall_tabs", {"action": "close_index", "index": 0})).isError
            assert (await c.call_tool("skyfall_tabs", {"action": "select"})).isError

            assert not (await c.call_tool("skyfall_shield", {})).isError
            assert not (await c.call_tool("skyfall_shield", {"paused": True})).isError
            assert not (await c.call_tool("skyfall_shield", {"toggle": True})).isError

            do_default = await c.call_tool("skyfall_do", {"command": "switch to Chrome"})
            assert not do_default.isError
            do_guided = await c.call_tool("skyfall_do", {"command": "show numbers", "mode": "guide"})
            assert not do_guided.isError

            batch_res = await c.call_tool("skyfall_batch", {"commands": ["workspace coding", "set volume 55"]})
            assert not batch_res.isError
            assert json.loads(batch_res.content[0].text)["total"] == 2

            ws_res = await c.call_tool("skyfall_workspace", {"action": "apply", "name": "coding"})
            assert not ws_res.isError
            assert json.loads(ws_res.content[0].text)["placed"] == 2

            audio_res = await c.call_tool("skyfall_os", {"action": "audio_volume", "level": 55})
            assert not audio_res.isError
            assert json.loads(audio_res.content[0].text)["volume"] == 55

            clip_res = await c.call_tool("skyfall_os", {"action": "clipboard_history"})
            assert not clip_res.isError
            assert json.loads(clip_res.content[0].text)["count"] == 1

            rt_res = await c.call_tool("skyfall_os", {"action": "routine_create", "name": "tidy", "command": "close duplicate tabs", "interval_min": 30})
            assert not rt_res.isError
            assert json.loads(rt_res.content[0].text)["routines"][0]["name"] == "tidy"

            wf_sync = await c.call_tool("skyfall_workflows", {"action": "sync_atlas"})
            assert not wf_sync.isError
            assert json.loads(wf_sync.content[0].text)["push"]["pushed"] == 1

    asyncio.run(run())

    assert ("POST", "/v1/tabs/close", {"activeOnly": True}, None) in recorded
    assert ("POST", "/v1/tabs/close", {"keepFirst": 3}, None) in recorded
    assert ("POST", "/v1/tabs/close", {"index": 2, "browser": "chrome"}, None) in recorded
    assert ("POST", "/v1/tabs/close", {"query": "instagram"}, None) in recorded
    assert ("POST", "/v1/tabs/select", {"index": 1}, None) in recorded
    assert ("GET", "/v1/shield", None, None) in recorded
    assert ("POST", "/v1/shield", {"paused": True}, None) in recorded
    assert ("POST", "/v1/shield", {}, None) in recorded
    # When mode is omitted on skyfall_do, do NOT send mode=None so desktop runs live in drive/background
    assert ("POST", "/v1/do", {"command": "switch to Chrome"}, None) in recorded
    assert ("POST", "/v1/do", {"command": "show numbers", "mode": "guide"}, None) in recorded
