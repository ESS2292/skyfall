"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const {
  BrainClient,
  MEDIA_KIND_FRAME,
  OWNER_APP_ROLE,
  OWNER_BRAIN_ROLE,
  computeOwnerProof,
  decodeMediaFrame,
  encodeMediaFrame,
} = require("../src/brain-client");
const { CommandExecutor, mapFrameToScreen, tokenizeLine } = require("../src/executor");
const {
  intersectsPasswordRect,
  patchMad,
  patchMatches,
  revealHiddenChars,
  verifyBeforeAct,
} = require("../src/guard");
const { UiaClient } = require("../src/uia-client");
const { createWin32Driver, isBlockedChord, normalizeChord } = require("../src/win32");

describe("win32 driver & chord safety", () => {
  it("blocks dangerous system chords", () => {
    assert.equal(isBlockedChord("ctrl+alt+delete"), true);
    assert.equal(isBlockedChord("Win+L"), true);
    assert.equal(isBlockedChord("alt+f4"), true);
    assert.equal(isBlockedChord("ctrl+c"), false);
    assert.deepEqual(normalizeChord(" Ctrl + Shift + T "), ["ctrl", "shift", "t"]);
  });

  it("loads native user32.dll via koffi and reads live cursor", () => {
    const drv = createWin32Driver();
    const pos = drv.getCursorPos();
    assert.equal(typeof pos.x, "number");
    assert.equal(typeof pos.y, "number");
    assert.ok(drv.getForegroundWindow() !== undefined);
  });
});

describe("guard: TOCTOU, password rects, and hidden Unicode", () => {
  it("reveals BiDi overrides and zero-width chars", () => {
    const vis = revealHiddenChars("pay\u202e100\u200bnow");
    assert.equal(vis.hasHidden, true);
    assert.ok(vis.text.includes("[RLO]"));
    assert.ok(vis.text.includes("[ZWSP]"));
  });

  it("detects pixel patch shifts accurately", () => {
    const a = Buffer.alloc(20 * 20 * 4, 40);
    const b = Buffer.alloc(20 * 20 * 4, 40);
    assert.equal(patchMad(a, b, 20, 20, { x: 2, y: 2, w: 10, h: 10 }), 0);
    assert.equal(patchMatches(a, b, 20, 20, { x: 2, y: 2, w: 10, h: 10 }), true);

    b.fill(220);
    assert.ok(patchMad(a, b, 20, 20, { x: 2, y: 2, w: 10, h: 10 }) > 100);
    assert.equal(patchMatches(a, b, 20, 20, { x: 2, y: 2, w: 10, h: 10 }), false);
  });

  it("blocks acting in guide/dry-run modes and inside password fields", async () => {
    assert.deepEqual(await verifyBeforeAct({ mode: "guide", verb: "click" }), { ok: false, error: "guide_only" });
    assert.deepEqual(await verifyBeforeAct({ mode: "dry-run", verb: "click" }), { ok: false, error: "dry_run_only" });

    const pwdRects = [{ x: 100, y: 100, w: 200, h: 30 }];
    assert.equal(intersectsPasswordRect({ x: 150, y: 110, w: 4, h: 4 }, pwdRects), true);
    assert.deepEqual(
      await verifyBeforeAct({
        mode: "background",
        verb: "click",
        point: { x: 150, y: 110 },
        passwordRects: pwdRects,
      }),
      { ok: false, error: "password_field_blocked" }
    );

    const fakeUia = {
      focused: async () => ({ ok: true, windowId: "win-2", isSelf: false, focus: { isPassword: true } }),
    };
    assert.deepEqual(
      await verifyBeforeAct({
        mode: "background",
        verb: "type",
        expectedWindowId: "win-1",
        uiaClient: fakeUia,
      }),
      { ok: false, error: "stale_target" }
    );
  });
});

describe("executor: 4 modes, Guide ink, UIA zero-mouse, and open allowlist", () => {
  it("tokenizes quoted commands with escapes", () => {
    const toks = tokenizeLine('type #3 "hello \\"world\\""');
    assert.deepEqual(
      toks.map((t) => t.value),
      ["type", "#3", 'hello "world"']
    );
  });

  it("enforces Guide mode and password draw protection", async () => {
    const drawn = [];
    const exec = new CommandExecutor({ overlaySink: (c) => drawn.push(c) });
    exec.setContext({
      frameMapping: { originX: 0, originY: 0, screenWidth: 1920, screenHeight: 1080, frameWidth: 1280, frameHeight: 720 },
      passwordRects: [{ x: 500, y: 500, w: 200, h: 40 }],
    });

    const actDenied = await exec.executeOne({ cmd_id: "1", line: "click 100 100" }, "guide");
    assert.equal(actDenied.ok, false);

    const drawOk = await exec.executeOne({ cmd_id: "2", line: 'arrow 10 10 100 100 "Click here" cyan keep' }, "guide");
    assert.equal(drawOk.ok, true);
    assert.equal(drawOk.observed.via, "overlay");
    assert.equal(drawn[0].op, "arrow");

    const drawOverPwd = await exec.executeOne({ cmd_id: "3", line: "circle 400 340 40" }, "guide");
    // 400/1280*1920 = 600, 340/720*1080 = 510 -> inside password rect!
    assert.equal(drawOverPwd.ok, false);
    assert.equal(drawOverPwd.error, "draw_secure_field");
  });

  it("executes #N press through UIA in background mode without touching win32 mouse", async () => {
    let uiaCalls = 0;
    let mouseMoved = false;
    const exec = new CommandExecutor({
      win32: {
        borrowAndAct: async () => {
          mouseMoved = true;
        },
        releaseAll: () => [],
      },
      uiaClient: {
        act: async ({ n, action }) => {
          uiaCalls++;
          assert.equal(n, 2);
          assert.equal(action, "press");
          return { ok: true, via: "ax-press" };
        },
      },
    });
    exec.setContext({
      elements: [{ n: 2, role: "button", title: "Search", x: 10, y: 10, w: 60, h: 24, cx: 40, cy: 22 }],
      windowId: "w1",
    });
    const res = await exec.executeOne({ cmd_id: "u1", line: "press #2" }, "background");
    assert.equal(res.ok, true);
    assert.equal(res.observed.via, "ax-press");
    assert.equal(uiaCalls, 1);
    assert.equal(mouseMoved, false);
  });

  it("rejects non-allowlisted executables in open", async () => {
    const exec = new CommandExecutor({});
    const res = await exec.executeOne({ cmd_id: "o1", line: 'open "cmd.exe /c whoami"' }, "background");
    assert.equal(res.ok, false);
    assert.equal(res.error, "app_not_allowlisted");
  });

  it("maps frame pixels to display pixels accurately", () => {
    const pt = mapFrameToScreen(640, 360, {
      originX: 0,
      originY: 0,
      screenWidth: 2560,
      screenHeight: 1440,
      frameWidth: 1280,
      frameHeight: 720,
    });
    assert.ok(Math.abs(pt.x - 1281) <= 1);
    assert.ok(Math.abs(pt.y - 721) <= 1);
  });
});

describe("protocol framing, persistent native UIA, and live Brain handshake", () => {
  it("round-trips 13-byte big-endian binary media frames & HMAC proofs", () => {
    const payload = Buffer.from([1, 2, 3, 4, 5]);
    const enc = encodeMediaFrame(MEDIA_KIND_FRAME, 12.5, 42, payload);
    assert.equal(enc.length, 18);
    const dec = decodeMediaFrame(enc);
    assert.equal(dec.kind, MEDIA_KIND_FRAME);
    assert.equal(dec.ts, 12.5);
    assert.equal(dec.seq, 42);
    assert.deepEqual(dec.payload, payload);

    const pApp = computeOwnerProof("a".repeat(64), OWNER_APP_ROLE, "n".repeat(32));
    const pBrain = computeOwnerProof("a".repeat(64), OWNER_BRAIN_ROLE, "n".repeat(32));
    assert.equal(pApp.length, 64);
    assert.notEqual(pApp, pBrain);
  });

  it("talks to compiled native skyfall-uia.exe persistently and exits cleanly", async () => {
    const client = new UiaClient();
    try {
      const pong = await client.ping();
      assert.equal(pong.ok, true);
      assert.equal(pong.dpiAware, true);

      const snap = await client.snapshot({ selfPid: process.pid, maxElements: 16 });
      assert.equal(snap.ok, true);
      assert.ok(Array.isArray(snap.elements));
      assert.ok(Array.isArray(snap.passwordRects));

      const focus = await client.focused({ selfPid: process.pid });
      assert.equal(focus.ok, true);
    } finally {
      client.close();
    }
  });

  it("performs full mutual HMAC-SHA256 handshake with real Skyfall Python brain", async () => {
    const brain = new BrainClient({
      brainDir: path.resolve(__dirname, "..", "..", "brain"),
    });
    try {
      await brain.startBrain({ provider: "fake:demo", decider: "local", stt: "off" });
      const info = await brain.connectSession({
        displays: [{ id: 1, width_pt: 1920, height_pt: 1080, scale: 1, origin: [0, 0] }],
        mode: "dry-run",
      });
      assert.equal(brain.verified, true);
      assert.equal(info.provider, "fake:demo");
      assert.ok(typeof info.session === "string" && info.session.length > 0);
    } finally {
      await brain.stop();
    }
  });
});
