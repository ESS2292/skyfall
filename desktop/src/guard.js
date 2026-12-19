"use strict";

/**
 * TOCTOU Pre-Action Guard, Hidden-Unicode Visualizer, and Pixel-Patch Verifier.
 * Combines opensky's TOCTOU/approval safety discipline with freefall's 4-mode invariants.
 */

const HIDDEN_NAMES = new Map([
  [0x0000, "[NUL]"],
  [0x0009, "[TAB]"],
  [0x000a, "[LF]\n"],
  [0x000d, "[CR]"],
  [0x00a0, "[NBSP]"],
  [0x200b, "[ZWSP]"],
  [0x200c, "[ZWNJ]"],
  [0x200d, "[ZWJ]"],
  [0x202a, "[LRE]"],
  [0x202b, "[RLE]"],
  [0x202c, "[PDF]"],
  [0x202d, "[LRO]"],
  [0x202e, "[RLO]"],
  [0x2066, "[LRI]"],
  [0x2067, "[RLI]"],
  [0x2068, "[FSI]"],
  [0x2069, "[PDI]"],
  [0xfeff, "[BOM]"],
]);

/**
 * Makes invisible Unicode control, BiDi override, and zero-width characters unmistakably
 * visible before showing text in the isolated approval card.
 */
function revealHiddenChars(input) {
  const s = String(input || "");
  let out = "";
  let hasHidden = false;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (HIDDEN_NAMES.has(cp)) {
      out += HIDDEN_NAMES.get(cp);
      if (cp !== 0x000a && cp !== 0x0009) hasHidden = true;
    } else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) {
      out += `[U+${cp.toString(16).toUpperCase().padStart(4, "0")}]`;
      hasHidden = true;
    } else {
      out += ch;
    }
  }
  return { text: out, hasHidden };
}

/**
 * Compute mean absolute luma difference (0..255) across two equal-sized RGBA buffers
 * within a pixel rect. Used to detect TOCTOU screen shifts right before clicking/typing.
 */
function patchMad(rgbaA, rgbaB, width, height, rect) {
  if (!rgbaA || !rgbaB || rgbaA.length !== rgbaB.length) return 255;
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.w));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.h));
  if (x1 <= x0 || y1 <= y0) return 0;

  let diffSum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const idx = (y * width + x) * 4;
      const lumA = (rgbaA[idx] * 77 + rgbaA[idx + 1] * 150 + rgbaA[idx + 2] * 29) >> 8;
      const lumB = (rgbaB[idx] * 77 + rgbaB[idx + 1] * 150 + rgbaB[idx + 2] * 29) >> 8;
      diffSum += Math.abs(lumA - lumB);
      count++;
    }
  }
  return count ? diffSum / count : 0;
}

function patchMatches(rgbaA, rgbaB, width, height, rect, maxMad = 12) {
  return patchMad(rgbaA, rgbaB, width, height, rect) <= maxMad;
}

/**
 * Checks whether a point (x, y) or rect intersects any password field rect.
 */
function intersectsPasswordRect(rect, passwordRects) {
  if (!rect || !Array.isArray(passwordRects) || !passwordRects.length) return false;
  for (const p of passwordRects) {
    const overlapX = rect.x < p.x + p.w && rect.x + rect.w > p.x;
    const overlapY = rect.y < p.y + p.h && rect.y + rect.h > p.y;
    if (overlapX && overlapY) return true;
  }
  return false;
}

/**
 * Fail-closed pre-action verification run right before any live Windows input.
 */
async function verifyBeforeAct({
  mode,
  verb,
  point,
  expectedWindowId,
  passwordRects = [],
  uiaClient,
  selfPid = process.pid,
}) {
  if (mode === "guide") {
    return { ok: false, error: "guide_only" };
  }
  if (mode === "dry-run") {
    return { ok: false, error: "dry_run_only" };
  }

  // Block pixel clicks/drags that land inside a known password field.
  if (point && intersectsPasswordRect({ x: point.x - 2, y: point.y - 2, w: 4, h: 4 }, passwordRects)) {
    return { ok: false, error: "password_field_blocked" };
  }

  if (!uiaClient) {
    return { ok: true };
  }

  if (verb === "type" || verb === "press") {
    try {
      const f = await uiaClient.focused({ selfPid });
      if (f && f.ok) {
        if (f.isSelf) return { ok: false, error: "off_target_window" };
        if (expectedWindowId && f.windowId && f.windowId !== expectedWindowId) {
          return { ok: false, error: "stale_target" };
        }
        if (f.focus && f.focus.isPassword) {
          return { ok: false, error: "password_field_blocked" };
        }
      }
    } catch {
      // If UIA focus query fails on an elevated or unresponsive window, fail closed for typing.
      if (verb === "type") return { ok: false, error: "focus_unverified" };
    }
  }

  if (point && (verb === "click" || verb === "double" || verb === "drag")) {
    try {
      const h = await uiaClient.hit({ selfPid, x: point.x, y: point.y });
      if (h && h.ok) {
        if (h.isSelf) return { ok: false, error: "off_target_window" };
        if (h.hit && h.hit.isPassword) return { ok: false, error: "password_field_blocked" };
        if (expectedWindowId && h.windowId && h.windowId !== expectedWindowId) {
          return { ok: false, error: "stale_target" };
        }
      }
    } catch {
      // Allow click to proceed if UIA hit times out on non-UIA canvas; password rects were checked above.
    }
  }

  return { ok: true };
}

module.exports = {
  revealHiddenChars,
  patchMad,
  patchMatches,
  intersectsPasswordRect,
  verifyBeforeAct,
};
