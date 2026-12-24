"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const AUDIT = "C:\\Users\\emili\\.t3\\scratch\\2026-12-23-https-chatgpt-com-share-6b2b708c-7602bbd5\\installed-audit";

function runExecutorProbe() {
  const result = spawnSync(process.execPath, [path.join(AUDIT, "executor.cjs")], {
    encoding: "utf8",
    cwd: path.resolve(__dirname, "..", ".."),
    env: { ...process.env, NODE_PATH: path.resolve(__dirname, "..", "node_modules") },
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

function row(logs, scenario, command) {
  return logs.find((entry) => entry.scenario === scenario && entry.command === command);
}

test("executor probe keeps stable click, named activation, and browser actions on the authorized target", () => {
  const logs = runExecutorProbe();
  const click = row(logs, "stable", "left click");
  assert.equal(click.ok, true);
  assert.equal(click.effects.length, 1);
  assert.equal(click.effects[0].x, 12);
  assert.equal(click.effects[0].hwnd, 11);

  const named = row(logs, "stable", "click Details");
  assert.equal(named.ok, true);
  assert.equal(named.effects.length, 1);
  assert.equal(named.effects[0].hwnd, 11);
  assert.equal(named.effects[0].arg.windowId, "11");
});

test("cursor movement after pointer authorization produces zero clicks on the replacement window", () => {
  const logs = runExecutorProbe();
  const moved = row(logs, "cursorMoved", "left click");
  assert.equal(moved.ok, false);
  assert.deepEqual(moved.effects, []);
});

test("same-tab navigation during the final UIA read produces zero effects on the replacement document", () => {
  const logs = runExecutorProbe();
  for (const command of ["type hello", "press enter", "left click", "scroll down", "click Details"]) {
    const late = row(logs, "browserLate", command);
    assert.equal(late.ok, false, command);
    assert.deepEqual(late.effects, [], command);
  }
});

test("named UIA lookup that changes windows produces zero mutations against the replacement window", () => {
  const logs = runExecutorProbe();
  const changed = row(logs, "findChanged", "click Details");
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.effects, []);
});