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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-dispatch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function desktopHarness(t) {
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
    focus: { elementId: "edit1", editable: true },
    text: "",
    effects,
  };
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
      getCursorPos: () => ({ x: 12, y: 12 }),
      windowFromPoint: () => state.hwnd,
      getRootHwnd: (hwnd) => hwnd,
      clickAt: (x, y, button, count) => state.effects.push({ kind: "mouse", button, count, hwnd: state.hwnd }),
      scroll: (dx, dy) => state.effects.push({ kind: "scroll", dx, dy, hwnd: state.hwnd }),
    };
    uia = {
      snapshot: async () => ({ ok: true, ...state, elements: [] }),
      focused: async () => ({ ok: true, ...state }),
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
    ensureTextComposer = () => ({
      compose: async ({ text }) => {
        state.text += String(text || "");
        state.effects.push({ kind: "type", text, hwnd: state.hwnd });
        return { ok: true, insertedChars: String(text || "").length };
      },
    });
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

test("handleBridgeDo executes standalone typing, chord, and mouse through the production dispatcher", async (t) => {
  const desktop = desktopHarness(t);
  desktop.settings();
  const typed = await desktop.do({ command: "type hello", mode: "drive", allowDuplicate: true });
  assert.equal(typed.ok, true, JSON.stringify(typed));
  const chord = await desktop.do({ command: "press enter", mode: "drive", allowDuplicate: true });
  assert.equal(chord.ok, true, JSON.stringify(chord));
  const click = await desktop.do({ command: "left click", mode: "drive", allowDuplicate: true });
  const right = await desktop.do({ command: "right click", mode: "drive", allowDuplicate: true });
  const dbl = await desktop.do({ command: "double click", mode: "drive", allowDuplicate: true });
  const scrolled = await desktop.do({ command: "scroll down", mode: "drive", allowDuplicate: true });
  assert.equal(click.ok, true, JSON.stringify(click));
  assert.equal(right.ok, true, JSON.stringify(right));
  assert.equal(dbl.ok, true, JSON.stringify(dbl));
  assert.equal(scrolled.ok, true, JSON.stringify(scrolled));
  assert.equal(desktop.effects.filter((e) => e.kind === "type").length, 1);
  assert.equal(desktop.effects.filter((e) => e.kind === "chord").length, 1);
  assert.equal(desktop.effects.filter((e) => e.kind === "mouse").length, 3);
  assert.equal(desktop.effects.filter((e) => e.kind === "scroll").length, 1);
  assert.equal(desktop.text, "hello");
});

test("handleBridgeDo rejects a drifted destination before typing", async (t) => {
  const desktop = desktopHarness(t);
  const binding = captureDestinationBinding({
    appName: "Notepad",
    hwnd: 11,
    pid: 50,
    windowTitle: "Untitled",
    focus: { elementId: "edit1" },
  });
  desktop.appName = "Chrome";
  desktop.hwnd = 99;
  desktop.pid = 7;
  const res = await desktop.do({
    command: "type hello",
    mode: "drive",
    allowDuplicate: true,
    expectedDestination: binding,
  });
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(desktop.effects.filter((e) => e.kind === "type").length, 0);
});

test("dispatchUserCommandCore declares and receives expectedDestination", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "..", "src", "main.js"), "utf8");
  assert.match(src, /async function dispatchUserCommandCore\([^)]*expectedDestination/);
  assert.match(src, /dispatchUserCommand\(command, \{ onBrainStart, expectedDestination \}\)/);
});