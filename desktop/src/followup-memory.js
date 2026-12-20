"use strict";

/**
 * 8-Step Short-Term Follow-Up Memory (RAM-only ring buffer — never written to disk).
 *
 * Tracks the last 8 executed tasks with their target app, window handle, title,
 * reply, and runner-up alternatives so natural follow-ups run instantaneously:
 *   - "go back to that" / "go back to Chrome" -> jumps straight back to the recorded window
 *   - "is it done?" / "check on that" -> returns to that window and reads its live status
 *   - "no, the other one" / "try the other one" -> advances to the next candidate match
 *   - "do that again" / "repeat that" -> replays the last non-meta command cleanly
 */

class FollowUpMemory {
  constructor({ maxEntries = 8 } = {}) {
    this.maxEntries = Math.max(1, Math.min(32, Number(maxEntries) || 8));
    this.entries = [];
    this.nextId = 1;
  }

  /**
   * Record a completed command into the in-memory ring buffer.
   */
  record({
    command = "",
    lane = "",
    kind = "",
    ok = false,
    reply = "",
    appName = "",
    windowTitle = "",
    hwnd = 0,
    windowId = "",
    target = "",
    alternatives = [],
    selectedIndex = 0,
    meta = false,
  } = {}) {
    const cleanCmd = String(command || "").trim();
    if (!cleanCmd || meta) return null;

    const cleanAlts = Array.isArray(alternatives)
      ? alternatives.slice(0, 6).map((a) => ({ ...a }))
      : [];

    const entry = {
      id: this.nextId++,
      timestamp: new Date().toISOString(),
      command: cleanCmd,
      lane: String(lane || ""),
      kind: String(kind || ""),
      ok: Boolean(ok),
      reply: String(reply || "").slice(0, 240),
      appName: String(appName || ""),
      windowTitle: String(windowTitle || "").slice(0, 140),
      hwnd: Number(hwnd) || 0,
      windowId: String(windowId || ""),
      target: String(target || "").slice(0, 140),
      alternatives: cleanAlts,
      selectedIndex: Math.max(0, Number(selectedIndex) || 0),
    };

    this.entries.push(entry);
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return entry;
  }

  /**
   * Return the most recent entries (newest first by default).
   */
  list({ newestFirst = true } = {}) {
    const copy = this.entries.map((e) => ({
      ...e,
      alternatives: e.alternatives.map((a) => ({ ...a })),
    }));
    return newestFirst ? copy.reverse() : copy;
  }

  /**
   * Get the latest recorded entry (optionally matching a predicate).
   */
  latest(predicate = null) {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (!predicate || predicate(e)) return e;
    }
    return null;
  }

  /**
   * Find the most recent entry matching a topic/app/window query (for "go back to <query>").
   * Without a query, returns the most recent entry that has a concrete hwnd or appName.
   */
  findForReturn(query = "", { excludeHwnd = 0 } = {}) {
    const q = String(query || "").trim().toLowerCase();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (!e.hwnd && !e.appName) continue;
      if (q) {
        const hay = `${e.appName} ${e.windowTitle} ${e.target} ${e.command}`.toLowerCase();
        if (hay.includes(q)) return e;
      } else {
        if (excludeHwnd && e.hwnd && Number(e.hwnd) === Number(excludeHwnd)) {
          continue;
        }
        return e;
      }
    }
    // Fallback if only one window existed and it matched excludeHwnd
    if (!q) {
      return this.latest((e) => Boolean(e.hwnd || e.appName));
    }
    return null;
  }

  /**
   * Advance the most recent entry that has >=2 alternatives ("no, the other one").
   * Returns { entry, candidate, index, total } or null if no alternative exists.
   */
  nextAlternative() {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (Array.isArray(e.alternatives) && e.alternatives.length > 1) {
        const nextIdx = (e.selectedIndex + 1) % e.alternatives.length;
        e.selectedIndex = nextIdx;
        return {
          entry: e,
          candidate: e.alternatives[nextIdx],
          index: nextIdx,
          total: e.alternatives.length,
        };
      }
    }
    return null;
  }

  clear() {
    this.entries = [];
  }

  size() {
    return this.entries.length;
  }
}

module.exports = { FollowUpMemory };
