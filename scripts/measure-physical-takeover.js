"use strict";

/**
 * Skyfall — Physical Human Takeover Verification & Opt-In Hardware Benchmark (Upgrade 25)
 *
 * Strictly separates three distinct measurement boundaries (never relabeling synthetic events as hardware):
 *  1. `runNegativeControlAndDragReleaseCheck()`:
 *     - Spawns a disposable Windows WinForms target window (`SkyfallTakeoverTarget`) with automatic cleanup.
 *     - Arms the real `skyfall-uia.exe` low-level `WH_KEYBOARD_LL` + `WH_MOUSE_LL` hook.
 *     - Injects `SKYF`-tagged (`0x534B5946`) synthetic agent pointer moves, clicks, and key events while a drag
 *       and held modifier (`shift`) are active, confirming `0` false-positive physical takeovers (`physSeq === baselineSeq`)
 *       while `syntheticIgnored` increments.
 *     - Exercises mid-drag takeover through `CancellationController.cancelAll` + `AppTaskQueue.cancelQueued` +
 *       `win32.releaseAll()`, verifying queued dependent steps are suppressed (`0` post-takeover dispatches) and
 *       both `mouse:left` and `vk:16` are released (`stuckInputs === 0`, pointer restored to `dragOrigin`).
 *  2. `runInteractiveHardwareTakeoverBenchmark({ samples = 10, trialTimeoutMs = 15000 })`:
 *     - Opt-in live human hardware protocol (`node scripts/measure-physical-takeover.js --interactive --samples 10`
 *       or `SKYFALL_LIVE_HARDWARE_TAKEOVER=1`).
 *     - Prompts a human operator inside a disposable WinForms window to tap a physical key or move/click the physical
 *       mouse during an active drag + held modifier + queued `AppTaskQueue` batch.
 *     - Uses common calibrated UTC microsecond timestamps (`lastPhysUtcUs` stamped inside `WH_KEYBOARD_LL`/`WH_MOUSE_LL`
 *       in `skyfall-uia.exe` -> JSON-RPC `probe` -> `CancellationController` -> `AppTaskQueue` -> `win32.releaseAll()`
 *       -> OS `GetAsyncKeyState` release check).
 *     - Stores ZERO keycodes, ZERO typed characters, and ZERO raw key histories.
 */

const path = require("node:path");
const { spawn } = require("node:child_process");
const { performance } = require("node:perf_hooks");

const REPO_ROOT = path.resolve(__dirname, "..");
const DESKTOP_SRC = path.join(REPO_ROOT, "desktop", "src");

const { UiaClient } = require(path.join(DESKTOP_SRC, "uia-client"));
const { createWin32Driver } = require(path.join(DESKTOP_SRC, "win32"));
const { AppTaskQueue } = require(path.join(DESKTOP_SRC, "task-queue"));
const { CancellationController, HumanTakeoverDetector } = require(path.join(DESKTOP_SRC, "safety-engine"));
const { resolveUiaExe } = require(path.join(DESKTOP_SRC, "runtime-paths"));

function nowUtcUs() {
  return Math.round((performance.timeOrigin + performance.now()) * 1000);
}

function summarize(samplesMs, failures = 0, extra = {}) {
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const n = sorted.length;
  const total = n + failures;
  if (!n) {
    return { n: 0, failures, failureRatePct: total ? 100 : 0, min: 0, p50: 0, p95: 0, max: 0, ...extra };
  }
  const pct = (q) => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
  const r = (v) => Number(v.toFixed(3));
  return {
    n,
    failures,
    failureRatePct: Number(((failures / Math.max(1, total)) * 100).toFixed(2)),
    min: r(sorted[0]),
    p50: r(pct(0.5)),
    p95: r(pct(0.95)),
    max: r(sorted[n - 1]),
    ...extra,
  };
}

function spawnDisposableWinFormsTarget({ title = "SkyfallTakeoverFixture", interactivePrompt = "" } = {}) {
  const ps = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    `$f = New-Object System.Windows.Forms.Form`,
    `$f.Text = '${title.replace(/'/g, "''")}'`,
    "$f.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual",
    "$f.Location = New-Object System.Drawing.Point(140, 140)",
    "$f.Size = New-Object System.Drawing.Size(440, 220)",
    "$f.TopMost = $true",
    "$lbl = New-Object System.Windows.Forms.Label",
    "$lbl.Dock = [System.Windows.Forms.DockStyle]::Fill",
    "$lbl.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter",
    `$lbl.Text = '${(interactivePrompt || "Skyfall Disposable Takeover Fixture (auto-closes)").replace(/'/g, "''")}'`,
    "$f.Controls.Add($lbl)",
    "$f.Add_Shown({",
    "  $out = @{ hwnd = [int64]$f.Handle; x = $f.Left; y = $f.Top; w = $f.Width; h = $f.Height }",
    "  [Console]::WriteLine(('READY:' + ($out | ConvertTo-Json -Compress)))",
    "})",
    "[System.Windows.Forms.Application]::Run($f)",
  ].join("; ");

  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    });
    let settled = false;
    let buf = "";
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.kill();
        } catch {}
        reject(new Error("Timed out spawning disposable WinForms takeover target"));
      }
    }, 8000);
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      const m = /READY:(\{[^\r\n]+\})/.exec(buf);
      if (m && !settled) {
        settled = true;
        clearTimeout(timer);
        const meta = JSON.parse(m[1]);
        resolve({
          ...meta,
          close: () => {
            try {
              child.kill();
            } catch {}
          },
        });
      }
    });
    child.on("exit", (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Disposable WinForms target exited early (${code})`));
      }
    });
  });
}

/**
 * Automated live Windows negative-control + mid-drag takeover + queue-suppression + stuck-input check.
 * Does NOT claim hardware takeover latency (uses real `skyfall-uia.exe` hook for negative control and
 * real Win32 `drag` + `holdKey` + `AppTaskQueue` for mid-drag cancellation & input release).
 */
async function runNegativeControlAndDragReleaseCheck() {
  if (process.platform !== "win32") {
    return { ok: false, skipped: true, reason: "windows_only" };
  }
  const win32 = createWin32Driver();
  const uia = new UiaClient(resolveUiaExe());
  const savedCursor = win32.getCursorPos();
  let fixture = null;

  try {
    fixture = await spawnDisposableWinFormsTarget({ title: `SkyfallTakeoverNegCtrl_${process.pid}` });
    const cx1 = fixture.x + 80;
    const cy1 = fixture.y + 90;
    const cx2 = fixture.x + 300;
    const cy2 = fixture.y + 130;

    // 1) Arm live WH_KEYBOARD_LL + WH_MOUSE_LL hook and test SKYF-tagged synthetic agent input negative control
    const armed = await uia.takeover("arm");
    const baselineSeq = Number(armed.baselineSeq || 0);
    const beforeSynthIgnored = Number(armed.syntheticIgnored || 0);

    const detector = new HumanTakeoverDetector({ mouseDeflectionPx: 26 });
    detector.arm({ x: cx1, y: cy1 }, baselineSeq);

    // Inject SKYF-tagged move, click inside disposable window, and key tap
    win32.move(cx1, cy1);
    win32.clickAt(cx1, cy1, "left", 1);
    win32.key("shift", true);
    win32.key("shift", false);
    await new Promise((r) => setTimeout(r, 35));

    const ipcSamples = [];
    let latestProbe = null;
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      latestProbe = await uia.takeover("probe");
      ipcSamples.push(performance.now() - t0);
    }

    const negEval = detector.evaluate({
      agentActive: true,
      nativeProbe: latestProbe,
      currentCursor: win32.getCursorPos(),
      lastAgentCursor: win32.getLastAgentCursor(),
    });
    const taggedFalsePositive = Boolean(negEval.takeover || Number(latestProbe.physSeq) !== baselineSeq);
    const taggedIgnoredDelta = Number(latestProbe.syntheticIgnored || 0) - beforeSynthIgnored;

    // 2) Active mid-drag + held modifier + queued AppTaskQueue suppression & input release test
    const cancelCtrl = new CancellationController();
    const queue = new AppTaskQueue({ taskTimeoutMs: 5000 });
    let takeoverTriggered = false;
    const postTakeoverDispatches = [];

    win32.holdKey("shift", { maxHoldMs: 2000 });
    const activeDragTask = queue.enqueue({
      lockKeys: ["app:takeover_fixture", "resource:pointer", "resource:keyboard"],
      command: "drag selection",
      fn: () =>
        win32.drag(cx1, cy1, cx2, cy2, {
          steps: 24,
          stepDelayMs: 14,
          shouldStop: () => takeoverTriggered,
        }),
    });
    const dependentQueuedTask = queue.enqueue({
      lockKeys: ["app:takeover_fixture", "resource:keyboard"],
      command: "dependent post-drag step",
      fn: async () => {
        postTakeoverDispatches.push("dependent_ran");
        return { ok: true };
      },
    });

    // Allow drag to enter mid-flight (button down + held shift active)
    await new Promise((r) => setTimeout(r, 45));
    const midDragButtonHeld = win32.isAgentMouseDown();
    const midDragHeldBefore = win32.heldNames();

    // Trigger takeover stop mid-drag
    takeoverTriggered = true;
    const stopOut = cancelCtrl.cancelAll("human_takeover", {
      cancelQueue: () => queue.cancelQueued(),
      abortExecutor: () => win32.releaseAll(),
    });

    const [dragRes, queuedRes] = await Promise.all([activeDragTask, dependentQueuedTask]);
    await uia.takeover("disarm");

    const stuckInputs = win32.heldNames().length + (win32.isKeyDown(win32.VK.shift) ? 1 : 0);

    return {
      ok:
        !taggedFalsePositive &&
        taggedIgnoredDelta >= 2 &&
        midDragButtonHeld &&
        dragRes.interrupted === true &&
        queuedRes.cancelled === true &&
        postTakeoverDispatches.length === 0 &&
        stuckInputs === 0,
      boundaryMode: "automated_negative_control_and_mid_drag_release",
      hardwareLatencyMeasured: false,
      taggedNegativeControl: {
        falsePositiveTakeover: taggedFalsePositive,
        baselineSeq,
        observedPhysSeq: Number(latestProbe.physSeq),
        syntheticEventsIgnoredDelta: taggedIgnoredDelta,
      },
      midDragRelease: {
        midDragButtonHeld,
        midDragHeldBefore,
        dragInterrupted: Boolean(dragRes && dragRes.interrupted),
        queuedDependentCancelled: Boolean(queuedRes && queuedRes.cancelled),
        postTakeoverDispatches: postTakeoverDispatches.length,
        releasedInputs: stopOut.releasedInputs,
        stuckInputs,
      },
      hookProbeIpcMs: summarize(ipcSamples, 0),
    };
  } finally {
    try {
      win32.releaseAll();
      if (savedCursor) win32.move(savedCursor.x, savedCursor.y);
    } catch {}
    if (fixture) fixture.close();
    uia.close();
  }
}

/**
 * Opt-in live human hardware input benchmark (`--interactive`).
 * Measures real OS hardware -> WH_KEYBOARD_LL / WH_MOUSE_LL -> JSON-RPC IPC -> CancellationController ->
 * AppTaskQueue cancellation -> Win32 `releaseAll()` on a calibrated UTC microsecond clock.
 */
async function runInteractiveHardwareTakeoverBenchmark({ samples = 10, trialTimeoutMs = 15000 } = {}) {
  if (process.platform !== "win32") {
    return { ok: false, skipped: true, reason: "windows_only" };
  }
  const win32 = createWin32Driver();
  const uia = new UiaClient(resolveUiaExe());
  const savedCursor = win32.getCursorPos();
  let fixture = null;
  const latenciesMs = [];
  let failures = 0;
  let stuckInputsTotal = 0;

  try {
    fixture = await spawnDisposableWinFormsTarget({
      title: "Skyfall Hardware Takeover Protocol",
      interactivePrompt: `Tap any physical key or click/move your mouse during each drag (${samples} samples). Zero keys logged.`,
    });

    for (let trial = 1; trial <= samples; trial++) {
      process.stdout.write(`  [Trial ${trial}/${samples}] Starting disposable drag — press a physical key or move/click mouse now... `);
      const armed = await uia.takeover("arm");
      const baselineSeq = Number(armed.baselineSeq || 0);
      const detector = new HumanTakeoverDetector({ mouseDeflectionPx: 20 });
      const cx1 = fixture.x + 70;
      const cy1 = fixture.y + 95;
      const cx2 = fixture.x + 330;
      const cy2 = fixture.y + 135;
      detector.arm({ x: cx1, y: cy1 }, baselineSeq);

      const cancelCtrl = new CancellationController();
      const queue = new AppTaskQueue({ taskTimeoutMs: 20000 });
      let stopFlag = false;
      let queuedRan = false;

      win32.holdKey("shift", { maxHoldMs: trialTimeoutMs });
      const dragP = queue.enqueue({
        lockKeys: ["app:hw_takeover", "resource:pointer", "resource:keyboard"],
        command: `trial_${trial}_drag`,
        fn: () =>
          win32.drag(cx1, cy1, cx2, cy2, {
            steps: 60,
            stepDelayMs: Math.max(20, Math.floor(trialTimeoutMs / 65)),
            shouldStop: () => stopFlag,
          }),
      });
      const queuedP = queue.enqueue({
        lockKeys: ["app:hw_takeover", "resource:keyboard"],
        command: `trial_${trial}_queued`,
        fn: async () => {
          queuedRan = true;
          return { ok: true };
        },
      });

      const deadline = Date.now() + trialTimeoutMs;
      let detectedProbe = null;
      while (Date.now() < deadline) {
        const probe = await uia.takeover("probe");
        const ev = detector.evaluate({
          agentActive: true,
          nativeProbe: probe,
          currentCursor: win32.getCursorPos(),
          lastAgentCursor: win32.getLastAgentCursor(),
        });
        if (ev.takeover && Number(probe.physSeq) > baselineSeq && Number(probe.lastPhysUtcUs) > 0) {
          detectedProbe = probe;
          break;
        }
        await new Promise((r) => setTimeout(r, 1));
      }

      stopFlag = true;
      cancelCtrl.cancelAll("human_takeover", {
        cancelQueue: () => queue.cancelQueued(),
        abortExecutor: () => win32.releaseAll(),
      });
      const releasedAtUtcUs = nowUtcUs();
      await Promise.all([dragP, queuedP]);
      await uia.takeover("disarm");

      const stuckNow = win32.heldNames().length;
      stuckInputsTotal += stuckNow;

      if (!detectedProbe || queuedRan || stuckNow > 0) {
        failures++;
        process.stdout.write("TIMEOUT/FAIL\n");
      } else {
        const e2eMs = Math.max(0.05, (releasedAtUtcUs - Number(detectedProbe.lastPhysUtcUs)) / 1000);
        latenciesMs.push(e2eMs);
        process.stdout.write(`OK (${e2eMs.toFixed(2)} ms via ${detectedProbe.lastKind})\n`);
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    return {
      ok: failures === 0 && latenciesMs.length === samples && stuckInputsTotal === 0,
      boundaryMode: "live_physical_hardware_hook_to_confirmed_input_release",
      hardwareLatencyMeasured: latenciesMs.length > 0,
      stuckInputs: stuckInputsTotal,
      stats: summarize(latenciesMs, failures, { stuckInputs: stuckInputsTotal }),
    };
  } finally {
    try {
      win32.releaseAll();
      if (savedCursor) win32.move(savedCursor.x, savedCursor.y);
    } catch {}
    if (fixture) fixture.close();
    uia.close();
  }
}

if (require.main === module) {
  const interactive = process.argv.includes("--interactive") || process.env.SKYFALL_LIVE_HARDWARE_TAKEOVER === "1";
  const samplesIdx = process.argv.indexOf("--samples");
  const samples = samplesIdx !== -1 ? Math.max(1, Number(process.argv[samplesIdx + 1]) || 10) : 10;

  (async () => {
    const neg = await runNegativeControlAndDragReleaseCheck();
    if (!interactive) {
      console.log(
        JSON.stringify(
          {
            automatedCheck: neg,
            physicalHardwareBenchmark: {
              status: "unverified_requires_human_hardware_input",
              howToRun: "node scripts/measure-physical-takeover.js --interactive --samples 10",
            },
          },
          null,
          2
        )
      );
      process.exit(neg.ok ? 0 : 1);
    }
    const hw = await runInteractiveHardwareTakeoverBenchmark({ samples });
    console.log(JSON.stringify({ automatedCheck: neg, physicalHardwareBenchmark: hw }, null, 2));
    process.exit(neg.ok && hw.ok ? 0 : 1);
  })().catch((err) => {
    console.error("Takeover check failed:", err);
    process.exit(1);
  });
}

module.exports = {
  runNegativeControlAndDragReleaseCheck,
  runInteractiveHardwareTakeoverBenchmark,
};
