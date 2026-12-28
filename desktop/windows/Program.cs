using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace AccStudio
{
    internal static class Program
    {
        internal static Stream ResourceStream(string name) => Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        internal static string Resource(string name)
        {
            using (var stream = ResourceStream(name))
            using (var reader = new StreamReader(stream, Encoding.UTF8)) return reader.ReadToEnd();
        }

        static readonly Lazy<Dictionary<string, string>> Strings = new Lazy<Dictionary<string, string>>(
            () => Runtime.Parse<Dictionary<string, string>>(Resource("strings.json")));
        internal static string Language = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ko" ? "ko" : "en";
        internal static string T(string key) => Language == "en" && Strings.Value.TryGetValue(key, out var value) ? value : key;
        internal const string Name = "ACC Studio Desktop";

        [STAThread]
        static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string id = @"Local\AccStudioDesktop";
#if INTEGRATION
            id += ".Test." + Process.GetCurrentProcess().Id;
#endif
            using (var single = new Mutex(true, id + ".Instance", out bool first))
            using (var wake = new EventWaitHandle(false, EventResetMode.AutoReset, id + ".Wake"))
            {
                if (!first) { wake.Set(); return 0; }
                try
                {
                    Directory.CreateDirectory(Runtime.Home);
                    var saved = Runtime.Read<Choice>(Runtime.Prefs);
                    if (saved?.lang == "ko" || saved?.lang == "en") Language = saved.lang;
                    if (string.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString()))
                        throw new WebView2RuntimeNotFoundException();
                    using (var window = new DesktopWindow(saved != null && saved.Valid ? saved : Choice.FirstRun(), args))
                    {
                        var registration = ThreadPool.RegisterWaitForSingleObject(wake, (_, __) => {
                            try { if (window.IsHandleCreated) window.BeginInvoke((Action)window.Restore); }
                            catch (InvalidOperationException) {}
                        }, null, -1, false);
                        try { Application.Run(window); }
                        finally { registration.Unregister(null); }
                    }
                    return Environment.ExitCode;
                }
                catch (WebView2RuntimeNotFoundException)
                {
                    if (MessageBox.Show(T("Microsoft Edge WebView2 런타임이 필요합니다. 공식 다운로드 페이지를 여시겠습니까?"),
                        Name, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                        Open("https://developer.microsoft.com/microsoft-edge/webview2/");
                }
                catch (Exception ex) { Error(ex); }
                return 1;
            }
        }

        internal static void Error(Exception ex)
        {
#if INTEGRATION
            Console.Error.WriteLine(ex);
            Environment.Exit(1);
#else
            MessageBox.Show(T("데스크톱 창을 열 수 없습니다. 설치 파일과 데이터 폴더 권한을 확인하세요.") +
                "\n" + ex.GetType().Name + " (" + ex.HResult.ToString("X8") + ")", Name, MessageBoxButtons.OK, MessageBoxIcon.Error);
#endif
        }

        internal static void Open(string url)
        {
            if (!Runtime.WebLink(url)) return;
            try { Process.Start(new ProcessStartInfo(new Uri(url).AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception) { MessageBox.Show(T("기본 브라우저를 열 수 없습니다."), Name); }
        }
    }
}
