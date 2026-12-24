# Skyfall execution safety final report

Date: 24 December 2026
Branch: `fix/v3.2.0-release-check`
Starting commit: `6ed02b1637be93823c4d490b80ce71b938b17d7a`
Tested production commit: `7fa0c723b1e4391136cd51ab502190f4af140f5b`
Public `main` and the published `v3.2.0` release were not modified. Nothing was pushed.

## 1-4. Commits and working tree

- `e764dd1` destination authorization at the final write boundary
- `f17da90` URL selector verification
- `b286836` encoding and provider telemetry
- `7fa0c72` ESLint no-undef and execution-boundary tests

The documentation commit that records this report is separate from the tested production commit. The final response reports that documentation SHA. Working tree was clean at the start of this pass.

## 5. Root causes

1. **Wrong-field typing.** The dispatcher revalidated app, HWND, and tab, then called `TextComposer` without the originally authorized element. The composer could adopt a later focused field.
2. **Stale snapshot authorization.** Keyboard and mouse handlers fell back to `lastUiaSnapshot` when a fresh snapshot failed.
3. **Scroll skipped the binding check.** `scroll down` called `win32.scroll` with no destination revalidation.
4. **Nested browser identity discarded.** `revalidateInputDestination` verified the extension tab, then returned only top-level UIA fields, so equivalent `activeTab` observations failed `missing_destination_evidence`.
5. **URL selectors.** YouTube comparison read only the first `list` value and ignored `index`.
6. **Encoding.** `request.write("hello", "utf16le")` was measured as UTF-8, 5 bytes instead of 10.
7. **Static analysis.** `scripts/check-undefined-vars.js` searched for one identifier name.

Provider-boundary counters were initialized and reported as instrumented without a positive increment path in the extracted benchmark slice. Ordinary HTTPS correctly stayed at zero, but zero was not independently proven by a provider invocation. A later pass invoked the real Python provider adapter against a local mock; see `docs/ascension-target-integrity-final-report.md`.

## 6. Architectural corrections

- One fresh-evidence authorization path: `readFreshDestinationEvidence`, `authorizeBoundDestination`, `reconcileDestinationEvidence`, and `authorizeDestinationEffect`.
- Cached `lastUiaSnapshot` is no longer used to authorize writes.
- Typing, compose, chords, mouse, scroll, key-hold, and named UIA clicks revalidate immediately before the platform effect.
- Key release remains available for safety cleanup.
- The composer preserves the original field identity and revalidates before every chunk, including the first.
- Native `setFocusedValue` still compares the native runtime element id.
- Browser nested and top-level tab representations are reconciled.
- Explicit resource selectors, including duplicate keys, are compared after YouTube canonicalization.
- Payload measurement respects the supplied encoding.
- `recordProviderInvocation` is the only increment path for provider-boundary counters. Ordinary HTTP does not increment them.
- ESLint `no-undef` now covers desktop source, scripts, and the browser extension.

## 7. Production paths covered

Typing, compose/replace, keyboard shortcuts, key hold, mouse click, scroll, named UIA click, and destination-bound browser typing through `handleBridgeDo`. Isolated adapters replaced only Win32, UIA, extension, and executor effects.

## 8. Independent probes

Before outputs: `C:\Users\emili\.t3\scratch\2026-12-23-read-and-execute-the-complete-d22abf0a\safety-before`
After outputs: `C:\Users\emili\.t3\scratch\2026-12-23-read-and-execute-the-complete-d22abf0a\safety-after`

| Probe | Before | After |
| --- | --- | --- |
| `composer.cjs` fieldChange `type hello` | Typed `hello` into `edit2` and returned success | `ok=false`, `focused_element_changed`, zero effects |
| `bridge.cjs` / `composer.cjs` stale enter/click/scroll | Effects against HWND 99 | Zero effects, `destination_window_mismatch` |
| `bridge.cjs` drift `scroll down` | Scrolled HWND 99 | Zero effects |
| `bridge.cjs` browserNested `type hello` | `missing_destination_evidence` | Success, one type effect on HWND 11 |
| `selectors.cjs` | Duplicate list and changed index verified true | Both false; matching playlist still true |
| `encoding.cjs` | 5 bytes | 10 bytes |
| `packaged.cjs` | Same defects as source | Matched corrected source observations byte for byte |
| `url-controls.cjs` / `urls.cjs` / `transport.cjs` / `meter.cjs` | Previous URL and Blob controls | Still hold |
| `audit.cjs` | 23/25 with two obsolete checks | Same two obsolete checks remain |
| `dispatch.cjs` | Extracted harness missing helpers | Preserved; equivalent production harness used |

## 9. New tests

`desktop/test/execution-safety-final.test.js` covers stable typing, field change, stale snapshot, scroll drift, nested browser identity, URL selectors, UTF-16LE measurement, and provider positive controls.

## 10. Static analysis

`node scripts/check-undefined-vars.js --prove` detects arbitrary undeclared names in isolated fixtures and reports no `no-undef` errors in desktop source, scripts, or the extension. One unused eslint-disable warning remains in `injection-shield.js`.

## 11-12. Suites

- Desktop serial: `256/256` pass
- Brain: `pytest tests` exit 0 on two runs. The previous counted run was `4344 passed, 184 skipped`.
- `agy plugin validate ./plugin --strict`: passed

## 13-14. Benchmarks and accounting

Measured `2026-12-24T08:59:41.078Z`:
- Routing 58/60
- Independently verified 33/60, 33/33 attempted
- Skipped 25, unsupported 2, failed 0
- Model requests 0, decision requests 0
- Routing p95 0.053 ms
- Hook 12/12, p50 113.171 ms

The 25 skipped commands are not claimed to work.

## 15-16. Packaged evidence

- Packaged JS files listed in the review matched source, including `main.js`, `destination-binding.js`, `text-composer.js`, `verified-actions.js`, and `router.js`.
- `session.py` and `panel.html` matched source.
- `packaged.cjs` against the newly extracted `app.asar` matched `composer.cjs`.
- Unpacked smoke PASS, `requestId=smoke_my1c81r0_rlsnligw`, `correlatedTaskId=3384122339600001`, owner proof verified. The metrics timeline still contained historical entries, so the smoke profile is not claimed fully isolated.
- Installer `desktop/dist/Skyfall-Setup-3.2.0-x64.exe`: 164,454,861 bytes, SHA-256 `3e28eed4ffbf99e9d6ef3bdf4e93b7d8c037967d19f5890bf2e65494a3e0b0a5`
- SHA-512 matches `latest.yml`: `IJiif64s7xR5M+QAMpvpSnDg44g2N6Xe6GtC408vqxwvwwrDRQqUdORcUOL+RPo4WYpzZfxQ4T+CJG8nODhMIw==`
- Blockmap SHA-256 `d12e3451c7316194e1cb6f577fe6a659e51e2c9b491d99d2f6b5e5bf24105179`
- Unpacked `Skyfall.exe` SHA-256 `6c612ff8e42cd821e4b19da1abe70ad010b46c7708ea9f9d45ad2f16b9b4fdcd`
- Installer unsigned.

## 17. Remaining limitations

- Independent probes used simulated Win32/UIA/extension adapters. They establish dispatch to the correct adapter target, not delivery on the owner's desktop.
- Pointer-recipient checks run only when `win32.windowFromPoint` exists.
- Windows global input is not atomic with destination validation.
- Gmail `/mail/u/0/` remains unverified without independent account evidence.
- Clean NSIS install/upgrade/uninstall, Windows 10, Authenticode, Office, physical takeover timing, paid billing, and Antigravity mid-speech partials remain external.
- Packaged OS-level typing against a disposable window was not executed on this live desktop.

## 18. Reproduction

```
cd C:\Users\emili\.gemini\antigravity\scratch\skyfall
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\integrity-review\bridge.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\integrity-review\composer.cjs
set NODE_PATH=C:\Users\emili\.gemini\antigravity\scratch\skyfall\desktop\node_modules
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\integrity-review\packaged.cjs C:\Users\emili\.gemini\antigravity\scratch\skyfall\desktop\dist\win-unpacked\resources\app.asar
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\integrity-review\selectors.cjs
node C:\Users\emili\.t3\scratch\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\integrity-review\encoding.cjs
node scripts\check-undefined-vars.js --prove
cd desktop
node --test --test-concurrency=1 "test/*.test.js"
```

## 19. Upgrade verdicts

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

Upgrade 14/24 evidence is the composer, bridge, packaged, and selector probes plus the production-chain tests. Packaged OS-level delivery on the owner's desktop was not tested.