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
  routeRequiresTargetBinding,
} = require("../src/destination-binding");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-gaps-"));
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

async function createGapHarness(t, opts = {}) {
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
    windowTitle: "Window A",
    windowId: makeWinId(50, 11),
    makeWinId,
    focus: { id: "edit1", elementId: "edit1", isEditable: true },
    closed: false,
    reads: 0,
    pointerX: 12,
    effects: [],
    takeover: [],
    windowsList: null,
    onFocusedRead: null,
    onEffect: null,
  };
  const swap = () => {
    state.hwnd = 99;
    state.pid = 90;
    state.appName = "Other";
    state.windowTitle = "Other";
    state.windowId = makeWinId(90, 99);
    state.focus = { id: "edit9", elementId: "edit9", isEditable: true };
  };
  if (typeof opts.setup === "function") opts.setup(state, swap);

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
      clickAt: (x, y, button, count) => {
        const e = { kind: "mouse", x, y, button, count, hwnd: state.hwnd, pid: state.pid };
        state.effects.push(e);
        if (state.onEffect) state.onEffect(e, state);
      },
      scroll: (dx, dy) => {
        const e = { kind: "scroll", dx, dy, hwnd: state.hwnd, pid: state.pid };
        state.effects.push(e);
        if (state.onEffect) state.onEffect(e, state);
      },
      pressChord: (chord) => {
        const e = { kind: "chord", chord, hwnd: state.hwnd, pid: state.pid };
        state.effects.push(e);
        if (state.onEffect) state.onEffect(e, state);
      },
      typeText: async (text) => {
        const e = { kind: "type", text, hwnd: state.hwnd, pid: state.pid };
        state.effects.push(e);
        if (state.onEffect) state.onEffect(e, state);
        return { ok: true, typedChars: text.length };
      },
    };
    uia = {
      snapshot: async () =>
        state.closed
          ? { ok: false, error: "window_closed" }
          : { ok: true, ...state, windowId: state.makeWinId(state.pid, state.hwnd), elements: [] },
      focused: async () => {
        state.reads = (state.reads || 0) + 1;
        if (typeof state.onFocusedRead === "function") state.onFocusedRead(state);
        if (state.closed) return { ok: false, error: "window_closed" };
        return { ok: true, ...state, windowId: state.makeWinId(state.pid, state.hwnd) };
      },
      windows: async () => {
        if (state.windowsList) {
          return { ok: true, querySucceeded: true, complete: true, truncated: false, foregroundHwnd: state.hwnd, windows: state.windowsList };
        }
        return {
          ok: true,
          querySucceeded: true,
          complete: true,
          truncated: false,
          foregroundHwnd: state.hwnd,
          windows: [
            { hwnd: 11, pid: 50, appName: "Notepad", title: "Window A", foreground: state.hwnd === 11 },
            { hwnd: 99, pid: 90, appName: "Other", title: "Other", foreground: state.hwnd === 99 },
          ].filter((w) => !state.closedHwnds || !state.closedHwnds.has(w.hwnd)),
        };
      },
      closeWindow: async (arg) => {
        const e = { kind: "closeWindow", hwnd: Number(arg.hwnd) };
        state.effects.push(e);
        state.closedHwnds = state.closedHwnds || new Set();
        state.closedHwnds.add(Number(arg.hwnd));
        if (state.onEffect) state.onEffect(e, state);
        return { ok: true };
      },
      minimizeWindow: async (arg) => {
        state.effects.push({ kind: "minimizeWindow", hwnd: Number(arg.hwnd) });
        return { ok: true };
      },
      maximizeWindow: async (arg) => {
        state.effects.push({ kind: "maximizeWindow", hwnd: Number(arg.hwnd) });
        return { ok: true };
      },
      browserTabs: async () => ({ ok: true, tabs: [] }),
      takeover: async (arg) => {
        state.takeover.push(arg.mode);
        return { ok: true, baselineSeq: 1 };
      },
      find: async (arg = {}) => {
        const liveId = state.makeWinId(state.pid, state.hwnd);
        if (arg.windowId && String(arg.windowId) !== liveId) {
          return { ok: false, error: "stale_target", matches: [] };
        }
        return { ok: true, windowId: liveId, matches: [{ n: 1, cx: 12, cy: 12, title: "Details", score: 100, x: 1, y: 1, w: 22, h: 22 }] };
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
      focusApp: async (arg) => {
        if (arg && arg.hwnd) {
          state.hwnd = Number(arg.hwnd);
          state.pid = state.hwnd === 11 ? 50 : 90;
          state.appName = state.hwnd === 11 ? "Notepad" : "Other";
          state.windowId = state.makeWinId(state.pid, state.hwnd);
        }
        return { ok: true, hwnd: state.hwnd, appName: state.appName, title: state.windowTitle };
      },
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
      saveWorkflow: (name, steps) => workflows.saveWorkflow({ name, steps }),
      setFollowUp: (cmd) => {
        followUpMemory = {
          latest: () => ({ replayCommand: cmd }),
          record() {},
          findForReturn() { return null; },
          list() { return []; },
        };
      },
      setQueue: (q) => { appTaskQueue = q; },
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

const TARGET_A = { hwnd: 11, pid: 50, appName: "Notepad" };

test("every route kind emitted by router.js is explicitly classified", () => {
  const routerPath = path.resolve(__dirname, "..", "src", "router.js");
  const source = fs.readFileSync(routerPath, "utf8");
  const kinds = new Set();
  for (const match of source.matchAll(/kind:\s*"([^"]+)"/g)) {
    kinds.add(match[1]);
  }
  assert.ok(kinds.size > 20, "expected router.js to emit route kinds");
  const unclassified = [...kinds].filter((kind) => !ALL_CLASSIFIED_ROUTE_KINDS.has(kind));
  assert.deepEqual(unclassified, [], `Unclassified route kind(s): ${unclassified.join(", ")}`);
  assert.equal(routeRequiresTargetBinding(null), true, "null/unknown route must be bound");
  assert.equal(routeRequiresTargetBinding({ kind: "future_unknown_route" }), true, "unknown route must be bound");
  assert.equal(routeRequiresTargetBinding({ kind: "window_manage", activeWindow: true }), true);
  assert.equal(routeRequiresTargetBinding({ kind: "window_manage", query: "notepad" }), false);
});

test("close window binds on arrival, rechecks before closing, and still allows named close notepad", async (t) => {
  for (const target of [undefined, TARGET_A]) {
    const stable = await createGapHarness(t);
    const res1 = await httpJson(
      "POST",
      stable.port,
      "/v1/do",
      { command: "close window", mode: "drive", ...(target ? { target } : {}) },
      stable.token
    );
    assert.equal(res1.status, 200);
    assert.equal(res1.json.ok, true);
    assert.equal(stable.state.effects.length, 1);
    assert.equal(stable.state.effects[0].kind, "closeWindow");
    assert.equal(stable.state.effects[0].hwnd, 11);
    assert.equal(res1.json.targetedWindow.hwnd, 11);

    const queued = await createGapHarness(t);
    queued.state.setQueue({
      enqueue: async ({ fn }) => {
        queued.swap();
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const res2 = await httpJson(
      "POST",
      queued.port,
      "/v1/do",
      { command: "close window", mode: "drive", ...(target ? { target } : {}) },
      queued.token
    );
    assert.equal(res2.status, 200);
    assert.equal(res2.json.ok, false);
    assert.deepEqual(queued.state.effects, []);
    assert.equal(queued.state.effects.some((e) => e.hwnd === 99), false);
  }

  // Named "close notepad" works even when Other (HWND 99) is active
  const named = await createGapHarness(t);
  named.swap();
  const res3 = await httpJson("POST", named.port, "/v1/do", { command: "close notepad", mode: "drive" }, named.token);
  assert.equal(res3.status, 200);
  assert.equal(res3.json.ok, true);
  assert.equal(named.state.effects.length, 1);
  assert.equal(named.state.effects[0].kind, "closeWindow");
  assert.equal(named.state.effects[0].hwnd, 11);
});

test("workflows bind at arrival, reject queued swaps, and stop on mid-run swaps", async (t) => {
  for (const target of [undefined, TARGET_A]) {
    const stable = await createGapHarness(t);
    stable.state.saveWorkflow("demo", ["press enter", "press tab"]);
    const r1 = await httpJson(
      "POST",
      stable.port,
      "/v1/workflows",
      { action: "run", name: "demo", mode: "drive", ...(target ? { target } : {}) },
      stable.token
    );
    assert.equal(r1.json.ok, true);
    assert.equal(stable.state.effects.length, 2);
    assert.equal(stable.state.effects[0].hwnd, 11);
    assert.equal(stable.state.effects[1].hwnd, 11);
    assert.equal(r1.json.targetedWindow.hwnd, 11);

    const queued = await createGapHarness(t);
    queued.state.saveWorkflow("demo", ["press enter", "press tab"]);
    queued.state.setQueue({
      enqueue: async ({ fn }) => {
        queued.swap();
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const r2 = await httpJson(
      "POST",
      queued.port,
      "/v1/workflows",
      { action: "run", name: "demo", mode: "drive", ...(target ? { target } : {}) },
      queued.token
    );
    assert.equal(r2.json.ok, false);
    assert.deepEqual(queued.state.effects, []);

    const mid = await createGapHarness(t);
    mid.state.saveWorkflow("demo", ["press enter", "press tab"]);
    mid.state.onEffect = (e) => {
      if (e.chord === "return") mid.swap();
    };
    const r3 = await httpJson(
      "POST",
      mid.port,
      "/v1/workflows",
      { action: "run", name: "demo", mode: "drive", ...(target ? { target } : {}) },
      mid.token
    );
    assert.equal(r3.json.ok, false);
    assert.equal(mid.state.effects.length, 1);
    assert.equal(mid.state.effects[0].hwnd, 11);
    assert.equal(mid.state.effects.some((e) => e.hwnd === 99), false);
  }
});

test("followup_repeat binds at arrival and rejects queued swaps", async (t) => {
  for (const target of [undefined, TARGET_A]) {
    const stable = await createGapHarness(t);
    stable.state.setFollowUp("press enter");
    const r1 = await httpJson(
      "POST",
      stable.port,
      "/v1/do",
      { command: "do that again", mode: "drive", ...(target ? { target } : {}) },
      stable.token
    );
    assert.equal(r1.json.ok, true);
    assert.equal(stable.state.effects.length, 1);
    assert.equal(stable.state.effects[0].hwnd, 11);

    const queued = await createGapHarness(t);
    queued.state.setFollowUp("press enter");
    queued.state.setQueue({
      enqueue: async ({ fn }) => {
        queued.swap();
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const r2 = await httpJson(
      "POST",
      queued.port,
      "/v1/do",
      { command: "do that again", mode: "drive", ...(target ? { target } : {}) },
      queued.token
    );
    assert.equal(r2.json.ok, false);
    assert.deepEqual(queued.state.effects, []);
  }
});

test("batch refuses unreadable arrival evidence and rejects queued close window swaps", async (t) => {
  const unreadable = await createGapHarness(t);
  let reads = 0;
  unreadable.state.onFocusedRead = (st) => {
    reads++;
    if (reads === 1) st.closed = true;
    else {
      st.closed = false;
      unreadable.swap();
    }
  };
  const r1 = await httpJson("POST", unreadable.port, "/v1/batch", { commands: ["press enter"], mode: "drive" }, unreadable.token);
  assert.equal(r1.json.ok, false);
  assert.deepEqual(unreadable.state.effects, []);

  for (const target of [undefined, TARGET_A]) {
    const queued = await createGapHarness(t);
    queued.state.setQueue({
      enqueue: async ({ fn }) => {
        queued.swap();
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const r2 = await httpJson(
      "POST",
      queued.port,
      "/v1/batch",
      { commands: ["close window"], mode: "drive", ...(target ? { target } : {}) },
      queued.token
    );
    assert.equal(r2.json.ok, false);
    assert.deepEqual(queued.state.effects, []);
  }
});

test("queuedCheck early return always disarms takeover", async (t) => {
  const h = await createGapHarness(t);
  h.state.setQueue({
    enqueue: async ({ fn }) => {
      h.swap();
      return fn();
    },
    status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
  });
  const r = await httpJson("POST", h.port, "/v1/do", { command: "press enter", mode: "drive", target: TARGET_A }, h.token);
  assert.equal(r.json.ok, false);
  assert.equal(r.json.error, "destination_window_mismatch");
  assert.deepEqual(h.state.effects, []);
  assert.deepEqual(h.state.takeover, ["arm", "disarm"]);
});
