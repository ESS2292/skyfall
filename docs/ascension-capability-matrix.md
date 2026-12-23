# Skyfall — Project Ascension 30-Upgrade Capability Matrix

**Baseline Evaluated:** `main` @ `b534f12` (v3.1.0, post-Phase 15)  
**Target Branch:** `feat/project-ascension`

Status classifications required by Section 2:
- **Fully implemented and verified**
- **Implemented but not connected to the production runtime**
- **Partially implemented**
- **Missing**
- **Blocked by platform or provider limitations**

| ID | Phase | Upgrade | Baseline Status (`b534f12`) | Ascension Status | Evidence & Implementation |
| --- | --- | --- | --- | --- | --- |
| **01** | 16 | Continuous Local Desktop Observation | Partially implemented | **Fully implemented and verified** | `local-perception.js`, `SkyfallUia.cs` (`skipJpeg` grid + masked GDI), `phase16-local-perception.test.js` |
| **02** | 16 | Full Desktop & Multi-Monitor Awareness | Partially implemented | **Fully implemented and verified** | `displays.js` (`computeDesktopTopology`), `spatial-windows.js`, `main.js` (`handleDisplayHotplug`) |
| **03** | 16 | Adaptive Observation Cadence | Partially implemented | **Fully implemented and verified** | `local-perception.js` (`AdaptiveCadenceController`: `suspended` 0 Hz, `verifying` 90 ms, `settling` 130 ms, `interactive` 240 ms, `steady` backoff) |
| **04** | 16 | Change Detection & Region-of-Interest Capture | Partially implemented | **Fully implemented and verified** | `local-perception.js` (`diffLumaGrids`, `diffUiElements`, `captureTargetRoi`), `SkyfallUia.cs` (>90% pixel reduction, pre-encode masking) |
| **05** | 16 | Unified Semantic Perception | Partially implemented | **Fully implemented and verified** | `local-perception.js` (`SemanticPerceptionEngine` fusing DOM+UIA+WinRT OCR+Windows+Pointer+Topology), `/v1/perception` |
| **06** | 17 | Streaming Instruction Ingestion | Partially implemented | **Fully implemented and verified** | `instruction-stream.js` (`normalizeInstructionEvent`, `HOST_INPUT_CAPABILITIES`), `/v1/ingest`, `phase17-realtime-instructions.test.js` |
| **07** | 17 | Endpoint & Intent Boundary Detection | Partially implemented | **Fully implemented and verified** | `instruction-stream.js` (`analyzeInstructionBoundary`: cutoffs, trailing connectors, unclosed quotes, hesitations, `pauseAuthorizedSensitive: false`) |
| **08** | 17 | Stable Partial-Instruction Recognition | Partially implemented | **Fully implemented and verified** | `instruction-stream.js` (`decomposeCompoundInstruction`, `inspectClauseSafety`), `parallel-runner.js`, `router.js` (`switch to <name> workspace`) |
| **09** | 17 | Early Execution | Implemented but not connected to the production runtime | **Fully implemented and verified** | `instruction-stream.js` (`InstructionStreamProcessor`, `isEarlyExecutableClause`, Hook<->MCP cross-source dedup), `preinvoke-fast.js` |
| **10** | 17 | Live Corrections & Redirection | Partially implemented | **Fully implemented and verified** | `instruction-stream.js` (`classifyCorrectionCommand`), `followup-memory.js` (`reversibility` + `markUndone`), `main.js` (`executeLiveUndo`, `correction_*`) |
| **11** | 18 | Persistent Interactive Sessions | Partially implemented | **Fully implemented and verified** | `agent-runtime.js` (`InteractiveSessionManager` bounded RAM-only session + wipe-on-end), `/v1/session`, `phase18-agent-runtime.test.js` |
| **12** | 18 | Streamed Structured Action Proposals | Partially implemented | **Fully implemented and verified** | `agent-runtime.js` (`validateActionEnvelope`, `StreamedProposalAccumulator` rejecting malformed/incomplete/expired/stale NDJSON chunks) |
| **13** | 18 | Asynchronous Action Scheduler | Partially implemented | **Fully implemented and verified** | `task-queue.js` (`resolveResourceLocks`, multi-lock `AppTaskQueue`, `createCancellationToken`, `deadlineMs`, backpressure, `idempotencyKey`) |
| **14** | 18 | Local Multi-Step Planning & Replanning | Partially implemented | **Fully implemented and verified** | `agent-runtime.js` (`LocalMultiStepPlanner`: deterministic decomposition, playbook resolution, mechanical verified execution, mismatch-only replan) |
| **15** | 18 | Bounded Automatic Continuation | Partially implemented | **Fully implemented and verified** | `agent-runtime.js` (`ContinuationGuard` 6 ceilings + stop-on-uncertainty/permission-loss) + `run-modes.js`/`secrets.js` (`zeroCloudMode`) |
| **16** | 19 | Complete Pointer Control | Partially implemented | **Fully implemented and verified** | `win32.js` (`smoothMove`, `hover`, `setCursorSpeed`, mid-drag abort `drag`, `selectDrag`), `executor.js`, `router.js`, `phase19-advanced-windows-control.test.js` |
| **17** | 19 | Complete Keyboard Control | Partially implemented | **Fully implemented and verified** | `win32.js` (`F13–F24`, numpad, atomic UTF-16 surrogate-pair emoji typing, CRLF->LF single-Enter fix, bounded `holdKey`/`releaseKey`, guaranteed `releaseAll()`) |
| **18** | 19 | Incremental Text Composition | Partially implemented | **Fully implemented and verified** | `text-composer.js` (`TextComposer`: `literal_dictation`, `user_supplied`, `ai_composed`, `edit_replace`, `insertedChars`, sensitive-destination guard) |
| **19** | 19 | Cross-Application Workflows | Partially implemented | **Fully implemented and verified** | `cross-app-workflow.js` (`CrossAppWorkflowRunner`: read -> switch -> hard-gated secret check -> insert -> UIA readback verify + clipboard restore), `/v1/cross-app` |
| **20** | 19 | Semantic UI Targeting | Partially implemented | **Fully implemented and verified** | `semantic-targeting.js` (`SemanticTargetResolver`: `DOM -> UIA -> OCR -> Prior -> Local Patch -> L4` + consequential ambiguity refusal), `SkyfallUia.cs` (`targetHwnd`, `textReadouts`) |
| **21** | 20 | Central Action Authorization | Partially implemented | **Fully implemented and verified** | `safety-engine.js` (`CentralActionAuthorizer`: unified risk classification across L0–L4 + 6 mandatory hard gates never overridden by YOLO + fake-approval block) |
| **22** | 20 | Stale-Observation Protection | Partially implemented | **Fully implemented and verified** | `safety-engine.js` (`ObservationBindingGuard`: 7-attribute pre-dispatch binding incl. `sessionGeneration`, `instructionRevision`, `hwnd`, `tabId`, `stateId`, TTL, `target_moved`) |
| **23** | 20 | Race-Free Cancellation | Partially implemented | **Fully implemented and verified** | `safety-engine.js` (`CancellationController`: monotonic `epoch` + `AbortSignal`, `<5 ms` teardown, `guardCallback` + `brainTaskEpoch` late-AI-response drop) |
| **24** | 20 | Local Result Verification & Recovery | Implemented but not connected to the production runtime | **Fully implemented and verified** | `safety-engine.js` (`LocalResultVerifier`: `DOM -> UIA -> Window -> OCR -> Pixel Diff`, rejects bare model assertions, idempotent-only retry policy) |
| **25** | 20 | Human Takeover | Partially implemented | **Fully implemented and verified** | `safety-engine.js` (`HumanTakeoverDetector`) + `win32.js` (`lastAgentCursor`) + `main.js` (active-task keyboard/click/mouse-deflection takeover) + `acting.py` Windows lock fix |
| **26** | 21 | Advanced Desktop Overlays | Partially implemented | **Fully implemented and verified** | `desktop/ui/overlay.{html,js}` (`#pill-progress`, `#target-track-box`, `#receipt-toast`, `cancelled`, click-through & `WDA_EXCLUDEFROMCAPTURE` preserved), `phase21-live-experience.test.js` |
| **27** | 21 | Visual Coaching & Annotations | Partially implemented | **Fully implemented and verified** | `coach.js` (`buildCoachStepCommands`, `buildNoteCommands` circles/curved arrows/highlights/freeform strokes/`#N` badges, `BUILTIN_WALKTHROUGHS`, 0-token watch-and-wait) |
| **28** | 21 | Unified Interaction Feedback | Partially implemented | **Fully implemented and verified** | `metrics.js` (honest model vs decision request + measured vs estimated input/output token split), `brain/src/freefall/mcp/ui/dist/panel.html` (`Zero-Cloud` switch, 6-cell `#telemetry-strip`, `#approval-banner`) |
| **29** | 22 | Complete Windows Productization | **Partially implemented** | `scripts/build-installer.ps1`, `builder-config.js`, `updater.js`, `runtime-paths.js`, `client-connect.js` | v3.2.0 migration preserving v3.0/3.1 user settings, automatic dev/bundled Antigravity plugin version sync, native helper rebuild verification, mixed-DPI & standard-user validation suite. |
| **30** | 22 | Performance & Capability Benchmark Suite | **Partially implemented** | `phase12-speed-budget.test.js` (6 checks), `brain/tests/bench/everyday_requests` (11 Mac-stubbed cases) | Reproducible Windows benchmark suite (`scripts/run-ascension-benchmarks.js` + tests) reporting p50/p95/failure rates, resource usage, 0-request deterministic gate, and `>= 95%` everyday local coverage vs Phase 15 baseline. |
