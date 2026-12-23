# Skyfall — Project Ascension Security, Privacy & Reliability Report

**Branch:** `fix/v3.2.0-release-check`  
**Scope:** Phases 16–22 Real-Time Computer Use Upgrades (01–30), Re-Audit Hardening, and v3.2.0 Post-Release Spot-Check Fixes (`Skyfall-Remaining-Fixes.md`)  
**Test Suite:** `desktop/test/phase23-release-check-regressions.test.js` + `desktop/test/phase16-22-reaudit-regressions.test.js` + `desktop/test/phase20-adversarial-safety.test.js` + `desktop/test/phase14-power-ups.test.js` + `brain/tests/test_acting_lock.py`

---

## 1. Non-Negotiable Safety Architecture

Skyfall increases local autonomy while enforcing strict defense-in-depth boundaries across all six execution lanes (`L0`, `L1`, `L1.5`, `L2`, `L3`, `L4`):

1. **Central Action Authorization (`desktop/src/safety-engine.js` — Upgrade 21):**
   - Unifies risk classification into `read_only`, `routine_reversible`, `elevated`, `mandatory_hard_gate`, and `hard_blocked`.
   - **Mandatory Hard Gates (never overridden by YOLO Mode):**
     1. `shell_execution` (PowerShell / system commands — catastrophic patterns such as `-EncodedCommand`, `Invoke-Expression`, `irm | iex`, `format`, `diskpart`, `Remove-Item -Recurse -Force`, `reg delete`, and Defender tampering are unconditionally `hard_blocked`).
     2. `payments_financial` (checkout, buy, place order, wire/transfer funds, billing, crypto).
     3. `permanent_deletion` (delete account/repo/project, permanently delete, empty Recycle Bin, format/wipe, uninstall, drop table).
     4. `secrets_credentials` (passwords, passcodes, API keys, 2FA/OTP, seed phrases, private keys, secret relay).
     5. `external_submission` (public posting, email/message send, production deploy, OAuth grant).
     6. `security_settings` (disabling firewall/Defender/BitLocker/Privacy Shield, registry editing, root certificates).
   - **Hidden/BiDi Unicode Protection:** `revealHiddenChars()` surfaces zero-width and BiDi override characters (`U+202E`, `ZWSP`, etc.) and escalates to a mandatory hard gate.
   - **Untrusted & Model Consent Isolation:** `approvalFromPage` and `trapFlagged` inputs are hard-blocked (`injected_or_fake_approval`), and `approvalFromModel` forces explicit user approval even when YOLO Mode is active (`confirmationsEnabled: false`) — neither a webpage, DOM attribute, OCR string, nor AI model can ever supply user consent.
   - **Global Typed-Text & Secret Redaction (`redactActionSummary`):** Typed, dictated, replaced, and DOM-filled payloads plus secret patterns are redacted across session snapshots, history, follow-up memory (`replayCommand` cleared), metrics timelines, receipts, and `~/.freefall/audit.jsonl`.

2. **Fail-Closed 7-Attribute Stale-Observation Protection (`ObservationBindingGuard` — Upgrade 22):**
   - Binds pre-dispatch targets to `sessionGeneration`, monotonic `instructionRevision` (never bounded history array length), `appIdentity` (`appName`, `pid`, `hwnd`, `windowId`), `tabIdentity` (`tabId`, URL origin/path), `uiStateVersion` (`stateId`), `observationTimestampMs` (TTL), and `targetFingerprint` (`role`, `label`, `bounds` with `18 px` max coordinate drift).
   - Fails closed on missing window/tab/target evidence and aborts on any replacement window (`foreground_hwnd_changed` / `window_identity_changed`), requiring fresh approval if a same-window control shifted position (`target_moved`).

3. **Race-Free Monotonic Cancellation & Lock Retention (`CancellationController` & `AppTaskQueue` — Upgrades 13 & 23):**
   - `Esc × 2`, `/v1/stop`, voice `"Wait, stop"`, and human takeover advance a monotonic `cancelEpoch` and abort the active `AbortSignal` (`< 0.02 ms` teardown).
   - Cancellation and Privacy Shield state are rechecked after every awaited observation, UIA read, GDI capture, and WinRT OCR pass so late completions never dispatch commands or repopulate stopped caches.
   - `AppTaskQueue` retains conflicting resource locks when a task times out while an uncooperative writer is still running, preventing concurrent resource corruption until the prior worker settles or is isolated.

4. **Cheapest-Signal Local Verification & Per-Chunk Input Guard (`LocalResultVerifier` & `TextComposer` — Upgrades 18, 19 & 24):**
   - Verifies outcomes via `1. Browser DOM -> 2. Native UIA -> 3. Window Metadata -> 4. WinRT OCR -> 5. Local Pixel Diff`, separating `verified`, `acknowledged`, `failed`, `cancelled`, and `unknown` (e.g. unchanged Notepad after `Open Calculator` fails verification).
   - `TextComposer` and `CommandExecutor` revalidate destination `hwnd`, app, tab, focused `elementId`, editability, password status, and Privacy Shield before every 24-character chunk, and `CrossAppWorkflowRunner` verifies exact occurrence-count value deltas while preserving newer user clipboard edits.

5. **Low-Level OS Physical Human Takeover & Single-Agent Acting Lock (`SkyfallUia.cs`, `HumanTakeoverDetector` & `acting.py` — Upgrade 25):**
   - `skyfall-uia.exe` runs a dedicated background `WH_KEYBOARD_LL` + `WH_MOUSE_LL` monitor thread (storing `0` keycodes) that distinguishes `SKYF`-signed synthetic `SendInput` (`0x534B5946`, `LLKHF_INJECTED`, `LLMHF_INJECTED`) from genuine physical hardware key taps, modifier holds, clicks, wheel scrolls, and pointer deflection (`> 26–32 px`) across both `drive` and `background` modes.
   - Immediately calls `unpinCursor()` + `releaseAll()` + `triggerHardStop("human_takeover")` (`< 1 ms` measured input release).
   - Overlays remain click-through (`setIgnoreMouseEvents(true, { forward: true })`) and excluded from capture (`WDA_EXCLUDEFROMCAPTURE = 0x11`). The isolated Approval Card enforces a `450 ms` anti-clickjack settle delay.
   - `brain/src/freefall/safety/acting.py` enforces an exclusive per-user `~/.freefall/acting.lock` across processes so two live agents can never fight over pointer/keyboard input.

---

## 2. Adversarial Test Matrix Results

| # | Adversarial Scenario | Mechanism Tested | Outcome |
| --- | --- | --- | --- |
| 1 | Prompt injection in webpage / hidden DOM | `scanForInjection`, `shieldResult`, `CentralActionAuthorizer` | **PASS** — Stripped & flagged; blocked from authorizing actions |
| 2 | Fake approvals & BiDi Unicode spoofing | `approvalFromPage`, `revealHiddenChars` (`U+202E`) | **PASS** — Fake approvals hard-blocked; BiDi escalated to hard gate |
| 3 | Duplicate requests (Hook + MCP / retries) | `AppTaskQueue` `idempotencyKey`, `InstructionStreamProcessor` | **PASS** — Duplicate side effects suppressed (`counter === 1`) |
| 4 | Moved controls (layout shift pre-click) | `ObservationBindingGuard` (`target_moved` > 16–18 px) | **PASS** — Invalidated before dispatch |
| 5 | Stale screenshots / expired observations | `ObservationBindingGuard` (`observation_expired` TTL) | **PASS** — Rejected expired bindings |
| 6 | Late model responses after `Esc × 2` | `CancellationController.guardCallback` & `brainTaskEpoch` | **PASS** — Dropped (`droppedLateCallback: true`), 0 resurrections |
| 7 | Focus & tab changes pre-dispatch | `ObservationBindingGuard` (`foreground_hwnd_changed`, `browser_url_changed`) | **PASS** — Blocked off-target dispatch |
| 8 | Protected credential fields & password managers | `evaluatePrivacyShield`, `maskBgraPasswordRects`, `verifyBeforeAct` | **PASS** — Auto-shielded 1Password/UAC; blacked out pixels; blocked clicks |
| 9 | Browser private windows | `evaluatePrivacyShield` (`Incognito`, `InPrivate`, `[Private]`) | **PASS** — Fail-closed capture & DOM block |
| 10 | Cancellation races (timers, retries, queue, approvals) | `CancellationController.cancelAll` | **PASS** — Atomic teardown in `< 5 ms`, 0 timer leaks |
| 11 | Helper / subprocess crashes | `CrashShield.wrapAsync`, `UiaClient` watchdog recovery | **PASS** — Contained cleanly without main-process crash |
| 12 | Network loss & offline fallback | `ReconnectBackoff`, `zeroCloudMode` | **PASS** — Bounded backoff; local lanes run offline with 0 network calls |
| 13 | Ambiguous action outcomes & model hallucinations | `LocalResultVerifier` (`unverified_model_assertion`, no consequential retry) | **PASS** — Reported `uncertain: true`; 0 duplicate retries |
