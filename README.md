<p align="center">
  <img src="./plugin/assets/logo.svg" width="92" height="92" alt="Skyfall Logo" />
</p>

<h1 align="center">Skyfall for Antigravity</h1>

<p align="center">
  <strong>Zero-token Windows desktop &amp; browser automation built natively for Google Antigravity.</strong>
</p>

<p align="center">
  <a href="https://github.com/ESS2292/skyfall/actions/workflows/ci.yml"><img src="https://github.com/ESS2292/skyfall/actions/workflows/ci.yml/badge.svg" alt="Skyfall Windows CI" /></a>
  <a href="https://github.com/ESS2292/skyfall/releases/latest"><img src="https://img.shields.io/github/v/release/ESS2292/skyfall?color=8ab4f8&label=release" alt="Latest Release" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-5bd694" alt="MIT License" /></a>
  <a href="./PRIVACY.md"><img src="https://img.shields.io/badge/telemetry-0%25%20local--first-537fc4" alt="100% Local-First" /></a>
</p>

---

Skyfall is an open-source, MIT-licensed, Windows-first real-time desktop and browser automation engine designed for **Google Antigravity** (chat + Voice Calls) with an embedded MCP App Control Panel (`ui://skyfall/panel.html`).

Instead of streaming continuous cloud video and burning monthly quota while idle, Skyfall routes every command through a **6-lane local-first engine** — executing everyday desktop, browser, OCR, audio, clipboard, and workspace actions in milliseconds at **0 LLM tokens** and **0% idle GPU**, escalating to password-masked vision only when genuinely needed.

## Architecture: 6-Lane Hybrid Engine

```mermaid
flowchart LR
    AGY["Antigravity Chat / Voice / Control Panel"] --> MCP["skyfall-desktop MCP (127.0.0.1 Bearer)"]
    MCP --> R{"6-Lane Hybrid Router"}
    R --> L0["L0 Instant & Playbooks (<15 ms · 0 tok)"]
    R --> L1["L1 Deep Windows UIA (<40 ms · 0 tok)"]
    R --> L2["L2 Browser Companion DOM (<20 ms · 0 tok)"]
    R --> L15["L1.5 WinRT OCR (<40 ms · 0 tok)"]
    R --> L3["L3 Confirmed PowerShell (Approval Card)"]
    R --> L4["L4 On-Demand Vision (Budget-Capped · 0% Idle GPU)"]
    L1 -. "state_id guard" .-> G["Privacy Shield · Read-Only Scope · Redacted Audit"]
    L2 -. "state_id + fill verify" .-> G
    L4 -. "BGRA password blackout" .-> G
```

| Lane | Speed | LLM Tokens | What It Handles |
| --- | --- | --- | --- |
| **L0 — Instant & Playbooks** | `<15 ms` | `0` | App/URL launch, window switching, shortcuts, 3-monitor + Chrome tab workspace snapshots, and recordable parameterized local macros |
| **L1 — Deep Native Windows UIA** | `<40 ms` | `0` | Deep-tree control discovery (up to 4,800 nodes, dialog/main-pane prioritized) + background Chrome/Edge/Brave tab listing, switching, and closing without stealing focus |
| **L1.5 — Built-In Windows WinRT OCR** | `<40 ms` | `0` | Native `Windows.Media.Ocr` text reading and coordinate targeting for canvas/custom-drawn apps — zero extra models or RAM |
| **L2 — Everyday Browser Companion** | `<20 ms` | `0` | Manifest V3 extension + zero-config `HKCU` Native Messaging Host for Shadow DOM, iframes, virtualized dashboards, duplicate-tab cleanup, tab groups, background-tab DOM control, `state_id` + fill verification, and Zero-Knowledge Secret Relay |
| **L3 — Confirmed PowerShell** | `<150 ms` | `0` | Hard-policy command guard + isolated anti-clickjacking approval card before executing any shell command |
| **L4 — On-Demand Vision Brain** | On demand | Capped | Diff-gated, password-masked visual fallback with hard per-task step/frame/token caps (**0% idle GPU**) |

## Key Capabilities

- **Native Antigravity Control Panel (`ui://skyfall/panel.html`):** Embedded side-pane and sidebar UI with live tab manager (`Close dupes`, `Close active`, `Keep first 3`), 3-monitor + tab workspaces, local playbook recorder/replay, WinRT OCR trigger, passive watchers, **Read-Only Scope** switch, and on-demand password-masked screen preview.
- **100% Antigravity Voice (Zero Mic Contention):** Skyfall Desktop stays completely silent (local TTS disabled, zero microphone capture) so Antigravity Voice Calls remain uninterrupted.
- **Passive Screen Watchers (0% Idle GPU):** Diff-gated `tab_text`, `ocr_text`, and `visual_change` triggers with zero idle timers and automatic one-shot completion.
- **Zero-Knowledge Secret Relay:** Copies credentials/API keys from a source tab to a target input after explicit approval and immediately wipes the clipboard — secret values never touch an LLM context.
- **Multi-Monitor 60 Hz Overlays:** Per-display click-through overlays (`WDA_EXCLUDEFROMCAPTURE`) with ambient state edge glow, spring-damped pointer with instant human-mouse-override fade, frosted spotlight guides, and `#1..#N` UIA control badges.
- **Fail-Closed Privacy Shield & Reliability Guards:** Auto-pauses capture on password managers (1Password, Bitwarden, KeePass) and UAC prompts, blacks out password fields pixel-for-pixel pre-JPEG, protects clicks with `<1 ms` `state_id` stale-UI checks + 0-token post-action fill verification, persists a redacted local audit log (`~/.freefall/audit.jsonl`), enforces hard per-task L4 Vision budget caps, and offers a 1-click **Read-Only Scope** + `Esc×2` hard stop.

## Quick Start (Windows 10/11)

### Prerequisites
- Windows 10 or 11 (x64)
- Python 3.11+, Node.js 20+, Git for Windows
- Google Antigravity (`agy` CLI / Desktop App)

### One-Line PowerShell Install

```powershell
irm https://raw.githubusercontent.com/ESS2292/skyfall/main/scripts/bootstrap.ps1 | iex
```

Or clone manually and run the installer:

```powershell
git clone https://github.com/ESS2292/skyfall.git
cd skyfall
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 -CreateDesktopShortcut -Launch
```

This creates `brain/.venv`, installs Electron desktop dependencies, compiles `native/skyfall-uia/skyfall-uia.exe`, installs the Antigravity plugin into `~/.gemini/config/plugins/skyfall`, and runs `agy plugin validate --strict`.

### Browser Companion Extension (Chrome / Edge / Brave)

Every GitHub Release ships a Chrome Web Store-ready archive (`skyfall-extension-v*.zip`) with full `16/32/48/128px` icons and [`PRIVACY.md`](./PRIVACY.md):

1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select `extension/` (or unzip `skyfall-extension-v*.zip` from [Releases](https://github.com/ESS2292/skyfall/releases/latest)).
3. Skyfall automatically registers the user-scoped `HKCU` Native Messaging Host (`com.skyfall.bridge`) on launch so Chrome, Edge, and Brave auto-pair with zero manual codes.

## Antigravity Plugin Distribution

The portable Antigravity plugin bundle lives in [`plugin/`](./plugin/) and is indexed by [`marketplace.json`](./marketplace.json).

```powershell
# Validate the plugin bundle directly from GitHub
agy plugin validate https://github.com/ESS2292/skyfall/tree/main/plugin --strict

# Validate the SHA-256-pinned marketplace catalog
agy plugin validate https://raw.githubusercontent.com/ESS2292/skyfall/main/marketplace.json --strict

# Install the plugin from a local clone
agy plugin install .\plugin
```

## Running Tests

```powershell
# Desktop unit & integration tests (66 tests, including native UIA + WinRT OCR v3.0)
cd desktop
node --test test\*.test.js

# Python MCP & Brain tests (60 tests)
cd ..\brain
.\.venv\Scripts\pytest.exe tests\test_mcp_phase7.py tests\test_mcp_phase6.py tests\test_mcp_observe_fallback.py tests\test_mcp_tool_errors.py tests\test_mcp_decide_label.py tests\test_mcp_task_outcome.py tests\test_server.py -q
```

## Security, Privacy & License

- **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) (100% local-first, zero cloud telemetry)
- **Security Architecture & Reporting:** [SECURITY.md](./SECURITY.md)
- **License & Third-Party Notices:** [MIT License](./LICENSE) · [NOTICE.md](./NOTICE.md)
