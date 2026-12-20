"use strict";

/**
 * Lane 2: Live Browser CDP Engine (Loopback 127.0.0.1 ONLY).
 * - Discovers Chrome / Edge / Brave tabs on 127.0.0.1:<port>
 * - 1-click isolated CDP browser launch (won't collide with user's daily profile)
 * - Extracts interactive DOM elements (@1..@N) + password_rects (never reads password values)
 * - Executes exact DOM click / focus / fill / goto / read by @N OR fuzzy text label in ~15ms
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const WebSocket = require("ws");
const { evaluatePrivacyShield } = require("./privacy-shield");

function assertLoopbackCdpUrl(rawUrl, allowedProtocols = ["http:", "ws:"]) {
  let u;
  try {
    u = new URL(String(rawUrl || ""));
  } catch {
    throw new Error("Invalid CDP URL");
  }
  if (!allowedProtocols.includes(u.protocol)) {
    throw new Error(`Unsupported CDP protocol: ${u.protocol}`);
  }
  if (u.username || u.password) {
    throw new Error("Credentials in CDP URL are forbidden");
  }
  const host = (u.hostname || "").toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]" && host !== "::1") {
    throw new Error(`CDP is restricted to loopback hosts; refused ${host}`);
  }
  return u.toString();
}

function discoverTabs(port = 9222, timeoutMs = 1500) {
  const p = Math.max(1, Math.min(65535, Number(port) || 9222));
  return new Promise((resolve) => {
    const req = http.get({ hostname: "127.0.0.1", port: p, path: "/json/list", timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const rows = JSON.parse(body);
          const tabs = Array.isArray(rows)
            ? rows
                .filter((r) => r && r.type === "page" && typeof r.webSocketDebuggerUrl === "string")
                .map((r) => {
                  try {
                    const wsUrl = assertLoopbackCdpUrl(r.webSocketDebuggerUrl, ["ws:"]);
                    return {
                      id: String(r.id || ""),
                      title: String(r.title || "").slice(0, 140),
                      url: String(r.url || "").slice(0, 512),
                      wsUrl,
                    };
                  } catch {
                    return null;
                  }
                })
                .filter(Boolean)
            : [];
          resolve({ ok: true, port: p, tabs });
        } catch {
          resolve({ ok: false, port: p, tabs: [] });
        }
      });
    });
    req.on("error", () => resolve({ ok: false, port: p, tabs: [] }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, port: p, tabs: [] });
    });
  });
}

function cdpEval(wsUrl, expression, timeoutMs = 4000) {
  const safeUrl = assertLoopbackCdpUrl(wsUrl, ["ws:"]);
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(safeUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error("CDP evaluation timed out"));
      }
    }, timeoutMs);

    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: false },
        })
      );
    });
    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
      if (msg.id !== 1) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (msg.error) return reject(new Error(msg.error.message || "CDP error"));
      if (msg.result && msg.result.exceptionDetails) {
        return reject(new Error("CDP JS exception"));
      }
      resolve(msg.result && msg.result.result ? msg.result.result.value : null);
    });
    ws.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

function cdpNavigate(wsUrl, targetUrl, timeoutMs = 4000) {
  const safeUrl = assertLoopbackCdpUrl(wsUrl, ["ws:"]);
  const dest = String(targetUrl || "").trim();
  if (!/^https?:\/\//i.test(dest)) {
    return Promise.reject(new Error("CDP goto only allows http:// or https:// URLs"));
  }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(safeUrl);
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error("CDP navigate timed out"));
      }
    }, timeoutMs);
    ws.on("open", () => {
      ws.send(JSON.stringify({ id: 1, method: "Page.navigate", params: { url: dest } }));
    });
    ws.on("message", (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString("utf8")); } catch { return; }
      if (msg.id !== 1) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (msg.error) return reject(new Error(msg.error.message || "CDP navigate failed"));
      resolve({ ok: true, url: dest });
    });
    ws.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

function buildInspectJs(maxElements = 100) {
  const cap = Math.max(1, Math.min(200, Number(maxElements) || 100));
  return `(() => {
    const MAX = ${cap};
    const isPwd = (el) => {
      if (!el || el.nodeType !== 1) return false;
      if ((el.tagName || '').toLowerCase() !== 'input') return false;
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      return t === 'password' || ac.includes('password') || ac.includes('one-time-code');
    };
    const passwordRects = [];
    for (const el of document.querySelectorAll('input')) {
      if (!isPwd(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 1 && r.height >= 1) {
        passwordRects.push({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });
      }
    }
    const sel = 'button,a[href],input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="switch"],[contenteditable="true"]';
    const elements = [];
    let idx = 0;
    for (const el of document.querySelectorAll(sel)) {
      if (elements.length >= MAX) break;
      if (isPwd(el)) continue;
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) continue;
      idx++;
      el.setAttribute('data-skyfall-dom', String(idx));
      const tag = el.tagName.toLowerCase();
      const role = (el.getAttribute('role') || tag).toLowerCase();
      const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.innerText || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 96);
      elements.push({
        n: idx, role, tag, name,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
        cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2)
      });
    }
    return {
      title: document.title || '',
      url: location.href || '',
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      elements,
      passwordRects
    };
  })()`;
}

function buildDomActJs({ action, id, query, text }) {
  const payload = JSON.stringify({ action, id: id || 0, query: (query || "").toLowerCase(), text });
  return `(() => {
    const req = ${payload};
    const isPwd = (el) => {
      if (!el || (el.tagName || '').toLowerCase() !== 'input') return false;
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
      return t === 'password' || ac.includes('password') || ac.includes('one-time-code');
    };
    let el = null;
    if (req.id > 0) {
      el = document.querySelector('[data-skyfall-dom="' + req.id + '"]');
    } else if (req.query) {
      const sel = 'button,a[href],input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[contenteditable="true"]';
      let bestScore = 0;
      for (const cand of document.querySelectorAll(sel)) {
        if (isPwd(cand)) continue;
        const st = window.getComputedStyle(cand);
        if (st.display === 'none' || st.visibility === 'hidden') continue;
        const label = (cand.getAttribute('aria-label') || cand.getAttribute('placeholder') || cand.getAttribute('title') || cand.innerText || cand.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().toLowerCase();
        if (!label) continue;
        let sc = 0;
        if (label === req.query) sc = 100;
        else if (label.startsWith(req.query)) sc = 85;
        else if (label.includes(req.query)) sc = 70;
        if (sc > bestScore) { bestScore = sc; el = cand; }
      }
    }
    if (!el) return { ok: false, error: 'dom_target_not_found' };
    if (isPwd(el)) return { ok: false, error: 'password_field_blocked' };
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return { ok: false, error: 'element_disabled' };
    const matchedName = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    if (req.action === 'focus') {
      el.focus();
      return { ok: true, action: 'focus', matchedName };
    }
    if (req.action === 'click') {
      el.focus();
      el.click();
      return { ok: true, action: 'click', matchedName };
    }
    if (req.action === 'fill') {
      if (typeof req.text !== 'string') return { ok: false, error: 'missing_text' };
      el.focus();
      const tag = el.tagName.toLowerCase();
      if ('value' in el) {
        const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, req.text);
        else el.value = req.text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.isContentEditable) {
        el.textContent = req.text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        return { ok: false, error: 'not_editable' };
      }
      return { ok: true, action: 'fill', matchedName };
    }
    return { ok: false, error: 'unsupported_action' };
  })()`;
}

function findBrowserExe(preferred = "chrome") {
  const candidates =
    preferred === "edge"
      ? [
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        ]
      : [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function launchCdpBrowser({ browser = "chrome", port = 9222, url = "about:blank" } = {}) {
  const exe = findBrowserExe(browser);
  if (!exe) return { ok: false, error: "Chrome or Edge executable not found on this machine" };
  const p = Math.max(1024, Math.min(65535, Number(port) || 9222));
  const profileDir = path.join(os.tmpdir(), `skyfall-cdp-profile-${p}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const cleanEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
  }
  const child = spawn(
    exe,
    [
      `--remote-debugging-port=${p}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      url,
    ],
    { detached: true, stdio: "ignore", env: cleanEnv }
  );
  child.unref();
  return { ok: true, exe, port: p, profileDir };
}

function tabReadBlock(tab, cfg) {
  const shield = evaluatePrivacyShield({
    windowTitle: tab.title,
    incognitoShield: cfg.incognitoShield !== false,
    shieldEnabled: cfg.privacyShield !== false,
  });
  return shield.shielded ? { ok: false, ...shield, error: shield.reason } : null;
}

async function inspectActiveTab(port = 9222, cfg = {}) {
  const disc = await discoverTabs(port);
  if (!disc.ok || !disc.tabs.length) return { ok: false, error: "no_cdp_tabs" };
  const tab = disc.tabs[0];
  const blocked = tabReadBlock(tab, cfg);
  if (blocked) return blocked;
  const data = await cdpEval(tab.wsUrl, buildInspectJs(100));
  return { ok: true, tab, ...data };
}

async function actActiveTab(port = 9222, { action, id, query, text, url }, cfg = {}) {
  const disc = await discoverTabs(port);
  if (!disc.ok || !disc.tabs.length) return { ok: false, error: "no_cdp_tabs" };
  const tab = disc.tabs[0];
  if (action === "goto") {
    return cdpNavigate(tab.wsUrl, url);
  }
  const blocked = tabReadBlock(tab, cfg);
  if (blocked) return blocked;
  if (action === "read") {
    const textVal = await cdpEval(
      tab.wsUrl,
      `({ title: document.title, url: location.href, text: (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 1200) })`
    );
    return { ok: true, ...textVal };
  }
  return cdpEval(tab.wsUrl, buildDomActJs({ action, id, query, text }));
}

module.exports = {
  assertLoopbackCdpUrl,
  discoverTabs,
  cdpEval,
  cdpNavigate,
  inspectActiveTab,
  actActiveTab,
  launchCdpBrowser,
  buildDomActJs,
};
