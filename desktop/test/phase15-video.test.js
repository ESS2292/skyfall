"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyCommand } = require("../src/router");
const { KNOWN_SITES } = require("../src/customer-intents");
const { parseYouTubeIntent, resolveYouTubeVideo } = require("../src/youtube-resolver");

const site = KNOWN_SITES.yt;
const first = "_ws-Hpxq2a4";
const second = "abc123XYZ-_";
const channelId = "UC" + "A".repeat(22);
const play = parseYouTubeIntent("play rain & wind on " + site.label);
const latest = parseYouTubeIntent("play River’s latest " + site.label + " video");
const by = parseYouTubeIntent("play rain video by River");
const searchUrl = intent => site.url + "/results?search_query=" + encodeURIComponent(intent.query);
const watchUrl = id => site.url + "/watch?v=" + id;

function page(data) {
  return new Response('<html><script>var ytInitialData = ' + JSON.stringify(data) + ';</script></html>');
}

function video(videoId, title, creator) {
  return { videoRenderer: {
    videoId, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: creator }] },
    navigationEndpoint: { url: "https://untrusted.invalid/watch?v=fake" },
  } };
}

function channel(id, creator = "River") {
  return { channelRenderer: { channelId: id, title: { simpleText: creator } } };
}

test("Playback routes carry the original search fallback. Local media keys and pointing still work.", () => {
  for (const [command, intent] of [
    ["please play rain & wind on " + site.label, play],
    ["play River's latest " + site.label + " video", latest],
    ["play the latest video from River", latest],
    ["play rain video by River on " + site.label, by],
  ]) {
    const route = classifyCommand(command);
    assert.equal(route.kind, "open");
    assert.equal(route.lane, "L0");
    assert.equal(route.forceWeb, true);
    assert.deepEqual(route.videoIntent, intent);
    assert.equal(route.target, searchUrl(intent));
  }
  assert.equal(play.kind, "play");
  assert.equal(latest.creator, "River");
  assert.equal(by.topic, "rain");
  assert.equal(classifyCommand("play music").kind, "media_key");
  assert.equal(classifyCommand("play this video").kind, "cursor_point");
  assert.equal(parseYouTubeIntent("don't play rain on " + site.label), null);
  assert.equal(parseYouTubeIntent("play a song"), null);
});

test("Plain searches never call the resolver's network path", async () => {
  let calls = 0;
  for (const phrase of ["search yt for rain", "open yt and look for rain", "find rain on yt"]) {
    const intent = parseYouTubeIntent(phrase);
    assert.deepEqual(intent, { kind: "search", query: "rain" });
    assert.equal(classifyCommand(phrase).videoIntent, undefined);
    assert.equal(await resolveYouTubeVideo(intent, { fetchImpl: () => { calls++; } }), searchUrl(intent));
  }
  assert.equal(calls, 0);
});

test("Playback makes one anonymous request and ignores ads, sidebars and page links", async () => {
  const requests = [];
  const url = await resolveYouTubeVideo(play, { fetchImpl: async (url, opts) => {
    requests.push({ url, opts });
    return page({ contents: { twoColumnSearchResultsRenderer: {
      secondaryContents: video(second, "Rain & Wind", "River"),
      primaryContents: { sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [
        { adSlotRenderer: { contents: video(second, "Rain & Wind", "Promo") } },
        { playlistRenderer: { videoId: second } },
        video(first, "Rain & Wind", "River"),
        video(second, "Morning rain & wind", "Ocean"),
      ] } }] } },
    } } });
  } });
  assert.equal(url, watchUrl(first));
  assert.equal(requests.length, 1);
  const [{ url: requestUrl, opts }] = requests;
  assert.equal(requestUrl, site.url + "/results?search_query=rain%20%26%20wind");
  assert.equal(opts.method, "GET");
  assert.equal(opts.credentials, "omit");
  assert.equal(opts.redirect, "error");
  assert.equal(opts.headers, undefined);
});

test("Latest loads only a matched channel and selects its first upload", async () => {
  const requests = [];
  const url = await resolveYouTubeVideo(latest, { fetchImpl: async (url, opts) => {
    requests.push({ url, opts });
    if (requests.length === 1) return page({ contents: [
      channel("UC" + "B".repeat(22), "River Songs"), channel(channelId), video(second, "River stories", "Ocean"),
    ] });
    return page({ contents: { twoColumnBrowseResultsRenderer: { tabs: [
      { tabRenderer: { selected: false, content: video(second, "Old upload", "River") } },
      { tabRenderer: { selected: true, content: { richGridRenderer: { contents: [
        { richItemRenderer: { content: { lockupViewModel: { contentId: first, contentType: "LOCKUP_CONTENT_TYPE_VIDEO" } } } },
        { richItemRenderer: { content: video(second, "Second upload", "River") } },
      ] } } } },
    ] } } });
  } });
  assert.equal(url, watchUrl(first));
  assert.deepEqual(requests.map(r => r.url), [
    site.url + "/results?search_query=River",
    site.url + "/channel/" + channelId + "/videos",
  ]);
  assert.equal(requests[1].opts.signal, requests[0].opts.signal);
});

test("Unknown, malformed and ambiguous creators stop at search", async () => {
  for (const contents of [
    [channel(channelId, "River Two")],
    [channel("../../watch?v=abc123XYZ-_")],
    [channel(channelId), channel("UC" + "B".repeat(22))],
  ]) {
    let calls = 0;
    const url = await resolveYouTubeVideo(latest, { fetchImpl: async () => {
      calls++;
      return page({ contents });
    } });
    assert.equal(url, searchUrl(latest));
    assert.equal(calls, 1);
  }
});

test("If a creator is found through an upload, a different channel page is rejected", async () => {
  const creator = video(first, "Some upload", "River");
  creator.videoRenderer.ownerText.runs[0].navigationEndpoint = { browseEndpoint: { browseId: channelId } };
  const calls = [];
  const url = await resolveYouTubeVideo(latest, { fetchImpl: async target => {
    calls.push(target);
    if (calls.length === 1) return page(creator);
    return page({ metadata: { channelMetadataRenderer: { externalId: "UC" + "B".repeat(22) } },
      contents: [video(second, "Wrong channel", "Unknown")] });
  } });
  assert.equal(calls[1], site.url + "/channel/" + channelId + "/videos");
  assert.equal(url, searchUrl(latest));
});

test("Creator and topic must both match. Equally good matches fall back to search.", async () => {
  const matching = video(first, "Rain at night", "RIVER");
  const wrong = [video(second, "Rain", "River Two"), video(second, "Train", "River")];
  for (const [contents, expected] of [
    [[...wrong, matching], watchUrl(first)],
    [wrong, searchUrl(by)],
    [[matching, video(second, "Rain at sea", "River")], searchUrl(by)],
    [[matching, matching], watchUrl(first)],
  ]) {
    assert.equal(await resolveYouTubeVideo(by, { fetchImpl: async () => page({ contents }) }), expected);
  }
});

test("Invalid IDs, redirects, malformed pages and network errors return the normal search URL", async () => {
  for (const fetchImpl of [
    ...["too-short", "abc123XYZ-_A", "abc123X/2-_", "abc123X&2-_", ["abc123XYZ-_"]]
      .map(id => async () => page(video(id, "Rain & Wind", "River"))),
    async () => page({ contents: [video(first, play.query, "River"), video(second, play.query, "Ocean")] }),
    async () => page({ contents: [video(first), video(second)] }),
    async () => ({ ok: true, redirected: true, text: async () => JSON.stringify(video(first)) }),
    async () => new Response(JSON.stringify(video(first)), { status: 302 }),
    async () => new Response('<a href="https://untrusted.invalid/watch?v=abc123XYZ-_">play</a>'),
    async () => new Response('<script>var ytInitialData = {"videoId":"abc123XYZ-_"};</script>'),
    async () => { throw new Error("Offline"); },
  ]) {
    assert.equal(await resolveYouTubeVideo(play, { fetchImpl }), searchUrl(play));
  }
});

test("A stalled request or response body times out even if it ignores cancellation", { timeout: 1500 }, async () => {
  for (const stallBody of [false, true]) {
    let signal;
    const stalled = () => new Promise(() => {});
    const url = await resolveYouTubeVideo(play, { timeoutMs: 10, fetchImpl: async (_url, opts) => {
      signal = opts.signal;
      return stallBody ? { ok: true, text: stalled } : stalled();
    } });
    assert.equal(url, searchUrl(play));
    assert.equal(signal.aborted, true);
  }
});
