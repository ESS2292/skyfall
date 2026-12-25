"use strict";

/**
 * 5-Lane Hybrid Intelligent Command Router.
 *  - Lane 0: Instant Local Commands & Saved Workflows (~1-15ms, $0)
 *  - Lane 1: Fuzzy Native Windows UIA Zero-Mouse Activation (~15-40ms, $0)
 *  - Lane 2: Live Auto Browser CDP DOM Execution (~15-35ms, $0)
 *  - Lane 3: Confirmed Local Shell Turbo Lane (hard-gated + isolated Approval Card)
 *  - Lane 4: Escalate to Streaming Multi-Model Vision Brain (WebSocket)
 */

const {
  KNOWN_SITES,
  isLikelyDomainTarget,
  normalizeCustomerSpeech,
  cleanTargetPhrase,
  classifySearchIntent,
} = require("./customer-intents");
const { classifyPowerUpCommand } = require("./power-up-intents");
const { classifyCorrectionCommand } = require("./instruction-stream");

const RISKY_BUTTON_RX = /\b(send|post|publish|tweet|delete|remove|trash|erase|pay|buy|purchase|checkout|order|confirm|submit|transfer|approve|sign out|log out|uninstall|format|wipe|overwrite)\b/i;

const NUMBER_WORDS = {
  one: 1, first: 1, "1st": 1,
  two: 2, second: 2, "2nd": 2,
  three: 3, third: 3, "3rd": 3,
  four: 4, fourth: 4, "4th": 4,
  five: 5, fifth: 5, "5th": 5,
  six: 6, sixth: 6, "6th": 6,
  seven: 7, seventh: 7, "7th": 7,
  eight: 8, eighth: 8, "8th": 8,
  nine: 9, ninth: 9, "9th": 9,
  ten: 10, tenth: 10, "10th": 10,
  eleven: 11, eleventh: 11, "11th": 11,
  twelve: 12, twelfth: 12, "12th": 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
};

function parseTabNumber(raw) {
  const clean = String(raw || "").trim().toLowerCase().replace(/^#/, "");
  if (!clean) return null;
  if (/^\d+$/.test(clean)) {
    const n = Number(clean);
    return n >= 1 && n <= 200 ? n : null;
  }
  const ord = /^(\d+)(?:st|nd|rd|th)$/.exec(clean);
  if (ord) {
    const n = Number(ord[1]);
    return n >= 1 && n <= 200 ? n : null;
  }
  return Object.prototype.hasOwnProperty.call(NUMBER_WORDS, clean) ? NUMBER_WORDS[clean] : null;
}

function normalizeBrowserName(raw) {
  const b = String(raw || "").trim().toLowerCase();
  if (!b) return "";
  if (b === "chrome" || b === "google chrome") return "chrome";
  if (b === "edge" || b === "msedge" || b === "microsoft edge") return "msedge";
  if (b === "brave" || b === "brave browser") return "brave";
  return "";
}

function stripTrailingBrowser(text) {
  const m = /^(.+?)\s+(?:in|on)\s+(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave)\s*$/i.exec(text);
  if (m) {
    return { text: m[1].trim(), browser: normalizeBrowserName(m[2]) };
  }
  return { text: text.trim(), browser: "" };
}

function classifyBrowserTabCommand(rawText) {
  const trimmed = String(rawText || "").trim().replace(/[.?!]+$/, "").trim();
  if (!trimmed || !/\btabs?\b/i.test(trimmed)) return null;

  const { text, browser: trailingBrowser } = stripTrailingBrowser(trimmed);

  // 1b) Close duplicate browser tabs (instant zero-token companion extension / L2)
  if (/^close\s+(?:all\s+)?duplicate\s+tabs?$/i.test(text)) {
    return { lane: "L2", kind: "ext_close_duplicates" };
  }

  // 1c) Group browser tabs ("group youtube tabs", "group all github tabs")
  const groupMatch = /^group\s+(?:all\s+|my\s+|the\s+)?(.+?)\s+tabs?$/i.exec(text);
  if (groupMatch && groupMatch[1].trim()) {
    return { lane: "L2", kind: "ext_group_tabs", query: groupMatch[1].trim() };
  }

  // 1d) Mute / unmute browser tab ("mute tab", "unmute youtube tab")
  const muteTabMatch = /^(mute|unmute)\s+(?:the\s+|this\s+|current\s+|active\s+)?(?:(.+?)\s+)?tab$/i.exec(text);
  if (muteTabMatch) {
    return {
      lane: "L2",
      kind: "ext_mute_tab",
      muted: muteTabMatch[1].toLowerCase() === "mute",
      query: (muteTabMatch[2] || "").trim(),
    };
  }

  // 1) List browser tabs
  const listMatch = /^(?:list|show|get|what|which)\s+(?:all\s+|my\s+|open\s+|the\s+)*(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs(?:\s+are\s+open)?$/i.exec(text);
  if (listMatch) {
    const browser = normalizeBrowserName(listMatch[1]) || trailingBrowser;
    const out = { lane: "L0", kind: "browser_tabs_list" };
    if (browser) out.browser = browser;
    return out;
  }

  // 2) Close all tabs except first N / Keep only first N tabs
  const keepMatch =
    /^(?:close\s+(?:all|every|the)?\s*(?:other\s+)?(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs?\s+(?:except|other\s+than|besides|but)\s+(?:the\s+)?(?:first|top|leftmost)\s+([a-z0-9#]+)(?:\s+tabs?)?|keep\s+(?:only\s+)?(?:the\s+)?(?:first|top|leftmost)\s+([a-z0-9#]+)\s+(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs?)$/i.exec(text);
  if (keepMatch) {
    const numTok = keepMatch[2] || keepMatch[3];
    const keepFirst = parseTabNumber(numTok);
    if (keepFirst !== null) {
      const browser = normalizeBrowserName(keepMatch[1] || keepMatch[4]) || trailingBrowser;
      const out = { lane: "L0", kind: "browser_tabs_close", keepFirst };
      if (browser) out.browser = browser;
      return out;
    }
  }

  // 3) Close active / current tab
  const closeActiveMatch = /^close\s+(?:(?:this|the|my)\s+)?(?:(?:current|active)\s+)?(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tab$/i.exec(text);
  if (closeActiveMatch) {
    const browser = normalizeBrowserName(closeActiveMatch[1]) || trailingBrowser;
    const out = { lane: "L0", kind: "browser_tabs_close", activeOnly: true };
    if (browser) out.browser = browser;
    return out;
  }

  // 4) Close tab(s) by explicit index or ordinal ("close tab 2", "close the second tab", "close tabs 2 and 4")
  const closeMultiIdx = /^close\s+(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs\s+([\d#,\s]+(?:and\s+[\d#]+)?)$/i.exec(text);
  if (closeMultiIdx) {
    const parts = closeMultiIdx[2].split(/(?:,|\band\b|\s)+/i).map(parseTabNumber).filter((n) => n !== null);
    if (parts.length) {
      const browser = normalizeBrowserName(closeMultiIdx[1]) || trailingBrowser;
      const out = { lane: "L0", kind: "browser_tabs_close", indices: [...new Set(parts)] };
      if (browser) out.browser = browser;
      return out;
    }
  }

  const closeByNum =
    /^close\s+(?:the\s+)?(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?(?:tab\s+#?([a-z0-9]+)|([a-z0-9]+)\s+(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tab)$/i.exec(text);
  if (closeByNum) {
    const idx = parseTabNumber(closeByNum[2] || closeByNum[3]);
    if (idx !== null) {
      const browser = normalizeBrowserName(closeByNum[1] || closeByNum[4]) || trailingBrowser;
      const out = { lane: "L0", kind: "browser_tabs_close", index: idx };
      if (browser) out.browser = browser;
      return out;
    }
  }

  // 5) Close tabs matching query ("close all instagram tabs", "close the gmail tab")
  const closeQuery = /^close\s+(?:all\s+|every\s+|the\s+|my\s+)?(.+?)\s+tabs?$/i.exec(text);
  if (closeQuery) {
    let q = closeQuery[1].trim();
    const browserPrefix = /^(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave)\s+(.+)$/i.exec(q);
    let browser = trailingBrowser;
    if (browserPrefix) {
      browser = normalizeBrowserName(browserPrefix[1]) || browser;
      q = browserPrefix[2].trim();
    }
    q = q.replace(/^(?:the|my|all|every)\s+/i, "").trim();
    if (q && !/^(?:this|current|active|browser|open)$/i.test(q)) {
      const out = { lane: "L0", kind: "browser_tabs_close", query: q };
      if (browser) out.browser = browser;
      return out;
    }
  }

  // 6) Select / switch to tab by index or ordinal ("switch to tab 2", "go to the third tab")
  const selectByNum =
    /^(?:switch\s+to|go\s+to|select|focus|activate|open|show)\s+(?:the\s+)?(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?(?:tab\s+#?([a-z0-9]+)|([a-z0-9]+)\s+(?:(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tab)$/i.exec(text);
  if (selectByNum) {
    const idx = parseTabNumber(selectByNum[2] || selectByNum[3]);
    if (idx !== null) {
      const browser = normalizeBrowserName(selectByNum[1] || selectByNum[4]) || trailingBrowser;
      const out = { lane: "L0", kind: "browser_tabs_select", index: idx };
      if (browser) out.browser = browser;
      return out;
    }
  }

  // 7) Select / switch to tab by query ("switch to the gmail tab", "go to youtube tab", "switch to tab gmail")
  const selectByQuery =
    /^(?:switch\s+to|go\s+to|select|focus|activate)\s+(?:the\s+)?(?:tab\s+(.+)|(.+?)\s+tab)$/i.exec(text);
  if (selectByQuery) {
    let q = (selectByQuery[1] || selectByQuery[2] || "").trim();
    let browser = trailingBrowser;
    const browserPrefix = /^(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave)\s+(.+)$/i.exec(q);
    if (browserPrefix) {
      browser = normalizeBrowserName(browserPrefix[1]) || browser;
      q = browserPrefix[2].trim();
    }
    q = q.replace(/^(?:the|my)\s+/i, "").trim();
    if (q && !/^(?:next|prev|previous|new|first|last)$/i.test(q)) {
      const out = { lane: "L0", kind: "browser_tabs_select", query: q };
      if (browser) out.browser = browser;
      return out;
    }
  }

  return null;
}

function classifyFollowUpCommand(rawText) {
  const trimmed = String(rawText || "").trim().replace(/[.?!]+$/, "").trim();
  if (!trimmed) return null;

  if (/^(?:(?:no,?\s+)?(?:try\s+|pick\s+|click\s+|use\s+)?(?:the\s+)?other\s+one|(?:try\s+|pick\s+|click\s+)?(?:the\s+)?next\s+(?:one|match|result))$/i.test(trimmed)) {
    return { lane: "L0", kind: "followup_other" };
  }

  if (/^(?:do\s+that\s+again|repeat\s+(?:that|last(?:\s+command)?)|run\s+that\s+again)$/i.test(trimmed)) {
    return { lane: "L0", kind: "followup_repeat" };
  }

  if (/^(?:(?:list|show)\s+)?(?:recent\s+(?:tasks|commands|memory)|what\s+did\s+i\s+just\s+do)$/i.test(trimmed)) {
    return { lane: "L0", kind: "followup_list" };
  }

  const checkMatch = /^(?:is\s+(?:it|that|the\s+(.+?))\s+(?:done|finished|ready|complete)|check\s+on\s+(?:that|the\s+(.+)|(.+))|how\s+is\s+(?:that|(.+))\s+going|status\s+of\s+(?:that|(.+)))$/i.exec(trimmed);
  if (checkMatch) {
    const q = (checkMatch[1] || checkMatch[2] || checkMatch[3] || checkMatch[4] || checkMatch[5] || "").trim();
    const out = { lane: "L0", kind: "followup_check" };
    if (q && !/^(?:it|that|this)$/i.test(q)) out.query = q;
    return out;
  }

  const retMatch = /^(?:(?:go|switch|jump)\s+back\s+to|return\s+to|back\s+to)\s+(that|the\s+last\s+(?:app|window|task)|last\s+(?:app|window|task)|.+)$/i.exec(trimmed);
  if (retMatch) {
    const rawTarget = retMatch[1].trim();
    const isGeneric = /^(?:that|the\s+last\s+(?:app|window|task)|last\s+(?:app|window|task))$/i.test(rawTarget);
    const out = { lane: "L0", kind: "followup_return" };
    if (!isGeneric) out.query = rawTarget;
    return out;
  }

  return null;
}

function classifySpatialWindowCommand(rawText) {
  const trimmed = String(rawText || "").trim().replace(/[.?!]+$/, "").trim();
  if (!trimmed) return null;

  const parseAction = (verb) => {
    const v = String(verb || "").toLowerCase();
    if (v === "close" || v === "quit") return "close";
    if (v === "minimize") return "minimize";
    if (v === "maximize") return "maximize";
    if (v === "restore" || v === "unminimize") return "restore";
    return "focus";
  };

  // Multi-monitor move: "move Chrome to monitor 2", "move this window to the right monitor", "send VS Code to the next display"
  const monMove =
    /^(?:move|send|put)\s+(?:the\s+)?(.+?)\s+(?:to|onto|on)\s+(?:the\s+|my\s+)?((?:primary|main|left|leftmost|right|rightmost|middle|center|portrait|vertical|next|other|first|second|third|fourth)\s+(?:monitor|display|screen)|(?:monitor|display|screen)\s+#?\d+)$/i.exec(
      trimmed
    );
  if (monMove) {
    return {
      lane: "L0",
      kind: "monitor_window_move",
      windowQuery: monMove[1].trim(),
      monitorQuery: monMove[2].trim(),
    };
  }

  // Multi-monitor focus: "switch to the window on monitor 2", "focus the app on the portrait display"
  const monFocus =
    /^(?:switch\s+to|go\s+to|focus|activate)\s+(?:the\s+)?(?:app|window)\s+on\s+(?:the\s+|my\s+)?((?:primary|main|left|leftmost|right|rightmost|middle|center|portrait|vertical|first|second|third|fourth)\s+(?:monitor|display|screen)|(?:monitor|display|screen)\s+#?\d+)$/i.exec(
      trimmed
    );
  if (monFocus) {
    return {
      lane: "L0",
      kind: "monitor_window_focus",
      monitorQuery: monFocus[1].trim(),
    };
  }

  // Relative to a named anchor: "close the app above Chrome", "switch to the window left of Code"
  const anchored = /^(switch\s+to|go\s+to|focus|bring\s+up|activate|close|quit|minimize|maximize|restore|unminimize)\s+(?:the\s+)?(?:app|window)\s+(above|over|below|under|underneath|beneath|to\s+the\s+left\s+of|left\s+of|to\s+the\s+right\s+of|right\s+of|beside|next\s+to)\s+(.+)$/i.exec(trimmed);
  if (anchored) {
    return {
      lane: "L0",
      kind: "spatial_window",
      action: parseAction(anchored[1]),
      direction: anchored[2].toLowerCase().replace(/\s+/g, " "),
      anchorQuery: anchored[3].trim(),
    };
  }

  // Relative/edge without named anchor: "switch to the window on the left", "close the leftmost window", "focus the right app"
  const edge = /^(switch\s+to|go\s+to|focus|bring\s+up|activate|close|quit|minimize|maximize|restore|unminimize)\s+(?:the\s+)?(?:(leftmost|rightmost|topmost|bottommost|left|right|top|bottom)\s+(?:app|window)|(?:app|window)\s+(?:on\s+the\s+|to\s+the\s+)?(left|right|top|bottom|leftmost|rightmost))$/i.exec(trimmed);
  if (edge) {
    return {
      lane: "L0",
      kind: "spatial_window",
      action: parseAction(edge[1]),
      direction: (edge[2] || edge[3] || "").toLowerCase(),
      anchorQuery: "",
    };
  }

  return null;
}

function classifyCursorPointCommand(rawText) {
  const trimmed = String(rawText || "").trim().replace(/[.?!]+$/, "").trim();
  if (!trimmed) return null;

  // "type hello here" or `type "hello world" here`
  const typeHere = /^type\s+(?:"([^"]+)"|'([^']+)'|(.+?))\s+here$/i.exec(trimmed);
  if (typeHere) {
    const val = (typeHere[1] ?? typeHere[2] ?? typeHere[3] ?? "").trim();
    if (val) return { lane: "L1", kind: "cursor_point", action: "type", text: val };
  }

  if (
    /^(?:click|press|tap|activate|open|play|launch|select)\s+(?:on\s+)?(?:this|here|that\s+one|under\s+(?:the\s+|my\s+)?(?:cursor|mouse|pointer))$/i.test(trimmed) ||
    /^(?:open|play|click|tap|select)\s+this\s+(?:video|link|item|card|post|button|result|article|image|song|track|tab|file)$/i.test(trimmed) ||
    /^(?:open|play|click|press|tap|select|activate)\s+(?:the\s+.+?\s+|what(?:ever)?\s+)(?:that\s+|which\s+)?(?:(?:my|the)\s+(?:cursor|mouse|pointer)\s+is\s+(?:on|over|at|hovering(?:\s+over|\s+on)?|pointing(?:\s+at|\s+to)?)|i(?:'m|\s+am)\s+(?:pointing|hovering)\s+(?:at|over|on|to))$/i.test(trimmed)
  ) {
    return { lane: "L1", kind: "cursor_point", action: "press" };
  }
  if (/^(?:focus|select)\s+(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$/i.test(trimmed)) {
    return { lane: "L1", kind: "cursor_point", action: "focus" };
  }
  if (/^(?:read|inspect|describe)\s+(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$|^what(?:'s|\s+is)\s+(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$/i.test(trimmed)) {
    return { lane: "L1", kind: "cursor_point", action: "read" };
  }
  if (/^(?:point|highlight|show)\s+(?:at\s+)?(?:this|here)$/i.test(trimmed)) {
    return { lane: "L1", kind: "cursor_point", action: "highlight" };
  }

  return null;
}

function isRiskyControlName(name) {
  return RISKY_BUTTON_RX.test(String(name || ""));
}

/**
 * Try to match deterministic Lane 0 / Lane 1 / Lane 2 / Lane 3 intents without any LLM call.
 * Returns null if the request should escalate to Lane 4 (streaming Vision Brain).
 */
function classifyCommand(rawInput) {
  const raw = String(rawInput || "").trim();
  if (!raw) return null;

  // Lane 3: Explicit Shell Turbo (`shell ...` or `!...`) — check before speech normalization so commands stay verbatim.
  const rawShellMatch = /^(?:shell|ps|powershell|run\s+command)\s+(.+)$/i.exec(raw) || /^!\s*(.+)$/.exec(raw);
  if (rawShellMatch) {
    return { lane: "L3", kind: "shell", command: rawShellMatch[1].trim() };
  }

  // Live Corrections & Redirection ("Actually, open Edge instead", "No, click the other button", "Wait, stop typing", "Undo that")
  const correctionRoute = classifyCorrectionCommand(raw);
  if (correctionRoute) return correctionRoute;

  const text = normalizeCustomerSpeech(raw);
  if (!text) return null;
  const low = text.toLowerCase();

  // Interactive Showcase Demo (visual Guide + Cursor + Spotlight demonstration)
  if (/^(?:run\s+)?(?:skyfall\s+)?demo$/i.test(text)) {
    return { lane: "L0", kind: "showcase_demo" };
  }

  // Power-ups: Turbo Decision, YOLO/Safety Mode, folder cleaner, coach controls, clean reader, phone mirroring
  const powerUpRoute = classifyPowerUpCommand(text);
  if (powerUpRoute) return powerUpRoute;

  // 8-Step Short-Term Follow-Up Memory ("go back to that", "no, the other one", "is it done?", "repeat that")
  const followUpRoute = classifyFollowUpCommand(text);
  if (followUpRoute) return followUpRoute;

  // Instant local mouse clicks at the user's current pointer ("left click", "right click", "double click")
  if (/^(?:left[\s-]+click)(?:\s+(?:on\s+)?(?:this|here|under\s+(?:the\s+|my\s+)?cursor))?$/i.test(text)) {
    return { lane: "L0", kind: "mouse_local", button: "left", count: 1, label: "Left-clicked" };
  }
  if (/^(?:right[\s-]+click)(?:\s+(?:on\s+)?(?:this|here|under\s+(?:the\s+|my\s+)?cursor))?$/i.test(text)) {
    return { lane: "L0", kind: "mouse_local", button: "right", count: 1, label: "Right-clicked" };
  }
  if (/^(?:double[\s-]+click)(?:\s+(?:on\s+)?(?:this|here|under\s+(?:the\s+|my\s+)?cursor))?$/i.test(text)) {
    return { lane: "L0", kind: "mouse_local", button: "left", count: 2, label: "Double-clicked" };
  }
  if (/^(?:middle[\s-]+click)(?:\s+(?:on\s+)?(?:this|here|under\s+(?:the\s+|my\s+)?cursor))?$/i.test(text)) {
    return { lane: "L0", kind: "mouse_local", button: "middle", count: 1, label: "Middle-clicked" };
  }

  // Cursor-Context Pointing ("click this", "read this", "what is this", "focus here", 'type "hi" here')
  const cursorRoute = classifyCursorPointCommand(text);
  if (cursorRoute) return cursorRoute;

  // Spatial Window Targeting ("close the app above Chrome", "switch to the window on the left")
  const spatialRoute = classifySpatialWindowCommand(text);
  if (spatialRoute) return spatialRoute;

  // Number overlay toggles
  if (/^(?:show\s+numbers|numbers|badges)$/i.test(text)) {
    return { lane: "L0", kind: "show_numbers" };
  }
  if (/^(?:hide\s+numbers|clear\s+numbers|clear\s+drawings|clear)$/i.test(text)) {
    return { lane: "L0", kind: "clear_overlay" };
  }

  // Direct #N element click/press/focus
  const numMatch = /^(click|press|focus)\s+#?(\d+)$/i.exec(text);
  if (numMatch) {
    return { lane: "L1", kind: "uia_number", action: numMatch[1].toLowerCase() === "focus" ? "focus" : "press", n: Number(numMatch[2]) };
  }

  // Lane 2: Explicit Browser Companion / CDP commands (`dom tabs|inspect|read|goto|click|fill` + natural page read)
  if (/^dom\s+tabs$/i.test(text)) return { lane: "L2", kind: "cdp_tabs" };
  if (/^dom\s+inspect$/i.test(text)) return { lane: "L2", kind: "cdp_inspect" };
  if (/^(?:dom\s+read|read\s+(?:this\s+|the\s+)?(?:page|tab|article))$/i.test(text)) return { lane: "L2", kind: "cdp_read" };
  const domGoto = /^dom\s+(?:goto|open|navigate)\s+(\S+)$/i.exec(text);
  if (domGoto) {
    const raw = domGoto[1];
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    return { lane: "L2", kind: "cdp_act", action: "goto", url };
  }
  const domClickId = /^dom\s+(click|focus)\s+@?(\d+)$/i.exec(text);
  if (domClickId) {
    return { lane: "L2", kind: "cdp_act", action: domClickId[1].toLowerCase(), id: Number(domClickId[2]) };
  }
  const domClickLabel = /^dom\s+(click|focus)\s+(.+)$/i.exec(text);
  if (domClickLabel) {
    return { lane: "L2", kind: "cdp_act", action: domClickLabel[1].toLowerCase(), query: domClickLabel[2].replace(/^"|"$/g, "") };
  }
  const domFillId = /^dom\s+fill\s+@?(\d+)\s+(.+)$/i.exec(text);
  if (domFillId) {
    return { lane: "L2", kind: "cdp_act", action: "fill", id: Number(domFillId[1]), text: domFillId[2].replace(/^"|"$/g, "") };
  }
  const domFillLabel = /^dom\s+fill\s+"([^"]+)"\s+(.+)$/i.exec(text);
  if (domFillLabel) {
    return { lane: "L2", kind: "cdp_act", action: "fill", query: domFillLabel[1], text: domFillLabel[2].replace(/^"|"$/g, "") };
  }

  // Lane 0: Incremental Text Composition, Dictation & Field Editing (Upgrade 18)
  const dictateMatch = /^dictate\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i.exec(text);
  if (dictateMatch) {
    const val = (dictateMatch[1] ?? dictateMatch[2] ?? dictateMatch[3] ?? "").trim();
    if (val) return { lane: "L0", kind: "compose_text", mode: "literal_dictation", text: val };
  }
  if (/^(?:clear\s+(?:this\s+|the\s+)?(?:field|input|text\s*box|box))$/i.test(text)) {
    return { lane: "L0", kind: "compose_text", mode: "edit_replace", clearFirst: true, replaceWith: "" };
  }
  const replaceTextMatch = /^replace\s+(?:"([^"]+)"|'([^']+)')\s+with\s+(?:"([^"]*)"|'([^']*)')$/i.exec(text);
  if (replaceTextMatch) {
    const findText = replaceTextMatch[1] ?? replaceTextMatch[2] ?? "";
    const replaceWith = replaceTextMatch[3] ?? replaceTextMatch[4] ?? "";
    if (findText) {
      return { lane: "L0", kind: "compose_text", mode: "edit_replace", findText, replaceWith };
    }
  }

  // Lane 0: Bounded Key Hold & Release (Upgrade 17)
  const holdMatch = /^hold\s+(?:down\s+)?(?:the\s+)?(shift|ctrl|control|alt|space|[a-z0-9]|f[1-9]|f1[0-9]|f2[0-4])(?:\s+key)?$/i.exec(text);
  if (holdMatch) {
    return { lane: "L0", kind: "key_hold", key: holdMatch[1].toLowerCase() };
  }
  if (/^release\s+(?:all(?:\s+(?:keys?|inputs?|buttons?))?|keys?|inputs?|mouse(?:\s+button)?)$/i.test(text)) {
    return { lane: "L0", kind: "key_release", key: "all" };
  }
  const releaseKeyMatch = /^release\s+(?:the\s+)?(shift|ctrl|control|alt|space|[a-z0-9]|f[1-9]|f1[0-9]|f2[0-4])(?:\s+key)?$/i.exec(text);
  if (releaseKeyMatch) {
    return { lane: "L0", kind: "key_release", key: releaseKeyMatch[1].toLowerCase() };
  }

  // Lane 0: Instant direct typing (`type hello`, `type "chrome://extensions"`) and key chords (`press enter`, `press ctrl+l`)
  const typeMatch = /^type\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i.exec(text);
  if (typeMatch) {
    const val = (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? "").trim();
    if (val) return { lane: "L0", kind: "type_text", text: val };
  }
  const keyPressMatch =
    /^(?:press|hit|send\s+key)\s+((?:(?:ctrl|control|alt|shift|win|cmd)\+)*?(?:enter|return|esc|escape|tab|space|backspace|delete|del|insert|up|down|left|right|home|end|pageup|pagedown|printscreen|prtsc|apps|contextmenu|numpad[0-9]|multiply|add|subtract|decimal|divide|f[1-9]|f1[0-9]|f2[0-4]|[a-z0-9]))$/i.exec(
      text
    );
  if (keyPressMatch) {
    const chord = keyPressMatch[1].toLowerCase().replace(/\benter\b/, "return").replace(/\bescape\b/, "esc");
    return { lane: "L0", kind: "chord", chord, label: `Press ${keyPressMatch[1]}` };
  }

  // Lane 0: 3-Monitor Workspace Layouts (`save workspace coding`, `workspace coding`, `list workspaces`)
  if (/^(?:list|show)\s+workspaces?$/i.test(text)) {
    return { lane: "L0", kind: "workspace_list" };
  }
  const wsSave = /^save\s+(?:(?:my|the)\s+)?workspace\s+(.+)$/i.exec(text);
  if (wsSave) {
    return { lane: "L0", kind: "workspace_save", name: wsSave[1].trim() };
  }
  const wsApply =
    /^(?:(?:apply|load|open|switch\s+to|go\s+to|activate)\s+(?:my\s+|the\s+)?(.+?)\s+workspace|(?:apply\s+workspace|load\s+workspace|workspace|layout)\s+(.+))$/i.exec(
      text
    );
  if (wsApply) {
    const wsName = (wsApply[1] || wsApply[2] || "").replace(/^(?:my|the)\s+/i, "").trim();
    if (wsName) return { lane: "L0", kind: "workspace_apply", name: wsName };
  }

  // Lane 0: Windows Audio Output, Mic & Volume (`switch audio to speakers`, `switch mic to razer`, `set volume 50`, `mute audio`)
  if (/^(?:list|show)\s+(?:audio|sound|audio\s+devices|mics?|microphones?)$/i.test(text)) {
    return { lane: "L0", kind: "audio_list" };
  }
  const audioSwitch = /^(?:switch|set|change)\s+(?:the\s+)?(audio|sound|output|speakers?|headphones?|mic|microphone|input)\s+(?:device\s+)?(?:to\s+)?(.+)$/i.exec(text);
  if (audioSwitch) {
    const isMic = /mic|input/i.test(audioSwitch[1]);
    return { lane: "L0", kind: "audio_switch", flow: isMic ? "capture" : "render", query: audioSwitch[2].trim() };
  }
  const volMatch = /^(?:set\s+)?volume\s+(?:to\s+)?(\d{1,3})%?$/i.exec(text);
  if (volMatch) {
    const level = Math.max(0, Math.min(100, Number(volMatch[1])));
    return { lane: "L0", kind: "audio_volume", level };
  }
  if (/^(?:volume\s+up|turn\s+(?:the\s+)?(?:volume|sound|it)\s+up|louder)$/i.test(text)) {
    return { lane: "L0", kind: "media_key", key: "volume_up", repeats: 3, label: "Turned volume up" };
  }
  if (/^(?:volume\s+down|turn\s+(?:the\s+)?(?:volume|sound|it)\s+down|quieter|softer)$/i.test(text)) {
    return { lane: "L0", kind: "media_key", key: "volume_down", repeats: 3, label: "Turned volume down" };
  }
  if (/^(mute|unmute)(?:\s+(?:system\s+|pc\s+|my\s+|the\s+)?(?:audio|sound|volume|speakers?))?$/i.test(text)) {
    return { lane: "L0", kind: "audio_mute", muted: /^mute/i.test(text) };
  }
  if (/^(?:play\s*\/?\s*pause|toggle\s+play|(?:play|pause|resume)\s+(?:the\s+|my\s+)?(?:music|audio|media|song|track|video)|pause)$/i.test(text)) {
    return { lane: "L0", kind: "media_key", key: "media_play_pause", repeats: 1, label: "Toggled play/pause" };
  }
  if (/^stop\s+(?:the\s+|my\s+)?(?:music|audio|media|song|track|playback)$/i.test(text)) {
    return { lane: "L0", kind: "media_key", key: "media_stop", repeats: 1, label: "Stopped media playback" };
  }
  if (/^(?:next\s+(?:song|track)|skip\s+(?:song|track))$/i.test(text)) {
    return { lane: "L0", kind: "media_key", key: "media_next_track", repeats: 1, label: "Skipped to next track" };
  }
  if (/^(?:prev(?:ious)?\s+(?:song|track)|last\s+(?:song|track))$/i.test(text)) {
    return { lane: "L0", kind: "media_key", key: "media_prev_track", repeats: 1, label: "Previous track" };
  }

  // Lane 0: Clipboard Intelligence (`clipboard history`, `clean clipboard`, `pretty json clipboard`, `extract urls`)
  if (/^(?:show\s+)?clipboard(?:\s+history)?$/i.test(text)) {
    return { lane: "L0", kind: "clipboard_op", action: "history" };
  }
  if (/^clean\s+clipboard$/i.test(text)) {
    return { lane: "L0", kind: "clipboard_op", action: "clean" };
  }
  if (/^(?:pretty|format)\s+json(?:\s+clipboard)?$/i.test(text)) {
    return { lane: "L0", kind: "clipboard_op", action: "json_pretty" };
  }
  if (/^extract\s+urls?(?:\s+from\s+clipboard)?$/i.test(text)) {
    return { lane: "L0", kind: "clipboard_op", action: "extract_urls" };
  }
  if (/^clear\s+clipboard(?:\s+history)?$/i.test(text)) {
    return { lane: "L0", kind: "clipboard_op", action: "clear" };
  }

  // Lane 0: Lightweight Background Routines (`every 15 minutes close duplicate tabs`, `list routines`, `stop routine <name>`)
  if (/^(?:list|show)\s+routines?$/i.test(text)) {
    return { lane: "L0", kind: "routine_op", action: "list" };
  }
  const routineAdd = /^every\s+(\d+)\s*(?:m|min|mins|minutes?)\s+(.+)$/i.exec(text);
  if (routineAdd) {
    const intervalMin = Math.max(1, Math.min(1440, Number(routineAdd[1])));
    const cmd = routineAdd[2].trim();
    return { lane: "L0", kind: "routine_op", action: "create", intervalMin, command: cmd, name: cmd.slice(0, 32) };
  }
  const routineDel = /^(?:stop|delete|remove)\s+routine\s+(.+)$/i.exec(text);
  if (routineDel) {
    return { lane: "L0", kind: "routine_op", action: "delete", name: routineDel[1].trim() };
  }

  // Lane 0: Memory Atlas Workflow Sync & Auto-Compile
  if (/^(?:sync\s+(?:workflows|atlas)|atlas\s+sync)$/i.test(text)) {
    return { lane: "L0", kind: "atlas_sync", action: "sync" };
  }
  const compileMatch = /^compile\s+workflow\s+(.+)$/i.exec(text);
  if (compileMatch) {
    return { lane: "L0", kind: "atlas_sync", action: "compile_recent", name: compileMatch[1].trim() };
  }

  // Lane 0: Voice Mode -> always route directly to the Antigravity Desktop App (never Antigravity CLI)
  if (
    /^(?:(?:connect|switch|go|open|start|launch|turn\s+on|enable)\s+(?:to\s+)?)?(?:antigravity\s+)?voice(?:\s+(?:mode|call))?$/i.test(
      text
    )
  ) {
    return { lane: "L0", kind: "route_antigravity_voice" };
  }

  // Lane 0: Instant background native UIA browser tab control (Chrome / Edge / Brave)
  const tabRoute = classifyBrowserTabCommand(text);
  if (tabRoute) return tabRoute;

  // Lane 0: Window management & focus switching
  if (/^snap\s+left$/i.test(text)) return { lane: "L0", kind: "chord", chord: "win+left", label: "Snap window left" };
  if (/^snap\s+right$/i.test(text)) return { lane: "L0", kind: "chord", chord: "win+right", label: "Snap window right" };
  if (/^maximize(?:\s+(?:(?:this|the|current|active)\s+)?window)?$/i.test(text)) return { lane: "L0", kind: "chord", chord: "win+up", label: "Maximize window" };
  if (/^minimize(?:\s+(?:(?:this|the|current|active)\s+)?window)?$/i.test(text)) return { lane: "L0", kind: "chord", chord: "win+down", label: "Minimize window" };
  if (/^(?:restore|unminimize)\s+(?:(?:this|the|current|active)\s+)?window$/i.test(text)) {
    return { lane: "L0", kind: "window_manage", action: "restore", activeWindow: true };
  }
  if (/^(?:close|quit)\s+(?:(?:this|the|current|active)\s+)?window$/i.test(text)) {
    return { lane: "L0", kind: "window_manage", action: "close", activeWindow: true };
  }
  const winManageMatch = /^(close|quit|exit|minimize|maximize)\s+(?:the\s+|my\s+)?(.+)$/i.exec(text);
  if (winManageMatch) {
    const rawVerb = winManageMatch[1].toLowerCase();
    const targetApp = cleanTargetPhrase(winManageMatch[2]).replace(/\s+(?:app|application|window|program)$/i, "").trim();
    if (targetApp && !/^(?:this|current|active|window|tab|tabs|all\s+tabs|duplicate\s+tabs|modal|dialog|popup|menu)$/i.test(targetApp)) {
      const action = rawVerb === "minimize" ? "minimize" : rawVerb === "maximize" ? "maximize" : "close";
      return { lane: "L0", kind: "window_manage", action, query: targetApp };
    }
  }

  const switchMatch = /^(?:switch\s+to|focus\s+app|focus\s+on|bring\s+up|go\s+to\s+app|activate\s+app|restore|unminimize)\s+(.+)$/i.exec(text);
  if (switchMatch) {
    return { lane: "L0", kind: "focus_app", query: cleanTargetPhrase(switchMatch[1]) };
  }

  // Lane 0: Fast navigation & editing shortcuts
  const chordMap = {
    "next tab": "ctrl+tab",
    "previous tab": "ctrl+shift+tab",
    "prev tab": "ctrl+shift+tab",
    "new tab": "ctrl+t",
    "open new tab": "ctrl+t",
    "open a new tab": "ctrl+t",
    "reopen tab": "ctrl+shift+t",
    "reopen closed tab": "ctrl+shift+t",
    "new window": "ctrl+n",
    "open new window": "ctrl+n",
    "open a new window": "ctrl+n",
    "new incognito window": "ctrl+shift+n",
    "incognito window": "ctrl+shift+n",
    "private window": "ctrl+shift+n",
    "go back": "alt+left",
    "back": "alt+left",
    "go forward": "alt+right",
    "forward": "alt+right",
    "reload": "ctrl+r",
    "reload page": "ctrl+r",
    "refresh": "ctrl+r",
    "refresh page": "ctrl+r",
    "hard reload": "ctrl+shift+r",
    "hard refresh": "ctrl+shift+r",
    "fullscreen": "f11",
    "full screen": "f11",
    "toggle fullscreen": "f11",
    "address bar": "ctrl+l",
    "focus address bar": "ctrl+l",
    "find on page": "ctrl+f",
    "search on page": "ctrl+f",
    "bookmark page": "ctrl+d",
    "bookmark this page": "ctrl+d",
    "zoom in": "ctrl+=",
    "zoom out": "ctrl+-",
    "reset zoom": "ctrl+0",
    "undo": "ctrl+z",
    "redo": "ctrl+y",
    "cut": "ctrl+x",
    "copy": "ctrl+c",
    "paste": "ctrl+v",
    "select all": "ctrl+a",
    "select word": "ctrl+shift+right",
    "select to end": "ctrl+shift+end",
    "select to start": "ctrl+shift+home",
    "save": "ctrl+s",
    "page down": "pagedown",
    "page up": "pageup",
    "scroll to top": "ctrl+home",
    "top of page": "ctrl+home",
    "scroll to bottom": "ctrl+end",
    "bottom of page": "ctrl+end",
    "show desktop": "win+d",
  };
  if (Object.prototype.hasOwnProperty.call(chordMap, low)) {
    return { lane: "L0", kind: "chord", chord: chordMap[low], label: text };
  }

  // Lane 0: Scroll commands (2D)
  const scrollMatch = /^scroll\s+(down|up|left|right)(?:\s+(\d+|a\s+bit|a\s+little|a\s+lot))?$/i.exec(text);
  if (scrollMatch) {
    const dir = scrollMatch[1].toLowerCase();
    const mod = (scrollMatch[2] || "").toLowerCase();
    const mag = /^\d+$/.test(mod) ? Math.min(2400, Number(mod)) : mod.includes("lot") ? 960 : mod.includes("bit") || mod.includes("little") ? 240 : 480;
    const dx = dir === "right" ? mag : dir === "left" ? -mag : 0;
    const dy = dir === "down" ? mag : dir === "up" ? -mag : 0;
    return { lane: "L0", kind: "scroll", dx, dy };
  }

  // Lane 0: Natural Web / YouTube / Site Search ("search YouTube for ...", "open YouTube and look for ...", "google ...")
  const searchRoute = classifySearchIntent(text);
  if (searchRoute) {
    return {
      lane: "L0",
      kind: "open",
      target: searchRoute.url,
      label: searchRoute.label,
      forceWeb: true,
      ...(searchRoute.videoIntent && { videoIntent: searchRoute.videoIntent }),
    };
  }

  // Lane 0: Open / launch / go to app, folder, popular site, or domain
  const openMatch = /^(open(?:\s+up)?|launch|start|pull\s+up|go\s+to|visit|navigate\s+to)\s+(.+)$/i.exec(text);
  if (openMatch) {
    const verbLow = openMatch[1].toLowerCase().replace(/\s+/g, " ");
    const forceWeb = verbLow === "go to" || verbLow === "visit" || verbLow === "navigate to";
    let target = cleanTargetPhrase(openMatch[2]);
    if (!target) return null;

    // Fast pure-memory URL resolution for explicit domains, localhost, and web-only popular sites
    const stripped = target.replace(/^(?:a|an|my|the)\s+/i, "").trim();
    const siteKey = stripped.toLowerCase().replace(/\s+/g, " ");
    const knownSite = Object.prototype.hasOwnProperty.call(KNOWN_SITES, siteKey) ? KNOWN_SITES[siteKey] : null;
    if (knownSite && (forceWeb || !knownSite.preferDesktopApp)) {
      return { lane: "L0", kind: "open", target: knownSite.url, label: knownSite.label, forceWeb: true };
    }
    if (/^(?:localhost|127\.0\.0\.1)(?::\d{2,5})?(?:\/.*)?$/i.test(stripped)) {
      return { lane: "L0", kind: "open", target: `http://${stripped}`, label: stripped, forceWeb: true };
    }
    if (isLikelyDomainTarget(stripped) || (/^https?:\/\//i.test(stripped) && !/\s/.test(stripped))) {
      const url = /^https?:\/\//i.test(stripped) ? stripped : `https://${stripped}`;
      return { lane: "L0", kind: "open", target: url, label: stripped, forceWeb: true };
    }
    const out = { lane: "L0", kind: "open", target };
    if (forceWeb) out.forceWeb = true;
    return out;
  }

  // Lane 1: Hover & Drag-and-Drop on named controls (Upgrade 16)
  const hoverMatch = /^(?:hover(?:\s+over|\s+on)?|move\s+(?:the\s+)?(?:mouse|cursor|pointer)\s+(?:to|over))\s+(?:the\s+)?(.+?)(?:\s+button|\s+link|\s+tab)?$/i.exec(
    text
  );
  if (hoverMatch && hoverMatch[1].trim()) {
    return { lane: "L1", kind: "uia_hover", query: hoverMatch[1].trim() };
  }

  const dragNamedMatch = /^drag\s+(?:the\s+)?(?:"([^"]+)"|(.+?))\s+(?:to|onto|into)\s+(?:the\s+)?(?:"([^"]+)"|(.+))$/i.exec(text);
  if (dragNamedMatch) {
    const src = (dragNamedMatch[1] || dragNamedMatch[2] || "").trim();
    const dst = (dragNamedMatch[3] || dragNamedMatch[4] || "").trim();
    if (src && dst) {
      return { lane: "L1", kind: "uia_drag", sourceQuery: src, targetQuery: dst };
    }
  }

  // Named right-click / double-click / middle-click ("right click Downloads", "double click Readme")
  const specialClickMatch = /^(right[\s-]+click|double[\s-]+click|middle[\s-]+click)\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+button|\s+link|\s+item)?$/i.exec(
    text
  );
  if (specialClickMatch) {
    const verbLow = specialClickMatch[1].toLowerCase();
    const q = specialClickMatch[2].trim();
    if (q && !/^(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$/i.test(q) && q.split(/\s+/).length <= 5) {
      const button = verbLow.startsWith("right") ? "right" : verbLow.startsWith("middle") ? "middle" : "left";
      const count = verbLow.startsWith("double") ? 2 : 1;
      return { lane: "L1", kind: "uia_click_named", query: q, button, count, risky: isRiskyControlName(q) };
    }
  }

  // Lane 1: Guide / Point-to named control (`point to Search`, `highlight New Note`)
  const pointMatch = /^(?:point\s+to|highlight|show\s+me|where\s+is)\s+(?:the\s+)?(.+?)(?:\s+button|\s+link|\s+tab)?\??$/i.exec(text);
  if (pointMatch) {
    return { lane: "L1", kind: "uia_point", query: pointMatch[1].trim() };
  }

  // Lane 1 -> Lane 2 fallback: Fuzzy named click (`click Vault`, `press New Note`)
  const clickMatch = /^(?:click|press|tap)\s+(?:on\s+)?(?:the\s+)?(.+?)(?:\s+button|\s+link|\s+tab)?$/i.exec(text);
  if (clickMatch) {
    const q = clickMatch[1].trim();
    // Only take local fast-path for short explicit control names (<=4 words)
    if (q.length >= 2 && q.split(/\s+/).length <= 4) {
      return { lane: "L1", kind: "uia_click_named", query: q, risky: isRiskyControlName(q) };
    }
  }

  return null;
}

module.exports = {
  classifyCommand,
  classifyBrowserTabCommand,
  classifyFollowUpCommand,
  classifySpatialWindowCommand,
  classifyCursorPointCommand,
  parseTabNumber,
  isRiskyControlName,
};
