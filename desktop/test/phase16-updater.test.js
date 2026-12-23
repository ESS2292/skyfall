"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const { SkyfallUpdater } = require("../src/updater");
const { classifyCommand } = require("../src/router");
const { selectPreInvokeCommand } = require("../src/preinvoke-fast");
const { DEFAULT_SETTINGS } = require("../src/secrets");
const { ensureAntigravityPluginInstalled } = require("../src/runtime-paths");

// Behaves like the update library: checkForUpdates emits events, then settles.
class FakeFeed extends EventEmitter {
  constructor(outcome) {
    super();
    this.outcome = outcome;
    this.checks = 0;
    this.installs = [];
  }
  async checkForUpdates() {
    this.checks++;
    if (this.outcome instanceof Error) {
      this.emit("error", this.outcome);
      throw this.outcome;
    }
    if (this.outcome === "current") {
      this.emit("update-not-available", { version: "3.1.0" });
      return { isUpdateAvailable: false };
    }
    this.emit("update-available", { version: this.outcome });
    return { isUpdateAvailable: true, downloadPromise: Promise.resolve() };
  }
  quitAndInstall(...args) {
    this.installs.push(args);
  }
}

function make(outcome, opts = {}) {
  const feed = new FakeFeed(outcome);
  let loads = 0;
  const updater = new SkyfallUpdater({
    isPackaged: true,
    version: "3.1.0",
    isEnabled: () => true,
    isBusy: () => false,
    loadFeed: () => (loads++, feed),
    ...opts,
  });
  return { feed, updater, loads: () => loads };
}

test("Updates are on by default and download quietly, ready to install", async () => {
  assert.equal(DEFAULT_SETTINGS.autoUpdate, true);
  let changes = 0;
  const { feed, updater } = make("3.2.0", { onChange: () => changes++ });
  const res = await updater.check();
  assert.equal(res.ok, true);
  assert.match(res.reply, /3\.2\.0/);
  assert.equal(updater.status().state, "downloading");
  feed.emit("update-downloaded", { version: "3.2.0" });
  assert.deepEqual(updater.status(), { auto: true, version: "3.1.0", state: "ready", newVersion: "3.2.0" });
  assert.ok(changes > 0);
  assert.deepEqual(feed.installs, [], "nothing installs until the user asks or quits");
});

test("Installing waits for a finished download and never interrupts a running task", async () => {
  let busy = true;
  const { feed, updater } = make("3.2.0", { isBusy: () => busy });
  assert.equal(updater.install().ok, false);
  await updater.check();
  assert.equal(updater.install().ok, false);
  feed.emit("update-downloaded", { version: "3.2.0" });
  assert.match(updater.install().reply, /busy/i);
  assert.deepEqual(feed.installs, []);
  busy = false;
  assert.equal(updater.install().ok, true);
  await new Promise((r) => setTimeout(r, updater.installDelayMs + 50));
  assert.deepEqual(feed.installs, [[true, true]], "silent install, then Skyfall starts again");
});

test("Replies are plain when up to date, offline or running from source", async () => {
  assert.match((await make("current").updater.check()).reply, /latest version/i);

  const offline = make(new Error("net::ERR_INTERNET_DISCONNECTED at C:\\secret\\path"));
  const res = await offline.updater.check();
  assert.equal(res.ok, false);
  assert.match(res.reply, /couldn.t check for updates/i);
  assert.doesNotMatch(res.reply, /ERR_|C:\\/);

  const source = make("3.2.0", { isPackaged: false });
  assert.equal((await source.updater.check()).ok, false);
  assert.equal(source.loads(), 0, "the update library is never loaded when running from source");
});

test("A failed later check does not lose an update that is ready", async () => {
  const { feed, updater } = make("3.2.0");
  await updater.check();
  feed.emit("update-downloaded", { version: "3.2.0" });
  feed.outcome = new Error("offline");
  await updater.check();
  assert.equal(updater.status().state, "ready");
});

test("Turning updates off stops automatic checks but not a manual one", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let on = false;
  const { feed, updater } = make("current", { isEnabled: () => on });
  updater.start();
  t.mock.timers.tick(updater.firstCheckMs);
  assert.equal(feed.checks, 0);
  on = true;
  t.mock.timers.tick(updater.intervalMs);
  assert.equal(feed.checks, 1);
  on = false;
  await updater.check();
  assert.equal(feed.checks, 2);
  updater.stop();
  on = true;
  t.mock.timers.tick(updater.intervalMs * 3);
  assert.equal(feed.checks, 2);
});

test("Turning updates off also stops a downloaded update from installing on quit", async () => {
  let on = true;
  const { feed, updater } = make("3.2.0", { isEnabled: () => on });
  await updater.check();
  feed.emit("update-downloaded", { version: "3.2.0" });
  assert.equal(feed.autoInstallOnAppQuit, true);
  on = false;
  updater.settingChanged();
  assert.equal(feed.autoInstallOnAppQuit, false);
  assert.doesNotMatch((await updater.check()).reply, /when you quit/i);
  assert.equal(updater.install().ok, true, "asking for it still works");
  updater.stop();
});

test("Update checks send no personal or install identifier", async () => {
  const { feed, updater } = make("current");
  await updater.check();
  assert.equal(feed.requestHeaders["x-user-staging-id"], "none");
  assert.equal(feed.autoDownload, true);
  assert.equal(feed.autoInstallOnAppQuit, true);
  assert.equal(feed.allowDowngrade, false);
});

test("“Update skyfall” typed in chat goes to the assistant, since it may mean the code", () => {
  assert.equal(selectPreInvokeCommand("update skyfall"), null);
});

test("Update commands must name Skyfall, so other apps' updates are not caught", () => {
  for (const [text, action] of [
    ["check for skyfall updates", "check"], ["is there a skyfall update", "check"],
    ["update skyfall", "install"], ["install the skyfall update", "install"],
    ["turn off skyfall updates", "off"], ["turn on automatic skyfall updates", "on"],
  ]) assert.deepEqual(classifyCommand(text), { lane: "L0", kind: "app_update", action }, text);
  for (const text of ["check for updates", "update chrome", "turn off updates"]) {
    assert.notEqual(classifyCommand(text)?.kind, "app_update", text);
  }
});

function pluginFixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-plugin-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const pluginSrcDir = path.join(tmp, "src");
  fs.cpSync(path.resolve(__dirname, "..", "..", "plugin"), pluginSrcDir, { recursive: true });
  const python = (name) => {
    const p = path.join(tmp, name);
    fs.writeFileSync(p, "");
    return p;
  };
  const homeDir = path.join(tmp, "home");
  const rules = path.join(homeDir, ".gemini", "config", "plugins", "skyfall", "rules", "AGENTS.md");
  const release = (version) => {
    const manifest = path.join(pluginSrcDir, "plugin.json");
    fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, "utf8")), version }));
    fs.writeFileSync(path.join(pluginSrcDir, "rules", "AGENTS.md"), `rules ${version}`);
  };
  return { homeDir, pluginSrcDir, python, rules, release };
}

test("After an update the Gemini plugin is refreshed to match the app", (t) => {
  const { homeDir, pluginSrcDir, python, rules, release } = pluginFixture(t);
  const pythonExe = python("python.exe");
  release("3.1.0");
  ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe, bundled: true });
  assert.equal(ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe, bundled: true }).installed, false);
  release("3.2.0");
  assert.equal(ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe, bundled: true }).installed, true);
  assert.equal(fs.readFileSync(rules, "utf8"), "rules 3.2.0");
});

test("Running from source never replaces the plugin files", (t) => {
  const { homeDir, pluginSrcDir, python, rules, release } = pluginFixture(t);
  const pythonExe = python("python.exe");
  release("3.1.0");
  ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe });
  release("3.2.0");
  assert.equal(ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe }).installed, false);
  assert.equal(fs.readFileSync(rules, "utf8"), "rules 3.1.0");
});

test("A plugin wired to a different Python is left alone", (t) => {
  const { homeDir, pluginSrcDir, python, rules, release } = pluginFixture(t);
  release("3.1.0");
  ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe: python("dev-python.exe") });
  release("3.2.0");
  const res = ensureAntigravityPluginInstalled({ homeDir, pluginSrcDir, pythonExe: python("app-python.exe"), bundled: true });
  assert.equal(res.installed, false);
  assert.equal(fs.readFileSync(rules, "utf8"), "rules 3.1.0");
});
