"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const TARGETS = [
  "desktop/src/main.js",
  "desktop/src/agent-runtime.js",
  "desktop/src/destination-binding.js",
  "desktop/src/verified-actions.js",
  "desktop/src/safety-engine.js",
  "desktop/src/executor.js",
  "desktop/src/text-composer.js",
  "desktop/src/local-ui-commands.js",
];

function extractFunctions(src) {
  const out = [];
  const rx = /(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/g;
  let m;
  while ((m = rx.exec(src))) {
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < src.length && depth > 0) {
      const ch = src[i++];
      if (ch === "{") depth++;
      else if (ch === "}") depth--;
    }
    out.push({ name: m[1], params: m[2], body: src.slice(m.index + m[0].length, i - 1) });
  }
  return out;
}

function declaredIn(params, body) {
  const names = new Set();
  for (const raw of String(params || "").split(",")) {
    const ids = raw.match(/[A-Za-z_$][\w$]*/g) || [];
    for (const id of ids) names.add(id);
  }
  const declRx = /\b(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = declRx.exec(body))) names.add(m[1]);
  return names;
}

let failed = false;
for (const rel of TARGETS) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  for (const fn of extractFunctions(src)) {
    const declared = declaredIn(fn.params, fn.body);
    const bodyWithoutKeys = fn.body.replace(/\bexpectedDestination\s*:/g, "");
    if (/\bexpectedDestination\b/.test(bodyWithoutKeys) && !declared.has("expectedDestination")) {
      failed = true;
      console.error(rel + ": " + fn.name + " reads expectedDestination without declaring it");
    }
  }
}
if (failed) process.exit(1);
console.log("undefined-var check passed");