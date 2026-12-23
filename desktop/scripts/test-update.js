"use strict";

/**
 * End-to-end update test for a throwaway Windows machine (CI only: it installs Skyfall).
 *
 * Installs the version in dist/, builds a newer one, serves it from a local feed, then asks
 * the running app to update itself and checks that the newer version is installed and running.
 */

const { execFileSync, execSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const NEW_VERSION = "99.0.0";
const desktopDir = path.resolve(__dirname, "..");
const dist = path.join(desktopDir, "dist");
const bridgeFile = path.join(os.homedir(), ".freefall", "skyfall-desktop-bridge.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.platform !== "win32" || !process.env.CI) throw new Error("This test installs Skyfall, so it only runs on Windows CI.");

async function waitFor(what, seconds, probe) {
  let last;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(1000)) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (err) {
      last = err;
    }
  }
  throw new Error(`Timed out after ${seconds}s waiting for ${what}. ${last ? last.message : ""}`);
}

async function bridge(route, body) {
  const { port, token } = JSON.parse(fs.readFileSync(bridgeFile, "utf8"));
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return res.json();
}

function findInstall() {
  const roots = [path.join(process.env.LOCALAPPDATA, "Programs"), process.env.ProgramFiles];
  for (const root of roots) {
    for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
      const dir = path.join(root, name);
      if (fs.existsSync(path.join(dir, "Skyfall.exe"))) return dir;
    }
  }
  return null;
}

async function main() {
  const setup = fs.readdirSync(dist).find((f) => /^Skyfall-Setup-.*-x64\.exe$/.test(f));
  console.log(`Installing ${setup}`);
  execFileSync(path.join(dist, setup), ["/S"], { stdio: "inherit" });
  const dir = await waitFor("the install folder", 60, findInstall);

  console.log(`Building ${NEW_VERSION}`);
  execSync(`npm version ${NEW_VERSION} --no-git-tag-version`, { cwd: desktopDir, stdio: "inherit" });
  execSync("npm run dist:win", { cwd: desktopDir, stdio: "inherit" });

  const server = http.createServer((req, res) => {
    const file = path.join(dist, path.basename(decodeURIComponent(new URL(req.url, "http://x").pathname)));
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));

  // Point the installed copy at the local feed. Keep the publisher line, so the signature check runs.
  const feed = path.join(dir, "resources", "app-update.yml");
  const original = fs.readFileSync(feed, "utf8");
  console.log(original);
  if (!/provider: github/.test(original) || !/publisherName/.test(original)) throw new Error("The packaged update feed is wrong.");
  const kept = original.split(/\r?\n/).filter((line) => !/^(provider|owner|repo):/.test(line)).join("\n");
  fs.writeFileSync(feed, `provider: generic\nurl: http://127.0.0.1:${server.address().port}\n${kept}`);

  spawn(path.join(dir, "Skyfall.exe"), [], { detached: true, stdio: "ignore" }).unref();
  const before = await waitFor("Skyfall to start", 90, async () => (await bridge("/v1/status")).appUpdate);
  console.log("Running", before);

  console.log((await bridge("/v1/do", { command: "check for skyfall updates" })).reply);
  const ready = await waitFor("the download", 120, async () => {
    const { appUpdate, resilience } = await bridge("/v1/status");
    if (appUpdate.state === "idle") throw new Error(`Update failed: ${JSON.stringify(resilience)}`);
    return appUpdate.state === "ready" && appUpdate;
  });
  console.log("Ready", ready);

  const install = await bridge("/v1/do", { command: "update skyfall" });
  console.log(install.reply);
  if (!install.ok) throw new Error("Install was refused.");
  const after = await waitFor("the new version to start", 180, async () => {
    const { appUpdate } = await bridge("/v1/status");
    return appUpdate.version === NEW_VERSION && appUpdate;
  });
  console.log("Updated", before.version, "->", after.version);
  server.close();
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
