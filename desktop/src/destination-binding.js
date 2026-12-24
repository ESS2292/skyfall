"use strict";

/**
 * Destination-binding contract for dependent writes.
 * A verified prerequisite retains the minimum identity required by later
 * typing, paste, click, shortcut, DOM, and UIA mutations. Drift, ambiguity,
 * missing evidence, password fields, shield, cancellation, or takeover
 * must stop the write before dispatch.
 */

const { doesWindowMatchAppTarget } = require("./verified-actions");

const DEPENDENT_WRITE_KINDS = new Set([
  "type_text",
  "compose_text",
  "paste",
  "chord",
  "mouse_local",
  "uia_click",
  "uia_click_named",
  "uia_hover",
  "cursor_point",
  "dom_act",
  "cdp_act",
  "browser_dom",
  "set_value",
  "scroll",
]);

const DESTINATION_ESTABLISHING_KINDS = new Set([
  "open",
  "focus_app",
  "switch_window",
  "browser_tabs_select",
  "spatial_window",
  "monitor_window_focus",
]);

function isDependentWrite(route) {
  return Boolean(route && DEPENDENT_WRITE_KINDS.has(String(route.kind || "")));
}

function isDestinationEstablishing(route) {
  return Boolean(route && DESTINATION_ESTABLISHING_KINDS.has(String(route.kind || "")));
}

function captureDestinationBinding(state, extras = {}) {
  if (!state || typeof state !== "object") return null;
  const hwnd = Number(state.hwnd || 0);
  const appName = String(state.appName || "").trim();
  if (!hwnd && !appName) return null;
  const focus = state.focus && typeof state.focus === "object" ? state.focus : null;
  return {
    appName,
    pid: Number(state.pid || 0) || 0,
    hwnd,
    windowTitle: String(state.windowTitle || state.title || ""),
    windowId: state.windowId || null,
    browser: state.browser || null,
    tabId: state.tabId !== undefined ? state.tabId : state.activeTab && (state.activeTab.tabId ?? state.activeTab.id ?? state.activeTab.index),
    documentId: state.documentId || state.url || (state.activeTab && state.activeTab.url) || "",
    elementId: (focus && (focus.elementId || focus.automationId)) || state.elementId || "",
    editable: focus ? focus.editable !== false : null,
    isPassword: Boolean(focus && focus.isPassword),
    sessionGeneration: extras.sessionGeneration ?? null,
    instructionRevision: extras.instructionRevision ?? null,
    cancellationEpoch: extras.cancellationEpoch ?? null,
    observationVersion: state.version ?? extras.observationVersion ?? null,
  };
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

  const currentHwnd = Number(current.hwnd || 0);
  if (bound.hwnd && currentHwnd !== Number(bound.hwnd)) {
    return {
      ok: false,
      error: "destination_window_mismatch",
      reply: "Destination window changed before input (expected hwnd " + bound.hwnd + ", saw " + (currentHwnd || 0) + ").",
      expectedHwnd: bound.hwnd,
      observedHwnd: currentHwnd,
    };
  }
  if (bound.hwnd && !currentHwnd) {
    return {
      ok: false,
      error: "missing_destination_evidence",
      reply: "Bound window handle is no longer observable.",
    };
  }
  if (bound.appName) {
    const appCheck = doesWindowMatchAppTarget(bound.appName, {
      appName: current.appName,
      windowTitle: current.windowTitle || current.title,
      hwnd: current.hwnd,
    });
    if (!appCheck.matched) {
      const boundProc = String(bound.appName || "").trim().toLowerCase();
      const curProc = String(current.appName || "").trim().toLowerCase();
      if (!curProc || (boundProc && curProc !== boundProc && !curProc.includes(boundProc) && !boundProc.includes(curProc))) {
        return {
          ok: false,
          error: "destination_app_mismatch",
          reply: appCheck.detail || ("Destination app changed from \"" + bound.appName + "\" to \"" + (current.appName || "unknown") + "\"."),
        };
      }
    }
  }
  if (bound.pid && current.pid && Number(bound.pid) !== Number(current.pid)) {
    return {
      ok: false,
      error: "destination_pid_mismatch",
      reply: "Destination process identity changed before the dependent write.",
    };
  }
  if (bound.tabId !== undefined && bound.tabId !== null && current.tabId !== undefined && current.tabId !== null) {
    if (String(bound.tabId) !== String(current.tabId)) {
      return {
        ok: false,
        error: "destination_tab_mismatch",
        reply: "Active browser tab changed before the dependent write.",
      };
    }
  }
  if (bound.documentId && (current.documentId || current.url)) {
    const observedDoc = String(current.documentId || current.url || "");
    if (observedDoc && observedDoc !== String(bound.documentId)) {
      return {
        ok: false,
        error: "destination_document_mismatch",
        reply: "Active document or resource changed before the dependent write.",
      };
    }
  }
  const focus = current.focus && typeof current.focus === "object" ? current.focus : null;
  if ((focus && focus.isPassword) || current.isPassword) {
    return {
      ok: false,
      error: "password_field_blocked",
      reply: "Blocked by Privacy Shield: focused control is a password field.",
    };
  }
  if (bound.elementId && focus && (focus.elementId || focus.automationId)) {
    const observedEl = String(focus.elementId || focus.automationId);
    if (observedEl !== String(bound.elementId)) {
      return {
        ok: false,
        error: "destination_element_mismatch",
        reply: "Focused control changed before the dependent write.",
      };
    }
  }
  return { ok: true, reason: "destination_bound" };
}

module.exports = {
  DEPENDENT_WRITE_KINDS,
  DESTINATION_ESTABLISHING_KINDS,
  isDependentWrite,
  isDestinationEstablishing,
  captureDestinationBinding,
  compareDestinationBinding,
};