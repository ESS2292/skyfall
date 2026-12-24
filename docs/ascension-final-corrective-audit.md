# Skyfall final corrective audit

Date: 24 December 2026
Branch: `fix/v3.2.0-release-check`
Starting commit: `0e088cae801cd3cb3676ec302b5eda5ebb3e82b9`
Public `main` / `v3.2.0` were not modified. Nothing was pushed.

## 1-3. Branch, commit, working tree

Final HEAD is recorded after the local commits below. Working tree was clean at the start of this pass.

A later independent check of `1a0a7b81c94d2b8133a43b5c401deb80ebeb77a6` found a dispatcher `ReferenceError` and remaining identity, URL, and telemetry defects. Those corrections are recorded in `docs/ascension-production-integrity-report.md`.

## 4. Root causes

1. **Destination drift (Upgrades 14/24).** After a verified Calculator open, the planner re-read foreground state, observed Notepad, and still called the dispatch callback with `type hello`. Verification happened after dispatch.
2. **Canonical URL shortcuts (Upgrade 24).** Gmail landing and YouTube shortlink rules returned success before query, fragment, account, and video-route checks.
3. **Smoke identity (Upgrade 29).** Expected task ID was inferred from the first `task.updated` event, so an unrelated or bare `done` event could PASS.
4. **Benchmark/telemetry (Upgrade 30).** Overlay and settings commands mutated fixture state directly. Ordinary `fetch` calls were counted as model requests; URL objects and Request bodies were mishandled.

## 5. Production files changed

- `desktop/src/destination-binding.js` (new)
- `desktop/src/local-ui-commands.js` (new)
- `desktop/src/agent-runtime.js`
- `desktop/src/main.js`
- `desktop/src/verified-actions.js`
- `brain/src/freefall/server/session.py`
- `scripts/run-ascension-benchmarks.js`
- `.github/workflows/release.yml`

## 6. Before and after

| Probe | Before | After |
| --- | --- | --- |
| `drift.cjs` | `type hello` dispatched while Notepad HWND 9 was foreground | No `type hello` callback; plan stopped with destination mismatch |
| `urls.cjs` | Three canonical false positives `verified=true` | All three `verified=false`; exact URL still `true` |
| `smoke-id.cjs` | Unrelated/bare `done` returned PASS / exit 0 | All four uncorrelated cases FAIL / exit 1 |
| `meter.cjs` | Image fetch counted as model; Request 5 bytes recorded 0 | 0 model calls; Request body measured as 5 bytes |

Raw outputs: `C:\Users\emili\.t3\scratch\2026-12-23-read-and-execute-the-complete-d22abf0a\before` and `\after`.

## 7. Permanent regression tests

- `desktop/test/followup-audit-regressions.test.js`
- Updated `desktop/test/candidate-9631f33-corrective-regressions.test.js` healthy smoke fixture to echo request correlation from the submitted request, not from the completion event.

## 8. Independent probes

Previous probes: `extra.cjs` 10/10; `handlers.cjs` and `effects.cjs` still reject wrong targets; `integration.cjs` / `dependent.cjs` still refuse unrelated tabs; `audit.cjs` 23/25 with the two obsolete implementation checks unchanged.

Follow-up probes: `drift.cjs`, `urls.cjs`, `smoke-id.cjs`, `meter.cjs` now match the acceptance criteria above.

## 9. Suites

- Desktop serial: `243/243` pass
- Brain: full `pytest tests` exit 0 after the request-id map. The previous counted run was `4344 passed, 184 skipped`.
- `agy plugin validate ./plugin --strict`: passed

## 10. Failed, skipped, unavailable

- `audit.cjs` historical checks for unbounded history and a literal abort list remain obsolete and were not used to change production code.
- Copy/paste corpus commands skipped to preserve the user clipboard.
- 25/60 corpus commands skipped to preserve live apps/browser/audio.
- 2/60 L4 commands unsupported in Zero-Cloud.
- Clean NSIS install/upgrade/uninstall, Windows 10, Authenticode, Office, human takeover, paid billing, and host speech partials remain external.

## 11. Benchmarks

Measured `2026-12-24T06:01:43.609Z`:
- Routing 58/60 (96.67%)
- Independently verified 33/33 attempted, 33/60 unpadded
- Skipped 25, unsupported 2, failed 0
- Hook 12/12, p50 129.327 ms
- Model requests 0, decision requests 0, measured cloud bytes 0
- Overlay/settings commands now call `local-ui-commands.js`

These figures are not claimed identical to earlier reports.

## 12. Packaged hashes

- Installer `Skyfall-Setup-3.2.0-x64.exe`: 164,456,006 bytes, SHA-256 `c4a7b966c738f9dc699e4c8a1beb0591a18e06f6efdb8c837b79e2dc908df3e9`
- SHA-512 matches `latest.yml`: `augoFKK22a8wzTjDqmgnVTnQwVj0QtGwy8DELMoHSc621J2PXwH/trPY0nff1BbjNAzck7fbFEbidNQOih5vvg==`
- Blockmap SHA-256 `0d4a05dcb3974e0277ee1c9b5b23bc344525e9e1e81a9d1f59ffe701d1edd40f`
- Unpacked `Skyfall.exe` SHA-256 `0111cb861b56c3a68b6495eac2c57cb8d42c0976abe6e9cddd498f9cfeb92837`
- Unpacked smoke PASS with matching `requestId` and `correlatedTaskId`. This is unpacked smoke, not a clean install/upgrade/uninstall.

## 13. Remaining external dependencies

Windows 10 host, commercial signing, disposable-VM NSIS lifecycle, Microsoft Office, physical human takeover timing, paid billing reconciliation, Antigravity mid-utterance partials.

## 14. Upgrade verdicts

| ID | Verdict |
| --- | --- |
| 01-05 | FIXED AND VERIFIED |
| 06 | BLOCKED BY EXTERNAL DEPENDENCY |
| 07-18 | FIXED AND VERIFIED |
| 19 | PARTIALLY VERIFIED |
| 20-24 | FIXED AND VERIFIED |
| 25 | PARTIALLY VERIFIED |
| 26-27 | FIXED AND VERIFIED |
| 28 | PARTIALLY VERIFIED |
| 29 | PARTIALLY VERIFIED |
| 30 | FIXED AND VERIFIED |

## 15. Reproduction commands

```
cd C:\Users\emili\.gemini\antigravity\scratch\skyfall
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\followup-audit\drift.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\followup-audit\urls.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\followup-audit\smoke-id.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\followup-audit\meter.cjs
cd desktop
node --test --test-concurrency=1 "test/*.test.js"
cd ..\brain
.\.venv\Scripts\python.exe -m pytest tests -rfEs
```