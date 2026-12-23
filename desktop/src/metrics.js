"use strict";

/**
 * Live Six-Clock Latency, Zero-Token Savings & Redacted Action Timeline Telemetry.
 * 100% local in-memory (zero network egress). Tracks exact ms, $, and tokens saved
 * by Skyfall's 5-lane local-first engine vs continuous cloud video streaming.
 */

const { redactActionSummary } = require("./safety-engine");

const CLOUD_STEP_BASELINE_USD = 0.0028;
const CLOUD_STEP_BASELINE_MS = 1650;
// Conservative continuous cloud video+audio streaming baseline per interactive step (~3-4s live frames + audio)
const CLOUD_VIDEO_TOKENS_PER_STEP = 3800;
const ECO_VISION_TOKENS_PER_STEP = 1100;
const MAX_VISION_TOKENS_PER_STEP = 2100;

function formatReceipt({
  lane = "L0",
  elapsedMs = 0,
  turboIntent = false,
  pending = false,
  isLocalModel = false,
  measuredTokens = null,
  verifyStatus = null,
} = {}) {
  const ms = Number.isFinite(elapsedMs) ? Math.max(0, Math.round(elapsedMs)) : 0;
  if (turboIntent) {
    return `Turbo · ${ms} ms · main AI not needed`;
  }
  if (lane === "L4") {
    const scope = isLocalModel ? "Local Vision" : "Vision";
    const tokNote =
      typeof measuredTokens === "number" && measuredTokens >= 0
        ? ` · ${measuredTokens} measured tok`
        : pending
          ? " · started"
          : "";
    return `${scope} · ${ms} ms${tokNote}`;
  }
  if (verifyStatus === "acknowledged") {
    return `Local (ack) · ${ms} ms · 0 tokens`;
  }
  if (verifyStatus === "unknown") {
    return `Local (unverified) · ${ms} ms · 0 tokens`;
  }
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
    // Principles #11 & #12: Explicit separation of requests, input/output, measured vs estimated, and Skyfall vs host
    this.modelRequests = 0;
    this.decisionRequests = 0;
    this.measuredInputTokens = 0;
    this.measuredOutputTokens = 0;
    this.estimatedInputTokens = 0;
    this.estimatedOutputTokens = 0;
    this.unavailableUsageRequests = 0;
    this.verifiedActions = 0;
    this.acknowledgedOnlyActions = 0;
    this.unknownOutcomeActions = 0;
    this.providerReportedCostUsd = 0;
    this.hasProviderReportedCost = false;
  }

  record({
    lane = "L0",
    action = "",
    ok = true,
    verified = null,
    verifyStatus = null,
    elapsedMs = 0,
    detail = "",
    tokensUsed = null,
    inputTokens = null,
    outputTokens = null,
    usageMeasured = false,
    usageUnavailable = false,
    modelRequests = null,
    decisionRequests = null,
    providerCostUsd = null,
    isLocalModel = false,
    tokenMode = "eco",
    turboIntent = false,
  }) {
    const key = Object.prototype.hasOwnProperty.call(this.laneCounts, lane) ? lane : "L4";
    this.laneCounts[key]++;
    const ms = Math.max(0, Math.round(elapsedMs));
    this.latenciesMs.push(ms);
    if (this.latenciesMs.length > 200) this.latenciesMs.shift();

    // Separate model request & decision request accounting
    const decReqs =
      typeof decisionRequests === "number"
        ? Math.max(0, Math.round(decisionRequests))
        : turboIntent
          ? 1
          : 0;
    const modReqs =
      typeof modelRequests === "number"
        ? Math.max(0, Math.round(modelRequests))
        : key === "L4" && !turboIntent
          ? 1
          : 0;
    this.decisionRequests += decReqs;
    this.modelRequests += modReqs;

    let stepMeasuredIn = 0;
    let stepMeasuredOut = 0;
    let stepEstIn = 0;
    let stepEstOut = 0;
    let isMeasured = Boolean(usageMeasured);
    let isUnavailable = Boolean(usageUnavailable && !isMeasured);

    if (isUnavailable) {
      this.unavailableUsageRequests += Math.max(1, modReqs + decReqs);
    } else if (typeof inputTokens === "number" || typeof outputTokens === "number") {
      const inTok = Math.max(0, Math.round(Number(inputTokens) || 0));
      const outTok = Math.max(0, Math.round(Number(outputTokens) || 0));
      if (isMeasured) {
        stepMeasuredIn = inTok;
        stepMeasuredOut = outTok;
      } else {
        stepEstIn = inTok;
        stepEstOut = outTok;
      }
    } else if (typeof tokensUsed === "number" && tokensUsed >= 0) {
      const tot = Math.round(tokensUsed);
      if (isMeasured) {
        stepMeasuredIn = tot;
      } else {
        stepEstIn = tot;
      }
    } else if (turboIntent) {
      // Principle #11: Zero output tokens is NOT zero API usage — estimate remote decision input tokens honestly!
      stepEstIn = 320;
      stepEstOut = 0;
      isMeasured = false;
    } else if (key === "L4") {
      const estTotal = tokenMode === "max" ? MAX_VISION_TOKENS_PER_STEP : ECO_VISION_TOKENS_PER_STEP;
      stepEstIn = Math.round(estTotal * 0.86);
      stepEstOut = estTotal - stepEstIn;
      isMeasured = false;
    }

    this.measuredInputTokens += stepMeasuredIn;
    this.measuredOutputTokens += stepMeasuredOut;
    this.estimatedInputTokens += stepEstIn;
    this.estimatedOutputTokens += stepEstOut;

    if (typeof providerCostUsd === "number" && Number.isFinite(providerCostUsd) && providerCostUsd >= 0) {
      this.providerReportedCostUsd += providerCostUsd;
      this.hasProviderReportedCost = true;
    }

    const stepMeasuredTotal = stepMeasuredIn + stepMeasuredOut;
    const stepEstimatedTotal = stepEstIn + stepEstOut;
    const stepTokens = stepMeasuredTotal + stepEstimatedTotal;
    this.tokensUsed += stepTokens;

    if (ok) {
      const saved = Math.max(0, CLOUD_VIDEO_TOKENS_PER_STEP - stepTokens);
      this.tokensSaved += saved;
    }

    if (key !== "L4" && !turboIntent && ok) {
      this.savedUsd += CLOUD_STEP_BASELINE_USD;
      this.savedMs += Math.max(0, CLOUD_STEP_BASELINE_MS - ms);
    }

    // Never record raw typed text or secrets in timeline
    const safeAction = redactActionSummary(String(action || "")).slice(0, 96);
    const safeDetail = redactActionSummary(String(detail || "")).slice(0, 120);
    const resolvedStatus =
      verifyStatus ||
      (verified === true ? "verified" : ok ? "acknowledged" : "failed");
    const isVerified = verified !== null ? Boolean(verified) : resolvedStatus === "verified";
    if (isVerified) this.verifiedActions += 1;
    else if (resolvedStatus === "acknowledged") this.acknowledgedOnlyActions += 1;
    else if (resolvedStatus === "unknown") this.unknownOutcomeActions += 1;

    const entry = {
      at: new Date().toLocaleTimeString(),
      lane: key,
      processingScope: key === "L4" || turboIntent ? (isLocalModel ? "local_model" : "cloud_model") : "local_native",
      action: safeAction,
      ok: Boolean(ok),
      verified: isVerified,
      verifyStatus: resolvedStatus,
      elapsedMs: ms,
      receipt: formatReceipt({
        lane: key,
        elapsedMs: ms,
        turboIntent,
        isLocalModel,
        measuredTokens: isMeasured && stepMeasuredTotal > 0 ? stepMeasuredTotal : null,
        verifyStatus: verifyStatus || null,
      }),
      tokens: stepTokens,
      tokenSource: isUnavailable ? "unavailable" : stepTokens === 0 ? "zero_local" : isMeasured ? "measured" : "estimated",
      inputTokens: isUnavailable ? null : isMeasured ? stepMeasuredIn : stepEstIn,
      outputTokens: isUnavailable ? null : isMeasured ? stepMeasuredOut : stepEstOut,
      modelRequests: modReqs,
      decisionRequests: decReqs,
      detail: safeDetail,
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
    const measuredTotal = this.measuredInputTokens + this.measuredOutputTokens;
    const estimatedTotal = this.estimatedInputTokens + this.estimatedOutputTokens;
    return {
      telemetryBoundary: "skyfall_side_only",
      hostBoundaryNote:
        "Counts Skyfall-side inference only; host Antigravity conversation usage is separate.",
      totalActions: total,
      verifiedActions: this.verifiedActions,
      acknowledgedOnlyActions: this.acknowledgedOnlyActions,
      unknownOutcomeActions: this.unknownOutcomeActions,
      localActions: localCount,
      cloudOrModelActions: Math.max(0, total - localCount),
      zeroTokenPct: total ? Math.round((localCount / total) * 100) : 100,
      zeroModelRequestPct: total
        ? Math.round(((total - Math.min(total, this.modelRequests + this.decisionRequests)) / total) * 100)
        : 100,
      modelRequests: this.modelRequests,
      decisionRequests: this.decisionRequests,
      totalInferenceRequests: this.modelRequests + this.decisionRequests,
      measuredTokens: {
        input: this.measuredInputTokens,
        output: this.measuredOutputTokens,
        total: measuredTotal,
      },
      estimatedTokens: {
        input: this.estimatedInputTokens,
        output: this.estimatedOutputTokens,
        total: estimatedTotal,
      },
      unavailableUsageRequests: this.unavailableUsageRequests,
      providerReportedCostUsd: this.hasProviderReportedCost
        ? Number(this.providerReportedCostUsd.toFixed(6))
        : null,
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
