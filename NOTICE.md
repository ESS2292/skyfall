# Skyfall Third-Party Notices

Skyfall incorporates and adapts MIT-licensed code, architectural patterns, and pinned open-source dependencies from:

1. **Freefall** (`walidboulanouar/freefall`, `v0.3.0`, MIT License) — local WebSocket brain, wire protocol v1, multi-provider streaming adapters, fast Decider safety gate, and FastMCP server foundation (`brain/LICENSE.freefall`).
2. **Opensky** (`saadkamal/opensky`, `v0.9.2`, MIT License) — Windows dual-cursor `ClipCursor` borrowing, TOCTOU pre-action verification concepts, and isolated anti-clickjacking approval UX patterns (`LICENSE.opensky`).

## Pinned Runtime & Packaging Dependencies

- **Desktop Runtime (`desktop/package.json`):**
  - `electron` (`^45.7.0`, MIT License) — multi-monitor click-through overlays, DPAPI `safeStorage`, and packaging runtime.
  - `electron-updater` (`^6.8.11`, MIT License) — background GitHub Releases differential/NSIS updater.
  - `koffi` (`^3.5.0`, MIT License) — direct Win32 `user32.dll` / `dwmapi.dll` FFI bindings.
  - `ws` (`^8.23.2`, MIT License) — loopback WebSocket bridge for Brain and Browser Companion.
- **MCP App UI (`brain/src/freefall/mcp/ui/package.json`):**
  - `@modelcontextprotocol/ext-apps` (MIT License) — SEP-1865 MCP App iframe JSON-RPC bridge bundled into single-file `dist/panel.html`.
- **Python Brain & MCP Server (`brain/pyproject.toml`):**
  - All Python wheels are exact-version pinned (`mcp==1.30.0`, `pydantic==2.14.4`, `httpx==0.29.0`, `websockets==15.0.1`, `pillow==13.0.0`, `mss==10.2.0`, `pywin32==312`, `cryptography==51.0.1`, `uvicorn==0.57.0`, `starlette==1.10.0`) under permissive MIT / BSD / Apache-2.0 licenses.
- **Native Windows Helpers (`native/`):**
  - `skyfall-uia.exe`, `skyfall-hook.exe`, and `skyfall-native-host.exe` compile directly against built-in Windows `.NET Framework 4.x` (`UIAutomationClient`, `System.Drawing`, `Windows.Media.Ocr` WinRT) with zero external NuGet packages.

No proprietary or copyleft third-party desktop-agent code is embedded in Skyfall.
