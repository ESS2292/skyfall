using System;
using System.Collections.Generic;
using System.Diagnostics;
using Drawing = System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

namespace SkyfallUia
{
    internal static class NativeWin32
    {
        [DllImport("user32.dll")]
        internal static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        internal static extern int GetWindowThreadProcessId(IntPtr hWnd, out int processId);

        [DllImport("user32.dll")]
        internal static extern bool IsWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool IsWindowEnabled(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool IsZoomed(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

        [DllImport("user32.dll")]
        internal static extern bool GetWindowPlacement(IntPtr hWnd, ref WINDOWPLACEMENT lpwndpl);

        [DllImport("user32.dll")]
        internal static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetAncestor(IntPtr hWnd, uint gaFlags);

        [DllImport("user32.dll")]
        internal static extern IntPtr WindowFromPoint(POINT pt);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        internal static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll")]
        internal static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);

        [DllImport("user32.dll")]
        internal static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool BringWindowToTop(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        internal static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll")]
        internal static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

        [DllImport("kernel32.dll")]
        internal static extern uint GetCurrentThreadId();

        [DllImport("user32.dll")]
        internal static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        internal static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("user32.dll")]
        internal static extern int GetWindowLong(IntPtr hWnd, int nIndex);

        [DllImport("dwmapi.dll")]
        internal static extern int DwmGetWindowAttribute(IntPtr hwnd, int dwAttribute, out int pvAttribute, int cbAttribute);

        internal delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        internal static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        internal static extern IntPtr CreateCompatibleDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        internal static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        internal static extern IntPtr CreateCompatibleBitmap(IntPtr hdc, int nWidth, int nHeight);

        [DllImport("gdi32.dll")]
        internal static extern IntPtr SelectObject(IntPtr hdc, IntPtr hgdiobj);

        [DllImport("gdi32.dll")]
        internal static extern bool DeleteObject(IntPtr hObject);

        [DllImport("gdi32.dll")]
        internal static extern int SetStretchBltMode(IntPtr hdc, int iStretchMode);

        [DllImport("gdi32.dll")]
        internal static extern bool StretchBlt(IntPtr hdcDest, int nXOriginDest, int nYOriginDest, int nWidthDest, int nHeightDest, IntPtr hdcSrc, int nXOriginSrc, int nYOriginSrc, int nWidthSrc, int nHeightSrc, uint dwRop);

        [DllImport("gdi32.dll")]
        internal static extern bool BitBlt(IntPtr hdcDest, int nXDest, int nYDest, int nWidth, int nHeight, IntPtr hdcSrc, int nXSrc, int nYSrc, uint dwRop);

        internal delegate IntPtr LowLevelInputProc(int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern IntPtr SetWindowsHookEx(int idHook, LowLevelInputProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", SetLastError = true)]
        internal static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll")]
        internal static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        internal static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

        [DllImport("user32.dll")]
        internal static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        internal static extern IntPtr GetModuleHandle(string lpModuleName);

        [StructLayout(LayoutKind.Sequential)]
        internal struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public POINT pt;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct KBDLLHOOKSTRUCT
        {
            public uint vkCode;
            public uint scanCode;
            public uint flags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct MSLLHOOKSTRUCT
        {
            public POINT pt;
            public uint mouseData;
            public uint flags;
            public uint time;
            public UIntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct RECT
        {
            public int Left;
            public int Top;
            public int Right;
            public int Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct WINDOWPLACEMENT
        {
            public int length;
            public int flags;
            public int showCmd;
            public POINT ptMinPosition;
            public POINT ptMaxPosition;
            public RECT rcNormalPosition;
        }
    }

    internal sealed class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 12 * 1024 * 1024 };
        private static readonly TreeWalker Walker = TreeWalker.ControlViewWalker;

        private static string _lastWindowId = "";
        private static IntPtr _lastHwnd = IntPtr.Zero;
        private static int _lastPid = 0;
        private static Dictionary<int, AutomationElement> _lastElements = new Dictionary<int, AutomationElement>();
        private static List<Dictionary<string, object>> _lastElementRows = new List<Dictionary<string, object>>();
        private static List<Dictionary<string, object>> _allElementRows = new List<Dictionary<string, object>>();
        private static OcrEngine _ocrEngine = null;
        private static bool _ocrInitTried = false;
        private static ImageCodecInfo _jpegCodec = null;

        // Low-level OS physical input monitor (WH_KEYBOARD_LL=13, WH_MOUSE_LL=14)
        // Distinguishes synthetic SendInput (LLKHF_INJECTED=0x10 / LLMHF_INJECTED=0x01 / SKYFALL_SIG=0x534B5946)
        // from genuine hardware input without ever storing keycodes.
        private const ulong SkyfallInputSignature = 0x534B5946UL;
        private static readonly object _hookLock = new object();
        private static Thread _hookThread = null;
        private static uint _hookThreadId = 0;
        private static volatile bool _hookArmed = false;
        private static long _physSeq = 0;
        private static long _synthIgnoredSeq = 0;
        private static string _lastPhysKind = "";
        private static long _lastPhysAtMs = 0;
        private static long _lastPhysUtcTicks = 0;
        private static int _lastPhysX = 0;
        private static int _lastPhysY = 0;

        private static long UtcTicksToEpochUs(long utcTicks)
        {
            const long UnixEpochTicks = 621355968000000000L;
            return utcTicks > UnixEpochTicks ? (utcTicks - UnixEpochTicks) / 10L : 0L;
        }
        private static NativeWin32.LowLevelInputProc _kbdProcDelegate;
        private static NativeWin32.LowLevelInputProc _mouseProcDelegate;

        private static bool IsPhysicalKeyboardEvent(uint flags, ulong extraInfo)
        {
            const uint LLKHF_INJECTED = 0x10;
            const uint LLKHF_LOWER_IL_INJECTED = 0x02;
            if ((flags & (LLKHF_INJECTED | LLKHF_LOWER_IL_INJECTED)) != 0) return false;
            if (extraInfo == SkyfallInputSignature) return false;
            return true;
        }

        private static bool IsPhysicalMouseEvent(uint flags, ulong extraInfo)
        {
            const uint LLMHF_INJECTED = 0x01;
            const uint LLMHF_LOWER_IL_INJECTED = 0x02;
            if ((flags & (LLMHF_INJECTED | LLMHF_LOWER_IL_INJECTED)) != 0) return false;
            if (extraInfo == SkyfallInputSignature) return false;
            return true;
        }

        private static IntPtr LowLevelKbdCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && _hookArmed)
            {
                try
                {
                    int msg = wParam.ToInt32();
                    // WM_KEYDOWN=0x0100, WM_SYSKEYDOWN=0x0104
                    if (msg == 0x0100 || msg == 0x0104)
                    {
                        var info = (NativeWin32.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(NativeWin32.KBDLLHOOKSTRUCT));
                        if (IsPhysicalKeyboardEvent(info.flags, info.dwExtraInfo.ToUInt64()))
                        {
                            // Never store vkCode (zero keylogging); only note modifier vs key tap
                            bool isMod = info.vkCode == 0x10 || info.vkCode == 0x11 || info.vkCode == 0x12 ||
                                         info.vkCode == 0x5B || info.vkCode == 0x5C ||
                                         (info.vkCode >= 0xA0 && info.vkCode <= 0xA5);
                            _lastPhysKind = isMod ? "physical_modifier" : "physical_keyboard";
                            _lastPhysAtMs = _procClock.ElapsedMilliseconds;
                            Interlocked.Exchange(ref _lastPhysUtcTicks, DateTime.UtcNow.Ticks);
                            Interlocked.Increment(ref _physSeq);
                        }
                        else
                        {
                            Interlocked.Increment(ref _synthIgnoredSeq);
                        }
                    }
                }
                catch { }
            }
            return NativeWin32.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }

        private static IntPtr LowLevelMouseCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && _hookArmed)
            {
                try
                {
                    int msg = wParam.ToInt32();
                    var info = (NativeWin32.MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(NativeWin32.MSLLHOOKSTRUCT));
                    if (IsPhysicalMouseEvent(info.flags, info.dwExtraInfo.ToUInt64()))
                    {
                        // Clicks: WM_LBUTTONDOWN=0x0201, WM_RBUTTONDOWN=0x0204, WM_MBUTTONDOWN=0x0207
                        if (msg == 0x0201 || msg == 0x0204 || msg == 0x0207)
                        {
                            _lastPhysKind = "physical_mouse_click";
                            _lastPhysX = info.pt.X;
                            _lastPhysY = info.pt.Y;
                            _lastPhysAtMs = _procClock.ElapsedMilliseconds;
                            Interlocked.Exchange(ref _lastPhysUtcTicks, DateTime.UtcNow.Ticks);
                            Interlocked.Increment(ref _physSeq);
                        }
                        else if (msg == 0x020A || msg == 0x020E)
                        {
                            _lastPhysKind = "physical_mouse_wheel";
                            _lastPhysX = info.pt.X;
                            _lastPhysY = info.pt.Y;
                            _lastPhysAtMs = _procClock.ElapsedMilliseconds;
                            Interlocked.Exchange(ref _lastPhysUtcTicks, DateTime.UtcNow.Ticks);
                            Interlocked.Increment(ref _physSeq);
                        }
                        else if (msg == 0x0200)
                        {
                            _lastPhysX = info.pt.X;
                            _lastPhysY = info.pt.Y;
                            if (string.IsNullOrEmpty(_lastPhysKind)) _lastPhysKind = "physical_mouse_move";
                            _lastPhysAtMs = _procClock.ElapsedMilliseconds;
                            Interlocked.Exchange(ref _lastPhysUtcTicks, DateTime.UtcNow.Ticks);
                            Interlocked.Increment(ref _physSeq);
                        }
                    }
                    else
                    {
                        Interlocked.Increment(ref _synthIgnoredSeq);
                    }
                }
                catch { }
            }
            return NativeWin32.CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
        }

        private static void EnsurePhysicalHookStarted()
        {
            lock (_hookLock)
            {
                if (_hookThread != null && _hookThread.IsAlive) return;
                var ready = new ManualResetEventSlim(false);
                _hookThread = new Thread(() =>
                {
                    _hookThreadId = NativeWin32.GetCurrentThreadId();
                    _kbdProcDelegate = new NativeWin32.LowLevelInputProc(LowLevelKbdCallback);
                    _mouseProcDelegate = new NativeWin32.LowLevelInputProc(LowLevelMouseCallback);
                    IntPtr hMod = NativeWin32.GetModuleHandle(null);
                    IntPtr hKbd = NativeWin32.SetWindowsHookEx(13 /* WH_KEYBOARD_LL */, _kbdProcDelegate, hMod, 0);
                    IntPtr hMouse = NativeWin32.SetWindowsHookEx(14 /* WH_MOUSE_LL */, _mouseProcDelegate, hMod, 0);
                    ready.Set();
                    try
                    {
                        NativeWin32.MSG msg;
                        while (NativeWin32.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                        {
                            if (msg.message == 0x0012 /* WM_QUIT */) break;
                        }
                    }
                    finally
                    {
                        if (hKbd != IntPtr.Zero) NativeWin32.UnhookWindowsHookEx(hKbd);
                        if (hMouse != IntPtr.Zero) NativeWin32.UnhookWindowsHookEx(hMouse);
                    }
                });
                _hookThread.IsBackground = true;
                _hookThread.Name = "SkyfallPhysicalInputMonitor";
                _hookThread.Start();
                ready.Wait(1000);
            }
        }

        private static Dictionary<string, object> HandleTakeoverOp(Dictionary<string, object> req)
        {
            string mode = GetString(req, "mode");
            if (mode == "arm")
            {
                EnsurePhysicalHookStarted();
                _lastPhysKind = "";
                NativeWin32.POINT pt;
                if (NativeWin32.GetCursorPos(out pt))
                {
                    _lastPhysX = pt.X;
                    _lastPhysY = pt.Y;
                }
                _hookArmed = true;
                long baseline = Interlocked.Read(ref _physSeq);
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "armed", true },
                    { "baselineSeq", baseline },
                    { "syntheticIgnored", Interlocked.Read(ref _synthIgnoredSeq) },
                    { "x", _lastPhysX },
                    { "y", _lastPhysY }
                };
            }
            if (mode == "disarm")
            {
                _hookArmed = false;
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "armed", false },
                    { "physSeq", Interlocked.Read(ref _physSeq) },
                    { "syntheticIgnored", Interlocked.Read(ref _synthIgnoredSeq) }
                };
            }
            if (mode == "classify_flags")
            {
                uint kFlags = (uint)GetInt(req, "kbdFlags", 0);
                uint mFlags = (uint)GetInt(req, "mouseFlags", 0);
                ulong extra = (ulong)GetLong(req, "extraInfo", 0);
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "keyboardPhysical", IsPhysicalKeyboardEvent(kFlags, extra) },
                    { "mousePhysical", IsPhysicalMouseEvent(mFlags, extra) }
                };
            }
            long seq = Interlocked.Read(ref _physSeq);
            long ageMs = _lastPhysAtMs > 0 ? Math.Max(0, _procClock.ElapsedMilliseconds - _lastPhysAtMs) : -1;
            long lastUtcUs = UtcTicksToEpochUs(Interlocked.Read(ref _lastPhysUtcTicks));
            long probeUtcUs = UtcTicksToEpochUs(DateTime.UtcNow.Ticks);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "armed", _hookArmed },
                { "physSeq", seq },
                { "syntheticIgnored", Interlocked.Read(ref _synthIgnoredSeq) },
                { "lastKind", _lastPhysKind ?? "" },
                { "lastAgeMs", ageMs },
                { "lastPhysUtcUs", lastUtcUs },
                { "probeUtcUs", probeUtcUs },
                { "hookToProbeUs", lastUtcUs > 0 ? Math.Max(0L, probeUtcUs - lastUtcUs) : -1L },
                { "x", _lastPhysX },
                { "y", _lastPhysY }
            };
        }

        private static ImageCodecInfo GetJpegCodec()
        {
            if (_jpegCodec == null)
            {
                var encoders = ImageCodecInfo.GetImageEncoders();
                for (int i = 0; i < encoders.Length; i++)
                {
                    if (encoders[i].FormatID == ImageFormat.Jpeg.Guid)
                    {
                        _jpegCodec = encoders[i];
                        break;
                    }
                }
            }
            return _jpegCodec;
        }

        private static OcrEngine GetOcrEngine()
        {
            if (!_ocrInitTried)
            {
                _ocrInitTried = true;
                try { _ocrEngine = OcrEngine.TryCreateFromUserProfileLanguages(); } catch { _ocrEngine = null; }
            }
            return _ocrEngine;
        }

        private static T AwaitWinRt<T>(Windows.Foundation.IAsyncOperation<T> op, int timeoutMs = 3500)
        {
            using (var done = new ManualResetEventSlim(false))
            {
                op.Completed = (info, status) => done.Set();
                if (op.Status == Windows.Foundation.AsyncStatus.Started)
                {
                    if (!done.Wait(timeoutMs))
                    {
                        try { op.Cancel(); } catch { }
                        throw new TimeoutException("winrt_async_timeout");
                    }
                }
                if (op.Status == Windows.Foundation.AsyncStatus.Error)
                {
                    throw op.ErrorCode ?? new Exception("winrt_async_error");
                }
                return op.GetResults();
            }
        }

        private static void Main()
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            bool dpiOk = false;
            try
            {
                // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
                dpiOk = NativeWin32.SetThreadDpiAwarenessContext(new IntPtr(-4)) != IntPtr.Zero;
            }
            catch
            {
                dpiOk = false;
            }

            using (var writer = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true })
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    line = line.TrimStart('\uFEFF').Trim();
                    if (string.IsNullOrEmpty(line)) continue;
                    object reqId = null;
                    try
                    {
                        var req = Json.DeserializeObject(line) as Dictionary<string, object>;
                        if (req == null)
                        {
                            writer.WriteLine(Json.Serialize(new Dictionary<string, object> { { "ok", false }, { "error", "invalid_json" } }));
                            continue;
                        }
                        req.TryGetValue("id", out reqId);
                        string op = GetString(req, "op");
                        Dictionary<string, object> resp;
                        switch (op)
                        {
                            case "ping":
                                resp = new Dictionary<string, object>
                                {
                                    { "ok", true },
                                    { "version", "3.0" },
                                    { "pid", Process.GetCurrentProcess().Id },
                                    { "dpiAware", dpiOk },
                                    { "ocrAvailable", GetOcrEngine() != null },
                                    { "cursorPointAvailable", true },
                                    { "nativeCaptureAvailable", GetJpegCodec() != null }
                                };
                                break;
                            case "capture":
                                resp = HandleCapture(req);
                                break;
                            case "privacy_scan":
                                resp = HandlePrivacyScan(req);
                                break;
                            case "ocr":
                                resp = HandleOcr(req);
                                break;
                            case "windows":
                                resp = HandleWindows(req);
                                break;
                            case "window_state":
                            case "windowState":
                                resp = HandleWindowState(req);
                                break;
                            case "focus_app":
                                resp = HandleFocusApp(req);
                                break;
                            case "close_window":
                                resp = HandleCloseWindow(req);
                                break;
                            case "minimize_window":
                                resp = HandleMinimizeWindow(req);
                                break;
                            case "maximize_window":
                                resp = HandleMaximizeWindow(req);
                                break;
                            case "restore_window":
                            case "restoreWindow":
                                resp = HandleRestoreWindow(req);
                                break;
                            case "move_window":
                                resp = HandleMoveWindow(req);
                                break;
                            case "at_cursor":
                                resp = HandleAtCursor(req);
                                break;
                            case "snapshot":
                                resp = HandleSnapshot(req);
                                break;
                            case "find":
                                resp = HandleFind(req);
                                break;
                            case "focused":
                                resp = HandleFocused(req);
                                break;
                            case "set_focused_value":
                                resp = HandleSetFocusedValue(req);
                                break;
                            case "takeover":
                                resp = HandleTakeoverOp(req);
                                break;
                            case "hit":
                                resp = HandleHit(req);
                                break;
                            case "act":
                                resp = HandleAct(req);
                                break;
                            case "browser_tabs":
                            case "browserTabs":
                                resp = HandleBrowserTabs(req);
                                break;
                            case "close_browser_tabs":
                            case "closeBrowserTabs":
                                resp = HandleCloseBrowserTabs(req);
                                break;
                            case "select_browser_tab":
                            case "selectBrowserTab":
                                resp = HandleSelectBrowserTab(req);
                                break;
                            default:
                                resp = new Dictionary<string, object> { { "ok", false }, { "error", "unknown_op" } };
                                break;
                        }
                        if (reqId != null) resp["id"] = reqId;
                        writer.WriteLine(Json.Serialize(resp));
                    }
                    catch (Exception ex)
                    {
                        var err = new Dictionary<string, object>
                        {
                            { "ok", false },
                            { "error", ex.GetType().Name + ": " + Truncate(ex.Message, 160) }
                        };
                        if (reqId != null) err["id"] = reqId;
                        writer.WriteLine(Json.Serialize(err));
                    }
                }
            }
        }

        private static string GetString(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null ? v.ToString() : "";
        }

        private static int GetInt(Dictionary<string, object> d, string key, int fallback)
        {
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return fallback;
            try { return Convert.ToInt32(v); } catch { return fallback; }
        }

        private static long GetLong(Dictionary<string, object> d, string key, long fallback)
        {
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return fallback;
            try { return Convert.ToInt64(v); } catch { return fallback; }
        }

        private static bool GetBool(Dictionary<string, object> d, string key, bool fallback)
        {
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return fallback;
            try { return Convert.ToBoolean(v); } catch { return fallback; }
        }

        private static bool HasValue(Dictionary<string, object> d, string key)
        {
            object v;
            return d.TryGetValue(key, out v) && v != null;
        }

        private static List<int> GetIntList(Dictionary<string, object> d, string key)
        {
            var result = new List<int>();
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return result;
            var arr = v as Array;
            if (arr != null)
            {
                foreach (var item in arr)
                {
                    if (item == null) continue;
                    try { result.Add(Convert.ToInt32(item)); } catch { }
                }
                return result;
            }
            var list = v as System.Collections.IList;
            if (list != null)
            {
                foreach (var item in list)
                {
                    if (item == null) continue;
                    try { result.Add(Convert.ToInt32(item)); } catch { }
                }
            }
            return result;
        }

        private static string WindowClassName(IntPtr hwnd)
        {
            var sb = new StringBuilder(128);
            int n = NativeWin32.GetClassName(hwnd, sb, sb.Capacity);
            return n > 0 ? sb.ToString() : "";
        }

        private static string Truncate(string s, int max)
        {
            if (string.IsNullOrEmpty(s)) return "";
            s = s.Replace("\r", " ").Replace("\n", " ").Trim();
            return s.Length <= max ? s : s.Substring(0, max);
        }

        private static string Sha256Hex(string raw)
        {
            using (var sha = SHA256.Create())
            {
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(raw));
                var sb = new StringBuilder(hash.Length * 2);
                for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2"));
                return sb.ToString();
            }
        }

        private static string ElementId(AutomationElement el, string prefix)
        {
            try
            {
                int[] rid = el.GetRuntimeId();
                if (rid != null && rid.Length > 0)
                {
                    return Sha256Hex(prefix + ":" + string.Join(".", rid)).Substring(0, 24);
                }
            }
            catch { }
            return Sha256Hex(prefix + ":" + el.GetHashCode()).Substring(0, 24);
        }

        private sealed class ProcInfo
        {
            public string Name;
            public long StartTicks;
            public long CachedAtMs;
        }

        private static readonly Dictionary<int, ProcInfo> _procCache = new Dictionary<int, ProcInfo>();
        private static readonly Stopwatch _procClock = Stopwatch.StartNew();
        private const long ProcCacheTtlMs = 15000;

        private static string ProcessIdentity(int pid, IntPtr hwnd, out string procName)
        {
            procName = "";
            long startTicks = 0;
            long nowMs = _procClock.ElapsedMilliseconds;
            ProcInfo info;
            if (_procCache.TryGetValue(pid, out info) && nowMs - info.CachedAtMs < ProcCacheTtlMs)
            {
                procName = info.Name;
                startTicks = info.StartTicks;
            }
            else
            {
                try
                {
                    using (var p = Process.GetProcessById(pid))
                    {
                        procName = p.ProcessName ?? "";
                        try { startTicks = p.StartTime.Ticks; } catch { startTicks = 0; }
                    }
                }
                catch { }
                if (!string.IsNullOrEmpty(procName))
                {
                    if (_procCache.Count > 512) _procCache.Clear();
                    _procCache[pid] = new ProcInfo { Name = procName, StartTicks = startTicks, CachedAtMs = nowMs };
                }
            }
            return Sha256Hex(pid + ":" + startTicks + ":" + hwnd.ToInt64()).Substring(0, 32);
        }

        private static string WindowTitle(IntPtr hwnd)
        {
            var sb = new StringBuilder(192);
            int n = NativeWin32.GetWindowText(hwnd, sb, sb.Capacity);
            return n > 0 ? Truncate(sb.ToString(), 120) : "";
        }

        private static readonly HashSet<string> GhostProcessNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "tabtip",
            "textinputhost",
            "searchhost",
            "startmenuexperiencehost",
            "shellexperiencehost",
            "lockapp",
            "gamebarftserver"
        };

        private static readonly HashSet<string> GhostWindowTitles = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Program Manager",
            "Shell Handwriting Canvas",
            "Windows Input Experience",
            "Default IME",
            "MSCTFIME UI",
            "Text Input Application",
            "NVIDIA GeForce Overlay"
        };

        private static bool IsWindowCloaked(IntPtr hWnd)
        {
            try
            {
                int cloaked = 0;
                // DWMWA_CLOAKED = 14
                int hr = NativeWin32.DwmGetWindowAttribute(hWnd, 14, out cloaked, sizeof(int));
                return hr == 0 && cloaked != 0;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsToolWindowWithoutAppStyle(IntPtr hWnd)
        {
            try
            {
                const int GWL_EXSTYLE = -20;
                const int WS_EX_TOOLWINDOW = 0x00000080;
                const int WS_EX_APPWINDOW = 0x00040000;
                const int WS_EX_NOACTIVATE = 0x08000000;
                int ex = NativeWin32.GetWindowLong(hWnd, GWL_EXSTYLE);
                if ((ex & WS_EX_APPWINDOW) != 0) return false;
                return (ex & WS_EX_TOOLWINDOW) != 0 || (ex & WS_EX_NOACTIVATE) != 0;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsGhostShellWindow(IntPtr hWnd, string procName, string title)
        {
            if (string.IsNullOrEmpty(title) || GhostWindowTitles.Contains(title.Trim())) return true;
            if (!string.IsNullOrEmpty(procName) && GhostProcessNames.Contains(procName.Trim())) return true;
            if (IsWindowCloaked(hWnd)) return true;
            if (IsToolWindowWithoutAppStyle(hWnd)) return true;
            string cls = WindowClassName(hWnd);
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd" || cls == "IPTip_Main_Window")
            {
                return true;
            }
            return false;
        }

        private static bool DetectOwnedModalDialog(IntPtr targetHwnd, int targetPid)
        {
            if (targetHwnd == IntPtr.Zero || targetPid <= 0) return false;
            try
            {
                const uint GW_OWNER = 4;
                const uint GW_ENABLEDPOPUP = 6;
                IntPtr popup = NativeWin32.GetWindow(targetHwnd, GW_ENABLEDPOPUP);
                if (popup != IntPtr.Zero && popup != targetHwnd && NativeWin32.IsWindowVisible(popup))
                {
                    return true;
                }
                if (!NativeWin32.IsWindowEnabled(targetHwnd))
                {
                    bool foundOwned = false;
                    NativeWin32.EnumWindows((h, _) =>
                    {
                        if (h == targetHwnd || !NativeWin32.IsWindowVisible(h)) return true;
                        int pid;
                        NativeWin32.GetWindowThreadProcessId(h, out pid);
                        if (pid != targetPid) return true;
                        IntPtr owner = NativeWin32.GetWindow(h, GW_OWNER);
                        string cls = WindowClassName(h);
                        if (owner == targetHwnd || cls == "#32770")
                        {
                            foundOwned = true;
                            return false;
                        }
                        return true;
                    }, IntPtr.Zero);
                    if (foundOwned) return true;
                }
            }
            catch { }
            return false;
        }

        private static Dictionary<string, object> HandleWindowState(Dictionary<string, object> req)
        {
            long rawHwnd = GetLong(req, "hwnd", 0);
            int expectedPid = GetInt(req, "expectedPid", 0);
            string expectedWindowId = GetString(req, "expectedWindowId");
            if (rawHwnd <= 0)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "querySucceeded", false },
                    { "error", "invalid_hwnd" }
                };
            }
            IntPtr hWnd = new IntPtr(rawHwnd);
            IntPtr fgHwnd = NativeWin32.GetForegroundWindow();
            bool exists = NativeWin32.IsWindow(hWnd);
            if (!exists)
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "querySucceeded", true },
                    { "hwnd", rawHwnd },
                    { "exists", false },
                    { "visible", false },
                    { "minimized", false },
                    { "maximized", false },
                    { "restored", false },
                    { "normal", false },
                    { "state", "closed" },
                    { "pid", 0 },
                    { "handleReused", false },
                    { "hasModalDialog", false },
                    { "foregroundHwnd", fgHwnd.ToInt64() }
                };
            }

            int pid;
            NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
            if (pid <= 0)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "querySucceeded", false },
                    { "hwnd", rawHwnd },
                    { "error", "pid_lookup_failed" }
                };
            }

            string procName;
            string winId = ProcessIdentity(pid, hWnd, out procName);
            string title = WindowTitle(hWnd);
            bool visible = NativeWin32.IsWindowVisible(hWnd);
            bool iconic = NativeWin32.IsIconic(hWnd);
            bool zoomed = NativeWin32.IsZoomed(hWnd);
            var wp = new NativeWin32.WINDOWPLACEMENT();
            wp.length = Marshal.SizeOf(typeof(NativeWin32.WINDOWPLACEMENT));
            bool placementOk = NativeWin32.GetWindowPlacement(hWnd, ref wp);
            int showCmd = placementOk ? wp.showCmd : (iconic ? 2 : (zoomed ? 3 : 1));
            bool isMinimized = iconic || (placementOk && wp.showCmd == 2);
            bool isMaximized = !isMinimized && (zoomed || (placementOk && wp.showCmd == 3));
            bool isRestored = visible && !isMinimized && !isMaximized;

            NativeWin32.RECT r = new NativeWin32.RECT();
            bool rectOk = NativeWin32.GetWindowRect(hWnd, out r);
            int rw = rectOk ? (r.Right - r.Left) : 0;
            int rh = rectOk ? (r.Bottom - r.Top) : 0;

            bool pidMismatch = expectedPid > 0 && pid != expectedPid;
            bool winIdMismatch = !string.IsNullOrEmpty(expectedWindowId) && !string.Equals(expectedWindowId, winId, StringComparison.Ordinal);
            bool handleReused = pidMismatch || winIdMismatch;
            bool hasModal = visible && !handleReused && DetectOwnedModalDialog(hWnd, pid);

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "querySucceeded", true },
                { "hwnd", rawHwnd },
                { "exists", true },
                { "visible", visible },
                { "pid", pid },
                { "appName", procName ?? "" },
                { "title", title ?? "" },
                { "windowId", winId },
                { "foreground", hWnd == fgHwnd },
                { "foregroundHwnd", fgHwnd.ToInt64() },
                { "minimized", isMinimized },
                { "maximized", isMaximized },
                { "restored", isRestored },
                { "normal", isRestored },
                { "showCmd", showCmd },
                { "state", !visible ? "hidden" : (isMinimized ? "minimized" : (isMaximized ? "maximized" : "normal")) },
                { "handleReused", handleReused },
                { "hasModalDialog", hasModal },
                { "rect", new Dictionary<string, object> { { "x", r.Left }, { "y", r.Top }, { "w", rw }, { "h", rh } } }
            };
        }

        private static Dictionary<string, object> HandleWindows(Dictionary<string, object> req)
        {
            int selfPid = GetInt(req, "selfPid", 0);
            bool includeMinimized = GetBool(req, "includeMinimized", false);
            int maxWindows = Math.Max(16, Math.Min(256, GetInt(req, "maxWindows", 64)));
            IntPtr fgHwnd = NativeWin32.GetForegroundWindow();
            var list = new List<Dictionary<string, object>>();
            var seenPids = new HashSet<int>();
            bool truncated = false;
            bool enumOk = NativeWin32.EnumWindows((hWnd, _) =>
            {
                if (!NativeWin32.IsWindowVisible(hWnd)) return true;
                bool iconic = NativeWin32.IsIconic(hWnd);
                if (iconic && !includeMinimized) return true;
                int pid;
                NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
                if (pid <= 0 || pid == selfPid) return true;
                string title = WindowTitle(hWnd);
                if (string.IsNullOrEmpty(title)) return true;
                int w = 0;
                int h = 0;
                NativeWin32.RECT r = new NativeWin32.RECT();
                if (!iconic)
                {
                    if (!NativeWin32.GetWindowRect(hWnd, out r)) return true;
                    w = r.Right - r.Left;
                    h = r.Bottom - r.Top;
                    if (w < 80 || h < 60) return true;
                }

                string procName;
                string winId = ProcessIdentity(pid, hWnd, out procName);
                if (string.IsNullOrEmpty(procName)) return true;
                if (IsGhostShellWindow(hWnd, procName, title)) return true;

                if (list.Count >= maxWindows)
                {
                    truncated = true;
                    return false;
                }

                bool zoomed = !iconic && NativeWin32.IsZoomed(hWnd);
                var wp = new NativeWin32.WINDOWPLACEMENT();
                wp.length = Marshal.SizeOf(typeof(NativeWin32.WINDOWPLACEMENT));
                bool placementOk = NativeWin32.GetWindowPlacement(hWnd, ref wp);
                int showCmd = placementOk ? wp.showCmd : (iconic ? 2 : (zoomed ? 3 : 1));
                bool isMinimized = iconic || (placementOk && wp.showCmd == 2);
                bool isMaximized = !isMinimized && (zoomed || (placementOk && wp.showCmd == 3));
                bool isRestored = !isMinimized && !isMaximized;

                list.Add(new Dictionary<string, object>
                {
                    { "hwnd", hWnd.ToInt64() },
                    { "pid", pid },
                    { "appName", procName },
                    { "title", title },
                    { "windowId", winId },
                    { "foreground", hWnd == fgHwnd },
                    { "minimized", isMinimized },
                    { "maximized", isMaximized },
                    { "restored", isRestored },
                    { "normal", isRestored },
                    { "showCmd", showCmd },
                    { "state", isMinimized ? "minimized" : (isMaximized ? "maximized" : "normal") },
                    { "querySucceeded", true },
                    { "rect", new Dictionary<string, object> { { "x", r.Left }, { "y", r.Top }, { "w", w }, { "h", h } } }
                });
                seenPids.Add(pid);
                return true;
            }, IntPtr.Zero);

            if (!enumOk && !truncated)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "querySucceeded", false },
                    { "error", "enum_windows_failed" },
                    { "windows", new List<Dictionary<string, object>>() }
                };
            }

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "querySucceeded", true },
                { "truncated", truncated },
                { "complete", !truncated },
                { "foregroundHwnd", fgHwnd.ToInt64() },
                { "windows", list }
            };
        }

        private static bool ForceForegroundWindow(IntPtr targetHwnd)
        {
            if (targetHwnd == IntPtr.Zero) return false;
            IntPtr fgHwnd = NativeWin32.GetForegroundWindow();
            if (fgHwnd == targetHwnd)
            {
                if (NativeWin32.IsIconic(targetHwnd)) NativeWin32.ShowWindow(targetHwnd, 9 /* SW_RESTORE */);
                return true;
            }

            uint curThread = NativeWin32.GetCurrentThreadId();
            int fgPid;
            uint fgThread = fgHwnd != IntPtr.Zero ? (uint)NativeWin32.GetWindowThreadProcessId(fgHwnd, out fgPid) : 0;
            int targetPid;
            uint targetThread = (uint)NativeWin32.GetWindowThreadProcessId(targetHwnd, out targetPid);

            bool attachedFg = false;
            bool attachedTarget = false;
            try
            {
                if (fgThread != 0 && fgThread != curThread)
                {
                    attachedFg = NativeWin32.AttachThreadInput(curThread, fgThread, true);
                }
                if (targetThread != 0 && targetThread != curThread && targetThread != fgThread)
                {
                    attachedTarget = NativeWin32.AttachThreadInput(curThread, targetThread, true);
                }

                if (NativeWin32.IsIconic(targetHwnd))
                {
                    NativeWin32.ShowWindow(targetHwnd, 9 /* SW_RESTORE */);
                }
                else
                {
                    NativeWin32.ShowWindow(targetHwnd, 5 /* SW_SHOW */);
                }

                NativeWin32.BringWindowToTop(targetHwnd);
                bool ok = NativeWin32.SetForegroundWindow(targetHwnd);

                if (!ok && NativeWin32.GetForegroundWindow() != targetHwnd)
                {
                    // Gentle TOPMOST -> NOTOPMOST Z-order nudge for cross-monitor activation.
                    const uint SWP_NOMOVE = 0x0002;
                    const uint SWP_NOSIZE = 0x0001;
                    const uint SWP_SHOWWINDOW = 0x0040;
                    NativeWin32.SetWindowPos(targetHwnd, new IntPtr(-1), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
                    NativeWin32.SetWindowPos(targetHwnd, new IntPtr(-2), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
                    NativeWin32.BringWindowToTop(targetHwnd);
                    ok = NativeWin32.SetForegroundWindow(targetHwnd);
                }
                return ok || NativeWin32.GetForegroundWindow() == targetHwnd;
            }
            finally
            {
                if (attachedTarget) NativeWin32.AttachThreadInput(curThread, targetThread, false);
                if (attachedFg) NativeWin32.AttachThreadInput(curThread, fgThread, false);
            }
        }

        private static string NormalizeAppAlias(string query)
        {
            string q = (query ?? "").Trim().ToLowerInvariant();
            if (q == "google chrome") return "chrome";
            if (q == "microsoft edge" || q == "edge") return "msedge";
            if (q == "brave browser") return "brave";
            if (q == "mozilla firefox") return "firefox";
            if (q == "vs code" || q == "vscode" || q == "visual studio code") return "code";
            if (q == "file explorer" || q == "files") return "explorer";
            if (q == "calculator" || q == "calc") return "calculatorapp";
            if (q == "windows terminal" || q == "terminal") return "windowsterminal";
            if (q == "task manager") return "taskmgr";
            if (q == "settings" || q == "windows settings" || q == "system settings") return "systemsettings";
            if (q == "command prompt") return "cmd";
            if (q == "paint" || q == "ms paint") return "mspaint";
            return q;
        }

        private static Dictionary<string, object> HandleFocusApp(Dictionary<string, object> req)
        {
            string rawQuery = GetString(req, "query").Trim().ToLowerInvariant();
            string query = NormalizeAppAlias(rawQuery);
            long explicitHwnd = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);

            if (explicitHwnd > 0)
            {
                IntPtr target = new IntPtr(explicitHwnd);
                if (!NativeWin32.IsWindowVisible(target))
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_found" } };
                }
                int pid;
                NativeWin32.GetWindowThreadProcessId(target, out pid);
                string appName;
                ProcessIdentity(pid, target, out appName);
                string title = WindowTitle(target);
                bool verified = ForceForegroundWindow(target);
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "appName", appName },
                    { "title", title },
                    { "hwnd", target.ToInt64() },
                    { "foregroundVerified", verified }
                };
            }

            if (string.IsNullOrEmpty(query))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "empty_query" } };
            }

            IntPtr best = IntPtr.Zero;
            int bestScore = 0;
            string bestApp = "";
            string bestTitle = "";

            NativeWin32.EnumWindows((hWnd, _) =>
            {
                if (!NativeWin32.IsWindowVisible(hWnd)) return true;
                int pid;
                NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
                if (pid <= 0 || pid == selfPid) return true;
                string title = WindowTitle(hWnd);
                if (string.IsNullOrEmpty(title)) return true;

                bool iconic = NativeWin32.IsIconic(hWnd);
                if (!iconic)
                {
                    NativeWin32.RECT r;
                    if (!NativeWin32.GetWindowRect(hWnd, out r)) return true;
                    int w = r.Right - r.Left;
                    int h = r.Bottom - r.Top;
                    if (w < 80 || h < 60) return true;
                }

                string procName;
                ProcessIdentity(pid, hWnd, out procName);
                if (IsGhostShellWindow(hWnd, procName, title)) return true;
                string pLow = (procName ?? "").ToLowerInvariant();
                string tLow = title.ToLowerInvariant();

                int score = 0;
                if (pLow == query) score = 100;
                else if (pLow.Contains(query) || (!string.IsNullOrEmpty(rawQuery) && pLow.Contains(rawQuery))) score = 80;
                else if (tLow.Contains(rawQuery) || tLow.Contains(query)) score = 60;

                if (score > 0)
                {
                    if (!iconic) score += 5;
                    string cls = WindowClassName(hWnd);
                    if (cls == "Chrome_WidgetWin_1" && (pLow == "chrome" || pLow == "msedge" || pLow == "brave")) score += 5;
                }

                if (score > bestScore)
                {
                    bestScore = score;
                    best = hWnd;
                    bestApp = procName;
                    bestTitle = title;
                }
                return true;
            }, IntPtr.Zero);

            if (best == IntPtr.Zero)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_found" } };
            }
            bool fgVerified = ForceForegroundWindow(best);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "appName", bestApp },
                { "title", bestTitle },
                { "hwnd", best.ToInt64() },
                { "foregroundVerified", fgVerified }
            };
        }

        private sealed class BrowserTabInfo
        {
            public IntPtr Hwnd;
            public string Browser;
            public int Index;
            public string Title;
            public bool Selected;
            public double X;
            public double Y;
            public AutomationElement Element;

            public Dictionary<string, object> ToDict()
            {
                return new Dictionary<string, object>
                {
                    { "hwnd", Hwnd.ToInt64() },
                    { "browser", Browser },
                    { "index", Index },
                    { "title", Title },
                    { "selected", Selected }
                };
            }
        }

        private static string NormalizeBrowserFilter(string raw)
        {
            string b = (raw ?? "").Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(b) || b == "all" || b == "any") return "";
            if (b == "chrome" || b == "google chrome") return "chrome";
            if (b == "edge" || b == "msedge" || b == "microsoft edge") return "msedge";
            if (b == "brave" || b == "brave browser") return "brave";
            return b;
        }

        private static bool IsSupportedBrowserProcess(string procLow, string filter)
        {
            if (procLow != "chrome" && procLow != "msedge" && procLow != "brave") return false;
            if (!string.IsNullOrEmpty(filter) && procLow != filter) return false;
            return true;
        }

        private static string FastProcessName(int pid, Dictionary<int, string> cache)
        {
            string name;
            if (cache.TryGetValue(pid, out name)) return name;
            string procName;
            ProcessIdentity(pid, IntPtr.Zero, out procName);
            name = (procName ?? "").ToLowerInvariant();
            cache[pid] = name;
            return name;
        }

        private static bool IsSkippedBrowserSubtree(ControlType ct, string cls)
        {
            if (ct == ControlType.Document) return true;
            if (string.IsNullOrEmpty(cls)) return false;
            return cls == "Chrome_RenderWidgetHostHWND" ||
                   cls == "ContentsWebView" ||
                   cls == "ContentsContainer" ||
                   cls == "BookmarkBarView" ||
                   cls == "ToolbarView" ||
                   cls == "LocationBarView" ||
                   cls == "FindBarView" ||
                   cls == "InfoBarContainerView" ||
                   cls == "StatusBubble";
        }

        private static List<BrowserTabInfo> EnumerateWindowTabs(IntPtr hwnd, string browser)
        {
            var found = new List<BrowserTabInfo>();
            AutomationElement root;
            try
            {
                root = AutomationElement.FromHandle(hwnd);
            }
            catch
            {
                return found;
            }
            if (root == null) return found;

            var cache = new CacheRequest();
            cache.TreeScope = TreeScope.Element;
            cache.Add(AutomationElement.ControlTypeProperty);
            cache.Add(AutomationElement.ClassNameProperty);
            cache.Add(AutomationElement.NameProperty);
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(SelectionItemPattern.IsSelectedProperty);

            // Fast-path: walk shallow chrome frame skipping web contents & toolbars; stop once TabContainer yields tabs.
            var stack = new Stack<KeyValuePair<AutomationElement, int>>();
            stack.Push(new KeyValuePair<AutomationElement, int>(root, 0));

            int visited = 0;
            const int maxNodes = 400;
            while (stack.Count > 0 && visited < maxNodes)
            {
                var cur = stack.Pop();
                var parent = cur.Key;
                int depth = cur.Value;
                if (depth > 14) continue;

                AutomationElement child = null;
                try { child = Walker.GetFirstChild(parent, cache); } catch { continue; }

                int foundInParent = 0;
                var pending = new List<AutomationElement>();

                while (child != null && visited < maxNodes)
                {
                    visited++;
                    try
                    {
                        var info = child.Cached;
                        var ct = info.ControlType;
                        string cls = info.ClassName ?? "";

                        // STRICT: real Chromium browser tab items ONLY (ControlType == TabItem && ClassName == "Tab").
                        // Never matches web-page ARIA tabs (e.g. Gmail Primary/Social/Contacts).
                        if (ct == ControlType.TabItem && string.Equals(cls, "Tab", StringComparison.Ordinal))
                        {
                            var rect = info.BoundingRectangle;
                            double rx = (!rect.IsEmpty && !double.IsNaN(rect.X) && !double.IsInfinity(rect.X)) ? rect.X : 0;
                            double ry = (!rect.IsEmpty && !double.IsNaN(rect.Y) && !double.IsInfinity(rect.Y)) ? rect.Y : 0;
                            bool isSelected = false;
                            try
                            {
                                object selObj = child.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
                                if (selObj is bool) isSelected = (bool)selObj;
                            }
                            catch
                            {
                                try
                                {
                                    object pat;
                                    if (child.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
                                    {
                                        isSelected = ((SelectionItemPattern)pat).Current.IsSelected;
                                    }
                                }
                                catch { }
                            }

                            found.Add(new BrowserTabInfo
                            {
                                Hwnd = hwnd,
                                Browser = browser,
                                Title = Truncate(info.Name, 160),
                                Selected = isSelected,
                                X = rx,
                                Y = ry,
                                Element = child
                            });
                            foundInParent++;
                        }
                        else if (!IsSkippedBrowserSubtree(ct, cls))
                        {
                            pending.Add(child);
                        }
                    }
                    catch { }

                    try { child = Walker.GetNextSibling(child, cache); } catch { break; }
                }

                // Once we enumerated a TabContainer that contains real browser tabs, no need to walk unrelated panes!
                if (foundInParent > 0) break;

                // Push in reverse order so first children (BrowserRootView -> TabStrip) are visited first.
                for (int i = pending.Count - 1; i >= 0; i--)
                {
                    stack.Push(new KeyValuePair<AutomationElement, int>(pending[i], depth + 1));
                }
            }

            found.Sort((a, b) =>
            {
                int cmp = a.X.CompareTo(b.X);
                return cmp != 0 ? cmp : a.Y.CompareTo(b.Y);
            });
            for (int i = 0; i < found.Count; i++)
            {
                found[i].Index = i + 1;
            }
            return found;
        }

        private static List<BrowserTabInfo> CollectAllBrowserTabs(string browserFilter, long hwndFilter, int selfPid)
        {
            string normFilter = NormalizeBrowserFilter(browserFilter);
            var browserWindows = new List<KeyValuePair<IntPtr, string>>();
            var procCache = new Dictionary<int, string>();

            NativeWin32.EnumWindows((hWnd, _) =>
            {
                if (!NativeWin32.IsWindowVisible(hWnd)) return true;
                if (hwndFilter > 0 && hWnd.ToInt64() != hwndFilter) return true;

                string cls = WindowClassName(hWnd);
                if (!string.Equals(cls, "Chrome_WidgetWin_1", StringComparison.Ordinal)) return true;

                int pid;
                NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
                if (pid <= 0 || pid == selfPid) return true;

                if (!NativeWin32.IsIconic(hWnd))
                {
                    NativeWin32.RECT r;
                    if (!NativeWin32.GetWindowRect(hWnd, out r)) return true;
                    if ((r.Right - r.Left) < 120 || (r.Bottom - r.Top) < 80) return true;
                }

                string procLow = FastProcessName(pid, procCache);
                if (!IsSupportedBrowserProcess(procLow, normFilter)) return true;

                browserWindows.Add(new KeyValuePair<IntPtr, string>(hWnd, procLow));
                return true;
            }, IntPtr.Zero);

            var allTabs = new List<BrowserTabInfo>();
            foreach (var win in browserWindows)
            {
                var winTabs = EnumerateWindowTabs(win.Key, win.Value);
                allTabs.AddRange(winTabs);
            }
            return allTabs;
        }

        private static Dictionary<string, object> HandleBrowserTabs(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            string browser = GetString(req, "browser");
            long hwndFilter = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);

            var tabs = CollectAllBrowserTabs(browser, hwndFilter, selfPid);
            var outList = new List<Dictionary<string, object>>(tabs.Count);
            foreach (var t in tabs) outList.Add(t.ToDict());

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "tabs", outList },
                { "count", outList.Count },
                { "elapsedMs", sw.ElapsedMilliseconds }
            };
        }

        private static AutomationElement FindTabCloseButton(AutomationElement tabEl)
        {
            if (tabEl == null) return null;
            try
            {
                var byClass = tabEl.FindFirst(
                    TreeScope.Descendants,
                    new AndCondition(
                        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button),
                        new PropertyCondition(AutomationElement.ClassNameProperty, "TabCloseButton")
                    )
                );
                if (byClass != null) return byClass;
            }
            catch { }

            try
            {
                var buttons = tabEl.FindAll(
                    TreeScope.Descendants,
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)
                );
                if (buttons != null)
                {
                    for (int i = 0; i < buttons.Count; i++)
                    {
                        var b = buttons[i];
                        string name = (b.Current.Name ?? "").Trim();
                        string low = name.ToLowerInvariant();
                        if (low == "close" || low.StartsWith("close ") || low.Contains("close tab"))
                        {
                            return b;
                        }
                    }
                }
            }
            catch { }
            return null;
        }

        private static bool TryCloseSingleTab(AutomationElement tabEl)
        {
            if (tabEl == null) return false;
            AutomationElement closeBtn = FindTabCloseButton(tabEl);

            // Only select the tab if its Close Button is hidden until selected.
            if (closeBtn == null)
            {
                try
                {
                    object selPat;
                    if (tabEl.TryGetCurrentPattern(SelectionItemPattern.Pattern, out selPat))
                    {
                        ((SelectionItemPattern)selPat).Select();
                    }
                }
                catch { }

                for (int attempt = 0; attempt < 3 && closeBtn == null; attempt++)
                {
                    Thread.Sleep(35);
                    closeBtn = FindTabCloseButton(tabEl);
                }
            }

            if (closeBtn == null) return false;

            try
            {
                object invPat;
                if (closeBtn.TryGetCurrentPattern(InvokePattern.Pattern, out invPat))
                {
                    ((InvokePattern)invPat).Invoke();
                    return true;
                }
            }
            catch { }
            return false;
        }

        private static bool TabMatchesQuery(string title, string query)
        {
            string tLow = (title ?? "").ToLowerInvariant();
            string qLow = (query ?? "").Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(qLow)) return false;
            if (tLow.Contains(qLow)) return true;
            var tokens = qLow.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            if (tokens.Length <= 1) return false;
            for (int i = 0; i < tokens.Length; i++)
            {
                if (!tLow.Contains(tokens[i])) return false;
            }
            return true;
        }

        private static int ScoreTabQuery(string title, string query)
        {
            string tLow = (title ?? "").ToLowerInvariant();
            string qLow = (query ?? "").Trim().ToLowerInvariant();
            if (string.IsNullOrEmpty(qLow)) return 0;
            if (tLow == qLow) return 100;
            if (tLow.StartsWith(qLow)) return 85;
            if (tLow.Contains(qLow)) return 70;
            var tokens = qLow.Split(new[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
            if (tokens.Length > 1)
            {
                bool allMatch = true;
                for (int i = 0; i < tokens.Length; i++)
                {
                    if (!tLow.Contains(tokens[i])) { allMatch = false; break; }
                }
                if (allMatch) return 60;
            }
            return 0;
        }

        private static Dictionary<string, object> HandleCloseBrowserTabs(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            string browser = GetString(req, "browser");
            long hwndFilter = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);

            bool hasKeepFirst = HasValue(req, "keepFirst");
            int keepFirst = hasKeepFirst ? GetInt(req, "keepFirst", -1) : -1;
            int singleIndex = GetInt(req, "index", 0);
            var indicesList = GetIntList(req, "indices");
            bool activeOnly = GetBool(req, "activeOnly", false);
            string query = GetString(req, "query").Trim();

            if (!hasKeepFirst && singleIndex <= 0 && indicesList.Count == 0 && !activeOnly && string.IsNullOrEmpty(query))
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "no_tab_selector" },
                    { "closedCount", 0 },
                    { "closedTitles", new List<string>() },
                    { "remainingTabs", new List<object>() },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            var allTabs = CollectAllBrowserTabs(browser, hwndFilter, selfPid);
            if (allTabs.Count == 0)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "no_browser_tabs_found" },
                    { "closedCount", 0 },
                    { "closedTitles", new List<string>() },
                    { "remainingTabs", new List<object>() },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            // For positional or activeOnly operations without explicit hwnd, operate on the topmost browser window.
            IntPtr primaryHwnd = allTabs[0].Hwnd;
            var toClose = new List<BrowserTabInfo>();
            var indexSet = new HashSet<int>(indicesList);
            if (singleIndex > 0) indexSet.Add(singleIndex);

            foreach (var tab in allTabs)
            {
                bool sameWindow = hwndFilter > 0 || tab.Hwnd == primaryHwnd;
                if (activeOnly)
                {
                    if (sameWindow && tab.Selected) toClose.Add(tab);
                }
                else if (hasKeepFirst && keepFirst >= 0)
                {
                    if (sameWindow && tab.Index > keepFirst) toClose.Add(tab);
                }
                else if (indexSet.Count > 0)
                {
                    if (sameWindow && indexSet.Contains(tab.Index)) toClose.Add(tab);
                }
                else if (!string.IsNullOrEmpty(query))
                {
                    if ((hwndFilter <= 0 || tab.Hwnd.ToInt64() == hwndFilter) && TabMatchesQuery(tab.Title, query))
                    {
                        toClose.Add(tab);
                    }
                }
            }

            // Close right-to-left (highest index first) so earlier tab indices don't shift while closing.
            toClose.Sort((a, b) =>
            {
                int cmp = a.Hwnd.ToInt64().CompareTo(b.Hwnd.ToInt64());
                return cmp != 0 ? cmp : b.Index.CompareTo(a.Index);
            });

            var closedTitles = new List<string>();
            for (int i = 0; i < toClose.Count; i++)
            {
                if (TryCloseSingleTab(toClose[i].Element))
                {
                    closedTitles.Add(toClose[i].Title);
                    if (i + 1 < toClose.Count) Thread.Sleep(20);
                }
            }

            if (closedTitles.Count > 0)
            {
                Thread.Sleep(50);
            }

            var remaining = CollectAllBrowserTabs(browser, hwndFilter, selfPid);
            var remainingList = new List<Dictionary<string, object>>(remaining.Count);
            foreach (var t in remaining) remainingList.Add(t.ToDict());

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "closedCount", closedTitles.Count },
                { "closedTitles", closedTitles },
                { "remainingTabs", remainingList },
                { "elapsedMs", sw.ElapsedMilliseconds }
            };
        }

        private static Dictionary<string, object> HandleSelectBrowserTab(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            string browser = GetString(req, "browser");
            long hwndFilter = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);
            int index = GetInt(req, "index", 0);
            string query = GetString(req, "query").Trim();

            if (index <= 0 && string.IsNullOrEmpty(query))
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "specify_index_or_query" },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            var allTabs = CollectAllBrowserTabs(browser, hwndFilter, selfPid);
            if (allTabs.Count == 0)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "no_browser_tabs_found" },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            BrowserTabInfo match = null;
            if (index > 0)
            {
                IntPtr primaryHwnd = allTabs[0].Hwnd;
                foreach (var t in allTabs)
                {
                    if ((hwndFilter > 0 || t.Hwnd == primaryHwnd) && t.Index == index)
                    {
                        match = t;
                        break;
                    }
                }
            }
            else
            {
                int bestScore = 0;
                foreach (var t in allTabs)
                {
                    int s = ScoreTabQuery(t.Title, query);
                    if (s > bestScore)
                    {
                        bestScore = s;
                        match = t;
                    }
                }
            }

            if (match == null)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "tab_not_found" },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            try
            {
                object pat;
                if (match.Element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
                {
                    ((SelectionItemPattern)pat).Select();
                    match.Selected = true;
                    return new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "tab", match.ToDict() },
                        { "elapsedMs", sw.ElapsedMilliseconds }
                    };
                }
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "no_selection_pattern" },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }
            catch (Exception ex)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", ex.GetType().Name + ": " + Truncate(ex.Message, 120) },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }
        }

        private static IntPtr ResolveTargetWindow(int selfPid, int targetPid, long targetHwnd = 0)
        {
            if (targetHwnd > 0)
            {
                var explicitHwnd = new IntPtr(targetHwnd);
                if (NativeWin32.IsWindowVisible(explicitHwnd) && !IsWindowCloaked(explicitHwnd))
                {
                    return explicitHwnd;
                }
            }
            if (targetPid > 0)
            {
                IntPtr found = IntPtr.Zero;
                NativeWin32.EnumWindows((hWnd, _) =>
                {
                    int pid;
                    NativeWin32.GetWindowThreadProcessId(hWnd, out pid);
                    if (pid == targetPid && NativeWin32.IsWindowVisible(hWnd) && !NativeWin32.IsIconic(hWnd) && !IsWindowCloaked(hWnd))
                    {
                        found = hWnd;
                        return false;
                    }
                    return true;
                }, IntPtr.Zero);
                if (found != IntPtr.Zero) return found;
            }

            IntPtr fg = NativeWin32.GetForegroundWindow();
            if (fg == IntPtr.Zero) return IntPtr.Zero;
            int fgPid;
            NativeWin32.GetWindowThreadProcessId(fg, out fgPid);
            if (fgPid <= 0 || fgPid == selfPid) return IntPtr.Zero;
            if (!NativeWin32.IsWindowVisible(fg) || NativeWin32.IsIconic(fg)) return IntPtr.Zero;
            return fg;
        }

        private static string MapRole(ControlType ct, bool isToggle)
        {
            if (ct == ControlType.Button || ct == ControlType.SplitButton) return isToggle ? "switch" : "button";
            if (ct == ControlType.Hyperlink) return "link";
            if (ct == ControlType.Edit || ct == ControlType.Document) return "field";
            if (ct == ControlType.CheckBox) return "checkbox";
            if (ct == ControlType.RadioButton) return "radio";
            if (ct == ControlType.TabItem) return "tab";
            if (ct == ControlType.MenuItem) return "menuitem";
            if (ct == ControlType.ComboBox) return "combobox";
            if (ct == ControlType.ListItem || ct == ControlType.DataItem) return "listitem";
            if (ct == ControlType.TreeItem) return "treeitem";
            if (ct == ControlType.Slider || ct == ControlType.Spinner) return "slider";
            return null;
        }

        private static Dictionary<string, object> RectDict(Rect r)
        {
            return new Dictionary<string, object>
            {
                { "x", (int)Math.Round(r.X) },
                { "y", (int)Math.Round(r.Y) },
                { "w", (int)Math.Round(r.Width) },
                { "h", (int)Math.Round(r.Height) }
            };
        }

        private static bool ValidRect(Rect r)
        {
            return !r.IsEmpty && !double.IsNaN(r.X) && !double.IsNaN(r.Y) &&
                   !double.IsInfinity(r.Width) && !double.IsInfinity(r.Height) &&
                   r.Width >= 2 && r.Height >= 2 && r.Width <= 16000 && r.Height <= 16000;
        }

        private static Dictionary<string, object> HandleSnapshot(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            int selfPid = GetInt(req, "selfPid", 0);
            int targetPid = GetInt(req, "targetPid", 0);
            long targetHwnd = GetLong(req, "targetHwnd", 0);
            int maxElements = Math.Max(1, Math.Min(GetInt(req, "maxElements", 96), 150));

            IntPtr hwnd = ResolveTargetWindow(selfPid, targetPid, targetHwnd);
            if (hwnd == IntPtr.Zero)
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "windowId", "" },
                    { "hwnd", 0 },
                    { "pid", 0 },
                    { "appName", "" },
                    { "windowTitle", "" },
                    { "elements", new List<object>() },
                    { "passwordRects", new List<object>() },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            int pid;
            NativeWin32.GetWindowThreadProcessId(hwnd, out pid);
            string appName;
            string winId = ProcessIdentity(pid, hwnd, out appName);
            string winTitle = WindowTitle(hwnd);

            var root = AutomationElement.FromHandle(hwnd);
            if (root == null)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "no_root_element" } };
            }

            var cache = new CacheRequest();
            cache.TreeScope = TreeScope.Element;
            cache.Add(AutomationElement.ControlTypeProperty);
            cache.Add(AutomationElement.ProcessIdProperty);
            cache.Add(AutomationElement.IsPasswordProperty);
            cache.Add(AutomationElement.IsOffscreenProperty);
            cache.Add(AutomationElement.IsEnabledProperty);
            cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.NameProperty);
            cache.Add(AutomationElement.AutomationIdProperty);
            cache.Add(AutomationElement.HelpTextProperty);
            cache.Add(AutomationElement.IsTogglePatternAvailableProperty);

            var rootRect = root.Current.BoundingRectangle;
            var allRows = new List<Dictionary<string, object>>();
            var textReadouts = new List<Dictionary<string, object>>();
            var passwordRects = new List<Dictionary<string, object>>();
            var cacheMap = new Dictionary<int, AutomationElement>();

            int budget = 3400;
            int maxScannedControls = 800;
            bool truncated = false;
            double chromeBandBottom = ValidRect(rootRect) ? rootRect.Y + 56 : 56;

            Action<AutomationElement, int, bool> visit = null;
            visit = (parent, depth, inDialog) =>
            {
                if (depth > 34 || budget <= 0 || sw.ElapsedMilliseconds > 380)
                {
                    truncated = true;
                    return;
                }
                AutomationElement child = null;
                try { child = Walker.GetFirstChild(parent, cache); } catch { return; }

                while (child != null)
                {
                    budget--;
                    if (budget <= 0 || sw.ElapsedMilliseconds > 380)
                    {
                        truncated = true;
                        return;
                    }

                    try
                    {
                        var info = child.Cached;
                        bool isPwd = info.IsPassword;
                        var rect = info.BoundingRectangle;
                        bool childDialog = inDialog || info.ControlType == ControlType.Window;

                        if (isPwd)
                        {
                            // SECURITY: Never expose password name/value; emit rect for pixel blackout only.
                            if (!info.IsOffscreen && ValidRect(rect))
                            {
                                passwordRects.Add(RectDict(rect));
                            }
                        }
                        else if (!info.IsOffscreen && info.ProcessId != selfPid)
                        {
                            bool isToggle = false;
                            try { isToggle = (bool)child.GetCachedPropertyValue(AutomationElement.IsTogglePatternAvailableProperty); } catch { }
                            string role = MapRole(info.ControlType, isToggle);

                            if (role != null && allRows.Count < maxScannedControls && ValidRect(rect))
                            {
                                string title = Truncate(info.Name, 96);
                                string autoId = Truncate(info.AutomationId, 64);
                                string help = Truncate(info.HelpText, 96);
                                if (!string.IsNullOrEmpty(title) || role == "field" || role == "combobox")
                                {
                                    int n = allRows.Count + 1;
                                    int x = (int)Math.Round(rect.X);
                                    int y = (int)Math.Round(rect.Y);
                                    int w = (int)Math.Round(rect.Width);
                                    int h = (int)Math.Round(rect.Height);
                                    int regionPrio = (childDialog ? 20 : 0) + (y >= chromeBandBottom ? 10 : -5);
                                    var row = new Dictionary<string, object>
                                    {
                                        { "n", n },
                                        { "id", ElementId(child, winId) },
                                        { "role", role },
                                        { "title", title },
                                        { "enabled", info.IsEnabled },
                                        { "x", x },
                                        { "y", y },
                                        { "w", w },
                                        { "h", h },
                                        { "cx", x + w / 2 },
                                        { "cy", y + h / 2 },
                                        { "prio", regionPrio }
                                    };
                                    if (!string.IsNullOrEmpty(autoId)) row["automationId"] = autoId;
                                    if (!string.IsNullOrEmpty(help)) row["help"] = help;
                                    allRows.Add(row);
                                    cacheMap[n] = child;
                                }
                            }
                            else if (info.ControlType == ControlType.Text && textReadouts.Count < 32 && ValidRect(rect))
                            {
                                string txt = Truncate(info.Name, 140);
                                if (!string.IsNullOrEmpty(txt))
                                {
                                    string autoId = Truncate(info.AutomationId, 64);
                                    var rd = RectDict(rect);
                                    rd["title"] = txt;
                                    if (!string.IsNullOrEmpty(autoId)) rd["automationId"] = autoId;
                                    textReadouts.Add(rd);
                                }
                            }
                            visit(child, depth + 1, childDialog);
                        }
                    }
                    catch { }

                    try { child = Walker.GetNextSibling(child, cache); } catch { break; }
                }
            };

            visit(root, 0, false);

            // Surface main-pane & dialog controls first in the visible overlay list while retaining all scanned rows for deep find
            var orderedForOverlay = new List<Dictionary<string, object>>(allRows);
            orderedForOverlay.Sort((a, b) =>
            {
                int pa = a.ContainsKey("prio") ? Convert.ToInt32(a["prio"]) : 0;
                int pb = b.ContainsKey("prio") ? Convert.ToInt32(b["prio"]) : 0;
                if (pb != pa) return pb.CompareTo(pa);
                return Convert.ToInt32(a["n"]).CompareTo(Convert.ToInt32(b["n"]));
            });
            var elements = new List<Dictionary<string, object>>();
            for (int i = 0; i < Math.Min(maxElements, orderedForOverlay.Count); i++)
            {
                elements.Add(orderedForOverlay[i]);
            }

            _lastWindowId = winId;
            _lastHwnd = hwnd;
            _lastPid = pid;
            _lastElements = cacheMap;
            _lastElementRows = elements;
            _allElementRows = allRows;

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "windowId", winId },
                { "hwnd", hwnd.ToInt64() },
                { "pid", pid },
                { "appName", appName },
                { "windowTitle", winTitle },
                { "frame", ValidRect(rootRect) ? RectDict(rootRect) : null },
                { "elements", elements },
                { "textReadouts", textReadouts },
                { "scannedCount", allRows.Count },
                { "passwordRects", passwordRects },
                { "truncated", truncated },
                { "elapsedMs", sw.ElapsedMilliseconds }
            };
        }

        private static int ScoreTextMatch(string text, string query)
        {
            if (string.IsNullOrEmpty(text) || string.IsNullOrEmpty(query)) return 0;
            if (text == query) return 100;
            if (text.StartsWith(query)) return 86;
            if (text.Contains(query)) return 74;
            string[] words = query.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            if (words.Length > 1)
            {
                bool all = true;
                for (int i = 0; i < words.Length; i++)
                {
                    if (!text.Contains(words[i])) { all = false; break; }
                }
                if (all) return 70;
            }
            return 0;
        }

        private static Dictionary<string, object> HandleFind(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            string query = GetString(req, "query").Trim().ToLowerInvariant();
            string roleFilter = GetString(req, "role").Trim().ToLowerInvariant();
            string expectedWin = GetString(req, "windowId");
            if (string.IsNullOrEmpty(query))
            {
                return new Dictionary<string, object> { { "ok", true }, { "matches", new List<object>() } };
            }
            if (!string.IsNullOrEmpty(expectedWin) && expectedWin != _lastWindowId)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "stale_target" }, { "matches", new List<object>() } };
            }

            var pool = _allElementRows.Count > 0 ? _allElementRows : _lastElementRows;
            var scored = new List<KeyValuePair<int, Dictionary<string, object>>>();
            foreach (var row in pool)
            {
                string title = (row.ContainsKey("title") ? row["title"].ToString() : "").ToLowerInvariant();
                string help = (row.ContainsKey("help") ? row["help"].ToString() : "").ToLowerInvariant();
                string role = (row.ContainsKey("role") ? row["role"].ToString() : "").ToLowerInvariant();
                bool enabled = !row.ContainsKey("enabled") || Convert.ToBoolean(row["enabled"]);
                int prio = row.ContainsKey("prio") ? Convert.ToInt32(row["prio"]) : 0;
                if (!string.IsNullOrEmpty(roleFilter) && role != roleFilter) continue;

                int score = ScoreTextMatch(title, query);
                if (score == 0 && !string.IsNullOrEmpty(help))
                {
                    int hs = ScoreTextMatch(help, query);
                    if (hs > 0) score = Math.Max(52, hs - 22);
                }

                if (score > 0)
                {
                    if (role == "button" || role == "link" || role == "tab" || role == "menuitem") score += 6;
                    if (prio > 0) score += Math.Min(8, prio / 3);
                    if (!enabled) score -= 30;
                    scored.Add(new KeyValuePair<int, Dictionary<string, object>>(score, row));
                }
            }

            // Deep live UIA fallback when snapshot didn't hit a strong match (e.g. huge Electron/Settings trees)
            bool deepSearched = false;
            if ((scored.Count == 0 || scored[0].Key < 72) && _lastHwnd != IntPtr.Zero)
            {
                deepSearched = true;
                try
                {
                    var root = AutomationElement.FromHandle(_lastHwnd);
                    if (root != null)
                    {
                        var cache = new CacheRequest();
                        cache.TreeScope = TreeScope.Element;
                        cache.Add(AutomationElement.ControlTypeProperty);
                        cache.Add(AutomationElement.IsPasswordProperty);
                        cache.Add(AutomationElement.IsOffscreenProperty);
                        cache.Add(AutomationElement.IsEnabledProperty);
                        cache.Add(AutomationElement.BoundingRectangleProperty);
                        cache.Add(AutomationElement.NameProperty);
                        cache.Add(AutomationElement.HelpTextProperty);

                        int deepBudget = 4800;
                        int nextN = _lastElements.Count + 1;
                        Action<AutomationElement, int> deepWalk = null;
                        deepWalk = (parent, depth) =>
                        {
                            if (depth > 38 || deepBudget <= 0 || sw.ElapsedMilliseconds > 520) return;
                            AutomationElement child = null;
                            try { child = Walker.GetFirstChild(parent, cache); } catch { return; }
                            while (child != null)
                            {
                                deepBudget--;
                                if (deepBudget <= 0 || sw.ElapsedMilliseconds > 520) return;
                                try
                                {
                                    var info = child.Cached;
                                    if (!info.IsPassword && !info.IsOffscreen)
                                    {
                                        string nameLow = Truncate(info.Name, 96).ToLowerInvariant();
                                        int s = ScoreTextMatch(nameLow, query);
                                        if (s >= 70)
                                        {
                                            var rect = info.BoundingRectangle;
                                            string role = MapRole(info.ControlType, false) ?? "control";
                                            if (ValidRect(rect) && (string.IsNullOrEmpty(roleFilter) || role == roleFilter))
                                            {
                                                int n = nextN++;
                                                int x = (int)Math.Round(rect.X);
                                                int y = (int)Math.Round(rect.Y);
                                                int w = (int)Math.Round(rect.Width);
                                                int h = (int)Math.Round(rect.Height);
                                                var row = new Dictionary<string, object>
                                                {
                                                    { "n", n },
                                                    { "id", ElementId(child, _lastWindowId) },
                                                    { "role", role },
                                                    { "title", Truncate(info.Name, 96) },
                                                    { "enabled", info.IsEnabled },
                                                    { "x", x },
                                                    { "y", y },
                                                    { "w", w },
                                                    { "h", h },
                                                    { "cx", x + w / 2 },
                                                    { "cy", y + h / 2 }
                                                };
                                                _lastElements[n] = child;
                                                if (role == "button" || role == "link" || role == "tab" || role == "menuitem") s += 6;
                                                if (!info.IsEnabled) s -= 30;
                                                scored.Add(new KeyValuePair<int, Dictionary<string, object>>(s, row));
                                                if (s >= 100) return;
                                            }
                                        }
                                        deepWalk(child, depth + 1);
                                    }
                                }
                                catch { }
                                try { child = Walker.GetNextSibling(child, cache); } catch { break; }
                            }
                        };
                        deepWalk(root, 0);
                    }
                }
                catch { }
            }

            scored.Sort((a, b) => b.Key.CompareTo(a.Key));
            var matches = new List<Dictionary<string, object>>();
            for (int i = 0; i < Math.Min(5, scored.Count); i++)
            {
                var m = new Dictionary<string, object>(scored[i].Value);
                m["score"] = scored[i].Key;
                matches.Add(m);
            }
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "windowId", _lastWindowId },
                { "deepSearched", deepSearched },
                { "elapsedMs", sw.ElapsedMilliseconds },
                { "matches", matches }
            };
        }

        private static Dictionary<string, object> HandleOcr(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            var engine = GetOcrEngine();
            if (engine == null)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "winrt_ocr_unavailable" } };
            }

            string b64 = GetString(req, "jpegBase64");
            if (string.IsNullOrEmpty(b64))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "jpegBase64_required" } };
            }

            string query = GetString(req, "query").Trim().ToLowerInvariant();
            double originX = GetInt(req, "originX", 0);
            double originY = GetInt(req, "originY", 0);
            double screenW = GetInt(req, "screenWidth", 0);
            double screenH = GetInt(req, "screenHeight", 0);

            byte[] bytes;
            try
            {
                bytes = Convert.FromBase64String(b64);
            }
            catch
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_base64" } };
            }

            try
            {
                using (var stream = new InMemoryRandomAccessStream())
                {
                    using (var dw = new DataWriter(stream.GetOutputStreamAt(0)))
                    {
                        dw.WriteBytes(bytes);
                        AwaitWinRt(dw.StoreAsync());
                        dw.DetachStream();
                    }
                    stream.Seek(0);

                    var decoder = AwaitWinRt(BitmapDecoder.CreateAsync(stream));
                    using (var bmp = AwaitWinRt(decoder.GetSoftwareBitmapAsync()))
                    {
                        double imgW = Math.Max(1, bmp.PixelWidth);
                        double imgH = Math.Max(1, bmp.PixelHeight);
                        double scaleX = screenW > 0 ? screenW / imgW : 1.0;
                        double scaleY = screenH > 0 ? screenH / imgH : 1.0;

                        var ocrRes = AwaitWinRt(engine.RecognizeAsync(bmp));
                        var allText = new StringBuilder();
                        var lineRows = new List<Dictionary<string, object>>();
                        var scored = new List<KeyValuePair<int, Dictionary<string, object>>>();

                        foreach (var line in ocrRes.Lines)
                        {
                            string lineText = (line.Text ?? "").Trim();
                            if (string.IsNullOrEmpty(lineText)) continue;
                            if (allText.Length > 0) allText.Append('\n');
                            allText.Append(lineText);

                            var words = line.Words;
                            if (words != null && words.Count > 0)
                            {
                                double lMinX = double.MaxValue, lMinY = double.MaxValue, lMaxX = 0, lMaxY = 0;
                                for (int wi = 0; wi < words.Count; wi++)
                                {
                                    var wr = words[wi].BoundingRect;
                                    if (wr.X < lMinX) lMinX = wr.X;
                                    if (wr.Y < lMinY) lMinY = wr.Y;
                                    if (wr.X + wr.Width > lMaxX) lMaxX = wr.X + wr.Width;
                                    if (wr.Y + wr.Height > lMaxY) lMaxY = wr.Y + wr.Height;
                                }
                                if (lMaxX > lMinX && lMaxY > lMinY)
                                {
                                    int lx = (int)Math.Round(originX + lMinX * scaleX);
                                    int ly = (int)Math.Round(originY + lMinY * scaleY);
                                    int lw = Math.Max(4, (int)Math.Round((lMaxX - lMinX) * scaleX));
                                    int lh = Math.Max(4, (int)Math.Round((lMaxY - lMinY) * scaleY));
                                    lineRows.Add(new Dictionary<string, object>
                                    {
                                        { "text", lineText },
                                        { "x", lx },
                                        { "y", ly },
                                        { "w", lw },
                                        { "h", lh },
                                        { "cx", lx + lw / 2 },
                                        { "cy", ly + lh / 2 }
                                    });
                                }

                                if (!string.IsNullOrEmpty(query))
                                {
                                    // Match contiguous word spans for tight button-level bounding boxes
                                    int maxSpan = Math.Min(words.Count, 8);
                                    for (int start = 0; start < words.Count; start++)
                                    {
                                        var spanText = new StringBuilder();
                                        double minX = double.MaxValue, minY = double.MaxValue, maxX = 0, maxY = 0;
                                        for (int len = 0; len < maxSpan && start + len < words.Count; len++)
                                        {
                                            var wd = words[start + len];
                                            if (len > 0) spanText.Append(' ');
                                            spanText.Append(wd.Text);
                                            var r = wd.BoundingRect;
                                            if (r.X < minX) minX = r.X;
                                            if (r.Y < minY) minY = r.Y;
                                            if (r.X + r.Width > maxX) maxX = r.X + r.Width;
                                            if (r.Y + r.Height > maxY) maxY = r.Y + r.Height;

                                            string cand = spanText.ToString().Trim();
                                            int s = ScoreTextMatch(cand.ToLowerInvariant(), query);
                                            if (s >= 70 && maxX > minX && maxY > minY)
                                            {
                                                // Prefer tighter span when scores tie
                                                int tightBonus = Math.Max(0, 8 - len);
                                                int sx = (int)Math.Round(originX + minX * scaleX);
                                                int sy = (int)Math.Round(originY + minY * scaleY);
                                                int swRect = Math.Max(4, (int)Math.Round((maxX - minX) * scaleX));
                                                int shRect = Math.Max(4, (int)Math.Round((maxY - minY) * scaleY));
                                                scored.Add(new KeyValuePair<int, Dictionary<string, object>>(s + tightBonus, new Dictionary<string, object>
                                                {
                                                    { "text", cand },
                                                    { "score", s },
                                                    { "x", sx },
                                                    { "y", sy },
                                                    { "w", swRect },
                                                    { "h", shRect },
                                                    { "cx", sx + swRect / 2 },
                                                    { "cy", sy + shRect / 2 }
                                                }));
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        scored.Sort((a, b) => b.Key.CompareTo(a.Key));
                        var matches = new List<Dictionary<string, object>>();
                        for (int i = 0; i < Math.Min(5, scored.Count); i++)
                        {
                            matches.Add(scored[i].Value);
                        }

                        string fullText = allText.ToString();
                        if (fullText.Length > 4000) fullText = fullText.Substring(0, 4000);
                        return new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "text", fullText },
                            { "linesCount", ocrRes.Lines.Count },
                            { "lines", lineRows },
                            { "imgWidth", (int)imgW },
                            { "imgHeight", (int)imgH },
                            { "matches", matches },
                            { "elapsedMs", sw.ElapsedMilliseconds }
                        };
                    }
                }
            }
            catch (Exception ex)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "ocr_failed: " + ex.Message },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }
        }

        private static Dictionary<string, object> HandleFocused(Dictionary<string, object> req)
        {
            int selfPid = GetInt(req, "selfPid", 0);
            IntPtr fg = NativeWin32.GetForegroundWindow();
            if (fg == IntPtr.Zero)
            {
                return new Dictionary<string, object> { { "ok", true }, { "windowId", "" }, { "focus", null } };
            }
            int pid;
            NativeWin32.GetWindowThreadProcessId(fg, out pid);
            string appName;
            string winId = ProcessIdentity(pid, fg, out appName);
            string winTitle = WindowTitle(fg);

            Dictionary<string, object> focusDict = null;
            try
            {
                var el = AutomationElement.FocusedElement;
                if (el != null && el.Current.ProcessId != selfPid && el.Current.HasKeyboardFocus)
                {
                    bool isPwd = el.Current.IsPassword;
                    var r = el.Current.BoundingRectangle;
                    var ct = el.Current.ControlType;
                    string role = MapRole(ct, false) ?? Truncate(ct.ProgrammaticName, 40);
                    string autoId = "";
                    try { autoId = Truncate(el.Current.AutomationId ?? "", 80); } catch { }

                    bool hasValuePattern = false;
                    bool isReadOnly = false;
                    string fieldValue = null;

                    if (!isPwd)
                    {
                        try
                        {
                            object vpObj;
                            if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj))
                            {
                                var vp = (ValuePattern)vpObj;
                                hasValuePattern = true;
                                isReadOnly = vp.Current.IsReadOnly;
                                string rawVal = vp.Current.Value ?? "";
                                fieldValue = rawVal.Length > 16384 ? rawVal.Substring(0, 16384) : rawVal;
                            }
                        }
                        catch { }

                        if (fieldValue == null && (ct == ControlType.Edit || ct == ControlType.Document))
                        {
                            try
                            {
                                object tpObj;
                                if (el.TryGetCurrentPattern(TextPattern.Pattern, out tpObj))
                                {
                                    string rawTxt = ((TextPattern)tpObj).DocumentRange.GetText(16384) ?? "";
                                    if (rawTxt.EndsWith("\r") && !rawTxt.EndsWith("\r\n"))
                                    {
                                        rawTxt = rawTxt.Substring(0, rawTxt.Length - 1);
                                    }
                                    fieldValue = rawTxt;
                                }
                            }
                            catch { }
                        }
                    }

                    bool isEditable = !isPwd && el.Current.IsEnabled && !isReadOnly &&
                        (hasValuePattern || fieldValue != null || ct == ControlType.Edit || ct == ControlType.Document);

                    focusDict = new Dictionary<string, object>
                    {
                        { "id", ElementId(el, winId) },
                        { "automationId", autoId },
                        { "role", isPwd ? "password" : role },
                        { "title", isPwd ? "" : Truncate(el.Current.Name, 80) },
                        { "isPassword", isPwd },
                        { "isEditable", isEditable },
                        { "hasValuePattern", hasValuePattern },
                        { "value", fieldValue },
                        { "rect", ValidRect(r) ? RectDict(r) : null }
                    };
                }
            }
            catch { }

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "windowId", winId },
                { "hwnd", fg.ToInt64() },
                { "pid", pid },
                { "appName", appName },
                { "windowTitle", winTitle },
                { "isSelf", pid == selfPid },
                { "focus", focusDict }
            };
        }

        private static Dictionary<string, object> HandleSetFocusedValue(Dictionary<string, object> req)
        {
            int selfPid = GetInt(req, "selfPid", 0);
            long expectedHwnd = GetLong(req, "expectedHwnd", 0);
            string expectedId = GetString(req, "expectedId");
            string text = GetString(req, "text");

            IntPtr fg = NativeWin32.GetForegroundWindow();
            if (fg == IntPtr.Zero)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "no_foreground_window" } };
            }
            int pid;
            NativeWin32.GetWindowThreadProcessId(fg, out pid);
            if (pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "off_target_window" } };
            }
            if (expectedHwnd > 0 && fg.ToInt64() != expectedHwnd)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "destination_window_mismatch" },
                    { "actualHwnd", fg.ToInt64() }
                };
            }

            string appName;
            string winId = ProcessIdentity(pid, fg, out appName);
            AutomationElement el = null;
            try { el = AutomationElement.FocusedElement; } catch { }
            if (el == null || el.Current.ProcessId == selfPid || !el.Current.HasKeyboardFocus)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "no_focused_control" } };
            }
            if (el.Current.IsPassword)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "password_field_blocked" } };
            }
            if (!el.Current.IsEnabled)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "element_disabled" } };
            }
            string elemId = ElementId(el, winId);
            if (!string.IsNullOrEmpty(expectedId) && elemId != expectedId)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "focused_element_changed" },
                    { "actualId", elemId }
                };
            }

            object pat;
            if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "value_pattern_unavailable" } };
            }
            var vp = (ValuePattern)pat;
            if (vp.Current.IsReadOnly)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "field_read_only" } };
            }
            vp.SetValue(text);
            string verifiedVal = vp.Current.Value ?? "";
            bool matched = verifiedVal == text;
            return new Dictionary<string, object>
            {
                { "ok", matched },
                { "verified", matched },
                { "via", "uia-focused-value" },
                { "hwnd", fg.ToInt64() },
                { "windowId", winId },
                { "appName", appName },
                { "elementId", elemId },
                { "verifiedValue", verifiedVal.Length > 16384 ? verifiedVal.Substring(0, 16384) : verifiedVal },
                { "error", matched ? null : "value_readback_mismatch" }
            };
        }

        private static Dictionary<string, object> HandleHit(Dictionary<string, object> req)
        {
            int selfPid = GetInt(req, "selfPid", 0);
            int x = GetInt(req, "x", -1);
            int y = GetInt(req, "y", -1);
            IntPtr ptHwnd = NativeWin32.WindowFromPoint(new NativeWin32.POINT { X = x, Y = y });
            if (ptHwnd == IntPtr.Zero)
            {
                return new Dictionary<string, object> { { "ok", true }, { "hit", null } };
            }
            IntPtr rootHwnd = NativeWin32.GetAncestor(ptHwnd, 2 /* GA_ROOT */);
            if (rootHwnd == IntPtr.Zero) rootHwnd = ptHwnd;
            int pid;
            NativeWin32.GetWindowThreadProcessId(rootHwnd, out pid);
            if (pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", true }, { "hit", null }, { "isSelf", true } };
            }
            string appName;
            string winId = ProcessIdentity(pid, rootHwnd, out appName);

            var el = AutomationElement.FromPoint(new Point(x, y));
            for (int i = 0; i < 4 && el != null; i++)
            {
                var ct = el.Current.ControlType;
                if (ct != ControlType.Text && ct != ControlType.Image) break;
                var parent = Walker.GetParent(el);
                if (parent == null) break;
                el = parent;
            }
            if (el == null)
            {
                return new Dictionary<string, object> { { "ok", true }, { "windowId", winId }, { "appName", appName }, { "hit", null } };
            }

            bool isPwd = el.Current.IsPassword;
            var r = el.Current.BoundingRectangle;
            bool isToggle = false;
            try { isToggle = (bool)el.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty); } catch { }
            string role = isPwd ? "password" : (MapRole(el.Current.ControlType, isToggle) ?? Truncate(el.Current.ControlType.ProgrammaticName, 40));

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "windowId", winId },
                { "hwnd", rootHwnd.ToInt64() },
                { "pid", pid },
                { "appName", appName },
                { "hit", new Dictionary<string, object>
                    {
                        { "id", ElementId(el, winId) },
                        { "role", role },
                        { "title", isPwd ? "" : Truncate(el.Current.Name, 96) },
                        { "enabled", el.Current.IsEnabled },
                        { "isPassword", isPwd },
                        { "rect", ValidRect(r) ? RectDict(r) : null }
                    }
                }
            };
        }

        private static Dictionary<string, object> HandleAct(Dictionary<string, object> req)
        {
            int n = GetInt(req, "n", 0);
            string action = GetString(req, "action");
            string expectedWin = GetString(req, "windowId");
            string text = GetString(req, "text");

            if (!string.IsNullOrEmpty(expectedWin) && expectedWin != _lastWindowId)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "stale_target" } };
            }
            AutomationElement el;
            if (!_lastElements.TryGetValue(n, out el) || el == null)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "stale_target" } };
            }

            if (el.Current.IsPassword)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "password_field_blocked" } };
            }
            if (!el.Current.IsEnabled)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "element_disabled" } };
            }
            if (el.Current.IsOffscreen)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "stale_target" } };
            }

            if (action == "focus")
            {
                el.SetFocus();
                return new Dictionary<string, object> { { "ok", true }, { "via", "ax-focus" } };
            }

            if (action == "press")
            {
                object pat;
                if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                {
                    ((InvokePattern)pat).Invoke();
                    return new Dictionary<string, object> { { "ok", true }, { "via", "ax-press" } };
                }
                if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat))
                {
                    ((TogglePattern)pat).Toggle();
                    return new Dictionary<string, object> { { "ok", true }, { "via", "ax-press" } };
                }
                if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
                {
                    ((SelectionItemPattern)pat).Select();
                    return new Dictionary<string, object> { { "ok", true }, { "via", "ax-press" } };
                }
                if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
                {
                    var ec = (ExpandCollapsePattern)pat;
                    if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand();
                    else ec.Collapse();
                    return new Dictionary<string, object> { { "ok", true }, { "via", "ax-press" } };
                }
                return new Dictionary<string, object> { { "ok", false }, { "error", "no_invoke_pattern" } };
            }

            if (action == "type")
            {
                object pat;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
                {
                    var vp = (ValuePattern)pat;
                    if (!vp.Current.IsReadOnly)
                    {
                        try { el.SetFocus(); } catch { }
                        vp.SetValue(text);
                        string afterVal = "";
                        try { afterVal = vp.Current.Value ?? ""; } catch { }
                        return new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "via", "ax-value" },
                            { "verified", afterVal == text }
                        };
                    }
                }
                el.SetFocus();
                return new Dictionary<string, object> { { "ok", true }, { "via", "ax-focus-only" }, { "verified", false } };
            }

            return new Dictionary<string, object> { { "ok", false }, { "error", "bad_command" } };
        }

        private static Dictionary<string, object> HandleCloseWindow(Dictionary<string, object> req)
        {
            long rawHwnd = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);
            if (rawHwnd <= 0)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_hwnd" } };
            }
            IntPtr hwnd = new IntPtr(rawHwnd);
            if (!NativeWin32.IsWindowVisible(hwnd))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_visible" } };
            }
            int pid;
            NativeWin32.GetWindowThreadProcessId(hwnd, out pid);
            if (pid <= 0 || pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "cannot_close_self" } };
            }
            string cls = WindowClassName(hwnd);
            if (cls == "Progman" || cls == "WorkerW" || cls == "Shell_TrayWnd" || cls == "Shell_SecondaryTrayWnd")
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "shell_window_protected" } };
            }
            string appName;
            ProcessIdentity(pid, hwnd, out appName);
            string title = WindowTitle(hwnd);
            const uint WM_CLOSE = 0x0010;
            bool posted = NativeWin32.PostMessage(hwnd, WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
            return new Dictionary<string, object>
            {
                { "ok", posted },
                { "hwnd", rawHwnd },
                { "appName", appName },
                { "title", title }
            };
        }

        private static Dictionary<string, object> HandleMinimizeWindow(Dictionary<string, object> req)
        {
            long rawHwnd = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);
            if (rawHwnd <= 0)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_hwnd" } };
            }
            IntPtr hwnd = new IntPtr(rawHwnd);
            if (!NativeWin32.IsWindowVisible(hwnd))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_visible" } };
            }
            int pid;
            NativeWin32.GetWindowThreadProcessId(hwnd, out pid);
            if (pid <= 0 || pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "cannot_minimize_self" } };
            }
            string appName;
            ProcessIdentity(pid, hwnd, out appName);
            string title = WindowTitle(hwnd);
            NativeWin32.ShowWindow(hwnd, 6 /* SW_MINIMIZE */);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "hwnd", rawHwnd },
                { "appName", appName },
                { "title", title }
            };
        }

        private static Dictionary<string, object> HandleMaximizeWindow(Dictionary<string, object> req)
        {
            long rawHwnd = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);
            if (rawHwnd <= 0)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_hwnd" } };
            }
            IntPtr hwnd = new IntPtr(rawHwnd);
            if (!NativeWin32.IsWindowVisible(hwnd))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_visible" } };
            }
            int pid;
            NativeWin32.GetWindowThreadProcessId(hwnd, out pid);
            if (pid <= 0 || pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "cannot_maximize_self" } };
            }
            string appName;
            ProcessIdentity(pid, hwnd, out appName);
            string title = WindowTitle(hwnd);
            NativeWin32.ShowWindow(hwnd, 3 /* SW_MAXIMIZE */);
            ForceForegroundWindow(hwnd);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "hwnd", rawHwnd },
                { "pid", pid },
                { "appName", appName },
                { "title", title }
            };
        }

        private static Dictionary<string, object> HandleRestoreWindow(Dictionary<string, object> req)
        {
            long rawHwnd = GetLong(req, "hwnd", 0);
            int selfPid = GetInt(req, "selfPid", 0);
            if (rawHwnd <= 0)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_hwnd" } };
            }
            IntPtr hwnd = new IntPtr(rawHwnd);
            if (!NativeWin32.IsWindow(hwnd))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_found" } };
            }
            int pid;
            NativeWin32.GetWindowThreadProcessId(hwnd, out pid);
            if (pid <= 0 || pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "cannot_restore_self" } };
            }
            string appName;
            ProcessIdentity(pid, hwnd, out appName);
            string title = WindowTitle(hwnd);
            NativeWin32.ShowWindow(hwnd, 9 /* SW_RESTORE */);
            ForceForegroundWindow(hwnd);
            return new Dictionary<string, object>
            {
                { "ok", true },
                { "hwnd", rawHwnd },
                { "pid", pid },
                { "appName", appName },
                { "title", title }
            };
        }

        private static string ReadElementTextSafe(AutomationElement el)
        {
            if (el == null) return "";
            try
            {
                if (el.Current.IsPassword) return "";
            }
            catch { return ""; }

            var sb = new StringBuilder();
            try
            {
                object vpObj;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out vpObj))
                {
                    string v = ((ValuePattern)vpObj).Current.Value;
                    if (!string.IsNullOrEmpty(v)) sb.Append(v.Trim());
                }
            }
            catch { }

            if (sb.Length == 0)
            {
                try
                {
                    object tpObj;
                    if (el.TryGetCurrentPattern(TextPattern.Pattern, out tpObj))
                    {
                        string t = ((TextPattern)tpObj).DocumentRange.GetText(1200);
                        if (!string.IsNullOrEmpty(t)) sb.Append(t.Trim());
                    }
                }
                catch { }
            }

            if (sb.Length == 0)
            {
                try
                {
                    string name = el.Current.Name;
                    if (!string.IsNullOrEmpty(name)) sb.Append(name.Trim());
                }
                catch { }
            }

            if (sb.Length < 40)
            {
                try
                {
                    var child = Walker.GetFirstChild(el);
                    int visited = 0;
                    while (child != null && visited < 16 && sb.Length < 1200)
                    {
                        visited++;
                        try
                        {
                            if (!child.Current.IsPassword)
                            {
                                string cn = (child.Current.Name ?? "").Trim();
                                if (!string.IsNullOrEmpty(cn) && !sb.ToString().Contains(cn))
                                {
                                    if (sb.Length > 0) sb.Append(" ");
                                    sb.Append(cn);
                                }
                            }
                        }
                        catch { }
                        child = Walker.GetNextSibling(child);
                    }
                }
                catch { }
            }

            return Truncate(sb.ToString(), 1200);
        }

        private static Dictionary<string, object> HandleAtCursor(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            int selfPid = GetInt(req, "selfPid", 0);
            string action = GetString(req, "action").Trim().ToLowerInvariant();
            string text = GetString(req, "text");

            int x, y;
            if (HasValue(req, "x") && HasValue(req, "y"))
            {
                x = GetInt(req, "x", 0);
                y = GetInt(req, "y", 0);
            }
            else
            {
                NativeWin32.POINT cur;
                if (!NativeWin32.GetCursorPos(out cur))
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", "cursor_pos_unavailable" }, { "elapsedMs", sw.ElapsedMilliseconds } };
                }
                x = cur.X;
                y = cur.Y;
            }

            IntPtr ptHwnd = NativeWin32.WindowFromPoint(new NativeWin32.POINT { X = x, Y = y });
            if (ptHwnd == IntPtr.Zero)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "no_window_at_cursor" }, { "x", x }, { "y", y }, { "elapsedMs", sw.ElapsedMilliseconds } };
            }
            IntPtr rootHwnd = NativeWin32.GetAncestor(ptHwnd, 2 /* GA_ROOT */);
            if (rootHwnd == IntPtr.Zero) rootHwnd = ptHwnd;
            int pid;
            NativeWin32.GetWindowThreadProcessId(rootHwnd, out pid);
            if (pid == selfPid)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "cursor_on_self" }, { "isSelf", true }, { "x", x }, { "y", y }, { "elapsedMs", sw.ElapsedMilliseconds } };
            }
            string appName;
            string winId = ProcessIdentity(pid, rootHwnd, out appName);
            string winTitle = WindowTitle(rootHwnd);

            AutomationElement rawEl = null;
            try { rawEl = AutomationElement.FromPoint(new Point(x, y)); } catch { rawEl = null; }
            if (rawEl == null)
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "x", x },
                    { "y", y },
                    { "windowId", winId },
                    { "hwnd", rootHwnd.ToInt64() },
                    { "pid", pid },
                    { "appName", appName },
                    { "windowTitle", winTitle },
                    { "hit", null },
                    { "acted", false },
                    { "elapsedMs", sw.ElapsedMilliseconds }
                };
            }

            bool needDeepText = string.IsNullOrEmpty(action) || action == "inspect" || action == "read";
            string rawText = needDeepText ? ReadElementTextSafe(rawEl) : "";
            AutomationElement el = rawEl;
            for (int i = 0; i < 4 && el != null; i++)
            {
                ControlType ct = null;
                try { ct = el.Current.ControlType; } catch { break; }
                if (ct != ControlType.Text && ct != ControlType.Image) break;
                AutomationElement parent = null;
                try { parent = Walker.GetParent(el); } catch { break; }
                if (parent == null) break;
                el = parent;
            }

            bool isPwd = false;
            try { isPwd = el.Current.IsPassword || rawEl.Current.IsPassword; } catch { }
            Rect r = Rect.Empty;
            try { r = el.Current.BoundingRectangle; } catch { }
            bool enabled = true;
            try { enabled = el.Current.IsEnabled; } catch { }
            bool isToggle = false;
            try { isToggle = (bool)el.GetCurrentPropertyValue(AutomationElement.IsTogglePatternAvailableProperty); } catch { }
            string role = isPwd ? "password" : (MapRole(el.Current.ControlType, isToggle) ?? Truncate(el.Current.ControlType.ProgrammaticName, 40));
            string title = isPwd ? "" : Truncate(el.Current.Name, 120);
            string readableText = isPwd ? "" : (needDeepText ? (!string.IsNullOrEmpty(rawText) ? rawText : ReadElementTextSafe(el)) : title);
            int cx = ValidRect(r) ? (int)Math.Round(r.Left + r.Width / 2.0) : x;
            int cy = ValidRect(r) ? (int)Math.Round(r.Top + r.Height / 2.0) : y;

            var hit = new Dictionary<string, object>
            {
                { "id", ElementId(el, winId) },
                { "role", role },
                { "title", title },
                { "text", readableText },
                { "enabled", enabled },
                { "isPassword", isPwd },
                { "rect", ValidRect(r) ? RectDict(r) : null },
                { "cx", cx },
                { "cy", cy }
            };

            bool acted = false;
            string via = "ax-cursor-inspect";
            string actError = "";

            if (!string.IsNullOrEmpty(action) && action != "inspect" && action != "read")
            {
                if (isPwd)
                {
                    return new Dictionary<string, object>
                    {
                        { "ok", false },
                        { "error", "password_field_blocked" },
                        { "x", x },
                        { "y", y },
                        { "windowId", winId },
                        { "hwnd", rootHwnd.ToInt64() },
                        { "pid", pid },
                        { "appName", appName },
                        { "windowTitle", winTitle },
                        { "hit", hit },
                        { "acted", false },
                        { "elapsedMs", sw.ElapsedMilliseconds }
                    };
                }
                if (!enabled)
                {
                    return new Dictionary<string, object>
                    {
                        { "ok", false },
                        { "error", "element_disabled" },
                        { "x", x },
                        { "y", y },
                        { "windowId", winId },
                        { "hwnd", rootHwnd.ToInt64() },
                        { "pid", pid },
                        { "appName", appName },
                        { "windowTitle", winTitle },
                        { "hit", hit },
                        { "acted", false },
                        { "elapsedMs", sw.ElapsedMilliseconds }
                    };
                }

                if (action == "focus")
                {
                    try { el.SetFocus(); acted = true; via = "ax-cursor-focus"; } catch (Exception ex) { actError = ex.Message; }
                }
                else if (action == "press" || action == "click" || action == "press_if_safe")
                {
                    if (action == "press_if_safe" && System.Text.RegularExpressions.Regex.IsMatch(
                        title ?? "",
                        @"\b(send|post|publish|tweet|delete|remove|trash|erase|pay|buy|purchase|checkout|order|confirm|submit|transfer|approve|sign out|log out|uninstall|format|wipe|overwrite)\b",
                        System.Text.RegularExpressions.RegexOptions.IgnoreCase))
                    {
                        actError = "risky_requires_confirm";
                    }
                    else
                    {
                        object pat;
                        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pat))
                        {
                            ((InvokePattern)pat).Invoke();
                            acted = true;
                            via = "ax-cursor-press";
                        }
                        else if (el.TryGetCurrentPattern(TogglePattern.Pattern, out pat))
                        {
                            ((TogglePattern)pat).Toggle();
                            acted = true;
                            via = "ax-cursor-toggle";
                        }
                        else if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pat))
                        {
                            ((SelectionItemPattern)pat).Select();
                            acted = true;
                            via = "ax-cursor-select";
                        }
                        else if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pat))
                        {
                            var ec = (ExpandCollapsePattern)pat;
                            if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand();
                            else ec.Collapse();
                            acted = true;
                            via = "ax-cursor-expand";
                        }
                        else
                        {
                            actError = "no_invoke_pattern";
                        }
                    }
                }
                else if (action == "type")
                {
                    object pat;
                    if (el.TryGetCurrentPattern(ValuePattern.Pattern, out pat))
                    {
                        var vp = (ValuePattern)pat;
                        if (!vp.Current.IsReadOnly)
                        {
                            vp.SetValue(text);
                            acted = true;
                            via = "ax-cursor-value";
                        }
                    }
                    if (!acted)
                    {
                        try { el.SetFocus(); acted = true; via = "ax-cursor-focus-only"; } catch (Exception ex) { actError = ex.Message; }
                    }
                }
            }

            var outDict = new Dictionary<string, object>
            {
                { "ok", true },
                { "x", x },
                { "y", y },
                { "windowId", winId },
                { "hwnd", rootHwnd.ToInt64() },
                { "pid", pid },
                { "appName", appName },
                { "windowTitle", winTitle },
                { "hit", hit },
                { "acted", acted },
                { "via", via },
                { "elapsedMs", sw.ElapsedMilliseconds }
            };
            if (!string.IsNullOrEmpty(actError)) outDict["actError"] = actError;
            return outDict;
        }

        /// <summary>
        /// Fast fail-closed privacy pre-scan for screenshots: foreground identity (for Privacy Shield)
        /// plus EVERY password field rect in the window via one server-side UIA FindAll
        /// (no client-side tree walk, no node budget, no names/values ever read).
        /// </summary>
        private static Dictionary<string, object> HandlePrivacyScan(Dictionary<string, object> req)
        {
            var sw = Stopwatch.StartNew();
            int selfPid = GetInt(req, "selfPid", 0);
            int targetPid = GetInt(req, "targetPid", 0);

            IntPtr hwnd = ResolveTargetWindow(selfPid, targetPid);
            if (hwnd == IntPtr.Zero)
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "hwnd", 0 },
                    { "pid", 0 },
                    { "appName", "" },
                    { "windowTitle", "" },
                    { "windowId", "" },
                    { "frame", null },
                    { "passwordRects", new List<object>() },
                    { "scanMs", sw.ElapsedMilliseconds }
                };
            }

            int pid;
            NativeWin32.GetWindowThreadProcessId(hwnd, out pid);
            string appName;
            string winId = ProcessIdentity(pid, hwnd, out appName);
            string winTitle = WindowTitle(hwnd);

            Dictionary<string, object> frame = null;
            NativeWin32.RECT wr;
            if (NativeWin32.GetWindowRect(hwnd, out wr) && wr.Right > wr.Left && wr.Bottom > wr.Top)
            {
                frame = new Dictionary<string, object>
                {
                    { "x", wr.Left },
                    { "y", wr.Top },
                    { "w", wr.Right - wr.Left },
                    { "h", wr.Bottom - wr.Top }
                };
            }

            var passwordRects = new List<Dictionary<string, object>>();
            try
            {
                var root = AutomationElement.FromHandle(hwnd);
                if (root == null)
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", "no_root_element" }, { "scanMs", sw.ElapsedMilliseconds } };
                }
                var cache = new CacheRequest();
                cache.TreeScope = TreeScope.Element;
                cache.AutomationElementMode = AutomationElementMode.None;
                cache.Add(AutomationElement.BoundingRectangleProperty);
                cache.Add(AutomationElement.IsOffscreenProperty);
                AutomationElementCollection found;
                using (cache.Activate())
                {
                    found = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsPasswordProperty, true));
                }
                if (found != null)
                {
                    foreach (AutomationElement el in found)
                    {
                        try
                        {
                            var info = el.Cached;
                            var rect = info.BoundingRectangle;
                            if (!info.IsOffscreen && ValidRect(rect))
                            {
                                passwordRects.Add(RectDict(rect));
                            }
                        }
                        catch { }
                    }
                }
            }
            catch (Exception ex)
            {
                // Fail closed: caller must not capture without a successful scan.
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "privacy_scan_failed: " + Truncate(ex.Message, 120) },
                    { "scanMs", sw.ElapsedMilliseconds }
                };
            }

            return new Dictionary<string, object>
            {
                { "ok", true },
                { "hwnd", hwnd.ToInt64() },
                { "pid", pid },
                { "appName", appName },
                { "windowTitle", winTitle },
                { "windowId", winId },
                { "frame", frame },
                { "passwordRects", passwordRects },
                { "scanMs", sw.ElapsedMilliseconds }
            };
        }

        private static string ComputeLumaGridBase64(Drawing.Bitmap bmp, int cols = 16, int rows = 16)
        {
            if (bmp == null || bmp.Width < 2 || bmp.Height < 2) return "";
            int w = bmp.Width;
            int h = bmp.Height;
            var grid = new byte[cols * rows];
            BitmapData data = null;
            try
            {
                data = bmp.LockBits(new Drawing.Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                int stride = Math.Abs(data.Stride);
                int totalBytes = stride * h;
                if (totalBytes <= 0) return "";
                var pixels = new byte[totalBytes];
                Marshal.Copy(data.Scan0, pixels, 0, totalBytes);

                for (int gy = 0; gy < rows; gy++)
                {
                    int y0 = (gy * h) / rows;
                    int y1 = Math.Max(y0 + 1, ((gy + 1) * h) / rows);
                    int yStep = Math.Max(1, (y1 - y0) / 6);
                    for (int gx = 0; gx < cols; gx++)
                    {
                        int x0 = (gx * w) / cols;
                        int x1 = Math.Max(x0 + 1, ((gx + 1) * w) / cols);
                        int xStep = Math.Max(1, (x1 - x0) / 6);
                        long sum = 0;
                        int count = 0;
                        for (int py = y0; py < y1; py += yStep)
                        {
                            int rowBase = (data.Stride >= 0 ? py : (h - 1 - py)) * stride;
                            for (int px = x0; px < x1; px += xStep)
                            {
                                int idx = rowBase + px * 4;
                                if (idx + 2 < totalBytes)
                                {
                                    // Format32bppArgb in memory on little-endian x64 is B, G, R, A
                                    int b = pixels[idx];
                                    int g = pixels[idx + 1];
                                    int r = pixels[idx + 2];
                                    sum += (r * 77 + g * 150 + b * 29) >> 8;
                                    count++;
                                }
                            }
                        }
                        grid[gy * cols + gx] = (byte)(count > 0 ? Math.Min(255, sum / count) : 0);
                    }
                }
                return Convert.ToBase64String(grid);
            }
            catch
            {
                return "";
            }
            finally
            {
                if (data != null)
                {
                    try { bmp.UnlockBits(data); } catch { }
                }
            }
        }

        private static Dictionary<string, object> HandleCapture(Dictionary<string, object> req)
        {
            var swTotal = Stopwatch.StartNew();
            int x = GetInt(req, "x", 0);
            int y = GetInt(req, "y", 0);
            int w = GetInt(req, "w", 0);
            int h = GetInt(req, "h", 0);
            int outW = GetInt(req, "outW", 0);
            int outH = GetInt(req, "outH", 0);
            int quality = Math.Max(30, Math.Min(95, GetInt(req, "quality", 75)));
            bool skipJpeg = GetBool(req, "skipJpeg", false);
            bool includeGrid = GetBool(req, "includeGrid", true);

            if (w < 16 || h < 16)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_capture_bounds" } };
            }
            if (outW < 16 || outH < 16)
            {
                double scale = Math.Min(1.0, 1280.0 / Math.Max(1, Math.Max(w, h)));
                outW = Math.Max(16, (int)Math.Round(w * scale));
                outH = Math.Max(16, (int)Math.Round(h * scale));
            }

            IntPtr screenDc = IntPtr.Zero;
            IntPtr memDc = IntPtr.Zero;
            IntPtr hBitmap = IntPtr.Zero;
            IntPtr oldObj = IntPtr.Zero;
            try
            {
                var swCap = Stopwatch.StartNew();
                screenDc = NativeWin32.GetDC(IntPtr.Zero);
                if (screenDc == IntPtr.Zero)
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", "get_dc_failed" } };
                }
                memDc = NativeWin32.CreateCompatibleDC(screenDc);
                hBitmap = NativeWin32.CreateCompatibleBitmap(screenDc, outW, outH);
                if (memDc == IntPtr.Zero || hBitmap == IntPtr.Zero)
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", "create_bitmap_failed" } };
                }
                oldObj = NativeWin32.SelectObject(memDc, hBitmap);
                const uint SRCCOPY = 0x00CC0020;
                bool bltOk;
                if (outW == w && outH == h)
                {
                    bltOk = NativeWin32.BitBlt(memDc, 0, 0, outW, outH, screenDc, x, y, SRCCOPY);
                }
                else
                {
                    // COLORONCOLOR (3) is fast & crisp for desktop UI downscaling.
                    NativeWin32.SetStretchBltMode(memDc, 3);
                    bltOk = NativeWin32.StretchBlt(memDc, 0, 0, outW, outH, screenDc, x, y, w, h, SRCCOPY);
                }
                if (!bltOk)
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", "blt_failed" } };
                }
                long captureMs = swCap.ElapsedMilliseconds;

                var swEnc = Stopwatch.StartNew();
                int maskedCount = 0;
                using (var bmp = Drawing.Image.FromHbitmap(hBitmap))
                {
                    double sx = (double)outW / Math.Max(1, w);
                    double sy = (double)outH / Math.Max(1, h);

                    // Optional app-only blackout (privateFrame) + fail-closed password blackout directly on bitmap.
                    object pfObj;
                    Dictionary<string, object> pf = req.TryGetValue("privateFrame", out pfObj) ? pfObj as Dictionary<string, object> : null;
                    object pwdObj;
                    var pwdList = req.TryGetValue("passwordRects", out pwdObj) ? pwdObj as System.Collections.IList : null;

                    if (pf != null || (pwdList != null && pwdList.Count > 0))
                    {
                        using (var g = Drawing.Graphics.FromImage(bmp))
                        {
                            if (pf != null)
                            {
                                int fx = Math.Max(0, (int)Math.Floor((GetInt(pf, "x", x) - x) * sx));
                                int fy = Math.Max(0, (int)Math.Floor((GetInt(pf, "y", y) - y) * sy));
                                int fw = Math.Max(0, (int)Math.Ceiling(GetInt(pf, "w", 0) * sx));
                                int fh = Math.Max(0, (int)Math.Ceiling(GetInt(pf, "h", 0) * sy));
                                int fx2 = Math.Min(outW, fx + fw);
                                int fy2 = Math.Min(outH, fy + fh);
                                using (var maskBrush = new Drawing.SolidBrush(Drawing.Color.Black))
                                {
                                    if (fy > 0) g.FillRectangle(maskBrush, 0, 0, outW, fy);
                                    if (fy2 < outH) g.FillRectangle(maskBrush, 0, fy2, outW, outH - fy2);
                                    if (fx > 0 && fy2 > fy) g.FillRectangle(maskBrush, 0, fy, fx, fy2 - fy);
                                    if (fx2 < outW && fy2 > fy) g.FillRectangle(maskBrush, fx2, fy, outW - fx2, fy2 - fy);
                                }
                            }

                            if (pwdList != null)
                            {
                                using (var pwdBrush = new Drawing.SolidBrush(Drawing.Color.Black))
                                {
                                    foreach (var item in pwdList)
                                    {
                                        var rDict = item as Dictionary<string, object>;
                                        if (rDict == null) continue;
                                        int rx = (int)Math.Floor((GetInt(rDict, "x", 0) - x) * sx) - 4;
                                        int ry = (int)Math.Floor((GetInt(rDict, "y", 0) - y) * sy) - 4;
                                        int rw = (int)Math.Ceiling(GetInt(rDict, "w", 0) * sx) + 8;
                                        int rh = (int)Math.Ceiling(GetInt(rDict, "h", 0) * sy) + 8;
                                        if (rw <= 0 || rh <= 0) continue;
                                        int cx1 = Math.Max(0, rx);
                                        int cy1 = Math.Max(0, ry);
                                        int cx2 = Math.Min(outW, rx + rw);
                                        int cy2 = Math.Min(outH, ry + rh);
                                        if (cx2 > cx1 && cy2 > cy1)
                                        {
                                            g.FillRectangle(pwdBrush, cx1, cy1, cx2 - cx1, cy2 - cy1);
                                            maskedCount++;
                                        }
                                    }
                                }
                            }
                        }
                    }

                    string lumaGridB64 = includeGrid ? ComputeLumaGridBase64(bmp, 16, 16) : "";
                    if (skipJpeg)
                    {
                        return new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "jpegBase64", "" },
                            { "lumaGrid", lumaGridB64 },
                            { "width", outW },
                            { "height", outH },
                            { "cropX", x },
                            { "cropY", y },
                            { "cropW", w },
                            { "cropH", h },
                            { "passwordRectsMasked", maskedCount },
                            { "captureMs", captureMs },
                            { "encodeMs", 0L },
                            { "elapsedMs", swTotal.ElapsedMilliseconds },
                            { "via", "native-gdi-grid" }
                        };
                    }

                    using (var ms = new MemoryStream(65536))
                    {
                        var codec = GetJpegCodec();
                        if (codec != null)
                        {
                            using (var ep = new EncoderParameters(1))
                            {
                                ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                                bmp.Save(ms, codec, ep);
                            }
                        }
                        else
                        {
                            bmp.Save(ms, ImageFormat.Jpeg);
                        }
                        string b64 = Convert.ToBase64String(ms.GetBuffer(), 0, (int)ms.Length);
                        long encodeMs = swEnc.ElapsedMilliseconds;
                        return new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "jpegBase64", b64 },
                            { "lumaGrid", lumaGridB64 },
                            { "width", outW },
                            { "height", outH },
                            { "cropX", x },
                            { "cropY", y },
                            { "cropW", w },
                            { "cropH", h },
                            { "passwordRectsMasked", maskedCount },
                            { "captureMs", captureMs },
                            { "encodeMs", encodeMs },
                            { "elapsedMs", swTotal.ElapsedMilliseconds },
                            { "via", "native-gdi" }
                        };
                    }
                }
            }
            catch (Exception ex)
            {
                return new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "capture_failed: " + Truncate(ex.Message, 140) },
                    { "elapsedMs", swTotal.ElapsedMilliseconds }
                };
            }
            finally
            {
                if (memDc != IntPtr.Zero && oldObj != IntPtr.Zero) NativeWin32.SelectObject(memDc, oldObj);
                if (hBitmap != IntPtr.Zero) NativeWin32.DeleteObject(hBitmap);
                if (memDc != IntPtr.Zero) NativeWin32.DeleteDC(memDc);
                if (screenDc != IntPtr.Zero) NativeWin32.ReleaseDC(IntPtr.Zero, screenDc);
            }
        }

        private static Dictionary<string, object> HandleMoveWindow(Dictionary<string, object> req)
        {
            long rawHwnd = GetLong(req, "hwnd", 0);
            int x = GetInt(req, "x", 0);
            int y = GetInt(req, "y", 0);
            int w = GetInt(req, "w", 0);
            int h = GetInt(req, "h", 0);
            bool activate = GetBool(req, "activate", false);
            if (rawHwnd <= 0 || w < 120 || h < 120)
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_move_window_args" } };
            }
            var hwnd = new IntPtr(rawHwnd);
            if (!NativeWin32.IsWindowVisible(hwnd))
            {
                return new Dictionary<string, object> { { "ok", false }, { "error", "window_not_visible" } };
            }
            // Restore if minimized or maximized so SetWindowPos applies exact multi-monitor bounds cleanly
            NativeWin32.ShowWindow(hwnd, 9); // SW_RESTORE
            uint flags = 0x0004 | 0x0040; // SWP_NOZORDER | SWP_SHOWWINDOW
            if (!activate) flags |= 0x0010; // SWP_NOACTIVATE
            bool ok = NativeWin32.SetWindowPos(hwnd, IntPtr.Zero, x, y, w, h, flags);
            NativeWin32.RECT after;
            NativeWin32.GetWindowRect(hwnd, out after);
            return new Dictionary<string, object>
            {
                { "ok", ok },
                { "hwnd", rawHwnd },
                { "rect", new Dictionary<string, object> { { "x", after.Left }, { "y", after.Top }, { "w", after.Right - after.Left }, { "h", after.Bottom - after.Top } } }
            };
        }
    }
}
