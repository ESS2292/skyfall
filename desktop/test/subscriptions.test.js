"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
  detectAllSubscriptions,
  detectGemini,
  findAgyBin,
  formatPlanLabel,
  isSubscriptionSpec,
  launchSubscriptionSignIn,
  probeAgyAuth,
  resolveAutoConnectProvider,
} = require("../src/subscriptions");
const { BrainClient } = require("../src/brain-client");

describe("Skyfall Subscription Discovery & Friendly Labels", () => {
  it("formats technical model specs into customer-friendly labels", () => {
    assert.equal(formatPlanLabel("fake:demo"), "Demo Mode");
    assert.equal(formatPlanLabel("gemini-sub:auto"), "Gemini Plan · Auto");
    assert.equal(formatPlanLabel("agy:gemini-4-hydrogen-low"), "Gemini Plan · Hydrogen");
    assert.equal(formatPlanLabel("agy:gemini-4-carbon-medium"), "Gemini Plan · Carbon");
    assert.equal(formatPlanLabel("agy:gemini-4-neon-medium"), "Gemini Plan · Neon");
    assert.equal(formatPlanLabel("agy:gemini-4-neon-high"), "Gemini Plan · Neon High");
    assert.equal(formatPlanLabel("gemini-sub:gemini-2.5-flash"), "Gemini Plan · Flash");
    assert.equal(formatPlanLabel("gemini-sub:gemini-2.5-pro"), "Gemini Plan · Pro");
    assert.equal(formatPlanLabel("agy:auto"), "Gemini Plan · Auto");
    assert.equal(formatPlanLabel("antigravity:gemini-4-neon-medium"), "Gemini Plan · Neon");
    assert.equal(formatPlanLabel("google-sub:auto"), "Gemini Plan · Auto");
    assert.equal(formatPlanLabel("claude-sub:haiku"), "Claude Plan · Fast");
    assert.equal(formatPlanLabel("claude-sub:sonnet"), "Claude Plan · Balanced");
    assert.equal(formatPlanLabel("claude-sub:opus"), "Claude Plan · Smartest");
    assert.equal(formatPlanLabel("chatgpt:"), "ChatGPT Plan · Auto");
    assert.equal(formatPlanLabel("copilot-sub:auto"), "GitHub Copilot · Auto");
    assert.equal(formatPlanLabel("ollama:gemma4:e2b"), "Private Local · gemma4:e2b");
  });

  it("identifies subscription specs accurately", () => {
    assert.equal(isSubscriptionSpec("gemini-sub:auto"), true);
    assert.equal(isSubscriptionSpec("agy:gemini-4-hydrogen-low"), true);
    assert.equal(isSubscriptionSpec("antigravity:gemini-4-carbon-medium"), true);
    assert.equal(isSubscriptionSpec("google-sub:auto"), true);
    assert.equal(isSubscriptionSpec("claude-sub:haiku"), true);
    assert.equal(isSubscriptionSpec("chatgpt:"), true);
    assert.equal(isSubscriptionSpec("copilot-sub:auto"), true);
    assert.equal(isSubscriptionSpec("openai:gpt-5.4"), false);
    assert.equal(isSubscriptionSpec("fake:demo"), false);
  });

  it("detects installed subscriptions safely and never exposes paths, tokens or emails", async () => {
    const res = await detectAllSubscriptions();
    assert.ok(Array.isArray(res.plans));
    assert.equal(res.plans.length, 5);
    const ids = res.plans.map((p) => p.id);
    assert.deepEqual(ids, ["gemini", "claude", "chatgpt", "copilot", "ollama"]);
    for (const plan of res.plans) {
      assert.equal(typeof plan.installed, "boolean");
      assert.equal(typeof plan.signedIn, "boolean");
      assert.equal(typeof plan.connected, "boolean");
      assert.equal(plan.connected, plan.signedIn);
      assert.ok(Array.isArray(plan.models) && plan.models.length >= 1);
      assert.equal("cliPath" in plan, false);
      const serialized = JSON.stringify(plan);
      assert.equal(/sk-ant-|sk-proj-|gho_|ghu_|ya29\./.test(serialized), false);
      assert.equal(/@gmail\.com/i.test(serialized), false);
    }
  });

  const agyMissing = !findAgyBin() && "needs the Antigravity CLI installed and signed in";
  it("connects Google Gemini via Antigravity CLI", { skip: agyMissing }, async () => {
    assert.ok(findAgyBin().toLowerCase().endsWith("agy.exe"));
    const res = await detectAllSubscriptions();
    const gemini = res.plans.find((p) => p.id === "gemini");
    assert.equal(gemini.installed, true);
    assert.equal(gemini.signedIn, true);
    assert.equal(gemini.connected, true);
    assert.equal(gemini.backend, "agy");
    assert.equal(gemini.vendorPrefix, "agy:");
    assert.equal(gemini.planLabel, "Connected · Antigravity");
    assert.equal(gemini.defaultSpec, "agy:gemini-4-hydrogen-low");
    assert.deepEqual(
      gemini.models.map((m) => m.spec),
      [
        "agy:gemini-4-hydrogen-low",
        "agy:gemini-4-carbon-medium",
        "agy:gemini-4-neon-medium",
        "agy:gemini-4-neon-high",
      ]
    );
  });

  it("detects Antigravity CLI even when gemini CLI is missing, and falls back gracefully when agy is signed out", async () => {
    const agyOnly = await detectGemini({
      findAgyBin: () => "C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe",
      probeAgyAuth: async () => ({ signedIn: true }),
      findGeminiBin: () => null,
      existsSync: () => false,
      homedir: () => "C:\\Users\\test",
    });
    assert.equal(agyOnly.installed, true);
    assert.equal(agyOnly.signedIn, true);
    assert.equal(agyOnly.connected, true);
    assert.equal(agyOnly.backend, "agy");
    assert.equal(agyOnly.planLabel, "Connected · Antigravity");
    assert.equal(agyOnly.defaultSpec, "agy:gemini-4-hydrogen-low");

    const agySignedOutFallback = await detectGemini({
      findAgyBin: () => "C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe",
      probeAgyAuth: async () => ({ signedIn: false }),
      findGeminiBin: () => "C:\\Users\\test\\AppData\\Roaming\\npm\\gemini.cmd",
      existsSync: (p) => String(p).endsWith("oauth_creds.json"),
      homedir: () => "C:\\Users\\test",
    });
    assert.equal(agySignedOutFallback.signedIn, true);
    assert.equal(agySignedOutFallback.connected, true);
    assert.equal(agySignedOutFallback.backend, "gemini");
    assert.equal(agySignedOutFallback.planLabel, "Connected · Google");
    assert.equal(agySignedOutFallback.defaultSpec, "gemini-sub:auto");

    const agySignedOutOnly = await detectGemini({
      findAgyBin: () => "C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe",
      probeAgyAuth: async () => ({ signedIn: false }),
      findGeminiBin: () => null,
      existsSync: () => false,
      homedir: () => "C:\\Users\\test",
    });
    assert.equal(agySignedOutOnly.installed, true);
    assert.equal(agySignedOutOnly.signedIn, false);
    assert.equal(agySignedOutOnly.connected, false);
    assert.equal(agySignedOutOnly.backend, "agy");
    assert.equal(agySignedOutOnly.planLabel, "Sign in · Antigravity");
  });

  it("probes agy login --status cleanly and opens visible sign-in only when signed out", async () => {
    const okProbe = await probeAgyAuth("agy.exe", async (_bin, args) => {
      assert.deepEqual(args, ["login", "--status"]);
      return { ok: true, stdout: "Signed in as user@example.com (Google OAuth).", stderr: "" };
    });
    assert.deepEqual(okProbe, { signedIn: true });

    const failProbe = await probeAgyAuth("agy.exe", async () => ({
      ok: false,
      stdout: "Not signed in.",
      stderr: "",
    }));
    assert.equal(failProbe.signedIn, false);

    const emptyProbe = await probeAgyAuth("agy.exe", async () => ({
      ok: true,
      stdout: "",
      stderr: "",
    }));
    assert.equal(emptyProbe.signedIn, false);

    let spawnedTerminal = false;
    const already = await launchSubscriptionSignIn("gemini", null, {
      findAgyBin: () => "C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe",
      probeAgyAuth: async () => ({ signedIn: true }),
      openVisiblePowerShell: () => {
        spawnedTerminal = true;
      },
    });
    assert.deepEqual(already, {
      ok: true,
      action: "already_signed_in",
      planId: "gemini",
      backend: "agy",
      spec: "agy:gemini-4-hydrogen-low",
    });
    assert.equal(spawnedTerminal, false);

    // When agy is installed but not signed in, launch visible PowerShell running `agy login` with API keys stripped.
    process.env.SKYFALL_DUMMY_API_KEY = "sk-should-not-leak";
    const psCalls = [];
    try {
      const loginRes = await launchSubscriptionSignIn("gemini", null, {
        findAgyBin: () => "C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe",
        probeAgyAuth: async () => ({ signedIn: false }),
        findGeminiBin: () => null,
        openVisiblePowerShell: (title, script, env) => {
          psCalls.push({ title, script, hasSecret: "SKYFALL_DUMMY_API_KEY" in env });
        },
      });
      assert.deepEqual(loginRes, {
        ok: true,
        action: "launched_login",
        planId: "gemini",
        backend: "agy",
      });
      assert.equal(psCalls.length, 1);
      assert.match(psCalls[0].script, /agy\.exe' login/);
      assert.equal(psCalls[0].hasSecret, false);
    } finally {
      delete process.env.SKYFALL_DUMMY_API_KEY;
    }
  });

  it("auto-selects signed-in Google Gemini from default Demo Mode without overriding explicit user choices", () => {
    const subs = {
      plans: [
        { id: "gemini", signedIn: true, connected: true, backend: "agy", defaultSpec: "agy:gemini-4-hydrogen-low" },
      ],
    };
    assert.deepEqual(resolveAutoConnectProvider({ provider: "fake:demo", dismissedWelcomeBanner: false }, subs), {
      provider: "agy:gemini-4-hydrogen-low",
      decider: "local",
      dismissedWelcomeBanner: true,
    });
    assert.equal(resolveAutoConnectProvider({ provider: "claude-sub:haiku", dismissedWelcomeBanner: true }, subs), null);
    assert.equal(resolveAutoConnectProvider({ provider: "fake:demo", dismissedWelcomeBanner: true }, subs), null);
    assert.equal(resolveAutoConnectProvider({ provider: "fake:demo", dismissedWelcomeBanner: false }, { plans: [] }), null);
  });

  it("streams whole-screen frames to agy and gemini-sub brains with zero bad_event or busy errors", async () => {
    const validJpeg = Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
      "base64"
    );
    for (const providerSpec of ["agy:gemini-4-hydrogen-low", "gemini-sub:auto"]) {
      const brain = new BrainClient();
      const errors = [];
      brain.on("msg:error", (e) => errors.push(e));
      try {
        await brain.startBrain({ provider: providerSpec, decider: "local", stt: "off" });
        let info = null;
        for (let attempt = 0; attempt < 15; attempt++) {
          try {
            info = await brain.connectSession({
              displays: [{ id: 4271313306 >>> 0, width_pt: 2560, height_pt: 1440, scale: 1, origin: [0, 0] }],
              mode: "background",
              capture: "screen",
              targetApp: null,
            });
            break;
          } catch (err) {
            if (!err || (err.code !== "ECONNREFUSED" && !/ECONNREFUSED/i.test(String(err.message || ""))) || attempt === 14) {
              throw err;
            }
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        assert.equal(info.provider, providerSpec);
        assert.equal(brain.verified, true);

        brain.sendFrame(validJpeg, { width: 1280, height: 720, display: 4271313306 >>> 0, scale: 1 });
        brain.sendClientState({ held: [], frontmost_app: "Chrome", pointer: { x: 100, y: 100 }, drive_consent: false });
        brain.sendFrame(validJpeg, { width: 1280, height: 720, display: 4271313306 >>> 0, scale: 1 });
        await new Promise((r) => setTimeout(r, 300));
        assert.deepEqual(errors, [], `Expected zero errors for ${providerSpec}`);
      } finally {
        await brain.stop();
      }
    }
  });
});
