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
  constructor({ win32 = null, uia = null, extensionBridge = null, selfPid = process.pid } = {}) {
    this.win32 = win32;
    this.uia = uia;
    this.extensionBridge = extensionBridge;
    this.selfPid = selfPid;
  }

  /**
   * Verify the destination window/control before inserting text.
   * Fails closed if target is Skyfall itself, a password field, or does not match `expectedTarget`.
   */
  async verifyDestination({ expectedApp = "", expectedHwnd = 0, sensitive = false } = {}) {
    if (!this.uia || typeof this.uia.focused !== "function") {
      if (sensitive) {
        return {
          ok: false,
          verified: false,
          error: "unverified_sensitive_destination",
          reply: "Blocked inserting sensitive text because the destination window could not be verified.",
        };
      }
      return { ok: true, verified: false };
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

    if (expectedHwnd && Number(focusInfo.hwnd || 0) !== Number(expectedHwnd)) {
      return {
        ok: false,
        verified: false,
        error: sensitive ? "unverified_sensitive_destination" : "destination_window_mismatch",
        reply: `Destination window changed before typing (expected hwnd ${expectedHwnd}, saw ${focusInfo.hwnd || 0}).`,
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
    allowSensitive = false,
    chunkSize = 24,
    charDelayMs = 2,
    token = null,
    shouldStop = null,
  } = {}) {
    const cleanMode = COMPOSITION_MODES.has(mode) ? mode : "literal_dictation";
    const fullCandidate = Array.isArray(chunks) ? chunks.join("") : String(text ?? replaceWith ?? "");
    const isSensitive = !allowSensitive && containsSensitiveText(fullCandidate);

    const dest = await this.verifyDestination({
      expectedApp,
      expectedHwnd,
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

    // Mode 4: Field editing & replacement (`edit_replace`)
    if (cleanMode === "edit_replace") {
      return this._executeEditReplace({
        findText,
        replaceWith,
        clearFirst,
        charDelayMs,
        isStopped,
        dest,
      });
    }

    // Modes 1-3: literal_dictation, user_supplied, ai_composed
    const pieceList = Array.isArray(chunks)
      ? chunks.map((c) => normalizeNewlines(c)).filter((c) => c.length > 0)
      : splitIntoIncrementalChunks(text, chunkSize);

    let insertedChars = 0;
    let insertedText = "";
    let interrupted = false;

    for (const piece of pieceList) {
      if (isStopped()) {
        interrupted = true;
        break;
      }
      if (!this.win32 || typeof this.win32.typeText !== "function") {
        return {
          ok: false,
          mode: cleanMode,
          error: "win32_unavailable",
          insertedChars,
          insertedText,
          modelCalls: 0,
        };
      }
      const typed = await this.win32.typeText(piece, {
        charDelayMs,
        shouldStop: isStopped,
      });
      const pieceInserted =
        typed && typeof typed === "object" && typeof typed.insertedText === "string"
          ? typed.insertedText
          : piece;
      insertedText += pieceInserted;
      insertedChars = Array.from(insertedText).length;
      if (typed && typeof typed === "object" && typed.interrupted) {
        interrupted = true;
        break;
      }
    }

    return {
      ok: !interrupted,
      interrupted,
      cancelled: interrupted,
      mode: cleanMode,
      insertedChars,
      insertedText,
      destination: dest,
      modelCalls: 0,
      error: interrupted ? "interrupted_while_composing" : undefined,
      reply: interrupted
        ? `Stopped typing after ${insertedChars} character(s).`
        : `Inserted ${insertedChars} character(s) (${cleanMode.replace("_", " ")}).`,
    };
  }

  async _executeEditReplace({ findText, replaceWith, clearFirst, charDelayMs, isStopped, dest }) {
    const replacement = normalizeNewlines(replaceWith);
    const needle = String(findText || "");

    // Prefer UIA direct ValuePattern read+write on the focused Edit control when available!
    if (
      dest &&
      dest.focusedControl &&
      typeof dest.focusedControl.value === "string" &&
      needle &&
      dest.focusedControl.value.includes(needle) &&
      this.uia &&
      typeof this.uia.setFocusedValue === "function"
    ) {
      const updated = dest.focusedControl.value.split(needle).join(replacement);
      const setRes = await this.uia.setFocusedValue({ text: updated, selfPid: this.selfPid }).catch(() => null);
      if (setRes && setRes.ok) {
        return {
          ok: true,
          mode: "edit_replace",
          via: "uia-value",
          insertedChars: Array.from(replacement).length,
          insertedText: replacement,
          modelCalls: 0,
          reply: `Replaced "${needle}" with "${replacement}".`,
        };
      }
    }

    if (!this.win32) {
      return { ok: false, mode: "edit_replace", error: "win32_unavailable", insertedChars: 0, modelCalls: 0 };
    }

    if (clearFirst || !needle) {
      this.win32.pressChord("ctrl+a");
      this.win32.pressChord("backspace");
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
      const typed = await this.win32.typeText(replacement, { charDelayMs, shouldStop: isStopped });
      const insText = (typed && typed.insertedText) ?? replacement;
      return {
        ok: !(typed && typed.interrupted),
        interrupted: Boolean(typed && typed.interrupted),
        mode: "edit_replace",
        cleared: true,
        insertedChars: Array.from(insText).length,
        insertedText: insText,
        modelCalls: 0,
        reply: `Cleared field and inserted ${Array.from(insText).length} character(s).`,
      };
    }

    return {
      ok: false,
      mode: "edit_replace",
      error: "target_text_not_readable",
      insertedChars: 0,
      modelCalls: 0,
      reply: `Couldn't read field contents to replace "${needle}" safely without overwriting unrelated text.`,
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
