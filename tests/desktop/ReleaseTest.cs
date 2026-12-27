// Compiled only into WindowTest. Never call the public service, execute a
// downloaded file, or touch an installed user's download directory.
using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace AccStudio
{
    internal sealed class ReleaseTest : HttpMessageHandler
    {
        const string Digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        internal string Mode;
        internal int Downloads;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage message, CancellationToken cancel)
        {
            var url = message.RequestUri;
            if (url.AbsoluteUri == "https://api.github.com/repos/timmy518/acc-studio-desktop/releases/latest") {
                var asset = new {
                    id = 22, name = "ACC-Studio-Desktop-10.0.0-win-x64" + (AppUpdates.Installed ? "-Setup.exe" : ".zip"),
                    size = 3, state = "uploaded", digest = Digest
                };
                return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content =
                    new StringContent(Runtime.Json(new {
                        id = Mode == "changed" ? 78 : 77, draft = false, prerelease = false,
                        tag_name = "v10.0.0", assets = new[] { asset }
                    })) });
            }
            if (url.AbsoluteUri == "https://api.github.com/repos/timmy518/acc-studio-desktop/releases/assets/22") {
                Downloads++;
                if (message.Headers.Accept.ToString() != "application/octet-stream") throw new Exception("wrong asset type");
                if (Mode != "direct") {
                    var redirect = new HttpResponseMessage(HttpStatusCode.Found);
                    redirect.Headers.Location = new Uri(Mode == "outside" ? "https://example.org/file" :
                        "https://release-assets.githubusercontent.com/fixture");
                    return Task.FromResult(redirect);
                }
            } else if (url.AbsoluteUri != "https://release-assets.githubusercontent.com/fixture") {
                throw new Exception("unapproved asset location");
            }
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) {
                Content = new StringContent(Mode == "corrupt" ? "xyz" : Mode == "oversize" ? "abcd" : "abc")
            });
        }

        internal static async Task Run()
        {
            using (var fake = new ReleaseTest())
            using (var client = new HttpClient(fake)) {
                var offer = await AppUpdates.Latest(client);
                var dir = Path.Combine(Runtime.Home, "downloads");
                var progress = new Progress<int>();
                foreach (var mode in new[] { "changed", "outside", "oversize", "corrupt", "direct", "redirect" }) {
                    fake.Mode = mode;
                    try {
                        string file = await AppUpdates.Download(offer, progress, CancellationToken.None, client);
                        if ((mode != "direct" && mode != "redirect") || File.ReadAllText(file) != "abc" ||
                            !file.StartsWith(dir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                            throw new Exception("bad download " + mode);
                        File.Delete(file);
                        Directory.Delete(Path.GetDirectoryName(file));
                    }
                    catch (InvalidDataException) {
                        if (mode == "direct" || mode == "redirect") throw;
                        if (Directory.Exists(dir) && Directory.GetFileSystemEntries(dir).Length != 0)
                            throw new Exception("incomplete download left in test profile");
                    }
                }
                if (fake.Downloads != 5) throw new Exception("changed offers should not start downloads");
            }
        }
    }
}
