"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { FrameDiffGate, OnDemandCapturePump } = require("../src/os-power");

function makeFakeJpeg(seedByte, size = 1024) {
  const buf = Buffer.alloc(size, seedByte & 0xff);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[size - 2] = 0xff;
  buf[size - 1] = 0xd9;
  return buf.toString("base64");
}

test("OnDemandCapturePump stays 100% idle when no Lane 4 task is active", async () => {
  let captureCalls = 0;
  let sentFrames = 0;
  const pump = new OnDemandCapturePump({
    captureFrame: async () => {
      captureCalls++;
      return { ok: true, jpegBase64: makeFakeJpeg(10), width: 1280, height: 720 };
    },
    sendFrame: () => ++sentFrames,
    isActive: () => false,
    diffGate: new FrameDiffGate({ threshold: 0.012, maxSkipMs: 4500 }),
  });

  pump.start();
  assert.equal(pump.stats().running, false);
  const res = await pump.captureOnce({ force: true });
  assert.equal(res.ok, false);
  assert.equal(res.skipped, "inactive");
  assert.equal(captureCalls, 0);
  assert.equal(sentFrames, 0);
});

test("OnDemandCapturePump forces first frame, diff-gates identical frames, sends changed frames, and stops cleanly", async () => {
  let active = true;
  let currentSeed = 42;
  const sent = [];
  const diffGate = new FrameDiffGate({ threshold: 0.012, maxSkipMs: 60000 });
  const pump = new OnDemandCapturePump({
    captureFrame: async () => ({
      ok: true,
      jpegBase64: makeFakeJpeg(currentSeed),
      width: 1280,
      height: 720,
    }),
    sendFrame: (buf, shot) => {
      sent.push({ len: buf.length, width: shot.width, height: shot.height });
      return sent.length;
    },
    isActive: () => active,
    getIntervalMs: () => 250,
    diffGate,
  });

  // Initial forced frame on Lane 4 escalation
  const first = await pump.captureOnce({ force: true });
  assert.equal(first.ok, true);
  assert.equal(first.sent, true);
  assert.equal(sent.length, 1);

  // Identical frame is skipped by FrameDiffGate (saves GPU/tokens)
  const dup = await pump.captureOnce({ force: false });
  assert.equal(dup.ok, true);
  assert.equal(dup.sent, false);
  assert.equal(dup.skipped, "unchanged");
  assert.equal(sent.length, 1);

  // Changed frame passes through
  currentSeed = 180;
  const changed = await pump.captureOnce({ force: false });
  assert.equal(changed.ok, true);
  assert.equal(changed.sent, true);
  assert.equal(sent.length, 2);

  // Start & stop pump -> timer cleaned up, 0 idle captures
  pump.start();
  assert.equal(pump.stats().running, true);
  pump.stop();
  assert.equal(pump.stats().running, false);
  const countAtStop = sent.length;
  await new Promise((r) => setTimeout(r, 320));
  assert.equal(sent.length, countAtStop);
});

test("OnDemandCapturePump respects Privacy Shield and mid-capture abort", async () => {
  let active = true;
  let shielded = true;
  let sentCount = 0;

  const pump = new OnDemandCapturePump({
    captureFrame: async () => {
      // Simulate task aborted mid-capture when not shielded
      active = false;
      return { ok: true, jpegBase64: makeFakeJpeg(99), width: 1280, height: 720 };
    },
    sendFrame: () => ++sentCount,
    isActive: () => active,
    isShielded: () => shielded,
    diffGate: new FrameDiffGate(),
  });

  // Privacy Shield active -> zero captures
  const r1 = await pump.captureOnce({ force: true });
  assert.equal(r1.ok, false);
  assert.equal(r1.skipped, "shielded");
  assert.equal(sentCount, 0);

  // Unshielded, but task aborts mid-capture -> never sends stale frame
  shielded = false;
  const r2 = await pump.captureOnce({ force: true });
  assert.equal(r2.ok, false);
  assert.equal(r2.skipped, "aborted_mid_capture");
  assert.equal(sentCount, 0);
});

test("OnDemandCapturePump defers to live renderer when renderer pushed a recent frame", async () => {
  let captureCalls = 0;
  let recentRenderer = true;
  const pump = new OnDemandCapturePump({
    captureFrame: async () => {
      captureCalls++;
      return { ok: true, jpegBase64: makeFakeJpeg(77), width: 1280, height: 720 };
    },
    sendFrame: () => 1,
    isActive: () => true,
    hasRecentRendererFrame: () => recentRenderer,
    diffGate: new FrameDiffGate(),
  });

  const tickRes = await pump.captureOnce({ force: false });
  assert.equal(tickRes.skipped, "renderer_active");
  assert.equal(captureCalls, 0);

  // Forced capture on Lane 4 start still works when renderer is quiet
  recentRenderer = false;
  const forcedRes = await pump.captureOnce({ force: true });
  assert.equal(forcedRes.sent, true);
  assert.equal(captureCalls, 1);
});
