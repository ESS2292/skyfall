"use strict";

/**
 * Durable regressions for the five remaining defects on candidate 9631f33.
 * These tests exercise production modules and the same extracted main.js paths
 * used by the independent audit probes. They must fail on the defective
 * baseline and pass only when the architectural fix is present.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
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
const {
  classifyFocusTarget,
  doesUrlMatchExpectedTarget,
  executeVerifiedFocusApp,
  executeVerifiedOpen,
} = require("../src/verified-actions");
const { FollowUpMemory } = require("../src/followup-memory");

const MAIN_SRC = fs.readFileSync(path.resolve(__dirname, "..", "src", "main.js"), "utf8");

function extract(a, b) {
  const i = MAIN_SRC.indexOf(a);
  const j = MAIN_SRC.indexOf(b, i + 1);
  if (i < 0 || j < 0) throw new Error(`Unable to extract ${a}`);
  return MAIN_SRC.slice(i, j);
}

async function runSessionPlan(goal, { tab = false, windows = [] } = {}) {
  const log = [];
  let state = { appName: "Explorer", hwnd: 1, windowTitle: "Desktop", elements: [] };
  const runtime = require("../src/agent-runtime");
  const ctx = {
    ...runtime,
    ...require("../src/router"),
    ...require("../src/task-queue"),
    sessionManager: new runtime.InteractiveSessionManager(),
    localPlanner: null,
    workflows: null,
    manualShieldPaused: false,
    store: { getAll: () => ({ zeroCloudMode: true }) },
    process: { pid: 1 },
    uia: {
      windows: async () => ({ windows }),
      browserTabs: async () => ({
        tabs: tab ? [{ index: 2, title: "Calculator review", url: "https://example.org/review" }] : [],
      }),
    },
    getUiaSnapshotFast: async () => ({ snapshot: state }),
    handleBridgeDo: async ({ command }) => {
      log.push(command);
      if (command === "switch to calculator" || command === "focus app calculator") {
        return { ok: false, error: "window_not_found" };
      }
      if (command === "switch to tab 2") {
        return {
          ok: true,
          tab: { index: 2, title: "Calculator review", url: "https://example.org/review", active: true },
        };
      }
      if (command === "open calculator") {
        state = { appName: "CalculatorApp", hwnd: 3, windowTitle: "Calculator", elements: [] };
        return { ok: true };
      }
      return { ok: true };
    },
  };
  const result = await vm.runInNewContext(
    extract("async function handleBridgeSession(", "async function handleBridgePerception(") +
      `;handleBridgeSession({action:'execute_plan',goal:${JSON.stringify(goal)}})`,
    ctx
  );
  return { log, result, state };
}

async function runExtractedSmoke(overrides = {}) {
  let result;
  let exit;
  const ctx = {
    process: { pid: 1 },
    uia: {
      ping: async () => ({ ok: true }),
      windows: async () => ({ ok: true, windows: [] }),
      browserTabs: async () => ({ ok: true, tabs: [] }),
      close() {},
    },
    refreshUiaSnapshot: async () => ({ elements: [] }),
    detectSubscriptionsCoalesced: async () => ({ plans: [] }),
    resolveAutoConnectProvider: () => null,
    store: { getAll: () => ({}) },
    connectBrainFromSettings: async () => ({ session: "fixture" }),
    brain: {
      on(ev, fn) {
        if (ev === "msg:task.updated") this._task = fn;
      },
      sendFrame() {},
      sendText(_text, opts = {}) {
        if (this._task) {
          this._task({
            state: "done",
            task_id: 7,
            id: 7,
            request_id: opts.request_id,
            session_generation: opts.session_generation,
          });
        }
      },
      stop: async () => {},
      verified: true,
    },
    overlayWindows: new Map([[1, { win: { getNativeWindowHandle: () => 1 } }]]),
    win32: { excludeWindowFromCapture: () => true },
    approvalWin: { getNativeWindowHandle: () => 2 },
    runShowcaseDemo: async () => ({ ok: true }),
    checkShellCommand: () => ({ hardBlocked: true }),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout,
    Buffer,
    Date,
    Math,
    activeDisplay: null,
    cancellationController: { currentEpoch: () => 1 },
    sessionManager: { state: { generation: 1 }, currentRevision: () => 1 },
    app: { getVersion: () => "3.2.0", exit: (x) => { exit = x; } },
    barWin: null,
    formatPlanLabel: () => "",
    metrics: { snapshot: () => ({}) },
    brainTaskActive: false,
    brainTaskEpoch: 1,
    console: {
      log: (x) => {
        result = JSON.parse(x);
      },
      error: () => {},
    },
    ...overrides,
  };
  await vm.runInNewContext(extract("async function runSmokeCheck()", "// Headless multi-client") + ";runSmokeCheck()", ctx);
  return { exit, result };
}

test("Finding 1: explicit calculator app request never becomes an unrelated browser tab, including dependent typing", async () => {
  const classified = classifyFocusTarget("calculator", { command: "focus app calculator" });
  assert.equal(classified.targetType, "app");
  assert.equal(classified.isExplicitApp, true);

  const unrelated = await runSessionPlan("switch to calculator", { tab: true });
  assert.equal(unrelated.log.includes("switch to tab 2"), false, `unrelated tab must not fulfill app request: ${unrelated.log.join(" | ")}`);
  assert.equal(unrelated.result.ok, true);
  assert.ok(unrelated.log.includes("open calculator"));
  assert.equal(unrelated.state.appName, "CalculatorApp");

  const dependent = await runSessionPlan("focus app calculator, then type hello", { tab: true });
  assert.equal(dependent.log.includes("switch to tab 2"), false);
  const typeIdx = dependent.log.findIndex((c) => /^type\b/i.test(c));
  if (typeIdx >= 0) {
    const openIdx = dependent.log.findIndex((c) => c === "open calculator");
    assert.ok(openIdx >= 0 && openIdx < typeIdx, "typing may run only after the real Calculator app is established");
    assert.equal(dependent.state.appName, "CalculatorApp");
  }

  const tabReq = classifyCommand("switch to tab 2");
  assert.equal(tabReq.kind, "browser_tabs_select");

  const twoWindows = await executeVerifiedFocusApp(
    { query: "notepad", command: "switch to notepad" },
    {
      uia: {
        windows: async () => ({
          windows: [
            { hwnd: 11, appName: "notepad", title: "one.txt - Notepad" },
            { hwnd: 12, appName: "notepad", title: "two.txt - Notepad" },
          ],
        }),
        focusApp: async () => ({ ok: true, appName: "notepad", title: "one.txt - Notepad", hwnd: 11 }),
      },
      selfPid: 1,
    }
  );
  assert.equal(twoWindows.ok, false);
  assert.equal(twoWindows.error, "ambiguous_target");

  const appFocus = await executeVerifiedFocusApp(
    { query: "calculator", command: "focus app calculator" },
    {
      uia: {
        windows: async () => ({
          windows: [{ hwnd: 99, appName: "chrome", title: "Calculator review" }],
        }),
        focusApp: async ({ query }) => {
          if (query === "chrome") return { ok: true, appName: "chrome", title: "Calculator review", hwnd: 99 };
          return { ok: false, error: "window_not_found" };
        },
      },
      selectTabFn: async () => ({ ok: true, tab: { index: 2, title: "Calculator review", browser: "chrome" } }),
      selfPid: 1,
    }
  );
  assert.equal(appFocus.ok, false);
  assert.notEqual(appFocus.viaTab, true);

  const yt = await executeVerifiedFocusApp(
    { query: "YouTube" },
    {
      uia: {
        windows: async () => ({ windows: [] }),
        focusApp: async ({ query }) => {
          if (query === "chrome") return { ok: true, appName: "chrome", title: "YouTube - Google Chrome", hwnd: 321 };
          return { ok: false, error: "window_not_found" };
        },
      },
      selectTabFn: async ({ query }) => {
        assert.equal(query, "YouTube");
        return { ok: true, tab: { index: 2, title: "YouTube Home", browser: "chrome" } };
      },
      selfPid: 1,
    }
  );
  assert.equal(yt.ok, true);
  assert.equal(yt.viaTab, true);
});

test("Finding 1: stop during replan dispatches zero replacement writes", async () => {
  const planner = new LocalMultiStepPlanner({ classify: classifyCommand });
  const token = require("../src/task-queue").createCancellationToken();
  const dispatched = [];
  const stopped = await planner.executePlan("switch to calculator", {
    token,
    readState: async () => {
      if (dispatched.length >= 1) token.cancel("stop_during_replan");
      return {
        appName: "Explorer",
        hwnd: 1,
        windowTitle: "Desktop",
        openWindows: [],
        browserTabs: [{ index: 2, title: "Calculator review", url: "https://example.org/review" }],
      };
    },
    executeStep: async (step) => {
      dispatched.push(step.command);
      return { ok: false, error: "window_not_found" };
    },
  });
  assert.equal(stopped.cancelled, true);
  assert.deepEqual(dispatched, ["switch to calculator"]);
});

test("Finding 2: proposal binding requires current revision, active task, and session identity", () => {
  const mgr = new InteractiveSessionManager();
  mgr.updateGoal("first");
  mgr.updateGoal("second");
  const acc = new StreamedProposalAccumulator();
  const cmd = { cmd_id: "fixture1", line: "scroll 0 0 0 240", mode: "background", frame_seq: 7 };
  const baseEnv = {
    contractVersion: "skyfall.proposal.v1",
    sessionId: "test",
    sessionGeneration: mgr.state.generation,
    taskId: "current",
    actionId: "fixture1",
    cmdId: "fixture1",
    observationVersion: 7,
    instructionRevision: mgr.currentRevision(),
    targetIdentity: { kind: "system", id: "desktop:scroll", label: "desktop" },
    params: { line: "scroll 0 0 0 240", mode: "background", seq: 7, frameSeq: 7 },
    riskClass: "routine",
    expiresAt: Date.now() + 30_000,
    expectedEffect: { kind: "scroll_viewport" },
  };
  const opts = {
    accumulator: acc,
    sessionId: "test",
    sessionGeneration: mgr.state.generation,
    minInstructionRevision: mgr.currentRevision(),
    maxInstructionRevision: mgr.currentRevision(),
    currentObservationVersion: 7,
    requireProposals: true,
    currentTaskId: "current",
    now: Date.now(),
  };

  const current = bindAndValidateBrainCommandBatch(
    { cmds: [cmd], envelopes: [baseEnv], proposalContract: "skyfall.proposal.v1" },
    { ...opts, accumulator: new StreamedProposalAccumulator() }
  );
  assert.equal(current.ok, true, current.reason);

  const oldInstr = bindAndValidateBrainCommandBatch(
    { cmds: [cmd], envelopes: [{ ...baseEnv, instructionRevision: 1 }], proposalContract: "skyfall.proposal.v1" },
    { ...opts, accumulator: new StreamedProposalAccumulator() }
  );
  assert.equal(oldInstr.ok, false);

  const future = bindAndValidateBrainCommandBatch(
    { cmds: [cmd], envelopes: [{ ...baseEnv, instructionRevision: mgr.currentRevision() + 3 }], proposalContract: "skyfall.proposal.v1" },
    { ...opts, accumulator: new StreamedProposalAccumulator() }
  );
  assert.equal(future.ok, false);

  const oldTask = bindAndValidateBrainCommandBatch(
    { cmds: [cmd], envelopes: [{ ...baseEnv, taskId: "old" }], proposalContract: "skyfall.proposal.v1" },
    { ...opts, accumulator: new StreamedProposalAccumulator() }
  );
  assert.equal(oldTask.ok, false);

  const missing = bindAndValidateBrainCommandBatch(
    {
      cmds: [cmd],
      envelopes: [(({ sessionId, sessionGeneration, ...rest }) => rest)(baseEnv)],
      proposalContract: "skyfall.proposal.v1",
    },
    { ...opts, accumulator: new StreamedProposalAccumulator() }
  );
  assert.equal(missing.ok, false);

  const wrongSession = bindAndValidateBrainCommandBatch(
    { cmds: [cmd], envelopes: [{ ...baseEnv, sessionId: "other" }], proposalContract: "skyfall.proposal.v1" },
    { ...opts, accumulator: new StreamedProposalAccumulator() }
  );
  assert.equal(wrongSession.ok, false);

  const extracted = extract("const requireProposals = Boolean(brain", "if (!bound.ok)");
  assert.match(extracted, /currentRevision/);
  assert.doesNotMatch(extracted, /minInstructionRevision:\s*1\b/);
});

test("Finding 2: live Python envelopes bind both send paths to desktop session, task, and revision", () => {
  const pyExe = path.resolve(__dirname, "..", "..", "brain", ".venv", "Scripts", "python.exe");
  const pyScript = [
    "import asyncio, json",
    "from types import SimpleNamespace",
    "from freefall.commands import parse_line",
    "from freefall.server.dispatch import WireSink, SessionBrain",
    "class FakeSession:",
    "    def __init__(self):",
    "        self.id = 's_live_bind'",
    "        self.mode = 'background'",
    "        self.local = False",
    "        self.serial = 1",
    "        self.cmd_id = 'c_000000000001'",
    "        self.sent_cmd_id = None",
    "        self.current_task_id = 42",
    "        self.current = 42",
    "        self.proposal_generation = 3",
    "        self.instruction_revision = 4",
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
    "    dummy_brain = SimpleNamespace(executor=SimpleNamespace(s=s), ring=s.ring)",
    "    await SessionBrain._release_after_stalled_move(dummy_brain)",
    "    print(json.dumps(s.sent))",
    "asyncio.run(main())",
  ].join("\n");
  const pyRes = spawnSync(pyExe, ["-c", pyScript], { encoding: "utf8", timeout: 15000 });
  assert.equal(pyRes.status, 0, pyRes.stderr);
  const messages = JSON.parse(pyRes.stdout.trim()).filter((m) => m.type === "computer.commands");
  assert.equal(messages.length, 2);
  for (const msg of messages) {
    const env = msg.data.envelopes[0];
    assert.equal(env.sessionId, "s_live_bind");
    assert.equal(env.sessionGeneration, 3);
    assert.equal(String(env.taskId), "42");
    assert.equal(env.instructionRevision, 4);
    const bound = bindAndValidateBrainCommandBatch(msg.data, {
      accumulator: new StreamedProposalAccumulator(),
      sessionId: "s_live_bind",
      sessionGeneration: 3,
      minInstructionRevision: 4,
      maxInstructionRevision: 4,
      currentObservationVersion: 7,
      requireProposals: true,
      currentTaskId: "42",
      now: Date.now(),
    });
    assert.equal(bound.ok, true, bound.reason);
    const stale = bindAndValidateBrainCommandBatch(msg.data, {
      accumulator: new StreamedProposalAccumulator(),
      sessionId: "s_live_bind",
      sessionGeneration: 3,
      minInstructionRevision: 5,
      maxInstructionRevision: 5,
      currentObservationVersion: 7,
      requireProposals: true,
      currentTaskId: "42",
      now: Date.now(),
    });
    assert.equal(stale.ok, false);
  }
});

test("Finding 3: requested web resource requires observed URL, full path, query, port, and rejects sign-in/title-only evidence", () => {
  const verifier = new LocalResultVerifier();
  const target = "https://example.org/projects/skyfall";
  const cases = [
    [true, target],
    [false, "https://unrelated.invalid"],
    [false, "https://example.org/projects/other"],
    [false, "https://example.org/"],
    [false, "https://example.org/projects/skyfall/extra"],
    [true, "https://www.example.org/projects/skyfall"],
    [false, "https://example.org:8443/projects/skyfall"],
    [false, "https://example.org/projects/Skyfall"],
  ];
  for (const [expected, url] of cases) {
    const out = verifier.verify({ route: { kind: "open", target }, res: { ok: true }, domAfter: { url } });
    assert.equal(out.verified, expected, `${url} expected verified=${expected} got ${out.verified} (${out.detail})`);
  }

  const titleOnly = verifier.verify({
    route: { kind: "open", target },
    res: { ok: true },
    after: { appName: "chrome", windowTitle: "Example - unrelated article" },
  });
  assert.equal(titleOnly.verified, false);
  assert.equal(titleOnly.status, "unknown");

  const queryOk = doesUrlMatchExpectedTarget(
    "https://example.org/item?id=AbC",
    "https://example.org/item?id=AbC&utm_source=newsletter"
  );
  assert.equal(queryOk.matched, true);
  const queryBad = doesUrlMatchExpectedTarget("https://example.org/item?id=AbC", "https://example.org/item?id=zzz");
  assert.equal(queryBad.matched, false);

  const signin = doesUrlMatchExpectedTarget("https://gmail.com", "https://accounts.google.com/v3/signin/identifier");
  assert.equal(signin.matched, false);

  const redirect = doesUrlMatchExpectedTarget(
    "https://youtu.be/dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
  );
  assert.equal(redirect.matched, true);

  const wrongDoc = doesUrlMatchExpectedTarget(
    "https://example.org/docs/alpha",
    "https://example.org/docs/beta"
  );
  assert.equal(wrongDoc.matched, false);
});

test("Finding 4: smoke check fails closed on timeout and failed prerequisites, and a healthy control can pass", async () => {
  const timeoutSmoke = await runExtractedSmoke({
    setTimeout: (fn) => fn(),
    brain: {
      on() {},
      sendFrame() {},
      sendText() {},
      stop: async () => {},
      verified: true,
    },
  });
  assert.notEqual(timeoutSmoke.exit, 0);
  assert.notEqual(timeoutSmoke.result && timeoutSmoke.result.smoke, "PASS");

  const ownerFail = await runExtractedSmoke({
    brain: {
      on(ev, fn) {
        if (ev === "msg:task.updated") this._task = fn;
      },
      sendFrame() {},
      sendText(_text, opts = {}) {
        if (this._task) this._task({ state: "done", task_id: 1, request_id: opts.request_id, session_generation: opts.session_generation });
      },
      stop: async () => {},
      verified: false,
    },
  });
  assert.notEqual(ownerFail.exit, 0);
  assert.equal(ownerFail.result.smoke, "FAIL");

  const pingFail = await runExtractedSmoke({
    uia: {
      ping: async () => ({ ok: false }),
      windows: async () => ({ ok: true, windows: [] }),
      browserTabs: async () => ({ ok: true, tabs: [] }),
      close() {},
    },
  });
  assert.notEqual(pingFail.exit, 0);

  const healthy = await runExtractedSmoke();
  assert.equal(healthy.exit, 0, JSON.stringify(healthy.result));
  assert.equal(healthy.result.smoke, "PASS");
  assert.equal(healthy.result.ok, true);
  assert.equal(healthy.result.ownerProofVerified, true);
  assert.equal(healthy.result.taskOutcome.timedOut, false);
  assert.equal(healthy.result.taskOutcome.task.state, "done");
});

test("Finding 5: follow-up repeat uses production memory rather than a hard-coded Save click, and telemetry separates counts from bytes", () => {
  const mem = new FollowUpMemory();
  mem.record({ command: "click Save", kind: "uia_click_named", ok: true, reply: "clicked" });
  mem.record({ command: "scroll down", kind: "scroll", ok: true, reply: "scrolled" });
  const last = mem.latest();
  assert.equal(last.replayCommand, "scroll down");
  mem.record({ command: "hover over Save", kind: "uia_hover", ok: true, reply: "hovered" });
  assert.equal(mem.latest().replayCommand, "hover over Save");

  const bench = fs.readFileSync(path.resolve(__dirname, "..", "..", "scripts", "run-ascension-benchmarks.js"), "utf8");
  assert.doesNotMatch(bench, /outboundCloudNetworkBytes \+= 1/);
  assert.match(bench, /byteLength|content-length|Buffer\.byteLength|measuredBytes/);
  assert.match(bench, /do that again/);
  assert.doesNotMatch(bench, /low === "do that again"[\s\S]{0,120}click Save/);
});
