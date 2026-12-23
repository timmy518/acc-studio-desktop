# ACC Studio Desktop for Windows

**English** | [한국어](../ko/desktop.md)

## Install on Windows

Sign in to GitHub and open the latest [desktop build](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml?query=branch%3Amain) with a successful **Windows desktop** job. Check the version and file names under **Artifacts**. If a download expires, use a more recent build or follow the developer steps below to build it locally. These packages leave the web edition in place.

Use Windows 10 or 11 x64 with .NET Framework 4.8 or later. Install the CLIs for the models you use and sign in to the corresponding subscriptions on the PC running the server.

1. Run the **single file** ending in `-Setup.exe`. If the app is already running, finish your work and choose **Quit** in the system tray first.
2. Choose **Install** to verify the files. If the [Microsoft Edge WebView2 Runtime](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution) is missing, setup runs its offline installer. It skips this step if the runtime is already present. Next it installs ACC Studio for this Windows account.

<p align="center">
  <img src="../images/en/dark/desktop-setup.png" alt="Check Windows components before installing" width="594">
</p>

3. Choose **Open app**. A fresh installation opens the connection screen. After an upgrade, the app reconnects automatically if you saved that preference. For future launches use **ACC Studio Desktop** in the Start menu or on the desktop. You can put the installer away.

<p align="center">
  <img src="../images/en/dark/desktop-setup-ready.png" alt="Open the app after installing" width="594">
</p>

### Other packages and updates

**Check which server you use.** Standalone uses the bundled server. Finish your work, quit from the tray and update the app. When connected to an existing or remote server, that server calculates usage. [Apply the update or restart](operations.md#apply-live) on the server PC, then choose **⟳ Refresh** in the app. A web window on the same server shows the same estimates.

These two formats require WebView2 on the PC. Skip them if you used the setup program.

- Open the **MSI** to install under `%LOCALAPPDATA%\Programs\ACC Studio Desktop` for this Windows account. Open **ACC Studio Desktop** from the Start menu or desktop shortcut.
- To **reinstall**, choose **Quit** in the tray first. Starting with 0.1.11, you can use the setup EXE and MSI from the same build in either order. Keep the original MSI filename because Windows records it during the first installation. If switching installers on an older build gave you error 1603, update with the latest setup EXE.
- Extract the entire **ZIP** into a folder you choose and run `ACC Studio.exe`. Keep the DLLs and the `server` folder beside it. Conversation history lives outside this folder.
- Before **updating**, finish active work and choose **Quit** from the tray. Run the new setup file or MSI, or extract the new ZIP into a fresh folder. To uninstall the installed version, use Installed apps in Windows Settings. Both methods leave user data in place.

Compare PowerShell’s `Get-FileHash` output with `SHA256SUMS.txt` to check for corruption. This build is unsigned.

## First launch

| Mode | Where tasks run | Which history you see |
|---|---|---|
| Standalone | The bundled server on this PC | A separate workspace for your Windows account |
| Existing local server | A server already running on this PC | Your existing web conversations and projects |
| Remote server | A server on another computer | Conversations and projects on that server |

**Standalone** is selected on a fresh install. Upgrades keep your saved connection. Select **Reconnect on startup** to use your choice the next time you open the app. Starting the app at Windows sign-in is a separate setting. To switch modes, open **Desktop settings** and choose **Disconnect**. In standalone mode, finish your tasks and choose **Stop dedicated server**.

### Continue with an existing web server

<p align="center">
  <img src="../images/en/dark/desktop-connect.png" alt="Connect to an existing local server" width="100%">
</p>

1. Run the app on the server PC and choose **Existing local server**. For `http://127.0.0.1:47862`, enter 47862. For a custom port, enter the number in your existing browser address.
2. Click **Connect**. The app shares the server’s projects, conversations, models, settings and work history. It leaves that server in place and running. In **Desktop settings**, **Server version** identifies the server you are using. **Bundled server** at the bottom identifies the dedicated server installed with the app. If the versions differ, the connected server determines which features are available.
3. Select **Reconnect on startup** to remember the connection type and port for your Windows account. Disconnect to return to the connection screen on the next launch.

Drafts, unsent attachments and device notification preferences stay in the original browser. Desktop separates WebView2 profiles by connection type and port. The server’s existing access policy and [remote access](remote-access.md) settings still apply.

### Standalone

<p align="center">
  <img src="../images/en/dark/desktop-start.png" alt="Start in standalone mode" width="100%">
</p>

Choose **Standalone** and click **Start server**. The app creates the data folders and default project and starts the bundled server. No separate web installation is required. If the default port 47863 is in use, choose an available port. A new profile starts in the language of the desktop window. After connecting, change the chat language in the server settings as on the web. Enable **Allow local network access** only on a trusted network.

**Show CLI sessions from this Windows account** starts off. Turn it on to discover Claude, Codex and Antigravity sessions using the same rules as the web edition. **Anyone with access to this server can see those sessions.** To change it, stop the dedicated server, select your preference and start it again. Turning it off preserves the original CLI files and conversations you have had through the dedicated server.

<p align="center">
  <img src="../images/en/dark/desktop-account.png" alt="Notice about showing CLI sessions on a dedicated server" width="100%">
</p>

Switching the desktop language keeps the ports and checkbox choices on screen. If a connection fails, correct the port and try again. Changing the language alone cannot save the failed port or connection type, or turn automatic reconnection back on.

The build includes Node.js 24, jj, Dolt and node-pty for Windows. The dedicated server can open a terminal in the side pane without extra setup. Connections to existing servers use their terminal providers. Browser tabs require Chrome or Chromium. WebView2 hosts the app window separately from the browser in the side pane.

### File attachments

Desktop 0.3.6 adds [attachments without size or count limits](features.md#27-attachments) in standalone mode. When using an existing or remote server, update the server on its host PC to 1.9.6 or later, then click **⟳ Refresh** in the desktop window. Files are stored on the connected server.

**[AI accounts](settings.md#ai-accounts)** lets you add Claude and Codex logins and choose one for each conversation. For Antigravity, choose **Save current account** to give a login a name, then **Sign in with another account** to switch. Each execution PC uses one active account at a time. Google sign-in is required when switching. Standalone mode uses the bundled server. When connected to an existing server, the server version and execution PC determine which accounts are available. Update that server to 1.11.1 or later for the saved Antigravity account list.

### Usage dates and connection status

Open **Tools ▾ → Usage** to see subscription limits, the comparison table and estimated API costs for the past week. Click **Date range ↓** to reach the calendar below, choose both dates and click **Apply**. The connected server calculates the [selected period](features.md#102-usage-panel). Standalone uses server 1.10.0 bundled with Desktop 0.4.0. For an existing local or remote server, update that server on its host PC. Server 1.9.5 also [keeps usage for Codex helper threads](operations.md#usage-retention). Switching servers leaves each history on its own server.

The desktop app now recognizes local server versions with build metadata such as `+local.2`. This fixes an incorrect “Reconnecting…” status while the server is reachable.

### Use the Chrome extension

Desktop 0.5.3 includes server 1.11.3 and **ACC Studio for Chrome 1.1.0**. Load `%LOCALAPPDATA%\Programs\ACC Studio Desktop\chrome-extension` for an installed copy or the `chrome-extension` folder beside `ACC Studio.exe` for a ZIP. Reload the extension at `chrome://extensions` after updating. Update any existing server you use as well. Enable **Allow driving the browser from other devices** on the server PC to generate a code from a remote Desktop window. Choose the tab and Safe permissions in Chrome on the server PC. [Connection steps](side-pane.md#connect-a-chrome-tab) For a NAS, select a [worker with Chrome pairing enabled](nas-central.md).

Install the CLIs you want on the **server PC** and sign in using your subscriptions. Choose **＋ New conversation**, select a model and send your first message. See [setup](../../README.md) and [lead mode](lead-mode.md).

### Remote server

To use a home PC from a laptop, leave the home server running and set up [remote access](remote-access.md) first. Only the server PC needs the model CLIs and subscription logins. Requests sent from the laptop use files and tools on the server PC. The same restrictions on remote users apply as in the web edition.

<p align="center">
  <img src="../images/en/dark/desktop-remote.png" alt="Remote server selected with an HTTPS address" width="100%">
</p>

1. Choose **Remote server**. Enter an address such as `https://studio.example.org:8443` or paste a sign-in URL (`/login`) or chat link (`/#c=…`) from your browser. A chat link opens that conversation after sign-in. Addresses with credentials, query strings or other paths are rejected.
2. Click **Connect** and check the server address in the toolbar before entering your password on the server’s sign-in page. If you are already signed in through the app, it opens your chat. If the sign-in link shows `404 not found` when you reconnect, update the remote server to 1.9.4 or later.

When you return to the same chat after sign-in, the app checks the server response again before showing the connected status. If the toolbar still asks you to sign in while your chat is open, update Desktop to 0.3.4 or later.

<p align="center">
  <img src="../images/en/dark/desktop-remote-bar.png" alt="Check the remote server address in the toolbar before signing in" width="100%">
</p>

3. After signing in, open **Desktop settings** to check the address and connection status. Select **Reconnect on startup** before connecting to return automatically next time. A new address is saved only after a successful sign-in. Desktop connection settings never store your password.

<p align="center">
  <img src="../images/en/dark/desktop-remote-connected.png" alt="Remote server address and connection status after sign-in" width="100%">
</p>

After a successful sign-in, the connection settings store only the server address and port from the link. Switching modes preserves the two local port choices separately. Each server address and port has its own login cookies, last conversation, drafts and permissions. **Disconnect** and **Quit** keep remote jobs running and leave you signed in. On a shared PC, choose **Sign out** in the chat window first. Signing out of a regular browser may leave the app signed in.

If the connection fails, check the HTTPS address, certificate and ACC Studio sign-in page in a browser on the same PC. The app rejects servers that grant local access to remote visitors without a password or redirect the initial checks elsewhere. A NAS reverse proxy must serve ACC Studio at the root of its own host and port.

### Window and tray

<p align="center">
  <img src="../images/en/dark/desktop-bar.png" alt="Desktop toolbar" width="100%">
</p>

The toolbar provides history navigation and opens the current page in your default browser. **Desktop settings** keeps the workspace open behind it. Launching the app again brings the same window forward.

<p align="center">
  <img src="../images/en/dark/desktop-connected.png" alt="Connection and quit controls" width="100%">
</p>

Closing a connected window hides it in the notification area. Double-click the tray icon to return. **Quit** disconnects from an existing server or asks before stopping a dedicated server. Stopping the dedicated server closes open shells and browser tabs. A busy server can refuse shutdown.

Dedicated data lives under `%LOCALAPPDATA%\ACC Studio Desktop\data`. Avoid overwriting a live database. Start with `ACC Studio.exe --setup` to change a remembered connection. Use `ACC Studio.exe --connect=47862` to select an existing server port.

### If the workspace does not open

If the server address and version appear but the workspace does not open, check WebView2 and write access to the data folder. After fixing the problem, choose **Reopen workspace**. Leave the server running and avoid resending your message. The same button is available if the WebView2 window closes unexpectedly. If only the connection settings could not be saved, choose **Back to workspace** to continue.

<p align="center">
  <img src="../images/en/dark/desktop-retry.png" alt="Reopen the workspace while keeping the server connected" width="100%">
</p>

### Notifications, microphone and clipboard permissions

When a feature such as task notifications or voice input asks for permission, review the server address and what it will use. **Allow** and **Block** save your choice in the desktop profile for this connection type and port. **Not now** declines only the current request.

<p align="center">
  <img src="../images/en/dark/desktop-consent.png" alt="The notification request shows the server and offers Allow, Block and Not now" width="100%">
</p>

Open **Desktop settings** and expand **Permissions for this server**. Choose **Reset** for notifications, microphone or clipboard reads to be asked again when that permission is requested. Other ports and your regular browser keep their settings. To request notifications again, turn chat notifications off and back on.

<p align="center">
  <img src="../images/en/dark/desktop-permissions.png" alt="Reset individual permissions for the current server" width="100%">
</p>

Notifications may show part of a reply. Also check the Windows settings for notifications and microphone access. Voice recognition depends on your device and speech service.

## Alternate NAS addresses and emergency standalone mode

Desktop 0.4.0 supports multiple HTTPS addresses for a [central NAS server running 1.10.0](nas-central.md). An existing server with a single remote address still works. Complete the separate NAS installation and activation first.

1. Under **Remote server**, enter a working primary address. Open **Additional NAS addresses and recent messages**. Add the Tailscale and existing HTTPS addresses for the same server in order. Each requires a trusted certificate.
2. Select **Test addresses**. The first connection checks the primary server ID. Different IDs, read-only servers and redirects are ineligible for switching. Probes send no credentials. You may need to sign in when first visiting each address.
3. Choose automatic switching and recent history independently. The app pauses switching if navigation might lose work. Save the draft and finish any recording or attachment upload before reconnecting.

<p align="center">
  <img src="../images/en/dark/desktop-nas.png" alt="Checking three addresses for one NAS" width="100%">
</p>

When the server is unavailable, open **Desktop settings** to reconnect or read recent messages. Excerpts cover up to 60 recent entries from the chat pages and updates received, within 512 KiB per server. Long messages are shortened and recent work may be missing. The current Windows account protects the excerpt. Attachments and sign-in cookies are excluded, but sensitive text in a message can remain. On a shared PC, turn the option off and delete saved excerpts.

<p align="center">
  <img src="../images/en/dark/desktop-nas-recovery.png" alt="Recovery choices during an outage" width="100%">
</p>

**Emergency standalone mode** uses this PC's bundled server. Running models requires local CLIs and sign-ins. Your original connection preferences are preserved. Emergency history is separate from central history. After recovery, check results on the original server and bring back the information you need. Use a [separate snapshot](nas-central.md) for full NAS recovery.

If a PC server installed on a NAS stops responding under **Existing local server**, you can also open **Emergency standalone mode**. It leaves the original port free for the PC server. Save any unfinished work first. A confirmation appears if switching could lose your input.

<p align="center">
  <img src="../images/en/dark/desktop-existing-outage.png" alt="Settings when an existing local server is unavailable" width="100%">
</p>

<p align="center">
  <img src="../images/en/dark/desktop-emergency.png" alt="Emergency mode preserves the original connection preferences" width="100%">
</p>

## Dedicated server

Both the web server and the dedicated desktop server run `bin/server.js`. The desktop version is in `desktop/release.json` and the bundled server version is in `package.json`. The server handles lead mode, model discovery, work history, the file, terminal and browser panes, and backups. Features added to the web edition are available when you bundle the same server version.

The dedicated server keeps its projects, history, uploads, settings and access credentials in a per-user data directory. It discards the parent job ID, other servers’ access settings and data paths, and API keys that could trigger usage charges. The CLIs use the subscription logins of the Windows user. Showing CLI sessions leaves web projects, conversation links and settings separate. Use the existing server to continue working with your web history.

By default, only this PC can connect. If you enable access on the local network, other devices use the web edition’s [sign-in controls](remote-access.md). Avoid exposing the port directly to the internet.

## Startup and shutdown

Reconnecting with the same mode and port reopens the last selected conversation. The dedicated server remembers a separate selection for each CLI session visibility setting. The app stores only the conversation identifier for navigation. Text drafts stay in the corresponding web profile. The app never sends to an unavailable or deleted conversation automatically. You may have to pick unsent attachments again after quitting.

A lock prevents two dedicated servers from running on the same data directory. The web server’s restart checks apply while work is in progress. The supervisor restarts an unexpectedly terminated server and stops retrying after repeated startup failures. A restart does not guarantee that interrupted CLI processes can resume.

**Recovery paused** means the dedicated server is still running after the supervisor exited. You can wait for the current response. When work finishes, open **Desktop settings**, choose **Stop dedicated server**, then start it again to restore automatic recovery. The server refuses a stop request while work is active.

<p align="center">
  <img src="../images/en/dark/desktop-recovery.png" alt="Dedicated server after the supervisor exits" width="100%">
</p>

## Checks for developers

The Windows app and installer build live on `main` in [acc-studio-desktop](https://github.com/timmy518/acc-studio-desktop). This repository includes the sources needed to build the bundled server. It shares history with the [web edition](https://github.com/timmy518/acc-studio). New commits in either repository do not sync automatically.

On Windows x64, install Node.js 24 or later and Git, then run these commands.

```sh
git clone https://github.com/timmy518/acc-studio-desktop.git
cd acc-studio-desktop
npm ci
npm run desktop:package
npm run desktop:verify
```

When a push to `main` passes the initial checks, the **Windows desktop** job builds and tests the installer. Earlier `desktop-version` build logs remain in the web repository.

The build adjusts the JavaScript cleanup in the bundled node-pty 1.1.0. After a shell exits normally and the last output arrives, the input pipe and output worker are released. The native files are unchanged. The desktop test runs a short command and checks that the bundled Node process exits on its own. It also interrupts an idle test server and checks that its replacement reads the conversation history.

- `npm run desktop:build` creates `desktop/out/ACC Studio/ACC Studio.exe`. `npm run desktop:package` adds the single setup EXE, MSI, ZIP and `SHA256SUMS.txt` under `desktop/out`. Each build replaces this generated directory, so copy the app folder elsewhere before using it. Move older output aside if it has no build marker.
- `npm run desktop:verify` calls the installer with `--verify` to check both embedded payloads. It then extracts the MSI and ZIP into separate temporary directories and checks the file lists and hashes without registering the app on Windows.
- `npm run desktop:test` builds separately under `desktop/test-out` and checks requests and responses in a real Windows window with simulated CLIs. The remote test uses OpenSSL from Git for Windows or PATH to create a temporary certificate. Two local HTTPS ports exercise sign-in, reconnection and isolation of drafts and permissions. The test leaves the Windows certificate store unchanged.
- On a temporary GitHub-hosted Windows runner, the build also calls the installation operation in the setup EXE. It reinstalls the same build using the MSI after the EXE and the EXE after the MSI, checking installed files and shortcuts. It verifies that the connection screen opens and a test file in the user profile survives reinstallation and removal. It then upgrades a small fixture representing an older installation, checks that obsolete files disappear, the server is replaced and shortcuts and user data survive, attempts a downgrade and verifies removal after the upgrade. Use `desktop:verify` on a personal PC.

Run `node --test tests/desktop/desktop-test.js` to check duplicate launches, restart refusal during a job, idle restarts, retained history and shutdown with a temporary profile and fake CLIs. Keep test profiles separate from real conversations.
