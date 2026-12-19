"use strict";

/**
 * Passive Screen Watcher & Smart Trigger Engine (0% Idle GPU, Diff-Gated).
 *
 * Watches a background Chrome tab (`tab_text`), an on-screen OCR label (`ocr_text`),
 * or visual screen changes (`visual_change`) at a gentle configurable interval
 * (min 1500ms, default 3000ms). When no watches are active, zero timers run and
 * zero frames are captured (0.0% idle GPU/CPU).
 */

const crypto = require("node:crypto");
const { FrameDiffGate } = require("./os-power");

class ScreenWatcher {
  constructor({
    captureScreenshot = null,
    runOcr = null,
    readBrowserTab = null,
    isShielded = () => false,
    onTrigger = null,
    onRunCommand = null,
  } = {}) {
    this.captureScreenshot = captureScreenshot;
    this.runOcr = runOcr;
    this.readBrowserTab = readBrowserTab;
    this.isShielded = isShielded;
    this.onTrigger = onTrigger;
    this.onRunCommand = onRunCommand;
    this.watches = new Map(); // id -> watch state
    this.events = []; // recent triggered events (last 30)
  }

  startWatch({
    name = "",
    mode = "tab_text", // "tab_text" | "ocr_text" | "visual_change"
    matchText = "",
    tabQuery = "",
    intervalMs = 3000,
    onTriggerCommand = "",
    once = true,
  } = {}) {
    const cleanMode = ["tab_text", "ocr_text", "visual_change"].includes(mode) ? mode : "tab_text";
    const cleanMatch = String(matchText || "").trim().slice(0, 160);
    const cleanTab = String(tabQuery || "").trim().slice(0, 160);
    if ((cleanMode === "tab_text" || cleanMode === "ocr_text") && !cleanMatch) {
      throw new Error(`Watch mode "${cleanMode}" requires matchText`);
    }
    const id = `watch_${crypto.randomBytes(4).toString("hex")}`;
    const safeInterval = Math.max(1500, Math.min(60000, Math.round(Number(intervalMs) || 3000)));
    const entry = {
      id,
      name: String(name || `${cleanMode}:${cleanMatch || cleanTab || "screen"}`).trim().slice(0, 64),
      mode: cleanMode,
      matchText: cleanMatch,
      tabQuery: cleanTab,
      intervalMs: safeInterval,
      onTriggerCommand: String(onTriggerCommand || "").trim().slice(0, 300),
      once: once !== false,
      active: true,
      ticks: 0,
      triggeredCount: 0,
      createdAt: new Date().toISOString(),
      lastCheckedAt: null,
      lastTriggeredAt: null,
      _timer: null,
      _inFlight: false,
      _diffGate: cleanMode !== "tab_text" ? new FrameDiffGate({ threshold: 0.015, maxSkipMs: 60000 }) : null,
      _baselineCaptured: false,
    };

    this.watches.set(id, entry);
    this._schedule(entry);
    return this._publicWatch(entry);
  }

  _publicWatch(w) {
    return {
      id: w.id,
      name: w.name,
      mode: w.mode,
      matchText: w.matchText,
      tabQuery: w.tabQuery,
      intervalMs: w.intervalMs,
      onTriggerCommand: w.onTriggerCommand,
      once: w.once,
      active: w.active,
      ticks: w.ticks,
      triggeredCount: w.triggeredCount,
      createdAt: w.createdAt,
      lastCheckedAt: w.lastCheckedAt,
      lastTriggeredAt: w.lastTriggeredAt,
    };
  }

  _schedule(w) {
    if (!w.active) return;
    w._timer = setTimeout(async () => {
      w._timer = null;
      if (!w.active) return;
      try {
        await this.tickWatch(w.id);
      } catch {}
      if (w.active) this._schedule(w);
    }, w.intervalMs);
    if (w._timer && typeof w._timer.unref === "function") w._timer.unref();
  }

  async tickWatch(id) {
    const w = this.watches.get(id);
    if (!w || !w.active || w._inFlight) return { ok: false, skipped: "inactive_or_busy" };
    if (this.isShielded && this.isShielded()) return { ok: false, skipped: "shielded" };

    w._inFlight = true;
    w.ticks++;
    w.lastCheckedAt = new Date().toISOString();
    try {
      let matched = false;
      let detail = "";

      if (w.mode === "tab_text") {
        if (!this.readBrowserTab) return { ok: false, skipped: "no_browser_reader" };
        const res = await this.readBrowserTab({ tabQuery: w.tabQuery || undefined, maxChars: 4000 });
        if (res && res.ok && typeof res.text === "string") {
          if (res.text.toLowerCase().includes(w.matchText.toLowerCase())) {
            matched = true;
            detail = `Matched "${w.matchText}" in tab "${(res.tab && res.tab.title) || res.title || w.tabQuery || "active"}"`;
          }
        }
      } else {
        if (!this.captureScreenshot) return { ok: false, skipped: "no_screenshot" };
        const shot = await this.captureScreenshot();
        if (!shot || !shot.ok || !shot.jpegBase64) return { ok: false, skipped: "capture_unavailable" };
        const buf = Buffer.from(shot.jpegBase64, "base64");
        const changed = w._diffGate ? w._diffGate.shouldSend(buf) : true;
        if (!w._baselineCaptured) {
          w._baselineCaptured = true;
          if (w.mode === "visual_change") {
            return { ok: true, triggered: false, baseline: true };
          }
        }
        if (w.mode === "visual_change") {
          if (changed) {
            matched = true;
            detail = `Visual screen change detected (${shot.activeApp || "desktop"})`;
          }
        } else if (w.mode === "ocr_text" && (changed || w.ticks === 1)) {
          if (!this.runOcr) return { ok: false, skipped: "no_ocr" };
          const ocr = await this.runOcr({ jpegBase64: shot.jpegBase64, query: w.matchText });
          if (ocr && ocr.ok) {
            const hasHit =
              (Array.isArray(ocr.matches) && ocr.matches.some((m) => m.score >= 70)) ||
              String(ocr.text || "").toLowerCase().includes(w.matchText.toLowerCase());
            if (hasHit) {
              matched = true;
              detail = `OCR matched "${w.matchText}" on ${shot.activeApp || "screen"}`;
            }
          }
        }
      }

      if (!matched) {
        return { ok: true, triggered: false };
      }

      w.triggeredCount++;
      w.lastTriggeredAt = new Date().toISOString();
      const evt = {
        watchId: w.id,
        name: w.name,
        mode: w.mode,
        detail,
        at: w.lastTriggeredAt,
        commandRun: w.onTriggerCommand || null,
      };
      this.events.unshift(evt);
      if (this.events.length > 30) this.events.length = 30;

      if (w.once) {
        this.stopWatch(w.id);
      }

      if (this.onTrigger) {
        try { this.onTrigger(evt); } catch {}
      }
      if (w.onTriggerCommand && this.onRunCommand) {
        try { await this.onRunCommand(w.onTriggerCommand, evt); } catch {}
      }
      return { ok: true, triggered: true, event: evt };
    } finally {
      w._inFlight = false;
    }
  }

  stopWatch(idOrName) {
    const key = String(idOrName || "").trim();
    let target = this.watches.get(key);
    if (!target) {
      const low = key.toLowerCase();
      for (const w of this.watches.values()) {
        if (w.name.toLowerCase() === low) { target = w; break; }
      }
    }
    if (!target) return false;
    target.active = false;
    if (target._timer) {
      clearTimeout(target._timer);
      target._timer = null;
    }
    this.watches.delete(target.id);
    return true;
  }

  stopAll() {
    for (const w of this.watches.values()) {
      w.active = false;
      if (w._timer) {
        clearTimeout(w._timer);
        w._timer = null;
      }
    }
    this.watches.clear();
  }

  list() {
    return [...this.watches.values()].map((w) => this._publicWatch(w));
  }

  recentEvents(limit = 15) {
    return this.events.slice(0, Math.max(1, Math.min(30, Number(limit) || 15)));
  }

  stats() {
    return {
      activeCount: this.watches.size,
      recentEventsCount: this.events.length,
    };
  }
}

module.exports = { ScreenWatcher };
