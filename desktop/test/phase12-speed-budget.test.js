"use strict";

/**
 * Speed-Budget Regression Lock.
 * These tests fail the build if Skyfall's own local hot paths get slower than their budgets,
 * so future changes can't quietly add latency.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { DesktopBridge } = require("../src/desktop-bridge");
const { FollowUpMemory } = require("../src/followup-memory");
const { classifyCommand } = require("../src/router");
const { SnapshotCache, isReadOnlyRoute } = require("../src/snapshot-cache");
const { resolveSpatialWindow } = require("../src/spatial-windows");
const { AppTaskQueue } = require("../src/task-queue");
const { UiaClient } = require("../src/uia-client");

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

test("Phase 12 #1: SnapshotCache coalesces walks, serves warm hits in <2 ms, and invalidates safely", async () => {
  let fetches = 0;
  let fg = 1001;
  let clock = 10_000;
  const cache = new SnapshotCache({
    fetchSnapshot: async () => {
      fetches++;
      await new Promise((r) => setTimeout(r, 25));
      return { ok: true, hwnd: fg, elements: [{ n: 1, title: "File" }] };
    },
    getForegroundHwnd: () => fg,
    now: () => clock,
    prewarmDelayMs: 0,
  });

  // 5 concurrent refreshes -> exactly 1 native walk
  const results = await Promise.all(Array.from({ length: 5 }, () => cache.refresh()));
  assert.equal(fetches, 1);
  assert.ok(results.every((r) => r && r.ok));

  // Warm hit: same window, young snapshot, no Skyfall action since -> instant
  clock += 100;
  const t0 = nowMs();
  const hit = await cache.get({ maxAgeMs: 250 });
  const hitMs = nowMs() - t0;
  assert.equal(hit.cached, true);
  assert.equal(fetches, 1);
  assert.ok(hitMs < 2, `warm hit took ${hitMs.toFixed(3)} ms`);

  // Too old -> fresh walk
  clock += 400;
  assert.equal((await cache.get({ maxAgeMs: 250 })).cached, false);
  assert.equal(fetches, 2);

  // Different foreground window -> fresh walk
  clock += 10;
  fg = 2002;
  assert.equal((await cache.get({ maxAgeMs: 5000 })).cached, false);
  assert.equal(fetches, 3);

  // A Skyfall action after the snapshot -> fresh walk
  clock += 10;
  cache.noteMutation();
  clock += 10;
  assert.equal((await cache.get({ maxAgeMs: 5000 })).cached, false);
  assert.equal(fetches, 4);

  // Unknown foreground handle -> never trust cache (fail-safe)
  clock += 10;
  fg = 0;
  assert.equal(cache.isFresh(5000), false);

  // A Skyfall action that lands DURING a walk invalidates that walk's result
  fg = 3003;
  clock += 10;
  const pending = cache.refresh();
  clock += 5;
  cache.noteMutation();
  clock += 5;
  await pending;
  assert.equal(cache.isFresh(5000), false);

  // Read-only vs. UI-changing classification
  assert.equal(isReadOnlyRoute(classifyCommand("list tabs")), true);
  assert.equal(isReadOnlyRoute(classifyCommand("read this")), true);
  assert.equal(isReadOnlyRoute(classifyCommand("recent tasks")), true);
  assert.equal(isReadOnlyRoute(classifyCommand("click Submit")), false);
  assert.equal(isReadOnlyRoute(classifyCommand("switch to Chrome")), false);
  assert.equal(isReadOnlyRoute(classifyCommand("type hello")), false);
  assert.equal(isReadOnlyRoute(null), false);
});

test("Phase 12 #2: Local decision hot paths stay inside 1-2 ms budgets", () => {
  const commands = [
    "switch to Chrome",
    "close all tabs except the first 3",
    "click Submit",
    "switch to the window on the left",
    "close the app above Chrome",
    "read this",
    "go back to that",
    "set volume 50",
    "type hello world",
    "compare the red chart with the spreadsheet",
  ];
  for (let i = 0; i < 200; i++) classifyCommand(commands[i % commands.length]); // warm-up
  const N = 5000;
  let t0 = nowMs();
  for (let i = 0; i < N; i++) classifyCommand(commands[i % commands.length]);
  const routeAvg = (nowMs() - t0) / N;
  assert.ok(routeAvg < 0.1, `router avg ${routeAvg.toFixed(4)} ms > 0.1 ms budget`);

  const wins = Array.from({ length: 48 }, (_, i) => ({
    hwnd: 100 + i,
    appName: `app${i}`,
    title: `Window ${i}`,
    foreground: i === 20,
    rect: { x: (i % 8) * 500 - 1440, y: Math.floor(i / 8) * 300, w: 480, h: 280 },
  }));
  t0 = nowMs();
  for (let i = 0; i < 1000; i++) resolveSpatialWindow(wins, { direction: "left", foregroundHwnd: 120 });
  const spatialAvg = (nowMs() - t0) / 1000;
  assert.ok(spatialAvg < 1, `spatial avg ${spatialAvg.toFixed(4)} ms > 1 ms budget`);

  const mem = new FollowUpMemory({ maxEntries: 8 });
  t0 = nowMs();
  for (let i = 0; i < 5000; i++) {
    mem.record({ command: `task ${i}`, ok: true, appName: "chrome", hwnd: i + 1 });
    mem.findForReturn("chrome");
  }
  const memAvg = (nowMs() - t0) / 5000;
  assert.ok(memAvg < 0.1, `memory avg ${memAvg.toFixed(4)} ms > 0.1 ms budget`);
});

test("Phase 12 #3: Per-app task queue adds <1 ms overhead per command under load", async () => {
  const queue = new AppTaskQueue({ maxQueuePerLock: 64 });
  const N = 600;
  const t0 = nowMs();
  await Promise.all(
    Array.from({ length: N }, (_, i) =>
      queue.enqueue({ lockKey: `app:${i % 10}`, command: `noop ${i}`, fn: async () => ({ ok: true }) })
    )
  );
  const avg = (nowMs() - t0) / N;
  assert.ok(avg < 1, `queue overhead avg ${avg.toFixed(4)} ms > 1 ms budget`);
  assert.equal(queue.status().completedCount, N);
});

test("Phase 12 #4: Loopback bridge round-trip median stays under 5 ms", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p12-"));
  const bridge = new DesktopBridge({
    bridgeFile: path.join(tmpDir, "bridge.json"),
    onStatus: async () => ({ running: true }),
  });
  const { port } = await bridge.start();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const call = () =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port, path: "/v1/status", method: "GET", agent, headers: { Authorization: `Bearer ${bridge.token}` } },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        }
      );
      req.on("error", reject);
      req.end();
    });
  try {
    for (let i = 0; i < 10; i++) await call(); // warm-up
    const samples = [];
    for (let i = 0; i < 60; i++) {
      const t0 = nowMs();
      assert.equal(await call(), 200);
      samples.push(nowMs() - t0);
    }
    const med = median(samples);
    assert.ok(med < 5, `bridge median ${med.toFixed(3)} ms > 5 ms budget`);
  } finally {
    agent.destroy();
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 12 #5: Native UIA helper round-trip and cached window list stay fast", async () => {
  const uia = new UiaClient();
  try {
    await uia.ping();
    const pings = [];
    for (let i = 0; i < 25; i++) {
      const t0 = nowMs();
      await uia.ping();
      pings.push(nowMs() - t0);
    }
    const pingMed = median(pings);
    assert.ok(pingMed < 5, `native ping median ${pingMed.toFixed(3)} ms > 5 ms budget`);

    await uia.windows({ selfPid: process.pid }); // fills process-identity cache
    const winTimes = [];
    for (let i = 0; i < 5; i++) {
      const t0 = nowMs();
      const res = await uia.windows({ selfPid: process.pid });
      winTimes.push(nowMs() - t0);
      assert.equal(res.ok, true);
    }
    const winMed = median(winTimes);
    assert.ok(winMed < 60, `cached window list median ${winMed.toFixed(2)} ms > 60 ms budget`);
  } finally {
    uia.close();
  }
});

test("Phase 12 #6: Cold screenshot path (privacy scan + masked native capture) stays under 200 ms", async () => {
  const uia = new UiaClient();
  try {
    await uia.ping();
    const totals = [];
    for (let i = 0; i < 5; i++) {
      const t0 = nowMs();
      const scan = await uia.privacyScan({ selfPid: process.pid });
      assert.equal(scan.ok, true);
      assert.ok(Array.isArray(scan.passwordRects));
      assert.equal(typeof scan.appName, "string");
      assert.equal(typeof scan.windowTitle, "string");
      const shot = await uia.capture({
        x: 0,
        y: 0,
        w: 1920,
        h: 1080,
        outW: 1280,
        outH: 720,
        quality: 75,
        passwordRects: scan.passwordRects,
        privateFrame: null,
      });
      assert.equal(shot.ok, true);
      totals.push(nowMs() - t0);
    }
    const med = median(totals);
    assert.ok(med < 200, `cold screenshot path median ${med.toFixed(1)} ms > 200 ms budget`);
  } finally {
    uia.close();
  }
});
