"use strict";

/**
 * Installer settings: the "build" section of package.json, plus update feed and code signing.
 *
 * Signing turns on when its settings are present (see docs/code-signing.md):
 *   - cloud signing: every variable in CLOUD below
 *   - a certificate file: CSC_LINK and CSC_KEY_PASSWORD
 * Once signing is on, any file that cannot be signed fails the build.
 */

const fs = require("node:fs");
const path = require("node:path");
const { build } = require("../package.json");

const CLOUD = [
  "AZURE_TENANT_ID",
  "AZURE_CLIENT_ID",
  "AZURE_CLIENT_SECRET",
  "SKYFALL_SIGN_ENDPOINT",
  "SKYFALL_SIGN_ACCOUNT",
  "SKYFALL_SIGN_PROFILE",
  "SKYFALL_SIGN_PUBLISHER",
];

// The builder signs Skyfall.exe and the installer itself, but not our helpers in resources/native.
async function signNativeHelpers({ appOutDir, packager }) {
  const dir = path.join(appOutDir, "resources", "native");
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".exe"))) {
    await packager.signIf(path.join(dir, file));
  }
}

function createConfig(env = process.env) {
  const missing = CLOUD.filter((name) => !env[name]);
  const cloud = missing.length === 0;
  if (!cloud && missing.length < CLOUD.length) {
    throw new Error(`Code signing is only partly set up. Missing: ${missing.join(", ")}`);
  }
  const win = { ...build.win };
  if (cloud) {
    win.azureSignOptions = {
      publisherName: env.SKYFALL_SIGN_PUBLISHER,
      endpoint: env.SKYFALL_SIGN_ENDPOINT,
      codeSigningAccountName: env.SKYFALL_SIGN_ACCOUNT,
      certificateProfileName: env.SKYFALL_SIGN_PROFILE,
    };
  }
  return {
    ...build,
    win,
    forceCodeSigning: cloud || Boolean(env.CSC_LINK),
    afterPack: signNativeHelpers,
    publish: [{ provider: "github", owner: "ESS2292", repo: "skyfall" }],
  };
}

module.exports = () => createConfig();
module.exports.createConfig = createConfig;
