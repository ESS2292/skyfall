"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { DesktopBridge } = require("../src/desktop-bridge");
const { MetricsTracker } = require("../src/metrics");
const {
  AuditLedger,
  VisionBudgetGuard,
  computeStateId,
  redactAuditText,
  verifyActionOutcome,
  verifyStateId,
} = require("../src/phase7-guard");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(port, method, route, { token = "", body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : "";
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: route,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          } catch {}
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test("Phase 7 #1: computeStateId & verifyStateId detect UI shifts in <1ms", () => {
  const snapA = { appName: "chrome", windowTitle: "Settings - Chrome", hwnd: 1001 };
  const snapB = { appName: "chrome", windowTitle: "Confirm Delete Dialog", hwnd: 1002 };

  const idA = computeStateId(snapA);
  assert.equal(idA.length, 12);
  assert.equal(computeStateId(snapA), idA);

  const ok = verifyStateId(idA, snapA);
  assert.equal(ok.ok, true);
  assert.equal(ok.stale, false);

  const stale = verifyStateId(idA, snapB);
  assert.equal(stale.ok, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.reason, "ui_state_changed");
});

test("Phase 7 #2: verifyActionOutcome verifies window switches, tab selection, and DOM fills at 0 tokens", () => {
  const winOk = verifyActionOutcome(
    "switch_window",
    { appName: "notepad", windowTitle: "Notes" },
    { appName: "chrome", windowTitle: "GitHub - Chrome" },
    { query: "chrome" }
  );
  assert.equal(winOk.verified, true);
  assert.equal(winOk.matched, true);

  const tabOk = verifyActionOutcome("select_tab", {}, { index: 3, title: "Docs" }, { index: 3 });
  assert.equal(tabOk.verified, true);

  const fillOk = verifyActionOutcome("dom_fill", {}, { observedValue: "hello@skyfall.dev" }, { expectedValue: "hello@skyfall.dev" });
  assert.equal(fillOk.verified, true);

  const fillMiss = verifyActionOutcome("dom_fill", {}, { observedValue: "" }, { expectedValue: "hello@skyfall.dev" });
  assert.equal(fillMiss.verified, false);
});

test("Phase 7 #1 & #2: extension/content.js enforces expectedStateId and retries dropped fills once", () => {
  const contentSrc = fs.readFileSync(path.resolve(__dirname, "..", "..", "extension", "content.js"), "utf8");
  let writeAttempts = 0;
  let storedValue = "";

  const inputEl = {
    nodeType: 1,
    tagName: "INPUT",
    type: "text",
    isConnected: true,
    disabled: false,
    isContentEditable: false,
    textContent: "",
    innerText: "",
    children: [],
    get value() {
      return storedValue;
    },
    set value(v) {
      writeAttempts++;
      // Simulate controlled React input dropping the very first synthetic write, then sticking on retry
      if (writeAttempts >= 2) storedValue = String(v);
    },
    getAttribute: (name) => (name === "aria-label" ? "Email address" : null),
    hasAttribute: () => false,
    getBoundingClientRect: () => ({ left: 40, top: 60, width: 220, height: 32, right: 260, bottom: 92 }),
    closest: () => null,
    scrollIntoView: () => {},
    focus: () => {},
    click: () => {},
    dispatchEvent: () => true,
  };

  const sandbox = {
    globalThis: {},
    location: { origin: "https://example.com", pathname: "/form", href: "https://example.com/form" },
    document: {
      title: "Test Form",
      activeElement: null,
      body: { innerText: "Test Form", appendChild: () => {} },
      documentElement: { appendChild: () => {} },
      querySelector: () => null,
      querySelectorAll: () => [inputEl],
      getElementById: () => null,
      createElement: () => ({ style: {}, remove: () => {} }),
    },
    requestAnimationFrame: () => {},
    CSS: { escape: (x) => x },
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      scrollBy: () => {},
      getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    },
    MutationObserver: class {
      observe() {}
    },
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    InputEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
    KeyboardEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
    setTimeout: () => 0,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(contentSrc, sandbox);

  const helper = sandbox.__SKYFALL_DOM_HELPER__;
  assert.equal(helper.version, "2.4.0");
  assert.equal(helper.version, require("../../extension/manifest.json").version);

  const snap = helper.inspect(20);
  assert.equal(snap.ok, true);
  assert.ok(snap.stateId && snap.stateId.length === 8);

  // Stale stateId is rejected cleanly without mutating the page
  const staleRes = helper.act({ action: "fill", query: "Email address", text: "a@b.com", expectedStateId: "deadbeef" });
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.staleState, true);
  assert.equal(writeAttempts, 0);

  // Valid stateId fills, detects first drop, retries once, and verifies!
  const okRes = helper.act({ action: "fill", query: "Email address", text: "a@b.com", expectedStateId: snap.stateId });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.retried, true);
  assert.equal(okRes.verified, true);
  assert.equal(storedValue, "a@b.com");
});

test("Phase 7 #3: AuditLedger redacts secrets, persists across restarts, and hydrates MetricsTracker", () => {
  const tmp = makeTempDir("skyfall-audit-");
  const auditFile = path.join(tmp, "audit.jsonl");
  try {
    assert.ok(!redactAuditText("skyfall-pair:56213:abcdef0123456789abcdef").includes("abcdef"));
    assert.ok(!redactAuditText("type supersecretpassword").includes("supersecretpassword"));
    assert.ok(!redactAuditText("token=sk-proj-1234567890abcdef123456").includes("sk-proj-"));

    const ledger1 = new AuditLedger({ filePath: auditFile, maxEntries: 100 });
    const metrics1 = new MetricsTracker(60, { auditLedger: ledger1 });
    metrics1.record({
      lane: "L1.5",
      action: 'ocr "Deploy"',
      ok: true,
      elapsedMs: 31,
      detail: "token=sk-proj-1234567890abcdef123456",
    });
    metrics1.record({
      lane: "L0",
      action: "type mySecretPassword123",
      ok: true,
      elapsedMs: 9,
      detail: "ok",
    });

    // Simulate Skyfall Desktop restart -> new AuditLedger + MetricsTracker hydrate automatically
    const ledger2 = new AuditLedger({ filePath: auditFile, maxEntries: 100 });
    const metrics2 = new MetricsTracker(60, { auditLedger: ledger2 });
    const hydrated = metrics2.snapshot(10);
    assert.equal(hydrated.timeline.length, 2);
    assert.equal(hydrated.timeline[0].action, "type [redacted]");
    assert.equal(hydrated.timeline[1].lane, "L1.5");
    assert.ok(!JSON.stringify(hydrated.timeline).includes("sk-proj-"));
    assert.ok(!JSON.stringify(hydrated.timeline).includes("mySecretPassword123"));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Phase 7 #3: VisionBudgetGuard trips cleanly on runaway L4 steps, frames, or tokens", () => {
  const guard = new VisionBudgetGuard({ maxSteps: 3, maxFrames: 2, maxTokens: 5000 });
  guard.beginTask("eco");
  assert.equal(guard.consumeFrame().allowed, true);
  assert.equal(guard.consumeFrame().allowed, true);
  const frameTrip = guard.consumeFrame();
  assert.equal(frameTrip.allowed, false);
  assert.match(frameTrip.reason, /frame budget/i);

  guard.beginTask("eco");
  assert.equal(guard.consumeStep(2, 2200).allowed, true);
  const stepTrip = guard.consumeStep(2, 2200);
  assert.equal(stepTrip.allowed, false);
  assert.match(stepTrip.reason, /step budget/i);

  guard.beginTask("eco");
  assert.equal(guard.consumeStep(1, 3000).allowed, true);
  const tokTrip = guard.consumeStep(1, 3000);
  assert.equal(tokTrip.allowed, false);
  assert.match(tokTrip.reason, /token budget/i);
});

test("Phase 7 #4: DesktopBridge enforces optional Read-Only Scope while keeping inspection & stop working", async () => {
  const tmp = makeTempDir("skyfall-scope-");
  let readOnly = false;
  const bridge = new DesktopBridge({
    bridgeFile: path.join(tmp, "bridge.json"),
    onGetScope: async () => ({ ok: true, readOnly }),
    onSetScope: async (b) => {
      readOnly = typeof b.readOnly === "boolean" ? b.readOnly : !readOnly;
      return { ok: true, readOnly };
    },
    onDo: async (b) => ({ ok: true, ran: b.command }),
    onBrowser: async (b) => ({ ok: true, action: b.action }),
    onOcr: async () => ({ ok: true, lane: "L1.5", text: "Hello" }),
    onAudit: async () => ({ ok: true, entries: [{ lane: "L0", action: "ping" }] }),
  });
  try {
    const { port } = await bridge.start();
    const tok = bridge.token;

    // Default (readOnly=false): mutations succeed normally
    const liveDo = await httpJson(port, "POST", "/v1/do", { token: tok, body: { command: "open notepad" } });
    assert.equal(liveDo.status, 200);
    assert.equal(liveDo.body.ok, true);

    // Enable Read-Only Scope
    const setRo = await httpJson(port, "POST", "/v1/scope", { token: tok, body: { readOnly: true } });
    assert.equal(setRo.status, 200);
    assert.equal(setRo.body.readOnly, true);

    // Mutating /v1/do and browser click are cleanly blocked with HTTP 403
    const blockedDo = await httpJson(port, "POST", "/v1/do", { token: tok, body: { command: "click Submit" } });
    assert.equal(blockedDo.status, 403);
    assert.equal(blockedDo.body.error, "read_only_scope");

    const blockedClick = await httpJson(port, "POST", "/v1/browser", { token: tok, body: { action: "click", query: "Save" } });
    assert.equal(blockedClick.status, 403);
    assert.equal(blockedClick.body.error, "read_only_scope");

    // Read-only browser inspect, OCR, audit, and stop still succeed!
    const okRead = await httpJson(port, "POST", "/v1/browser", { token: tok, body: { action: "read" } });
    assert.equal(okRead.status, 200);
    assert.equal(okRead.body.ok, true);

    const okOcr = await httpJson(port, "POST", "/v1/ocr", { token: tok, body: {} });
    assert.equal(okOcr.status, 200);
    assert.equal(okOcr.body.lane, "L1.5");

    const okAudit = await httpJson(port, "GET", "/v1/audit?limit=10", { token: tok });
    assert.equal(okAudit.status, 200);
    assert.equal(okAudit.body.entries.length, 1);

    const okStop = await httpJson(port, "POST", "/v1/stop", { token: tok, body: {} });
    assert.equal(okStop.status, 200);
  } finally {
    await bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
