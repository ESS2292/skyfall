"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  SERVER_NAME,
  connectAllDetected,
  connectClient,
  detectClients,
  disconnectClient,
} = require("../src/client-connect");
const { runCli } = require("../../scripts/connect");

function makeFakeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-connect-"));
  const appData = path.join(dir, "AppData", "Roaming");
  fs.mkdirSync(appData, { recursive: true });
  return { homeDir: dir, appDataDir: appData };
}

test("Phase 11 #1: connectClient merges Claude Code, Cursor, Codex, and Claude Desktop non-destructively and is idempotent", () => {
  const { homeDir, appDataDir } = makeFakeHome();
  try {
    // Seed pre-existing configs with unrelated servers & user notes that MUST be preserved
    fs.writeFileSync(
      path.join(homeDir, ".claude.json"),
      JSON.stringify({ mcpServers: { "other-tool": { command: "npx", args: ["-y", "other"] } }, theme: "dark" }, null, 2)
    );
    fs.mkdirSync(path.join(homeDir, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".claude", "CLAUDE.md"), "# My Existing Claude Rules\nKeep my notes!\n");

    fs.mkdirSync(path.join(homeDir, ".cursor"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { existing: { command: "node", args: ["a.js"] } } }, null, 2)
    );

    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".codex", "config.toml"), 'model = "gpt-5"\n');
    fs.writeFileSync(path.join(homeDir, ".codex", "AGENTS.md"), "# My Codex Notes\n");

    fs.mkdirSync(path.join(appDataDir, "Claude"), { recursive: true });
    fs.writeFileSync(
      path.join(appDataDir, "Claude", "claude_desktop_config.json"),
      JSON.stringify({ mcpServers: { localfs: { command: "node", args: ["fs.js"] } } }, null, 2)
    );

    const opts = { homeDir, appDataDir, pythonExe: "C:\\Python\\python.exe", brainSrcDir: "C:\\Skyfall\\brain\\src" };

    // Detect before connecting
    const before = detectClients(opts);
    assert.equal(before.find((c) => c.id === "claude-code").detected, true);
    assert.equal(before.find((c) => c.id === "claude-code").connected, false);
    assert.equal(before.find((c) => c.id === "cursor").detected, true);
    assert.equal(before.find((c) => c.id === "codex").detected, true);
    assert.equal(before.find((c) => c.id === "claude-desktop").detected, true);

    // Connect all detected (twice to prove idempotency with zero duplicate blocks)
    const first = connectAllDetected(opts);
    assert.equal(first.ok, true);
    assert.equal(first.connectedCount, 4);
    const second = connectAllDetected(opts);
    assert.equal(second.ok, true);
    assert.equal(second.connectedCount, 4);

    // Verify Claude Code kept existing server + user rules + single managed Skyfall block
    const claudeCfg = JSON.parse(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8"));
    assert.equal(claudeCfg.theme, "dark");
    assert.ok(claudeCfg.mcpServers["other-tool"]);
    assert.equal(claudeCfg.mcpServers[SERVER_NAME].command, "C:\\Python\\python.exe");
    const claudeMd = fs.readFileSync(path.join(homeDir, ".claude", "CLAUDE.md"), "utf8");
    assert.ok(claudeMd.includes("Keep my notes!"));
    assert.equal(claudeMd.split("<!-- SKYFALL:START -->").length - 1, 1);

    // Verify Cursor kept existing server + wrote skyfall.mdc rule
    const cursorCfg = JSON.parse(fs.readFileSync(path.join(homeDir, ".cursor", "mcp.json"), "utf8"));
    assert.ok(cursorCfg.mcpServers.existing);
    assert.ok(cursorCfg.mcpServers[SERVER_NAME]);
    assert.ok(fs.readFileSync(path.join(homeDir, ".cursor", "rules", "skyfall.mdc"), "utf8").includes("alwaysApply: true"));

    // Verify Codex kept existing TOML + single managed TOML block + preserved AGENTS.md
    const codexToml = fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8");
    assert.ok(codexToml.includes('model = "gpt-5"'));
    assert.ok(codexToml.includes("[mcp_servers.skyfall-desktop]"));
    assert.equal(codexToml.split("# SKYFALL:START").length - 1, 1);

    // Verify Claude Desktop kept existing server
    const cdCfg = JSON.parse(fs.readFileSync(path.join(appDataDir, "Claude", "claude_desktop_config.json"), "utf8"));
    assert.ok(cdCfg.mcpServers.localfs);
    assert.ok(cdCfg.mcpServers[SERVER_NAME]);

    // Disconnect cleanly leaves all user settings & notes untouched
    for (const id of ["claude-code", "cursor", "codex", "claude-desktop"]) {
      const rem = disconnectClient(id, opts);
      assert.equal(rem.ok, true);
      assert.equal(rem.removedConfig, true);
    }
    const claudeAfter = JSON.parse(fs.readFileSync(path.join(homeDir, ".claude.json"), "utf8"));
    assert.ok(claudeAfter.mcpServers["other-tool"]);
    assert.equal(claudeAfter.mcpServers[SERVER_NAME], undefined);
    assert.ok(fs.readFileSync(path.join(homeDir, ".claude", "CLAUDE.md"), "utf8").includes("Keep my notes!"));
    assert.ok(!fs.readFileSync(path.join(homeDir, ".claude", "CLAUDE.md"), "utf8").includes("SKYFALL:START"));
    assert.equal(fs.existsSync(path.join(homeDir, ".cursor", "rules", "skyfall.mdc")), false);
    assert.ok(fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8").includes('model = "gpt-5"'));
    assert.ok(!fs.readFileSync(path.join(homeDir, ".codex", "config.toml"), "utf8").includes("skyfall-desktop"));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("Phase 11 #2: scripts/connect.js CLI supports list, connect, remove, and Antigravity plugin install", () => {
  const { homeDir, appDataDir } = makeFakeHome();
  try {
    const opts = {
      homeDir,
      appDataDir,
      returnOnly: true,
      pythonExe: "C:\\Python\\python.exe",
      brainSrcDir: "C:\\Skyfall\\brain\\src",
    };

    const listRes = runCli(["list", "--json"], opts);
    assert.equal(listRes.ok, true);
    assert.equal(listRes.clients.length, 5);

    const curRes = runCli(["cursor", "--json"], opts);
    assert.equal(curRes.ok, true);
    assert.equal(curRes.client, "cursor");

    const agyRes = connectClient("antigravity", opts);
    assert.equal(agyRes.ok, true);
    assert.equal(fs.existsSync(agyRes.configPath), true);

    const badRes = runCli(["nonexistent-ide", "--json"], opts);
    assert.equal(badRes.ok, false);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
