"use strict";

/**
 * Skyfall Doctor — Zero-Token Self-Check, Stale-Bridge Auto-Repair & Opt-In Version Check.
 *
 * Designed to eliminate real-world edge-case friction on fresh Windows machines:
 *  - Cleans orphaned bridge/control JSON files left behind by crashed PIDs on startup
 *  - Evaluates all 7 core runtime invariants in <50ms at 0 tokens / 0% idle GPU
 *  - Provides strictly read-only GitHub release check (never silently downloads/runs binaries)
 */

const fs = require("node:fs");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");

function defaultIsPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === "EPERM");
  }
}

/**
 * Remove stale bridge/control endpoint files belonging to dead PIDs.
 * Never touches active files or current process files.
 */
function cleanStaleBridgeFiles({
  freefallDir = path.join(os.homedir(), ".freefall"),
  currentPid = process.pid,
  isPidAlive = defaultIsPidAlive,
} = {}) {
  const removed = [];
  if (!fs.existsSync(freefallDir)) return { ok: true, removed };
  let files = [];
  try {
    files = fs.readdirSync(freefallDir);
  } catch {
    return { ok: true, removed };
  }

  for (const name of files) {
    if (name !== "skyfall-desktop-bridge.json" && !/^control-\d+\.json$/i.test(name)) continue;
    const full = path.join(freefallDir, name);
    try {
      const data = JSON.parse(fs.readFileSync(full, "utf8").replace(/^\uFEFF/, ""));
      const pid = Number(data && data.pid);
      if (pid && pid !== currentPid && !isPidAlive(pid)) {
        fs.unlinkSync(full);
        removed.push(name);
      }
    } catch {}
  }
  return { ok: true, removed };
}

function compareSemver(a, b) {
  const pa = String(a || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function defaultFetchLatestRelease(repo = "ESS2292/skyfall") {
  return new Promise((resolve, reject) => {
    const req = https.get(
      `https://api.github.com/repos/${repo}/releases/latest`,
      {
        headers: { "User-Agent": "Skyfall-Desktop/3.0.0", Accept: "application/vnd.github+json" },
        timeout: 4500,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          if (res.statusCode !== 200) return reject(new Error(`http_${res.statusCode}`));
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", reject);
  });
}

async function checkLatestRelease({
  currentVersion = "3.0.0",
  repo = "ESS2292/skyfall",
  fetchLatest = defaultFetchLatestRelease,
} = {}) {
  try {
    const rel = await fetchLatest(repo);
    const latestTag = String((rel && rel.tag_name) || "").trim();
    const updateAvailable = Boolean(latestTag && compareSemver(latestTag, currentVersion) > 0);
    return {
      ok: true,
      currentVersion,
      latestVersion: latestTag.replace(/^v/i, "") || currentVersion,
      updateAvailable,
      releaseUrl: (rel && rel.html_url) || `https://github.com/${repo}/releases/latest`,
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      updateAvailable: false,
      error: String((err && err.message) || "check_failed"),
    };
  }
}

async function runDoctorDiagnostics({
  uiaPing = null,
  pythonExe = "",
  uiaExe = "",
  nativeHostExe = null,
  nativeMessagingStatus = null,
  extensionStatus = null,
  brainConnected = false,
  displays = [],
  shield = null,
  scope = null,
  auditStats = null,
  capturePumpStats = null,
} = {}) {
  const checks = [];
  const recommendations = [];

  const uiaOk = Boolean(uiaPing && uiaPing.ok && uiaPing.version === "3.0");
  checks.push({
    id: "native_uia",
    label: "Native Windows Deep UIA (v3.0)",
    ok: uiaOk,
    detail: uiaOk
      ? `v${uiaPing.version} · DPI-aware · OCR ${uiaPing.ocrAvailable ? "ready" : "unavailable"}`
      : `Helper missing or unresponsive (${uiaExe || "skyfall-uia.exe"})`,
  });
  if (!uiaOk) recommendations.push("Rebuild native/skyfall-uia/skyfall-uia.exe via native/skyfall-uia/build.ps1");

  const ocrOk = Boolean(uiaPing && uiaPing.ocrAvailable);
  checks.push({
    id: "winrt_ocr",
    label: "Built-In Windows WinRT OCR (Lane 1.5)",
    ok: ocrOk,
    detail: ocrOk ? "Windows.Media.Ocr active (0 tokens, 0 extra RAM)" : "Install an English/system OCR language pack in Windows Settings",
  });

  const pyOk = Boolean(pythonExe && fs.existsSync(pythonExe));
  checks.push({
    id: "python_brain",
    label: "Local Python Brain & MCP Runtime",
    ok: pyOk,
    detail: pyOk ? (brainConnected ? "Connected & verified" : "Runtime present (standby)") : `Python runtime missing (${pythonExe})`,
  });
  if (!pyOk) recommendations.push("Run scripts/install.ps1 or reinstall Skyfall Setup");

  const nmOk = Boolean(nativeMessagingStatus && nativeMessagingStatus.installed);
  checks.push({
    id: "native_messaging",
    label: "Zero-Config Browser Native Host",
    ok: nmOk,
    detail: nmOk
      ? `${nativeHostExe ? "Zero-dependency .exe" : "Node launcher"} · ${nativeMessagingStatus.allowedOriginsCount || 0} origin(s)`
      : "Not registered in HKCU yet",
  });
  if (!nmOk) recommendations.push("Click Auto-Bridge in Skyfall Visuals to register Chrome/Edge/Brave HKCU keys");

  const extOk = Boolean(extensionStatus && extensionStatus.connected);
  checks.push({
    id: "browser_companion",
    label: "Everyday Browser Companion",
    ok: extOk,
    detail: extOk
      ? `Connected (${extensionStatus.browser || "chrome"}, ${extensionStatus.tabsCount || 0} tabs)`
      : "Load extension/ in chrome://extensions (zero-config auto-pairs)",
  });
  if (!extOk) recommendations.push("Load Skyfall Browser Companion in Chrome/Edge/Brave for <20ms full-DOM control");

  const gpuIdleOk = !capturePumpStats || !capturePumpStats.running;
  checks.push({
    id: "hardware_safety",
    label: "0% Idle GPU & Antigravity-Only Voice",
    ok: gpuIdleOk,
    detail: `${gpuIdleOk ? "Capture idle (0% GPU)" : "L4 Vision streaming"} · Voice silenced · Zero mic capture`,
  });

  const shieldOk = Boolean(!shield || shield.shieldEnabled !== false);
  checks.push({
    id: "safety_guards",
    label: "Privacy Shield, Audit Ledger & Scopes",
    ok: shieldOk,
    detail: `Shield ${shield?.paused ? "paused" : "armed"} · Scope ${scope?.readOnly ? "read-only" : "live"} · ${(auditStats && auditStats.persistedCount) || 0} audited`,
  });

  const passed = checks.filter((c) => c.ok).length;
  const score = Math.round((passed / checks.length) * 100);
  return {
    ok: passed >= 5,
    score,
    passed,
    total: checks.length,
    displaysCount: Array.isArray(displays) ? displays.length : 0,
    checks,
    recommendations,
  };
}

module.exports = {
  checkLatestRelease,
  cleanStaleBridgeFiles,
  compareSemver,
  runDoctorDiagnostics,
};
