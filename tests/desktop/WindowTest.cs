// Compiled only into WindowTest.exe. This partial class drives the same controls
// as the real executable. All commands use the test harness's fake CLIs.
using System;
using System.IO;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;
using Kind = Microsoft.Web.WebView2.Core.CoreWebView2PermissionKind;
using State = Microsoft.Web.WebView2.Core.CoreWebView2PermissionState;

namespace AccStudio
{
    internal sealed partial class DesktopWindow
    {
        void Report(string line)
        {
            File.AppendAllText(Path.Combine(Runtime.Home, "test-results.txt"), line + Environment.NewLine);
            Console.WriteLine(line);
        }
        void Expect(bool pass, string label)
        {
            if (!pass) throw new Exception(label);
            Report("PASS " + label);
        }
        async Task WaitFor(Func<Task<bool>> condition, string label, int limit = 180)
        {
            for (int n = 0; n < limit; ++n) {
                if (await condition()) { Report("PASS " + label); return; }
                await Task.Delay(150);
            }
            throw new Exception(label + " " + message);
        }
        async Task CheckAccounts()
        {
            await workspace.ExecuteScriptAsync("document.querySelector('#settingsBtn').click()");
            await Ui(workspace, "document.querySelector('#accountsBtn').offsetWidth>0", "local account settings available");
            await workspace.ExecuteScriptAsync("document.querySelector('#accountsBtn').click()");
            await Ui(workspace, "document.querySelectorAll('#accountList:not([inert]) .acct-group').length===3 && " +
                "document.querySelector('#accountList').innerText.includes('Pro') && " +
                "!document.querySelector('#accountList').innerText.includes('NEVER-EMIT')",
                "three provider statuses in the standalone WebView");
            await workspace.ExecuteScriptAsync(@"(() => {
                const g = document.querySelector('.acct-group[data-agent=codex]');
                g.querySelector('.acct-head button').click();
                g.querySelector('form input').value='Desktop QA';
                g.querySelector('form .go').click();
            })()");
            await Ui(workspace, "document.querySelectorAll('.acct-group[data-agent=codex] .acct-row').length===2",
                "added a separate Codex profile");
            await workspace.ExecuteScriptAsync(@"(() => {
                const ask=window.confirm;
                try {
                    window.confirm=()=>true;
                    document.querySelector('.acct-group[data-agent=codex] .acct-row:last-child .acct-actions button').click();
                } finally {window.confirm=ask}
            })()");
            await Ui(workspace, "document.querySelector('.acct-group[data-agent=codex] .acct-row:last-child .acct-meter i')?.style.width==='76%' && " +
                "document.querySelector('.acct-group[data-agent=codex] select').value==='auto'",
                "isolated fake login has its own allowance and leaves the existing choice intact");
            await workspace.ExecuteScriptAsync(@"(() => {
                const g = document.querySelector('.acct-group[data-agent=antigravity]');
                const actions = g.querySelectorAll('.acct-actions button');
                actions[0].click();
                g.querySelector('form input').value='Desktop Google';
                g.querySelector('form .go').click();
            })()");
            await Ui(workspace, "document.querySelector('.acct-group[data-agent=antigravity] .acct-row.chosen b')?.textContent==='Desktop Google'",
                "saved verified Antigravity login in the standalone WebView");
            await workspace.ExecuteScriptAsync(@"(() => {
                const ask=window.confirm;
                try {
                    window.confirm=()=>true;
                    document.querySelector('.acct-group[data-agent=antigravity] .acct-row.chosen .acct-actions button').click();
                } finally {window.confirm=ask}
            })()");
            await Ui(workspace, "document.querySelector('.acct-group[data-agent=antigravity] .acct-row.chosen .acct-info')?.textContent.includes('second@') && " +
                "document.querySelector('.acct-group[data-agent=antigravity] .acct-saved .acct-row b')?.textContent==='Desktop Google'",
                "switched fake Antigravity account and retained the original alias");
            await workspace.ExecuteScriptAsync("document.querySelector('#accountsBack').click()");
            await Ui(workspace, "document.querySelector('#accountsBtn').offsetWidth>0 && document.querySelector('#accountsPanel').offsetWidth===0",
                "back to settings");
            await workspace.ExecuteScriptAsync("document.querySelector('#settingsClose').click()");
            await Ui(workspace, "document.querySelector('#settingsPanel').offsetWidth===0", "close account settings");
        }
        async Task CheckUpload(string mode)
        {
            // The WebView posts real Blob slices to this test's isolated server.
            await Ui(workspace, "composerRouteReady() && !state.sending && !state.attachments.length", mode + " fresh attachment list");
            await workspace.ExecuteScriptAsync(@"(() => {
                const transfer = new DataTransfer();
                transfer.items.add(new File([new Uint8Array(27 * 1024 * 1024 + 7)], 'large.bin'));
                for (let i = 1; i <= 12; i++) transfer.items.add(new File([String(i)], 'item-' + i + '.txt'));
                document.querySelector('#composer').dispatchEvent(new DragEvent('drop', {dataTransfer:transfer}));
                window.uploadBlockedSend = document.querySelector('#go').disabled && document.querySelectorAll('.fileProgress').length === 13;
            })()");
            await Ui(workspace, "window.uploadBlockedSend && !draftUploads().length && state.attachments.length===13 && " +
                "state.attachments[0].size===27*1024*1024+7 && state.attachments[12].name==='item-12.txt' && " +
                "document.querySelectorAll('.fileChip').length===13 && !document.querySelector('#go').disabled",
                mode + " one file above 25 MB and all 13 attachments");
            await workspace.ExecuteScriptAsync("for (let n=0; n<13; ++n) document.querySelector('#chips button').click()");
            await Ui(workspace, "!state.attachments.length && !document.querySelector('#chips .fileChip')", mode + " remove attachments");
        }

        async Task CheckAstra(string expected, string mode)
        {
            await workspace.ExecuteScriptAsync("document.getElementById('usageBtn').click()");
            await Ui(workspace, "Array.from(document.querySelectorAll('#usagePanel tr')).some(r=>" +
                "r.innerText.includes('gpt-6.3-astra') && r.innerText.includes('" + expected + "'))",
                mode + " prices historical Astra usage");
            await Ui(workspace, "document.querySelector('#drawer').scrollTop===0 && " +
                "document.querySelector('#usageOverview .item').offsetTop < document.querySelector('#usageCompare').offsetTop && " +
                "document.querySelector('#usageCompare').offsetHeight>0 && " +
                "document.querySelector('#usageOverview .tw:last-child').offsetTop < document.querySelector('#usagePicker').offsetTop",
                mode + " opens at subscription limits and shows the comparison before the date picker");
            await workspace.ExecuteScriptAsync("document.getElementById('usageJump').click()");
            await Ui(workspace, "document.activeElement.id==='usageDays' && " +
                "document.querySelector('#usageDays').getBoundingClientRect().top >= document.querySelector('#usagePanel .ph').getBoundingClientRect().bottom && " +
                "document.querySelector('#usageApply').getBoundingClientRect().bottom <= innerHeight",
                mode + " moves to the date controls");
            await workspace.ExecuteScriptAsync("document.getElementById('usageFrom').value='2020-01-02';" +
                "document.getElementById('usageTo').value='2020-01-02';document.getElementById('usageApply').click()");
            await Ui(workspace, "document.getElementById('usagePeriod')?.textContent==='2020-01-02 · KST' && " +
                "document.querySelector('.usageFigures strong')?.textContent==='0' && " +
                "!document.querySelector('#usageReport').innerText.includes('gpt-6.3-astra')", mode + " selects an empty historical day");
            await workspace.ExecuteScriptAsync("document.getElementById('usageDays').value='14';" +
                "document.getElementById('usageDays').dispatchEvent(new Event('change'))");
            await Ui(workspace, "document.getElementById('usageReport').innerText.includes('gpt-6.3-astra') && " +
                "document.querySelector('.usageFigures strong').textContent!=='0'", mode + " restores usage with a preset");
            await workspace.ExecuteScriptAsync("document.getElementById('usageBtn').click()");
        }
        async Task CheckBuildVersion()
        {
            // Exercise the heartbeat and full handshake against a real generated
            // server with local build metadata. No user installation is changed.
            var server = Runtime.Server;
            var package = Path.Combine(server, "package.json");
            var locked = Path.Combine(server, "package-lock.json");
            var original = File.ReadAllBytes(package);
            var originalLock = File.ReadAllBytes(locked);
            var v = status.version;
            var expected = v + "+local.2";
            string Stamp(string file) => File.ReadAllText(file).Replace("\"version\": \"" + v + "\"", "\"version\": \"" + expected + "\"");
            try {
                File.WriteAllText(locked, Stamp(locked));
                File.WriteAllText(package, Stamp(package));
                await workspace.ExecuteScriptAsync("fetch('/api/reload',{method:'POST',headers:{" +
                    "'Content-Type':'application/json','X-Agent-Chat':'1'},body:'{}'})" +
                    ".then(r=>r.json()).then(v=>window.buildApplied=v.changed && v.ok);void 0");
                await Ui(workspace, "window.buildApplied", "server applied local build suffix");
                await Ui(panel, "el('statusText').textContent.includes('+local.2') && !el('status').classList.contains('wait')",
                    "heartbeat recognizes server build metadata");
                Expect((await Runtime.Probe(choice, true))?.version == expected, "full connection recognizes server build metadata");
            }
            finally {
                File.WriteAllBytes(package, original);
                File.WriteAllBytes(locked, originalLock);
            }
        }
        async Task CheckLiveRates(string fragment)
        {
            // Only the generated WebView2 test tree can be changed. Never touch
            // a checkout, installation, or a user's ledger.
            var output = Directory.GetParent(Runtime.Server).Parent;
            Expect(output.Name == "test-out" && File.ReadAllText(Path.Combine(output.FullName, ".acc-generated")) ==
                "ACC Studio Desktop build output", "isolated test bundle for live rates");
            var table = Path.Combine(Runtime.Server, "src", "server", "usage-rates.js");
            var original = File.ReadAllBytes(table);
            var text = File.ReadAllText(table);
            var changed = text.Replace("[8, 0.4, 40]", "[9, 0.4, 40]");
            Expect(text != changed, "fixture rate present");
            await CheckAstra("$8.00", "standalone");
            await Ui(workspace, "document.querySelector('#updateNotice').hidden", "no notice for current app");
            try
            {
                File.WriteAllText(table, changed);
                await workspace.ExecuteScriptAsync("fetch('/api/reload',{method:'POST',headers:{" +
                    "'Content-Type':'application/json','X-Agent-Chat':'1'},body:'{}'})" +
                    ".then(r=>r.json()).then(v=>window.appliedRates=v.changed && v.ok);void 0");
                await Ui(workspace, "window.appliedRates && document.getElementById('staleBtn').offsetWidth>0",
                    "rate-only update offers refresh in the WebView");
                await workspace.ExecuteScriptAsync("document.getElementById('staleBtn').click()");
                await Ui(workspace, "!window.appliedRates && document.readyState==='complete' && " +
                    "document.querySelector('#text')?.value==='Unsent desktop draft' && location.hash===" + fragment +
                    " && document.querySelector('#updateNotice').hidden", "refresh keeps selected conversation and draft");
                await CheckAstra("$9.00", "refreshed standalone");
                await CheckBuildVersion();
            }
            finally { File.WriteAllBytes(table, original); }
        }
        async Task CheckChromePairing(string mode)
        {
            await Ui(workspace, "window.SideBrowser && SideBrowser.state.chromeRegistered && state.sel && state.sel.root", mode + " Chrome extension available");
            await workspace.ExecuteScriptAsync("window.pairTab=SidePane.open('chrome',{});");
            await Ui(workspace, "pairTab.conv===state.sel.root && pairTab.host.querySelector('.sb-chrome .sb-go')", mode + " Chrome connection belongs to this conversation");
            await workspace.ExecuteScriptAsync("pairTab.host.querySelector('.sb-chrome .sb-go').click()");
            await Ui(workspace, "pairTab.host.querySelector('.sb-chrome input').value.startsWith('ACC1:')", mode + " one-time Chrome code issued");
            await workspace.ExecuteScriptAsync("pairTab.host.querySelector('.sb-chrome-actions button:last-child').click()");
            await Ui(workspace, "!pairTab.host.querySelector('.sb-chrome .sb-go').hidden && !pairTab.host.querySelector('.sb-chrome input').value", mode + " Chrome code revoked");
            await workspace.ExecuteScriptAsync("pairTab.close();SidePane.hide();delete window.pairTab");
        }

        Task Ui(WebView2 browser, string condition, string label) =>
            WaitFor(async () => await browser.ExecuteScriptAsync("Boolean(" + condition + ")") == "true", label);

        async Task CheckPermissions()
        {
            // No mic, clipboard read, external host or Windows toast. Exercise
            // a real Notification permission request in the isolated profile.
            var profile = workspace.CoreWebView2.Profile;
            string server = choice.Address.GetLeftPart(UriPartial.Authority);
            string other = "http://127.0.0.1:" + (choice.port == 40001 ? 40002 : 40001);
            await profile.SetPermissionStateAsync(Kind.Microphone, server, State.Deny);
            await profile.SetPermissionStateAsync(Kind.ClipboardRead, server, State.Deny);
            await profile.SetPermissionStateAsync(Kind.Notifications, other, State.Deny);
            await workspace.ExecuteScriptAsync("void Notification.requestPermission().then(v=>window.desktopDecision=v)");
            await Ui(panel, "!el('permissionPrompt').hidden && el('permissionOrigin').innerText==='" + server +
                "' && el('title').innerText.includes('notifications')", "notification permission names the current server");
            await HandleAction(new Request { action = "allow", permission = "notifications", number = permissionSequence - 1 });
            Expect(question != null && asking == "notifications", "stale permission response ignored");
            await panel.ExecuteScriptAsync("el('allow').click()");
            await Ui(workspace, "window.desktopDecision==='granted' && Notification.permission==='granted'", "notification permission granted by the user");
            await workspace.ExecuteScriptAsync("window.noteTest=new Notification('Local test');window.noteTest.onshow=()=>window.desktopShown=true");
            await Ui(workspace, "window.desktopShown===true", "WebView2 notification reaches desktop and reports shown");
            await panel.ExecuteScriptAsync("el('settingsBtn').click()");
            await Ui(panel, "!el('connected').hidden && !el('panel').hidden", "open settings to review permissions");
            await panel.ExecuteScriptAsync("el('permissions').querySelector('summary').click()");
            await Ui(panel, "el('state-notifications').innerText==='Allow' && el('state-clipboard').innerText==='Block' && el('state-microphone').innerText==='Block'",
                "settings reflect three independent site permissions");
            await panel.ExecuteScriptAsync("el('reset-notifications').click()");
            await Ui(panel, "el('reset-notifications').disabled && el('state-notifications').innerText==='Ask when needed' && !el('reset-microphone').disabled",
                "reset affects only the selected permission");
            Expect(System.Linq.Enumerable.Any(await profile.GetNonDefaultPermissionSettingsAsync(),
                p => p.PermissionKind == Kind.Notifications && p.PermissionState == State.Deny &&
                    Runtime.SameOrigin(new Uri(other), p.PermissionOrigin)), "reset leaves other ports untouched");
            foreach (string key in new[] { "microphone", "clipboard" }) {
                await panel.ExecuteScriptAsync("el('reset-" + key + "').click()");
                await Ui(panel, "el('state-" + key + "').innerText==='Ask when needed' && !el('resume').disabled",
                    key + " reset without using the device");
            }
            await panel.ExecuteScriptAsync("el('resume').click()");
            await WaitFor(() => Task.FromResult(!expanded && workspace.Visible), "return after editing permissions");
            await workspace.ExecuteScriptAsync("void Notification.requestPermission().then(v=>window.desktopDecision=v)");
            await Ui(panel, "!el('permissionPrompt').hidden", "a reset notification permission asks again");
            await panel.ExecuteScriptAsync("el('later').click()");
            await Ui(workspace, "window.desktopDecision==='denied' && Notification.permission==='default'", "not now refuses once without saving a decision");
            await workspace.ExecuteScriptAsync("void Notification.requestPermission().then(v=>window.desktopDecision=v)");
            await Ui(panel, "!el('permissionPrompt').hidden", "a deferred permission asks again");
            await panel.ExecuteScriptAsync("el('deny').click()");
            await Ui(workspace, "window.desktopDecision==='denied' && Notification.permission==='denied'", "notification permission denied by the user");
            await workspace.ExecuteScriptAsync("window.geoDecision=0;navigator.geolocation.getCurrentPosition(()=>window.geoDecision=-1,e=>window.geoDecision=e.code)");
            await Ui(workspace, "window.geoDecision===1", "unlisted WebView2 permissions are denied by default");
            Expect(!expanded && question == null, "unlisted WebView2 permissions never open a prompt");
        }

        void CheckUpdateFiles()
        {
            var asset = new AppUpdates.Asset { id = 13, name = "ACC-Studio-Desktop-1.0.0-win-x64-Setup.exe",
                size = 3, state = "uploaded", digest = "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" };
            var candidate = new AppUpdates.Release { id = 81, tag_name = "v1.0.0", draft = false, prerelease = false, assets = new[] { asset } };
            var first = AppUpdates.Select(candidate, "0.6.0", true);
            Expect(first.Version == "1.0.0" && first.Same(AppUpdates.Select(candidate, "0.6.0", true)), "the exact stable desktop installer is selected");
            candidate.prerelease = true;
            Expect(AppUpdates.Select(candidate, "0.6.0", true) == null, "preview releases are ignored");
            candidate.prerelease = false;
            Expect(AppUpdates.Select(candidate, "1.0.0", true) == null, "no same-version or older setup");
            asset.name = "ACC-Studio-Desktop-1.0.0-win-x64.zip";
            Expect(AppUpdates.Select(candidate, "0.6.0", false).Version == "1.0.0", "portable updates select a ZIP");
            try { AppUpdates.Select(candidate, "0.6.0", true); throw new Exception("unexpected ZIP"); }
            catch (InvalidDataException) { Report("PASS an installer never accepts the ZIP asset"); }
            AppUpdates.Verify(new MemoryStream(new byte[] { 97, 98, 99 }), asset);
            try { AppUpdates.Verify(new MemoryStream(new byte[] { 97, 98, 100 }), asset); throw new Exception("bad digest"); }
            catch (InvalidDataException) { Report("PASS a modified download is refused"); }
            asset.digest = null;
            try { AppUpdates.Select(candidate, "0.6.0", false); throw new Exception("no digest"); }
            catch (InvalidDataException) { Report("PASS a missing release digest is refused"); }
            Expect(AppUpdates.ValidRedirect(new Uri("https://release-assets.githubusercontent.com/file")) &&
                !AppUpdates.ValidRedirect(new Uri("https://release-assets.githubusercontent.com.example.org/file")) &&
                !AppUpdates.ValidRedirect(new Uri("http://objects.githubusercontent.com/file")) &&
                !AppUpdates.ValidRedirect(new UriBuilder("https://objects.githubusercontent.com/file") { UserName = "user" }.Uri),
                "only the trusted HTTPS asset host is followed");
        }

        async Task CheckUpdates()
        {
            Expand(true);
            string marker = Path.Combine(Runtime.Data, "engine-update.json");
            Runtime.Write(marker, new { state = "available", id = 14, sha = new string('a', 40), version = "2.1.0", pid = status.pid });
            ReadEngineUpdate();
            await panel.ExecuteScriptAsync("el('updates').open = true");
            await Ui(panel, "!el('engineRow').hidden && el('engineAction').innerText==='Update server' && " +
                "el('updateSummary').innerText.includes('2.1.0') && !/[가-힣]/.test(el('updates').innerText)", "standalone update details in English");
            await panel.ExecuteScriptAsync("el('updateAuto').click()");
            await WaitFor(() => Task.FromResult(!automatic && Runtime.Read<UpdateSettings>(enginePrefs)?.automatic == false),
                "turn off automatic web updates independently of the connection settings");
            var path = Path.Combine(Runtime.Data, "engine-request.json");
            await HandleAction(new Request { action = "updateEngine", updateKey = "stale" });
            Expect(!File.Exists(path), "reject stale engine choice");
            await panel.ExecuteScriptAsync("el('engineAction').click()");
            await WaitFor(() => Task.FromResult(File.Exists(path)), "request download of the displayed web release");
            var request = Runtime.Read<EngineUpdate>(path);
            Expect(request.pid == status.pid && request.id == 14 && request.sha == new string('a',40),
                "update request scoped to the worker and commit");
            Runtime.Write(marker, new { state = "restart", version = "2.1.0", pid = status.pid });
            ReadEngineUpdate();
            await Ui(panel, "el('engineAction').innerText==='Restart now' && el('engineHelp').innerText.includes('terminals')",
                "staged restart explains its effect");
            Runtime.Write(marker, new { state = "restart", version = "2.1.0", pid = status.pid + 1 });
            ReadEngineUpdate();
            await Ui(panel, "el('engineAction').hidden", "ignore update results from a previous server");
            await panel.ExecuteScriptAsync("el('updateAuto').click()");
            await WaitFor(() => Task.FromResult(automatic), "restore automatic updates");
            File.Delete(marker);
            File.Delete(path);
            Expand(false);
        }

        async Task Exercise()
        {
            int port = int.Parse(args[0]);
            try
            {
                Report("Started");
                ConfigureFixture();
                CheckUpdateFiles();
                await ReleaseTest.Run();
                Report("PASS desktop download, tag changes, HTTPS redirects, size and integrity checks");
                CheckOrigins();
                Expect(Runtime.ServerVersion("1.8.0+astra.2") && Runtime.ServerVersion("1.9.3-beta.1+win.x64") &&
                    !Runtime.ServerVersion("1.2.3+") && !Runtime.ServerVersion("1.2.3+x+y") &&
                    !Runtime.ServerVersion("1.2.3+..") && !Runtime.ServerVersion("1.2.3\n") &&
                    !Runtime.ServerVersion("1.2.3+bad/path"), "local build versions have a well-formed suffix");
                Expect(ConversationFragment("#c=test_1-234") && !ConversationFragment("https://example.org/") &&
                    !ConversationFragment("#c=test?data=x") && !ConversationFragment("#c=../x") &&
                    !ConversationFragment("#c=first\n") && !ConversationFragment("#c="), "only a conversation can be restored");
                Expect(!Runtime.SameOrigin(choice.Address, "file:///bad") &&
                    !Runtime.SameOrigin(choice.Address, "http://localhost:8080/") &&
                    !Runtime.WebLink("javascript:alert(1)") && !Runtime.WebLink("shell:startup") &&
                    !Runtime.WebLink("file:///bad") && !Runtime.WebLink("https://a@localhost/") &&
                    Runtime.WebLink("https://example.org/test"), "origin and external navigation limits");
                await Ui(panel, "document.querySelector('#connect')", "local connection page");
                await Ui(panel, "el('own').getAttribute('aria-pressed')==='true' && el('port').value==='47863' && el('auto').checked", "standalone selected on first run");
                await panel.ExecuteScriptAsync("el('attach').click();el('port').value='45211';el('port').dispatchEvent(new Event('input'));el('own').click();" +
                    "el('lan').click();el('account').click();el('auto').click();el('port').value='47'");
                string original = Program.Language;
                await panel.ExecuteScriptAsync("document.getElementById('langBtn').click()");
                await WaitFor(() => Task.FromResult(ready && Program.Language != original), "switch desktop language");
                if (Program.Language != "en") {
                    await panel.ExecuteScriptAsync("document.getElementById('langBtn').click()");
                    await WaitFor(() => Task.FromResult(ready && Program.Language == "en"), "English desktop");
                }
                await Ui(panel, "document.body.innerText.includes('Open a workspace') && !/[가-힣]/.test(document.body.innerText)", "English text");
                await Ui(panel, "el('bundle').innerText.includes('Bundled server')", "bundled version is labelled separately from the connected server");
                await Ui(panel, "el('port').value==='47' && el('lan').checked && el('account').checked && !el('auto').checked && !el('accountHint').hidden",
                    "language change preserves dedicated settings and unfinished port");
                await panel.ExecuteScriptAsync("el('lan').click();el('account').click();el('auto').click();el('attach').click()");
                await Ui(panel, "el('port').value==='45211' && el('accountRow').hidden", "independent ports and account options");
                await panel.ExecuteScriptAsync("el('port').value='1000';el('connect').click()");
                await Ui(panel, "!el('message').hidden && el('message').innerText.includes('65535')", "port validation");
                // The fixture has allocated its port but has not started the server yet.
                var previous = new Choice { port = port == 45211 ? 45212 : 45211, auto = false, lang = "en" };
                Runtime.Write(Runtime.Prefs, previous);
                await panel.ExecuteScriptAsync("el('port').value='" + port + "';el('connect').click()");
                await Ui(panel, "!el('message').hidden && el('message').innerText.includes('ACC Studio') && !el('connect').disabled",
                    "unavailable existing server does not open a workspace");
                await panel.ExecuteScriptAsync("el('langBtn').click()");
                await WaitFor(() => Task.FromResult(ready && Program.Language == "ko"), "switch language after a failed connection");
                var kept = Runtime.Read<Choice>(Runtime.Prefs);
                Expect(kept != null && kept.lang == "ko" && kept.port == previous.port && !kept.auto && !kept.remembered,
                    "changing language never remembers the failed port or enables reconnect");
                await Ui(panel, "el('port').value==='" + port + "' && el('auto').checked", "failed port remains editable in this window");
                await panel.ExecuteScriptAsync("el('langBtn').click()");
                await WaitFor(() => Task.FromResult(ready && Program.Language == "en"), "restore English before connecting");
                await panel.ExecuteScriptAsync("el('own').click();el('port').value='" + port + "';el('connect').click()");
                await WaitFor(() => Task.FromResult(Connected && !expanded && !pending), "launch bundled server", 350);
                var started = Runtime.Read<Choice>(Runtime.Prefs);
                Expect(started.DedicatedPort == port && started.LocalPort == previous.port,
                    "standalone and existing server settings keep different port numbers");
                await Ui(workspace, "document.querySelector('#text') && document.querySelector('#go')", "real chat UI");
                Expect(await RemoteServer.Probe(new Choice { remote = testA, port = 0 }, true) != null,
                    "HTTPS proxy presents the ACC Studio login");
                await Ui(workspace, "window.I18N?.lang === 'en' && document.querySelector('#agCodex') && document.querySelector('#agAgy')", "three CLI choices");
                Expect(workspace.Top == panel.Height && workspace.Height > 200 && panel.Visible, "toolbar does not overlap the chat");
                Expect(!workspace.CoreWebView2.Settings.IsWebMessageEnabled && !workspace.CoreWebView2.Settings.AreHostObjectsAllowed,
                    "no native bridge inside work pages");
                await Ui(workspace, "typeof (window.SpeechRecognition||window.webkitSpeechRecognition)==='function' && !!document.querySelector('#mic')",
                    "speech API and control available");
                await Ui(workspace, "!!window.Notification && !!navigator.clipboard?.writeText && !!navigator.clipboard?.readText",
                    "notification and clipboard APIs available");
                await CheckUpdates();
                await CheckPermissions();
                await CheckAccounts();
                await workspace.ExecuteScriptAsync("document.getElementById('leadBtn').click()");
                await Ui(workspace, "document.querySelector('#leadDialog[open]') && document.querySelector('#leadRoster').childElementCount", "lead mode roster");
                await workspace.ExecuteScriptAsync("document.querySelector('#leadAdd').click()");
                await Ui(workspace, "document.querySelector('#leadRoster').childElementCount>=2", "manual worker");
                await workspace.ExecuteScriptAsync("document.querySelector('input[name=leadMode][value=auto]').click()");
                await Ui(workspace, "!document.querySelector('#leadAuto').hidden", "automatic workers");
                await workspace.ExecuteScriptAsync("document.querySelector('#leadCancel').click();document.querySelector('#agClaude').click()");
                await workspace.ExecuteScriptAsync("document.querySelector('#newChat').click()");
                await Ui(workspace, "state.fresh && !state.sel && composerRouteReady()", "new conversation");
                await CheckUpload("standalone");
                await workspace.ExecuteScriptAsync("document.querySelector('#text').value='desktop-ui-test';document.querySelector('#text').dispatchEvent(new Event('input'));document.querySelector('#go').click()");
                await Ui(workspace, "document.body.innerText.includes('desktop-ui-test')", "submit through composer");
                Close();
                Expect(!Visible && !closing, "close to tray");
                Restore();
                await Ui(workspace, "state.sel && !state.fresh && state.entries.some(e=>e.role==='assistant' && " +
                    "state.sel.members.includes(e.session_id) && e.summary.includes('claude의 답') && e.summary.includes('desktop-ui-test')) " +
                    "&& document.querySelector('#scroll').innerText.includes('claude의 답')", "streamed reply after restore");
                string firstConversation = await workspace.ExecuteScriptAsync("location.hash");
                foreach (var model in new[] { "codex", "antigravity" })
                {
                    var selector = model == "codex" ? "#agCodex" : "#agAgy";
                    await workspace.ExecuteScriptAsync("document.querySelector('" + selector + "').click()");
                    await Ui(workspace, "state.agent === '" + model + "' && !state.sending && composerRouteReady()", model + " selected");
                    await workspace.ExecuteScriptAsync("document.querySelector('#text').value='desktop-" + model + "';document.querySelector('#text').dispatchEvent(new Event('input'));document.querySelector('#go').click()");
                    await Ui(workspace, "location.hash===" + firstConversation + " && state.sel && state.entries.some(e=>" +
                        "e.role==='assistant' && state.sel.members.includes(e.session_id) && e.summary.includes('" + model +
                        "의 답') && e.summary.includes('desktop-" + model + "')) && document.querySelector('#scroll').innerText.includes('" +
                        model + "의 답')", model + " simulated response in the same conversation");
                }
                await workspace.ExecuteScriptAsync("fetch('/api/terms').then(r=>r.json()).then(v=>window.termProvider=v.provider)");
                await Ui(workspace, "window.termProvider === 'node-pty'", "dedicated terminal available");
                await CheckChromePairing("standalone");
                await panel.ExecuteScriptAsync("el('settingsBtn').click()");
                await WaitFor(() => Task.FromResult(expanded && !workspace.Visible), "show settings");
                await panel.ExecuteScriptAsync("el('resume').click()");
                await WaitFor(() => Task.FromResult(!expanded && workspace.Visible), "resume workspace");
                await Ui(workspace, "document.body.innerText.includes('desktop-ui-test')", "workspace survives settings");
                await workspace.ExecuteScriptAsync("document.querySelector('#text').value='Unsent desktop draft';document.querySelector('#text').dispatchEvent(new Event('input'))");
                await Ui(workspace, "localStorage.getItem(draftKey())==='Unsent desktop draft'", "unsent draft saved");
                string fragment = await workspace.ExecuteScriptAsync("location.hash");
                Expect(ConversationFragment(Runtime.Parse<string>(fragment)), "unsent draft belongs to a selected conversation");
                await CheckLiveRates(fragment);
                foreach (var route in new[] { "versions", "backup", "cluster" }) {
                    workspace.CoreWebView2.Navigate(new Uri(choice.Address, route).AbsoluteUri);
                    await Ui(workspace, "location.pathname==='/" + route + "' && document.readyState==='complete' && document.body.innerText.length>50", route);
                }
                int originalPid = status.pid;
                await WaitFor(async () => {
                    using (var http = new System.Net.Http.HttpClient(new System.Net.Http.HttpClientHandler { UseProxy = false }))
                    {
                        var reply = await http.GetStringAsync(new Uri(choice.Address, "api/meta"));
                        var state = Runtime.Parse<System.Collections.Generic.Dictionary<string, object>>(reply);
                        return string.IsNullOrEmpty(state["busy"] as string);
                    }
                }, "server becomes idle after recording");
                await Disconnect(false);
                Expect(!Connected && Runtime.Owner() == null, "stop dedicated server");
                await Connect(new Choice { own = true, port = port, lang = "en" });
                Expect(Connected && status.pid != originalPid, "restart with retained data");
                await Ui(workspace, "document.body.innerText.includes('desktop-ui-test')", "chat restored");
                await Ui(workspace, "Notification.permission==='denied'", "notification decision survives a restart");
                await Ui(workspace, "document.querySelector('#text').value==='Unsent desktop draft'", "unsent draft restored after restart");
                Expect(await workspace.ExecuteScriptAsync("location.hash") == fragment, "same conversation after restart");
                // The same local server is now accessed as an external client.
                var owner = choice;
                choice = new Choice { own = false, port = port, lang = "en" };
                await Disconnect(false);
                // The first attach has a temporary profile path conflict.
                // Runtime.Home is the isolated integration-test folder.
                string blocked = Path.Combine(Runtime.Home, "connected", port.ToString());
                Directory.CreateDirectory(Path.GetDirectoryName(blocked));
                using (var marker = File.Open(blocked, FileMode.CreateNew, FileAccess.Write, FileShare.Read)) {
                    await Connect(choice);
                    Expect(Connected && expanded && !pending && workspace == null && File.Exists(blocked),
                        "profile path failure leaves the server and the blocking file alone");
                    await Ui(panel, "el('resumeText').innerText==='Reopen workspace' && el('permissions').hidden",
                        "settings offer to reopen the workspace");
                }
                File.Move(blocked, blocked + "-test-only");
                int connectedPid = status.pid;
                await panel.ExecuteScriptAsync("el('resume').click()");
                await WaitFor(() => Task.FromResult(!expanded && !pending && workspace != null && status.pid == connectedPid),
                    "retry after a temporary profile problem keeps the original server");
                Expect(Connected && !choice.own, "attach to existing server");
                await Ui(workspace, "!!document.querySelector('#text') && !Object.values(localStorage).includes('Unsent desktop draft')",
                    "drafts isolated from the existing-server profile");
                await Ui(workspace, "state.convsReady && state.convs.length===1 && '#c='+state.convs[0].root===" + firstConversation +
                    " && state.convs[0].members.length===3 && state.convs[0].count===6",
                    "the existing server lists one conversation with three sessions and six records");
                await workspace.ExecuteScriptAsync("location.hash=" + fragment);
                await Ui(workspace, "composerRouteReady() && location.hash===" + fragment +
                    " && ['desktop-ui-test','claude의 답','codex의 답','antigravity의 답'].every(t=>document.querySelector('#scroll').innerText.includes(t))",
                    "all recorded turns open in the attached workspace");
                await CheckUpload("existing server");
                await CheckAstra("$8.00", "existing server");
                await CheckChromePairing("existing server");
                await workspace.ExecuteScriptAsync("document.querySelector('#text').value='Attached draft';document.querySelector('#text').dispatchEvent(new Event('input'))");
                await Ui(workspace, "localStorage.getItem(draftKey())==='Attached draft'", "attached profile keeps its own draft");
                await workspace.ExecuteScriptAsync("document.querySelector('#workHistoryLink').click()");
                await Ui(workspace, "location.pathname==='/versions' && location.hash===" + fragment +
                    " && document.readyState==='complete' && document.body.innerText.length>50", "open work history for the selected conversation");
                await Ui(panel, "!el('backBtn').disabled", "back available from history");
                await panel.ExecuteScriptAsync("el('backBtn').click()");
                await Ui(workspace, "composerRouteReady() && location.hash===" + fragment +
                    " && document.querySelector('#text').value==='Attached draft'", "back restores the conversation and draft");
                await Ui(panel, "!el('forwardBtn').disabled", "forward available after going back");
                await panel.ExecuteScriptAsync("el('forwardBtn').click()");
                await Ui(workspace, "location.pathname==='/versions' && location.hash===" + fragment, "forward reopens the same history");
                var oldView = workspace;
                LostView(oldView);
                Expect(workspace == null && expanded && Connected, "handle a lost WebView2 browser without stopping the server");
                using (var prefsLock = File.Open(Runtime.Prefs, FileMode.Open, FileAccess.Read, FileShare.Read)) {
                    await panel.ExecuteScriptAsync("el('resume').click()");
                    await WaitFor(() => Task.FromResult(expanded && !pending && workspace != null && workspace != oldView &&
                        message.Contains("Could not save connection settings")), "report an unavailable settings file separately");
                    await Ui(workspace, "!!document.querySelector('#text')", "the workspace stays available without saving preferences");
                }
                await panel.ExecuteScriptAsync("el('resume').click()");
                await WaitFor(() => Task.FromResult(!expanded && workspace != null && workspace.Visible),
                    "return to the reopened browser");
                await Ui(workspace, "composerRouteReady() && location.hash===" + fragment +
                    " && document.querySelector('#text').value==='Attached draft'", "reopening restores the attached server draft");
                LostView(oldView);
                await Ui(workspace, "!!document.querySelector('#text')", "an old failure event cannot close the new workspace");
                Expect(status.pid == connectedPid, "reopening a browser retains the original server PID");
                await Disconnect(false);
                Expect(await Runtime.Probe(owner, false) != null, "disconnect leaves existing server alive");
                await CheckRemote(fragment, owner);
                var testOwner = Runtime.Owner();
                Expect(testOwner != null && testOwner.port == port && !testOwner.detached &&
                    testOwner.serverPid == (await Runtime.Probe(owner, false)).pid, "test supervisor owns this exact worker");
                using (var supervisor = System.Diagnostics.Process.GetProcessById(testOwner.pid)) {
                    Expect(string.Equals(supervisor.MainModule.FileName, Runtime.Node, StringComparison.OrdinalIgnoreCase),
                        "only the test build supervisor can be interrupted");
                    supervisor.Kill();
                    await WaitFor(() => Task.FromResult(Runtime.Owner()?.detached == true), "worker reports parent loss");
                }
                await Connect(owner);
                Expect(Connected && status.detached && status.pid == testOwner.serverPid, "reconnect to surviving worker without a duplicate");
                await Ui(panel, "el('statusText').innerText.includes('Recovery paused')", "missing recovery warning");
                await Disconnect(false);
                Expect(!Connected && Runtime.Owner() == null, "explicit idle stop of surviving worker");
                Report("PASS complete");
            }
            catch (Exception ex)
            {
                Report("FAILED " + ex + " " + message);
                if (workspace != null) {
                    Report("Page: " + await workspace.ExecuteScriptAsync("document.body.innerText.slice(-600)"));
                }
                Environment.ExitCode = 1;
            }
            finally { closing = true; Close(); }
        }
    }
}
