"use strict";

/**
 * Warm UIA Snapshot Cache (pre-bound controls, zero-wait reuse, fail-safe refresh).
 *
 * The deep UIA tree walk of the foreground window is the single slowest local step
 * (~100-350 ms on big Electron/Chromium windows). This cache removes it from the hot path:
 *  - Coalesces concurrent refreshes into ONE native walk (no duplicate UIA work).
 *  - Reuses the last snapshot only while it is provably still valid:
 *      same foreground window handle AND younger than maxAgeMs AND taken after the
 *      most recent Skyfall action that could have changed the UI.
 *  - Pre-warms after window switches and after every acting command (debounced), so the
 *    next command finds its controls already bound.
 *  - Callers that act on a cached snapshot retry once with a fresh walk on any miss/stale
 *    error, so correctness never depends on the cache.
 */

class SnapshotCache {
  constructor({ fetchSnapshot, getForegroundHwnd = () => 0, now = () => Date.now(), prewarmDelayMs = 120 } = {}) {
    if (typeof fetchSnapshot !== "function") throw new Error("fetchSnapshot required");
    this.fetchSnapshot = fetchSnapshot;
    this.getForegroundHwnd = getForegroundHwnd;
    this.now = now;
    this.prewarmDelayMs = Math.max(0, Number(prewarmDelayMs) || 0);
    this.snapshot = null;
    this.snapshotAt = 0;
    this.snapshotStartedAt = 0;
    this.lastMutationAt = 0;
    this.inFlight = null;
    this.prewarmTimer = null;
    this.stats = { fetches: 0, hits: 0, misses: 0, coalesced: 0, prewarms: 0 };
  }

  _currentHwnd() {
    try {
      return Number(this.getForegroundHwnd()) || 0;
    } catch {
      return 0;
    }
  }

  /** True when the cached snapshot can be safely reused right now. */
  isFresh(maxAgeMs) {
    if (!this.snapshot || !this.snapshotAt) return false;
    const age = this.now() - this.snapshotAt;
    if (age < 0 || age > maxAgeMs) return false;
    if (this.snapshotStartedAt <= this.lastMutationAt) return false;
    const fg = this._currentHwnd();
    const snapHwnd = Number(this.snapshot.hwnd) || 0;
    // Unknown foreground handle -> never trust the cache (fail-safe).
    return fg !== 0 && snapHwnd !== 0 && fg === snapHwnd;
  }

  /** Force a fresh native walk (concurrent callers share one walk). */
  refresh() {
    if (this.inFlight) {
      this.stats.coalesced++;
      return this.inFlight;
    }
    this.stats.fetches++;
    const startedAt = this.now();
    const run = (async () => {
      try {
        const snap = await this.fetchSnapshot();
        if (snap && snap.ok) {
          this.snapshot = snap;
          // Age counts from walk completion; validity vs. Skyfall actions counts from walk START,
          // so an action that lands mid-walk always invalidates the result.
          this.snapshotStartedAt = Math.max(startedAt, 1);
          this.snapshotAt = Math.max(this.now(), 1);
        }
        return snap || null;
      } finally {
        this.inFlight = null;
      }
    })();
    this.inFlight = run;
    return run;
  }

  /** Return a valid snapshot instantly when possible, else walk once. */
  async get({ maxAgeMs = 250 } = {}) {
    if (this.isFresh(maxAgeMs)) {
      this.stats.hits++;
      return { snapshot: this.snapshot, cached: true };
    }
    this.stats.misses++;
    const snap = await this.refresh();
    return { snapshot: snap, cached: false };
  }

  /** Mark that Skyfall just did something that may have changed the UI. */
  noteMutation() {
    this.lastMutationAt = this.now();
  }

  /** Debounced background pre-bind so the next command hits a warm cache. */
  schedulePrewarm(shouldRun = () => true) {
    if (this.prewarmTimer) clearTimeout(this.prewarmTimer);
    this.prewarmTimer = setTimeout(() => {
      this.prewarmTimer = null;
      try {
        if (!shouldRun()) return;
      } catch {
        return;
      }
      this.stats.prewarms++;
      this.refresh().catch(() => {});
    }, this.prewarmDelayMs);
    if (this.prewarmTimer && typeof this.prewarmTimer.unref === "function") this.prewarmTimer.unref();
  }

  cancel() {
    if (this.prewarmTimer) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
  }

  getStats() {
    const total = this.stats.hits + this.stats.misses;
    return {
      ...this.stats,
      hitRatePct: total ? Math.round((this.stats.hits / total) * 100) : 0,
      ageMs: this.snapshotAt ? this.now() - this.snapshotAt : null,
    };
  }
}

// Commands that only read state; everything else counts as a potential UI mutation.
const READ_ONLY_KINDS = new Set([
  "browser_tabs_list",
  "followup_list",
  "followup_check",
  "cdp_tabs",
  "cdp_inspect",
  "cdp_read",
  "show_numbers",
  "clear_overlay",
  "audio_list",
  "workspace_list",
  "routine_op_list",
  "uia_point",
]);

function isReadOnlyRoute(route) {
  if (!route || !route.kind) return false;
  if (route.kind === "cursor_point") return route.action === "read" || route.action === "highlight";
  if (route.kind === "clipboard_op") return route.action === "history";
  if (route.kind === "routine_op") return route.action === "list";
  return READ_ONLY_KINDS.has(route.kind);
}

module.exports = { SnapshotCache, isReadOnlyRoute };
