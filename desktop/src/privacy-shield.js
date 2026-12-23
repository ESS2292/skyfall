"use strict";

/**
 * Privacy Shield: Auto-detects password managers, Windows UAC/Credential prompts,
 * and sensitive banking/auth windows to hold screen capture fail-closed before
 * any frame ever leaves the PC.
 */

const SENSITIVE_PROCESSES = new Set([
  "1password",
  "bitwarden",
  "keepass",
  "keepassxc",
  "lastpass",
  "dashlane",
  "nordpass",
  "protonpass",
  "credentialuibroker",
  "consent",
  "lockapp",
  "logonui",
  "secinit",
]);

const SENSITIVE_TITLE_PATTERNS = [
  /\b1password\b/i,
  /\bbitwarden\b/i,
  /\bkeepass\b/i,
  /\bpassword manager\b/i,
  /\bwindows security\b/i,
  /\buser account control\b/i,
  /\benter your (?:password|passcode|pin|2fa|two-factor)\b/i,
  /\bseed phrase\b/i,
  /\brecovery (?:phrase|key|codes)\b/i,
];

// Some browsers only mark a private window with "(Private)" or "[Private]" at the end of the title.
const PRIVATE_BROWSER_RX = /\b(?:incognito|inprivate|private\s+(?:browsing|window|session)|tor\s+browser)\b|[(\[]\s*private\s*[)\]]\s*$/i;

function evaluatePrivacyShield({ appName = "", windowTitle = "", shieldEnabled = true, incognitoShield = true, customBlockedApps = [] } = {}) {
  const proc = String(appName || "").trim().toLowerCase().replace(/\.exe$/i, "");
  const title = String(windowTitle || "").normalize("NFKC").trim();

  if (incognitoShield && PRIVATE_BROWSER_RX.test(title)) {
    return { shielded: true, reason: "Private browser window (Incognito Shield)" };
  }
  if (!shieldEnabled) return { shielded: false, reason: null };
  if (proc && SENSITIVE_PROCESSES.has(proc)) {
    return { shielded: true, reason: `Sensitive app active (${appName}) — screen sharing paused` };
  }
  for (const extra of customBlockedApps || []) {
    const clean = String(extra || "").trim().toLowerCase().replace(/\.exe$/i, "");
    if (clean && proc === clean) {
      return { shielded: true, reason: `Blocked app active (${appName}) — screen sharing paused` };
    }
  }
  for (const rx of SENSITIVE_TITLE_PATTERNS) {
    if (rx.test(title)) {
      return { shielded: true, reason: `Sensitive window detected — screen sharing paused` };
    }
  }
  return { shielded: false, reason: null };
}

/**
 * Fail-closed blackout of Windows password fields (and optional single-app private crop)
 * directly on an Electron NativeImage BGRA bitmap buffer prior to JPEG encoding.
 */
function maskBgraPasswordRects(bgraBuf, width, height, { passwordRects = [], display = null, privateFrame = null } = {}) {
  if (!Buffer.isBuffer(bgraBuf) || width <= 0 || height <= 0 || bgraBuf.length < width * height * 4) {
    return { maskedCount: 0 };
  }
  const scrW = Math.max(1, Number(display && display.screenWidth) || width);
  const scrH = Math.max(1, Number(display && display.screenHeight) || height);
  const origX = Number(display && display.originX) || 0;
  const origY = Number(display && display.originY) || 0;

  if (privateFrame && typeof privateFrame.w === "number" && typeof privateFrame.h === "number") {
    const px0 = Math.max(0, Math.floor(((privateFrame.x - origX) / scrW) * width));
    const py0 = Math.max(0, Math.floor(((privateFrame.y - origY) / scrH) * height));
    const px1 = Math.min(width, Math.ceil(((privateFrame.x + privateFrame.w - origX) / scrW) * width));
    const py1 = Math.min(height, Math.ceil(((privateFrame.y + privateFrame.h - origY) / scrH) * height));
    for (let y = 0; y < height; y++) {
      const rowOff = y * width * 4;
      const yOutside = y < py0 || y >= py1;
      for (let x = 0; x < width; x++) {
        if (yOutside || x < px0 || x >= px1) {
          const i = rowOff + x * 4;
          bgraBuf[i] = 0;
          bgraBuf[i + 1] = 0;
          bgraBuf[i + 2] = 0;
          bgraBuf[i + 3] = 255;
        }
      }
    }
  }

  let maskedCount = 0;
  for (const r of passwordRects || []) {
    if (!r || typeof r.w !== "number" || typeof r.h !== "number" || r.w <= 0 || r.h <= 0) continue;
    const x0 = Math.max(0, Math.floor(((r.x - origX) / scrW) * width) - 2);
    const y0 = Math.max(0, Math.floor(((r.y - origY) / scrH) * height) - 2);
    const x1 = Math.min(width, Math.ceil(((r.x + r.w - origX) / scrW) * width) + 2);
    const y1 = Math.min(height, Math.ceil(((r.y + r.h - origY) / scrH) * height) + 2);
    if (x1 <= x0 || y1 <= y0) continue;
    maskedCount++;
    for (let y = y0; y < y1; y++) {
      const rowOff = y * width * 4;
      for (let x = x0; x < x1; x++) {
        const i = rowOff + x * 4;
        bgraBuf[i] = 0;
        bgraBuf[i + 1] = 0;
        bgraBuf[i + 2] = 0;
        bgraBuf[i + 3] = 255;
      }
    }
  }

  return { maskedCount };
}

module.exports = {
  PRIVATE_BROWSER_RX,
  SENSITIVE_PROCESSES,
  SENSITIVE_TITLE_PATTERNS,
  evaluatePrivacyShield,
  maskBgraPasswordRects,
};
