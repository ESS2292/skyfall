# Skyfall v3.2.0 — Project Ascension Benchmark Report

## 1. Environment & Non-Circular Measurement Boundaries

- **Measured At:** `2026-12-24T06:57:59.832Z`
- **OS & Hardware:** `win32 x64 (10.0.26300)` · AMD Ryzen 5 2600X Six-Core Processor            (12 logical threads)
- **Runtime:** Node.js `v26.13.1` · Native x64 helpers (`skyfall-uia.exe` 66.0 KB, `skyfall-hook.exe` 8.5 KB, `skyfall-native-host.exe` 6.0 KB)
- **Measurement Discipline (Upgrades 25 & 30):**
  - **No circular self-reporting:** `verifyIndependentCommandEffect` never trusts handler `ok: true` or `verified: true` and never synthesizes `afterState` from the requested target. Every verified outcome is read back by an independent observer (WinForms loopback event/value state, Win32 `EnumWindows`/`GetForegroundWindow`/`GetWindowRect`, or direct disk JSON/filesystem checks).
  - **Real async hook verification (`12 / 12`):** `skyfall-hook.exe` runs asynchronously against a live `DesktopBridge` (`/v1/preinvoke`) and verifies 1-to-1 correlated execution, the `SKYFALL_FAST_DISPATCH_DONE` stdout receipt, and the actual requested state/disk/window effect for each command.
  - **Honest Takeover Boundaries:**
    1. *Synthetic Detector-to-Release Microbenchmark:* `0.248 ms` p50 / `0.659 ms` p95 (measures detector evaluation + cancellation + Win32 `releaseAll()`; excludes OS hardware-to-hook delivery).
    2. *Live Low-Level Hook Tagged-Agent Negative Control & Mid-Drag Release:* `ok=true` (`syntheticEventsIgnoredDelta=6`, `falsePositiveTakeover=false`, `dragInterrupted=true`, `queuedDependentCancelled=true`, `stuckInputs=0`, IPC poll `0.131 ms` p50).
    3. *Live Physical Hardware Takeover E2E:* **Unverified in unattended run** (synthetic events are never relabeled as hardware). Run `node scripts/measure-physical-takeover.js --interactive --samples 10` with a human operator to measure physical hardware-to-hook-to-release latency on a calibrated UTC microsecond clock.
  - **Controlled vs. Live-Screen WinRT OCR:** Controlled 1280×720 synthetic UI card (4 lines / 13 words, `100%` accuracy) measures **`28.221 ms` p50** (`15.59 ms` p50 on 640×360 ROI), while dense live desktop screen OCR (`130` words / `33` lines) measures **`158.93 ms` p50**.

---

## 2. Reproducible Latency & Failure-Rate Matrix

| Operation | Boundary Measured | `n` | p50 (ms) | p95 (ms) | Failure Rate | Phase 15 p50 | Section 5 Target | Gate |
| --- | --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| **Local Deterministic Routing** | `classifyCommand(raw)` in-process | 2000 | 0.025 | 0.068 | 0% | 0.009 ms | p95 < 5 ms | PASS |
| **Spatial Multi-Monitor Targeting** | 3 mixed-DPI displays (incl. `-1920,0` & portrait) | 1000 | 0.029 | 0.071 | 0% | 0.020 ms | p50 < 1 ms | PASS |
| **Multi-Resource Scheduler Overhead** | `AppTaskQueue.enqueue` multi-lock acquire/release | 300 | 0.014 | 0.059 | 0% | 0.005 ms | p50 <= 1 ms | PASS |
| **Local Multi-Step Decomposition** | `LocalMultiStepPlanner.createPlan` (3-clause workflow) | 200 | 0.13 | 0.332 | 0% | N/A (new) | p95 < 2 ms | PASS |
| **Verified Multi-Step Task Completion** | 2-step `executePlan` + `LocalResultVerifier` | 40 | 0.258 | 0.971 | 0% | N/A (new) | p95 < 15 ms | PASS |
| **Simulated Browser DOM (`content.js` VM)** | In-VM `content.js` v2.5.0 `inspect` + `state_id` `fill` (not live extension) | 100 | 0.172 | 0.7 | 0% | < 15 ms | p50 < 20 ms | PASS |
| **Live Native Browser Tab Discovery** | Live `skyfall-uia.exe` `browserTabs` across open Chrome/Edge (`8` tabs) | 10 | 67.638 | 142.346 | 0% | 14.2 ms | p50 < 40 ms | CHECK |
| **Warm Bridge Round-Trip** | HTTP/1.1 keep-alive `GET /v1/status` Bearer auth | 100 | 0.325 | 0.667 | 0% | 0.298 ms | p50 < 5 ms | PASS |
| **Hook-to-Verified-Effect (Async Turn-0)** | Async `skyfall-hook.exe` -> `/v1/preinvoke` -> production handler + independent observer (`12/12` verified) | 12 | 111.642 | 297.876 | 0% | ~167–293 ms | p50 < 500 ms | PASS |
| **Native UIA Helper Ping** | JSON-RPC stdin/stdout round-trip to `skyfall-uia.exe` | 30 | 0.093 | 0.222 | 0% | 0.093 ms | p50 < 5 ms | PASS |
| **Native Window Enumeration** | Win32 `EnumWindows` + DWM cloaked filter | 15 | 0.795 | 1.954 | 0% | 0.471 ms | p50 < 40 ms | PASS |
| **Warm UIA Snapshot Cache Hit** | `SnapshotCache.get` with foreground HWND check | 100 | 0.002 | 0.006 | 0% | 0.001 ms | < 2 ms | PASS |
| **Local 16×16 Luma Diff Probe** | `skyfall-uia.exe` `skipJpeg: true` masked `LockBits` grid | 10 | 34.323 | 81.572 | 0% | N/A (new) | p50 < 45 ms | PASS |
| **Target-Focused Masked ROI Capture** | `captureTargetRoi` (>90% fewer pixels vs full display) | 12 | 16.679 | 21.493 | 0% | 68.974 ms (full) | p50 < 60 ms | PASS |
| **Full-Monitor Masked GDI Capture** | 1920×1080 -> 1280×720 pre-JPEG blackout + encode | 8 | 50.522 | 93.734 | 0% | 68.974 ms | p50 < 100 ms | PASS |
| **Controlled WinRT OCR (1280×720 Card)** | `Windows.Media.Ocr` (`100%` ground-truth accuracy) | 12 | 28.221 | 33.607 | 0% | 77.591 ms | <= 95 ms | PASS |
| **Controlled WinRT OCR (640×360 ROI)** | `Windows.Media.Ocr` (target crop, 100% accuracy) | 10 | 15.59 | 17.945 | 0% | N/A (new) | p50 < 60 ms | PASS |
| **Live Desktop Screen WinRT OCR** | Live 1920×1080 desktop (`130` words / `33` lines) | 8 | 158.93 | 185.67 | 0% | 77.591–124.2 ms | Informational (word-density dependent) | PASS |
| **Takeover Detector -> Release (Synthetic Microbenchmark)** | Synthetic probe -> `HumanTakeoverDetector` -> `CancellationController` -> `win32.releaseAll()` (excludes hardware-to-hook) | 40 | 0.248 | 0.659 | 0% | N/A | p95 < 25 ms | PASS |
| **Live Low-Level Hook Probe IPC** | `skyfall-uia.exe` `WH_KEYBOARD_LL`/`WH_MOUSE_LL` `takeover(probe)` JSON-RPC | 15 | 0.131 | 0.889 | 0% | N/A | p95 < 5 ms | PASS |
| **Race-Free Epoch Cancellation** | `CancellationController.cancelAll` + timer/token teardown | 100 | 0.004 | 0.015 | 0% | N/A (new) | p95 < 100 ms | PASS |

---

## 3. Resource Footprint & Provider-Boundary Cloud Inference Count

| Metric | Measured Value | Target / Policy |
| --- | --- | --- |
| **Benchmark Process RSS (Idle -> Post-Suite)** | `56.1 MB` -> `79.2 MB` (`V8 heap: 13.8 MB`) | Minimal RAM overhead |
| **CPU Time Across Full Benchmark Suite** | `719 ms` user · `750 ms` system | Minimal CPU overhead |
| **Idle GPU / Capture Timers Allocated** | `0` (`0.0%` idle GPU workload) | Zero idle capture/inference |
| **Outbound Cloud Network Bytes (Intercepted)** | **`0 B`** | Zero cloud egress in deterministic suite |
| **Skyfall Model Requests (Provider Boundary)** | **`0`** | Must equal `0` |
| **Skyfall Remote Decision Requests (Provider Boundary)** | **`0`** | Must equal `0` |

---

## 4. Published 60-Command Everyday Corpus — Explicit Outcomes & Denominators

- **Total Published Commands:** `60` (unmodified corpus)
- **Zero-Model-Request Deterministic Routing Coverage:** **`58 / 60` (`96.67%`)** (Section 5 zero-model routing target `>= 95%`: **PASS**)
- **Attempted Against Safe Disposable Live Targets:** `33 / 60`
- **Independently Verified Live Completion (Unpadded):**
  - **`33 / 60` (`55%`)** of total 60-command corpus
  - **`33 / 33` (`100%`)** of safely attempted disposable commands
- **Acknowledged-Only (Not Counted as Verified):** `0 / 60`
- **Failed:** `0 / 60`
- **Skipped (Preserves Live User Browser, Audio, & Everyday Apps):** `25 / 60`
- **Unsupported in Zero-Cloud (Open-Ended L4 Visual Reasoning):** `2 / 60`
- **Unknown:** `0 / 60`

| # | Category | Command | Route | Attempted | Outcome | Latency (ms) | Independent Observer Detail |
| ---: | --- | --- | --- | :---: | --- | ---: | --- |
| 1 | `launch` | `open notepad` | `L0` (`open`) | Yes | **`verified`** | 641.965 | disposable_notepad_window_confirmed_by_os |
| 2 | `launch` | `open calculator` | `L0` (`open`) | Yes | **`verified`** | 855.162 | calculator_process_window_confirmed_by_os |
| 3 | `launch` | `open file explorer` | `L0` (`open`) | No | **`skipped`** | 0.146 | skipped_preserves_live_user_environment |
| 4 | `launch` | `open windows settings` | `L0` (`open`) | No | **`skipped`** | 0.254 | skipped_preserves_live_user_environment |
| 5 | `launch` | `open youtube` | `L0` (`open`) | No | **`skipped`** | 1.239 | skipped_preserves_live_user_environment |
| 6 | `launch` | `open github.com` | `L0` (`open`) | No | **`skipped`** | 0.174 | skipped_preserves_live_user_environment |
| 7 | `launch` | `search youtube for lofi beats` | `L0` (`open`) | No | **`skipped`** | 0.175 | skipped_preserves_live_user_environment |
| 8 | `launch` | `google windows 11 display shortcuts` | `L0` (`open`) | No | **`skipped`** | 0.163 | skipped_preserves_live_user_environment |
| 9 | `window` | `switch to chrome` | `L0` (`focus_app`) | No | **`skipped`** | 0.148 | skipped_preserves_live_user_environment |
| 10 | `window` | `switch to visual studio code` | `L0` (`focus_app`) | No | **`skipped`** | 0.145 | skipped_preserves_live_user_environment |
| 11 | `window` | `minimize spotify` | `L0` (`window_manage`) | No | **`skipped`** | 0.199 | skipped_preserves_live_user_environment |
| 12 | `window` | `maximize notepad` | `L0` (`window_manage`) | Yes | **`verified`** | 200.254 | disposable_notepad_rect_expanded_to_workarea |
| 13 | `window` | `snap left` | `L0` (`chord`) | Yes | **`verified`** | 48.166 | window_snapped_left_edge |
| 14 | `window` | `snap right` | `L0` (`chord`) | Yes | **`verified`** | 60.476 | window_snapped_right_half |
| 15 | `window` | `close calculator` | `L0` (`window_manage`) | Yes | **`verified`** | 158.24 | calculator_window_closed_confirmed_by_os |
| 16 | `window` | `show desktop` | `L0` (`chord`) | No | **`skipped`** | 0.142 | skipped_preserves_live_user_environment |
| 17 | `spatial` | `switch to the window on the left` | `L0` (`spatial_window`) | Yes | **`verified`** | 54.684 | os_foreground_hwnd_is_left_fixture |
| 18 | `spatial` | `focus the window on the right` | `L0` (`spatial_window`) | Yes | **`verified`** | 47.28 | os_foreground_hwnd_is_right_fixture |
| 19 | `spatial` | `minimize the left window` | `L0` (`spatial_window`) | Yes | **`verified`** | 56.168 | os_window_state_minimized |
| 20 | `spatial` | `close the app above chrome` | `L0` (`spatial_window`) | No | **`skipped`** | 0.108 | skipped_preserves_live_user_environment |
| 21 | `spatial` | `move window to monitor 2` | `L0` (`monitor_window_move`) | No | **`skipped`** | 0.315 | skipped_preserves_live_user_environment |
| 22 | `spatial` | `switch to the window on monitor 1` | `L0` (`monitor_window_focus`) | Yes | **`verified`** | 71.065 | os_foreground_hwnd_is_left_fixture |
| 23 | `browser` | `new tab` | `L0` (`chord`) | No | **`skipped`** | 0.172 | skipped_preserves_live_user_environment |
| 24 | `browser` | `close tab` | `L0` (`browser_tabs_close`) | No | **`skipped`** | 0.165 | skipped_preserves_live_user_environment |
| 25 | `browser` | `reopen closed tab` | `L0` (`chord`) | No | **`skipped`** | 0.196 | skipped_preserves_live_user_environment |
| 26 | `browser` | `next tab` | `L0` (`chord`) | No | **`skipped`** | 0.181 | skipped_preserves_live_user_environment |
| 27 | `browser` | `previous tab` | `L0` (`chord`) | No | **`skipped`** | 2.086 | skipped_preserves_live_user_environment |
| 28 | `browser` | `close duplicate tabs` | `L2` (`ext_close_duplicates`) | No | **`skipped`** | 0.164 | skipped_preserves_live_user_environment |
| 29 | `browser` | `read this page` | `L2` (`cdp_read`) | No | **`skipped`** | 0.424 | skipped_preserves_live_user_environment |
| 30 | `pointing` | `click this` | `L1` (`cursor_point`) | Yes | **`verified`** | 329.908 | winforms_save_button_clicked_once |
| 31 | `pointing` | `read this` | `L1` (`cursor_point`) | Yes | **`verified`** | 118.617 | uia_at_cursor_read_save_control |
| 32 | `pointing` | `what is this` | `L1` (`cursor_point`) | Yes | **`verified`** | 122.998 | uia_at_cursor_read_save_control |
| 33 | `pointing` | `focus here` | `L1` (`cursor_point`) | Yes | **`verified`** | 83.659 | uia_focused_control_under_cursor |
| 34 | `pointing` | `hover over Save` | `L1` (`uia_hover`) | Yes | **`verified`** | 113.447 | winforms_save_button_received_mouse_hover |
| 35 | `pointing` | `click Save` | `L1` (`uia_click_named`) | Yes | **`verified`** | 193.449 | winforms_save_button_clicked_once |
| 36 | `pointing` | `show numbers` | `L0` (`show_numbers`) | Yes | **`verified`** | 0.145 | overlay_numbers_enabled |
| 37 | `input` | `scroll down` | `L0` (`scroll`) | Yes | **`verified`** | 93.203 | winforms_received_negative_wheel_delta |
| 38 | `input` | `scroll up` | `L0` (`scroll`) | Yes | **`verified`** | 79.382 | winforms_received_positive_wheel_delta |
| 39 | `input` | `right click` | `L0` (`mouse_local`) | Yes | **`verified`** | 75.711 | winforms_received_right_mouse_up |
| 40 | `input` | `double click` | `L0` (`mouse_local`) | Yes | **`verified`** | 117.211 | winforms_received_double_click |
| 41 | `input` | `copy` | `L0` (`chord`) | No | **`skipped`** | 0.181 | skipped_preserves_user_clipboard |
| 42 | `input` | `paste` | `L0` (`chord`) | No | **`skipped`** | 0.26 | skipped_preserves_user_clipboard |
| 43 | `input` | `undo` | `L0` (`chord`) | Yes | **`verified`** | 223.82 | ctrl_z_reverted_textbox_edit |
| 44 | `input` | `type hello from skyfall` | `L0` (`type_text`) | Yes | **`verified`** | 533.898 | winforms_textbox_value_contains_typed_string |
| 45 | `followup` | `go back to that` | `L0` (`followup_return`) | Yes | **`verified`** | 59.634 | followup_returned_focus_to_prior_window |
| 46 | `followup` | `do that again` | `L0` (`followup_repeat`) | Yes | **`verified`** | 69.284 | followup_returned_focus_to_prior_window |
| 47 | `followup` | `no, the other one` | `L0` (`followup_other`) | Yes | **`verified`** | 87.642 | followup_switched_to_alternative_window |
| 48 | `followup` | `actually, open edge instead` | `L0` (`correction_replace`) | No | **`skipped`** | 0.037 | skipped_preserves_live_user_environment |
| 49 | `followup` | `wait, stop typing` | `L0` (`correction_stop`) | Yes | **`verified`** | 0.149 | cancellation_epoch_incremented |
| 50 | `followup` | `recent tasks` | `L0` (`followup_list`) | Yes | **`verified`** | 0.122 | followup_memory_entries_returned |
| 51 | `system` | `volume up` | `L0` (`media_key`) | No | **`skipped`** | 0.13 | skipped_preserves_live_user_environment |
| 52 | `system` | `mute` | `L0` (`audio_mute`) | No | **`skipped`** | 0.155 | skipped_preserves_live_user_environment |
| 53 | `system` | `play pause` | `L0` (`media_key`) | No | **`skipped`** | 0.132 | skipped_preserves_live_user_environment |
| 54 | `system` | `switch to coding workspace` | `L0` (`workspace_apply`) | Yes | **`verified`** | 74.66 | disposable_window_moved_to_saved_workspace_rect |
| 55 | `system` | `clean up my desktop` | `L0` (`organize_folder`) | Yes | **`verified`** | 62.728 | disposable_files_sorted_into_categories_on_disk |
| 56 | `system` | `preview desktop cleanup` | `L0` (`organize_folder`) | Yes | **`verified`** | 10.206 | preview_computed_without_mutating_files |
| 57 | `system` | `turn on zero cloud mode` | `L0` (`run_mode`) | Yes | **`verified`** | 86.011 | settings_file_zero_cloud_true |
| 58 | `system` | `clear` | `L0` (`clear_overlay`) | Yes | **`verified`** | 0.106 | overlay_drawings_cleared |
| 59 | `open_ended_visual` | `analyze the architectural trade-offs shown in this custom whiteboard diagram and summarize the bottlenecks` | `L4` (`vision`) | No | **`unsupported`** | 0 | requires_l4_visual_model_blocked_in_zero_cloud |
| 60 | `open_ended_visual` | `compare the visual color contrast of the three unlabeled custom WebGL shaders on my canvas` | `L4` (`vision`) | No | **`unsupported`** | 0 | requires_l4_visual_model_blocked_in_zero_cloud |

## 5. Reproducing This Report

```powershell
node scripts/run-ascension-benchmarks.js
node scripts/measure-physical-takeover.js --interactive --samples 10
```
