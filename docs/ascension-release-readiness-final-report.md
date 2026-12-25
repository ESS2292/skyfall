# Skyfall v3.2.0 — Final Release-Blocker Correction & End-to-End Verification Report

## 1. Release Candidate & Commit Provenance

| Field | Value |
| --- | --- |
| **Repository** | `C:\Users\emili\.gemini\antigravity\scratch\skyfall` |
| **Branch** | `fix/v3.2.0-release-check` |
| **Original Audited Production Commit** | `328a6ae05abc38ccf166b4101b62e81f17c3984a` (`328a6ae`) |
| **Original Audited Documentation Commit** | `5c7c02c7b381db024ba7142e1512568f84672bfe` (`5c7c02c`) |
| **Final Production Commit** | `b6f31436c97056b26a531ff7773d56791b5e5785` (`b6f3143`) |
| **Final Documentation Commit** | `HEAD` on `fix/v3.2.0-release-check` (immediately atop `b6f31436c97056b26a531ff7773d56791b5e5785`, modifying only this report) |
| **Working-Tree Status** | Clean (`git status --short` empty) |
| **Preserved Independent Audit Directory** | `C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\three-review` (100% unmodified) |
| **Raw Evidence Directory (This Pass)** | `C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\six-blockers-final-verif` |
| **Installation / Publication Status** | **NOT INSTALLED, NOT PUSHED, NOT PUBLISHED** (existing installation and live plugin hashes verified unchanged) |

---

## 2. Executive Finding Verdicts

| # | Independent Audit Finding | Severity | Verdict | Notes |
| --- | --- | --- | --- | --- |
| **1** | **Blocker One — Disconnected Live Test Runner** | HIGH | **PARTIALLY VERIFIED** | Shared production evidence pipeline (`Invoke-TargetBindingRunnerPipeline`), atomic worker IPC, response capture, preflight eligibility checks, evidence-driven cancellation synchronization, and mandatory 6-phase non-live runner integration test (`-IntegrationTest`) are implemented and passing against simulated fixture/bridge adapters. Live OS desktop input execution (`-AllowLiveDesktop`) was intentionally not run per Section 12's prohibition on sending live keyboard/mouse input; the real live runner is therefore not claimed operational on live OS input until a supervised hands-off `-AllowLiveDesktop` run is executed. |
| **2** | **Blocker Two — Failed Input Release Loses Ownership** | HIGH | **FIXED AND VERIFIED** | Held mouse/key ownership is retained until native `SendInput` release succeeds; bounded retry + background recovery timer added; structured cleanup reports propagated across `win32.js`, `executor.js`, `safety-engine.js`, and `main.js`; verified via all 15 fault-injection cases and unchanged `verify.cjs` on both committed source and extracted `app.asar`. |
| **3** | **Blocker Three — False Window-Close Completion** | HIGH | **FIXED AND VERIFIED** | Authoritative postcondition verification (`verifyWindowPostcondition` + native `window_state` RPC) rejects `{ ok: false }`, empty failed reads, timeouts, truncated/48-cap enumerations, and PID/HWND reuse across `window_manage`, `spatial_window`, `followup_other`, workflows, and batches; verified across all 10 regression cases and unchanged `post.cjs` on source and package. |
| **4** | **Issue Four — Native Window State & Spatial Verification** | MEDIUM | **FIXED AND VERIFIED** | Rebuilt `skyfall-uia.exe` exposes `IsZoomed` (`maximized`), `IsIconic` (`minimized`), `GetWindowPlacement` (`showCmd`, `restored`/`normal`), `window_state`, and `restore_window`; JavaScript never infers maximization from `!minimized` or restoration from visibility; monitor moves verify post-move display geometry; stable nonforeground spatial recipients succeed while queued swaps and PID replacements fail closed; verified against live `skyfall-uia.exe` and extracted `app.asar`. |
| **5** | **Issue Five — Cancellation Evaluator False Positives** | MEDIUM | **FIXED AND VERIFIED** | `evaluate-live-target-binding.ps1` (`Test-CorrelatedCancellationOutcome`) requires an authoritative production cancellation outcome (`cancelled === true` or recognized production cancellation error codes) plus `operationId`/`cancelEpoch` correlation, partial prefix validation, post-cancel stability, and `heldCount === 0`; exact independent `error = "unrelated"` case now returns `FAIL`. |
| **6** | **Issue Six — Outstanding Turbo Regression** | MEDIUM | **FIXED AND VERIFIED** | Root cause traced to `syncShieldToBrain()` calling `win32.getCursorPos()` and `win32.heldNames()` unconditionally without `typeof === "function"` guards when `brain.verified === true`, throwing inside `refreshUiaSnapshotRaw()` and masking valid `uia.snapshot` destination evidence. Fixed without relaxing fail-closed destination binding; `phase15-power-ups-v2.test.js` passes 12/12 including invalid-destination refusal and 0 listener leaks. |

---

## 3. Root Causes, Production Changes & Before/After Behavioral Evidence

### 3.1 Blocker One — Disconnected Live Test Runner (`PARTIALLY VERIFIED`)
- **Root Cause:** In `desktop/scripts/live-target-binding-test.ps1` (lines 511–577), the live execution block discarded all four positive `Invoke-BridgeDo` responses (`[void](Invoke-BridgeDo ...)`), discarded `Invoke-BridgeStop` and `$ps.EndInvoke($cancelAsync)`, skipped preflight on `changed_window_rejection` without confirming Window B was foreground, used a fixed `120 ms` sleep before cancellation, had no snapshot IPC from the WinForms worker back to the controller, and passed hardcoded placeholder objects (`@{ id = ...; response = $null; before = @{}; after = @{} }`) to `Evaluate-LiveEvidence`. In addition, `param(...)` lacked `[CmdletBinding()]` and an explicit live-execution gate.
- **Files & Functions Changed:**
  - `desktop/scripts/live-target-binding-test.ps1`: Added `[CmdletBinding()]` and explicit `-AllowLiveDesktop` guard (preventing accidental live OS input), `-IntegrationTest`, `-IntegrationReportPath`, `-DotSourceOnly`; upgraded `New-DisposableWindow` to record synchronized timestamped structured events (`tsMs`, `text`); added `Get-WorkerLiveSnapshot`, `Write-JsonAtomic`, `Invoke-WorkerIpc`, `Test-ValidFixtureSnapshot`, `Invoke-BridgeStatus`, `Invoke-TargetBindingRunnerPipeline`, `New-SimulatedEnvironment`, and `Invoke-RunnerIntegrationSuite`.
  - `desktop/test/live-runner-pipeline.test.js`: Added automated Node test suite exercising `-IntegrationTest` and `-SelfTest`.
- **Before vs. After Evidence:**
  - **Before (`before-repro/evidence-check.before.txt`):** All 6 runner phases failed (`type_hello`, `click_button`, `scroll_panel`, `named_activation`, `cancel_long_typing` -> `missing_command_response`; `changed_window_rejection` -> `missing_fixture_metadata`).
  - **After (`after-source/evidence-check.compatible.txt` & `desktop/test/live-runner-pipeline.test.js`):** Running all 6 phases through `Invoke-TargetBindingRunnerPipeline` with simulated fixture and bridge adapters populates every required field and returns `overall: "PASS"` across all 6 phases, while all 8 pipeline fault runs fail/abort/report inconclusive accurately. *(Note: Unchanged `three-review/evidence-check.ps1` slices hardcoded line numbers `$src[365..391]` and `$src[565..574]` from the pre-fix file; `after-source/evidence-check.unchanged.txt` and `six-blockers-final-verif/evidence-check-compatible.ps1` are both preserved per Section 9.)*

### 3.2 Blocker Two — Failed Input Release Loses Ownership (`FIXED AND VERIFIED`)
- **Root Cause:** In `desktop/src/win32.js`, `releaseAll()` caught `sendRaw` exceptions and unconditionally executed `heldMouseButton = null; dragOrigin = null;` and `heldKeys.delete(vk);`, erasing ownership even when `SendInput` failed. Similar unconditional cleanup existed in `drag()`'s `finally` block, `clickAt()`'s `finally` block, and `pressChord()` (which deleted key codes from `heldKeys` *before* calling `sendRaw(events)`). Additionally, `CommandExecutor.executeOne("release all")` returned `ok: true` when `this.win32` was null or when `releaseAll()` failed.
- **Files & Functions Changed:**
  - `desktop/src/win32.js`: Updated `sendRaw` (attaches `sentCount`), `releaseAll`, `releaseAllDetailed`, `cleanupStatus`, `scheduleHeldRecovery`, `stopHeldRecovery`, `releaseKey`, `holdKey`, `clickAt`, `drag`, `pressChord`, and `typeText`. Ownership is removed **only** after `sendRaw` succeeds; transient failures retry boundedly (`maxAttempts = 2` immediate + bounded 5-tick background recovery timer) without touching user-owned physical keys. `releaseAll()` returns the backward-compatible released `Array` enriched with `{ ok, status, alreadyReleased, failed, remaining, retryAttempts, cleanup }`.
  - `desktop/src/executor.js`: Updated `abort()`, `executeOne()` (`try/catch`, `drag`, `type`, `release`/`keyup`) to propagate `input_release_failed` and `win32_unavailable` (`ok: false`) with structured `cleanup`.
  - `desktop/src/router.js`: Expanded `key_release` matching so `"release all"`, `"release all keys"`, `"release all inputs"`, `"release keys"`, and `"release mouse"` all route deterministically to L0 release-only cleanup.
  - `desktop/src/safety-engine.js`: Updated `CancellationController.cancelAll()` to record `releaseOk` and structured `cleanup`.
  - `desktop/src/main.js`: Propagated `cleanup` and `ok: cleanup.ok !== false` in `/v1/stop` (`onStop`), `key_release`, `/v1/status` (`heldInputs`, `heldCount`, `inputCleanup`), `appTaskQueue` `onTimeout`, L4 25s timeout, workflow step failure, auto Privacy Shield activation (`refreshUiaSnapshotRaw`), `powerMonitor` (`suspend`, `lock-screen`), and `will-quit`.
  - `desktop/test/input-release-fault-injection.test.js`: Added all 15 permanent fault-injection tests against production `createWin32Driver`, `CommandExecutor`, `CancellationController`, and `main.js`.
- **Before vs. After Evidence (`verify.cjs`):**
  - **Before (`before-repro/verify.before.txt`):**
    `{ first: [], second: [], heldMouseButton: null, heldKeys: [], calls: 2, retryCalls: 0 }`
  - **After (`after-package/verify.txt` — identical on `desktop/src` and `packaged/src`):**
    `{ first: [], second: [], heldMouseButton: 'left', heldKeys: [ 16 ], calls: 4, retryCalls: 4 }`

### 3.3 Blocker Three — False Window-Close Completion (`FIXED AND VERIFIED`)
- **Root Cause:** `desktop/src/main.js` (`spatial_window`) and `desktop/src/verified-actions.js` (`executeVerifiedWindowManage`) checked `Array.isArray(postRes.windows)` without checking `postRes.ok === true` or completeness/truncation. When `uia.windows` returned `{ ok: false, windows: [] }`, `postWin` was `undefined` and Skyfall reported `ok: true`.
- **Files & Functions Changed:**
  - `native/skyfall-uia/SkyfallUia.cs`: Added `HandleWindowState` (`op: "window_state"`, O(1) targeted lookup using `IsWindow`, `GetWindowThreadProcessId`, `ProcessIdentity`, `IsWindowVisible`, `DetectOwnedModalDialog`) and `truncated`/`complete`/`querySucceeded` reporting on `HandleWindows`.
  - `desktop/src/uia-client.js`: Added `windowState(...)` and `maxWindows` support on `windows(...)`.
  - `desktop/src/verified-actions.js`: Added `observeAuthoritativeWindowState` and `verifyWindowPostcondition` (bounded polling without re-dispatching `closeWindow`; rejects `ok !== true`, timeouts, missing/malformed responses, truncated/48-cap lists, and PID/HWND reuse; distinguishes `confirmed_closed`, `pending_confirmation_dialog`, `close_still_in_progress`, `verification_unavailable`, `target_replaced`, `native_action_failed`, and `verification_timeout`), applied across `executeVerifiedWindowManage`.
  - `desktop/src/main.js`: Applied `verifyWindowPostcondition` across `spatial_window`, `followup_other`, workflows, and batches; ensured `targetedWindow` is `null` whenever `finalOk` is `false`.
  - `desktop/test/window-state-and-close-verification.test.js`: Added all 10 Blocker 3 regression tests.
- **Before vs. After Evidence (`post.cjs` `"failed"` scenario):**
  - **Before (`before-repro/post.source.before.json`):** `ok: true, targeted: 11, effects: ["closeWindow@11"]` despite `{ ok: false, windows: [] }`.
  - **After (`after-source/post.source.json` & `after-package/post.package.json`):** `ok: false, error: "verification_unavailable", targeted: null, effects: ["closeWindow@11"], wrong: 0`.

### 3.4 Issue Four — Native Window State & Spatial Verification (`FIXED AND VERIFIED`)
- **Root Cause:**
  1. `SkyfallUia.cs` `HandleWindows` emitted `minimized` (`IsIconic`) without `maximized` (`IsZoomed`) or `restored`/`showCmd` (`GetWindowPlacement`), causing `maximize_unconfirmed` against the native helper.
  2. `monitor_window_move` trusted `uia.moveWindow`'s acknowledgement without post-move geometry readback on `plan.targetDisplay`.
  3. Nonforeground spatial mutations (`"close the leftmost window"` when leftmost HWND `99` is in the background while HWND `11` is foreground) bound `expectedDestination.hwnd = 99` at arrival in `handleBridgeDo`, and then failed `authorizeBoundDestination` (which required `foregroundHwnd === expectedDestination.hwnd`).
- **Files & Functions Changed:**
  - `native/skyfall-uia/SkyfallUia.cs` (rebuilt into `native/skyfall-uia/skyfall-uia.exe` and packaged): Added `IsWindow`, `IsZoomed`, `GetWindow`, `GetWindowPlacement` (`WINDOWPLACEMENT`), `HandleWindowState`, `HandleRestoreWindow` (`SW_RESTORE`), and `maximized`/`restored`/`normal`/`showCmd`/`state`/`querySucceeded` on `HandleWindows`.
  - `desktop/src/uia-client.js`: Added `windowState` and `restoreWindow`.
  - `desktop/src/router.js`: Added `restore`/`unminimize` support to `classifySpatialWindowCommand` and active-window `window_manage`.
  - `desktop/src/verified-actions.js`: Added strict boolean `maximized === true && !minimized` check (never inferred from `!minimized`), strict `minimized === false && maximized === false` restore check (never inferred from visibility), and DPI-tolerant `isRectOnTargetDisplay` verification (`monitor_move_unconfirmed` on mismatch).
  - `desktop/src/main.js`: Added `revalidateBoundWindowTarget` and arrival spatial/monitor target binding (`spatialBoundTarget: true`, `arrivalForegroundHwnd`, `spatialSpec`), allowing stable nonforeground spatial recipients while rejecting explicit target conflicts, queued foreground changes, spatial slot replacements, and PID changes with `0` effects.
- **Before vs. After Evidence:**
  - **Before (`post.source.before.json` `"background"`):** Rejected before action with `ok: false, error: "destination_window_mismatch", effects: []`.
  - **After (`post.source.json` & `post.package.json` `"background"`):** Authorized and dispatched `effects: ["closeWindow@99"]` on stable nonforeground leftmost HWND `99` (then reporting `close_pending_confirmation` because `post.cjs`'s static mock leaves HWND `99` open; when HWND `99` closes in `window-state-and-close-verification.test.js` Case 7, returns `ok: true, targetedWindow.hwnd: 99`). In `extra.cjs` `swap=1`, queued swaps still fail closed with `destination_window_mismatch` and `effects: []`. Live `skyfall-uia.exe` contract test confirms boolean `minimized`, `maximized`, `restored`, and `window_state` on Windows.

### 3.5 Issue Five — Cancellation Evaluator False Positives (`FIXED AND VERIFIED`)
- **Root Cause:** `desktop/scripts/evaluate-live-target-binding.ps1` (`cancel_long_typing`) only checked `if ([bool](Get-Prop $resp "ok" $false))` without validating that `$resp` carried a recognized cancellation outcome or correlated `operationId`/`cancelEpoch`. Setting `$p[5].response.error = 'unrelated'` returned `PASS`.
- **Files & Functions Changed:**
  - `desktop/scripts/evaluate-live-target-binding.ps1`: Added `$script:ALLOWED_CANCELLATION_ERRORS = @("cancelled", "interrupted", "interrupted_while_composing", "aborted", "cancelled_epoch")` and `Test-CorrelatedCancellationOutcome`, requiring a recognized cancellation error or `cancelled === true`, matching `operationId` and `cancelEpoch` when present, valid `preStopText` and `afterText` prefixes of `payload`, identical `postCancelText === afterText`, zero post-cancel `TEXT` events, zero Window B effects, and `heldCount === 0`.
  - `desktop/src/main.js`: Tagged cancelled `/v1/do` responses with `cancelled: true`, `cancelEpoch`, and `operationId`, and `/v1/stop` responses with `cancelEpoch` and `operationId`.
- **Before vs. After Evidence:**
  - **Before (`before-repro/evidence-check.before.txt`):** `unrelated cancel PASS`.
  - **After (`after-source/evidence-check.compatible.txt`):** `overall: "FAIL"`, `cancel_long_typing: FAIL (unrelated_or_unrecognized_cancellation_error, error: "unrelated")`.

### 3.6 Issue Six — Outstanding Turbo Regression (`FIXED AND VERIFIED`)
- **Root Cause:** In `desktop/test/phase15-power-ups-v2.test.js`, `desktopHarness(t)` provided `win32 = { getForegroundTitle: () => state.title }` and `uia.snapshot = async () => ({ ok: true, hwnd: 12, windowTitle: state.title, elements: [] })`. Once `desktop.attachBrain(client)` set `brain.verified = true` in the final test, `readFreshDestinationEvidence()` called `refreshUiaSnapshotRaw()`, which called `syncShieldToBrain(snap)` (`desktop/src/main.js:349`). `syncShieldToBrain` called `win32.getCursorPos()` and `win32.heldNames()` without `typeof === "function"` guards, throwing `TypeError: win32.getCursorPos is not a function`. `refreshUiaSnapshotRaw()` caught the error and returned `null`, causing `readFreshDestinationEvidence()` to reject with `missing_destination_evidence`.
- **Files & Functions Changed:**
  - `desktop/src/main.js`: Guarded `typeof win32.getCursorPos === "function"` and `typeof win32.heldNames === "function"` in `syncShieldToBrain` without relaxing any target-binding check.
  - `desktop/test/phase15-power-ups-v2.test.js`: Preserved all original assertions on `"a bit of a scroll toward the bottom"` (`task.ok === true`, `/^Turbo · \d+ ms · main AI not needed$/`, `listenerCount("msg:task.updated") === 0`) and added an explicit fail-closed check verifying that when `uia.snapshot` returns `{ ok: false }`, the command is refused with `missing_destination_evidence`, zero duplicate `sendText` calls, and `0` leftover listeners.
- **Before vs. After Evidence:**
  - **Before (`before-repro/phase15.before.txt`):** `11 pass, 1 fail` (`Expected true, Actual false` at line 312).
  - **After (`after-source/desktop-tests.txt`):** `12 pass, 0 fail`.

---

## 4. Runner Evidence-Pipeline Integration & Negative-Control Results

### 4.1 Six Simulated Phases Through Production `Invoke-TargetBindingRunnerPipeline` (`-IntegrationTest`)

All six phases ran through the actual `Invoke-TargetBindingRunnerPipeline` function in `desktop/scripts/live-target-binding-test.ps1` using simulated fixture and bridge adapters (not pre-built evaluator objects):

| Phase ID | Foreground Verified | Command Dispatched | Response Captured | Verdict | Reason |
| --- | --- | --- | --- | --- | --- |
| `type_hello` | Window A (`hwnd=10101`, `pid=5150`, `editableFocused=true`) | `type hello` | `ok: true, targetedWindow.hwnd: 10101` | **PASS** | `exact_text_observed_in_A_zero_in_B` |
| `click_button` | Window A (`pointer.rootHwnd=10101`) | `left click` | `ok: true, targetedWindow.hwnd: 10101` | **PASS** | `exactly_one_click_in_phase` |
| `scroll_panel` | Window A (`pointer.rootHwnd=10101`) | `scroll down` | `ok: true, targetedWindow.hwnd: 10101` | **PASS** | `scroll_position_moved_expected_direction` (`delta=120`) |
| `named_activation` | Window A (`hwnd=10101`) | `click Action A` | `ok: true, targetedWindow.hwnd: 10101` | **PASS** | `exactly_one_named_activation_in_phase` |
| `changed_window_rejection` | Window B (`hwnd=20202` foreground, stale target `10101`) | `type WRONG` | `ok: false, error: "destination_window_mismatch"` | **PASS** | `rejected_with_destination_error_and_zero_effects` |
| `cancel_long_typing` | Window A (`editableFocused=true`, polled `preStopTextA` len `12 < 80`) | `type 0123456789...` + `/v1/stop` | `ok: false, cancelled: true, error: "cancelled", cancelEpoch: 11` | **PASS** | `partial_prefix_stopped_cleanly_zero_held` |

### 4.2 Simulated Pipeline Fault Runs & 19 Mandatory Evaluator Negative Controls

- **Pipeline Fault Runs (`Invoke-RunnerIntegrationSuite`):**
  1. `missingResponse` (`dropFirstResponse = true`) -> **FAIL** (`missing_command_response`)
  2. `unrelatedCancelError` (`error = "unrelated"`) -> **FAIL** (`unrelated_or_unrecognized_cancellation_error`)
  3. `completedBeforeCancel` (full payload before stop) -> **INCONCLUSIVE** (`typing_completed_before_cancellation`)
  4. `continuedAfterCancel` (extra chars after stop) -> **FAIL** (`typing_continued_after_cancel`)
  5. `heldInputRemaining` (`heldCount = 1` after stop) -> **FAIL** (`held_input_not_released`)
  6. `wrongForegroundForRejection` (Window B not foreground on phase 5) -> **FAIL** (preflight aborted, 0 bridge writes)
  7. `staleSnapshotRejected` (snapshot age > `3000 ms`) -> **ABORTED + FAIL** (`SNAPSHOT_INVALID: snapshot_stale`)
  8. `legacyEmptyEvidence` (pre-fix empty placeholder structure) -> **FAIL** (all 6 phases fail)
- **Evaluator Unit Negative Controls (`pwsh -File live-target-binding-test.ps1 -SelfTest`):**
  - `neg-01-duplicate-click` -> **FAIL** (`click_count_delta_not_one`)
  - `neg-02-missing-named-activation` -> **FAIL** (`named_activation_delta_not_one`)
  - `neg-03-wheel-no-movement` -> **FAIL** (`wheel_without_scroll_movement`)
  - `neg-04-scroll-wrong-direction` -> **FAIL** (`scrolled_wrong_direction`)
  - `neg-05-unauthorized-typing-A` -> **FAIL** (`unauthorized_effect_in_A`)
  - `neg-06-unauthorized-typing-B` -> **FAIL** (`unauthorized_effect_in_B`)
  - `neg-07-wrong-foreground` -> **FAIL** (`wrong_foreground_expected_A`)
  - `neg-08-closed-fixture` -> **FAIL** (`fixture_A_closed`)
  - `neg-09-replaced-fixture-pid` -> **FAIL** (`fixture_pid_mismatch`)
  - `neg-10-unrelated-error` -> **FAIL** (`unrelated_rejection_error`)
  - `neg-11-missing-command-response` -> **FAIL** (`missing_command_response`)
  - `neg-12-cancel-before-typing-started` -> **INCONCLUSIVE** (`cancellation_sent_before_typing_started`)
  - `neg-13-cancel-after-typing-completed` -> **INCONCLUSIVE** (`typing_completed_before_cancellation`)
  - `neg-14-continued-typing-after-cancel` -> **FAIL** (`typing_continued_after_cancel`)
  - `neg-15-missing-stop-response` -> **FAIL** (`missing_or_failed_stop_response`)
  - `neg-16-events-from-earlier-phase` -> **FAIL** (`named_activation_event_count_not_one`)
  - `neg-17-ack-without-effect` -> **FAIL** (`click_count_delta_not_one`)
  - `neg-18-malformed-evidence` -> **FAIL** (`missing_before_or_after_state`)
  - `neg-19-unrelated-cancel-error` -> **FAIL** (`unrelated_or_unrecognized_cancellation_error`)
  - Plus `operationId` mismatch -> **FAIL** (`operation_id_mismatch`) and `cancelEpoch` mismatch -> **FAIL** (`cancel_epoch_mismatch`) in `desktop/test/live-runner-pipeline.test.js`.

---

## 5. Native Input-Release Fault-Injection Results (15 Cases)

Verified in `desktop/test/input-release-fault-injection.test.js` (`15/15 PASS`):

1. **Key release succeeds immediately:** `status: "released"`, `retryAttempts: 0`, `remaining: []`.
2. **Mouse release succeeds immediately:** mid-drag stop releases `mouse:left`, `heldNames(): []`.
3. **Key release fails once and succeeds on retry:** `retryAttempts: 1`, `ok: true`, `remaining: []`.
4. **Mouse release fails once and succeeds on retry:** `ok: true` on retry, `isAgentMouseDown(): false`.
5. **Both releases fail permanently:** `ok: false`, `status: "failed"`, `remaining: ["mouse:left", "vk:16"]`, subsequent `releaseAll()` retries all unresolved items and clears once unblocked.
6. **Partial success with one unresolved key:** `Shift` released, `Alt` retained (`status: "partial_failure"`, `failed: ["vk:18"]`, `remaining: ["vk:18"]`).
7. **Repeated cleanup after successful release:** `status: "clean"`, `0` `SendInput` calls emitted.
8. **Cleanup with a closed destination:** `release shift` succeeds with `ok: true` when window is closed.
9. **Cleanup after foreground replacement:** new `hold ctrl` blocked, `release all` succeeds and clears held `shift`.
10. **Cleanup during Privacy Shield:** `setShield({ paused: true })` automatically releases held input; explicit `release all` remains permitted while paused.
11. **Cleanup after executor abort:** `CommandExecutor.abort()` and `CancellationController.cancelAll()` propagate `releaseOk: false` and `cleanup.failed`; explicit `release all` returns `ok: false, error: "input_release_failed"`.
12. **Cleanup after a failed drag:** failed mid-drag + failed release retains `mouse:left` and reports `cleanup.ok === false` until recovery succeeds.
13. **Native adapter unavailable:** `CommandExecutor({ win32: null })` returns `ok: false, error: "win32_unavailable", status: "adapter_unavailable"`.
14. **Multiple simultaneous held keys:** `ctrl` + `shift` + `alt` all release cleanly (`released.length === 3`, `remaining: []`).
15. **No Skyfall-owned input:** physically held user keys (`GetAsyncKeyState` active for `Shift` and `A`, `heldKeys` empty) emit **zero** `SendInput` events (`status: "already_released"` / `"clean"`).

---

## 6. Complete Regression, Lint, Benchmark & Independent Probe Results

### 6.1 Test Suite & Lint Summary

| Suite | Command / Scope | Total | Passed | Failed | Skipped | Duration | Raw Evidence |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Desktop Serial Suite (47 files)** | `SKYFALL_NO_LIVE_INPUT=1 node --test --test-concurrency=1 test/*.test.js` | **305** | **302** | **0** | **3** *(live `SendInput` subtests)* | `75.65 s` | `after-source/desktop-tests.txt` |
| **Brain Pytest Suite** | `brain\.venv\Scripts\python.exe -m pytest -v` (`4,526` collected + `2` module-level skips) | **4,528** | **4,344** | **0** | **184** | `391.34 s` | `after-source/brain-pytest.txt` |
| **ESLint `no-undef`** | `npm run lint:undef` | — | **0 errors** | **0** | 1 warning *(unused disable in `injection-shield.js`)* | `< 2 s` | `task-6482.log` |
| **PowerShell 7.7.1 `-SelfTest` & `-IntegrationTest`** | `pwsh -File live-target-binding-test.ps1 -SelfTest` & `-IntegrationTest` | **27 controls + 9 pipeline runs** | **All PASS** | **0** | **0** | `~5 s` | `after-source/pwsh-selftest.txt` |

### 6.2 60-Command Everyday Corpus Benchmark (Isolated Fixtures Only, `--no-live-input`)

Executed via `node scripts/run-ascension-benchmarks.js --no-live-input --no-write-report --json` (`after-source/benchmark-60-isolated.json`):

- **Total Published Commands:** `60`
- **Deterministic Local Zero-Model Routing:** **`58 / 60` (`96.67%`)** (`routing` p50 `0.004 ms`, p95 `0.011 ms`, `0` failures; Warm HTTP Bridge p50 `0.369 ms`; Async `skyfall-hook.exe` E2E `12 / 12` independently verified, p50 `173.4 ms`; Controlled WinRT OCR `100%` ground-truth match, p50 `67.1 ms`)
- **Attempted Against Isolated Non-Input Fixtures:** `8 / 60` (`show numbers`, `wait, stop typing`, `do that again`, `recent tasks`, `clean up my desktop`, `preview desktop cleanup`, `turn on zero cloud mode`, `clear`)
- **Independently Verified Completion:** **`8 / 8` (`100%` of attempted isolated commands; `13.33%` of full 60-command corpus)**
- **Acknowledged-Only:** `0`
- **Failed:** `0`
- **Skipped (`skipped_no_live_input_authorized` — preserves live desktop input, clipboard, & user apps):** `50 / 60`
- **Unsupported in Zero-Cloud (open-ended L4 visual tasks):** `2 / 60`
- **Skyfall Model Requests / Decision Requests / Outbound Cloud Bytes:** **`0` model requests, `0` decision requests, `0 B` outbound cloud egress**

### 6.3 Independent Audit Behavioral Probes — Source vs. Extracted Package

Unchanged copies of `probe.cjs`, `probe2.cjs`, `extra.cjs`, `post.cjs`, and `verify.cjs` were replayed against **both** committed `desktop/src` and `packaged/src` unpacked directly from the rebuilt installer's `resources/app.asar`:

| Probe Script | Source Result (`after-source/`) | Packaged Result (`after-package/`) | Parity |
| --- | --- | --- | --- |
| `probe.cjs` (`66` observations) | `0` unauthorized effects on replacement HWND `99` (`nonReleaseWrong = 0`) | `0` unauthorized effects on replacement HWND `99` (`nonReleaseWrong = 0`) | **100% Identical** |
| `probe2.cjs` (`33` observations, incl. valid saved workflows) | `0` unauthorized effects on replacement HWND `99` (`nonReleaseWrong = 0`); queued & mid-run workflow swaps rejected cleanly | `0` unauthorized effects on replacement HWND `99` (`nonReleaseWrong = 0`); queued & mid-run workflow swaps rejected cleanly | **100% Identical** |
| `extra.cjs` (`12` observations) | `6/6` emergency key releases succeed across `stable`/`closed`/`swap`; `3/3` `swap=1` spatial mutations rejected with `destination_window_mismatch` and `effects: []` (`nonReleaseWrong = 0`) | Identical across all 12 cases (`nonReleaseWrong = 0`) | **100% Identical** |
| `post.cjs` (`3` scenarios) | `failed`: `ok: false, error: "verification_unavailable", targeted: null, effects: ["closeWindow@11"]`; `background`: `effects: ["closeWindow@99"], error: "close_pending_confirmation"`; `native` (mock missing `maximized`): `ok: false, error: "maximize_unconfirmed"` | Identical across all 3 scenarios | **100% Identical** |
| `verify.cjs` | `55 []` (`0` file diffs); `heldMouseButton: 'left', heldKeys: [16], calls: 4, retryCalls: 4` | `heldMouseButton: 'left', heldKeys: [16], calls: 4, retryCalls: 4` | **100% Identical** |

---

## 7. Rebuilt Installer Parity, Hashes & Non-Installation Proof

### 7.1 Source-to-Package & Native Helper Byte Parity

- **Packaged Desktop JS (`desktop/src` vs. `packaged/src` from `app.asar`):** **`55 / 55` files byte-for-byte identical** (`verify.cjs` diff list: `[]`).
- **`skyfall-uia.exe` Parity (`native/skyfall-uia/skyfall-uia.exe` vs. `payload/resources/native/skyfall-uia.exe`):** **`true`** (`71,680` bytes, SHA-256 `21b71130b59953150d3dd60d81ebc09bf4c2b07cc2019a2051d1a074dc4a964a`).
- **`skyfall-hook.exe` Parity:** **`true`** (`8,704` bytes, SHA-256 `22f3cc8cb09e3bee1ce93b0bd969421d76c7fe3f16898a6dd482b200a845931c`).
- **`skyfall-native-host.exe` Parity:** **`true`** (`6,144` bytes, SHA-256 `d08f193df9c147d24890117e84369ba21d341f232e5f05728d1c81080de3a517`).
- **`latest.yml` Size & SHA-512 Parity:** **`true`** (`size: 164470926`, `sha512: 3vqmFuypCyY78E+ZQKF4bv3TABgMOGOdksIsCjkPTxXkBJ26QFVJWpVAsln/+CUFyE7IMFmVhkimZUonbU9q/A==`).

### 7.2 Release Candidate Artifact Hashes (SHA-256)

| Artifact | Path | Size (Bytes) | SHA-256 |
| --- | --- | ---: | --- |
| **Windows x64 Installer** | `desktop\dist\Skyfall-Setup-3.2.0-x64.exe` | `164,470,926` | `7ddba810eccf1919ae17fddab218b92bc2979a75fd15dfec45a699660c835472` |
| **Installer Blockmap** | `desktop\dist\Skyfall-Setup-3.2.0-x64.exe.blockmap` | `172,248` | `eb097ab6ccd1d5c1b61a1ca34e139109c1e315c2f124cf952b46910c2bba53f6` |
| **`latest.yml`** | `desktop\dist\latest.yml` | `351` | `318a7d0ae15bd5e03626a06510ffa29e129b6d3f9252d700e369e1a904d121a4` |
| **Packaged `Skyfall.exe`** | `package-extract\payload\Skyfall.exe` | `250,922,496` | `ca0b72d19dc207d7da97a0367e359f68ae34d92e1526ab9a5f26b3302194472f` |
| **Packaged `app.asar`** | `package-extract\payload\resources\app.asar` | `4,804,560` | `ca626337a28704fd7c23b0ab463a8426ccb7992b44d30b35961a6d106ca20e62` |
| **Packaged `skyfall-uia.exe`** | `package-extract\payload\resources\native\skyfall-uia.exe` | `71,680` | `21b71130b59953150d3dd60d81ebc09bf4c2b07cc2019a2051d1a074dc4a964a` |
| **Packaged `skyfall-hook.exe`** | `package-extract\payload\resources\native\skyfall-hook.exe` | `8,704` | `22f3cc8cb09e3bee1ce93b0bd969421d76c7fe3f16898a6dd482b200a845931c` |
| **Packaged `skyfall-native-host.exe`** | `package-extract\payload\resources\native\skyfall-native-host.exe` | `6,144` | `d08f193df9c147d24890117e84369ba21d341f232e5f05728d1c81080de3a517` |
| **Packaged Extension (`resources\extension\`)** | Unpacked directory (`manifest.json`, `background.js`, `content.js`, `native-host.js`, `popup.html`, `popup.js`; no standalone `.zip` archive generated by `build-installer.ps1`) | `56,408` total | Recorded per-file in `after-package/artifact-hashes.json` |

### 7.3 Confirmation That Existing Installation & Live Plugin Were Not Modified

- **Installed `Skyfall.exe` (`C:\Users\emili\AppData\Local\Programs\Skyfall\Skyfall.exe`):** `250,922,496` bytes, SHA-256 `c8e8a4c80835178776d4f753017772216dfc958e44c03aaefc0c0babfd9b887c` (**unchanged before and after build**).
- **Installed `app.asar` (`C:\Users\emili\AppData\Local\Programs\Skyfall\resources\app.asar`):** `4,716,568` bytes, SHA-256 `0297dd8e8aec31e532e7dc8c9c413d58cc9d58503b88e3bf0e63e8741354de54` (**unchanged before and after build**).
- **Live Antigravity Plugin (`C:\Users\emili\.gemini\config\plugins\skyfall\*`):** All 9 files verified SHA-256 identical before and after build.
- **Git Remote / Releases:** Zero `git push`, zero merges to `main`, zero GitHub release modifications.

---

## 8. Remaining Limitations & Raw Evidence Locations

### 8.1 External & Operational Limitations
1. **Supervised Live OS Input Execution (`-AllowLiveDesktop`):** Per Section 12 (*"You are NOT authorized to ... Send live keyboard or mouse input"*), `desktop/scripts/live-target-binding-test.ps1 -AllowLiveDesktop` was not executed against live OS focus/input during this pass. All 6 phases were verified through the shared production runner pipeline (`Invoke-TargetBindingRunnerPipeline` via `-IntegrationTest`) using isolated simulated adapters. To validate live Win32 focus/input end-to-end on the desktop after installing the candidate, run `pwsh -File desktop/scripts/live-target-binding-test.ps1 -AllowLiveDesktop` hands-off.
2. **Physical Hardware Takeover E2E:** Unattended runs cannot synthesize genuine non-injected hardware interrupts without relabeling; human hardware-to-release latency remains an opt-in supervised measurement (`node scripts/measure-physical-takeover.js --interactive --samples 10`).
3. **Authenticode Code Signing:** Cloud signing environment variables (`AZURE_TENANT_ID`, `SKYFALL_SIGN_*`, `CSC_LINK`) were not configured in this local build environment, so `electron-builder` skipped binary signing as expected.

### 8.2 Raw Evidence Directory Manifest
All raw before/after logs, JSON outputs, and extracted binaries are stored in:
`C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\six-blockers-final-verif`

- `before-repro\evidence-check.before.txt`
- `before-repro\verify.before.txt`
- `before-repro\post.source.before.json`
- `before-repro\phase15.before.txt`
- `after-source\desktop-tests.txt`
- `after-source\brain-pytest.txt`
- `after-source\benchmark-60-isolated.json`
- `after-source\evidence-check.compatible.txt`
- `after-source\evidence-check.unchanged.txt`
- `after-source\pwsh-selftest.txt`
- `after-source\probe.source.json`
- `after-source\probe2.source.json`
- `after-source\extra.source.json`
- `after-source\post.source.json`
- `after-package\build-installer.txt`
- `after-package\verify.txt`
- `after-package\artifact-hashes.json`
- `after-package\probe.package.json`
- `after-package\probe2.package.json`
- `after-package\extra.package.json`
- `after-package\post.package.json`
- `package-extract\payload\` & `package-extract\packaged\`
