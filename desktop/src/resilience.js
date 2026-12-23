"use strict";

/**
 * Crash-Proof Process Guard, Self-Healing Backoff & Zero-Overhead Health Telemetry.
 *
 * Design invariants:
 *  - ZERO continuous background polling timers (0% idle CPU / 0% idle GPU).
 *  - Catches unexpected errors and unhandled promise rejections safely so a single
 *    bad window or transient network blip never crashes Skyfall Desktop.
 *  - Redacts bearer tokens, API keys, and pair codes from any logged error strings.
 *  - Measures event-loop responsiveness strictly on demand (never in a hot loop).
 */

const SECRET_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._-]{8,}/gi,
  /(skyfall-pair:\d+:)[a-f0-9]{12,}/gi,
  /\b(?:sk-[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|atlas_live_[A-Za-z0-9_-]{8,})\b/g,
];

function redactErrorText(raw) {
  let out = String(raw || "").slice(0, 320);
  for (const rx of SECRET_PATTERNS) {
    out = out.replace(rx, (...args) => {
      const hasPrefix = typeof args[1] === "string" && args.length > 3;
      return hasPrefix ? `${args[1]}[REDACTED]` : "[REDACTED]";
    });
  }
  return out;
}

class CrashShield {
  constructor({ maxErrors = 25, onError = null } = {}) {
    this.maxErrors = Math.max(5, Math.min(100, Number(maxErrors) || 25));
    this.onError = typeof onError === "function" ? onError : null;
    this.startedAt = Date.now();
    this.recentErrors = [];
    this.counters = {
      uncaughtExceptions: 0,
      unhandledRejections: 0,
      rendererRecoveries: 0,
      uiaRestarts: 0,
      brainReconnects: 0,
      taskTimeouts: 0,
      bridgeErrors: 0,
    };
    this._installed = false;
    this._onUncaught = null;
    this._onRejection = null;
  }

  recordError(source, err) {
    const message = redactErrorText(err && err.message ? err.message : String(err || "unknown_error"));
    const name = err && err.name ? String(err.name).slice(0, 48) : "Error";
    const entry = {
      ts: new Date().toISOString(),
      source: String(source || "unknown").slice(0, 40),
      name,
      message,
    };
    this.recentErrors.push(entry);
    while (this.recentErrors.length > this.maxErrors) {
      this.recentErrors.shift();
    }
    if (this.onError) {
      try {
        this.onError(entry);
      } catch {}
    }
    return entry;
  }

  noteRecovery(counterKey, detail = "") {
    if (Object.prototype.hasOwnProperty.call(this.counters, counterKey)) {
      this.counters[counterKey]++;
    }
    if (detail) {
      this.recordError(`recovery:${counterKey}`, detail);
    }
  }

  /**
   * Wrap an async handler so unexpected helper/network errors are recorded (with secrets redacted)
   * and contained cleanly without crashing the main process.
   */
  wrapAsync(source, fn, fallback = undefined) {
    return async (...args) => {
      try {
        return await fn(...args);
      } catch (err) {
        this.recordError(source, err);
        return typeof fallback === "function" ? fallback(err) : fallback;
      }
    };
  }

  /**
   * Attach process-level guards (idempotent). Returns an uninstall function for tests.
   */
  install(targetProcess = process) {
    if (this._installed || !targetProcess || typeof targetProcess.on !== "function") {
      return () => {};
    }
    this._installed = true;
    this._onUncaught = (err) => {
      this.counters.uncaughtExceptions++;
      this.recordError("uncaughtException", err);
    };
    this._onRejection = (reason) => {
      this.counters.unhandledRejections++;
      this.recordError("unhandledRejection", reason);
    };
    targetProcess.on("uncaughtException", this._onUncaught);
    targetProcess.on("unhandledRejection", this._onRejection);
    return () => {
      if (!this._installed) return;
      this._installed = false;
      targetProcess.removeListener("uncaughtException", this._onUncaught);
      targetProcess.removeListener("unhandledRejection", this._onRejection);
    };
  }

  stats() {
    const mem = process.memoryUsage();
    return {
      ok: true,
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      counters: { ...this.counters },
      recentErrorCount: this.recentErrors.length,
      recentErrors: this.recentErrors.slice(-8),
    };
  }
}

/**
 * Exponential-backoff one-shot reconnect scheduler (zero timers when idle/connected).
 */
class ReconnectBackoff {
  constructor({ baseMs = 1200, maxMs = 20000, maxAttempts = 6 } = {}) {
    this.baseMs = Math.max(50, Number(baseMs) || 1200);
    this.maxMs = Math.max(this.baseMs, Number(maxMs) || 20000);
    this.maxAttempts = Math.max(1, Number(maxAttempts) || 6);
    this.attempts = 0;
    this.timer = null;
    this.inFlight = false;
  }

  reset() {
    this.attempts = 0;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  schedule(fn) {
    if (this.timer || this.inFlight || this.attempts >= this.maxAttempts) {
      return false;
    }
    const delayMs = Math.min(this.maxMs, this.baseMs * Math.pow(2, this.attempts));
    this.attempts++;
    this.timer = setTimeout(async () => {
      this.timer = null;
      this.inFlight = true;
      try {
        const ok = await fn(this.attempts);
        if (ok) this.reset();
      } catch {
        // Caller or next disconnect event can decide whether to re-schedule
      } finally {
        this.inFlight = false;
      }
    }, delayMs);
    if (typeof this.timer.unref === "function") this.timer.unref();
    return true;
  }

  cancel() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

/**
 * On-demand single-tick event-loop responsiveness check (0% idle overhead).
 */
function measureEventLoopLagMs() {
  return new Promise((resolve) => {
    const start = process.hrtime.bigint();
    setImmediate(() => {
      const elapsedNs = process.hrtime.bigint() - start;
      resolve(Math.round((Number(elapsedNs) / 1e6) * 100) / 100);
    });
  });
}

module.exports = {
  CrashShield,
  ReconnectBackoff,
  measureEventLoopLagMs,
  redactErrorText,
};
