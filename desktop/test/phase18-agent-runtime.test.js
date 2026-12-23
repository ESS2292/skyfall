"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const {
  INTELLIGENCE_TIERS,
  classifyIntelligenceTier,
  ContinuationGuard,
  validateActionEnvelope,
  StreamedProposalAccumulator,
  InteractiveSessionManager,
  LocalMultiStepPlanner,
} = require("../src/agent-runtime");
const {
  AppTaskQueue,
  createCancellationToken,
  resolveResourceLocks,
} = require("../src/task-queue");
const { classifyCommand } = require("../src/router");
const { resolveDecider, turboStatus, zeroCloudStatus } = require("../src/run-modes");
const { SettingsStore } = require("../src/secrets");
const { WorkflowStore } = require("../src/workflows");
const { DesktopBridge } = require("../src/desktop-bridge");

test("Upgrade 11: InteractiveSessionManager maintains bounded RAM-only state and wipes sensitive context on endSession()", () => {
  let clock = 1_700_000_000_000;
  const mgr = new InteractiveSessionManager({
    maxCompletedActions: 3,
    maxRevisions: 2,
    now: () => clock,
  });

  const started = mgr.startSession({
    sessionId: "sess_alpha",
    goal: "Open Chrome and check workspace",
    tokenMode: "eco",
  });
  assert.equal(started.active, true);
  const gen1 = started.generation;

  mgr.updateGoal("Open Chrome and check workspace", { requestId: "r1", revision: 1 });
  mgr.updateGoal("Open Chrome, then switch to coding workspace", { requestId: "r1", revision: 2 });
  mgr.updateGoal("Open Chrome, then switch to coding workspace now", { requestId: "r1", revision: 3 });
  assert.equal(mgr.snapshot().instructionRevisions.length, 2, "Revisions ring buffer must stay bounded");

  mgr.updateObservation({
    version: 4,
    appName: "chrome",
    windowTitle: "Docs - Google Chrome",
    hwnd: 1234,
    tabId: 9,
    tabTitle: "Docs",
    displayId: 1,
  });
  assert.equal(mgr.snapshot().currentContext.appName, "chrome");
  assert.equal(mgr.snapshot().currentObservation.version, 4);
  assert.ok(mgr.snapshot().currentObservation.stateId.length > 0);

  for (let i = 1; i <= 5; i++) {
    clock += 15;
    const aid = mgr.enqueuePendingAction({ command: `cmd_${i}`, lockKeys: ["lane:audio"] });
    mgr.completeAction({
      actionId: aid,
      command: `cmd_${i}`,
      lane: "L0",
      ok: true,
      elapsedMs: 4,
      verified: true,
    });
  }
  const snap = mgr.snapshot();
  assert.equal(snap.pendingCount, 0);
  assert.equal(snap.completedCount, 3, "Completed actions ring buffer must stay bounded");
  assert.equal(snap.completedActions[0].command, "cmd_3");
  assert.equal(snap.completedActions[2].command, "cmd_5");

  // Ending the session wipes RAM state immediately and increments generation
  const ended = mgr.endSession("completed");
  assert.equal(ended.ended, true);
  assert.ok(ended.generation > gen1);
  const post = mgr.snapshot();
  assert.equal(post.active, false);
  assert.equal(post.goal, "");
  assert.equal(post.currentContext.appName, "");
  assert.equal(post.currentContext.windowTitle, "");
  assert.equal(post.completedCount, 0);
  assert.equal(post.pendingCount, 0);
  assert.equal(post.instructionRevisions.length, 0);
  assert.equal(post.verificationResults.length, 0);
});

test("Upgrade 12: validateActionEnvelope and StreamedProposalAccumulator reject malformed, incomplete, expired, and stale proposals", () => {
  const now = 1_700_000_000_000;
  const validEnv = {
    taskId: "t_100",
    actionId: "a_1",
    observationVersion: 7,
    instructionRevision: 2,
    targetIdentity: { kind: "uia", id: 14, label: "Save" },
    params: { action: "press" },
    riskClass: "routine",
    expiresAt: now + 15_000,
    expectedEffect: "Save button activated",
  };

  const okCheck = validateActionEnvelope(validEnv, {
    now,
    minInstructionRevision: 2,
    currentObservationVersion: 8,
  });
  assert.equal(okCheck.valid, true);

  // Expired proposal
  assert.equal(
    validateActionEnvelope({ ...validEnv, expiresAt: now - 1 }, { now }).reason,
    "expired_proposal"
  );
  // Stale observation version
  assert.equal(
    validateActionEnvelope(validEnv, { now, currentObservationVersion: 20, maxObservationLag: 3 }).reason,
    "stale_proposal"
  );
  // Obsolete instruction revision
  assert.equal(
    validateActionEnvelope(validEnv, { now, minInstructionRevision: 3 }).reason,
    "stale_proposal"
  );
  // Missing target locator
  assert.equal(
    validateActionEnvelope({ ...validEnv, targetIdentity: { kind: "uia" } }, { now }).valid,
    false
  );

  // Streamed NDJSON chunking + unterminated fragment protection
  const acc = new StreamedProposalAccumulator({ validatorOpts: { now } });
  const fullLine = JSON.stringify(validEnv);
  const half1 = fullLine.slice(0, 45);
  const half2 = fullLine.slice(45) + "\n";

  const c1 = acc.pushChunk(half1);
  assert.equal(c1.validProposals.length, 0, "Incomplete fragment must never emit");
  assert.equal(c1.hasPendingFragment, true);

  const c2 = acc.pushChunk(half2 + "{broken json\n" + '{"taskId":"x","incomplete":true');
  assert.equal(c2.validProposals.length, 1);
  assert.equal(c2.validProposals[0].actionId, "a_1");
  assert.equal(c2.rejected.length, 1);
  assert.equal(c2.rejected[0].reason, "malformed_json");
  assert.equal(c2.hasPendingFragment, true);

  const finalFlush = acc.flushFinal();
  assert.equal(finalFlush.validProposals.length, 0, "Unterminated trailing fragment must be rejected on stream end");
  assert.equal(finalFlush.rejected.length, 1);
  assert.equal(finalFlush.rejected[0].reason, "incomplete_stream_fragment");
});

test("Upgrade 13: AppTaskQueue enforces multi-resource locking, concurrent independent execution, cancellation tokens, deadlines, backpressure, and idempotency", async () => {
  // 1) Resource separation: browsing, clipboard, audio, and foreground keyboard do not collide
  const tabLocks = resolveResourceLocks(classifyCommand("mute youtube tab"));
  const clipLocks = resolveResourceLocks(classifyCommand("clean clipboard"));
  const typeNotepad = resolveResourceLocks(classifyCommand("type hello"), { activeApp: "notepad" });
  const typeCode = resolveResourceLocks(classifyCommand("type world"), { activeApp: "code" });

  assert.ok(!tabLocks.some((k) => clipLocks.includes(k)));
  assert.ok(typeNotepad.includes("resource:keyboard") && typeCode.includes("resource:keyboard"));

  // 2) Independent tasks run concurrently while shared-resource tasks serialize strictly
  const queue = new AppTaskQueue({ maxQueuePerLock: 3, maxTotalQueued: 10, dedupTtlMs: 2000 });
  const timeline = [];
  let maxConcurrentIndependent = 0;
  let activeIndependent = 0;

  const runIndep = (name, locks) =>
    queue.enqueue({
      lockKeys: locks,
      command: name,
      fn: async () => {
        activeIndependent++;
        maxConcurrentIndependent = Math.max(maxConcurrentIndependent, activeIndependent);
        await new Promise((r) => setTimeout(r, 25));
        activeIndependent--;
        return { ok: true, name };
      },
    });

  await Promise.all([
    runIndep("tab", ["browser:chrome:tab:youtube"]),
    runIndep("audio", ["lane:audio"]),
    runIndep("clip", ["lane:clipboard", "resource:clipboard"]),
  ]);
  assert.equal(maxConcurrentIndependent, 3, "Independent app/resource tasks must execute concurrently");

  // Shared resource ("resource:keyboard") across two different apps MUST serialize
  let keyboardOverlap = 0;
  let activeKb = 0;
  await Promise.all([
    queue.enqueue({
      lockKeys: typeNotepad,
      command: "type A",
      fn: async () => {
        activeKb++;
        if (activeKb > 1) keyboardOverlap++;
        timeline.push("A:start");
        await new Promise((r) => setTimeout(r, 20));
        timeline.push("A:end");
        activeKb--;
        return { ok: true };
      },
    }),
    queue.enqueue({
      lockKeys: typeCode,
      command: "type B",
      fn: async () => {
        activeKb++;
        if (activeKb > 1) keyboardOverlap++;
        timeline.push("B:start");
        await new Promise((r) => setTimeout(r, 10));
        timeline.push("B:end");
        activeKb--;
        return { ok: true };
      },
    }),
  ]);
  assert.equal(keyboardOverlap, 0, "Keyboard resource must never overlap across apps");
  assert.deepEqual(timeline, ["A:start", "A:end", "B:start", "B:end"]);

  // 3) CancellationToken cancels queued work before dispatch, and deadlineMs expires stale waiters
  let releaseBlocker;
  const blocker = queue.enqueue({
    lockKey: "app:explorer",
    command: "hold",
    fn: () => new Promise((r) => (releaseBlocker = () => r({ ok: true }))),
  });

  const tok = createCancellationToken();
  const cancelledWaiter = queue.enqueue({
    lockKey: "app:explorer",
    command: "cancelled_step",
    token: tok,
    fn: async () => ({ ok: true, ran: true }),
  });
  const expiringWaiter = queue.enqueue({
    lockKey: "app:explorer",
    command: "expiring_step",
    deadlineMs: 15,
    fn: async () => ({ ok: true, ran: true }),
  });

  tok.cancel("user_stop");
  const cancelRes = await cancelledWaiter;
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.ran, undefined);

  await new Promise((r) => setTimeout(r, 30));
  releaseBlocker();
  await blocker;
  const expiredRes = await expiringWaiter;
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.error, "deadline_exceeded");

  // 4) Idempotency duplicate suppression (practical exactly-once side-effect protection)
  let sideEffects = 0;
  const [i1, i2] = await Promise.all([
    queue.enqueue({
      lockKey: "lane:workspace",
      idempotencyKey: "act_999",
      command: "workspace coding",
      fn: async () => {
        sideEffects++;
        await new Promise((r) => setTimeout(r, 10));
        return { ok: true, applied: "coding" };
      },
    }),
    queue.enqueue({
      lockKey: "lane:workspace",
      idempotencyKey: "act_999",
      command: "workspace coding",
      fn: async () => {
        sideEffects++;
        return { ok: true, applied: "coding" };
      },
    }),
  ]);
  assert.equal(sideEffects, 1, "Idempotent side-effect must execute only once");
  assert.equal(i1.ok, true);
  assert.equal(i2.duplicateSuppressed, true);
});

test("Upgrade 14: LocalMultiStepPlanner executes multi-step deterministic workflows with 0 model requests, halts on interruption or mismatch, and feeds playbook learning", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p18-wf-"));
  try {
    const wfStore = new WorkflowStore(tmpDir);
    const sessionMgr = new InteractiveSessionManager();
    const planner = new LocalMultiStepPlanner({
      classify: classifyCommand,
      workflows: wfStore,
      sessionManager: sessionMgr,
    });

    const executed = [];
    let currentState = { appName: "explorer", windowTitle: "Desktop", hwnd: 10 };

    const out = await planner.executePlan("Open Chrome, then switch to my coding workspace.", {
      readState: async () => currentState,
      executeStep: async (step) => {
        executed.push(step.command);
        if (step.route.kind === "open") {
          currentState = { appName: "chrome", windowTitle: "New Tab - Google Chrome", hwnd: 22 };
        }
        return { ok: true, lane: step.route.lane, reply: `Done: ${step.command}` };
      },
    });

    assert.equal(out.ok, true);
    assert.equal(out.stepsCompleted, 2);
    assert.equal(out.modelRequests, 0, "Local multi-step workflow must make 0 model requests");
    assert.deepEqual(executed, ["Open Chrome", "switch to my coding workspace"]);

    // Run a second time -> WorkflowStore suggests compiling into a reusable shortcut!
    const out2 = await planner.executePlan("Open Chrome, then switch to my coding workspace.", {
      executeStep: async (step) => ({ ok: true, lane: step.route.lane }),
    });
    assert.equal(out2.ok, true);
    assert.ok(
      wfStore.getSaveSuggestion(["Open Chrome", "switch to my coding workspace"]),
      "Repeated verified multi-step tasks should become eligible for local playbook compilation"
    );

    // Mid-plan interruption stops immediately without dispatching remaining steps
    const tok = createCancellationToken();
    const interruptedSteps = [];
    const outInterrupted = await planner.executePlan("Open Chrome, then switch to my coding workspace.", {
      token: tok,
      executeStep: async (step) => {
        interruptedSteps.push(step.command);
        tok.cancel("escape");
        return { ok: true, lane: "L0" };
      },
    });
    assert.equal(outInterrupted.ok, false);
    assert.equal(outInterrupted.cancelled, true);
    assert.deepEqual(interruptedSteps, ["Open Chrome"], "Cancelled session must never dispatch subsequent stale steps");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Upgrade 15 & Section 4: ContinuationGuard enforces all 6 ceilings and strict Zero-Cloud-Inference Mode blocks remote AI & remote Turbo Decider cleanly", async () => {
  let now = 1_000_000;
  const guard = new ContinuationGuard({ now: () => now });
  guard.reset({
    tokenMode: "eco",
    overrides: {
      maxActions: 3,
      maxDurationMs: 5000,
      maxConsecutiveFailures: 2,
      maxModelRequests: 2,
      maxImageEgress: 1,
      maxAuthorizedTokens: 1500,
    },
  });

  assert.equal(guard.consumeAction(1).allowed, true);
  assert.equal(guard.consumeAction(2).allowed, true);
  assert.equal(guard.consumeAction(1).code, "max_actions_exceeded");

  // Consecutive failures ceiling
  guard.reset({ overrides: { maxConsecutiveFailures: 2 } });
  assert.equal(guard.recordOutcome({ ok: false }).allowed, true);
  assert.equal(guard.recordOutcome({ ok: false }).code, "max_consecutive_failures");

  // Uncertainty, lost permissions, unexpected effect, duration
  guard.reset();
  assert.equal(guard.recordOutcome({ uncertain: true }).code, "uncertain_outcome");

  guard.reset();
  assert.equal(guard.recordOutcome({ lostPermission: true }).code, "lost_permissions");

  guard.reset();
  assert.equal(guard.recordOutcome({ unexpectedEffect: true }).code, "unexpected_external_effect");

  guard.reset({ overrides: { maxDurationMs: 100 } });
  now += 150;
  assert.equal(guard.checkCanContinue().code, "max_duration_exceeded");

  // Model request, image egress, and token ceilings
  guard.reset({ overrides: { maxModelRequests: 2, maxImageEgress: 1, maxAuthorizedTokens: 1000 } });
  assert.equal(guard.consumeModelRequest({ tokens: 600, images: 1 }).allowed, true);
  assert.equal(guard.consumeImageEgress(1).code, "max_image_egress_exceeded");

  // Strict Zero-Cloud-Inference Mode (Section 4)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p18-cfg-"));
  try {
    const store = new SettingsStore(tmpDir, null);
    assert.equal(store.getAll().zeroCloudMode, false);
    const updated = store.update({ zeroCloudMode: true, turboDecision: true });
    assert.equal(updated.zeroCloudMode, true);

    // Even with a Gemini key + turboDecision=true, zeroCloudMode MUST force offline local decider!
    const cfgWithKey = { ...updated, configuredKeys: { gemini: true } };
    assert.equal(resolveDecider(cfgWithKey), "local");
    const tStat = turboStatus(cfgWithKey);
    assert.equal(tStat.active, false);
    assert.equal(tStat.pausedByZeroCloud, true);
    assert.equal(zeroCloudStatus(cfgWithKey).on, true);

    // Plain-English router intents for Zero-Cloud Mode
    assert.deepEqual(classifyCommand("turn on zero cloud mode"), {
      lane: "L0",
      kind: "run_mode",
      mode: "zero_cloud",
      on: true,
    });
    assert.deepEqual(classifyCommand("strict local mode off"), {
      lane: "L0",
      kind: "run_mode",
      mode: "zero_cloud",
      on: false,
    });

    // ContinuationGuard & LocalMultiStepPlanner block remote calls cleanly in Zero-Cloud Mode
    guard.reset({ zeroCloudMode: true });
    assert.equal(guard.consumeModelRequest({ tokens: 10, isRemote: true }).code, "zero_cloud_mode_blocked");

    const planner = new LocalMultiStepPlanner({ classify: classifyCommand });
    const blockedPlan = await planner.executePlan(
      "Analyze this complex architectural chart and redesign my slide layout",
      {
        zeroCloudMode: true,
        executeStep: async () => ({ ok: true }),
      }
    );
    assert.equal(blockedPlan.ok, false);
    assert.equal(blockedPlan.zeroCloudBlocked, true);
    assert.equal(blockedPlan.modelRequests, 0);
    assert.match(blockedPlan.reply, /Zero-Cloud Mode is active/);

    // Intelligence Tier classification sanity
    assert.equal(classifyIntelligenceTier(classifyCommand("open YouTube")), INTELLIGENCE_TIERS.TIER_0_DETERMINISTIC);
    assert.equal(classifyIntelligenceTier(classifyCommand("click Save")), INTELLIGENCE_TIERS.TIER_1_SEMANTIC_NATIVE);
    assert.equal(classifyIntelligenceTier(null, { matchedWorkflow: true }), INTELLIGENCE_TIERS.TIER_2_LOCAL_PLAYBOOK);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("DesktopBridge /v1/session endpoint supports status, plan, envelope validation, and Read-Only Scope", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p18-bridge-"));
  const bridgeFile = path.join(tmpDir, "bridge.json");
  let readOnly = false;
  const mgr = new InteractiveSessionManager();
  const planner = new LocalMultiStepPlanner({ classify: classifyCommand, sessionManager: mgr });

  const bridge = new DesktopBridge({
    bridgeFile,
    onGetScope: async () => ({ ok: true, readOnly }),
    onSession: async (body) => {
      const act = String(body.action || "status").toLowerCase();
      if (act === "status") return { ok: true, ...mgr.snapshot() };
      if (act === "plan") return { ok: true, ...planner.createPlan(body.goal || "") };
      if (act === "execute_plan") return { ok: true, executed: true };
      return { ok: false };
    },
  });

  const post = (reqPath, payload) =>
    new Promise((resolve, reject) => {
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
          res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
        }
      );
      req.on("error", reject);
      req.write(data);
      req.end();
    });

  await bridge.start();
  try {
    const pRes = await post("/v1/session", { action: "plan", goal: "Open Chrome, then switch to my coding workspace." });
    assert.equal(pRes.status, 200);
    assert.equal(pRes.body.steps.length, 2);
    assert.equal(pRes.body.requiresModelPlanner, false);

    readOnly = true;
    const planAllowed = await post("/v1/session", { action: "plan", goal: "Open Chrome" });
    assert.equal(planAllowed.status, 200, "Read-only planning must stay allowed in Read-Only Scope");

    const execBlocked = await post("/v1/session", { action: "execute_plan", goal: "Open Chrome" });
    assert.equal(execBlocked.status, 403, "Executing a mutating plan must be blocked in Read-Only Scope");
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
