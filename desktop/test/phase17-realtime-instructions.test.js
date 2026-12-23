"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const {
  HOST_INPUT_CAPABILITIES,
  normalizeInstructionEvent,
  analyzeInstructionBoundary,
  classifyCorrectionCommand,
  inspectClauseSafety,
  decomposeCompoundInstruction,
  isEarlyExecutableClause,
  InstructionStreamProcessor,
} = require("../src/instruction-stream");
const { classifyCommand } = require("../src/router");
const { splitCompoundCommand, runParallelBatch } = require("../src/parallel-runner");
const { PreInvokeCoordinator, selectPreInvokeCommand } = require("../src/preinvoke-fast");
const { FollowUpMemory } = require("../src/followup-memory");
const { AppTaskQueue } = require("../src/task-queue");
const { DesktopBridge } = require("../src/desktop-bridge");

function bridgeRequest(port, token, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : "";
    const headers = { Authorization: `Bearer ${token}` };
    if (body !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }
    const req = http.request({ host: "127.0.0.1", port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        })
      );
    });
    req.on("error", reject);
    if (body !== null) req.write(payload);
    req.end();
  });
}

test("Upgrade 06: normalizeInstructionEvent enforces unified event schema and honest Antigravity host partial-speech metadata", () => {
  // Antigravity PreInvocation hook: does not support mid-word partial transcripts unless trailing '-' clip marker is present
  const hookFinal = normalizeInstructionEvent({
    sessionId: "conv_123",
    requestId: "conv_123:1",
    revision: 1,
    status: "partial", // must downgrade to 'final' because antigravity_hook delivers turn payloads, not partial streams
    source: "antigravity_hook",
    text: "Open YouTube.",
  });
  assert.equal(hookFinal.hostSupportsPartialTranscripts, false);
  assert.equal(hookFinal.status, "final");
  assert.equal(hookFinal.clipped, false);

  // Clipped voice transcript line ending with '-' MUST be marked clipped + partial so it never executes prematurely
  const hookClipped = normalizeInstructionEvent({
    sessionId: "conv_123",
    requestId: "conv_123:2",
    source: "antigravity_hook",
    text: "Open Chrome and-",
  });
  assert.equal(hookClipped.clipped, true);
  assert.equal(hookClipped.status, "partial");
  assert.equal(hookClipped.text, "Open Chrome and");

  // Local streaming source supports genuine partial -> final revisions
  const localPartial = normalizeInstructionEvent({
    sessionId: "bar_1",
    requestId: "utt_42",
    revision: 3,
    status: "partial",
    source: "local_stream",
    text: "Open Chrome, then switch to",
  });
  assert.equal(localPartial.hostSupportsPartialTranscripts, true);
  assert.equal(localPartial.status, "partial");
  assert.equal(localPartial.revision, 3);
  assert.ok(Array.isArray(HOST_INPUT_CAPABILITIES.antigravity_hook.lifecycleEvents));
});

test("Upgrade 07: analyzeInstructionBoundary detects cutoffs, trailing connectors, unclosed quotes, hesitations, and never treats pauses as sensitive approval", () => {
  assert.equal(analyzeInstructionBoundary("Open Chrome and-").clipped, true);
  assert.equal(analyzeInstructionBoundary("Open Chrome and-").stable, false);

  assert.equal(analyzeInstructionBoundary("Open Chrome and then").trailingConnector, true);
  assert.equal(analyzeInstructionBoundary("Open Chrome and then").stable, false);

  assert.equal(analyzeInstructionBoundary('type "hello world').unclosedQuote, true);
  assert.equal(analyzeInstructionBoundary('type "hello world').stable, false);

  assert.equal(analyzeInstructionBoundary("Open Chrome, wait...").trailingHesitation, true);
  assert.equal(analyzeInstructionBoundary("Open Chrome, wait...").stable, false);

  const longPause = analyzeInstructionBoundary("Click Delete Account", { status: "final", pauseMs: 6000 });
  assert.equal(longPause.stable, true);
  assert.equal(longPause.pauseAuthorizedSensitive, false, "A pause must NEVER authorize a sensitive action");
});

test("Upgrade 08: quote-aware compound decomposition handles multi-clause commands, quoted arguments, atomic searches, and blocks negations/hypotheticals", () => {
  // 1) "Open Chrome, then switch to my coding workspace."
  const c1 = decomposeCompoundInstruction("Open Chrome, then switch to my coding workspace.", {
    classify: classifyCommand,
    status: "final",
  });
  assert.equal(c1.isCompound, true);
  assert.equal(c1.hasSequentialDependency, true);
  assert.deepEqual(
    c1.clauses.map((c) => c.text),
    ["Open Chrome", "switch to my coding workspace"]
  );
  assert.equal(c1.clauses[0].route.kind, "open");
  assert.equal(c1.clauses[1].route.kind, "workspace_apply");
  assert.equal(c1.clauses[1].route.name, "coding");

  // 2) "Open Notepad and type hello." + quoted text containing "and" and ";"
  const c2 = decomposeCompoundInstruction("Open Notepad and type hello.", {
    classify: classifyCommand,
    status: "final",
  });
  assert.equal(c2.isCompound, true);
  assert.equal(c2.hasSequentialDependency, true);
  assert.deepEqual(
    c2.clauses.map((c) => c.text),
    ["Open Notepad", "type hello"]
  );
  assert.equal(c2.clauses[1].route.kind, "type_text");
  assert.equal(c2.clauses[1].route.text, "hello");

  const cQuoted = splitCompoundCommand('Open Notepad and type "hello and welcome; friend"', {
    classify: classifyCommand,
  });
  assert.deepEqual(cQuoted, ["Open Notepad", 'type "hello and welcome; friend"']);

  // 3) Must NOT split atomic search intents or non-verb noun phrases containing "and"
  const atomicSearch = decomposeCompoundInstruction("Open YouTube and search for lofi hip hop", {
    classify: classifyCommand,
    status: "final",
  });
  assert.equal(atomicSearch.isCompound, false);
  assert.equal(atomicSearch.clauses.length, 1);
  assert.equal(atomicSearch.clauses[0].route.kind, "open");

  const nounAnd = decomposeCompoundInstruction("Click Bluetooth and devices", {
    classify: classifyCommand,
    status: "final",
  });
  assert.equal(nounAnd.isCompound, false);

  // 4) Negated, hypothetical, interrogative, and incomplete clauses are blocked
  assert.equal(inspectClauseSafety("Don't open Chrome", { classify: classifyCommand }).blockedReason, "negated");
  assert.equal(inspectClauseSafety("Please do not close VS Code", { classify: classifyCommand }).blockedReason, "negated");
  assert.equal(inspectClauseSafety("If I open Chrome", { classify: classifyCommand }).blockedReason, "hypothetical");
  assert.equal(inspectClauseSafety("What happens if I close Chrome?", { classify: classifyCommand }).blockedReason, "question_or_meta");
  assert.equal(inspectClauseSafety("Switch to", { classify: classifyCommand }).blockedReason, "incomplete");
});

test("Upgrade 09: streaming early execution runs closed low-risk prefix clauses once, blocks risky speculative clauses, and prevents Hook<->MCP duplicates", async () => {
  let modelRequests = 0;
  const executedLog = [];
  const proc = new InstructionStreamProcessor();

  const executeCommand = async (cmd) => {
    const r = classifyCommand(cmd);
    if (!r || r.lane === "L4") modelRequests++;
    executedLog.push(cmd);
    return { ok: true, lane: r ? r.lane : "L4", reply: `Executed ${cmd}` };
  };

  // Revision 1 (partial): "Open Chrome, then switch to my" -> "Open Chrome" boundary is closed & safe; trailing clause deferred
  const r1 = await proc.ingest(
    {
      sessionId: "s1",
      requestId: "req_1",
      revision: 1,
      status: "partial",
      source: "local_stream",
      text: "Open Chrome, then switch to my",
    },
    { classify: classifyCommand, executeCommand }
  );
  assert.equal(r1.executed.length, 1);
  assert.equal(r1.executed[0].command, "Open Chrome");
  assert.equal(r1.executed[0].early, true);
  assert.equal(r1.deferred.length, 1);

  // Out-of-order stale revision (revision 0) is rejected cleanly
  const rStale = await proc.ingest(
    {
      sessionId: "s1",
      requestId: "req_1",
      revision: 0,
      status: "partial",
      source: "local_stream",
      text: "Open",
    },
    { classify: classifyCommand, executeCommand }
  );
  assert.equal(rStale.staleRevision, true);

  // Revision 2 (final): "Open Chrome, then switch to my coding workspace." -> skips "Open Chrome", executes only suffix!
  const r2 = await proc.ingest(
    {
      sessionId: "s1",
      requestId: "req_1",
      revision: 2,
      status: "final",
      source: "local_stream",
      text: "Open Chrome, then switch to my coding workspace.",
    },
    { classify: classifyCommand, executeCommand }
  );
  assert.equal(r2.ok, true);
  assert.equal(r2.skippedAlreadyExecuted.length, 1);
  assert.equal(r2.skippedAlreadyExecuted[0].command, "Open Chrome");
  assert.equal(r2.executed.length, 1);
  assert.equal(r2.executed[0].command, "switch to my coding workspace");
  assert.deepEqual(executedLog, ["Open Chrome", "switch to my coding workspace"]);
  assert.equal(modelRequests, 0, "Deterministically resolvable instructions must make zero model requests");

  // Consequential / destructive prefix clauses (shell, risky buttons, window close, tab close) MUST NOT run early on partial
  for (const riskyPartial of [
    "! Get-Process; open Chrome",
    "Click Delete Account, then open Chrome",
    "Close Chrome, then open Edge",
    "Close all tabs except the first 2, then open GitHub",
  ]) {
    const dec = decomposeCompoundInstruction(riskyPartial, { classify: classifyCommand, status: "partial" });
    assert.equal(isEarlyExecutableClause(dec.clauses[0]), false, `Must not early-execute: ${riskyPartial}`);
  }

  // Cross-path deduplication: PreInvocation hook executes once -> immediate follow-up MCP lookup finds hook hit
  const coord = new PreInvokeCoordinator();
  let doRuns = 0;
  const hookOut = await coord.handle(
    {
      conversationId: "conv_dedup",
      invocationNum: 0,
      initialNumSteps: 2,
      hookEventName: "PreInvocation",
      lastUserInput: "<USER_REQUEST>Open Chrome, then switch to my coding workspace.</USER_REQUEST>",
    },
    {
      executeDo: async () => {
        doRuns++;
        return { ok: true, lane: "L0", reply: "Opened Chrome and applied coding workspace" };
      },
      streamProcessor: proc,
    }
  );
  assert.equal(doRuns, 1);
  assert.ok(hookOut.injectSteps);
  assert.ok(proc.findRecentHookDispatch("Open Chrome, then switch to my coding workspace."));
  assert.ok(proc.findRecentHookDispatch("Open Chrome"));
  assert.ok(proc.findRecentHookDispatch("switch to my coding workspace"));
});

test("Upgrade 10: live corrections handle replacements, alternate buttons, stop typing, repeat, and reversible vs. irreversible undo", async () => {
  // 1) Classification of all required live correction phrases
  assert.deepEqual(classifyCorrectionCommand("Actually, open Edge instead."), {
    lane: "L0",
    kind: "correction_replace",
    replacementCommand: "open Edge",
  });
  assert.deepEqual(classifyCorrectionCommand("No, open Edge instead"), {
    lane: "L0",
    kind: "correction_replace",
    replacementCommand: "open Edge",
  });
  assert.deepEqual(classifyCorrectionCommand("No, click the other button."), {
    lane: "L0",
    kind: "followup_other",
  });
  assert.deepEqual(classifyCorrectionCommand("Wait, stop typing."), {
    lane: "L0",
    kind: "correction_stop",
    scope: "typing",
  });
  assert.deepEqual(classifyCorrectionCommand("Undo that"), {
    lane: "L0",
    kind: "correction_undo",
  });
  assert.equal(classifyCommand("Go back").chord, "alt+left");
  assert.equal(classifyCommand("Do that again").kind, "followup_repeat");

  // PreInvoke allows safe instant corrections directly at turn 0
  assert.ok(selectPreInvokeCommand("Actually, open Edge instead."));
  assert.ok(selectPreInvokeCommand("No, click the other button."));
  assert.ok(selectPreInvokeCommand("Wait, stop typing."));

  // 2) Distinction between pending cancellable, completed reversible, and completed irreversible
  const queue = new AppTaskQueue();
  let holdRelease;
  const activeRun = queue.enqueue({
    lockKey: "foreground",
    command: "open Chrome",
    fn: () => new Promise((r) => (holdRelease = () => r({ ok: true }))),
  });
  const pendingTyped = queue.enqueue({
    lockKey: "foreground",
    command: 'type "long paragraph"',
    fn: async () => ({ ok: true }),
  });

  assert.equal(queue.status().queuedCount, 1);
  const cancelledCount = queue.cancelQueued();
  assert.equal(cancelledCount, 1);
  const pendingOutcome = await pendingTyped;
  assert.equal(pendingOutcome.cancelled, true);
  holdRelease();
  await activeRun;

  // FollowUpMemory reversibility tracking
  const mem = new FollowUpMemory({ maxEntries: 8 });
  const typedEntry = mem.record({
    command: 'type "hello"',
    lane: "L0",
    kind: "type_text",
    ok: true,
    hwnd: 404,
    appName: "notepad",
  });
  assert.equal(typedEntry.reversibility, "reversible");
  assert.equal(mem.latestActionable().id, typedEntry.id);
  mem.markUndone(typedEntry.id);
  assert.equal(mem.latestActionable(), null);

  const irrevEntry = mem.record({
    command: "shell Get-Date",
    lane: "L3",
    kind: "shell",
    ok: true,
  });
  assert.equal(irrevEntry.reversibility, "irreversible");
  assert.equal(mem.latestActionable().reversibility, "irreversible");

  // 3) Sequential batch aborts dependent typing when prerequisite app open fails
  const seqSteps = [];
  const seqBatch = await runParallelBatch(["Open MissingApp999", "type hello"], {
    classify: classifyCommand,
    forceSequential: true,
    executeOne: async (cmd) => {
      seqSteps.push(cmd);
      if (cmd.startsWith("Open")) return { ok: false, error: "target_not_found" };
      return { ok: true };
    },
  });
  assert.deepEqual(seqSteps, ["Open MissingApp999"], "Must NOT type into wrong window when prerequisite open fails");
  assert.equal(seqBatch.results[1].skipped, true);
  assert.equal(seqBatch.results[1].error, "prerequisite_failed");
});

test("DesktopBridge /v1/ingest exposes capabilities and enforces Read-Only Scope on mutating streams", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p17-bridge-"));
  const bridgeFile = path.join(tmpDir, "bridge.json");
  let readOnly = false;
  const proc = new InstructionStreamProcessor();
  const ran = [];

  const bridge = new DesktopBridge({
    bridgeFile,
    onGetScope: async () => ({ ok: true, readOnly }),
    onIngest: async (body) => {
      if (body.method === "GET") {
        return { ok: true, capabilities: HOST_INPUT_CAPABILITIES };
      }
      if (readOnly) {
        return { ok: false, error: "read_only_scope", readOnly: true };
      }
      return proc.ingest(body, {
        classify: classifyCommand,
        executeCommand: async (cmd) => {
          ran.push(cmd);
          return { ok: true, lane: "L0", reply: `Ran ${cmd}` };
        },
      });
    },
  });

  await bridge.start();
  try {
    const capRes = await bridgeRequest(bridge.port, bridge.token, "GET", "/v1/ingest");
    assert.equal(capRes.status, 200);
    assert.equal(capRes.body.capabilities.antigravity_hook.supportsPartialTranscripts, false);

    const okStream = await bridgeRequest(bridge.port, bridge.token, "POST", "/v1/ingest", {
      sessionId: "b1",
      requestId: "r1",
      revision: 1,
      status: "final",
      source: "local_stream",
      text: "Open Chrome, then switch to my coding workspace.",
    });
    assert.equal(okStream.status, 200);
    assert.equal(okStream.body.ok, true);
    assert.deepEqual(ran, ["Open Chrome", "switch to my coding workspace"]);

    readOnly = true;
    const blockedRes = await bridgeRequest(bridge.port, bridge.token, "POST", "/v1/ingest", {
      sessionId: "b1",
      requestId: "r2",
      revision: 1,
      status: "final",
      source: "local_stream",
      text: "Open Chrome",
    });
    assert.equal(blockedRes.status, 403);
    assert.equal(blockedRes.body.error, "read_only_scope");
  } finally {
    await bridge.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
