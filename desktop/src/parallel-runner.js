"use strict";

/**
 * Parallel Multi-Lane Execution Fan-Out Engine.
 *
 * Splits compound commands (`cmd1; cmd2`, `cmd1 and also cmd2`) or explicit batch arrays
 * into independent parallel-safe lanes (Browser Companion DOM/tabs, Windows Audio,
 * Clipboard Intelligence, 3-Monitor Workspaces, Background UIA tab ops, Routines) vs.
 * foreground-exclusive actions (focus_app, keyboard chords, typing).
 *
 * Runs all parallel-safe actions concurrently via Promise.allSettled while keeping
 * foreground-exclusive steps strictly ordered so your physical mouse stays free.
 */

const { AppTaskQueue, resolveLockKey, resolveResourceLocks } = require("./task-queue");
const { decomposeCompoundInstruction } = require("./instruction-stream");

const PARALLEL_SAFE_KINDS = new Set([
  "browser_tabs_list",
  "browser_tabs_close",
  "browser_tabs_select",
  "ext_close_duplicates",
  "ext_group_tabs",
  "ext_mute_tab",
  "cdp_tabs",
  "cdp_inspect",
  "cdp_read",
  "cdp_act",
  "workspace_list",
  "workspace_save",
  "workspace_apply",
  "audio_list",
  "audio_switch",
  "audio_volume",
  "audio_mute",
  "clipboard_op",
  "routine_op",
  "atlas_sync",
  "show_numbers",
  "clear_overlay",
]);

function splitCompoundCommand(rawText, { classify = null } = {}) {
  const text = String(rawText || "").trim();
  if (!text) return [];
  // Do NOT split shell commands (`shell ...` or `! ...`) which legitimately use `;`
  if (/^(?:shell|ps|powershell|run\s+command|!)\b/i.test(text)) return [text];

  const decomposed = decomposeCompoundInstruction(text, { classify, status: "final" });
  if (decomposed.isCompound) {
    return decomposed.clauses.map((c) => c.text).filter(Boolean);
  }
  return [text];
}

function isParallelSafeRoute(route) {
  return Boolean(route && PARALLEL_SAFE_KINDS.has(route.kind));
}

async function runParallelBatch(
  commands,
  {
    classify,
    executeOne,
    mode = null,
    maxCommands = 12,
    taskQueue = null,
    activeApp = "",
    forceSequential = false,
  } = {}
) {
  const t0 = Date.now();
  const list = (Array.isArray(commands) ? commands : [])
    .map((c) => String(c || "").trim())
    .filter(Boolean)
    .slice(0, maxCommands);

  if (!list.length) {
    return { ok: false, error: "empty_batch", results: [], elapsedMs: 0, parallelCount: 0, serialCount: 0 };
  }

  const annotated = list.map((command, index) => {
    const route = typeof classify === "function" ? classify(command) : null;
    const lockKeys = resolveResourceLocks(route, { activeApp, command });
    const lockKey = lockKeys[0] || resolveLockKey(route, { activeApp, command });
    return {
      index,
      command,
      route,
      lockKey,
      lockKeys,
      parallel: !forceSequential && isParallelSafeRoute(route),
    };
  });

  const parallelItems = annotated.filter((x) => x.parallel);
  const serialItems = annotated.filter((x) => !x.parallel);
  const results = new Array(list.length);
  const queue = taskQueue || new AppTaskQueue();

  // Run independent parallel-safe lanes simultaneously while per-lock queues serialize any colliding resources.
  const parallelTask = Promise.allSettled(
    parallelItems.map(async (item) => {
      const res = await queue.enqueue({
        lockKey: item.lockKey,
        lockKeys: item.lockKeys,
        command: item.command,
        fn: () => executeOne(item.command, { mode, isBatchChild: true }),
      });
      results[item.index] = { index: item.index, command: item.command, lockKey: item.lockKey, lockKeys: item.lockKeys, parallel: true, ...res };
    })
  );

  const serialTask = (async () => {
    let abortRemaining = false;
    for (const item of serialItems) {
      if (abortRemaining) {
        results[item.index] = {
          index: item.index,
          command: item.command,
          lockKey: item.lockKey,
          parallel: false,
          ok: false,
          skipped: true,
          error: "prerequisite_failed",
          reply: `Skipped "${item.command}" because the preceding step did not succeed.`,
        };
        continue;
      }
      try {
        const res = await queue.enqueue({
          lockKey: forceSequential ? item.lockKey : "foreground",
          command: item.command,
          fn: () => executeOne(item.command, { mode, isBatchChild: true, sequentialStep: forceSequential }),
        });
        results[item.index] = { index: item.index, command: item.command, lockKey: item.lockKey, parallel: false, ...res };
        if (forceSequential && (!res || !res.ok)) {
          abortRemaining = true;
        }
      } catch (err) {
        results[item.index] = {
          index: item.index,
          command: item.command,
          lockKey: item.lockKey,
          parallel: false,
          ok: false,
          error: String((err && err.message) || err),
        };
        if (forceSequential) abortRemaining = true;
      }
    }
  })();

  await Promise.all([parallelTask, serialTask]);

  for (let i = 0; i < results.length; i++) {
    if (!results[i]) {
      results[i] = { index: i, command: list[i], parallel: true, ok: false, error: "execution_failed" };
    }
  }

  const okCount = results.filter((r) => r && r.ok).length;
  const sumMs = results.reduce((acc, r) => acc + (Number(r.elapsedMs) || 0), 0);
  const elapsedMs = Date.now() - t0;

  return {
    ok: okCount === results.length,
    partialOk: okCount > 0 && okCount < results.length,
    total: results.length,
    succeeded: okCount,
    parallelCount: parallelItems.length,
    serialCount: serialItems.length,
    elapsedMs,
    savedMs: Math.max(0, sumMs - elapsedMs),
    results,
    reply: `Ran ${okCount}/${results.length} commands (${parallelItems.length} in parallel) in ${elapsedMs} ms`,
  };
}

module.exports = {
  PARALLEL_SAFE_KINDS,
  splitCompoundCommand,
  isParallelSafeRoute,
  runParallelBatch,
};
