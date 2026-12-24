# Skyfall scroll-target race report

Date: 24 December 2026
Branch: `fix/v3.2.0-release-check`
Starting commit: `01006b9e8051faed4136cfe49861f70e44740278`
Tested production commit: `dd360da9deee46f609079709068f302469985519`
Nothing was pushed, published, or installed over the existing application.

## Defect

`confirmPointerUnchanged` checked the cursor, then awaited a second authorization at the saved coordinates. During that await the lateWheel fixture moved the cursor from HWND 11 to HWND 99. Authorization still hit-tested the old point, and `win32.scroll` emitted an unscoped wheel event. The adapter recorded one scroll on HWND 99.

## Correction

After the final await, and again immediately before wheel or click injection, Skyfall now synchronously rechecks the live cursor, recipient, cancellation, and Privacy Shield. If the cursor moved, the recipient changed, or required evidence is missing, it stops without emitting input.

`win32.scroll` remains a global Windows wheel event. There is no reliable scoped scroll operation in the production driver. The remaining interval between the last synchronous check and `SendInput` cannot be made atomic.

## Observed effects

Independent probe `late-wheel.cjs`. Source and extracted installer JavaScript matched.

| Scenario | Result | Wheel effects |
| --- | --- | --- |
| stable `scroll down` | success | 1 on HWND 11 |
| lateWheel `scroll down` | `pointer_moved` | 0 |

Focused dispatcher tests also recorded zero wheel effects for recipient replacement under a stationary cursor and unavailable recipient evidence.

The previous release-blocker probes still passed: `cursorMoved` left click produced 0 effects, `findChanged` named activation produced 0 effects on HWND 99, and `browserLate` produced 0 effects on `/b`.

These are isolated adapter effects. Real Windows wheel delivery was not tested.

## Artifacts

- Installer: `C:\Users\emili\.gemini\antigravity\scratch\skyfall\desktop\dist\Skyfall-Setup-3.2.0-x64.exe`
- SHA-256: `7b8650565debdff09bb386560a759ff72d632b4acac70d6b0197ff78d0f3beeef`