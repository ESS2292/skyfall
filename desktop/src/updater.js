"use strict";

/**
 * Automatic updates from this project's GitHub releases.
 *
 * New versions download quietly. They install only when the user asks, or when they quit
 * Skyfall, because the installer closes everything running from the install folder. That
 * includes the Python process that serves Gemini, so an update must never start mid-task.
 *
 * The update library checks each download against the release's checksum, and against the
 * publisher's signature once the installed copy is signed.
 */

const FIRST_CHECK_MS = 60 * 1000;
const INTERVAL_MS = 24 * 60 * 60 * 1000;
const INSTALL_DELAY_MS = 1500; // Lets the reply reach Gemini before Skyfall closes.

class SkyfallUpdater {
  constructor({
    isPackaged,
    version,
    isEnabled,
    isBusy,
    loadFeed = () => require("electron-updater").autoUpdater,
    onChange = () => {},
    onError = () => {},
  }) {
    Object.assign(this, { isPackaged, version, isEnabled, isBusy, loadFeed, onChange, onError });
    this.firstCheckMs = FIRST_CHECK_MS;
    this.intervalMs = INTERVAL_MS;
    this.installDelayMs = INSTALL_DELAY_MS;
    this.state = "idle"; // idle | checking | downloading | ready
    this.newVersion = null;
    this.feed = null;
    this.timer = null;
  }

  status() {
    return { auto: this.isEnabled(), version: this.version, state: this.state, newVersion: this.newVersion };
  }

  start() {
    if (this.isPackaged) this._schedule(this.firstCheckMs);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = null;
  }

  // One timer that fires once a day. Nothing runs in between.
  _schedule(ms) {
    this.stop();
    this.timer = setTimeout(() => {
      this._schedule(this.intervalMs);
      if (this.isEnabled()) this.check();
    }, ms);
    this.timer?.unref?.();
  }

  _set(state, newVersion = this.newVersion) {
    this.state = state;
    this.newVersion = newVersion;
    this.onChange(this.status());
  }

  _open() {
    if (this.feed) return this.feed;
    const feed = this.loadFeed();
    feed.logger = null;
    feed.autoDownload = true;
    feed.autoInstallOnAppQuit = this.isEnabled();
    feed.allowDowngrade = false;
    // The library sends a random per-install ID by default. Skyfall sends no identifiers.
    feed.requestHeaders = { "x-user-staging-id": "none" };
    feed.on("update-available", (info) => this._set("downloading", info.version));
    feed.on("update-downloaded", (info) => this._set("ready", info.version));
    feed.on("error", (err) => {
      this.onError(err);
      if (this.state !== "ready") this._set("idle", null);
    });
    this.feed = feed;
    return feed;
  }

  /** Call after the automatic-updates setting changes. */
  settingChanged() {
    if (this.feed) this.feed.autoInstallOnAppQuit = this.isEnabled();
  }

  async check() {
    if (!this.isPackaged) {
      return { ok: false, reply: "This copy of Skyfall runs from source, so it can't update itself. Use git pull instead." };
    }
    if (this.state === "ready") return this._readyReply();
    if (this.state === "downloading") return this._downloadingReply();
    try {
      const feed = this._open();
      this._set("checking");
      const res = await feed.checkForUpdates();
      // A failed download is reported through the "error" event above.
      res?.downloadPromise?.catch(() => {});
      if (this.state === "ready") return this._readyReply();
      if (this.state === "downloading") return this._downloadingReply();
      this._set("idle", null);
      return { ok: true, reply: `You have the latest version of Skyfall (${this.version}).` };
    } catch {
      if (this.state !== "ready") this._set("idle", null);
      return { ok: false, reply: "Skyfall couldn't check for updates. Check your internet connection and try again." };
    }
  }

  _readyReply() {
    const onQuit = this.isEnabled() ? " now, or it installs when you quit Skyfall" : "";
    return { ok: true, reply: `Skyfall ${this.newVersion} is ready. Say “update skyfall” to install it${onQuit}.` };
  }

  _downloadingReply() {
    return { ok: true, reply: `Skyfall ${this.newVersion} is downloading.` };
  }

  install() {
    if (this.state !== "ready") {
      return { ok: false, reply: "No Skyfall update is ready yet. Say “check for skyfall updates” first." };
    }
    if (this.isBusy()) {
      return { ok: false, reply: "Skyfall is busy with a task. Try the update again when it finishes." };
    }
    setTimeout(() => this.feed.quitAndInstall(true, true), this.installDelayMs);
    return {
      ok: true,
      reply: `Installing Skyfall ${this.newVersion}. Skyfall will restart. If its tools stop responding in Gemini, restart Gemini.`,
    };
  }
}

module.exports = { SkyfallUpdater };
