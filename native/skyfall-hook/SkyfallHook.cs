using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

namespace SkyfallHook
{
    /// <summary>
    /// Zero-dependency ~15 KB native PreInvocation & SessionStart hook forwarder for Google Antigravity.
    /// Cold-starts in ~12-18 ms (vs ~280 ms for python.exe), fast-exits invocationNum != 0 in <15 ms
    /// without disk or socket I/O, checks Win32 process liveness in 0.03 ms, and forwards turn-0
    /// payloads over a TCP_NODELAY loopback socket to warm V8 Skyfall Desktop `/v1/preinvoke`.
    /// </summary>
    internal static class Program
    {
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, int dwProcessId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr hProcess, out uint lpExitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr hObject);

        private static readonly Regex InvNumRx = new Regex("\"invocationNum\"\\s*:\\s*(-?\\d+)", RegexOptions.Compiled);
        private static readonly Regex PortRx = new Regex("\"port\"\\s*:\\s*(\\d+)", RegexOptions.Compiled);
        private static readonly Regex PidRx = new Regex("\"pid\"\\s*:\\s*(\\d+)", RegexOptions.Compiled);
        private static readonly Regex TokenRx = new Regex("\"token\"\\s*:\\s*\"([a-fA-F0-9]{32,128})\"", RegexOptions.Compiled);
        private static readonly Regex JsonStrFieldRx = new Regex("\"(skyfallExe|electronExe|desktopDir)\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"", RegexOptions.Compiled);

        private static bool IsPidAlive(int pid)
        {
            if (pid <= 0) return false;
            IntPtr h = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
            if (h == IntPtr.Zero) return false;
            try
            {
                uint code;
                return GetExitCodeProcess(h, out code) && code == 259 /* STILL_ACTIVE */;
            }
            finally
            {
                CloseHandle(h);
            }
        }

        private static string GetBridgeFilePath()
        {
            string custom = Environment.GetEnvironmentVariable("SKYFALL_BRIDGE_FILE");
            if (!string.IsNullOrWhiteSpace(custom)) return custom.Trim();
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return Path.Combine(home, ".freefall", "skyfall-desktop-bridge.json");
        }

        private static bool TryReadBridge(out int port, out string token)
        {
            port = 0;
            token = "";
            try
            {
                string path = GetBridgeFilePath();
                if (!File.Exists(path)) return false;
                string raw = File.ReadAllText(path, Encoding.UTF8);
                Match mp = PortRx.Match(raw);
                Match mt = TokenRx.Match(raw);
                if (!mp.Success || !mt.Success) return false;
                int p = int.Parse(mp.Groups[1].Value);
                if (p < 1 || p > 65535) return false;
                Match mpid = PidRx.Match(raw);
                if (mpid.Success)
                {
                    int pid = int.Parse(mpid.Groups[1].Value);
                    if (!IsPidAlive(pid)) return false;
                }
                port = p;
                token = mt.Groups[1].Value;
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static void TryPrewarmDesktop()
        {
            try
            {
                string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                string infoPath = Path.Combine(home, ".freefall", "skyfall-install.json");
                if (!File.Exists(infoPath)) return;
                string raw = File.ReadAllText(infoPath, Encoding.UTF8);
                string skyfallExe = "";
                string electronExe = "";
                string desktopDir = "";
                foreach (Match m in JsonStrFieldRx.Matches(raw))
                {
                    string k = m.Groups[1].Value;
                    string v = Regex.Unescape(m.Groups[2].Value);
                    if (k == "skyfallExe") skyfallExe = v;
                    else if (k == "electronExe") electronExe = v;
                    else if (k == "desktopDir") desktopDir = v;
                }

                string exe = !string.IsNullOrEmpty(skyfallExe) && File.Exists(skyfallExe)
                    ? skyfallExe
                    : (!string.IsNullOrEmpty(electronExe) && File.Exists(electronExe) ? electronExe : "");
                if (string.IsNullOrEmpty(exe)) return;

                var psi = new ProcessStartInfo
                {
                    FileName = exe,
                    Arguments = (exe == skyfallExe) ? "" : ".",
                    WorkingDirectory = (!string.IsNullOrEmpty(desktopDir) && Directory.Exists(desktopDir)) ? desktopDir : Path.GetDirectoryName(exe),
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                Process.Start(psi);
            }
            catch { }
        }

        private static string PostPreInvoke(int port, string token, byte[] bodyBytes)
        {
            using (var client = new TcpClient())
            {
                client.NoDelay = true;
                client.ReceiveTimeout = 2400;
                client.SendTimeout = 1200;
                var ar = client.BeginConnect("127.0.0.1", port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(400))
                {
                    return null;
                }
                client.EndConnect(ar);

                using (NetworkStream stream = client.GetStream())
                {
                    string head =
                        "POST /v1/preinvoke HTTP/1.1\r\n" +
                        "Host: 127.0.0.1:" + port + "\r\n" +
                        "Authorization: Bearer " + token + "\r\n" +
                        "Content-Type: application/json\r\n" +
                        "Content-Length: " + bodyBytes.Length + "\r\n" +
                        "Connection: close\r\n\r\n";
                    byte[] headBytes = Encoding.ASCII.GetBytes(head);
                    byte[] packet = new byte[headBytes.Length + bodyBytes.Length];
                    Buffer.BlockCopy(headBytes, 0, packet, 0, headBytes.Length);
                    Buffer.BlockCopy(bodyBytes, 0, packet, headBytes.Length, bodyBytes.Length);
                    stream.Write(packet, 0, packet.Length);
                    stream.Flush();

                    using (var ms = new MemoryStream())
                    {
                        byte[] buf = new byte[4096];
                        int n;
                        while ((n = stream.Read(buf, 0, buf.Length)) > 0)
                        {
                            ms.Write(buf, 0, n);
                        }
                        byte[] respBytes = ms.ToArray();
                        string full = Encoding.UTF8.GetString(respBytes);
                        int sep = full.IndexOf("\r\n\r\n", StringComparison.Ordinal);
                        if (sep < 0) return null;
                        string statusLine = full.Substring(0, full.IndexOf("\r\n", StringComparison.Ordinal));
                        if (!statusLine.Contains(" 200 ")) return null;
                        string jsonBody = full.Substring(sep + 4).Trim();
                        return jsonBody.StartsWith("{", StringComparison.Ordinal) ? jsonBody : null;
                    }
                }
            }
        }

        private static int Main()
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            string rawIn;
            try
            {
                rawIn = Console.In.ReadToEnd();
            }
            catch
            {
                Console.Out.WriteLine("{}");
                return 0;
            }

            if (string.IsNullOrWhiteSpace(rawIn))
            {
                Console.Out.WriteLine("{}");
                return 0;
            }

            if (rawIn.IndexOf("\"SessionStart\"", StringComparison.Ordinal) >= 0)
            {
                int p;
                string t;
                if (!TryReadBridge(out p, out t))
                {
                    TryPrewarmDesktop();
                }
                Console.Out.WriteLine("{}");
                return 0;
            }

            // Ultra-fast exit (<12 ms) for follow-up tool loops (invocationNum >= 1)
            Match mInv = InvNumRx.Match(rawIn);
            if (mInv.Success && mInv.Groups[1].Value != "0")
            {
                Console.Out.WriteLine("{}");
                return 0;
            }

            int port;
            string token;
            if (!TryReadBridge(out port, out token))
            {
                TryPrewarmDesktop();
                Console.Out.WriteLine("{}");
                return 0;
            }

            try
            {
                byte[] bodyBytes = Encoding.UTF8.GetBytes(rawIn);
                string resp = PostPreInvoke(port, token, bodyBytes);
                Console.Out.WriteLine(string.IsNullOrEmpty(resp) ? "{}" : resp);
            }
            catch
            {
                Console.Out.WriteLine("{}");
            }
            return 0;
        }
    }
}
