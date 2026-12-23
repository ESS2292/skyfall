"use strict";

/**
 * Phase 16 — Continuous Local Perception Engine (Upgrades 01–05, MIT, 0 Cloud Tokens).
 *
 * Provides Skyfall with continuous, session-scoped local situational awareness across
 * multi-monitor Windows setups WITHOUT streaming video or frames to any cloud model:
 *
 *  01. LocalObservationSession   — Session-scoped local perception loop (native GDI + fallback),
 *                                  zero cloud upload, deterministic teardown on finish/cancel/shield.
 *  02. Multi-Monitor Topology    — Mixed-DPI, negative-origin, rotation & hotplug invalidation.
 *  03. AdaptiveCadenceController — Event-driven cadence (suspended 0 Hz, verifying 90 ms,
 *                                  settling 130 ms, interactive 240 ms, steady backoff), dropping
 *                                  stale frames in favor of the newest valid observation.
 *  04. RegionDiffTracker         — 16x16 spatial luminance grid regional diffing (`changedRects`),
 *                                  UIA element diff & target-relocation invalidation, and masked
 *                                  target-focused ROI crop capture.
 *  05. SemanticPerceptionEngine  — Unified, versioned `DesktopPerceptionState` fusing UIA, WinRT OCR,
 *                                  Browser DOM, Window Metadata, Pointer, and Display Geometry.
 */

const crypto = require("node:crypto");
const {
  computeDesktopTopology,
  pickDisplayForPoint,
  pickDisplayForRect,
  clampRoiToDisplay,
} = require("./displays");

const GRID_COLS = 16;
const GRID_ROWS = 16;
const GRID_LEN = GRID_COLS * GRID_ROWS;

const CADENCE_INTERVALS_MS = {
  suspended: 0,
  verifying: 90,
  settling: 130,
  interactive: 240,
  steady: [500, 900, 1500],
};

function decodeLumaGrid(gridInput) {
  if (!gridInput) return null;
  if (gridInput instanceof Uint8Array && gridInput.length === GRID_LEN) return gridInput;
  if (Buffer.isBuffer(gridInput) && gridInput.length === GRID_LEN) return new Uint8Array(gridInput);
  if (typeof gridInput === "string" && gridInput.length >= 340) {
    try {
      const buf = Buffer.from(gridInput, "base64");
      if (buf.length === GRID_LEN) return new Uint8Array(buf);
    } catch {}
  }
  return null;
}

/**
 * Compute a 16x16 spatial luminance grid directly from a raw BGRA or RGBA bitmap buffer
 * (used when Electron fallback capture is active or in deterministic buffer tests).
 */
function computeLumaGridFromBgra(buf, width, height, { cols = GRID_COLS, rows = GRID_ROWS, rgba = false } = {}) {
  if (!buf || width < 2 || height < 2 || buf.length < width * height * 4) return null;
  const out = new Uint8Array(cols * rows);
  for (let gy = 0; gy < rows; gy++) {
    const y0 = Math.floor((gy * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / rows));
    const yStep = Math.max(1, Math.floor((y1 - y0) / 6));
    for (let gx = 0; gx < cols; gx++) {
      const x0 = Math.floor((gx * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / cols));
      const xStep = Math.max(1, Math.floor((x1 - x0) / 6));
      let sum = 0;
      let count = 0;
      for (let py = y0; py < y1; py += yStep) {
        const rowOff = py * width * 4;
        for (let px = x0; px < x1; px += xStep) {
          const i = rowOff + px * 4;
          const c0 = buf[i];
          const g = buf[i + 1];
          const c2 = buf[i + 2];
          const r = rgba ? c0 : c2;
          const b = rgba ? c2 : c0;
          sum += (r * 77 + g * 150 + b * 29) >> 8;
          count++;
        }
      }
      out[gy * cols + gx] = count ? Math.min(255, Math.round(sum / count)) : 0;
    }
  }
  return out;
}

/**
 * Diff two 16x16 luminance grids and merge changed tiles into physical screen-space bounding boxes.
 */
function diffLumaGrids(prevGridInput, curGridInput, display, { tileThreshold = 10, cols = GRID_COLS, rows = GRID_ROWS } = {}) {
  const prev = decodeLumaGrid(prevGridInput);
  const cur = decodeLumaGrid(curGridInput);
  const disp = display || { originX: 0, originY: 0, screenWidth: 1920, screenHeight: 1080 };
  if (!cur) {
    return { valid: false, unchanged: true, changedTiles: 0, changedFraction: 0, maxTileDelta: 0, changedRects: [] };
  }
  if (!prev) {
    return {
      valid: true,
      baseline: true,
      unchanged: false,
      changedTiles: cols * rows,
      changedFraction: 1,
      maxTileDelta: 255,
      changedRects: [{ x: disp.originX, y: disp.originY, w: disp.screenWidth, h: disp.screenHeight }],
    };
  }

  const mask = new Uint8Array(cols * rows);
  let changedTiles = 0;
  let maxTileDelta = 0;
  for (let i = 0; i < cols * rows; i++) {
    const delta = Math.abs(cur[i] - prev[i]);
    if (delta > maxTileDelta) maxTileDelta = delta;
    if (delta >= tileThreshold) {
      mask[i] = 1;
      changedTiles++;
    }
  }

  if (changedTiles === 0) {
    return { valid: true, unchanged: true, changedTiles: 0, changedFraction: 0, maxTileDelta, changedRects: [] };
  }

  // Connected-components BFS across 8-neighbors on the 16x16 grid to produce compact ROI rects.
  const visited = new Uint8Array(cols * rows);
  const tileW = disp.screenWidth / cols;
  const tileH = disp.screenHeight / rows;
  const rects = [];

  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      const idx = gy * cols + gx;
      if (!mask[idx] || visited[idx]) continue;
      let minGx = gx;
      let maxGx = gx;
      let minGy = gy;
      let maxGy = gy;
      const queue = [idx];
      visited[idx] = 1;
      while (queue.length) {
        const curIdx = queue.pop();
        const cy = Math.floor(curIdx / cols);
        const cx = curIdx % cols;
        if (cx < minGx) minGx = cx;
        if (cx > maxGx) maxGx = cx;
        if (cy < minGy) minGy = cy;
        if (cy > maxGy) maxGy = cy;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
            const nIdx = ny * cols + nx;
            if (mask[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }
      }
      const x = Math.round(disp.originX + minGx * tileW);
      const y = Math.round(disp.originY + minGy * tileH);
      const x2 = Math.round(disp.originX + (maxGx + 1) * tileW);
      const y2 = Math.round(disp.originY + (maxGy + 1) * tileH);
      rects.push({ x, y, w: Math.max(1, x2 - x), h: Math.max(1, y2 - y) });
    }
  }

  return {
    valid: true,
    unchanged: false,
    changedTiles,
    changedFraction: Number((changedTiles / (cols * rows)).toFixed(4)),
    maxTileDelta,
    changedRects: rects,
  };
}

function elementStableKey(el) {
  if (!el) return "";
  if (el.id) return `id:${el.id}`;
  const role = String(el.role || "").trim().toLowerCase();
  const title = String(el.title || el.name || el.text || "").trim().toLowerCase();
  if (!role && !title) return "";
  return `rt:${role}:${title}`;
}

/**
 * Compare two UIA / DOM element snapshots to detect added/removed/changed controls
 * AND target relocation (moving controls whose old coordinates must be invalidated).
 */
function diffUiElements(prevElements = [], curElements = [], { moveThresholdPx = 6 } = {}) {
  const prevList = Array.isArray(prevElements) ? prevElements : [];
  const curList = Array.isArray(curElements) ? curElements : [];

  const prevByKey = new Map();
  for (const el of prevList) {
    const k = elementStableKey(el);
    if (k && !prevByKey.has(k)) prevByKey.set(k, el);
  }

  const curByKey = new Map();
  for (const el of curList) {
    const k = elementStableKey(el);
    if (k && !curByKey.has(k)) curByKey.set(k, el);
  }

  const added = [];
  const removed = [];
  const stateChanged = [];
  const relocatedTargets = [];

  for (const [k, cur] of curByKey.entries()) {
    const prev = prevByKey.get(k);
    if (!prev) {
      added.push({ key: k, role: cur.role || "", title: cur.title || cur.name || "" });
      continue;
    }
    if (Boolean(prev.enabled) !== Boolean(cur.enabled) || String(prev.title || "") !== String(cur.title || "")) {
      stateChanged.push({
        key: k,
        role: cur.role || "",
        title: cur.title || cur.name || "",
        prevEnabled: Boolean(prev.enabled),
        curEnabled: Boolean(cur.enabled),
      });
    }
    const px = Number.isFinite(prev.cx) ? prev.cx : Number(prev.x || 0) + Number(prev.w || 0) / 2;
    const py = Number.isFinite(prev.cy) ? prev.cy : Number(prev.y || 0) + Number(prev.h || 0) / 2;
    const cx = Number.isFinite(cur.cx) ? cur.cx : Number(cur.x || 0) + Number(cur.w || 0) / 2;
    const cy = Number.isFinite(cur.cy) ? cur.cy : Number(cur.y || 0) + Number(cur.h || 0) / 2;
    const deltaPx = Math.hypot(cx - px, cy - py);
    if (deltaPx >= moveThresholdPx) {
      relocatedTargets.push({
        key: k,
        id: cur.id || prev.id || null,
        n: cur.n || null,
        role: cur.role || "",
        title: cur.title || cur.name || "",
        from: { x: Math.round(px), y: Math.round(py) },
        to: { x: Math.round(cx), y: Math.round(cy) },
        deltaPx: Math.round(deltaPx),
      });
    }
  }

  for (const [k, prev] of prevByKey.entries()) {
    if (!curByKey.has(k)) {
      removed.push({ key: k, role: prev.role || "", title: prev.title || prev.name || "" });
    }
  }

  const changed = added.length > 0 || removed.length > 0 || stateChanged.length > 0 || relocatedTargets.length > 0;
  return {
    changed,
    added,
    removed,
    stateChanged,
    relocatedTargets,
  };
}

/**
 * Event-driven Adaptive Observation Cadence Controller (Upgrade 03).
 */
class AdaptiveCadenceController {
  constructor({ maxQuietSteadyTicks = 6 } = {}) {
    this.mode = "suspended"; // suspended | verifying | settling | interactive | steady
    this.verifyRemaining = 0;
    this.stableTicks = 0;
    this.steadyIndex = 0;
    this.quietTicks = 0;
    this.maxQuietSteadyTicks = Math.max(2, Number(maxQuietSteadyTicks) || 6);
    this.sessionActive = false;
  }

  notifySessionStart() {
    this.sessionActive = true;
    this.mode = "interactive";
    this.steadyIndex = 0;
    this.quietTicks = 0;
    this.stableTicks = 0;
    return this.currentIntervalMs();
  }

  notifyActionAwaitingVerify(probes = 3) {
    this.sessionActive = true;
    this.mode = "verifying";
    this.verifyRemaining = Math.max(1, Math.min(8, Number(probes) || 3));
    this.stableTicks = 0;
    this.quietTicks = 0;
    return this.currentIntervalMs();
  }

  notifyVisualChange() {
    if (!this.sessionActive) return 0;
    this.mode = "settling";
    this.stableTicks = 0;
    this.steadyIndex = 0;
    this.quietTicks = 0;
    return this.currentIntervalMs();
  }

  /**
   * Advance cadence state after one local observation completes.
   */
  recordObservation({ changed = false, awaitingTask = false } = {}) {
    if (!this.sessionActive) {
      this.mode = "suspended";
      return 0;
    }

    if (this.mode === "verifying") {
      this.verifyRemaining = Math.max(0, this.verifyRemaining - 1);
      if (changed) {
        this.mode = "settling";
        this.stableTicks = 0;
      } else if (this.verifyRemaining === 0) {
        this.mode = awaitingTask ? "interactive" : "steady";
      }
      return this.currentIntervalMs();
    }

    if (changed) {
      this.mode = "settling";
      this.stableTicks = 0;
      this.steadyIndex = 0;
      this.quietTicks = 0;
      return this.currentIntervalMs();
    }

    this.stableTicks++;
    if (this.mode === "settling") {
      if (this.stableTicks >= 2) {
        this.mode = awaitingTask ? "interactive" : "steady";
        this.steadyIndex = 0;
      }
      return this.currentIntervalMs();
    }

    if (this.mode === "interactive") {
      if (this.stableTicks >= 3) {
        this.mode = "steady";
        this.steadyIndex = 0;
      }
      return this.currentIntervalMs();
    }

    if (this.mode === "steady") {
      this.quietTicks++;
      this.steadyIndex = Math.min(CADENCE_INTERVALS_MS.steady.length - 1, this.steadyIndex + 1);
      if (!awaitingTask && this.quietTicks >= this.maxQuietSteadyTicks) {
        this.suspend();
        return 0;
      }
      return this.currentIntervalMs();
    }

    return 0;
  }

  currentIntervalMs() {
    if (!this.sessionActive || this.mode === "suspended") return 0;
    if (this.mode === "steady") {
      return CADENCE_INTERVALS_MS.steady[Math.min(this.steadyIndex, CADENCE_INTERVALS_MS.steady.length - 1)];
    }
    return CADENCE_INTERVALS_MS[this.mode] || 240;
  }

  suspend() {
    this.sessionActive = false;
    this.mode = "suspended";
    this.verifyRemaining = 0;
    this.stableTicks = 0;
    this.steadyIndex = 0;
    this.quietTicks = 0;
  }

  status() {
    return {
      active: this.sessionActive,
      mode: this.mode,
      intervalMs: this.currentIntervalMs(),
      stableTicks: this.stableTicks,
      quietTicks: this.quietTicks,
    };
  }
}

function scoreLabelMatch(candidate, query) {
  const a = String(candidate || "").trim().toLowerCase();
  const b = String(query || "").trim().toLowerCase();
  if (!a || !b) return 0;
  if (a === b) return 1.0;
  if (a.startsWith(b)) return 0.9;
  if (a.includes(b)) return 0.78;
  const words = b.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => a.includes(w))) return 0.7;
  return 0;
}

/**
 * Unified Semantic Perception & Local Session Observation Engine (Upgrades 01–05).
 *
 * Strictly local: NEVER makes network or model API requests.
 */
class SemanticPerceptionEngine {
  constructor({
    getDisplays = () => [],
    getPointer = () => ({ x: 0, y: 0 }),
    getShieldState = () => ({ shielded: false, reason: null }),
    fetchUiaSnapshot = async () => null,
    fetchWindows = async () => [],
    fetchDomSnapshot = null,
    fetchOcr = null,
    captureNativeGrid = null,
    captureNativeRoi = null,
    now = () => Date.now(),
    maxRingSize = 4,
  } = {}) {
    this.getDisplays = getDisplays;
    this.getPointer = getPointer;
    this.getShieldState = getShieldState;
    this.fetchUiaSnapshot = fetchUiaSnapshot;
    this.fetchWindows = fetchWindows;
    this.fetchDomSnapshot = fetchDomSnapshot;
    this.fetchOcr = fetchOcr;
    this.captureNativeGrid = captureNativeGrid;
    this.captureNativeRoi = captureNativeRoi;
    this.now = now;
    this.maxRingSize = Math.max(2, Math.min(8, Number(maxRingSize) || 4));

    this.cadence = new AdaptiveCadenceController();
    this.version = 0;
    this.displayEpoch = 1;
    this.lastTopologySignature = "";
    this.lastLumaGrid = null;
    this.lastElements = [];
    this.ring = []; // bounded newest-last valid observations (RAM only, wiped on stop/shield)
    this.invalidatedTargetKeys = new Set();
    this.ocrCache = { stateId: "", spans: [], text: "", at: 0 };

    this._timer = null;
    this._inFlightGen = 0;
    this._stopGen = 0;
    this._activeTaskChecker = null;
    this.statsData = {
      observations: 0,
      unchangedDeduplicated: 0,
      staleDropped: 0,
      roiCaptures: 0,
      relocationsDetected: 0,
      hotplugInvalidations: 0,
      cloudRequests: 0, // invariant: permanently 0 in local perception
    };
  }

  /**
   * Notify that Windows displays were added, removed, rotated, or changed DPI.
   * Immediately invalidates cached coordinates, luma baseline, and OCR spans.
   */
  noteDisplayHotplug() {
    this.displayEpoch++;
    this.lastLumaGrid = null;
    this.ocrCache = { stateId: "", spans: [], text: "", at: 0 };
    for (const el of this.lastElements) {
      const k = elementStableKey(el);
      if (k) this.invalidatedTargetKeys.add(k);
    }
    this.statsData.hotplugInvalidations++;
  }

  _wipeCaches() {
    this.lastLumaGrid = null;
    this.lastElements = [];
    this.ring.length = 0;
    this.invalidatedTargetKeys.clear();
    this.ocrCache = { stateId: "", spans: [], text: "", at: 0 };
  }

  _buildShieldedState({ ts, displays, topology, pointer, pointerDisplay, reason }) {
    this._wipeCaches();
    return {
      version: ++this.version,
      displayEpoch: this.displayEpoch,
      stateId: `shielded_${this.version}`,
      capturedAt: ts,
      shielded: true,
      shieldReason: reason || "Privacy Shield active",
      displays,
      topology,
      pointer: { x: pointer.x, y: pointer.y, displayId: pointerDisplay ? pointerDisplay.id : null },
      foreground: null,
      windows: [],
      uiaElements: [],
      domElements: [],
      ocrSpans: [],
      diff: { visual: null, ui: null, unchanged: false },
      relocatedTargets: [],
      cadence: this.cadence.status(),
    };
  }

  /**
   * Capture and unify one compact, versioned local DesktopPerceptionState.
   */
  async observe({
    includeVisualGrid = false,
    includeDom = true,
    includeOcr = false,
    includeWindows = false,
  } = {}) {
    const gen = ++this._inFlightGen;
    const startStopGen = this._stopGen;
    const ts = this.now();
    const displays = this.getDisplays() || [];
    const topology = computeDesktopTopology(displays);
    if (this.lastTopologySignature && topology.signature !== this.lastTopologySignature) {
      this.noteDisplayHotplug();
    }
    this.lastTopologySignature = topology.signature;

    const pointer = this.getPointer ? this.getPointer() : { x: 0, y: 0 };
    const pointerDisplay = pickDisplayForPoint(displays, pointer.x, pointer.y);
    const preShield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };

    // Fail-closed on Privacy Shield / Incognito Shield: return redacted state immediately without reading or storing controls/pixels.
    if (preShield && preShield.shielded) {
      return this._buildShieldedState({
        ts,
        displays,
        topology,
        pointer,
        pointerDisplay,
        reason: preShield.reason,
      });
    }

    const [uiaSnap, winList, domSnap] = await Promise.all([
      this.fetchUiaSnapshot ? Promise.resolve(this.fetchUiaSnapshot()).catch(() => null) : Promise.resolve(null),
      includeWindows && this.fetchWindows ? Promise.resolve(this.fetchWindows()).catch(() => []) : Promise.resolve([]),
      includeDom && this.fetchDomSnapshot ? Promise.resolve(this.fetchDomSnapshot()).catch(() => null) : Promise.resolve(null),
    ]);

    // Drop late observation if session stopped or a newer observe() superseded this one.
    if (startStopGen !== this._stopGen || gen < this._inFlightGen) {
      this.statsData.staleDropped++;
      return startStopGen !== this._stopGen ? null : this.newest() || null;
    }
    const postShield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };
    if (postShield && postShield.shielded) {
      return this._buildShieldedState({
        ts: this.now(),
        displays,
        topology,
        pointer,
        pointerDisplay,
        reason: postShield.reason,
      });
    }

    const uiaElements = Array.isArray(uiaSnap && uiaSnap.elements)
      ? uiaSnap.elements.filter((e) => !e.isPassword)
      : [];
    const passwordRects = Array.isArray(uiaSnap && uiaSnap.passwordRects) ? uiaSnap.passwordRects : [];
    const activeRect = (uiaSnap && uiaSnap.frame) || null;
    const activeDisplay = pickDisplayForRect(displays, activeRect) || pointerDisplay || displays[0] || null;

    let visualDiff = null;
    let nextLumaGrid = this.lastLumaGrid;
    if (includeVisualGrid && this.captureNativeGrid && activeDisplay) {
      const gridRes = await Promise.resolve(
        this.captureNativeGrid({ display: activeDisplay, passwordRects })
      ).catch(() => null);
      if (startStopGen !== this._stopGen || gen < this._inFlightGen) {
        this.statsData.staleDropped++;
        return startStopGen !== this._stopGen ? null : this.newest() || null;
      }
      const gridShield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };
      if (gridShield && gridShield.shielded) {
        return this._buildShieldedState({
          ts: this.now(),
          displays,
          topology,
          pointer,
          pointerDisplay,
          reason: gridShield.reason,
        });
      }
      if (gridRes && gridRes.ok && !gridRes.shielded && gridRes.lumaGrid) {
        visualDiff = diffLumaGrids(this.lastLumaGrid, gridRes.lumaGrid, activeDisplay);
        nextLumaGrid = gridRes.lumaGrid;
      }
    }

    const domElements =
      domSnap && domSnap.ok && !domSnap.shielded && Array.isArray(domSnap.elements) ? domSnap.elements : [];
    const foreground = uiaSnap
      ? {
          hwnd: Number(uiaSnap.hwnd) || 0,
          pid: Number(uiaSnap.pid) || 0,
          appName: String(uiaSnap.appName || ""),
          windowTitle: String(uiaSnap.windowTitle || ""),
          windowId: String(uiaSnap.windowId || ""),
          frame: activeRect,
          displayId: activeDisplay ? activeDisplay.id : null,
        }
      : null;

    const canonicalFingerprint = JSON.stringify({
      d: topology.signature,
      fg: foreground ? `${foreground.hwnd}:${foreground.appName}:${foreground.windowTitle}` : "",
      dom: domSnap && domSnap.stateId ? domSnap.stateId : "",
      uiaCount: uiaElements.length,
      uiaTop: uiaElements.slice(0, 16).map((e) => `${e.role}:${e.title}:${e.cx},${e.cy}:${e.enabled ? 1 : 0}`),
    });
    const stateId = crypto.createHash("sha256").update(canonicalFingerprint).digest("hex").slice(0, 16);

    let ocrSpans = [];
    let fetchedFreshOcr = false;
    if (includeOcr && this.fetchOcr && activeDisplay) {
      if (this.ocrCache.stateId === stateId && this.ocrCache.spans.length > 0 && (!visualDiff || visualDiff.unchanged)) {
        ocrSpans = this.ocrCache.spans;
      } else {
        const ocrRes = await Promise.resolve(this.fetchOcr({ display: activeDisplay })).catch(() => null);
        // CRITICAL (Upgrades 01 & 23): Recheck stop generation, in-flight generation, and Privacy Shield
        // AFTER awaited OCR before writing ocrCache or repopulating the observation ring!
        if (startStopGen !== this._stopGen || gen < this._inFlightGen) {
          this.statsData.staleDropped++;
          return startStopGen !== this._stopGen ? null : this.newest() || null;
        }
        const ocrShield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };
        if (ocrShield && ocrShield.shielded) {
          return this._buildShieldedState({
            ts: this.now(),
            displays,
            topology,
            pointer,
            pointerDisplay,
            reason: ocrShield.reason,
          });
        }
        if (ocrRes && ocrRes.ok && !ocrRes.shielded) {
          ocrSpans = Array.isArray(ocrRes.lines)
            ? ocrRes.lines
            : Array.isArray(ocrRes.matches)
              ? ocrRes.matches
              : [];
          this.ocrCache = { stateId, spans: ocrSpans, text: String(ocrRes.text || ""), at: this.now() };
          fetchedFreshOcr = true;
        }
      }
    } else if (this.ocrCache.stateId === stateId) {
      ocrSpans = this.ocrCache.spans;
    }

    // Commit UI diff & lumaGrid only AFTER all awaits and stop/privacy rechecks succeeded!
    const uiDiff = diffUiElements(this.lastElements, uiaElements);
    if (uiDiff.relocatedTargets.length) {
      this.statsData.relocationsDetected += uiDiff.relocatedTargets.length;
      for (const rel of uiDiff.relocatedTargets) {
        this.invalidatedTargetKeys.add(rel.key);
        if (rel.id) this.invalidatedTargetKeys.add(`id:${rel.id}`);
        if (rel.role || rel.title) {
          this.invalidatedTargetKeys.add(
            `uia:${String(rel.role || "").trim().toLowerCase()}:${String(rel.title || "").trim().toLowerCase()}`
          );
        }
      }
    }
    const movedSet = new Set(uiDiff.relocatedTargets.map((r) => r.key));
    for (const el of uiaElements) {
      const k = elementStableKey(el);
      if (k && !movedSet.has(k)) {
        this.invalidatedTargetKeys.delete(k);
        if (el.id) this.invalidatedTargetKeys.delete(`id:${el.id}`);
      }
    }
    this.lastElements = uiaElements;
    this.lastLumaGrid = nextLumaGrid;

    const prevObs = this.newest();
    const unchanged = Boolean(
      prevObs &&
        prevObs.stateId === stateId &&
        !uiDiff.changed &&
        (!visualDiff || visualDiff.unchanged)
    );

    this.statsData.observations++;
    if (unchanged) {
      this.statsData.unchangedDeduplicated++;
    }

    const awaitingTask = Boolean(this._activeTaskChecker && this._activeTaskChecker());
    this.cadence.recordObservation({ changed: !unchanged, awaitingTask });

    // Deduplicate unchanged observations while merging newly requested OCR, window, or DOM evidence!
    if (unchanged && prevObs) {
      prevObs.lastVerifiedAt = ts;
      prevObs.pointer = { x: pointer.x, y: pointer.y, displayId: pointerDisplay ? pointerDisplay.id : null };
      prevObs.cadence = this.cadence.status();
      prevObs.diff = { visual: visualDiff, ui: uiDiff, unchanged: true };
      prevObs.passwordRectsCount = passwordRects.length;
      prevObs._passwordRects = passwordRects;
      if (includeOcr && (fetchedFreshOcr || ((prevObs.ocrSpans || []).length === 0 && ocrSpans.length > 0))) {
        prevObs.ocrSpans = ocrSpans.slice(0, 80);
      }
      if (includeWindows && Array.isArray(winList) && (winList.length > 0 || !Array.isArray(prevObs.windows))) {
        prevObs.windows = winList;
      }
      if (includeDom && domElements.length > 0 && (!prevObs.domElements || prevObs.domElements.length === 0)) {
        prevObs.domElements = domElements.slice(0, 80);
        prevObs.domPage =
          domSnap && domSnap.ok
            ? { stateId: domSnap.stateId || "", title: domSnap.title || "", url: domSnap.url || "" }
            : prevObs.domPage;
      }
      return prevObs;
    }

    const state = {
      version: ++this.version,
      displayEpoch: this.displayEpoch,
      stateId,
      capturedAt: ts,
      lastVerifiedAt: ts,
      shielded: false,
      shieldReason: null,
      displays,
      topology,
      pointer: { x: pointer.x, y: pointer.y, displayId: pointerDisplay ? pointerDisplay.id : null },
      foreground,
      windows: Array.isArray(winList) ? winList : [],
      passwordRectsCount: passwordRects.length,
      _passwordRects: passwordRects,
      uiaElements: uiaElements.slice(0, 96),
      domElements: domElements.slice(0, 80),
      domPage: domSnap && domSnap.ok ? { stateId: domSnap.stateId || "", title: domSnap.title || "", url: domSnap.url || "" } : null,
      ocrSpans: ocrSpans.slice(0, 80),
      diff: { visual: visualDiff, ui: uiDiff, unchanged: false },
      relocatedTargets: uiDiff.relocatedTargets,
      cadence: this.cadence.status(),
    };

    this.ring.push(state);
    while (this.ring.length > this.maxRingSize) {
      this.ring.shift();
    }
    return state;
  }

  newest() {
    return this.ring.length ? this.ring[this.ring.length - 1] : null;
  }

  /**
   * Check whether a previously resolved target coordinate is still safe & fresh to click.
   */
  isTargetFresh(targetRef, { maxAgeMs = 4000 } = {}) {
    if (!targetRef) return { fresh: false, reason: "missing_target" };
    const latest = this.newest();
    if (!latest) return { fresh: false, reason: "no_observation" };
    if (latest.shielded) return { fresh: false, reason: "privacy_shielded" };
    if (targetRef.displayEpoch !== undefined && targetRef.displayEpoch !== this.displayEpoch) {
      return { fresh: false, reason: "display_topology_changed" };
    }
    if (targetRef.stateVersion !== undefined && targetRef.stateVersion < latest.version) {
      const key = targetRef.key || elementStableKey(targetRef);
      if (key && this.invalidatedTargetKeys.has(key)) {
        return { fresh: false, reason: "target_relocated" };
      }
      if (
        targetRef.hwnd &&
        latest.foreground &&
        latest.foreground.hwnd &&
        Number(targetRef.hwnd) !== Number(latest.foreground.hwnd)
      ) {
        return { fresh: false, reason: "foreground_window_changed" };
      }
      // Verify element still exists near expected coordinates if it came from UIA
      if (targetRef.source === "uia" && key) {
        const liveEl = latest.uiaElements.find((e) => elementStableKey(e) === key);
        if (!liveEl) return { fresh: false, reason: "target_disappeared" };
        if (
          typeof targetRef.cx === "number" &&
          typeof liveEl.cx === "number" &&
          Math.hypot(liveEl.cx - targetRef.cx, liveEl.cy - targetRef.cy) >= 6
        ) {
          return { fresh: false, reason: "target_relocated" };
        }
      }
    }
    const age = this.now() - (latest.lastVerifiedAt || latest.capturedAt || 0);
    if (age > maxAgeMs) return { fresh: false, reason: "observation_expired" };
    return { fresh: true, reason: null, version: latest.version, stateId: latest.stateId };
  }

  /**
   * Resolve a visible target locally from the newest semantic state (DOM -> UIA -> OCR)
   * without calling any AI vision model.
   */
  resolveVisibleTarget(query, state = this.newest()) {
    const q = String(query || "").trim();
    if (!q || !state || state.shielded) return { ok: false, reason: state && state.shielded ? "privacy_shielded" : "no_state" };

    const candidates = [];

    // 1. Browser DOM controls (when foreground is a browser or DOM elements are present)
    for (const el of state.domElements || []) {
      if (el.disabled) continue;
      const conf = scoreLabelMatch(el.name, q);
      if (conf >= 0.7) {
        candidates.push({
          source: "dom",
          tier: 1,
          confidence: conf,
          id: el.n,
          key: `dom:${el.role}:${String(el.name || "").toLowerCase()}`,
          role: el.role || el.tag || "control",
          title: el.name || "",
          rect: el.rect || null,
          pageStateId: state.domPage ? state.domPage.stateId : "",
          stateVersion: state.version,
          stateId: state.stateId,
          displayEpoch: state.displayEpoch,
        });
      }
    }

    // 2. Native Windows UIA controls
    for (const el of state.uiaElements || []) {
      if (el.enabled === false || el.isPassword) continue;
      const conf = scoreLabelMatch(el.title || el.text, q);
      if (conf >= 0.7) {
        candidates.push({
          source: "uia",
          tier: 2,
          confidence: conf,
          id: el.id || null,
          n: el.n,
          key: elementStableKey(el),
          role: el.role || "control",
          title: el.title || el.text || "",
          cx: el.cx,
          cy: el.cy,
          rect: { x: el.x, y: el.y, w: el.w, h: el.h },
          hwnd: state.foreground ? state.foreground.hwnd : 0,
          windowId: state.foreground ? state.foreground.windowId : "",
          stateVersion: state.version,
          stateId: state.stateId,
          displayEpoch: state.displayEpoch,
        });
      }
    }

    // 3. WinRT OCR spans
    for (const span of state.ocrSpans || []) {
      const txt = span.text || "";
      const conf = scoreLabelMatch(txt, q);
      if (conf >= 0.7) {
        const cx = Number.isFinite(span.cx) ? span.cx : Math.round(Number(span.x || 0) + Number(span.w || 0) / 2);
        const cy = Number.isFinite(span.cy) ? span.cy : Math.round(Number(span.y || 0) + Number(span.h || 0) / 2);
        candidates.push({
          source: "ocr",
          tier: 3,
          confidence: Number((conf * 0.92).toFixed(3)),
          key: `ocr:${txt.toLowerCase()}`,
          role: "ocr_text",
          title: txt,
          cx,
          cy,
          rect: { x: Number(span.x || 0), y: Number(span.y || 0), w: Number(span.w || 0), h: Number(span.h || 0) },
          hwnd: state.foreground ? state.foreground.hwnd : 0,
          stateVersion: state.version,
          stateId: state.stateId,
          displayEpoch: state.displayEpoch,
        });
      }
    }

    if (!candidates.length) {
      return { ok: false, reason: "not_found", candidates: [] };
    }

    candidates.sort((a, b) => (a.tier !== b.tier ? a.tier - b.tier : b.confidence - a.confidence));
    const top = candidates[0];
    const sameTierTies = candidates.filter((c) => c.tier === top.tier && Math.abs(c.confidence - top.confidence) < 0.03);
    return {
      ok: true,
      ambiguous: sameTierTies.length > 1,
      target: top,
      candidates: candidates.slice(0, 8),
    };
  }

  /**
   * Capture a privacy-masked Region-of-Interest crop around `targetRect` (Upgrade 04).
   * Never captures a full monitor when a target crop suffices; fails closed when shielded.
   */
  async captureTargetRoi(targetRect, { padding = 48, quality = 75, passwordRects = null } = {}) {
    const startStopGen = this._stopGen;
    const shield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };
    if (shield && shield.shielded) {
      this._wipeCaches();
      return { ok: false, shielded: true, reason: shield.reason || "Privacy Shield active", jpegBase64: null };
    }
    if (!this.captureNativeRoi) {
      return { ok: false, error: "roi_capture_unavailable" };
    }
    const displays = this.getDisplays() || [];
    const disp = pickDisplayForRect(displays, targetRect) || displays[0];
    if (!disp) return { ok: false, error: "no_display" };
    const roi = clampRoiToDisplay(targetRect, disp, { padding });
    if (!roi) return { ok: false, error: "invalid_roi" };

    const latest = this.newest();
    const pwdRects = Array.isArray(passwordRects)
      ? passwordRects
      : (latest && latest._passwordRects) || [];

    const res = await this.captureNativeRoi({
      x: roi.x,
      y: roi.y,
      w: roi.w,
      h: roi.h,
      outW: roi.w,
      outH: roi.h,
      quality,
      passwordRects: pwdRects,
    });
    if (startStopGen !== this._stopGen) {
      return { ok: false, cancelled: true, error: "session_stopped", jpegBase64: null };
    }
    const postShield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };
    if (postShield && postShield.shielded) {
      this._wipeCaches();
      return { ok: false, shielded: true, reason: postShield.reason || "Privacy Shield active", jpegBase64: null };
    }
    if (res && res.ok) {
      this.statsData.roiCaptures++;
    }
    return {
      ...(res || { ok: false, error: "roi_capture_failed" }),
      isRoi: true,
      roi,
      fullDisplayArea: disp.screenWidth * disp.screenHeight,
      roiArea: roi.w * roi.h,
      pixelReductionPct: Math.max(
        0,
        Math.round((1 - (roi.w * roi.h) / Math.max(1, disp.screenWidth * disp.screenHeight)) * 100)
      ),
    };
  }

  /**
   * Start session-scoped continuous local observation ONLY for an authorized active task
   * (0 cloud requests, adaptive cadence, immediate stop once task finishes or shield activates).
   */
  startSession({ isActiveTask = () => true, includeVisualGrid = true } = {}) {
    const shield = this.getShieldState ? this.getShieldState() : { shielded: false, reason: null };
    const activeNow = typeof isActiveTask === "function" ? Boolean(isActiveTask()) : Boolean(isActiveTask);
    if (!activeNow || (shield && shield.shielded)) {
      this.stopSession();
      return this.status();
    }
    this._activeTaskChecker = isActiveTask;
    this.cadence.notifySessionStart();
    this._scheduleNext(includeVisualGrid);
    return this.status();
  }

  notifyActionVerification({ includeVisualGrid = true } = {}) {
    if (this._activeTaskChecker && !this._activeTaskChecker()) {
      this.stopSession();
      return;
    }
    this.cadence.notifyActionAwaitingVerify(3);
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._scheduleNext(includeVisualGrid);
  }

  _scheduleNext(includeVisualGrid = true) {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._activeTaskChecker && !this._activeTaskChecker()) {
      this.stopSession();
      return;
    }
    const ms = this.cadence.currentIntervalMs();
    if (ms <= 0) return;
    this._timer = setTimeout(async () => {
      this._timer = null;
      if (!this.cadence.sessionActive) return;
      if (this._activeTaskChecker && !this._activeTaskChecker()) {
        this.stopSession();
        return;
      }
      const shield = this.getShieldState ? this.getShieldState() : null;
      if (shield && shield.shielded) {
        this.stopSession();
        return;
      }
      try {
        await this.observe({ includeVisualGrid, includeDom: true, includeOcr: false });
      } catch {}
      if (!this.cadence.sessionActive) return;
      if (this._activeTaskChecker && !this._activeTaskChecker()) {
        this.stopSession();
        return;
      }
      if (this.cadence.currentIntervalMs() > 0) {
        this._scheduleNext(includeVisualGrid);
      }
    }, ms);
    if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
  }

  /**
   * Deterministically stop local observation and release all timers, frame/grid, UIA, DOM, OCR, and target buffers.
   */
  stopSession() {
    this._stopGen++;
    this._inFlightGen++;
    this.cadence.suspend();
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._activeTaskChecker = null;
    this._wipeCaches();
  }

  status() {
    const latest = this.newest();
    return {
      version: this.version,
      displayEpoch: this.displayEpoch,
      cadence: this.cadence.status(),
      ringDepth: this.ring.length,
      latestStateId: latest ? latest.stateId : null,
      shielded: latest ? Boolean(latest.shielded) : false,
      stats: { ...this.statsData },
    };
  }
}

module.exports = {
  GRID_COLS,
  GRID_ROWS,
  GRID_LEN,
  CADENCE_INTERVALS_MS,
  AdaptiveCadenceController,
  SemanticPerceptionEngine,
  computeLumaGridFromBgra,
  decodeLumaGrid,
  diffLumaGrids,
  diffUiElements,
  elementStableKey,
};
