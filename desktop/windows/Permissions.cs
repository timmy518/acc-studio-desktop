using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Kind = Microsoft.Web.WebView2.Core.CoreWebView2PermissionKind;
using State = Microsoft.Web.WebView2.Core.CoreWebView2PermissionState;

namespace AccStudio
{
    internal sealed partial class DesktopWindow
    {
        // Only the separate, embedded settings document may answer a request.
        // Page content cannot provide the target origin or a native API name.
        static readonly Dictionary<string, Kind> SiteKinds = new Dictionary<string, Kind> {
            { "notifications", Kind.Notifications }, { "microphone", Kind.Microphone },
            { "clipboard", Kind.ClipboardRead }
        };
        Dictionary<string, string> permissions;
        CoreWebView2PermissionRequestedEventArgs question;
        CoreWebView2Deferral permissionWait;
        string asking;
        int permissionSequence, permissionRead;

        static void Decline(CoreWebView2PermissionRequestedEventArgs e)
        {
            e.SavesInProfile = false;
            e.State = State.Deny;
        }

        void OnPermission(WebView2 view, Uri address, CoreWebView2PermissionRequestedEventArgs e)
        {
            if (view != workspace || closing || !Runtime.SameOrigin(address, e.Uri) ||
                !Runtime.SameOrigin(address, view.CoreWebView2.Source)) { Decline(e); return; }
            string key = null;
            foreach (var pair in SiteKinds) if (pair.Value == e.PermissionKind) key = pair.Key;
            if (key == null) { Decline(e); return; }
            // Never make a hidden window prompt, or let a second request
            // replace a decision the user has not yet made.
            if (pending || expanded || !view.Visible || question != null) { Decline(e); return; }
            permissionWait = e.GetDeferral();
            question = e;
            asking = key;
            int number = ++permissionSequence;
            BeginInvoke((Action)(() => {
                if (question != e || number != permissionSequence) return;
                if (closing || view != workspace || !Visible) { FinishPermission("later"); return; }
                Expand(true);
            }));
        }

        void FinishPermission(string action)
        {
            var e = question;
            if (e == null) return;
            var wait = permissionWait;
            permissionWait = null;
            question = null;
            asking = null;
            try
            {
                if (action == "allow" || action == "deny") {
                    e.SavesInProfile = true;
                    e.State = action == "allow" ? State.Allow : State.Deny;
                } else Decline(e);
            }
            catch (System.Runtime.InteropServices.COMException) { /* The requester may have closed. */ }
            finally {
                try { wait.Complete(); }
                catch (System.Runtime.InteropServices.COMException) { }
            }
        }

        async Task ReadPermissions()
        {
            var view = workspace;
            if (view?.CoreWebView2 == null || !Connected || closing || asking != null) return;
            int seq = ++permissionRead;
            var origin = choice.Address;
            var result = new Dictionary<string, string>();
            try
            {
                foreach (var key in SiteKinds.Keys) result[key] = "Default";
                var list = await view.CoreWebView2.Profile.GetNonDefaultPermissionSettingsAsync();
                foreach (var setting in list) {
                    if (!Runtime.SameOrigin(origin, setting.PermissionOrigin)) continue;
                    foreach (var pair in SiteKinds) if (pair.Value == setting.PermissionKind)
                        result[pair.Key] = setting.PermissionState.ToString();
                }
            }
            catch (Exception) { result = null; }
            if (view != workspace || closing || seq != permissionRead || !expanded) return;
            permissions = result;
            PaintPanel();
        }

        async Task ResetPermission(string key)
        {
            if (!expanded || !Connected || workspace?.CoreWebView2 == null || key == null ||
                !SiteKinds.TryGetValue(key, out Kind kind) || asking != null) return;
            pending = true;
            message = "";
            PaintPanel();
            try {
                await workspace.CoreWebView2.Profile.SetPermissionStateAsync(kind,
                    choice.Address.GetLeftPart(UriPartial.Authority), State.Default);
                await ReadPermissions();
            }
            catch (Exception) { message = T("권한을 초기화하지 못했습니다. WebView2를 업데이트한 뒤 다시 시도하세요."); }
            finally { pending = false; PaintPanel(); }
        }
    }
}
