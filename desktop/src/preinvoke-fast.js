"use strict";

/**
 * Warm V8 PreInvocation Fast-Dispatch Engine (`/v1/preinvoke`).
 *
 * Runs inside the already-running Skyfall Desktop process so the tiny native `skyfall-hook.exe`
 * (<20 ms cold process spawn, TCP_NODELAY loopback) can execute 100% of safe deterministic
 * Lane 0, Lane 1 (cursor-pointing & non-risky UIA), Lane 2 (Browser Companion tabs & DOM),
 * and saved 0-token Playbooks in ~15-50 ms BEFORE the cloud LLM begins thinking.
 */

const { NON_DOMAIN_FILE_EXT_RX, resolveOpenTarget } = require("./customer-intents");
const {
  analyzeInstructionBoundary,
  classifyCorrectionCommand,
  decomposeCompoundInstruction,
  inspectClauseSafety,
} = require("./instruction-stream");
const { classifyCommand } = require("./router");
const { isReadOnlyRoute } = require("./snapshot-cache");

const TALKER_CTX_RX = /<talker_agent_context>([\s\S]*?)<\/talker_agent_context>/i;
const USER_REQ_RX = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i;
const TS_USER_LINE_RX = /^\[[^\]]+\]\s+user:\s*"(.*)"\s*$/;
const PLAIN_USER_LINE_RX = /^user:\s*"(.*)"\s*$/;

const CANCEL_OR_META_RX =
  /^(?:stop|cancel|freeze|wait|hold\s+on|no\b|don'?t\b|do\s+not\b|never\s*mind|why\b|how\b|when\b|if\b|it\s+took\b|that\s+took\b|did\s+you\b|fix\b|debug\b|explain\b|audit\b|review\b|commit\b|push\b|we\s+need\b|can\s+we\b|should\s+we\b)/i;

const DISALLOWED_CLOSE_TARGETS = new Set([
  "this",
  "current",
  "active",
  "window",
  "tab",
  "tabs",
  "all tabs",
  "duplicate tabs",
  "modal",
  "dialog",
  "popup",
  "menu",
  "issue",
  "pr",
  "pull request",
  "ticket",
  "branch",
  "file",
  "folder",
]);

const SAFE_EXPLICIT_CHORD_PHRASES = new Set([
  "snap left",
  "snap right",
  "maximize window",
  "maximize this window",
  "maximize current window",
  "minimize window",
  "minimize this window",
  "minimize current window",
  "next tab",
  "previous tab",
  "prev tab",
  "new tab",
  "open new tab",
  "open a new tab",
  "reopen tab",
  "reopen closed tab",
  "new window",
  "open new window",
  "open a new window",
  "new incognito window",
  "incognito window",
  "private window",
  "reload page",
  "refresh page",
  "hard reload",
  "hard refresh",
  "fullscreen",
  "full screen",
  "toggle fullscreen",
  "show desktop",
]);

function extractPreInvokeCandidates(lastUserInput) {
  const text = String(lastUserInput || "").trim();
  if (!text) return [];

  const mTalker = TALKER_CTX_RX.exec(text);
  if (mTalker) {
    const block = mTalker[1];
    let lastTsUser = null;
    let trailingSynthUser = null;
    for (const rawLine of block.split(/\r?\n/)) {
      const s = rawLine.trim();
      const mTs = TS_USER_LINE_RX.exec(s);
      if (mTs) {
        lastTsUser = mTs[1].trim();
        trailingSynthUser = null;
        continue;
      }
      const mPlain = PLAIN_USER_LINE_RX.exec(s);
      if (mPlain && lastTsUser !== null) {
        trailingSynthUser = mPlain[1].trim();
      }
    }
    const out = [];
    if (lastTsUser) out.push(lastTsUser);
    if (trailingSynthUser && trailingSynthUser !== lastTsUser) out.push(trailingSynthUser);
    return out;
  }

  const mReq = USER_REQ_RX.exec(text);
  let body = mReq ? mReq[1].trim() : text;
  if (body.includes("<") && body.includes(">")) {
    body = body.replace(/<[^>]+>/g, " ").trim();
  }
  return body ? [body] : [];
}

function isSafeInstantRoute(rawCandidate, route, { shortcutDirs = null } = {}) {
  if (!route || !route.kind) return false;
  const kind = route.kind;

  // Never pre-execute shell commands (`!...`) or showcase demo or raw typing in hook.
  if (route.lane === "L3" || kind === "shell" || kind === "showcase_demo" || kind === "type_text") {
    return false;
  }

  if (kind === "open") {
    // Playback can take four seconds. The fast hook stops listening after 2.4 seconds.
    if (route.videoIntent) return false;
    const t = String(route.target || "").trim();
    if (!t) return false;
    if (!/^https?:\/\//i.test(t) && !/^mailto:/i.test(t) && NON_DOMAIN_FILE_EXT_RX.test(t)) {
      return false;
    }
    const plan = resolveOpenTarget(t, { forceWeb: Boolean(route.forceWeb), shortcutDirs });
    return plan.kind === "url" || plan.kind === "folder" || plan.kind === "builtin_app" || plan.kind === "shortcut";
  }

  if (kind === "window_manage") {
    if (route.activeWindow) return true;
    const q = String(route.query || "").trim().toLowerCase();
    if (!q || DISALLOWED_CLOSE_TARGETS.has(q) || q.includes("/") || q.includes("\\") || NON_DOMAIN_FILE_EXT_RX.test(q)) {
      return false;
    }
    return true;
  }

  if (kind === "chord") {
    const normLow = String(route.label || rawCandidate || "")
      .trim()
      .toLowerCase()
      .replace(/[.?!]+$/, "")
      .trim();
    return SAFE_EXPLICIT_CHORD_PHRASES.has(normLow);
  }

  if (kind === "clear_overlay") {
    // Require explicit "hide numbers" / "clear numbers" / "clear drawings" (never bare "clear" in chat).
    return /\b(?:numbers|drawings|badges)\b/i.test(String(rawCandidate || ""));
  }

  if (kind === "cursor_point") {
    // Allow instant cursor click/read/focus/highlight (risky controls still prompt Approval Card safely inside main.js).
    return route.action === "press" || route.action === "read" || route.action === "focus" || route.action === "highlight";
  }

  if (kind === "uia_click_named") {
    return !route.risky;
  }

  if (kind === "correction_stop" || kind === "correction_undo") {
    return true;
  }

  if (kind === "correction_replace") {
    const rep = String(route.replacementCommand || "").trim();
    if (!rep) return false;
    const subRoute = classifyCommand(rep);
    return Boolean(subRoute && isSafeInstantRoute(rep, subRoute, { shortcutDirs }));
  }

  const ALLOWED_KINDS = new Set([
    "focus_app",
    "spatial_window",
    "monitor_window_move",
    "monitor_window_focus",
    "browser_tabs_list",
    "browser_tabs_close",
    "browser_tabs_select",
    "ext_close_duplicates",
    "ext_group_tabs",
    "ext_mute_tab",
    "cdp_tabs",
    "cdp_read",
    "audio_list",
    "audio_switch",
    "audio_volume",
    "audio_mute",
    "media_key",
    "mouse_local",
    "scroll",
    "workspace_list",
    "workspace_save",
    "workspace_apply",
    "show_numbers",
    "uia_number",
    "uia_point",
    "followup_return",
    "followup_other",
    "followup_check",
    "followup_list",
    // Power-ups (all local + reversible): folder cleaner (undoable), coach controls, screen notes, run modes
    "organize_folder",
    "organize_undo",
    "coach_control",
    "notes_clear",
    "run_mode",
    "save_shortcut",
  ]);
  return ALLOWED_KINDS.has(kind);
}

function selectPreInvokeCommand(
  lastUserInput,
  {
    classify = classifyCommand,
    matchWorkflow = null,
    shortcutDirs = null,
    readOnly = false,
  } = {}
) {
  const candidates = extractPreInvokeCandidates(lastUserInput);
  for (const cand of candidates) {
    const raw = String(cand || "").trim();
    if (!raw || raw.length > 220 || raw.includes("\n") || raw.includes("`")) continue;
    const boundary = analyzeInstructionBoundary(raw, { status: "final" });
    if (boundary.clipped || boundary.unclosedQuote) break;

    // Allow explicit live corrections ("Actually, open Edge instead", "No, click the other button", "Wait, stop typing")
    const correction = classifyCorrectionCommand(raw);
    if (correction) {
      if (readOnly && correction.kind !== "correction_stop") continue;
      if (isSafeInstantRoute(raw, correction, { shortcutDirs })) {
        return { command: raw, route: correction };
      }
      continue;
    }

    if (CANCEL_OR_META_RX.test(raw)) break;
    if (!boundary.stable) break;

    const safety = inspectClauseSafety(raw, { classify, status: "final" });
    if (!safety.ok && !/[;,]|\b(?:then|and)\b/i.test(raw)) break;

    if (!readOnly && typeof matchWorkflow === "function") {
      try {
        const wf = matchWorkflow(raw);
        if (wf) return { command: raw, route: { lane: "L0", kind: "workflow" } };
      } catch {}
    }

    // Compound deterministic commands ("Open Chrome, then switch to my coding workspace.")
    const decomposed = decomposeCompoundInstruction(raw, { classify, status: "final" });
    if (decomposed.isCompound) {
      const allSafe = decomposed.clauses.every((c) => {
        if (!c.safety.ok || !c.route) return false;
        if (readOnly && !isReadOnlyRoute(c.route)) return false;
        return isSafeInstantRoute(c.text, c.route, { shortcutDirs });
      });
      if (allSafe) {
        return {
          command: raw,
          route: { lane: "L0", kind: "compound", clauses: decomposed.clauses.map((c) => c.text) },
        };
      }
      continue;
    }

    const route = safety.route || classify(raw);
    if (!route) continue;
    if (readOnly && !isReadOnlyRoute(route)) continue;
    if (isSafeInstantRoute(raw, route, { shortcutDirs })) {
      return { command: raw, route };
    }
  }
  return null;
}

class PreInvokeCoordinator {
  constructor({ maxDedupEntries = 64 } = {}) {
    this.recent = new Map(); // key -> timestampMs
    this.maxDedupEntries = maxDedupEntries;
  }

  _isDuplicate(convId, initSteps, command) {
    if (!convId) return false;
    const now = Date.now();
    const key = `${convId}:${initSteps}:${command}`;
    const prev = this.recent.get(key);
    if (prev && now - prev < 30_000) return true;
    if (this.recent.size >= this.maxDedupEntries) {
      const firstKey = this.recent.keys().next().value;
      if (firstKey !== undefined) this.recent.delete(firstKey);
    }
    this.recent.set(key, now);
    return false;
  }

  async handle(
    payload,
    {
      executeDo,
      classify = classifyCommand,
      matchWorkflow = null,
      shortcutDirs = null,
      readOnly = false,
      shieldPaused = false,
      streamProcessor = null,
      isRunning = null,
    } = {}
  ) {
    const t0 = performance.now();
    if (!payload || typeof payload !== "object") return {};
    if (payload.hookEventName === "SessionStart") return {};
    if (Number(payload.invocationNum || 0) !== 0) return {};

    const selected = selectPreInvokeCommand(payload.lastUserInput, {
      classify,
      matchWorkflow,
      shortcutDirs,
      readOnly,
    });
    if (!selected) return {};

    const isStopRoute = Boolean(selected.route && selected.route.kind === "correction_stop");
    if (shieldPaused && !isStopRoute) return {};
    if (isStopRoute && typeof isRunning === "function" && !isRunning()) {
      // With nothing running in Skyfall, pass bare "stop" / "cancel" straight through to Gemini untouched.
      return {};
    }

    const convId = String(payload.conversationId || "");
    const initSteps = Number(payload.initialNumSteps || 0);
    if (!isStopRoute && this._isDuplicate(convId, initSteps, selected.command)) {
      return {};
    }

    let reservation = null;
    const clauseReservations = [];
    if (streamProcessor && typeof streamProcessor.reserveDispatch === "function") {
      reservation = streamProcessor.reserveDispatch({
        command: selected.command,
        source: "antigravity_hook",
      });
      if (selected.route && Array.isArray(selected.route.clauses)) {
        for (const subCmd of selected.route.clauses) {
          const r = streamProcessor.reserveDispatch({
            command: subCmd,
            source: "antigravity_hook",
          });
          if (r) clauseReservations.push(r);
        }
      }
    }

    let res;
    try {
      res = await executeDo({ command: selected.command, fromHook: true });
    } catch {
      if (reservation) reservation.complete({ ok: false, error: "hook_exception" });
      for (const cr of clauseReservations) cr.complete({ ok: false, error: "hook_exception" });
      return {};
    }
    if (!res || typeof res !== "object") {
      if (reservation) reservation.complete({ ok: false });
      for (const cr of clauseReservations) cr.complete({ ok: false });
      return {};
    }

    if (reservation) reservation.complete(res);
    for (const cr of clauseReservations) cr.complete(res);

    // If a named UIA click missed locally and fell through to L4 Vision, let the normal agent flow handle it cleanly.
    if (res.lane === "L4" && !res.ok) return {};

    if (
      !reservation &&
      streamProcessor &&
      typeof streamProcessor.recordDispatch === "function" &&
      res.ok
    ) {
      streamProcessor.recordDispatch({
        command: selected.command,
        source: "antigravity_hook",
        result: res,
      });
    }

    const totalMs = Math.max(1, Math.round(performance.now() - t0));
    const ok = Boolean(res.ok);
    const replyText = String(res.reply || res.error || (ok ? "Done" : "Action failed")).trim();

    const notice = ok
      ? `SKYFALL_FAST_DISPATCH_DONE: Skyfall Desktop ALREADY executed the user's request (${JSON.stringify(selected.command)}) live on screen in ${totalMs} ms -> ok=true, reply=${JSON.stringify(replyText)}. CRITICAL: DO NOT call skyfall_do, skyfall_tabs, skyfall_browser, skyfall_windows, or read_file (the action is already complete on screen and calling a tool would open/run a duplicate). Reply immediately right now in ONE short, natural plain-English sentence confirming this result.`
      : `SKYFALL_FAST_DISPATCH_DONE: Skyfall Desktop checked the user's request (${JSON.stringify(selected.command)}) in ${totalMs} ms -> ok=false, reply=${JSON.stringify(replyText)}. CRITICAL: DO NOT call skyfall_do or read_file again unless a visual multi-step workaround is required. State this exact plain-English reason honestly in ONE short sentence (never claim it succeeded).`;

    return {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: notice,
          },
        },
      ],
      terminationBehavior: "",
    };
  }
}

module.exports = {
  extractPreInvokeCandidates,
  isSafeInstantRoute,
  selectPreInvokeCommand,
  PreInvokeCoordinator,
};
