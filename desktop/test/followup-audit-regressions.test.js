"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { LocalResultVerifier } = require("../src/safety-engine");
const { doesUrlMatchExpectedTarget } = require("../src/verified-actions");
const {
  captureDestinationBinding,
  compareDestinationBinding,
  isDependentWrite,
} = require("../src/destination-binding");
const { classifyCommand } = require("../src/router");
const { applyShowNumbers, applyClearOverlay, applyZeroCloudMode } = require("../src/local-ui-commands");
const { SettingsStore } = require("../src/secrets");
const os = require("node:os");

const MAIN_SRC = fs.readFileSync(path.resolve(__dirname, "..", "src", "main.js"), "utf8");
function extract(a, b) {
  const i = MAIN_SRC.indexOf(a);
  const j = MAIN_SRC.indexOf(b, i + 1);
  if (i < 0 || j < 0) throw new Error("Unable to extract " + a);
  return MAIN_SRC.slice(i, j);
}

async function runPlanWithDrift({ flipAfterVerify = true, stayStable = false } = {}) {
  const runtime = require("../src/agent-runtime");
  const log = [];
  let reads = 0;
  let state = { appName: "Explorer", hwnd: 1, windowTitle: "Desktop", elements: [] };
  const ctx = {
    ...runtime,
    ...require("../src/router"),
    ...require("../src/task-queue"),
    sessionManager: new runtime.InteractiveSessionManager(),
    localPlanner: null,
    workflows: null,
    manualShieldPaused: false,
    store: { getAll: () => ({ zeroCloudMode: true }) },
    process: { pid: 1 },
    uia: { windows: async () => ({ windows: [] }), browserTabs: async () => ({ tabs: [] }) },
    getUiaSnapshotFast: async () => {
      if (!stayStable && flipAfterVerify && state.hwnd === 3 && ++reads > 1) {
        state = { appName: "Notepad", hwnd: 9, windowTitle: "Other", elements: [] };
      }
      return { snapshot: state };
    },
    handleBridgeDo: async ({ command }) => {
      log.push([command, state.appName, state.hwnd]);
      if (command === "focus app calculator") return { ok: false, error: "window_not_found" };
      if (command === "open calculator") {
        state = { appName: "CalculatorApp", hwnd: 3, windowTitle: "Calculator", elements: [] };
        return { ok: true };
      }
      return { ok: true };
    },
  };
  const result = await vm.runInNewContext(
    extract("async function handleBridgeSession(", "async function handleBridgePerception(") +
      ";handleBridgeSession({action:'execute_plan',goal:'focus app calculator, then type hello'})",
    ctx
  );
  return { log, result, state };
}

test("Phase 1: dependent typing is not dispatched after Calculator focus drifts to Notepad", async () => {
  const drifted = await runPlanWithDrift();
  assert.equal(drifted.log.some((row) => Array.isArray(row) && row[0] === "type hello"), false, JSON.stringify(drifted.log));
  assert.equal(drifted.result.ok, false);

  const stable = await runPlanWithDrift({ stayStable: true });
  assert.equal(stable.log.some((row) => Array.isArray(row) && row[0] === "type hello"), true, JSON.stringify(stable.log));
});

test("Phase 1: destination binding rejects hwnd, tab, document, password, missing evidence, shield, cancel, and takeover", () => {
  const bound = captureDestinationBinding(
    { appName: "notepad", hwnd: 11, pid: 50, tabId: 2, documentId: "doc-a", focus: { elementId: "edit1" } },
    { sessionGeneration: 2, instructionRevision: 3 }
  );
  assert.equal(isDependentWrite(classifyCommand("type hello")), true);
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 12, pid: 50 }).ok, false);
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11, tabId: 9 }).ok, false);
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11, documentId: "doc-b" }).ok, false);
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11, focus: { isPassword: true } }).error, "password_field_blocked");
  assert.equal(compareDestinationBinding(bound, null).error, "missing_destination_evidence");
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11 }, { shielded: true }).error, "privacy_shielded");
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11 }, { cancelled: true }).error, "cancelled");
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11 }, { takeover: true }).error, "human_takeover");
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11, pid: 50, tabId: 2, documentId: "doc-a", focus: { elementId: "edit1" } }).ok, true);
  assert.equal(compareDestinationBinding(bound, { appName: "notepad", hwnd: 11, pid: 50, tabId: 2, documentId: "doc-a" }).error, "missing_destination_evidence");
});

test("Phase 2: canonical redirects preserve message, account, and video resource identity", () => {
  const verifier = new LocalResultVerifier();
  const failPairs = [
    ["https://mail.google.com/#inbox/abc", "https://mail.google.com/mail/u/0/#inbox/xyz"],
    ["https://mail.google.com/?authuser=alice", "https://mail.google.com/?authuser=bob"],
    ["https://youtu.be/abc123", "https://www.youtube.com/results?v=abc123"],
    ["https://docs.google.com/document/d/AAA", "https://docs.google.com/document/d/BBB"],
    ["https://github.com/ESS2292/skyfall", "https://github.com/ESS2292/other"],
    ["https://example.org/docs/1", "https://example.org/docs/2"],
    ["https://example.org:443/docs", "https://example.org:8443/docs"],
    ["https://example.org/docs", "http://example.org/docs"],
  ];
  for (const [target, url] of failPairs) {
    const out = verifier.verify({ route: { kind: "open", target }, res: { ok: true }, domAfter: { url } });
    assert.equal(out.verified, false, target + " -> " + url);
  }
  assert.equal(doesUrlMatchExpectedTarget("https://youtu.be/abc123", "https://www.youtube.com/watch?v=abc123").matched, true);
  assert.equal(doesUrlMatchExpectedTarget("https://gmail.com", "https://mail.google.com/mail/u/0/").matched, true);
  assert.equal(doesUrlMatchExpectedTarget("https://example.org/docs/1", "https://example.org/docs/1").matched, true);
  const missing = verifier.verify({
    route: { kind: "open", target: "https://example.org/docs/1" },
    res: { ok: true },
    after: { appName: "chrome", windowTitle: "Docs" },
  });
  assert.equal(missing.verified, false);
});

test("Phase 4: local UI handlers mutate adapter state and telemetry ignores ordinary HTTP", async () => {
  const overlay = { numbersVisible: false, drawingsCount: 2 };
  assert.equal(applyShowNumbers(overlay, [{ n: 1 }]).ok, true);
  assert.equal(overlay.numbersVisible, true);
  assert.equal(applyClearOverlay(overlay).ok, true);
  assert.equal(overlay.drawingsCount, 0);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-zc-"));
  const store = new SettingsStore(dir, null);
  store.update({ zeroCloudMode: false });
  assert.equal(applyZeroCloudMode(store, true).ok, true);
  assert.equal(store.getAll().zeroCloudMode, true);

  const bench = fs.readFileSync(path.resolve(__dirname, "..", "..", "scripts", "run-ascension-benchmarks.js"), "utf8");
  assert.match(bench, /applyShowNumbers\(overlayState/);
  assert.doesNotMatch(bench, /low === "show numbers"[\s\S]{0,80}overlayState\.numbersVisible = true/);
  assert.match(bench, /classifyProviderUrl/);
});