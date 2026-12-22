using System;
using System.Drawing;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace AccStudio
{
    internal sealed partial class DesktopWindow
    {
        bool routeFailure;
        bool draftHeld;
        void PaintPanel(bool reset = false, Draft draft = null)
        {
            if (!ready || closing) return;
            var state = new {
                panel = expanded, reset, connected = Connected, offline, pending, message, detached = status?.detached == true,
                permissions, asking, number = permissionSequence, needsView = Connected && workspace == null,
                choice.port, choice.own, choice.remote, signedIn, choice.alternatives, choice.recent, choice.primaryOnly, choice.serverId,
                activeRemote = choice.ActiveRemote, emergency = choice.Emergency, routeFailure, draftHeld,
                hasRecent = RecentRecords.Exists(choice.serverId), choice.lan, choice.auto, choice.sessions, draft, version = status?.version,
                localPort = choice.LocalPort, dedicatedPort = choice.DedicatedPort, lastRemote = choice.LastRemote,
                back = workspace?.CanGoBack == true, forward = workspace?.CanGoForward == true
            };
            panel.CoreWebView2.PostWebMessageAsJson(Runtime.Json(state));
        }

        void Expand(bool value, bool reset = false)
        {
            expanded = value || workspace == null || question != null;
            if (expanded)
            {
                panel.Dock = DockStyle.Fill;
                if (workspace != null) workspace.Visible = false;
                panel.Focus();
            }
            else
            {
                panel.Dock = DockStyle.Top;
                panel.Height = (int)Math.Round(40.0 * DeviceDpi / 96);
                workspace.Visible = true;
                workspace.Focus();
            }
            PaintPanel(reset);
            if (expanded && !pending && question == null && Connected) _ = ReadPermissions();
        }

        void Fail(string error)
        {
            pending = false;
            message = error;
            Expand(true);
        }

        async Task HandleAction(Request req)
        {
            if (req == null || closing || pending) return;
            if (question != null && req.action != "langBtn" && req.action != "exit") {
                if (expanded && req.number == permissionSequence && req.permission == asking &&
                    (req.action == "allow" || req.action == "deny" || req.action == "later")) {
                    FinishPermission(req.action);
                    Expand(false);
                }
                return;
            }
            switch (req.action)
            {
                case "resetPermission": await ResetPermission(req.permission); break;
                case "connect":
                    if (!Connected && req.remote != null) {
                        string origin = RemoteServer.FromInput(req.remote, out string chat);
                        if (origin == null || req.own || req.lan || req.sessions) { Fail(T(RemoteServer.InvalidAddress)); break; }
                        var alternatives = (req.alternatives ?? Array.Empty<string>()).Where(s => !string.IsNullOrWhiteSpace(s))
                            .Select(RemoteServer.Origin).Where(s => s != origin).Distinct().ToArray();
                        if (alternatives.Length > 2 || alternatives.Any(s => s == null)) { Fail(T(RemoteServer.InvalidAddress)); break; }
                        var previous = Runtime.Read<Choice>(Runtime.Prefs);
                        var next = new Choice { remote = origin, port = 0, auto = req.auto, lang = Program.Language, OpenChat = chat,
                            alternatives = alternatives, recent = req.recent, primaryOnly = req.primaryOnly,
                            serverId = previous?.LastRemote == origin ? previous.serverId : null };
                        await Connect(next);
                        break;
                    }
                    if (!Connected) await Connect(new Choice { port = req.port, lang = Program.Language, own = req.own,
                        lan = req.own && req.lan, sessions = req.own && req.sessions, auto = req.auto });
                    break;
                case "langBtn":
                    if (!expanded) break;
                    // The active choice may come from --connect, a failed attempt or
                    // an unsaved workspace. Only change the persisted language.
                    var saved = Runtime.Read<Choice>(Runtime.Prefs) ?? Choice.FirstRun();
                    saved.lang = Program.Language == "ko" ? "en" : "ko";
                    Runtime.Write(Runtime.Prefs, saved);
                    choice.lang = Program.Language = saved.lang;
                    TrayMenu();
                    message = "";
                    await LoadPanel();
                    PaintPanel(true, Connected ? null : req.draft);
                    break;
                case "testRoutes":
                    if (expanded && (!Connected || choice.Central)) await TestRoutes(req);
                    break;
                case "recentOpen":
                    if (!expanded || !RecentRecords.Exists(choice.serverId)) break;
                    try {
                        string records = RecentRecords.Open(choice.serverId);
                        panel.CoreWebView2.PostWebMessageAsJson(Runtime.Json(new { readOnlyExcerpt = records }));
                    } catch (Exception) { Fail(T("이 Windows 계정으로 최근 기록을 열 수 없습니다.")); }
                    break;
                case "recentClear":
                    if (expanded && choice.serverId != null) {
                        try { RecentRecords.Clear(choice.serverId); choice.recent = false; pendingExcerpt = null; excerptSequence++; }
                        catch (Exception) { Fail(T("최근 기록을 지우지 못했습니다.")); break; }
                        var stored = Runtime.Read<Choice>(Runtime.Prefs);
                        if (stored != null && stored.serverId == choice.serverId) {
                            stored.recent = false;
                            Runtime.Write(Runtime.Prefs, stored);
                        }
                        PaintPanel(true);
                    }
                    break;
                case "emergency":
                    if (!expanded || (!routeFailure && !offline) || choice.own) break;
                    if (Connected) {
                        // Manual emergency mode closes the offline view. Leave
                        // the original window open until the user has a chance
                        // to preserve a draft, a recording or a file selection.
                        var priorView = workspace;
                        bool readyToClose = await CanLeaveWorkspace();
                        if (closing || pending || !offline || !Connected || workspace != priorView || question != null) break;
                        if (!readyToClose) {
#if INTEGRATION
                            break;
#else
                            if (MessageBox.Show(this, T("현재 화면을 닫으면 작성 중인 내용이나 전송 중인 파일이 사라질 수 있습니다. 비상 독립 실행으로 이동하시겠습니까?"),
                                Program.Name, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.Yes) break;
#endif
                        }
                        heartbeat.Stop();
                        status = null;
                        DisposeView();
                    }
                    int emergencyPort = choice.DedicatedPort;
                    if (!choice.Remote && emergencyPort == choice.port && Runtime.Owner() == null)
                        emergencyPort = choice.port == 47863 ? 47866 : 47863;
                    await Connect(new Choice { port = emergencyPort, own = true, auto = false, lang = Program.Language, Emergency = true });
                    break;
                case "retryRoute":
                    if (offline && Connected) await Check();
                    else if (!Connected && routeFailure && !choice.own) await Connect(choice);
                    break;
                case "resume":
                    if (Connected && workspace == null) await OpenConnectedView();
                    else { message = ""; Expand(false); }
                    break;
                case "settingsBtn": Expand(true); break;
                case "disconnect": await Disconnect(false); break;
                case "exit": await Disconnect(true); break;
                case "browserBtn": OpenWorkspace(); break;
                case "backBtn": if (workspace?.CanGoBack == true) workspace.GoBack(); break;
                case "forwardBtn": if (workspace?.CanGoForward == true) workspace.GoForward(); break;
                case "refreshBtn": workspace?.Reload(); break;
            }
        }

        async Task TestRoutes(Request req)
        {
            string first = Connected ? choice.remote : RemoteServer.FromInput(req.remote, out _);
            var rest = Connected ? choice.alternatives : req.alternatives;
            var routes = (rest ?? Array.Empty<string>()).Where(s => !string.IsNullOrWhiteSpace(s)).Select(RemoteServer.Origin).ToArray();
            if (first == null || routes.Length > 2 || routes.Any(s => s == null)) { Fail(T(RemoteServer.InvalidAddress)); return; }
            var saved = Runtime.Read<Choice>(Runtime.Prefs);
            string expected = Connected ? choice.serverId : saved?.LastRemote == first ? saved.serverId : null;
            var origins = new[] { first }.Concat(routes).Distinct().ToArray();
            pending = true;
            message = T("서버를 확인하는 중…");
            PaintPanel();
            try {
                var ids = await Task.WhenAll(origins.Select(RemoteServer.Inspect));
                if (closing) return;
                expected = expected ?? ids[0]?.id;
                var results = origins.Select((origin, i) => new {
                    origin,
                    label = ids[i] == null ? T("연결 확인 실패") :
                        expected == null ? T("기본 주소 확인 필요") :
                        !ids[i].Matches(expected) ? T("다른 NAS · 사용 차단") :
                        ids[i].standby ? T("열람 전용") : T("연결 가능"),
                    ok = expected != null && ids[i]?.Matches(expected) == true && !ids[i].standby
                });
                panel.CoreWebView2.PostWebMessageAsJson(Runtime.Json(new { routeResults = results.ToArray() }));
                message = "";
            } catch (Exception) { message = T("연결 확인 실패"); }
            finally { pending = false; PaintPanel(); }
        }

        void OpenWorkspace()
        {
            if (!Connected) return;
            string url = workspace?.Source?.AbsoluteUri;
            Program.Open(Runtime.SameOrigin(choice.Address, url) ? url : choice.Address.AbsoluteUri);
        }

        async Task Connect(Choice next)
        {
            if (pending || Connected) return;
            pending = true;
            routeFailure = false;
            draftHeld = false;
            message = T("서버를 확인하는 중…");
            PaintPanel();
            try
            {
                status = await Runtime.Connect(next);
                if (closing) return;
                next.KeepAddresses(Runtime.Read<Choice>(Runtime.Prefs));
                choice = next;
                offline = false;
                if (!choice.Remote) choice.remembered = true;
                choice.lang = Program.Language;
                heartbeat.Interval = choice.Remote ? 15000 : 4500;
                heartbeat.Start();
                await OpenConnectedView();
            }
            catch (ServerError e) {
                if (!next.own && next.Valid) {
                    next.KeepAddresses(Runtime.Read<Choice>(Runtime.Prefs));
                    choice = next;
                    routeFailure = true;
                }
                Fail(T(e.Message));
            }
            catch (Exception) { Fail(T("작업 공간을 열지 못했습니다. WebView2와 데이터 폴더 권한을 확인하세요.")); }
        }

        // A server may already be running jobs even when the view or its
        // profile fails. Retrying never launches or stops a server.
        async Task OpenConnectedView()
        {
            if (!Connected || closing) return;
            pending = true;
            message = T("작업 공간을 여는 중…");
            PaintPanel();
            try
            {
                await OpenView();
            }
            catch (Exception)
            {
                DisposeView();
                Fail(T("작업 공간을 열지 못했습니다. WebView2와 데이터 폴더 권한을 확인하세요."));
                return;
            }
            if (closing) return;
            pending = false;
            message = "";
            if ((!choice.Remote || signedIn) && !SaveConnection()) return;
            Expand(false);
        }

        bool SaveConnection()
        {
            if (choice.Emergency) return true;
            choice.remembered = true;
            try { Runtime.Write(Runtime.Prefs, choice); return true; }
            catch (Exception)
            {
                Fail(T("연결 설정을 저장하지 못했습니다. 이번에는 작업 공간을 그대로 사용할 수 있습니다."));
                return false;
            }
        }

        async Task Disconnect(bool exit)
        {
            if (pending || closing) return;
            if (question != null) { FinishPermission("later"); Expand(false); }
            if (choice.own && Connected)
            {
#if !INTEGRATION
                if (MessageBox.Show(this, T("전용 서버를 중지하면 열린 터미널과 브라우저 탭이 닫힙니다. 계속하시겠습니까?"),
                    Program.Name, MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.OK)
                    return;
#endif
                pending = true;
                message = T("전용 서버를 중지하는 중…");
                Expand(true);
                try { await Runtime.Stop(choice); }
                catch (ServerError e) { Fail(T(e.Message)); return; }
                catch (Exception) { Fail(T("중지 요청을 확인하지 못했습니다. 서버 상태를 확인하세요.")); return; }
            }
            heartbeat.Stop();
            pending = false;
            status = null;
            offline = false;
            message = "";
            DisposeView();
            if (exit) { closing = true; Close(); return; }
            Text = Program.Name;
            if (choice.Emergency) {
                choice = Runtime.Read<Choice>(Runtime.Prefs) ?? Choice.FirstRun();
                Expand(true, true);
                return;
            }
            bool save = !choice.Remote || choice.remembered;
            choice.remembered = false;
            if (save) choice.KeepAddresses(Runtime.Read<Choice>(Runtime.Prefs));
            Expand(true, true);
            if (save) Runtime.Write(Runtime.Prefs, choice);
        }

        async Task<bool> CanLeaveWorkspace()
        {
            if (failedPage || workspace == null) return true;
            try {
                var source = workspace.Source;
                if (!Runtime.SameOrigin(choice.Address, source?.AbsoluteUri) || source.AbsolutePath != "/") return false;
                return await workspace.CoreWebView2.ExecuteScriptAsync(
                    "!!document.getElementById('text') && !document.getElementById('text').value && typeof state!=='undefined' && !state.sending && !state.attachments.length && !(state.uploads || []).length && (typeof voice==='undefined' || !voice.on) && !document.querySelector('input[type=file]:valid:required')") == "true";
            } catch (Exception) { return false; }
        }

        // Detached servers can update or restart on their own. During a brief
        // outage leave the document (including drafts and file picks) intact.
        async Task Check()
        {
            if (checking || !Connected || closing || pending) return;
            checking = true;
            var prior = status;
            try
            {
                var current = await Runtime.Probe(choice, false);
                if (closing || pending || prior != status) return;
                bool wasOffline = offline;
                offline = current == null;
                if (current != null) { status = current; draftHeld = false; }
                if (offline && choice.Central && !choice.primaryOnly && choice.alternatives?.Length > 0 && (signedIn || failedPage) && question == null) {
                    var candidate = new Choice { remote = choice.remote, port = 0, alternatives = choice.alternatives,
                        serverId = choice.serverId, ActiveRemote = choice.ActiveRemote, recent = choice.recent };
                    var available = await RemoteServer.Choose(candidate, true);
                    if (closing || pending || status != prior || question != null) return;
                    if (available != null && workspace != null) {
                        var source = workspace.Source;
                        bool readyToMove = await CanLeaveWorkspace();
                        if (closing || pending || status != prior || question != null) return;
                        if (!readyToMove) { draftHeld = true; PaintPanel(); return; }
                        if (ConversationFragment(source?.Fragment)) choice.OpenChat = source.Fragment;
                        choice.ActiveRemote = candidate.ActiveRemote;
                        status = available;
                        draftHeld = offline = false;
                        await OpenConnectedView();
                        return;
                    }
                }
                if (wasOffline != offline || current != null &&
                    (prior.version != current.version || prior.pid != current.pid || prior.detached != current.detached))
                    PaintPanel();
                if (!offline && failedPage) Retry();
            }
            catch (Exception) { /* A disposed view can have one probe in flight. */ }
            finally { checking = false; }
        }
    }
}
