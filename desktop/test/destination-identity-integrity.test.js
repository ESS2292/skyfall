"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { captureDestinationBinding, compareDestinationBinding, normalizeDestinationObservation } = require("../src/destination-binding");
const { LocalResultVerifier } = require("../src/safety-engine");

const chrome = {
  appName: "Chrome",
  hwnd: 3,
  pid: 7,
  activeTab: { id: 1, url: "https://example.org/a" },
  focus: { elementId: "A" },
};

test("nested activeTab identity is normalized and compared", () => {
  const bound = captureDestinationBinding(chrome);
  assert.equal(bound.tabId, 1);
  assert.equal(bound.documentId, "https://example.org/a");
  assert.equal(compareDestinationBinding(bound, chrome).ok, true);
  assert.equal(compareDestinationBinding(bound, { ...chrome, activeTab: { id: 2, url: "https://example.org/b" } }).error, "destination_tab_mismatch");
  assert.equal(compareDestinationBinding(bound, { appName: "Chrome", hwnd: 3 }).error, "missing_destination_evidence");
});

test("conflicting nested and top-level identities fail closed", () => {
  const conflict = normalizeDestinationObservation({
    appName: "Chrome",
    hwnd: 3,
    tabId: 1,
    activeTab: { id: 2, url: "https://example.org/a" },
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, "conflicting_tab_identity");
});

test("exact YouTube URLs match and invalid routes or changed playlists do not", () => {
  const verifier = new LocalResultVerifier();
  const check = (target, url) => verifier.verify({ route: { kind: "open", target }, res: { ok: true }, domAfter: { url } }).verified;
  assert.equal(check("https://youtu.be/abc123", "https://youtu.be/abc123"), true);
  assert.equal(check("https://youtu.be/abc123", "https://www.youtube.com/watch?v=abc123"), true);
  assert.equal(check("https://youtu.be/abc123?list=AAA", "https://www.youtube.com/watch?v=abc123&list=BBB"), false);
  assert.equal(check("https://youtu.be/abc123", "https://www.youtube.com/watch/other?v=abc123"), false);
});