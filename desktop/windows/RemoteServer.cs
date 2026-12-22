using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AccStudio
{
    // Remote servers keep the existing web login. This probe never receives a
    // cookie jar, credentials or a password. /api/reload is local-only.
    internal static class RemoteServer
    {
        internal const string InvalidAddress = "HTTPS 서버 주소 또는 대화 링크를 입력하세요. 로그인 정보와 쿼리는 제외하세요.";

        // Accept the server's own login and chat links when pasted from a
        // browser. Only the canonical origin is ever written to preferences.
        internal static string FromInput(string input, out string chat)
        {
            chat = null;
            string value = input?.Trim();
            if (string.IsNullOrEmpty(value) || value.Length > 700) return null;
            int hash = value.IndexOf('#');
            if (hash >= 0) {
                string fragment = value.Substring(hash);
                if (!DesktopWindow.ConversationFragment(fragment)) return null;
                chat = fragment;
                value = value.Substring(0, hash);
            } else if (value.EndsWith("/login", StringComparison.Ordinal))
                value = value.Substring(0, value.Length - 5);
            return Origin(value);
        }

        internal static string Origin(string input)
        {
            string value = input?.Trim();
            if (string.IsNullOrEmpty(value) || value.Length > 512 ||
                !Regex.IsMatch(value, @"\Ahttps://(?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[0-9]{1,5})?/?\z",
                    RegexOptions.IgnoreCase | RegexOptions.CultureInvariant) ||
                !Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Port < 1 ||
                uri.HostNameType == UriHostNameType.Basic || uri.HostNameType == UriHostNameType.Unknown ||
                uri.Host.EndsWith(".") || uri.Host.Contains("..") || uri.Host == "desktop.acc-studio.invalid")
                return null;
            // Do not let different parsers interpret shortened, octal or
            // integer IP literals as a different host than the user saw.
            if (uri.HostNameType == UriHostNameType.IPv4 &&
                value.Substring(8).TrimEnd('/').Split(':')[0] != uri.Host) return null;
            if (uri.HostNameType == UriHostNameType.Dns && Regex.IsMatch(uri.Host, @"(?:^|\.)(?:[0-9]+|0x[0-9a-f]+)$")) return null;
            if (uri.HostNameType == UriHostNameType.IPv6) {
                if (!IPAddress.TryParse(uri.Host.Trim('[', ']'), out var ip)) return null;
                return "https://[" + ip + "]" + (uri.IsDefaultPort ? "" : ":" + uri.Port) + "/";
            }
            return uri.GetLeftPart(UriPartial.Authority) + "/";
        }

        internal static string Profile(string origin)
        {
            using (var sha = SHA256.Create())
                return Path.Combine(Runtime.Home, "remote", BitConverter.ToString(
                    sha.ComputeHash(Encoding.UTF8.GetBytes(origin))).Replace("-", ""));
        }

        static async Task<string> Read(Uri uri, HttpStatusCode expected, string mediaType, CancellationToken token)
        {
            var request = WebRequest.CreateHttp(uri);
            request.AllowAutoRedirect = false;
            request.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            request.Headers[HttpRequestHeader.CacheControl] = "no-store";
            request.CachePolicy = new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
            request.UseDefaultCredentials = false;
            request.CookieContainer = null;
#if INTEGRATION
            DesktopWindow.PinFixture(request);
#endif
            using (token.Register(request.Abort))
            {
                HttpWebResponse response;
                try { response = (HttpWebResponse)await request.GetResponseAsync(); }
                catch (WebException e) when (e.Response is HttpWebResponse)
                { response = (HttpWebResponse)e.Response; }
                using (response)
                {
                    if (response.StatusCode != expected ||
                        !string.Equals(response.ContentType?.Split(';')[0].Trim(), mediaType, StringComparison.OrdinalIgnoreCase)) return null;
                    using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    {
                        char[] buffer = new char[65536];
                        int count = await reader.ReadBlockAsync(buffer, 0, buffer.Length);
                        return count == buffer.Length ? null : new string(buffer, 0, count);
                    }
                }
            }
        }

        internal sealed class Identity
        {
            public string id { get; set; }
            public string role { get; set; }
            public int protocol { get; set; }
            public bool standby { get; set; }
            internal bool Matches(string expected) => protocol == 1 && role == "nas-coordinator" &&
                Guid.TryParseExact(id, "D", out _) && (string.IsNullOrEmpty(expected) || expected == id);
        }

        // Login cookies and WebView permissions remain scoped to each exact
        // origin. Even a user-entered alternate must prove the saved NAS ID.
        static async Task<Identity> Identify(Uri origin, string expected)
        {
            try {
                using (var timeout = new CancellationTokenSource(3600)) {
                    var raw = await Read(new Uri(origin, "api/central/identity"), HttpStatusCode.OK, "application/json", timeout.Token);
                    if (raw == null) return null;
                    var info = Runtime.Parse<Identity>(raw);
                    return info?.Matches(expected) == true ? info : null;
                }
            } catch (Exception) { return null; }
        }

        internal static async Task<Identity> Inspect(string origin)
        {
            if (origin == null || origin != Origin(origin)) return null;
            var info = await Identify(new Uri(origin), null);
            if (info == null || await Probe(new Choice { remote = origin, port = 0 }, true) == null) return null;
            return info;
        }

        internal static async Task<Status> Choose(Choice choice, bool skipActive)
        {
            if (!choice.Valid || !choice.Remote) return null;
            foreach (string origin in choice.Routes) {
                if (skipActive && origin == choice.Address.AbsoluteUri) continue;
                if (origin != choice.remote && (choice.primaryOnly || string.IsNullOrEmpty(choice.serverId))) break;
                var id = await Identify(new Uri(origin), choice.serverId);
                if (id == null || (id.standby && (skipActive || origin != choice.remote))) continue;
                var result = await Probe(new Choice { remote = origin, port = 0 }, true);
                if (result == null) continue;
                choice.serverId = id.id;
                choice.ActiveRemote = origin;
                return result;
            }
            return null;
        }

        internal static async Task<Status> Probe(Choice choice, bool full)
        {
            if (!choice.Remote || !choice.Valid) return null;
            try
            {
                using (var timeout = new CancellationTokenSource(full ? 15000 : 9000))
                {
                    var origin = choice.Address;
                    if (choice.Central && await Identify(origin, choice.serverId) == null) return null;
                    // A misconfigured proxy that grants loopback access must
                    // not be accepted as a password-protected remote server.
                    if (full)
                    {
                        var guest = await Read(new Uri(origin, "api/meta"), HttpStatusCode.Unauthorized,
                            "application/json", timeout.Token);
                        if (guest == null || Runtime.Parse<GuestResponse>(guest)?.error != "login required") return null;
                    }
                    string page = await Read(new Uri(origin, "login"), HttpStatusCode.OK, "text/html", timeout.Token);
                    if (page == null || !page.Contains("ACC Studio") || !page.Contains("/api/login") ||
                        !page.Contains("X-Agent-Chat")) return null;
                    return new Status { ok = true };
                }
            }
            catch (Exception) { return null; }
        }

        sealed class GuestResponse { public string error { get; set; } }
    }
}
