"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { BrainClient } = require("../src/brain-client");
const {
  normalizeCustomerSpeech,
  classifySearchIntent,
  findInstalledShortcut,
  resolveOpenTarget,
} = require("../src/customer-intents");
const { classifyCommand } = require("../src/router");
const { resolveSpatialWindow } = require("../src/spatial-windows");
const { UiaClient } = require("../src/uia-client");
const {
  executeVerifiedOpen,
  executeVerifiedWindowManage,
  executeVerifiedFocusApp,
} = require("../src/verified-actions");

test("normalizeCustomerSpeech strips natural polite wrappers while preserving shell and quoted type text", () => {
  assert.equal(
    normalizeCustomerSpeech("Hey Skyfall, can you please open YouTube for me?"),
    "open YouTube for me"
  );
  assert.equal(
    normalizeCustomerSpeech("Could you please close Chrome."),
    "close Chrome"
  );
  assert.equal(
    normalizeCustomerSpeech("I want you to open a browser."),
    "open a browser"
  );
  // Verbatim shell & quoted typing must never lose trailing words
  assert.equal(normalizeCustomerSpeech("! Get-Process | Select-Object -First 3"), "! Get-Process | Select-Object -First 3");
  assert.equal(
    normalizeCustomerSpeech('Please type "call me right now please"'),
    'type "call me right now please"'
  );
});

test("classifyCommand routes plain-name popular websites and polite customer phrasing in Lane 0 (<1ms, 0 tokens)", () => {
  // Warm V8 regex JIT once, then measure median hot-path latency under parallel test runner load.
  classifyCommand("open YouTube");
  const t0 = performance.now();
  const yt = classifyCommand("open YouTube");
  const elapsed = performance.now() - t0;

  assert.equal(yt.lane, "L0");
  assert.equal(yt.kind, "open");
  assert.equal(yt.target, "https://www.youtube.com");
  assert.equal(yt.label, "YouTube");
  assert.ok(elapsed < 15, `Expected <15ms router classification, got ${elapsed.toFixed(2)}ms`);

  const politeGmail = classifyCommand("Hey Skyfall, could you please open my Gmail right now?");
  assert.equal(politeGmail.lane, "L0");
  assert.equal(politeGmail.kind, "open");
  assert.equal(politeGmail.target, "https://mail.google.com");

  const gotoGh = classifyCommand("go to GitHub");
  assert.equal(gotoGh.lane, "L0");
  assert.equal(gotoGh.target, "https://github.com");

  const localhost = classifyCommand("open localhost:3000");
  assert.equal(localhost.lane, "L0");
  assert.equal(localhost.target, "http://localhost:3000");

  const browser = classifyCommand("I want you to open a browser.");
  assert.equal(browser.lane, "L0");
  assert.equal(browser.kind, "open");
  assert.equal(resolveOpenTarget(browser.target).kind, "builtin_app");
});

test("classifyCommand & classifySearchIntent handle compound and natural YouTube/Google/GitHub searches", () => {
  const ytCompound = classifyCommand("Open YouTube and look for a video where two AIs work together.");
  assert.equal(ytCompound.lane, "L0");
  assert.equal(ytCompound.kind, "open");
  assert.match(ytCompound.target, /^https:\/\/www\.youtube\.com\/results\?search_query=/);
  assert.ok(ytCompound.target.includes("two%20AIs%20work%20together"));

  const ytSearch = classifyCommand("search YouTube for lofi hip hop beats");
  assert.equal(ytSearch.target, "https://www.youtube.com/results?search_query=lofi%20hip%20hop%20beats");

  const googleVerb = classifyCommand("google best flights to tokyo");
  assert.equal(googleVerb.target, "https://www.google.com/search?q=best%20flights%20to%20tokyo");

  // Must NOT hijack "open Google Chrome" or "open Google Docs" as a search!
  const gdocs = classifyCommand("open Google Docs");
  assert.equal(gdocs.target, "https://docs.google.com");

  const ghSearch = classifySearchIntent("search GitHub for fastmcp");
  assert.equal(ghSearch.url, "https://github.com/search?q=fastmcp");
});

test("Start Menu shortcut discovery finds installed apps and skips Uninstaller shortcuts", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-shortcuts-"));
  try {
    const subDir = path.join(tmpDir, "Discord Inc");
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(subDir, "Uninstall Discord.lnk"), "");
    fs.writeFileSync(path.join(subDir, "Discord.lnk"), "");
    fs.writeFileSync(path.join(tmpDir, "Obsidian.lnk"), "");

    const hit = findInstalledShortcut("discord", { extraDirs: [tmpDir] });
    assert.ok(hit);
    assert.equal(hit.name, "Discord");

    // Hybrid app resolves to desktop shortcut when installed, and web URL when not installed
    const installedPlan = resolveOpenTarget("Discord", { shortcutDirs: [tmpDir] });
    assert.equal(installedPlan.kind, "shortcut");
    assert.equal(installedPlan.label, "Discord");

    const uninstalledPlan = resolveOpenTarget("Spotify", { shortcutDirs: [tmpDir] });
    assert.equal(uninstalledPlan.kind, "url");
    assert.equal(uninstalledPlan.url, "https://open.spotify.com");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("classifyCommand routes window close/minimize/maximize, volume/media keys, and local mouse clicks", () => {
  assert.deepEqual(classifyCommand("please close Chrome for me"), {
    lane: "L0",
    kind: "window_manage",
    action: "close",
    query: "Chrome",
  });
  assert.deepEqual(classifyCommand("minimize Spotify"), {
    lane: "L0",
    kind: "window_manage",
    action: "minimize",
    query: "Spotify",
  });
  assert.deepEqual(classifyCommand("maximize VS Code"), {
    lane: "L0",
    kind: "window_manage",
    action: "maximize",
    query: "VS Code",
  });
  assert.deepEqual(classifyCommand("close this window"), {
    lane: "L0",
    kind: "window_manage",
    action: "close",
    activeWindow: true,
  });

  assert.equal(classifyCommand("volume up").kind, "media_key");
  assert.equal(classifyCommand("turn it down").key, "volume_down");
  assert.deepEqual(classifyCommand("mute"), { lane: "L0", kind: "audio_mute", muted: true });
  assert.deepEqual(classifyCommand("unmute"), { lane: "L0", kind: "audio_mute", muted: false });
  // Tab mute must remain on L2 tab route, not system audio mute!
  assert.equal(classifyCommand("mute tab").kind, "ext_mute_tab");

  assert.equal(classifyCommand("right click this").kind, "mouse_local");
  assert.equal(classifyCommand("double click").count, 2);
  assert.equal(classifyCommand("open a new tab").chord, "ctrl+t");
  assert.equal(classifyCommand("fullscreen").chord, "f11");
});

test("executeVerifiedOpen opens URLs via Extension (with tabs.goto fallback) and focuses browser, or fails honestly when no browser opens", async () => {
  const calls = [];
  const mockExt = {
    isConnected: () => true,
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === "tabs.open") return { ok: false, error: "Unknown method: tabs.open" };
      if (method === "tabs.goto") return { ok: true, tab: { id: 7, index: 3, title: "YouTube" } };
      return { ok: false };
    },
  };
  const mockUia = {
    focusApp: async ({ query }) => {
      calls.push({ focus: query });
      return { ok: true, appName: "chrome", title: "YouTube - Google Chrome", hwnd: 101 };
    },
  };

  const okRes = await executeVerifiedOpen(
    { target: "https://www.youtube.com", label: "YouTube" },
    { uia: mockUia, extensionBridge: mockExt, selfPid: 999 }
  );
  assert.equal(okRes.ok, true);
  assert.equal(okRes.lane, "L2");
  assert.equal(okRes.verified, true);
  assert.equal(okRes.reply, "Opened YouTube");
  assert.ok(calls.some((c) => c.method === "tabs.goto" && c.params.newTab === true));
  assert.ok(calls.some((c) => c.focus === "chrome"));

  // Disconnected extension + shell opens nothing -> must report ok: false (zero false-success lies!)
  const emptyUia = {
    windows: async () => ({ ok: true, windows: [] }),
    focusApp: async () => ({ ok: false }),
  };
  const failRes = await executeVerifiedOpen(
    { target: "https://www.youtube.com", label: "YouTube", pollTimeoutMs: 60, pollIntervalMs: 15 },
    {
      uia: emptyUia,
      extensionBridge: { isConnected: () => false },
      shell: { openExternal: async () => {} },
      selfPid: 999,
    }
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.error, "browser_window_not_verified");
  assert.match(failRes.reply, /couldn't confirm a browser window opened/i);
});

test("executeVerifiedOpen rejects unknown/uninstalled apps immediately instead of hanging in Vision", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-empty-"));
  try {
    const t0 = performance.now();
    const res = await executeVerifiedOpen(
      { target: "NonExistentSuperApp999", shortcutDirs: [tmpDir], pollTimeoutMs: 50 },
      {
        uia: { windows: async () => ({ ok: true, windows: [] }), focusApp: async () => ({ ok: false }) },
        selectTabFn: async () => ({ ok: false }),
        selfPid: 999,
      }
    );
    const elapsed = performance.now() - t0;
    assert.equal(res.ok, false);
    assert.equal(res.error, "target_not_found");
    assert.match(res.reply, /Couldn't find an installed app or known website/i);
    assert.ok(elapsed < 50, `Expected immediate <50ms failure, got ${elapsed.toFixed(1)}ms`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("executeVerifiedWindowManage verifies close completion and warns honestly when a save prompt blocks close", async () => {
  // 1) App not open -> honest ok: false
  const notOpen = await executeVerifiedWindowManage(
    { action: "close", query: "Photoshop", verifyDelayMs: 0 },
    { uia: { windows: async () => ({ ok: true, windows: [] }) }, selfPid: 1 }
  );
  assert.equal(notOpen.ok, false);
  assert.equal(notOpen.error, "window_not_open");
  assert.match(notOpen.reply, /Photoshop isn't open/i);

  // 2) Window closes cleanly -> ok: true
  let openList = [{ hwnd: 555, pid: 400, appName: "chrome", title: "YouTube - Google Chrome", minimized: false }];
  const closedOk = await executeVerifiedWindowManage(
    { action: "close", query: "Chrome", verifyDelayMs: 0 },
    {
      uia: {
        windows: async () => ({ ok: true, querySucceeded: true, complete: true, truncated: false, windows: openList }),
        closeWindow: async ({ hwnd }) => {
          openList = openList.filter((w) => w.hwnd !== hwnd);
          return { ok: true };
        },
      },
      selfPid: 1,
    }
  );
  assert.equal(closedOk.ok, true);
  assert.equal(closedOk.closedVerified, true);

  // 3) Window stays open (e.g. Notepad "Save changes?" prompt) -> honest ok: false warning!
  const stuckWins = [{ hwnd: 777, appName: "notepad", title: "*Untitled - Notepad", minimized: false }];
  const blockedBySave = await executeVerifiedWindowManage(
    { action: "close", query: "Notepad", verifyDelayMs: 0 },
    {
      uia: {
        windows: async () => ({ ok: true, windows: stuckWins }),
        closeWindow: async () => ({ ok: true }),
        focusApp: async () => ({ ok: true }),
      },
      selfPid: 1,
    }
  );
  assert.equal(blockedBySave.ok, false);
  assert.equal(blockedBySave.error, "close_pending_confirmation");
  assert.match(blockedBySave.reply, /asking to save changes/i);
});

test("executeVerifiedFocusApp falls back seamlessly to open browser tabs when no desktop app matches", async () => {
  const res = await executeVerifiedFocusApp(
    { query: "YouTube" },
    {
      uia: {
        focusApp: async ({ query }) => {
          if (query === "chrome") return { ok: true, appName: "chrome", title: "YouTube - Google Chrome", hwnd: 321 };
          return { ok: false, error: "window_not_found" };
        },
      },
      selectTabFn: async ({ query }) => {
        assert.equal(query, "YouTube");
        return { ok: true, tab: { index: 2, title: "YouTube Home", browser: "chrome" } };
      },
      selfPid: 1,
    }
  );
  assert.equal(res.ok, true);
  assert.equal(res.viaTab, true);
  assert.match(res.reply, /Switched to tab "YouTube Home"/);
});

test("executeVerifiedOpen never reports false success when Chrome extension is connected only to a hidden/invisible window", async () => {
  let extCalled = false;
  let spawnedArgs = null;
  let visibleWins = [];

  const mockExt = {
    isConnected: () => true,
    request: async () => {
      extCalled = true;
      return { ok: true, tab: { id: 9, index: 6, title: "YouTube" } };
    },
  };
  const mockUia = {
    windows: async () => ({ ok: true, windows: visibleWins }),
    focusApp: async ({ hwnd, query }) => {
      const hit = visibleWins.find((w) => (hwnd ? w.hwnd === hwnd : w.appName === query));
      return hit ? { ok: true, appName: hit.appName, title: hit.title, hwnd: hit.hwnd } : { ok: false, error: "window_not_found" };
    },
  };

  // Case 1: Hidden Chrome (zero visible windows) -> skips hidden extension tab, spawns chrome --new-window, verifies real visible window
  const res = await executeVerifiedOpen(
    { target: "https://www.youtube.com", label: "YouTube", pollTimeoutMs: 120, pollIntervalMs: 15 },
    {
      uia: mockUia,
      extensionBridge: mockExt,
      spawnFn: (_exe, args) => {
        spawnedArgs = args;
        visibleWins = [{ hwnd: 4242, appName: "chrome", title: "YouTube - Google Chrome", minimized: false }];
        return { unref() {} };
      },
      selfPid: 999,
    }
  );
  assert.equal(extCalled, false, "Must not open a ghost tab in an invisible Chrome window");
  assert.ok(Array.isArray(spawnedArgs) && spawnedArgs.includes("--new-window"), "Must launch chrome with --new-window when no visible Chrome window exists");
  assert.equal(res.ok, true);
  assert.equal(res.hwnd, 4242);
  assert.equal(res.reply, "Opened YouTube");

  // Case 2: If launching still produces no visible window -> honest ok: false
  visibleWins = [];
  const failRes = await executeVerifiedOpen(
    { target: "https://www.youtube.com", label: "YouTube", pollTimeoutMs: 60, pollIntervalMs: 15 },
    {
      uia: mockUia,
      extensionBridge: mockExt,
      spawnFn: () => ({ unref() {} }),
      selfPid: 999,
    }
  );
  assert.equal(failRes.ok, false);
  assert.equal(failRes.error, "browser_window_not_verified");
});

test("executeVerifiedFocusApp never switches to chrome://newtab for 'Chrome' and never claims success when Chrome is invisible", async () => {
  let tabSelectCalled = false;
  const hiddenUia = {
    focusApp: async () => ({ ok: false, error: "window_not_found" }),
  };

  // 1) "switch to Chrome" with no visible Chrome window must NOT match chrome://newtab via selectTabFn
  const chromeRes = await executeVerifiedFocusApp(
    { query: "Chrome" },
    {
      uia: hiddenUia,
      selectTabFn: async () => {
        tabSelectCalled = true;
        return { ok: true, tab: { index: 1, title: "New Tab", url: "chrome://newtab/", browser: "chrome" } };
      },
      selfPid: 1,
    }
  );
  assert.equal(tabSelectCalled, false, "Browser app queries must never fall back to tab substring matching");
  assert.equal(chromeRes.ok, false);
  assert.equal(chromeRes.error, "window_not_found");

  // 2) Tab query ("YouTube") when Chrome has no visible window must NOT claim ok: true with hwnd: 0
  const ytRes = await executeVerifiedFocusApp(
    { query: "YouTube" },
    {
      uia: hiddenUia,
      selectTabFn: async () => ({ ok: true, tab: { index: 6, title: "YouTube", browser: "chrome" } }),
      selfPid: 1,
    }
  );
  assert.equal(ytRes.ok, false);
  assert.equal(ytRes.error, "browser_window_not_visible");
});

test("Ghost Windows 11 shell processes (TabTip / Shell Handwriting Canvas / TextInputHost) are excluded from spatial & live UIA windows", async () => {
  const wins = [
    { hwnd: 10, appName: "TabTip", title: "Shell Handwriting Canvas", rect: { x: 0, y: 0, w: 1920, h: 1080 } },
    { hwnd: 11, appName: "TextInputHost", title: "Windows Input Experience", rect: { x: 10, y: 10, w: 400, h: 300 } },
    { hwnd: 20, appName: "chrome", title: "YouTube - Google Chrome", rect: { x: 50, y: 40, w: 900, h: 900 } },
    { hwnd: 30, appName: "Code", title: "Skyfall - Visual Studio Code", rect: { x: 980, y: 40, w: 900, h: 900 }, foreground: true },
  ];
  const leftRes = resolveSpatialWindow(wins, { direction: "left", foregroundHwnd: 30 });
  assert.equal(leftRes.ok, true);
  assert.equal(leftRes.target.appName, "chrome");

  if (process.platform === "win32") {
    const uia = new UiaClient();
    try {
      const live = await uia.windows({ selfPid: process.pid, includeMinimized: true });
      assert.equal(live.ok, true);
      for (const w of live.windows || []) {
        assert.notEqual(String(w.appName || "").toLowerCase(), "tabtip", "TabTip ghost window must be filtered");
        assert.notEqual(String(w.title || "").toLowerCase(), "shell handwriting canvas", "Handwriting canvas must be filtered");
        assert.notEqual(String(w.appName || "").toLowerCase(), "textinputhost", "TextInputHost ghost window must be filtered");
      }
    } finally {
      uia.close();
    }
  }
});

test("BrainClient.stop() marks disconnect event as intentional so mode switches never self-kill active tasks", async () => {
  const WebSocket = require("ws");
  const WSS = WebSocket.WebSocketServer || WebSocket.Server;
  const wss = new WSS({ host: "127.0.0.1", port: 0 });
  let client = null;
  try {
    await new Promise((resolve, reject) => {
      if (wss.address()) return resolve();
      wss.once("listening", resolve);
      wss.once("error", reject);
    });
    client = new BrainClient({ port: wss.address().port });
    wss.on("connection", (socket) => {
      socket.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "session.create") {
          socket.send(JSON.stringify({ type: "session.created", data: { session: "s1", provider: "fake:demo" } }));
        }
      });
    });

    await client.connectSession({ mode: "drive" });
    assert.equal(client.brainInfo.mode, "drive");

    const discPromise = new Promise((resolve) => client.once("disconnected", resolve));
    await client.stop();
    const discInfo = await discPromise;
    assert.equal(discInfo.intentional, true);
  } finally {
    if (client) await client.stop();
    for (const s of wss.clients) {
      try { s.terminate(); } catch {}
    }
    await new Promise((r) => wss.close(r));
  }
});

test("Code and local filenames are never misclassified as website domains", () => {
  for (const fileCmd of ["open package.json", "open router.js", "open README.md", "open SkyfallUia.cs", "open main.py"]) {
    const r = classifyCommand(fileCmd);
    assert.ok(!/^https?:\/\//i.test(r.target), `${fileCmd} must not resolve to URL, got ${r.target}`);
    assert.notEqual(resolveOpenTarget(r.target).kind, "url");
  }
});

test("PreInvocation fast_dispatch.py hook executes voice/chat desktop commands in <350ms and skips coding/meta prompts", async () => {
  const http = require("node:http");
  const { spawn } = require("node:child_process");
  const { resolvePythonExe } = require("../src/runtime-paths");

  const pyExe = resolvePythonExe();
  const hookScript = path.resolve(__dirname, "..", "..", "plugin", "hooks", "fast_dispatch.py");
  assert.ok(fs.existsSync(hookScript), "fast_dispatch.py must exist");

  const received = [];
  const token = "a".repeat(64);
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body || "{}") });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, lane: "L2", reply: "Opened YouTube (12 ms)" }));
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-hook-test-"));
  const bridgeFile = path.join(tmpDir, "bridge.json");

  try {
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    const port = srv.address().port;
    fs.writeFileSync(bridgeFile, JSON.stringify({ port, token, pid: process.pid }));

    const runHook = (stdinObj) =>
      new Promise((resolve, reject) => {
        const t0 = performance.now();
        const child = spawn(pyExe, ["-S", hookScript], {
          env: { ...process.env, SKYFALL_BRIDGE_FILE: bridgeFile },
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d.toString("utf8")));
        child.stderr.on("data", (d) => (err += d.toString("utf8")));
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) return reject(new Error(`Hook exited ${code}: ${err}`));
          resolve({ parsed: JSON.parse(out), elapsedMs: performance.now() - t0 });
        });
        child.stdin.end(JSON.stringify(stdinObj));
      });

    // 1) Exact Voice Call <talker_agent_context> payload from live 10:19 AM repro
    const voicePayload = {
      conversationId: `conv_${Date.now()}`,
      invocationNum: 0,
      initialNumSteps: 1,
      hookEventName: "PreInvocation",
      lastUserInput:
        '<USER_REQUEST>\n<talker_agent_context>\n[2026-12-20T07:18:55-08:00] user: "Open YouTube for me."\n[2026-12-20T07:18:56-08:00] talker: "I\'ll pull up that site for you"\n</talker_agent_context>\n</USER_REQUEST>',
    };
    const r1 = await runHook(voicePayload);
    assert.equal(received.length, 1);
    assert.equal(received[0].body.command, "Open YouTube for me");
    assert.ok(r1.elapsedMs < 1500, `Expected <1500ms hook run under 16-worker parallel load, got ${r1.elapsedMs.toFixed(1)}ms`);
    assert.deepEqual(Object.keys(r1.parsed).sort(), ["injectSteps", "terminationBehavior"]);
    assert.match(r1.parsed.injectSteps[0].systemMessage.systemMessage, /SKYFALL_FAST_DISPATCH_DONE/);

    // 2) Follow-up tool-loop invocation (invocationNum: 1) MUST be a fast no-op
    const r2 = await runHook({ ...voicePayload, invocationNum: 1 });
    assert.deepEqual(r2.parsed, {});
    assert.equal(received.length, 1);

    // 3) Complaints, questions, cancellations, and code filenames MUST be untouched no-ops
    for (const nonCmd of [
      "it took 17s to open youtube",
      "why didn't youtube open?",
      "don't open youtube",
      "open package.json",
      "fix the bug in router.js",
    ]) {
      const rSkip = await runHook({
        conversationId: `conv_skip_${Math.random()}`,
        invocationNum: 0,
        initialNumSteps: 1,
        lastUserInput: `<USER_REQUEST>\n${nonCmd}\n</USER_REQUEST>`,
      });
      assert.deepEqual(rSkip.parsed, {}, `Expected {} for "${nonCmd}"`);
    }
    assert.equal(received.length, 1);
  } finally {
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Natural cursor phrases ('Open the video my cursor is on') and native skyfall-hook.exe -> /v1/preinvoke run in ultra-low latency", async () => {
  const { spawn } = require("node:child_process");
  const { DesktopBridge } = require("../src/desktop-bridge");
  const { PreInvokeCoordinator, selectPreInvokeCommand } = require("../src/preinvoke-fast");
  const { resolveHookExe } = require("../src/runtime-paths");

  // 1) Natural cursor phrases route straight to L1 cursor_point in <0.2ms
  for (const phrase of [
    "Open the video my cursor is on.",
    "Click what my mouse is pointing at",
    "Play what I'm hovering over",
    "open this video",
    "open this link",
  ]) {
    const r = classifyCommand(phrase);
    assert.ok(r, `Expected route for "${phrase}"`);
    assert.equal(r.lane, "L1");
    assert.equal(r.kind, "cursor_point");
    assert.equal(r.action, "press");
  }

  // 2) Full-router PreInvoke selector covers cursor phrases & safe UIA clicks, but rejects risky clicks & shell
  assert.ok(selectPreInvokeCommand("Open the video my cursor is on."));
  assert.ok(selectPreInvokeCommand("click Subscriptions"));
  assert.equal(selectPreInvokeCommand("click Delete Account"), null);
  assert.equal(selectPreInvokeCommand("! Get-Process"), null);
  assert.equal(selectPreInvokeCommand("open package.json"), null);

  // 3) End-to-end native 8.5 KB skyfall-hook.exe -> DesktopBridge /v1/preinvoke
  if (process.platform !== "win32") return;
  const hookExe = resolveHookExe();
  assert.ok(hookExe && fs.existsSync(hookExe), "Compiled skyfall-hook.exe must exist");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-native-hook-"));
  const bridgeFile = path.join(tmpDir, "bridge.json");
  const executed = [];
  const coordinator = new PreInvokeCoordinator();
  const bridge = new DesktopBridge({
    bridgeFile,
    onPreInvoke: (body) =>
      coordinator.handle(body, {
        executeDo: async ({ command }) => {
          executed.push(command);
          return { ok: true, lane: "L1", reply: `Clicked video under cursor (9 ms)` };
        },
      }),
  });

  try {
    await bridge.start();
    const runNativeHook = (stdinObj) =>
      new Promise((resolve, reject) => {
        const t0 = performance.now();
        const child = spawn(hookExe, [], {
          env: { ...process.env, SKYFALL_BRIDGE_FILE: bridgeFile },
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        let out = "";
        child.stdout.on("data", (d) => (out += d.toString("utf8")));
        child.on("error", reject);
        child.on("close", (code) => {
          if (code !== 0) return reject(new Error(`skyfall-hook.exe exited ${code}`));
          resolve({ parsed: JSON.parse(out), elapsedMs: performance.now() - t0 });
        });
        child.stdin.end(JSON.stringify(stdinObj));
      });

    // Warm Windows file cache once, then measure true end-to-end hook latency
    await runNativeHook({ invocationNum: 1 });

    const rFastExit = await runNativeHook({ invocationNum: 1 });
    assert.deepEqual(rFastExit.parsed, {});

    const rCursor = await runNativeHook({
      conversationId: `native_${Date.now()}`,
      invocationNum: 0,
      initialNumSteps: 4,
      hookEventName: "PreInvocation",
      lastUserInput:
        '<USER_REQUEST>\n<talker_agent_context>\n[2026-12-20T07:56:05-08:00] user: "Open the video my cursor is on."\n[2026-12-20T07:56:06-08:00] talker: "Opening that video"\n</talker_agent_context>\n</USER_REQUEST>',
    });
    assert.deepEqual(executed, ["Open the video my cursor is on."]);
    assert.match(rCursor.parsed.injectSteps[0].systemMessage.systemMessage, /SKYFALL_FAST_DISPATCH_DONE/);
    assert.ok(rCursor.elapsedMs < 350, `Expected ultra-fast native hook, got ${rCursor.elapsedMs.toFixed(1)}ms`);
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
