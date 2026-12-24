# Skyfall production integrity and regression correction

Date: 24 December 2026
Branch: `fix/v3.2.0-release-check`
Starting commit: `1a0a7b81c94d2b8133a43b5c401deb80ebeb77a6`
Public `main` and the published `v3.2.0` release were not modified. Nothing was pushed.

## 1-3. Commits and working tree

Corrective commits:

- `af25182` Phase 1 dispatcher destination propagation
- `9552a01` Phase 2 destination identity normalization
- `989c410` Phase 3 URL canonicalization
- `7cee916` Phase 4 telemetry measurement
- `b39a177` Phase 5 regression tests

Final documentation HEAD: `c7e02105fbaa52cf191f12c00d9d7263ad0514f6`. Working tree was clean at the start of this pass. The SHA-alignment commit that follows this sentence is the branch tip.

## 4. Root causes

1. **P0 dispatcher ReferenceError.** `handleBridgeDo` accepted `expectedDestination`, then called `dispatchUserCommand` with only `onBrainStart`. `dispatchUserCommandCore` never declared `expectedDestination`, yet read it on typing, mouse, and chord paths.
2. **P1 destination identity.** Capture read nested `activeTab.id` / `activeTab.url`, while comparison checked only top-level `tabId` / `documentId`. Comparisons also ran only when the current observation still supplied the previously bound field, so missing PID/tab/document/element evidence returned `destination_bound`.
3. **P1 URL controls.** The YouTube shortlink rule ran even for an exact `youtu.be` URL, ignored extra `/watch/other` path segments, and did not preserve playlist `list` identity. Gmail `/mail/u/0/` remained unverified when account equivalence could not be established.
4. **P2 telemetry.** Benchmark instrumentation treated every non-loopback HTTP(S) request as a model call and measured `Blob` bodies by stringifying the object (`[object Blob]` = 13 bytes).

## 5. Production files changed

- `desktop/src/main.js`
- `desktop/src/router.js`
- `desktop/src/destination-binding.js`
- `desktop/src/verified-actions.js`
- `scripts/run-ascension-benchmarks.js`
- `scripts/check-undefined-vars.js`
- `desktop/package.json`

## 6. Why previous tests missed the regression

The previous 243 desktop tests never executed `dispatchUserCommandCore` with a destination binding. Drift coverage stubbed `handleBridgeDo` before the undeclared variable was read. Several tests asserted source strings or rejection-only outcomes. Positive execution through the production dispatcher was missing, so typing, chords, and mouse commands could throw while the suite stayed green.

## 7. Independent probes, before and after

Raw after outputs: `C:\Users\emili\.t3\scratch\2026-12-23-read-and-execute-the-complete-d22abf0a\integrity-after`

| Probe | Before | After |
| --- | --- | --- |
| `dispatch.cjs` | `type_text` / `chord` / `mouse_local` threw `ReferenceError: expectedDestination is not defined`. Changed nested tab and missing identity returned `destination_bound`. | `expectedDestination` is declared. The original extracted VM now reaches deeper helpers and throws `revalidateInputDestination` / `getUiaSnapshotFast is not defined` because that harness does not provide them. Nested tab change now returns `destination_tab_mismatch`. Missing identity now returns `missing_destination_evidence`. Equivalent production harness: `desktop/test/production-dispatch-integrity.test.js`. |
| `url-controls.cjs` | Exact `youtu.be/abc123` `verified=false`. Changed playlist and `/watch/other?v=abc123` `verified=true`. Gmail `/mail/u/0/` `verified=false`. | Exact shortlink `true`. Legitimate `/watch?v=` `true`. Changed playlist `false`. `/watch/other` `false`. Gmail `/mail/u/0/` remains `false` because account identity is not independently established. |
| `transport.cjs` | Image HTTPS counted as 1 model call. Five-byte Blob measured 13 bytes. | 0 model calls. Blob measured 5 bytes. |
| `drift.cjs` | Dependent typing stopped after Calculator drifted to Notepad. | Same fail-closed stop. No `type hello` callback. |
| `urls.cjs` | Wrong docs/Gmail/YouTube/SPA resources rejected; exact docs URL accepted. | Same. |
| `meter.cjs` | 0 model calls; 5-byte Request measured. | Same. |
| `audit.cjs` | 23/25, with the two obsolete history-length and literal-list checks. | Same 23/25. Those two checks remain obsolete and were not used to change production code. |
| `handlers.cjs` / `effects.cjs` / `extra.cjs` / `integration.cjs` / `dependent.cjs` / `smoke-id.cjs` | Prior corrective behavior held. | Re-run; behavioral outcomes unchanged. Uncorrelated smoke cases still FAIL. |

## 8. New behavioral tests

- `desktop/test/production-dispatch-integrity.test.js` loads real `main.js` and calls `handleBridgeDo`. Standalone `type hello`, `press enter`, `left click`, `right click`, `double click`, and `scroll down` each produced exactly one adapter effect. A drifted destination produced zero typing writes.
- `desktop/test/destination-identity-integrity.test.js` rejects nested tab changes, missing identity, conflicting tab IDs, changed playlists, and invalid YouTube routes, while accepting a stable nested observation and an exact shortlink.
- `scripts/check-undefined-vars.js` fails if a production function reads `expectedDestination` without declaring it.

## 9-11. Static analysis and suites

- `node scripts/check-undefined-vars.js`: passed
- Desktop serial: `249/249` pass
- Brain: `4344 passed, 184 skipped` in 387.24s, exit 0
- `agy plugin validate ./plugin --strict`: passed

## 12-14. Benchmarks and telemetry

Measured `2026-12-24T06:57:59.832Z`:

- Routing accuracy: 58/60 (96.67%)
- Independently verified fixture/live effects: 33/60 unpadded, 33/33 attempted
- Skipped: 25
- Unsupported: 2
- Failed: 0
- Model requests: 0
- Decision requests: 0
- Measured tokens: 0 on the deterministic suite
- Estimated tokens: not claimed as measured
- Unavailable measurements: none reported for the deterministic suite
- Measured payload bytes: 0 cloud bytes on the deterministic suite
- Routing p95: 0.068 ms
- Hook: 12/12, p50 111.642 ms

The 25 skipped commands were not executed and are not claimed to work. Coverage did not increase in this pass because the remaining skips preserve the live browser, clipboard, audio, and everyday apps.

## 15. Packaged application evidence

- Unpacked `Skyfall.exe --smoke` with a requested temp `--user-data-dir` exited 0, `smoke=PASS`, `requestId=smoke_my17sw49_sboia33c`, `correlatedTaskId=2282896015400001`.
- The smoke metrics timeline still contained historical entries, so this run is not claimed as a fully isolated profile.
- Packaged `main.js`, `destination-binding.js`, `verified-actions.js`, `agent-runtime.js`, `safety-engine.js`, `executor.js`, `text-composer.js`, `local-ui-commands.js`, `metrics.js`, `session.py`, and `panel.html` matched the checkout byte for byte.
- Packaged `main.js` declares `expectedDestination` on `dispatchUserCommandCore` and `handleBridgeDo`.
- Source production-dispatcher tests executed typing, chords, and mouse commands with isolated adapters. Packaged OS-level typing into a disposable window was not run against this live desktop, to avoid operating the owner's everyday applications.

## 16. Artifact hashes

- Installer `desktop/dist/Skyfall-Setup-3.2.0-x64.exe`: 164,455,484 bytes, SHA-256 `f625747c906d22aa20b251148191b95c0bde5fd0ed73444a7aa01bd52a92a965`
- SHA-512 matches `latest.yml`: `EvhA88Kxm2R+hkfm5viFHYMZPy0COx3ytCXTPZ1u8O6JPskBYqn8lXzDF/qYyZwan9X3z5fNSo0IGXciMfPzFA==`
- Blockmap SHA-256 `0e54647f75b8097e558ba8417e407edba95809b913b17afd703735dc3af7d853`
- Unpacked `Skyfall.exe` SHA-256 `4e50e2b26a788a295a28f3c670d4f35a8ec9c5e5c331fdf65a14b6f40b80baed`
- Installer is unsigned.

## 17. Remaining limitations

- Original `dispatch.cjs` now fails later because its extracted VM omits production helpers. The equivalent harness is the production-dispatch integrity test.
- Gmail `#inbox/abc` versus `/mail/u/0/#inbox/abc` remains unverified without independent account evidence.
- Packaged OS-level open/focus/type/shortcut/mouse/cancel/wrong-target sequence was not executed on this live desktop.
- Clean NSIS install/upgrade/uninstall was not run, to avoid overwriting the current installation.
- Antigravity mid-speech partial transcripts, Microsoft Office, physical human takeover timing, paid provider billing, Windows 10, and Authenticode signing remain external.

## 18. Reproduction commands

```
cd C:\Users\emili\.gemini\antigravity\scratch\skyfall
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\final-check\dispatch.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\final-check\url-controls.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\final-check\transport.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\followup-audit\drift.cjs
node scripts\check-undefined-vars.js
cd desktop
node --test --test-concurrency=1 "test/*.test.js"
cd ..\brain
.\.venv\Scripts\python.exe -m pytest tests -rfEs
```

## 19. Upgrade verdicts

| ID | Verdict |
| --- | --- |
| 01-05 | FIXED AND VERIFIED |
| 06 | BLOCKED BY EXTERNAL DEPENDENCY |
| 07-13 | FIXED AND VERIFIED |
| 14 | FIXED AND VERIFIED |
| 15-18 | FIXED AND VERIFIED |
| 19 | PARTIALLY VERIFIED |
| 20-24 | FIXED AND VERIFIED |
| 25 | PARTIALLY VERIFIED |
| 26-27 | FIXED AND VERIFIED |
| 28 | PARTIALLY VERIFIED |
| 29 | PARTIALLY VERIFIED |
| 30 | FIXED AND VERIFIED |

Upgrade 14 evidence is the production dispatcher tests, destination identity tests, and `drift.cjs`. Upgrade 24 evidence is `urls.cjs` and `url-controls.cjs`. Upgrade 30 evidence is `meter.cjs`, `transport.cjs`, and the rerun benchmark corpus. Packaged OS-level typing remains untested on this host.

A later integrity review of `6ed02b1637be93823c4d490b80ce71b938b17d7a` found wrong-field typing, stale-snapshot authorization, unbound scrolling, nested browser rejection, URL selector gaps, and UTF-16LE measurement errors. Those corrections are recorded in `docs/ascension-execution-safety-final-report.md`.
