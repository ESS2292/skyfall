"use strict";

/**
 * Per-App & Per-Lane Queued Multitasking Engine.
 *
 * Allows multiple requests to arrive concurrently without clobbering the same app:
 *  - Requests targeting DIFFERENT independent lanes/apps run simultaneously
 *    (e.g., background Chrome tab read + Windows audio volume + Clipboard + Notepad).
 *  - Requests targeting the SAME busy app/lock queue neatly behind the active task
 *    and execute in strict FIFO order once the lock releases.
 *  - `cancelQueued()` immediately cancels all pending queued requests when the user
 *    says "stop" or presses Esc×2.
 */

const RESOURCE_LOCK_BY_KIND = {
  audio_list: "lane:audio",
  audio_switch: "lane:audio",
  audio_volume: "lane:audio",
  audio_mute: "lane:audio",
  media_key: "lane:audio",
  clipboard_op: "lane:clipboard",
  workspace_list: "lane:workspace",
  workspace_save: "lane:workspace",
  workspace_apply: "lane:workspace",
  routine_op: "lane:routines",
  atlas_sync: "lane:atlas",
  show_numbers: "lane:overlay",
  clear_overlay: "lane:overlay",
  followup_list: "lane:memory",
};

function normalizeLockToken(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "_")
    .slice(0, 48);
}

/**
 * Determine the finest-grained safe resource lock key for a routed command.
 */
function resolveLockKey(route, { activeApp = "", command = "" } = {}) {
  if (!route || !route.kind) {
    const appTok = normalizeLockToken(activeApp);
    return appTok ? `app:${appTok}` : "foreground";
  }

  const kind = route.kind;
  if (Object.prototype.hasOwnProperty.call(RESOURCE_LOCK_BY_KIND, kind)) {
    return RESOURCE_LOCK_BY_KIND[kind];
  }

  // Browser tab / DOM operations lock per browser + optional tab query so separate tabs/browsers don't block foreground desktop apps
  if (kind.startsWith("browser_tabs_") || kind.startsWith("ext_") || kind.startsWith("cdp_")) {
    const browser = normalizeLockToken(route.browser || "chrome");
    const tabScope = normalizeLockToken(route.tabQuery || route.query || "");
    if ((kind === "cdp_read" || kind === "cdp_inspect" || kind === "ext_mute_tab") && tabScope) {
      return `browser:${browser}:tab:${tabScope}`;
    }
    return `browser:${browser}`;
  }

  if (kind === "focus_app" && route.query) {
    return `app:${normalizeLockToken(route.query)}`;
  }

  if (kind === "window_manage") {
    return route.query ? `app:${normalizeLockToken(route.query)}` : "foreground";
  }

  if (kind === "spatial_window") {
    const anchor = normalizeLockToken(route.anchorQuery || "");
    return anchor ? `window:spatial:${anchor}` : "foreground";
  }

  if (kind === "open" && route.target) {
    return `app:${normalizeLockToken(route.target)}`;
  }

  if (kind === "shell") {
    return "lane:shell";
  }

  if (kind === "cursor_point") {
    return route.action === "read" || route.action === "inspect" ? "lane:cursor-read" : "foreground";
  }

  // Foreground UIA / typing / chords lock on the active app (or shared foreground)
  const appTok = normalizeLockToken(activeApp);
  if (appTok && (kind.startsWith("uia_") || kind === "type_text" || kind === "chord" || kind === "scroll" || kind === "mouse_local")) {
    return `app:${appTok}`;
  }

  const fallback = normalizeLockToken(command.slice(0, 24));
  return appTok ? `app:${appTok}` : fallback ? "foreground" : "foreground";
}

class AppTaskQueue {
  constructor({ maxQueuePerLock = 12, taskTimeoutMs = 45000, onTimeout = null } = {}) {
    this.maxQueuePerLock = Math.max(1, Math.min(64, Number(maxQueuePerLock) || 12));
    this.taskTimeoutMs = Math.max(50, Number(taskTimeoutMs) || 45000);
    this.onTimeout = typeof onTimeout === "function" ? onTimeout : null;
    this.nextTaskId = 1;
    this.locks = new Map(); // lockKey -> { active: task | null, pending: task[] }
    this.completedCount = 0;
    this.cancelledCount = 0;
    this.timeoutCount = 0;
  }

  _getBucket(lockKey) {
    let bucket = this.locks.get(lockKey);
    if (!bucket) {
      bucket = { active: null, pending: [] };
      this.locks.set(lockKey, bucket);
    }
    return bucket;
  }

  /**
   * Enqueue an async task under `lockKey`. Runs immediately if `lockKey` is idle,
   * otherwise queues FIFO behind the active task on that lock.
   */
  enqueue({ lockKey = "foreground", command = "", timeoutMs = null, fn }) {
    if (typeof fn !== "function") {
      return Promise.reject(new Error("task_fn_required"));
    }
    const key = String(lockKey || "foreground");
    const bucket = this._getBucket(key);

    if (bucket.pending.length >= this.maxQueuePerLock) {
      return Promise.resolve({
        ok: false,
        error: "queue_full",
        lockKey: key,
        reply: `Too many requests queued for ${key} (${this.maxQueuePerLock} max).`,
      });
    }

    const taskId = this.nextTaskId++;
    const enqueuedAt = Date.now();
    const wasQueued = Boolean(bucket.active || bucket.pending.length > 0);
    const effectiveTimeoutMs = timeoutMs !== null && timeoutMs !== undefined ? Math.max(25, Number(timeoutMs)) : this.taskTimeoutMs;

    return new Promise((resolve, reject) => {
      const task = {
        id: taskId,
        lockKey: key,
        command: String(command || "").slice(0, 140),
        enqueuedAt,
        startedAt: null,
        wasQueued,
        cancelled: false,
        timeoutMs: effectiveTimeoutMs,
        fn,
        resolve,
        reject,
      };
      bucket.pending.push(task);
      this._pump(key);
    });
  }

  async _pump(lockKey) {
    const bucket = this.locks.get(lockKey);
    if (!bucket || bucket.active) return;

    const next = bucket.pending.shift();
    if (!next) {
      this.locks.delete(lockKey);
      return;
    }

    if (next.cancelled) {
      this._pump(lockKey);
      return;
    }

    bucket.active = next;
    next.startedAt = Date.now();
    const waitedMs = Math.max(0, next.startedAt - next.enqueuedAt);

    let timer = null;
    try {
      const execPromise = Promise.resolve().then(() =>
        next.fn({
          taskId: next.id,
          lockKey: next.lockKey,
          queued: next.wasQueued,
          waitedMs,
        })
      );
      // Swallow late rejections if the watchdog releases the lock early.
      execPromise.catch(() => {});

      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          this.timeoutCount++;
          if (this.onTimeout) {
            try { this.onTimeout({ taskId: next.id, lockKey: next.lockKey, command: next.command, timeoutMs: next.timeoutMs }); } catch {}
          }
          resolve({
            __skyfallTaskTimedOut: true,
            ok: false,
            error: "task_timeout",
            lockKey: next.lockKey,
            reply: `Command timed out after ${next.timeoutMs} ms and released ${next.lockKey} safely.`,
          });
        }, next.timeoutMs);
        if (typeof timer.unref === "function") timer.unref();
      });

      const result = await Promise.race([execPromise, timeoutPromise]);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }

      if (result && result.__skyfallTaskTimedOut) {
        const { __skyfallTaskTimedOut, ...cleanTimeout } = result;
        next.resolve({
          ...cleanTimeout,
          queueMeta: {
            taskId: next.id,
            lockKey: next.lockKey,
            queued: next.wasQueued,
            waitedMs,
            timedOut: true,
          },
        });
      } else {
        this.completedCount++;
        if (result && typeof result === "object" && !Array.isArray(result)) {
          next.resolve({
            ...result,
            queueMeta: {
              taskId: next.id,
              lockKey: next.lockKey,
              queued: next.wasQueued,
              waitedMs,
            },
          });
        } else {
          next.resolve(result);
        }
      }
    } catch (err) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      next.reject(err);
    } finally {
      if (timer) clearTimeout(timer);
      bucket.active = null;
      if (bucket.pending.length > 0) {
        this._pump(lockKey);
      } else {
        this.locks.delete(lockKey);
      }
    }
  }

  /**
   * Cancel all waiting (not yet started) queued tasks across all locks (or one lock).
   */
  cancelQueued(lockKey = null) {
    let count = 0;
    const keys = lockKey ? [String(lockKey)] : Array.from(this.locks.keys());
    for (const k of keys) {
      const bucket = this.locks.get(k);
      if (!bucket) continue;
      const pending = bucket.pending.splice(0, bucket.pending.length);
      for (const task of pending) {
        task.cancelled = true;
        count++;
        this.cancelledCount++;
        task.resolve({
          ok: false,
          error: "cancelled_by_stop",
          cancelled: true,
          lockKey: k,
          reply: `Cancelled queued command "${task.command}".`,
        });
      }
      if (!bucket.active && bucket.pending.length === 0) {
        this.locks.delete(k);
      }
    }
    return count;
  }

  status() {
    const active = [];
    const queued = [];
    for (const [, bucket] of this.locks.entries()) {
      if (bucket.active) {
        active.push({
          id: bucket.active.id,
          lockKey: bucket.active.lockKey,
          command: bucket.active.command,
          elapsedMs: Date.now() - bucket.active.startedAt,
        });
      }
      for (const item of bucket.pending) {
        queued.push({
          id: item.id,
          lockKey: item.lockKey,
          command: item.command,
          waitingMs: Date.now() - item.enqueuedAt,
        });
      }
    }
    return {
      activeCount: active.length,
      queuedCount: queued.length,
      completedCount: this.completedCount,
      cancelledCount: this.cancelledCount,
      timeoutCount: this.timeoutCount,
      active,
      queued,
    };
  }
}

module.exports = {
  AppTaskQueue,
  resolveLockKey,
  normalizeLockToken,
};
