"use strict";

/**
 * Authenticated Loopback Bridge for Skyfall Desktop (127.0.0.1 only).
 *
 * Allows the Skyfall MCP server (run by Antigravity in chat & voice calls) to:
 *  - Dispatch plain-English commands directly into Skyfall's 5-Lane Hybrid Engine (/v1/do)
 *  - Read live active window, open windows, and clickable UIA controls (/v1/windows)
 *  - Query running status & live brain control port (/v1/status)
 *  - Trigger an immediate hard stop (/v1/stop)
 *
 * Security invariants:
 *  - Binds strictly to 127.0.0.1 on an ephemeral port.
 *  - Requires a fresh 256-bit random Bearer token verified via crypto.timingSafeEqual.
 *  - Endpoint metadata is written atomically (0o600) to ~/.freefall/skyfall-desktop-bridge.json
 *    and unlinked cleanly on close().
 *  - Caps JSON request body size at 64 KiB and never disables Privacy Shield, confirmations,
 *    or drive consent over the bridge.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const { redactErrorText } = require("./resilience");
const { formatReceipt } = require("./metrics");
const { validateExpectedTarget } = require("./destination-binding");

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_BRIDGE_FILE = path.join(os.homedir(), ".freefall", "skyfall-desktop-bridge.json");
const OPERATION_ID_RX = /^[A-Za-z0-9._:-]{1,128}$/;

function parseOperationIdFromBody(body) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, "operationId") || body.operationId === undefined || body.operationId === null) {
    return { ok: true, provided: false, operationId: null };
  }
  if (typeof body.operationId !== "string") {
    return {
      ok: false,
      provided: true,
      operationId: null,
      error: "invalid_operation_id",
      reply: "operationId must be a 1..128 character string matching [A-Za-z0-9._:-].",
    };
  }
  const trimmed = body.operationId.trim();
  if (!trimmed || trimmed !== body.operationId || !OPERATION_ID_RX.test(trimmed)) {
    return {
      ok: false,
      provided: true,
      operationId: null,
      error: "invalid_operation_id",
      reply: "operationId must be a 1..128 character string matching [A-Za-z0-9._:-] with no surrounding whitespace.",
    };
  }
  return { ok: true, provided: true, operationId: trimmed };
}

function parseTargetFromBody(body) {
  const hasTarget = body && Object.prototype.hasOwnProperty.call(body, "target") && body.target !== undefined && body.target !== null;
  const hasExpected =
    body && Object.prototype.hasOwnProperty.call(body, "expectedDestination") && body.expectedDestination !== undefined && body.expectedDestination !== null;
  if (!hasTarget && !hasExpected) {
    return { ok: true, target: null };
  }
  if (hasTarget && hasExpected) {
    return {
      ok: false,
      error: "invalid_target",
      reply: "Specify either target or expectedDestination, not both.",
    };
  }
  return validateExpectedTarget(hasTarget ? body.target : body.expectedDestination);
}

function constantTimeBearerMatch(authHeader, expectedToken) {
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) return false;
  const presented = authHeader.slice(7);
  const a = Buffer.from(presented, "utf8");
  const b = Buffer.from(String(expectedToken || ""), "utf8");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("payload_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

class DesktopBridge {
  constructor({
    bridgeFile = DEFAULT_BRIDGE_FILE,
    onDo,
    onWindows,
    onStatus,
    onStop,
    onSetMode,
    onTabs,
    onCloseTabs,
    onSelectTab,
    onScreenshot,
    onGetShield,
    onSetShield,
    onActivity,
    onGetVisuals,
    onSetVisuals,
    onExtension,
    onBrowser,
    onWorkflows,
    onBatch,
    onWorkspaces,
    onAudio,
    onClipboard,
    onRoutines,
    onAtlas,
    onSecretRelay,
    onOcr,
    onWatcher,
    onNativeHost,
    onGetScope,
    onSetScope,
    onAudit,
    onDoctor,
    onUpdateCheck,
    onMemory,
    onQueue,
    onHealth,
    onPreInvoke,
    onModes,
    onOrganize,
    onCoach,
    onPerception,
    onIngest,
    onSession,
    onCrossApp,
    onTargeting,
  } = {}) {
    this.bridgeFile = bridgeFile;
    this.token = crypto.randomBytes(32).toString("hex");
    this.port = 0;
    this.brainPort = null;
    this.server = null;
    this.handlers = {
      onDo,
      onWindows,
      onStatus,
      onStop,
      onSetMode,
      onTabs,
      onCloseTabs,
      onSelectTab,
      onScreenshot,
      onGetShield,
      onSetShield,
      onActivity,
      onGetVisuals,
      onSetVisuals,
      onExtension,
      onBrowser,
      onWorkflows,
      onBatch,
      onWorkspaces,
      onAudio,
      onClipboard,
      onRoutines,
      onAtlas,
      onSecretRelay,
      onOcr,
      onWatcher,
      onNativeHost,
      onGetScope,
      onSetScope,
      onAudit,
      onDoctor,
      onUpdateCheck,
      onMemory,
      onQueue,
      onHealth,
      onPreInvoke,
      onModes,
      onOrganize,
      onCoach,
      onPerception,
      onIngest,
      onSession,
      onCrossApp,
      onTargeting,
    };
  }

  _writeEndpointFile() {
    if (!this.port) return;
    const dir = path.dirname(this.bridgeFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.bridgeFile}.${process.pid}.${Date.now()}.tmp`;
    const payload = {
      port: this.port,
      token: this.token,
      pid: process.pid,
      brainPort: this.brainPort || null,
      startedAt: new Date().toISOString(),
    };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.bridgeFile);
  }

  setBrainPort(port) {
    this.brainPort = Number(port) || null;
    if (this.server && this.port) {
      try {
        this._writeEndpointFile();
      } catch {}
    }
  }

  async start() {
    if (this.server) return { port: this.port, bridgeFile: this.bridgeFile };
    this.server = http.createServer(async (req, res) => {
      const startedAt = Date.now();
      const send = (status, obj) => {
        if (res.writableEnded) return;
        if (status === 200 && req.method === "POST" && obj && typeof obj.ok === "boolean" && !obj.receipt) {
          obj = { ...obj, receipt: formatReceipt({ lane: obj.lane, elapsedMs: obj.elapsedMs ?? Date.now() - startedAt }) };
        }
        const body = JSON.stringify(obj);
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
        });
        res.end(body);
      };

      if (!constantTimeBearerMatch(req.headers.authorization || "", this.token)) {
        return send(401, { ok: false, error: "unauthorized" });
      }

      const method = String(req.method || "").toUpperCase();
      if (method !== "GET" && method !== "POST") {
        return send(405, { ok: false, error: "method_not_allowed" });
      }

      let pathname = "/";
      let queryParams = {};
      try {
        const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
        pathname = parsedUrl.pathname;
        for (const [k, v] of parsedUrl.searchParams.entries()) {
          queryParams[k] = v;
        }
      } catch {
        return send(400, { ok: false, error: "invalid_url" });
      }

      // Mutating routes strictly require POST.
      const postOnlyRoutes = new Set(["/v1/do", "/v1/preinvoke", "/v1/batch", "/v1/stop", "/v1/mode", "/v1/tabs/close", "/v1/tabs/select", "/v1/secret-relay", "/v1/cross-app"]);
      if (postOnlyRoutes.has(pathname) && method !== "POST") {
        return send(405, { ok: false, error: "method_not_allowed" });
      }

      let body = queryParams;
      if (method === "POST") {
        try {
          const parsedBody = await readJsonBody(req);
          body = { ...queryParams, ...parsedBody };
        } catch (err) {
          return send(400, { ok: false, error: err.message || "bad_request" });
        }
      }

      // Optional Read-Only Scope enforcement (off by default; blocks all mutating routes cleanly when enabled)
      if (method === "POST" && this.handlers.onGetScope) {
        const readOnlyAllowedPost = new Set(["/v1/stop", "/v1/shield", "/v1/scope", "/v1/ocr", "/v1/doctor", "/v1/preinvoke", "/v1/ingest"]);
        if (!readOnlyAllowedPost.has(pathname)) {
          const actionLow = String(body.action || "").toLowerCase();
          const isReadOnlySubAction =
            (pathname === "/v1/browser" && (!actionLow || actionLow === "status" || actionLow === "inspect" || actionLow === "read" || actionLow === "read_clean")) ||
            (pathname === "/v1/workspaces" && (!actionLow || actionLow === "list")) ||
            (pathname === "/v1/workflows" && (!actionLow || actionLow === "list" || actionLow === "export")) ||
            (pathname === "/v1/audio" && (!actionLow || actionLow === "list")) ||
            (pathname === "/v1/clipboard" && (!actionLow || actionLow === "history" || actionLow === "word_count" || actionLow === "extract_urls")) ||
            (pathname === "/v1/routines" && (!actionLow || actionLow === "list")) ||
            (pathname === "/v1/watcher" && (!actionLow || actionLow === "list" || actionLow === "events")) ||
            (pathname === "/v1/native-host" && (!actionLow || actionLow === "status")) ||
            (pathname === "/v1/modes" && (!actionLow || actionLow === "status")) ||
            (pathname === "/v1/organize" && (actionLow === "preview" || actionLow === "status")) ||
            // Coach & screen notes only draw on the overlay; they never click or type.
            pathname === "/v1/coach" ||
            // Local perception only observes/resolves locally and never injects OS input or cloud calls.
            pathname === "/v1/perception" ||
            pathname === "/v1/targeting" ||
            (pathname === "/v1/session" && (!actionLow || actionLow === "status" || actionLow === "plan" || actionLow === "validate_envelope" || actionLow === "end"));
          if (!isReadOnlySubAction) {
            try {
              const scopeState = await this.handlers.onGetScope();
              if (scopeState && scopeState.readOnly) {
                return send(403, {
                  ok: false,
                  error: "read_only_scope",
                  readOnly: true,
                  reply: "Skyfall is in Read-Only Scope. Turn off Read-Only to execute mutating actions.",
                });
              }
            } catch {}
          }
        }
      }

      try {
        if (pathname === "/v1/status") {
          const out = this.handlers.onStatus ? await this.handlers.onStatus(body) : { ok: true };
          return send(200, { ok: true, ...out });
        }
        if (pathname === "/v1/windows") {
          const out = this.handlers.onWindows ? await this.handlers.onWindows(body) : { ok: true, openWindows: [], browserTabs: [] };
          return send(200, out);
        }
        if (pathname === "/v1/tabs") {
          const browser = typeof body.browser === "string" ? body.browser.trim().slice(0, 32) : "";
          const hwnd = body.hwnd !== undefined && body.hwnd !== null && body.hwnd !== "" ? Number(body.hwnd) : 0;
          const out = this.handlers.onTabs
            ? await this.handlers.onTabs({ browser, hwnd: Number.isFinite(hwnd) ? hwnd : 0 })
            : { ok: true, tabs: [], count: 0 };
          return send(200, out);
        }
        if (pathname === "/v1/tabs/close") {
          const hasKeepFirst = body.keepFirst !== undefined && body.keepFirst !== null;
          const keepFirst = hasKeepFirst ? Number(body.keepFirst) : undefined;
          if (hasKeepFirst && (!Number.isInteger(keepFirst) || keepFirst < 0 || keepFirst > 500)) {
            return send(400, { ok: false, error: "keepFirst must be an integer 0..500" });
          }
          const hasIndex = body.index !== undefined && body.index !== null;
          const index = hasIndex ? Number(body.index) : undefined;
          if (hasIndex && (!Number.isInteger(index) || index < 1 || index > 500)) {
            return send(400, { ok: false, error: "index must be an integer 1..500" });
          }
          let indices;
          if (body.indices !== undefined && body.indices !== null) {
            if (!Array.isArray(body.indices) || body.indices.length > 100) {
              return send(400, { ok: false, error: "indices must be an array of up to 100 integers" });
            }
            indices = body.indices.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 500);
          }
          const activeOnly = Boolean(body.activeOnly);
          const query = typeof body.query === "string" ? body.query.trim().slice(0, 256) : "";
          const browser = typeof body.browser === "string" ? body.browser.trim().slice(0, 32) : "";
          const hwnd = body.hwnd !== undefined && body.hwnd !== null && body.hwnd !== "" ? Number(body.hwnd) : 0;
          if (!hasKeepFirst && !hasIndex && (!indices || !indices.length) && !activeOnly && !query) {
            return send(400, { ok: false, error: "specify keepFirst, index, indices, activeOnly, or query" });
          }
          const out = this.handlers.onCloseTabs
            ? await this.handlers.onCloseTabs({
                keepFirst,
                index,
                indices,
                activeOnly,
                query,
                browser,
                hwnd: Number.isFinite(hwnd) ? hwnd : 0,
              })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/tabs/select") {
          const hasIndex = body.index !== undefined && body.index !== null;
          const index = hasIndex ? Number(body.index) : undefined;
          if (hasIndex && (!Number.isInteger(index) || index < 1 || index > 500)) {
            return send(400, { ok: false, error: "index must be an integer 1..500" });
          }
          const query = typeof body.query === "string" ? body.query.trim().slice(0, 256) : "";
          const browser = typeof body.browser === "string" ? body.browser.trim().slice(0, 32) : "";
          const hwnd = body.hwnd !== undefined && body.hwnd !== null && body.hwnd !== "" ? Number(body.hwnd) : 0;
          if (!hasIndex && !query) {
            return send(400, { ok: false, error: "specify index or query" });
          }
          const out = this.handlers.onSelectTab
            ? await this.handlers.onSelectTab({
                index,
                query,
                browser,
                hwnd: Number.isFinite(hwnd) ? hwnd : 0,
              })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/do") {
          const command = String(body.command || "").trim();
          if (!command || command.length > 2000) {
            return send(400, { ok: false, error: "command must be 1..2000 characters" });
          }
          const opCheck = parseOperationIdFromBody(body);
          if (!opCheck.ok) {
            return send(400, { ok: false, error: opCheck.error, reply: opCheck.reply, targetedWindow: null });
          }
          const targetCheck = parseTargetFromBody(body);
          if (!targetCheck.ok) {
            return send(400, { ok: false, error: targetCheck.error, reply: targetCheck.reply, targetedWindow: null });
          }
          const mode = typeof body.mode === "string" && body.mode.trim() ? body.mode.trim() : null;
          const out = this.handlers.onDo
            ? await this.handlers.onDo({
                command,
                mode,
                ...(opCheck.provided ? { operationId: opCheck.operationId } : {}),
                ...(targetCheck.target ? { expectedDestination: targetCheck.target } : {}),
              })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/stop") {
          const opCheck = parseOperationIdFromBody(body);
          // Never reject /v1/stop with HTTP 400 — global emergency stop MUST execute even if operationId is invalid.
          const stopPayload = opCheck.ok
            ? body
            : {
                ...body,
                operationId: null,
                rawOperationIdInvalid: true,
              };
          const out = this.handlers.onStop ? await this.handlers.onStop(stopPayload) : { ok: true, stopped: true };
          return send(200, out);
        }
        if (pathname === "/v1/mode") {
          const mode = String(body.mode || "").trim();
          const out = this.handlers.onSetMode ? await this.handlers.onSetMode(mode) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/screenshot") {
          const out = this.handlers.onScreenshot ? await this.handlers.onScreenshot(body) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/shield") {
          if (method === "GET") {
            const out = this.handlers.onGetShield ? await this.handlers.onGetShield(body) : { ok: true, paused: false, shielded: false };
            return send(200, out);
          }
          if (body.paused !== undefined && body.paused !== null && typeof body.paused !== "boolean") {
            return send(400, { ok: false, error: "paused must be a boolean or omitted" });
          }
          const out = this.handlers.onSetShield
            ? await this.handlers.onSetShield({ paused: body.paused })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/activity") {
          const rawLimit = body.limit !== undefined && body.limit !== null && body.limit !== "" ? Number(body.limit) : 25;
          const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(60, Math.round(rawLimit))) : 25;
          const out = this.handlers.onActivity ? await this.handlers.onActivity({ limit }) : { ok: true, timeline: [] };
          return send(200, out);
        }
        if (pathname === "/v1/visuals") {
          if (method === "GET") {
            const out = this.handlers.onGetVisuals
              ? await this.handlers.onGetVisuals(body)
              : { ok: true, edgeGlow: true, statusPill: true, cursorSpeed: "fast" };
            return send(200, out);
          }
          const patch = {};
          if (body.edgeGlow !== undefined && body.edgeGlow !== null) {
            if (typeof body.edgeGlow !== "boolean") return send(400, { ok: false, error: "edgeGlow must be a boolean" });
            patch.edgeGlow = body.edgeGlow;
          }
          if (body.statusPill !== undefined && body.statusPill !== null) {
            if (typeof body.statusPill !== "boolean") return send(400, { ok: false, error: "statusPill must be a boolean" });
            patch.statusPill = body.statusPill;
          }
          if (body.cursorSpeed !== undefined && body.cursorSpeed !== null) {
            const sp = String(body.cursorSpeed).trim().toLowerCase();
            if (sp !== "fast" && sp !== "deliberate") {
              return send(400, { ok: false, error: "cursorSpeed must be 'fast' or 'deliberate'" });
            }
            patch.cursorSpeed = sp;
          }
          if (body.tokenMode !== undefined && body.tokenMode !== null) {
            const tm = String(body.tokenMode).trim().toLowerCase();
            if (tm !== "eco" && tm !== "balanced" && tm !== "max") {
              return send(400, { ok: false, error: "tokenMode must be 'eco', 'balanced', or 'max'" });
            }
            patch.tokenMode = tm;
          }
          if (body.preview !== undefined) patch.preview = Boolean(body.preview);
          const out = this.handlers.onSetVisuals
            ? await this.handlers.onSetVisuals(patch)
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/extension") {
          const out = this.handlers.onExtension ? await this.handlers.onExtension(body) : { ok: true, connected: false };
          return send(200, out);
        }
        if (pathname === "/v1/browser") {
          const out = this.handlers.onBrowser ? await this.handlers.onBrowser(body) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/workflows") {
          const opCheck = parseOperationIdFromBody(body);
          if (!opCheck.ok) {
            return send(400, { ok: false, error: opCheck.error, reply: opCheck.reply, targetedWindow: null });
          }
          const targetCheck = parseTargetFromBody(body);
          if (!targetCheck.ok) {
            return send(400, { ok: false, error: targetCheck.error, reply: targetCheck.reply, targetedWindow: null });
          }
          const out = this.handlers.onWorkflows
            ? await this.handlers.onWorkflows({
                method,
                ...body,
                ...(opCheck.provided ? { operationId: opCheck.operationId } : {}),
                ...(targetCheck.target ? { expectedDestination: targetCheck.target } : {}),
              })
            : { ok: true, workflows: [] };
          return send(200, out);
        }
        if (pathname === "/v1/batch") {
          if (!Array.isArray(body.commands) || !body.commands.length || body.commands.length > 12) {
            return send(400, { ok: false, error: "commands must be an array of 1..12 commands" });
          }
          const opCheck = parseOperationIdFromBody(body);
          if (!opCheck.ok) {
            return send(400, { ok: false, error: opCheck.error, reply: opCheck.reply, targetedWindow: null });
          }
          const targetCheck = parseTargetFromBody(body);
          if (!targetCheck.ok) {
            return send(400, { ok: false, error: targetCheck.error, reply: targetCheck.reply, targetedWindow: null });
          }
          const mode = typeof body.mode === "string" && body.mode.trim() ? body.mode.trim() : null;
          const out = this.handlers.onBatch
            ? await this.handlers.onBatch({
                commands: body.commands,
                mode,
                ...(opCheck.provided ? { operationId: opCheck.operationId } : {}),
                ...(targetCheck.target ? { expectedDestination: targetCheck.target } : {}),
              })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/workspaces") {
          const out = this.handlers.onWorkspaces ? await this.handlers.onWorkspaces({ method, ...body }) : { ok: true, workspaces: [] };
          return send(200, out);
        }
        if (pathname === "/v1/audio") {
          const out = this.handlers.onAudio ? await this.handlers.onAudio({ method, ...body }) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/clipboard") {
          const out = this.handlers.onClipboard ? await this.handlers.onClipboard({ method, ...body }) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/routines") {
          const out = this.handlers.onRoutines ? await this.handlers.onRoutines({ method, ...body }) : { ok: true, routines: [] };
          return send(200, out);
        }
        if (pathname === "/v1/atlas") {
          const out = this.handlers.onAtlas ? await this.handlers.onAtlas({ method, ...body }) : { ok: true, atlasConfigured: false };
          return send(200, out);
        }
        if (pathname === "/v1/secret-relay") {
          const out = this.handlers.onSecretRelay ? await this.handlers.onSecretRelay(body) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/ocr") {
          const out = this.handlers.onOcr ? await this.handlers.onOcr({ method, ...body }) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/watcher") {
          const out = this.handlers.onWatcher ? await this.handlers.onWatcher({ method, ...body }) : { ok: true, watches: [], events: [] };
          return send(200, out);
        }
        if (pathname === "/v1/native-host") {
          const out = this.handlers.onNativeHost ? await this.handlers.onNativeHost({ method, ...body }) : { ok: true, installed: false };
          return send(200, out);
        }
        if (pathname === "/v1/scope") {
          if (method === "GET") {
            const out = this.handlers.onGetScope ? await this.handlers.onGetScope(body) : { ok: true, readOnly: false };
            return send(200, out);
          }
          if (body.readOnly !== undefined && body.readOnly !== null && typeof body.readOnly !== "boolean") {
            return send(400, { ok: false, error: "readOnly must be a boolean or omitted" });
          }
          const out = this.handlers.onSetScope
            ? await this.handlers.onSetScope({ readOnly: body.readOnly })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/audit") {
          const rawLimit = body.limit !== undefined && body.limit !== null && body.limit !== "" ? Number(body.limit) : 40;
          const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.round(rawLimit))) : 40;
          const out = this.handlers.onAudit ? await this.handlers.onAudit({ limit }) : { ok: true, entries: [] };
          return send(200, out);
        }
        if (pathname === "/v1/doctor") {
          const out = this.handlers.onDoctor ? await this.handlers.onDoctor(body) : { ok: true, score: 100, checks: [] };
          return send(200, out);
        }
        if (pathname === "/v1/update-check") {
          const out = this.handlers.onUpdateCheck ? await this.handlers.onUpdateCheck(body) : { ok: true, updateAvailable: false };
          return send(200, out);
        }
        if (pathname === "/v1/memory") {
          const out = this.handlers.onMemory ? await this.handlers.onMemory(body) : { ok: true, entries: [], count: 0 };
          return send(200, out);
        }
        if (pathname === "/v1/queue") {
          const out = this.handlers.onQueue ? await this.handlers.onQueue(body) : { ok: true, activeCount: 0, queuedCount: 0, active: [], queued: [] };
          return send(200, out);
        }
        if (pathname === "/v1/health") {
          const out = this.handlers.onHealth ? await this.handlers.onHealth(body) : { ok: true, healthy: true };
          return send(200, out);
        }
        if (pathname === "/v1/preinvoke") {
          const out = this.handlers.onPreInvoke ? await this.handlers.onPreInvoke(body) : {};
          return send(200, out && typeof out === "object" ? out : {});
        }
        if (pathname === "/v1/modes") {
          if (method === "GET" && body.action && body.action !== "status") {
            return send(405, { ok: false, error: "Use POST to change a setting." });
          }
          const out = this.handlers.onModes ? await this.handlers.onModes({ method, ...body }) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/organize") {
          const out = this.handlers.onOrganize ? await this.handlers.onOrganize({ method, ...body }) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/coach") {
          if (body.steps !== undefined && (!Array.isArray(body.steps) || body.steps.length > 30)) {
            return send(400, { ok: false, error: "steps must be an array of up to 30 steps" });
          }
          if (body.notes !== undefined && body.notes !== null && !Array.isArray(body.notes)) {
            return send(400, { ok: false, error: "notes must be an array" });
          }
          const out = this.handlers.onCoach ? await this.handlers.onCoach({ method, ...body }) : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/perception") {
          const out = this.handlers.onPerception
            ? await this.handlers.onPerception({ method, ...body })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/ingest") {
          const out = this.handlers.onIngest
            ? await this.handlers.onIngest({ method, ...body })
            : { ok: false, error: "unhandled" };
          const status = out && out.error === "read_only_scope" ? 403 : 200;
          return send(status, out);
        }
        if (pathname === "/v1/session") {
          const out = this.handlers.onSession
            ? await this.handlers.onSession({ method, ...body })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/cross-app") {
          const out = this.handlers.onCrossApp
            ? await this.handlers.onCrossApp(body)
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        if (pathname === "/v1/targeting") {
          const out = this.handlers.onTargeting
            ? await this.handlers.onTargeting({ method, ...body })
            : { ok: false, error: "unhandled" };
          return send(200, out);
        }
        return send(404, { ok: false, error: "not_found" });
      } catch (err) {
        return send(500, { ok: false, error: redactErrorText((err && err.message) || err) });
      }
    });

    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      // Keep warm loopback sockets alive between Antigravity tool calls (no reconnect per command).
      this.server.keepAliveTimeout = 30000;
      this.server.headersTimeout = 35000;
      this.server.on("connection", (socket) => {
        try {
          socket.setNoDelay(true);
        } catch {}
      });
      this.server.listen(0, "127.0.0.1", () => {
        const addr = this.server.address();
        this.port = addr && typeof addr === "object" ? addr.port : 0;
        resolve();
      });
    });

    this._writeEndpointFile();
    return { port: this.port, bridgeFile: this.bridgeFile };
  }

  async close() {
    try {
      if (this.bridgeFile && fs.existsSync(this.bridgeFile)) {
        const raw = JSON.parse(fs.readFileSync(this.bridgeFile, "utf8"));
        if (raw && raw.pid === process.pid) {
          fs.unlinkSync(this.bridgeFile);
        }
      }
    } catch {}
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise((resolve) => srv.close(() => resolve()));
    }
    this.port = 0;
  }
}

module.exports = {
  DesktopBridge,
  DEFAULT_BRIDGE_FILE,
  OPERATION_ID_RX,
  parseOperationIdFromBody,
  constantTimeBearerMatch,
};
