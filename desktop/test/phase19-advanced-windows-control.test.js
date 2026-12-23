"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { VK, isBlockedChord, createWin32Driver } = require("../src/win32");
const { CommandExecutor } = require("../src/executor");
const { classifyCommand } = require("../src/router");
const { TextComposer, containsSensitiveText, splitIntoIncrementalChunks } = require("../src/text-composer");
const { TIER_ORDER, SemanticTargetResolver } = require("../src/semantic-targeting");
const { CrossAppWorkflowRunner } = require("../src/cross-app-workflow");
const { UiaClient } = require("../src/uia-client");
const { resolveUiaExe } = require("../src/runtime-paths");
const { waitForMatchingWindow } = require("../src/verified-actions");

function createFakeKoffi() {
  const sentPackets = [];
  let cursor = { x: 100, y: 100 };
  let clipped = null;

  const funcs = {
    "int SetCursorPos(int x, int y)": (x, y) => {
      cursor = { x, y };
      return 1;
    },
    "int GetCursorPos(_Out_ uint8_t *pt)": (buf) => {
      buf.writeInt32LE(cursor.x, 0);
      buf.writeInt32LE(cursor.y, 4);
      return 1;
    },
    "uint32_t SendInput(uint32_t count, const void *inputs, int cbSize)": (count, buf, cbSize) => {
      const events = [];
      for (let i = 0; i < count; i++) {
        const off = i * cbSize;
        const type = buf.readUInt32LE(off);
        if (type === 1) {
          events.push({
            kind: "key",
            wVk: buf.readUInt16LE(off + 8),
            wScan: buf.readUInt16LE(off + 10),
            dwFlags: buf.readUInt32LE(off + 12),
          });
        } else {
          events.push({
            kind: "mouse",
            dx: buf.readInt32LE(off + 8),
            dy: buf.readInt32LE(off + 12),
            mouseData: buf.readUInt32LE(off + 16),
            dwFlags: buf.readUInt32LE(off + 20),
          });
        }
      }
      sentPackets.push(events);
      return count;
    },
    "void *GetForegroundWindow()": () => null,
    "int GetWindowTextW(void *hwnd, _Out_ uint8_t *buf, int maxCount)": () => 0,
    "int SetForegroundWindow(void *hwnd)": () => 1,
    "int GetClassNameW(void *hwnd, _Out_ uint8_t *buf, int maxCount)": () => 0,
    "int16_t GetAsyncKeyState(int vKey)": () => 0,
    "int GetSystemMetrics(int nIndex)": (idx) => (idx === 78 ? 1920 : idx === 79 ? 1080 : 0),
    "int ClipCursor(const void *rect)": (r) => {
      clipped = r ? true : null;
      return 1;
    },
    "int GetWindowDisplayAffinity(void *hwnd, _Out_ uint32_t *affinity)": (_h, out) => {
      out[0] = 0x11;
      return 1;
    },
    "int SetWindowDisplayAffinity(void *hwnd, uint32_t affinity)": () => 1,
  };

  return {
    sentPackets,
    getClipped: () => clipped,
    getCursor: () => cursor,
    koffi: {
      load: () => ({
        func: (sig) => {
          if (!funcs[sig]) throw new Error(`Missing mock FFI sig: ${sig}`);
          return funcs[sig];
        },
      }),
      decode: () => ({}),
      address: () => 0,
    },
  };
}

test("Upgrades 16 & 17: Win32 pointer & keyboard handle smooth cursor speeds, mid-drag abort release, atomic UTF-16 emoji surrogate pairs, CRLF normalization, and key hold/release", async () => {
  if (process.platform !== "win32") return;
  const mock = createFakeKoffi();
  const drv = createWin32Driver(mock.koffi);

  // Expanded VK table coverage (F13-F24, numpad, printscreen, contextmenu)
  assert.equal(VK.f13, 0x7c);
  assert.equal(VK.f24, 0x87);
  assert.equal(VK.numpad5, 0x65);
  assert.equal(VK.printscreen, 0x2c);
  assert.equal(isBlockedChord("ctrl+alt+del"), true);
  assert.equal(isBlockedChord("win+l"), true);

  // 1) Smooth cursor movement & speed customization ("fast" vs "deliberate")
  drv.setCursorSpeed("fast");
  const fastMove = await drv.smoothMove(500, 400);
  assert.equal(fastMove.ok, true);
  assert.equal(fastMove.steps, 6);
  assert.deepEqual(mock.getCursor(), { x: 500, y: 400 });

  // 2) Hover + mid-drag cancellation returns to origin and releases held mouse button
  const hov = await drv.hover(600, 450, { speed: "instant", dwellMs: 5 });
  assert.equal(hov.ok, true);

  let dragTick = 0;
  const abortedDrag = await drv.drag(100, 100, 800, 800, {
    steps: 10,
    stepDelayMs: 2,
    shouldStop: () => ++dragTick >= 3,
  });
  assert.equal(abortedDrag.ok, false);
  assert.equal(abortedDrag.interrupted, true);
  assert.equal(mock.getClipped(), null);

  // 3) Atomic UTF-16 surrogate pair typing ("Hi 🚀\r\nOk") -> 1 Enter (not 2!) and 4-event atomic surrogate packet for 🚀
  mock.sentPackets.length = 0;
  const typed = await drv.typeText("A🚀\r\nB", { charDelayMs: 0 });
  assert.equal(typed.ok, true);
  assert.equal(typed.insertedChars, 4); // 'A', '🚀', '\n', 'B'
  assert.equal(typed.insertedText, "A🚀\nB");

  // Packet 0: 'A' (2 events), Packet 1: '🚀' surrogate pair (4 events in ONE SendInput call!), Packet 2+3: VK_RETURN down/up, Packet 4: 'B'
  const surrogatePacket = mock.sentPackets.find((p) => p.length === 4 && p.every((e) => e.kind === "key"));
  assert.ok(surrogatePacket, "Emoji surrogate pair must be sent atomically in a single 4-event SendInput packet");
  const enterDownCount = mock.sentPackets
    .flat()
    .filter((e) => e.kind === "key" && e.wVk === VK.enter && (e.dwFlags & 0x0002) === 0).length;
  assert.equal(enterDownCount, 1, "CRLF must normalize to a single Enter press");

  // 4) Bounded key hold + guaranteed releaseAll() on CommandExecutor error
  drv.holdKey("shift", { maxHoldMs: 4000 });
  assert.deepEqual(drv.heldNames(), [`vk:${VK.shift}`]);

  const exec = new CommandExecutor({
    win32: {
      ...drv,
      typeText: async () => {
        throw new Error("simulated_type_crash");
      },
    },
  });
  const failRes = await exec.executeOne({ cmd_id: "c1", line: 'type "boom"' }, "drive");
  assert.equal(failRes.ok, false);
  assert.deepEqual(drv.heldNames(), [], "CommandExecutor MUST release all held keys on execution failure");

  // Router classification for Phase 19 pointer/keyboard phrases
  assert.equal(classifyCommand("hover over Submit").kind, "uia_hover");
  assert.equal(classifyCommand('drag "Report.pdf" to "Archive"').kind, "uia_drag");
  assert.equal(classifyCommand("right click Downloads").button, "right");
  assert.equal(classifyCommand("double click Readme").count, 2);
  assert.equal(classifyCommand("hold shift").kind, "key_hold");
  assert.equal(classifyCommand("release all keys").kind, "key_release");
  assert.equal(classifyCommand("press f16").chord, "f16");
});

test("Upgrade 18: TextComposer separates literal dictation, AI chunked composition, and field edit/replace while blocking sensitive text into unverified destinations", async () => {
  const typedChunks = [];
  const mockWin32 = {
    typeText: async (str, { shouldStop }) => {
      if (shouldStop && shouldStop()) return { ok: false, interrupted: true, insertedChars: 0, insertedText: "" };
      typedChunks.push(str);
      return { ok: true, interrupted: false, insertedChars: Array.from(str).length, insertedText: str };
    },
    pressChord: (c) => typedChunks.push(`[${c}]`),
  };

  let focusedInfo = {
    ok: true,
    isSelf: false,
    appName: "notepad",
    windowTitle: "notes.txt - Notepad",
    hwnd: 777,
    focus: { role: "Edit", isPassword: false, value: "Hello draft world" },
  };
  let setValueArg = null;
  const mockUia = {
    focused: async () => focusedInfo,
    setFocusedValue: async ({ text }) => {
      setValueArg = text;
      return { ok: true };
    },
  };

  const composer = new TextComposer({ win32: mockWin32, uia: mockUia, selfPid: 1 });

  // 1) Literal dictation: 0 model calls, emoji-safe chunk splitting
  assert.deepEqual(splitIntoIncrementalChunks("Hi 🚀!", 3), ["Hi ", "🚀!"]);
  const dictRes = await composer.compose({
    mode: "literal_dictation",
    text: "Hello 🚀 team",
    chunkSize: 5,
    charDelayMs: 0,
  });
  assert.equal(dictRes.ok, true);
  assert.equal(dictRes.modelCalls, 0);
  assert.equal(dictRes.insertedChars, Array.from("Hello 🚀 team").length);

  // 2) AI incremental chunk composition stops mid-stream on interrupt and reports exact insertedChars
  let stopNow = false;
  const aiRes = await composer.compose({
    mode: "ai_composed",
    chunks: ["First ", "Second ", "Third "],
    charDelayMs: 0,
    shouldStop: () => {
      if (typedChunks.includes("Second ")) stopNow = true;
      return stopNow;
    },
  });
  assert.equal(aiRes.ok, false);
  assert.equal(aiRes.interrupted, true);
  assert.equal(aiRes.insertedText, "First Second ");
  assert.equal(aiRes.insertedChars, 13);
  assert.equal(aiRes.modelCalls, 0);

  // 3) Field edit/replace uses direct UIA ValuePattern when readable
  const repRes = await composer.compose({
    mode: "edit_replace",
    findText: "draft",
    replaceWith: "final",
  });
  assert.equal(repRes.ok, true);
  assert.equal(setValueArg, "Hello final world");

  // 4) Sensitive text MUST be blocked when destination is unverified or mismatched
  const fakeSecret = "sk-proj-" + "A1b2C3d4E5f6G7h8I9j0K1l2";
  assert.equal(containsSensitiveText(fakeSecret), true);
  const blockedUnverified = await composer.compose({
    mode: "user_supplied",
    text: fakeSecret,
    // No expectedApp / expectedHwnd provided -> must block!
  });
  assert.equal(blockedUnverified.ok, false);
  assert.equal(blockedUnverified.error, "unverified_sensitive_destination");
  assert.equal(blockedUnverified.insertedChars, 0);

  const blockedMismatch = await composer.compose({
    mode: "user_supplied",
    text: fakeSecret,
    expectedApp: "code", // focused app is "notepad" -> mismatch!
  });
  assert.equal(blockedMismatch.ok, false);
  assert.equal(blockedMismatch.error, "unverified_sensitive_destination");
});

test("Upgrade 19: CrossAppWorkflowRunner executes 0-token read -> switch -> verify -> insert -> verify workflows and enforces secret-relay approval & clipboard restoration", async () => {
  let clipText = "USER_ORIGINAL_CLIPBOARD";
  const mockClipboard = {
    readText: () => clipText,
    writeText: (t) => {
      clipText = t;
    },
  };

  let currentApp = "explorer";
  let currentHwnd = 100;
  let insertedBuffer = "";
  const approvalPrompts = [];

  const mockWin32 = {
    pressChord: (chord) => {
      if (chord === "ctrl+c" && currentApp === "chrome") {
        clipText = "Order #94821";
      }
    },
    typeText: async (str) => {
      insertedBuffer += str;
      return { ok: true, interrupted: false, insertedChars: str.length, insertedText: str };
    },
  };

  const mockUia = {
    focused: async () => ({
      ok: true,
      isSelf: false,
      appName: currentApp,
      windowTitle: `${currentApp} window`,
      hwnd: currentHwnd,
      focus: { role: "Edit", isPassword: false, value: insertedBuffer },
    }),
  };

  const runner = new CrossAppWorkflowRunner({
    uia: mockUia,
    win32: mockWin32,
    clipboard: mockClipboard,
    openOrFocusApp: async (app) => {
      currentApp = app;
      currentHwnd = app === "notepad" ? 202 : 101;
      return { ok: true, appName: app, hwnd: currentHwnd };
    },
    requestApproval: async (summary, opts) => {
      approvalPrompts.push({ summary, opts });
      return false; // deny secret transfer
    },
    selfPid: 1,
  });

  // 1) Normal non-secret cross-app copy -> switch -> insert -> UIA value readback verification (0 tokens, original clipboard preserved!)
  const okRun = await runner.run({
    source: { app: "chrome", kind: "selection_copy" },
    destination: { app: "notepad" },
  });
  assert.equal(okRun.ok, true);
  assert.equal(okRun.verified, true);
  assert.equal(okRun.verifyVia, "uia_value_readback");
  assert.equal(okRun.insertedChars, "Order #94821".length);
  assert.equal(okRun.modelRequests, 0);
  assert.equal(clipText, "USER_ORIGINAL_CLIPBOARD", "User's prior clipboard MUST be restored cleanly");
  assert.equal(approvalPrompts.length, 0);

  // 2) Secret value triggers mandatory hardGate approval and refuses transfer when denied
  const secretRun = await runner.run({
    source: { literalValue: "ghp_SecretTokenValue1234567890abcdef" },
    destination: { app: "notepad" },
  });
  assert.equal(secretRun.ok, false);
  assert.equal(secretRun.error, "denied");
  assert.equal(approvalPrompts.length, 1);
  assert.equal(approvalPrompts[0].opts.hardGate, true);
  assert.ok(!approvalPrompts[0].summary.includes("ghp_SecretToken"), "Approval summary must never leak raw secret");
});

test("Upgrade 20: SemanticTargetResolver enforces strict 6-tier priority (DOM -> UIA -> OCR -> Prior -> Patch -> L4) and refuses ambiguous consequential targets", async () => {
  const resolver = new SemanticTargetResolver();

  // 1) Tier 1 (Browser DOM) beats Tier 2 (UIA) and Tier 3 (OCR)
  const t1 = await resolver.resolve("Save Draft", {
    domElements: [{ n: 3, name: "Save Draft", role: "button", rect: { x: 100, y: 100, w: 90, h: 32 } }],
    uiaElements: [{ n: 9, title: "Save Draft", role: "Button", x: 100, y: 100, w: 90, h: 32 }],
    ocrMatches: [{ text: "Save Draft", score: 95, x: 100, y: 100, w: 90, h: 32 }],
    appName: "chrome",
  });
  assert.equal(t1.ok, true);
  assert.equal(t1.tier, TIER_ORDER.DOM);
  assert.equal(t1.source, "dom");
  assert.match(t1.targetId, /^tgt_dom_/);

  // 2) Tier 2 (UIA) beats Tier 3 (OCR) when DOM is absent
  const t2 = await resolver.resolve("View", {
    uiaElements: [{ n: 4, title: "View", role: "MenuItem", x: 40, y: 30, w: 60, h: 24 }],
    ocrMatches: [{ text: "View", score: 95, x: 40, y: 30, w: 60, h: 24 }],
    appName: "notepad",
  });
  assert.equal(t2.ok, true);
  assert.equal(t2.tier, TIER_ORDER.UIA);

  // 3) Tier 3 (OCR) resolves when DOM & UIA miss
  const t3 = await resolver.resolve("Export PNG", {
    ocrMatches: [{ text: "Export PNG", score: 88, x: 300, y: 200, w: 80, h: 26 }],
    appName: "mspaint",
  });
  assert.equal(t3.ok, true);
  assert.equal(t3.tier, TIER_ORDER.OCR);

  // 4) Tier 4 (Previously Verified Target) resolves non-consequential target when live trees miss temporarily
  const t4 = await resolver.resolve("View", {
    uiaElements: [],
    appName: "notepad",
    windowBounds: { x: 0, y: 0, w: 800, h: 600 },
  });
  assert.equal(t4.ok, true);
  assert.equal(t4.tier, TIER_ORDER.PRIOR_TARGET);

  // 5) Tier 5 (Local Image Patch) resolves matching visual icon patch at 0 cloud tokens
  const refRgba = Buffer.alloc(64 * 64 * 4, 180);
  const curRgba = Buffer.alloc(64 * 64 * 4, 182);
  const t5 = await resolver.resolve("Gear Icon", {
    appName: "custom_canvas",
    localPatchProbe: {
      currentRgba: curRgba,
      referenceRgba: refRgba,
      width: 64,
      height: 64,
      candidateRects: [{ x: 10, y: 10, w: 24, h: 24 }],
      maxMad: 10,
    },
  });
  assert.equal(t5.ok, true);
  assert.equal(t5.tier, TIER_ORDER.LOCAL_IMAGE);
  assert.equal(t5.modelRequests, 0);

  // 6) Tier 6 escalation vs Zero-Cloud block
  const t6 = await resolver.resolve("Unlabeled Canvas Widget", { appName: "custom_app" });
  assert.equal(t6.ok, false);
  assert.equal(t6.tier, TIER_ORDER.VISION_AI);
  assert.equal(t6.requiresVisionEscalation, true);

  const t6Zero = await resolver.resolve("Unlabeled Canvas Widget", { appName: "custom_app", zeroCloudMode: true });
  assert.equal(t6Zero.ok, false);
  assert.equal(t6Zero.zeroCloudBlocked, true);
  assert.equal(t6Zero.requiresVisionEscalation, false);

  // 7) Ambiguous consequential targets ("Delete") MUST NEVER GUESS!
  const ambDelete = await resolver.resolve("Delete", {
    uiaElements: [
      { n: 1, title: "Delete Draft", role: "Button", x: 120, y: 200, w: 90, h: 30 },
      { n: 2, title: "Delete Project", role: "Button", x: 420, y: 200, w: 100, h: 30 },
    ],
    appName: "dashboard",
  });
  assert.equal(ambDelete.ok, false);
  assert.equal(ambDelete.ambiguous, true);
  assert.equal(ambDelete.consequential, true);
  assert.equal(ambDelete.error, "ambiguous_consequential_target");
});

test("Phase 19 Live Windows Acceptance: real native UIA interactions across Antigravity, Settings, Calculator, Notepad, File Explorer, Chrome, Edge, and VS Code", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Live Windows app integration test runs on win32 only");
    return;
  }
  const uiaExe = resolveUiaExe();
  assert.ok(uiaExe && fs.existsSync(uiaExe), "Compiled skyfall-uia.exe must exist");

  const uia = new UiaClient(uiaExe);
  const resolver = new SemanticTargetResolver();
  const spawnedHwnds = [];
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p19-live-"));
  const noteFile = path.join(tmpDir, "skyfall-live-note.txt");
  fs.writeFileSync(noteFile, "Skyfall Phase 19 Live Test", "utf8");

  const beforeWinsRes = await uia.windows({ selfPid: process.pid, includeMinimized: true });
  assert.equal(beforeWinsRes.ok, true);
  const initialFgHwnd = beforeWinsRes.foregroundHwnd || 0;
  const beforeHwnds = new Set((beforeWinsRes.windows || []).map((w) => Number(w.hwnd)));

  const resultsMatrix = {};
  const snapshotWithWarmup = async (hwnd, maxElements = 60) => {
    let snap = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      snap = await uia.snapshot({ selfPid: process.pid, targetHwnd: hwnd, maxElements });
      if (snap && snap.ok && Array.isArray(snap.elements) && snap.elements.length > 0) {
        return snap;
      }
      await new Promise((r) => setTimeout(r, 350));
    }
    return snap;
  };

  try {
    // 1) Antigravity (live running IDE — inspect real window & UIA tree safely without disrupting session)
    const agyWin = (beforeWinsRes.windows || []).find((w) => /antigravity|\bagy\b/i.test(`${w.appName} ${w.title}`));
    if (agyWin) {
      const agySnap = await uia.snapshot({ selfPid: 0, targetHwnd: agyWin.hwnd, maxElements: 60 });
      resultsMatrix.antigravity = {
        verified: Boolean(agySnap && agySnap.ok && Array.isArray(agySnap.elements)),
        hwnd: agyWin.hwnd,
        appName: agyWin.appName,
        elementsCount: (agySnap && agySnap.elements && agySnap.elements.length) || 0,
      };
      assert.equal(resultsMatrix.antigravity.verified, true);
    }

    // 2) Windows Settings (SystemSettings / ApplicationFrameHost)
    let settingsWin = (beforeWinsRes.windows || []).find(
      (w) => /systemsettings|applicationframehost/i.test(w.appName) && /settings/i.test(w.title)
    );
    if (!settingsWin) {
      spawn("cmd.exe", ["/c", "start", "", "ms-settings:"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      settingsWin = await waitForMatchingWindow({
        uia,
        selfPid: process.pid,
        timeoutMs: 4000,
        matchFn: (w) => /settings/i.test(w.title) && !beforeHwnds.has(Number(w.hwnd)),
      });
      if (settingsWin) spawnedHwnds.push(settingsWin.hwnd);
    }
    if (settingsWin) {
      const setSnap = await uia.snapshot({ selfPid: process.pid, targetHwnd: settingsWin.hwnd, maxElements: 60 });
      resultsMatrix.windowsSettings = {
        verified: Boolean(setSnap && setSnap.ok),
        hwnd: settingsWin.hwnd,
        elementsCount: (setSnap && setSnap.elements && setSnap.elements.length) || 0,
      };
      assert.equal(resultsMatrix.windowsSettings.verified, true);
    }

    // 3) Calculator: launch, press real buttons via zero-mouse UIA InvokePattern (7 + 5 = 12), and verify result!
    const preCalcRes = await uia.windows({ selfPid: process.pid, includeMinimized: true });
    const preCalcSet = new Set((preCalcRes.windows || []).map((w) => Number(w.hwnd)));
    spawn("calc.exe", [], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    const calcWin = await waitForMatchingWindow({
      uia,
      selfPid: process.pid,
      timeoutMs: 5000,
      matchFn: (w) => (!preCalcSet.has(Number(w.hwnd)) && /calc/i.test(`${w.appName} ${w.title}`)) || /calculator/i.test(w.title),
    });
    assert.ok(calcWin, "Calculator window must appear on Windows 11");
    if (!beforeHwnds.has(Number(calcWin.hwnd))) spawnedHwnds.push(calcWin.hwnd);

    // Wait for Windows 11 UWP XAML island inside ApplicationFrameHost to hydrate Calculator's keypad controls
    let calcSnap = null;
    const calcHydrateDeadline = Date.now() + 4000;
    while (Date.now() < calcHydrateDeadline) {
      calcSnap = await uia.snapshot({ selfPid: process.pid, targetHwnd: calcWin.hwnd, maxElements: 120 });
      const hasKeypad =
        calcSnap &&
        calcSnap.ok &&
        Array.isArray(calcSnap.elements) &&
        calcSnap.elements.some((e) => /^seven$/i.test(String(e.title || "").trim())) &&
        calcSnap.elements.some((e) => /^equals$/i.test(String(e.title || "").trim()));
      if (hasKeypad) break;
      await new Promise((r) => setTimeout(r, 180));
    }
    assert.ok(calcSnap && calcSnap.ok, "Calculator UIA snapshot must succeed");

    // Resolve and invoke Clear, Seven, Plus, Five, Equals via UIA semantic targeting!
    for (const btnLabel of ["Clear", "Clear entry", "Seven", "Plus", "Five", "Equals"]) {
      const resolved = await resolver.resolve(btnLabel, {
        uiaElements: calcSnap.elements || [],
        appName: calcSnap.appName,
      });
      if (resolved.ok && resolved.locator && resolved.locator.n) {
        await uia.act({ n: resolved.locator.n, action: "press", windowId: calcSnap.windowId || "" });
      }
    }

    let calcAfter = null;
    let calcDisplay = null;
    const calcReadDeadline = Date.now() + 1500;
    while (Date.now() < calcReadDeadline) {
      await new Promise((r) => setTimeout(r, 150));
      calcAfter = await uia.snapshot({ selfPid: process.pid, targetHwnd: calcWin.hwnd, maxElements: 120 });
      const readouts = [...(calcAfter.textReadouts || []), ...(calcAfter.elements || [])];
      calcDisplay = readouts.find(
        (e) => /display is/i.test(String(e.title || "")) || e.automationId === "CalculatorResults"
      );
      if (calcDisplay && /12/.test(calcDisplay.title)) break;
    }
    resultsMatrix.calculator = {
      verified: Boolean(calcDisplay && /12/.test(calcDisplay.title)),
      displayTitle: calcDisplay ? calcDisplay.title : "not_found",
      elementsCount: (calcAfter.elements || []).length,
    };
    assert.ok(
      resultsMatrix.calculator.verified,
      `Expected Calculator UIA display to read 12 after pressing 7 + 5 =, got "${resultsMatrix.calculator.displayTitle}"`
    );

    // 4) Notepad: launch on temp file (windowsHide: false so Win32 nCmdShow is SW_SHOWNORMAL, not SW_HIDE!), verify window & UIA controls
    const preNoteRes = await uia.windows({ selfPid: process.pid, includeMinimized: true });
    const preNoteSet = new Set((preNoteRes.windows || []).map((w) => Number(w.hwnd)));
    const noteChild = spawn("notepad.exe", [noteFile], { detached: true, stdio: "ignore", windowsHide: false });
    noteChild.unref();
    const noteWin = await waitForMatchingWindow({
      uia,
      selfPid: process.pid,
      timeoutMs: 5000,
      matchFn: (w) => !preNoteSet.has(Number(w.hwnd)) && /notepad/i.test(`${w.appName} ${w.title}`),
    });
    assert.ok(noteWin, "Notepad window must launch and verify");
    spawnedHwnds.push(noteWin.hwnd);
    const noteSnap = await snapshotWithWarmup(noteWin.hwnd, 60);
    resultsMatrix.notepad = {
      verified: Boolean(noteSnap && noteSnap.ok && (noteSnap.elements || []).length > 0),
      title: noteWin.title,
      elementsCount: (noteSnap.elements || []).length,
    };
    assert.equal(resultsMatrix.notepad.verified, true);

    // 5) Windows File Explorer: open temp folder & verify real Explorer window + UIA items via targetHwnd
    const preExpRes = await uia.windows({ selfPid: process.pid, includeMinimized: true });
    const preExpSet = new Set((preExpRes.windows || []).map((w) => Number(w.hwnd)));
    spawn("explorer.exe", [tmpDir], { detached: true, stdio: "ignore", windowsHide: false }).unref();
    const expWin = await waitForMatchingWindow({
      uia,
      selfPid: process.pid,
      timeoutMs: 5000,
      matchFn: (w) => !preExpSet.has(Number(w.hwnd)) && /explorer/i.test(w.appName),
    });
    assert.ok(expWin, "File Explorer window must open on temp directory");
    spawnedHwnds.push(expWin.hwnd);
    const expSnap = await snapshotWithWarmup(expWin.hwnd, 60);
    resultsMatrix.fileExplorer = {
      verified: Boolean(expSnap && expSnap.ok && (expSnap.elements || []).length > 0),
      title: expWin.title,
      elementsCount: (expSnap.elements || []).length,
    };
    assert.equal(resultsMatrix.fileExplorer.verified, true);

    // 6) Chrome, Edge & VS Code: verify installed/running or real launch + UIA window inspection via targetHwnd
    for (const spec of [
      { key: "chrome", appRx: /^chrome$/i, exe: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", args: ["--new-window", "about:blank"] },
      { key: "edge", appRx: /^msedge$/i, exe: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", args: ["--new-window", "about:blank"] },
      { key: "vscode", appRx: /^code$/i, exe: path.join(process.env.LOCALAPPDATA || "", "Programs", "Microsoft VS Code", "Code.exe"), args: ["--new-window"] },
    ]) {
      const curWins = (await uia.windows({ selfPid: process.pid, includeMinimized: true })).windows || [];
      let win = curWins.find((w) => spec.appRx.test(w.appName));
      if (!win && fs.existsSync(spec.exe)) {
        const preSet = new Set(curWins.map((w) => Number(w.hwnd)));
        spawn(spec.exe, spec.args, { detached: true, stdio: "ignore", windowsHide: false }).unref();
        win = await waitForMatchingWindow({
          uia,
          selfPid: process.pid,
          timeoutMs: 6500,
          matchFn: (w) => !preSet.has(Number(w.hwnd)) && spec.appRx.test(w.appName),
        });
        if (win) spawnedHwnds.push(win.hwnd);
      }
      if (win) {
        const snap = await snapshotWithWarmup(win.hwnd, 50);
        resultsMatrix[spec.key] = {
          verified: Boolean(snap && snap.ok && (snap.elements || []).length > 0),
          hwnd: win.hwnd,
          title: win.title,
          elementsCount: (snap && snap.elements && snap.elements.length) || 0,
        };
        assert.equal(resultsMatrix[spec.key].verified, true, `${spec.key} UIA snapshot must succeed`);
      } else {
        resultsMatrix[spec.key] = { verified: false, status: "binary_not_present" };
      }
    }

    // 7) Microsoft Office: check real installation status honestly (never fake!)
    const wordExe = "C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE";
    resultsMatrix.microsoftOffice = fs.existsSync(wordExe)
      ? { installed: true, verified: false, note: "Installed; skipped unsolicited document launch" }
      : { installed: false, verified: false, status: "unverified_not_installed_on_host" };
    t.diagnostic(`Phase 19 Live Windows Matrix: ${JSON.stringify(resultsMatrix)}`);
  } finally {
    // Cleanly close ONLY temporary windows spawned by this test and restore prior foreground window
    for (const hwnd of spawnedHwnds.reverse()) {
      try {
        await uia.closeWindow({ hwnd, selfPid: process.pid });
      } catch {}
    }
    if (initialFgHwnd) {
      try {
        await uia.focusApp({ hwnd: initialFgHwnd, selfPid: process.pid });
      } catch {}
    }
    uia.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});
