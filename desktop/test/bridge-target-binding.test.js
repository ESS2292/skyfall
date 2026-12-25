"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");

const { DesktopBridge } = require("../src/desktop-bridge");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-bridge-bind-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function httpJson(method, port, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const isPost = method === "POST";
    const raw = isPost ? JSON.stringify(body || {}) : null;
    const headers = {};
    if (isPost) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(raw);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ hostname: "127.0.0.1", port, path: urlPath, method, headers }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, raw: data });
        }
      });
    });
    req.on("error", reject);
    if (raw) req.write(raw);
    req.end();
  });
}

async function createBridgeHarness(t, opts = {}) {
  const dir = tempDir(t);
  const srcRoot = opts.srcRoot || path.resolve(__dirname, "..", "src");
  const filename = path.join(srcRoot, "main.js");
  const load = createRequire(filename);
  const display = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } };
  const app = { commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
  const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
  const makeWinId = (pid, hwnd) =>
    crypto.createHash("sha256").update(`${pid}:1:${hwnd}`).digest("hex").slice(0, 32);
  const state = {
    appName: "Notepad",
    hwnd: 11,
    pid: 50,
    windowTitle: "Test Window A",
    windowId: makeWinId(50, 11),
    makeWinId,
    focus: { id: "edit1", elementId: "edit1", isEditable: true },
    closed: false,
    reads: 0,
    pointerX: 12,
    effects: [],
    onFocusedRead: null,
  };
  if (typeof opts.setup === "function") opts.setup(state);

  const sandbox = {
    state,
    dir,
    setTimeout,
    clearTimeout,
    Buffer,
    console,
    process: Object.assign(new EventEmitter(), { argv: ["--smoke"], pid: 100 }),
    require(name) {
      if (name === "electron") return { app, screen };
      return load(name);
    },
  };

  const executorPath = path.join(srcRoot, "executor.js");
  vm.runInNewContext(
    fs.readFileSync(filename, "utf8") +
      `
    store = new SettingsStore(dir);
    store.update({ driveConsent: true });
    workflows = new WorkflowStore(dir);
    metrics = new MetricsTracker();
    win32 = {
      getForegroundTitle: () => state.closed ? "" : state.windowTitle,
      getForegroundHwnd: () => state.closed ? 0 : state.hwnd,
      getCursorPos: () => ({ x: state.pointerX, y: 12 }),
      windowFromPoint: (x) => state.closed ? 0 : (x > 200 ? 99 : state.hwnd),
      getRootHwnd: (hwnd) => hwnd,
      clickAt: (x, y, button, count) => state.effects.push({ kind: "mouse", x, y, button, count, hwnd: state.hwnd, pid: state.pid }),
      scroll: (dx, dy) => state.effects.push({ kind: "scroll", dx, dy, hwnd: state.hwnd, pid: state.pid }),
      pressChord: (chord) => state.effects.push({ kind: "chord", chord, hwnd: state.hwnd, pid: state.pid }),
      typeText: async (text) => {
        state.effects.push({ kind: "type", text, hwnd: state.hwnd, pid: state.pid, field: state.focus && state.focus.id });
        return { ok: true, typedChars: text.length };
      },
    };
    uia = {
      snapshot: async () => state.closed ? { ok: false, error: "window_closed" } : ({ ok: true, ...state, elements: [] }),
      focused: async () => {
        state.reads = (state.reads || 0) + 1;
        if (typeof state.onFocusedRead === "function") state.onFocusedRead(state);
        if (state.closed) return { ok: false, error: "window_closed" };
        return { ok: true, ...state };
      },
      windows: async () => ({
        ok: true,
        querySucceeded: true,
        complete: true,
        truncated: false,
        windows: state.closed
          ? []
          : [{ hwnd: state.hwnd, pid: state.pid, appName: state.appName, title: state.windowTitle, windowId: state.makeWinId(state.pid, state.hwnd) }],
      }),
      windowState: async (arg = {}) => {
        if (state.closed || Number(arg.hwnd) !== state.hwnd) {
          return { ok: true, querySucceeded: true, hwnd: Number(arg.hwnd || 0), exists: false, handleReused: false };
        }
        const liveId = state.makeWinId(state.pid, state.hwnd);
        return {
          ok: true,
          querySucceeded: true,
          hwnd: state.hwnd,
          pid: state.pid,
          appName: state.appName,
          title: state.windowTitle,
          windowId: liveId,
          exists: true,
          visible: true,
          minimized: false,
          maximized: false,
          restored: true,
          hasModalDialog: false,
          handleReused: Boolean(
            (arg.expectedPid && Number(arg.expectedPid) !== state.pid) ||
              (arg.expectedWindowId && String(arg.expectedWindowId) !== liveId)
          ),
        };
      },
      browserTabs: async () => ({ ok: true, tabs: [] }),
      find: async (arg = {}) => {
        const liveId = state.makeWinId(state.pid, state.hwnd);
        if (arg.windowId && String(arg.windowId) !== liveId) {
          return { ok: false, error: "stale_target", matches: [] };
        }
        return {
          ok: true,
          windowId: liveId,
          matches: state.closed ? [] : [{ n: 1, cx: 12, cy: 12, title: "Details", score: 100, x: 1, y: 1, w: 22, h: 22 }],
        };
      },
      act: async (arg = {}) => {
        const liveId = state.makeWinId(state.pid, state.hwnd);
        if (arg.windowId && String(arg.windowId) !== liveId) {
          return { ok: false, error: "stale_target" };
        }
        state.effects.push({ kind: "uia_act", arg, hwnd: state.hwnd, pid: state.pid });
        return { ok: true };
      },
      capture: () => {},
      ocr: () => {},
      focusApp: async () => ({ ok: true, hwnd: state.hwnd }),
    };
    executor = new (require(${JSON.stringify(executorPath)}).CommandExecutor)({ win32, uiaClient: uia });
    lastUiaSnapshot = { ...state };
    getUiaSnapshotFast = async () => ({ snapshot: state.closed ? null : { ...state } });
    refreshUiaSnapshot = async () => state.closed ? null : state;
    Object.assign(state, {
      bridgeHandlers: {
        onDo: handleBridgeDo,
        onWindows: handleBridgeWindows,
        onBatch: handleBridgeBatch,
        onWorkflows: handleBridgeWorkflows,
      },
      setQueue: (q) => { appTaskQueue = q; },
    });
  `,
    sandbox,
    { filename }
  );

  const bridgeFile = path.join(dir, "skyfall-desktop-bridge.json");
  const bridge = new DesktopBridge({ bridgeFile, ...state.bridgeHandlers });
  const { port } = await bridge.start();
  t.after(async () => {
    await bridge.close();
  });
  return { state, port, token: bridge.token };
}

const COMMANDS = ["type hello", "press enter", "left click", "scroll down", "click Details"];

test("HTTP /v1/windows exposes target identity with hwnd and pid", async (t) => {
  const { port, token } = await createBridgeHarness(t);
  const res = await httpJson("GET", port, "/v1/windows", null, token);
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.target.hwnd, 11);
  assert.equal(res.json.target.pid, 50);
  assert.equal(res.json.target.appName, "Notepad");
  assert.equal(res.json.hwnd, 11);
  assert.equal(res.json.pid, 50);
});

test("HTTP /v1/do with stable target executes each command once and reports targetedWindow", async (t) => {
  for (const command of COMMANDS) {
    const { state, port, token } = await createBridgeHarness(t);
    const winRes = await httpJson("GET", port, "/v1/windows", null, token);
    const target = winRes.json.target;
    const res = await httpJson("POST", port, "/v1/do", { command, mode: "drive", target }, token);
    assert.equal(res.status, 200, command);
    assert.equal(res.json.ok, true, `${command}: ${JSON.stringify(res.json)}`);
    assert.equal(state.effects.length, 1, command);
    assert.equal(state.effects[0].hwnd, 11, command);
    assert.equal(state.effects[0].pid, 50, command);
    assert.ok(res.json.targetedWindow, `${command} must include targetedWindow`);
    assert.equal(res.json.targetedWindow.hwnd, 11, command);
    assert.equal(res.json.targetedWindow.pid, 50, command);
  }
});

test("HTTP /v1/do with closed target before execution produces zero effects", async (t) => {
  for (const command of COMMANDS) {
    const { state, port, token } = await createBridgeHarness(t);
    const target = { hwnd: 11, pid: 50, appName: "Notepad" };
    state.closed = true;
    const res = await httpJson("POST", port, "/v1/do", { command, mode: "drive", target }, token);
    assert.equal(res.status, 200, command);
    assert.equal(res.json.ok, false, command);
    assert.equal(res.json.targetedWindow, null, command);
    assert.deepEqual(state.effects, [], command);
  }
});

test("HTTP /v1/do with replaced PID or changed active window produces zero effects", async (t) => {
  for (const command of COMMANDS) {
    const replaced = await createBridgeHarness(t);
    replaced.state.pid = 999;
    const res1 = await httpJson(
      "POST",
      replaced.port,
      "/v1/do",
      { command, mode: "drive", target: { hwnd: 11, pid: 50, appName: "Notepad" } },
      replaced.token
    );
    assert.equal(res1.status, 200, command);
    assert.equal(res1.json.ok, false, command);
    assert.equal(res1.json.error, "destination_pid_mismatch", command);
    assert.deepEqual(replaced.state.effects, [], command);

    const switched = await createBridgeHarness(t);
    switched.state.hwnd = 99;
    switched.state.pid = 90;
    switched.state.appName = "Other";
    const res2 = await httpJson(
      "POST",
      switched.port,
      "/v1/do",
      { command, mode: "drive", target: { hwnd: 11, pid: 50, appName: "Notepad" } },
      switched.token
    );
    assert.equal(res2.status, 200, command);
    assert.equal(res2.json.ok, false, command);
    assert.equal(res2.json.error, "destination_window_mismatch", command);
    assert.deepEqual(switched.state.effects, [], command);
  }
});

test("HTTP /v1/do without target binds at arrival and rejects if active window changes while queued", async (t) => {
  for (const command of COMMANDS) {
    const { state, port, token } = await createBridgeHarness(t);
    state.setQueue({
      enqueue: async ({ fn }) => {
        state.hwnd = 99;
        state.pid = 90;
        state.appName = "Other";
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const res = await httpJson("POST", port, "/v1/do", { command, mode: "drive" }, token);
    assert.equal(res.status, 200, command);
    assert.equal(res.json.ok, false, command);
    assert.equal(res.json.error, "destination_window_mismatch", command);
    assert.equal(res.json.targetedWindow, null, command);
    assert.deepEqual(state.effects, [], command);
  }
});

test("HTTP /v1/do rejects malformed targets with HTTP 400 and zero effects", async (t) => {
  const badTargets = [
    "hwnd:11",
    {},
    { hwnd: 11 },
    { pid: 50 },
    { hwnd: "11", pid: 50 },
    { hwnd: 0, pid: 50 },
    { hwnd: 11, pid: -1 },
    { hwnd: 11, pid: 50, documentId: "" },
    { hwnd: 11, pid: 50, url: "https://example.org/a", documentId: "https://example.org/b" },
    { hwnd: 11, pid: 50, tabId: {} },
  ];
  for (const command of COMMANDS) {
    const { state, port, token } = await createBridgeHarness(t);
    for (const target of badTargets) {
      const res = await httpJson("POST", port, "/v1/do", { command, mode: "drive", target }, token);
      assert.equal(res.status, 400, `${command} ${JSON.stringify(target)}`);
      assert.equal(res.json.ok, false);
      assert.deepEqual(state.effects, []);
    }
    const both = await httpJson(
      "POST",
      port,
      "/v1/do",
      { command, mode: "drive", target: { hwnd: 11, pid: 50 }, expectedDestination: { hwnd: 11, pid: 50 } },
      token
    );
    assert.equal(both.status, 400, command);
    assert.deepEqual(state.effects, [], command);
  }
});

test("HTTP /v1/batch and /v1/workflows reject malformed targets and honor explicit target", async (t) => {
  const { state, port, token } = await createBridgeHarness(t);
  const badBatch = await httpJson("POST", port, "/v1/batch", { commands: ["left click"], target: { hwnd: "bad" } }, token);
  assert.equal(badBatch.status, 400);
  assert.deepEqual(state.effects, []);

  const badWf = await httpJson("POST", port, "/v1/workflows", { action: "run", name: "demo", target: { pid: 50 } }, token);
  assert.equal(badWf.status, 400);
  assert.deepEqual(state.effects, []);

  state.hwnd = 99;
  state.pid = 90;
  const staleBatch = await httpJson(
    "POST",
    port,
    "/v1/batch",
    { commands: ["left click"], mode: "drive", target: { hwnd: 11, pid: 50, appName: "Notepad" } },
    token
  );
  assert.equal(staleBatch.status, 200);
  assert.equal(staleBatch.json.ok, false);
  assert.deepEqual(state.effects, []);
});
