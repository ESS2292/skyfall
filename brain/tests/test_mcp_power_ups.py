"""Verify the six power-ups reach Skyfall Desktop through MCP: folder cleaner, Turbo/YOLO modes,
step-by-step coach + screen notes, and the Clean Page Reader."""

from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, patch

from freefall.mcp import Bridge, build


def test_power_ups_route_to_desktop_bridge():
    async def run():
        server = build(bridge=Bridge())
        calls: list[tuple[str, dict | None, str]] = []

        async def fake_bridge(route, payload=None, method="GET", params=None, timeout=10.0):
            calls.append((route, payload, method))
            return {"ok": True, "route": route}

        with (
            patch("freefall.mcp._ensure_desktop_running", new=AsyncMock(return_value=None)),
            patch("freefall.mcp._call_desktop_bridge", side_effect=fake_bridge),
        ):
            results = [
                await server.call_tool("skyfall_os", {"action": "organize_desktop"}),
                await server.call_tool("skyfall_os", {"action": "organize_preview", "query": "downloads"}),
                await server.call_tool("skyfall_os", {"action": "organize_undo"}),
                await server.call_tool("skyfall_os", {"action": "turbo_on"}),
                await server.call_tool("skyfall_os", {"action": "yolo_on", "minutes": 30}),
                await server.call_tool("skyfall_os", {"action": "modes_status"}),
                await server.call_tool(
                    "skyfall_coach",
                    {
                        "action": "start",
                        "title": "Turn on Bluetooth",
                        "steps": [{"text": "Open Settings", "doneWhen": "Settings"}, "Click Bluetooth & devices"],
                    },
                ),
                await server.call_tool(
                    "skyfall_coach",
                    {"action": "notes", "notes": [{"text": "Not accurate", "near": "GDP grew 9%", "kind": "false"}]},
                ),
                await server.call_tool("skyfall_browser", {"action": "read_clean", "max_chars": 20000}),
                await server.call_tool("skyfall_os", {"action": "incognito_off"}),
                await server.call_tool("skyfall_os", {"action": "incognito_on"}),
            ]

        assert calls[0] == ("/v1/organize", {"action": "clean", "target": "desktop"}, "POST")
        assert calls[1] == ("/v1/organize", {"action": "preview", "target": "downloads"}, "POST")
        assert calls[2] == ("/v1/organize", {"action": "undo"}, "POST")
        assert calls[3] == ("/v1/modes", {"action": "turbo_on"}, "POST")
        assert calls[4] == ("/v1/modes", {"action": "yolo_on", "minutes": 30}, "POST")
        assert calls[5] == ("/v1/modes", {"action": "status"}, "POST")
        assert calls[6][0] == "/v1/coach"
        assert calls[6][1]["action"] == "start"
        assert len(calls[6][1]["steps"]) == 2
        assert calls[7][1]["notes"][0]["near"] == "GDP grew 9%"
        assert calls[8] == ("/v1/browser", {"action": "read_clean", "maxChars": 20000}, "POST")
        assert calls[9] == ("/v1/modes", {"action": "incognito_off"}, "POST")
        assert calls[10] == ("/v1/modes", {"action": "incognito_on"}, "POST")

        for res in results:
            blocks = res[0] if isinstance(res, tuple) else res
            assert json.loads(blocks[0].text)["ok"] is True

    asyncio.run(run())
