"use strict";

/**
 * Destination-binding contract for dependent writes.
 * Capture and comparison share one canonical observation normalizer so nested
 * browser/UIA fields cannot silently disagree with top-level fields.
 */

const DEPENDENT_WRITE_KINDS = new Set([
  "type_text",
  "compose_text",
  "paste",
  "chord",
  "mouse_local",
  "uia_click",
  "uia_click_named",
  "uia_hover",
  "uia_point",
  "cursor_point",
  "dom_act",
  "cdp_act",
  "browser_dom",
  "set_value",
  "scroll",
  "uia_number",
  "uia_drag",
  "key_hold",
  "media_key",
]);

const RELEASE_ONLY_KINDS = new Set([
  "key_release",
]);

const READ_ONLY_KINDS = new Set([
  "browser_tabs_list",
  "followup_list",
  "followup_check",
  "workspace_list",
  "audio_list",
  "cdp_tabs",
  "cdp_inspect",
  "cdp_read",
  "show_numbers",
  "clear_overlay",
  "showcase_demo",
]);

const TARGET_INDEPENDENT_KINDS = new Set([
  "audio_volume",
  "audio_mute",
  "audio_switch",
  "media_key",
  "clipboard_op",
  "routine_op",
  "atlas_sync",
  "workspace_save",
  "correction_stop",
  "save_shortcut",
  "run_mode",
  "app_update",
  "route_antigravity_voice",
]);

const DESTINATION_ESTABLISHING_KINDS = new Set([
  "open",
  "focus_app",
  "switch_window",
  "browser_tabs_select",
  "monitor_window_focus",
  "workspace_apply",
  "followup_return",
  "followup_other",
]);

const SPATIAL_MUTATION_ACTIONS = new Set([
  "close",
  "quit",
  "minimize",
  "maximize",
  "restore",
  "move",
  "resize",
]);

const BOUND_MUTATION_KINDS = new Set([
  ...DEPENDENT_WRITE_KINDS,
  "window_manage",
  "spatial_window",
  "monitor_window_move",
  "followup_repeat",
  "browser_tabs_close",
  "ext_close_duplicates",
  "ext_group_tabs",
  "ext_mute_tab",
  "shell",
]);

const ALL_CLASSIFIED_ROUTE_KINDS = new Set([
  ...RELEASE_ONLY_KINDS,
  ...READ_ONLY_KINDS,
  ...TARGET_INDEPENDENT_KINDS,
  ...DESTINATION_ESTABLISHING_KINDS,
  ...BOUND_MUTATION_KINDS,
]);

function isReleaseOnly(route) {
  return Boolean(route && RELEASE_ONLY_KINDS.has(String(route.kind || "")));
}

function isSpatialMutation(route) {
  if (!route) return false;
  const kind = String(route.kind || "");
  if (kind === "monitor_window_move") return true;
  if (kind !== "spatial_window") return false;
  const action = String(route.action || "focus").trim().toLowerCase();
  return SPATIAL_MUTATION_ACTIONS.has(action) || action !== "focus";
}

function isDestinationEstablishing(route) {
  if (!route) return false;
  const kind = String(route.kind || "");
  if (kind === "spatial_window") {
    return !isSpatialMutation(route);
  }
  return DESTINATION_ESTABLISHING_KINDS.has(kind);
}

/**
 * Inverted fail-closed binding policy:
 * Every route that can change state MUST be bound to a verified target window
 * unless it is explicitly classified as release-only cleanup, read-only,
 * target-independent, destination-establishing (pure navigation), or a
 * named-app window_manage command (e.g. "close notepad").
 * Unknown / null routes MUST be bound.
 */
function routeRequiresTargetBinding(route) {
  if (!route || !route.kind) return true;
  const kind = String(route.kind);
  if (RELEASE_ONLY_KINDS.has(kind)) return false;
  if (kind === "spatial_window") {
    return isSpatialMutation(route);
  }
  if (kind === "monitor_window_move") return true;
  if (kind === "window_manage") {
    return Boolean(route.activeWindow || !String(route.query || "").trim());
  }
  if (READ_ONLY_KINDS.has(kind)) return false;
  if (TARGET_INDEPENDENT_KINDS.has(kind)) return false;
  if (DESTINATION_ESTABLISHING_KINDS.has(kind)) return false;
  return true;
}

const PROCESS_ALIASES = Object.freeze({
  chrome: "chrome",
  msedge: "msedge",
  edge: "msedge",
  notepad: "notepad",
  calculatorapp: "calculatorapp",
  calc: "calculatorapp",
  calculator: "calculatorapp",
  explorer: "explorer",
});

function isDependentWrite(route) {
  return Boolean(route && DEPENDENT_WRITE_KINDS.has(String(route.kind || "")));
}

function normalizeProcName(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, "");
}

function canonicalProcess(raw) {
  const proc = normalizeProcName(raw);
  return PROCESS_ALIASES[proc] || proc;
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function normalizeDestinationObservation(state) {
  if (!state || typeof state !== "object") {
    return { ok: false, error: "missing_destination_evidence", observation: null };
  }
  const activeTab = state.activeTab && typeof state.activeTab === "object" ? state.activeTab : null;
  const focus = state.focus && typeof state.focus === "object" ? state.focus : null;
  const nestedTabId = activeTab ? firstDefined(activeTab.tabId, activeTab.id, activeTab.index) : undefined;
  const topTabId = firstDefined(state.tabId);
  if (nestedTabId !== undefined && topTabId !== undefined && String(nestedTabId) !== String(topTabId)) {
    return { ok: false, error: "conflicting_tab_identity", observation: null };
  }
  const nestedUrl = activeTab && activeTab.url ? String(activeTab.url) : "";
  const topUrl = String(state.documentId || state.url || "");
  if (nestedUrl && topUrl && nestedUrl !== topUrl) {
    return { ok: false, error: "conflicting_document_identity", observation: null };
  }
  const runtimeId = focus ? firstDefined(focus.id, focus.runtimeId) : firstDefined(state.runtimeId);
  const automationId = focus ? firstDefined(focus.automationId) : firstDefined(state.automationId);
  const nestedElement = firstDefined(focus && focus.elementId, runtimeId);
  const topElement = firstDefined(state.elementId);
  if (nestedElement && topElement && String(nestedElement) !== String(topElement) && String(runtimeId || "") !== String(topElement)) {
    return { ok: false, error: "conflicting_element_identity", observation: null };
  }
  return {
    ok: true,
    observation: {
      appName: String(state.appName || "").trim(),
      processName: canonicalProcess(state.appName || state.exe || ""),
      pid: Number(state.pid || 0) || 0,
      hwnd: Number(state.hwnd || 0) || 0,
      windowTitle: String(state.windowTitle || state.title || ""),
      windowId: state.windowId || null,
      browser: state.browser || (activeTab && activeTab.browser) || null,
      tabId: firstDefined(topTabId, nestedTabId),
      documentId: topUrl || nestedUrl || "",
      elementId: firstDefined(topElement, nestedElement) || "",
      runtimeId: runtimeId || "",
      automationId: automationId || "",
      editable: focus ? focus.editable !== false && focus.isEditable !== false : state.editable ?? null,
      isPassword: Boolean((focus && focus.isPassword) || state.isPassword),
      observationVersion: state.version ?? null,
    },
  };
}

function reconcileDestinationEvidence(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const normalized = normalizeDestinationObservation(source);
    if (!normalized.ok) return normalized;
    const obs = normalized.observation;
    for (const [key, value] of Object.entries(obs)) {
      if (value === undefined || value === null || value === "" || value === 0) continue;
      if (merged[key] !== undefined && merged[key] !== null && merged[key] !== "" && merged[key] !== 0) {
        if (String(merged[key]) !== String(value) && key !== "windowTitle" && key !== "appName" && key !== "editable" && key !== "isPassword") {
          return { ok: false, error: "conflicting_destination_evidence", observation: null };
        }
      }
      if (merged[key] === undefined || merged[key] === null || merged[key] === "" || merged[key] === 0) {
        merged[key] = value;
      }
    }
    if (obs.isPassword) merged.isPassword = true;
  }
  if (!merged.appName && !merged.hwnd) {
    return { ok: false, error: "missing_destination_evidence", observation: null };
  }
  return { ok: true, observation: merged };
}

function authorizeDestinationEffect(bound, current, extras = {}) {
  if (!current || typeof current !== "object") {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Fresh destination evidence is unavailable; refused to authorize input from a stale snapshot.",
    };
  }
  if (current.stale === true || (current.cached === true && extras.requireFresh !== false)) {
    return {
      ok: false,
      error: "stale_destination_evidence",
      reply: "Cached destination evidence cannot authorize a platform write.",
    };
  }
  if (!bound) {
    if (current.isPassword || (current.focus && current.focus.isPassword)) {
      return { ok: false, error: "password_field_blocked", reply: "Blocked by Privacy Shield: focused control is a password field." };
    }
    return { ok: true, reason: "fresh_unbound_destination" };
  }
  return compareDestinationBinding(bound, current, extras);
}

function captureDestinationBinding(state, extras = {}) {
  const normalized = normalizeDestinationObservation(state);
  if (!normalized.ok || !normalized.observation) return null;
  const obs = normalized.observation;
  if (!obs.hwnd && !obs.appName) return null;
  return {
    ...obs,
    sessionGeneration: extras.sessionGeneration ?? null,
    instructionRevision: extras.instructionRevision ?? null,
    cancellationEpoch: extras.cancellationEpoch ?? null,
    observationVersion: obs.observationVersion ?? extras.observationVersion ?? null,
  };
}

function missingRequired(boundValue, currentValue) {
  if (boundValue === undefined || boundValue === null || boundValue === "" || boundValue === 0) return false;
  return currentValue === undefined || currentValue === null || currentValue === "" || currentValue === 0;
}

function compareDestinationBinding(bound, current, extras = {}) {
  if (!bound) return { ok: true, reason: "no_bound_destination" };
  if (!current || typeof current !== "object") {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Destination evidence disappeared before the dependent write.",
    };
  }
  if (extras.cancelled) {
    return { ok: false, error: "cancelled", reply: "Dependent write stopped because the task was cancelled." };
  }
  if (extras.takeover) {
    return { ok: false, error: "human_takeover", reply: "Dependent write stopped because the user took over." };
  }
  if (extras.shielded) {
    return { ok: false, error: "privacy_shielded", reply: "Dependent write stopped because Privacy Shield became active." };
  }
  if (
    bound.sessionGeneration != null &&
    extras.sessionGeneration != null &&
    Number(bound.sessionGeneration) !== Number(extras.sessionGeneration)
  ) {
    return { ok: false, error: "session_generation_mismatch", reply: "Session generation changed before the dependent write." };
  }
  if (
    bound.instructionRevision != null &&
    extras.instructionRevision != null &&
    Number(bound.instructionRevision) !== Number(extras.instructionRevision)
  ) {
    return { ok: false, error: "instruction_revision_mismatch", reply: "Instruction revision changed before the dependent write." };
  }
  if (
    bound.cancellationEpoch != null &&
    extras.cancellationEpoch != null &&
    Number(bound.cancellationEpoch) !== Number(extras.cancellationEpoch)
  ) {
    return { ok: false, error: "cancelled_epoch", reply: "Cancellation epoch changed before the dependent write." };
  }

  const normalized = normalizeDestinationObservation(current);
  if (!normalized.ok) {
    return {
      ok: false,
      error: normalized.error,
      reply: "Destination observation is conflicting or incomplete.",
    };
  }
  const obs = normalized.observation;

  if (obs.isPassword) {
    return { ok: false, error: "password_field_blocked", reply: "Blocked by Privacy Shield: focused control is a password field." };
  }

  if (bound.hwnd && obs.hwnd !== Number(bound.hwnd)) {
    return {
      ok: false,
      error: obs.hwnd ? "destination_window_mismatch" : "missing_destination_evidence",
      reply: "Destination window changed or disappeared before input.",
      expectedHwnd: bound.hwnd,
      observedHwnd: obs.hwnd,
    };
  }
  if (bound.processName || bound.appName) {
    const expectedProc = canonicalProcess(bound.processName || bound.appName);
    if (!obs.processName) {
      return { ok: false, error: "missing_destination_evidence", reply: "Destination process identity is no longer observable." };
    }
    if (expectedProc && obs.processName !== expectedProc) {
      return {
        ok: false,
        error: "destination_app_mismatch",
        reply: "Destination app changed from \"" + (bound.appName || expectedProc) + "\" to \"" + (obs.appName || obs.processName) + "\".",
      };
    }
  }
  if (missingRequired(bound.pid, obs.pid)) {
    return { ok: false, error: "missing_destination_evidence", reply: "Previously bound process ID is no longer observable." };
  }
  if (bound.pid && obs.pid && Number(bound.pid) !== Number(obs.pid)) {
    return { ok: false, error: "destination_pid_mismatch", reply: "Destination process identity changed before the dependent write." };
  }
  if (bound.tabId !== undefined && bound.tabId !== null) {
    if (obs.tabId === undefined || obs.tabId === null) {
      return { ok: false, error: "missing_destination_evidence", reply: "Previously bound browser tab identity is no longer observable." };
    }
    if (String(bound.tabId) !== String(obs.tabId)) {
      return { ok: false, error: "destination_tab_mismatch", reply: "Active browser tab changed before the dependent write." };
    }
  }
  if (bound.documentId) {
    if (!obs.documentId) {
      return { ok: false, error: "missing_destination_evidence", reply: "Previously bound document identity is no longer observable." };
    }
    if (String(obs.documentId) !== String(bound.documentId)) {
      return { ok: false, error: "destination_document_mismatch", reply: "Active document or resource changed before the dependent write." };
    }
  }
  if (bound.runtimeId) {
    if (!obs.runtimeId) {
      return { ok: false, error: "missing_destination_evidence", reply: "Previously bound runtime control identity is no longer observable." };
    }
    if (String(obs.runtimeId) !== String(bound.runtimeId)) {
      return { ok: false, error: "destination_element_mismatch", reply: "Focused control runtime identity changed before the dependent write." };
    }
  } else if (bound.elementId) {
    if (!obs.elementId && !obs.runtimeId) {
      return { ok: false, error: "missing_destination_evidence", reply: "Previously bound focused control is no longer observable." };
    }
    if (String(obs.runtimeId || obs.elementId) !== String(bound.elementId)) {
      return { ok: false, error: "destination_element_mismatch", reply: "Focused control changed before the dependent write." };
    }
  }
  return { ok: true, reason: "destination_bound" };
}

function isPositiveSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isNonNegSafeInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Treat a supplied windowId that is empty or equal to the window handle (`hwnd`) as missing.
 * Never synthesize a handle number as a `windowId`.
 */
function cleanSuppliedWindowId(windowId, hwnd = 0) {
  if (windowId === undefined || windowId === null) return null;
  const trimmed = String(windowId).trim();
  if (!trimmed) return null;
  const hNum = Number(hwnd || 0);
  if (Number.isSafeInteger(hNum) && hNum > 0 && trimmed === String(hNum)) {
    return null;
  }
  return trimmed;
}

/**
 * Strictly validate an externally supplied target binding from HTTP/MCP callers.
 * Rejects malformed or conflicting targets instead of ignoring them.
 */
function validateExpectedTarget(raw, { allowEmptyOptionals = false } = {}) {
  if (raw === undefined || raw === null) {
    return { ok: true, target: null };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      error: "invalid_target",
      reply: "Expected target must be an object containing positive integer hwnd and pid.",
    };
  }
  if (!isPositiveSafeInt(raw.hwnd)) {
    return {
      ok: false,
      error: "invalid_target",
      reply: "Expected target.hwnd must be a positive integer.",
    };
  }
  if (!isPositiveSafeInt(raw.pid)) {
    return {
      ok: false,
      error: "invalid_target",
      reply: "Expected target.pid must be a positive integer.",
    };
  }
  const optionalStrings = ["appName", "processName", "windowTitle", "documentId", "url", "elementId", "runtimeId", "automationId", "browser"];
  for (const key of optionalStrings) {
    if (raw[key] !== undefined && raw[key] !== null) {
      if (typeof raw[key] !== "string") {
        return { ok: false, error: "invalid_target", reply: `Expected target.${key} must be a string.` };
      }
      if (!allowEmptyOptionals && (key === "documentId" || key === "url") && !raw[key].trim()) {
        return { ok: false, error: "invalid_target", reply: `Expected target.${key} must be a non-empty string.` };
      }
    }
  }
  if (raw.url && raw.documentId && raw.url.trim() && raw.documentId.trim() && raw.url.trim() !== raw.documentId.trim()) {
    return {
      ok: false,
      error: "conflicting_document_identity",
      reply: "Expected target.url and expected target.documentId conflict.",
    };
  }
  if (raw.windowId !== undefined && raw.windowId !== null) {
    const validWinId =
      (typeof raw.windowId === "string" && raw.windowId.trim().length > 0) || isPositiveSafeInt(raw.windowId);
    if (!validWinId) {
      return { ok: false, error: "invalid_target", reply: "Expected target.windowId must be a non-empty string or positive integer." };
    }
  }
  if (raw.tabId !== undefined && raw.tabId !== null) {
    const validTabId =
      (typeof raw.tabId === "string" && raw.tabId.trim().length > 0) || isNonNegSafeInt(raw.tabId);
    if (!validTabId) {
      return { ok: false, error: "invalid_target", reply: "Expected target.tabId must be a non-empty string or non-negative integer." };
    }
  }
  if (raw.activeTab !== undefined && raw.activeTab !== null) {
    if (typeof raw.activeTab !== "object" || Array.isArray(raw.activeTab)) {
      return { ok: false, error: "invalid_target", reply: "Expected target.activeTab must be an object." };
    }
  }
  const normalized = normalizeDestinationObservation(raw);
  if (!normalized.ok || !normalized.observation) {
    return {
      ok: false,
      error: normalized.error || "invalid_target",
      reply: "Expected target contains conflicting or incomplete identity fields.",
    };
  }
  const obs = normalized.observation;
  return {
    ok: true,
    target: {
      ...obs,
      hwnd: raw.hwnd,
      pid: raw.pid,
      windowId: cleanSuppliedWindowId(obs.windowId, raw.hwnd),
      sessionGeneration: null,
      instructionRevision: null,
      cancellationEpoch: null,
    },
  };
}

function formatTargetedWindow(obs) {
  if (!obs || typeof obs !== "object") return null;
  const hwnd = Number(obs.hwnd || 0) || 0;
  const pid = Number(obs.pid || 0) || 0;
  const appName = String(obs.appName || "").trim();
  const windowTitle = String(obs.windowTitle || obs.title || "").trim();
  if (!hwnd && !pid && !appName) return null;
  const out = {
    hwnd,
    pid,
    appName,
    windowTitle,
  };
  const realWindowId = cleanSuppliedWindowId(obs.windowId, hwnd);
  if (realWindowId) {
    out.windowId = realWindowId;
  }
  if (obs.tabId !== undefined && obs.tabId !== null && obs.tabId !== "") {
    out.tabId = obs.tabId;
  }
  const docId = String(obs.documentId || obs.url || "").trim();
  if (docId) out.documentId = docId;
  if (obs.browser) out.browser = String(obs.browser);
  return out;
}

module.exports = {
  DEPENDENT_WRITE_KINDS,
  RELEASE_ONLY_KINDS,
  READ_ONLY_KINDS,
  TARGET_INDEPENDENT_KINDS,
  DESTINATION_ESTABLISHING_KINDS,
  BOUND_MUTATION_KINDS,
  ALL_CLASSIFIED_ROUTE_KINDS,
  isDependentWrite,
  isReleaseOnly,
  isSpatialMutation,
  isDestinationEstablishing,
  routeRequiresTargetBinding,
  normalizeDestinationObservation,
  reconcileDestinationEvidence,
  authorizeDestinationEffect,
  captureDestinationBinding,
  compareDestinationBinding,
  cleanSuppliedWindowId,
  validateExpectedTarget,
  formatTargetedWindow,
};