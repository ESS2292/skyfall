"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { DesktopBridge } = require("../src/desktop-bridge");
const { MetricsTracker } = require("../src/metrics");
const { NativeMessagingInstaller, discoverLocalExtensionIds } = require("../src/native-messaging");
const { UiaClient } = require("../src/uia-client");
const { ScreenWatcher } = require("../src/watcher");

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function generateTestTextJpegBase64(text) {
  const ps = `
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 640, 180
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.Clear([System.Drawing.Color]::White)
$font = New-Object System.Drawing.Font('Segoe UI', 28, [System.Drawing.FontStyle]::Bold)
$g.DrawString('${text.replace(/'/g, "''")}', $font, [System.Drawing.Brushes]::Black, 32, 60)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg)
[Convert]::ToBase64String($ms.ToArray())
$g.Dispose(); $bmp.Dispose(); $ms.Dispose()
`;
  return execFileSync("powershell.exe", ["-NoProfile", "-Command", ps], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
  }).trim();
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

test("native skyfall-uia.exe v3.0 supports WinRT OCR Lane 1.5 with exact text matching", async () => {
  const client = new UiaClient();
  try {
    const ping = await client.ping();
    assert.equal(ping.ok, true);
    assert.equal(ping.version, "3.0");
    assert.equal(typeof ping.ocrAvailable, "boolean");

    if (ping.ocrAvailable) {
      const jpegBase64 = generateTestTextJpegBase64("Approve Deploy Now");
      const res = await client.ocr({
        jpegBase64,
        query: "approve deploy",
        originX: 0,
        originY: 0,
        screenWidth: 1920,
        screenHeight: 540,
      });
      assert.equal(res.ok, true);
      assert.ok(Array.isArray(res.matches) && res.matches.length >= 1, "expected OCR match");
      assert.ok(res.matches[0].score >= 85, `expected high score, got ${res.matches[0].score}`);
      assert.ok(res.matches[0].cx > 0 && res.matches[0].cy > 0);
    }
  } finally {
    client.close();
  }
});

test("MetricsTracker counts Lane 1.5 OCR as a 0-token local lane", () => {
  const tracker = new MetricsTracker();
  const entry = tracker.record({ lane: "L1.5", action: 'ocr "Deploy"', ok: true, elapsedMs: 28, detail: "1 match" });
  assert.equal(entry.lane, "L1.5");
  assert.equal(entry.tokens, 0);
  const snap = tracker.snapshot();
  assert.equal(snap.laneCounts["L1.5"], 1);
  assert.equal(snap.tokensUsed, 0);
  assert.equal(snap.zeroTokenPct, 100);
});

test("ScreenWatcher triggers tab_text, ocr_text, visual_change, respects shield, and keeps 0 idle timers", async () => {
  let shielded = true;
  const triggered = [];
  const ranCommands = [];
  let tabText = "Building preview...";
  let ocrText = "Waiting";
  let shotSeq = 0;

  const watcher = new ScreenWatcher({
    isShielded: () => shielded,
    readBrowserTab: async () => ({ ok: true, title: "Vercel", text: tabText }),
    captureScreenshot: async () => {
      shotSeq++;
      const buf = Buffer.alloc(128, shotSeq === 1 ? 10 : 220);
      return { ok: true, shielded: false, jpegBase64: buf.toString("base64") };
    },
    runOcr: async () => ({
      ok: true,
      text: ocrText,
      matches: ocrText.includes("Ready") ? [{ text: "Ready", score: 100, cx: 400, cy: 300 }] : [],
    }),
    onTrigger: (evt) => triggered.push(evt),
    onRunCommand: async (cmd) => ranCommands.push(cmd),
  });

  try {
    // 1. Privacy Shield fail-closed skips tick cleanly
    const wTab = watcher.startWatch({
      name: "deploy-watch",
      mode: "tab_text",
      matchText: "Deployment Ready",
      tabQuery: "vercel",
      intervalMs: 60000,
      onTriggerCommand: "switch to chrome",
      once: true,
    });
    const skipped = await watcher.tickWatch(wTab.id);
    assert.equal(skipped.skipped, "shielded");

    // 2. Unshielded miss then hit auto-stops (`once: true`) and runs command
    shielded = false;
    const miss = await watcher.tickWatch(wTab.id);
    assert.equal(miss.triggered, false);
    assert.equal(watcher.stats().activeCount, 1);

    tabText = "Status: Deployment Ready in 12s";
    const hit = await watcher.tickWatch(wTab.id);
    assert.equal(hit.triggered, true);
    assert.equal(watcher.stats().activeCount, 0);
    assert.equal(triggered.length, 1);
    assert.deepEqual(ranCommands, ["switch to chrome"]);

    // 3. OCR text watch
    const wOcr = watcher.startWatch({
      name: "ocr-ready",
      mode: "ocr_text",
      matchText: "Ready",
      intervalMs: 60000,
      once: true,
    });
    ocrText = "System Ready";
    const ocrHit = await watcher.tickWatch(wOcr.id);
    assert.equal(ocrHit.triggered, true);
    assert.equal(watcher.stats().activeCount, 0);

    // 4. Visual change watch captures baseline then triggers on delta
    shotSeq = 0;
    const wVis = watcher.startWatch({
      name: "vis-delta",
      mode: "visual_change",
      intervalMs: 60000,
      once: true,
    });
    const baseTick = await watcher.tickWatch(wVis.id);
    assert.equal(baseTick.triggered, false);
    const deltaTick = await watcher.tickWatch(wVis.id);
    assert.equal(deltaTick.triggered, true);
    assert.equal(watcher.stats().activeCount, 0);
  } finally {
    watcher.stopAll();
    assert.equal(watcher.stats().activeCount, 0);
  }
});

test("NativeMessagingInstaller registers HKCU browsers and native-host.js speaks 4-byte LE stdio frames", async () => {
  const tmp = makeTempDir("skyfall-nm-");
  try {
    const extDir = path.join(tmp, "extension");
    fs.mkdirSync(extDir, { recursive: true });

    // Simulate Chromium Secure Preferences with an unpacked Skyfall extension
    const fakeHome = path.join(tmp, "home");
    const chromePrefDir = path.join(fakeHome, "AppData", "Local", "Google", "Chrome", "User Data", "Default");
    fs.mkdirSync(chromePrefDir, { recursive: true });
    const fakeId = "abcdefghijklmnopabcdefghijklmnop";
    fs.writeFileSync(
      path.join(chromePrefDir, "Secure Preferences"),
      JSON.stringify({ extensions: { settings: { [fakeId]: { path: extDir } } } }),
      "utf8"
    );

    const discovered = discoverLocalExtensionIds({ homeDir: fakeHome, extensionDir: extDir });
    assert.deepEqual(discovered, [fakeId]);

    const regCalls = [];
    const hostDir = path.join(tmp, "native-host");
    const hostScript = path.resolve(__dirname, "..", "..", "extension", "native-host.js");
    const installer = new NativeMessagingInstaller({
      hostDir,
      hostScriptPath: hostScript,
      extensionDir: extDir,
      nodePath: process.execPath,
      runReg: async (args) => {
        regCalls.push(args);
        return { ok: true };
      },
    });

    const installRes = await installer.install({ extensionIds: [fakeId] });
    assert.equal(installRes.ok, true);
    assert.equal(regCalls.length, 3, "should register Chrome, Edge, and Brave in HKCU");
    assert.ok(regCalls.every((args) => args[1].startsWith("HKCU\\")));
    assert.equal(fs.existsSync(installRes.manifestPath), true);
    assert.equal(fs.existsSync(installRes.launcherPath), true);

    const manifest = JSON.parse(fs.readFileSync(installRes.manifestPath, "utf8"));
    assert.equal(manifest.name, "com.skyfall.bridge");
    assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${fakeId}/`]);

    // Test real Chrome Native Messaging stdio framing against extension/native-host.js
    const fakeBridgeFile = path.join(tmp, "skyfall-ext-bridge.json");
    const fakeToken = "a".repeat(64);
    fs.writeFileSync(fakeBridgeFile, JSON.stringify({ port: 56213, token: fakeToken }), "utf8");

    const nativeReply = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [hostScript], {
        env: { ...process.env, SKYFALL_EXT_BRIDGE_FILE: fakeBridgeFile },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = Buffer.alloc(0);
      child.stdout.on("data", (chunk) => {
        out = Buffer.concat([out, chunk]);
        if (out.length >= 4) {
          const len = out.readUInt32LE(0);
          if (out.length >= 4 + len) {
            const msg = JSON.parse(out.subarray(4, 4 + len).toString("utf8"));
            child.kill();
            resolve(msg);
          }
        }
      });
      child.on("error", reject);
      const reqBuf = Buffer.from(JSON.stringify({ type: "get_pair" }), "utf8");
      const hdr = Buffer.alloc(4);
      hdr.writeUInt32LE(reqBuf.length, 0);
      child.stdin.write(Buffer.concat([hdr, reqBuf]));
    });

    assert.equal(nativeReply.ok, true);
    assert.equal(nativeReply.port, 56213);
    assert.equal(nativeReply.token, fakeToken);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("DesktopBridge exposes Bearer-protected /v1/ocr, /v1/watcher, and /v1/native-host routes", async () => {
  const tmp = makeTempDir("skyfall-bridge6-");
  const bridge = new DesktopBridge({
    bridgeFile: path.join(tmp, "bridge.json"),
    onOcr: async (b) => ({ ok: true, lane: "L1.5", query: b.query || "", matches: [] }),
    onWatcher: async (b) => ({ ok: true, action: b.action || "list", watches: [] }),
    onNativeHost: async (b) => ({ ok: true, action: b.action || "status", installed: true }),
  });
  try {
    const { port } = await bridge.start();
    const unauth = await httpJson(port, "POST", "/v1/ocr", { body: { query: "test" } });
    assert.equal(unauth.status, 401);

    const ocrRes = await httpJson(port, "POST", "/v1/ocr", { token: bridge.token, body: { query: "Save" } });
    assert.equal(ocrRes.status, 200);
    assert.equal(ocrRes.body.lane, "L1.5");
    assert.equal(ocrRes.body.query, "Save");

    const watchRes = await httpJson(port, "POST", "/v1/watcher", {
      token: bridge.token,
      body: { action: "start", mode: "tab_text", matchText: "Done" },
    });
    assert.equal(watchRes.status, 200);
    assert.equal(watchRes.body.action, "start");

    const nmRes = await httpJson(port, "GET", "/v1/native-host", { token: bridge.token });
    assert.equal(nmRes.status, 200);
    assert.equal(nmRes.body.installed, true);
  } finally {
    await bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
