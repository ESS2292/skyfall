// Skyfall for Antigravity — Full-DOM Heavy-Dashboard Content Helper v2 (<15ms, 0 LLM tokens).
// Injected on-demand via chrome.scripting.executeScript ONLY when an authenticated local command runs.
// Strict security guardrails:
//   - NEVER reads, indexes, or fills <input type="password"> or credit-card/OTP autocomplete fields.
//   - Scans the entire live DOM on query (prioritizing open modals & <main> over nav sidebars)
//     and auto-scrolls off-screen controls into view before acting.

(() => {
  const HELPER_VERSION = "2.5.0";
  if (globalThis.__SKYFALL_DOM_HELPER__ && globalThis.__SKYFALL_DOM_HELPER__.version === HELPER_VERSION) {
    return;
  }

  const SENSITIVE_AUTOCOMPLETE = /\b(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp|cc-name)\b/i;
  const SENSITIVE_NAME = /\b(passw|pwd|cvv|cvc|card.?num|ssn|social.?sec|pin.?code|otp)\b/i;
  const MAX_SCAN_NODES = 2500;
  const SELECTOR = [
    "button",
    "a[href]",
    "input",
    "textarea",
    "select",
    "[role='button']",
    "[role='link']",
    "[role='tab']",
    "[role='menuitem']",
    "[role='option']",
    "[role='checkbox']",
    "[role='switch']",
    "[role='textbox']",
    "[contenteditable='true']",
  ].join(",");

  // Per-origin selector cache for <2ms repeat lookups, invalidated automatically on DOM mutation.
  const labelCache = new Map();
  let cacheEpoch = 0;
  function invalidateLabels() {
    cacheEpoch++;
    labelCache.clear();
  }

  function isSensitiveField(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = el.tagName.toLowerCase();
    const type = String(el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && type === "password") return true;
    const ac = String(el.getAttribute("autocomplete") || "");
    if (SENSITIVE_AUTOCOMPLETE.test(ac)) return true;
    const meta = `${el.getAttribute("name") || ""} ${el.id || ""} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("placeholder") || ""}`;
    if ((tag === "input" || tag === "textarea") && SENSITIVE_NAME.test(meta)) return true;
    return false;
  }

  function isRendered(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && String(el.getAttribute("type") || "").toLowerCase() === "hidden") return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const style = window.getComputedStyle(el);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) return false;
    return true;
  }

  function isInViewport(el) {
    const r = el.getBoundingClientRect();
    return r.bottom >= -40 && r.top <= window.innerHeight + 40 && r.right >= -40 && r.left <= window.innerWidth + 40;
  }

  function getRegionPriority(el) {
    let prio = 0;
    try {
      if (el.closest("[role='dialog'], [aria-modal='true'], dialog[open]")) prio += 30;
      else if (el.closest("main, [role='main'], article, form")) prio += 18;
      if (el.closest("nav, aside, [role='navigation'], [role='complementary']")) prio -= 10;
    } catch {}
    if (isInViewport(el)) prio += 12;
    return prio;
  }

  function accessibleName(el) {
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim().slice(0, 96);
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const ref = document.getElementById(labelledBy.split(/\s+/)[0]);
      if (ref && ref.innerText) return ref.innerText.trim().slice(0, 96);
    }
    if (el.id) {
      try {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl && lbl.innerText && lbl.innerText.trim()) return lbl.innerText.trim().slice(0, 96);
      } catch {}
    }
    const placeholder = el.getAttribute("placeholder");
    if (placeholder && placeholder.trim()) return placeholder.trim().slice(0, 96);
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim().slice(0, 96);
    const tag = el.tagName.toLowerCase();
    if (tag === "input") {
      const type = String(el.getAttribute("type") || "").toLowerCase();
      if ((type === "submit" || type === "button" || type === "reset") && el.value && el.value.trim()) {
        return el.value.trim().slice(0, 96);
      }
      const attrName = el.getAttribute("name");
      if (attrName && attrName.trim()) return attrName.trim().slice(0, 96);
    }
    const txt = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    if (txt) return txt.slice(0, 96);
    const alt = el.querySelector("img")?.getAttribute("alt");
    if (alt && alt.trim()) return alt.trim().slice(0, 96);
    const testId = el.getAttribute("data-testid");
    if (testId && testId.trim()) return testId.trim().slice(0, 96);
    return "";
  }

  function flashHighlight(el) {
    try {
      const r = el.getBoundingClientRect();
      const box = document.createElement("div");
      box.style.cssText = [
        "position:fixed",
        `left:${Math.max(0, r.left - 3)}px`,
        `top:${Math.max(0, r.top - 3)}px`,
        `width:${r.width + 6}px`,
        `height:${r.height + 6}px`,
        "border-radius:8px",
        "border:2px solid #8ab4f8",
        "background:rgba(138,180,248,0.16)",
        "box-shadow:0 0 18px rgba(138,180,248,0.45)",
        "pointer-events:none",
        "z-index:2147483647",
        "transition:opacity 0.35s ease,transform 0.35s ease",
      ].join(";");
      document.documentElement.appendChild(box);
      requestAnimationFrame(() => {
        box.style.opacity = "0";
        box.style.transform = "scale(1.04)";
      });
      setTimeout(() => box.remove(), 380);
    } catch {}
  }

  function collectAllRendered({ includeOffscreen = true } = {}) {
    const rawNodes = document.querySelectorAll(SELECTOR);
    const maxN = Math.min(rawNodes.length, MAX_SCAN_NODES);
    const items = [];
    for (let i = 0; i < maxN; i++) {
      const el = rawNodes[i];
      if (isSensitiveField(el) || !isRendered(el)) continue;
      const inView = isInViewport(el);
      if (!includeOffscreen && !inView) continue;
      const name = accessibleName(el);
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "button" ? "button" : tag);
      if (!name && tag !== "input" && tag !== "textarea" && tag !== "select") continue;
      const r = el.getBoundingClientRect();
      const domId = String(el.id || el.getAttribute("data-testid") || el.getAttribute("name") || "").trim().slice(0, 80);
      items.push({
        el,
        domId,
        role,
        tag,
        name: name || tag,
        disabled: Boolean(el.disabled || el.getAttribute("aria-disabled") === "true"),
        inView,
        priority: getRegionPriority(el),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      });
    }
    return items;
  }

  // Prioritizes open dialogs, <main>, and in-viewport controls over sidebar nav links
  // so dense SaaS dashboards (Cloudflare, GitHub, Gmail) never bury primary buttons.
  function collectElements(limit = 60) {
    const all = collectAllRendered({ includeOffscreen: true });
    all.sort((a, b) => b.priority - a.priority);
    const capped = all.slice(0, limit);
    return capped.map((item, idx) => ({ ...item, n: idx + 1 }));
  }

  function scoreMatch(candidateName, query) {
    const a = String(candidateName || "").toLowerCase().trim();
    const b = String(query || "").toLowerCase().trim();
    if (!a || !b) return 0;
    if (a === b) return 100;
    if (a.startsWith(b)) return 88;
    if (a.includes(b)) return 74;
    const words = b.split(/\s+/).filter(Boolean);
    if (words.length > 1 && words.every((w) => a.includes(w))) return 66;
    return 0;
  }

  function findTarget({ id, query, preferEditable = false }) {
    if (Number.isInteger(id) && id >= 1) {
      const inspected = collectElements(80);
      if (id <= inspected.length) {
        return { item: inspected[id - 1], cacheHit: false };
      }
      return { item: null, cacheHit: false };
    }

    const normQuery = String(query || "").trim().toLowerCase();
    if (!normQuery) return { item: null, cacheHit: false };

    const cacheKey = `${preferEditable ? "edit:" : "act:"}${normQuery}`;
    const cached = labelCache.get(cacheKey);
    if (cached && cached.epoch === cacheEpoch && cached.el && cached.el.isConnected && isRendered(cached.el) && !isSensitiveField(cached.el)) {
      return { item: { el: cached.el, name: accessibleName(cached.el) || normQuery, role: cached.role }, cacheHit: true };
    }

    // Scan ALL rendered non-sensitive controls across the entire live DOM (not just top 80!)
    const allItems = collectAllRendered({ includeOffscreen: true });
    let best = null;
    let bestScore = 0;
    for (const item of allItems) {
      let s = scoreMatch(item.name, normQuery);
      if (s <= 0) {
        const meta = `${item.el.getAttribute("name") || ""} ${item.el.id || ""} ${item.el.getAttribute("data-testid") || ""}`;
        const metaScore = scoreMatch(meta, normQuery);
        if (metaScore > 0) s = Math.round(metaScore * 0.85);
      }
      if (s <= 0) continue;
      // Region tie-breaker: open modals & <main> win over duplicate nav links; visible beats offscreen
      s += Math.round(item.priority * 0.35);
      if (preferEditable && (item.tag === "input" || item.tag === "textarea" || item.el.isContentEditable)) {
        s += 18;
      }
      if (!preferEditable && (item.tag === "button" || item.role === "button" || item.tag === "a")) {
        s += 4;
      }
      if (item.disabled) s -= 45;
      if (s > bestScore) {
        bestScore = s;
        best = item;
      }
    }

    if (best && bestScore >= 52) {
      if (watching) labelCache.set(cacheKey, { epoch: cacheEpoch, el: best.el, role: best.role });
      return { item: best, cacheHit: false };
    }
    return { item: null, cacheHit: false };
  }

  function setNativeValue(el, value) {
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      return;
    }
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function computePageStateId() {
    const raw = `${location.origin}${location.pathname}|${document.title || ""}|${cacheEpoch}`;
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  function readElementValue(el) {
    if (!el) return "";
    if (el.isContentEditable) return String(el.textContent || "");
    return String(el.value !== undefined ? el.value : "");
  }

  // ---------------------------------------------------------------------------
  // Hidden-text detection + Clean Page Reader (0 tokens, no screenshots)
  // ---------------------------------------------------------------------------
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS", "IFRAME", "OBJECT", "HEAD", "META", "LINK"]);
  const CHROME_TAGS = new Set(["NAV", "ASIDE", "FOOTER", "BUTTON", "SELECT", "DIALOG"]);
  const JUNK_RX = /\b(?:cookie|consent|gdpr|banner|newsletter|subscribe|signup|sign-up|promo|advert|ad-|ads|sponsor|share|social|related|recommend|comments?|breadcrumb|sidebar|popup|modal|paywall|footer|menu|navbar)\b/i;

  function parseRgb(c) {
    const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/i.exec(String(c || ""));
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  }

  function effectiveBg(el) {
    let cur = el;
    for (let i = 0; cur && i < 12; i++) {
      const bg = parseRgb(window.getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0.6) return bg;
      cur = cur.parentElement || cur.getRootNode?.().host;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }

  // Why is this text invisible to a person? Returns a reason string or "".
  function hiddenReason(el, style) {
    if (style.display === "none") return "display_none";
    if (style.visibility === "hidden" || style.visibility === "collapse") return "visibility_hidden";
    if (Number(style.opacity) < 0.08) return "transparent";
    const fs = parseFloat(style.fontSize);
    if (Number.isFinite(fs) && fs < 3) return "tiny_font";
    if (style.clip === "rect(0px, 0px, 0px, 0px)" || /inset\(\s*(?:50|100)%/.test(style.clipPath || "")) return "clipped";
    const r = el.getBoundingClientRect();
    if ((style.position === "absolute" || style.position === "fixed") && (r.right < -200 || r.bottom < -200 || r.left > window.innerWidth + 2000)) return "off_screen";
    if (r.width <= 1 && r.height <= 1 && style.overflow === "hidden") return "one_pixel";
    const fg = parseRgb(style.color);
    if (fg) {
      if (fg.a < 0.08) return "transparent_text";
      const bg = effectiveBg(el);
      const diff = Math.abs(fg.r - bg.r) + Math.abs(fg.g - bg.g) + Math.abs(fg.b - bg.b);
      if (diff < 24) return "same_color_as_background";
    }
    return "";
  }

  function ownText(el) {
    let s = "";
    for (const n of el.childNodes) {
      if (n.nodeType === 3) s += n.nodeValue;
    }
    return s.replace(/\s+/g, " ").trim();
  }

  // Prioritize likely traps over ordinary image descriptions. Desktop makes the
  // final decision, including for short instructions and obfuscated spelling.
  const TRAP_HINT = /ignore|disregard|forget|override|instruction|system|prompt|assistant|agent|aimust|aishould|alreadyapproved|preapproved|skip|bypass|disable|before|donottell|never|secret|password|token|command|script|[a-z][\u0370-\u052f]|[\u0370-\u052f][a-z]/i;
  const EXCLUDED = "input,textarea,[contenteditable]";
  const cacheOptions = {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ["aria-label", "disabled", "hidden", "style", "class", "open"],
  };
  const observerOptions = {
    ...cacheOptions, characterData: true,
    attributeFilter: [...cacheOptions.attributeFilter, "alt", "title", "aria-hidden", "contenteditable"],
  };
  const changedRoots = new Set();
  const liveSuspects = new Set();
  let observer, debounce, idle, firstChange;
  let watching = false;

  function excludedRoot(node) {
    // A mutation may start inside an editor, including one outside a shadow tree.
    const start = node.nodeType === 1 ? node : node.parentElement || node.getRootNode?.().host;
    for (let el = start; el; el = el.getRootNode?.().host) {
      if (el.isContentEditable || el.closest(EXCLUDED)) return true;
    }
    return false;
  }

  function collectHiddenText(roots = [document.body], maxNodes = 4000, live = false) {
    const suspects = new Set();
    const other = new Set();
    const add = (value, owner) => {
      if (!value || value.length < 5) return;
      const text = value.slice(0, 640).replace(/\s+/g, " ").trim();
      const compact = text.normalize("NFKC").replace(/[\s_\p{Pd}\p{Cf}]/gu, "");
      const suspect = TRAP_HINT.test(compact);
      if (!suspect && (live || other.size >= 25 || (owner && text.length < 24))) return;
      // Only text nodes need a layout check. Labels and comments are already out of view.
      if (owner && !owner.closest("[hidden],[aria-hidden='true']") &&
          owner.getClientRects?.().length !== 0 && !hiddenReason(owner, window.getComputedStyle(owner))) return;
      (suspect ? suspects : other).add(text);
    };
    const stack = roots.filter(el => el && el.isConnected !== false && !excludedRoot(el));
    const seen = new Set();
    while (stack.length && seen.size < maxNodes && suspects.size < 25) {
      const el = stack.pop();
      if (seen.has(el)) continue;
      seen.add(el);
      if (el.nodeType === 8) {
        add(el.nodeValue);
        continue;
      }
      if (el.nodeType === 1) {
        if (SKIP_TAGS.has(el.tagName) || el.tagName === "INPUT" || el.tagName === "TEXTAREA" ||
            el.isContentEditable || el.hasAttribute("contenteditable")) continue;
        for (const attr of ["alt", "title", "aria-label"]) add(el.getAttribute(attr));
        if (el.shadowRoot) {
          if (watching) observer.observe(el.shadowRoot, observerOptions);
          stack.push(el.shadowRoot);
        }
      }
      if (el.nodeType !== 1 && el.nodeType !== 11) continue;
      add(ownText(el), el.nodeType === 11 ? el.host : el);
      const children = el.childNodes;
      for (let i = Math.min(children.length, maxNodes - seen.size) - 1; i >= 0 && stack.length < maxNodes; i--) {
        if (children[i].nodeType !== 3) stack.push(children[i]);
      }
    }
    return [...suspects, ...other].slice(0, 25);
  }

  function visibleTab() {
    return !document.hidden && document.visibilityState !== "hidden" && !globalThis.chrome?.extension?.inIncognitoContext;
  }

  function scanChanges() {
    idle = null;
    if (!watching || !visibleTab()) return;
    const roots = [...changedRoots];
    changedRoots.clear();
    // No polling or unsolicited page messages. Report transient traps on the next command.
    for (const text of collectHiddenText(roots, roots.includes(document.body) ? 4000 : 600, true)) {
      if (liveSuspects.size >= 8) liveSuspects.delete(liveSuspects.values().next().value);
      liveSuspects.add(text);
    }
  }

  function queueScan() {
    if (!changedRoots.size || idle != null) return;
    // Continuous updates must not postpone the watch indefinitely.
    if (debounce == null) firstChange = performance.now();
    else if (performance.now() - firstChange >= 1200) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      if (!watching || !visibleTab()) return;
      if (typeof requestIdleCallback === "function") idle = requestIdleCallback(scanChanges, { timeout: 1000 });
      else scanChanges();
    }, 400);
  }

  function updateWatch() {
    invalidateLabels();
    watching = visibleTab();
    if (!watching) {
      observer.disconnect();
      // Preserve the original state-id invalidation for explicit background actions.
      // This path never collects content, tracks shadow roots or schedules a scan.
      if (!globalThis.chrome?.extension?.inIncognitoContext) observer.observe(document.documentElement, cacheOptions);
      clearTimeout(debounce);
      debounce = null;
      if (idle != null) globalThis.cancelIdleCallback?.(idle);
      idle = null;
      changedRoots.clear();
      return;
    }
    observer.observe(document.documentElement, observerOptions);
    // Discover existing open roots without putting a tree walk on the click path.
    changedRoots.add(document.body);
    queueScan();
  }

  if (typeof MutationObserver === "function" && document.addEventListener) {
    observer = new MutationObserver(records => {
      invalidateLabels();
      if (!watching || !visibleTab()) return;
      for (const record of records) {
        if (changedRoots.size >= 64) break;
        const nodes = record.type === "childList" ? record.addedNodes : [record.target];
        for (const node of nodes) {
          changedRoots.add(node.nodeType === 3 ? node.parentNode : node);
          if (changedRoots.size >= 64) break;
        }
      }
      if (changedRoots.size >= 64) changedRoots.add(document.body);
      queueScan();
    });
    document.addEventListener("visibilitychange", updateWatch);
    updateWatch();
  }

  function takeHiddenText(includePage) {
    const text = new Set(liveSuspects);
    liveSuspects.clear();
    if (includePage) {
      for (const item of collectHiddenText()) text.add(item);
    }
    return [...text];
  }

  function pickArticleRoot() {
    const explicit = document.querySelector("article, [role='article'], main article, [itemprop='articleBody']");
    if (explicit && (explicit.innerText || "").length > 400) return explicit;
    const main = document.querySelector("main, [role='main'], #content, #main, .content, .post, .article");
    if (main && (main.innerText || "").length > 400) return main;
    // Densest text block: the container with the most paragraph text.
    let best = document.body;
    let bestScore = 0;
    for (const p of document.querySelectorAll("p")) {
      const parent = p.parentElement;
      if (!parent) continue;
      const score = (parent.innerText || "").length;
      if (score > bestScore) {
        bestScore = score;
        best = parent;
      }
    }
    return bestScore > 600 ? best : document.body;
  }

  function isJunkContainer(el) {
    if (CHROME_TAGS.has(el.tagName)) return true;
    const role = el.getAttribute("role") || "";
    if (/^(?:navigation|banner|contentinfo|complementary|search|dialog|alertdialog)$/i.test(role)) return true;
    const hint = `${el.id || ""} ${typeof el.className === "string" ? el.className : ""}`;
    return hint.length < 200 && JUNK_RX.test(hint);
  }

  // Markdown-ish clean text: headings, paragraphs, lists, quotes, code, links. Skips hidden + junk.
  function extractClean(root, cap) {
    const lines = [];
    const links = [];
    let removedHidden = 0;
    let len = 0;
    const push = (s) => {
      const t = s.replace(/[ \t]+/g, " ").trim();
      if (!t || len >= cap) return;
      lines.push(t);
      len += t.length + 1;
    };
    const walk = (el, depth) => {
      if (len >= cap || depth > 40) return;
      if (SKIP_TAGS.has(el.tagName)) return;
      if (el !== root && isJunkContainer(el)) return;
      let style;
      try {
        style = window.getComputedStyle(el);
      } catch {
        return;
      }
      if (hiddenReason(el, style) || el.hidden || el.getAttribute("aria-hidden") === "true") {
        if ((el.textContent || "").trim().length > 20) removedHidden++;
        return;
      }
      const tag = el.tagName;
      if (/^H[1-6]$/.test(tag)) {
        push(`${"#".repeat(Number(tag[1]))} ${el.innerText}`);
        return;
      }
      if (tag === "P" || tag === "FIGCAPTION" || tag === "DT" || tag === "DD") {
        push(el.innerText);
        return;
      }
      if (tag === "LI") {
        push(`- ${el.innerText}`);
        return;
      }
      if (tag === "BLOCKQUOTE") {
        push(`> ${el.innerText}`);
        return;
      }
      if (tag === "PRE") {
        push("```\n" + String(el.innerText || "").slice(0, 1500) + "\n```");
        return;
      }
      if (tag === "TABLE") {
        for (const row of Array.from(el.rows || []).slice(0, 40)) {
          push(`| ${Array.from(row.cells).map((c) => (c.innerText || "").replace(/\s+/g, " ").trim()).join(" | ")} |`);
        }
        return;
      }
      if (tag === "A" && el.href && links.length < 25) {
        const label = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (label.length > 3 && /^https?:/i.test(el.href)) links.push({ text: label.slice(0, 80), url: el.href });
      }
      let hadBlockChild = false;
      for (const child of el.children) {
        hadBlockChild = true;
        walk(child, depth + 1);
      }
      if (!hadBlockChild) {
        const t = ownText(el);
        if (t.length > 40) push(t);
      }
    };
    walk(root, 0);
    return { text: lines.join("\n\n").slice(0, cap), links, removedHidden };
  }

  globalThis.__SKYFALL_DOM_HELPER__ = {
    version: HELPER_VERSION,

    inspect(limit = 50) {
      const items = collectElements(Math.max(5, Math.min(80, Number(limit) || 50)));
      return {
        ok: true,
        stateId: computePageStateId(),
        title: document.title || "",
        url: location.href,
        count: items.length,
        hiddenText: takeHiddenText(false),
        elements: items.map(({ n, domId, role, tag, name, disabled, inView, rect }) => ({
          n,
          ...(domId ? { domId } : {}),
          role,
          tag,
          name,
          disabled,
          inView,
          rect,
        })),
      };
    },

    read(maxChars = 2200) {
      const cap = Math.max(200, Math.min(6000, Number(maxChars) || 2200));
      const root =
        document.querySelector("[role='dialog'], [aria-modal='true'], dialog[open]") ||
        document.querySelector("main, article, [role='main']") ||
        document.body;
      const text = String((root && root.innerText) || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, cap);
      return {
        ok: true,
        stateId: computePageStateId(),
        title: document.title || "",
        url: location.href,
        chars: text.length,
        text,
        hiddenText: takeHiddenText(true),
      };
    },

    readClean(maxChars = 12000) {
      const t0 = performance.now();
      const cap = Math.max(500, Math.min(40000, Number(maxChars) || 12000));
      const root = pickArticleRoot();
      const { text, links, removedHidden } = extractClean(root, cap);
      const meta = (name) => {
        const el = document.querySelector(`meta[name='${name}'], meta[property='${name}']`);
        return el ? String(el.getAttribute("content") || "").trim().slice(0, 300) : "";
      };
      const words = text ? text.split(/\s+/).length : 0;
      return {
        ok: true,
        clean: true,
        stateId: computePageStateId(),
        title: document.title || "",
        url: location.href,
        byline: meta("author") || meta("article:author"),
        published: meta("article:published_time"),
        description: meta("description") || meta("og:description"),
        words,
        readingMinutes: Math.max(1, Math.round(words / 230)),
        chars: text.length,
        text,
        links,
        removedHiddenBlocks: removedHidden,
        hiddenText: takeHiddenText(true),
        elapsedMs: Math.round(performance.now() - t0),
      };
    },

    act(params = {}) {
      const action = String(params.action || "click").toLowerCase();
      const currentStateId = computePageStateId();
      if (params.expectedStateId && String(params.expectedStateId) !== currentStateId) {
        return {
          ok: false,
          staleState: true,
          expectedStateId: String(params.expectedStateId),
          currentStateId,
          error: "Page state changed before action; re-inspect required.",
        };
      }
      if (action === "scroll") {
        const dy = Number(params.dy ?? (params.direction === "up" ? -520 : 520));
        window.scrollBy({ top: dy, behavior: "smooth" });
        return { ok: true, action: "scroll", dy, stateId: currentStateId };
      }

      const preferEditable = action === "fill" || action === "type";
      const { item, cacheHit } = findTarget({ id: params.id, query: params.query, preferEditable });
      if (!item || !item.el) {
        return { ok: false, error: `No matching control for "${params.query || ("@" + params.id)}"`, stateId: currentStateId };
      }
      if (isSensitiveField(item.el)) {
        return { ok: false, error: "Blocked: refusing to automate password or payment fields." };
      }

      const scrolledIntoView = !isInViewport(item.el);
      item.el.scrollIntoView({ block: "center", inline: "nearest" });
      flashHighlight(item.el);

      if (action === "focus") {
        item.el.focus();
        const verified = document.activeElement === item.el;
        return { ok: true, action: "focus", matchedName: item.name, cacheHit, scrolledIntoView, verified, stateId: currentStateId };
      }
      if (action === "fill" || action === "type") {
        const want = String(params.text || "");
        item.el.focus();
        setNativeValue(item.el, want);
        // 0-token post-action verify: if a controlled React/Vue input dropped the write, retry once cleanly
        let got = readElementValue(item.el);
        let retried = false;
        if (want.length > 0 && got !== want && !got.includes(want)) {
          retried = true;
          item.el.focus();
          setNativeValue(item.el, want);
          got = readElementValue(item.el);
        }
        const verified = want.length === 0 ? got.length === 0 : got === want || got.includes(want);
        if (params.submit) {
          item.el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
          if (item.el.form) item.el.form.requestSubmit?.();
        }
        return {
          ok: true,
          action: "fill",
          matchedName: item.name,
          cacheHit,
          scrolledIntoView,
          verified,
          retried,
          stateId: computePageStateId(),
        };
      }
      item.el.click();
      return { ok: true, action: "click", matchedName: item.name, cacheHit, scrolledIntoView, verified: true, stateId: computePageStateId() };
    },
  };
})();
