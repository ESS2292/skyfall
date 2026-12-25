"use strict";

/**
 * Skyfall Windows Command Executor.
 * Handles all 4 modes (dry-run, background, drive, guide), Guide/Draw overlay commands,
 * #N native UIA zero-mouse actions, dual-cursor ClipCursor borrowing, TOCTOU verification,
 * clipboard image copy, and safe allowlisted app/folder/URL opening.
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { intersectsPasswordRect, verifyBeforeAct } = require("./guard");
const { BUILTIN_WIN_APPS, KNOWN_FOLDERS } = require("./customer-intents");
const { splitIntoIncrementalChunks } = require("./text-composer");

const DRAW_VERBS = new Set([
  "point",
  "box",
  "highlight",
  "circle",
  "ellipse",
  "line",
  "arrow",
  "stroke",
  "step",
  "label",
  "card",
  "text",
  "pen",
  "marker",
  "erase",
  "clear",
  "answer",
]);

const ALLOWED_WIN_APPS = {
  notepad: ["notepad.exe"],
  calculator: ["calc.exe"],
  calc: ["calc.exe"],
  explorer: ["explorer.exe"],
  files: ["explorer.exe"],
  chrome: ["cmd.exe", "/c", "start", "", "chrome"],
  "google chrome": ["cmd.exe", "/c", "start", "", "chrome"],
  edge: ["cmd.exe", "/c", "start", "", "msedge"],
  "microsoft edge": ["cmd.exe", "/c", "start", "", "msedge"],
  browser: ["cmd.exe", "/c", "start", "", "msedge"],
  code: ["cmd.exe", "/c", "start", "", "code"],
  "vs code": ["cmd.exe", "/c", "start", "", "code"],
  vscode: ["cmd.exe", "/c", "start", "", "code"],
  paint: ["mspaint.exe"],
  settings: ["cmd.exe", "/c", "start", "", "ms-settings:"],
};

const ALLOWED_FOLDERS = {
  downloads: () => path.join(os.homedir(), "Downloads"),
  documents: () => path.join(os.homedir(), "Documents"),
  desktop: () => path.join(os.homedir(), "Desktop"),
  pictures: () => path.join(os.homedir(), "Pictures"),
  videos: () => path.join(os.homedir(), "Videos"),
};

/**
 * Tokenize a Freefall command line respecting double-quoted strings with backslash escapes.
 */
function tokenizeLine(line) {
  const tokens = [];
  const s = String(line || "").trim();
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '"') {
      i++;
      let val = "";
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\" && i + 1 < s.length) {
          i++;
          const esc = s[i];
          if (esc === "n") val += "\n";
          else if (esc === "t") val += "\t";
          else val += esc;
        } else {
          val += s[i];
        }
        i++;
      }
      if (i < s.length && s[i] === '"') i++;
      tokens.push({ quoted: true, value: val });
    } else {
      let start = i;
      while (i < s.length && !/\s/.test(s[i])) i++;
      tokens.push({ quoted: false, value: s.slice(start, i) });
    }
  }
  return tokens;
}

function parseElementIndex(tok) {
  if (!tok || tok.quoted) return null;
  const m = /^#(\d+)$/.exec(tok.value);
  return m ? Number(m[1]) : null;
}

function parseNum(tok, fallback = 0) {
  if (!tok) return fallback;
  const n = Number(tok.value);
  return Number.isFinite(n) ? n : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapFrameToScreen(fx, fy, frameMapping) {
  if (!frameMapping || !frameMapping.frameWidth || !frameMapping.frameHeight) {
    return { x: Math.round(fx), y: Math.round(fy) };
  }
  const sx = frameMapping.originX + ((fx + 0.5) / frameMapping.frameWidth) * frameMapping.screenWidth;
  const sy = frameMapping.originY + ((fy + 0.5) / frameMapping.frameHeight) * frameMapping.screenHeight;
  return { x: Math.round(sx), y: Math.round(sy) };
}

function parseDrawOptions(tokens, startIdx) {
  const opts = { id: null, color: null, keep: false, width: null, speed: null, straight: false, label: null };
  for (let i = startIdx; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.quoted) {
      opts.label = t.value;
      continue;
    }
    const v = t.value;
    if (v.startsWith("@")) opts.id = v.slice(1);
    else if (v === "keep") opts.keep = true;
    else if (v === "straight") opts.straight = true;
    else if (v.startsWith("color=")) opts.color = v.slice(6);
    else if (v.startsWith("width=")) opts.width = Number(v.slice(6)) || null;
    else if (v.startsWith("speed=")) opts.speed = v.slice(6);
    else if (/^(red|orange|yellow|green|mint|teal|cyan|blue|indigo|purple|pink|brown|gray|white|black|#[0-9a-fA-F]{6,8})$/.test(v)) {
      opts.color = v;
    }
  }
  return opts;
}

class CommandExecutor {
  constructor({ win32, uiaClient, overlaySink, clipboard, shell, clockNow, selfPid = process.pid } = {}) {
    this.win32 = win32;
    this.uiaClient = uiaClient;
    this.overlaySink = overlaySink || (() => {});
    this.clipboard = clipboard || null;
    this.shell = shell || null;
    this.clockNow = clockNow || (() => Date.now() / 1000);
    this.selfPid = selfPid;
    this.aborted = false;
    this._activeTokens = new Set();
    this.lastFrameMapping = null;
    this.lastElements = [];
    this.lastWindowId = "";
    this.lastPasswordRects = [];
  }

  _createScopedToken(externalToken = null) {
    const scoped = {
      cancelled: Boolean(externalToken && externalToken.cancelled),
      reason: (externalToken && externalToken.reason) || null,
      cancel(r = "aborted") {
        if (scoped.cancelled) return;
        scoped.cancelled = true;
        scoped.reason = String(r || "aborted");
      },
    };
    let unsub = null;
    if (externalToken && !externalToken.cancelled && typeof externalToken.onCancel === "function") {
      unsub = externalToken.onCancel((r) => scoped.cancel(r || "cancelled"));
    }
    this._activeTokens.add(scoped);
    return {
      token: scoped,
      dispose: () => {
        this._activeTokens.delete(scoped);
        if (typeof unsub === "function") {
          try {
            unsub();
          } catch {}
        }
      },
    };
  }

  setContext({ frameMapping, elements, windowId, passwordRects }) {
    if (frameMapping) this.lastFrameMapping = frameMapping;
    if (elements) this.lastElements = elements;
    if (windowId !== undefined) this.lastWindowId = windowId;
    if (passwordRects) this.lastPasswordRects = passwordRects;
  }

  abort(reason = "aborted") {
    this.aborted = true;
    for (const tok of Array.from(this._activeTokens)) {
      try {
        tok.cancel(reason);
      } catch {}
    }
    this._activeTokens.clear();
    if (this.win32 && typeof this.win32.releaseAll === "function") {
      return this.win32.releaseAll();
    }
    const unavailable = [];
    const cleanup = {
      ok: false,
      status: "adapter_unavailable",
      error: "win32_unavailable",
      released: [],
      alreadyReleased: [],
      failed: [],
      remaining: [],
      retryAttempts: 0,
    };
    Object.defineProperties(unavailable, {
      ok: { value: false, enumerable: false, configurable: true },
      status: { value: "adapter_unavailable", enumerable: false, configurable: true },
      alreadyReleased: { value: [], enumerable: false, configurable: true },
      failed: { value: [], enumerable: false, configurable: true },
      remaining: { value: [], enumerable: false, configurable: true },
      retryAttempts: { value: 0, enumerable: false, configurable: true },
      cleanup: { value: cleanup, enumerable: false, configurable: true },
    });
    return unavailable;
  }

  resetAbort() {
    this.aborted = false;
  }

  _elementByNumber(n) {
    return this.lastElements.find((e) => e.n === n) || null;
  }

  async executeBatch(cmds, sessionMode, opts = {}) {
    const { token: batchToken, dispose } = this._createScopedToken(opts && opts.token ? opts.token : null);
    const ownerId = (opts && opts.ownerId) || null;
    const results = [];
    try {
      for (const cmd of cmds) {
        if (batchToken.cancelled) {
          results.push({ cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "aborted" });
          continue;
        }
        const mode = cmd.mode || sessionMode || "dry-run";
        const res = await this.executeOne(cmd, mode, { token: batchToken, ownerId });
        results.push(res);
        if (!res.ok) break;
      }
      return results;
    } finally {
      dispose();
    }
  }

  async executeOne(cmd, mode, opts = {}) {
    const { token: opToken, dispose } = this._createScopedToken(opts && opts.token ? opts.token : null);
    const ownerId = (opts && opts.ownerId) || null;
    const isCancelled = () => Boolean(opToken.cancelled);
    try {
      const at = this.clockNow();
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at, error: "cancelled" };
      }
      const tokens = tokenizeLine(cmd.line);
      if (!tokens.length) {
        return { cmd_id: cmd.cmd_id, ok: false, at, error: "bad_command" };
      }
      const verb = tokens[0].value.toLowerCase();

      // 1) Guide / Draw commands work in EVERY mode (including Guide) and never inject OS input.
      if (DRAW_VERBS.has(verb)) {
        return this._handleDraw(cmd, verb, tokens);
      }

      // 2) Non-acting utility commands
      if (verb === "wait") {
        const ms = Math.max(0, Math.min(10000, parseNum(tokens[1], 300)));
        await sleep(ms);
        return {
          cmd_id: cmd.cmd_id,
          ok: !isCancelled(),
          ...(isCancelled() ? { error: "cancelled" } : {}),
          at: this.clockNow(),
          observed: { via: "noop" },
        };
      }

      if (verb === "copy" && cmd.image && cmd.image.png && this.clipboard) {
        try {
          const { nativeImage } = require("electron");
          const img = nativeImage.createFromBuffer(Buffer.from(cmd.image.png, "base64"));
          this.clipboard.writeImage(img);
          return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "noop" } };
        } catch (err) {
          return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: String(err.message || "copy_failed") };
        }
      }

      // 3) Hard mode gates: Guide NEVER acts; Dry-run only visualizes on overlay.
      if (mode === "guide") {
        return { cmd_id: cmd.cmd_id, ok: false, at, error: "bad_command" };
      }

      if (mode === "dry-run") {
        const pt = this._resolveVisualPoint(cmd, verb, tokens);
        if (pt) {
          this.overlaySink({ kind: "cursor", state: "working", x: pt.x, y: pt.y, ripple: true, label: cmd.line });
        }
        return {
          cmd_id: cmd.cmd_id,
          ok: true,
          at: this.clockNow(),
          observed: { via: "dry-run", planned: [cmd.line] },
        };
      }

      // 4) Live execution (`background` or `drive`)
      try {
        const out = await this._executeLive(cmd, verb, tokens, mode, { token: opToken, ownerId, isCancelled });
        if (isCancelled() && this.win32) {
          let rel = null;
          try {
            if (ownerId && typeof this.win32.releaseOwnedBy === "function") {
              rel = this.win32.releaseOwnedBy(ownerId);
            } else if (typeof this.win32.heldNames === "function" && this.win32.heldNames().length > 0 && typeof this.win32.releaseAll === "function") {
              rel = this.win32.releaseAll();
            }
          } catch {}
          if (rel && rel.ok === false) {
            return {
              ...out,
              ok: false,
              error: "input_release_failed",
              cleanup: rel.cleanup || rel || null,
            };
          }
        }
        return out;
      } catch (err) {
        // Upgrade 17 invariant: guarantee held keys and mouse buttons are released on failure.
        let cleanup = (err && err.cleanup) || null;
        if (this.win32) {
          const needsRetry =
            !cleanup ||
            (typeof this.win32.heldNames === "function" && this.win32.heldNames().length > 0);
          if (needsRetry) {
            try {
              const rel =
                ownerId && typeof this.win32.releaseOwnedBy === "function"
                  ? this.win32.releaseOwnedBy(ownerId)
                  : typeof this.win32.releaseAll === "function"
                    ? this.win32.releaseAll()
                    : null;
              cleanup = (rel && rel.cleanup) || rel || cleanup;
            } catch {}
          }
        }
        return {
          cmd_id: cmd.cmd_id,
          ok: false,
          at: this.clockNow(),
          error: String(err && err.message ? err.message : "execution_failed"),
          ...(cleanup ? { cleanup, releaseFailed: cleanup.ok === false } : {}),
        };
      }
    } finally {
      dispose();
    }
  }

  _resolveVisualPoint(cmd, verb, tokens) {
    const elemIdx = parseElementIndex(tokens[1]);
    if (elemIdx !== null) {
      const el = this._elementByNumber(elemIdx);
      if (el) return { x: el.cx, y: el.cy };
    }
    if (cmd.target && typeof cmd.target.x === "number" && typeof cmd.target.y === "number") {
      return mapFrameToScreen(cmd.target.x, cmd.target.y, this.lastFrameMapping);
    }
    if (["move", "hover", "click", "double", "scroll", "drag"].includes(verb) && tokens.length >= 3) {
      return mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
    }
    return null;
  }

  _handleDraw(cmd, verb, tokens) {
    const at = this.clockNow();
    if (verb === "clear") {
      this.overlaySink({ kind: "draw", op: "clear" });
      return { cmd_id: cmd.cmd_id, ok: true, at, observed: { via: "overlay" } };
    }
    if (verb === "erase") {
      const target = tokens[1] ? tokens[1].value : "";
      if (target.startsWith("@")) {
        this.overlaySink({ kind: "draw", op: "erase", id: target.slice(1) });
      } else if (tokens.length >= 5) {
        const p1 = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
        const p2 = mapFrameToScreen(
          parseNum(tokens[1]) + parseNum(tokens[3]),
          parseNum(tokens[2]) + parseNum(tokens[4]),
          this.lastFrameMapping
        );
        this.overlaySink({
          kind: "draw",
          op: "erase_rect",
          rect: { x: p1.x, y: p1.y, w: p2.x - p1.x, h: p2.y - p1.y },
        });
      }
      return { cmd_id: cmd.cmd_id, ok: true, at, observed: { via: "overlay" } };
    }

    let drawObj = { kind: "draw", op: verb };
    const elemIdx = parseElementIndex(tokens[1]);
    let checkRect = null;

    if (verb === "answer") {
      const textTok = tokens.find((t) => t.quoted);
      drawObj.text = textTok ? textTok.value.slice(0, 4000) : "";
      if (elemIdx !== null) {
        const el = this._elementByNumber(elemIdx);
        if (el) drawObj.rect = { x: el.x, y: el.y, w: el.w, h: el.h };
      } else if (tokens.length >= 4 && !tokens[1].quoted && !tokens[2].quoted) {
        const p = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
        drawObj.x = p.x;
        drawObj.y = p.y;
      }
      Object.assign(drawObj, parseDrawOptions(tokens, 1));
    } else if (elemIdx !== null) {
      const el = this._elementByNumber(elemIdx);
      if (!el) return { cmd_id: cmd.cmd_id, ok: false, at, error: "stale_target" };
      drawObj.rect = { x: el.x, y: el.y, w: el.w, h: el.h };
      drawObj.x = el.cx;
      drawObj.y = el.cy;
      checkRect = drawObj.rect;
      Object.assign(drawObj, parseDrawOptions(tokens, 2));
    } else if (verb === "box" || verb === "highlight" || verb === "ellipse") {
      const p1 = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      const p2 = mapFrameToScreen(
        parseNum(tokens[1]) + parseNum(tokens[3]),
        parseNum(tokens[2]) + parseNum(tokens[4]),
        this.lastFrameMapping
      );
      drawObj.rect = { x: p1.x, y: p1.y, w: Math.max(4, p2.x - p1.x), h: Math.max(4, p2.y - p1.y) };
      checkRect = drawObj.rect;
      Object.assign(drawObj, parseDrawOptions(tokens, 5));
    } else if (verb === "circle") {
      const c = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      const r = Math.max(8, parseNum(tokens[3], 24));
      drawObj.x = c.x;
      drawObj.y = c.y;
      drawObj.r = r;
      checkRect = { x: c.x - r, y: c.y - r, w: r * 2, h: r * 2 };
      Object.assign(drawObj, parseDrawOptions(tokens, 4));
    } else if (verb === "arrow" || verb === "line") {
      const p1 = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      const p2 = mapFrameToScreen(parseNum(tokens[3]), parseNum(tokens[4]), this.lastFrameMapping);
      drawObj.x1 = p1.x;
      drawObj.y1 = p1.y;
      drawObj.x2 = p2.x;
      drawObj.y2 = p2.y;
      checkRect = {
        x: Math.min(p1.x, p2.x),
        y: Math.min(p1.y, p2.y),
        w: Math.max(4, Math.abs(p2.x - p1.x)),
        h: Math.max(4, Math.abs(p2.y - p1.y)),
      };
      Object.assign(drawObj, parseDrawOptions(tokens, 5));
    } else if (verb === "step") {
      drawObj.stepNumber = parseNum(tokens[1], 1);
      const el2 = parseElementIndex(tokens[2]);
      if (el2 !== null) {
        const el = this._elementByNumber(el2);
        if (!el) return { cmd_id: cmd.cmd_id, ok: false, at, error: "stale_target" };
        drawObj.x = el.cx;
        drawObj.y = el.cy;
        Object.assign(drawObj, parseDrawOptions(tokens, 3));
      } else {
        const p = mapFrameToScreen(parseNum(tokens[2]), parseNum(tokens[3]), this.lastFrameMapping);
        drawObj.x = p.x;
        drawObj.y = p.y;
        Object.assign(drawObj, parseDrawOptions(tokens, 4));
      }
      checkRect = { x: drawObj.x - 16, y: drawObj.y - 16, w: 32, h: 32 };
    } else if (verb === "stroke" || verb === "pen" || verb === "marker") {
      const pts = [];
      let i = 1;
      if (verb === "pen" || verb === "marker") {
        let curX = parseNum(tokens[1]);
        let curY = parseNum(tokens[2]);
        pts.push(mapFrameToScreen(curX, curY, this.lastFrameMapping));
        i = 3;
        while (i + 1 < tokens.length && !tokens[i].quoted && Number.isFinite(Number(tokens[i].value))) {
          curX += parseNum(tokens[i]);
          curY += parseNum(tokens[i + 1]);
          pts.push(mapFrameToScreen(curX, curY, this.lastFrameMapping));
          i += 2;
        }
      } else {
        while (i + 1 < tokens.length && !tokens[i].quoted && Number.isFinite(Number(tokens[i].value))) {
          pts.push(mapFrameToScreen(parseNum(tokens[i]), parseNum(tokens[i + 1]), this.lastFrameMapping));
          i += 2;
        }
      }
      drawObj.points = pts;
      Object.assign(drawObj, parseDrawOptions(tokens, i));
    } else {
      // point, label, card, text
      const p = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      drawObj.x = p.x;
      drawObj.y = p.y;
      checkRect = { x: p.x - 12, y: p.y - 12, w: 24, h: 24 };
      Object.assign(drawObj, parseDrawOptions(tokens, 3));
    }

    // Security invariant from freefall-protocol.v1.json: never draw over a secure password field.
    if (checkRect && intersectsPasswordRect(checkRect, this.lastPasswordRects)) {
      return { cmd_id: cmd.cmd_id, ok: false, at, error: "draw_secure_field" };
    }

    this.overlaySink(drawObj);
    if (verb === "point" && typeof drawObj.x === "number") {
      this.overlaySink({ kind: "cursor", state: "working", x: drawObj.x, y: drawObj.y, label: drawObj.label || "" });
    }
    return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "overlay" } };
  }

  async _executeLive(cmd, verb, tokens, mode, execCtx = {}) {
    const opToken = execCtx.token || null;
    const ownerId = execCtx.ownerId || null;
    const isCancelled = execCtx.isCancelled || (() => Boolean(opToken && opToken.cancelled));
    if (isCancelled()) {
      return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
    }
    // Element-indexed UIA actions (`press #N`, `focus #N`, `type #N "text"`) — zero-mouse in Background mode!
    const elemIdx = parseElementIndex(tokens[1]);
    if (elemIdx !== null && (verb === "press" || verb === "focus" || verb === "type")) {
      const el = this._elementByNumber(elemIdx);
      if (el) {
        this.overlaySink({ kind: "cursor", state: "working", x: el.cx, y: el.cy, ripple: true });
      }
      const textArg = verb === "type" && tokens[2] ? tokens[2].value : "";
      if (!this.lastWindowId) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "missing_destination_evidence" };
      }
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      const axRes = await this.uiaClient.act({
        n: elemIdx,
        action: verb,
        text: textArg,
        windowId: this.lastWindowId,
      });
      if (axRes && axRes.ok) {
        if (axRes.via === "ax-focus-only" && verb === "type") {
          if (cmd.ax_only) {
            return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "ax_focus_failed" };
          }
          const check = await verifyBeforeAct({
            mode,
            verb: "type",
            expectedWindowId: this.lastWindowId,
            passwordRects: this.lastPasswordRects,
            uiaClient: this.uiaClient,
            selfPid: this.selfPid,
          });
          if (!check.ok) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: check.error };
          if (isCancelled()) {
            return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
          }
          const typed = await this.win32.typeText(textArg, { shouldStop: isCancelled, token: opToken, ownerId });
          if (typed && (typed.interrupted || typed.ok === false)) {
            return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: typed.error || "interrupted" };
          }
          return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "ax-insert" } };
        }
        return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: axRes.via || "ax-press" } };
      }
      if (cmd.ax_only || (axRes && axRes.error === "password_field_blocked")) {
        return {
          cmd_id: cmd.cmd_id,
          ok: false,
          at: this.clockNow(),
          error: (axRes && axRes.error) || "ax_focus_failed",
        };
      }
      // Fallback to dual-cursor click at element center if no UIA pattern exists.
      if (!el) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "stale_target" };
      const check = await verifyBeforeAct({
        mode,
        verb: "click",
        point: { x: el.cx, y: el.cy },
        expectedWindowId: this.lastWindowId,
        passwordRects: this.lastPasswordRects,
        uiaClient: this.uiaClient,
        selfPid: this.selfPid,
      });
      if (!check.ok) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: check.error };
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      await this.win32.borrowAndAct(el.cx, el.cy, () => {
        if (isCancelled()) return;
        this.win32.clickAt(el.cx, el.cy, "left", 1);
      });
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      if (verb === "type") {
        await sleep(30);
        if (isCancelled()) {
          return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
        }
        const typed = await this.win32.typeText(textArg, { shouldStop: isCancelled, token: opToken, ownerId });
        if (typed && (typed.interrupted || typed.ok === false)) {
          return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: typed.error || "interrupted" };
        }
      }
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "hid-events" } };
    }

    if (verb === "open") {
      const target = tokens[1] ? tokens[1].value.trim() : "";
      return await this._handleOpen(cmd.cmd_id, target);
    }

    if (verb === "move" || verb === "hover") {
      const targetElemIdx = parseElementIndex(tokens[1]);
      let pt;
      if (targetElemIdx !== null) {
        const el = this._elementByNumber(targetElemIdx);
        if (!el) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "stale_target" };
        pt = { x: el.cx, y: el.cy };
      } else {
        pt = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      }
      this.overlaySink({ kind: "cursor", state: "working", x: pt.x, y: pt.y });
      if (mode === "drive") {
        if (isCancelled()) {
          return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
        }
        if (verb === "hover" && typeof this.win32.hover === "function") {
          const hRes = await this.win32.hover(pt.x, pt.y, { shouldStop: isCancelled, token: opToken });
          if (hRes && (hRes.interrupted || hRes.ok === false)) {
            return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "aborted" };
          }
        } else {
          this.win32.move(pt.x, pt.y);
        }
      }
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: mode === "drive" ? "hid-events" : "overlay" } };
    }

    if (verb === "click" || verb === "double") {
      const pt = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      let button = "left";
      let count = verb === "double" ? 2 : 1;
      for (let i = 3; i < tokens.length; i++) {
        const v = tokens[i].value.toLowerCase();
        if (v === "left" || v === "right" || v === "middle") button = v;
        else if (/^x([1-3])$/.test(v)) count = Number(v.slice(1));
      }
      const check = await verifyBeforeAct({
        mode,
        verb,
        point: pt,
        expectedWindowId: this.lastWindowId,
        passwordRects: this.lastPasswordRects,
        uiaClient: this.uiaClient,
        selfPid: this.selfPid,
      });
      if (!check.ok) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: check.error };
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }

      this.overlaySink({ kind: "cursor", state: "working", x: pt.x, y: pt.y, ripple: true });
      if (mode === "background") {
        // Dual-cursor borrowing: user keeps their mouse pointer right back in <40ms!
        await this.win32.borrowAndAct(pt.x, pt.y, () => {
          if (isCancelled()) return;
          this.win32.clickAt(pt.x, pt.y, button, count);
        });
      } else {
        this.win32.clickAt(pt.x, pt.y, button, count);
      }
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "hid-events" } };
    }

    if (verb === "drag") {
      const srcIdx = parseElementIndex(tokens[1]);
      const dstIdx = parseElementIndex(tokens[2]);
      let p1;
      let p2;
      if (srcIdx !== null && dstIdx !== null) {
        const e1 = this._elementByNumber(srcIdx);
        const e2 = this._elementByNumber(dstIdx);
        if (!e1 || !e2) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "stale_target" };
        p1 = { x: e1.cx, y: e1.cy };
        p2 = { x: e2.cx, y: e2.cy };
      } else {
        p1 = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
        p2 = mapFrameToScreen(parseNum(tokens[3]), parseNum(tokens[4]), this.lastFrameMapping);
      }
      const check = await verifyBeforeAct({
        mode,
        verb: "drag",
        point: p1,
        expectedWindowId: this.lastWindowId,
        passwordRects: this.lastPasswordRects,
        uiaClient: this.uiaClient,
        selfPid: this.selfPid,
      });
      if (!check.ok) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: check.error };
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      this.overlaySink({ kind: "cursor", state: "working", x: p2.x, y: p2.y });
      const dragRes = await this.win32.drag(p1.x, p1.y, p2.x, p2.y, {
        button: "left",
        shouldStop: isCancelled,
        token: opToken,
        ownerId,
      });
      if (dragRes && (dragRes.interrupted || dragRes.ok === false)) {
        return {
          cmd_id: cmd.cmd_id,
          ok: false,
          at: this.clockNow(),
          error: dragRes.error || "aborted",
          ...(dragRes.cleanup ? { cleanup: dragRes.cleanup } : {}),
        };
      }
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "hid-events" } };
    }

    if (verb === "scroll") {
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      const pt = mapFrameToScreen(parseNum(tokens[1]), parseNum(tokens[2]), this.lastFrameMapping);
      const dx = parseNum(tokens[3], 0);
      const dy = parseNum(tokens[4], 0);
      this.overlaySink({ kind: "cursor", state: "working", x: pt.x, y: pt.y });
      if (mode === "background") {
        await this.win32.borrowAndAct(pt.x, pt.y, () => {
          if (isCancelled()) return;
          this.win32.scroll(dx, dy);
        });
      } else {
        this.win32.move(pt.x, pt.y);
        this.win32.scroll(dx, dy);
      }
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "hid-events" } };
    }

    if (verb === "type") {
      const text = tokens[1] ? tokens[1].value : "";
      const pieces = splitIntoIncrementalChunks(text, 24);
      let insertedChars = 0;
      let boundHwnd = 0;
      let boundFocusId = "";
      for (let i = 0; i < Math.max(1, pieces.length); i++) {
        if (isCancelled()) {
          return {
            cmd_id: cmd.cmd_id,
            ok: false,
            at: this.clockNow(),
            error: "interrupted",
            observed: { via: "hid-events", insertedChars },
          };
        }
        const check = await verifyBeforeAct({
          mode,
          verb: "type",
          expectedWindowId: this.lastWindowId,
          passwordRects: this.lastPasswordRects,
          uiaClient: this.uiaClient,
          selfPid: this.selfPid,
        });
        if (!check.ok) {
          return {
            cmd_id: cmd.cmd_id,
            ok: false,
            at: this.clockNow(),
            error: check.error,
            observed: { via: "hid-events", insertedChars },
          };
        }
        if (this.uiaClient && typeof this.uiaClient.focused === "function") {
          const foc = await this.uiaClient.focused({ selfPid: this.selfPid }).catch(() => null);
          if (foc && foc.ok) {
            if (foc.isSelf) {
              return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "off_target_window", observed: { via: "hid-events", insertedChars } };
            }
            if (foc.focus && foc.focus.isPassword) {
              return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "password_field_blocked", observed: { via: "hid-events", insertedChars } };
            }
            if (foc.focus && foc.focus.isEditable === false) {
              return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "field_not_editable", observed: { via: "hid-events", insertedChars } };
            }
            if (i === 0) {
              boundHwnd = Number(foc.hwnd || 0);
              boundFocusId = (foc.focus && foc.focus.id) || "";
            } else {
              if (boundHwnd && Number(foc.hwnd || 0) !== boundHwnd) {
                return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "destination_window_mismatch", observed: { via: "hid-events", insertedChars } };
              }
              if (boundFocusId && foc.focus && foc.focus.id && String(foc.focus.id) !== String(boundFocusId)) {
                return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "focused_element_changed", observed: { via: "hid-events", insertedChars } };
              }
            }
          }
        }
        if (isCancelled()) {
          return {
            cmd_id: cmd.cmd_id,
            ok: false,
            at: this.clockNow(),
            error: "interrupted",
            observed: { via: "hid-events", insertedChars },
          };
        }
        if (!pieces.length) break;
        const typed = await this.win32.typeText(pieces[i], { shouldStop: isCancelled, token: opToken, ownerId });
        insertedChars += typed && typeof typed.insertedChars === "number" ? typed.insertedChars : Array.from(pieces[i]).length;
        if (typed && (typed.interrupted || typed.ok === false)) {
          return {
            cmd_id: cmd.cmd_id,
            ok: false,
            at: this.clockNow(),
            error: typed.error || "interrupted",
            ...(typed.cleanup ? { cleanup: typed.cleanup } : {}),
            observed: { via: "hid-events", insertedChars },
          };
        }
      }
      return {
        cmd_id: cmd.cmd_id,
        ok: true,
        at: this.clockNow(),
        observed: { via: "hid-events", insertedChars },
      };
    }

    if (verb === "hold") {
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      const keyName = tokens[1] ? tokens[1].value : "";
      const maxHoldMs = parseNum(tokens[2], 5000);
      if (!this.win32 || typeof this.win32.holdKey !== "function") {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "hold_unavailable" };
      }
      this.win32.holdKey(keyName, { maxHoldMs, ownerId });
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "hid-events" } };
    }

    if (verb === "release" || verb === "keyup") {
      const keyName = tokens[1] ? tokens[1].value.toLowerCase() : "all";
      if (!this.win32) {
        const cleanup = {
          ok: false,
          status: "adapter_unavailable",
          error: "win32_unavailable",
          released: [],
          alreadyReleased: [],
          failed: [],
          remaining: [],
          retryAttempts: 0,
        };
        return {
          cmd_id: cmd.cmd_id,
          ok: false,
          at: this.clockNow(),
          error: "win32_unavailable",
          cleanup,
        };
      }
      if (!keyName || keyName === "all") {
        if (typeof this.win32.releaseAll !== "function") {
          return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "win32_unavailable" };
        }
        const rel = this.win32.releaseAll();
        const cleanup = (rel && rel.cleanup) || null;
        if (rel && rel.ok === false) {
          return {
            cmd_id: cmd.cmd_id,
            ok: false,
            at: this.clockNow(),
            error: "input_release_failed",
            cleanup,
          };
        }
        return {
          cmd_id: cmd.cmd_id,
          ok: true,
          at: this.clockNow(),
          ...(cleanup ? { cleanup } : {}),
          observed: { via: "hid-events" },
        };
      }
      if (typeof this.win32.releaseKey !== "function") {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "win32_unavailable" };
      }
      const rel = this.win32.releaseKey(keyName);
      if (!rel || rel.ok === false) {
        return {
          cmd_id: cmd.cmd_id,
          ok: false,
          at: this.clockNow(),
          error: (rel && rel.error) || "input_release_failed",
          cleanup: rel || null,
        };
      }
      return {
        cmd_id: cmd.cmd_id,
        ok: true,
        at: this.clockNow(),
        cleanup: rel,
        observed: { via: "hid-events" },
      };
    }

    if (verb === "press") {
      const chord = tokens[1] ? tokens[1].value : "";
      const check = await verifyBeforeAct({
        mode,
        verb: "press",
        expectedWindowId: this.lastWindowId,
        passwordRects: this.lastPasswordRects,
        uiaClient: this.uiaClient,
        selfPid: this.selfPid,
      });
      if (!check.ok) return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: check.error };
      if (isCancelled()) {
        return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "cancelled" };
      }
      this.win32.pressChord(chord);
      return { cmd_id: cmd.cmd_id, ok: true, at: this.clockNow(), observed: { via: "hid-events" } };
    }

    return { cmd_id: cmd.cmd_id, ok: false, at: this.clockNow(), error: "bad_command" };
  }

  async _handleOpen(cmdId, target) {
    const at = this.clockNow();
    if (!target) return { cmd_id: cmdId, ok: false, at, error: "bad_command" };
    const low = target.toLowerCase();

    if (/^https?:\/\//i.test(target)) {
      if (!this.shell) return { cmd_id: cmdId, ok: false, at, error: "shell_unavailable" };
      await this.shell.openExternal(target);
      return { cmd_id: cmdId, ok: true, at: this.clockNow(), observed: { via: "noop" } };
    }

    if (/^mailto:/i.test(target)) {
      if (!this.shell) return { cmd_id: cmdId, ok: false, at, error: "shell_unavailable" };
      await this.shell.openExternal(target);
      return { cmd_id: cmdId, ok: true, at: this.clockNow(), observed: { via: "noop" } };
    }

    if (Object.prototype.hasOwnProperty.call(ALLOWED_FOLDERS, low)) {
      const folder = ALLOWED_FOLDERS[low]();
      if (this.shell) await this.shell.openPath(folder);
      return { cmd_id: cmdId, ok: true, at: this.clockNow(), observed: { via: "noop" } };
    }

    if (Object.prototype.hasOwnProperty.call(KNOWN_FOLDERS, low)) {
      const info = KNOWN_FOLDERS[low]();
      if (this.shell) await this.shell.openPath(info.folderPath);
      return { cmd_id: cmdId, ok: true, at: this.clockNow(), observed: { via: "noop" } };
    }

    const appEntry = Object.prototype.hasOwnProperty.call(ALLOWED_WIN_APPS, low)
      ? ALLOWED_WIN_APPS[low]
      : Object.prototype.hasOwnProperty.call(BUILTIN_WIN_APPS, low)
        ? BUILTIN_WIN_APPS[low].cmd
        : null;

    if (appEntry) {
      const [exe, ...args] = appEntry;
      // Strip all API keys before spawning any external app.
      const cleanEnv = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
      }
      const hideConsoleOnly = /^cmd(?:\.exe)?$/i.test(path.basename(exe));
      const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: hideConsoleOnly, env: cleanEnv });
      child.unref();
      return { cmd_id: cmdId, ok: true, at: this.clockNow(), observed: { via: "noop" } };
    }

    if (/\.(?:lnk|appref-ms)$/i.test(target) && fs.existsSync(target) && this.shell) {
      const errMsg = await this.shell.openPath(target);
      if (errMsg) return { cmd_id: cmdId, ok: false, at: this.clockNow(), error: errMsg };
      return { cmd_id: cmdId, ok: true, at: this.clockNow(), observed: { via: "noop" } };
    }

    return { cmd_id: cmdId, ok: false, at, error: "app_not_allowlisted" };
  }
}

module.exports = {
  CommandExecutor,
  tokenizeLine,
  mapFrameToScreen,
  DRAW_VERBS,
  ALLOWED_WIN_APPS,
};
