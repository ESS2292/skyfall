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

function countOccurrences(haystack, needle) {
  const h = String(haystack ?? "");
  const n = String(needle ?? "");
  if (!n) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = h.indexOf(n, pos);
    if (idx === -1) break;
    count++;
    pos = idx + n.length;
  }
  return count;
}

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
        if (source.expectedHwnd && Number(f.hwnd || 0) !== Number(source.expectedHwnd)) {
          return { ok: false, error: "source_window_mismatch", reply: "Source window changed before reading value." };
        }
        const rawVal = f.focus.value !== undefined && f.focus.value !== null ? f.focus.value : f.focus.text;
        if (rawVal === undefined || rawVal === null) {
          return { ok: false, error: "source_readback_unavailable", reply: "Focused source control does not expose a readable value." };
        }
        return { ok: true, value: String(rawVal), via: "uia_focused", hwnd: f.hwnd, appName: f.appName };
      }
      return { ok: false, error: "no_focused_source_control", reply: "No focused control found in source app." };
    }

    // 5) Clipboard-preserving Ctrl+C selection read (never overwrites newer user clipboard changes!)
    if (source.kind === "selection_copy" && this.win32 && this.clipboard) {
      const priorClip = this.clipboard.readText();
      const sentinel = `__SKYFALL_EMPTY_${Date.now()}_${Math.random().toString(36).slice(2, 7)}__`;
      let copiedValue = null;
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
        copiedValue = copied;
        return { ok: true, value: copied, via: "clipboard_safe_copy" };
      } finally {
        try {
          const currentClip = this.clipboard.readText();
          // Only restore priorClip if the clipboard still holds our sentinel or our temporary copied buffer.
          // If the user copied something newer concurrently, preserve the user's newer clipboard!
          if (currentClip === sentinel || (copiedValue !== null && currentClip === copiedValue)) {
            this.clipboard.writeText(priorClip || "");
          }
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

    // Step 3.5: Pre-insert destination field baseline snapshot (for strict field-identity & delta verification!)
    let preReadback = null;
    let preFocus = null;
    let preElementId = destination.expectedElementId || "";
    let preValue = null;
    let hasPreFocusSnapshot = false;

    if (verify && typeof destination.verifyReadback === "function" && destination.capturePreReadback !== false) {
      try {
        preReadback = await destination.verifyReadback("before");
      } catch {
        preReadback = null;
      }
    }
    if (this.uia && typeof this.uia.focused === "function" && destFocus && destFocus.hwnd) {
      preFocus = await this.uia.focused({ selfPid: this.selfPid }).catch(() => null);
      if (preFocus && preFocus.ok) {
        hasPreFocusSnapshot = true;
        if (preFocus.isSelf) {
          return { ok: false, stage: "verify_destination", error: "off_target_window", modelRequests: 0 };
        }
        if (preFocus.focus && preFocus.focus.isPassword) {
          return { ok: false, stage: "verify_destination", error: "password_field_blocked", modelRequests: 0 };
        }
        if (preFocus.focus && preFocus.focus.isEditable === false) {
          return { ok: false, stage: "verify_destination", error: "field_not_editable", modelRequests: 0 };
        }
        if (Number(preFocus.hwnd || 0) !== Number(destFocus.hwnd)) {
          return { ok: false, stage: "verify_destination", error: "destination_window_mismatch", modelRequests: 0 };
        }
        if (!preElementId && preFocus.focus && preFocus.focus.id) {
          preElementId = String(preFocus.focus.id);
        }
        if (preFocus.focus && typeof preFocus.focus.value === "string") {
          preValue = preFocus.focus.value;
        }
      }
    }

    if (token && token.cancelled) {
      return { ok: false, cancelled: true, error: "cancelled", modelRequests: 0 };
    }

    // Step 4: Insert value via TextComposer (revalidates destination window & field before every chunk)
    const insertRes = await this.textComposer.compose({
      mode: "user_supplied",
      text: finalValue,
      clearFirst: Boolean(destination.clearFirst),
      expectedApp: destination.app || (destFocus && destFocus.appName) || "",
      expectedHwnd: (destFocus && destFocus.hwnd) || 0,
      expectedElementId: preElementId,
      allowSensitive: secretDetected, // already passed hard-gated explicit approval above
      token,
    });

    if (!insertRes || !insertRes.ok) {
      return {
        ok: false,
        verified: false,
        stage: "insert_value",
        error: (insertRes && insertRes.error) || "insert_failed",
        insertedChars: (insertRes && insertRes.insertedChars) || 0,
        modelRequests: 0,
        reply: (insertRes && insertRes.reply) || "Failed inserting value into destination.",
      };
    }

    // Step 5: Strict Local Delta Verification
    // Empty, unavailable, unchanged, or wrong-field readback NEVER counts as verified!
    let verified = !verify;
    let verifyStatus = verify ? "unknown" : "acknowledged";
    let verifyVia = verify ? "unverified" : "insert_ack";

    const verifyDeltaString = (beforeStr, afterStr, clearFirst) => {
      if (typeof afterStr !== "string") return { ok: false, reason: "readback_unavailable" };
      if (finalValue.length > 0 && afterStr.length === 0) return { ok: false, reason: "empty_readback" };
      if (finalValue.length === 0) {
        const okEmpty = clearFirst ? afterStr.length === 0 : true;
        return { ok: okEmpty, reason: okEmpty ? "verified_clear" : "not_cleared" };
      }
      if (!afterStr.includes(finalValue)) return { ok: false, reason: "value_missing_from_readback" };
      if (typeof beforeStr === "string") {
        if (clearFirst) {
          return { ok: afterStr === finalValue, reason: afterStr === finalValue ? "verified_replace_delta" : "replace_mismatch" };
        }
        const beforeCount = countOccurrences(beforeStr, finalValue);
        const afterCount = countOccurrences(afterStr, finalValue);
        if (afterStr === beforeStr || afterCount <= beforeCount) {
          return { ok: false, reason: "value_unchanged" };
        }
        return { ok: true, reason: "verified_value_delta" };
      }
      return { ok: true, reason: "verified_readback" };
    };

    if (verify) {
      if (typeof destination.verifyReadback === "function") {
        const observed = await destination.verifyReadback("after");
        if (typeof observed === "string") {
          const check = verifyDeltaString(
            typeof preReadback === "string" && destination.verifyReadback.length >= 1 ? preReadback : null,
            observed,
            Boolean(destination.clearFirst)
          );
          verified = check.ok;
          verifyStatus = check.ok ? "verified" : "failed";
          verifyVia = check.reason;
        } else {
          verified = false;
          verifyStatus = "unknown";
          verifyVia = "readback_unavailable";
        }
      } else if (this.uia && typeof this.uia.focused === "function" && destFocus && destFocus.hwnd) {
        const postFocus = await this.uia.focused({ selfPid: this.selfPid }).catch(() => null);
        if (!postFocus || !postFocus.ok) {
          verified = false;
          verifyStatus = "unknown";
          verifyVia = "readback_unavailable";
        } else if (Number(postFocus.hwnd || 0) !== Number(destFocus.hwnd)) {
          verified = false;
          verifyStatus = "failed";
          verifyVia = "hwnd_mismatch";
        } else if (
          preElementId &&
          postFocus.focus &&
          postFocus.focus.id &&
          String(postFocus.focus.id) !== preElementId
        ) {
          verified = false;
          verifyStatus = "failed";
          verifyVia = "wrong_field_focused";
        } else if (!postFocus.focus || typeof postFocus.focus.value !== "string") {
          verified = false;
          verifyStatus = "unknown";
          verifyVia = "readback_unavailable";
        } else {
          // Notice: if a mock `uia.focused` returns the same constant `{ value: "" }` before and after,
          // `verifyDeltaString` catches BOTH `empty_readback` AND `value_unchanged`!
          const check = verifyDeltaString(
            hasPreFocusSnapshot ? preValue : null,
            postFocus.focus.value,
            Boolean(destination.clearFirst)
          );
          verified = check.ok;
          verifyStatus = check.ok ? "verified" : "failed";
          verifyVia = check.reason;
        }
      } else {
        verified = false;
        verifyStatus = "unknown";
        verifyVia = "readback_unavailable";
      }
    }

    return {
      ok: verified,
      verified,
      verifyStatus,
      verifyVia,
      sourceVia: readRes.via,
      destinationApp: (destFocus && destFocus.appName) || destination.app || "",
      insertedChars: insertRes.insertedChars,
      secretRedacted: true,
      // Always redact transferred values in status/receipts so typed material never leaks into logs!
      transferredPreview: "[redacted]",
      modelRequests: 0,
      error: verified ? undefined : verifyVia || "verification_mismatch",
      reply: verified
        ? `Transferred ${insertRes.insertedChars} character(s) to ${destination.app || destination.tabQuery} (${verifyVia}, 0 tokens).`
        : `Inserted ${insertRes.insertedChars} character(s) into ${destination.app || destination.tabQuery}, but verification did not confirm the delta (${verifyVia}).`,
    };
  }
}

module.exports = {
  CrossAppWorkflowRunner,
};
