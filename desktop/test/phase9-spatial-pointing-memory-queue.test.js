"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { DesktopBridge } = require("../src/desktop-bridge");
const { FollowUpMemory } = require("../src/followup-memory");
const { runParallelBatch } = require("../src/parallel-runner");
const { classifyCommand } = require("../src/router");
const { resolveSpatialWindow } = require("../src/spatial-windows");
const { AppTaskQueue, resolveLockKey } = require("../src/task-queue");
const { UiaClient } = require("../src/uia-client");

function httpJson(port, token, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers = { Authorization: `Bearer ${token}` };
    if (payload !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: "127.0.0.1", port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test("Phase 9 #1: Router classifies spatial window, cursor pointing, and follow-up commands without breaking existing routes", () => {
  // Spatial window commands
  assert.deepEqual(classifyCommand("switch to the window on the left"), {
    lane: "L0",
    kind: "spatial_window",
    action: "focus",
    direction: "left",
    anchorQuery: "",
  });
  assert.deepEqual(classifyCommand("close the app above Chrome"), {
    lane: "L0",
    kind: "spatial_window",
    action: "close",
    direction: "above",
    anchorQuery: "Chrome",
  });
  assert.deepEqual(classifyCommand("minimize the rightmost window"), {
    lane: "L0",
    kind: "spatial_window",
    action: "minimize",
    direction: "rightmost",
    anchorQuery: "",
  });

  // Cursor-context pointing commands ("this" / "here")
  assert.deepEqual(classifyCommand("click this"), { lane: "L1", kind: "cursor_point", action: "press" });
  assert.deepEqual(classifyCommand("read this"), { lane: "L1", kind: "cursor_point", action: "read" });
  assert.deepEqual(classifyCommand("what is under my cursor?"), { lane: "L1", kind: "cursor_point", action: "read" });
  assert.deepEqual(classifyCommand("focus here"), { lane: "L1", kind: "cursor_point", action: "focus" });
  assert.deepEqual(classifyCommand('type "hello world" here'), {
    lane: "L1",
    kind: "cursor_point",
    action: "type",
    text: "hello world",
  });

  // 8-step follow-up memory commands
  assert.deepEqual(classifyCommand("go back to that"), { lane: "L0", kind: "followup_return" });
  assert.deepEqual(classifyCommand("go back to Chrome"), { lane: "L0", kind: "followup_return", query: "Chrome" });
  assert.deepEqual(classifyCommand("no, the other one"), { lane: "L0", kind: "followup_other" });
  assert.deepEqual(classifyCommand("is it done?"), { lane: "L0", kind: "followup_check" });
  assert.deepEqual(classifyCommand("is the download finished?"), { lane: "L0", kind: "followup_check", query: "download" });
  assert.deepEqual(classifyCommand("do that again"), { lane: "L0", kind: "followup_repeat" });
  assert.deepEqual(classifyCommand("recent tasks"), { lane: "L0", kind: "followup_list" });

  // Regression checks: existing commands stay untouched
  assert.deepEqual(classifyCommand("go back"), { lane: "L0", kind: "chord", chord: "alt+left", label: "go back" });
  assert.deepEqual(classifyCommand("read this page"), { lane: "L2", kind: "cdp_read" });
  assert.deepEqual(classifyCommand("switch to Chrome"), { lane: "L0", kind: "focus_app", query: "Chrome" });
  assert.deepEqual(classifyCommand('type "hello"'), { lane: "L0", kind: "type_text", text: "hello" });
});

test("Phase 9 #2: Spatial window resolver handles 3-monitor geometry, anchors, edges, and runner-up candidates", () => {
  const wins = [
    { hwnd: 99, appName: "explorer", title: "Program Manager", foreground: false, rect: { x: -1440, y: -291, w: 5280, h: 3441 } },
    { hwnd: 101, appName: "spotify", title: "Spotify", foreground: false, rect: { x: -1440, y: 100, w: 1200, h: 800 } },
    { hwnd: 102, appName: "chrome", title: "Chrome — Docs", foreground: true, rect: { x: 100, y: 450, w: 1600, h: 600 } },
    { hwnd: 103, appName: "code", title: "VS Code", foreground: false, rect: { x: 120, y: 20, w: 1600, h: 380 } },
    { hwnd: 104, appName: "notepad", title: "Scratchpad", foreground: false, rect: { x: 2000, y: 100, w: 1200, h: 900 } },
  ];

  // Window above Chrome -> VS Code
  const aboveChrome = resolveSpatialWindow(wins, { direction: "above", anchorQuery: "Chrome" });
  assert.equal(aboveChrome.ok, true);
  assert.equal(aboveChrome.target.appName, "code");

  // Window on the left of foreground (Chrome) -> Spotify
  const leftOfFg = resolveSpatialWindow(wins, { direction: "left", foregroundHwnd: 102 });
  assert.equal(leftOfFg.ok, true);
  assert.equal(leftOfFg.target.appName, "spotify");

  // Window on the right of foreground (Chrome) -> Notepad
  const rightOfFg = resolveSpatialWindow(wins, { direction: "right", foregroundHwnd: 102 });
  assert.equal(rightOfFg.ok, true);
  assert.equal(rightOfFg.target.appName, "notepad");

  // Absolute rightmost / leftmost
  assert.equal(resolveSpatialWindow(wins, { direction: "rightmost" }).target.appName, "notepad");
  assert.equal(resolveSpatialWindow(wins, { direction: "leftmost" }).target.appName, "spotify");

  // Multiple candidates returned so "no, the other one" can cycle cleanly
  assert.ok(resolveSpatialWindow(wins, { direction: "right", anchorQuery: "Spotify" }).candidates.length >= 2);
});

test("Phase 9 #3: FollowUpMemory retains last 8 tasks in RAM, resolves return targets, and cycles alternatives", () => {
  const mem = new FollowUpMemory({ maxEntries: 8 });
  for (let i = 1; i <= 10; i++) {
    mem.record({
      command: `task ${i}`,
      lane: "L0",
      ok: true,
      appName: i === 5 ? "spotify" : "chrome",
      windowTitle: `Win ${i}`,
      hwnd: 1000 + i,
      alternatives:
        i === 10
          ? [
              { kind: "uia", n: 1, title: "Save Draft" },
              { kind: "uia", n: 2, title: "Save As" },
              { kind: "uia", n: 3, title: "Save Copy" },
            ]
          : [],
    });
  }

  // Strictly capped at 8 entries (tasks 3..10)
  assert.equal(mem.size(), 8);
  assert.equal(mem.list({ newestFirst: true })[0].command, "task 10");
  assert.equal(mem.list({ newestFirst: false })[0].command, "task 3");

  // Return by query finds Spotify from task 5
  const spot = mem.findForReturn("spotify");
  assert.equal(spot.hwnd, 1005);

  // Return excluding current window jumps to previous window
  const prev = mem.findForReturn("", { excludeHwnd: 1010 });
  assert.equal(prev.hwnd, 1009);

  // "no, the other one" cycles cleanly through alternatives 2 -> 3 -> 1
  const alt1 = mem.nextAlternative();
  assert.equal(alt1.candidate.title, "Save As");
  assert.equal(alt1.index, 1);
  const alt2 = mem.nextAlternative();
  assert.equal(alt2.candidate.title, "Save Copy");
  const alt3 = mem.nextAlternative();
  assert.equal(alt3.candidate.title, "Save Draft");
});

test("Phase 9 #4: AppTaskQueue runs independent locks concurrently, queues same-app tasks FIFO, and cancels queued tasks on Stop", async () => {
  const queue = new AppTaskQueue();
  assert.equal(resolveLockKey(classifyCommand("set volume 50")), "lane:audio");
  assert.equal(resolveLockKey(classifyCommand("switch to Chrome")), "app:chrome");
  assert.equal(resolveLockKey(classifyCommand("switch to Notepad")), "app:notepad");

  const trace = [];
  const pChrome1 = queue.enqueue({
    lockKey: "app:chrome",
    command: "chrome step 1",
    fn: async () => {
      trace.push("chrome1:start");
      await new Promise((r) => setTimeout(r, 60));
      trace.push("chrome1:end");
      return { ok: true };
    },
  });
  const pAudio = queue.enqueue({
    lockKey: "lane:audio",
    command: "set volume 50",
    fn: async () => {
      trace.push("audio:start");
      await new Promise((r) => setTimeout(r, 15));
      trace.push("audio:end");
      return { ok: true };
    },
  });
  const pChrome2 = queue.enqueue({
    lockKey: "app:chrome",
    command: "chrome step 2",
    fn: async () => {
      trace.push("chrome2:start");
      await new Promise((r) => setTimeout(r, 15));
      trace.push("chrome2:end");
      return { ok: true };
    },
  });

  const liveStatus = queue.status();
  assert.equal(liveStatus.activeCount, 2);
  assert.equal(liveStatus.queuedCount, 1);

  const [r1, rAudio, r2] = await Promise.all([pChrome1, pAudio, pChrome2]);
  assert.equal(r1.ok, true);
  assert.equal(rAudio.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r2.queueMeta.queued, true);
  // Audio finished before Chrome 1 finished (true parallel execution across different locks)
  assert.ok(trace.indexOf("audio:end") < trace.indexOf("chrome1:end"));
  // Chrome 2 started strictly after Chrome 1 ended (per-app lock FIFO safety)
  assert.ok(trace.indexOf("chrome1:end") < trace.indexOf("chrome2:start"));

  // Cancel queued tasks on hard Stop
  let releaseBlocker;
  const blocker = queue.enqueue({
    lockKey: "app:notepad",
    command: "slow notepad",
    fn: () => new Promise((r) => { releaseBlocker = () => r({ ok: true }); }),
  });
  const waiting = queue.enqueue({
    lockKey: "app:notepad",
    command: "queued notepad",
    fn: async () => ({ ok: true }),
  });
  const cancelled = queue.cancelQueued();
  assert.equal(cancelled, 1);
  const wRes = await waiting;
  assert.equal(wRes.ok, false);
  assert.equal(wRes.error, "cancelled_by_stop");
  releaseBlocker();
  await blocker;

  // Parallel runner respects injected taskQueue seamlessly
  const batch = await runParallelBatch(["set volume 50", "clean clipboard"], {
    classify: classifyCommand,
    taskQueue: queue,
    executeOne: async (cmd) => ({ ok: true, reply: cmd }),
  });
  assert.equal(batch.ok, true);
  assert.equal(batch.parallelCount, 2);
});

test("Phase 9 #5: DesktopBridge exposes read-only /v1/memory & /v1/queue and native skyfall-uia.exe supports at_cursor + foregroundHwnd", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p9-"));
  const bridgeFile = path.join(tmpDir, "bridge.json");
  const bridge = new DesktopBridge({
    bridgeFile,
    onGetScope: async () => ({ readOnly: true }),
    onMemory: async () => ({ ok: true, count: 1, maxEntries: 8, entries: [{ command: "switch to Chrome" }] }),
    onQueue: async () => ({ ok: true, activeCount: 0, queuedCount: 0, active: [], queued: [] }),
  });
  const { port } = await bridge.start();
  try {
    const memRes = await httpJson(port, bridge.token, "GET", "/v1/memory");
    assert.equal(memRes.status, 200);
    assert.equal(memRes.body.ok, true);
    assert.equal(memRes.body.count, 1);

    const qRes = await httpJson(port, bridge.token, "GET", "/v1/queue");
    assert.equal(qRes.status, 200);
    assert.equal(qRes.body.ok, true);
    assert.equal(qRes.body.queuedCount, 0);
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Native compiled skyfall-uia.exe live integration check
  const uia = new UiaClient();
  try {
    const ping = await uia.ping();
    assert.equal(ping.ok, true);
    assert.equal(ping.version, "3.0");
    assert.equal(ping.cursorPointAvailable, true);

    const wins = await uia.windows({ selfPid: process.pid });
    assert.equal(wins.ok, true);
    assert.equal(typeof wins.foregroundHwnd, "number");
    assert.ok(Array.isArray(wins.windows));

    const cur = await uia.atCursor({ action: "inspect", selfPid: process.pid });
    assert.equal(typeof cur.x, "number");
    assert.equal(typeof cur.y, "number");
    assert.ok(cur.elapsedMs < 1500);
  } finally {
    uia.close();
  }
});
