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

// Canonical host-level redirect rules that preserve the target resource.
// Sign-in / auth gates (e.g. accounts.google.com, login.microsoftonline.com) are NEVER treated as proving arrival.
const CANONICAL_HOST_REDIRECTS = {
  "youtu.be": { hosts: ["youtube.com"], mode: "youtube_shortlink" },
  "youtube.com": { hosts: ["m.youtube.com"], mode: "preserve_path_query" },
  "gmail.com": { hosts: ["mail.google.com"], mode: "site_root_landing", allowedRootPrefixes: ["/mail"] },
  "mail.google.com": { hosts: ["mail.google.com"], mode: "site_root_landing", allowedRootPrefixes: ["/mail"] },
  "twitter.com": { hosts: ["x.com"], mode: "preserve_path_query" },
  "x.com": { hosts: ["twitter.com"], mode: "preserve_path_query" },
  "fb.com": { hosts: ["facebook.com"], mode: "preserve_path_query" },
  "redd.it": { hosts: ["reddit.com"], mode: "reddit_shortlink" },
  "outlook.com": { hosts: ["outlook.live.com", "outlook.office.com"], mode: "site_root_landing", allowedRootPrefixes: ["/mail", "/owa"] },
};

const AUTH_SIGNIN_HOSTS = new Set([
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
  "auth0.com",
  "signin.aws.amazon.com",
]);

const AUTH_SIGNIN_PATH_RX = /^\/(?:login|signin|sign-in|log-in|auth(?:\/|$)|oauth(?:2)?(?:\/|$)|sso(?:\/|$)|v\d+\/signin(?:\/|$)|session(?:\/new)?(?:\/|$))/i;

const HARMLESS_TRACKING_PARAMS = new Set([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "utm_id",
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "mc_cid",
  "mc_eid",
  "si",
  "feature",
  "ref_src",
  "ref_url",
]);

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

function effectivePort(urlObj) {
  if (!urlObj) return "";
  if (urlObj.port) return String(urlObj.port);
  return urlObj.protocol === "http:" ? "80" : urlObj.protocol === "https:" ? "443" : "";
}

function parseHttpUrlSafe(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  try {
    const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`;
    const u = new URL(withProto);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname || (!u.hostname.includes(".") && u.hostname.toLowerCase() !== "localhost")) return null;
    return u;
  } catch {
    return null;
  }
}

function normalizePathSegments(pathname) {
  const raw = String(pathname || "/").replace(/\/{2,}/g, "/");
  const segs = raw.split("/").filter(Boolean);
  return segs.map((seg) => {
    try {
      return decodeURIComponent(seg);
    } catch {
      return seg;
    }
  });
}

function isAuthSigninUrl(urlObj) {
  if (!urlObj) return false;
  const host = normalizeHostname(urlObj.hostname);
  if (AUTH_SIGNIN_HOSTS.has(host)) return true;
  if (host.startsWith("login.") || host.startsWith("signin.") || host.startsWith("accounts.") || host.startsWith("auth.")) {
    return true;
  }
  return AUTH_SIGNIN_PATH_RX.test(urlObj.pathname || "/");
}

function extractMeaningfulQueryParams(urlObj, { stripTracking = false, preserveKeys = null } = {}) {
  const out = new Map();
  if (!urlObj) return out;
  for (const [k, v] of urlObj.searchParams.entries()) {
    const kLow = k.toLowerCase();
    if (stripTracking && HARMLESS_TRACKING_PARAMS.has(kLow) && (!preserveKeys || !preserveKeys.has(k))) {
      continue;
    }
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(v);
  }
  for (const vals of out.values()) vals.sort();
  return out;
}

function compareExplicitResourceSelectors(expUrl, obsUrl, { ignoreKeys = [] } = {}) {
  const ignored = new Set(ignoreKeys.map((key) => String(key).toLowerCase()));
  const collect = (urlObj) => {
    const out = new Map();
    for (const [rawKey, value] of urlObj.searchParams.entries()) {
      const key = String(rawKey);
      if (ignored.has(key.toLowerCase()) || HARMLESS_TRACKING_PARAMS.has(key.toLowerCase())) continue;
      if (!out.has(key)) out.set(key, []);
      out.get(key).push(value);
    }
    return out;
  };
  const expMap = collect(expUrl);
  const obsMap = collect(obsUrl);
  for (const [key, expVals] of expMap.entries()) {
    const obsVals = obsMap.get(key) || [];
    const uniqueObs = [...new Set(obsVals)];
    if (uniqueObs.length > 1) {
      return {
        matched: false,
        reason: "url_query_mismatch",
        detail: `Observed contradictory duplicate values for "${key}"`,
      };
    }
    if (obsVals.length !== expVals.length || expVals.some((value, idx) => obsVals[idx] !== value)) {
      return {
        matched: false,
        reason: "url_query_mismatch",
        detail: `Query parameter "${key}" mismatch: expected "${expVals.join(",")}", observed "${obsVals.join(",") || "(missing)"}"`,
      };
    }
  }
  for (const [key, obsVals] of obsMap.entries()) {
    const uniqueObs = [...new Set(obsVals)];
    if (uniqueObs.length > 1) {
      return {
        matched: false,
        reason: "url_query_mismatch",
        detail: `Observed contradictory duplicate values for "${key}"`,
      };
    }
    if (!expMap.has(key)) {
      return {
        matched: false,
        reason: "url_query_mismatch",
        detail: `Unexpected resource query parameter "${key}" on observed URL`,
      };
    }
  }
  return { matched: true };
}

function compareResourceQueryParams(expUrl, obsUrl) {
  const expMap = extractMeaningfulQueryParams(expUrl, { stripTracking: false });
  const expKeys = new Set(expMap.keys());
  const obsMap = extractMeaningfulQueryParams(obsUrl, { stripTracking: true, preserveKeys: expKeys });

  // Every expected query parameter must appear with exact case-sensitive values
  for (const [k, expVals] of expMap.entries()) {
    const obsVals = obsMap.get(k);
    if (!obsVals || obsVals.length !== expVals.length || expVals.some((v, idx) => obsVals[idx] !== v)) {
      return {
        matched: false,
        reason: "url_query_mismatch",
        detail: `Query parameter "${k}" mismatch: expected "${expVals.join(",")}", observed "${obsVals ? obsVals.join(",") : "(missing)"}"`,
      };
    }
  }

  // Extra non-tracking resource-defining query parameters on observed URL also fail unless expected had none on root landing
  for (const [k, obsVals] of obsMap.entries()) {
    if (!expMap.has(k)) {
      return {
        matched: false,
        reason: "url_query_mismatch",
        detail: `Unexpected resource query parameter "${k}=${obsVals.join(",")}" on observed URL (${obsUrl.href})`,
      };
    }
  }

  return { matched: true };
}

function compareFragments(expUrl, obsUrl) {
  const expHash = String(expUrl.hash || "").replace(/^#/, "");
  const obsHash = String(obsUrl.hash || "").replace(/^#/, "");
  if (expHash) {
    if (expHash !== obsHash) {
      return {
        matched: false,
        reason: "url_fragment_mismatch",
        detail: `Expected fragment "#${expHash}", but observed "${obsHash ? `#${obsHash}` : "(none)"}"`,
      };
    }
  } else if (obsHash.startsWith("/")) {
    // SPA hash-router destination changed to a different route when none was requested
    return {
      matched: false,
      reason: "url_fragment_mismatch",
      detail: `Unexpected SPA hash route "#${obsHash}" on observed URL (${obsUrl.href})`,
    };
  }
  return { matched: true };
}

/**
 * Route-specific web resource destination verifier (Upgrade 24).
 * Compares normalized origin (scheme without downgrade, canonical host, exact effective port),
 * complete case-sensitive meaningful path, resource-defining query parameters, and fragments.
 * Allows canonicalization and legitimate redirects ONLY when supported by explicit rule or redirect evidence.
 * Rejects sign-in gates, site roots when a specific resource was requested, shared prefixes,
 * different document IDs, unexpected ports, and unrelated hosts.
 */
function doesUrlMatchExpectedTarget(expectedTarget, observedUrl, { redirectChain = null, permittedRedirects = null } = {}) {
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

  const stripTrailingSlash = (href) => String(href || "").replace(/\/+$/, "");
  if (stripTrailingSlash(expUrl.href) === stripTrailingSlash(obsUrl.href)) {
    return { matched: true, reason: "url_exact_matched", detail: `Verified exact navigation to ${obsUrl.href}` };
  }

  // Reject sign-in / auth walls unless the user explicitly requested a sign-in URL
  if (!isAuthSigninUrl(expUrl) && isAuthSigninUrl(obsUrl)) {
    return {
      matched: false,
      reason: "auth_signin_redirect",
      detail: `Observed sign-in/auth page (${obsUrl.href}) instead of requested resource "${expUrl.href}"`,
    };
  }

  // Reject https -> http scheme downgrade
  if (expUrl.protocol === "https:" && obsUrl.protocol === "http:") {
    return {
      matched: false,
      reason: "url_scheme_downgrade",
      detail: `Expected HTTPS destination "${expUrl.href}", but observed insecure HTTP "${obsUrl.href}"`,
    };
  }

  // Enforce effective port match (allowing http:80 -> https:443 canonical upgrade)
  const expPort = effectivePort(expUrl);
  const obsPort = effectivePort(obsUrl);
  const isDefaultHttpsUpgrade = expUrl.protocol === "http:" && obsUrl.protocol === "https:" && expPort === "80" && obsPort === "443";
  if (expPort !== obsPort && !isDefaultHttpsUpgrade) {
    return {
      matched: false,
      reason: "url_port_mismatch",
      detail: `Expected port ${expPort} on "${expUrl.hostname}", but observed port ${obsPort} (${obsUrl.href})`,
    };
  }

  const expHost = normalizeHostname(expUrl.hostname);
  const obsHost = normalizeHostname(obsUrl.hostname);
  const expSegs = normalizePathSegments(expUrl.pathname);
  const obsSegs = normalizePathSegments(obsUrl.pathname);

  // 1) Explicit redirect evidence (verified redirect chain or explicitly permitted redirect list)
  if (Array.isArray(redirectChain) && redirectChain.length >= 2) {
    const firstUrl = parseHttpUrlSafe(redirectChain[0]);
    const lastUrl = parseHttpUrlSafe(redirectChain[redirectChain.length - 1]);
    if (firstUrl && lastUrl && lastUrl.href === obsUrl.href) {
      const startMatch = doesUrlMatchExpectedTarget(expectedTarget, firstUrl.href);
      if (startMatch.matched) {
        const sameCanonicalOrigin =
          normalizeHostname(firstUrl.hostname) === obsHost &&
          (effectivePort(firstUrl) === obsPort ||
            (firstUrl.protocol === "http:" && obsUrl.protocol === "https:" && effectivePort(firstUrl) === "80" && obsPort === "443"));
        const permittedList = Array.isArray(permittedRedirects) ? permittedRedirects : [];
        const hostPermitted =
          sameCanonicalOrigin ||
          permittedList.some((p) => {
            const pu = parseHttpUrlSafe(p);
            return pu ? normalizeHostname(pu.hostname) === obsHost : normalizeHostname(p) === obsHost;
          });
        if (hostPermitted) {
          return {
            matched: true,
            reason: "verified_redirect_chain",
            detail: `Verified redirect from ${firstUrl.href} to ${obsUrl.href}`,
          };
        }
      }
    }
  }

  if (Array.isArray(permittedRedirects) && permittedRedirects.length > 0) {
    for (const allowed of permittedRedirects) {
      const allowedCheck = doesUrlMatchExpectedTarget(allowed, obsUrl.href);
      if (allowedCheck.matched) {
        return {
          matched: true,
          reason: "permitted_redirect_matched",
          detail: `Verified permitted redirect to ${obsUrl.href}`,
        };
      }
    }
  }

  // 2) Direct canonical host match (exact hostname or `www.` canonicalization ONLY — never arbitrary subdomains!)
  const directHostMatch = expHost === obsHost;
  const canonicalRule = CANONICAL_HOST_REDIRECTS[expHost] || null;
  const canonicalHostMatch = Boolean(
    canonicalRule && canonicalRule.hosts.some((h) => normalizeHostname(h) === obsHost)
  );

  if (!directHostMatch && !canonicalHostMatch) {
    return {
      matched: false,
      reason: "url_host_mismatch",
      detail: `Expected navigation to "${expHost}", but observed "${obsHost}" (${obsUrl.href})`,
    };
  }

  const expectedHasResourceIdentity = Boolean(
    expSegs.length > 0 ||
      [...expUrl.searchParams.keys()].some((k) => !HARMLESS_TRACKING_PARAMS.has(String(k).toLowerCase())) ||
      String(expUrl.hash || "").replace(/^#/, "")
  );

  // 3) Specialized canonical rules may rewrite the expected resource, but they
  // never skip query, fragment, account, or route identity checks.
  if (canonicalRule && canonicalRule.mode === "youtube_shortlink") {
    const videoId = expSegs[0] || "";
    const obsRoute = obsSegs[0] || "";
    const obsVids = obsUrl.searchParams.getAll("v");
    const obsVid = obsVids[0] || "";
    const supportedVideo =
      (obsRoute === "watch" && obsSegs.length === 1 && obsVids.length === 1 && obsVid === videoId) ||
      ((obsRoute === "shorts" || obsRoute === "embed" || obsRoute === "live") &&
        obsSegs.length === 2 &&
        obsSegs[1] === videoId);
    if (!videoId || !supportedVideo) {
      return {
        matched: false,
        reason: "url_resource_id_mismatch",
        detail: `Expected YouTube video "${videoId}" on a supported watch/shorts/embed route, but observed "${obsUrl.href}"`,
      };
    }
    const selectorCheck = compareExplicitResourceSelectors(expUrl, obsUrl, { ignoreKeys: ["v"] });
    if (!selectorCheck.matched) return selectorCheck;
    const fCheck = compareFragments(expUrl, obsUrl);
    if (!fCheck.matched) return fCheck;
    return {
      matched: true,
      reason: "legitimate_redirect_matched",
      detail: `Verified YouTube redirect to ${obsUrl.href}`,
    };
  }

  if (canonicalRule && canonicalRule.mode === "reddit_shortlink") {
    const postId = expSegs[0] || "";
    if (postId && !obsSegs.includes(postId)) {
      return {
        matched: false,
        reason: "url_resource_id_mismatch",
        detail: `Expected Reddit post "${postId}", but observed "${obsUrl.href}"`,
      };
    }
  }

  if (
    canonicalRule &&
    canonicalRule.mode === "site_root_landing" &&
    !expectedHasResourceIdentity
  ) {
    const prefixes = canonicalRule.allowedRootPrefixes || [];
    const landed =
      obsSegs.length === 0 || prefixes.some((p) => String(obsUrl.pathname || "").startsWith(p));
    if (!landed) {
      return {
        matched: false,
        reason: "url_path_mismatch",
        detail: `Expected canonical landing for "${expHost}", but observed "${obsUrl.pathname}"`,
      };
    }
    const qCheck = compareResourceQueryParams(expUrl, obsUrl);
    if (!qCheck.matched) return qCheck;
    const fCheck = compareFragments(expUrl, obsUrl);
    if (!fCheck.matched) return fCheck;
    return {
      matched: true,
      reason: directHostMatch ? "url_canonical_matched" : "legitimate_redirect_matched",
      detail: `Verified canonical landing at ${obsUrl.href}`,
    };
  }

  // 4) Complete meaningful path comparison (case-sensitive resource identifiers!)
  if (expSegs.length !== obsSegs.length) {
    return {
      matched: false,
      reason: "url_path_mismatch",
      detail: `Expected path "${expUrl.pathname}" on "${expHost}", but observed "${obsUrl.pathname}"`,
    };
  }
  for (let i = 0; i < expSegs.length; i++) {
    if (expSegs[i] !== obsSegs[i]) {
      const caseOnly = expSegs[i].toLowerCase() === obsSegs[i].toLowerCase();
      return {
        matched: false,
        reason: caseOnly ? "url_path_case_mismatch" : "url_path_mismatch",
        detail: `Expected path "${expUrl.pathname}" on "${expHost}", but observed "${obsUrl.pathname}"`,
      };
    }
  }

  // 5) Resource-defining query parameters
  const qCheck = compareResourceQueryParams(expUrl, obsUrl);
  if (!qCheck.matched) return qCheck;

  // 6) Fragment comparison
  const fCheck = compareFragments(expUrl, obsUrl);
  if (!fCheck.matched) return fCheck;

  return {
    matched: true,
    reason: canonicalHostMatch && !directHostMatch ? "legitimate_redirect_matched" : "url_resource_matched",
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

const EXPLICIT_APP_COMMAND_RX =
  /^(?:focus\s+app|go\s+to\s+app|activate\s+app|switch\s+to\s+(?:the\s+)?(?:app|application))\b|\b(?:desktop\s+app|application|program|app)$/i;

/**
 * Deterministically classify whether a focus/switch query targets a desktop application,
 * a known website/web resource, or an unknown window target.
 * Explicit application requests and known desktop app aliases NEVER become browser tab selections.
 */
function classifyFocusTarget(query, { command = "", explicitApp = false, shortcutDirs = null } = {}) {
  const rawQuery = String(query || "").trim();
  const cleanQuery = rawQuery.replace(/^["']|["']$/g, "").trim();
  const qLow = cleanQuery.toLowerCase();
  const cmdStr = String(command || "").trim();
  const explicitBySyntax = Boolean(
    explicitApp ||
      EXPLICIT_APP_COMMAND_RX.test(cmdStr) ||
      /\b(?:desktop\s+app|application|program|app)$/i.test(cleanQuery)
  );
  const strippedQuery = cleanQuery.replace(/\s+(?:desktop\s+app|application|program|app)$/i, "").trim();
  const strippedLow = strippedQuery.toLowerCase();

  if (!strippedLow) {
    return { targetType: "unknown", isExplicitApp: explicitBySyntax, query: "", canonicalAlias: null, plan: null };
  }

  const canonicalAlias = PROCESS_ALIASES[strippedLow] || PROCESS_ALIASES[normalizeProcName(strippedLow)] || null;
  if (canonicalAlias || isBrowserQuery(strippedQuery)) {
    const plan = resolveOpenTarget(strippedQuery, { shortcutDirs });
    return {
      targetType: "app",
      isExplicitApp: true,
      query: strippedQuery,
      canonicalAlias: canonicalAlias || normalizeProcName(strippedQuery),
      plan,
    };
  }

  const plan = resolveOpenTarget(strippedQuery, { shortcutDirs });
  if (plan && (plan.kind === "builtin_app" || plan.kind === "folder" || plan.kind === "shortcut")) {
    return {
      targetType: "app",
      isExplicitApp: true,
      query: strippedQuery,
      canonicalAlias: (plan.processHints && plan.processHints[0]) || normalizeProcName(strippedQuery),
      plan,
    };
  }

  if (explicitBySyntax) {
    return {
      targetType: "app",
      isExplicitApp: true,
      query: strippedQuery,
      canonicalAlias: null,
      plan,
    };
  }

  if (plan && plan.kind === "url") {
    return {
      targetType: "web",
      isExplicitApp: false,
      query: strippedQuery,
      canonicalAlias: null,
      url: plan.url,
      label: plan.label,
      plan,
    };
  }

  return {
    targetType: "unknown",
    isExplicitApp: false,
    query: strippedQuery,
    canonicalAlias: null,
    plan,
  };
}

function findMatchingOpenWindows(windows, { query = "", processHints = [], explicitApp = false } = {}) {
  const list = Array.isArray(windows) ? windows : [];
  if (!list.length) return [];

  const qRaw = String(query || "").trim().toLowerCase();
  const qAlias = PROCESS_ALIASES[qRaw] || PROCESS_ALIASES[normalizeProcName(qRaw)] || "";
  const hints = (Array.isArray(processHints) ? processHints : [])
    .map((h) => normalizeProcName(h))
    .filter((h) => h && h !== "applicationframehost");

  const resolvedPlan = qRaw ? resolveOpenTarget(qRaw) : null;
  const expectedProcs = new Set(hints);
  if (qAlias) {
    for (const eq of PROCESS_FAMILY_EQUIVALENTS[qAlias] || [qAlias]) expectedProcs.add(eq);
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
  if (resolvedPlan && resolvedPlan.kind === "folder") expectedProcs.add("explorer");

  const strictProcessFamily = expectedProcs.size > 0;
  const scored = [];

  for (const w of list) {
    if (!w || !w.hwnd) continue;
    const appLow = normalizeProcName(w.appName || w.exe || "");
    const titleLow = String(w.title || w.windowTitle || "").trim().toLowerCase();
    let tierScore = 0;

    if (strictProcessFamily) {
      if (expectedProcs.has(appLow)) {
        tierScore = appLow === qAlias ? 100 : 96;
      } else if (appLow === "applicationframehost" && titleLow) {
        const labelCandidate = String((resolvedPlan && resolvedPlan.label) || qRaw).toLowerCase();
        const wb = new RegExp(`\\b${escapeRx(labelCandidate)}\\b`, "i");
        if (wb.test(titleLow)) tierScore = 92;
      }
      // NEVER match an unrelated process (like Chrome or Notepad) by title substring for a known app!
    } else if (qRaw && appLow === normalizeProcName(qRaw)) {
      tierScore = 98;
    } else if (!explicitApp && qRaw && qRaw.length >= 3 && appLow.includes(qRaw)) {
      tierScore = 84;
    } else if (explicitApp && qRaw && qRaw.length >= 3 && appLow.includes(normalizeProcName(qRaw))) {
      tierScore = 84;
    } else if (!explicitApp && qRaw && qRaw.length >= 3 && titleLow.includes(qRaw)) {
      tierScore = 68;
    } else if (explicitApp && qRaw && qRaw.length >= 3 && titleLow.includes(qRaw) && !BROWSER_PROCESS_SET.has(appLow)) {
      tierScore = 64;
    }

    if (tierScore >= 60) {
      let tieBreak = 0;
      if (!w.minimized) tieBreak += 3;
      if (w.foreground) tieBreak += 2;
      scored.push({ window: w, tierScore, totalScore: tierScore + tieBreak });
    }
  }

  scored.sort((a, b) => b.totalScore - a.totalScore);
  return scored;
}

function findMatchingOpenWindow(windows, { query = "", processHints = [], explicitApp = false } = {}) {
  const hits = findMatchingOpenWindows(windows, { query, processHints, explicitApp });
  return hits.length > 0 ? hits[0].window : null;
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
          const observedTabUrl = (extRes.tab && extRes.tab.url) || extRes.observedUrl || "";
          if (observedTabUrl) {
            const urlCheck = doesUrlMatchExpectedTarget(plan.url, observedTabUrl, {
              redirectChain: extRes.redirectChain || null,
            });
            if (!urlCheck.matched) {
              return {
                ok: false,
                lane: "L2",
                verified: false,
                error: urlCheck.reason || "url_target_mismatch",
                url: plan.url,
                observedUrl: observedTabUrl,
                tabId: (extRes.tab && extRes.tab.id) ?? null,
                appName: (fg && fg.appName) || "chrome",
                windowTitle: (extRes.tab && extRes.tab.title) || (fg && fg.title) || displayLabel,
                hwnd: (fg && fg.hwnd) || 0,
                reply: urlCheck.detail || `Navigation landed on unexpected page (${observedTabUrl}).`,
              };
            }
          }
          return {
            ok: true,
            lane: "L2",
            verified: true,
            urlVerified: Boolean(observedTabUrl),
            url: plan.url,
            ...(observedTabUrl ? { observedUrl: observedTabUrl } : {}),
            ...(extRes.tab && extRes.tab.id !== undefined ? { tabId: extRes.tab.id } : {}),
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

  // 4) Unknown Target — check already-open desktop windows first. Explicit application
  // requests never become a browser-tab selection based on a matching title.
  const cleanName = plan.cleanName || String(target || "").trim();
  const openTargetClass = classifyFocusTarget(cleanName, { command: String(target || "") });
  if (uia && typeof uia.windows === "function" && cleanName) {
    const winsRes = await uia.windows({ selfPid, includeMinimized: true }).catch(() => null);
    const hits = findMatchingOpenWindows((winsRes && winsRes.windows) || [], {
      query: cleanName,
      processHints: (plan && plan.processHints) || [],
      explicitApp: openTargetClass.isExplicitApp || openTargetClass.targetType === "app",
    });
    const processHits = hits.filter((h) => h.tierScore >= 90);
    const candidateHits = openTargetClass.targetType === "app" || openTargetClass.isExplicitApp ? processHits : hits;
    if (candidateHits.length > 1) {
      return {
        ok: false,
        lane: "L0",
        error: "ambiguous_target",
        needsClarification: true,
        reply: `Multiple open windows match "${cleanName}". Please clarify which one to use.`,
      };
    }
    const existing = candidateHits.length === 1 ? candidateHits[0].window : null;
    if (existing && typeof uia.focusApp === "function") {
      const fg = await uia.focusApp({ hwnd: existing.hwnd, selfPid }).catch(() => null);
      if (fg && fg.ok) {
        if (openTargetClass.targetType === "app" || openTargetClass.isExplicitApp) {
          const appCheck = doesWindowMatchAppTarget(cleanName, {
            appName: fg.appName || existing.appName,
            windowTitle: fg.title || existing.title,
            hwnd: fg.hwnd || existing.hwnd,
          }, { plan });
          if (!appCheck.matched) {
            return {
              ok: false,
              lane: "L0",
              error: "window_not_found",
              reply: `Couldn't find an open ${cleanName} window.`,
            };
          }
        }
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

  const allowTabFallback =
    openTargetClass.targetType !== "app" &&
    !openTargetClass.isExplicitApp &&
    !isBrowserQuery(cleanName) &&
    typeof selectTabFn === "function" &&
    cleanName;
  if (allowTabFallback) {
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

function isTimeoutError(err) {
  const msg = String((err && err.message) || err || "");
  return /timed?\s*out|timeout/i.test(msg);
}

function isRectOnTargetDisplay(rect, display, destRect = null) {
  if (!rect || typeof rect !== "object" || !(Number(rect.w) > 0) || !(Number(rect.h) > 0)) {
    return false;
  }
  if (!display || typeof display !== "object") {
    return false;
  }
  const scale = Math.max(0.5, Number(display.scale) || 1);
  const tolPx = Math.max(24, Math.round(32 * scale));
  const ox = Number(display.originX ?? (display.bounds && display.bounds.x) ?? 0);
  const oy = Number(display.originY ?? (display.bounds && display.bounds.y) ?? 0);
  const sw = Number(display.screenWidth ?? (display.bounds && display.bounds.width) ?? 0);
  const sh = Number(display.screenHeight ?? (display.bounds && display.bounds.height) ?? 0);
  if (!(sw > 0) || !(sh > 0)) return false;

  const cx = Number(rect.x) + Number(rect.w) / 2;
  const cy = Number(rect.y) + Number(rect.h) / 2;
  const onDisplay =
    cx >= ox - tolPx &&
    cx <= ox + sw + tolPx &&
    cy >= oy - tolPx &&
    cy <= oy + sh + tolPx;
  if (!onDisplay) return false;

  if (destRect && typeof destRect === "object" && Number.isFinite(Number(destRect.x)) && Number.isFinite(Number(destRect.y))) {
    const posTol = Math.max(48, tolPx * 3);
    if (Math.abs(Number(rect.x) - Number(destRect.x)) > posTol || Math.abs(Number(rect.y) - Number(destRect.y)) > posTol) {
      return false;
    }
  }
  return true;
}

/**
 * Strictly validate a targeted `windowState` observation for `target`.
 * Never uses truthiness, falsy defaults, or mismatched HWNDs to establish closure or postconditions.
 */
function validateWindowStateObservation(st, target) {
  const rawTargetHwnd = target && target.hwnd;
  const targetHwnd = typeof rawTargetHwnd === "number" ? rawTargetHwnd : Number(rawTargetHwnd);
  const expectedPid = Number((target && target.pid) || 0);
  const expectedApp = normalizeProcName((target && target.appName) || "");
  const rawExpectedWinId = target && target.windowId !== undefined && target.windowId !== null ? String(target.windowId).trim() : "";
  const expectedWindowId = rawExpectedWinId && rawExpectedWinId !== String(targetHwnd) ? rawExpectedWinId : "";

  if (!Number.isSafeInteger(targetHwnd) || targetHwnd <= 0) {
    return {
      valid: false,
      status: "verification_unavailable",
      closeState: "verification_unavailable",
      detail: "invalid_target_hwnd",
      window: null,
    };
  }
  if (!st || typeof st !== "object" || Array.isArray(st)) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "missing_window_state_response",
      window: null,
    };
  }
  if (st.ok === false) {
    const timedOut = isTimeoutError(st.error);
    return {
      valid: false,
      status: timedOut ? "verification_timeout" : "verification_unavailable",
      closeState: timedOut ? "verification_timeout" : "verification_unavailable",
      detail: String(st.error || "window_state_failed"),
      window: null,
    };
  }
  if (st.ok !== true) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "missing_or_nonboolean_ok",
      window: null,
    };
  }
  if (st.querySucceeded === false) {
    const timedOut = isTimeoutError(st.error);
    return {
      valid: false,
      status: timedOut ? "verification_timeout" : "verification_unavailable",
      closeState: timedOut ? "verification_timeout" : "verification_unavailable",
      detail: String(st.error || "window_state_query_failed"),
      window: null,
    };
  }
  if (st.querySucceeded !== true) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "missing_or_nonboolean_querySucceeded",
      window: null,
    };
  }
  if (typeof st.hwnd !== "number" || !Number.isSafeInteger(st.hwnd) || st.hwnd <= 0) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "missing_or_invalid_hwnd",
      window: null,
    };
  }
  if (st.hwnd !== targetHwnd) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: `observed_hwnd_mismatch:expected_${targetHwnd}_got_${st.hwnd}`,
      window: null,
    };
  }
  if (typeof st.exists !== "boolean") {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "missing_or_nonboolean_exists",
      window: null,
    };
  }

  if (st.exists === false) {
    const hasContradiction =
      st.visible === true ||
      st.minimized === true ||
      st.maximized === true ||
      st.restored === true ||
      st.normal === true ||
      st.hasModalDialog === true ||
      st.handleReused === true ||
      (st.pid !== undefined && st.pid !== null && st.pid !== 0) ||
      (typeof st.appName === "string" && st.appName.trim().length > 0) ||
      (typeof st.windowId === "string" && st.windowId.trim().length > 0) ||
      (typeof st.state === "string" && st.state !== "closed" && st.state !== "absent");
    if (hasContradiction) {
      return {
        valid: false,
        status: "invalid_observation",
        closeState: "invalid_observation",
        detail: "contradictory_absence_observation",
        window: null,
      };
    }
    return {
      valid: true,
      status: "confirmed_closed",
      closeState: "confirmed_closed",
      window: null,
    };
  }

  // st.exists === true
  if (st.handleReused === true) {
    return {
      valid: true,
      status: "target_replaced",
      closeState: "target_replaced",
      detail: "hwnd_reused",
      window: st,
    };
  }
  if (st.pid !== undefined && st.pid !== null && (typeof st.pid !== "number" || !Number.isSafeInteger(st.pid) || st.pid <= 0)) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "invalid_existing_window_pid",
      window: null,
    };
  }
  if (expectedPid > 0) {
    if (typeof st.pid !== "number" || !Number.isSafeInteger(st.pid) || st.pid <= 0) {
      return {
        valid: false,
        status: "invalid_observation",
        closeState: "invalid_observation",
        detail: "missing_pid_for_bound_target",
        window: null,
      };
    }
    if (st.pid !== expectedPid) {
      return {
        valid: true,
        status: "target_replaced",
        closeState: "target_replaced",
        detail: "pid_changed",
        window: st,
      };
    }
  }
  if (expectedWindowId) {
    if (typeof st.windowId !== "string" || !st.windowId.trim()) {
      return {
        valid: false,
        status: "invalid_observation",
        closeState: "invalid_observation",
        detail: "missing_window_id_for_bound_target",
        window: null,
      };
    }
    if (st.windowId !== expectedWindowId) {
      return {
        valid: true,
        status: "target_replaced",
        closeState: "target_replaced",
        detail: "window_id_changed",
        window: st,
      };
    }
  }
  if (expectedApp && typeof st.appName === "string" && st.appName.trim()) {
    const observedApp = normalizeProcName(st.appName);
    if (observedApp && observedApp !== expectedApp) {
      return {
        valid: true,
        status: "target_replaced",
        closeState: "target_replaced",
        detail: "process_identity_changed",
        window: st,
      };
    }
  }
  if (st.minimized === true && st.maximized === true) {
    return {
      valid: false,
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "contradictory_minimized_and_maximized",
      window: null,
    };
  }
  if (st.hasModalDialog === true) {
    return {
      valid: true,
      status: "pending_confirmation",
      closeState: "pending_confirmation",
      window: st,
    };
  }
  if (st.visible === false) {
    return {
      valid: true,
      status: "hidden_but_existing",
      closeState: "hidden_but_existing",
      window: st,
    };
  }
  if (st.minimized === true) {
    return {
      valid: true,
      status: "minimized",
      closeState: "minimized",
      window: st,
    };
  }
  return {
    valid: true,
    status: "still_open",
    closeState: "still_open",
    window: st,
  };
}

/**
 * Authoritatively observe a single target window via native `windowState` when available,
 * falling back to validated, complete, non-truncated `windows({ includeMinimized: true })`.
 * Never treats `{ ok: false }`, missing existence/completeness fields, hidden windows,
 * mismatched HWNDs, timeouts, or truncated/incomplete lists as absence.
 */
async function observeAuthoritativeWindowState({ target, uia, selfPid = process.pid } = {}) {
  const rawTargetHwnd = target && target.hwnd;
  const targetHwnd = typeof rawTargetHwnd === "number" ? rawTargetHwnd : Number(rawTargetHwnd);
  const expectedPid = Number((target && target.pid) || 0);
  const expectedApp = normalizeProcName((target && target.appName) || "");
  if (!Number.isSafeInteger(targetHwnd) || targetHwnd <= 0 || !uia) {
    return {
      status: "verification_unavailable",
      closeState: "verification_unavailable",
      detail: "uia_or_hwnd_unavailable",
      window: null,
    };
  }

  if (typeof uia.windowState === "function") {
    let st = null;
    const rawExpectedWinId =
      target && target.windowId !== undefined && target.windowId !== null ? String(target.windowId).trim() : "";
    const expectedWindowId = rawExpectedWinId && rawExpectedWinId !== String(targetHwnd) ? rawExpectedWinId : "";
    try {
      st = await uia.windowState({
        hwnd: targetHwnd,
        expectedPid,
        expectedWindowId,
        selfPid,
      });
    } catch (err) {
      const timedOut = isTimeoutError(err);
      return {
        status: timedOut ? "verification_timeout" : "verification_unavailable",
        closeState: timedOut ? "verification_timeout" : "verification_unavailable",
        detail: String((err && err.message) || err || "window_state_failed"),
        window: null,
      };
    }
    return validateWindowStateObservation(st, target);
  }

  if (typeof uia.windows !== "function") {
    return {
      status: "verification_unavailable",
      closeState: "verification_unavailable",
      detail: "windows_enumeration_unavailable",
      window: null,
    };
  }

  let res = null;
  try {
    res = await uia.windows({ selfPid, includeMinimized: true });
  } catch (err) {
    const timedOut = isTimeoutError(err);
    return {
      status: timedOut ? "verification_timeout" : "verification_unavailable",
      closeState: timedOut ? "verification_timeout" : "verification_unavailable",
      detail: String((err && err.message) || err || "windows_query_failed"),
      window: null,
    };
  }
  if (!res || typeof res !== "object") {
    return {
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "missing_windows_enumeration_response",
      window: null,
    };
  }
  if (res.ok === false || res.querySucceeded === false) {
    const timedOut = isTimeoutError(res.error);
    return {
      status: timedOut ? "verification_timeout" : "verification_unavailable",
      closeState: timedOut ? "verification_timeout" : "verification_unavailable",
      detail: String(res.error || "windows_enumeration_failed"),
      window: null,
    };
  }
  if (res.ok !== true || !Array.isArray(res.windows)) {
    return {
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "malformed_windows_enumeration_response",
      window: null,
    };
  }

  const hasMalformedEntry = res.windows.some(
    (w) => !w || typeof w !== "object" || typeof w.hwnd !== "number" || !Number.isSafeInteger(w.hwnd) || w.hwnd <= 0
  );
  const found = res.windows.find(
    (w) => w && typeof w === "object" && typeof w.hwnd === "number" && Number.isSafeInteger(w.hwnd) && w.hwnd === targetHwnd
  );

  if (found) {
    if (found.handleReused === true) {
      return { status: "target_replaced", closeState: "target_replaced", detail: "hwnd_reused", window: found };
    }
    if (expectedPid > 0) {
      if (typeof found.pid !== "number" || !Number.isSafeInteger(found.pid) || found.pid <= 0) {
        return {
          status: "invalid_observation",
          closeState: "invalid_observation",
          detail: "malformed_target_entry_pid",
          window: null,
        };
      }
      if (found.pid !== expectedPid) {
        return { status: "target_replaced", closeState: "target_replaced", detail: "pid_changed", window: found };
      }
    }
    const observedApp = normalizeProcName(found.appName || "");
    if (expectedApp && observedApp && observedApp !== expectedApp) {
      return {
        status: "target_replaced",
        closeState: "target_replaced",
        detail: "process_identity_changed",
        window: found,
      };
    }
    if (found.minimized === true && found.maximized === true) {
      return {
        status: "invalid_observation",
        closeState: "invalid_observation",
        detail: "contradictory_minimized_and_maximized",
        window: null,
      };
    }
    const hasOwnedConfirm =
      found.hasModalDialog === true ||
      res.windows.some(
        (other) =>
          other &&
          typeof other === "object" &&
          typeof other.hwnd === "number" &&
          other.hwnd !== targetHwnd &&
          expectedPid > 0 &&
          other.pid === expectedPid &&
          (Number(other.ownerHwnd || 0) === targetHwnd || /\b(?:save|confirm|unsaved|close|exit)\b/i.test(String(other.title || "")))
      );
    const enriched = hasOwnedConfirm ? { ...found, hasModalDialog: true } : found;
    if (hasOwnedConfirm) {
      return { status: "pending_confirmation", closeState: "pending_confirmation", window: enriched };
    }
    if (enriched.visible === false) {
      return { status: "hidden_but_existing", closeState: "hidden_but_existing", window: enriched };
    }
    if (enriched.minimized === true) {
      return { status: "minimized", closeState: "minimized", window: enriched };
    }
    return { status: "still_open", closeState: "still_open", window: enriched };
  }

  // Absent from enumeration: reject malformed entries, truncated/partial/filtered lists,
  // legacy 48-cap lists, AND any list lacking explicit completeness evidence!
  if (hasMalformedEntry) {
    return {
      status: "invalid_observation",
      closeState: "invalid_observation",
      detail: "malformed_window_entry_in_enumeration",
      window: null,
    };
  }
  const hasExplicitCompleteness =
    res.querySucceeded === true &&
    res.complete === true &&
    res.truncated === false &&
    res.partial !== true &&
    res.filtered !== true &&
    res.includeMinimized !== false;
  if (!hasExplicitCompleteness) {
    return {
      status: "verification_unavailable",
      closeState: "verification_unavailable",
      detail:
        res.truncated === true || res.complete === false || res.partial === true || res.filtered === true || res.windows.length >= 48
          ? "truncated_or_partial_window_enumeration"
          : "missing_enumeration_completeness_evidence",
      window: null,
    };
  }
  return { status: "confirmed_closed", closeState: "confirmed_closed", window: null };
}

/**
 * Bounded postcondition verification for window close, minimize, maximize, restore, and monitor moves.
 * Never re-dispatches the mutating operation during verification polling.
 */
async function verifyWindowPostcondition({
  action,
  target,
  uia,
  selfPid = process.pid,
  destDisplay = null,
  destRect = null,
  pollAttempts = 4,
  pollIntervalMs = 45,
} = {}) {
  const attempts = Math.max(1, Math.min(8, Number(pollAttempts) || 4));
  const waitMs = Math.max(0, Math.min(250, Number(pollIntervalMs) || 45));
  const normAction = String(action || "").trim().toLowerCase();
  const targetHwnd = Number((target && target.hwnd) || 0);
  let lastObs = null;

  for (let i = 0; i < attempts; i++) {
    lastObs = await observeAuthoritativeWindowState({ target, uia, selfPid });

    if (
      lastObs.status === "verification_timeout" ||
      lastObs.status === "verification_unavailable" ||
      lastObs.status === "invalid_observation" ||
      lastObs.status === "target_replaced"
    ) {
      return {
        ok: false,
        verified: false,
        error: lastObs.status,
        closeState: lastObs.closeState || lastObs.status,
        ...(lastObs.detail ? { detail: lastObs.detail } : {}),
        ...(lastObs.status === "target_replaced" ? { window: lastObs.window || null } : {}),
      };
    }

    const obsWin = lastObs.window;
    const exactTargetWindow = Boolean(
      obsWin && typeof obsWin.hwnd === "number" && Number.isSafeInteger(obsWin.hwnd) && obsWin.hwnd === targetHwnd
    );

    if (normAction === "close") {
      if (lastObs.status === "confirmed_closed") {
        return {
          ok: true,
          verified: true,
          closeState: "confirmed_closed",
        };
      }
      if (lastObs.status === "pending_confirmation") {
        return {
          ok: false,
          verified: false,
          error: "close_pending_confirmation",
          closeState: "pending_confirmation",
          hasConfirmationDialog: true,
          window: obsWin || null,
        };
      }
    } else if (normAction === "minimize") {
      if (
        exactTargetWindow &&
        (lastObs.status === "minimized" || lastObs.status === "still_open" || lastObs.status === "hidden_but_existing") &&
        typeof obsWin.minimized === "boolean" &&
        obsWin.minimized === true &&
        obsWin.maximized !== true
      ) {
        return { ok: true, verified: true, state: "minimized", window: obsWin };
      }
    } else if (normAction === "maximize") {
      if (
        exactTargetWindow &&
        lastObs.status === "still_open" &&
        obsWin.visible !== false &&
        typeof obsWin.maximized === "boolean" &&
        obsWin.maximized === true &&
        obsWin.minimized !== true
      ) {
        return { ok: true, verified: true, state: "maximized", window: obsWin };
      }
    } else if (normAction === "restore") {
      if (
        exactTargetWindow &&
        lastObs.status === "still_open" &&
        obsWin.visible !== false &&
        typeof obsWin.minimized === "boolean" &&
        typeof obsWin.maximized === "boolean" &&
        obsWin.minimized === false &&
        obsWin.maximized === false &&
        (obsWin.restored === undefined || obsWin.restored === true)
      ) {
        return { ok: true, verified: true, state: "restored", window: obsWin };
      }
    } else if (normAction === "move_monitor") {
      if (
        exactTargetWindow &&
        lastObs.status === "still_open" &&
        obsWin.visible !== false &&
        obsWin.minimized !== true &&
        isRectOnTargetDisplay(obsWin.rect, destDisplay, destRect)
      ) {
        return { ok: true, verified: true, state: "moved", rect: obsWin.rect, window: obsWin };
      }
    }

    if (i < attempts - 1 && waitMs > 0) {
      await sleep(waitMs);
    }
  }

  if (normAction === "close") {
    const obsStatus = (lastObs && lastObs.status) || "still_open";
    if (obsStatus === "hidden_but_existing") {
      return {
        ok: false,
        verified: false,
        error: "window_hidden_not_closed",
        closeState: "hidden_but_existing",
        hasConfirmationDialog: false,
        window: (lastObs && lastObs.window) || null,
      };
    }
    if (obsStatus === "minimized") {
      return {
        ok: false,
        verified: false,
        error: "window_minimized_not_closed",
        closeState: "minimized",
        hasConfirmationDialog: false,
        window: (lastObs && lastObs.window) || null,
      };
    }
    const hasDialog = Boolean(lastObs && lastObs.window && lastObs.window.hasModalDialog === true);
    return {
      ok: false,
      verified: false,
      error: "close_pending_confirmation",
      closeState: hasDialog ? "pending_confirmation" : attempts > 1 ? "close_in_progress" : "still_open",
      hasConfirmationDialog: hasDialog,
      window: (lastObs && lastObs.window) || null,
    };
  }
  if (normAction === "minimize") {
    return { ok: false, verified: false, error: "minimize_unconfirmed", window: (lastObs && lastObs.window) || null };
  }
  if (normAction === "maximize") {
    return {
      ok: false,
      verified: false,
      error: "maximize_unconfirmed",
      missingProperty: lastObs && lastObs.window && typeof lastObs.window.maximized !== "boolean" ? "maximized" : undefined,
      window: (lastObs && lastObs.window) || null,
    };
  }
  if (normAction === "restore") {
    return {
      ok: false,
      verified: false,
      error: "restore_unconfirmed",
      missingProperty:
        lastObs && lastObs.window && typeof lastObs.window.maximized !== "boolean" ? "maximized" : undefined,
      window: (lastObs && lastObs.window) || null,
    };
  }
  if (normAction === "move_monitor") {
    return { ok: false, verified: false, error: "monitor_move_unconfirmed", window: (lastObs && lastObs.window) || null };
  }
  return { ok: false, verified: false, error: `${normAction || "window_action"}_unconfirmed` };
}

/**
 * Close, minimize, maximize, or restore an app window with authoritative postcondition verification.
 */
async function executeVerifiedWindowManage(
  {
    action = "close",
    query = "",
    activeWindow = false,
    expectedHwnd = 0,
    expectedPid = 0,
    verifyDelayMs = 45,
  },
  {
    uia,
    selfPid = process.pid,
    getForegroundHwnd = null,
  } = {}
) {
  if (!uia || typeof uia.windows !== "function") {
    return { ok: false, lane: "L0", error: "uia_unavailable", reply: "Window control is unavailable right now.", targetedWindow: null };
  }

  let winsRes = null;
  try {
    winsRes = await uia.windows({ selfPid, includeMinimized: true });
  } catch (err) {
    return {
      ok: false,
      lane: "L0",
      error: isTimeoutError(err) ? "verification_timeout" : "verification_unavailable",
      reply: "Window state could not be inspected right now.",
      targetedWindow: null,
    };
  }
  if (!winsRes || winsRes.ok !== true || !Array.isArray(winsRes.windows)) {
    return {
      ok: false,
      lane: "L0",
      error: "verification_unavailable",
      reply: "Window enumeration failed before executing window action.",
      targetedWindow: null,
    };
  }
  const wins = winsRes.windows;
  let target = null;

  if (activeWindow) {
    const boundHwnd = Number(expectedHwnd || 0);
    const boundPid = Number(expectedPid || 0);
    const fgHwnd = Number((typeof getForegroundHwnd === "function" ? getForegroundHwnd() : 0) || (winsRes && winsRes.foregroundHwnd) || 0);
    if (boundHwnd) {
      if (fgHwnd && fgHwnd !== boundHwnd) {
        return {
          ok: false,
          lane: "L0",
          error: "destination_window_mismatch",
          reply: "Foreground window changed before executing window action.",
          targetedWindow: null,
        };
      }
      target = wins.find((w) => Number(w.hwnd) === boundHwnd) || null;
      if (!target) {
        return {
          ok: false,
          lane: "L0",
          error: "missing_destination_evidence",
          reply: "Authorized target window is no longer open.",
          targetedWindow: null,
        };
      }
      if (boundPid && Number(target.pid || 0) && Number(target.pid) !== boundPid) {
        return {
          ok: false,
          lane: "L0",
          error: "destination_pid_mismatch",
          reply: "Authorized target window PID changed before executing window action.",
          targetedWindow: null,
        };
      }
    } else {
      target = wins.find((w) => Number(w.hwnd) === fgHwnd) || wins.find((w) => w.foreground) || null;
    }
  } else {
    const targetClass = classifyFocusTarget(query);
    const hits = findMatchingOpenWindows(wins, {
      query,
      explicitApp: targetClass.isExplicitApp || targetClass.targetType === "app",
    });
    const processHits = hits.filter((h) => h.tierScore >= 90);
    const candidateHits = targetClass.targetType === "app" || targetClass.isExplicitApp ? processHits : hits;
    if (candidateHits.length > 1) {
      return {
        ok: false,
        lane: "L0",
        error: "ambiguous_target",
        needsClarification: true,
        reply: `Multiple open windows match "${query}". Please clarify which one to ${action}.`,
        targetedWindow: null,
      };
    }
    target = candidateHits.length === 1 ? candidateHits[0].window : findMatchingOpenWindow(wins, { query, explicitApp: targetClass.isExplicitApp });
  }

  if (!target) {
    const name = query || "That window";
    return {
      ok: false,
      lane: "L0",
      error: "window_not_open",
      reply: `${name} isn't open right now.`,
      targetedWindow: null,
    };
  }

  // Re-verify target existence, PID, and (for activeWindow) foreground identity right before mutation.
  if (activeWindow) {
    const recheckRes = await uia.windows({ selfPid, includeMinimized: true }).catch(() => null);
    if (!recheckRes || recheckRes.ok !== true || !Array.isArray(recheckRes.windows)) {
      return {
        ok: false,
        lane: "L0",
        error: "missing_destination_evidence",
        reply: "Target window state could not be reverified before executing window action.",
        targetedWindow: null,
      };
    }
    const recheckWins = recheckRes.windows;
    const liveFg = Number((typeof getForegroundHwnd === "function" ? getForegroundHwnd() : 0) || (recheckRes && recheckRes.foregroundHwnd) || 0);
    const liveTarget = recheckWins.find((w) => Number(w.hwnd) === Number(target.hwnd));
    if (!liveTarget) {
      return {
        ok: false,
        lane: "L0",
        error: "missing_destination_evidence",
        reply: "Target window disappeared before executing window action.",
        targetedWindow: null,
      };
    }
    if (liveFg && liveFg !== Number(target.hwnd)) {
      return {
        ok: false,
        lane: "L0",
        error: "destination_window_mismatch",
        reply: "Foreground window changed right before executing window action.",
        targetedWindow: null,
      };
    }
    if (expectedPid && Number(liveTarget.pid || 0) && Number(liveTarget.pid) !== Number(expectedPid)) {
      return {
        ok: false,
        lane: "L0",
        error: "destination_pid_mismatch",
        reply: "Target window PID changed right before executing window action.",
        targetedWindow: null,
      };
    }
    target = liveTarget;
  }

  const rawTargetWinId =
    target && target.windowId !== undefined && target.windowId !== null ? String(target.windowId).trim() : "";
  const cleanTargetWinId =
    rawTargetWinId && rawTargetWinId !== String(Number(target.hwnd || 0)) ? rawTargetWinId : undefined;
  const targetedWindow = {
    hwnd: Number(target.hwnd || 0),
    pid: Number(target.pid || 0),
    appName: String(target.appName || ""),
    windowTitle: String(target.title || ""),
    ...(cleanTargetWinId ? { windowId: cleanTargetWinId } : {}),
  };

  if (action === "minimize") {
    const res = await uia.minimizeWindow({ hwnd: target.hwnd, selfPid });
    if (!res || !res.ok) {
      return {
        ok: false,
        lane: "L0",
        appName: target.appName,
        windowTitle: target.title,
        hwnd: target.hwnd,
        pid: Number(target.pid || 0),
        targetedWindow: null,
        error: (res && res.error) || "minimize_failed",
        reply: `Couldn't minimize ${target.appName}.`,
      };
    }
    const post = await verifyWindowPostcondition({
      action: "minimize",
      target,
      uia,
      selfPid,
      pollIntervalMs: Math.max(10, Math.min(80, verifyDelayMs)),
    });
    return {
      ok: post.ok,
      lane: "L0",
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      pid: Number(target.pid || 0),
      targetedWindow: post.ok ? targetedWindow : null,
      ...(post.ok ? {} : { error: post.error || "minimize_unconfirmed" }),
      reply: post.ok
        ? `Minimized ${target.appName} (${target.title})`
        : `Couldn't confirm ${target.appName} minimized (${post.error || "unconfirmed"}).`,
    };
  }

  if (action === "maximize") {
    const res = typeof uia.maximizeWindow === "function"
      ? await uia.maximizeWindow({ hwnd: target.hwnd, selfPid })
      : { ok: false, error: "maximize_unavailable" };
    if (!res || !res.ok) {
      return {
        ok: false,
        lane: "L0",
        appName: target.appName,
        windowTitle: target.title,
        hwnd: target.hwnd,
        pid: Number(target.pid || 0),
        targetedWindow: null,
        error: (res && res.error) || "maximize_failed",
        reply: `Couldn't maximize ${target.appName}.`,
      };
    }
    const post = await verifyWindowPostcondition({
      action: "maximize",
      target,
      uia,
      selfPid,
      pollIntervalMs: Math.max(10, Math.min(80, verifyDelayMs)),
    });
    return {
      ok: post.ok,
      lane: "L0",
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      pid: Number(target.pid || 0),
      targetedWindow: post.ok ? targetedWindow : null,
      ...(post.ok ? {} : { error: post.error || "maximize_unconfirmed" }),
      reply: post.ok
        ? `Maximized ${target.appName} (${target.title})`
        : `Couldn't confirm ${target.appName} maximized (${post.error || "unconfirmed"}).`,
    };
  }

  if (action === "restore") {
    const res = typeof uia.restoreWindow === "function"
      ? await uia.restoreWindow({ hwnd: target.hwnd, selfPid })
      : typeof uia.focusApp === "function"
        ? await uia.focusApp({ hwnd: target.hwnd, selfPid })
        : { ok: false, error: "restore_unavailable" };
    if (!res || !res.ok) {
      return {
        ok: false,
        lane: "L0",
        appName: target.appName,
        windowTitle: target.title,
        hwnd: target.hwnd,
        pid: Number(target.pid || 0),
        targetedWindow: null,
        error: (res && res.error) || "restore_failed",
        reply: `Couldn't restore ${target.appName}.`,
      };
    }
    const post = await verifyWindowPostcondition({
      action: "restore",
      target,
      uia,
      selfPid,
      pollIntervalMs: Math.max(10, Math.min(80, verifyDelayMs)),
    });
    return {
      ok: post.ok,
      lane: "L0",
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      pid: Number(target.pid || 0),
      targetedWindow: post.ok ? targetedWindow : null,
      ...(post.ok ? {} : { error: post.error || "restore_unconfirmed" }),
      reply: post.ok
        ? `Restored ${target.appName} (${target.title})`
        : `Couldn't confirm ${target.appName} restored (${post.error || "unconfirmed"}).`,
    };
  }

  // Close window + authoritatively verify closure (at most one closeWindow dispatch!)
  const closeRes = await uia.closeWindow({ hwnd: target.hwnd, selfPid });
  if (!closeRes || !closeRes.ok) {
    return {
      ok: false,
      lane: "L0",
      closeState: "native_action_failed",
      targetedWindow: null,
      error: (closeRes && closeRes.error) || "close_failed",
      reply: `Couldn't close ${target.appName}: ${(closeRes && closeRes.error) || "blocked"}.`,
    };
  }

  const closePost = await verifyWindowPostcondition({
    action: "close",
    target,
    uia,
    selfPid,
    pollIntervalMs: Math.max(15, Math.min(100, verifyDelayMs)),
  });
  if (!closePost.ok) {
    if (closePost.error === "close_pending_confirmation" && typeof uia.focusApp === "function") {
      await uia.focusApp({ hwnd: target.hwnd, selfPid }).catch(() => {});
    }
    return {
      ok: false,
      lane: "L0",
      error: closePost.error || "verification_unavailable",
      closeState: closePost.closeState || "verification_unavailable",
      ...(closePost.hasConfirmationDialog !== undefined ? { hasConfirmationDialog: closePost.hasConfirmationDialog } : {}),
      appName: target.appName,
      windowTitle: target.title,
      hwnd: target.hwnd,
      pid: Number(target.pid || 0),
      targetedWindow: null,
      reply:
        closePost.error === "close_pending_confirmation"
          ? `Asked ${target.appName} to close, but its window is still open (check if it's asking to save changes).`
          : `Couldn't verify that ${target.appName} closed (${closePost.error || "unconfirmed"}).`,
    };
  }

  return {
    ok: true,
    lane: "L0",
    closedVerified: true,
    closeState: "confirmed_closed",
    appName: target.appName,
    windowTitle: target.title,
    hwnd: target.hwnd,
    pid: Number(target.pid || 0),
    targetedWindow,
    reply: `Closed ${target.appName} (${target.title})`,
  };
}

/**
 * Focus an open app window. Explicit application requests never fall back to a
 * browser tab whose title merely contains the app name. Tab fallback remains
 * available only for non-app targets such as known websites.
 */
async function executeVerifiedFocusApp(
  { query = "", command = "", explicitApp = false } = {},
  { uia, selectTabFn = null, selfPid = process.pid } = {}
) {
  if (!uia || typeof uia.focusApp !== "function") {
    return { ok: false, lane: "L0", error: "uia_unavailable", reply: "Window switching is unavailable right now." };
  }

  const targetClass = classifyFocusTarget(query, { command, explicitApp });
  const lookupQuery = targetClass.query || String(query || "").trim();
  const requireAppIdentity = targetClass.targetType === "app" || targetClass.isExplicitApp;

  if (typeof uia.windows === "function") {
    const winsRes = await uia.windows({ selfPid, includeMinimized: true }).catch(() => null);
    const hits = findMatchingOpenWindows((winsRes && winsRes.windows) || [], {
      query: lookupQuery,
      processHints: (targetClass.plan && targetClass.plan.processHints) || [],
      explicitApp: requireAppIdentity,
    });
    const processHits = hits.filter((h) => h.tierScore >= 90);
    const candidateHits = requireAppIdentity ? processHits : hits;
    if (candidateHits.length > 1) {
      return {
        ok: false,
        lane: "L0",
        error: "ambiguous_target",
        needsClarification: true,
        targetType: targetClass.targetType,
        reply: `Multiple open windows match "${lookupQuery}". Please clarify which one to focus.`,
      };
    }
    if (candidateHits.length === 1) {
      const chosen = candidateHits[0].window;
      const fg = await uia.focusApp({ hwnd: chosen.hwnd, query: lookupQuery, selfPid }).catch(() => null);
      if (fg && fg.ok) {
        if (requireAppIdentity) {
          const appCheck = doesWindowMatchAppTarget(lookupQuery, {
            appName: fg.appName || chosen.appName,
            windowTitle: fg.title || chosen.title,
            hwnd: fg.hwnd || chosen.hwnd,
          }, { plan: targetClass.plan });
          if (!appCheck.matched) {
            return {
              ok: false,
              lane: "L0",
              error: "window_not_found",
              targetType: "app",
              reply: `Couldn't find an open ${lookupQuery} window.`,
            };
          }
        }
        return {
          ok: true,
          lane: "L0",
          targetType: targetClass.targetType,
          appName: fg.appName || chosen.appName,
          windowTitle: fg.title || chosen.title,
          hwnd: fg.hwnd || chosen.hwnd || 0,
          reply: `Switched to ${fg.appName || chosen.appName} (${fg.title || chosen.title})`,
        };
      }
    } else if (requireAppIdentity) {
      return {
        ok: false,
        lane: "L0",
        error: "window_not_found",
        targetType: "app",
        reply: `Couldn't find an open ${lookupQuery} window.`,
      };
    }
  }

  const res = await uia.focusApp({ query: lookupQuery, selfPid });
  if (res && res.ok) {
    if (requireAppIdentity) {
      const appCheck = doesWindowMatchAppTarget(lookupQuery, {
        appName: res.appName,
        windowTitle: res.title,
        hwnd: res.hwnd,
      }, { plan: targetClass.plan });
      if (!appCheck.matched) {
        return {
          ok: false,
          lane: "L0",
          error: "window_not_found",
          targetType: "app",
          reply: `Couldn't find an open ${lookupQuery} window.`,
        };
      }
    }
    return {
      ok: true,
      lane: "L0",
      targetType: targetClass.targetType,
      appName: res.appName,
      windowTitle: res.title,
      hwnd: res.hwnd || 0,
      reply: `Switched to ${res.appName} (${res.title})`,
    };
  }

  const allowTabFallback =
    !requireAppIdentity &&
    targetClass.targetType !== "app" &&
    !isBrowserQuery(lookupQuery) &&
    typeof selectTabFn === "function" &&
    lookupQuery;
  if (allowTabFallback) {
    try {
      const tabRes = await selectTabFn({ query: lookupQuery });
      if (tabRes && tabRes.ok && tabRes.tab) {
        const fg = await focusBrowserOnScreen(uia, tabRes.tab.browser || "chrome", selfPid);
        if (fg && fg.ok && Number(fg.hwnd || 0) > 0) {
          return {
            ok: true,
            lane: "L0",
            viaTab: true,
            targetType: "tab",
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
    targetType: targetClass.targetType,
    reply: isBrowserQuery(lookupQuery)
      ? `No visible ${lookupQuery} window is open on this screen right now.`
      : requireAppIdentity
        ? `Couldn't find an open ${lookupQuery} window.`
        : `Couldn't find an open window or browser tab matching "${lookupQuery}".`,
  };
}

module.exports = {
  BROWSER_PROCESS_SET,
  PROCESS_ALIASES,
  PROCESS_FAMILY_EQUIVALENTS,
  normalizeProcName,
  classifyFocusTarget,
  doesUrlMatchExpectedTarget,
  doesWindowMatchAppTarget,
  findMatchingOpenWindow,
  findMatchingOpenWindows,
  waitForMatchingWindow,
  isRectOnTargetDisplay,
  validateWindowStateObservation,
  observeAuthoritativeWindowState,
  verifyWindowPostcondition,
  executeVerifiedOpen,
  executeVerifiedWindowManage,
  executeVerifiedFocusApp,
};
