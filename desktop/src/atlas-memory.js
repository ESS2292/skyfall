"use strict";

/**
 * Skyfall <-> Memory Atlas Bidirectional Sync & Per-App UI Memory.
 *
 * - Reads Memory Atlas `/mcp` endpoint & Bearer token strictly in memory from env or
 *   `~/.gemini/config/mcp_config.json` (never writes or logs credentials).
 * - Syncs compiled/recorded Skyfall workflows to Memory Atlas (`project: "skyfall"`,
 *   fenced `memory_auto_update` blocks) and pulls remote workflows cleanly on demand/startup.
 * - Maintains a fast local per-app UI & display memory cache (`skyfall-ui-memory.json`) so
 *   repeated clicks, app layouts, and preferred selectors execute at <20 ms & 0 tokens.
 */

const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const os = require("node:os");
const path = require("node:path");
const { writeJsonSafe } = require("./safe-json");

const DEFAULT_PROJECT = "skyfall";
const DEFAULT_MCP_CONFIG = path.join(os.homedir(), ".gemini", "config", "mcp_config.json");
const MAX_RESPONSE_BYTES = 1024 * 1024;
const BLOCK_START_RE = /<!--\s*skyfall-workflow:([a-z0-9-]+)\s*-->\s*([\s\S]*?)<!--\s*\/skyfall-workflow:\1\s*-->/gi;

function slugify(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "workflow";
}

function resolveAtlasConfig({ mcpConfigPath = DEFAULT_MCP_CONFIG, env = process.env } = {}) {
  let url = String(env.SKYFALL_ATLAS_MCP_URL || env.MEMORY_ATLAS_MCP_URL || "").trim();
  let token = String(env.SKYFALL_ATLAS_API_KEY || env.ATLAS_API_KEY || env.MEMORY_ATLAS_API_KEY || "").trim();

  if ((!url || !token) && mcpConfigPath && fs.existsSync(mcpConfigPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8").replace(/^\uFEFF/, ""));
      const entry = raw && raw.mcpServers && raw.mcpServers["memory-atlas"];
      if (entry && typeof entry === "object") {
        if (!url) url = String(entry.serverUrl || entry.url || "").trim();
        if (!token && entry.headers && typeof entry.headers === "object") {
          const auth = String(entry.headers.Authorization || entry.headers.authorization || "").trim();
          token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : auth;
        }
      }
    } catch {}
  }

  return { url, token };
}

function validateAtlasUrl(rawUrl) {
  const parsed = new URL(String(rawUrl || "").trim());
  if (parsed.protocol === "https:") return parsed;
  if (parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
    return parsed;
  }
  throw new Error("Memory Atlas URL must be https:// or loopback http://127.0.0.1");
}

function postJsonRpc(mcpUrl, token, method, params, timeoutMs = 10000) {
  const parsed = validateAtlasUrl(mcpUrl);
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: Date.now() % 1000000,
    method,
    params,
  });
  const mod = parsed.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Content-Length": Buffer.byteLength(payload),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (c) => {
          total += c.length;
          if (total > MAX_RESPONSE_BYTES) {
            req.destroy(new Error("atlas_response_too_large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          if (res.statusCode >= 400) {
            return reject(new Error(`Atlas HTTP ${res.statusCode}`));
          }
          try {
            const parsedJson = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (parsedJson.error) {
              return reject(new Error(parsedJson.error.message || "Atlas MCP error"));
            }
            const result = parsedJson.result;
            if (result && result.isError) {
              const txt = result.content && result.content[0] && result.content[0].text;
              return reject(new Error(txt || "Atlas tool error"));
            }
            const txt = result && Array.isArray(result.content) && result.content[0] && result.content[0].text;
            resolve(typeof txt === "string" ? JSON.parse(txt) : result);
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("atlas_timeout")));
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

function serializeWorkflowsBlock(workflows = []) {
  const custom = workflows.filter((w) => w && w.origin !== "builtin");
  const lines = [
    "### Skyfall Auto-Compiled Zero-Token Workflows",
    "",
    ...custom.map((w) => {
      const slug = slugify(w.name);
      const stepLines = (w.steps || []).map((s, i) => `  ${i + 1}. \`${s}\``).join("\n");
      return [
        `<!-- skyfall-workflow:${slug} -->`,
        `#### ${w.name}`,
        w.description ? `> ${w.description}` : "",
        `- origin: ${w.origin || "compiled"}`,
        `- runs: ${Number(w.runCount) || 0}`,
        `- steps:`,
        stepLines,
        `<!-- /skyfall-workflow:${slug} -->`,
      ]
        .filter(Boolean)
        .join("\n");
    }),
  ];
  return lines.join("\n\n");
}

function parseWorkflowsFromMarkdown(markdown) {
  const text = String(markdown || "");
  const out = [];
  let m;
  BLOCK_START_RE.lastIndex = 0;
  while ((m = BLOCK_START_RE.exec(text)) !== null) {
    const body = m[2];
    const nameM = /^####\s+(.+)$/m.exec(body);
    const descM = /^>\s+(.+)$/m.exec(body);
    const steps = [];
    for (const sm of body.matchAll(/^\s*\d+\.\s+`([^`]+)`\s*$/gm)) {
      if (sm[1].trim()) steps.push(sm[1].trim());
    }
    if (nameM && steps.length) {
      out.push({
        name: nameM[1].trim().toLowerCase(),
        description: descM ? descM[1].trim() : "",
        steps,
        origin: "atlas",
      });
    }
  }
  return out;
}

class AtlasMemoryClient {
  constructor({
    userDataDir,
    project = DEFAULT_PROJECT,
    mcpConfigPath = DEFAULT_MCP_CONFIG,
    transport = null,
    env = process.env,
  } = {}) {
    this.project = project;
    this.mcpConfigPath = mcpConfigPath;
    this.transport = transport;
    this.env = env;
    this.uiMemoryFile = path.join(userDataDir || path.join(os.homedir(), ".freefall"), "skyfall-ui-memory.json");
    fs.mkdirSync(path.dirname(this.uiMemoryFile), { recursive: true });
    this.uiMemory = this._loadUiMemory();
    this.lastSyncAt = null;
    this.lastSyncStatus = "idle";
    this.lastSyncError = "";
    this.noteId = this.uiMemory._atlasNoteId || null;
  }

  _loadUiMemory() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.uiMemoryFile, "utf8"));
      if (parsed && typeof parsed === "object") return parsed;
    } catch {}
    return { apps: {}, _atlasNoteId: null };
  }

  _saveUiMemory() {
    try {
      writeJsonSafe(this.uiMemoryFile, this.uiMemory, { durable: false }); // Learned hints; rebuilt with use.
    } catch {}
  }

  rememberAppHint(appName, query, resolvedLabel, meta = {}) {
    const appKey = String(appName || "").trim().toLowerCase();
    const qKey = String(query || "").trim().toLowerCase();
    const label = String(resolvedLabel || "").trim();
    if (!appKey || !qKey || !label) return null;
    if (!this.uiMemory.apps) this.uiMemory.apps = {};
    if (!this.uiMemory.apps[appKey]) this.uiMemory.apps[appKey] = { controls: {}, hits: 0 };
    const bucket = this.uiMemory.apps[appKey];
    const prev = bucket.controls[qKey] || { label, hits: 0 };
    bucket.controls[qKey] = {
      label,
      role: meta.role || prev.role || "",
      hits: (prev.hits || 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    bucket.hits = (bucket.hits || 0) + 1;
    // Cap per-app cache at 80 controls to stay tiny & instant
    const keys = Object.keys(bucket.controls);
    if (keys.length > 80) {
      keys
        .sort((a, b) => (bucket.controls[a].hits || 0) - (bucket.controls[b].hits || 0))
        .slice(0, keys.length - 80)
        .forEach((k) => delete bucket.controls[k]);
    }
    this._saveUiMemory();
    return bucket.controls[qKey];
  }

  lookupAppHint(appName, query) {
    const appKey = String(appName || "").trim().toLowerCase();
    const qKey = String(query || "").trim().toLowerCase();
    const rec = this.uiMemory.apps && this.uiMemory.apps[appKey] && this.uiMemory.apps[appKey].controls[qKey];
    return rec || null;
  }

  getUiMemorySummary() {
    const apps = this.uiMemory.apps || {};
    const appNames = Object.keys(apps);
    const totalHints = appNames.reduce((acc, k) => acc + Object.keys((apps[k] && apps[k].controls) || {}).length, 0);
    return {
      appsTracked: appNames.length,
      totalHints,
      atlasConfigured: Boolean(resolveAtlasConfig({ mcpConfigPath: this.mcpConfigPath, env: this.env }).url),
      lastSyncAt: this.lastSyncAt,
      lastSyncStatus: this.lastSyncStatus,
      lastSyncError: this.lastSyncError || null,
      noteId: this.noteId,
    };
  }

  async _callTool(name, args) {
    if (typeof this.transport === "function") {
      return this.transport(name, args);
    }
    const { url, token } = resolveAtlasConfig({ mcpConfigPath: this.mcpConfigPath, env: this.env });
    if (!url) throw new Error("atlas_not_configured");
    return postJsonRpc(url, token, "tools/call", { name, arguments: args });
  }

  async pushWorkflows(workflowList, { sessionId = `skyfall-${process.pid}` } = {}) {
    const custom = (Array.isArray(workflowList) ? workflowList : []).filter((w) => w && w.origin !== "builtin");
    if (!custom.length) {
      this.lastSyncAt = new Date().toISOString();
      this.lastSyncStatus = "ok";
      this.lastSyncError = "";
      return { ok: true, pushed: 0, skipped: true };
    }
    const body = serializeWorkflowsBlock(custom);
    try {
      const res = await this._callTool("memory_auto_update", {
        project: this.project,
        kind: "Note",
        title: "Skyfall Auto-Compiled Workflows",
        body,
        harness: "skyfall-desktop",
        session_id: sessionId,
        block_id: "skyfall-workflows",
        ...(this.noteId ? { note_id: this.noteId } : {}),
        idempotency_key: `skyfall-wf-${Date.now().toString(36)}`,
      });
      if (res && res.id) {
        this.noteId = res.id;
        this.uiMemory._atlasNoteId = res.id;
        this._saveUiMemory();
      }
      this.lastSyncAt = new Date().toISOString();
      this.lastSyncStatus = "ok";
      this.lastSyncError = "";
      return { ok: true, pushed: custom.length, noteId: this.noteId, outcome: (res && res.outcome) || "applied" };
    } catch (err) {
      this.lastSyncStatus = "offline";
      this.lastSyncError = String((err && err.message) || err);
      return { ok: false, pushed: 0, error: this.lastSyncError };
    }
  }

  async pullWorkflows(workflowStore) {
    try {
      const hits = await this._callTool("memory_search", {
        project: this.project,
        query: "Skyfall Auto-Compiled Workflows",
      });
      const list = Array.isArray(hits) ? hits : [];
      let imported = 0;
      for (const hit of list.slice(0, 5)) {
        if (!hit || !hit.id) continue;
        const full = await this._callTool("memory_read", { id: hit.id, project: this.project });
        const parsed = parseWorkflowsFromMarkdown(full && full.body);
        if (parsed.length) {
          this.noteId = hit.id;
          this.uiMemory._atlasNoteId = hit.id;
          this._saveUiMemory();
        }
        for (const wf of parsed) {
          if (workflowStore && typeof workflowStore.saveWorkflow === "function") {
            workflowStore.saveWorkflow({
              name: wf.name,
              description: wf.description,
              steps: wf.steps,
              origin: "atlas",
            });
            imported++;
          }
        }
      }
      this.lastSyncAt = new Date().toISOString();
      this.lastSyncStatus = "ok";
      this.lastSyncError = "";
      return { ok: true, imported, noteId: this.noteId };
    } catch (err) {
      this.lastSyncStatus = "offline";
      this.lastSyncError = String((err && err.message) || err);
      return { ok: false, imported: 0, error: this.lastSyncError };
    }
  }
}

module.exports = {
  AtlasMemoryClient,
  resolveAtlasConfig,
  serializeWorkflowsBlock,
  parseWorkflowsFromMarkdown,
};
