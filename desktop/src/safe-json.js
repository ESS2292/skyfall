"use strict";

/**
 * Crash-safe JSON files for the user's own data (settings, keys, shortcuts, routines).
 *
 * Saving writes a temporary file, flushes it to disk and swaps it into place, so a crash or
 * power cut leaves either the old file or the new one, never half of one. A backup with the
 * same contents sits next to it. A damaged file is copied aside and the backup is used instead.
 */

const fs = require("node:fs");

const LOCK_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_MS = [10, 20, 40, 80, 160];
const DAMAGED = Symbol("damaged");

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Antivirus and search indexing can hold a file open for a moment on Windows.
function retryLocked(work) {
  for (let i = 0; ; i++) {
    try {
      return work();
    } catch (err) {
      if (!LOCK_CODES.has(err.code) || i >= RETRY_MS.length) throw err;
      sleep(RETRY_MS[i]);
    }
  }
}

function replaceFile(filePath, text, durable) {
  const tmp = `${filePath}.tmp`;
  try {
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeFileSync(fd, text);
      if (durable) fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    retryLocked(() => fs.renameSync(tmp, filePath));
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.durable] false for caches that can be rebuilt: skips the disk flush and backup.
 */
function writeJsonSafe(filePath, value, { durable = true } = {}) {
  const text = JSON.stringify(value, null, 2);
  replaceFile(filePath, text, durable);
  if (!durable) return;
  try {
    // Same contents as the main file, so a removed API key does not live on in the backup.
    replaceFile(`${filePath}.bak`, text, durable);
  } catch {
    // The main file is already saved. An out-of-date backup is worse than none.
    fs.rmSync(`${filePath}.bak`, { force: true });
  }
}

function readValid(filePath, isValid) {
  const text = retryLocked(() => fs.readFileSync(filePath, "utf8"));
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isValid(value) ? value : DAMAGED;
  } catch {
    return DAMAGED;
  }
}

function readJsonSafe(filePath, { isValid, fallback }) {
  let damaged = false;
  try {
    const value = readValid(filePath, isValid);
    if (value !== DAMAGED) return value;
    damaged = true;
  } catch (err) {
    if (err.code === "ENOENT") return fallback(); // First run, or the user deleted it.
  }

  if (damaged) {
    try {
      // A copy, so the damaged file stays in place until the restored one replaces it.
      retryLocked(() => fs.copyFileSync(filePath, `${filePath}.corrupt`));
    } catch {}
  }
  try {
    const value = readValid(`${filePath}.bak`, isValid);
    if (value !== DAMAGED) {
      if (damaged) {
        try {
          replaceFile(filePath, JSON.stringify(value, null, 2), true);
        } catch {}
      }
      return value;
    }
  } catch {}
  return fallback();
}

const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

module.exports = { readJsonSafe, writeJsonSafe, isObject };
