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
 * Lightweight cooperative cancellation token for scheduled desktop/browser actions.
 */
function createCancellationToken() {
  const listeners = new Set();
  const token = {
    cancelled: false,
    reason: null,
    cancelledAt: 0,
    cancel(reason = "cancelled") {
      if (token.cancelled) return false;
      token.cancelled = true;
      token.reason = String(reason || "cancelled");
      token.cancelledAt = Date.now();
      for (const fn of Array.from(listeners)) {
        try {
          fn(token.reason);
        } catch {}
      }
      listeners.clear();
      return true;
    },
    onCancel(fn) {
      if (typeof fn !== "function") return () => {};
      if (token.cancelled) {
        try {
          fn(token.reason);
        } catch {}
        return () => {};
      }
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    throwIfCancelled() {
      if (token.cancelled) {
        const err = new Error(token.reason || "cancelled");
        err.code = "TASK_CANCELLED";
        throw err;
      }
    },
  };
  return token;
}

/**
 * Resolve sorted multi-resource lock keys so pointer, keyboard, clipboard, UIA,
 * and background browser tabs never fight over shared resources and never deadlock.
 */
function resolveResourceLocks(route, { activeApp = "", command = "" } = {}) {
  const primary = resolveLockKey(route, { activeApp, command });
  const locks = new Set([primary]);

  if (route && route.kind) {
    const k = route.kind;
    if (k === "type_text" || k === "chord") {
      locks.add("resource:keyboard");
    } else if (k === "mouse_local" || k === "scroll") {
      locks.add("resource:pointer");
    } else if (k === "clipboard_op") {
      locks.add("resource:clipboard");
    } else if (k.startsWith("uia_") || k === "cursor_point") {
      locks.add("resource:uia");
      if (k === "cursor_point" && route.action === "type") {
        locks.add("resource:keyboard");
      }
    }
  }
  return Array.from(locks).sort();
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
  constructor({
    maxQueuePerLock = 12,
    maxTotalQueued = null,
    taskTimeoutMs = 45000,
    dedupTtlMs = 2500,
    onTimeout = null,
    isolateWorker = null,
  } = {}) {
    this.maxQueuePerLock = Math.max(1, Math.min(1024, Number(maxQueuePerLock) || 12));
    this.maxTotalQueued =
      maxTotalQueued !== null && maxTotalQueued !== undefined && Number(maxTotalQueued) > 0
        ? Math.max(1, Math.floor(Number(maxTotalQueued)))
        : this.maxQueuePerLock * 32;
    this.taskTimeoutMs = Math.max(10, Number(taskTimeoutMs) || 45000);
    this.dedupTtlMs = Math.max(0, Number(dedupTtlMs) || 2500);
    this.onTimeout = typeof onTimeout === "function" ? onTimeout : null;
    this.isolateWorker = typeof isolateWorker === "function" ? isolateWorker : null;
    this.nextTaskId = 1;
    this.locks = new Map(); // lockKey -> { active: task | null, pending: task[] }
    this.pendingMulti = []; // multi-lock tasks waiting for all lockKeys to be free
    this.idempotencyLedger = new Map(); // idempotencyKey -> { at, promise, result, inFlight }
    this.completedCount = 0;
    this.cancelledCount = 0;
    this.timeoutCount = 0;
    this.dedupSuppressedCount = 0;
  }

  _totalQueuedCount() {
    let total = this.pendingMulti.length;
    for (const b of this.locks.values()) {
      total += b.pending.length;
    }
    return total;
  }

  _pruneIdempotency() {
    if (!this.idempotencyLedger.size) return;
    const now = Date.now();
    for (const [k, entry] of this.idempotencyLedger.entries()) {
      if (!entry.inFlight && now - entry.at > this.dedupTtlMs) {
        this.idempotencyLedger.delete(k);
      }
    }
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
   * Enqueue an async task under `lockKey` (or sorted multi-resource `lockKeys`).
   * Supports `token` (CancellationToken), `deadlineAt` / `deadlineMs`, backpressure,
   * and `idempotencyKey` duplicate side-effect suppression.
   */
  enqueue({
    lockKey = "foreground",
    lockKeys = null,
    command = "",
    operationId = null,
    timeoutMs = null,
    deadlineAt = null,
    deadlineMs = null,
    token = null,
    idempotencyKey = null,
    isolateWorker = null,
    fn,
  }) {
    if (typeof fn !== "function") {
      return Promise.reject(new Error("task_fn_required"));
    }

    const keys =
      Array.isArray(lockKeys) && lockKeys.length > 0
        ? Array.from(new Set(lockKeys.map((k) => String(k || "foreground")))).sort()
        : [String(lockKey || "foreground")];
    const primaryKey = keys[0];

    // Pre-cancelled token check
    if (token && token.cancelled) {
      this.cancelledCount++;
      return Promise.resolve({
        ok: false,
        cancelled: true,
        error: "cancelled",
        lockKey: primaryKey,
        reply: `Cancelled before dispatch (${token.reason || "cancelled"}).`,
      });
    }

    // Exactly-once / idempotency duplicate suppression
    if (idempotencyKey) {
      this._pruneIdempotency();
      const idem = String(idempotencyKey);
      const prev = this.idempotencyLedger.get(idem);
      if (prev && (prev.inFlight || Date.now() - prev.at <= this.dedupTtlMs)) {
        this.dedupSuppressedCount++;
        if (prev.inFlight && prev.promise) {
          return prev.promise.then((r) => ({
            ...(r && typeof r === "object" ? r : { ok: Boolean(r) }),
            duplicateSuppressed: true,
            idempotencyKey: idem,
          }));
        }
        return Promise.resolve({
          ...(prev.result && typeof prev.result === "object" ? prev.result : { ok: true }),
          duplicateSuppressed: true,
          idempotencyKey: idem,
        });
      }
    }

    const enqueuedAt = Date.now();
    const effectiveDeadline =
      deadlineAt !== null && deadlineAt !== undefined
        ? Number(deadlineAt)
        : deadlineMs !== null && deadlineMs !== undefined
          ? enqueuedAt + Math.max(1, Number(deadlineMs))
          : null;

    if (effectiveDeadline !== null && enqueuedAt >= effectiveDeadline) {
      return Promise.resolve({
        ok: false,
        error: "deadline_exceeded",
        lockKey: primaryKey,
        reply: `Command expired before dispatch (deadline exceeded).`,
      });
    }

    // Backpressure checks
    if (this._totalQueuedCount() >= this.maxTotalQueued) {
      return Promise.resolve({
        ok: false,
        error: "queue_full",
        backpressure: true,
        lockKey: primaryKey,
        reply: `Too many requests queued across Skyfall (${this.maxTotalQueued} max).`,
      });
    }
    for (const k of keys) {
      const b = this._getBucket(k);
      if (b.pending.length >= this.maxQueuePerLock) {
        return Promise.resolve({
          ok: false,
          error: "queue_full",
          backpressure: true,
          lockKey: k,
          reply: `Too many requests queued for ${k} (${this.maxQueuePerLock} max).`,
        });
      }
    }

    const taskId = this.nextTaskId++;
    const wasQueued = keys.some((k) => {
      const b = this._getBucket(k);
      return Boolean(b.active || b.pending.length > 0);
    }) || this.pendingMulti.length > 0;
    const effectiveTimeoutMs =
      timeoutMs !== null && timeoutMs !== undefined ? Math.max(5, Number(timeoutMs)) : this.taskTimeoutMs;

    const runPromise = new Promise((resolve, reject) => {
      const task = {
        id: taskId,
        operationId: operationId ? String(operationId) : null,
        lockKey: primaryKey,
        lockKeys: keys,
        command: String(command || "").slice(0, 140),
        enqueuedAt,
        startedAt: null,
        deadlineAt: effectiveDeadline,
        deadlineTimer: null,
        token,
        unsubscribeToken: null,
        wasQueued,
        cancelled: false,
        drainingAfterTimeout: false,
        isolateWorker: typeof isolateWorker === "function" ? isolateWorker : null,
        timeoutMs: effectiveTimeoutMs,
        fn,
        resolve,
        reject,
      };

      if (effectiveDeadline !== null) {
        const waitLeft = Math.max(1, effectiveDeadline - enqueuedAt);
        task.deadlineTimer = setTimeout(() => {
          task.deadlineTimer = null;
          if (!task.startedAt && !task.cancelled) {
            task.cancelled = true;
            this._removePendingTask(task);
            task.resolve({
              ok: false,
              error: "deadline_exceeded",
              lockKey: primaryKey,
              lockKeys: keys,
              reply: `Skipped "${task.command}" because its deadline expired while waiting for ${keys.join(", ")}.`,
            });
          }
        }, waitLeft);
        if (typeof task.deadlineTimer.unref === "function") task.deadlineTimer.unref();
      }

      if (token && typeof token.onCancel === "function") {
        task.unsubscribeToken = token.onCancel((reason) => {
          if (!task.startedAt && !task.cancelled) {
            task.cancelled = true;
            if (task.deadlineTimer) {
              clearTimeout(task.deadlineTimer);
              task.deadlineTimer = null;
            }
            this.cancelledCount++;
            this._removePendingTask(task);
            task.resolve({
              ok: false,
              cancelled: true,
              error: "cancelled",
              lockKey: primaryKey,
              reply: `Cancelled queued command "${task.command}" (${reason || "cancelled"}).`,
            });
          }
        });
      }

      if (keys.length === 1) {
        this._getBucket(primaryKey).pending.push(task);
        this._pump(primaryKey);
      } else {
        this.pendingMulti.push(task);
        this._pumpMulti();
      }
    });

    if (idempotencyKey) {
      const idem = String(idempotencyKey);
      const rec = { at: enqueuedAt, inFlight: true, promise: runPromise, result: null };
      this.idempotencyLedger.set(idem, rec);
      runPromise
        .then((res) => {
          rec.inFlight = false;
          rec.at = Date.now();
          rec.result = res;
        })
        .catch(() => {
          this.idempotencyLedger.delete(idem);
        });
    }

    return runPromise;
  }

  _removePendingTask(task) {
    if (task.lockKeys.length === 1) {
      const b = this.locks.get(task.lockKey);
      if (b) {
        const idx = b.pending.indexOf(task);
        if (idx >= 0) b.pending.splice(idx, 1);
        if (!b.active && b.pending.length === 0) this.locks.delete(task.lockKey);
      }
    } else {
      const idx = this.pendingMulti.indexOf(task);
      if (idx >= 0) this.pendingMulti.splice(idx, 1);
    }
  }

  _pumpMulti() {
    if (!this.pendingMulti.length) return;
    for (let i = 0; i < this.pendingMulti.length; i++) {
      const task = this.pendingMulti[i];
      if (task.cancelled) {
        this.pendingMulti.splice(i, 1);
        i--;
        continue;
      }
      const allFree = task.lockKeys.every((k) => {
        const b = this.locks.get(k);
        return !b || (!b.active && b.pending.length === 0);
      });
      if (allFree) {
        this.pendingMulti.splice(i, 1);
        i--;
        this._executeTaskOnLocks(task);
      }
    }
  }

  async _executeTaskOnLocks(next) {
    if (next.deadlineTimer) {
      clearTimeout(next.deadlineTimer);
      next.deadlineTimer = null;
    }
    if (next.unsubscribeToken) {
      try { next.unsubscribeToken(); } catch {}
      next.unsubscribeToken = null;
    }
    if (next.cancelled || (next.token && next.token.cancelled)) {
      this._releaseLocks(next);
      return;
    }
    const now = Date.now();
    if (next.deadlineAt !== null && now >= next.deadlineAt) {
      next.resolve({
        ok: false,
        error: "deadline_exceeded",
        lockKey: next.lockKey,
        lockKeys: next.lockKeys,
        reply: `Skipped "${next.command}" because its deadline expired while waiting for ${next.lockKeys.join(", ")}.`,
      });
      this._releaseLocks(next);
      return;
    }

    for (const k of next.lockKeys) {
      this._getBucket(k).active = next;
    }
    next.startedAt = now;
    const waitedMs = Math.max(0, next.startedAt - next.enqueuedAt);
    const remainingToDeadline =
      next.deadlineAt !== null ? Math.max(5, next.deadlineAt - now) : next.timeoutMs;
    const effectiveWaitMs = Math.min(next.timeoutMs, remainingToDeadline);

    // Linked per-task cancellation token so cooperative workers abort on timeout or parent cancel.
    const taskToken = createCancellationToken();
    let unsubParent = null;
    if (next.token) {
      if (next.token.cancelled) taskToken.cancel(next.token.reason || "cancelled");
      else if (typeof next.token.onCancel === "function") {
        unsubParent = next.token.onCancel((r) => taskToken.cancel(r || "cancelled"));
      }
    }

    let timer = null;
    let workerSettled = false;
    let timedOut = false;
    let locksReleased = false;
    const safeRelease = () => {
      if (locksReleased) return;
      locksReleased = true;
      if (unsubParent) {
        try { unsubParent(); } catch {}
        unsubParent = null;
      }
      this._releaseLocks(next);
    };

    try {
      const execPromise = Promise.resolve()
        .then(() =>
          next.fn({
            taskId: next.id,
            lockKey: next.lockKey,
            lockKeys: next.lockKeys,
            queued: next.wasQueued,
            waitedMs,
            token: taskToken,
          })
        )
        .finally(() => {
          workerSettled = true;
          next.drainingAfterTimeout = false;
          if (timedOut) {
            safeRelease();
          }
        });
      execPromise.catch(() => {});

      const timeoutPromise = new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          next.drainingAfterTimeout = !workerSettled;
          const isDeadline = next.deadlineAt !== null && Date.now() >= next.deadlineAt;
          const errCode = isDeadline ? "deadline_exceeded" : "task_timeout";
          taskToken.cancel(errCode);
          this.timeoutCount++;
          if (this.onTimeout) {
            try {
              this.onTimeout({
                taskId: next.id,
                operationId: next.operationId || null,
                lockKey: next.lockKey,
                lockKeys: next.lockKeys,
                command: next.command,
                timeoutMs: effectiveWaitMs,
                workerStillActive: !workerSettled,
              });
            } catch {}
          }
          resolve({
            __skyfallTaskTimedOut: true,
            ok: false,
            error: errCode,
            lockKey: next.lockKey,
            reply: `Command timed out after ${effectiveWaitMs} ms; holding ${next.lockKeys.join(", ")} until active worker stops or is isolated.`,
          });
        }, effectiveWaitMs);
        if (typeof timer.unref === "function") timer.unref();
      });

      const result = await Promise.race([execPromise, timeoutPromise]);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }

      if (result && result.__skyfallTaskTimedOut) {
        const isolateFn = next.isolateWorker || this.isolateWorker;
        let isolated = false;
        if (!workerSettled && typeof isolateFn === "function") {
          try {
            const iso = await Promise.resolve(
              isolateFn({
                taskId: next.id,
                lockKey: next.lockKey,
                lockKeys: next.lockKeys,
                command: next.command,
              })
            );
            isolated = Boolean(iso && iso.isolated === true);
          } catch {
            isolated = false;
          }
        }
        if (workerSettled || isolated) {
          next.drainingAfterTimeout = false;
          safeRelease();
        }
        const { __skyfallTaskTimedOut, ...cleanTimeout } = result;
        next.resolve({
          ...cleanTimeout,
          queueMeta: {
            taskId: next.id,
            lockKey: next.lockKey,
            lockKeys: next.lockKeys,
            queued: next.wasQueued,
            waitedMs,
            timedOut: true,
            workerIsolated: Boolean(workerSettled || isolated),
            lockRetainedUntilStop: !workerSettled && !isolated,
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
              lockKeys: next.lockKeys,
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
      // CRITICAL (Upgrade 13): Never release conflicting resource locks while a timed-out writer is still active!
      if (!timedOut || workerSettled) {
        safeRelease();
      }
    }
  }

  /**
   * Explicitly mark a timed-out/quarantined lock's external worker as safely isolated
   * (e.g. after killing/restarting an external helper process) and pump waiting tasks.
   */
  markWorkerIsolated(lockKey) {
    const bucket = this.locks.get(String(lockKey || ""));
    if (!bucket || !bucket.active || !bucket.active.drainingAfterTimeout) {
      return { ok: false, isolated: false };
    }
    const stuckTask = bucket.active;
    stuckTask.drainingAfterTimeout = false;
    this._releaseLocks(stuckTask);
    return { ok: true, isolated: true, taskId: stuckTask.id };
  }

  _releaseLocks(task) {
    for (const k of task.lockKeys) {
      const bucket = this.locks.get(k);
      if (bucket && bucket.active === task) {
        bucket.active = null;
      }
    }
    this._pumpMulti();
    for (const k of task.lockKeys) {
      const bucket = this.locks.get(k);
      if (!bucket) continue;
      if (!bucket.active && bucket.pending.length > 0) {
        this._pump(k);
      } else if (!bucket.active && bucket.pending.length === 0) {
        this.locks.delete(k);
      }
    }
  }

  async _pump(lockKey) {
    const bucket = this.locks.get(lockKey);
    if (!bucket || bucket.active) return;

    const next = bucket.pending.shift();
    if (!next) {
      this.locks.delete(lockKey);
      this._pumpMulti();
      return;
    }

    if (next.cancelled || (next.token && next.token.cancelled)) {
      this._pump(lockKey);
      return;
    }

    await this._executeTaskOnLocks(next);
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
        if (task.deadlineTimer) {
          clearTimeout(task.deadlineTimer);
          task.deadlineTimer = null;
        }
        if (task.unsubscribeToken) {
          try { task.unsubscribeToken(); } catch {}
          task.unsubscribeToken = null;
        }
        count++;
        this.cancelledCount++;
        task.resolve({
          ok: false,
          error: "cancelled_by_stop",
          cancelled: true,
          cancelledBeforeExecution: true,
          ...(task.operationId ? { operationId: task.operationId } : {}),
          lockKey: k,
          reply: `Cancelled queued command "${task.command}".`,
        });
      }
      if (!bucket.active && bucket.pending.length === 0) {
        this.locks.delete(k);
      }
    }
    if (!lockKey && this.pendingMulti.length) {
      const multi = this.pendingMulti.splice(0, this.pendingMulti.length);
      for (const task of multi) {
        task.cancelled = true;
        if (task.deadlineTimer) {
          clearTimeout(task.deadlineTimer);
          task.deadlineTimer = null;
        }
        if (task.unsubscribeToken) {
          try { task.unsubscribeToken(); } catch {}
          task.unsubscribeToken = null;
        }
        count++;
        this.cancelledCount++;
        task.resolve({
          ok: false,
          error: "cancelled_by_stop",
          cancelled: true,
          cancelledBeforeExecution: true,
          ...(task.operationId ? { operationId: task.operationId } : {}),
          lockKey: task.lockKey,
          reply: `Cancelled queued command "${task.command}".`,
        });
      }
    } else if (lockKey && this.pendingMulti.length) {
      for (let i = this.pendingMulti.length - 1; i >= 0; i--) {
        const task = this.pendingMulti[i];
        if (task.lockKeys.includes(String(lockKey))) {
          this.pendingMulti.splice(i, 1);
          task.cancelled = true;
          if (task.deadlineTimer) {
            clearTimeout(task.deadlineTimer);
            task.deadlineTimer = null;
          }
          if (task.unsubscribeToken) {
            try { task.unsubscribeToken(); } catch {}
            task.unsubscribeToken = null;
          }
          count++;
          this.cancelledCount++;
          task.resolve({
            ok: false,
            error: "cancelled_by_stop",
            cancelled: true,
            cancelledBeforeExecution: true,
            ...(task.operationId ? { operationId: task.operationId } : {}),
            lockKey: task.lockKey,
            reply: `Cancelled queued command "${task.command}".`,
          });
        }
      }
    }
    return count;
  }

  status() {
    const activeById = new Map();
    const queued = [];
    for (const [, bucket] of this.locks.entries()) {
      if (bucket.active && !activeById.has(bucket.active.id)) {
        activeById.set(bucket.active.id, {
          id: bucket.active.id,
          ...(bucket.active.operationId ? { operationId: bucket.active.operationId } : {}),
          lockKey: bucket.active.lockKey,
          lockKeys: bucket.active.lockKeys,
          command: bucket.active.command,
          elapsedMs: Date.now() - bucket.active.startedAt,
        });
      }
      for (const item of bucket.pending) {
        queued.push({
          id: item.id,
          ...(item.operationId ? { operationId: item.operationId } : {}),
          lockKey: item.lockKey,
          lockKeys: item.lockKeys,
          command: item.command,
          waitingMs: Date.now() - item.enqueuedAt,
        });
      }
    }
    for (const item of this.pendingMulti) {
      queued.push({
        id: item.id,
        ...(item.operationId ? { operationId: item.operationId } : {}),
        lockKey: item.lockKey,
        lockKeys: item.lockKeys,
        command: item.command,
        waitingMs: Date.now() - item.enqueuedAt,
      });
    }
    const active = Array.from(activeById.values());
    return {
      activeCount: active.length,
      queuedCount: queued.length,
      completedCount: this.completedCount,
      cancelledCount: this.cancelledCount,
      timeoutCount: this.timeoutCount,
      dedupSuppressedCount: this.dedupSuppressedCount,
      active,
      queued,
    };
  }
}

module.exports = {
  AppTaskQueue,
  createCancellationToken,
  resolveLockKey,
  resolveResourceLocks,
  normalizeLockToken,
};
