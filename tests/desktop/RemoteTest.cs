// Compiled only into WindowTest.exe. Pin the ephemeral fixture certificate
// on its two loopback ports. Never change Windows trust or global TLS policy.
using System;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace AccStudio
{
    internal sealed partial class DesktopWindow
    {
        static string testA, testB, fingerprint;
        readonly string samplePassword = Guid.NewGuid().ToString("N");
        void ConfigureFixture()
        {
            testA = "https://127.0.0.1:" + int.Parse(args[1]) + "/";
            testB = "https://127.0.0.1:" + int.Parse(args[2]) + "/";
            fingerprint = args[3];
            var folder = Path.Combine(Runtime.Data, "access");
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "password.txt"), samplePassword);
        }

        static bool FixtureCertificate(Uri uri, byte[] cert)
        {
            if (uri == null || !uri.IsLoopback || cert == null ||
                !(Runtime.SameOrigin(new Uri(testA), uri.AbsoluteUri) || Runtime.SameOrigin(new Uri(testB), uri.AbsoluteUri))) return false;
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(cert)).Replace("-", "") == fingerprint;
        }

        internal static void PinFixture(HttpWebRequest req)
        {
            if (!req.RequestUri.IsLoopback) throw new Exception("Fixture only");
            req.Proxy = null;
            req.ServerCertificateValidationCallback = (_, cert, chain, errors) =>
                FixtureCertificate(req.RequestUri, cert?.GetRawCertData());
        }

        static void PinTestBrowser(Uri origin, CoreWebView2ServerCertificateErrorDetectedEventArgs e)
        {
            if (!Runtime.SameOrigin(origin, e.RequestUri)) return;
            var pem = e.ServerCertificate.ToPemEncoding().Replace("-----BEGIN CERTIFICATE-----", "")
                .Replace("-----END CERTIFICATE-----", "");
            if (FixtureCertificate(origin, Convert.FromBase64String(pem)))
                e.Action = CoreWebView2ServerCertificateErrorAction.AlwaysAllow;
        }

        void CheckOrigins()
        {
            const string host = "https://studio.example.org/";
            Expect(RemoteServer.Origin(" HTTPS://STUDIO.example.org:443 ") == host &&
                RemoteServer.Origin("https://studio.example.org:8443/") == "https://studio.example.org:8443/" &&
                RemoteServer.Origin("https://[2001:db8::1]:5443") == "https://[2001:db8::1]:5443/",
                "HTTPS address normalization and custom port");
            foreach (string url in new[] { null, "", "http://studio.example.org", "https://user@studio.example.org",
                "https://@studio.example.org", host + "?secret", host + "#c=x", host + "path", host + "../",
                "https://studio.example.org:0", "https://studio.example.org:65536", "https://studio.example.org\\other",
                "https://127.1", "https://2130706433", "https://studio.example.org%2f", "file:///local", ShellOrigin })
                if (RemoteServer.Origin(url) != null) throw new Exception("Invalid origin accepted: " + url);
            Expect(RemoteServer.FromInput(host + "login", out var login) == host && login == null &&
                RemoteServer.FromInput(host + "#c=chat-1.2", out var target) == host && target == "#c=chat-1.2" &&
                RemoteServer.FromInput(host + "#c=bad&key=secret", out _) == null &&
                RemoteServer.FromInput(host + "login?token=secret", out _) == null &&
                RemoteServer.FromInput(host + "other/#c=chat", out _) == null,
                "only ACC Studio login and conversation links can be pasted");
            var server = new Uri(host);
            Expect(Runtime.SameOrigin(server, host + "login") && !Runtime.SameOrigin(server, "https://other.example.org/") &&
                !Runtime.SameOrigin(server, "https://studio.example.org:8443/") && !Runtime.SameOrigin(server, "http://studio.example.org:443/") &&
                !Runtime.SameOrigin(server, "https://x@studio.example.org/"), "remote navigation is bound to scheme, host and port");
            Expect(!new Choice { own = true, remote = testA, port = 0 }.Valid &&
                !new Choice { remote = testA, port = 0, sessions = true }.Valid &&
                !new Choice { remote = "http://example.org/", port = 0 }.Valid, "invalid stored remote modes fail closed");
            Expect(!FixtureCertificate(server, new byte[] { 1 }) && !FixtureCertificate(new Uri(testA), new byte[] { 1 }),
                "other hosts and unpinned test certificates are rejected");
        }

        async Task Login()
        {
            await Ui(workspace, "location.pathname==='/login' && !!document.querySelector('#f #t')", "ACC Studio web sign-in");
            await workspace.ExecuteScriptAsync("document.querySelector('#t').value=" + Runtime.Json(samplePassword) +
                ";document.querySelector('#f button').click()");
            await WaitFor(() => Task.FromResult(signedIn), "signed in through the server with remote permissions");
            await Ui(workspace, "state.meta?.local===false && !state.meta.token && state.convsReady && state.convs.length===1",
                "same server with no local privileges or access password");
        }

        async Task CheckCentral(string fragment, string fault)
        {
            const string id = "dd56e724-bf07-423d-bace-c778d32fa949";
            File.WriteAllText(fault, "central-outage");
            var saved = new Choice { remote = testA, port = 0, auto = true, alternatives = new[] { testB }, recent = true };
            Expect(await RemoteServer.Choose(saved, false) == null, "a new profile cannot learn its NAS identity from an alternate");
            saved.serverId = id;
            File.WriteAllText(fault, "central-other");
            Expect(await RemoteServer.Choose(saved, false) == null, "different server IDs cannot take over the workspace");
            File.WriteAllText(fault, "central-standby");
            Expect(await RemoteServer.Choose(saved, false) == null, "standby copy never becomes the active fallback");
            File.WriteAllText(fault, "central-outage");
            saved.primaryOnly = true;
            Expect(await RemoteServer.Choose(saved, false) == null, "primary-only choice is respected");
            saved.primaryOnly = false;
            Expect(await RemoteServer.Choose(saved, false) != null && saved.ActiveRemote == testB,
                "a matching alternate remains available on startup");
            File.WriteAllText(fault, "central-healthy");
            await panel.ExecuteScriptAsync("el('remote').click();el('remoteAddress').value=" + Runtime.Json(testA) +
                ";el('nasOptions').open=true;el('remoteSecond').value=" + Runtime.Json(testB) +
                ";el('recent').checked=true;el('testRoutes').click()");
            await Ui(panel, "el('routeResults').querySelectorAll('.reachable').length===2 && !el('connect').disabled",
                "two NAS routes pass a credential-free connection test");
            await panel.ExecuteScriptAsync("el('connect').click()");
            await WaitFor(() => Task.FromResult(Connected && !pending && signedIn && choice.serverId == id), "pin the primary NAS on login");
            await Ui(workspace, "composerRouteReady() && location.hash===" + fragment, "central workspace ready");
            await WaitFor(() => Task.FromResult(RecentRecords.Exists(id)), "opted-in recent messages captured on this account");
            var recent = RecentRecords.Open(id);
            Expect(recent.Contains("remote-continue-test") && !recent.Contains(samplePassword), "recent record omits credentials");
            var item = Runtime.Json(new { entries = new[] { new { ts = "2099-01-01", agent = "test", role = "assistant",
                summary = "a new excerpt", password = samplePassword } } });
            RecentRecords.Save(id, item);
            RecentRecords.Save(id, item);
            string merged = RecentRecords.Open(id);
            Expect(merged.Contains("remote-continue-test") && !merged.Contains(samplePassword)
                && merged.IndexOf("a new excerpt", StringComparison.Ordinal) >= 0
                && merged.IndexOf("a new excerpt", StringComparison.Ordinal) == merged.LastIndexOf("a new excerpt", StringComparison.Ordinal),
                "an incremental response extends the protected excerpts without replay or credentials");
            var info = new FileInfo(Path.Combine(Runtime.Home, "recent-" + Guid.Parse(id).ToString("N") + ".bin"));
            Expect(info.Length <= 512 * 1024 && !File.ReadAllText(info.FullName).Contains("remote-continue-test"),
                "recent messages are encrypted and bounded");
            heartbeat.Stop();
            await WaitFor(() => Task.FromResult(!checking), "wait for central heartbeat");
            await workspace.ExecuteScriptAsync("document.querySelector('#text').value='Keep this draft';" +
                "document.querySelector('#text').dispatchEvent(new Event('input'))");
            File.WriteAllText(fault, "central-outage");
            await Check();
            Expect(offline && draftHeld && choice.Address.AbsoluteUri == testA, "keep a draft on its original route during outage");
            Expand(true);
            await Ui(panel, "!el('held').hidden && !el('recentOpen').hidden", "show protected draft and local recovery choices");
            await HandleAction(new Request { action = "emergency" });
            Expect(Connected && choice.Remote && draftHeld, "manual emergency switch asks before leaving an unsent draft");
            await panel.ExecuteScriptAsync("el('recentOpen').click()");
            await Ui(panel, "!el('excerpt').hidden && el('excerptText').textContent.includes('remote-continue-test')",
                "open read-only messages without a server round trip");
            Expand(false);
            await workspace.ExecuteScriptAsync("document.querySelector('#text').value='';" +
                "document.querySelector('#text').dispatchEvent(new Event('input'))");
            await Check();
            Expect(choice.Address.AbsoluteUri == testB && !offline && !signedIn, "switch to the verified fallback without copying login");
            await Login();
            await Ui(workspace, "composerRouteReady() && location.hash===" + fragment, "restore the conversation on the alternate");
            var prefs = Runtime.Read<Choice>(Runtime.Prefs);
            Expect(prefs.serverId == id && prefs.remote == testA && prefs.alternatives[0] == testB && prefs.recent,
                "effective route does not overwrite the primary connection");
            Expand(true);
            await HandleAction(new Request { action = "recentClear" });
            Expect(!RecentRecords.Exists(id) && !Runtime.Read<Choice>(Runtime.Prefs).recent, "remove the offline excerpt and opt out");
            await Disconnect(false);
            File.Delete(fault);
        }

        async Task CheckRemote(string fragment, Choice owner)
        {
            string previous = File.ReadAllText(Runtime.Prefs);
            string fault = Path.Combine(Runtime.Home, "proxy-mode");
            await panel.ExecuteScriptAsync("el('remote').click();el('remoteAddress').value='http://example.org';el('connect').click()");
            await Ui(panel, "!el('message').hidden && el('message').innerText.includes('HTTPS') && !el('remoteField').hidden && el('localField').hidden",
                "remote form rejects plaintext HTTP");
            string link = testA + Runtime.Parse<string>(fragment);
            await panel.ExecuteScriptAsync("el('remoteAddress').value=" + Runtime.Json(link) + ";el('langBtn').click()");
            await WaitFor(() => Task.FromResult(ready && Program.Language == "ko"), "language change with remote draft");
            await Ui(panel, "el('remoteAddress').value===" + Runtime.Json(link) + " && !el('remoteField').hidden && el('accountRow').hidden",
                "remote draft is separate from local ports");
            await panel.ExecuteScriptAsync("el('langBtn').click()");
            await WaitFor(() => Task.FromResult(ready && Program.Language == "en"), "remote form back to English");
            File.WriteAllText(fault, "unrelated");
            await panel.ExecuteScriptAsync("el('connect').click()");
            await Ui(panel, "!el('connect').disabled && !el('message').hidden && el('message').textContent.includes('HTTPS')",
                "unrelated HTTPS service rejected");
            Expect(!Connected && previous == File.ReadAllText(Runtime.Prefs), "failed remote attempt did not replace local preferences");
            var probe = new Choice { remote = testA, port = 0 };
            File.WriteAllText(fault, "local");
            Expect(await RemoteServer.Probe(probe, true) == null, "a proxy granting local access is refused");
            File.WriteAllText(fault, "redirect");
            Expect(await RemoteServer.Probe(probe, true) == null, "a redirected login check is refused");
            File.Delete(fault);
            await panel.ExecuteScriptAsync("el('connect').click()");
            await WaitFor(() => Task.FromResult(Connected && !expanded && workspace != null && !pending), "open remote workspace");
            Expect(choice.Remote && !choice.own && !choice.sessions && !choice.lan &&
                !workspace.CoreWebView2.Settings.IsWebMessageEnabled && !workspace.CoreWebView2.Settings.AreHostObjectsAllowed,
                "remote pages have no desktop bridge or local server switches");
            await Ui(panel, "el('statusText').textContent.includes('Sign in') && el('statusText').textContent.includes(" +
                Runtime.Json(testA.TrimEnd('/')) + ")", "trusted toolbar names the remote login origin");
            Expect(previous == File.ReadAllText(Runtime.Prefs), "login page alone is not saved as a successful connection");
            await Ui(workspace, "location.pathname==='/login' && !!document.querySelector('#f #t')", "first sign-in form ready");
            await workspace.ExecuteScriptAsync("document.querySelector('#t').value='wrong-for-this-test';document.querySelector('#f button').click()");
            await Ui(workspace, "location.pathname==='/login' && document.querySelector('#m').innerText.length>0",
                "the server reports an unsuccessful sign-in");
            Expect(!signedIn && previous == File.ReadAllText(Runtime.Prefs), "a failed sign-in preserves the previous startup choice");
            await Login();
            var saved = Runtime.Read<Choice>(Runtime.Prefs);
            Expect(saved != null && saved.Valid && saved.remote == testA && saved.remembered && saved.auto &&
                !File.ReadAllText(Runtime.Prefs).Contains(samplePassword) && !File.ReadAllText(Runtime.Prefs).Contains("#c="),
                "only the HTTPS origin is remembered in connection settings");
            Expect(saved.LocalPort == owner.port && saved.DedicatedPort == owner.port, "keep both local port choices after remote sign-in");
            Expect(saved.Profile != owner.Profile && saved.Profile != RemoteServer.Profile(testB),
                "distinct profile for each server including ports");
            await Ui(workspace, "composerRouteReady() && location.hash===" + fragment +
                " && document.querySelector('#scroll').innerText.includes('desktop-ui-test') && !document.querySelector('#text').value",
                "pasted link opens the matching transcript while local drafts stay private");
            await workspace.ExecuteScriptAsync("document.querySelector('#text').value='Remote draft';document.querySelector('#text').dispatchEvent(new Event('input'))");
            await Ui(workspace, "localStorage.getItem(draftKey())==='Remote draft'", "remote-only draft");
            await workspace.ExecuteScriptAsync("void Notification.requestPermission()");
            await Ui(panel, "!el('permissionPrompt').hidden && el('permissionOrigin').innerText===" +
                Runtime.Json(testA.TrimEnd('/')), "remote permission prompt shows the real HTTPS address");
            await panel.ExecuteScriptAsync("el('deny').click()");
            await Ui(workspace, "Notification.permission==='denied'", "remote permission stored on this server only");
            await Disconnect(false);
            Expect(!Connected && !Runtime.Read<Choice>(Runtime.Prefs).remembered, "remote disconnect disables startup reconnect");
            await panel.ExecuteScriptAsync("el('attach').click()");
            await Ui(panel, "el('port').value==='" + owner.port + "'", "previous local port is available after disconnecting");
            await panel.ExecuteScriptAsync("el('remote').click()");
            await Ui(panel, "el('remoteAddress').value===" + Runtime.Json(testA.TrimEnd('/')), "reopen the saved origin without a chat ID");
            await Connect(new Choice { remote = testB, port = 0, auto = false });
            await Ui(workspace, "location.pathname==='/login' && Notification.permission==='default'",
                "second HTTPS port shares neither login nor permission");
            await Disconnect(false);
            Expect(Runtime.Read<Choice>(Runtime.Prefs).remote == testA, "abandoned login keeps the previous server");
            await Connect(saved);
            await WaitFor(() => Task.FromResult(signedIn), "resume a saved remote web session");
            await Ui(workspace, "location.hash===" + fragment + " && document.querySelector('#text').value==='Remote draft'",
                "same remote conversation and draft restored");
            // A previous tab can have received the sign-in redirect just as this
            // profile restored its session. Navigate for real and wait for a new document.
            await workspace.ExecuteScriptAsync("window.beforeLoginNavigation=true");
            workspace.CoreWebView2.Navigate(testA + "login");
            await Ui(workspace, "!window.beforeLoginNavigation && location.pathname==='/' && location.hash===" + fragment +
                " && composerRouteReady() && document.querySelector('#text').value==='Remote draft'",
                "a late sign-in link reopens the same authenticated chat and draft");
            await WaitFor(() => Task.FromResult(signedIn), "reopened chat confirms the remote session");
            await workspace.ExecuteScriptAsync("document.querySelector('#logoutBtn').click()");
            await Ui(workspace, "location.pathname==='/login' && !!document.querySelector('#t')", "sign out through the web UI");
            Expect(!signedIn, "sign-out clears the connected indication");
            await Login();
            await Ui(workspace, "location.hash===" + fragment + " && document.querySelector('#text').value==='Remote draft'",
                "login redirect restores only this origin's bookmarked chat");
            heartbeat.Stop();
            await WaitFor(() => Task.FromResult(!checking), "finish any pending remote heartbeat");
            File.WriteAllText(fault, "down");
            await Check();
            Expect(offline, "remote heartbeat detects a temporary outage");
            File.Delete(fault);
            await Check();
            Expect(!offline, "remote service reconnects without replacing the workspace");
            await Ui(workspace, "location.hash===" + fragment + " && document.querySelector('#text').value==='Remote draft'",
                "temporary outage keeps the open chat and draft");
            await workspace.ExecuteScriptAsync("document.querySelector('#agClaude').click()");
            await Ui(workspace, "state.agent==='claude' && !state.sending && composerRouteReady()", "remote composer ready");
            await CheckUpload("remote HTTPS");
            await workspace.ExecuteScriptAsync("document.querySelector('#text').value='remote-continue-test';" +
                "document.querySelector('#text').dispatchEvent(new Event('input'));document.querySelector('#go').click()");
            await Ui(workspace, "Object.values(state.jobs).some(j=>j.jobId && j.status!=='done' && j.text==='remote-continue-test')",
                "remote server accepted the request before disconnect");
            await Disconnect(false);
            await Connect(new Choice { remote = testA, port = 0, auto = true });
            await Ui(workspace, "composerRouteReady() && location.hash===" + fragment +
                " && state.entries.some(e=>e.role==='assistant' && state.sel.members.includes(e.session_id) && " +
                "e.summary.includes('claude의 답') && e.summary.includes('remote-continue-test'))",
                "remote task completes in the same chat across a disconnect");
            await WaitFor(async () => {
                using (var http = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler { UseProxy = false }))
                {
                    var reply = await http.GetStringAsync(new Uri(owner.Address, "api/meta"));
                    var state = Runtime.Parse<System.Collections.Generic.Dictionary<string, object>>(reply);
                    return string.IsNullOrEmpty(state["busy"] as string);
                }
            }, "remote job recorded on the original server");
            await Disconnect(false);
            Expect((await Runtime.Probe(owner, false)) != null, "remote disconnect never stops the server");
            await CheckCentral(fragment, fault);
            await Connect(new Choice { port = owner.port, auto = true });
            await Ui(workspace, "composerRouteReady() && location.hash===" + fragment +
                " && document.querySelector('#text').value==='Attached draft' && " +
                "document.querySelector('#scroll').innerText.includes('remote-continue-test')",
                "local client sees the remote reply and keeps its private draft");
            await Disconnect(false);
            await panel.ExecuteScriptAsync("el('remote').click()");
            await Ui(panel, "el('remoteAddress').value===" + Runtime.Json(testA.TrimEnd('/')),
                "switching to local and back retains the last signed-in address");
        }
    }
}
