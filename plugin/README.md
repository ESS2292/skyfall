# Skyfall for Antigravity (`skyfall`)

Silent, local-first Windows desktop and browser automation built natively for **Google Antigravity** (chat + Voice Calls) with an embedded MCP App Control Panel.

## Highlights

- **Zero-Token Hybrid Engine (L0–L4):**
  - **L0 Instant & Local Playbooks (<15 ms):** App/URL launch, window switching, shortcuts, 3-monitor + Chrome tab workspace snapshots, and recordable parameterized local macros.
  - **L1 Deep Native Windows UIA (<40 ms):** Deep-tree control discovery (up to 4,800 nodes, dialog/main-pane prioritized) and focus-preserving background browser tab management across Chrome, Edge, and Brave.
  - **L1.5 Built-In Windows WinRT OCR (<40 ms, 0 tokens):** Native Windows OCR fallback that reads and locates canvas/custom-drawn UI text before ever spending vision tokens.
  - **L2 Everyday Browser Companion (<20 ms):** Zero-config Native Messaging Host + Chrome/Edge/Brave extension supporting Shadow DOM, iframes, virtualized dashboards, duplicate-tab cleanup, tab groups, and true background-tab DOM interaction.
  - **L3 Confirmed PowerShell:** Explicit isolated anti-clickjacking approval card before executing any shell command.
  - **L4 On-Demand Vision Brain (0% Idle GPU):** Diff-gated, password-masked visual fallback that only captures frames while a vision task is actively running.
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
