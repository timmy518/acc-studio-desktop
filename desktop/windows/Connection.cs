using System;
using System.Drawing;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace AccStudio
{
    internal sealed partial class DesktopWindow
    {
        void PaintPanel(bool reset = false, Draft draft = null)
        {
            if (!ready || closing) return;
            var state = new {
                updates = UpdateState(),
                panel = expanded, reset, connected = Connected, offline, pending, message, detached = status?.detached == true,
                permissions, asking, number = permissionSequence, needsView = Connected && workspace == null,
                choice.port, choice.own, choice.remote, signedIn, choice.lan, choice.auto, choice.sessions, draft, version = status?.version,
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
                        await Connect(new Choice { remote = origin, port = 0, auto = req.auto, lang = Program.Language, OpenChat = chat });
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
                default: await UpdateAction(req); break;
            }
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
            catch (ServerError e) { Fail(T(e.Message)); }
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
            choice.remembered = true;
            try { Runtime.Write(Runtime.Prefs, choice); return true; }
            catch (Exception)
            {
                Fail(T("연결 설정을 저장하지 못했습니다. 이번에는 작업 공간을 그대로 사용할 수 있습니다."));
                return false;
            }
        }

        async Task Disconnect(bool exit, Action beforeExit = null)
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
            if (exit) {
                try { beforeExit?.Invoke(); }
                catch (Exception) { Fail(T("설치 프로그램을 열지 못했습니다. 업데이트를 다시 확인하세요.")); return; }
                closing = true; Close(); return;
            }
            Text = Program.Name;
            bool save = !choice.Remote || choice.remembered;
            choice.remembered = false;
            if (save) choice.KeepAddresses(Runtime.Read<Choice>(Runtime.Prefs));
            Expand(true, true);
            if (save) Runtime.Write(Runtime.Prefs, choice);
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
                if (current != null) status = current;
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
