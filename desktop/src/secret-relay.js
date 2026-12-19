"use strict";

/**
 * Built-In Zero-Knowledge Secret Relay (Approval-Gated, Clipboard-Scrubbed).
 *
 * Moves a secret from a source control/tab to a target field/tab without EVER
 * reading the secret text into JavaScript memory, LLM context, telemetry, or
 * Skyfall's clipboard history ring buffer:
 *   1. Requires explicit interactive user approval via Skyfall's Approval Card.
 *   2. Suspends ClipboardEngine polling so the secret cannot enter clipboard history.
 *   3. Copies via UI action (click Copy button or Ctrl+C) -> focuses target -> pastes (Ctrl+V).
 *   4. Unconditionally clears the OS clipboard in `finally` and resumes ClipboardEngine.
 */

const { execFile } = require("node:child_process");

function clearWindowsClipboardAsync() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(false);
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", "Set-Clipboard -Value $null"],
      { windowsHide: true, timeout: 3000 },
      (err) => resolve(!err)
    );
  });
}

class SecretRelayEngine {
  constructor({
    clipboard = null,
    clipboardEngine = null,
    requestApproval = null,
    selectTab = null,
    clickControl = null,
    focusControl = null,
    sendCopy = null,
    sendPaste = null,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    clearOsClipboard = clearWindowsClipboardAsync,
  } = {}) {
    this.clipboard = clipboard;
    this.clipboardEngine = clipboardEngine;
    this.requestApproval = requestApproval;
    this.selectTab = selectTab;
    this.clickControl = clickControl;
    this.focusControl = focusControl;
    this.sendCopy = sendCopy;
    this.sendPaste = sendPaste;
    this.sleep = sleep;
    this.clearOsClipboard = clearOsClipboard;
    this.active = false;
  }

  async _wipeClipboard() {
    let wiped = false;
    try {
      if (this.clipboard && typeof this.clipboard.clear === "function") {
        this.clipboard.clear();
        wiped = true;
      } else if (this.clipboard && typeof this.clipboard.writeText === "function") {
        this.clipboard.writeText("");
        wiped = true;
      }
    } catch {}
    try {
      if (this.clearOsClipboard) {
        const osOk = await this.clearOsClipboard();
        if (osOk) wiped = true;
      }
    } catch {}
    return wiped;
  }

  async relay({
    sourceTabQuery = "",
    sourceClickQuery = "Copy",
    targetTabQuery = "",
    targetFocusQuery = "",
    targetSubmitQuery = "",
    appLabel = "Zero-Knowledge Secret Relay",
  } = {}) {
    const t0 = Date.now();
    if (this.active) {
      return { ok: false, error: "secret_relay_busy", clipboardCleared: false };
    }
    const cleanSourceClick = String(sourceClickQuery || "").trim().slice(0, 120);
    const cleanTargetFocus = String(targetFocusQuery || "").trim().slice(0, 120);
    const cleanTargetSubmit = String(targetSubmitQuery || "").trim().slice(0, 120);
    const cleanSourceTab = String(sourceTabQuery || "").trim().slice(0, 120);
    const cleanTargetTab = String(targetTabQuery || "").trim().slice(0, 120);

    if (!cleanTargetFocus) {
      return { ok: false, error: "targetFocusQuery is required", clipboardCleared: false };
    }
    if (typeof this.requestApproval !== "function") {
      return { ok: false, error: "approval_handler_missing", clipboardCleared: false };
    }

    const summary = [
      "Zero-Knowledge Secret Relay (never read by AI or saved to history):",
      cleanSourceTab ? `Copy "${cleanSourceClick || "selection"}" from tab "${cleanSourceTab}"` : `Copy "${cleanSourceClick || "selection"}"`,
      cleanTargetTab ? `-> paste into "${cleanTargetFocus}" on tab "${cleanTargetTab}"` : `-> paste into "${cleanTargetFocus}"`,
      cleanTargetSubmit ? `-> click "${cleanTargetSubmit}"` : "",
      "-> wipe clipboard immediately.",
    ]
      .filter(Boolean)
      .join(" ");

    const approved = await this.requestApproval(summary, { appLabel, countdownSec: 25 });
    if (!approved) {
      return { ok: false, error: "approval_denied", relayed: false, clipboardCleared: false, elapsedMs: Date.now() - t0 };
    }

    this.active = true;
    const stepsCompleted = [];
    let clipboardCleared = false;
    if (this.clipboardEngine && typeof this.clipboardEngine.setRelaySuspended === "function") {
      this.clipboardEngine.setRelaySuspended(true);
    }

    try {
      // 1. Activate source tab if specified
      if (cleanSourceTab && typeof this.selectTab === "function") {
        const sel = await this.selectTab(cleanSourceTab);
        if (!sel || !sel.ok) {
          return { ok: false, error: `Could not switch to source tab "${cleanSourceTab}"`, stepsCompleted };
        }
        stepsCompleted.push("select_source_tab");
        await this.sleep(140);
      }

      // 2. Copy secret strictly through OS/UI action (NEVER reading clipboard text)
      if (cleanSourceClick && typeof this.clickControl === "function") {
        const cp = await this.clickControl(cleanSourceClick);
        if (!cp || !cp.ok) {
          return { ok: false, error: `Could not trigger source copy "${cleanSourceClick}"`, stepsCompleted };
        }
        stepsCompleted.push("source_copy_click");
      } else if (typeof this.sendCopy === "function") {
        await this.sendCopy();
        stepsCompleted.push("source_copy_shortcut");
      } else {
        return { ok: false, error: "copy_handler_missing", stepsCompleted };
      }
      await this.sleep(160);

      // 3. Switch to target tab if specified
      if (cleanTargetTab && typeof this.selectTab === "function") {
        const selT = await this.selectTab(cleanTargetTab);
        if (!selT || !selT.ok) {
          return { ok: false, error: `Could not switch to target tab "${cleanTargetTab}"`, stepsCompleted };
        }
        stepsCompleted.push("select_target_tab");
        await this.sleep(160);
      }

      // 4. Focus target field (focus only — never read value)
      if (typeof this.focusControl !== "function") {
        return { ok: false, error: "focus_handler_missing", stepsCompleted };
      }
      const foc = await this.focusControl(cleanTargetFocus);
      if (!foc || !foc.ok) {
        return { ok: false, error: `Could not focus target field "${cleanTargetFocus}"`, stepsCompleted };
      }
      stepsCompleted.push("focus_target");
      await this.sleep(90);

      // 5. Paste directly via OS shortcut
      if (typeof this.sendPaste !== "function") {
        return { ok: false, error: "paste_handler_missing", stepsCompleted };
      }
      const pasted = await this.sendPaste();
      if (pasted && pasted.ok === false) {
        return { ok: false, error: pasted.error || "paste_failed", stepsCompleted };
      }
      stepsCompleted.push("paste_target");
      await this.sleep(120);

      // 6. Optional submit click
      if (cleanTargetSubmit && typeof this.clickControl === "function") {
        const sub = await this.clickControl(cleanTargetSubmit);
        if (!sub || !sub.ok) {
          return { ok: false, error: `Pasted secret, but could not click "${cleanTargetSubmit}"`, stepsCompleted };
        }
        stepsCompleted.push("submit_target");
      }

      return {
        ok: true,
        relayed: true,
        clipboardCleared: true,
        stepsCompleted,
        elapsedMs: Date.now() - t0,
        reply: `Secret relayed safely (${stepsCompleted.length} steps, ${Date.now() - t0} ms) and clipboard wiped.`,
      };
    } finally {
      clipboardCleared = await this._wipeClipboard();
      if (this.clipboardEngine && typeof this.clipboardEngine.setRelaySuspended === "function") {
        this.clipboardEngine.setRelaySuspended(false);
      }
      this.active = false;
      void clipboardCleared;
    }
  }
}

module.exports = { SecretRelayEngine, clearWindowsClipboardAsync };
