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
    this.proc = spawn(this.exePath, [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: cleanEnv,
    });
    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on("line", (line) => this._onLine(line));
    this.proc.on("exit", () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("skyfall-uia helper exited"));
      }
      this.pending.clear();
      this.proc = null;
      this.rl = null;
    });
  }

  _onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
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
        reject(new Error(`skyfall-uia ${op} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.proc.stdin.write(JSON.stringify({ id, op, ...payload }) + "\n");
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  ping() {
    return this.request("ping", {}, 5000);
  }

  windows({ selfPid = process.pid } = {}) {
    return this.request("windows", { selfPid }, 1200);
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

  snapshot({ selfPid = process.pid, targetPid = 0, maxElements = 96 } = {}) {
    return this.request("snapshot", { selfPid, targetPid, maxElements }, 1800);
  }

  find({ query, role = "" }) {
    return this.request("find", { query: String(query || ""), role: String(role || "") }, 1200);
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

  focused({ selfPid = process.pid } = {}) {
    return this.request("focused", { selfPid }, 800);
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
