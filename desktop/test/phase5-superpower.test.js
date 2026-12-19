"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const { ClipboardEngine, WorkspaceManager, sanitizeSnapshotUrl } = require("../src/os-power");
const { SecretRelayEngine } = require("../src/secret-relay");
const { WorkflowStore, substituteVars, extractVariables, applyParameterization } = require("../src/workflows");
const { DesktopBridge } = require("../src/desktop-bridge");

// -----------------------------------------------------------------------------
// 1. Full-DOM Heavy-Dashboard Engine (extension/content.js)
// -----------------------------------------------------------------------------
test("Phase 5 #1: extension content.js prioritizes <main>/modal over 150-link sidebar & auto-scrolls offscreen targets", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../extension/content.js"), "utf8");

  let clicked = null;
  let scrolled = null;

  function makeEl({ tag = "button", text = "", role = "", region = "nav", rect = { left: 10, top: 10, width: 80, height: 30 }, attrs = {} }) {
    const el = {
      nodeType: 1,
      isConnected: true,
      hidden: false,
      disabled: false,
      tagName: tag.toUpperCase(),
      id: attrs.id || "",
      innerText: text,
      textContent: text,
      value: attrs.value || "",
      isContentEditable: false,
      getAttribute(k) {
        if (k === "role") return role || null;
        return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
      },
      getBoundingClientRect() {
        return { left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height, width: rect.width, height: rect.height };
      },
      closest(sel) {
        if (region === "dialog" && sel.includes("dialog")) return el;
        if (region === "main" && sel.includes("main")) return el;
        if (region === "nav" && sel.includes("nav")) return el;
        return null;
      },
      querySelector() { return null; },
      scrollIntoView(opts) { scrolled = { text, opts }; },
      focus() {},
      click() { clicked = text; },
      dispatchEvent() {},
    };
    return el;
  }

  // Build 150 sidebar links BEFORE <main>, plus an off-screen "Review token" button at y=1600, plus a password input
  const domNodes = [];
  for (let i = 0; i < 150; i++) {
    domNodes.push(makeEl({ tag: "a", text: `Sidebar Link ${i}`, region: "nav", attrs: { href: `#s${i}` } }));
  }
  domNodes.push(makeEl({ tag: "button", text: "Create Token", region: "main", rect: { left: 400, top: 220, width: 140, height: 36 } }));
  domNodes.push(makeEl({ tag: "button", text: "Review token", region: "main", rect: { left: 400, top: 1600, width: 140, height: 36 } }));
  domNodes.push(makeEl({ tag: "input", text: "", region: "main", attrs: { type: "password", placeholder: "Password" } }));

  const sandbox = {
    globalThis: {},
    window: {
      innerWidth: 1280,
      innerHeight: 900,
      getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }),
      scrollBy() {},
    },
    location: { href: "https://dash.cloudflare.com/api-tokens/create" },
    document: {
      title: "Cloudflare Dashboard",
      documentElement: { appendChild() {} },
      body: { innerText: "Create Token" },
      querySelectorAll: () => domNodes,
      querySelector: () => null,
      getElementById: () => null,
      createElement: () => ({ style: {}, remove() {} }),
    },
    requestAnimationFrame: () => {},
    setTimeout: () => {},
    CSS: { escape: (x) => x },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox);

  const helper = sandbox.__SKYFALL_DOM_HELPER__;
  assert.equal(helper.version, "2.0.0");

  // 1) inspect(10) MUST surface <main> buttons ahead of 150 sidebar nav links!
  const inspected = helper.inspect(10);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.elements[0].name, "Create Token");
  assert.ok(inspected.elements.some((e) => e.name === "Review token"), "Offscreen <main> button must be indexed ahead of nav spam");
  assert.ok(!inspected.elements.some((e) => e.name === "Password"), "Password inputs must NEVER be indexed");

  // 2) Clicking off-screen "Review token" past 150 sidebar links MUST succeed in <5ms and auto-scroll into view!
  const actRes = helper.act({ action: "click", query: "Review token" });
  assert.equal(actRes.ok, true);
  assert.equal(actRes.matchedName, "Review token");
  assert.equal(actRes.scrolledIntoView, true);
  assert.equal(clicked, "Review token");
  assert.equal(scrolled.text, "Review token");

  // 3) Password field fill MUST be blocked
  const pwdRes = helper.act({ action: "fill", query: "Password", text: "nope" });
  assert.equal(pwdRes.ok, false);
});

// -----------------------------------------------------------------------------
// 2. Background-Tab Targeting in extension/background.js
// -----------------------------------------------------------------------------
test("Phase 5 #3: extension background.js resolves background tabs by tabQuery/tabId without switching active tab", () => {
  const bgSrc = fs.readFileSync(path.join(__dirname, "../../extension/background.js"), "utf8");
  assert.match(bgSrc, /async function resolveTargetTab\(/);
  assert.match(bgSrc, /backgroundTab:\s*!tab\.active/);
  assert.match(bgSrc, /method === "tabs\.snapshot"/);
  assert.match(bgSrc, /method === "tabs\.restore"/);
});

// -----------------------------------------------------------------------------
// 3. Zero-Knowledge Secret Relay (Approval-Gated + ClipboardEngine Suspended + Guaranteed Wipe)
// -----------------------------------------------------------------------------
test("Phase 5 #4: SecretRelayEngine requires approval, suspends ClipboardEngine, never reads secret, and always wipes clipboard", async () => {
  let osClipboard = "initial-value";
  let readTextCalls = 0;
  let osWipeCount = 0;
  const fakeClipboard = {
    readText() {
      readTextCalls++;
      return osClipboard;
    },
    writeText(v) { osClipboard = v; },
    clear() { osClipboard = ""; },
  };
  const clipEngine = new ClipboardEngine({ clipboard: fakeClipboard });
  const events = [];

  // Denied approval MUST perform zero actions and never touch clipboard
  const deniedRelay = new SecretRelayEngine({
    clipboard: fakeClipboard,
    clipboardEngine: clipEngine,
    requestApproval: async () => false,
    sleep: async () => {},
    clearOsClipboard: async () => { osWipeCount++; return true; },
  });
  const deniedRes = await deniedRelay.relay({ targetFocusQuery: "textarea" });
  assert.equal(deniedRes.ok, false);
  assert.equal(deniedRes.error, "approval_denied");
  assert.equal(osClipboard, "initial-value");

  // Approved relay suspends ClipboardEngine during relay, never calls readText, and wipes clipboard on finish
  let suspendedDuringCopy = false;
  const approvedRelay = new SecretRelayEngine({
    clipboard: fakeClipboard,
    clipboardEngine: clipEngine,
    requestApproval: async (summary) => {
      assert.match(summary, /Zero-Knowledge Secret Relay/);
      return true;
    },
    selectTab: async (q) => { events.push(`tab:${q}`); return { ok: true }; },
    clickControl: async (q) => {
      events.push(`click:${q}`);
      if (q === "Copy") {
        osClipboard = "cf_super_secret_token_never_read_123456";
        // Simulate clipboard poll tick happening right while secret is on clipboard!
        assert.equal(clipEngine.captureCurrent(), null);
        suspendedDuringCopy = clipEngine._relaySuspended;
      }
      return { ok: true };
    },
    focusControl: async (q) => { events.push(`focus:${q}`); return { ok: true }; },
    sendPaste: async () => { events.push("paste"); return { ok: true }; },
    sleep: async () => {},
    clearOsClipboard: async () => { osWipeCount++; return true; },
  });

  const okRes = await approvedRelay.relay({
    sourceTabQuery: "Cloudflare",
    sourceClickQuery: "Copy",
    targetTabQuery: "GitHub",
    targetFocusQuery: "textarea",
    targetSubmitQuery: "Add secret",
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.relayed, true);
  assert.equal(okRes.clipboardCleared, true);
  assert.equal(suspendedDuringCopy, true);
  assert.equal(clipEngine._relaySuspended, false);
  assert.equal(osClipboard, "", "Clipboard MUST be wiped immediately after relay");
  assert.equal(osWipeCount, 1);
  assert.equal(readTextCalls, 0, "Zero-Knowledge Relay MUST NEVER read secret clipboard text");
  assert.equal(clipEngine.history.length, 0, "Secret MUST NEVER enter clipboard history");
  assert.ok(!JSON.stringify(okRes).includes("cf_super_secret"), "Response must NEVER contain secret");
  assert.deepEqual(events, ["tab:Cloudflare", "click:Copy", "tab:GitHub", "focus:textarea", "paste", "click:Add secret"]);
});

// -----------------------------------------------------------------------------
// 4. Standalone Local Playbook Compiler (Multi-Var + Auto-Parameterization + Secret Guard)
// -----------------------------------------------------------------------------
test("Phase 5 #5: WorkflowStore compiles parameterized local playbooks with multi-var substitution and secret redaction", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-pb-"));
  try {
    const store = new WorkflowStore(tmpDir);
    store.startRecording("deploy check");
    store.recordRecentAction("switch to Chrome", { lane: "L0", ok: true });
    store.recordRecentAction("open https://example.com/app/staging?q=widgets", { lane: "L0", ok: true });
    store.recordRecentAction("type api_key=sk-proj-secretshouldneverrecord", { lane: "L0", ok: true }); // blocked!
    store.recordRecentAction("click Deploy", { lane: "L2", ok: true });

    const saved = store.stopRecording({ parameterize: { staging: "env", widgets: "item" } });
    assert.ok(saved);
    assert.equal(saved.steps.length, 3);
    assert.deepEqual(saved.variables, ["env", "item"]);
    assert.equal(saved.steps[1], "open https://example.com/app/{{env}}?q={{item}}");
    assert.ok(!JSON.stringify(saved).includes("sk-proj-"));

    // Multi-variable key=value replay substitution
    const matched = store.match('run deploy check env=prod item="solar panel"');
    assert.ok(matched);
    assert.equal(matched.resolvedSteps[1], "open https://example.com/app/prod?q=solar%20panel");

    // Helper exports
    assert.deepEqual(extractVariables(["a {{x}} b {{y}} c {{x}}"]), ["x", "y"]);
    assert.equal(substituteVars("click {{btn}} on {{tab}}", 'btn="Save Now" tab=Settings'), "click Save Now on Settings");
    assert.deepEqual(applyParameterization(["open foo bar"], { foo: "first" }), ["open {{first}} bar"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// -----------------------------------------------------------------------------
// 5. 3-Monitor + Chrome Tab Workspace Snapshots (URL Token Sanitization + Tab Restore)
// -----------------------------------------------------------------------------
test("Phase 5 #6: WorkspaceManager snapshots & restores 3-monitor windows + Chrome tabs/groups while stripping URL secrets", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-ws-"));
  try {
    assert.equal(
      sanitizeSnapshotUrl("https://app.example.com/dash?view=grid&token=secret123&code=oauth99#frag"),
      "https://app.example.com/dash?view=grid"
    );
    assert.equal(sanitizeSnapshotUrl("chrome://extensions"), "");

    const ws = new WorkspaceManager(tmpDir);
    const saved = ws.saveCurrent({
      name: "command-deck",
      windows: [
        { appName: "chrome", title: "Dashboard", rect: { x: 0, y: 0, w: 1920, h: 1040 } },
        { appName: "antigravity", title: "Skyfall", rect: { x: 1920, y: 0, w: 1920, h: 1040 } },
      ],
      displays: [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, { bounds: { x: 1920, y: 0, width: 1920, height: 1080 } }],
      browserSnapshot: {
        tabs: [
          { url: "https://github.com/org/repo?token=LEAK", title: "Repo", pinned: true, active: false, groupKey: "Dev::blue" },
          { url: "https://docs.example.com/api", title: "Docs", pinned: false, active: true, groupKey: "Dev::blue" },
          { url: "chrome://settings", title: "Settings", pinned: false, active: false, groupKey: null },
        ],
        groups: [{ key: "Dev::blue", title: "Dev", color: "blue", collapsed: false }],
      },
    });

    assert.equal(saved.browserTabs.length, 2);
    assert.equal(saved.browserTabs[0].url, "https://github.com/org/repo");
    assert.equal(saved.browserGroups.length, 1);

    let restoredPayload = null;
    const fakeExtBridge = {
      isConnected: () => true,
      request: async (method, params) => {
        if (method === "tabs.restore") {
          restoredPayload = params;
          return { ok: true, openedCount: 1, reusedCount: 1, groupsRestored: 1 };
        }
        return { ok: false };
      },
    };
    const fakeUia = {
      windows: async () => ({
        windows: [{ hwnd: 101, appName: "chrome", title: "Dashboard", rect: { x: 10, y: 10, w: 800, h: 600 } }],
      }),
      moveWindow: async (m) => ({ ok: true, rect: m }),
    };

    const applied = await ws.apply("command-deck", { uia: fakeUia, displays: [], extensionBridge: fakeExtBridge });
    assert.equal(applied.ok, true);
    assert.equal(applied.placed, 1);
    assert.equal(applied.browserRestored.openedCount, 1);
    assert.equal(applied.browserRestored.groupsRestored, 1);
    assert.equal(restoredPayload.tabs.length, 2);
    assert.equal(restoredPayload.groups[0].title, "Dev");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// -----------------------------------------------------------------------------
// 6. DesktopBridge /v1/secret-relay POST-only + Bearer auth enforcement
// -----------------------------------------------------------------------------
test("Phase 5: DesktopBridge enforces POST-only and Bearer auth on /v1/secret-relay", async () => {
  const tmpFile = path.join(os.tmpdir(), `skyfall-bridge-p5-${Date.now()}.json`);
  let relayBody = null;
  const bridge = new DesktopBridge({
    bridgeFile: tmpFile,
    onSecretRelay: async (body) => {
      relayBody = body;
      return { ok: true, relayed: true, clipboardCleared: true };
    },
  });
  const { port } = await bridge.start();
  try {
    const rUnauth = await fetch(`http://127.0.0.1:${port}/v1/secret-relay`, { method: "POST", body: "{}" });
    assert.equal(rUnauth.status, 401);

    const rGet = await fetch(`http://127.0.0.1:${port}/v1/secret-relay`, {
      method: "GET",
      headers: { Authorization: `Bearer ${bridge.token}` },
    });
    assert.equal(rGet.status, 405);

    const rPost = await fetch(`http://127.0.0.1:${port}/v1/secret-relay`, {
      method: "POST",
      headers: { Authorization: `Bearer ${bridge.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ targetFocusQuery: "textarea" }),
    });
    assert.equal(rPost.status, 200);
    const data = await rPost.json();
    assert.equal(data.ok, true);
    assert.equal(data.clipboardCleared, true);
    assert.equal(relayBody.targetFocusQuery, "textarea");
  } finally {
    await bridge.close();
    try { fs.unlinkSync(tmpFile); } catch {}
  }
});
