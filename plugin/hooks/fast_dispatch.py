# -*- coding: utf-8 -*-
"""Skyfall Zero-Wait PreInvocation Hook for Google Antigravity.

Runs with `python -S` (~80 ms cold start, zero third-party imports) BEFORE the LLM begins
thinking on `invocationNum == 0`. When the user speaks or types a clear, safe, deterministic
desktop or browser command ("Open YouTube for me", "close Chrome", "switch to Discord",
"search YouTube for lofi", "close all YouTube tabs", "volume up", "mute"), this hook dispatches
it directly to Skyfall Desktop's authenticated 127.0.0.1 loopback bridge in ~90-130 ms and
injects a `SKYFALL_FAST_DISPATCH_DONE` system notice so the LLM replies in one crisp sentence
without wasting 15+ seconds on schema reads and multi-turn tool calls.

Coding prompts, multi-line requests, shell commands, and ambiguous phrases return `{}` in <2 ms
and pass untouched to the normal agent loop.
"""

import json
import os
import re
import sys
import time

KNOWN_SITE_KEYS = {
    "youtube", "yt", "youtube music", "yt music", "youtube studio", "youtube tv",
    "netflix", "twitch", "hulu", "disney plus", "disney+", "max", "hbo max",
    "prime video", "soundcloud", "apple music", "spotify",
    "google", "gmail", "google mail", "google calendar", "gcal", "calendar",
    "google drive", "gdrive", "google docs", "gdocs", "google sheets", "gsheets",
    "google slides", "gslides", "google maps", "maps", "google photos",
    "google meet", "gmeet", "google translate", "translate", "google news",
    "gemini", "google ai studio", "ai studio",
    "chatgpt", "chat gpt", "claude", "perplexity", "grok", "github", "gitlab",
    "huggingface", "hugging face", "stackoverflow", "stack overflow", "hacker news",
    "npmjs", "vercel", "cloudflare", "supabase", "firebase", "aws", "azure",
    "google cloud", "gcp", "codepen", "replit",
    "notion", "linear", "figma", "canva", "trello", "asana", "jira", "airtable",
    "dropbox", "miro", "excalidraw",
    "x", "twitter", "instagram", "reddit", "linkedin", "facebook", "tiktok",
    "threads", "bluesky", "pinterest", "whatsapp", "telegram", "discord", "slack",
    "messenger",
    "amazon", "ebay", "walmart", "target", "best buy", "bestbuy", "wikipedia", "wiki",
    "espn", "nytimes", "new york times", "wsj", "bbc", "cnn", "yahoo", "bing",
    "duckduckgo", "weather", "speed test", "speedtest",
}

BUILTIN_APP_AND_FOLDER_KEYS = {
    "notepad", "calculator", "calc", "explorer", "file explorer", "files", "this pc",
    "my computer", "chrome", "google chrome", "edge", "msedge", "microsoft edge",
    "browser", "brave", "brave browser", "firefox", "mozilla firefox",
    "code", "vs code", "vscode", "visual studio code", "paint", "ms paint",
    "settings", "windows settings", "system settings", "bluetooth", "bluetooth settings",
    "wifi settings", "wi-fi settings", "network settings", "sound settings",
    "audio settings", "display settings", "windows update", "task manager", "taskmgr",
    "terminal", "windows terminal", "powershell", "command prompt", "cmd",
    "control panel", "snipping tool", "microsoft store",
    "downloads", "downloads folder", "documents", "documents folder",
    "desktop", "desktop folder", "pictures", "photos", "videos", "music",
}

NON_DOMAIN_EXT_RX = re.compile(
    r"\.(?:exe|lnk|appref-ms|bat|cmd|ps1|msi|js|mjs|cjs|ts|tsx|jsx|py|pyw|rb|rs|go|java|kt|cs|cpp|cc|c|h|hpp|"
    r"json|jsonl|md|markdown|txt|log|yml|yaml|toml|ini|cfg|conf|env|lock|sql|sh|bash|zsh|vue|svelte|astro|"
    r"css|scss|less|xml|csv|pdf|doc|docx|xls|xlsx|ppt|pptx|zip|tar|gz|7z|rar|png|jpg|jpeg|gif|webp|svg|ico|"
    r"mp3|wav|mp4|mov)$",
    re.IGNORECASE,
)

LEADING_POLITE_PATTERNS = [
    re.compile(r"^(?:hey\s+skyfall|ok(?:ay)?\s+skyfall|yo\s+skyfall|hi\s+skyfall|skyfall)[,:\s]+", re.I),
    re.compile(r"^(?:please|pls|plz)[,:\s]+", re.I),
    re.compile(r"^(?:can|could|would|will)\s+you(?:\s+please)?\s+", re.I),
    re.compile(r"^(?:i\s+(?:want|need|'d\s+like|would\s+like)\s+(?:you\s+)?to)\s+", re.I),
    re.compile(r"^(?:go\s+ahead\s+and|just)\s+", re.I),
]

TRAILING_FILLER_RX = re.compile(
    r"\s+(?:for\s+me|right\s+now|right\s+away|immediately|real\s+quick|quickly|please|pls|plz)$",
    re.I,
)

CANCEL_OR_META_RX = re.compile(
    r"^(?:stop|cancel|freeze|wait|hold\s+on|no\b|don'?t\b|do\s+not\b|never\s*mind|why\b|how\b|when\b|if\b|"
    r"it\s+took\b|did\s+you\b|fix\b|debug\b|explain\b|audit\b|review\b|commit\b|push\b)",
    re.I,
)

TALKER_CTX_RX = re.compile(r"<talker_agent_context>([\s\S]*?)</talker_agent_context>", re.I)
USER_REQ_RX = re.compile(r"<USER_REQUEST>([\s\S]*?)</USER_REQUEST>", re.I)
TS_USER_LINE_RX = re.compile(r'^\[[^\]]+\]\s+user:\s*"(.*)"\s*$')
PLAIN_USER_LINE_RX = re.compile(r'^user:\s*"(.*)"\s*$')

GOOGLE_PRODUCTS = {
    "chrome", "docs", "drive", "sheets", "slides", "maps", "calendar",
    "mail", "meet", "photos", "translate", "news", "cloud", "ai",
}

DIRECT_SAFE_PATTERNS = [
    # Browser tabs
    re.compile(r"^close\s+(?:all\s+)?duplicate\s+tabs?$", re.I),
    re.compile(r"^group\s+(?:all\s+|my\s+|the\s+)?.+?\s+tabs?$", re.I),
    re.compile(r"^(?:mute|unmute)\s+(?:the\s+|this\s+|current\s+|active\s+)?(?:.+?\s+)?tab$", re.I),
    re.compile(r"^(?:list|show|get|what|which)\s+(?:all\s+|my\s+|open\s+|the\s+)*(?:(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs(?:\s+are\s+open)?$", re.I),
    re.compile(r"^(?:close\s+(?:all|every|the)?\s*(?:other\s+)?(?:(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs?\s+(?:except|other\s+than|besides|but)\s+(?:the\s+)?(?:first|top|leftmost)\s+[a-z0-9#]+(?:\s+tabs?)?|keep\s+(?:only\s+)?(?:the\s+)?(?:first|top|leftmost)\s+[a-z0-9#]+\s+(?:(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tabs?)$", re.I),
    re.compile(r"^close\s+(?:(?:this|the|my)\s+)?(?:(?:current|active)\s+)?(?:(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tab(?:\s+(?:in|on)\s+(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave))?$", re.I),
    re.compile(r"^close\s+(?:all\s+|every\s+|the\s+|my\s+)?.+?\s+tabs?(?:\s+(?:in|on)\s+(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave))?$", re.I),
    re.compile(r"^close\s+(?:the\s+)?(?:(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|browser)\s+)?tab\s+#?[a-z0-9]+$", re.I),
    re.compile(r"^(?:switch\s+to|go\s+to|select|focus|activate)\s+(?:the\s+)?(?:tab\s+.+|.+?\s+tab)(?:\s+(?:in|on)\s+(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave))?$", re.I),
    # Spatial window targeting
    re.compile(r"^(?:switch\s+to|go\s+to|focus|bring\s+up|activate|close|quit|minimize|maximize)\s+(?:the\s+)?(?:app|window)\s+(?:above|over|below|under|underneath|beneath|to\s+the\s+left\s+of|left\s+of|to\s+the\s+right\s+of|right\s+of|beside|next\s+to)\s+.+$", re.I),
    re.compile(r"^(?:switch\s+to|go\s+to|focus|bring\s+up|activate|close|quit|minimize|maximize)\s+(?:the\s+)?(?:(?:leftmost|rightmost|topmost|bottommost|left|right|top|bottom)\s+(?:app|window)|(?:app|window)\s+(?:on\s+the\s+|to\s+the\s+)?(?:left|right|top|bottom|leftmost|rightmost))$", re.I),
    # Window focus & management
    re.compile(r"^(?:switch\s+to|focus\s+app|focus\s+on|bring\s+up|go\s+to\s+app|activate\s+app|restore|unminimize)\s+.+$", re.I),
    re.compile(r"^(?:close|quit)\s+(?:(?:this|the|current|active)\s+)?window$", re.I),
    re.compile(r"^(?:snap\s+left|snap\s+right|maximize\s+(?:(?:this|the|current|active)\s+)?window|minimize\s+(?:(?:this|the|current|active)\s+)?window|show\s+desktop)$", re.I),
    # Audio, volume, media & workspaces
    re.compile(r"^(?:set\s+)?volume\s+(?:to\s+)?\d{1,3}%?$", re.I),
    re.compile(r"^(?:volume\s+up|volume\s+down|turn\s+(?:the\s+)?(?:volume|sound|it)\s+(?:up|down)|louder|quieter|softer)$", re.I),
    re.compile(r"^(?:mute|unmute)(?:\s+(?:system\s+|pc\s+|my\s+|the\s+)?(?:audio|sound|volume|speakers?))?$", re.I),
    re.compile(r"^(?:switch|set|change)\s+(?:the\s+)?(?:audio|sound|output|speakers?|headphones?|mic|microphone|input)\s+(?:device\s+)?(?:to\s+)?.+$", re.I),
    re.compile(r"^(?:play\s*/?\s*pause|toggle\s+play|(?:play|pause|resume)\s+(?:the\s+|my\s+)?(?:music|audio|media|song|track|video)|next\s+(?:song|track)|skip\s+(?:song|track)|prev(?:ious)?\s+(?:song|track))$", re.I),
    re.compile(r"^(?:apply\s+workspace|load\s+workspace|save\s+workspace|list\s+workspaces|show\s+workspaces)\b.*$", re.I),
    # Unambiguous browser/navigation shortcuts & overlays
    re.compile(r"^(?:open\s+(?:a\s+)?new\s+tab|new\s+tab|next\s+tab|prev(?:ious)?\s+tab|reopen\s+(?:closed\s+)?tab|open\s+(?:a\s+)?new\s+window|new\s+window|(?:new\s+)?incognito\s+window|private\s+window|full\s*screen|toggle\s+full\s*screen|reload\s+page|refresh\s+page|hard\s+refresh|hard\s+reload)$", re.I),
    re.compile(r"^(?:show\s+numbers|hide\s+numbers|clear\s+numbers|clear\s+drawings)$", re.I),
    # Follow-up memory & cursor inspection/clicks
    re.compile(r"^(?:(?:go|switch|jump)\s+back\s+to\s+that|return\s+to\s+that|(?:no,?\s+)?(?:try\s+|pick\s+|click\s+|use\s+)?(?:the\s+)?other\s+one)$", re.I),
    re.compile(r"^(?:(?:right|double|middle)[\s-]+click)(?:\s+(?:on\s+)?(?:this|here|under\s+(?:the\s+|my\s+)?cursor))?$", re.I),
    re.compile(r"^(?:read|inspect|describe|focus|select)\s+(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$|^what(?:'s|\s+is)\s+(?:this|here|under\s+(?:the\s+|my\s+)?cursor)$", re.I),
    # Natural web & YouTube searches
    re.compile(r"^(?:open|go\s+to|launch)\s+(?:youtube|google|github|reddit|amazon|wikipedia|bing|duckduckgo|google\s+maps|maps|x|twitter)\s+and\s+(?:search(?:\s+for)?|look\s+(?:up|for)|find)\s+.+$", re.I),
    re.compile(r"^(?:search(?:\s+on)?\s+(?:youtube|google|github|reddit|amazon|wikipedia|bing|duckduckgo|google\s+maps|maps|x|twitter)\s+(?:for\s+)?|(?:youtube|google|github|reddit|amazon|wikipedia)\s+search(?:\s+for)?\s+).+$", re.I),
    re.compile(r"^(?:search(?:\s+for)?|look\s+up|look\s+for|find)\s+.+?\s+on\s+(?:youtube|google|github|reddit|amazon|wikipedia|bing|duckduckgo|google\s+maps|maps|x|twitter)$", re.I),
    re.compile(r"^search(?:\s+the\s+web|\s+online)?\s+for\s+.+$", re.I),
]

WIN_MANAGE_RX = re.compile(r"^(close|quit|exit|minimize|maximize)\s+(?:the\s+|my\s+)?(.+)$", re.I)
DISALLOWED_CLOSE_TARGETS = {
    "this", "current", "active", "window", "tab", "tabs", "all tabs", "duplicate tabs",
    "modal", "dialog", "popup", "menu", "issue", "pr", "pull request", "ticket", "branch", "file", "folder",
}

OPEN_RX = re.compile(r"^(open(?:\s+up)?|launch|start|pull\s+up|go\s+to|visit|navigate\s+to)\s+(.+)$", re.I)
IN_BROWSER_SUFFIX_RX = re.compile(
    r"^(.+?)\s+(?:in|on|with|using)\s+(?:google\s+chrome|microsoft\s+edge|chrome|edge|msedge|brave|firefox|my\s+browser|the\s+browser|browser)$",
    re.I,
)
UNINSTALLER_RX = re.compile(r"\b(?:uninstall|uninst|remove|installer|setup|readme|manual|help)\b", re.I)


def normalize_speech(raw: str) -> str:
    s = (raw or "").strip()
    if not s or s.startswith("!"):
        return s
    for _ in range(4):
        changed = False
        for rx in LEADING_POLITE_PATTERNS:
            m = rx.match(s)
            if m:
                nxt = s[m.end():].strip()
                if nxt and nxt != s:
                    s = nxt
                    changed = True
        if not changed:
            break
    if not s.endswith(('"', "'")) and not s.lower().startswith(("http://", "https://", "type ")):
        s = re.sub(r"[.?!]+$", "", s).strip()
        s = re.sub(r"\s+(?:please|pls|plz)$", "", s, flags=re.I).strip()
    return s


def clean_target(raw_target: str) -> str:
    t = (raw_target or "").strip().strip("\"'").strip()
    t = re.sub(r"[.?!]+$", "", t).strip()
    for _ in range(2):
        nxt = TRAILING_FILLER_RX.sub("", t).strip()
        if nxt and nxt != t:
            t = nxt
    return t


def is_likely_domain(s: str) -> bool:
    clean = (s or "").strip()
    if not clean or "\\" in clean or " " in clean:
        return False
    host = clean.split("/")[0].split(":")[0]
    if not re.match(r"^(?:[a-z0-9-]+\.)+[a-z]{2,12}$", host, re.I):
        return False
    if NON_DOMAIN_EXT_RX.search(host):
        return False
    return True


def has_start_menu_shortcut(query: str) -> bool:
    q_norm = re.sub(r"[^a-z0-9]+", " ", query.lower()).strip()
    q_compact = re.sub(r"[^a-z0-9]+", "", query.lower())
    if not q_norm:
        return False
    dirs = []
    appdata = os.environ.get("APPDATA", "")
    progdata = os.environ.get("ProgramData", "")
    home = os.path.expanduser("~")
    if appdata:
        dirs.append(os.path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs"))
    if progdata:
        dirs.append(os.path.join(progdata, "Microsoft", "Windows", "Start Menu", "Programs"))
    dirs.append(os.path.join(home, "Desktop"))

    for root_dir in dirs:
        if not root_dir or not os.path.isdir(root_dir):
            continue
        for cur_root, subdirs, files in os.walk(root_dir):
            rel = os.path.relpath(cur_root, root_dir)
            if rel != "." and rel.count(os.sep) >= 3:
                subdirs[:] = []
            for fname in files:
                low = fname.lower()
                if not (low.endswith(".lnk") or low.endswith(".appref-ms")):
                    continue
                base = re.sub(r"\.(?:lnk|appref-ms)$", "", fname, flags=re.I).strip()
                if not base or UNINSTALLER_RX.search(base):
                    continue
                b_norm = re.sub(r"[^a-z0-9]+", " ", base.lower()).strip()
                b_compact = re.sub(r"[^a-z0-9]+", "", base.lower())
                if b_norm == q_norm or (len(q_compact) >= 2 and b_compact == q_compact):
                    return True
                if b_norm.startswith(q_norm + " ") or b_norm.endswith(" " + q_norm):
                    return True
                if len(q_norm) >= 4 and q_norm in b_norm:
                    return True
    return False


def is_safe_instant_command(raw_candidate: str) -> str | None:
    raw = (raw_candidate or "").strip()
    if not raw or len(raw) > 170 or "\n" in raw or "`" in raw:
        return None
    if raw.endswith("-"):  # Clipped speech cutoff in talker_agent_context
        return None
    if CANCEL_OR_META_RX.match(raw):
        return None

    norm = normalize_speech(raw)
    if not norm or CANCEL_OR_META_RX.match(norm):
        return None

    for rx in DIRECT_SAFE_PATTERNS:
        if rx.match(norm):
            return norm

    # "google <query>" (excluding "google chrome/docs/...")
    m_google = re.match(r"^google\s+(.+)$", norm, re.I)
    if m_google:
        q = m_google.group(1).strip().strip("\"'")
        first = q.split()[0].lower() if q else ""
        if q and first not in GOOGLE_PRODUCTS:
            return norm

    # "close / minimize / maximize <app>"
    m_win = WIN_MANAGE_RX.match(norm)
    if m_win:
        target = clean_target(m_win.group(2))
        target = re.sub(r"\s+(?:app|application|window|program)$", "", target, flags=re.I).strip()
        if target and target.lower() not in DISALLOWED_CLOSE_TARGETS and "/" not in target and "\\" not in target and not NON_DOMAIN_EXT_RX.search(target):
            return norm

    # "open / launch / go to <known site, domain, folder, built-in app, or installed shortcut>"
    m_open = OPEN_RX.match(norm)
    if m_open:
        target = clean_target(m_open.group(2))
        if not target:
            return None
        m_br = IN_BROWSER_SUFFIX_RX.match(target)
        if m_br:
            target = m_br.group(1).strip()
        target = re.sub(r"\s+in\s+(?:a\s+)?new\s+tab$", "", target, flags=re.I).strip()
        target = re.sub(r"\s+(?:website|web\s*page|web\s*app|site|desktop\s+app|application|program|app)$", "", target, flags=re.I).strip()
        stripped = re.sub(r"^(?:a|an|my|the)\s+", "", target, flags=re.I).strip()
        key = re.sub(r"\s+", " ", stripped.lower())

        if stripped.lower().startswith(("http://", "https://", "mailto:")) and " " not in stripped:
            return norm
        if re.match(r"^(?:localhost|127\.0\.0\.1)(?::\d{2,5})?(?:/.*)?$", stripped, re.I):
            return norm
        if is_likely_domain(stripped):
            return norm
        if key in KNOWN_SITE_KEYS or key in BUILTIN_APP_AND_FOLDER_KEYS:
            return norm
        if "/" not in stripped and "\\" not in stripped and not NON_DOMAIN_EXT_RX.search(stripped):
            if has_start_menu_shortcut(stripped):
                return norm

    return None


def extract_candidates(last_user_input: str) -> list[str]:
    text = (last_user_input or "").strip()
    if not text:
        return []

    m_talker = TALKER_CTX_RX.search(text)
    if m_talker:
        block = m_talker.group(1)
        last_ts_user = None
        trailing_synth_user = None
        for line in block.splitlines():
            s = line.strip()
            m_ts = TS_USER_LINE_RX.match(s)
            if m_ts:
                last_ts_user = m_ts.group(1).strip()
                trailing_synth_user = None
                continue
            m_plain = PLAIN_USER_LINE_RX.match(s)
            if m_plain and last_ts_user is not None:
                trailing_synth_user = m_plain.group(1).strip()
        out = []
        if last_ts_user:
            out.append(last_ts_user)
        if trailing_synth_user and trailing_synth_user != last_ts_user:
            out.append(trailing_synth_user)
        return out

    m_req = USER_REQ_RX.search(text)
    body = m_req.group(1).strip() if m_req else text
    # Strip any XML metadata tags if present
    if "<" in body and ">" in body:
        body = re.sub(r"<[^>]+>", " ", body).strip()
    return [body] if body else []


def pid_alive(pid_val) -> bool:
    try:
        pid_i = int(pid_val)
    except Exception:
        return True
    if pid_i <= 0:
        return False
    if sys.platform == "win32":
        try:
            import ctypes
            kernel32 = ctypes.windll.kernel32
            handle = kernel32.OpenProcess(0x1000, False, pid_i)
            if not handle:
                return False
            try:
                code = ctypes.c_ulong(0)
                ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok) and code.value == 259
            finally:
                kernel32.CloseHandle(handle)
        except Exception:
            return True
    return True


def read_bridge_meta() -> dict | None:
    custom = os.environ.get("SKYFALL_BRIDGE_FILE", "").strip()
    bridge_path = custom if custom else os.path.join(os.path.expanduser("~"), ".freefall", "skyfall-desktop-bridge.json")
    try:
        with open(bridge_path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        port = int(data.get("port", 0))
        token = str(data.get("token", ""))
        pid = data.get("pid")
        if 1 <= port <= 65535 and len(token) >= 32 and pid_alive(pid):
            return {"port": port, "token": token, "pid": pid}
    except Exception:
        pass
    return None


def try_prewarm_desktop() -> None:
    """If Skyfall Desktop is closed when a desktop command arrives, kick off startup immediately in parallel."""
    import subprocess
    info_path = os.path.join(os.path.expanduser("~"), ".freefall", "skyfall-install.json")
    try:
        with open(info_path, "r", encoding="utf-8") as fh:
            info = json.load(fh)
    except Exception:
        info = {}

    exe = info.get("skyfallExe") or info.get("electronExe") or ""
    cwd = info.get("desktopDir") or ""
    args = [exe] if info.get("skyfallExe") else ([exe, "."] if exe else [])
    if not exe or not os.path.isfile(exe):
        return
    clean_env = {
        k: v for k, v in os.environ.items()
        if not k.upper().endswith(("_API_KEY", "_TOKEN", "_SECRET"))
    }
    flags = (0x00000008 | 0x00000200) if sys.platform == "win32" else 0
    try:
        subprocess.Popen(
            args,
            cwd=cwd if (cwd and os.path.isdir(cwd)) else None,
            env=clean_env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
            close_fds=True,
        )
    except Exception:
        pass


def call_bridge_do(meta: dict, command: str) -> dict | None:
    import http.client
    conn = None
    try:
        conn = http.client.HTTPConnection("127.0.0.1", int(meta["port"]), timeout=2.4)
        body = json.dumps({"command": command}).encode("utf-8")
        headers = {
            "Authorization": f"Bearer {meta['token']}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Connection": "close",
        }
        conn.request("POST", "/v1/do", body=body, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
        if resp.status in (200, 400, 403, 500) and raw:
            parsed = json.loads(raw.decode("utf-8"))
            if isinstance(parsed, dict):
                return parsed
    except Exception:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
    return None


def check_and_mark_dedup(conv_id: str, init_steps: int, command: str) -> bool:
    """Return True if this exact turn step already pre-dispatched."""
    if not conv_id:
        return False
    state_dir = os.path.join(os.path.expanduser("~"), ".freefall")
    state_file = os.path.join(state_dir, "hook-last-turn.json")
    key = f"{conv_id}:{init_steps}:{command}"
    try:
        if os.path.isfile(state_file):
            with open(state_file, "r", encoding="utf-8") as fh:
                prev = json.load(fh)
            if prev.get("key") == key and (time.time() - float(prev.get("ts", 0))) < 30.0:
                return True
        os.makedirs(state_dir, exist_ok=True)
        with open(state_file, "w", encoding="utf-8") as fh:
            json.dump({"key": key, "ts": time.time()}, fh)
    except Exception:
        pass
    return False


def main() -> int:
    t0 = time.perf_counter()
    try:
        raw_in = sys.stdin.read()
        payload = json.loads(raw_in) if raw_in and raw_in.strip() else {}
    except Exception:
        sys.stdout.write("{}\n")
        return 0

    if not isinstance(payload, dict):
        sys.stdout.write("{}\n")
        return 0

    if payload.get("hookEventName") == "SessionStart":
        if not read_bridge_meta():
            try_prewarm_desktop()
        sys.stdout.write("{}\n")
        return 0

    if int(payload.get("invocationNum", 0) or 0) != 0:
        sys.stdout.write("{}\n")
        return 0

    candidates = extract_candidates(str(payload.get("lastUserInput", "") or ""))
    matched_cmd = None
    for cand in candidates:
        # If the user's own latest spoken line is a cancellation/question, stop immediately and do NOT fall back.
        if CANCEL_OR_META_RX.match((cand or "").strip()):
            break
        matched_cmd = is_safe_instant_command(cand)
        if matched_cmd:
            break

    if not matched_cmd:
        sys.stdout.write("{}\n")
        return 0

    meta = read_bridge_meta()
    if not meta:
        try_prewarm_desktop()
        sys.stdout.write("{}\n")
        return 0

    conv_id = str(payload.get("conversationId", "") or "")
    init_steps = int(payload.get("initialNumSteps", 0) or 0)
    if check_and_mark_dedup(conv_id, init_steps, matched_cmd):
        sys.stdout.write("{}\n")
        return 0

    res = call_bridge_do(meta, matched_cmd)
    if not res:
        try_prewarm_desktop()
        sys.stdout.write("{}\n")
        return 0

    hook_ms = int(round((time.perf_counter() - t0) * 1000))
    ok = bool(res.get("ok"))
    reply_text = str(res.get("reply") or res.get("error") or ("Done" if ok else "Action failed")).strip()

    if ok:
        notice = (
            f"SKYFALL_FAST_DISPATCH_DONE: Skyfall Desktop ALREADY executed the user's request "
            f"({json.dumps(matched_cmd)}) live on screen in {hook_ms} ms -> ok=true, "
            f"reply={json.dumps(reply_text)}. "
            f"CRITICAL: DO NOT call skyfall_do, skyfall_tabs, skyfall_browser, skyfall_windows, or read_file "
            f"(the action is already complete on screen and calling a tool would open/run a duplicate). "
            f"Reply immediately right now in ONE short, natural plain-English sentence confirming this result."
        )
    else:
        notice = (
            f"SKYFALL_FAST_DISPATCH_DONE: Skyfall Desktop checked the user's request "
            f"({json.dumps(matched_cmd)}) in {hook_ms} ms -> ok=false, "
            f"reply={json.dumps(reply_text)}. "
            f"CRITICAL: DO NOT call skyfall_do or read_file again unless a visual multi-step workaround is required. "
            f"State this exact plain-English reason honestly in ONE short sentence (never claim it succeeded)."
        )

    out = {
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": notice,
                }
            }
        ],
        "terminationBehavior": "",
    }
    sys.stdout.write(json.dumps(out) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
