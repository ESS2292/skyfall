# Skyfall — Project Ascension Implementation Progress

- **Branch:** `feat/project-ascension`
- **Baseline Commit:** `b534f1272578169006aecbe533458223d10e4741` (`main`)

## Phase Checklist

- [x] **Section 2 — Baseline Audit & 30-Upgrade Classification**
  - Verified local & remote `main` (`b534f12`), audited Desktop, Native C#, Python Brain/MCP, Browser Companion, Antigravity Plugin/Hooks, Installer, and CI workflows.
  - Authored `docs/ascension-baseline.md`, `docs/ascension-capability-matrix.md`, and `docs/ascension-performance-baseline.md`.
- [x] **Phase 16 — Continuous Local Perception (Upgrades 01–05)**
  - Native `skyfall-uia.exe` upgraded with 16×16 pre-JPEG `LockBits` spatial luminance grid (`skipJpeg` sub-10ms local diff probe + masked ROI sub-rect capture).
  - `displays.js` & `spatial-windows.js` upgraded with mixed-DPI/negative-coord/rotation topology, monitor adjacency, monitor-targeted window move/focus, and hotplug coordinate invalidation.
  - Added `local-perception.js` (`AdaptiveCadenceController`, regional tile & UIA relocation diffing, versioned `SemanticPerceptionEngine`, `/v1/perception`) + `phase16-local-perception.test.js` (all gates passing, 0 cloud calls).
- [x] **Phase 17 — Real-Time Instruction Processing (Upgrades 06–10)**
  - Added `desktop/src/instruction-stream.js` (`normalizeInstructionEvent`, `HOST_INPUT_CAPABILITIES`, `analyzeInstructionBoundary`, `decomposeCompoundInstruction`, `inspectClauseSafety`, `isEarlyExecutableClause`, `classifyCorrectionCommand`, `InstructionStreamProcessor`).
  - Upgraded `parallel-runner.js` (quote-aware multi-clause splitter + sequential prerequisite failure abort), `followup-memory.js` (`reversibility` & `markUndone`), `router.js` (`switch to <name> workspace` + live corrections), `preinvoke-fast.js` (compound & correction fast dispatch + Hook<->MCP cross-source dedup), `desktop-bridge.js` (`/v1/ingest`), and `main.js` (`executeLiveUndo`, `handleBridgeIngest`).
  - Verified with `phase17-realtime-instructions.test.js` + regression suites (49/49 passing, 0 model requests, 0 microphone contention).
- [x] **Phase 18 — Persistent Real-Time Agent Runtime (Upgrades 11–15)**
  - Added `desktop/src/agent-runtime.js` (`InteractiveSessionManager`, `validateActionEnvelope`, `StreamedProposalAccumulator`, `LocalMultiStepPlanner`, `ContinuationGuard`, and 7-tier `INTELLIGENCE_TIERS`).
  - Upgraded `task-queue.js` with multi-resource lock acquisition (`resolveResourceLocks`), `createCancellationToken`, deadlines, backpressure, and `idempotencyKey` duplicate suppression while preserving `<1 ms` Phase 12 queue overhead across 600 concurrent tasks.
  - Added strict Section 4 **Zero-Cloud-Inference Mode** (`zeroCloudMode` in `secrets.js`, `run-modes.js`, `power-up-intents.js`, `main.js`, and `/v1/modes` + `/v1/session`), verified in `phase18-agent-runtime.test.js` (39/39 passing).
- [x] **Phase 19 — Advanced Native Windows Control (Upgrades 16–20)**
  - Upgraded `win32.js` & `executor.js` with smooth speed-customizable cursor movement (`fast`/`deliberate`/`instant`), `hover`, mid-drag abort + return-to-origin, `F13–F24` & numpad VK keys, atomic 4-event UTF-16 surrogate-pair emoji typing, CRLF->LF single-Enter normalization, bounded `holdKey`/`releaseKey`, guaranteed `releaseAll()` on failure, and fixed Windows 11 `SW_HIDE` launch bug for direct Win32 GUI apps (`notepad.exe`, `explorer.exe`).
  - Added `text-composer.js` (`TextComposer`), `cross-app-workflow.js` (`CrossAppWorkflowRunner` + `/v1/cross-app`), and `semantic-targeting.js` (6-tier `SemanticTargetResolver` + consequential ambiguity refusal + `/v1/targeting`), and upgraded `SkyfallUia.cs` (`targetHwnd`, `TreeItem`/`DataItem`/`SplitButton`, `automationId`, `textReadouts`).
  - Live Windows 11 Acceptance verified across **8/8 installed desktop apps** (Antigravity, Windows Settings, Calculator `7 + 5 = 12` zero-mouse UIA execution & `Display is 12` readback, Notepad, File Explorer, Chrome, Edge, Visual Studio Code); Microsoft Office recorded honestly as not installed on test host (`unverified_not_installed_on_host`).
- [x] **Phase 20 — Real-Time Safety and Reliability (Upgrades 21–25)**
  - Added `desktop/src/safety-engine.js` (`CentralActionAuthorizer`, 7-attribute `ObservationBindingGuard`, monotonic `CancellationController`, 6-signal `LocalResultVerifier`, and active-task `HumanTakeoverDetector`), wired into `main.js`, `win32.js`, and `resilience.js`.
  - Fixed Windows `msvcrt` post-crash handle teardown race in `brain/src/freefall/safety/acting.py` (3× consecutive `[100%]` `test_acting_lock.py` runs).
  - Verified all 13 adversarial categories in `phase20-adversarial-safety.test.js` (21/21 passing) and authored `docs/ascension-security-report.md`.
- [x] **Phase 21 — Live Interactive Experience (Upgrades 26–28)**
  - Upgraded `desktop/ui/overlay.html` & `desktop/ui/overlay.js` with `#pill-progress` step progress track, `#target-track-box` live target bounding box, `#receipt-toast` transient action receipts, and `cancelled` indicators while keeping click-through (`pointer-events: none`) and `WDA_EXCLUDEFROMCAPTURE` intact.
  - Upgraded `desktop/src/coach.js` with `buildCoachStepCommands` & `buildNoteCommands` supporting circles, curved arrows, highlights, freeform strokes, `#N` control badges, and 0-token `BUILTIN_WALKTHROUGHS` (`bluetooth`, `display_scale`, `notepad_save`) with 0 model calls during watch-and-wait ticks.
  - Upgraded `desktop/src/metrics.js`, `desktop/src/main.js`, `brain/src/freefall/mcp/__init__.py`, and bundled `brain/src/freefall/mcp/ui/dist/panel.html` (437.9 KB) with the `Zero-Cloud` switch, 6-cell `#telemetry-strip` separating Skyfall model requests, remote decision requests (`0` output tokens != `0` API usage), measured vs. estimated input/output tokens, and live `#approval-banner`. Verified in `phase21-live-experience.test.js` (22/22 Desktop + 32/32 Python MCP tests passing).
- [x] **Phase 22 — Windows Productization and Performance (Upgrades 29–30)**
  - Bumped and validated Skyfall Desktop `v3.2.0`, Antigravity Plugin `v3.2.0` (synced to `~/.gemini/config/plugins/skyfall` and verified with `agy plugin validate --strict`), and Browser Companion `v2.5.0` (adding semantic `domId` extraction for Tier 1 targeting).
  - Verified legacy `v3.0`/`v3.1` -> `v3.2.0` user settings & DPAPI key preservation, standard-user `HKCU` Native Messaging registration, optional non-destructive multi-client connectors (`claude-code`, `cursor`, `codex`, `claude-desktop`), mixed-DPI (`100%/125%/150%`) + negative-coordinate + rotated multi-monitor operation, native x64 PE binaries (`skyfall-uia.exe`, `skyfall-hook.exe`, `skyfall-native-host.exe`), and `NOTICE.md` third-party attributions.
  - Built reproducible benchmark runner `scripts/run-ascension-benchmarks.js` & generated `docs/ascension-benchmarks.md`: 16/16 latency & failure-rate gates passing (`0.029 ms` p95 routing, `0.284 ms` p50 warm bridge, `16.653 ms` p50 masked target ROI capture vs `68.974 ms` Phase 15 full-monitor baseline, `52.305 ms` p50 cold hook-to-action, `0.004 ms` p50 race-free cancellation, `0` Skyfall model/decision requests on deterministic suite, and `96.67%` (`58/60`) local zero-model coverage on the published everyday corpus).

---

## Remaining Limitations & Known Platform Boundaries (Section 8 Deliverable #12)

1. **Antigravity Host Voice Transcript Delivery (`PreInvocation` Turn-0 Boundary):**
   - Official Antigravity plugin hooks (`SessionStart`, `PreInvocation`) deliver the finalized turn-0 user prompt payload rather than mid-utterance streaming audio partials. Skyfall handles turn-0 dispatch in `~52 ms` median via compiled `skyfall-hook.exe`, exposes `/v1/ingest` (`partial` / `final` revision schema) for future streaming host events, and intentionally avoids opening a competing microphone stream so Antigravity Voice Calls experience zero audio contention.
2. **Windows UIPI (User Interface Privilege Isolation) on Elevated Windows:**
   - Because Skyfall runs safely with standard-user permissions (no UAC elevation required), Windows UIPI blocks synthetic input injection into processes running as Administrator (and Task Manager / UAC secure desktop). Privacy Shield detects UAC prompts automatically and pauses rather than failing silently.
3. **Microsoft Office Live Integration Verification:**
   - Real Windows 11 live integration acceptance in Phase 19 was executed and verified across 8/8 installed applications (Antigravity, Windows Settings, Calculator, Notepad, File Explorer, Chrome, Edge, Visual Studio Code). Microsoft Office (`WINWORD.EXE` / `EXCEL.EXE`) is not installed on this machine and remains honestly marked `unverified_not_installed_on_host`.
4. **Windows Code Signing Certificate (`SmartScreen`):**
   - `desktop/scripts/builder-config.js` supports Azure Trusted Signing and standard Authenticode certificates (`CSC_LINK`), failing closed if partial signing variables are set. Unsigned local builds display standard Windows SmartScreen warnings until built with organization signing credentials in CI.
5. **Remote Decision & Vision Token Accounting:**
   - When optional **Turbo Decision** (`Gemini Decision 2`) is enabled with a user API key, output tokens are `0`, but Skyfall sends a remote input prompt/crop; Skyfall counts this honestly under `decisionRequests` and `estimatedTokens.input` (and disables it completely whenever **Zero-Cloud Mode** is turned on). Host Antigravity conversation tokens remain managed and billed separately by Antigravity.
