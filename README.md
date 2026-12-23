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

<p align="center">
  <img src="./docs/assets/skyfall-demo.gif" width="880" alt="Skyfall v3.0 Control Panel and 6-Lane Zero-Token Engine" />
</p>

---

Skyfall is an open-source, MIT-licensed, Windows-first real-time desktop and browser automation engine designed for **Google Antigravity** (chat + Voice Calls) with an embedded MCP App Control Panel (`ui://skyfall/panel.html`).

Instead of streaming continuous cloud video and burning monthly quota while idle, Skyfall routes every command through a **6-lane local-first real-time engine** — executing everyday desktop, browser, OCR, audio, clipboard, multi-step planning, and multi-monitor workspace actions in milliseconds at **0 Skyfall model requests** (`58/60` = `96.67%` deterministic zero-model routing coverage on the published 60-command everyday benchmark, with `35/35` safely attempted disposable commands independently verified and `23` live-user-environment commands skipped during unattended runs) and **0% idle GPU**, with an optional strict **Zero-Cloud Mode**.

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
| **L0 — Instant, Spatial & Playbooks** | `1–4 ms` | `0` | App/URL launch, spatial window targeting (`window on the left`, `close the app above Chrome`), 8-step RAM-only follow-up memory (`go back to that`, `no, the other one`), shortcuts, 3-monitor + Chrome tab workspace snapshots, and recordable parameterized local macros |
| **L1 — Deep Native Windows UIA** | `12–35 ms` | `0` | Warm pre-bound control discovery (up to 4,800 nodes, dialog/main-pane prioritized), cursor-context pointing (`click this`, `read this`, `type "hi" here`), and background Chrome/Edge/Brave tab fallback |
| **L1.5 — Built-In Windows WinRT OCR** | `<40 ms` | `0` | Native `Windows.Media.Ocr` text reading and coordinate targeting for canvas/custom-drawn apps — zero extra models or RAM |
| **L2 — Everyday Browser Companion** | `1–15 ms` | `0` | Manifest V3 extension + zero-dependency 6 KB native `skyfall-native-host.exe` (`HKCU`) for **1.1 ms** tab listing/switching/closing, Shadow DOM, iframes, virtualized dashboards, duplicate-tab cleanup, tab groups, background-tab DOM control, `state_id` + fill verification, and Zero-Knowledge Secret Relay |
| **L3 — Confirmed PowerShell** | `<150 ms` | `0` | Hard-policy command guard + isolated anti-clickjacking approval card before executing any shell command |
| **L4 — On-Demand Vision Brain** | `~60 ms` capture | Capped | Native Win32 GDI single-monitor capture with server-side UIA password scan + pixel blackout, diff-gating, and hard per-task step/frame/token caps (**0% idle GPU**) |

## Project Ascension (`v3.2.0`) — Real-Time Local-First Architecture

- **Continuous Local Perception & Masked Target ROI (`~16.7 ms` p50):** Adaptive event-driven cadence (`verifying` -> `settling` -> `interactive` -> `steady` -> `suspended` 0 Hz), native 16×16 pre-JPEG `LockBits` luma diffing (`skipJpeg`), mixed-DPI/negative-origin/portrait multi-monitor topology (`move window to monitor 2`), and target-focused masked ROI crops (>90% fewer pixels than full-monitor screenshots).
- **Real-Time Compound Instructions & Live Corrections:** Compiled 8.5 KB `skyfall-hook.exe` (`~112 ms` p50 verified async hook-to-effect), quote-safe compound decomposition (*"Open Notepad and type hello"*), ambiguity/conditional/alternative/negation guards, atomic in-flight Hook↔MCP coalescing, and live corrections (*"actually, open Edge instead"*, *"wait, stop typing"*, *"go back"*).
- **Persistent RAM-Only Agent Runtime & Strict Zero-Cloud Mode:** Bounded RAM-only interactive sessions (wiped on session end), streamed `ActionEnvelope` validation, multi-resource lock scheduler (`pointer`, `keyboard`, `clipboard`, `uia`, `browser`), deterministic `LocalMultiStepPlanner`, 6-ceiling `ContinuationGuard`, and a 1-click **Zero-Cloud** switch guaranteeing `0` silent remote AI or decision API calls.
- **Advanced Native Windows Control & 6-Tier Semantic Targeting:** Smooth speed-customizable pointer (`hover`, mid-drag abort + return-to-origin), full Unicode/emoji UTF-16 surrogate-pair typing, guaranteed `releaseAll()` key/button cleanup, `TextComposer`, `CrossAppWorkflowRunner` with clipboard restoration, and `DOM -> UIA -> WinRT OCR -> Prior -> Local Patch -> Budgeted L4` target resolution.
- **Adversarial Safety, Race-Free Epoch Cancellation & Human Takeover:** Unified `CentralActionAuthorizer` (6 mandatory hard gates never overridden by YOLO), 7-attribute `ObservationBindingGuard`, `<0.02 ms` monotonic `CancellationController` (`Esc×2` drops late AI callbacks), cheapest-signal `LocalResultVerifier` (never trusts bare model assertions), and instant physical mouse/keyboard human takeover.
- **Rich Visual Coaching & Honest Skyfall-Side Telemetry:** Live target-tracking boxes & automatic re-anchoring when controls relocate, step progress bars, transient action receipts, circles/curved arrows/freeform strokes/`#N` badges, 0-token built-in walkthroughs, and a 6-cell Control Panel telemetry strip separating Skyfall model requests, remote decision requests (`0` output tokens ≠ `0` API usage), and measured vs. estimated vs. unavailable token usage.

See [`docs/ascension-capability-matrix.md`](./docs/ascension-capability-matrix.md), [`docs/ascension-benchmarks.md`](./docs/ascension-benchmarks.md), and [`docs/ascension-security-report.md`](./docs/ascension-security-report.md) for full reproducible evidence.

## Phase 15

- **Incognito Shield** starts on. Skyfall skips page reads, screen captures and text recognition when it detects a private window. The browser helper also checks private tabs before it reads them. Change the switch under **Pro → Visuals** or say “turn off incognito shield.” Password protection stays in place.
- **Direct video playback** accepts “play rain sounds video by River” or “play River’s latest video.” Skyfall looks up public results without cookies or redirects. It opens a validated video link or falls back to search if the match is unclear or the four-second limit expires. Plain searches skip the lookup. Neither path uses AI tokens.
- **Trap Shield** checks disguised instructions, fake approvals and attempts to bypass review. It scans hidden text and labels inside open shadow roots. The browser helper checks changes while the tab is visible and reports suspected traps on the next read or inspection. Reload the helper after updating.
- **Turbo Decision** checks the target, external effects, suspicious instructions, the previous step and match clarity together before a vision click. A suspected trap blocks the click. Risky clicks require approval and unclear matches go back to the planner. With a key configured, Turbo can spend up to 2.2 seconds identifying a missed scroll, page, zoom, tab, back or forward request. Back and forward still run only in a browser. The Control Panel shows a one-line timing receipt in the notification and Activity.
- **Shortcut suggestions** appear after a second successful local command or sequence in the session. Say “save shortcut morning” to save the suggested steps, then “morning” to run them. Skyfall skips existing shortcuts, typed secrets and simple commands like “copy.” Suggestions stay in memory until you choose to save one.

## Key Capabilities

- **Desktop tools**
  - **Turbo Decision:** one switch routes quick screen checks ("did that click work?", "which of these buttons?") to Google's non-generative **Gemini Decision 2** model — about **120–170 ms** per check and **0 output tokens** — so the big AI is only used for real planning. Needs a Gemini API key; turns on by itself once one is added.
  - **Hidden Webpage Trap Shield:** before any page or screen text reaches the AI, Skyfall strips invisible characters, finds instructions hidden from people (white-on-white, 1px fonts, off-screen boxes, HTML comments) or aimed at the AI (*"ignore previous instructions…"*), removes them, and tells you.
  - **YOLO Mode:** an opt-in no-popups switch next to Safety Mode. PowerShell, passwords, payments, and permanent deletes **always** still ask, `Esc×2` still stops everything, and it resets to Safety Mode whenever Skyfall restarts.
  - **Instant Desktop & Downloads Cleaner:** *"clean up my desktop"* sorts loose files into Images, Videos, Music, Documents, Installers, Zip Files, and Code in well under a second at **0 tokens**. Shortcuts and folders stay put, nothing is deleted or overwritten, and *"undo cleanup"* puts every file back.
  - **"Watch & Wait for Me" Coach + Screen Notes:** the AI writes the steps once, then Skyfall shows *"Step 2 of 5"* on screen, points at the right button, waits until it sees you finish, and moves on by itself (0 tokens while you work). It can also pin fact-check and chart callouts next to text on screen.
  - **Clean Page Reader + Phone & Camera:** *"read this page"* pulls just the article (headings, lists, tables, links — no menus, ads, or cookie banners) without screenshots, and *"mirror my phone"* / *"open the camera"* opens Windows Phone Link or Camera so coaching, notes, OCR, and clicks work on them.
- **1–3 ms Keep-Alive Local Engine:** Persistent HTTP/1.1 keep-alive MCP bridge (`1.35 ms` hop, `2.4 ms` end-to-end local commands), warm foreground control pre-binding, process-identity caching, and **1.1 ms** Chrome tab operations — protected by automated speed-budget regression tests.
- **Spatial Windows, Cursor Pointing & 8-Step Follow-Up Memory (0 Tokens):**
  - Target windows by screen position across 3 monitors (*"switch to the window on the left"*, *"close the app above Chrome"*).
  - Hover your own cursor and say *"click this"*, *"read this"*, *"focus here"*, or *`type "hello" here`* without affecting background zero-mouse mode.
  - RAM-only 8-step memory supports *"go back to that"*, *"is it done?"*, *"no, the other one"*, and *"do that again"* (never written to disk).
- **Per-App Queued Multitasking & Crash-Proof Self-Healing:** Independent lanes (browser tabs, audio, clipboard, separate apps) execute concurrently while same-app tasks queue FIFO; includes process-level crash shielding, hung-task lock timeouts, automatic native UIA helper respawn, Brain exponential-backoff reconnect, and zero-overhead `/v1/health` checks.
- **Fast Password-Masked Native Screenshots (~60 ms Cold):** Captures only the active monitor via native Win32 GDI directly inside `skyfall-uia.exe`, running a fast server-side UIA password scan (~25 ms) and blacking out password rects pre-JPEG (fail-closed fallback to full walk).
- **Standalone Zero-Prereq Windows Installer & Multi-Client Connect:** Install via one PowerShell line (`scripts/install.ps1`, SHA-256 verified) or `Skyfall-Setup-3.2.0-x64.exe` from [Releases](https://github.com/ESS2292/skyfall/releases/latest) — auto-wires **Google Antigravity** on first launch and connects **Claude Code**, **Cursor**, **OpenAI Codex CLI**, or **Claude Desktop** non-destructively via `Skyfall.exe --connect <client|all>`.
- **Native Antigravity Control Panel (`ui://skyfall/panel.html`):** Embedded side-pane and sidebar UI with a **Simple / Pro** layout toggle, an auto-collapsing **3-Step Setup & Health bar** (1-click Doctor & Auto-Bridge), **Quick-Try** zero-token command chips, live **8-step RAM-only memory** strip, live tab manager (`Close dupes`, `Close active`, `Keep first 3`), 3-monitor + tab workspaces, local playbook recorder/replay, WinRT OCR trigger, passive watchers, **Read-Only Scope** switch, and on-demand password-masked screen preview.
- **100% Antigravity Voice (Zero Mic Contention):** Skyfall Desktop stays completely silent (local TTS disabled, zero microphone capture) so Antigravity Voice Calls remain uninterrupted.
- **Built-In Doctor & Auto-Repair:** Automatically cleans orphaned bridge/control files from dead PIDs on startup and exposes `skyfall_os(action="doctor")` for an instant 0-token health scorecard (`100/100`).
- **Passive Screen Watchers (0% Idle GPU):** Diff-gated `tab_text`, `ocr_text`, and `visual_change` triggers with zero idle timers and automatic one-shot completion.
- **Zero-Knowledge Secret Relay:** Copies credentials/API keys from a source tab to a target input after explicit approval and immediately wipes the clipboard — secret values never touch an LLM context.
- **Multi-Monitor 60 Hz Overlays:** Per-display click-through overlays (`WDA_EXCLUDEFROMCAPTURE`) with ambient state edge glow, spring-damped pointer with instant human-mouse-override fade, frosted spotlight guides, and `#1..#N` UIA control badges.
- **Fail-Closed Privacy Shield & Reliability Guards:** Auto-pauses capture on password managers (1Password, Bitwarden, KeePass) and UAC prompts, blacks out password fields pixel-for-pixel pre-JPEG, protects clicks with `<1 ms` `state_id` stale-UI checks + 0-token post-action fill verification, persists a redacted local audit log (`~/.freefall/audit.jsonl`), enforces hard per-task L4 Vision budget caps, and offers a 1-click **Read-Only Scope** + `Esc×2` hard stop.

## Quick Start (Windows 10/11)

### Option A — Standalone Windows Installer *(Zero Prerequisites — Recommended)*
Run the SHA-256-verified one-line installer in PowerShell:

```powershell
irm https://raw.githubusercontent.com/ESS2292/skyfall/main/scripts/install.ps1 | iex
```

Or download **`Skyfall-Setup-3.2.0-x64.exe`** directly from [GitHub Releases](https://github.com/ESS2292/skyfall/releases/latest).  
It bundles everything (Electron + embedded Python 3.12 + native x64 UIA/OCR, fast native capture & Native Messaging `.exe`s) and auto-wires the Antigravity plugin on first launch.

**Updates:** The installed app checks for a new version once a day and downloads it quietly. It installs when you ask or when you quit Skyfall, never during a task. Use the tray icon, or tell Skyfall *"check for skyfall updates"*, *"update skyfall"* or *"turn off skyfall updates"*. Version 3.1.0 and older can't update themselves, so install the next version once by hand.

### Connect Other AI Clients *(Optional — Non-Destructive)*
Skyfall auto-connects to **Google Antigravity** (flagship experience with native side-pane Control Panel and live Voice Calls). You can also wire Skyfall's `skyfall-desktop` MCP server + rules into other AI tools with one command without changing existing providers or keys:

```powershell
# Standalone installer:
Skyfall.exe --connect <claude-code|cursor|codex|claude-desktop|all|list>

# Or from source:
node scripts/connect.js <claude-code|cursor|codex|claude-desktop|all|list>
```

| Client | MCP Config Updated | Rules Installed |
| --- | --- | --- |
| **Google Antigravity** | `~/.gemini/config/plugins/skyfall/` (auto-wired) | Native Control Panel + `AGENTS.md` + `SKILL.md` |
| **Claude Code** | `~/.claude.json` (`mcpServers.skyfall-desktop`) | Managed block in `~/.claude/CLAUDE.md` |
| **Cursor** | `~/.cursor/mcp.json` (`mcpServers.skyfall-desktop`) | `~/.cursor/rules/skyfall.mdc` |
| **OpenAI Codex CLI** | Managed section in `~/.codex/config.toml` | Managed block in `~/.codex/AGENTS.md` |
| **Claude Desktop** | `%APPDATA%\Claude\claude_desktop_config.json` | — |

### Option B — One-Line Developer Setup (From Source)
Requires Windows 10/11 x64, Python 3.11+, Node.js 20+, and Git:

```powershell
irm https://raw.githubusercontent.com/ESS2292/skyfall/main/scripts/bootstrap.ps1 | iex
```

### Browser Companion Extension (Chrome / Edge / Brave)
Every GitHub Release includes `skyfall-extension-v2.5.0.zip` (plus a full [Chrome Web Store Launch Kit](./docs/chrome-web-store.md)):

1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select `extension/` (or unzip `skyfall-extension-v2.5.0.zip` from [Releases](https://github.com/ESS2292/skyfall/releases/latest)).
3. Skyfall automatically registers the zero-dependency `skyfall-native-host.exe` (`HKCU`, no Node.js required) on launch so Chrome, Edge, and Brave auto-pair with zero manual codes.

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

## Running Tests & Building the Installer Locally

```powershell
# All desktop tests (including native UIA + WinRT OCR + GDI capture + Native Host .exe)
cd desktop
node --test test\*.test.js

# All Python MCP & Brain tests
cd ..\brain
.\.venv\Scripts\pytest.exe tests -q

# Run reproducible Windows performance & everyday-command benchmarks
cd ..
node .\scripts\run-ascension-benchmarks.js

# Build standalone Skyfall-Setup-3.2.0-x64.exe locally
powershell -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
```

## Security, Privacy & License

- **Privacy Policy:** [PRIVACY.md](./PRIVACY.md) (100% local-first, zero cloud telemetry)
- **Security Architecture & Reporting:** [SECURITY.md](./SECURITY.md)
- **Code Signing:** [docs/code-signing.md](./docs/code-signing.md)
- **Chrome Web Store Kit:** [docs/chrome-web-store.md](./docs/chrome-web-store.md)
- **License & Third-Party Notices:** [MIT License](./LICENSE) · [NOTICE.md](./NOTICE.md)
