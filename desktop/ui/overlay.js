"use strict";

(() => {
  const edgeGlow = document.getElementById("edge-glow");
  const statusPill = document.getElementById("status-pill");
  const pillTitle = document.getElementById("pill-title");
  const pillSep = document.getElementById("pill-sep");
  const pillDetail = document.getElementById("pill-detail");
  const pillProgress = document.getElementById("pill-progress");
  const pillProgressFill = document.getElementById("pill-progress-fill");
  const targetTrackBox = document.getElementById("target-track-box");
  const targetTrackLabel = document.getElementById("target-track-label");
  const receiptToast = document.getElementById("receipt-toast");
  const receiptText = document.getElementById("receipt-text");

  const spotlightSvg = document.getElementById("spotlight-svg");
  const trailSvg = document.getElementById("trail-svg");
  const svg = document.getElementById("ink-svg");
  const badgesLayer = document.getElementById("badges-layer");
  const cardsLayer = document.getElementById("cards-layer");
  const cursorWrap = document.getElementById("cursor-wrap");
  const cursorBody = document.getElementById("cursor-body");
  const cursorAura = document.getElementById("cursor-aura");
  const cursorGlyph = document.getElementById("cursor-glyph");
  const gradStop1 = document.getElementById("grad-stop-1");
  const gradStop2 = document.getElementById("grad-stop-2");
  const gradStop3 = document.getElementById("grad-stop-3");
  const cursorRing = document.getElementById("cursor-ring");
  const cursorRing2 = document.getElementById("cursor-ring-2");
  const cursorTag = document.getElementById("cursor-tag");

  const visualConfig = {
    edgeGlow: true,
    statusPill: true,
    cursorSpeed: "fast", // "fast" | "deliberate"
  };

  const COLOR_MAP = {
    red: "#F87171",
    orange: "#FB923C",
    yellow: "#FACC15",
    green: "#4ADE80",
    mint: "#34D399",
    teal: "#2DD4BF",
    cyan: "#38BDF8",
    blue: "#60A5FA",
    indigo: "#818CF8",
    purple: "#C084FC",
    pink: "#F472B6",
    brown: "#D97706",
    gray: "#94A3B8",
    white: "#F8FAFC",
    black: "#0F172A",
  };

  const STATE_WORD = {
    listening: "Skyfall · Listening",
    thinking: "Skyfall · Thinking",
    working: "Skyfall · Acting",
    acting: "Skyfall · Acting",
    guide: "Skyfall · Guide",
    paused: "Skyfall · Paused",
    waiting: "Skyfall · Waiting",
    done: "Skyfall · Done",
    error: "Skyfall · Attention",
    cancelled: "Skyfall · Cancelled",
    override: "You have control",
  };

  function resolveColor(c, fallback = "#8AB4F8") {
    if (!c) return fallback;
    return COLOR_MAP[String(c).toLowerCase()] || c;
  }

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  function applyVisualConfig(cfg = {}) {
    if (typeof cfg.edgeGlow === "boolean") visualConfig.edgeGlow = cfg.edgeGlow;
    if (typeof cfg.statusPill === "boolean") visualConfig.statusPill = cfg.statusPill;
    if (cfg.cursorSpeed === "fast" || cfg.cursorSpeed === "deliberate") {
      visualConfig.cursorSpeed = cfg.cursorSpeed;
    }
    edgeGlow.classList.toggle("disabled", !visualConfig.edgeGlow);
    statusPill.classList.toggle("disabled", !visualConfig.statusPill);
  }

  // ---------- Ambient Screen-Edge Glow & Top-Center Skyfall Pill ----------
  let ambientFadeTimer = null;
  const GLOW_STATES = ["state-listening", "state-thinking", "state-working", "state-guide", "state-paused", "state-waiting", "state-done", "state-error"];

  function setAmbient({ state = "idle", label = "", detail = "", ttlMs } = {}) {
    clearTimeout(ambientFadeTimer);
    const norm = state === "acting" ? "working" : String(state || "idle").toLowerCase();

    for (const cls of GLOW_STATES) {
      edgeGlow.classList.remove(cls);
      statusPill.classList.remove(cls);
    }

    if (norm === "idle" || norm === "clear" || norm === "off") {
      edgeGlow.classList.remove("active");
      statusPill.classList.remove("visible");
      return;
    }

    const mappedGlow = norm === "override" ? "state-paused" : `state-${norm}`;
    if (visualConfig.edgeGlow && norm !== "override") {
      edgeGlow.classList.remove("disabled");
      edgeGlow.classList.add("active", mappedGlow);
    } else if (norm === "override") {
      edgeGlow.classList.remove("active");
    }

    const titleText = label || STATE_WORD[norm] || "Skyfall";
    pillTitle.textContent = titleText.slice(0, 40);
    const cleanDetail = String(detail || "").replace(/\s+/g, " ").trim();
    if (cleanDetail && cleanDetail.toLowerCase() !== titleText.toLowerCase()) {
      pillDetail.textContent = cleanDetail.slice(0, 64);
      pillDetail.style.display = "inline";
      pillSep.style.display = "inline-block";
    } else {
      pillDetail.style.display = "none";
      pillSep.style.display = "none";
    }

    if (visualConfig.statusPill) {
      statusPill.classList.remove("disabled");
      statusPill.classList.add("visible", mappedGlow);
    }

    const autoTtl =
      typeof ttlMs === "number"
        ? ttlMs
        : norm === "done"
          ? 2100
          : norm === "override"
            ? 1700
            : norm === "error" || norm === "paused"
              ? 3200
              : norm === "working" || norm === "thinking" || norm === "guide"
                ? 8500
                : 0;

    if (autoTtl > 0) {
      ambientFadeTimer = setTimeout(() => {
        edgeGlow.classList.remove("active");
        statusPill.classList.remove("visible");
      }, autoTtl);
    }
  }

  // ---------- 60 Hz Spring-Damped Skyfall Cursor + Smooth Comet Trail ----------
  let curX = window.innerWidth / 2;
  let curY = window.innerHeight / 2;
  let velX = 0;
  let velY = 0;
  let targetX = curX;
  let targetY = curY;
  let cursorVisible = false;
  let hideTimer = null;
  const trailPoints = [];

  const trailDefs = svgEl("defs");
  const trailGrad = svgEl("linearGradient", { id: "trailGrad", x1: "0%", y1: "0%", x2: "100%", y2: "0%" });
  const trailStopStart = svgEl("stop", { offset: "0%", "stop-color": "#8AB4F8", "stop-opacity": "0" });
  const trailStopEnd = svgEl("stop", { offset: "100%", "stop-color": "#93C5FD", "stop-opacity": "0.55" });
  trailGrad.appendChild(trailStopStart);
  trailGrad.appendChild(trailStopEnd);
  trailDefs.appendChild(trailGrad);
  trailSvg.appendChild(trailDefs);

  const trailPath = svgEl("path", {
    d: "",
    fill: "none",
    stroke: "url(#trailGrad)",
    "stroke-width": "3.2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  trailSvg.appendChild(trailPath);

  function buildSmoothTrail(pts) {
    if (pts.length < 2) return "";
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i].x + pts[i + 1].x) / 2;
      const my = (pts[i].y + pts[i + 1].y) / 2;
      d += ` Q ${pts[i].x.toFixed(1)} ${pts[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
    }
    const last = pts[pts.length - 1];
    d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    return d;
  }

  let rafId = null;

  function ensureCursorLoop() {
    if (rafId === null) {
      rafId = requestAnimationFrame(tickCursor);
    }
  }

  function tickCursor() {
    rafId = null;
    const isDeliberate = visualConfig.cursorSpeed === "deliberate";
    const damping = isDeliberate ? 0.72 : 0.56;
    const stiffness = isDeliberate ? 0.16 : 0.34;

    const dx = targetX - curX;
    const dy = targetY - curY;
    velX = velX * damping + dx * stiffness;
    velY = velY * damping + dy * stiffness;
    curX += velX;
    curY += velY;
    cursorWrap.style.transform = `translate3d(${curX.toFixed(1)}px, ${curY.toFixed(1)}px, 0)`;

    // Subtle velocity bank tilt for natural cursor physics
    const maxTilt = isDeliberate ? 14 : 9;
    const tilt = Math.max(-maxTilt, Math.min(maxTilt, velX * 0.45));
    if (!cursorWrap.classList.contains("human-override")) {
      cursorBody.style.transform = Math.abs(tilt) > 0.3 ? `rotate(${tilt.toFixed(1)}deg)` : "rotate(0deg)";
    }

    const speed = Math.hypot(velX, velY);
    const dist = Math.hypot(dx, dy);
    const maxTrail = isDeliberate ? 14 : 10;
    if (cursorVisible && speed > 1.1) {
      trailPoints.push({ x: curX + 5, y: curY + 5 });
      if (trailPoints.length > maxTrail) trailPoints.shift();
    } else if (trailPoints.length > 0) {
      trailPoints.shift();
    }
    if (trailPoints.length >= 2) {
      const first = trailPoints[0];
      const last = trailPoints[trailPoints.length - 1];
      trailGrad.setAttribute("x1", `${first.x.toFixed(0)}`);
      trailGrad.setAttribute("y1", `${first.y.toFixed(0)}`);
      trailGrad.setAttribute("x2", `${last.x.toFixed(0)}`);
      trailGrad.setAttribute("y2", `${last.y.toFixed(0)}`);
      trailGrad.setAttribute("gradientUnits", "userSpaceOnUse");
      trailPath.setAttribute("d", buildSmoothTrail(trailPoints));
    } else {
      trailPath.setAttribute("d", "");
    }

    // Zero-idle-GPU discipline: run 60 Hz RAF strictly while moving or fading trail, sleep at 0% GPU once settled!
    if (dist > 0.45 || speed > 0.35 || trailPoints.length > 0) {
      rafId = requestAnimationFrame(tickCursor);
    } else {
      velX = 0;
      velY = 0;
      curX = targetX;
      curY = targetY;
      cursorWrap.style.transform = `translate3d(${curX.toFixed(1)}px, ${curY.toFixed(1)}px, 0)`;
      cursorBody.style.transform = "rotate(0deg)";
    }
  }

  function renderCursorGlyph(state) {
    cursorGlyph.innerHTML = "";
    if (state === "done") {
      cursorGlyph.style.display = "block";
      cursorGlyph.appendChild(svgEl("circle", { cx: 14, cy: 14, r: 4.5, fill: "rgba(16, 185, 129, 0.95)" }));
      cursorGlyph.appendChild(
        svgEl("path", {
          d: "M12 14.1L13.5 15.6L16.3 12.6",
          stroke: "#FFFFFF",
          "stroke-width": "1.6",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          fill: "none",
        })
      );
    } else if (state === "paused" || state === "waiting") {
      cursorGlyph.style.display = "block";
      cursorGlyph.appendChild(svgEl("rect", { x: 11.4, y: 11.2, width: 1.9, height: 5.6, rx: 0.8, fill: "#FFFFFF" }));
      cursorGlyph.appendChild(svgEl("rect", { x: 14.7, y: 11.2, width: 1.9, height: 5.6, rx: 0.8, fill: "#FFFFFF" }));
    } else if (state === "error") {
      cursorGlyph.style.display = "block";
      cursorGlyph.appendChild(svgEl("rect", { x: 13.1, y: 10.6, width: 1.8, height: 4.1, rx: 0.8, fill: "#FFFFFF" }));
      cursorGlyph.appendChild(svgEl("circle", { cx: 14, cy: 16.4, r: 1.05, fill: "#FFFFFF" }));
    } else {
      cursorGlyph.style.display = "none";
    }
  }

  function setCursor({ state, x, y, ripple, label, detail, silentAmbient = false }) {
    if (typeof x === "number" && typeof y === "number") {
      targetX = x;
      targetY = y;
    }
    cursorVisible = true;
    cursorWrap.className = "visible";
    if (state) cursorWrap.classList.add(state);
    ensureCursorLoop();

    const [c1, c2, c3, aura] =
      state === "error"
        ? ["#FCA5A5", "#F87171", "#EF4444", "rgba(248, 113, 113, 0.42)"]
        : state === "paused" || state === "waiting"
          ? ["#FDE68A", "#FBBF24", "#F59E0B", "rgba(251, 191, 36, 0.38)"]
          : state === "done"
            ? ["#86EFAC", "#4ADE80", "#10B981", "rgba(74, 222, 128, 0.40)"]
            : state === "thinking"
              ? ["#C4B5FD", "#818CF8", "#6366F1", "rgba(167, 139, 250, 0.44)"]
              : state === "guide"
                ? ["#BAE6FD", "#38BDF8", "#0284C7", "rgba(56, 189, 248, 0.42)"]
                : ["#C2DCFF", "#6FA8FF", "#5B78E8", "rgba(138, 180, 248, 0.44)"];

    gradStop1.setAttribute("stop-color", c1);
    gradStop2.setAttribute("stop-color", c2);
    gradStop3.setAttribute("stop-color", c3);
    trailStopStart.setAttribute("stop-color", c2);
    trailStopEnd.setAttribute("stop-color", c1);
    cursorAura.style.setProperty("--cursor-aura", aura);
    renderCursorGlyph(state);

    const tagText = label || detail || (state === "thinking" ? "Thinking…" : state === "done" ? "Done" : "");
    if (tagText) {
      cursorTag.textContent = tagText.slice(0, 72);
      cursorTag.style.display = "block";
    } else {
      cursorTag.style.display = "none";
    }

    if (ripple) {
      for (const ring of [cursorRing, cursorRing2]) {
        ring.classList.remove("pulse");
        void ring.offsetWidth;
        ring.classList.add("pulse");
      }
    }

    if (!silentAmbient && state && state !== "idle") {
      setAmbient({ state, detail: tagText });
    }

    clearTimeout(hideTimer);
    if (state === "idle" || state === "done" || state === "paused") {
      hideTimer = setTimeout(() => {
        cursorVisible = false;
        cursorWrap.classList.remove("visible");
      }, state === "done" ? 1800 : 2600);
    }
  }

  function triggerHumanOverride(detail = "") {
    clearTimeout(hideTimer);
    cursorVisible = false;
    trailPoints.length = 0;
    trailPath.setAttribute("d", "");
    cursorWrap.classList.add("human-override");
    cursorWrap.classList.remove("visible");
    setAmbient({
      state: "override",
      label: "You have control",
      detail: detail || "Mouse moved",
      ttlMs: 1650,
    });
  }

  // ---------- Spotlight Dimmer (Guide / Point-To Cutout) ----------
  let spotlightTimer = null;
  function clearSpotlight() {
    clearTimeout(spotlightTimer);
    spotlightSvg.innerHTML = "";
  }

  function renderSpotlight({ rect, label, ttlMs = 5200 }) {
    clearSpotlight();
    if (!rect) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const pad = 10;
    const x = Math.max(4, rect.x - pad);
    const y = Math.max(4, rect.y - pad);
    const w = Math.max(16, rect.w + pad * 2);
    const h = Math.max(16, rect.h + pad * 2);

    // Even-odd path dims the whole monitor EXCEPT the glowing highlighted control
    const dimPath = svgEl("path", {
      d: `M0 0 H${W} V${H} H0 Z M${x} ${y} H${x + w} V${y + h} H${x} Z`,
      "fill-rule": "evenodd",
      fill: "rgba(6, 9, 18, 0.46)",
    });
    const outerGlow = svgEl("rect", {
      x: x - 2,
      y: y - 2,
      width: w + 4,
      height: h + 4,
      rx: 13,
      fill: "none",
      stroke: "rgba(138, 180, 248, 0.35)",
      "stroke-width": 7,
    });
    const halo = svgEl("rect", {
      x,
      y,
      width: w,
      height: h,
      rx: 11,
      fill: "none",
      stroke: "#7CC4FF",
      "stroke-width": 2.8,
      class: "halo-pulse",
    });
    spotlightSvg.appendChild(dimPath);
    spotlightSvg.appendChild(outerGlow);
    spotlightSvg.appendChild(halo);

    setAmbient({ state: "guide", label: "Skyfall · Guide", detail: label || "Highlighting target", ttlMs });

    if (label) {
      const card = document.createElement("div");
      card.className = "glass-card";
      card.style.left = `${Math.max(12, Math.min(W - 360, x))}px`;
      card.style.top = `${y > 88 ? y - 72 : y + h + 16}px`;
      const kicker = document.createElement("div");
      kicker.className = "card-kicker";
      kicker.textContent = "SKYFALL GUIDE";
      const body = document.createElement("div");
      body.textContent = label;
      card.appendChild(kicker);
      card.appendChild(body);
      cardsLayer.appendChild(card);
      registerDrawing("spotlight_card", [card], false, ttlMs);
    }

    spotlightTimer = setTimeout(clearSpotlight, ttlMs);
  }

  // ---------- Smooth SVG Stroke Draw-In Helper ----------
  function animateSvgDraw(el, durationMs = 340) {
    try {
      if (typeof el.getTotalLength !== "function") return;
      const len = el.getTotalLength();
      if (!Number.isFinite(len) || len <= 1) return;
      el.classList.add("ink-draw");
      el.style.strokeDasharray = `${len.toFixed(1)}`;
      el.style.strokeDashoffset = `${len.toFixed(1)}`;
      el.style.transition = `stroke-dashoffset ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease`;
      requestAnimationFrame(() => {
        el.style.strokeDashoffset = "0";
      });
    } catch {}
  }

  // ---------- Drawings Registry with Graceful Fade-Out ----------
  const drawings = new Map();
  let drawCounter = 1;

  function clearDrawings() {
    clearSpotlight();
    clearTargetBox();
    clearProgress();
    for (const entry of drawings.values()) {
      clearTimeout(entry.timer);
      entry.nodes.forEach((n) => n.remove());
    }
    drawings.clear();
  }

  // ---------- Phase 21 (Upgrade 26): Live Target Bounding Box, Progress & Transient Receipts ----------
  let targetBoxTimer = null;
  function clearTargetBox() {
    clearTimeout(targetBoxTimer);
    if (targetTrackBox) targetTrackBox.classList.remove("visible");
  }

  function renderTargetBox({ rect, label = "", ttlMs = 2600, keep = false } = {}) {
    clearTimeout(targetBoxTimer);
    if (!targetTrackBox || !rect || !(rect.w > 0) || !(rect.h > 0)) {
      clearTargetBox();
      return;
    }
    const pad = 4;
    const x = Math.round(rect.x - pad);
    const y = Math.round(rect.y - pad);
    const w = Math.max(14, Math.round(rect.w + pad * 2));
    const h = Math.max(14, Math.round(rect.h + pad * 2));
    targetTrackBox.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    targetTrackBox.style.width = `${w}px`;
    targetTrackBox.style.height = `${h}px`;
    if (targetTrackLabel) {
      targetTrackLabel.textContent = String(label || "").slice(0, 48);
      targetTrackLabel.style.display = label ? "inline-block" : "none";
    }
    targetTrackBox.classList.add("visible");
    if (!keep && ttlMs > 0) {
      targetBoxTimer = setTimeout(clearTargetBox, ttlMs);
    }
  }

  function clearProgress() {
    if (pillProgress) pillProgress.classList.remove("visible");
    if (pillProgressFill) pillProgressFill.style.width = "0%";
  }

  function renderProgress({ step = 0, total = 0, label = "", detail = "", done = false } = {}) {
    if (done || total <= 0) {
      clearProgress();
      return;
    }
    const pct = Math.max(4, Math.min(100, Math.round((Number(step) / Math.max(1, Number(total))) * 100)));
    if (pillProgress && pillProgressFill) {
      pillProgress.classList.add("visible");
      pillProgressFill.style.width = `${pct}%`;
    }
    setAmbient({
      state: "working",
      label: label ? `${label} (${step}/${total})` : `Skyfall · Step ${step}/${total}`,
      detail: detail || "",
      ttlMs: 12000,
    });
  }

  let receiptTimer = null;
  function renderReceipt({ text = "", ok = true, warn = false, ttlMs = 2300 } = {}) {
    if (!receiptToast || !receiptText || !text) return;
    clearTimeout(receiptTimer);
    receiptText.textContent = String(text).slice(0, 84);
    receiptToast.classList.remove("warn", "err");
    if (!ok) receiptToast.classList.add("err");
    else if (warn) receiptToast.classList.add("warn");
    if (visualConfig.statusPill) {
      receiptToast.classList.add("visible");
      receiptTimer = setTimeout(() => {
        receiptToast.classList.remove("visible");
      }, ttlMs);
    }
  }

  function removeDrawing(id, { animate = false } = {}) {
    const entry = drawings.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    drawings.delete(id);
    if (!animate) {
      entry.nodes.forEach((n) => n.remove());
      return;
    }
    entry.nodes.forEach((n) => {
      try {
        n.classList.add("fading-out");
      } catch {}
    });
    setTimeout(() => {
      entry.nodes.forEach((n) => n.remove());
    }, 240);
  }

  function registerDrawing(id, nodes, keep, ttlMs = 6500) {
    const key = id || `d_${drawCounter++}`;
    removeDrawing(key, { animate: false });
    while (drawings.size >= 24) {
      const oldest = [...drawings.entries()].find(([, v]) => !v.keep) || [...drawings.entries()][0];
      if (!oldest) break;
      removeDrawing(oldest[0], { animate: false });
    }
    const timer = keep ? null : setTimeout(() => removeDrawing(key, { animate: true }), ttlMs);
    drawings.set(key, { nodes, keep: Boolean(keep), timer });
  }

  function ensureArrowMarker(color) {
    const id = `arrow_${color.replace(/[^a-zA-Z0-9]/g, "")}`;
    if (svg.querySelector(`#${id}`)) return id;
    let defs = svg.querySelector("defs");
    if (!defs) {
      defs = svgEl("defs");
      svg.appendChild(defs);
    }
    const marker = svgEl("marker", {
      id,
      viewBox: "0 0 10 10",
      refX: "8",
      refY: "5",
      markerWidth: "7",
      markerHeight: "7",
      orient: "auto-start-reverse",
    });
    marker.appendChild(svgEl("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: color }));
    defs.appendChild(marker);
    return id;
  }

  function renderDraw(cmd) {
    if (cmd.op === "clear") {
      clearDrawings();
      setAmbient({ state: "idle" });
      return;
    }
    if (cmd.op === "erase" && cmd.id) {
      removeDrawing(cmd.id, { animate: true });
      return;
    }

    const color = resolveColor(cmd.color, cmd.op === "highlight" || cmd.op === "marker" ? "#FACC15" : "#7CC4FF");
    const strokeWidth = Math.max(1, Math.min(24, cmd.width || (cmd.op === "marker" ? 14 : 3)));
    const nodes = [];

    if ((cmd.op === "box" || cmd.op === "highlight") && cmd.rect) {
      const r = cmd.rect;
      const rect = svgEl("rect", {
        x: r.x,
        y: r.y,
        width: r.w,
        height: r.h,
        rx: 10,
        fill: cmd.op === "highlight" ? `${color}28` : `${color}14`,
        stroke: color,
        "stroke-width": strokeWidth,
      });
      svg.appendChild(rect);
      animateSvgDraw(rect, 300);
      nodes.push(rect);
      if (cmd.label) {
        const card = document.createElement("div");
        card.className = "glass-card";
        card.style.left = `${Math.max(8, r.x)}px`;
        card.style.top = `${Math.max(8, r.y - 48)}px`;
        card.textContent = cmd.label;
        cardsLayer.appendChild(card);
        nodes.push(card);
      }
    } else if (cmd.op === "circle") {
      const circle = svgEl("circle", {
        cx: cmd.x || 0,
        cy: cmd.y || 0,
        r: cmd.r || 28,
        fill: `${color}18`,
        stroke: color,
        "stroke-width": strokeWidth,
        class: "halo-pulse",
      });
      svg.appendChild(circle);
      animateSvgDraw(circle, 320);
      nodes.push(circle);
    } else if (cmd.op === "ellipse" && cmd.rect) {
      const rx = cmd.rect.w / 2;
      const ry = cmd.rect.h / 2;
      const ell = svgEl("ellipse", {
        cx: cmd.rect.x + rx,
        cy: cmd.rect.y + ry,
        rx,
        ry,
        fill: `${color}16`,
        stroke: color,
        "stroke-width": strokeWidth,
      });
      svg.appendChild(ell);
      animateSvgDraw(ell, 320);
      nodes.push(ell);
    } else if (cmd.op === "line" || cmd.op === "arrow") {
      const x1 = cmd.x1 || 0;
      const y1 = cmd.y1 || 0;
      const x2 = cmd.x2 || 0;
      const y2 = cmd.y2 || 0;
      const markerId = cmd.op === "arrow" ? ensureArrowMarker(color) : null;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2 - (cmd.straight ? 0 : Math.min(54, Math.hypot(x2 - x1, y2 - y1) * 0.18));
      const d = cmd.straight ? `M ${x1} ${y1} L ${x2} ${y2}` : `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`;
      const p = svgEl("path", {
        d,
        fill: "none",
        stroke: color,
        "stroke-width": strokeWidth,
        "stroke-linecap": "round",
        ...(markerId ? { "marker-end": `url(#${markerId})` } : {}),
      });
      svg.appendChild(p);
      animateSvgDraw(p, 360);
      nodes.push(p);
    } else if ((cmd.op === "stroke" || cmd.op === "pen" || cmd.op === "marker") && Array.isArray(cmd.points) && cmd.points.length >= 2) {
      const d = cmd.points.map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(" ");
      const p = svgEl("path", {
        d,
        fill: "none",
        stroke: color,
        "stroke-opacity": cmd.op === "marker" ? "0.42" : "0.95",
        "stroke-width": strokeWidth,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      });
      svg.appendChild(p);
      animateSvgDraw(p, 340);
      nodes.push(p);
    } else if (cmd.op === "step") {
      const badge = document.createElement("div");
      badge.className = "num-badge";
      badge.style.left = `${cmd.x || 0}px`;
      badge.style.top = `${cmd.y || 0}px`;
      badge.textContent = cmd.label ? `${cmd.stepNumber} · ${cmd.label}` : String(cmd.stepNumber || 1);
      cardsLayer.appendChild(badge);
      nodes.push(badge);
    } else if (cmd.op === "label" || cmd.op === "card" || cmd.op === "text" || cmd.op === "answer") {
      const card = document.createElement("div");
      card.className = "glass-card";
      const x = typeof cmd.x === "number" ? cmd.x : window.innerWidth / 2 - 175;
      const y = typeof cmd.y === "number" ? cmd.y : 72;
      card.style.left = `${Math.max(12, Math.min(window.innerWidth - 384, x))}px`;
      card.style.top = `${Math.max(58, Math.min(window.innerHeight - 170, y))}px`;
      if (cmd.kicker) {
        const k = document.createElement("div");
        k.className = "card-kicker";
        k.textContent = cmd.kicker;
        card.appendChild(k);
      }
      const b = document.createElement("div");
      b.textContent = cmd.text || cmd.label || "";
      card.appendChild(b);
      cardsLayer.appendChild(card);
      nodes.push(card);
    }

    if (nodes.length) registerDrawing(cmd.id, nodes, cmd.keep, cmd.ttlMs || 6500);
  }

  function renderNumbers(elements) {
    badgesLayer.innerHTML = "";
    if (!Array.isArray(elements)) return;
    for (const el of elements) {
      const b = document.createElement("div");
      b.className = "num-badge";
      b.style.left = `${el.cx}px`;
      b.style.top = `${el.cy}px`;
      b.textContent = String(el.n);
      badgesLayer.appendChild(b);
    }
  }

  window.skyfallOverlay.onCommand((cmd) => {
    if (!cmd) return;
    if (cmd.kind === "visual_config") applyVisualConfig(cmd);
    else if (cmd.kind === "ambient") setAmbient(cmd);
    else if (cmd.kind === "human_override") triggerHumanOverride(cmd.detail || "");
    else if (cmd.kind === "cursor") setCursor(cmd);
    else if (cmd.kind === "spotlight") renderSpotlight(cmd);
    else if (cmd.kind === "draw") renderDraw(cmd);
    else if (cmd.kind === "target_box") renderTargetBox(cmd);
    else if (cmd.kind === "progress") renderProgress(cmd);
    else if (cmd.kind === "receipt") renderReceipt(cmd);
    else if (cmd.kind === "cancelled") {
      clearTargetBox();
      clearProgress();
      setAmbient({ state: "error", label: "Skyfall · Cancelled", detail: cmd.detail || "Stopped immediately", ttlMs: 2200 });
    }
    else if (cmd.kind === "numbers") renderNumbers(cmd.elements);
    else if (cmd.kind === "hide_cursor") {
      cursorVisible = false;
      cursorWrap.classList.remove("visible");
    }
  });
})();
