"use strict";

/**
 * Skyfall v3.2.0 — Stop Handling & 32-Hex Window ID Targeting Regression Suite
 *
 * Exercises the REAL HTTP DesktopBridge, REAL main.js handlers, REAL AppTaskQueue,
 * REAL CommandExecutor, and REAL createWin32Driver (win32.js) with simulated koffi
 * and realistic 32-hex-windowId UIA helper. Zero live desktop input or process launches.
 */

const childProcess = require("node:child_process");
const realSpawn = childProcess.spawn.bind(childProcess);
const realExecFileSync = childProcess.execFileSync.bind(childProcess);
const realSpawnSync = childProcess.spawnSync.bind(childProcess);

// Block any accidental external app launch (e.g. "open youtube", "open notepad") during tests,
// allowing only PowerShell subprocesses invoked explicitly by this test file for evaluator verification.
function isAllowedPwshCall(file) {
  const base = String(file || "").toLowerCase();
  return base.endsWith("pwsh.exe") || base === "pwsh" || base.endsWith("powershell.exe") || base === "powershell";
}
for (const fnName of ["spawn", "exec", "execFile", "fork", "spawnSync", "execSync", "execFileSync"]) {
  const orig = childProcess[fnName].bind(childProcess);
  childProcess[fnName] = function blockedChildProcess(file, ...rest) {
    if ((fnName === "spawnSync" || fnName === "execFileSync") && isAllowedPwshCall(file)) {
      return orig(file, ...rest);
    }
    throw new Error(`child_process.${fnName} blocked in test (${String(file)})`);
  };
}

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

const SCRIPTS_DIR = path.resolve(__dirname, "../scripts");
const EVALUATOR_PS1 = path.join(SCRIPTS_DIR, "evaluate-live-target-binding.ps1");
const RUNNER_PS1 = path.join(SCRIPTS_DIR, "live-target-binding-test.ps1");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findPwsh() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "pwsh.exe"),
    "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    "pwsh",
    "powershell.exe",
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      const r = realSpawnSync(bin, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], {
        encoding: "utf8",
        timeout: 8000,
      });
      if (r.status === 0) return bin;
    } catch {}
  }
  throw new Error("No PowerShell binary found");
}

const PWSH = findPwsh();

function makeRealWindowId(pid, hwnd, startTicks = 1) {
  return crypto.createHash("sha256").update(`${pid}:${startTicks}:${hwnd}`).digest("hex").slice(0, 32);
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

function createFakeKoffi(st) {
  const fns = {
    "int SetCursorPos(int x, int y)": (x, y) => {
      st.cursor = { x, y };
      return 1;
    },
    "int GetCursorPos(_Out_ uint8_t *pt)": (b) => {
      b.writeInt32LE(st.cursor.x, 0);
      b.writeInt32LE(st.cursor.y, 4);
      return 1;
    },
    "uint32_t SendInput(uint32_t count, const void *inputs, int cbSize)": (n, buf) => {
      if (st.failSend) return 0;
      for (let i = 0; i < n; i++) {
        const o = i * 40;
        if (buf.readUInt32LE(o) === 1) {
          const vk = buf.readUInt16LE(o + 8);
          const scan = buf.readUInt16LE(o + 10);
          const fl = buf.readUInt32LE(o + 12);
          if (!(fl & 2) && (fl & 4)) {
            st.typed.push({ ch: String.fromCharCode(scan), t: Date.now(), hwnd: st.hwnd });
            if (typeof st.onCharTyped === "function") st.onCharTyped(st.typed.length);
          } else if (!(fl & 4)) {
            st.keys.push({ vk, up: Boolean(fl & 2), t: Date.now(), hwnd: st.hwnd });
          }
        } else {
          st.mouse.push({ flags: buf.readUInt32LE(o + 20), t: Date.now(), hwnd: st.hwnd });
        }
      }
      return n;
    },
    "void *GetForegroundWindow()": () => (st.hwnd ? { addr: st.hwnd } : null),
    "int GetWindowTextW(void *hwnd, _Out_ uint8_t *buf, int maxCount)": () => 0,
    "int SetForegroundWindow(void *hwnd)": () => 1,
    "int GetClassNameW(void *hwnd, _Out_ uint8_t *buf, int maxCount)": () => 0,
    "int16_t GetAsyncKeyState(int vKey)": (vk) => {
      if (vk === 0x1b && st.simEscapeDown) return -32768;
      if (vk === 0x41 && st.simUserKeyDown) return -32768;
      return 0;
    },
    "int GetSystemMetrics(int nIndex)": (i) => (i === 78 ? 1920 : i === 79 ? 1080 : 0),
    "int ClipCursor(const void *rect)": () => 1,
    "int GetWindowDisplayAffinity(void *hwnd, _Out_ uint32_t *affinity)": (_h, o) => {
      o[0] = 0x11;
      return 1;
    },
    "int SetWindowDisplayAffinity(void *hwnd, uint32_t affinity)": () => 1,
    "void * __stdcall WindowFromPoint(int x, int y)": () => (st.hwnd ? { addr: st.hwnd } : null),
    "void * __stdcall GetAncestor(void *hwnd, uint32_t flags)": (h) => h,
    "uint32_t GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)": (_h, o) => {
      o[0] = st.pid;
      return 1;
    },
    "int IsWindow(void *hwnd)": () => 1,
  };
  return {
    load: () => ({
      func: (sig) => {
        if (!fns[sig]) throw new Error(`unmocked koffi signature: ${sig}`);
        return fns[sig];
      },
    }),
    address: (p) => (p && typeof p.addr === "number" ? p.addr : Number(p) || 0),
    decode: (b) => b,
  };
}

class FakeBrain extends EventEmitter {
  constructor() {
    super();
    this.results = [];
    this.sentTexts = [];
    this.sessionId = "s_test";
    this.brainInfo = { proposals_v1: true };
    this.seq = 2;
    this.verified = true;
    this.port = 1;
  }
  async startBrain() {}
  async connectSession() {
    return { session: "s_test", proposals_v1: true };
  }
  async stop() {}
  sendCommandResults(r) {
    this.results.push(...r);
  }
  sendInputNack() {}
  stopLive() {}
  clockNow() {
    return Date.now() / 1000;
  }
  sendText(t) {
    this.sentTexts.push(t);
    return true;
  }
  sendAxResult() {}
}

async function createRealisticHarness(t, opts = {}) {
  const srcRoot = opts.srcRoot || process.env.SKYFALL_VERIFY_SRC || path.resolve(__dirname, "..", "src");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-stop-winid-"));
  const filename = path.join(srcRoot, "main.js");
  const load = createRequire(filename);
  const { DesktopBridge } = require(path.join(srcRoot, "desktop-bridge.js"));
  const { createWin32Driver } = require(path.join(srcRoot, "win32.js"));

  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  };
  const app = { commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
  const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
  const shell = {
    openExternal: async (url) => {
      state.openedUrls.push(url);
      state.browserOpened = true;
    },
    openPath: async (p) => {
      state.openedPaths.push(p);
      return "";
    },
  };
  let clipText = opts.initialClipboard || "secret-token-123";
  const clipboard = {
    readText: () => clipText,
    writeText: (val) => {
      clipText = String(val || "");
      state.clipboardWrites.push(clipText);
    },
    clear: () => {
      clipText = "";
    },
  };

  const winId11 = makeRealWindowId(50, 11, 1);
  const winId22 = makeRealWindowId(50, 22, 1);
  assert.match(winId11, /^[0-9a-f]{32}$/);
  assert.notEqual(winId11, "11");

  const elements11 = opts.elements || [
    { n: 1, cx: 150, cy: 150, title: "Details", role: "button", enabled: true, score: 100, x: 140, y: 140, w: 24, h: 24 },
    { n: 2, cx: 220, cy: 150, title: "Source", role: "button", enabled: true, score: 100, x: 210, y: 140, w: 24, h: 24 },
    { n: 3, cx: 160, cy: 176, title: "Action A", role: "button", enabled: true, score: 100, x: 120, y: 160, w: 80, h: 32 },
  ];

  const state = {
    hwnd: 11,
    pid: 50,
    appName: "Notepad",
    windowTitle: "Test Window A",
    windowId: winId11,
    winId11,
    winId22,
    closedHwnds: new Set(),
    minimizedHwnds: new Set(),
    maximizedHwnds: new Set(),
    focus: { id: "edit1", elementId: "edit1", runtimeId: "edit1", isEditable: true },
    elements: elements11,
    cursor: { x: 150, y: 150 },
    typed: [],
    keys: [],
    mouse: [],
    acts: [],
    audio: [],
    openedUrls: [],
    openedPaths: [],
    clipboardWrites: [],
    staleRejections: 0,
    uiaDelayMs: opts.uiaDelayMs || 0,
    findDelayMs: opts.findDelayMs || 0,
    actDelayMs: opts.actDelayMs || 0,
    failSend: false,
    simEscapeDown: false,
    simUserKeyDown: false,
    onCharTyped: null,
    onFocusedCall: null,
    charPauseGate: null, // { pauseAtCount, pausedResolve, resumePromise }
  };

  // Custom setTimeout so win32.typeText inter-character delay (16ms) can be deterministically
  // paused right between two characters without flaky timing races.
  function controlledSetTimeout(fn, delay, ...args) {
    const gate = state.charPauseGate;
    if (gate && gate.active && Number(delay) === 16 && state.typed.length >= gate.pauseAtCount && !gate.triggered) {
      gate.triggered = true;
      gate.pausedAtCount = state.typed.length;
      gate.pausedResolve(state.typed.length);
      gate.resumePromise.then(() => {
        fn(...args);
      });
      return { unref() {}, __gated: true };
    }
    return setTimeout(fn, delay, ...args);
  }

  // Provide controllable setTimeout to win32.js as well by loading win32 in a child context when char gating is needed,
  // or even simpler: hook state.onCharTyped? Note: SendInput is synchronous, and right after SendInput returns,
  // win32.typeText executes `if (charDelayMs > 0) await sleep(charDelayMs);` which calls global setTimeout in win32.js!
  // Let's load win32.js inside the same VM context's setTimeout so controlledSetTimeout intercepts win32.js's sleep(16)!
  const win32Src = fs.readFileSync(path.join(srcRoot, "win32.js"), "utf8");
  const win32Mod = { exports: {} };
  const fakeKoffi = createFakeKoffi(state);
  vm.runInNewContext(
    `(function(exports, require, module, __filename, __dirname) { ${win32Src}\n })`,
    {
      setTimeout: controlledSetTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      Buffer,
      console,
      process,
      Math,
      Date,
      Set,
      Map,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Promise,
      Error,
      Uint8Array,
      Uint32Array,
    },
    { filename: path.join(srcRoot, "win32.js") }
  )(
    win32Mod.exports,
    (name) => (name === "koffi" ? fakeKoffi : load(name)),
    win32Mod,
    path.join(srcRoot, "win32.js"),
    srcRoot
  );
  const driver = win32Mod.exports.createWin32Driver(fakeKoffi);
  driver.getForegroundTitle = () => state.windowTitle;

  const makeWindowEntry = (hwnd) => {
    const isA = Number(hwnd) === 11;
    const isChrome = Number(hwnd) === 33;
    const wid = isA ? state.winId11 : isChrome ? makeRealWindowId(80, 33, 1) : state.winId22;
    const min = state.minimizedHwnds.has(Number(hwnd));
    const max = state.maximizedHwnds.has(Number(hwnd));
    return {
      hwnd: Number(hwnd),
      pid: isChrome ? 80 : isA ? 50 : 60,
      appName: isChrome ? "chrome" : isA ? "Notepad" : "Explorer",
      title: isChrome ? "YouTube - Google Chrome" : isA ? "Test Window A" : "Files",
      windowTitle: isChrome ? "YouTube - Google Chrome" : isA ? "Test Window A" : "Files",
      windowId: wid,
      rect: isA ? { x: 0, y: 0, w: 800, h: 600 } : { x: 820, y: 0, w: 800, h: 600 },
      minimized: min,
      maximized: max,
      restored: !min && !max,
      normal: !min && !max,
      state: min ? "minimized" : max ? "maximized" : "normal",
      visible: !state.closedHwnds.has(Number(hwnd)),
      foreground: state.hwnd === Number(hwnd),
      hasModalDialog: false,
    };
  };

  const snap = () => ({
    ok: true,
    hwnd: state.hwnd,
    pid: state.pid,
    appName: state.appName,
    windowTitle: state.windowTitle,
    windowId: state.windowId,
    focus: { ...state.focus, value: state.typed.map((x) => x.ch).join("") },
    elements: state.elements.map((e) => ({ ...e })),
    passwordRects: [],
    isSelf: false,
  });

  const isWrongWindowId = (suppliedId, expectedLiveId = state.windowId) =>
    Boolean(suppliedId !== undefined && suppliedId !== null && String(suppliedId) !== "" && String(suppliedId) !== String(expectedLiveId));

  const uia = {
    snapshot: async (args = {}) => {
      const targetH = Number(args.targetHwnd || state.hwnd);
      const w = makeWindowEntry(targetH);
      return {
        ...snap(),
        hwnd: w.hwnd,
        pid: w.pid,
        appName: w.appName,
        windowTitle: w.windowTitle,
        windowId: w.windowId,
      };
    },
    focused: async () => {
      if (typeof state.onFocusedCall === "function") {
        await state.onFocusedCall();
      }
      if (state.uiaDelayMs) await sleep(state.uiaDelayMs);
      if (!state.hwnd || state.closedHwnds.has(Number(state.hwnd))) {
        return { ok: false, error: "no_foreground_window" };
      }
      return snap();
    },
    hit: async () => ({
      ok: true,
      hwnd: state.hwnd,
      pid: state.pid,
      appName: state.appName,
      windowId: state.windowId,
      isSelf: false,
      hit: { isPassword: false, title: "Details", role: "button" },
    }),
    windows: async () => {
      const ids = state.browserOpened ? [11, 22, 33] : [11, 22];
      const list = ids.filter((h) => !state.closedHwnds.has(h)).map(makeWindowEntry);
      return {
        ok: true,
        querySucceeded: true,
        complete: true,
        truncated: false,
        foregroundHwnd: state.hwnd,
        windows: list,
      };
    },
    windowState: async (a = {}) => {
      const hNum = Number(a.hwnd || 0);
      if (state.closedHwnds.has(hNum) || (hNum !== 11 && hNum !== 22)) {
        return {
          ok: true,
          querySucceeded: true,
          exists: false,
          hwnd: hNum,
          handleReused: false,
        };
      }
      const w = makeWindowEntry(hNum);
      const reused = isWrongWindowId(a.expectedWindowId, w.windowId);
      return {
        ok: true,
        querySucceeded: true,
        exists: true,
        ...w,
        handleReused: reused,
      };
    },
    browserTabs: async () => ({
      ok: true,
      tabs: [{ index: 1, title: "YouTube", url: "https://www.youtube.com/", selected: true, browser: "chrome" }],
    }),
    selectBrowserTab: async () => ({
      ok: true,
      tab: { index: 1, title: "YouTube", url: "https://www.youtube.com/", selected: true, browser: "chrome" },
    }),
    find: async (a = {}) => {
      if (state.findDelayMs) await sleep(state.findDelayMs);
      const targetH = Number(a.hwnd || state.hwnd || 11);
      const liveId = targetH === 22 ? state.winId22 : state.winId11;
      if (isWrongWindowId(a.windowId, liveId)) {
        state.staleRejections += 1;
        return { ok: false, error: "stale_target", matches: [] };
      }
      const q = String(a.query || "").trim().toLowerCase();
      const matches = state.elements
        .filter((e) => !q || e.title.toLowerCase().includes(q))
        .map((e) => ({ ...e, score: 100 }));
      return { ok: true, windowId: liveId, matches };
    },
    act: async (a = {}) => {
      if (state.actDelayMs) await sleep(state.actDelayMs);
      if (isWrongWindowId(a.windowId, state.windowId)) {
        state.staleRejections += 1;
        return { ok: false, error: "stale_target" };
      }
      state.acts.push({ kind: "uia_act", n: a.n ?? a.id, action: a.action, windowId: a.windowId, hwnd: state.hwnd, t: Date.now() });
      return { ok: true, via: "ax-press" };
    },
    capture: async () => ({ ok: true, width: 64, height: 64, jpegBase64: Buffer.from("fake").toString("base64") }),
    ocr: async () => ({ ok: true, text: "READY_TRIGGER", matches: [{ text: "READY_TRIGGER", x: 10, y: 10, w: 50, h: 16 }] }),
    focusApp: async (a = {}) => {
      state.acts.push({ kind: "focusApp", query: a.query, hwnd: a.hwnd || state.hwnd, t: Date.now() });
      return { ok: true, hwnd: state.hwnd, pid: state.pid, appName: state.appName, windowTitle: state.windowTitle };
    },
    closeWindow: async (a = {}) => {
      const hNum = Number(a.hwnd || state.hwnd);
      state.closedHwnds.add(hNum);
      if (state.hwnd === hNum) state.hwnd = 22;
      state.acts.push({ kind: "close", hwnd: hNum, t: Date.now() });
      return { ok: true };
    },
    minimizeWindow: async (a = {}) => {
      const hNum = Number(a.hwnd || state.hwnd);
      state.minimizedHwnds.add(hNum);
      state.acts.push({ kind: "minimize", hwnd: hNum, t: Date.now() });
      return { ok: true };
    },
    maximizeWindow: async (a = {}) => {
      const hNum = Number(a.hwnd || state.hwnd);
      state.maximizedHwnds.add(hNum);
      state.minimizedHwnds.delete(hNum);
      state.acts.push({ kind: "maximize", hwnd: hNum, t: Date.now() });
      return { ok: true };
    },
    takeover: async (a = {}) => ({ ok: true, baselineSeq: 0, physSeq: a.physSeq || 0 }),
  };

  const audio = {
    setVolume: async (v) => {
      if (state.hangVolume) return new Promise(() => {});
      state.audio.push({ v, t: Date.now() });
      return { ok: true, volume: v };
    },
    setMute: async (m) => {
      state.audio.push({ m, t: Date.now() });
      return { ok: true, muted: m };
    },
    list: async () => ({ ok: true, render: [], capture: [] }),
  };

  let mainSrc = fs.readFileSync(filename, "utf8");
  if (opts.l4TimeoutMs) {
    mainSrc = mainSrc.replace("}, 25000);", `}, ${Number(opts.l4TimeoutMs)});`);
  }

  const sandbox = {
    harnessOpts: opts,
    state,
    dir,
    driver,
    uiaSim: uia,
    audioSim: audio,
    clipboardSim: clipboard,
    shellSim: shell,
    setTimeout: controlledSetTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Buffer,
    console,
    process: Object.assign(new EventEmitter(), { argv: ["--smoke"], pid: 100 }),
    require: (n) => {
      if (n === "electron") {
        return {
          app,
          screen,
          shell,
          clipboard,
          ipcMain: { handle() {}, on() {} },
          globalShortcut: { register() {}, unregisterAll() {} },
          powerMonitor: { on() {} },
          desktopCapturer: { getSources: async () => [] },
          nativeImage: { createFromBitmap: () => ({ toJPEG: () => Buffer.alloc(0) }) },
        };
      }
      if (n === "./brain-client") {
        return { ...load(n), BrainClient: FakeBrain };
      }
      return load(n);
    },
  };

  vm.runInNewContext(
    mainSrc +
      `
    store = new SettingsStore(dir);
    store.update({ driveConsent: true, confirmations: false, yolo: true });
    yoloMode.enable(30);
    workflows = new WorkflowStore(dir);
    metrics = new MetricsTracker();
    win32 = driver;
    uia = uiaSim;
    audioCtrl = audioSim;
    workspaces = new WorkspaceManager(dir);
    clipboardEngine = new ClipboardEngine({ clipboard: clipboardSim, isShielded: () => false });
    if (harnessOpts.queueTimeoutMs) {
      const origOnTimeout = appTaskQueue.onTimeout;
      appTaskQueue = new (require(${JSON.stringify(path.join(srcRoot, "task-queue.js"))}).AppTaskQueue)({
        dedupTtlMs: 0,
        taskTimeoutMs: harnessOpts.queueTimeoutMs,
        onTimeout: origOnTimeout,
      });
    } else {
      appTaskQueue.dedupTtlMs = 0;
    }
    executor = new (require(${JSON.stringify(path.join(srcRoot, "executor.js"))}).CommandExecutor)({
      win32,
      uiaClient: uia,
      clipboard: clipboardSim,
      shell: shellSim,
      selfPid: 100,
    });
    routineScheduler = new RoutineScheduler({
      userDataDir: dir,
      onRunCommand: (cmd) => dispatchUserCommand(cmd, { fromWorkflow: true }),
    });
    screenWatcher = new ScreenWatcher({
      captureScreenshot: () => handleBridgeScreenshot(),
      runOcr: async ({ query }) => uia.ocr({ query }),
      readBrowserTab: async () => ({ ok: false, error: "extension_not_connected" }),
      isShielded: () => false,
      onTrigger: () => {},
      onRunCommand: (cmd) => dispatchUserCommand(cmd, { fromWorkflow: true }),
    });
    secretRelay = new SecretRelayEngine({
      clipboard: clipboardSim,
      clipboardEngine,
      requestApproval: async () => true,
      selectTab: async (query) => handleBridgeSelectTab({ query }),
      clickControl: async (query) => {
        const fresh = await readFreshDestinationEvidence();
        const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
        return dispatchUserCommand("click " + query, { fromWorkflow: true, expectedDestination });
      },
      focusControl: async (query) => {
        const fresh = await readFreshDestinationEvidence();
        const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
        return dispatchUserCommand("click " + query, { fromWorkflow: true, expectedDestination });
      },
      sendCopy: async () => {
        const fresh = await readFreshDestinationEvidence();
        const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
        return dispatchUserCommand("copy", { fromWorkflow: true, expectedDestination });
      },
      sendPaste: async () => {
        const fresh = await readFreshDestinationEvidence();
        const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
        return dispatchUserCommand("paste", { fromWorkflow: true, expectedDestination });
      },
    });
    lastUiaSnapshot = { ...state };
    getUiaSnapshotFast = async () => ({ snapshot: { ...state, elements: state.elements } });
    refreshUiaSnapshot = async () => ({ ...state, elements: state.elements });
    if (harnessOpts.enableKeyMonitor) {
      startGlobalKeyMonitor();
      state.hasKeyMonitor = true;
    }
    Object.assign(state, {
      hardStop: (s) => triggerHardStop(s),
      classify: (c) => classifyCommand(c),
      saveWf: (n, s) => workflows.saveWorkflow({ name: n, steps: s }),
      bar: (c) => dispatchUserCommand(c),
      direct: (c, o) => dispatchUserCommand(c, o),
      setMode: (m) => { activeMode = m; },
      connectBrain: async (m = "drive") => {
        await _connectBrainFromSettingsImpl({ modeOverride: m });
        activeMode = m;
        executor.setContext({ windowId: state.windowId, elements: state.elements });
        return brain;
      },
      getBrain: () => brain,
      startTask: (id) => {
        activeTask = { task_id: id, state: "active" };
        brainTaskActive = true;
        brainTaskEpoch = cancellationController.currentEpoch();
      },
      identity: () => ({
        gen: sessionManager.state.generation,
        rev: Math.max(1, sessionManager.currentRevision()),
      }),
      setContext: (c) => executor.setContext(c),
      stopKeyMonitor: () => { if (keyPollTimer) { clearInterval(keyPollTimer); keyPollTimer = null; } },
      runWatchCommand: (cmd) => screenWatcher.onRunCommand(cmd),
      handlers: {
        onDo: handleBridgeDo,
        onPreInvoke: handleBridgePreInvoke,
        onIngest: handleBridgeIngest,
        onWindows: handleBridgeWindows,
        onStatus: handleBridgeStatus,
        onBatch: handleBridgeBatch,
        onWorkflows: handleBridgeWorkflows,
        onSession: handleBridgeSession,
        onRoutines: handleBridgeRoutines,
        onWatcher: handleBridgeWatcher,
        onSecretRelay: handleBridgeSecretRelay,
        onStop: handleBridgeStop,
      },
    });
    `,
    sandbox,
    { filename }
  );

  const bridge = new DesktopBridge({
    bridgeFile: path.join(dir, "bridge.json"),
    ...state.handlers,
  });
  const { port } = await bridge.start();
  const post = (u, b) => httpJson("POST", port, u, b, bridge.token);
  const get = (u) => httpJson("GET", port, u, null, bridge.token);
  const cleanup = async () => {
    state.stopKeyMonitor();
    if (driver.stopHeldRecovery) driver.stopHeldRecovery();
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  if (t && typeof t.after === "function") t.after(cleanup);

  return {
    state,
    driver,
    uia,
    audio,
    dir,
    port,
    token: bridge.token,
    post,
    get,
    text: () => state.typed.map((x) => x.ch).join(""),
    armCharPauseGate(pauseAtCount = 5) {
      let pausedResolve;
      let resumeResolve;
      const pausedPromise = new Promise((r) => (pausedResolve = r));
      const resumePromise = new Promise((r) => (resumeResolve = r));
      state.charPauseGate = {
        active: true,
        triggered: false,
        pauseAtCount,
        pausedAtCount: 0,
        pausedResolve,
        resumePromise,
      };
      return {
        waitUntilPaused: () => pausedPromise,
        resume: () => {
          state.charPauseGate.active = false;
          resumeResolve();
        },
      };
    },
    close: cleanup,
  };
}

function makeAiProposalEnvelope(h, id, line, mode = "drive", taskId = "t_1") {
  const { gen, rev } = h.state.identity();
  const now = Date.now();
  return {
    proposalContract: "skyfall.proposal.v1",
    cmds: [{ cmd_id: id, line, seq: 1, frame_seq: 1, mode }],
    envelopes: [
      {
        contractVersion: "skyfall.proposal.v1",
        sessionId: "s_test",
        sessionGeneration: gen,
        taskId,
        actionId: id,
        cmdId: id,
        observationVersion: 1,
        instructionRevision: rev,
        targetIdentity: { kind: "system", id: "desktop:type", label: "desktop" },
        params: { cmdId: id, line, verb: line.split(" ")[0], mode, seq: 1, frameSeq: 1, axOnly: false, hasImage: false },
        riskClass: "routine",
        issuedAt: now,
        expiresAt: now + 30000,
        expectedEffect: { kind: "text_input", verb: line.split(" ")[0], mutating: true },
      },
    ],
  };
}

async function triggerStopVia(h, via, operationId = null) {
  if (via === "http") {
    return (await h.post("/v1/stop", operationId ? { operationId } : {})).json;
  }
  if (via === "escape") {
    if (h.state.hasKeyMonitor) {
      // Simulate real physical Esc-Esc double tap polled by startGlobalKeyMonitor
      h.state.simEscapeDown = true;
      await sleep(55);
      h.state.simEscapeDown = false;
      await sleep(55);
      h.state.simEscapeDown = true;
      await sleep(55);
      h.state.simEscapeDown = false;
      await sleep(55);
      return { ok: true, via: "escape_monitor" };
    }
    h.state.hardStop("escape");
    return { ok: true, via: "escape" };
  }
  if (via === "human_takeover") {
    if (h.state.hasKeyMonitor) {
      // Simulate real physical user key takeover polled by startGlobalKeyMonitor
      h.state.simUserKeyDown = true;
      await sleep(55);
      h.state.simUserKeyDown = false;
      await sleep(20);
      return { ok: true, via: "human_takeover_monitor" };
    }
    h.state.hardStop("human_takeover");
    return { ok: true, via: "human_takeover" };
  }
  throw new Error(`Unknown stop via: ${via}`);
}

const FOLLOW_UP_COMMANDS = [
  "set volume to 20",
  "mute",
  "pause music",
  "open youtube",
  "show numbers",
  "set volume to 20 and mute",
];

// ============================================================================
// 1. DETERMINISTIC STOP RACES (/v1/do typing & AI typing paused between 2 chars)
// ============================================================================

test("1a. Deterministic stop race on /v1/do typing: stop + immediate next command never revives typing (<= 1 extra char)", async () => {
  const payload = "abcdefghij".repeat(4); // 40 chars
  for (const via of ["http", "escape", "human_takeover"]) {
    for (const followCmd of FOLLOW_UP_COMMANDS) {
      const h = await createRealisticHarness(null);
      try {
        const gate = h.armCharPauseGate(5);
        // Do NOT await typing before sending stop and next command!
        const typingPromise = h.post("/v1/do", {
          command: `type "${payload}"`,
          mode: "drive",
          operationId: "op-typing-race",
          allowDuplicate: true,
        });
        const pausedCount = await gate.waitUntilPaused();
        assert.equal(pausedCount, 5);

        await triggerStopVia(h, via, "op-typing-race");
        const followPromise = h.post("/v1/do", {
          command: followCmd,
          mode: "drive",
          operationId: "op-follow-race",
          allowDuplicate: true,
        });
        const followRes = (await followPromise).json;

        // Now resume the paused typing loop right between char 5 and char 6!
        gate.resume();
        const typingRes = (await typingPromise).json;

        const extraChars = h.state.typed.length - pausedCount;
        assert.ok(
          extraChars <= 1,
          `[${via} -> ${followCmd}] expected <= 1 extra char after stop, got ${extraChars} (total ${h.state.typed.length}/${payload.length})`
        );
        assert.equal(typingRes.ok, false, `[${via} -> ${followCmd}] stopped typing must report ok:false`);
        assert.equal(typingRes.cancelled, true, `[${via} -> ${followCmd}] stopped typing must report cancelled:true`);
        assert.equal(followRes.ok, true, `[${via} -> ${followCmd}] follow-up command after stop must succeed: ${JSON.stringify(followRes)}`);
      } finally {
        await h.close();
      }
    }
  }
});

test("1b. Deterministic stop race on AI msg:computer.commands typing: stop + immediate next command never revives AI typing", async () => {
  const payload = "abcdefghij".repeat(4); // 40 chars
  for (const via of ["http", "escape", "human_takeover"]) {
    for (const followCmd of FOLLOW_UP_COMMANDS) {
      const h = await createRealisticHarness(null);
      try {
        const brain = await h.state.connectBrain("drive");
        h.state.startTask("t_1");
        const gate = h.armCharPauseGate(5);

        brain.emit("msg:computer.commands", makeAiProposalEnvelope(h, "c_1", `type "${payload}"`, "drive"));
        const pausedCount = await gate.waitUntilPaused();
        assert.equal(pausedCount, 5);

        await triggerStopVia(h, via);
        const followRes = (await h.post("/v1/do", { command: followCmd, mode: "drive", allowDuplicate: true })).json;

        gate.resume();
        for (let i = 0; i < 200 && brain.results.length === 0; i++) await sleep(5);

        const extraChars = h.state.typed.length - pausedCount;
        assert.ok(
          extraChars <= 1,
          `[AI ${via} -> ${followCmd}] expected <= 1 extra char after stop, got ${extraChars} (total ${h.state.typed.length}/${payload.length})`
        );
        assert.equal(brain.results.length, 1);
        assert.equal(brain.results[0].ok, false, `[AI ${via} -> ${followCmd}] stopped AI typing must report ok:false`);
        assert.equal(followRes.ok, true, `[AI ${via} -> ${followCmd}] follow-up command after stop must succeed`);
      } finally {
        await h.close();
      }
    }
  }
});

// ============================================================================
// 2. STOP PHRASES ON EVERY PATH + IDLE LOCAL ANSWER + WHOLE PHRASES + COMPLETED TEXT
// ============================================================================

test("2a. Every stop phrase on every entry path immediately stops active typing before the queue and returns ok:true", async () => {
  const payload = "abcdefghijklmnopqrstuvwxyz0123456789".repeat(3); // 108 chars
  const phrases = ["stop", "cancel", "stop typing", "cancel that", "wait, stop"];
  const senders = [
    ["/v1/do", (h, w) => h.post("/v1/do", { command: w, mode: "drive", allowDuplicate: true }).then((r) => r.json)],
    [
      "/v1/preinvoke",
      async (h, w) => {
        const res = (
          await h.post("/v1/preinvoke", {
            hookEventName: "PreInvocation",
            invocationNum: 0,
            conversationId: "conv-stop",
            initialNumSteps: 3,
            lastUserInput: w,
          })
        ).json;
        // Gemini MUST still receive the user's message (terminationBehavior must not block)
        assert.ok(!res.terminationBehavior, `PreInvoke hook must not swallow user message: ${JSON.stringify(res)}`);
        const noteStr = JSON.stringify(res.injectSteps || []);
        assert.match(noteStr, /ok=true/, `PreInvoke hook must execute stop with ok=true: ${JSON.stringify(res)}`);
        return { ok: true, hookRes: res };
      },
    ],
    [
      "/v1/ingest",
      (h, w) =>
        h
          .post("/v1/ingest", {
            sessionId: "s1",
            requestId: `req-${w}`,
            revision: 1,
            status: "final",
            text: w,
          })
          .then((r) => r.json),
    ],
    ["/v1/batch", (h, w) => h.post("/v1/batch", { commands: [w], mode: "drive" }).then((r) => r.json)],
    [
      "Skyfall bar",
      (h, w) => {
        h.state.setMode("drive");
        return h.state.bar(w);
      },
    ],
  ];

  for (const phrase of phrases) {
    for (const [pathName, sendStop] of senders) {
      const h = await createRealisticHarness(null);
      try {
        await h.state.connectBrain("drive");
        const gate = h.armCharPauseGate(8);
        const typingPromise = h.post("/v1/do", {
          command: `type "${payload}"`,
          mode: "drive",
          allowDuplicate: true,
        });
        const atStop = await gate.waitUntilPaused();

        // Dispatch stop phrase WHILE typing is still holding its queue locks!
        const stopResPromise = sendStop(h, phrase);
        // Must resolve BEFORE gate.resume() — proving it did NOT wait behind typing in the queue!
        const stopRes = await Promise.race([
          stopResPromise,
          sleep(600).then(() => ({ __queuedBehindTyping: true })),
        ]);
        gate.resume();
        const typingRes = (await typingPromise).json;

        assert.ok(
          !stopRes.__queuedBehindTyping,
          `["${phrase}" on ${pathName}] queued behind active typing instead of running before the queue`
        );
        assert.equal(stopRes.ok, true, `["${phrase}" on ${pathName}] must return ok:true, got ${JSON.stringify(stopRes)}`);
        assert.ok(
          h.state.typed.length - atStop <= 1,
          `["${phrase}" on ${pathName}] typing continued (${h.state.typed.length}/${payload.length})`
        );
        assert.equal(typingRes.ok, false);
        assert.equal(typingRes.cancelled, true);
        assert.equal(h.state.getBrain().sentTexts.length, 0, `["${phrase}" on ${pathName}] must never escalate to AI planner`);
      } finally {
        await h.close();
      }
    }
  }
});

test("2b. With nothing running, bare 'stop' and 'cancel' on Skyfall bar and /v1/do answer locally without calling AI, and 'stop the music' stays a media command", async () => {
  const h = await createRealisticHarness(null, { l4TimeoutMs: 250 });
  try {
    const brain = await h.state.connectBrain("drive");
    h.state.setMode("drive");

    for (const phrase of ["stop", "cancel"]) {
      const doRes = (await h.post("/v1/do", { command: phrase, mode: "drive", allowDuplicate: true })).json;
      assert.equal(doRes.ok, true, `/v1/do "${phrase}" when idle must return ok:true`);
      const barRes = await h.state.bar(phrase);
      assert.equal(barRes.ok, true, `bar "${phrase}" when idle must return ok:true`);
    }
    assert.equal(brain.sentTexts.length, 0, "Idle stop/cancel must never call AI planner");

    // Whole-phrase matching only: "stop the music" must NOT match correction_stop or cancel active typing!
    const route = h.state.classify("stop the music");
    assert.notEqual(route && route.kind, "correction_stop", "'stop the music' must not classify as correction_stop");
    assert.equal(route && route.kind, "media_key", "'stop the music' should route to media_key");
  } finally {
    await h.close();
  }
});

test("2c. Text that finished before a stop took effect is reported as completed (ok:true), not cancelled", async () => {
  const h = await createRealisticHarness(null);
  try {
    // Pause during post-typing UIA/return window AFTER all 5 characters have already been typed!
    let finishResolve;
    let enteredPostType = null;
    const postTypeEnteredPromise = new Promise((r) => (enteredPostType = r));
    const holdPostTypePromise = new Promise((r) => (finishResolve = r));

    // Hook refreshUiaSnapshot / snapshotCache or final completion right after all 5 chars typed:
    // Easier: type "hello" (5 chars). When char 5 is typed, trigger hardStop synchronously on the 5th char AFTER it is emitted,
    // OR trigger stop after typing loop finishes its last char sleep!
    let stoppedAfterLastChar = false;
    h.state.onCharTyped = (count) => {
      if (count === 5 && !stoppedAfterLastChar) {
        stoppedAfterLastChar = true;
        // Schedule stop 2ms later while the final charDelayMs sleep(16) is finishing after the 5th (last) character!
        setTimeout(() => {
          h.state.hardStop("mcp");
          if (enteredPostType) enteredPostType();
          if (finishResolve) finishResolve();
        }, 2);
      }
    };

    const res = (await h.post("/v1/do", { command: 'type "hello"', mode: "drive", operationId: "op-done-before-stop" })).json;
    await postTypeEnteredPromise;
    await holdPostTypePromise;
    assert.equal(h.text(), "hello");
    assert.equal(res.ok, true, `Completed text ("hello") must report ok:true, got ${JSON.stringify(res)}`);
    assert.ok(!res.cancelled, `Completed text must not report cancelled:true, got ${JSON.stringify(res)}`);
  } finally {
    await h.close();
  }
});

// ============================================================================
// 3. EVERY CALLER IN THE RULE WORKS ON ITS FIRST TRY AFTER A STOP
// ============================================================================

test("3. Every caller in THE RULE works on its first try right after a stop", async () => {
  const callers = [
    ["/v1/do", async (h) => (await h.post("/v1/do", { command: 'type "ok"', mode: "drive", allowDuplicate: true })).json, (h) => h.text() === "ok"],
    ["/v1/batch", async (h) => (await h.post("/v1/batch", { commands: ['type "ok"'], mode: "drive" })).json, (h) => h.text() === "ok"],
    [
      "/v1/workflows",
      async (h) => {
        h.state.saveWf("wf-ok", ['type "ok"']);
        return (await h.post("/v1/workflows", { action: "run", name: "wf-ok", mode: "drive" })).json;
      },
      (h) => h.text() === "ok",
    ],
    [
      "/v1/preinvoke",
      async (h) => {
        const r = (
          await h.post("/v1/preinvoke", {
            hookEventName: "PreInvocation",
            invocationNum: 0,
            conversationId: "c-after",
            initialNumSteps: 1,
            lastUserInput: "set volume to 35",
          })
        ).json;
        return { ok: /ok=true/.test(JSON.stringify(r)) };
      },
      (h) => h.state.audio.some((a) => a.v === 35),
    ],
    [
      "/v1/ingest",
      async (h) =>
        (
          await h.post("/v1/ingest", {
            sessionId: "s-after",
            requestId: "r-after",
            revision: 1,
            status: "final",
            text: 'type "ok"',
            mode: "drive",
          })
        ).json,
      (h) => h.text() === "ok",
    ],
    [
      "/v1/session",
      async (h) =>
        (
          await h.post("/v1/session", {
            action: "execute_plan",
            goal: "press enter",
            mode: "drive",
          })
        ).json,
      (h) => h.state.keys.some((k) => !k.up && k.vk === 0x0d),
    ],
    [
      "Skyfall bar",
      async (h) => {
        h.state.setMode("drive");
        return h.state.bar('type "ok"');
      },
      (h) => h.text() === "ok",
    ],
    [
      "scheduled routines",
      async (h) => {
        h.state.setMode("drive");
        await h.post("/v1/routines", { action: "create", name: "r1", command: 'type "ok"', intervalMin: 15, enabled: true });
        return (await h.post("/v1/routines", { action: "run_now", name: "r1" })).json;
      },
      (h) => h.text() === "ok",
    ],
    [
      "screen watches",
      async (h) => {
        h.state.setMode("drive");
        return h.state.runWatchCommand('type "ok"');
      },
      (h) => h.text() === "ok",
    ],
    [
      "secret relay",
      async (h) => {
        h.state.setMode("drive");
        return (
          await h.post("/v1/secret-relay", {
            sourceClickQuery: "Source",
            targetFocusQuery: "Details",
          })
        ).json;
      },
      (h) => h.state.acts.length >= 2 && h.state.keys.length >= 2,
    ],
    [
      "AI computer.commands",
      async (h) => {
        const brain = await h.state.connectBrain("drive");
        h.state.startTask("t_after");
        brain.emit("msg:computer.commands", makeAiProposalEnvelope(h, "c_after", 'type "ok"', "drive", "t_after"));
        for (let i = 0; i < 150 && brain.results.length === 0; i++) await sleep(5);
        return brain.results[0] || { ok: false };
      },
      (h) => h.text() === "ok",
    ],
  ];

  for (const [name, invokeCaller, checkEffect] of callers) {
    const h = await createRealisticHarness(null);
    try {
      await h.post("/v1/stop", {});
      const res = await invokeCaller(h);
      assert.equal(Boolean(res && res.ok), true, `[${name}] failed on first try after stop: ${JSON.stringify(res)}`);
      assert.equal(checkEffect(h), true, `[${name}] produced no effect on first try after stop`);
    } finally {
      await h.close();
    }
  }
});

// ============================================================================
// 4. REALISTIC 32-HEX WINDOW ID TARGETING (hwnd+pid without windowId, handle-as-id, etc.)
// ============================================================================

test("4. Named click, point, hover, drag, click #1, and window actions work with realistic 32-hex window IDs across all target shapes", async () => {
  const commands = [
    "click Details",
    "point to Details",
    "hover over Details",
    "drag Source to Details",
    "click #1",
    "close window",
    "minimize notepad",
  ];
  const targetShapes = ["none", "hwnd+pid", "hwnd+pid+realId", "hwnd+pid+handleAsId", "echoedTargetedWindow", "fromWindowsEndpoint"];

  for (const cmd of commands) {
    for (const shape of targetShapes) {
      const h = await createRealisticHarness(null);
      try {
        h.state.setContext({ elements: h.state.elements });
        let target = null;
        if (shape === "hwnd+pid") {
          target = { hwnd: 11, pid: 50 };
        } else if (shape === "hwnd+pid+realId") {
          target = { hwnd: 11, pid: 50, windowId: h.state.winId11 };
        } else if (shape === "hwnd+pid+handleAsId") {
          target = { hwnd: 11, pid: 50, windowId: "11" };
        } else if (shape === "echoedTargetedWindow") {
          const seed = (await h.post("/v1/do", { command: 'type "a"', mode: "drive", target: { hwnd: 11, pid: 50 } })).json;
          assert.equal(seed.ok, true);
          assert.ok(seed.targetedWindow);
          assert.notEqual(seed.targetedWindow.windowId, "11", "targetedWindow.windowId must never be the handle number");
          target = seed.targetedWindow;
          h.state.typed.length = 0;
        } else if (shape === "fromWindowsEndpoint") {
          const w = (await h.get("/v1/windows")).json;
          assert.ok(w.target);
          assert.notEqual(w.target.windowId, "11", "/v1/windows target.windowId must never be the handle number");
          target = w.target;
        }

        const res = (
          await h.post("/v1/do", {
            command: cmd,
            mode: "drive",
            allowDuplicate: true,
            ...(target ? { target } : {}),
          })
        ).json;

        assert.equal(
          res.ok,
          true,
          `["${cmd}" with ${shape}] failed (stale=${h.state.staleRejections}): ${JSON.stringify(res)}`
        );
        assert.equal(
          h.state.staleRejections,
          0,
          `["${cmd}" with ${shape}] sent wrong windowId to native helper (${h.state.staleRejections} stale_target rejections)`
        );
      } finally {
        await h.close();
      }
    }
  }
});

// ============================================================================
// 5. STOPPED COMPOUND REPORTS REAL SUMMED PROGRESS & SKIPS REMAINING STEPS
// ============================================================================

test("5. Stopped compound command sums real partial progress and skips subsequent steps", async () => {
  const h = await createRealisticHarness(null);
  try {
    const longText = "abcdefghij".repeat(8); // 80 chars
    const gate = h.armCharPauseGate(24);
    const compoundPromise = h.post("/v1/do", {
      command: `type "${longText}" then press enter`,
      mode: "drive",
      operationId: "op-compound-stop",
    });
    const atStop = await gate.waitUntilPaused();
    assert.equal(atStop, 24);

    const stopRes = (await h.post("/v1/stop", { operationId: "op-compound-stop" })).json;
    gate.resume();
    const res = (await compoundPromise).json;

    assert.equal(stopRes.requestedOperationAffected, true);
    assert.equal(res.ok, false);
    assert.equal(res.cancelled, true);
    assert.ok(res.insertedChars >= 24, `expected insertedChars >= 24, got ${res.insertedChars}`);
    assert.equal(res.partialProgress && res.partialProgress.started, true, `expected partialProgress.started=true, got ${JSON.stringify(res.partialProgress)}`);
    assert.ok(
      res.partialProgress && res.partialProgress.insertedChars >= 24,
      `expected partialProgress.insertedChars >= 24, got ${JSON.stringify(res.partialProgress)}`
    );
    const enterDowns = h.state.keys.filter((k) => !k.up && k.vk === 0x0d);
    assert.equal(enterDowns.length, 0, "press enter step after stopped typing must never execute");
  } finally {
    await h.close();
  }
});

// ============================================================================
// 6. ONE OPERATION TIMING OUT LEAVES ANOTHER OPERATION'S TYPING ALONE
// ============================================================================

test("6a. Queue task timeout cancels only the timed-out operation and leaves concurrent typing untouched", async () => {
  const h = await createRealisticHarness(null, { queueTimeoutMs: 220 });
  try {
    h.state.hangVolume = true;
    const payload = "y".repeat(6); // 6 chars (~100ms total once resumed, well under 220ms queue timeout)
    const gate = h.armCharPauseGate(3);
    const volPromise = h.post("/v1/do", { command: "set volume to 20", mode: "drive", operationId: "op-vol-timeout" });
    await sleep(140);
    // Start typing at t=140ms and hold at char 3 until volume times out at t=220ms (~80ms later), then resume immediately!
    const typePromise = h.post("/v1/do", { command: `type "${payload}"`, mode: "drive", operationId: "op-type-survive" });
    await gate.waitUntilPaused();
    const volRes = await volPromise;
    gate.resume();
    const typeRes = await typePromise;
    assert.equal(volRes.json.ok, false);
    assert.match(String(volRes.json.error || ""), /timeout/i);
    assert.equal(typeRes.json.ok, true, `concurrent typing was killed by unrelated timeout: ${JSON.stringify(typeRes.json)}`);
    assert.equal(h.text().length, payload.length);
  } finally {
    await h.close();
  }
});

test("6b. L4 vision timeout cancels only the timed-out L4 task and leaves concurrent typing untouched", async () => {
  const h = await createRealisticHarness(null, { l4TimeoutMs: 140 });
  try {
    await h.state.connectBrain("drive");
    h.state.setMode("drive");
    const payload = "z".repeat(30); // ~480ms at 16ms/char -> outlives the 140ms L4 timeout
    // Unrecognized command escalates to L4 and times out at 140ms
    const l4Promise = h.post("/v1/do", {
      command: "analyze the quantum flux widget on screen",
      mode: "drive",
      operationId: "op-l4-timeout",
    });
    await sleep(30);
    // Concurrent direct bar typing runs while L4 hits its timeout
    const barTypePromise = h.state.bar(`type "${payload}"`);
    const [l4Res, typeRes] = await Promise.all([l4Promise, barTypePromise]);
    assert.equal(l4Res.json.ok, false);
    assert.equal(typeRes.ok, true, `concurrent typing was killed by L4 timeout: ${JSON.stringify(typeRes)}`);
    assert.equal(h.text().length, payload.length);
  } finally {
    await h.close();
  }
});

// ============================================================================
// 7, 8, 9 & SECOND STOP WHILE FIRST IS STILL FINISHING
// ============================================================================

test("7. Active duplicate operationId is rejected without overwriting the in-flight operation record", async () => {
  const h = await createRealisticHarness(null);
  try {
    const gate = h.armCharPauseGate(6);
    const firstPromise = h.post("/v1/do", {
      command: 'type "abcdefghijabcdefghij"',
      mode: "drive",
      operationId: "dup-op-1",
    });
    await gate.waitUntilPaused();

    // Second request reuses active "dup-op-1" while first is still running
    const dupRes = await h.post("/v1/do", {
      command: "set volume to 20",
      mode: "drive",
      operationId: "dup-op-1",
    });
    assert.equal(dupRes.json.ok, false, "Duplicate active operationId must be rejected");
    assert.match(String(dupRes.json.error || ""), /duplicate|active/i);

    // Stopping "dup-op-1" must still correlate to the original active typing operation!
    const stopRes = (await h.post("/v1/stop", { operationId: "dup-op-1" })).json;
    gate.resume();
    const firstRes = (await firstPromise).json;

    assert.equal(stopRes.requestedOperationAffected, true);
    assert.equal(stopRes.requestedOperationState, "interrupted_active");
    assert.equal(firstRes.ok, false);
    assert.equal(firstRes.cancelled, true);
  } finally {
    await h.close();
  }
});

test("8. /v1/batch is tracked so /v1/stop lists affected batch IDs in affectedOperationIds and skips remaining steps", async () => {
  const h = await createRealisticHarness(null);
  try {
    const gate = h.armCharPauseGate(6);
    const batchPromise = h.post("/v1/batch", {
      operationId: "batch-op-1",
      commands: ['type "abcdefghijabcdefghij"', "press enter", "press tab"],
      mode: "drive",
    });
    await gate.waitUntilPaused();

    const stopRes = (await h.post("/v1/stop", { operationId: "batch-op-1" })).json;
    gate.resume();
    const batchRes = (await batchPromise).json;

    assert.ok(
      Array.isArray(stopRes.affectedOperationIds) && stopRes.affectedOperationIds.includes("batch-op-1"),
      `Expected batch-op-1 in affectedOperationIds, got ${JSON.stringify(stopRes)}`
    );
    assert.equal(stopRes.requestedOperationAffected, true);
    assert.equal(batchRes.ok, false);
    const postKeys = h.state.keys.filter((k) => !k.up && (k.vk === 0x0d || k.vk === 0x09));
    assert.equal(postKeys.length, 0, "Remaining batch steps (enter, tab) must not run after stop");
  } finally {
    await h.close();
  }
});

test("9. Cancellation right during the final await before a key, click, or scroll prevents sending the input", async () => {
  for (const cmd of ["press enter", "save", "click Details", "scroll down", "left click"]) {
    const h = await createRealisticHarness(null);
    try {
      // Determine how many uia.focused() calls this command makes so we trigger stop during the VERY LAST await!
      let probeCalls = 0;
      h.state.onFocusedCall = async () => {
        probeCalls += 1;
      };
      await h.post("/v1/do", { command: cmd, mode: "drive", allowDuplicate: true });
      const totalFocusedCalls = probeCalls;
      assert.ok(totalFocusedCalls >= 1);

      // Reset recorded effects and now stop right inside the final uia.focused() await!
      h.state.keys.length = 0;
      h.state.mouse.length = 0;
      h.state.acts.length = 0;
      let curCall = 0;
      h.state.onFocusedCall = async () => {
        curCall += 1;
        if (curCall === totalFocusedCalls) {
          await h.post("/v1/stop", {});
        }
      };

      const res = (await h.post("/v1/do", { command: cmd, mode: "drive", allowDuplicate: true })).json;
      const sentInputs =
        h.state.keys.filter((k) => !k.up).length + h.state.mouse.length + h.state.acts.length;
      assert.equal(sentInputs, 0, `[${cmd}] sent input after stop during final await`);
      assert.equal(res.ok, false, `[${cmd}] must return ok:false when stopped during final await`);
      assert.equal(res.cancelled, true, `[${cmd}] must return cancelled:true when stopped during final await`);
    } finally {
      await h.close();
    }
  }
});

test("Second stop while the first stopped operation is still finishing keeps first cancelled and lets next command run", async () => {
  const h = await createRealisticHarness(null);
  try {
    const gate = h.armCharPauseGate(5);
    const firstPromise = h.post("/v1/do", {
      command: 'type "abcdefghijabcdefghij"',
      mode: "drive",
      operationId: "op-two-stops",
    });
    await gate.waitUntilPaused();

    const stop1 = (await h.post("/v1/stop", { operationId: "op-two-stops" })).json;
    // First operation is still paused (not finished yet) when second stop arrives!
    const stop2 = (await h.post("/v1/stop", { operationId: "op-two-stops" })).json;
    gate.resume();
    const firstRes = (await firstPromise).json;

    assert.equal(stop1.ok, true);
    assert.equal(stop1.requestedOperationAffected, true);
    assert.equal(stop2.ok, true);
    assert.equal(firstRes.ok, false);
    assert.equal(firstRes.cancelled, true);
    assert.ok(h.state.typed.length <= 6);

    const afterRes = (await h.post("/v1/do", { command: 'type "fresh"', mode: "drive", allowDuplicate: true })).json;
    assert.equal(afterRes.ok, true);
    assert.ok(h.text().endsWith("fresh"));
  } finally {
    await h.close();
  }
});

// ============================================================================
// 10. LIVE-TEST PIPELINE WITH REALISTIC 32-HEX WINDOW IDS & EVALUATOR HARDENING
// ============================================================================

function evaluateEvidenceJson(dir, evidenceObj, name = "ev") {
  const evPath = path.join(dir, `${name}.json`);
  const outPath = path.join(dir, `${name}.out.json`);
  fs.writeFileSync(evPath, JSON.stringify(evidenceObj, null, 2), "utf8");
  const r = realSpawnSync(
    PWSH,
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", EVALUATOR_PS1, "-EvidencePath", evPath, "-OutputJsonPath", outPath],
    { encoding: "utf8", timeout: 20000 }
  );
  return {
    exitCode: r.status,
    report: fs.existsSync(outPath) ? JSON.parse(fs.readFileSync(outPath, "utf8")) : null,
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

test("10a. Live-test 6-phase pipeline passes against real handlers with realistic 32-hex window IDs", async (t) => {
  const h = await createRealisticHarness(t);
  let base = 0;
  const now = () => Date.now();
  const makeWin = (n) => ({
    hwnd: n,
    pid: 50,
    appName: "Notepad",
    title: n === 11 ? "Test Window A" : "Test Window B",
    windowTitle: n === 11 ? "Test Window A" : "Test Window B",
    windowId: n === 11 ? h.state.winId11 : h.state.winId22,
    rect: { x: 0, y: 0, w: 800, h: 600 },
    minimized: false,
    maximized: false,
    restored: true,
    visible: true,
    foreground: h.state.hwnd === n,
  });
  h.uia.windows = async () => ({
    ok: true,
    querySucceeded: true,
    complete: true,
    truncated: false,
    foregroundHwnd: h.state.hwnd,
    windows: [makeWin(11), makeWin(22)],
  });
  h.uia.windowState = async (a = {}) => {
    const w = makeWin(Number(a.hwnd));
    return {
      ok: true,
      querySucceeded: true,
      exists: true,
      ...w,
      handleReused: Boolean(a.expectedWindowId && String(a.expectedWindowId) !== w.windowId),
    };
  };
  const setFg = (which) => {
    h.state.hwnd = which === "B" ? 22 : 11;
    const w = makeWin(h.state.hwnd);
    h.state.windowTitle = w.title;
    h.state.windowId = w.windowId;
  };
  const setFocus = (editable) => {
    h.state.focus = editable
      ? { id: "boxA", elementId: "boxA", runtimeId: "boxA", isEditable: true }
      : { id: "btnA", elementId: "btnA", runtimeId: "btnA", isEditable: false };
  };
  const textOf = (n) =>
    h.state.typed
      .slice(base)
      .filter((x) => x.hwnd === n)
      .map((x) => x.ch)
      .join("");
  const clicksOf = (n) =>
    h.state.mouse
      .filter((m) => m.hwnd === n && (m.flags & 2))
      .concat(h.state.acts.filter((a) => a.kind === "uia_act" && (a.hwnd || 11) === n));
  const wheelOf = (n) => h.state.mouse.filter((m) => m.hwnd === n && (m.flags & 0x800));
  const eventsOf = (n) => {
    let acc = "";
    const ev = h.state.typed
      .slice(base)
      .filter((x) => x.hwnd === n)
      .map((x) => ({ tsMs: x.t, text: `TEXT value=${(acc += x.ch)}` }));
    return ev
      .concat(
        clicksOf(n).map((c) => ({ tsMs: c.t, text: "CLICK button" })),
        wheelOf(n).map((w) => ({ tsMs: w.t, text: "SCROLL y" }))
      )
      .sort((a, b) => a.tsMs - b.tsMs);
  };
  const snapshot = (reqId) => ({
    ok: true,
    requestId: reqId,
    snapshotTsMs: now(),
    workerPid: 50,
    foregroundHwnd: h.state.hwnd,
    fixtureA: {
      exists: true,
      hwnd: 11,
      pid: 50,
      title: "Test Window A",
      isForeground: h.state.hwnd === 11,
      controlExists: true,
      editableFocused: h.state.focus.isEditable,
    },
    fixtureB: {
      exists: true,
      hwnd: 22,
      pid: 50,
      title: "Test Window B",
      isForeground: h.state.hwnd === 22,
      controlExists: true,
      editableFocused: false,
    },
    pointer: { x: h.state.cursor.x, y: h.state.cursor.y, hwnd: h.state.hwnd, rootHwnd: h.state.hwnd },
    state: {
      textA: textOf(11),
      textB: textOf(22),
      clicksA: clicksOf(11).length,
      clicksB: clicksOf(22).length,
      scrollY_A: wheelOf(11).length * 40,
      scrollY_B: wheelOf(22).length * 40,
    },
    eventsA: eventsOf(11),
    eventsB: eventsOf(22),
  });

  const ctlServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const u = new URL(req.url, "http://127.0.0.1");
      let out;
      if (u.pathname === "/prepare") {
        const b = JSON.parse(body || "{}");
        setFg(b.foreground);
        setFocus(b.focusEditable);
        if (b.resetTextA) base = h.state.typed.length;
        const p = { box: { x: 140, y: 132 }, btn: { x: 160, y: 176 }, scr: { x: 200, y: 240 } }[b.movePointerTo];
        if (p) h.state.cursor = p;
        out = snapshot(b.requestId);
      } else if (u.pathname === "/snapshot") {
        out = snapshot(u.searchParams.get("requestId"));
      } else {
        out = { ok: true };
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => ctlServer.listen(0, "127.0.0.1", r));
  t.after(() => ctlServer.close());

  const infoFile = path.join(h.dir, "pipe-info.json");
  const outFile = path.join(h.dir, "pipe-out.json");
  fs.writeFileSync(
    infoFile,
    JSON.stringify({
      ctl: `http://127.0.0.1:${ctlServer.address().port}`,
      port: h.port,
      token: h.token,
    }),
    "utf8"
  );

  // Run the real live-target-binding-test.ps1 pipeline functions against our real HTTP bridge
  const logDir = path.join(h.dir, "pipe-logs");
  fs.mkdirSync(logDir, { recursive: true });
  const runnerPath = path.join(SCRIPTS_DIR, "live-target-binding-test.ps1");
  const psScript = `
    $ErrorActionPreference = 'Stop'
    $AuditRunner = '${runnerPath.replace(/'/g, "''")}'
    $AuditInfo = '${infoFile.replace(/'/g, "''")}'
    $AuditLog = '${logDir.replace(/'/g, "''")}'
    . $AuditRunner -DotSourceOnly -LogDir $AuditLog
    $ai = Get-Content -LiteralPath $AuditInfo -Raw | ConvertFrom-Json
    $bridge = [pscustomobject]@{ port = $ai.port; token = $ai.token }
    $ctl = $ai.ctl
    function Assert-TargetReady([IntPtr]$hwnd,[uint32]$expectedPid,[string]$label){}
    $tok = $null; $err = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($AuditRunner, [ref]$tok, [ref]$err)
    $asg = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$liveBridgeAdapter' }, $true))
    . ([scriptblock]::Create($asg[0].Extent.Text))
    $fixture = @{
      GetMetadata = { [ordered]@{ workerPid = 50; hwndA = 11L; hwndB = 22L; titleA = 'Test Window A'; titleB = 'Test Window B'; appName = 'Notepad' } }
      PreparePhase = { param($o) Invoke-RestMethod -Method Post -Uri "$ctl/prepare" -ContentType 'application/json' -Body ($o | ConvertTo-Json) }
      GetSnapshot = { param([string]$id) Invoke-RestMethod -Uri "$ctl/snapshot?requestId=$id" }
      SleepMs = { param([int]$ms) Start-Sleep -Milliseconds $ms }
    }
    $out = Invoke-TargetBindingRunnerPipeline -FixtureAdapter $fixture -BridgeAdapter $liveBridgeAdapter
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText('${outFile.replace(/'/g, "''")}', ($out.report | ConvertTo-Json -Depth 10), $utf8)
    exit $(if (-not $out.aborted -and $out.report.overall -eq 'PASS') { 0 } else { 1 })
  `;
  const run = await new Promise((resolve) => {
    const child = realSpawn(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", psScript], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
    child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
    child.on("close", (code) => resolve({ status: code, stdout, stderr }));
  });

  const evalReport = fs.existsSync(outFile) ? JSON.parse(fs.readFileSync(outFile, "utf8")) : null;
  assert.equal(
    run.status,
    0,
    `Expected all 6 live-test phases to PASS with realistic 32-hex windowIds, got: ${JSON.stringify(evalReport)} stderr=${run.stderr}`
  );
  assert.equal(evalReport.overall, "PASS");
  assert.equal(h.state.staleRejections, 0);
});

test("10b. Live-test evaluator fails on stale held-input timestamp, missing stop affected-operation fields, and bare heldCount without detail", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-eval-10b-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const baselinePath = path.join(dir, "generated-baseline.json");
  const genLogDir = path.join(dir, "gen-logs");
  fs.mkdirSync(genLogDir, { recursive: true });
  const genRes = realSpawnSync(
    PWSH,
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `$ErrorActionPreference='Stop'; . '${RUNNER_PS1.replace(/'/g, "''")}' -DotSourceOnly -LogDir '${genLogDir.replace(/'/g, "''")}'; $ev = @{ phases = (New-PositivePhases) }; $utf8 = New-Object System.Text.UTF8Encoding($false); [System.IO.File]::WriteAllText('${baselinePath.replace(/'/g, "''")}', ($ev | ConvertTo-Json -Depth 12), $utf8)`,
    ],
    { encoding: "utf8", timeout: 20000 }
  );
  assert.equal(genRes.status, 0, `Failed generating baseline evidence: ${genRes.stderr}`);
  const rawBaseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const baselineEvidence = rawBaseline.evidence || rawBaseline;
  // Ensure baseline carries full valid correlation + settledObservation + fresh heldInput so only the targeted mutation is under test
  const baseCancel = baselineEvidence.phases.find((p) => p.id === "cancel_long_typing");
  const startMs = Number(baseCancel.startMs || 1700000005000);
  baseCancel.operationId = baseCancel.operationId || "op-cancel-eval";
  baseCancel.afterObserveTsMs = startMs + 40;
  baseCancel.afterObservationId = "obs-after-1";
  baseCancel.postCancelEventsA = Array.isArray(baseCancel.postCancelEventsA) ? baseCancel.postCancelEventsA : [];
  baseCancel.postCancelEventsB = [];
  baseCancel.settledObservation = {
    requestId: "obs-settled-2",
    observedAtMs: startMs + 260,
    eventsCollected: true,
    textA: baseCancel.postCancelTextA,
    textB: "",
    clicksB: 0,
    scrollY_B: 0,
  };
  baseCancel.response.operationId = baseCancel.operationId;
  baseCancel.response.cancelEpoch = 2;
  baseCancel.stopResponse.operationId = baseCancel.operationId;
  baseCancel.stopResponse.requestedOperationId = baseCancel.operationId;
  baseCancel.stopResponse.requestedOperationAffected = true;
  baseCancel.stopResponse.requestedOperationInterrupted = true;
  baseCancel.stopResponse.affectedOperationIds = [baseCancel.operationId];
  baseCancel.stopResponse.interruptedOperationIds = [baseCancel.operationId];
  baseCancel.stopResponse.cancelledQueuedOperationIds = [];
  baseCancel.stopResponse.cancelEpoch = 2;
  baseCancel.after.heldCount = 0;
  baseCancel.after.heldInputs = [];
  baseCancel.after.heldInput = {
    ok: true,
    available: true,
    heldCount: 0,
    heldInputs: [],
    cleanupOk: true,
    unresolvedCount: 0,
    failedReleases: [],
    observedAtMs: startMs + 50,
    source: "win32",
  };
  // Sanity-check that our unmutated control evidence PASSES first!
  const controlRes = evaluateEvidenceJson(dir, baselineEvidence, "control");
  assert.equal(controlRes.exitCode, 0, `Control evidence should pass: ${JSON.stringify(controlRes.report)}`);

  // 10b-1: Held-input reading older than the cancel phase MUST FAIL
  const staleHeldEv = JSON.parse(JSON.stringify(baselineEvidence));
  const cancelPhase1 = staleHeldEv.phases.find((p) => p.id === "cancel_long_typing");
  cancelPhase1.after.heldInput.observedAtMs = startMs - 60000;
  cancelPhase1.after.heldInput.observedAt = new Date(cancelPhase1.after.heldInput.observedAtMs).toISOString();
  const staleHeldRes = evaluateEvidenceJson(dir, staleHeldEv, "stale-held");
  assert.notEqual(staleHeldRes.exitCode, 0, "Stale held-input reading older than cancel phase must fail");
  assert.equal(staleHeldRes.report.overall, "FAIL");

  // 10b-2: stopResponse with no affected-operation fields MUST FAIL
  const noAffectedEv = JSON.parse(JSON.stringify(baselineEvidence));
  const cancelPhase2 = noAffectedEv.phases.find((p) => p.id === "cancel_long_typing");
  delete cancelPhase2.stopResponse.requestedOperationAffected;
  delete cancelPhase2.stopResponse.affectedOperationIds;
  delete cancelPhase2.stopResponse.interruptedOperationIds;
  delete cancelPhase2.stopResponse.cancelledQueuedOperationIds;
  const noAffectedRes = evaluateEvidenceJson(dir, noAffectedEv, "no-affected");
  assert.notEqual(noAffectedRes.exitCode, 0, "stopResponse without affected-operation fields must fail");
  assert.equal(noAffectedRes.report.overall, "FAIL");

  // 10b-3: Held count with no detail (missing heldInput object) MUST FAIL
  const bareCountEv = JSON.parse(JSON.stringify(baselineEvidence));
  const cancelPhase3 = bareCountEv.phases.find((p) => p.id === "cancel_long_typing");
  delete cancelPhase3.after.heldInput;
  delete cancelPhase3.after.heldInputs;
  cancelPhase3.after.heldCount = 0;
  const bareCountRes = evaluateEvidenceJson(dir, bareCountEv, "bare-count");
  assert.notEqual(bareCountRes.exitCode, 0, "Bare heldCount without heldInput detail must fail");
  assert.equal(bareCountRes.report.overall, "FAIL");
});
