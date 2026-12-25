"use strict";

/**
 * Native Windows Win32 FFI layer using koffi (zero C++ compiler required).
 * Implements:
 *  - Per-monitor DPI-aware SendInput (click L/R/M, double, smooth drag, 2D scroll, Unicode typing, key chords)
 *  - Dual-cursor ClipCursor borrowing (adapted from MIT-licensed opensky)
 *  - WDA_EXCLUDEFROMCAPTURE verification
 *  - Foreground window, taskbar transition check, and global key/mouse takeover counters
 */

const VK = {
  backspace: 0x08,
  tab: 0x09,
  enter: 0x0d,
  return: 0x0d,
  shift: 0x10,
  ctrl: 0x11,
  control: 0x11,
  alt: 0x12,
  option: 0x12,
  pause: 0x13,
  capslock: 0x14,
  esc: 0x1b,
  escape: 0x1b,
  space: 0x20,
  pageup: 0x21,
  page_up: 0x21,
  pagedown: 0x22,
  page_down: 0x22,
  end: 0x23,
  home: 0x24,
  left: 0x25,
  up: 0x26,
  right: 0x27,
  down: 0x28,
  insert: 0x2d,
  delete: 0x2e,
  del: 0x2e,
  meta: 0x5b,
  win: 0x5b,
  cmd: 0x11, // map generic cmd -> ctrl on Windows unless explicit meta/win
  super: 0x5b,
  primary: 0x11,
  ";": 0xba,
  "=": 0xbb,
  ",": 0xbc,
  "-": 0xbd,
  ".": 0xbe,
  "/": 0xbf,
  "`": 0xc0,
  "[": 0xdb,
  "\\": 0xdc,
  "]": 0xdd,
  "'": 0xde,
  volume_mute: 0xad,
  volume_down: 0xae,
  volume_up: 0xaf,
  media_next_track: 0xb0,
  media_prev_track: 0xb1,
  media_stop: 0xb2,
  media_play_pause: 0xb3,
  printscreen: 0x2c,
  prtsc: 0x2c,
  apps: 0x5d,
  contextmenu: 0x5d,
  rwin: 0x5c,
  numlock: 0x90,
  scrolllock: 0x91,
  lshift: 0xa0,
  rshift: 0xa1,
  lctrl: 0xa2,
  rctrl: 0xa3,
  lalt: 0xa4,
  ralt: 0xa5,
  browser_back: 0xa6,
  browser_forward: 0xa7,
  browser_refresh: 0xa8,
  multiply: 0x6a,
  add: 0x6b,
  subtract: 0x6d,
  decimal: 0x6e,
  divide: 0x6f,
  plus: 0xbb,
  minus: 0xbd,
  period: 0xbe,
  comma: 0xbc,
  slash: 0xbf,
  semicolon: 0xba,
  quote: 0xde,
  backtick: 0xc0,
};
for (let c = 48; c <= 57; c++) VK[String.fromCharCode(c)] = c;
for (let c = 65; c <= 90; c++) VK[String.fromCharCode(c).toLowerCase()] = c;
for (let n = 1; n <= 24; n++) VK[`f${n}`] = 0x6f + n;
for (let n = 0; n <= 9; n++) VK[`numpad${n}`] = 0x60 + n;

const EXTENDED_VK = new Set([
  0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2c, 0x2d, 0x2e,
  0x5b, 0x5c, 0x5d, 0x6f, 0x90, 0xa3, 0xa5, 0xa6, 0xa7, 0xa8,
  0xad, 0xae, 0xaf, 0xb0, 0xb1, 0xb2, 0xb3,
]);
const BLOCKED_CHORDS = new Set([
  "ctrl+alt+delete",
  "ctrl+alt+del",
  "win+l",
  "meta+l",
  "super+l",
  "alt+f4",
]);

function normalizeChord(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .split("+")
    .map((k) => k.trim())
    .filter(Boolean);
}

function isBlockedChord(raw) {
  const parts = normalizeChord(raw);
  const key = parts.join("+");
  if (BLOCKED_CHORDS.has(key)) return true;
  const set = new Set(parts);
  if ((set.has("ctrl") || set.has("control")) && set.has("alt") && (set.has("delete") || set.has("del"))) {
    return true;
  }
  if ((set.has("win") || set.has("meta") || set.has("super")) && set.has("l")) {
    return true;
  }
  return false;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createWin32Driver(koffiModule) {
  if (process.platform !== "win32") {
    throw new Error("Skyfall Win32 driver requires Windows");
  }
  const koffi = koffiModule || require("koffi");
  const user32 = koffi.load("user32.dll");

  // Ensure Per-Monitor DPI v2 awareness in standalone Node workers as well as Electron so
  // GetSystemMetrics(76..79), GetCursorPos, SetCursorPos, and SendInput match skyfall-uia.exe physical coordinates!
  if (!koffiModule) {
    try {
      const SetProcessDpiAwarenessContext = user32.func("int SetProcessDpiAwarenessContext(intptr_t value)");
      if (!SetProcessDpiAwarenessContext(-4)) {
        SetProcessDpiAwarenessContext(-3);
      }
    } catch {
      try {
        const SetProcessDPIAware = user32.func("int SetProcessDPIAware()");
        SetProcessDPIAware();
      } catch {}
    }
  }

  const SetCursorPos = user32.func("int SetCursorPos(int x, int y)");
  const GetCursorPos = user32.func("int GetCursorPos(_Out_ uint8_t *pt)");
  const SendInput = user32.func("uint32_t SendInput(uint32_t count, const void *inputs, int cbSize)");
  const GetForegroundWindow = user32.func("void *GetForegroundWindow()");
  const GetWindowTextW = user32.func("int GetWindowTextW(void *hwnd, _Out_ uint8_t *buf, int maxCount)");
  const SetForegroundWindow = user32.func("int SetForegroundWindow(void *hwnd)");
  const GetClassNameW = user32.func("int GetClassNameW(void *hwnd, _Out_ uint8_t *buf, int maxCount)");
  const GetAsyncKeyState = user32.func("int16_t GetAsyncKeyState(int vKey)");
  const GetSystemMetrics = user32.func("int GetSystemMetrics(int nIndex)");
  const ClipCursor = user32.func("int ClipCursor(const void *rect)");
  const GetWindowDisplayAffinity = user32.func("int GetWindowDisplayAffinity(void *hwnd, _Out_ uint32_t *affinity)");
  const SetWindowDisplayAffinity = user32.func("int SetWindowDisplayAffinity(void *hwnd, uint32_t affinity)");
  const WindowFromPoint = user32.func("void * __stdcall WindowFromPoint(int x, int y)");
  const GetAncestor = user32.func("void * __stdcall GetAncestor(void *hwnd, uint32_t flags)");
  const GetWindowThreadProcessId = user32.func("uint32_t GetWindowThreadProcessId(void *hwnd, _Out_ uint32_t *pid)");
  const IsWindow = user32.func("int IsWindow(void *hwnd)");

  // INPUT struct on x64 Windows is 40 bytes.
  const INPUT_SIZE = 40;
  const INPUT_MOUSE = 0;
  const INPUT_KEYBOARD = 1;
  const MOUSEEVENTF_MOVE = 0x0001;
  const MOUSEEVENTF_LEFTDOWN = 0x0002;
  const MOUSEEVENTF_LEFTUP = 0x0004;
  const MOUSEEVENTF_RIGHTDOWN = 0x0008;
  const MOUSEEVENTF_RIGHTUP = 0x0010;
  const MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  const MOUSEEVENTF_MIDDLEUP = 0x0040;
  const MOUSEEVENTF_WHEEL = 0x0800;
  const MOUSEEVENTF_HWHEEL = 0x1000;
  const MOUSEEVENTF_VIRTUALDESK = 0x4000;
  const MOUSEEVENTF_ABSOLUTE = 0x8000;
  const KEYEVENTF_EXTENDEDKEY = 0x0001;
  const KEYEVENTF_KEYUP = 0x0002;
  const KEYEVENTF_UNICODE = 0x0004;
  const SKYFALL_EXTRA_INFO = 0x534b5946; // "SKYF" tag so our own hooks/monitors can distinguish synthetic events

  const heldKeys = new Set();
  const heldKeyOwners = new Map(); // vkCode -> ownerId string
  const keyHoldTimers = new Map(); // vkCode -> timer
  let heldMouseButton = null;
  let heldMouseOwner = null;
  let dragOrigin = null;
  let heldRecoveryTimer = null;
  let heldRecoveryAttempts = 0;
  const MAX_RECOVERY_TICKS = 5;
  const RECOVERY_INTERVAL_MS = 60;
  let lastCleanupReport = {
    ok: true,
    status: "clean",
    released: [],
    alreadyReleased: [],
    failed: [],
    remaining: [],
    retryAttempts: 0,
  };
  let cursorSpeedMode = "fast"; // "fast" | "deliberate" | "instant"
  let lastAgentCursor = null; // { x, y, at } for distinguishing SKYF agent pointer motion from physical user takeover
  let activeInjectionCount = 0;

  function virtualDesktopBounds() {
    return {
      x: GetSystemMetrics(76), // SM_XVIRTUALSCREEN
      y: GetSystemMetrics(77), // SM_YVIRTUALSCREEN
      w: Math.max(1, GetSystemMetrics(78)), // SM_CXVIRTUALSCREEN
      h: Math.max(1, GetSystemMetrics(79)), // SM_CYVIRTUALSCREEN
    };
  }

  function buildMouseInput(dx, dy, mouseData, dwFlags) {
    const buf = Buffer.alloc(INPUT_SIZE);
    buf.writeUInt32LE(INPUT_MOUSE, 0);
    // On x64, MOUSEINPUT starts at offset 8: dx(4), dy(4), mouseData(4), dwFlags(4), time(4), pad(4), dwExtraInfo(8)
    buf.writeInt32LE(dx, 8);
    buf.writeInt32LE(dy, 12);
    buf.writeUInt32LE(mouseData >>> 0, 16);
    buf.writeUInt32LE(dwFlags >>> 0, 20);
    buf.writeUInt32LE(0, 24);
    buf.writeBigUInt64LE(BigInt(SKYFALL_EXTRA_INFO), 32);
    return buf;
  }

  function toAbsCoords(x, y) {
    const v = virtualDesktopBounds();
    const nx = Math.round(((x - v.x) * 65535) / Math.max(1, v.w - 1));
    const ny = Math.round(((y - v.y) * 65535) / Math.max(1, v.h - 1));
    return {
      nx: Math.max(0, Math.min(65535, nx)),
      ny: Math.max(0, Math.min(65535, ny)),
    };
  }

  function sendRaw(inputs) {
    const combined = Buffer.concat(inputs);
    const sent = SendInput(inputs.length, combined, INPUT_SIZE);
    if (sent !== inputs.length) {
      const err = new Error("Windows UIPI blocked input to the target window (may be elevated/admin).");
      err.sentCount = Number(sent) || 0;
      throw err;
    }
    return sent;
  }

  function stopHeldRecovery() {
    if (heldRecoveryTimer) {
      clearTimeout(heldRecoveryTimer);
      heldRecoveryTimer = null;
    }
    heldRecoveryAttempts = 0;
  }

  function scheduleHeldRecovery() {
    if (!heldMouseButton && heldKeys.size === 0) {
      stopHeldRecovery();
      return;
    }
    if (heldRecoveryTimer || heldRecoveryAttempts >= MAX_RECOVERY_TICKS) {
      return;
    }
    heldRecoveryTimer = setTimeout(() => {
      heldRecoveryTimer = null;
      if (!heldMouseButton && heldKeys.size === 0) {
        heldRecoveryAttempts = 0;
        return;
      }
      heldRecoveryAttempts += 1;
      const res = releaseAll({ maxAttempts: 1, scheduleRecovery: false });
      if (res.ok) {
        heldRecoveryAttempts = 0;
      } else if (heldRecoveryAttempts < MAX_RECOVERY_TICKS) {
        scheduleHeldRecovery();
      }
    }, RECOVERY_INTERVAL_MS);
    if (heldRecoveryTimer && typeof heldRecoveryTimer.unref === "function") {
      heldRecoveryTimer.unref();
    }
  }

  function buttonFlags(button) {
    if (button === "right") return [MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP];
    if (button === "middle") return [MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP];
    return [MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP];
  }

  function getCursorPos() {
    const buf = Buffer.alloc(8);
    if (!GetCursorPos(buf)) return { x: 0, y: 0 };
    return { x: buf.readInt32LE(0), y: buf.readInt32LE(4) };
  }

  function move(x, y) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    const { nx, ny } = toAbsCoords(ix, iy);
    lastAgentCursor = { x: ix, y: iy, at: Date.now() };
    sendRaw([buildMouseInput(nx, ny, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)]);
    SetCursorPos(ix, iy);
  }

  function setCursorSpeed(speed = "fast") {
    const sp = String(speed || "").trim().toLowerCase();
    if (sp === "fast" || sp === "deliberate" || sp === "instant") {
      cursorSpeedMode = sp;
    }
    return cursorSpeedMode;
  }

  /**
   * Smooth cubic ease-out cursor glide respecting cursorSpeed ("fast" ~30ms, "deliberate" ~175ms, "instant" 0ms).
   */
  async function smoothMove(x, y, { speed = null, shouldStop = null } = {}) {
    const mode = String(speed || cursorSpeedMode || "fast").toLowerCase();
    const destX = Math.round(x);
    const destY = Math.round(y);
    if (mode === "instant") {
      move(destX, destY);
      return { ok: true, x: destX, y: destY, steps: 1 };
    }
    const start = getCursorPos();
    const dist = Math.hypot(destX - start.x, destY - start.y);
    if (dist < 6) {
      move(destX, destY);
      return { ok: true, x: destX, y: destY, steps: 1 };
    }
    const steps = mode === "deliberate" ? 16 : 6;
    const stepDelayMs = mode === "deliberate" ? 11 : 5;
    for (let i = 1; i <= steps; i++) {
      if (typeof shouldStop === "function" && shouldStop()) {
        return { ok: false, interrupted: true, steps: i - 1 };
      }
      const t = i / steps;
      const ease = 1 - Math.pow(1 - t, 3);
      const cx = Math.round(start.x + (destX - start.x) * ease);
      const cy = Math.round(start.y + (destY - start.y) * ease);
      move(cx, cy);
      if (i < steps) await sleep(stepDelayMs);
    }
    return { ok: true, x: destX, y: destY, steps };
  }

  async function hover(x, y, { smooth = true, speed = null, dwellMs = 35, shouldStop = null, token = null } = {}) {
    const stopFn = () => Boolean((token && token.cancelled) || (shouldStop && shouldStop()));
    if (stopFn()) return { ok: false, interrupted: true };
    if (smooth) {
      const mv = await smoothMove(x, y, { speed, shouldStop: stopFn });
      if (!mv.ok) return mv;
    } else {
      move(x, y);
    }
    if (dwellMs > 0) await sleep(Math.min(1000, dwellMs));
    if (stopFn()) return { ok: false, interrupted: true };
    return { ok: true, x: Math.round(x), y: Math.round(y) };
  }

  function pinCursor(x, y) {
    const rect = Buffer.alloc(16);
    const ix = Math.round(x);
    const iy = Math.round(y);
    rect.writeInt32LE(ix, 0);
    rect.writeInt32LE(iy, 4);
    rect.writeInt32LE(ix + 1, 8);
    rect.writeInt32LE(iy + 1, 12);
    ClipCursor(rect);
  }

  function unpinCursor() {
    ClipCursor(null);
  }

  function clickAt(x, y, button = "left", count = 1) {
    const [downFlag, upFlag] = buttonFlags(button);
    const ix = Math.round(x);
    const iy = Math.round(y);
    const { nx, ny } = toAbsCoords(ix, iy);
    const base = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    lastAgentCursor = { x: ix, y: iy, at: Date.now() };
    const reps = Math.max(1, Math.min(3, count));
    const events = [];
    for (let i = 0; i < reps; i++) {
      events.push(buildMouseInput(nx, ny, 0, base | downFlag));
      events.push(buildMouseInput(nx, ny, 0, base | upFlag));
    }
    try {
      sendRaw(events);
      heldMouseButton = null;
    } catch (err) {
      const sentCount = err && typeof err.sentCount === "number" ? err.sentCount : 1;
      if (sentCount % 2 === 1) {
        heldMouseButton = button;
        const rel = releaseAll();
        err.cleanup = rel.cleanup || rel;
      }
      throw err;
    }
  }

  /**
   * Dual-cursor borrowing: moves cursor to target, pins with ClipCursor so a moving hand
   * cannot deflect the click, executes action, unpins, and restores the user's cursor.
   */
  async function borrowAndAct(x, y, fn) {
    const before = getCursorPos();
    const ix = Math.round(x);
    const iy = Math.round(y);
    try {
      move(ix, iy);
      pinCursor(ix, iy);
      await sleep(12);
      const res = await fn(ix, iy);
      await sleep(22);
      return res;
    } finally {
      unpinCursor();
      try {
        lastAgentCursor = { x: before.x, y: before.y, at: Date.now() };
        SetCursorPos(before.x, before.y);
      } catch {}
    }
  }

  async function drag(x1, y1, x2, y2, buttonOrOpts = "left", stepsArg = 14) {
    const opts =
      buttonOrOpts && typeof buttonOrOpts === "object"
        ? buttonOrOpts
        : { button: buttonOrOpts, steps: stepsArg };
    const button = opts.button || "left";
    const mode = String(opts.speed || cursorSpeedMode || "fast").toLowerCase();
    const steps = Math.max(2, Math.min(60, Number(opts.steps) || (mode === "deliberate" ? 22 : 14)));
    const stepDelayMs = Math.max(2, Number(opts.stepDelayMs) || (mode === "deliberate" ? 14 : 10));
    const rawStop = typeof opts.shouldStop === "function" ? opts.shouldStop : null;
    const token = opts.token || null;
    const ownerId = opts.ownerId ? String(opts.ownerId) : null;
    const shouldStop = () => Boolean((token && token.cancelled) || (rawStop && rawStop()));

    const [downFlag, upFlag] = buttonFlags(button);
    const start = toAbsCoords(Math.round(x1), Math.round(y1));
    const base = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    if (token && token.cancelled) {
      return { ok: false, interrupted: true };
    }
    activeInjectionCount++;
    try {
      lastAgentCursor = { x: Math.round(x1), y: Math.round(y1), at: Date.now() };
      sendRaw([buildMouseInput(start.nx, start.ny, 0, base | downFlag)]);
      dragOrigin = { x: Math.round(x1), y: Math.round(y1) };
      heldMouseButton = button;
      heldMouseOwner = ownerId;
      for (let i = 1; i <= steps; i++) {
        if (shouldStop && shouldStop()) {
          // Abort safely: return pointer to dragOrigin and release button
          const rel = ownerId ? releaseOwnedBy(ownerId) : releaseAll();
          return {
            ok: false,
            interrupted: true,
            ...(rel.ok === false ? { error: "input_release_failed" } : {}),
            cleanup: rel.cleanup || rel,
          };
        }
        const t = i / steps;
        const cx = Math.round(x1 + (x2 - x1) * t);
        const cy = Math.round(y1 + (y2 - y1) * t);
        lastAgentCursor = { x: cx, y: cy, at: Date.now() };
        const abs = toAbsCoords(cx, cy);
        sendRaw([buildMouseInput(abs.nx, abs.ny, 0, base)]);
        await sleep(stepDelayMs);
      }
      lastAgentCursor = { x: Math.round(x2), y: Math.round(y2), at: Date.now() };
      const end = toAbsCoords(Math.round(x2), Math.round(y2));
      sendRaw([buildMouseInput(end.nx, end.ny, 0, base | upFlag)]);
      heldMouseButton = null;
      heldMouseOwner = null;
      dragOrigin = null;
      return { ok: true };
    } catch (err) {
      if (heldMouseButton || heldKeys.size > 0) {
        const rel = ownerId ? releaseOwnedBy(ownerId) : releaseAll();
        err.cleanup = rel.cleanup || rel;
      }
      throw err;
    } finally {
      activeInjectionCount = Math.max(0, activeInjectionCount - 1);
    }
  }

  async function selectDrag(x1, y1, x2, y2, opts = {}) {
    return drag(x1, y1, x2, y2, { ...opts, button: "left" });
  }

  function scroll(dx, dy) {
    const events = [];
    if (dy) {
      // Positive dy in command grammar means scroll down -> negative wheel delta on Windows.
      const wheel = Math.max(-3600, Math.min(3600, Math.round(-dy)));
      events.push(buildMouseInput(0, 0, wheel, MOUSEEVENTF_WHEEL));
    }
    if (dx) {
      const hwheel = Math.max(-3600, Math.min(3600, Math.round(dx)));
      events.push(buildMouseInput(0, 0, hwheel, MOUSEEVENTF_HWHEEL));
    }
    if (events.length) sendRaw(events);
  }

  function buildKeyInput(code, down, unicode = false) {
    const buf = Buffer.alloc(INPUT_SIZE);
    buf.writeUInt32LE(INPUT_KEYBOARD, 0);
    // KEYBDINPUT on x64 starts at offset 8: wVk(2), wScan(2), dwFlags(4), time(4), pad(4), dwExtraInfo(8)
    if (unicode) {
      buf.writeUInt16LE(0, 8);
      buf.writeUInt16LE(code, 10);
    } else {
      buf.writeUInt16LE(code, 8);
      buf.writeUInt16LE(0, 10);
    }
    let flags = unicode ? KEYEVENTF_UNICODE : EXTENDED_VK.has(code) ? KEYEVENTF_EXTENDEDKEY : 0;
    if (!down) flags |= KEYEVENTF_KEYUP;
    buf.writeUInt32LE(flags, 12);
    buf.writeBigUInt64LE(BigInt(SKYFALL_EXTRA_INFO), 24);
    return buf;
  }

  function key(vkCode, down, ownerId = null) {
    sendRaw([buildKeyInput(vkCode, down, false)]);
    if (down) {
      heldKeys.add(vkCode);
      if (ownerId) heldKeyOwners.set(vkCode, String(ownerId));
    } else {
      heldKeys.delete(vkCode);
      heldKeyOwners.delete(vkCode);
    }
  }

  function pressChord(chordStr) {
    if (isBlockedChord(chordStr)) {
      throw new Error(`Blocked system shortcut: ${chordStr}`);
    }
    const parts = normalizeChord(chordStr);
    if (!parts.length || parts.length > 5) {
      throw new Error(`Invalid key chord: ${chordStr}`);
    }
    const codes = parts.map((p) => {
      if (!Object.prototype.hasOwnProperty.call(VK, p)) {
        throw new Error(`Unknown key in chord: ${p}`);
      }
      return VK[p];
    });
    const events = [];
    for (const code of codes) {
      events.push(buildKeyInput(code, true, false));
    }
    for (let i = codes.length - 1; i >= 0; i--) {
      events.push(buildKeyInput(codes[i], false, false));
    }
    try {
      sendRaw(events);
    } catch (err) {
      const sentCount = err && typeof err.sentCount === "number" ? err.sentCount : 0;
      if (sentCount > 0) {
        const downCount = Math.min(codes.length, sentCount);
        for (let i = 0; i < downCount; i++) {
          heldKeys.add(codes[i]);
        }
        const upSent = Math.max(0, sentCount - codes.length);
        for (let j = 0; j < upSent; j++) {
          const releasedCode = codes[codes.length - 1 - j];
          heldKeys.delete(releasedCode);
        }
        const rel = releaseAll();
        err.cleanup = rel.cleanup || rel;
      }
      throw err;
    }
  }

  function holdKey(keyName, { maxHoldMs = 5000, ownerId = null } = {}) {
    const norm = String(keyName || "").trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(VK, norm)) {
      throw new Error(`Unknown key to hold: ${keyName}`);
    }
    if (isBlockedChord(norm)) {
      throw new Error(`Blocked key hold: ${keyName}`);
    }
    const vkCode = VK[norm];
    if (keyHoldTimers.has(vkCode)) {
      clearTimeout(keyHoldTimers.get(vkCode));
      keyHoldTimers.delete(vkCode);
    }
    key(vkCode, true, ownerId);
    const boundedMs = Math.max(50, Math.min(15000, Number(maxHoldMs) || 5000));
    const t = setTimeout(() => {
      keyHoldTimers.delete(vkCode);
      if (heldKeys.has(vkCode)) {
        releaseKey(norm);
      }
    }, boundedMs);
    if (typeof t.unref === "function") t.unref();
    keyHoldTimers.set(vkCode, t);
    return { ok: true, key: norm, vk: vkCode, maxHoldMs: boundedMs };
  }

  function releaseKey(keyName, opts = {}) {
    const norm = String(keyName || "").trim().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(VK, norm)) {
      throw new Error(`Unknown key to release: ${keyName}`);
    }
    const maxAttempts = Math.max(1, Math.min(5, Number(opts && opts.maxAttempts) || 2));
    const vkCode = VK[norm];
    if (keyHoldTimers.has(vkCode)) {
      clearTimeout(keyHoldTimers.get(vkCode));
      keyHoldTimers.delete(vkCode);
    }
    // Only emit keyup for keys owned by Skyfall's held-key registry so cleanup
    // never releases unrelated physical input held by the user.
    const wasHeld = heldKeys.has(vkCode);
    const label = `vk:${vkCode}`;
    if (!wasHeld) {
      const remainingNow = [
        ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
        ...[...heldKeys].map((k) => `vk:${k}`),
      ];
      return {
        ok: true,
        status: "already_released",
        key: norm,
        vk: vkCode,
        released: false,
        releasedInputs: [],
        alreadyReleased: [label],
        failed: [],
        remaining: remainingNow,
        retryAttempts: 0,
      };
    }

    let retryAttempts = 0;
    let succeeded = false;
    let lastError = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (attempt > 1) retryAttempts += 1;
      try {
        sendRaw([buildKeyInput(vkCode, false, false)]);
        heldKeys.delete(vkCode);
        heldKeyOwners.delete(vkCode);
        succeeded = true;
        break;
      } catch (err) {
        lastError = String((err && err.message) || err || "release_failed");
      }
    }

    const remaining = [
      ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
      ...[...heldKeys].map((k) => `vk:${k}`),
    ];
    if (!succeeded && opts.scheduleRecovery !== false) {
      scheduleHeldRecovery();
    } else if (remaining.length === 0) {
      stopHeldRecovery();
    }
    const report = {
      ok: succeeded,
      status: succeeded ? "released" : "failed",
      ...(succeeded ? {} : { error: "input_release_failed", detail: lastError }),
      key: norm,
      vk: vkCode,
      released: succeeded,
      releasedInputs: succeeded ? [label] : [],
      alreadyReleased: [],
      failed: succeeded ? [] : [label],
      remaining,
      retryAttempts,
    };
    lastCleanupReport = {
      ok: report.ok,
      status: report.status,
      released: report.releasedInputs,
      alreadyReleased: report.alreadyReleased,
      failed: report.failed,
      remaining: report.remaining,
      retryAttempts: report.retryAttempts,
      ...(report.error ? { error: report.error } : {}),
    };
    return report;
  }

  function releaseOwnedBy(ownerId, opts = {}) {
    const owner = ownerId ? String(ownerId) : "";
    if (!owner) {
      return {
        ok: true,
        status: "clean",
        released: [],
        alreadyReleased: [],
        failed: [],
        remaining: [
          ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
          ...[...heldKeys].map((k) => `vk:${k}`),
        ],
        retryAttempts: 0,
      };
    }
    const maxAttempts = Math.max(1, Math.min(5, Number(opts.maxAttempts) || 2));
    const released = [];
    const failed = [];
    let retryAttempts = 0;

    if (heldMouseButton && heldMouseOwner === owner) {
      const btnName = heldMouseButton;
      const mouseLabel = `mouse:${btnName}`;
      const [, upFlag] = buttonFlags(btnName);
      let mouseReleased = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1) retryAttempts += 1;
        try {
          if (attempt === 1 && dragOrigin && typeof toAbsCoords === "function") {
            const orig = toAbsCoords(dragOrigin.x, dragOrigin.y);
            const base = 0x0001 | 0x8000 | 0x4000;
            sendRaw([buildMouseInput(orig.nx, orig.ny, 0, base), buildMouseInput(orig.nx, orig.ny, 0, base | upFlag)]);
          } else {
            sendRaw([buildMouseInput(0, 0, 0, upFlag)]);
          }
          mouseReleased = true;
          break;
        } catch {}
      }
      if (mouseReleased) {
        released.push(mouseLabel);
        heldMouseButton = null;
        heldMouseOwner = null;
        dragOrigin = null;
        unpinCursor();
      } else {
        failed.push(mouseLabel);
      }
    }

    for (const vk of [...heldKeys]) {
      if (heldKeyOwners.get(vk) !== owner) continue;
      if (keyHoldTimers.has(vk)) {
        clearTimeout(keyHoldTimers.get(vk));
        keyHoldTimers.delete(vk);
      }
      const keyLabel = `vk:${vk}`;
      let keyReleased = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1) retryAttempts += 1;
        try {
          sendRaw([buildKeyInput(vk, false, false)]);
          keyReleased = true;
          break;
        } catch {}
      }
      if (keyReleased) {
        heldKeys.delete(vk);
        if (typeof heldKeyOwners !== "undefined" && heldKeyOwners) heldKeyOwners.delete(vk);
        released.push(keyLabel);
      } else {
        failed.push(keyLabel);
      }
    }

    const remaining = [
      ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
      ...[...heldKeys].map((k) => `vk:${k}`),
    ];
    if (failed.length > 0 && opts.scheduleRecovery !== false) {
      scheduleHeldRecovery();
    } else if (remaining.length === 0) {
      stopHeldRecovery();
    }
    const ok = failed.length === 0;
    return {
      ok,
      status: ok ? (released.length > 0 ? "released" : "clean") : "failed",
      ...(ok ? {} : { error: "input_release_failed" }),
      released,
      alreadyReleased: [],
      failed,
      remaining,
      retryAttempts,
    };
  }

  async function typeText(text, { charDelayMs = 16, shouldStop = null, token = null, ownerId = null } = {}) {
    // Normalize CRLF -> LF so Windows apps never receive double Enter on multi-line text!
    const str = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    let insertedText = "";
    let insertedChars = 0;
    const stopCheck = () => Boolean((token && token.cancelled) || (shouldStop && shouldStop()));

    activeInjectionCount++;
    try {
      for (let i = 0; i < str.length; i++) {
        if (stopCheck()) {
          const rel = ownerId
            ? releaseOwnedBy(ownerId)
            : heldMouseButton || heldKeys.size > 0
              ? releaseAll()
              : { ok: true, status: "clean", released: [], alreadyReleased: [], failed: [], remaining: [], retryAttempts: 0 };
          return {
            ok: false,
            interrupted: true,
            ...(rel.ok === false ? { error: "input_release_failed" } : {}),
            cleanup: rel.cleanup || rel,
            insertedChars,
            insertedText,
          };
        }
        const hi = str.charCodeAt(i);
        if (hi === 10) {
          key(VK.enter, true);
          key(VK.enter, false);
          insertedText += "\n";
          insertedChars += 1;
        } else if (hi === 9) {
          key(VK.tab, true);
          key(VK.tab, false);
          insertedText += "\t";
          insertedChars += 1;
        } else if (hi >= 0xd800 && hi <= 0xdbff && i + 1 < str.length) {
          const lo = str.charCodeAt(i + 1);
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            // Send UTF-16 surrogate pair atomically in one SendInput call so emoji/non-BMP glyphs never tear!
            sendRaw([
              buildKeyInput(hi, true, true),
              buildKeyInput(lo, true, true),
              buildKeyInput(hi, false, true),
              buildKeyInput(lo, false, true),
            ]);
            insertedText += str.slice(i, i + 2);
            insertedChars += 1;
            i++;
          } else {
            sendRaw([buildKeyInput(hi, true, true), buildKeyInput(hi, false, true)]);
            insertedText += str[i];
            insertedChars += 1;
          }
        } else {
          sendRaw([buildKeyInput(hi, true, true), buildKeyInput(hi, false, true)]);
          insertedText += str[i];
          insertedChars += 1;
        }
        if (charDelayMs > 0) await sleep(charDelayMs);
      }
      return { ok: true, interrupted: false, insertedChars, insertedText };
    } catch (err) {
      const rel = ownerId ? releaseOwnedBy(ownerId) : releaseAll();
      err.cleanup = rel.cleanup || rel;
      throw err;
    } finally {
      activeInjectionCount = Math.max(0, activeInjectionCount - 1);
    }
  }

  function releaseAll() {
    const opts = arguments[0] && typeof arguments[0] === "object" ? arguments[0] : {};
    const maxAttempts = Math.max(1, Math.min(5, Number(opts.maxAttempts) || 2));
    unpinCursor();
    if (typeof clearTimeout === "function") {
      for (const timer of keyHoldTimers.values()) {
        clearTimeout(timer);
      }
    }
    keyHoldTimers.clear();

    const released = [];
    const alreadyReleased = [];
    const failed = [];
    let retryAttempts = 0;

    if (heldMouseButton) {
      const btnName = heldMouseButton;
      const mouseLabel = `mouse:${btnName}`;
      const [, upFlag] = buttonFlags(btnName);
      let mouseReleased = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1) retryAttempts += 1;
        try {
          if (attempt === 1 && dragOrigin && typeof toAbsCoords === "function") {
            // Drag back to press origin before releasing on abort (freefall safety rule).
            const orig = toAbsCoords(dragOrigin.x, dragOrigin.y);
            const base = 0x0001 | 0x8000 | 0x4000;
            sendRaw([buildMouseInput(orig.nx, orig.ny, 0, base), buildMouseInput(orig.nx, orig.ny, 0, base | upFlag)]);
          } else {
            sendRaw([buildMouseInput(0, 0, 0, upFlag)]);
          }
          mouseReleased = true;
          break;
        } catch {}
      }
      if (mouseReleased) {
        released.push(mouseLabel);
        heldMouseButton = null;
        if (typeof heldMouseOwner !== "undefined") heldMouseOwner = null;
        dragOrigin = null;
      } else {
        failed.push(mouseLabel);
      }
    }

    for (const vk of [...heldKeys]) {
      const keyLabel = `vk:${vk}`;
      let keyReleased = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (attempt > 1) retryAttempts += 1;
        try {
          sendRaw([buildKeyInput(vk, false, false)]);
          keyReleased = true;
          break;
        } catch {}
      }
      if (keyReleased) {
        heldKeys.delete(vk);
        if (typeof heldKeyOwners !== "undefined" && heldKeyOwners) heldKeyOwners.delete(vk);
        released.push(keyLabel);
      } else {
        failed.push(keyLabel);
      }
    }

    const remaining = [
      ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
      ...[...heldKeys].map((k) => `vk:${k}`),
    ];
    const ok = remaining.length === 0 && failed.length === 0;
    const status = !ok
      ? released.length > 0
        ? "partial_failure"
        : "failed"
      : released.length > 0
        ? "released"
        : "clean";
    const cleanup = {
      ok,
      status,
      ...(ok ? {} : { error: "input_release_failed" }),
      released: [...released],
      alreadyReleased,
      failed,
      remaining,
      retryAttempts,
    };
    if (typeof lastCleanupReport !== "undefined") {
      lastCleanupReport = cleanup;
    }
    if (!ok && opts.scheduleRecovery !== false && typeof scheduleHeldRecovery === "function") {
      scheduleHeldRecovery();
    } else if (ok && typeof stopHeldRecovery === "function") {
      stopHeldRecovery();
    }
    Object.defineProperties(released, {
      ok: { value: ok, enumerable: false, configurable: true },
      status: { value: status, enumerable: false, configurable: true },
      alreadyReleased: { value: alreadyReleased, enumerable: false, configurable: true },
      failed: { value: failed, enumerable: false, configurable: true },
      remaining: { value: remaining, enumerable: false, configurable: true },
      retryAttempts: { value: retryAttempts, enumerable: false, configurable: true },
      cleanup: { value: cleanup, enumerable: false, configurable: true },
    });
    return released;
  }

  function isKeyDown(vk) {
    return (GetAsyncKeyState(vk) & 0x8000) !== 0;
  }

  function isEscapeDown() {
    return isKeyDown(0x1b);
  }

  function isAnyUserModifierDown() {
    const modVks = [0x10, 0x11, 0x12, 0x5b, 0x5c, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5];
    for (const vk of modVks) {
      if (isKeyDown(vk) && !heldKeys.has(vk) && !heldKeys.has(0x10) && !heldKeys.has(0x11) && !heldKeys.has(0x12)) {
        return true;
      }
    }
    return false;
  }

  function isAnyUserKeyDown() {
    // Letters, digits, Space, Enter, Backspace, Tab, Arrows, F1-F24, OEM punctuation (exclude Esc which has dedicated kill switch)
    for (let vk = 0x08; vk <= 0x0d; vk++) if (isKeyDown(vk) && !heldKeys.has(vk)) return true;
    for (let vk = 0x20; vk <= 0x2e; vk++) if (isKeyDown(vk) && !heldKeys.has(vk)) return true;
    for (let vk = 0x30; vk <= 0x5a; vk++) if (isKeyDown(vk) && !heldKeys.has(vk)) return true;
    for (let vk = 0x70; vk <= 0x87; vk++) if (isKeyDown(vk) && !heldKeys.has(vk)) return true;
    for (let vk = 0xba; vk <= 0xde; vk++) if (isKeyDown(vk) && !heldKeys.has(vk)) return true;
    return false;
  }

  function isInjectingInput() {
    return Boolean(activeInjectionCount > 0 || heldMouseButton !== null || heldKeys.size > 0);
  }

  function isAnyMouseButtonDown() {
    return [0x01, 0x02, 0x04].some((vk) => isKeyDown(vk));
  }

  function isTaskbarTransition(hwnd) {
    if (!hwnd) return true;
    const buf = Buffer.alloc(128);
    const len = GetClassNameW(hwnd, buf, 64);
    if (!len) return false;
    const name = buf.toString("utf16le", 0, len * 2);
    return /^Shell_(?:Secondary)?TrayWnd$/.test(name);
  }

  function excludeWindowFromCapture(nativeHandleBuf) {
    try {
      const ptr = koffi.decode(nativeHandleBuf, "void *");
      // WDA_EXCLUDEFROMCAPTURE = 0x00000011 (Windows 10 2004+ / Windows 11)
      SetWindowDisplayAffinity(ptr, 0x11);
      const out = [0];
      return Boolean(GetWindowDisplayAffinity(ptr, out)) && out[0] === 0x11;
    } catch {
      return false;
    }
  }

  return {
    VK,
    getCursorPos,
    getForegroundWindow: () => GetForegroundWindow(),
    getForegroundTitle: () => {
      const hwnd = GetForegroundWindow();
      if (!hwnd) return "";
      const buf = Buffer.alloc(8192);
      const count = GetWindowTextW(hwnd, buf, buf.length / 2);
      return buf.toString("utf16le", 0, count * 2);
    },
    getForegroundHwnd: () => {
      try {
        const p = GetForegroundWindow();
        if (!p) return 0;
        return typeof koffi.address === "function" ? Number(koffi.address(p)) : 0;
      } catch {
        return 0;
      }
    },
    windowFromPoint: (x, y) => {
      try {
        const p = WindowFromPoint(Number(x) || 0, Number(y) || 0);
        if (!p) return 0;
        return typeof koffi.address === "function" ? Number(koffi.address(p)) : 0;
      } catch {
        return 0;
      }
    },
    getRootHwnd: (hwnd) => {
      try {
        if (!hwnd) return 0;
        const root = GetAncestor(hwnd, 2);
        if (!root) return 0;
        return typeof koffi.address === "function" ? Number(koffi.address(root)) : 0;
      } catch {
        return 0;
      }
    },
    getWindowPid: (hwnd) => {
      try {
        if (!hwnd) return 0;
        const out = [0];
        GetWindowThreadProcessId(hwnd, out);
        return Number(out[0] || 0);
      } catch {
        return 0;
      }
    },
    isWindow: (hwnd) => {
      try {
        return Boolean(hwnd) && Boolean(IsWindow(hwnd));
      } catch {
        return false;
      }
    },
    setForegroundWindow: (hwnd) => SetForegroundWindow(hwnd),
    isTaskbarTransition,
    excludeWindowFromCapture,
    move,
    smoothMove,
    hover,
    setCursorSpeed,
    getCursorSpeed: () => cursorSpeedMode,
    pinCursor,
    unpinCursor,
    clickAt,
    borrowAndAct,
    drag,
    selectDrag,
    scroll,
    key,
    holdKey,
    releaseKey,
    pressChord,
    typeText,
    releaseOwnedBy,
    releaseAll,
    releaseAllDetailed: (opts) => {
      const r = releaseAll(opts);
      return r.cleanup;
    },
    cleanupStatus: () => ({
      ...lastCleanupReport,
      remaining: [
        ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
        ...[...heldKeys].map((k) => `vk:${k}`),
      ],
    }),
    getHeldInputState: () => {
      const heldInputs = [
        ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
        ...[...heldKeys].map((k) => `vk:${k}`),
      ];
      const failed = Array.isArray(lastCleanupReport && lastCleanupReport.failed)
        ? [...lastCleanupReport.failed]
        : [];
      const unresolvedInputs = Array.from(new Set([...heldInputs, ...failed]));
      const cleanupOk = Boolean((!lastCleanupReport || lastCleanupReport.ok !== false) && failed.length === 0);
      return {
        ok: true,
        available: true,
        heldCount: heldInputs.length,
        heldInputs,
        cleanupOk,
        cleanupStatus: (lastCleanupReport && lastCleanupReport.status) || "clean",
        failedReleases: failed,
        unresolvedCount: unresolvedInputs.length,
        unresolvedInputs,
        retryAttempts: Number((lastCleanupReport && lastCleanupReport.retryAttempts) || 0),
        observedAt: new Date().toISOString(),
        observedAtMs: Date.now(),
        source: "win32",
      };
    },
    stopHeldRecovery,
    isKeyDown,
    isEscapeDown,
    isAnyUserKeyDown,
    isAnyUserModifierDown,
    isAnyMouseButtonDown,
    isInjectingInput,
    isAgentMouseDown: () => Boolean(heldMouseButton),
    getLastAgentCursor: () => (lastAgentCursor ? { ...lastAgentCursor } : null),
    clearAgentCursor: () => {
      lastAgentCursor = null;
    },
    heldNames: () => [
      ...(heldMouseButton ? [`mouse:${heldMouseButton}`] : []),
      ...[...heldKeys].map((k) => `vk:${k}`),
    ],
  };
}

module.exports = {
  VK,
  normalizeChord,
  isBlockedChord,
  createWin32Driver,
};
