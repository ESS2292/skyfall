"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { maskBgraPasswordRects } = require("../src/privacy-shield");
const { classifyCommand, parseTabNumber } = require("../src/router");
const { DEFAULT_SETTINGS, SettingsStore } = require("../src/secrets");
const { UiaClient } = require("../src/uia-client");

describe("Zero-TTS & Zero-Mic-Contention Guarantees", () => {
  it("contains zero speechSynthesis, SpeechSynthesisUtterance, AudioContext, or audio getUserMedia calls in desktop UI & main", () => {
    const barJs = fs.readFileSync(path.join(__dirname, "..", "ui", "bar.js"), "utf8");
    const mainJs = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
    const permsJs = fs.readFileSync(path.join(__dirname, "..", "src", "screen-capture-permissions.js"), "utf8");
    const secretsJs = fs.readFileSync(path.join(__dirname, "..", "src", "secrets.js"), "utf8");

    for (const [name, src] of [
      ["bar.js", barJs],
      ["main.js", mainJs],
      ["screen-capture-permissions.js", permsJs],
      ["secrets.js", secretsJs],
    ]) {
      assert.equal(/speechSynthesis/i.test(src), false, `${name} must not reference speechSynthesis`);
      assert.equal(/SpeechSynthesisUtterance/.test(src), false, `${name} must not reference SpeechSynthesisUtterance`);
      assert.equal(/new\s+AudioContext/.test(src), false, `${name} must not construct AudioContext`);
      assert.equal(/synthesizeGeminiTts/.test(src), false, `${name} must not call synthesizeGeminiTts`);
      assert.equal(/getUserMedia\s*\(\s*\{\s*audio\s*:\s*(?:true|\{)/s.test(src), false, `${name} must not open mic audio via getUserMedia`);
    }

    assert.ok(mainJs.includes('appendSwitch("mute-audio")'), "main.js must mute Chromium audio output");
    assert.ok(mainJs.includes('appendSwitch("disable-speech-api")'), "main.js must disable Chromium speech API");
    assert.ok(
      mainJs.includes("configureScreenCapturePermissions") &&
        permsJs.includes("setPermissionRequestHandler") &&
        permsJs.includes("audioCapture") &&
        permsJs.includes("speaker-selection"),
      "main.js + screen-capture-permissions.js must deny audioCapture/speaker-selection permissions"
    );
    assert.ok(mainJs.includes("setAudioMuted(true)"), "main.js must mute all BrowserWindow webContents");
    assert.ok(/function createBarWindow\(\)[\s\S]*?show:\s*false/.test(mainJs), "barWin must start hidden in background engine mode");
  });

  it("defaults speakReplies to false, force-migrates legacy settings on disk, and blocks re-enabling local TTS/STT", () => {
    assert.equal(DEFAULT_SETTINGS.speakReplies, false);
    assert.equal(DEFAULT_SETTINGS.stt, "off");
    assert.equal(DEFAULT_SETTINGS.liveMode, false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-settings-"));
    try {
      const settingsFile = path.join(tmpDir, "skyfall-settings.json");
      fs.writeFileSync(
        settingsFile,
        JSON.stringify({
          provider: "agy:gemini-4-neon-high",
          mode: "background",
          speakReplies: true,
          stt: "agy:gemini-4-hydrogen-low",
          liveMode: true,
          driveConsent: true,
        })
      );

      const store = new SettingsStore(tmpDir, null);
      const loaded = store.getAll();
      assert.equal(loaded.speakReplies, false);
      assert.equal(loaded.stt, "off");
      assert.equal(loaded.liveMode, false);
      assert.equal(loaded.driveConsent, true);

      // Force-migrated settings must be persisted to disk
      const onDisk = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      assert.equal(onDisk.speakReplies, false);
      assert.equal(onDisk.stt, "off");
      assert.equal(onDisk.liveMode, false);

      // Attempting to re-enable local TTS/STT must be clamped off
      const afterUpdate = store.update({ speakReplies: true, stt: "whisper-local", liveMode: true });
      assert.equal(afterUpdate.speakReplies, false);
      assert.equal(afterUpdate.stt, "off");
      assert.equal(afterUpdate.liveMode, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Instant Lane 0 Native Browser Tab Router", () => {
  it("parses digits, ordinals, and English number words cleanly", () => {
    assert.equal(parseTabNumber("1"), 1);
    assert.equal(parseTabNumber("#3"), 3);
    assert.equal(parseTabNumber("three"), 3);
    assert.equal(parseTabNumber("second"), 2);
    assert.equal(parseTabNumber("4th"), 4);
    assert.equal(parseTabNumber("ten"), 10);
    assert.equal(parseTabNumber("0"), null);
    assert.equal(parseTabNumber("nope"), null);
  });

  it("routes all spoken and typed browser tab commands to Lane L0 without colliding with window switching", () => {
    assert.deepEqual(classifyCommand("list tabs"), { lane: "L0", kind: "browser_tabs_list" });
    assert.deepEqual(classifyCommand("show open chrome tabs"), { lane: "L0", kind: "browser_tabs_list", browser: "chrome" });
    assert.deepEqual(classifyCommand("what tabs are open?"), { lane: "L0", kind: "browser_tabs_list" });

    assert.deepEqual(classifyCommand("close tab"), { lane: "L0", kind: "browser_tabs_close", activeOnly: true });
    assert.deepEqual(classifyCommand("close current tab"), { lane: "L0", kind: "browser_tabs_close", activeOnly: true });
    assert.deepEqual(classifyCommand("close this tab in chrome"), { lane: "L0", kind: "browser_tabs_close", activeOnly: true, browser: "chrome" });

    assert.deepEqual(classifyCommand("close all tabs except the first 3"), { lane: "L0", kind: "browser_tabs_close", keepFirst: 3 });
    assert.deepEqual(classifyCommand("keep only the first three tabs"), { lane: "L0", kind: "browser_tabs_close", keepFirst: 3 });
    assert.deepEqual(classifyCommand("close all chrome tabs except first 2"), { lane: "L0", kind: "browser_tabs_close", keepFirst: 2, browser: "chrome" });
    assert.deepEqual(classifyCommand("keep the first 5 edge tabs"), { lane: "L0", kind: "browser_tabs_close", keepFirst: 5, browser: "msedge" });

    assert.deepEqual(classifyCommand("close tab 2"), { lane: "L0", kind: "browser_tabs_close", index: 2 });
    assert.deepEqual(classifyCommand("close the second tab"), { lane: "L0", kind: "browser_tabs_close", index: 2 });
    assert.deepEqual(classifyCommand("close tabs 2 and 4"), { lane: "L0", kind: "browser_tabs_close", indices: [2, 4] });

    assert.deepEqual(classifyCommand("close all instagram tabs"), { lane: "L0", kind: "browser_tabs_close", query: "instagram" });
    assert.deepEqual(classifyCommand("close the gmail tab in chrome"), { lane: "L0", kind: "browser_tabs_close", query: "gmail", browser: "chrome" });

    assert.deepEqual(classifyCommand("switch to tab 2"), { lane: "L0", kind: "browser_tabs_select", index: 2 });
    assert.deepEqual(classifyCommand("go to the third tab"), { lane: "L0", kind: "browser_tabs_select", index: 3 });
    assert.deepEqual(classifyCommand("switch to the gmail tab"), { lane: "L0", kind: "browser_tabs_select", query: "gmail" });
    assert.deepEqual(classifyCommand("switch to youtube tab in brave"), { lane: "L0", kind: "browser_tabs_select", query: "youtube", browser: "brave" });

    // Window switching and existing lanes must remain unaffected
    assert.deepEqual(classifyCommand("switch to Chrome"), { lane: "L0", kind: "focus_app", query: "Chrome" });
    assert.equal(classifyCommand("dom tabs").lane, "L2");
    assert.equal(classifyCommand("new tab").chord, "ctrl+t");
    assert.equal(classifyCommand("next tab").chord, "ctrl+tab");
  });
});

describe("Fail-Closed On-Demand Screenshot Password Masking", () => {
  it("blacks out password bounding rects and outside-app regions directly on BGRA buffers", () => {
    const w = 100;
    const h = 100;
    const buf = Buffer.alloc(w * h * 4, 255);
    const display = { originX: 0, originY: 0, screenWidth: 1000, screenHeight: 1000 };

    const res = maskBgraPasswordRects(buf, w, h, {
      display,
      passwordRects: [{ x: 200, y: 300, w: 200, h: 100 }], // maps to x:[18..42), y:[28..42)
    });
    assert.equal(res.maskedCount, 1);

    const px = (x, y) => {
      const i = (y * w + x) * 4;
      return [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]];
    };
    assert.deepEqual(px(25, 35), [0, 0, 0, 255], "Inside password rect must be blacked out");
    assert.deepEqual(px(5, 5), [255, 255, 255, 255], "Outside password rect must remain untouched");

    // Private single-app lock blacks out pixels outside app frame
    const appBuf = Buffer.alloc(w * h * 4, 200);
    maskBgraPasswordRects(appBuf, w, h, {
      display,
      privateFrame: { x: 400, y: 400, w: 200, h: 200 },
    });
    const appPx = (x, y) => {
      const i = (y * w + x) * 4;
      return [appBuf[i], appBuf[i + 1], appBuf[i + 2], appBuf[i + 3]];
    };
    assert.deepEqual(appPx(10, 10), [0, 0, 0, 255], "Outside private app frame must be black");
    assert.deepEqual(appPx(50, 50), [200, 200, 200, 200], "Inside private app frame must be preserved");
  });
});

describe("Native skyfall-uia.exe Browser Tabs Integration", () => {
  it("enumerates real browser tabs quickly without throwing or returning web-page ARIA tabs", async () => {
    const uia = new UiaClient();
    try {
      const res = await uia.browserTabs({ selfPid: process.pid });
      assert.equal(res.ok, true);
      assert.ok(Array.isArray(res.tabs));
      assert.equal(res.count, res.tabs.length);
      assert.equal(typeof res.elapsedMs, "number");
      assert.ok(res.elapsedMs < 1500, `Expected fast UIA enumeration, got ${res.elapsedMs}ms`);

      const perHwndIdx = new Map();
      for (const t of res.tabs) {
        assert.equal(typeof t.hwnd, "number");
        assert.ok(["chrome", "msedge", "brave"].includes(t.browser));
        assert.equal(typeof t.index, "number");
        assert.equal(typeof t.title, "string");
        assert.equal(typeof t.selected, "boolean");
        const prev = perHwndIdx.get(t.hwnd) || 0;
        assert.equal(t.index, prev + 1, "Tab indices must be 1-based sequential per browser window");
        perHwndIdx.set(t.hwnd, t.index);
      }
    } finally {
      uia.close();
    }
  });
});
