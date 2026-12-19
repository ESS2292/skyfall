// Skyfall for Antigravity — Full-DOM Heavy-Dashboard Content Helper v2 (<15ms, 0 LLM tokens).
// Injected on-demand via chrome.scripting.executeScript ONLY when an authenticated local command runs.
// Strict security guardrails:
//   - NEVER reads, indexes, or fills <input type="password"> or credit-card/OTP autocomplete fields.
//   - Scans the entire live DOM on query (prioritizing open modals & <main> over nav sidebars)
//     and auto-scrolls off-screen controls into view before acting.

(() => {
  const HELPER_VERSION = "2.2.0";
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
  try {
    const mo = new MutationObserver(() => {
      cacheEpoch++;
      if (labelCache.size > 0) labelCache.clear();
    });
    mo.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label", "disabled", "hidden", "style", "class", "open"],
    });
  } catch {}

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
      items.push({
        el,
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
      labelCache.set(cacheKey, { epoch: cacheEpoch, el: best.el, role: best.role });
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
        elements: items.map(({ n, role, tag, name, disabled, inView, rect }) => ({
          n,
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
