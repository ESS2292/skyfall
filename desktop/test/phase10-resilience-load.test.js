"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { DesktopBridge } = require("../src/desktop-bridge");
const { FollowUpMemory } = require("../src/followup-memory");
const { CrashShield, ReconnectBackoff, measureEventLoopLagMs, redactErrorText } = require("../src/resilience");
const { AppTaskQueue } = require("../src/task-queue");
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

// Skyfall's own timers never keep a program open by themselves. Stand in for the running app.
const appRunning = setInterval(() => {}, 1000);
test.after(() => clearInterval(appRunning));

test("Phase 10 #1: Heavy multitasking load test (120 concurrent tasks across 6 lanes + per-app FIFO integrity)", async () => {
  const queue = new AppTaskQueue({ maxQueuePerLock: 32, taskTimeoutMs: 5000 });
  const locks = ["app:chrome", "app:claude", "app:code", "lane:audio", "lane:clipboard", "browser:chrome:tab:docs"];
  const perLockOrder = new Map(locks.map((k) => [k, []]));
  const expectedPerLock = new Map(locks.map((k) => [k, []]));

  const t0 = Date.now();
  const promises = [];
  for (let i = 0; i < 120; i++) {
    const lockKey = locks[i % locks.length];
    const seq = expectedPerLock.get(lockKey).length;
    expectedPerLock.get(lockKey).push(seq);
    promises.push(
      queue.enqueue({
        lockKey,
        command: `${lockKey} #${seq}`,
        fn: async () => {
          await new Promise((r) => setTimeout(r, 2 + (i % 4)));
          perLockOrder.get(lockKey).push(seq);
          return { ok: true, seq };
        },
      })
    );
  }

  const results = await Promise.all(promises);
  const elapsedMs = Date.now() - t0;

  assert.equal(results.length, 120);
  assert.ok(results.every((r) => r && r.ok === true));
  for (const key of locks) {
    assert.deepEqual(perLockOrder.get(key), expectedPerLock.get(key), `FIFO violation on ${key}`);
  }
  // 120 tasks x ~3.5ms serial would take ~420ms; across 6 locks concurrently must finish quickly
  assert.ok(elapsedMs < 1500, `Expected fast concurrent completion, took ${elapsedMs}ms`);

  const status = queue.status();
  assert.equal(status.activeCount, 0);
  assert.equal(status.queuedCount, 0);
  assert.equal(status.completedCount, 120);
});

test("Phase 10 #2: Hung-task watchdog retains conflicting lock until worker stops or is safely isolated, while healthy lanes run freely", async () => {
  let timeouts = 0;
  let isolatedFlag = false;
  const order = [];
  const queue = new AppTaskQueue({
    taskTimeoutMs: 60,
    onTimeout: () => {
      timeouts++;
    },
    isolateWorker: async ({ lockKey }) => {
      if (lockKey === "app:frozen" && isolatedFlag) {
        return { isolated: true };
      }
      return { isolated: false };
    },
  });

  // 1) Uncooperative slow writer on "app:slow": times out at 40ms, but conflicting task B waits until A actually finishes at 110ms
  const slowA = queue.enqueue({
    lockKey: "app:slow",
    command: "slow writer A",
    timeoutMs: 40,
    fn: async () => {
      await new Promise((r) => setTimeout(r, 110));
      order.push("A finished");
      return { ok: true };
    },
  });
  const afterA = queue.enqueue({
    lockKey: "app:slow",
    command: "writer B",
    fn: async () => {
      order.push("B started");
      return { ok: true };
    },
  });
  const [resA, resB] = await Promise.all([slowA, afterA]);
  assert.equal(resA.ok, false);
  assert.equal(resA.error, "task_timeout");
  assert.equal(resA.queueMeta.lockRetainedUntilStop, true);
  assert.equal(resB.ok, true);
  assert.deepEqual(order, ["A finished", "B started"]);

  // 2) Truly hung external worker on "app:frozen": healthy lock runs in parallel; once isolated, "app:frozen" recovers
  isolatedFlag = true;
  const stuckPromise = queue.enqueue({
    lockKey: "app:frozen",
    command: "hang forever",
    fn: () => new Promise(() => {}),
  });
  const parallelHealthy = queue.enqueue({
    lockKey: "app:healthy",
    command: "independent app",
    fn: async () => ({ ok: true, reply: "parallel_ok" }),
  });
  const nextPromise = queue.enqueue({
    lockKey: "app:frozen",
    command: "next healthy command after worker isolation",
    fn: async () => ({ ok: true, reply: "recovered" }),
  });

  const [stuckRes, healthyRes, nextRes] = await Promise.all([stuckPromise, parallelHealthy, nextPromise]);
  assert.equal(stuckRes.ok, false);
  assert.equal(stuckRes.error, "task_timeout");
  assert.equal(stuckRes.queueMeta.timedOut, true);
  assert.equal(stuckRes.queueMeta.workerIsolated, true);
  assert.equal(healthyRes.ok, true);
  assert.equal(nextRes.ok, true);
  assert.equal(nextRes.reply, "recovered");
  assert.ok(timeouts >= 2);
});

test("Phase 10 #3: CrashShield catches process exceptions/rejections, redacts secrets, and measures zero-idle lag", async () => {
  const fakeProcess = new EventEmitter();
  const logged = [];
  const shield = new CrashShield({
    maxErrors: 10,
    onError: (entry) => logged.push(entry),
  });
  const uninstall = shield.install(fakeProcess);
  try {
    fakeProcess.emit(
      "uncaughtException",
      new Error("Request failed with Authorization: Bearer secret_token_1234567890abcdef and skyfall-pair:56213:abcdef0123456789")
    );
    fakeProcess.emit("unhandledRejection", new Error("Upstream key sk-1234567890abcdef1234 failed"));

    const stats = shield.stats();
    assert.equal(stats.counters.uncaughtExceptions, 1);
    assert.equal(stats.counters.unhandledRejections, 1);
    assert.equal(logged.length, 2);
    assert.ok(!JSON.stringify(stats).includes("secret_token_1234567890abcdef"));
    assert.ok(!JSON.stringify(stats).includes("abcdef0123456789"));
    assert.ok(!JSON.stringify(stats).includes("sk-1234567890abcdef1234"));
    assert.ok(redactErrorText("Bearer supersecret123456").includes("[REDACTED]"));

    const lagMs = await measureEventLoopLagMs();
    assert.equal(typeof lagMs, "number");
    assert.ok(lagMs >= 0 && lagMs < 500);
  } finally {
    uninstall();
  }

  // Exponential backoff scheduler recovers cleanly and stops timers on reset
  const backoff = new ReconnectBackoff({ baseMs: 50, maxMs: 200, maxAttempts: 3 });
  let attempts = 0;
  await new Promise((resolve) => {
    backoff.schedule(async (n) => {
      attempts = n;
      setImmediate(resolve);
      return true;
    });
  });
  assert.equal(attempts, 1);
  assert.equal(backoff.attempts, 0); // auto-reset on success
});

test("Phase 10 #4: Native UiaClient survives unexpected helper crash mid-flight and auto-respawns cleanly", async () => {
  const uia = new UiaClient();
  try {
    const ping1 = await uia.ping();
    assert.equal(ping1.ok, true);
    const oldPid = ping1.pid;

    // Kill the helper process brutally to simulate an OS/app crash
    uia.proc.kill();
    await new Promise((r) => setTimeout(r, 120));

    // Next request must auto-respawn a brand-new native helper seamlessly
    const ping2 = await uia.ping();
    assert.equal(ping2.ok, true);
    assert.notEqual(ping2.pid, oldPid);
    assert.equal(uia.stats().running, true);
  } finally {
    uia.close();
  }
});

test("Phase 10 #5: DesktopBridge withstands 50 concurrent HTTP requests, redacts 500 errors, and serves /v1/health", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p10-"));
  const bridgeFile = path.join(tmpDir, "bridge.json");
  const mem = new FollowUpMemory({ maxEntries: 8 });
  mem.record({ command: "switch to Chrome", lane: "L0", ok: true, appName: "chrome" });

  const bridge = new DesktopBridge({
    bridgeFile,
    onGetScope: async () => ({ readOnly: true }),
    onHealth: async () => ({ ok: true, healthy: true, eventLoopLagMs: await measureEventLoopLagMs(), idleGpuPct: 0 }),
    onMemory: async () => ({ ok: true, count: mem.size(), entries: mem.list() }),
    onDoctor: async () => {
      throw new Error("boom with Bearer topsecret9999999999");
    },
  });

  const { port } = await bridge.start();
  try {
    // 50 concurrent mixed reads hitting the loopback bridge at once
    const burst = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        httpJson(port, bridge.token, "GET", i % 2 === 0 ? "/v1/health" : "/v1/memory")
      )
    );
    assert.ok(burst.every((r) => r.status === 200 && r.body.ok === true));

    // Handler exception returns safe redacted 500 JSON without crashing the server
    const errRes = await httpJson(port, bridge.token, "GET", "/v1/doctor");
    assert.equal(errRes.status, 500);
    assert.equal(errRes.body.ok, false);
    assert.ok(!errRes.body.error.includes("topsecret9999999999"));
    assert.ok(errRes.body.error.includes("[REDACTED]"));

    // Bridge stays healthy immediately after error
    const afterRes = await httpJson(port, bridge.token, "GET", "/v1/health");
    assert.equal(afterRes.status, 200);
    assert.equal(afterRes.body.healthy, true);
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 10 #6: Native skyfall-uia.exe captures screen via Win32 GDI with password blackout in fast low-latency path", async () => {
  const uia = new UiaClient();
  try {
    const ping = await uia.ping();
    assert.equal(ping.ok, true);
    assert.equal(ping.nativeCaptureAvailable, true);

    const shot = await uia.capture({
      x: 0,
      y: 0,
      w: 1280,
      h: 720,
      outW: 640,
      outH: 360,
      quality: 75,
      passwordRects: [{ x: 100, y: 100, w: 240, h: 40 }],
    });
    assert.equal(shot.ok, true);
    assert.equal(shot.via, "native-gdi");
    assert.equal(shot.width, 640);
    assert.equal(shot.height, 360);
    assert.equal(shot.passwordRectsMasked, 1);
    assert.ok(typeof shot.jpegBase64 === "string" && shot.jpegBase64.length > 500);
    // Valid JPEG SOI header (0xFF 0xD8)
    const buf = Buffer.from(shot.jpegBase64, "base64");
    assert.equal(buf[0], 0xff);
    assert.equal(buf[1], 0xd8);
    assert.ok(shot.elapsedMs < 500, `Expected fast native capture, got ${shot.elapsedMs}ms`);
  } finally {
    uia.close();
  }
});
