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

const { UiaClient } = require("../src/uia-client");
const { executeVerifiedWindowManage } = require("../src/verified-actions");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-winstate-"));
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

async function createDesktopBridgeHarness(t, opts = {}) {
  const dir = tempDir(t);
  const srcRoot = path.resolve(__dirname, "..", "src");
  const filename = path.join(srcRoot, "main.js");
  const load = createRequire(filename);
  const { DesktopBridge } = require(path.join(srcRoot, "desktop-bridge.js"));
  const displays = opts.displays || [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1 },
    { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 }, scaleFactor: 1.25 },
  ];
  const app = { commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
  const screen = { getPrimaryDisplay: () => displays[0], getAllDisplays: () => displays };

  const makeWinId = (pid, hwnd) =>
    crypto.createHash("sha256").update(`${pid}:1:${hwnd}`).digest("hex").slice(0, 32);
  const state = {
    fgHwnd: opts.fgHwnd ?? 11,
    makeWinId,
    windows: (opts.windows || [
      {
        hwnd: 11,
        pid: 50,
        appName: "Notepad",
        title: "Test Window A",
        rect: { x: 100, y: 100, w: 500, h: 400 },
        minimized: false,
        maximized: false,
        restored: true,
      },
      {
        hwnd: 99,
        pid: 90,
        appName: "Other",
        title: "Other Window",
        rect: { x: 700, y: 100, w: 500, h: 400 },
        minimized: false,
        maximized: false,
        restored: true,
      },
    ]).map((w) => ({ ...w, windowId: w.windowId || makeWinId(w.pid, w.hwnd), rect: { ...w.rect } })),
    effects: [],
    windowsHook: opts.windowsHook || null,
    windowStateHook: opts.windowStateHook || null,
    applyMutations: opts.applyMutations !== false,
    applyMoveGeometry: opts.applyMoveGeometry !== false,
    useWindowStateOp: opts.useWindowStateOp !== false,
  };

  const sandbox = {
    state,
    dir,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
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
    store.update({ driveConsent: true, confirmations: false });
    workflows = new WorkflowStore(dir);
    metrics = new MetricsTracker();
    win32 = {
      getForegroundTitle: () => {
        const fg = state.windows.find((w) => w.hwnd === state.fgHwnd);
        return fg ? fg.title : "";
      },
      getForegroundHwnd: () => state.fgHwnd,
      getCursorPos: () => ({ x: 150, y: 150 }),
      windowFromPoint: () => state.fgHwnd,
      getRootHwnd: (h) => h,
      heldNames: () => [],
      releaseAll: () => [],
    };
    uia = {
      snapshot: async () => {
        const fg = state.windows.find((w) => w.hwnd === state.fgHwnd);
        if (!fg) return { ok: false, elements: [] };
        return {
          ok: true,
          hwnd: fg.hwnd,
          pid: fg.pid,
          appName: fg.appName,
          windowTitle: fg.title,
          windowId: fg.windowId || state.makeWinId(fg.pid, fg.hwnd),
          elements: [],
        };
      },
      focused: async () => {
        const fg = state.windows.find((w) => w.hwnd === state.fgHwnd);
        if (!fg) return { ok: false };
        return {
          ok: true,
          hwnd: fg.hwnd,
          pid: fg.pid,
          appName: fg.appName,
          windowTitle: fg.title,
          windowId: fg.windowId || state.makeWinId(fg.pid, fg.hwnd),
          isSelf: false,
        };
      },
      windows: async (args = {}) => {
        if (typeof state.windowsHook === "function") {
          const hooked = await state.windowsHook(args, state);
          if (hooked !== undefined) return hooked;
        }
        const includeMin = Boolean(args.includeMinimized);
        return {
          ok: true,
          querySucceeded: true,
          truncated: false,
          complete: true,
          foregroundHwnd: state.fgHwnd,
          windows: state.windows
            .filter((w) => includeMin || !w.minimized)
            .map((w) => ({ ...w, foreground: w.hwnd === state.fgHwnd, rect: { ...w.rect } })),
        };
      },
      closeWindow: async (a) => {
        const hwnd = Number(a.hwnd);
        state.effects.push({ kind: "closeWindow", hwnd });
        if (state.applyMutations) {
          state.windows = state.windows.filter((w) => w.hwnd !== hwnd);
        }
        return { ok: true, hwnd };
      },
      minimizeWindow: async (a) => {
        const hwnd = Number(a.hwnd);
        state.effects.push({ kind: "minimizeWindow", hwnd });
        if (state.applyMutations) {
          const w = state.windows.find((x) => x.hwnd === hwnd);
          if (w) { w.minimized = true; w.maximized = false; w.restored = false; }
        }
        return { ok: true, hwnd };
      },
      maximizeWindow: async (a) => {
        const hwnd = Number(a.hwnd);
        state.effects.push({ kind: "maximizeWindow", hwnd });
        if (state.applyMutations) {
          const w = state.windows.find((x) => x.hwnd === hwnd);
          if (w) { w.minimized = false; w.maximized = true; w.restored = false; }
        }
        return { ok: true, hwnd };
      },
      restoreWindow: async (a) => {
        const hwnd = Number(a.hwnd);
        state.effects.push({ kind: "restoreWindow", hwnd });
        if (state.applyMutations) {
          const w = state.windows.find((x) => x.hwnd === hwnd);
          if (w) { w.minimized = false; w.maximized = false; w.restored = true; }
        }
        return { ok: true, hwnd };
      },
      moveWindow: async (a) => {
        const hwnd = Number(a.hwnd);
        state.effects.push({ kind: "moveWindow", hwnd, x: a.x, y: a.y, w: a.w, h: a.h });
        const w = state.windows.find((x) => x.hwnd === hwnd);
        if (w && state.applyMoveGeometry) {
          w.rect = { x: a.x, y: a.y, w: a.w, h: a.h };
          w.minimized = false;
          w.maximized = false;
          w.restored = true;
        }
        return { ok: true, hwnd, rect: w ? { ...w.rect } : { x: a.x, y: a.y, w: a.w, h: a.h } };
      },
      focusApp: async (a) => {
        const hwnd = Number(a.hwnd);
        state.effects.push({ kind: "focusApp", hwnd });
        state.fgHwnd = hwnd;
        const w = state.windows.find((x) => x.hwnd === hwnd);
        return { ok: Boolean(w), hwnd, appName: w ? w.appName : "", title: w ? w.title : "" };
      },
    };
    if (state.useWindowStateOp) {
      uia.windowState = async (args = {}) => {
        if (typeof state.windowStateHook === "function") {
          const hooked = await state.windowStateHook(args, state);
          if (hooked !== undefined) return hooked;
        }
        const hwnd = Number(args.hwnd);
        const w = state.windows.find((x) => x.hwnd === hwnd);
        if (!w) {
          return { ok: true, querySucceeded: true, hwnd, exists: false, visible: false, state: "closed" };
        }
        const liveId = w.windowId || state.makeWinId(w.pid, w.hwnd);
        return {
          ok: true,
          querySucceeded: true,
          hwnd: w.hwnd,
          windowId: liveId,
          exists: true,
          visible: w.visible !== false,
          pid: w.pid,
          appName: w.appName,
          title: w.title,
          minimized: w.minimized,
          maximized: w.maximized,
          restored: w.restored,
          hasModalDialog: Boolean(w.hasModalDialog),
          handleReused: Boolean(
            (args.expectedPid && w.pid !== Number(args.expectedPid)) ||
              (args.expectedWindowId && String(args.expectedWindowId) !== liveId)
          ),
          rect: { ...w.rect },
        };
      };
    }
    executor = new (require(${JSON.stringify(executorPath)}).CommandExecutor)({ win32, uiaClient: uia });
    Object.assign(state, {
      bridgeHandlers: { onDo: handleBridgeDo, onBatch: handleBridgeBatch, onWorkflows: handleBridgeWorkflows },
      setQueue: (q) => { appTaskQueue = q; },
      saveWf: (name, steps) => workflows.saveWorkflow({ name, steps }),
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
  return { state, port, token: bridge.token };
}

test("Blocker 3 (Cases 1-10): Window close requires authoritative postcondition evidence across all close paths", async (t) => {
  // 1) Failed enumeration with empty array ({ ok: false, windows: [] }) — exact post.cjs failure!
  {
    let acted = false;
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async () => (acted ? { ok: false, windows: [] } : undefined),
    });
    const origClose = h.state;
    assert.ok(origClose);
    const h2 = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) => (st.effects.length > 0 ? { ok: false, windows: [] } : undefined),
    });
    const r = await httpJson("POST", h2.port, "/v1/do", { command: "close the leftmost window", mode: "drive" }, h2.token);
    assert.equal(r.json.ok, false, "Failed enumeration with empty array must NEVER return ok: true");
    assert.equal(r.json.error, "verification_unavailable");
    assert.equal(r.json.targetedWindow, null);
    assert.equal(h2.state.effects.filter((e) => e.kind === "closeWindow").length, 1, "Close must be dispatched at most once");
  }

  // 2) Failed enumeration with nonempty data ({ ok: false, windows: [{ hwnd: 99 }] })
  {
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) =>
        st.effects.length > 0 ? { ok: false, windows: [{ hwnd: 99, pid: 90, appName: "Other", title: "Other" }] } : undefined,
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close Notepad", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "verification_unavailable");
    assert.equal(h.state.effects.filter((e) => e.kind === "closeWindow").length, 1);
  }

  // 3) Successful authoritative absence
  {
    const h = await createDesktopBridgeHarness(t, { applyMutations: true });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close the leftmost window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.targetedWindow.hwnd, 11);
    assert.equal(h.state.effects.length, 1);
  }

  // 4) Successful enumeration with target still present (adapter ack without completion)
  {
    const h = await createDesktopBridgeHarness(t, { applyMutations: false });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close this window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "close_pending_confirmation");
    assert.equal(h.state.effects.filter((e) => e.kind === "closeWindow").length, 1);
  }

  // 5) Delayed closure (target still open on 1st check, closed on 2nd check, 1 single closeWindow call)
  {
    let checksAfterClose = 0;
    const h = await createDesktopBridgeHarness(t, {
      applyMutations: false,
      windowStateHook: async (args, st) => {
        if (st.effects.some((e) => e.kind === "closeWindow") && Number(args.hwnd) === 11) {
          checksAfterClose += 1;
          if (checksAfterClose >= 2) {
            return { ok: true, querySucceeded: true, hwnd: 11, exists: false, visible: false, state: "closed" };
          }
        }
        return undefined;
      },
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close Notepad", mode: "drive" }, h.token);
    assert.equal(r.json.ok, true, `Expected delayed closure to succeed: ${JSON.stringify(r.json)}`);
    assert.ok(checksAfterClose >= 2);
    assert.equal(h.state.effects.filter((e) => e.kind === "closeWindow").length, 1, "Must not re-send closeWindow during polling");
  }

  // 6) Pending confirmation dialog explicitly reported
  {
    const h = await createDesktopBridgeHarness(t, {
      applyMutations: false,
      windowStateHook: async (args, st) => {
        if (st.effects.length > 0 && Number(args.hwnd) === 11) {
          return {
            ok: true,
            querySucceeded: true,
            hwnd: 11,
            windowId: st.makeWinId(50, 11),
            exists: true,
            visible: true,
            pid: 50,
            appName: "Notepad",
            title: "Test Window A",
            minimized: false,
            maximized: false,
            hasModalDialog: true,
            rect: { x: 100, y: 100, w: 500, h: 400 },
          };
        }
        return undefined;
      },
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close Notepad", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "close_pending_confirmation");
    assert.equal(r.json.closeState, "pending_confirmation");
  }

  // 7) Capped / truncated enumeration omitting the target
  {
    const filler = Array.from({ length: 48 }, (_, idx) => ({
      hwnd: 1000 + idx,
      pid: 2000 + idx,
      appName: "App" + idx,
      title: "Win " + idx,
      minimized: false,
      maximized: false,
      rect: { x: 10, y: 10, w: 200, h: 200 },
    }));
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) =>
        st.effects.length > 0 ? { ok: true, truncated: true, complete: false, windows: filler } : undefined,
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close Notepad", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false, "Truncated enumeration omitting target must NOT pass as closed");
    assert.equal(r.json.error, "verification_unavailable");
  }

  // 8) PID replacement and HWND reuse after closeWindow
  {
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) =>
        st.effects.length > 0
          ? {
              ok: true,
              windows: [{ hwnd: 11, pid: 9999, appName: "ReplacementApp", title: "Reused HWND", minimized: false, maximized: false, rect: { x: 0, y: 0, w: 300, h: 300 } }],
            }
          : undefined,
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close the leftmost window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "target_replaced");
  }

  // 9) Native helper timeout during postcondition verification
  {
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) => {
        if (st.effects.length > 0) throw new Error("skyfall-uia windows timed out after 1200ms");
        return undefined;
      },
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close this window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "verification_timeout");
  }

  // 10) Uniform enforcement in workflows and batches when enumeration fails
  {
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) => (st.effects.length > 0 ? { ok: false, windows: [] } : undefined),
    });
    h.state.saveWf("close-left", ["close the leftmost window"]);
    const wfRes = await httpJson("POST", h.port, "/v1/do", { command: "close-left", mode: "drive" }, h.token);
    assert.equal(wfRes.json.ok, false);

    h.state.effects.length = 0;
    const batchRes = await httpJson("POST", h.port, "/v1/batch", { commands: ["close Notepad"], mode: "drive" }, h.token);
    assert.equal(batchRes.json.ok, false);
  }
});

test("Issue 4 (Cases 1-10): Window state contract, restore, monitor geometry verification, and nonforeground spatial targeting", async (t) => {
  // 1 & 2 & 3) Maximize, Minimize, Restore authoritative verification
  {
    const h = await createDesktopBridgeHarness(t);
    const rMax = await httpJson("POST", h.port, "/v1/do", { command: "maximize Notepad", mode: "drive" }, h.token);
    assert.equal(rMax.json.ok, true, JSON.stringify(rMax.json));

    const rRestFromMax = await httpJson("POST", h.port, "/v1/do", { command: "restore the leftmost window", mode: "drive" }, h.token);
    assert.equal(rRestFromMax.json.ok, true, JSON.stringify(rRestFromMax.json));

    const rMin = await httpJson("POST", h.port, "/v1/do", { command: "minimize Notepad", mode: "drive" }, h.token);
    assert.equal(rMin.json.ok, true, JSON.stringify(rMin.json));
  }

  // 3b & 10) Missing required native state properties (maximized omitted) fails closed — never inferred from !minimized
  {
    const h = await createDesktopBridgeHarness(t, {
      useWindowStateOp: false,
      applyMutations: false,
      windowsHook: async (_args, st) => ({
        ok: true,
        foregroundHwnd: st.fgHwnd,
        windows: [
          { hwnd: 11, pid: 50, appName: "Notepad", title: "Test Window A", minimized: false, rect: { x: 100, y: 100, w: 500, h: 400 } },
        ],
      }),
    });
    const rMax = await httpJson("POST", h.port, "/v1/do", { command: "maximize the leftmost window", mode: "drive" }, h.token);
    assert.equal(rMax.json.ok, false);
    assert.equal(rMax.json.error, "maximize_unconfirmed");

    const rRest = await httpJson("POST", h.port, "/v1/do", { command: "restore the leftmost window", mode: "drive" }, h.token);
    assert.equal(rRest.json.ok, false);
    assert.equal(rRest.json.error, "restore_unconfirmed");
  }

  // 5) Monitor movement verifies destination geometry (succeeds when moved, fails when unmoved)
  {
    const okMove = await createDesktopBridgeHarness(t, { applyMoveGeometry: true });
    const rOk = await httpJson("POST", okMove.port, "/v1/do", { command: "move Notepad to monitor 2", mode: "drive" }, okMove.token);
    assert.equal(rOk.json.ok, true, JSON.stringify(rOk.json));
    assert.equal(rOk.json.targetedWindow.hwnd, 11);

    const fakeMove = await createDesktopBridgeHarness(t, { applyMoveGeometry: false });
    const rFake = await httpJson("POST", fakeMove.port, "/v1/do", { command: "move Notepad to monitor 2", mode: "drive" }, fakeMove.token);
    assert.equal(rFake.json.ok, false, "Monitor move acknowledgement without geometry movement must fail closed");
    assert.equal(rFake.json.error, "monitor_move_unconfirmed");
    assert.equal(rFake.json.targetedWindow, null);
  }

  // 6) Failed native state observation on maximize/minimize/restore
  {
    const res = await executeVerifiedWindowManage(
      { action: "maximize", query: "Notepad" },
      {
        selfPid: 100,
        uia: {
          windows: async () => ({
            ok: true,
            windows: [{ hwnd: 11, pid: 50, appName: "Notepad", title: "Untitled - Notepad", minimized: false, maximized: false, rect: { x: 0, y: 0, w: 400, h: 300 } }],
          }),
          maximizeWindow: async () => ({ ok: true }),
          windowState: async () => ({ ok: false, error: "query_failed" }),
        },
      }
    );
    assert.equal(res.ok, false);
    assert.equal(res.error, "verification_unavailable");
  }

  // 7) Stable nonforeground spatial recipient (hwnd 11 is foreground at x=700, hwnd 99 is nonforeground leftmost at x=100)
  {
    const h = await createDesktopBridgeHarness(t, {
      fgHwnd: 11,
      windows: [
        { hwnd: 11, pid: 50, appName: "Notepad", title: "Foreground Right", rect: { x: 700, y: 100, w: 500, h: 400 }, minimized: false, maximized: false, restored: true },
        { hwnd: 99, pid: 90, appName: "Other", title: "Background Left", rect: { x: 100, y: 100, w: 500, h: 400 }, minimized: false, maximized: false, restored: true },
      ],
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close the leftmost window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, true, `Stable nonforeground leftmost recipient should succeed: ${JSON.stringify(r.json)}`);
    assert.equal(r.json.targetedWindow.hwnd, 99);
    assert.deepEqual(JSON.parse(JSON.stringify(h.state.effects)), [{ kind: "closeWindow", hwnd: 99 }]);
  }

  // 8) Changed spatial recipient while queued (another window jumps to leftmost slot -> zero effects)
  {
    const h = await createDesktopBridgeHarness(t, {
      fgHwnd: 11,
      windows: [
        { hwnd: 11, pid: 50, appName: "Notepad", title: "Foreground Right", rect: { x: 700, y: 100, w: 500, h: 400 }, minimized: false, maximized: false, restored: true },
        { hwnd: 99, pid: 90, appName: "Other", title: "Background Left", rect: { x: 100, y: 100, w: 500, h: 400 }, minimized: false, maximized: false, restored: true },
      ],
    });
    h.state.setQueue({
      enqueue: async ({ fn }) => {
        // Replacement window 777 jumps to x=10 while queued!
        h.state.windows.push({
          hwnd: 777,
          pid: 700,
          appName: "Intruder",
          title: "Intruder Leftmost",
          rect: { x: 10, y: 100, w: 400, h: 400 },
          minimized: false,
          maximized: false,
          restored: true,
        });
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close the leftmost window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "destination_window_mismatch");
    assert.deepEqual(JSON.parse(JSON.stringify(h.state.effects)), []);
  }

  // 9) Replaced PID on nonforeground spatial recipient while queued -> zero effects
  {
    const h = await createDesktopBridgeHarness(t, {
      fgHwnd: 11,
      windows: [
        { hwnd: 11, pid: 50, appName: "Notepad", title: "Foreground Right", rect: { x: 700, y: 100, w: 500, h: 400 }, minimized: false, maximized: false, restored: true },
        { hwnd: 99, pid: 90, appName: "Other", title: "Background Left", rect: { x: 100, y: 100, w: 500, h: 400 }, minimized: false, maximized: false, restored: true },
      ],
    });
    h.state.setQueue({
      enqueue: async ({ fn }) => {
        h.state.windows[1].pid = 5555;
        return fn();
      },
      status: () => ({ activeCount: 0, queuedCount: 0, active: [], queued: [] }),
    });
    const r = await httpJson("POST", h.port, "/v1/do", { command: "close the leftmost window", mode: "drive" }, h.token);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error, "destination_pid_mismatch");
    assert.deepEqual(JSON.parse(JSON.stringify(h.state.effects)), []);
  }
});

test("Issue 4 Native Contract: Rebuilt skyfall-uia.exe exposes authoritative window_state and maximized/restored properties", async (t) => {
  const exePath = path.resolve(__dirname, "../../native/skyfall-uia/skyfall-uia.exe");
  assert.ok(fs.existsSync(exePath), `Expected native helper at ${exePath}`);
  const client = new UiaClient(exePath);
  t.after(() => client.close());

  const ping = await client.ping();
  assert.equal(ping.ok, true);

  // Read-only enumeration of existing Windows top-level windows (zero desktop mutation)
  const wins = await client.windows({ selfPid: process.pid, includeMinimized: true });
  assert.equal(wins.ok, true);
  assert.equal(wins.querySucceeded, true);
  assert.equal(typeof wins.truncated, "boolean");
  assert.ok(Array.isArray(wins.windows));

  for (const w of wins.windows) {
    assert.equal(typeof w.minimized, "boolean", "window entry must expose boolean minimized");
    assert.equal(typeof w.maximized, "boolean", "window entry must expose boolean maximized");
    assert.equal(typeof w.restored, "boolean", "window entry must expose boolean restored");
    assert.ok(w.rect && typeof w.rect.x === "number" && typeof w.rect.w === "number");
  }

  // Targeted window_state query on a guaranteed nonexistent HWND -> authoritative exists: false
  const closedState = await client.windowState({ hwnd: 0x7ffffff0, expectedPid: 99999 });
  assert.equal(closedState.ok, true);
  assert.equal(closedState.querySucceeded, true);
  assert.equal(closedState.exists, false);

  if (wins.windows.length > 0) {
    const sample = wins.windows[0];
    const liveState = await client.windowState({ hwnd: sample.hwnd, expectedPid: sample.pid });
    assert.equal(liveState.ok, true);
    assert.equal(liveState.querySucceeded, true);
    assert.equal(liveState.exists, true);
    assert.equal(liveState.pid, sample.pid);
    assert.equal(typeof liveState.minimized, "boolean");
    assert.equal(typeof liveState.maximized, "boolean");
    assert.equal(typeof liveState.restored, "boolean");
    assert.equal(liveState.handleReused, false);
  }
});
