using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace SkyfallNativeHost
{
    internal static class Program
    {
        private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 1024 * 1024 };

        private static string GetBridgeFilePath()
        {
            var envPath = Environment.GetEnvironmentVariable("SKYFALL_EXT_BRIDGE_FILE");
            if (!string.IsNullOrWhiteSpace(envPath)) return envPath.Trim();
            var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            return Path.Combine(home, ".freefall", "skyfall-ext-bridge.json");
        }

        private static Dictionary<string, object> HandleMessage(Dictionary<string, object> msg)
        {
            var type = "get_pair";
            if (msg != null && msg.ContainsKey("type") && msg["type"] != null)
            {
                type = Convert.ToString(msg["type"]).Trim();
            }

            if (string.Equals(type, "ping", StringComparison.OrdinalIgnoreCase))
            {
                return new Dictionary<string, object>
                {
                    { "ok", true },
                    { "pong", true },
                    { "host", "com.skyfall.bridge" },
                    { "runtime", "native-exe" },
                    { "version", "3.0.0" }
                };
            }

            if (string.Equals(type, "get_pair", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    var path = GetBridgeFilePath();
                    if (!File.Exists(path))
                    {
                        return new Dictionary<string, object> { { "ok", false }, { "error", "skyfall_not_running" } };
                    }
                    var rawText = File.ReadAllText(path, Encoding.UTF8).TrimStart('\uFEFF');
                    var parsed = Json.DeserializeObject(rawText) as Dictionary<string, object>;
                    if (parsed == null)
                    {
                        return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_bridge_metadata" } };
                    }
                    int port = 0;
                    if (parsed.ContainsKey("port") && parsed["port"] != null)
                    {
                        int.TryParse(Convert.ToString(parsed["port"]), out port);
                    }
                    var token = parsed.ContainsKey("token") && parsed["token"] != null
                        ? Convert.ToString(parsed["token"])
                        : "";
                    if (port < 1024 || port > 65535 || token.Length < 32)
                    {
                        return new Dictionary<string, object> { { "ok", false }, { "error", "invalid_bridge_metadata" } };
                    }
                    return new Dictionary<string, object>
                    {
                        { "ok", true },
                        { "port", port },
                        { "token", token },
                        { "runtime", "native-exe" },
                        { "version", "3.0.0" }
                    };
                }
                catch (Exception ex)
                {
                    return new Dictionary<string, object> { { "ok", false }, { "error", ex.Message ?? "bridge_read_failed" } };
                }
            }

            return new Dictionary<string, object> { { "ok", false }, { "error", "unknown_type:" + type } };
        }

        private static bool ReadExact(Stream s, byte[] buf, int count)
        {
            int offset = 0;
            while (offset < count)
            {
                int n = s.Read(buf, offset, count - offset);
                if (n <= 0) return false;
                offset += n;
            }
            return true;
        }

        private static void WriteFrame(Stream stdout, object payload)
        {
            var bytes = Encoding.UTF8.GetBytes(Json.Serialize(payload));
            var len = BitConverter.GetBytes((uint)bytes.Length);
            stdout.Write(len, 0, 4);
            stdout.Write(bytes, 0, bytes.Length);
            stdout.Flush();
        }

        [STAThread]
        public static int Main(string[] args)
        {
            var stdin = Console.OpenStandardInput();
            var stdout = Console.OpenStandardOutput();
            var hdr = new byte[4];

            while (ReadExact(stdin, hdr, 4))
            {
                uint length = BitConverter.ToUInt32(hdr, 0);
                if (length == 0 || length > 1024 * 1024)
                {
                    return 1;
                }
                var body = new byte[length];
                if (!ReadExact(stdin, body, (int)length))
                {
                    return 0;
                }
                try
                {
                    var text = Encoding.UTF8.GetString(body);
                    var msg = Json.DeserializeObject(text) as Dictionary<string, object>;
                    WriteFrame(stdout, HandleMessage(msg));
                }
                catch
                {
                    WriteFrame(stdout, new Dictionary<string, object> { { "ok", false }, { "error", "invalid_json" } });
                }
            }
            return 0;
        }
    }
}
