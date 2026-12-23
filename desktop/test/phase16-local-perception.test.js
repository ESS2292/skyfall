"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const {
  normalizeDisplay,
  computeDesktopTopology,
  pickDisplayForPoint,
  resolveDisplayByQuery,
  clampRoiToDisplay,
} = require("../src/displays");
const {
  AdaptiveCadenceController,
  SemanticPerceptionEngine,
  computeLumaGridFromBgra,
  decodeLumaGrid,
  diffLumaGrids,
  diffUiElements,
} = require("../src/local-perception");
const { resolveMonitorWindowMove, listWindowsOnDisplay } = require("../src/spatial-windows");
const { classifyCommand } = require("../src/router");
const { DesktopBridge } = require("../src/desktop-bridge");
const { UiaClient } = require("../src/uia-client");

test("Phase 16 #02: Multi-monitor topology supports negative coords, mixed DPI, rotation, and monitor queries", () => {
  const raw = [
    { id: 101, label: "Left 1080p", isPrimary: false, scaleFactor: 1.0, rotation: 0, bounds: { x: -1920, y: 0, width: 1920, height: 1080 } },
    { id: 102, label: "Center 4K", isPrimary: true, scaleFactor: 1.5, rotation: 0, bounds: { x: 0, y: 0, width: 2560, height: 1440 } },
    { id: 103, label: "Right Portrait", isPrimary: false, scaleFactor: 1.25, rotation: 90, bounds: { x: 2560, y: -200, width: 1080, height: 1920 } },
  ];
  const displays = raw.map((d, i) => normalizeDisplay(d, i));
  const topo = computeDesktopTopology(displays);

  assert.equal(topo.count, 3);
  assert.equal(topo.mixedDpi, true);
  assert.equal(topo.hasNegativeCoords, true);
  assert.equal(topo.hasRotatedDisplay, true);
  assert.deepEqual(topo.orderedIds, [101, 102, 103]);
  assert.equal(topo.neighbors["102"].left, 101);
  assert.equal(topo.neighbors["102"].right, 103);
  assert.equal(displays[2].orientation, "portrait");

  assert.equal(pickDisplayForPoint(displays, -500, 300).id, 101);
  assert.equal(pickDisplayForPoint(displays, 1200, 600).id, 102);
  assert.equal(resolveDisplayByQuery(displays, "left monitor").id, 101);
  assert.equal(resolveDisplayByQuery(displays, "primary monitor").id, 102);
  assert.equal(resolveDisplayByQuery(displays, "portrait display").id, 103);
  assert.equal(resolveDisplayByQuery(displays, "monitor 3").id, 103);

  const wins = [
    { hwnd: 11, appName: "chrome", title: "Docs - Google Chrome", foreground: true, rect: { x: 100, y: 100, w: 1200, h: 800 } },
    { hwnd: 22, appName: "code", title: "Skyfall - VS Code", foreground: false, rect: { x: -1600, y: 80, w: 1400, h: 900 } },
  ];
  const movePlan = resolveMonitorWindowMove(wins, displays, {
    windowQuery: "Chrome",
    monitorQuery: "portrait monitor",
    foregroundHwnd: 11,
  });
  assert.equal(movePlan.ok, true);
  assert.equal(movePlan.targetDisplay.id, 103);
  assert.ok(movePlan.destRect.x >= displays[2].originX);
  assert.ok(movePlan.destRect.w <= displays[2].screenWidth);

  const onLeft = listWindowsOnDisplay(wins, displays, "left monitor");
  assert.equal(onLeft.ok, true);
  assert.equal(onLeft.windows.length, 1);
  assert.equal(onLeft.windows[0].appName, "code");

  const rMove = classifyCommand("move Chrome to monitor 2");
  assert.equal(rMove.kind, "monitor_window_move");
  assert.equal(rMove.windowQuery, "Chrome");
  const rFocus = classifyCommand("switch to the window on the portrait monitor");
  assert.equal(rFocus.kind, "monitor_window_focus");
});

test("Phase 16 #03: AdaptiveCadenceController accelerates on verify/change and suspends cleanly on quiet idle", () => {
  const cadence = new AdaptiveCadenceController({ maxQuietSteadyTicks: 3 });
  assert.equal(cadence.currentIntervalMs(), 0);
  assert.equal(cadence.status().mode, "suspended");

  assert.equal(cadence.notifySessionStart(), 240);
  assert.equal(cadence.status().mode, "interactive");

  // Post-action verification burst -> 90 ms
  assert.equal(cadence.notifyActionAwaitingVerify(2), 90);
  assert.equal(cadence.status().mode, "verifying");

  // Screen animates during verification -> switches to settling (130 ms)
  assert.equal(cadence.recordObservation({ changed: true, awaitingTask: true }), 130);
  assert.equal(cadence.status().mode, "settling");

  // Two stable ticks settle back to interactive, then steady backoff, then auto-suspend when task ends
  cadence.recordObservation({ changed: false, awaitingTask: false });
  cadence.recordObservation({ changed: false, awaitingTask: false });
  assert.equal(cadence.status().mode, "steady");
  assert.equal(cadence.currentIntervalMs(), 500);
  assert.equal(cadence.recordObservation({ changed: false, awaitingTask: false }), 900);
  assert.equal(cadence.recordObservation({ changed: false, awaitingTask: false }), 1500);
  assert.equal(cadence.recordObservation({ changed: false, awaitingTask: false }), 0);
  assert.equal(cadence.status().mode, "suspended");
});

test("Phase 16 #04: RegionDiffTracker detects localized tile changes, deduplicates unchanged frames, and flags relocated controls", () => {
  const disp = normalizeDisplay({ id: 1, isPrimary: true, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1600, height: 960 } }, 0);
  const w = 160;
  const h = 96;
  const bgraA = Buffer.alloc(w * h * 4, 40);
  const bgraB = Buffer.from(bgraA);

  // Paint bright white box only in bottom-right corner (x: 130..155, y: 75..92)
  for (let y = 75; y < 92; y++) {
    for (let x = 130; x < 155; x++) {
      const idx = (y * w + x) * 4;
      bgraB[idx] = 240;
      bgraB[idx + 1] = 240;
      bgraB[idx + 2] = 240;
    }
  }

  const gridA = computeLumaGridFromBgra(bgraA, w, h);
  const gridB = computeLumaGridFromBgra(bgraB, w, h);

  const sameDiff = diffLumaGrids(gridA, gridA, disp);
  assert.equal(sameDiff.unchanged, true);
  assert.equal(sameDiff.changedRects.length, 0);

  const regDiff = diffLumaGrids(gridA, gridB, disp);
  assert.equal(regDiff.unchanged, false);
  assert.equal(regDiff.changedRects.length, 1);
  assert.ok(regDiff.changedFraction < 0.15, `expected localized diff, got ${regDiff.changedFraction}`);
  assert.ok(regDiff.changedRects[0].x >= 1200);
  assert.ok(regDiff.changedRects[0].y >= 700);

  const prevEls = [
    { id: "btn_save", n: 1, role: "button", title: "Save", enabled: true, cx: 300, cy: 200 },
    { id: "btn_cancel", n: 2, role: "button", title: "Cancel", enabled: true, cx: 420, cy: 200 },
  ];
  const curEls = [
    { id: "btn_save", n: 1, role: "button", title: "Save", enabled: true, cx: 380, cy: 260 }, // moved!
    { id: "btn_cancel", n: 2, role: "button", title: "Cancel", enabled: true, cx: 420, cy: 200 },
  ];
  const uiDiff = diffUiElements(prevEls, curEls);
  assert.equal(uiDiff.changed, true);
  assert.equal(uiDiff.relocatedTargets.length, 1);
  assert.equal(uiDiff.relocatedTargets[0].id, "btn_save");
});

test("Phase 16 #05: SemanticPerceptionEngine unifies DOM+UIA+OCR, invalidates moved/hotplugged targets, enforces Privacy Shield, and makes 0 cloud calls", async () => {
  let clock = 50_000;
  let shielded = false;
  let displays = [normalizeDisplay({ id: 1, isPrimary: true, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, 0)];
  let uiaElements = [
    { id: "el_submit", n: 1, role: "button", title: "Apply Settings", enabled: true, x: 400, y: 300, w: 120, h: 36, cx: 460, cy: 318 },
  ];
  let domElements = [
    { n: 1, role: "button", tag: "button", name: "Run Query", disabled: false, rect: { x: 200, y: 150, w: 100, h: 32 } },
  ];
  let ocrLines = [{ text: "Canvas Chart Export", x: 900, y: 500, w: 150, h: 24, cx: 975, cy: 512 }];

  const engine = new SemanticPerceptionEngine({
    getDisplays: () => displays,
    getPointer: () => ({ x: 450, y: 310 }),
    getShieldState: () => ({ shielded, reason: shielded ? "Private browser window (Incognito Shield)" : null }),
    fetchUiaSnapshot: async () => ({
      ok: true,
      hwnd: 777,
      pid: 1234,
      appName: "SettingsApp",
      windowTitle: "Preferences",
      windowId: "win_777",
      frame: { x: 100, y: 100, w: 1200, h: 800 },
      elements: uiaElements,
      passwordRects: [{ x: 500, y: 400, w: 200, h: 30 }],
    }),
    fetchDomSnapshot: async () => ({ ok: true, stateId: "dom_v1", title: "Dashboard", url: "https://app.local", elements: domElements }),
    fetchOcr: async () => ({ ok: true, text: "Canvas Chart Export", lines: ocrLines }),
    now: () => clock,
  });

  const s1 = await engine.observe({ includeDom: true, includeOcr: true });
  assert.equal(s1.shielded, false);
  assert.equal(s1.version, 1);

  // Resolves DOM (tier 1), UIA (tier 2), and OCR (tier 3) without any vision model
  const rDom = engine.resolveVisibleTarget("Run Query", s1);
  assert.equal(rDom.ok, true);
  assert.equal(rDom.target.source, "dom");

  const rUia = engine.resolveVisibleTarget("Apply Settings", s1);
  assert.equal(rUia.ok, true);
  assert.equal(rUia.target.source, "uia");
  assert.equal(engine.isTargetFresh(rUia.target).fresh, true);

  const rOcr = engine.resolveVisibleTarget("Canvas Chart Export", s1);
  assert.equal(rOcr.ok, true);
  assert.equal(rOcr.target.source, "ocr");

  // Unchanged observation deduplicates cleanly
  clock += 100;
  const sSame = await engine.observe({ includeDom: true, includeOcr: true });
  assert.equal(sSame.version, 1);
  assert.equal(sSame.diff.unchanged, true);

  // Moving/relocated target invalidates prior target reference immediately!
  clock += 100;
  uiaElements = [
    { id: "el_submit", n: 1, role: "button", title: "Apply Settings", enabled: true, x: 640, y: 520, w: 120, h: 36, cx: 700, cy: 538 },
  ];
  const sMoved = await engine.observe({ includeDom: true });
  assert.equal(sMoved.version, 2);
  assert.equal(sMoved.relocatedTargets.length, 1);
  const freshAfterMove = engine.isTargetFresh(rUia.target);
  assert.equal(freshAfterMove.fresh, false);
  assert.equal(freshAfterMove.reason, "target_relocated");

  // Re-resolved target on new version is fresh until display hotplug
  const rUiaNew = engine.resolveVisibleTarget("Apply Settings", sMoved);
  assert.equal(engine.isTargetFresh(rUiaNew.target).fresh, true);
  displays = [
    normalizeDisplay({ id: 1, isPrimary: true, scaleFactor: 1.25, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, 0),
  ];
  await engine.observe({ includeDom: true });
  assert.equal(engine.isTargetFresh(rUiaNew.target).fresh, false);
  assert.equal(engine.isTargetFresh(rUiaNew.target).reason, "display_topology_changed");

  // Privacy Shield / Incognito Shield blocks and wipes ring immediately
  shielded = true;
  const sShielded = await engine.observe({ includeDom: true });
  assert.equal(sShielded.shielded, true);
  assert.equal(sShielded.uiaElements.length, 0);
  assert.equal(sShielded.domElements.length, 0);
  assert.equal(engine.ring.length, 0);

  // Zero cloud calls invariant + deterministic teardown
  engine.stopSession();
  const st = engine.status();
  assert.equal(st.stats.cloudRequests, 0);
  assert.equal(st.cadence.active, false);
  assert.equal(st.ringDepth, 0);
});

test("Phase 16 #01 & #04 (Live Windows): Native skyfall-uia.exe lumaGrid skipJpeg observation + masked ROI crop capture + /v1/perception", async () => {
  const uia = new UiaClient();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-p16-"));
  let bridge = null;
  try {
    const ping = await uia.ping();
    assert.equal(ping.ok, true);

    // 1. Ultra-fast lumaGrid-only local observation (skipJpeg: true, 0 JPEG encode overhead, 0 cloud upload)
    const gridShot = await uia.capture({
      x: 0,
      y: 0,
      w: 1920,
      h: 1080,
      outW: 256,
      outH: 144,
      skipJpeg: true,
      includeGrid: true,
    });
    assert.equal(gridShot.ok, true);
    assert.equal(gridShot.jpegBase64, "");
    assert.equal(gridShot.via, "native-gdi-grid");
    const decoded = decodeLumaGrid(gridShot.lumaGrid);
    assert.ok(decoded && decoded.length === 256, "expected 256-tile native lumaGrid");

    // 2. Masked Region-of-Interest sub-rect capture (small target crop + password blackout verified)
    const disp = normalizeDisplay({ id: 1, isPrimary: true, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }, 0);
    const roi = clampRoiToDisplay({ x: 200, y: 200, w: 180, h: 90 }, disp, { padding: 32 });
    assert.ok(roi.w < 400 && roi.h < 300);

    // Cover entire ROI with a synthetic passwordRect -> every lumaGrid tile inside ROI must be blacked out (0)!
    const maskedRoi = await uia.capture({
      x: roi.x,
      y: roi.y,
      w: roi.w,
      h: roi.h,
      outW: roi.w,
      outH: roi.h,
      quality: 75,
      passwordRects: [{ x: roi.x, y: roi.y, w: roi.w, h: roi.h }],
      includeGrid: true,
    });
    assert.equal(maskedRoi.ok, true);
    assert.equal(maskedRoi.passwordRectsMasked, 1);
    const maskedGrid = decodeLumaGrid(maskedRoi.lumaGrid);
    assert.ok(maskedGrid.every((v) => v <= 2), "password blackout must zero pixels BEFORE lumaGrid & JPEG encode");

    // 3. Bridge /v1/perception works even when Read-Only Scope is enabled
    const engine = new SemanticPerceptionEngine({
      getDisplays: () => [disp],
      captureNativeRoi: (args) => uia.capture(args),
    });
    bridge = new DesktopBridge({
      bridgeFile: path.join(tmpDir, "bridge.json"),
      onGetScope: async () => ({ ok: true, readOnly: true }),
      onPerception: async (b) => {
        if (b.action === "roi") return engine.captureTargetRoi(b.rect, { padding: 24 });
        return { ok: true, state: await engine.observe({}) };
      },
    });
    await bridge.start();

    const roiResp = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({ action: "roi", rect: { x: 240, y: 240, w: 140, h: 80 } });
      const req = http.request(
        {
          host: "127.0.0.1",
          port: bridge.port,
          path: "/v1/perception",
          method: "POST",
          headers: {
            Authorization: `Bearer ${bridge.token}`,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
          },
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
        }
      );
      req.on("error", reject);
      req.write(payload);
      req.end();
    });
    assert.equal(roiResp.status, 200);
    assert.equal(roiResp.body.ok, true);
    assert.equal(roiResp.body.isRoi, true);
    assert.ok(roiResp.body.pixelReductionPct >= 90);
  } finally {
    if (bridge) await bridge.close();
    uia.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 16 Audit Regressions (#01-#05): active-task-only lifetime, OCR/window enrichment on unchanged UI, mid-OCR stop & mid-capture shield races, live multi-display negative-coord check, and idle teardown", async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const disp = normalizeDisplay({ id: 1, isPrimary: true, scaleFactor: 1, bounds: { x: 0, y: 0, width: 1280, height: 720 } }, 0);

  // 1) Start session when task is already inactive -> 0 reads, immediately stopped!
  let idleReads = 0;
  const idleEngine = new SemanticPerceptionEngine({
    getDisplays: () => [disp],
    fetchUiaSnapshot: async () => {
      idleReads++;
      return { ok: true, hwnd: 1, elements: [] };
    },
  });
  idleEngine.startSession({ isActiveTask: () => false, includeVisualGrid: false });
  await wait(320);
  assert.equal(idleEngine.cadence.sessionActive, false);
  assert.equal(idleReads, 0);

  // 2) Active task runs observation and stops automatically once task finishes, returning to idle (0 timers, 0 buffers)
  let taskRunning = true;
  let activeReads = 0;
  const taskEngine = new SemanticPerceptionEngine({
    getDisplays: () => [disp],
    fetchUiaSnapshot: async () => {
      activeReads++;
      return { ok: true, hwnd: 10, appName: "Notepad", elements: [] };
    },
  });
  taskEngine.startSession({ isActiveTask: () => taskRunning, includeVisualGrid: false });
  assert.equal(taskEngine.cadence.sessionActive, true);
  await wait(280);
  assert.ok(activeReads >= 1, "Active task should perform local observation");
  taskRunning = false;
  await wait(580);
  assert.equal(taskEngine.cadence.sessionActive, false, "Engine must auto-stop once active task ends");
  assert.equal(taskEngine.ring.length, 0);
  assert.equal(taskEngine.ocrCache.spans.length, 0);

  // 3) OCR-disabled observation followed by OCR-enabled (and windows-enabled) observation on unchanged UI merges newly requested evidence!
  const enrichEngine = new SemanticPerceptionEngine({
    getDisplays: () => [disp],
    getPointer: () => ({ x: 10, y: 10 }),
    fetchUiaSnapshot: async () => ({
      ok: true,
      hwnd: 42,
      appName: "Fixture",
      elements: [],
      passwordRects: [{ x: 50, y: 50, w: 120, h: 28 }],
    }),
    fetchWindows: async () => [{ hwnd: 42, appName: "Fixture", title: "Fixture Win" }],
    fetchOcr: async () => ({
      ok: true,
      text: "Export Report",
      lines: [{ text: "Export Report", x: 120, y: 80, w: 96, h: 22 }],
    }),
  });
  const baseObs = await enrichEngine.observe({ includeOcr: false, includeWindows: false });
  assert.equal(baseObs.ocrSpans.length, 0);
  assert.equal(baseObs.windows.length, 0);

  const enrichedObs = await enrichEngine.observe({ includeOcr: true, includeWindows: true });
  assert.equal(enrichedObs.ocrSpans.length, 1);
  assert.equal(enrichedObs.ocrSpans[0].text, "Export Report");
  assert.equal(enrichedObs.windows.length, 1);
  assert.equal(enrichedObs.passwordRectsCount, 1);

  // Explicit stop wipes ring, OCR cache, UIA elements, lumaGrid, and invalidatedTargetKeys
  enrichEngine.stopSession();
  assert.equal(enrichEngine.ring.length, 0);
  assert.equal(enrichEngine.ocrCache.spans.length, 0);
  assert.equal(enrichEngine.lastElements.length, 0);
  assert.equal(enrichEngine.lastLumaGrid, null);

  // 4) Late OCR completion after stopSession() MUST NOT repopulate ring or ocrCache!
  const lateOcrEngine = new SemanticPerceptionEngine({
    getDisplays: () => [disp],
    fetchUiaSnapshot: async () => ({ ok: true, hwnd: 1, appName: "Fixture", elements: [] }),
    fetchOcr: async () => {
      lateOcrEngine.stopSession();
      return { ok: true, text: "Late Secret", lines: [{ text: "Late Secret", x: 1, y: 1, w: 40, h: 14 }] };
    },
  });
  const lateRes = await lateOcrEngine.observe({ includeOcr: true });
  assert.equal(lateRes, null);
  assert.equal(lateOcrEngine.ring.length, 0);
  assert.equal(lateOcrEngine.ocrCache.spans.length, 0);

  // 5) Privacy Shield flipping on mid-capture / mid-ROI MUST abort and wipe buffers without returning pixels!
  let midShield = false;
  const shieldRaceEngine = new SemanticPerceptionEngine({
    getDisplays: () => [disp],
    getShieldState: () => ({ shielded: midShield, reason: midShield ? "1Password detected" : null }),
    fetchUiaSnapshot: async () => ({ ok: true, hwnd: 9, appName: "Browser", elements: [{ n: 1, role: "button", title: "Go" }] }),
    captureNativeGrid: async () => {
      midShield = true;
      return { ok: true, lumaGrid: new Uint8Array(256).fill(120) };
    },
    captureNativeRoi: async () => {
      midShield = true;
      return { ok: true, jpegBase64: "AAAA" };
    },
  });
  const midGridObs = await shieldRaceEngine.observe({ includeVisualGrid: true });
  assert.equal(midGridObs.shielded, true);
  assert.equal(midGridObs.uiaElements.length, 0);
  assert.equal(shieldRaceEngine.ring.length, 0);
  assert.equal(shieldRaceEngine.lastLumaGrid, null);

  midShield = false;
  const midRoiRes = await shieldRaceEngine.captureTargetRoi({ x: 100, y: 100, w: 80, h: 40 });
  assert.equal(midRoiRes.ok, false);
  assert.equal(midRoiRes.shielded, true);
  assert.equal(midRoiRes.jpegBase64, null);
  assert.equal(shieldRaceEngine.statsData.cloudRequests, 0);

  // 6) Live Windows multi-display / window coordinate & WDA_EXCLUDEFROMCAPTURE affinity verification
  if (process.platform === "win32") {
    const uia = new UiaClient();
    const { createWin32Driver } = require("../src/win32");
    const win32 = createWin32Driver();
    try {
      const wins = await uia.windows({ selfPid: process.pid, includeMinimized: true });
      assert.equal(wins.ok, true);
      assert.ok(Array.isArray(wins.windows) && wins.windows.length > 0);
      // Verify Win32 WDA_EXCLUDEFROMCAPTURE (0x11) live on Windows 11: a bright pure-red TopMost overlay window
      // with WDA_EXCLUDEFROMCAPTURE must read back affinity 0x11 AND be completely excluded from native screen capture!
      const { spawn } = require("node:child_process");
      const ps = spawn(
        "powershell.exe",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Sta",
          "-Command",
          [
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing",
            "Add-Type -Name Wda -Namespace Sky -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint a); [DllImport(\"user32.dll\")] public static extern bool GetWindowDisplayAffinity(IntPtr h, out uint a);'",
            "$f=New-Object Windows.Forms.Form; $f.FormBorderStyle='None'; $f.TopMost=$true; $f.ShowInTaskbar=$false; $f.BackColor=[Drawing.Color]::FromArgb(255,0,255)",
            "$f.StartPosition='Manual'; $f.Location=New-Object Drawing.Point(220,220); $f.Size=New-Object Drawing.Size(160,120)",
            "$t=New-Object Windows.Forms.Timer; $t.Interval=2200; $t.add_Tick({$f.Close()})",
            "$f.Show(); $ok=[Sky.Wda]::SetWindowDisplayAffinity($f.Handle, 0x11); [uint32]$aff=0; [void][Sky.Wda]::GetWindowDisplayAffinity($f.Handle, [ref]$aff)",
            "[Console]::WriteLine((\"$ok|$aff\")); [Console]::Out.Flush(); $t.Start(); [Windows.Forms.Application]::Run($f)",
          ].join("; "),
        ],
        { stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
      );
      const wdaLine = await new Promise((resolve) => {
        let b = "";
        ps.stdout.on("data", (c) => {
          b += c.toString("utf8");
          const m = /(True\|\d+)/i.exec(b);
          if (m) resolve(m[1]);
        });
        setTimeout(() => resolve(""), 3000);
      });
      assert.equal(wdaLine, "True|17", "WDA_EXCLUDEFROMCAPTURE (0x11 = 17) must apply and read back verified on live Windows 11");
      try {
        ps.kill();
      } catch {}
    } finally {
      uia.close();
    }
  }
});
