"""Verify Phase 6 MCP skyfall_os actions (OCR Lane 1.5, Passive Watchers, Native Messaging Host) and panel snapshot."""

from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, patch

from freefall.mcp import Bridge, _collect_panel_snapshot, build


def test_skyfall_os_routes_ocr_watcher_and_native_host():
    async def run():
        server = build(bridge=Bridge())
        calls: list[tuple[str, dict | None, str]] = []

        async def fake_bridge(route, payload=None, method="GET", params=None, timeout=10.0):
            calls.append((route, payload, method))
            return {"ok": True, "route": route, "payload": payload}

        with (
            patch("freefall.mcp._ensure_desktop_running", new=AsyncMock(return_value=None)),
            patch("freefall.mcp._call_desktop_bridge", side_effect=fake_bridge),
        ):
            r_ocr = await server.call_tool("skyfall_os", {"action": "ocr_screen", "query": "Deploy"})
            r_watch = await server.call_tool(
                "skyfall_os",
                {
                    "action": "watcher_start",
                    "name": "ci",
                    "mode": "tab_text",
                    "match_text": "Checks passed",
                    "tab_query": "github",
                    "interval_ms": 4000,
                    "once": True,
                },
            )
            r_nm = await server.call_tool("skyfall_os", {"action": "native_host_install"})

        assert calls[0] == ("/v1/ocr", {"query": "Deploy"}, "POST")
        assert calls[1][0] == "/v1/watcher"
        assert calls[1][1]["action"] == "start"
        assert calls[1][1]["mode"] == "tab_text"
        assert calls[1][1]["matchText"] == "Checks passed"
        assert calls[1][1]["tabQuery"] == "github"
        assert calls[2] == ("/v1/native-host", {"action": "install"}, "POST")

        for res in (r_ocr, r_watch, r_nm):
            blocks = res[0] if isinstance(res, tuple) else res
            parsed = json.loads(blocks[0].text)
            assert parsed["ok"] is True

    asyncio.run(run())


def test_panel_snapshot_includes_recording_and_watchers():
    async def run():
        async def fake_bridge(route, payload=None, method="GET", params=None, timeout=5.0):
            if route == "/v1/status":
                return {"ok": True, "running": True, "mode": "drive", "ocr": {"lane": "L1.5", "ready": True}}
            if route == "/v1/workflows":
                return {"ok": True, "workflows": [{"name": "morning", "steps": ["open chrome"]}], "recording": {"name": "rec1", "stepsCount": 2}}
            if route == "/v1/watcher":
                return {"ok": True, "watches": [{"id": "w1", "name": "ci", "mode": "tab_text"}], "events": []}
            return {"ok": True}

        with patch("freefall.mcp._call_desktop_bridge", side_effect=fake_bridge):
            snap = await _collect_panel_snapshot(auto_launch=False)

        assert snap["ok"] is True
        assert snap["recording"] == {"name": "rec1", "stepsCount": 2}
        assert len(snap["watchers"]) == 1
        assert snap["watchers"][0]["name"] == "ci"

    asyncio.run(run())
