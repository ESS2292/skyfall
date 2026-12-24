"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { captureDestinationBinding } = require("../src/destination-binding");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-target-final-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function desktopHarness(t, scenario) {
  const filename = require.resolve("../src/main.js");
  const load = createRequire(filename);
  const display = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } };
  const app = { commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
  const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
  const state = {
    scenario,
    appName: scenario === "browserLate" ? "Chrome" : "Notepad",
    hwnd: 11,
    pid: 50,
    windowTitle: "Untitled",
    focus: { id: "edit1", elementId: "edit1", isEditable: true },
    activeTab: scenario === "browserLate" ? { id: 5, url: "https://example.org/a" } : null,
    checked: 0,
    reads: 0,
    effects: [],
  };
  const sandbox = {
    state,
    dir: tempDir(t),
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
  const executorPath = require.resolve("../src/executor");
  vm.runInNewContext(
    fs.readFileSync(filename, "utf8") +
      `
    store = new SettingsStore(dir);
    store.update({ driveConsent: true });
    workflows = new WorkflowStore(dir);
    metrics = new MetricsTracker();
    win32 = {
      getForegroundTitle: () => state.windowTitle,
      getForegroundHwnd: () => state.scenario === "lostForeground" ? 0 : state.hwnd,
      getCursorPos: () => ({ x: state.scenario === "cursorMoved" && state.checked ? 212 : 12, y: 12 }),
      windowFromPoint: (x) => { state.checked = x; return x > 200 ? 99 : state.hwnd; },
      getRootHwnd: (hwnd) => hwnd,
      clickAt: (x, y, button, count) => state.effects.push({ kind: "mouse", doc: state.activeTab?.url, checked: state.checked, x, hwnd: x > 200 ? 99 : state.hwnd, button, count }),
      scroll: (dx, dy) => state.effects.push({ kind: "scroll", doc: state.activeTab?.url, dx, dy, hwnd: state.hwnd }),
      pressChord: (chord) => state.effects.push({ chord, hwnd: state.hwnd, doc: state.activeTab?.url }),
      typeText: async (text) => {
        state.effects.push({ kind: "type", hwnd: state.hwnd, field: state.focus.id, doc: state.activeTab?.url, text });
        return { ok: true, typedChars: text.length };
      },
    };
    uia = {
      snapshot: async () => ({ ok: true, ...state, activeTab: undefined, elements: [] }),
      focused: async () => {
        state.reads = (state.reads || 0) + 1;
        if (state.reads === 2 && state.scenario === "browserLate") {
          state.activeTab.url = "https://example.org/b";
        }
        return { ok: true, ...state, activeTab: undefined };
      },
      find: async () => {
        if (state.scenario === "findChanged") {
          state.hwnd = 99;
          state.pid = 90;
          state.appName = "Other";
        }
        return { ok: true, matches: [{ n: 1, cx: 12, cy: 12, title: "Details", score: 100, x: 1, y: 1, w: 22, h: 22 }] };
      },
      act: async (arg) => {
        state.effects.push({ arg, hwnd: state.hwnd, doc: state.activeTab?.url });
        return { ok: true };
      },
      capture: () => {},
      ocr: () => {},
      focusApp: async () => ({ ok: true, hwnd: state.hwnd }),
    };
    if (state.activeTab) {
      extensionBridge = {
        isConnected: () => true,
        request: async () => ({ ok: true, tabs: [{ ...state.activeTab, selected: true }] }),
      };
    }
    executor = new (require(${JSON.stringify(executorPath)}).CommandExecutor)({ win32, uiaClient: uia });
    lastUiaSnapshot = { ...state };
    getUiaSnapshotFast = async () => ({ snapshot: { ...state } });
    refreshUiaSnapshot = async () => state;
    Object.assign(state, { do: handleBridgeDo });
  `,
    sandbox,
    { filename }
  );
  return state;
}

test("executor probe keeps stable click, named activation, and browser actions on the authorized target", async (t) => {
  const clickD = desktopHarness(t, "stable");
  const clickRes = await clickD.do({
    command: "left click",
    mode: "drive",
    allowDuplicate: true,
    expectedDestination: captureDestinationBinding(clickD),
  });
  assert.equal(clickRes.ok, true);
  assert.equal(clickD.effects.length, 1);
  assert.equal(clickD.effects[0].x, 12);
  assert.equal(clickD.effects[0].hwnd, 11);

  const namedD = desktopHarness(t, "stable");
  const namedRes = await namedD.do({
    command: "click Details",
    mode: "drive",
    allowDuplicate: true,
    expectedDestination: captureDestinationBinding(namedD),
  });
  assert.equal(namedRes.ok, true);
  assert.equal(namedD.effects.length, 1);
  assert.equal(namedD.effects[0].hwnd, 11);
  assert.equal(namedD.effects[0].arg.windowId, "11");
});

test("cursor movement after pointer authorization produces zero clicks on the replacement window", async (t) => {
  const d = desktopHarness(t, "cursorMoved");
  const res = await d.do({
    command: "left click",
    mode: "drive",
    allowDuplicate: true,
    expectedDestination: captureDestinationBinding(d),
  });
  assert.equal(res.ok, false);
  assert.deepEqual(d.effects, []);
});

test("same-tab navigation during the final UIA read produces zero effects on the replacement document", async (t) => {
  for (const command of ["type hello", "press enter", "left click", "scroll down", "click Details"]) {
    const d = desktopHarness(t, "browserLate");
    const res = await d.do({
      command,
      mode: "drive",
      allowDuplicate: true,
      expectedDestination: captureDestinationBinding(d),
    });
    assert.equal(res.ok, false, command);
    assert.deepEqual(d.effects, [], command);
  }
});

test("named UIA lookup that changes windows produces zero mutations against the replacement window", async (t) => {
  const d = desktopHarness(t, "findChanged");
  const res = await d.do({
    command: "click Details",
    mode: "drive",
    allowDuplicate: true,
    expectedDestination: captureDestinationBinding(d),
  });
  assert.equal(res.ok, false);
  assert.deepEqual(d.effects, []);
});