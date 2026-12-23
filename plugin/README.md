# Skyfall for Antigravity (`skyfall`)

Silent, local-first Windows desktop and browser automation built natively for **Google Antigravity** (chat + Voice Calls) with an embedded MCP App Control Panel.

## Highlights

- **Zero-Token Hybrid Engine (L0–L4) + 1–3 ms Keep-Alive Bridge:**
  - **L0 Instant, Spatial & Playbooks (1–4 ms):** App/URL launch, spatial window targeting (*"switch to the window on the left"*, *"close the app above Chrome"*), 8-step RAM-only follow-up memory (*"go back to that"*, *"no, the other one"*), shortcuts, 3-monitor + Chrome tab workspace snapshots, and recordable parameterized local macros.
  - **L1 Deep Native Windows UIA (12–35 ms):** Pre-bound warm control cache (up to 4,800 nodes, dialog/main-pane prioritized), cursor-context pointing (*"click this"*, *"read this"*, *`type "hi" here`*), and background browser tab fallback across Chrome, Edge, and Brave.
  - **L1.5 Built-In Windows WinRT OCR (<40 ms, 0 tokens):** Native Windows OCR fallback that reads and locates canvas/custom-drawn UI text before ever spending vision tokens.
  - **L2 Everyday Browser Companion (1–15 ms):** Zero-config Native Messaging Host + Chrome/Edge/Brave extension delivering **1.1 ms** tab listing/switching/closing, Shadow DOM, iframes, virtualized dashboards, duplicate-tab cleanup, tab groups, and true background-tab DOM interaction.
  - **L3 Confirmed PowerShell:** Explicit isolated anti-clickjacking approval card before executing any shell command.
  - **L4 On-Demand Vision Brain (~60 ms Capture · 0% Idle GPU):** Native Win32 GDI single-monitor capture with fast server-side UIA password scan + pixel blackout that only captures frames while a vision task is actively running.
- **Simple / Pro Native Control Panel (`v3.2.0`):** Defaults to a clean **Simple** view (Tabs, Windows, Activity, Quick-Try chips, **Zero-Cloud / Turbo / YOLO** power switches, a 6-cell **Skyfall-side Telemetry Strip** separating model requests, decision requests, and measured vs. estimated tokens, and an auto-collapsing **3-Step Setup & Health** bar with 1-click Doctor), with a 1-click **Pro** toggle for Workspaces, Playbooks, Overlays, WinRT OCR, Watchers, Screen Preview, and Read-Only Scope.
- **Multi-Resource Queued Multitasking, Live Takeover & Crash-Proof Self-Healing:** Concurrent execution across independent lanes with multi-resource locks, `<5 ms` race-free epoch cancellation (`Esc×2`), instant physical mouse/keyboard takeover release, process crash shielding, automatic UIA helper respawn, and zero-overhead health diagnostics (`skyfall_os(action="health")`).
- **Passive Screen Watchers (0% Idle GPU):** Event-driven `tab_text`, `ocr_text`, and `visual_change` triggers with zero idle timers.
- **Zero-Knowledge Secret Relay:** Copies credentials/API tokens from a source tab to a target input after explicit approval, then wipes the clipboard without ever sending secret values to an LLM.
- **100% Antigravity Voice:** Skyfall Desktop stays completely silent (no TTS, no microphone capture) so Antigravity Voice Calls stay crystal clear.

## Safety Guardrails

- **Privacy Shield:** Automatically pauses capture on password managers (1Password, Bitwarden, KeePass) and UAC prompts, blacks out password fields fail-closed before capture, and supports one-click manual pause/resume.
- **State-Bound Verification & Runaway Caps:** `<1 ms` `state_id` stale-click protection on UIA & Browser DOM actions, 0-token post-action fill verification, optional **Read-Only Scope**, persistent redacted audit log (`~/.freefall/audit.jsonl`), and hard per-task Vision step/frame/token caps.
- **Hard Stop:** Press `Esc` twice within 1 second (or click **Stop**) to abort active tasks, clear overlays, and release held keys.
- **Loopback Authentication:** Desktop and extension bridges bind strictly to `127.0.0.1` with 256-bit Bearer tokens.

## Prerequisites (Windows 10/11)

1. Install the `freefall` Python package (`pip install -e ./brain`) so `python -m freefall mcp` is available on `PATH`.
2. Build and run Skyfall Desktop (`desktop/`) + native helper (`native/skyfall-uia/build.ps1`).
3. Load the unpacked Browser Companion (`extension/`) in Chrome, Edge, or Brave — Skyfall registers the user-scoped `HKCU` Native Messaging Host automatically for zero-config pairing.
