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

        // Most login probes fit in one small block. Keep the original
        // exclusive character limit even for chunked or compressed replies.
        internal static async Task<string> ReadBody(StreamReader reader)
        {
            const int limit = 65536;
            var buffer = new char[8192];
            int count = await reader.ReadBlockAsync(buffer, 0, buffer.Length).ConfigureAwait(false);
            if (count < buffer.Length) return new string(buffer, 0, count);
            var body = new StringBuilder();
            while (body.Length + count < limit) {
                body.Append(buffer, 0, count);
                if (count < buffer.Length) return body.ToString();
                count = await reader.ReadBlockAsync(buffer, 0, buffer.Length).ConfigureAwait(false);
            }
            return null;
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
                try { response = (HttpWebResponse)await request.GetResponseAsync().ConfigureAwait(false); }
                catch (WebException e) when (e.Response is HttpWebResponse)
                { response = (HttpWebResponse)e.Response; }
                using (response)
                {
                    if (response.StatusCode != expected ||
                        !string.Equals(response.ContentType?.Split(';')[0].Trim(), mediaType, StringComparison.OrdinalIgnoreCase)) return null;
                    using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                        return await ReadBody(reader).ConfigureAwait(false);
                }
            }
        }

        internal static async Task<Status> Probe(Choice choice, bool full)
        {
            if (!choice.Remote || !choice.Valid) return null;
            try
            {
                using (var timeout = new CancellationTokenSource(full ? 15000 : 9000))
                {
                    var origin = choice.Address;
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
