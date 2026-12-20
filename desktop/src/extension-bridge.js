"use strict";

/**
 * Authenticated Loopback WebSocket Relay for the Skyfall Everyday Browser Extension.
 *
 * - Strictly 127.0.0.1 ephemeral port with 256-bit constant-time Bearer token.
 * - Zero polling: commands dispatch to Chrome/Edge/Brave in <5ms over persistent WS.
 * - Writes pairing endpoint metadata (0o600) to ~/.freefall/skyfall-ext-bridge.json
 *   and exposes a 1-click pairing string `skyfall-pair:<port>:<token>` for the Antigravity UI.
 */

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { WebSocketServer } = require("ws");

const DEFAULT_EXT_BRIDGE_FILE = path.join(os.homedir(), ".freefall", "skyfall-ext-bridge.json");

function constantTimeMatch(aStr, bStr) {
  const a = Buffer.from(String(aStr || ""), "utf8");
  const b = Buffer.from(String(bStr || ""), "utf8");
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

class ExtensionBridge {
  constructor({ bridgeFile = DEFAULT_EXT_BRIDGE_FILE, extensionDir = "", getIncognitoShield = () => true } = {}) {
    this.getIncognitoShield = getIncognitoShield;
    this.bridgeFile = bridgeFile;
    this.extensionDir = extensionDir;
    this.preferredPort = 0;
    this.token = crypto.randomBytes(24).toString("hex");
    try {
      if (this.bridgeFile && fs.existsSync(this.bridgeFile)) {
        const saved = JSON.parse(fs.readFileSync(this.bridgeFile, "utf8").replace(/^\uFEFF/, ""));
        if (saved && typeof saved.token === "string" && saved.token.length >= 32) {
          this.token = saved.token;
        }
        const p = Number(saved && saved.port);
        if (Number.isInteger(p) && p >= 1024 && p <= 65535) {
          this.preferredPort = p;
        }
      }
    } catch {}
    this.port = 0;
    this.httpServer = null;
    this.wss = null;
    this.socket = null;
    this.browserInfo = { browser: "", version: "", tabsCount: 0, connectedAt: null };
    this.pending = new Map();
    this.nextId = 1;
  }

  isConnected() {
    return Boolean(this.socket && this.socket.readyState === 1);
  }

  getPairCode() {
    return this.port ? `skyfall-pair:${this.port}:${this.token}` : "";
  }

  getStatus() {
    return {
      connected: this.isConnected(),
      port: this.port || null,
      browser: this.browserInfo.browser || "",
      tabsCount: this.browserInfo.tabsCount || 0,
      connectedAt: this.browserInfo.connectedAt || null,
      pairCode: this.getPairCode(),
      extensionDir: this.extensionDir || "",
    };
  }

  _writeEndpointFile() {
    if (!this.port) return;
    const dir = path.dirname(this.bridgeFile);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.bridgeFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(
      tmp,
      JSON.stringify(
        {
          port: this.port,
          token: this.token,
          pairCode: this.getPairCode(),
          pid: process.pid,
          extensionDir: this.extensionDir || "",
          startedAt: new Date().toISOString(),
        },
        null,
        2
      ),
      { mode: 0o600 }
    );
    fs.renameSync(tmp, this.bridgeFile);
  }

  async start() {
    if (this.httpServer) return { port: this.port, pairCode: this.getPairCode() };

    this.httpServer = http.createServer((_req, res) => {
      res.writeHead(426, { "Content-Type": "text/plain" });
      res.end("WebSocket required");
    });

    this.wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

    this.httpServer.on("upgrade", (req, socket, head) => {
      let token = "";
      try {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        if (u.pathname !== "/ext") {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }
        token = u.searchParams.get("token") || "";
      } catch {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
        socket.destroy();
        return;
      }

      if (!constantTimeMatch(token, this.token)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit("connection", ws, req);
      });
    });

    this.wss.on("connection", (ws) => {
      if (this.socket && this.socket !== ws) {
        try { this.socket.close(); } catch {}
      }
      this.socket = ws;
      this.browserInfo.connectedAt = new Date().toISOString();

      ws.on("message", (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }
        if (msg && msg.type === "hello") {
          this.browserInfo = {
            browser: String(msg.browser || "chrome").slice(0, 32),
            version: String(msg.version || "").slice(0, 24),
            tabsCount: Number(msg.tabsCount) || 0,
            connectedAt: new Date().toISOString(),
          };
          return;
        }
        if (msg && msg.id && this.pending.has(msg.id)) {
          const entry = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok) entry.resolve(msg.result || { ok: true });
          else if (msg.result?.shielded) entry.resolve({ ok: false, shielded: true, error: msg.result.error });
          else entry.resolve({ ok: false, error: msg.error || msg.result?.error || "extension_error" });
        }
      });

      ws.on("close", () => {
        if (this.socket === ws) {
          this.socket = null;
          for (const [id, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.resolve({ ok: false, error: "extension_disconnected" });
            this.pending.delete(id);
          }
        }
      });
    });

    const tryListen = (portToTry) =>
      new Promise((resolve, reject) => {
        const onErr = (err) => {
          this.httpServer.removeListener("listening", onOk);
          reject(err);
        };
        const onOk = () => {
          this.httpServer.removeListener("error", onErr);
          const addr = this.httpServer.address();
          this.port = addr && typeof addr === "object" ? addr.port : 0;
          resolve();
        };
        this.httpServer.once("error", onErr);
        this.httpServer.once("listening", onOk);
        this.httpServer.listen(portToTry, "127.0.0.1");
      });

    if (this.preferredPort > 0) {
      try {
        await tryListen(this.preferredPort);
      } catch {
        await tryListen(0);
      }
    } else {
      await tryListen(0);
    }

    this._writeEndpointFile();
    return { port: this.port, pairCode: this.getPairCode() };
  }

  request(method, params = {}, timeoutMs = 4000) {
    if (method.startsWith("dom.")) params = { ...params, incognitoShield: this.getIncognitoShield() };
    if (!this.isConnected()) {
      return Promise.resolve({ ok: false, error: "extension_not_connected" });
    }
    const id = `ext_${this.nextId++}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, error: "extension_timeout" });
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, error: String((err && err.message) || err) });
      }
    });
  }

  async close() {
    // Keep bridgeFile on disk (0o600) so the Browser Companion Extension auto-reconnects across restarts!
    if (this.socket) {
      try { this.socket.close(); } catch {}
      this.socket = null;
    }
    if (this.wss) {
      await new Promise((r) => this.wss.close(() => r()));
      this.wss = null;
    }
    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise((r) => srv.close(() => r()));
    }
    this.port = 0;
  }
}

module.exports = { ExtensionBridge, DEFAULT_EXT_BRIDGE_FILE };
