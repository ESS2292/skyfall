import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Skyfall", version: "3.2.0" }, {});

let state = {
  status: null,
  windows: [],
  topControls: [],
  tabs: [],
  workspaces: [],
  workflows: [],
  recording: null,
  watchers: [],
  activity: null,
  memory: [],
  health: null,
  visuals: { edgeGlow: true, statusPill: true, cursorSpeed: "fast" },
};

let refreshInFlight = false;
let pollTimer = null;
let toastTimer = null;
let canSendMessage = false;
let busyActions = 0;
let activeTab = "tabs";
let layoutMode = "essentials";
let panelMinimized = false;
let panelManuallyUnminimized = false;
let setupUserExpanded = null;
let updateDismissedTag = null;
const UPDATE_INSTALL_CMD = "irm https://raw.githubusercontent.com/ESS2292/skyfall/main/scripts/install.ps1 | iex";

try {
  const savedLayout = window.localStorage.getItem("skyfall.panel.layout");
  if (savedLayout === "pro" || savedLayout === "essentials") layoutMode = savedLayout;
} catch {}

const $ = (id) => document.getElementById(id);

const statusOrb = $("status-orb");
const headerMeta = $("header-meta");
const btnRefresh = $("btn-refresh");
const btnShieldToggle = $("btn-shield-toggle");
const shieldBtnLabel = $("shield-btn-label");
const btnStop = $("btn-stop");
const btnToggleMinimize = $("btn-toggle-minimize");
const btnToggleMinimizeLabel = $("btn-toggle-minimize-label");
const shieldNotice = $("shield-notice");
const shieldNoticeText = $("shield-notice-text");

const cmdForm = $("cmd-form");
const cmdInput = $("cmd-input");
const btnAsk = $("btn-ask");
const modeButtons = Array.from(document.querySelectorAll(".mode-opt[data-mode]"));

const toast = $("toast");
const toastText = $("toast-text");
const toastMeta = $("toast-meta");

const navTabs = Array.from(document.querySelectorAll(".nav-tab[data-tab]"));
const views = {
  tabs: $("view-tabs"),
  windows: $("view-windows"),
  visuals: $("view-visuals"),
  screen: $("view-screen"),
  activity: $("view-activity"),
};

const tabsCount = $("tabs-count");
const tabsList = $("tabs-list");
const btnCloseDupes = $("btn-close-dupes");
const btnCloseActive = $("btn-close-active");
const btnKeep3 = $("btn-keep-3");

const windowsCount = $("windows-count");
const windowsList = $("windows-list");
const workspacesStrip = $("workspaces-strip");
const btnWsSave = $("btn-ws-save");
const playbooksStrip = $("playbooks-strip");
const btnRecToggle = $("btn-rec-toggle");
const btnNumbers = $("btn-numbers");
const btnClear = $("btn-clear");
const btnTour = $("btn-tour");
const topControlsWrap = $("top-controls-wrap");
const controlsCount = $("controls-count");
const controlsStrip = $("controls-strip");

const toggleGlow = $("toggle-glow");
const togglePill = $("toggle-pill");
const toggleReadOnly = $("toggle-readonly");
const toggleZeroCloud = $("toggle-zerocloud");
const toggleTurbo = $("toggle-turbo");
const toggleIncognito = $("toggle-incognito");
const toggleYolo = $("toggle-yolo");
const zerocloudDesc = $("zerocloud-desc");
const turboDesc = $("turbo-desc");
const yoloDesc = $("yolo-desc");
const teleTaskLane = $("tele-task-lane");
const teleProc = $("tele-proc");
const teleLat = $("tele-lat");
const teleReqs = $("tele-reqs");
const teleToks = $("tele-toks");
const telePerms = $("tele-perms");
const approvalBanner = $("approval-banner");
const approvalBannerText = $("approval-banner-text");
const speedButtons = Array.from(document.querySelectorAll(".mini-opt[data-speed]"));
const tokenModeButtons = Array.from(document.querySelectorAll(".mini-opt[data-token-mode]"));
const extStatusDesc = $("ext-status-desc");
const btnNativeHost = $("btn-native-host");
const btnCopyPair = $("btn-copy-pair");
const powerStatusDesc = $("power-status-desc");
const btnStopWatchers = $("btn-stop-watchers");
const btnOcrNow = $("btn-ocr-now");
const btnPreviewVisuals = $("btn-preview-visuals");

const btnScreenshot = $("btn-screenshot");
const previewEmpty = $("preview-empty");
const previewImg = $("preview-img");
const previewMeta = $("preview-meta");
const previewTime = $("preview-time");

const appRoot = document.querySelector("main.app");
const layoutButtons = Array.from(document.querySelectorAll(".vm-opt[data-layout]"));
const setupCard = $("setup-card");
const setupSummary = $("setup-summary");
const setupDot = $("setup-dot");
const setupTitle = $("setup-title");
const setupSub = $("setup-sub");
const setupSteps = $("setup-steps");
const btnDoctor = $("btn-doctor");
const btnCheckUpdate = $("btn-check-update");
const updateBanner = $("update-banner");
const updateBannerText = $("update-banner-text");
const btnUpdateCopy = $("btn-update-copy");
const btnUpdateOpen = $("btn-update-open");
const btnUpdateDismiss = $("btn-update-dismiss");
const stepDesktopDot = $("step-desktop-dot");
const stepDesktopDesc = $("step-desktop-desc");
const stepDesktopBtn = $("step-desktop-btn");
const stepBrowserDot = $("step-browser-dot");
const stepBrowserDesc = $("step-browser-desc");
const stepBrowserBtn = $("step-browser-btn");
const stepHealthDot = $("step-health-dot");
const stepHealthDesc = $("step-health-desc");
const stepHealthBtn = $("step-health-btn");
const quickTryButtons = Array.from(document.querySelectorAll(".try-chip[data-cmd]"));
const memorySection = $("memory-section");
const memoryStrip = $("memory-strip");
const btnMemBack = $("btn-mem-back");
const btnMemRepeat = $("btn-mem-repeat");

const activityStats = $("activity-stats");
const activityList = $("activity-list");

function parseToolResult(result) {
  if (!result || typeof result !== "object") return null;
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent;
  }
  const textBlock = Array.isArray(result.content)
    ? result.content.find((c) => c && c.type === "text" && typeof c.text === "string")
    : null;
  if (textBlock) {
    try {
      const parsed = JSON.parse(textBlock.text);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      return { ok: !result.isError, message: textBlock.text };
    }
  }
  return null;
}

function showToast(text, { ok = true, meta = "" } = {}) {
  clearTimeout(toastTimer);
  toastText.textContent = String(text || "");
  toastMeta.textContent = String(meta || "");
  toast.classList.remove("err");
  if (!ok) toast.classList.add("err");
  toast.classList.add("visible");
  toastTimer = window.setTimeout(() => {
    toast.classList.remove("visible");
  }, ok ? 4200 : 6500);
}

function formatBrowserName(raw) {
  const b = String(raw || "").toLowerCase();
  if (b.includes("edge") || b === "msedge") return "Edge";
  if (b.includes("brave")) return "Brave";
  if (b.includes("chrome")) return "Chrome";
  return raw ? String(raw) : "Browser";
}

function formatRelativeTime(at) {
  if (!at) return "";
  try {
    const d = typeof at === "number" ? new Date(at) : new Date(String(at));
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "";
  }
}

function setActiveTab(name) {
  if (!views[name]) return;
  activeTab = name;
  for (const btn of navTabs) {
    const isSel = btn.dataset.tab === name;
    btn.classList.toggle("active", isSel);
    btn.setAttribute("aria-selected", isSel ? "true" : "false");
  }
  for (const [k, el] of Object.entries(views)) {
    el.classList.toggle("active", k === name);
  }
}

function normalizeSnapshot(data) {
  if (!data || typeof data !== "object") return;
  if (data.status && typeof data.status === "object") {
    state.status = data.status;
  } else if (typeof data.running === "boolean" || typeof data.mode === "string") {
    state.status = { ...(state.status || {}), ...data };
  }
  const vis = data.visuals || state.status?.visuals;
  if (vis && typeof vis === "object") {
    state.visuals = {
      edgeGlow: vis.edgeGlow !== false,
      statusPill: vis.statusPill !== false,
      cursorSpeed: vis.cursorSpeed === "deliberate" ? "deliberate" : "fast",
      tokenMode: vis.tokenMode === "balanced" || vis.tokenMode === "max" ? vis.tokenMode : "eco",
    };
  }
  if (Array.isArray(data.openWindows)) {
    state.windows = data.openWindows;
  } else if (data.windows && Array.isArray(data.windows.openWindows)) {
    state.windows = data.windows.openWindows;
  }
  if (Array.isArray(data.topControls)) {
    state.topControls = data.topControls;
  } else if (data.windows && Array.isArray(data.windows.topControls)) {
    state.topControls = data.windows.topControls;
  }
  if (Array.isArray(data.tabs)) {
    state.tabs = data.tabs;
  } else if (Array.isArray(data.browserTabs)) {
    state.tabs = data.browserTabs;
  } else if (data.windows && Array.isArray(data.windows.browserTabs)) {
    state.tabs = data.windows.browserTabs;
  }
  if (Array.isArray(data.workspaces)) {
    state.workspaces = data.workspaces;
  }
  if (Array.isArray(data.workflows)) {
    state.workflows = data.workflows;
  }
  if ("recording" in data) {
    state.recording = data.recording || null;
  }
  if (Array.isArray(data.watchers)) {
    state.watchers = data.watchers;
  }
  if (data.activity && typeof data.activity === "object") {
    state.activity = data.activity;
  } else if (Array.isArray(data.timeline)) {
    state.activity = data;
  }
  if (Array.isArray(data.memory)) {
    state.memory = data.memory;
  }
  if (data.health && typeof data.health === "object") {
    state.health = data.health;
  }
}

function setPanelMinimized(nextMinimized, { manual = false } = {}) {
  panelMinimized = Boolean(nextMinimized);
  if (manual) {
    panelManuallyUnminimized = !panelMinimized;
  }
  if (appRoot) {
    appRoot.classList.toggle("is-minimized", panelMinimized);
  }
  if (btnToggleMinimize) {
    btnToggleMinimize.setAttribute("aria-expanded", panelMinimized ? "false" : "true");
  }
  if (btnToggleMinimizeLabel) {
    btnToggleMinimizeLabel.textContent = panelMinimized ? "Unminimize" : "Minimize";
  }
}

function syncPanelAutoMinimize() {
  const connected = Boolean(state.status && state.status.running);
  if (connected && !panelManuallyUnminimized) {
    setPanelMinimized(true, { manual: false });
  }
}

if (btnToggleMinimize) {
  btnToggleMinimize.addEventListener("click", () => {
    setPanelMinimized(!panelMinimized, { manual: true });
  });
}

function applyLayoutMode(nextMode, { persist = true } = {}) {
  layoutMode = nextMode === "pro" ? "pro" : "essentials";
  if (appRoot) {
    appRoot.classList.toggle("layout-essentials", layoutMode === "essentials");
  }
  for (const btn of layoutButtons) {
    const active = btn.dataset.layout === layoutMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  }
  if (layoutMode === "essentials" && (activeTab === "visuals" || activeTab === "screen")) {
    setActiveTab("tabs");
  }
  if (persist) {
    try {
      window.localStorage.setItem("skyfall.panel.layout", layoutMode);
    } catch {}
  }
}

function renderSetupCard() {
  if (!setupCard) return;
  const st = state.status || {};
  const running = Boolean(st.running);
  const extConnected = Boolean(st.extension && st.extension.connected);
  const h = state.health || {};
  const healthy = running && h.healthy !== false;
  const allReady = running && extConnected && healthy;

  setupCard.classList.toggle("ready", allReady);
  setupCard.classList.toggle("needs-attention", !allReady);
  if (setupDot) {
    setupDot.classList.toggle("ok", allReady);
    setupDot.classList.toggle("warn", !allReady);
  }

  const lagText = typeof h.eventLoopLagMs === "number" ? `${h.eventLoopLagMs < 1 ? "<1" : Math.round(h.eventLoopLagMs)} ms` : "0% GPU";
  const qCount = (st.queue && (st.queue.activeCount + st.queue.queuedCount)) || 0;

  if (setupTitle) {
    setupTitle.textContent = allReady ? "All systems ready" : running ? "1 quick setup step" : "Skyfall Desktop offline";
  }
  if (setupSub) {
    setupSub.textContent = allReady
      ? `Desktop · Chrome · ${lagText}${qCount > 0 ? ` · ${qCount} queued` : " · 0% idle GPU"}`
      : !running
        ? "Click Reconnect to start"
        : "Connect Chrome extension for 1 ms tabs";
  }

  if (stepDesktopDot) {
    stepDesktopDot.classList.toggle("ok", running);
    stepDesktopDot.classList.toggle("warn", !running);
  }
  if (stepDesktopDesc) {
    stepDesktopDesc.textContent = running
      ? `Connected (${st.planLabel || "Local fast lanes"})`
      : "Desktop bridge not running yet";
  }
  if (stepDesktopBtn) stepDesktopBtn.classList.toggle("hidden", running);

  if (stepBrowserDot) {
    stepBrowserDot.classList.toggle("ok", extConnected);
    stepBrowserDot.classList.toggle("warn", !extConnected);
  }
  if (stepBrowserDesc) {
    stepBrowserDesc.textContent = extConnected
      ? `Connected (${formatBrowserName(st.extension.browser)}, ${state.tabs.length} tab${state.tabs.length === 1 ? "" : "s"})`
      : "Click Auto-Bridge or load extension in Chrome";
  }
  if (stepBrowserBtn) stepBrowserBtn.classList.toggle("hidden", extConnected);

  if (stepHealthDot) {
    stepHealthDot.classList.toggle("ok", healthy);
    stepHealthDot.classList.toggle("warn", !healthy);
  }
  if (stepHealthDesc) {
    stepHealthDesc.textContent = healthy
      ? `0% idle GPU · ${lagText} response · Password masking on`
      : "Run Doctor check to inspect health";
  }

  const shouldExpand = setupUserExpanded !== null ? setupUserExpanded : !allReady;
  setupCard.classList.toggle("expanded", shouldExpand);
  if (setupSteps) setupSteps.classList.toggle("hidden", !shouldExpand);
  if (setupSummary) setupSummary.setAttribute("aria-expanded", shouldExpand ? "true" : "false");
}

function renderMemory() {
  if (!memorySection || !memoryStrip) return;
  const entries = Array.isArray(state.memory) ? state.memory : [];
  if (!entries.length) {
    memorySection.classList.add("hidden");
    return;
  }
  memorySection.classList.remove("hidden");
  memoryStrip.textContent = "";
  for (const item of entries.slice(0, 8)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ctrl-chip";
    const label = String(item.command || item.appName || "Task").slice(0, 28);
    btn.textContent = item.appName ? `${item.appName}: ${label}` : label;
    btn.title = `Jump back or replay: ${item.command || ""}`;
    btn.addEventListener("click", () => {
      const cmd = item.appName ? `go back to ${item.appName}` : "go back to that";
      runToolAction("skyfall_do", { command: cmd }, `Returned to ${item.appName || "last window"}.`);
    });
    memoryStrip.appendChild(btn);
  }
}

function renderStatus() {
  const st = state.status || {};
  const running = Boolean(st.running);
  const shield = st.shield && typeof st.shield === "object" ? st.shield : {};
  const isPaused = Boolean(shield.paused);
  const isShielded = Boolean(shield.shielded || shield.autoShielded || isPaused);

  statusOrb.classList.remove("live", "warn", "paused");
  if (!running) {
    statusOrb.classList.add("warn");
    statusOrb.title = "Offline — any action launches Skyfall automatically";
  } else if (isPaused || isShielded) {
    statusOrb.classList.add("paused");
    statusOrb.title = isPaused ? "Paused by Privacy Shield" : `Privacy Shield active (${shield.reason || "protected window"})`;
  } else {
    statusOrb.classList.add("live");
    statusOrb.title = "Live and ready";
  }

  const parts = [];
  if (st.activeApp) parts.push(st.activeApp);
  else parts.push(running ? "Ready" : "Standby");
  const dc = Number(st.displaysCount);
  if (Number.isFinite(dc) && dc > 0) parts.push(`${dc} display${dc === 1 ? "" : "s"}`);
  headerMeta.textContent = parts.join(" · ");
  headerMeta.title = st.windowTitle ? `${st.activeApp || "Window"} — ${st.windowTitle}` : headerMeta.textContent;

  btnShieldToggle.classList.toggle("paused", isPaused);
  shieldBtnLabel.textContent = isPaused ? "Resume" : "Shield";

  if (isPaused || shield.autoShielded) {
    shieldNotice.classList.remove("hidden");
    shieldNoticeText.textContent = isPaused
      ? "Desktop actions paused by Privacy Shield."
      : `Auto-shielded: ${shield.reason || "sensitive window"}.`;
  } else {
    shieldNotice.classList.add("hidden");
  }

  const currentMode = st.mode || "background";
  for (const btn of modeButtons) {
    const active = btn.dataset.mode === currentMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  }

  btnNumbers.classList.toggle("active", Boolean(st.numbersVisible));
}

function renderVisuals() {
  toggleIncognito.checked = state.status?.incognitoShield !== false;
  const v = state.visuals || {};
  toggleGlow.checked = v.edgeGlow !== false;
  togglePill.checked = v.statusPill !== false;
  if (toggleReadOnly) {
    toggleReadOnly.checked = Boolean(state.status?.scope?.readOnly);
  }
  const modes = state.status?.runModes || {};
  const zerocloudCard = document.getElementById("zerocloud-card");
  const turboCard = document.getElementById("turbo-card");
  const yoloCard = document.getElementById("yolo-card");
  const zc = modes.zeroCloud || {};
  if (toggleZeroCloud) {
    toggleZeroCloud.checked = Boolean(zc.on);
    if (zerocloudCard) {
      zerocloudCard.classList.add("zerocloud");
      zerocloudCard.classList.toggle("is-on", Boolean(zc.on));
    }
    if (zerocloudDesc) {
      zerocloudDesc.textContent = zc.on ? "Strict offline · 0 cloud calls" : "Local-first · hybrid ready";
    }
  }
  if (toggleTurbo) {
    const turbo = modes.turbo || {};
    toggleTurbo.checked = Boolean(turbo.on);
    if (turboCard) {
      turboCard.classList.add("turbo");
      turboCard.classList.toggle("is-on", Boolean(turbo.active));
      turboCard.classList.toggle("needs-key", Boolean(turbo.needsKey));
    }
    if (turboDesc) {
      turboDesc.textContent = turbo.pausedByZeroCloud
        ? "Paused by Zero-Cloud Mode"
        : turbo.active
          ? "On · ~150 ms (remote req)"
          : turbo.needsKey
            ? "Needs a Gemini key"
            : "Faster screen checks";
    }
  }
  if (toggleYolo) {
    const yolo = modes.yolo || {};
    toggleYolo.checked = Boolean(yolo.on);
    if (yoloCard) {
      yoloCard.classList.add("yolo");
      yoloCard.classList.toggle("is-on", Boolean(yolo.on));
    }
    if (yoloDesc) {
      yoloDesc.textContent = yolo.on
        ? `On${yolo.minutesLeft ? ` · ${yolo.minutesLeft} min left` : ""} · hard gates ask`
        : "No popups · hard gates ask";
    }
  }
  const sp = v.cursorSpeed === "deliberate" ? "deliberate" : "fast";
  for (const btn of speedButtons) {
    const active = btn.dataset.speed === sp;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  }
  const tm = v.tokenMode === "balanced" ? "balanced" : "eco";
  for (const btn of tokenModeButtons) {
    const active = btn.dataset.tokenMode === tm;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  }
  const ext = state.status?.extension || {};
  const native = state.status?.nativeMessaging || {};
  if (ext.connected) {
    extStatusDesc.textContent = `Connected to ${formatBrowserName(ext.browser)} (${ext.tabsCount || 0} tabs · ${native.installed ? "Zero-Config Bridge" : "Paired"})`;
    btnCopyPair.textContent = "Paired";
  } else if (ext.pairCode) {
    extStatusDesc.textContent = native.installed
      ? "Native bridge registered — reload extension in Chrome to auto-pair"
      : "Load unpacked extension/, click Auto-Bridge or copy pair code";
    btnCopyPair.textContent = "Pair code";
  } else {
    extStatusDesc.textContent = "Start Skyfall Desktop to connect Browser Companion";
    btnCopyPair.textContent = "Pair code";
  }
  if (btnNativeHost) {
    btnNativeHost.textContent = native.installed ? "Re-link" : "Auto-Bridge";
  }
  if (powerStatusDesc) {
    const ocrReady = state.status?.ocr?.ready !== false;
    const activeWatchers = Number(state.status?.watcher?.activeCount ?? state.watchers.length) || 0;
    const wfCount = Array.isArray(state.workflows) ? state.workflows.length : 0;
    const audited = Number(state.status?.audit?.persistedCount) || 0;
    const gpuIdle = state.status?.capturePump?.running ? "L4 vision streaming" : "0% idle GPU";
    powerStatusDesc.textContent = `${ocrReady ? "OCR Lane 1.5 ready" : "OCR standby"} · ${activeWatchers} watch${activeWatchers === 1 ? "" : "es"} · ${wfCount} playbook${wfCount === 1 ? "" : "s"} · ${audited} audited · ${gpuIdle}`;
    if (btnStopWatchers) {
      btnStopWatchers.classList.toggle("hidden", activeWatchers === 0);
    }
  }
}

function renderWorkspaces() {
  if (!workspacesStrip) return;
  workspacesStrip.replaceChildren();
  const list = Array.isArray(state.workspaces) && state.workspaces.length
    ? state.workspaces
    : [{ name: "coding" }, { name: "focus" }, { name: "research" }];
  for (const ws of list.slice(0, 8)) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "ctrl-chip";
    const tabCount = Array.isArray(ws.browserTabs) ? ws.browserTabs.length : 0;
    chip.textContent = tabCount > 0 ? `${ws.name} · ${tabCount}t` : ws.name;
    chip.title = ws.description || `Apply "${ws.name}" multi-monitor + tab layout`;
    chip.addEventListener("click", () => {
      runToolAction("skyfall_workspace", { action: "apply", name: ws.name }, `Applied "${ws.name}" workspace.`);
    });
    workspacesStrip.appendChild(chip);
  }
}

function renderPlaybooks() {
  if (btnRecToggle) {
    const rec = state.recording;
    btnRecToggle.classList.toggle("recording", Boolean(rec));
    btnRecToggle.textContent = rec ? `Stop (${rec.stepsCount || 0})` : "Record";
    btnRecToggle.title = rec
      ? `Stop recording "${rec.name}" and save as a 0-token local playbook`
      : "Record your next actions into a reusable 0-token local playbook";
  }
  if (!playbooksStrip) return;
  playbooksStrip.replaceChildren();
  const list = Array.isArray(state.workflows) ? state.workflows : [];
  if (list.length === 0) {
    const hint = document.createElement("span");
    hint.className = "muted-meta";
    hint.textContent = state.recording
      ? `Recording "${state.recording.name}" — run actions, then click Stop.`
      : "No saved playbooks yet — click Record to capture a 0-token macro.";
    playbooksStrip.appendChild(hint);
    return;
  }
  for (const wf of list.slice(0, 8)) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "ctrl-chip";
    const stepsLen = Array.isArray(wf.steps) ? wf.steps.length : 0;
    chip.textContent = `${wf.name}${stepsLen ? ` (${stepsLen})` : ""}`;
    chip.title = wf.description || `Run local playbook "${wf.name}" (0 tokens)`;
    chip.addEventListener("click", () => {
      runToolAction("skyfall_workflows", { action: "run", name: wf.name }, `Ran playbook "${wf.name}".`);
    });
    playbooksStrip.appendChild(chip);
  }
}

function renderTabs() {
  const tabs = Array.isArray(state.tabs) ? state.tabs : [];
  tabsCount.textContent = String(tabs.length);
  if (btnCloseDupes) btnCloseDupes.disabled = tabs.length < 2;
  btnCloseActive.disabled = tabs.length === 0;
  btnKeep3.disabled = tabs.length <= 3;

  tabsList.replaceChildren();
  if (tabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No Chrome, Edge, or Brave tabs open.";
    tabsList.appendChild(empty);
    return;
  }

  for (const tab of tabs) {
    const row = document.createElement("div");
    row.className = tab.selected ? "row is-active" : "row";

    const main = document.createElement("div");
    main.className = "row-main";

    const dot = document.createElement("span");
    dot.className = "row-dot";

    const idx = document.createElement("span");
    idx.className = "row-index";
    idx.textContent = String(tab.index);

    const copy = document.createElement("div");
    copy.className = "row-copy";

    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = tab.title || "(Untitled)";
    title.title = tab.title || "";

    const sub = document.createElement("span");
    sub.className = "row-sub";
    sub.textContent = `${formatBrowserName(tab.browser)}${tab.selected ? " · Active" : ""}`;

    copy.append(title, sub);
    main.append(dot, idx, copy);

    const actions = document.createElement("div");
    actions.className = "row-actions";

    if (!tab.selected) {
      const switchBtn = document.createElement("button");
      switchBtn.type = "button";
      switchBtn.className = "row-btn";
      switchBtn.textContent = "Focus";
      switchBtn.addEventListener("click", () => {
        runToolAction(
          "skyfall_tabs",
          { action: "select", index: Number(tab.index), browser: tab.browser || undefined },
          `Focused tab #${tab.index}`,
        );
      });
      actions.append(switchBtn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "row-close";
    closeBtn.textContent = "×";
    closeBtn.title = `Close tab #${tab.index}`;
    closeBtn.setAttribute("aria-label", `Close tab ${tab.index}`);
    closeBtn.addEventListener("click", () => {
      runToolAction(
        "skyfall_tabs",
        { action: "close_index", index: Number(tab.index), browser: tab.browser || undefined },
        `Closed tab #${tab.index}`,
      );
    });
    actions.append(closeBtn);

    row.append(main, actions);
    tabsList.appendChild(row);
  }
}

function renderWindows() {
  const wins = Array.isArray(state.windows) ? state.windows : [];
  const activeApp = String(state.status?.activeApp || "").toLowerCase();
  windowsCount.textContent = String(wins.length);

  windowsList.replaceChildren();
  if (wins.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No open desktop windows reported.";
    windowsList.appendChild(empty);
  } else {
    for (const w of wins.slice(0, 16)) {
      const appName = String(w.appName || w.app || "Window");
      const titleText = String(w.title || appName);
      const isActive = activeApp && appName.toLowerCase() === activeApp;

      const row = document.createElement("div");
      row.className = isActive ? "row is-active" : "row";

      const main = document.createElement("div");
      main.className = "row-main";

      const dot = document.createElement("span");
      dot.className = "row-dot";

      const copy = document.createElement("div");
      copy.className = "row-copy";

      const title = document.createElement("span");
      title.className = "row-title";
      title.textContent = appName;

      const sub = document.createElement("span");
      sub.className = "row-sub";
      sub.textContent = titleText;
      sub.title = titleText;

      copy.append(title, sub);
      main.append(dot, copy);

      const actions = document.createElement("div");
      actions.className = "row-actions";

      const sw = document.createElement("button");
      sw.type = "button";
      sw.className = "row-btn";
      sw.textContent = isActive ? "Active" : "Switch";
      sw.disabled = Boolean(isActive);
      sw.addEventListener("click", () => {
        runToolAction("skyfall_do", { command: `switch to ${appName}` }, `Switched to ${appName}`);
      });

      actions.append(sw);
      row.append(main, actions);
      windowsList.appendChild(row);
    }
  }

  const controls = Array.isArray(state.topControls) ? state.topControls : [];
  if (controls.length > 0) {
    topControlsWrap.classList.remove("hidden");
    controlsCount.textContent = `${controls.length} mapped`;
    controlsStrip.replaceChildren();
    for (const c of controls.slice(0, 12)) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "ctrl-chip";
      const label = String(c.title || c.role || "Control").slice(0, 22);
      chip.textContent = `#${c.n} ${label}`;
      chip.title = `Click #${c.n}: ${c.title || c.role || ""}`;
      chip.addEventListener("click", () => {
        runToolAction("skyfall_do", { command: `click #${c.n}` }, `Clicked #${c.n}`);
      });
      controlsStrip.appendChild(chip);
    }
  } else {
    topControlsWrap.classList.add("hidden");
  }
}

function renderActivity() {
  const act = state.activity && typeof state.activity === "object" ? state.activity : {};
  const timeline = Array.isArray(act.timeline) ? act.timeline : [];

  if (typeof act.totalActions === "number" && act.totalActions > 0) {
    const pct = typeof act.zeroTokenPct === "number" ? `${Math.round(act.zeroTokenPct)}% 0-token` : "";
    const saved = typeof act.tokensSaved === "number" && act.tokensSaved > 0 ? `${Math.round(act.tokensSaved / 1000)}k tok saved` : "";
    const p50 = typeof act.p50Ms === "number" ? `p50 ${Math.round(act.p50Ms)} ms` : "";
    activityStats.textContent = [pct, saved, p50].filter(Boolean).join(" · ");
  } else {
    activityStats.textContent = "0 tokens burned";
  }

  activityList.replaceChildren();
  if (timeline.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Actions executed through Skyfall will appear here.";
    activityList.appendChild(empty);
    return;
  }

  for (const item of timeline.slice(0, 20)) {
    const row = document.createElement("div");
    row.className = "row";

    const main = document.createElement("div");
    main.className = "row-main";

    const laneStr = String(item.lane || "L0").toUpperCase();
    const lane = document.createElement("span");
    lane.className = `lane-tag ${laneStr.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    lane.textContent = laneStr;

    const copy = document.createElement("div");
    copy.className = "row-copy";

    const title = document.createElement("span");
    title.className = "row-title";
    title.textContent = String(item.action || item.detail || "Action");
    title.title = item.detail ? `${item.action || ""} — ${item.detail}` : title.textContent;

    const sub = document.createElement("span");
    sub.className = "row-sub";
    const stamp = formatRelativeTime(item.at);
    const statusText = item.ok === false ? "Blocked" : "";
    sub.textContent = [item.receipt || (item.detail !== item.action ? item.detail : ""), statusText, stamp]
      .filter(Boolean)
      .join(" · ");

    copy.append(title, sub);
    main.append(lane, copy);

    const ms = document.createElement("span");
    ms.className = "latency";
    ms.textContent = typeof item.elapsedMs === "number" ? `${Math.round(item.elapsedMs)} ms` : "—";

    row.append(main);
    if (!item.receipt) row.append(ms);
    activityList.appendChild(row);
  }
}

function renderUpdateBanner() {
  if (!updateBanner) return;
  const upd = state.status && state.status.update;
  const show = Boolean(upd && upd.updateAvailable && upd.latestVersion && upd.latestVersion !== updateDismissedTag);
  updateBanner.classList.toggle("hidden", !show);
  if (show && updateBannerText) {
    const ready = state.status.appUpdate?.state === "ready";
    updateBannerText.textContent = ready
      ? `Skyfall v${state.status.appUpdate.newVersion} is ready. Say “update skyfall” to install it.`
      : `Update available: v${upd.latestVersion} (current v${upd.currentVersion || "3.0.0"})`;
  }
}

function renderTelemetry() {
  const st = state.status || {};
  const inter = st.interaction || {};
  const tok = st.tokens || {};
  const act = state.activity || {};
  const lastEntry = Array.isArray(act.timeline) && act.timeline.length > 0 ? act.timeline[0] : null;

  if (teleTaskLane) {
    const lane = inter.lastLane || (lastEntry && lastEntry.lane) || "L0";
    if (inter.activeTask) {
      const goal = String(inter.activeTask.goal || inter.activeTask.state || "Active").slice(0, 22);
      teleTaskLane.textContent = `${goal} · ${lane}`;
    } else {
      teleTaskLane.textContent = `Idle · ${lane}`;
    }
  }

  if (teleProc) {
    const pm = inter.processingMode || (st.runModes?.zeroCloud?.on ? "zero_cloud_local" : "local_native");
    teleProc.classList.remove("ok", "cloud");
    if (pm === "zero_cloud_local") {
      teleProc.textContent = "Zero-Cloud Offline";
      teleProc.classList.add("ok");
    } else if (pm === "cloud_model") {
      teleProc.textContent = "Cloud Vision (L4)";
      teleProc.classList.add("cloud");
    } else if (pm === "local_model") {
      teleProc.textContent = "Local Vision";
      teleProc.classList.add("ok");
    } else {
      teleProc.textContent = "Local Native";
      teleProc.classList.add("ok");
    }
  }

  if (teleLat) {
    const lastMs = lastEntry && typeof lastEntry.elapsedMs === "number" ? lastEntry.elapsedMs : null;
    const p50 = typeof tok.p50Ms === "number" && tok.p50Ms > 0 ? tok.p50Ms : typeof act.p50Ms === "number" ? act.p50Ms : null;
    if (lastMs !== null) {
      teleLat.textContent = p50 ? `${Math.round(lastMs)} ms (p50 ${Math.round(p50)})` : `${Math.round(lastMs)} ms`;
    } else if (p50) {
      teleLat.textContent = `p50 ${Math.round(p50)} ms`;
    } else {
      teleLat.textContent = "—";
    }
  }

  if (teleReqs) {
    const modReqs = Number(tok.modelRequests ?? act.modelRequests ?? 0) || 0;
    const decReqs = Number(tok.decisionRequests ?? act.decisionRequests ?? 0) || 0;
    teleReqs.textContent = `${modReqs} model · ${decReqs} dec`;
    teleReqs.classList.toggle("ok", modReqs === 0 && decReqs === 0);
    teleReqs.classList.toggle("cloud", modReqs > 0 || decReqs > 0);
  }

  if (teleToks) {
    const measTot = Number(tok.measuredTokens?.total ?? act.measuredTokens?.total ?? 0) || 0;
    const estTot = Number(tok.estimatedTokens?.total ?? act.estimatedTokens?.total ?? 0) || 0;
    const unavail = Number(tok.unavailableUsageRequests ?? act.unavailableUsageRequests ?? 0) || 0;
    const unavailPart = unavail > 0 ? ` · ${unavail} unavail` : "";
    const cost = typeof tok.providerReportedCostUsd === "number" ? ` · $${tok.providerReportedCostUsd.toFixed(4)}` : "";
    teleToks.textContent = `${measTot} measured · ${estTot} est${unavailPart}${cost}`;
  }

  if (telePerms) {
    const perms = inter.permissions || {};
    const modeMap = { "dry-run": "Preview", background: "Hands-Free", drive: "Full Control", guide: "Guide" };
    const modeName = modeMap[perms.mode || st.mode || "background"] || "Hands-Free";
    const flags = [];
    if (perms.readOnly || st.scope?.readOnly) flags.push("RO");
    if (st.shield?.paused) flags.push("Shield Paused");
    else flags.push("Shield On");
    telePerms.textContent = `${modeName} · ${flags.join(" · ")}`;
  }

  if (approvalBanner) {
    const pending = inter.pendingApproval;
    approvalBanner.classList.toggle("hidden", !pending);
    if (pending && approvalBannerText) {
      approvalBannerText.textContent = `Approval needed: ${pending.summary || "Click Allow Once or Cancel on the Skyfall card"}`;
    }
  }
}

function renderAll() {
  renderStatus();
  renderUpdateBanner();
  renderSetupCard();
  renderVisuals();
  renderTelemetry();
  renderWorkspaces();
  renderPlaybooks();
  renderTabs();
  renderWindows();
  renderMemory();
  renderActivity();
}

async function refreshState({ silent = true } = {}) {
  if (refreshInFlight) return;
  refreshInFlight = true;
  if (!silent) btnRefresh.disabled = true;
  try {
    const res = await app.callServerTool({ name: "skyfall_panel_state", arguments: {} });
    const data = parseToolResult(res);
    if (data) {
      normalizeSnapshot(data);
      renderAll();
    }
  } catch (err) {
    if (!silent) showToast(`Refresh failed: ${err?.message || err}`, { ok: false });
  } finally {
    refreshInFlight = false;
    btnRefresh.disabled = false;
  }
}

async function runToolAction(toolName, args, fallbackSummary) {
  busyActions += 1;
  try {
    const res = await app.callServerTool({ name: toolName, arguments: args || {} });
    const data = parseToolResult(res) || {};
    const failed = Boolean(res?.isError) || data.ok === false;
    const msg = data.reply || data.message || data.error || (failed ? `${toolName} failed` : fallbackSummary);
    const metaParts = [];
    if (data.lane) metaParts.push(String(data.lane));
    if (typeof data.elapsedMs === "number") metaParts.push(`${Math.round(data.elapsedMs)} ms`);
    showToast(String(msg), { ok: !failed, meta: data.receipt || metaParts.join(" · ") });
    if (typeof data.incognitoShield === "boolean") {
      state.status = { ...state.status, incognitoShield: data.incognitoShield };
      renderVisuals();
    }

    if (Array.isArray(data.remainingTabs)) {
      state.tabs = data.remainingTabs;
      renderTabs();
    }
    if (toolName === "skyfall_shield" && typeof data.paused === "boolean") {
      state.status = { ...(state.status || {}), shield: { ...(state.status?.shield || {}), ...data } };
      renderStatus();
    }
    if (toolName === "freefall_set_mode" && data.mode) {
      state.status = { ...(state.status || {}), mode: data.mode };
      renderStatus();
    }
    if (toolName === "skyfall_visuals" && data.ok !== false) {
      state.visuals = {
        edgeGlow: data.edgeGlow !== false,
        statusPill: data.statusPill !== false,
        cursorSpeed: data.cursorSpeed === "deliberate" ? "deliberate" : "fast",
      };
      renderVisuals();
    }

    await refreshState({ silent: true });
  } catch (err) {
    showToast(String(err?.message || err), { ok: false });
  } finally {
    busyActions = Math.max(0, busyActions - 1);
  }
}

async function capturePreview() {
  btnScreenshot.disabled = true;
  btnScreenshot.textContent = "Capturing…";
  try {
    const res = await app.callServerTool({ name: "skyfall_screenshot", arguments: {} });
    const data = parseToolResult(res) || {};
    if (data.shielded) {
      previewImg.classList.add("hidden");
      previewEmpty.classList.remove("hidden");
      previewEmpty.lastElementChild.textContent = `Blocked by Privacy Shield (${data.reason || "protected window"})`;
      previewMeta.textContent = "Zero pixels captured";
      previewTime.textContent = formatRelativeTime(data.capturedAt || Date.now());
      return;
    }
    const url = data.dataUrl || (data.jpegBase64 ? `data:image/jpeg;base64,${data.jpegBase64}` : "");
    if (!url || !url.startsWith("data:image/")) {
      throw new Error(data.error || "No preview frame returned.");
    }
    previewImg.src = url;
    previewImg.classList.remove("hidden");
    previewEmpty.classList.add("hidden");
    const dims = data.width && data.height ? `${data.width}×${data.height}` : "";
    const masked =
      typeof data.passwordRectsMasked === "number" && data.passwordRectsMasked > 0
        ? `${data.passwordRectsMasked} masked`
        : "Passwords masked";
    previewMeta.textContent = [dims, data.activeApp, masked].filter(Boolean).join(" · ");
    previewTime.textContent = formatRelativeTime(data.capturedAt || Date.now());
  } catch (err) {
    showToast(`Capture failed: ${err?.message || err}`, { ok: false });
  } finally {
    btnScreenshot.disabled = false;
    btnScreenshot.textContent = "Refresh";
  }
}

// Navigation
for (const btn of navTabs) {
  btn.addEventListener("click", () => setActiveTab(btn.dataset.tab));
}

// Simple / Pro layout switcher
for (const btn of layoutButtons) {
  btn.addEventListener("click", () => applyLayoutMode(btn.dataset.layout));
}

// Smart Setup & Health bar
if (setupSummary) {
  const toggleSetup = (e) => {
    if (e.target && e.target.closest && e.target.closest("button")) return;
    const currentlyExpanded = setupCard && setupCard.classList.contains("expanded");
    setupUserExpanded = !currentlyExpanded;
    renderSetupCard();
  };
  setupSummary.addEventListener("click", toggleSetup);
  setupSummary.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleSetup(e);
    }
  });
}

async function runDoctorCheck() {
  busyActions += 1;
  try {
    const res = await app.callServerTool({ name: "skyfall_os", arguments: { action: "doctor" } });
    const data = parseToolResult(res) || {};
    const score = typeof data.score === "number" ? `${data.score}/100` : "Checked";
    const passed = typeof data.passed === "number" && typeof data.total === "number" ? `${data.passed}/${data.total} checks` : "";
    showToast(`Skyfall Doctor: ${score}`, { ok: data.ok !== false, meta: passed });
    await refreshState({ silent: true });
  } catch (err) {
    showToast(`Doctor check failed: ${err?.message || err}`, { ok: false });
  } finally {
    busyActions = Math.max(0, busyActions - 1);
  }
}

if (btnDoctor) btnDoctor.addEventListener("click", runDoctorCheck);
if (stepHealthBtn) stepHealthBtn.addEventListener("click", runDoctorCheck);

async function runUpdateCheck() {
  busyActions += 1;
  try {
    const res = await app.callServerTool({ name: "skyfall_os", arguments: { action: "update_check" } });
    const data = parseToolResult(res) || {};
    state.status = { ...(state.status || {}), update: data };
    if (data.updateAvailable && data.latestVersion) {
      updateDismissedTag = null;
      renderUpdateBanner();
      showToast(`Update available: v${data.latestVersion}`, { ok: true, meta: "GitHub Releases" });
    } else if (data.ok === false) {
      showToast(`Couldn't check GitHub: ${data.error || "offline"}`, { ok: false });
    } else {
      showToast(`You're up to date (v${data.currentVersion || "3.0.0"})`, { ok: true });
    }
  } catch (err) {
    showToast(`Update check failed: ${err?.message || err}`, { ok: false });
  } finally {
    busyActions = Math.max(0, busyActions - 1);
  }
}

if (btnCheckUpdate) btnCheckUpdate.addEventListener("click", runUpdateCheck);
if (btnUpdateCopy) {
  btnUpdateCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(UPDATE_INSTALL_CMD);
      showToast("Copied one-line updater command.", { ok: true });
    } catch {
      showToast(UPDATE_INSTALL_CMD, { ok: true });
    }
  });
}
if (btnUpdateOpen) {
  btnUpdateOpen.addEventListener("click", () => {
    const url = (state.status && state.status.update && state.status.update.releaseUrl) || "https://github.com/ESS2292/skyfall/releases/latest";
    runToolAction("skyfall_do", { command: `open ${url}` }, "Opened GitHub Release page.");
  });
}
if (btnUpdateDismiss) {
  btnUpdateDismiss.addEventListener("click", () => {
    updateDismissedTag = (state.status && state.status.update && state.status.update.latestVersion) || "dismissed";
    renderUpdateBanner();
  });
}
if (stepDesktopBtn) stepDesktopBtn.addEventListener("click", () => refreshState({ silent: false }));
if (stepBrowserBtn) {
  stepBrowserBtn.addEventListener("click", () => {
    runToolAction("skyfall_os", { action: "native_host_install" }, "Registered zero-config Browser Companion bridge.");
  });
}

// Quick-Try command chips
for (const chip of quickTryButtons) {
  chip.addEventListener("click", () => {
    const cmd = chip.dataset.cmd;
    if (cmd) runToolAction("skyfall_do", { command: cmd }, cmd);
  });
}

if (btnMemBack) {
  btnMemBack.addEventListener("click", () => runToolAction("skyfall_do", { command: "go back to that" }, "Returned to previous window."));
}
if (btnMemRepeat) {
  btnMemRepeat.addEventListener("click", () => runToolAction("skyfall_do", { command: "do that again" }, "Repeated last action."));
}

// Header controls
btnRefresh.addEventListener("click", () => refreshState({ silent: false }));

if (btnWsSave) {
  btnWsSave.addEventListener("click", () => {
    const customName = `custom-${new Date().toTimeString().slice(0, 5).replace(":", "")}`;
    runToolAction("skyfall_workspace", { action: "save", name: customName }, `Saved workspace "${customName}".`);
  });
}

if (btnRecToggle) {
  btnRecToggle.addEventListener("click", () => {
    if (state.recording) {
      runToolAction("skyfall_workflows", { action: "record_stop" }, "Saved local playbook.");
    } else {
      const pbName = `playbook-${new Date().toTimeString().slice(0, 5).replace(":", "")}`;
      runToolAction("skyfall_workflows", { action: "record_start", name: pbName }, `Recording "${pbName}".`);
    }
  });
}

if (btnNativeHost) {
  btnNativeHost.addEventListener("click", () => {
    runToolAction("skyfall_os", { action: "native_host_install" }, "Registered zero-config Native Messaging bridge.");
  });
}

if (btnOcrNow) {
  btnOcrNow.addEventListener("click", () => {
    runToolAction("skyfall_os", { action: "ocr_screen" }, "Ran Windows WinRT OCR (Lane 1.5).");
  });
}

if (btnStopWatchers) {
  btnStopWatchers.addEventListener("click", () => {
    runToolAction("skyfall_os", { action: "watcher_stop_all" }, "Stopped all screen watchers.");
  });
}

btnStop.addEventListener("click", () => {
  runToolAction("freefall_stop", {}, "Stopped all actions and cleared overlays.");
});

btnShieldToggle.addEventListener("click", () => {
  const currentlyPaused = Boolean(state.status?.shield?.paused);
  runToolAction(
    "skyfall_shield",
    { paused: !currentlyPaused },
    currentlyPaused ? "Privacy Shield resumed." : "Paused by Privacy Shield.",
  );
});

// Composer & modes
for (const btn of modeButtons) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode;
    if (!mode) return;
    runToolAction("freefall_set_mode", { mode }, `Mode: ${btn.textContent}`);
  });
}

cmdForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const command = cmdInput.value.trim();
  if (!command) return;
  cmdInput.value = "";
  runToolAction("skyfall_do", { command }, command);
});

btnAsk.addEventListener("click", async () => {
  if (!canSendMessage) return;
  const text = cmdInput.value.trim();
  if (!text) {
    cmdInput.focus();
    return;
  }
  cmdInput.value = "";
  try {
    const result = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text }],
    });
    if (result?.isError) showToast("Host declined message.", { ok: false });
    else showToast("Sent to Antigravity.", { ok: true });
  } catch (err) {
    showToast(`Message error: ${err?.message || err}`, { ok: false });
  }
});

// Tabs & Windows actions
if (btnCloseDupes) {
  btnCloseDupes.addEventListener("click", () => {
    runToolAction("skyfall_browser", { action: "close_duplicates" }, "Checked duplicate tabs.");
  });
}

btnCloseActive.addEventListener("click", () => {
  runToolAction("skyfall_tabs", { action: "close_active" }, "Closed active tab.");
});

btnKeep3.addEventListener("click", () => {
  runToolAction("skyfall_tabs", { action: "close_except_first", keep_first: 3 }, "Kept first 3 tabs.");
});

btnNumbers.addEventListener("click", () => {
  runToolAction("skyfall_do", { command: "show numbers" }, "Overlay numbers shown.");
});

btnClear.addEventListener("click", () => {
  runToolAction("skyfall_do", { command: "clear" }, "Overlays cleared.");
});

btnTour.addEventListener("click", () => {
  runToolAction("skyfall_visuals", { preview: true }, "Previewing Skyfall overlays.");
});

// Skyfall Visuals controls
toggleGlow.addEventListener("change", () => {
  runToolAction("skyfall_visuals", { edge_glow: toggleGlow.checked }, toggleGlow.checked ? "Screen-edge glow on." : "Screen-edge glow off.");
});

togglePill.addEventListener("change", () => {
  runToolAction("skyfall_visuals", { status_pill: togglePill.checked }, togglePill.checked ? "Status pill on." : "Status pill off.");
});

if (toggleReadOnly) {
  toggleReadOnly.addEventListener("change", () => {
    runToolAction(
      "skyfall_os",
      { action: toggleReadOnly.checked ? "scope_read_only" : "scope_read_write" },
      toggleReadOnly.checked ? "Read-only scope enabled." : "Live write scope enabled.",
    );
  });
}

toggleIncognito.addEventListener("change", async () => {
  toggleIncognito.disabled = true;
  const on = toggleIncognito.checked;
  try {
    await runToolAction("skyfall_os", { action: on ? "incognito_on" : "incognito_off" }, `Incognito Shield is ${on ? "on" : "off"}.`);
  } finally {
    toggleIncognito.disabled = false;
    renderVisuals();
  }
});

if (toggleZeroCloud) {
  toggleZeroCloud.addEventListener("change", () => {
    runToolAction(
      "skyfall_os",
      { action: toggleZeroCloud.checked ? "zero_cloud_on" : "zero_cloud_off" },
      toggleZeroCloud.checked ? "Zero-Cloud Mode on (0 remote requests)." : "Zero-Cloud Mode off (local-first hybrid).",
    );
  });
}

if (toggleTurbo) {
  toggleTurbo.addEventListener("change", () => {
    runToolAction("skyfall_os", { action: toggleTurbo.checked ? "turbo_on" : "turbo_off" }, toggleTurbo.checked ? "Turbo Decision on." : "Turbo Decision off.");
  });
}

if (toggleYolo) {
  toggleYolo.addEventListener("change", () => {
    runToolAction("skyfall_os", { action: toggleYolo.checked ? "yolo_on" : "yolo_off" }, toggleYolo.checked ? "YOLO Mode on." : "Safety Mode on.");
  });
}

for (const btn of speedButtons) {
  btn.addEventListener("click", () => {
    const sp = btn.dataset.speed;
    if (!sp) return;
    runToolAction("skyfall_visuals", { cursor_speed: sp }, `Cursor physics: ${sp}`);
  });
}

for (const btn of tokenModeButtons) {
  btn.addEventListener("click", () => {
    const tm = btn.dataset.tokenMode;
    if (!tm) return;
    runToolAction("skyfall_visuals", { token_mode: tm }, `Token guard: ${tm}`);
  });
}

btnCopyPair.addEventListener("click", async () => {
  const code = state.status?.extension?.pairCode || "";
  if (!code) {
    showToast("Pair code unavailable while offline.", { ok: false });
    return;
  }
  try {
    await navigator.clipboard.writeText(code);
    showToast("Copied Browser Companion pair code.", { ok: true });
  } catch {
    showToast(code, { ok: true });
  }
});

btnPreviewVisuals.addEventListener("click", () => {
  runToolAction("skyfall_visuals", { preview: true }, "Previewing Skyfall overlays.");
});

btnScreenshot.addEventListener("click", capturePreview);

function applyContext(ctx) {
  if (!ctx || typeof ctx !== "object") return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute("data-theme", ctx.theme);
  }
  if (ctx.styles && ctx.styles.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  if (ctx.styles && ctx.styles.css && ctx.styles.css.fonts) {
    applyHostFonts(ctx.styles.css.fonts);
  }
}

// Register handlers BEFORE app.connect() per SEP-1865
app.ontoolinput = () => {};

app.ontoolresult = (result) => {
  const data = parseToolResult(result);
  if (data) {
    normalizeSnapshot(data);
    renderAll();
    syncPanelAutoMinimize();
  }
};

app.ontoolcancelled = () => {
  showToast("Action cancelled.", { ok: false });
};

app.onhostcontextchanged = (ctx) => {
  applyContext(ctx);
};

async function init() {
  applyLayoutMode(layoutMode, { persist: false });
  try {
    await app.connect();
    applyContext(app.getHostContext());

    const caps = app.getHostCapabilities() || {};
    canSendMessage = Boolean(caps.message);
    btnAsk.classList.toggle("hidden", !canSendMessage);

    if (!state.status) {
      await refreshState({ silent: true });
    }
    syncPanelAutoMinimize();

    pollTimer = window.setInterval(() => {
      if (document.visibilityState === "visible" && busyActions === 0) {
        refreshState({ silent: true });
      }
    }, 4500);
  } catch (err) {
    showToast(`Connection error: ${err?.message || err}`, { ok: false });
  }
}

init();
