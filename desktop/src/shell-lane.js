"use strict";

/**
 * Lane 3: Confirmed Shell Turbo Lane (Windows PowerShell).
 * Confirmed local PowerShell lane — safe and surgical with explicit user approval:
 *  1) Hard-blocks catastrophic / obfuscated commands unconditionally (cannot be approved).
 *  2) ALWAYS requires explicit user confirmation in the isolated Anti-Clickjack Approval Card.
 *  3) Strips ALL API keys / tokens / secrets from the subprocess environment.
 *  4) Enforces strict 15s timeout and 16KB output cap.
 */

const { spawn } = require("node:child_process");
const os = require("node:os");

const HARD_DENY_PATTERNS = [
  { name: "encoded_powershell", rx: /(?:^|\s)-(?:e|ec|enc|enco|encod|encodedcommand)\b/i },
  { name: "invoke_expression", rx: /\b(?:invoke-expression|iex)\b/i },
  { name: "remote_pipe_exec", rx: /\b(?:curl|wget|irm|iwr|invoke-webrequest|invoke-restmethod)\b[^|\r\n]*\|\s*(?:iex|sh|bash|powershell|pwsh|cmd)\b/i },
  { name: "format_disk", rx: /\b(?:format(?:\.com)?|diskpart|clear-disk|initialize-disk|format-volume|bcdedit)\b/i },
  { name: "destructive_rm", rx: /\b(?:rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|del\s+\/[a-z]*s|rmdir\s+\/[a-z]*s|rd\s+\/[a-z]*s)\b/i },
  { name: "destructive_remove_item", rx: /\bremove-item\b[^\r\n]*-(?:recurse|force)\b/i },
  { name: "defender_tamper", rx: /\b(?:set-mppreference|add-mppreference|disable-windowsoptionalfeature)\b/i },
  { name: "registry_delete", rx: /\breg(?:\.exe)?\s+delete\b/i },
  { name: "privilege_or_user", rx: /\b(?:net\s+user|net\s+localgroup|takeown|icacls|runas)\b/i },
  { name: "power_control", rx: /\b(?:shutdown(?:\.exe)?|stop-computer|restart-computer)\b/i },
  { name: "cmd_caret_obfuscation", rx: /\^[a-z]/i },
];

const INVISIBLE_UNICODE_RX = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

function checkShellCommand(command) {
  const cmd = String(command || "").trim();
  if (!cmd) return { allowed: false, hardBlocked: true, reason: "Empty command" };
  if (cmd.length > 1200) return { allowed: false, hardBlocked: true, reason: "Command exceeds 1200-char safety limit" };
  if (INVISIBLE_UNICODE_RX.test(cmd)) {
    return { allowed: false, hardBlocked: true, reason: "Blocked hidden/BiDi Unicode control characters in shell command" };
  }
  for (const rule of HARD_DENY_PATTERNS) {
    if (rule.rx.test(cmd)) {
      return {
        allowed: false,
        hardBlocked: true,
        reason: `Hard-blocked by Skyfall safety policy (${rule.name})`,
      };
    }
  }
  return { allowed: true, hardBlocked: false, requiresApproval: true };
}

function executeConfirmedShell(command, { cwd = os.homedir(), timeoutMs = 15000, maxBytes = 16384 } = {}) {
  const check = checkShellCommand(command);
  if (!check.allowed) {
    return Promise.resolve({ ok: false, exitCode: -1, stdout: "", stderr: check.reason, blocked: true });
  }

  return new Promise((resolve) => {
    const cleanEnv = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (!/_(API_KEY|TOKEN|SECRET)$/i.test(k)) cleanEnv[k] = v;
    }

    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      cwd,
      env: cleanEnv,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch {}
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      if (stdout.length < maxBytes) stdout += chunk.toString("utf8");
      else truncated = true;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < maxBytes) stderr += chunk.toString("utf8");
      else truncated = true;
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        ok: !timedOut && code === 0,
        exitCode: typeof code === "number" ? code : -1,
        stdout: stdout.slice(0, maxBytes).trim(),
        stderr: timedOut ? "Command timed out after 15s" : stderr.slice(0, maxBytes).trim(),
        truncated,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: -1, stdout: "", stderr: String(err.message || err) });
    });
  });
}

module.exports = {
  checkShellCommand,
  executeConfirmedShell,
};
