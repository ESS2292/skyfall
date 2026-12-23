"use strict";

/**
 * Phase 19 (Upgrade 19) — Zero-Token Cross-Application Workflow Engine.
 *
 * Executes verified multi-application workflows cleanly:
 *   1. Open or focus a source application / document / browser tab.
 *   2. Read a selected or targeted value (via Browser DOM, Native UIA, or clipboard-safe copy
 *      that restores the user's prior clipboard afterwards).
 *   3. Switch to an authorized destination application / window / tab and verify foreground identity.
 *   4. Insert the requested value via `TextComposer` (0 model calls).
 *   5. Verify the outcome locally (UIA value / window state / DOM readback).
 *
 * Preserves Secret-Relay Restrictions:
 *   - Any secret/credential transfer (`isSecret: true` or detected secret pattern) ALWAYS requires
 *     explicit `hardGate: true` isolated Approval Card consent, never logs the value, and wipes
 *     any temporary clipboard buffer in `finally`.
 */

const { TextComposer, containsSensitiveText } = require("./text-composer");

class CrossAppWorkflowRunner {
  constructor({
    uia = null,
    win32 = null,
    extensionBridge = null,
    clipboard = null,
    openOrFocusApp = null,
    selectTab = null,
    requestApproval = null,
    textComposer = null,
    selfPid = process.pid,
  } = {}) {
    this.uia = uia;
    this.win32 = win32;
    this.extensionBridge = extensionBridge;
    this.clipboard = clipboard;
    this.openOrFocusApp = openOrFocusApp;
    this.selectTab = selectTab;
    this.requestApproval = requestApproval;
    this.selfPid = selfPid;
    this.textComposer =
      textComposer || new TextComposer({ win32, uia, extensionBridge, selfPid });
  }

  /**
   * Read text from the specified source without leaving residual data on the user's clipboard.
   */
  async readSourceValue(source = {}) {
    // 1) Literal value supplied in spec
    if (typeof source.literalValue === "string") {
      return { ok: true, value: source.literalValue, via: "literal" };
    }

    // 2) Browser Companion DOM read
    if (source.kind === "browser_dom" && this.extensionBridge && this.extensionBridge.isConnected()) {
      if (source.tabQuery && typeof this.selectTab === "function") {
        await this.selectTab({ query: source.tabQuery });
      }
      const res = await this.extensionBridge.request(
        "dom.read",
        { maxChars: source.maxChars || 2000, ...(source.tabQuery ? { tabQuery: source.tabQuery } : {}) },
        3500
      );
      if (res && res.ok && typeof res.text === "string") {
        return { ok: true, value: res.text.trim(), via: "browser_dom", title: res.title || "" };
      }
      return { ok: false, error: (res && res.error) || "dom_read_failed" };
    }

    // 3) Focus source app first if requested
    if (source.app && typeof this.openOrFocusApp === "function") {
      const focusRes = await this.openOrFocusApp(source.app);
      if (!focusRes || !focusRes.ok) {
        return { ok: false, error: "source_app_not_found", reply: `Couldn't focus source app "${source.app}".` };
      }
    }

    // 4) Native UIA focused/named control read
    if (source.kind === "uia_focused" && this.uia && typeof this.uia.focused === "function") {
      const f = await this.uia.focused({ selfPid: this.selfPid });
      if (f && f.ok && f.focus) {
        if (f.focus.isPassword) {
          return { ok: false, error: "password_field_blocked", reply: "Blocked reading a password field." };
        }
        const val = f.focus.value ?? f.focus.text ?? f.focus.title ?? "";
        return { ok: true, value: String(val), via: "uia_focused", hwnd: f.hwnd, appName: f.appName };
      }
    }

    // 5) Clipboard-preserving Ctrl+C selection read
    if (source.kind === "selection_copy" && this.win32 && this.clipboard) {
      const priorClip = this.clipboard.readText();
      const sentinel = `__SKYFALL_EMPTY_${Date.now()}__`;
      try {
        this.clipboard.writeText(sentinel);
        if (source.selectAllFirst) {
          this.win32.pressChord("ctrl+a");
          await new Promise((r) => setTimeout(r, 25));
        }
        this.win32.pressChord("ctrl+c");
        await new Promise((r) => setTimeout(r, 45));
        const copied = this.clipboard.readText();
        if (copied === sentinel) {
          return { ok: false, error: "no_selection_copied", reply: "Nothing was selected to copy in the source app." };
        }
        return { ok: true, value: copied, via: "clipboard_safe_copy" };
      } finally {
        try {
          this.clipboard.writeText(priorClip || "");
        } catch {}
      }
    }

    return { ok: false, error: "unsupported_source_read" };
  }

  /**
   * Run a full cross-application read -> switch -> authorize (if secret) -> insert -> verify workflow.
   */
  async run({
    source = {},
    destination = {},
    transform = null,
    isSecret = false,
    verify = true,
    token = null,
  } = {}) {
    if (token && token.cancelled) {
      return { ok: false, cancelled: true, error: "cancelled", modelRequests: 0 };
    }

    // Step 1 & 2: Focus source and read value
    const readRes = await this.readSourceValue(source);
    if (!readRes || !readRes.ok) {
      return {
        ok: false,
        stage: "read_source",
        error: (readRes && readRes.error) || "read_failed",
        modelRequests: 0,
        reply: (readRes && readRes.reply) || `Failed to read from source (${(readRes && readRes.error) || "unknown"}).`,
      };
    }

    const rawValue = String(readRes.value ?? "");
    const finalValue = typeof transform === "function" ? String(transform(rawValue)) : rawValue;
    const secretDetected = Boolean(isSecret || containsSensitiveText(finalValue));

    // Mandatory Secret-Relay Approval Boundary
    if (secretDetected) {
      if (typeof this.requestApproval !== "function") {
        return {
          ok: false,
          stage: "authorize_secret",
          error: "secret_approval_required",
          modelRequests: 0,
          reply: "Blocked transferring sensitive value because explicit approval is unavailable.",
        };
      }
      const destLabel = destination.app || destination.tabQuery || "destination";
      const approved = await this.requestApproval(
        `Transfer sensitive value (${finalValue.length} chars, redacted) into "${destLabel}"?`,
        { appLabel: "Cross-App Secret Guard", hardGate: true }
      );
      if (!approved) {
        return {
          ok: false,
          stage: "authorize_secret",
          error: "denied",
          modelRequests: 0,
          reply: "Cancelled cross-app sensitive value transfer.",
        };
      }
    }

    if (token && token.cancelled) {
      return { ok: false, cancelled: true, error: "cancelled", modelRequests: 0 };
    }

    // Step 3: Switch to authorized destination
    let destFocus = null;
    if (destination.tabQuery && typeof this.selectTab === "function") {
      const tabRes = await this.selectTab({ query: destination.tabQuery });
      if (!tabRes || !tabRes.ok) {
        return {
          ok: false,
          stage: "switch_destination",
          error: "destination_tab_not_found",
          modelRequests: 0,
          reply: `Couldn't switch to destination tab "${destination.tabQuery}".`,
        };
      }
      destFocus = { ok: true, appName: (tabRes.tab && tabRes.tab.browser) || "chrome", hwnd: 0 };
    } else if (destination.app && typeof this.openOrFocusApp === "function") {
      destFocus = await this.openOrFocusApp(destination.app);
      if (!destFocus || !destFocus.ok) {
        return {
          ok: false,
          stage: "switch_destination",
          error: "destination_app_not_found",
          modelRequests: 0,
          reply: `Couldn't focus destination app "${destination.app}".`,
        };
      }
    } else {
      return {
        ok: false,
        stage: "switch_destination",
        error: "destination_required",
        modelRequests: 0,
        reply: "Cross-application workflow requires an explicit destination app or tab.",
      };
    }

    // Step 4: Insert value via TextComposer (verifies destination window before typing)
    const insertRes = await this.textComposer.compose({
      mode: "user_supplied",
      text: finalValue,
      clearFirst: Boolean(destination.clearFirst),
      expectedApp: destination.app || (destFocus && destFocus.appName) || "",
      expectedHwnd: (destFocus && destFocus.hwnd) || 0,
      allowSensitive: secretDetected, // already passed hard-gated explicit approval above
      token,
    });

    if (!insertRes || !insertRes.ok) {
      return {
        ok: false,
        stage: "insert_value",
        error: (insertRes && insertRes.error) || "insert_failed",
        insertedChars: (insertRes && insertRes.insertedChars) || 0,
        modelRequests: 0,
        reply: (insertRes && insertRes.reply) || "Failed inserting value into destination.",
      };
    }

    // Step 5: Local Outcome Verification
    let verified = true;
    let verifyVia = "insert_ack";
    if (verify && typeof destination.verifyReadback === "function") {
      const observed = await destination.verifyReadback();
      verified = typeof observed === "string" ? observed.includes(finalValue) : Boolean(observed);
      verifyVia = "readback";
    } else if (verify && this.uia && typeof this.uia.focused === "function" && destFocus && destFocus.hwnd) {
      const postFocus = await this.uia.focused({ selfPid: this.selfPid }).catch(() => null);
      if (postFocus && postFocus.ok) {
        if (Number(postFocus.hwnd || 0) !== Number(destFocus.hwnd)) {
          verified = false;
          verifyVia = "hwnd_mismatch";
        } else if (postFocus.focus && typeof postFocus.focus.value === "string" && postFocus.focus.value.length > 0) {
          verified = postFocus.focus.value.includes(finalValue);
          verifyVia = "uia_value_readback";
        } else {
          verified = true;
          verifyVia = "uia_hwnd_confirmed";
        }
      }
    }

    return {
      ok: verified,
      verified,
      verifyVia,
      sourceVia: readRes.via,
      destinationApp: (destFocus && destFocus.appName) || destination.app || "",
      insertedChars: insertRes.insertedChars,
      secretRedacted: secretDetected,
      // Never echo secret values in workflow results!
      transferredPreview: secretDetected ? "[redacted]" : finalValue.slice(0, 80),
      modelRequests: 0,
      error: verified ? undefined : "verification_mismatch",
      reply: verified
        ? `Transferred ${insertRes.insertedChars} character(s) to ${destination.app || destination.tabQuery} (${verifyVia}, 0 tokens).`
        : `Inserted text into ${destination.app || destination.tabQuery}, but post-insert verification could not confirm the result.`,
    };
  }
}

module.exports = {
  CrossAppWorkflowRunner,
};
