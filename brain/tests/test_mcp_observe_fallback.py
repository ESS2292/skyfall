"""Verify freefall_observe falls back cleanly to Skyfall Desktop's silent masked /v1/screenshot at 0% idle GPU."""

from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, patch

from freefall.mcp import Bridge, build


def test_freefall_observe_falls_back_to_desktop_masked_screenshot():
    async def run():
        bridge = Bridge()
        server = build(bridge=bridge)

        fake_shot = {
            "ok": True,
            "shielded": False,
            "jpegBase64": "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==",
            "width": 1280,
            "height": 720,
            "activeApp": "chrome",
            "windowTitle": "Test Page",
            "passwordRectsMasked": 1,
            "capturedAt": "2026-12-19T18:00:00.000Z",
        }

        with (
            patch.object(bridge, "_connect_live", new=AsyncMock(return_value=("r", "w", "tok"))),
            patch.object(bridge, "call", new=AsyncMock(side_effect=ValueError("no screen frame"))),
            patch("freefall.mcp._call_desktop_bridge", new=AsyncMock(return_value=fake_shot)),
        ):
            result = await server.call_tool("freefall_observe", {})

        blocks = result[0] if isinstance(result, tuple) else result
        assert len(blocks) == 2
        meta = json.loads(blocks[0].text)
        assert meta["ok"] is True
        assert meta["onDemand"] is True
        assert meta["passwordRectsMasked"] == 1
        assert blocks[1].mimeType == "image/jpeg"
        assert blocks[1].data == fake_shot["jpegBase64"]

    asyncio.run(run())


def test_freefall_observe_respects_privacy_shield_on_fallback():
    async def run():
        bridge = Bridge()
        server = build(bridge=bridge)

        shielded_shot = {
            "ok": False,
            "shielded": True,
            "reason": "1Password active",
            "activeApp": "1Password",
        }

        with (
            patch.object(bridge, "_connect_live", new=AsyncMock(return_value=("r", "w", "tok"))),
            patch.object(bridge, "call", new=AsyncMock(side_effect=ValueError("no screen frame"))),
            patch("freefall.mcp._call_desktop_bridge", new=AsyncMock(return_value=shielded_shot)),
        ):
            result = await server.call_tool("freefall_observe", {})

        blocks = result[0] if isinstance(result, tuple) else result
        assert len(blocks) == 1
        meta = json.loads(blocks[0].text)
        assert meta["ok"] is False
        assert meta["shielded"] is True
        assert "1Password" in meta["reason"]

    asyncio.run(run())
