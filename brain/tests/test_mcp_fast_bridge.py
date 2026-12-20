"""Fast keep-alive Antigravity -> Skyfall bridge client: speed, reuse, and never-double-execute safety."""

import asyncio
import json
import os
import time

import pytest

from freefall import mcp as m


class _FakeBridge:
    """Tiny HTTP/1.1 keep-alive server that mimics the Skyfall loopback bridge."""

    def __init__(self, token: str):
        self.token = token
        self.connections = 0
        self.requests: list[tuple[str, str, dict]] = []
        self.server = None
        self.port = 0
        self.writers: list[asyncio.StreamWriter] = []

    async def start(self):
        self.server = await asyncio.start_server(self._handle, "127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]

    async def _handle(self, reader, writer):
        self.connections += 1
        self.writers.append(writer)
        try:
            while True:
                head = await reader.readuntil(b"\r\n\r\n")
                lines = head.decode("latin-1").split("\r\n")
                verb, path, _ = lines[0].split(" ", 2)
                headers = {}
                for line in lines[1:]:
                    if ":" in line:
                        k, v = line.split(":", 1)
                        headers[k.strip().lower()] = v.strip()
                length = int(headers.get("content-length", "0") or 0)
                body = await reader.readexactly(length) if length else b""
                payload = json.loads(body.decode("utf-8")) if body else {}
                if headers.get("authorization") != f"Bearer {self.token}":
                    out, status = {"ok": False, "error": "unauthorized"}, 401
                else:
                    self.requests.append((verb, path, payload))
                    out, status = {"ok": True, "running": True, "echo": payload, "path": path}, 200
                data = json.dumps(out).encode("utf-8")
                writer.write(
                    f"HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {len(data)}\r\n"
                    "Connection: keep-alive\r\n\r\n".encode("latin-1")
                    + data
                )
                await writer.drain()
        except (asyncio.IncompleteReadError, ConnectionError):
            pass
        finally:
            writer.close()

    def drop_all_connections(self):
        for w in self.writers:
            w.close()
        self.writers = []

    async def stop(self):
        self.drop_all_connections()
        self.server.close()
        await self.server.wait_closed()


@pytest.fixture
def bridge_env(tmp_path, monkeypatch):
    token = "t" * 64
    bridge_file = tmp_path / "bridge.json"
    monkeypatch.setenv("SKYFALL_BRIDGE_FILE", str(bridge_file))
    m._bridge_meta_cache["key"] = None
    m._bridge_meta_cache["data"] = None
    m._fast_bridge._idle = []
    m._bridge_last_ok_at = 0.0
    return token, bridge_file


def _write_bridge(bridge_file, port, token, pid=None):
    bridge_file.write_text(json.dumps({"port": port, "token": token, "pid": pid or os.getpid()}), encoding="utf-8")


def test_fast_bridge_reuses_one_warm_socket_and_is_fast(bridge_env):
    token, bridge_file = bridge_env

    async def run():
        fake = _FakeBridge(token)
        await fake.start()
        _write_bridge(bridge_file, fake.port, token)
        try:
            for _ in range(3):
                await m._call_desktop_bridge("/v1/status", method="GET")
            times = []
            for i in range(40):
                t0 = time.perf_counter()
                res = await m._call_desktop_bridge("/v1/do", {"command": f"cmd {i}"})
                times.append((time.perf_counter() - t0) * 1000)
                assert res["ok"] is True and res["echo"] == {"command": f"cmd {i}"}
            times.sort()
            assert fake.connections == 1, "every call should reuse the same warm keep-alive socket"
            assert times[len(times) // 2] < 5.0, f"median {times[len(times) // 2]:.2f} ms over budget"
        finally:
            await fake.stop()

    asyncio.run(run())


def test_stale_socket_retries_once_without_double_execution(bridge_env):
    token, bridge_file = bridge_env

    async def run():
        fake = _FakeBridge(token)
        await fake.start()
        _write_bridge(bridge_file, fake.port, token)
        try:
            assert (await m._call_desktop_bridge("/v1/do", {"command": "first"}))["ok"] is True
            fake.drop_all_connections()  # server closes the idle keep-alive socket
            await asyncio.sleep(0.05)
            res = await m._call_desktop_bridge("/v1/do", {"command": "second"})
            assert res["ok"] is True
            executed = [p["command"] for (_, path, p) in fake.requests if path == "/v1/do"]
            assert executed == ["first", "second"], executed
        finally:
            await fake.stop()

    asyncio.run(run())


def test_offline_bridge_returns_none_and_ensure_fast_path_skips_network(bridge_env, monkeypatch):
    token, bridge_file = bridge_env

    async def run():
        # Offline: nothing listening -> clean None (no exception), last-ok cleared.
        _write_bridge(bridge_file, 1, token)
        assert await m._call_desktop_bridge("/v1/status", method="GET", timeout=1.0) is None
        assert m._bridge_last_ok_at == 0.0

        fake = _FakeBridge(token)
        await fake.start()
        _write_bridge(bridge_file, fake.port, token, pid=os.getpid())
        try:
            await m._call_desktop_bridge("/v1/status", method="GET")
            before = len(fake.requests)
            st = await m._ensure_desktop_running()
            assert st["running"] is True and st.get("fast") is True
            assert len(fake.requests) == before, "fast ensure must not spend a network round trip"
        finally:
            await fake.stop()

    asyncio.run(run())
