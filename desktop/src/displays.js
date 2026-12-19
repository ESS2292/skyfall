"use strict";

/**
 * Multi-Monitor Display Geometry & Active-Window Display Resolver.
 * Replaces primary-only hardcoding so Skyfall works seamlessly across
 * 2, 3, or 4 mixed-DPI Windows displays (including negative monitor origins).
 */

function normalizeDisplay(d, idx = 0) {
  const scale = d.scaleFactor || 1;
  return {
    id: d.id || idx + 1,
    label: d.label || `Display ${idx + 1}`,
    isPrimary: Boolean(d.isPrimary),
    logicalX: d.bounds.x,
    logicalY: d.bounds.y,
    logicalWidth: d.bounds.width,
    logicalHeight: d.bounds.height,
    originX: Math.round(d.bounds.x * scale),
    originY: Math.round(d.bounds.y * scale),
    screenWidth: Math.round(d.bounds.width * scale),
    screenHeight: Math.round(d.bounds.height * scale),
    scale,
  };
}

/**
 * Compute which display contains the center of `rect` (physical screen pixels).
 */
function pickDisplayForRect(displays, rect) {
  if (!displays || !displays.length) return null;
  if (!rect || !rect.w || !rect.h) {
    return displays.find((d) => d.isPrimary) || displays[0];
  }
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  for (const d of displays) {
    if (cx >= d.originX && cx <= d.originX + d.screenWidth && cy >= d.originY && cy <= d.originY + d.screenHeight) {
      return d;
    }
  }
  // Nearest display fallback by center distance
  let best = displays[0];
  let bestDist = Infinity;
  for (const d of displays) {
    const dx = cx - (d.originX + d.screenWidth / 2);
    const dy = cy - (d.originY + d.screenHeight / 2);
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = d;
    }
  }
  return best;
}

/**
 * Convert a global physical pixel coordinate into local CSS pixels for a specific monitor overlay.
 */
function physicalToOverlayCss(px, py, display) {
  if (!display) return { x: px, y: py };
  const scale = display.scale || 1;
  return {
    x: (px - display.originX) / scale,
    y: (py - display.originY) / scale,
  };
}

module.exports = {
  normalizeDisplay,
  pickDisplayForRect,
  physicalToOverlayCss,
};
