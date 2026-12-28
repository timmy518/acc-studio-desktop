using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AccStudio
{
    // The shell has a different repository and version from the engine.
    // Only the native settings view can confirm a download or start setup.
    internal static class AppUpdates
    {
        internal const string Project = "https://github.com/timmy518/acc-studio-desktop";
        const string Api = "https://api.github.com/repos/timmy518/acc-studio-desktop/releases/";
        internal static readonly string Current = Assembly.GetExecutingAssembly().GetName().Version.ToString(3);
        internal static readonly bool Installed = string.Equals(
            Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\'),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "ACC Studio Desktop"),
            StringComparison.OrdinalIgnoreCase);
        // The first panel paint needs Installed, even when release checks are off.
        static readonly Lazy<HttpClient> Client = new Lazy<HttpClient>(() => {
            var client = new HttpClient(new HttpClientHandler {
                UseCookies = false, AllowAutoRedirect = false
            }) { Timeout = TimeSpan.FromSeconds(30), MaxResponseContentBufferSize = 512 * 1024 };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("ACC-Studio-Desktop/" + Current);
            return client;
        });
        internal const int BufferSize = 64 * 1024;

        internal sealed class Asset
        {
            public long id { get; set; }
            public string name { get; set; }
            public string digest { get; set; }
            public string state { get; set; }
            public long size { get; set; }
        }
        internal sealed class Release
        {
            public long id { get; set; }
            public string tag_name { get; set; }
            public bool? draft { get; set; }
            public bool? prerelease { get; set; }
            public Asset[] assets { get; set; }
        }
        internal sealed class Offer
        {
            internal long Id;
            internal string Version;
            internal Asset Asset;
            internal bool Same(Offer other) => other != null && Id == other.Id && Version == other.Version &&
                Asset.id == other.Asset.id && Asset.name == other.Asset.name &&
                Asset.digest == other.Asset.digest && Asset.size == other.Asset.size;
        }

        internal static bool Stable(string v) =>
            Regex.IsMatch(v ?? "", @"\A(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}\z");

        internal static Offer Select(Release data, string current, bool installed)
        {
            if (data == null || data.id <= 0 || data.draft != false || data.prerelease != false ||
                data.tag_name?.StartsWith("v", StringComparison.Ordinal) != true) return null;
            string v = data.tag_name.Substring(1);
            if (!Stable(v) || new Version(v) <= new Version(current)) return null;
            var name = "ACC-Studio-Desktop-" + v + "-win-x64" + (installed ? "-Setup.exe" : ".zip");
            var asset = data.assets?.SingleOrDefault(a => a?.name == name);
            if (asset == null || asset.state != "uploaded" || asset.id <= 0 ||
                asset.size <= 0 || asset.size > 768L * 1024 * 1024 ||
                !Regex.IsMatch(asset.digest ?? "", @"\Asha256:[a-f0-9]{64}\z")) throw new InvalidDataException();
            return new Offer { Version = v, Id = data.id, Asset = asset };
        }
        internal static async Task<Offer> Latest(HttpClient client = null)
        {
            using (var res = await (client ?? Client.Value).GetAsync(Api + "latest").ConfigureAwait(false))
            {
                if (res.StatusCode == HttpStatusCode.NotFound) return null;
                res.EnsureSuccessStatusCode();
                return Select(Runtime.Parse<Release>(await res.Content.ReadAsStringAsync().ConfigureAwait(false)), Current, Installed);
            }
        }
        internal static bool ValidRedirect(Uri uri) => uri != null && uri.IsAbsoluteUri &&
            uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && string.IsNullOrEmpty(uri.UserInfo) &&
            (uri.IdnHost == "release-assets.githubusercontent.com" || uri.IdnHost == "objects.githubusercontent.com" ||
             uri.IdnHost == "github-releases.githubusercontent.com");

        static async Task<HttpResponseMessage> Response(HttpClient client, long asset, CancellationToken cancel)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Get, Api + "assets/" + asset))
            {
                request.Headers.Accept.ParseAdd("application/octet-stream");
                var result = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel).ConfigureAwait(false);
                if (result.StatusCode == HttpStatusCode.OK) return result;
                var target = result.Headers.Location;
                using (result)
                    if (result.StatusCode != HttpStatusCode.Found || !ValidRedirect(target)) throw new InvalidDataException();
                return await client.GetAsync(target, HttpCompletionOption.ResponseHeadersRead, cancel).ConfigureAwait(false);
            }
        }

        internal static void Verify(Stream stream, Asset asset)
        {
            if (stream.Length != asset.size) throw new InvalidDataException();
            using (var hash = SHA256.Create()) {
                string actual = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
                if (asset.digest != "sha256:" + actual) throw new InvalidDataException();
            }
        }

        internal static async Task<string> Download(Offer selected, IProgress<int> progress, CancellationToken cancel, HttpClient client = null)
        {
            client = client ?? Client.Value;
            if (!selected.Same(await Latest(client).ConfigureAwait(false))) throw new InvalidDataException();
            var asset = selected.Asset;
            var dir = Path.Combine(Runtime.Home, "downloads", Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            string file = Path.Combine(dir, asset.name);
            using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancel))
            {
                timeout.CancelAfter(TimeSpan.FromMinutes(15));
                var token = timeout.Token;
                try {
                    using (var response = await Response(client, asset.id, token).ConfigureAwait(false)) {
                        if (response.StatusCode != HttpStatusCode.OK ||
                            response.Content.Headers.ContentLength.HasValue && response.Content.Headers.ContentLength.Value != asset.size)
                            throw new InvalidDataException();
                        using (var input = await response.Content.ReadAsStreamAsync().ConfigureAwait(false))
                        using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None, BufferSize, true))
                        using (token.Register(() => input.Dispose())) {
                            byte[] buffer = new byte[BufferSize];
                            int count, last = -1;
                            long received = 0;
                            while ((count = await input.ReadAsync(buffer, 0, buffer.Length, token).ConfigureAwait(false)) > 0) {
                                received += count;
                                if (received > asset.size) throw new InvalidDataException();
                                await output.WriteAsync(buffer, 0, count, token).ConfigureAwait(false);
                                int percent = (int)(received * 100 / asset.size);
                                if (percent != last) progress.Report(last = percent);
                            }
                        }
                    }
                    using (var stream = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read, BufferSize,
                        FileOptions.SequentialScan))
                        await Task.Run(() => Verify(stream, asset), token).ConfigureAwait(false);
                    return file;
                }
                catch {
                    try { File.Delete(file); Directory.Delete(dir); } catch (Exception) {}
                    throw;
                }
            }
        }

        // Keep the verified file open without write/delete sharing until setup
        // has been launched. A portable ZIP never starts an installer.
        internal static void Open(string file)
        {
            var start = Installed ?
                new ProcessStartInfo(file) { WorkingDirectory = Environment.SystemDirectory, UseShellExecute = false } :
                new ProcessStartInfo(Path.GetDirectoryName(file)) { UseShellExecute = true };
            using (Process.Start(start)) { }
        }
    }
}
