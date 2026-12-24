"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const { createRequire } = require("node:module");
const { captureDestinationBinding } = require("../src/destination-binding");

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-scroll-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function desktopHarness(t, mutate) {
  const filename = require.resolve("../src/main.js");
  const load = createRequire(filename);
  const display = { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 } };
  const app = { commandLine: { appendSwitch() {} }, on() {}, whenReady: () => new Promise(() => {}) };
  const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
  const effects = [];
  const state = {
    appName: "Notepad",
    hwnd: 11,
    pid: 50,
    windowTitle: "Untitled",
    focus: { id: "edit1", elementId: "edit1", isEditable: true },
    pointerX: 12,
    recipientHwnd: 11,
    recipientAvailable: true,
    reads: 0,
    text: "",
    effects,
  };
  if (typeof mutate === "function") mutate(state);
  const sandbox = {
    state, dir: tempDir(t), setTimeout, clearTimeout, Buffer, console,
    process: Object.assign(new EventEmitter(), { argv: ["--smoke"], pid: 100 }),
    require(name) {
      if (name === "electron") return { app, screen };
      return load(name);
    },
  };
  vm.runInNewContext(fs.readFileSync(filename, "utf8") + `
    store = new SettingsStore(dir);
    store.update({ driveConsent: true });
    workflows = new WorkflowStore(dir);
    metrics = new MetricsTracker();
    win32 = {
      getForegroundTitle: () => state.windowTitle,
      getForegroundHwnd: () => state.hwnd,
      getCursorPos: () => ({ x: state.pointerX || 12, y: 12 }),
      windowFromPoint: (x) => state.recipientAvailable ? (x > 200 ? 99 : (state.recipientHwnd || state.hwnd)) : 0,
      getRootHwnd: (hwnd) => hwnd,
      clickAt: (x, y, button, count) => state.effects.push({ kind: "mouse", button, count, hwnd: state.recipientHwnd || state.hwnd }),
      scroll: (dx, dy) => state.effects.push({ kind: "scroll", dx, dy, hwnd: (state.pointerX || 12) > 200 ? 99 : (state.recipientHwnd || state.hwnd) }),
    };
    uia = {
      snapshot: async () => ({ ok: true, ...state, elements: [] }),
      focused: async () => {
        state.reads = (state.reads || 0) + 1;
        if (typeof state.onFocusedRead === "function") state.onFocusedRead(state);
        return { ok: true, ...state };
      },
      capture: () => {},
      ocr: () => {},
      focusApp: async () => ({ ok: true, hwnd: state.hwnd }),
    };
    executor = {
      aborted: false,
      executeOne: async (cmd) => {
        state.effects.push({ kind: "chord", line: cmd.line, hwnd: state.hwnd });
        return { ok: true };
      },
    };
    lastUiaSnapshot = { ...state };
    getUiaSnapshotFast = async () => ({ snapshot: { ...state } });
    refreshUiaSnapshot = async () => state;
    Object.assign(state, {
      do: handleBridgeDo,
      settings: () => store.getAll(),
    });
  `, sandbox, { filename });
  return state;
}

async function runScroll(t, mutate) {
  const desktop = desktopHarness(t, mutate);
  const expectedDestination = captureDestinationBinding(desktop);
  const result = await desktop.do({ command: "scroll down", mode: "drive", allowDuplicate: true, expectedDestination });
  return { result, effects: desktop.effects.filter((effect) => effect.kind === "scroll") };
}

test("stable scrolling produces exactly one wheel effect on HWND 11", async (t) => {
  const { result, effects } = await runScroll(t);
  assert.equal(result.ok, true);
  assert.equal(effects.length, 1);
  assert.equal(effects[0].hwnd, 11);
});

test("cursor movement during the last authorization await produces zero wheel effects", async (t) => {
  const { result, effects } = await runScroll(t, (state) => {
    state.onFocusedRead = (current) => {
      if (current.reads === 4) current.pointerX = 212;
    };
  });
  assert.equal(result.ok, false);
  assert.equal(effects.length, 0);
  assert.equal(effects.some((effect) => effect.hwnd === 99), false);
});

test("recipient replacement under a stationary cursor produces zero wheel effects", async (t) => {
  const { result, effects } = await runScroll(t, (state) => {
    state.onFocusedRead = (current) => {
      if (current.reads === 4) current.recipientHwnd = 99;
    };
  });
  assert.equal(result.ok, false);
  assert.equal(effects.length, 0);
});

test("unavailable recipient evidence produces zero wheel effects", async (t) => {
  const { result, effects } = await runScroll(t, (state) => {
    state.onFocusedRead = (current) => {
      if (current.reads === 2) current.recipientAvailable = false;
    };
  });
  assert.equal(result.ok, false);
  assert.equal(effects.length, 0);
});