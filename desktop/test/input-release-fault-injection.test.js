"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");

const { createWin32Driver, VK } = require("../src/win32");
const { CommandExecutor } = require("../src/executor");
const { CancellationController } = require("../src/safety-engine");

const INPUT_SIZE = 40;
const INPUT_MOUSE = 0;
const INPUT_KEYBOARD = 1;
const KEYEVENTF_KEYUP = 0x0002;
const MOUSEEVENTF_LEFTDOWN = 0x0002;
const MOUSEEVENTF_LEFTUP = 0x0004;
const MOUSEEVENTF_RIGHTUP = 0x0010;
const MOUSEEVENTF_MIDDLEUP = 0x0040;

function decodeInputs(count, buf) {
  const events = [];
  for (let i = 0; i < count; i++) {
    const off = i * INPUT_SIZE;
    const type = buf.readUInt32LE(off);
    if (type === INPUT_MOUSE) {
      const dx = buf.readInt32LE(off + 8);
      const dy = buf.readInt32LE(off + 12);
      const mouseData = buf.readUInt32LE(off + 16);
      const flags = buf.readUInt32LE(off + 20);
      const isUp = Boolean(flags & (MOUSEEVENTF_LEFTUP | MOUSEEVENTF_RIGHTUP | MOUSEEVENTF_MIDDLEUP));
      const isDown = Boolean(flags & MOUSEEVENTF_LEFTDOWN);
      events.push({ type: "mouse", dx, dy, mouseData, flags, isUp, isDown });
    } else if (type === INPUT_KEYBOARD) {
      const vk = buf.readUInt16LE(off + 8);
      const scan = buf.readUInt16LE(off + 10);
      const flags = buf.readUInt32LE(off + 12);
      const isUp = Boolean(flags & KEYEVENTF_KEYUP);
      events.push({ type: "key", vk, scan, flags, isUp, isDown: !isUp });
    }
  }
  return events;
}

/**
 * Controlled Koffi mock driving the REAL production createWin32Driver(mockKoffi).
 */
function createControlledWin32(opts = {}) {
  const sentLog = [];
  const state = {
    fgHwnd: opts.fgHwnd ?? 101,
    windowAlive: opts.windowAlive ?? true,
    physicalDownVks: new Set(opts.physicalDownVks || []),
    cursor: { x: 200, y: 200 },
    clipped: false,
    sendInputHook: opts.sendInputHook || null,
  };

  const fns = {
    "int SetCursorPos(int x, int y)": (x, y) => {
      state.cursor = { x, y };
      return 1;
    },
    "int GetCursorPos(_Out_ uint8_t *pt)": (buf) => {
      buf.writeInt32LE(state.cursor.x, 0);
      buf.writeInt32LE(state.cursor.y, 4);
      return 1;
    },
    "uint32_t SendInput(uint32_t count, const void *inputs, int cbSize)": (count, buf, cbSize) => {
      assert.equal(cbSize, INPUT_SIZE);
      const decoded = decodeInputs(count, buf);
      sentLog.push(decoded);
      if (typeof state.sendInputHook === "function") {
        const res = state.sendInputHook(decoded, sentLog.length, count);
        if (typeof res === "number") return res;
      }
      return count;
    },
    "void *GetForegroundWindow()": () => (state.fgHwnd ? { addr: state.fgHwnd } : null),
    "int GetWindowTextW(void *hwnd, _Out_ uint8_t *buf, int maxCount)": () => 0,
    "int SetForegroundWindow(void *hwnd)": () => 1,
    "int GetClassNameW(void *hwnd, _Out_ uint8_t *buf, int maxCount)": () => 0,
    "int16_t GetAsyncKeyState(int vKey)": (vk) => (state.physicalDownVks.has(vk) ? -32768 : 0),
    "int GetSystemMetrics(int nIndex)": (idx) => {
      if (idx === 76 || idx === 77) return 0;
      if (idx === 78) return 1920;
      if (idx === 79) return 1080;
      return 0;
    },
    "int ClipCursor(const void *rect)": (rect) => {
      state.clipped = Boolean(rect);
      return 1;
    },
    "int GetWindowDisplayAffinity(void *hwnd, _Out_ uint32_t *affinity)": (_h, out) => {
      out[0] = 0x11;
      return 1;
    },
    "int SetWindowDisplayAffinity(void *hwnd, uint32_t affinity)": () => 1,
    "void * __stdcall WindowFromPoint(int x, int y)": () => (state.fgHwnd ? { addr: state.fgHwnd } : null),
    "void * __stdcall GetAncestor(void *hwnd, uint32_t flags)": (h) => h,
    "uint32_t GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)": (_h, out) => {
      out[0] = 4242;
      return 1;
    },
    "int IsWindow(void *hwnd)": () => (state.windowAlive ? 1 : 0),
  };

  const mockKoffi = {
    load: () => ({
      func: (sig) => {
        if (!Object.prototype.hasOwnProperty.call(fns, sig)) {
          throw new Error(`Unmocked Win32 signature: ${sig}`);
        }
        return fns[sig];
      },
    }),
    address: (ptr) => (ptr && typeof ptr.addr === "number" ? ptr.addr : Number(ptr) || 0),
    decode: (buf) => buf,
  };

  const driver = createWin32Driver(mockKoffi);
  return { driver, sentLog, state };
}

function createBridgeHarness(t, win32Driver) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-rel-bridge-"));
  t.after(() => {
    if (win32Driver && typeof win32Driver.stopHeldRecovery === "function") {
      win32Driver.stopHeldRecovery();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const filename = require.resolve("../src/main.js");
  const load = createRequire(filename);
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } };
  const app = { commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
  const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
  const env = {
    hwnd: 101,
    pid: 4242,
    appName: "notepad",
    title: "Untitled - Notepad",
    windowOpen: true,
  };
  const sandbox = {
    env,
    dir,
    injectedWin32: win32Driver,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Buffer,
    process: Object.assign(new EventEmitter(), { argv: ["--smoke"], pid: 999 }),
    require(name) {
      if (name === "electron") return { app, screen };
      return load(name);
    },
  };
  vm.runInNewContext(
    fs.readFileSync(filename, "utf8") +
      `
    store = new SettingsStore(dir);
    store.update({ mode: "drive", driveConsent: true, confirmations: false });
    activeMode = "drive";
    workflows = new WorkflowStore(dir);
    metrics = new MetricsTracker();
    win32 = injectedWin32;
    uia = {
      focused: async () => env.windowOpen
        ? ({ ok: true, hwnd: env.hwnd, pid: env.pid, appName: env.appName, windowTitle: env.title, isSelf: false })
        : ({ ok: false, error: "no_foreground_window" }),
      snapshot: async () => env.windowOpen
        ? ({ ok: true, hwnd: env.hwnd, pid: env.pid, appName: env.appName, windowTitle: env.title, elements: [] })
        : ({ ok: false, elements: [] }),
      windows: async () => ({ ok: true, windows: env.windowOpen ? [{ hwnd: env.hwnd, pid: env.pid, appName: env.appName, title: env.title }] : [] }),
    };
    executor = new CommandExecutor({ win32, uiaClient: uia, selfPid: 999 });
    env.do = handleBridgeDo;
    env.stop = () => {
      const released = triggerHardStop("mcp");
      const cleanup = (released && released.cleanup) || null;
      return {
        ok: !(released && released.ok === false),
        stopped: true,
        ...(released && released.ok === false ? { error: "input_release_failed" } : {}),
        released: Array.isArray(released) ? [...released] : [],
        cleanup,
      };
    };
    env.setShield = handleBridgeSetShield;
    env.status = handleBridgeStatus;
  `,
    sandbox,
    { filename }
  );
  return env;
}

test("Case 1: Key release succeeds immediately and clears ownership", (t) => {
  const { driver } = createControlledWin32();
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());
  driver.holdKey("shift");
  assert.deepEqual(driver.heldNames(), [`vk:${VK.shift}`]);

  const res = driver.releaseKey("shift");
  assert.equal(res.ok, true);
  assert.equal(res.status, "released");
  assert.equal(res.released, true);
  assert.equal(res.retryAttempts, 0);
  assert.deepEqual(res.remaining, []);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 2: Mouse release succeeds immediately and clears ownership", async (t) => {
  const { driver } = createControlledWin32();
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());
  let stopped = false;
  const dragPromise = driver.drag(100, 100, 300, 300, {
    steps: 8,
    stepDelayMs: 5,
    shouldStop: () => stopped,
  });
  stopped = true;
  const dragRes = await dragPromise;
  assert.equal(dragRes.interrupted, true);
  assert.deepEqual(driver.heldNames(), []);
  assert.equal(driver.isAgentMouseDown(), false);
});

test("Case 3: Key release fails once and succeeds on retry", (t) => {
  let failNextKeyUp = 1;
  const { driver } = createControlledWin32({
    sendInputHook(events) {
      if (events.some((e) => e.type === "key" && e.isUp) && failNextKeyUp > 0) {
        failNextKeyUp -= 1;
        return 0; // Simulate transient UIPI/SendInput failure
      }
      return events.length;
    },
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  driver.holdKey("ctrl");
  assert.deepEqual(driver.heldNames(), [`vk:${VK.ctrl}`]);

  const res = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(res.ok, true);
  assert.equal(res.status, "released");
  assert.equal(res.retryAttempts, 1);
  assert.deepEqual([...res], [`vk:${VK.ctrl}`]);
  assert.deepEqual(res.failed, []);
  assert.deepEqual(res.remaining, []);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 4: Mouse release fails once and succeeds on retry", async (t) => {
  let failMouseUp = 1;
  const { driver } = createControlledWin32({
    sendInputHook(events, _idx, count) {
      if (events.some((e) => e.type === "mouse" && e.isUp) && failMouseUp > 0) {
        failMouseUp -= 1;
        return 0;
      }
      return count;
    },
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  // Abort drag on step 1 -> triggers releaseAll(), where 1st mouse-up fails and 2nd succeeds
  const dragRes = await driver.drag(120, 120, 260, 260, {
    steps: 4,
    stepDelayMs: 2,
    shouldStop: () => true,
  });
  assert.equal(dragRes.interrupted, true);
  assert.notEqual(dragRes.error, "input_release_failed");
  assert.equal(driver.isAgentMouseDown(), false);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 5: Both key and mouse releases fail permanently — ownership is retained and retry attempts occur", async (t) => {
  let blockReleases = false;
  const { driver, sentLog } = createControlledWin32({
    sendInputHook(events, _idx, count) {
      if (blockReleases && events.some((e) => e.isUp)) {
        return 0;
      }
      return count;
    },
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  driver.holdKey("shift");
  // Start a drag that throws mid-move while releases are blocked
  let failMoveOnce = true;
  const origHook = driver;
  assert.ok(origHook);
  blockReleases = true;
  await assert.rejects(
    async () => {
      await driver.drag(100, 100, 200, 200, {
        steps: 4,
        stepDelayMs: 2,
        shouldStop: () => {
          if (failMoveOnce) {
            failMoveOnce = false;
            throw new Error("mid_drag_abort");
          }
          return false;
        },
      });
    },
    /mid_drag_abort/
  );

  // Both mouse:left and vk:16 MUST still be owned!
  assert.equal(driver.isAgentMouseDown(), true);
  assert.deepEqual(driver.heldNames(), ["mouse:left", `vk:${VK.shift}`]);

  const callsBeforeSecond = sentLog.length;
  const second = driver.releaseAll({ scheduleRecovery: false });
  const retryCalls = sentLog.length - callsBeforeSecond;
  assert.ok(retryCalls >= 2, `Expected second releaseAll() to retry both held items, saw ${retryCalls} calls`);
  assert.equal(second.ok, false);
  assert.equal(second.status, "failed");
  assert.deepEqual([...second], []);
  assert.deepEqual(second.failed, ["mouse:left", `vk:${VK.shift}`]);
  assert.deepEqual(second.remaining, ["mouse:left", `vk:${VK.shift}`]);

  // Now unblock native SendInput and confirm subsequent recovery clears ownership!
  blockReleases = false;
  const third = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(third.ok, true);
  assert.equal(third.status, "released");
  assert.deepEqual([...third], ["mouse:left", `vk:${VK.shift}`]);
  assert.deepEqual(third.remaining, []);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 6: Partial success with one unresolved key reports partial_failure and retains only unresolved key", (t) => {
  const { driver } = createControlledWin32({
    sendInputHook(events, _idx, count) {
      // Fail keyup for Alt (VK.alt = 0x12), allow Shift (VK.shift = 0x10)
      if (events.some((e) => e.type === "key" && e.isUp && e.vk === VK.alt)) {
        return 0;
      }
      return count;
    },
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  driver.holdKey("shift");
  driver.holdKey("alt");
  const res = driver.releaseAll({ scheduleRecovery: false });

  assert.equal(res.ok, false);
  assert.equal(res.status, "partial_failure");
  assert.deepEqual([...res], [`vk:${VK.shift}`]);
  assert.deepEqual(res.failed, [`vk:${VK.alt}`]);
  assert.deepEqual(res.remaining, [`vk:${VK.alt}`]);
  assert.deepEqual(driver.heldNames(), [`vk:${VK.alt}`]);
});

test("Case 7: Repeated cleanup after successful release is a clean idempotent no-op", (t) => {
  const { driver, sentLog } = createControlledWin32();
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  driver.holdKey("ctrl");
  const first = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(first.ok, true);
  assert.deepEqual([...first], [`vk:${VK.ctrl}`]);

  const countAfterFirst = sentLog.length;
  const second = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(second.ok, true);
  assert.equal(second.status, "clean");
  assert.deepEqual([...second], []);
  assert.deepEqual(second.remaining, []);
  assert.equal(sentLog.length, countAfterFirst, "Repeated cleanup must emit zero SendInput calls");
});

test("Case 8: Emergency cleanup succeeds even when the destination window has closed", async (t) => {
  const { driver } = createControlledWin32();
  const env = createBridgeHarness(t, driver);

  const holdRes = await env.do({
    command: "hold shift",
    mode: "drive",
    expectedDestination: { hwnd: 101, pid: 4242, appName: "notepad" },
  });
  assert.equal(holdRes.ok, true);
  assert.deepEqual(driver.heldNames(), [`vk:${VK.shift}`]);

  // Simulate destination closing completely
  env.windowOpen = false;
  const relRes = await env.do({ command: "release shift", mode: "drive" });
  assert.equal(relRes.ok, true);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 9: Emergency cleanup succeeds after foreground window replacement while new mutations are blocked", async (t) => {
  const { driver } = createControlledWin32();
  const env = createBridgeHarness(t, driver);

  const holdRes = await env.do({
    command: "hold shift",
    mode: "drive",
    expectedDestination: { hwnd: 101, pid: 4242, appName: "notepad" },
  });
  assert.equal(holdRes.ok, true);
  assert.deepEqual(driver.heldNames(), [`vk:${VK.shift}`]);

  // Foreground replaced by different HWND/PID/app
  env.hwnd = 909;
  env.pid = 7777;
  env.appName = "calc";
  const blockedHold = await env.do({
    command: "hold ctrl",
    mode: "drive",
    expectedDestination: { hwnd: 101, pid: 4242, appName: "notepad" },
  });
  assert.equal(blockedHold.ok, false);

  const relAll = await env.do({ command: "release all", mode: "drive" });
  assert.equal(relAll.ok, true);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 10: Privacy Shield activation triggers cleanup and allows emergency release while paused", async (t) => {
  const { driver } = createControlledWin32();
  const env = createBridgeHarness(t, driver);

  driver.holdKey("shift");
  assert.deepEqual(driver.heldNames(), [`vk:${VK.shift}`]);

  // Activating Privacy Shield pause automatically stops & releases held input
  env.setShield({ paused: true });
  assert.deepEqual(driver.heldNames(), []);

  // Even if an input was held while paused, explicit release all still executes
  driver.holdKey("ctrl");
  const relWhilePaused = await env.do({ command: "release all", mode: "drive" });
  assert.equal(relWhilePaused.ok, true);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 11: Executor abort and CancellationController propagate failed release accurately", async (t) => {
  let blockUp = true;
  const { driver } = createControlledWin32({
    sendInputHook(events, _idx, count) {
      if (blockUp && events.some((e) => e.isUp)) return 0;
      return count;
    },
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  const exec = new CommandExecutor({ win32: driver, selfPid: 999 });
  driver.holdKey("shift");

  const controller = new CancellationController();
  const cancelRes = controller.cancelAll("test_abort", {
    abortExecutor: () => exec.abort(),
  });
  assert.equal(exec.aborted, true);
  assert.equal(cancelRes.releaseOk, false);
  assert.deepEqual(cancelRes.cleanup.failed, [`vk:${VK.shift}`]);
  assert.deepEqual(cancelRes.cleanup.remaining, [`vk:${VK.shift}`]);
  assert.deepEqual(driver.heldNames(), [`vk:${VK.shift}`]);

  // Explicit executor release command also reports ok: false when release fails
  const execRelFail = await exec.executeOne({ cmd_id: "r1", line: "release all" }, "drive");
  assert.equal(execRelFail.ok, false);
  assert.equal(execRelFail.error, "input_release_failed");

  blockUp = false;
  const execRelOk = await exec.executeOne({ cmd_id: "r2", line: "release all" }, "drive");
  assert.equal(execRelOk.ok, true);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 12: Failed drag retains mouse ownership when release also fails, and releases on recovery", async (t) => {
  let stepMoves = 0;
  let blockAllAfterDown = false;
  const { driver } = createControlledWin32({
    sendInputHook(events, _idx, count) {
      if (events.some((e) => e.type === "mouse" && e.isDown)) {
        blockAllAfterDown = true;
        return count;
      }
      if (blockAllAfterDown) {
        stepMoves += 1;
        return 0; // Both move and cleanup mouse-up fail
      }
      return count;
    },
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  const exec = new CommandExecutor({
    win32: driver,
    uiaClient: {
      focused: async () => ({ ok: true, hwnd: 101, windowId: "101", isSelf: false }),
    },
    selfPid: 999,
  });
  exec.setContext({ windowId: "101" });

  const res = await exec.executeOne({ cmd_id: "d1", line: "drag 100 100 250 250" }, "drive");
  assert.equal(res.ok, false);
  assert.ok(stepMoves >= 1);
  assert.equal(driver.isAgentMouseDown(), true);
  assert.deepEqual(driver.heldNames(), ["mouse:left"]);
  assert.ok(res.cleanup && res.cleanup.ok === false);

  blockAllAfterDown = false;
  const rec = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(rec.ok, true);
  assert.equal(driver.isAgentMouseDown(), false);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 13: Native adapter unavailable reports failure on explicit release instead of false success", async () => {
  const execNoWin32 = new CommandExecutor({ win32: null, selfPid: 999 });
  const relRes = await execNoWin32.executeOne({ cmd_id: "no_w32", line: "release all" }, "drive");
  assert.equal(relRes.ok, false);
  assert.equal(relRes.error, "win32_unavailable");
  assert.equal(relRes.cleanup.status, "adapter_unavailable");

  const abortRes = execNoWin32.abort();
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.status, "adapter_unavailable");
});

test("Case 14: Multiple simultaneous held keys release cleanly and track order/counts", (t) => {
  const { driver } = createControlledWin32();
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  driver.holdKey("ctrl");
  driver.holdKey("shift");
  driver.holdKey("alt");
  assert.equal(driver.heldNames().length, 3);

  const res = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(res.ok, true);
  assert.equal(res.status, "released");
  assert.equal(res.length, 3);
  assert.deepEqual(res.remaining, []);
  assert.deepEqual(driver.heldNames(), []);
});

test("Case 15: No Skyfall-owned input — user-held physical keys remain completely untouched", (t) => {
  // User is physically holding Shift and 'A' on their hardware keyboard
  const { driver, sentLog } = createControlledWin32({
    physicalDownVks: [VK.shift, VK.a],
  });
  t.after(() => driver.stopHeldRecovery && driver.stopHeldRecovery());

  assert.equal(driver.isAnyUserModifierDown(), true);
  assert.equal(driver.isAnyUserKeyDown(), true);
  assert.deepEqual(driver.heldNames(), []);

  const singleRel = driver.releaseKey("shift");
  assert.equal(singleRel.ok, true);
  assert.equal(singleRel.status, "already_released");
  assert.equal(singleRel.released, false);
  assert.equal(sentLog.length, 0, "Must never emit synthetic keyup for user-owned physical key");

  const allRel = driver.releaseAll({ scheduleRecovery: false });
  assert.equal(allRel.ok, true);
  assert.equal(allRel.status, "clean");
  assert.equal(allRel.length, 0);
  assert.equal(sentLog.length, 0, "releaseAll() with empty registry must emit zero SendInput events");
});
