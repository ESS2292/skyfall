"use strict";

(() => {
  const shellEl = document.getElementById("shell");
  const statusDot = document.getElementById("status-dot");
  const promptInput = document.getElementById("prompt-input");
  const waveCanvas = document.getElementById("wave-canvas");
  const waveCtx = waveCanvas.getContext("2d");

  const micBtn = document.getElementById("mic-btn");
  const sendBtn = document.getElementById("send-btn");
  const liveBtn = document.getElementById("live-btn");
  const stopBtn = document.getElementById("stop-btn");
  const centerBtn = document.getElementById("center-btn");
  const toggleMinimizeBtn = document.getElementById("toggle-minimize-btn");
  const toggleMinimizeLabel = document.getElementById("toggle-minimize-label");
  const minimizedBadge = document.getElementById("minimized-badge");
  const modeBtns = [...document.querySelectorAll(".mode-btn")];

  const shieldPill = document.getElementById("shield-pill");
  const shieldLabel = document.getElementById("shield-label");
  const planPill = document.getElementById("plan-pill");
  const planLabelEl = document.getElementById("plan-label");

  const quickRow = document.getElementById("quick-row");
  const chipTour = document.getElementById("chip-tour");
  const chipNumbers = document.getElementById("chip-numbers");
  const chipBrowser = document.getElementById("chip-browser");
  const chipActivity = document.getElementById("chip-activity");
  const chipSpeed = document.getElementById("chip-speed");

  const welcomeBanner = document.getElementById("welcome-banner");
  const welcomeActions = document.getElementById("welcome-actions");
  const welcomeDismiss = document.getElementById("welcome-dismiss");

  const replyBox = document.getElementById("reply-box");
  const replyText = document.getElementById("reply-text");
  const replyClose = document.getElementById("reply-close");

  const commandCenter = document.getElementById("command-center");
  const tabBtns = [...document.querySelectorAll(".tab-btn")];
  const tabPanels = [...document.querySelectorAll(".tab-panel")];

  // Your AI / Subscriptions widgets
  const planGrid = document.getElementById("plan-grid");
  const refreshSubsBtn = document.getElementById("refresh-subs-btn");
  const advancedKeys = document.getElementById("advanced-keys");
  const providerPreset = document.getElementById("provider-preset");
  const providerCustom = document.getElementById("provider-custom");
  const deciderSelect = document.getElementById("decider-select");
  const sttSelect = document.getElementById("stt-select");
  const keyProvider = document.getElementById("key-provider");
  const keyValue = document.getElementById("key-value");
  const keySaveBtn = document.getElementById("key-save-btn");
  const keyStatus = document.getElementById("key-status");
  const applyReconnectBtn = document.getElementById("apply-reconnect-btn");

  // Shortcuts widgets
  const wfName = document.getElementById("wf-name");
  const wfRecordBtn = document.getElementById("wf-record-btn");
  const wfList = document.getElementById("wf-list");

  // Activity widgets
  const mZero = document.getElementById("m-zero");
  const mP50 = document.getElementById("m-p50");
  const mSaved = document.getElementById("m-saved");
  const mTime = document.getElementById("m-time");
  const timelineList = document.getElementById("timeline-list");

  // Privacy, Settings & Browser Helper widgets
  const displaySelect = document.getElementById("display-select");
  const privateAppSelect = document.getElementById("private-app-select");
  const refreshWinBtn = document.getElementById("refresh-win-btn");
  const chkShield = document.getElementById("chk-shield");
  const chkConfirm = document.getElementById("chk-confirm");
  const chkShell = document.getElementById("chk-shell");
  const chkDrive = document.getElementById("chk-drive");
  const chkSpeak = document.getElementById("chk-speak");
  const voiceSelect = document.getElementById("voice-select");
  const browserStatus = document.getElementById("browser-status");
  const cdpLaunchChrome = document.getElementById("cdp-launch-chrome");
  const cdpLaunchEdge = document.getElementById("cdp-launch-edge");
  const cdpScanBtn = document.getElementById("cdp-scan-btn");
  const cdpList = document.getElementById("cdp-list");

  let settings = {};
  let subscriptions = null;
  let displayInfo = null;
  let currentPasswordRects = [];
  let currentPrivateFrame = null;
  let privacyShielded = false;
  let liveOn = false;
  let micRecording = false;
  let drawerOpen = false;
  let replyVisible = false;
  let isRecordingWorkflow = false;
  let switchingPlan = false;
  let brainConnected = false;
  let antigravityConnectedHint = false;
  let cardMinimized = false;
  let userManuallyUnminimized = false;
  let lastShellState = "idle";
  let lastSizeKey = "";

  const LANE_FRIENDLY = {
    L0: "Instant",
    L1: "Smart Click",
    L2: "Browser",
    L3: "Command",
    L4: "AI Vision",
  };

  function isGeminiSubSpec(spec) {
    const low = String(spec || "").trim().toLowerCase();
    return (
      low.startsWith("gemini-sub:") ||
      low.startsWith("agy:") ||
      low.startsWith("antigravity:") ||
      low.startsWith("google-sub:")
    );
  }

  function getGeminiPlan() {
    const plans = (subscriptions && subscriptions.plans) || [];
    return plans.find((p) => p && p.id === "gemini") || null;
  }

  function normalizeGeminiModelKey(spec, backend) {
    const raw = String(spec || "").trim().toLowerCase();
    for (const prefix of ["agy:", "antigravity:", "gemini-sub:", "google-sub:"]) {
      if (raw.startsWith(prefix)) {
        const model = raw.slice(prefix.length).trim();
        if (!model || model === "auto") {
          return backend === "agy" ? "gemini-4-hydrogen-low" : "auto";
        }
        return model;
      }
    }
    return "";
  }

  function friendlyPlanName(spec) {
    const raw = String(spec || "fake:demo").trim();
    const low = raw.toLowerCase();
    if (!raw || low.startsWith("fake:")) return "Connect Your AI";
    for (const prefix of ["agy:", "antigravity:", "gemini-sub:", "google-sub:"]) {
      if (low.startsWith(prefix)) {
        const rest = raw.slice(prefix.length);
        const m = rest.toLowerCase();
        const geminiPlan = getGeminiPlan();
        const viaAgy = prefix === "agy:" || prefix === "antigravity:" || (geminiPlan && geminiPlan.backend === "agy" && geminiPlan.signedIn);
        if (!m || m === "auto") return viaAgy ? "Gemini · Antigravity" : "Gemini Plan";
        if (m.includes("hydrogen")) return "Gemini · Hydrogen";
        if (m.includes("carbon")) return "Gemini · Carbon";
        if (m.includes("neon")) {
          if (m.includes("xhigh")) return "Gemini · Neon XHigh";
          if (m.includes("high")) return "Gemini · Neon High";
          return "Gemini · Neon";
        }
        if (m.includes("helium")) return "Gemini · Helium";
        if (m.includes("flash")) return "Gemini · Flash";
        if (m.includes("pro")) return "Gemini · Pro";
        return `Gemini · ${rest}`;
      }
    }
    if (low.startsWith("claude-sub:")) {
      const m = raw.slice(11).toLowerCase();
      return `Claude · ${m === "haiku" ? "Fast" : m === "sonnet" ? "Balanced" : m === "opus" ? "Smartest" : m || "Fast"}`;
    }
    if (low.startsWith("chatgpt:")) {
      const m = raw.slice(8);
      return m ? `ChatGPT · ${m}` : "ChatGPT Plan";
    }
    if (low.startsWith("copilot-sub:")) {
      const m = raw.slice(12);
      return !m || m === "auto" ? "GitHub Copilot" : `Copilot · ${m}`;
    }
    if (low.startsWith("ollama:")) return `Local · ${raw.slice(7)}`;
    if (low.startsWith("openai:")) return `OpenAI · ${raw.slice(7)}`;
    if (low.startsWith("anthropic:")) return `Anthropic · ${raw.slice(10)}`;
    if (low.startsWith("gemini:")) return `Gemini · ${raw.slice(7)}`;
    if (low.startsWith("openrouter:")) return `OpenRouter · ${raw.slice(11).split("/").pop()}`;
    if (low.startsWith("deepseek:")) return `DeepSeek · ${raw.slice(9)}`;
    return raw;
  }

  function isConnectedToAntigravity() {
    if (antigravityConnectedHint && brainConnected) return true;
    const raw = String(settings.provider || "").trim().toLowerCase();
    if (raw.startsWith("agy:") || raw.startsWith("antigravity:")) {
      return brainConnected;
    }
    if (raw.startsWith("gemini-sub:") || raw.startsWith("google-sub:")) {
      const gp = getGeminiPlan();
      return Boolean(brainConnected && gp && gp.backend === "agy" && gp.signedIn);
    }
    return false;
  }

  // ---------- Auto-Measure Window Sizing (Zero Clipping, Zero Dead Space) ----------
  function syncWindowSize() {
    requestAnimationFrame(() => {
      const targetW = cardMinimized ? 416 : drawerOpen ? 700 : 636;
      const measuredH = Math.ceil(shellEl.getBoundingClientRect().height) + 14;
      const minH = cardMinimized ? 54 : 108;
      const targetH = Math.max(minH, Math.min(760, measuredH));
      const key = `${targetW}x${targetH}`;
      if (key !== lastSizeKey) {
        lastSizeKey = key;
        window.skyfallBar.resizeBar(targetW, targetH);
      }
    });
  }

  function setCardMinimized(nextMinimized, { manual = false } = {}) {
    cardMinimized = Boolean(nextMinimized);
    if (manual) {
      userManuallyUnminimized = !cardMinimized;
    }
    if (cardMinimized && drawerOpen) {
      drawerOpen = false;
      commandCenter.classList.add("hidden");
      centerBtn.classList.remove("active");
    }
    shellEl.className = `shell state-${lastShellState || "idle"}${cardMinimized ? " card-minimized" : ""}`;
    if (toggleMinimizeBtn) {
      toggleMinimizeBtn.setAttribute("aria-expanded", cardMinimized ? "false" : "true");
    }
    if (toggleMinimizeLabel) {
      toggleMinimizeLabel.textContent = cardMinimized ? "Unminimize" : "Minimize";
    }
    if (minimizedBadge) {
      minimizedBadge.classList.toggle("hidden", !(cardMinimized && isConnectedToAntigravity()));
    }
    syncWindowSize();
  }

  function syncAutoMinimizeForAntigravity() {
    if (isConnectedToAntigravity() && !userManuallyUnminimized && !drawerOpen) {
      setCardMinimized(true, { manual: false });
    } else if (minimizedBadge) {
      minimizedBadge.classList.toggle("hidden", !(cardMinimized && isConnectedToAntigravity()));
    }
  }

  if (toggleMinimizeBtn) {
    toggleMinimizeBtn.addEventListener("click", () => {
      setCardMinimized(!cardMinimized, { manual: true });
    });
  }

  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => syncWindowSize()).observe(shellEl);
  }
  advancedKeys.addEventListener("toggle", () => syncWindowSize());

  function setShellState(st) {
    lastShellState = st || "idle";
    shellEl.className = `shell state-${lastShellState}${cardMinimized ? " card-minimized" : ""}`;
  }

  function showReply(text) {
    if (!text) return;
    replyText.textContent = text;
    replyBox.classList.remove("hidden");
    replyVisible = true;
    syncWindowSize();
  }

  replyClose.addEventListener("click", () => {
    replyBox.classList.add("hidden");
    replyVisible = false;
    syncWindowSize();
  });

  // ---------- Reactive Waveform (visual-only; zero mic/AudioContext sessions) ----------
  function drawWaveform() {
    const w = waveCanvas.width;
    const h = waveCanvas.height;
    waveCtx.clearRect(0, 0, w, h);
    const bars = 12;
    const gap = 2;
    const bw = (w - gap * (bars - 1)) / bars;
    const t = Date.now() / 680;
    for (let i = 0; i < bars; i++) {
      const bh = 3 + Math.sin(t + i * 0.55) * 1.2;
      waveCtx.fillStyle = "rgba(148, 163, 184, 0.28)";
      waveCtx.fillRect(i * (bw + gap), (h - bh) / 2, bw, bh);
    }
  }
  drawWaveform();

  // Audio/TTS & local mic capture are permanently disabled in Skyfall Desktop:
  // Antigravity owns 100% of spoken voice and microphone input (zero audio contention).
  function flushAudioOut() {}

  // ---------- Multi-Monitor Change-Gated Capture + Private App Mask + Password Blackout ----------
  let captureStream = null;
  let captureVideo = null;
  let captureTimer = null;
  let activeSourceId = null;
  let prevLuma = null;
  let lastSentAt = 0;
  const captureCanvas = document.createElement("canvas");
  const captureCtx = captureCanvas.getContext("2d", { willReadFrequently: true });
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = 160;
  diffCanvas.height = 90;
  const diffCtx = diffCanvas.getContext("2d", { willReadFrequently: true });

  async function ensureScreenCapture(forceRestart = false) {
    const src = await window.skyfallBar.getDesktopSource();
    if (!src || !src.sourceId) return;
    displayInfo = src.display;
    if (!forceRestart && captureTimer && activeSourceId === src.sourceId) return;

    if (captureTimer) clearInterval(captureTimer);
    if (captureStream) captureStream.getTracks().forEach((t) => t.stop());
    activeSourceId = src.sourceId;

    try {
      try {
        captureStream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: "desktop",
              chromeMediaSourceId: src.sourceId,
              maxWidth: 1280,
              maxHeight: 1280,
              maxFrameRate: 4,
            },
          },
        });
      } catch (_legacyErr) {
        if (navigator.mediaDevices && typeof navigator.mediaDevices.getDisplayMedia === "function") {
          captureStream = await navigator.mediaDevices.getDisplayMedia({
            audio: false,
            video: {
              width: { max: 1280 },
              height: { max: 1280 },
              frameRate: { max: 4 },
            },
          });
        } else {
          throw _legacyErr;
        }
      }
      captureVideo = document.createElement("video");
      captureVideo.srcObject = captureStream;
      captureVideo.muted = true;
      await captureVideo.play();
      prevLuma = null;
      captureTimer = setInterval(() => captureTick(), 300);
    } catch (_err) {
      // Main process native Win32 GDI + WinRT screen capture remains active even if WebRTC stream is unavailable.
      activeSourceId = null;
    }
  }

  function computeLumaDiff() {
    diffCtx.drawImage(captureCanvas, 0, 0, 160, 90);
    const data = diffCtx.getImageData(0, 0, 160, 90).data;
    const luma = new Uint8Array(160 * 90);
    let diff = 0;
    for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
      const y = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      luma[i] = y;
      if (prevLuma) diff += Math.abs(y - prevLuma[i]);
    }
    const mad = prevLuma ? diff / luma.length : 255;
    prevLuma = luma;
    return mad;
  }

  function captureTick() {
    if (privacyShielded) return;
    if (!captureVideo || captureVideo.readyState < 2) return;
    const vw = captureVideo.videoWidth;
    const vh = captureVideo.videoHeight;
    if (!vw || !vh) return;
    const scale = Math.min(1, 1280 / Math.max(vw, vh));
    const cw = Math.max(2, Math.round(vw * scale));
    const ch = Math.max(2, Math.round(vh * scale));
    if (captureCanvas.width !== cw || captureCanvas.height !== ch) {
      captureCanvas.width = cw;
      captureCanvas.height = ch;
      prevLuma = null;
    }

    if (currentPrivateFrame && displayInfo) {
      captureCtx.fillStyle = "#000000";
      captureCtx.fillRect(0, 0, cw, ch);
      const px = Math.max(0, Math.floor(((currentPrivateFrame.x - displayInfo.originX) / Math.max(1, displayInfo.screenWidth)) * cw));
      const py = Math.max(0, Math.floor(((currentPrivateFrame.y - displayInfo.originY) / Math.max(1, displayInfo.screenHeight)) * ch));
      const pw = Math.min(cw - px, Math.ceil((currentPrivateFrame.w / Math.max(1, displayInfo.screenWidth)) * cw));
      const ph = Math.min(ch - py, Math.ceil((currentPrivateFrame.h / Math.max(1, displayInfo.screenHeight)) * ch));
      if (pw > 2 && ph > 2) {
        captureCtx.save();
        captureCtx.beginPath();
        captureCtx.rect(px, py, pw, ph);
        captureCtx.clip();
        captureCtx.drawImage(captureVideo, 0, 0, cw, ch);
        captureCtx.restore();
      }
    } else {
      captureCtx.drawImage(captureVideo, 0, 0, cw, ch);
    }

    // Fail-closed blackout of every Windows password box BEFORE encoding
    if (displayInfo && currentPasswordRects.length) {
      captureCtx.fillStyle = "#000000";
      for (const r of currentPasswordRects) {
        const bx = ((r.x - displayInfo.originX) / Math.max(1, displayInfo.screenWidth)) * cw;
        const by = ((r.y - displayInfo.originY) / Math.max(1, displayInfo.screenHeight)) * ch;
        const bw = (r.w / Math.max(1, displayInfo.screenWidth)) * cw;
        const bh = (r.h / Math.max(1, displayInfo.screenHeight)) * ch;
        captureCtx.fillRect(Math.floor(bx) - 2, Math.floor(by) - 2, Math.ceil(bw) + 4, Math.ceil(bh) + 4);
      }
    }

    const mad = computeLumaDiff();
    const now = Date.now();
    if (mad < 2.2 && now - lastSentAt < 2000) return;
    lastSentAt = now;

    captureCanvas.toBlob(
      async (blob) => {
        if (!blob) return;
        const buf = await blob.arrayBuffer();
        window.skyfallBar.sendCapturedFrame(buf, { width: cw, height: ch, changedRect: [] });
      },
      "image/jpeg",
      0.72
    );
  }

  // ---------- Zero-Mic-Contention: Voice Input Lives Exclusively in Antigravity ----------
  async function startMic() {
    const res = await window.skyfallBar.toggleLive(true);
    showReply(
      (res && res.message) ||
        "Voice runs natively in Antigravity — start a Voice Call there (Skyfall Desktop never captures your mic)."
    );
  }

  function stopMic() {
    micRecording = false;
    micBtn.classList.remove("active");
    waveCanvas.classList.add("hidden");
  }

  // ---------- Plan Pill & Subscription Cards ----------
  function refreshPlanPill(provider) {
    const p = String(provider || "fake:demo");
    const isDemo = !p || p.startsWith("fake:");
    const geminiPlan = getGeminiPlan();
    planLabelEl.textContent = friendlyPlanName(p);
    planPill.className = `status-pill plan ${isDemo ? "cta" : "connected"}`;
    if (isGeminiSubSpec(p) && geminiPlan && geminiPlan.signedIn && geminiPlan.planLabel) {
      planPill.title = `${geminiPlan.planLabel} — click to switch plan`;
    } else {
      planPill.title = "Choose or switch your connected AI subscription";
    }
    providerCustom.value = p;
    if ([...providerPreset.options].some((o) => o.value === p)) {
      providerPreset.value = p;
    } else {
      providerPreset.value = "custom";
    }
  }

  async function activatePlan(spec, friendlyName) {
    if (switchingPlan) return;
    switchingPlan = true;
    showReply(`Connecting to ${friendlyName || friendlyPlanName(spec)}…`);
    try {
      const res = await window.skyfallBar.useSubscription({ spec });
      if (res && res.ok) {
        brainConnected = true;
        settings = res.settings || { ...settings, provider: spec, dismissedWelcomeBanner: true };
        refreshPlanPill(settings.provider);
        renderWelcomeBanner();
        renderSubscriptionCards();
        const geminiPlan = getGeminiPlan();
        const suffix =
          isGeminiSubSpec(settings.provider) && geminiPlan && geminiPlan.backend === "agy"
            ? " via Antigravity"
            : "";
        showReply(`Connected to ${res.planLabel || friendlyName || friendlyPlanName(spec)}${suffix}. You're all set!`);
        userManuallyUnminimized = false;
        syncAutoMinimizeForAntigravity();
      } else {
        showReply(`Couldn't connect yet: ${(res && res.error) || "Please sign in first and click Refresh."}`);
      }
    } catch (err) {
      showReply(`Connection error: ${err.message || err}`);
    } finally {
      switchingPlan = false;
    }
  }

  function renderWelcomeBanner() {
    const isDemo = !settings.provider || String(settings.provider).startsWith("fake:");
    const signedInPlans = (subscriptions && subscriptions.plans ? subscriptions.plans : []).filter((p) => p.signedIn);
    if (!isDemo || settings.dismissedWelcomeBanner || !signedInPlans.length || drawerOpen) {
      welcomeBanner.classList.add("hidden");
      syncWindowSize();
      return;
    }
    welcomeActions.innerHTML = "";
    for (const plan of signedInPlans.slice(0, 3)) {
      const shortName = plan.id === "ollama" ? "Local AI" : plan.id === "copilot" ? "Copilot" : plan.name;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = plan.id === signedInPlans[0].id ? "primary-btn" : "secondary-btn";
      btn.textContent = `Use ${shortName}`;
      btn.addEventListener("click", () => activatePlan(plan.defaultSpec, plan.name));
      welcomeActions.appendChild(btn);
    }
    welcomeBanner.classList.remove("hidden");
    syncWindowSize();
  }

  welcomeDismiss.addEventListener("click", async () => {
    settings = await window.skyfallBar.updateSettings({ dismissedWelcomeBanner: true });
    welcomeBanner.classList.add("hidden");
    syncWindowSize();
  });

  function createPlanIconSvg(planId, accent) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", "12");
    svg.setAttribute("height", "12");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    const color = accent || "#8ab4f8";
    const addPath = (d, attrs = {}) => {
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
      svg.appendChild(p);
    };
    if (planId === "gemini") {
      addPath("M12 2C12.8 7.5 16.5 11.2 22 12C16.5 12.8 12.8 16.5 12 22C11.2 16.5 7.5 12.8 2 12C7.5 11.2 11.2 7.5 12 2Z", { fill: color });
    } else if (planId === "claude") {
      addPath("M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1", { stroke: color, "stroke-width": "2.4", "stroke-linecap": "round" });
    } else if (planId === "chatgpt") {
      addPath("M12 3a5 5 0 0 1 4.3 2.5A5 5 0 0 1 19 14a5 5 0 0 1-4.3 7A5 5 0 0 1 7.7 18.5 5 5 0 0 1 5 10a5 5 0 0 1 7-7Z", { stroke: color, "stroke-width": "2.2", "stroke-linejoin": "round" });
    } else if (planId === "copilot") {
      addPath("M4 11a8 8 0 0 1 16 0v5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-5Zm5 2v2m6-2v2", { stroke: color, "stroke-width": "2.1", "stroke-linecap": "round", "stroke-linejoin": "round" });
    } else {
      addPath("M4 6h16v10H4V6Zm4 14h8M12 16v4", { stroke: color, "stroke-width": "2.1", "stroke-linecap": "round", "stroke-linejoin": "round" });
    }
    return svg;
  }

  function renderSubscriptionCards() {
    planGrid.innerHTML = "";
    const plans = (subscriptions && subscriptions.plans) || [];
    if (!plans.length) {
      planGrid.innerHTML = `<div class="empty-note">Checking installed AI subscriptions…</div>`;
      return;
    }
    const activeProvider = String(settings.provider || "fake:demo");
    const firstSignedIn = plans.find((p) => p.signedIn);

    for (const plan of plans) {
      const isPlanActive =
        activeProvider.toLowerCase().startsWith(plan.vendorPrefix) ||
        (plan.id === "gemini" && isGeminiSubSpec(activeProvider));
      const card = document.createElement("div");
      card.className = `plan-card${isPlanActive ? " active" : ""}${plan.fullWidth ? " full-width" : ""}`;

      // Top header: Vector brand icon + Name + Tier + Status badge
      const top = document.createElement("div");
      top.className = "plan-card-top";

      const nameWrap = document.createElement("div");
      nameWrap.className = "plan-name-wrap";
      const nameEl = document.createElement("div");
      nameEl.className = "plan-name";
      const iconBox = document.createElement("span");
      iconBox.className = "plan-icon";
      iconBox.appendChild(createPlanIconSvg(plan.id, plan.accent));
      nameEl.appendChild(iconBox);
      nameEl.appendChild(document.createTextNode(plan.name));

      const tierEl = document.createElement("div");
      tierEl.className = isPlanActive && plan.signedIn && plan.planLabel ? "plan-conn-status" : "plan-tier";
      tierEl.textContent = isPlanActive && plan.signedIn && plan.planLabel ? plan.planLabel : plan.badge;
      nameWrap.appendChild(nameEl);
      nameWrap.appendChild(tierEl);

      const statusBadge = document.createElement("span");
      if (isPlanActive) {
        statusBadge.className = "mini-pill active-pill";
        statusBadge.textContent = "Active";
      } else if (plan.signedIn) {
        statusBadge.className = "mini-pill ok";
        statusBadge.textContent = plan.planLabel || "Ready";
      } else if (plan.installed) {
        statusBadge.className = "mini-pill warn";
        statusBadge.textContent = "Sign in";
      } else {
        statusBadge.className = plan.id === "gemini" ? "mini-pill warn" : "mini-pill muted";
        statusBadge.textContent = plan.id === "ollama" ? "Offline" : plan.planLabel || "Not installed";
      }

      top.appendChild(nameWrap);
      top.appendChild(statusBadge);
      card.appendChild(top);

      // Friendly 1-line description
      const desc = document.createElement("div");
      desc.className = "plan-desc";
      desc.textContent = plan.tagline;
      card.appendChild(desc);

      // Controls: Model/speed selector + calm Antigravity CTA button
      const controls = document.createElement("div");
      controls.className = "plan-card-controls";

      const sel = document.createElement("select");
      sel.className = "plan-select";
      const activeGeminiKey = plan.id === "gemini" ? normalizeGeminiModelKey(activeProvider, plan.backend) : "";
      for (const m of plan.models || []) {
        const opt = document.createElement("option");
        opt.value = m.spec;
        opt.textContent = m.label;
        const optMatchesActive =
          isPlanActive &&
          (m.spec.toLowerCase() === activeProvider.toLowerCase() ||
            (plan.id === "gemini" &&
              activeGeminiKey &&
              normalizeGeminiModelKey(m.spec, plan.backend) === activeGeminiKey));
        if (optMatchesActive) {
          opt.selected = true;
        }
        sel.appendChild(opt);
      }
      controls.appendChild(sel);

      const btnRow = document.createElement("div");
      btnRow.className = "plan-btn-row";
      const actionBtn = document.createElement("button");
      actionBtn.type = "button";

      const syncActionBtn = () => {
        const chosenSpec = sel.value || plan.defaultSpec;
        const exactActive =
          chosenSpec.toLowerCase() === activeProvider.toLowerCase() ||
          (plan.id === "gemini" &&
            Boolean(activeGeminiKey) &&
            normalizeGeminiModelKey(chosenSpec, plan.backend) === activeGeminiKey);
        const shortLabel = plan.id === "ollama" ? "Local AI" : plan.id === "gemini" ? "Google Gemini" : plan.name;
        const isPrimaryFocus =
          (isPlanActive && !exactActive) ||
          (!activeProvider.includes("-sub:") && !activeProvider.startsWith("chatgpt:") && !isGeminiSubSpec(activeProvider) && firstSignedIn && plan.id === firstSignedIn.id) ||
          (plan.id === "gemini" && !plan.signedIn);

        if (plan.signedIn) {
          if (exactActive) {
            actionBtn.className = brainConnected ? "secondary-btn" : "primary-btn";
            actionBtn.textContent = brainConnected ? "Reconnect" : `Reconnect ${shortLabel}`;
            actionBtn.disabled = false;
          } else {
            actionBtn.className = isPrimaryFocus ? "primary-btn" : "secondary-btn";
            actionBtn.textContent = isPlanActive ? "Switch Model" : `Use ${shortLabel}`;
            actionBtn.disabled = false;
          }
        } else if (plan.installed) {
          actionBtn.className = isPrimaryFocus ? "primary-btn" : "secondary-btn";
          actionBtn.textContent =
            plan.id === "gemini" && plan.backend === "agy"
              ? "Sign In via Antigravity"
              : plan.id === "gemini"
                ? "Sign In with Google"
                : `Sign In with ${shortLabel}`;
          actionBtn.disabled = false;
        } else {
          actionBtn.className = plan.id === "gemini" ? "primary-btn" : "secondary-btn";
          actionBtn.textContent =
            plan.id === "ollama"
              ? "Get Ollama (Free)"
              : plan.id === "gemini"
                ? "Install & Sign In with Google"
                : `Get ${shortLabel}`;
          actionBtn.disabled = false;
        }
      };

      sel.addEventListener("change", syncActionBtn);
      syncActionBtn();

      actionBtn.addEventListener("click", async () => {
        if (plan.signedIn) {
          await activatePlan(sel.value || plan.defaultSpec, plan.name);
        } else {
          const r = await window.skyfallBar.signInSubscription(plan.id);
          if (r && r.action === "already_signed_in") {
            if (r.settings) settings = r.settings;
            if (r.subscriptions) subscriptions = r.subscriptions;
            brainConnected = Boolean(r.connected);
            refreshPlanPill(settings.provider);
            renderSubscriptionCards();
            renderWelcomeBanner();
            showReply(
              r.ok
                ? `Connected to ${plan.name} via Antigravity. You're all set!`
                : `Detected Antigravity sign-in, but couldn't connect yet: ${r.error || "please retry"}`
            );
          } else if (r && r.action === "launched_setup") {
            showReply(`Installing ${plan.name} and launching Google Sign-In. Once signed in, click Refresh.`);
          } else if (r && r.action === "launched_login") {
            showReply(
              r.backend === "agy"
                ? "Opened Antigravity sign-in window. Complete Google login, then click Refresh."
                : `Opened ${plan.name} sign-in. Complete login in that window, then click Refresh.`
            );
          } else {
            showReply(`Opened ${plan.name} download page in your browser. Once installed & signed in, click Refresh.`);
          }
        }
      });

      btnRow.appendChild(actionBtn);
      controls.appendChild(btnRow);
      card.appendChild(controls);
      planGrid.appendChild(card);
    }
    syncWindowSize();
  }

  async function refreshSubscriptions() {
    refreshSubsBtn.textContent = "Checking…";
    try {
      const res = await window.skyfallBar.detectSubscriptions();
      subscriptions = res;
      if (res && res.configuredKeys) refreshKeyStatus(res.configuredKeys);
      refreshPlanPill(settings.provider);
      renderSubscriptionCards();
      renderWelcomeBanner();
    } finally {
      refreshSubsBtn.textContent = "Refresh";
    }
  }

  // ---------- Render Activity, Shortcuts, Browser Helper ----------
  function renderMetrics(m) {
    if (!m) return;
    mZero.textContent = `${m.zeroTokenPct}%`;
    mP50.textContent = `${m.p50Ms} ms`;
    mSaved.textContent = `$${m.savedUsd.toFixed(2)}`;
    mTime.textContent = `${m.savedSeconds} s`;
    chipSpeed.textContent = m.total > 0 ? `${m.zeroTokenPct}% Instant · ${m.p50Ms} ms` : "Instant · Ready";

    timelineList.innerHTML = "";
    if (!m.timeline || !m.timeline.length) {
      timelineList.innerHTML = `<div class="empty-note">Your recent actions will appear here. Try clicking "Quick Tour" or "Label Screen".</div>`;
      return;
    }
    for (const item of m.timeline) {
      const row = document.createElement("div");
      row.className = "list-item";

      const left = document.createElement("div");
      const topLine = document.createElement("div");
      const tag = document.createElement("span");
      tag.className = "lane-tag";
      tag.textContent = LANE_FRIENDLY[item.lane] || item.lane;
      const actSpan = document.createElement("span");
      actSpan.className = "list-item-title";
      actSpan.textContent = item.action;
      topLine.appendChild(tag);
      topLine.appendChild(actSpan);

      const sub = document.createElement("div");
      sub.className = "meta";
      sub.textContent = item.detail || (item.ok ? "Completed" : "Stopped");
      left.appendChild(topLine);
      left.appendChild(sub);

      const right = document.createElement("div");
      right.className = "meta";
      right.textContent = `${item.elapsedMs} ms · ${item.at}`;

      row.appendChild(left);
      row.appendChild(right);
      timelineList.appendChild(row);
    }
  }

  function renderWorkflows(list) {
    wfList.innerHTML = "";
    const items = list || [];
    if (!items.length) {
      wfList.innerHTML = `<div class="empty-note">No shortcuts yet — enter a name above and click Record Steps.</div>`;
      return;
    }
    for (const wf of items) {
      const row = document.createElement("div");
      row.className = "list-item";

      const left = document.createElement("div");
      const title = document.createElement("div");
      title.className = "list-item-title";
      title.textContent = wf.name;
      const meta = document.createElement("div");
      meta.className = "meta";
      meta.textContent = wf.description || wf.steps.join(" → ");
      left.appendChild(title);
      left.appendChild(meta);

      const btns = document.createElement("div");
      btns.style.display = "flex";
      btns.style.gap = "5px";

      const runBtn = document.createElement("button");
      runBtn.type = "button";
      runBtn.className = "mini-btn";
      runBtn.textContent = "Run";
      runBtn.addEventListener("click", () => {
        if (wf.steps.some((s) => s.includes("{{"))) {
          promptInput.value = `run ${wf.name} `;
          promptInput.focus();
        } else {
          window.skyfallBar.sendText(`run ${wf.name}`);
        }
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mini-btn danger";
      delBtn.textContent = "×";
      delBtn.title = "Delete shortcut";
      delBtn.addEventListener("click", async () => {
        const res = await window.skyfallBar.deleteWorkflow(wf.name);
        renderWorkflows(res.workflows);
      });

      btns.appendChild(runBtn);
      btns.appendChild(delBtn);
      row.appendChild(left);
      row.appendChild(btns);
      wfList.appendChild(row);
    }
  }

  function renderBrowserTabs(res) {
    cdpList.innerHTML = "";
    if (!res || !res.ok || !res.tabs.length) {
      browserStatus.textContent = "Not connected";
      browserStatus.className = "mini-pill muted";
      chipBrowser.textContent = "Browser Helper";
      return;
    }
    browserStatus.textContent = `${res.tabs.length} tab${res.tabs.length === 1 ? "" : "s"} ready`;
    browserStatus.className = "mini-pill ok";
    chipBrowser.textContent = `Browser (${res.tabs.length})`;
    for (const tab of res.tabs.slice(0, 6)) {
      const row = document.createElement("div");
      row.className = "list-item";
      const left = document.createElement("div");
      left.style.minWidth = "0";
      const t = document.createElement("div");
      t.className = "list-item-title";
      t.textContent = tab.title || tab.url;
      const u = document.createElement("div");
      u.className = "meta";
      u.textContent = tab.url.slice(0, 64);
      left.appendChild(t);
      left.appendChild(u);
      row.appendChild(left);
      cdpList.appendChild(row);
    }
    syncWindowSize();
  }

  function refreshKeyStatus(configured) {
    const names = Object.entries(configured || {}).filter(([, ok]) => ok).map(([k]) => k);
    keyStatus.textContent = names.length
      ? `Saved encrypted keys: ${names.join(", ")}`
      : "No API keys saved — your subscriptions above work without any API keys.";
  }

  function setActiveModeUI(mode) {
    modeBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
  }

  function openTab(tabName) {
    drawerOpen = true;
    commandCenter.classList.remove("hidden");
    quickRow.classList.add("hidden");
    welcomeBanner.classList.add("hidden");
    centerBtn.classList.add("active");
    tabBtns.forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
    tabPanels.forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== tabName));
    if (tabName === "ai" && !subscriptions) refreshSubscriptions();
    syncWindowSize();
  }

  function closeDrawer() {
    drawerOpen = false;
    commandCenter.classList.add("hidden");
    quickRow.classList.remove("hidden");
    centerBtn.classList.remove("active");
    renderWelcomeBanner();
    syncWindowSize();
  }

  // ---------- Event Wiring ----------
  tabBtns.forEach((b) => b.addEventListener("click", () => openTab(b.dataset.tab)));

  centerBtn.addEventListener("click", () => {
    if (drawerOpen) closeDrawer();
    else openTab("ai");
  });

  planPill.addEventListener("click", () => {
    if (drawerOpen && document.querySelector('.tab-btn[data-tab="ai"].active')) closeDrawer();
    else openTab("ai");
  });

  shieldPill.addEventListener("click", () => openTab("settings"));
  chipTour.addEventListener("click", () => window.skyfallBar.runShowcaseDemo());
  chipActivity.addEventListener("click", () => openTab("activity"));
  chipBrowser.addEventListener("click", async () => {
    openTab("settings");
    renderBrowserTabs(await window.skyfallBar.discoverCdp());
  });
  chipNumbers.addEventListener("click", async () => {
    const res = await window.skyfallBar.showNumbers();
    chipNumbers.classList.toggle("active", Boolean(res && res.visible));
    if (res && res.visible) showReply(`Labeled ${res.count} buttons on screen. Type "click 3" or press Esc to hide.`);
  });

  async function submitPrompt() {
    const text = promptInput.value.trim();
    if (!text) return;
    promptInput.value = "";
    const res = await window.skyfallBar.sendText(text);
    if (res && !res.ok && res.error) showReply(res.error);
  }

  sendBtn.addEventListener("click", submitPrompt);

  promptInput.addEventListener("keydown", async (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      await submitPrompt();
    } else if (ev.key === "Escape") {
      flushAudioOut();
      window.skyfallBar.hideBar();
    }
  });

  micBtn.addEventListener("click", () => {
    startMic();
  });

  liveBtn.addEventListener("click", async () => {
    const res = await window.skyfallBar.toggleLive(true);
    liveOn = false;
    liveBtn.classList.remove("active");
    setShellState("idle");
    showReply((res && res.message) || "Voice calls run natively in Antigravity.");
  });

  stopBtn.addEventListener("click", () => {
    flushAudioOut();
    stopMic({ sendEnd: false });
    liveOn = false;
    liveBtn.classList.remove("active");
    chipNumbers.classList.remove("active");
    setShellState("idle");
    window.skyfallBar.stop();
  });

  modeBtns.forEach((btn) => {
    btn.addEventListener("click", async () => {
      const m = btn.dataset.mode;
      const res = await window.skyfallBar.setMode(m);
      if (!res || !res.ok) {
        showReply((res && res.error) || `Couldn't switch mode.`);
        if (m === "drive") openTab("settings");
        return;
      }
      setActiveModeUI(m);
    });
  });

  refreshSubsBtn.addEventListener("click", refreshSubscriptions);

  wfRecordBtn.addEventListener("click", async () => {
    const res = await window.skyfallBar.toggleRecording(wfName.value.trim() || undefined);
    isRecordingWorkflow = Boolean(res.recording);
    wfRecordBtn.textContent = isRecordingWorkflow ? "Stop & Save" : "Record Steps";
    renderWorkflows(res.workflows);
    if (res.saved) {
      wfName.value = "";
      showReply(`Saved shortcut "${res.saved.name}" (${res.saved.steps.length} steps). Type "run ${res.saved.name}" anytime.`);
    }
  });

  cdpScanBtn.addEventListener("click", async () => renderBrowserTabs(await window.skyfallBar.discoverCdp()));
  cdpLaunchChrome.addEventListener("click", async () => {
    const r = await window.skyfallBar.launchCdpBrowser("chrome");
    showReply(r.ok ? "Opened Connected Chrome! Click 'Check Tabs' in a moment." : r.error);
  });
  cdpLaunchEdge.addEventListener("click", async () => {
    const r = await window.skyfallBar.launchCdpBrowser("edge");
    showReply(r.ok ? "Opened Connected Edge! Click 'Check Tabs' in a moment." : r.error);
  });

  providerPreset.addEventListener("change", () => {
    if (providerPreset.value !== "custom") providerCustom.value = providerPreset.value;
  });

  keySaveBtn.addEventListener("click", async () => {
    try {
      const configured = await window.skyfallBar.setApiKey(keyProvider.value, keyValue.value);
      keyValue.value = "";
      refreshKeyStatus(configured);
      showReply(`Saved your ${keyProvider.value} key securely on this PC.`);
    } catch (err) {
      showReply(`Couldn't save key: ${err.message || err}`);
    }
  });

  applyReconnectBtn.addEventListener("click", async () => {
    const chosen = providerCustom.value.trim() || providerPreset.value;
    const res = await window.skyfallBar.useSubscription({
      spec: chosen,
      decider: deciderSelect.value,
      stt: sttSelect.value,
    });
    if (res && res.ok) {
      brainConnected = true;
      settings = res.settings || settings;
      refreshPlanPill(settings.provider);
      renderSubscriptionCards();
      renderWelcomeBanner();
      showReply(`Connected to ${res.planLabel || chosen}.`);
    } else {
      showReply(`Couldn't connect: ${(res && res.error) || "Check your model or API key."}`);
    }
  });

  async function refreshOpenWindowsList() {
    const res = await window.skyfallBar.listWindows();
    privateAppSelect.innerHTML = `<option value="">All apps (passwords hidden)</option>`;
    if (res && res.ok && Array.isArray(res.windows)) {
      for (const w of res.windows) {
        const opt = document.createElement("option");
        opt.value = JSON.stringify({ pid: w.pid, appName: w.appName });
        opt.textContent = `${w.appName} — ${w.title.slice(0, 36)}`;
        if (settings.captureMode === "app" && settings.targetApp && settings.targetApp.pid === w.pid) {
          opt.selected = true;
        }
        privateAppSelect.appendChild(opt);
      }
    }
  }
  refreshWinBtn.addEventListener("click", refreshOpenWindowsList);

  // Instant auto-save for Privacy & Settings toggles & dropdowns
  async function autoSavePrivacySettings(restartCapture = false) {
    let targetApp = null;
    let captureMode = "screen";
    if (privateAppSelect.value) {
      try {
        targetApp = JSON.parse(privateAppSelect.value);
        captureMode = "app";
      } catch {}
    }
    settings = await window.skyfallBar.updateSettings({
      displayTarget: displaySelect.value,
      captureMode,
      targetApp,
      privacyShield: chkShield.checked,
      confirmations: chkConfirm.checked,
      shellLaneEnabled: chkShell.checked,
      driveConsent: chkDrive.checked,
      speakReplies: false,
      voiceName: voiceSelect ? voiceSelect.value : "Kore",
    });
    if (restartCapture) await ensureScreenCapture(true);
  }

  displaySelect.addEventListener("change", () => autoSavePrivacySettings(true));
  privateAppSelect.addEventListener("change", () => autoSavePrivacySettings(true));
  if (voiceSelect) voiceSelect.addEventListener("change", () => autoSavePrivacySettings(false));
  [chkShield, chkConfirm, chkShell, chkDrive, chkSpeak].forEach((el) => {
    el.addEventListener("change", () => autoSavePrivacySettings(false));
  });

  // ---------- Main-Process Events ----------
  window.skyfallBar.onEvent((ev) => {
    if (!ev) return;
    if (ev.type === "brain.connected") {
      brainConnected = true;
      if (ev.settings) settings = ev.settings;
      else if (ev.info && ev.info.provider) settings = { ...settings, provider: ev.info.provider };
      statusDot.className = "dot online";
      setShellState("idle");
      refreshPlanPill(ev.info?.provider || settings.provider);
      renderSubscriptionCards();
      renderWelcomeBanner();
      syncAutoMinimizeForAntigravity();
      ensureScreenCapture();
    } else if (ev.type === "brain.disconnected") {
      brainConnected = false;
      statusDot.className = "dot offline";
      renderSubscriptionCards();
    } else if (ev.type === "subscriptions.update") {
      subscriptions = ev.subscriptions;
      if (ev.settings) settings = ev.settings;
      refreshPlanPill(settings.provider);
      renderSubscriptionCards();
      renderWelcomeBanner();
      syncAutoMinimizeForAntigravity();
    } else if (ev.type === "label") {
      const low = String(ev.label || "").toLowerCase();
      const busy = low.includes("work") || low.includes("think");
      statusDot.className = busy ? "dot working" : "dot online";
      setShellState(busy ? "working" : liveOn ? "live" : "idle");
    } else if (ev.type === "say") {
      showReply(ev.text);
    } else if (ev.type === "error") {
      statusDot.className = "dot error";
      setShellState("error");
      showReply(ev.message || "Something went wrong — check Your AI plan.");
    } else if (ev.type === "stopped") {
      flushAudioOut();
      stopMic({ sendEnd: false });
      liveOn = false;
      liveBtn.classList.remove("active");
      chipNumbers.classList.remove("active");
      setShellState("idle");
      showReply("Stopped all actions.");
    } else if (ev.type === "single_escape") {
      flushAudioOut();
      chipNumbers.classList.remove("active");
    } else if (ev.type === "metrics.update") {
      renderMetrics(ev.metrics);
    } else if (ev.type === "uia.update") {
      currentPasswordRects = Array.isArray(ev.passwordRects) ? ev.passwordRects : [];
      currentPrivateFrame = ev.privateFrame || null;
      privacyShielded = Boolean(ev.shield && ev.shield.shielded);
      if (privacyShielded) {
        shieldLabel.textContent = "Paused for Privacy";
        shieldPill.className = "status-pill shield warn";
        setShellState("shield");
      } else if (currentPasswordRects.length) {
        shieldLabel.textContent = "Passwords Hidden";
        shieldPill.className = "status-pill shield warn";
      } else {
        shieldLabel.textContent = currentPrivateFrame ? "1-App Lock" : "Protected";
        shieldPill.className = "status-pill shield";
      }
      if (ev.activeDisplay && displayInfo && ev.activeDisplay.id !== displayInfo.id) {
        ensureScreenCapture(true);
      }
    } else if (ev.type === "live.state") {
      liveOn = Boolean(ev.on);
      liveBtn.classList.toggle("active", liveOn);
      statusDot.className = liveOn ? "dot live" : "dot online";
      setShellState(liveOn ? "live" : "idle");
      if (!liveOn) stopMic({ sendEnd: false });
      if (ev.error) {
        const msg = /GEMINI_API_KEY|API key/i.test(ev.error)
          ? "Live full-duplex voice needs a Gemini API key under Your AI → Advanced (your regular Gemini, Claude & ChatGPT subscriptions work directly from the prompt bar)."
          : `Live voice paused: ${ev.error}`;
        showReply(msg);
      }
    } else if (ev.type === "live.transcript" && ev.text) {
      showReply(`${ev.role === "user" ? "You" : "Skyfall"}: ${ev.text}`);
    } else if (ev.type === "live.activity" && ev.interrupted) {
      flushAudioOut();
    }
  });

  // ---------- Initial Hydration ----------
  (async () => {
    const state = await window.skyfallBar.getState();
    settings = state.settings || {};
    subscriptions = state.subscriptions || null;
    displayInfo = state.activeDisplay || null;
    setActiveModeUI(state.mode || "background");

    displaySelect.innerHTML = `<option value="auto">Follow my active window</option>`;
    for (const d of state.displays || []) {
      const opt = document.createElement("option");
      opt.value = String(d.id);
      opt.textContent = `${d.label} (${d.screenWidth}×${d.screenHeight}${d.isPrimary ? " · Main" : ""})`;
      if (String(settings.displayTarget) === String(d.id)) opt.selected = true;
      displaySelect.appendChild(opt);
    }

    refreshPlanPill(settings.provider || "fake:demo");
    deciderSelect.value = settings.decider || "local";
    sttSelect.value = settings.stt || "off";
    chkShield.checked = settings.privacyShield !== false;
    chkConfirm.checked = settings.confirmations !== false;
    chkShell.checked = settings.shellLaneEnabled !== false;
    chkDrive.checked = Boolean(settings.driveConsent);
    chkSpeak.checked = false;
    chkSpeak.disabled = true;
    if (voiceSelect) voiceSelect.value = settings.voiceName || "Kore";

    refreshKeyStatus(settings.configuredKeys);
    renderMetrics(state.metrics);
    renderWorkflows(state.workflows);
    refreshOpenWindowsList();

    if (state.connected) {
      brainConnected = true;
      antigravityConnectedHint = Boolean(state.antigravityConnected);
      statusDot.className = "dot online";
      ensureScreenCapture();
    }

    renderBrowserTabs(await window.skyfallBar.discoverCdp());
    if (subscriptions) {
      renderSubscriptionCards();
      renderWelcomeBanner();
    } else {
      await refreshSubscriptions();
    }
    syncAutoMinimizeForAntigravity();
    syncWindowSize();
  })();
})();
