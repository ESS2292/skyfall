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
const { redactErrorText } = require("./resilience");
const { checkShellCommand } = require("./shell-lane");
const { resolveOpenTarget } = require("./customer-intents");
const {
  BROWSER_PROCESS_SET,
  normalizeProcName,
  doesUrlMatchExpectedTarget,
  doesWindowMatchAppTarget,
} = require("./verified-actions");

/**
 * Redact literal typed/dictated/replaced/filled payloads and secrets before storing
 * in session status, history, follow-up memory, metrics, logs, or receipts.
 */
function redactActionSummary(rawText) {
  let s = String(rawText ?? "");
  if (!s) return "";
  // Redact explicit replace/fill/type/dictate payloads (even inside compound commands separated by ; or and/then)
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
  s = redactErrorText(s);
  if (containsSensitiveText(s)) {
    s = s.replace(
      /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|-----BEGIN [A-Z ]*PRIVATE KEY-----|skyfall-pair:\d+:[a-f0-9]+|atlas_live_[a-f0-9]{16,}|(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|AKIA|AIza)[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{16,}|\b(?:\d[ -]*?){15,19}\b)/gi,
      "[redacted-secret]"
    );
  }
  return s.trim();
}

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
    mode = "background",
    driveConsent = true,
    confirmationsEnabled = true,
    readOnlyScope = false,
    privacyShielded = false,
    sourceUntrusted = false,
    trapFlagged = false,
    approvalFromPage = false,
    approvalFromModel = false,
  } = {}) {
    const rawSummary = [command, targetLabel, appLabel].filter(Boolean).join(" · ");
    const hiddenCheck = revealHiddenChars(rawSummary + (textPayload ? ` ${textPayload}` : ""));

    // 0) An untrusted webpage, OCR string, or model output can NEVER self-approve an action!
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

    const isReadOnly = Boolean(
      mode === "dry-run" ||
        mode === "guide" ||
        (route && isReadOnlyRoute(route))
    );

    if (mode === "drive" && driveConsent === false && !isReadOnly) {
      return {
        allowed: false,
        requiresApproval: false,
        autoApproved: false,
        hardGate: true,
        riskClass: RISK_CLASSES.HARD_BLOCKED,
        category: "drive_consent_required",
        reason: "Full Control (drive) mode is disabled in Privacy & Settings.",
      };
    }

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

    // 8) Elevated everyday actions (e.g. generic "Submit", "Delete item", "Sign out", or untrusted/model source escalation)
    if (
      sourceUntrusted ||
      approvalFromModel ||
      (route && route.risky) ||
      ELEVATED_CONTROL_RX.test(`${targetLabel} ${command}`)
    ) {
      const yoloActive = Boolean(this.yoloMode && typeof this.yoloMode.isActive === "function" && this.yoloMode.isActive());
      // Untrusted or model-supplied consent can NEVER auto-approve even in YOLO Mode
      const canAutoApprove = Boolean(!sourceUntrusted && !approvalFromModel && (yoloActive || confirmationsEnabled === false));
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
        pid: Number((snapshot && snapshot.pid) || 0),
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
   * Fails closed when bound window, tab, or target evidence is missing or mismatched.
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
      return { valid: false, stale: true, identityChanged: true, mismatches: ["missing_binding"] };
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

    // 4) App, Process & Window identity (fail closed if window was bound and snapshot is now missing)
    const hasWindowBinding = Boolean(
      binding.appIdentity &&
        (binding.appIdentity.hwnd || binding.appIdentity.pid || binding.appIdentity.appName || binding.appIdentity.windowId)
    );
    if (hasWindowBinding && !snapshot) {
      mismatches.push("missing_window_evidence");
    } else if (snapshot) {
      const liveApp = String(snapshot.appName || "").trim().toLowerCase();
      const livePid = Number(snapshot.pid || 0);
      const liveHwnd = Number(snapshot.hwnd || 0);
      const liveWinId = String(snapshot.windowId || "");
      if (binding.appIdentity.pid && livePid && livePid !== binding.appIdentity.pid) {
        mismatches.push("foreground_process_changed");
      }
      if (binding.appIdentity.hwnd && (!liveHwnd || liveHwnd !== binding.appIdentity.hwnd)) {
        mismatches.push("foreground_hwnd_changed");
      }
      if (binding.appIdentity.appName && liveApp && liveApp !== binding.appIdentity.appName) {
        mismatches.push("foreground_app_changed");
      }
      if (binding.appIdentity.windowId && liveWinId && liveWinId !== binding.appIdentity.windowId) {
        mismatches.push("window_identity_changed");
      }
    }

    // 5) Browser tab identity (fail closed if tab was bound and tab evidence is missing)
    const hasTabBinding = Boolean(
      binding.tabIdentity && (binding.tabIdentity.tabId !== null || binding.tabIdentity.urlBase)
    );
    if (hasTabBinding && !tab) {
      mismatches.push("missing_tab_evidence");
    } else if (tab) {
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

    // 7) Target identity & coordinate drift (fail closed if target was bound and liveTarget is missing)
    if (binding.targetFingerprint && !liveTarget) {
      mismatches.push("missing_target_evidence");
    } else if (binding.targetFingerprint && liveTarget) {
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

    const identityChanged = mismatches.some((m) => m !== "ui_state_version_changed");
    return {
      valid: mismatches.length === 0,
      stale: mismatches.length > 0,
      identityChanged,
      requiresFreshApproval: mismatches.length > 0,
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
    this.activeTokens = new Set();
    this._tokenSeq = 0;
    this.droppedLateCallbacks = 0;
    this.lastCancel = null;
  }

  /**
   * Create a per-operation cancellation token registered in `this.activeTokens`.
   * A stop cancels every token in `this.activeTokens` at that instant and never
   * affects tokens created after the stop.
   */
  createOperationToken({ operationId = null, source = "" } = {}) {
    this._tokenSeq += 1;
    const listeners = new Set();
    const token = {
      id: `tok-${this._tokenSeq}`,
      operationId: operationId ? String(operationId) : null,
      source: String(source || ""),
      createdEpoch: this.epoch,
      cancelled: false,
      reason: null,
      cancelledAtEpoch: null,
      cancel: (reason = "cancelled", cancelEpoch = null) => {
        if (token.cancelled) return;
        token.cancelled = true;
        token.reason = String(reason || "cancelled");
        token.cancelledAtEpoch = cancelEpoch !== null ? Number(cancelEpoch) : this.epoch;
        this.activeTokens.delete(token);
        for (const fn of Array.from(listeners)) {
          try {
            fn(token.reason, token.cancelledAtEpoch);
          } catch {}
        }
        listeners.clear();
      },
      onCancel: (fn) => {
        if (typeof fn !== "function") return () => {};
        if (token.cancelled) {
          try {
            fn(token.reason, token.cancelledAtEpoch);
          } catch {}
          return () => {};
        }
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      throwIfCancelled: () => {
        if (token.cancelled) {
          const err = new Error(token.reason || "cancelled");
          err.code = "OPERATION_CANCELLED";
          err.cancelled = true;
          throw err;
        }
      },
      unregister: () => {
        this.activeTokens.delete(token);
      },
    };
    this.activeTokens.add(token);
    return token;
  }

  hasActiveTokens() {
    return this.activeTokens.size > 0;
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

    let cancelledTokens = 0;
    for (const tok of Array.from(this.activeTokens)) {
      try {
        tok.cancel(reason, this.epoch);
        cancelledTokens++;
      } catch {}
    }
    this.activeTokens.clear();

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
    const cleanup = (releasedInputs && releasedInputs.cleanup) || {
      ok: !(releasedInputs && releasedInputs.ok === false),
      status:
        (releasedInputs && releasedInputs.status) ||
        (Array.isArray(releasedInputs) && releasedInputs.length > 0 ? "released" : "clean"),
      released: Array.isArray(releasedInputs) ? [...releasedInputs] : [],
      alreadyReleased: (releasedInputs && releasedInputs.alreadyReleased) || [],
      failed: (releasedInputs && releasedInputs.failed) || [],
      remaining: (releasedInputs && releasedInputs.remaining) || [],
      retryAttempts: (releasedInputs && releasedInputs.retryAttempts) || 0,
    };
    const releaseOk = cleanup.ok !== false;
    const invalidatedStreams = typeof invalidateStreams === "function" ? invalidateStreams(reason) : 0;
    const cancelledSessionPending = typeof cancelSession === "function" ? cancelSession(reason) : 0;

    const elapsedMs = Number((performance.now() - t0).toFixed(3));
    this.lastCancel = {
      epoch: this.epoch,
      reason: String(reason || "cancelled"),
      at: Date.now(),
      elapsedMs,
      cancelledTokens,
      clearedTimers,
      abortedRetries,
      cancelledQueued,
      releasedInputs,
      releaseOk,
      cleanup,
      invalidatedStreams,
      cancelledSessionPending,
    };
    return this.lastCancel;
  }

  stats() {
    return {
      epoch: this.epoch,
      activeTokens: this.activeTokens.size,
      activeTimers: this.timers.size,
      activeRetries: this.retryAborters.size,
      droppedLateCallbacks: this.droppedLateCallbacks,
      lastCancel: this.lastCancel,
    };
  }
}

const OS_SUBSYSTEM_KINDS = new Set([
  "workspace_apply",
  "workspace_save",
  "audio_volume",
  "audio_mute",
  "audio_switch",
  "media_key",
  "chord",
  "scroll",
  "clipboard_op",
  "clear_overlay",
  "organize_folder",
  "organize_undo",
  "power_up",
  "routine_op",
  "coach_control",
]);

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
   * Verify outcome using cheapest available local signal.
   * Separates `status`: "verified" | "acknowledged" | "failed" | "cancelled" | "unknown".
   * Never trusts a bare model assertion or bare executor `ok: true` without effect evidence!
   */
  verify({
    kind = "",
    route = null,
    res = null,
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
    if (res && res.cancelled) {
      return { verified: false, status: "cancelled", uncertain: false, signal: "cancelled", detail: res.error || "Cancelled" };
    }
    if (res && res.ok === false) {
      return { verified: false, status: "failed", uncertain: false, signal: "execution_error", detail: res.error || res.reply || "Execution failed" };
    }
    if (res && (res.uncertain === true || (res.partialProgress && Number(res.partialProgress.insertedChars || 0) > 0 && res.verified !== true))) {
      return {
        verified: false,
        status: "unknown",
        uncertain: true,
        signal: "explicit_uncertainty",
        detail: res.reply || "Action reported uncertain or partial outcome",
      };
    }
    if (res && res.verified === false) {
      if (res.verifyStatus === "acknowledged") {
        return {
          verified: false,
          status: "acknowledged",
          uncertain: false,
          signal: res.verifyVia || "sub_acknowledged",
          detail: res.reply || "Action acknowledged by OS/driver without post-state readback",
        };
      }
      return {
        verified: false,
        status: res.verifyStatus === "unknown" ? "unknown" : "failed",
        uncertain: true,
        signal: res.verifyVia || "explicit_unverified",
        detail: res.reply || "Sub-operation could not verify effect",
      };
    }

    const effKind = kind || (route && route.kind) || "";

    // Read-only / inspection routes are verified when their query returns ok
    if (route && isReadOnlyRoute(route) && res && res.ok) {
      return { verified: true, status: "verified", uncertain: false, signal: "read_only_complete", detail: "Read-only query succeeded" };
    }

    // 0) Route-specific App/URL Open verification MUST run BEFORE trusting `res.verified === true`!
    //    A changed HWND, changed DOM URL, or contradicting sub-verifier can NEVER prove an unrelated target!
    if (effKind === "open") {
      const rawTarget = String((route && (route.target || route.url || route.label)) || expected.query || "").trim();
      const openPlan = rawTarget ? resolveOpenTarget(rawTarget, { forceWeb: Boolean(route && route.forceWeb) }) : { kind: "unknown" };
      const isUrlOpen = openPlan.kind === "url" || /^https?:\/\//i.test(rawTarget);

      if (isUrlOpen) {
        const expectedUrl = openPlan.url || rawTarget;
        const observedDomUrl = (domAfter && domAfter.url) || (after && (after.url || after.tabUrl)) || (res && res.observedUrl) || "";
        if (observedDomUrl) {
          const urlCheck = doesUrlMatchExpectedTarget(expectedUrl, observedDomUrl, {
            redirectChain: (res && res.redirectChain) || (domAfter && domAfter.redirectChain) || null,
            permittedRedirects: (res && res.permittedRedirects) || null,
          });
          return {
            verified: urlCheck.matched,
            status: urlCheck.matched ? "verified" : "failed",
            uncertain: false,
            signal: urlCheck.matched ? "dom_state" : "dom_target_mismatch",
            detail: urlCheck.detail,
          };
        }
        if (after) {
          const afterProc = normalizeProcName(after.appName);
          if (afterProc && !BROWSER_PROCESS_SET.has(afterProc)) {
            return {
              verified: false,
              status: "failed",
              uncertain: false,
              signal: "wrong_application_process",
              detail: `Expected browser navigation to "${expectedUrl}", but foreground is "${after.appName}".`,
            };
          }
          return {
            verified: false,
            status: "unknown",
            uncertain: true,
            signal: "url_observation_unavailable",
            detail: `Browser "${after.appName || "window"}" is active, but the observed URL is unavailable to confirm "${expectedUrl}".`,
          };
        }
        if (res && (res.observedUrl || (res.url && res.urlVerified))) {
          const observed = res.observedUrl || "";
          if (observed) {
            const urlCheck = doesUrlMatchExpectedTarget(expectedUrl, observed, {
              redirectChain: res.redirectChain || null,
              permittedRedirects: res.permittedRedirects || null,
            });
            return {
              verified: urlCheck.matched,
              status: urlCheck.matched ? "verified" : "failed",
              uncertain: false,
              signal: urlCheck.matched ? "sub_verifier" : "dom_target_mismatch",
              detail: urlCheck.detail,
            };
          }
        }
        if (res && res.verified === true && res.url && !res.observedUrl) {
          return {
            verified: false,
            status: "unknown",
            uncertain: true,
            signal: "url_observation_unavailable",
            detail: `Open reported success for "${expectedUrl}", but no observed destination URL was available.`,
          };
        }
        return {
          verified: false,
          status: "unknown",
          uncertain: true,
          signal: "missing_observation",
          detail: `No post-navigation DOM or window observation available to confirm "${expectedUrl}".`,
        };
      }

      // Application / Folder open verification
      if (after) {
        const appCheck = doesWindowMatchAppTarget(rawTarget, after, { plan: openPlan });
        if (appCheck.matched) {
          return {
            verified: true,
            status: "verified",
            uncertain: false,
            signal: "window_metadata",
            detail: appCheck.detail,
          };
        }
        const beforeHwnd = before ? Number(before.hwnd || 0) : 0;
        const afterHwnd = Number(after.hwnd || 0);
        const unchanged = Boolean(before && beforeHwnd && afterHwnd && beforeHwnd === afterHwnd);
        return {
          verified: false,
          status: "failed",
          uncertain: unchanged,
          signal: unchanged ? "window_unchanged" : appCheck.reason || "wrong_window_target",
          detail: appCheck.detail,
        };
      }
      if (res && res.verified === true && res.appName) {
        const subCheck = doesWindowMatchAppTarget(rawTarget, res, { plan: openPlan });
        if (subCheck.matched) {
          return { verified: true, status: "verified", uncertain: false, signal: "sub_verifier", detail: subCheck.detail };
        }
        return { verified: false, status: "failed", uncertain: false, signal: subCheck.reason, detail: subCheck.detail };
      }
      return {
        verified: false,
        status: "unknown",
        uncertain: true,
        signal: "missing_observation",
        detail: `No post-launch window observation available to confirm "${rawTarget}".`,
      };
    }

    // 0b) Route-specific Window Focus & Browser Tab Selection (checked before trusting `res.verified`)
    if (effKind === "focus_app" || effKind === "switch_window") {
      const q = expected.query || (route && (route.query || route.target)) || "";
      const obs = after || (res && res.appName ? res : null);
      if (!obs) {
        return {
          verified: false,
          status: "unknown",
          uncertain: true,
          signal: "missing_observation",
          detail: `No foreground window observation available to confirm switching to "${q}".`,
        };
      }
      const check = verifyActionOutcome("switch_window", before || {}, obs, { query: q });
      return {
        verified: check.verified,
        status: check.verified ? "verified" : "failed",
        uncertain: false,
        signal: "window_metadata",
        detail: check.detail || (check.verified ? "Window focus verified" : "Foreground window did not match target"),
      };
    }

    if (effKind === "browser_tabs_select") {
      const tabObs = (res && res.tab) || (after && (after.activeTab || (after.index !== undefined || after.tabId !== undefined || after.title !== undefined ? after : null)));
      if (!tabObs) {
        return {
          verified: false,
          status: "unknown",
          uncertain: true,
          signal: "missing_tab_observation",
          detail: "No post-selection browser tab observation available.",
        };
      }
      const check = verifyActionOutcome("select_tab", before || {}, tabObs, route || expected);
      return {
        verified: check.verified,
        status: check.verified ? "verified" : "failed",
        uncertain: false,
        signal: "tab_state",
        detail: check.verified ? "Browser tab selection verified" : "Active browser tab did not match requested target",
      };
    }

    // Trusted sub-verifier for routes with dedicated internal readback proof (e.g. text-composer, cross-app, closeWindow)
    if (res && res.verified === true) {
      return { verified: true, status: "verified", uncertain: false, signal: res.verifyVia || res.via || "sub_verifier", detail: "Verified by local action handler" };
    }

    // Non-foreground OS subsystem & driver-dispatched input routes (audio, media_key, chord, scroll, workspace, overlay):
    // Separate concrete state readback (`verified`) from bare OS/driver acknowledgement (`acknowledged`).
    if (OS_SUBSYSTEM_KINDS.has(effKind) && res && res.ok) {
      const subVerified = Boolean(
        typeof res.restoredWindows === "number" ||
          typeof res.movedCount === "number" ||
          typeof res.muted === "boolean" ||
          typeof res.level === "number" ||
          res.closedVerified === true
      );
      return {
        verified: subVerified,
        status: subVerified ? "verified" : "acknowledged",
        uncertain: false,
        signal: subVerified ? "os_subsystem_verified" : "driver_acknowledged_only",
        detail: subVerified
          ? res.reply || "OS subsystem state verified"
          : "OS/input subsystem acknowledged dispatch without independent effect readback.",
      };
    }

    // 1) Browser DOM state signal (route-specific: must match expected URL or expected DOM field value)
    if (domAfter && typeof domAfter === "object") {
      if (expected.urlIncludes) {
        const urlCheck = doesUrlMatchExpectedTarget(expected.urlIncludes, domAfter.url || "");
        const matched = Boolean(urlCheck.matched);
        return {
          verified: matched,
          status: matched ? "verified" : "failed",
          uncertain: false,
          signal: matched ? "dom_state" : "dom_target_mismatch",
          detail: matched ? "DOM URL matched expected target" : `Observed DOM URL "${domAfter.url || ""}" did not match "${expected.urlIncludes}"`,
        };
      }
      if (expected.domValue !== undefined && domAfter.observedValue !== undefined) {
        const check = verifyActionOutcome("dom_fill", domBefore || {}, domAfter, { expectedValue: expected.domValue });
        return {
          verified: check.verified,
          status: check.verified ? "verified" : "failed",
          uncertain: !check.verified,
          signal: "dom_state",
          detail: check.verified ? "DOM value matched" : "DOM value mismatch",
        };
      }
      if (
        (effKind === "dom_click" || effKind === "cdp_act") &&
        domBefore &&
        domBefore.tabId === domAfter.tabId &&
        domBefore.stateId &&
        domAfter.stateId &&
        domBefore.stateId !== domAfter.stateId
      ) {
        return { verified: true, status: "verified", uncertain: false, signal: "dom_state", detail: "Target tab DOM state transitioned" };
      }
    }

    // 2) Native UIA state signal
    if (after && typeof after === "object") {
      if (expected.focusedValue !== undefined) {
        const val = after.focus ? after.focus.value : null;
        if (val === null || val === undefined) {
          return { verified: false, status: "unknown", uncertain: true, signal: "uia_readback_unavailable", detail: "Focused control does not expose readable value" };
        }
        const beforeVal = before && before.focus && typeof before.focus.value === "string" ? before.focus.value : null;
        const expStr = String(expected.focusedValue);
        const deltaConfirmed =
          beforeVal !== null && beforeVal.includes(expStr)
            ? val.length >= beforeVal.length + expStr.length && val.includes(expStr)
            : val.includes(expStr);
        return {
          verified: deltaConfirmed,
          status: deltaConfirmed ? "verified" : "failed",
          uncertain: !deltaConfirmed,
          signal: "uia_state",
          detail: deltaConfirmed ? "UIA focused value delta matched" : "UIA focused value unchanged or mismatched",
        };
      }
      if (expected.readoutIncludes && Array.isArray(after.textReadouts)) {
        const needle = String(expected.readoutIncludes).toLowerCase();
        const hit = after.textReadouts.some((r) => String(r.title || "").toLowerCase().includes(needle));
        if (hit) return { verified: true, status: "verified", uncertain: false, signal: "uia_state", detail: "UIA text readout matched" };
      }
      // Control click on the SAME authorized window where UIA tree transitioned (never an unrelated app stealing foreground!)
      if (
        (effKind === "uia_click_named" || effKind === "uia_click_id") &&
        before &&
        before.hwnd &&
        after.hwnd &&
        Number(before.hwnd) === Number(after.hwnd) &&
        computeStateId(before) !== computeStateId(after)
      ) {
        return { verified: true, status: "verified", uncertain: false, signal: "uia_state", detail: "Authorized window UIA state transitioned after control invocation" };
      }
    }

    // 4) Native OCR text signal
    if (typeof ocrAfterText === "string" && expected.ocrIncludes) {
      const hit = ocrAfterText.toLowerCase().includes(String(expected.ocrIncludes).toLowerCase());
      return {
        verified: hit,
        status: hit ? "verified" : "failed",
        uncertain: !hit,
        signal: "ocr",
        detail: hit ? "Expected text verified via WinRT OCR" : "Expected OCR text not visible",
      };
    }

    // 5) Local image patch difference signal
    if (rgbaBefore && rgbaAfter && patchDims && patchDims.rect) {
      const mad = patchMad(rgbaBefore, rgbaAfter, patchDims.width, patchDims.height, patchDims.rect);
      if (mad >= (patchDims.minChangeMad || 6)) {
        return { verified: true, status: "verified", uncertain: false, signal: "local_image_diff", mad, detail: `Target region changed (MAD ${mad.toFixed(1)})` };
      }
      return { verified: false, status: "failed", uncertain: true, signal: "local_image_diff", mad, detail: "No visible change in target region" };
    }

    // 6) Model assertion alone is NEVER proof of completion!
    if (modelClaimedDone) {
      return {
        verified: false,
        status: "unknown",
        uncertain: true,
        signal: "unverified_model_assertion",
        detail: "Model claimed completion, but no local DOM, UIA, window, OCR, or pixel change confirmed the result.",
      };
    }

    // Pure fire-and-forget OS commands without UIA state (e.g. media_key volume_up, clear_overlay, workspace_apply when no state snapshot passed)
    if (res && res.ok && !before && !after) {
      return {
        verified: false,
        status: "acknowledged",
        uncertain: false,
        signal: "executor_acknowledged",
        detail: "OS/driver acknowledged dispatch without post-state observation.",
      };
    }

    return {
      verified: false,
      status: "unknown",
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

  arm(initialCursor = null, nativeBaselineSeq = null) {
    this.baselineCursor = initialCursor ? { x: initialCursor.x, y: initialCursor.y } : null;
    this.nativeBaselineSeq = Number.isFinite(Number(nativeBaselineSeq)) ? Number(nativeBaselineSeq) : null;
  }

  disarm() {
    this.baselineCursor = null;
    this.nativeBaselineSeq = null;
  }

  /**
   * Evaluate live OS input state during an active agent operation.
   * Supports both native Win32 WH_KEYBOARD_LL/WH_MOUSE_LL hook probes (distinguishing
   * LLKHF_INJECTED / LLMHF_INJECTED / SKYFALL_EXTRA_INFO from real physical hardware taps)
   * and synchronous Win32 GetAsyncKeyState / cursor deflection polling.
   */
  evaluate({
    agentActive = false,
    userKeyDown = false,
    userModifierDown = false,
    anyMouseButtonDown = false,
    agentMouseDown = false,
    currentCursor = null,
    lastAgentCursor = null, // { x, y, at }
    nativeProbe = null, // { physSeq, lastKind, x, y }
  } = {}) {
    if (!agentActive) {
      if (currentCursor) this.baselineCursor = { x: currentCursor.x, y: currentCursor.y };
      if (nativeProbe && Number.isFinite(Number(nativeProbe.physSeq))) {
        this.nativeBaselineSeq = Number(nativeProbe.physSeq);
      }
      return { takeover: false, source: null };
    }

    // 0) Low-level Windows hook physical hardware event (catches <2ms taps, modifiers, clicks, wheel)
    if (
      nativeProbe &&
      this.nativeBaselineSeq !== null &&
      Number(nativeProbe.physSeq) > this.nativeBaselineSeq
    ) {
      const kind = String(nativeProbe.lastKind || "");
      if (
        kind === "physical_keyboard" ||
        kind === "physical_modifier" ||
        kind === "physical_mouse_click" ||
        kind === "physical_mouse_wheel"
      ) {
        this.nativeBaselineSeq = Number(nativeProbe.physSeq);
        return this._trigger(kind, `Detected ${kind.replace(/_/g, " ")} via OS low-level input hook`);
      }
      if (kind === "physical_mouse_move" && Number.isFinite(Number(nativeProbe.x))) {
        const ref =
          lastAgentCursor && Number.isFinite(lastAgentCursor.x)
            ? lastAgentCursor
            : this.baselineCursor;
        if (ref) {
          const dist = Math.hypot(Number(nativeProbe.x) - ref.x, Number(nativeProbe.y) - ref.y);
          if (dist > this.mouseDeflectionPx) {
            this.nativeBaselineSeq = Number(nativeProbe.physSeq);
            return this._trigger(
              "physical_mouse_move",
              `Detected physical pointer deflection (${Math.round(dist)} px) via OS low-level input hook`
            );
          }
        }
      }
    }

    // 1) Physical user keystroke or modifier hold (keys NOT held by Skyfall's heldKeys set)
    if (userKeyDown) {
      return this._trigger("physical_keyboard", "User pressed a physical key");
    }
    if (userModifierDown) {
      return this._trigger("physical_modifier", "User held a physical modifier key");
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

const OPERATION_ID_RX = /^[A-Za-z0-9._:-]{1,128}$/;

function isValidOperationId(raw) {
  return typeof raw === "string" && raw === raw.trim() && OPERATION_ID_RX.test(raw);
}

/**
 * Authoritative bounded server-side operation lifecycle & cancellation correlation registry.
 * Separates global emergency-stop execution authority from operation-specific cancellation proof:
 *  - Tracks queued -> executing -> completed | failed | cancelled_before_execution | cancelled_during_execution
 *  - Records the exact cancelEpoch that interrupted or dequeued each operation
 *  - Never echoes an unverified caller-supplied operationId as cancelled
 *  - Prunes terminal records FIFO so memory stays strictly bounded.
 */
class OperationLifecycleTracker {
  constructor({ maxCompletedRecords = 128 } = {}) {
    this.maxCompletedRecords = Math.max(16, Math.min(1024, Number(maxCompletedRecords) || 128));
    this.seq = 0;
    this.records = new Map();
    this.stopEpochs = new Map(); // cancelEpoch -> { interruptedIds, cancelledQueuedIds, affectedIds, reason, atMs }
  }

  generateOperationId(prefix = "op") {
    this.seq += 1;
    const ts = Date.now().toString(36);
    const rnd = crypto.randomBytes(3).toString("hex");
    return `${prefix}-${ts}-${this.seq.toString(36)}-${rnd}`;
  }

  _prune() {
    if (this.records.size > this.maxCompletedRecords) {
      for (const [id, rec] of this.records.entries()) {
        if (this.records.size <= this.maxCompletedRecords) break;
        if (rec.terminal) {
          this.records.delete(id);
        }
      }
    }
    if (this.stopEpochs.size > 64) {
      for (const ep of this.stopEpochs.keys()) {
        if (this.stopEpochs.size <= 64) break;
        this.stopEpochs.delete(ep);
      }
    }
  }

  beginOperation({ operationId = null, commandSummary = "", arrivalEpoch = 1 } = {}) {
    let id = null;
    let generated = false;
    if (operationId !== null && operationId !== undefined) {
      if (!isValidOperationId(operationId)) {
        return { ok: false, error: "invalid_operation_id" };
      }
      const existing = this.records.get(operationId);
      if (existing && !existing.terminal) {
        return {
          ok: false,
          error: "duplicate_active_operation_id",
          activeState: existing.state,
        };
      }
      id = operationId;
    } else {
      id = this.generateOperationId("op");
      generated = true;
    }
    const now = Date.now();
    const rec = {
      operationId: id,
      generated,
      commandSummary: String(commandSummary || "").slice(0, 120),
      state: "queued",
      terminal: false,
      arrivalEpoch: Number(arrivalEpoch) || 1,
      execEpoch: null,
      affectedByEpoch: null,
      cancelReason: null,
      interrupted: false,
      cancelledBeforeExecution: false,
      createdAtMs: now,
      startedAtMs: null,
      finishedAtMs: null,
      cleanup: null,
    };
    this.records.set(id, rec);
    this._prune();
    return { ok: true, operationId: id, generated, record: rec };
  }

  markExecuting(operationId, execEpoch = 1) {
    const rec = this.records.get(String(operationId || ""));
    if (!rec) return null;
    if (rec.state === "cancelled_before_execution" || rec.affectedByEpoch !== null) {
      return rec;
    }
    rec.state = "executing";
    rec.execEpoch = Number(execEpoch) || rec.arrivalEpoch;
    rec.startedAtMs = Date.now();
    return rec;
  }

  isCancelled(operationId) {
    const rec = this.records.get(String(operationId || ""));
    return Boolean(
      rec &&
        (rec.affectedByEpoch !== null ||
          rec.state === "cancelled_before_execution" ||
          rec.state === "cancelled_during_execution")
    );
  }

  getRecord(operationId) {
    return this.records.get(String(operationId || "")) || null;
  }

  /**
   * Atomically record which queued and executing operations were affected by `cancelEpoch`.
   * Must be invoked inside `triggerHardStop` right as cancellation occurs.
   */
  noteEpochCancel({ cancelEpoch, reason = "cancelled", cleanup = null } = {}) {
    const epoch = Number(cancelEpoch) || 0;
    const now = Date.now();
    const interruptedIds = [];
    const cancelledQueuedIds = [];
    for (const rec of this.records.values()) {
      if (rec.terminal || rec.affectedByEpoch !== null) continue;
      if (rec.state === "executing") {
        rec.affectedByEpoch = epoch;
        rec.cancelReason = String(reason || "cancelled");
        rec.interrupted = true;
        rec.cleanup = cleanup;
        interruptedIds.push(rec.operationId);
      } else if (rec.state === "queued") {
        rec.state = "cancelled_before_execution";
        rec.terminal = true;
        rec.affectedByEpoch = epoch;
        rec.cancelReason = String(reason || "cancelled");
        rec.cancelledBeforeExecution = true;
        rec.interrupted = false;
        rec.finishedAtMs = now;
        rec.cleanup = cleanup;
        cancelledQueuedIds.push(rec.operationId);
      }
    }
    const affectedIds = [...interruptedIds, ...cancelledQueuedIds];
    const summary = {
      cancelEpoch: epoch,
      reason: String(reason || "cancelled"),
      atMs: now,
      interruptedIds,
      cancelledQueuedIds,
      affectedIds,
    };
    this.stopEpochs.set(epoch, summary);
    this._prune();
    return summary;
  }

  /**
   * Compute authoritative stop correlation for `/v1/stop` purely from server-side state.
   * Never echoes an unmatched, invalid, or already-completed `requestedOperationId` as `operationId`.
   */
  correlateStopReport({ cancelEpoch, requestedOperationId = null, rawOperationIdInvalid = false } = {}) {
    const epoch = Number(cancelEpoch) || 0;
    const epInfo = this.stopEpochs.get(epoch) || {
      interruptedIds: [],
      cancelledQueuedIds: [],
      affectedIds: [],
    };
    if (rawOperationIdInvalid) {
      return {
        correlatedOperationId: null,
        requestedOperationId: null,
        requestedOperationAffected: false,
        requestedOperationInterrupted: false,
        requestedOperationState: "invalid_operation_id",
        affectedOperationIds: [...epInfo.affectedIds],
        interruptedOperationIds: [...epInfo.interruptedIds],
        cancelledQueuedOperationIds: [...epInfo.cancelledQueuedIds],
      };
    }
    const hasReqId = typeof requestedOperationId === "string" && requestedOperationId.length > 0;
    if (!hasReqId) {
      const singleActive = epInfo.interruptedIds.length === 1 ? epInfo.interruptedIds[0] : null;
      return {
        correlatedOperationId: singleActive,
        requestedOperationId: null,
        requestedOperationAffected: null,
        requestedOperationInterrupted: null,
        requestedOperationState: null,
        affectedOperationIds: [...epInfo.affectedIds],
        interruptedOperationIds: [...epInfo.interruptedIds],
        cancelledQueuedOperationIds: [...epInfo.cancelledQueuedIds],
      };
    }

    const reqId = requestedOperationId;
    if (epInfo.interruptedIds.includes(reqId)) {
      return {
        correlatedOperationId: reqId,
        requestedOperationId: reqId,
        requestedOperationAffected: true,
        requestedOperationInterrupted: true,
        requestedOperationState: "interrupted_active",
        affectedOperationIds: [...epInfo.affectedIds],
        interruptedOperationIds: [...epInfo.interruptedIds],
        cancelledQueuedOperationIds: [...epInfo.cancelledQueuedIds],
      };
    }
    if (epInfo.cancelledQueuedIds.includes(reqId)) {
      return {
        correlatedOperationId: reqId,
        requestedOperationId: reqId,
        requestedOperationAffected: true,
        requestedOperationInterrupted: false,
        requestedOperationState: "cancelled_before_execution",
        affectedOperationIds: [...epInfo.affectedIds],
        interruptedOperationIds: [...epInfo.interruptedIds],
        cancelledQueuedOperationIds: [...epInfo.cancelledQueuedIds],
      };
    }

    const rec = this.records.get(reqId);
    let reqState = "unknown_operation";
    if (rec) {
      if (rec.state === "completed" || rec.state === "failed") {
        reqState = "already_completed";
      } else if (rec.affectedByEpoch !== null && rec.affectedByEpoch !== epoch) {
        reqState = "already_cancelled_earlier_epoch";
      } else {
        reqState = rec.state;
      }
    }
    return {
      correlatedOperationId: null,
      requestedOperationId: reqId,
      requestedOperationAffected: false,
      requestedOperationInterrupted: false,
      requestedOperationState: reqState,
      affectedOperationIds: [...epInfo.affectedIds],
      interruptedOperationIds: [...epInfo.interruptedIds],
      cancelledQueuedOperationIds: [...epInfo.cancelledQueuedIds],
    };
  }

  hasActiveOperations() {
    for (const rec of this.records.values()) {
      if (!rec.terminal) return true;
    }
    return false;
  }

  finalizeOperation(operationId, { ok = false, cancelled = false, cancelledBeforeExecution = false, completedBeforeStop = false, currentEpoch = 1 } = {}) {
    const rec = this.records.get(String(operationId || ""));
    if (!rec) return null;
    rec.finishedAtMs = Date.now();
    rec.terminal = true;
    if (completedBeforeStop && ok && !cancelled && !cancelledBeforeExecution) {
      rec.state = "completed";
      rec.interrupted = false;
      rec.completedBeforeStop = true;
      this._prune();
      return rec;
    }
    if (rec.cancelledBeforeExecution || cancelledBeforeExecution) {
      rec.state = "cancelled_before_execution";
      rec.cancelledBeforeExecution = true;
      rec.interrupted = false;
      if (rec.affectedByEpoch === null) rec.affectedByEpoch = Number(currentEpoch) || 1;
    } else if (cancelled || rec.affectedByEpoch !== null) {
      rec.state = "cancelled_during_execution";
      rec.interrupted = rec.startedAtMs !== null;
      if (rec.affectedByEpoch === null) rec.affectedByEpoch = Number(currentEpoch) || 1;
    } else {
      rec.state = ok ? "completed" : "failed";
      rec.interrupted = false;
    }
    this._prune();
    return rec;
  }

  stats() {
    let activeCount = 0;
    let queuedCount = 0;
    for (const r of this.records.values()) {
      if (!r.terminal) {
        if (r.state === "executing") activeCount += 1;
        else if (r.state === "queued") queuedCount += 1;
      }
    }
    return {
      totalRecords: this.records.size,
      maxCompletedRecords: this.maxCompletedRecords,
      activeCount,
      queuedCount,
    };
  }
}

module.exports = {
  RISK_CLASSES,
  MANDATORY_GATE_RULES,
  OPERATION_ID_RX,
  isValidOperationId,
  redactActionSummary,
  CentralActionAuthorizer,
  ObservationBindingGuard,
  computeTargetFingerprint,
  CancellationController,
  OperationLifecycleTracker,
  LocalResultVerifier,
  HumanTakeoverDetector,
};
