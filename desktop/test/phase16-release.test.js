"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createConfig } = require("../scripts/builder-config");

const azure = {
  AZURE_TENANT_ID: "tenant",
  AZURE_CLIENT_ID: "client",
  AZURE_CLIENT_SECRET: "example",
  SKYFALL_SIGN_ENDPOINT: "https://eus.codesigning.azure.net",
  SKYFALL_SIGN_ACCOUNT: "account",
  SKYFALL_SIGN_PROFILE: "profile",
  SKYFALL_SIGN_PUBLISHER: "Example Publisher",
};

test("The installer publishes an update feed on this repository's releases", () => {
  const config = createConfig({});
  assert.deepEqual(config.publish, [{ provider: "github", owner: "ESS2292", repo: "skyfall" }]);
  assert.ok(require("../package.json").dependencies["electron-updater"]);
  assert.match(require("../package.json").scripts["dist:win"], /builder-config\.js.*--publish never/);
});

test("With signing set up, an unsigned file fails the build", () => {
  const cloud = createConfig(azure);
  assert.equal(cloud.forceCodeSigning, true);
  assert.deepEqual(cloud.win.azureSignOptions, {
    publisherName: "Example Publisher",
    endpoint: "https://eus.codesigning.azure.net",
    codeSigningAccountName: "account",
    certificateProfileName: "profile",
  });
  const file = createConfig({ CSC_LINK: "cert.pfx" });
  assert.equal(file.forceCodeSigning, true);
  assert.equal(file.win.azureSignOptions, undefined);
});

test("Without signing the build still works, and blank secrets count as not set", () => {
  for (const env of [{}, { CSC_LINK: "", ...Object.fromEntries(Object.keys(azure).map((k) => [k, ""])) }]) {
    const config = createConfig(env);
    assert.equal(config.forceCodeSigning, false);
    assert.equal(config.win.azureSignOptions, undefined);
  }
});

test("Half-finished signing settings stop the build and name what is missing", () => {
  const { SKYFALL_SIGN_PROFILE: _, ...partial } = azure;
  assert.throws(() => createConfig(partial), /SKYFALL_SIGN_PROFILE/);
});

test("Every native helper is signed before it is packed", async (t) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "skyfall-pack-"));
  t.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }));
  const native = path.join(appOutDir, "resources", "native");
  fs.mkdirSync(native, { recursive: true });
  for (const f of ["skyfall-uia.exe", "skyfall-hook.exe", "skyfall-native-host.exe", "notes.txt"]) {
    fs.writeFileSync(path.join(native, f), "");
  }
  const signed = [];
  await createConfig(azure).afterPack({ appOutDir, packager: { signIf: async (f) => signed.push(path.basename(f)) } });
  assert.deepEqual(signed.sort(), ["skyfall-hook.exe", "skyfall-native-host.exe", "skyfall-uia.exe"]);
});
