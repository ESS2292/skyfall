---
name: skyfall
description: >-
  Skyfall for Antigravity: open the native Skyfall Control Panel, control Chrome/Edge/Brave
  tabs and DOM in the background, read screen text with built-in Windows OCR, run passive
  watchers and local 0-token playbooks, switch windows, and automate Windows silently from
  Antigravity chats and voice calls.
---

# Skyfall for Antigravity (Skyfall Desktop Control)

Skyfall is a silent, local-first Windows desktop and browser automation engine integrated natively into Antigravity via the **`skyfall-desktop`** MCP server and embedded MCP App Control Panel (`ui://skyfall/panel.html`).

- **100% Antigravity Voice:** Skyfall never speaks (local TTS is permanently silenced) and never opens a microphone session, eliminating audio contention with Antigravity Voice Calls.
- **0% Idle GPU & Token-First Routing:** Executes through L0 Instant/Playbooks -> L1 Deep Native Windows UIA -> L2 Browser Companion DOM -> L1.5 Built-in Windows WinRT OCR -> L3 Confirmed PowerShell -> L4 On-Demand Vision Brain.
- **Native Control Panel:** Openable from the left sidebar (**Skyfall**), side pane **+** menu (**Skyfall**), or by calling `skyfall_panel()`.

## Primary Tools (`skyfall-desktop` MCP)

| User intent (Voice Call or Chat) | Tool to call immediately |
| --- | --- |
| *"Open Skyfall controls"* / *"Open the dashboard"* / *"Show Skyfall sidebar"* | `skyfall_panel()` |
| *"List my tabs"* / *"Close this tab"* / *"Close all tabs except the first 3"* / *"Switch to tab 2"* / *"Close YouTube tabs"* | `skyfall_tabs(action="list" \| "close_active" \| "close_except_first" \| "close_index" \| "close_query" \| "select", keep_first=..., index=..., query=..., browser=...)` |
| *"Close duplicate tabs"*, *"Group GitHub tabs"*, *"Mute Spotify tab"*, *"Click Deploy in the Vercel tab"*, *"Relay API key safely"* | `skyfall_browser(action="close_duplicates" \| "group_tabs" \| "mute_tab" \| "inspect" \| "read" \| "click" \| "fill" \| "secret_relay", tab_query=..., query=..., text=...)` |
| *"Open Spotify"*, *"Switch to Chrome"*, *"Click Save"*, *"Scroll down"*, *"Snap left"*, *"Show numbers"*, *"Point to Export"* | `skyfall_do(command="<plain-English request>")` |
| Run multiple independent actions simultaneously | `skyfall_batch(commands=[...])` |
| *"Save my 3-monitor layout + tabs as coding"* / *"Switch to focus workspace"* | `skyfall_workspace(action="list" \| "save" \| "apply" \| "delete", name=...)` |
| *"Record a local playbook"* / *"Stop recording"* / *"Run my morning playbook"* | `skyfall_workflows(action="list" \| "record_start" \| "record_stop" \| "compile_recent" \| "save" \| "run" \| "delete" \| "export", name=...)` |
| *"Read text on screen (OCR)"*, *"Watch my Vercel tab until Ready"*, *"Set volume to 50"*, *"Clean my clipboard"*, *"Link native browser bridge"* | `skyfall_os(action="ocr_screen" \| "watcher_start" \| "watcher_list" \| "watcher_stop" \| "watcher_stop_all" \| "watcher_events" \| "audio_*" \| "clipboard_*" \| "routine_*" \| "native_host_install" \| "native_host_status", ...)` |
| *"What apps do I have open?"* / *"What buttons are on this window?"* | `skyfall_windows()` |
| *"What's on my screen right now?"* / *"Look at this error"* | `freefall_observe()` |
| *"Pause Skyfall"* / *"Resume Privacy Shield"* / *"Check Privacy Shield"* | `skyfall_shield(paused=True \| False)` |
| *"Stop"* / *"Cancel"* / *"Freeze"* | `freefall_stop()` |
| *"Switch Skyfall to Guide Me / Hands-Free / Full Control / Preview mode"* | `freefall_set_mode(mode="guide" \| "background" \| "drive" \| "dry-run")` |
| *"Is Skyfall running / which AI is connected?"* | `skyfall_status()` |

## Behavior Guidelines

- **Instant background browser control:** Prefer `skyfall_tabs` for tab switching/closing and `skyfall_browser` for DOM reads/clicks/fills/duplicates/groups (even on background tabs via `tab_query`).
- **Zero-token OCR before Vision:** Use `skyfall_os(action="ocr_screen", query=...)` when reading or locating text on custom-drawn/canvas apps without burning vision tokens; use `freefall_observe()` when you need full visual layout understanding.
- **Zero-friction auto-launch:** Tools automatically launch Skyfall Desktop silently in the background if closed.
- **One-sentence spoken replies:** Antigravity's voice is the only voice. Execute immediately and confirm in one crisp, natural sentence without reciting JSON, lane codes, or tool names.
- **Safety boundaries:**
  - `Esc` twice within 1 s hard-stops every action, clears overlays, and releases held keys/drags.
  - Privacy Shield automatically pauses capture on 1Password, Bitwarden, KeePass, and UAC prompts, and password fields are blacked out fail-closed before capture.
  - Destructive clicks, Zero-Knowledge Secret Relay, and PowerShell (`L3`) always require explicit approval in Skyfall's isolated Approval Card.
