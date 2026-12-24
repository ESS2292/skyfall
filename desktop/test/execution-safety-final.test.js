"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const { captureDestinationBinding } = require("../src/destination-binding");
const { LocalResultVerifier } = require("../src/safety-engine");

const harnessFile = path.resolve(__dirname, "production-dispatch-integrity.test.js");
const req = createRequire(harnessFile);
const source = fs.readFileSync(harnessFile, "utf8").split('test("handleBridgeDo')[0]
  .replace("getUiaSnapshotFast = async () => ({ snapshot: { ...state } });", "getUiaSnapshotFast = async () => state.unavailable ? null : ({snapshot:{...state}});")
  .replace(/ensureTextComposer = [\s\S]*?lastUiaSnapshot =/, 'win32.typeText=async text=>{state.effects.push({kind:"type",hwnd:state.hwnd,field:(state.focus&& (state.focus.elementId||state.focus.id)),text});return {ok:true,typedChars:text.length}};lastUiaSnapshot =')
  .replace("focused: async () => ({ ok: true, ...state }),", 'focused: async () => {state.reads=(state.reads||0)+1; if(state.reads===state.changeAt)state.focus={id:"edit2",elementId:"edit2",isEditable:true};return {ok:true,...state}},')
  .replace('focus: { elementId: "edit1", editable: true }', 'focus: { id:"edit1",elementId: "edit1", isEditable: true }')
  .replace("do: handleBridgeDo,", "do: handleBridgeDo, connect: () => {extensionBridge={isConnected:()=>true,request:async()=>({ok:true,tabs:[{...state.activeTab,selected:true}]})}},");
const harness = new Function("require", source + ";return desktopHarness")(req);

test("stable typing writes once to the authorized field", async (t) => {
  const desktop = harness(t);
  const binding = captureDestinationBinding(desktop);
  const res = await desktop.do({ command: "type hello", mode: "drive", allowDuplicate: true, expectedDestination: binding });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(desktop.effects.filter((e) => e.kind === "type").length, 1);
  assert.equal(desktop.effects[0].field, "edit1");
});

test("field change before composer write produces zero writes", async (t) => {
  const desktop = harness(t);
  desktop.changeAt = 2;
  const binding = captureDestinationBinding(desktop);
  const res = await desktop.do({ command: "type hello", mode: "drive", allowDuplicate: true, expectedDestination: binding });
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(desktop.effects.filter((e) => e.kind === "type").length, 0);
});

test("stale snapshot cannot authorize enter, click, or scroll against a changed window", async (t) => {
  for (const command of ["press enter", "left click", "scroll down"]) {
    const desktop = harness(t);
    const binding = captureDestinationBinding(desktop);
    desktop.hwnd = 99;
    desktop.appName = "Other";
    desktop.pid = 90;
    desktop.unavailable = true;
    const res = await desktop.do({ command, mode: "drive", allowDuplicate: true, expectedDestination: binding });
    assert.equal(res.ok, false, command + " " + JSON.stringify(res));
    assert.equal(desktop.effects.length, 0, command);
  }
});

test("scroll is blocked after destination drift even with a fresh observation", async (t) => {
  const desktop = harness(t);
  const binding = captureDestinationBinding(desktop);
  desktop.hwnd = 99;
  desktop.appName = "Other";
  desktop.pid = 90;
  const res = await desktop.do({ command: "scroll down", mode: "drive", allowDuplicate: true, expectedDestination: binding });
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(desktop.effects.length, 0);
});

test("nested browser tab identity authorizes stable typing", async (t) => {
  const desktop = harness(t);
  desktop.appName = "Chrome";
  desktop.activeTab = { id: 5, url: "https://example.org/a" };
  desktop.connect();
  const binding = captureDestinationBinding(desktop);
  const res = await desktop.do({ command: "type hello", mode: "drive", allowDuplicate: true, expectedDestination: binding });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(desktop.effects.filter((e) => e.kind === "type").length, 1);
});

test("duplicate playlist selectors and changed playlist index are rejected", () => {
  const verifier = new LocalResultVerifier();
  const check = (target, url) => verifier.verify({ route: { kind: "open", target }, res: { ok: true }, domAfter: { url } }).verified;
  assert.equal(check("https://youtu.be/abc123?list=AAA", "https://www.youtube.com/watch?v=abc123&list=AAA&list=BBB"), false);
  assert.equal(check("https://youtu.be/abc123?list=AAA&index=2", "https://www.youtube.com/watch?v=abc123&list=AAA&index=5"), false);
  assert.equal(check("https://youtu.be/abc123?list=AAA", "https://www.youtube.com/watch?v=abc123&list=AAA"), true);
});

test("utf16le writes measure actual encoded bytes and provider counters have a positive control", async () => {
  const src = fs.readFileSync(path.resolve(__dirname, "..", "..", "scripts", "run-ascension-benchmarks.js"), "utf8");
  const code = src.slice(src.indexOf("let providerBoundaryModelCalls ="), src.indexOf("// 1. Local Deterministic Routing")).trim().replace(/try\s*\{$/, "");
  const ctx = {
    http: { request() { return { write() {}, end() {} }; } },
    https: { request() { return { write() {}, end() {} }; } },
    URL, Buffer, Uint8Array, fetch: async () => ({ ok: true }),
  };
  vm.runInNewContext(code, ctx);
  const request = ctx.https.request("https://example.invalid/upload");
  request.write("hello", "utf16le");
  const sample = vm.runInNewContext("({providerBoundaryModelCalls,outboundCloudNetworkBytes,outboundCloudBytesAvailable})", ctx);
  assert.equal(sample.outboundCloudNetworkBytes, 10);
  assert.equal(sample.outboundCloudBytesAvailable, true);
  assert.equal(sample.providerBoundaryModelCalls, 0);
  vm.runInNewContext("recordProviderInvocation('model'); recordProviderInvocation('decision');", ctx);
  const after = vm.runInNewContext("({providerBoundaryModelCalls,providerBoundaryDecisionCalls})", ctx);
  assert.equal(after.providerBoundaryModelCalls, 1);
  assert.equal(after.providerBoundaryDecisionCalls, 1);
});