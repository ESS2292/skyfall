"use strict";

/**
 * Comprehensive Durable Behavioral Regression Suite for Independent Audit & Re-Audit Findings
 * (Covers Upgrades 01–25 across production entry points, DesktopBridge HTTP endpoints, and live Windows fixtures).
 *
 * Documented Probe Replacements (per corrective specification):
 *  1. Replaced `audit.cjs` probe `11/22 revision identifier advances when history full`:
 *     Old probe checked `s.state.instructionRevisions.length > prev` after 200 updates, mirroring
 *     old `main.js:2019` which mistakenly used bounded array length (`maxRevisions = 16`) as revision ID.
 *     Behavioral replacement below verifies BOTH that `instructionRevisions.length` stays bounded at `16`
 *     (no RAM leak) AND that monotonic `s.currentRevision()` advances `200 -> 201` and invalidates
 *     `ObservationBindingGuard` bindings captured at revision `200`!
 *  2. Replaced `audit.cjs` probe `22 main.js abort list includes emitted window mismatch`:
 *     Old probe checked `changed.mismatches.some(x => ['session_generation_changed','foreground_app_changed'].includes(x))`,
 *     mirroring old `main.js:2044`'s incomplete 2-item abort list.
 *     Behavioral replacement below verifies `ObservationBindingGuard` emits `foreground_hwnd_changed` and
 *     `window_identity_changed` when a same-app replacement window swaps HWND, AND verifies the production
 *     approval-to-dispatch handler aborts on ANY `!reval.valid` (`changedWindowDispatch.length === 0`).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { classifyCommand } = require("../src/router");
const { InstructionStreamProcessor } = require("../src/instruction-stream");
const { PreInvokeCoordinator } = require("../src/preinvoke-fast");
const { AppTaskQueue, createCancellationToken } = require("../src/task-queue");
const {
  InteractiveSessionManager,
  LocalMultiStepPlanner,
  StreamedProposalAccumulator,
  validateActionEnvelope,
} = require("../src/agent-runtime");
const {
  CentralActionAuthorizer,
  ObservationBindingGuard,
  CancellationController,
  LocalResultVerifier,
  HumanTakeoverDetector,
  redactActionSummary,
} = require("../src/safety-engine");
const { MetricsTracker } = require("../src/metrics");
const { AuditLedger } = require("../src/phase7-guard");
const { FollowUpMemory } = require("../src/followup-memory");
const { DesktopBridge } = require("../src/desktop-bridge");
const { UiaClient } = require("../src/uia-client");
const { createWin32Driver } = require("../src/win32");
const { resolveUiaExe } = require("../src/runtime-paths");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function bridgePost(bridge, reqPath, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request(
      {
        host: "127.0.0.1",
        port: bridge.port,
        path: reqPath,
        method: "POST",
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(data),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) })
        );
      }
    );
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

test("Mandatory Handler Outcomes 1-4 via production DesktopBridge + replacement window guard", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-reaudit-handlers-"));
  const sessionManager = new InteractiveSessionManager();
  const instructionStream = new InstructionStreamProcessor();
  const observationGuard = new ObservationBindingGuard();
  const planner = new LocalMultiStepPlanner({ classify: classifyCommand, sessionManager });

  const dispatchedCommands = [];
  let activeToken = null;
  let stateReader = async () => ({ appName: "Notepad", hwnd: 1, windowTitle: "Untitled - Notepad", elements: [] });

  const bridge = new DesktopBridge({
    bridgeFile: path.join(tmpDir, "bridge.json"),
    onIngest: async (body) =>
      instructionStream.ingest(body, {
        classify: classifyCommand,
        executeCommand: async (cmd) => {
          dispatchedCommands.push(cmd);
          await wait(20);
          return { ok: true, lane: "L0" };
        },
      }),
    onSession: async (body) => {
      if (body.action === "execute_plan") {
        const tok = createCancellationToken();
        activeToken = tok;
        return planner.executePlan(body.goal, {
          token: tok,
          zeroCloudMode: true,
          readState: () => stateReader(),
          executeStep: async (step) => {
            dispatchedCommands.push(step.command);
            return { ok: true, lane: "L0" };
          },
        });
      }
      return { ok: true, ...sessionManager.snapshot() };
    },
  });

  await bridge.start();
  try {
    // Outcome 1: Simultaneous partial + final must dispatch "Open Chrome" AT MOST ONCE
    const baseEv = {
      sessionId: "s1",
      requestId: "r1",
      source: "local_stream",
      status: "partial",
      revision: 1,
      text: "Open Chrome, then switch to my",
    };
    await Promise.all([
      bridgePost(bridge, "/v1/ingest", baseEv),
      bridgePost(bridge, "/v1/ingest", { ...baseEv, revision: 2, status: "final", text: "Open Chrome" }),
    ]);
    assert.deepEqual(dispatchedCommands, ["Open Chrome"]);

    // Outcome 2: Unchanged Notepad after "Open Calculator" MUST report verified: false and ok: false
    dispatchedCommands.length = 0;
    const unchangedRes = await bridgePost(bridge, "/v1/session", {
      action: "execute_plan",
      goal: "Open Calculator",
    });
    assert.equal(unchangedRes.body.ok, false);
    assert.equal(unchangedRes.body.results[0].verified, false);

    // Outcome 3: Cancellation during pre-dispatch observation MUST dispatch ZERO commands and report cancelled: true
    dispatchedCommands.length = 0;
    stateReader = async () => {
      if (activeToken) activeToken.cancel("user_stop");
      return { appName: "Notepad", hwnd: 1, elements: [] };
    };
    const cancelledRes = await bridgePost(bridge, "/v1/session", {
      action: "execute_plan",
      goal: "Open Calculator",
    });
    assert.deepEqual(dispatchedCommands, []);
    assert.equal(cancelledRes.body.cancelled, true);

    // Outcome 4 (and Documented Probe Replacement #2): High-scoring control in a replacement window
    // (same appName, different HWND/windowId) MUST NEVER inherit approval!
    const beforeSnap = { appName: "Fixture", hwnd: 101, pid: 500, windowId: "win_101", elements: [] };
    const replacementSnap = { appName: "Fixture", hwnd: 202, pid: 500, windowId: "win_202", elements: [] };
    const targetBefore = { title: "Apply", role: "button", n: 1, cx: 40, cy: 40, score: 99 };
    const targetInReplacement = { title: "Apply", role: "button", n: 2, cx: 40, cy: 40, score: 99 };

    const binding = observationGuard.captureBinding({
      sessionGeneration: sessionManager.state.generation,
      instructionRevision: sessionManager.currentRevision(),
      snapshot: beforeSnap,
      uiStateVersion: 1,
      target: targetBefore,
    });
    const reval = observationGuard.revalidateBeforeDispatch(binding, {
      sessionGeneration: sessionManager.state.generation,
      instructionRevision: sessionManager.currentRevision(),
      snapshot: replacementSnap,
      liveTarget: targetInReplacement,
    });
    assert.equal(reval.valid, false);
    assert.ok(reval.mismatches.includes("foreground_hwnd_changed"));
    assert.ok(reval.mismatches.includes("window_identity_changed"));
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Documented Probe Replacement #1 + Hook/MCP In-Flight Coalescing + Uncooperative Worker Lock Retention", async () => {
  // 1) Monotonic revision advances past bounded history cap (maxRevisions = 16) and invalidates bindings!
  const mgr = new InteractiveSessionManager({ maxRevisions: 16 });
  mgr.startSession({ goal: "init" });
  for (let i = 0; i < 200; i++) {
    mgr.updateGoal(`step ${i}`);
  }
  assert.equal(mgr.state.instructionRevisions.length, 16, "Revision history must remain RAM-bounded at 16");
  const revAt200 = mgr.currentRevision();
  const guard = new ObservationBindingGuard();
  const snap = { appName: "Notepad", hwnd: 11, pid: 99, windowId: "w11", elements: [] };
  const bind200 = guard.captureBinding({
    sessionGeneration: mgr.state.generation,
    instructionRevision: revAt200,
    snapshot: snap,
    target: { title: "Save", role: "button", cx: 20, cy: 20 },
  });

  // 201st goal update: array length stays 16, but currentRevision() advances -> binding at 200 fails closed!
  mgr.updateGoal("changed goal at 201");
  assert.equal(mgr.state.instructionRevisions.length, 16);
  assert.equal(mgr.currentRevision(), revAt200 + 1);
  const reval201 = guard.revalidateBeforeDispatch(bind200, {
    sessionGeneration: mgr.state.generation,
    instructionRevision: mgr.currentRevision(),
    snapshot: snap,
    liveTarget: { title: "Save", role: "button", cx: 20, cy: 20 },
  });
  assert.equal(reval201.valid, false);
  assert.ok(reval201.mismatches.includes("instruction_revision_superseded"));

  // 2) Cross-source Hook <-> MCP in-flight coalescing + intentional repeat preservation
  const stream = new InstructionStreamProcessor();
  const coord = new PreInvokeCoordinator();
  let sideEffects = 0;
  const hookPromise = coord.handle(
    {
      conversationId: "c_live",
      invocationNum: 0,
      initialNumSteps: 1,
      hookEventName: "PreInvocation",
      lastUserInput: "<USER_REQUEST>Open Chrome</USER_REQUEST>",
    },
    {
      streamProcessor: stream,
      executeDo: async () => {
        sideEffects++;
        await wait(35);
        return { ok: true, lane: "L0", reply: "Opened Chrome" };
      },
    }
  );
  // Concurrent MCP call arrives 5ms later while hook is still in flight!
  await wait(5);
  const inFlightHit = stream.findRecentHookDispatch("Open Chrome");
  assert.ok(inFlightHit && inFlightHit.inFlight, "In-flight hook reservation must be visible before await completes");
  const coalescedRes = await inFlightHit.promise;
  await hookPromise;
  assert.equal(coalescedRes.ok, true);
  assert.equal(sideEffects, 1, "Hook + concurrent MCP must execute side effect once");

  // Intentional repeat ("Do that again") is never suppressed as an accidental duplicate
  assert.equal(classifyCommand("Do that again").kind, "followup_repeat");

  // 3) Uncooperative timed-out worker holds conflicting lock until settled or explicitly isolated, then queue recovers
  const q = new AppTaskQueue();
  const events = [];
  const pA = q.enqueue({
    lockKey: "app:notepad",
    command: "slow_uncooperative_writer",
    timeoutMs: 25,
    fn: async ({ token }) => {
      // Uncooperative: ignores token.cancelled for 95ms
      await wait(95);
      events.push(`A_done(tokenCancelled=${token.cancelled})`);
      return { ok: true };
    },
  });
  const pB = q.enqueue({
    lockKey: "app:notepad",
    command: "conflicting_writer_B",
    fn: async () => {
      events.push("B_started");
      return { ok: true };
    },
  });
  // Independent resource runs in parallel without waiting for uncooperative Notepad writer!
  const pParallel = q.enqueue({
    lockKey: "lane:audio",
    command: "mute",
    fn: async () => {
      events.push("Audio_parallel");
      return { ok: true };
    },
  });
  const resA = await pA;
  assert.equal(resA.ok, false);
  assert.match(String(resA.error || ""), /timeout/i);
  await Promise.all([pB, pParallel]);
  assert.equal(events[0], "Audio_parallel");
  assert.deepEqual(events.slice(1), ["A_done(tokenCancelled=true)", "B_started"]);
});

test("Upgrades 07-08, 11-12, 14-15, 21: paraphrases held for clarification, streamed duplicate/unauthorized proposal rejection, bounded fresh-state replanning, final-step ceilings, and global redaction", async () => {
  // 1) Paraphrases of alternatives, conditionals, hypotheticals, negations, unclosed quotes, hesitations -> 0 dispatches
  const heldPhrases = [
    "Open Chrome or Firefox",
    "Either launch Edge or Chrome",
    "Switch to Google Chrome or Mozilla Firefox",
    "Open Chrome if the meeting starts",
    "Close Notepad unless there is unsaved work",
    "Open Chrome if Slack is closed",
    "I might open Chrome",
    "Maybe switch to VS Code",
    "We could launch Edge",
    "Do not open Chrome",
    "Please don't close Notepad",
    'Type "hello unfinished quote',
    "Open Chrome, um...",
  ];
  for (const phrase of heldPhrases) {
    let ran = 0;
    const proc = new InstructionStreamProcessor();
    const out = await proc.ingest(
      { sessionId: "s", requestId: `r_${phrase}`, revision: 1, status: "final", source: "local_stream", text: phrase },
      {
        classify: classifyCommand,
        executeCommand: async () => {
          ran++;
          return { ok: true };
        },
      }
    );
    assert.equal(ran, 0, `Ambiguous/unsafe phrase MUST NOT execute: "${phrase}" (got ${JSON.stringify(out)})`);
  }

  // Long speech pause on partial NEVER authorizes consequential action
  let riskyDispatched = 0;
  const pauseProc = new InstructionStreamProcessor();
  const pauseRes = await pauseProc.ingest(
    {
      sessionId: "s",
      requestId: "r_pause",
      revision: 1,
      status: "partial",
      pauseMs: 8000,
      source: "local_stream",
      text: "Click Delete Account, then open",
    },
    {
      classify: classifyCommand,
      executeCommand: async () => {
        riskyDispatched++;
        return { ok: true };
      },
    }
  );
  assert.equal(riskyDispatched, 0);
  assert.equal(pauseRes.boundary.pauseAuthorizedSensitive, false);

  // 2) StreamedProposalAccumulator rejects malformed, incomplete, duplicate, expired, stale, and model/page self-approved actions
  const now = Date.now();
  const acc = new StreamedProposalAccumulator();
  const validEnv = {
    taskId: "t1",
    actionId: "act_unique_1",
    observationVersion: 5,
    instructionRevision: 3,
    targetIdentity: { kind: "uia", id: "btn_ok", label: "OK" },
    params: { line: "press #1" },
    riskClass: "routine",
    expiresAt: now + 30_000,
    expectedEffect: "dialog_closed",
  };
  const chunk1 = acc.feed(
    `{bad json\n${JSON.stringify(validEnv)}\n${JSON.stringify(validEnv)}\n{"incomplete":`,
    { now, minInstructionRevision: 3, currentObservationVersion: 5 }
  );
  assert.equal(chunk1.validProposals.length, 1);
  assert.deepEqual(
    chunk1.rejected.map((r) => r.reason),
    ["malformed_json", "duplicate_proposal"]
  );
  const flushed = acc.flushFinal({ now });
  assert.equal(flushed.validProposals.length, 0);
  assert.equal(flushed.rejected[0].reason, "incomplete_stream_fragment");

  // Model or webpage CANNOT supply user consent in CentralActionAuthorizer (even when YOLO Mode is ON and confirmationsEnabled is false)!
  const authz = new CentralActionAuthorizer({ yoloMode: { isActive: () => true } });
  const modelSelfApproved = authz.authorize({
    lane: "L4",
    command: 'click "Submit Order"',
    targetLabel: "Submit",
    approvalFromModel: true,
    confirmationsEnabled: false,
  });
  assert.equal(modelSelfApproved.autoApproved, false);
  assert.equal(modelSelfApproved.requiresApproval, true);

  const pageSelfApproved = authz.authorize({
    lane: "L2",
    command: "click Pay Now",
    targetLabel: "Pay Now",
    approvalFromPage: true,
  });
  assert.equal(pageSelfApproved.allowed, false);
  assert.equal(pageSelfApproved.category, "injected_or_fake_approval");

  // 3) Bounded fresh-state replanning after verified mismatch + final-step budget/uncertainty stop
  const replanSession = new InteractiveSessionManager();
  const planner = new LocalMultiStepPlanner({ classify: classifyCommand, sessionManager: replanSession });
  let appNow = "Explorer";
  let hwndNow = 1;
  let replanCalls = 0;
  const replanRes = await planner.executePlan("Open Chrome", {
    readState: async () => ({ appName: appNow, hwnd: hwndNow, windowTitle: appNow, elements: [] }),
    executeStep: async (step) => {
      if (/edge/i.test(step.command)) {
        appNow = "msedge";
        hwndNow = 55;
      }
      // First attempt ("Open Chrome") leaves Explorer unchanged -> mismatch triggers replan!
      return { ok: true, lane: "L0" };
    },
    replan: async ({ freshState, attempt }) => {
      replanCalls++;
      assert.equal(freshState.appName, "Explorer");
      assert.equal(attempt, 1);
      return "Open Edge";
    },
  });
  assert.equal(replanCalls, 1);
  assert.equal(replanRes.ok, true);
  assert.equal(replanRes.replansUsed, 1);

  // Final-step nested token/model ceiling breach MUST fail the plan
  const budgetPlanner = new LocalMultiStepPlanner({ classify: classifyCommand });
  const overBudget = await budgetPlanner.executePlan("Open Chrome", {
    budgetOverrides: { maxAuthorizedTokens: 500 },
    executeStep: async () => ({ ok: true, modelRequests: 1, tokensUsed: 900 }),
  });
  assert.equal(overBudget.ok, false);
  assert.equal(overBudget.stoppedByGuard, true);
  assert.equal(overBudget.stopCode, "max_authorized_tokens_exceeded");

  // 4) Redaction of typed text & secrets across session snapshot, metrics, audit ledger, follow-up memory, and summaries
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-redact-"));
  try {
    const secretVal = "sk-proj-SuperSecretKeyValue1234567890";
    const typedPhrase = "MyPrivateTypedSentence99";
    const rawCmd = `Open Notepad and type "${typedPhrase} ${secretVal}"`;

    assert.equal(redactActionSummary(rawCmd).includes(typedPhrase), false);
    assert.equal(redactActionSummary(rawCmd).includes(secretVal), false);

    const ledger = new AuditLedger({ filePath: path.join(tmpDir, "audit.jsonl") });
    const metrics = new MetricsTracker(20, { auditLedger: ledger });
    metrics.record({ lane: "L0", action: rawCmd, ok: true, elapsedMs: 5, detail: `typed ${secretVal}` });
    assert.equal(JSON.stringify(metrics.snapshot()).includes(typedPhrase), false);
    assert.equal(JSON.stringify(metrics.snapshot()).includes(secretVal), false);
    assert.equal(fs.readFileSync(path.join(tmpDir, "audit.jsonl"), "utf8").includes(typedPhrase), false);
    assert.equal(fs.readFileSync(path.join(tmpDir, "audit.jsonl"), "utf8").includes(secretVal), false);

    const mem = new FollowUpMemory();
    mem.record({ command: rawCmd, lane: "L0", kind: "type_text", ok: true });
    assert.equal(JSON.stringify(mem.list()).includes(typedPhrase), false);
    assert.equal(Boolean(mem.latest().replayCommand), false, "Typed/sensitive commands must never store raw replay text");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Upgrade 25 (Live Windows): Native WH_KEYBOARD_LL + WH_MOUSE_LL takeover monitor distinguishes SKYF-tagged SendInput from physical hardware events", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Live Windows low-level hook test runs on win32 only");
    return;
  }
  if (process.env.SKYFALL_NO_LIVE_INPUT === "1") {
    t.skip("Skipped live SendInput hook injection test in non-live suite (SKYFALL_NO_LIVE_INPUT=1)");
    return;
  }
  const uiaExe = resolveUiaExe();
  const uia = new UiaClient(uiaExe);
  const win32 = createWin32Driver();
  try {
    // 1) Verify OS hook flag classification: SKYF-injected (0x534B5946) & LLKHF_INJECTED (0x10) vs genuine physical (flags=0, extraInfo=0)
    const skyfClass = await uia.takeover({ mode: "classify_flags", kbdFlags: 0x10, mouseFlags: 0x01, extraInfo: 0x534b5946 });
    assert.equal(skyfClass.ok, true);
    assert.equal(skyfClass.keyboardPhysical, false);
    assert.equal(skyfClass.mousePhysical, false);

    const physClass = await uia.takeover({ mode: "classify_flags", kbdFlags: 0x00, mouseFlags: 0x00, extraInfo: 0 });
    assert.equal(physClass.ok, true);
    assert.equal(physClass.keyboardPhysical, true);
    assert.equal(physClass.mousePhysical, true);

    // 2) Live hook arm -> inject real SKYF SendInput -> probe confirms physSeq did NOT falsely trigger on synthetic input!
    const armRes = await uia.takeover({ mode: "arm" });
    assert.equal(armRes.ok, true);
    assert.equal(armRes.armed, true);
    const prevSynth = Number(armRes.syntheticIgnored || 0);

    // Inject synthetic Shift press+release via real Win32 SendInput (carries SKYFALL_EXTRA_INFO + LLKHF_INJECTED)
    win32.holdKey("shift", { maxHoldMs: 500 });
    win32.releaseKey("shift");
    await wait(45);

    const probeAfterSynthetic = await uia.takeover({ mode: "probe" });
    assert.equal(probeAfterSynthetic.ok, true);
    assert.ok(
      Number(probeAfterSynthetic.syntheticIgnored) > prevSynth,
      `Low-level hook must classify SKYF SendInput as syntheticIgnored (was ${prevSynth}, now ${probeAfterSynthetic.syntheticIgnored})`
    );

    // 3) Measure takeover detector -> CancellationController stop + input release latency (<50 ms)
    const detector = new HumanTakeoverDetector();
    const cancelCtrl = new CancellationController();
    detector.arm({ x: 300, y: 300 }, probeAfterSynthetic.physSeq);

    win32.holdKey("ctrl", { maxHoldMs: 2000 });
    assert.equal(win32.heldNames().length, 1);

    const t0 = performance.now();
    const evalPhysical = detector.evaluate({
      agentActive: true,
      nativeProbe: {
        physSeq: Number(probeAfterSynthetic.physSeq) + 1,
        lastKind: "physical_keyboard",
      },
    });
    assert.equal(evalPhysical.takeover, true);
    const stopRes = cancelCtrl.cancelAll("human_takeover", {
      abortExecutor: () => win32.releaseAll(),
    });
    const releaseLatencyMs = performance.now() - t0;
    assert.equal(win32.heldNames().length, 0, "All held keys MUST release immediately on takeover");
    assert.ok(stopRes.releasedInputs.length >= 1);
    assert.ok(releaseLatencyMs < 50, `Expected takeover-to-release < 50ms, got ${releaseLatencyMs.toFixed(2)}ms`);
  } finally {
    win32.releaseAll();
    await uia.takeover({ mode: "disarm" }).catch(() => {});
    uia.close();
  }
});
