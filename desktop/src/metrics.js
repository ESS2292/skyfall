"use strict";

/**
 * Live Six-Clock Latency, Zero-Token Savings & Redacted Action Timeline Telemetry.
 * 100% local in-memory (zero network egress). Tracks exact ms, $, and tokens saved
 * by Skyfall's 5-lane local-first engine vs continuous cloud video streaming.
 */

const CLOUD_STEP_BASELINE_USD = 0.0028;
const CLOUD_STEP_BASELINE_MS = 1650;
// Conservative continuous cloud video+audio streaming baseline per interactive step (~3-4s live frames + audio)
const CLOUD_VIDEO_TOKENS_PER_STEP = 3800;
const ECO_VISION_TOKENS_PER_STEP = 1100;
const MAX_VISION_TOKENS_PER_STEP = 2100;

function formatReceipt({ lane = "L0", elapsedMs = 0, turboIntent = false, pending = false } = {}) {
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0;
  if (turboIntent) return `Turbo · ${ms} ms · main AI not needed`;
  if (lane === "L4") return `Vision · ${ms} ms${pending ? " · started" : ""}`;
  return `Local · ${ms} ms · 0 tokens`;
}

class MetricsTracker {
  constructor(maxTimeline = 60, { auditLedger = null } = {}) {
    this.maxTimeline = maxTimeline;
    this.auditLedger = auditLedger || null;
    this.timeline = this.auditLedger ? this.auditLedger.recent(maxTimeline) : [];
    this.laneCounts = { L0: 0, L1: 0, "L1.5": 0, L2: 0, L3: 0, L4: 0 };
    this.latenciesMs = [];
    this.savedUsd = 0;
    this.savedMs = 0;
    this.tokensUsed = 0;
    this.tokensSaved = 0;
  }

  record({ lane = "L0", action = "", ok = true, elapsedMs = 0, detail = "", tokensUsed = null, tokenMode = "eco", turboIntent = false }) {
    const key = Object.prototype.hasOwnProperty.call(this.laneCounts, lane) ? lane : "L4";
    this.laneCounts[key]++;
    const ms = Math.max(0, Math.round(elapsedMs));
    this.latenciesMs.push(ms);
    if (this.latenciesMs.length > 200) this.latenciesMs.shift();

    const stepTokens =
      typeof tokensUsed === "number" && tokensUsed >= 0
        ? Math.round(tokensUsed)
        : key === "L4"
          ? tokenMode === "max"
            ? MAX_VISION_TOKENS_PER_STEP
            : ECO_VISION_TOKENS_PER_STEP
          : 0;
    this.tokensUsed += stepTokens;

    if (ok) {
      const saved = Math.max(0, CLOUD_VIDEO_TOKENS_PER_STEP - stepTokens);
      this.tokensSaved += saved;
    }

    if (key !== "L4" && ok) {
      this.savedUsd += CLOUD_STEP_BASELINE_USD;
      this.savedMs += Math.max(0, CLOUD_STEP_BASELINE_MS - ms);
    }

    // Never record raw typed secrets in timeline
    const safeAction = String(action || "").replace(/^type\s+.+$/i, "type [redacted]").slice(0, 96);
    const entry = {
      at: new Date().toLocaleTimeString(),
      lane: key,
      action: safeAction,
      ok: Boolean(ok),
      elapsedMs: ms,
      receipt: formatReceipt({ lane: key, elapsedMs: ms, turboIntent }),
      tokens: stepTokens,
      detail: String(detail || "").slice(0, 120),
    };
    this.timeline.unshift(entry);
    if (this.timeline.length > this.maxTimeline) this.timeline.pop();
    if (this.auditLedger) {
      this.auditLedger.append(entry);
    }
    return entry;
  }

  percentile(p) {
    if (!this.latenciesMs.length) return 0;
    const sorted = [...this.latenciesMs].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }

  snapshot(limit = 25) {
    const total = Object.values(this.laneCounts).reduce((a, b) => a + b, 0);
    const localCount =
      this.laneCounts.L0 + this.laneCounts.L1 + (this.laneCounts["L1.5"] || 0) + this.laneCounts.L2 + this.laneCounts.L3;
    const n = Math.max(1, Math.min(this.maxTimeline, Number(limit) || 25));
    const baselineTokens = this.tokensUsed + this.tokensSaved;
    const tokenSavingsPct = baselineTokens > 0 ? Math.round((this.tokensSaved / baselineTokens) * 100) : 100;
    return {
      totalActions: total,
      zeroTokenPct: total ? Math.round((localCount / total) * 100) : 100,
      tokensUsed: this.tokensUsed,
      tokensSaved: this.tokensSaved,
      tokenSavingsPct,
      laneCounts: { ...this.laneCounts },
      p50Ms: this.percentile(50),
      p95Ms: this.percentile(95),
      savedUsd: Number(this.savedUsd.toFixed(4)),
      savedSeconds: Number((this.savedMs / 1000).toFixed(1)),
      timeline: this.timeline.slice(0, n),
    };
  }
}

module.exports = { MetricsTracker, CLOUD_VIDEO_TOKENS_PER_STEP, formatReceipt };
