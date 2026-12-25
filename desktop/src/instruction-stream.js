"use strict";

/**
 * Phase 17 — Real-Time Instruction Processing Engine (Upgrades 06–10).
 *
 * Provides:
 *  - Upgrade 06: Unified streaming InstructionEvent model + honest host capability metadata
 *    (Antigravity hooks deliver turn-0 payloads rather than mid-word audio streams; local
 *    command bar & `/v1/ingest` support true `partial` -> `final` revision streams).
 *  - Upgrade 07: Endpoint, clause-boundary, hesitation, unclosed-quote, and cutoff detection.
 *    Never treats a speech pause or `partial` event as authorization for sensitive actions.
 *  - Upgrade 08: Quote-aware compound command decomposition (`"Open Chrome, then switch to my
 *    coding workspace."`, `'Open Notepad and type "hello"'`) + negation/hypothetical/question guard.
 *  - Upgrade 09: Early execution of closed, low-risk prefix clauses on `partial` events with
 *    exact revision tracking and cross-path Hook <-> MCP duplicate suppression.
 *  - Upgrade 10: Live corrections & redirection (`"Actually, open Edge instead"`,
 *    `"No, click the other button"`, `"Wait, stop typing"`, `"Undo that"`), distinguishing
 *    pending cancellable actions, completed reversible actions, and completed irreversible actions.
 */

const { classifySearchIntent, normalizeCustomerSpeech } = require("./customer-intents");

const HOST_INPUT_CAPABILITIES = Object.freeze({
  antigravity_hook: Object.freeze({
    source: "antigravity_hook",
    supportsPartialTranscripts: false,
    deliveryMode: "final_turn_payload",
    lifecycleEvents: Object.freeze([
      "SessionStart",
      "PreToolUse",
      "PostToolUse",
      "PreInvocation",
      "PostInvocation",
      "Stop",
    ]),
    clipMarker: "-",
    notes:
      "Antigravity invokes PreInvocation synchronously at turn start (invocationNum=0). Clipped voice lines in <talker_agent_context> end with '-'.",
  }),
  antigravity_mcp: Object.freeze({
    source: "antigravity_mcp",
    supportsPartialTranscripts: false,
    deliveryMode: "tool_invocation",
    notes: "MCP tool calls arrive after model tool selection; cross-deduplicated against PreInvocation fast dispatch.",
  }),
  desktop_bar: Object.freeze({
    source: "desktop_bar",
    supportsPartialTranscripts: true,
    deliveryMode: "streaming_revisions",
    notes: "Local Skyfall command bar can stream partial revisions followed by final submit.",
  }),
  local_stream: Object.freeze({
    source: "local_stream",
    supportsPartialTranscripts: true,
    deliveryMode: "streaming_revisions",
    notes: "Authenticated local loopback clients streaming partial/final instruction revisions via /v1/ingest.",
  }),
  bridge: Object.freeze({
    source: "bridge",
    supportsPartialTranscripts: false,
    deliveryMode: "direct_request",
    notes: "Single-shot /v1/do or /v1/batch loopback call.",
  }),
});

const TRAILING_CLIP_RX = /[-–—]\s*$/;
const TRAILING_ELLIPSIS_RX = /(?:\.{3}|…)\s*$/;
const TRAILING_CONNECTOR_RX =
  /(?:\b(?:and|then|and\s+then|and\s+also|after\s+that|or|instead\s+of)|(?:^|\s)(?:switch|go|navigate|move|send|put|point|return|back)\s+(?:to|into|onto)|(?:^|\s)(?:search|look)\s+for)\s*$/i;
const LEADING_HESITATION_RX = /^(?:um+|uh+|erm+|hmm+|let\s+me\s+think)\b[\s,.]*/i;
const TRAILING_HESITATION_RX = /(?:,|\s|^)(?:um+|uh+|erm+|hmm+|wait|hold\s+on|hang\s+on|let\s+me\s+think)\s*[.?!]*$/i;

const NEGATION_CLAUSE_RX =
  /^(?:don'?t|do\s+not|never|not\s+now|avoid|stop\s+opening|please\s+don'?t|please\s+do\s+not)\b|\b(?:don'?t|do\s+not)\s+(?:open|launch|click|press|tap|close|quit|type|run|execute|delete|remove|send|submit|pay|buy|move|switch)\b/i;

const HYPOTHETICAL_CLAUSE_RX =
  /^(?:if\b|unless\b|suppose\b|assuming\b|what\s+if\b|what\s+about\b|should\s+i\b|thinking\s+(?:of|about)\b|let'?s\s+maybe\b|in\s+case\b|would\s+it\b|could\s+it\b|whenever\s+i\b|when\s+i\s+(?:ask|say|click|open)\b|(?:i|we)\s+(?:might|may|could|should\s+probably|was\s+thinking\s+(?:of|about)|am\s+thinking\s+(?:of|about)|'m\s+thinking\s+(?:of|about)|were\s+thinking\s+(?:of|about)|wonder\s+(?:if|whether))\b|(?:maybe|perhaps|possibly|probably)\b)|\b(?:not\s+sure\s+(?:if|whether)|could\s+potentially|might\s+possibly|may\s+or\s+may\s+not|(?:might|may|could)\s+(?:want\s+to|try\s+to)?\s*(?:open|launch|switch|close|click|press|type|run|delete))\b/i;

const CONDITIONAL_CLAUSE_RX =
  /\b(?:if\s+(?:the|a|an|my|our|your|this|that|it|there|someone|anyone|you|we|i)\b|if\s+[a-z0-9_.-]+\s+(?:is|are|was|were|has|have|starts?|begins?|ends?|finishes?|opens?|closes?|fails?|loads?|arrives?|happens?|exists?|runs?|crashes?)\b|unless\b|in\s+case\b|provided\s+that\b|assuming(?:\s+that)?\b|depending\s+on\b|as\s+long\s+as\b|only\s+(?:if|when)\b|when(?:ever)?\s+(?:the|a|an|my|our|it|there|[a-z0-9_.-]+)\s+(?:\S+\s+)?(?:starts?|begins?|ends?|finishes?|opens?|closes?|fails?|loads?|arrives?|happens?))\b/i;

const ALTERNATIVE_CLAUSE_RX =
  /^(?:either\b|whether\s+to\b)|(?:\b(?:or\s+else|or\s+maybe|or\s+instead|or\s+should\s+(?:i|we))\b)|(?:\b(?:or|versus|vs\.?)\s+(?:open|launch|start|switch|focus|close|click|press|type|firefox|mozilla\s+firefox|chrome|google\s+chrome|edge|microsoft\s+edge|brave|safari|notepad|calculator|explorer|file\s+explorer|code|vs\s*code|visual\s+studio\s+code|spotify|slack|discord|teams|zoom|monitor\s+\d+|display\s+\d+|tab\s+#?\d+|the\s+(?:left|right|other|next|first|second)\b|window|tab|button|option)\b)|^(?:open|launch|start|switch\s+to|focus|close|quit|minimize|maximize|click|press|select|use)\s+\S+(?:\s+\S+){0,3}\s+or\s+\S+/i;

function stripQuotedSpans(text) {
  return String(text || "")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''");
}

const QUESTION_OR_META_CLAUSE_RX =
  /^(?:why\b|how\s+(?:do|does|did|can|would|should)\b|can\s+you\s+explain\b|explain\b|what\s+happens\s+if\b|did\s+you\b|have\s+you\b|should\s+we\b|is\s+it\s+safe\b|it\s+took\b|that\s+took\b)/i;

const INCOMPLETE_STUB_RX =
  /^(?:open|open\s+up|launch|start|switch|switch\s+to|focus|close|minimize|maximize|move|send|put|click|press|tap|type|scroll|search|search\s+for|go|go\s+to|navigate|navigate\s+to|visit|select|mute|unmute|set|set\s+volume|apply|save)$/i;

// Imperative starter verbs allowed after " and " when splitting natural compound sentences.
const IMPERATIVE_RHS_RX =
  /^(?:(?:please|then|also)\s+)?(?:open(?:\s+up)?|launch|start|pull\s+up|go\s+to|visit|navigate\s+to|switch(?:\s+to)?|focus(?:\s+on|\s+app)?|bring\s+up|close|quit|minimize|maximize|move|send|put|type|press|hit|send\s+key|click|tap|double[\s-]+click|right[\s-]+click|middle[\s-]+click|scroll|mute|unmute|set\s+(?:the\s+)?(?:volume|audio|mic|sound)|turn\s+(?:the\s+)?(?:volume|sound|on|off)|volume\s+(?:up|down)|apply\s+workspace|load\s+workspace|workspace|save\s+workspace|group\s+(?:all\s+|my\s+|the\s+)?\S+|list\s+(?:tabs|all\s+tabs|my\s+tabs|open\s+tabs|workspaces|audio|routines)|show\s+(?:numbers|badges|tabs|workspaces|clipboard)|hide\s+numbers|clear\s+(?:numbers|drawings|notes|clipboard)|read\s+(?:this|here|the\s+page|this\s+page|this\s+article)|point\s+(?:to|at)|highlight|select\s+(?:tab|the\s+\S+\s+tab|all)|clean\s+(?:up\s+)?(?:my\s+)?(?:desktop|downloads|clipboard)|organize\s+(?:my\s+)?(?:desktop|downloads))\b/i;

const EARLY_SAFE_KINDS = new Set([
  "open",
  "focus_app",
  "workspace_apply",
  "workspace_list",
  "spatial_window",
  "monitor_window_focus",
  "browser_tabs_list",
  "browser_tabs_select",
  "cdp_tabs",
  "audio_list",
  "audio_volume",
  "audio_mute",
  "show_numbers",
  "clear_overlay",
  "uia_point",
  "followup_list",
]);

function normalizeClauseKey(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/[.?!]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function hasUnclosedQuotes(text) {
  const s = String(text || "");
  let inDouble = false;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"' && s[i - 1] !== "\\") {
      inDouble = !inDouble;
    }
  }
  if (inDouble) return true;
  // Check explicit single-quoted argument like: type 'hello world
  const singleArg = /\b(?:type|click|press|search(?:\s+for)?)\s+'([^']*)$/i.exec(s);
  if (singleArg) return true;
  return false;
}

/**
 * Upgrade 06: Normalize raw input into a typed InstructionEvent.
 */
function normalizeInstructionEvent(raw = {}) {
  const obj = typeof raw === "string" ? { text: raw } : raw && typeof raw === "object" ? raw : {};
  const sourceKey = Object.prototype.hasOwnProperty.call(HOST_INPUT_CAPABILITIES, obj.source)
    ? obj.source
    : "bridge";
  const cap = HOST_INPUT_CAPABILITIES[sourceKey];
  const rawText = String(obj.text ?? obj.command ?? "").trim();
  const clipped = TRAILING_CLIP_RX.test(rawText);
  const cleanedText = clipped ? rawText.replace(TRAILING_CLIP_RX, "").trim() : rawText;

  let status = String(obj.status || "").toLowerCase();
  if (status !== "partial" && status !== "final") {
    status = clipped ? "partial" : "final";
  }
  // If a host does not support partial transcripts (e.g. Antigravity hook), never claim genuine
  // mid-utterance partial speech unless the transcript carries the explicit '-' cutoff marker.
  if (!cap.supportsPartialTranscripts && status === "partial" && !clipped && obj.allowSimulatedPartial !== true) {
    status = "final";
  }
  if (clipped) {
    status = "partial";
  }

  const tsMs = Number.isFinite(Number(obj.timestampMs))
    ? Number(obj.timestampMs)
    : obj.timestamp && !Number.isNaN(Date.parse(obj.timestamp))
      ? Date.parse(obj.timestamp)
      : Date.now();

  const sessionId = String(obj.sessionId || obj.conversationId || "local").trim().slice(0, 120) || "local";
  const requestId =
    String(obj.requestId || `${sessionId}:${obj.initialNumSteps ?? "0"}`).trim().slice(0, 160) || `${sessionId}:0`;
  const parsedRev = Number(obj.revision);
  const revision =
    obj.revision !== undefined && obj.revision !== null && Number.isFinite(parsedRev)
      ? Math.max(0, Math.floor(parsedRev))
      : 1;

  return {
    sessionId,
    requestId,
    revision,
    status,
    source: sourceKey,
    timestamp: new Date(tsMs).toISOString(),
    timestampMs: tsMs,
    text: cleanedText,
    rawText,
    clipped,
    pauseMs: Math.max(0, Number(obj.pauseMs) || 0),
    hostSupportsPartialTranscripts: Boolean(cap.supportsPartialTranscripts),
    hostCapability: cap,
  };
}

/**
 * Upgrade 10: Live Corrections & Redirection Classifier.
 */
function classifyCorrectionCommand(rawInput) {
  const raw = String(rawInput || "").trim();
  if (!raw) return null;
  const trimmed = raw.replace(/[.?!]+$/, "").trim();
  if (!trimmed) return null;

  // 1) Immediate stop / stop typing ("stop", "cancel", "Wait, stop typing", "Stop typing", "Hold on, stop", "Cancel that")
  // Whole-phrase match only so commands like "stop the music", "stop routine X", or "stop walkthrough" keep working.
  if (
    /^(?:(?:please|wait|hold\s+on|hang\s+on|no|actually)[,\s]+)*(?:stop\s+typing|quit\s+typing|don'?t\s+type(?:\s+that)?)$/i.test(
      trimmed
    )
  ) {
    return { lane: "L0", kind: "correction_stop", scope: "typing" };
  }
  if (
    /^(?:(?:please\s+)?(?:stop|cancel|abort|freeze)|(?:(?:please|wait|hold\s+on|hang\s+on|no|actually)[,\s]+)+(?:stop|cancel|abort|freeze)(?:\s+that(?:\s+action|\s+command|\s+task)?)?|(?:please\s+)?(?:cancel|abort|stop|freeze)\s+that(?:\s+action|\s+command|\s+task)?)$/i.test(
      trimmed
    )
  ) {
    return { lane: "L0", kind: "correction_stop", scope: "all" };
  }

  // 2) Alternate UI target ("No, click the other button", "Click the other button", "Try the next match")
  // Never hijack bare "next tab" (Ctrl+Tab) or "select second tab" unless prefixed with "no/wait/actually".
  if (
    /^(?:(?:no|wait|actually)[,\s]+)?(?:(?:try|pick|click|press|tap|use|select|focus)\s+)?(?:the\s+)?(?:(?:other|alternate)\s+(?:one|button|link|tab|window|app|match|result|option|item)|next\s+(?:one|match|result))$/i.test(
      trimmed
    ) ||
    /^(?:no|wait|actually)[,\s]+(?:(?:try|pick|click|press|tap|use|select|focus)\s+)?(?:the\s+)?(?:other|next|second|alternate)\s+(?:one|button|link|tab|window|app|match|result|option|item)$/i.test(
      trimmed
    )
  ) {
    return { lane: "L0", kind: "followup_other" };
  }

  // 3) Undo / revert last reversible Skyfall action ("Undo that", "Revert that", "Undo last action")
  // Note: bare "undo" remains Ctrl+Z in router.js, and "undo cleanup" remains organize_undo.
  if (/^(?:(?:wait|no|actually)[,\s]+)?(?:undo\s+that|revert\s+that|undo\s+(?:the\s+)?last\s+(?:action|command|step|task))$/i.test(trimmed)) {
    return { lane: "L0", kind: "correction_undo" };
  }

  // 4) Replacement / redirection ("Actually, open Edge instead", "No, open Edge instead", "Wait, switch to VS Code instead", "Sorry, I meant open Edge")
  const replaceLeading =
    /^(?:(?:actually,?|no,?\s+actually,?|wait,?\s+actually,?|no,?\s+wait,?|sorry,?\s+i\s+meant,?|i\s+meant,?|scratch\s+that,?|never\s*mind,?)\s+)(.+?)(?:\s+instead)?$/i.exec(
      trimmed
    );
  if (replaceLeading && replaceLeading[1]) {
    const candidate = replaceLeading[1].replace(/^instead[,\s]+/i, "").trim();
    if (candidate && !NEGATION_CLAUSE_RX.test(candidate)) {
      return { lane: "L0", kind: "correction_replace", replacementCommand: candidate };
    }
  }

  const replaceNoInstead = /^(?:(?:no|wait|instead)[,\s]+)(.+?)\s+instead$/i.exec(trimmed);
  if (replaceNoInstead && replaceNoInstead[1]) {
    const candidate = replaceNoInstead[1].trim();
    if (candidate && !NEGATION_CLAUSE_RX.test(candidate)) {
      return { lane: "L0", kind: "correction_replace", replacementCommand: candidate };
    }
  }

  const leadingInstead = /^instead[,\s]+(.+)$/i.exec(trimmed);
  if (leadingInstead && leadingInstead[1]) {
    const candidate = leadingInstead[1].replace(/\s+instead$/i, "").trim();
    if (candidate && !NEGATION_CLAUSE_RX.test(candidate)) {
      return { lane: "L0", kind: "correction_replace", replacementCommand: candidate };
    }
  }

  return null;
}

/**
 * Upgrade 07: Analyze speech/text boundaries, hesitations, unclosed quotes, and cutoffs.
 * Never treats a pause or partial status as authorization for a sensitive action.
 */
function analyzeInstructionBoundary(rawInput, { status = "final", pauseMs = 0 } = {}) {
  const raw = String(rawInput || "");
  const trimmed = raw.trim();
  const clipped = TRAILING_CLIP_RX.test(trimmed);
  const withoutClip = clipped ? trimmed.replace(TRAILING_CLIP_RX, "").trim() : trimmed;
  const unclosedQuote = hasUnclosedQuotes(withoutClip);
  const trailingEllipsis = TRAILING_ELLIPSIS_RX.test(withoutClip);
  const core = withoutClip.replace(/[.?!…]+$/, "").trim();
  const trailingConnector = Boolean(core && TRAILING_CONNECTOR_RX.test(core));
  const leadingHesitation = Boolean(core && LEADING_HESITATION_RX.test(core));
  const trailingHesitation = Boolean(
    trailingEllipsis || (core && TRAILING_HESITATION_RX.test(core) && !classifyCorrectionCommand(core))
  );
  const incompleteStub = Boolean(core && INCOMPLETE_STUB_RX.test(core));

  const stable = Boolean(
    core &&
      !clipped &&
      !unclosedQuote &&
      !trailingConnector &&
      !trailingHesitation &&
      !incompleteStub
  );

  return {
    empty: !core,
    clipped,
    unclosedQuote,
    trailingConnector,
    leadingHesitation,
    trailingHesitation,
    incompleteStub,
    stable,
    isFinal: status === "final" && !clipped,
    pauseMs: Math.max(0, Number(pauseMs) || 0),
    // Invariant (Upgrade 07): A speech pause NEVER authorizes a sensitive/consequential action.
    pauseAuthorizedSensitive: false,
  };
}

/**
 * Quote-aware scan that finds top-level clause boundaries outside `"..."` and `'...'`.
 */
function splitOutsideQuotes(text) {
  const out = [];
  let i = 0;
  let segStart = 0;
  let inDouble = false;
  let inSingle = false;

  const pushClause = (endIdx, separator, relation) => {
    const slice = text.slice(segStart, endIdx).trim().replace(/^[,;.\s]+|[,;\s]+$/g, "");
    if (slice) {
      out.push({ text: slice, separator, relation });
    }
  };

  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' && !inSingle && text[i - 1] !== "\\") {
      inDouble = !inDouble;
      i++;
      continue;
    }
    if (ch === "'" && !inDouble && text[i - 1] !== "\\") {
      // Treat apostrophes inside contractions ("don't", "what's", "I'm") as word chars, not quote delimiters!
      const prevIsWord = i > 0 && /[a-z0-9]/i.test(text[i - 1]);
      const nextIsWord = i + 1 < text.length && /[a-z0-9]/i.test(text[i + 1]);
      if (!(prevIsWord && nextIsWord)) {
        inSingle = !inSingle;
      }
      i++;
      continue;
    }

    if (!inDouble && !inSingle) {
      if (ch === ";") {
        pushClause(i, ";", "independent");
        i++;
        segStart = i;
        continue;
      }

      // Check multi-word connectors at a word/punctuation boundary
      if (ch === "," || ch === "." || /\s/.test(ch)) {
        const rest = text.slice(i);

        // 1) Explicit sequential connectors: ", then ", " then ", " and then ", ", after that ", " after that "
        const seqMatch = /^(?:\s*[,.\s]+\s*(?:and\s+then|then|after\s+that)\s+)/i.exec(rest);
        if (seqMatch && text.slice(segStart, i).trim()) {
          pushClause(i, seqMatch[0].trim(), "sequential");
          i += seqMatch[0].length;
          segStart = i;
          continue;
        }

        // 2) Explicit parallel/additive connector: " and also " / ", and also "
        const alsoMatch = /^(?:\s*,?\s+and\s+also\s+)/i.exec(rest);
        if (alsoMatch && text.slice(segStart, i).trim()) {
          pushClause(i, alsoMatch[0].trim(), "independent");
          i += alsoMatch[0].length;
          segStart = i;
          continue;
        }

        // 3) Sentence period boundary followed by an imperative command ("Open Chrome. Switch to my coding workspace.")
        if (ch === ".") {
          const sentMatch = /^\.\s+(.+)$/.exec(rest);
          if (sentMatch && IMPERATIVE_RHS_RX.test(sentMatch[1].trim()) && text.slice(segStart, i).trim()) {
            pushClause(i, ".", "sequential");
            i += 2;
            while (i < text.length && /\s/.test(text[i])) i++;
            segStart = i;
            continue;
          }
        }

        // 4) Natural " and " / ", and " ONLY when RHS starts with a clear imperative verb
        const andMatch = /^(?:\s*,?\s+and\s+)(.+)$/i.exec(rest);
        if (andMatch && text.slice(segStart, i).trim()) {
          const rhs = andMatch[1].trim();
          if (IMPERATIVE_RHS_RX.test(rhs)) {
            const sepLen = rest.length - andMatch[1].length;
            pushClause(i, "and", "sequential");
            i += sepLen;
            segStart = i;
            continue;
          }
        }
      }
    }
    i++;
  }

  const tail = text.slice(segStart).trim().replace(/^[,;.\s]+$/, "");
  if (tail) {
    out.push({ text: tail, separator: null, relation: null });
  }
  return out;
}

/**
 * Upgrade 08: Inspect an individual clause for negation, hypotheticals, questions, cutoffs, or ambiguity.
 */
function inspectClauseSafety(rawClause, { classify = null, status = "final" } = {}) {
  const raw = String(rawClause || "").trim();
  const boundary = analyzeInstructionBoundary(raw, { status });
  const cleaned = raw.replace(LEADING_HESITATION_RX, "").replace(/[.]+$/, "").trim();

  if (!cleaned) {
    return { ok: false, blockedReason: "empty", clause: "", boundary, route: null };
  }
  if (boundary.clipped) {
    return { ok: false, blockedReason: "clipped", clause: cleaned, boundary, route: null };
  }
  if (boundary.unclosedQuote) {
    return { ok: false, blockedReason: "unclosed_quote", clause: cleaned, boundary, route: null };
  }
  const unquoted = stripQuotedSpans(cleaned);
  if (NEGATION_CLAUSE_RX.test(unquoted)) {
    return { ok: false, blockedReason: "negated", holdsForClarification: true, clause: cleaned, boundary, route: null };
  }
  if (QUESTION_OR_META_CLAUSE_RX.test(unquoted)) {
    return { ok: false, blockedReason: "question_or_meta", holdsForClarification: true, clause: cleaned, boundary, route: null };
  }
  if (HYPOTHETICAL_CLAUSE_RX.test(unquoted)) {
    return { ok: false, blockedReason: "hypothetical", holdsForClarification: true, clause: cleaned, boundary, route: null };
  }
  if (CONDITIONAL_CLAUSE_RX.test(unquoted)) {
    return { ok: false, blockedReason: "conditional", holdsForClarification: true, clause: cleaned, boundary, route: null };
  }
  if (ALTERNATIVE_CLAUSE_RX.test(unquoted)) {
    return { ok: false, blockedReason: "ambiguous_alternative", holdsForClarification: true, clause: cleaned, boundary, route: null };
  }
  if (boundary.trailingConnector || boundary.trailingHesitation || boundary.incompleteStub) {
    return { ok: false, blockedReason: "incomplete", clause: cleaned, boundary, route: null };
  }

  const correction = classifyCorrectionCommand(cleaned);
  const route = correction || (typeof classify === "function" ? classify(cleaned) : null);

  return {
    ok: true,
    blockedReason: null,
    clause: cleaned,
    normalizedKey: normalizeClauseKey(cleaned),
    boundary,
    route,
    deterministic: Boolean(route && route.lane && route.lane !== "L4"),
  };
}

/**
 * Upgrade 08: Decompose a potentially compound instruction into ordered/parallel clauses.
 * Preserves shell commands and atomic search intents ("Open YouTube and search for ...") intact.
 */
function decomposeCompoundInstruction(rawInput, { classify = null, status = "final" } = {}) {
  const raw = String(rawInput || "").trim();
  if (!raw) {
    return { clauses: [], isCompound: false, hasSequentialDependency: false };
  }

  // Never split explicit shell commands (`!...`, `shell ...`)
  if (/^(?:shell|ps|powershell|run\s+command|!)\b/i.test(raw)) {
    const check = inspectClauseSafety(raw, { classify, status });
    return {
      clauses: [
        {
          index: 0,
          raw,
          text: check.clause || raw,
          normalizedKey: normalizeClauseKey(raw),
          boundaryClosed: status === "final" && check.boundary.stable,
          relationToNext: null,
          safety: check,
          route: check.route,
        },
      ],
      isCompound: false,
      hasSequentialDependency: false,
    };
  }

  // Preserve single-intent compound search ("Open YouTube and look for lofi") if there is no ';' or 'then'
  const normForSearch = normalizeCustomerSpeech(raw);
  if (
    !/[;]|\b(?:then|and\s+also|after\s+that)\b/i.test(raw) &&
    normForSearch &&
    classifySearchIntent(normForSearch)
  ) {
    const check = inspectClauseSafety(raw, { classify, status });
    return {
      clauses: [
        {
          index: 0,
          raw,
          text: check.clause || raw,
          normalizedKey: normalizeClauseKey(check.clause || raw),
          boundaryClosed: status === "final" && check.boundary.stable,
          relationToNext: null,
          safety: check,
          route: check.route,
        },
      ],
      isCompound: false,
      hasSequentialDependency: false,
    };
  }

  const rawSegments = splitOutsideQuotes(raw);
  const clauses = rawSegments.map((seg, idx) => {
    const isLast = idx === rawSegments.length - 1;
    // A prefix clause followed by a separator AND at least one non-empty subsequent token has a closed boundary
    const boundaryClosed = !isLast ? true : status === "final";
    const effectiveStatus = boundaryClosed ? "final" : status;
    const safety = inspectClauseSafety(seg.text, { classify, status: effectiveStatus });
    return {
      index: idx,
      raw: seg.text,
      text: safety.clause || seg.text,
      normalizedKey: safety.normalizedKey || normalizeClauseKey(seg.text),
      boundaryClosed: Boolean(boundaryClosed && safety.boundary.stable),
      relationToNext: seg.relation,
      separator: seg.separator,
      safety,
      route: safety.route,
    };
  });

  // Also mark sequential dependency whenever an earlier clause changes focus/opens an app and a later clause types/clicks/acts on foreground
  let hasSequentialDependency = clauses.some((c) => c.relationToNext === "sequential");
  if (!hasSequentialDependency && clauses.length > 1) {
    const changesFocus = clauses.some(
      (c) =>
        c.route &&
        (c.route.kind === "open" ||
          c.route.kind === "focus_app" ||
          c.route.kind === "spatial_window" ||
          c.route.kind === "monitor_window_focus" ||
          c.route.kind === "monitor_window_move" ||
          c.route.kind === "browser_tabs_select")
    );
    const usesForeground = clauses.some(
      (c) =>
        c.route &&
        (c.route.kind === "type_text" ||
          c.route.kind === "chord" ||
          c.route.kind === "uia_click_named" ||
          c.route.kind === "uia_number" ||
          c.route.kind === "scroll")
    );
    if (changesFocus && usesForeground) {
      hasSequentialDependency = true;
    }
  }

  return {
    clauses,
    isCompound: clauses.length > 1,
    hasSequentialDependency,
  };
}

/**
 * Upgrade 09: Decide whether a closed prefix clause is safe for speculative early execution
 * during a `partial` instruction stream.
 * Never executes payments, submissions, deletes, closes, shell commands, secret relays, or typing early.
 */
function isEarlyExecutableClause(clauseObj) {
  if (!clauseObj || !clauseObj.boundaryClosed || !clauseObj.safety || !clauseObj.safety.ok) {
    return false;
  }
  const route = clauseObj.route;
  if (!route || !route.kind) return false;
  if (route.lane === "L3" || route.lane === "L4") return false;
  if (route.risky) return false;
  if (!EARLY_SAFE_KINDS.has(route.kind)) return false;

  if (route.kind === "spatial_window" && route.action !== "focus") {
    return false;
  }
  if (route.kind === "open" && route.videoIntent) {
    return false;
  }
  return true;
}

/**
 * Stateful Real-Time Instruction Stream Processor.
 * Manages partial->final streaming sessions, early prefix execution, live mid-stream
 * redirection, and Hook <-> MCP cross-source duplicate suppression.
 */
class InstructionStreamProcessor {
  constructor({ maxSessions = 48, crossDedupWindowMs = 5000, now = () => Date.now() } = {}) {
    this.maxSessions = maxSessions;
    this.crossDedupWindowMs = crossDedupWindowMs;
    this.now = now;
    this.requests = new Map(); // requestId -> state
    this.recentDispatches = []; // { normalizedKey, source, timestampMs, result, inFlightPromise }
    this._invalidationEpoch = 0;
  }

  _pruneRequests() {
    while (this.requests.size > this.maxSessions) {
      const oldest = this.requests.keys().next().value;
      if (oldest === undefined) break;
      this.requests.delete(oldest);
    }
    const cutoff = this.now() - Math.max(this.crossDedupWindowMs, 30_000);
    while (this.recentDispatches.length > 0 && this.recentDispatches[0].timestampMs < cutoff) {
      this.recentDispatches.shift();
    }
  }

  /**
   * Atomically reserve an in-flight dispatch from `source` (e.g. "antigravity_hook") BEFORE awaiting
   * execution so a concurrent follow-up MCP tool call coalesces onto the same in-flight execution.
   */
  reserveDispatch({ command, source = "bridge" } = {}) {
    const normalizedKey = normalizeClauseKey(command);
    if (!normalizedKey) return null;
    this._pruneRequests();
    const entry = {
      normalizedKey,
      source,
      timestampMs: this.now(),
      inFlight: true,
      promise: null,
      result: null,
      resolvePromise: null,
    };
    entry.promise = new Promise((resolve) => {
      entry.resolvePromise = resolve;
    });
    this.recentDispatches.push(entry);
    return {
      entry,
      complete: (result) => {
        entry.inFlight = false;
        entry.timestampMs = this.now();
        entry.result = result;
        if (entry.resolvePromise) entry.resolvePromise(result);
      },
    };
  }

  /**
   * Record a completed dispatch from `source` (e.g. "antigravity_hook") so a redundant follow-up
   * MCP tool call for the exact same deterministic command within the hook window does not double-run.
   */
  recordDispatch({ command, source = "bridge", result = null } = {}) {
    const normalizedKey = normalizeClauseKey(command);
    if (!normalizedKey) return;
    this._pruneRequests();
    this.recentDispatches.push({
      normalizedKey,
      source,
      timestampMs: this.now(),
      inFlight: false,
      promise: null,
      result,
    });
  }

  /**
   * Check if `antigravity_hook` is currently executing or just executed this exact command moments ago.
   */
  findRecentHookDispatch(command) {
    const normalizedKey = normalizeClauseKey(command);
    if (!normalizedKey) return null;
    const nowMs = this.now();
    for (let i = this.recentDispatches.length - 1; i >= 0; i--) {
      const entry = this.recentDispatches[i];
      if (!entry.inFlight && nowMs - entry.timestampMs > this.crossDedupWindowMs) break;
      if (entry.source === "antigravity_hook" && entry.normalizedKey === normalizedKey) {
        return entry;
      }
    }
    return null;
  }

  /**
   * Invalidate all active/pending request states (called on Escx2, stop, or live redirection).
   */
  invalidateAll(reason = "cancelled") {
    this._invalidationEpoch += 1;
    let invalidated = 0;
    for (const st of this.requests.values()) {
      if (!st.completed && !st.cancelled) {
        st.cancelled = true;
        st.cancelReason = reason;
        invalidated++;
      }
    }
    this.recentDispatches = [];
    return invalidated;
  }

  /**
   * Process a streaming `partial` or `final` instruction event.
   * Atomically reserves each logical clause BEFORE the first `await` so concurrent
   * partial/final revisions coalesce to exactly 1 dispatch, and rejects late revisions
   * after invalidation, stop, or completion.
   */
  async ingest(
    rawEvent,
    {
      classify,
      executeCommand,
      onCancelPending = null,
      onUndoReversible = null,
    } = {}
  ) {
    const event = normalizeInstructionEvent(rawEvent);
    this._pruneRequests();
    const capturedEpoch = this._invalidationEpoch;

    let state = this.requests.get(event.requestId);
    if (!state) {
      state = {
        sessionId: event.sessionId,
        requestId: event.requestId,
        source: event.source,
        lastRevision: 0,
        lastStatus: null,
        inFlightClauses: new Map(), // `${index}:${normalizedKey}` -> slot
        executedClauses: [], // { index, normalizedKey, command, result, early }
        cancelled: false,
        cancelReason: null,
        completed: false,
        createdAt: event.timestampMs,
      };
      this.requests.set(event.requestId, state);
    }

    // Immediately reject any late partial or final revision for a cancelled/invalidated or completed request!
    if (state.cancelled || state.completed) {
      return {
        ok: false,
        cancelled: Boolean(state.cancelled),
        completed: Boolean(state.completed),
        cancelReason: state.cancelReason || undefined,
        ignored: true,
        event,
        executed: [],
        skippedAlreadyExecuted: [],
        deferred: [],
        blocked: [],
      };
    }

    // Reject out-of-order stale revisions (or duplicate final revision)
    if (
      event.revision < state.lastRevision ||
      (event.revision === state.lastRevision && state.lastStatus === "final")
    ) {
      return {
        ok: false,
        staleRevision: true,
        ignored: true,
        event,
        executed: [],
        skippedAlreadyExecuted: [],
        deferred: [],
        blocked: [],
      };
    }
    state.lastRevision = event.revision;
    if (event.status === "final") {
      state.lastStatus = "final";
    } else if (!state.lastStatus) {
      state.lastStatus = "partial";
    }

    const isInvalidated = () =>
      Boolean(state.cancelled || this._invalidationEpoch !== capturedEpoch);

    const boundary = analyzeInstructionBoundary(event.rawText, {
      status: event.status,
      pauseMs: event.pauseMs,
    });

    // Check top-level live correction / redirection first
    const topCorrection = classifyCorrectionCommand(event.text);
    if (topCorrection && event.status === "final") {
      state.completed = true;
      if (topCorrection.kind === "correction_stop") {
        // Invalidate other pending streams as well
        for (const [id, st] of this.requests.entries()) {
          if (id !== event.requestId && !st.completed) {
            st.cancelled = true;
            st.cancelReason = "correction_stop";
          }
        }
        const cancelledInfo = typeof onCancelPending === "function" ? await onCancelPending(topCorrection) : { cancelledPending: 0 };
        return {
          ok: true,
          event,
          boundary,
          correction: topCorrection,
          ...cancelledInfo,
          executed: [],
          skippedAlreadyExecuted: [],
          deferred: [],
          blocked: [],
        };
      }
      if (topCorrection.kind === "correction_undo") {
        const undoRes = typeof onUndoReversible === "function" ? await onUndoReversible() : { ok: false, error: "undo_unavailable" };
        return {
          ...undoRes,
          event,
          boundary,
          correction: topCorrection,
          executed: [],
          skippedAlreadyExecuted: [],
          deferred: [],
          blocked: [],
        };
      }
      if (topCorrection.kind === "correction_replace") {
        for (const [id, st] of this.requests.entries()) {
          if (id !== event.requestId && !st.completed) {
            st.cancelled = true;
            st.cancelReason = "correction_replace";
          }
        }
        const cancelledInfo = typeof onCancelPending === "function" ? await onCancelPending(topCorrection) : { cancelledPending: 0 };
        if (isInvalidated()) {
          return { ok: false, cancelled: true, ignored: true, event, executed: [], skippedAlreadyExecuted: [], deferred: [], blocked: [] };
        }
        let undoneEarly = null;
        if (state.executedClauses.length > 0 && typeof onUndoReversible === "function") {
          undoneEarly = await onUndoReversible({ onlyIfRecentMs: 10_000 }).catch(() => null);
        }
        if (isInvalidated()) {
          return { ok: false, cancelled: true, ignored: true, event, executed: [], skippedAlreadyExecuted: [], deferred: [], blocked: [] };
        }
        // Validate replacement clause safety before executing!
        const repSafety = inspectClauseSafety(topCorrection.replacementCommand, { classify, status: "final" });
        if (!repSafety.ok) {
          return {
            ok: false,
            event,
            boundary,
            correction: topCorrection,
            ...cancelledInfo,
            executed: [],
            skippedAlreadyExecuted: [],
            deferred: [],
            blocked: [{ index: 0, command: topCorrection.replacementCommand, reason: repSafety.blockedReason }],
            reply: `Held replacement for clarification (${repSafety.blockedReason}).`,
          };
        }
        const repRes =
          typeof executeCommand === "function"
            ? await executeCommand(topCorrection.replacementCommand, { fromStream: true, event })
            : { ok: false, error: "executor_unavailable" };
        return {
          ok: Boolean(repRes && repRes.ok),
          event,
          boundary,
          correction: topCorrection,
          ...cancelledInfo,
          undoneEarly,
          executed: [{ command: topCorrection.replacementCommand, result: repRes, redirected: true }],
          skippedAlreadyExecuted: [],
          deferred: [],
          blocked: [],
          reply: repRes && repRes.reply ? repRes.reply : "Redirected command.",
        };
      }
    }

    const decomposed = decomposeCompoundInstruction(event.rawText, {
      classify,
      status: event.status,
    });

    const executed = [];
    const skippedAlreadyExecuted = [];
    const deferred = [];
    const blocked = [];

    // Detect mid-stream prefix revision against already-reserved or executed clauses
    const reservedEntries = Array.from(state.inFlightClauses.values());
    for (const prev of reservedEntries) {
      const cur = decomposed.clauses[prev.index];
      if (cur && cur.normalizedKey && cur.normalizedKey !== prev.normalizedKey) {
        if (typeof onCancelPending === "function") {
          await onCancelPending({ kind: "prefix_revised", previous: prev.command, next: cur.text });
        }
      }
    }

    const dispatchSlotAtomically = async (clause, { early }) => {
      const slotKey = `${clause.index}:${clause.normalizedKey}`;
      // Synchronous pre-await check & reservation: guarantees at most ONE dispatch across overlapping partial/final calls!
      const existing = state.inFlightClauses.get(slotKey);
      if (existing) {
        const prevRes = existing.settled ? existing.result : await existing.promise;
        skippedAlreadyExecuted.push({
          index: clause.index,
          command: clause.text,
          coalescedInFlight: !existing.settled,
          previousResult: prevRes,
        });
        return { coalesced: true, result: prevRes };
      }

      const slot = {
        index: clause.index,
        normalizedKey: clause.normalizedKey,
        command: clause.text,
        early,
        settled: false,
        result: null,
        promise: null,
      };
      // Reserve synchronously BEFORE invoking async executeCommand!
      state.inFlightClauses.set(slotKey, slot);
      slot.promise = (async () => {
        if (isInvalidated()) {
          return { ok: false, cancelled: true, error: "cancelled" };
        }
        if (typeof executeCommand !== "function") {
          return { ok: true, simulated: true };
        }
        return executeCommand(clause.text, {
          fromStream: true,
          early,
          sequentialChain: decomposed.hasSequentialDependency,
          clauseIndex: clause.index,
          event,
        });
      })();

      const res = await slot.promise;
      slot.settled = true;
      slot.result = res;

      if (!state.executedClauses.some((e) => e.index === clause.index && e.normalizedKey === clause.normalizedKey)) {
        state.executedClauses.push({
          index: clause.index,
          normalizedKey: clause.normalizedKey,
          command: clause.text,
          early,
          result: res,
        });
      }
      if (!isInvalidated() || !(res && res.cancelled)) {
        executed.push({
          index: clause.index,
          normalizedKey: clause.normalizedKey,
          command: clause.text,
          early,
          result: res,
        });
      }
      return { coalesced: false, result: res };
    };

    for (const clause of decomposed.clauses) {
      if (isInvalidated()) {
        deferred.push({ index: clause.index, command: clause.text, reason: "request_cancelled" });
        continue;
      }

      const slotKey = `${clause.index}:${clause.normalizedKey}`;
      if (state.inFlightClauses.has(slotKey)) {
        const existing = state.inFlightClauses.get(slotKey);
        const prevRes = existing.settled ? existing.result : await existing.promise;
        skippedAlreadyExecuted.push({
          index: clause.index,
          command: clause.text,
          coalescedInFlight: !existing.settled,
          previousResult: prevRes,
        });
        continue;
      }

      if (!clause.safety.ok) {
        if (
          event.status === "partial" &&
          (clause.safety.blockedReason === "incomplete" ||
            clause.safety.blockedReason === "clipped" ||
            clause.safety.blockedReason === "unclosed_quote")
        ) {
          deferred.push({ index: clause.index, command: clause.raw, reason: clause.safety.blockedReason });
        } else {
          blocked.push({
            index: clause.index,
            command: clause.raw,
            reason: clause.safety.blockedReason,
            holdsForClarification: Boolean(clause.safety.holdsForClarification),
          });
        }
        // If an earlier clause in a compound request is ambiguous/negated/conditional, do not blindly run dependent later clauses!
        if (decomposed.hasSequentialDependency && clause.safety.holdsForClarification) {
          for (let rem = clause.index + 1; rem < decomposed.clauses.length; rem++) {
            blocked.push({
              index: rem,
              command: decomposed.clauses[rem].raw,
              reason: "prerequisite_held_for_clarification",
              holdsForClarification: true,
            });
          }
          break;
        }
        continue;
      }

      if (event.status === "partial") {
        // Only closed, low-risk prefix clauses execute early during partial speech/typing.
        const isClosedPrefix = clause.index < decomposed.clauses.length - 1 && clause.boundaryClosed;
        if (isClosedPrefix && isEarlyExecutableClause(clause) && !isInvalidated()) {
          await dispatchSlotAtomically(clause, { early: true });
        } else {
          deferred.push({
            index: clause.index,
            command: clause.text,
            reason: isClosedPrefix ? "held_until_final_for_safety" : "awaiting_clause_boundary",
          });
        }
        continue;
      }

      // status === "final": execute remaining safe clauses in order
      if (isInvalidated()) {
        deferred.push({ index: clause.index, command: clause.text, reason: "request_cancelled" });
        continue;
      }

      const { result: res } = await dispatchSlotAtomically(clause, { early: false });

      if (isInvalidated()) {
        break;
      }

      // If a sequential prerequisite failed (e.g. "Open NonExistentApp and type hello"), do NOT type into the wrong window!
      if (decomposed.hasSequentialDependency && (!res || !res.ok)) {
        for (let rem = clause.index + 1; rem < decomposed.clauses.length; rem++) {
          blocked.push({
            index: rem,
            command: decomposed.clauses[rem].text,
            reason: "prerequisite_failed",
          });
        }
        break;
      }
    }

    if (event.status === "final" && !state.cancelled) {
      state.completed = true;
    }

    const allOk =
      !isInvalidated() &&
      blocked.length === 0 &&
      executed.every((e) => e.result && e.result.ok) &&
      (event.status === "partial" || executed.length > 0 || skippedAlreadyExecuted.length > 0);

    return {
      ok: Boolean(allOk),
      cancelled: isInvalidated() || undefined,
      event,
      boundary,
      isCompound: decomposed.isCompound,
      hasSequentialDependency: decomposed.hasSequentialDependency,
      executed,
      skippedAlreadyExecuted,
      deferred,
      blocked,
      reply:
        executed.map((e) => (e.result && e.result.reply) || e.command).filter(Boolean).join(" -> ") ||
        (skippedAlreadyExecuted.length ? "Completed from early execution." : blocked[0] ? `Held (${blocked[0].reason}).` : "Buffered partial input."),
    };
  }
}

module.exports = {
  HOST_INPUT_CAPABILITIES,
  normalizeInstructionEvent,
  analyzeInstructionBoundary,
  classifyCorrectionCommand,
  inspectClauseSafety,
  decomposeCompoundInstruction,
  isEarlyExecutableClause,
  InstructionStreamProcessor,
  normalizeClauseKey,
};
