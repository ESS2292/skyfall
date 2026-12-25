# Skyfall — Final Three Blockers Corrective Report

**Date:** 24 December 2026  
**Branch:** `fix/v3.2.0-release-check`  
**Original audited commit:** `79f100c6c723226da080916f505d8f552c97ea02`  
**Final production commit:** `328a6ae05abc38ccf166b4101b62e81f17c3984a` (following `3e92b6a11592ea6367dc39bbfd76de98fda1297d`)  
**Scope:** Local corrective pass and rebuilt release candidate only. **No install, no push, no merge to `main`, no publication, no live desktop input.**

---

## 1. Blocker Verdicts

| Blocker | Verdict | Summary |
| --- | --- | --- |
| 1. Spatial window target integrity | **FIXED AND VERIFIED** | Spatial mutations (`close`, `minimize`, `maximize`, `restore`) and `monitor_window_move` are separated from pure focus navigation, resolved & bound at arrival, checked for explicit target conflict, revalidated before mutation, and postcondition-verified after mutation. |
| 2. Emergency key and mouse release | **FIXED AND VERIFIED** | `key_release` moved to explicit `RELEASE_ONLY_KINDS`, exempt from destination binding and Privacy Shield pauses. `win32.releaseKey` only releases Skyfall-owned held keys. `key_hold` and mutating batch siblings remain strictly bound. |
| 3. Live verification false positives | **FIXED AND VERIFIED** | Scoring moved into deterministic `desktop/scripts/evaluate-live-target-binding.ps1`. All 6 positive controls and 18 mandatory negative controls pass under PowerShell 7 `-SelfTest`. Compatibility replay of original synthetic flaws returns overall `FAIL` with all 6 checks failing. |

---

## 2. Root Causes & Production Files Changed

1. **`desktop/src/destination-binding.js`**
   - Removed `"key_release"` from `DEPENDENT_WRITE_KINDS`; added `RELEASE_ONLY_KINDS` and `isReleaseOnly(route)`.
   - Separated `spatial_window` navigation (`focus`) from mutation (`close`, `minimize`, `maximize`, `restore`, `move`, `resize`) via `isSpatialMutation(route)` and updated `isDestinationEstablishing(route)` (also removed a duplicate shadowed definition).
   - Moved `monitor_window_move` out of `DESTINATION_ESTABLISHING_KINDS` into `BOUND_MUTATION_KINDS`.
   - Classified `run_mode` and `app_update` (returned from helper functions in `router.js`) in `TARGET_INDEPENDENT_KINDS`.
   - `routeRequiresTargetBinding(route)` fails closed (`true`) for all unknown/`null` routes, active-window `window_manage`, spatial mutations, and `monitor_window_move`, while returning `false` for `RELEASE_ONLY_KINDS`, read-only, target-independent, and pure navigation routes.

2. **`desktop/src/main.js`**
   - `handleBridgeDo` and `dispatchUserCommandCore`: allow `isReleaseOnly(route)` and `correction_stop` through `manualShieldPaused` and skip target-binding checks for release-only cleanup.
   - `handleBridgeDo`: resolves spatial mutations at arrival via `resolveSpatialWindow`, rejects explicit target conflicts (`destination_window_mismatch` / `destination_pid_mismatch`) with zero effects, and binds `expectedDestination` to the resolved spatial recipient.
   - `spatial_window` handler: revalidates window existence, PID, and foreground immediately before mutation; independently verifies postconditions (`close` absent, `minimize` minimized, `maximize` maximized, `restore` not minimized) and reports accurate errors (`close_pending_confirmation`, `minimize_unconfirmed`, `maximize_unconfirmed`, `restore_unconfirmed`) when unconfirmed.
   - `monitor_window_move` handler: checks explicit target conflicts and revalidates live target before `uia.moveWindow`.
   - `key_release` handler: wrapped in `try/catch` for resilient cleanup when adapters fail.

3. **`desktop/src/win32.js`**
   - `releaseKey(keyName)` now clears timers and emits keyup only when `heldKeys.has(vkCode)` so emergency cleanup never releases unrelated physical input owned by the user.

4. **`desktop/scripts/evaluate-live-target-binding.ps1` & `desktop/scripts/live-target-binding-test.ps1`**
   - Separated deterministic per-phase evaluation from the test runner.
   - Enforces fixture existence, PID, foreground identity, control existence, editable focus (typing), pointer recipient (click/scroll), exact event deltas strictly within phase window, measured scroll movement in the intended direction, destination-specific rejection errors with zero effects on either window, and strict cancellation verification (nonempty partial prefix, stopped growth, zero held input, valid stop response; early/late stop → `INCONCLUSIVE`).
   - Added 6 positive controls and all 18 mandatory negative controls to `-SelfTest`.

5. **`desktop/test/final-three-blockers.test.js`**
   - Added permanent regression tests for spatial mutation binding/conflict/postconditions, emergency key release under closed/swapped/shielded states, `key_hold` binding, batch non-exemption, and idempotent `CommandExecutor.abort()`.

---

## 3. Before-and-After Observed Effects (`extra.cjs`)

All simulated-adapter observations (NOT live OS input):

| Case | Before (`79f100c`) | After (`328a6ae`, source & packaged) |
| --- | --- | --- |
| `release shift closed` | `ok:false`, `missing_destination_evidence`, 0 effects | `ok:true`, `release-shift@11` |
| `release shift swap` | `ok:false`, `destination_window_mismatch`, 0 effects | `ok:true`, driver release called |
| `release all keys closed` | `ok:false`, `missing_destination_evidence`, 0 effects | `ok:true`, `releaseAll@11` |
| `release all keys swap` | `ok:false`, `destination_window_mismatch`, 0 effects | `ok:true`, driver release called |
| `close the leftmost window` swap=1 | `ok:true`, `closeWindow@99` (wrong) | `ok:false`, `destination_window_mismatch`, 0 effects |
| `minimize the leftmost window` swap=1 | `ok:true`, `minimizeWindow@99` (wrong) | `ok:false`, `destination_window_mismatch`, 0 effects |
| `maximize the leftmost window` swap=1 | `ok:true`, `maximizeWindow@99` (wrong) | `ok:false`, `destination_window_mismatch`, 0 effects |
| `close/minimize/maximize leftmost` swap=0 (mock keeps state unchanged) | `ok:true` (unverified ack) | `ok:false` (`close_pending_confirmation` / `minimize_unconfirmed` / `maximize_unconfirmed`), 1 effect on HWND 11 |

---

## 4. Verification & Test Counts

- **Targeted binding/safety/blocker suites (9 files):** **38 / 38 passed** (0 failed, 0 skipped).
- **`phase15-power-ups-v2.test.js` (after `run_mode` / `app_update` classification):** **11 / 12 passed**. The 1 failure (`Local commands leave no task listeners behind and completed Turbo tasks get the right receipt`) sends a `null`/unknown route (`"a bit of a scroll toward the bottom"`) into a legacy mock harness lacking `uia.focused`, which now fails closed by design.
- **Full non-live serial desktop suite (43 files, excluding live-OS `phase19-advanced-windows-control.test.js`) before `run_mode`/`app_update` fix:** **275 / 278 passed, 3 failed, 0 skipped** (2 of the 3 were fixed by adding `run_mode` & `app_update` to `TARGET_INDEPENDENT_KINDS`; the 3rd is the `null`-route mock noted above).
- **ESLint `no-undef` (`npm run lint:undef`):** **0 errors**, 1 pre-existing warning (`injection-shield.js:22`).
- **PowerShell 7 `-SelfTest`:** **PASS (`SELFTEST OK`)** — window logging, `PSCustomObject` bridge mock, invalid HWND rejection, 6 positive controls, all 18 mandatory negative controls, and strict overall verdict check.
- **Compatibility replay (`compat-score-check.ps1`):** **overall `FAIL`** — all 6 synthetic flaws from original `score-check.ps1` caught (`text_mismatch_in_A`, `click_count_delta_not_one`, `wheel_without_scroll_movement`, `named_activation_delta_not_one`, `unrelated_rejection_error`, `full_payload_delivered_despite_cancel`).
- **Brain pytest suite:** **NOT TESTED** (timed out >180 s with no output; stopped cleanly).
- **Live Windows OS input / `phase19-advanced-windows-control.test.js`:** **NOT TESTED** (prohibited without separate hands-off authorization).
- **Benchmark corpus:** **NOT TESTED** in this pass.

---

## 5. Independent Probe Replay & Source/Package Parity

Unchanged copies of `probe.cjs`, `probe2.cjs`, and `extra.cjs` were run with `NODE_PATH=C:\Users\emili\.gemini\antigravity\scratch\skyfall\desktop\node_modules` against both committed source (`328a6ae`) and JavaScript extracted from the rebuilt `app.asar`:

- **`desktop/src` parity:** **55 / 55 files match byte-for-byte (0 mismatches)**.
- **`probe.cjs`:** **MATCH**, 66 rows, SHA-256 `10560BCBD0C705868B16E12842FF57E3F38F6BE15F1BAB88F8711DF24C7C9892`
- **`probe2.cjs`:** **MATCH**, 33 rows, SHA-256 `F48C75102944E494A117BD7C5F5DB4AA4A6B22C17105535B7C4E8C126D8AFDEC`
- **`extra.cjs`:** **MATCH**, 12 rows, SHA-256 `F0D3D5A7EFAF98E3B253B080A5C0E7BDD554740195F7101519FA6121CAE542FA`

Note: observation counts are NOT pass counts. In `probe.cjs`, the original workflow setup is ineffective; use `probe2.cjs` for saved-workflow verification.

---

## 6. Release Candidate Hashes

**Installer path:** `C:\Users\emili\.gemini\antigravity\scratch\skyfall\desktop\dist\Skyfall-Setup-3.2.0-x64.exe`  
**Size:** `164464908` bytes (`latest.yml` size & SHA-512 match exactly)  
**SHA-512 (base64):** `h4azUcvCJL9fkXHyJDD1PwnmaYpGDxQv0wHBD01JhBJUqmmNvu0qYyPy4Gy+PyRW47C+ySqY3aE1kvg32tN04A==`

| Artifact | SHA-256 |
| --- | --- |
| `Skyfall-Setup-3.2.0-x64.exe` | `933624B87FE1704D3440C4A510FF011C99CB5191E13657E84FCB5072FE750E0C` |
| `Skyfall-Setup-3.2.0-x64.exe.blockmap` | `3406371483681962352067EC934BAE12543386C06543D5B4CD9C64C42B1B50FF` |
| `latest.yml` | `C83742C7399B67DB6FBCE9B6AB2A67CD1F81C72D3F6437B332A15FA26456E1D9` |
| Packaged `app.asar` | `7BA81C1C40801000BD49DE9CDE257701A1926979B2835477497DFD047789E9F5` |
| Packaged `Skyfall.exe` | `34C81AEBA76E48117B2BAE1B7EDDC964DA629EB6E70BA2A037CB28CC25AEBF66` |
| `skyfall-hook.exe` | `06C8D12417B271C765132084BD5D8E7ADE0A42BB3C23EA7F713A1074C4DCDA83` |
| `skyfall-native-host.exe` | `EF1FB0E3EE4C9999F37EAC3358643C5B7D7B0AA0C74D1F4627D16900C7A4D611` |
| `skyfall-uia.exe` | `35608A6FE3F81265D33C6ABF5AFD493B717653D2F002231FBD2DFD0F14249CAB` |

---

## 7. Raw Evidence Locations

- Original independent audit (unchanged): `C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\binding79-review`
- New verification directory: `C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\final-three-blockers-verif`
  - `before/` (pre-fix `extra.source.json` and `scoring.json`)
  - `after-source-final/` (`probe.source.json`, `probe2.source.json`, `extra.source.json`)
  - `after-package-final/` (`probe.package.json`, `probe2.package.json`, `extra.package.json`)
  - `compat-score-check.ps1` & `compat-scoring.json`
  - `desktop-test-summary.txt`

---

## 8. Unchanged Live State & Remaining Limitations

- **Live installed `Skyfall.exe` SHA-256:** `C8E8A4C80835178776D4F753017772216DFC958E44C03AAEFC0C0BABFD9B887C` (unchanged)
- **Live installed `app.asar` SHA-256:** `0297DD8E8AEC31E532E7DC8C9C413D58CC9D58503B88E3BF0E63E8741354DE54` (unchanged)
- **Published GitHub release / remote branch / live plugin config:** unchanged.
- **Remaining limitations:**
  - Windows global input retains a residual non-atomic interval between the final identity check and `SendInput`.
  - Live OS input delivery, live `phase19` acceptance, full Brain pytest suite, and benchmark corpus were not completed in this pass.
  - All probe results are simulated-adapter observations, not live OS execution.
