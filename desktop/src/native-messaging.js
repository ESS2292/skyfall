"use strict";

/**
 * Zero-Config Windows Native Messaging Host Installer for Chrome, Edge, and Brave.
 *
 * Writes `com.skyfall.bridge.json` + a local `.cmd` wrapper under `~/.freefall/native-host/`
 * and registers strictly user-scoped `HKCU` registry keys (zero admin / zero UAC required).
 */

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const HOST_NAME = "com.skyfall.bridge";
const BROWSER_REG_KEYS = {
  chrome: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`,
  edge: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${HOST_NAME}`,
  brave: `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${HOST_NAME}`,
};

function defaultRunReg(args) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ ok: false, error: "win32_only" });
    execFile("reg.exe", args, { windowsHide: true, timeout: 4000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ""), stderr: String(stderr || ""), error: err ? err.message : null });
    });
  });
}

function discoverLocalExtensionIds({ homeDir = os.homedir(), extensionDir = "" } = {}) {
  const found = new Set();
  const normTarget = path.resolve(extensionDir || "").toLowerCase().replace(/[\\/]+$/, "");
  if (!normTarget) return [];
  const prefPaths = [
    path.join(homeDir, "AppData", "Local", "Google", "Chrome", "User Data", "Default", "Secure Preferences"),
    path.join(homeDir, "AppData", "Local", "Google", "Chrome", "User Data", "Default", "Preferences"),
    path.join(homeDir, "AppData", "Local", "Microsoft", "Edge", "User Data", "Default", "Secure Preferences"),
    path.join(homeDir, "AppData", "Local", "BraveSoftware", "Brave-Browser", "User Data", "Default", "Secure Preferences"),
  ];
  for (const p of prefPaths) {
    try {
      if (!fs.existsSync(p)) continue;
      const data = JSON.parse(fs.readFileSync(p, "utf8"));
      const settings = data && data.extensions && data.extensions.settings;
      if (!settings || typeof settings !== "object") continue;
      for (const [extId, info] of Object.entries(settings)) {
        const extPath = info && typeof info.path === "string" ? path.resolve(info.path).toLowerCase().replace(/[\\/]+$/, "") : "";
        if (extPath && extPath === normTarget && /^[a-p]{32}$/i.test(extId)) {
          found.add(extId.toLowerCase());
        }
      }
    } catch {}
  }
  return [...found];
}

function resolveNodeExecutable() {
  const candidates = [
    path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "node.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "nodejs", "node.exe"),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {}
  }
  return "node.exe";
}

class NativeMessagingInstaller {
  constructor({
    hostDir = path.join(os.homedir(), ".freefall", "native-host"),
    hostScriptPath = path.resolve(__dirname, "..", "..", "extension", "native-host.js"),
    nativeHostExePath = null,
    extensionDir = path.resolve(__dirname, "..", "..", "extension"),
    nodePath = resolveNodeExecutable(),
    runReg = defaultRunReg,
  } = {}) {
    this.hostDir = hostDir;
    this.hostScriptPath = hostScriptPath;
    this.nativeHostExePath = nativeHostExePath;
    this.extensionDir = extensionDir;
    this.nodePath = nodePath;
    this.runReg = runReg;
    this.manifestPath = path.join(this.hostDir, `${HOST_NAME}.json`);
    this.launcherPath = path.join(this.hostDir, "skyfall-native-host.cmd");
  }

  async install({ extensionIds = [] } = {}) {
    const discovered = discoverLocalExtensionIds({ extensionDir: this.extensionDir });
    const envIds = String(process.env.SKYFALL_STORE_EXTENSION_ID || "")
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const ids = [...new Set([...(Array.isArray(extensionIds) ? extensionIds : []), ...envIds, ...discovered])]
      .map((id) => String(id || "").trim().toLowerCase())
      .filter((id) => /^[a-p]{32}$/.test(id));

    fs.mkdirSync(this.hostDir, { recursive: true });
    const useNativeExe = Boolean(this.nativeHostExePath && fs.existsSync(this.nativeHostExePath));
    let targetPath = this.launcherPath;
    if (useNativeExe) {
      targetPath = this.nativeHostExePath;
    } else {
      const cmdContent = `@echo off\r\n"${this.nodePath}" "${this.hostScriptPath}"\r\n`;
      fs.writeFileSync(this.launcherPath, cmdContent, { encoding: "utf8" });
    }

    const manifest = {
      name: HOST_NAME,
      description: "Skyfall for Antigravity Zero-Config Browser Bridge",
      path: targetPath,
      type: "stdio",
      allowed_origins: ids.map((id) => `chrome-extension://${id}/`),
    };
    fs.writeFileSync(this.manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });

    const registered = {};
    for (const [browser, key] of Object.entries(BROWSER_REG_KEYS)) {
      const res = await this.runReg(["add", key, "/ve", "/t", "REG_SZ", "/d", this.manifestPath, "/f"]);
      registered[browser] = Boolean(res && res.ok);
    }

    return {
      ok: true,
      hostName: HOST_NAME,
      runtime: useNativeExe ? "native-exe" : "node-cmd",
      manifestPath: this.manifestPath,
      launcherPath: targetPath,
      extensionIds: ids,
      registered,
    };
  }

  status() {
    let manifest = null;
    try {
      if (fs.existsSync(this.manifestPath)) {
        manifest = JSON.parse(fs.readFileSync(this.manifestPath, "utf8"));
      }
    } catch {}
    const hostPath = manifest && typeof manifest.path === "string" ? manifest.path : this.launcherPath;
    return {
      installed: Boolean(manifest && hostPath && fs.existsSync(hostPath)),
      hostName: HOST_NAME,
      runtime: /\.exe$/i.test(hostPath) ? "native-exe" : "node-cmd",
      manifestPath: this.manifestPath,
      allowedOriginsCount: manifest && Array.isArray(manifest.allowed_origins) ? manifest.allowed_origins.length : 0,
    };
  }
}

module.exports = { NativeMessagingInstaller, discoverLocalExtensionIds, HOST_NAME, BROWSER_REG_KEYS };
