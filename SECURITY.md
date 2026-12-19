# Security Policy — Skyfall for Antigravity

## Security Architecture & Invariants

Skyfall interacts with your Windows desktop and browser, so every layer is engineered fail-closed:

1. **Loopback-Only Authenticated Bridges:**
   - Desktop Bridge (`desktop/src/desktop-bridge.js`) and Browser Extension Relay (`desktop/src/extension-bridge.js`) bind strictly to `127.0.0.1` with fresh 256-bit random Bearer tokens checked via constant-time comparison (`crypto.timingSafeEqual`).
   - Endpoint metadata files under `~/.freefall/` are written atomically with `0o600` permissions.
2. **Fail-Closed Privacy Shield:**
   - Capture pauses automatically on password managers (1Password, Bitwarden, KeePass) and Windows UAC prompts.
   - Password bounding boxes are blacked out directly on raw BGRA pixels before JPEG compression.
   - Manual Privacy Shield pause (`skyfall_shield(paused=True)`) refuses both screen capture and mutating actions until resumed.
3. **State-Bound Action Guard & Scopes:**
   - `<1 ms` `state_id` verification protects L1 UIA and L2 Browser DOM clicks from acting on shifted windows or popups.
   - Optional **Read-Only Scope** (`scope_read_only`) enforces HTTP `403` across all mutating endpoints while permitting inspection, OCR, and hard stop.
   - Per-task **Vision Budget Guard** caps L4 Vision steps, frames, and tokens to prevent runaway loops.
4. **Explicit Human Approval & Zero-Knowledge Secret Relay:**
   - Confirmed PowerShell (`L3`), risky clicks, and Zero-Knowledge Secret Relay always require approval inside an isolated anti-clickjacking Approval Card (`WDA_EXCLUDEFROMCAPTURE`).
   - Secret Relay suspends clipboard history, never passes secret values through an LLM, and wipes the clipboard immediately after pasting.
5. **Hard Stop (`Esc×2`):**
   - Pressing `Esc` twice within 1 second immediately aborts active execution, clears overlays, and releases held keys or mouse drags.

## Reporting a Vulnerability

Please report security issues privately via GitHub Security Advisories at:
https://github.com/ESS2292/skyfall/security/advisories/new

Please do **not** open public issues containing active exploit details. We aim to acknowledge reports within 48 hours.
