"use strict";

/**
 * Multi-Monitor Display Geometry, Topology & Active-Window Display Resolver.
 * Supports 1..N mixed-DPI Windows displays, negative virtual-desktop coordinates,
 * monitor rotation (0/90/180/270), workArea bounds, adjacency topology, ROI clamping,
 * and natural monitor queries ("monitor 2", "left monitor", "portrait display").
 */

function normalizeRotation(raw) {
  const n = Number(raw) || 0;
  const mod = ((Math.round(n / 90) * 90) % 360 + 360) % 360;
  return [0, 90, 180, 270].includes(mod) ? mod : 0;
}

function normalizeDisplay(d, idx = 0) {
  const scale = Number(d && d.scaleFactor) > 0 ? Number(d.scaleFactor) : Number(d && d.scale) > 0 ? Number(d.scale) : 1;
  const bounds = (d && d.bounds) || {
    x: Number(d && d.logicalX) || 0,
    y: Number(d && d.logicalY) || 0,
    width: Number(d && d.logicalWidth) || 1920,
    height: Number(d && d.logicalHeight) || 1080,
  };
  const work = (d && d.workArea) || bounds;
  const rotation = normalizeRotation(d && d.rotation);
  const screenWidth = Math.max(1, Math.round((Number(bounds.width) || 1920) * scale));
  const screenHeight = Math.max(1, Math.round((Number(bounds.height) || 1080) * scale));
  const originX = d && typeof d.originX === "number" ? Math.round(d.originX) : Math.round((Number(bounds.x) || 0) * scale);
  const originY = d && typeof d.originY === "number" ? Math.round(d.originY) : Math.round((Number(bounds.y) || 0) * scale);
  const workOriginX = Math.round((Number(work.x) ?? Number(bounds.x) ?? 0) * scale);
  const workOriginY = Math.round((Number(work.y) ?? Number(bounds.y) ?? 0) * scale);
  const workWidth = Math.max(1, Math.round((Number(work.width) || Number(bounds.width) || 1920) * scale));
  const workHeight = Math.max(1, Math.round((Number(work.height) || Number(bounds.height) || 1080) * scale));
  const orientation = screenHeight > screenWidth ? "portrait" : "landscape";

  return {
    id: d && d.id !== undefined ? d.id : idx + 1,
    index: idx + 1,
    label: (d && d.label) || `Display ${idx + 1}`,
    isPrimary: Boolean(d && d.isPrimary),
    rotation,
    orientation,
    logicalX: Number(bounds.x) || 0,
    logicalY: Number(bounds.y) || 0,
    logicalWidth: Number(bounds.width) || 1920,
    logicalHeight: Number(bounds.height) || 1080,
    originX,
    originY,
    screenWidth,
    screenHeight,
    workOriginX,
    workOriginY,
    workWidth,
    workHeight,
    workArea: {
      x: Number(work.x) || 0,
      y: Number(work.y) || 0,
      width: Number(work.width) || Number(bounds.width) || 1920,
      height: Number(work.height) || Number(bounds.height) || 1080,
    },
    bounds: {
      x: Number(bounds.x) || 0,
      y: Number(bounds.y) || 0,
      width: Number(bounds.width) || 1920,
      height: Number(bounds.height) || 1080,
    },
    scale,
  };
}

/**
 * Compute full virtual-desktop topology across all connected displays:
 * union bounding box, left-to-right spatial order (1..N), mixed-DPI flag,
 * and directional neighbor map (`left`, `right`, `above`, `below`).
 */
function computeDesktopTopology(displays = []) {
  const list = Array.isArray(displays) ? displays.filter(Boolean) : [];
  if (!list.length) {
    return {
      count: 0,
      mixedDpi: false,
      hasNegativeCoords: false,
      hasRotatedDisplay: false,
      virtualBounds: { x: 0, y: 0, w: 0, h: 0 },
      orderedIds: [],
      neighbors: {},
      signature: "empty",
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const scales = new Set();
  let hasRotated = false;

  for (const d of list) {
    minX = Math.min(minX, d.originX);
    minY = Math.min(minY, d.originY);
    maxX = Math.max(maxX, d.originX + d.screenWidth);
    maxY = Math.max(maxY, d.originY + d.screenHeight);
    scales.add(Number(d.scale || 1).toFixed(2));
    if (d.rotation) hasRotated = true;
  }

  const ordered = [...list].sort((a, b) => (a.originX !== b.originX ? a.originX - b.originX : a.originY - b.originY));
  const neighbors = {};
  for (const d of ordered) {
    const cx = d.originX + d.screenWidth / 2;
    const cy = d.originY + d.screenHeight / 2;
    const adj = { left: null, right: null, above: null, below: null };
    let bestL = Infinity;
    let bestR = Infinity;
    let bestU = Infinity;
    let bestD = Infinity;
    for (const other of ordered) {
      if (String(other.id) === String(d.id)) continue;
      const ocx = other.originX + other.screenWidth / 2;
      const ocy = other.originY + other.screenHeight / 2;
      const dx = ocx - cx;
      const dy = ocy - cy;
      const dist = Math.hypot(dx, dy);
      if (dx < -40 && dist < bestL) {
        bestL = dist;
        adj.left = other.id;
      }
      if (dx > 40 && dist < bestR) {
        bestR = dist;
        adj.right = other.id;
      }
      if (dy < -40 && dist < bestU) {
        bestU = dist;
        adj.above = other.id;
      }
      if (dy > 40 && dist < bestD) {
        bestD = dist;
        adj.below = other.id;
      }
    }
    neighbors[String(d.id)] = adj;
  }

  const signature = ordered
    .map((d) => `${d.id}:${d.originX},${d.originY},${d.screenWidth}x${d.screenHeight}@${d.scale}r${d.rotation || 0}`)
    .join("|");

  return {
    count: list.length,
    mixedDpi: scales.size > 1,
    hasNegativeCoords: minX < 0 || minY < 0,
    hasRotatedDisplay: hasRotated,
    virtualBounds: { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) },
    orderedIds: ordered.map((d) => d.id),
    neighbors,
    signature,
  };
}

/**
 * Compute which display contains physical screen point `(px, py)`.
 */
function pickDisplayForPoint(displays, px, py) {
  if (!Array.isArray(displays) || !displays.length) return null;
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    return displays.find((d) => d.isPrimary) || displays[0];
  }
  for (const d of displays) {
    if (px >= d.originX && px < d.originX + d.screenWidth && py >= d.originY && py < d.originY + d.screenHeight) {
      return d;
    }
  }
  return pickDisplayForRect(displays, { x: px - 1, y: py - 1, w: 2, h: 2 });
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
 * Resolve a natural-language monitor specifier ("monitor 2", "primary monitor",
 * "left monitor", "right monitor", "portrait monitor", "middle monitor").
 */
function resolveDisplayByQuery(displays, rawQuery, currentDisplay = null) {
  const list = Array.isArray(displays) ? displays.filter(Boolean) : [];
  if (!list.length) return null;
  const q = String(rawQuery || "")
    .trim()
    .toLowerCase()
    .replace(/^(?:the|my)\s+/, "")
    .replace(/\s+(?:monitor|display|screen)$/, "")
    .trim();
  if (!q) return currentDisplay || list.find((d) => d.isPrimary) || list[0];

  if (/^(?:primary|main)$/.test(q)) {
    return list.find((d) => d.isPrimary) || list[0];
  }
  if (/^(?:portrait|vertical)$/.test(q)) {
    return list.find((d) => d.orientation === "portrait" || d.rotation === 90 || d.rotation === 270) || null;
  }

  const ordered = [...list].sort((a, b) => (a.originX !== b.originX ? a.originX - b.originX : a.originY - b.originY));
  if (/^(?:left|leftmost|first|1|#1|1st)$/.test(q)) return ordered[0];
  if (/^(?:right|rightmost|last)$/.test(q)) return ordered[ordered.length - 1];
  if (/^(?:middle|center)$/.test(q)) return ordered[Math.floor(ordered.length / 2)];
  if (/^(?:second|2|#2|2nd)$/.test(q)) return list[1] || ordered[1] || null;
  if (/^(?:third|3|#3|3rd)$/.test(q)) return list[2] || ordered[2] || null;
  if (/^(?:fourth|4|#4|4th)$/.test(q)) return list[3] || ordered[3] || null;

  const numMatch = /^(?:monitor|display|screen)?\s*#?(\d+)$/.exec(q);
  if (numMatch) {
    const idx = Number(numMatch[1]);
    if (idx >= 1 && idx <= list.length) return list[idx - 1];
    const byId = list.find((d) => String(d.id) === String(idx));
    if (byId) return byId;
  }

  if (/^(?:next|other)$/.test(q) && list.length > 1) {
    const cur = currentDisplay || list.find((d) => d.isPrimary) || list[0];
    const curIdx = ordered.findIndex((d) => String(d.id) === String(cur.id));
    return ordered[(Math.max(0, curIdx) + 1) % ordered.length];
  }

  const byLabel = list.find((d) => String(d.label || "").toLowerCase().includes(q) || String(d.id) === q);
  return byLabel || null;
}

/**
 * Clamp and pad a Region-of-Interest (physical screen pixels) cleanly within a display.
 */
function clampRoiToDisplay(rect, display, { padding = 48, minSize = 96, maxSize = 960 } = {}) {
  if (!rect || !display) return null;
  const pad = Math.max(0, Math.round(Number(padding) || 0));
  const minX = display.originX;
  const minY = display.originY;
  const maxX = display.originX + display.screenWidth;
  const maxY = display.originY + display.screenHeight;

  let x0 = Math.max(minX, Math.floor(Number(rect.x || 0) - pad));
  let y0 = Math.max(minY, Math.floor(Number(rect.y || 0) - pad));
  let x1 = Math.min(maxX, Math.ceil(Number(rect.x || 0) + Math.max(1, Number(rect.w || 1)) + pad));
  let y1 = Math.min(maxY, Math.ceil(Number(rect.y || 0) + Math.max(1, Number(rect.h || 1)) + pad));

  let w = x1 - x0;
  let h = y1 - y0;
  if (w < minSize) {
    const grow = Math.ceil((minSize - w) / 2);
    x0 = Math.max(minX, x0 - grow);
    x1 = Math.min(maxX, x1 + grow);
    w = x1 - x0;
  }
  if (h < minSize) {
    const grow = Math.ceil((minSize - h) / 2);
    y0 = Math.max(minY, y0 - grow);
    y1 = Math.min(maxY, y1 + grow);
    h = y1 - y0;
  }
  if (w > maxSize) {
    const cx = Math.round((x0 + x1) / 2);
    x0 = Math.max(minX, cx - Math.floor(maxSize / 2));
    w = Math.min(maxSize, maxX - x0);
  }
  if (h > maxSize) {
    const cy = Math.round((y0 + y1) / 2);
    y0 = Math.max(minY, cy - Math.floor(maxSize / 2));
    h = Math.min(maxSize, maxY - y0);
  }
  if (w < 16 || h < 16) return null;
  return { x: x0, y: y0, w, h, displayId: display.id };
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
  normalizeRotation,
  computeDesktopTopology,
  pickDisplayForPoint,
  pickDisplayForRect,
  resolveDisplayByQuery,
  clampRoiToDisplay,
  physicalToOverlayCss,
};