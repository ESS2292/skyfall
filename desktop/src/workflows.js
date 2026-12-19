"use strict";

/**
 * Standalone Local Playbook Compiler, Recorder & Instant Replay Engine.
 * "Learn once, execute in <50ms at 0 LLM tokens forever — 100% standalone inside Skyfall."
 */

const fs = require("node:fs");
const path = require("node:path");

const SENSITIVE_STEP_RX = /(?:password|secret|api[_-]?key|token|skyfall-pair|atlas_live_|gho_|sk-proj-)/i;

const DEFAULT_WORKFLOWS = [
  {
    name: "show controls",
    description: "Highlight every interactive control on the active window with #N badges",
    steps: ["show numbers"],
    origin: "builtin",
    runCount: 0,
  },
  {
    name: "split screen",
    description: "Snap the active window to the left half of your screen",
    steps: ["snap left"],
    origin: "builtin",
    runCount: 0,
  },
  {
    name: "browser search",
    description: "Open a new browser tab and search for {{query}}",
    steps: ["open https://www.google.com/search?q={{query}}"],
    origin: "builtin",
    runCount: 0,
  },
  {
    name: "tidy tabs",
    description: "Close duplicate tabs and keep the workspace focused",
    steps: ["close duplicate tabs"],
    origin: "builtin",
    runCount: 0,
  },
  {
    name: "downloads check",
    description: "List the 10 newest files in your Downloads folder (asks confirmation)",
    steps: ["shell Get-ChildItem $env:USERPROFILE\\Downloads | Sort-Object LastWriteTime -Descending | Select-Object -First 10 Name,Length,LastWriteTime"],
    origin: "builtin",
    runCount: 0,
  },
];

function encodeURIComponentIfUrl(template, val) {
  if (/^open\s+https?:\/\//i.test(template)) {
    return encodeURIComponent(val);
  }
  return val;
}

/**
 * Parse named key=value args (including quoted values like `query="hello world" tab=docs`)
 * or fall back cleanly to a plain positional string.
 */
function parseNamedArgs(argInput) {
  if (argInput && typeof argInput === "object" && !Array.isArray(argInput)) {
    const out = {};
    for (const [k, v] of Object.entries(argInput)) {
      if (k) out[String(k).trim()] = String(v ?? "").trim();
    }
    return { named: out, raw: "" };
  }
  const raw = String(argInput || "").trim();
  if (!raw) return { named: {}, raw: "" };

  const named = {};
  const rx = /([a-zA-Z_][a-zA-Z0-9_]*)=("([^"]*)"|'([^']*)'|(\S+))/g;
  let matchCount = 0;
  let m;
  while ((m = rx.exec(raw)) !== null) {
    matchCount++;
    named[m[1]] = (m[3] ?? m[4] ?? m[5] ?? "").trim();
  }
  return { named: matchCount > 0 ? named : {}, raw };
}

function substituteVars(template, argInput) {
  const { named, raw } = parseNamedArgs(argInput);
  return String(template || "").replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, key) => {
    if (Object.prototype.hasOwnProperty.call(named, key)) {
      return encodeURIComponentIfUrl(template, named[key]);
    }
    if (key === "query" || key === "arg" || key === "1") {
      return encodeURIComponentIfUrl(template, raw);
    }
    return raw;
  });
}

function extractVariables(steps = []) {
  const vars = [];
  const seen = new Set();
  for (const s of Array.isArray(steps) ? steps : []) {
    const rx = /\{\{([a-zA-Z0-9_]+)\}\}/g;
    let m;
    while ((m = rx.exec(String(s || ""))) !== null) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        vars.push(m[1]);
      }
    }
  }
  return vars;
}

function applyParameterization(steps, parameterize) {
  if (!parameterize || typeof parameterize !== "object") return [...steps];
  const pairs = Object.entries(parameterize)
    .map(([literal, varName]) => [String(literal || "").trim(), String(varName || "").trim().replace(/[^a-zA-Z0-9_]/g, "")])
    .filter(([lit, v]) => lit.length > 0 && v.length > 0)
    .sort((a, b) => b[0].length - a[0].length);
  if (!pairs.length) return [...steps];
  return steps.map((step) => {
    let out = String(step || "");
    for (const [lit, varName] of pairs) {
      out = out.split(lit).join(`{{${varName}}}`);
    }
    return out;
  });
}

class WorkflowStore {
  constructor(userDataDir) {
    this.filePath = path.join(userDataDir, "skyfall-workflows.json");
    fs.mkdirSync(userDataDir, { recursive: true });
    this.workflows = this._load();
    this.recording = null; // { name, steps: [], startedAt }
    this.recentActions = []; // ring buffer of recent successful zero-token commands for 1-click auto-compilation
  }

  recordRecentAction(stepText, { lane = "L0", ok = true } = {}) {
    if (!ok) return;
    const clean = String(stepText || "").trim();
    if (!clean || /^(?:record|stop recording|save workflow|compile workflow|run |sync )/i.test(clean)) return;
    if (SENSITIVE_STEP_RX.test(clean)) return; // Never record secrets or token values into playbooks
    if (lane === "L4") return; // Only auto-compile deterministic zero-token steps
    this.recentActions.push({ step: clean, lane, at: Date.now() });
    if (this.recentActions.length > 25) this.recentActions.shift();
    if (this.recording) {
      this.recording.steps.push(clean);
    }
  }

  compileRecent({ name, description = "", count = 5, parameterize = null } = {}) {
    const n = Math.max(1, Math.min(25, Number(count) || 5));
    const rawSteps = this.recentActions.slice(-n).map((x) => x.step);
    if (!rawSteps.length) {
      throw new Error("No recent zero-token actions available to compile");
    }
    const steps = applyParameterization(rawSteps, parameterize);
    return this.saveWorkflow({
      name: name || `playbook-${Date.now().toString(36)}`,
      description: description || `Compiled locally from ${steps.length} recent zero-token action(s)`,
      steps,
      origin: "compiled",
    });
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(raw) && raw.length) return raw;
    } catch {}
    return DEFAULT_WORKFLOWS.map((w) => ({ ...w, steps: [...w.steps] }));
  }

  _save() {
    fs.writeFileSync(this.filePath, JSON.stringify(this.workflows, null, 2), { mode: 0o600 });
  }

  list() {
    return this.workflows.map((w) => ({
      ...w,
      steps: [...(w.steps || [])],
      variables: extractVariables(w.steps || []),
      origin: w.origin || "local",
      runCount: Number(w.runCount) || 0,
      avgMs: Number(w.avgMs) || 0,
    }));
  }

  saveWorkflow({ name, description = "", steps = [], origin = "compiled", skillId = null, parameterize = null }) {
    const cleanName = String(name || "").trim().toLowerCase().slice(0, 64);
    const rawSteps = (Array.isArray(steps) ? steps : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 32);
    const cleanSteps = applyParameterization(rawSteps, parameterize);
    if (!cleanName || !cleanSteps.length) {
      throw new Error("Workflow requires a name and at least one step");
    }
    const idx = this.workflows.findIndex((w) => w.name.toLowerCase() === cleanName);
    const prev = idx >= 0 ? this.workflows[idx] : null;
    const variables = extractVariables(cleanSteps);
    const entry = {
      name: cleanName,
      description: String(description || `Compiled ${cleanSteps.length}-step zero-token playbook`).slice(0, 160),
      steps: cleanSteps,
      variables,
      origin: String(origin || "compiled").slice(0, 32),
      ...(skillId ? { skillId: String(skillId).slice(0, 80) } : {}),
      runCount: prev ? Number(prev.runCount) || 0 : 0,
      avgMs: prev ? Number(prev.avgMs) || 0 : 0,
      updatedAt: new Date().toISOString(),
    };
    if (idx >= 0) this.workflows[idx] = entry;
    else this.workflows.push(entry);
    this._save();
    return entry;
  }

  recordRunTiming(name, elapsedMs) {
    const clean = String(name || "").trim().toLowerCase();
    const wf = this.workflows.find((w) => w.name.toLowerCase() === clean);
    if (!wf) return;
    const ms = Math.max(0, Math.round(Number(elapsedMs) || 0));
    const prevAvg = Number(wf.avgMs) || 0;
    const count = Math.max(1, Number(wf.runCount) || 1);
    wf.avgMs = prevAvg ? Math.round((prevAvg * (count - 1) + ms) / count) : ms;
    wf.lastRunAt = new Date().toISOString();
    try { this._save(); } catch {}
  }

  deleteWorkflow(name) {
    const clean = String(name || "").trim().toLowerCase();
    this.workflows = this.workflows.filter((w) => w.name.toLowerCase() !== clean);
    this._save();
    return this.list();
  }

  startRecording(name) {
    const clean = String(name || `playbook-${Date.now().toString(36)}`).trim().toLowerCase().slice(0, 64);
    this.recording = { name: clean, steps: [], startedAt: new Date().toISOString() };
    return this.recording;
  }

  recordStep(stepText) {
    if (!this.recording) return;
    const clean = String(stepText || "").trim();
    if (!clean || /^(?:record|stop recording|save workflow)\b/i.test(clean)) return;
    if (SENSITIVE_STEP_RX.test(clean)) return;
    this.recording.steps.push(clean);
  }

  stopRecording({ parameterize = null, description = "" } = {}) {
    if (!this.recording) return null;
    const rec = this.recording;
    this.recording = null;
    if (!rec.steps.length) return null;
    return this.saveWorkflow({
      name: rec.name,
      description: description || `Recorded ${rec.steps.length}-step zero-token playbook`,
      steps: rec.steps,
      origin: "recorded",
      parameterize,
    });
  }

  exportMarkdown(name) {
    const clean = String(name || "").trim().toLowerCase();
    const wf = this.workflows.find((w) => w.name.toLowerCase() === clean);
    if (!wf) return null;
    const vars = extractVariables(wf.steps || []);
    return [
      `## Playbook: \`${wf.name}\``,
      wf.description ? `${wf.description}` : "",
      `- **Origin:** ${wf.origin || "compiled"}`,
      `- **Token Cost:** 0 LLM tokens (deterministic local replay)`,
      vars.length ? `- **Parameters:** ${vars.map((v) => `\`{{${v}}}\``).join(", ")}` : "",
      "- **Steps:**",
      ...wf.steps.map((s, i) => `  ${i + 1}. \`${s}\``),
    ]
      .filter(Boolean)
      .join("\n");
  }

  match(input) {
    const clean = String(input || "").trim();
    if (!clean) return null;
    const explicitRun = /^run\s+(.+)$/i.exec(clean);
    const rest = explicitRun ? explicitRun[1].trim() : clean;
    const low = rest.toLowerCase();

    // Longest-prefix match against saved workflows (supports both "run <name>" and exact direct invocation)
    const sorted = [...this.workflows].sort((a, b) => b.name.length - a.name.length);
    for (const wf of sorted) {
      const exact = low === wf.name;
      const prefixed = explicitRun && low.startsWith(wf.name + " ");
      if (exact || prefixed) {
        const arg = exact ? "" : rest.slice(wf.name.length).trim();
        wf.runCount = (Number(wf.runCount) || 0) + 1;
        try { this._save(); } catch {}
        return {
          workflow: wf,
          arg,
          resolvedSteps: wf.steps.map((s) => substituteVars(s, arg)),
        };
      }
    }
    return null;
  }
}

module.exports = {
  WorkflowStore,
  substituteVars,
  parseNamedArgs,
  extractVariables,
  applyParameterization,
  DEFAULT_WORKFLOWS,
};
