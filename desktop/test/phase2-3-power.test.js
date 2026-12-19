"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  AtlasMemoryClient,
  parseWorkflowsFromMarkdown,
  resolveAtlasConfig,
  serializeWorkflowsBlock,
} = require("../src/atlas-memory");
const { DesktopBridge } = require("../src/desktop-bridge");
const {
  ClipboardEngine,
  FrameDiffGate,
  RoutineScheduler,
  WorkspaceManager,
  looksLikeSecret,
} = require("../src/os-power");
const { isParallelSafeRoute, runParallelBatch, splitCompoundCommand } = require("../src/parallel-runner");
const { classifyCommand } = require("../src/router");
const { WorkflowStore } = require("../src/workflows");

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("Phase 2: Router handles instant Lane 0 type/press, workspaces, audio, clipboard, routines & Atlas sync", () => {
  assert.deepEqual(classifyCommand('type "chrome://extensions"'), {
    lane: "L0",
    kind: "type_text",
    text: "chrome://extensions",
  });
  assert.deepEqual(classifyCommand("press enter"), {
    lane: "L0",
    kind: "chord",
    chord: "return",
    label: "Press enter",
  });
  assert.equal(classifyCommand("press ctrl+l").chord, "ctrl+l");
  assert.deepEqual(classifyCommand("workspace coding"), {
    lane: "L0",
    kind: "workspace_apply",
    name: "coding",
  });
  assert.deepEqual(classifyCommand("save workspace streaming"), {
    lane: "L0",
    kind: "workspace_save",
    name: "streaming",
  });
  assert.deepEqual(classifyCommand("switch mic to razer"), {
    lane: "L0",
    kind: "audio_switch",
    flow: "capture",
    query: "razer",
  });
  assert.deepEqual(classifyCommand("switch audio to speakers"), {
    lane: "L0",
    kind: "audio_switch",
    flow: "render",
    query: "speakers",
  });
  assert.deepEqual(classifyCommand("set volume 45%"), {
    lane: "L0",
    kind: "audio_volume",
    level: 45,
  });
  assert.deepEqual(classifyCommand("mute system audio"), {
    lane: "L0",
    kind: "audio_mute",
    muted: true,
  });
  assert.deepEqual(classifyCommand("clean clipboard"), {
    lane: "L0",
    kind: "clipboard_op",
    action: "clean",
  });
  assert.deepEqual(classifyCommand("every 15 minutes close duplicate tabs"), {
    lane: "L0",
    kind: "routine_op",
    action: "create",
    intervalMin: 15,
    command: "close duplicate tabs",
    name: "close duplicate tabs",
  });
  assert.deepEqual(classifyCommand("sync workflows"), {
    lane: "L0",
    kind: "atlas_sync",
    action: "sync",
  });
});

test("Phase 2: AtlasMemoryClient serializes/parses workflows, syncs via MCP transport, and caches per-app UI hints", async () => {
  const dir = makeTmpDir("skyfall-atlas-");
  try {
    const mcpCfg = path.join(dir, "mcp_config.json");
    fs.writeFileSync(
      mcpCfg,
      JSON.stringify({
        mcpServers: {
          "memory-atlas": {
            serverUrl: "https://memory-atlas.example.workers.dev/mcp",
            headers: { Authorization: "Bearer atlas_live_00112233445566778899aabbccddeeff" },
          },
        },
      })
    );
    const resolved = resolveAtlasConfig({ mcpConfigPath: mcpCfg, env: {} });
    assert.equal(resolved.url, "https://memory-atlas.example.workers.dev/mcp");
    assert.equal(resolved.token, "atlas_live_00112233445566778899aabbccddeeff");

    const wfStore = new WorkflowStore(dir);
    wfStore.recordRecentAction("workspace coding", { lane: "L0", ok: true });
    wfStore.recordRecentAction("close duplicate tabs", { lane: "L2", ok: true });
    const compiled = wfStore.compileRecent({ name: "morning setup", count: 2 });
    assert.equal(compiled.steps.length, 2);

    const md = serializeWorkflowsBlock(wfStore.list());
    const parsed = parseWorkflowsFromMarkdown(md);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, "morning setup");
    assert.deepEqual(parsed[0].steps, ["workspace coding", "close duplicate tabs"]);

    let storedBody = "";
    const calls = [];
    const atlas = new AtlasMemoryClient({
      userDataDir: dir,
      mcpConfigPath: mcpCfg,
      transport: async (name, args) => {
        calls.push({ name, args });
        if (name === "memory_auto_update") {
          storedBody = args.body;
          return { outcome: "applied", id: "skyfall-wf-note-1" };
        }
        if (name === "memory_search") {
          return [{ id: "skyfall-wf-note-1", title: "Skyfall Auto-Compiled Workflows" }];
        }
        if (name === "memory_read") {
          return { id: "skyfall-wf-note-1", body: storedBody };
        }
        throw new Error(`unexpected tool ${name}`);
      },
    });

    const push = await atlas.pushWorkflows(wfStore.list());
    assert.equal(push.ok, true);
    assert.equal(push.pushed, 1);
    assert.equal(push.noteId, "skyfall-wf-note-1");

    const wfStore2 = new WorkflowStore(makeTmpDir("skyfall-wf2-"));
    const pull = await atlas.pullWorkflows(wfStore2);
    assert.equal(pull.ok, true);
    assert.equal(pull.imported, 1);
    assert.ok(wfStore2.list().some((w) => w.name === "morning setup" && w.origin === "atlas"));

    atlas.rememberAppHint("chrome", "extensions", "Manage extensions", { role: "button" });
    const hint = atlas.lookupAppHint("chrome", "extensions");
    assert.equal(hint.label, "Manage extensions");
    assert.equal(hint.hits, 1);
    assert.ok(!JSON.stringify(atlas.getUiMemorySummary()).includes("atlas_live_"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 2: Parallel multi-lane runner fans out independent lanes concurrently while keeping serial steps ordered", async () => {
  assert.deepEqual(splitCompoundCommand("mute youtube tab; workspace coding; set volume 50"), [
    "mute youtube tab",
    "workspace coding",
    "set volume 50",
  ]);
  // Shell commands with semicolons must NOT be split!
  assert.deepEqual(splitCompoundCommand("shell echo a; echo b"), ["shell echo a; echo b"]);
  assert.equal(isParallelSafeRoute(classifyCommand("workspace coding")), true);
  assert.equal(isParallelSafeRoute(classifyCommand("switch to Chrome")), false);

  const serialOrder = [];
  const res = await runParallelBatch(
    ["workspace coding", "set volume 50", "clean clipboard", "switch to Chrome", "press enter"],
    {
      classify: classifyCommand,
      executeOne: async (cmd) => {
        const route = classifyCommand(cmd);
        const start = Date.now();
        await new Promise((r) => setTimeout(r, 35));
        if (!isParallelSafeRoute(route)) serialOrder.push(cmd);
        return { ok: true, elapsedMs: Date.now() - start, reply: cmd };
      },
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.parallelCount, 3);
  assert.equal(res.serialCount, 2);
  assert.deepEqual(serialOrder, ["switch to Chrome", "press enter"]);
  assert.ok(res.savedMs > 0);
});

test("Phase 3: WorkspaceManager plans & applies 3-monitor layouts and saves/deletes custom layouts", async () => {
  const dir = makeTmpDir("skyfall-ws-");
  try {
    const mgr = new WorkspaceManager(dir);
    assert.ok(mgr.list().length >= 3);

    const displays = [
      { id: 1, bounds: { x: -1440, y: 0, width: 1440, height: 900 }, workArea: { x: -1440, y: 0, width: 1440, height: 860 } },
      { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { id: 3, bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
    ];
    const openWins = [
      { hwnd: 10, appName: "antigravity", title: "Skyfall", rect: { x: 0, y: 0, w: 1200, h: 900 } },
      { hwnd: 20, appName: "chrome", title: "Memory Atlas", rect: { x: 100, y: 40, w: 1400, h: 900 } },
      { hwnd: 30, appName: "windowsterminal", title: "PowerShell", rect: { x: 2000, y: 50, w: 900, h: 700 } },
    ];

    const moved = [];
    const fakeUia = {
      windows: async () => ({ ok: true, windows: openWins }),
      moveWindow: async (m) => {
        moved.push(m);
        return { ok: true, rect: { x: m.x, y: m.y, w: m.w, h: m.h } };
      },
    };

    const applied = await mgr.apply("coding", { uia: fakeUia, displays });
    assert.equal(applied.ok, true);
    assert.equal(applied.placed, 3);
    assert.equal(moved[0].hwnd, 10);
    assert.equal(moved[1].hwnd, 20);
    assert.equal(moved[2].hwnd, 30);

    const saved = mgr.saveCurrent({ name: "my-3mon", windows: openWins, displays });
    assert.equal(saved.name, "my-3mon");
    assert.equal(saved.windows.length, 3);
    assert.ok(mgr.list().some((w) => w.name === "my-3mon"));
    mgr.deleteWorkspace("my-3mon");
    assert.ok(!mgr.list().some((w) => w.name === "my-3mon"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Phase 3: ClipboardEngine scrubs secrets and executes zero-token transforms", () => {
  let clipText = "";
  const fakeClip = {
    readText: () => clipText,
    writeText: (t) => {
      clipText = String(t);
    },
  };
  const eng = new ClipboardEngine({ clipboard: fakeClip });

  // Secrets must NEVER enter history or be transformed
  assert.equal(looksLikeSecret("skyfall-pair:65058:deadbeef1234"), true);
  assert.equal(looksLikeSecret("atlas_live_00112233445566778899"), true);
  clipText = "skyfall-pair:65058:deadbeef1234";
  assert.equal(eng.captureCurrent(), null);
  assert.equal(eng.run("clean").error, "secret_protected");

  // Tracking parameter strip + whitespace clean
  clipText = "  Check https://example.com/page?utm_source=x&id=42&fbclid=abc   \r\n";
  const cleaned = eng.run("clean");
  assert.equal(cleaned.ok, true);
  assert.equal(clipText, "Check https://example.com/page?id=42");

  // Pretty JSON
  clipText = '{"a":1,"b":[2,3]}';
  const pretty = eng.run("json_pretty");
  assert.equal(pretty.ok, true);
  assert.ok(clipText.includes('\n  "a": 1'));

  // Extract URLs
  clipText = "See https://a.test/1 and https://b.test/2 and https://a.test/1 again.";
  const urls = eng.run("extract_urls");
  assert.equal(urls.ok, true);
  assert.equal(urls.count, 2);
});

test("Phase 3: RoutineScheduler enforces safety allowlist and FrameDiffGate skips unchanged frames", async () => {
  const dir = makeTmpDir("skyfall-rt-");
  try {
    const ran = [];
    const sched = new RoutineScheduler({
      userDataDir: dir,
      onRunCommand: async (cmd) => {
        ran.push(cmd);
        return { ok: true };
      },
    });
    assert.throws(() => sched.create({ name: "bad", command: "shell rm -rf /", intervalMin: 5 }));
    const item = sched.create({ name: "tidy", command: "close duplicate tabs", intervalMin: 15 });
    assert.equal(item.enabled, true);
    const ticked = await sched.tick(Date.now() + 20 * 60000);
    assert.equal(ticked.length, 1);
    assert.deepEqual(ran, ["close duplicate tabs"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const gate = new FrameDiffGate({ threshold: 0.02, maxSkipMs: 5000 });
  const frameA = Buffer.alloc(4096, 42);
  const frameB = Buffer.alloc(4096, 42);
  const frameC = Buffer.alloc(4096, 200);
  assert.equal(gate.shouldSend(frameA, 1000), true);
  assert.equal(gate.shouldSend(frameB, 1100), false); // skipped unchanged!
  assert.equal(gate.shouldSend(frameC, 1200), true); // major change passes!
  assert.equal(gate.shouldSend(frameC, 7000), true); // maxSkipMs heartbeat passes!
  assert.equal(gate.stats().skipped, 1);
});

test("Phase 2 & 3: DesktopBridge enforces Bearer auth and routes /v1/batch, /v1/workspaces, /v1/audio, /v1/clipboard, /v1/routines, /v1/atlas", async () => {
  const dir = makeTmpDir("skyfall-br-");
  const bridge = new DesktopBridge({
    bridgeFile: path.join(dir, "bridge.json"),
    onBatch: async ({ commands }) => ({ ok: true, total: commands.length }),
    onWorkspaces: async ({ action }) => ({ ok: true, action, workspaces: [{ name: "coding" }] }),
    onAudio: async ({ action }) => ({ ok: true, action, volume: 65 }),
    onClipboard: async ({ action }) => ({ ok: true, action, count: 2 }),
    onRoutines: async ({ action }) => ({ ok: true, action, routines: [] }),
    onAtlas: async ({ action }) => ({ ok: true, action, atlasConfigured: true }),
  });
  await bridge.start();
  try {
    const req = (method, p, body, auth = `Bearer ${bridge.token}`) =>
      new Promise((resolve, reject) => {
        const raw = body ? JSON.stringify(body) : "";
        const r = http.request(
          {
            hostname: "127.0.0.1",
            port: bridge.port,
            path: p,
            method,
            headers: {
              ...(auth ? { Authorization: auth } : {}),
              ...(body ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(raw) } : {}),
            },
          },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
          }
        );
        r.on("error", reject);
        if (raw) r.write(raw);
        r.end();
      });

    assert.equal((await req("POST", "/v1/batch", { commands: ["a"] }, "")).status, 401);
    assert.equal((await req("GET", "/v1/batch")).status, 405);
    assert.equal((await req("POST", "/v1/batch", { commands: ["workspace coding", "set volume 50"] })).json.total, 2);
    assert.equal((await req("GET", "/v1/workspaces")).json.workspaces[0].name, "coding");
    assert.equal((await req("GET", "/v1/audio")).json.volume, 65);
    assert.equal((await req("POST", "/v1/clipboard", { action: "clean" })).json.action, "clean");
    assert.equal((await req("GET", "/v1/routines")).json.ok, true);
    assert.equal((await req("GET", "/v1/atlas")).json.atlasConfigured, true);
  } finally {
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
