# Chrome Web Store Publishing Kit — Skyfall Browser Companion

Everything required to publish `skyfall-extension-v3.0.0.zip` to the Chrome Web Store Developer Dashboard (zero Developer Mode needed for end users).

## 1. Upload Package
- **Release Archive:** Download `skyfall-extension-v3.0.0.zip` from [GitHub Releases](https://github.com/ESS2292/skyfall/releases/latest)
- **Icons included:** `16x16`, `32x32`, `48x48`, `128x128` PNGs under `icons/`
- **Promo Screenshot (1280×800):** [`docs/assets/cws-promo-1280x800.png`](./assets/cws-promo-1280x800.png)

## 2. Store Listing Metadata
- **Title:** Skyfall for Antigravity — Browser Companion
- **Summary (≤132 chars):** Zero-token, <20 ms full-DOM & background-tab automation bridge for Skyfall Desktop & Google Antigravity.
- **Category:** Productivity / Developer Tools
- **Homepage URL:** `https://github.com/ESS2292/skyfall`
- **Support URL:** `https://github.com/ESS2292/skyfall/issues`
- **Privacy Policy URL:** `https://github.com/ESS2292/skyfall/blob/main/PRIVACY.md`

## 3. Single-Purpose & Permission Justifications (Copy-Paste for CWS Review)

- **Single Purpose:** Connects the user's everyday Chrome/Edge/Brave browser strictly over authenticated local loopback (`127.0.0.1`) to Skyfall Desktop so Google Antigravity can manage tabs and interact with web pages without cloud video streaming.
- **`tabs`:** Required to list open tabs, switch tabs, close duplicate/matching tabs, mute tabs, and snapshot tab URLs into 3-monitor workspaces on user command.
- **`tabGroups`:** Required to group tabs by topic or restore saved Chrome tab groups when applying a workspace.
- **`activeTab` & `scripting`:** Required to inject Skyfall's lightweight DOM helper (`content.js`) strictly on demand when a user requests a page read, inspect, click, or non-sensitive form fill. Password, OTP, and payment fields are strictly excluded.
- **`nativeMessaging`:** Required to read the local loopback pairing port and random 256-bit Bearer token from `%USERPROFILE%\.freefall\skyfall-ext-bridge.json` via Skyfall's local zero-dependency host (`com.skyfall.bridge`) for zero-config pairing.
- **`storage`:** Stores only the user's local loopback pairing port and token on device.
- **`alarms`:** Keeps the local loopback WebSocket connection healthy when the MV3 service worker wakes up.
- **Remote Code:** None. All scripts are bundled statically inside the extension package.
- **Data Collection:** Zero user data is collected, sold, or sent to any Skyfall-operated server (see [`PRIVACY.md`](../PRIVACY.md)).

## 4. After CWS Approval
Copy your assigned 32-character Chrome Web Store extension ID and either:
- Set `SKYFALL_STORE_EXTENSION_ID=<id>` (or add it to the default list in `desktop/src/native-messaging.js`) so `com.skyfall.bridge` automatically trusts the official Store extension ID for every user on Windows.
