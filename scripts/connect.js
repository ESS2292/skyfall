#!/usr/bin/env node
"use strict";

/**
 * Skyfall Multi-Client Auto-Connector CLI
 * Usage:
 *   node scripts/connect.js list [--json]
 *   node scripts/connect.js <antigravity|claude-code|cursor|codex|claude-desktop|all> [--remove] [--no-rules] [--json]
 */

const {
  SUPPORTED_CLIENTS,
  connectAllDetected,
  connectClient,
  detectClients,
  disconnectClient,
} = require("../desktop/src/client-connect");

function runCli(argv = process.argv.slice(2), opts = {}) {
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const positional = argv.filter((a) => !a.startsWith("--"));
  const target = (positional[0] || "list").toLowerCase();
  const asJson = flags.has("--json");
  const remove = flags.has("--remove") || flags.has("--disconnect");
  const installRules = !flags.has("--no-rules");

  let result;
  if (target === "list" || target === "status") {
    result = { ok: true, clients: detectClients(opts) };
  } else if (target === "all") {
    result = connectAllDetected({ ...opts, installRules });
  } else if (SUPPORTED_CLIENTS.includes(target)) {
    result = remove ? disconnectClient(target, opts) : connectClient(target, { ...opts, installRules });
  } else {
    result = {
      ok: false,
      error: `Unknown target "${target}". Expected one of: list, all, ${SUPPORTED_CLIENTS.join(", ")}`,
    };
  }

  if (opts.returnOnly) return result;

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else if (target === "list" || target === "status") {
    console.log("Skyfall AI Client Status:");
    for (const c of result.clients) {
      const state = c.connected ? "connected" : c.detected ? "installed (ready to connect)" : "not installed";
      console.log(`  - ${c.label.padEnd(20)} [${c.id}] : ${state}`);
    }
    console.log("\nConnect any client with: node scripts/connect.js <client|all>");
  } else if (result.ok) {
    if (target === "all") {
      console.log(`Connected Skyfall to ${result.connectedCount} detected AI client(s).`);
      for (const r of result.results) {
        console.log(`  - ${r.label}: ${r.configPath}`);
      }
    } else if (remove) {
      console.log(`Disconnected Skyfall from ${target}.`);
    } else {
      console.log(`Connected Skyfall to ${result.label} (${result.configPath}). Restart ${result.label} to activate.`);
    }
  } else {
    console.error(`Error: ${result.error}`);
    process.exitCode = 1;
  }
  return result;
}

if (require.main === module) {
  runCli();
}

module.exports = { runCli };
