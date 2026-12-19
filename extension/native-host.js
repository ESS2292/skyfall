#!/usr/bin/env node
"use strict";

/**
 * Skyfall for Antigravity — Chrome/Edge/Brave Native Messaging Host (Zero-Config Pairing).
 *
 * Implements Chromium's standard 4-byte little-endian length-prefixed JSON stdio protocol.
 * Reads ~/.freefall/skyfall-ext-bridge.json (0o600) strictly locally so the browser extension
 * auto-pairs with Skyfall Desktop with ZERO manual pairing codes.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BRIDGE_FILE = process.env.SKYFALL_EXT_BRIDGE_FILE || path.join(os.homedir(), ".freefall", "skyfall-ext-bridge.json");

function writeNativeMessage(obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  process.stdout.write(Buffer.concat([header, payload]));
}

function handleMessage(msg) {
  const type = String((msg && msg.type) || "get_pair");
  if (type === "ping") {
    return { ok: true, pong: true, host: "com.skyfall.bridge", version: "2.1.0" };
  }
  if (type === "get_pair") {
    try {
      if (!fs.existsSync(BRIDGE_FILE)) {
        return { ok: false, error: "skyfall_not_running" };
      }
      const raw = JSON.parse(fs.readFileSync(BRIDGE_FILE, "utf8").replace(/^\uFEFF/, ""));
      const port = Number(raw && raw.port);
      const token = String((raw && raw.token) || "");
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || token.length < 32) {
        return { ok: false, error: "invalid_bridge_metadata" };
      }
      return { ok: true, port, token, version: "2.1.0" };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || "bridge_read_failed") };
    }
  }
  return { ok: false, error: `unknown_type:${type}` };
}

if (require.main === module) {
  let buf = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (len > 1024 * 1024) {
        process.exit(1);
      }
      if (buf.length < 4 + len) break;
      const body = buf.subarray(4, 4 + len).toString("utf8");
      buf = buf.subarray(4 + len);
      try {
        const msg = JSON.parse(body);
        writeNativeMessage(handleMessage(msg));
      } catch {
        writeNativeMessage({ ok: false, error: "invalid_json" });
      }
    }
  });
}

module.exports = { handleMessage };
