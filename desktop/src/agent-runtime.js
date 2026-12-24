"use strict";

/**
 * Phase 18 — Persistent Real-Time Agent Runtime & Zero-Token Escalation Policy (Upgrades 11–15 & Section 4).
 *
 * Implements:
 *  - Upgrade 11: Bounded RAM-only InteractiveSession (goal, app/window/tab, observation version,
 *    completed/pending actions, instruction revisions, verification results, remaining budget, wipe-on-end).
 *  - Upgrade 12: Typed ActionEnvelope validator + StreamedProposalAccumulator (rejects incomplete,
 *    malformed, expired, or stale-revision streamed proposals).
 *  - Upgrade 14: LocalMultiStepPlanner (deterministic multi-step decomposition, mechanical verified
 *    execution without per-step LLM calls, mismatch-only halt/replan, playbook compilation hook).
 *  - Upgrade 15: ContinuationGuard (maxActions, maxDurationMs, maxConsecutiveFailures,
 *    maxModelRequests, maxImageEgress, maxAuthorizedTokens + immediate stop on uncertainty,
 *    lost permissions, unexpected external effects, or user interruption).
 *  - Section 4: 7-Tier Zero-Token Intelligence Escalation Policy & Strict Zero-Cloud-Inference Mode.
 */

const { decomposeCompoundInstruction } = require("./instruction-stream");
const { computeStateId } = require("./phase7-guard");
const { LocalResultVerifier, redactActionSummary } = require("./safety-engine");
const { resolveResourceLocks } = require("./task-queue");
const { resolveOpenTarget } = require("./customer-intents");
const { classifyFocusTarget } = require("./verified-actions");
const {
  isDependentWrite,
  isDestinationEstablishing,
  captureDestinationBinding,
  compareDestinationBinding,
} = require("./destination-binding");

const PROPOSAL_CONTRACT_VERSION = "skyfall.proposal.v1";

const INTELLIGENCE_TIERS = Object.freeze({
  TIER_0_DETERMINISTIC: Object.freeze({ tier: 0, id: "deterministic_local", cloud: false, label: "Exact deterministic local command" }),
  TIER_1_SEMANTIC_NATIVE: Object.freeze({ tier: 1, id: "native_semantic", cloud: false, label: "Native UIA & Browser DOM discovery" }),
  TIER_2_LOCAL_PLAYBOOK: Object.freeze({ tier: 2, id: "local_playbook", cloud: false, label: "Verified local playbook" }),
  TIER_3_NATIVE_OCR: Object.freeze({ tier: 3, id: "native_ocr", cloud: false, label: "Native WinRT OCR & contextual resolution" }),
  TIER_4_LOCAL_DECIDER: Object.freeze({ tier: 4, id: "local_decider", cloud: false, label: "Offline local decision check" }),
  TIER_5_REMOTE_DECIDER: Object.freeze({ tier: 5, id: "remote_decider", cloud: true, label: "Budgeted remote decision model" }),
  TIER_6_REMOTE_PLANNER: Object.freeze({ tier: 6, id: "remote_planner", cloud: true, label: "Budgeted visual AI planning" }),
});

const VALID_RISK_CLASSES = new Set([
  "read_only",
  "routine",
  "elevated",
  "consequential",
  "hard_gate",
]);

const VALID_TARGET_KINDS = new Set([
  "dom",
  "uia",
  "ocr",
  "window",
  "system",
  "coords",
]);

const CONTINUATION_PRESETS = Object.freeze({
  eco: Object.freeze({
    maxActions: 24,
    maxDurationMs: 45_000,
    maxConsecutiveFailures: 3,
    maxModelRequests: 6,
    maxImageEgress: 12,
    maxAuthorizedTokens: 22_000,
  }),
  balanced: Object.freeze({
    maxActions: 40,
    maxDurationMs: 90_000,
    maxConsecutiveFailures: 3,
    maxModelRequests: 12,
    maxImageEgress: 30,
    maxAuthorizedTokens: 45_000,
  }),
  max: Object.freeze({
    maxActions: 60,
    maxDurationMs: 150_000,
    maxConsecutiveFailures: 4,
    maxModelRequests: 20,
    maxImageEgress: 60,
    maxAuthorizedTokens: 70_000,
  }),
});

/**
 * Map a router classification to its Section 4 Intelligence Tier.
 */
function classifyIntelligenceTier(route, { matchedWorkflow = false, turboActive = false } = {}) {
  if (matchedWorkflow) return INTELLIGENCE_TIERS.TIER_2_LOCAL_PLAYBOOK;
  if (!route) {
    return turboActive ? INTELLIGENCE_TIERS.TIER_5_REMOTE_DECIDER : INTELLIGENCE_TIERS.TIER_6_REMOTE_PLANNER;
  }
  if (route.lane === "L0" || route.lane === "L3") return INTELLIGENCE_TIERS.TIER_0_DETERMINISTIC;
  if (route.lane === "L1" || route.lane === "L2") return INTELLIGENCE_TIERS.TIER_1_SEMANTIC_NATIVE;
  if (route.lane === "L1.5") return INTELLIGENCE_TIERS.TIER_3_NATIVE_OCR;
  return INTELLIGENCE_TIERS.TIER_6_REMOTE_PLANNER;
}

/**
 * Upgrade 15: Bounded Automatic Continuation Guard.
 */
class ContinuationGuard {
  constructor({ now = () => Date.now(), overrides = {} } = {}) {
    this.now = now;
    this.overrides = { ...overrides };
    this.reset();
  }

  reset({ tokenMode = "eco", zeroCloudMode = false, overrides = {} } = {}) {
    const base = CONTINUATION_PRESETS[tokenMode] || CONTINUATION_PRESETS.eco;
    this.mode = CONTINUATION_PRESETS[tokenMode] ? tokenMode : "eco";
    this.zeroCloudMode = Boolean(zeroCloudMode);
    this.limits = {
      ...base,
      ...this.overrides,
      ...overrides,
      ...(this.zeroCloudMode
        ? { maxModelRequests: 0, maxImageEgress: 0, maxAuthorizedTokens: 0 }
        : {}),
    };
    this.startedAt = this.now();
    this.active = true;
    this.actionsUsed = 0;
    this.consecutiveFailures = 0;
    this.totalFailures = 0;
    this.modelRequestsUsed = 0;
    this.imageEgressUsed = 0;
    this.tokensUsed = 0;
    this.stopped = false;
    this.stopReason = null;
    this.stopCode = null;
    return this.status();
  }

  _trip(code, reason) {
    this.stopped = true;
    this.active = false;
    this.stopCode = code;
    this.stopReason = reason;
    return { allowed: false, code, reason };
  }

  checkCanContinue() {
    if (this.stopped) {
      return { allowed: false, code: this.stopCode, reason: this.stopReason };
    }
    const elapsed = Math.max(0, this.now() - this.startedAt);
    if (elapsed > this.limits.maxDurationMs) {
      return this._trip("max_duration_exceeded", `Task duration limit reached (${this.limits.maxDurationMs} ms).`);
    }
    if (this.consecutiveFailures >= this.limits.maxConsecutiveFailures) {
      return this._trip(
        "max_consecutive_failures",
        `Stopped after ${this.consecutiveFailures} consecutive action failures.`
      );
    }
    return { allowed: true, elapsedMs: elapsed };
  }

  consumeAction(count = 1) {
    const pre = this.checkCanContinue();
    if (!pre.allowed) return pre;
    const inc = Math.max(1, Math.floor(Number(count) || 1));
    if (this.actionsUsed + inc > this.limits.maxActions) {
      return this._trip("max_actions_exceeded", `Action budget reached (${this.limits.maxActions} actions).`);
    }
    this.actionsUsed += inc;
    return { allowed: true, actionsUsed: this.actionsUsed };
  }

  consumeModelRequest({ tokens = 0, images = 0, isRemote = true } = {}) {
    const pre = this.checkCanContinue();
    if (!pre.allowed) return pre;
    if (this.zeroCloudMode && isRemote) {
      return this._trip(
        "zero_cloud_mode_blocked",
        "Zero-Cloud Mode is active: remote model API requests are disabled."
      );
    }
    if (this.modelRequestsUsed + 1 > this.limits.maxModelRequests) {
      return this._trip(
        "max_model_requests_exceeded",
        `Model request ceiling reached (${this.limits.maxModelRequests} requests).`
      );
    }
    const imgInc = Math.max(0, Math.floor(Number(images) || 0));
    if (imgInc > 0 && this.imageEgressUsed + imgInc > this.limits.maxImageEgress) {
      return this._trip(
        "max_image_egress_exceeded",
        `Image egress ceiling reached (${this.limits.maxImageEgress} image(s)).`
      );
    }
    const tokInc = Math.max(0, Math.floor(Number(tokens) || 0));
    if (tokInc > 0 && this.tokensUsed + tokInc > this.limits.maxAuthorizedTokens) {
      return this._trip(
        "max_authorized_tokens_exceeded",
        `Authorized token budget reached (${this.limits.maxAuthorizedTokens} tokens).`
      );
    }
    this.modelRequestsUsed += 1;
    this.imageEgressUsed += imgInc;
    this.tokensUsed += tokInc;
    return {
      allowed: true,
      modelRequestsUsed: this.modelRequestsUsed,
      imageEgressUsed: this.imageEgressUsed,
      tokensUsed: this.tokensUsed,
    };
  }

  consumeImageEgress(images = 1, { isRemote = true } = {}) {
    const pre = this.checkCanContinue();
    if (!pre.allowed) return pre;
    if (this.zeroCloudMode && isRemote) {
      return this._trip("zero_cloud_mode_blocked", "Zero-Cloud Mode is active: remote image egress is disabled.");
    }
    const inc = Math.max(1, Math.floor(Number(images) || 1));
    if (this.imageEgressUsed + inc > this.limits.maxImageEgress) {
      return this._trip(
        "max_image_egress_exceeded",
        `Image egress ceiling reached (${this.limits.maxImageEgress} image(s)).`
      );
    }
    this.imageEgressUsed += inc;
    return { allowed: true, imageEgressUsed: this.imageEgressUsed };
  }

  recordOutcome({
    ok = true,
    uncertain = false,
    lostPermission = false,
    unexpectedEffect = false,
    interrupted = false,
    detail = "",
  } = {}) {
    if (interrupted) {
      return this._trip("user_interrupted", detail || "Stopped immediately on user interruption.");
    }
    if (lostPermission) {
      return this._trip("lost_permissions", detail || "Stopped immediately because required permissions or Privacy Shield changed.");
    }
    if (unexpectedEffect) {
      return this._trip("unexpected_external_effect", detail || "Stopped immediately due to an unexpected external window or UI change.");
    }
    if (uncertain) {
      return this._trip("uncertain_outcome", detail || "Stopped safely because the action outcome was uncertain.");
    }
    if (ok) {
      this.consecutiveFailures = 0;
      return { allowed: !this.stopped };
    }
    this.consecutiveFailures += 1;
    this.totalFailures += 1;
    if (this.consecutiveFailures >= this.limits.maxConsecutiveFailures) {
      return this._trip(
        "max_consecutive_failures",
        detail || `Stopped after ${this.consecutiveFailures} consecutive action failures.`
      );
    }
    return { allowed: !this.stopped, consecutiveFailures: this.consecutiveFailures };
  }

  remaining() {
    const elapsed = Math.max(0, this.now() - this.startedAt);
    return {
      actionsRemaining: Math.max(0, this.limits.maxActions - this.actionsUsed),
      durationRemainingMs: Math.max(0, this.limits.maxDurationMs - elapsed),
      failuresBeforeStop: Math.max(0, this.limits.maxConsecutiveFailures - this.consecutiveFailures),
      modelRequestsRemaining: Math.max(0, this.limits.maxModelRequests - this.modelRequestsUsed),
      imageEgressRemaining: Math.max(0, this.limits.maxImageEgress - this.imageEgressUsed),
      tokensRemaining: Math.max(0, this.limits.maxAuthorizedTokens - this.tokensUsed),
    };
  }

  status() {
    return {
      active: this.active && !this.stopped,
      mode: this.mode,
      zeroCloudMode: this.zeroCloudMode,
      limits: { ...this.limits },
      used: {
        actions: this.actionsUsed,
        durationMs: Math.max(0, this.now() - this.startedAt),
        consecutiveFailures: this.consecutiveFailures,
        totalFailures: this.totalFailures,
        modelRequests: this.modelRequestsUsed,
        imageEgress: this.imageEgressUsed,
        tokens: this.tokensUsed,
      },
      remaining: this.remaining(),
      stopped: this.stopped,
      stopCode: this.stopCode,
      stopReason: this.stopReason,
    };
  }
}

/**
 * Upgrade 12: Validate a typed ActionEnvelope.
 * Never permits incomplete, malformed, expired, or stale-revision proposals.
 */
function validateActionEnvelope(
  envelope,
  {
    now = Date.now(),
    minInstructionRevision = 1,
    maxInstructionRevision = null,
    currentObservationVersion = null,
    maxObservationLag = 5,
    maxTtlMs = 120_000,
    requireIdentity = false,
    currentTaskId = null,
  } = {}
) {
  const errors = [];
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return { valid: false, reason: "malformed_envelope", errors: ["Envelope must be a JSON object"] };
  }

  const taskId = typeof envelope.taskId === "string" ? envelope.taskId.trim() : "";
  const actionId = typeof envelope.actionId === "string" ? envelope.actionId.trim() : "";
  if (!taskId) errors.push("taskId is required");
  if (!actionId) errors.push("actionId is required");

  const obsVer = Number(envelope.observationVersion);
  if (!Number.isInteger(obsVer) || obsVer < 0) {
    errors.push("observationVersion must be a non-negative integer");
  } else if (
    currentObservationVersion !== null &&
    currentObservationVersion !== undefined &&
    Number.isInteger(currentObservationVersion) &&
    currentObservationVersion - obsVer > maxObservationLag
  ) {
    errors.push(`observationVersion ${obsVer} is stale (current ${currentObservationVersion})`);
  }

  const instrRev = Number(envelope.instructionRevision);
  if (!Number.isInteger(instrRev) || instrRev < 1) {
    errors.push("instructionRevision must be a positive integer");
  } else if (instrRev < minInstructionRevision) {
    errors.push(`instructionRevision ${instrRev} is obsolete (min ${minInstructionRevision})`);
  } else if (
    maxInstructionRevision !== null &&
    maxInstructionRevision !== undefined &&
    Number.isInteger(Number(maxInstructionRevision)) &&
    instrRev > Number(maxInstructionRevision)
  ) {
    errors.push(`instructionRevision ${instrRev} is ahead of current ${maxInstructionRevision}`);
  }

  if (requireIdentity) {
    if (!envelope.sessionId || typeof envelope.sessionId !== "string" || !String(envelope.sessionId).trim()) {
      errors.push("sessionId is required");
    }
    const gen = Number(envelope.sessionGeneration);
    if (!Number.isInteger(gen) || gen < 1) {
      errors.push("sessionGeneration is required");
    }
  }
  if (currentTaskId !== null && currentTaskId !== undefined && String(currentTaskId).trim()) {
    if (taskId !== String(currentTaskId).trim()) {
      errors.push(`taskId ${taskId || "(missing)"} does not match active task ${currentTaskId}`);
    }
  }

  const tgt = envelope.targetIdentity;
  if (!tgt || typeof tgt !== "object" || Array.isArray(tgt)) {
    errors.push("targetIdentity object is required");
  } else {
    if (!VALID_TARGET_KINDS.has(String(tgt.kind || ""))) {
      errors.push(`targetIdentity.kind must be one of ${Array.from(VALID_TARGET_KINDS).join(", ")}`);
    }
    const hasLocator =
      (typeof tgt.id === "string" && tgt.id.trim().length > 0) ||
      (typeof tgt.id === "number" && Number.isFinite(tgt.id)) ||
      (typeof tgt.label === "string" && tgt.label.trim().length > 0) ||
      tgt.kind === "system" ||
      (tgt.kind === "coords" && tgt.bounds && Number.isFinite(Number(tgt.bounds.x)) && Number.isFinite(Number(tgt.bounds.y)));
    if (!hasLocator) {
      errors.push("targetIdentity requires a non-empty id, label, or coordinates");
    }
  }

  if (!envelope.params || typeof envelope.params !== "object" || Array.isArray(envelope.params)) {
    errors.push("params object is required");
  }

  const riskClass = String(envelope.riskClass || "");
  if (!VALID_RISK_CLASSES.has(riskClass)) {
    errors.push(`riskClass must be one of ${Array.from(VALID_RISK_CLASSES).join(", ")}`);
  }

  const expiresAt = Number(envelope.expiresAt);
  if (!Number.isFinite(expiresAt)) {
    errors.push("expiresAt timestamp (ms) is required");
  } else if (expiresAt <= now) {
    errors.push("proposal has expired");
  } else if (expiresAt > now + maxTtlMs) {
    errors.push(`expiresAt exceeds maximum TTL (${maxTtlMs} ms)`);
  }

  const eff = envelope.expectedEffect;
  const validEffect =
    (typeof eff === "string" && eff.trim().length > 0) ||
    (eff && typeof eff === "object" && !Array.isArray(eff) && typeof eff.kind === "string" && eff.kind.trim().length > 0);
  if (!validEffect) {
    errors.push("expectedEffect is required");
  }

  if (errors.length > 0) {
    const isExpired = errors.includes("proposal has expired");
    const isStale = errors.some((e) => e.includes("stale") || e.includes("obsolete"));
    return {
      valid: false,
      reason: isExpired ? "expired_proposal" : isStale ? "stale_proposal" : "invalid_envelope",
      errors,
    };
  }

  return {
    valid: true,
    reason: null,
    errors: [],
    envelope: {
      ...(envelope.contractVersion ? { contractVersion: String(envelope.contractVersion) } : {}),
      ...(envelope.sessionId ? { sessionId: String(envelope.sessionId) } : {}),
      ...(Number.isInteger(Number(envelope.sessionGeneration)) ? { sessionGeneration: Number(envelope.sessionGeneration) } : {}),
      ...(envelope.cmdId ? { cmdId: String(envelope.cmdId) } : {}),
      taskId,
      actionId,
      observationVersion: obsVer,
      instructionRevision: instrRev,
      targetIdentity: { ...tgt },
      params: { ...envelope.params },
      riskClass,
      expiresAt,
      expectedEffect: typeof eff === "string" ? eff.trim() : { ...eff },
    },
  };
}

/**
 * Upgrade 12: Streamed NDJSON Action Proposal Accumulator.
 * Buffers chunked tokens safely; never emits incomplete lines or malformed JSON fragments.
 */
class StreamedProposalAccumulator {
  constructor({ maxBufferChars = 65_536, maxSeenIds = 512, validatorOpts = {} } = {}) {
    this.maxBufferChars = maxBufferChars;
    this.maxSeenIds = maxSeenIds;
    this.validatorOpts = validatorOpts;
    this.buffer = "";
    this.seenActionIds = new Set();
    this.emittedCount = 0;
    this.rejectedCount = 0;
    this.rejectedReasons = [];
  }

  hasSeenActionId(actionId) {
    const id = String(actionId || "").trim();
    return Boolean(id && this.seenActionIds.has(id));
  }

  markActionId(actionId) {
    const id = String(actionId || "").trim();
    if (!id) return false;
    if (this.seenActionIds.has(id)) return false;
    if (this.seenActionIds.size >= this.maxSeenIds) {
      const oldest = this.seenActionIds.values().next().value;
      if (oldest !== undefined) this.seenActionIds.delete(oldest);
    }
    this.seenActionIds.add(id);
    return true;
  }

  feed(chunkText, overrideOpts = {}) {
    return this.pushChunk(chunkText, overrideOpts);
  }

  pushChunk(chunkText, overrideOpts = {}) {
    this.buffer += String(chunkText ?? "");
    if (this.buffer.length > this.maxBufferChars) {
      this.buffer = "";
      this.rejectedCount++;
      this.rejectedReasons.push("buffer_overflow");
      return { validProposals: [], rejected: [{ reason: "buffer_overflow" }], hasPendingFragment: false };
    }

    const lines = this.buffer.split(/\r?\n/);
    // Keep the trailing unterminated fragment in buffer until newline or flushFinal()
    this.buffer = lines.pop() ?? "";

    const validProposals = [];
    const rejected = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        this.rejectedCount++;
        this.rejectedReasons.push("malformed_json");
        rejected.push({ reason: "malformed_json", snippet: trimmed.slice(0, 80) });
        continue;
      }
      const check = validateActionEnvelope(parsed, { ...this.validatorOpts, ...overrideOpts });
      if (!check.valid) {
        this.rejectedCount++;
        this.rejectedReasons.push(check.reason);
        rejected.push({ reason: check.reason, errors: check.errors });
        continue;
      }
      if (!this.markActionId(check.envelope.actionId)) {
        this.rejectedCount++;
        this.rejectedReasons.push("duplicate_proposal");
        rejected.push({ reason: "duplicate_proposal", actionId: check.envelope.actionId });
        continue;
      }
      this.emittedCount++;
      validProposals.push(check.envelope);
    }

    return {
      validProposals,
      rejected,
      hasPendingFragment: this.buffer.trim().length > 0,
    };
  }

  /**
   * Finalize stream: any remaining incomplete/unterminated JSON fragment in `buffer` is
   * rejected rather than executed.
   */
  flushFinal(overrideOpts = {}) {
    const rem = this.buffer.trim();
    this.buffer = "";
    if (!rem) {
      return { validProposals: [], rejected: [] };
    }
    let parsed;
    try {
      parsed = JSON.parse(rem);
    } catch {
      this.rejectedCount++;
      this.rejectedReasons.push("incomplete_stream_fragment");
      return { validProposals: [], rejected: [{ reason: "incomplete_stream_fragment", snippet: rem.slice(0, 80) }] };
    }
    const check = validateActionEnvelope(parsed, { ...this.validatorOpts, ...overrideOpts });
    if (!check.valid) {
      this.rejectedCount++;
      this.rejectedReasons.push(check.reason);
      return { validProposals: [], rejected: [{ reason: check.reason, errors: check.errors }] };
    }
    if (!this.markActionId(check.envelope.actionId)) {
      this.rejectedCount++;
      this.rejectedReasons.push("duplicate_proposal");
      return { validProposals: [], rejected: [{ reason: "duplicate_proposal", actionId: check.envelope.actionId }] };
    }
    this.emittedCount++;
    return { validProposals: [check.envelope], rejected: [] };
  }

  reset() {
    this.buffer = "";
    this.seenActionIds.clear();
    this.activeSessionId = null;
    this.activeSessionGeneration = null;
  }

  resetForSession(sessionId, sessionGeneration = 1) {
    this.buffer = "";
    this.seenActionIds.clear();
    this.activeSessionId = sessionId ? String(sessionId) : null;
    this.activeSessionGeneration = Number.isInteger(Number(sessionGeneration)) ? Number(sessionGeneration) : 1;
  }
}

/**
 * Derive an executable `CommandExecutor` wire command strictly from a validated `skyfall.proposal.v1`
 * envelope so unvalidated raw fields on `cmd` cannot bypass envelope validation.
 */
function deriveCommandFromValidatedEnvelope(validatedEnvelope, rawCmd = null) {
  const p = validatedEnvelope.params || {};
  const tgt = validatedEnvelope.targetIdentity || {};
  const derived = {
    cmd_id: validatedEnvelope.actionId,
    line: String(p.line || ""),
    seq: Number.isInteger(Number(p.seq)) ? Number(p.seq) : validatedEnvelope.observationVersion,
    frame_seq: validatedEnvelope.observationVersion,
    mode: String(p.mode || "background"),
  };
  if (tgt.kind === "uia" && tgt.table !== undefined && tgt.n !== undefined) {
    derived.element = { table: String(tgt.table), n: Number(tgt.n) };
    if (tgt.axOnly || p.axOnly) derived.ax_only = true;
  } else if (p.element && p.element.table !== undefined && p.element.n !== undefined) {
    derived.element = { table: String(p.element.table), n: Number(p.element.n) };
    if (p.axOnly) derived.ax_only = true;
  }
  if (tgt.kind === "coords" && tgt.bounds && Number.isFinite(Number(tgt.bounds.x)) && Number.isFinite(Number(tgt.bounds.y))) {
    derived.target = { x: Number(tgt.bounds.x), y: Number(tgt.bounds.y) };
  } else if (p.target && Number.isFinite(Number(p.target.x)) && Number.isFinite(Number(p.target.y))) {
    derived.target = { x: Number(p.target.x), y: Number(p.target.y) };
  }
  if (p.hasImage && rawCmd && typeof rawCmd.image === "string") {
    derived.image = rawCmd.image;
  }
  return derived;
}

/**
 * Upgrade 12: Production 1-to-1 Python-to-Desktop `computer.commands` Proposal Batch Validator & Binder.
 */
function bindAndValidateBrainCommandBatch(
  data,
  {
    accumulator = null,
    sessionId = null,
    sessionGeneration = null,
    minInstructionRevision = 1,
    maxInstructionRevision = null,
    currentObservationVersion = null,
    maxObservationLag = 5,
    requireProposals = true,
    currentTaskId = null,
    now = Date.now(),
  } = {}
) {
  const cmds = data && Array.isArray(data.cmds) ? data.cmds : [];
  if (!cmds.length) {
    return { ok: true, empty: true, derivedCmds: [], validatedEnvelopes: [] };
  }

  const acc = accumulator || new StreamedProposalAccumulator();
  let candidateEnvelopes = null;

  if (data && typeof data.proposalChunk === "string") {
    const fed = acc.pushChunk(data.proposalChunk, {
      now,
      minInstructionRevision,
      maxInstructionRevision,
      currentObservationVersion,
      maxObservationLag,
      requireIdentity: requireProposals,
      currentTaskId,
    });
    if (fed.rejected.length > 0 || fed.hasPendingFragment || !fed.validProposals.length) {
      const reason =
        (fed.rejected[0] && fed.rejected[0].reason) ||
        (fed.hasPendingFragment ? "incomplete_stream_fragment" : "empty_proposal_stream");
      return { ok: false, reason, derivedCmds: [] };
    }
    candidateEnvelopes = fed.validProposals;
  } else if (data && Array.isArray(data.envelopes)) {
    if (data.proposalContract && data.proposalContract !== PROPOSAL_CONTRACT_VERSION) {
      return { ok: false, reason: `unsupported_proposal_contract:${data.proposalContract}`, derivedCmds: [] };
    }
    candidateEnvelopes = data.envelopes;
  }

  if (!candidateEnvelopes) {
    if (requireProposals) {
      return { ok: false, reason: "missing_proposal_envelope", derivedCmds: [] };
    }
    const converted = [];
    for (const c of cmds) {
      const lineStr = String((c && c.line) || "").trim();
      const modeStr = String((c && c.mode) || "background");
      const isSafeLegacy =
        modeStr === "dry-run" ||
        modeStr === "guide" ||
        /^release(?:\s+mouse)?$/i.test(lineStr) ||
        /^inspect\b/i.test(lineStr) ||
        /^wait\b/i.test(lineStr);
      if (!isSafeLegacy) {
        return { ok: false, reason: "legacy_unvalidated_mutation_refused", derivedCmds: [] };
      }
      converted.push({ ...c });
    }
    return { ok: true, legacyConverted: true, derivedCmds: converted, validatedEnvelopes: [] };
  }

  if (candidateEnvelopes.length !== cmds.length) {
    return {
      ok: false,
      reason: `proposal_count_mismatch:${candidateEnvelopes.length}_vs_${cmds.length}`,
      derivedCmds: [],
    };
  }

  const alreadyMarkedViaStream = Boolean(data && typeof data.proposalChunk === "string");
  const validatedBatch = [];
  const batchIds = new Set();

  for (let i = 0; i < cmds.length; i++) {
    const rawCmd = cmds[i];
    const rawEnv = candidateEnvelopes[i];
    if (!rawCmd || typeof rawCmd !== "object") {
      return { ok: false, reason: "malformed_command_item", derivedCmds: [] };
    }

    const check = alreadyMarkedViaStream
      ? { valid: true, envelope: rawEnv }
      : validateActionEnvelope(rawEnv, {
          now,
          minInstructionRevision,
          maxInstructionRevision,
          currentObservationVersion,
          maxObservationLag,
          requireIdentity: requireProposals,
          currentTaskId,
        });
    if (!check.valid) {
      return { ok: false, reason: check.reason || "invalid_envelope", errors: check.errors, derivedCmds: [] };
    }
    const env = check.envelope;

    if (env.contractVersion && env.contractVersion !== PROPOSAL_CONTRACT_VERSION) {
      return { ok: false, reason: `unsupported_contract_version:${env.contractVersion}`, derivedCmds: [] };
    }
    if (requireProposals) {
      if (!env.sessionId || !sessionId || String(env.sessionId) !== String(sessionId)) {
        return { ok: false, reason: env.sessionId ? "session_id_mismatch" : "missing_session_identity", derivedCmds: [] };
      }
      if (
        sessionGeneration === null ||
        sessionGeneration === undefined ||
        env.sessionGeneration === undefined ||
        Number(env.sessionGeneration) !== Number(sessionGeneration)
      ) {
        return {
          ok: false,
          reason: env.sessionGeneration === undefined ? "missing_session_identity" : "session_generation_mismatch",
          derivedCmds: [],
        };
      }
      if (currentTaskId !== null && currentTaskId !== undefined && String(currentTaskId).trim()) {
        if (String(env.taskId) !== String(currentTaskId).trim()) {
          return { ok: false, reason: "task_id_mismatch", derivedCmds: [] };
        }
      } else {
        return { ok: false, reason: "missing_active_task", derivedCmds: [] };
      }
    } else {
      if (sessionId && env.sessionId && String(env.sessionId) !== String(sessionId)) {
        return { ok: false, reason: "session_id_mismatch", derivedCmds: [] };
      }
      if (
        sessionGeneration !== null &&
        sessionGeneration !== undefined &&
        env.sessionGeneration !== undefined &&
        Number(env.sessionGeneration) !== Number(sessionGeneration)
      ) {
        return { ok: false, reason: "session_generation_mismatch", derivedCmds: [] };
      }
    }

    const cmdId = String(rawCmd.cmd_id || "").trim();
    if (!cmdId || env.actionId !== cmdId || (env.cmdId && env.cmdId !== cmdId)) {
      return { ok: false, reason: "action_id_cmd_id_mismatch", derivedCmds: [] };
    }
    if (batchIds.has(cmdId) || (!alreadyMarkedViaStream && acc.hasSeenActionId(cmdId))) {
      return { ok: false, reason: "duplicate_proposal", derivedCmds: [] };
    }
    batchIds.add(cmdId);

    const cmdFrameSeq = Number(rawCmd.frame_seq ?? rawCmd.seq ?? -1);
    if (Number.isFinite(cmdFrameSeq) && cmdFrameSeq >= 0 && env.observationVersion !== cmdFrameSeq) {
      return { ok: false, reason: "observation_version_frame_seq_mismatch", derivedCmds: [] };
    }

    const envLine = typeof env.params.line === "string" ? env.params.line : "";
    if (!envLine || envLine !== String(rawCmd.line || "")) {
      return { ok: false, reason: "command_line_parameter_mismatch", derivedCmds: [] };
    }
    if (env.params.mode && rawCmd.mode && String(env.params.mode) !== String(rawCmd.mode)) {
      return { ok: false, reason: "command_mode_mismatch", derivedCmds: [] };
    }
    if (Boolean(env.params.axOnly) !== Boolean(rawCmd.ax_only)) {
      return { ok: false, reason: "ax_only_parameter_mismatch", derivedCmds: [] };
    }
    if (rawCmd.element) {
      const et = env.targetIdentity;
      if (
        !et ||
        et.kind !== "uia" ||
        String(et.table) !== String(rawCmd.element.table) ||
        Number(et.n) !== Number(rawCmd.element.n)
      ) {
        return { ok: false, reason: "element_target_mismatch", derivedCmds: [] };
      }
    } else if (rawCmd.target) {
      const ct = env.targetIdentity;
      if (
        !ct ||
        ct.kind !== "coords" ||
        !ct.bounds ||
        Number(ct.bounds.x) !== Number(rawCmd.target.x) ||
        Number(ct.bounds.y) !== Number(rawCmd.target.y)
      ) {
        return { ok: false, reason: "coordinate_target_mismatch", derivedCmds: [] };
      }
    }

    validatedBatch.push({ env, rawCmd });
  }

  if (!alreadyMarkedViaStream) {
    for (const { env } of validatedBatch) {
      acc.markActionId(env.actionId);
    }
  }

  const derivedCmds = validatedBatch.map(({ env, rawCmd }) => deriveCommandFromValidatedEnvelope(env, rawCmd));
  return {
    ok: true,
    derivedCmds,
    validatedEnvelopes: validatedBatch.map((x) => x.env),
  };
}

/**
 * Upgrade 14: Production Deterministic Local Replanner.
 */
function createProductionLocalReplanner({ planner } = {}) {
  return async function productionLocalReplan({
    failedStep,
    freshState,
    verification,
    res,
    completedSteps = [],
    attempt = 1,
  } = {}) {
    if (!failedStep || !failedStep.route || !planner) return null;
    if (verification && (verification.status === "unknown" || verification.status === "acknowledged")) {
      return null;
    }
    if (res && res.partialProgress && Number(res.partialProgress.insertedChars || 0) > 0) {
      return null;
    }

    const route = failedStep.route;
    const errCode = String((res && res.error) || "").toLowerCase();

    if (
      (route.kind === "focus_app" || route.kind === "switch_window") &&
      (errCode === "window_not_found" || errCode === "window_not_open" || (verification && verification.status === "failed"))
    ) {
      const query = String(route.query || route.target || "").trim();
      if (!query) return null;

      const targetClass = classifyFocusTarget(query, { command: failedStep.command || "" });
      const originalIsApp = targetClass.targetType === "app" || targetClass.isExplicitApp;

      // Explicit tab requests may recover by selecting a uniquely matching tab.
      // Application requests must never become a browser-tab selection.
      if (!originalIsApp && route.kind !== "focus_app") {
        const tabs = freshState && Array.isArray(freshState.browserTabs) ? freshState.browserTabs : [];
        if (tabs.length > 0) {
          const qLow = query.toLowerCase();
          const tabHits = tabs.filter(
            (t) =>
              String(t.title || "").toLowerCase().includes(qLow) ||
              String(t.url || "").toLowerCase().includes(qLow)
          );
          if (tabHits.length === 1 && Number.isInteger(Number(tabHits[0].index))) {
            const replacement = planner.createPlan(`switch to tab ${Number(tabHits[0].index)}`);
            if (replacement && replacement.ok) {
              replacement.originalGoal = failedStep.command;
              replacement.originalRoute = route;
              replacement.originalTargetType = targetClass.targetType;
            }
            return replacement;
          }
          if (tabHits.length > 1) return null;
        }
      }

      if (originalIsApp) {
        const openWins = freshState && Array.isArray(freshState.openWindows) ? freshState.openWindows : [];
        const qLow = query.toLowerCase();
        const processHits = openWins.filter((w) => {
          const app = String(w.appName || "").toLowerCase();
          return app && (app === qLow || app.includes(qLow) || qLow.includes(app));
        });
        if (processHits.length > 1) return null;
      }

      if (errCode === "window_not_found" || errCode === "window_not_open") {
        const openPlan = resolveOpenTarget(query);
        if (openPlan && (openPlan.kind === "builtin_app" || openPlan.kind === "folder" || openPlan.kind === "shortcut")) {
          const replacement = planner.createPlan(`open ${query}`);
          if (replacement && replacement.ok) {
            replacement.originalGoal = failedStep.command;
            replacement.originalRoute = route;
            replacement.originalTargetType = "app";
            replacement.steps = (replacement.steps || []).map((s) => ({
              ...s,
              originalRoute: route,
              originalCommand: failedStep.command,
              originalTargetType: "app",
            }));
          }
          return replacement;
        }
      }
      return null;
    }

    if (
      route.kind === "uia_click_named" &&
      (errCode === "control_not_found" || errCode === "target_not_found" || errCode === "foreground_mismatch")
    ) {
      const openWins = freshState && Array.isArray(freshState.openWindows) ? freshState.openWindows : [];
      const priorOpenStep = [...completedSteps]
        .reverse()
        .find((s) => s.ok && s.verified && s.result && s.result.appName);
      if (priorOpenStep && openWins.length > 0 && attempt === 1) {
        const intendedApp = String(priorOpenStep.result.appName || "").trim();
        const curApp = String((freshState && freshState.appName) || "").trim();
        const stillExists = openWins.filter(
          (w) => String(w.appName || "").toLowerCase() === intendedApp.toLowerCase()
        );
        if (intendedApp && curApp.toLowerCase() !== intendedApp.toLowerCase() && stillExists.length === 1) {
          return planner.createPlan(`switch to ${intendedApp}, then ${failedStep.command}`);
        }
      }
      const els = freshState && Array.isArray(freshState.elements) ? freshState.elements : [];
      const targetName = String(route.query || route.name || "").trim().toLowerCase();
      if (targetName && els.length > 0) {
        const hits = els.filter((e) => e.enabled !== false && String(e.title || "").toLowerCase().includes(targetName));
        if (hits.length === 1 && Number.isInteger(Number(hits[0].n))) {
          return planner.createPlan(`click #${Number(hits[0].n)}`);
        }
      }
    }

    return null;
  };
}

/**
 * Upgrade 11: Persistent Bounded RAM-Only Interactive Session Manager.
 * Never persists sensitive session context to disk; discards all state on `endSession()`.
 */
class InteractiveSessionManager {
  constructor({
    maxCompletedActions = 32,
    maxPendingActions = 24,
    maxRevisions = 16,
    maxVerifications = 24,
    now = () => Date.now(),
  } = {}) {
    this.maxCompletedActions = maxCompletedActions;
    this.maxPendingActions = maxPendingActions;
    this.maxRevisions = maxRevisions;
    this.maxVerifications = maxVerifications;
    this.now = now;
    this.generation = 1;
    this.guard = new ContinuationGuard({ now });
    this._initEmptyState("default");
  }

  _initEmptyState(sessionId = "default") {
    this.state = {
      sessionId: String(sessionId || "default"),
      generation: this.generation,
      instructionRevision: 0,
      active: false,
      startedAt: null,
      updatedAt: null,
      goal: "",
      currentContext: {
        appName: "",
        windowTitle: "",
        hwnd: 0,
        tabId: null,
        tabTitle: "",
        displayId: null,
      },
      currentObservation: {
        version: 0,
        stateId: "",
        timestampMs: 0,
      },
      completedActions: [],
      pendingActions: [],
      instructionRevisions: [],
      verificationResults: [],
    };
  }

  currentRevision() {
    return Math.max(1, Number(this.state.instructionRevision) || 1);
  }

  startSession({
    sessionId = `sess_${this.now().toString(36)}`,
    goal = "",
    tokenMode = "eco",
    zeroCloudMode = false,
    budgetOverrides = {},
  } = {}) {
    this.generation += 1;
    this._initEmptyState(sessionId);
    const ts = this.now();
    const safeGoal = redactActionSummary(goal).slice(0, 300);
    this.state.active = true;
    this.state.startedAt = ts;
    this.state.updatedAt = ts;
    this.state.goal = safeGoal;
    if (safeGoal) {
      this.state.instructionRevision = 1;
    }
    this.guard.reset({ tokenMode, zeroCloudMode, overrides: budgetOverrides });
    return this.snapshot();
  }

  updateGoal(goal, { requestId = "", revision = null, status = "final" } = {}) {
    if (!this.state.active) {
      this.startSession({ goal: "" });
    }
    const cleanGoal = redactActionSummary(goal).slice(0, 300);
    this.state.goal = cleanGoal;
    this.state.updatedAt = this.now();
    this.state.instructionRevision += 1;
    const monoRev = this.state.instructionRevision;
    this.state.instructionRevisions.push({
      revisionId: monoRev,
      requestId: String(requestId || `req_${monoRev}`),
      revision: revision !== null && revision !== undefined ? Math.max(1, Number(revision) || 1) : monoRev,
      status: status === "partial" ? "partial" : "final",
      summary: cleanGoal.slice(0, 120),
      at: this.state.updatedAt,
    });
    while (this.state.instructionRevisions.length > this.maxRevisions) {
      this.state.instructionRevisions.shift();
    }
    return this.snapshot();
  }

  updateObservation(obs = {}) {
    const ts = this.now();
    this.state.updatedAt = ts;
    const version = Number.isInteger(obs.version)
      ? obs.version
      : this.state.currentObservation.version + 1;
    const stateId = obs.stateId || computeStateId(obs);
    this.state.currentObservation = {
      version,
      stateId: String(stateId || ""),
      timestampMs: Number(obs.timestampMs) || ts,
    };
    if (obs.appName !== undefined || obs.foreground?.appName !== undefined) {
      this.state.currentContext.appName = String(obs.appName ?? obs.foreground?.appName ?? "").slice(0, 80);
    }
    if (obs.windowTitle !== undefined || obs.foreground?.windowTitle !== undefined) {
      this.state.currentContext.windowTitle = String(obs.windowTitle ?? obs.foreground?.windowTitle ?? "").slice(0, 140);
    }
    if (obs.hwnd !== undefined || obs.foreground?.hwnd !== undefined) {
      this.state.currentContext.hwnd = Number(obs.hwnd ?? obs.foreground?.hwnd) || 0;
    }
    if (obs.tabId !== undefined || obs.dom?.tabId !== undefined) {
      this.state.currentContext.tabId = obs.tabId ?? obs.dom?.tabId ?? null;
    }
    if (obs.tabTitle !== undefined || obs.dom?.title !== undefined) {
      this.state.currentContext.tabTitle = String(obs.tabTitle ?? obs.dom?.title ?? "").slice(0, 140);
    }
    if (obs.displayId !== undefined) {
      this.state.currentContext.displayId = obs.displayId;
    }
    return this.state.currentObservation;
  }

  enqueuePendingAction({ actionId, command, lockKeys = [] }) {
    const id = String(actionId || `act_${this.now()}_${Math.random().toString(36).slice(2, 6)}`);
    if (this.state.pendingActions.length >= this.maxPendingActions) {
      this.state.pendingActions.shift();
    }
    this.state.pendingActions.push({
      actionId: id,
      command: redactActionSummary(command).slice(0, 160),
      lockKeys: Array.isArray(lockKeys) ? [...lockKeys] : [],
      enqueuedAt: this.now(),
    });
    this.state.updatedAt = this.now();
    return id;
  }

  completeAction({
    actionId,
    command = "",
    lane = "L0",
    ok = true,
    elapsedMs = 0,
    verified = null,
    verifyStatus = null,
    verifySignal = "local",
    verifyDetail = "",
  } = {}) {
    const ts = this.now();
    this.state.updatedAt = ts;
    if (actionId) {
      this.state.pendingActions = this.state.pendingActions.filter((p) => p.actionId !== actionId);
    }
    const isVerified = verified === null ? false : Boolean(verified);
    const statusLabel =
      verifyStatus ||
      (isVerified ? "verified" : ok ? "acknowledged" : "failed");
    const safeCmd = redactActionSummary(command).slice(0, 160);
    const safeDetail = redactActionSummary(verifyDetail).slice(0, 120);

    this.state.completedActions.push({
      actionId: String(actionId || `act_${this.state.completedActions.length + 1}`),
      command: safeCmd,
      lane: String(lane || "L0"),
      ok: Boolean(ok),
      elapsedMs: Math.max(0, Math.round(Number(elapsedMs) || 0)),
      verified: isVerified,
      verifyStatus: statusLabel,
      completedAt: ts,
    });
    while (this.state.completedActions.length > this.maxCompletedActions) {
      this.state.completedActions.shift();
    }

    this.state.verificationResults.push({
      actionId: String(actionId || ""),
      verified: isVerified,
      status: statusLabel,
      signal: String(verifySignal || "local"),
      detail: safeDetail,
      at: ts,
    });
    while (this.state.verificationResults.length > this.maxVerifications) {
      this.state.verificationResults.shift();
    }
  }

  cancelPendingActions(reason = "cancelled") {
    const dropped = this.state.pendingActions.length;
    this.state.pendingActions = [];
    this.state.updatedAt = this.now();
    this.guard.recordOutcome({ interrupted: true, detail: `Cancelled (${reason})` });
    return dropped;
  }

  /**
   * Discard all sensitive RAM-only session context immediately when the session ends.
   */
  endSession(reason = "ended") {
    this.generation += 1;
    this._initEmptyState("default");
    this.guard.active = false;
    this.guard.stopped = true;
    this.guard.stopCode = "session_ended";
    this.guard.stopReason = reason;
    return { ok: true, ended: true, generation: this.generation };
  }

  snapshot() {
    return {
      sessionId: this.state.sessionId,
      generation: this.state.generation,
      instructionRevision: this.state.instructionRevision,
      active: this.state.active,
      startedAt: this.state.startedAt,
      updatedAt: this.state.updatedAt,
      goal: this.state.goal,
      currentContext: { ...this.state.currentContext },
      currentObservation: { ...this.state.currentObservation },
      completedCount: this.state.completedActions.length,
      pendingCount: this.state.pendingActions.length,
      completedActions: this.state.completedActions.map((a) => ({ ...a })),
      pendingActions: this.state.pendingActions.map((a) => ({ ...a })),
      instructionRevisions: this.state.instructionRevisions.map((r) => ({ ...r })),
      verificationResults: this.state.verificationResults.map((v) => ({ ...v })),
      budget: this.guard.status(),
    };
  }
}

/**
 * Upgrade 14: Local Multi-Step Planner & Mechanical Step Executor.
 * Decomposes compound commands deterministically, executes & verifies mechanically
 * with 0 model requests, and supports bounded fresh-state replanning on mismatch.
 */
class LocalMultiStepPlanner {
  constructor({ classify, workflows = null, sessionManager = null, verifier = null } = {}) {
    this.classify = classify;
    this.workflows = workflows;
    this.sessionManager = sessionManager;
    this.verifier = verifier || new LocalResultVerifier();
    this.defaultReplan = createProductionLocalReplanner({ planner: this });
  }

  createPlan(rawGoal, { activeApp = "" } = {}) {
    const cleanGoal = String(rawGoal || "").trim();
    if (!cleanGoal) {
      return { ok: false, error: "empty_goal", steps: [], requiresModelPlanner: false };
    }

    // 1) Tier 2: Check saved/compiled 0-token playbooks first
    if (this.workflows && typeof this.workflows.match === "function") {
      const wfMatch = this.workflows.match(cleanGoal);
      if (wfMatch) {
        const steps = wfMatch.resolvedSteps.map((cmd, idx) => {
          const route = this.classify ? this.classify(cmd) : null;
          return {
            stepIndex: idx,
            command: cmd,
            route,
            tier: INTELLIGENCE_TIERS.TIER_2_LOCAL_PLAYBOOK,
            lockKeys: resolveResourceLocks(route, { activeApp, command: cmd }),
            deterministic: Boolean(route && route.lane !== "L4"),
          };
        });
        return {
          ok: true,
          origin: "playbook",
          playbookName: wfMatch.workflow.name,
          isMultiStep: steps.length > 1,
          hasSequentialDependency: true,
          requiresModelPlanner: false,
          steps,
        };
      }
    }

    // 2) Tier 0/1/3: Deterministic multi-clause decomposition
    const decomposed = decomposeCompoundInstruction(cleanGoal, {
      classify: this.classify,
      status: "final",
    });

    const steps = decomposed.clauses.map((c, idx) => {
      const route = c.route;
      const tier = classifyIntelligenceTier(route);
      return {
        stepIndex: idx,
        command: c.text,
        route,
        tier,
        safetyOk: Boolean(c.safety && c.safety.ok),
        blockedReason: c.safety ? c.safety.blockedReason : null,
        lockKeys: resolveResourceLocks(route, { activeApp, command: c.text }),
        deterministic: Boolean(c.safety && c.safety.ok && route && route.lane !== "L4"),
      };
    });

    const hasBlocked = steps.some((s) => !s.safetyOk);
    const requiresModelPlanner = !hasBlocked && steps.some((s) => !s.route || s.route.lane === "L4");

    return {
      ok: !hasBlocked,
      origin: "local_decomposition",
      isMultiStep: steps.length > 1,
      hasSequentialDependency: decomposed.hasSequentialDependency,
      requiresModelPlanner,
      blockedReason: hasBlocked ? steps.find((s) => !s.safetyOk)?.blockedReason : null,
      steps,
    };
  }

  /**
   * Execute a local deterministic plan mechanically with per-step verification,
   * ContinuationGuard enforcement, CancellationToken support, and auto-playbook recording.
   */
  async executePlan(
    planOrGoal,
    {
      executeStep,
      readState = null,
      replan = undefined,
      replanIsModel = false,
      maxReplans = 2,
      token = null,
      zeroCloudMode = false,
      tokenMode = "eco",
      budgetOverrides = {},
    } = {}
  ) {
    const activeReplanner = replan !== undefined ? replan : this.defaultReplan;
    const plan =
      typeof planOrGoal === "string" ? this.createPlan(planOrGoal) : planOrGoal;
    if (!plan || !plan.ok) {
      return {
        ok: false,
        error: (plan && (plan.blockedReason || plan.error)) || "invalid_plan",
        stepsCompleted: 0,
        modelRequests: 0,
        results: [],
      };
    }

    if (plan.requiresModelPlanner && zeroCloudMode) {
      return {
        ok: false,
        error: "zero_cloud_mode_active",
        zeroCloudBlocked: true,
        needsReplan: false,
        stepsCompleted: 0,
        modelRequests: 0,
        results: [],
        reply:
          "Zero-Cloud Mode is active: one or more steps cannot be resolved deterministically by local Windows/DOM lanes, and remote AI planning is disabled.",
      };
    }

    const session = this.sessionManager || new InteractiveSessionManager();
    const goalSummary = plan.steps.map((s) => s.command).join(" -> ");
    if (!session.state.active) {
      session.startSession({
        goal: goalSummary,
        tokenMode,
        zeroCloudMode,
        budgetOverrides,
      });
    } else {
      session.updateGoal(goalSummary);
      if (
        session.guard.stopped ||
        (zeroCloudMode && !session.guard.zeroCloudMode) ||
        Object.keys(budgetOverrides || {}).length > 0
      ) {
        session.guard.reset({ tokenMode, zeroCloudMode, overrides: budgetOverrides });
      }
    }

    const expectedGeneration = session.state.generation;
    const isInterrupted = () =>
      Boolean((token && token.cancelled) || session.state.generation !== expectedGeneration);

    const abortCancelled = (reason = "cancelled", stepResults = []) => {
      session.cancelPendingActions(reason);
      return {
        ok: false,
        error: session.state.generation !== expectedGeneration ? "session_generation_invalidated" : "cancelled",
        cancelled: true,
        stepsCompleted: stepResults.filter((r) => r.ok).length,
        modelRequests: session.guard.modelRequestsUsed,
        budget: session.guard.status(),
        results: stepResults,
      };
    };

    if (isInterrupted()) {
      return abortCancelled((token && token.reason) || "cancelled", []);
    }

    const stepResults = [];
    let destinationBinding = null;
    let needsReplan = false;
    let replanReason = null;
    let replansUsed = 0;
    let pendingQueue = [...plan.steps];

    while (pendingQueue.length > 0) {
      const step = pendingQueue.shift();

      if (isInterrupted()) {
        return abortCancelled((token && token.reason) || "cancelled", stepResults);
      }

      if (!step.deterministic) {
        needsReplan = true;
        replanReason = `Step ${step.stepIndex + 1} ("${redactActionSummary(step.command)}") requires visual planning`;
        if (typeof activeReplanner === "function" && replansUsed < maxReplans && !session.guard.stopped) {
          const freshForReplan = typeof readState === "function" ? await readState().catch(() => null) : null;
          if (isInterrupted()) return abortCancelled("cancelled_during_replan_read", stepResults);
          if (freshForReplan) session.updateObservation(freshForReplan);
          if (replanIsModel) {
            const modCharge = session.guard.consumeModelRequest({ tokens: 0, images: freshForReplan ? 1 : 0, isRemote: true });
            if (!modCharge.allowed) {
              return {
                ok: false,
                verified: false,
                verifyStatus: "failed",
                error: modCharge.code,
                budgetStopped: true,
                stopReason: modCharge.reason,
                stepsCompleted: stepResults.filter((r) => r.ok).length,
                modelRequests: session.guard.modelRequestsUsed,
                budget: session.guard.status(),
                results: stepResults,
                reply: modCharge.reason,
              };
            }
          }
          replansUsed++;
          const remainingBefore = [...pendingQueue];
          const replacement = await activeReplanner({
            failedStep: step,
            freshState: freshForReplan,
            completedSteps: [...stepResults],
            remainingSteps: remainingBefore,
            attempt: replansUsed,
          });
          if (isInterrupted()) return abortCancelled("cancelled_during_replan", stepResults);
          const nextPlan = typeof replacement === "string" ? this.createPlan(replacement) : replacement;
          if (nextPlan && nextPlan.ok && Array.isArray(nextPlan.steps) && nextPlan.steps.length > 0) {
            needsReplan = false;
            replanReason = null;
            const preserveOriginal = Boolean(nextPlan.originalRoute || (nextPlan.steps[0] && nextPlan.steps[0].originalRoute));
            const tagged = preserveOriginal
              ? nextPlan.steps.map((s) => ({
                  ...s,
                  originalRoute: s.originalRoute || nextPlan.originalRoute || step.route,
                  originalCommand: s.originalCommand || nextPlan.originalGoal || step.command,
                  originalTargetType: s.originalTargetType || nextPlan.originalTargetType || null,
                }))
              : nextPlan.steps;
            pendingQueue = nextPlan.replacesAllRemaining ? tagged : [...tagged, ...remainingBefore];
            continue;
          }
        }
        break;
      }

      const budgetCheck = session.guard.consumeAction(1);
      if (!budgetCheck.allowed) {
        return {
          ok: false,
          error: budgetCheck.code,
          budgetStopped: true,
          stopReason: budgetCheck.reason,
          stepsCompleted: stepResults.filter((r) => r.ok).length,
          modelRequests: session.guard.modelRequestsUsed,
          budget: session.guard.status(),
          results: stepResults,
          reply: budgetCheck.reason,
        };
      }

      const actionId = session.enqueuePendingAction({
        command: step.command,
        lockKeys: step.lockKeys,
      });

      const beforeState = typeof readState === "function" ? await readState().catch(() => null) : null;
      // CRITICAL (Upgrade 23): Recheck cancellation & session generation immediately AFTER pre-action state read!
      if (isInterrupted()) {
        return abortCancelled("cancelled_during_observation", stepResults);
      }
      if (beforeState) session.updateObservation(beforeState);

      if (destinationBinding && isDependentWrite(step.route)) {
        const destCheck = compareDestinationBinding(destinationBinding, beforeState, {
          cancelled: Boolean(token && token.cancelled),
          sessionGeneration: session.state.generation,
          instructionRevision: session.currentRevision(),
        });
        if (!destCheck.ok) {
          session.completeAction({
            actionId,
            command: step.command,
            lane: (step.route && step.route.lane) || "L0",
            ok: false,
            elapsedMs: 0,
            verified: false,
            verifyStatus: "failed",
            verifySignal: destCheck.error,
            verifyDetail: destCheck.reply || destCheck.error,
          });
          stepResults.push({
            stepIndex: step.stepIndex,
            command: redactActionSummary(step.command),
            lane: (step.route && step.route.lane) || "L0",
            ok: false,
            verified: false,
            verifyStatus: "failed",
            error: destCheck.error,
            reply: destCheck.reply,
          });
          return {
            ok: false,
            error: destCheck.error || "destination_changed",
            destinationChanged: true,
            stepsCompleted: stepResults.filter((r) => r.ok).length,
            modelRequests: session.guard.modelRequestsUsed,
            budget: session.guard.status(),
            results: stepResults,
            reply: destCheck.reply || "Stopped before writing because the destination changed.",
          };
        }
      }

      const t0 = Date.now();
      const res = await executeStep(step, { actionId, token, beforeState, destinationBinding });
      const elapsedMs = Date.now() - t0;

      // Charge any model/image usage incurred by nested execution at the point of consumption
      if (res && typeof res.modelRequests === "number" && res.modelRequests > 0) {
        for (let m = 0; m < res.modelRequests; m++) {
          const mc = session.guard.consumeModelRequest({
            tokens: m === 0 ? Number(res.tokensUsed || 0) : 0,
            images: m === 0 ? Number(res.imagesSent || 0) : 0,
            isRemote: res.isLocalModel !== true,
          });
          if (!mc.allowed) break;
        }
      } else if (res && typeof res.imagesSent === "number" && res.imagesSent > 0) {
        session.guard.consumeImageEgress(res.imagesSent, { isRemote: res.isLocalModel !== true });
      } else if (res && typeof res.tokensUsed === "number" && res.tokensUsed > 0) {
        session.guard.consumeModelRequest({
          tokens: Number(res.tokensUsed || 0),
          images: 0,
          isRemote: res.isLocalModel !== true,
        });
      }

      if (session.guard.stopped) {
        session.completeAction({
          actionId,
          command: step.command,
          lane: (res && res.lane) || (step.route && step.route.lane) || "L0",
          ok: false,
          elapsedMs,
          verified: false,
          verifyStatus: "failed",
          verifySignal: "budget_guard",
          verifyDetail: session.guard.stopReason || session.guard.stopCode || "budget_exceeded",
        });
        stepResults.push({
          stepIndex: step.stepIndex,
          command: redactActionSummary(step.command),
          lane: (res && res.lane) || (step.route && step.route.lane) || "L0",
          ok: false,
          verified: false,
          verifyStatus: "failed",
          uncertain: false,
          budgetStopped: true,
          elapsedMs,
          result: res,
        });
        break;
      }

      if (isInterrupted() || (res && res.cancelled)) {
        return abortCancelled("interrupted_mid_plan", stepResults);
      }

      const afterState = typeof readState === "function" ? await readState().catch(() => null) : null;
      if (isInterrupted()) {
        return abortCancelled("cancelled_during_post_observation", stepResults);
      }
      if (afterState) session.updateObservation(afterState);

      if (destinationBinding && isDependentWrite(step.route) && afterState) {
        const postCheck = compareDestinationBinding(destinationBinding, afterState, {
          cancelled: Boolean(token && token.cancelled),
          sessionGeneration: session.state.generation,
          instructionRevision: session.currentRevision(),
        });
        if (!postCheck.ok) {
          return {
            ok: false,
            error: postCheck.error || "destination_changed",
            destinationChanged: true,
            stepsCompleted: stepResults.filter((r) => r.ok).length,
            modelRequests: session.guard.modelRequestsUsed,
            budget: session.guard.status(),
            results: stepResults,
            reply: postCheck.reply || "Destination changed during the dependent write.",
          };
        }
      }

      // Connect LocalResultVerifier to verify the requested effect
      let verification;
      if (
        typeof readState === "function" ||
        (res && (res.uncertain || res.verified !== undefined || res.ok === false || (res.partialProgress && res.partialProgress.insertedChars > 0)))
      ) {
        verification = this.verifier.verify({
          route: step.route,
          res,
          before: beforeState,
          after: afterState,
          expected: step.route ? { query: step.route.query || step.route.target || "" } : {},
        });
      } else {
        const okNoUncertain = Boolean(res && res.ok && !res.uncertain);
        verification = {
          verified: Boolean(okNoUncertain && res && res.verified === true),
          status: okNoUncertain ? (res && res.verified === true ? "verified" : "acknowledged") : res && res.uncertain ? "unknown" : "failed",
          uncertain: Boolean(res && res.uncertain),
          signal: "executor_ack",
          detail: (res && (res.reply || res.error)) || "",
        };
      }

      if (step.originalRoute) {
        const originalVerification = this.verifier.verify({
          route: step.originalRoute,
          res,
          before: beforeState,
          after: afterState,
          expected: step.originalRoute
            ? { query: step.originalRoute.query || step.originalRoute.target || "" }
            : {},
        });
        if (!originalVerification.verified) {
          verification = originalVerification;
        }
      }

      const hasPartialInsert = Boolean(res && res.partialProgress && Number(res.partialProgress.insertedChars || 0) > 0 && !(res && res.verified === true));
      const isUncertain = Boolean((res && res.uncertain) || hasPartialInsert || (verification && verification.status === "unknown"));
      const verified = Boolean(res && res.ok && !isUncertain && verification.verified);
      const stepOk = Boolean(
        res &&
          res.ok &&
          !isUncertain &&
          (verification.verified || verification.status === "acknowledged")
      );

      session.completeAction({
        actionId,
        command: step.command,
        lane: (res && res.lane) || (step.route && step.route.lane) || "L0",
        ok: stepOk,
        elapsedMs,
        verified,
        verifyStatus: verification.status,
        verifySignal: verification.signal,
        verifyDetail: verification.detail || (res && (res.reply || res.error)) || "",
      });

      const outcomeCheck = session.guard.recordOutcome({
        ok: stepOk,
        uncertain: isUncertain,
        lostPermission: Boolean(res && (res.error === "privacy_shielded" || res.error === "privacy_shield_paused" || res.error === "read_only_scope")),
        unexpectedEffect: Boolean(res && res.unexpectedEffect),
        detail: verification.detail,
      });

      stepResults.push({
        stepIndex: step.stepIndex,
        command: redactActionSummary(step.command),
        lane: (res && res.lane) || (step.route && step.route.lane) || "L0",
        ok: stepOk,
        verified,
        verifyStatus: verification.status,
        uncertain: isUncertain,
        elapsedMs,
        result: res,
      });

      if (stepOk && verified && (isDestinationEstablishing(step.route) || isDestinationEstablishing(step.originalRoute))) {
        destinationBinding = captureDestinationBinding(afterState || beforeState, {
          sessionGeneration: session.state.generation,
          instructionRevision: session.currentRevision(),
        });
      }

      if (stepOk && !verified && pendingQueue.length > 0 && typeof readState === "function") {
        replanReason = `Stopped before dependent step "${redactActionSummary(pendingQueue[0].command)}": prerequisite "${redactActionSummary(step.command)}" was ${verification.status} (not independently verified).`;
        stepResults[stepResults.length - 1].blockedDependentStep = redactActionSummary(pendingQueue[0].command);
        break;
      }

      if (!stepOk) {
        if (isUncertain && pendingQueue.length > 0) {
          stepResults[stepResults.length - 1].blockedDependentStep = redactActionSummary(pendingQueue[0].command);
        }
        if (
          typeof activeReplanner === "function" &&
          replansUsed < maxReplans &&
          outcomeCheck.allowed &&
          !session.guard.stopped &&
          !isUncertain
        ) {
          const freshForReplan = typeof readState === "function" ? await readState().catch(() => afterState) : afterState;
          if (isInterrupted()) return abortCancelled("cancelled_during_replan_read", stepResults);
          if (freshForReplan) session.updateObservation(freshForReplan);
          if (replanIsModel) {
            const modCharge = session.guard.consumeModelRequest({ tokens: 0, images: freshForReplan ? 1 : 0, isRemote: true });
            if (!modCharge.allowed) {
              needsReplan = false;
              replanReason = modCharge.reason;
              break;
            }
          }
          replansUsed++;
          const remainingBefore = [...pendingQueue];
          const replacement = await activeReplanner({
            failedStep: step,
            freshState: freshForReplan,
            verification,
            res,
            completedSteps: [...stepResults],
            remainingSteps: remainingBefore,
            attempt: replansUsed,
          });
          if (isInterrupted()) return abortCancelled("cancelled_during_replan", stepResults);
          const nextPlan = typeof replacement === "string" ? this.createPlan(replacement) : replacement;
          if (nextPlan && nextPlan.ok && Array.isArray(nextPlan.steps) && nextPlan.steps.length > 0) {
            stepResults[stepResults.length - 1].supersededByReplan = true;
            const preserveOriginal = Boolean(nextPlan.originalRoute || (nextPlan.steps[0] && nextPlan.steps[0].originalRoute));
            const tagged = preserveOriginal
              ? nextPlan.steps.map((s) => ({
                  ...s,
                  originalRoute: s.originalRoute || nextPlan.originalRoute || step.route,
                  originalCommand: s.originalCommand || nextPlan.originalGoal || step.command,
                  originalTargetType: s.originalTargetType || nextPlan.originalTargetType || null,
                }))
              : nextPlan.steps;
            pendingQueue = nextPlan.replacesAllRemaining ? tagged : [...tagged, ...remainingBefore];
            needsReplan = false;
            replanReason = null;
            continue;
          }
        }
        needsReplan = Boolean(outcomeCheck.allowed && !isUncertain);
        replanReason = verification.detail || (res && (res.error || res.reply)) || "local_verification_mismatch";
        break;
      }
    }

    const activeStepResults = stepResults.filter((r) => !r.supersededByReplan);
    const hasBlockedDependent = activeStepResults.some((r) => Boolean(r.blockedDependentStep));
    const allSucceeded =
      !needsReplan &&
      !hasBlockedDependent &&
      !session.guard.stopped &&
      pendingQueue.length === 0 &&
      activeStepResults.length > 0 &&
      (replansUsed > 0 || activeStepResults.length >= plan.steps.length) &&
      activeStepResults.every((r) => r.ok && !r.uncertain);

    const verifiedCount = activeStepResults.filter((r) => r.verified).length;
    const acknowledgedCount = activeStepResults.filter((r) => r.ok && !r.verified && r.verifyStatus === "acknowledged").length;
    const allVerified = Boolean(allSucceeded && verifiedCount === activeStepResults.length);
    const overallVerifyStatus = allVerified
      ? "verified"
      : allSucceeded
        ? "acknowledged"
        : activeStepResults.some((r) => r.uncertain || r.verifyStatus === "unknown")
          ? "unknown"
          : "failed";

    if (
      allSucceeded &&
      plan.steps.length >= 2 &&
      this.workflows &&
      typeof this.workflows.noteCompletedCommand === "function"
    ) {
      this.workflows.noteCompletedCommand(
        plan.steps.map((s) => s.command),
        { ok: true, lane: "L0" }
      );
    }

    let replyMsg;
    if (allVerified) {
      replyMsg = `Completed ${activeStepResults.length} verified local step(s) (${session.guard.modelRequestsUsed} model requests).`;
    } else if (allSucceeded) {
      replyMsg =
        verifiedCount > 0
          ? `Dispatched ${activeStepResults.length} local step(s) (${verifiedCount} verified, ${acknowledgedCount} acknowledged without effect readback; ${session.guard.modelRequestsUsed} model requests).`
          : `Acknowledged ${activeStepResults.length} local step(s) without independent effect verification (${session.guard.modelRequestsUsed} model requests).`;
    } else {
      replyMsg = session.guard.stopReason || replanReason || "Plan stopped before completion.";
    }

    return {
      ok: allSucceeded,
      verified: allVerified,
      verifyStatus: overallVerifyStatus,
      stoppedOnUnprovenPrerequisite: hasBlockedDependent || undefined,
      needsReplan,
      replanReason,
      replansUsed,
      stoppedByGuard: Boolean(session.guard.stopped),
      stopCode: session.guard.stopCode || undefined,
      stepsCompleted: activeStepResults.filter((r) => r.ok).length,
      stepsVerified: verifiedCount,
      stepsAcknowledged: acknowledgedCount,
      totalSteps: plan.steps.length,
      modelRequests: session.guard.modelRequestsUsed,
      budget: session.guard.status(),
      results: stepResults,
      reply: replyMsg,
    };
  }
}

module.exports = {
  PROPOSAL_CONTRACT_VERSION,
  INTELLIGENCE_TIERS,
  CONTINUATION_PRESETS,
  classifyIntelligenceTier,
  ContinuationGuard,
  validateActionEnvelope,
  StreamedProposalAccumulator,
  deriveCommandFromValidatedEnvelope,
  bindAndValidateBrainCommandBatch,
  createProductionLocalReplanner,
  InteractiveSessionManager,
  LocalMultiStepPlanner,
};
