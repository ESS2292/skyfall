"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const eslintBin = path.join(ROOT, "desktop", "node_modules", "eslint", "bin", "eslint.js");

function runEslint(cwd) {
  const result = spawnSync(process.execPath, [eslintBin, "--config", path.join(ROOT, "eslint.config.js"), "desktop/src", "scripts", "extension"], {
    cwd: cwd || ROOT,
    encoding: "utf8",
  });
  return result;
}

function proveDetector() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-undef-"));
  const sample = path.join(dir, "sample.js");
  fs.writeFileSync(
    sample,
    [
      "async function outer(okParam) {",
      "  const known = 1;",
      "  undeclaredArbitraryName;",
      "  async function inner() { undeclaredInsideAsync(); }",
      "  setTimeout(() => { undeclaredInsideCallback(); }, 0);",
      "  knwon;",
      "  missingDestructured;",
      "  return okParam + known;",
      "}",
      "function usesMissing({ present }) { return present + missingDestructured; }",
    ].join("\n")
  );
  fs.copyFileSync(path.join(ROOT, "eslint.config.js"), path.join(dir, "eslint.config.js"));
  const result = spawnSync(process.execPath, [eslintBin, "--config", path.join(dir, "eslint.config.js"), sample], {
    encoding: "utf8",
    cwd: dir,
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  const required = [
    "undeclaredArbitraryName",
    "undeclaredInsideAsync",
    "undeclaredInsideCallback",
    "knwon",
    "missingDestructured",
  ];
  const missing = required.filter((name) => !output.includes(name));
  fs.rmSync(dir, { recursive: true, force: true });
  if (result.status === 0 || missing.length) {
    throw new Error("static analysis failed to detect undeclared identifiers: " + missing.join(", ") + "\n" + output);
  }
}

if (!fs.existsSync(eslintBin)) {
  console.error("eslint is not installed in desktop/node_modules");
  process.exit(1);
}

if (process.argv.includes("--prove")) {
  proveDetector();
  console.log("undefined-var detector proved against isolated fixtures");
}

const lint = runEslint();
if (lint.stdout) process.stdout.write(lint.stdout);
if (lint.stderr) process.stderr.write(lint.stderr);
process.exit(lint.status || 0);