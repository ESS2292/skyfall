# Privacy Policy — Skyfall for Antigravity & Browser Companion

**Effective Date:** December 2026  
**Project:** [Skyfall for Antigravity](https://github.com/ESS2292/skyfall) (MIT License)

## Summary

Skyfall is a **100% local-first** Windows desktop engine and Chrome/Edge/Brave Browser Companion. We do **not** operate cloud telemetry servers, collect analytics, sell data, or transmit your browsing activity, keystrokes, clipboard contents, or screen captures to any third-party service controlled by the Skyfall maintainers.

## What Data the Browser Companion Accesses

The Skyfall Browser Companion (`extension/`) only activates when you explicitly invoke a desktop or browser action through your local Antigravity client:

- **Tab metadata (`tabs`, `tabGroups`):** Tab titles, URLs, indices, muted state, and group IDs are read solely over authenticated loopback (`ws://127.0.0.1`) to execute local tab actions (list, switch, close, deduplicate, group, mute, and workspace snapshots).
- **On-demand DOM access (`activeTab`, `scripting`):** Interactive element labels and visible text are read on demand when you ask Antigravity to inspect, read, click, or fill a page. Sensitive fields (`<input type="password">`, OTP, credit-card, SSN, and payment autocomplete fields) are **strictly excluded** from indexing, reading, and automated typing.
- **Native Messaging (`nativeMessaging`):** Used strictly to read the local loopback port and random 256-bit Bearer token from `%USERPROFILE%\.freefall\skyfall-ext-bridge.json` on your own machine for zero-config pairing.
- **Local storage (`storage`):** Stores only your local loopback pairing port and token on your device.

## What Data Skyfall Desktop Accesses

- **Zero audio / microphone capture:** Skyfall Desktop permanently disables local TTS and denies audio/microphone capture permissions so voice input stays exclusively inside Antigravity.
- **Fail-closed Privacy Shield:** Automatically pauses capture when password managers (1Password, Bitwarden, KeePass) or Windows UAC prompts are focused, and blacks out password-field bounding rectangles locally before any JPEG encoding.
- **Redacted local audit log:** `~/.freefall/audit.jsonl` (mode `0o600`, capped at 500 entries) stores strictly redacted local action summaries (typed text, API keys, pairing tokens, and Bearer tokens are stripped before writing).
- **Third-party AI models:** When you escalate a visual task to Lane 4 (On-Demand Vision), password-masked frames are sent **only** to the AI subscription or model provider you explicitly configured (e.g., Google Antigravity / Gemini, OpenAI, Anthropic, or local Ollama), governed by that provider's privacy policy.

- **Update checks:** The installed app asks GitHub for the latest Skyfall version when it starts and once a day, and downloads new versions from GitHub. GitHub sees your IP address, as it does for any download. Skyfall sends no account, device or usage information. Say *"turn off skyfall updates"* to stop automatic downloads and daily checks.

## Data Retention & Deletion

All runtime state lives strictly on your local disk under `%USERPROFILE%\.freefall\` and Electron's local `userData` folder. Deleting those folders and uninstalling the extension removes all local state immediately.

## Contact

For privacy questions or issues, open an issue at https://github.com/ESS2292/skyfall/issues.
