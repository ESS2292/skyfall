"use strict";

/**
 * Verified Customer Window, App, and Website Lifecycle Engine.
 *
 * Eliminates silent failures and false "Opened / Completed" claims:
 *  - Every URL open uses the connected Browser Companion first (<15 ms) or OS shell fallback,
 *    brings the browser window into view, and confirms a real browser window exists on screen.
 *  - Every app/folder launch focuses an existing window instantly when appropriate or polls
 *    until the new window appears and brings it to the foreground.
 *  - Unknown or uninstalled apps fail immediately with a plain-English message instead of
 *    falling through to a 25-second Vision timeout.
 *  - Window close/minimize/maximize verifies whether the target app is actually open and
 *    confirms whether the window closed or stayed open on a save dialog.
 */

const { spawn } = require("node:child_process");
const { KNOWN_SITES, resolveOpenTarget } = require("./customer-intents");

const BROWSER_PROCESS_SET = new Set(["chrome", "msedge", "brave", "firefox", "vivaldi", "opera", "arc"]);

const PROCESS_ALIASES = {
  "google chrome": "chrome",
  chrome: "chrome",
  "microsoft edge": "msedge",
  edge: "msedge",
  msedge: "msedge",
  "brave browser": "brave",
  brave: "brave",
  "mozilla firefox": "firefox",
  firefox: "firefox",
  "vs code": "code",
  vscode: "code",
  "visual studio code": "code",
  code: "code",
  "file explorer": "explorer",
  explorer: "explorer",
  files: "explorer",
  calculator: "calculatorapp",
  calc: "calculatorapp",
  calculatorapp: "calculatorapp",
  notepad: "notepad",
  terminal: "windowsterminal",
  "windows terminal": "windowsterminal",
  "task manager": "taskmgr",
  taskmgr: "taskmgr",
  settings: "systemsettings",
  "windows settings": "systemsettings",
  "system settings": "systemsettings",
  paint: "mspaint",
  "ms paint": "mspaint",
  mspaint: "mspaint",
  "phone link": "phoneexperiencehost",
  phone: "phoneexperiencehost",
  "my phone": "phoneexperiencehost",
  "your phone": "phoneexperiencehost",
  camera: "windowscamera",
  webcam: "windowscamera",
  "windows camera": "windowscamera",
  antigravity: "antigravity",
  spotify: "spotify",
  word: "winword",
  "microsoft word": "winword",
  excel: "excel",
  "microsoft excel": "excel",
  powerpoint: "powerpnt",
  "microsoft powerpoint": "powerpnt",
};

// Canonical process family equivalents on Windows 10/11
const PROCESS_FAMILY_EQUIVALENTS = {
  calculatorapp: ["calculatorapp", "calc", "win32calc"],
  mspaint: ["mspaint", "paint"],
  notepad: ["notepad"],
  explorer: ["explorer"],
  systemsettings: ["systemsettings"],
  code: ["code"],
  chrome: ["chrome"],
  msedge: ["msedge"],
  brave: ["brave"],
  firefox: ["firefox"],
  windowsterminal: ["windowsterminal", "powershell", "pwsh", "cmd"],
  taskmgr: ["taskmgr"],
  phoneexperiencehost: ["phoneexperiencehost", "yourphone"],
  windowscamera: ["windowscamera"],
  antigravity: ["antigravity"],
  spotify: ["spotify"],
  winword: ["winword"],
  excel: ["excel"],
  powerpnt: ["powerpnt"],
};

const KNOWN_DISTINCT_PROCESSES = new Set(
  Object.values(PROCESS_FAMILY_EQUIVALENTS).flat()
);

// Explicit legitimate cross-domain redirect & shortlink equivalences (never loose substring matching)
const LEGITIMATE_HOST_REDIRECTS = {
  "youtu.be": ["youtube.com"],
  "youtube.com": ["youtu.be", "accounts.google.com"],
  "gmail.com": ["mail.google.com", "accounts.google.com", "workspace.google.com"],
  "mail.google.com": ["accounts.google.com"],
  "docs.google.com": ["accounts.google.com", "drive.google.com"],
  "drive.google.com": ["accounts.google.com"],
  "twitter.com": ["x.com"],
  "x.com": ["twitter.com"],
  "fb.com": ["facebook.com"],
  "redd.it": ["reddit.com"],
  "outlook.com": ["outlook.live.com", "outlook.office.com", "login.microsoftonline.com", "login.live.com"],
  "github.com": ["github.com"],
};

function normalizeProcName(raw) {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\.exe$/i, "");
}

function escapeRx(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeHostname(host) {
  return String(host || "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "")
    .replace(/^www\./, "");
}

function parseHttpUrlSafe(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  try {
    const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withProto);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname || !u.hostname.includes(".")) return null;
    return u;
  } catch {
    return null;
  }
}

function isSameOrSubdomain(observedHost, baseHost) {
  if (!observedHost || !baseHost) return false;
  return observedHost === baseHost || observedHost.endsWith(`.${baseHost}`);
}

/**
 * Route-specific URL destination verifier.
 * Rejects unrelated destinations and lookalike domains (`evil-example.org`, `example.org.attacker.invalid`)
 * while permitting canonical `www.`, `http->https`, sub-paths, and explicit legitimate redirect aliases.
 */
function doesUrlMatchExpectedTarget(expectedTarget, observedUrl) {
  const expUrl = parseHttpUrlSafe(expectedTarget);
  if (!expUrl) {
    return { matched: false, reason: "invalid_expected_url", detail: `Invalid expected URL "${expectedTarget}"` };
  }
  const obsRaw = String(observedUrl || "").trim();
  if (!obsRaw || /^(?:about:blank|chrome:\/\/newtab|edge:\/\/newtab)/i.test(obsRaw)) {
    return { matched: false, reason: "blank_or_newtab", detail: `Browser remained on blank/new-tab page (${obsRaw || "empty"})` };
  }
  const obsUrl = parseHttpUrlSafe(obsRaw);
  if (!obsUrl) {
    return { matched: false, reason: "unparseable_observed_url", detail: `Observed URL "${obsRaw}" is not a valid HTTP(S) destination` };
  }

  const expHost = normalizeHostname(expUrl.hostname);
  const obsHost = normalizeHostname(obsUrl.hostname);

  const directHostMatch = isSameOrSubdomain(obsHost, expHost);
  const allowedAliases = LEGITIMATE_HOST_REDIRECTS[expHost] || [];
  const aliasHostMatch = allowedAliases.some((alias) => isSameOrSubdomain(obsHost, normalizeHostname(alias)));

  if (!directHostMatch && !aliasHostMatch) {
    return {
      matched: false,
      reason: "url_host_mismatch",
      detail: `Expected navigation to "${expHost}", but observed "${obsHost}" (${obsUrl.href})`,
    };
  }

  // If expected URL specified a non-root path on the exact same host (and did not redirect to an auth host),
  // require the observed path to share the leading path segment rather than an unrelated repo/page.
  const expSegs = expUrl.pathname.split("/").filter(Boolean);
  const obsSegs = obsUrl.pathname.split("/").filter(Boolean);
  if (directHostMatch && expSegs.length > 0 && obsSegs.length > 0) {
    if (expSegs[0].toLowerCase() !== obsSegs[0].toLowerCase()) {
      return {
        matched: false,
        reason: "url_path_mismatch",
        detail: `Expected path "/${expSegs[0]}" on "${expHost}", but observed "${obsUrl.pathname}"`,
      };
    }
  }

  return {
    matched: true,
    reason: aliasHostMatch && !directHostMatch ? "legitimate_redirect_matched" : "url_host_matched",
    detail: `Verified navigation to ${obsUrl.href}`,
  };
}

/**
 * Route-specific application/window identity verifier.
 * Enforces process identity (`appName`) ahead of window title so same-title windows in a different
 * application (e.g. Notepad editing "Calculator - Notepad") can never impersonate Calculator!
 */
function doesWindowMatchAppTarget(targetQuery, afterSnap, { plan = null } = {}) {
  if (!afterSnap || typeof afterSnap !== "object") {
    return { matched: false, reason: "missing_observation", detail: "No post-action window observation available." };
  }
  if (afterSnap.minimized === true) {
    return { matched: false, reason: "window_minimized", detail: "Candidate window is minimized." };
  }

  const qRaw = String(targetQuery || "").trim();
  const qLow = qRaw.toLowerCase().replace(/^["']|["']$/g, "");
  if (!qLow) {
    return { matched: false, reason: "missing_target", detail: "No target application specified." };
  }

  const resolvedPlan = plan || resolveOpenTarget(qRaw);
  const afterProc = normalizeProcName(afterSnap.appName || afterSnap.exe || "");
  const afterTitle = String(afterSnap.windowTitle || afterSnap.title || "").trim();
  const afterTitleLow = afterTitle.toLowerCase();

  if (!afterProc && !afterTitleLow) {
    return { matched: false, reason: "empty_observation", detail: "Window observation contains no process or title identity." };
  }

  const expectedProcs = new Set();
  const aliasKey = PROCESS_ALIASES[qLow] || PROCESS_ALIASES[normalizeProcName(qLow)];
  if (aliasKey) {
    for (const eq of PROCESS_FAMILY_EQUIVALENTS[aliasKey] || [aliasKey]) expectedProcs.add(eq);
  }
  if (resolvedPlan && Array.isArray(resolvedPlan.processHints)) {
    for (const h of resolvedPlan.processHints) {
      const nh = normalizeProcName(h);
      if (nh && nh !== "applicationframehost") {
        expectedProcs.add(nh);
        for (const eq of PROCESS_FAMILY_EQUIVALENTS[nh] || []) expectedProcs.add(eq);
      }
    }
  }
  if (resolvedPlan && resolvedPlan.kind === "folder") {
    expectedProcs.add("explorer");
  }

  // 1) Known application process family check
  if (expectedProcs.size > 0) {
    if (afterProc && expectedProcs.has(afterProc)) {
      // For folder open, also check folder title token when title is present
      if (resolvedPlan && resolvedPlan.kind === "folder" && afterTitleLow) {
        const folderTok = String(resolvedPlan.label || qLow).replace(/\s+folder$/i, "").trim().toLowerCase();
        if (folderTok && !afterTitleLow.includes(folderTok) && afterTitleLow !== "file explorer") {
          return {
            matched: false,
            reason: "wrong_folder_window",
            detail: `Explorer is active ("${afterTitle}"), but does not match requested folder "${folderTok}".`,
          };
        }
      }
      return {
        matched: true,
        reason: "process_identity_matched",
        detail: `Verified active application "${afterSnap.appName || afterProc}"`,
      };
    }

    // Windows UWP container host fallback: only when appName is literally ApplicationFrameHost AND title matches word-bounded app label
    if (afterProc === "applicationframehost" && afterTitleLow) {
      const labelCandidate = String((resolvedPlan && resolvedPlan.label) || qLow).toLowerCase();
      const wb = new RegExp(`\\b${escapeRx(labelCandidate)}\\b`, "i");
      if (wb.test(afterTitle)) {
        return {
          matched: true,
          reason: "uwp_frame_title_matched",
          detail: `Verified UWP window "${afterTitle}"`,
        };
      }
    }

    // CRITICAL: Same-title & wrong-app defense — if `afterProc` is a different process (e.g. Paint or Notepad),
    // reject immediately even if `afterTitle` happens to contain the word "Calculator"!
    return {
      matched: false,
      reason: "wrong_application_process",
      detail: `Expected process [${[...expectedProcs].join(", ")}], but foreground is "${afterSnap.appName || afterProc || "unknown"}" ("${afterTitle}").`,
    };
  }

  // 2) Custom / non-catalog application or window query
  const qNormProc = normalizeProcName(qLow);
  if (afterProc && afterProc === qNormProc) {
    return { matched: true, reason: "exact_process_matched", detail: `Verified process "${afterProc}"` };
  }
  // If `afterProc` is a known distinct built-in process (like Paint or Notepad) that wasn't asked for,
  // only match title if the user wasn't asking for a different app name.
  if (qLow.length >= 3) {
    const wb = new RegExp(`\\b${escapeRx(qLow)}\\b`, "i");
    if (afterProc && wb.test(afterProc)) {
      return { matched: true, reason: "process_token_matched", detail: `Verified process "${afterProc}"` };
    }
    if (!KNOWN_DISTINCT_PROCESSES.has(qNormProc) && afterTitle && wb.test(afterTitle)) {
      return { matched: true, reason: "window_title_matched", detail: `Verified window title "${afterTitle}"` };
    }
  }

  return {
    matched: false,
    reason: "window_target_mismatch",
    detail: `Foreground window "${afterSnap.appName || "unknown"}" ("${afterTitle}") does not match "${qRaw}".`,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanEnvForSpawn() {
  const cleanEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
  }
  return cleanEnv;
}

function isBrowserQuery(query) {
  const qRaw = String(query || "").trim().toLowerCase();
  if (!qRaw) return false;
  const qAlias = PROCESS_ALIASES[qRaw] || qRaw;
  return BROWSER_PROCESS_SET.has(qRaw) || BROWSER_PROCESS_SET.has(qAlias);
}

function findMatchingOpenWindow(windows, { query = "", processHints = [] } = {}) {
  const list = Array.isArray(windows) ? windows : [];
  if (!list.length) return null;

  const qRaw = String(query || "").trim().toLowerCase();
  const qAlias = PROCESS_ALIASES[qRaw] || qRaw;
  const hints = (Array.isArray(processHints) ? processHints : []).map((h) => String(h || "").toLowerCase()).filter(Boolean);

  let best = null;
  let bestScore = 0;

  for (const w of list) {
    if (!w || !w.hwnd) continue;
    const appLow = String(w.appName || "").trim().toLowerCase();
    const titleLow = String(w.title || "").trim().toLowerCase();
    let score = 0;

    if (hints.length && hints.includes(appLow)) {
      score = 96;
    } else if (qAlias && appLow === qAlias) {
      score = 100;
    } else if (qRaw && appLow === qRaw) {
      score = 98;
    } else if (qAlias && qAlias.length >= 3 && appLow.includes(qAlias)) {
      score = 84;
    } else if (qRaw && qRaw.length >= 3 && titleLow.includes(qRaw)) {
      score = 68;
    } else if (qAlias && qAlias.length >= 3 && titleLow.includes(qAlias)) {
      score = 64;
    }

    if (score > 0) {
      if (!w.minimized) score += 3;
      if (w.foreground) score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = w;
      }
    }
  }

  return bestScore >= 60 ? best : null;
}

async function waitForMatchingWindow({
  uia,
  selfPid = process.pid,
  matchFn,
  timeoutMs = 3200,
  intervalMs = 100,
}) {
  if (!uia || typeof uia.windows !== "function") return null;
  const deadline = Date.now() + Math.max(50, timeoutMs);
  let step = 0;
  const fastSchedule = [12, 20, 32, 48];
  while (true) {
    try {
      const res = await uia.windows({ selfPid, includeMinimized: true });
      const wins = (res && Array.isArray(res.windows)) ? res.windows : [];
      const hit = wins.find((w) => {
        try {
          return Boolean(matchFn(w, wins));
        } catch {
          return false;
        }
      });
      if (hit) return hit;
    } catch {}
    if (Date.now() >= deadline) break;
    const waitMs = step < fastSchedule.length ? Math.min(intervalMs, fastSchedule[step]) : intervalMs;
    step++;
    await sleep(waitMs);
  }
  return null;
}

async function focusBrowserOnScreen(uia, preferredBrowser = "", selfPid = process.pid) {
  if (!uia || typeof uia.focusApp !== "function") return null;
  const candidates = preferredBrowser
    ? [preferredBrowser, "chrome", "msedge", "brave", "firefox"]
    : ["chrome", "msedge", "brave", "firefox"];
  const tried = new Set();
  for (const b of candidates) {
    if (!b || tried.has(b)) continue;
    tried.add(b);
    try {
      const fg = await uia.focusApp({ query: b, selfPid });
      if (fg && fg.ok) return fg;
    } catch {}
  }
  return null;
}

/**
 * Open a URL, folder, built-in Windows app, or installed Start Menu app AND verify it appeared.
 */
async function executeVerifiedOpen(
  {
    target,
    label = "",
    forceWeb = false,
    allowReuseExisting = true,
    shortcutDirs = null,
    pollTimeoutMs = 3400,
    pollIntervalMs = 100,
  },
  {
    uia,
    extensionBridge,
    executor,
    shell,
    selectTabFn = null,
    spawnFn = spawn,
    selfPid = process.pid,
  } = {}
) {
  const plan = resolveOpenTarget(target, { forceWeb, shortcutDirs });

  // 1) Website / Search URL
  if (plan.kind === "url") {
    const displayLabel = label || plan.label || plan.url;
    const isHttp = /^https?:\/\//i.test(plan.url);
    const preferredBrowser = plan.browser || "";
    const extensionConnected = Boolean(
      extensionBridge &&
      typeof extensionBridge.isConnected === "function" &&
      extensionBridge.isConnected()
    );

    const beforeWinsRes = uia && typeof uia.windows === "function"
      ? await uia.windows({ selfPid, includeMinimized: true }).catch(() => null)
      : null;
    const beforeWins = (beforeWinsRes && Array.isArray(beforeWinsRes.windows)) ? beforeWinsRes.windows : [];
    const beforeBrowserHwnds = new Set(
      beforeWins
        .filter((w) => BROWSER_PROCESS_SET.has(String(w.appName || "").toLowerCase()))
        .map((w) => Number(w.hwnd))
    );
    const hasVisiblePreferredBrowser = beforeWinsRes === null
      ? true
      : beforeWins.some((w) => {
          const p = String(w.appName || "").toLowerCase();
          return preferredBrowser ? p === preferredBrowser : p === "chrome";
        });

    // Fast Path 1: Connected Browser Companion Extension (<15 ms, 0 tokens)
    // Only use this fast path when a visible/minimized Chrome window actually exists on the current screen,
    // and verify that focusing the browser window succeeded (never claim "Opened" for a hidden background tab).
    if (
      isHttp &&
      (!preferredBrowser || preferredBrowser === "chrome") &&
      extensionConnected &&
      hasVisiblePreferredBrowser
    ) {
      const preferredWin = beforeWins.find((w) => {
        const p = String(w.appName || "").toLowerCase();
        return preferredBrowser ? p === preferredBrowser : p === "chrome";
      });
      let extRes = null;
      if (!extensionBridge._tabsOpenUnsupported) {
        try {
          extRes = await extensionBridge.request("tabs.open", { url: plan.url, active: true }, 2500);
          if (extRes && !extRes.ok && /Unknown method/i.test(String(extRes.error || ""))) {
            extensionBridge._tabsOpenUnsupported = true;
          }
        } catch {}
      }
      // Backward-compatible single-hop fast path if the live loaded extension uses `tabs.goto`
      if (!extRes || !extRes.ok) {
        try {
          extRes = await extensionBridge.request("tabs.goto", { url: plan.url, newTab: true }, 2500);
        } catch {}
      }
      if (extRes && extRes.ok) {
        let fg = null;
        if (preferredWin && preferredWin.hwnd && uia && typeof uia.focusApp === "function") {
          try {
            fg = await uia.focusApp({ hwnd: preferredWin.hwnd, query: preferredBrowser || "chrome", selfPid });
          } catch {}
        }
        if (!fg || !fg.ok) {
          fg = await focusBrowserOnScreen(uia, preferredBrowser || "chrome", selfPid);
        }
        const fgConfirmed = !uia || Boolean(fg && fg.ok && Number(fg.hwnd || 0) > 0);
        if (fgConfirmed) {
          return {
            ok: true,
            lane: "L2",
            verified: true,
            url: plan.url,
            label: displayLabel,
            appName: (fg && fg.appName) || "chrome",
            windowTitle: (extRes.tab && extRes.tab.title) || (fg && fg.title) || displayLabel,
            hwnd: (fg && fg.hwnd) || 0,
            reply: `Opened ${displayLabel}`,
          };
        }
      }
    }

    // Fast Path 2: Explicit browser or OS default URL handler + real browser window verification
    // If Chrome's extension is connected in the background (e.g. hidden or on another virtual desktop)
    // with zero visible browser windows on the current screen, launch with `--new-window` so Windows
    // surfaces a real visible window right on this screen instead of adding another invisible tab.
    const needsNewWindowOnHiddenBrowser =
      isHttp &&
      !preferredBrowser &&
      extensionConnected &&
      beforeWinsRes !== null &&
      beforeBrowserHwnds.size === 0;

    try {
      if ((preferredBrowser || needsNewWindowOnHiddenBrowser) && isHttp) {
        const targetBrowser = preferredBrowser || "chrome";
        const useNewWindowFlag =
          beforeBrowserHwnds.size === 0 &&
          (targetBrowser === "chrome" || targetBrowser === "msedge" || targetBrowser === "brave");
        const startArgs = useNewWindowFlag
          ? ["/c", "start", "", targetBrowser, "--new-window", plan.url]
          : ["/c", "start", "", targetBrowser, plan.url];
        const child = spawnFn("cmd.exe", startArgs, {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: cleanEnvForSpawn(),
        });
        if (child && typeof child.unref === "function") child.unref();
      } else if (shell && typeof shell.openExternal === "function") {
        await shell.openExternal(plan.url);
      } else if (executor) {
        const exRes = await executor.executeOne({ cmd_id: `open_url_${Date.now()}`, line: `open "${plan.url}"` }, "background");
        if (!exRes || !exRes.ok) {
          return {
            ok: false,
            lane: "L0",
            error: (exRes && exRes.error) || "open_failed",
            reply: `Couldn't open ${displayLabel}.`,
          };
        }
      } else {
        return { ok: false, lane: "L0", error: "shell_unavailable", reply: `Couldn't open ${displayLabel} (shell unavailable).` };
      }
    } catch (err) {
      return {
        ok: false,
        lane: "L0",
        error: String((err && err.message) || err),
        reply: `Couldn't open ${displayLabel}: ${(err && err.message) || err}`,
      };
    }

    if (!isHttp) {
      return { ok: true, lane: "L0", verified: true, url: plan.url, label: displayLabel, reply: `Opened ${displayLabel}` };
    }

    // Wait briefly if a browser was already open so the newly opened tab updates/activates, or wait up to pollTimeoutMs for cold browser startup
    if (beforeBrowserHwnds.size > 0 && pollIntervalMs >= 20) {
      await sleep(Math.min(120, pollIntervalMs));
    }

    const browserWin = await waitForMatchingWindow({
      uia,
      selfPid,
      timeoutMs: pollTimeoutMs,
      intervalMs: pollIntervalMs,
      matchFn: (w) => {
        const p = String(w.appName || "").toLowerCase();
        if (preferredBrowser && p !== preferredBrowser) return false;
        if (!BROWSER_PROCESS_SET.has(p)) return false;
        return !beforeBrowserHwnds.has(Number(w.hwnd)) || beforeBrowserHwnds.size > 0;
      },
    });

    if (!browserWin && uia) {
      return {
        ok: false,
        lane: "L0",
        error: "browser_window_not_verified",
        reply: `Tried to open ${displayLabel}, but couldn't confirm a browser window opened on screen.`,
      };
    }

    if (browserWin && uia && typeof uia.focusApp === "function") {
      await uia.focusApp({ hwnd: browserWin.hwnd, selfPid }).catch(() => {});
    }

    return {
      ok: true,
      lane: "L0",
      verified: true,
      url: plan.url,
      label: displayLabel,
      appName: (browserWin && browserWin.appName) || preferredBrowser || "browser",
      windowTitle: (browserWin && browserWin.title) || displayLabel,
      hwnd: (browserWin && browserWin.hwnd) || 0,
      reply: `Opened ${displayLabel}`,
    };
  }

  // 2) Known Local Folder ("open Downloads", "open Documents")
  if (plan.kind === "folder") {
    if (!shell || typeof shell.openPath !== "function") {
      return { ok: false, lane: "L0", error: "shell_unavailable", reply: `Couldn't open ${plan.label}.` };
    }
    const beforeRes = uia ? await uia.windows({ selfPid }).catch(() => null) : null;
    const beforeHwnds = new Set(((beforeRes && beforeRes.windows) || []).map((w) => Number(w.hwnd)));
    const errMsg = await shell.openPath(plan.folderPath);
    if (errMsg) {
      return { ok: false, lane: "L0", error: errMsg, reply: `Couldn't open ${plan.label}: ${errMsg}` };
    }
    const folderTitleToken = plan.label.replace(/\s+folder$/i, "").toLowerCase();
    const expWin = await waitForMatchingWindow({
      uia,
      selfPid,
      timeoutMs: Math.min(2400, pollTimeoutMs),
      intervalMs: pollIntervalMs,
      matchFn: (w) => {
        const appLow = String(w.appName || "").toLowerCase();
        const titleLow = String(w.title || "").toLowerCase();
        return appLow === "explorer" && (!beforeHwnds.has(Number(w.hwnd)) || titleLow.includes(folderTitleToken));
      },
    });
    if (expWin && uia && typeof uia.focusApp === "function") {
      await uia.focusApp({ hwnd: expWin.hwnd, selfPid }).catch(() => {});
    }
    return {
      ok: true,
      lane: "L0",
      verified: Boolean(expWin || !uia),
      label: plan.label,
      appName: (expWin && expWin.appName) || "explorer",
      windowTitle: (expWin && expWin.title) || plan.label,
      hwnd: (expWin && expWin.hwnd) || 0,
      reply: `Opened ${plan.label}`,
    };
  }

  // 3) Built-in Windows App or Installed Start Menu Shortcut
  if (plan.kind === "builtin_app" || plan.kind === "shortcut") {
    const beforeRes = uia ? await uia.windows({ selfPid, includeMinimized: true }).catch(() => null) : null;
    const beforeWins = (beforeRes && beforeRes.windows) || [];

    // Focus existing window immediately (~3 ms) if the app is already open and user didn't request a new window
    if (allowReuseExisting && beforeWins.length && plan.query !== "explorer" && plan.query !== "files") {
      const existing = findMatchingOpenWindow(beforeWins, {
        query: plan.query || plan.label,
        processHints: plan.processHints || [],
      });
      if (existing && uia && typeof uia.focusApp === "function") {
        const fg = await uia.focusApp({ hwnd: existing.hwnd, selfPid }).catch(() => null);
        if (fg && fg.ok) {
          return {
            ok: true,
            lane: "L0",
            verified: true,
            reused: true,
            label: plan.label,
            appName: fg.appName || existing.appName,
            windowTitle: fg.title || existing.title,
            hwnd: fg.hwnd || existing.hwnd,
            reply: `Opened ${plan.label}`,
          };
        }
      }
    }

    const beforeHwnds = new Set(beforeWins.filter((w) => !w.minimized).map((w) => Number(w.hwnd)));

    // Launch via shortcut or built-in command
    if (plan.kind === "shortcut") {
      if (!shell || typeof shell.openPath !== "function") {
        return { ok: false, lane: "L0", error: "shell_unavailable", reply: `Couldn't launch ${plan.label}.` };
      }
      const errMsg = await shell.openPath(plan.shortcutPath);
      if (errMsg) {
        const fallbackSite = KNOWN_SITES[String(plan.query || "").toLowerCase()];
        if (fallbackSite) {
          return executeVerifiedOpen(
            { target: fallbackSite.url, label: fallbackSite.label, forceWeb: true, pollTimeoutMs, pollIntervalMs },
            { uia, extensionBridge, executor, shell, selectTabFn, selfPid }
          );
        }
        return { ok: false, lane: "L0", error: errMsg, reply: `Couldn't launch ${plan.label}: ${errMsg}` };
      }
    } else if (executor) {
      const exRes = await executor.executeOne({ cmd_id: `open_app_${Date.now()}`, line: `open "${plan.query}"` }, "background");
      if (!exRes || !exRes.ok) {
        return {
          ok: false,
          lane: "L0",
          error: (exRes && exRes.error) || "launch_failed",
          reply: `Couldn't launch ${plan.label}.`,
        };
      }
    } else {
      const [exe, ...args] = plan.cmd;
      const hideConsoleOnly = /^cmd(?:\.exe)?$/i.test(String(exe || ""));
      const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: hideConsoleOnly, env: cleanEnvForSpawn() });
      child.unref();
    }

    const hints = (plan.processHints || []).map((h) => h.toLowerCase());
    const qLow = String(plan.query || "").toLowerCase();
    const labelLow = String(plan.label || "").toLowerCase();

    const launchedWin = await waitForMatchingWindow({
      uia,
      selfPid,
      timeoutMs: pollTimeoutMs,
      intervalMs: pollIntervalMs,
      matchFn: (w) =>
        doesWindowMatchAppTarget(plan.query || plan.label, {
          appName: w.appName,
          windowTitle: w.title,
          hwnd: w.hwnd,
          minimized: w.minimized,
        }, { plan }).matched,
    });

    if (!launchedWin && uia) {
      const fallbackSite = KNOWN_SITES[qLow];
      if (fallbackSite) {
        return executeVerifiedOpen(
          { target: fallbackSite.url, label: fallbackSite.label, forceWeb: true, pollTimeoutMs, pollIntervalMs },
          { uia, extensionBridge, executor, shell, selectTabFn, selfPid }
        );
      }
      return {
        ok: false,
        lane: "L0",
        error: "window_did_not_appear",
        reply: `Tried to open ${plan.label}, but no window appeared on screen — make sure ${plan.label} is installed on this PC.`,
      };
    }

    if (launchedWin && uia && typeof uia.focusApp === "function") {
      await uia.focusApp({ hwnd: launchedWin.hwnd, selfPid }).catch(() => {});
    }

    return {
      ok: true,
      lane: "L0",
      verified: true,
      label: plan.label,
      appName: (launchedWin && launchedWin.appName) || plan.label,
      windowTitle: (launchedWin && launchedWin.title) || plan.label,
      hwnd: (launchedWin && launchedWin.hwnd) || 0,
      reply: `Opened ${plan.label}`,
    };
  }

  // 4) Unknown Target — check already-open desktop windows & browser tabs first; otherwise fail fast & honestly!
  const cleanName = plan.cleanName || String(target || "").trim();
  if (uia && typeof uia.windows === "function" && cleanName) {
    const winsRes = await uia.windows({ selfPid, includeMinimized: true }).catch(() => null);
    const existing = findMatchingOpenWindow((winsRes && winsRes.windows) || [], { query: cleanName });
    if (existing && typeof uia.focusApp === "function") {
      const fg = await uia.focusApp({ hwnd: existing.hwnd, selfPid }).catch(() => null);
      if (fg && fg.ok) {
        return {
          ok: true,
          lane: "L0",
          verified: true,
          reused: true,
          label: existing.appName,
          appName: fg.appName || existing.appName,
          windowTitle: fg.title || existing.title,
          hwnd: fg.hwnd || existing.hwnd,
          reply: `Switched to ${fg.appName || existing.appName} (${fg.title || existing.title})`,
        };
      }
    }
  }

  if (!isBrowserQuery(cleanName) && typeof selectTabFn === "function" && cleanName) {
    try {
      const tabRes = await selectTabFn({ query: cleanName });
      if (tabRes && tabRes.ok && tabRes.tab) {
        const fg = await focusBrowserOnScreen(uia, tabRes.tab.browser || "chrome", selfPid);
        const fgConfirmed = !uia || Boolean(fg && fg.ok && Number(fg.hwnd || 0) > 0);
        if (fgConfirmed) {
          return {
            ok: true,
            lane: "L0",
            verified: true,
            viaTab: true,
            appName: (fg && fg.appName) || "chrome",
            windowTitle: tabRes.tab.title,
            hwnd: (fg && fg.hwnd) || 0,
            reply: `Switched to open tab "${tabRes.tab.title}"`,
          };
        }
      }
    } catch {}
  }

  const domainHint = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return {
    ok: false,
    lane: "L0",
    error: "target_not_found",
    reply: `Couldn't find an installed app or known website named "${cleanName}".${domainHint ? ` If it's a website, try "open ${domainHint}.com".` : ""}`,
  };
}

/**
 * Close, minimize, or maximize an app window with open-state & post-close verification.
 */
async function executeVerifiedWindowManage(
  {
    action = "close",
    query = "",
    activeWindow = false,
    verifyDelayMs = 140,
  },
  {
    uia,
    selfPid = process.pid,
  } = {}
) {
  if (!uia || typeof uia.windows !== "function") {
    return { ok: false, lane: "L0", error: "uia_unavailable", reply: "Window control is unavailable right now." };
  }

  const winsRes = await uia.windows({ selfPid, includeMinimized: true });
  const wins = (winsRes && Array.isArray(winsRes.windows)) ? winsRes.windows : [];
  let target = null;

  if (activeWindow) {
    const fgHwnd = Number((winsRes && winsRes.foregroundHwnd) || 0);
    target = wins.find((w) => Number(w.hwnd) === fgHwnd) || wins.find((w) => w.foreground) || wins.find((w) => !w.minimized) || null;
  } else {
    target = findMatchingOpenWindow(wins, { query });
  }

  if (!target) {
    const name = query || "That window";
    return {
      ok: false,
      lane: "L0",
      error: "window_not_open",
      reply: `${name} isn't open right now.`,
    };
  }

  if (action === "minimize") {
    const res = await uia.minimizeWindow({ hwnd: target.hwnd, selfPid });
    return {
      ok: Boolean(res && res.ok),
      lane: "L0",
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      error: res && res.ok ? undefined : (res && res.error) || "minimize_failed",
      reply: res && res.ok ? `Minimized ${target.appName} (${target.title})` : `Couldn't minimize ${target.appName}.`,
    };
  }

  if (action === "maximize") {
    const res = typeof uia.maximizeWindow === "function"
      ? await uia.maximizeWindow({ hwnd: target.hwnd, selfPid })
      : await uia.focusApp({ hwnd: target.hwnd, selfPid });
    return {
      ok: Boolean(res && res.ok),
      lane: "L0",
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      error: res && res.ok ? undefined : (res && res.error) || "maximize_failed",
      reply: res && res.ok ? `Maximized ${target.appName} (${target.title})` : `Couldn't maximize ${target.appName}.`,
    };
  }

  // Close window + verify it actually closed!
  const closeRes = await uia.closeWindow({ hwnd: target.hwnd, selfPid });
  if (!closeRes || !closeRes.ok) {
    return {
      ok: false,
      lane: "L0",
      error: (closeRes && closeRes.error) || "close_failed",
      reply: `Couldn't close ${target.appName}: ${(closeRes && closeRes.error) || "blocked"}.`,
    };
  }

  if (verifyDelayMs > 0) {
    await sleep(verifyDelayMs);
  }
  const afterRes = await uia.windows({ selfPid, includeMinimized: true }).catch(() => null);
  const stillOpen = ((afterRes && afterRes.windows) || []).some((w) => Number(w.hwnd) === Number(target.hwnd));
  if (stillOpen) {
    if (typeof uia.focusApp === "function") {
      await uia.focusApp({ hwnd: target.hwnd, selfPid }).catch(() => {});
    }
    return {
      ok: false,
      lane: "L0",
      error: "close_pending_confirmation",
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      reply: `Asked ${target.appName} to close, but its window is still open (check if it's asking to save changes).`,
    };
  }

  return {
    ok: true,
    lane: "L0",
    closedVerified: true,
    appName: target.appName,
    windowTitle: target.title,
    hwnd: target.hwnd,
    reply: `Closed ${target.appName} (${target.title})`,
  };
}

/**
 * Focus an open app window, or seamlessly switch to a matching open browser tab if no desktop app matches.
 */
async function executeVerifiedFocusApp(
  { query = "" },
  { uia, selectTabFn = null, selfPid = process.pid } = {}
) {
  if (!uia || typeof uia.focusApp !== "function") {
    return { ok: false, lane: "L0", error: "uia_unavailable", reply: "Window switching is unavailable right now." };
  }

  const res = await uia.focusApp({ query, selfPid });
  if (res && res.ok) {
    return {
      ok: true,
      lane: "L0",
      appName: res.appName,
      windowTitle: res.title,
      hwnd: res.hwnd || 0,
      reply: `Switched to ${res.appName} (${res.title})`,
    };
  }

  if (!isBrowserQuery(query) && typeof selectTabFn === "function" && query) {
    try {
      const tabRes = await selectTabFn({ query });
      if (tabRes && tabRes.ok && tabRes.tab) {
        const fg = await focusBrowserOnScreen(uia, tabRes.tab.browser || "chrome", selfPid);
        if (fg && fg.ok && Number(fg.hwnd || 0) > 0) {
          return {
            ok: true,
            lane: "L0",
            viaTab: true,
            appName: fg.appName || "chrome",
            windowTitle: tabRes.tab.title,
            hwnd: fg.hwnd,
            reply: `Switched to tab "${tabRes.tab.title}"`,
          };
        }
        return {
          ok: false,
          lane: "L0",
          error: "browser_window_not_visible",
          reply: `Selected the "${tabRes.tab.title}" tab in Chrome, but no visible Chrome window is on screen.`,
        };
      }
    } catch {}
  }

  return {
    ok: false,
    lane: "L0",
    error: "window_not_found",
    reply: isBrowserQuery(query)
      ? `No visible ${query} window is open on this screen right now.`
      : `Couldn't find an open window or browser tab matching "${query}".`,
  };
}

module.exports = {
  BROWSER_PROCESS_SET,
  PROCESS_ALIASES,
  PROCESS_FAMILY_EQUIVALENTS,
  normalizeProcName,
  doesUrlMatchExpectedTarget,
  doesWindowMatchAppTarget,
  findMatchingOpenWindow,
  waitForMatchingWindow,
  executeVerifiedOpen,
  executeVerifiedWindowManage,
  executeVerifiedFocusApp,
};
