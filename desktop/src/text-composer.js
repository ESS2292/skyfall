"use strict";

/**
 * Phase 19 (Upgrade 18) — Incremental Text Composition & Verified Destination Engine.
 *
 * Separates 4 explicit composition modes:
 *  1. `literal_dictation`: 0-token verbatim spoken/typed dictation (never calls an LLM).
 *  2. `user_supplied`: Verbatim user-provided text insertion (chunked or clipboard-restoring).
 *  3. `ai_composed`: Safe incremental insertion of AI-composed text chunks without extra model calls.
 *  4. `edit_replace`: Deterministic field clear / substring replacement / append.
 *
 * Safety & Interruption Guarantees:
 *  - Tracks exact `insertedChars` and `insertedText` as characters land.
 *  - Stops immediately mid-composition when `shouldStop()` or `token.cancelled` fires.
 *  - Never inserts sensitive text (API keys, secrets, tokens, passwords) into an unverified
 *    or mismatched destination window, and never types into password-blocked fields.
 */

const SENSITIVE_TEXT_RX =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|skyfall-pair:\d+:[a-f0-9]+|atlas_live_[a-f0-9]{16,}|(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|AKIA|AIza)[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{16,}|\b(?:\d[ -]*?){15,19}\b)/i;

const COMPOSITION_MODES = new Set([
  "literal_dictation",
  "user_supplied",
  "ai_composed",
  "edit_replace",
]);

function containsSensitiveText(text) {
  return SENSITIVE_TEXT_RX.test(String(text || ""));
}

function normalizeNewlines(text) {
  return String(text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function splitIntoIncrementalChunks(text, chunkSize = 24) {
  const norm = normalizeNewlines(text);
  if (!norm) return [];
  const size = Math.max(1, Math.min(256, Number(chunkSize) || 24));
  // Split along code point boundaries so UTF-16 surrogate pairs are never split across chunks!
  const codePoints = Array.from(norm);
  const chunks = [];
  for (let i = 0; i < codePoints.length; i += size) {
    chunks.push(codePoints.slice(i, i + size).join(""));
  }
  return chunks;
}

class TextComposer {
  constructor({
    win32 = null,
    uia = null,
    extensionBridge = null,
    getShieldState = null,
    getActiveTab = null,
    selfPid = process.pid,
  } = {}) {
    this.win32 = win32;
    this.uia = uia;
    this.extensionBridge = extensionBridge;
    this.getShieldState = getShieldState;
    this.getActiveTab = getActiveTab;
    this.selfPid = selfPid;
  }

  /**
   * Verify the destination window, tab, control identity, editability, password status,
   * and Privacy Shield before inserting each text chunk.
   */
  async verifyDestination({
    expectedApp = "",
    expectedHwnd = 0,
    expectedElementId = "",
    expectedElementIds = null,
    expectedTabId = null,
    expectedDocumentId = "",
    expectedRuntimeId = "",
    requireEditable = false,
    sensitive = false,
  } = {}) {
    if (typeof this.getShieldState === "function") {
      const shield = this.getShieldState();
      if (shield && shield.shielded) {
        return {
          ok: false,
          verified: false,
          error: "privacy_shielded",
          reply: `Blocked typing while Privacy Shield is active (${shield.reason || "protected window"}).`,
        };
      }
    }

    let liveTab = null;
    if (expectedTabId !== null && expectedTabId !== undefined && typeof this.getActiveTab === "function") {
      liveTab = await Promise.resolve(this.getActiveTab()).catch(() => null);
      if (!liveTab || liveTab.tabId !== expectedTabId) {
        return {
          ok: false,
          verified: false,
          error: "destination_tab_mismatch",
          reply: "Active browser tab changed during text composition; stopped safely.",
        };
      }
      if (expectedDocumentId) {
        const observedDoc = String(liveTab.documentId || liveTab.url || "");
        if (!observedDoc) {
          return {
            ok: false,
            verified: false,
            error: "missing_destination_evidence",
            reply: "Authorized document identity is no longer observable.",
          };
        }
        if (observedDoc !== String(expectedDocumentId)) {
          return {
            ok: false,
            verified: false,
            error: "destination_document_mismatch",
            reply: "Active document changed during text composition; stopped safely.",
          };
        }
      }
    }

    if (!this.uia || typeof this.uia.focused !== "function") {
      if (sensitive) {
        return {
          ok: false,
          verified: false,
          error: "unverified_sensitive_destination",
          reply: "Blocked inserting sensitive text because the destination window could not be verified.",
        };
      }
      return { ok: true, verified: false, tabId: liveTab ? liveTab.tabId : null };
    }

    let focusInfo = null;
    try {
      focusInfo = await this.uia.focused({ selfPid: this.selfPid });
    } catch {
      focusInfo = null;
    }

    if (!focusInfo || !focusInfo.ok) {
      return {
        ok: !sensitive,
        verified: false,
        error: sensitive ? "unverified_sensitive_destination" : undefined,
        reply: sensitive ? "Blocked inserting sensitive text into an unverified window." : undefined,
      };
    }

    if (focusInfo.isSelf) {
      return {
        ok: false,
        verified: false,
        error: "off_target_window",
        reply: "Refused to type into Skyfall's own window.",
      };
    }

    if (focusInfo.focus && focusInfo.focus.isPassword) {
      return {
        ok: false,
        verified: false,
        error: "password_field_blocked",
        reply: "Blocked by Privacy Shield: focused control is a password field.",
      };
    }

    if (requireEditable && focusInfo.focus && focusInfo.focus.isEditable === false) {
      return {
        ok: false,
        verified: false,
        error: "field_not_editable",
        reply: "Focused control is not editable; stopped typing safely.",
      };
    }

    if (expectedHwnd && Number(focusInfo.hwnd || 0) !== Number(expectedHwnd)) {
      return {
        ok: false,
        verified: false,
        error: sensitive ? "unverified_sensitive_destination" : "destination_window_mismatch",
        reply: `Destination window changed during typing (expected hwnd ${expectedHwnd}, saw ${focusInfo.hwnd || 0}).`,
      };
    }

    const observedRuntimeId = focusInfo.focus && (focusInfo.focus.id || focusInfo.focus.runtimeId)
      ? String(focusInfo.focus.id || focusInfo.focus.runtimeId)
      : "";
    const observedIds = [observedRuntimeId, focusInfo.focus && focusInfo.focus.elementId]
      .filter((value) => value !== undefined && value !== null && value !== "")
      .map((value) => String(value));
    const observedElementId = observedIds[0] || "";
    const expectedIds = [
      expectedRuntimeId,
      ...(Array.isArray(expectedElementIds) ? expectedElementIds : []),
      ...(Array.isArray(expectedElementId) ? expectedElementId : expectedElementId ? [expectedElementId] : []),
    ].map(String).filter(Boolean);
    if (expectedRuntimeId && !observedRuntimeId) {
      return {
        ok: false,
        verified: false,
        error: "missing_destination_evidence",
        reply: "Previously bound runtime control identity is no longer observable.",
      };
    }
    if (expectedRuntimeId && observedRuntimeId && observedRuntimeId !== String(expectedRuntimeId)) {
      return {
        ok: false,
        verified: false,
        error: "focused_element_changed",
        reply: "Focused field runtime identity changed; stopped before writing to a different control.",
      };
    }
    if (expectedIds.length && !observedIds.length) {
      return {
        ok: false,
        verified: false,
        error: "missing_destination_evidence",
        reply: "Previously bound focused control is no longer observable.",
      };
    }
    if (expectedIds.length && observedIds.length && !observedIds.some((id) => expectedIds.includes(id))) {
      return {
        ok: false,
        verified: false,
        error: "focused_element_changed",
        reply: "Focused field changed mid-typing; stopped before writing to a different control.",
      };
    }

    if (expectedApp) {
      const exp = String(expectedApp).trim().toLowerCase();
      const actualApp = String(focusInfo.appName || "").trim().toLowerCase();
      const actualTitle = String(focusInfo.windowTitle || "").trim().toLowerCase();
      if (exp && !actualApp.includes(exp) && !actualTitle.includes(exp)) {
        return {
          ok: false,
          verified: false,
          error: sensitive ? "unverified_sensitive_destination" : "destination_app_mismatch",
          reply: `Destination app mismatch: expected "${expectedApp}", but "${focusInfo.appName || "unknown"}" is focused.`,
        };
      }
    }

    if (sensitive && !expectedApp && !expectedHwnd) {
      return {
        ok: false,
        verified: false,
        error: "unverified_sensitive_destination",
        reply: "Blocked inserting sensitive text because no authorized destination app or window was specified.",
      };
    }

    return {
      ok: true,
      verified: true,
      appName: focusInfo.appName || "",
      windowTitle: focusInfo.windowTitle || "",
      hwnd: Number(focusInfo.hwnd || 0),
      tabId: liveTab ? liveTab.tabId : null,
      focusedControl: focusInfo.focus || null,
    };
  }

  /**
   * Compose or edit text incrementally with zero extra model calls.
   */
  async compose({
    mode = "literal_dictation",
    text = "",
    chunks = null,
    findText = "",
    replaceWith = "",
    clearFirst = false,
    expectedApp = "",
    expectedHwnd = 0,
    expectedElementId = "",
    expectedElementIds = null,
    expectedTabId = null,
    expectedDocumentId = "",
    expectedRuntimeId = "",
    requireEditable = true,
    allowSensitive = false,
    chunkSize = 24,
    charDelayMs = 16,
    token = null,
    ownerId = null,
    shouldStop = null,
  } = {}) {
    const cleanMode = COMPOSITION_MODES.has(mode) ? mode : "literal_dictation";
    const fullCandidate = Array.isArray(chunks) ? chunks.join("") : String(text ?? replaceWith ?? "");
    const containsSecret = containsSensitiveText(fullCandidate);
    const isSensitive = !allowSensitive && containsSecret;
    const isStopped = () =>
      Boolean((token && token.cancelled) || (typeof shouldStop === "function" && shouldStop()));

    if (isStopped()) {
      return {
        ok: false,
        cancelled: true,
        mode: cleanMode,
        error: "cancelled",
        insertedChars: 0,
        insertedText: "",
        modelCalls: 0,
      };
    }

    const dest = await this.verifyDestination({
      expectedApp,
      expectedHwnd,
      expectedElementId,
      expectedElementIds,
      expectedTabId,
      expectedDocumentId,
      expectedRuntimeId,
      requireEditable,
      sensitive: isSensitive,
    });
    if (!dest.ok) {
      return {
        ok: false,
        mode: cleanMode,
        error: dest.error,
        insertedChars: 0,
        insertedText: "",
        modelCalls: 0,
        reply: dest.reply || dest.error,
      };
    }

    // Bind exact target window, app, tab, and control identity across all subsequent chunks!
    const boundHwnd = expectedHwnd || dest.hwnd || 0;
    const boundApp = expectedApp || dest.appName || "";
    const destFocus = dest.focusedControl || {};
    const boundRuntimeId = expectedRuntimeId || destFocus.id || destFocus.runtimeId || "";
    const boundElementIds = [
      boundRuntimeId,
      ...(Array.isArray(expectedElementIds) ? expectedElementIds : []),
      ...(expectedElementId ? [expectedElementId] : []),
      destFocus.elementId,
      destFocus.id,
    ].filter((value) => value !== undefined && value !== null && value !== "").map(String);
    const boundElementId = boundElementIds[0] || "";
    const boundDocumentId = expectedDocumentId || "";
    const boundTabId = expectedTabId !== null && expectedTabId !== undefined ? expectedTabId : dest.tabId;

    if (isStopped()) {
      return {
        ok: false,
        cancelled: true,
        mode: cleanMode,
        error: "cancelled",
        insertedChars: 0,
        insertedText: "",
        modelCalls: 0,
      };
    }

    // Mode 4: Field editing & replacement (`edit_replace`)
    if (cleanMode === "edit_replace") {
      return this._executeEditReplace({
        findText,
        replaceWith,
        clearFirst,
        chunkSize,
        charDelayMs,
        isStopped,
        dest,
        boundHwnd,
        boundApp,
        boundElementId,
        boundRuntimeId,
        boundDocumentId,
        boundTabId,
        requireEditable,
        containsSecret,
      });
    }

    // Modes 1-3: literal_dictation, user_supplied, ai_composed
    // Sub-split any oversized piece inside `chunks` so long input sequences revalidate mid-sequence too!
    const maxPiece = Math.max(1, Math.min(256, Number(chunkSize) || 24));
    const pieceList = Array.isArray(chunks)
      ? chunks.flatMap((c) => splitIntoIncrementalChunks(c, maxPiece))
      : splitIntoIncrementalChunks(text, maxPiece);

    if (clearFirst && pieceList.length > 0) {
      const clearRes = await this._executeEditReplace({
        findText: "",
        replaceWith: "",
        clearFirst: true,
        chunkSize: maxPiece,
        charDelayMs,
        isStopped,
        dest,
        boundHwnd,
        boundApp,
        boundElementId,
        boundRuntimeId,
        boundDocumentId,
        boundTabId,
        requireEditable,
        containsSecret,
      });
      if (!clearRes.ok) return clearRes;
    }

    const totalExpectedChars = Array.from(pieceList.join("")).length;
    let insertedChars = 0;
    let insertedText = "";
    let interrupted = false;
    let stopError = null;
    let stopReply = null;

    for (let idx = 0; idx < pieceList.length; idx++) {
      const piece = pieceList[idx];
      if (isStopped()) {
        interrupted = true;
        stopError = "cancelled";
        break;
      }

      // CRITICAL (Upgrade 18): Revalidate destination window, HWND, tab, field identity, editability,
      // password status, and Privacy Shield BEFORE EVERY chunk, including the first write.
      {
        const chunkDest = await this.verifyDestination({
          expectedApp: boundApp,
          expectedHwnd: boundHwnd,
          expectedElementId: boundElementId,
          expectedElementIds: boundElementIds,
          expectedRuntimeId: boundRuntimeId,
          expectedDocumentId: boundDocumentId,
          expectedTabId: boundTabId,
          requireEditable,
          sensitive: isSensitive,
        });
        if (!chunkDest.ok) {
          interrupted = true;
          stopError = chunkDest.error || "destination_changed_mid_typing";
          stopReply = chunkDest.reply;
          break;
        }
        if (isStopped()) {
          interrupted = true;
          stopError = "cancelled";
          break;
        }
      }

      if (!this.win32 || typeof this.win32.typeText !== "function") {
        return {
          ok: false,
          mode: cleanMode,
          error: "win32_unavailable",
          insertedChars,
          insertedText: containsSecret ? "[redacted]" : insertedText,
          partialProgress: { insertedChars, remainingChars: Math.max(0, totalExpectedChars - insertedChars) },
          modelCalls: 0,
        };
      }

      let typed;
      try {
        typed = await this.win32.typeText(piece, {
          charDelayMs,
          shouldStop: isStopped,
          token,
          ownerId,
        });
      } catch (osErr) {
        return {
          ok: false,
          interrupted: true,
          mode: cleanMode,
          error: "os_input_error",
          osError: String((osErr && osErr.message) || osErr),
          insertedChars,
          insertedText: containsSecret ? "[redacted]" : insertedText,
          partialProgress: { insertedChars, remainingChars: Math.max(0, totalExpectedChars - insertedChars) },
          modelCalls: 0,
          reply: `OS input error after ${insertedChars} character(s): ${String((osErr && osErr.message) || osErr)}`,
        };
      }

      const pieceInserted =
        typed && typeof typed === "object" && typeof typed.insertedText === "string"
          ? typed.insertedText
          : typed && typed.ok === false
            ? ""
            : piece;
      insertedText += pieceInserted;
      insertedChars = Array.from(insertedText).length;

      if (typed && typeof typed === "object" && (typed.interrupted || typed.ok === false)) {
        interrupted = true;
        stopError = (typed && typed.error) || "interrupted_while_composing";
        break;
      }
    }

    return {
      ok: !interrupted,
      interrupted,
      cancelled: stopError === "cancelled" || (interrupted && isStopped()),
      mode: cleanMode,
      insertedChars,
      insertedText: containsSecret ? "[redacted]" : insertedText,
      partialProgress: {
        insertedChars,
        totalExpectedChars,
        remainingChars: Math.max(0, totalExpectedChars - insertedChars),
      },
      destination: dest,
      modelCalls: 0,
      error: interrupted ? stopError || "interrupted_while_composing" : undefined,
      reply: interrupted
        ? stopReply || `Stopped typing after ${insertedChars} of ${totalExpectedChars} character(s) (${stopError || "interrupted"}).`
        : `Inserted ${insertedChars} character(s) (${cleanMode.replace("_", " ")}).`,
    };
  }

  async _executeEditReplace({
    findText,
    replaceWith,
    clearFirst,
    chunkSize = 24,
    charDelayMs,
    isStopped,
    dest,
    boundHwnd = 0,
    boundApp = "",
    boundElementId = "",
    boundRuntimeId = "",
    boundDocumentId = "",
    boundTabId = null,
    requireEditable = true,
    containsSecret = false,
  }) {
    const replacement = normalizeNewlines(replaceWith);
    const needle = String(findText || "");
    const secretInEdit = Boolean(containsSecret || containsSensitiveText(replacement) || containsSensitiveText(needle));

    if (isStopped()) {
      return { ok: false, cancelled: true, mode: "edit_replace", error: "cancelled", insertedChars: 0, modelCalls: 0 };
    }

    // 1) Scoped native UIA ValuePattern read+write on the verified focused control!
    if (
      dest &&
      dest.focusedControl &&
      this.uia &&
      typeof this.uia.setFocusedValue === "function"
    ) {
      if (needle && typeof dest.focusedControl.value === "string") {
        if (!dest.focusedControl.value.includes(needle)) {
          return {
            ok: false,
            mode: "edit_replace",
            error: "target_substring_not_found",
            insertedChars: 0,
            modelCalls: 0,
            reply: "Target text to replace was not found in the focused field.",
          };
        }
        const updated = dest.focusedControl.value.split(needle).join(replacement);
        const setRes = await this.uia
          .setFocusedValue({
            text: updated,
            expectedHwnd: boundHwnd,
            expectedId: (dest.focusedControl && dest.focusedControl.id) || boundElementId,
            selfPid: this.selfPid,
          })
          .catch(() => null);
        if (setRes && setRes.ok && setRes.verified) {
          return {
            ok: true,
            verified: true,
            mode: "edit_replace",
            via: "uia-focused-value",
            insertedChars: Array.from(replacement).length,
            insertedText: secretInEdit ? "[redacted]" : replacement,
            modelCalls: 0,
            reply: `Replaced text via native UIA (${Array.from(replacement).length} character(s)).`,
          };
        }
        if (setRes && setRes.error && setRes.error !== "value_pattern_unavailable") {
          return {
            ok: false,
            mode: "edit_replace",
            error: setRes.error,
            insertedChars: 0,
            modelCalls: 0,
            reply: `Blocked replacement (${setRes.error}).`,
          };
        }
      } else if ((clearFirst || !needle) && dest.focusedControl.hasValuePattern) {
        const setRes = await this.uia
          .setFocusedValue({
            text: replacement,
            expectedHwnd: boundHwnd,
            expectedId: (dest.focusedControl && dest.focusedControl.id) || boundElementId,
            selfPid: this.selfPid,
          })
          .catch(() => null);
        if (setRes && setRes.ok && setRes.verified) {
          return {
            ok: true,
            verified: true,
            mode: "edit_replace",
            cleared: true,
            via: "uia-focused-value",
            insertedChars: Array.from(replacement).length,
            insertedText: secretInEdit ? "[redacted]" : replacement,
            modelCalls: 0,
            reply: replacement
              ? `Cleared field and inserted ${Array.from(replacement).length} character(s).`
              : "Cleared focused text field.",
          };
        }
      }
    }

    if (!this.win32) {
      return { ok: false, mode: "edit_replace", error: "win32_unavailable", insertedChars: 0, modelCalls: 0 };
    }

    if (clearFirst || !needle) {
      const recheck = await this.verifyDestination({
        expectedApp: boundApp,
        expectedHwnd: boundHwnd,
        expectedElementId: boundElementId,
        expectedRuntimeId: boundRuntimeId,
        expectedDocumentId: boundDocumentId,
        expectedTabId: boundTabId,
        requireEditable,
      });
      if (!recheck.ok) {
        return { ok: false, mode: "edit_replace", error: recheck.error, insertedChars: 0, modelCalls: 0, reply: recheck.reply };
      }
      if (isStopped()) {
        return { ok: false, cancelled: true, mode: "edit_replace", error: "cancelled", insertedChars: 0, modelCalls: 0 };
      }
      try {
        this.win32.pressChord("ctrl+a");
        this.win32.pressChord("backspace");
      } catch (osErr) {
        return {
          ok: false,
          mode: "edit_replace",
          error: "os_input_error",
          osError: String((osErr && osErr.message) || osErr),
          insertedChars: 0,
          modelCalls: 0,
        };
      }
      if (!replacement) {
        return {
          ok: true,
          mode: "edit_replace",
          cleared: true,
          insertedChars: 0,
          insertedText: "",
          modelCalls: 0,
          reply: "Cleared focused text field.",
        };
      }
      // Insert replacement via revalidated chunks so mid-replacement focus changes also abort safely!
      const subRes = await this.compose({
        mode: "user_supplied",
        text: replacement,
        expectedApp: boundApp,
        expectedHwnd: boundHwnd,
        expectedElementId: boundElementId,
        expectedRuntimeId: boundRuntimeId,
        expectedDocumentId: boundDocumentId,
        expectedTabId: boundTabId,
        requireEditable,
        allowSensitive: true,
        chunkSize,
        charDelayMs,
        shouldStop: isStopped,
      });
      return {
        ...subRes,
        mode: "edit_replace",
        cleared: true,
        insertedText: secretInEdit ? "[redacted]" : subRes.insertedText,
      };
    }

    return {
      ok: false,
      mode: "edit_replace",
      error: "target_text_not_readable",
      insertedChars: 0,
      modelCalls: 0,
      reply: "Couldn't read field contents to replace text safely without overwriting unrelated content.",
    };
  }
}

module.exports = {
  COMPOSITION_MODES,
  TextComposer,
  containsSensitiveText,
  normalizeNewlines,
  splitIntoIncrementalChunks,
};
