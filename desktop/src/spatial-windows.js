"use strict";

/**
 * Spatial Window Targeting Engine (0 tokens, multi-monitor aware).
 *
 * Resolves natural spatial commands against live Win32 window bounding rectangles:
 *   - Relative to an explicit app/window: "close the app above Chrome", "switch to the window left of Code"
 *   - Relative to the current foreground window: "go to the window on the left", "minimize the app on the right"
 *   - Absolute screen-edge positions: "focus the leftmost window", "switch to the rightmost app"
 */

const APP_ALIASES = {
  "google chrome": "chrome",
  "microsoft edge": "msedge",
  edge: "msedge",
  "brave browser": "brave",
  "vs code": "code",
  vscode: "code",
  "visual studio code": "code",
  "file explorer": "explorer",
};

function normalizeQuery(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  return APP_ALIASES[clean] || clean;
}

function windowCenter(win) {
  const r = (win && win.rect) || {};
  const x = Number(r.x) || 0;
  const y = Number(r.y) || 0;
  const w = Math.max(1, Number(r.w) || 1);
  const h = Math.max(1, Number(r.h) || 1);
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
}

const IGNORED_SHELL_TITLES = new Set([
  "program manager",
  "shell handwriting canvas",
  "windows input experience",
  "default ime",
  "msctfime ui",
  "nvidia geforce overlay",
  "text input application",
]);

const IGNORED_GHOST_PROCESSES = new Set([
  "tabtip",
  "textinputhost",
  "searchhost",
  "startmenuexperiencehost",
  "shellexperiencehost",
  "lockapp",
  "gamebarftserver",
]);

function isUsableWindow(win) {
  if (!win || !win.hwnd || !win.rect || win.minimized) return false;
  const titleLow = String(win.title || "").trim().toLowerCase();
  const appLow = String(win.appName || "").trim().toLowerCase();
  if (!titleLow || IGNORED_SHELL_TITLES.has(titleLow)) return false;
  if (IGNORED_GHOST_PROCESSES.has(appLow)) return false;
  if (appLow === "applicationframehost" && titleLow === "settings" && (Number(win.rect.w) || 0) < 120) return false;
  const w = Number(win.rect.w) || 0;
  const h = Number(win.rect.h) || 0;
  return w >= 80 && h >= 60;
}

function findAnchorWindow(windows, anchorQuery, foregroundHwnd = 0) {
  const usable = windows.filter(isUsableWindow);
  if (!usable.length) return null;

  const qRaw = String(anchorQuery || "").trim().toLowerCase();
  if (qRaw) {
    const q = normalizeQuery(qRaw);
    let best = null;
    let bestScore = 0;
    for (const win of usable) {
      const appLow = String(win.appName || "").toLowerCase();
      const titleLow = String(win.title || "").toLowerCase();
      let score = 0;
      if (appLow === q) score = 100;
      else if (appLow.includes(q) || appLow.includes(qRaw)) score = 80;
      else if (titleLow.includes(qRaw) || titleLow.includes(q)) score = 60;
      if (score > 0 && win.foreground) score += 5;
      if (score > bestScore) {
        bestScore = score;
        best = win;
      }
    }
    return best;
  }

  if (foregroundHwnd) {
    const fg = usable.find((w) => Number(w.hwnd) === Number(foregroundHwnd));
    if (fg) return fg;
  }
  const markedFg = usable.find((w) => Boolean(w.foreground));
  return markedFg || usable[0];
}

function normalizeDirection(raw) {
  const d = String(raw || "").trim().toLowerCase();
  if (d === "left" || d === "left of" || d === "to the left of" || d === "on the left") return "left";
  if (d === "right" || d === "right of" || d === "to the right of" || d === "on the right") return "right";
  if (d === "above" || d === "over" || d === "up" || d === "top" || d === "on top") return "above";
  if (d === "below" || d === "under" || d === "underneath" || d === "beneath" || d === "down" || d === "bottom") return "below";
  if (d === "beside" || d === "next to") return "beside";
  if (d === "leftmost" || d === "far left") return "leftmost";
  if (d === "rightmost" || d === "far right") return "rightmost";
  if (d === "topmost" || d === "highest") return "topmost";
  if (d === "bottommost" || d === "lowest") return "bottommost";
  return "";
}

/**
 * Resolve the target window(s) for a spatial command.
 * Returns { ok, target, anchor, candidates, error } where `candidates` is sorted best-first
 * so Follow-Up Memory ("no, the other one") can cycle through runner-up windows seamlessly.
 */
function resolveSpatialWindow(windows, { direction, anchorQuery = "", foregroundHwnd = 0, excludeHwnd = 0 } = {}) {
  const usable = (Array.isArray(windows) ? windows : []).filter(isUsableWindow);
  if (!usable.length) {
    return { ok: false, error: "no_visible_windows", candidates: [] };
  }

  const dir = normalizeDirection(direction);
  if (!dir) {
    return { ok: false, error: "invalid_direction", candidates: [] };
  }

  const filteredAll = excludeHwnd ? usable.filter((w) => Number(w.hwnd) !== Number(excludeHwnd)) : usable;

  // Absolute edge selection (leftmost / rightmost / topmost / bottommost)
  if (dir === "leftmost" || dir === "rightmost" || dir === "topmost" || dir === "bottommost") {
    const sorted = [...filteredAll].sort((a, b) => {
      const ca = windowCenter(a);
      const cb = windowCenter(b);
      if (dir === "leftmost") return ca.cx - cb.cx;
      if (dir === "rightmost") return cb.cx - ca.cx;
      if (dir === "topmost") return ca.cy - cb.cy;
      return cb.cy - ca.cy;
    });
    if (!sorted.length) return { ok: false, error: "no_matching_window", candidates: [] };
    return { ok: true, direction: dir, anchor: null, target: sorted[0], candidates: sorted.slice(0, 6) };
  }

  const anchor = findAnchorWindow(usable, anchorQuery, foregroundHwnd);
  if (anchorQuery && !anchor) {
    return { ok: false, error: `anchor_not_found:${anchorQuery}`, candidates: [] };
  }

  const anchorBox = anchor ? windowCenter(anchor) : null;
  const others = filteredAll.filter((w) => !anchor || Number(w.hwnd) !== Number(anchor.hwnd));
  if (!others.length) {
    return { ok: false, error: "no_other_windows", anchor, candidates: [] };
  }

  const scored = [];
  const MIN_DELTA = 20;

  for (const win of others) {
    const box = windowCenter(win);
    if (!anchorBox) {
      scored.push({ win, dist: 0 });
      continue;
    }
    const dx = box.cx - anchorBox.cx;
    const dy = box.cy - anchorBox.cy;

    if (dir === "left") {
      if (dx < -MIN_DELTA) {
        scored.push({ win, dist: Math.abs(dx) + Math.abs(dy) * 0.4 });
      }
    } else if (dir === "right") {
      if (dx > MIN_DELTA) {
        scored.push({ win, dist: Math.abs(dx) + Math.abs(dy) * 0.4 });
      }
    } else if (dir === "above") {
      if (dy < -MIN_DELTA) {
        scored.push({ win, dist: Math.abs(dy) + Math.abs(dx) * 0.4 });
      }
    } else if (dir === "below") {
      if (dy > MIN_DELTA) {
        scored.push({ win, dist: Math.abs(dy) + Math.abs(dx) * 0.4 });
      }
    } else if (dir === "beside") {
      const dist = Math.hypot(dx, dy);
      scored.push({ win, dist });
    }
  }

  scored.sort((a, b) => a.dist - b.dist);

  // If the user said "window on the left/right/top/bottom" without naming an explicit anchor,
  // and the foreground window is already at that edge, gracefully fall back to the screen-edge window
  // (excluding the foreground window if another window exists on that side).
  if (!scored.length && !anchorQuery && (dir === "left" || dir === "right" || dir === "above" || dir === "below")) {
    const fallbackEdge = dir === "left" ? "leftmost" : dir === "right" ? "rightmost" : dir === "above" ? "topmost" : "bottommost";
    const sorted = [...others].sort((a, b) => {
      const ca = windowCenter(a);
      const cb = windowCenter(b);
      if (fallbackEdge === "leftmost") return ca.cx - cb.cx;
      if (fallbackEdge === "rightmost") return cb.cx - ca.cx;
      if (fallbackEdge === "topmost") return ca.cy - cb.cy;
      return cb.cy - ca.cy;
    });
    if (sorted.length) {
      return { ok: true, direction: dir, anchor, target: sorted[0], candidates: sorted.slice(0, 6), fallbackEdge };
    }
  }

  if (!scored.length) {
    return {
      ok: false,
      error: `no_window_${dir}${anchor ? `_of_${anchor.appName}` : ""}`,
      anchor,
      candidates: [],
    };
  }

  const candidates = scored.map((s) => s.win).slice(0, 6);
  return {
    ok: true,
    direction: dir,
    anchor,
    target: candidates[0],
    candidates,
  };
}

module.exports = {
  resolveSpatialWindow,
  findAnchorWindow,
  normalizeDirection,
  windowCenter,
};
