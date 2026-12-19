# Skyfall for Antigravity

An open-source, MIT-licensed, Windows-first real-time desktop and browser automation engine built natively for **Google Antigravity** (chat + Voice Calls) with an embedded MCP App Control Panel.

Skyfall replaces continuous cloud video streaming with a **token-first multi-lane local engine** — executing everyday desktop, browser, OCR, audio, clipboard, and workspace actions in milliseconds at **0 LLM tokens** and **0% idle GPU**, escalating to vision only when genuinely needed.

## Architecture: 6-Lane Hybrid Engine

| Lane | Speed | LLM Tokens | What It Handles |
| --- | --- | --- | --- |
| **L0 — Instant & Playbooks** | `<15 ms` | `0` | App/URL launch, window switching, shortcuts, 3-monitor + Chrome tab workspace snapshots, and recordable parameterized local macros |
| **L1 — Deep Native Windows UIA** | `<40 ms` | `0` | Deep-tree control discovery (up to 4,800 nodes, dialog/main-pane prioritized) + background Chrome/Edge/Brave tab listing, switching, and closing without stealing focus |
| **L1.5 — Built-In Windows WinRT OCR** | `<40 ms` | `0` | Native `Windows.Media.Ocr` text reading and coordinate targeting for canvas/custom-drawn apps — zero extra models or RAM |
| **L2 — Everyday Browser Companion** | `<20 ms` | `0` | Manifest V3 extension + zero-config `HKCU` Native Messaging Host for Shadow DOM, iframes, virtualized dashboards, duplicate-tab cleanup, tab groups, background-tab DOM control, and Zero-Knowledge Secret Relay |
| **L3 — Confirmed PowerShell** | `<150 ms` | `0` | Hard-policy command guard + isolated anti-clickjacking approval card before executing any shell command |
| **L4 — On-Demand Vision Brain** | On demand | Capped | Diff-gated, password-masked visual fallback that only captures frames while an active vision task is running (**0% idle GPU**) |

## Key Capabilities

- **Native Antigravity Control Panel (`ui://skyfall/panel.html`):** Embedded side-pane and sidebar UI with live tab manager (`Close dupes`, `Close active`, `Keep first 3`), 3-monitor + tab workspaces, local playbook recorder/replay, WinRT OCR trigger, passive watcher controls, and on-demand password-masked screen preview.
- **100% Antigravity Voice (Zero Mic Contention):** Skyfall Desktop stays completely silent (local TTS disabled, zero microphone capture) so Antigravity Voice Calls remain uninterrupted.
- **Passive Screen Watchers (0% Idle GPU):** Diff-gated `tab_text`, `ocr_text`, and `visual_change` triggers with zero idle timers and automatic one-shot completion.
- **Zero-Knowledge Secret Relay:** Copies credentials/API keys from a source tab to a target input after explicit approval and immediately wipes the clipboard — secret values never touch an LLM context.
- **Multi-Monitor 60 Hz Overlays:** Per-display click-through overlays (`WDA_EXCLUDEFROMCAPTURE`) with ambient state edge glow, spring-damped pointer with instant human-mouse-override fade, frosted spotlight guides, and `#1..#N` UIA control badges.
- **Fail-Closed Privacy Shield & Reliability Guards:** Auto-pauses capture on password managers (1Password, Bitwarden, KeePass) and UAC prompts, blacks out password fields pixel-for-pixel pre-JPEG, protects clicks with `<1 ms` `state_id` stale-UI checks + 0-token post-action fill verification, persists a redacted local audit log (`~/.freefall/audit.jsonl`), enforces hard per-task L4 Vision budget caps, and offers a 1-click **Read-Only Scope** + `Esc×2` hard stop.

## Quick Start (Windows 10/11)

### Prerequisites
- Windows 10 or 11 (x64)
- Python 3.11+
- Node.js 20+
- Google Antigravity (`agy` CLI / Desktop App)

### One-Command Install

```powershell
git clone https://github.com/ESS2292/skyfall.git
cd skyfall
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -CreateDesktopShortcut -Launch
```

This sets up `brain/.venv`, installs Electron desktop dependencies, compiles `native/skyfall-uia/skyfall-uia.exe`, installs the Antigravity plugin into `~/.gemini/config/plugins/skyfall`, and runs `agy plugin validate --strict`.

### Load the Everyday Browser Companion (Optional, Recommended)
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder in your cloned repo.
3. Skyfall automatically registers the user-scoped `HKCU` Native Messaging Host (`com.skyfall.bridge`) on launch so Chrome, Edge, and Brave auto-pair with zero manual codes.

## Antigravity Plugin Distribution

The portable Antigravity plugin bundle lives in [`plugin/`](./plugin/) and is indexed by [`marketplace.json`](./marketplace.json).

Validate directly from GitHub with the Antigravity CLI:

```powershell
# Validate the plugin bundle directly from GitHub
agy plugin validate https://github.com/ESS2292/skyfall/tree/main/plugin --strict

# Validate the marketplace catalog
agy plugin validate https://raw.githubusercontent.com/ESS2292/skyfall/main/marketplace.json --strict

# Install the plugin from a local clone
agy plugin install .\plugin
```

> **Note:** If you install the portable `./plugin` directory directly via `agy plugin install .\plugin`, ensure `freefall` is installed into your default `python` (`pip install -e ./brain`), or run `.\scripts\install.ps1` to wire the plugin automatically to `brain/.venv/Scripts/python.exe`.

## Running Tests

```powershell
# Desktop unit & integration tests (60 tests, including native UIA + WinRT OCR v3.0)
cd desktop
node --test test\*.test.js

# Python MCP & Brain tests (59 tests)
cd ..\brain
.\.venv\Scripts\pytest.exe tests\test_mcp_phase6.py tests\test_mcp_observe_fallback.py tests\test_mcp_tool_errors.py tests\test_mcp_decide_label.py tests\test_mcp_task_outcome.py tests\test_server.py -q
```

## License & Notices

Released under the [MIT License](./LICENSE). See [NOTICE.md](./NOTICE.md) for third-party MIT-licensed components.
