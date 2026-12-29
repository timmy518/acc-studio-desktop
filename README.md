# ACC Studio Desktop — Agent Chat & Code

[![CI](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml/badge.svg)](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml)

**Agent Chat & Code Studio Desktop (ACC Studio Desktop)** brings Claude Code, Codex and Antigravity into one Windows app and keeps a work history for each conversation. This repository builds the app and bundled server from `main`. The [web edition](https://github.com/timmy518/acc-studio) has its own repository.

**English** | [한국어](README.ko.md)

**Windows desktop 0.6.2** · Download the single `-Setup.exe` file from a successful [desktop build](https://github.com/timmy518/acc-studio-desktop/actions/workflows/ci.yml?query=branch%3Amain). It installs WebView2 if needed. [Choose a connection](docs/en/desktop.md). **Standalone** starts the bundled server. **Existing local server** continues your web session on this PC. **Remote server** signs in to another computer over HTTPS. Only the server PC needs the model CLIs and subscription logins. When reconnecting, the app verifies your session and restores the open chat and its saved draft. Choose **Quit** in the tray before running an installer yourself.

**Standalone starts with bundled server 1.10.0 and receives stable web releases automatically.** Install Desktop 0.6.0 or later once, then manage automatic web updates in [Desktop settings → Updates](docs/en/desktop.md#web-and-windows-app-updates). Compatible features apply while you work. Other changes take effect on the next start. A separate notice lets you choose when to install the Windows app. Starting with 0.6.2, when the standalone server reports a rollback after a live update, the app also restores the last successful boot selection.

<p align="center">
  <img src="docs/images/en/dark/chat-overview.png" alt="The whole chat window: the accent-coloured top bar, conversation list on the left, conversation in the middle, the two-line composer at the bottom, usage panel on the right" width="100%">
</p>

> All screenshots were taken on a demo server driven by a fake CLI (a made-up project, computer name `DEMO-PC`). The English docs show the English interface and the Korean docs the Korean one. The window has a single theme in the style of a terminal (dark backgrounds, a lime-green accent, a monospaced font), so the screenshots have a single look. The list of screenshots is in [docs/images/en/catalog.md](docs/images/en/catalog.md) (Korean interface: [docs/images/ko/catalog.md](docs/images/ko/catalog.md)).

> **Check this before opening it to other devices.** With the **Bypass** permission the model runs commands without asking, and under **Auto** so do the commands each program's own review lets through. If you start the server with `--lan` or `--proxy` and open it to other devices, any signed-in device can send requests to this PC and so have commands run on this PC (it can also press the approval cards of the **Safe** permission). `npm run start:pc` always starts with `--lan --proxy`. In the default method (password file), the first time the server starts without a password file it makes a random 12-character password and writes it to `<program folder>\access\password.txt` (if the `LIVE_VIEW_TOKEN` environment variable is set, that value is used instead). So there is no state in which the server is open to other devices without a password, but anyone who can read that file knows the password, and whatever you put on the file's first line becomes the password as is. Before opening it up, check the password in a window on this PC under **Tools ▾** → **Access**. Turn on `--proxy` only when a reverse proxy or tunnel sits in front. Turned on without a proxy, it lets a device fake its address and get around the failed-login lockout; left off while a proxy runs on the same PC, outside requests look like requests from this PC and pass without signing in. Details are in [Login, remote access, secret vault](docs/en/security.md).

**[AI accounts](docs/en/settings.md#ai-accounts)** · Open **Tools ▾ → AI accounts** or **⚙ Settings → AI accounts** on the PC. Add Claude and Codex accounts and choose one per chat. For Antigravity, use **Save current account** to remember each name and **Sign in with another account** to switch. One Google login applies to all Antigravity chats for that Windows user at a time.

## Contents

1. [What the program does](#what-the-program-does)
2. [The author's setup](#the-authors-setup)
3. [Quick start](#quick-start)
4. [Documentation guide](#documentation-guide)
5. [Screens at a glance](#screens-at-a-glance)
6. [Things to know](#things-to-know)
7. [Repository layout](#repository-layout)
8. [Updating the docs and screenshots](#updating-the-docs-and-screenshots)
9. [Changelog and contributing](#changelog-and-contributing)
10. [Contributors](#contributors)
11. [License](#license)

## What the program does

A single Node server starts the CLIs installed on this PC (`claude`, `codex`, `agy`) as processes and streams their output to the browser in real time. It never calls a model API directly, so it uses the subscription each CLI is logged in with ([How it works](docs/en/how-it-works.md)).

- **Three CLIs in one window.** On the composer's first line you pick the **Claude**, **GPT (Codex)** or **Antigravity** tab, on the second line the model and effort (and **↯ Ultracode** for Claude), and send. **Multiple models** sends the same text to several models at once, each with its own **■ model · effort ▾** button. You can switch models and continue within one conversation, and CLI sessions used outside this window also appear in the same list when they go through the hooks. The window opens in a browser on this PC and in a phone browser. → [Features](docs/en/features.md), [Screens](docs/en/screens.md)
- **Codex model selection.** The picker reads models and supported efforts from the CLI that ACC Studio runs. When GPT-6.3-Astra is available, select `persistent` for long-running work. Automatic permission reviews appear on the corresponding turn card.
- **Recover a Codex conversation.** If the local `app-server` confirms that a session is missing, for example after an ephemeral run, ACC Studio starts a new session with the history saved in the same conversation. [Recovery conditions](docs/en/operations.md#troubleshooting-table)
- **Watch progress, approve commands through cards.** While a turn runs, its thinking, search, read, command and edit steps stream into the card one line at a time. When Claude uses a subagent, that agent is one row with its status, time, tool uses and tokens that unfolds on a click, and the usage panel counts the subagents' tokens apart. With the **Safe** permission, an approval card appears when the model wants to run a command, and you press **Allow**, **Keep allowing this tool for this task** or **Decline**. If you do not answer within 10 minutes, the request is declined. There are five permissions: Safe, Auto, Bypass, Read-only and Plan only. A finished turn is marked done, grey **■ Stopped** or red **✕ Failed**, stays right under its request, and looks the same after a reload. → [Permissions and approval cards](docs/en/permissions.md), [How finished turns are marked](docs/en/features.md#57-finished-turns-done-stopped-failed)
- **Follow long turns to the end.** Both **Steps** in chat and [Work history](docs/en/version-control.md) keep going past 500 steps. Pick a range of 100 steps or press **Last** to jump to the end.
- **Attach files without a size or count limit.** Choose **＋**, paste or drop files into the composer. Click **✕** beside a [file’s progress](docs/en/features.md#27-attachments) to cancel just that file. Send once all uploads finish.
- **Check subscription limits and token usage.** Open **Tools ▾ → Usage** to see five-hour and weekly usage and reset times first. Below them, compare today, the last seven days and all time, and check the estimated API cost for the past week. Click **Date range ↓** to jump to the presets or enter both dates and click **Apply**. Both dates count in Korea time. Use the same date twice to check one day. The server keeps token usage by model indefinitely. Choose **All time** to see it from the first recorded day. See [daily and model usage](docs/en/features.md#102-usage-panel) for models including `gpt-6.3-astra`, and [how costs are estimated](docs/en/operations.md#cost-estimates-in-the-usage-tab).
  - **By model** shows separate estimates for the main Opus 5.6 conversation and its subagents. A Claude record with zero tokens, zero API time and no side calls only sets the balance for the next turn. For Gemini Orchestrator, the selected planner’s rate applies to the combined planning and execution tokens.
- **See how full the context is.** A percent button under the input box shows the context usage of the model's session in the selected conversation; click it for a row each for Claude, Codex and Antigravity with **23% used (46k of 200k tokens)** and a bar. The tick on the bar is **New session threshold** in ⚙; past it, the next turn starts in a new session with a tailored context pack. Claude's window is read with `claude -p /context` (no model call), Codex uses the same values as the Codex app, and Antigravity's is an estimate. → [Context usage](docs/en/features.md#111-context-usage)
- **Open files, terminals and a browser in the side pane.** Click a file link in an answer or a file under **Changed files** and it opens as a tab in the side pane on the right of the conversation. Switch between the text with line numbers and highlighting, a Markdown preview, pictures and the turn's change (removed and added lines). It opens only files in the conversation's working folders and registered project folders, never the password or state folder, and secret files such as `.env` only after a confirmation on this PC. **New terminal** in the same pane opens a shell in the conversation's folder, and the commands a model runs and the output of Codex's commands show there live. When a model asks for input such as a sign-in, you type it in that tab under **Input needed**. **New browser tab** runs this PC's Chrome without a window so you can view and click web pages; models open and read pages and hand things like signing in over to you with **Continue**. Other devices only watch terminals and the browser (⚙ can allow more). → [Side pane](docs/en/side-pane.md)
- **Connect a Chrome tab from a signed-in device.** Download the extension under [Side pane → Files ▾ → Connect a Chrome tab](docs/en/side-pane.md#connect-a-chrome-tab). Allow your ACC address once per Chrome profile. Then open a conversation and click the extension icon on the tab you want to share. For other devices, enable remote browser control on the server PC. In Chrome 116 or later, a popup opens under the icon. Closing it keeps the connection active. **ON** shows an active link, and a number counts pending reviews. Choose **Disconnect** to stop sharing.
- **[Connect and collaborate with Gemini Web](docs/en/side-pane.md#gemini-web)**. With PC version 1.10.0 and Chrome extension 1.5.2, connect once on the main PC and resume a separate Gemini chat for each ACC conversation. Turn on **Auto-approve questions from other devices and models** to send directly from all HTTPS sign-ins to the same server and from other AI models (`ask_gemini_web`) in the same conversation. Choose what context to share, review file actions and delegate to or compare answers from GPT, Claude and AGY.
- **A work record for every turn.** The request, the prompt actually sent to the model, the input and output of each tool call, the answer, and the before/after contents of files are kept together as one unit. On the **Work history** screen (`/versions`) you see the before/after diff of files and branch from the state before or after a past turn to work again. It runs separately from git and works without git. → [Work records](docs/en/version-control.md)
- **See who sent each request.** Direct input shows **User → Claude**. An assignment shows **AI assignment · Claude #1 → Codex**. Ask Claude to “tell the lead to keep the project public” and the lead receives your words under **Claude · User request relayed #13 → Codex**. See [messages and notes](docs/en/agent-tools.md#send_to_conversation).
- **Answer while work continues.** Each reply appears directly below the model’s question or [lead’s instruction](docs/en/lead-mode.md#following-and-stopping-work). New **Send** messages appear at the bottom of the card. When the next step starts, they move just above it. Expand **Steps** after the turn to review the exchanges and AI notes. Notices and [questions for you](docs/en/screens.md#notices-and-questions-for-you) appear above the composer. Tap an option or type an answer.
- **Put one model in charge.** Open **Options ▾ → Lead mode**. Assign several workers, even the same model with different roles and efforts, or let the lead choose a model and effort for each task. Both modes can use new models and reasoning levels as soon as the CLIs list them, without a Studio update. When you choose **Bypass** for an Antigravity (Gemini) lead, both Codex and Antigravity workers run Safe and Auto assignments without approval prompts. Read-only assignments stay read-only. [Using lead mode](docs/en/lead-mode.md)
- **Hand window chores to the model in plain words.** Say something like "change the default Codex model" and the model changes the window setting through the settings tool. You can also have it search past records or use per-model work branches. Depending on the permission, it happens right away, an approval card appears, or it is refused. → [What you can hand to agents](docs/en/agent-settings.md), [MCP servers](docs/en/mcp.md)
- **Group folders into projects and push finished turns automatically.** Several folders can be grouped into one project, chosen per conversation. Folders registered with the work record can commit changed files and push them to GitHub when a turn ends. By default each project tracks its own registered folders. The server keeps concurrent turns separate until they finish, including runs longer than 12 hours. When turns start or finish in the same millisecond, the server uses event order to tell which files belong to each turn. Auto-push is turned on per project in the registered list on `/cluster`, and it pushes to a public repository only when that project allows it, after the public push check. → [Project registration and auto-push](docs/en/projects.md)
- **Review corrected work history.** An old link to a detached version still opens the original snapshot. A restored change list shows the Git commits used to verify it. → [Work history](docs/en/version-control.md)
- **Automatic backups and access from other devices.** Without any setup it backs up to a folder on this PC, and you can add a NAS or external disk as an **Extra location**. Other devices log in with a password. If you are already signed in, opening `/login` takes you back to the chat. There is also a cluster mode that attaches other PCs as workers. → [Automatic backup and restore](docs/en/backup.md), [Login, remote access, secret vault](docs/en/security.md), [Multi-device cluster](docs/en/cluster.md)
- **When running from source**, choose **Apply live** on the server PC to keep active turns, approvals and live connections. Choose **Apply UI only** to defer server changes. If the banner calls for a restart, finish work first and choose **Restart server**. Once applied, choose **⟳ Refresh** in each window to keep your draft. Web and Desktop windows connected to the same server use the same rates. [Scope and verification](docs/en/operations.md#apply-live)
- **Run conversations in parallel.** Choose 1–4 or **Unlimited** under **Settings → Concurrent runs** (default 3 per model). At capacity the window explains the wait and links to settings. It offers **Interrupt and run now** only for the same model in the same conversation or session. → [Concurrency settings](docs/en/settings.md)

## The author's setup

This is the setup the author uses every day. All measured values in the docs (backup time, size and so on) come from this setup. Details are in [docs/en/environment.md](docs/en/environment.md).

- **One PC is the center.** On a Windows 11 Pro PC, the server, Claude Code CLI, Codex CLI and Antigravity CLI all run. Every model turn runs on this PC.
- **The server is always on.** At Windows login a startup item launches an autostart loop, and the loop runs the server on port `47831` with `--lan --proxy` (the loop passes the port as a launch argument). When the server exits, the loop starts it again. The loop scripts are not in the repository ([Operations and troubleshooting](docs/en/operations.md#keeping-the-server-running)).
- **The NAS is an addition.** A Synology NAS shared folder is mapped to a drive letter on the PC and holds the running copy of the program, the conversation records, the materials library and an additional backup location. The NAS reverse proxy (HTTPS) forwards access from outside the home to the PC server.
- **No API keys.** The three CLIs use subscription logins only, and the autostart loop clears the API key environment variables before starting the server (the server also clears the API billing variables once more when it starts).

| What | Where |
|---|---|
| Running the server and the three CLIs | PC |
| Running copy of the program, conversation record `handoff.jsonl`, state files, access password file | NAS shared folder (mapped to a drive letter on the PC) |
| Work record DB (SQLite), branch stores (jj, Dolt), vault master key | PC local disk (`%LOCALAPPDATA%\agentchat-vcs-local`) |
| Materials library, NAS catalog | Docker folder on the NAS |
| Automatic backup | Default location on the PC + NAS **Extra location** |
| Access from outside | NAS reverse proxy (HTTPS) → PC server. Tailscale as a fallback |
| Hook settings | Registered by hand in each of the three CLIs' user settings files |

**A single PC with no NAS also works, and that is the default.** The repository's default run (`npm start`) keeps every record inside the program folder with no NAS. The author's setup adds a NAS on top of that. The differences between the two are tabulated in [environment.md](docs/en/environment.md#how-it-differs-from-a-single-pc-without-a-nas).

**Verified only in this setup.** The following has not been checked:

- The server has never been run on macOS or Linux. The code has Windows-only path lookups and features (CLI locations, **Open elsewhere**, and so on).
- There is no record of the screens being viewed in Safari or Firefox. The author uses a desktop browser and a phone browser, and has not checked each browser type separately.
- Hash-mode login is not used. Only the password-file mode is used daily.
- The path by which a running Antigravity turn receives a question from another model has not been tested with a real turn.
- The setup that attaches other devices as workers (`npm run worker`) is not used.

## Quick start

**Windows app users** can go straight to [installation and connection options](docs/en/desktop.md). Follow the steps below to run the server from source.

> **It has been checked on a single Windows 11 PC only.** The server has never been run on macOS or Linux, and the screens have not been checked in Safari or Firefox. The list of what has not been checked is in [The author's setup](#the-authors-setup).

The full steps and explanations are in [Installation and initial setup](docs/en/getting-started.md).

### 1. Requirements

- **Node.js 24 and npm.** The server uses the `node:sqlite` module built into Node. Check: `node --version`. On a version below 24, the server and the commands in `bin/` print the version they need and exit at once (`package.json` also states `>=24` under `engines`).
- **At least one model CLI.** Install it and log in with your subscription account.

| CLI | Check version | Check login status |
|---|---|---|
| Claude Code CLI (`claude`) | `claude --version` | `claude auth status` |
| Codex CLI (`codex`) | `codex --version` | `codex login status` |
| Antigravity CLI (`agy`) | `agy --version` | `agy usage` (shows account limits) |

- **Optional tools.** If `git`, `jj`, `dolt`, `gh`, `python` or `tailscale` is installed, it is found and used automatically. Chat works without them. When `jj` or `dolt` is missing, `npm ci` installs it into the program folder. The side pane's terminal needs `node-pty` (an optional install: `npm install node-pty`) or the Codex CLI, and its browser tabs need Chrome or Chromium.

### 2. Install

```bash
git clone https://github.com/timmy518/acc-studio-desktop.git
cd acc-studio-desktop
npm ci
```

`npm ci` installs three pure-JavaScript packages (`acorn`, `mysql2`, `pg`; no native compilation) and, at its end, downloads jj 0.48.0 and Dolt 2.8.0 from their official GitHub releases, checks their SHA-256 and puts them into the program folder's `tools\bin`. A tool already on the PC is not downloaded, a failed download still ends the install, and `npm run tools` tries again later. To skip it, set `AGENTCHAT_SKIP_TOOLS=1`. → [jj and Dolt installed together](docs/en/getting-started.md#jj-and-dolt-installed-together)

### 3. Register the hooks

The chat screen reads records only from the shared record (`handoff.jsonl`), and that record is written by hooks registered in each CLI. The server does not register hooks automatically, so **without the hooks, finished turns do not stay on the chat screen** (the card is visible while the turn runs, then disappears when it ends).

- Claude: in `%USERPROFILE%\.claude\settings.json`, register `hooks/handoff.js --agent claude` three times (`--event stop`, `start`, `prompt`).
- Codex: in `%USERPROFILE%\.codex\hooks.json`, register `hooks/handoff.js --agent codex` for the same three events.
- Antigravity: in `%USERPROFILE%\.gemini\config\hooks.json`, register `hooks/handoff-agy.js` with `session-start`, `pre-invocation` and `stop`.
- Register only the CLIs you use. Example settings and how to check them are in [Registering hooks](docs/en/getting-started.md#registering-hooks-shared-record).

### 4. Run

```bash
npm start
```

- Without a port, it uses **47862**. The default port is 47862 whichever way you run it. To change it, append a number as in `npm start -- 47831`, or use the `PORT` environment variable.
- Without arguments, it listens on `127.0.0.1` only. All records are created under `<program folder>\handoff\`.
- If a server is already running on the same port, the new server exits with code 3.
- At start it clears the API billing environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and so on) and, if it cleared any, prints their names to the console ([Billing caution](docs/en/operations.md#billing-cautions)).

### 5. Open it in a browser

Open `http://127.0.0.1:47862/`. A window opened on this PC does not ask for a password.

### 6. First conversation

1. Above the composer, choose the receiving model (**Claude**, **GPT (Codex)**, **Antigravity**).
2. Under **Permission**, choose **Safe · asks first**. This is recommended at first.
3. Check the working folder in the ⌂ field below the input box. At first it holds your home folder. If the field is hidden, press **Permission · folder ▾** to expand it.
4. Type your request and press **Send** or Enter. From this point on, the request counts against that CLI's subscription limits.
5. If an approval card appears, check the command and working folder and answer.
6. When it finishes, open the turn from **Tools ▾** → **Work history · changes per turn** (`/versions`).

To try it first without mixing with existing sessions, use `npm run lab`. It creates an example folder (a deliberately wrong `sum.js` and a `test.js`) ([Isolated trial](docs/en/getting-started.md#trying-the-isolated-trial-first)).

### What a first-time user must adjust

Details are in [getting-started.md](docs/en/getting-started.md#what-a-first-time-user-must-adjust).

- **Hook registration.** Step 3 above. Without it, finished turns do not stay on the chat screen, and the earlier conversation handed over when you switch models, the automatic titles and the summaries stay empty.
- **How each CLI is logged in.** The server clears environment variables only. If a CLI is logged in with an API key (`codex login --with-api-key` and so on) or a CLI's settings file supplies a key, it may bill the key instead of your subscription, so check each CLI's login status (`codex login status`, `/status` in Claude Code and so on, [Billing caution](docs/en/operations.md#billing-cautions)).

Change if needed:

- **Working folder on first open.** It is your home folder. To work in another folder, put it in ⚙ → **When the window first opens** → **Working folder**, or pass `AGENTS_DEFAULT_CWD` when starting the server. A value that points to a missing folder is skipped and the next one is used, so the first request is not refused because of the folder. The home folder itself is a place where the work record does not snapshot the whole folder, so setting a real working folder is recommended.
- **Pre-filling the project list (optional).** The project registry starts empty. If you put a `projects.local.json` in the program folder (a file git ignores; the format is in the header comment of `src/projects/local-seed.js`), its groups are added once on first start. It is not required.
- **Folders the work record covers.** `npm start` runs in "record registered folders only" mode. Only folders registered as projects, folders with a `work-context.json`, and folders directly under the project area (two desktop group folders set for the author's environment) are recorded ([Project registration](docs/en/projects.md)).
- **If you want to use API keys.** Start the server with `AGENTCHAT_ALLOW_API_KEYS=1` and the API billing environment variables are left in place.

### Four ways to run

| Command | Default address | Data location | When to use |
|---|---|---|---|
| `npm start` | `127.0.0.1:47862` | `<program folder>\handoff\` | Default. Using a single PC |
| `npm run start:pc` | `0.0.0.0:47862` (always `--lan --proxy`) | `%LOCALAPPDATA%\agentchat-vcs-local\` | Keeping data outside the program folder and attaching a NAS |
| `npm run lab` | `127.0.0.1:47862` (fixed) | `<program folder>\lab-data\` | Trying it for the first time |
| `npm run worker` | No server | `%LOCALAPPDATA%\agentchat-worker\` | Attaching this PC as a worker to a NAS coordinator |

`npm run start:pc` and `npm run lab` both use 47862, so to run them together give `start:pc` a different `PORT`. To connect from other devices, use `npm start -- 47862 --lan` on the same network. From outside, use the Tailscale app or Tailscale Funnel (point the tunnel on this PC at a tunnel port opened with `--tunnel-port=47864`), or a reverse proxy on another device such as a NAS (`--lan --proxy`). You download connection programs yourself from each service's official site ([Access from outside](docs/en/remote-access.md)).

## Documentation guide

The detailed docs are in [docs/en/](docs/en/README.md), and the Korean edition with the same content and structure is in [docs/ko/](docs/ko/README.md). If you are new, read the setup, installation, screens and features docs in that order.

| Group | What you want to know | Doc to read |
|---|---|---|
| Getting started | The setup the author actually uses, what lives where, what has not been verified | [environment.md](docs/en/environment.md) The author's actual setup |
| | Requirements, install, first run, hook registration, four ways to run, updating and removing | [getting-started.md](docs/en/getting-started.md) Installation and initial setup |
| | How one request becomes an answer and a record, where files are kept, URL list | [how-it-works.md](docs/en/how-it-works.md) How it works |
| Screens and features | What is where on each screen (screenshots) | [screens.md](docs/en/screens.md) Screens |
| | Every feature of the chat window and how to use it | [features.md](docs/en/features.md) Features and usage |
| | The panel on the right that opens files, terminals and a browser as tabs, what it can open, how models use the terminal and browser, the limits on other devices | [side-pane.md](docs/en/side-pane.md) Side pane |
| | What the four permissions do for each model, approval cards, security limits | [permissions.md](docs/en/permissions.md) Permissions and approval cards |
| Work records (version control) | What is recorded and when, how to read `/versions`, working again from a past point | [version-control.md](docs/en/version-control.md) Work records |
| | Folder-group projects, folders registered with the work record, conditions for GitHub auto-push | [projects.md](docs/en/projects.md) Project registration and auto-push |
| | Backup locations, what is included, retention rules, encryption, restoring by command | [backup.md](docs/en/backup.md) Automatic backup and restore |
| | Choose a lead, assign workers, track progress and stop work | [lead-mode.md](docs/en/lead-mode.md) Lead mode |
| Agents | Each tool a model calls: arguments, when it is provided, differences by permission | [agent-tools.md](docs/en/agent-tools.md) Internal tools models use |
| | The three MCP servers, how they attach to each turn, adding your own MCP server | [mcp.md](docs/en/mcp.md) MCP servers |
| | Asking in plain words to change settings, handle other conversations and models, find records | [agent-settings.md](docs/en/agent-settings.md) What you can hand to agents |
| Settings | Every setting changed on screen: defaults, allowed values, when it takes effect | [settings.md](docs/en/settings.md) Full settings list |
| | Run commands and arguments, every environment variable, locations of settings and state files | [settings-env.md](docs/en/settings-env.md) Environment variables, arguments, settings files |
| Operations and security | Routes for reaching the window from a phone or from outside: same network, Tailscale app, Funnel, NAS reverse proxy | [remote-access.md](docs/en/remote-access.md) Access from outside |
| | What counts as this PC, login and failure lockout, `--lan`, `--proxy` and `--tunnel-port`, secret vault, files never to commit | [security.md](docs/en/security.md) Login, remote access, secret vault |
| | Attaching other PCs as workers, NAS Docker setup, Git Smart HTTP and WebDAV | [cluster.md](docs/en/cluster.md) Multi-device cluster and NAS Docker |
| | Keeping the server running, **Apply live**, **Restart server**, billing caution, logs, troubleshooting, tests | [operations.md](docs/en/operations.md) Operations and troubleshooting |

## Screens at a glance

| Screen | URL | What it does | From other devices |
|---|---|---|---|
| Chat window | `/` | Send requests to the three models and see answers, progress and approval cards | Opens after logging in with the password (kept for 30 days) |
| Login screen | `/login` | Other devices enter the password on first visit | A device that is not logged in is sent here when it opens `/` |
| Work history | `/versions` | Per-conversation record, per-project timeline, before/after file diffs, branching | Opens. With `WORK_ALLOW_REMOTE=0`, only on this PC |
| Multi-device cluster | `/cluster` | Worker status, installed tools, project registration, per-project GitHub auto-push and permission to push to public repositories | Same as the work history |
| Automatic backup | `/backup` | Backup status, back up now, location and retention settings | The screen opens, but reading status and changing settings work only on this PC |

The old human workspace screen (`/versions/studio`) is closed and returns 404 (it opens with `WORK_STUDIO_UI=1`). Detailed screenshots for each screen are in [Screens](docs/en/screens.md).

**Work history · per-conversation record.** Choose a conversation and its turn cards appear, newest first.

<p align="center">
  <img src="docs/images/en/dark/versions-overview.png" alt="Per-conversation record on the work record screen" width="100%">
</p>

**Steps.** For each tool call, the input passed in and the result returned are shown.

<p align="center">
  <img src="docs/images/en/dark/versions-steps.png" alt="Steps in a work record turn card" width="100%">
</p>

**Before/after code comparison.** The changed files, the diff for each file, and the **Branch before start** and **Branch after finish** buttons appear.

<p align="center">
  <img src="docs/images/en/dark/versions-diff.png" alt="Change diff in a work record turn card" width="100%">
</p>

## Things to know

- **Conversation searches** run in separate processes. Each search has a five-second deadline. If another window keeps a Codex session open, ACC can continue in a new session in the same conversation after checking that the previous turn completed. See [Search and session recovery](docs/en/operations.md#troubleshooting-table).
- **Each CLI's subscription login is used as is.** The program calls models only through the CLIs and adds no API keys. Billing is still yours to check ([Billing caution](docs/en/operations.md#billing-cautions)).
  - Whichever way you run it, the server and the worker clear 16 API billing environment variables at start (`OPENAI_API_KEY`, `CODEX_API_KEY`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, provider switches such as `CLAUDE_CODE_USE_BEDROCK`, and so on; the full list is in `src/server/launch-guard.js`). With `AGENTCHAT_ALLOW_API_KEYS=1` they are left in place. An API key login saved in a CLI cannot be blocked.
  - If **Use AI Credits** is on in the Antigravity settings, the server does not run Antigravity turns. `AGY_ALLOW_CREDITS=1` lifts this block.
  - Each CLI's own settings (Claude's extra usage, Codex credits and so on) are not changed. The usage panel only displays them.
  - The composer's **↯ Ultracode** button, when on, lets Claude run multiple agents and uses a lot of quota. **Name untitled chats** in ⚙ calls Haiku once per conversation.
- **The verified environment is a single Windows 11 PC.** macOS, Linux, Safari and Firefox have not been checked ([The author's setup](#the-authors-setup)).
- **The interface is Korean or English.** Pick **Language** at the top of ⚙ Settings; **Auto** follows the language of the computer the server runs on (or `AGENTCHAT_LANG`). The value you choose is saved on the server and applies to every device. The pages, the sign-in screen and the server's own messages switch, and speech input follows the choice. What the window writes for the models (its notices and the marks of delegated tasks, notes and reviews) follows the same choice, so do automatic titles, conversation summaries and the daily digest, and conversations are never translated. The screenshots show the English interface in the English docs and the Korean interface in the Korean docs; the screenshot tool refuses an English picture with Korean in it.

**New conversation** opens the composer immediately. You can type while the server clears the selected models’ session links for this folder. ACC adjusts background work to the available CPU and memory. Your model choices and parallel run settings stay the same.

## Repository layout

See [Operations](docs/en/operations.md#measuring-performance-and-investigating-delays) for how to use `npm run bench` to measure work history queries, conversation lists and file storage. The accelerated file splitter ships with the app and needs no separate installation.

| Folder | Contents |
|---|---|
| [`desktop/`](desktop/) | Windows app, bundled server launcher, installer and package build |
| `bin/` | Run commands: `server.js` (`npm start`), `option-a.js` (`start:pc`), `lab.js` (`lab`), `worker.js` (`worker`), `backup.js` (`backup`), `ops-health.js` (store cleanup), `gateway.js` (test gateway) |
| `hooks/` | CLI hooks `handoff.js`, `handoff-agy.js`, `handoff-project.js` and MCP servers `agentchat-mcp.js`, `approval-mcp.js`, `claude-mcp.js` |
| `src/server/` | The entry point [`live-view.js`](src/server/live-view.js) reads configuration and connects services. [`server-timers.js`](src/server/server-timers.js) schedules startup tasks and [`server-listeners.js`](src/server/server-listeners.js) opens the ports. |
| `src/i18n/` | English dictionary of the server's messages `en.json` |
| `src/versions/` | Work record `work-versions.js`, diff computation `work-diff.js`, input materials, file journal |
| `src/studio/` | Branching, merging and rewind (`core/`), git, jj, Smart HTTP, WebDAV, catalog and public push check (`vcs/`), Dolt and SQL tables (`db/`), checks, tool detection, context index and gateway (`ops/`) |
| `src/backup/` | Automatic backup, points and full backups, conversation record backup, restore |
| `src/projects/` | Project registry, pre-filling the project list `local-seed.js` (reads `projects.local.json`), correction of past records |
| `src/cluster/` | Coordinator and worker |
| `src/auth/` | Hash-mode login, secret vault |
| `web/` | Screens: `chat.html` (chat window), the theme and shared look `chat-ui.css`, the side pane `side-pane.js`, `side-terminal.js` and `side-browser.js` (the terminal is drawn with xterm.js in `vendor/xterm/`, MIT), context usage `context-usage.js`, `versions.html`, `backup.html`, `cluster.html`, code diff, the closed `studio.html`, interface text switching `i18n.js` and the English dictionary `i18n/en.json` |
| `deploy/` | NAS Docker (`Dockerfile`, `docker-compose.yml`, `start-nas.js`), vault command `vault-cli.js`, NAS install guide `NAS-install-guide.md` (English) and `NAS-install-guide.ko.md` (Korean) |
| `scripts/` | Privacy check `privacy-check.js`, doc screenshot capture `docs-shots/`, bilingual doc check, sync record and image-line tool `docs/`, interface text translation tools `i18n/`, running every test in turn `run-all-tests.js`, commit-msg hook installer `install-git-hooks.js` |
| `docs/` | Detailed docs in Korean `ko/` and English `en/`, in-depth design docs `ko/design/` and `en/design/`, screenshots `images/<language>/dark/` with a screenshot list per language `images/<language>/catalog.md`, bilingual sync record `i18n-sync.json`, README backlog |
| `tests/` | Unit and integration tests, and server tests that run with a fake CLI |
| `.github/workflows/` | CI `ci.yml`: on every push and PR, `npm ci` → `npm run check` → `npm test` on Windows with Node 24 |
| Top-level files | `README.md` (English) and `README.ko.md` (Korean), changelog `CHANGELOG.md` and `CHANGELOG.ko.md`, contributing guide `CONTRIBUTING.md` and `CONTRIBUTING.ko.md`, repository rules for agents `AGENTS.md`, `LICENSE`, `NOTICE` |

### Server files by function

Expand a group to open its source files. The [implementation guide](docs/en/how-it-works.md#source-code) lists key functions in the same order.

<details>
<summary>Startup and restart</summary>

| File | Role |
|---|---|
| [`live-view.js`](src/server/live-view.js) | Read configuration and paths, connect services and start the server |
| [`launch-guard.js`](src/server/launch-guard.js) | Check the Node.js version and remove API billing variables |
| [`server-listeners.js`](src/server/server-listeners.js) | Listen address and ports, duplicate server check, main and tunnel listeners |
| [`server-timers.js`](src/server/server-timers.js) | Timing of log rotation, limit checks, scheduled jobs and startup cleanup |
| [`restart-guard.js`](src/server/restart-guard.js) | Work that delays a restart, syntax checks for saved files and autostart loop detection |
| [`live-reload.js`](src/server/live-reload.js) | Check candidate files, switch request and turn handlers and keep running turns on their original code |
| [`window-http.js`](src/server/window-http.js) | HTTP dispatch, origin and session checks, and blocking work during restart |
| [`window-status.js`](src/server/window-status.js) | Window status, live events and replay on reconnect |
| [`page-assets.js`](src/server/page-assets.js) | Chat assets, sign-in colors, language script and page build ID |
| [`chat-page.js`](src/server/chat-page.js) | Assemble the chat page HTML |
| [`i18n.js`](src/server/i18n.js) | Select the window language and translate server messages |

</details>

<details>
<summary>Access and tool permissions</summary>

| File | Role |
|---|---|
| [`request-trust.js`](src/server/request-trust.js) | Identify local requests and interpret trusted proxy addresses |
| [`window-access.js`](src/server/window-access.js) | Sign-in page, device sessions, password changes and recovery |
| [`login-limit.js`](src/server/login-limit.js) | Limit sign-in attempts per address and across all addresses |
| [`token-files.js`](src/server/token-files.js) | Locate sign-in files and migrate legacy filenames |
| [`approvals.js`](src/server/approvals.js) | Manage approval cards, questions, answers and remembered Codex choices |
| [`command-workers.js`](src/server/command-workers.js) | Assign work, manage worker sessions, send follow-ups and collect results |
| [`agent-routes.js`](src/server/agent-routes.js) | Window tool requests from models, per-turn permissions and approval responses |
| [`agent-settings.js`](src/server/agent-settings.js) | Describe and apply the settings that models can read or change |
| [`window-settings.js`](src/server/window-settings.js) | Save window and tool settings and apply defaults to each turn |

</details>

<details>
<summary>Conversations and collaboration</summary>

| File | Role |
|---|---|
| [`session-state.js`](src/server/session-state.js) | Window session storage, per-model folder keys and conversation links |
| [`shared-log.js`](src/server/shared-log.js) | Read, refresh and rotate the shared conversation log |
| [`conversations.js`](src/server/conversations.js) | Discover sessions, group related turns and list conversations |
| [`conversation-routes.js`](src/server/conversation-routes.js) | Window settings, instructions, conversation names, visibility, links, deletion and opening sessions |
| [`conversation-messaging.js`](src/server/conversation-messaging.js) | Messages, quotations and notes between conversations |
| [`conversation-batches.js`](src/server/conversation-batches.js) | Send to multiple models, link conversations and merge them |
| [`conversation-helpers.js`](src/server/conversation-helpers.js) | Name and summarize conversations |
| [`conversation-purge.js`](src/server/conversation-purge.js) | Coordinate deletion and resume interrupted cleanup |
| [`conversation-delete.js`](src/server/conversation-delete.js) | Check deletion markers, rewrite records and locate attachments |
| [`open-session.js`](src/server/open-session.js) | Open sessions in desktop apps or terminals |
| [`agent-messages.js`](src/server/agent-messages.js) | Manage messages and replies between agents |
| [`claude-inbox.js`](src/server/claude-inbox.js) | Deliver messages to a running Claude turn |
| [`collaboration-routes.js`](src/server/collaboration-routes.js) | Team, debate, schedule and digest requests, conversation roles and reviews |
| [`debates.js`](src/server/debates.js) | Run debates, advance speakers and finish a debate |
| [`teams.js`](src/server/teams.js) | Coordinate team workflows across models |
| [`auto-review.js`](src/server/auto-review.js) | Select a reviewer and permission mode and schedule automatic reviews |
| [`schedules.js`](src/server/schedules.js) | Run schedules, handle missed runs and generate daily digests |

</details>

<details>
<summary>Model selection, usage and limits</summary>

| File | Role |
|---|---|
| [`model-choices.js`](src/server/model-choices.js) | Agent names, permission modes, effort input and choices for the window and the settings tool |
| [`user-prompts.js`](src/server/user-prompts.js) | Notices, questions and answers for each running job |
| [`model-catalog.js`](src/server/model-catalog.js) | Choose model catalogs and cache worker offerings |
| [`codex-models.js`](src/server/codex-models.js) | Query the Codex CLI for models and reasoning efforts |
| [`claude-cli.js`](src/server/claude-cli.js) | Discover Claude model names and versions and update the CLI |
| [`agy-cli.js`](src/server/agy-cli.js) | Read Antigravity models and subscription limits |
| [`usage-log.js`](src/server/usage-log.js) | Reading and appending turn usage and looking up Codex session models |
| [`usage.js`](src/server/usage.js) | Count tokens, estimate costs and build usage reports |
| [`usage-rates.js`](src/server/usage-rates.js) | Validate API rates and load them with live updates |
| [`subscription-limits.js`](src/server/subscription-limits.js) | Store and display subscription limits and check delegation availability |
| [`claude-limits.js`](src/server/claude-limits.js) | Check Claude limits and refresh status |
| [`codex-limits.js`](src/server/codex-limits.js) | Read Codex limit events and session logs |

</details>

<details>
<summary>Turn execution and model processes</summary>

| File | Role |
|---|---|
| [`job-routes.js`](src/server/job-routes.js) | Uploads, sending and switching requests, cancellation, job status, forwarding and forks |
| [`job-queue.js`](src/server/job-queue.js) | Queue requests per model and handle immediate starts |
| [`prompts.js`](src/server/prompts.js) | Assemble instructions and conversation history for a model |
| [`turn-runner.js`](src/server/turn-runner.js) | Turn startup, setup notices and runner selection |
| [`agent-command.js`](src/server/agent-command.js) | Build CLI arguments and chat tool configuration |
| [`cli-runtime.js`](src/server/cli-runtime.js) | Model CLI discovery, helper directories, child environments and per-turn tool keys |
| [`cli-command.js`](src/server/cli-command.js) | Prepare a command for a native executable or a script runner |
| [`cli-process.js`](src/server/cli-process.js) | Local CLI launches, UTF-8 output and diagnostics, time limits and exit handling |
| [`cli-events.js`](src/server/cli-events.js) | CLI and worker event parsing, tool results and end-of-turn signals |
| [`kill-tree.js`](src/server/kill-tree.js) | Stop child processes launched by a turn or terminal |
| [`agy-acp.js`](src/server/agy-acp.js) | Antigravity ACP sessions, permissions and pre-launch settings |
| [`codex-adapter.js`](src/server/codex-adapter.js) | Codex app-server integration with approvals, terminal output and turn records |
| [`codex-appserver.js`](src/server/codex-appserver.js) | Run Codex app-server, apply permission policies and steer active turns |
| [`remote-turn.js`](src/server/remote-turn.js) | Remote turn dispatch and worker results on the NAS coordinator |
| [`cluster-routes.js`](src/server/cluster-routes.js) | Worker communication, cluster administration, Git and WebDAV requests |
| [`turn-completion.js`](src/server/turn-completion.js) | Turn completion, session updates, work records and completion events |
| [`turn-end.js`](src/server/turn-end.js) | Classify how a turn ended |

</details>

<details>
<summary>Work history and context</summary>

| File | Role |
|---|---|
| [`history-routes.js`](src/server/history-routes.js) | Conversation history, work records, file diffs, exports and summaries |
| [`turn-recording.js`](src/server/turn-recording.js) | Turn instructions, recovery context, work versions and pre-turn baselines |
| [`turn-steps.js`](src/server/turn-steps.js) | Track live steps and save them when a turn finishes |
| [`turn-step-store.js`](src/server/turn-step-store.js) | Cache step journals and detect file changes |
| [`turn-files.js`](src/server/turn-files.js) | Record and retrieve files changed during a turn |
| [`claude-subagents.js`](src/server/claude-subagents.js) | Read Claude subagent activity and usage |
| [`codex-child-sessions.js`](src/server/codex-child-sessions.js) | Identify Codex child sessions and read their work logs |
| [`context-usage.js`](src/server/context-usage.js) | Calculate context capacity and utilization by model |
| [`context-monitor.js`](src/server/context-monitor.js) | Read context usage from live and saved turns |
| [`turn-search.js`](src/server/turn-search.js) | Search queue, read-only search processes and event loop monitoring |
| [`context-continuation.js`](src/server/context-continuation.js) | Carry conversation context into new sessions and across models |

</details>

<details>
<summary>Projects, versions and recovery</summary>

| File | Role |
|---|---|
| [`project-routes.js`](src/server/project-routes.js) | Project folders and conversation assignments, Git initialization and manual snapshot requests |
| [`project-records.js`](src/server/project-records.js) | Project assignments for conversations and sessions, and the project map for hooks |
| [`work-stores.js`](src/server/work-stores.js) | Work stores, file journal, turn context, project registry, `NAS_BACKUP_DIR` exclusions and startup checks |
| [`work-branch.js`](src/server/work-branch.js) | Create, inspect and merge per-model work branches |
| [`version-routes.js`](src/server/version-routes.js) | Work version, file history, backup and Studio requests |
| [`snapshot-git.js`](src/server/snapshot-git.js) | Git commands for snapshots, folder checks and repository setup, plus automatic snapshot defaults |
| [`snapshots.js`](src/server/snapshots.js) | Save and restore Git snapshots and prune old references |

</details>

<details>
<summary>Side pane</summary>

| File | Role |
|---|---|
| [`file-scope.js`](src/server/file-scope.js) | Conversation folders, individual files and blocked paths for the side pane |
| [`file-view.js`](src/server/file-view.js) | Read text and image files for the side pane |
| [`terminals.js`](src/server/terminals.js) | Manage terminals per conversation and commands run by models |
| [`browser-pane.js`](src/server/browser-pane.js) | Manage browser tabs and input per conversation |

</details>

## Updating the docs and screenshots

- **Update both language editions together.** When a feature is changed or added and the README or a detailed doc has to change, the Korean and English editions must be updated together (the owner's rule of 2026-12-09). This holds whichever model does the work. Every push that changes behaviour, screens, settings or tools carries the matching change to the README, the detailed docs and the affected screenshots in both languages, in the same push, without the owner having to ask. The Korean edition is `README.ko.md` and `docs/ko/`, the English edition is `README.md` and `docs/en/`, and both have the same file names and the same structure of headings, tables, images and code blocks. The English edition uses the interface text exactly as it appears on the English screen (English dictionaries `web/i18n/en.json` and `src/i18n/en.json`). The rules agents follow are in [AGENTS.md](AGENTS.md).
- **Retaking screenshots.** When a screen changes, retake its screenshots for both the Korean and the English interface. The window has a single theme, so there is one set of screenshots per language. `node scripts/docs-shots/capture.js` starts a demo server with fake CLIs and regenerates `docs/images/<ko|en>/dark/<name>.png` together with the screenshot lists ([Korean](docs/images/ko/catalog.md), [English](docs/images/en/catalog.md)). Without options it takes every shot in both languages (about 9 minutes per language on this PC). `--lang ko|en|all` picks the language, `--only a,b*` picks screenshots, `--keep` and `--reuse` leave the demo server running and shoot on it again, and `--catalog-only` rewrites only the screenshot lists. It calls no real model and reads no real records. Requirements and options are in [scripts/docs-shots/README.md](scripts/docs-shots/README.md).
- **Image line format.** A screenshot in the docs is a `<p align="center">` block with one picture at its own size, never wider than the page. Nothing is drawn on the pictures; the parts are named in the text. `npm run docs:embed` (= `node scripts/docs/embed.js`) turns old-style image lines into these blocks, and `--relayout` fixes the widths.
- **Checking the two editions.** `npm run docs:check` (= `node scripts/docs/check.js`) finds files that exist in only one language, differences in the structure of headings, images, code blocks and tables, broken links and anchors, missing images, and signs that only one edition was edited. After editing both editions, run `npm run docs:stamp` to update the sync record (`docs/i18n-sync.json`). It refuses a pair where only one side changed.
- **In-depth design docs.** [docs/en/design/work-versions.md](docs/en/design/work-versions.md) (work version trial), [docs/en/design/context-versions.md](docs/en/design/context-versions.md) (turn context), [docs/en/design/records-by-conversation.md](docs/en/design/records-by-conversation.md) (work records by conversation). The Korean editions are in `docs/ko/design/` under the same names.
- **Tests and checks.** `npm test` (83 core test files, about 30 seconds, no model calls), `npm run test:all` (every test suite one at a time, about 7 minutes) and `npm run check` (privacy check + screen syntax check + doc check) are described in [operations.md](docs/en/operations.md#running-the-tests). CI (`.github/workflows/ci.yml`) runs `npm ci` → `npm run check` → `npm test` on Windows with Node 24 for every push and PR.
- **Things not yet in the README.** They are collected in [docs/readme-backlog.md](docs/readme-backlog.md) (kept in Korean only).

## Changelog and contributing

- **Changelog.** What changed in each release is in [CHANGELOG.md](CHANGELOG.md) (Korean: [CHANGELOG.ko.md](CHANGELOG.ko.md)).
- **Contributing and issues.** How to file an issue or send a change is in [CONTRIBUTING.md](CONTRIBUTING.md) (Korean: [CONTRIBUTING.ko.md](CONTRIBUTING.ko.md)).

## Contributors

This project was written through real collaboration between the repository owner (`@timmy518`), who handled planning, verification and operations, and three AI coding agents. Every commit is authored by the owner, with the model that did the work following as co-author: the owner's own setting in ACC Studio, applied the same way to every model. Auto-pushes commit this way by themselves, and a commit-msg hook ([`scripts/install-git-hooks.js`](scripts/install-git-hooks.js)) keeps the same order on commits a model makes by hand.

- **Claude Code (`@claude`, Anthropic)** — chat window core, MCP tools and permission bridge, session and test foundations (`Co-authored-by: Claude <noreply@anthropic.com>`)
- **[OpenAI Codex (@codex)](https://github.com/codex)** — work version studio core, conversation routing and restore stabilization, backup integrity, public docs and screenshots. Co-authored commits can be checked in the author list of each commit's details.
- **Gemini (Google Antigravity)** — `jj`/Dolt/FTS5/cluster/NAS deployment, Git-independent built-in VCS, built-in pure-JS diff engine, default enablement and restructuring (`Co-authored-by: Gemini <gemini@google.com>`)

The history from before this repository went public (82 commits, 2026-12-07 to 2026-12-09) was combined into its first commit, which lists the three agents as co-authors; the private development repository keeps the full history. How the project grew from the first problem statement on 2026-11-04 to the first public release is summarized in the [development history](docs/en/history.md).

## License

ACC Studio is licensed under the [Apache License 2.0](LICENSE). [NOTICE](NOTICE) lists **Copyright 2026 timmy518**.
