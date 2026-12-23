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

const { containsSensitiveText } = require("./text-composer");
const { redactActionSummary } = require("./safety-engine");

class FollowUpMemory {
  constructor({ maxEntries = 8 } = {}) {
    this.maxEntries = Math.max(1, Math.min(32, Number(maxEntries) || 8));
    this.entries = [];
    this.nextId = 1;
  }

  /**
   * Record a completed command into the in-memory ring buffer.
   * Tracks reversibility ("reversible" | "irreversible" | "read_only") and optional undoSpec
   * so live corrections ("Undo that", "Actually, open Edge instead") distinguish recallable vs. irreversible actions.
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
    reversibility = "",
    undoSpec = null,
    undone = false,
    meta = false,
  } = {}) {
    const cleanCmd = String(command || "").trim();
    if (!cleanCmd || meta) return null;

    const cleanAlts = Array.isArray(alternatives)
      ? alternatives.slice(0, 6).map((a) => ({ ...a }))
      : [];

    const inferredRev =
      reversibility ||
      (undoSpec
        ? "reversible"
        : /^(?:browser_tabs_list|cdp_tabs|cdp_inspect|cdp_read|clean_read|audio_list|workspace_list|followup_list|followup_check|show_numbers|clear_overlay|uia_point)$/.test(
              String(kind || "")
            )
          ? "read_only"
          : /^(?:type_text|organize_folder|audio_mute|audio_volume|focus_app|spatial_window|monitor_window_move)$/.test(
                String(kind || "")
              )
            ? "reversible"
            : "irreversible");

    const isSensitiveCmd =
      containsSensitiveText(cleanCmd) ||
      /^(?:type|dictate|dom\s+fill|replace)\b/i.test(cleanCmd);
    const safeCmd = redactActionSummary(cleanCmd);
    const safeReply = redactActionSummary(String(reply || "")).slice(0, 240);

    const entry = {
      id: this.nextId++,
      timestamp: new Date().toISOString(),
      timestampMs: Date.now(),
      command: safeCmd,
      replayCommand: isSensitiveCmd ? "" : cleanCmd,
      lane: String(lane || ""),
      kind: String(kind || ""),
      ok: Boolean(ok),
      reply: safeReply,
      appName: String(appName || ""),
      windowTitle: String(windowTitle || "").slice(0, 140),
      hwnd: Number(hwnd) || 0,
      windowId: String(windowId || ""),
      target: String(target || "").slice(0, 140),
      alternatives: cleanAlts,
      selectedIndex: Math.max(0, Number(selectedIndex) || 0),
      reversibility: inferredRev,
      undoSpec: undoSpec && typeof undoSpec === "object" ? { ...undoSpec } : null,
      undone: Boolean(undone),
    };

    this.entries.push(entry);
    while (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    return entry;
  }

  /**
   * Locate the latest completed entry for undo/redirection inspection.
   */
  latestActionable({ maxAgeMs = 0 } = {}) {
    const now = Date.now();
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (!e.ok || e.undone || e.reversibility === "read_only") continue;
      if (maxAgeMs > 0 && now - (e.timestampMs || Date.parse(e.timestamp)) > maxAgeMs) {
        return null;
      }
      return e;
    }
    return null;
  }

  markUndone(entryId) {
    const hit = this.entries.find((e) => e.id === entryId);
    if (hit) hit.undone = true;
    return Boolean(hit);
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
