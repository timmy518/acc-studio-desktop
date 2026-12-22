using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace AccStudio
{
    // Persist only the connection choice. Never store a password or the meta response.
    internal sealed class Choice
    {
        internal static Choice FirstRun() => new Choice { own = true, port = 47863 };
        public bool own { get; set; }
        public string remote { get; set; }
        public int port { get; set; } = 47862;
        public bool lan { get; set; }
        public bool auto { get; set; } = true;
        public bool sessions { get; set; }
        public string lang { get; set; }
        public bool remembered { get; set; }
        public int localPort { get; set; }
        public int dedicatedPort { get; set; }
        public string lastRemote { get; set; }
        public string[] alternatives { get; set; }
        public string serverId { get; set; }
        public bool recent { get; set; }
        public bool primaryOnly { get; set; }
        internal bool Emergency { get; set; }
        internal string ActiveRemote { get; set; }
        internal string OpenChat { get; set; }
        internal bool Central => Remote && (!string.IsNullOrEmpty(serverId) || alternatives?.Length > 0 || recent);
        internal string[] Routes => new[] { remote }.Concat(alternatives ?? Array.Empty<string>()).Distinct().ToArray();
        internal void KeepAddresses(Choice previous)
        {
            localPort = !Remote && !own ? port : previous?.LocalPort ?? 47862;
            dedicatedPort = own ? port : previous?.DedicatedPort ?? 47863;
            lastRemote = Remote ? remote : previous?.LastRemote;
            if (!Remote && previous != null) {
                alternatives = previous.alternatives;
                serverId = previous.serverId;
                recent = previous.recent;
                primaryOnly = previous.primaryOnly;
            }
        }
        internal int LocalPort => !Remote && !own ? port : localPort >= 1024 && localPort <= 65535 ? localPort : 47862;
        internal int DedicatedPort => own ? port : dedicatedPort >= 1024 && dedicatedPort <= 65535 ? dedicatedPort : 47863;
        internal string LastRemote => Remote ? remote : RemoteServer.Origin(lastRemote);
        internal bool Remote => remote != null;
        internal Uri Address => Remote ? new Uri(ActiveRemote ?? remote) : new Uri("http://127.0.0.1:" + port + "/");
        internal bool Valid => Remote
            ? !own && !lan && !sessions && port == 0 && RemoteServer.Origin(remote) == remote &&
              (alternatives == null || alternatives.Length <= 2 && alternatives.All(s => s != null && RemoteServer.Origin(s) == s)) &&
              (ActiveRemote == null || Routes.Contains(ActiveRemote)) &&
              (string.IsNullOrEmpty(serverId) || Guid.TryParseExact(serverId, "D", out _))
            : port >= 1024 && port <= 65535;
        internal string Profile => Remote ? RemoteServer.Profile(ActiveRemote ?? remote) :
            Path.Combine(Runtime.Home, own ? "private" : "connected", port.ToString());
    }

    internal sealed class Request
    {
        public string action { get; set; }
        public string remote { get; set; }
        public string[] alternatives { get; set; }
        public bool recent { get; set; }
        public bool primaryOnly { get; set; }
        public string permission { get; set; }
        public int number { get; set; }
        public int port { get; set; }
        public bool own { get; set; }
        public bool lan { get; set; }
        public bool auto { get; set; }
        public bool sessions { get; set; }
        public Draft draft { get; set; }
    }

    // The language switch reloads just the settings view. Keep unfinished
    // values in memory only, including a port number still being entered.
    internal sealed class Draft
    {
        public bool remote { get; set; }
        public string address { get; set; }
        public string[] alternatives { get; set; }
        public bool recent { get; set; }
        public bool primaryOnly { get; set; }
        public string attachPort { get; set; }
        public string ownPort { get; set; }
        public bool own { get; set; }
        public bool auto { get; set; }
        public bool lan { get; set; }
        public bool sessions { get; set; }
    }

    internal sealed class RuntimeInfo
    {
        public bool detached { get; set; }
        public int pid { get; set; }
        public int serverPid { get; set; }
        public int port { get; set; }
        public bool lan { get; set; }
        public bool sessions { get; set; }
    }

    internal sealed class Status
    {
        public bool detached { get; set; }
        public bool ok { get; set; }
        public int pid { get; set; }
        public string version { get; set; }
        public string build { get; set; }
        public int generation { get; set; }
    }

    internal sealed class ServerError : Exception
    {
        internal ServerError(string key) : base(key) { }
    }

    internal static class Runtime
    {
        internal static readonly string Server = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "server");
        internal static readonly string Node = Path.Combine(Server, "node.exe");
#if INTEGRATION
        internal static readonly string Home = Environment.GetEnvironmentVariable("ACC_TEST_PROFILE") ?? throw new InvalidOperationException("Isolated profile required");
#else
        internal static readonly string Home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ACC Studio Desktop");
#endif
        internal static readonly string Data = Path.Combine(Home, "data");
        internal static readonly string Prefs = Path.Combine(Home, "desktop.json");
        static readonly string StopFile = Path.Combine(Data, "stop.json");
        static readonly string Running = Path.Combine(Data, "runtime.json");
        static readonly HttpClient Http = new HttpClient(new HttpClientHandler {
            UseProxy = false, AllowAutoRedirect = false, UseCookies = false
        }) { Timeout = TimeSpan.FromSeconds(95), MaxResponseContentBufferSize = 32 * 1024 * 1024 };
        static Runtime() { Http.DefaultRequestHeaders.Add("X-Agent-Chat", "1"); }

        internal static string Json(object value) => new JavaScriptSerializer().Serialize(value);
        internal static T Parse<T>(string value) =>
            new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 }.Deserialize<T>(value);
        internal static T Read<T>(string file) where T : class
        {
            try { return Parse<T>(File.ReadAllText(file, Encoding.UTF8)); }
            catch (Exception) { return null; }
        }
        internal static void Write(string file, object value)
        {
            string tmp = file + ".new";
            File.WriteAllText(tmp, Json(value), new UTF8Encoding(false));
            if (File.Exists(file)) File.Replace(tmp, file, null);
            else File.Move(tmp, file);
        }

        internal static bool SameOrigin(Uri server, string target)
        {
            return server != null && Uri.TryCreate(target, UriKind.Absolute, out var uri)
                && uri.Scheme == server.Scheme && uri.IdnHost == server.IdnHost
                && (server.Scheme == Uri.UriSchemeHttps ||
                    (server.Scheme == Uri.UriSchemeHttp && server.Host == "127.0.0.1"))
                && uri.Port == server.Port && string.IsNullOrEmpty(uri.UserInfo);
        }

        internal static bool WebLink(string url)
        {
            return Uri.TryCreate(url, UriKind.Absolute, out var uri)
                && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp)
                && string.IsNullOrEmpty(uri.UserInfo);
        }

        static bool IsNode(int pid)
        {
            try
            {
                using (var p = Process.GetProcessById(pid))
                    return !p.HasExited && string.Equals(p.MainModule.FileName, Node, StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception) { return false; }
        }

        internal static RuntimeInfo Owner()
        {
            var info = Read<RuntimeInfo>(Running);
            return info != null && IsNode(info.detached ? info.serverPid : info.pid) ? info : null;
        }

        // Local health probes use the application version, including a possible
        // prerelease or build suffix. A '+' here does not mean a lost connection.
        internal static bool ServerVersion(string version)
        {
            return version != null && version.Length <= 256 &&
                Regex.IsMatch(version, @"\A[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\z");
        }

        internal static async Task<Status> Probe(Choice choice, bool full)
        {
            if (choice.Remote) return await RemoteServer.Probe(choice, full);
            try
            {
                using (var timeout = new System.Threading.CancellationTokenSource(3000))
                using (var resp = await Http.GetAsync(new Uri(choice.Address, "api/reload"), timeout.Token))
                {
                    if (!resp.IsSuccessStatusCode) return null;
                    var status = Parse<Status>(await resp.Content.ReadAsStringAsync());
                    if (status == null || !status.ok || status.pid <= 0 || status.generation < 1 ||
                        !ServerVersion(status.version) ||
                        !Regex.IsMatch(status.build ?? "", @"^[0-9a-f]{64}$")) return null;
                    if (choice.own)
                    {
                        var owner = Owner();
                        if (owner == null || owner.port != choice.port || owner.lan != choice.lan || owner.sessions != choice.sessions ||
                            status.pid != owner.serverPid || !IsNode(owner.serverPid)) return null;
                        status.detached = owner.detached;
                    }
                    if (full)
                    {
                        using (var wait = new System.Threading.CancellationTokenSource(25000))
                        using (var meta = await Http.GetAsync(new Uri(choice.Address, "api/meta"), wait.Token))
                        {
                            if (!meta.IsSuccessStatusCode) return null;
                            var values = Parse<Dictionary<string, object>>(await meta.Content.ReadAsStringAsync());
                            if (values == null || !values.TryGetValue("local", out object local) || !true.Equals(local) ||
                                !new[] { "leadMode", "settings", "models", "running", "queued", "terminal", "browser" }.All(values.ContainsKey))
                                return null;
                        }
                    }
                    return status;
                }
            }
            catch (Exception) { return null; }
        }

        internal static async Task<Status> Connect(Choice choice)
        {
            if (choice.Remote) {
                if (!choice.Valid) throw new ServerError(RemoteServer.InvalidAddress);
                if (choice.Central) return await RemoteServer.Choose(choice, false) ??
                    throw new ServerError("같은 NAS 중앙 서버에 연결할 수 없습니다. 첫 연결에서는 기본 주소에 접속할 수 있어야 합니다.");
                return await Probe(choice, true) ?? throw new ServerError("원격 ACC Studio를 확인하지 못했습니다. 주소, 네트워크와 HTTPS 인증서를 확인하세요.");
            }
            if (!choice.Valid) throw new ServerError("포트는 1024부터 65535까지 입력하세요.");
            if (!choice.own)
                return await Probe(choice, true) ?? throw new ServerError("이 포트에서 ACC Studio를 확인하지 못했습니다. 서버와 포트 번호를 확인하세요.");
            var owner = Owner();
            if (owner != null && (owner.port != choice.port || owner.lan != choice.lan || owner.sessions != choice.sessions))
                throw new ServerError("전용 서버가 실행 중입니다. 기존 포트와 네트워크, CLI 세션 설정으로 연결하세요.");
            Process process = null;
            try
            {
                if (owner == null)
                {
                    if (System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties()
                        .GetActiveTcpListeners().Any(p => p.Port == choice.port))
                        throw new ServerError("다른 프로그램이 이 포트를 사용 중입니다. 다른 포트를 선택하세요.");
                    var start = new ProcessStartInfo(Node, "desktop/engine.js " + choice.port +
                        (choice.lan ? " 1 " : " 0 ") + (choice.lang == "en" ? "en" : "ko") + (choice.sessions ? " 1" : " 0")) {
                        WorkingDirectory = Server, UseShellExecute = false, CreateNoWindow = true
                    };
                    foreach (var key in new[] { "NODE_OPTIONS", "NODE_PATH", "ELECTRON_RUN_AS_NODE" })
                        start.EnvironmentVariables.Remove(key);
                    start.EnvironmentVariables["PATH"] = Server + ";" + start.EnvironmentVariables["PATH"];
                    start.EnvironmentVariables["ACC_DESKTOP_ROOT"] = Data;
                    process = Process.Start(start);
                }
                for (int attempt = 0; attempt < 100; ++attempt)
                {
                    if (process != null && process.HasExited) break;
                    var info = Owner();
                    if (info != null && (process == null || process.Id == info.pid) && info.port == choice.port)
                    {
                        var status = await Probe(choice, true);
                        if (status != null) return status;
                    }
                    await Task.Delay(300);
                }
                throw new ServerError("전용 서버를 시작하지 못했습니다. 실행 중인 다른 버전이나 포트 충돌을 확인하세요.");
            }
            finally { process?.Dispose(); }
        }

        // Only an app-owned supervisor can honor stop.json. The unmodified HTTP
        // restart route still checks for running jobs and refuses races with 409.
        internal static async Task Stop(Choice choice)
        {
            if (!choice.own || choice.Remote) return;
            var owner = Owner();
            var status = await Probe(choice, false);
            if (owner == null && status == null && Owner() == null && !IsNode(Read<RuntimeInfo>(Running)?.serverPid ?? 0)) return;
            if (owner == null || status == null || owner.serverPid != status.pid || owner.detached != status.detached)
                throw new ServerError("서버 상태가 바뀌었습니다. 잠시 후 다시 시도하세요.");
            if (!owner.detached)
                Write(StopFile, new { owner.pid, owner.serverPid, expires = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + 110000 });
            try
            {
                // The user explicitly asked to stop this verified worker. When it
                // lost its parent, only waive the missing-loop condition. The
                // server always enforces its busy and syntax checks.
                using (var body = new StringContent(Json(new { force = owner.detached }), Encoding.UTF8, "application/json"))
                using (var response = await Http.PostAsync(new Uri(choice.Address, "api/restart"), body))
                {
                    if (response.StatusCode == HttpStatusCode.Conflict)
                    {
                        var refusal = Parse<Dictionary<string, object>>(await response.Content.ReadAsStringAsync());
                        if (refusal.TryGetValue("error", out object error) && error is string reason && reason.Length > 0)
                            throw new ServerError(reason);
                        throw new ServerError("지금은 서버를 중지할 수 없습니다. 실행 중인 작업과 다시 시작 조건을 확인하세요.");
                    }
                    if (!response.IsSuccessStatusCode || Parse<Status>(await response.Content.ReadAsStringAsync())?.ok != true)
                        throw new ServerError("중지 요청을 확인하지 못했습니다. 서버 상태를 확인하세요.");
                }
                for (int n = 0; n < 100; ++n)
                {
                    if ((owner.detached || !IsNode(owner.pid)) && !IsNode(owner.serverPid)) return;
                    await Task.Delay(100);
                }
                throw new ServerError("중지 요청을 확인하지 못했습니다. 서버 상태를 확인하세요.");
            }
            finally { if (!owner.detached) File.Delete(StopFile); }
        }
    }
}
