"use strict";

/**
 * Customer Intent, Spoken Phrase Normalizer, Popular Site Directory,
 * Natural Search Classifier, and Installed Windows App / Start Menu Resolver.
 *
 * Ensures everyday human commands ("please open YouTube", "go to Gmail",
 * "open YouTube and search for lofi", "launch Discord", "close Chrome")
 * resolve deterministically in <5 ms at 0 LLM tokens.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseYouTubeIntent, videoSearchUrl } = require("./youtube-resolver");

const LEADING_POLITE_PATTERNS = [
  /^(?:hey\s+skyfall|ok(?:ay)?\s+skyfall|yo\s+skyfall|hi\s+skyfall|skyfall)[,:\s]+/i,
  /^(?:please|pls|plz)[,:\s]+/i,
  /^(?:can|could|would|will)\s+you(?:\s+please)?\s+/i,
  /^(?:i\s+(?:want|need|'d\s+like|would\s+like)\s+(?:you\s+)?to)\s+/i,
  /^(?:go\s+ahead\s+and|just)\s+/i,
];

const NON_DOMAIN_FILE_EXT_RX =
  /\.(?:exe|lnk|appref-ms|bat|cmd|ps1|msi|js|mjs|cjs|ts|tsx|jsx|py|pyw|rb|rs|go|java|kt|cs|cpp|cc|c|h|hpp|json|jsonl|md|markdown|txt|log|yml|yaml|toml|ini|cfg|conf|env|lock|sql|sh|bash|zsh|vue|svelte|astro|css|scss|less|xml|csv|pdf|doc|docx|xls|xlsx|ppt|pptx|zip|tar|gz|7z|rar|png|jpg|jpeg|gif|webp|svg|ico|mp3|wav|mp4|mov)$/i;

function isLikelyDomainTarget(s) {
  const clean = String(s || "").trim();
  if (!clean || /[\\]/.test(clean)) return false;
  const hostPart = clean.split("/")[0].split(":")[0];
  if (!hostPart || !/^(?:[a-z0-9-]+\.)+[a-z]{2,12}$/i.test(hostPart)) return false;
  if (NON_DOMAIN_FILE_EXT_RX.test(hostPart)) return false;
  return true;
}
const TRAILING_POLITE_RX = /\s+(?:please|pls|plz)$/i;
const TARGET_FILLER_SUFFIX_RX = /\s+(?:for\s+me|right\s+now|right\s+away|immediately|real\s+quick|quickly|please|pls)$/i;

/**
 * Strip natural conversational filler ("Hey Skyfall, can you please ... for me?")
 * while preserving exact shell commands (`!...`, `shell ...`) and quoted `type "..."` payloads.
 */
function normalizeCustomerSpeech(rawInput) {
  let s = String(rawInput || "").trim();
  if (!s) return "";

  // Never alter explicit shell commands.
  if (/^!/.test(s) || /^(?:shell|ps|powershell|run\s+command)\s+/i.test(s)) {
    return s;
  }

  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (const rx of LEADING_POLITE_PATTERNS) {
      if (rx.test(s)) {
        const next = s.replace(rx, "").trim();
        if (next && next !== s) {
          s = next;
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // Never strip trailing words or punctuation from `type ...` commands.
  if (/^type\s+/i.test(s)) {
    return s;
  }

  // Strip trailing sentence punctuation (unless it ends with a quote or looks like a URL query/path).
  if (!/["']$/.test(s) && !/^https?:\/\//i.test(s)) {
    s = s.replace(/[.?!]+$/, "").trim();
  }

  if (!/["']$/.test(s)) {
    s = s.replace(TRAILING_POLITE_RX, "").trim();
  }

  return s;
}

function cleanTargetPhrase(rawTarget) {
  let t = String(rawTarget || "").trim();
  if (!t) return "";
  t = t.replace(/^["']|["']$/g, "").trim();
  t = t.replace(/[.?!]+$/, "").trim();
  for (let i = 0; i < 2; i++) {
    const next = t.replace(TARGET_FILLER_SUFFIX_RX, "").trim();
    if (next && next !== t) t = next;
  }
  return t;
}

/**
 * Popular websites customers refer to by plain spoken name.
 * `preferDesktopApp: true` means if the user has the native Windows app installed
 * and says "open <name>" (not "go to <name>" / "open <name> in chrome"),
 * Skyfall opens or focuses the installed desktop app first and falls back to the web URL if not installed.
 */
const KNOWN_SITES = {
  // Video, Audio & Streaming
  youtube: { url: "https://www.youtube.com", label: "YouTube" },
  "yt": { url: "https://www.youtube.com", label: "YouTube" },
  "youtube music": { url: "https://music.youtube.com", label: "YouTube Music" },
  "yt music": { url: "https://music.youtube.com", label: "YouTube Music" },
  "youtube studio": { url: "https://studio.youtube.com", label: "YouTube Studio" },
  "youtube tv": { url: "https://tv.youtube.com", label: "YouTube TV" },
  netflix: { url: "https://www.netflix.com", label: "Netflix" },
  twitch: { url: "https://www.twitch.tv", label: "Twitch" },
  hulu: { url: "https://www.hulu.com", label: "Hulu" },
  "disney plus": { url: "https://www.disneyplus.com", label: "Disney+" },
  "disney+": { url: "https://www.disneyplus.com", label: "Disney+" },
  max: { url: "https://play.max.com", label: "Max" },
  "hbo max": { url: "https://play.max.com", label: "Max" },
  "prime video": { url: "https://www.amazon.com/gp/video/storefront", label: "Prime Video" },
  soundcloud: { url: "https://soundcloud.com", label: "SoundCloud" },
  "apple music": { url: "https://music.apple.com", label: "Apple Music" },
  spotify: { url: "https://open.spotify.com", label: "Spotify", preferDesktopApp: true },

  // Google Workspace & Search
  google: { url: "https://www.google.com", label: "Google" },
  gmail: { url: "https://mail.google.com", label: "Gmail" },
  "google mail": { url: "https://mail.google.com", label: "Gmail" },
  "google calendar": { url: "https://calendar.google.com", label: "Google Calendar" },
  gcal: { url: "https://calendar.google.com", label: "Google Calendar" },
  calendar: { url: "https://calendar.google.com", label: "Google Calendar" },
  "google drive": { url: "https://drive.google.com", label: "Google Drive" },
  gdrive: { url: "https://drive.google.com", label: "Google Drive" },
  "google docs": { url: "https://docs.google.com", label: "Google Docs" },
  gdocs: { url: "https://docs.google.com", label: "Google Docs" },
  "google sheets": { url: "https://sheets.google.com", label: "Google Sheets" },
  gsheets: { url: "https://sheets.google.com", label: "Google Sheets" },
  "google slides": { url: "https://slides.google.com", label: "Google Slides" },
  gslides: { url: "https://slides.google.com", label: "Google Slides" },
  "google maps": { url: "https://maps.google.com", label: "Google Maps" },
  maps: { url: "https://maps.google.com", label: "Google Maps" },
  "google photos": { url: "https://photos.google.com", label: "Google Photos" },
  "google meet": { url: "https://meet.google.com", label: "Google Meet" },
  gmeet: { url: "https://meet.google.com", label: "Google Meet" },
  "google translate": { url: "https://translate.google.com", label: "Google Translate" },
  translate: { url: "https://translate.google.com", label: "Google Translate" },
  "google news": { url: "https://news.google.com", label: "Google News" },
  gemini: { url: "https://gemini.google.com", label: "Gemini" },
  "google ai studio": { url: "https://aistudio.google.com", label: "Google AI Studio" },
  "ai studio": { url: "https://aistudio.google.com", label: "Google AI Studio" },

  // AI & Developer Platforms
  chatgpt: { url: "https://chatgpt.com", label: "ChatGPT", preferDesktopApp: true },
  "chat gpt": { url: "https://chatgpt.com", label: "ChatGPT", preferDesktopApp: true },
  claude: { url: "https://claude.ai", label: "Claude", preferDesktopApp: true },
  perplexity: { url: "https://www.perplexity.ai", label: "Perplexity" },
  grok: { url: "https://grok.com", label: "Grok" },
  github: { url: "https://github.com", label: "GitHub" },
  gitlab: { url: "https://gitlab.com", label: "GitLab" },
  huggingface: { url: "https://huggingface.co", label: "Hugging Face" },
  "hugging face": { url: "https://huggingface.co", label: "Hugging Face" },
  stackoverflow: { url: "https://stackoverflow.com", label: "Stack Overflow" },
  "stack overflow": { url: "https://stackoverflow.com", label: "Stack Overflow" },
  "hacker news": { url: "https://news.ycombinator.com", label: "Hacker News" },
  npmjs: { url: "https://www.npmjs.com", label: "npm" },
  vercel: { url: "https://vercel.com", label: "Vercel" },
  cloudflare: { url: "https://dash.cloudflare.com", label: "Cloudflare" },
  supabase: { url: "https://supabase.com", label: "Supabase" },
  firebase: { url: "https://console.firebase.google.com", label: "Firebase" },
  aws: { url: "https://console.aws.amazon.com", label: "AWS Console" },
  azure: { url: "https://portal.azure.com", label: "Azure Portal" },
  "google cloud": { url: "https://console.cloud.google.com", label: "Google Cloud" },
  gcp: { url: "https://console.cloud.google.com", label: "Google Cloud" },
  codepen: { url: "https://codepen.io", label: "CodePen" },
  replit: { url: "https://replit.com", label: "Replit" },

  // Productivity, Design & Collaboration
  notion: { url: "https://www.notion.so", label: "Notion", preferDesktopApp: true },
  linear: { url: "https://linear.app", label: "Linear", preferDesktopApp: true },
  figma: { url: "https://www.figma.com", label: "Figma", preferDesktopApp: true },
  canva: { url: "https://www.canva.com", label: "Canva", preferDesktopApp: true },
  trello: { url: "https://trello.com", label: "Trello" },
  asana: { url: "https://app.asana.com", label: "Asana" },
  jira: { url: "https://www.atlassian.com/software/jira", label: "Jira" },
  airtable: { url: "https://airtable.com", label: "Airtable" },
  dropbox: { url: "https://www.dropbox.com", label: "Dropbox" },
  miro: { url: "https://miro.com", label: "Miro" },
  excalidraw: { url: "https://excalidraw.com", label: "Excalidraw" },

  // Social & Messaging
  x: { url: "https://x.com", label: "X" },
  twitter: { url: "https://x.com", label: "X" },
  instagram: { url: "https://www.instagram.com", label: "Instagram" },
  reddit: { url: "https://www.reddit.com", label: "Reddit" },
  linkedin: { url: "https://www.linkedin.com", label: "LinkedIn" },
  facebook: { url: "https://www.facebook.com", label: "Facebook" },
  tiktok: { url: "https://www.tiktok.com", label: "TikTok" },
  threads: { url: "https://www.threads.net", label: "Threads" },
  bluesky: { url: "https://bsky.app", label: "Bluesky" },
  pinterest: { url: "https://www.pinterest.com", label: "Pinterest" },
  whatsapp: { url: "https://web.whatsapp.com", label: "WhatsApp", preferDesktopApp: true },
  telegram: { url: "https://web.telegram.org", label: "Telegram", preferDesktopApp: true },
  discord: { url: "https://discord.com/app", label: "Discord", preferDesktopApp: true },
  slack: { url: "https://app.slack.com/client", label: "Slack", preferDesktopApp: true },
  messenger: { url: "https://www.messenger.com", label: "Messenger" },

  // Shopping, News, Reference & Utilities
  amazon: { url: "https://www.amazon.com", label: "Amazon" },
  ebay: { url: "https://www.ebay.com", label: "eBay" },
  walmart: { url: "https://www.walmart.com", label: "Walmart" },
  target: { url: "https://www.target.com", label: "Target" },
  "best buy": { url: "https://www.bestbuy.com", label: "Best Buy" },
  bestbuy: { url: "https://www.bestbuy.com", label: "Best Buy" },
  wikipedia: { url: "https://www.wikipedia.org", label: "Wikipedia" },
  wiki: { url: "https://www.wikipedia.org", label: "Wikipedia" },
  espn: { url: "https://www.espn.com", label: "ESPN" },
  nytimes: { url: "https://www.nytimes.com", label: "New York Times" },
  "new york times": { url: "https://www.nytimes.com", label: "New York Times" },
  wsj: { url: "https://www.wsj.com", label: "Wall Street Journal" },
  bbc: { url: "https://www.bbc.com", label: "BBC" },
  cnn: { url: "https://www.cnn.com", label: "CNN" },
  yahoo: { url: "https://www.yahoo.com", label: "Yahoo" },
  bing: { url: "https://www.bing.com", label: "Bing" },
  duckduckgo: { url: "https://duckduckgo.com", label: "DuckDuckGo" },
  weather: { url: "https://www.google.com/search?q=weather", label: "Weather" },
  "speed test": { url: "https://fast.com", label: "Fast.com Speed Test" },
  speedtest: { url: "https://fast.com", label: "Fast.com Speed Test" },
};

const SEARCH_ENGINES = {
  youtube: {
    label: "YouTube",
    buildUrl: videoSearchUrl,
  },
  google: {
    label: "Google",
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  github: {
    label: "GitHub",
    buildUrl: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  },
  reddit: {
    label: "Reddit",
    buildUrl: (q) => `https://www.reddit.com/search/?q=${encodeURIComponent(q)}`,
  },
  amazon: {
    label: "Amazon",
    buildUrl: (q) => `https://www.amazon.com/s?k=${encodeURIComponent(q)}`,
  },
  wikipedia: {
    label: "Wikipedia",
    buildUrl: (q) => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`,
  },
  bing: {
    label: "Bing",
    buildUrl: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  duckduckgo: {
    label: "DuckDuckGo",
    buildUrl: (q) => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`,
  },
  maps: {
    label: "Google Maps",
    buildUrl: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  },
  "google maps": {
    label: "Google Maps",
    buildUrl: (q) => `https://www.google.com/maps/search/${encodeURIComponent(q)}`,
  },
  x: {
    label: "X",
    buildUrl: (q) => `https://x.com/search?q=${encodeURIComponent(q)}`,
  },
  twitter: {
    label: "X",
    buildUrl: (q) => `https://x.com/search?q=${encodeURIComponent(q)}`,
  },
};

const GOOGLE_PRODUCT_WORDS = new Set([
  "chrome", "docs", "drive", "sheets", "slides", "maps", "calendar",
  "mail", "meet", "photos", "translate", "news", "cloud", "ai",
]);

/**
 * Classify natural web / YouTube / site search commands in 0 tokens.
 * Examples:
 *  - "search YouTube for lofi hip hop"
 *  - "open YouTube and look for two rival AIs"
 *  - "look up Windows 11 shortcuts on Google"
 *  - "google flights to tokyo"
 */
function classifySearchIntent(normalizedText) {
  const s = String(normalizedText || "").trim();
  if (!s) return null;

  const video = parseYouTubeIntent(s);
  if (video) {
    const { query } = video;
    const engine = SEARCH_ENGINES.youtube;
    return {
      url: engine.buildUrl(query), label: `${engine.label} search for "${query}"`, query, site: engine.label,
      ...(video.kind === "search" ? {} : { videoIntent: video }),
    };
  }

  // 1) Compound: "open <site> and search/look for/find <query>"
  const compound = /^(?:open|go\s+to|launch)\s+(youtube|google|github|reddit|amazon|wikipedia|bing|duckduckgo|google\s+maps|maps|x|twitter)\s+and\s+(?:search(?:\s+for)?|look\s+(?:up|for)|find)\s+(.+)$/i.exec(s);
  if (compound) {
    const engine = SEARCH_ENGINES[compound[1].toLowerCase().replace(/\s+/g, " ")];
    const query = compound[2].trim().replace(/^["']|["']$/g, "");
    if (engine && query) {
      return { url: engine.buildUrl(query), label: `${engine.label} search for "${query}"`, query, site: engine.label };
    }
  }

  // 2) "search [on] <site> for <query>" or "<site> search [for] <query>"
  const siteSearchFor = /^(?:search(?:\s+on)?\s+(youtube|google|github|reddit|amazon|wikipedia|bing|duckduckgo|google\s+maps|maps|x|twitter)\s+(?:for\s+)?|(youtube|google|github|reddit|amazon|wikipedia)\s+search(?:\s+for)?\s+)(.+)$/i.exec(s);
  if (siteSearchFor) {
    const siteKey = (siteSearchFor[1] || siteSearchFor[2] || "").toLowerCase().replace(/\s+/g, " ");
    const engine = SEARCH_ENGINES[siteKey];
    const query = (siteSearchFor[3] || "").trim().replace(/^["']|["']$/g, "");
    if (engine && query) {
      return { url: engine.buildUrl(query), label: `${engine.label} search for "${query}"`, query, site: engine.label };
    }
  }

  // 3) "search/look up/look for/find <query> on <site>"
  const onSite = /^(?:search(?:\s+for)?|look\s+up|look\s+for|find)\s+(.+?)\s+on\s+(youtube|google|github|reddit|amazon|wikipedia|bing|duckduckgo|google\s+maps|maps|x|twitter)$/i.exec(s);
  if (onSite) {
    const query = onSite[1].trim().replace(/^["']|["']$/g, "");
    const engine = SEARCH_ENGINES[onSite[2].toLowerCase().replace(/\s+/g, " ")];
    if (engine && query) {
      return { url: engine.buildUrl(query), label: `${engine.label} search for "${query}"`, query, site: engine.label };
    }
  }

  // 4) "search [the web / online] for <query>"
  const webSearch = /^(?:search(?:\s+the\s+web|\s+online)?\s+for|look\s+up)\s+(.+?)(?:\s+online|\s+on\s+the\s+web)?$/i.exec(s);
  if (webSearch) {
    const query = webSearch[1].trim().replace(/^["']|["']$/g, "");
    if (query && !/^(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$/i.test(query)) {
      return {
        url: SEARCH_ENGINES.google.buildUrl(query),
        label: `Google search for "${query}"`,
        query,
        site: "Google",
      };
    }
  }

  // 5) "google <query>" (excluding "google chrome", "google docs", etc.)
  const googleVerb = /^google\s+(.+)$/i.exec(s);
  if (googleVerb) {
    const query = googleVerb[1].trim().replace(/^["']|["']$/g, "");
    const firstWord = query.split(/\s+/)[0].toLowerCase();
    if (query && !GOOGLE_PRODUCT_WORDS.has(firstWord)) {
      return {
        url: SEARCH_ENGINES.google.buildUrl(query),
        label: `Google search for "${query}"`,
        query,
        site: "Google",
      };
    }
  }

  return null;
}

/**
 * Built-in Windows apps & system settings pages with their expected process names for post-launch verification.
 */
const BUILTIN_WIN_APPS = {
  notepad: { cmd: ["notepad.exe"], label: "Notepad", processHints: ["notepad"] },
  calculator: { cmd: ["calc.exe"], label: "Calculator", processHints: ["calculatorapp", "calc", "applicationframehost"] },
  calc: { cmd: ["calc.exe"], label: "Calculator", processHints: ["calculatorapp", "calc", "applicationframehost"] },
  explorer: { cmd: ["explorer.exe"], label: "File Explorer", processHints: ["explorer"] },
  "file explorer": { cmd: ["explorer.exe"], label: "File Explorer", processHints: ["explorer"] },
  files: { cmd: ["explorer.exe"], label: "File Explorer", processHints: ["explorer"] },
  "this pc": { cmd: ["explorer.exe"], label: "File Explorer", processHints: ["explorer"] },
  "my computer": { cmd: ["explorer.exe"], label: "File Explorer", processHints: ["explorer"] },
  chrome: { cmd: ["cmd.exe", "/c", "start", "", "chrome"], label: "Google Chrome", processHints: ["chrome"] },
  "google chrome": { cmd: ["cmd.exe", "/c", "start", "", "chrome"], label: "Google Chrome", processHints: ["chrome"] },
  edge: { cmd: ["cmd.exe", "/c", "start", "", "msedge"], label: "Microsoft Edge", processHints: ["msedge"] },
  msedge: { cmd: ["cmd.exe", "/c", "start", "", "msedge"], label: "Microsoft Edge", processHints: ["msedge"] },
  "microsoft edge": { cmd: ["cmd.exe", "/c", "start", "", "msedge"], label: "Microsoft Edge", processHints: ["msedge"] },
  browser: { cmd: ["cmd.exe", "/c", "start", "", "chrome"], label: "Browser", processHints: ["chrome", "msedge", "brave", "firefox"] },
  brave: { cmd: ["cmd.exe", "/c", "start", "", "brave"], label: "Brave", processHints: ["brave"] },
  "brave browser": { cmd: ["cmd.exe", "/c", "start", "", "brave"], label: "Brave", processHints: ["brave"] },
  firefox: { cmd: ["cmd.exe", "/c", "start", "", "firefox"], label: "Firefox", processHints: ["firefox"] },
  "mozilla firefox": { cmd: ["cmd.exe", "/c", "start", "", "firefox"], label: "Firefox", processHints: ["firefox"] },
  code: { cmd: ["cmd.exe", "/c", "start", "", "code"], label: "VS Code", processHints: ["code"] },
  "vs code": { cmd: ["cmd.exe", "/c", "start", "", "code"], label: "VS Code", processHints: ["code"] },
  vscode: { cmd: ["cmd.exe", "/c", "start", "", "code"], label: "VS Code", processHints: ["code"] },
  "visual studio code": { cmd: ["cmd.exe", "/c", "start", "", "code"], label: "VS Code", processHints: ["code"] },
  paint: { cmd: ["mspaint.exe"], label: "Paint", processHints: ["mspaint"] },
  "ms paint": { cmd: ["mspaint.exe"], label: "Paint", processHints: ["mspaint"] },
  settings: { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:"], label: "Windows Settings", processHints: ["systemsettings", "applicationframehost"] },
  "windows settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:"], label: "Windows Settings", processHints: ["systemsettings", "applicationframehost"] },
  "system settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:"], label: "Windows Settings", processHints: ["systemsettings", "applicationframehost"] },
  "bluetooth settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:bluetooth"], label: "Bluetooth Settings", processHints: ["systemsettings"] },
  bluetooth: { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:bluetooth"], label: "Bluetooth Settings", processHints: ["systemsettings"] },
  "wifi settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:network"], label: "Network Settings", processHints: ["systemsettings"] },
  "wi-fi settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:network"], label: "Network Settings", processHints: ["systemsettings"] },
  "network settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:network"], label: "Network Settings", processHints: ["systemsettings"] },
  "sound settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:sound"], label: "Sound Settings", processHints: ["systemsettings"] },
  "audio settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:sound"], label: "Sound Settings", processHints: ["systemsettings"] },
  "display settings": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:display"], label: "Display Settings", processHints: ["systemsettings"] },
  "windows update": { cmd: ["cmd.exe", "/c", "start", "", "ms-settings:windowsupdate"], label: "Windows Update", processHints: ["systemsettings"] },
  "task manager": { cmd: ["taskmgr.exe"], label: "Task Manager", processHints: ["taskmgr"] },
  "phone link": { cmd: ["explorer.exe", "shell:AppsFolder\\Microsoft.YourPhone_8wekyb3d8bbwe!App"], label: "Phone Link", processHints: ["phoneexperiencehost", "yourphone"] },
  phone: { cmd: ["explorer.exe", "shell:AppsFolder\\Microsoft.YourPhone_8wekyb3d8bbwe!App"], label: "Phone Link", processHints: ["phoneexperiencehost", "yourphone"] },
  "your phone": { cmd: ["explorer.exe", "shell:AppsFolder\\Microsoft.YourPhone_8wekyb3d8bbwe!App"], label: "Phone Link", processHints: ["phoneexperiencehost", "yourphone"] },
  "phone mirror": { cmd: ["explorer.exe", "shell:AppsFolder\\Microsoft.YourPhone_8wekyb3d8bbwe!App"], label: "Phone Link", processHints: ["phoneexperiencehost", "yourphone"] },
  scrcpy: { cmd: ["cmd.exe", "/c", "start", "", "scrcpy"], label: "scrcpy (Android mirror)", processHints: ["scrcpy"] },
  "android mirror": { cmd: ["cmd.exe", "/c", "start", "", "scrcpy"], label: "scrcpy (Android mirror)", processHints: ["scrcpy"] },
  camera: { cmd: ["cmd.exe", "/c", "start", "", "microsoft.windows.camera:"], label: "Camera", processHints: ["windowscamera", "applicationframehost"] },
  webcam: { cmd: ["cmd.exe", "/c", "start", "", "microsoft.windows.camera:"], label: "Camera", processHints: ["windowscamera", "applicationframehost"] },
  "windows camera": { cmd: ["cmd.exe", "/c", "start", "", "microsoft.windows.camera:"], label: "Camera", processHints: ["windowscamera", "applicationframehost"] },
  "camera app": { cmd: ["cmd.exe", "/c", "start", "", "microsoft.windows.camera:"], label: "Camera", processHints: ["windowscamera", "applicationframehost"] },
  taskmgr: { cmd: ["taskmgr.exe"], label: "Task Manager", processHints: ["taskmgr"] },
  terminal: { cmd: ["cmd.exe", "/c", "start", "", "wt"], label: "Windows Terminal", processHints: ["windowsterminal", "powershell", "cmd"] },
  "windows terminal": { cmd: ["cmd.exe", "/c", "start", "", "wt"], label: "Windows Terminal", processHints: ["windowsterminal"] },
  powershell: { cmd: ["cmd.exe", "/c", "start", "", "powershell"], label: "PowerShell", processHints: ["powershell", "windowsterminal"] },
  "command prompt": { cmd: ["cmd.exe", "/c", "start", "", "cmd"], label: "Command Prompt", processHints: ["cmd", "windowsterminal"] },
  cmd: { cmd: ["cmd.exe", "/c", "start", "", "cmd"], label: "Command Prompt", processHints: ["cmd", "windowsterminal"] },
  "control panel": { cmd: ["control.exe"], label: "Control Panel", processHints: ["explorer", "control"] },
  "snipping tool": { cmd: ["cmd.exe", "/c", "start", "", "snippingtool"], label: "Snipping Tool", processHints: ["snippingtool", "screenclippinghost"] },
  "microsoft store": { cmd: ["cmd.exe", "/c", "start", "", "ms-windows-store:"], label: "Microsoft Store", processHints: ["winstore.app", "applicationframehost"] },
};

const KNOWN_FOLDERS = {
  downloads: () => ({ folderPath: path.join(os.homedir(), "Downloads"), label: "Downloads" }),
  "downloads folder": () => ({ folderPath: path.join(os.homedir(), "Downloads"), label: "Downloads" }),
  documents: () => ({ folderPath: path.join(os.homedir(), "Documents"), label: "Documents" }),
  "documents folder": () => ({ folderPath: path.join(os.homedir(), "Documents"), label: "Documents" }),
  desktop: () => ({ folderPath: path.join(os.homedir(), "Desktop"), label: "Desktop folder" }),
  "desktop folder": () => ({ folderPath: path.join(os.homedir(), "Desktop"), label: "Desktop folder" }),
  pictures: () => ({ folderPath: path.join(os.homedir(), "Pictures"), label: "Pictures" }),
  photos: () => ({ folderPath: path.join(os.homedir(), "Pictures"), label: "Pictures" }),
  videos: () => ({ folderPath: path.join(os.homedir(), "Videos"), label: "Videos" }),
  music: () => ({ folderPath: path.join(os.homedir(), "Music"), label: "Music" }),
};

const UNINSTALLER_SHORTCUT_RX = /\b(?:uninstall|uninst|remove|installer|setup|readme|manual|help|release\s+notes|documentation)\b/i;

let _shortcutCache = null;
let _shortcutCachedAt = 0;
const SHORTCUT_CACHE_TTL_MS = 60_000;

function defaultStartMenuDirs() {
  const dirs = [];
  if (process.env.APPDATA) {
    dirs.push(path.join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs"));
  }
  if (process.env.ProgramData) {
    dirs.push(path.join(process.env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs"));
  }
  const desktopDir = path.join(os.homedir(), "Desktop");
  dirs.push(desktopDir);
  return dirs;
}

function scanShortcutDirs(dirs) {
  const items = [];
  const walk = (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const fullPath = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (ent.isFile() && /\.(?:lnk|appref-ms)$/i.test(ent.name)) {
        const baseName = ent.name.replace(/\.(?:lnk|appref-ms)$/i, "").trim();
        if (!baseName) continue;
        items.push({
          name: baseName,
          norm: baseName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(),
          compact: baseName.toLowerCase().replace(/[^a-z0-9]+/g, ""),
          fullPath,
          isMaintenance: UNINSTALLER_SHORTCUT_RX.test(baseName),
        });
      }
    }
  };
  for (const d of dirs) {
    if (d) walk(d, 0);
  }
  return items;
}

function getIndexedShortcuts({ extraDirs = null, forceRefresh = false } = {}) {
  if (Array.isArray(extraDirs)) {
    return scanShortcutDirs(extraDirs);
  }
  const now = Date.now();
  if (!_shortcutCache || forceRefresh || now - _shortcutCachedAt > SHORTCUT_CACHE_TTL_MS) {
    _shortcutCache = scanShortcutDirs(defaultStartMenuDirs());
    _shortcutCachedAt = now;
  }
  return _shortcutCache;
}

function findInstalledShortcut(query, opts = {}) {
  const qRaw = String(query || "").trim().toLowerCase();
  const qNorm = qRaw.replace(/[^a-z0-9]+/g, " ").trim();
  const qCompact = qRaw.replace(/[^a-z0-9]+/g, "");
  if (!qNorm) return null;

  const wantMaintenance = UNINSTALLER_SHORTCUT_RX.test(qRaw);
  const items = getIndexedShortcuts(opts);
  let best = null;
  let bestScore = 0;

  for (const item of items) {
    if (item.isMaintenance && !wantMaintenance) continue;
    let score = 0;
    if (item.norm === qNorm || (qCompact.length >= 2 && item.compact === qCompact)) {
      score = 100;
    } else if (item.norm.startsWith(qNorm + " ") || item.norm.endsWith(" " + qNorm)) {
      score = 88;
    } else if (qNorm.length >= 3 && item.norm.includes(qNorm)) {
      score = 76;
    } else if (qCompact.length >= 4 && item.compact.includes(qCompact)) {
      score = 72;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best && bestScore >= 72 ? best : null;
}

/**
 * Resolve any customer "open / launch / go to <target>" target into a verified action plan:
 *   - `{ kind: "url", url, label, browser? }`
 *   - `{ kind: "folder", folderPath, label }`
 *   - `{ kind: "builtin_app", cmd, label, query, processHints }`
 *   - `{ kind: "shortcut", shortcutPath, label, query }`
 *   - `{ kind: "unknown", rawTarget, cleanName }`
 */
function resolveOpenTarget(rawTarget, { forceWeb = false, shortcutDirs = null } = {}) {
  let clean = cleanTargetPhrase(rawTarget);
  if (!clean) return { kind: "unknown", rawTarget: "", cleanName: "" };

  // Strip optional "in a new tab" / "tab" / "website" / "site" / "app" qualifiers
  let explicitWeb = Boolean(forceWeb);
  let explicitApp = false;
  let browser = "";

  const inBrowser = /^(.+?)\s+(?:in|on|with|using)\s+(google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|firefox|my\s+browser|the\s+browser|browser)$/i.exec(clean);
  if (inBrowser) {
    clean = inBrowser[1].trim();
    const bRaw = inBrowser[2].toLowerCase();
    if (bRaw.includes("chrome")) browser = "chrome";
    else if (bRaw.includes("edge")) browser = "msedge";
    else if (bRaw.includes("brave")) browser = "brave";
    else if (bRaw.includes("firefox")) browser = "firefox";
    explicitWeb = true;
  }

  if (/\s+in\s+(?:a\s+)?new\s+tab$/i.test(clean)) {
    clean = clean.replace(/\s+in\s+(?:a\s+)?new\s+tab$/i, "").trim();
    explicitWeb = true;
  } else if (/\s+(?:website|web\s*page|web\s*app|site)$/i.test(clean)) {
    clean = clean.replace(/\s+(?:website|web\s*page|web\s*app|site)$/i, "").trim();
    explicitWeb = true;
  } else if (/\s+(?:desktop\s+app|application|program|app)$/i.test(clean)) {
    clean = clean.replace(/\s+(?:desktop\s+app|application|program|app)$/i, "").trim();
    explicitApp = true;
  }

  // Strip leading "a ", "an ", "my ", or "the " ("open a browser", "open my Gmail", "open the calculator")
  const strippedArticle = clean.replace(/^(?:a|an|my|the)\s+/i, "").trim();
  const key = strippedArticle.toLowerCase().replace(/\s+/g, " ");

  // 1) Explicit HTTP(S) or mailto URL
  if (/^https?:\/\//i.test(strippedArticle) || /^mailto:/i.test(strippedArticle)) {
    return { kind: "url", url: strippedArticle, label: strippedArticle, browser };
  }

  // 2) Localhost / 127.0.0.1(:port)
  if (/^(?:localhost|127\.0\.0\.1)(?::\d{2,5})?(?:\/.*)?$/i.test(strippedArticle)) {
    const url = `http://${strippedArticle}`;
    return { kind: "url", url, label: strippedArticle, browser };
  }

  // 3) Explicit domain name (`youtube.com`, `news.ycombinator.com/newest`, `docs.google.com`) — excluding code/local filenames
  if (isLikelyDomainTarget(strippedArticle)) {
    const url = `https://${strippedArticle}`;
    return { kind: "url", url, label: strippedArticle, browser };
  }

  // 4) User folders ("open Downloads", "open my Documents")
  if (!explicitWeb && Object.prototype.hasOwnProperty.call(KNOWN_FOLDERS, key)) {
    const info = KNOWN_FOLDERS[key]();
    return { kind: "folder", folderPath: info.folderPath, label: info.label, processHints: ["explorer"] };
  }

  // 5) Built-in Windows apps ("open Calculator", "open Task Manager", "open Chrome")
  if (!explicitWeb && Object.prototype.hasOwnProperty.call(BUILTIN_WIN_APPS, key)) {
    const appInfo = BUILTIN_WIN_APPS[key];
    return {
      kind: "builtin_app",
      cmd: appInfo.cmd,
      label: appInfo.label,
      query: key,
      processHints: appInfo.processHints,
    };
  }

  // 6) Hybrid & Pure Popular Websites ("open YouTube", "open Gmail", "open Discord", "open ChatGPT")
  const siteInfo = Object.prototype.hasOwnProperty.call(KNOWN_SITES, key) ? KNOWN_SITES[key] : null;
  if (siteInfo) {
    if (!explicitWeb && (siteInfo.preferDesktopApp || explicitApp)) {
      const shortcut = findInstalledShortcut(key, { extraDirs: shortcutDirs });
      if (shortcut) {
        return {
          kind: "shortcut",
          shortcutPath: shortcut.fullPath,
          label: shortcut.name,
          query: key,
        };
      }
    }
    return {
      kind: "url",
      url: siteInfo.url,
      label: siteInfo.label,
      siteKey: key,
      browser,
    };
  }

  // 7) Any installed Windows desktop app via Start Menu / Desktop shortcuts ("open Obsidian", "open VLC")
  if (!explicitWeb) {
    const shortcut = findInstalledShortcut(strippedArticle, { extraDirs: shortcutDirs });
    if (shortcut) {
      return {
        kind: "shortcut",
        shortcutPath: shortcut.fullPath,
        label: shortcut.name,
        query: strippedArticle,
      };
    }
  }

  return { kind: "unknown", rawTarget: String(rawTarget || "").trim(), cleanName: strippedArticle };
}

module.exports = {
  KNOWN_SITES,
  BUILTIN_WIN_APPS,
  KNOWN_FOLDERS,
  SEARCH_ENGINES,
  NON_DOMAIN_FILE_EXT_RX,
  isLikelyDomainTarget,
  normalizeCustomerSpeech,
  cleanTargetPhrase,
  classifySearchIntent,
  findInstalledShortcut,
  resolveOpenTarget,
};
