"use strict";

/**
 * Skyfall Instant Folder Cleaner — "clean up my desktop" / "organize my downloads".
 *
 * Sorts loose files in ONE folder (never subfolders) into tidy category folders
 * (Images, Videos, Music, Documents, Installers, Zip Files, Code) using 0 AI tokens.
 * Every run writes an undo journal so "undo cleanup" puts every file back.
 *
 * Safety rules:
 *   - only top-level files are moved; folders are never touched
 *   - shortcuts (.lnk/.url), hidden/system files, desktop.ini are left alone
 *   - files still downloading (.crdownload/.part/...) or changed in the last 60 s are skipped
 *   - nothing is ever deleted or overwritten; name clashes get " (2)", " (3)", ...
 *   - files that are open/locked are skipped and reported
 */

const fs = require("node:fs");
const path = require("node:path");

const CATEGORIES = [
  { folder: "Images", exts: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif", "svg", "tif", "tiff", "ico", "avif", "raw", "cr2", "nef", "psd"] },
  { folder: "Videos", exts: ["mp4", "mov", "avi", "mkv", "webm", "wmv", "m4v", "flv", "3gp", "mpg", "mpeg"] },
  { folder: "Music", exts: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "wma", "aiff", "opus", "mid", "midi"] },
  {
    folder: "Documents",
    exts: ["pdf", "doc", "docx", "txt", "rtf", "odt", "md", "pages", "xls", "xlsx", "csv", "tsv", "ods", "ppt", "pptx", "odp", "key", "numbers", "epub", "mobi", "one", "xps"],
  },
  { folder: "Installers", exts: ["exe", "msi", "msix", "msixbundle", "appx", "appxbundle", "dmg", "pkg", "apk"] },
  { folder: "Zip Files", exts: ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "iso", "cab"] },
  {
    folder: "Code",
    exts: ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "ipynb", "json", "html", "htm", "css", "scss", "java", "c", "h", "cpp", "hpp", "cs", "go", "rs", "rb", "php", "sh", "ps1", "bat", "cmd", "yml", "yaml", "xml", "sql", "toml", "ini", "lua", "swift", "kt"],
  },
];

const EXT_TO_FOLDER = new Map();
for (const cat of CATEGORIES) for (const ext of cat.exts) EXT_TO_FOLDER.set(ext, cat.folder);

const LEAVE_ALONE_EXTS = new Set(["lnk", "url", "website", "appref-ms"]);
const IN_PROGRESS_EXTS = new Set(["crdownload", "part", "partial", "download", "opdownload", "tmp", "temp", "!ut"]);
const LEAVE_ALONE_NAMES = new Set(["desktop.ini", "thumbs.db", ".ds_store", "ntuser.dat"]);
const RECENT_MS = 60 * 1000;
const JOURNAL_FILE = "skyfall-cleanup-undo.json";
const MAX_JOURNAL_RUNS = 10;

function extOf(name) {
  const m = /\.([^.\\/]+)$/.exec(String(name || ""));
  return m ? m[1].toLowerCase() : "";
}

function uniqueTarget(dir, name, taken) {
  const parsed = path.parse(name);
  let candidate = path.join(dir, name);
  let n = 2;
  while (fs.existsSync(candidate) || taken.has(candidate.toLowerCase())) {
    candidate = path.join(dir, `${parsed.name} (${n})${parsed.ext}`);
    n += 1;
    if (n > 999) break;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Build a cleanup plan for one folder without touching anything.
 */
function planCleanup(dir, { now = Date.now(), recentMs = RECENT_MS } = {}) {
  const root = path.resolve(String(dir || ""));
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch (err) {
    return { ok: false, dir: root, error: `Can't open that folder (${err.code || err.message}).`, moves: [], skipped: [], groups: {} };
  }
  const moves = [];
  const skipped = [];
  const groups = {};
  const taken = new Set();

  for (const ent of entries) {
    const name = ent.name;
    if (!ent.isFile()) continue; // folders (incl. our category folders) are never moved
    const low = name.toLowerCase();
    const ext = extOf(name);
    if (name.startsWith(".") || name.startsWith("~$") || LEAVE_ALONE_NAMES.has(low)) {
      skipped.push({ name, reason: "system" });
      continue;
    }
    if (LEAVE_ALONE_EXTS.has(ext)) {
      skipped.push({ name, reason: "shortcut" });
      continue;
    }
    if (IN_PROGRESS_EXTS.has(ext)) {
      skipped.push({ name, reason: "downloading" });
      continue;
    }
    const folder = EXT_TO_FOLDER.get(ext);
    if (!folder) {
      skipped.push({ name, reason: "unknown_type" });
      continue;
    }
    const from = path.join(root, name);
    let st;
    try {
      st = fs.statSync(from);
    } catch {
      skipped.push({ name, reason: "unreadable" });
      continue;
    }
    if (now - st.mtimeMs < recentMs) {
      skipped.push({ name, reason: "just_changed" });
      continue;
    }
    // Hidden/system attribute is not exposed by fs on Windows; names above cover the common cases.
    const destDir = path.join(root, folder);
    if (fs.existsSync(destDir) && !fs.statSync(destDir).isDirectory()) {
      skipped.push({ name, reason: "folder_name_taken" });
      continue;
    }
    const to = uniqueTarget(destDir, name, taken);
    moves.push({ from, to, folder, name });
    groups[folder] = (groups[folder] || 0) + 1;
  }
  return { ok: true, dir: root, moves, skipped, groups };
}

function describeGroups(groups) {
  const parts = Object.entries(groups)
    .sort((a, b) => b[1] - a[1])
    .map(([folder, n]) => `${n} into ${folder}`);
  if (!parts.length) return "";
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function readJournal(journalDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(journalDir, JOURNAL_FILE), "utf8"));
    return Array.isArray(raw && raw.runs) ? raw : { runs: [] };
  } catch {
    return { runs: [] };
  }
}

function writeJournal(journalDir, journal) {
  fs.mkdirSync(journalDir, { recursive: true });
  const trimmed = { runs: journal.runs.slice(-MAX_JOURNAL_RUNS) };
  fs.writeFileSync(path.join(journalDir, JOURNAL_FILE), JSON.stringify(trimmed, null, 2), { mode: 0o600 });
}

/**
 * Carry out a cleanup plan and record an undo journal entry.
 */
function applyCleanup(plan, { journalDir, label = "", now = Date.now() } = {}) {
  if (!plan || !plan.ok) return { ok: false, error: (plan && plan.error) || "No cleanup plan.", moved: 0 };
  if (!journalDir) return { ok: false, error: "journalDir required", moved: 0 };
  const done = [];
  const failed = [];
  const createdDirs = [];
  for (const mv of plan.moves) {
    const destDir = path.dirname(mv.to);
    try {
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
        createdDirs.push(destDir);
      }
      if (fs.existsSync(mv.to)) {
        failed.push({ name: mv.name, reason: "exists" });
        continue;
      }
      fs.renameSync(mv.from, mv.to);
      done.push({ from: mv.from, to: mv.to, folder: mv.folder });
    } catch (err) {
      failed.push({ name: mv.name, reason: err.code === "EBUSY" || err.code === "EPERM" ? "in_use" : err.code || "error" });
    }
  }
  const groups = {};
  for (const d of done) groups[d.folder] = (groups[d.folder] || 0) + 1;
  const runId = `cleanup_${now}`;
  if (done.length) {
    const journal = readJournal(journalDir);
    journal.runs.push({ id: runId, at: now, dir: plan.dir, label, moves: done, createdDirs });
    writeJournal(journalDir, journal);
  }
  const where = label || path.basename(plan.dir);
  const summary = describeGroups(groups);
  const reply = done.length
    ? `Cleaned up your ${where}: moved ${done.length} file${done.length === 1 ? "" : "s"} (${summary}).${failed.length ? ` Skipped ${failed.length} that ${failed.length === 1 ? "was" : "were"} open or locked.` : ""} Say "undo cleanup" to put everything back.`
    : plan.moves.length
      ? `Couldn't move any files in your ${where} — they're open or locked right now.`
      : `Your ${where} is already tidy — nothing to sort.`;
  return { ok: true, runId, moved: done.length, failed, groups, skipped: plan.skipped.length, reply };
}

/**
 * Undo the most recent cleanup (optionally only for a given folder).
 */
function undoLastCleanup({ journalDir, dir = null } = {}) {
  if (!journalDir) return { ok: false, error: "journalDir required" };
  const journal = readJournal(journalDir);
  const want = dir ? path.resolve(dir).toLowerCase() : null;
  let idx = -1;
  for (let i = journal.runs.length - 1; i >= 0; i--) {
    if (!want || String(journal.runs[i].dir || "").toLowerCase() === want) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return { ok: false, error: "nothing_to_undo", reply: "There's no cleanup to undo." };
  const run = journal.runs[idx];
  let restored = 0;
  const failed = [];
  for (const mv of [...run.moves].reverse()) {
    try {
      if (!fs.existsSync(mv.to)) {
        failed.push({ name: path.basename(mv.from), reason: "moved_or_deleted" });
        continue;
      }
      if (fs.existsSync(mv.from)) {
        failed.push({ name: path.basename(mv.from), reason: "name_taken" });
        continue;
      }
      fs.renameSync(mv.to, mv.from);
      restored += 1;
    } catch (err) {
      failed.push({ name: path.basename(mv.from), reason: err.code || "error" });
    }
  }
  for (const d of run.createdDirs || []) {
    try {
      if (fs.readdirSync(d).length === 0) fs.rmdirSync(d);
    } catch {}
  }
  journal.runs.splice(idx, 1);
  writeJournal(journalDir, journal);
  const where = run.label || path.basename(run.dir);
  return {
    ok: restored > 0 || run.moves.length === 0,
    restored,
    failed,
    reply: `Put ${restored} file${restored === 1 ? "" : "s"} back on your ${where}.${failed.length ? ` ${failed.length} couldn't be restored (moved, renamed, or in use).` : ""}`,
  };
}

function previewReply(plan, label = "") {
  if (!plan.ok) return plan.error;
  const where = label || path.basename(plan.dir);
  if (!plan.moves.length) return `Your ${where} is already tidy — nothing to sort.`;
  return `I'd move ${plan.moves.length} file${plan.moves.length === 1 ? "" : "s"} on your ${where}: ${describeGroups(plan.groups)}. Shortcuts and folders stay put. Say "clean up my ${where.toLowerCase()}" to do it.`;
}

module.exports = {
  CATEGORIES,
  JOURNAL_FILE,
  applyCleanup,
  describeGroups,
  planCleanup,
  previewReply,
  undoLastCleanup,
};
