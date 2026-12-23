# Skyfall — Project Ascension Baseline Audit

## 1. Baseline Snapshot

- **Repository:** `https://github.com/ESS2292/skyfall`
- **Baseline Branch & Commit:** `main` @ `b534f1272578169006aecbe533458223d10e4741` (includes Phases 1–15, safe atomic JSON persistence, automatic GitHub release updater, code-signing pipeline, and Windows CI suite)
- **Implementation Branch:** `feat/project-ascension`
- **Baseline Application Version:** `3.1.0` (`desktop/package.json`, `plugin/plugin.json`) / `2.4.0` (`extension/manifest.json`) / `3.0` (`native/skyfall-uia/skyfall-uia.exe`)
- **Host Environment Audited:** Windows 11 x64 (`10.0.26300`), AMD Ryzen 5 2600X (6C/12T), 15.9 GB RAM, 3 connected displays, Node.js `v26.13.1`, Python `3.12+` (`brain/.venv`), Electron `45.7.0`.

---

## 2. Existing Architecture Verified (Phases 1–15)

Skyfall operates as a **6-lane local-first Windows automation engine** integrated natively into Google Antigravity via MCP (`skyfall-desktop`), an embedded MCP App Control Panel (`ui://skyfall/panel.html`), and a compiled native `PreInvocation` / `SessionStart` hook (`skyfall-hook.exe`, 8.7 KB).

| Lane | Primary Modules | Verified Baseline Role |
| --- | --- | --- |
| **L0 — Instant, Spatial & Playbooks** | `router.js`, `customer-intents.js`, `power-up-intents.js`, `verified-actions.js`, `spatial-windows.js`, `followup-memory.js`, `workflows.js`, `folder-organizer.js`, `youtube-resolver.js`, `os-power.js` | Deterministic app/site/folder/YouTube launch, verified window management, multi-monitor spatial window selection, 8-step RAM-only follow-up memory, 3-monitor + browser-tab workspaces, Core Audio, clipboard transforms, undoable folder cleanup, and compiled local playbooks at 0 model requests. |
| **L1 — Native Windows UIA** | `uia-client.js`, `snapshot-cache.js`, `native/skyfall-uia/SkyfallUia.cs` | Persistent 64-bit Per-Monitor DPI-Aware v2 C# helper (`skyfall-uia.exe`, 57 KB) providing foreground/target control snapshots (`#1..#96`), warm pre-bound `SnapshotCache`, zero-mouse `Invoke`/`Toggle`/`Select`/`Value`/`ExpandCollapse` activation, cursor-context pointing (`at_cursor`), server-side password-field scanning (`privacy_scan`), and background Chromium UIA tab fallback. |
| **L1.5 — Native WinRT OCR** | `SkyfallUia.cs` (`Windows.Media.Ocr`), `watcher.js` | Built-in Windows OCR text extraction & coordinate matching (`<80 ms` cold/warm full-HD frame, 0 model requests, 0 extra model weights) plus diff-gated passive watchers (`tab_text`, `ocr_text`, `visual_change`). |
| **L2 — Browser Companion & Native Host** | `extension/{background.js,content.js}`, `extension-bridge.js`, `native-messaging.js`, `native/skyfall-native-host/`, `cdp-lane.js`, `injection-shield.js`, `secret-relay.js` | Manifest V3 extension + 6 KB native messaging host (`HKCU`) for ~1–15 ms tab/group/duplicate control, full-DOM + Shadow DOM query & action with `stateId` + post-fill verification, Clean Page Reader, NFKC prompt-injection Trap Shield, and approval-gated Zero-Knowledge Secret Relay. |
| **L3 — Confirmed PowerShell** | `shell-lane.js`, `ui/approval.{html,js}` | Hard-policy shell command check + isolated anti-clickjacking approval card (`settleMs: 450`, hidden-character visualizer). |
| **L4 — Budgeted On-Demand Vision & Decisions** | `brain-client.js`, `phase7-guard.js` (`VisionBudgetGuard`), `run-modes.js`, `brain/src/freefall/{brain,decide,live,providers,safety,server}` | Mutual-HMAC local Python Brain over loopback WebSocket, native Win32 GDI password-masked single-monitor capture, `FrameDiffGate`, `OnDemandCapturePump`, optional budgeted Decision 2 (`gemini-decision-2`) fast verifier/intent fallback, and per-task step/frame/token caps (`0%` idle GPU). |

---

## 3. Antigravity Interface Investigation (Principle #7 & Phase 17)

Audited the official Antigravity Customization System specification (`hooks.md`, `plugin/hooks.json`, `native/skyfall-hook/SkyfallHook.cs`, `plugin/hooks/fast_dispatch.py`):

1. **Officially Supported Lifecycle Hook Events:**
   - `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, and `Stop`.
   - All hooks execute synchronously via `type: "command"` (`stdin` protojson -> `stdout` protojson).
2. **Real-Time Partial Speech / Voice Transcript Availability:**
   - Antigravity **does not** expose an external streaming partial-audio or mid-utterance WebSocket/hook event to plugins while the user is still speaking.
   - During Antigravity Voice Calls, Antigravity's built-in voice layer owns the microphone exclusively and delivers timestamped dialogue history inside `lastUserInput` (`<talker_agent_context>`) at `PreInvocation` (`invocationNum == 0`), marking clipped/interrupted utterances with a trailing hyphen (`-`).
3. **Architectural Consequence (Strictly Honored):**
   - Skyfall **must not** open a competing microphone stream, hook private host traffic, or fabricate unsupported host events.
   - Instead, Skyfall optimizes the `PreInvocation` turn-0 path (`skyfall-hook.exe` -> `/v1/preinvoke`) for multi-clause deterministic parsing, clipped-utterance suppression, hesitation/negation filtering, and live correction handling, while exposing a supported `/v1/ingest` streaming instruction state machine (`partial` / `final` revisions) for Skyfall's own floating command bar, local API clients, and any future host partial-transcript hook.

---

## 4. Open-Source Upstream & Reference Audit (Section 6)

| Upstream Source | License | Relationship to Skyfall | Audit Decision |
| --- | --- | --- | --- |
| `freefall` (`brain/`) | **MIT** (`brain/LICENSE.freefall`) | Already incorporated in `brain/src/freefall/` (protocol v1, planner loop, live agent, safety gate, decision adapters). | Retain and extend in place; keep MIT license notice intact. |
| `opensky` patterns (`win32.js`, `guard.js`) | **MIT** | Dual-cursor `ClipCursor` borrowing and TOCTOU pre-action checks already adapted under MIT. | Retain and harden takeover/release invariants in `win32.js` and `guard.js`. |
| Multi-platform OSS desktop-control reference (`v0.6.3`) | **Apache-2.0** | External reference only (uses bundled 134 MB/198 MB offline speech packs, dual-brain routing, control numbers, push-to-talk). | **Do not import source code.** Importing Apache-2.0 code into Skyfall's MIT desktop runtime or bundling 134+ MB speech models would add unnecessary licensing complexity and violate Principle #6 (Antigravity owns voice). Implement clean, first-party MIT modules native to Skyfall's 6-lane architecture. |

---

## 5. Capture Backend Evaluation on Windows (Phase 16 Upgrade 01)

Evaluated Windows Graphics Capture (WGC), DXGI Desktop Duplication, and Native Win32 GDI (`BitBlt`/`StretchBlt` inside `skyfall-uia.exe`):

1. **DXGI Desktop Duplication:** Observed live on this Windows 11 multi-display GPU configuration (`DxgiDuplicatorController: Failed to initialize DxgiAdapterDuplicator on adapter 1` in Chromium/WebRTC logs), breaks across heterogeneous GPU adapters or session transitions, and forces full-output texture duplication even when only a 240×120 target ROI is needed.
2. **Windows Graphics Capture (WGC):** Draws a yellow system border on older Windows 10 builds unless optional borderless capability is granted, requires per-HWND/HMONITOR WinRT session setup overhead on cold start, and cannot mask password sub-rectangles *before* frame acquisition in kernel/compositor memory.
3. **Native Win32 GDI (`BitBlt`/`StretchBlt` in Per-Monitor-DPI-v2 `skyfall-uia.exe`):**
   - Respects `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` automatically so Skyfall overlays and approval cards never appear in captures.
   - Captures arbitrary multi-monitor virtual-desktop regions (including negative coordinates and sub-window **Region-of-Interest crops**) directly at target resolution in **~12–28 ms** (`69.0 ms` p50 end-to-end *including* server-side UIA `privacy_scan` + pre-JPEG black-box password masking).
   - Zero idle GPU memory or compositor sessions (`0.0%` idle GPU).
   - **Decision:** Keep Native Win32 GDI (`skyfall-uia.exe`) as primary local & ROI capture backend with Electron `desktopCapturer` fallback, adding **native ROI sub-rect capture + 16×16 block luminance diffing** so unchanged screens and small target regions cost a fraction of full-monitor capture.

---

## 6. Key Baseline Gaps Driving Phases 16–22

1. **Phase 16 (Perception):** Capture pump only runs during L4 cloud tasks; lacks local-only session perception loop, monitor-rotation/topology tracking + hotplug cache invalidation, event-driven adaptive cadence, grid/ROI region diffing & target-relocation detection, and a unified versioned semantic state (`UIA + DOM + OCR + Windows + Pointer + Displays`).
2. **Phase 17 (Real-Time Instructions):** Lacks formal `InstructionEvent` envelope (`sessionId`, `requestId`, `revision`, `partial|final`), unfinished-clause/hesitation endpoint detector, quote-aware & negation-safe compound clause splitter, revision-deduplicated early prefix execution, and live redirection (`"Actually, open Edge instead"`, `"Wait, stop typing"`) with pending-cancel vs reversible-undo classification.
3. **Phase 18 (Persistent Agent Runtime):** Lacks unified RAM-only `InteractiveSession`, typed `ActionEnvelope` validation/expiry, fine-grained resource lock scheduler (`pointer`, `keyboard`, `clipboard`, `uia`, `browser`, `app`) with `CancellationToken` + deadlines + duplicate suppression, mechanical multi-step local plan executor with auto-playbook compilation, and global `ContinuationGuard` + strict **Zero-Cloud-Inference Mode**.
4. **Phase 19 (Advanced Windows Control):** Lacks first-class hover/drag-and-drop/selection-drag commands & mid-drag abort, atomic UTF-16 surrogate-pair Unicode typing & `\r\n` normalization, bounded key-hold/release commands, incremental text composition modes (literal dictation vs paste vs chunked AI vs edit/replace), general non-secret cross-app value transfer workflows, and unified 6-tier `SemanticTargetResolver`.
5. **Phase 20 (Safety & Reliability):** Risk rules are split across 4 files instead of one `CentralActionAuthorizer`; `state_id` lacks 7-attribute observation binding; in-flight async callbacks lack a monotonic `CancellationController` generation epoch; `verifyActionOutcome` in `phase7-guard.js` is not wired into `main.js`; and `startGlobalKeyMonitor` skips physical mouse takeover while `isBusy` is true (`!isBusy` guard on line 654).
6. **Phase 21 (Live Experience):** Overlay lacks task-progress pill, transient action receipts, and explicit takeover/pause badges; Coach lacks circle/arrow/freeform/numbered-target annotations & built-in app walkthroughs; Control Panel & `MetricsTracker` conflate estimated L4 tokens without separating `inputTokens`, `outputTokens`, `modelRequests`, `decisionRequests`, `measured` vs `estimated`, and `zeroCloudMode`.
7. **Phase 22 (Productization & Benchmarks):** Version bump & 3.0/3.1 settings migration verification, automatic plugin sync on local version bump, and a reproducible Windows p50/p95 benchmark + `>= 95%` everyday zero-model-request coverage suite comparing against Phase 15 baseline.
