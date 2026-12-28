using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace AccStudio
{
    internal sealed partial class DesktopWindow : Form
    {
        const string ShellOrigin = "https://desktop.acc-studio.invalid/";
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int bytes);
        readonly NotifyIcon tray;
        readonly WebView2 panel;
        readonly string[] args;
        readonly Timer heartbeat = new Timer { Interval = 4500 };
        Choice choice;
        Status status;
        WebView2 workspace;
        bool expanded = true, ready, pending, closing, offline, checking, warned;
        string message = "";
        string T(string key) => Program.T(key);
        bool Connected => status != null;
        static readonly Color Ink = Color.FromArgb(11,13,16);

        internal DesktopWindow(Choice initial, string[] args)
        {
#if INTEGRATION
            ShowInTaskbar = false;
            Opacity = 0;
#endif
            this.args = args;
            choice = initial;
            Text = Program.Name;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Ink;
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(680, 520);
            Size = new Size(Math.Min(1480, Screen.PrimaryScreen.WorkingArea.Width - 36),
                Math.Min(960, Screen.PrimaryScreen.WorkingArea.Height - 36));
            KeyPreview = true;
            panel = new WebView2 { DefaultBackgroundColor = Ink, Dock = DockStyle.Fill, AllowExternalDrop = false };
            Controls.Add(panel);
            DpiChanged += (_, e) => { if (!expanded) panel.Height = (int)Math.Round(40.0 * e.DeviceDpiNew / 96); };
            tray = new NotifyIcon { Icon = Icon, Text = Program.Name };
            tray.DoubleClick += (_, __) => Restore();
            tray.BalloonTipClicked += (_, __) => Restore();
            TrayMenu();
#if !INTEGRATION
            tray.Visible = true;
#endif
            Shown += async (_, __) => {
                try { await Init(); }
                catch (Exception ex) { Program.Error(ex); closing = true; Close(); }
            };
            heartbeat.Tick += async (_, __) => await Check();
            FormClosing += (_, e) => {
                if (question != null) {
                    FinishPermission("later");
                    if (!closing && e.CloseReason == CloseReason.UserClosing) Expand(false);
                }
                if (closing || e.CloseReason != CloseReason.UserClosing) return;
                if (!Connected && !pending) { closing = true; return; }
                e.Cancel = true;
                Hide();
                if (!warned) {
                    warned = true;
                    tray.ShowBalloonTip(4000, Program.Name, T("트레이에서 계속 실행됩니다. 완전히 종료하려면 트레이 메뉴에서 프로그램 종료를 선택하세요."), ToolTipIcon.Info);
                }
            };
            FormClosed += (_, __) => {
                closing = true;
                heartbeat.Dispose();
                updateClock.Dispose();
                cancelDownload.Cancel();
                cancelDownload.Dispose();
                tray.Visible = false;
                tray.ContextMenuStrip?.Dispose();
                tray.Dispose();
            };
        }

        void TrayMenu()
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add(T("창 열기"), null, (_, __) => Restore());
            menu.Items.Add(T("데스크톱 설정"), null, (_, __) => { Restore(); Expand(true); });
            menu.Items.Add(T("브라우저에서 열기"), null, (_, __) => OpenWorkspace());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(T("프로그램 종료"), null, async (_, __) => { Restore(); await Disconnect(true); });
            menu.Opening += (_, __) => {
                menu.Items[2].Enabled = Connected && !pending;
                menu.Items[4].Enabled = ready && !pending;
            };
            tray.ContextMenuStrip?.Dispose();
            tray.ContextMenuStrip = menu;
        }

        internal void Restore()
        {
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
        }

        async Task Init()
        {
            int dark = 1;
            DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
            var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Runtime.Home, "shell"));
            await panel.EnsureCoreWebView2Async(env);
            var core = panel.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPinchZoomEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, e) => {
                bool main = e.ResourceContext == CoreWebView2WebResourceContext.Document && e.Request.Uri == ShellOrigin;
                // The embedded HTML is already UTF-8. Give WebView a fresh seekable stream per request.
                var content = main ? Program.ResourceStream(Program.Language + ".html") : new MemoryStream();
                e.Response = env.CreateWebResourceResponse(content, main ? 200 : 404,
                    main ? "OK" : "Not Found", "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store");
            };
            core.NavigationStarting += (_, e) => e.Cancel = e.Uri != ShellOrigin;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.WebMessageReceived += async (_, e) => {
                if (!ready || pending || closing || e.Source != ShellOrigin) return;
                try { await HandleAction(Runtime.Parse<Request>(e.WebMessageAsJson)); }
                catch (Exception) { Fail(T("설정을 저장하거나 명령을 실행할 수 없습니다. 데이터 폴더 권한을 확인하세요.")); }
            };
            InitUpdates();
            await LoadPanel();
            string link = args.FirstOrDefault(v => v.StartsWith("--connect=", StringComparison.Ordinal));
            if (link != null && int.TryParse(link.Substring(10), out int port) && port >= 1024 && port <= 65535)
                choice = new Choice { port = port, remembered = true, lang = Program.Language };
            var owner = link == null && !choice.Remote ? Runtime.Owner() : null;
            if (owner != null)
                choice = new Choice { port = owner.port, own = true, lan = owner.lan, sessions = owner.sessions,
                    remembered = true, auto = choice.auto, lang = Program.Language };
            PaintPanel(true);
#if INTEGRATION
            await Exercise();
#else
            if (!args.Contains("--setup") && choice.remembered && choice.auto) await Connect(choice);
#endif
        }

        async Task LoadPanel()
        {
            ready = false;
            var loaded = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Done(object sender, CoreWebView2NavigationCompletedEventArgs e) => loaded.TrySetResult(e.IsSuccess);
            panel.NavigationCompleted += Done;
            panel.CoreWebView2.Navigate(ShellOrigin);
            try {
                if (await Task.WhenAny(loaded.Task, Task.Delay(15000)) != loaded.Task || !await loaded.Task)
                    throw new InvalidOperationException("Desktop UI");
            } finally { panel.NavigationCompleted -= Done; }
            ready = true;
        }
    }
}
