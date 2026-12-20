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

const { AppTaskQueue, resolveLockKey } = require("./task-queue");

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

function splitCompoundCommand(rawText) {
  const text = String(rawText || "").trim();
  if (!text) return [];
  // Do NOT split shell commands (`shell ...` or `! ...`) which legitimately use `;`
  if (/^(?:shell|ps|powershell|run\s+command|!)\b/i.test(text)) return [text];
  // Split on `;` or explicit ` and also ` / ` then ` outside double quotes
  const parts = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
      continue;
    }
    if (!inQuotes && ch === ";") {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  if (parts.length > 1) return parts;

  // Also check explicit natural separators outside quotes: " and also " or " then "
  if (!text.includes('"')) {
    const nat = text.split(/\s+(?:and\s+also|then)\s+/i).map((s) => s.trim()).filter(Boolean);
    if (nat.length > 1) return nat;
  }
  return [text];
}

function isParallelSafeRoute(route) {
  return Boolean(route && PARALLEL_SAFE_KINDS.has(route.kind));
}

async function runParallelBatch(commands, { classify, executeOne, mode = null, maxCommands = 12, taskQueue = null, activeApp = "" } = {}) {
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
    const lockKey = resolveLockKey(route, { activeApp, command });
    return { index, command, route, lockKey, parallel: isParallelSafeRoute(route) };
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
        command: item.command,
        fn: () => executeOne(item.command, { mode, isBatchChild: true }),
      });
      results[item.index] = { index: item.index, command: item.command, lockKey: item.lockKey, parallel: true, ...res };
    })
  );

  const serialTask = (async () => {
    for (const item of serialItems) {
      try {
        const res = await queue.enqueue({
          lockKey: "foreground",
          command: item.command,
          fn: () => executeOne(item.command, { mode, isBatchChild: true }),
        });
        results[item.index] = { index: item.index, command: item.command, lockKey: item.lockKey, parallel: false, ...res };
      } catch (err) {
        results[item.index] = {
          index: item.index,
          command: item.command,
          lockKey: item.lockKey,
          parallel: false,
          ok: false,
          error: String((err && err.message) || err),
        };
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
