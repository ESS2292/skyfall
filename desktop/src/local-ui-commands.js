"use strict";

/**
 * Production local UI/settings command handlers used by Desktop and benchmarks.
 * Callers supply the platform adapter; this module performs the state transition.
 */

function applyShowNumbers(adapter, elements = []) {
  if (!adapter || typeof adapter !== "object") {
    return { ok: false, error: "adapter_unavailable" };
  }
  adapter.numbersVisible = true;
  const labeled = Array.isArray(elements) ? elements.slice(0, 48) : [];
  return { ok: true, lane: "L0", labeled: labeled.length, elements: labeled };
}

function applyHideNumbers(adapter) {
  if (!adapter || typeof adapter !== "object") {
    return { ok: false, error: "adapter_unavailable" };
  }
  adapter.numbersVisible = false;
  return { ok: true, lane: "L0" };
}

function applyClearOverlay(adapter) {
  if (!adapter || typeof adapter !== "object") {
    return { ok: false, error: "adapter_unavailable" };
  }
  adapter.numbersVisible = false;
  adapter.drawingsCount = 0;
  return { ok: true, lane: "L0" };
}

function applyClearNotes(adapter) {
  if (!adapter || typeof adapter !== "object") {
    return { ok: false, error: "adapter_unavailable" };
  }
  adapter.notesCount = 0;
  return { ok: true, lane: "L0" };
}

function applyZeroCloudMode(store, on) {
  if (!store || typeof store.update !== "function") {
    return { ok: false, error: "settings_unavailable" };
  }
  store.update({ zeroCloudMode: Boolean(on) });
  const current = typeof store.getAll === "function" ? store.getAll() : {};
  return { ok: Boolean(current.zeroCloudMode) === Boolean(on), lane: "L0", zeroCloudMode: Boolean(current.zeroCloudMode) };
}

module.exports = {
  applyShowNumbers,
  applyHideNumbers,
  applyClearOverlay,
  applyClearNotes,
  applyZeroCloudMode,
};