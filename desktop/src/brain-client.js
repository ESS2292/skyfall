"use strict";

/**
 * Freefall Protocol v1 WebSocket + Binary Frame client with mutual HMAC-SHA256 owner proof.
 * Manages spawning & clean shutdown of the local Python Skyfall/Freefall brain.
 */

const { EventEmitter } = require("node:events");
const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { resolvePythonExe } = require("./runtime-paths");
const WebSocket = require("ws");

const OWNER_APP_ROLE = Buffer.from("freefall owner app\n", "utf8");
const OWNER_BRAIN_ROLE = Buffer.from("freefall owner brain\n", "utf8");

const MEDIA_KIND_FRAME = 1;
const MEDIA_KIND_AUDIO_IN = 2;
const MEDIA_KIND_VOICE_OUT = 3;

function computeOwnerProof(token, roleBuf, nonce) {
  return crypto
    .createHmac("sha256", Buffer.from(token, "utf8"))
    .update(Buffer.concat([roleBuf, Buffer.from(nonce, "utf8")]))
    .digest("hex");
}

function encodeMediaFrame(kind, tsSeconds, seq, payloadBuf) {
  const header = Buffer.allocUnsafe(13);
  header.writeUInt8(kind, 0);
  header.writeDoubleBE(tsSeconds, 1);
  header.writeUInt32BE(seq >>> 0, 9);
  return Buffer.concat([header, payloadBuf]);
}

function decodeMediaFrame(rawBuf) {
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  if (buf.length < 13) return null;
  return {
    kind: buf.readUInt8(0),
    ts: buf.readDoubleBE(1),
    seq: buf.readUInt32BE(9),
    payload: buf.subarray(13),
  };
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

class BrainClient extends EventEmitter {
  constructor({ brainDir, pythonExe, port = 0 } = {}) {
    super();
    this.brainDir = brainDir || path.resolve(__dirname, "..", "..", "brain");
    this.pythonExe =
      pythonExe || resolvePythonExe({ brainDir: this.brainDir });
    this.requestedPort = port;
    this.port = port || 8765;
    this.proc = null;
    this.ws = null;
    this.ownerToken = null;
    this.expectedBrainProof = null;
    this.sessionId = null;
    this.verified = false;
    this.seq = 1;
    this.audioSeq = 1;
    this.startedAt = Date.now();
    this.brainInfo = null;
    this._stoppingIntentionally = false;
  }

  clockNow() {
    return (Date.now() - this.startedAt) / 1000;
  }

  async startBrain({ provider = "fake:demo", decider = "local", stt = "off", voiceName = "Kore", keyEnv = {} } = {}) {
    await this.stop();
    if (!fs.existsSync(this.pythonExe)) {
      throw new Error(`Skyfall brain Python venv missing at ${this.pythonExe}`);
    }
    this.port = this.requestedPort || (await findFreePort());
    this.ownerToken = crypto.randomBytes(32).toString("hex");

    // Clean environment: keep essential system vars + explicit keyEnv + owner token only.
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) env[k] = v;
    }
    Object.assign(env, keyEnv);
    env.FREEFALL_OWNER_TOKEN = this.ownerToken;
    env.FREEFALL_PORT = String(this.port);
    env.SKYFALL_VOICE_NAME = String(voiceName || "Kore");
    env.PYTHONUNBUFFERED = "1";

    const args = [
      "-m",
      "freefall",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(this.port),
      "--provider",
      provider,
      "--decider",
      decider,
    ];
    if (stt && stt !== "off") {
      args.push("--stt", stt);
    }

    this.proc = spawn(this.pythonExe, args, {
      cwd: this.brainDir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    await new Promise((resolve, reject) => {
      let settled = false;
      let logs = "";
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Brain did not listen within 12s. Output: ${logs.slice(-400)}`));
        }
      }, 12000);

      const checkReady = (chunk) => {
        const text = chunk.toString("utf8");
        logs += text;
        this.emit("log", text);
        if (!settled && (text.includes("listening") || text.includes(`127.0.0.1:${this.port}`))) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };

      this.proc.stdout.on("data", checkReady);
      this.proc.stderr.on("data", checkReady);
      this.proc.once("exit", (code) => {
        this.emit("brainExit", code);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Brain exited early (${code}): ${logs.slice(-400)}`));
        }
      });
    });

    return { port: this.port, url: `ws://127.0.0.1:${this.port}/v1/session` };
  }

  async connectSession({
    url,
    displays = [],
    mode = "background",
    driveConsent = false,
    confirmations = true,
    capture = "screen",
    targetApp = null,
    capabilities = ["ax.query", "ax.elements", "live", "voice.out", "draw", "routines"],
  } = {}) {
    const wsUrl = url || `ws://127.0.0.1:${this.port}/v1/session`;
    this._stoppingIntentionally = false;
    this.verified = false;
    this.sessionId = null;
    this.startedAt = Date.now();

    const nonce = crypto.randomBytes(24).toString("hex");
    const appProof = this.ownerToken ? computeOwnerProof(this.ownerToken, OWNER_APP_ROLE, nonce) : null;
    this.expectedBrainProof = this.ownerToken ? computeOwnerProof(this.ownerToken, OWNER_BRAIN_ROLE, nonce) : null;

    const createData = {
      client: "Skyfall-Win/0.1",
      displays,
      modes: ["dry-run", "background", "drive", "guide"],
      mode,
      input_backend: "windows-hybrid",
      platform: "windows",
      capabilities,
      drive_consent: Boolean(driveConsent),
      confirmations: Boolean(confirmations),
      capture,
      target_app: targetApp || null,
      app_notes: true,
    };
    if (appProof) {
      createData.owner_nonce = nonce;
      createData.owner_proof = appProof;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {}
          reject(new Error("Timed out waiting for session.created"));
        }
      }, 8000);

      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "session.create", ts: this.clockNow(), data: createData }));
      });

      ws.on("message", (raw, isBinary) => {
        if (isBinary) {
          if (!this.verified) return;
          const media = decodeMediaFrame(raw);
          if (media && media.kind === MEDIA_KIND_VOICE_OUT) {
            this.emit("voiceOut", media);
          }
          return;
        }
        let env;
        try {
          env = JSON.parse(raw.toString("utf8"));
        } catch {
          return;
        }
        if (env.type === "session.created") {
          const data = env.data || {};
          if (this.expectedBrainProof) {
            const got = String(data.owner_proof || "");
            const a = Buffer.from(this.expectedBrainProof, "utf8");
            const b = Buffer.from(got, "utf8");
            if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
              clearTimeout(timer);
              ws.close(1008, "brain owner proof mismatch");
              if (!settled) {
                settled = true;
                reject(new Error("Mutual HMAC owner proof verification failed!"));
              }
              return;
            }
          }
          this.verified = true;
          this.sessionId = data.session || env.session || null;
          this.brainInfo = { ...data, mode: data.mode || mode };
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(data);
          }
          this.emit("connected", data);
          return;
        }

        if (!this.verified) return;
        this.emit("event", env);
        this.emit(`msg:${env.type}`, env.data || {}, env);
      });

      ws.on("error", (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(err);
        } else {
          this.emit("wsError", err);
        }
      });

      ws.on("close", (code, reason) => {
        this.verified = false;
        const msg = reason ? reason.toString("utf8") : "";
        const intentional = Boolean(this._stoppingIntentionally);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`WebSocket closed before session.created (${code}: ${msg})`));
        } else {
          this.emit("disconnected", { code, reason: msg, intentional });
        }
      });
    });
  }

  sendEvent(type, data = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.verified) return false;
    this.ws.send(JSON.stringify({ type, ts: this.clockNow(), data }));
    return true;
  }

  sendFrame(jpegBuffer, meta = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.verified) return 0;
    const seq = this.seq++;
    const ts = this.clockNow();
    this.ws.send(encodeMediaFrame(MEDIA_KIND_FRAME, ts, seq, jpegBuffer));
    this.sendEvent("media.frame.meta", {
      seq,
      width: meta.width || 0,
      height: meta.height || 0,
      display: meta.display || 1,
      scale: meta.scale || 1,
      changed_rect: meta.changed_rect || [],
      captured: meta.captured ?? ts,
    });
    return seq;
  }

  sendAudioChunk(pcm16Buffer) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.verified) return false;
    const seq = this.audioSeq++;
    this.ws.send(encodeMediaFrame(MEDIA_KIND_AUDIO_IN, this.clockNow(), seq, pcm16Buffer));
    return true;
  }

  endAudio() {
    return this.sendEvent("input.audio.end", {});
  }

  sendText(text, opts = {}) {
    return this.sendEvent("input.text.append", { text: String(text || ""), ...opts });
  }

  sendCommandResults(results) {
    return this.sendEvent("computer.command.results", { results });
  }

  sendInputNack(scope, cmdIds = [], released = []) {
    return this.sendEvent("computer.input.nack", { scope, cmd_ids: cmdIds, released });
  }

  sendConfirmReply(confirmId, approved) {
    return this.sendEvent("confirm.reply", { confirm_id: String(confirmId), approved: Boolean(approved) });
  }

  sendClientState(state) {
    return this.sendEvent("client.state", state);
  }

  sendAxElements({ table, frameSeq, frame, elements, truncated = false, unchanged = false }) {
    const data = { table, frame_seq: frameSeq, frame };
    if (unchanged) data.unchanged = true;
    else data.elements = elements;
    if (truncated) data.truncated = true;
    return this.sendEvent("ax.elements", data);
  }

  sendAxResult({ queryId, app, elements, windows, frame }) {
    const data = { query_id: queryId, elements };
    if (app !== undefined) data.app = app;
    if (windows) data.windows = windows;
    if (frame) data.frame = frame;
    return this.sendEvent("ax.result", data);
  }

  startLive({ provider = null, speak = false } = {}) {
    return this.sendEvent("live.start", { provider, speak: Boolean(speak) });
  }

  stopLive() {
    return this.sendEvent("live.stop", {});
  }

  async stop() {
    this._stoppingIntentionally = true;
    this.verified = false;
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null;
      try {
        oldWs.close();
      } catch {}
      const termTimer = setTimeout(() => {
        try {
          oldWs.terminate();
        } catch {}
      }, 25);
      if (typeof termTimer.unref === "function") termTimer.unref();
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try {
        p.kill();
      } catch {}
    }
  }
}

module.exports = {
  BrainClient,
  OWNER_APP_ROLE,
  OWNER_BRAIN_ROLE,
  MEDIA_KIND_FRAME,
  MEDIA_KIND_AUDIO_IN,
  MEDIA_KIND_VOICE_OUT,
  computeOwnerProof,
  encodeMediaFrame,
  decodeMediaFrame,
};
