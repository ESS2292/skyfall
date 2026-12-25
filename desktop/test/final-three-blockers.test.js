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

const {
  ALL_CLASSIFIED_ROUTE_KINDS,
  RELEASE_ONLY_KINDS,
  isReleaseOnly,
  isSpatialMutation,
  isDestinationEstablishing,
  routeRequiresTargetBinding,
} = require("../src/destination-binding");
const { CommandExecutor } = require("../src/executor");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-final3-"));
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

async function createHarness(t, opts = {}) {
  const dir = tempDir(t);
  const srcRoot = opts.srcRoot || process.env.SKYFALL_VERIFY_SRC || path.resolve(__dirname, "..", "src");
  const filename = path.join(srcRoot, "main.js");
  const load = createRequire(filename);
  const { DesktopBridge } = require(path.join(srcRoot, "desktop-bridge.js"));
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
    updateWindowStateOnMutate: Boolean(opts.updateWindowStateOnMutate),
    closedHwnds: new Set(),
    minimizedHwnds: new Set(),
    maximizedHwnds: new Set(),
    heldKeys: new Set(),
    heldMouse: false,
    effects: [],
  };
  const swap = () => {
    state.hwnd = 99;
    state.pid = 90;
    state.appName = "Other";
    state.windowTitle = "Other";
    state.windowId = makeWinId(90, 99);
    state.focus = { id: "edit9", elementId: "edit9", isEditable: true };
  };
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
      getCursorPos: () => ({ x: 12, y: 12 }),
      windowFromPoint: () => state.closed ? 0 : state.hwnd,
      getRootHwnd: (hwnd) => hwnd,
      clickAt: (x, y, b, c) => state.effects.push({ kind: "mouse", x, y, b, c, hwnd: state.hwnd }),
      scroll: (dx, dy) => state.effects.push({ kind: "scroll", dx, dy, hwnd: state.hwnd }),
      pressChord: (chord) => state.effects.push({ kind: "chord", chord, hwnd: state.hwnd }),
      holdKey: (k) => { state.heldKeys.add(k); state.effects.push({ kind: "hold-" + k, hwnd: state.hwnd }); },
      releaseKey: (k) => {
        const had = state.heldKeys.delete(k);
        state.effects.push({ kind: "release-" + k, released: had, hwnd: state.hwnd });
        return { ok: true, released: had };
      },
      releaseAll: () => {
        const out = [...state.heldKeys].map((k) => "key:" + k);
        state.heldKeys.clear();
        if (state.heldMouse) { out.push("mouse:left"); state.heldMouse = false; }
        state.effects.push({ kind: "releaseAll", released: out, hwnd: state.hwnd });
        return out;
      },
      typeText: async (text) => { state.effects.push({ kind: "type", text, hwnd: state.hwnd }); return { ok: true, typedChars: text.length }; },
    };
    uia = {
      snapshot: async () =>
        state.closed ? { ok: false } : { ok: true, ...state, windowId: state.makeWinId(state.pid, state.hwnd), elements: [] },
      focused: async () =>
        state.closed ? { ok: false } : { ok: true, ...state, windowId: state.makeWinId(state.pid, state.hwnd) },
      windows: async () => ({
        ok: true,
        querySucceeded: true,
        complete: true,
        truncated: false,
        foregroundHwnd: state.hwnd,
        windows: [
          {
            hwnd: 11,
            pid: 50,
            rect: { x: state.hwnd === 11 ? 0 : 600, y: 0, w: 400, h: 400 },
            appName: "Notepad",
            title: "Test Window A",
            foreground: state.hwnd === 11,
            minimized: state.minimizedHwnds.has(11),
            maximized: state.maximizedHwnds.has(11),
          },
          {
            hwnd: 99,
            pid: 90,
            rect: { x: 450, y: 0, w: 400, h: 400 },
            appName: "Other",
            title: "Other",
            foreground: state.hwnd === 99,
            minimized: state.minimizedHwnds.has(99),
            maximized: state.maximizedHwnds.has(99),
          },
        ].filter((w) => !state.closedHwnds.has(w.hwnd)),
      }),
      closeWindow: async (a) => {
        state.effects.push({ kind: "closeWindow", hwnd: Number(a.hwnd) });
        if (state.updateWindowStateOnMutate) state.closedHwnds.add(Number(a.hwnd));
        return { ok: true };
      },
      minimizeWindow: async (a) => {
        state.effects.push({ kind: "minimizeWindow", hwnd: Number(a.hwnd) });
        if (state.updateWindowStateOnMutate) state.minimizedHwnds.add(Number(a.hwnd));
        return { ok: true };
      },
      maximizeWindow: async (a) => {
        state.effects.push({ kind: "maximizeWindow", hwnd: Number(a.hwnd) });
        if (state.updateWindowStateOnMutate) state.maximizedHwnds.add(Number(a.hwnd));
        return { ok: true };
      },
      focusApp: async (a) => {
        state.effects.push({ kind: "focusApp", hwnd: Number(a.hwnd) });
        if (a && a.hwnd) {
          state.hwnd = Number(a.hwnd);
          state.pid = state.hwnd === 11 ? 50 : 90;
          state.appName = state.hwnd === 11 ? "Notepad" : "Other";
          state.windowId = state.makeWinId(state.pid, state.hwnd);
        }
        return { ok: true, hwnd: state.hwnd, appName: state.appName, title: state.windowTitle };
      },
      browserTabs: async () => ({ ok: true, tabs: [] }),
      capture: () => {},
      ocr: () => {},
    };
    executor = new (require(${JSON.stringify(executorPath)}).CommandExecutor)({ win32, uiaClient: uia });
    lastUiaSnapshot = { ...state };
    getUiaSnapshotFast = async () => ({ snapshot: state.closed ? null : { ...state } });
    refreshUiaSnapshot = async () => state.closed ? null : state;
    Object.assign(state, {
      bridgeHandlers: { onDo: handleBridgeDo, onWindows: handleBridgeWindows, onBatch: handleBridgeBatch, onWorkflows: handleBridgeWorkflows },
      setQueue: (q) => { appTaskQueue = q; },
      setManualShield: (v) => { manualShieldPaused = Boolean(v); },
    });
  `,
    sandbox,
    { filename }
  );
  const bridge = new DesktopBridge({ bridgeFile: path.join(dir, "bridge.json"), ...state.bridgeHandlers });
  const { port } = await bridge.start();
  t.after(async () => {
    await bridge.close();
  });
  return { state, port, token: bridge.token, swap };
}

const TARGET_11 = { hwnd: 11, pid: 50, appName: "Notepad" };
const TARGET_99 = { hwnd: 99, pid: 90, appName: "Other" };

test("classification separates spatial navigation from mutation and exempts release-only cleanup", () => {
  assert.equal(isReleaseOnly({ kind: "key_release" }), true);
  assert.equal(RELEASE_ONLY_KINDS.has("key_release"), true);
  assert.equal(routeRequiresTargetBinding({ kind: "key_release", key: "shift" }), false);
  assert.equal(routeRequiresTargetBinding({ kind: "key_release", key: "all" }), false);
  assert.equal(routeRequiresTargetBinding({ kind: "key_hold", key: "shift" }), true);

  assert.equal(isSpatialMutation({ kind: "spatial_window", action: "focus" }), false);
  assert.equal(isDestinationEstablishing({ kind: "spatial_window", action: "focus" }), true);
  assert.equal(routeRequiresTargetBinding({ kind: "spatial_window", action: "focus" }), false);

  for (const action of ["close", "minimize", "maximize", "restore"]) {
    assert.equal(isSpatialMutation({ kind: "spatial_window", action }), true, action);
    assert.equal(isDestinationEstablishing({ kind: "spatial_window", action }), false, action);
    assert.equal(routeRequiresTargetBinding({ kind: "spatial_window", action }), true, action);
  }
  assert.equal(isSpatialMutation({ kind: "monitor_window_move" }), true);
  assert.equal(routeRequiresTargetBinding({ kind: "monitor_window_move" }), true);
  assert.equal(ALL_CLASSIFIED_ROUTE_KINDS.has("key_release"), true);
  assert.equal(ALL_CLASSIFIED_ROUTE_KINDS.has("monitor_window_move"), true);
});

test("spatial mutations block queued swap, reject explicit target conflict, and verify postconditions", async (t) => {
  for (const [command, expectedFx, unconfirmedErr] of [
    ["close the leftmost window", "closeWindow", "close_pending_confirmation"],
    ["minimize the leftmost window", "minimizeWindow", "minimize_unconfirmed"],
    ["maximize the leftmost window", "maximizeWindow", "maximize_unconfirmed"],
  ]) {
    // Queued swap: zero effects on HWND 99
    const q = await createHarness(t, { updateWindowStateOnMutate: true });
    q.state.setQueue({
      enqueue: async ({ fn }) => { q.swap(); return fn(); },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const rSwap = await httpJson("POST", q.port, "/v1/do", { command, mode: "drive", target: TARGET_11 }, q.token);
    assert.equal(rSwap.json.ok, false, command);
    assert.equal(rSwap.json.error, "destination_window_mismatch", command);
    assert.deepEqual(q.state.effects, [], command);

    // Explicit target conflict (leftmost is 11, target says 99): zero effects
    const conflict = await createHarness(t, { updateWindowStateOnMutate: true });
    const rConf = await httpJson("POST", conflict.port, "/v1/do", { command, mode: "drive", target: TARGET_99 }, conflict.token);
    assert.equal(rConf.json.ok, false, command);
    assert.equal(rConf.json.error, "destination_window_mismatch", command);
    assert.deepEqual(conflict.state.effects, [], command);

    // Stable with verified postcondition: succeeds exactly once on HWND 11
    const okH = await createHarness(t, { updateWindowStateOnMutate: true });
    const rOk = await httpJson("POST", okH.port, "/v1/do", { command, mode: "drive", target: TARGET_11 }, okH.token);
    assert.equal(rOk.json.ok, true, `${command}: ${JSON.stringify(rOk.json)}`);
    assert.equal(okH.state.effects.length, 1, command);
    assert.equal(okH.state.effects[0].kind, expectedFx, command);
    assert.equal(okH.state.effects[0].hwnd, 11, command);
    assert.equal(rOk.json.targetedWindow.hwnd, 11, command);

    // Stable WITHOUT state change in adapter: honestly reports unconfirmed
    const unconf = await createHarness(t, { updateWindowStateOnMutate: false });
    const rUnconf = await httpJson("POST", unconf.port, "/v1/do", { command, mode: "drive", target: TARGET_11 }, unconf.token);
    assert.equal(rUnconf.json.ok, false, command);
    assert.equal(rUnconf.json.error, unconfirmedErr, command);
    assert.equal(unconf.state.effects.length, 1, command);
    assert.equal(unconf.state.effects[0].hwnd, 11, command);
  }

  // Spatial navigation still works
  const nav = await createHarness(t);
  const rNav = await httpJson("POST", nav.port, "/v1/do", { command: "switch to the window on the right", mode: "drive" }, nav.token);
  assert.equal(rNav.json.ok, true);
  assert.equal(nav.state.effects.length, 1);
  assert.equal(nav.state.effects[0].kind, "focusApp");
  assert.equal(nav.state.effects[0].hwnd, 99);
});

test("emergency key release succeeds after closure, swap, and Privacy Shield while clearing held state", async (t) => {
  for (const command of ["release shift", "release all keys"]) {
    // Closed window
    const c = await createHarness(t);
    c.state.heldKeys.add("shift");
    c.state.heldMouse = true;
    c.state.closed = true;
    const rc = await httpJson("POST", c.port, "/v1/do", { command, mode: "drive", target: TARGET_11 }, c.token);
    assert.equal(rc.json.ok, true, `${command} closed`);
    assert.equal(c.state.heldKeys.has("shift"), false, `${command} closed cleared shift`);
    if (command === "release all keys") assert.equal(c.state.heldMouse, false);

    // Swapped foreground
    const s = await createHarness(t);
    s.state.heldKeys.add("shift");
    s.state.setQueue({
      enqueue: async ({ fn }) => { s.swap(); return fn(); },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const rs = await httpJson("POST", s.port, "/v1/do", { command, mode: "drive", target: TARGET_11 }, s.token);
    assert.equal(rs.json.ok, true, `${command} swap`);
    assert.equal(s.state.heldKeys.has("shift"), false, `${command} swap cleared shift`);

    // Privacy Shield active
    const sh = await createHarness(t);
    sh.state.heldKeys.add("shift");
    sh.state.setManualShield(true);
    const rsh = await httpJson("POST", sh.port, "/v1/do", { command, mode: "drive" }, sh.token);
    assert.equal(rsh.json.ok, true, `${command} shielded`);
    assert.equal(sh.state.heldKeys.has("shift"), false, `${command} shielded cleared shift`);
  }

  // key_hold remains strictly bound and blocked on swap
  const kh = await createHarness(t);
  kh.state.setQueue({
    enqueue: async ({ fn }) => { kh.swap(); return fn(); },
    status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
  });
  const rkh = await httpJson("POST", kh.port, "/v1/do", { command: "hold shift", mode: "drive", target: TARGET_11 }, kh.token);
  assert.equal(rkh.json.ok, false);
  assert.equal(rkh.json.error, "destination_window_mismatch");
  assert.deepEqual(kh.state.effects, []);

  // Batch containing release all keys does NOT exempt mutating step from binding
  const b = await createHarness(t);
  b.state.heldKeys.add("shift");
  b.state.setQueue({
    enqueue: async ({ fn }) => { b.swap(); return fn(); },
    status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
  });
  const rb = await httpJson("POST", b.port, "/v1/batch", { commands: ["release all keys", "press enter"], mode: "drive", target: TARGET_11 }, b.token);
  assert.equal(rb.json.ok, false);
  assert.equal(b.state.effects.some((e) => e.kind === "chord"), false);
});

test("executor abort releases held state idempotently", () => {
  let held = new Set(["shift", "ctrl"]);
  let mouseDown = true;
  const mockWin32 = {
    releaseAll() {
      const released = [...held].map((k) => `key:${k}`);
      held.clear();
      if (mouseDown) {
        released.push("mouse:left");
        mouseDown = false;
      }
      return released;
    },
  };
  const ex = new CommandExecutor({ win32: mockWin32 });
  const first = ex.abort();
  assert.deepEqual(first, ["key:shift", "key:ctrl", "mouse:left"]);
  assert.equal(held.size, 0);
  assert.equal(mouseDown, false);
  const second = ex.abort();
  assert.deepEqual(second, []);
});
