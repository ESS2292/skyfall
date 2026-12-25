"use strict";

/**
 * Subscription Discovery & 1-Click Sign-In Manager for Skyfall.
 * Detects the user's existing Google Gemini (Antigravity CLI `agy` or Gemini CLI),
 * Claude Pro/Max (Claude CLI), ChatGPT (Codex CLI), GitHub Copilot (Copilot CLI),
 * and Free Local AI (Ollama) plans without reading or storing any OAuth tokens or secrets.
 */

const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

function findFirstExisting(candidates) {
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function findInPath(names) {
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function findCodexBin() {
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA || "";
  const appData = process.env.APPDATA || "";
  const extra = [];
  const codexBase = path.join(localApp, "OpenAI", "Codex", "bin");
  if (fs.existsSync(codexBase)) {
    try {
      for (const d of fs.readdirSync(codexBase)) {
        extra.push(path.join(codexBase, d, "codex.exe"));
      }
    } catch {}
  }
  return (
    findFirstExisting([
      path.join(home, ".local", "bin", "codex.exe"),
      ...extra,
      path.join(appData, "npm", "codex.cmd"),
      path.join(home, ".bun", "bin", "codex.exe"),
    ]) || findInPath(["codex.exe", "codex.cmd", "codex"])
  );
}

function findClaudeBin() {
  const home = os.homedir();
  const appData = process.env.APPDATA || "";
  return (
    findFirstExisting([
      path.join(home, ".local", "bin", "claude.exe"),
      path.join(appData, "npm", "claude.cmd"),
      path.join(home, ".bun", "bin", "claude.exe"),
    ]) || findInPath(["claude.exe", "claude.cmd", "claude"])
  );
}

function findCopilotBin() {
  const home = os.homedir();
  const localApp = process.env.LOCALAPPDATA || "";
  return (
    findFirstExisting([
      path.join(localApp, "Programs", "Microsoft VS Code", "bin", "copilot-shim", "copilot.exe"),
      path.join(home, ".local", "bin", "copilot.exe"),
    ]) || findInPath(["copilot.exe", "copilot.cmd", "copilot"])
  );
}

function findAgyBin(env = process.env, home = os.homedir()) {
  const explicit = String((env && env.SKYFALL_AGY_BIN) || "").trim();
  if (explicit && fs.existsSync(explicit)) return explicit;

  const localApp = (env && env.LOCALAPPDATA) || "";
  const candidates = [
    localApp ? path.join(localApp, "agy", "bin", "agy.exe") : "",
    path.join(home, "AppData", "Local", "agy", "bin", "agy.exe"),
    path.join(home, ".local", "bin", "agy.exe"),
    path.join(home, ".local", "bin", "agy"),
  ];
  const direct = findFirstExisting(candidates);
  if (direct) return direct;

  const pathDirs = String((env && env.PATH) || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of ["agy.exe", "agy.cmd", "agy"]) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function findAntigravityAppBin(env = process.env, home = os.homedir()) {
  const explicit = String((env && env.SKYFALL_ANTIGRAVITY_APP) || "").trim();
  if (explicit && fs.existsSync(explicit) && !/\bagy(?:\.exe|\.cmd)?$/i.test(path.basename(explicit))) {
    return explicit;
  }

  const localApp = (env && env.LOCALAPPDATA) || "";
  const progFiles = (env && env.ProgramFiles) || "";
  const progFilesX86 = (env && env["ProgramFiles(x86)"]) || "";
  const candidates = [
    localApp ? path.join(localApp, "Programs", "antigravity", "Antigravity.exe") : "",
    localApp ? path.join(localApp, "Programs", "Antigravity", "Antigravity.exe") : "",
    localApp ? path.join(localApp, "antigravity", "Antigravity.exe") : "",
    path.join(home, "AppData", "Local", "Programs", "antigravity", "Antigravity.exe"),
    path.join(home, "AppData", "Local", "Programs", "Antigravity", "Antigravity.exe"),
    progFiles ? path.join(progFiles, "Antigravity", "Antigravity.exe") : "",
    progFiles ? path.join(progFiles, "antigravity", "Antigravity.exe") : "",
    progFilesX86 ? path.join(progFilesX86, "Antigravity", "Antigravity.exe") : "",
  ];
  const direct = findFirstExisting(candidates);
  if (direct) return direct;

  const pathDirs = String((env && env.PATH) || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const full = path.join(dir, "Antigravity.exe");
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function launchAntigravityApp(appBin, deps = {}) {
  if (!appBin) return { ok: false, error: "antigravity_app_not_found" };
  const spawnFn = deps.spawn || spawn;
  const child = spawnFn(appBin, [], {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  if (child && typeof child.unref === "function") child.unref();
  return { ok: true, pid: (child && child.pid) || null, appPath: appBin };
}

async function routeVoiceToAntigravityApp(deps = {}) {
  const focusApp = typeof deps.focusApp === "function" ? deps.focusApp : null;
  const findApp = deps.findAntigravityAppBin || findAntigravityAppBin;
  const launchApp = deps.launchAntigravityApp || launchAntigravityApp;
  const openExternal = typeof deps.openExternal === "function" ? deps.openExternal : null;
  const selfPid = Number(deps.selfPid) || process.pid;
  const sleepMs = Math.max(1, Number(deps.sleepMs) || 250);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  if (focusApp) {
    const focused = await focusApp({ query: "Antigravity", selfPid }).catch(() => null);
    if (focused && focused.ok) {
      return {
        ok: true,
        on: false,
        routedToAntigravity: true,
        target: "antigravity_app",
        launched: false,
        hwnd: focused.hwnd || null,
        message:
          "Switched to the Antigravity app for Voice Mode — start a Voice Call there (Skyfall Desktop stays silent with zero mic contention).",
      };
    }
  }

  const appBin = findApp();
  if (appBin) {
    const launched = launchApp(appBin, deps);
    let focusedHwnd = null;
    if (focusApp) {
      for (let i = 0; i < 6; i++) {
        await wait(sleepMs);
        const focused = await focusApp({ query: "Antigravity", selfPid }).catch(() => null);
        if (focused && focused.ok) {
          focusedHwnd = focused.hwnd || null;
          break;
        }
      }
    }
    return {
      ok: true,
      on: false,
      routedToAntigravity: true,
      target: "antigravity_app",
      launched: Boolean(launched && launched.ok),
      appPath: appBin,
      hwnd: focusedHwnd,
      message:
        "Opened the Antigravity app for Voice Mode — start your Voice Call there while Skyfall runs silently in the background.",
    };
  }

  if (openExternal) {
    try {
      await openExternal("antigravity://");
    } catch {}
  }
  return {
    ok: true,
    on: false,
    routedToAntigravity: true,
    target: "antigravity_app",
    launched: Boolean(openExternal),
    message:
      "Voice Mode runs in the Antigravity desktop app — open Antigravity to start a Voice Call.",
  };
}

function findGeminiBin() {
  const home = os.homedir();
  const appData = process.env.APPDATA || "";
  const progFiles = process.env.ProgramFiles || "";
  const nodeBin = findInPath(["node.exe", "node"]);
  const nodeDir = nodeBin ? path.dirname(nodeBin) : "";
  return (
    findFirstExisting([
      path.join(home, ".local", "bin", "gemini.exe"),
      path.join(home, ".local", "bin", "gemini.cmd"),
      path.join(appData, "npm", "gemini.cmd"),
      nodeDir ? path.join(nodeDir, "gemini.cmd") : "",
      nodeDir ? path.join(nodeDir, "gemini.exe") : "",
      progFiles ? path.join(progFiles, "nodejs", "gemini.cmd") : "",
      path.join(home, ".bun", "bin", "gemini.exe"),
    ]) || findInPath(["gemini.exe", "gemini.cmd", "gemini"])
  );
}

function findNpmBin() {
  const progFiles = process.env.ProgramFiles || "";
  const nodeBin = findInPath(["node.exe", "node"]);
  const nodeDir = nodeBin ? path.dirname(nodeBin) : "";
  return (
    findFirstExisting([
      nodeDir ? path.join(nodeDir, "npm.cmd") : "",
      progFiles ? path.join(progFiles, "nodejs", "npm.cmd") : "",
    ]) || findInPath(["npm.cmd", "npm"])
  );
}

function openVisiblePowerShell(title, psScript, env) {
  const encoded = Buffer.from(psScript, "utf16le").toString("base64");
  const child = spawn(
    "cmd.exe",
    ["/d", "/c", "start", title, "powershell.exe", "-NoLogo", "-NoExit", "-EncodedCommand", encoded],
    { detached: true, stdio: "ignore", windowsHide: true, env }
  );
  child.unref();
}

function isSubscriptionSpec(spec) {
  const s = String(spec || "").trim().toLowerCase();
  return (
    s.startsWith("gemini-sub:") ||
    s.startsWith("agy:") ||
    s.startsWith("antigravity:") ||
    s.startsWith("google-sub:") ||
    s.startsWith("claude-sub:") ||
    s.startsWith("chatgpt:") ||
    s.startsWith("copilot-sub:")
  );
}

function formatGeminiModelLabel(modelRaw) {
  const model = String(modelRaw || "").trim();
  const low = model.toLowerCase();
  if (!low || low === "auto") return "Auto";
  if (low.includes("hydrogen")) return "Hydrogen";
  if (low.includes("carbon")) return "Carbon";
  if (low.includes("neon")) {
    if (low.includes("xhigh")) return "Neon XHigh";
    if (low.includes("high")) return "Neon High";
    return "Neon";
  }
  if (low.includes("helium")) return "Helium";
  if (low.includes("flash")) return "Flash";
  if (low.includes("pro")) return "Pro";
  return model;
}

function formatPlanLabel(spec) {
  const raw = String(spec || "fake:demo").trim();
  const low = raw.toLowerCase();
  if (!raw || low.startsWith("fake:")) return "Demo Mode";
  for (const prefix of ["gemini-sub:", "agy:", "antigravity:", "google-sub:"]) {
    if (low.startsWith(prefix)) {
      return `Gemini Plan · ${formatGeminiModelLabel(raw.slice(prefix.length))}`;
    }
  }
  if (low.startsWith("claude-sub:")) {
    const model = raw.slice("claude-sub:".length).toLowerCase();
    const nice = model === "haiku" ? "Fast" : model === "sonnet" ? "Balanced" : model === "opus" ? "Smartest" : model || "Fast";
    return `Claude Plan · ${nice}`;
  }
  if (low.startsWith("chatgpt:")) {
    const model = raw.slice("chatgpt:".length);
    return model ? `ChatGPT Plan · ${model}` : "ChatGPT Plan · Auto";
  }
  if (low.startsWith("copilot-sub:")) {
    const model = raw.slice("copilot-sub:".length);
    return !model || model === "auto" ? "GitHub Copilot · Auto" : `GitHub Copilot · ${model}`;
  }
  if (low.startsWith("ollama:")) {
    const model = raw.slice("ollama:".length);
    return `Private Local · ${model || "Ollama"}`;
  }
  if (low.startsWith("lmstudio:")) return "Private Local · LM Studio";
  if (low.startsWith("openai:")) return `OpenAI API · ${raw.slice(7)}`;
  if (low.startsWith("anthropic:")) return `Anthropic API · ${raw.slice(10)}`;
  if (low.startsWith("gemini:")) return `Gemini API · ${raw.slice(7)}`;
  if (low.startsWith("openrouter:")) return `OpenRouter · ${raw.slice(11).split("/").pop()}`;
  if (low.startsWith("deepseek:")) return `DeepSeek API · ${raw.slice(9)}`;
  return raw;
}

function runQuick(bin, args, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const cleanEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
    }
    const isWinCmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
    const execBin = isWinCmd ? "cmd.exe" : bin;
    const execArgs = isWinCmd ? ["/d", "/s", "/c", bin, ...args] : args;
    execFile(execBin, execArgs, { timeout: timeoutMs, windowsHide: true, env: cleanEnv }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || "").trim(),
        stderr: String(stderr || "").trim(),
      });
    });
  });
}

async function probeAgyAuth(agyBin, runQuickFn = runQuick) {
  if (!agyBin) return { signedIn: false };
  const st = await runQuickFn(agyBin, ["login", "--status"], 5000);
  const combined = `${st.stdout || ""} ${st.stderr || ""}`;
  const signedIn = Boolean(
    st.ok &&
      /\b(signed in|logged in|authenticated)\b/i.test(combined) &&
      !/not signed in|signed out|logged out|unauthenticated/i.test(combined)
  );
  return { signedIn };
}

function queryOllamaModels(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ hostname: "127.0.0.1", port: 11434, path: "/api/tags", timeout: timeoutMs }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const data = JSON.parse(body);
          const models = Array.isArray(data.models) ? data.models.map((m) => m.name) : [];
          resolve({ running: true, models });
        } catch {
          resolve({ running: false, models: [] });
        }
      });
    });
    req.on("error", () => resolve({ running: false, models: [] }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ running: false, models: [] });
    });
  });
}

const AGY_GEMINI_MODELS = [
  { label: "Gemini 4 Hydrogen · Fast (Default)", spec: "agy:gemini-4-hydrogen-low" },
  { label: "Gemini 4 Carbon · Balanced", spec: "agy:gemini-4-carbon-medium" },
  { label: "Gemini 4 Neon · Smartest", spec: "agy:gemini-4-neon-medium" },
  { label: "Gemini 4 Neon High · Deep Reasoning", spec: "agy:gemini-4-neon-high" },
];

const LEGACY_GEMINI_MODELS = [
  { label: "Auto (Best on your Google plan)", spec: "gemini-sub:auto" },
  { label: "Gemini 3.5 Flash (Fastest)", spec: "gemini-sub:gemini-3.5-flash" },
  { label: "Gemini 2.5 Pro (Smartest)", spec: "gemini-sub:gemini-2.5-pro" },
];

async function detectGemini(deps = {}) {
  const findAgy = deps.findAgyBin || findAgyBin;
  const probeAgy = deps.probeAgyAuth || probeAgyAuth;
  const findGemini = deps.findGeminiBin || findGeminiBin;
  const existsSync = deps.existsSync || fs.existsSync;
  const home = deps.homedir ? deps.homedir() : os.homedir();

  const agyBin = findAgy();
  let agySignedIn = false;
  if (agyBin) {
    const auth = await probeAgy(agyBin);
    agySignedIn = Boolean(auth && auth.signedIn);
  }

  const geminiBin = findGemini();
  const geminiDir = path.join(home, ".gemini");
  const hasGeminiOauth =
    existsSync(path.join(geminiDir, "oauth_creds.json")) ||
    existsSync(path.join(geminiDir, "google_accounts.json"));
  const geminiSignedIn = Boolean(geminiBin && hasGeminiOauth);

  const installed = Boolean(agyBin || geminiBin);
  const signedIn = Boolean(agySignedIn || geminiSignedIn);
  const backend = agySignedIn
    ? "agy"
    : geminiSignedIn
      ? "gemini"
      : agyBin
        ? "agy"
        : geminiBin
          ? "gemini"
          : null;

  let planLabel = "1-click setup";
  let tagline = "Use your Google account or AI Pro plan — no API key needed.";
  if (agySignedIn) {
    planLabel = "Connected · Antigravity";
    tagline = "Connected via Antigravity — uses your Google subscription with zero API keys.";
  } else if (geminiSignedIn) {
    planLabel = "Connected · Google";
  } else if (agyBin) {
    planLabel = "Sign in · Antigravity";
    tagline = "Sign in to your Google account via Antigravity — no API key needed.";
  } else if (geminiBin) {
    planLabel = "Sign in needed";
  }

  return {
    id: "gemini",
    vendorPrefix: backend === "agy" ? "agy:" : "gemini-sub:",
    name: "Google Gemini",
    badge: backend === "agy" ? "Antigravity · Google AI" : "Google AI Pro / Free",
    accent: "#8ab4f8",
    tagline,
    installed,
    signedIn,
    connected: signedIn,
    backend,
    planLabel,
    installUrl: "https://geminicli.com",
    defaultSpec: backend === "agy" ? "agy:gemini-4-hydrogen-low" : "gemini-sub:auto",
    models: backend === "agy" ? AGY_GEMINI_MODELS : LEGACY_GEMINI_MODELS,
  };
}

async function detectChatGPT() {
  const bin = findCodexBin();
  const models = [
    { label: "Auto (Best on your plan)", spec: "chatgpt:" },
    { label: "GPT-5.4 (Fast & Smart)", spec: "chatgpt:gpt-5.4" },
    { label: "GPT-5.3 Codex", spec: "chatgpt:gpt-5.3-codex" },
  ];
  if (!bin) {
    return {
      id: "chatgpt",
      vendorPrefix: "chatgpt:",
      name: "ChatGPT",
      badge: "Plus / Pro Plan",
      accent: "#81c995",
      tagline: "Use your existing ChatGPT subscription — no API key needed.",
      installed: false,
      signedIn: false,
      connected: false,
      planLabel: "Not installed",
      installUrl: "https://developers.openai.com/codex",
      defaultSpec: "chatgpt:",
      models,
    };
  }
  const st = await runQuick(bin, ["login", "status"]);
  const combined = `${st.stdout} ${st.stderr}`;
  const signedIn = /logged in/i.test(combined);
  return {
    id: "chatgpt",
    vendorPrefix: "chatgpt:",
    name: "ChatGPT",
    badge: "Plus / Pro Plan",
    accent: "#81c995",
    tagline: "Use your existing ChatGPT subscription — no API key needed.",
    installed: true,
    signedIn,
    connected: signedIn,
    planLabel: signedIn ? "Signed in" : "Sign in needed",
    installUrl: "https://developers.openai.com/codex",
    defaultSpec: "chatgpt:",
    models,
  };
}

async function detectClaude() {
  const bin = findClaudeBin();
  const models = [
    { label: "Fastest · Haiku (~0.6s)", spec: "claude-sub:haiku" },
    { label: "Balanced · Sonnet", spec: "claude-sub:sonnet" },
    { label: "Smartest · Opus", spec: "claude-sub:opus" },
  ];
  if (!bin) {
    return {
      id: "claude",
      vendorPrefix: "claude-sub:",
      name: "Claude",
      badge: "Pro / Max Plan",
      accent: "#e6a972",
      tagline: "Use your Claude.ai subscription — ultra-fast & accurate.",
      installed: false,
      signedIn: false,
      connected: false,
      planLabel: "Not installed",
      installUrl: "https://claude.ai/code",
      defaultSpec: "claude-sub:haiku",
      models,
    };
  }
  const st = await runQuick(bin, ["auth", "status"]);
  let signedIn = false;
  let planLabel = "Sign in needed";
  try {
    const info = JSON.parse(st.stdout || "{}");
    signedIn = Boolean(info.loggedIn);
    if (signedIn) {
      const tier = info.subscriptionType || info.planTier || "";
      const niceTier = tier ? tier.charAt(0).toUpperCase() + tier.slice(1).toLowerCase() : "Claude.ai";
      planLabel = `Connected · ${niceTier}`;
    }
  } catch {
    signedIn = fs.existsSync(path.join(os.homedir(), ".claude", ".credentials.json"));
    if (signedIn) planLabel = "Connected · Claude.ai";
  }
  return {
    id: "claude",
    vendorPrefix: "claude-sub:",
    name: "Claude",
    badge: "Pro / Max Plan",
    accent: "#e6a972",
    tagline: "Use your Claude.ai subscription — ultra-fast & accurate.",
    installed: true,
    signedIn,
    connected: signedIn,
    planLabel,
    installUrl: "https://claude.ai/code",
    defaultSpec: "claude-sub:haiku",
    models,
  };
}

async function detectCopilot() {
  const bin = findCopilotBin();
  const hasDir = fs.existsSync(path.join(os.homedir(), ".copilot"));
  const signedIn = Boolean(bin && hasDir);
  return {
    id: "copilot",
    vendorPrefix: "copilot-sub:",
    name: "GitHub Copilot",
    badge: "Pro / Business",
    accent: "#c4c7d0",
    tagline: "Use your Copilot subscription across GPT, Claude & Gemini.",
    installed: Boolean(bin),
    signedIn,
    connected: signedIn,
    planLabel: signedIn ? "Signed in" : bin ? "Sign in needed" : "Not installed",
    installUrl: "https://github.com/features/copilot",
    defaultSpec: "copilot-sub:auto",
    models: [
      { label: "Auto (Best on Copilot)", spec: "copilot-sub:auto" },
      { label: "Claude Sonnet 4.5", spec: "copilot-sub:claude-sonnet-4.5" },
      { label: "GPT-4.1", spec: "copilot-sub:gpt-4.1" },
    ],
  };
}

async function detectOllama() {
  const res = await queryOllamaModels();
  const isVision = (s) => /(vl|vision|gemma4|minicpm|llava|pixtral)/i.test(s);
  const visionFirst = [...res.models].sort((a, b) => (isVision(a) ? 0 : 1) - (isVision(b) ? 0 : 1));
  const top = visionFirst[0] || "gemma4:e2b";
  return {
    id: "ollama",
    vendorPrefix: "ollama:",
    name: "Private on This PC",
    badge: "100% Free & Offline",
    accent: "#a8c7fa",
    tagline: "Runs locally via Ollama. Nothing ever leaves your computer.",
    fullWidth: true,
    installed: res.running,
    signedIn: res.running && res.models.length > 0,
    connected: res.running && res.models.length > 0,
    planLabel: res.running
      ? res.models.length
        ? `${res.models.length} local model${res.models.length === 1 ? "" : "s"} ready`
        : "Running (no models installed)"
      : "Ollama not running",
    installUrl: "https://ollama.com/download",
    defaultSpec: `ollama:${top}`,
    models: visionFirst.length
      ? visionFirst.slice(0, 8).map((m) => ({
          label: isVision(m) ? `${m} · Sees Screen` : m,
          spec: `ollama:${m}`,
        }))
      : [{ label: "gemma4:e2b · Sees Screen", spec: "ollama:gemma4:e2b" }],
  };
}

async function detectAllSubscriptions() {
  const [gemini, claude, chatgpt, copilot, ollama] = await Promise.all([
    detectGemini(),
    detectClaude(),
    detectChatGPT(),
    detectCopilot(),
    detectOllama(),
  ]);
  const plans = [gemini, claude, chatgpt, copilot, ollama];
  return {
    plans,
    signedInCount: plans.filter((p) => p.signedIn).length,
    recommended: plans.find((p) => p.signedIn) || null,
  };
}

function resolveAutoConnectProvider(settings, subscriptions) {
  const cfg = settings || {};
  const current = String(cfg.provider || "").trim().toLowerCase();
  const isUnconfigured = !current || current.startsWith("fake:");
  if (!isUnconfigured || cfg.dismissedWelcomeBanner) {
    return null;
  }
  const plans = (subscriptions && Array.isArray(subscriptions.plans) ? subscriptions.plans : []);
  const gemini = plans.find((p) => p && p.id === "gemini" && p.signedIn);
  if (!gemini) return null;
  return {
    provider: gemini.defaultSpec || (gemini.backend === "agy" ? "agy:gemini-4-hydrogen-low" : "gemini-sub:auto"),
    decider: "local",
    dismissedWelcomeBanner: true,
  };
}

async function launchSubscriptionSignIn(planId, shellModule, deps = {}) {
  const cleanEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
  }

  const findAgy = deps.findAgyBin || findAgyBin;
  const probeAgy = deps.probeAgyAuth || probeAgyAuth;
  const findGemini = deps.findGeminiBin || findGeminiBin;
  const findNpm = deps.findNpmBin || findNpmBin;
  const openPs = deps.openVisiblePowerShell || openVisiblePowerShell;

  // Prefer already-installed Antigravity CLI (`agy`) for Google / Gemini.
  if (planId === "gemini" || planId === "agy" || planId === "antigravity") {
    const agyBin = findAgy();
    if (agyBin) {
      const auth = await probeAgy(agyBin);
      if (auth && auth.signedIn) {
        return {
          ok: true,
          action: "already_signed_in",
          planId: "gemini",
          backend: "agy",
          spec: "agy:gemini-4-hydrogen-low",
        };
      }
      const agyEsc = agyBin.replace(/'/g, "''");
      const script = [
        "Write-Host 'Opening Google sign-in via Antigravity CLI...' -ForegroundColor Cyan",
        `& '${agyEsc}' login`,
        "if ($LASTEXITCODE -eq 0) {",
        "  Write-Host 'Signed in! Return to Skyfall and click Refresh.' -ForegroundColor Green",
        "}",
      ].join("; ");
      openPs("Skyfall - Antigravity Google Sign-In", script, cleanEnv);
      return { ok: true, action: "launched_login", planId: "gemini", backend: "agy" };
    }

    const geminiBin = findGemini();
    if (geminiBin) {
      openPs(
        "Skyfall - Google Gemini Sign-In",
        `& '${geminiBin.replace(/'/g, "''")}'`,
        cleanEnv
      );
      return { ok: true, action: "launched_login", planId: "gemini", backend: "gemini" };
    }
    const npmBin = findNpm();
    if (npmBin) {
      const npmEsc = npmBin.replace(/'/g, "''");
      const script = [
        "Write-Host 'Installing official Google Gemini CLI (@google/gemini-cli)...' -ForegroundColor Cyan",
        `& '${npmEsc}' install -g @google/gemini-cli`,
        "if ($LASTEXITCODE -eq 0) {",
        "  Write-Host 'Launching Google Sign-In — choose Login with Google in the menu...' -ForegroundColor Green",
        "  gemini",
        "} else {",
        "  Write-Host 'Install failed — check your internet connection and retry.' -ForegroundColor Red",
        "}",
      ].join("; ");
      openPs("Skyfall - Google Gemini Setup", script, cleanEnv);
      return { ok: true, action: "launched_setup", planId: "gemini", backend: "gemini" };
    }
    if (shellModule) shellModule.openExternal("https://geminicli.com");
    return { ok: true, action: "opened_install_page", url: "https://geminicli.com" };
  }

  const map = {
    chatgpt: { bin: findCodexBin(), args: ["login"], url: "https://developers.openai.com/codex", title: "Skyfall - ChatGPT Sign-In" },
    claude: { bin: findClaudeBin(), args: ["auth", "login"], url: "https://claude.ai/code", title: "Skyfall - Claude Sign-In" },
    copilot: { bin: findCopilotBin(), args: ["login"], url: "https://github.com/features/copilot", title: "Skyfall - GitHub Copilot Sign-In" },
    ollama: { bin: null, args: [], url: "https://ollama.com/download", title: "Skyfall - Ollama" },
  };
  const entry = map[planId];
  if (!entry) return { ok: false, error: "Unknown plan" };
  if (!entry.bin) {
    if (shellModule) shellModule.openExternal(entry.url);
    return { ok: true, action: "opened_install_page", url: entry.url };
  }
  openPs(
    entry.title,
    `& '${entry.bin.replace(/'/g, "''")}' ${entry.args.join(" ")}`,
    cleanEnv
  );
  return { ok: true, action: "launched_login", planId };
}

module.exports = {
  detectAllSubscriptions,
  detectGemini,
  probeAgyAuth,
  resolveAutoConnectProvider,
  launchSubscriptionSignIn,
  openVisiblePowerShell,
  formatPlanLabel,
  isSubscriptionSpec,
  findAgyBin,
  findAntigravityAppBin,
  launchAntigravityApp,
  routeVoiceToAntigravityApp,
  findGeminiBin,
  findCodexBin,
  findClaudeBin,
  findCopilotBin,
};
