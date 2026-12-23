"use strict";

/**
 * Unified Runtime Path Resolver for Packaged (NSIS/Portable) & Dev Skyfall Layouts.
 *
 * When running from a standalone packaged installer (`Skyfall-Setup-x64.exe`), bundled assets
 * live inside `process.resourcesPath` (`python/python.exe`, `native/skyfall-uia.exe`,
 * `native/skyfall-native-host.exe`, `extension/`, `plugin/`). In dev mode, falls back cleanly
 * to the repository directory layout.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function getRepoRoot() {
  return path.resolve(__dirname, "..", "..");
}

function getResourcesRoot(resourcesPath = process.resourcesPath) {
  if (resourcesPath && fs.existsSync(path.join(resourcesPath, "native"))) {
    return resourcesPath;
  }
  return null;
}

function resolveUiaExe({ resourcesPath = process.resourcesPath } = {}) {
  const res = getResourcesRoot(resourcesPath);
  if (res) {
    const p = path.join(res, "native", "skyfall-uia.exe");
    if (fs.existsSync(p)) return p;
  }
  return path.join(getRepoRoot(), "native", "skyfall-uia", "skyfall-uia.exe");
}

function resolveNativeHostExe({ resourcesPath = process.resourcesPath } = {}) {
  const res = getResourcesRoot(resourcesPath);
  if (res) {
    const p = path.join(res, "native", "skyfall-native-host.exe");
    if (fs.existsSync(p)) return p;
  }
  const devExe = path.join(getRepoRoot(), "native", "skyfall-native-host", "skyfall-native-host.exe");
  if (fs.existsSync(devExe)) return devExe;
  return null;
}

function resolveHookExe({ resourcesPath = process.resourcesPath } = {}) {
  const res = getResourcesRoot(resourcesPath);
  if (res) {
    const p = path.join(res, "native", "skyfall-hook.exe");
    if (fs.existsSync(p)) return p;
  }
  const devExe = path.join(getRepoRoot(), "native", "skyfall-hook", "skyfall-hook.exe");
  if (fs.existsSync(devExe)) return devExe;
  return null;
}

function resolvePythonExe({ brainDir = null, resourcesPath = process.resourcesPath } = {}) {
  if (process.env.SKYFALL_PYTHON_EXE && fs.existsSync(process.env.SKYFALL_PYTHON_EXE)) {
    return process.env.SKYFALL_PYTHON_EXE;
  }
  const res = getResourcesRoot(resourcesPath);
  if (res) {
    const bundled = path.join(res, "python", "python.exe");
    if (fs.existsSync(bundled)) return bundled;
  }
  const baseBrain = brainDir || path.join(getRepoRoot(), "brain");
  return path.join(baseBrain, ".venv", "Scripts", "python.exe");
}

function resolveExtensionDir({ resourcesPath = process.resourcesPath } = {}) {
  const res = getResourcesRoot(resourcesPath);
  if (res) {
    const p = path.join(res, "extension");
    if (fs.existsSync(p)) return p;
  }
  return path.join(getRepoRoot(), "extension");
}

function resolvePluginSrcDir({ resourcesPath = process.resourcesPath } = {}) {
  const res = getResourcesRoot(resourcesPath);
  if (res) {
    const p = path.join(res, "plugin");
    if (fs.existsSync(p)) return p;
  }
  return path.join(getRepoRoot(), "plugin");
}

/**
 * Idempotent zero-config Antigravity plugin bootstrapper.
 * Copies plugin files to `~/.gemini/config/plugins/skyfall` and points `mcp_config.json`
 * to Skyfall's live Python runtime ONLY when the plugin is missing or its configured python
 * executable does not exist on disk (never clobbers a working local dev install), or when an
 * installed (bundled) copy was updated and its plugin still has the previous version's rules.
 */
function ensureAntigravityPluginInstalled({
  homeDir = os.homedir(),
  pluginSrcDir = resolvePluginSrcDir(),
  pythonExe = resolvePythonExe(),
  force = false,
  bundled = Boolean(getResourcesRoot()),
} = {}) {
  const pluginDst = path.join(homeDir, ".gemini", "config", "plugins", "skyfall");
  const mcpPath = path.join(pluginDst, "mcp_config.json");

  if (!fs.existsSync(path.join(pluginSrcDir, "plugin.json"))) {
    return { ok: false, skipped: true, reason: "plugin_source_missing" };
  }

  const hooksPath = path.join(pluginDst, "hooks.json");
  const hookScriptDst = path.join(pluginDst, "hooks", "fast_dispatch.py");
  const hookExeSrc = process.platform === "win32" ? resolveHookExe() : null;
  const hookExeDst = path.join(pluginDst, "hooks", "skyfall-hook.exe");
  let needsInstall = Boolean(
    force ||
      !fs.existsSync(mcpPath) ||
      !fs.existsSync(path.join(pluginDst, "plugin.json")) ||
      !fs.existsSync(hooksPath) ||
      !fs.existsSync(hookScriptDst) ||
      (hookExeSrc && !fs.existsSync(hookExeDst))
  );
  if (!needsInstall) {
    try {
      const existing = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
      const cmd = existing?.mcpServers?.["skyfall-desktop"]?.command || "";
      const versionOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8")).version;
      if (!cmd || (path.isAbsolute(cmd) && !fs.existsSync(cmd))) {
        needsInstall = true;
      } else if (bundled && cmd === pythonExe && versionOf(pluginDst) !== versionOf(pluginSrcDir)) {
        needsInstall = true;
      }
    } catch {
      needsInstall = true;
    }
  }

  // Record Skyfall install coordinates in ~/.freefall/skyfall-install.json so the PreInvocation
  // hook can pre-warm Skyfall Desktop in parallel whenever Skyfall Desktop is closed.
  try {
    const freefallDir = path.join(homeDir, ".freefall");
    fs.mkdirSync(freefallDir, { recursive: true });
    const desktopDir = path.join(getRepoRoot(), "desktop");
    const devElectron = path.join(desktopDir, "node_modules", "electron", "dist", "electron.exe");
    const packagedExe = getResourcesRoot() ? path.join(path.dirname(getResourcesRoot()), "Skyfall.exe") : "";
    const installMeta = {
      desktopDir: fs.existsSync(desktopDir) ? desktopDir : "",
      electronExe: fs.existsSync(devElectron) ? devElectron : "",
      skyfallExe: packagedExe && fs.existsSync(packagedExe) ? packagedExe : "",
    };
    fs.writeFileSync(path.join(freefallDir, "skyfall-install.json"), JSON.stringify(installMeta, null, 2) + "\n", { encoding: "utf8" });
  } catch {}

  if (!needsInstall) {
    return { ok: true, installed: false, alreadyConfigured: true, pluginDir: pluginDst };
  }

  fs.mkdirSync(path.join(pluginDst, "assets"), { recursive: true });
  fs.mkdirSync(path.join(pluginDst, "hooks"), { recursive: true });
  fs.mkdirSync(path.join(pluginDst, "rules"), { recursive: true });
  fs.mkdirSync(path.join(pluginDst, "skills", "skyfall"), { recursive: true });

  const copies = [
    ["plugin.json", "plugin.json"],
    ["README.md", "README.md"],
    [path.join("assets", "logo.svg"), path.join("assets", "logo.svg")],
    [path.join("hooks", "fast_dispatch.py"), path.join("hooks", "fast_dispatch.py")],
    [path.join("rules", "AGENTS.md"), path.join("rules", "AGENTS.md")],
    [path.join("skills", "skyfall", "SKILL.md"), path.join("skills", "skyfall", "SKILL.md")],
  ];
  for (const [relSrc, relDst] of copies) {
    const s = path.join(pluginSrcDir, relSrc);
    const d = path.join(pluginDst, relDst);
    if (fs.existsSync(s)) fs.copyFileSync(s, d);
  }
  let hasHookExe = false;
  if (hookExeSrc && fs.existsSync(hookExeSrc)) {
    try {
      fs.copyFileSync(hookExeSrc, hookExeDst);
      hasHookExe = true;
    } catch {
      hasHookExe = fs.existsSync(hookExeDst);
    }
  }

  const resolvedPy = pythonExe && fs.existsSync(pythonExe) ? pythonExe : "python";
  const mcpConfig = {
    mcpServers: {
      "skyfall-desktop": {
        command: resolvedPy,
        args: ["-m", "freefall", "mcp"],
        env: { PYTHONUNBUFFERED: "1" },
      },
    },
  };
  fs.writeFileSync(mcpPath, JSON.stringify(mcpConfig, null, 2) + "\n", { encoding: "utf8" });

  const pyHookCmd = resolvedPy.includes(" ") ? `"${resolvedPy}" -S ./hooks/fast_dispatch.py` : `${resolvedPy} -S ./hooks/fast_dispatch.py`;
  const hookCmd = hasHookExe
    ? (hookExeDst.includes(" ") ? `"${hookExeDst}"` : hookExeDst)
    : pyHookCmd;
  const hooksConfig = {
    "skyfall-instant-dispatch": {
      SessionStart: [
        {
          type: "command",
          command: hookCmd,
          timeout: 3,
        },
      ],
      PreInvocation: [
        {
          type: "command",
          command: hookCmd,
          timeout: 4,
        },
      ],
    },
  };
  fs.writeFileSync(hooksPath, JSON.stringify(hooksConfig, null, 2) + "\n", { encoding: "utf8" });
  return { ok: true, installed: true, pluginDir: pluginDst, pythonExe: resolvedPy };
}

module.exports = {
  ensureAntigravityPluginInstalled,
  getRepoRoot,
  getResourcesRoot,
  resolveExtensionDir,
  resolveHookExe,
  resolveNativeHostExe,
  resolvePluginSrcDir,
  resolvePythonExe,
  resolveUiaExe,
};
