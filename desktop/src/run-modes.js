"use strict";

/**
 * Skyfall Run Modes — Turbo Decision + YOLO (no-popup) mode.
 *
 * Turbo Decision:
 *   Routes the brain's quick yes/no and pick-one screen checks to Google's
 *   non-generative Gemini Decision 2 model (single forward pass, ~120-170 ms,
 *   0 output tokens). The big planning model is only used for real planning.
 *   Needs a Gemini API key; without one Skyfall stays on the offline checker
 *   and says so honestly.
 *
 * YOLO Mode:
 *   Skips the approval card for everyday actions so power users can fly.
 *   It lives in memory only (always back to Safety Mode after Skyfall restarts),
 *   can auto-expire, and NEVER skips the hard gates below:
 *     - PowerShell / shell commands
 *     - passwords, passcodes, credentials, secret relay
 *     - money (pay, buy, checkout, transfer, send money)
 *     - permanent deletes, deleting accounts, formatting/wiping drives, uninstalling
 *     - any summary that contains hidden/invisible characters
 *   Esc×2, Privacy Shield, and the drive-mode mouse/keyboard takeover pause stay on.
 */

const TURBO_DECIDER = "gemini-decision:gemini-decision-2";
const OFFLINE_DECIDER = "local";

function isTurboDeciderSpec(spec) {
  const s = String(spec || "").trim().toLowerCase();
  return s.startsWith("gemini-decision") || s.startsWith("gemini:gemini-decision");
}

function hasGeminiKey(cfg = {}) {
  return Boolean(cfg && cfg.configuredKeys && cfg.configuredKeys.gemini);
}

/**
 * The decider spec the brain should run with, given saved settings.
 * Never hands the brain a Gemini decider without a key (that would just fail every check),
 * and ALWAYS forces offline local decider when strict Zero-Cloud Mode is enabled.
 */
function resolveDecider(cfg = {}) {
  if (cfg && cfg.zeroCloudMode) {
    return OFFLINE_DECIDER;
  }
  const saved = String((cfg && cfg.decider) || "").trim() || OFFLINE_DECIDER;
  if (cfg && cfg.turboDecision) {
    return hasGeminiKey(cfg) ? TURBO_DECIDER : isTurboDeciderSpec(saved) ? OFFLINE_DECIDER : saved;
  }
  if (isTurboDeciderSpec(saved) && !hasGeminiKey(cfg)) return OFFLINE_DECIDER;
  return saved;
}

function zeroCloudStatus(cfg = {}) {
  const on = Boolean(cfg && cfg.zeroCloudMode);
  return {
    on,
    mode: on ? "zero_cloud" : "hybrid",
    allowsRemoteModels: !on,
    allowsRemoteDecider: !on,
    reply: on
      ? "Zero-Cloud Mode is on — Skyfall executes strictly with local Windows UIA, OCR, playbooks, and Browser DOM (0 cloud model or remote decision requests)."
      : "Zero-Cloud Mode is off — Skyfall runs locally first and escalates to budgeted AI only when local lanes cannot resolve a task.",
  };
}

function turboStatus(cfg = {}) {
  const wanted = Boolean(cfg && cfg.turboDecision);
  const zeroCloud = Boolean(cfg && cfg.zeroCloudMode);
  const keyReady = hasGeminiKey(cfg);
  const decider = resolveDecider(cfg);
  const active = isTurboDeciderSpec(decider);
  let reply;
  if (zeroCloud) {
    reply = "Turbo Decision is paused by Zero-Cloud Mode — all screen checks run offline with 0 remote API calls.";
  } else if (active) {
    reply = "Turbo Decision is on — quick screen checks use Gemini Decision 2 (~150 ms, 0 output tokens; remote input request counted separately).";
  } else if (wanted && !keyReady) {
    reply = "Turbo Decision needs a Gemini API key. Add one in Skyfall settings (free at aistudio.google.com), then it turns on automatically.";
  } else {
    reply = "Turbo Decision is off — quick screen checks use the built-in offline checker.";
  }
  return {
    on: wanted,
    active,
    pausedByZeroCloud: Boolean(wanted && zeroCloud),
    needsKey: !zeroCloud && wanted && !keyReady,
    keyReady,
    decider,
    model: active ? "gemini-decision-2" : null,
    remoteInference: active,
    reply,
  };
}

// ---------------------------------------------------------------------------
// YOLO hard gates
// ---------------------------------------------------------------------------

const HARD_GATES = [
  { id: "shell", label: "PowerShell / system commands", rx: /\b(?:powershell|pwsh|cmd\.exe|shell\s+command|run\s+command|terminal\s+command|registry|regedit)\b/i },
  {
    id: "secrets",
    label: "passwords and secrets",
    rx: /\b(?:passwords?|passcodes?|passphrase|credentials?|secret\s*relay|api\s*keys?|2fa|one[-\s]?time\s+code|otp|recovery\s+codes?|seed\s+phrase|private\s+key)\b/i,
  },
  {
    id: "money",
    label: "payments and purchases",
    rx: /\b(?:pay(?:ment|ing)?|purchase|buy(?:\s+now)?|check\s?out|place\s+(?:the\s+)?order|transfer(?:ring)?\s+(?:money|funds|\$)|send\s+(?:money|funds|payment)|wire\s+(?:money|transfer)|donate|subscribe\s+(?:now|and\s+pay)|credit\s+card|bank\s+account|crypto|bitcoin)\b/i,
  },
  {
    id: "destructive",
    label: "permanent deletes and wipes",
    rx: /\b(?:delete\s+(?:my\s+|the\s+|this\s+)?account|permanently\s+delete|delete\s+forever|empty\s+(?:the\s+)?(?:recycle\s+bin|trash)|format\s+(?:the\s+)?(?:drive|disk|[a-z]:)|wipe|factory\s+reset|erase\s+all|uninstall|remove\s+(?:all|every)\b|drop\s+(?:table|database))\b/i,
  },
];

const HARD_GATE_APP_LABELS = /\b(?:windows\s+powershell|powershell|secret\s+relay|terminal)\b/i;

/**
 * Returns the hard gate an approval summary falls into, or null if YOLO may auto-approve it.
 */
function findHardGate({ summary = "", appLabel = "", hasHidden = false, hardGate = false } = {}) {
  if (hardGate) return { id: "explicit", label: "always-ask actions" };
  if (hasHidden) return { id: "hidden", label: "text with hidden characters" };
  if (HARD_GATE_APP_LABELS.test(String(appLabel || ""))) {
    return /secret/i.test(appLabel) ? HARD_GATES[1] : HARD_GATES[0];
  }
  const text = String(summary || "");
  for (const gate of HARD_GATES) {
    if (gate.rx.test(text)) return gate;
  }
  return null;
}

class YoloMode {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.enabled = false;
    this.enabledAt = 0;
    this.expiresAt = 0;
    this.autoApproved = 0;
    this.heldBack = 0;
  }

  enable({ minutes = 0 } = {}) {
    const mins = Math.max(0, Math.min(24 * 60, Number(minutes) || 0));
    this.enabled = true;
    this.enabledAt = this.now();
    this.expiresAt = mins > 0 ? this.enabledAt + mins * 60 * 1000 : 0;
    return this.status();
  }

  disable() {
    this.enabled = false;
    this.expiresAt = 0;
    return this.status();
  }

  isActive() {
    if (!this.enabled) return false;
    if (this.expiresAt && this.now() >= this.expiresAt) {
      this.enabled = false;
      this.expiresAt = 0;
      return false;
    }
    return true;
  }

  /**
   * Decide whether an approval request may be auto-approved.
   * @returns {{ autoApprove: boolean, gate: object|null, reason: string }}
   */
  evaluate(request = {}) {
    if (!this.isActive()) return { autoApprove: false, gate: null, reason: "safety_mode" };
    const gate = findHardGate(request);
    if (gate) {
      this.heldBack += 1;
      return { autoApprove: false, gate, reason: `hard_gate:${gate.id}` };
    }
    this.autoApproved += 1;
    return { autoApprove: true, gate: null, reason: "yolo" };
  }

  status() {
    const active = this.isActive();
    const minutesLeft = active && this.expiresAt ? Math.max(0, Math.ceil((this.expiresAt - this.now()) / 60000)) : null;
    return {
      on: active,
      mode: active ? "yolo" : "safety",
      expiresAt: active && this.expiresAt ? this.expiresAt : null,
      minutesLeft,
      autoApproved: this.autoApproved,
      heldBack: this.heldBack,
      alwaysAsks: HARD_GATES.map((g) => g.label),
      reply: active
        ? `YOLO Mode is on${minutesLeft ? ` for ${minutesLeft} more minute${minutesLeft === 1 ? "" : "s"}` : ""} — no approval popups, except for PowerShell, passwords, payments, and permanent deletes. Press Esc twice anytime to stop.`
        : "Safety Mode is on — Skyfall asks before risky actions.",
    };
  }
}

module.exports = {
  TURBO_DECIDER,
  OFFLINE_DECIDER,
  HARD_GATES,
  YoloMode,
  findHardGate,
  isTurboDeciderSpec,
  resolveDecider,
  turboStatus,
  zeroCloudStatus,
};
