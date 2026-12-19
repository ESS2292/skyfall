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
 * executable does not exist on disk (never clobbers a working local dev install).
 */
function ensureAntigravityPluginInstalled({
  homeDir = os.homedir(),
  pluginSrcDir = resolvePluginSrcDir(),
  pythonExe = resolvePythonExe(),
  force = false,
} = {}) {
  const pluginDst = path.join(homeDir, ".gemini", "config", "plugins", "skyfall");
  const mcpPath = path.join(pluginDst, "mcp_config.json");

  if (!fs.existsSync(path.join(pluginSrcDir, "plugin.json"))) {
    return { ok: false, skipped: true, reason: "plugin_source_missing" };
  }

  let needsInstall = Boolean(force || !fs.existsSync(mcpPath) || !fs.existsSync(path.join(pluginDst, "plugin.json")));
  if (!needsInstall) {
    try {
      const existing = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
      const cmd = existing?.mcpServers?.["skyfall-desktop"]?.command || "";
      if (!cmd || (path.isAbsolute(cmd) && !fs.existsSync(cmd))) {
        needsInstall = true;
      }
    } catch {
      needsInstall = true;
    }
  }

  if (!needsInstall) {
    return { ok: true, installed: false, alreadyConfigured: true, pluginDir: pluginDst };
  }

  fs.mkdirSync(path.join(pluginDst, "assets"), { recursive: true });
  fs.mkdirSync(path.join(pluginDst, "rules"), { recursive: true });
  fs.mkdirSync(path.join(pluginDst, "skills", "skyfall"), { recursive: true });

  const copies = [
    ["plugin.json", "plugin.json"],
    ["README.md", "README.md"],
    [path.join("assets", "logo.svg"), path.join("assets", "logo.svg")],
    [path.join("rules", "AGENTS.md"), path.join("rules", "AGENTS.md")],
    [path.join("skills", "skyfall", "SKILL.md"), path.join("skills", "skyfall", "SKILL.md")],
  ];
  for (const [relSrc, relDst] of copies) {
    const s = path.join(pluginSrcDir, relSrc);
    const d = path.join(pluginDst, relDst);
    if (fs.existsSync(s)) fs.copyFileSync(s, d);
  }

  const mcpConfig = {
    mcpServers: {
      "skyfall-desktop": {
        command: pythonExe && fs.existsSync(pythonExe) ? pythonExe : "python",
        args: ["-m", "freefall", "mcp"],
        env: { PYTHONUNBUFFERED: "1" },
      },
    },
  };
  fs.writeFileSync(mcpPath, JSON.stringify(mcpConfig, null, 2) + "\n", { encoding: "utf8" });
  return { ok: true, installed: true, pluginDir: pluginDst, pythonExe: mcpConfig.mcpServers["skyfall-desktop"].command };
}

module.exports = {
  ensureAntigravityPluginInstalled,
  getRepoRoot,
  getResourcesRoot,
  resolveExtensionDir,
  resolveNativeHostExe,
  resolvePluginSrcDir,
  resolvePythonExe,
  resolveUiaExe,
};
