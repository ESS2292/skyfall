"""Verify Phase 7 MCP routing: Read-Only Scope, persistent Audit Ledger, and expected_state_id forwarding."""

from __future__ import annotations

import asyncio
import json
from unittest.mock import AsyncMock, patch

from freefall.mcp import Bridge, build


def test_phase7_mcp_scope_audit_and_expected_state_id():
    async def run():
        server = build(bridge=Bridge())
        calls: list[tuple[str, dict | None, str, dict | None]] = []

        async def fake_bridge(route, payload=None, method="GET", params=None, timeout=10.0):
            calls.append((route, payload, method, params))
            return {"ok": True, "route": route}

        with (
            patch("freefall.mcp._ensure_desktop_running", new=AsyncMock(return_value=None)),
            patch("freefall.mcp._call_desktop_bridge", side_effect=fake_bridge),
        ):
            r_ro = await server.call_tool("skyfall_os", {"action": "scope_read_only"})
            r_rw = await server.call_tool("skyfall_os", {"action": "scope_read_write"})
            r_audit = await server.call_tool("skyfall_os", {"action": "audit_recent", "index": 15})
            r_doc = await server.call_tool("skyfall_os", {"action": "doctor"})
            r_upd = await server.call_tool("skyfall_os", {"action": "update_check"})
            r_browser = await server.call_tool(
                "skyfall_browser",
                {"action": "click", "query": "Save", "expected_state_id": "abc12345"},
            )

        assert calls[0] == ("/v1/scope", {"readOnly": True}, "POST", None)
        assert calls[1] == ("/v1/scope", {"readOnly": False}, "POST", None)
        assert calls[2] == ("/v1/audit", None, "GET", {"limit": 15})
        assert calls[3] == ("/v1/doctor", None, "GET", None)
        assert calls[4] == ("/v1/update-check", None, "GET", None)
        assert calls[5][0] == "/v1/browser"
        assert calls[5][1]["expectedStateId"] == "abc12345"

        for res in (r_ro, r_rw, r_audit, r_doc, r_upd, r_browser):
            blocks = res[0] if isinstance(res, tuple) else res
            assert json.loads(blocks[0].text)["ok"] is True

    asyncio.run(run())
