"use strict";

/**
 * Skyfall "Watch & Wait for Me" Coach + Live Screen Notes.
 *
 * Coach: the AI writes the steps ONCE (one cheap call), then Skyfall paces the lesson
 * locally at 0 tokens. It shows "Step 1 of 5" on screen, points at the right control,
 * and watches the screen (window title + accessibility text, OCR only when needed)
 * until you finish the step, then moves on by itself. "next step", "go back a step",
 * "repeat step", and "stop coaching" work any time.
 *
 * Screen notes: floating callout cards anchored next to text on screen (found by OCR)
 * for "fact-check this video", "mark up this chart", "label these buttons".
 */

const MAX_STEPS = 30;
const MAX_NOTES = 8;
const DEFAULT_INTERVAL_MS = 1200;
const STABLE_TICKS = 2; // a change must hold for 2 checks so hover flicker doesn't skip steps

function cleanStr(v, max) {
  return String(v == null ? "" : v)
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

const VALID_STEP_SHAPES = new Set(["highlight", "circle", "arrow", "box", "stroke", "number"]);

// Built-in 0-token application walkthroughs (Upgrade 27: zero model calls to generate or pace!)
const BUILTIN_WALKTHROUGHS = Object.freeze({
  bluetooth: Object.freeze({
    title: "Connect a Bluetooth device",
    steps: Object.freeze([
      { text: "Open Windows Settings and click Bluetooth & devices", target: "Bluetooth", shape: "arrow", doneWhen: "Bluetooth" },
      { text: "Click Add device at the top of Bluetooth settings", target: "Add device", shape: "circle", doneWhen: "Add a device" },
      { text: "Choose Bluetooth and pick your headphones or controller", target: "Bluetooth", shape: "highlight", doneWhen: "change" },
    ]),
  }),
  display_scale: Object.freeze({
    title: "Adjust monitor scale & layout",
    steps: Object.freeze([
      { text: "Click System in Windows Settings", target: "System", shape: "arrow", doneWhen: "Display" },
      { text: "Click Display to inspect your monitors", target: "Display", shape: "circle", doneWhen: "Scale" },
      { text: "Choose your preferred Scale percentage", target: "Scale", shape: "highlight", doneWhen: "change" },
    ]),
  }),
  notepad_save: Object.freeze({
    title: "Save a file in Notepad",
    steps: Object.freeze([
      { text: "Click File in the top-left menu bar", target: "File", shape: "circle", doneWhen: "Save" },
      { text: "Click Save as to pick a folder and filename", target: "Save", shape: "arrow", doneWhen: "Save as" },
    ]),
  }),
});

function getBuiltinWalkthrough(key) {
  const norm = cleanStr(key, 48).toLowerCase().replace(/[\s-]+/g, "_");
  return Object.prototype.hasOwnProperty.call(BUILTIN_WALKTHROUGHS, norm) ? BUILTIN_WALKTHROUGHS[norm] : null;
}

function normalizePoints(rawPoints) {
  if (!Array.isArray(rawPoints)) return null;
  const pts = [];
  for (const p of rawPoints.slice(0, 64)) {
    if (Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))) {
      pts.push({ x: Math.round(Number(p[0])), y: Math.round(Number(p[1])) });
    } else if (p && typeof p === "object" && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) {
      pts.push({ x: Math.round(Number(p.x)), y: Math.round(Number(p.y)) });
    }
  }
  return pts.length >= 2 ? pts : null;
}

function normalizeSteps(rawSteps) {
  const list = Array.isArray(rawSteps) ? rawSteps : [];
  const out = [];
  for (const raw of list.slice(0, MAX_STEPS)) {
    const step = typeof raw === "string" ? { text: raw } : raw && typeof raw === "object" ? raw : null;
    if (!step) continue;
    const text = cleanStr(step.text || step.say || step.instruction, 240);
    if (!text) continue;
    const target = cleanStr(step.target || step.point_to || step.pointTo, 80);
    let doneWhen = cleanStr(step.doneWhen || step.done_when || step.waitFor || step.wait_for, 120);
    if (!doneWhen) doneWhen = "change";
    const low = doneWhen.toLowerCase();
    if (low === "manual" || low === "next" || low === "user") doneWhen = "manual";
    else if (low === "change" || low === "screen_change" || low === "any") doneWhen = "change";
    const shapeRaw = cleanStr(step.shape || step.annotation || "", 16).toLowerCase();
    const shape = VALID_STEP_SHAPES.has(shapeRaw) ? shapeRaw : "";
    const points = normalizePoints(step.points);
    const controlNumber = Number.isInteger(Number(step.controlNumber)) && Number(step.controlNumber) > 0
      ? Number(step.controlNumber)
      : null;
    const entry = { text, target, doneWhen };
    if (shape) entry.shape = shape;
    if (points) entry.points = points;
    if (controlNumber !== null) entry.controlNumber = controlNumber;
    out.push(entry);
  }
  return out;
}

function signalKey(sig) {
  if (!sig) return "";
  const texts = Array.isArray(sig.texts) ? sig.texts.slice(0, 30).join("|") : "";
  return `${sig.hwnd || 0}::${sig.title || ""}::${texts}`;
}

function signalHasText(sig, needle) {
  const n = String(needle || "").toLowerCase();
  if (!n || !sig) return false;
  if (String(sig.title || "").toLowerCase().includes(n)) return true;
  return (Array.isArray(sig.texts) ? sig.texts : []).some((t) => String(t || "").toLowerCase().includes(n));
}

class CoachSession {
  /**
   * @param {object} deps
   * @param {(view:object)=>void|Promise<void>} deps.render   draw the current step
   * @param {()=>void} deps.clear                              remove coach drawings
   * @param {()=>Promise<object|null>} deps.readSignal         { hwnd, title, texts[] } — cheap, 0 tokens
   * @param {(needle:string)=>Promise<boolean>} [deps.readOcrHas] OCR fallback for doneWhen text
   * @param {(event:object)=>void} [deps.onEvent]              progress events (for chat/bar)
   */
  constructor({
    render,
    clear,
    readSignal,
    readOcrHas = null,
    resolveTargetRect = null,
    onEvent = null,
    intervalMs = DEFAULT_INTERVAL_MS,
    timers = null,
  } = {}) {
    this.render = render || (() => {});
    this.clear = clear || (() => {});
    this.readSignal = readSignal || (async () => null);
    this.readOcrHas = readOcrHas;
    this.resolveTargetRect = resolveTargetRect;
    this.onEvent = onEvent || (() => {});
    this.intervalMs = Math.max(250, Number(intervalMs) || DEFAULT_INTERVAL_MS);
    this.timers = timers || { set: (fn, ms) => setInterval(fn, ms), clear: (h) => clearInterval(h) };
    this._reset();
  }

  _reset() {
    this.active = false;
    this.title = "";
    this.steps = [];
    this.index = 0;
    this.baseline = "";
    this.pendingKey = "";
    this.pendingCount = 0;
    this.tickCount = 0;
    this.ticking = false;
    this.lastTargetRect = null;
    if (this.timer) this.timers.clear(this.timer);
    this.timer = null;
  }

  async start({ title = "", steps = [] } = {}) {
    const clean = normalizeSteps(steps);
    if (!clean.length) return { ok: false, error: "no_steps", reply: "I need at least one step to coach you through." };
    this.stop("replaced", { silent: true });
    this.active = true;
    this.title = cleanStr(title, 80) || "Walkthrough";
    this.steps = clean;
    this.index = 0;
    await this._showCurrent();
    this.timer = this.timers.set(() => {
      this.tick().catch(() => {});
    }, this.intervalMs);
    if (this.timer && typeof this.timer.unref === "function") this.timer.unref();
    this.onEvent({ type: "coach.started", title: this.title, total: this.steps.length });
    return { ok: true, ...this.status(), reply: `Starting "${this.title}" — step 1 of ${this.steps.length}: ${this.steps[0].text}` };
  }

  async _showCurrent() {
    const step = this.steps[this.index];
    if (!step) return;
    const sig = await this.readSignal().catch(() => null);
    this.baseline = signalKey(sig);
    this.pendingKey = "";
    this.pendingCount = 0;
    this.lastTargetRect =
      step.target && typeof this.resolveTargetRect === "function"
        ? await Promise.resolve(this.resolveTargetRect(step.target)).catch(() => null)
        : null;
    await this.render({
      title: this.title,
      step,
      index: this.index,
      number: this.index + 1,
      total: this.steps.length,
      waitingFor: step.doneWhen,
      targetRect: this.lastTargetRect,
    });
  }

  async next({ auto = false } = {}) {
    if (!this.active) return { ok: false, error: "not_coaching", reply: "No walkthrough is running." };
    if (this.index >= this.steps.length - 1) return this.finish();
    this.index += 1;
    await this._showCurrent();
    this.onEvent({ type: "coach.step", auto, number: this.index + 1, total: this.steps.length, text: this.steps[this.index].text });
    return { ok: true, ...this.status(), reply: `${auto ? "Nice — " : ""}Step ${this.index + 1} of ${this.steps.length}: ${this.steps[this.index].text}` };
  }

  async back() {
    if (!this.active) return { ok: false, error: "not_coaching", reply: "No walkthrough is running." };
    this.index = Math.max(0, this.index - 1);
    await this._showCurrent();
    return { ok: true, ...this.status(), reply: `Back to step ${this.index + 1} of ${this.steps.length}: ${this.steps[this.index].text}` };
  }

  async repeat() {
    if (!this.active) return { ok: false, error: "not_coaching", reply: "No walkthrough is running." };
    await this._showCurrent();
    return { ok: true, ...this.status(), reply: `Step ${this.index + 1} of ${this.steps.length}: ${this.steps[this.index].text}` };
  }

  async finish() {
    const total = this.steps.length;
    const title = this.title;
    this.onEvent({ type: "coach.finished", title, total });
    this._reset();
    this.clear({ finished: true, title, total });
    return { ok: true, active: false, finished: true, reply: `All ${total} steps of "${title}" done. Nice work!` };
  }

  stop(reason = "stopped", { silent = false } = {}) {
    const wasActive = this.active;
    const title = this.title;
    this._reset();
    if (wasActive) {
      this.clear({ finished: false, reason });
      if (!silent) this.onEvent({ type: "coach.stopped", title, reason });
    }
    return { ok: true, active: false, stopped: wasActive, reply: wasActive ? `Stopped "${title}".` : "No walkthrough was running." };
  }

  /**
   * One watch cycle. Advances when the current step's finish condition is met.
   */
  async tick() {
    if (!this.active || this.ticking) return false;
    const step = this.steps[this.index];
    if (!step || step.doneWhen === "manual") return false;
    this.ticking = true;
    try {
      this.tickCount += 1;
      const sig = await this.readSignal().catch(() => null);
      if (!this.active) return false;
      let done = false;
      if (step.doneWhen === "change") {
        const key = signalKey(sig);
        if (key && this.baseline && key !== this.baseline) {
          if (key === this.pendingKey) this.pendingCount += 1;
          else {
            this.pendingKey = key;
            this.pendingCount = 1;
          }
          done = this.pendingCount >= STABLE_TICKS;
        } else {
          this.pendingKey = "";
          this.pendingCount = 0;
        }
      } else {
        done = signalHasText(sig, step.doneWhen);
        // OCR only every 3rd check, and only when the cheap check didn't find it.
        if (!done && this.readOcrHas && this.tickCount % 3 === 0) {
          done = Boolean(await this.readOcrHas(step.doneWhen).catch(() => false));
        }
      }
      if (done && this.active) {
        await this.next({ auto: true });
        return true;
      }
      // Live target tracking while waiting (0 model tokens): if the targeted control moves or newly appears, re-anchor overlay!
      if (!done && this.active && step.target && typeof this.resolveTargetRect === "function") {
        const liveRect = await Promise.resolve(this.resolveTargetRect(step.target)).catch(() => null);
        if (liveRect && liveRect.w > 0 && liveRect.h > 0) {
          const prev = this.lastTargetRect;
          const moved =
            !prev ||
            Math.hypot((liveRect.x || 0) - (prev.x || 0), (liveRect.y || 0) - (prev.y || 0)) >= 4 ||
            Math.abs((liveRect.w || 0) - (prev.w || 0)) >= 4 ||
            Math.abs((liveRect.h || 0) - (prev.h || 0)) >= 4;
          if (moved && this.active) {
            this.lastTargetRect = { ...liveRect };
            await this.render({
              title: this.title,
              step,
              index: this.index,
              number: this.index + 1,
              total: this.steps.length,
              waitingFor: step.doneWhen,
              targetRect: this.lastTargetRect,
              relocated: Boolean(prev),
            });
            if (prev) {
              this.onEvent({ type: "coach.target_relocated", target: step.target, from: prev, to: this.lastTargetRect });
            }
          }
        }
      }
      return false;
    } finally {
      this.ticking = false;
    }
  }

  status() {
    const step = this.steps[this.index];
    return {
      active: this.active,
      title: this.title,
      number: this.active ? this.index + 1 : 0,
      total: this.steps.length,
      current: step ? step.text : "",
      waitingFor: step ? step.doneWhen : "",
    };
  }
}

// ---------------------------------------------------------------------------
// Screen notes (callouts)
// ---------------------------------------------------------------------------

const NOTE_STYLES = {
  fact: { color: "#34D399", kicker: "✓ Checks out" },
  true: { color: "#34D399", kicker: "✓ Checks out" },
  false: { color: "#F87171", kicker: "✗ Not accurate" },
  warn: { color: "#FBBF24", kicker: "⚠ Check this" },
  info: { color: "#7CC4FF", kicker: "Note" },
  step: { color: "#A78BFA", kicker: "Step" },
};

function normalizeNotes(rawNotes) {
  const list = Array.isArray(rawNotes) ? rawNotes : rawNotes ? [rawNotes] : [];
  const out = [];
  for (const raw of list.slice(0, MAX_NOTES)) {
    const n = typeof raw === "string" ? { text: raw } : raw && typeof raw === "object" ? raw : null;
    if (!n) continue;
    const text = cleanStr(n.text || n.note || n.label, 220);
    if (!text) continue;
    const kindRaw = cleanStr(n.kind || n.type || "info", 12).toLowerCase();
    const kind = Object.prototype.hasOwnProperty.call(NOTE_STYLES, kindRaw) ? kindRaw : "info";
    const near = cleanStr(n.near || n.anchor || n.near_text, 80);
    const x = Number.isFinite(Number(n.x)) ? Number(n.x) : null;
    const y = Number.isFinite(Number(n.y)) ? Number(n.y) : null;
    const shapeRaw = cleanStr(n.shape || "", 16).toLowerCase();
    const shape = VALID_STEP_SHAPES.has(shapeRaw) ? shapeRaw : "";
    const points = normalizePoints(n.points);
    const arrow = Boolean(n.arrow);
    const entry = { text, kind, near, x, y, kicker: cleanStr(n.kicker || n.title, 40) };
    if (shape) entry.shape = shape;
    if (arrow) entry.arrow = true;
    if (points) entry.points = points;
    out.push(entry);
  }
  return out;
}

/**
 * Build rich visual coaching overlay commands (card, circle, curved arrow, highlight,
 * numbered control badge, and freeform strokes) at 0 LLM tokens while waiting.
 */
function buildCoachStepCommands(view, targetRect = null, { cardX = 56, cardY = 84 } = {}) {
  const cmds = [
    { kind: "draw", op: "erase", id: "coach_card" },
    { kind: "draw", op: "erase", id: "coach_target" },
    { kind: "draw", op: "erase", id: "coach_arrow" },
    { kind: "draw", op: "erase", id: "coach_badge" },
    { kind: "draw", op: "erase", id: "coach_stroke" },
    {
      kind: "progress",
      step: view.number,
      total: view.total,
      label: view.title,
      detail: view.step.text,
    },
  ];

  const waiting =
    view.waitingFor === "manual"
      ? 'Say "next step" when you\'re done.'
      : view.waitingFor === "change"
        ? "I'll move on when I see you do it."
        : `I'll move on when "${view.waitingFor}" shows up.`;

  cmds.push({
    kind: "draw",
    op: "card",
    id: "coach_card",
    keep: true,
    x: cardX,
    y: cardY,
    kicker: `Step ${view.number} of ${view.total} · ${view.title}`,
    text: `${view.step.text}\n${waiting}`,
  });

  if (view.step.points && view.step.points.length >= 2) {
    cmds.push({
      kind: "draw",
      op: "stroke",
      id: "coach_stroke",
      keep: true,
      points: view.step.points,
      color: "#38BDF8",
      width: 3,
    });
  }

  if (targetRect && targetRect.w > 0 && targetRect.h > 0) {
    const cx = Math.round(targetRect.x + targetRect.w / 2);
    const cy = Math.round(targetRect.y + targetRect.h / 2);
    const shape = view.step.shape || "highlight";

    if (shape === "circle") {
      const r = Math.max(22, Math.round(Math.max(targetRect.w, targetRect.h) / 2) + 10);
      cmds.push({
        kind: "draw",
        op: "circle",
        id: "coach_target",
        keep: true,
        x: cx,
        y: cy,
        r,
        color: "#38BDF8",
      });
    } else {
      cmds.push({
        kind: "draw",
        op: "highlight",
        id: "coach_target",
        keep: true,
        rect: { x: targetRect.x - 6, y: targetRect.y - 4, w: targetRect.w + 12, h: targetRect.h + 8 },
        label: view.step.target ? `Here: ${view.step.target}` : "",
        color: "#38BDF8",
      });
    }

    if (shape === "arrow" || Math.hypot(cx - (cardX + 180), cy - (cardY + 45)) > 110) {
      cmds.push({
        kind: "draw",
        op: "arrow",
        id: "coach_arrow",
        keep: true,
        x1: cardX + 220,
        y1: cardY + 52,
        x2: cx,
        y2: cy,
        color: "#38BDF8",
      });
    }

    const badgeNum = view.step.controlNumber || view.number;
    cmds.push({
      kind: "draw",
      op: "step",
      id: "coach_badge",
      keep: true,
      stepNumber: badgeNum,
      x: targetRect.x - 10,
      y: targetRect.y - 10,
      label: shape === "number" && view.step.target ? view.step.target : "",
    });
  }

  return cmds;
}

/**
 * Overlay draw commands for one note. `anchor` is a screen rect (physical px) found by OCR, or null.
 */
function buildNoteCommands(note, anchor, index, { fallbackX = 0, fallbackY = 0, ttlMs = 20000, keep = false } = {}) {
  const style = NOTE_STYLES[note.kind] || NOTE_STYLES.info;
  const id = `note_${index}`;
  const cmds = [];
  const kicker = note.kicker || style.kicker;
  if (note.points && note.points.length >= 2) {
    cmds.push({ kind: "draw", op: note.shape === "highlight" ? "marker" : "stroke", id: `${id}_stroke`, points: note.points, color: style.color, ttlMs, keep });
  }
  if (anchor && anchor.w > 0 && anchor.h > 0) {
    const cx = Math.round(anchor.x + anchor.w / 2);
    const cy = Math.round(anchor.y + anchor.h / 2);
    const cardX = anchor.x + anchor.w + 22;
    const cardY = Math.max(0, anchor.y - 12);
    if (note.shape === "circle") {
      const r = Math.max(20, Math.round(Math.max(anchor.w, anchor.h) / 2) + 8);
      cmds.push({ kind: "draw", op: "circle", id: `${id}_box`, x: cx, y: cy, r, color: style.color, ttlMs, keep });
    } else if (note.shape === "highlight") {
      cmds.push({ kind: "draw", op: "highlight", id: `${id}_box`, rect: { x: anchor.x - 6, y: anchor.y - 4, w: anchor.w + 12, h: anchor.h + 8 }, color: style.color, ttlMs, keep });
    } else {
      cmds.push({ kind: "draw", op: "box", id: `${id}_box`, rect: { x: anchor.x - 6, y: anchor.y - 4, w: anchor.w + 12, h: anchor.h + 8 }, color: style.color, width: 3, ttlMs, keep });
    }
    if (note.shape === "arrow" || note.arrow) {
      cmds.push({ kind: "draw", op: "arrow", id: `${id}_arrow`, x1: cardX - 4, y1: cardY + 18, x2: anchor.x + anchor.w + 4, y2: cy, color: style.color, ttlMs, keep });
    }
    cmds.push({ kind: "draw", op: "card", id: `${id}_card`, x: cardX, y: cardY, kicker, text: note.text, ttlMs, keep });
  } else if (note.x !== null && note.y !== null) {
    cmds.push({ kind: "draw", op: "circle", id: `${id}_dot`, x: note.x, y: note.y, r: 18, color: style.color, ttlMs, keep });
    cmds.push({ kind: "draw", op: "card", id: `${id}_card`, x: note.x + 26, y: note.y - 12, kicker, text: note.text, ttlMs, keep });
  } else {
    cmds.push({ kind: "draw", op: "card", id: `${id}_card`, x: fallbackX, y: fallbackY + index * 96, kicker, text: note.text, ttlMs, keep });
  }
  return cmds;
}

module.exports = {
  BUILTIN_WALKTHROUGHS,
  CoachSession,
  MAX_NOTES,
  MAX_STEPS,
  NOTE_STYLES,
  buildCoachStepCommands,
  buildNoteCommands,
  getBuiltinWalkthrough,
  normalizeNotes,
  normalizeSteps,
  signalHasText,
  signalKey,
};
