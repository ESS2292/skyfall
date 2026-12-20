"use strict";

const ORIGIN = "https://www.youtube.com";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const MAX_BYTES = 6 * 1024 * 1024;

function videoSearchUrl(query) {
  return ORIGIN + "/results?search_query=" + encodeURIComponent(String(query || "").toWellFormed());
}

function unquote(text) {
  return text.trim().replace(/^(["'])(.+)\1$/, "$2").trim();
}

function parseYouTubeIntent(text) {
  const s = String(text || "").trim().replace(/[.?!]+$/, "").replace(/\s+/g, " ");
  const search = /^(?:(?:open|go to|launch) (?:youtube|yt) and (?:search(?: for)?|look (?:up|for)|find)|search (?:on )?(?:youtube|yt)(?: for)?|(?:youtube|yt) search(?: for)?) (.+)$/i.exec(s)
    || /^(?:search(?: for)?|look (?:up|for)|find) (.+) on (?:youtube|yt)$/i.exec(s);
  if (search) {
    const query = unquote(search[1]);
    return query ? { kind: "search", query } : null;
  }

  const play = /^play (.+)$/i.exec(s);
  if (!play) return null;
  const onSite = / on (?:youtube|yt)$/i;
  const subject = play[1].replace(onSite, "");
  const latest = /^(.+?)['’]s (?:latest|newest) (?:(?:youtube|yt) )?video$/i.exec(subject)
    || /^(?:the )?(?:latest|newest) (?:(?:youtube|yt) )?video (?:by|from) (.+)$/i.exec(subject);
  if (latest) {
    const creator = unquote(latest[1]);
    return { kind: "latest", creator, query: creator + " latest video" };
  }
  const by = /^(.+?) (?:(?:youtube|yt) )?video by (.+)$/i.exec(subject);
  if (by) {
    const topic = unquote(by[1]);
    const creator = unquote(by[2]);
    return { kind: "by", topic, creator, query: topic + " " + creator };
  }
  const query = unquote(subject);
  return query && onSite.test(play[1]) ? { kind: "play", query } : null;
}

// Only inspect the result list or selected channel tab. Ads, playlists, sidebars
// and tracking data can all contain unrelated video IDs.
function* results(node) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) yield* results(item);
  } else if (node.channelRenderer || node.videoRenderer || node.gridVideoRenderer || node.lockupViewModel) {
    yield node;
  } else if (node.tabRenderer) {
    if (node.tabRenderer.selected) yield* results(node.tabRenderer.content);
  } else {
    for (const key of ["contents", "twoColumnSearchResultsRenderer", "primaryContents",
      "sectionListRenderer", "itemSectionRenderer", "twoColumnBrowseResultsRenderer",
      "tabs", "richGridRenderer", "richItemRenderer", "content", "gridRenderer", "items"]) {
      if (node[key]) yield* results(node[key]);
    }
  }
}

function label(value) {
  return value?.simpleText || value?.content || value?.runs?.map(run => run.text).join("") || "";
}

function creatorName(text) {
  return text.normalize("NFKC").toLowerCase().replace(/^@/, "").trim();
}

function findChannel(data, creator) {
  const matches = new Set();
  const expected = creatorName(creator);
  if (!expected) return null;
  for (const { channelRenderer: channel, videoRenderer: video } of results(data)) {
    if (channel) {
      const handle = label(channel.subscriberCountText);
      if (creatorName(label(channel.title)) === expected || (handle.startsWith("@") && creatorName(handle) === expected)) {
        matches.add(channel.channelId);
      }
    }
    const author = video?.ownerText?.runs?.[0];
    const id = author?.navigationEndpoint?.browseEndpoint?.browseId;
    if (id && creatorName(author.text) === expected) {
      matches.add(id);
    }
  }
  const [id] = matches;
  return matches.size === 1 && typeof id === "string" && CHANNEL_ID.test(id) ? id : null;
}

function getVideo(item) {
  const video = item.videoRenderer || item.gridVideoRenderer;
  if (video) {
    return {
      id: video.videoId,
      title: label(video.title),
      creator: label(video.ownerText || video.shortBylineText || video.longBylineText),
    };
  }
  const card = item.lockupViewModel;
  if (card?.contentType === "LOCKUP_CONTENT_TYPE_VIDEO") {
    const info = card.metadata?.lockupMetadataViewModel;
    const parts = info?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts;
    return { id: card.contentId, title: label(info?.title), creator: label(parts?.[0]?.text) };
  }
  return null;
}

function titleWords(text) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
}

function findVideo(data, intent) {
  const matches = new Map();
  const topic = titleWords(intent.topic || intent.query);
  const creator = creatorName(intent.creator || "");
  for (const item of results(data)) {
    const video = getVideo(item);
    if (!video) continue;
    const title = titleWords(video.title);
    if (intent.kind === "by") {
      if (!creator || creatorName(video.creator) !== creator) continue;
      if (!topic || !(" " + title + " ").includes(" " + topic + " ")) continue;
    }
    if (typeof video.id !== "string" || !VIDEO_ID.test(video.id)) return null;
    if (intent.kind === "latest") return video.id;
    matches.set(video.id, title);
  }
  if (matches.size <= 1) return matches.keys().next().value;
  const entries = [...matches];
  const exact = entries.filter(([, title]) => title === topic);
  if (exact.length) return exact.length === 1 ? exact[0][0] : null;
  // A broad play request uses search rank unless the first title is ambiguous.
  const [firstId, firstTitle] = entries[0];
  if (intent.kind === "by" || !firstTitle || entries.slice(1).some(([, title]) => title === firstTitle)) return null;
  return firstId;
}

async function readData(response) {
  if (!response.ok || response.redirected || response.status >= 300) throw new Error("No results");
  let html = "";
  if (response.body?.getReader) {
    const decoder = new TextDecoder();
    let size = 0;
    for await (const bytes of response.body) {
      size += bytes.length;
      if (size > MAX_BYTES) throw new Error("Page too large");
      html += decoder.decode(bytes, { stream: true });
    }
    html += decoder.decode();
  } else {
    html = await response.text();
    if (html.length > MAX_BYTES) throw new Error("Page too large");
  }
  const data = /(?:\bytInitialData|window\[['"]ytInitialData['"]\])\s*=\s*(\{[\s\S]*?\})\s*;?\s*(?:<\/script\s*>|$)/i.exec(html);
  return JSON.parse(data ? data[1] : html);
}

async function resolveYouTubeVideo(intent, { fetchImpl = globalThis.fetch, timeoutMs = 4000 } = {}) {
  const fallback = videoSearchUrl(intent?.query);
  if (!intent?.query || !["play", "latest", "by"].includes(intent.kind)) return fallback;

  const controller = new AbortController();
  const options = { method: "GET", credentials: "omit", redirect: "error", signal: controller.signal };
  async function lookup() {
    let data = await readData(await fetchImpl(intent.kind === "latest" ? videoSearchUrl(intent.creator) : fallback, options));
    if (intent.kind === "latest") {
      const channel = findChannel(data, intent.creator);
      if (!channel || controller.signal.aborted) return fallback;
      data = await readData(await fetchImpl(ORIGIN + "/channel/" + channel + "/videos", options));
      const id = data.metadata?.channelMetadataRenderer?.externalId;
      if (id && id !== channel) return fallback;
    }
    const id = findVideo(data, intent);
    return id ? ORIGIN + "/watch?v=" + id : fallback;
  }

  // One deadline covers both pages, including response bodies.
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(fallback);
    }, timeoutMs);
  });
  try {
    return await Promise.race([lookup(), deadline]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parseYouTubeIntent, resolveYouTubeVideo, videoSearchUrl };
