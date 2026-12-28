using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;

namespace AccStudio
{
    internal sealed class EngineUpdate
    {
        public string state { get; set; }
        public int pid { get; set; }
        public long id { get; set; }
        public string sha { get; set; }
        public string version { get; set; }
        public long @checked { get; set; }
        internal string Key => id + "-" + version + "-" + sha;

        // The engine publishes by rename. Close the handle before parsing
        // and compare the actual text, including same-size replacements.
        string source;
        internal static EngineUpdate Read(string path, int pid, EngineUpdate previous)
        {
            try {
                string text;
                using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                using (var reader = new StreamReader(file)) text = reader.ReadToEnd();
                if (previous?.pid == pid && previous.source == text) return previous;
                var current = Runtime.Parse<EngineUpdate>(text);
                if (current == null || current.pid != pid || (current.version != null && !AppUpdates.Stable(current.version)))
                    return null;
                if (text.Length <= 4096) current.source = text;
                return current;
            }
            catch (Exception) { return null; }
        }
    }
    internal sealed class UpdateSettings
    {
        public bool automatic { get; set; } = true;
    }

    internal sealed partial class DesktopWindow
    {
        readonly System.Windows.Forms.Timer updateClock = new System.Windows.Forms.Timer { Interval = 2500 };
        readonly CancellationTokenSource cancelDownload = new CancellationTokenSource();
        readonly string engineStatus = Path.Combine(Runtime.Data, "engine-update.json");
        readonly string enginePrefs = Path.Combine(Runtime.Data, "engine-preferences.json");
#if INTEGRATION
        readonly bool updatesEnabled = true; // No external checks in WindowTest.
#else
        readonly bool updatesEnabled = Environment.GetEnvironmentVariable("AGENTCHAT_RELEASE_CHECK") != "0";
#endif
        EngineUpdate engineUpdate;
        AppUpdates.Offer appOffer;
        string appState = "idle", download;
        int percent;
        bool automatic = true, checkingApp, fetching;
        DateTime nextAppCheck = DateTime.MinValue;
        bool OwnServer => Connected && choice.own && !choice.Remote;
        string AppKey => appOffer == null ? null : appOffer.Id + "-" + appOffer.Asset.id + "-" + appOffer.Asset.digest;

        void InitUpdates()
        {
            automatic = !File.Exists(enginePrefs) || Runtime.Read<UpdateSettings>(enginePrefs)?.automatic == true;
            updateClock.Tick += (sender, args) => {
                if (closing || !ready) return;
                ReadEngineUpdate();
#if !INTEGRATION
                if (updatesEnabled && DateTime.UtcNow >= nextAppCheck) _ = CheckApp();
#endif
            };
            updateClock.Start();
        }

        void ReadEngineUpdate()
        {
            var current = OwnServer ? EngineUpdate.Read(engineStatus, status.pid, engineUpdate) : null;
            if (current == engineUpdate) return;
            if (engineUpdate?.@checked == current?.@checked && engineUpdate?.state == current?.state &&
                engineUpdate?.Key == current?.Key && engineUpdate?.pid == current?.pid) return;
            engineUpdate = current;
            PaintPanel();
        }

        object UpdateState()
        {
            var e = OwnServer && engineUpdate?.pid == status.pid ? engineUpdate : null;
            return new {
                enabled = updatesEnabled, automatic, installed = AppUpdates.Installed,
                app = appState, appVersion = appOffer?.Version, appKey = AppKey, percent,
                engine = e?.state, engineVersion = e?.version, engineKey = e?.Key,
            };
        }

        async Task CheckApp()
        {
            if (checkingApp || fetching || !updatesEnabled || closing) return;
            checkingApp = true;
            appState = "checking";
            PaintPanel();
            try {
                var found = await AppUpdates.Latest();
                if (found == null || !found.Same(appOffer)) download = null;
                appOffer = found;
                appState = found == null ? "current" : download == null ? "available" : "ready";
                nextAppCheck = DateTime.UtcNow.AddHours(1);
            }
            catch (Exception) {
                appState = "error";
                nextAppCheck = DateTime.UtcNow.AddMinutes(10);
            }
            finally {
                checkingApp = false;
                PaintPanel();
            }
        }

        void RequestEngine(string action)
        {
            if (!OwnServer || !updatesEnabled || offline || status.detached) return;
            var e = engineUpdate;
            Runtime.Write(Path.Combine(Runtime.Data, "engine-request.json"), new {
                action, status.pid, id = e?.id, sha = e?.sha, version = e?.version,
                nonce = Guid.NewGuid().ToString("N"), at = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            });
        }

        async Task DownloadApp()
        {
            fetching = true;
            percent = 0;
            appState = "downloading";
            PaintPanel();
            try {
                var progress = new Progress<int>(n => {
                    if (closing || !fetching) return;
                    percent = n;
                    PaintPanel();
                });
                download = await AppUpdates.Download(appOffer, progress, cancelDownload.Token);
                appState = "ready";
            }
            catch (Exception) { appState = "error"; download = null; }
            finally { fetching = false; PaintPanel(); }
        }

        async Task OpenUpdate()
        {
            if (AppUpdates.Installed && !OwnServer && Runtime.Owner() != null) {
                Fail(T("전용 서버에서 작업을 마친 뒤 서버를 중지하고 다시 시도하세요."));
                return;
            }
            fetching = true;
            appState = "verifying";
            PaintPanel();
            try {
                if (!appOffer.Same(await AppUpdates.Latest())) throw new InvalidDataException();
                using (var file = new FileStream(download, FileMode.Open, FileAccess.Read, FileShare.Read, AppUpdates.BufferSize,
                    FileOptions.SequentialScan)) {
                    await Task.Run(() => AppUpdates.Verify(file, appOffer.Asset));
                    if (closing || pending || question != null) return;
                    if (AppUpdates.Installed) await Disconnect(true, () => AppUpdates.Open(download));
                    else AppUpdates.Open(download);
                }
                appState = "ready";
            }
            catch (Exception) { appState = "error"; download = null; }
            finally {
                fetching = false;
                if (appState == "verifying") appState = "ready";
                PaintPanel();
            }
        }

        async Task UpdateAction(Request req)
        {
            if (!expanded || !updatesEnabled || closing || question != null) return;
            var e = OwnServer && engineUpdate?.pid == status.pid && engineUpdate.Key == req.updateKey ? engineUpdate : null;
            switch (req.action) {
                case "updateAutomatic":
                    Directory.CreateDirectory(Runtime.Data);
                    Runtime.Write(enginePrefs, new UpdateSettings { automatic = req.automatic });
                    automatic = req.automatic;
                    if (automatic) RequestEngine("check");
                    PaintPanel();
                    break;
                case "updateCheck":
                    RequestEngine("check");
#if !INTEGRATION
                    await CheckApp();
#endif
                    break;
                case "updateEngine":
                    if (e?.state == "available") RequestEngine("install");
                    break;
                case "updateRestart":
                    if (e?.state != "restart" || status.detached || offline) return;
                    var before = choice;
                    await Disconnect(false);
                    if (!Connected && !closing) await Connect(before);
                    break;
                case "updateEngineNotes":
                    if (e != null && AppUpdates.Stable(e.version))
                        Program.Open("https://github.com/timmy518/acc-studio/releases/tag/v" + e.version);
                    break;
                case "updateAppNotes":
                    if (appOffer != null && AppKey == req.updateKey)
                        Program.Open(AppUpdates.Project + "/releases/tag/v" + appOffer.Version);
                    break;
                case "updateApp":
                    if (checkingApp || fetching || appOffer == null || req.updateKey != AppKey) return;
                    if (appState == "available") await DownloadApp();
                    else if (appState == "ready" && download != null) await OpenUpdate();
                    break;
            }
        }
    }
}
