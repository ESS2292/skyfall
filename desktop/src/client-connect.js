"use strict";

/**
 * Non-destructive one-command connector for AI coding & desktop clients:
 *   - Antigravity (native plugin + Control Panel)
 *   - Claude Code (~/.claude.json + managed block in ~/.claude/CLAUDE.md)
 *   - Cursor (~/.cursor/mcp.json + ~/.cursor/rules/skyfall.mdc)
 *   - Codex (~/.codex/config.toml managed section + managed block in ~/.codex/AGENTS.md)
 *   - Claude Desktop (%APPDATA%/Claude/claude_desktop_config.json)
 *
 * Security & safety invariants:
 *  - Never overwrites or removes unrelated MCP servers, API keys, or user instructions.
 *  - Uses atomic write (tmp -> rename) and idempotent managed markers so re-running
 *    or disconnecting leaves user files intact.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ensureAntigravityPluginInstalled, resolvePluginSrcDir, resolvePythonExe } = require("./runtime-paths");

const SERVER_NAME = "skyfall-desktop";
const MD_START = "<!-- SKYFALL:START -->";
const MD_END = "<!-- SKYFALL:END -->";
const TOML_START = "# SKYFALL:START";
const TOML_END = "# SKYFALL:END";

const SUPPORTED_CLIENTS = ["antigravity", "claude-code", "cursor", "codex", "claude-desktop"];

const SKYFALL_RULES_BODY = [
  "## Skyfall Native Windows Desktop Control",
  "",
  "You have live Windows desktop control, sub-20ms background browser tab & DOM automation, built-in Windows OCR, spatial window targeting, cursor-context pointing (`click this` / `read this`), 8-step follow-up memory, per-app queued multitasking, 3-monitor workspaces, and crash-proof safety guards via the `skyfall-desktop` MCP server.",
  "",
  "- For browser tab commands (`list tabs`, `close tab`, `keep first 3 tabs`), call `skyfall_tabs(...)` immediately.",
  "- For desktop actions (`open ...`, `switch to ...`, `switch to the window on the left`, `close the app above Chrome`, `click this`, `read this`, `go back to that`, `click Submit`), call `skyfall_do(command=...)` immediately.",
  "- For everyday Chrome/Edge/Brave DOM reading, clicking, or form filling in background tabs, call `skyfall_browser(...)`.",
  "- For parallel multi-lane commands, call `skyfall_batch(commands=[...])`.",
  "- Call `skyfall_windows()` or `skyfall_os(action=\"ocr_screen\")` before taking screenshots (`freefall_observe()`).",
  "- Respect Privacy Shield, Read-Only Scope, and the local Approval Card for risky actions. Never enter passwords or bypass auth prompts.",
].join("\n");

function atomicWrite(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, filePath);
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function upsertManagedBlock(existing, startMarker, endMarker, body) {
  const block = `${startMarker}\n${body.trim()}\n${endMarker}`;
  const text = String(existing || "");
  const rx = new RegExp(`${escapeRegExp(startMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}`, "m");
  if (rx.test(text)) {
    return text.replace(rx, block);
  }
  if (!text.trim()) return `${block}\n`;
  return `${text.replace(/\s+$/, "")}\n\n${block}\n`;
}

function removeManagedBlock(existing, startMarker, endMarker) {
  const text = String(existing || "");
  const rx = new RegExp(`\\n*${escapeRegExp(startMarker)}[\\s\\S]*?${escapeRegExp(endMarker)}\\n*`, "m");
  if (!rx.test(text)) return { changed: false, content: text };
  const cleaned = text.replace(rx, "\n").replace(/^\n+/, "");
  return { changed: true, content: cleaned ? `${cleaned.replace(/\s+$/, "")}\n` : "" };
}

function buildMcpEntry({ pythonExe, brainSrcDir } = {}) {
  const py = pythonExe || resolvePythonExe();
  const defaultBrainSrc = path.resolve(__dirname, "..", "..", "brain", "src");
  const brainSrc = brainSrcDir !== undefined ? brainSrcDir : defaultBrainSrc;
  const env = { PYTHONUNBUFFERED: "1" };
  if (brainSrc && !String(brainSrc).includes(".asar") && (brainSrcDir !== undefined || fs.existsSync(brainSrc))) {
    env.PYTHONPATH = brainSrc;
  }
  return {
    command: py,
    args: ["-m", "freefall", "mcp"],
    env,
  };
}

function resolveClientPaths({ homeDir = os.homedir(), appDataDir = process.env.APPDATA || path.join(homeDir, "AppData", "Roaming") } = {}) {
  return {
    antigravity: {
      id: "antigravity",
      label: "Google Antigravity",
      configPath: path.join(homeDir, ".gemini", "config", "plugins", "skyfall", "plugin.json"),
      detectDirs: [path.join(homeDir, ".gemini", "antigravity"), path.join(homeDir, ".gemini", "config")],
    },
    "claude-code": {
      id: "claude-code",
      label: "Claude Code",
      configPath: path.join(homeDir, ".claude.json"),
      rulesPath: path.join(homeDir, ".claude", "CLAUDE.md"),
      detectDirs: [path.join(homeDir, ".claude"), path.join(homeDir, ".claude.json")],
    },
    cursor: {
      id: "cursor",
      label: "Cursor",
      configPath: path.join(homeDir, ".cursor", "mcp.json"),
      rulesPath: path.join(homeDir, ".cursor", "rules", "skyfall.mdc"),
      detectDirs: [path.join(homeDir, ".cursor")],
    },
    codex: {
      id: "codex",
      label: "OpenAI Codex CLI",
      configPath: path.join(homeDir, ".codex", "config.toml"),
      rulesPath: path.join(homeDir, ".codex", "AGENTS.md"),
      detectDirs: [path.join(homeDir, ".codex")],
    },
    "claude-desktop": {
      id: "claude-desktop",
      label: "Claude Desktop",
      configPath: path.join(appDataDir, "Claude", "claude_desktop_config.json"),
      rulesPath: null,
      detectDirs: [path.join(appDataDir, "Claude")],
    },
  };
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed;
}

function isConnectedJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const obj = readJsonSafe(filePath);
    return Boolean(obj.mcpServers && obj.mcpServers[SERVER_NAME]);
  } catch {
    return false;
  }
}

function isConnectedToml(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.includes(`[mcp_servers.${SERVER_NAME}]`) || raw.includes(`[mcp_servers."${SERVER_NAME}"]`);
  } catch {
    return false;
  }
}

function detectClients(opts = {}) {
  const paths = resolveClientPaths(opts);
  return SUPPORTED_CLIENTS.map((id) => {
    const meta = paths[id];
    const detected = meta.detectDirs.some((d) => fs.existsSync(d));
    let connected = false;
    if (id === "antigravity") connected = fs.existsSync(meta.configPath);
    else if (id === "codex") connected = isConnectedToml(meta.configPath);
    else connected = isConnectedJson(meta.configPath);
    return {
      id,
      label: meta.label,
      detected,
      connected,
      configPath: meta.configPath,
      rulesPath: meta.rulesPath || null,
    };
  });
}

function tomlEscape(str) {
  return String(str || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildCodexTomlBlock(entry) {
  const argsList = entry.args.map((a) => `"${tomlEscape(a)}"`).join(", ");
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `command = "${tomlEscape(entry.command)}"`,
    `args = [${argsList}]`,
    "",
    `[mcp_servers.${SERVER_NAME}.env]`,
    `PYTHONPATH = "${tomlEscape(entry.env.PYTHONPATH)}"`,
  ].join("\n");
}

function connectClient(targetId, opts = {}) {
  const id = String(targetId || "").trim().toLowerCase();
  const paths = resolveClientPaths(opts);
  const meta = paths[id];
  if (!meta) {
    return { ok: false, error: `unsupported_client:${id}`, supported: SUPPORTED_CLIENTS };
  }

  if (id === "antigravity") {
    const res = ensureAntigravityPluginInstalled({
      pluginSrcDir: opts.pluginSrcDir || resolvePluginSrcDir(),
      pythonExe: opts.pythonExe || resolvePythonExe(),
      homeDir: opts.homeDir || os.homedir(),
    });
    return {
      ok: Boolean(res && res.ok),
      client: id,
      label: meta.label,
      configPath: meta.configPath,
      rulesPath: path.join(path.dirname(meta.configPath), "rules", "AGENTS.md"),
      detail: res,
    };
  }

  const entry = buildMcpEntry(opts);
  const installRules = opts.installRules !== false;

  if (id === "codex") {
    const existingToml = fs.existsSync(meta.configPath) ? fs.readFileSync(meta.configPath, "utf8") : "";
    const nextToml = upsertManagedBlock(existingToml, TOML_START, TOML_END, buildCodexTomlBlock(entry));
    atomicWrite(meta.configPath, nextToml);
    if (installRules && meta.rulesPath) {
      const existingMd = fs.existsSync(meta.rulesPath) ? fs.readFileSync(meta.rulesPath, "utf8") : "";
      atomicWrite(meta.rulesPath, upsertManagedBlock(existingMd, MD_START, MD_END, SKYFALL_RULES_BODY));
    }
    return { ok: true, client: id, label: meta.label, configPath: meta.configPath, rulesPath: installRules ? meta.rulesPath : null };
  }

  // JSON-based MCP clients (claude-code, cursor, claude-desktop)
  const cfg = readJsonSafe(meta.configPath);
  if (!cfg.mcpServers || typeof cfg.mcpServers !== "object" || Array.isArray(cfg.mcpServers)) {
    cfg.mcpServers = {};
  }
  cfg.mcpServers[SERVER_NAME] = entry;
  atomicWrite(meta.configPath, JSON.stringify(cfg, null, 2) + "\n");

  if (installRules && meta.rulesPath) {
    if (id === "cursor") {
      const mdc = [
        "---",
        "description: Skyfall native Windows desktop & background browser control via skyfall-desktop MCP",
        "alwaysApply: true",
        "---",
        "",
        SKYFALL_RULES_BODY,
        "",
      ].join("\n");
      atomicWrite(meta.rulesPath, mdc);
    } else {
      const existingMd = fs.existsSync(meta.rulesPath) ? fs.readFileSync(meta.rulesPath, "utf8") : "";
      atomicWrite(meta.rulesPath, upsertManagedBlock(existingMd, MD_START, MD_END, SKYFALL_RULES_BODY));
    }
  }

  return { ok: true, client: id, label: meta.label, configPath: meta.configPath, rulesPath: installRules ? meta.rulesPath : null };
}

function disconnectClient(targetId, opts = {}) {
  const id = String(targetId || "").trim().toLowerCase();
  const paths = resolveClientPaths(opts);
  const meta = paths[id];
  if (!meta) {
    return { ok: false, error: `unsupported_client:${id}`, supported: SUPPORTED_CLIENTS };
  }
  if (id === "antigravity") {
    return { ok: false, client: id, error: "manage_antigravity_in_plugins_manager" };
  }

  let removedConfig = false;
  let removedRules = false;

  if (id === "codex") {
    if (fs.existsSync(meta.configPath)) {
      const res = removeManagedBlock(fs.readFileSync(meta.configPath, "utf8"), TOML_START, TOML_END);
      if (res.changed) {
        atomicWrite(meta.configPath, res.content);
        removedConfig = true;
      }
    }
    if (meta.rulesPath && fs.existsSync(meta.rulesPath)) {
      const res = removeManagedBlock(fs.readFileSync(meta.rulesPath, "utf8"), MD_START, MD_END);
      if (res.changed) {
        atomicWrite(meta.rulesPath, res.content);
        removedRules = true;
      }
    }
    return { ok: true, client: id, removedConfig, removedRules };
  }

  if (fs.existsSync(meta.configPath)) {
    const cfg = readJsonSafe(meta.configPath);
    if (cfg.mcpServers && Object.prototype.hasOwnProperty.call(cfg.mcpServers, SERVER_NAME)) {
      delete cfg.mcpServers[SERVER_NAME];
      atomicWrite(meta.configPath, JSON.stringify(cfg, null, 2) + "\n");
      removedConfig = true;
    }
  }

  if (meta.rulesPath && fs.existsSync(meta.rulesPath)) {
    if (id === "cursor") {
      fs.unlinkSync(meta.rulesPath);
      removedRules = true;
    } else {
      const res = removeManagedBlock(fs.readFileSync(meta.rulesPath, "utf8"), MD_START, MD_END);
      if (res.changed) {
        atomicWrite(meta.rulesPath, res.content);
        removedRules = true;
      }
    }
  }

  return { ok: true, client: id, removedConfig, removedRules };
}

function connectAllDetected(opts = {}) {
  const found = detectClients(opts);
  const targets = found.filter((c) => c.detected);
  const results = targets.map((c) => connectClient(c.id, opts));
  return {
    ok: results.every((r) => r.ok),
    connectedCount: results.filter((r) => r.ok).length,
    results,
  };
}

module.exports = {
  SERVER_NAME,
  SUPPORTED_CLIENTS,
  SKYFALL_RULES_BODY,
  resolveClientPaths,
  detectClients,
  connectClient,
  disconnectClient,
  connectAllDetected,
  upsertManagedBlock,
  removeManagedBlock,
};
