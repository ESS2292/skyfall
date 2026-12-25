"use strict";

/**
 * Skyfall Phase 7 Reliability & Scope Guard (MIT, 0 tokens, 0% idle GPU).
 *
 * Four invisible-by-default reliability & safety upgrades:
 *  1. State-Bound Action Guard (`computeStateId` / `verifyStateId`): <1ms snapshot fingerprint
 *     so L1 UIA and L2 Browser clicks catch sudden popup/window shifts and auto-rescan once.
 *  2. 0-Token Post-Action Verifier (`verifyActionOutcome`): lightweight outcome confirmation
 *     for window switches, tab selections, and DOM fills with zero extra LLM calls.
 *  3. Persistent Redacted Audit Ledger (`AuditLedger`): rolling capped JSONL history
 *     (`~/.freefall/audit.jsonl`, 0o600) so Activity history survives restarts safely.
 *  4. Runaway Vision Budget Guard (`VisionBudgetGuard`): hard per-task L4 step/frame/token
 *     ceiling so a stuck Vision task can never burn runaway quota.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_AUDIT_FILE = path.join(os.homedir(), ".freefall", "audit.jsonl");

const REDACT_RX =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|skyfall-pair:\d+:[a-f0-9]+|atlas_live_[a-f0-9]{16,}|(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|AKIA|AIza)[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{16,}|(?:password|api[_-]?key|secret|token)\s*[:=]\s*['"]?[^\s'"]{8,})/gi;

function redactAuditText(raw, maxLen = 120) {
  let s = String(raw || "");
  s = s.replace(
    /\b(replace)\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)\s+with\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^;]+)/gi,
    "$1 [redacted] with [redacted]"
  );
  s = s.replace(
    /\b(dom\s+fill)\s+(@?\d+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)\s+([^;]+)/gi,
    "$1 $2 [redacted]"
  );
  s = s.replace(
    /(^|(?:;|,|\band\b|\bthen\b)\s*)(type|dictate)\s+([^;]+?)(?=(?:\s+(?:and\s+then|then)\b|;|$))/gi,
    "$1$2 [redacted]"
  );
  s = s.replace(REDACT_RX, "[redacted]");
  return s.slice(0, maxLen);
}

/**
 * Compute a compact 12-char deterministic fingerprint for a UIA window or Browser page snapshot.
 * Runs in <0.5ms and ignores volatile pixel noise.
 */
function computeStateId(snap) {
  if (!snap || typeof snap !== "object") return "";
  const canonical = {
    app: String(snap.appName || snap.app || "").trim().toLowerCase(),
    title: String(snap.windowTitle || snap.title || "").trim().slice(0, 140),
    hwnd: snap.hwnd ? Number(snap.hwnd) : 0,
    url: String(snap.url || "").split("#")[0].slice(0, 220),
  };
  if (!canonical.app && !canonical.title && !canonical.hwnd && !canonical.url) return "";
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 12);
}

/**
 * Verify that the live UI state still matches the snapshot that produced a click target.
 * Returns { ok: true } when no expected stateId was supplied or when states match cleanly.
 */
function verifyStateId(expectedStateId, currentSnapshot) {
  const expected = String(expectedStateId || "").trim();
  if (!expected) return { ok: true, currentStateId: computeStateId(currentSnapshot), stale: false };
  const current = computeStateId(currentSnapshot);
  if (!current) {
    return {
      ok: false,
      stale: true,
      expectedStateId: expected,
      currentStateId: "",
      reason: "missing_state_observation",
    };
  }
  if (expected === current) {
    return { ok: true, currentStateId: current, stale: false };
  }
  return {
    ok: false,
    stale: true,
    expectedStateId: expected,
    currentStateId: current,
    reason: "ui_state_changed",
  };
}

/**
 * Zero-token post-action outcome verification (<1ms).
 * Checks lightweight returned state without capturing extra frames or calling an LLM.
 */
function verifyActionOutcome(kind, before = {}, after = {}, target = {}) {
  const k = String(kind || "").toLowerCase();
  if (k === "switch_window") {
    const q = String(target.query || "").trim();
    if (!q || !after || (!after.appName && !after.windowTitle && !after.title)) {
      return { verified: false, matched: false, changed: false };
    }
    const { doesWindowMatchAppTarget } = require("./verified-actions");
    const appCheck = doesWindowMatchAppTarget(q, after);
    const changed = computeStateId(before) !== computeStateId(after);
    // CRITICAL: A generic foreground/stateId change to an unrelated window is NEVER proof of switching to `target`!
    return { verified: appCheck.matched, matched: appCheck.matched, changed, detail: appCheck.detail };
  }
  if (k === "select_tab") {
    if (!after || typeof after !== "object") {
      return { verified: false, matched: false };
    }
    const afterIdx = Number(after.index);
    const targetIdx = Number(target && target.index);
    const targetId = target && target.tabId !== undefined ? String(target.tabId) : "";
    const afterId = after.tabId !== undefined ? String(after.tabId) : after.id !== undefined ? String(after.id) : "";
    const targetQ = String((target && target.query) || "").trim().toLowerCase();
    const afterTitle = String(after.title || after.tabTitle || after.windowTitle || "").toLowerCase();
    const afterUrl = String(after.url || after.tabUrl || "").toLowerCase();

    let matched = false;
    if (targetId && afterId) {
      matched = targetId === afterId;
    } else if (Number.isInteger(targetIdx) && targetIdx > 0) {
      matched = Number.isInteger(afterIdx) && afterIdx === targetIdx;
    } else if (targetQ) {
      matched = Boolean((afterTitle && afterTitle.includes(targetQ)) || (afterUrl && afterUrl.includes(targetQ)));
    }
    return { verified: matched, matched };
  }
  if (k === "dom_fill") {
    if (!after || typeof after !== "object" || typeof after.observedValue !== "string") {
      return { verified: false, matched: false, reason: "missing_observed_value" };
    }
    const expected = String(target && target.expectedValue !== undefined ? target.expectedValue : "");
    const observed = after.observedValue;
    const matched = expected.length === 0 ? observed.length === 0 : observed === expected || observed.includes(expected);
    return { verified: matched, matched };
  }
  const explicitOk = Boolean(after && typeof after === "object" && after.ok === true);
  return { verified: explicitOk, matched: explicitOk };
}

/**
 * Rolling capped persistent JSONL audit ledger (`~/.freefall/audit.jsonl`, 0o600).
 * Zero timers, zero network egress, automatic secret redaction.
 */
class AuditLedger {
  constructor({ filePath = DEFAULT_AUDIT_FILE, maxEntries = 500 } = {}) {
    this.filePath = filePath;
    this.maxEntries = Math.max(50, Math.min(2000, Number(maxEntries) || 500));
    this.entries = [];
    this._writesSinceCompact = 0;
    this._load();
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, "utf8");
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const parsed = [];
      for (const line of lines.slice(-this.maxEntries)) {
        try {
          const obj = JSON.parse(line);
          if (obj && typeof obj === "object") parsed.push(obj);
        } catch {}
      }
      // Keep newest-first in memory to match MetricsTracker.timeline ordering
      this.entries = parsed.reverse();
    } catch {
      this.entries = [];
    }
  }

  append(entry = {}) {
    const clean = {
      ts: new Date().toISOString(),
      at: String(entry.at || new Date().toLocaleTimeString()),
      lane: String(entry.lane || "L0"),
      action: redactAuditText(entry.action, 96),
      ok: Boolean(entry.ok !== false),
      elapsedMs: Math.max(0, Math.round(Number(entry.elapsedMs) || 0)),
      ...(entry.receipt ? { receipt: redactAuditText(entry.receipt, 96) } : {}),
      tokens: Math.max(0, Math.round(Number(entry.tokens) || 0)),
      detail: redactAuditText(entry.detail, 120),
    };
    this.entries.unshift(clean);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, JSON.stringify(clean) + "\n", { encoding: "utf8", mode: 0o600 });
      this._writesSinceCompact++;
      if (this._writesSinceCompact >= 100) {
        this._compact();
      }
    } catch {}
    return clean;
  }

  _compact() {
    try {
      this._writesSinceCompact = 0;
      const oldestFirst = [...this.entries].reverse();
      const tmp = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, oldestFirst.map((e) => JSON.stringify(e)).join("\n") + (oldestFirst.length ? "\n" : ""), {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.renameSync(tmp, this.filePath);
    } catch {}
  }

  recent(limit = 25) {
    const n = Math.max(1, Math.min(this.maxEntries, Number(limit) || 25));
    return this.entries.slice(0, n);
  }

  stats() {
    return {
      filePath: this.filePath,
      persistedCount: this.entries.length,
      maxEntries: this.maxEntries,
    };
  }
}

const VISION_BUDGET_PRESETS = {
  eco: { maxSteps: 18, maxFrames: 40, maxTokens: 22000 },
  balanced: { maxSteps: 30, maxFrames: 80, maxTokens: 45000 },
  max: { maxSteps: 45, maxFrames: 120, maxTokens: 70000 },
};

/**
 * Hard per-task Vision Brain (L4) circuit breaker so a stuck visual task never burns runaway quota.
 * Only activates during L4 tasks; zero overhead on L0/L1/L1.5/L2/L3.
 */
class VisionBudgetGuard {
  constructor(overrides = {}) {
    this.overrides = overrides;
    this.active = false;
    this.mode = "eco";
    this.limits = { ...VISION_BUDGET_PRESETS.eco, ...overrides };
    this.stepsUsed = 0;
    this.framesUsed = 0;
    this.tokensUsed = 0;
    this.tripped = false;
    this.tripReason = null;
  }

  beginTask(tokenMode = "eco") {
    const preset = VISION_BUDGET_PRESETS[tokenMode] || VISION_BUDGET_PRESETS.eco;
    this.mode = VISION_BUDGET_PRESETS[tokenMode] ? tokenMode : "eco";
    this.limits = { ...preset, ...this.overrides };
    this.active = true;
    this.stepsUsed = 0;
    this.framesUsed = 0;
    this.tokensUsed = 0;
    this.tripped = false;
    this.tripReason = null;
    return this.stats();
  }

  consumeFrame() {
    if (!this.active) return { allowed: true };
    if (this.tripped) return { allowed: false, reason: this.tripReason };
    this.framesUsed++;
    if (this.framesUsed > this.limits.maxFrames) {
      this.tripped = true;
      this.tripReason = `Vision frame budget reached (${this.limits.maxFrames} frames in ${this.mode} mode)`;
      return { allowed: false, reason: this.tripReason };
    }
    return { allowed: true, framesUsed: this.framesUsed };
  }

  consumeStep(stepCount = 1, estimatedTokens = 1100) {
    if (!this.active) return { allowed: true };
    if (this.tripped) return { allowed: false, reason: this.tripReason };
    this.stepsUsed += Math.max(1, Math.round(Number(stepCount) || 1));
    this.tokensUsed += Math.max(0, Math.round(Number(estimatedTokens) || 0));
    if (this.stepsUsed > this.limits.maxSteps) {
      this.tripped = true;
      this.tripReason = `Vision step budget reached (${this.limits.maxSteps} steps in ${this.mode} mode)`;
      return { allowed: false, reason: this.tripReason };
    }
    if (this.tokensUsed > this.limits.maxTokens) {
      this.tripped = true;
      this.tripReason = `Vision token budget reached (${this.limits.maxTokens} tokens in ${this.mode} mode)`;
      return { allowed: false, reason: this.tripReason };
    }
    return { allowed: true, stepsUsed: this.stepsUsed, tokensUsed: this.tokensUsed };
  }

  endTask() {
    this.active = false;
  }

  stats() {
    return {
      active: this.active,
      mode: this.mode,
      limits: { ...this.limits },
      stepsUsed: this.stepsUsed,
      framesUsed: this.framesUsed,
      tokensUsed: this.tokensUsed,
      tripped: this.tripped,
      tripReason: this.tripReason,
    };
  }
}

module.exports = {
  AuditLedger,
  DEFAULT_AUDIT_FILE,
  VISION_BUDGET_PRESETS,
  VisionBudgetGuard,
  computeStateId,
  redactAuditText,
  verifyActionOutcome,
  verifyStateId,
};
