# Skyfall v3.2.0 — Final Verification Integrity Corrections & Packaged Release-Candidate Report

## 1. Release Candidate & Commit Provenance

| Field | Value |
| --- | --- |
| **Repository** | `C:\Users\emili\.gemini\antigravity\scratch\skyfall` |
| **Branch** | `fix/v3.2.0-release-check` |
| **Original Audited Production Commit** | `b6f31436c97056b26a531ff7773d56791b5e5785` (`b6f3143`) |
| **Original Audited Documentation Commit** | `f6b294e36fe2a9b58cc66b8efa1a24214ab46f48` (`f6b294e`) |
| **Final Production Commit** | `71385510afbb621fdf00af31f684aafa9ce29787` (`7138551`) |
| **Final Documentation Commit** | `HEAD` on `fix/v3.2.0-release-check` (immediately atop `71385510afbb621fdf00af31f684aafa9ce29787`, modifying only this report) |
| **Working-Tree Status** | Clean (`git status --short` empty) |
| **Preserved Independent Audit Directory** | `C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\six-review` (18/18 files verified SHA-256 unchanged) |
| **New Verification Evidence Directory** | `C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\verification-integrity-final` |
| **Installation / Publication Status** | **NOT INSTALLED, NOT PUSHED, NOT MERGED, NOT PUBLISHED** |

---

## 2. Executive Finding Verdicts & Verification Boundary Matrix

### 2.1 Finding Verdicts

| # | Independent Audit Finding | Severity | Verdict | Boundary Summary |
| --- | --- | --- | --- | --- |
| **1** | **Blocker One — False Window-Closure Confirmation** | HIGH | **FIXED AND VERIFIED** | Verified across committed source, unpacked `app.asar` (`packaged/src`), real loopback HTTP `DesktopBridge`, all 20 mandatory regression cases, unchanged `edge.cjs` (`missing`, `hidden`, `absent`, `wrong`, `failed`, `present`), and live read-only `skyfall-uia.exe` RPC contract tests. |
| **2** | **Blocker Two — Broken Cancellation Correlation** | HIGH | **FIXED AND VERIFIED** | Verified end-to-end across real loopback HTTP `DesktopBridge` (`/v1/do` and `/v1/stop`), unpacked `packaged/src`, `OperationLifecycleTracker`, `AppTaskQueue`, PowerShell evaluator, all 17 mandatory regression cases, unchanged `edge.cjs`, unchanged `cancel.ps1`, and `pipeline-compatible.ps1`. |
| **3** | **Blocker Three — Unknown Input State Reported as Clean** | HIGH | **FIXED AND VERIFIED** | Verified across `win32.js` (`getHeldInputState`), `main.js` (`/v1/status` with available, unavailable, and faulted drivers), PowerShell status parser (`ConvertTo-HeldInputObservationFromStatus`), post-cancellation settled-observation checks, all 20 mandatory regression cases, unchanged `cancel.ps1`, and `pipeline-compatible.ps1`. |
| **4** | **Section 5 — Shared Verification Missing-Evidence Audit** | MEDIUM | **FIXED AND VERIFIED** | Centralized strict missing-observation guards in `verified-actions.js`, `phase7-guard.js` (`verifyStateId`, `verifyActionOutcome`), `evaluate-live-target-binding.ps1`, and aligned legacy mock `uia.windows` fixtures with the real `skyfall-uia.exe` completeness contract. |

### 2.2 Explicit Verification Boundary Distinctions

| Verification Layer | Verdict | Scope & Evidence |
| --- | --- | --- |
| **Committed Source JavaScript & PowerShell** | **FIXED AND VERIFIED** | `48` serial desktop test files (`306` passed, `0` failed, `3` live-SendInput subtests skipped), `25` PowerShell `-SelfTest` controls, `14` PowerShell `-IntegrationTest` pipeline runs, `ESLint no-undef` (`0` errors). |
| **Extracted Packaged JavaScript (`app.asar`)** | **FIXED AND VERIFIED** | `55 / 55` `desktop/src` files byte-for-byte identical in unpacked `app.asar`; unchanged `verify.cjs`, `edge.cjs`, `probe.cjs` (`66`), `probe2.cjs` (`33`), `extra.cjs` (`12`), and `post.cjs` (`3`) replayed directly against `packaged/src`. |
| **Simulated Platform Adapter HTTP Integration** | **FIXED AND VERIFIED** | Real loopback HTTP `DesktopBridge` + production `main.js`, `AppTaskQueue`, `CancellationController`, `OperationLifecycleTracker`, `CommandExecutor`, and `TextComposer` with isolated simulated Win32/UIA adapters. |
| **Native Helper Binary Contract (`skyfall-uia.exe`)** | **FIXED AND VERIFIED** | Live read-only `window_state` and `windows` RPC checks against freshly built `skyfall-uia.exe` (`71,680` bytes, SHA-256 `21e71f025a3201b393bd215743d33a9f5c68041ea8166d8d2b5024c2095ba4a3`), plus read-only WinRT OCR & `skyfall-hook.exe` async E2E checks. |
| **Live OS Keyboard/Mouse Injection (`-AllowLiveDesktop`)** | **NOT TESTED** | Intentionally not executed per Section 9 (*"You are NOT authorized to ... Send live desktop keyboard or mouse input"*). Simulation results do **not** claim live OS input delivery verification. |
| **Installed Application (`AppData\Local\Programs\Skyfall`)** | **NOT TESTED** | Intentionally untouched per Section 9 (*"DO NOT INSTALL THE BUILD"*). Binary hashes confirmed identical before and after build. |

---

## 3. Root Causes, Exact Files Changed & Before/After Independent Evidence

### 3.1 Exact Production & Test Files Changed (Commit `71385510afbb621fdf00af31f684aafa9ce29787`)

**Production Files (10):**
1. `desktop/src/verified-actions.js` — Added `validateWindowStateObservation`, hardened `observeAuthoritativeWindowState` (including enumeration completeness & malformed-entry validation) and `verifyWindowPostcondition` across `close`, `minimize`, `maximize`, `restore`, and `move_monitor`.
2. `desktop/src/uia-client.js` — Added strict positive safe-integer HWND validation in `UiaClient.windowState`.
3. `desktop/src/phase7-guard.js` — Eliminated missing-snapshot pass-through in `verifyStateId`, missing `observedValue` pass-through in `verifyActionOutcome("dom_fill")`, and `ok !== false` truthiness fallback in `verifyActionOutcome`.
4. `desktop/src/desktop-bridge.js` — Added `OPERATION_ID_RX` and `parseOperationIdFromBody`; forwarded validated `operationId` through HTTP `/v1/do` (`400 invalid_operation_id` on malformed values) while keeping `/v1/stop` unconditionally executable even when `operationId` is omitted or invalid.
5. `desktop/src/safety-engine.js` — Added `isValidOperationId` and bounded `OperationLifecycleTracker` (`maxCompletedRecords = 128`) tracking `queued` -> `executing` -> `completed` | `failed` | `cancelled_before_execution` | `cancelled_during_execution` and computing authoritative `/v1/stop` correlation purely from server-side state.
6. `desktop/src/task-queue.js` — Added `operationId` tracking across `enqueue`, `status`, and `cancelQueued` (`cancelledBeforeExecution: true`, clearing `deadlineTimer` cleanly).
7. `desktop/src/win32.js` — Added `getHeldInputState()` exposing explicit `ok`, `available`, `heldCount`, `heldInputs`, `cleanupOk`, `cleanupStatus`, `failedReleases`, `unresolvedCount`, `unresolvedInputs`, `retryAttempts`, `observedAt`, `observedAtMs`, and `source: "win32"`.
8. `desktop/src/main.js` — Wired `operationTracker`, `getAuthoritativeHeldInputState()` (reporting `ok: false, available: false, heldCount: null` when `win32` is unavailable instead of `0` / `[]`), `handleBridgeStop`, end-to-end `handleBridgeDo` operation lifecycle & `executor.resetAbort()` isolation per active epoch, and `/v1/status` held-input reporting.
9. `desktop/scripts/evaluate-live-target-binding.ps1` — Added `Get-RawProp` (preventing PowerShell empty/single-element array unrolling), `Test-StrictNonNegativeInt`, `Test-StrictPositiveInt`, `ConvertTo-HeldInputObservationFromStatus`, `Normalize-HeldInputObservation`, `Test-VerifiedZeroHeldInput`, mandatory `operationId` + `stopResponse` + `cancelEpoch` correlation in `Test-CorrelatedCancellationOutcome`, and mandatory separate settled observation + ordered timestamp validation.
10. `desktop/scripts/live-target-binding-test.ps1` — Removed `[int]` null-to-zero coercions and `return 0` status fallbacks; added `Get-BridgeHeldInputObservation`, structured `heldInput` in `Build-BeforeAfterState`, `settledObservation` + ordered timestamps (`afterObserveTsMs`, `postCancelObserveTsMs`), 6 new `-SelfTest` unit negative controls (`neg-20`..`neg-25`), and 5 new `-IntegrationTest` pipeline fault runs.

**Regression Test Files (6):**
1. `desktop/test/verification-integrity-blockers.test.js` *(new)* — All `20 + 17 + 20 = 57` mandatory regression tests plus Section 5 shared-verifier missing-evidence tests.
2. `desktop/test/live-runner-pipeline.test.js` — Extended assertions for all 14 pipeline runs (`validRun` + 13 fault controls) and full correlation/stability contract.
3. `desktop/test/window-state-and-close-verification.test.js` — Updated canonical `closeState: "pending_confirmation"` assertion.
4. `desktop/test/final-three-blockers.test.js` — Aligned mock `uia.windows` with production `SkyfallUia.cs` completeness fields (`querySucceeded: true, complete: true, truncated: false`).
5. `desktop/test/bridge-target-binding-gaps.test.js` — Aligned mock `uia.windows` with production `SkyfallUia.cs` completeness fields.
6. `desktop/test/phase13-customer-usability-audit.test.js` — Aligned mock `uia.windows` with production `SkyfallUia.cs` completeness fields.

---

### 3.2 Blocker One — False Window-Closure Confirmation (`FIXED AND VERIFIED`)

- **Root Cause:**
  In `desktop/src/verified-actions.js` (`observeAuthoritativeWindowState`):
  1. `if (!st || st.ok !== true || st.querySucceeded === false)` allowed missing `querySucceeded` (`undefined !== false`), and `if (!st.exists)` used JavaScript falsiness (`!undefined === true`), turning `{ ok: true }` into `confirmed_closed`.
  2. `if (st.visible === false && !st.hasModalDialog) return { status: "absent" }` treated a hidden existing window (`exists: true, visible: false`) as closed.
  3. `st.hwnd` was never compared against `targetHwnd`, allowing `{ ok: true, querySucceeded: true, exists: false, hwnd: 99 }` to confirm closure of HWND `11`.
  4. Enumeration fallback (`uia.windows`) accepted `{ ok: true, windows: [] }` even when explicit completeness flags (`querySucceeded: true, complete: true, truncated: false`) were absent or entries were malformed.

- **Window-State Validation Contract (`validateWindowStateObservation` & `observeAuthoritativeWindowState`):**
  - Targeted `window_state` confirms closure **only** when:
    - `st` is a non-null plain object;
    - `st.ok === true` (explicit boolean);
    - `st.querySucceeded === true` (explicit boolean);
    - `typeof st.hwnd === "number"`, positive safe integer, and `st.hwnd === targetHwnd`;
    - `st.exists === false` (explicit boolean — `undefined`, `null`, `0`, `""`, `"false"` all return `invalid_observation`);
    - zero contradictory fields exist (`visible === true`, `minimized === true`, `maximized === true`, `restored === true`, `normal === true`, `hasModalDialog === true`, `handleReused === true`, non-zero `pid`, non-empty `appName`/`windowId`, or non-closed `state` all return `invalid_observation`).
  - When `st.exists === true`:
    - Validates `handleReused`, positive integer `pid` against `expectedPid`, `windowId` against opaque `expectedWindowId`, and normalized `appName` against `expectedApp` (`target_replaced` on mismatch).
    - Distinguishes `pending_confirmation` (`hasModalDialog === true`), `hidden_but_existing` (`visible === false`), `minimized` (`minimized === true`), and `still_open` / `close_in_progress`. Hidden and minimized windows **never** report closed.
  - Identical `hwnd`/identity validation applies to `close`, `minimize`, `maximize`, `restore`, and `move_monitor` across `window_manage`, `spatial_window`, `monitor_window_move`, `followup_other`, workflows, and batches.
  - Enumeration fallback (`uia.windows`) confirms absence **only** when `ok === true`, `querySucceeded === true`, `complete === true`, `truncated === false`, `partial !== true`, `filtered !== true`, `includeMinimized !== false`, and every window entry has a valid positive safe-integer `hwnd`.

- **Before vs. After Independent Evidence (`edge.cjs` on both `desktop/src` and unpacked `packaged/src`):**
  - **Before (`before-repro/edge.before.txt`):**
    - `missing` (`{ ok: true }`) -> `{ ok: true, verified: true, closeState: 'confirmed_closed' }`
    - `hidden` (`{ exists: true, hwnd: 11, visible: false }`) -> `{ ok: true, verified: true, closeState: 'confirmed_closed' }`
    - `wrong` (`{ exists: false, hwnd: 99 }`) -> `{ ok: true, verified: true, closeState: 'confirmed_closed' }`
  - **After (`after-package/edge.after.txt` — identical on `desktop/src` and `packaged/src`):**
    - `missing` -> `{ ok: false, verified: false, error: 'invalid_observation', closeState: 'invalid_observation', detail: 'missing_or_nonboolean_querySucceeded' }` (**NOT VERIFIED**)
    - `hidden` -> `{ ok: false, verified: false, error: 'window_hidden_not_closed', closeState: 'hidden_but_existing', hasConfirmationDialog: false, ... }` (**NOT CLOSED**)
    - `absent` (`{ ok: true, querySucceeded: true, exists: false, hwnd: 11 }`) -> `{ ok: true, verified: true, closeState: 'confirmed_closed' }` (**VERIFIED CLOSED**)
    - `wrong` -> `{ ok: false, verified: false, error: 'invalid_observation', closeState: 'invalid_observation', detail: 'observed_hwnd_mismatch:expected_11_got_99' }` (**NOT VERIFIED**)
    - `failed` (`{ ok: false, windows: [] }`) -> `{ ok: false, verified: false, error: 'verification_unavailable', closeState: 'verification_unavailable', detail: 'window_state_failed' }` (**NOT VERIFIED**)
    - `present` -> `{ ok: false, verified: false, error: 'close_pending_confirmation', closeState: 'still_open', hasConfirmationDialog: false, ... }` (**NOT CLOSED**)

---

### 3.3 Blocker Two — Broken Cancellation Correlation (`FIXED AND VERIFIED`)

- **Root Cause:**
  1. `DesktopBridge` (`desktop/src/desktop-bridge.js` `/v1/do`) forwarded `{ command, mode, expectedDestination }` to `onDo` and dropped `body.operationId`.
  2. `main.js` (`onStop`) echoed `body.operationId` back to the caller without checking whether that operation was actually queued or executing when cancellation occurred.
  3. `evaluate-live-target-binding.ps1` (`Test-CorrelatedCancellationOutcome`) checked `operationId` and `cancelEpoch` only when present, allowing `missing-ids.json` (and `no-correlation` in `cancel.ps1`) to return `PASS`.

- **Operation Identity & Cancellation Lifecycle (`DesktopBridge` -> `OperationLifecycleTracker` -> `AppTaskQueue` -> `CancellationController` -> Evaluator):**
  - HTTP `/v1/do` validates `operationId` against `/^[A-Za-z0-9._:-]{1,128}$/` (`HTTP 400 invalid_operation_id` if malformed) and forwards it to `handleBridgeDo`. Legacy callers omitting `operationId` receive a generated unique ID (`op-<ts>-<seq>-<rand>`).
  - `OperationLifecycleTracker` records bounded per-operation state (`maxCompletedRecords = 128`): `queued` -> `executing` -> `completed` | `failed` | `cancelled_before_execution` | `cancelled_during_execution`.
  - Global emergency stop (`triggerHardStop` / `/v1/stop`) executes **immediately** even if `operationId` is omitted, stale, or malformed — never delaying input cleanup. `operationTracker.noteEpochCancel` atomically tags every currently `executing` operation (`interruptedIds`) and `queued` operation (`cancelledQueuedIds`) with the exact `cancelEpoch`.
  - `handleBridgeStop` calls `operationTracker.correlateStopReport`: `stopResponse.operationId` is populated **only** when the server-side stop epoch actually affected that operation (`requestedOperationAffected === true`). If the operation had already completed (`requestedOperationState: "already_completed"`) or was unknown/invalid, `requestedOperationAffected` is `false` and `operationId` is omitted.
  - When a fresh operation enters `runCore` in a new active epoch, `executor.resetAbort()` resets the executor's abort latch so subsequent commands execute normally after a stop.
  - `Test-CorrelatedCancellationOutcome` in `evaluate-live-target-binding.ps1` requires non-empty `phase.operationId`, exact matching `response.operationId`, authoritative `stopResponse` proof (`requestedOperationAffected === true`, `affectedOperationIds` membership when present, and matching `stopResponse.operationId`), and matching positive integer `cancelEpoch` values on both responses.

- **Before vs. After Independent Evidence:**
  - **`edge.cjs` `/v1/do` (`before-repro/edge.before.txt` -> `after-package/edge.after.txt`):**
    - Before: `received: { command: 'type test', mode: 'drive' }` (`operationId` dropped)
    - After (both `desktop/src` & `packaged/src`): `received: { command: 'type test', mode: 'drive', operationId: 'audit-501' }`
  - **`cancel.ps1` (`before-repro/cancel.before.txt` -> `after-source/cancel.after.txt`):**
    - Before: `no-correlation PASS partial_prefix_stopped_cleanly_zero_held`
    - After: `no-correlation FAIL missing_operation_response_id` (while `control` -> `PASS`, `unrelated` -> `FAIL`, `wrong-id` -> `FAIL`, `wrong-epoch` -> `FAIL`)
  - **`pipeline-compatible.ps1` (`before-repro/pipeline.before.txt` -> `after-source/pipeline.compatible.txt`):**
    - Before: `missing-ids PASS  0`
    - After: `missing-ids FAIL FAIL:missing_operation_response_id heldCount=0`

---

### 3.4 Blocker Three — Unknown Input State Reported as Clean (`FIXED AND VERIFIED`)

- **Root Cause:**
  1. In `desktop/src/main.js` (`handleBridgeStatus`), `heldInputs` and `heldCount` defaulted to `[]` and `0` when `win32` was null/unavailable.
  2. In `desktop/scripts/live-target-binding-test.ps1`, `$liveBridgeAdapter.GetHeldCount` fell back to `return 0` when `Invoke-BridgeStatus` returned `{ ok: false, error: "status_unavailable" }`, and `[int]` parameter/variable casts coerced `$null` to `0` in PowerShell.
  3. In `desktop/scripts/evaluate-live-target-binding.ps1`, `Get-Prop $after "heldCount" 0` defaulted missing `heldCount` to `0`, `Get-Prop $phase "postCancelTextA" $afterText` defaulted missing settled text to `after.textA`, and `Get-PhaseEvents $phase "postCancelEventsA"` defaulted missing event collection to `@()`.

- **Held-Input Status & Post-Cancellation Stability Contracts:**
  - `win32.getHeldInputState()` and `main.js` (`getAuthoritativeHeldInputState()` / `/v1/status`) emit explicit availability and cleanup state:
    - Available driver: `{ ok: true, available: true, heldCount: <int >= 0>, heldInputs: [...], cleanupOk: <bool>, cleanupStatus, failedReleases: [...], unresolvedCount: <int >= 0>, unresolvedInputs: [...], retryAttempts, observedAt, observedAtMs, source: "win32" }`.
    - Unavailable/failed driver: `{ ok: false, available: false, heldCount: null, heldInputs: null, cleanupOk: false, unresolvedCount: null, source: "unavailable", error: "native_input_driver_unavailable" }`, with top-level `/v1/status` reporting `heldAvailable: false, heldCount: null, heldInputs: null`.
  - PowerShell `ConvertTo-HeldInputObservationFromStatus` and `Test-VerifiedZeroHeldInput` reject `$null`, missing `heldCount`, booleans, strings, negative integers, `ok: false`, `available: false`, `heldInputs.Count != heldCount`, `cleanupOk == false`, `unresolvedCount != 0`, and non-empty `failedReleases` / `cleanup.failed` / `cleanup.remaining`.
  - Post-cancellation stability in `Evaluate-Phase` (`cancel_long_typing`) requires:
    - Explicit non-null string `postCancelTextA` (no fallback to `after.textA`);
    - Explicit non-null list `postCancelEventsA` (no fallback to `@()`);
    - Explicit `settledObservation` object with `eventsCollected === true`, distinct `requestId` from `afterObservationId`, and positive integer timestamps proving strict temporal ordering (`settledObservation.observedAtMs > afterObserveTsMs`);
    - Exact prefix match (`postCancelTextA === after.textA === settledObservation.textA`), zero post-cancel `TEXT`/`CLICK`/`WHEEL`/`SCROLL` events in Window A, and zero effects in Window B across both execution and settle windows.

- **Before vs. After Independent Evidence:**
  - **`cancel.ps1` (`before-repro/cancel.before.txt` -> `after-source/cancel.after.txt`):**
    - Before: `no-held PASS` and `no-stability PASS`
    - After: `no-held FAIL missing_held_count` and `no-stability FAIL missing_post_cancel_text_observation`
  - **`pipeline-compatible.ps1` (`before-repro/pipeline.before.txt` -> `after-source/pipeline.compatible.txt`):**
    - Before: `status-unavailable PASS  0`
    - After: `status-unavailable FAIL FAIL:held_input_status_unavailable heldCount=` (`after.heldCount` is `null`, never `0`)
    - *(Note: Unchanged `six-review/pipeline.ps1` slices hardcoded pre-edit line numbers `$lines[1574..1583]` from commit `b6f3143`, which throws a parse error after line shifts — captured honestly in `after-source/pipeline.unchanged.txt`, with `verification-integrity-final/pipeline-compatible.ps1` preserving the exact behavioral check per Section 6.)*

---

## 4. Complete Regression, Lint, Benchmark & Probe Results

### 4.1 New Mandatory Regression Matrix (`57 / 57 PASS` in `desktop/test/verification-integrity-blockers.test.js`)

- **Blocker One — 20 Window-State & Postcondition Cases (`20 / 20 PASS`):**
  1. Missing `exists` -> `invalid_observation` (`ok: false`)
  2. Missing `querySucceeded` (incl. `{ ok: true }`) -> `invalid_observation` (`ok: false`)
  3. Missing `hwnd` -> `invalid_observation` (`ok: false`)
  4. Wrong `hwnd` (`99` vs `11`) -> `invalid_observation` (`ok: false`)
  5. `exists: null` -> `invalid_observation` (`ok: false`)
  6. Nonboolean `exists` (`0`, `""`, `"false"`, `1`, `{}`) & contradictory absence fields -> `invalid_observation` (`ok: false`)
  7. Hidden existing window (`exists: true, visible: false`) -> `hidden_but_existing` (`ok: false`, never closed)
  8. Minimized existing window (`exists: true, minimized: true`) -> `minimized` (`ok: false`, never closed)
  9. Existing window with confirmation dialog -> `pending_confirmation` (`ok: false, hasConfirmationDialog: true`)
  10. Reused HWND (`handleReused: true`) -> `target_replaced` (`ok: false`)
  11. Changed PID -> `target_replaced` (`ok: false`)
  12. Failed native query (`ok: false` / `querySucceeded: false`) -> `verification_unavailable` (`ok: false`)
  13. Truncated enumeration fallback -> `verification_unavailable` (`ok: false`)
  14. Incomplete/partial/filtered/malformed-entry enumeration fallback -> `ok: false`
  15. Authoritative absence (both `windowState` and complete enumeration) -> `confirmed_closed` (`ok: true, verified: true`)
  16. Delayed genuine closure -> `confirmed_closed` (`ok: true`, `closeWindow` dispatched exactly `1` time across `3` polls)
  17. Wrong-window maximize evidence (`hwnd: 99`) -> `ok: false`
  18. Wrong-window minimize evidence (`hwnd: 99`) -> `ok: false`
  19. Wrong-window restore evidence (`hwnd: 99`) -> `ok: false`
  20. Wrong-window monitor geometry evidence (`hwnd: 99`) -> `ok: false`

- **Blocker Two — 17 Cancellation Correlation Cases via Real Loopback HTTP Bridge & Evaluator (`17 / 17 PASS`):**
  1. `operationId` (`audit-501`) survives real HTTP `/v1/do` (`400` on malformed IDs) -> `PASS`
  2. Auto-generated `operationId` for legacy callers -> `PASS`
  3. Valid active cancellation correlation -> `PASS`
  4. Missing operation-response ID -> `FAIL` (`missing_operation_response_id`)
  5. Missing stop correlation -> `FAIL` (`missing_stop_operation_correlation`)
  6. Both IDs missing -> `FAIL` (`missing_operation_response_id`)
  7. Both `cancelEpoch`s missing -> `FAIL` (`missing_stop_cancel_epoch`)
  8. Mismatched `operationId` -> `FAIL` (`operation_id_mismatch`)
  9. Mismatched `cancelEpoch` -> `FAIL` (`cancel_epoch_mismatch`)
  10. Stale stop response (`requestedOperationAffected: false`) -> `FAIL` (`stop_did_not_affect_target_operation`)
  11. Unrelated execution failure (`network_error`) -> `FAIL` (`unrelated_or_unrecognized_cancellation_error`)
  12. Stop arriving after completion (`already_completed`) -> `requestedOperationAffected: false`, `operationId` omitted
  13. Cancellation while queued before execution -> `cancelledBeforeExecution: true, interrupted: false` (`INCONCLUSIVE` in partial-typing evaluator)
  14. Overlapping active (`op-active-A`), queued (`op-queued-B`), and post-stop (`op-completed-C`) commands retain exact distinct identities
  15. Global emergency stop without `operationId` immediately releases held input
  16. Malformed `operationId` on `/v1/stop` never prevents emergency input cleanup
  17. Bounded `OperationLifecycleTracker` (`140+` operations capped at `<= 128` terminal records, `0` listener leaks)

- **Blocker Three — 20 Held-Input Availability & Post-Cancel Stability Cases (`20 / 20 PASS`):**
  1. Valid measured zero (`heldAvailable: true, heldCount: 0, heldInputs: []`) -> `PASS`
  2. Explicit nonzero `heldCount` (`2`) -> `FAIL` (`held_input_not_released`)
  3. Missing `after.heldCount` -> `FAIL` (`missing_held_count`)
  4. `after.heldCount = null` -> `FAIL` (`null_held_count` / `held_input_status_unavailable`)
  5. Invalid string `after.heldCount = "zero"` -> `FAIL` (`invalid_held_count`)
  6. Negative `after.heldCount = -1` -> `FAIL` (`invalid_held_count`)
  7. Failed `/v1/status` (`status_unavailable`) -> `FAIL` (`after.heldCount = null`)
  8. HTTP `/v1/status` timeout (`status_timeout`) -> `FAIL`
  9. Native `win32` driver unavailable (`/v1/status` reports `heldAvailable: false, heldCount: null`) -> `FAIL`
  10. Empty `/v1/status` response -> `FAIL`
  11. Contradictory `heldCount = 0` vs `heldInputs = ['vk:16']` -> `FAIL` (`contradictory_held_input_evidence`)
  12. Remaining unresolved release (`cleanupOk: false, unresolvedCount: 1`) -> `FAIL` (`unresolved_input_release_failure`)
  13. Missing `postCancelTextA` -> `FAIL` (`missing_post_cancel_text_observation`)
  14. Missing `postCancelEventsA` -> `FAIL` (`missing_post_cancel_events_observation`)
  15. Missing `settledObservation` -> `FAIL` (`missing_settled_observation`)
  16. Reused/stale settled timestamp (`settledObserveTsMs == afterObserveTsMs`) -> `FAIL` (`stale_or_reused_settled_observation`)
  17. Additional text after cancellation -> `FAIL` (`typing_continued_after_cancel`)
  18. Delayed unauthorized input into Window B during settle window -> `FAIL` (`unexpected_effect_in_B`)
  19. Genuine partial typing + verified cleanup through shared runner pipeline -> `PASS`
  20. Failed release followed by recovery + fresh measured zero on `/v1/status` -> `PASS`

### 4.2 Full Test Suite & Lint Counts

| Suite | Command / Scope | Total | Passed | Failed | Skipped | Duration | Raw Evidence |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Desktop Serial Suite (48 files)** | `SKYFALL_NO_LIVE_INPUT=1 node --test --test-concurrency=1 test/*.test.js` | **309** | **306** | **0** | **3** *(live `SendInput` subtests)* | `70.65 s` | `after-source/desktop-tests.txt` |
| **Brain Pytest Suite** | `brain\.venv\Scripts\python.exe -m pytest -v` | **4,528** | **4,344** | **0** | **184** | `375.44 s` | `after-source/brain-pytest.txt` |
| **ESLint `no-undef`** | `npm run lint:undef` | — | **0 errors** | **0** | 1 warning *(unused disable in `injection-shield.js`)* | `< 2 s` | `after-source/eslint-undef.txt` |
| **PowerShell 7.7.1 `-SelfTest`** | `pwsh -File live-target-binding-test.ps1 -SelfTest` | **6 pos + 25 neg + 14 pipeline** | **All PASS** | **0** | **0** | `3.8 s` | `after-source/pwsh-selftest.txt` |
| **PowerShell 7.7.1 `-IntegrationTest`** | `pwsh -File live-target-binding-test.ps1 -IntegrationTest` | **1 valid + 13 fault runs** | **All PASS** | **0** | **0** | `2.7 s` | `after-source/integration-report.json` |

### 4.3 60-Command Everyday Corpus Benchmark (`--no-live-input`, Isolated Fixtures)

From `after-source/benchmark-60-isolated.json`:
- **Deterministic Local Zero-Model Routing Coverage:** **`58 / 60` (`96.67%`)** (`routing` p50 `0.017 ms`, p95 `0.045 ms`, `0` failures; `warmBridgeHttp` p50 `0.343 ms`; `preinvokeHookE2E` `12 / 12` verified, p50 `120.71 ms`; `winrtOcr` `100%` ground-truth accuracy, p50 `19.41 ms`; `raceFreeCancellation` p50 `0.005 ms`).
- **Safely Attempted on Isolated Non-Input Fixtures:** `8 / 60` -> **`8 / 8` (`100%`) independently verified completion** (`13.33%` of full 60-command corpus), `0` acknowledged-only, `0` failed, `50` skipped (`skipped_no_live_input_authorized`), `2` open-ended L4 tasks unsupported in Zero-Cloud.
- **Skyfall Inference & Cloud Egress:** **`0` model requests, `0` decision requests, `0 B` outbound cloud bytes**.

### 4.4 Independent Behavioral Probe Replays — Source vs. Extracted Package

| Independent Script | Source Outcome (`after-source/`) | Extracted Package Outcome (`after-package/`) | Parity |
| --- | --- | --- | --- |
| `edge.cjs` | `missing`, `hidden`, `wrong`, `failed` -> NOT VERIFIED / NOT CLOSED; `absent` -> `confirmed_closed`; `/v1/do` preserves `operationId: 'audit-501'` | Identical across all 6 window cases + `/v1/do` + `/v1/stop` | **100% Identical** |
| `cancel.ps1` | `control` -> `PASS`; `unrelated`, `no-correlation`, `no-held`, `wrong-id`, `wrong-epoch`, `no-stability` -> `FAIL` | Shares PowerShell scripts + verified bridge contract | **All 7 Expected Verdicts** |
| `pipeline-compatible.ps1` | `baseline` -> `PASS (heldCount=0)`; `status-unavailable` -> `FAIL (heldCount=null)`; `missing-ids` -> `FAIL` | Shares PowerShell runner pipeline | **All 3 Expected Verdicts** |
| `verify.cjs` | `55 []` (`0` diffs); `heldMouseButton: 'left', heldKeys: [16], calls: 4, retryCalls: 4` | `heldMouseButton: 'left', heldKeys: [16], calls: 4, retryCalls: 4` | **100% Identical** |
| `probe.cjs` (`66` cases) | `0` unauthorized effects on replacement HWND `99` | Byte-for-byte identical JSON (`0` unauthorized effects) | **100% Identical** |
| `probe2.cjs` (`33` cases) | `0` unauthorized effects on replacement HWND `99` | Byte-for-byte identical JSON (`0` unauthorized effects) | **100% Identical** |
| `extra.cjs` (`12` cases) | `6/6` emergency releases succeed; `3/3` `swap=1` spatial mutations rejected with `0` effects | Byte-for-byte identical JSON | **100% Identical** |
| `post.cjs` (`3` cases) | `failed` -> `verification_unavailable`; `background` -> targets leftmost `99` (`close_pending_confirmation` on static mock); `native` -> `maximize_unconfirmed` | Byte-for-byte identical JSON | **100% Identical** |

---

## 5. Rebuilt Installer Extraction, Parity Proof & SHA-256 Hashes

### 5.1 Packaged Source, Native Binary & `latest.yml` Parity

- **Packaged Desktop JS (`desktop/src` vs. `package-extract/packaged/src` unpacked from `resources/app.asar`):** **`55 / 55` files byte-for-byte identical** (`verify.cjs`: `55 []`).
- **Native Helper Binary Parity (`native/*/*.exe` vs. `package-extract/payload/resources/native/*.exe`):** **`3 / 3` byte-for-byte identical** (`skyfall-uia.exe`, `skyfall-hook.exe`, `skyfall-native-host.exe`).
- **`latest.yml` Size & SHA-512 Parity:** **`true`**
  - `size`: `164477007`
  - `sha512`: `xnlb5GRzzHb2c02D/uglWY55NMHwF8a8PeM82Q3kuAHnYCxU4YkDpNZCPvklMoHqL+Xya6/nv2QgGo9e7TkQ8A==`

### 5.2 Artifact Size & SHA-256 Manifest

| Artifact | Path | Size (Bytes) | SHA-256 |
| --- | --- | ---: | --- |
| **Windows x64 Installer** | `desktop\dist\Skyfall-Setup-3.2.0-x64.exe` | `164,477,007` | `5551fb7db737ed922237155d724c7e8c4a661df291d4e3a66df80b792261c339` |
| **Installer Blockmap** | `desktop\dist\Skyfall-Setup-3.2.0-x64.exe.blockmap` | `172,119` | `fb3004bb97c679adff9229709cda8788c299c552feca7c4939a00bf7757bbe79` |
| **`latest.yml`** | `desktop\dist\latest.yml` | `351` | `0a24b4cd79aeb76818e6c83c48b22b68ce357c3c651cf3a6770a6ea60872f9ae` |
| **Packaged `Skyfall.exe`** | `package-extract\payload\Skyfall.exe` | `250,922,496` | `d44ecc21274f90e6fbf7419c7bbb9394b6230bcef40d407d5972919832301dc2` |
| **Packaged `app.asar`** | `package-extract\payload\resources\app.asar` | `4,840,164` | `7cadd9807e522c19900f7a178fd90ff2a8b11ec4c2f3df4fc9ef6060b7ed4e03` |
| **Packaged `skyfall-uia.exe`** | `package-extract\payload\resources\native\skyfall-uia.exe` | `71,680` | `21e71f025a3201b393bd215743d33a9f5c68041ea8166d8d2b5024c2095ba4a3` |
| **Packaged `skyfall-hook.exe`** | `package-extract\payload\resources\native\skyfall-hook.exe` | `8,704` | `7dab795218fac0a10720fb230c7cd51b8b7ea4b469b38559d826d658ed8eb8a9` |
| **Packaged `skyfall-native-host.exe`** | `package-extract\payload\resources\native\skyfall-native-host.exe` | `6,144` | `1b549b82190cfe8cbdfc0fc54cb2c027c648477095d1c9d391160993ce0e6960` |
| **Packaged Browser Extension (`10` files)** | `package-extract\payload\resources\extension\*` *(bundled unpacked inside installer; no standalone `.zip` rebuilt)* | `66,929` | Per-file SHA-256 recorded in `after-package/artifact-hashes.json` |

### 5.3 Non-Installation & Historical Evidence Preservation Proof

- **Installed `Skyfall.exe` (`C:\Users\emili\AppData\Local\Programs\Skyfall\Skyfall.exe`):** `250,922,496` bytes, SHA-256 `c8e8a4c80835178776d4f753017772216dfc958e44c03aaefc0c0babfd9b887c` (**unchanged**).
- **Installed `app.asar` (`C:\Users\emili\AppData\Local\Programs\Skyfall\resources\app.asar`):** `4,716,568` bytes, SHA-256 `0297dd8e8aec31e532e7dc8c9c413d58cc9d58503b88e3bf0e63e8741354de54` (**unchanged**).
- **Live Antigravity Plugin (`C:\Users\emili\.gemini\config\plugins\skyfall\*`):** All `9` files verified SHA-256 unchanged.
- **Independent Audit Directory (`C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\six-review`):** All `18` files verified SHA-256 identical against `six-review-baseline-hashes.json`.

---

## 6. Remaining Limitations & Evidence Directory Location

### 6.1 Remaining Operational Limitations
1. **Supervised Live OS Input Run (`-AllowLiveDesktop`):** Per Section 9's prohibition on sending live desktop keyboard or mouse input during automated verification, `desktop/scripts/live-target-binding-test.ps1 -AllowLiveDesktop` was not executed against live OS focus/input (`NOT TESTED`). All 6 phases and 13 pipeline fault controls were verified through the shared production pipeline (`Invoke-TargetBindingRunnerPipeline`) with isolated simulated adapters. After approved candidate installation, run `pwsh -File desktop/scripts/live-target-binding-test.ps1 -AllowLiveDesktop` hands-off to validate live Win32 focus/input delivery.
2. **Physical Hardware Takeover Latency:** Genuine non-injected human hardware input (`node scripts/measure-physical-takeover.js --interactive --samples 10`) requires a supervised human keypress/mouse deflection (`NOT TESTED` in unattended runs).
3. **Authenticode Code Signing:** Cloud signing credentials (`AZURE_TENANT_ID`, `SKYFALL_SIGN_*`, `CSC_LINK`) were not configured in this local build session, so `electron-builder` produced an unsigned local release-candidate installer.

### 6.2 Raw Evidence Directory
`C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\verification-integrity-final`

- `six-review-baseline-hashes.json`
- `pipeline-compatible.ps1`
- `before-repro\edge.before.txt`, `cancel.before.txt`, `pipeline.before.txt`
- `after-source\desktop-tests.txt`, `brain-pytest.txt`, `eslint-undef.txt`, `pwsh-selftest.txt`, `pwsh-integrationtest.txt`, `integration-report.json`, `benchmark-60-isolated.json`, `cancel.after.txt`, `pipeline.compatible.txt`, `pipeline.unchanged.txt`, `baseline.compatible.json`, `status-unavailable.compatible.json`, `missing-ids.compatible.json`, `probe.source.json`, `probe2.source.json`, `extra.source.json`, `post.source.json`
- `after-package\build-installer.txt`, `verify.after.txt`, `edge.after.txt`, `artifact-hashes.json`, `probe.package.json`, `probe2.package.json`, `extra.package.json`, `post.package.json`
- `package-extract\payload\` & `package-extract\packaged\`
