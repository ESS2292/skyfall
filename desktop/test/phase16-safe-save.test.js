"use strict";

// A damaged or half-written save file must never cost the user their data.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { readJsonSafe, writeJsonSafe } = require("../src/safe-json");
const { SettingsStore } = require("../src/secrets");
const { WorkflowStore } = require("../src/workflows");
const { RoutineScheduler, WorkspaceManager } = require("../src/os-power");

const isList = Array.isArray;
const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from([...s].reverse().join("")),
  decryptString: (b) => [...b.toString()].reverse().join(""),
};

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-save-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// What a crash or power cut leaves behind: a cut-off file, an empty one, or one full of zero bytes.
const DAMAGE = {
  "cut off": (file) => fs.writeFileSync(file, fs.readFileSync(file, "utf8").slice(0, 20)),
  empty: (file) => fs.writeFileSync(file, ""),
  "zero bytes": (file) => fs.writeFileSync(file, Buffer.alloc(200)),
};

for (const [name, damage] of Object.entries(DAMAGE)) {
  test(`Saved shortcuts survive a damaged file (${name}) and the next save`, (t) => {
    const dir = tempDir(t);
    new WorkflowStore(dir).saveWorkflow({ name: "morning", steps: ["open gmail", "set volume 30"] });
    damage(path.join(dir, "skyfall-workflows.json"));

    const reopened = new WorkflowStore(dir);
    assert.ok(reopened.workflows.some((w) => w.name === "morning"));
    reopened.saveWorkflow({ name: "evening", steps: ["open spotify"] });
    const names = new WorkflowStore(dir).workflows.map((w) => w.name);
    assert.ok(names.includes("morning") && names.includes("evening"));
  });

  test(`Settings and API keys survive a damaged file (${name})`, (t) => {
    const dir = tempDir(t);
    const store = new SettingsStore(dir, safeStorage);
    store.update({ hotkey: "Alt+Space" });
    store.setApiKey("gemini", "example-key");
    damage(path.join(dir, "skyfall-settings.json"));
    damage(path.join(dir, "skyfall-secrets.json"));

    const reopened = new SettingsStore(dir, safeStorage);
    assert.equal(reopened.getAll().hotkey, "Alt+Space");
    assert.equal(reopened.configuredProviders().gemini, true);
  });
}

test("Routines and workspaces survive a damaged file", (t) => {
  const dir = tempDir(t);
  for (const [Store, field, file] of [
    [RoutineScheduler, "routines", "skyfall-routines.json"],
    [WorkspaceManager, "custom", "skyfall-workspaces.json"],
  ]) {
    const store = new Store(Store === RoutineScheduler ? { userDataDir: dir } : dir);
    store[field].push({ name: "mine" });
    store._save();
    DAMAGE["cut off"](path.join(dir, file));
    const reopened = new Store(Store === RoutineScheduler ? { userDataDir: dir } : dir);
    assert.deepEqual(reopened[field], [{ name: "mine" }]);
  }
});

test("A save that fails part way leaves the old file untouched", (t) => {
  const file = path.join(tempDir(t), "list.json");
  writeJsonSafe(file, ["old"]);
  t.mock.method(fs, "writeFileSync", (target, data) => {
    fs.writeSync(target, String(data).slice(0, 3));
    throw new Error("disk full");
  });
  assert.throws(() => writeJsonSafe(file, ["new", "values"]), /disk full/);
  t.mock.restoreAll();
  assert.deepEqual(readJsonSafe(file, { isValid: isList, fallback: () => [] }), ["old"]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")), []);
});

test("A file that is briefly locked is replaced once it is free", (t) => {
  const file = path.join(tempDir(t), "list.json");
  writeJsonSafe(file, ["old"]);
  const rename = fs.renameSync;
  let locked = 2;
  t.mock.method(fs, "renameSync", (...args) => {
    if (locked-- > 0) throw Object.assign(new Error("in use"), { code: "EPERM" });
    return rename(...args);
  });
  writeJsonSafe(file, ["new"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), ["new"]);
});

test("A damaged file without a backup is kept for recovery instead of being overwritten", (t) => {
  const file = path.join(tempDir(t), "list.json");
  fs.writeFileSync(file, '["precious", "da');
  assert.deepEqual(readJsonSafe(file, { isValid: isList, fallback: () => [] }), []);
  writeJsonSafe(file, ["fresh"]);
  assert.equal(fs.readFileSync(`${file}.corrupt`, "utf8"), '["precious", "da');
});

test("Data survives when Skyfall is cut off again while it repairs a damaged file", (t) => {
  const file = path.join(tempDir(t), "list.json");
  const opts = { isValid: isList, fallback: () => [] };
  writeJsonSafe(file, ["mine"]);
  DAMAGE.empty(file);
  t.mock.method(fs, "openSync", () => {
    throw new Error("disk full");
  });
  assert.deepEqual(readJsonSafe(file, opts), ["mine"]);
  t.mock.restoreAll();
  assert.deepEqual(readJsonSafe(file, opts), ["mine"]);
});

test("Removing an API key also removes it from the backup", (t) => {
  const dir = tempDir(t);
  const store = new SettingsStore(dir, safeStorage);
  store.setApiKey("gemini", "example-key");
  store.setApiKey("gemini", "");
  const left = fs.readdirSync(dir).filter((f) => f.startsWith("skyfall-secrets"));
  for (const f of left) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), {});
});

test("A deleted file means a fresh start, not a restore", (t) => {
  const file = path.join(tempDir(t), "list.json");
  writeJsonSafe(file, ["old"]);
  fs.rmSync(file);
  assert.deepEqual(readJsonSafe(file, { isValid: isList, fallback: () => [] }), []);
});
