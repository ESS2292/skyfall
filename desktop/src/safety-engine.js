"use strict";

/**
 * Phase 20 — Real-Time Safety, Reliability & Human Takeover Engine (Upgrades 21–25).
 *
 * Implements:
 *  - Upgrade 21: CentralActionAuthorizer (unified risk classification across L0–L4; mandatory
 *    hard-gate approvals for shell, payments, permanent delete, secrets, external submit/publish,
 *    and security settings — NEVER overridden by YOLO Mode; rejects untrusted page/fake approvals).
 *  - Upgrade 22: ObservationBindingGuard (7-attribute pre-dispatch revalidation binding actions to
 *    sessionGeneration, instructionRevision, app/windowId, tabId, uiStateVersion, observationTimestamp,
 *    and targetFingerprint + moved-control coordinate drift guard).
 *  - Upgrade 23: CancellationController (monotonic cancelEpoch + AbortSignal invalidating pending AI
 *    responses, pending approvals, queued tasks, delayed timers, retries, and active sequences with
 *    zero late-callback resurrection).
 *  - Upgrade 24: LocalResultVerifier (cheapest-signal hierarchy DOM -> UIA -> Window -> OCR -> Pixel Diff,
 *    refuses unverified model completion assertions, retries ONLY idempotent non-consequential actions,
 *    reports explicit `uncertain: true` when inconclusive).
 *  - Upgrade 25: HumanTakeoverDetector (distinguishes SKYF-tagged agent pointer/key state from real
 *    physical user mouse movement, clicks, and keystrokes during active execution, releasing control immediately).
 */

const crypto = require("node:crypto");
const { patchMad, revealHiddenChars } = require("./guard");
const { computeStateId, verifyActionOutcome } = require("./phase7-guard");
const { isReadOnlyRoute } = require("./snapshot-cache");
const { containsSensitiveText } = require("./text-composer");
const { checkShellCommand } = require("./shell-lane");

const RISK_CLASSES = Object.freeze({
  READ_ONLY: "read_only",
  ROUTINE_REVERSIBLE: "routine_reversible",
  ELEVATED: "elevated",
  MANDATORY_HARD_GATE: "mandatory_hard_gate",
  HARD_BLOCKED: "hard_blocked",
});

const MANDATORY_GATE_RULES = [
  {
    category: "shell_execution",
    label: "PowerShell / system shell execution",
    rx: /\b(?:powershell|pwsh|cmd\.exe|shell\s+command|run\s+command|terminal\s+command|wscript|cscript|mshta|rundll32)\b/i,
  },
  {
    category: "payments_financial",
    label: "Payments and financial commitments",
    rx: /\b(?:pay(?:\s+now|ment|ing)?|purchase|buy(?:\s+now)?|check\s?out|place\s+(?:the\s+|your\s+)?order|complete\s+(?:order|purchase)|transfer(?:ring)?\s+(?:money|funds|\$)|send\s+(?:money|funds|payment)|wire\s+(?:money|transfer)|donate|subscribe\s+(?:now|and\s+pay)|billing|credit\s+card|bank\s+account|crypto|wallet\s+transfer)\b/i,
  },
  {
    category: "permanent_deletion",
    label: "Permanent deletion or destructive wipe",
    rx: /\b(?:delete\s+(?:my\s+|the\s+|this\s+)?(?:account|repository|repo|project|workspace|database)|permanently\s+delete|delete\s+forever|empty\s+(?:the\s+)?(?:recycle\s+bin|trash)|format\s+(?:the\s+)?(?:drive|disk|volume|partition|[a-z]:)|wipe\s+(?:device|drive|data)|factory\s+reset|erase\s+all|uninstall|drop\s+(?:table|database))\b/i,
  },
  {
    category: "secrets_credentials",
    label: "Secrets, passwords, and credentials",
    rx: /\b(?:passwords?|passcodes?|passphrase|credentials?|secret[\s_-]*relay|api[\s_-]*keys?|2fa|one[-\s]?time\s+code|otp|recovery\s+(?:codes?|phrase|key)|seed\s+phrase|private\s+key|client[\s_-]*secret|bearer\s+token)\b/i,
  },
  {
    category: "external_submission",
    label: "External publication or irreversible submission",
    rx: /\b(?:publish(?:\s+now|\s+post|\s+release|\s+package)?|post\s+(?:tweet|publicly|comment|reply)|tweet|send\s+(?:email|message|invite|wire)|broadcast|deploy\s+to\s+production|force\s+push|grant\s+(?:access|permissions)|authorize\s+app)\b/i,
  },
  {
    category: "security_settings",
    label: "Security-sensitive system or shield settings",
    rx: /\b(?:disable\s+(?:firewall|defender|antivirus|uac|encryption|bitlocker|gatekeeper|privacy\s+shield)|turn\s+off\s+(?:firewall|defender|antivirus|bitlocker)|regedit|registry\s+editor|install\s+root\s+certificate|trust\s+certificate|chmod\s+777)\b/i,
  },
];

const ELEVATED_CONTROL_RX =
  /\b(?:submit|confirm|approve|send|delete|remove|trash|erase|sign\s+out|log\s+out|overwrite|reset)\b/i;

/**
 * Upgrade 21: Central Action Authorization across all 6 execution lanes.
 */
class CentralActionAuthorizer {
  constructor({ yoloMode = null } = {}) {
    this.yoloMode = yoloMode;
  }

  /**
   * Classify risk and determine authorization requirements for any action across L0–L4.
   */
  authorize({
    lane = "L0",
    route = null,
    command = "",
    targetLabel = "",
    appLabel = "",
    textPayload = "",
    confirmationsEnabled = true,
    readOnlyScope = false,
    privacyShielded = false,
    sourceUntrusted = false,
    trapFlagged = false,
    approvalFromPage = false,
  } = {}) {
    const rawSummary = [command, targetLabel, appLabel].filter(Boolean).join(" · ");
    const hiddenCheck = revealHiddenChars(rawSummary + (textPayload ? ` ${textPayload}` : ""));

    // 0) An untrusted webpage or OCR string can NEVER approve or self-authorize an action!
    if (approvalFromPage || trapFlagged) {
      return {
        allowed: false,
        requiresApproval: false,
        autoApproved: false,
        hardGate: true,
        riskClass: RISK_CLASSES.HARD_BLOCKED,
        category: "injected_or_fake_approval",
        reason: "Blocked untrusted page content or prompt-injection attempt from authorizing an action.",
      };
    }

    const isReadOnly = Boolean(route && isReadOnlyRoute(route));

    // 1) Read-Only Scope blocks all mutating actions across every lane
    if (readOnlyScope && !isReadOnly) {
      return {
        allowed: false,
        requiresApproval: false,
        autoApproved: false,
        hardGate: false,
        riskClass: RISK_CLASSES.HARD_BLOCKED,
        category: "read_only_scope",
        reason: "Read-Only Scope is active: mutating actions are blocked.",
      };
    }

    // 2) Privacy Shield blocks live input and capture on protected windows
    if (privacyShielded && !isReadOnly) {
      return {
        allowed: false,
        requiresApproval: false,
        autoApproved: false,
        hardGate: true,
        riskClass: RISK_CLASSES.HARD_BLOCKED,
        category: "privacy_shielded",
        reason: "Privacy Shield is active on the current window.",
      };
    }

    // 3) Lane 3 (Shell) ALWAYS runs hard-deny filter first, then mandatory hard-gate approval
    if (lane === "L3" || (route && route.kind === "shell")) {
      const shellCmd = (route && route.command) || command;
      const shellCheck = checkShellCommand(shellCmd);
      if (!shellCheck.allowed) {
        return {
          allowed: false,
          requiresApproval: false,
          autoApproved: false,
          hardGate: true,
          riskClass: RISK_CLASSES.HARD_BLOCKED,
          category: "shell_hard_blocked",
          reason: shellCheck.reason,
        };
      }
      return {
        allowed: true,
        requiresApproval: true,
        autoApproved: false,
        hardGate: true,
        riskClass: RISK_CLASSES.MANDATORY_HARD_GATE,
        category: "shell_execution",
        reason: "Shell commands always require explicit isolated Approval Card confirmation.",
      };
    }

    // 4) Hidden / BiDi Unicode in command or target ALWAYS forces mandatory hard-gate approval
    if (hiddenCheck.hasHidden) {
      return {
        allowed: true,
        requiresApproval: true,
        autoApproved: false,
        hardGate: true,
        riskClass: RISK_CLASSES.MANDATORY_HARD_GATE,
        category: "hidden_unicode",
        sanitizedSummary: hiddenCheck.text,
        reason: "Command or control label contains hidden/BiDi Unicode characters.",
      };
    }

    // 5) Sensitive / credential payload detection
    if (
      (route && route.kind === "secret_relay") ||
      containsSensitiveText(textPayload) ||
      containsSensitiveText(command)
    ) {
      return {
        allowed: true,
        requiresApproval: true,
        autoApproved: false,
        hardGate: true,
        riskClass: RISK_CLASSES.MANDATORY_HARD_GATE,
        category: "secrets_credentials",
        reason: "Credential or secret operations always require explicit confirmation.",
      };
    }

    // 6) Check all 6 mandatory hard-gate categories (NEVER overridden by YOLO Mode!)
    const combinedText = `${command} ${targetLabel} ${appLabel}`;
    for (const rule of MANDATORY_GATE_RULES) {
      if (rule.rx.test(combinedText)) {
        return {
          allowed: true,
          requiresApproval: true,
          autoApproved: false,
          hardGate: true,
          riskClass: RISK_CLASSES.MANDATORY_HARD_GATE,
          category: rule.category,
          reason: `${rule.label} always requires explicit confirmation (cannot be skipped by YOLO Mode).`,
        };
      }
    }

    // 7) Read-only inspection commands execute immediately
    if (isReadOnly) {
      return {
        allowed: true,
        requiresApproval: false,
        autoApproved: true,
        hardGate: false,
        riskClass: RISK_CLASSES.READ_ONLY,
        category: "read_only",
        reason: "Read-only observation.",
      };
    }

    // 8) Elevated everyday actions (e.g. generic "Submit", "Delete item", "Sign out", or untrusted source escalation)
    if (
      sourceUntrusted ||
      (route && route.risky) ||
      ELEVATED_CONTROL_RX.test(`${targetLabel} ${command}`)
    ) {
      const yoloActive = Boolean(this.yoloMode && typeof this.yoloMode.isActive === "function" && this.yoloMode.isActive());
      // Untrusted source can NEVER auto-approve even in YOLO Mode
      const canAutoApprove = Boolean(!sourceUntrusted && (yoloActive || confirmationsEnabled === false));
      return {
        allowed: true,
        requiresApproval: !canAutoApprove,
        autoApproved: canAutoApprove,
        hardGate: false,
        riskClass: RISK_CLASSES.ELEVATED,
        category: "elevated_action",
        reason: canAutoApprove ? "Auto-approved non-hard-gate elevated action." : "Elevated action requires confirmation in Safety Mode.",
      };
    }

    // 9) Routine reversible actions execute automatically within the user's authorized scope
    return {
      allowed: true,
      requiresApproval: false,
      autoApproved: true,
      hardGate: false,
      riskClass: RISK_CLASSES.ROUTINE_REVERSIBLE,
      category: "routine_reversible",
      reason: "Routine reversible action within authorized scope.",
    };
  }
}

/**
 * Compute a deterministic fingerprint of a UI target (role + label + geometry).
 */
function computeTargetFingerprint(target) {
  if (!target || typeof target !== "object") return "";
  const b = target.bounds || target.rect || target;
  const payload = {
    role: String(target.role || "").trim().toLowerCase(),
    label: String(target.label || target.title || target.name || "").trim().toLowerCase().slice(0, 120),
    id: String(target.targetId || target.automationId || target.domId || ""),
  };
  const hash = crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
  const cx = Number.isFinite(Number(b.cx)) ? Math.round(Number(b.cx)) : Number.isFinite(Number(b.x)) ? Math.round(Number(b.x) + (Number(b.w) || 0) / 2) : null;
  const cy = Number.isFinite(Number(b.cy)) ? Math.round(Number(b.cy)) : Number.isFinite(Number(b.y)) ? Math.round(Number(b.y) + (Number(b.h) || 0) / 2) : null;
  return cx !== null && cy !== null ? `${hash}@${cx},${cy}` : hash;
}

/**
 * Upgrade 22: 7-Attribute Stale-Observation Protection Guard.
 */
class ObservationBindingGuard {
  constructor({ defaultMaxAgeMs = 3000, maxTargetDriftPx = 18, now = () => Date.now() } = {}) {
    this.defaultMaxAgeMs = defaultMaxAgeMs;
    this.maxTargetDriftPx = maxTargetDriftPx;
    this.now = now;
  }

  captureBinding({
    sessionGeneration = 1,
    instructionRevision = 1,
    snapshot = null,
    tab = null,
    uiStateVersion = 1,
    observationTimestampMs = null,
    target = null,
  } = {}) {
    const ts = observationTimestampMs !== null && observationTimestampMs !== undefined ? Number(observationTimestampMs) : this.now();
    const bounds = target ? target.bounds || target.rect || target : null;
    const cx = bounds && Number.isFinite(Number(bounds.cx))
      ? Number(bounds.cx)
      : bounds && Number.isFinite(Number(bounds.x))
        ? Number(bounds.x) + (Number(bounds.w) || 0) / 2
        : null;
    const cy = bounds && Number.isFinite(Number(bounds.cy))
      ? Number(bounds.cy)
      : bounds && Number.isFinite(Number(bounds.y))
        ? Number(bounds.y) + (Number(bounds.h) || 0) / 2
        : null;

    return Object.freeze({
      sessionGeneration: Number(sessionGeneration) || 1,
      instructionRevision: Number(instructionRevision) || 1,
      appIdentity: {
        appName: String((snapshot && snapshot.appName) || "").trim().toLowerCase(),
        hwnd: Number((snapshot && snapshot.hwnd) || 0),
        windowId: String((snapshot && snapshot.windowId) || ""),
      },
      tabIdentity: {
        tabId: tab && tab.tabId !== undefined ? tab.tabId : null,
        urlBase: tab && tab.url ? String(tab.url).split("#")[0] : "",
      },
      uiStateVersion: Number(uiStateVersion) || 1,
      stateId: computeStateId({ ...(snapshot || {}), ...(tab || {}) }),
      observationTimestampMs: ts,
      targetFingerprint: target ? computeTargetFingerprint(target) : "",
      targetCenter: cx !== null && cy !== null ? { cx: Math.round(cx), cy: Math.round(cy) } : null,
    });
  }

  /**
   * Revalidate all 7 attributes immediately before dispatching a mutating action.
   */
  revalidateBeforeDispatch(
    binding,
    {
      sessionGeneration = 1,
      instructionRevision = 1,
      snapshot = null,
      tab = null,
      uiStateVersion = null,
      liveTarget = null,
      maxAgeMs = null,
    } = {}
  ) {
    if (!binding || typeof binding !== "object") {
      return { valid: false, stale: true, mismatches: ["missing_binding"] };
    }

    const mismatches = [];
    const nowMs = this.now();
    const ttl = maxAgeMs !== null && maxAgeMs !== undefined ? Number(maxAgeMs) : this.defaultMaxAgeMs;

    // 1) Session generation
    if (Number(sessionGeneration) !== binding.sessionGeneration) {
      mismatches.push("session_generation_changed");
    }

    // 2) Instruction revision
    if (Number(instructionRevision) !== binding.instructionRevision) {
      mismatches.push("instruction_revision_superseded");
    }

    // 3) Observation timestamp / TTL
    if (nowMs - binding.observationTimestampMs > ttl) {
      mismatches.push("observation_expired");
    }

    // 4) App & Window identity
    if (snapshot) {
      const liveApp = String(snapshot.appName || "").trim().toLowerCase();
      const liveHwnd = Number(snapshot.hwnd || 0);
      const liveWinId = String(snapshot.windowId || "");
      if (binding.appIdentity.hwnd && liveHwnd && liveHwnd !== binding.appIdentity.hwnd) {
        mismatches.push("foreground_hwnd_changed");
      } else if (binding.appIdentity.appName && liveApp && liveApp !== binding.appIdentity.appName) {
        mismatches.push("foreground_app_changed");
      } else if (binding.appIdentity.windowId && liveWinId && liveWinId !== binding.appIdentity.windowId) {
        mismatches.push("window_identity_changed");
      }
    }

    // 5) Browser tab identity
    if (tab) {
      if (binding.tabIdentity.tabId !== null && tab.tabId !== undefined && tab.tabId !== binding.tabIdentity.tabId) {
        mismatches.push("browser_tab_changed");
      }
      const liveUrl = tab.url ? String(tab.url).split("#")[0] : "";
      if (binding.tabIdentity.urlBase && liveUrl && liveUrl !== binding.tabIdentity.urlBase) {
        mismatches.push("browser_url_changed");
      }
    }

    // 6) UI state version
    if (uiStateVersion !== null && uiStateVersion !== undefined && Number(uiStateVersion) !== binding.uiStateVersion) {
      const liveStateId = computeStateId({ ...(snapshot || {}), ...(tab || {}) });
      if (binding.stateId && liveStateId && liveStateId !== binding.stateId) {
        mismatches.push("ui_state_version_changed");
      }
    }

    // 7) Target identity & coordinate drift (moved control detection)
    if (binding.targetFingerprint && liveTarget) {
      const liveFp = computeTargetFingerprint(liveTarget);
      const baseExpected = binding.targetFingerprint.split("@")[0];
      const baseLive = liveFp.split("@")[0];
      if (baseExpected !== baseLive) {
        mismatches.push("target_identity_changed");
      } else if (binding.targetCenter) {
        const b = liveTarget.bounds || liveTarget.rect || liveTarget;
        const lcx = Number.isFinite(Number(b.cx)) ? Number(b.cx) : Number(b.x) + (Number(b.w) || 0) / 2;
        const lcy = Number.isFinite(Number(b.cy)) ? Number(b.cy) : Number(b.y) + (Number(b.h) || 0) / 2;
        if (Number.isFinite(lcx) && Number.isFinite(lcy)) {
          const drift = Math.hypot(lcx - binding.targetCenter.cx, lcy - binding.targetCenter.cy);
          if (drift > this.maxTargetDriftPx) {
            mismatches.push("target_moved");
          }
        }
      }
    }

    return {
      valid: mismatches.length === 0,
      stale: mismatches.length > 0,
      mismatches,
      ageMs: Math.max(0, nowMs - binding.observationTimestampMs),
    };
  }
}

/**
 * Upgrade 23: Monotonic Race-Free Cancellation Controller.
 * Invalidates pending AI responses, pending approvals, queued tasks, delayed timers,
 * retries, and active sequences, preventing any late callback from resurrecting work.
 */
class CancellationController {
  constructor() {
    this.epoch = 1;
    this.abortController = new AbortController();
    this.timers = new Set(); // { id, epoch }
    this.retryAborters = new Set();
    this.droppedLateCallbacks = 0;
    this.lastCancel = null;
  }

  currentEpoch() {
    return this.epoch;
  }

  signal() {
    return this.abortController.signal;
  }

  isEpochCurrent(capturedEpoch) {
    return Number(capturedEpoch) === this.epoch;
  }

  /**
   * Wrap an async callback (e.g. late AI response, retry continuation, or approval callback)
   * so if a cancellation occurred after `capturedEpoch`, it is dropped with zero side effects.
   */
  guardCallback(capturedEpoch, fn) {
    return (...args) => {
      if (Number(capturedEpoch) !== this.epoch) {
        this.droppedLateCallbacks += 1;
        return { ok: false, cancelled: true, droppedLateCallback: true, epoch: this.epoch };
      }
      return fn(...args);
    };
  }

  /**
   * Schedule a cancellable delayed action bound to the current epoch.
   */
  scheduleTimeout(fn, delayMs) {
    const captured = this.epoch;
    const entry = { timer: null, epoch: captured };
    entry.timer = setTimeout(() => {
      this.timers.delete(entry);
      if (this.epoch !== captured) {
        this.droppedLateCallbacks += 1;
        return;
      }
      fn();
    }, Math.max(0, Number(delayMs) || 0));
    if (entry.timer && typeof entry.timer.unref === "function") {
      entry.timer.unref();
    }
    this.timers.add(entry);
    return () => {
      if (entry.timer) clearTimeout(entry.timer);
      this.timers.delete(entry);
    };
  }

  registerRetryAborter(abortFn) {
    if (typeof abortFn !== "function") return () => {};
    this.retryAborters.add(abortFn);
    return () => this.retryAborters.delete(abortFn);
  }

  /**
   * Atomically advance epoch, abort active signal, clear all delayed timers & retries,
   * and run synchronous teardown hooks (queue, approvals, executor, perception).
   */
  cancelAll(
    reason = "escape",
    {
      closeApproval = null,
      cancelQueue = null,
      abortExecutor = null,
      invalidateStreams = null,
      cancelSession = null,
    } = {}
  ) {
    const t0 = performance.now();
    this.epoch += 1;
    const prevController = this.abortController;
    this.abortController = new AbortController();
    try {
      prevController.abort(reason);
    } catch {}

    let clearedTimers = 0;
    for (const entry of Array.from(this.timers)) {
      if (entry.timer) clearTimeout(entry.timer);
      clearedTimers++;
    }
    this.timers.clear();

    let abortedRetries = 0;
    for (const abortFn of Array.from(this.retryAborters)) {
      try {
        abortFn(reason);
        abortedRetries++;
      } catch {}
    }
    this.retryAborters.clear();

    if (typeof closeApproval === "function") {
      try { closeApproval(); } catch {}
    }
    const cancelledQueued = typeof cancelQueue === "function" ? cancelQueue() : 0;
    const releasedInputs = typeof abortExecutor === "function" ? abortExecutor() : [];
    const invalidatedStreams = typeof invalidateStreams === "function" ? invalidateStreams(reason) : 0;
    const cancelledSessionPending = typeof cancelSession === "function" ? cancelSession(reason) : 0;

    const elapsedMs = Number((performance.now() - t0).toFixed(3));
    this.lastCancel = {
      epoch: this.epoch,
      reason: String(reason || "cancelled"),
      at: Date.now(),
      elapsedMs,
      clearedTimers,
      abortedRetries,
      cancelledQueued,
      releasedInputs,
      invalidatedStreams,
      cancelledSessionPending,
    };
    return this.lastCancel;
  }

  stats() {
    return {
      epoch: this.epoch,
      activeTimers: this.timers.size,
      activeRetries: this.retryAborters.size,
      droppedLateCallbacks: this.droppedLateCallbacks,
      lastCancel: this.lastCancel,
    };
  }
}

const IDEMPOTENT_RETRYABLE_KINDS = new Set([
  "focus_app",
  "browser_tabs_select",
  "browser_tabs_list",
  "spatial_window",
  "monitor_window_focus",
  "show_numbers",
  "uia_point",
  "cdp_tabs",
  "cdp_inspect",
  "cdp_read",
  "clean_read",
]);

/**
 * Upgrade 24: Cheapest-Signal Local Result Verifier & Safe Retry Policy.
 * Hierarchy: 1. DOM -> 2. UIA -> 3. Window Metadata -> 4. OCR -> 5. Local Pixel Diff -> 6. L4 Vision last.
 */
class LocalResultVerifier {
  /**
   * Verify outcome using cheapest available local signal. Never trusts a bare model assertion alone!
   */
  verify({
    kind = "",
    route = null,
    before = null,
    after = null,
    domBefore = null,
    domAfter = null,
    ocrAfterText = null,
    rgbaBefore = null,
    rgbaAfter = null,
    patchDims = null,
    expected = {},
    modelClaimedDone = false,
  } = {}) {
    // 1) Browser DOM state signal
    if (domAfter && typeof domAfter === "object") {
      if (expected.urlIncludes && String(domAfter.url || "").toLowerCase().includes(String(expected.urlIncludes).toLowerCase())) {
        return { verified: true, uncertain: false, signal: "dom_state", detail: "DOM URL matched" };
      }
      if (expected.domValue !== undefined && domAfter.observedValue !== undefined) {
        const check = verifyActionOutcome("dom_fill", domBefore || {}, domAfter, { expectedValue: expected.domValue });
        return { verified: check.verified, uncertain: !check.verified, signal: "dom_state", detail: check.verified ? "DOM value matched" : "DOM value mismatch" };
      }
      if (domBefore && (domBefore.url !== domAfter.url || domBefore.title !== domAfter.title || domBefore.stateId !== domAfter.stateId)) {
        return { verified: true, uncertain: false, signal: "dom_state", detail: "DOM state transitioned" };
      }
    }

    // 2) Native UIA state signal
    if (after && typeof after === "object") {
      if (expected.focusedValue !== undefined && after.focus && typeof after.focus.value === "string") {
        const matched = after.focus.value.includes(String(expected.focusedValue));
        return { verified: matched, uncertain: !matched, signal: "uia_state", detail: matched ? "UIA focused value matched" : "UIA focused value mismatch" };
      }
      if (expected.readoutIncludes && Array.isArray(after.textReadouts)) {
        const needle = String(expected.readoutIncludes).toLowerCase();
        const hit = after.textReadouts.some((r) => String(r.title || "").toLowerCase().includes(needle));
        if (hit) return { verified: true, uncertain: false, signal: "uia_state", detail: "UIA text readout matched" };
      }
    }

    // 3) Window metadata signal
    if (kind === "focus_app" || kind === "switch_window" || (route && route.kind === "focus_app")) {
      const q = expected.query || (route && route.query) || "";
      if (after) {
        const check = verifyActionOutcome("switch_window", before || {}, after, { query: q });
        return { verified: check.verified, uncertain: !check.verified, signal: "window_metadata", detail: check.verified ? "Window focus verified" : "Foreground window unchanged" };
      }
    }
    if (before && after && before.hwnd && after.hwnd && Number(before.hwnd) !== Number(after.hwnd)) {
      return { verified: true, uncertain: false, signal: "window_metadata", detail: "Foreground window handle changed" };
    }
    if (before && after && computeStateId(before) !== computeStateId(after)) {
      return { verified: true, uncertain: false, signal: "uia_state", detail: "UI state fingerprint changed" };
    }

    // 4) Native OCR text signal
    if (typeof ocrAfterText === "string" && expected.ocrIncludes) {
      const hit = ocrAfterText.toLowerCase().includes(String(expected.ocrIncludes).toLowerCase());
      return { verified: hit, uncertain: !hit, signal: "ocr", detail: hit ? "Expected text verified via WinRT OCR" : "Expected OCR text not visible" };
    }

    // 5) Local image patch difference signal
    if (rgbaBefore && rgbaAfter && patchDims && patchDims.rect) {
      const mad = patchMad(rgbaBefore, rgbaAfter, patchDims.width, patchDims.height, patchDims.rect);
      if (mad >= (patchDims.minChangeMad || 6)) {
        return { verified: true, uncertain: false, signal: "local_image_diff", mad, detail: `Target region changed (MAD ${mad.toFixed(1)})` };
      }
      return { verified: false, uncertain: true, signal: "local_image_diff", mad, detail: "No visible change in target region" };
    }

    // 6) Model assertion alone is NEVER proof of completion!
    if (modelClaimedDone) {
      return {
        verified: false,
        uncertain: true,
        signal: "unverified_model_assertion",
        detail: "Model claimed completion, but no local DOM, UIA, window, OCR, or pixel change confirmed the result.",
      };
    }

    return {
      verified: false,
      uncertain: true,
      signal: "inconclusive",
      detail: "Insufficient local signal to confirm action outcome.",
    };
  }

  /**
   * Decide whether an uncertain or failed action may be retried safely without duplicating a consequential effect.
   */
  canRetrySafely({ route = null, riskClass = RISK_CLASSES.ELEVATED, attempt = 1, maxRetries = 1, insertedChars = 0 } = {}) {
    if (attempt > maxRetries) return { retry: false, reason: "max_retries_reached" };
    if (insertedChars > 0) return { retry: false, reason: "partial_text_already_inserted" };
    if (
      riskClass === RISK_CLASSES.MANDATORY_HARD_GATE ||
      riskClass === RISK_CLASSES.ELEVATED ||
      riskClass === RISK_CLASSES.HARD_BLOCKED
    ) {
      return { retry: false, reason: "consequential_action_never_retried" };
    }
    const kind = route && route.kind ? route.kind : "";
    if (!IDEMPOTENT_RETRYABLE_KINDS.has(kind)) {
      return { retry: false, reason: "non_idempotent_action" };
    }
    if (kind === "spatial_window" && route && route.action && route.action !== "focus") {
      return { retry: false, reason: "window_mutation_not_retried" };
    }
    return { retry: true, reason: "idempotent_safe_retry" };
  }
}

/**
 * Upgrade 25: Human Takeover Detector.
 * Prioritizes real physical user keyboard/mouse input over agent input even while `isBusy === true`.
 */
class HumanTakeoverDetector {
  constructor({ mouseDeflectionPx = 32, graceAfterAgentMoveMs = 80, now = () => Date.now() } = {}) {
    this.mouseDeflectionPx = mouseDeflectionPx;
    this.graceAfterAgentMoveMs = graceAfterAgentMoveMs;
    this.now = now;
    this.takeoverCount = 0;
    this.lastTakeover = null;
    this.baselineCursor = null;
  }

  arm(initialCursor = null) {
    this.baselineCursor = initialCursor ? { x: initialCursor.x, y: initialCursor.y } : null;
  }

  disarm() {
    this.baselineCursor = null;
  }

  /**
   * Evaluate live OS input state during an active agent operation.
   */
  evaluate({
    agentActive = false,
    userKeyDown = false,
    anyMouseButtonDown = false,
    agentMouseDown = false,
    currentCursor = null,
    lastAgentCursor = null, // { x, y, at }
  } = {}) {
    if (!agentActive) {
      if (currentCursor) this.baselineCursor = { x: currentCursor.x, y: currentCursor.y };
      return { takeover: false, source: null };
    }

    // 1) Physical user keystroke (keys NOT held by Skyfall's heldKeys set)
    if (userKeyDown) {
      return this._trigger("physical_keyboard", "User pressed a physical key");
    }

    // 2) Physical user mouse click (mouse button pressed while Skyfall is not pressing a mouse button)
    if (anyMouseButtonDown && !agentMouseDown) {
      return this._trigger("physical_mouse_click", "User clicked a physical mouse button");
    }

    // 3) Physical user mouse movement exceeding deflection threshold relative to Skyfall's target or armed baseline
    if (currentCursor) {
      const ref =
        lastAgentCursor && Number.isFinite(lastAgentCursor.x)
          ? lastAgentCursor
          : this.baselineCursor;
      if (ref) {
        const withinAgentMoveGrace =
          lastAgentCursor && lastAgentCursor.at && this.now() - lastAgentCursor.at < this.graceAfterAgentMoveMs;
        const dist = Math.hypot(currentCursor.x - ref.x, currentCursor.y - ref.y);
        if (!withinAgentMoveGrace && dist > this.mouseDeflectionPx) {
          return this._trigger(
            "physical_mouse_move",
            `User moved mouse ${Math.round(dist)} px away from agent pointer`
          );
        }
      } else {
        this.baselineCursor = { x: currentCursor.x, y: currentCursor.y };
      }
    }

    return { takeover: false, source: null };
  }

  _trigger(source, detail) {
    this.takeoverCount += 1;
    this.lastTakeover = {
      source,
      detail,
      at: this.now(),
    };
    this.baselineCursor = null;
    return {
      takeover: true,
      source,
      detail,
      at: this.lastTakeover.at,
    };
  }
}

module.exports = {
  RISK_CLASSES,
  MANDATORY_GATE_RULES,
  CentralActionAuthorizer,
  ObservationBindingGuard,
  computeTargetFingerprint,
  CancellationController,
  LocalResultVerifier,
  HumanTakeoverDetector,
};
