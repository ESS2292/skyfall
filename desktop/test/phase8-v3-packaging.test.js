"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { DesktopBridge } = require("../src/desktop-bridge");
const { checkLatestRelease, cleanStaleBridgeFiles, compareSemver, runDoctorDiagnostics } = require("../src/doctor");
const { NativeMessagingInstaller } = require("../src/native-messaging");
const {
  ensureAntigravityPluginInstalled,
  resolveNativeHostExe,
  resolvePythonExe,
  resolveUiaExe,
} = require("../src/runtime-paths");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function httpJson(port, method, route, token) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path: route, method, headers: { Authorization: `Bearer ${token}` } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

test("v3.0 #1: zero-dependency skyfall-native-host.exe speaks Chromium 4-byte LE stdio frames", async () => {
  const exe = resolveNativeHostExe();
  assert.ok(exe && fs.existsSync(exe), "expected compiled native/skyfall-native-host/skyfall-native-host.exe");

  const tmp = makeTempDir("skyfall-nh-exe-");
  try {
    const fakeBridge = path.join(tmp, "skyfall-ext-bridge.json");
    const fakeToken = "b".repeat(64);
    fs.writeFileSync(fakeBridge, JSON.stringify({ port: 56213, token: fakeToken }), "utf8");

    const reply = await new Promise((resolve, reject) => {
      const child = spawn(exe, [], {
        env: { ...process.env, SKYFALL_EXT_BRIDGE_FILE: fakeBridge },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let buf = Buffer.alloc(0);
      child.stdout.on("data", (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= 4) {
          const len = buf.readUInt32LE(0);
          if (buf.length >= 4 + len) {
            const parsed = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
            child.kill();
            resolve(parsed);
          }
        }
      });
      child.on("error", reject);
      const req = Buffer.from(JSON.stringify({ type: "get_pair" }), "utf8");
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32LE(req.length, 0);
      child.stdin.write(Buffer.concat([hdr, req]));
    });

    assert.equal(reply.ok, true);
    assert.equal(reply.runtime, "native-exe");
    assert.equal(reply.port, 56213);
    assert.equal(reply.token, fakeToken);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v3.0 #2: NativeMessagingInstaller prefers zero-dependency .exe & supports store extension IDs", async () => {
  const tmp = makeTempDir("skyfall-nm-exe-");
  const prevStore = process.env.SKYFALL_STORE_EXTENSION_ID;
  try {
    const fakeExe = path.join(tmp, "skyfall-native-host.exe");
    fs.writeFileSync(fakeExe, "MZ", "utf8");
    const storeId = "ponmlkjihgfedcbaponmlkjihgfedcba";
    process.env.SKYFALL_STORE_EXTENSION_ID = storeId;

    const installer = new NativeMessagingInstaller({
      hostDir: path.join(tmp, "host"),
      nativeHostExePath: fakeExe,
      extensionDir: path.join(tmp, "empty-ext"),
      runReg: async () => ({ ok: true }),
    });
    const res = await installer.install();
    assert.equal(res.ok, true);
    assert.equal(res.runtime, "native-exe");
    assert.equal(res.launcherPath, fakeExe);
    assert.ok(res.extensionIds.includes(storeId));

    const st = installer.status();
    assert.equal(st.installed, true);
    assert.equal(st.runtime, "native-exe");
  } finally {
    if (prevStore === undefined) delete process.env.SKYFALL_STORE_EXTENSION_ID;
    else process.env.SKYFALL_STORE_EXTENSION_ID = prevStore;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v3.0 #3: runtime-paths resolves packaged resourcesPath and auto-wires Antigravity plugin", () => {
  const tmp = makeTempDir("skyfall-pack-");
  try {
    const fakeRes = path.join(tmp, "resources");
    fs.mkdirSync(path.join(fakeRes, "native"), { recursive: true });
    fs.mkdirSync(path.join(fakeRes, "python"), { recursive: true });
    fs.writeFileSync(path.join(fakeRes, "native", "skyfall-uia.exe"), "MZ");
    fs.writeFileSync(path.join(fakeRes, "native", "skyfall-native-host.exe"), "MZ");
    const bundledPy = path.join(fakeRes, "python", "python.exe");
    fs.writeFileSync(bundledPy, "MZ");

    assert.equal(resolveUiaExe({ resourcesPath: fakeRes }), path.join(fakeRes, "native", "skyfall-uia.exe"));
    assert.equal(resolveNativeHostExe({ resourcesPath: fakeRes }), path.join(fakeRes, "native", "skyfall-native-host.exe"));
    assert.equal(resolvePythonExe({ resourcesPath: fakeRes }), bundledPy);

    // Auto-install plugin into a clean fake HOME directory wired to bundledPy
    const fakeHome = path.join(tmp, "home");
    const pluginSrc = path.resolve(__dirname, "..", "..", "plugin");
    const inst = ensureAntigravityPluginInstalled({
      homeDir: fakeHome,
      pluginSrcDir: pluginSrc,
      pythonExe: bundledPy,
    });
    assert.equal(inst.ok, true);
    assert.equal(inst.installed, true);

    const mcp = JSON.parse(
      fs.readFileSync(path.join(fakeHome, ".gemini", "config", "plugins", "skyfall", "mcp_config.json"), "utf8")
    );
    assert.equal(mcp.mcpServers["skyfall-desktop"].command, bundledPy);

    // Second call is idempotent and does not overwrite
    const second = ensureAntigravityPluginInstalled({
      homeDir: fakeHome,
      pluginSrcDir: pluginSrc,
      pythonExe: bundledPy,
    });
    assert.equal(second.alreadyConfigured, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v3.0 #4: Skyfall Doctor cleans dead-PID stale bridges, scores health, and checks latest release safely", async () => {
  const tmp = makeTempDir("skyfall-doc-");
  try {
    fs.writeFileSync(path.join(tmp, "skyfall-desktop-bridge.json"), JSON.stringify({ pid: 999999, port: 12345 }));
    fs.writeFileSync(path.join(tmp, "control-8765.json"), JSON.stringify({ pid: process.pid, port: 8765 }));

    const clean = cleanStaleBridgeFiles({
      freefallDir: tmp,
      currentPid: process.pid,
      isPidAlive: (pid) => pid === process.pid,
    });
    assert.deepEqual(clean.removed, ["skyfall-desktop-bridge.json"]);
    assert.equal(fs.existsSync(path.join(tmp, "control-8765.json")), true);

    const report = await runDoctorDiagnostics({
      uiaPing: { ok: true, version: "3.0", ocrAvailable: true },
      pythonExe: process.execPath,
      uiaExe: resolveUiaExe(),
      nativeHostExe: resolveNativeHostExe(),
      nativeMessagingStatus: { installed: true, allowedOriginsCount: 1 },
      extensionStatus: { connected: true, browser: "chrome", tabsCount: 6 },
      brainConnected: true,
      displays: [{ id: 1 }, { id: 2 }, { id: 3 }],
      shield: { shieldEnabled: true, paused: false },
      scope: { readOnly: false },
      auditStats: { persistedCount: 12 },
      capturePumpStats: { running: false },
    });
    assert.equal(report.ok, true);
    assert.equal(report.score, 100);
    assert.equal(report.passed, report.total);
    assert.equal(report.recommendations.length, 0);

    assert.ok(compareSemver("3.1.0", "3.0.0") > 0);
    assert.equal(compareSemver("v3.0.0", "3.0.0"), 0);

    const upd = await checkLatestRelease({
      currentVersion: "3.0.0",
      fetchLatest: async () => ({ tag_name: "v3.1.0", html_url: "https://github.com/ESS2292/skyfall/releases/tag/v3.1.0" }),
    });
    assert.equal(upd.ok, true);
    assert.equal(upd.updateAvailable, true);
    assert.equal(upd.latestVersion, "3.1.0");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("v3.0 #5: DesktopBridge serves /v1/doctor & /v1/update-check even in Read-Only Scope", async () => {
  const tmp = makeTempDir("skyfall-doc-bridge-");
  const bridge = new DesktopBridge({
    bridgeFile: path.join(tmp, "bridge.json"),
    onGetScope: async () => ({ ok: true, readOnly: true }),
    onDoctor: async () => ({ ok: true, score: 100, checks: [] }),
    onUpdateCheck: async () => ({ ok: true, currentVersion: "3.0.0", updateAvailable: false }),
  });
  try {
    const { port } = await bridge.start();
    const doc = await httpJson(port, "GET", "/v1/doctor", bridge.token);
    assert.equal(doc.status, 200);
    assert.equal(doc.body.score, 100);

    const upd = await httpJson(port, "GET", "/v1/update-check", bridge.token);
    assert.equal(upd.status, 200);
    assert.equal(upd.body.currentVersion, "3.0.0");
  } finally {
    await bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
