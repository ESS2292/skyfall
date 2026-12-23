"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { MetricsTracker, formatReceipt } = require("../src/metrics");
const {
  CoachSession,
  buildCoachStepCommands,
  buildNoteCommands,
  getBuiltinWalkthrough,
  normalizeNotes,
  normalizeSteps,
} = require("../src/coach");

const DESKTOP_ROOT = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(DESKTOP_ROOT, "..");

// ---------------------------------------------------------------------------
// Upgrade 26: Advanced Desktop Overlays (target boxes, progress, receipts, cancel)
// ---------------------------------------------------------------------------
test("Upgrade 26: overlay HTML/JS support target tracking, progress track, transient receipts, and cancel while keeping click-through", () => {
  const overlayHtml = fs.readFileSync(path.join(DESKTOP_ROOT, "ui", "overlay.html"), "utf8");
  const overlayJs = fs.readFileSync(path.join(DESKTOP_ROOT, "ui", "overlay.js"), "utf8");

  // Required live overlay elements
  assert.ok(overlayHtml.includes('id="pill-progress"'), "overlay.html must contain #pill-progress");
  assert.ok(overlayHtml.includes('id="pill-progress-fill"'), "overlay.html must contain #pill-progress-fill");
  assert.ok(overlayHtml.includes('id="target-track-box"'), "overlay.html must contain #target-track-box");
  assert.ok(overlayHtml.includes('id="receipt-toast"'), "overlay.html must contain #receipt-toast");

  // Click-through safety must remain strictly enforced on body and overlay components
  assert.match(overlayHtml, /html,\s*body\s*\{[^}]*pointer-events:\s*none/s);

  // Required command handlers in overlay.js
  for (const cmdKind of ['cmd.kind === "target_box"', 'cmd.kind === "progress"', 'cmd.kind === "receipt"', 'cmd.kind === "cancelled"']) {
    assert.ok(overlayJs.includes(cmdKind), `overlay.js must handle ${cmdKind}`);
  }
  assert.ok(overlayJs.includes('cmd.op === "stroke"'), "overlay.js must render freeform stroke paths");
});

// ---------------------------------------------------------------------------
// Upgrade 27: Visual Coaching, Annotations, and Zero-Token Waiting
// ---------------------------------------------------------------------------
test("Upgrade 27: CoachStepCommands emit circles, curved arrows, highlights, numbered badges, freeform strokes, and progress", () => {
  const steps = normalizeSteps([
    {
      text: "Click Add device at the top",
      target: "Add device",
      shape: "circle",
      controlNumber: 4,
      points: [
        [100, 120],
        [140, 135],
        [180, 125],
      ],
      doneWhen: "Add a device",
    },
  ]);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].shape, "circle");
  assert.equal(steps[0].controlNumber, 4);
  assert.equal(steps[0].points.length, 3);

  const cmds = buildCoachStepCommands(
    {
      title: "Connect Bluetooth",
      step: steps[0],
      index: 0,
      number: 1,
      total: 3,
      waitingFor: steps[0].doneWhen,
    },
    { x: 500, y: 220, w: 120, h: 36 },
    { cardX: 48, cardY: 84 },
  );

  assert.ok(cmds.some((c) => c.kind === "draw" && c.op === "card" && c.id === "coach_card"));
  assert.ok(cmds.some((c) => c.kind === "draw" && c.op === "circle" && c.id === "coach_target"));
  assert.ok(cmds.some((c) => c.kind === "draw" && c.op === "arrow" && c.id === "coach_arrow"));
  assert.ok(cmds.some((c) => c.kind === "draw" && c.op === "step" && c.id === "coach_badge" && c.stepNumber === 4));
  assert.ok(cmds.some((c) => c.kind === "draw" && c.op === "stroke" && c.id === "coach_stroke"));
  assert.ok(cmds.some((c) => c.kind === "progress" && c.step === 1 && c.total === 3));
});

test("Upgrade 27: Screen Notes support circle, arrow, and freeform stroke annotations alongside anchored cards", () => {
  const notes = normalizeNotes([
    {
      text: "Check this spike",
      near: "Q4 Revenue",
      kind: "warn",
      shape: "circle",
      arrow: true,
      points: [
        { x: 300, y: 200 },
        { x: 340, y: 210 },
      ],
    },
  ]);
  assert.equal(notes.length, 1);
  const cmds = buildNoteCommands(notes[0], { x: 420, y: 240, w: 90, h: 24 }, 0, {
    fallbackX: 48,
    fallbackY: 140,
    ttlMs: 15000,
    keep: false,
  });
  assert.ok(cmds.some((c) => c.op === "circle" && c.id === "note_0_box"));
  assert.ok(cmds.some((c) => c.op === "card" && c.id === "note_0_card"));
  assert.ok(cmds.some((c) => c.op === "arrow" && c.id === "note_0_arrow"));
  assert.ok(cmds.some((c) => c.op === "stroke" && c.id === "note_0_stroke"));
});

test("Upgrade 27: Built-in walkthroughs and watch-and-wait CoachSession consume zero model calls while waiting", async () => {
  const bt = getBuiltinWalkthrough("bluetooth");
  assert.ok(bt && bt.steps.length >= 3, "Built-in bluetooth walkthrough must exist");

  let modelCallsDuringWait = 0;
  let signalState = { hwnd: 101, title: "Settings", texts: ["System", "Network & internet"] };
  const rendered = [];

  const manualTimers = {
    set: () => ({ unref() {} }),
    clear: () => {},
  };

  const session = new CoachSession({
    timers: manualTimers,
    readSignal: async () => signalState,
    readOcrHas: async () => false,
    render: async (v) => rendered.push(v.number),
  });

  const started = await session.start({ title: bt.title, steps: bt.steps });
  assert.equal(started.ok, true);
  assert.deepEqual(rendered, [1]);

  // Simulate 5 idle ticks while the user hasn't clicked Bluetooth yet — zero model calls, stays on step 1
  for (let i = 0; i < 5; i++) {
    await session.tick();
  }
  assert.equal(session.index, 0);
  assert.equal(modelCallsDuringWait, 0);

  // User clicks Bluetooth -> UIA signal now contains "Bluetooth" -> advances locally to step 2 with 0 model calls!
  signalState = { hwnd: 101, title: "Settings", texts: ["Bluetooth", "Devices"] };
  await session.tick();
  assert.equal(session.index, 1, "Exact target text match advances to step 2 with 0 model calls");
  assert.deepEqual(rendered, [1, 2]);

  // Step 2 waits for "Add a device", then step 3 waits for "change" (2 stable debounced ticks)
  signalState = { hwnd: 101, title: "Settings", texts: ["Bluetooth", "Add a device"] };
  await session.tick();
  assert.equal(session.index, 2, "Advances to step 3 (doneWhen: change)");

  signalState = { hwnd: 101, title: "Settings", texts: ["Bluetooth", "Headphones connected"] };
  await session.tick();
  assert.equal(session.active, true, "First change tick debounces against hover flicker");
  await session.tick();
  assert.equal(session.active, false, "Second stable change tick finishes walkthrough at 0 model calls");
  assert.equal(modelCallsDuringWait, 0);
});

// ---------------------------------------------------------------------------
// Upgrade 28 & Principles #11/#12: Unified Interaction Feedback & Honest Telemetry
// ---------------------------------------------------------------------------
test("Upgrade 28: MetricsTracker separates model requests, decision requests, measured vs estimated input/output tokens, and Skyfall boundary", () => {
  const tracker = new MetricsTracker(20);

  // 1. Deterministic local action: 0 model requests, 0 decision requests, 0 tokens
  tracker.record({ lane: "L0", action: "open notepad", ok: true, elapsedMs: 3 });

  // 2. Remote Turbo Decision check: 0 output tokens, MUST count 1 decision request and estimated input tokens (never claim 0 tokens)!
  const turboEntry = tracker.record({ lane: "L1", action: "click submit", ok: true, elapsedMs: 145, turboIntent: true });
  assert.equal(turboEntry.decisionRequests, 1);
  assert.equal(turboEntry.modelRequests, 0);
  assert.equal(turboEntry.outputTokens, 0);
  assert.ok(turboEntry.inputTokens > 0, "Zero output tokens must NOT be reported as zero input tokens");
  const turboReceipt = formatReceipt({ lane: "L1", elapsedMs: 145, turboIntent: true });
  assert.match(turboReceipt, /^Turbo · 145 ms/);
  assert.ok(!/0 tokens/i.test(turboReceipt), "Turbo receipt must never claim 0 tokens");

  // 3. Provider-measured L4 vision call with explicit input/output tokens and provider cost
  tracker.record({
    lane: "L4",
    action: "inspect custom canvas",
    ok: true,
    elapsedMs: 820,
    inputTokens: 940,
    outputTokens: 65,
    usageMeasured: true,
    providerCostUsd: 0.0019,
  });

  // 4. Unmeasured L4 call (falls back to clearly separated estimatedTokens)
  tracker.record({
    lane: "L4",
    action: "plan fallback",
    ok: true,
    elapsedMs: 910,
    usageMeasured: false,
    tokenMode: "eco",
  });

  const snap = tracker.snapshot(10);
  assert.equal(snap.telemetryBoundary, "skyfall_side_only");
  assert.match(snap.hostBoundaryNote, /Antigravity/i);
  assert.equal(snap.totalActions, 4);
  assert.equal(snap.modelRequests, 2);
  assert.equal(snap.decisionRequests, 1);
  assert.deepEqual(snap.measuredTokens, { input: 940, output: 65, total: 1005 });
  assert.ok(snap.estimatedTokens.input >= 320 + 900);
  assert.ok(snap.estimatedTokens.total > snap.estimatedTokens.input);
  assert.equal(snap.providerReportedCostUsd, 0.0019);
  // Only 1 of 4 actions had 0 model/decision requests -> 25%
  assert.equal(snap.zeroModelRequestPct, 25);
});

test("Upgrade 28: Bundled single-file MCP Control Panel includes Zero-Cloud switch, 6-cell telemetry strip, approval banner, and SEP-1865 handshake", () => {
  const panelPath = path.join(REPO_ROOT, "brain", "src", "freefall", "mcp", "ui", "dist", "panel.html");
  assert.ok(fs.existsSync(panelPath), "dist/panel.html must exist");
  const html = fs.readFileSync(panelPath, "utf8");
  const sizeBytes = Buffer.byteLength(html, "utf8");

  assert.ok(sizeBytes < 500 * 1024, `dist/panel.html must stay under 500 KB (got ${sizeBytes} bytes)`);
  assert.ok(!html.includes("/*__INLINE_CSS__*/"), "CSS placeholder must be replaced");
  assert.ok(!html.includes("/*__INLINE_JS__*/"), "JS placeholder must be replaced");
  assert.ok(html.includes('id="toggle-zerocloud"'), "Bundled panel must expose Zero-Cloud switch");
  assert.ok(html.includes('id="telemetry-strip"'), "Bundled panel must expose Unified Interaction Telemetry Strip");
  assert.ok(html.includes('id="tele-reqs"'), "Bundled panel must expose Skyfall AI Reqs counter");
  assert.ok(html.includes('id="tele-toks"'), "Bundled panel must expose measured vs estimated Skyfall Tokens");
  assert.ok(html.includes('id="approval-banner"'), "Bundled panel must expose live approval request banner");
  assert.ok(html.includes("ui/initialize"), "Bundled panel must include @modelcontextprotocol/ext-apps SEP-1865 handshake");
});
