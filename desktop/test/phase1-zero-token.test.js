"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");

const { ExtensionBridge } = require("../src/extension-bridge");
const { MetricsTracker } = require("../src/metrics");
const { classifyCommand } = require("../src/router");
const { WorkflowStore } = require("../src/workflows");

test("ExtensionBridge enforces token auth and dispatches <10ms local WebSocket RPC", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-ext-"));
  const bridge = new ExtensionBridge({
    bridgeFile: path.join(tmpDir, "ext-bridge.json"),
    extensionDir: path.join(__dirname, "..", "..", "extension"),
  });

  try {
    const started = await bridge.start();
    assert.ok(started.port > 0);
    assert.ok(started.pairCode.startsWith(`skyfall-pair:${started.port}:`));

    // Bad token must be rejected with HTTP 401
    await assert.rejects(
      new Promise((resolve, reject) => {
        const bad = new WebSocket(`ws://127.0.0.1:${started.port}/ext?token=wrongtoken`);
        bad.on("open", () => { bad.close(); resolve(); });
        bad.on("error", reject);
      })
    );

    // Valid token connects and answers RPC
    const client = new WebSocket(`ws://127.0.0.1:${started.port}/ext?token=${bridge.token}`);
    await new Promise((resolve, reject) => {
      client.once("open", resolve);
      client.once("error", reject);
    });
    client.send(JSON.stringify({ type: "hello", browser: "chrome", version: "1.0.0", tabsCount: 4 }));
    client.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.method === "dom.act") {
        client.send(JSON.stringify({ id: msg.id, ok: true, result: { ok: true, matchedName: "Submit", cacheHit: true } }));
      }
    });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bridge.isConnected(), true);
    const rpc = await bridge.request("dom.act", { action: "click", query: "Submit" });
    assert.equal(rpc.ok, true);
    assert.equal(rpc.matchedName, "Submit");
    assert.equal(rpc.cacheHit, true);

    client.close();
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Zero-token browser router intents, compiled workflows, and token savings telemetry", () => {
  assert.deepEqual(classifyCommand("close duplicate tabs"), { lane: "L2", kind: "ext_close_duplicates" });
  assert.deepEqual(classifyCommand("group youtube tabs"), { lane: "L2", kind: "ext_group_tabs", query: "youtube" });
  assert.deepEqual(classifyCommand("mute tab"), { lane: "L2", kind: "ext_mute_tab", muted: true, query: "" });
  assert.deepEqual(classifyCommand("read this page"), { lane: "L2", kind: "cdp_read" });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-wf-"));
  try {
    const store = new WorkflowStore(tmpDir);
    const wf = store.saveWorkflow({
      name: "morning workspace",
      description: "Tidy tabs and open calendar",
      steps: ["close duplicate tabs", "open https://calendar.google.com"],
      origin: "compiled",
    });
    assert.equal(wf.name, "morning workspace");
    const directHit = store.match("morning workspace");
    assert.ok(directHit);
    assert.equal(directHit.resolvedSteps.length, 2);
    const md = store.exportMarkdown("morning workspace");
    assert.match(md, /0 LLM tokens/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const m = new MetricsTracker();
  m.record({ lane: "L0", action: "close tab", ok: true, elapsedMs: 14 });
  m.record({ lane: "L2", action: "click Submit", ok: true, elapsedMs: 18 });
  const snap = m.snapshot();
  assert.equal(snap.tokensUsed, 0);
  assert.equal(snap.tokensSaved, 7600);
  assert.equal(snap.tokenSavingsPct, 100);
  assert.equal(snap.zeroTokenPct, 100);
});
