"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const DESKTOP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..");

const { SettingsStore } = require("../src/secrets");
const { BrainClient } = require("../src/brain-client");
const {
  ensureAntigravityPluginInstalled,
  resolveExtensionDir,
  resolveHookExe,
  resolveNativeHostExe,
  resolvePluginSrcDir,
  resolvePythonExe,
  resolveUiaExe,
} = require("../src/runtime-paths");
const { SUPPORTED_CLIENTS, connectClient, disconnectClient, detectClients } = require("../src/client-connect");
const { createConfig } = require("../scripts/builder-config");
const { computeDesktopTopology, normalizeDisplay } = require("../src/displays");
const { resolveSpatialWindow } = require("../src/spatial-windows");
const { NativeMessagingInstaller } = require("../src/native-messaging");
const { EVERYDAY_COMMAND_CORPUS, runBenchmarks } = require("../../scripts/run-ascension-benchmarks");

// ---------------------------------------------------------------------------
// Upgrade 29: Complete Windows Productization
// ---------------------------------------------------------------------------

test("Upgrade 29: Clean installation & upgrade from legacy v3.0/v3.1 preserve user settings, secrets, and force zero-mic audio safety", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p22-settings-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Simulate an existing v3.0 / v3.1 customer's userData directory before upgrading to v3.2.0
  const legacySettings = {
    provider: "gemini:gemini-2.5-pro",
    turboDecision: true,
    mode: "background",
    driveConsent: true,
    customBlockedApps: ["PayrollApp.exe", "VaultClient.exe"],
    cursorSpeed: "deliberate",
    tokenMode: "balanced",
    speakReplies: true, // legacy pre-silence flag that must auto-migrate to false
    liveMode: true,
  };
  fs.writeFileSync(path.join(tmpDir, "skyfall-settings.json"), JSON.stringify(legacySettings, null, 2), "utf8");

  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(`enc:${s}`, "utf8"),
    decryptString: (b) => b.toString("utf8").replace(/^enc:/, ""),
  };

  const store = new SettingsStore(tmpDir, fakeSafeStorage);
  store.setApiKey("gemini", "AIzaSyDummyUpgradeTestKey12345");

  const loaded = store.getAll();
  assert.equal(loaded.provider, "gemini:gemini-2.5-pro", "Existing provider preference preserved");
  assert.equal(loaded.turboDecision, true, "Existing Turbo toggle preserved");
  assert.equal(loaded.driveConsent, true, "Existing Full Control consent preserved");
  assert.deepEqual(loaded.customBlockedApps, ["PayrollApp.exe", "VaultClient.exe"], "Custom Privacy Shield apps preserved");
  assert.equal(loaded.cursorSpeed, "deliberate");
  assert.equal(loaded.tokenMode, "balanced");
  assert.equal(loaded.zeroCloudMode, false, "New v3.2.0 zeroCloudMode defaults cleanly without breaking legacy JSON");
  assert.equal(loaded.speakReplies, false, "Audio silence invariant enforced");
  assert.equal(loaded.stt, "off", "Zero microphone contention invariant enforced");
  assert.equal(loaded.configuredKeys.gemini, true, "Encrypted DPAPI key preserved across reload");

  // Reloading a second time (clean v3.2.0 restart) preserves everything identically
  const storeReloaded = new SettingsStore(tmpDir, fakeSafeStorage);
  assert.equal(storeReloaded.buildBrainKeyEnv().GEMINI_API_KEY, "AIzaSyDummyUpgradeTestKey12345");
  assert.deepEqual(storeReloaded.getAll().customBlockedApps, ["PayrollApp.exe", "VaultClient.exe"]);
});

test("Upgrade 29: Native x64 Windows helpers, embedded/venv Python runtime, Electron NSIS builder config, and Browser Companion v2.5.0 validate cleanly", () => {
  assert.equal(process.platform, "win32", "Windows x64 host validation");
  assert.equal(process.arch, "x64");

  const desktopPkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, "package.json"), "utf8"));
  const pluginPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "plugin", "plugin.json"), "utf8"));
  const extManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "extension", "manifest.json"), "utf8"));

  assert.equal(desktopPkg.version, "3.2.0");
  assert.equal(pluginPkg.version, "3.2.0");
  assert.equal(extManifest.version, "2.5.0");
  assert.ok(extManifest.permissions.includes("nativeMessaging"));

  // Verify all 3 compiled native x64 helpers exist on disk and are non-empty PE binaries ("MZ" header)
  for (const [label, exePath] of [
    ["skyfall-uia.exe", resolveUiaExe()],
    ["skyfall-hook.exe", resolveHookExe()],
    ["skyfall-native-host.exe", resolveNativeHostExe()],
  ]) {
    assert.ok(exePath && fs.existsSync(exePath), `${label} must be compiled on disk (${exePath})`);
    const fd = fs.openSync(exePath, "r");
    const hdr = Buffer.alloc(2);
    fs.readSync(fd, hdr, 0, 2, 0);
    fs.closeSync(fd);
    assert.equal(hdr.toString("ascii"), "MZ", `${label} must be a valid Windows PE executable`);
  }

  // Verify Python runtime imports freefall & freefall.mcp cleanly (cold + warm bounded readiness checks with timing diagnostics)
  const pyExe = resolvePythonExe();
  assert.ok(fs.existsSync(pyExe), `Python runtime must exist at ${pyExe}`);
  const tCold0 = performance.now();
  const pyCold = spawnSync(pyExe, ["-c", "import freefall, freefall.mcp; print('PY_OK')"], {
    cwd: path.join(REPO_ROOT, "brain"),
    encoding: "utf8",
    timeout: 20000,
  });
  const coldMs = Math.round(performance.now() - tCold0);
  assert.equal(pyCold.error, undefined, `Cold freefall.mcp import timed out/errored after ${coldMs}ms: ${pyCold.error && pyCold.error.message}`);
  assert.equal(pyCold.status, 0, `Cold freefall.mcp import failed (${coldMs}ms): ${pyCold.stderr}`);
  assert.match(pyCold.stdout, /PY_OK/);

  const tWarm0 = performance.now();
  const pyWarm = spawnSync(pyExe, ["-c", "import freefall, freefall.mcp; print('PY_WARM_OK')"], {
    cwd: path.join(REPO_ROOT, "brain"),
    encoding: "utf8",
    timeout: 5000,
  });
  const warmMs = Math.round(performance.now() - tWarm0);
  assert.equal(pyWarm.error, undefined, `Warm freefall.mcp import timed out (${warmMs}ms > 5000ms): ${pyWarm.stderr}`);
  assert.equal(pyWarm.status, 0, `Warm freefall.mcp import failed (${warmMs}ms): ${pyWarm.stderr}`);
  assert.match(pyWarm.stdout, /PY_WARM_OK/);

  // Verify Electron NSIS x64 packaging config & extraResources mapping
  const builderCfg = createConfig({});
  assert.equal(builderCfg.appId, "com.skyfall.antigravity");
  assert.equal(builderCfg.forceCodeSigning, false);
  const resourceTargets = builderCfg.extraResources.map((r) => r.to).sort();
  assert.deepEqual(resourceTargets, ["extension", "native", "plugin", "python"]);
  assert.ok(fs.existsSync(resolveExtensionDir()));
  assert.ok(fs.existsSync(resolvePluginSrcDir()));
});

test("Upgrade 29: Standard-user permissions, Browser Companion Native Messaging manifest, Antigravity plugin upgrade, and optional multi-client connectors preserve unrelated user configs", async (t) => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p22-clients-"));
  const tmpAppData = path.join(tmpHome, "AppData", "Roaming");
  t.after(() => fs.rmSync(tmpHome, { recursive: true, force: true }));

  const pyExe = resolvePythonExe();
  const pluginSrcDir = resolvePluginSrcDir();

  // 1. Standard-user Antigravity plugin install & bundled v3.1 -> v3.2 upgrade in temp home
  const firstInstall = ensureAntigravityPluginInstalled({
    homeDir: tmpHome,
    pluginSrcDir,
    pythonExe: pyExe,
    bundled: true,
  });
  assert.equal(firstInstall.ok, true);
  assert.equal(firstInstall.installed, true);
  const installedPluginJson = path.join(tmpHome, ".gemini", "config", "plugins", "skyfall", "plugin.json");
  assert.equal(JSON.parse(fs.readFileSync(installedPluginJson, "utf8")).version, "3.2.0");

  // 2. Preserve optional connections across Claude Code, Cursor, Codex CLI, and Claude Desktop
  assert.deepEqual(SUPPORTED_CLIENTS, ["antigravity", "claude-code", "cursor", "codex", "claude-desktop"]);

  // Seed unrelated MCP servers in Cursor and Claude Code to prove non-destructive merge + clean uninstall
  const cursorMcpPath = path.join(tmpHome, ".cursor", "mcp.json");
  fs.mkdirSync(path.dirname(cursorMcpPath), { recursive: true });
  fs.writeFileSync(cursorMcpPath, JSON.stringify({ mcpServers: { "existing-user-server": { command: "node", args: ["s.js"] } } }), "utf8");

  for (const client of ["claude-code", "cursor", "codex", "claude-desktop"]) {
    const connected = connectClient(client, { homeDir: tmpHome, appDataDir: tmpAppData, pythonExe: pyExe });
    assert.equal(connected.ok, true, `connectClient(${client}) must succeed under standard-user paths`);
  }

  const detected = detectClients({ homeDir: tmpHome, appDataDir: tmpAppData });
  for (const c of detected) {
    assert.equal(c.connected, true, `${c.id} should be detected as connected`);
  }

  const cursorParsed = JSON.parse(fs.readFileSync(cursorMcpPath, "utf8"));
  assert.ok(cursorParsed.mcpServers["existing-user-server"], "Unrelated user MCP server must be preserved");
  assert.ok(cursorParsed.mcpServers["skyfall-desktop"], "skyfall-desktop MCP server must be wired");

  // Clean disconnect removes skyfall-desktop while keeping user's unrelated server intact
  const disc = disconnectClient("cursor", { homeDir: tmpHome, appDataDir: tmpAppData });
  assert.equal(disc.ok, true);
  const cursorAfter = JSON.parse(fs.readFileSync(cursorMcpPath, "utf8"));
  assert.ok(cursorAfter.mcpServers["existing-user-server"]);
  assert.equal(cursorAfter.mcpServers["skyfall-desktop"], undefined);

  // 3. Standard-user Native Messaging Host registration uses HKCU + user-writable hostDir (never HKLM admin elevation)
  const regCalls = [];
  const nm = new NativeMessagingInstaller({
    hostDir: path.join(tmpHome, ".freefall", "native-host"),
    nativeHostExePath: resolveNativeHostExe(),
    extensionDir: resolveExtensionDir(),
    runReg: async (args) => {
      regCalls.push(args);
      return { ok: true };
    },
  });
  const nmInstall = await nm.install({ extensionIds: ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] });
  assert.equal(nmInstall.ok, true);
  assert.equal(nmInstall.runtime, "native-exe");
  assert.ok(regCalls.every((args) => args.some((a) => String(a).startsWith("HKCU\\"))), "Must only write HKCU registry keys");
  const nmStatus = nm.status();
  assert.equal(nmStatus.installed, true);
  assert.equal(nmStatus.runtime, "native-exe");
});

test("Upgrade 29: Mixed-DPI (100% / 125% / 150%), negative coordinates, and rotated multi-monitor spatial operation work cleanly", () => {
  const mixedDisplays = [
    { id: 10, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.0, rotation: 0 },
    { id: 20, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, scaleFactor: 1.25, rotation: 0, isPrimary: true },
    { id: 30, bounds: { x: 2560, y: -240, width: 1080, height: 1920 }, scaleFactor: 1.5, rotation: 90 },
  ].map((d, idx) => normalizeDisplay(d, idx));
  const topo = computeDesktopTopology(mixedDisplays);
  assert.equal(topo.mixedDpi, true);
  assert.equal(topo.hasNegativeCoords, true);
  assert.equal(topo.hasRotatedDisplay, true);
  assert.equal(topo.count, 3);
  assert.equal(mixedDisplays[2].orientation, "portrait");

  const windows = [
    { hwnd: 1, appName: "Terminal", title: "PowerShell", rect: { x: -1600, y: 120, w: 1200, h: 800 } },
    { hwnd: 2, appName: "Code", title: "Skyfall", foreground: true, rect: { x: 200, y: 120, w: 1800, h: 1100 } },
    { hwnd: 3, appName: "Chrome", title: "Docs", rect: { x: 3860, y: 100, w: 960, h: 1400 } },
  ];
  const leftWin = resolveSpatialWindow(windows, { direction: "left", foregroundHwnd: 2 });
  const rightWin = resolveSpatialWindow(windows, { direction: "right", foregroundHwnd: 2 });
  assert.equal(leftWin.ok, true);
  assert.equal(rightWin.ok, true);
  assert.equal(leftWin.target.appName, "Terminal");
  assert.equal(rightWin.target.appName, "Chrome");
});

test("Upgrade 29: BrainClient startBrain + connectSession TCP readiness probe prevents ECONNREFUSED across repeated rapid cycles and packaged app.asar cwd layout", async () => {
  const validPython = new BrainClient().pythonExe;
  for (let cycle = 0; cycle < 3; cycle++) {
    const client =
      cycle === 2
        ? new BrainClient({
            brainDir: "C:\\__nonexistent_packaged__\\resources\\app.asar\\..\\..\\brain",
            pythonExe: validPython,
          })
        : new BrainClient();
    try {
      await client.startBrain({ provider: "fake:demo", decider: "local", stt: "off" });
      const info = await client.connectSession({ mode: "dry-run" });
      assert.equal(client.verified, true, `Brain cycle ${cycle + 1} must verify mutual HMAC owner proof`);
      assert.ok(info && info.session, `Brain cycle ${cycle + 1} must establish session`);
    } finally {
      await client.stop();
    }
  }
});

// ---------------------------------------------------------------------------
// Upgrade 30 & Section 5: Performance & Everyday Capability Benchmark Gates
// ---------------------------------------------------------------------------

test("Upgrade 30: Reproducible benchmark suite meets Section 5 latency gates, 0 deterministic model requests, and >=95% everyday corpus local coverage", async () => {
  assert.ok(EVERYDAY_COMMAND_CORPUS.length >= 60, "Everyday benchmark corpus must publish at least 60 commands");

  const summary = await runBenchmarks({ writeReport: false });

  // Section 5 strict zero-model-request gate on deterministic suite
  assert.equal(summary.resources.skyfallModelRequestsDuringSuite, 0, "Deterministic suite must make 0 Skyfall model requests");
  assert.equal(summary.resources.skyfallDecisionRequestsDuringSuite, 0, "Deterministic suite must make 0 remote decision requests");
  assert.equal(summary.resources.idleGpuCaptureTimers, 0, "Idle capture pump must allocate 0 timers (0% idle GPU)");

  // Section 5 latency gates
  assert.ok(summary.latencies.routing.p95 < 5, `Routing p95 must be < 5 ms (got ${summary.latencies.routing.p95} ms)`);
  assert.equal(summary.latencies.routing.failures, 0);
  assert.ok(summary.latencies.warmBridgeHttp.p50 < 5, `Warm bridge p50 must be < 5 ms (got ${summary.latencies.warmBridgeHttp.p50} ms)`);
  assert.ok(summary.latencies.multiResourceQueue.p50 <= 1, `Queue p50 must be <= 1 ms (got ${summary.latencies.multiResourceQueue.p50} ms)`);
  assert.ok(summary.latencies.browserDomLocal.p50 < 20, `Browser local DOM p50 must be < 20 ms (got ${summary.latencies.browserDomLocal.p50} ms)`);
  assert.ok(summary.latencies.uiaWindowEnum.p50 < 40, `Native UIA window enum p50 must be < 40 ms (got ${summary.latencies.uiaWindowEnum.p50} ms)`);
  assert.ok(summary.latencies.targetRoiCapture.p50 < 60, `Local ROI observation p50 must be < 60 ms (got ${summary.latencies.targetRoiCapture.p50} ms)`);
  assert.ok(summary.latencies.raceFreeCancellation.p95 < 100, `Cancellation p95 must be < 100 ms (got ${summary.latencies.raceFreeCancellation.p95} ms)`);
  assert.ok(summary.latencies.preinvokeHookE2E.p50 < 500, `Hook-to-action p50 must be < 500 ms (got ${summary.latencies.preinvokeHookE2E.p50} ms)`);
  assert.ok(summary.latencies.preinvokeHookE2E.callbacksVerified >= 12, `Hook benchmark must record >=12 real verified bridge callbacks`);

  // Section 5 >= 95% zero-model-request coverage on the published everyday corpus
  assert.ok(
    summary.everydayCorpus.zeroModelRequestCoveragePct >= 95,
    `Everyday corpus zero-model-request coverage must be >= 95% (got ${summary.everydayCorpus.zeroModelRequestCoveragePct}%)`,
  );
});
