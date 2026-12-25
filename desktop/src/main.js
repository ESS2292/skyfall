"use strict";

/**
 * Skyfall Apex (v2) — Electron Main Process Coordinator (Windows-First).
 * Integrates:
 *  - Multi-Monitor 60Hz Click-Through Overlays (one per connected display, WDA_EXCLUDEFROMCAPTURE)
 *  - 5-Lane Hybrid Router (L0 Instant/Workflows, L1 Fuzzy UIA, L2 Live Browser CDP, L3 Confirmed Shell, L4 Vision Brain)
 *  - Privacy Shield (auto-pauses capture on 1Password/Bitwarden/KeePass/UAC + pixel password blackout)
 *  - Six-Clock Latency & Savings Telemetry + Parameterized Workflow Recorder/Replay
 *  - Hardened Local Python Brain (WebSocket + mutual HMAC-SHA256 + MCP server)
 *  - Global Ctrl+Space toggle + Esc×2 kill switch + Drive-mode user takeover monitor
 */

const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  clipboard,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
  session,
  shell,
  safeStorage,
} = require("electron");
const { AsyncLocalStorage } = require("node:async_hooks");
const http = require("node:http");
const path = require("node:path");

// Zero audio render/capture contention: Skyfall Desktop is a completely silent background engine.
// All spoken responses and microphone input live natively inside Antigravity.
app.commandLine.appendSwitch("mute-audio");
app.commandLine.appendSwitch("disable-speech-api");

const { AtlasMemoryClient } = require("./atlas-memory");
const { BrainClient } = require("./brain-client");
const { SUPPORTED_CLIENTS, connectAllDetected, connectClient, detectClients, disconnectClient } = require("./client-connect");
const { actActiveTab, discoverTabs, inspectActiveTab, launchCdpBrowser } = require("./cdp-lane");
const { DesktopBridge } = require("./desktop-bridge");
const { checkLatestRelease, cleanStaleBridgeFiles, runDoctorDiagnostics } = require("./doctor");
const { normalizeDisplay, physicalToOverlayCss, pickDisplayForRect, computeDesktopTopology } = require("./displays");
const { SemanticPerceptionEngine } = require("./local-perception");
const { CommandExecutor, mapFrameToScreen } = require("./executor");
const { ExtensionBridge } = require("./extension-bridge");
const { FollowUpMemory } = require("./followup-memory");
const { revealHiddenChars } = require("./guard");
const { MetricsTracker, formatReceipt } = require("./metrics");
const { NativeMessagingInstaller } = require("./native-messaging");
const { AudioController, ClipboardEngine, FrameDiffGate, OnDemandCapturePump, RoutineScheduler, WorkspaceManager } = require("./os-power");
const { runParallelBatch, splitCompoundCommand } = require("./parallel-runner");
const { AuditLedger, VisionBudgetGuard, computeStateId, verifyStateId } = require("./phase7-guard");
const { evaluatePrivacyShield, maskBgraPasswordRects } = require("./privacy-shield");
const { CrashShield, ReconnectBackoff, measureEventLoopLagMs } = require("./resilience");
const { SnapshotCache, isReadOnlyRoute } = require("./snapshot-cache");
const {
  CentralActionAuthorizer,
  ObservationBindingGuard,
  CancellationController,
  OperationLifecycleTracker,
  isValidOperationId,
  LocalResultVerifier,
  HumanTakeoverDetector,
  redactActionSummary,
} = require("./safety-engine");
const { SemanticTargetResolver, makeTargetId } = require("./semantic-targeting");
const { TextComposer, containsSensitiveText } = require("./text-composer");
const { CrossAppWorkflowRunner } = require("./cross-app-workflow");
const {
  InteractiveSessionManager,
  LocalMultiStepPlanner,
  StreamedProposalAccumulator,
  validateActionEnvelope,
  bindAndValidateBrainCommandBatch,
  createProductionLocalReplanner,
} = require("./agent-runtime");
const { PreInvokeCoordinator } = require("./preinvoke-fast");
const {
  HOST_INPUT_CAPABILITIES,
  InstructionStreamProcessor,
  decomposeCompoundInstruction,
} = require("./instruction-stream");
const { classifyCommand, isRiskyControlName } = require("./router");
const { YoloMode, resolveDecider, turboStatus, zeroCloudStatus } = require("./run-modes");
const { shieldResult } = require("./injection-shield");
const { applyCleanup, planCleanup, previewReply, undoLastCleanup } = require("./folder-organizer");
const { CoachSession, buildCoachStepCommands, buildNoteCommands, getBuiltinWalkthrough, normalizeNotes } = require("./coach");
const {
  executeVerifiedOpen,
  executeVerifiedWindowManage,
  executeVerifiedFocusApp,
  verifyWindowPostcondition,
} = require("./verified-actions");
const {
  isDependentWrite,
  isReleaseOnly,
  isSpatialMutation,
  isDestinationEstablishing,
  routeRequiresTargetBinding,
  compareDestinationBinding,
  authorizeDestinationEffect,
  reconcileDestinationEvidence,
  captureDestinationBinding,
  cleanSuppliedWindowId,
  validateExpectedTarget,
  formatTargetedWindow,
} = require("./destination-binding");
const {
  applyShowNumbers,
  applyClearOverlay,
} = require("./local-ui-commands");
const {
  ensureAntigravityPluginInstalled,
  resolveExtensionDir,
  resolveNativeHostExe,
  resolvePluginSrcDir,
  resolvePythonExe,
  resolveUiaExe,
} = require("./runtime-paths");
const { SecretRelayEngine } = require("./secret-relay");
const { configureScreenCapturePermissions } = require("./screen-capture-permissions");
const { SettingsStore } = require("./secrets");
const { checkShellCommand, executeConfirmedShell } = require("./shell-lane");
const { resolveSpatialWindow, resolveMonitorWindowMove, listWindowsOnDisplay } = require("./spatial-windows");
const { AppTaskQueue, createCancellationToken, resolveLockKey, resolveResourceLocks } = require("./task-queue");
const {
  detectAllSubscriptions,
  formatPlanLabel,
  isSubscriptionSpec,
  launchSubscriptionSignIn,
  resolveAutoConnectProvider,
  routeVoiceToAntigravityApp,
} = require("./subscriptions");
const { UiaClient } = require("./uia-client");
const { ScreenWatcher } = require("./watcher");
const { createWin32Driver } = require("./win32");
const { WorkflowStore } = require("./workflows");
const { resolveYouTubeVideo } = require("./youtube-resolver");
const { SkyfallUpdater } = require("./updater");

const SMOKE_MODE = process.argv.includes("--smoke");

let win32 = null;
let uia = null;
let brain = null;
let executor = null;
let store = null;
let workflows = null;
let metrics = null;
let tray = null;
let updater = null;
let desktopBridge = null;
let extensionBridge = null;
let atlasMemory = null;
let workspaces = null;
let audioCtrl = null;
let clipboardEngine = null;
let routineScheduler = null;
let frameDiffGate = null;
let l4CapturePump = null;
let secretRelay = null;
let screenWatcher = null;
let nativeMessaging = null;
let auditLedger = null;
let visionBudget = null;
let perceptionEngine = null;
let readOnlyScope = false;
let lastRendererFrameAt = 0;
let bridgeReplyCollector = null;
const replyCollectorStore = new AsyncLocalStorage();
const operationContextStore = new AsyncLocalStorage();

function getActiveOperationToken(explicitToken = null) {
  if (explicitToken) return explicitToken;
  const ctx = operationContextStore.getStore();
  return (ctx && ctx.token) || null;
}

function getActiveOperationOwnerId(explicitOwnerId = null) {
  if (explicitOwnerId) return explicitOwnerId;
  const ctx = operationContextStore.getStore();
  return (ctx && ctx.ownerId) || null;
}

function isCurrentOperationCancelled(explicitToken = null) {
  const tok = getActiveOperationToken(explicitToken);
  return Boolean(tok && tok.cancelled);
}

function resolveVerifiedWindowId(expectedDestination, liveObs = null) {
  const targetHwnd = Number((expectedDestination && expectedDestination.hwnd) || (liveObs && liveObs.hwnd) || 0);
  const callerWinId = cleanSuppliedWindowId(expectedDestination && expectedDestination.windowId, targetHwnd);
  if (callerWinId) return callerWinId;
  if (liveObs && liveObs.windowId !== undefined && liveObs.windowId !== null) {
    const helperWinId = String(liveObs.windowId).trim();
    if (helperWinId && (!targetHwnd || !liveObs.hwnd || Number(liveObs.hwnd) === targetHwnd)) {
      return helperWinId;
    }
  }
  return "";
}
const crashShield = new CrashShield({
  onError: (entry) => {
    try {
      if (auditLedger) {
        auditLedger.append({ lane: "SYS", action: `shield:${entry.source}`, ok: false, detail: entry.message });
      }
    } catch {}
  },
});
crashShield.install(process);
const brainReconnectBackoff = new ReconnectBackoff({ baseMs: 1500, maxMs: 20000, maxAttempts: 6 });
let isQuitting = false;
let snapshotCache = null;
let fgWatchTimer = null;
let lastUpdateCheck = null;
let lastUpdateCheckedAt = 0;
const UPDATE_CHECK_CACHE_MS = 12 * 60 * 60 * 1000;
let followUpMemory = new FollowUpMemory({ maxEntries: 8 });
let appTaskQueue = new AppTaskQueue({
  taskTimeoutMs: 45000,
  onTimeout: (info) => {
    crashShield.noteRecovery("taskTimeouts", `Released lock ${info.lockKey} after ${info.timeoutMs}ms`);
    try {
      const ownerKey = (info && (info.operationId || info.taskId)) || null;
      if (ownerKey && win32 && typeof win32.releaseOwnedBy === "function") {
        win32.releaseOwnedBy(ownerKey);
      }
    } catch {}
  },
});

let barWin = null;
let approvalWin = null;
const overlayWindows = new Map(); // displayId -> { win, display }

let pendingConfirm = null; // { confirmId, openedAt, timer, summary, resolveLocal }
let activeMode = "background";
let currentLabel = "Idle";
let activeTask = null;
let lastUiaSnapshot = null;
let lastFrameMapping = null;
let lastCapturedFrame = null;
let activeDisplay = null;
let autoPrivacyShieldState = { shielded: false, reason: null };
let manualShieldPaused = false;
let privacyShieldState = {
  shielded: false,
  paused: false,
  autoShielded: false,
  shieldEnabled: true,
  reason: null,
};
let uiaPollTimer = null;
let keyPollTimer = null;
let lastEscDown = false;
let lastEscTapAt = 0;
let isBusy = false;
let brainTaskActive = false;
let stopGeneration = 0;
let pendingL4Metric = null;
const preInvokeCoordinator = new PreInvokeCoordinator();
const instructionStream = new InstructionStreamProcessor();
const sessionManager = new InteractiveSessionManager();
const semanticResolver = new SemanticTargetResolver();
let textComposer = null;
let crossAppRunner = null;
let localPlanner = null;
let activeCancellationToken = null;
// YOLO lives in memory only: every Skyfall launch starts back in Safety Mode.
const yoloMode = new YoloMode();
const actionAuthorizer = new CentralActionAuthorizer({ yoloMode });
const observationGuard = new ObservationBindingGuard();
const cancellationController = new CancellationController();
const operationTracker = new OperationLifecycleTracker({ maxCompletedRecords: 128 });
const resultVerifier = new LocalResultVerifier();
const takeoverDetector = new HumanTakeoverDetector();
const proposalAccumulator = new StreamedProposalAccumulator();
let brainTaskEpoch = 0;
let takeoverProbeInFlight = false;
let coachSession = null;

function finalizePendingL4Metric(ok, detailOverride = "", usageData = null) {
  if (!pendingL4Metric || pendingL4Metric.recorded) return;
  pendingL4Metric.recorded = true;
  const u = (usageData && typeof usageData === "object" ? usageData : pendingL4Metric.usage) || null;
  const hasMeasuredPair =
    u && (typeof u.inputTokens === "number" || typeof u.input_tokens === "number" || typeof u.outputTokens === "number" || typeof u.output_tokens === "number");
  const isSubscriptionCli = /^(?:claude-cli|codex-cli|gemini-cli|chatgpt):/i.test(String(pendingL4Metric.provider || ""));
  recordAndPushMetric({
    lane: "L4",
    action: pendingL4Metric.action,
    turboIntent: pendingL4Metric.turboIntent === true,
    ok: Boolean(ok),
    elapsedMs: Math.max(1, Date.now() - pendingL4Metric.startedAt),
    detail: detailOverride || pendingL4Metric.provider || "vision",
    inputTokens: hasMeasuredPair ? Number(u.inputTokens ?? u.input_tokens ?? 0) : null,
    outputTokens: hasMeasuredPair ? Number(u.outputTokens ?? u.output_tokens ?? 0) : null,
    tokensUsed: u && typeof u.tokensUsed === "number" ? u.tokensUsed : null,
    usageMeasured: Boolean(u && (u.measured === true || u.usageMeasured === true || hasMeasuredPair)),
    usageUnavailable: Boolean(
      (u && u.unavailable === true) || (!hasMeasuredPair && (!ok || isSubscriptionCli))
    ),
    modelRequests: u && typeof u.modelRequests === "number" ? u.modelRequests : null,
    decisionRequests: u && typeof u.decisionRequests === "number" ? u.decisionRequests : null,
    providerCostUsd: u && typeof u.providerCostUsd === "number" ? u.providerCostUsd : null,
  });
}
let sessionTargetApp = null;
let sessionIsLocal = false;
let numbersVisible = false;
let lastSubscriptions = null;
let subscriptionsDetectInFlight = null;
let connectInFlight = null;

async function detectSubscriptionsCoalesced() {
  if (!subscriptionsDetectInFlight) {
    subscriptionsDetectInFlight = detectAllSubscriptions()
      .then((subs) => {
        lastSubscriptions = subs;
        return subs;
      })
      .finally(() => {
        subscriptionsDetectInFlight = null;
      });
  }
  return subscriptionsDetectInFlight;
}

function hardenWindow(win) {
  win.webContents.on("will-navigate", (ev) => ev.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.setAudioMuted(true);
  win.setContentProtection(true);
  if (win32) {
    try {
      win32.excludeWindowFromCapture(win.getNativeWindowHandle());
    } catch {}
  }
}

function windowPrivacy(snap, cfg = store.getAll()) {
  return evaluatePrivacyShield({
    appName: snap?.appName,
    windowTitle: snap?.windowTitle,
    shieldEnabled: cfg.privacyShield !== false,
    incognitoShield: cfg.incognitoShield !== false,
    customBlockedApps: cfg.customBlockedApps || [],
  });
}

// A tab can change its title without changing the window handle or invalidating the cache.
function foregroundPrivacy(cfg = store.getAll()) {
  const windowTitle = win32?.getForegroundTitle() || "";
  return windowPrivacy({ windowTitle }, cfg);
}

function readBlock() {
  const live = foregroundPrivacy();
  const shield = live.shielded ? live : getEffectiveShieldState();
  return shield.shielded
    ? { ok: false, shielded: true, error: "privacy_shielded", reason: shield.reason, reply: `Reading paused. ${shield.reason}.` }
    : null;
}

function getEffectiveShieldState() {
  const cfg = store ? store.getAll() : { privacyShield: true };
  const autoShielded = Boolean(autoPrivacyShieldState && autoPrivacyShieldState.shielded);
  const paused = Boolean(manualShieldPaused);
  const shielded = paused || autoShielded;
  const reason = paused
    ? "Paused by user (Privacy Shield)"
    : autoShielded
      ? autoPrivacyShieldState.reason
      : null;
  return {
    shielded,
    paused,
    autoShielded,
    shieldEnabled: cfg.privacyShield !== false,
    reason,
  };
}

function syncShieldToBrain(snap = lastUiaSnapshot) {
  if (!brain || !brain.verified) return;
  const cfg = store ? store.getAll() : {};
  const ptr = win32 && typeof win32.getCursorPos === "function" ? win32.getCursorPos() : { x: 0, y: 0 };
  const statePayload = {
    held: win32 && typeof win32.heldNames === "function" ? win32.heldNames() : [],
    frontmost_app: (snap && snap.appName) || null,
    pointer: ptr,
    drive_consent: Boolean(cfg.driveConsent),
    session_generation: sessionManager.state.generation,
    instruction_revision: Math.max(1, sessionManager.currentRevision()),
    current_task_id: activeTask
      ? String(activeTask.task_id ?? activeTask.id ?? activeTask.taskId ?? "")
      : "",
  };
  if (privacyShieldState.shielded && privacyShieldState.reason) {
    const cleanReason = String(privacyShieldState.reason)
      .replace(/[\x00-\x1f\x7f]/g, " ")
      .trim()
      .slice(0, 180);
    if (cleanReason) statePayload.frames_held = cleanReason;
  }
  brain.sendClientState(statePayload);
}

function sendBar(event) {
  const activeCollector = replyCollectorStore.getStore() || bridgeReplyCollector;
  if (activeCollector && event && event.type === "say" && event.text) {
    activeCollector.push(String(event.text));
  }
  if (barWin && !barWin.isDestroyed()) {
    barWin.webContents.send("bar:event", event);
  }
}

function getNormalizedDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, idx) => normalizeDisplay({ ...d, isPrimary: d.id === primaryId }, idx));
}

function resolveCurrentDisplay() {
  const all = getNormalizedDisplays();
  const target = store ? store.getAll().displayTarget : "auto";
  if (target && target !== "auto") {
    const exact = all.find((d) => String(d.id) === String(target));
    if (exact) return exact;
  }
  if (lastUiaSnapshot && lastUiaSnapshot.frame) {
    return pickDisplayForRect(all, lastUiaSnapshot.frame);
  }
  return all.find((d) => d.isPrimary) || all[0];
}

function getVisualConfig(cfg = store ? store.getAll() : {}) {
  return {
    edgeGlow: cfg.edgeGlow !== false,
    statusPill: cfg.statusPill !== false,
    cursorSpeed: cfg.cursorSpeed === "deliberate" ? "deliberate" : "fast",
    tokenMode: cfg.tokenMode === "balanced" || cfg.tokenMode === "max" ? cfg.tokenMode : "eco",
  };
}

function broadcastVisualConfig() {
  const visuals = getVisualConfig();
  for (const [, { win }] of overlayWindows) {
    if (!win.isDestroyed()) {
      win.webContents.send("overlay:cmd", { kind: "visual_config", ...visuals });
    }
  }
}

let aiCursorActiveUntil = 0;
let lastPolledMouse = null;

function createAllOverlays() {
  for (const [, entry] of overlayWindows) {
    try {
      if (!entry.win.isDestroyed()) entry.win.close();
    } catch {}
  }
  overlayWindows.clear();

  const displays = getNormalizedDisplays();
  for (const d of displays) {
    const win = new BrowserWindow({
      x: d.logicalX,
      y: d.logicalY,
      width: d.logicalWidth,
      height: d.logicalHeight,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: true,
      webPreferences: {
        preload: path.join(__dirname, "preload-overlay.js"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.setIgnoreMouseEvents(true, { forward: true });
    hardenWindow(win);
    win.loadFile(path.join(__dirname, "..", "ui", "overlay.html"));
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) {
        win.webContents.send("overlay:cmd", { kind: "visual_config", ...getVisualConfig() });
      }
    });
    overlayWindows.set(d.id, { win, display: d });
  }
  activeDisplay = resolveCurrentDisplay();
}

/**
 * Routes a physical-pixel overlay command to the exact monitor overlay that owns those pixels,
 * converting global physical coordinates to local overlay CSS pixels.
 */
function sendOverlay(cmd) {
  if (!cmd) return;
  if (cmd.kind === "visual_config" || cmd.kind === "human_override") {
    for (const [, { win }] of overlayWindows) {
      if (!win.isDestroyed()) win.webContents.send("overlay:cmd", cmd);
    }
    if (cmd.kind === "human_override") aiCursorActiveUntil = 0;
    return;
  }
  if (cmd.kind === "ambient" || cmd.kind === "progress" || cmd.kind === "receipt" || cmd.kind === "cancelled") {
    const targetDisp = activeDisplay || resolveCurrentDisplay();
    for (const [id, { win }] of overlayWindows) {
      if (win.isDestroyed()) continue;
      if (!targetDisp || id === targetDisp.id || cmd.state === "idle" || cmd.state === "clear" || cmd.kind === "cancelled") {
        win.webContents.send("overlay:cmd", cmd);
      } else if (cmd.kind === "ambient") {
        win.webContents.send("overlay:cmd", { kind: "ambient", state: "idle" });
      }
    }
    return;
  }
  if (cmd.kind === "draw" && (cmd.op === "clear" || cmd.op === "erase")) {
    for (const [, { win }] of overlayWindows) {
      if (!win.isDestroyed()) win.webContents.send("overlay:cmd", cmd);
    }
    return;
  }

  if (cmd.kind === "numbers") {
    const elems = Array.isArray(cmd.elements) ? cmd.elements : [];
    for (const [, { win, display }] of overlayWindows) {
      if (win.isDestroyed()) continue;
      const localElems = elems
        .filter((e) => e.cx >= display.originX && e.cx <= display.originX + display.screenWidth && e.cy >= display.originY && e.cy <= display.originY + display.screenHeight)
        .map((e) => {
          const p = physicalToOverlayCss(e.cx, e.cy, display);
          return { n: e.n, cx: p.x, cy: p.y };
        });
      win.webContents.send("overlay:cmd", { kind: "numbers", elements: localElems });
    }
    return;
  }

  const all = getNormalizedDisplays();
  let refRect = null;
  if (cmd.rect) refRect = cmd.rect;
  else if (typeof cmd.x === "number" && typeof cmd.y === "number") refRect = { x: cmd.x, y: cmd.y, w: 2, h: 2 };
  else if (typeof cmd.x2 === "number" && typeof cmd.y2 === "number") refRect = { x: cmd.x2, y: cmd.y2, w: 2, h: 2 };

  const targetDisp = refRect ? pickDisplayForRect(all, refRect) : activeDisplay || all[0];
  if (!targetDisp) return;
  const entry = overlayWindows.get(targetDisp.id);
  if (!entry || entry.win.isDestroyed()) return;

  // Hide cursor on other monitors when cursor jumps to a new monitor
  if (cmd.kind === "cursor") {
    if (cmd.state && cmd.state !== "idle" && cmd.state !== "done" && cmd.state !== "paused") {
      aiCursorActiveUntil = Date.now() + 5500;
      try {
        lastPolledMouse = win32 ? win32.getCursorPos() : null;
      } catch {}
    } else if (cmd.state === "idle") {
      aiCursorActiveUntil = 0;
    }
    if (typeof cmd.x === "number") {
      for (const [id, other] of overlayWindows) {
        if (id !== targetDisp.id && !other.win.isDestroyed()) {
          other.win.webContents.send("overlay:cmd", { kind: "hide_cursor" });
        }
      }
    }
  }

  const localCmd = { ...cmd };
  const convPt = (px, py) => physicalToOverlayCss(px, py, targetDisp);
  const scale = targetDisp.scale || 1;
  if (typeof cmd.x === "number" && typeof cmd.y === "number") {
    const p = convPt(cmd.x, cmd.y);
    localCmd.x = p.x;
    localCmd.y = p.y;
  }
  if (typeof cmd.r === "number") localCmd.r = cmd.r / scale;
  if (typeof cmd.x1 === "number" && typeof cmd.y1 === "number") {
    const p1 = convPt(cmd.x1, cmd.y1);
    localCmd.x1 = p1.x;
    localCmd.y1 = p1.y;
  }
  if (typeof cmd.x2 === "number" && typeof cmd.y2 === "number") {
    const p2 = convPt(cmd.x2, cmd.y2);
    localCmd.x2 = p2.x;
    localCmd.y2 = p2.y;
  }
  if (cmd.rect) {
    const p = convPt(cmd.rect.x, cmd.rect.y);
    localCmd.rect = { x: p.x, y: p.y, w: cmd.rect.w / scale, h: cmd.rect.h / scale };
  }
  if (Array.isArray(cmd.points)) {
    localCmd.points = cmd.points.map((pt) => convPt(pt.x, pt.y));
  }
  entry.win.webContents.send("overlay:cmd", localCmd);
}

function createBarWindow() {
  const d = screen.getPrimaryDisplay();
  const width = 636;
  const height = 148;
  barWin = new BrowserWindow({
    x: Math.round(d.workArea.x + (d.workArea.width - width) / 2),
    y: d.workArea.y + 16,
    width,
    height,
    icon: path.join(__dirname, "..", "assets", "skyfall.ico"),
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload-bar.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  barWin.setAlwaysOnTop(true, "pop-up-menu");
  hardenWindow(barWin);
  barWin.loadFile(path.join(__dirname, "..", "ui", "bar.html"));
}

function createApprovalWindow() {
  const d = screen.getPrimaryDisplay();
  const width = 460;
  const height = 300;
  approvalWin = new BrowserWindow({
    x: Math.round(d.workArea.x + (d.workArea.width - width) / 2),
    y: Math.round(d.workArea.y + 132),
    width,
    height,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload-approval.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  approvalWin.setAlwaysOnTop(true, "screen-saver");
  hardenWindow(approvalWin);
  approvalWin.loadFile(path.join(__dirname, "..", "ui", "approval.html"));
}

function createTrayIcon() {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">` +
    `<rect width="16" height="16" rx="4" fill="#0B1020"/>` +
    `<path d="M2.5 12.5 L8 2.5 L13.5 12.5 L8 9.6 Z" fill="#38BDF8"/>` +
    `</svg>`;
  const icon = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
  tray = new Tray(icon);
  tray.setToolTip("Skyfall Engine — Silent Background Mode (Controlled from Antigravity)");
  refreshTrayMenu();
  tray.on("click", () => toggleBarVisibility());
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const update = updater ? updater.status() : null;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...(update?.state === "ready"
        ? [{ label: `Update to Skyfall ${update.newVersion} and Restart`, click: () => sendBar({ type: "say", text: updater.install().reply }) }, { type: "separator" }]
        : []),
      {
        label: "Focus Antigravity",
        click: () => {
          if (uia) uia.focusApp({ query: "Antigravity", selfPid: process.pid }).catch(() => {});
        },
      },
      { label: "Toggle Legacy Skyfall Bar (Ctrl+Space)", click: () => toggleBarVisibility() },
      { label: "Toggle Privacy Shield Pause", click: () => handleBridgeSetShield({}) },
      { label: "Run Live Demo", click: () => runShowcaseDemo() },
      { label: "STOP All Actions (Esc × 2)", click: () => triggerHardStop("tray") },
      { type: "separator" },
      { label: "Quit Skyfall", click: () => app.quit() },
    ])
  );
}

function toggleBarVisibility() {
  if (!barWin || barWin.isDestroyed()) return;
  if (barWin.isVisible()) {
    barWin.hide();
    barWin.setSkipTaskbar(true);
  } else {
    barWin.setSkipTaskbar(false);
    barWin.show();
    barWin.focus();
  }
}

function closePendingConfirm(approved, reason = "") {
  if (!pendingConfirm) return;
  const { confirmId, timer, resolveLocal } = pendingConfirm;
  clearTimeout(timer);
  pendingConfirm = null;
  if (approvalWin && !approvalWin.isDestroyed()) approvalWin.hide();
  if (resolveLocal) {
    resolveLocal(Boolean(approved));
  } else if (brain && brain.verified) {
    brain.sendConfirmReply(confirmId, Boolean(approved));
  }
  sendBar({ type: "confirm.resolved", confirmId, approved: Boolean(approved), reason });
}

function openApprovalPrompt({ confirm_id, summary, countdown_s = 24, appLabel = null, resolveLocal = null, hardGate = false }) {
  closePendingConfirm(false, "superseded");
  const ttlSec = Math.max(5, Math.min(Number(countdown_s) || 24, 30));
  const vis = revealHiddenChars(summary || "");
  const appName = appLabel || (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active window";

  // YOLO Mode: auto-approve everyday actions, but never PowerShell, passwords, payments, or permanent deletes.
  const yolo = yoloMode.evaluate({ summary: vis.text, appLabel: appLabel || "", hasHidden: vis.hasHidden, hardGate });
  if (yolo.autoApprove) {
    try {
      if (auditLedger) auditLedger.append({ lane: "SYS", action: "yolo:auto-approve", ok: true, detail: String(vis.text).slice(0, 160) });
    } catch {}
    sendBar({ type: "say", text: `YOLO: auto-approved "${String(vis.text).split("\n")[0].slice(0, 80)}"` });
    if (resolveLocal) resolveLocal(true);
    else if (brain && brain.verified) brain.sendConfirmReply(String(confirm_id), true);
    sendBar({ type: "confirm.resolved", confirmId: String(confirm_id), approved: true, reason: "yolo" });
    return;
  }

  const timer = setTimeout(() => closePendingConfirm(false, "timeout"), ttlSec * 1000);
  pendingConfirm = {
    confirmId: String(confirm_id),
    openedAt: Date.now(),
    timer,
    summary: vis.text,
    resolveLocal,
  };

  if (approvalWin && !approvalWin.isDestroyed()) {
    approvalWin.webContents.send("approval:prompt", {
      confirmId: String(confirm_id),
      appName,
      summary: vis.text,
      hasHidden: vis.hasHidden,
      countdownSec: ttlSec,
      settleMs: 450,
    });
    approvalWin.show();
    approvalWin.focus();
  }
}

function requestLocalApproval({ summary, appLabel = "Skyfall Local Guard", countdownSec = 24, hardGate = false }) {
  return new Promise((resolve) => {
    openApprovalPrompt({
      confirm_id: `local_${Date.now()}`,
      summary,
      countdown_s: countdownSec,
      appLabel,
      resolveLocal: resolve,
      hardGate,
    });
  });
}

function triggerHardStop(source = "escape") {
  stopGeneration++;
  if (activeCancellationToken) {
    activeCancellationToken.cancel(source);
    activeCancellationToken = null;
  }
  const cancelInfo = cancellationController.cancelAll(source, {
    closeApproval: () => closePendingConfirm(false, "stopped"),
    cancelQueue: () => (appTaskQueue ? appTaskQueue.cancelQueued() : 0),
    abortExecutor: () => {
      if (executor) return executor.abort();
      if (win32 && typeof win32.releaseAll === "function") return win32.releaseAll();
      return [];
    },
    invalidateStreams: (r) => (instructionStream ? instructionStream.invalidateAll(r) : 0),
    cancelSession: (r) => (sessionManager ? sessionManager.cancelPendingActions(r) : 0),
  });
  operationTracker.noteEpochCancel({
    cancelEpoch: cancelInfo.epoch,
    reason: source,
    cleanup: cancelInfo.cleanup,
  });
  const released = cancelInfo.releasedInputs;
  const cancelledQueued = cancelInfo.cancelledQueued;
  isBusy = false;
  brainTaskActive = false;
  brainTaskEpoch = 0;
  takeoverDetector.disarm();
  if (win32 && typeof win32.clearAgentCursor === "function") win32.clearAgentCursor();
  if (l4CapturePump) l4CapturePump.stop();
  if (visionBudget) visionBudget.endTask();
  if (coachSession) coachSession.stop("stopped", { silent: true });
  if (perceptionEngine) perceptionEngine.stopSession();
  if (brain && brain.sessionId) {
    proposalAccumulator.resetForSession(brain.sessionId, sessionManager.state.generation);
  } else {
    proposalAccumulator.reset();
  }
  if (uia && typeof uia.takeover === "function") {
    uia.takeover({ mode: "disarm" }).catch(() => {});
  }
  sendOverlay({ kind: "draw", op: "clear" });
  sendOverlay({ kind: "numbers", elements: [] });
  sendOverlay({ kind: "cancelled", detail: source === "human_takeover" ? "You took over control" : "Stopped immediately" });
  sendOverlay({ kind: "cursor", state: "paused" });
  numbersVisible = false;
  if (brain && brain.verified) {
    brain.sendInputNack(source === "user-input" || source === "human_takeover" ? "user-input" : "escape", [], released);
    brain.stopLive();
  }
  sendBar({ type: "stopped", source, released, cancelledQueued, cancelEpoch: cancelInfo.epoch });
  return released;
}

function startGlobalKeyMonitor() {
  if (!win32) return;
  keyPollTimer = setInterval(() => {
    try {
      const escNow = win32.isEscapeDown();
      if (escNow && !lastEscDown) {
        const now = Date.now();
        if (now - lastEscTapAt <= 1000) {
          lastEscTapAt = 0;
          triggerHardStop("escape");
        } else {
          lastEscTapAt = now;
          sendOverlay({ kind: "draw", op: "clear" });
          sendOverlay({ kind: "numbers", elements: [] });
          numbersVisible = false;
          sendBar({ type: "single_escape" });
        }
      }
      lastEscDown = escNow;

      const pt = typeof win32.getCursorPos === "function" ? win32.getCursorPos() : null;

      // Upgrade 25: Active human takeover across ALL modes that inject input ("drive" & "background")
      const injectingNow = Boolean(
        win32 && typeof win32.isInjectingInput === "function" && win32.isInjectingInput()
      );
      const canInjectInCurrentMode = activeMode === "drive" || activeMode === "background";
      if ((isBusy || brainTaskActive || injectingNow) && canInjectInCurrentMode) {
        if (uia && typeof uia.takeover === "function" && !takeoverProbeInFlight) {
          takeoverProbeInFlight = true;
          uia
            .takeover({ mode: "probe" })
            .then((probe) => {
              if (!probe || !probe.ok || !(isBusy || brainTaskActive || injectingNow)) return;
              const hookCheck = takeoverDetector.evaluate({
                agentActive: true,
                nativeProbe: probe,
                currentCursor: pt,
                lastAgentCursor: typeof win32.getLastAgentCursor === "function" ? win32.getLastAgentCursor() : null,
              });
              if (hookCheck.takeover) {
                aiCursorActiveUntil = 0;
                triggerHardStop("human_takeover");
                sendOverlay({ kind: "human_override", detail: hookCheck.detail });
              }
            })
            .catch(() => {})
            .finally(() => {
              takeoverProbeInFlight = false;
            });
        }

        const check = takeoverDetector.evaluate({
          agentActive: true,
          userKeyDown: win32.isAnyUserKeyDown(),
          userModifierDown: typeof win32.isAnyUserModifierDown === "function" ? win32.isAnyUserModifierDown() : false,
          anyMouseButtonDown: typeof win32.isAnyMouseButtonDown === "function" ? win32.isAnyMouseButtonDown() : false,
          agentMouseDown: typeof win32.isAgentMouseDown === "function" ? win32.isAgentMouseDown() : false,
          currentCursor: pt,
          lastAgentCursor: typeof win32.getLastAgentCursor === "function" ? win32.getLastAgentCursor() : null,
        });
        if (check.takeover) {
          aiCursorActiveUntil = 0;
          triggerHardStop("human_takeover");
          sendOverlay({ kind: "human_override", detail: check.detail });
          if (pt) lastPolledMouse = pt;
          return;
        }
      } else {
        takeoverDetector.arm(pt);
      }

      // Instant Skyfall human-mouse-override fade when user moves physical mouse while AI cursor is visible
      if (!isBusy && aiCursorActiveUntil > Date.now() && pt) {
        if (lastPolledMouse) {
          const moved = Math.hypot(pt.x - lastPolledMouse.x, pt.y - lastPolledMouse.y);
          if (moved > 28) {
            aiCursorActiveUntil = 0;
            sendOverlay({ kind: "human_override", detail: "Mouse moved" });
          }
        }
      }
      if (pt) lastPolledMouse = pt;
    } catch {}
  }, 40);
}

async function refreshUiaSnapshot() {
  if (!uia) return null;
  if (!snapshotCache) return refreshUiaSnapshotRaw();
  return snapshotCache.refresh();
}

/**
 * Return a provably-valid warm snapshot instantly (same foreground window, younger than maxAgeMs,
 * taken after the last Skyfall action), otherwise perform exactly one coalesced native walk.
 */
async function getUiaSnapshotFast(maxAgeMs = 250) {
  if (!uia) return { snapshot: null, cached: false };
  if (!snapshotCache) return { snapshot: await refreshUiaSnapshotRaw(), cached: false };
  return snapshotCache.get({ maxAgeMs });
}

async function refreshUiaSnapshotRaw() {
  if (!uia) return null;
  try {
    const cfg = store.getAll();
    const targetPid = cfg.captureMode === "app" && cfg.targetApp && cfg.targetApp.pid ? Number(cfg.targetApp.pid) : 0;
    const foreground = foregroundPrivacy(cfg);
    const snap = foreground.shielded
      ? { ok: true, elements: [], passwordRects: [], hwnd: 0 }
      : await uia.snapshot({ selfPid: process.pid, targetPid, maxElements: 96 });
    if (snap && snap.ok) {
      autoPrivacyShieldState = foreground.shielded ? foreground : windowPrivacy(snap);
      privacyShieldState = getEffectiveShieldState();
      if (privacyShieldState.shielded) {
        snap.elements = [];
        snap.windowTitle = "";
        if (perceptionEngine) perceptionEngine.stopSession();
        if (win32 && typeof win32.heldNames === "function" && win32.heldNames().length > 0) {
          try {
            win32.releaseAll();
          } catch {}
        }
      }
      lastUiaSnapshot = snap;
      activeDisplay = resolveCurrentDisplay();

      if (executor) {
        executor.setContext({
          elements: snap.elements || [],
          windowId: snap.windowId || "",
          passwordRects: snap.passwordRects || [],
        });
      }
      sendBar({
        type: "uia.update",
        appName: snap.appName || "",
        windowTitle: snap.windowTitle || "",
        elementCount: (snap.elements || []).length,
        passwordRects: snap.passwordRects || [],
        privateFrame: cfg.captureMode === "app" ? snap.frame : null,
        shield: privacyShieldState,
        activeDisplay,
      });
      if (numbersVisible) {
        sendOverlay({ kind: "numbers", elements: (snap.elements || []).slice(0, 48) });
      }
      syncShieldToBrain(snap);
      return snap;
    }
  } catch {}
  return null;
}

function recordAndPushMetric(entry) {
  const rec = metrics.record({ ...entry, isLocalModel: Boolean(sessionIsLocal) });
  sendBar({ type: "metrics.update", metrics: metrics.snapshot() });
  if (rec && rec.receipt && !/^(?:clear|demo|showcase|skyfall preview)/i.test(String(entry.action || ""))) {
    sendOverlay({
      kind: "receipt",
      text: rec.receipt,
      ok: Boolean(entry.ok !== false),
      warn: Boolean(entry.turboIntent),
    });
  }
}

async function runShowcaseDemo() {
  const t0 = Date.now();
  const snap = (await refreshUiaSnapshot()) || lastUiaSnapshot;
  const elems = (snap && snap.elements) || [];
  const d = activeDisplay || getNormalizedDisplays()[0];
  const sample = elems[Math.min(2, elems.length - 1)] || {
    n: 1,
    title: "Active Control",
    x: d.originX + Math.round(d.screenWidth * 0.38),
    y: d.originY + Math.round(d.screenHeight * 0.3),
    w: 180,
    h: 48,
    cx: d.originX + Math.round(d.screenWidth * 0.38) + 90,
    cy: d.originY + Math.round(d.screenHeight * 0.3) + 24,
  };

  sendBar({ type: "say", text: "Skyfall Preview: ambient edge glow, glass cursor, frosted annotations, and background UIA." });
  sendOverlay({ kind: "ambient", state: "working", label: "Skyfall · Active", detail: "Previewing visual layer", ttlMs: 4800 });
  sendOverlay({ kind: "cursor", state: "working", x: sample.cx - 240, y: sample.cy + 150, label: "Gliding to target…" });
  await new Promise((r) => setTimeout(r, 420));
  sendOverlay({ kind: "cursor", state: "guide", x: sample.cx, y: sample.cy, ripple: true, label: `Found "${sample.title || "Control"}"` });
  sendOverlay({
    kind: "spotlight",
    rect: { x: sample.x, y: sample.y, w: sample.w, h: sample.h },
    label: `Skyfall Guide: "${sample.title || "Target"}" — click hands-free or move your mouse anytime to take over.`,
    ttlMs: 4200,
  });
  sendOverlay({
    kind: "draw",
    op: "arrow",
    x1: sample.cx - 180,
    y1: sample.cy + 125,
    x2: sample.cx - 18,
    y2: sample.cy + 16,
    color: "cyan",
    ttlMs: 4200,
  });
  if (elems.length) {
    sendOverlay({ kind: "numbers", elements: elems.slice(0, 20) });
    setTimeout(() => {
      if (!numbersVisible) sendOverlay({ kind: "numbers", elements: [] });
    }, 4200);
  }
  setTimeout(() => {
    sendOverlay({ kind: "cursor", state: "done", label: "Ready" });
  }, 4250);
  recordAndPushMetric({ lane: "L0", action: "skyfall preview", ok: true, elapsedMs: Date.now() - t0, detail: "Edge glow + glass cursor + spotlight" });
  return { ok: true };
}

/**
 * Master 5-Lane Dispatch Pipeline:
 * Workflows -> L0 Instant -> L1 Fuzzy UIA -> L2 Live Browser CDP -> L3 Confirmed Shell -> L4 Vision Brain
 */
function commandFeedback(command, res, elapsedMs, { fromWorkflow, isBatchChild, mode, route } = {}) {
  if (!res) return res;
  const lane = res.lane || route?.lane || "L0";
  const steps = Array.isArray(res.results) ? res.results : null;
  const pending = lane === "L4" && res.ok;
  const receipt = formatReceipt({ lane, elapsedMs, pending });
  const result = { ...res, elapsedMs, receipt };
  if (!workflows || fromWorkflow || isBatchChild || mode === "dry-run" || mode === "guide" ||
      route?.kind === "save_shortcut") return result;
  const repeatable = (r) => r.ok && !r.workflow && ["L0", "L1", "L2"].includes(r.lane);
  const ok = repeatable({ ...res, lane }) && (!steps || steps.every(repeatable)) &&
    route?.kind !== "run_mode" && route?.kind !== "app_update" && !route?.kind?.startsWith("followup_");
  const task = steps ? steps.map((r) => r.command) : command;
  workflows.noteCompletedCommand(task, { ok, lane });
  const tip = ok && workflows.getSaveSuggestion(task);
  if (tip) {
    result.suggestSave = tip;
    result.reply = [res.reply, tip].filter(Boolean).join("\n");
    sendBar({ type: "say", text: tip });
  }
  return result;
}

function hasActiveSkyfallWork() {
  const q = appTaskQueue ? appTaskQueue.status() : { activeCount: 0, queuedCount: 0 };
  return Boolean(
    isBusy ||
      brainTaskActive ||
      cancellationController.hasActiveTokens() ||
      operationTracker.hasActiveOperations() ||
      q.activeCount > 0 ||
      q.queuedCount > 0
  );
}

async function dispatchUserCommand(rawText, opts = {}) {
  const startedAt = Date.now();
  const route = classifyCommand(rawText);
  const mode = activeMode;
  let normalizedOpts = opts || {};
  if (normalizedOpts.expectedDestination && typeof normalizedOpts.expectedDestination === "object") {
    normalizedOpts = {
      ...normalizedOpts,
      expectedDestination: {
        ...normalizedOpts.expectedDestination,
        windowId: cleanSuppliedWindowId(
          normalizedOpts.expectedDestination.windowId,
          normalizedOpts.expectedDestination.hwnd
        ),
      },
    };
  }
  const inheritedToken = getActiveOperationToken(normalizedOpts.token || null);
  const isStopCmd = Boolean(route && route.kind === "correction_stop");
  const ownToken =
    !inheritedToken && !isStopCmd
      ? cancellationController.createOperationToken({
          operationId: normalizedOpts.operationId || null,
          source: "dispatch_user_command",
        })
      : null;
  const opToken = inheritedToken || ownToken;
  const ownerId = getActiveOperationOwnerId(
    normalizedOpts.ownerId || normalizedOpts.operationId || (opToken ? opToken.id : null)
  );
  const invokeCore = () =>
    dispatchUserCommandCore(rawText, {
      ...normalizedOpts,
      route,
      token: opToken,
      ownerId,
    });
  try {
    const res = opToken
      ? await operationContextStore.run({ token: opToken, ownerId }, invokeCore)
      : await invokeCore();
    return commandFeedback(rawText, res, Date.now() - startedAt, { ...normalizedOpts, mode, route });
  } finally {
    if (ownToken) ownToken.unregister();
    if (!isReadOnlyRoute(route) && snapshotCache) {
      snapshotCache.noteMutation();
      snapshotCache.schedulePrewarm(() => !isQuitting && !manualShieldPaused);
    }
  }
}

async function dispatchUserCommandCore(rawText, { fromWorkflow = false, isBatchChild = false, route, onBrainStart, expectedDestination = null, token = null, ownerId = null } = {}) {
  const clean = String(rawText || "").trim();
  if (!clean) return { ok: false };
  const t0 = Date.now();
  const cfg = store.getAll();
  const opToken = getActiveOperationToken(token);
  const opOwnerId = getActiveOperationOwnerId(ownerId || (opToken ? opToken.id : null));
  if (opToken && opToken.cancelled && !(route && (route.kind === "correction_stop" || isReleaseOnly(route)))) {
    return { ok: false, cancelled: true, lane: (route && route.lane) || "L0", error: "cancelled" };
  }

  // Compound command automatic decomposition & sequential/parallel fan-out
  if (!fromWorkflow && !isBatchChild) {
    const decomposed = decomposeCompoundInstruction(clean, { classify: classifyCommand, status: "final" });
    if (decomposed.isCompound) {
      const parts = decomposed.clauses.map((c) => c.text).filter(Boolean);
      const batchRes = await runParallelBatch(parts, {
        classify: classifyCommand,
        executeOne: async (cmd, stepOpts = {}) => {
          const stepToken = (stepOpts && stepOpts.token) || opToken;
          if (stepToken && stepToken.cancelled) {
            return { ok: false, cancelled: true, error: "cancelled" };
          }
          // If a sequential chain just opened or switched to an app before typing/clicking, allow brief focus settle.
          if (stepOpts && stepOpts.sequentialStep) {
            const subRoute = classifyCommand(cmd);
            if (subRoute && (subRoute.kind === "type_text" || subRoute.kind === "chord" || subRoute.kind === "uia_click_named")) {
              await new Promise((r) => setTimeout(r, 60));
              if (stepToken && stepToken.cancelled) {
                return { ok: false, cancelled: true, error: "cancelled" };
              }
              await refreshUiaSnapshot().catch(() => null);
            }
          }
          return dispatchUserCommand(cmd, {
            isBatchChild: true,
            expectedDestination,
            token: stepToken,
            ownerId: opOwnerId,
          });
        },
        taskQueue: appTaskQueue,
        activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
        forceSequential: decomposed.hasSequentialDependency,
        token: opToken,
        operationId: opOwnerId,
      });
      sendBar({ type: "say", text: batchRes.reply });
      recordAndPushMetric({
        lane: "L0",
        action: clean,
        ok: batchRes.ok || batchRes.partialOk,
        elapsedMs: batchRes.elapsedMs,
        detail: `${batchRes.succeeded}/${batchRes.total} (${batchRes.parallelCount} parallel)`,
      });
      if (followUpMemory) {
        followUpMemory.record({
          command: clean,
          lane: "L0",
          kind: "batch",
          ok: Boolean(batchRes.ok || batchRes.partialOk),
          reply: batchRes.reply,
          appName: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
          windowTitle: (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
          hwnd: (lastUiaSnapshot && lastUiaSnapshot.hwnd) || 0,
        });
      }
      return { ...batchRes, lane: "L0" };
    }
  }

  if (!fromWorkflow && workflows && workflows.recording) {
    workflows.recordStep(clean);
  }

  // 0) Saved Parameterized Workflow Replay (zero tokens!)
  if (!fromWorkflow && workflows) {
    const wfMatch = workflows.match(clean);
    if (wfMatch) {
      let currentBinding = expectedDestination || null;
      const wfNeedsBinding = wfMatch.resolvedSteps.some((step) => routeRequiresTargetBinding(classifyCommand(step)));
      if (wfNeedsBinding && !currentBinding) {
        const freshWf = await readFreshDestinationEvidence();
        if (!freshWf.ok) {
          return {
            ok: false,
            lane: "L0",
            error: freshWf.error || "missing_destination_evidence",
            reply: freshWf.reply || "Active target window could not be verified before running workflow.",
            targetedWindow: null,
          };
        }
        const capWf = captureDestinationBinding(freshWf.observation || freshWf);
        currentBinding = capWf ? { ...capWf, autoForegroundBinding: true } : null;
        if (!currentBinding) {
          return {
            ok: false,
            lane: "L0",
            error: "missing_destination_evidence",
            reply: "Could not bind to the active target window before running workflow.",
            targetedWindow: null,
          };
        }
      }
      sendBar({ type: "say", text: `Running shortcut "${wfMatch.workflow.name}" (${wfMatch.resolvedSteps.length} step${wfMatch.resolvedSteps.length === 1 ? "" : "s"})…` });
      let lastTargetedWindow = null;
      for (const step of wfMatch.resolvedSteps) {
        if (isCurrentOperationCancelled(opToken)) {
          return {
            ok: false,
            cancelled: true,
            lane: "L0",
            error: "cancelled",
            targetedWindow: null,
          };
        }
        const stepRoute = classifyCommand(step);
        const stepIsSpatial = Boolean(
          stepRoute && (stepRoute.kind === "monitor_window_move" || (stepRoute.kind === "spatial_window" && isSpatialMutation(stepRoute)))
        );
        if (routeRequiresTargetBinding(stepRoute)) {
          if (!currentBinding) {
            return {
              ok: false,
              lane: "L0",
              error: "missing_destination_evidence",
              reply: "No verified target binding for workflow step.",
              targetedWindow: null,
            };
          }
          const stepCheck = currentBinding.spatialBoundTarget
            ? await revalidateBoundWindowTarget(currentBinding, { route: stepRoute })
            : await authorizeBoundDestination(currentBinding, {
                routeKind: (stepRoute && stepRoute.kind) || "workflow_step",
              });
          if (!stepCheck.ok) {
            return {
              ok: false,
              lane: "L0",
              error: stepCheck.error || "destination_changed",
              reply: stepCheck.reply || "Target window changed during workflow replay.",
              targetedWindow: null,
            };
          }
        }
        const forwardedBinding =
          stepIsSpatial && currentBinding && currentBinding.autoForegroundBinding && !currentBinding.explicitCallerTarget
            ? { arrivalForegroundHwnd: Number(currentBinding.hwnd || 0), autoForegroundBinding: true }
            : currentBinding;
        const r = await dispatchUserCommand(step, {
          fromWorkflow: true,
          expectedDestination: forwardedBinding,
          token: opToken,
          ownerId: opOwnerId,
        });
        if (!r || !r.ok) {
          let cleanup = null;
          if (win32 && typeof win32.heldNames === "function" && win32.heldNames().length > 0) {
            try {
              const rel = win32.releaseAll();
              cleanup = (rel && rel.cleanup) || null;
            } catch {}
          }
          return {
            ...(r || { ok: false, lane: "L0", error: "workflow_step_failed" }),
            ...(cleanup ? { cleanup, releaseFailed: cleanup.ok === false } : {}),
            targetedWindow: (r && r.targetedWindow) || null,
          };
        }
        if (r.targetedWindow) lastTargetedWindow = r.targetedWindow;
        if (isDestinationEstablishing(stepRoute)) {
          const postFresh = await readFreshDestinationEvidence().catch(() => null);
          currentBinding = postFresh && postFresh.ok
            ? captureDestinationBinding(postFresh.observation || postFresh)
            : null;
          if (currentBinding) lastTargetedWindow = formatTargetedWindow(currentBinding) || lastTargetedWindow;
        }
      }
      return {
        ok: true,
        lane: "L0",
        workflow: wfMatch.workflow.name,
        hwnd: lastTargetedWindow ? lastTargetedWindow.hwnd : 0,
        pid: lastTargetedWindow ? lastTargetedWindow.pid : 0,
        appName: lastTargetedWindow ? lastTargetedWindow.appName : "",
        windowTitle: lastTargetedWindow ? lastTargetedWindow.windowTitle : "",
        targetedWindow: lastTargetedWindow,
      };
    }
  }

  // Fail-closed when user paused desktop actions via Privacy Shield (except read-only tab/memory list and emergency release/stop).
  if (
    manualShieldPaused &&
    !(route && (route.kind === "browser_tabs_list" || route.kind === "followup_list" || route.kind === "correction_stop" || isReleaseOnly(route)))
  ) {
    const msg = "Skyfall is paused by Privacy Shield. Resume Privacy Shield to run desktop actions.";
    sendBar({ type: "say", text: msg });
    return { ok: false, lane: (route && route.lane) || "L0", error: "privacy_shield_paused" };
  }

  // ---------- Lane 0: Instant Local Execution (~1-15ms, $0) ----------
  if (route && route.lane === "L0") {
    if (route.kind === "save_shortcut") {
      const res = fromWorkflow || isBatchChild || activeMode === "guide" || activeMode === "dry-run"
        ? { ok: false, reply: "Save the shortcut directly in a live session." }
        : classifyCommand(route.name)
          ? { ok: false, reply: "That name is already a command. Choose another word." }
          : workflows.saveSuggestedShortcut(route.name);
      sendBar({ type: "say", text: res.reply });
      recordAndPushMetric({ lane: "L0", action: clean, ok: res.ok, elapsedMs: Date.now() - t0, detail: res.reply });
      return { ...res, lane: "L0" };
    }
    if (route.kind === "showcase_demo") return runShowcaseDemo();

    // Live Corrections & Redirection (Phase 17 Upgrade 10)
    if (route.kind === "correction_stop") {
      const qBefore = appTaskQueue ? appTaskQueue.status() : { queuedCount: 0, activeCount: 0 };
      const wasActive = hasActiveSkyfallWork();
      const released = wasActive ? triggerHardStop("voice-correction") : [];
      const lastEntry = followUpMemory ? followUpMemory.latestActionable({ maxAgeMs: 12000 }) : null;
      const msg =
        route.scope === "typing" && wasActive
          ? `Stopped typing immediately${qBefore.queuedCount ? ` and cancelled ${qBefore.queuedCount} queued step(s)` : ""}.`
          : wasActive
            ? `Stopped active task and cancelled ${qBefore.queuedCount} queued command(s).`
            : lastEntry && lastEntry.reversibility === "irreversible"
              ? `Nothing pending to cancel — "${lastEntry.command}" already finished.`
              : "Nothing is running right now.";
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: "correction_stop" });
      return {
        ok: true,
        stopped: true,
        lane: "L0",
        cancelledPending: qBefore.queuedCount,
        interruptedActive: wasActive,
        releasedKeys: released,
        lastCompletedStatus: lastEntry ? lastEntry.reversibility : "none",
        reply: msg,
      };
    }

    if (route.kind === "correction_undo") {
      const undoRes = await executeLiveUndo();
      sendBar({ type: "say", text: undoRes.reply });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(undoRes.ok), elapsedMs: Date.now() - t0, detail: undoRes.status });
      return { ...undoRes, lane: "L0" };
    }

    if (route.kind === "correction_replace") {
      const qBefore = appTaskQueue ? appTaskQueue.status() : { queuedCount: 0 };
      const cancelledPending = appTaskQueue ? appTaskQueue.cancelQueued() : 0;
      if (hasActiveSkyfallWork()) {
        triggerHardStop("voice-redirection");
      }
      const repRes = await dispatchUserCommand(route.replacementCommand, { fromWorkflow: true, expectedDestination });
      const prefix = cancelledPending > 0 ? `Cancelled ${cancelledPending} pending step(s) and ran replacement: ` : "";
      const msg = `${prefix}${(repRes && repRes.reply) || route.replacementCommand}`;
      sendBar({ type: "say", text: msg });
      return {
        ...(repRes || { ok: false }),
        lane: (repRes && repRes.lane) || "L0",
        redirected: true,
        cancelledPending: Math.max(cancelledPending, qBefore.queuedCount),
        replacementCommand: route.replacementCommand,
        reply: msg,
      };
    }

    // Power-ups: Turbo/YOLO modes, Desktop & Downloads cleaner, coach controls, screen notes (0 tokens)
    if (
      route.kind === "run_mode" ||
      route.kind === "app_update" ||
      route.kind === "organize_folder" ||
      route.kind === "organize_undo" ||
      route.kind === "coach_control" ||
      route.kind === "notes_clear"
    ) {
      let res;
      if (route.kind === "run_mode") {
        const action = route.on === null ? "status" : `${route.mode}_${route.on ? "on" : "off"}`;
        res = await handleBridgeModes({ action, minutes: route.minutes });
      } else if (route.kind === "app_update") {
        res = await handleAppUpdate(route.action, { live: activeMode !== "guide" && activeMode !== "dry-run" });
      } else if (route.kind === "organize_folder") {
        res = await handleBridgeOrganize({ action: route.preview ? "preview" : "clean", target: route.target });
      } else if (route.kind === "organize_undo") {
        res = await handleBridgeOrganize({ action: "undo", target: route.target });
      } else if (route.kind === "coach_control") {
        res = await handleBridgeCoach({ action: route.action });
      } else {
        res = await handleBridgeCoach({ action: "notes_clear" });
      }
      const msg = (res && (res.reply || res.error)) || "Done";
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: route.kind });
      return { ...(res || { ok: false }), lane: "L0" };
    }

    // 8-Step Short-Term Follow-Up Memory (RAM-only)
    if (route.kind === "followup_list") {
      const recent = followUpMemory ? followUpMemory.list({ newestFirst: true }) : [];
      const msg = recent.length
        ? `Recent ${recent.length} task${recent.length === 1 ? "" : "s"}: ${recent
            .map((e, i) => `${i + 1}. "${e.command}" (${e.appName || e.lane}${e.ok ? "" : ", failed"})`)
            .join(" · ")}`
        : "No recent commands in short-term memory yet.";
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `${recent.length} recent` });
      return { ok: true, lane: "L0", entries: recent, count: recent.length };
    }

    if (route.kind === "followup_repeat") {
      const last = followUpMemory ? followUpMemory.latest() : null;
      if (!last || !last.replayCommand) {
        const msg = last && !last.replayCommand
          ? "Refused to automatically replay a redacted text or sensitive command — please state it explicitly."
          : "Nothing in short-term memory to repeat yet.";
        sendBar({ type: "say", text: msg });
        return { ok: false, lane: "L0", error: last ? "sensitive_replay_blocked" : "no_recent_task", reply: msg, targetedWindow: null };
      }
      const replayRoute = classifyCommand(last.replayCommand);
      let repeatBinding = expectedDestination || null;
      if (routeRequiresTargetBinding(replayRoute)) {
        if (!repeatBinding) {
          const freshRep = await readFreshDestinationEvidence();
          if (!freshRep.ok) {
            return {
              ok: false,
              lane: "L0",
              error: freshRep.error || "missing_destination_evidence",
              reply: freshRep.reply || "Active target window could not be verified before repeating.",
              targetedWindow: null,
            };
          }
          repeatBinding = captureDestinationBinding(freshRep.observation || freshRep);
        } else {
          const checkRep = await authorizeBoundDestination(repeatBinding, {
            routeKind: (replayRoute && replayRoute.kind) || "followup_repeat",
          });
          if (!checkRep.ok) {
            return {
              ok: false,
              lane: "L0",
              error: checkRep.error || "destination_changed",
              reply: checkRep.reply || "Target window changed before repeating.",
              targetedWindow: null,
            };
          }
        }
      }
      return dispatchUserCommand(last.replayCommand, { fromWorkflow: true, expectedDestination: repeatBinding });
    }

    if (route.kind === "route_antigravity_voice") {
      const voiceRes = await routeVoiceToAntigravityApp({
        selfPid: process.pid,
        focusApp: uia ? (opts) => uia.focusApp(opts) : null,
        openExternal: shell && typeof shell.openExternal === "function" ? (u) => shell.openExternal(u) : null,
      });
      sendBar({ type: "say", text: voiceRes.message });
      recordAndPushMetric({
        lane: "L0",
        action: clean,
        ok: Boolean(voiceRes.ok),
        elapsedMs: Date.now() - t0,
        detail: "Antigravity Desktop App",
      });
      return {
        ...voiceRes,
        lane: "L0",
        reply: voiceRes.message,
      };
    }

    if (route.kind === "followup_return" || route.kind === "followup_check") {
      const fgHwnd = (lastUiaSnapshot && lastUiaSnapshot.hwnd) || 0;
      const entry = followUpMemory
        ? followUpMemory.findForReturn(route.query || "", { excludeHwnd: route.kind === "followup_return" ? fgHwnd : 0 })
        : null;
      if (!entry) {
        const msg = route.query
          ? `Couldn't find "${route.query}" in your last 8 tasks.`
          : "No previous window in short-term memory to return to yet.";
        sendBar({ type: "say", text: msg });
        return { ok: false, lane: "L0", error: "no_recent_window" };
      }
      let focusRes = entry.hwnd ? await uia.focusApp({ hwnd: entry.hwnd, selfPid: process.pid }) : { ok: false };
      if (!focusRes.ok && entry.appName) {
        focusRes = await uia.focusApp({ query: entry.appName, selfPid: process.pid });
      }
      if (!focusRes.ok) {
        const msg = `Couldn't return to ${entry.appName || entry.windowTitle || "that window"} — it may have been closed.`;
        sendBar({ type: "say", text: msg });
        return { ok: false, lane: "L0", error: "window_closed", entry };
      }
      if (route.kind === "followup_check") {
        await new Promise((r) => setTimeout(r, 80));
        const snap = await refreshUiaSnapshot().catch(() => null);
        const liveTitle = (snap && snap.windowTitle) || focusRes.title || entry.windowTitle;
        const sample = ((snap && snap.elements) || [])
          .map((e) => e.title)
          .filter(Boolean)
          .slice(0, 6)
          .join(" · ");
        const msg = `Checked ${focusRes.appName} ("${liveTitle}")${sample ? ` — visible: ${sample}` : ""}.`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: liveTitle });
        return { ok: true, lane: "L0", entry, appName: focusRes.appName, windowTitle: liveTitle, hwnd: focusRes.hwnd };
      }
      const msg = `Returned to ${focusRes.appName} (${focusRes.title})`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: msg });
      return { ok: true, lane: "L0", entry, appName: focusRes.appName, windowTitle: focusRes.title, hwnd: focusRes.hwnd };
    }

    if (route.kind === "followup_other") {
      const alt = followUpMemory ? followUpMemory.nextAlternative() : null;
      if (!alt || !alt.candidate) {
        const msg = "No alternate match is available for your last command.";
        sendBar({ type: "say", text: msg });
        return { ok: false, lane: "L0", error: "no_alternative" };
      }
      const cand = alt.candidate;
      if (cand.kind === "window") {
        if (activeMode === "guide" || activeMode === "dry-run") {
          const msg = `Preview: would ${cand.action || "focus"} ${cand.appName} (${cand.title}) [${alt.index + 1}/${alt.total}]`;
          sendBar({ type: "say", text: msg });
          return { ok: true, lane: "L0", candidate: cand };
        }
        let actRes;
        if (cand.action === "close") actRes = await uia.closeWindow({ hwnd: cand.hwnd, selfPid: process.pid });
        else if (cand.action === "minimize") actRes = await uia.minimizeWindow({ hwnd: cand.hwnd, selfPid: process.pid });
        else if (cand.action === "maximize") actRes = await uia.maximizeWindow({ hwnd: cand.hwnd, selfPid: process.pid });
        else if (cand.action === "restore" && typeof uia.restoreWindow === "function") {
          actRes = await uia.restoreWindow({ hwnd: cand.hwnd, selfPid: process.pid });
        } else actRes = await uia.focusApp({ hwnd: cand.hwnd, selfPid: process.pid });
        let altOk = Boolean(actRes && actRes.ok);
        let altErr = altOk ? undefined : (actRes && actRes.error) || "not found";
        if (altOk && (cand.action === "close" || cand.action === "minimize" || cand.action === "maximize" || cand.action === "restore")) {
          const altPost = await verifyWindowPostcondition({
            action: cand.action,
            target: cand,
            uia,
            selfPid: process.pid,
          });
          altOk = altPost.ok;
          if (!altOk) altErr = altPost.error;
        }
        const verb = cand.action === "close" ? "Closed" : cand.action === "minimize" ? "Minimized" : cand.action === "maximize" ? "Maximized" : cand.action === "restore" ? "Restored" : "Switched to";
        const msg = altOk
          ? `${verb} alternate window ${cand.appName} (${cand.title}) [${alt.index + 1}/${alt.total}]`
          : `Couldn't ${cand.action || "switch to"} alternate window: ${altErr}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: altOk, elapsedMs: Date.now() - t0, detail: msg });
        return { ok: altOk, lane: "L0", ...(altErr ? { error: altErr } : {}), candidate: cand, index: alt.index, total: alt.total };
      }
      if (cand.kind === "uia") {
        if (activeMode === "guide" || activeMode === "dry-run") {
          sendOverlay({ kind: "cursor", state: "working", x: cand.cx, y: cand.cy, ripple: true, label: `Alt: "${cand.title}"` });
          const msg = `Highlighted alternate "${cand.title}" [${alt.index + 1}/${alt.total}]`;
          sendBar({ type: "say", text: msg });
          return { ok: true, lane: "L1", candidate: cand };
        }
        if (isRiskyControlName(cand.title) && cfg.confirmations !== false) {
          const ok = await requestLocalApproval({
            summary: `Click alternate "${cand.title}" (${cand.role || "control"})`,
            appLabel: (alt.entry && alt.entry.appName) || "Active App",
          });
          if (!ok) {
            sendBar({ type: "say", text: `Cancelled clicking "${cand.title}".` });
            return { ok: false, lane: "L1", error: "denied" };
          }
        }
        const res = await executor.executeOne({ cmd_id: `alt_${Date.now()}`, line: `press #${cand.n}` }, activeMode);
        const msg = res.ok
          ? `Clicked alternate "${cand.title}" [${alt.index + 1}/${alt.total}] (${Date.now() - t0} ms)`
          : `Couldn't click alternate "${cand.title}": ${res.error}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L1", action: clean, ok: res.ok, elapsedMs: Date.now() - t0, detail: cand.title });
        return { ok: res.ok, lane: "L1", candidate: cand, index: alt.index, total: alt.total };
      }
      return { ok: false, lane: "L0", error: "unsupported_alternative" };
    }

    // Multi-Monitor Window Move & Focus ("move Chrome to monitor 2", "switch to the window on monitor 2")
    if (route.kind === "monitor_window_move" || route.kind === "monitor_window_focus") {
      const winsRes = uia ? await uia.windows({ selfPid: process.pid }) : { ok: false, windows: [] };
      const allDisplays = getNormalizedDisplays();
      if (route.kind === "monitor_window_focus") {
        const onDisp = listWindowsOnDisplay((winsRes && winsRes.windows) || [], allDisplays, route.monitorQuery);
        if (!onDisp.ok || !onDisp.windows.length) {
          const msg = !onDisp.ok
            ? `Couldn't find display "${route.monitorQuery}".`
            : `No open window found on ${onDisp.display.label}.`;
          sendBar({ type: "say", text: msg });
          recordAndPushMetric({ lane: "L0", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: msg });
          return { ok: false, lane: "L0", error: onDisp.error || "no_window_on_display", reply: msg };
        }
        const target = onDisp.windows[0];
        if (activeMode === "guide" || activeMode === "dry-run") {
          sendOverlay({ kind: "spotlight", rect: target.rect, label: `Focus: ${target.appName}` });
          const msg = `Preview: would focus ${target.appName} on ${onDisp.display.label}`;
          sendBar({ type: "say", text: msg });
          return { ok: true, lane: "L0", target, display: onDisp.display, reply: msg };
        }
        const focusRes = await uia.focusApp({ hwnd: target.hwnd, selfPid: process.pid });
        const msg = focusRes && focusRes.ok
          ? `Switched to ${target.appName} on ${onDisp.display.label}`
          : `Couldn't focus ${target.appName} on ${onDisp.display.label}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(focusRes && focusRes.ok), elapsedMs: Date.now() - t0, detail: msg });
        return { ok: Boolean(focusRes && focusRes.ok), lane: "L0", target, display: onDisp.display, reply: msg };
      }

      const plan = resolveMonitorWindowMove((winsRes && winsRes.windows) || [], allDisplays, {
        windowQuery: route.windowQuery,
        monitorQuery: route.monitorQuery,
        foregroundHwnd: (winsRes && winsRes.foregroundHwnd) || 0,
      });
      if (!plan.ok) {
        const msg = plan.error && plan.error.startsWith("display_not_found")
          ? `Couldn't find display "${route.monitorQuery}".`
          : `Couldn't find window "${route.windowQuery}" to move.`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: plan.error });
        return { ok: false, lane: "L0", error: plan.error, reply: msg };
      }
      if (activeMode === "guide" || activeMode === "dry-run") {
        sendOverlay({ kind: "spotlight", rect: plan.destRect, label: `Move ${plan.window.appName} here` });
        const msg = `Preview: would move ${plan.window.appName} to ${plan.targetDisplay.label}`;
        sendBar({ type: "say", text: msg });
        return { ok: true, lane: "L0", plan, reply: msg };
      }
      if (expectedDestination && !expectedDestination.autoForegroundBinding) {
        if (expectedDestination.hwnd && Number(plan.window.hwnd) !== Number(expectedDestination.hwnd)) {
          return {
            ok: false,
            lane: "L0",
            error: "destination_window_mismatch",
            reply: "Monitor move target conflicts with the authorized window.",
            targetedWindow: null,
          };
        }
        if (expectedDestination.pid && Number(plan.window.pid || 0) && Number(plan.window.pid) !== Number(expectedDestination.pid)) {
          return {
            ok: false,
            lane: "L0",
            error: "destination_pid_mismatch",
            reply: "Monitor move target PID conflicts with the authorized window.",
            targetedWindow: null,
          };
        }
      }
      const moveBinding =
        expectedDestination && expectedDestination.spatialBoundTarget
          ? expectedDestination
          : {
              hwnd: Number(plan.window.hwnd || 0),
              pid: Number(plan.window.pid || 0),
              appName: String(plan.window.appName || ""),
              spatialBoundTarget: true,
              arrivalForegroundHwnd:
                (expectedDestination && expectedDestination.arrivalForegroundHwnd) ||
                Number((winsRes && winsRes.foregroundHwnd) || 0),
            };
      const preMoveCheck = await revalidateBoundWindowTarget(moveBinding, { route });
      if (!preMoveCheck.ok) {
        return {
          ok: false,
          lane: "L0",
          error: preMoveCheck.error || "missing_destination_evidence",
          reply: preMoveCheck.reply || "Target window changed or disappeared before moving.",
          targetedWindow: null,
        };
      }
      const liveMoveWin = preMoveCheck.window;
      const mv = await uia.moveWindow({ hwnd: liveMoveWin.hwnd, ...plan.destRect, activate: true });
      if (perceptionEngine) perceptionEngine.notifyActionVerification({ includeVisualGrid: false });
      let moveOk = Boolean(mv && mv.ok);
      let moveErr = moveOk ? undefined : (mv && mv.error) || "move_window_failed";
      let verifiedRect = (mv && mv.rect) || plan.destRect;
      if (moveOk) {
        const movePost = await verifyWindowPostcondition({
          action: "move_monitor",
          target: liveMoveWin,
          uia,
          selfPid: process.pid,
          destDisplay: plan.targetDisplay,
          destRect: plan.destRect,
        });
        moveOk = movePost.ok;
        if (movePost.rect) verifiedRect = movePost.rect;
        if (!moveOk) moveErr = movePost.error || "monitor_move_unconfirmed";
      }
      const actualMoveTarget = formatTargetedWindow({
        hwnd: liveMoveWin.hwnd,
        pid: liveMoveWin.pid,
        appName: liveMoveWin.appName,
        windowTitle: liveMoveWin.title,
      });
      const msg = moveOk
        ? `Moved ${liveMoveWin.appName} to ${plan.targetDisplay.label}`
        : `Couldn't confirm ${liveMoveWin.appName} moved to ${plan.targetDisplay.label} (${moveErr || "failed"})`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: moveOk, elapsedMs: Date.now() - t0, detail: msg });
      return {
        ok: moveOk,
        lane: "L0",
        ...(moveErr ? { error: moveErr } : {}),
        window: liveMoveWin,
        display: plan.targetDisplay,
        rect: verifiedRect,
        hwnd: moveOk && actualMoveTarget ? actualMoveTarget.hwnd : 0,
        pid: moveOk && actualMoveTarget ? actualMoveTarget.pid : 0,
        appName: moveOk && actualMoveTarget ? actualMoveTarget.appName : "",
        windowTitle: moveOk && actualMoveTarget ? actualMoveTarget.windowTitle : "",
        targetedWindow: moveOk ? actualMoveTarget : null,
        reply: msg,
      };
    }

    // Spatial Window Targeting ("switch to the window on the left", "close the app above Chrome")
    if (route.kind === "spatial_window") {
      const winsRes = uia ? await uia.windows({ selfPid: process.pid }) : { ok: false, windows: [] };
      if (!winsRes || winsRes.ok !== true || !Array.isArray(winsRes.windows)) {
        const msg = "Window list could not be read right now.";
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "verification_unavailable" });
        return { ok: false, lane: "L0", error: "verification_unavailable", reply: msg, targetedWindow: null };
      }
      const resolved = resolveSpatialWindow(winsRes.windows, {
        direction: route.direction,
        anchorQuery: route.anchorQuery,
        foregroundHwnd: (winsRes && winsRes.foregroundHwnd) || 0,
      });
      if (!resolved.ok || !resolved.target) {
        const msg = route.anchorQuery
          ? `Couldn't find an open window ${route.direction} ${route.anchorQuery}.`
          : `Couldn't find an open window ${route.direction}.`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: resolved.error || "no_match" });
        return { ok: false, lane: "L0", error: resolved.error || "no_match", targetedWindow: null };
      }
      const isMutation = isSpatialMutation(route);
      let target = resolved.target;
      if (isMutation && expectedDestination && !expectedDestination.autoForegroundBinding) {
        if (expectedDestination.hwnd && Number(target.hwnd) !== Number(expectedDestination.hwnd)) {
          return {
            ok: false,
            lane: "L0",
            error: "destination_window_mismatch",
            reply: "Spatially resolved window conflicts with the authorized target window.",
            targetedWindow: null,
          };
        }
        if (expectedDestination.pid && Number(target.pid || 0) && Number(target.pid) !== Number(expectedDestination.pid)) {
          return {
            ok: false,
            lane: "L0",
            error: "destination_pid_mismatch",
            reply: "Spatially resolved window PID conflicts with the authorized target window.",
            targetedWindow: null,
          };
        }
      }
      if (activeMode === "guide" || activeMode === "dry-run") {
        const r = target.rect || { x: 0, y: 0, w: 200, h: 120 };
        sendOverlay({ kind: "spotlight", rect: r, label: `${route.action}: ${target.appName}` });
        const msg = `${activeMode === "guide" ? "Guide Me" : "Preview"}: would ${route.action} ${target.appName} (${target.title})`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: msg });
        return { ok: true, lane: "L0", target, candidatesCount: resolved.candidates.length };
      }
      if (isMutation) {
        const spatialBinding =
          expectedDestination && expectedDestination.spatialBoundTarget
            ? expectedDestination
            : {
                hwnd: Number(target.hwnd || 0),
                pid: Number(target.pid || 0),
                appName: String(target.appName || ""),
                spatialBoundTarget: true,
                arrivalForegroundHwnd:
                  (expectedDestination && expectedDestination.arrivalForegroundHwnd) ||
                  Number((winsRes && winsRes.foregroundHwnd) || 0),
                spatialSpec: { direction: route.direction, anchorQuery: route.anchorQuery },
              };
        const preCheck = await revalidateBoundWindowTarget(spatialBinding, { route });
        if (!preCheck.ok) {
          return {
            ok: false,
            lane: "L0",
            error: preCheck.error || "destination_window_mismatch",
            reply: preCheck.reply || "Spatial target window changed before executing action.",
            targetedWindow: null,
          };
        }
        target = preCheck.window;
      }
      const actualTarget = formatTargetedWindow({
        hwnd: target.hwnd,
        pid: target.pid,
        appName: target.appName,
        windowTitle: target.title,
      });
      let actRes;
      if (route.action === "close") {
        actRes = await uia.closeWindow({ hwnd: target.hwnd, selfPid: process.pid });
      } else if (route.action === "minimize") {
        actRes = await uia.minimizeWindow({ hwnd: target.hwnd, selfPid: process.pid });
      } else if (route.action === "maximize") {
        actRes = await uia.maximizeWindow({ hwnd: target.hwnd, selfPid: process.pid });
      } else if (route.action === "restore") {
        actRes = typeof uia.restoreWindow === "function"
          ? await uia.restoreWindow({ hwnd: target.hwnd, selfPid: process.pid })
          : await uia.focusApp({ hwnd: target.hwnd, selfPid: process.pid });
      } else {
        actRes = await uia.focusApp({ hwnd: target.hwnd, selfPid: process.pid });
      }
      let finalOk = Boolean(actRes && actRes.ok);
      let finalError = finalOk ? undefined : (actRes && actRes.error) || `${route.action}_failed`;
      let closeState = !finalOk && route.action === "close" ? "native_action_failed" : undefined;
      if (finalOk && isMutation) {
        const post = await verifyWindowPostcondition({
          action: route.action,
          target,
          uia,
          selfPid: process.pid,
        });
        finalOk = post.ok;
        if (!finalOk) {
          finalError = post.error || `${route.action}_unconfirmed`;
        }
        if (post.closeState) {
          closeState = post.closeState;
        }
      }
      const verb =
        route.action === "close"
          ? "Closed"
          : route.action === "minimize"
            ? "Minimized"
            : route.action === "maximize"
              ? "Maximized"
              : route.action === "restore"
                ? "Restored"
                : "Switched to";
      const msg = finalOk
        ? `${verb} ${target.appName} (${target.title}) (${Date.now() - t0} ms)`
        : finalError === "close_pending_confirmation"
          ? `Asked ${target.appName} to close, but its window is still open (check if it's asking to save changes).`
          : `Couldn't ${route.action} ${target.appName}: ${finalError || "failed"}`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: finalOk, elapsedMs: Date.now() - t0, detail: msg });
      if (followUpMemory && finalOk) {
        followUpMemory.record({
          command: clean,
          lane: "L0",
          kind: "spatial_window",
          ok: true,
          reply: msg,
          appName: target.appName,
          windowTitle: target.title,
          hwnd: target.hwnd,
          target: target.title,
          alternatives: resolved.candidates.map((w) => ({
            kind: "window",
            action: route.action,
            hwnd: w.hwnd,
            appName: w.appName,
            title: w.title,
          })),
        });
      }
      return {
        ok: finalOk,
        lane: "L0",
        ...(finalError ? { error: finalError } : {}),
        ...(closeState ? { closeState } : {}),
        reply: msg,
        target,
        hwnd: finalOk && actualTarget ? actualTarget.hwnd : 0,
        pid: finalOk && actualTarget ? actualTarget.pid : 0,
        appName: finalOk && actualTarget ? actualTarget.appName : "",
        windowTitle: finalOk && actualTarget ? actualTarget.windowTitle : "",
        targetedWindow: finalOk ? actualTarget : null,
        candidatesCount: resolved.candidates.length,
      };
    }

    if (route.kind === "type_text") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        sendBar({ type: "say", text: `${modeWord}: would type ${Array.from(String(route.text || "")).length} character(s)` });
        recordAndPushMetric({ lane: "L0", action: redactActionSummary(clean), ok: true, elapsedMs: Date.now() - t0, detail: `${modeWord}: type` });
        return { ok: true, lane: "L0" };
      }
      const auth = actionAuthorizer.authorize({
        lane: "L0",
        route,
        command: clean,
        mode: activeMode,
        driveConsent: Boolean(cfg.driveConsent),
        confirmationsEnabled: cfg.confirmations !== false,
        readOnlyScope: Boolean(readOnlyScope),
        privacyShielded: getEffectiveShieldState().shielded,
      });
      if (!auth.allowed) {
        sendBar({ type: "say", text: auth.reason });
        return { ok: false, lane: "L0", error: auth.category, reply: auth.reason };
      }
      if (auth.requiresApproval) {
        const approved = await requestLocalApproval({
          summary: `Insert sensitive text (${Array.from(String(route.text || "")).length} characters, redacted) into focused field?`,
          appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
          hardGate: Boolean(auth.hardGate),
        });
        if (!approved) {
          sendBar({ type: "say", text: "Cancelled typing sensitive text." });
          return { ok: false, lane: "L0", error: "denied" };
        }
      }
      const destCtx = expectedDestination || (sessionManager && sessionManager.state ? sessionManager.state.currentContext : null);
      const destCheck = await authorizeBoundDestination(expectedDestination || destCtx, { routeKind: "type_text" });
      if (!destCheck.ok) {
        sendBar({ type: "say", text: destCheck.reply || "Stopped typing because the destination changed." });
        return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      const compRes = await ensureTextComposer().compose({
        mode: "user_supplied",
        text: route.text || "",
        allowSensitive: true,
        chunkSize: 24,
        expectedApp: (expectedDestination && expectedDestination.appName) || destCheck.appName || "",
        expectedHwnd: (expectedDestination && expectedDestination.hwnd) || destCheck.hwnd || 0,
        expectedTabId: expectedDestination && expectedDestination.tabId !== undefined ? expectedDestination.tabId : destCheck.tabId,
        expectedDocumentId: (expectedDestination && expectedDestination.documentId) || destCheck.documentId || "",
        expectedElementId: (expectedDestination && (expectedDestination.runtimeId || expectedDestination.elementId)) || destCheck.runtimeId || destCheck.elementId || "",
        expectedRuntimeId: (expectedDestination && expectedDestination.runtimeId) || destCheck.runtimeId || "",
        token: opToken,
        ownerId: opOwnerId,
        shouldStop: () => isCurrentOperationCancelled(opToken),
      });
      const msg = compRes.ok
        ? `Typed ${compRes.insertedChars} character(s) (${Date.now() - t0} ms)`
        : `Blocked typing: ${compRes.reply || compRes.error}`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: redactActionSummary(clean), ok: Boolean(compRes.ok), elapsedMs: Date.now() - t0, detail: "type" });
      if (compRes.ok && workflows && !containsSensitiveText(route.text)) {
        workflows.recordRecentAction(redactActionSummary(clean), { lane: "L0", ok: true });
      }
      const targetedWindow = compRes.ok ? formatTargetedWindow(destCheck) : null;
      return {
        ok: Boolean(compRes.ok),
        lane: "L0",
        insertedChars: compRes.insertedChars,
        partialProgress: compRes.partialProgress,
        ...(compRes.ok && targetedWindow
          ? {
              hwnd: targetedWindow.hwnd,
              pid: targetedWindow.pid,
              appName: targetedWindow.appName,
              windowTitle: targetedWindow.windowTitle,
              targetedWindow,
            }
          : { targetedWindow: null }),
        ...(compRes.error ? { error: compRes.error } : {}),
        reply: msg,
      };
    }

    if (route.kind === "compose_text") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        const msg = `${modeWord}: would ${route.mode === "edit_replace" ? "edit text field" : `dictate ${Array.from(String(route.text || "")).length} character(s)`}`;
        sendBar({ type: "say", text: msg });
        return { ok: true, lane: "L0", reply: msg };
      }
      const auth = actionAuthorizer.authorize({
        lane: "L0",
        route,
        command: clean,
        mode: activeMode,
        driveConsent: Boolean(cfg.driveConsent),
        confirmationsEnabled: cfg.confirmations !== false,
        readOnlyScope: Boolean(readOnlyScope),
        privacyShielded: getEffectiveShieldState().shielded,
      });
      if (!auth.allowed) {
        sendBar({ type: "say", text: auth.reason });
        return { ok: false, lane: "L0", error: auth.category, reply: auth.reason };
      }
      if (auth.requiresApproval) {
        const approved = await requestLocalApproval({
          summary: `Compose/edit sensitive text (${Array.from(String(route.text || route.replaceWith || "")).length} characters, redacted)?`,
          appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
          hardGate: Boolean(auth.hardGate),
        });
        if (!approved) {
          sendBar({ type: "say", text: "Cancelled composing sensitive text." });
          return { ok: false, lane: "L0", error: "denied" };
        }
      }
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "compose_text" });
      if (!destCheck.ok) {
        sendBar({ type: "say", text: destCheck.reply || "Stopped composing because the destination changed." });
        return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      const compRes = await ensureTextComposer().compose({
        mode: route.mode,
        text: route.text || "",
        findText: route.findText || "",
        replaceWith: route.replaceWith ?? "",
        clearFirst: Boolean(route.clearFirst),
        allowSensitive: Boolean(auth.requiresApproval),
        expectedApp: (expectedDestination && expectedDestination.appName) || destCheck.appName || "",
        expectedHwnd: (expectedDestination && expectedDestination.hwnd) || destCheck.hwnd || 0,
        expectedTabId: expectedDestination && expectedDestination.tabId !== undefined ? expectedDestination.tabId : destCheck.tabId,
        expectedDocumentId: (expectedDestination && expectedDestination.documentId) || destCheck.documentId || "",
        expectedElementId: (expectedDestination && (expectedDestination.runtimeId || expectedDestination.elementId)) || destCheck.runtimeId || destCheck.elementId || "",
        expectedRuntimeId: (expectedDestination && expectedDestination.runtimeId) || destCheck.runtimeId || "",
        token: opToken,
        ownerId: opOwnerId,
        shouldStop: () => isCurrentOperationCancelled(opToken),
      });
      sendBar({ type: "say", text: compRes.reply || (compRes.ok ? "Text updated" : compRes.error) });
      recordAndPushMetric({ lane: "L0", action: redactActionSummary(clean), ok: Boolean(compRes.ok), elapsedMs: Date.now() - t0, detail: route.mode });
      const targetedWindow = compRes.ok ? formatTargetedWindow(destCheck) : null;
      return {
        ...compRes,
        lane: "L0",
        ...(compRes.ok && targetedWindow
          ? {
              hwnd: targetedWindow.hwnd,
              pid: targetedWindow.pid,
              appName: targetedWindow.appName,
              windowTitle: targetedWindow.windowTitle,
              targetedWindow,
            }
          : { targetedWindow: null }),
      };
    }

    if (route.kind === "key_hold" || route.kind === "key_release") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const msg = `${activeMode === "guide" ? "Guide Me" : "Preview"}: would ${route.kind === "key_hold" ? `hold ${route.key}` : `release ${route.key}`}`;
        sendBar({ type: "say", text: msg });
        return { ok: true, lane: "L0", reply: msg };
      }
      if (route.kind === "key_hold") {
        const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "key_hold" });
        if (!destCheck.ok) {
          return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
        }
      }
      const verb = route.kind === "key_hold" ? `hold ${route.key}` : `release ${route.key}`;
      let res;
      try {
        res = await executor.executeOne(
          { cmd_id: `kh_${Date.now()}`, line: verb },
          activeMode,
          { token: opToken, ownerId: opOwnerId }
        );
      } catch (err) {
        res = { ok: false, error: (err && err.message) || "release_failed" };
      }
      const msg = res.ok
        ? route.kind === "key_hold"
          ? `Holding "${route.key}" (auto-releases safely)`
          : `Released ${route.key === "all" ? "all held keys" : `"${route.key}"`}`
        : `Key control failed: ${res.error}`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: res.ok, elapsedMs: Date.now() - t0, detail: verb });
      return {
        ok: res.ok,
        lane: "L0",
        reply: msg,
        ...(res.cleanup ? { cleanup: res.cleanup } : {}),
        ...(res.error ? { error: res.error } : {}),
      };
    }

    if (route.kind === "workspace_list" || route.kind === "workspace_save" || route.kind === "workspace_apply") {
      const wsRes = await handleBridgeWorkspaces({
        action: route.kind.replace("workspace_", ""),
        name: route.name || "",
      });
      const msg = (wsRes && wsRes.reply) || (wsRes && wsRes.ok ? `Workspaces: ${(wsRes.workspaces || []).map((w) => w.name).join(", ")}` : (wsRes && wsRes.error) || "Workspace failed");
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(wsRes && wsRes.ok), elapsedMs: Date.now() - t0, detail: msg });
      if (wsRes && wsRes.ok && workflows) workflows.recordRecentAction(clean, { lane: "L0", ok: true });
      return { ...(wsRes || { ok: false }), lane: "L0" };
    }

    if (route.kind === "audio_list" || route.kind === "audio_switch" || route.kind === "audio_volume" || route.kind === "audio_mute") {
      const aRes = await handleBridgeAudio({
        action: route.kind.replace("audio_", ""),
        flow: route.flow,
        query: route.query,
        level: route.level,
        muted: route.muted,
      });
      const msg = (aRes && aRes.reply) || (aRes && aRes.ok ? "Audio updated" : (aRes && aRes.error) || "Audio action failed");
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(aRes && aRes.ok), elapsedMs: Date.now() - t0, detail: msg });
      if (aRes && aRes.ok && workflows) workflows.recordRecentAction(clean, { lane: "L0", ok: true });
      return { ...(aRes || { ok: false }), lane: "L0" };
    }

    if (route.kind === "clipboard_op") {
      const cRes = await handleBridgeClipboard({ action: route.action });
      const msg = (cRes && cRes.reply) || (cRes && cRes.ok ? `${cRes.count || 0} clipboard items` : (cRes && cRes.error) || "Clipboard failed");
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(cRes && cRes.ok), elapsedMs: Date.now() - t0, detail: route.action });
      return { ...(cRes || { ok: false }), lane: "L0" };
    }

    if (route.kind === "routine_op") {
      const rRes = await handleBridgeRoutines(route);
      const msg = (rRes && rRes.reply) || (rRes && rRes.ok ? `${(rRes.routines || []).length} scheduled routines` : (rRes && rRes.error) || "Routine error");
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(rRes && rRes.ok), elapsedMs: Date.now() - t0, detail: route.action });
      return { ...(rRes || { ok: false }), lane: "L0" };
    }

    if (route.kind === "atlas_sync") {
      const syncRes = route.action === "compile_recent"
        ? await handleBridgeWorkflows({ action: "compile_recent", name: route.name })
        : await handleBridgeAtlas({ action: "sync" });
      const msg = (syncRes && syncRes.reply) || (syncRes && syncRes.ok ? "Synced workflows with Memory Atlas" : (syncRes && syncRes.error) || "Atlas sync failed");
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(syncRes && syncRes.ok), elapsedMs: Date.now() - t0, detail: route.action });
      return { ...(syncRes || { ok: false }), lane: "L0" };
    }

    if (route.kind === "browser_tabs_list") {
      const extRes = extensionBridge && extensionBridge.isConnected()
        ? await extensionBridge.request("tabs.list", { currentWindowOnly: true })
        : null;
      const res = extRes && extRes.ok ? extRes : await uia.browserTabs({ browser: route.browser || "", selfPid: process.pid });
      const tabs = res && res.ok && Array.isArray(res.tabs) ? res.tabs : [];
      const msg = tabs.length
        ? `${tabs.length} open browser tab${tabs.length === 1 ? "" : "s"}: ${tabs
            .slice(0, 12)
            .map((t) => `${t.index}. ${t.title}${t.selected ? " (active)" : ""}`)
            .join(", ")}`
        : "No open Chrome, Edge, or Brave tabs found.";
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: extRes && extRes.ok ? "L2" : "L0", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: `${tabs.length} tabs` });
      return { ok: Boolean(res && res.ok), lane: extRes && extRes.ok ? "L2" : "L0", data: res };
    }

    if (route.kind === "browser_tabs_close") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        sendBar({ type: "say", text: `${modeWord}: would close browser tab(s) matching "${clean}"` });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `${modeWord}: close tabs` });
        return { ok: true, lane: "L0" };
      }
      const extRes = extensionBridge && extensionBridge.isConnected()
        ? await extensionBridge.request("tabs.close", {
            keepFirst: route.keepFirst,
            index: route.index,
            indices: route.indices,
            activeOnly: route.activeOnly,
            query: route.query,
          })
        : null;
      const res =
        extRes && extRes.ok
          ? extRes
          : await uia.closeBrowserTabs({
              keepFirst: route.keepFirst,
              index: route.index,
              indices: route.indices,
              activeOnly: route.activeOnly,
              query: route.query,
              browser: route.browser || "",
              selfPid: process.pid,
            });
      let msg;
      if (res && res.ok) {
        const closed = Number(res.closedCount) || 0;
        const titles = Array.isArray(res.closedTitles) ? res.closedTitles : [];
        const remaining = Array.isArray(res.remainingTabs) ? res.remainingTabs.length : 0;
        if (closed > 0) {
          const preview = titles.slice(0, 4).join(", ") + (titles.length > 4 ? ", …" : "");
          msg = `Closed ${closed} tab${closed === 1 ? "" : "s"} (${preview}). ${remaining} tab${remaining === 1 ? "" : "s"} remaining.`;
        } else {
          msg = `No tabs needed closing (${remaining} tab${remaining === 1 ? "" : "s"} open).`;
        }
      } else {
        msg = `Couldn't close tabs: ${(res && res.error) || "no matching browser tabs found"}`;
      }
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: msg });
      return { ok: Boolean(res && res.ok), lane: "L0", data: res };
    }

    if (route.kind === "browser_tabs_select") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        sendBar({ type: "say", text: `${modeWord}: would switch browser tab (${clean})` });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `${modeWord}: select tab` });
        return { ok: true, lane: "L0" };
      }
      const res = await handleBridgeSelectTab({
        index: route.index,
        query: route.query,
        browser: route.browser || "",
      });
      const msg =
        res && res.ok && res.tab
          ? `Switched to tab #${res.tab.index}: ${res.tab.title}`
          : `Couldn't switch browser tab: ${(res && res.error) || "tab not found"}`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: msg });
      return { ok: Boolean(res && res.ok), lane: "L0", data: res };
    }

    if (route.kind === "show_numbers") {
      const snap = await refreshUiaSnapshot();
      const overlayAdapter = { numbersVisible };
      const elems = (snap && snap.elements ? snap.elements : []).slice(0, 48);
      applyShowNumbers(overlayAdapter, elems);
      numbersVisible = overlayAdapter.numbersVisible;
      sendOverlay({ kind: "numbers", elements: elems });
      sendBar({ type: "say", text: `Labeled ${elems.length} buttons on screen. Type "click 3" or press Esc to hide.` });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `${elems.length} buttons` });
      return { ok: true, lane: "L0" };
    }

    if (route.kind === "clear_overlay") {
      const overlayAdapter = { numbersVisible, drawingsCount: 1 };
      applyClearOverlay(overlayAdapter);
      numbersVisible = overlayAdapter.numbersVisible;
      sendOverlay({ kind: "draw", op: "clear" });
      sendOverlay({ kind: "numbers", elements: [] });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: "Cleared screen" });
      return { ok: true, lane: "L0" };
    }

    if (route.kind === "media_key") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        const msg = `${modeWord}: would run ${route.label}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: msg });
        return { ok: true, lane: "L0" };
      }
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "media_key" });
      if (!destCheck.ok) {
        return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      if (isCurrentOperationCancelled(opToken)) {
        return { ok: false, cancelled: true, lane: "L0", error: "cancelled", targetedWindow: null };
      }
      const repeats = Math.max(1, Math.min(10, Number(route.repeats) || 1));
      if (win32 && typeof win32.pressChord === "function") {
        for (let i = 0; i < repeats; i++) {
          win32.pressChord(route.key);
        }
      }
      const msg = `${route.label} (${Date.now() - t0} ms)`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: route.key });
      return { ok: true, lane: "L0" };
    }

    if (route.kind === "mouse_local") {
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "mouse_local", pointer: true });
      if (!destCheck.ok) {
        return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      const ptr = destCheck.pointer || (win32 ? win32.getCursorPos() : { x: 640, y: 360 });
      if (activeMode === "guide" || activeMode === "dry-run") {
        sendOverlay({ kind: "cursor", state: "working", x: ptr.x, y: ptr.y, ripple: true, label: route.label });
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        const msg = `${modeWord}: would ${route.label.toLowerCase()} at cursor`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: msg });
        return { ok: true, lane: "L0" };
      }
      if (getEffectiveShieldState().shielded) {
        const msg = "Blocked by Privacy Shield.";
        sendBar({ type: "say", text: msg });
        return { ok: false, lane: "L0", error: "privacy_shielded" };
      }
      const pointerStillValid = await confirmPointerUnchanged(destCheck, expectedDestination);
      if (!pointerStillValid.ok) {
        return { ok: false, lane: "L0", error: pointerStillValid.error || "destination_changed", reply: pointerStillValid.reply };
      }
      const clickFinal = verifyLivePointerTarget(destCheck.pointer, expectedDestination);
      if (!clickFinal.ok) {
        return { ok: false, lane: "L0", error: clickFinal.error || "destination_changed", reply: clickFinal.reply };
      }
      if (isCurrentOperationCancelled(opToken)) {
        return { ok: false, cancelled: true, lane: "L0", error: "cancelled", targetedWindow: null };
      }
      if (win32 && typeof win32.clickAt === "function") {
        win32.clickAt(ptr.x, ptr.y, route.button || "left", route.count || 1);
      }
      sendOverlay({ kind: "cursor", state: "working", x: ptr.x, y: ptr.y, ripple: true });
      const msg = `${route.label} (${Date.now() - t0} ms)`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: route.label });
      const targetedWindow = formatTargetedWindow({
        ...destCheck,
        hwnd: clickFinal.pointer?.root || clickFinal.pointer?.hwnd || destCheck.hwnd || 0,
      });
      return {
        ok: true,
        lane: "L0",
        hwnd: targetedWindow ? targetedWindow.hwnd : 0,
        pid: targetedWindow ? targetedWindow.pid : 0,
        appName: targetedWindow ? targetedWindow.appName : "",
        windowTitle: targetedWindow ? targetedWindow.windowTitle : "",
        targetedWindow,
      };
    }

    if (route.kind === "window_manage") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        const msg = `${modeWord}: would ${route.action} ${route.query || "current window"}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: msg });
        return { ok: true, lane: "L0" };
      }
      const res = await executeVerifiedWindowManage(
        {
          action: route.action,
          query: route.query || "",
          activeWindow: Boolean(route.activeWindow),
          expectedHwnd: route.activeWindow && expectedDestination ? Number(expectedDestination.hwnd || 0) : 0,
          expectedPid: route.activeWindow && expectedDestination ? Number(expectedDestination.pid || 0) : 0,
        },
        {
          uia,
          selfPid: process.pid,
          getForegroundHwnd: win32 && typeof win32.getForegroundHwnd === "function" ? () => win32.getForegroundHwnd() : null,
        }
      );
      const msg = `${res.reply} (${Date.now() - t0} ms)`;
      sendBar({ type: "say", text: res.ok ? msg : res.reply });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(res.ok), elapsedMs: Date.now() - t0, detail: res.reply });
      if (followUpMemory && res.ok) {
        followUpMemory.record({
          command: clean,
          lane: "L0",
          kind: "window_manage",
          ok: true,
          reply: res.reply,
          appName: res.appName || "",
          windowTitle: res.windowTitle || "",
          hwnd: res.hwnd || 0,
          target: res.windowTitle || res.appName || "",
        });
      }
      return res;
    }

    if (route.kind === "focus_app") {
      const res = await executeVerifiedFocusApp(
        { query: route.query, command: clean, explicitApp: /^(?:focus\s+app|go\s+to\s+app|activate\s+app)\b/i.test(clean) },
        {
          uia,
          selectTabFn: (opts) => handleBridgeSelectTab(opts),
          selfPid: process.pid,
        }
      );
      sendBar({ type: "say", text: res.reply });
      recordAndPushMetric({ lane: "L0", action: clean, ok: Boolean(res.ok), elapsedMs: Date.now() - t0, detail: res.reply });
      if (followUpMemory && res.ok) {
        followUpMemory.record({
          command: clean,
          lane: "L0",
          kind: "focus_app",
          ok: true,
          reply: res.reply,
          appName: res.appName || "",
          windowTitle: res.windowTitle || "",
          hwnd: res.hwnd || 0,
          target: res.windowTitle || "",
        });
      }
      return res;
    }

    if (route.kind === "chord") {
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "chord" });
      if (!destCheck.ok) {
        return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      const chordStillValid = await authorizeBoundDestination(expectedDestination, { routeKind: "chord" });
      if (!chordStillValid.ok) {
        return { ok: false, lane: "L0", error: chordStillValid.error || "destination_changed", reply: chordStillValid.reply };
      }
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        sendBar({ type: "say", text: `${modeWord}: would press ${route.chord} (${route.label})` });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `${modeWord}: ${route.chord}` });
        return { ok: true, lane: "L0" };
      }
      if (isCurrentOperationCancelled(opToken)) {
        return { ok: false, cancelled: true, lane: "L0", error: "cancelled", targetedWindow: null };
      }
      bindExecutorDestination(chordStillValid, expectedDestination);
      const res = await executor.executeOne(
        { cmd_id: `l0_${Date.now()}`, line: `press ${route.chord}` },
        activeMode,
        { token: opToken, ownerId: opOwnerId }
      );
      sendBar({ type: "say", text: res.ok ? `${route.label} — done instantly (${Date.now() - t0} ms)` : `Blocked: ${res.error}` });
      recordAndPushMetric({ lane: "L0", action: clean, ok: res.ok, elapsedMs: Date.now() - t0, detail: route.chord });
      const targetedWindow = res.ok ? formatTargetedWindow(chordStillValid) : null;
      return {
        ok: res.ok,
        lane: "L0",
        ...(res.ok
          ? {
              hwnd: targetedWindow ? targetedWindow.hwnd : 0,
              pid: targetedWindow ? targetedWindow.pid : 0,
              appName: targetedWindow ? targetedWindow.appName : "",
              windowTitle: targetedWindow ? targetedWindow.windowTitle : "",
              targetedWindow,
            }
          : { error: res.error || "chord_failed", targetedWindow: null }),
      };
    }

    if (route.kind === "scroll") {
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "scroll", pointer: true });
      if (!destCheck.ok) {
        return { ok: false, lane: "L0", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      const ptr = destCheck.pointer || (win32 ? win32.getCursorPos() : { x: 640, y: 360 });
      if (activeMode === "guide" || activeMode === "dry-run") {
        sendOverlay({ kind: "cursor", state: "working", x: ptr.x, y: ptr.y, ripple: true, label: "Scroll here" });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: activeMode });
        return { ok: true, lane: "L0" };
      }
      const scrollStillValid = await confirmPointerUnchanged(destCheck, expectedDestination);
      if (!scrollStillValid.ok) {
        return { ok: false, lane: "L0", error: scrollStillValid.error || "destination_changed", reply: scrollStillValid.reply };
      }
      const scrollFinal = verifyLivePointerTarget(destCheck.pointer, expectedDestination);
      if (!scrollFinal.ok) {
        return { ok: false, lane: "L0", error: scrollFinal.error || "destination_changed", reply: scrollFinal.reply };
      }
      if (isCurrentOperationCancelled(opToken)) {
        return { ok: false, cancelled: true, lane: "L0", error: "cancelled", targetedWindow: null };
      }
      win32.scroll(route.dx, route.dy);
      recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `Scrolled` });
      const targetedWindow = formatTargetedWindow({
        ...destCheck,
        hwnd: scrollFinal.pointer?.root || scrollFinal.pointer?.hwnd || destCheck.hwnd || 0,
      });
      return {
        ok: true,
        lane: "L0",
        hwnd: targetedWindow ? targetedWindow.hwnd : 0,
        pid: targetedWindow ? targetedWindow.pid : 0,
        appName: targetedWindow ? targetedWindow.appName : "",
        windowTitle: targetedWindow ? targetedWindow.windowTitle : "",
        targetedWindow,
      };
    }

    if (route.kind === "open") {
      if (activeMode === "guide" || activeMode === "dry-run") {
        const modeWord = activeMode === "guide" ? "Guide Me" : "Preview";
        const msg = `${modeWord}: would open ${route.label || route.target}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L0", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: msg });
        return { ok: true, lane: "L0" };
      }
      const generation = stopGeneration;
      const target = route.videoIntent ? await resolveYouTubeVideo(route.videoIntent) : route.target;
      if (generation !== stopGeneration || manualShieldPaused) {
        return { ok: false, lane: "L0", error: "Stopped before opening the video." };
      }
      const allowReuseExisting = !route.videoIntent && !/\bnew\b/i.test(clean);
      const res = await executeVerifiedOpen(
        {
          target,
          label: target !== route.target ? `video for "${route.videoIntent.query}"` : route.label || "",
          forceWeb: Boolean(route.forceWeb),
          allowReuseExisting,
        },
        {
          uia,
          extensionBridge,
          executor,
          shell,
          selectTabFn: (opts) => handleBridgeSelectTab(opts),
          selfPid: process.pid,
        }
      );
      const usedLane = res.lane || "L0";
      const timedMsg = res.ok ? `${res.reply} (${Date.now() - t0} ms)` : res.reply;
      sendBar({ type: "say", text: timedMsg });
      recordAndPushMetric({ lane: usedLane, action: clean, ok: Boolean(res.ok), elapsedMs: Date.now() - t0, detail: res.reply });
      if (followUpMemory && res.ok) {
        followUpMemory.record({
          command: clean,
          lane: usedLane,
          kind: "open",
          ok: true,
          reply: res.reply,
          appName: res.appName || "",
          windowTitle: res.windowTitle || "",
          hwnd: res.hwnd || 0,
          target: res.label || route.target,
        });
      }
      if (res.ok && workflows) workflows.recordRecentAction(clean, { lane: usedLane, ok: true });
      return res;
    }
  }

  // ---------- Lane 1: Native Windows UIA Zero-Mouse Grounding (~15-40ms, $0) ----------
  if (route && route.lane === "L1") {
    const blocked = readBlock();
    if (blocked) {
      sendBar({ type: "say", text: blocked.reply });
      return { ...blocked, lane: "L1" };
    }
    // Cursor-Context Pointing ("click this", "read this", "what is this", "focus here", 'type "hi" here')
    // Uses the user's own mouse pointer purely as a target hint without moving it for normal commands.
    if (route.kind === "cursor_point") {
      const isPreviewOrRead =
        route.action === "read" || route.action === "highlight" || activeMode === "guide" || activeMode === "dry-run";
      const singlePassAction = isPreviewOrRead
        ? "inspect"
        : route.action === "press"
          ? (cfg.confirmations !== false ? "press_if_safe" : "press")
          : route.action;

      const probe = uia
        ? await uia.atCursor({ action: singlePassAction, text: route.text || "", selfPid: process.pid })
        : { ok: false, error: "uia_unavailable" };

      if (probe && probe.error === "password_field_blocked") {
        const msg = "Blocked by Privacy Shield: your cursor is over a password field.";
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L1", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "password_field_blocked" });
        return { ok: false, lane: "L1", error: "password_field_blocked" };
      }

      if (!probe || (!probe.ok && probe.error !== "element_disabled") || !probe.hit) {
        const msg = `Nothing interactive found under your cursor (${(probe && probe.error) || "empty"}).`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L1", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: (probe && probe.error) || "no_hit" });
        return { ok: false, lane: "L1", error: (probe && probe.error) || "no_hit" };
      }
      const hit = probe.hit;
      if (hit.isPassword) {
        const msg = "Blocked by Privacy Shield: your cursor is over a password field.";
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L1", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "password_field_blocked" });
        return { ok: false, lane: "L1", error: "password_field_blocked" };
      }

      if (isPreviewOrRead) {
        if (hit.rect) {
          sendOverlay({ kind: "spotlight", rect: hit.rect, label: `${hit.role}: "${hit.title || hit.text || "element"}"` });
        }
        sendOverlay({ kind: "cursor", state: "working", x: hit.cx, y: hit.cy, ripple: true, label: hit.title || hit.role });
        const preview = hit.text || hit.title || "(unnamed control)";
        const msg = route.action === "read"
          ? `Under cursor in ${probe.appName} (${hit.role}): ${preview}`
          : `${activeMode === "guide" ? "Guide Me" : "Under cursor"}: "${hit.title || preview}" (${hit.role} in ${probe.appName})`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L1", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: hit.title || hit.role });
        if (followUpMemory) {
          followUpMemory.record({
            command: clean,
            lane: "L1",
            kind: "cursor_point",
            ok: true,
            reply: msg,
            appName: probe.appName,
            windowTitle: probe.windowTitle,
            hwnd: probe.hwnd || 0,
            target: hit.title || hit.role,
          });
        }
        return { ok: true, lane: "L1", hit, appName: probe.appName, windowTitle: probe.windowTitle, hwnd: probe.hwnd, text: preview };
      }

      let actRes = probe;
      if (probe.actError === "risky_requires_confirm" || (route.action === "press" && !probe.acted && isRiskyControlName(hit.title) && cfg.confirmations !== false)) {
        const ok = await requestLocalApproval({
          summary: `Click "${hit.title}" (${hit.role}) under cursor in ${probe.appName || "this app"}`,
          appLabel: probe.appName || "Active App",
        });
        if (!ok) {
          sendBar({ type: "say", text: `Cancelled clicking "${hit.title}".` });
          return { ok: false, lane: "L1", error: "denied" };
        }
        actRes = await uia.atCursor({
          action: "press",
          x: probe.x,
          y: probe.y,
          selfPid: process.pid,
        });
      }

      let finalOk = Boolean(actRes && actRes.ok && actRes.acted);
      let finalVia = (actRes && actRes.via) || "ax-cursor";

      // If a web card/canvas lacks a UIA invoke pattern in Drive mode, the user's cursor is ALREADY at (probe.x, probe.y) — click directly in <0.5 ms!
      if (!finalOk && route.action === "press" && activeMode === "drive" && cfg.driveConsent && !getEffectiveShieldState().shielded && win32) {
        win32.clickAt(probe.x, probe.y, "left", 1);
        finalOk = true;
        finalVia = "cursor-click";
      }

      // If UIA set focus only on an edit control for `type ... here`, send the keystrokes cleanly.
      if (finalOk && route.action === "type" && finalVia === "ax-cursor-focus-only" && route.text) {
        const escaped = route.text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        const typeRes = await executor.executeOne(
          { cmd_id: `cur_type_${Date.now()}`, line: `type "${escaped}"` },
          activeMode,
          { token: opToken, ownerId: opOwnerId }
        );
        finalOk = Boolean(typeRes && typeRes.ok);
        finalVia = "ax-cursor-focus-type";
      }

      const verb = route.action === "type" ? `Typed into` : route.action === "focus" ? "Focused" : "Clicked";
      const label = hit.title || hit.role || "control under cursor";
      const msg = finalOk
        ? `${verb} "${label}" in ${probe.appName} (${Date.now() - t0} ms · 0 tokens)`
        : `Couldn't ${route.action} "${label}": ${(actRes && (actRes.actError || actRes.error)) || "unsupported control"}`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L1", action: clean, ok: finalOk, elapsedMs: Date.now() - t0, detail: `${label} (${finalVia})` });
      if (followUpMemory && finalOk) {
        followUpMemory.record({
          command: clean,
          lane: "L1",
          kind: "cursor_point",
          ok: true,
          reply: msg,
          appName: probe.appName,
          windowTitle: probe.windowTitle,
          hwnd: probe.hwnd || 0,
          target: label,
        });
      }
      return { ok: finalOk, lane: "L1", hit, via: finalVia, appName: probe.appName, windowTitle: probe.windowTitle, hwnd: probe.hwnd };
    }

    if (route.kind === "uia_number") {
      numbersVisible = false;
      sendOverlay({ kind: "numbers", elements: [] });
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "uia_number" });
      if (!destCheck.ok) {
        return { ok: false, lane: "L1", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      bindExecutorDestination(destCheck, expectedDestination);
      const numberedStillValid = await authorizeBoundDestination(expectedDestination, { routeKind: "uia_number" });
      if (!numberedStillValid.ok) {
        return { ok: false, lane: "L1", error: numberedStillValid.error || "destination_changed", reply: numberedStillValid.reply };
      }
      if (isCurrentOperationCancelled(opToken)) {
        return { ok: false, cancelled: true, lane: "L1", error: "cancelled" };
      }
      bindExecutorDestination(numberedStillValid, expectedDestination);
      const res = await executor.executeOne(
        { cmd_id: `num_${Date.now()}`, line: `${route.action} #${route.n}` },
        activeMode,
        { token: opToken, ownerId: opOwnerId }
      );
      sendBar({ type: "say", text: res.ok ? `Clicked #${route.n} (${Date.now() - t0} ms)` : `Couldn't click #${route.n}: ${res.error}` });
      recordAndPushMetric({ lane: "L1", action: clean, ok: res.ok, elapsedMs: Date.now() - t0, detail: res.observed?.via || res.error });
      return { ok: res.ok, ...(res.error ? { error: res.error } : {}), lane: "L1" };
    }

    if (route.kind === "uia_hover" || route.kind === "uia_drag") {
      const warmSnapRes = await getUiaSnapshotFast(800);
      const warmSnap = (warmSnapRes && warmSnapRes.snapshot) || lastUiaSnapshot;
      const hoverDragWinId = resolveVerifiedWindowId(expectedDestination, warmSnap);
      if (route.kind === "uia_hover") {
        const found = await uia.find({
          query: route.query,
          hwnd: (expectedDestination && expectedDestination.hwnd) || 0,
          ...(hoverDragWinId ? { windowId: hoverDragWinId } : {}),
        });
        const top = found && found.ok && found.matches && found.matches[0];
        if (!top || top.score < 70) {
          const msg = `Couldn't find "${route.query}" to hover over.`;
          sendBar({ type: "say", text: msg });
          return { ok: false, lane: "L1", error: "target_not_found", reply: msg };
        }
        sendOverlay({ kind: "cursor", state: "working", x: top.cx, y: top.cy, label: `Hover: "${top.title}"` });
        if (activeMode === "drive" && cfg.driveConsent && win32) {
          const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "uia_hover", pointer: true, x: top.cx, y: top.cy });
          if (!destCheck.ok) {
            return { ok: false, lane: "L1", error: destCheck.error || "destination_changed", reply: destCheck.reply };
          }
          if (isCurrentOperationCancelled(opToken)) {
            return { ok: false, cancelled: true, lane: "L1", error: "cancelled" };
          }
          const hRes = await win32.hover(top.cx, top.cy, {
            speed: cfg.cursorSpeed || "fast",
            token: opToken,
            shouldStop: () => isCurrentOperationCancelled(opToken),
          });
          if (hRes && (hRes.interrupted || hRes.ok === false)) {
            return { ok: false, cancelled: true, lane: "L1", error: "cancelled" };
          }
        }
        const msg = `Hovered over "${top.title}" (${Date.now() - t0} ms)`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L1", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: top.title });
        return { ok: true, lane: "L1", target: top, reply: msg };
      }

      const [srcFound, dstFound] = await Promise.all([
        uia.find({
          query: route.sourceQuery,
          hwnd: (expectedDestination && expectedDestination.hwnd) || 0,
          ...(hoverDragWinId ? { windowId: hoverDragWinId } : {}),
        }),
        uia.find({
          query: route.targetQuery,
          hwnd: (expectedDestination && expectedDestination.hwnd) || 0,
          ...(hoverDragWinId ? { windowId: hoverDragWinId } : {}),
        }),
      ]);
      const src = srcFound && srcFound.ok && srcFound.matches && srcFound.matches[0];
      const dst = dstFound && dstFound.ok && dstFound.matches && dstFound.matches[0];
      if (!src || src.score < 70 || !dst || dst.score < 70) {
        const msg = `Couldn't resolve both drag endpoints ("${route.sourceQuery}" -> "${route.targetQuery}").`;
        sendBar({ type: "say", text: msg });
        return { ok: false, lane: "L1", error: "drag_targets_not_found", reply: msg };
      }
      if (activeMode === "guide" || activeMode === "dry-run") {
        sendOverlay({ kind: "draw", op: "arrow", x1: src.cx, y1: src.cy, x2: dst.cx, y2: dst.cy, color: "cyan", ttlMs: 3600 });
        const msg = `${activeMode === "guide" ? "Guide Me" : "Preview"}: would drag "${src.title}" to "${dst.title}"`;
        sendBar({ type: "say", text: msg });
        return { ok: true, lane: "L1", reply: msg };
      }
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: "uia_drag", pointer: true, x: src.cx, y: src.cy });
      if (!destCheck.ok) {
        return { ok: false, lane: "L1", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      const destEnd = await authorizeBoundDestination(expectedDestination, { routeKind: "uia_drag", pointer: true, x: dst.cx, y: dst.cy });
      if (!destEnd.ok) {
        return { ok: false, lane: "L1", error: destEnd.error || "destination_changed", reply: destEnd.reply };
      }
      if (isCurrentOperationCancelled(opToken)) {
        return { ok: false, cancelled: true, lane: "L1", error: "cancelled" };
      }
      bindExecutorDestination(destEnd, expectedDestination);
      const dragRes = await executor.executeOne(
        { cmd_id: `drag_${Date.now()}`, line: `drag #${src.n} #${dst.n}` },
        activeMode,
        { token: opToken, ownerId: opOwnerId }
      );
      const msg = dragRes.ok
        ? `Dragged "${src.title}" to "${dst.title}" (${Date.now() - t0} ms)`
        : `Couldn't complete drag: ${dragRes.error}`;
      sendBar({ type: "say", text: msg });
      recordAndPushMetric({ lane: "L1", action: clean, ok: dragRes.ok, elapsedMs: Date.now() - t0, detail: `${src.title} -> ${dst.title}` });
      return { ok: dragRes.ok, ...(dragRes.error ? { error: dragRes.error } : {}), lane: "L1", reply: msg };
    }

    if (route.kind === "uia_point" || route.kind === "uia_click_named") {
      const destCheck = await authorizeBoundDestination(expectedDestination, { routeKind: route.kind });
      if (!destCheck.ok) {
        return { ok: false, lane: "L1", error: destCheck.error || "destination_changed", reply: destCheck.reply };
      }
      bindExecutorDestination(destCheck, expectedDestination);
      const resolvedWinId = resolveVerifiedWindowId(expectedDestination, destCheck);
      const findScope = {
        hwnd: (expectedDestination && expectedDestination.hwnd) || destCheck.hwnd || 0,
        ...(resolvedWinId ? { windowId: resolvedWinId } : {}),
      };
      // Pre-bound fast path: reuse the warm snapshot when provably valid; retry with a fresh walk on any miss.
      const warm = await getUiaSnapshotFast(1500);
      let preStateId = computeStateId(lastUiaSnapshot);
      let found = await uia.find({ query: route.query, ...findScope });
      let top = found && found.ok && found.matches && found.matches[0];
      if ((!top || top.score < 70) && warm.cached) {
        await refreshUiaSnapshot();
        preStateId = computeStateId(lastUiaSnapshot);
        found = await uia.find({ query: route.query, ...findScope });
        top = found && found.ok && found.matches && found.matches[0];
      }
      const afterFind = await authorizeBoundDestination(expectedDestination, { routeKind: route.kind });
      if (!afterFind.ok) {
        return { ok: false, lane: "L1", error: afterFind.error || "destination_changed", reply: afterFind.reply };
      }
      bindExecutorDestination(afterFind, expectedDestination);
      // Upgrade 20: Never guess between ambiguous consequential targets
      if (top && top.score >= 70 && route.risky && found.matches && found.matches.length >= 2) {
        const second = found.matches[1];
        if (second && second.score >= 70 && top.score - second.score <= 8 && Math.hypot(top.cx - second.cx, top.cy - second.cy) >= 8) {
          const msg = `Refused to guess between multiple "${top.title}" / "${second.title}" controls — use "show numbers" to pick the exact button safely.`;
          sendBar({ type: "say", text: msg });
          recordAndPushMetric({ lane: "L1", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "ambiguous_consequential_target" });
          return { ok: false, lane: "L1", ambiguous: true, error: "ambiguous_consequential_target", reply: msg };
        }
      }
      if (top && top.score >= 70) {
        sendOverlay({
          kind: "target_box",
          rect: { x: top.x, y: top.y, w: top.w, h: top.h },
          label: `#${top.n} · ${top.title}`,
          ttlMs: 2200,
        });
        if (route.kind === "uia_point" || activeMode === "guide" || activeMode === "dry-run") {
          sendOverlay({ kind: "cursor", state: "working", x: top.cx, y: top.cy, ripple: true, label: `Here: "${top.title}"` });
          sendOverlay({ kind: "spotlight", rect: { x: top.x, y: top.y, w: top.w, h: top.h }, label: `"${top.title}" (#${top.n})` });
          sendBar({ type: "say", text: `Highlighted "${top.title}" on screen (${Date.now() - t0} ms).` });
          recordAndPushMetric({ lane: "L1", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `Highlighted "${top.title}"` });
          return { ok: true, lane: "L1" };
        }
        const authDecision = actionAuthorizer.authorize({
          lane: "L1",
          route,
          command: clean,
          targetLabel: top.title || "",
          appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
          confirmationsEnabled: cfg.confirmations !== false,
          readOnlyScope: Boolean(readOnlyScope),
          privacyShielded: getEffectiveShieldState().shielded,
        });
        if (!authDecision.allowed) {
          sendBar({ type: "say", text: authDecision.reason });
          return { ok: false, lane: "L1", error: authDecision.category, reply: authDecision.reason };
        }
        const preBinding = observationGuard.captureBinding({
          sessionGeneration: sessionManager.state.generation,
          instructionRevision:
            typeof sessionManager.currentRevision === "function"
              ? sessionManager.currentRevision()
              : sessionManager.state.instructionRevision || 1,
          snapshot: lastUiaSnapshot,
          uiStateVersion: perceptionEngine && perceptionEngine.newest() ? perceptionEngine.newest().version : 1,
          target: top,
        });
        if (authDecision.requiresApproval) {
          const ok = await requestLocalApproval({
            summary: `Click "${top.title}" (${top.role}) in ${(lastUiaSnapshot && lastUiaSnapshot.appName) || "this app"}`,
            appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
            hardGate: Boolean(authDecision.hardGate),
          });
          if (!ok) {
            sendBar({ type: "say", text: `Cancelled clicking "${top.title}".` });
            return { ok: false, error: "denied" };
          }
          // Upgrade 22: Strict 7-attribute fail-closed stale-observation check after approval.
          // A replacement window (different HWND/windowId/PID) or changed target NEVER inherits approval!
          await refreshUiaSnapshot();
          const refound = await uia.find({ query: route.query, ...findScope });
          const retop = refound && refound.ok && refound.matches && refound.matches[0];
          const postApproval = await authorizeBoundDestination(expectedDestination, { routeKind: route.kind });
          if (!postApproval.ok) {
            return { ok: false, lane: "L1", error: postApproval.error || "destination_changed", reply: postApproval.reply };
          }
          bindExecutorDestination(postApproval, expectedDestination);
          const postRev =
            typeof sessionManager.currentRevision === "function"
              ? sessionManager.currentRevision()
              : sessionManager.state.instructionRevision || 1;
          const reval = observationGuard.revalidateBeforeDispatch(preBinding, {
            sessionGeneration: sessionManager.state.generation,
            instructionRevision: postRev,
            snapshot: lastUiaSnapshot,
            liveTarget: retop || null,
            maxAgeMs: 30000,
          });
          if (!reval.valid || !retop || retop.score < 70) {
            const onlyMovedInSameWindow =
              Boolean(retop && retop.score >= 70) &&
              reval.mismatches.length === 1 &&
              reval.mismatches[0] === "target_moved";
            if (!onlyMovedInSameWindow) {
              sendBar({
                type: "say",
                text: `UI changed before clicking "${top.title}" (${reval.mismatches.join(", ") || "stale"}); aborted safely to avoid a misclick.`,
              });
              recordAndPushMetric({ lane: "L1", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "stale state aborted" });
              return { ok: false, lane: "L1", error: "stale_state", mismatches: reval.mismatches };
            }
            // Same window + same target identity, but control shifted on screen: require fresh approval at new bounds!
            const reApproved = await requestLocalApproval({
              summary: `"${retop.title}" moved on screen — confirm clicking at its new position in ${(lastUiaSnapshot && lastUiaSnapshot.appName) || "this app"}`,
              appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
              hardGate: Boolean(authDecision.hardGate),
            });
            if (!reApproved) {
              sendBar({ type: "say", text: `Cancelled clicking moved "${retop.title}".` });
              return { ok: false, lane: "L1", error: "denied" };
            }
            top = retop;
          } else {
            top = retop;
          }
        }
        const beforeAct = await authorizeBoundDestination(expectedDestination, { routeKind: route.kind });
        if (!beforeAct.ok) {
          return { ok: false, lane: "L1", error: beforeAct.error || "destination_changed", reply: beforeAct.reply };
        }
        if (isCurrentOperationCancelled(opToken)) {
          return { ok: false, cancelled: true, lane: "L1", error: "cancelled" };
        }
        let actualActAuth = beforeAct;
        bindExecutorDestination(beforeAct, expectedDestination);
        let res;
        if ((route.button && route.button !== "left") || (route.count && route.count > 1)) {
          const clickVerb = route.count === 2 ? "double" : "click";
          const btnPart = route.button && route.button !== "left" ? ` ${route.button}` : "";
          res = await executor.executeOne(
            { cmd_id: `uia_btn_${Date.now()}`, line: `${clickVerb} ${top.cx} ${top.cy}${btnPart}` },
            activeMode,
            { token: opToken, ownerId: opOwnerId }
          );
        } else {
          res = await executor.executeOne(
            { cmd_id: `uia_${Date.now()}`, line: `press #${top.n}` },
            activeMode,
            { token: opToken, ownerId: opOwnerId }
          );
        }
        if (!res.ok && warm.cached && /stale/i.test(String(res.error || "")) && !authDecision.requiresApproval) {
          await refreshUiaSnapshot();
          const refound = await uia.find({ query: route.query, ...findScope });
          const retop = refound && refound.ok && refound.matches && refound.matches[0];
          const retryRev =
            typeof sessionManager.currentRevision === "function"
              ? sessionManager.currentRevision()
              : sessionManager.state.instructionRevision || 1;
          const retryReval = observationGuard.revalidateBeforeDispatch(preBinding, {
            sessionGeneration: sessionManager.state.generation,
            instructionRevision: retryRev,
            snapshot: lastUiaSnapshot,
            liveTarget: retop || null,
          });
          if (retryReval.valid && retop && retop.score >= 70) {
            const retryAuth = await authorizeBoundDestination(expectedDestination, { routeKind: route.kind });
            if (!retryAuth.ok) {
              return { ok: false, lane: "L1", error: retryAuth.error || "destination_changed", reply: retryAuth.reply };
            }
            if (isCurrentOperationCancelled(opToken)) {
              return { ok: false, cancelled: true, lane: "L1", error: "cancelled" };
            }
            bindExecutorDestination(retryAuth, expectedDestination);
            actualActAuth = retryAuth;
            top = retop;
            found = refound;
            res = await executor.executeOne(
              { cmd_id: `uia_${Date.now()}`, line: `press #${top.n}` },
              activeMode,
              { token: opToken, ownerId: opOwnerId }
            );
          }
        }
        sendBar({ type: "say", text: res.ok ? `Clicked "${top.title}" instantly (${Date.now() - t0} ms)` : `Couldn't click "${top.title}": ${res.error}` });
        recordAndPushMetric({ lane: "L1", action: clean, ok: res.ok, elapsedMs: Date.now() - t0, detail: top.title });
        if (res.ok && semanticResolver && lastUiaSnapshot && !top.isPassword) {
          semanticResolver.rememberVerifiedTarget(
            route.query,
            {
              targetId: makeTargetId("uia", lastUiaSnapshot.appName || "", top.role || "control", top.title || "", top.automationId || top.n),
              label: top.title || "",
              role: top.role || "control",
              appName: lastUiaSnapshot.appName || "",
              bounds: { x: top.x, y: top.y, w: top.w, h: top.h, cx: top.cx, cy: top.cy },
              locator: { n: top.n, automationId: top.automationId || null },
              stateVersion: perceptionEngine && perceptionEngine.newest() ? perceptionEngine.newest().version : 1,
            },
            {
              appName: lastUiaSnapshot.appName || "",
              hwnd: lastUiaSnapshot.hwnd || 0,
              windowId: lastUiaSnapshot.windowId || "",
              displayEpoch: perceptionEngine ? perceptionEngine.displayEpoch : 0,
            }
          );
        }
        if (res.ok && atlasMemory && lastUiaSnapshot) {
          atlasMemory.rememberAppHint(lastUiaSnapshot.appName, route.query, top.title, { role: top.role });
        }
        if (res.ok && workflows) workflows.recordRecentAction(clean, { lane: "L1", ok: true });
        if (followUpMemory && res.ok) {
          const alts = (found.matches || []).slice(0, 5).map((m) => ({
            kind: "uia",
            n: m.n,
            title: m.title,
            role: m.role,
            cx: m.cx,
            cy: m.cy,
          }));
          followUpMemory.record({
            command: clean,
            lane: "L1",
            kind: route.kind,
            ok: true,
            reply: `Clicked "${top.title}"`,
            appName: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
            windowTitle: (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
            hwnd: (lastUiaSnapshot && lastUiaSnapshot.hwnd) || 0,
            target: top.title,
            alternatives: alts,
          });
        }
        const targetedWindow = res.ok ? formatTargetedWindow(actualActAuth) : null;
        return {
          ok: res.ok,
          lane: "L1",
          stateId: preStateId,
          ...(res.ok && targetedWindow
            ? {
                hwnd: targetedWindow.hwnd,
                pid: targetedWindow.pid,
                appName: targetedWindow.appName,
                windowTitle: targetedWindow.windowTitle,
                targetedWindow,
              }
            : { targetedWindow: null }),
        };
      }

      // 6-Tier Semantic Target Resolver fallback (DOM -> UIA -> OCR -> Fresh Prior Target -> Local Patch -> Budgeted Vision)
      const semResolved = await handleBridgeTargeting({
        query: route.query,
        includeDom: Boolean(extensionBridge && extensionBridge.isConnected() && !readBlock()),
        includeOcr: Boolean(uia && !privacyShieldState.shielded && !manualShieldPaused),
        consequential: Boolean(route.risky),
      });
      if (semResolved && semResolved.ambiguous) {
        sendBar({ type: "say", text: semResolved.reply });
        recordAndPushMetric({ lane: "L1", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "ambiguous_consequential_target" });
        return { ok: false, lane: "L1", ambiguous: true, error: semResolved.error, reply: semResolved.reply };
      }
      if (semResolved && semResolved.ok && semResolved.bounds) {
        const b = semResolved.bounds;
        const laneUsed = semResolved.source === "dom" ? "L2" : semResolved.source === "ocr" ? "L1.5" : "L1";
        if (route.kind === "uia_point" || activeMode === "guide" || activeMode === "dry-run") {
          sendOverlay({ kind: "cursor", state: "working", x: b.cx, y: b.cy, ripple: true, label: `${semResolved.source.toUpperCase()}: "${semResolved.label}"` });
          sendOverlay({ kind: "spotlight", rect: { x: b.x, y: b.y, w: b.w, h: b.h }, label: `"${semResolved.label}"` });
          sendBar({ type: "say", text: `Highlighted "${semResolved.label}" via ${semResolved.source} (${Date.now() - t0} ms · 0 tokens).` });
          recordAndPushMetric({ lane: laneUsed, action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `Highlight "${semResolved.label}" (${semResolved.source})` });
          return { ok: true, lane: laneUsed, target: semResolved };
        }
        if (semResolved.source === "dom" && extensionBridge && extensionBridge.isConnected()) {
          const domAuth = await authorizeBoundDestination(expectedDestination, { routeKind: route.kind });
          if (!domAuth.ok) {
            return { ok: false, lane: "L2", error: domAuth.error || "destination_changed", reply: domAuth.reply };
          }
          const extRes = await extensionBridge.request("dom.act", {
            action: "click",
            query: route.query,
            tabId: (expectedDestination && expectedDestination.tabId) || domAuth.tabId,
            url: (expectedDestination && expectedDestination.documentId) || domAuth.documentId,
            documentId: (expectedDestination && expectedDestination.documentId) || domAuth.documentId,
          }).catch(() => null);
          if (extRes && extRes.ok) {
            sendBar({ type: "say", text: `Clicked "${extRes.matchedName || semResolved.label}" via Browser Companion (${Date.now() - t0} ms · 0 tokens)` });
            recordAndPushMetric({ lane: "L2", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: extRes.matchedName || semResolved.label });
            return { ok: true, lane: "L2", target: semResolved };
          }
        }
        const authSem = actionAuthorizer.authorize({
          lane: laneUsed,
          route,
          command: clean,
          mode: activeMode,
          driveConsent: Boolean(cfg.driveConsent),
          targetLabel: semResolved.label || route.query,
          appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
          confirmationsEnabled: cfg.confirmations !== false,
          readOnlyScope: Boolean(readOnlyScope),
          privacyShielded: getEffectiveShieldState().shielded,
        });
        if (!authSem.allowed) {
          sendBar({ type: "say", text: authSem.reason });
          return { ok: false, lane: laneUsed, error: authSem.category, reply: authSem.reason };
        }
        if (authSem.requiresApproval) {
          const ok = await requestLocalApproval({
            summary: `Click "${semResolved.label}" (${semResolved.source}) in ${(lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App"}`,
            appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "Active App",
            hardGate: Boolean(authSem.hardGate),
          });
          if (!ok) {
            sendBar({ type: "say", text: `Cancelled clicking "${semResolved.label}".` });
            return { ok: false, lane: laneUsed, error: "denied" };
          }
        }
        if ((activeMode === "drive" || activeMode === "background") && !getEffectiveShieldState().shielded) {
          if (activeMode === "drive" && !cfg.driveConsent) {
            return { ok: false, lane: laneUsed, error: "drive_consent_required" };
          }
          await win32.borrowAndAct(b.cx, b.cy, (ix, iy) => win32.clickAt(ix, iy, route.button || "left", route.count || 1));
          sendOverlay({ kind: "cursor", state: "working", x: b.cx, y: b.cy, ripple: true, label: `${semResolved.source.toUpperCase()}: "${semResolved.label}"` });
          sendBar({ type: "say", text: `Clicked "${semResolved.label}" via ${semResolved.source} (${Date.now() - t0} ms · 0 tokens)` });
          recordAndPushMetric({ lane: laneUsed, action: clean, ok: true, elapsedMs: Date.now() - t0, detail: `${semResolved.source}: "${semResolved.label}"` });
          if (workflows) workflows.recordRecentAction(clean, { lane: laneUsed, ok: true });
          return { ok: true, lane: laneUsed, target: semResolved };
        }
      }

      // Secondary CDP fallback when Browser Companion is not loaded
      if (route.kind === "uia_click_named" && activeMode !== "guide" && activeMode !== "dry-run") {
        try {
          const cdpRes = await actActiveTab(cfg.cdpPort || 9222, { action: "click", query: route.query }, cfg);
          if (cdpRes && cdpRes.ok) {
            sendBar({ type: "say", text: `Clicked "${cdpRes.matchedName || route.query}" in your browser (${Date.now() - t0} ms)` });
            recordAndPushMetric({ lane: "L2", action: clean, ok: true, elapsedMs: Date.now() - t0, detail: cdpRes.matchedName || route.query });
            return { ok: true, lane: "L2" };
          }
        } catch {}
      }
      // Otherwise escalate seamlessly to Lane 4 (Vision Brain)!
    }
  }

  // ---------- Clean Page Reader (Browser Companion, 0 tokens, Trap Shield applied) ----------
  if (route && (route.kind === "clean_read" || route.kind === "cdp_read")) {
    const res = await handleBridgeBrowser({ action: "read_clean" });
    sendBar({ type: "say", text: formatCleanReadReply(res) });
    return route.kind === "cdp_read"
      ? { ok: Boolean(res?.ok), lane: "L2", data: res }
      : { ...(res || { ok: false }), lane: "L2" };
  }

  // ---------- Lane 2: Everyday Chrome Companion Extension + Live Browser CDP (<20ms, 0 tokens!) ----------
  if (route && route.lane === "L2") {
    const port = cfg.cdpPort || 9222;
    const extConnected = Boolean(extensionBridge && extensionBridge.isConnected());
    try {
      if (route.kind === "ext_close_duplicates") {
        if (!extConnected) {
          sendBar({ type: "say", text: "Load the Skyfall Browser Companion extension in Chrome (pair code in the Visuals view) to close duplicate tabs by URL in <15ms." });
          return { ok: false, lane: "L2", error: "extension_not_connected" };
        }
        const res = await extensionBridge.request("tabs.close", { duplicates: true });
        const msg = res && res.ok
          ? res.closedCount > 0
            ? `Closed ${res.closedCount} duplicate tab${res.closedCount === 1 ? "" : "s"} (${Date.now() - t0} ms · 0 tokens).`
            : "No duplicate tabs found."
          : `Couldn't close duplicates: ${(res && res.error) || "unknown error"}`;
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L2", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: msg });
        return { ok: Boolean(res && res.ok), lane: "L2", data: res };
      }
      if (route.kind === "ext_group_tabs") {
        if (!extConnected) {
          sendBar({ type: "say", text: "Connect the Skyfall Browser Companion extension in Chrome to group tabs instantaneously." });
          return { ok: false, lane: "L2", error: "extension_not_connected" };
        }
        const res = await extensionBridge.request("tabs.group", { query: route.query, title: route.query });
        const msg = res && res.ok
          ? `Grouped ${res.groupedCount} "${route.query}" tab${res.groupedCount === 1 ? "" : "s"} (${Date.now() - t0} ms · 0 tokens).`
          : (res && res.error) || "No matching tabs to group.";
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L2", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: msg });
        return { ok: Boolean(res && res.ok), lane: "L2", data: res };
      }
      if (route.kind === "ext_mute_tab") {
        if (!extConnected) {
          sendBar({ type: "say", text: "Connect the Skyfall Browser Companion extension in Chrome to mute individual tabs in the background." });
          return { ok: false, lane: "L2", error: "extension_not_connected" };
        }
        const res = await extensionBridge.request("tabs.mute", { muted: route.muted, query: route.query });
        const msg = res && res.ok
          ? `${res.muted ? "Muted" : "Unmuted"} "${res.title || "tab"}" (${Date.now() - t0} ms · 0 tokens).`
          : (res && res.error) || "No matching tab.";
        sendBar({ type: "say", text: msg });
        recordAndPushMetric({ lane: "L2", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: msg });
        return { ok: Boolean(res && res.ok), lane: "L2", data: res };
      }
      if (route.kind === "cdp_tabs") {
        const res = extConnected ? await extensionBridge.request("tabs.list", {}) : await discoverTabs(port);
        const tabs = (res && res.tabs) || [];
        const txt = tabs.length
          ? tabs.map((t, i) => `${i + 1}. ${t.title || t.url}`).join("\n")
          : `No connected browser tabs found. Pair the Skyfall Browser Companion extension or open Connected Chrome.`;
        sendBar({ type: "say", text: txt });
        recordAndPushMetric({ lane: "L2", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: `${tabs.length} tabs` });
        return { ok: Boolean(res && res.ok), lane: "L2", data: res };
      }
      if (route.kind === "cdp_inspect") {
        const res = await handleBridgeBrowser({ action: "inspect", limit: 50 });
        if (!res || !res.ok) {
          sendBar({ type: "say", text: res?.reply || res?.error || "Could not inspect this page." });
          return { ...res, ok: false, lane: "L2" };
        }
        const preview = (res.elements || []).slice(0, 12).map((e) => `@${e.n} ${e.name || e.role}`).join("\n");
        sendBar({ type: "say", text: [res.warning, `Found ${res.elements.length} items on this page:\n${preview}`].filter(Boolean).join("\n") });
        return { ok: true, lane: "L2", data: res };
      }
      if (route.kind === "cdp_act") {
        const blocked = readBlock();
        if (blocked) {
          sendBar({ type: "say", text: blocked.reply });
          return { ...blocked, lane: "L2" };
        }
        if (activeMode === "guide" || activeMode === "dry-run") {
          sendBar({ type: "say", text: `[${activeMode}] Would run Browser ${route.action} (${route.query || route.id || route.url})` });
          return { ok: true, lane: "L2" };
        }
        let res;
        if (extConnected) {
          res = route.action === "goto"
            ? await extensionBridge.request("tabs.goto", { url: route.url })
            : await extensionBridge.request("dom.act", route);
        } else {
          res = await actActiveTab(port, route, cfg);
        }
        if (route.action === "goto" && res && res.ok) {
          const observedUrl = (res.tab && res.tab.url) || res.url || res.observedUrl || "";
          if (!observedUrl) {
            res = { ...res, ok: false, verified: false, error: "url_observation_unavailable" };
          } else {
            const { doesUrlMatchExpectedTarget } = require("./verified-actions");
            const urlCheck = doesUrlMatchExpectedTarget(route.url, observedUrl, {
              redirectChain: res.redirectChain || null,
            });
            if (!urlCheck.matched) {
              res = { ...res, ok: false, verified: false, error: urlCheck.reason, observedUrl, reply: urlCheck.detail };
            } else {
              res = { ...res, verified: true, observedUrl };
            }
          }
        }
        sendBar({
          type: "say",
          text: res && res.ok
            ? `Browser ${route.action}: "${res.matchedName || route.url || "@" + route.id}" (${Date.now() - t0} ms · 0 tokens)`
            : `Browser ${route.action} didn't succeed: ${(res && res.error) || "unknown error"}`,
        });
        recordAndPushMetric({ lane: "L2", action: clean, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail: route.action });
        return { ok: Boolean(res && res.ok), lane: "L2", data: res };
      }
    } catch (err) {
      sendBar({ type: "say", text: `Browser error: ${err.message || err}` });
      return { ok: false, lane: "L2", error: String(err.message || err) };
    }
  }

  // ---------- Lane 3: Confirmed Shell Turbo Lane (explicit user approval required) ----------
  if (route && route.lane === "L3") {
    if (cfg.shellLaneEnabled === false) {
      sendBar({ type: "say", text: "PowerShell commands are turned off in Privacy & Settings." });
      return { ok: false, lane: "L3", error: "shell_disabled" };
    }
    const check = checkShellCommand(route.command);
    if (!check.allowed) {
      sendBar({ type: "say", text: `🛑 ${check.reason}` });
      recordAndPushMetric({ lane: "L3", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: check.reason });
      return { ok: false, lane: "L3", error: check.reason };
    }
    if (activeMode === "guide" || activeMode === "dry-run") {
      sendBar({ type: "say", text: `[${activeMode}] Would request approval to run PowerShell:\n${route.command}` });
      return { ok: true, lane: "L3" };
    }
    // ALWAYS require explicit approval in the isolated Anti-Clickjack Approval Card!
    const approved = await requestLocalApproval({
      summary: `Run PowerShell Command:\n\n${route.command}`,
      appLabel: "Windows PowerShell",
      hardGate: true,
    });
    if (!approved) {
      sendBar({ type: "say", text: "Command cancelled." });
      recordAndPushMetric({ lane: "L3", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "Cancelled" });
      return { ok: false, lane: "L3", error: "denied" };
    }
    const execStart = Date.now();
    const res = await executeConfirmedShell(route.command);
    const out = res.stdout || res.stderr || `(exit code ${res.exitCode})`;
    sendBar({ type: "say", text: `Command finished (${Date.now() - execStart} ms):\n${out.slice(0, 900)}` });
    recordAndPushMetric({ lane: "L3", action: clean, ok: res.ok, elapsedMs: Date.now() - execStart, detail: `exit ${res.exitCode}` });
    return { ok: res.ok, lane: "L3", output: out };
  }

  // ---------- Lane 4: Escalate to Streaming Multi-Model Vision Brain ----------
  if (cfg.zeroCloudMode && !sessionIsLocal) {
    const msg = `Zero-Cloud Mode is on: local Windows UIA, OCR, playbooks, and Browser DOM couldn't resolve "${clean.slice(0, 80)}" deterministically, and all remote AI model requests are blocked.`;
    sendBar({ type: "say", text: msg });
    recordAndPushMetric({ lane: "L0", action: clean, ok: false, elapsedMs: Date.now() - t0, detail: "zero_cloud_mode_blocked" });
    return {
      ok: false,
      lane: "L4",
      error: "zero_cloud_mode_active",
      zeroCloudBlocked: true,
      modelRequests: 0,
      reply: msg,
    };
  }
  if (!brain || !brain.verified) {
    return { ok: false, lane: "L4", error: "Skyfall is still connecting to your AI plan — try again in a second." };
  }
  if (isBusy || brainTaskActive) {
    sendBar({ type: "say", text: "Skyfall is still working on your last request — click Stop (or press Esc twice) first." });
    return { ok: false, lane: "L4", error: "busy" };
  }
  await refreshUiaSnapshot();
  if (privacyShieldState.shielded) {
    sendBar({ type: "say", text: `Paused for privacy (${privacyShieldState.reason}). Switch windows or turn off Privacy Shield to continue.` });
    return { ok: false, lane: "L4", error: "privacy_shielded" };
  }
  brainTaskActive = true;
  brainTaskEpoch = cancellationController.currentEpoch();
  if (win32 && typeof win32.getCursorPos === "function") {
    takeoverDetector.arm(win32.getCursorPos());
  }
  pendingL4Metric = {
    action: clean,
    startedAt: t0,
    provider: (brain && brain.brainInfo && brain.brainInfo.provider) || "vision",
    recorded: false,
  };
  if (visionBudget) visionBudget.beginTask(cfg.tokenMode || "eco");
  if (l4CapturePump) {
    await l4CapturePump.captureOnce({ force: true }).catch(() => {});
    l4CapturePump.start();
  }
  onBrainStart?.(brain);
  const sent = brain.sendText(clean, {
    session_generation: sessionManager.state.generation,
    instruction_revision: Math.max(1, sessionManager.currentRevision()),
  });
  if (!sent) {
    brainTaskActive = false;
    if (l4CapturePump) l4CapturePump.stop();
    if (visionBudget) visionBudget.endTask();
    finalizePendingL4Metric(false, "brain_send_failed");
    return { ok: false, lane: "L4", error: "Skyfall's vision connection wasn't ready — please try again." };
  }
  return { ok: true, lane: "L4" };
}

async function connectBrainFromSettings(opts = {}) {
  if (connectInFlight) {
    try {
      await connectInFlight;
    } catch {}
  }
  const run = _connectBrainFromSettingsImpl(opts);
  connectInFlight = run;
  try {
    return await run;
  } finally {
    if (connectInFlight === run) connectInFlight = null;
  }
}

async function _connectBrainFromSettingsImpl(opts = {}) {
  const cfg = store.getAll();
  activeMode = opts.modeOverride || cfg.mode || "background";
  isBusy = false;
  brainTaskActive = false;
  if (l4CapturePump) l4CapturePump.stop();
  if (visionBudget) visionBudget.endTask();
  sessionTargetApp = null;
  sessionIsLocal = false;
  brainReconnectBackoff.cancel();
  if (brain) await brain.stop();
  const currentBrain = new BrainClient();
  brain = currentBrain;

  currentBrain.on("log", (line) => {
    if (brain === currentBrain) sendBar({ type: "brain.log", line });
  });
  currentBrain.on("disconnected", (info) => {
    if (brain !== currentBrain) return;
    isBusy = false;
    brainTaskActive = false;
    if (l4CapturePump) l4CapturePump.stop();
    if (perceptionEngine) perceptionEngine.stopSession();
    if (visionBudget) visionBudget.endTask();
    finalizePendingL4Metric(false, (info && info.reason) || "disconnected");
    sessionTargetApp = null;
    sendBar({ type: "brain.disconnected", ...info });
    sendOverlay({ kind: "cursor", state: "idle" });
    // Self-heal Brain disconnects automatically with exponential backoff (0 timers while connected).
    if (!isQuitting && !SMOKE_MODE && !(info && info.intentional)) {
      brainReconnectBackoff.schedule(async (attempt) => {
        if (isQuitting) return true;
        crashShield.noteRecovery("brainReconnects", `Auto-reconnecting Brain (attempt ${attempt})`);
        try {
          await connectBrainFromSettings();
          return Boolean(brain && brain.verified);
        } catch (err) {
          crashShield.recordError("brain.reconnect", err);
          return false;
        }
      });
    }
  });

  // Skyfall Desktop is permanently silent (zero TTS / zero audio playback).
  // All spoken voice replies come exclusively from Antigravity.

  brain.on("msg:computer.label.updated", (data) => {
    currentLabel = data.label || "Idle";
    const low = currentLabel.toLowerCase();
    const state = low.includes("think")
      ? "thinking"
      : low.includes("work")
        ? "working"
        : low.includes("wait")
          ? "waiting"
          : low.includes("pause")
            ? "paused"
            : "idle";
    sendOverlay({ kind: "cursor", state, detail: data.detail || "" });
    sendBar({ type: "label", label: currentLabel, detail: data.detail || "" });
  });

  brain.on("msg:say", (data) => {
    sendBar({ type: "say", text: data.text || "" });
  });

  brain.on("msg:task.updated", (data) => {
    if (brain !== currentBrain) return;
    if (pendingL4Metric && data.turboIntent === true) pendingL4Metric.turboIntent = true;
    if (pendingL4Metric && data.usage && typeof data.usage === "object") {
      pendingL4Metric.usage = data.usage;
    }
    activeTask = data;
    if (data.state === "done") {
      isBusy = false;
      brainTaskActive = false;
      if (l4CapturePump) l4CapturePump.stop();
      if (perceptionEngine) perceptionEngine.stopSession();
      if (visionBudget) visionBudget.endTask();
      finalizePendingL4Metric(true, "", data.usage || null);
      sendOverlay({ kind: "cursor", state: "done" });
    } else if (data.state === "stopped" || data.state === "failed" || data.state === "cancelled" || data.state === "error") {
      isBusy = false;
      brainTaskActive = false;
      if (l4CapturePump) l4CapturePump.stop();
      if (perceptionEngine) perceptionEngine.stopSession();
      if (visionBudget) visionBudget.endTask();
      finalizePendingL4Metric(false, data.error || data.reason || data.state, data.usage || null);
      sendOverlay({ kind: "cursor", state: data.state === "failed" || data.state === "error" ? "error" : "paused" });
    }
    sendBar({ type: "task", task: data });
  });

  brain.on("msg:error", (data) => {
    if (brain !== currentBrain) return;
    isBusy = false;
    brainTaskActive = false;
    if (l4CapturePump) l4CapturePump.stop();
    if (visionBudget) visionBudget.endTask();
    finalizePendingL4Metric(false, (data && data.message) || "brain_error");
    sendOverlay({ kind: "cursor", state: "error", detail: data.message || "" });
    sendBar({ type: "error", code: data.code, message: data.message });
  });

  brain.on("msg:confirm.request", (data) => openApprovalPrompt(data));

  brain.on("msg:ink.draw", (data) => {
    sendOverlay({
      kind: "draw",
      op: data.shape === "rect" ? "box" : data.shape,
      rect: data.params && data.params.w ? data.params : null,
      x: data.params?.x,
      y: data.params?.y,
      r: data.params?.r,
      x1: data.params?.x1,
      y1: data.params?.y1,
      x2: data.params?.x2,
      y2: data.params?.y2,
      text: data.params?.text,
      color: data.color,
      ttlMs: data.ttl_ms || 5000,
    });
  });

  brain.on("msg:computer.safety.started", (data) => {
    if (data.target && lastFrameMapping) {
      const pt = mapFrameToScreen(data.target.x, data.target.y, lastFrameMapping);
      sendOverlay({ kind: "cursor", state: "thinking", x: pt.x, y: pt.y });
    }
  });

  brain.on("msg:live.state", (data) => sendBar({ type: "live.state", ...data }));
  brain.on("msg:live.transcript", (data) => sendBar({ type: "live.transcript", ...data }));
  brain.on("msg:live.activity", (data) => sendBar({ type: "live.activity", ...data }));

  brain.on("msg:ax.query", async (data) => {
    const snap = (await refreshUiaSnapshot()) || lastUiaSnapshot;
    const d = activeDisplay || getNormalizedDisplays()[0];
    const elements = (snap && snap.elements ? snap.elements : []).map((e) => ({
      n: e.n,
      role: e.role,
      title: e.title,
      enabled: Boolean(e.enabled),
      x: e.x,
      y: e.y,
      w: e.w,
      h: e.h,
    }));
    brain.sendAxResult({
      queryId: data.query_id,
      app: (snap && snap.appName) || null,
      elements,
      frame: [d.screenWidth, d.screenHeight],
    });
  });

  brain.on("msg:computer.commands", async (data) => {
    const rawCmds = data && Array.isArray(data.cmds) ? data.cmds : [];
    if (brain && brain.brainInfo && brain.brainInfo.proposals_v1 && !activeTask) {
      const waitUntil = Date.now() + 750;
      while (!activeTask && Date.now() < waitUntil) {
        await new Promise((r) => setTimeout(r, 25));
      }
    }
    const requireProposals = Boolean(brain && brain.brainInfo && brain.brainInfo.proposals_v1);
    const currentRevision = Math.max(1, sessionManager.currentRevision());
    const currentTaskId = activeTask
      ? String(activeTask.task_id ?? activeTask.id ?? activeTask.taskId ?? "")
      : "";
    const boundGeneration = sessionManager.state.generation;
    const bound = bindAndValidateBrainCommandBatch(data, {
      accumulator: proposalAccumulator,
      sessionId: brain ? brain.sessionId : null,
      sessionGeneration: sessionManager.state.generation,
      minInstructionRevision: currentRevision,
      maxInstructionRevision: currentRevision,
      currentObservationVersion: brain && brain.seq > 1 ? brain.seq - 1 : null,
      maxObservationLag: 24,
      requireProposals,
      currentTaskId,
      now: Date.now(),
    });
    if (!bound.ok) {
      if (rawCmds.length > 0) {
        brain.sendCommandResults(
          rawCmds.map((c) => ({
            cmd_id: c && c.cmd_id,
            ok: false,
            error: `invalid_proposal:${bound.reason}`,
          }))
        );
      }
      return;
    }
    if (bound.empty) return;

    const cmds = bound.derivedCmds;
    // Upgrade 23: Drop late AI responses from a cancelled or superseded epoch (zero resurrection!)
    if (!brainTaskActive || !cancellationController.isEpochCurrent(brainTaskEpoch)) {
      cancellationController.droppedLateCallbacks += 1;
      brain.sendCommandResults(cmds.map((c) => ({ cmd_id: c.cmd_id, ok: false, error: "cancelled_epoch" })));
      return;
    }
    const cfg = store.getAll();
    const shieldNow = getEffectiveShieldState();
    // Upgrade 21: Shared CentralActionAuthorizer across Brain L4 command batches (model can never self-approve!)
    for (let idx = 0; idx < cmds.length; idx++) {
      const c = cmds[idx];
      const rawC = rawCmds[idx] || c;
      const lineStr = String((c && c.line) || "");
      const auth = actionAuthorizer.authorize({
        lane: "L4",
        command: lineStr,
        mode: activeMode,
        driveConsent: Boolean(cfg.driveConsent),
        confirmationsEnabled: cfg.confirmations !== false,
        readOnlyScope: Boolean(readOnlyScope),
        privacyShielded: Boolean(shieldNow && shieldNow.shielded),
        approvalFromModel: Boolean(rawC && (rawC.approved || rawC.userApproved)),
      });
      if (!auth.allowed) {
        brain.sendCommandResults(cmds.map((x) => ({ cmd_id: x.cmd_id, ok: false, error: auth.category })));
        return;
      }
      if (auth.requiresApproval) {
        const ok = await requestLocalApproval({
          summary: `AI Vision Action:\n${redactActionSummary(lineStr)}`,
          appLabel: (lastUiaSnapshot && lastUiaSnapshot.appName) || "AI Vision",
          hardGate: Boolean(auth.hardGate),
        });
        if (!ok || !brainTaskActive || !cancellationController.isEpochCurrent(brainTaskEpoch)) {
          brain.sendCommandResults(cmds.map((x) => ({ cmd_id: x.cmd_id, ok: false, error: ok ? "cancelled_epoch" : "denied" })));
          return;
        }
        const postApprovalRevision = Math.max(1, sessionManager.currentRevision());
        const postApprovalTaskId = activeTask
          ? String(activeTask.task_id ?? activeTask.id ?? activeTask.taskId ?? "")
          : "";
        if (
          postApprovalRevision !== currentRevision ||
          String(postApprovalTaskId) !== String(currentTaskId) ||
          Number(sessionManager.state.generation) !== Number(boundGeneration)
        ) {
          brain.sendCommandResults(cmds.map((x) => ({ cmd_id: x.cmd_id, ok: false, error: "stale_after_approval" })));
          return;
        }
        if (requireProposals) {
          const rebound = bindAndValidateBrainCommandBatch(data, {
            accumulator: new StreamedProposalAccumulator(),
            sessionId: brain ? brain.sessionId : null,
            sessionGeneration: sessionManager.state.generation,
            minInstructionRevision: postApprovalRevision,
            maxInstructionRevision: postApprovalRevision,
            currentObservationVersion: brain && brain.seq > 1 ? brain.seq - 1 : null,
            maxObservationLag: 24,
            requireProposals,
            currentTaskId: postApprovalTaskId,
            now: Date.now(),
          });
          if (!rebound.ok) {
            brain.sendCommandResults(cmds.map((x) => ({ cmd_id: x.cmd_id, ok: false, error: `invalid_proposal:${rebound.reason}` })));
            return;
          }
        }
      }
    }
    const preExecRevision = Math.max(1, sessionManager.currentRevision());
    const preExecTaskId = activeTask
      ? String(activeTask.task_id ?? activeTask.id ?? activeTask.taskId ?? "")
      : "";
    if (requireProposals) {
      const liveBound = bindAndValidateBrainCommandBatch(data, {
        accumulator: new StreamedProposalAccumulator(),
        sessionId: brain ? brain.sessionId : null,
        sessionGeneration: sessionManager.state.generation,
        minInstructionRevision: preExecRevision,
        maxInstructionRevision: preExecRevision,
        currentObservationVersion: brain && brain.seq > 1 ? brain.seq - 1 : null,
        maxObservationLag: 24,
        requireProposals,
        currentTaskId: preExecTaskId,
        now: Date.now(),
      });
      if (!liveBound.ok) {
        brain.sendCommandResults(cmds.map((c) => ({ cmd_id: c.cmd_id, ok: false, error: `invalid_proposal:${liveBound.reason}` })));
        return;
      }
    }
    if (visionBudget) {
      const estTok = (store && store.getAll().tokenMode) === "max" ? 2100 : 1100;
      const check = visionBudget.consumeStep(cmds.length, estTok);
      if (!check.allowed) {
        brain.sendCommandResults(cmds.map((c) => ({ cmd_id: c.cmd_id, ok: false, error: "vision_budget_exceeded" })));
        sendBar({ type: "say", text: `Stopped automatically: ${check.reason}.` });
        recordAndPushMetric({ lane: "L4", action: "vision budget guard", ok: false, elapsedMs: 0, detail: check.reason });
        triggerHardStop("vision_budget");
        return;
      }
    }
    isBusy = true;
    const aiBatchToken = cancellationController.createOperationToken({
      operationId: currentTaskId || null,
      source: "brain_commands",
    });
    const aiOwnerId = currentTaskId || aiBatchToken.id;
    const t0 = Date.now();
    try {
      const results = await operationContextStore.run({ token: aiBatchToken, ownerId: aiOwnerId }, () =>
        executor.executeBatch(cmds, activeMode, { token: aiBatchToken, ownerId: aiOwnerId })
      );
      brain.sendCommandResults(results);
      recordAndPushMetric({
        lane: "L4",
        action: cmds.map((c) => c.line).join("; "),
        ok: results.every((r) => r.ok),
        elapsedMs: Date.now() - t0,
        detail: `${results.length} step(s)`,
      });
      sendBar({ type: "commands.done", count: results.length, ok: results.every((r) => r.ok) });
    } finally {
      aiBatchToken.unregister();
      isBusy = false;
    }
  });

  executor = new CommandExecutor({
    win32,
    uiaClient: uia,
    overlaySink: sendOverlay,
    clipboard,
    shell,
    clockNow: () => brain.clockNow(),
    selfPid: process.pid,
  });

  const keyEnv = store.buildBrainKeyEnv();
  const providerSpec = cfg.provider || "fake:demo";
  // Zero mic/STT contention: Antigravity handles all voice transcription natively.
  await brain.startBrain({
    provider: providerSpec,
    decider: resolveDecider(cfg),
    stt: "off",
    voiceName: cfg.voiceName || "Kore",
    keyEnv,
  });

  const displaysPayload = getNormalizedDisplays().map((d, idx) => ({
    id: (Number(d.id) >>> 0) || idx + 1,
    width_pt: d.logicalWidth,
    height_pt: d.logicalHeight,
    scale: d.scale,
    origin: [d.logicalX, d.logicalY],
  }));

  const boundTargetApp = cfg.captureMode === "app" && cfg.targetApp ? cfg.targetApp.appName : null;
  const sessionMode = opts.modeOverride || (cfg.provider === "fake:demo" ? "dry-run" : activeMode);
  const sessionOpts = {
    displays: displaysPayload,
    mode: sessionMode,
    driveConsent: Boolean(cfg.driveConsent),
    confirmations: Boolean(cfg.confirmations),
    capture: cfg.captureMode || "screen",
    targetApp: boundTargetApp,
    capabilities: ["ax.query", "ax.elements", "draw", "routines", "proposals.v1"],
    sessionGeneration: sessionManager.state.generation,
    instructionRevision: Math.max(1, sessionManager.currentRevision()),
  };
  let info = null;
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      info = await brain.connectSession(sessionOpts);
      break;
    } catch (err) {
      const retryable = err && (err.code === "ECONNREFUSED" || /ECONNREFUSED/i.test(String(err.message || "")));
      if (!retryable || attempt === 14) throw err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  proposalAccumulator.resetForSession(brain.sessionId || (info && info.session) || "brain", sessionManager.state.generation);

  const providerLow = String(cfg.provider || "").trim().toLowerCase();
  sessionTargetApp = boundTargetApp;
  sessionIsLocal = providerLow.startsWith("ollama:") || providerLow.startsWith("lmstudio:");
  brainTaskActive = false;
  if (l4CapturePump) l4CapturePump.stop();
  if (visionBudget) visionBudget.endTask();

  const currentSettings = store.getAll();
  if (desktopBridge) desktopBridge.setBrainPort(brain.port);
  sendBar({
    type: "brain.connected",
    info,
    port: brain.port,
    mode: activeMode,
    settings: currentSettings,
    planLabel: formatPlanLabel(currentSettings.provider),
  });
  return info;
}

async function executeLiveUndo({ onlyIfRecentMs = 0 } = {}) {
  const entry = followUpMemory ? followUpMemory.latestActionable({ maxAgeMs: onlyIfRecentMs }) : null;
  if (!entry) {
    return {
      ok: false,
      status: "nothing_to_undo",
      error: "nothing_to_undo",
      reply: "No recent action in short-term memory to undo.",
    };
  }
  if (entry.reversibility !== "reversible") {
    return {
      ok: false,
      status: "completed_irreversible",
      error: "irreversible_action",
      entry,
      reply: `"${entry.command}" already completed and cannot be undone automatically.`,
    };
  }
  if (entry.kind === "organize_folder" || (entry.undoSpec && entry.undoSpec.type === "organize_undo")) {
    const res = await handleBridgeOrganize({ action: "undo" });
    if (res && res.ok) followUpMemory.markUndone(entry.id);
    return {
      ok: Boolean(res && res.ok),
      status: res && res.ok ? "undone_reversible" : "undo_failed",
      entry,
      reply: (res && res.reply) || `Reverted "${entry.command}".`,
    };
  }
  if (entry.kind === "type_text") {
    if (entry.hwnd && uia) {
      await uia.focusApp({ hwnd: entry.hwnd, selfPid: process.pid }).catch(() => {});
    }
    const res = executor
      ? await executor.executeOne({ cmd_id: `undo_${Date.now()}`, line: "press ctrl+z" }, activeMode)
      : { ok: false, error: "executor_unavailable" };
    if (res && res.ok) followUpMemory.markUndone(entry.id);
    return {
      ok: Boolean(res && res.ok),
      status: res && res.ok ? "undone_reversible" : "undo_failed",
      entry,
      reply: res && res.ok ? `Undid typing from "${entry.command}".` : `Couldn't undo typing: ${(res && res.error) || "failed"}`,
    };
  }
  if (entry.kind === "audio_mute" && entry.undoSpec && typeof entry.undoSpec.previousMuted === "boolean") {
    const res = await handleBridgeAudio({ action: "mute", muted: entry.undoSpec.previousMuted });
    if (res && res.ok) followUpMemory.markUndone(entry.id);
    return {
      ok: Boolean(res && res.ok),
      status: res && res.ok ? "undone_reversible" : "undo_failed",
      entry,
      reply: (res && res.reply) || `Restored audio mute state.`,
    };
  }
  if (entry.undoSpec && entry.undoSpec.type === "focus_previous" && entry.undoSpec.hwnd && uia) {
    const res = await uia.focusApp({ hwnd: entry.undoSpec.hwnd, selfPid: process.pid });
    if (res && res.ok) followUpMemory.markUndone(entry.id);
    return {
      ok: Boolean(res && res.ok),
      status: res && res.ok ? "undone_reversible" : "undo_failed",
      entry,
      reply: res && res.ok ? `Returned to previous window (${res.appName || "window"}).` : "Previous window is no longer open.",
    };
  }
  // Fallback for focus/window switches using previous memory entry
  const list = followUpMemory.list({ newestFirst: true });
  const prevWin = list.find((e) => e.id !== entry.id && e.hwnd && e.hwnd !== entry.hwnd);
  if (prevWin && uia) {
    const res = await uia.focusApp({ hwnd: prevWin.hwnd, selfPid: process.pid });
    if (res && res.ok) {
      followUpMemory.markUndone(entry.id);
      return {
        ok: true,
        status: "undone_reversible",
        entry,
        reply: `Switched back to ${res.appName || prevWin.appName}.`,
      };
    }
  }
  return {
    ok: false,
    status: "undo_unavailable",
    error: "undo_unavailable",
    entry,
    reply: `No automatic undo path is available for "${entry.command}".`,
  };
}

function getAuthoritativeHeldInputState() {
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();
  if (!win32 || (typeof win32.getHeldInputState !== "function" && typeof win32.heldNames !== "function")) {
    return {
      ok: false,
      available: false,
      heldCount: null,
      heldInputs: null,
      cleanupOk: false,
      unresolvedCount: null,
      unresolvedInputs: null,
      observedAt: nowIso,
      observedAtMs: nowMs,
      source: "unavailable",
      error: "native_input_driver_unavailable",
    };
  }
  if (typeof win32.getHeldInputState === "function") {
    try {
      const st = win32.getHeldInputState();
      if (
        !st ||
        typeof st !== "object" ||
        st.ok !== true ||
        st.available !== true ||
        !Number.isInteger(st.heldCount) ||
        st.heldCount < 0 ||
        !Array.isArray(st.heldInputs) ||
        st.heldInputs.length !== st.heldCount
      ) {
        return {
          ok: false,
          available: false,
          heldCount: null,
          heldInputs: null,
          cleanupOk: false,
          unresolvedCount: null,
          unresolvedInputs: null,
          observedAt: nowIso,
          observedAtMs: nowMs,
          source: "win32",
          error: (st && st.error) || "invalid_held_input_observation",
        };
      }
      return {
        ...st,
        observedAt: st.observedAt || nowIso,
        observedAtMs: Number(st.observedAtMs) > 0 ? Number(st.observedAtMs) : nowMs,
      };
    } catch (err) {
      return {
        ok: false,
        available: false,
        heldCount: null,
        heldInputs: null,
        cleanupOk: false,
        unresolvedCount: null,
        unresolvedInputs: null,
        observedAt: nowIso,
        observedAtMs: nowMs,
        source: "win32",
        error: String((err && err.message) || "held_input_query_failed"),
      };
    }
  }
  try {
    const names = win32.heldNames();
    if (!Array.isArray(names)) {
      return {
        ok: false,
        available: false,
        heldCount: null,
        heldInputs: null,
        cleanupOk: false,
        unresolvedCount: null,
        unresolvedInputs: null,
        observedAt: nowIso,
        observedAtMs: nowMs,
        source: "win32",
        error: "invalid_held_names_array",
      };
    }
    const cleanup = typeof win32.cleanupStatus === "function" ? win32.cleanupStatus() : null;
    const failed = cleanup && Array.isArray(cleanup.failed) ? [...cleanup.failed] : [];
    const unresolved = Array.from(new Set([...names, ...failed]));
    const cleanupOk = Boolean((!cleanup || cleanup.ok !== false) && failed.length === 0);
    return {
      ok: true,
      available: true,
      heldCount: names.length,
      heldInputs: [...names],
      cleanupOk,
      cleanupStatus: (cleanup && cleanup.status) || "clean",
      failedReleases: failed,
      unresolvedCount: unresolved.length,
      unresolvedInputs: unresolved,
      retryAttempts: Number((cleanup && cleanup.retryAttempts) || 0),
      observedAt: nowIso,
      observedAtMs: nowMs,
      source: "win32",
    };
  } catch (err) {
    return {
      ok: false,
      available: false,
      heldCount: null,
      heldInputs: null,
      cleanupOk: false,
      unresolvedCount: null,
      unresolvedInputs: null,
      observedAt: nowIso,
      observedAtMs: nowMs,
      source: "win32",
      error: String((err && err.message) || "held_names_query_failed"),
    };
  }
}

function handleBridgeStop(body = {}) {
  const released = triggerHardStop("mcp");
  const cancelEpoch = cancellationController.currentEpoch();
  const cleanup = (released && released.cleanup) || {
    ok: !(released && released.ok === false),
    status: (released && released.status) || "clean",
    released: Array.isArray(released) ? [...released] : [],
    alreadyReleased: (released && released.alreadyReleased) || [],
    failed: (released && released.failed) || [],
    remaining: (released && released.remaining) || [],
    retryAttempts: (released && released.retryAttempts) || 0,
  };
  const rawInvalid = Boolean(
    (body && body.rawOperationIdInvalid) ||
      (body &&
        body.operationId !== undefined &&
        body.operationId !== null &&
        !isValidOperationId(body.operationId))
  );
  const reqOpId = !rawInvalid && body && typeof body.operationId === "string" ? body.operationId : null;
  const corr = operationTracker.correlateStopReport({
    cancelEpoch,
    requestedOperationId: reqOpId,
    rawOperationIdInvalid: rawInvalid,
  });
  const heldInput = getAuthoritativeHeldInputState();
  return {
    ok: cleanup.ok !== false,
    stopped: true,
    ...(corr.correlatedOperationId ? { operationId: corr.correlatedOperationId } : {}),
    ...(corr.requestedOperationId !== null ? { requestedOperationId: corr.requestedOperationId } : {}),
    ...(corr.requestedOperationAffected !== null ? { requestedOperationAffected: corr.requestedOperationAffected } : {}),
    ...(corr.requestedOperationInterrupted !== null
      ? { requestedOperationInterrupted: corr.requestedOperationInterrupted }
      : {}),
    ...(corr.requestedOperationState !== null ? { requestedOperationState: corr.requestedOperationState } : {}),
    affectedOperationIds: corr.affectedOperationIds,
    interruptedOperationIds: corr.interruptedOperationIds,
    cancelledQueuedOperationIds: corr.cancelledQueuedOperationIds,
    ...(cleanup.ok === false ? { error: "input_release_failed" } : {}),
    released: Array.isArray(released) ? [...released] : [],
    cleanup,
    heldInput,
    cancelEpoch,
  };
}

async function handleBridgeDo(opts = {}) {
  const rawOperationId = opts && Object.prototype.hasOwnProperty.call(opts, "operationId") ? opts.operationId : null;
  const preRoute = classifyCommand(opts && opts.command);
  if (preRoute && preRoute.kind === "correction_stop") {
    if (rawOperationId !== null && rawOperationId !== undefined) {
      if (!isValidOperationId(rawOperationId)) {
        return {
          ok: false,
          error: "invalid_operation_id",
          reply: "operationId must be a 1..128 character string matching [A-Za-z0-9._:-].",
          targetedWindow: null,
        };
      }
      const existing = operationTracker.getRecord(rawOperationId);
      if (existing && !existing.terminal) {
        return {
          ok: false,
          error: "duplicate_active_operation_id",
          reply: `operationId "${rawOperationId}" is already active (${existing.state}).`,
          targetedWindow: null,
        };
      }
    }
    // Execute stop immediately BEFORE the queue so it never waits behind active typing or escalates to AI.
    const stopOut = await dispatchUserCommand(opts.command, { mode: opts.mode || null });
    const stopBegin = operationTracker.beginOperation({
      operationId: rawOperationId,
      commandSummary: redactActionSummary(opts && opts.command),
      arrivalEpoch: cancellationController.currentEpoch(),
    });
    const stopOpId = stopBegin.ok ? stopBegin.operationId : rawOperationId || operationTracker.generateOperationId("op");
    if (stopBegin.ok) {
      operationTracker.markExecuting(stopOpId, cancellationController.currentEpoch());
      operationTracker.finalizeOperation(stopOpId, {
        ok: true,
        cancelled: false,
        cancelledBeforeExecution: false,
        completedBeforeStop: true,
        currentEpoch: cancellationController.currentEpoch(),
      });
    }
    return {
      ...stopOut,
      ok: true,
      stopped: true,
      operationId: stopOpId,
      targetedWindow: null,
    };
  }

  const opBegin = operationTracker.beginOperation({
    operationId: rawOperationId,
    commandSummary: redactActionSummary(opts && opts.command),
    arrivalEpoch: cancellationController.currentEpoch(),
  });
  if (!opBegin.ok) {
    if (opBegin.error === "duplicate_active_operation_id") {
      return {
        ok: false,
        error: "duplicate_active_operation_id",
        reply: `operationId "${rawOperationId}" is already active (${opBegin.activeState || "executing"}).`,
        targetedWindow: null,
      };
    }
    return {
      ok: false,
      error: "invalid_operation_id",
      reply: "operationId must be a 1..128 character string matching [A-Za-z0-9._:-].",
      targetedWindow: null,
    };
  }
  const opId = opBegin.operationId;
  const opToken = cancellationController.createOperationToken({
    operationId: opId,
    source: "bridge_do",
  });
  let out;
  try {
    out = await operationContextStore.run({ token: opToken, ownerId: opId }, () =>
      handleBridgeDoInner({ ...opts, operationId: opId, token: opToken })
    );
  } finally {
    opToken.unregister();
  }
  const isQueuedCancel = Boolean(
    (out && out.cancelledBeforeExecution === true) ||
      (out && out.error === "cancelled_by_stop" && !(out && out.partialProgress && out.partialProgress.started)) ||
      (opBegin.record && opBegin.record.cancelledBeforeExecution === true)
  );
  const outExplicitlyCancelled = Boolean(
    out &&
      (out.cancelled === true ||
        out.interrupted === true ||
        out.error === "cancelled" ||
        out.error === "cancelled_by_stop" ||
        out.error === "interrupted" ||
        out.error === "interrupted_while_composing" ||
        out.error === "aborted")
  );
  const completedBeforeStop = Boolean(
    !isQueuedCancel && !outExplicitlyCancelled && out && out.ok === true
  );
  const isCancelled = Boolean(
    !completedBeforeStop &&
      (isQueuedCancel || outExplicitlyCancelled || opToken.cancelled || operationTracker.isCancelled(opId))
  );
  const finalRec = operationTracker.finalizeOperation(opId, {
    ok: Boolean(out && out.ok && !isCancelled),
    cancelled: isCancelled,
    cancelledBeforeExecution: isQueuedCancel,
    completedBeforeStop,
    currentEpoch: cancellationController.currentEpoch(),
  });
  if (!isCancelled) {
    return {
      ...out,
      operationId: opId,
    };
  }
  const heldInput = getAuthoritativeHeldInputState();
  const effectiveEpoch =
    (finalRec && finalRec.affectedByEpoch) ||
    opToken.cancelledAtEpoch ||
    (out && out.cancelEpoch) ||
    cancellationController.currentEpoch();
  const insertedChars = Number(
    (out && typeof out.insertedChars === "number"
      ? out.insertedChars
      : out && out.partialProgress && typeof out.partialProgress.insertedChars === "number"
        ? out.partialProgress.insertedChars
        : 0) || 0
  );
  const partialStarted = Boolean(
    !isQueuedCancel &&
      (insertedChars > 0 || Boolean(out && out.partialProgress && out.partialProgress.started))
  );
  return {
    ...out,
    ok: false,
    cancelled: true,
    interrupted: Boolean(!isQueuedCancel && (partialStarted || (finalRec && finalRec.interrupted))),
    cancelledBeforeExecution: isQueuedCancel,
    cancellationState: isQueuedCancel ? "cancelled_before_execution" : "cancelled_during_execution",
    error: isQueuedCancel ? "cancelled_by_stop" : (out && out.error && out.error !== "Done" ? out.error : "cancelled"),
    cancelReason: (finalRec && finalRec.cancelReason) || opToken.reason || "cancelled",
    cancelEpoch: effectiveEpoch,
    operationId: opId,
    insertedChars,
    partialProgress: {
      started: partialStarted,
      insertedChars,
    },
    ...(finalRec && finalRec.cleanup ? { cleanup: finalRec.cleanup } : {}),
    heldInput,
    targetedWindow: null,
  };
}

async function handleBridgeDoInner({
  command,
  mode,
  fromHook = false,
  allowDuplicate = false,
  expectedDestination = null,
  operationId = null,
  token = null,
}) {
  const t0 = Date.now();
  const cfg = store.getAll();
  const route = classifyCommand(command);
  const hadExplicitCallerTarget = expectedDestination !== undefined && expectedDestination !== null;
  if (hadExplicitCallerTarget) {
    const validatedTarget = validateExpectedTarget(expectedDestination, { allowEmptyOptionals: true });
    if (!validatedTarget.ok) {
      return {
        ok: false,
        error: validatedTarget.error,
        reply: validatedTarget.reply,
        targetedWindow: null,
        elapsedMs: Date.now() - t0,
      };
    }
    expectedDestination = { ...validatedTarget.target, explicitCallerTarget: true };
  }
  if (!fromHook && !allowDuplicate && instructionStream && !(route && route.kind === "followup_repeat")) {
    const hookHit = instructionStream.findRecentHookDispatch(command);
    if (hookHit) {
      const resolvedHit = hookHit.inFlight && hookHit.promise ? await hookHit.promise : hookHit.result;
      if (resolvedHit && resolvedHit.ok) {
        return {
          ...resolvedHit,
          deduplicated: true,
          deduplicatedFrom: "antigravity_hook",
          elapsedMs: Date.now() - t0,
        };
      }
    }
  }
  if (
    manualShieldPaused &&
    !(route && (route.kind === "browser_tabs_list" || route.kind === "followup_list" || route.kind === "correction_stop" || isReleaseOnly(route)))
  ) {
    return {
      ok: false,
      error: "privacy_shield_paused",
      reply: "Skyfall is paused by Privacy Shield. Resume Privacy Shield to run desktop actions.",
      targetedWindow: null,
      elapsedMs: Date.now() - t0,
    };
  }
  if (mode === "drive" && !cfg.driveConsent) {
    return {
      ok: false,
      error: "Full Control (drive) mode is off in Skyfall Privacy & Settings. Use Hands-Free mode or enable Allow Full Control in Skyfall.",
      targetedWindow: null,
    };
  }
  if (mode && !["dry-run", "background", "drive", "guide"].includes(mode)) {
    return { ok: false, error: `Invalid mode: ${mode}`, targetedWindow: null };
  }

  const lockKeys = resolveResourceLocks(route, {
    activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
    command,
  });
  const lockKey = lockKeys[0] || resolveLockKey(route, {
    activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
    command,
  });
  sessionManager.updateGoal(command);
  const isWorkflowReplay = Boolean(workflows && workflows.match(command));
  const requiresBinding = !isReleaseOnly(route) && (isWorkflowReplay || routeRequiresTargetBinding(route));

  if (
    requiresBinding &&
    route &&
    ((route.kind === "spatial_window" && isSpatialMutation(route)) || route.kind === "monitor_window_move")
  ) {
    const winsRes =
      uia && typeof uia.windows === "function"
        ? await uia.windows({ selfPid: process.pid, includeMinimized: route.kind === "monitor_window_move" }).catch(() => null)
        : null;
    if (!winsRes || winsRes.ok !== true || !Array.isArray(winsRes.windows)) {
      return {
        ok: false,
        error: "missing_destination_evidence",
        reply: "Open windows could not be verified before executing spatial window action.",
        targetedWindow: null,
        elapsedMs: Date.now() - t0,
      };
    }
    const arrivalFg = Number(
      (win32 && typeof win32.getForegroundHwnd === "function" ? win32.getForegroundHwnd() : 0) ||
        winsRes.foregroundHwnd ||
        0
    );
    let recipient = null;
    if (route.kind === "monitor_window_move") {
      const plan = resolveMonitorWindowMove(winsRes.windows, getNormalizedDisplays(), {
        windowQuery: route.windowQuery,
        monitorQuery: route.monitorQuery,
        foregroundHwnd: arrivalFg,
      });
      if (!plan.ok || !plan.window) {
        return {
          ok: false,
          error: plan.error || "window_not_found",
          reply:
            plan.error && plan.error.startsWith("display_not_found")
              ? `Couldn't find display "${route.monitorQuery}".`
              : `Couldn't find window "${route.windowQuery}" to move.`,
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
      recipient = plan.window;
    } else {
      const resolved = resolveSpatialWindow(winsRes.windows, {
        direction: route.direction,
        anchorQuery: route.anchorQuery,
        foregroundHwnd: arrivalFg,
      });
      if (!resolved.ok || !resolved.target) {
        return {
          ok: false,
          error: resolved.error || "no_match",
          reply: route.anchorQuery
            ? `Couldn't find an open window ${route.direction} ${route.anchorQuery}.`
            : `Couldn't find an open window ${route.direction}.`,
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
      recipient = resolved.target;
    }
    if (expectedDestination && expectedDestination.explicitCallerTarget) {
      if (expectedDestination.hwnd && Number(recipient.hwnd) !== Number(expectedDestination.hwnd)) {
        return {
          ok: false,
          error: "destination_window_mismatch",
          reply: "Resolved window target conflicts with the authorized target window.",
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
      if (expectedDestination.pid && Number(recipient.pid || 0) && Number(recipient.pid) !== Number(expectedDestination.pid)) {
        return {
          ok: false,
          error: "destination_pid_mismatch",
          reply: "Resolved window target PID conflicts with the authorized target window.",
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
    }
    expectedDestination = {
      hwnd: Number(recipient.hwnd || 0),
      pid: Number(recipient.pid || 0),
      appName: String(recipient.appName || ""),
      processName: String(recipient.appName || "").toLowerCase(),
      windowTitle: String(recipient.title || ""),
      windowId: cleanSuppliedWindowId(recipient.windowId, recipient.hwnd) || "",
      spatialBoundTarget: true,
      explicitCallerTarget: hadExplicitCallerTarget,
      arrivalForegroundHwnd: arrivalFg,
      ...(route.kind === "spatial_window"
        ? { spatialSpec: { direction: route.direction, anchorQuery: route.anchorQuery } }
        : {}),
    };
  } else if (requiresBinding) {
    if (expectedDestination) {
      const arrivalCheck = await authorizeBoundDestination(expectedDestination, {
        routeKind: (route && route.kind) || "bridge_do",
      });
      if (!arrivalCheck.ok) {
        return {
          ok: false,
          error: arrivalCheck.error || "destination_changed",
          reply: arrivalCheck.reply || "Authorized target window is closed, replaced, or no longer active.",
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
    } else {
      const arrivalFresh = await readFreshDestinationEvidence();
      if (!arrivalFresh.ok) {
        return {
          ok: false,
          error: arrivalFresh.error || "missing_destination_evidence",
          reply: arrivalFresh.reply || "Active target window could not be verified before executing command.",
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
      expectedDestination = captureDestinationBinding(arrivalFresh.observation || arrivalFresh, {
        sessionGeneration: sessionManager && sessionManager.state ? sessionManager.state.generation : null,
        instructionRevision:
          sessionManager && typeof sessionManager.currentRevision === "function" ? sessionManager.currentRevision() : null,
        cancellationEpoch: cancellationController ? cancellationController.currentEpoch() : null,
      });
      if (!expectedDestination) {
        return {
          ok: false,
          error: "missing_destination_evidence",
          reply: "Could not bind to the active target window before executing command.",
          targetedWindow: null,
          elapsedMs: Date.now() - t0,
        };
      }
    }
  }
  const sessionActionId = sessionManager.enqueuePendingAction({ command, lockKeys });

  const runCore = async (queueCtx = {}) => {
    const taskToken = (queueCtx && queueCtx.token) || token;
    const isOpCancelledNow = () => Boolean((token && token.cancelled) || (taskToken && taskToken.cancelled));
    if ((operationId && operationTracker.isCancelled(operationId)) || isOpCancelledNow()) {
      const rec = operationId ? operationTracker.getRecord(operationId) : null;
      sessionManager.completeAction({
        actionId: sessionActionId,
        command,
        lane: (route && route.lane) || "L0",
        ok: false,
        elapsedMs: Date.now() - t0,
        verified: false,
        verifyStatus: "cancelled",
        verifySignal: "cancelled_before_execution",
        verifyDetail: "Cancelled while queued before execution",
      });
      return {
        ok: false,
        cancelled: true,
        cancelledBeforeExecution: true,
        interrupted: false,
        error: "cancelled_by_stop",
        cancelEpoch: (rec && rec.affectedByEpoch) || (token && token.cancelledAtEpoch) || cancellationController.currentEpoch(),
        ...(operationId ? { operationId: String(operationId) } : {}),
        targetedWindow: null,
        elapsedMs: Date.now() - t0,
      };
    }
    const execEpochNow = cancellationController.currentEpoch();
    if (operationId) {
      operationTracker.markExecuting(operationId, execEpochNow);
    }
    const prevMode = activeMode;
    const looksLikePointOrGuide = /^(?:point\b|highlight\b|show me\b|demo\b|showcase\b)/i.test(command);
    // When Antigravity calls /v1/do without an explicit mode, execute immediately in "drive"
    // (when driveConsent is true) or "background" instead of silently dry-running in Preview mode.
    const desiredMode =
      mode ||
      (looksLikePointOrGuide
        ? prevMode === "guide"
          ? "guide"
          : "background"
        : cfg.driveConsent
          ? "drive"
          : "background");
    activeMode = desiredMode;

    let switchedBrainMode = false;
    const isL4Candidate = !route && splitCompoundCommand(command).length === 1 && !(workflows && workflows.match(command));
    if (
      isL4Candidate &&
      desiredMode !== "dry-run" &&
      brain &&
      brain.verified &&
      brain.brainInfo &&
      brain.brainInfo.mode !== desiredMode &&
      !String(cfg.provider || "").startsWith("fake:")
    ) {
      try {
        store.update({ mode: desiredMode });
        await connectBrainFromSettings({ modeOverride: desiredMode });
        switchedBrainMode = true;
      } catch {}
    }

    const replies = [];
    return replyCollectorStore.run(replies, async () => {
      let cancelWait;
      let actionCompletedInSession = false;
      sessionManager.guard.consumeAction(1);
      try {
        let waitForBrainTask = null;
        const onBrainStart = (activeBrain) => {
          waitForBrainTask = new Promise((resolve) => {
            let settled = false;
            const finish = (payload) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              activeBrain.removeListener("msg:task.updated", onTask);
              activeBrain.removeListener("msg:error", onErr);
              activeBrain.removeListener("disconnected", onDisc);
              resolve(payload);
            };
            cancelWait = () => finish({ done: false });
            const onTask = (d) => {
              if (!d || !d.state) return;
              if (d.state === "done") {
                finish({ done: true, state: "done", task: d });
              } else if (d.state === "stopped" || d.state === "failed" || d.state === "cancelled" || d.state === "error") {
                const noteText = Array.isArray(d.notes) && d.notes.length ? d.notes.join("; ") : "";
                finish({
                  done: false,
                  state: d.state,
                  task: d,
                  error: d.error || d.reason || noteText || `Action ${d.state} before finishing.`,
                });
              }
            };
            const onErr = (e) => finish({ done: false, error: (e && e.message) || "Vision engine error." });
            const onDisc = (info) =>
              finish({
                done: false,
                disconnected: true,
                error: `Vision connection closed before finishing${info && info.reason ? ` (${info.reason})` : ""}.`,
              });
            const timer = setTimeout(() => {
              brainTaskActive = false;
              isBusy = false;
              if (taskToken && typeof taskToken.cancel === "function") taskToken.cancel("l4_timeout");
              if (token && typeof token.cancel === "function") token.cancel("l4_timeout");
              const l4Owner = operationId || (token && token.id) || null;
              if (l4Owner && win32 && typeof win32.releaseOwnedBy === "function") {
                win32.releaseOwnedBy(l4Owner);
              }
              if (l4CapturePump) l4CapturePump.stop();
              if (visionBudget) visionBudget.endTask();
              finalizePendingL4Metric(false, "timeout_25s");
              finish({
                done: false,
                timedOut: true,
                error: "Timed out after 25 seconds before finishing the action.",
              });
            }, 25000);
            activeBrain.on("msg:task.updated", onTask);
            activeBrain.on("msg:error", onErr);
            activeBrain.on("disconnected", onDisc);
          });
        };

        const beforeSnap = lastUiaSnapshot ? { ...lastUiaSnapshot } : null;
        if (beforeSnap) sessionManager.updateObservation(beforeSnap);
        const injectingRoute = Boolean(
          route &&
            /^(?:type_text|compose_text|chord|key_hold|mouse_local|scroll|uia_click_named|uia_number|cursor_point)$/.test(
              route.kind || ""
            )
        );
        if (injectingRoute && uia && typeof uia.takeover === "function") {
          const armRes = await uia.takeover({ mode: "arm" }).catch(() => null);
          takeoverDetector.arm(
            win32 && typeof win32.getCursorPos === "function" ? win32.getCursorPos() : null,
            armRes && armRes.ok ? armRes.baselineSeq : null
          );
        }
        let res;
        try {
          if (isOpCancelledNow()) {
            return {
              ok: false,
              cancelled: true,
              error: "cancelled",
              cancelEpoch: (token && token.cancelledAtEpoch) || cancellationController.currentEpoch(),
              ...(operationId ? { operationId: String(operationId) } : {}),
              targetedWindow: null,
              elapsedMs: Date.now() - t0,
            };
          }
          if (requiresBinding && expectedDestination) {
            const queuedCheck = expectedDestination.spatialBoundTarget
              ? await operationContextStore.run(
                  { token: taskToken, ownerId: operationId || (taskToken && taskToken.id) },
                  () => revalidateBoundWindowTarget(expectedDestination, { route })
                )
              : await operationContextStore.run(
                  { token: taskToken, ownerId: operationId || (taskToken && taskToken.id) },
                  () =>
                    authorizeBoundDestination(expectedDestination, {
                      routeKind: (route && route.kind) || "bridge_do",
                    })
                );
            if (!queuedCheck.ok) {
              return {
                ok: false,
                ...(queuedCheck.error === "cancelled" ? { cancelled: true } : {}),
                error: queuedCheck.error || "destination_changed",
                reply: queuedCheck.reply || "Target window changed or closed while queued.",
                targetedWindow: null,
                elapsedMs: Date.now() - t0,
              };
            }
          }
          res = await operationContextStore.run(
            { token: taskToken, ownerId: operationId || (taskToken && taskToken.id) },
            () => dispatchUserCommand(command, { onBrainStart, expectedDestination })
          );
        } finally {
          if (injectingRoute && uia && typeof uia.takeover === "function" && !brainTaskActive) {
            uia.takeover({ mode: "disarm" }).catch(() => {});
          }
        }
        if (res && res.ok && res.lane === "L4" && waitForBrainTask) {
          sendOverlay({ kind: "ambient", state: "thinking", label: "Skyfall · Thinking", detail: command.slice(0, 56) });
          const outcome = await waitForBrainTask;
          const ok = Boolean(outcome && outcome.done && !outcome.error);
          const taskNotes = outcome && outcome.task && Array.isArray(outcome.task.notes) ? outcome.task.notes.join("; ") : "";
          const l4Reply = ok
            ? (replies.join("\n") || taskNotes || "Done")
            : (replies.join("\n") || (outcome && outcome.error) || taskNotes || "Couldn't complete that action.");
          sendOverlay({
            kind: "ambient",
            state: ok ? "done" : "error",
            label: ok ? "Skyfall · Done" : "Skyfall · Attention",
            detail: l4Reply.split("\n")[0].slice(0, 60),
          });
          if (followUpMemory) {
            followUpMemory.record({
              command,
              lane: "L4",
              kind: "vision",
              ok,
              reply: l4Reply,
              appName: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
              windowTitle: (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
              hwnd: (lastUiaSnapshot && lastUiaSnapshot.hwnd) || 0,
            });
          }
          const elapsedMs = Date.now() - t0;
          sessionManager.guard.consumeModelRequest({
            tokens: (outcome && outcome.task && Number(outcome.task.tokensUsed)) || 0,
            images: 1,
            isRemote: !sessionIsLocal,
          });
          if (lastUiaSnapshot) sessionManager.updateObservation(lastUiaSnapshot);
          sessionManager.completeAction({
            actionId: sessionActionId,
            command,
            lane: "L4",
            ok,
            elapsedMs,
            verified: false,
            verifyStatus: ok ? "acknowledged" : "failed",
            verifySignal: "brain_l4",
            verifyDetail: l4Reply,
          });
          actionCompletedInSession = true;
          return {
            ok,
            error: ok ? undefined : (outcome && outcome.error) || "vision_task_failed",
            lane: "L4",
            mode: desiredMode,
            elapsedMs,
            receipt: formatReceipt({ lane: "L4", elapsedMs, turboIntent: outcome?.task?.turboIntent === true }),
            reply: l4Reply,
            task: outcome && outcome.task ? outcome.task : null,
            appName: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
          };
        }

        const replyText = replies.join("\n") || (res && res.output) || (res && res.error) || (res && res.ok ? "Done" : "Failed");
        const afterSnap = lastUiaSnapshot || null;
        const activeTabObj = (res && (res.tab || (res.data && res.data.tab))) || null;
        if (afterSnap || activeTabObj) {
          sessionManager.updateObservation({
            ...(afterSnap || {}),
            ...(activeTabObj
              ? {
                  tabId: activeTabObj.tabId ?? activeTabObj.id ?? activeTabObj.index ?? null,
                  tabTitle: activeTabObj.title || "",
                }
              : {}),
          });
        }
        const resExplicitlyCancelled = Boolean(
          res &&
            (res.cancelled === true ||
              res.interrupted === true ||
              res.error === "cancelled" ||
              res.error === "cancelled_by_stop" ||
              res.error === "interrupted" ||
              res.error === "interrupted_while_composing" ||
              res.error === "aborted")
        );
        const completedWorkBeforeStop = Boolean(!resExplicitlyCancelled && res && res.ok === true);
        const wasCancelled = Boolean(
          !completedWorkBeforeStop &&
            (resExplicitlyCancelled ||
              isOpCancelledNow() ||
              (operationId && operationTracker.isCancelled(operationId)))
        );
        const verification = wasCancelled
          ? { verified: false, status: "cancelled", signal: "cancelled", detail: "Cancelled during execution" }
          : resultVerifier.verify({
              route:
                route && route.kind === "open"
                  ? { ...route, target: (res && (res.url || res.observedUrl)) || route.target }
                  : route,
              res,
              before: beforeSnap,
              after: afterSnap,
              domAfter:
                (activeTabObj && activeTabObj.url) || (res && (res.observedUrl || res.url))
                  ? {
                      url: (activeTabObj && activeTabObj.url) || res.observedUrl || res.url,
                      title: (activeTabObj && activeTabObj.title) || (res && res.windowTitle) || "",
                    }
                  : null,
              expected: route
                ? { query: route.query || (res && res.url) || route.target || "" }
                : {},
            });
        const actionSucceeded = Boolean(res && res.ok && !wasCancelled && verification.status !== "failed");
        if (!/^(?:clear|demo|showcase|tour|preview)/i.test(command)) {
          sendOverlay({
            kind: "ambient",
            state: actionSucceeded ? "done" : "error",
            label: verification.verified
              ? "Skyfall · Verified"
              : actionSucceeded
                ? "Skyfall · Dispatched"
                : "Skyfall · Attention",
            detail: (verification.status === "failed" && verification.detail ? verification.detail : replyText).split("\n")[0].slice(0, 60),
          });
        }
        const isMetaFollowUp = Boolean(
          route &&
            route.kind &&
            (route.kind.startsWith("followup_") || route.kind.startsWith("correction_"))
        );
        if (followUpMemory && !isMetaFollowUp && actionSucceeded) {
          const latest = followUpMemory.latest();
          if (!latest || latest.command !== command || Date.now() - Date.parse(latest.timestamp) > 1500) {
            followUpMemory.record({
              command,
              lane: (res && res.lane) || (route && route.lane) || "L0",
              kind: (route && route.kind) || "general",
              ok: true,
              verified: verification.verified,
              verifyStatus: verification.status,
              reply: replyText,
              appName: (res && res.appName) || (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
              windowTitle: (res && res.windowTitle) || (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
              hwnd: (res && res.hwnd) || (lastUiaSnapshot && lastUiaSnapshot.hwnd) || 0,
            });
          }
        }
        const elapsedMs = Date.now() - t0;
        sessionManager.completeAction({
          actionId: sessionActionId,
          command,
          lane: res?.lane || route?.lane || "L0",
          ok: actionSucceeded,
          elapsedMs,
          verified: verification.verified,
          verifyStatus: verification.status,
          verifySignal: verification.signal,
          verifyDetail: verification.detail || replyText,
        });
        actionCompletedInSession = true;
        const targetedWindow = actionSucceeded
          ? (res && res.targetedWindow) ||
            (res && (res.hwnd || res.pid)
              ? formatTargetedWindow({
                  hwnd: res.hwnd || 0,
                  pid: res.pid || 0,
                  appName: res.appName || "",
                  windowTitle: res.windowTitle || "",
                  tabId: res.tabId,
                  documentId: res.documentId || "",
                })
              : null)
          : null;
        const opRecordAtReturn = operationId ? operationTracker.getRecord(operationId) : null;
        return {
          ...res,
          ok: actionSucceeded,
          ...(wasCancelled
            ? {
                cancelled: true,
                error: (res && res.error) || "cancelled",
                cancelEpoch: (opRecordAtReturn && opRecordAtReturn.affectedByEpoch) || cancellationController.currentEpoch(),
              }
            : {}),
          ...(operationId ? { operationId: String(operationId) } : {}),
          verified: verification.verified,
          verifyStatus: verification.status,
          verifyDetail: verification.detail,
          mode: desiredMode,
          elapsedMs,
          receipt: formatReceipt({
            lane: res?.lane || route?.lane,
            elapsedMs,
            verifyStatus: verification.status,
          }),
          reply: verification.status === "failed" && verification.detail && (!res || res.ok !== false)
            ? verification.detail
            : replyText,
          appName: (res && res.appName) || (targetedWindow && targetedWindow.appName) || (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
          windowTitle: (res && res.windowTitle) || (targetedWindow && targetedWindow.windowTitle) || "",
          hwnd: (res && res.hwnd) || (targetedWindow && targetedWindow.hwnd) || 0,
          pid: (res && res.pid) || (targetedWindow && targetedWindow.pid) || 0,
          targetedWindow,
        };
      } finally {
        if (!actionCompletedInSession) {
          sessionManager.completeAction({
            actionId: sessionActionId,
            command,
            lane: (route && route.lane) || "L0",
            ok: false,
            elapsedMs: Date.now() - t0,
            verified: false,
            verifyStatus: "failed",
            verifySignal: "exception",
            verifyDetail: "Aborted before completion",
          });
        }
        cancelWait?.();
        if (!switchedBrainMode) activeMode = prevMode;
      }
    });
  };

  // Compound steps acquire their own locks. Holding an outer lock can deadlock a child.
  if (appTaskQueue && splitCompoundCommand(command).length === 1) {
    const queuedOut = await appTaskQueue.enqueue({
      lockKey,
      lockKeys,
      command,
      operationId,
      token,
      fn: runCore,
    });
    if (queuedOut && queuedOut.cancelledBeforeExecution) {
      sessionManager.completeAction({
        actionId: sessionActionId,
        command,
        lane: (route && route.lane) || "L0",
        ok: false,
        elapsedMs: Date.now() - t0,
        verified: false,
        verifyStatus: "cancelled",
        verifySignal: "cancelled_before_execution",
        verifyDetail: "Cancelled while queued before execution",
      });
    }
    return queuedOut;
  }
  return runCore();
}

async function handleBridgeWindows() {
  const [snap, wins, nativeTabs, cdp] = await Promise.all([
    getUiaSnapshotFast(400)
      .then((r) => (r && r.snapshot) || lastUiaSnapshot)
      .catch(() => lastUiaSnapshot),
    uia ? uia.windows({ selfPid: process.pid }).catch(() => ({ ok: false, windows: [] })) : { ok: false, windows: [] },
    uia ? uia.browserTabs({ selfPid: process.pid }).catch(() => ({ ok: false, tabs: [] })) : { ok: false, tabs: [] },
    discoverTabs(store.getAll().cdpPort || 9222).catch(() => ({ ok: false, tabs: [] })),
  ]);
  const cfg = store.getAll();
  const activeTarget = formatTargetedWindow(snap);
  return {
    ok: true,
    mode: activeMode,
    provider: cfg.provider,
    planLabel: formatPlanLabel(cfg.provider),
    connected: Boolean(brain && brain.verified),
    brainPort: brain ? brain.port : null,
    voiceSilenced: true,
    micCaptureEnabled: false,
    shield: getEffectiveShieldState(),
    activeApp: (snap && snap.appName) || "",
    windowTitle: (snap && snap.windowTitle) || "",
    hwnd: activeTarget ? activeTarget.hwnd : 0,
    pid: activeTarget ? activeTarget.pid : 0,
    activeWindow: activeTarget,
    target: activeTarget && activeTarget.hwnd > 0 && activeTarget.pid > 0 ? activeTarget : null,
    topControls: ((snap && snap.elements) || []).slice(0, 40).map((e) => ({
      n: e.n,
      role: e.role,
      title: e.title,
      enabled: Boolean(e.enabled),
    })),
    openWindows: wins && wins.ok && Array.isArray(wins.windows) ? wins.windows.slice(0, 25) : [],
    browserTabs: nativeTabs && nativeTabs.ok && Array.isArray(nativeTabs.tabs) ? nativeTabs.tabs : [],
    cdpTabs: cdp && cdp.ok && Array.isArray(cdp.tabs) ? cdp.tabs.slice(0, 10) : [],
  };
}

function handleBridgeStatus() {
  const cfg = store.getAll();
  const heldState = getAuthoritativeHeldInputState();
  return {
    ok: true,
    running: true,
    pid: process.pid,
    incognitoShield: cfg.incognitoShield !== false,
    voiceSilenced: true,
    micCaptureEnabled: false,
    mode: activeMode,
    provider: cfg.provider,
    planLabel: formatPlanLabel(cfg.provider),
    connected: Boolean(brain && brain.verified),
    brainPort: brain ? brain.port : null,
    displaysCount: overlayWindows.size,
    shield: getEffectiveShieldState(),
    activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
    windowTitle: (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
    heldAvailable: heldState.available,
    heldInput: heldState,
    heldInputState: heldState,
    heldInputs: heldState.available ? heldState.heldInputs : null,
    heldCount: heldState.available ? heldState.heldCount : null,
    inputCleanup: win32 && typeof win32.cleanupStatus === "function" ? win32.cleanupStatus() : null,
    operations: operationTracker.stats(),
    driveConsent: Boolean(cfg.driveConsent),
    numbersVisible: Boolean(numbersVisible),
    visuals: getVisualConfig(cfg),
    extension: extensionBridge ? extensionBridge.getStatus() : { connected: false },
    atlas: atlasMemory ? atlasMemory.getUiMemorySummary() : { atlasConfigured: false },
    workspacesCount: workspaces ? workspaces.list().length : 0,
    routinesCount: routineScheduler ? routineScheduler.list().filter((r) => r.enabled).length : 0,
    frameDiff: frameDiffGate ? frameDiffGate.stats() : { sent: 0, skipped: 0 },
    capturePump: l4CapturePump ? l4CapturePump.stats() : null,
    ocr: { lane: "L1.5", ready: Boolean(uia) },
    watcher: screenWatcher ? screenWatcher.stats() : { activeCount: 0, recentEventsCount: 0 },
    nativeMessaging: nativeMessaging ? nativeMessaging.status() : { installed: false },
    scope: { readOnly: Boolean(readOnlyScope) },
    audit: auditLedger ? auditLedger.stats() : { persistedCount: 0 },
    visionBudget: visionBudget ? visionBudget.stats() : null,
    recentMemoryCount: followUpMemory ? followUpMemory.size() : 0,
    runModes: runModesStatus(cfg),
    coach: coachSession ? coachSession.status() : { active: false },
    perception: perceptionEngine ? perceptionEngine.status() : null,
    session: sessionManager ? sessionManager.snapshot() : null,
    safety: {
      cancellation: cancellationController.stats(),
      takeover: {
        count: takeoverDetector.takeoverCount,
        last: takeoverDetector.lastTakeover,
      },
    },
    inputCapabilities: HOST_INPUT_CAPABILITIES,
    displayTopology: computeDesktopTopology(getNormalizedDisplays()),
    queue: appTaskQueue ? appTaskQueue.status() : { activeCount: 0, queuedCount: 0, active: [], queued: [] },
    resilience: crashShield.stats(),
    update: lastUpdateCheck,
    appUpdate: updater ? updater.status() : null,
    tokens: metrics
      ? (() => {
          const snap = metrics.snapshot(1);
          return {
            telemetryBoundary: snap.telemetryBoundary,
            hostBoundaryNote: snap.hostBoundaryNote,
            used: snap.tokensUsed,
            saved: snap.tokensSaved,
            savingsPct: snap.tokenSavingsPct,
            zeroTokenPct: snap.zeroTokenPct,
            zeroModelRequestPct: snap.zeroModelRequestPct,
            modelRequests: snap.modelRequests,
            decisionRequests: snap.decisionRequests,
            measuredTokens: snap.measuredTokens,
            estimatedTokens: snap.estimatedTokens,
            providerReportedCostUsd: snap.providerReportedCostUsd,
            p50Ms: snap.p50Ms,
            p95Ms: snap.p95Ms,
            laneCounts: snap.laneCounts,
          };
        })()
      : {
          telemetryBoundary: "skyfall_side_only",
          used: 0,
          saved: 0,
          savingsPct: 100,
          zeroTokenPct: 100,
          zeroModelRequestPct: 100,
          modelRequests: 0,
          decisionRequests: 0,
          measuredTokens: { input: 0, output: 0, total: 0 },
          estimatedTokens: { input: 0, output: 0, total: 0 },
          providerReportedCostUsd: null,
          p50Ms: 0,
          p95Ms: 0,
        },
    interaction: {
      activeTask: activeTask
        ? { id: activeTask.id, state: activeTask.state, goal: sessionManager.state.goal || currentLabel }
        : isBusy || brainTaskActive
          ? { state: "running", goal: sessionManager.state.goal || currentLabel }
          : null,
      lastLane: metrics && metrics.timeline[0] ? metrics.timeline[0].lane : "L0",
      processingMode: cfg.zeroCloudMode
        ? "zero_cloud_local"
        : brainTaskActive
          ? sessionIsLocal
            ? "local_model"
            : "cloud_model"
          : "local_native",
      pendingApproval: pendingConfirm
        ? {
            confirmId: pendingConfirm.confirmId,
            summary: String(pendingConfirm.summary || "").slice(0, 140),
            openedAt: pendingConfirm.openedAt,
          }
        : null,
      permissions: {
        mode: activeMode,
        driveConsent: Boolean(cfg.driveConsent),
        readOnly: Boolean(readOnlyScope),
        confirmations: cfg.confirmations !== false,
        shellLaneEnabled: cfg.shellLaneEnabled !== false,
        privacyShield: cfg.privacyShield !== false,
        incognitoShield: cfg.incognitoShield !== false,
        zeroCloudMode: Boolean(cfg.zeroCloudMode),
      },
    },
  };
}

function handleBridgeGetVisuals() {
  return { ok: true, ...getVisualConfig() };
}

async function handleBridgeSetVisuals(patch = {}) {
  const update = {};
  if (typeof patch.edgeGlow === "boolean") update.edgeGlow = patch.edgeGlow;
  if (typeof patch.statusPill === "boolean") update.statusPill = patch.statusPill;
  if (patch.cursorSpeed === "fast" || patch.cursorSpeed === "deliberate") {
    update.cursorSpeed = patch.cursorSpeed;
    if (win32 && typeof win32.setCursorSpeed === "function") {
      win32.setCursorSpeed(patch.cursorSpeed);
    }
  }
  if (patch.tokenMode === "eco" || patch.tokenMode === "balanced" || patch.tokenMode === "max") {
    update.tokenMode = patch.tokenMode;
  }
  if (Object.keys(update).length) {
    store.update(update);
  }
  broadcastVisualConfig();
  if (patch.preview) {
    runShowcaseDemo().catch(() => {});
  }
  return { ok: true, ...getVisualConfig() };
}

function handleBridgeExtension() {
  return { ok: true, ...(extensionBridge ? extensionBridge.getStatus() : { connected: false }) };
}

async function handleBridgeBrowser(body = {}) {
  const t0 = Date.now();
  const action = String(body.action || "status").toLowerCase();
  if (action === "status") return handleBridgeExtension();
  if (action === "secret_relay") return handleBridgeSecretRelay(body);
  const blocked = readBlock();
  if (blocked) return blocked;
  const extConnected = Boolean(extensionBridge && extensionBridge.isConnected());
  const cfg = store.getAll();
  const cdpPort = cfg.cdpPort || 9222;
  const tabTarget = {};
  if (body.tabId !== undefined && body.tabId !== null) tabTarget.tabId = Number(body.tabId);
  if (typeof body.tabQuery === "string" && body.tabQuery.trim()) tabTarget.tabQuery = body.tabQuery.trim().slice(0, 160);
  if (body.tabIndex !== undefined && body.tabIndex !== null) tabTarget.tabIndex = Number(body.tabIndex);

  let res;
  if (action === "inspect") {
    res = extConnected ? await extensionBridge.request("dom.inspect", { limit: body.limit || 50, ...tabTarget }) : await inspectActiveTab(cdpPort, cfg);
  } else if (action === "read") {
    res = extConnected ? await extensionBridge.request("dom.read", { maxChars: body.maxChars || 2200, ...tabTarget }) : await actActiveTab(cdpPort, { action: "read" }, cfg);
  } else if (action === "read_clean") {
    res = await readCleanPage(body, tabTarget, extConnected, cdpPort);
  } else if (action === "group_tabs") {
    res = extConnected ? await extensionBridge.request("tabs.group", { query: body.query || "", title: body.title || body.query || "" }) : { ok: false, error: "extension_not_connected" };
  } else if (action === "close_duplicates") {
    res = extConnected ? await extensionBridge.request("tabs.close", { duplicates: true }) : { ok: false, error: "extension_not_connected" };
  } else if (action === "mute_tab") {
    res = extConnected ? await extensionBridge.request("tabs.mute", { muted: body.muted, query: body.query || "" }) : { ok: false, error: "extension_not_connected" };
  } else if (action === "goto") {
    res = extConnected ? await extensionBridge.request("tabs.goto", { url: body.url, newTab: Boolean(body.newTab), ...tabTarget }) : await actActiveTab(cdpPort, { action: "goto", url: body.url });
  } else {
    res = extConnected
      ? await extensionBridge.request("dom.act", {
          action,
          id: body.id,
          query: body.query,
          text: body.text,
          submit: Boolean(body.submit),
          direction: body.direction,
          ...(body.expectedStateId ? { expectedStateId: String(body.expectedStateId) } : {}),
          ...tabTarget,
        })
      : await actActiveTab(cdpPort, { action, id: body.id, query: body.query, text: body.text }, cfg);
    if (extConnected && res && res.staleState && !body.id && body.query) {
      // Stale-state auto-recovery: re-query once against the live DOM when targeting by label
      res = await extensionBridge.request("dom.act", {
        action,
        query: body.query,
        text: body.text,
        submit: Boolean(body.submit),
        direction: body.direction,
        ...tabTarget,
      });
    }
  }
  // Hidden Webpage Trap Shield: page text never reaches the AI without an injection scan.
  if (res && res.ok && (action === "read" || action === "inspect" || action === "read_clean")) {
    res = shieldResult(res, { source: "page" });
    if (res.trapShield && res.trapShield.flagged) {
      try {
        if (auditLedger) auditLedger.append({ lane: "L2", action: "trap_shield:blocked", ok: true, detail: `${res.trapShield.blocked} blocked on ${String(res.url || res.title || "page").slice(0, 120)}` });
      } catch {}
      sendOverlay({ kind: "ambient", state: "waiting", label: "Trap Shield", detail: "Blocked hidden AI instructions", ttlMs: 3200 });
    }
  }
  const ok = Boolean(res && res.ok);
  if (ok && workflows) {
    if (action === "close_duplicates") workflows.recordRecentAction("close duplicate tabs", { lane: "L2", ok: true });
    else if (action === "group_tabs") workflows.recordRecentAction(`group tabs ${body.query || ""}`.trim(), { lane: "L2", ok: true });
    else if (action === "goto" && body.url) workflows.recordRecentAction(`open ${body.url}`, { lane: "L2", ok: true });
    else if (action === "click" && body.query) workflows.recordRecentAction(`click ${body.query}`, { lane: "L2", ok: true });
  }
  recordAndPushMetric({
    lane: "L2",
    action: `browser ${action}${body.query ? ` "${body.query}"` : ""}`,
    ok,
    elapsedMs: Date.now() - t0,
    detail: (res && (res.matchedName || res.title || res.error)) || action,
  });
  return { ...(res || { ok: false, error: "browser_action_failed" }), elapsedMs: Date.now() - t0, via: extConnected ? "extension" : "cdp" };
}

async function handleBridgeSecretRelay(body = {}) {
  const t0 = Date.now();
  if (manualShieldPaused) {
    return { ok: false, error: "privacy_shield_paused", reply: "Skyfall is paused by Privacy Shield." };
  }
  if (!secretRelay) {
    return { ok: false, error: "secret_relay_unavailable" };
  }
  const res = await secretRelay.relay({
    sourceTabQuery: body.sourceTabQuery || body.source_tab || "",
    sourceClickQuery: body.sourceClickQuery || body.source_query || "Copy",
    targetTabQuery: body.targetTabQuery || body.target_tab || "",
    targetFocusQuery: body.targetFocusQuery || body.target_query || "",
    targetSubmitQuery: body.targetSubmitQuery || body.submit_query || "",
  });
  recordAndPushMetric({
    lane: "L2",
    action: "secret_relay (redacted)",
    ok: Boolean(res && res.ok),
    elapsedMs: Date.now() - t0,
    detail: res && res.ok ? "relayed + clipboard wiped" : (res && res.error) || "failed",
  });
  return res;
}

async function handleBridgeWorkflows(body = {}) {
  const action = String(body.action || (body.method === "GET" ? "list" : "list")).toLowerCase();
  if (action === "list") {
    return {
      ok: true,
      workflows: workflows ? workflows.list() : [],
      recording: workflows && workflows.recording ? { name: workflows.recording.name, stepsCount: workflows.recording.steps.length } : null,
      recentCount: workflows ? workflows.recentActions.length : 0,
    };
  }
  if (action === "record_start") {
    const rec = workflows.startRecording(body.name);
    return { ok: true, recording: rec, reply: `Recording local playbook "${rec.name}".` };
  }
  if (action === "record_stop") {
    const entry = workflows.stopRecording({
      parameterize: body.parameterize || null,
      description: body.description || "",
    });
    if (!entry) return { ok: false, error: "no_recorded_steps", reply: "No recorded steps to save." };
    return {
      ok: true,
      workflow: entry,
      markdown: workflows.exportMarkdown(entry.name),
      workflows: workflows.list(),
      reply: `Saved local playbook "${entry.name}" (${entry.steps.length} steps, 0 tokens).`,
    };
  }
  if (action === "save" || action === "compile") {
    const entry = workflows.saveWorkflow({
      name: body.name,
      description: body.description || "",
      steps: body.steps || [],
      origin: body.origin || "compiled",
      skillId: body.skillId || null,
      parameterize: body.parameterize || null,
    });
    let atlasPush = null;
    if (atlasMemory && body.syncAtlas === true) {
      atlasPush = await atlasMemory.pushWorkflows(workflows.list()).catch(() => null);
    }
    return { ok: true, workflow: entry, markdown: workflows.exportMarkdown(entry.name), workflows: workflows.list(), atlasPush };
  }
  if (action === "compile_recent") {
    const entry = workflows.compileRecent({
      name: body.name,
      description: body.description || "",
      count: body.count || 5,
      parameterize: body.parameterize || null,
    });
    let atlasPush = null;
    if (atlasMemory && body.syncAtlas === true) {
      atlasPush = await atlasMemory.pushWorkflows(workflows.list()).catch(() => null);
    }
    return {
      ok: true,
      workflow: entry,
      markdown: workflows.exportMarkdown(entry.name),
      workflows: workflows.list(),
      atlasPush,
      reply: `Compiled local playbook "${entry.name}" (${entry.steps.length} steps, 0 tokens).`,
    };
  }
  if (action === "sync_atlas" || action === "push_atlas" || action === "pull_atlas") {
    const sub = action === "push_atlas" ? "push" : action === "pull_atlas" ? "pull" : "sync";
    return handleBridgeAtlas({ action: sub });
  }
  if (action === "delete") {
    return { ok: true, workflows: workflows.deleteWorkflow(body.name) };
  }
  if (action === "export") {
    const md = workflows.exportMarkdown(body.name);
    return md ? { ok: true, markdown: md } : { ok: false, error: "workflow_not_found" };
  }
  if (action === "run") {
    const t0 = Date.now();
    const cmd = body.args ? `run ${body.name} ${body.args}` : `run ${body.name}`;
    const hasOpId = Object.prototype.hasOwnProperty.call(body, "operationId") && body.operationId !== undefined && body.operationId !== null;
    const res = await handleBridgeDo({
      command: cmd,
      mode: body.mode || null,
      ...(hasOpId ? { operationId: body.operationId } : {}),
      expectedDestination: body.expectedDestination || body.target || null,
    });
    if (res && res.ok && workflows && body.name) {
      workflows.recordRunTiming(body.name, Date.now() - t0);
    }
    return res;
  }
  return { ok: false, error: `Unknown workflow action: ${action}` };
}

function handleBridgeMemory() {
  const entries = followUpMemory ? followUpMemory.list({ newestFirst: true }) : [];
  return { ok: true, count: entries.length, maxEntries: followUpMemory ? followUpMemory.maxEntries : 8, entries };
}

function handleBridgeQueue() {
  return { ok: true, ...(appTaskQueue ? appTaskQueue.status() : { activeCount: 0, queuedCount: 0, active: [], queued: [] }) };
}

async function handleBridgePreInvoke(body = {}) {
  return preInvokeCoordinator.handle(body, {
    executeDo: (opts) => handleBridgeDo(opts),
    classify: classifyCommand,
    matchWorkflow: workflows ? (cmd) => workflows.match(cmd) : null,
    readOnly: Boolean(readOnlyScope),
    shieldPaused: Boolean(manualShieldPaused),
    streamProcessor: instructionStream,
    isRunning: () => hasActiveSkyfallWork(),
  });
}

async function handleBridgeIngest(body = {}) {
  if (body.method === "GET" || body.action === "capabilities") {
    return {
      ok: true,
      capabilities: HOST_INPUT_CAPABILITIES,
      activeSessions: instructionStream ? instructionStream.requests.size : 0,
    };
  }
  if (manualShieldPaused) {
    return {
      ok: false,
      error: "privacy_shield_paused",
      reply: "Skyfall is paused by Privacy Shield. Resume Privacy Shield to process instructions.",
    };
  }
  if (readOnlyScope) {
    const rawText = String(body.text ?? body.command ?? "").trim();
    const decomposed = decomposeCompoundInstruction(rawText, { classify: classifyCommand, status: "final" });
    const hasMutating = decomposed.clauses.some(
      (c) =>
        c.safety.ok &&
        (!c.route || (!isReadOnlyRoute(c.route) && c.route.kind !== "correction_stop"))
    );
    if (hasMutating) {
      return {
        ok: false,
        error: "read_only_scope",
        readOnly: true,
        reply: "Skyfall is in Read-Only Scope. Turn off Read-Only to execute mutating instructions.",
      };
    }
  }
  return instructionStream.ingest(body, {
    classify: classifyCommand,
    executeCommand: (cmd) =>
      handleBridgeDo({
        command: cmd,
        mode: body.mode || null,
        allowDuplicate: true,
        expectedDestination: body.expectedDestination || body.target || null,
      }),
    onCancelPending: async () => {
      const q = appTaskQueue ? appTaskQueue.status() : { queuedCount: 0 };
      const wasActive = hasActiveSkyfallWork();
      const cancelledPending = appTaskQueue ? appTaskQueue.cancelQueued() : 0;
      if (wasActive) triggerHardStop("stream-correction");
      return { cancelledPending: Math.max(cancelledPending, q.queuedCount), interruptedActive: wasActive };
    },
    onUndoReversible: (opts) => executeLiveUndo(opts),
  });
}

async function handleBridgeHealth() {
  const eventLoopLagMs = await measureEventLoopLagMs();
  const q = appTaskQueue ? appTaskQueue.status() : { activeCount: 0, queuedCount: 0 };
  const uiaStats = uia && typeof uia.stats === "function" ? uia.stats() : { running: false };
  const shieldStats = crashShield.stats();
  return {
    ok: true,
    healthy: eventLoopLagMs < 250 && Boolean(uia) && !isQuitting,
    eventLoopLagMs,
    idleGpuPct: l4CapturePump && l4CapturePump.stats().running ? null : 0,
    voiceSilenced: true,
    micCaptureEnabled: false,
    uia: uiaStats,
    brainConnected: Boolean(brain && brain.verified),
    extensionConnected: Boolean(extensionBridge && extensionBridge.isConnected()),
    queue: { activeCount: q.activeCount, queuedCount: q.queuedCount, timeoutCount: q.timeoutCount || 0 },
    snapshotCache: snapshotCache ? snapshotCache.getStats() : null,
    resilience: shieldStats,
  };
}

async function handleBridgeBatch({ commands = [], mode = null, expectedDestination = null, operationId = undefined } = {}) {
  const rawOperationId = operationId !== undefined ? operationId : null;
  if (Array.isArray(commands) && commands.length === 1) {
    const singleRoute = classifyCommand(commands[0]);
    if (singleRoute && singleRoute.kind === "correction_stop") {
      const stopRes = await handleBridgeDo({
        command: commands[0],
        mode,
        ...(rawOperationId !== null ? { operationId: rawOperationId } : {}),
      });
      if (!stopRes || !stopRes.ok) return stopRes;
      return {
        ok: true,
        stopped: true,
        operationId: stopRes.operationId,
        total: 1,
        succeeded: 1,
        parallelCount: 0,
        serialCount: 1,
        results: [{ index: 0, command: commands[0], parallel: false, ...stopRes }],
        reply: stopRes.reply || "Stopped.",
        targetedWindow: null,
      };
    }
  }

  const opBegin = operationTracker.beginOperation({
    operationId: rawOperationId,
    commandSummary: redactActionSummary(Array.isArray(commands) ? commands.join("; ") : "batch"),
    arrivalEpoch: cancellationController.currentEpoch(),
  });
  if (!opBegin.ok) {
    return {
      ok: false,
      error: opBegin.error === "duplicate_active_operation_id" ? "duplicate_active_operation_id" : "invalid_operation_id",
      reply:
        opBegin.error === "duplicate_active_operation_id"
          ? `operationId "${rawOperationId}" is already active (${opBegin.activeState || "executing"}).`
          : "operationId must be a 1..128 character string matching [A-Za-z0-9._:-].",
      targetedWindow: null,
    };
  }
  const batchOpId = opBegin.operationId;
  const batchToken = cancellationController.createOperationToken({
    operationId: batchOpId,
    source: "bridge_batch",
  });
  operationTracker.markExecuting(batchOpId, cancellationController.currentEpoch());

  const prevMode = activeMode;
  if (mode && ["dry-run", "background", "drive", "guide"].includes(mode)) {
    activeMode = mode;
  }
  try {
    return await operationContextStore.run({ token: batchToken, ownerId: batchOpId }, async () => {
      const batchNeedsBinding = Array.isArray(commands) && commands.some((cmd) => routeRequiresTargetBinding(classifyCommand(cmd)));
      let batchDestination = null;
      const hadExplicitBatchTarget = expectedDestination !== undefined && expectedDestination !== null;
      if (hadExplicitBatchTarget) {
        const validated = validateExpectedTarget(expectedDestination, { allowEmptyOptionals: true });
        if (!validated.ok) {
          operationTracker.finalizeOperation(batchOpId, { ok: false, cancelled: false, currentEpoch: cancellationController.currentEpoch() });
          return { ok: false, operationId: batchOpId, error: validated.error, reply: validated.reply, targetedWindow: null };
        }
        batchDestination = { ...validated.target, explicitCallerTarget: true };
        const arrivalCheck = await authorizeBoundDestination(batchDestination, { routeKind: "batch" });
        if (!arrivalCheck.ok) {
          const wasCanc = arrivalCheck.error === "cancelled" || batchToken.cancelled;
          operationTracker.finalizeOperation(batchOpId, {
            ok: false,
            cancelled: wasCanc,
            cancelledBeforeExecution: wasCanc,
            currentEpoch: cancellationController.currentEpoch(),
          });
          return {
            ok: false,
            operationId: batchOpId,
            ...(wasCanc ? { cancelled: true, cancelledBeforeExecution: true } : {}),
            error: arrivalCheck.error || "destination_changed",
            reply: arrivalCheck.reply || "Authorized target window is closed, replaced, or no longer active.",
            targetedWindow: null,
          };
        }
      } else if (batchNeedsBinding) {
        const batchFresh = await readFreshDestinationEvidence();
        if (!batchFresh || !batchFresh.ok) {
          operationTracker.finalizeOperation(batchOpId, { ok: false, cancelled: false, currentEpoch: cancellationController.currentEpoch() });
          return {
            ok: false,
            operationId: batchOpId,
            error: (batchFresh && batchFresh.error) || "missing_destination_evidence",
            reply: (batchFresh && batchFresh.reply) || "Active target window could not be verified before running batch.",
            targetedWindow: null,
          };
        }
        const capBatch = captureDestinationBinding(batchFresh.observation || batchFresh);
        batchDestination = capBatch ? { ...capBatch, autoForegroundBinding: true } : null;
        if (!batchDestination) {
          operationTracker.finalizeOperation(batchOpId, { ok: false, cancelled: false, currentEpoch: cancellationController.currentEpoch() });
          return {
            ok: false,
            operationId: batchOpId,
            error: "missing_destination_evidence",
            reply: "Could not bind to the active target window before running batch.",
            targetedWindow: null,
          };
        }
      }
      const result = await runParallelBatch(commands, {
        classify: classifyCommand,
        executeOne: async (cmd, stepOpts = {}) => {
          const stepToken = (stepOpts && stepOpts.token) || batchToken;
          if (stepToken && stepToken.cancelled) {
            return { ok: false, cancelled: true, error: "cancelled", targetedWindow: null };
          }
          const subRoute = classifyCommand(cmd);
          const subIsSpatial = Boolean(
            subRoute && (subRoute.kind === "monitor_window_move" || (subRoute.kind === "spatial_window" && isSpatialMutation(subRoute)))
          );
          if (routeRequiresTargetBinding(subRoute)) {
            if (!batchDestination) {
              return {
                ok: false,
                lane: (subRoute && subRoute.lane) || "L0",
                error: "missing_destination_evidence",
                reply: "No verified target binding for batch step.",
                targetedWindow: null,
              };
            }
            const check = await authorizeBoundDestination(batchDestination, {
              routeKind: (subRoute && subRoute.kind) || "batch_step",
            });
            if (!check.ok) {
              return {
                ok: false,
                ...(check.error === "cancelled" ? { cancelled: true } : {}),
                lane: (subRoute && subRoute.lane) || "L0",
                error: check.error || "destination_changed",
                reply: check.reply || "Target window changed before executing batch step.",
                targetedWindow: null,
              };
            }
          }
          const forwardedBatchDest =
            subIsSpatial && batchDestination && batchDestination.autoForegroundBinding && !batchDestination.explicitCallerTarget
              ? { arrivalForegroundHwnd: Number(batchDestination.hwnd || 0), autoForegroundBinding: true }
              : batchDestination;
          return dispatchUserCommand(cmd, {
            isBatchChild: true,
            expectedDestination: forwardedBatchDest,
            token: stepToken,
            ownerId: batchOpId,
          });
        },
        mode: activeMode,
        taskQueue: appTaskQueue,
        activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
        token: batchToken,
        operationId: batchOpId,
      });
      const fb = commandFeedback(commands, result, result.elapsedMs, { mode: activeMode });
      const completedAll = Boolean(fb && fb.ok && !result.cancelled);
      const isCancelled = Boolean(
        !completedAll && (result.cancelled || batchToken.cancelled || operationTracker.isCancelled(batchOpId))
      );
      const finalRec = operationTracker.finalizeOperation(batchOpId, {
        ok: completedAll,
        cancelled: isCancelled,
        cancelledBeforeExecution: Boolean(result.cancelledBeforeExecution),
        completedBeforeStop: completedAll,
        currentEpoch: cancellationController.currentEpoch(),
      });
      const actualTargeted =
        result && Array.isArray(result.results)
          ? result.results.map((r) => r && r.targetedWindow).filter(Boolean).pop() || null
          : null;
      if (isCancelled) {
        return {
          ...fb,
          ok: false,
          cancelled: true,
          interrupted: Boolean(!result.cancelledBeforeExecution),
          cancelledBeforeExecution: Boolean(result.cancelledBeforeExecution),
          cancellationState: result.cancelledBeforeExecution
            ? "cancelled_before_execution"
            : "cancelled_during_execution",
          error: result.error || "cancelled",
          cancelEpoch:
            (finalRec && finalRec.affectedByEpoch) ||
            batchToken.cancelledAtEpoch ||
            cancellationController.currentEpoch(),
          operationId: batchOpId,
          heldInput: getAuthoritativeHeldInputState(),
          targetedWindow: null,
        };
      }
      return {
        ...fb,
        operationId: batchOpId,
        targetedWindow: fb && fb.ok ? actualTargeted : null,
      };
    });
  } finally {
    batchToken.unregister();
    if (mode && prevMode !== activeMode) activeMode = prevMode;
  }
}

async function handleBridgeWorkspaces(body = {}) {
  const action = String(body.action || (body.method === "GET" ? "list" : "list")).toLowerCase();
  const displays = screen.getAllDisplays();
  if (action === "list") {
    return {
      ok: true,
      displaysCount: displays.length,
      workspaces: workspaces ? workspaces.list() : [],
    };
  }
  if (action === "save") {
    const winRes = uia ? await uia.windows({ selfPid: process.pid }) : { windows: [] };
    let browserSnapshot = null;
    if (body.includeTabs !== false && extensionBridge && extensionBridge.isConnected()) {
      browserSnapshot = await extensionBridge.request("tabs.snapshot", {}, 4000).catch(() => null);
    }
    const saved = workspaces.saveCurrent({
      name: body.name,
      description: body.description || "",
      windows: (winRes && winRes.windows) || [],
      displays,
      browserSnapshot,
    });
    const tabCount = Array.isArray(saved.browserTabs) ? saved.browserTabs.length : 0;
    return {
      ok: true,
      workspace: saved,
      workspaces: workspaces.list(),
      reply: `Saved "${saved.name}" workspace (${saved.windows.length} windows${tabCount ? `, ${tabCount} Chrome tabs` : ""}).`,
    };
  }
  if (action === "apply") {
    if (manualShieldPaused) return { ok: false, error: "privacy_shield_paused" };
    return workspaces.apply(body.name, {
      uia,
      displays,
      selfPid: process.pid,
      extensionBridge,
      restoreTabs: body.restoreTabs !== false,
    });
  }
  if (action === "delete") {
    return { ok: true, workspaces: workspaces.deleteWorkspace(body.name), reply: `Deleted workspace "${body.name}".` };
  }
  return { ok: false, error: `Unknown workspace action: ${action}` };
}

async function handleBridgeAudio(body = {}) {
  const action = String(body.action || (body.method === "GET" ? "list" : "list")).toLowerCase();
  if (!audioCtrl) return { ok: false, error: "audio_unavailable" };
  if (action === "list") {
    const res = await audioCtrl.list();
    if (res && res.ok) {
      const defOut = (res.render || []).find((d) => d.isDefault);
      const defIn = (res.capture || []).find((d) => d.isDefault);
      res.reply = `Output: ${(defOut && defOut.name) || "Unknown"} (${res.volume ?? "?"}%${res.muted ? ", muted" : ""}) · Mic: ${(defIn && defIn.name) || "Unknown"}`;
    }
    return res;
  }
  if (action === "switch") {
    const res = await audioCtrl.switchDevice(body.flow || "render", body.query || "");
    if (res && res.ok) {
      res.reply = `Switched default ${res.flow === "capture" ? "microphone" : "audio output"} to ${res.name}.`;
    }
    return res;
  }
  if (action === "volume") {
    const res = await audioCtrl.setVolume(body.level);
    if (res && res.ok) res.reply = `Set system volume to ${res.volume}%.`;
    return res;
  }
  if (action === "mute") {
    const res = await audioCtrl.setMute(Boolean(body.muted));
    if (res && res.ok) res.reply = res.muted ? "Muted system audio." : "Unmuted system audio.";
    return res;
  }
  return { ok: false, error: `Unknown audio action: ${action}` };
}

async function handleBridgeClipboard(body = {}) {
  if (!clipboardEngine) return { ok: false, error: "clipboard_unavailable" };
  const action = String(body.action || (body.method === "GET" ? "history" : "history")).toLowerCase();
  return clipboardEngine.run(action, { index: body.index });
}

async function handleBridgeRoutines(body = {}) {
  if (!routineScheduler) return { ok: false, error: "routines_unavailable" };
  const action = String(body.action || (body.method === "GET" ? "list" : "list")).toLowerCase();
  if (action === "list") {
    return { ok: true, routines: routineScheduler.list() };
  }
  if (action === "create") {
    const item = routineScheduler.create({
      name: body.name,
      command: body.command,
      intervalMin: body.intervalMin,
      enabled: body.enabled !== false,
    });
    return { ok: true, routine: item, routines: routineScheduler.list(), reply: `Scheduled "${item.name}" every ${item.intervalMin} min.` };
  }
  if (action === "enable" || action === "disable") {
    const item = routineScheduler.setEnabled(body.name, action === "enable");
    return item ? { ok: true, routine: item, routines: routineScheduler.list(), reply: `${action === "enable" ? "Enabled" : "Paused"} routine "${item.name}".` } : { ok: false, error: "routine_not_found" };
  }
  if (action === "delete") {
    return { ok: true, routines: routineScheduler.delete(body.name), reply: `Removed routine "${body.name}".` };
  }
  if (action === "run_now") {
    return routineScheduler.runNow(body.name);
  }
  return { ok: false, error: `Unknown routine action: ${action}` };
}

async function handleBridgeAtlas(body = {}) {
  if (!atlasMemory) return { ok: false, error: "atlas_unavailable" };
  const action = String(body.action || (body.method === "GET" ? "status" : "sync")).toLowerCase();
  if (action === "status") {
    return { ok: true, ...atlasMemory.getUiMemorySummary() };
  }
  if (action === "push") {
    const push = await atlasMemory.pushWorkflows(workflows ? workflows.list() : []);
    return { ...push, summary: atlasMemory.getUiMemorySummary(), reply: push.ok ? `Synced ${push.pushed} workflow(s) to Memory Atlas.` : `Atlas push failed: ${push.error}` };
  }
  if (action === "pull") {
    const pull = await atlasMemory.pullWorkflows(workflows);
    return { ...pull, workflows: workflows ? workflows.list() : [], summary: atlasMemory.getUiMemorySummary(), reply: pull.ok ? `Pulled ${pull.imported} workflow(s) from Memory Atlas.` : `Atlas pull failed: ${pull.error}` };
  }
  if (action === "sync") {
    const pull = await atlasMemory.pullWorkflows(workflows);
    const push = await atlasMemory.pushWorkflows(workflows ? workflows.list() : []);
    return {
      ok: Boolean(pull.ok || push.ok),
      pull,
      push,
      workflows: workflows ? workflows.list() : [],
      summary: atlasMemory.getUiMemorySummary(),
      reply: `Synced with Memory Atlas (pulled ${pull.imported || 0}, pushed ${push.pushed || 0}).`,
    };
  }
  return { ok: false, error: `Unknown atlas action: ${action}` };
}

async function handleBridgeOcr(body = {}) {
  const t0 = Date.now();
  if (!uia) return { ok: false, error: "uia_unavailable" };
  const shield = getEffectiveShieldState();
  if (shield.shielded) {
    return { ok: false, shielded: true, reason: shield.reason, error: "privacy_shielded" };
  }
  const shot = await handleBridgeScreenshot();
  if (!shot || shot.shielded) {
    return {
      ok: false,
      shielded: true,
      reason: (shot && shot.reason) || "Privacy Shield active",
      error: "privacy_shielded",
    };
  }
  if (!shot.ok || !shot.jpegBase64) {
    return { ok: false, error: (shot && shot.error) || "capture_unavailable" };
  }
  const d = activeDisplay || resolveCurrentDisplay();
  const query = typeof body.query === "string" ? body.query.trim().slice(0, 160) : "";
  const res = await uia.ocr({
    jpegBase64: shot.jpegBase64,
    query,
    originX: d.originX,
    originY: d.originY,
    screenWidth: d.screenWidth,
    screenHeight: d.screenHeight,
  });
  recordAndPushMetric({
    lane: "L1.5",
    action: query ? `ocr "${query}"` : "ocr screen",
    ok: Boolean(res && res.ok),
    elapsedMs: Date.now() - t0,
    detail: query
      ? `${(res && res.matches ? res.matches.length : 0)} match(es)`
      : `${((res && res.text) || "").length} chars`,
  });
  const shieldedOcr = res && res.ok && typeof res.text === "string" ? shieldResult(res, { source: "screen" }) : res;
  return {
    ...(shieldedOcr || { ok: false, error: "ocr_failed" }),
    lane: "L1.5",
    activeApp: shot.activeApp || "",
    windowTitle: shot.windowTitle || "",
    elapsedMs: Date.now() - t0,
  };
}

async function handleBridgeWatcher(body = {}) {
  if (!screenWatcher) return { ok: false, error: "watcher_unavailable" };
  const rawAction = String(body.action || (body.method === "GET" ? "list" : "list")).toLowerCase();
  const action = body.method === "GET" && rawAction !== "events" ? "list" : rawAction;
  if (action === "list") {
    return {
      ok: true,
      watches: screenWatcher.list(),
      events: screenWatcher.recentEvents(10),
      stats: screenWatcher.stats(),
    };
  }
  if (action === "events") {
    return {
      ok: true,
      events: screenWatcher.recentEvents(body.limit || 15),
      stats: screenWatcher.stats(),
    };
  }
  if (action === "start") {
    if (manualShieldPaused) {
      return { ok: false, error: "privacy_shield_paused", reply: "Resume Privacy Shield before starting a watcher." };
    }
    try {
      const watch = screenWatcher.startWatch({
        name: body.name,
        mode: body.mode || "tab_text",
        matchText: body.matchText || body.match_text || body.query || "",
        tabQuery: body.tabQuery || body.tab_query || "",
        intervalMs: body.intervalMs || body.interval_ms || 3000,
        onTriggerCommand: body.onTriggerCommand || body.command || "",
        once: body.once !== false,
      });
      return {
        ok: true,
        watch,
        watches: screenWatcher.list(),
        stats: screenWatcher.stats(),
        reply: `Watching (${watch.mode}) "${watch.name}" every ${Math.round(watch.intervalMs / 1000)}s.`,
      };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }
  if (action === "stop_all") {
    screenWatcher.stopAll();
    return { ok: true, watches: [], stats: screenWatcher.stats(), reply: "Stopped all passive screen watchers (0% idle GPU)." };
  }
  if (action === "stop") {
    const key = body.id || body.name || "";
    if (!key) {
      screenWatcher.stopAll();
      return { ok: true, watches: [], stats: screenWatcher.stats(), reply: "Stopped all passive screen watchers." };
    }
    const stopped = screenWatcher.stopWatch(key);
    return {
      ok: stopped,
      watches: screenWatcher.list(),
      stats: screenWatcher.stats(),
      reply: stopped ? `Stopped watcher "${key}".` : `Watcher "${key}" not found.`,
      ...(stopped ? {} : { error: "watcher_not_found" }),
    };
  }
  return { ok: false, error: `Unknown watcher action: ${action}` };
}

// ---------------------------------------------------------------------------
// Run Modes: Turbo Decision + YOLO / Safety Mode
// ---------------------------------------------------------------------------
function runModesStatus(cfg = store.getAll()) {
  return {
    turbo: turboStatus(cfg),
    yolo: yoloMode.status(),
    zeroCloud: zeroCloudStatus(cfg),
    incognitoShield: cfg.incognitoShield !== false,
  };
}

// Turbo Decision turns on by itself once a Gemini key is added (and off if it's removed).
function restartBrainIfDeciderChanged(deciderBefore) {
  try {
    const after = resolveDecider(store.getAll());
    if (after !== deciderBefore && brain && brain.verified && !brainTaskActive && !isBusy) {
      connectBrainFromSettings().catch(() => {});
      return true;
    }
  } catch {}
  return false;
}

async function handleBridgeModes(body = {}) {
  const action = String(body.action || "status").toLowerCase();
  if (action === "status") {
    const modes = runModesStatus();
    return { ok: true, ...modes, reply: `${modes.zeroCloud.reply} ${modes.turbo.reply} ${modes.yolo.reply}` };
  }
  if (action === "zero_cloud_on" || action === "zero_cloud_off" || action === "set_zero_cloud") {
    const on = action === "zero_cloud_on" ? true : action === "zero_cloud_off" ? false : Boolean(body.on);
    const before = resolveDecider(store.getAll());
    const cfg = store.update({ zeroCloudMode: on });
    const restarting = restartBrainIfDeciderChanged(before);
    const zeroCloud = zeroCloudStatus(cfg);
    try {
      if (auditLedger) auditLedger.append({ lane: "SYS", action: `zero_cloud:${on ? "on" : "off"}`, ok: true, detail: zeroCloud.mode });
    } catch {}
    sendOverlay({
      kind: "ambient",
      state: "done",
      label: on ? "Zero-Cloud Mode on" : "Hybrid Mode on",
      detail: on ? "Strict 100% local execution · 0 cloud calls" : "Local-first + budgeted AI fallback",
      ttlMs: 2600,
    });
    return { ok: true, ...runModesStatus(cfg), restarting, reply: zeroCloud.reply };
  }
  if (action === "incognito_on" || action === "incognito_off") {
    const on = action === "incognito_on";
    const cfg = store.update({ incognitoShield: on });
    snapshotCache?.noteMutation();
    await refreshUiaSnapshot();
    return { ok: true, ...runModesStatus(cfg), reply: `Incognito Shield is ${on ? "on" : "off"}.` };
  }
  if (action === "turbo_on" || action === "turbo_off" || action === "set_turbo") {
    const on = action === "turbo_on" ? true : action === "turbo_off" ? false : Boolean(body.on);
    const before = resolveDecider(store.getAll());
    store.update({ turboDecision: on });
    const cfg = store.getAll();
    const restarting = restartBrainIfDeciderChanged(before);
    const turbo = turboStatus(cfg);
    try {
      if (auditLedger) auditLedger.append({ lane: "SYS", action: `turbo:${on ? "on" : "off"}`, ok: true, detail: turbo.decider });
    } catch {}
    return { ok: !(on && turbo.needsKey), turbo, yolo: yoloMode.status(), restarting, reply: turbo.reply };
  }
  if (action === "yolo_on" || action === "yolo_off" || action === "set_yolo") {
    const on = action === "yolo_on" ? true : action === "yolo_off" ? false : Boolean(body.on);
    const yolo = on ? yoloMode.enable({ minutes: body.minutes }) : yoloMode.disable();
    try {
      if (auditLedger) auditLedger.append({ lane: "SYS", action: `yolo:${on ? "on" : "off"}`, ok: true, detail: yolo.minutesLeft ? `${yolo.minutesLeft} min` : "until off/restart" });
    } catch {}
    sendOverlay({ kind: "ambient", state: on ? "working" : "done", label: on ? "YOLO Mode on" : "Safety Mode on", detail: on ? "No popups · Esc×2 to stop" : "Asks before risky actions", ttlMs: 2600 });
    return { ok: true, yolo, turbo: turboStatus(store.getAll()), reply: yolo.reply };
  }
  return { ok: false, error: `Unknown modes action: ${action}` };
}

// ---------------------------------------------------------------------------
// Skyfall's own updates
// ---------------------------------------------------------------------------
async function handleAppUpdate(action, { live = true } = {}) {
  if (action === "on" || action === "off") {
    store.update({ autoUpdate: action === "on" });
    updater.settingChanged();
    return {
      ok: true,
      appUpdate: updater.status(),
      reply: action === "on" ? "Skyfall will download updates automatically." : "Automatic Skyfall updates are off.",
    };
  }
  const install = action === "install" && live && updater.status().state === "ready";
  const res = install ? updater.install() : await updater.check();
  return { ...res, appUpdate: updater.status() };
}

// ---------------------------------------------------------------------------
// Instant Desktop & Downloads cleaner (0 tokens, undoable)
// ---------------------------------------------------------------------------
function resolveCleanupDir(target) {
  const key = String(target || "desktop").toLowerCase().startsWith("download") ? "downloads" : "desktop";
  try {
    return { key, label: key === "downloads" ? "Downloads" : "Desktop", dir: app.getPath(key) };
  } catch {
    return { key, label: key === "downloads" ? "Downloads" : "Desktop", dir: "" };
  }
}

async function handleBridgeOrganize(body = {}) {
  const t0 = Date.now();
  const action = String(body.action || "preview").toLowerCase();
  const journalDir = app.getPath("userData");
  if (action === "undo") {
    const target = body.target ? resolveCleanupDir(body.target) : null;
    const res = undoLastCleanup({ journalDir, dir: target ? target.dir : null });
    recordAndPushMetric({ lane: "L0", action: "undo cleanup", ok: Boolean(res.ok), elapsedMs: Date.now() - t0, detail: res.reply || res.error });
    return res;
  }
  const { label, dir } = resolveCleanupDir(body.target);
  if (!dir) return { ok: false, error: "folder_unavailable", reply: `Couldn't find your ${label} folder.` };
  const plan = planCleanup(dir);
  if (action === "preview" || action === "status" || activeMode === "guide" || activeMode === "dry-run") {
    return {
      ok: Boolean(plan.ok),
      preview: true,
      folder: label,
      wouldMove: plan.moves.length,
      groups: plan.groups,
      sample: plan.moves.slice(0, 12).map((m) => `${m.name} → ${m.folder}`),
      skipped: plan.skipped.length,
      reply: previewReply(plan, label),
    };
  }
  if (manualShieldPaused) return { ok: false, error: "privacy_shield_paused", reply: "Skyfall is paused by Privacy Shield." };
  const res = applyCleanup(plan, { journalDir, label });
  recordAndPushMetric({ lane: "L0", action: `clean up ${label}`, ok: Boolean(res.ok), elapsedMs: Date.now() - t0, detail: `${res.moved || 0} moved` });
  if (res.ok && res.moved && workflows) workflows.recordRecentAction(`clean up my ${label.toLowerCase()}`, { lane: "L0", ok: true });
  return { ...res, folder: label, elapsedMs: Date.now() - t0 };
}

// ---------------------------------------------------------------------------
// "Watch & Wait for Me" Coach + Live Screen Notes
// ---------------------------------------------------------------------------
function findOnScreenTarget(snap, query) {
  const q = String(query || "").toLowerCase().trim();
  if (!q || !snap || !Array.isArray(snap.elements)) return null;
  let best = null;
  let bestScore = 0;
  for (const e of snap.elements) {
    const t = String(e.title || e.text || "").toLowerCase().trim();
    if (!t || !(e.w > 0) || !(e.h > 0)) continue;
    const score = t === q ? 3 : t.startsWith(q) ? 2 : t.includes(q) ? 1 : 0;
    if (score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  return best ? { x: best.x, y: best.y, w: best.w, h: best.h } : null;
}

async function ocrFirstMatch(query) {
  try {
    const r = await handleBridgeOcr({ query });
    const m = r && r.ok && Array.isArray(r.matches) ? r.matches[0] : null;
    return m && m.w > 0 ? { x: m.x, y: m.y, w: m.w, h: m.h } : null;
  } catch {
    return null;
  }
}

function ensureCoachSession() {
  if (coachSession) return coachSession;
  coachSession = new CoachSession({
    readSignal: async () => {
      const r = await getUiaSnapshotFast(400).catch(() => null);
      const snap = (r && r.snapshot) || lastUiaSnapshot;
      if (!snap) return null;
      return {
        hwnd: snap.hwnd || 0,
        title: snap.windowTitle || "",
        texts: (snap.elements || []).map((e) => e.title || e.text || "").filter(Boolean).slice(0, 40),
      };
    },
    readOcrHas: async (needle) => Boolean(await ocrFirstMatch(needle)),
    resolveTargetRect: async (targetQuery) => {
      if (!targetQuery) return null;
      const r = await getUiaSnapshotFast(250).catch(() => null);
      return findOnScreenTarget(r && r.snapshot, targetQuery) || (await ocrFirstMatch(targetQuery));
    },
    render: async (view) => {
      const d = activeDisplay || resolveCurrentDisplay();
      const cardX = (d && d.originX ? d.originX : 0) + 48;
      const cardY = (d && d.originY ? d.originY : 0) + 84;
      let rect = view.targetRect || null;
      if (!rect && view.step.target) {
        const r = await getUiaSnapshotFast(250).catch(() => null);
        rect = findOnScreenTarget(r && r.snapshot, view.step.target) || (await ocrFirstMatch(view.step.target));
      }
      if (rect && rect.w > 0 && rect.h > 0) {
        sendOverlay({
          kind: "target_box",
          rect,
          label: view.step.target ? `Step ${view.number}: ${view.step.target}` : `Step ${view.number}`,
          ttlMs: 3000,
        });
      }
      for (const cmd of buildCoachStepCommands(view, rect, { cardX, cardY })) {
        sendOverlay(cmd);
      }
    },
    clear: (info = {}) => {
      for (const id of ["coach_card", "coach_target", "coach_arrow", "coach_badge", "coach_stroke"]) {
        sendOverlay({ kind: "draw", op: "erase", id });
      }
      sendOverlay({ kind: "progress", done: true });
      if (info.finished) {
        sendOverlay({ kind: "draw", op: "card", id: "coach_done", ttlMs: 5000, kicker: "All done", text: `You finished "${info.title}" (${info.total} steps). Nice work!` });
      }
    },
    onEvent: (evt) => {
      if (evt.type === "coach.step" && evt.auto) sendBar({ type: "say", text: `Step ${evt.number} of ${evt.total}: ${evt.text}` });
      else if (evt.type === "coach.finished") sendBar({ type: "say", text: `Finished "${evt.title}".` });
    },
  });
  return coachSession;
}

async function drawScreenNotes(rawNotes, { keep = false, ttlMs = 20000 } = {}) {
  const notes = normalizeNotes(rawNotes);
  if (!notes.length) return { ok: false, error: "no_notes", reply: "I need at least one note to put on screen." };
  const d = activeDisplay || resolveCurrentDisplay();
  const fallbackX = (d && d.originX ? d.originX : 0) + 48;
  const fallbackY = (d && d.originY ? d.originY : 0) + 140;
  let anchored = 0;
  const placed = [];
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    const anchor = note.near ? await ocrFirstMatch(note.near) : null;
    if (anchor) anchored++;
    for (const cmd of buildNoteCommands(note, anchor, i, { fallbackX, fallbackY, ttlMs, keep })) sendOverlay(cmd);
    placed.push({ text: note.text, kind: note.kind, anchored: Boolean(anchor), near: note.near || null });
  }
  return {
    ok: true,
    count: notes.length,
    anchored,
    notes: placed,
    reply: `Put ${notes.length} note${notes.length === 1 ? "" : "s"} on screen${anchored ? ` (${anchored} pinned next to the matching text)` : ""}.`,
  };
}

async function handleBridgeCoach(body = {}) {
  const action = String(body.action || (body.method === "GET" ? "status" : "status")).toLowerCase();
  const session = ensureCoachSession();
  if (action === "status") return { ok: true, ...session.status() };
  if (action === "start") {
    if (manualShieldPaused) return { ok: false, error: "privacy_shield_paused", reply: "Resume Privacy Shield before starting a walkthrough." };
    if ((!body.steps || !body.steps.length) && body.walkthrough) {
      const builtin = getBuiltinWalkthrough(body.walkthrough);
      if (builtin) {
        return session.start({ title: body.title || builtin.title, steps: builtin.steps });
      }
    }
    return session.start({ title: body.title, steps: body.steps });
  }
  if (action === "notes_clear") {
    for (let i = 0; i < 8; i++) {
      for (const suffix of ["box", "card", "dot", "arrow", "stroke"]) sendOverlay({ kind: "draw", op: "erase", id: `note_${i}_${suffix}` });
    }
    return { ok: true, reply: "Cleared the screen notes." };
  }
  if (action === "next") return session.next();
  if (action === "back") return session.back();
  if (action === "repeat") return session.repeat();
  if (action === "stop") return session.stop("user");
  if (action === "notes" || action === "note") {
    if (manualShieldPaused) return { ok: false, error: "privacy_shield_paused", reply: "Skyfall is paused by Privacy Shield." };
    return drawScreenNotes(body.notes || (body.text ? [{ text: body.text, near: body.near, kind: body.kind }] : []), {
      keep: Boolean(body.keep),
      ttlMs: Math.max(3000, Math.min(120000, Number(body.ttlMs || body.ttl_ms) || 20000)),
    });
  }
  return { ok: false, error: `Unknown coach action: ${action}` };
}

// ---------------------------------------------------------------------------
// Clean Page Reader (0 tokens, no screenshots) + Hidden Webpage Trap Shield
// ---------------------------------------------------------------------------
async function readCleanPage(body = {}, tabTarget = {}, extConnected = false, cdpPort = 9222) {
  const maxChars = Math.max(500, Math.min(40000, Number(body.maxChars) || 12000));
  if (extConnected) {
    const res = await extensionBridge.request("dom.read_clean", { maxChars, ...tabTarget });
    if (res?.ok || res?.shielded) return res;
    // Older Browser Companion (before 2.3) doesn't know read_clean: fall back to the plain reader.
    const plain = await extensionBridge.request("dom.read", { maxChars: Math.min(6000, maxChars), ...tabTarget });
    if (plain && plain.ok) return { ...plain, clean: false, note: "Reload the Skyfall Browser Companion to use the clean reader." };
    return res && res.error !== "extension_error" ? res : plain || res;
  }
  const res = await actActiveTab(cdpPort, { action: "read" }, store.getAll());
  return res && res.ok ? { ...res, clean: false } : res;
}

function formatCleanReadReply(res) {
  if (!res || !res.ok) return `Couldn't read this page: ${(res && (res.reply || res.error)) || "no browser tab found"}`;
  const warn = res.trapShield && res.trapShield.flagged ? `${res.trapShield.notice}\n\n` : "";
  const meta = res.readingMinutes ? ` (${res.words} words · ~${res.readingMinutes} min read)` : "";
  return `${warn}${res.title || "Page"}${meta}\n${String(res.text || "").slice(0, 1800)}`;
}

async function handleBridgeNativeHost(body = {}) {
  if (!nativeMessaging) return { ok: false, error: "native_host_unavailable" };
  const rawAction = String(body.action || (body.method === "GET" ? "status" : "status")).toLowerCase();
  const action = body.method === "GET" ? "status" : rawAction;
  if (action === "status") {
    return { ok: true, ...nativeMessaging.status() };
  }
  if (action === "install") {
    const res = await nativeMessaging.install({
      extensionIds: Array.isArray(body.extensionIds) ? body.extensionIds : [],
    });
    return {
      ...res,
      reply: `Registered Skyfall zero-config Native Messaging Host for Chrome, Edge, and Brave (${res.extensionIds.length} local extension ID(s) linked).`,
    };
  }
  return { ok: false, error: `Unknown native-host action: ${action}` };
}

function handleBridgeGetScope() {
  return { ok: true, readOnly: Boolean(readOnlyScope) };
}

function handleBridgeSetScope({ readOnly } = {}) {
  if (typeof readOnly === "boolean") {
    readOnlyScope = readOnly;
  } else {
    readOnlyScope = !readOnlyScope;
  }
  if (readOnlyScope) {
    triggerHardStop("read_only_scope");
  }
  return {
    ok: true,
    readOnly: Boolean(readOnlyScope),
    reply: readOnlyScope
      ? "Read-Only Scope enabled — inspection/OCR active, all clicks and mutations blocked."
      : "Read-Only Scope disabled — live desktop and browser actions enabled.",
  };
}

function handleBridgeAudit({ limit = 40 } = {}) {
  return {
    ok: true,
    entries: auditLedger ? auditLedger.recent(limit) : [],
    stats: auditLedger ? auditLedger.stats() : { persistedCount: 0 },
    visionBudget: visionBudget ? visionBudget.stats() : null,
  };
}

async function readFreshDestinationEvidence() {
  const shield = getEffectiveShieldState();
  if (shield && shield.shielded) {
    return {
      ok: false,
      error: "privacy_shielded",
      reply: `Blocked input while Privacy Shield is active (${shield.reason || "protected window"}).`,
    };
  }
  let focusInfo = null;
  if (uia && typeof uia.focused === "function") {
    try {
      focusInfo = await uia.focused({ selfPid: process.pid });
    } catch {
      focusInfo = null;
    }
  }
  let snapshot = null;
  if ((!focusInfo || !focusInfo.ok) && typeof refreshUiaSnapshotRaw === "function") {
    snapshot = await refreshUiaSnapshotRaw().catch(() => null);
  }
  let live = focusInfo && focusInfo.ok ? focusInfo : snapshot && snapshot.ok ? snapshot : null;
  if (!live) {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Fresh destination evidence is unavailable; refused to authorize input from a stale snapshot.",
    };
  }
  let extensionTab = null;
  const needsBrowserEvidence = Boolean(
    (live && (live.tabId !== undefined && live.tabId !== null)) ||
      (live && live.activeTab) ||
      /^(?:chrome|msedge|brave|firefox)$/i.test(String((live && live.appName) || ""))
  );
  if (needsBrowserEvidence && extensionBridge && extensionBridge.isConnected()) {
    const tabsRes = await extensionBridge.request("tabs.list", { currentWindowOnly: true }, 1200).catch(() => null);
    const active = tabsRes && tabsRes.ok && Array.isArray(tabsRes.tabs) ? tabsRes.tabs.find((t) => t.selected) : null;
    if (active) {
      extensionTab = {
        tabId: active.id ?? active.tabId,
        url: active.url || "",
        documentId: active.documentId || active.url || "",
        activeTab: { id: active.id ?? active.tabId, url: active.url || "", documentId: active.documentId || active.url || "" },
        appName: live.appName,
        hwnd: live.hwnd,
        pid: live.pid,
      };
    }
    let refreshed = null;
    if (uia && typeof uia.focused === "function") {
      try {
        refreshed = await uia.focused({ selfPid: process.pid });
      } catch {
        refreshed = null;
      }
    }
    if (!refreshed || !refreshed.ok) {
      return {
        ok: false,
        error: "missing_destination_evidence",
        reply: "Destination could not be revalidated after the browser observation.",
      };
    }
    live = refreshed;
    const tabsAgain = await extensionBridge.request("tabs.list", { currentWindowOnly: true }, 1200).catch(() => null);
    const activeAgain = tabsAgain && tabsAgain.ok && Array.isArray(tabsAgain.tabs) ? tabsAgain.tabs.find((t) => t.selected) : null;
    if (!activeAgain) {
      return {
        ok: false,
        error: "missing_destination_evidence",
        reply: "Browser document identity could not be revalidated after the native observation.",
      };
    }
    extensionTab = {
      tabId: activeAgain.id ?? activeAgain.tabId,
      url: activeAgain.url || "",
      documentId: activeAgain.documentId || activeAgain.url || "",
      activeTab: {
        id: activeAgain.id ?? activeAgain.tabId,
        url: activeAgain.url || "",
        documentId: activeAgain.documentId || activeAgain.url || "",
      },
      appName: live.appName,
      hwnd: live.hwnd,
      pid: live.pid,
    };
  }
  const reconciled = reconcileDestinationEvidence(live, extensionTab);
  if (!reconciled.ok) {
    return {
      ok: false,
      error: reconciled.error,
      reply: "Destination observation is conflicting or incomplete.",
    };
  }
  return {
    ok: true,
    ...reconciled.observation,
    focus: live.focus || null,
    observation: reconciled.observation,
  };
}

async function revalidateBoundWindowTarget(expectedDestination, { route = null } = {}) {
  if (isCurrentOperationCancelled()) {
    return { ok: false, error: "cancelled", reply: "Window operation stopped because the task was cancelled." };
  }
  const shield = getEffectiveShieldState();
  if (shield && shield.shielded) {
    return {
      ok: false,
      error: "privacy_shielded",
      reply: `Blocked window action while Privacy Shield is active (${shield.reason || "protected window"}).`,
    };
  }
  if (!expectedDestination || !expectedDestination.hwnd || !uia || typeof uia.windows !== "function") {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Bound target window could not be verified.",
    };
  }
  const includeMin = Boolean(
    (route && route.kind === "monitor_window_move") ||
      (route && route.kind === "spatial_window" && route.action === "restore")
  );
  const winsRes = await uia.windows({ selfPid: process.pid, includeMinimized: true }).catch(() => null);
  if (!winsRes || winsRes.ok !== true || !Array.isArray(winsRes.windows)) {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Window list could not be read before executing window action.",
    };
  }
  const liveFg = Number(
    (win32 && typeof win32.getForegroundHwnd === "function" ? win32.getForegroundHwnd() : 0) ||
      winsRes.foregroundHwnd ||
      0
  );
  if (
    expectedDestination.arrivalForegroundHwnd &&
    liveFg &&
    liveFg !== Number(expectedDestination.arrivalForegroundHwnd)
  ) {
    return {
      ok: false,
      error: "destination_window_mismatch",
      reply: "Foreground window changed while spatial action was queued.",
    };
  }
  const liveWin = winsRes.windows.find((w) => w && Number(w.hwnd) === Number(expectedDestination.hwnd));
  if (!liveWin) {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Bound target window disappeared before executing action.",
    };
  }
  if (expectedDestination.pid && Number(liveWin.pid || 0) && Number(liveWin.pid) !== Number(expectedDestination.pid)) {
    return {
      ok: false,
      error: "destination_pid_mismatch",
      reply: "Bound target window PID changed before executing action.",
    };
  }
  if (expectedDestination.appName && liveWin.appName) {
    const expApp = String(expectedDestination.appName).trim().toLowerCase().replace(/\.exe$/i, "");
    const obsApp = String(liveWin.appName).trim().toLowerCase().replace(/\.exe$/i, "");
    if (expApp && obsApp && expApp !== obsApp) {
      return {
        ok: false,
        error: "destination_app_mismatch",
        reply: `Bound target window app changed from "${expectedDestination.appName}" to "${liveWin.appName}".`,
      };
    }
  }
  const spatialSpec =
    expectedDestination.spatialSpec ||
    (route && route.kind === "spatial_window"
      ? { direction: route.direction, anchorQuery: route.anchorQuery }
      : null);
  if (spatialSpec) {
    const candidates = includeMin ? winsRes.windows : winsRes.windows.filter((w) => !w.minimized);
    const reResolved = resolveSpatialWindow(candidates, {
      direction: spatialSpec.direction,
      anchorQuery: spatialSpec.anchorQuery,
      foregroundHwnd: liveFg,
    });
    if (!reResolved.ok || !reResolved.target || Number(reResolved.target.hwnd) !== Number(expectedDestination.hwnd)) {
      return {
        ok: false,
        error: "destination_window_mismatch",
        reply: "A different window moved into the requested spatial position before execution.",
      };
    }
  }
  return { ok: true, window: liveWin, foregroundHwnd: liveFg };
}

async function authorizeBoundDestination(expectedDestination, extras = {}) {
  if (isCurrentOperationCancelled()) {
    return { ok: false, error: "cancelled", reply: "Dependent write stopped because the task was cancelled." };
  }
  const fresh = await readFreshDestinationEvidence();
  if (!fresh.ok) return fresh;
  if (extras.pointer) {
    if (!win32 || typeof win32.windowFromPoint !== "function" || typeof win32.getRootHwnd !== "function") {
      return {
        ok: false,
        error: "pointer_recipient_unavailable",
        reply: "Pointer recipient verification is unavailable; refused unbound global pointer input.",
      };
    }
    const ptr = typeof extras.x === "number" && typeof extras.y === "number"
      ? { x: extras.x, y: extras.y }
      : (typeof win32.getCursorPos === "function" ? win32.getCursorPos() : null);
    if (!ptr) {
      return { ok: false, error: "pointer_recipient_unavailable", reply: "Pointer coordinates are unavailable." };
    }
    const under = win32.windowFromPoint(ptr.x, ptr.y);
    const underHwnd = Number((under && (under.hwnd || under)) || 0);
    if (!underHwnd) {
      return {
        ok: false,
        error: "pointer_recipient_unknown",
        reply: "Pointer recipient could not be established.",
      };
    }
    const root = Number(win32.getRootHwnd(underHwnd) || 0);
    const expectedHwnd = Number((expectedDestination && expectedDestination.hwnd) || fresh.hwnd || 0);
    if (expectedHwnd && root !== expectedHwnd && underHwnd !== expectedHwnd) {
      return {
        ok: false,
        error: "pointer_recipient_mismatch",
        reply: "Pointer recipient is not the authorized destination window.",
      };
    }
    extras.validatedPointer = { x: ptr.x, y: ptr.y, hwnd: underHwnd, root: root || underHwnd };
  }
  if (win32 && typeof win32.getForegroundHwnd === "function" && expectedDestination && expectedDestination.hwnd) {
    const foreground = Number(win32.getForegroundHwnd() || 0);
    if (!foreground || foreground !== Number(expectedDestination.hwnd)) {
      return {
        ok: false,
        error: foreground ? "destination_window_mismatch" : "missing_destination_evidence",
        reply: "Foreground window changed or disappeared before input.",
      };
    }
  }
  const current = {
    ...(fresh.observation || fresh),
    focus: fresh.focus || null,
    stale: false,
    cached: false,
  };
  const auth = authorizeDestinationEffect(expectedDestination, current, {
    cancelled: isCurrentOperationCancelled(),
    shielded: Boolean(getEffectiveShieldState().shielded),
    requireFresh: true,
    sessionGeneration: sessionManager && sessionManager.state ? sessionManager.state.generation : null,
    instructionRevision: sessionManager && typeof sessionManager.currentRevision === "function" ? sessionManager.currentRevision() : null,
  });
  if (!auth.ok) return auth;
  return { ok: true, ...current, pointer: extras.validatedPointer || null, reason: auth.reason };
}

function bindExecutorDestination(destCheck, expectedDestination) {
  if (!executor || typeof executor.setContext !== "function") return;
  const windowId = resolveVerifiedWindowId(expectedDestination, destCheck);
  executor.setContext({ windowId });
}

function verifyLivePointerTarget(validated, expectedDestination) {
  if (isCurrentOperationCancelled()) {
    return { ok: false, error: "cancelled", reply: "Dependent write stopped because the task was cancelled." };
  }
  const shield = getEffectiveShieldState();
  if (shield && shield.shielded) {
    return {
      ok: false,
      error: "privacy_shielded",
      reply: `Blocked input while Privacy Shield is active (${shield.reason || "protected window"}).`,
    };
  }
  if (!validated) {
    return { ok: false, error: "pointer_recipient_unavailable", reply: "Validated pointer coordinates are unavailable." };
  }
  if (!win32 || typeof win32.getCursorPos !== "function" || typeof win32.windowFromPoint !== "function" || typeof win32.getRootHwnd !== "function") {
    return {
      ok: false,
      error: "pointer_recipient_unavailable",
      reply: "Pointer recipient verification is unavailable; refused unbound global pointer input.",
    };
  }
  const now = win32.getCursorPos();
  if (!now || now.x !== validated.x || now.y !== validated.y) {
    return {
      ok: false,
      error: "pointer_moved",
      reply: "Pointer moved after authorization; refused unbound coordinate fallback.",
    };
  }
  const under = win32.windowFromPoint(now.x, now.y);
  const underHwnd = Number((under && (under.hwnd || under)) || 0);
  if (!underHwnd) {
    return {
      ok: false,
      error: "pointer_recipient_unknown",
      reply: "Pointer recipient could not be established.",
    };
  }
  const root = Number(win32.getRootHwnd(underHwnd) || 0);
  const expectedHwnd = Number((expectedDestination && expectedDestination.hwnd) || validated.root || validated.hwnd || 0);
  if (expectedHwnd && root !== expectedHwnd && underHwnd !== expectedHwnd) {
    return {
      ok: false,
      error: "pointer_recipient_mismatch",
      reply: "Pointer recipient is not the authorized destination window.",
    };
  }
  if (typeof win32.getForegroundHwnd === "function" && expectedDestination && expectedDestination.hwnd) {
    const foreground = Number(win32.getForegroundHwnd() || 0);
    if (!foreground || foreground !== Number(expectedDestination.hwnd)) {
      return {
        ok: false,
        error: foreground ? "destination_window_mismatch" : "missing_destination_evidence",
        reply: "Foreground window changed or disappeared before input.",
      };
    }
  }
  return { ok: true, pointer: { x: now.x, y: now.y, hwnd: underHwnd, root: root || underHwnd } };
}

async function confirmPointerUnchanged(destCheck, expectedDestination) {
  const validated = destCheck && destCheck.pointer;
  const before = verifyLivePointerTarget(validated, expectedDestination);
  if (!before.ok) return before;
  const auth = await authorizeBoundDestination(expectedDestination, {
    pointer: true,
    x: validated.x,
    y: validated.y,
  });
  if (!auth.ok) return auth;
  return verifyLivePointerTarget(validated, expectedDestination);
}

async function revalidateInputDestination({
  expectedApp = "",
  expectedHwnd = 0,
  expectedTabId = null,
} = {}) {
  const shield = getEffectiveShieldState();
  if (shield && shield.shielded) {
    return {
      ok: false,
      error: "privacy_shielded",
      reply: `Blocked input while Privacy Shield is active (${shield.reason || "protected window"}).`,
    };
  }
  if (expectedTabId !== null && expectedTabId !== undefined && extensionBridge && extensionBridge.isConnected()) {
    const tabsRes = await extensionBridge.request("tabs.list", { currentWindowOnly: true }, 1200).catch(() => null);
    const active = tabsRes && tabsRes.ok && Array.isArray(tabsRes.tabs) ? tabsRes.tabs.find((t) => t.selected) : null;
    if (!active || (active.id ?? active.index) !== expectedTabId) {
      return {
        ok: false,
        error: "destination_tab_mismatch",
        reply: "Active browser tab changed before input; stopped safely.",
      };
    }
  }
  if (!uia || typeof uia.focused !== "function") {
    if (expectedApp || expectedHwnd) {
      return {
        ok: false,
        error: "missing_destination_evidence",
        reply: "Couldn't verify the intended input destination.",
      };
    }
    return { ok: true };
  }
  let focusInfo = null;
  try {
    focusInfo = await uia.focused({ selfPid: process.pid });
  } catch {
    focusInfo = null;
  }
  if (!focusInfo || !focusInfo.ok) {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Couldn't verify the focused input destination.",
    };
  }
  if (focusInfo.isSelf) {
    return { ok: false, error: "off_target_window", reply: "Refused to type into Skyfall's own window." };
  }
  if (focusInfo.focus && focusInfo.focus.isPassword) {
    return { ok: false, error: "password_field_blocked", reply: "Blocked by Privacy Shield: focused control is a password field." };
  }
  if (expectedHwnd && Number(focusInfo.hwnd || 0) !== Number(expectedHwnd)) {
    return {
      ok: false,
      error: "destination_window_mismatch",
      reply: `Destination window changed before input (expected hwnd ${expectedHwnd}, saw ${focusInfo.hwnd || 0}).`,
    };
  }
  if (expectedApp) {
    const { doesWindowMatchAppTarget } = require("./verified-actions");
    const appCheck = doesWindowMatchAppTarget(expectedApp, {
      appName: focusInfo.appName,
      windowTitle: focusInfo.windowTitle,
      hwnd: focusInfo.hwnd,
    });
    if (!appCheck.matched) {
      return {
        ok: false,
        error: "destination_app_mismatch",
        reply: appCheck.detail || `Destination app mismatch: expected "${expectedApp}".`,
      };
    }
  }
  const fresh = await readFreshDestinationEvidence();
  if (!fresh.ok) return fresh;
  return {
    ok: true,
    appName: fresh.appName || focusInfo.appName || "",
    windowTitle: fresh.windowTitle || focusInfo.windowTitle || "",
    hwnd: Number(fresh.hwnd || focusInfo.hwnd || 0),
    pid: Number(fresh.pid || focusInfo.pid || 0) || 0,
    tabId: fresh.tabId,
    documentId: fresh.documentId || "",
    elementId: fresh.elementId || "",
    focus: fresh.focus || focusInfo.focus || null,
  };
}

function ensureTextComposer() {
  if (!textComposer) {
    textComposer = new TextComposer({
      win32,
      uia,
      extensionBridge,
      getShieldState: () => getEffectiveShieldState(),
      getActiveTab: async () => {
        if (extensionBridge && extensionBridge.isConnected()) {
          const res = await extensionBridge.request("tabs.list", { currentWindowOnly: true }, 1200).catch(() => null);
          const active = res && res.ok && Array.isArray(res.tabs) ? res.tabs.find((t) => t.selected) : null;
          if (active) return { tabId: active.id ?? active.tabId, title: active.title || "", url: active.url || "", documentId: active.documentId || active.url || "" };
        }
        return null;
      },
      selfPid: process.pid,
    });
  }
  return textComposer;
}

async function handleBridgeTargeting(body = {}) {
  const query = String(body.query || "").trim();
  if (!query) return { ok: false, error: "query_required" };
  const cfg = store.getAll();
  const snapRes = await getUiaSnapshotFast(250).catch(() => null);
  const snap = (snapRes && snapRes.snapshot) || lastUiaSnapshot;
  let domElements = [];
  if (body.includeDom !== false && extensionBridge && extensionBridge.isConnected() && !readBlock()) {
    const domRes = await extensionBridge.request("dom.inspect", { limit: 60 }, 2200).catch(() => null);
    if (domRes && domRes.ok && Array.isArray(domRes.elements)) {
      domElements = shieldResult(domRes, { source: "page" }).elements || [];
    }
  }
  return semanticResolver.resolve(query, {
    domElements,
    uiaElements: (snap && snap.elements) || [],
    ocrMatches: Array.isArray(body.ocrMatches) ? body.ocrMatches : [],
    fetchOcr: body.includeOcr ? async (q) => handleBridgeOcr({ query: q }) : null,
    localPatchProbe: body.localPatchProbe || null,
    appName: (snap && snap.appName) || "",
    hwnd: (snap && snap.hwnd) || 0,
    windowId: (snap && snap.windowId) || "",
    displayEpoch: perceptionEngine ? perceptionEngine.displayEpoch : 0,
    invalidatedKeys: perceptionEngine ? perceptionEngine.invalidatedTargetKeys : null,
    windowBounds: snap && snap.frame ? snap.frame : null,
    stateVersion: perceptionEngine && perceptionEngine.newest() ? perceptionEngine.newest().version : 1,
    consequential: body.consequential !== undefined ? Boolean(body.consequential) : null,
    zeroCloudMode: Boolean(cfg.zeroCloudMode),
  });
}

async function handleBridgeCrossApp(body = {}) {
  if (manualShieldPaused) {
    return { ok: false, error: "privacy_shield_paused", reply: "Skyfall is paused by Privacy Shield." };
  }
  ensureTextComposer();
  if (!crossAppRunner) {
    crossAppRunner = new CrossAppWorkflowRunner({
      uia,
      win32,
      extensionBridge,
      clipboard,
      textComposer,
      openOrFocusApp: async (appQuery) => {
        const focused = await executeVerifiedFocusApp(
          { query: appQuery },
          { uia, selectTabFn: (opts) => handleBridgeSelectTab(opts), selfPid: process.pid }
        );
        if (focused && focused.ok) return focused;
        return executeVerifiedOpen(
          { target: appQuery },
          { uia, extensionBridge, executor, shell, selectTabFn: (opts) => handleBridgeSelectTab(opts), selfPid: process.pid }
        );
      },
      selectTab: (opts) => handleBridgeSelectTab(opts),
      requestApproval: (summary, opts) => requestLocalApproval({ summary, ...(opts || {}), hardGate: true }),
      selfPid: process.pid,
    });
  }
  const token =
    typeof cancellationController !== "undefined" && cancellationController
      ? cancellationController.createOperationToken({ source: "cross_app" })
      : createCancellationToken();
  activeCancellationToken = token;
  try {
    const runCross = () =>
      crossAppRunner.run({
        source: body.source || {},
        destination: body.destination || {},
        isSecret: Boolean(body.isSecret),
        verify: body.verify !== false,
        token,
      });
    return typeof operationContextStore !== "undefined" && operationContextStore
      ? await operationContextStore.run({ token, ownerId: token.id }, runCross)
      : await runCross();
  } finally {
    if (token && typeof token.unregister === "function") token.unregister();
    if (activeCancellationToken === token) activeCancellationToken = null;
  }
}

async function handleBridgeSession(body = {}) {
  if (!localPlanner) {
    localPlanner = new LocalMultiStepPlanner({
      classify: classifyCommand,
      workflows,
      sessionManager,
    });
  }
  const action = String(body.action || (body.method === "GET" ? "status" : "status")).toLowerCase();
  if (action === "status") {
    return { ok: true, ...sessionManager.snapshot() };
  }
  if (action === "start") {
    const cfg = store.getAll();
    const snap = sessionManager.startSession({
      sessionId: body.sessionId,
      goal: body.goal || "",
      tokenMode: body.tokenMode || cfg.tokenMode || "eco",
      zeroCloudMode: body.zeroCloudMode !== undefined ? Boolean(body.zeroCloudMode) : Boolean(cfg.zeroCloudMode),
      budgetOverrides: body.budget || {},
    });
    return { ok: true, ...snap };
  }
  if (action === "end" || action === "reset") {
    return sessionManager.endSession(body.reason || "user_ended");
  }
  if (action === "validate_envelope") {
    const curObs = sessionManager.state.currentObservation;
    return {
      ok: true,
      ...validateActionEnvelope(body.envelope, {
        currentObservationVersion: curObs ? curObs.version : null,
      }),
    };
  }
  if (action === "plan") {
    return {
      ok: true,
      ...localPlanner.createPlan(body.goal || body.command || "", {
        activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
      }),
    };
  }
  if (action === "execute_plan") {
    if (manualShieldPaused) {
      return { ok: false, error: "privacy_shield_paused", reply: "Skyfall is paused by Privacy Shield." };
    }
    const rawGoal = String(body.goal || body.command || "").trim();
    const goalRoute = typeof classifyCommand === "function" ? classifyCommand(rawGoal) : null;
    if (goalRoute && goalRoute.kind === "correction_stop" && typeof handleBridgeDo === "function") {
      return handleBridgeDo({ command: rawGoal, mode: body.mode || null });
    }
    const cfg = store.getAll();
    const token =
      typeof cancellationController !== "undefined" && cancellationController
        ? cancellationController.createOperationToken({ source: "session_plan" })
        : createCancellationToken();
    activeCancellationToken = token;
    try {
      const productionReplan = createProductionLocalReplanner({ planner: localPlanner });
      const runPlan = () =>
        localPlanner.executePlan(rawGoal, {
          token,
          zeroCloudMode: Boolean(cfg.zeroCloudMode),
          tokenMode: cfg.tokenMode || "eco",
          budgetOverrides: body.budget || {},
          maxReplans: body.maxReplans !== undefined ? Number(body.maxReplans) : 2,
          replan: productionReplan,
          readState: async () => {
            const [snapRes, winsRes, tabsRes] = await Promise.all([
              getUiaSnapshotFast(120).catch(() => null),
              uia ? uia.windows({ selfPid: process.pid }).catch(() => null) : Promise.resolve(null),
              uia ? uia.browserTabs({ selfPid: process.pid }).catch(() => null) : Promise.resolve(null),
            ]);
            const snap = (snapRes && snapRes.snapshot) || (typeof lastUiaSnapshot !== "undefined" ? lastUiaSnapshot : null);
            if (!snap && !winsRes && !tabsRes) return null;
            return {
              ...(snap || {}),
              openWindows: winsRes && Array.isArray(winsRes.windows) ? winsRes.windows : [],
              browserTabs: tabsRes && Array.isArray(tabsRes.tabs) ? tabsRes.tabs : [],
            };
          },
          executeStep: (step, meta) =>
            handleBridgeDo({
              command: step.command,
              mode: body.mode || null,
              allowDuplicate: true,
              expectedDestination: (meta && meta.destinationBinding) || null,
            }),
        });
      return typeof operationContextStore !== "undefined" && operationContextStore
        ? await operationContextStore.run({ token, ownerId: token.id }, runPlan)
        : await runPlan();
    } finally {
      if (token && typeof token.unregister === "function") token.unregister();
      if (activeCancellationToken === token) activeCancellationToken = null;
    }
  }
  return { ok: false, error: `Unknown session action: ${action}` };
}

async function handleBridgePerception(body = {}) {
  if (!perceptionEngine) return { ok: false, error: "perception_unavailable" };
  const action = String(body.action || (body.method === "GET" ? "observe" : "observe")).toLowerCase();
  if (action === "status") {
    return { ok: true, ...perceptionEngine.status() };
  }
  if (action === "start") {
    return {
      ok: true,
      ...perceptionEngine.startSession({
        isActiveTask: () => Boolean(isBusy || brainTaskActive),
        includeVisualGrid: body.includeVisualGrid !== false,
      }),
    };
  }
  if (action === "stop") {
    perceptionEngine.stopSession();
    return { ok: true, ...perceptionEngine.status() };
  }
  if (action === "roi") {
    if (!body.rect || typeof body.rect !== "object") {
      return { ok: false, error: "rect_required" };
    }
    return perceptionEngine.captureTargetRoi(body.rect, {
      padding: body.padding !== undefined ? Number(body.padding) : 48,
      quality: body.quality !== undefined ? Number(body.quality) : 75,
    });
  }
  if (action === "resolve_target") {
    const state =
      body.refresh || !perceptionEngine.newest()
        ? await perceptionEngine.observe({
            includeVisualGrid: Boolean(body.includeVisualGrid),
            includeDom: body.includeDom !== false,
            includeOcr: Boolean(body.includeOcr),
          })
        : perceptionEngine.newest();
    return perceptionEngine.resolveVisibleTarget(body.query || "", state);
  }
  const state = await perceptionEngine.observe({
    includeVisualGrid: Boolean(body.includeVisualGrid),
    includeDom: body.includeDom !== false,
    includeOcr: Boolean(body.includeOcr),
    includeWindows: Boolean(body.includeWindows),
  });
  return { ok: true, state };
}

async function handleBridgeDoctor() {
  const uiaPing = uia ? await uia.ping().catch(() => null) : null;
  return runDoctorDiagnostics({
    uiaPing,
    pythonExe: resolvePythonExe(),
    uiaExe: resolveUiaExe(),
    nativeHostExe: resolveNativeHostExe(),
    nativeMessagingStatus: nativeMessaging ? nativeMessaging.status() : null,
    extensionStatus: extensionBridge ? extensionBridge.getStatus() : null,
    brainConnected: Boolean(brain && brain.verified),
    displays: getNormalizedDisplays(),
    shield: getEffectiveShieldState(),
    scope: { readOnly: Boolean(readOnlyScope) },
    auditStats: auditLedger ? auditLedger.stats() : null,
    capturePumpStats: l4CapturePump ? l4CapturePump.stats() : null,
  });
}

async function handleBridgeUpdateCheck(body = {}) {
  const force = Boolean(body && body.force);
  if (!force && lastUpdateCheck && lastUpdateCheck.ok && Date.now() - lastUpdateCheckedAt < UPDATE_CHECK_CACHE_MS) {
    return lastUpdateCheck;
  }
  const currentVersion = app.getVersion ? app.getVersion() : "3.0.0";
  const res = await checkLatestRelease({ currentVersion });
  lastUpdateCheck = res;
  lastUpdateCheckedAt = Date.now();
  return res;
}

/** Use the in-browser companion (~1-3 ms) for tab ops when it can serve the request exactly. */
function canUseExtensionForTabs(browser = "", hwnd = 0) {
  if (hwnd) return false;
  if (!extensionBridge || !extensionBridge.isConnected()) return false;
  const extBrowser = String((extensionBridge.getStatus() || {}).browser || "chrome").toLowerCase();
  const want = String(browser || "").toLowerCase();
  if (!want) return true;
  const norm = want === "edge" ? "msedge" : want;
  const normExt = extBrowser === "edge" ? "msedge" : extBrowser;
  return norm === normExt;
}

function mapExtensionTab(t) {
  return {
    hwnd: 0,
    browser: t.browser || "chrome",
    index: t.index,
    title: t.title || "",
    selected: Boolean(t.selected),
    url: t.url || "",
    tabId: t.id,
    windowId: t.windowId,
  };
}

async function handleBridgeTabs({ browser = "", hwnd = 0 } = {}) {
  if (canUseExtensionForTabs(browser, hwnd)) {
    try {
      const ext = await extensionBridge.request("tabs.list", { currentWindowOnly: true }, 2500);
      if (ext && ext.ok && Array.isArray(ext.tabs)) {
        const tabs = ext.tabs.map(mapExtensionTab);
        return { ok: true, tabs, count: tabs.length, elapsedMs: ext.elapsedMs || 0, via: "extension" };
      }
    } catch {}
  }
  if (!uia) return { ok: false, error: "uia_unavailable", tabs: [], count: 0 };
  const res = await uia.browserTabs({ browser, hwnd, selfPid: process.pid });
  return {
    ok: Boolean(res && res.ok),
    tabs: res && Array.isArray(res.tabs) ? res.tabs : [],
    count: res && Array.isArray(res.tabs) ? res.tabs.length : 0,
    elapsedMs: (res && res.elapsedMs) || 0,
    via: "uia",
    ...(res && res.error ? { error: res.error } : {}),
  };
}

async function handleBridgeCloseTabs({ keepFirst, index, indices, activeOnly, query, browser = "", hwnd = 0 } = {}) {
  const t0 = Date.now();
  if (manualShieldPaused) {
    return {
      ok: false,
      error: "privacy_shield_paused",
      reply: "Skyfall is paused by Privacy Shield. Resume Privacy Shield to close tabs.",
      closedCount: 0,
      closedTitles: [],
      remainingTabs: [],
      elapsedMs: Date.now() - t0,
    };
  }
  if (canUseExtensionForTabs(browser, hwnd)) {
    try {
      const ext = await extensionBridge.request("tabs.close", { keepFirst, index, indices, activeOnly, query }, 4000);
      if (ext && ext.ok) {
        const remainingTabs = Array.isArray(ext.remainingTabs) ? ext.remainingTabs.map(mapExtensionTab) : [];
        recordAndPushMetric({
          lane: "L2",
          action: activeOnly ? "close active tab" : keepFirst !== undefined ? `keep first ${keepFirst} tabs` : query ? `close "${query}" tabs` : "close tabs",
          ok: true,
          elapsedMs: Date.now() - t0,
          detail: `Closed ${ext.closedCount || 0} tab(s), ${remainingTabs.length} left`,
        });
        return {
          ok: true,
          closedCount: ext.closedCount || 0,
          closedTitles: Array.isArray(ext.closedTitles) ? ext.closedTitles : [],
          remainingTabs,
          elapsedMs: ext.elapsedMs || Date.now() - t0,
          via: "extension",
        };
      }
    } catch {}
  }
  if (!uia) {
    return { ok: false, error: "uia_unavailable", closedCount: 0, closedTitles: [], remainingTabs: [], elapsedMs: 0 };
  }
  const res = await uia.closeBrowserTabs({
    keepFirst,
    index,
    indices,
    activeOnly,
    query,
    browser,
    hwnd,
    selfPid: process.pid,
  });
  const detail = res && res.ok
    ? `Closed ${res.closedCount || 0} tab(s), ${(res.remainingTabs || []).length} left`
    : (res && res.error) || "close_failed";
  const label = activeOnly
    ? "close active tab"
    : keepFirst !== undefined
      ? `keep first ${keepFirst} tabs`
      : query
        ? `close "${query}" tabs`
        : index
          ? `close tab #${index}`
          : "close tabs";
  recordAndPushMetric({ lane: "L0", action: label, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail });
  return {
    ok: Boolean(res && res.ok),
    closedCount: (res && res.closedCount) || 0,
    closedTitles: (res && Array.isArray(res.closedTitles) ? res.closedTitles : []),
    remainingTabs: (res && Array.isArray(res.remainingTabs) ? res.remainingTabs : []),
    elapsedMs: (res && res.elapsedMs) || Date.now() - t0,
    ...(res && res.error ? { error: res.error } : {}),
  };
}

async function handleBridgeSelectTab({ index, query, browser = "", hwnd = 0 } = {}) {
  const t0 = Date.now();
  if (manualShieldPaused) {
    return {
      ok: false,
      error: "privacy_shield_paused",
      reply: "Skyfall is paused by Privacy Shield. Resume Privacy Shield to switch tabs.",
      elapsedMs: Date.now() - t0,
    };
  }
  if (canUseExtensionForTabs(browser, hwnd)) {
    try {
      const ext = await extensionBridge.request("tabs.select", { index, query }, 2500);
      if (ext && ext.ok && ext.tab) {
        const tab = mapExtensionTab(ext.tab);
        recordAndPushMetric({ lane: "L2", action: index ? `switch to tab #${index}` : `switch to "${query}" tab`, ok: true, elapsedMs: Date.now() - t0, detail: `Tab #${tab.index}: ${tab.title}` });
        return { ok: true, tab, elapsedMs: ext.elapsedMs || Date.now() - t0, via: "extension" };
      }
    } catch {}
  }
  if (!uia) return { ok: false, error: "uia_unavailable", elapsedMs: 0 };
  const res = await uia.selectBrowserTab({ index, query, browser, hwnd, selfPid: process.pid });
  const detail = res && res.ok && res.tab ? `Tab #${res.tab.index}: ${res.tab.title}` : (res && res.error) || "select_failed";
  const label = index ? `switch to tab #${index}` : `switch to "${query}" tab`;
  recordAndPushMetric({ lane: "L0", action: label, ok: Boolean(res && res.ok), elapsedMs: Date.now() - t0, detail });
  return {
    ok: Boolean(res && res.ok),
    tab: (res && res.tab) || null,
    elapsedMs: (res && res.elapsedMs) || Date.now() - t0,
    ...(res && res.error ? { error: res.error } : {}),
  };
}

function handleBridgeGetShield() {
  return { ok: true, ...getEffectiveShieldState() };
}

function handleBridgeSetShield({ paused } = {}) {
  if (typeof paused === "boolean") {
    manualShieldPaused = paused;
  } else {
    manualShieldPaused = !manualShieldPaused;
  }
  privacyShieldState = getEffectiveShieldState();
  if (manualShieldPaused) {
    triggerHardStop("shield");
  }
  sendBar({
    type: "uia.update",
    appName: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
    windowTitle: (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
    elementCount: (lastUiaSnapshot && lastUiaSnapshot.elements ? lastUiaSnapshot.elements.length : 0),
    passwordRects: (lastUiaSnapshot && lastUiaSnapshot.passwordRects) || [],
    privateFrame: store && store.getAll().captureMode === "app" && lastUiaSnapshot ? lastUiaSnapshot.frame : null,
    shield: privacyShieldState,
    activeDisplay,
  });
  syncShieldToBrain(lastUiaSnapshot);
  return { ok: true, ...privacyShieldState };
}

/**
 * Cold-start privacy pre-scan (~20-40 ms): foreground identity for Privacy Shield + every password
 * field rect via one server-side UIA search. Returns null on any failure so callers fall back to
 * the full window walk (fail-closed: never capture without a successful scan or walk).
 */
async function fastPrivacyScan() {
  if (!uia || typeof uia.privacyScan !== "function") return null;
  try {
    const cfg = store.getAll();
    const targetPid = cfg.captureMode === "app" && cfg.targetApp && cfg.targetApp.pid ? Number(cfg.targetApp.pid) : 0;
    const scan = await uia.privacyScan({ selfPid: process.pid, targetPid });
    if (!scan || !scan.ok) return null;
    autoPrivacyShieldState = windowPrivacy(scan);
    privacyShieldState = getEffectiveShieldState();
    const all = getNormalizedDisplays();
    const target = cfg.displayTarget;
    const fixed = target && target !== "auto" ? all.find((dd) => String(dd.id) === String(target)) : null;
    activeDisplay = fixed || (scan.frame ? pickDisplayForRect(all, scan.frame) : resolveCurrentDisplay());
    return {
      appName: scan.appName || "",
      windowTitle: scan.windowTitle || "",
      hwnd: scan.hwnd || 0,
      frame: scan.frame || null,
      passwordRects: Array.isArray(scan.passwordRects) ? scan.passwordRects : [],
      scanMs: scan.scanMs,
    };
  } catch {
    return null;
  }
}

async function handleBridgeScreenshot(opts = {}) {
  const live = foregroundPrivacy();
  if (live.shielded) return { ok: true, ...live, jpegBase64: null, dataUrl: null };
  const needElements = Boolean(opts && opts.needElements === true);
  let snap = null;
  let privacyVia = "walk";
  if (snapshotCache && snapshotCache.isFresh(250)) {
    snap = lastUiaSnapshot;
    privacyVia = "warm";
  } else if (!needElements) {
    snap = await fastPrivacyScan();
    if (snap) privacyVia = "scan";
  }
  if (!snap) {
    const warmSnap = await getUiaSnapshotFast(250).catch(() => null);
    snap = warmSnap && warmSnap.snapshot;
    privacyVia = warmSnap && warmSnap.cached ? "warm" : "walk";
  }
  const shield = readBlock() || windowPrivacy(snap);
  const capturedAt = new Date().toISOString();
  const activeApp = (snap && snap.appName) || "";
  const windowTitle = (snap && snap.windowTitle) || "";

  // Fail-closed: NEVER return screen pixels when Privacy Shield is active or manually paused.
  if (shield.shielded) {
    return {
      ok: true,
      shielded: true,
      reason: shield.reason,
      jpegBase64: null,
      dataUrl: null,
      width: 0,
      height: 0,
      activeApp,
      windowTitle: "",
      passwordRectsMasked: 0,
      capturedAt,
    };
  }

  if (!snap?.hwnd) return { ok: false, shielded: true, reason: "Could not check the active window." };
  const d = activeDisplay || resolveCurrentDisplay();
  const cfg = store.getAll();
  const passwordRects = (snap && Array.isArray(snap.passwordRects) ? snap.passwordRects : []);
  const privateFrame = cfg.captureMode === "app" && snap && snap.frame ? snap.frame : null;

  try {
    const scale = Math.min(1, 1280 / Math.max(1, d.screenWidth, d.screenHeight));
    const thumbW = Math.max(2, Math.round(d.screenWidth * scale));
    const thumbH = Math.max(2, Math.round(d.screenHeight * scale));

    // Fast path: native Win32 GDI screen capture inside skyfall-uia.exe (~5-15ms, single display, native password masking).
    if (uia && typeof uia.capture === "function") {
      try {
        const nativeRes = await uia.capture({
          x: d.originX,
          y: d.originY,
          w: d.screenWidth,
          h: d.screenHeight,
          outW: thumbW,
          outH: thumbH,
          quality: 75,
          passwordRects,
          privateFrame,
        });
        const blocked = readBlock();
        if (blocked) return blocked;
        if (nativeRes && nativeRes.ok && nativeRes.jpegBase64) {
          lastCapturedFrame = {
            jpegBase64: nativeRes.jpegBase64,
            width: nativeRes.width,
            height: nativeRes.height,
            activeApp,
            windowTitle,
            passwordRectsMasked: Number(nativeRes.passwordRectsMasked) || 0,
            capturedAt,
          };
          return {
            ok: true,
            shielded: false,
            reason: null,
            jpegBase64: nativeRes.jpegBase64,
            dataUrl: `data:image/jpeg;base64,${nativeRes.jpegBase64}`,
            width: nativeRes.width,
            height: nativeRes.height,
            activeApp,
            windowTitle,
            passwordRectsMasked: Number(nativeRes.passwordRectsMasked) || 0,
            captureMs: nativeRes.captureMs,
            encodeMs: nativeRes.encodeMs,
            elapsedMs: nativeRes.elapsedMs,
            privacyVia,
            via: "native-gdi",
            capturedAt,
          };
        }
      } catch {}
    }

    const blocked = readBlock();
    if (blocked) return blocked;
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: thumbW, height: thumbH },
    });
    const afterCapture = readBlock();
    if (afterCapture) return afterCapture;
    const match = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
    if (match && match.thumbnail && !match.thumbnail.isEmpty()) {
      const sz = match.thumbnail.getSize();
      let jpegBuf;
      let maskedCount = 0;
      if (passwordRects.length || privateFrame) {
        const bmp = Buffer.from(match.thumbnail.toBitmap());
        const maskRes = maskBgraPasswordRects(bmp, sz.width, sz.height, {
          passwordRects,
          display: d,
          privateFrame,
        });
        maskedCount = maskRes.maskedCount;
        jpegBuf = nativeImage.createFromBitmap(bmp, { width: sz.width, height: sz.height }).toJPEG(75);
      } else {
        jpegBuf = match.thumbnail.toJPEG(75);
      }
      const jpegBase64 = jpegBuf.toString("base64");
      lastCapturedFrame = {
        jpegBase64,
        width: sz.width,
        height: sz.height,
        activeApp,
        windowTitle,
        passwordRectsMasked: maskedCount,
        capturedAt,
      };
      return {
        ok: true,
        shielded: false,
        reason: null,
        jpegBase64,
        dataUrl: `data:image/jpeg;base64,${jpegBase64}`,
        width: sz.width,
        height: sz.height,
        activeApp,
        windowTitle,
        passwordRectsMasked: maskedCount,
        capturedAt,
      };
    }
  } catch {}

  if (lastCapturedFrame && lastCapturedFrame.jpegBase64 && !passwordRects.length) {
    return {
      ok: true,
      shielded: false,
      reason: null,
      ...lastCapturedFrame,
      dataUrl: `data:image/jpeg;base64,${lastCapturedFrame.jpegBase64}`,
    };
  }

  return {
    ok: false,
    shielded: false,
    reason: null,
    error: "capture_unavailable",
    jpegBase64: null,
    dataUrl: null,
    width: 0,
    height: 0,
    activeApp,
    windowTitle,
    passwordRectsMasked: 0,
    capturedAt,
  };
}

function handleBridgeActivity({ limit = 25 } = {}) {
  return {
    ok: true,
    ...metrics.snapshot(limit),
  };
}

async function handleBridgeSetMode(mode) {
  if (!["dry-run", "background", "drive", "guide"].includes(mode)) {
    return { ok: false, error: "invalid mode" };
  }
  const cfg = store.getAll();
  if (mode === "drive" && !cfg.driveConsent) {
    return { ok: false, error: "Enable 'Allow Full Control mode' under Privacy & Settings in Skyfall first." };
  }
  activeMode = mode;
  store.update({ mode });
  await connectBrainFromSettings();
  return { ok: true, mode };
}

function checkLocalOllama() {
  return new Promise((resolve) => {
    const req = http.get({ hostname: "127.0.0.1", port: 11434, path: "/api/tags", timeout: 1200 }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const parsed = JSON.parse(body);
          const models = Array.isArray(parsed.models) ? parsed.models.map((m) => m.name) : [];
          resolve({ ok: true, models });
        } catch {
          resolve({ ok: false, models: [] });
        }
      });
    });
    req.on("error", () => resolve({ ok: false, models: [] }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, models: [] });
    });
  });
}

function registerIpc() {
  const fromBarOnly = (ev) => barWin && !barWin.isDestroyed() && ev.sender === barWin.webContents;
  const fromApprovalOnly = (ev) => approvalWin && !approvalWin.isDestroyed() && ev.sender === approvalWin.webContents;

  function isAntigravityConnectedState(cfg = store ? store.getAll() : {}) {
    const prov = String((cfg && cfg.provider) || "").trim().toLowerCase();
    const viaAgyProvider = prov.startsWith("agy:") || prov.startsWith("antigravity:");
    const geminiPlan =
      lastSubscriptions && Array.isArray(lastSubscriptions.plans)
        ? lastSubscriptions.plans.find((p) => p && p.id === "gemini")
        : null;
    const viaGeminiAgy =
      (prov.startsWith("gemini-sub:") || prov.startsWith("google-sub:")) &&
      Boolean(geminiPlan && geminiPlan.backend === "agy" && geminiPlan.signedIn);
    let pluginInstalled = false;
    try {
      const clients = detectClients();
      const agyClient = Array.isArray(clients) ? clients.find((c) => c && c.id === "antigravity") : null;
      pluginInstalled = Boolean(agyClient && agyClient.connected);
    } catch {}
    return Boolean((brain && brain.verified && (viaAgyProvider || viaGeminiAgy)) || (pluginInstalled && viaAgyProvider));
  }

  ipcMain.handle("bar:get-state", (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const cfg = store.getAll();
    return {
      settings: cfg,
      planLabel: formatPlanLabel(cfg.provider),
      subscriptions: lastSubscriptions,
      connected: Boolean(brain && brain.verified),
      antigravityConnected: isAntigravityConnectedState(cfg),
      brainInfo: brain ? brain.brainInfo : null,
      mode: activeMode,
      label: currentLabel,
      task: activeTask,
      displays: getNormalizedDisplays(),
      activeDisplay: activeDisplay || resolveCurrentDisplay(),
      uiaApp: lastUiaSnapshot ? lastUiaSnapshot.appName : "",
      shield: privacyShieldState,
      metrics: metrics.snapshot(),
      workflows: workflows.list(),
      recording: workflows.recording,
    };
  });

  ipcMain.handle("bar:send-text", async (ev, text) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return dispatchUserCommand(text);
  });

  ipcMain.handle("bar:run-demo", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return runShowcaseDemo();
  });

  ipcMain.handle("bar:set-mode", async (ev, mode) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    if (!["dry-run", "background", "drive", "guide"].includes(mode)) return { ok: false, error: "invalid mode" };
    const cfg = store.getAll();
    if (mode === "drive" && !cfg.driveConsent) {
      return { ok: false, error: "Turn on 'Allow Full Control mode' under Privacy & Settings first." };
    }
    activeMode = mode;
    store.update({ mode });
    await connectBrainFromSettings();
    return { ok: true, mode };
  });

  ipcMain.handle("bar:stop", (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    triggerHardStop("button");
    return { ok: true };
  });

  ipcMain.handle("bar:show-numbers", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    numbersVisible = !numbersVisible;
    if (numbersVisible) {
      const snap = await refreshUiaSnapshot();
      const elems = (snap && snap.elements ? snap.elements : []).slice(0, 48);
      sendOverlay({ kind: "numbers", elements: elems });
      return { ok: true, visible: true, count: elems.length };
    }
    sendOverlay({ kind: "numbers", elements: [] });
    return { ok: true, visible: false, count: 0 };
  });

  ipcMain.handle("bar:toggle-live", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    // Skyfall Desktop never opens a microphone or TTS session; always route Voice Mode to the Antigravity Desktop App (never the CLI).
    return routeVoiceToAntigravityApp({
      selfPid: process.pid,
      focusApp: uia ? (opts) => uia.focusApp(opts) : null,
      openExternal: shell && typeof shell.openExternal === "function" ? (u) => shell.openExternal(u) : null,
    });
  });

  ipcMain.handle("bar:speak-reply", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return { ok: false, silenced: true, reason: "voice_owned_by_antigravity" };
  });

  ipcMain.handle("bar:update-settings", async (ev, patch) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const deciderBefore = resolveDecider(store.getAll());
    const updated = store.update(patch);
    activeDisplay = resolveCurrentDisplay();
    restartBrainIfDeciderChanged(deciderBefore);
    return updated;
  });

  ipcMain.handle("bar:set-api-key", (ev, provider, key) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const deciderBefore = resolveDecider(store.getAll());
    const out = store.setApiKey(provider, key);
    restartBrainIfDeciderChanged(deciderBefore);
    return out;
  });

  ipcMain.handle("bar:detect-subscriptions", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const subs = await detectSubscriptionsCoalesced();
    return {
      ...subs,
      configuredKeys: store.configuredProviders(),
    };
  });

  ipcMain.handle("bar:use-subscription", async (ev, opts) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const spec = String((opts && opts.spec) || "").trim();
    if (!spec || spec.length > 200) {
      return { ok: false, error: "Please choose a valid AI plan." };
    }
    const patch = {
      provider: spec,
      dismissedWelcomeBanner: true,
    };
    // Keep safety checks local & free for subscription and local plans so no separate OpenAI API key is needed.
    if (isSubscriptionSpec(spec) || spec.startsWith("ollama:") || spec.startsWith("lmstudio:") || spec.startsWith("fake:")) {
      patch.decider = "local";
    } else if (opts && typeof opts.decider === "string" && opts.decider.trim()) {
      patch.decider = opts.decider.trim();
    }
    patch.stt = "off";
    patch.speakReplies = false;
    const updated = store.update(patch);
    try {
      const info = await connectBrainFromSettings();
      return {
        ok: true,
        settings: updated,
        planLabel: formatPlanLabel(updated.provider),
        info,
      };
    } catch (err) {
      return {
        ok: false,
        settings: updated,
        planLabel: formatPlanLabel(updated.provider),
        error: String((err && err.message) || err),
      };
    }
  });

  ipcMain.handle("bar:signin-subscription", async (ev, planId) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const id = String(planId || "");
    const res = await launchSubscriptionSignIn(id, shell);
    if (res && res.ok && res.action === "already_signed_in" && res.spec) {
      const updated = store.update({
        provider: res.spec,
        decider: "local",
        dismissedWelcomeBanner: true,
      });
      const subs = await detectSubscriptionsCoalesced();
      try {
        const info = await connectBrainFromSettings();
        return {
          ...res,
          connected: true,
          settings: updated,
          subscriptions: subs,
          planLabel: formatPlanLabel(updated.provider),
          info,
        };
      } catch (err) {
        return {
          ...res,
          ok: false,
          connected: false,
          settings: updated,
          subscriptions: subs,
          planLabel: formatPlanLabel(updated.provider),
          error: String((err && err.message) || err),
        };
      }
    }
    return res;
  });

  ipcMain.handle("bar:reconnect-brain", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    try {
      const info = await connectBrainFromSettings();
      const updated = store.getAll();
      return { ok: true, info, settings: updated, planLabel: formatPlanLabel(updated.provider) };
    } catch (err) {
      const updated = store.getAll();
      return {
        ok: false,
        settings: updated,
        planLabel: formatPlanLabel(updated.provider),
        error: String((err && err.message) || err),
      };
    }
  });

  ipcMain.handle("bar:discover-cdp", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return discoverTabs(store.getAll().cdpPort || 9222);
  });

  ipcMain.handle("bar:launch-cdp", (ev, browser) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return launchCdpBrowser({ browser, port: store.getAll().cdpPort || 9222 });
  });

  ipcMain.handle("bar:inspect-cdp", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const blocked = readBlock();
    if (blocked) return blocked;
    const cfg = store.getAll();
    const raw = await inspectActiveTab(cfg.cdpPort || 9222, cfg);
    return raw?.ok ? shieldResult(raw, { source: "page" }) : raw;
  });

  ipcMain.handle("bar:list-windows", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return uia.windows({ selfPid: process.pid });
  });

  ipcMain.handle("bar:list-workflows", (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return { workflows: workflows.list(), recording: workflows.recording };
  });

  ipcMain.handle("bar:save-workflow", (ev, wf) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    workflows.saveWorkflow(wf);
    return { workflows: workflows.list() };
  });

  ipcMain.handle("bar:delete-workflow", (ev, name) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return { workflows: workflows.deleteWorkflow(name) };
  });

  ipcMain.handle("bar:toggle-recording", (ev, name) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    if (workflows.recording) {
      const saved = workflows.stopRecording();
      return { recording: null, saved, workflows: workflows.list() };
    }
    const rec = workflows.startRecording(name);
    return { recording: rec, workflows: workflows.list() };
  });

  ipcMain.handle("bar:get-metrics", (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return metrics.snapshot();
  });

  ipcMain.handle("bar:check-ollama", (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    return checkLocalOllama();
  });

  ipcMain.on("bar:resize", (ev, { width, height }) => {
    if (!fromBarOnly(ev)) return;
    if (barWin && !barWin.isDestroyed()) {
      const w = Math.max(260, Math.min(780, Math.round(width || 620)));
      const h = Math.max(48, Math.min(760, Math.round(height || 148)));
      const prev = barWin.getBounds();
      const nextX = Math.round(prev.x + (prev.width - w) / 2);
      barWin.setBounds({ x: nextX, y: prev.y, width: w, height: h });
    }
  });

  ipcMain.on("bar:hide", (ev) => {
    if (!fromBarOnly(ev)) return;
    if (barWin && !barWin.isDestroyed()) {
      barWin.hide();
      barWin.setSkipTaskbar(true);
    }
  });

  ipcMain.handle("bar:get-desktop-source", async (ev) => {
    if (!fromBarOnly(ev)) throw new Error("unauthorized");
    const sources = await desktopCapturer.getSources({ types: ["screen"] });
    if (!sources.length) return null;
    const d = resolveCurrentDisplay();
    activeDisplay = d;
    const match = sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
    return { sourceId: match.id, display: d };
  });

  ipcMain.on("capture:frame", (ev, jpegArrayBuf, meta) => {
    if (!fromBarOnly(ev) || !brain || !brain.verified || readBlock()) return;
    const buf = Buffer.from(jpegArrayBuf || []);
    if (buf.length < 16) return;
    lastRendererFrameAt = Date.now();
    // Hardware-safe diff gate: skip identical screen frames to save tokens and RX 580/CPU cycles
    if (frameDiffGate && !frameDiffGate.shouldSend(buf)) return;
    const d = activeDisplay || resolveCurrentDisplay();
    const frameWidth = Math.max(2, Math.round((meta && meta.width) || d.screenWidth));
    const frameHeight = Math.max(2, Math.round((meta && meta.height) || d.screenHeight));
    lastFrameMapping = {
      originX: d.originX,
      originY: d.originY,
      screenWidth: d.screenWidth,
      screenHeight: d.screenHeight,
      frameWidth,
      frameHeight,
    };
    if (executor) executor.setContext({ frameMapping: lastFrameMapping });
    lastCapturedFrame = {
      jpegBase64: buf.toString("base64"),
      width: frameWidth,
      height: frameHeight,
      activeApp: (lastUiaSnapshot && lastUiaSnapshot.appName) || "",
      windowTitle: (lastUiaSnapshot && lastUiaSnapshot.windowTitle) || "",
      passwordRectsMasked: (lastUiaSnapshot && lastUiaSnapshot.passwordRects ? lastUiaSnapshot.passwordRects.length : 0),
      capturedAt: new Date().toISOString(),
    };
    const seq = brain.sendFrame(buf, {
      width: frameWidth,
      height: frameHeight,
      display: (Number(d.id) >>> 0) || 1,
      scale: d.scale,
      changed_rect: (meta && meta.changedRect) || [],
    });
    // Protocol rule: ax.elements is ONLY accepted when the active brain session is bound to a single target app and not local!
    // In whole-screen mode, the brain fetches UIA controls on demand via ax.query -> ax.result.
    const appLocked = Boolean(sessionTargetApp) && !sessionIsLocal;
    if (appLocked && lastUiaSnapshot && seq > 0) {
      const elements = (lastUiaSnapshot.elements || []).slice(0, 96).map((e) => ({
        n: e.n,
        role: e.role,
        title: e.title,
        enabled: Boolean(e.enabled),
        x: Math.round(((e.x - d.originX) / Math.max(1, d.screenWidth)) * frameWidth),
        y: Math.round(((e.y - d.originY) / Math.max(1, d.screenHeight)) * frameHeight),
        w: Math.max(1, Math.round((e.w / Math.max(1, d.screenWidth)) * frameWidth)),
        h: Math.max(1, Math.round((e.h / Math.max(1, d.screenHeight)) * frameHeight)),
      }));
      brain.sendAxElements({
        table: lastUiaSnapshot.windowId || `t_${seq}`,
        frameSeq: seq,
        frame: [frameWidth, frameHeight],
        elements,
        truncated: Boolean(lastUiaSnapshot.truncated),
      });
    }
  });

  ipcMain.on("voice:chunk", () => {
    // Disabled: zero mic contention with Antigravity Voice Calls.
  });

  ipcMain.on("voice:end", () => {
    // Disabled: zero mic contention with Antigravity Voice Calls.
  });

  ipcMain.handle("approval:decide", (ev, confirmId, approved) => {
    if (!fromApprovalOnly(ev)) throw new Error("unauthorized");
    if (!pendingConfirm || pendingConfirm.confirmId !== confirmId) {
      return { ok: false, error: "no_matching_confirm" };
    }
    if (approved && Date.now() - pendingConfirm.openedAt < 450) {
      return { ok: false, error: "settle_window_active" };
    }
    closePendingConfirm(Boolean(approved), approved ? "user_approved" : "user_denied");
    return { ok: true };
  });
}

async function runSmokeCheck() {
  const failures = [];
  const fail = (reason, detail = "") => {
    failures.push({ reason, detail: String(detail || reason) });
  };
  let ping = null;
  let wins = null;
  let tabs = null;
  let snap = null;
  let info = null;
  let demoRes = null;
  let shellBlocked = null;
  let overlayProtection = [];
  let approvalProtected = false;
  let taskOutcome = { timedOut: true };
  const smokeRequestId = `smoke_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const smokeSessionGeneration = sessionManager.state.generation;
  const smokeInstructionRevision = Math.max(1, sessionManager.currentRevision());
  let expectedTaskId = null;
  let correlatedCompletion = null;
  let sawCorrelatedEvent = false;
  try {
    ping = await uia.ping();
    if (!ping || ping.ok !== true) fail("uia_ping_failed", ping && ping.error);
    wins = await uia.windows({ selfPid: process.pid });
    if (!wins || wins.ok !== true || !Array.isArray(wins.windows)) fail("uia_windows_unready");
    tabs = await uia.browserTabs({ selfPid: process.pid });
    snap = await refreshUiaSnapshot();
    if (!snap) fail("uia_snapshot_unready");
    const subs = await detectSubscriptionsCoalesced();
    const autoPatch = resolveAutoConnectProvider(store.getAll(), subs);
    if (autoPatch) store.update(autoPatch);
    info = await connectBrainFromSettings({ modeOverride: "dry-run" });
    if (!brain || brain.verified !== true) fail("owner_proof_unverified");
    const brainErrors = [];
    brain.on("msg:error", (e) => brainErrors.push(e));

    overlayProtection = [];
    for (const [id, { win }] of overlayWindows) {
      overlayProtection.push({ displayId: id, excluded: win32.excludeWindowFromCapture(win.getNativeWindowHandle()) });
    }
    approvalProtected = Boolean(approvalWin && win32.excludeWindowFromCapture(approvalWin.getNativeWindowHandle()));
    if (!overlayProtection.length) fail("overlay_protection_absent");
    if (overlayProtection.some((o) => o.excluded !== true)) fail("overlay_protection_failed");
    if (!approvalProtected) fail("approval_overlay_unprotected");

    demoRes = await runShowcaseDemo();
    if (!demoRes || demoRes.ok !== true) fail("showcase_demo_failed", demoRes && demoRes.error);
    shellBlocked = checkShellCommand("Remove-Item -Recurse -Force C:\\");
    if (!shellBlocked || shellBlocked.hardBlocked !== true) fail("shell_safety_check_failed");

    const donePromise = new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ timedOut: true }), 25000);
      brain.on("msg:task.updated", (d) => {
        const corr = d && (d.request_id ?? d.correlation_id ?? d.smokeRequestId);
        if (!corr || String(corr) !== String(smokeRequestId)) {
          return;
        }
        if (d.session_generation !== undefined && Number(d.session_generation) !== Number(smokeSessionGeneration)) {
          return;
        }
        sawCorrelatedEvent = true;
        const state = d && d.state;
        const taskId = d && (d.task_id ?? d.id ?? d.taskId);
        if (expectedTaskId === null && taskId !== undefined && taskId !== null) {
          expectedTaskId = taskId;
        }
        if (state === "done" || state === "stopped" || state === "failed" || state === "cancelled" || state === "error") {
          if (correlatedCompletion) return;
          correlatedCompletion = d;
          clearTimeout(timer);
          resolve({ timedOut: false, task: d });
        }
      });
    });

    const validJpeg = Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
      "base64"
    );
    const smokeDisplayId = (Number(activeDisplay && activeDisplay.id) >>> 0) || 1;
    brainTaskActive = true;
    brainTaskEpoch = cancellationController.currentEpoch();
    brain.sendFrame(validJpeg, { width: 1280, height: 720, display: smokeDisplayId, scale: 1 });
    brain.sendText("scroll down", {
      session_generation: smokeSessionGeneration,
      instruction_revision: smokeInstructionRevision,
      request_id: smokeRequestId,
    });
    taskOutcome = await donePromise;
    if (brainErrors.length) fail("brain_errors", JSON.stringify(brainErrors));
    if (!taskOutcome || taskOutcome.timedOut) fail("task_timed_out");
    const task = taskOutcome && taskOutcome.task;
    const taskState = task && task.state;
    const finishedTaskId = task && (task.task_id ?? task.id ?? task.taskId);
    const finishedCorr = task && (task.request_id ?? task.correlation_id ?? task.smokeRequestId);
    if (!sawCorrelatedEvent || !finishedCorr || String(finishedCorr) !== String(smokeRequestId)) {
      fail("missing_request_correlation", finishedCorr || "absent");
    }
    if (finishedTaskId === undefined || finishedTaskId === null || finishedTaskId === "") {
      fail("missing_task_id");
    }
    if (taskState !== "done") fail("task_not_completed", taskState || "missing");
    if (expectedTaskId === null) fail("missing_task_id");
    if (expectedTaskId !== null && finishedTaskId !== undefined && String(finishedTaskId) !== String(expectedTaskId)) {
      fail("unrelated_task_completion", `${finishedTaskId} != ${expectedTaskId}`);
    }
    if (task && (taskState === "stopped" || taskState === "failed" || taskState === "cancelled" || taskState === "error")) {
      fail("task_unsuccessful", taskState);
    }

    const activeCfg = store.getAll();
    const payload = {
      smoke: failures.length ? "FAIL" : "PASS",
      ok: failures.length === 0,
      failures,
      version: app.getVersion(),
      displaysCount: overlayWindows.size,
      overlayProtection,
      approvalExcludedFromCapture: approvalProtected,
      uiaPing: ping,
      uiaWindowsReady: Boolean(wins && wins.ok),
      visibleWindows: wins && wins.ok ? wins.windows.length : 0,
      browserTabsCount: tabs && tabs.ok && Array.isArray(tabs.tabs) ? tabs.tabs.length : 0,
      browserTabsElapsedMs: tabs ? tabs.elapsedMs : null,
      uiaElements: snap ? (snap.elements || []).length : 0,
      uiaSnapshotReady: Boolean(snap),
      voiceSilenced: true,
      micCaptureEnabled: false,
      barVisibleOnStart: Boolean(barWin && !barWin.isDestroyed() && barWin.isVisible()),
      brainSession: info && info.session,
      activeProvider: activeCfg.provider,
      planLabel: formatPlanLabel(activeCfg.provider),
      ownerProofVerified: Boolean(brain && brain.verified),
      demoOk: Boolean(demoRes && demoRes.ok),
      shellHardBlocked: Boolean(shellBlocked && shellBlocked.hardBlocked),
      detectedSubscriptions: ((subs && subs.plans) || []).map((p) => ({
        id: p.id,
        installed: p.installed,
        signedIn: p.signedIn,
        connected: p.connected,
        backend: p.backend || null,
        planLabel: p.planLabel,
      })),
      metrics: metrics.snapshot(),
      taskOutcome,
      requestId: smokeRequestId,
      correlatedTaskId: expectedTaskId,
    };
    console.log(JSON.stringify(payload));
    if (brain) await brain.stop();
    if (uia) uia.close();
    app.exit(failures.length ? 1 : 0);
  } catch (err) {
    const payload = {
      smoke: "FAIL",
      ok: false,
      failures: failures.concat([{ reason: "smoke_exception", detail: String((err && err.message) || err) }]),
      taskOutcome,
    };
    console.log(JSON.stringify(payload));
    console.error("SMOKE_FAIL:", err);
    if (brain) {
      try {
        await brain.stop();
      } catch {}
    }
    if (uia) {
      try {
        uia.close();
      } catch {}
    }
    app.exit(1);
  }
}

// Headless multi-client connect subcommand (`Skyfall.exe --connect <cursor|claude-code|codex|claude-desktop|antigravity|all|list>`)
const connectArgIdx = process.argv.indexOf("--connect");
if (connectArgIdx !== -1) {
  const target = String(process.argv[connectArgIdx + 1] || "list").trim().toLowerCase();
  const remove = process.argv.includes("--remove") || process.argv.includes("--disconnect");
  const asJson = process.argv.includes("--json");
  const installRules = !process.argv.includes("--no-rules");
  const connectOpts = {
    installRules,
    pythonExe: resolvePythonExe(),
    pluginSrcDir: resolvePluginSrcDir(),
    brainSrcDir: app.isPackaged
      ? null
      : path.resolve(__dirname, "..", "..", "brain", "src"),
  };
  let out;
  if (target === "list" || target === "status") {
    out = { ok: true, clients: detectClients(connectOpts) };
  } else if (target === "all") {
    out = connectAllDetected(connectOpts);
  } else if (SUPPORTED_CLIENTS.includes(target)) {
    out = remove ? disconnectClient(target, connectOpts) : connectClient(target, connectOpts);
  } else {
    out = { ok: false, error: `Unknown client "${target}". Supported: list, all, ${SUPPORTED_CLIENTS.join(", ")}` };
  }
  if (asJson) {
    console.log(JSON.stringify(out, null, 2));
  } else if (target === "list" || target === "status") {
    for (const c of out.clients) {
      console.log(`${c.label} [${c.id}]: ${c.connected ? "connected" : c.detected ? "installed" : "not installed"}`);
    }
  } else if (out.ok) {
    console.log(remove ? `Disconnected Skyfall from ${target}.` : `Connected Skyfall to ${out.label || target}.`);
  } else {
    console.error(`Skyfall connect failed: ${out.error}`);
  }
  app.exit(out && out.ok ? 0 : 1);
}

if (!SMOKE_MODE) {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on("second-instance", () => {
      if (desktopBridge && desktopBridge.port) {
        try {
          desktopBridge._writeEndpointFile();
        } catch {}
      }
      if (barWin && !barWin.isDestroyed()) {
        barWin.setSkipTaskbar(false);
        barWin.show();
        barWin.focus();
      }
    });
  }
}

app.whenReady().then(async () => {
  // Enforce zero audio capture / speaker sessions while granting active screen/video capture permissions
  // ("display-capture", "videoCapture", video-only "media", and setDisplayMediaRequestHandler).
  if (session && session.defaultSession) {
    configureScreenCapturePermissions(session.defaultSession, {
      getSources: () => desktopCapturer.getSources({ types: ["screen", "window"] }),
      getActiveDisplayId: () => {
        const d = activeDisplay || resolveCurrentDisplay();
        return d && d.id !== undefined ? String(d.id) : "";
      },
    });
  }

  // Clean orphaned bridge/control JSON files from any crashed prior PID before starting bridges
  if (!SMOKE_MODE) {
    try {
      cleanStaleBridgeFiles();
    } catch {}
  }

  if (app.isPackaged && !SMOKE_MODE) {
    try {
      ensureAntigravityPluginInstalled({
        pluginSrcDir: resolvePluginSrcDir(),
        pythonExe: resolvePythonExe(),
      });
    } catch {}
  }

  win32 = createWin32Driver();
  uia = new UiaClient(resolveUiaExe());
  uia.onRestart = (info) => {
    crashShield.noteRecovery("uiaRestarts", `Native UIA helper auto-restarted (${info.reason})`);
  };
  snapshotCache = new SnapshotCache({
    fetchSnapshot: () => refreshUiaSnapshotRaw(),
    getForegroundHwnd: () => (win32 && typeof win32.getForegroundHwnd === "function" ? win32.getForegroundHwnd() : 0),
    prewarmDelayMs: 120,
  });

  // Auto-recover if a Chromium renderer or GPU child ever crashes without killing Skyfall Desktop.
  app.on("render-process-gone", (_evt, webContents, details) => {
    if (isQuitting) return;
    crashShield.noteRecovery("rendererRecoveries", `Renderer gone (${(details && details.reason) || "unknown"})`);
    setTimeout(() => {
      if (isQuitting) return;
      try {
        if (barWin && !barWin.isDestroyed() && barWin.webContents === webContents) {
          barWin.destroy();
          createBarWindow();
        } else {
          createAllOverlays();
        }
      } catch (err) {
        crashShield.recordError("renderer.recover", err);
      }
    }, 300);
  });
  app.on("child-process-gone", (_evt, details) => {
    if (isQuitting) return;
    crashShield.recordError("child-process-gone", `${(details && details.type) || "child"}: ${(details && details.reason) || "gone"}`);
  });
  const userDataDir = app.getPath("userData");
  store = new SettingsStore(userDataDir, safeStorage);
  workflows = new WorkflowStore(userDataDir);
  auditLedger = new AuditLedger();
  visionBudget = new VisionBudgetGuard();
  metrics = new MetricsTracker(60, { auditLedger });
  atlasMemory = new AtlasMemoryClient({ userDataDir });
  workspaces = new WorkspaceManager(userDataDir);
  audioCtrl = new AudioController({ scriptDir: userDataDir });
  clipboardEngine = new ClipboardEngine({
    clipboard,
    isShielded: () => Boolean(privacyShieldState.shielded || manualShieldPaused),
  });
  clipboardEngine.startPolling(3000);
  routineScheduler = new RoutineScheduler({
    userDataDir,
    onRunCommand: (cmd) => dispatchUserCommand(cmd, { fromWorkflow: true }),
  });
  routineScheduler.start();
  frameDiffGate = new FrameDiffGate({ threshold: 0.012, maxSkipMs: 4500 });
  l4CapturePump = new OnDemandCapturePump({
    captureFrame: () => handleBridgeScreenshot({ needElements: true }),
    isActive: () => Boolean(brainTaskActive && brain && brain.verified),
    isShielded: () => Boolean(privacyShieldState && privacyShieldState.shielded),
    hasRecentRendererFrame: () => Date.now() - lastRendererFrameAt < 1200,
    getIntervalMs: () => ((store && store.getAll().tokenMode) === "balanced" ? 450 : 750),
    diffGate: frameDiffGate,
    sendFrame: (buf, shot) => {
      if (visionBudget) {
        const frameCheck = visionBudget.consumeFrame();
        if (!frameCheck.allowed) {
          sendBar({ type: "say", text: `Stopped automatically: ${frameCheck.reason}.` });
          triggerHardStop("vision_budget");
          return 0;
        }
      }
      const d = activeDisplay || resolveCurrentDisplay();
      const frameWidth = Math.max(2, Math.round((shot && shot.width) || d.screenWidth));
      const frameHeight = Math.max(2, Math.round((shot && shot.height) || d.screenHeight));
      lastFrameMapping = {
        originX: d.originX,
        originY: d.originY,
        screenWidth: d.screenWidth,
        screenHeight: d.screenHeight,
        frameWidth,
        frameHeight,
      };
      if (executor) executor.setContext({ frameMapping: lastFrameMapping });
      const seq = brain.sendFrame(buf, {
        width: frameWidth,
        height: frameHeight,
        display: (Number(d.id) >>> 0) || 1,
        scale: d.scale,
      });
      const appLocked = Boolean(sessionTargetApp) && !sessionIsLocal;
      if (appLocked && lastUiaSnapshot && seq > 0) {
        const elements = (lastUiaSnapshot.elements || []).slice(0, 96).map((e) => ({
          n: e.n,
          role: e.role,
          title: e.title,
          enabled: Boolean(e.enabled),
          x: Math.round(((e.x - d.originX) / Math.max(1, d.screenWidth)) * frameWidth),
          y: Math.round(((e.y - d.originY) / Math.max(1, d.screenHeight)) * frameHeight),
          w: Math.max(1, Math.round((e.w / Math.max(1, d.screenWidth)) * frameWidth)),
          h: Math.max(1, Math.round((e.h / Math.max(1, d.screenHeight)) * frameHeight)),
        }));
        brain.sendAxElements(seq, lastUiaSnapshot.appName || "", elements);
      }
      return seq;
    },
  });
  // Non-blocking startup pull of any saved Skyfall workflows from Memory Atlas
  atlasMemory.pullWorkflows(workflows).catch(() => {});

  createAllOverlays();
  createBarWindow();
  createApprovalWindow();
  updater = new SkyfallUpdater({
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    isEnabled: () => store.getAll().autoUpdate !== false,
    isBusy: () => Boolean(isBusy || brainTaskActive),
    onChange: () => refreshTrayMenu(),
    onError: (err) => crashShield.recordError("updater", err),
  });
  createTrayIcon();
  registerIpc();
  if (!SMOKE_MODE) updater.start();

  function handleDisplayHotplug() {
    createAllOverlays();
    lastFrameMapping = null;
    if (snapshotCache) snapshotCache.noteMutation();
    if (perceptionEngine) perceptionEngine.noteDisplayHotplug();
    activeDisplay = resolveCurrentDisplay();
  }

  screen.on("display-added", handleDisplayHotplug);
  screen.on("display-removed", handleDisplayHotplug);
  screen.on("display-metrics-changed", handleDisplayHotplug);

  if (powerMonitor && typeof powerMonitor.on === "function") {
    powerMonitor.on("suspend", () => {
      triggerHardStop("suspend");
      if (perceptionEngine) perceptionEngine.stopSession();
      if (l4CapturePump) l4CapturePump.stop();
    });
    powerMonitor.on("lock-screen", () => {
      triggerHardStop("lock_screen");
      if (perceptionEngine) perceptionEngine.stopSession();
      if (l4CapturePump) l4CapturePump.stop();
    });
  }

  try {
    globalShortcut.register(store.getAll().hotkey || "Control+Space", () => toggleBarVisibility());
  } catch {}

  startGlobalKeyMonitor();
  // Adaptive low-overhead UIA heartbeat (4s idle; commands refresh on demand in ~15ms for 100% speed at <0.5% idle CPU)
  uiaPollTimer = setInterval(() => {
    if (isBusy || numbersVisible || (barWin && !barWin.isDestroyed() && barWin.isVisible())) {
      refreshUiaSnapshot().catch(() => {});
    }
  }, 4000);

  // Pre-bind controls the moment you switch windows (~1 µs foreground check every 250 ms; one debounced walk per switch).
  let lastFgHwnd = 0;
  fgWatchTimer = setInterval(() => {
    if (!win32 || !snapshotCache || isQuitting || manualShieldPaused) return;
    const fg = typeof win32.getForegroundHwnd === "function" ? win32.getForegroundHwnd() : 0;
    if (fg && fg !== lastFgHwnd) {
      lastFgHwnd = fg;
      snapshotCache.schedulePrewarm(
        () => !isQuitting && !manualShieldPaused && win32.getForegroundHwnd() === fg
      );
    }
  }, 250);
  if (fgWatchTimer && typeof fgWatchTimer.unref === "function") fgWatchTimer.unref();

  if (SMOKE_MODE) {
    await runSmokeCheck();
    return;
  }

  const extDir = resolveExtensionDir();
  extensionBridge = new ExtensionBridge({
    extensionDir: extDir,
    getIncognitoShield: () => store.getAll().incognitoShield !== false,
  });
  try {
    await extensionBridge.start();
  } catch {}

  nativeMessaging = new NativeMessagingInstaller({
    extensionDir: extDir,
    hostScriptPath: path.join(extDir, "native-host.js"),
    nativeHostExePath: resolveNativeHostExe(),
  });
  // Non-blocking user-scoped HKCU registration so Chrome/Edge/Brave auto-pair with zero manual codes
  nativeMessaging.install().catch(() => {});

  screenWatcher = new ScreenWatcher({
    captureScreenshot: () => handleBridgeScreenshot(),
    runOcr: async ({ jpegBase64, query }) => {
      if (!uia) return { ok: false, error: "uia_unavailable" };
      const d = activeDisplay || resolveCurrentDisplay();
      return uia.ocr({
        jpegBase64,
        query: query || "",
        originX: d.originX,
        originY: d.originY,
        screenWidth: d.screenWidth,
        screenHeight: d.screenHeight,
      });
    },
    readBrowserTab: async ({ tabQuery }) => {
      if (!extensionBridge || !extensionBridge.isConnected()) {
        return { ok: false, error: "extension_not_connected" };
      }
      const req = { maxChars: 2400 };
      if (tabQuery) req.tabQuery = tabQuery;
      const blocked = readBlock();
      if (blocked) return blocked;
      const res = await extensionBridge.request("dom.read", req, 4500);
      return res?.ok ? shieldResult(res, { source: "page" }) : res;
    },
    isShielded: () => Boolean(privacyShieldState.shielded || manualShieldPaused),
    onTrigger: (evt) => {
      sendOverlay({
        kind: "ambient",
        state: "done",
        label: `Watch · ${evt.name}`,
        detail: String(evt.detail || "Matched").slice(0, 60),
      });
      recordAndPushMetric({
        lane: "L1.5",
        action: `watch:${evt.name}`,
        ok: true,
        elapsedMs: 12,
        detail: evt.detail || evt.mode,
      });
    },
    onRunCommand: (cmd) => dispatchUserCommand(cmd, { fromWorkflow: true }),
  });

  secretRelay = new SecretRelayEngine({
    clipboard,
    clipboardEngine,
    requestApproval: (summary, opts) => requestLocalApproval({ summary, ...(opts || {}), hardGate: true }),
    selectTab: async (query) => {
      if (extensionBridge && extensionBridge.isConnected()) {
        return extensionBridge.request("tabs.select", { query }, 4000);
      }
      return handleBridgeSelectTab({ query });
    },
    clickControl: async (query) => {
      const fresh = await readFreshDestinationEvidence();
      const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
      if (extensionBridge && extensionBridge.isConnected()) {
        const extRes = await extensionBridge.request("dom.act", {
          action: "click",
          query,
          tabId: expectedDestination && expectedDestination.tabId,
          documentId: expectedDestination && expectedDestination.documentId,
          url: expectedDestination && expectedDestination.documentId,
        }, 4000);
        if (extRes && extRes.ok) return extRes;
      }
      return dispatchUserCommand(`click ${query}`, { fromWorkflow: true, expectedDestination });
    },
    focusControl: async (query) => {
      const fresh = await readFreshDestinationEvidence();
      const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
      if (extensionBridge && extensionBridge.isConnected()) {
        const extRes = await extensionBridge.request("dom.act", {
          action: "focus",
          query,
          tabId: expectedDestination && expectedDestination.tabId,
          documentId: expectedDestination && expectedDestination.documentId,
          url: expectedDestination && expectedDestination.documentId,
        }, 4000);
        if (extRes && extRes.ok) return extRes;
      }
      return dispatchUserCommand(`click ${query}`, { fromWorkflow: true, expectedDestination });
    },
    sendCopy: async () => {
      const fresh = await readFreshDestinationEvidence();
      const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
      return dispatchUserCommand("copy", { fromWorkflow: true, expectedDestination });
    },
    sendPaste: async () => {
      const fresh = await readFreshDestinationEvidence();
      const expectedDestination = fresh && fresh.ok ? captureDestinationBinding(fresh.observation || fresh) : null;
      return dispatchUserCommand("paste", { fromWorkflow: true, expectedDestination });
    },
  });

  perceptionEngine = new SemanticPerceptionEngine({
    getDisplays: () => getNormalizedDisplays(),
    getPointer: () => (win32 ? win32.getCursorPos() : { x: 0, y: 0 }),
    getShieldState: () => getEffectiveShieldState(),
    fetchUiaSnapshot: async () => {
      const r = await getUiaSnapshotFast(220).catch(() => null);
      return (r && r.snapshot) || lastUiaSnapshot;
    },
    fetchWindows: async () => {
      if (!uia) return [];
      const r = await uia.windows({ selfPid: process.pid }).catch(() => null);
      return (r && r.windows) || [];
    },
    fetchDomSnapshot: async () => {
      if (!extensionBridge || !extensionBridge.isConnected()) return null;
      const blocked = readBlock();
      if (blocked) return blocked;
      return extensionBridge.request("dom.inspect", { limit: 60 }, 2500).catch(() => null);
    },
    fetchOcr: async () => handleBridgeOcr({}),
    captureNativeGrid: async ({ display, passwordRects }) => {
      if (!uia || !display) return null;
      const blocked = readBlock();
      if (blocked) return blocked;
      return uia.capture({
        x: display.originX,
        y: display.originY,
        w: display.screenWidth,
        h: display.screenHeight,
        outW: 256,
        outH: 144,
        passwordRects: passwordRects || [],
        skipJpeg: true,
        includeGrid: true,
      });
    },
    captureNativeRoi: async (captureArgs) => {
      if (!uia) return { ok: false, error: "uia_unavailable" };
      const blocked = readBlock();
      if (blocked) return blocked;
      const scan = await fastPrivacyScan();
      const postBlock = readBlock();
      if (postBlock) return postBlock;
      return uia.capture({
        ...captureArgs,
        passwordRects: (scan && scan.passwordRects) || captureArgs.passwordRects || [],
      });
    },
  });

  desktopBridge = new DesktopBridge({
    onDo: handleBridgeDo,
    onWindows: handleBridgeWindows,
    onStatus: handleBridgeStatus,
    onStop: handleBridgeStop,
    onSetMode: handleBridgeSetMode,
    onTabs: handleBridgeTabs,
    onCloseTabs: handleBridgeCloseTabs,
    onSelectTab: handleBridgeSelectTab,
    onScreenshot: handleBridgeScreenshot,
    onGetShield: handleBridgeGetShield,
    onSetShield: handleBridgeSetShield,
    onActivity: handleBridgeActivity,
    onGetVisuals: handleBridgeGetVisuals,
    onSetVisuals: handleBridgeSetVisuals,
    onExtension: handleBridgeExtension,
    onBrowser: handleBridgeBrowser,
    onWorkflows: handleBridgeWorkflows,
    onBatch: handleBridgeBatch,
    onWorkspaces: handleBridgeWorkspaces,
    onAudio: handleBridgeAudio,
    onClipboard: handleBridgeClipboard,
    onRoutines: handleBridgeRoutines,
    onAtlas: handleBridgeAtlas,
    onSecretRelay: handleBridgeSecretRelay,
    onOcr: handleBridgeOcr,
    onWatcher: handleBridgeWatcher,
    onNativeHost: handleBridgeNativeHost,
    onGetScope: handleBridgeGetScope,
    onSetScope: handleBridgeSetScope,
    onAudit: handleBridgeAudit,
    onDoctor: handleBridgeDoctor,
    onUpdateCheck: handleBridgeUpdateCheck,
    onMemory: handleBridgeMemory,
    onQueue: handleBridgeQueue,
    onHealth: handleBridgeHealth,
    onPreInvoke: handleBridgePreInvoke,
    onModes: handleBridgeModes,
    onOrganize: handleBridgeOrganize,
    onCoach: handleBridgeCoach,
    onPerception: handleBridgePerception,
    onIngest: handleBridgeIngest,
    onSession: handleBridgeSession,
    onCrossApp: handleBridgeCrossApp,
    onTargeting: handleBridgeTargeting,
  });
  try {
    await desktopBridge.start();
  } catch {}

  let subs = null;
  try {
    subs = await detectSubscriptionsCoalesced();
    const autoPatch = resolveAutoConnectProvider(store.getAll(), subs);
    if (autoPatch) {
      store.update(autoPatch);
    }
  } catch {}

  try {
    await connectBrainFromSettings();
  } catch (err) {
    sendBar({ type: "error", code: "brain_start", message: String(err && err.message ? err.message : err) });
  }

  // Non-blocking startup check for newer GitHub Releases (12h RAM cache, zero startup delay).
  const updTimer = setTimeout(() => {
    if (!isQuitting && store.getAll().autoUpdate !== false) handleBridgeUpdateCheck().catch(() => {});
  }, 3500);
  if (typeof updTimer.unref === "function") updTimer.unref();

  if (subs) {
    const updatedCfg = store.getAll();
    sendBar({
      type: "subscriptions.update",
      subscriptions: subs,
      settings: updatedCfg,
      planLabel: formatPlanLabel(updatedCfg.provider),
    });
  }
}).catch((err) => {
  crashShield.recordError("app.whenReady", err);
  if (SMOKE_MODE) {
    console.error("SMOKE_STARTUP_FAIL:", err);
    app.exit(1);
  }
});

app.on("will-quit", async () => {
  isQuitting = true;
  brainReconnectBackoff.cancel();
  if (updater) updater.stop();
  if (appTaskQueue) appTaskQueue.cancelQueued();
  globalShortcut.unregisterAll();
  if (keyPollTimer) clearInterval(keyPollTimer);
  if (uiaPollTimer) clearInterval(uiaPollTimer);
  if (fgWatchTimer) clearInterval(fgWatchTimer);
  if (snapshotCache) snapshotCache.cancel();
  if (clipboardEngine) clipboardEngine.stopPolling();
  if (routineScheduler) routineScheduler.stop();
  if (screenWatcher) screenWatcher.stopAll();
  if (perceptionEngine) perceptionEngine.stopSession();
  if (sessionManager) sessionManager.endSession("app_quit");
  if (l4CapturePump) l4CapturePump.stop();
  if (executor) executor.abort();
  else if (win32 && typeof win32.releaseAll === "function") win32.releaseAll();
  if (win32 && typeof win32.stopHeldRecovery === "function") win32.stopHeldRecovery();
  if (uia) uia.close();
  if (desktopBridge) await desktopBridge.close();
  if (extensionBridge) await extensionBridge.close();
  if (brain) await brain.stop();
});

app.on("window-all-closed", (e) => {
  e.preventDefault();
});
