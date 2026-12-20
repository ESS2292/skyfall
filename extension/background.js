// Skyfall for Antigravity — Manifest V3 Everyday Browser Companion Service Worker v2.
// Maintains a lightweight, Bearer-authenticated loopback WebSocket to Skyfall Desktop
// (127.0.0.1 only) so Antigravity executes active AND background tab/DOM commands in <20ms at 0 LLM tokens.

const STORAGE_KEY = "skyfall_pair";
const KEEPALIVE_ALARM = "skyfall_ws_keepalive";
const INTERNAL_URL_RX = /^(?:chrome|edge|brave|about|chrome-extension|devtools):/i;

let ws = null;
let reconnectDelayMs = 1500;
let reconnectTimer = null;
let connectedState = { connected: false, port: null, lastError: "", connectedAt: null };

async function loadPairConfig() {
  const res = await chrome.storage.local.get(STORAGE_KEY);
  const cfg = res && res[STORAGE_KEY];
  if (!cfg || !cfg.port || !cfg.token) return null;
  return { port: Number(cfg.port), token: String(cfg.token) };
}

async function savePairConfig(cfg) {
  await chrome.storage.local.set({ [STORAGE_KEY]: { port: Number(cfg.port), token: String(cfg.token) } });
}

function sendWs(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function ensureContentHelper(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ["content.js"],
  });
}

function mapTab(t) {
  return {
    id: t.id,
    windowId: t.windowId,
    index: Number(t.index) + 1, // 1-based for user parity with Skyfall
    title: t.title || "",
    url: t.url || "",
    selected: Boolean(t.active),
    pinned: Boolean(t.pinned),
    audible: Boolean(t.audible),
    muted: Boolean(t.mutedInfo && t.mutedInfo.muted),
    groupId: typeof t.groupId === "number" ? t.groupId : -1,
    browser: "chrome",
  };
}

/**
 * Resolve a target tab WITHOUT switching focus or stealing the user's active tab.
 * Supports explicit `tabId`, 1-based `tabIndex`, or fuzzy `tabQuery` (title/URL),
 * falling back to the active tab in the last focused window.
 */
async function resolveTargetTab({ tabId, tabQuery, tabIndex } = {}) {
  if (Number.isInteger(Number(tabId)) && Number(tabId) > 0) {
    try {
      const t = await chrome.tabs.get(Number(tabId));
      if (t && t.id) return t;
    } catch {}
    return null;
  }

  const focusedTabs = (await chrome.tabs.query({ lastFocusedWindow: true })).sort((a, b) => a.index - b.index);
  if (Number.isInteger(Number(tabIndex)) && Number(tabIndex) >= 1) {
    return focusedTabs[Number(tabIndex) - 1] || null;
  }

  const q = String(tabQuery || "").trim().toLowerCase();
  if (q) {
    const scoreTab = (t) => {
      const title = String(t.title || "").toLowerCase();
      const url = String(t.url || "").toLowerCase();
      if (!url || INTERNAL_URL_RX.test(url)) return 0;
      if (title === q || url === q) return 100;
      if (title.includes(q)) return 85;
      if (url.includes(q)) return 75;
      const words = q.split(/\s+/).filter(Boolean);
      if (words.length > 1 && words.every((w) => `${title} ${url}`.includes(w))) return 65;
      return 0;
    };

    const allTabs = await chrome.tabs.query({});
    const focusedWinId = focusedTabs[0] ? focusedTabs[0].windowId : -1;
    let best = null;
    let bestScore = 0;
    for (const t of allTabs) {
      let s = scoreTab(t);
      if (s <= 0) continue;
      if (t.windowId === focusedWinId) s += 8;
      if (!t.active) s += 2; // Slight tie-break when querying another tab explicitly
      if (s > bestScore) {
        bestScore = s;
        best = t;
      }
    }
    return best;
  }

  return focusedTabs.find((t) => t.active) || focusedTabs[0] || null;
}

async function runInTargetTab(targetSpec, fnName, args = []) {
  const tab = await resolveTargetTab(targetSpec);
  if (!tab || !tab.id) {
    const hint = targetSpec && (targetSpec.tabQuery || targetSpec.tabIndex || targetSpec.tabId);
    return { ok: false, error: hint ? `No browser tab matched "${hint}".` : "No active browser tab found." };
  }
  if (tab.incognito && targetSpec.incognitoShield !== false) {
    return { ok: false, shielded: true, error: "Incognito Shield is on. Switch to a regular tab." };
  }
  if (INTERNAL_URL_RX.test(tab.url || "")) {
    return { ok: false, error: "Cannot inspect internal browser settings pages." };
  }
  await ensureContentHelper(tab.id);
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (method, callArgs) => {
      const helper = globalThis.__SKYFALL_DOM_HELPER__;
      if (!helper || typeof helper[method] !== "function") {
        return { ok: false, error: "Helper unavailable" };
      }
      return helper[method](...callArgs);
    },
    args: [fnName, args],
  });
  const res = (results && results[0] && results[0].result) || { ok: false, error: "No script result" };
  return {
    ...res,
    tab: mapTab(tab),
    backgroundTab: !tab.active,
  };
}

async function snapshotBrowserState() {
  const tabs = (await chrome.tabs.query({ lastFocusedWindow: true })).sort((a, b) => a.index - b.index);
  const groupMap = new Map();
  if (chrome.tabGroups && typeof chrome.tabGroups.query === "function") {
    try {
      const groups = await chrome.tabGroups.query({});
      for (const g of groups) {
        groupMap.set(g.id, {
          id: g.id,
          title: g.title || "",
          color: g.color || "blue",
          collapsed: Boolean(g.collapsed),
        });
      }
    } catch {}
  }

  const safeTabs = [];
  const usedGroups = new Map();
  for (const t of tabs) {
    const url = String(t.url || "").trim();
    if (!/^https?:\/\//i.test(url)) continue;
    let groupKey = null;
    if (typeof t.groupId === "number" && t.groupId >= 0 && groupMap.has(t.groupId)) {
      const g = groupMap.get(t.groupId);
      groupKey = `${g.title || "Group"}::${g.color || "blue"}`;
      if (!usedGroups.has(groupKey)) {
        usedGroups.set(groupKey, { key: groupKey, title: g.title || "", color: g.color || "blue", collapsed: g.collapsed });
      }
    }
    safeTabs.push({
      url,
      title: String(t.title || "").slice(0, 120),
      pinned: Boolean(t.pinned),
      active: Boolean(t.active),
      groupKey,
    });
  }

  return {
    ok: true,
    tabs: safeTabs.slice(0, 40),
    groups: [...usedGroups.values()],
    count: safeTabs.length,
  };
}

async function restoreBrowserState({ tabs = [], groups = [] } = {}) {
  const existing = await chrome.tabs.query({ lastFocusedWindow: true });
  const existingByUrl = new Map();
  for (const t of existing) {
    const norm = String(t.url || "").split("#")[0];
    if (norm && !existingByUrl.has(norm)) existingByUrl.set(norm, t);
  }

  const groupMeta = new Map();
  for (const g of Array.isArray(groups) ? groups : []) {
    if (g && g.key) groupMeta.set(g.key, g);
  }

  let openedCount = 0;
  let reusedCount = 0;
  const tabsByGroupKey = new Map();

  for (const item of (Array.isArray(tabs) ? tabs : []).slice(0, 40)) {
    const rawUrl = String((item && item.url) || "").trim();
    if (!/^https?:\/\//i.test(rawUrl)) continue;
    const norm = rawUrl.split("#")[0];
    let tab = existingByUrl.get(norm) || null;
    if (tab) {
      reusedCount++;
    } else {
      tab = await chrome.tabs.create({ url: rawUrl, active: Boolean(item.active), pinned: Boolean(item.pinned) });
      existingByUrl.set(norm, tab);
      openedCount++;
    }
    if (item.groupKey && tab && tab.id) {
      if (!tabsByGroupKey.has(item.groupKey)) tabsByGroupKey.set(item.groupKey, []);
      tabsByGroupKey.get(item.groupKey).push(tab.id);
    }
  }

  let groupsRestored = 0;
  for (const [key, tabIds] of tabsByGroupKey.entries()) {
    if (!tabIds.length) continue;
    try {
      const groupId = await chrome.tabs.group({ tabIds });
      const meta = groupMeta.get(key) || { title: key.split("::")[0], color: "blue", collapsed: false };
      if (chrome.tabGroups && chrome.tabGroups.update) {
        await chrome.tabGroups.update(groupId, {
          title: String(meta.title || "").slice(0, 24),
          color: meta.color || "blue",
          collapsed: Boolean(meta.collapsed),
        });
      }
      groupsRestored++;
    } catch {}
  }

  return { ok: true, openedCount, reusedCount, groupsRestored };
}

async function handleRpc(method, params = {}) {
  const t0 = performance.now();

  if (method === "ping") {
    const tabs = await chrome.tabs.query({});
    return { ok: true, pong: true, tabsCount: tabs.length, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.list") {
    const queryObj = params.currentWindowOnly ? { lastFocusedWindow: true } : {};
    const tabs = (await chrome.tabs.query(queryObj)).sort((a, b) => (a.windowId - b.windowId) || (a.index - b.index));
    const mapped = tabs.map(mapTab);
    return { ok: true, tabs: mapped, count: mapped.length, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.snapshot") {
    const snap = await snapshotBrowserState();
    return { ...snap, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.restore") {
    const res = await restoreBrowserState(params);
    return { ...res, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.close") {
    const tabs = (await chrome.tabs.query({ lastFocusedWindow: true })).sort((a, b) => a.index - b.index);
    const toClose = [];
    if (params.duplicates) {
      const seen = new Set();
      for (const t of tabs) {
        const key = (t.url || "").split("#")[0];
        if (!key) continue;
        if (seen.has(key) && !t.pinned) toClose.push(t);
        else seen.add(key);
      }
    } else if (params.activeOnly) {
      const active = tabs.find((t) => t.active);
      if (active) toClose.push(active);
    } else if (Number.isInteger(params.keepFirst)) {
      for (let i = params.keepFirst; i < tabs.length; i++) {
        if (!tabs[i].pinned) toClose.push(tabs[i]);
      }
    } else if (Number.isInteger(params.index)) {
      const match = tabs[params.index - 1];
      if (match) toClose.push(match);
    } else if (Array.isArray(params.indices)) {
      for (const idx of params.indices) {
        const match = tabs[idx - 1];
        if (match && !toClose.includes(match)) toClose.push(match);
      }
    } else if (params.query) {
      const q = String(params.query).toLowerCase();
      for (const t of tabs) {
        if (`${t.title || ""} ${t.url || ""}`.toLowerCase().includes(q)) toClose.push(t);
      }
    }
    const ids = toClose.map((t) => t.id).filter(Boolean);
    if (ids.length) await chrome.tabs.remove(ids);
    const remaining = (await chrome.tabs.query({ lastFocusedWindow: true })).sort((a, b) => a.index - b.index).map(mapTab);
    return {
      ok: true,
      closedCount: ids.length,
      closedTitles: toClose.map((t) => t.title || t.url || ""),
      remainingTabs: remaining,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  if (method === "tabs.select") {
    const tabs = (await chrome.tabs.query({ lastFocusedWindow: true })).sort((a, b) => a.index - b.index);
    let target = null;
    if (Number.isInteger(params.index)) {
      target = tabs[params.index - 1] || null;
    } else if (params.query) {
      const q = String(params.query).toLowerCase();
      target =
        tabs.find((t) => {
          const title = String(t.title || "").toLowerCase();
          const url = String(t.url || "").toLowerCase();
          if (title.includes(q)) return true;
          if (url && !INTERNAL_URL_RX.test(url) && url.includes(q)) return true;
          return false;
        }) || null;
    }
    if (!target) return { ok: false, error: "Matching tab not found." };
    await chrome.tabs.update(target.id, { active: true });
    if (target.windowId) {
      try {
        await chrome.windows.update(target.windowId, { focused: true });
      } catch {}
    }
    return { ok: true, tab: mapTab({ ...target, active: true }), elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.group") {
    const q = String(params.query || "").trim().toLowerCase();
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
    const matched = q
      ? tabs.filter((t) => `${t.title || ""} ${t.url || ""}`.toLowerCase().includes(q))
      : tabs.filter((t) => !t.pinned);
    const ids = matched.map((t) => t.id).filter(Boolean);
    if (!ids.length) return { ok: false, error: `No tabs matched "${q}"` };
    const groupId = await chrome.tabs.group({ tabIds: ids });
    if (chrome.tabGroups && chrome.tabGroups.update) {
      await chrome.tabGroups.update(groupId, {
        title: (params.title || params.query || "Skyfall").slice(0, 24),
        color: params.color || "blue",
      });
    }
    return { ok: true, groupId, groupedCount: ids.length, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.mute") {
    const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
    const q = String(params.query || "").trim().toLowerCase();
    const target = q
      ? tabs.find((t) => `${t.title || ""} ${t.url || ""}`.toLowerCase().includes(q))
      : tabs.find((t) => t.audible) || tabs.find((t) => t.active);
    if (!target) return { ok: false, error: "No tab to mute." };
    const nextMuted = typeof params.muted === "boolean" ? params.muted : !(target.mutedInfo && target.mutedInfo.muted);
    await chrome.tabs.update(target.id, { muted: nextMuted });
    return { ok: true, title: target.title || "", muted: nextMuted, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "tabs.open") {
    const raw = String(params.url || "").trim();
    if (raw && !/^https?:\/\//i.test(raw)) {
      return { ok: false, error: "Only http/https URLs are allowed." };
    }
    const active = params.active !== false && params.background !== true;
    let created = null;
    try {
      created = await chrome.tabs.create(raw ? { url: raw, active } : { active });
    } catch {
      // No browser window open yet inside Chrome background mode — create a fresh normal window.
      const win = await chrome.windows.create(raw ? { url: raw, focused: active } : { focused: active });
      created = (win && Array.isArray(win.tabs) && win.tabs[0]) || null;
    }
    if (!created) return { ok: false, error: "Failed to open browser tab." };
    if (active && created.windowId) {
      try {
        await chrome.windows.update(created.windowId, { focused: true, drawAttention: false });
      } catch {}
    }
    return {
      ok: true,
      tab: mapTab(created),
      windowId: created.windowId || null,
      elapsedMs: Math.round(performance.now() - t0),
    };
  }

  if (method === "tabs.goto") {
    const raw = String(params.url || "").trim();
    if (!/^https?:\/\//i.test(raw)) return { ok: false, error: "Only http/https URLs are allowed." };
    if (params.newTab) {
      const created = await chrome.tabs.create({ url: raw, active: params.background !== true });
      return { ok: true, tab: mapTab(created), elapsedMs: Math.round(performance.now() - t0) };
    }
    const target = await resolveTargetTab(params);
    if (!target) {
      const created = await chrome.tabs.create({ url: raw, active: params.background !== true });
      return { ok: true, tab: mapTab(created), elapsedMs: Math.round(performance.now() - t0) };
    }
    const updated = await chrome.tabs.update(target.id, { url: raw });
    return { ok: true, tab: mapTab(updated), backgroundTab: !target.active, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "dom.inspect") {
    const res = await runInTargetTab(params, "inspect", [params.limit || 50]);
    return { ...res, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "dom.read") {
    const res = await runInTargetTab(params, "read", [params.maxChars || 2200]);
    return { ...res, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "dom.read_clean") {
    const res = await runInTargetTab(params, "readClean", [params.maxChars || 12000]);
    return { ...res, elapsedMs: Math.round(performance.now() - t0) };
  }

  if (method === "dom.act") {
    const res = await runInTargetTab(params, "act", [params]);
    return { ...res, elapsedMs: Math.round(performance.now() - t0) };
  }

  return { ok: false, error: `Unknown method: ${method}` };
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    connectBridge();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(12000, Math.round(reconnectDelayMs * 1.4));
}

async function discoverViaNativeHost() {
  if (!chrome.runtime || typeof chrome.runtime.sendNativeMessage !== "function") return null;
  try {
    const res = await chrome.runtime.sendNativeMessage("com.skyfall.bridge", { type: "get_pair" });
    if (res && res.ok && res.port && res.token) {
      await savePairConfig({ port: res.port, token: res.token });
      return { port: Number(res.port), token: String(res.token) };
    }
  } catch {}
  return null;
}

async function connectBridge() {
  let cfg = await loadPairConfig();
  if (!cfg) {
    cfg = await discoverViaNativeHost();
  }
  if (!cfg) {
    connectedState = { connected: false, port: null, lastError: "Not paired yet", connectedAt: null };
    return;
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;

  try {
    const url = `ws://127.0.0.1:${cfg.port}/ext?token=${encodeURIComponent(cfg.token)}`;
    const sock = new WebSocket(url);
    ws = sock;

    sock.addEventListener("open", async () => {
      reconnectDelayMs = 1500;
      const tabs = await chrome.tabs.query({});
      connectedState = { connected: true, port: cfg.port, lastError: "", connectedAt: Date.now() };
      sendWs({ type: "hello", browser: "chrome", version: chrome.runtime.getManifest().version, tabsCount: tabs.length });
    });

    sock.addEventListener("message", async (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data || ""));
      } catch {
        return;
      }
      if (!msg || !msg.id || !msg.method) return;
      try {
        const result = await handleRpc(msg.method, msg.params || {});
        sendWs({ id: msg.id, ok: Boolean(result && result.ok !== false), result });
      } catch (err) {
        sendWs({ id: msg.id, ok: false, error: String((err && err.message) || err) });
      }
    });

    sock.addEventListener("close", () => {
      if (ws === sock) ws = null;
      connectedState = { ...connectedState, connected: false };
      discoverViaNativeHost().catch(() => {});
      scheduleReconnect();
    });

    sock.addEventListener("error", () => {
      connectedState = { ...connectedState, connected: false, lastError: "Waiting for Skyfall Desktop" };
    });
  } catch (err) {
    connectedState = { connected: false, port: cfg.port, lastError: String(err.message || err), connectedAt: null };
    scheduleReconnect();
  }
}

chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) connectBridge();
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === "get_status") {
    loadPairConfig().then((cfg) => {
      sendResponse({ ...connectedState, paired: Boolean(cfg), port: cfg ? cfg.port : null });
    });
    return true;
  }
  if (msg && msg.type === "pair") {
    savePairConfig({ port: msg.port, token: msg.token }).then(() => {
      try { ws && ws.close(); } catch {}
      ws = null;
      reconnectDelayMs = 1500;
      connectBridge().then(() => sendResponse({ ok: true }));
    });
    return true;
  }
  return false;
});

connectBridge();
