"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { DesktopBridge } = require("../src/desktop-bridge");

function requestJson(method, port, urlPath, body, token) {
  return new Promise((resolve, reject) => {
    const isPost = method === "POST";
    const raw = isPost ? JSON.stringify(body || {}) : null;
    const headers = {};
    if (isPost) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(raw);
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ hostname: "127.0.0.1", port, path: urlPath, method, headers }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, json: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, raw: data });
        }
      });
    });
    req.on("error", reject);
    if (raw) req.write(raw);
    req.end();
  });
}

function postJson(port, urlPath, body, token) {
  return requestJson("POST", port, urlPath, body, token);
}

function getJson(port, urlPath, token) {
  return requestJson("GET", port, urlPath, null, token);
}

describe("Skyfall Desktop Loopback Bridge (Antigravity MCP Integration)", () => {
  it("enforces Bearer token auth, routes /v1/do and /v1/status, and cleans up endpoint file", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-bridge-"));
    const bridgeFile = path.join(tmpDir, "skyfall-desktop-bridge.json");
    const calls = [];
    const bridge = new DesktopBridge({
      bridgeFile,
      onStatus: () => ({ running: true, mode: "background", provider: "gemini-sub:auto" }),
      onDo: ({ command, mode }) => {
        calls.push({ command, mode });
        return { ok: true, lane: "L0", reply: `Executed ${command}` };
      },
      onStop: () => ({ ok: true, stopped: true }),
    });

    try {
      const { port } = await bridge.start();
      assert.ok(port > 0);
      assert.equal(fs.existsSync(bridgeFile), true);

      bridge.setBrainPort(51234);
      const meta = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
      assert.equal(meta.port, port);
      assert.equal(meta.brainPort, 51234);
      assert.equal(meta.pid, process.pid);
      assert.equal(typeof meta.token, "string");
      assert.equal(meta.token.length, 64);

      // Unauthenticated & wrong token must be rejected 401
      const unauth = await postJson(port, "/v1/status", {}, null);
      assert.equal(unauth.status, 401);
      const wrong = await postJson(port, "/v1/status", {}, "0".repeat(64));
      assert.equal(wrong.status, 401);

      // Authenticated status & do succeed
      const st = await postJson(port, "/v1/status", {}, meta.token);
      assert.equal(st.status, 200);
      assert.equal(st.json.running, true);
      assert.equal(st.json.provider, "gemini-sub:auto");

      const act = await postJson(port, "/v1/do", { command: "open spotify", mode: "background" }, meta.token);
      assert.equal(act.status, 200);
      assert.equal(act.json.ok, true);
      assert.equal(act.json.lane, "L0");
      assert.deepEqual(calls, [{ command: "open spotify", mode: "background" }]);

      const stopped = await postJson(port, "/v1/stop", {}, meta.token);
      assert.equal(stopped.status, 200);
      assert.equal(stopped.json.stopped, true);
    } finally {
      await bridge.close();
      assert.equal(fs.existsSync(bridgeFile), false);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("supports all expanded GET/POST Antigravity Control Panel endpoints with strict auth & validation", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-bridge-v2-"));
    const bridgeFile = path.join(tmpDir, "skyfall-desktop-bridge.json");
    let shieldPaused = false;
    const closeCalls = [];
    const selectCalls = [];
    const doCalls = [];

    const bridge = new DesktopBridge({
      bridgeFile,
      onStatus: () => ({
        running: true,
        voiceSilenced: true,
        micCaptureEnabled: false,
        mode: "background",
        provider: "agy:gemini-4-hydrogen-low",
        planLabel: "Gemini Plan · Hydrogen",
        displaysCount: 2,
        shield: { shielded: shieldPaused, paused: shieldPaused, autoShielded: false, shieldEnabled: true, reason: shieldPaused ? "Paused" : null },
        activeApp: "chrome",
        driveConsent: true,
        connected: true,
        brainPort: 51234,
      }),
      onWindows: () => ({
        ok: true,
        openWindows: [{ hwnd: 101, appName: "chrome", title: "Gmail" }],
        topControls: [{ n: 1, role: "button", title: "Compose", enabled: true }],
        browserTabs: [{ hwnd: 101, browser: "chrome", index: 1, title: "Gmail", selected: true }],
      }),
      onTabs: ({ browser }) => ({
        ok: true,
        tabs: [
          { hwnd: 101, browser: browser || "chrome", index: 1, title: "Gmail", selected: true },
          { hwnd: 101, browser: browser || "chrome", index: 2, title: "Instagram", selected: false },
        ],
        count: 2,
        elapsedMs: 18,
      }),
      onCloseTabs: (opts) => {
        closeCalls.push(opts);
        return {
          ok: true,
          closedCount: 1,
          closedTitles: ["Instagram"],
          remainingTabs: [{ hwnd: 101, browser: "chrome", index: 1, title: "Gmail", selected: true }],
          elapsedMs: 42,
        };
      },
      onSelectTab: (opts) => {
        selectCalls.push(opts);
        return {
          ok: true,
          tab: { hwnd: 101, browser: "chrome", index: opts.index || 1, title: "Gmail", selected: true },
          elapsedMs: 21,
        };
      },
      onDo: (opts) => {
        doCalls.push(opts);
        return { ok: true, lane: "L0", mode: opts.mode || "drive", reply: "Done", elapsedMs: 12 };
      },
      onSetMode: (mode) => ({ ok: true, mode }),
      onStop: () => ({ ok: true, stopped: true, released: [] }),
      onScreenshot: () =>
        shieldPaused
          ? { ok: true, shielded: true, reason: "Paused", jpegBase64: null, dataUrl: null, width: 0, height: 0 }
          : { ok: true, shielded: false, reason: null, jpegBase64: "/9j/test", dataUrl: "data:image/jpeg;base64,/9j/test", width: 1280, height: 720, activeApp: "chrome" },
      onGetShield: () => ({ ok: true, paused: shieldPaused, shielded: shieldPaused, autoShielded: false, shieldEnabled: true, reason: shieldPaused ? "Paused" : null }),
      onSetShield: ({ paused }) => {
        shieldPaused = typeof paused === "boolean" ? paused : !shieldPaused;
        return { ok: true, paused: shieldPaused, shielded: shieldPaused, autoShielded: false, shieldEnabled: true, reason: shieldPaused ? "Paused" : null };
      },
      onActivity: ({ limit }) => ({
        ok: true,
        totalActions: 3,
        zeroTokenPct: 100,
        p50Ms: 18,
        timeline: [{ lane: "L0", action: "close tab", ok: true, elapsedMs: 18 }].slice(0, limit),
      }),
    });

    try {
      const { port } = await bridge.start();
      const meta = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
      const tok = meta.token;

      // Auth enforced on new GET routes
      for (const route of ["/v1/tabs", "/v1/windows", "/v1/screenshot", "/v1/shield", "/v1/activity"]) {
        const res = await getJson(port, route, null);
        assert.equal(res.status, 401, `Expected 401 on unauth GET ${route}`);
      }

      // Mutating routes reject GET with 405
      for (const route of ["/v1/tabs/close", "/v1/tabs/select", "/v1/do", "/v1/mode", "/v1/stop"]) {
        const res = await getJson(port, route, tok);
        assert.equal(res.status, 405, `Expected 405 on GET ${route}`);
      }

      // GET /v1/status
      const st = await getJson(port, "/v1/status", tok);
      assert.equal(st.status, 200);
      assert.equal(st.json.voiceSilenced, true);
      assert.equal(st.json.micCaptureEnabled, false);
      assert.equal(st.json.displaysCount, 2);

      // GET /v1/windows
      const wins = await getJson(port, "/v1/windows", tok);
      assert.equal(wins.status, 200);
      assert.equal(wins.json.browserTabs.length, 1);
      assert.equal(wins.json.topControls.length, 1);

      // GET /v1/tabs?browser=chrome
      const tabs = await getJson(port, "/v1/tabs?browser=chrome", tok);
      assert.equal(tabs.status, 200);
      assert.equal(tabs.json.count, 2);
      assert.equal(tabs.json.tabs[0].browser, "chrome");

      // POST /v1/tabs/close validation & execution
      const badClose = await postJson(port, "/v1/tabs/close", {}, tok);
      assert.equal(badClose.status, 400);
      const okClose = await postJson(port, "/v1/tabs/close", { keepFirst: 1, browser: "chrome" }, tok);
      assert.equal(okClose.status, 200);
      assert.equal(okClose.json.closedCount, 1);
      assert.equal(closeCalls[0].keepFirst, 1);

      // POST /v1/tabs/select validation & execution
      const badSel = await postJson(port, "/v1/tabs/select", {}, tok);
      assert.equal(badSel.status, 400);
      const okSel = await postJson(port, "/v1/tabs/select", { index: 1 }, tok);
      assert.equal(okSel.status, 200);
      assert.equal(okSel.json.tab.title, "Gmail");
      assert.equal(selectCalls[0].index, 1);

      // POST /v1/do without explicit mode forwards mode: null
      const doRes = await postJson(port, "/v1/do", { command: "close all tabs except the first 3" }, tok);
      assert.equal(doRes.status, 200);
      assert.equal(doCalls[0].mode, null);

      // POST /v1/mode
      const modeRes = await postJson(port, "/v1/mode", { mode: "drive" }, tok);
      assert.equal(modeRes.status, 200);
      assert.equal(modeRes.json.mode, "drive");

      // GET /v1/screenshot (unshielded -> JPEG)
      const shot1 = await getJson(port, "/v1/screenshot", tok);
      assert.equal(shot1.status, 200);
      assert.equal(shot1.json.shielded, false);
      assert.equal(shot1.json.jpegBase64, "/9j/test");

      // GET /v1/shield (read-only), POST /v1/shield (set + toggle) + fail-closed screenshot
      const sh0 = await getJson(port, "/v1/shield", tok);
      assert.equal(sh0.json.paused, false);
      const badSh = await postJson(port, "/v1/shield", { paused: "yes" }, tok);
      assert.equal(badSh.status, 400);
      const sh1 = await postJson(port, "/v1/shield", { paused: true }, tok);
      assert.equal(sh1.json.paused, true);
      assert.equal(sh1.json.shielded, true);

      const shot2 = await getJson(port, "/v1/screenshot", tok);
      assert.equal(shot2.json.shielded, true);
      assert.equal(shot2.json.jpegBase64, null);

      const shToggle = await postJson(port, "/v1/shield", {}, tok);
      assert.equal(shToggle.json.paused, false);

      // GET /v1/activity?limit=10
      const act = await getJson(port, "/v1/activity?limit=10", tok);
      assert.equal(act.status, 200);
      assert.equal(act.json.totalActions, 3);
      assert.equal(act.json.timeline.length, 1);
    } finally {
      await bridge.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
