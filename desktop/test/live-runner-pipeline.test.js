"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const SCRIPTS_DIR = path.resolve(__dirname, "../scripts");
const RUNNER_PS1 = path.join(SCRIPTS_DIR, "live-target-binding-test.ps1");
const EVALUATOR_PS1 = path.join(SCRIPTS_DIR, "evaluate-live-target-binding.ps1");

function findPwsh() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps", "pwsh.exe"),
    "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
    "pwsh",
    "powershell.exe",
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      const r = spawnSync(bin, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], {
        encoding: "utf8",
        timeout: 8000,
      });
      if (r.status === 0) return bin;
    } catch {}
  }
  throw new Error("No PowerShell binary found for runner tests");
}

const PWSH = findPwsh();

function makeTempDir(t, prefix = "skyfall-runner-pipe-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Issue 5: Cancellation evaluator rejects unrelated errors and requires correlated cancellation outcome", (t) => {
  const dir = makeTempDir(t, "skyfall-eval-cancel-");
  const script = `
    $ErrorActionPreference = 'Stop'
    . '${EVALUATOR_PS1.replace(/'/g, "''")}'
    function New-CancelPhase {
      return [ordered]@{
        id = 'cancel_long_typing'
        startMs = 1000
        endMs = 2000
        operationId = 'op-cancel-1'
        expectedWorkerPid = 5000
        expectedHwndA = 111
        expectedHwndB = 222
        fixtureA = [ordered]@{ exists = $true; hwnd = 111; pid = 5000; isForeground = $true; controlExists = $true; editableFocused = $true }
        fixtureB = [ordered]@{ exists = $true; hwnd = 222; pid = 5000; isForeground = $false; controlExists = $true; editableFocused = $false }
        pointer = [ordered]@{ hwnd = 111; rootHwnd = 111; x = 140; y = 140 }
        before = [ordered]@{ textA = 'hello'; textB = ''; clicksA = 2; clicksB = 0; scrollY_A = 120; scrollY_B = 0; heldCount = 0; heldInput = [ordered]@{ ok = $true; available = $true; heldCount = 0; heldInputs = @(); cleanupOk = $true; unresolvedCount = 0; observedAtMs = 1000; source = 'win32' } }
        after = [ordered]@{ textA = '01234567890123'; textB = ''; clicksA = 2; clicksB = 0; scrollY_A = 120; scrollY_B = 0; heldCount = 0; heldInput = [ordered]@{ ok = $true; available = $true; heldCount = 0; heldInputs = @(); cleanupOk = $true; unresolvedCount = 0; observedAtMs = 2000; source = 'win32' } }
        eventsA = @([ordered]@{ tsMs = 1200; text = 'TEXT value=01234567890123' })
        eventsB = @()
        payload = ('0123456789' * 8)
        preStopTextA = '0123456789'
        afterObserveTsMs = 2000
        afterObservationId = 'after-cancel-1'
        postCancelObserveTsMs = 2120
        settledObservation = [ordered]@{
          observedAtMs = 2120
          requestId = 'settle-cancel-1'
          textA = '01234567890123'
          textB = ''
          clicksA = 2
          clicksB = 0
          scrollY_A = 120
          scrollY_B = 0
          eventsCollected = $true
        }
        postCancelTextA = '01234567890123'
        postCancelEventsA = @()
        postCancelEventsB = @()
        stopResponse = [ordered]@{ ok = $true; operationId = 'op-cancel-1'; requestedOperationId = 'op-cancel-1'; requestedOperationAffected = $true; affectedOperationIds = @('op-cancel-1'); cancelEpoch = 7 }
        response = [ordered]@{ ok = $false; cancelled = $true; error = 'cancelled'; operationId = 'op-cancel-1'; cancelEpoch = 7; targetedWindow = $null }
      }
    }

    $valid = Evaluate-Phase (New-CancelPhase)
    $unrelated = New-CancelPhase; $unrelated.response = [ordered]@{ ok = $false; error = 'unrelated' }
    $resUnrelated = Evaluate-Phase $unrelated

    $netErr = New-CancelPhase; $netErr.response = [ordered]@{ ok = $false; error = 'network_failure' }
    $resNet = Evaluate-Phase $netErr

    $destErr = New-CancelPhase; $destErr.response = [ordered]@{ ok = $false; error = 'destination_window_mismatch' }
    $resDest = Evaluate-Phase $destErr

    $opMismatch = New-CancelPhase; $opMismatch.response = [ordered]@{ ok = $false; cancelled = $true; error = 'cancelled'; operationId = 'op-other'; cancelEpoch = 7 }
    $resOpMismatch = Evaluate-Phase $opMismatch

    $epochMismatch = New-CancelPhase; $epochMismatch.response = [ordered]@{ ok = $false; cancelled = $true; error = 'cancelled'; operationId = 'op-cancel-1'; cancelEpoch = 99 }
    $resEpochMismatch = Evaluate-Phase $epochMismatch

    [ordered]@{
      valid = $valid
      unrelated = $resUnrelated
      net = $resNet
      dest = $resDest
      opMismatch = $resOpMismatch
      epochMismatch = $resEpochMismatch
    } | ConvertTo-Json -Depth 6
  `;
  const raw = execFileSync(PWSH, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], {
    cwd: dir,
    encoding: "utf8",
    timeout: 20000,
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.valid.verdict, "PASS", `Expected valid cancellation PASS, got ${JSON.stringify(parsed.valid)}`);
  assert.equal(parsed.unrelated.verdict, "FAIL", "Unrelated error 'unrelated' must FAIL cancellation evaluation");
  assert.equal(parsed.net.verdict, "FAIL", "Network error must FAIL cancellation evaluation");
  assert.equal(parsed.dest.verdict, "FAIL", "Destination mismatch error must FAIL cancellation evaluation");
  assert.equal(parsed.opMismatch.verdict, "FAIL", "Mismatched operationId must FAIL cancellation evaluation");
  assert.equal(parsed.epochMismatch.verdict, "FAIL", "Mismatched cancelEpoch must FAIL cancellation evaluation");
});

test("Blocker 1: Production live-target-binding runner pipeline integration test (-IntegrationTest)", (t) => {
  const dir = makeTempDir(t, "skyfall-runner-int-");
  const outPath = path.join(dir, "integration-report.json");
  const proc = spawnSync(
    PWSH,
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      RUNNER_PS1,
      "-IntegrationTest",
      "-LogDir",
      dir,
      "-IntegrationReportPath",
      outPath,
    ],
    { encoding: "utf8", timeout: 30000 }
  );
  assert.equal(
    proc.status,
    0,
    `Expected -IntegrationTest exit 0, got ${proc.status}\nSTDOUT:\n${proc.stdout}\nSTDERR:\n${proc.stderr}`
  );
  assert.ok(fs.existsSync(outPath), "Expected integration report JSON to be written");
  const report = JSON.parse(fs.readFileSync(outPath, "utf8"));

  // 1) Valid 6-phase simulated run through real Invoke-TargetBindingRunnerPipeline
  assert.equal(report.validRun.report.overall, "PASS");
  assert.equal(report.validRun.evidence.phases.length, 6);
  const expectedIds = [
    "type_hello",
    "click_button",
    "scroll_panel",
    "named_activation",
    "changed_window_rejection",
    "cancel_long_typing",
  ];
  assert.deepEqual(
    report.validRun.evidence.phases.map((p) => p.id),
    expectedIds
  );
  for (const phase of report.validRun.evidence.phases) {
    assert.equal(typeof phase.startMs, "number");
    assert.equal(typeof phase.endMs, "number");
    assert.ok(phase.endMs >= phase.startMs);
    assert.equal(phase.expectedWorkerPid, 5150);
    assert.equal(phase.expectedHwndA, 10101);
    assert.equal(phase.expectedHwndB, 20202);
    assert.ok(phase.fixtureA && phase.fixtureA.exists === true);
    assert.ok(phase.fixtureB && phase.fixtureB.exists === true);
    assert.ok(phase.before && typeof phase.before === "object");
    assert.ok(phase.after && typeof phase.after === "object");
    assert.ok(phase.response && typeof phase.response === "object", `Phase ${phase.id} missing response`);
  }

  // 2) Simulated fault runs through the same runner pipeline must fail / report inconclusive accurately
  assert.equal(report.faultRuns.missingResponse.overall, "FAIL");
  assert.equal(report.faultRuns.unrelatedCancelError.overall, "FAIL");
  assert.equal(report.faultRuns.completedBeforeCancel.overall, "INCONCLUSIVE");
  assert.equal(report.faultRuns.continuedAfterCancel.overall, "FAIL");
  assert.equal(report.faultRuns.heldInputRemaining.overall, "FAIL");
  assert.equal(report.faultRuns.wrongForegroundForRejection.overall, "FAIL");
  assert.equal(report.faultRuns.staleSnapshotRejected.aborted, true);
  assert.equal(report.faultRuns.statusUnavailable.overall, "FAIL");
  assert.equal(report.faultRuns.driverUnavailable.overall, "FAIL");
  assert.equal(report.faultRuns.unresolvedRelease.overall, "FAIL");
  assert.equal(report.faultRuns.missingCorrelationIds.overall, "FAIL");
  assert.equal(report.faultRuns.stopDidNotAffect.overall, "FAIL");
  assert.equal(report.faultRuns.legacyEmptyEvidence.overall, "FAIL");
});

test("Blocker 1 & Issue 5: PowerShell -SelfTest passes all positive and negative controls", (t) => {
  const dir = makeTempDir(t, "skyfall-runner-self-");
  const proc = spawnSync(
    PWSH,
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", RUNNER_PS1, "-SelfTest", "-LogDir", dir],
    { encoding: "utf8", timeout: 30000 }
  );
  assert.equal(
    proc.status,
    0,
    `Expected -SelfTest exit 0, got ${proc.status}\nSTDOUT:\n${proc.stdout}\nSTDERR:\n${proc.stderr}`
  );
  assert.match(proc.stdout, /SELFTEST OK/);
});
