using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AccStudio
{
    internal sealed partial class DesktopWindow
    {
        bool failedPage;
        string lastPage;
        bool signedIn;
        string pendingExcerpt;
        int excerptSequence;

        // Keep only a conversation fragment, in the matching WebView2 profile.
        // Never use a stored URL, path, query, access token or text as a target.
        internal static bool ConversationFragment(string value) =>
            System.Text.RegularExpressions.Regex.IsMatch(value ?? "", @"\A#c=[a-zA-Z0-9_.-]{1,160}\z");

        void DisposeView()
        {
            FinishPermission("later");
            permissions = null;
            permissionRead++;
            var old = workspace;
            workspace = null;
            signedIn = false;
            pendingExcerpt = null;
            excerptSequence++;
            failedPage = false;
            lastPage = null;
            if (old == null) return;
            Controls.Remove(old);
            old.Dispose();
        }

        void LostView(WebView2 view)
        {
            if (closing || view != workspace) return;
            DisposeView();
            if (!pending) Fail(T("작업 공간 창이 닫혔습니다. 서버에 다시 연결하지 않고 창을 열 수 있습니다."));
        }

        async Task OpenView()
        {
            // The shell is a separate, resource-only document. Never give a
            // chat page, a file preview or an external link its native bridge.
            DisposeView();
            var address = choice.Address;
            string profile = choice.Profile;
            // Catch an unavailable directory before starting a WebView2
            // process. The settings view has its own unaffected profile.
            Directory.CreateDirectory(profile);
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            string bookmark = Path.Combine(profile, choice.sessions ? "last-account.json" : "last-chat.json");
            string fragment = Runtime.Read<string>(bookmark);
            string initial = choice.OpenChat ?? fragment;
            var view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Ink, Visible = false };
            workspace = view;
            Controls.Add(view);
            view.BringToFront();
            await view.EnsureCoreWebView2Async(env);
            var core = view.CoreWebView2;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsBuiltInErrorPageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            bool remote = choice.Remote;
            bool restoreLogin = false;
            if (remote) {
                core.ServerCertificateErrorDetected += (_, e) => {
                    e.Action = CoreWebView2ServerCertificateErrorAction.Cancel;
#if INTEGRATION
                    PinTestBrowser(address, e);
#endif
                };
                core.WebResourceResponseReceived += async (_, e) => await RemoteResponse(view, address, e);
            }
            core.NavigationStarting += (_, e) => {
                if (closing || view != workspace) { e.Cancel = true; return; }
                if (view == workspace && question != null) {
                    FinishPermission("later");
                    PaintPanel();
                }
                if (Runtime.SameOrigin(address, e.Uri)) {
                    if (remote) {
                        var page = new Uri(e.Uri);
                        if (page.AbsolutePath == "/login") {
                            signedIn = false;
                            pendingExcerpt = null;
                            excerptSequence++;
                            restoreLogin = true;
                            PaintPanel();
                        } else if (restoreLogin && page.AbsolutePath == "/") {
                            // The web login returns to "/" without a fragment.
                            // Restore only this server's conversation, never a URL.
                            restoreLogin = false;
                            string targetChat = choice.OpenChat ?? fragment;
                            if (page.Query.Length == 0 && page.Fragment.Length == 0 && ConversationFragment(targetChat)) {
                                e.Cancel = true;
                                var target = new Uri(address, targetChat).AbsoluteUri;
                                BeginInvoke((Action)(() => {
                                    if (view != workspace || closing) return;
                                    // A delayed /login redirect can land on the current chat.
                                    // Navigating to the same fragment keeps the old document,
                                    // so no fresh metadata arrives to confirm the session.
                                    if (string.Equals(core.Source, target, StringComparison.Ordinal)) core.Reload();
                                    else core.Navigate(target);
                                }));
                            }
                        }
                    }
                    return;
                }
                e.Cancel = true;
                string destination = e.Uri;
                if (e.IsUserInitiated && !e.IsRedirected && Runtime.WebLink(destination))
                    BeginInvoke((Action)(() => Program.Open(destination)));
            };
            core.NewWindowRequested += (_, e) => {
                e.Handled = true;
                if (view != workspace || closing || !e.IsUserInitiated || !Runtime.WebLink(e.Uri)) return;
                string url = e.Uri;
                BeginInvoke((Action)(() => Program.Open(url)));
            };
            core.PermissionRequested += (_, e) => OnPermission(view, address, e);
            core.HistoryChanged += (_, __) => { if (view == workspace) PaintPanel(); };
            core.SourceChanged += (_, __) => {
                if (view != workspace || closing || !Runtime.SameOrigin(address, core.Source)) return;
                var page = new Uri(core.Source);
                if (page.AbsolutePath != "/" || page.Query.Length != 0) return;
                string id = page.Fragment;
                if (id.Length > 0 && !ConversationFragment(id)) return;
                if (id == choice.OpenChat) choice.OpenChat = null;
                if (id == fragment) return;
                try {
                    if (id.Length == 0) File.Delete(bookmark);
                    else Runtime.Write(bookmark, id);
                    fragment = id;
                    lastPage = page.AbsoluteUri;
                }
                catch (IOException) { /* Browsing still works on a read-only profile. */ }
                catch (UnauthorizedAccessException) { }
            };
            core.NavigationCompleted += (_, e) => {
                if (view != workspace || closing || e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
                failedPage = (!e.IsSuccess && e.HttpStatusCode == 0) || (remote && e.HttpStatusCode >= 500);
                if (!failedPage && e.IsSuccess && Runtime.SameOrigin(address, core.Source)) {
                    lastPage = core.Source;
                    if (remote && offline) { offline = false; PaintPanel(); }
                }
                if (failedPage) { offline = true; PaintPanel(); }
            };
            core.DocumentTitleChanged += (_, __) => {
                if (view == workspace && Runtime.SameOrigin(address, core.Source))
                    Text = core.DocumentTitle + "  ·  " + Program.Name;
            };
            core.ProcessFailed += (_, e) => {
                if (view == workspace && !closing && e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) {
                    BeginInvoke((Action)(() => LostView(view)));
                    return;
                }
                if (view == workspace && !closing && e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited) {
                    FinishPermission("later");
                    failedPage = true;
                    offline = true;
                    PaintPanel();
                }
            };
            try
            {
                core.NotificationReceived += (_, e) => {
                    e.Handled = true;
                    if (view != workspace || closing || !Runtime.SameOrigin(address, e.SenderOrigin)) return;
                    var note = e.Notification;
#if INTEGRATION
                    Report("Notification received in the isolated test window");
#else
                    string title = note.Title ?? Program.Name, body = note.Body ?? "";
                    tray.ShowBalloonTip(5000, title, body.Length == 0 ? (title.Length == 0 ? Program.Name : title) : body, ToolTipIcon.Info);
#endif
                    note.ReportShown();
                };
            }
            catch (NotImplementedException) { /* Older runtimes can use their own notification UI. */ }
            view.KeyDown += (_, e) => {
                if (e.Control && e.Shift && e.KeyCode == Keys.D) {
                    e.Handled = true;
                    BeginInvoke((Action)(() => Expand(true)));
                }
            };
            core.Navigate(ConversationFragment(initial) ? new Uri(address, initial).AbsoluteUri : address.AbsoluteUri);
        }

        // Only the chat's own metadata can confirm a login. On opt-in, retain
        // excerpts from its entries pages, including incremental updates.
        // No native request ever carries a user's password or session.
        sealed class RemoteSession
        {
            public bool? local { get; set; }
            public object models { get; set; }
            public object settings { get; set; }
            public object running { get; set; }
            public RemoteServer.Identity central { get; set; }
        }

        async Task RemoteResponse(WebView2 view, Uri origin, CoreWebView2WebResourceResponseReceivedEventArgs e)
        {
            try {
                if (closing || view != workspace || e.Request.Method != "GET" ||
                    !Runtime.SameOrigin(origin, e.Request.Uri) || e.Response.StatusCode != 200 ||
                    !Runtime.SameOrigin(origin, view.CoreWebView2.Source)) return;
                Uri requested = new Uri(e.Request.Uri);
                if (choice.recent && choice.serverId != null && requested.AbsolutePath == "/api/entries") {
                    int sequence = excerptSequence;
                    using (var stream = await e.Response.GetContentAsync()) {
                        if (stream == null) return;
                        using (var reader = new StreamReader(stream)) {
                            char[] block = new char[8192];
                            int count;
                            var raw = new StringBuilder();
                            while ((count = await reader.ReadAsync(block, 0, block.Length)) != 0) {
                                if (closing || view != workspace || !choice.recent || sequence != excerptSequence || raw.Length + count > 8 * 1024 * 1024) return;
                                raw.Append(block, 0, count);
                            }
                            if (view != workspace || !choice.recent || sequence != excerptSequence) return;
                            if (signedIn) RecentRecords.Save(choice.serverId, raw.ToString());
                            else if (!requested.Query.Contains("since=")) pendingExcerpt = raw.ToString();
                        }
                    }
                    return;
                }
                if (signedIn || requested.PathAndQuery != "/api/meta") return;
                using (var data = await e.Response.GetContentAsync()) {
                    if (data == null || closing || view != workspace) return;
                    using (var reader = new StreamReader(data)) {
                        var body = new StringBuilder();
                        var block = new char[8192];
                        int count;
                        while ((count = await reader.ReadAsync(block, 0, block.Length)) != 0) {
                            if (closing || view != workspace || signedIn || body.Length + count > 32 * 1024 * 1024) return;
                            body.Append(block, 0, count);
                        }
                        var info = await Task.Run(() => Runtime.Parse<RemoteSession>(body.ToString()));
                        if (closing || view != workspace || signedIn || info?.local != false ||
                            info.models == null || info.settings == null || info.running == null ||
                            (choice.Central && info.central?.Matches(choice.serverId) != true) ||
                            !Runtime.SameOrigin(origin, view.CoreWebView2.Source) ||
                            new Uri(view.CoreWebView2.Source).AbsolutePath != "/") return;
                    }
                }
                signedIn = true;
                if (choice.recent && pendingExcerpt != null) {
                    try { RecentRecords.Save(choice.serverId, pendingExcerpt); } catch (Exception) { }
                    pendingExcerpt = null;
                }
                if (!pending && !choice.remembered && !SaveConnection()) return;
                PaintPanel();
            }
            catch (Exception) { /* A closed view or incomplete response is not proof of a successful login. */ }
        }

        void Retry()
        {
            if (!Connected || workspace?.CoreWebView2 == null) return;
            failedPage = false;
            workspace.CoreWebView2.Navigate(Runtime.SameOrigin(choice.Address, lastPage) ? lastPage : choice.Address.AbsoluteUri);
        }
    }
}
