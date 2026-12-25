"use strict";

/**
 * Persistent client for our compiled 64-bit native Windows UIA helper (`skyfall-uia.exe`).
 * Eliminates opensky's ~1s per-check PowerShell Add-Type spawn penalty and provides:
 *  - Cached UIA foreground/target element tables (#1..#N)
 *  - Password bounding rects (`passwordRects`) for fail-closed pixel blackout pre-JPEG
 *  - Focused element opaque hash + `isPassword` flag for TOCTOU guards
 *  - Direct Background-mode UIA Invoke/Toggle/Select/Value actions without moving cursor
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { resolveUiaExe } = require("./runtime-paths");

class UiaClient {
  constructor(exePath) {
    this.exePath = exePath || resolveUiaExe();
    this.proc = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    this.consecutiveTimeouts = 0;
    this.restartCount = 0;
    this.onRestart = null;
  }

  _resetProc(reason = "skyfall-uia helper exited") {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
    if (this.rl) {
      try { this.rl.close(); } catch {}
      this.rl = null;
    }
    const oldProc = this.proc;
    this.proc = null;
    if (oldProc && !oldProc.killed && oldProc.exitCode === null) {
      try { oldProc.kill(); } catch {}
    }
  }

  _ensureStarted() {
    if (this.closed) throw new Error("UiaClient is closed");
    if (this.proc && !this.proc.killed && this.proc.exitCode === null) return;
    if (!fs.existsSync(this.exePath)) {
      throw new Error(`Native UIA helper missing at ${this.exePath}; run native/skyfall-uia/build.ps1`);
    }
    // Strip all *_API_KEY env vars so helper never inherits model credentials.
    const cleanEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
    }
    const child = spawn(this.exePath, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: cleanEnv,
    });
    this.proc = child;
    this.consecutiveTimeouts = 0;
    // Drain stderr safely so pipe buffers never stall the native helper.
    if (child.stderr) {
      child.stderr.on("data", () => {});
      child.stderr.on("error", () => {});
    }
    if (child.stdin) {
      child.stdin.on("error", () => {
        if (this.proc === child) this._resetProc("skyfall-uia stdin error");
      });
    }
    child.on("error", (err) => {
      if (this.proc === child) this._resetProc(`skyfall-uia spawn error: ${(err && err.message) || err}`);
    });
    this.rl = readline.createInterface({ input: child.stdout });
    this.rl.on("line", (line) => this._onLine(line));
    child.on("exit", () => {
      if (this.proc === child) {
        this._resetProc("skyfall-uia helper exited");
      }
    });
  }

  _onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    this.consecutiveTimeouts = 0;
    const id = msg.id;
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(msg);
  }

  request(op, payload = {}, timeoutMs = 1200) {
    this._ensureStarted();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.consecutiveTimeouts++;
        // Self-heal automatically if a hung third-party window stalls the helper twice in a row.
        if (this.consecutiveTimeouts >= 2 && !this.closed) {
          this.restartCount++;
          const count = this.restartCount;
          this._resetProc(`skyfall-uia auto-restarted after ${this.consecutiveTimeouts} timeouts`);
          if (typeof this.onRestart === "function") {
            try { this.onRestart({ reason: "timeout_recovery", restartCount: count, op }); } catch {}
          }
        }
        reject(new Error(`skyfall-uia ${op} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(JSON.stringify({ id, op, ...payload }) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        this._resetProc("skyfall-uia write failed");
        reject(err);
      }
    });
  }

  stats() {
    return {
      running: Boolean(this.proc && !this.proc.killed && this.proc.exitCode === null),
      pendingCount: this.pending.size,
      consecutiveTimeouts: this.consecutiveTimeouts,
      restartCount: this.restartCount,
    };
  }

  ping() {
    return this.request("ping", {}, 5000);
  }

  windows({ selfPid = process.pid, includeMinimized = false, maxWindows } = {}) {
    const payload = { selfPid };
    if (includeMinimized) payload.includeMinimized = true;
    if (maxWindows !== undefined && maxWindows !== null) payload.maxWindows = Number(maxWindows);
    return this.request("windows", payload, 1200);
  }

  windowState({ hwnd, expectedPid = 0, expectedWindowId = "", selfPid = process.pid } = {}) {
    const parsedHwnd = Number(hwnd);
    if (!Number.isSafeInteger(parsedHwnd) || parsedHwnd <= 0) {
      return Promise.resolve({ ok: false, querySucceeded: false, error: "invalid_hwnd" });
    }
    const payload = { hwnd: parsedHwnd, selfPid };
    if (expectedPid) payload.expectedPid = Number(expectedPid);
    if (expectedWindowId) payload.expectedWindowId = String(expectedWindowId);
    return this.request("window_state", payload, 1000);
  }

  focusApp({ query = "", hwnd = 0, selfPid = process.pid } = {}) {
    const payload = { query: String(query || ""), selfPid };
    if (hwnd) payload.hwnd = Number(hwnd);
    return this.request("focus_app", payload, 1500);
  }

  closeWindow({ hwnd, selfPid = process.pid } = {}) {
    return this.request("close_window", { hwnd: Number(hwnd) || 0, selfPid }, 1200);
  }

  minimizeWindow({ hwnd, selfPid = process.pid } = {}) {
    return this.request("minimize_window", { hwnd: Number(hwnd) || 0, selfPid }, 1200);
  }

  maximizeWindow({ hwnd, selfPid = process.pid } = {}) {
    return this.request("maximize_window", { hwnd: Number(hwnd) || 0, selfPid }, 1200);
  }

  restoreWindow({ hwnd, selfPid = process.pid } = {}) {
    return this.request("restore_window", { hwnd: Number(hwnd) || 0, selfPid }, 1200);
  }

  atCursor({ action = "inspect", text = "", x, y, selfPid = process.pid } = {}) {
    const payload = { action: String(action || "inspect"), text: String(text || ""), selfPid };
    if (x !== undefined && x !== null && y !== undefined && y !== null) {
      payload.x = Math.round(Number(x));
      payload.y = Math.round(Number(y));
    }
    return this.request("at_cursor", payload, 1500);
  }

  moveWindow({ hwnd, x, y, w, h, activate = false } = {}) {
    return this.request(
      "move_window",
      {
        hwnd: Number(hwnd) || 0,
        x: Math.round(Number(x) || 0),
        y: Math.round(Number(y) || 0),
        w: Math.round(Number(w) || 0),
        h: Math.round(Number(h) || 0),
        activate: Boolean(activate),
      },
      1200
    );
  }

  browserTabs({ browser = "", hwnd = 0, selfPid = process.pid } = {}) {
    const payload = { browser: String(browser || ""), selfPid };
    if (hwnd) payload.hwnd = Number(hwnd);
    return this.request("browser_tabs", payload, 2500);
  }

  closeBrowserTabs({ keepFirst, index, indices, activeOnly, query, browser = "", hwnd = 0, selfPid = process.pid } = {}) {
    const payload = { browser: String(browser || ""), selfPid };
    if (hwnd) payload.hwnd = Number(hwnd);
    if (keepFirst !== undefined && keepFirst !== null) payload.keepFirst = Number(keepFirst);
    if (index !== undefined && index !== null) payload.index = Number(index);
    if (Array.isArray(indices) && indices.length) payload.indices = indices.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
    if (activeOnly !== undefined && activeOnly !== null) payload.activeOnly = Boolean(activeOnly);
    if (query) payload.query = String(query);
    return this.request("close_browser_tabs", payload, 4000);
  }

  selectBrowserTab({ index, query, browser = "", hwnd = 0, selfPid = process.pid } = {}) {
    const payload = { browser: String(browser || ""), selfPid };
    if (hwnd) payload.hwnd = Number(hwnd);
    if (index !== undefined && index !== null) payload.index = Number(index);
    if (query) payload.query = String(query);
    return this.request("select_browser_tab", payload, 2500);
  }

  snapshot({ selfPid = process.pid, targetPid = 0, targetHwnd = 0, maxElements = 96 } = {}) {
    const payload = { selfPid, targetPid, maxElements };
    if (targetHwnd) payload.targetHwnd = Number(targetHwnd);
    return this.request("snapshot", payload, 3200);
  }

  find({ query, role = "", hwnd = 0, windowId = "" } = {}) {
    const payload = { query: String(query || ""), role: String(role || "") };
    if (hwnd) payload.targetHwnd = Number(hwnd);
    if (windowId) payload.windowId = String(windowId);
    return this.request("find", payload, 1200);
  }

  ocr({ jpegBase64, query = "", originX = 0, originY = 0, screenWidth = 0, screenHeight = 0 } = {}) {
    return this.request(
      "ocr",
      {
        jpegBase64: String(jpegBase64 || ""),
        query: String(query || ""),
        originX: Math.round(Number(originX) || 0),
        originY: Math.round(Number(originY) || 0),
        screenWidth: Math.round(Number(screenWidth) || 0),
        screenHeight: Math.round(Number(screenHeight) || 0),
      },
      4500
    );
  }

  privacyScan({ selfPid = process.pid, targetPid = 0 } = {}) {
    return this.request("privacy_scan", { selfPid, targetPid: Number(targetPid) || 0 }, 1500);
  }

  capture({
    x = 0,
    y = 0,
    w = 0,
    h = 0,
    outW = 0,
    outH = 0,
    quality = 75,
    passwordRects = [],
    privateFrame = null,
    skipJpeg = false,
    includeGrid = true,
  } = {}) {
    const payload = {
      x: Math.round(Number(x) || 0),
      y: Math.round(Number(y) || 0),
      w: Math.round(Number(w) || 0),
      h: Math.round(Number(h) || 0),
      outW: Math.round(Number(outW) || 0),
      outH: Math.round(Number(outH) || 0),
      quality: Math.max(30, Math.min(95, Math.round(Number(quality) || 75))),
      includeGrid: includeGrid !== false,
    };
    if (skipJpeg) payload.skipJpeg = true;
    if (Array.isArray(passwordRects) && passwordRects.length) {
      payload.passwordRects = passwordRects;
    }
    if (privateFrame && typeof privateFrame === "object") {
      payload.privateFrame = privateFrame;
    }
    return this.request("capture", payload, 1500);
  }

  focused({ selfPid = process.pid } = {}) {
    return this.request("focused", { selfPid }, 800);
  }

  setFocusedValue({ text = "", expectedHwnd = 0, expectedId = "", selfPid = process.pid } = {}) {
    const payload = {
      text: String(text ?? ""),
      selfPid,
    };
    if (expectedHwnd) payload.expectedHwnd = Number(expectedHwnd);
    if (expectedId) payload.expectedId = String(expectedId);
    return this.request("set_focused_value", payload, 1200);
  }

  takeover(modeOrOpts = {}) {
    const opts = typeof modeOrOpts === "string" ? { mode: modeOrOpts } : modeOrOpts || {};
    const mode = String(opts.mode || "probe");
    const payload = { mode };
    if (mode === "classify_flags") {
      payload.kbdFlags = Number(opts.kbdFlags) || 0;
      payload.mouseFlags = Number(opts.mouseFlags) || 0;
      payload.extraInfo = Number(opts.extraInfo) || 0;
    }
    return this.request("takeover", payload, 800);
  }

  hit({ selfPid = process.pid, x, y }) {
    return this.request("hit", { selfPid, x: Math.round(x), y: Math.round(y) }, 800);
  }

  act({ n, action, text = "", windowId = "" }) {
    return this.request("act", { n, action, text, windowId }, 1500);
  }

  close() {
    this.closed = true;
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error("UiaClient closed"));
    }
    this.pending.clear();
    if (this.proc) {
      try {
        this.proc.stdin.end();
      } catch {}
      const p = this.proc;
      setTimeout(() => {
        try {
          if (p.exitCode === null) p.kill();
        } catch {}
      }, 300);
      this.proc = null;
    }
  }
}

module.exports = { UiaClient };
