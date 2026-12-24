"use strict";

/**
 * Skyfall v3.2.0 Post-Release Spot-Check Corrective Regression Suite
 *
 * Covers production boundaries identified in `Skyfall-Remaining-Fixes.md` & `Release-Check.md`:
 *  1. Upgrades 14 & 24: Route-specific target verification (wrongApp, wrongPage, lookalike domains,
 *     same-title windows, wrong tabs, missing observations, contradicting sub-verifier, positive
 *     controls incl. already-open intended app & valid redirects, acknowledgement-only mutating
 *     executor routes, and blocking dependent steps when prerequisites are unproven).
 *  2. Upgrade 14: Production bounded local replanning wired through `/v1/session` (`execute_plan`)
 *     without injecting a test-only replan callback (recoverable mismatch, no duplicate of earlier
 *     completed step, budget/replan exhaustion, stop-during-replan, unsafe-to-repeat refusal).
 *  3. Upgrade 12: Versioned `skyfall.proposal.v1` 1-to-1 Python-to-Desktop command proposal binding
 *     across BOTH `brain/src/freefall/server/dispatch.py` sender paths (`s.request` & `s.emit`),
 *     rejecting missing, malformed, incomplete, duplicate, expired, stale, or mismatched proposals
 *     with zero side effects.
 *  4. Upgrade 30: Non-circular benchmark verification refusing no-op executors, wrong targets,
 *     missing callbacks, and acknowledgement-as-verified inflation.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { classifyCommand } = require("../src/router");
const { LocalResultVerifier } = require("../src/safety-engine");
const {
  InteractiveSessionManager,
  LocalMultiStepPlanner,
  StreamedProposalAccumulator,
  bindAndValidateBrainCommandBatch,
  createProductionLocalReplanner,
} = require("../src/agent-runtime");
const { CommandExecutor } = require("../src/executor");
const { DesktopBridge } = require("../src/desktop-bridge");
const { MetricsTracker, formatReceipt } = require("../src/metrics");
const { createCancellationToken } = require("../src/task-queue");

function postBridgeJson(port, token, urlPath, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body || {}), "utf8");
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: urlPath,
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Content-Length": payload.length,
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (d) => (raw += d.toString("utf8")));
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode, json: JSON.parse(raw) });
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// 1. Upgrades 14 & 24 — False-Positive Action Verification & Status Propagation
// ---------------------------------------------------------------------------

test("Area 1 (24/14): LocalResultVerifier rejects wrongApp, wrongPage, lookalike domains, same-title windows, wrong tabs, missing observations, and contradicted sub-verifiers while accepting positive controls", async () => {
  const verifier = new LocalResultVerifier();
  const before = { hwnd: 1, appName: "Notepad", windowTitle: "note" };
  const wrongAfter = { hwnd: 2, appName: "Paint", windowTitle: "Drawing" };

  // Original effects.cjs failure 1: Paint opening for `open calculator` MUST fail
  const wrongApp = verifier.verify({
    route: classifyCommand("open calculator"),
    res: { ok: true },
    before,
    after: wrongAfter,
  });
  assert.equal(wrongApp.verified, false);
  assert.equal(wrongApp.status, "failed");

  // Original effects.cjs failure 2: Unrelated navigation for `https://example.org` MUST fail
  const wrongPage = verifier.verify({
    route: { kind: "open", target: "https://example.org" },
    res: { ok: true },
    domBefore: { url: "https://example.net" },
    domAfter: { url: "https://unrelated.invalid" },
  });
  assert.equal(wrongPage.verified, false);
  assert.equal(wrongPage.status, "failed");

  // Lookalike domains MUST fail (no loose substring matching!)
  for (const spoofUrl of [
    "https://evil-example.org/login",
    "https://notexample.org/",
    "https://example.org.attacker.invalid/",
    "https://example-org.com/",
  ]) {
    const spoof = verifier.verify({
      route: { kind: "open", target: "https://example.org" },
      res: { ok: true },
      domBefore: { url: "https://example.net" },
      domAfter: { url: spoofUrl },
    });
    assert.equal(spoof.verified, false, `Lookalike URL ${spoofUrl} must not verify for example.org`);
    assert.equal(spoof.status, "failed");
  }

  // Same-title window in a different application (Notepad editing "Calculator - Notepad") MUST fail
  const sameTitleWrongProc = verifier.verify({
    route: classifyCommand("open calculator"),
    res: { ok: true },
    before: { hwnd: 1, appName: "Explorer", windowTitle: "Documents" },
    after: { hwnd: 9, appName: "Notepad", windowTitle: "Calculator - Notepad" },
  });
  assert.equal(sameTitleWrongProc.verified, false);
  assert.equal(sameTitleWrongProc.status, "failed");

  // Wrong browser tab selection MUST fail
  const wrongTab = verifier.verify({
    route: classifyCommand("switch to tab 2"),
    res: { ok: true },
    before: { index: 1, title: "Docs" },
    after: { index: 3, title: "Music" },
  });
  assert.equal(wrongTab.verified, false);
  assert.equal(wrongTab.status, "failed");

  // Unrelated foreground change during a control click MUST NOT claim verified
  const unrelatedFg = verifier.verify({
    route: classifyCommand("click Save"),
    res: { ok: true },
    before: { hwnd: 10, appName: "Notepad", windowTitle: "Untitled - Notepad" },
    after: { hwnd: 99, appName: "Paint", windowTitle: "Untitled - Paint" },
  });
  assert.equal(unrelatedFg.verified, false);

  // Missing post-action observation MUST return unknown (never verified)
  const missingObs = verifier.verify({
    route: classifyCommand("open calculator"),
    res: { ok: true },
    before,
    after: null,
  });
  assert.equal(missingObs.verified, false);
  assert.equal(missingObs.status, "unknown");

  // Contradicted sub-verifier (`res.verified: true` claiming success while `after` is Paint) MUST fail
  const contradictedSub = verifier.verify({
    route: classifyCommand("open calculator"),
    res: { ok: true, verified: true, appName: "Paint" },
    before,
    after: wrongAfter,
  });
  assert.equal(contradictedSub.verified, false);
  assert.equal(contradictedSub.status, "failed");

  // Positive control 1: Real Calculator window opened
  const calcOk = verifier.verify({
    route: classifyCommand("open calculator"),
    res: { ok: true },
    before,
    after: { hwnd: 42, appName: "CalculatorApp", windowTitle: "Calculator" },
  });
  assert.equal(calcOk.verified, true);
  assert.equal(calcOk.status, "verified");

  // Positive control 2: Already-open intended app in foreground (hwnd unchanged 42 -> 42)
  const alreadyOpenCalc = verifier.verify({
    route: classifyCommand("open calculator"),
    res: { ok: true },
    before: { hwnd: 42, appName: "CalculatorApp", windowTitle: "Calculator" },
    after: { hwnd: 42, appName: "CalculatorApp", windowTitle: "Calculator" },
  });
  assert.equal(alreadyOpenCalc.verified, true);
  assert.equal(alreadyOpenCalc.status, "verified");

  // Positive control 3: Valid navigation & legitimate redirects (www, http->https, youtu.be->youtube.com, gmail->accounts.google.com)
  for (const [target, finalUrl] of [
    ["https://example.org", "https://www.example.org/"],
    ["http://example.org/docs", "https://example.org/docs"],
    ["https://www.example.org/projects/skyfall", "https://example.org/projects/skyfall"],
    ["https://youtu.be/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
    ["https://gmail.com", "https://mail.google.com/mail/u/0/"],
  ]) {
    const navOk = verifier.verify({
      route: { kind: "open", target },
      res: { ok: true },
      domBefore: { url: "about:blank" },
      domAfter: { url: finalUrl },
    });
    assert.equal(navOk.verified, true, `Legitimate redirect ${target} -> ${finalUrl} must verify`);
    assert.equal(navOk.status, "verified");
  }
});

test("Area 1 (14/24): Planner never labels wrong-app or acknowledgement-only executor routes as verified and halts dependent steps when prerequisite is unproven", async () => {
  const before = { hwnd: 1, appName: "Notepad", windowTitle: "note" };
  const wrongAfter = { hwnd: 2, appName: "Paint", windowTitle: "Drawing" };
  const planner = new LocalMultiStepPlanner({ classify: classifyCommand });

  // Wrong-app plan must fail and NEVER report verified completion
  let n = 0;
  const wrongPlan = await planner.executePlan("open calculator", {
    readState: async () => (n++ ? wrongAfter : before),
    executeStep: async () => ({ ok: true }),
  });
  assert.equal(wrongPlan.ok, false);
  assert.equal(wrongPlan.verified, false);
  assert.ok(!/verified local step/i.test(wrongPlan.reply));

  // Genuine supported mutating route that reaches CommandExecutor (`volume up` -> `press volume_up`)
  const dispatchedWin32 = [];
  const fakeWin32 = {
    pressChord: (chord) => {
      dispatchedWin32.push(chord);
      return true;
    },
    getCursorPos: () => ({ x: 100, y: 100 }),
    releaseAll: () => [],
  };
  const realExecutor = new CommandExecutor({ win32: fakeWin32 });

  const ackPlan = await planner.executePlan("volume up", {
    readState: async () => before,
    executeStep: async (step) => {
      assert.equal(step.route.kind, "media_key");
      const r = await realExecutor.executeOne({ cmd_id: "c_vol", line: `press ${step.route.key}` }, "background");
      return { ok: r.ok, lane: "L0" };
    },
  });
  assert.equal(dispatchedWin32.length, 1);
  assert.equal(ackPlan.results[0].verified, false);
  assert.equal(ackPlan.results[0].verifyStatus, "acknowledged");
  assert.equal(ackPlan.verified, false);
  assert.equal(ackPlan.verifyStatus, "acknowledged");
  assert.ok(!/\bcompleted\s+\d+\s+verified\b/i.test(ackPlan.reply), `Reply must not claim verified: ${ackPlan.reply}`);

  // Receipt & telemetry propagation for acknowledged-only actions
  const metrics = new MetricsTracker(10);
  const entry = metrics.record({
    lane: "L0",
    action: "volume up",
    ok: true,
    verified: false,
    verifyStatus: "acknowledged",
    elapsedMs: 4,
  });
  assert.equal(entry.verified, false);
  assert.equal(entry.verifyStatus, "acknowledged");
  assert.ok(formatReceipt({ lane: "L0", elapsedMs: 4, verifyStatus: "acknowledged" }).includes("ack"));

  // Dependent step prevention: if Step 1 ("open notepad") is unproven (`acknowledged` or `unknown`), Step 2 ("type hello") MUST NOT run!
  const ranSteps = [];
  const depPlan = await planner.executePlan("open notepad, then type hello", {
    readState: async () => null, // missing observation -> step 1 is `unknown` (unproven)
    executeStep: async (step) => {
      ranSteps.push(step.command);
      return { ok: true };
    },
  });
  assert.deepEqual(ranSteps, ["open notepad"], "Dependent step 'type hello' must not run when 'open notepad' is unproven");
  assert.equal(depPlan.ok, false);
  assert.equal(depPlan.verified, false);
  assert.equal(depPlan.stoppedOnUnprovenPrerequisite, true);
});

// ---------------------------------------------------------------------------
// 2. Upgrade 14 — Production Bounded Replanning via Real `/v1/session` Bridge
// ---------------------------------------------------------------------------

test("Area 2 (14): Production `/v1/session` execute_plan uses built-in local replanner on recoverable mismatch without repeating completed steps, and enforces exhaustion, cancellation, and unsafe-to-repeat stops", async () => {
  assert.equal(typeof createProductionLocalReplanner, "function", "createProductionLocalReplanner must be exported and wired");

  const sessionManager = new InteractiveSessionManager();
  const planner = new LocalMultiStepPlanner({
    classify: classifyCommand,
    sessionManager,
  });

  // Wire a real HTTP DesktopBridge matching main.js handleBridgeSession("execute_plan") with NO test-injected replan callback!
  const executedCommands = [];
  let stateReads = 0;
  let currentWindow = {
    hwnd: 10,
    appName: "Explorer",
    windowTitle: "Desktop",
    openWindows: [{ hwnd: 10, appName: "Explorer", title: "Desktop" }],
    browserTabs: [{ index: 1, title: "Home" }, { index: 2, title: "Project Docs" }],
  };

  const bridge = new DesktopBridge({
    port: 0,
    bridgeFile: path.join(require("node:os").tmpdir(), `skyfall-replan-test-${process.pid}.json`),
    onSession: async (body) => {
      if (body.action === "execute_plan") {
        return planner.executePlan(body.goal, {
          zeroCloudMode: true,
          budgetOverrides: body.budget || {},
          readState: async () => {
            stateReads++;
            return {
              ...currentWindow,
              openWindows: currentWindow.openWindows.map((w) => ({ ...w })),
              browserTabs: currentWindow.browserTabs.map((t) => ({ ...t })),
            };
          },
          executeStep: async (step) => {
            executedCommands.push(step.command);
            const low = step.command.toLowerCase();
            if (low === "show numbers") {
              return { ok: true, verified: true, verifyVia: "overlay_numbers" };
            }
            if (low === "switch to calculator") {
              // Calculator isn't open yet -> recoverable failure (`window_not_found`, 0 side effects)
              const hasCalc = currentWindow.openWindows.some((w) => /calc/i.test(w.appName));
              if (!hasCalc) {
                return { ok: false, error: "window_not_found", reply: "No open Calculator window found." };
              }
              currentWindow = {
                ...currentWindow,
                hwnd: 55,
                appName: "CalculatorApp",
                windowTitle: "Calculator",
              };
              return { ok: true };
            }
            if (low === "open calculator") {
              currentWindow = {
                ...currentWindow,
                hwnd: 55,
                appName: "CalculatorApp",
                windowTitle: "Calculator",
                openWindows: [...currentWindow.openWindows, { hwnd: 55, appName: "CalculatorApp", title: "Calculator" }],
              };
              return { ok: true };
            }
            return { ok: true };
          },
        });
      }
      return { ok: false, error: "unsupported" };
    },
  });

  await bridge.start();
  try {
    // 1) Recoverable mismatch: Step 1 ("show numbers") succeeds once; Step 2 ("switch to calculator") fails with
    //    `window_not_found`; built-in production local replanner reads fresh state and replaces Step 2 with
    //    "open calculator" WITHOUT repeating Step 1!
    const resp = await postBridgeJson(bridge.port, bridge.token, "/v1/session", {
      action: "execute_plan",
      goal: "show numbers, then switch to calculator",
    });
    assert.equal(resp.status, 200);
    assert.equal(resp.json.ok, true);
    assert.equal(resp.json.verified, true);
    assert.equal(resp.json.replansUsed, 1);
    assert.equal(resp.json.modelRequests, 0);
    assert.equal(
      executedCommands.filter((c) => c.toLowerCase() === "show numbers").length,
      1,
      "Earlier successful step must NOT be duplicated during replan"
    );
    assert.equal(
      executedCommands.filter((c) => c.toLowerCase() === "open calculator").length,
      1,
      "Replanned 'open calculator' must execute exactly once"
    );
    assert.equal(currentWindow.appName, "CalculatorApp");
    assert.ok(stateReads >= 4, "Replanner must perform fresh state read before & after replacement");

    // 2) Replan exhaustion: unrecoverable missing unknown app stops honestly when maxReplans exhausted
    const exhaust = await planner.executePlan("switch to NonExistentAppXYZ", {
      maxReplans: 1,
      readState: async () => currentWindow,
      executeStep: async () => ({ ok: false, error: "window_not_found" }),
    });
    assert.equal(exhaust.ok, false);
    assert.ok(exhaust.replansUsed <= 1);

    // 3) Stop during replan: cancellation token triggered during fresh state read aborts immediately with 0 replacement dispatches
    const cancelTok = createCancellationToken();
    const postCancelCmds = [];
    const stoppedPlan = await planner.executePlan("switch to notepad", {
      token: cancelTok,
      readState: async () => {
        if (postCancelCmds.length >= 1) cancelTok.cancel("user_stopped_during_replan");
        return currentWindow;
      },
      executeStep: async (s) => {
        postCancelCmds.push(s.command);
        return { ok: false, error: "window_not_found" };
      },
    });
    assert.equal(stoppedPlan.cancelled, true);
    assert.equal(postCancelCmds.length, 1, "Zero replacement steps may dispatch after cancellation during replan");

    // 4) Unsafe-to-repeat non-idempotent uncertain effect (`type hello` with partialProgress / unknown outcome) MUST NOT replan
    let typeCalls = 0;
    const unsafePlan = await planner.executePlan("type hello", {
      readState: async () => ({ hwnd: 55, appName: "Notepad", windowTitle: "Untitled", focus: { value: null } }),
      executeStep: async () => {
        typeCalls++;
        return { ok: true, partialProgress: { insertedChars: 3 } };
      },
    });
    assert.equal(typeCalls, 1, "Uncertain / partially-inserted typing must never be repeated by replanner");
    assert.equal(unsafePlan.ok, false);
    assert.equal(unsafePlan.replansUsed, 0);
  } finally {
    await bridge.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Upgrade 12 — Python `dispatch.py` 1-to-1 Proposal Binding
// ---------------------------------------------------------------------------

test("Area 3 (12): Both Python dispatch.py computer.commands sender paths emit skyfall.proposal.v1 envelopes and Desktop rejects missing, duplicate, expired, stale, incomplete, or mismatched proposals with zero side effects", async () => {
  assert.equal(typeof bindAndValidateBrainCommandBatch, "function", "bindAndValidateBrainCommandBatch must be exported");

  // Exercise real Python serialization for BOTH `dispatch.py` paths (`WireSink.execute` line 371 & `_release_after_stalled_move` line 748)
  const pyExe = path.resolve(__dirname, "..", "..", "brain", ".venv", "Scripts", "python.exe");
  const pyScript = [
    "import asyncio, json",
    "from types import SimpleNamespace",
    "from freefall.commands import parse_line",
    "from freefall.server.dispatch import WireSink, SessionBrain",
    "class FakeSession:",
    "    def __init__(self):",
    "        self.id = 's_prop_test'",
    "        self.mode = 'background'",
    "        self.local = False",
    "        self.serial = 1",
    "        self.cmd_id = 'c_000000000001'",
    "        self.sent_cmd_id = None",
    "        self.current_task_id = 't_101'",
    "        self.proposal_generation = 2",
    "        self.instruction_revision = 5",
    "        self.target_app = 'Notepad'",
    "        self.capabilities = {'proposals.v1'}",
    "        self.acted = []",
    "        self.action_times = []",
    "        self.last_scroll = None",
    "        self.sent = []",
    "        self.clock = SimpleNamespace(now=lambda: 1.0)",
    "        self._frame = SimpleNamespace(seq=7, t=0.9, data=b'\\xff\\xd8\\xff\\xd9', width=1280, height=720, meta={'display': 1, 'scale': 1.0})",
    "        self.ring = SimpleNamespace(newest=lambda: self._frame)",
    "    def scripted_ok(self, m): return True",
    "    def validate_mode(self, m): pass",
    "    def frame_hold(self, f): return None",
    "    async def label(self, l): pass",
    "    async def emit(self, typ, **kw): self.sent.append({'via': 'emit', 'type': typ, 'data': kw})",
    "    async def request(self, cid, typ, timeout, **kw):",
    "        self.sent.append({'via': 'request', 'type': typ, 'data': kw})",
    "        return {'cmd_id': cid, 'ok': True, 'at': 1.0}",
    "async def main():",
    "    s = FakeSession()",
    "    sink = WireSink(s)",
    "    cmd = parse_line('scroll 0 0 0 240')",
    "    await sink.execute(cmd, s._frame)",
    "    # Exercise path 2: SessionBrain._release_after_stalled_move directly!",
    "    dummy_brain = SimpleNamespace(executor=SimpleNamespace(s=s), ring=s.ring)",
    "    await SessionBrain._release_after_stalled_move(dummy_brain)",
    "    print(json.dumps(s.sent))",
    "asyncio.run(main())",
  ].join("\n");

  const pyRes = spawnSync(pyExe, ["-c", pyScript], { encoding: "utf8", timeout: 10000 });
  assert.equal(pyRes.status, 0, `Python proposal serialization failed: ${pyRes.stderr}`);
  const messages = JSON.parse(pyRes.stdout.trim());
  const cmdMsgs = messages.filter((m) => m.type === "computer.commands");
  assert.equal(cmdMsgs.length, 2, "Both request and emit computer.commands paths must be exercised");

  const accumulator = new StreamedProposalAccumulator();
  accumulator.resetForSession("s_prop_test", 2);
  const executed = [];
  const disposableExec = async (derivedCmds) => {
    for (const c of derivedCmds) executed.push(c);
    return derivedCmds.map((c) => ({ cmd_id: c.cmd_id, ok: true }));
  };

  // 1) Valid Python `request` path batch executes once, derived from validated envelope
  const valid1 = bindAndValidateBrainCommandBatch(cmdMsgs[0].data, {
    accumulator,
    sessionId: "s_prop_test",
    sessionGeneration: 2,
    minInstructionRevision: 5,
    maxInstructionRevision: 5,
    currentObservationVersion: 7,
    requireProposals: true,
    currentTaskId: "t_101",
    now: Date.now(),
  });
  assert.equal(valid1.ok, true, `Valid Python proposal batch rejected: ${valid1.reason}`);
  await disposableExec(valid1.derivedCmds);
  assert.equal(executed.length, 1);
  assert.equal(executed[0].line, "scroll 0 0 0 240");

  // 2) Valid Python `emit` path batch (`release mouse`) executes once
  const valid2 = bindAndValidateBrainCommandBatch(cmdMsgs[1].data, {
    accumulator,
    sessionId: "s_prop_test",
    sessionGeneration: 2,
    minInstructionRevision: 5,
    maxInstructionRevision: 5,
    currentObservationVersion: 7,
    requireProposals: true,
    currentTaskId: "t_101",
    now: Date.now(),
  });
  assert.equal(valid2.ok, true);
  await disposableExec(valid2.derivedCmds);
  assert.equal(executed.length, 2);

  // 3) Replay / duplicate actionId MUST reject with 0 side effects
  const dup = bindAndValidateBrainCommandBatch(cmdMsgs[0].data, {
    accumulator,
    sessionId: "s_prop_test",
    sessionGeneration: 2,
    minInstructionRevision: 5,
    maxInstructionRevision: 5,
    currentObservationVersion: 7,
    requireProposals: true,
    currentTaskId: "t_101",
    now: Date.now(),
  });
  assert.equal(dup.ok, false);
  assert.match(dup.reason, /duplicate/i);

  // 4) Missing envelope when `requireProposals: true` MUST reject with 0 side effects
  const missing = bindAndValidateBrainCommandBatch(
    { cmds: [{ cmd_id: "c_99", line: "click 100 100", seq: 7, frame_seq: 7, mode: "background" }] },
    { accumulator, sessionId: "s_prop_test", sessionGeneration: 2, requireProposals: true, currentTaskId: "t_101", now: Date.now() }
  );
  assert.equal(missing.ok, false);

  // 5) Mismatched command line vs validated envelope (`envelope` says `scroll 0 0 0 240`, `cmd` tampered to `open "cmd.exe"`) MUST reject!
  const freshEnv = JSON.parse(JSON.stringify(cmdMsgs[0].data));
  freshEnv.cmds[0].cmd_id = "c_tampered";
  freshEnv.envelopes[0].actionId = "c_tampered";
  freshEnv.envelopes[0].cmdId = "c_tampered";
  freshEnv.cmds[0].line = 'open "calc"';
  const tampered = bindAndValidateBrainCommandBatch(freshEnv, {
    accumulator,
    sessionId: "s_prop_test",
    sessionGeneration: 2,
    minInstructionRevision: 5,
    maxInstructionRevision: 5,
    currentObservationVersion: 7,
    requireProposals: true,
    currentTaskId: "t_101",
    now: Date.now(),
  });
  assert.equal(tampered.ok, false);
  assert.match(tampered.reason, /mismatch/i);

  // 6) Incomplete partial stream fragment MUST reject with 0 side effects
  const partial = bindAndValidateBrainCommandBatch(
    {
      cmds: [{ cmd_id: "c_part", line: "scroll 0 0 0 120", seq: 7, frame_seq: 7, mode: "background" }],
      proposalChunk: '{"taskId":"t_101","actionId":"c_part"', // truncated JSON without newline
    },
    { accumulator, sessionId: "s_prop_test", sessionGeneration: 2, requireProposals: true, currentTaskId: "t_101", now: Date.now() }
  );
  assert.equal(partial.ok, false);
  assert.equal(executed.length, 2, "All invalid batches must cause zero side effects");

  // 7) Reconnect resets lifecycle replay tracking for a new session generation
  accumulator.resetForSession("s_prop_reconnected", 3);
  const reconnectedBatch = JSON.parse(JSON.stringify(cmdMsgs[0].data));
  reconnectedBatch.envelopes[0].sessionId = "s_prop_reconnected";
  reconnectedBatch.envelopes[0].sessionGeneration = 3;
  const afterReconnect = bindAndValidateBrainCommandBatch(reconnectedBatch, {
    accumulator,
    sessionId: "s_prop_reconnected",
    sessionGeneration: 3,
    minInstructionRevision: 5,
    maxInstructionRevision: 5,
    currentObservationVersion: 7,
    requireProposals: true,
    currentTaskId: "t_101",
    now: Date.now(),
  });
  assert.equal(afterReconnect.ok, true);

  // 8) End-to-end live WebSocket round-trip: real Python `freefall serve` -> BrainClient -> msg:computer.commands -> bindAndValidateBrainCommandBatch -> disposable CommandExecutor
  const { BrainClient } = require("../src/brain-client");
  const liveClient = new BrainClient();
  const liveAcc = new StreamedProposalAccumulator();
  const wsDispatched = [];
  const wsWin32 = {
    scroll: (x, y, dx, dy) => {
      wsDispatched.push({ op: "scroll", x, y, dx, dy });
      return true;
    },
    borrowAndAct: async (_x, _y, fn) => fn(),
    moveCursor: () => true,
    setCursorPos: () => true,
    getCursorPos: () => ({ x: 200, y: 200 }),
    releaseAll: () => [],
  };
  const wsExec = new CommandExecutor({ win32: wsWin32, clockNow: () => liveClient.clockNow() });
  try {
    await liveClient.startBrain({ provider: "fake:demo", decider: "local", stt: "off" });
    const info = await liveClient.connectSession({
      displays: [{ id: 1, width_pt: 1280, height_pt: 720, scale: 1, origin: [0, 0] }],
      mode: "dry-run",
      sessionGeneration: 4,
      instructionRevision: 2,
    });
    assert.equal(info.proposals_v1, true, "Python session.created must confirm proposals_v1 capability");
    liveAcc.resetForSession(liveClient.sessionId, 4);

    let receivedWirePayload = null;
    const doneP = new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ timedOut: true }), 10000);
      liveClient.on("msg:computer.commands", async (wireData) => {
        receivedWirePayload = wireData;
        const b = bindAndValidateBrainCommandBatch(wireData, {
          accumulator: liveAcc,
          sessionId: liveClient.sessionId,
          sessionGeneration: 4,
          minInstructionRevision: 2,
          maxInstructionRevision: 2,
          currentObservationVersion: 1,
          requireProposals: true,
          currentTaskId: (wireData.envelopes && wireData.envelopes[0] && wireData.envelopes[0].taskId) || "",
          now: Date.now(),
        });
        if (!b.ok) {
          liveClient.sendCommandResults(
            (wireData.cmds || []).map((c) => ({ cmd_id: c.cmd_id, ok: false, error: b.reason }))
          );
          return;
        }
        const results = await wsExec.executeBatch(
          b.derivedCmds.map((c) => ({ ...c, mode: "background" })),
          "background"
        );
        liveClient.sendCommandResults(results);
      });
      liveClient.on("msg:task.updated", (d) => {
        if (d.state === "done" || d.state === "stopped") {
          clearTimeout(timer);
          resolve({ timedOut: false, task: d });
        }
      });
    });

    const validJpeg = Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
      "base64"
    );
    liveClient.sendFrame(validJpeg, { width: 1280, height: 720, display: 1, scale: 1 });
    liveClient.sendText("scroll down", { session_generation: 4, instruction_revision: 2 });
    const doneRes = await doneP;
    assert.equal(doneRes.timedOut, false);
    assert.equal(doneRes.task.state, "done");
    assert.ok(receivedWirePayload && Array.isArray(receivedWirePayload.envelopes));
    assert.equal(receivedWirePayload.proposalContract, "skyfall.proposal.v1");
    assert.equal(wsDispatched.length, 1, "Validated WebSocket command must execute once on disposable target");
  } finally {
    await liveClient.stop();
  }
});

// ---------------------------------------------------------------------------
// 4. Upgrade 25 — Live Windows Hook Tagged Negative Control & Mid-Drag Release
// ---------------------------------------------------------------------------

test("Area 4 (25): Live low-level Windows hook ignores SKYF-tagged agent input and mid-drag takeover cancels queued tasks and releases all held buttons/keys with zero stuck inputs", async () => {
  if (process.platform !== "win32") return;
  const { runNegativeControlAndDragReleaseCheck } = require("../../scripts/measure-physical-takeover");
  const res = await runNegativeControlAndDragReleaseCheck();
  assert.equal(res.ok, true, `Takeover negative-control/drag-release check failed: ${JSON.stringify(res)}`);
  assert.equal(res.taggedNegativeControl.falsePositiveTakeover, false);
  assert.ok(res.taggedNegativeControl.syntheticEventsIgnoredDelta >= 4);
  assert.equal(res.midDragRelease.dragInterrupted, true);
  assert.equal(res.midDragRelease.queuedDependentCancelled, true);
  assert.equal(res.midDragRelease.postTakeoverDispatches, 0);
  assert.equal(res.midDragRelease.stuckInputs, 0);
});

// ---------------------------------------------------------------------------
// 5. Upgrade 30 — Non-Circular Independent Benchmark Verification
// ---------------------------------------------------------------------------

test("Area 5 (30): verifyIndependentCommandEffect rejects no-op executors returning success, wrong targets, missing/duplicate callbacks, and missing hook receipts while preserving all 60 corpus commands", () => {
  const {
    EVERYDAY_COMMAND_CORPUS,
    verifyIndependentCommandEffect,
  } = require("../../scripts/run-ascension-benchmarks");

  assert.equal(EVERYDAY_COMMAND_CORPUS.length, 60, "Original 60-command published corpus must remain intact");

  const baseObs = {
    leftHwnd: 101,
    rightHwnd: 202,
    foregroundHwnd: 101,
    saveClicks: 2,
    numbersVisible: false,
    diskZeroCloudMode: false,
  };

  // 1) No-op executor claiming `{ ok: true, verified: true }` when real observed state did not change MUST fail!
  for (const cmd of ["click Save", "turn on zero cloud mode", "show numbers"]) {
    const noop = verifyIndependentCommandEffect({
      command: cmd,
      beforeObs: baseObs,
      afterObs: { ...baseObs },
      execRes: { ok: true, verified: true },
      callbackCount: 1,
    });
    assert.equal(noop.verified, false, `No-op executor for '${cmd}' must fail independent verification`);
    assert.equal(noop.outcome, "failed");
  }

  // 2) Wrong target focused (`focus the window on the right` left foreground on `101` instead of `202`) MUST fail!
  const wrongTarget = verifyIndependentCommandEffect({
    command: "focus the window on the right",
    beforeObs: baseObs,
    afterObs: { ...baseObs, foregroundHwnd: 101 },
    execRes: { ok: true, verified: true },
    callbackCount: 1,
  });
  assert.equal(wrongTarget.verified, false);
  assert.equal(wrongTarget.outcome, "failed");

  // 3) Missing callback (`callbackCount: 0`) or duplicate dispatch (`callbackCount: 2`) MUST fail!
  const missingCb = verifyIndependentCommandEffect({
    command: "click Save",
    beforeObs: baseObs,
    afterObs: { ...baseObs, saveClicks: 3 },
    execRes: { ok: true },
    callbackCount: 0,
  });
  assert.equal(missingCb.verified, false);
  assert.equal(missingCb.reason, "missing_callback");

  const dupCb = verifyIndependentCommandEffect({
    command: "click Save",
    beforeObs: baseObs,
    afterObs: { ...baseObs, saveClicks: 3 },
    execRes: { ok: true },
    callbackCount: 2,
  });
  assert.equal(dupCb.verified, false);
  assert.match(dupCb.reason, /duplicate_callbacks/);

  // 4) Missing hook stdout receipt (`SKYFALL_FAST_DISPATCH_DONE`) MUST fail hook verification!
  const missingReceipt = verifyIndependentCommandEffect({
    command: "show numbers",
    beforeObs: baseObs,
    afterObs: { ...baseObs, numbersVisible: true },
    execRes: { ok: true },
    callbackCount: 1,
    requireHookReceipt: true,
    hasHookReceipt: false,
  });
  assert.equal(missingReceipt.verified, false);
  assert.equal(missingReceipt.reason, "missing_hook_stdout_receipt");

  // 5) Missing post-action observation returns `unknown` (never `verified`)
  const missingObs = verifyIndependentCommandEffect({
    command: "click Save",
    beforeObs: baseObs,
    afterObs: null,
    execRes: { ok: true },
    callbackCount: 1,
  });
  assert.equal(missingObs.verified, false);
  assert.equal(missingObs.outcome, "unknown");

  // 6) Positive control: real independent state change + single callback + hook receipt verifies cleanly
  const realEffect = verifyIndependentCommandEffect({
    command: "click Save",
    beforeObs: baseObs,
    afterObs: { ...baseObs, saveClicks: 3 },
    execRes: { ok: true },
    callbackCount: 1,
    requireHookReceipt: true,
    hasHookReceipt: true,
  });
  assert.equal(realEffect.verified, true);
  assert.equal(realEffect.outcome, "verified");
});

// ---------------------------------------------------------------------------
// 6. Release Provenance & Packaging Integrity — Deterministic LF Panel + Wheel Data
// ---------------------------------------------------------------------------

test("Area 6: Bundled MCP Control Panel panel.html uses deterministic LF line endings and is included in Python wheel package-data", () => {
  const fs = require("node:fs");
  const repoRoot = path.resolve(__dirname, "..", "..");
  const panelPath = path.join(repoRoot, "brain", "src", "freefall", "mcp", "ui", "dist", "panel.html");
  const pyprojectPath = path.join(repoRoot, "brain", "pyproject.toml");
  const gitattributesPath = path.join(repoRoot, ".gitattributes");

  assert.ok(fs.existsSync(panelPath), "Bundled panel.html must exist");
  const panelRaw = fs.readFileSync(panelPath, "utf8");
  assert.equal((panelRaw.match(/\r\n/g) || []).length, 0, "panel.html must have 0 CRLF line endings so build, Git blob, and checkout hashes match");
  assert.ok(panelRaw.includes("ui/initialize"), "panel.html must include MCP App handshake");

  const pyprojectRaw = fs.readFileSync(pyprojectPath, "utf8");
  assert.match(
    pyprojectRaw,
    /mcp\/ui\/dist\/panel\.html/,
    "brain/pyproject.toml [tool.setuptools.package-data] must include mcp/ui/dist/panel.html for standalone wheel builds"
  );
  assert.ok(fs.existsSync(gitattributesPath), ".gitattributes must enforce LF on panel.html");
});
