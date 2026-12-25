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
    "void * __stdcall WindowFromPoint(int x, int y)": () => 1,
    "void * __stdcall GetAncestor(void *hwnd, uint32_t flags)": (hwnd) => hwnd,
    "uint32_t GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)": (_h, out) => {
      out[0] = 50;
      return 1;
    },
    "int IsWindow(void *hwnd)": () => 1,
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
      focusedInfo = {
        ...focusedInfo,
        focus: { ...focusedInfo.focus, value: text },
      };
      return { ok: true, verified: true, verifiedValue: text };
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

  // 5) Per-chunk revalidation MUST stop before chunk 2 if focus moves to a different HWND, element ID, or password field
  let dynHwnd = 777;
  let dynElemId = "edit_1";
  const chunkLog = [];
  const perChunkComposer = new TextComposer({
    uia: {
      focused: async () => ({
        ok: true,
        isSelf: false,
        appName: "notepad",
        hwnd: dynHwnd,
        focus: { id: dynElemId, role: "Edit", isEditable: true, isPassword: dynHwnd === 888, value: "" },
      }),
    },
    win32: {
      typeText: async (piece) => {
        chunkLog.push({ hwnd: dynHwnd, elem: dynElemId, piece });
        // Simulate focus stolen to another window right after chunk 1
        dynHwnd = 888;
        dynElemId = "pwd_2";
        return { ok: true, insertedChars: piece.length, insertedText: piece };
      },
    },
    selfPid: 1,
  });
  const shiftedRes = await perChunkComposer.compose({
    mode: "user_supplied",
    chunks: ["first-chunk ", "second-chunk-MUST-NOT-TYPE"],
    expectedHwnd: 777,
    charDelayMs: 0,
  });
  assert.equal(shiftedRes.ok, false);
  assert.equal(chunkLog.length, 1);
  assert.equal(chunkLog[0].hwnd, 777);
  assert.equal(shiftedRes.partialProgress.insertedChars, "first-chunk ".length);
  assert.equal(shiftedRes.partialProgress.remainingChars, "second-chunk-MUST-NOT-TYPE".length);

  // 6) OS input error reports exact partial progress cleanly without throwing
  let osCalls = 0;
  const errComposer = new TextComposer({
    uia: {
      focused: async () => ({
        ok: true,
        isSelf: false,
        appName: "notepad",
        hwnd: 777,
        focus: { id: "edit_1", role: "Edit", isEditable: true, isPassword: false, value: "" },
      }),
    },
    win32: {
      typeText: async (piece) => {
        osCalls++;
        if (osCalls === 2) throw new Error("SendInput blocked by UIPI");
        return { ok: true, insertedChars: piece.length, insertedText: piece };
      },
    },
    selfPid: 1,
  });
  const osErrRes = await errComposer.compose({
    mode: "literal_dictation",
    chunks: ["abc", "def"],
    charDelayMs: 0,
  });
  assert.equal(osErrRes.ok, false);
  assert.equal(osErrRes.error, "os_input_error");
  assert.equal(osErrRes.insertedChars, 3);
  assert.equal(osErrRes.partialProgress.remainingChars, 3);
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
  assert.equal(okRun.verifyVia, "verified_value_delta");
  assert.equal(okRun.insertedChars, "Order #94821".length);
  assert.equal(okRun.modelRequests, 0);
  assert.equal(clipText, "USER_ORIGINAL_CLIPBOARD", "User's prior clipboard MUST be restored cleanly");
  assert.equal(approvalPrompts.length, 0);

  // 1b) Empty or unchanged destination readback MUST fail verification (even if pre-existing string already matched!)
  const unchangedRunner = new CrossAppWorkflowRunner({
    uia: {
      focused: async () => ({
        ok: true,
        isSelf: false,
        appName: "notepad",
        hwnd: 202,
        focus: { id: "e1", role: "Edit", isEditable: true, isPassword: false, value: "Order #94821" }, // stays unchanged!
      }),
    },
    openOrFocusApp: async () => ({ ok: true, appName: "notepad", hwnd: 202 }),
    textComposer: { compose: async () => ({ ok: true, insertedChars: 12 }) },
    selfPid: 1,
  });
  const unchangedRun = await unchangedRunner.run({
    source: { literalValue: "Order #94821" },
    destination: { app: "notepad" },
    verify: true,
  });
  assert.equal(unchangedRun.ok, false);
  assert.equal(unchangedRun.verified, false);
  assert.equal(unchangedRun.verifyVia, "value_unchanged");

  // 1c) Concurrent newer user clipboard MUST NOT be overwritten during selection_copy cleanup
  let liveClip = "PRIOR_CLIP";
  const nonClobberRunner = new CrossAppWorkflowRunner({
    clipboard: {
      readText: () => liveClip,
      writeText: (t) => {
        liveClip = t;
      },
    },
    win32: {
      pressChord: (c) => {
        if (c === "ctrl+c") {
          // Suppose copy landed, and immediately before cleanup user copied something newer in another app
          liveClip = "USER_NEWER_CLIP";
        }
      },
    },
    selfPid: 1,
  });
  let readIdx = 0;
  nonClobberRunner.clipboard = {
    readText: () => {
      readIdx++;
      if (readIdx === 1) return "PRIOR_CLIP";
      if (readIdx === 2) {
        // Right after our Ctrl+C read completes, the user copies something newer in another app:
        liveClip = "USER_NEWER_CLIP";
        return "COPIED_SOURCE";
      }
      return liveClip;
    },
    writeText: (t) => {
      liveClip = t;
    },
  };
  nonClobberRunner.win32 = { pressChord: () => {} };
  const srcCopy = await nonClobberRunner.readSourceValue({ kind: "selection_copy" });
  assert.equal(srcCopy.ok, true);
  assert.equal(srcCopy.value, "COPIED_SOURCE");
  assert.equal(liveClip, "USER_NEWER_CLIP", "Newer user clipboard change must never be clobbered");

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

  // 4) Tier 4 (Previously Verified Target) resolves non-consequential target when live trees miss temporarily,
  //    and immediately invalidates on HWND mismatch, relocation, displayEpoch change, or expiry!
  let fakeNow = 1000;
  const timedResolver = new SemanticTargetResolver({ now: () => fakeNow, maxPriorAgeMs: 5000 });
  await timedResolver.resolve("View", {
    uiaElements: [{ n: 4, title: "View", role: "MenuItem", x: 40, y: 30, w: 60, h: 24 }],
    appName: "notepad",
    hwnd: 500,
    windowId: "w_500",
    displayEpoch: 1,
  });
  const t4 = await timedResolver.resolve("View", {
    uiaElements: [],
    appName: "notepad",
    hwnd: 500,
    windowId: "w_500",
    displayEpoch: 1,
    windowBounds: { x: 0, y: 0, w: 800, h: 600 },
  });
  assert.equal(t4.ok, true);
  assert.equal(t4.tier, TIER_ORDER.PRIOR_TARGET);

  // Different HWND must invalidate stale prior target!
  const t4WrongWin = await timedResolver.resolve("View", {
    uiaElements: [],
    appName: "notepad",
    hwnd: 999,
    windowBounds: { x: 0, y: 0, w: 800, h: 600 },
  });
  assert.equal(t4WrongWin.ok, false);

  // Re-seed and verify relocation invalidation via `invalidatedKeys`
  await timedResolver.resolve("View", {
    uiaElements: [{ n: 4, title: "View", role: "MenuItem", x: 40, y: 30, w: 60, h: 24 }],
    appName: "notepad",
    hwnd: 500,
  });
  const t4Relocated = await timedResolver.resolve("View", {
    uiaElements: [],
    appName: "notepad",
    hwnd: 500,
    invalidatedKeys: new Set(["uia:menuitem:view"]),
  });
  assert.equal(t4Relocated.ok, false);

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

test("Phase 19 Live Disposable WinForms Fixture: real Win32 pointer speed, hover, middle/right/double click, wheel scroll, interrupted drag release, Unicode typing, undo/redo, and scoped UIA ValuePattern edit/replace", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Live WinForms input fixture runs on win32 only");
    return;
  }
  if (process.env.SKYFALL_NO_LIVE_INPUT === "1") {
    t.skip("Skipped live desktop SendInput test in non-live suite (SKYFALL_NO_LIVE_INPUT=1)");
    return;
  }
  const uiaExe = resolveUiaExe();
  assert.ok(uiaExe && fs.existsSync(uiaExe), "Compiled skyfall-uia.exe must exist");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-winforms-p19-"));
  const statePath = path.join(tmpDir, "events.json");
  const scriptPath = path.join(tmpDir, "fixture.ps1");
  fs.writeFileSync(
    scriptPath,
    [
      "Add-Type -AssemblyName System.Windows.Forms",
      "Add-Type -AssemblyName System.Drawing",
      `$stateFile = '${statePath.replace(/'/g, "''")}'`,
      "$script:events = New-Object System.Collections.ArrayList",
      "$f = New-Object Windows.Forms.Form",
      "$f.Text = 'Skyfall Input Fixture'",
      "$f.StartPosition = 'Manual'",
      "$f.Location = New-Object Drawing.Point(140, 140)",
      "$f.Size = New-Object Drawing.Size(460, 340)",
      "$f.TopMost = $true",
      "$tb = New-Object Windows.Forms.TextBox",
      "$tb.AccessibleName = 'PrimaryEdit'",
      "$tb.Location = New-Object Drawing.Point(20, 20)",
      "$tb.Size = New-Object Drawing.Size(380, 28)",
      "$tb.Text = 'Initial draft text'",
      "$pwd = New-Object Windows.Forms.TextBox",
      "$pwd.AccessibleName = 'SecretPin'",
      "$pwd.UseSystemPasswordChar = $true",
      "$pwd.Location = New-Object Drawing.Point(20, 65)",
      "$pwd.Size = New-Object Drawing.Size(200, 28)",
      "$pad = New-Object Windows.Forms.Button",
      "$pad.AccessibleName = 'PointerTarget'",
      "$pad.Text = 'Pointer Target'",
      "$pad.FlatStyle = 'Flat'",
      "$pad.Location = New-Object Drawing.Point(20, 115)",
      "$pad.Size = New-Object Drawing.Size(260, 120)",
      "function Save-State {",
      "  $obj = @{ text = $tb.Text; pwdLen = $pwd.Text.Length; selLen = $tb.SelectionLength; events = @($script:events) }",
      "  ($obj | ConvertTo-Json -Compress) | Set-Content -LiteralPath $stateFile -Encoding UTF8",
      "}",
      "$tb.add_TextChanged({ Save-State })",
      "$tb.add_DoubleClick({ [void]$script:events.Add('double'); Save-State })",
      "$pwd.add_TextChanged({ Save-State })",
      "$pad.add_MouseEnter({ [void]$script:events.Add('hover'); Save-State })",
      "$pad.add_MouseDown({ param($s,$e) [void]$script:events.Add('down:' + $e.Button); if ($e.Clicks -ge 2) { [void]$script:events.Add('double') }; Save-State })",
      "$pad.add_MouseUp({ param($s,$e) [void]$script:events.Add('up:' + $e.Button); Save-State })",
      "$pad.add_DoubleClick({ [void]$script:events.Add('double'); Save-State })",
      "$f.add_MouseWheel({ param($s,$e) [void]$script:events.Add('wheel:' + $e.Delta); Save-State })",
      "$pad.add_MouseWheel({ param($s,$e) [void]$script:events.Add('wheel:' + $e.Delta); Save-State })",
      "$timer = New-Object Windows.Forms.Timer",
      "$timer.Interval = 25000",
      "$timer.add_Tick({ $f.Close() })",
      "$f.Controls.AddRange(@($tb, $pwd, $pad))",
      "$f.Show(); $f.Hide(); $f.Show(); $f.Activate(); $tb.Focus() | Out-Null; Save-State",
      "$pScreen = $pad.PointToScreen((New-Object Drawing.Point(130, 60)))",
      "$tScreen = $tb.PointToScreen((New-Object Drawing.Point(60, 14)))",
      "$out = @{ hwnd = $f.Handle.ToInt64(); padX = $pScreen.X; padY = $pScreen.Y; tbX = $tScreen.X; tbY = $tScreen.Y }",
      "[Console]::WriteLine(($out | ConvertTo-Json -Compress))",
      "[Console]::Out.Flush()",
      "$timer.Start()",
      "[Windows.Forms.Application]::Run($f)",
    ].join("\r\n"),
    "utf8"
  );

  const uia = new UiaClient(uiaExe);
  const win32 = createWin32Driver();
  const originCursor = win32.getCursorPos();
  let fixtureProc = null;
  let fixtureMeta = null;

  try {
    fixtureProc = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Sta", "-File", scriptPath],
      { stdio: ["ignore", "pipe", "pipe"], windowsHide: false }
    );
    fixtureMeta = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`WinForms fixture timed out: ${buf}`)), 9000);
      fixtureProc.stdout.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const line = buf.split(/\r?\n/).find((l) => l.trim().startsWith("{"));
        if (line) {
          clearTimeout(timer);
          resolve(JSON.parse(line.trim()));
        }
      });
      fixtureProc.once("exit", (code) => {
        clearTimeout(timer);
        if (!buf.includes("{")) reject(new Error(`WinForms fixture exited early (${code})`));
      });
    });

    await uia.moveWindow({ hwnd: fixtureMeta.hwnd, x: 180, y: 180, w: 480, h: 360, activate: true });
    await uia.focusApp({ hwnd: fixtureMeta.hwnd, selfPid: process.pid });
    await new Promise((r) => setTimeout(r, 180));
    const fixSnap = await uia.snapshot({ selfPid: process.pid, targetHwnd: fixtureMeta.hwnd, maxElements: 30 });
    const tbEl = (fixSnap.elements || []).find((e) => /primaryedit/i.test(String(e.title || ""))) || {
      n: 1,
      cx: fixtureMeta.tbX,
      cy: fixtureMeta.tbY,
    };
    const padEl = (fixSnap.elements || []).find((e) => /pointertarget/i.test(String(e.title || ""))) || {
      cx: fixtureMeta.padX,
      cy: fixtureMeta.padY,
    };
    fixtureMeta.tbX = tbEl.cx;
    fixtureMeta.tbY = tbEl.cy;
    fixtureMeta.padX = padEl.cx;
    fixtureMeta.padY = padEl.cy;

    if (tbEl.n) {
      await uia.act({ n: tbEl.n, action: "focus", windowId: fixSnap.windowId || "" });
    }
    win32.clickAt(fixtureMeta.tbX, fixtureMeta.tbY, "left", 1);
    await new Promise((r) => setTimeout(r, 120));

    // 1) Native UIA scoped focused readback + setFocusedValue edit/replace
    const composer = new TextComposer({ win32, uia, selfPid: process.pid });
    const editRes = await composer.compose({
      mode: "edit_replace",
      findText: "draft",
      replaceWith: "verified",
      expectedHwnd: fixtureMeta.hwnd,
    });
    assert.equal(editRes.ok, true, `Expected edit_replace ok, got ${JSON.stringify(editRes)}`);
    assert.equal(editRes.via, "uia-focused-value");

    // 2) Real Win32 Unicode typing + clearFirst + undo/redo on focused PrimaryEdit
    win32.clickAt(fixtureMeta.tbX, fixtureMeta.tbY, "left", 1);
    await new Promise((r) => setTimeout(r, 60));
    const uniRes = await composer.compose({
      mode: "literal_dictation",
      text: "Hi 🚀 Ω",
      clearFirst: true,
      expectedHwnd: fixtureMeta.hwnd,
      charDelayMs: 16,
    });
    assert.equal(uniRes.ok, true, `Expected literal_dictation ok, got ${JSON.stringify(uniRes)}`);
    await new Promise((r) => setTimeout(r, 120));
    const readUni = await uia.focused({ selfPid: process.pid });
    assert.equal(readUni.ok, true);
    assert.equal(readUni.focus.value, "Hi 🚀 Ω");

    // Undo (Ctrl+Z -> reverts "Hi 🚀 Ω" back to "") and Redo (Win32 Edit Ctrl+Z toggle -> restores "Hi 🚀 Ω")
    win32.pressChord("ctrl+z");
    await new Promise((r) => setTimeout(r, 80));
    const afterUndo = await uia.focused({ selfPid: process.pid });
    assert.equal(afterUndo.focus.value, "", "Ctrl+Z must undo typed Unicode text back to empty baseline");
    win32.pressChord("ctrl+z");
    await new Promise((r) => setTimeout(r, 80));
    const afterRedo = await uia.focused({ selfPid: process.pid });
    assert.equal(afterRedo.focus.value, "Hi 🚀 Ω", "Second Ctrl+Z on Win32 Edit control must redo back to 'Hi 🚀 Ω'");

    // Key hold + guaranteed release + drag text selection on PrimaryEdit
    win32.holdKey("shift", { maxHoldMs: 3000 });
    assert.ok(win32.heldNames().length === 1);
    win32.releaseKey("shift");
    assert.equal(win32.heldNames().length, 0);
    await win32.selectDrag(fixtureMeta.tbX - 30, fixtureMeta.tbY, fixtureMeta.tbX + 40, fixtureMeta.tbY, {
      steps: 5,
      stepDelayMs: 4,
    });
    win32.clickAt(fixtureMeta.tbX, fixtureMeta.tbY, "left", 2);
    await new Promise((r) => setTimeout(r, 60));

    // 3) Real pointer speed ('fast' vs 'deliberate'), hover, right/middle/double click, precise wheel scroll, and interrupted drag release
    win32.move(fixtureMeta.padX - 180, fixtureMeta.padY - 120);
    const tFast = Date.now();
    await win32.smoothMove(fixtureMeta.padX - 40, fixtureMeta.padY, { speed: "fast" });
    const fastElapsed = Date.now() - tFast;
    const tDelib = Date.now();
    await win32.smoothMove(fixtureMeta.padX, fixtureMeta.padY, { speed: "deliberate" });
    const delibElapsed = Date.now() - tDelib;
    assert.ok(delibElapsed >= fastElapsed, "Deliberate cursor speed should take at least as long as fast speed");

    await win32.hover(fixtureMeta.padX, fixtureMeta.padY, { speed: "fast", dwellMs: 35 });
    win32.clickAt(fixtureMeta.padX, fixtureMeta.padY, "middle", 1);
    await new Promise((r) => setTimeout(r, 40));
    win32.clickAt(fixtureMeta.padX, fixtureMeta.padY, "right", 1);
    await new Promise((r) => setTimeout(r, 40));
    win32.scroll(0, 240);
    win32.scroll(0, -60);
    await new Promise((r) => setTimeout(r, 90));

    // Interrupted drag MUST release mouse button and return cursor cleanly to drag origin (x1, y1)
    const dragStartX = fixtureMeta.padX - 30;
    const dragStartY = fixtureMeta.padY;
    let stepCount = 0;
    const dragInterrupted = await win32.drag(
      dragStartX,
      dragStartY,
      fixtureMeta.padX + 90,
      fixtureMeta.padY + 30,
      {
        steps: 10,
        stepDelayMs: 6,
        shouldStop: () => ++stepCount >= 3,
      }
    );
    assert.equal(dragInterrupted.interrupted, true);
    assert.equal(win32.isAgentMouseDown(), false, "Interrupted drag must immediately release held mouse button");
    const postDragPos = win32.getCursorPos();
    assert.ok(
      Math.hypot(postDragPos.x - dragStartX, postDragPos.y - dragStartY) <= 4,
      `Interrupted drag must restore drag origin (${dragStartX}, ${dragStartY}), got (${postDragPos.x}, ${postDragPos.y})`
    );

    // Verify password field blocks typing in live WinForms fixture!
    const snap = await uia.snapshot({ selfPid: process.pid, targetHwnd: fixtureMeta.hwnd, maxElements: 30 });
    assert.ok((snap.passwordRects || []).length >= 1, "WinForms password TextBox must be detected in passwordRects");

    const stateJson = JSON.parse(fs.readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
    const evs = stateJson.events || [];
    assert.ok(evs.includes("hover"), `Expected real WinForms MouseEnter hover event, got ${JSON.stringify(evs)}`);
    assert.ok(evs.some((e) => e === "down:Middle"), `Expected Middle click event, got ${JSON.stringify(evs)}`);
    assert.ok(evs.some((e) => e === "down:Right"), `Expected Right click event, got ${JSON.stringify(evs)}`);
    assert.ok(evs.includes("double"), `Expected DoubleClick event, got ${JSON.stringify(evs)}`);
    assert.ok(evs.some((e) => String(e).startsWith("wheel:")), `Expected MouseWheel event, got ${JSON.stringify(evs)}`);
    assert.equal(stateJson.pwdLen, 0, "Password field must remain untouched (0 chars)");
  } finally {
    win32.releaseAll();
    if (originCursor) win32.move(originCursor.x, originCursor.y);
    if (fixtureMeta && fixtureMeta.hwnd) {
      await uia.closeWindow({ hwnd: fixtureMeta.hwnd, selfPid: process.pid }).catch(() => {});
    }
    if (fixtureProc && fixtureProc.exitCode === null) {
      try {
        fixtureProc.kill();
      } catch {}
    }
    uia.close();
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
});

test("Phase 19 Live Windows Acceptance: real verified interactions across Antigravity, Settings, Calculator, Notepad, File Explorer, Chrome, Edge, and VS Code", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Live Windows app integration test runs on win32 only");
    return;
  }
  if (process.env.SKYFALL_NO_LIVE_INPUT === "1") {
    t.skip("Skipped live desktop app launch/SendInput test in non-live suite (SKYFALL_NO_LIVE_INPUT=1)");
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
  const htmlFile = path.join(tmpDir, "skyfall-browser-fixture.html");
  fs.writeFileSync(
    htmlFile,
    "<!doctype html><html><head><meta charset='utf-8'><title>Skyfall Browser Fixture Ready</title></head>" +
      "<body><button id='go' onclick=\"document.title='Skyfall Browser Clicked'\">Verify Action</button></body></html>",
    "utf8"
  );
  const htmlUrl = "file:///" + htmlFile.replace(/\\/g, "/");
  const vscodeFile = path.join(tmpDir, "skyfall-vscode-fixture.md");
  fs.writeFileSync(vscodeFile, "# Skyfall Disposable VS Code Fixture\n", "utf8");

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

    // 2) Windows Settings (SystemSettings / ApplicationFrameHost) — require elementsCount > 0 AND real interaction!
    let settingsWin = (beforeWinsRes.windows || []).find(
      (w) => /systemsettings|applicationframehost/i.test(w.appName) && /settings/i.test(w.title)
    );
    if (!settingsWin) {
      spawn("cmd.exe", ["/c", "start", "", "ms-settings:about"], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      settingsWin = await waitForMatchingWindow({
        uia,
        selfPid: process.pid,
        timeoutMs: 8000,
        matchFn: (w) => /settings/i.test(w.title) && !beforeHwnds.has(Number(w.hwnd)),
      });
      if (settingsWin) spawnedHwnds.push(settingsWin.hwnd);
    }
    assert.ok(settingsWin, "Windows Settings window must open on Windows 11");
    let setSnap = null;
    const setDeadline = Date.now() + 8000;
    while (Date.now() < setDeadline) {
      setSnap = await uia.snapshot({ selfPid: process.pid, targetHwnd: settingsWin.hwnd, maxElements: 90 });
      if (setSnap && setSnap.ok && Array.isArray(setSnap.elements) && setSnap.elements.length > 0) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    const setElems = (setSnap && setSnap.elements) || [];
    assert.ok(setElems.length > 0, `Windows Settings must expose >0 UIA controls (got ${setElems.length})`);
    // Perform a safe, non-mutating interaction: focus the Settings search box or System navigation item
    const searchBox = setElems.find((e) => /find a setting|search/i.test(String(e.title || "")) || /edit/i.test(String(e.role || "")));
    let settingsActOk = false;
    if (searchBox) {
      const act = await uia.act({ n: searchBox.n, action: "focus", windowId: setSnap.windowId || "" });
      settingsActOk = Boolean(act && act.ok);
    } else {
      const navItem = setElems.find((e) => /^(?:system|bluetooth|network|personalization)$/i.test(String(e.title || "").trim()));
      if (navItem) {
        const act = await uia.act({ n: navItem.n, action: "press", windowId: setSnap.windowId || "" });
        settingsActOk = Boolean(act && act.ok);
      }
    }
    resultsMatrix.windowsSettings = {
      verified: Boolean(setElems.length > 0 && settingsActOk),
      hwnd: settingsWin.hwnd,
      elementsCount: setElems.length,
      interactionVerified: settingsActOk,
    };
    assert.equal(resultsMatrix.windowsSettings.verified, true, "Windows Settings must have >0 controls and a verified UIA interaction");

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

    // 4) Notepad: launch on disposable temp file, type verified text, save (Ctrl+S), and verify disposable file on disk!
    const preNoteRes = await uia.windows({ selfPid: process.pid, includeMinimized: true });
    const preNoteSet = new Set((preNoteRes.windows || []).map((w) => Number(w.hwnd)));
    const noteChild = spawn("notepad.exe", [noteFile], { detached: true, stdio: "ignore", windowsHide: false });
    noteChild.unref();
    const noteWin = await waitForMatchingWindow({
      uia,
      selfPid: process.pid,
      timeoutMs: 6000,
      matchFn: (w) => !preNoteSet.has(Number(w.hwnd)) && /notepad/i.test(`${w.appName} ${w.title}`),
    });
    assert.ok(noteWin, "Notepad window must launch and verify");
    spawnedHwnds.push(noteWin.hwnd);
    await uia.moveWindow({ hwnd: noteWin.hwnd, x: 180, y: 180, w: 860, h: 560, activate: true });
    await new Promise((r) => setTimeout(r, 250));
    const noteSnap = await snapshotWithWarmup(noteWin.hwnd, 60);
    await uia.focusApp({ hwnd: noteWin.hwnd, selfPid: process.pid });
    await new Promise((r) => setTimeout(r, 150));
    const liveWin32 = createWin32Driver();
    const noteOriginCursor = liveWin32.getCursorPos();
    const noteEdit =
      (noteSnap.elements || []).find(
        (e) => (/field|document|edit/i.test(String(e.role || "")) || /text editor/i.test(String(e.title || ""))) && e.w > 80 && e.h > 40
      ) ||
      (noteSnap.frame
        ? { cx: Math.round(noteSnap.frame.x + noteSnap.frame.w / 2), cy: Math.round(noteSnap.frame.y + noteSnap.frame.h / 2) }
        : null);
    let notepadEditVerified = false;
    if (noteEdit && Number.isFinite(noteEdit.cx)) {
      if (noteEdit.n) {
        await uia.act({ n: noteEdit.n, action: "focus", windowId: noteSnap.windowId || "" }).catch(() => {});
      }
      liveWin32.clickAt(noteEdit.cx, noteEdit.cy, "left", 1);
      await new Promise((r) => setTimeout(r, 120));
      await liveWin32.typeText(" [Verified]", { charDelayMs: 16 });
      await new Promise((r) => setTimeout(r, 80));
      liveWin32.pressChord("ctrl+s");
      const saveDeadline = Date.now() + 2500;
      while (Date.now() < saveDeadline) {
        const diskText = fs.readFileSync(noteFile, "utf8");
        if (diskText.includes("[Verified]")) {
          notepadEditVerified = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 90));
      }
      if (noteOriginCursor) liveWin32.move(noteOriginCursor.x, noteOriginCursor.y);
    }
    resultsMatrix.notepad = {
      verified: Boolean(noteSnap && noteSnap.ok && (noteSnap.elements || []).length > 0 && notepadEditVerified),
      title: noteWin.title,
      elementsCount: (noteSnap.elements || []).length,
      interactionVerified: notepadEditVerified,
    };
    assert.equal(resultsMatrix.notepad.verified, true, `Notepad disposable edit must verify on disk (${fs.readFileSync(noteFile, "utf8")})`);

    // 5) Windows File Explorer: open disposable temp folder & verify real Explorer window + disposable file item in UIA
    const preExpRes = await uia.windows({ selfPid: process.pid, includeMinimized: true });
    const preExpSet = new Set((preExpRes.windows || []).map((w) => Number(w.hwnd)));
    spawn("explorer.exe", [tmpDir], { detached: true, stdio: "ignore", windowsHide: false }).unref();
    const expWin = await waitForMatchingWindow({
      uia,
      selfPid: process.pid,
      timeoutMs: 6500,
      matchFn: (w) => !preExpSet.has(Number(w.hwnd)) && /explorer/i.test(w.appName),
    });
    assert.ok(expWin, "File Explorer window must open on temp directory");
    spawnedHwnds.push(expWin.hwnd);
    let expSnap = null;
    let expItem = null;
    const expDeadline = Date.now() + 4500;
    while (Date.now() < expDeadline) {
      expSnap = await uia.snapshot({ selfPid: process.pid, targetHwnd: expWin.hwnd, maxElements: 90 });
      expItem = ((expSnap && expSnap.elements) || []).find((e) =>
        /skyfall-(?:live-note|browser-fixture|vscode-fixture)/i.test(String(e.title || ""))
      );
      if (expItem) break;
      await new Promise((r) => setTimeout(r, 220));
    }
    let expActOk = false;
    if (expItem) {
      const act = await uia.act({ n: expItem.n, action: "focus", windowId: expSnap.windowId || "" });
      expActOk = Boolean(act && act.ok);
    }
    resultsMatrix.fileExplorer = {
      verified: Boolean(expSnap && expSnap.ok && (expSnap.elements || []).length > 0 && expItem && expActOk),
      title: (expSnap && expSnap.windowTitle) || expWin.title,
      elementsCount: ((expSnap && expSnap.elements) || []).length,
      disposableItemSeen: Boolean(expItem),
      interactionVerified: expActOk,
    };
    assert.equal(resultsMatrix.fileExplorer.verified, true);

    // 6) Chrome, Edge & VS Code: launch on disposable local fixtures, separate binary_not_installed from window_acquisition_failed,
    //    and perform a real verified UIA interaction in each installed app!
    const browserUserDirs = [];
    for (const spec of [
      {
        key: "chrome",
        appRx: /^chrome$/i,
        candidates: [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          path.join(process.env.LOCALAPPDATA || "", "Google", "Chrome", "Application", "chrome.exe"),
        ],
        makeArgs: () => {
          const prof = path.join(tmpDir, "chrome-prof");
          browserUserDirs.push(prof);
          return [`--user-data-dir=${prof}`, "--no-first-run", "--no-default-browser-check", "--new-window", htmlUrl];
        },
        timeoutMs: 12000,
      },
      {
        key: "edge",
        appRx: /^msedge$/i,
        candidates: [
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ],
        makeArgs: () => ["--new-window", htmlUrl],
        timeoutMs: 12000,
      },
      {
        key: "vscode",
        appRx: /^code$/i,
        candidates: [
          path.join(process.env.LOCALAPPDATA || "", "Programs", "Microsoft VS Code", "Code.exe"),
          "C:\\Program Files\\Microsoft VS Code\\Code.exe",
          "C:\\Program Files (x86)\\Microsoft VS Code\\Code.exe",
        ],
        makeArgs: () => ["--skip-welcome", "--skip-release-notes", "--disable-extensions", "--new-window", vscodeFile],
        timeoutMs: 18000,
      },
    ]) {
      const exePath = spec.candidates.find((p) => p && fs.existsSync(p)) || null;
      if (!exePath) {
        resultsMatrix[spec.key] = { verified: false, installed: false, status: "binary_not_installed" };
        continue;
      }
      const curWins = (await uia.windows({ selfPid: process.pid, includeMinimized: true })).windows || [];
      const preSet = new Set(curWins.map((w) => Number(w.hwnd)));
      spawn(exePath, spec.makeArgs(), { detached: true, stdio: "ignore", windowsHide: false }).unref();
      let win = await waitForMatchingWindow({
        uia,
        selfPid: process.pid,
        timeoutMs: spec.timeoutMs,
        matchFn: (w) => !preSet.has(Number(w.hwnd)) && spec.appRx.test(w.appName),
      });
      if (win) {
        spawnedHwnds.push(win.hwnd);
      } else {
        // Fallback if single-instance app reused an existing window (e.g. VS Code opened tab in running window)
        const afterWins = (await uia.windows({ selfPid: process.pid, includeMinimized: true })).windows || [];
        win = afterWins.find((w) => spec.appRx.test(w.appName)) || null;
      }
      assert.ok(win, `${spec.key} binary exists at "${exePath}" — window_acquisition_failed!`);

      const snap = await snapshotWithWarmup(win.hwnd, 80);
      const elems = (snap && snap.elements) || [];
      assert.ok(elems.length > 0, `${spec.key} must expose >0 UIA controls`);

      // Perform a real verified UIA interaction inside the window
      let interactionOk = false;
      const verifyBtn = elems.find((e) => /verify action/i.test(String(e.title || "")));
      if (verifyBtn) {
        const pressRes = await uia.act({ n: verifyBtn.n, action: "press", windowId: snap.windowId || "" });
        if (pressRes && pressRes.ok) {
          await new Promise((r) => setTimeout(r, 250));
          const postSnap = await uia.snapshot({ selfPid: process.pid, targetHwnd: win.hwnd, maxElements: 40 });
          interactionOk = Boolean(postSnap && /clicked/i.test(String(postSnap.windowTitle || "")));
        }
      }
      if (!interactionOk) {
        const safeTarget =
          elems.find((e) => /address and search|search|skyfall-vscode-fixture|editor/i.test(String(e.title || ""))) ||
          elems.find((e) => e.enabled !== false && !/close/i.test(String(e.title || "")));
        if (safeTarget) {
          const focusAct = await uia.act({ n: safeTarget.n, action: "focus", windowId: snap.windowId || "" });
          interactionOk = Boolean(focusAct && focusAct.ok);
        }
      }

      resultsMatrix[spec.key] = {
        installed: true,
        exePath,
        verified: Boolean(elems.length > 0 && interactionOk),
        hwnd: win.hwnd,
        title: win.title,
        elementsCount: elems.length,
        interactionVerified: interactionOk,
      };
      assert.equal(resultsMatrix[spec.key].verified, true, `${spec.key} UIA snapshot & interaction must succeed`);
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
