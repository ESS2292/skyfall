"use strict";

/**
 * Phase 3: Deep Windows OS Power Engine (Hardware-Safe, Zero Idle GPU/CPU, Zero Tokens).
 *
 * Includes:
 *  1) WorkspaceManager  — 3-monitor layout presets + Save/Apply current multi-display layouts (<30 ms)
 *  2) AudioController   — Non-exclusive Windows Core Audio output/mic switcher + volume/mute
 *  3) ClipboardEngine   — Secret-scrubbed clipboard ring buffer + instant zero-token transforms
 *  4) RoutineScheduler  — Ultra-lightweight 15s tick background scheduler for safe local routines
 *  5) FrameDiffGate     — Byte-stride perceptual frame diff gate to skip unchanged Vision frames
 */

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const SECRET_CLIPBOARD_RX = /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|skyfall-pair:\d+:[a-f0-9]+|atlas_live_[a-f0-9]{16,}|(?:sk-(?:proj-|ant-)?|gh[pousr]_|github_pat_|AKIA)[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{20,}|(?:password|api[_-]?key|secret|token)\s*[:=]\s*['"]?[^\s'"]{10,})/i;
const SENSITIVE_QUERY_KEYS = new Set(["token", "access_token", "id_token", "code", "secret", "api_key", "apikey", "key", "password", "auth", "sig", "signature", "session"]);

function sanitizeSnapshotUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!/^https?:\/\//i.test(s)) return "";
  try {
    const u = new URL(s);
    for (const k of [...u.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
        u.searchParams.delete(k);
      }
    }
    u.hash = "";
    return u.toString().slice(0, 512);
  } catch {
    return "";
  }
}

const BUILTIN_WORKSPACES = [
  {
    name: "coding",
    description: "IDE/Antigravity primary, Browser on side display, Terminal/Explorer split",
    builtin: true,
    slots: [
      { match: ["antigravity", "code", "cursor"], displayIndex: 0, region: "full" },
      { match: ["chrome", "msedge", "brave"], displayIndex: 1, region: "full" },
      { match: ["windowsterminal", "powershell", "cmd", "explorer"], displayIndex: 2, region: "full" },
    ],
  },
  {
    name: "focus",
    description: "Center-stage active editor + browser neatly split on primary display",
    builtin: true,
    slots: [
      { match: ["antigravity", "code"], displayIndex: 0, region: "left" },
      { match: ["chrome", "msedge", "brave"], displayIndex: 0, region: "right" },
    ],
  },
  {
    name: "research",
    description: "Browser maximized on primary display, notes/editor on secondary display",
    builtin: true,
    slots: [
      { match: ["chrome", "msedge", "brave"], displayIndex: 0, region: "full" },
      { match: ["antigravity", "obsidian", "notepad", "code"], displayIndex: 1, region: "full" },
    ],
  },
];

function computeSlotRect(workArea, region = "full") {
  const wa = workArea || { x: 0, y: 0, width: 1920, height: 1040 };
  const x = Math.round(wa.x || 0);
  const y = Math.round(wa.y || 0);
  const w = Math.max(400, Math.round(wa.width || wa.w || 1920));
  const h = Math.max(300, Math.round(wa.height || wa.h || 1040));
  if (region === "left") return { x, y, w: Math.round(w / 2), h };
  if (region === "right") return { x: x + Math.round(w / 2), y, w: Math.round(w / 2), h };
  if (region === "top") return { x, y, w, h: Math.round(h / 2) };
  if (region === "bottom") return { x, y: y + Math.round(h / 2), w, h: Math.round(h / 2) };
  return { x, y, w, h };
}

class WorkspaceManager {
  constructor(userDataDir) {
    this.filePath = path.join(userDataDir, "skyfall-workspaces.json");
    fs.mkdirSync(userDataDir, { recursive: true });
    this.custom = this._load();
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    } catch {}
    return [];
  }

  _save() {
    fs.writeFileSync(this.filePath, JSON.stringify(this.custom, null, 2), { mode: 0o600 });
  }

  list() {
    const map = new Map();
    for (const b of BUILTIN_WORKSPACES) map.set(b.name, { ...b });
    for (const c of this.custom) map.set(c.name, { ...c, builtin: false });
    return [...map.values()];
  }

  saveCurrent({ name, description = "", windows = [], displays = [], browserSnapshot = null }) {
    const cleanName = String(name || "").trim().toLowerCase().slice(0, 48);
    if (!cleanName) throw new Error("Workspace name is required");
    const validWins = (Array.isArray(windows) ? windows : [])
      .filter((w) => w && w.appName && w.rect && w.rect.w >= 200 && w.rect.h >= 150 && !/^(tabtip|textinputhost|progman|program manager)$/i.test(w.appName))
      .slice(0, 12);

    const browserTabs = [];
    const seenUrls = new Set();
    if (browserSnapshot && Array.isArray(browserSnapshot.tabs)) {
      for (const t of browserSnapshot.tabs.slice(0, 40)) {
        const cleanUrl = sanitizeSnapshotUrl(t && t.url);
        if (!cleanUrl || seenUrls.has(cleanUrl)) continue;
        seenUrls.add(cleanUrl);
        browserTabs.push({
          url: cleanUrl,
          title: String((t && t.title) || "").slice(0, 120),
          pinned: Boolean(t && t.pinned),
          active: Boolean(t && t.active),
          groupKey: t && t.groupKey ? String(t.groupKey).slice(0, 64) : null,
        });
      }
    }
    const browserGroups =
      browserSnapshot && Array.isArray(browserSnapshot.groups)
        ? browserSnapshot.groups
            .filter((g) => g && g.key)
            .slice(0, 20)
            .map((g) => ({
              key: String(g.key).slice(0, 64),
              title: String(g.title || "").slice(0, 32),
              color: String(g.color || "blue").slice(0, 16),
              collapsed: Boolean(g.collapsed),
            }))
        : [];

    if (!validWins.length && !browserTabs.length) throw new Error("No visible windows or browser tabs to snapshot");

    const entries = validWins.map((w) => ({
      appName: String(w.appName).toLowerCase(),
      titleHint: String(w.title || "").slice(0, 48),
      rect: {
        x: Math.round(w.rect.x),
        y: Math.round(w.rect.y),
        w: Math.round(w.rect.w),
        h: Math.round(w.rect.h),
      },
    }));

    const tabPart = browserTabs.length ? ` + ${browserTabs.length} Chrome tab(s)` : "";
    const item = {
      name: cleanName,
      description: String(description || `Saved ${entries.length}-window${tabPart} layout across ${Math.max(1, displays.length)} display(s)`).slice(0, 160),
      builtin: false,
      windows: entries,
      browserTabs,
      browserGroups,
      displaysCount: displays.length || 1,
      updatedAt: new Date().toISOString(),
    };
    const idx = this.custom.findIndex((c) => c.name === cleanName);
    if (idx >= 0) this.custom[idx] = item;
    else this.custom.push(item);
    this._save();
    return item;
  }

  deleteWorkspace(name) {
    const clean = String(name || "").trim().toLowerCase();
    this.custom = this.custom.filter((c) => c.name !== clean);
    this._save();
    return this.list();
  }

  planApply(name, { windows = [], displays = [] } = {}) {
    const clean = String(name || "").trim().toLowerCase();
    const preset = this.list().find((w) => w.name === clean);
    if (!preset) return null;

    const orderedDisplays = [...(Array.isArray(displays) ? displays : [])].sort((a, b) => (a.bounds ? a.bounds.x : 0) - (b.bounds ? b.bounds.x : 0));
    const safeDisplays = orderedDisplays.length ? orderedDisplays : [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }];
    const available = [...(Array.isArray(windows) ? windows : [])];
    const usedHwnds = new Set();
    const moves = [];

    if (Array.isArray(preset.windows) && preset.windows.length) {
      for (const saved of preset.windows) {
        const match = available.find(
          (w) =>
            w &&
            w.hwnd &&
            !usedHwnds.has(w.hwnd) &&
            String(w.appName || "").toLowerCase() === saved.appName
        );
        if (match) {
          usedHwnds.add(match.hwnd);
          moves.push({ hwnd: match.hwnd, appName: match.appName, title: match.title, ...saved.rect });
        }
      }
    } else if (Array.isArray(preset.slots)) {
      for (const slot of preset.slots) {
        const match = available.find((w) => {
          if (!w || !w.hwnd || usedHwnds.has(w.hwnd)) return false;
          const appLow = String(w.appName || "").toLowerCase();
          const titleLow = String(w.title || "").toLowerCase();
          return slot.match.some((m) => appLow.includes(m) || titleLow.includes(m));
        });
        if (!match) continue;
        usedHwnds.add(match.hwnd);
        const disp = safeDisplays[Math.min(slot.displayIndex || 0, safeDisplays.length - 1)];
        const rect = computeSlotRect(disp.workArea || disp.bounds, slot.region);
        moves.push({ hwnd: match.hwnd, appName: match.appName, title: match.title, ...rect });
      }
    }
    return { preset, moves };
  }

  async apply(name, { uia, displays = [], selfPid = process.pid, extensionBridge = null, restoreTabs = true } = {}) {
    const t0 = Date.now();
    if (!uia) return { ok: false, error: "uia_unavailable" };
    const winRes = await uia.windows({ selfPid });
    const windows = (winRes && Array.isArray(winRes.windows) ? winRes.windows : []);
    const plan = this.planApply(name, { windows, displays });
    if (!plan) {
      return { ok: false, error: `Workspace "${name}" not found`, available: this.list().map((w) => w.name) };
    }
    const moved = [];
    for (const m of plan.moves) {
      try {
        const res = await uia.moveWindow(m);
        moved.push({ appName: m.appName, title: m.title, ok: Boolean(res && res.ok), rect: (res && res.rect) || m });
      } catch (err) {
        moved.push({ appName: m.appName, title: m.title, ok: false, error: String((err && err.message) || err) });
      }
    }
    let browserRestored = null;
    if (
      restoreTabs !== false &&
      Array.isArray(plan.preset.browserTabs) &&
      plan.preset.browserTabs.length > 0 &&
      extensionBridge &&
      extensionBridge.isConnected &&
      extensionBridge.isConnected()
    ) {
      try {
        browserRestored = await extensionBridge.request(
          "tabs.restore",
          { tabs: plan.preset.browserTabs, groups: plan.preset.browserGroups || [] },
          8000
        );
      } catch (err) {
        browserRestored = { ok: false, error: String((err && err.message) || err) };
      }
    }
    const okCount = moved.filter((x) => x.ok).length;
    const tabMsg =
      browserRestored && browserRestored.ok
        ? `, restored ${browserRestored.openedCount || 0} tab(s) / reused ${browserRestored.reusedCount || 0} (${browserRestored.groupsRestored || 0} group(s))`
        : "";
    return {
      ok: true,
      workspace: plan.preset.name,
      placed: okCount,
      totalMatched: moved.length,
      moved,
      browserRestored,
      elapsedMs: Date.now() - t0,
      reply:
        okCount || (browserRestored && browserRestored.ok)
          ? `Applied "${plan.preset.name}" workspace (${okCount} window${okCount === 1 ? "" : "s"} placed${tabMsg} in ${Date.now() - t0} ms)`
          : `Workspace "${plan.preset.name}" had no matching open windows`,
    };
  }
}

// =============================================================================
// Windows Core Audio Controller (non-exclusive, zero audio sessions, on-demand)
// =============================================================================

const AUDIO_PS_SCRIPT = `
param([string]$Action, [string]$Flow, [string]$Query, [int]$Level, [int]$Muted)
$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class SkyfallAudio {
  [StructLayout(LayoutKind.Sequential)]
  public struct PROPERTYKEY { public Guid fmtid; public uint pid; }

  [StructLayout(LayoutKind.Explicit)]
  public struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pwszVal;
  }

  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    int Activate(ref Guid iid, uint clsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    int OpenPropertyStore(uint stgmAccess, out IPropertyStore ppProperties);
    int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
    int GetState(out uint pdwState);
  }

  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceCollection {
    int GetCount(out uint pcDevices);
    int Item(uint nDevice, out IMMDevice ppDevice);
  }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorComObject {}

  [ComImport, Guid("f8679f50-850a-40cf-9c72-430f290290c8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPolicyConfig {
    int GetMixFormat(string pszDeviceName, IntPtr ppFormat);
    int GetDeviceFormat(string pszDeviceName, int bDefault, IntPtr ppFormat);
    int ResetDeviceFormat(string pszDeviceName);
    int SetDeviceFormat(string pszDeviceName, IntPtr pEndpointFormat, IntPtr mixFormat);
    int GetProcessingPeriod(string pszDeviceName, int bDefault, IntPtr pmftDefaultPeriod, IntPtr pmftMinimumPeriod);
    int SetProcessingPeriod(string pszDeviceName, IntPtr pmftPeriod);
    int GetShareMode(string pszDeviceName, IntPtr pMode);
    int SetShareMode(string pszDeviceName, IntPtr mode);
    int GetPropertyValue(string pszDeviceName, int bFxStore, IntPtr key, IntPtr pv);
    int SetPropertyValue(string pszDeviceName, int bFxStore, IntPtr key, IntPtr pv);
    int SetDefaultEndpoint([MarshalAs(UnmanagedType.LPWStr)] string pszDeviceName, int role);
  }

  [ComImport, Guid("870af99c-171d-4f9e-af0d-e63df40c2bc9")]
  class PolicyConfigClient {}

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
  }

  [DllImport("ole32.dll")]
  static extern int PropVariantClear(ref PROPVARIANT pvar);

  static string GetFriendlyName(IMMDevice dev) {
    IPropertyStore store;
    dev.OpenPropertyStore(0, out store);
    var pk = new PROPERTYKEY { fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), pid = 14 };
    PROPVARIANT pv;
    store.GetValue(ref pk, out pv);
    string name = pv.vt == 31 && pv.pwszVal != IntPtr.Zero ? Marshal.PtrToStringUni(pv.pwszVal) : "";
    PropVariantClear(ref pv);
    return name ?? "";
  }

  public static Dictionary<string, object> ListAll() {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    var res = new Dictionary<string, object>();
    foreach (var pair in new[] { Tuple.Create("render", 0), Tuple.Create("capture", 1) }) {
      string defId = "";
      try {
        IMMDevice defDev;
        if (en.GetDefaultAudioEndpoint(pair.Item2, 0, out defDev) == 0 && defDev != null) defDev.GetId(out defId);
      } catch {}
      IMMDeviceCollection col;
      en.EnumAudioEndpoints(pair.Item2, 1, out col);
      uint count = 0;
      col.GetCount(out count);
      var list = new List<Dictionary<string, object>>();
      for (uint i = 0; i < count; i++) {
        IMMDevice d;
        col.Item(i, out d);
        string id; d.GetId(out id);
        list.Add(new Dictionary<string, object> {
          { "id", id },
          { "name", GetFriendlyName(d) },
          { "isDefault", id == defId }
        });
      }
      res[pair.Item1] = list;
    }
    try {
      IMMDevice defOut;
      if (en.GetDefaultAudioEndpoint(0, 0, out defOut) == 0 && defOut != null) {
        Guid volIid = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        object obj;
        if (defOut.Activate(ref volIid, 23, IntPtr.Zero, out obj) == 0 && obj != null) {
          var vol = (IAudioEndpointVolume)obj;
          float scalar = 0; bool muted = false;
          vol.GetMasterVolumeLevelScalar(out scalar);
          vol.GetMute(out muted);
          res["volume"] = (int)Math.Round(scalar * 100);
          res["muted"] = muted;
        }
      }
    } catch {}
    return res;
  }

  public static Dictionary<string, object> SwitchDefault(int flow, string query) {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDeviceCollection col;
    en.EnumAudioEndpoints(flow, 1, out col);
    uint count = 0; col.GetCount(out count);
    string q = (query ?? "").Trim().ToLowerInvariant();
    string bestId = null, bestName = null;
    for (uint i = 0; i < count; i++) {
      IMMDevice d; col.Item(i, out d);
      string id; d.GetId(out id);
      string name = GetFriendlyName(d);
      if (name.ToLowerInvariant().Contains(q) || id.ToLowerInvariant() == q) {
        bestId = id; bestName = name; break;
      }
    }
    if (bestId == null) return new Dictionary<string, object> { { "ok", false }, { "error", "device_not_found" } };
    var pc = (IPolicyConfig)(new PolicyConfigClient());
    pc.SetDefaultEndpoint(bestId, 0);
    pc.SetDefaultEndpoint(bestId, 1);
    pc.SetDefaultEndpoint(bestId, 2);
    return new Dictionary<string, object> { { "ok", true }, { "id", bestId }, { "name", bestName }, { "flow", flow == 1 ? "capture" : "render" } };
  }

  public static Dictionary<string, object> SetVol(int level, int mutedFlag) {
    var en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice defOut;
    en.GetDefaultAudioEndpoint(0, 0, out defOut);
    Guid volIid = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
    object obj;
    defOut.Activate(ref volIid, 23, IntPtr.Zero, out obj);
    var vol = (IAudioEndpointVolume)obj;
    Guid ctx = Guid.Empty;
    if (level >= 0 && level <= 100) vol.SetMasterVolumeLevelScalar(level / 100.0f, ref ctx);
    if (mutedFlag >= 0) vol.SetMute(mutedFlag == 1, ref ctx);
    float scalar = 0; bool isMuted = false;
    vol.GetMasterVolumeLevelScalar(out scalar);
    vol.GetMute(out isMuted);
    return new Dictionary<string, object> { { "ok", true }, { "volume", (int)Math.Round(scalar * 100) }, { "muted", isMuted } };
  }
}
'@
Add-Type -TypeDefinition $code -Language CSharp | Out-Null
if ($Action -eq 'list') {
  $out = [SkyfallAudio]::ListAll()
  $out['ok'] = $true
  $out | ConvertTo-Json -Depth 4 -Compress
} elseif ($Action -eq 'switch') {
  $f = if ($Flow -eq 'capture') { 1 } else { 0 }
  [SkyfallAudio]::SwitchDefault($f, $Query) | ConvertTo-Json -Depth 4 -Compress
} elseif ($Action -eq 'volume') {
  [SkyfallAudio]::SetVol($Level, -1) | ConvertTo-Json -Depth 4 -Compress
} elseif ($Action -eq 'mute') {
  [SkyfallAudio]::SetVol(-1, $Muted) | ConvertTo-Json -Depth 4 -Compress
} else {
  @{ ok = $false; error = 'unknown_audio_action' } | ConvertTo-Json -Compress
}
`;

class AudioController {
  constructor({ runner = null, scriptDir = null } = {}) {
    this.runner = runner;
    this.scriptPath = scriptDir ? path.join(scriptDir, "skyfall-audio-helper.ps1") : null;
  }

  _ensureScript() {
    if (!this.scriptPath) return null;
    fs.mkdirSync(path.dirname(this.scriptPath), { recursive: true });
    if (!fs.existsSync(this.scriptPath)) {
      fs.writeFileSync(this.scriptPath, AUDIO_PS_SCRIPT, "utf8");
    }
    return this.scriptPath;
  }

  async _run({ action, flow = "render", query = "", level = -1, muted = -1 }) {
    if (typeof this.runner === "function") {
      return this.runner({ action, flow, query, level, muted });
    }
    if (process.platform !== "win32") {
      return { ok: false, error: "windows_only" };
    }
    const script = this._ensureScript();
    return new Promise((resolve) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          script,
          "-Action",
          String(action),
          "-Flow",
          String(flow),
          "-Query",
          String(query).slice(0, 120),
          "-Level",
          String(level),
          "-Muted",
          String(muted),
        ],
        { windowsHide: true, timeout: 6000 },
        (err, stdout) => {
          if (err) {
            return resolve({ ok: false, error: String(err.message || "audio_helper_failed") });
          }
          try {
            const parsed = JSON.parse(String(stdout || "").trim());
            resolve(parsed && typeof parsed === "object" ? parsed : { ok: false, error: "invalid_audio_json" });
          } catch {
            resolve({ ok: false, error: "invalid_audio_output" });
          }
        }
      );
    });
  }

  list() {
    return this._run({ action: "list" });
  }

  switchDevice(flow, query) {
    return this._run({ action: "switch", flow: flow === "capture" ? "capture" : "render", query });
  }

  setVolume(level) {
    return this._run({ action: "volume", level: Math.max(0, Math.min(100, Math.round(Number(level) || 0))) });
  }

  setMute(muted) {
    return this._run({ action: "mute", muted: muted ? 1 : 0 });
  }
}

// =============================================================================
// Secret-Safe Clipboard Intelligence Engine
// =============================================================================

function looksLikeSecret(text) {
  return SECRET_CLIPBOARD_RX.test(String(text || ""));
}

class ClipboardEngine {
  constructor({ clipboard = null, maxItems = 20, isShielded = () => false } = {}) {
    this.clipboard = clipboard;
    this.maxItems = maxItems;
    this.isShielded = isShielded;
    this.history = [];
    this._lastText = "";
    this._timer = null;
    this._relaySuspended = false;
  }

  setRelaySuspended(flag) {
    this._relaySuspended = Boolean(flag);
    if (this._relaySuspended) {
      this._lastText = "";
    }
  }

  startPolling(intervalMs = 2500) {
    if (this._timer || !this.clipboard) return;
    this._timer = setInterval(() => this.captureCurrent(), intervalMs);
    if (typeof this._timer.unref === "function") this._timer.unref();
  }

  stopPolling() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  captureCurrent() {
    if (!this.clipboard || this._relaySuspended || this.isShielded()) return null;
    try {
      const txt = String(this.clipboard.readText() || "");
      if (!txt.trim() || txt === this._lastText) return null;
      this._lastText = txt;
      if (looksLikeSecret(txt)) return null; // Never store secrets/tokens/pair codes!
      const clipped = txt.slice(0, 8000);
      this.history = this.history.filter((x) => x.text !== clipped);
      const entry = {
        text: clipped,
        preview: clipped.replace(/\s+/g, " ").slice(0, 120),
        length: clipped.length,
        at: new Date().toISOString(),
      };
      this.history.unshift(entry);
      if (this.history.length > this.maxItems) this.history.length = this.maxItems;
      return entry;
    } catch {
      return null;
    }
  }

  readText() {
    if (!this.clipboard) return "";
    try {
      return String(this.clipboard.readText() || "");
    } catch {
      return "";
    }
  }

  writeText(text) {
    if (!this.clipboard) return false;
    try {
      this.clipboard.writeText(String(text || ""));
      this._lastText = String(text || "");
      return true;
    } catch {
      return false;
    }
  }

  run(action, { index = 1 } = {}) {
    this.captureCurrent();
    const act = String(action || "history").toLowerCase();
    if (act === "history" || act === "list") {
      return {
        ok: true,
        count: this.history.length,
        items: this.history.map((h, i) => ({ index: i + 1, preview: h.preview, length: h.length, at: h.at })),
      };
    }
    if (act === "clear") {
      this.history = [];
      return { ok: true, cleared: true, reply: "Cleared Skyfall clipboard history." };
    }
    if (act === "select" || act === "restore") {
      const idx = Math.max(1, Number(index) || 1) - 1;
      const item = this.history[idx];
      if (!item) return { ok: false, error: "clipboard_item_not_found" };
      this.writeText(item.text);
      return { ok: true, restored: idx + 1, preview: item.preview, reply: `Restored clipboard item #${idx + 1}.` };
    }

    const current = this.readText();
    if (!current.trim()) return { ok: false, error: "clipboard_empty", reply: "Clipboard is empty." };
    if (looksLikeSecret(current)) {
      return { ok: false, error: "secret_protected", reply: "Skipped clipboard transform because it looks like a credential." };
    }

    if (act === "clean") {
      // Trim trailing whitespace, normalize CRLF, strip common tracking params (utm_*, fbclid, gclid)
      let cleaned = current
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trimEnd())
        .join("\n")
        .trim();
      cleaned = cleaned.replace(/https?:\/\/[^\s]+/g, (rawUrl) => {
        try {
          const u = new URL(rawUrl);
          for (const k of [...u.searchParams.keys()]) {
            if (/^(?:utm_|fbclid$|gclid$|mc_eid$|ref_src$)/i.test(k)) u.searchParams.delete(k);
          }
          return u.toString();
        } catch {
          return rawUrl;
        }
      });
      this.writeText(cleaned);
      return { ok: true, length: cleaned.length, preview: cleaned.slice(0, 120), reply: "Cleaned clipboard text and stripped tracking parameters." };
    }

    if (act === "json_pretty") {
      try {
        const pretty = JSON.stringify(JSON.parse(current), null, 2);
        this.writeText(pretty);
        return { ok: true, length: pretty.length, reply: `Formatted valid JSON (${pretty.split("\n").length} lines) onto clipboard.` };
      } catch {
        return { ok: false, error: "invalid_json", reply: "Clipboard does not contain valid JSON." };
      }
    }

    if (act === "extract_urls") {
      const urls = [...new Set(current.match(/https?:\/\/[^\s"'<>)\]]+/g) || [])];
      if (!urls.length) return { ok: false, error: "no_urls_found", reply: "No URLs found in clipboard." };
      this.writeText(urls.join("\n"));
      return { ok: true, urls, count: urls.length, reply: `Extracted ${urls.length} unique URL${urls.length === 1 ? "" : "s"} onto clipboard.` };
    }

    if (act === "word_count") {
      const words = current.trim().split(/\s+/).filter(Boolean).length;
      const lines = current.split(/\r?\n/).length;
      return { ok: true, words, chars: current.length, lines, reply: `Clipboard has ${words} words, ${lines} lines, ${current.length} characters.` };
    }

    return { ok: false, error: `Unknown clipboard action: ${act}` };
  }
}

// =============================================================================
// Lightweight Safe Background Routine Scheduler (15s tick, 0% idle GPU)
// =============================================================================

const UNSAFE_ROUTINE_RX = /\b(?:shell|ps|powershell|!|delete|remove|trash|format|wipe|pay|buy|send|post|publish|submit)\b/i;

class RoutineScheduler {
  constructor({ userDataDir, onRunCommand }) {
    this.filePath = path.join(userDataDir, "skyfall-routines.json");
    fs.mkdirSync(userDataDir, { recursive: true });
    this.onRunCommand = onRunCommand;
    this.routines = this._load();
    this._timer = null;
  }

  _load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (Array.isArray(parsed)) return parsed;
    } catch {}
    return [];
  }

  _save() {
    fs.writeFileSync(this.filePath, JSON.stringify(this.routines, null, 2), { mode: 0o600 });
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this.tick(), 15000);
    if (typeof this._timer.unref === "function") this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  list() {
    return this.routines.map((r) => ({ ...r }));
  }

  create({ name, command, intervalMin = 30, enabled = true }) {
    const cleanCmd = String(command || "").trim();
    if (!cleanCmd || cleanCmd.length > 240) throw new Error("Routine command must be 1..240 chars");
    if (UNSAFE_ROUTINE_RX.test(cleanCmd)) {
      throw new Error("Background routines only allow safe zero-token local commands (no shell/delete/send/pay)");
    }
    const cleanName = String(name || cleanCmd.slice(0, 32)).trim().toLowerCase().slice(0, 48);
    const interval = Math.max(1, Math.min(1440, Math.round(Number(intervalMin) || 30)));
    const now = Date.now();
    const item = {
      name: cleanName,
      command: cleanCmd,
      intervalMin: interval,
      enabled: Boolean(enabled),
      lastRunAt: null,
      nextRunAt: now + interval * 60000,
      runCount: 0,
      lastOk: null,
    };
    const idx = this.routines.findIndex((r) => r.name === cleanName);
    if (idx >= 0) this.routines[idx] = item;
    else this.routines.push(item);
    this._save();
    return item;
  }

  setEnabled(name, enabled) {
    const clean = String(name || "").trim().toLowerCase();
    const item = this.routines.find((r) => r.name === clean);
    if (!item) return null;
    item.enabled = Boolean(enabled);
    if (item.enabled) item.nextRunAt = Date.now() + item.intervalMin * 60000;
    this._save();
    return { ...item };
  }

  delete(name) {
    const clean = String(name || "").trim().toLowerCase();
    this.routines = this.routines.filter((r) => r.name !== clean);
    this._save();
    return this.list();
  }

  async runNow(name) {
    const clean = String(name || "").trim().toLowerCase();
    const item = this.routines.find((r) => r.name === clean);
    if (!item) return { ok: false, error: "routine_not_found" };
    return this._executeRoutine(item);
  }

  async _executeRoutine(item) {
    const now = Date.now();
    item.lastRunAt = new Date(now).toISOString();
    item.nextRunAt = now + item.intervalMin * 60000;
    item.runCount = (Number(item.runCount) || 0) + 1;
    try {
      const res = this.onRunCommand ? await this.onRunCommand(item.command) : { ok: true };
      item.lastOk = Boolean(res && res.ok);
      this._save();
      return { ok: item.lastOk, routine: item.name, result: res };
    } catch (err) {
      item.lastOk = false;
      this._save();
      return { ok: false, routine: item.name, error: String((err && err.message) || err) };
    }
  }

  async tick(now = Date.now()) {
    const ran = [];
    for (const item of this.routines) {
      if (!item.enabled) continue;
      if (now >= (Number(item.nextRunAt) || 0)) {
        ran.push(await this._executeRoutine(item));
      }
    }
    return ran;
  }
}

// =============================================================================
// Hardware-Safe Frame Diff Gate (skips identical frames -> 0 tokens & 0 RX 580 waste)
// =============================================================================

class FrameDiffGate {
  constructor({ threshold = 0.012, maxSkipMs = 4500 } = {}) {
    this.threshold = threshold;
    this.maxSkipMs = maxSkipMs;
    this._lastSample = null;
    this._lastSentAt = 0;
    this.skippedCount = 0;
    this.sentCount = 0;
  }

  _downsample(buf) {
    const len = buf ? buf.length : 0;
    if (!len) return null;
    const sampleSize = 512;
    const out = new Uint8Array(sampleSize);
    const step = Math.max(1, Math.floor(len / sampleSize));
    for (let i = 0; i < sampleSize; i++) {
      out[i] = buf[(i * step) % len];
    }
    return out;
  }

  shouldSend(buf, now = Date.now()) {
    const sample = this._downsample(buf);
    if (!sample) return false;
    if (!this._lastSample || now - this._lastSentAt >= this.maxSkipMs) {
      this._lastSample = sample;
      this._lastSentAt = now;
      this.sentCount++;
      return true;
    }
    let diff = 0;
    for (let i = 0; i < sample.length; i++) {
      if (Math.abs(sample[i] - this._lastSample[i]) > 6) diff++;
    }
    const ratio = diff / sample.length;
    if (ratio < this.threshold) {
      this.skippedCount++;
      return false;
    }
    this._lastSample = sample;
    this._lastSentAt = now;
    this.sentCount++;
    return true;
  }

  reset() {
    this._lastSample = null;
    this._lastSentAt = 0;
  }

  stats() {
    return { sent: this.sentCount, skipped: this.skippedCount };
  }
}

/**
 * Hardware-safe On-Demand Lane 4 Capture Pump.
 *
 * When Skyfall Desktop runs quietly in the background (floating bar hidden),
 * no renderer capture loop runs (0% idle GPU, 0 idle frames). The moment an
 * action escalates to Lane 4 Vision, this pump captures a single password-masked
 * frame immediately (`captureOnce({ force: true })`), then ticks via recursive
 * `setTimeout` (never overlapping) through `FrameDiffGate` ONLY while the Lane 4
 * task remains active, and stops cleanly on completion, error, stop, or quit.
 */
class OnDemandCapturePump {
  constructor({
    captureFrame,
    sendFrame,
    isActive,
    isShielded = () => false,
    hasRecentRendererFrame = () => false,
    getIntervalMs = () => 750,
    diffGate = null,
  } = {}) {
    this.captureFrame = captureFrame;
    this.sendFrame = sendFrame;
    this.isActive = isActive || (() => false);
    this.isShielded = isShielded;
    this.hasRecentRendererFrame = hasRecentRendererFrame;
    this.getIntervalMs = getIntervalMs;
    this.diffGate = diffGate;
    this._timer = null;
    this._inFlight = false;
    this.running = false;
    this.framesCaptured = 0;
    this.framesSent = 0;
    this.framesSkipped = 0;
  }

  async captureOnce({ force = false } = {}) {
    if (this._inFlight) return { ok: false, skipped: "in_flight" };
    if (!this.isActive()) return { ok: false, skipped: "inactive" };
    if (this.isShielded && this.isShielded()) return { ok: false, skipped: "shielded" };
    if (!force && this.hasRecentRendererFrame && this.hasRecentRendererFrame()) {
      return { ok: true, sent: false, skipped: "renderer_active" };
    }
    this._inFlight = true;
    try {
      const shot = await this.captureFrame();
      if (!shot || !shot.ok || !shot.jpegBase64) {
        return { ok: false, skipped: shot && shot.shielded ? "shielded" : "unavailable" };
      }
      const buf = Buffer.from(shot.jpegBase64, "base64");
      if (buf.length < 16) return { ok: false, skipped: "empty" };
      this.framesCaptured++;
      if (this.diffGate) {
        if (force) {
          this.diffGate.reset();
          this.diffGate.shouldSend(buf);
        } else if (!this.diffGate.shouldSend(buf)) {
          this.framesSkipped++;
          return { ok: true, sent: false, skipped: "unchanged" };
        }
      }
      if (!this.isActive() || (this.isShielded && this.isShielded())) {
        return { ok: false, skipped: "aborted_mid_capture" };
      }
      const seq = this.sendFrame(buf, shot);
      this.framesSent++;
      return { ok: true, sent: true, seq, width: shot.width, height: shot.height };
    } finally {
      this._inFlight = false;
    }
  }

  start() {
    if (this.running) return;
    if (!this.isActive()) return;
    this.running = true;
    const scheduleNext = () => {
      if (!this.running) return;
      const ms = Math.max(250, Number(this.getIntervalMs ? this.getIntervalMs() : 750) || 750);
      this._timer = setTimeout(async () => {
        this._timer = null;
        if (!this.running) return;
        if (!this.isActive()) {
          this.stop();
          return;
        }
        try {
          await this.captureOnce({ force: false });
        } catch {}
        if (this.running && this.isActive()) scheduleNext();
        else this.stop();
      }, ms);
      if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
    };
    scheduleNext();
  }

  stop() {
    this.running = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this.diffGate) {
      this.diffGate.reset();
    }
  }

  stats() {
    return {
      running: this.running,
      inFlight: this._inFlight,
      framesCaptured: this.framesCaptured,
      framesSent: this.framesSent,
      framesSkipped: this.framesSkipped,
    };
  }
}

module.exports = {
  WorkspaceManager,
  AudioController,
  ClipboardEngine,
  RoutineScheduler,
  FrameDiffGate,
  OnDemandCapturePump,
  BUILTIN_WORKSPACES,
  looksLikeSecret,
  sanitizeSnapshotUrl,
  computeSlotRect,
};
