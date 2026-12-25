"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const subscriptions = require("../src/subscriptions");
const { classifyCommand } = require("../src/router");
const { TARGET_INDEPENDENT_KINDS, routeRequiresTargetBinding } = require("../src/destination-binding");

const MAIN_JS_PATH = path.resolve(__dirname, "../src/main.js");
const BAR_HTML_PATH = path.resolve(__dirname, "../ui/bar.html");
const BAR_JS_PATH = path.resolve(__dirname, "../ui/bar.js");
const BAR_CSS_PATH = path.resolve(__dirname, "../ui/bar.css");
const PANEL_HTML_SRC = path.resolve(__dirname, "../../brain/src/freefall/mcp/ui/src/template.html");
const PANEL_JS_SRC = path.resolve(__dirname, "../../brain/src/freefall/mcp/ui/src/app.js");

test("1. findAntigravityAppBin finds Antigravity.exe GUI app and never returns agy CLI", (t) => {
  assert.equal(
    typeof subscriptions.findAntigravityAppBin,
    "function",
    "subscriptions.js must export findAntigravityAppBin"
  );
  assert.equal(
    typeof subscriptions.launchAntigravityApp,
    "function",
    "subscriptions.js must export launchAntigravityApp"
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-agy-app-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const cliDir = path.join(tmp, "agy", "bin");
  fs.mkdirSync(cliDir, { recursive: true });
  const cliPath = path.join(cliDir, "agy.exe");
  fs.writeFileSync(cliPath, "cli-stub");

  // With only CLI present, findAntigravityAppBin must NOT return agy.exe
  const onlyCli = subscriptions.findAntigravityAppBin({ LOCALAPPDATA: tmp, PATH: cliDir }, tmp);
  assert.equal(onlyCli, null, "Must never return agy.exe CLI as the Antigravity Desktop App");

  // With Antigravity.exe installed under %LOCALAPPDATA%/Programs/antigravity/Antigravity.exe, it returns it
  const appDir = path.join(tmp, "Programs", "antigravity");
  fs.mkdirSync(appDir, { recursive: true });
  const appExe = path.join(appDir, "Antigravity.exe");
  fs.writeFileSync(appExe, "gui-stub");

  const found = subscriptions.findAntigravityAppBin({ LOCALAPPDATA: tmp, PATH: cliDir }, tmp);
  assert.equal(found, appExe);

  // launchAntigravityApp spawns Antigravity.exe directly as detached GUI (never cmd.exe / powershell.exe)
  const spawned = [];
  let unrefCalled = false;
  const res = subscriptions.launchAntigravityApp(appExe, {
    spawn: (cmd, args, opts) => {
      spawned.push({ cmd, args, opts });
      return {
        pid: 4242,
        unref() {
          unrefCalled = true;
        },
      };
    },
  });
  assert.equal(res.ok, true);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].cmd, appExe);
  assert.deepEqual(spawned[0].args, []);
  assert.equal(spawned[0].opts.detached, true);
  assert.equal(unrefCalled, true);
});

test("2. Voice Mode routing focuses or launches Antigravity Desktop App and NEVER opens Antigravity CLI", async () => {
  const mainSrc = fs.readFileSync(MAIN_JS_PATH, "utf8");
  assert.equal(
    /Opened Antigravity CLI/i.test(mainSrc),
    false,
    "main.js must never open or report Antigravity CLI for Voice Mode"
  );

  const { routeVoiceToAntigravityApp } = subscriptions;
  assert.equal(
    typeof routeVoiceToAntigravityApp,
    "function",
    "subscriptions.js must export routeVoiceToAntigravityApp helper used by main.js"
  );

  // Case A: Existing Antigravity Desktop App window is open -> focuses it directly without spawning anything
  let launchCount = 0;
  let psCount = 0;
  const resFocus = await routeVoiceToAntigravityApp({
    selfPid: 100,
    focusApp: async ({ query }) => {
      assert.equal(query, "Antigravity");
      return { ok: true, hwnd: 77, appName: "Antigravity", foregroundVerified: true };
    },
    findAntigravityAppBin: () => "C:\\Fake\\Antigravity.exe",
    launchAntigravityApp: () => {
      launchCount++;
      return { ok: true };
    },
    openVisiblePowerShell: () => {
      psCount++;
    },
  });
  assert.equal(resFocus.ok, true);
  assert.equal(resFocus.routedToAntigravity, true);
  assert.equal(resFocus.target, "antigravity_app");
  assert.equal(resFocus.launched, false);
  assert.equal(launchCount, 0);
  assert.equal(psCount, 0);
  assert.equal(/CLI/i.test(resFocus.message), false);

  // Case B: Antigravity window not currently open -> launches Antigravity.exe GUI app and focuses it (0 CLI calls)
  let focusCalls = 0;
  const launchedApps = [];
  const resLaunch = await routeVoiceToAntigravityApp({
    selfPid: 100,
    sleepMs: 5,
    focusApp: async () => {
      focusCalls++;
      if (focusCalls >= 2) {
        return { ok: true, hwnd: 88, appName: "Antigravity", foregroundVerified: true };
      }
      return { ok: false, error: "window_not_found" };
    },
    findAntigravityAppBin: () => "C:\\Programs\\antigravity\\Antigravity.exe",
    launchAntigravityApp: (exe) => {
      launchedApps.push(exe);
      return { ok: true, pid: 9001 };
    },
    openVisiblePowerShell: () => {
      psCount++;
    },
  });
  assert.equal(resLaunch.ok, true);
  assert.equal(resLaunch.routedToAntigravity, true);
  assert.equal(resLaunch.target, "antigravity_app");
  assert.equal(resLaunch.launched, true);
  assert.deepEqual(launchedApps, ["C:\\Programs\\antigravity\\Antigravity.exe"]);
  assert.equal(psCount, 0);
  assert.equal(/CLI/i.test(resLaunch.message), false);

  // Case C: Even when Antigravity.exe is absent and agy.exe CLI exists, NEVER open PowerShell / agy CLI!
  let openedProtocol = null;
  const resProtocol = await routeVoiceToAntigravityApp({
    selfPid: 100,
    sleepMs: 5,
    focusApp: async () => ({ ok: false, error: "window_not_found" }),
    findAntigravityAppBin: () => null,
    openExternal: async (url) => {
      openedProtocol = url;
    },
    openVisiblePowerShell: () => {
      psCount++;
    },
  });
  assert.equal(resProtocol.ok, true);
  assert.equal(resProtocol.target, "antigravity_app");
  assert.equal(openedProtocol, "antigravity://");
  assert.equal(psCount, 0);
  assert.equal(/CLI/i.test(resProtocol.message), false);
});

test("3. Voice Mode text commands route deterministically at L0 to Antigravity App (target-independent)", () => {
  for (const phrase of [
    "voice mode",
    "connect to voice mode",
    "open voice mode",
    "start voice mode",
    "antigravity voice",
  ]) {
    const r = classifyCommand(phrase);
    assert.ok(r, `Expected L0 route for "${phrase}"`);
    assert.equal(r.lane, "L0");
    assert.equal(r.kind, "route_antigravity_voice");
    assert.equal(TARGET_INDEPENDENT_KINDS.has(r.kind), true);
    assert.equal(routeRequiresTargetBinding(r), false);
  }
});

test("4. Electron screen capture permissions actively allow display-capture, videoCapture, media video, and setDisplayMediaRequestHandler while blocking audio", async () => {
  const { configureScreenCapturePermissions } = require("../src/screen-capture-permissions");
  assert.equal(typeof configureScreenCapturePermissions, "function");

  let checkHandler = null;
  let requestHandler = null;
  let displayMediaHandler = null;
  const fakeSession = {
    setPermissionCheckHandler(fn) {
      checkHandler = fn;
    },
    setPermissionRequestHandler(fn) {
      requestHandler = fn;
    },
    setDisplayMediaRequestHandler(fn, opts) {
      displayMediaHandler = { fn, opts };
    },
  };

  const fakeSources = [
    { id: "screen:1:0", name: "Screen 1", display_id: "101" },
    { id: "screen:2:0", name: "Screen 2", display_id: "202" },
  ];

  configureScreenCapturePermissions(fakeSession, {
    getSources: async () => fakeSources,
    getActiveDisplayId: () => "202",
  });

  assert.equal(typeof checkHandler, "function");
  assert.equal(typeof requestHandler, "function");
  assert.ok(displayMediaHandler && typeof displayMediaHandler.fn === "function");

  // Active screen/video capture checks MUST return true (including Electron 45 display-capture & media with undefined mediaType)
  assert.equal(checkHandler(null, "display-capture", "", {}), true);
  assert.equal(checkHandler(null, "videoCapture", "", {}), true);
  assert.equal(checkHandler(null, "window-management", "", {}), true);
  assert.equal(checkHandler(null, "media", "", {}), true);
  assert.equal(checkHandler(null, "media", "", { mediaType: "video" }), true);

  // Audio / microphone checks MUST remain strictly false
  assert.equal(checkHandler(null, "audioCapture", "", {}), false);
  assert.equal(checkHandler(null, "speaker-selection", "", {}), false);
  assert.equal(checkHandler(null, "media", "", { mediaType: "audio" }), false);

  // Permission requests: display-capture & video allowed, audio denied
  const reqDecision = (perm, details) => {
    let out = null;
    requestHandler(null, perm, (allow) => {
      out = allow;
    }, details);
    return out;
  };
  assert.equal(reqDecision("display-capture", {}), true);
  assert.equal(reqDecision("videoCapture", {}), true);
  assert.equal(reqDecision("media", {}), true);
  assert.equal(reqDecision("media", { mediaTypes: ["video"] }), true);
  assert.equal(reqDecision("media", { mediaTypes: ["video", "audio"] }), false);
  assert.equal(reqDecision("media", { mediaTypes: ["audio"] }), false);
  assert.equal(reqDecision("audioCapture", {}), false);

  // DisplayMediaRequestHandler actively grants the active display's video stream with zero audio
  let grantedStream = null;
  await displayMediaHandler.fn({ videoRequested: true, audioRequested: false }, (streams) => {
    grantedStream = streams;
  });
  assert.ok(grantedStream && grantedStream.video, "Expected active video screen source to be granted");
  assert.equal(grantedStream.video.id, "screen:2:0");
  assert.equal(grantedStream.audio, undefined);
});

test("5. Desktop Skyfall card and Antigravity MCP card both implement auto-minimize when connected to Antigravity with an Unminimize button", () => {
  const barHtml = fs.readFileSync(BAR_HTML_PATH, "utf8");
  const barJs = fs.readFileSync(BAR_JS_PATH, "utf8");
  const barCss = fs.readFileSync(BAR_CSS_PATH, "utf8");

  assert.match(barHtml, /id="toggle-minimize-btn"/, "bar.html must include #toggle-minimize-btn");
  assert.match(barHtml, /Unminimize/i, "bar.html must provide an Unminimize control");
  assert.match(barCss, /\.shell\.card-minimized\b/, "bar.css must style .shell.card-minimized compact pill state");
  assert.match(barJs, /setCardMinimized/, "bar.js must implement setCardMinimized");
  assert.match(barJs, /syncAutoMinimizeForAntigravity/, "bar.js must auto-minimize when connected to Antigravity");

  const panelHtml = fs.readFileSync(PANEL_HTML_SRC, "utf8");
  const panelJs = fs.readFileSync(PANEL_JS_SRC, "utf8");
  assert.match(panelHtml, /id="btn-toggle-minimize"/, "MCP panel template.html must include #btn-toggle-minimize");
  assert.match(panelHtml, /Unminimize/i, "MCP panel template.html must include Unminimize label");
  assert.match(panelJs, /setPanelMinimized/, "MCP panel app.js must implement setPanelMinimized");
});
