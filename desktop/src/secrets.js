"use strict";

/**
 * Encrypted secret & settings store for Skyfall Desktop.
 * API keys are encrypted at rest via Electron safeStorage (Windows DPAPI) and NEVER
 * written in plaintext. Settings live in userData/skyfall-settings.json.
 */

const fs = require("node:fs");
const path = require("node:path");

const KEY_ENV_MAP = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
};

const DEFAULT_SETTINGS = {
  provider: "fake:demo",
  decider: "local",
  turboDecision: false, // true = quick screen checks use Gemini Decision 2 when a Gemini key exists
  stt: "off",
  mode: "background",
  driveConsent: false,
  confirmations: true,
  speakReplies: false,
  voiceName: "Kore",
  liveMode: false,
  liveProvider: "gemini-live:gemini-4-live",
  captureMode: "screen", // "screen" | "app"
  targetApp: null,
  displayTarget: "auto", // "auto" | display id
  privacyShield: true,
  incognitoShield: true,
  customBlockedApps: [],
  shellLaneEnabled: true,
  smartRouting: true,
  cdpPort: 9222,
  hotkey: "Control+Space",
  dismissedWelcomeBanner: false,
  edgeGlow: true,
  statusPill: true,
  cursorSpeed: "fast", // "fast" | "deliberate"
  tokenMode: "eco", // "eco" | "balanced" | "max" — eco minimizes vision tokens with zero idle capture
};

class SettingsStore {
  constructor(userDataDir, safeStorage) {
    this.dir = userDataDir;
    this.safeStorage = safeStorage;
    this.settingsPath = path.join(userDataDir, "skyfall-settings.json");
    this.secretsPath = path.join(userDataDir, "skyfall-secrets.json");
    fs.mkdirSync(userDataDir, { recursive: true });
    this.settings = this._loadSettings();
    this._encryptedKeys = this._loadSecrets();
  }

  _loadSettings() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.settingsPath, "utf8"));
      const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === "object" ? raw : {}) };
      // Force-migrate legacy settings: Skyfall Desktop is permanently silent with zero mic capture
      // so Antigravity owns 100% of voice responses and never contends with the user's microphone.
      const needsAudioSilenceMigration =
        merged.speakReplies !== false ||
        merged.stt !== "off" ||
        merged.liveMode !== false;
      merged.speakReplies = false;
      merged.stt = "off";
      merged.liveMode = false;
      if (needsAudioSilenceMigration) {
        try {
          fs.writeFileSync(this.settingsPath, JSON.stringify(merged, null, 2), { mode: 0o600 });
        } catch {}
      }
      return merged;
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  _loadSecrets() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.secretsPath, "utf8"));
      return raw && typeof raw === "object" ? raw : {};
    } catch {
      return {};
    }
  }

  getAll() {
    return {
      ...this.settings,
      configuredKeys: this.configuredProviders(),
    };
  }

  update(patch) {
    if (!patch || typeof patch !== "object") return this.getAll();
    const allowed = Object.keys(DEFAULT_SETTINGS);
    for (const k of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) {
        this.settings[k] = patch[k];
      }
    }
    // Enforce zero-TTS / zero-mic-contention invariant: all voice I/O lives in Antigravity.
    this.settings.speakReplies = false;
    this.settings.stt = "off";
    this.settings.liveMode = false;
    fs.writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), { mode: 0o600 });
    return this.getAll();
  }

  setApiKey(provider, rawKey) {
    if (!Object.prototype.hasOwnProperty.call(KEY_ENV_MAP, provider)) {
      throw new Error(`Unsupported key provider: ${provider}`);
    }
    const clean = String(rawKey || "").trim();
    if (!clean) {
      delete this._encryptedKeys[provider];
    } else {
      if (!this.safeStorage || !this.safeStorage.isEncryptionAvailable()) {
        throw new Error("OS credential encryption (DPAPI) is unavailable; refusing plaintext key storage.");
      }
      const enc = this.safeStorage.encryptString(clean);
      this._encryptedKeys[provider] = enc.toString("base64");
    }
    fs.writeFileSync(this.secretsPath, JSON.stringify(this._encryptedKeys, null, 2), { mode: 0o600 });
    return this.configuredProviders();
  }

  configuredProviders() {
    const out = {};
    for (const [provider, envName] of Object.entries(KEY_ENV_MAP)) {
      out[provider] = Boolean(this._encryptedKeys[provider] || process.env[envName]);
    }
    return out;
  }

  /**
   * Build the minimal environment variables for the spawned brain process ONLY.
   * Never exposed to renderer processes or non-brain child apps.
   */
  buildBrainKeyEnv() {
    const env = {};
    for (const [provider, envName] of Object.entries(KEY_ENV_MAP)) {
      if (this._encryptedKeys[provider] && this.safeStorage && this.safeStorage.isEncryptionAvailable()) {
        try {
          const buf = Buffer.from(this._encryptedKeys[provider], "base64");
          const plain = this.safeStorage.decryptString(buf);
          if (plain) env[envName] = plain;
        } catch {}
      } else if (process.env[envName]) {
        env[envName] = process.env[envName];
      }
    }
    return env;
  }
}

module.exports = { SettingsStore, KEY_ENV_MAP, DEFAULT_SETTINGS };
