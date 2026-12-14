# Installation and initial setup

**English** | [한국어](../ko/getting-started.md)

> As of 2026-12-15 · v1.9.0

Follow this document from the top and you will get the program, send your first message and look at the work record. It also states plainly what a first-time user has to set up by hand (hook registration) and what you change only if you need to (the default working folder, pre-loading a project list). It then covers the four ways to run the server, connecting from other devices, updating and removing.

For the **Windows app**, see [Desktop installation](desktop.md). This guide covers running the included server from source.

## Contents

- [Requirements](#requirements)
- [Getting and installing](#getting-and-installing)
  - [jj and Dolt installed together](#jj-and-dolt-installed-together)
- [First run](#first-run)
- [What a first-time user must adjust](#what-a-first-time-user-must-adjust)
- [Registering hooks (shared record)](#registering-hooks-shared-record)
- [Sending your first message](#sending-your-first-message)
- [Viewing the work record](#viewing-the-work-record)
- [Four ways to run](#four-ways-to-run)
- [Trying the isolated trial first](#trying-the-isolated-trial-first)
- [Connecting from other devices](#connecting-from-other-devices)
- [Using it without a NAS](#using-it-without-a-nas)
- [Adding a NAS later](#adding-a-nas-later)
- [Updating](#updating)
- [Removing](#removing)
- [Related documents](#related-documents)
- [Source code](#source-code)

## Requirements

### Node.js

- You need **Node.js 24 and npm**. The server uses `node:sqlite`, which is built into Node. The author runs v24.21.0, and the Docker image for the NAS is also `node:24`. Only 24 has been tested, so older versions are blocked: on Node below 24, the server and the launchers under `bin/` print the version they need and exit at once (exit code 1). `package.json` also says `"node": ">=24"` under `engines`, so npm warns you if you run `npm ci` with an older version.
- Check: `node --version`

### Model CLIs (at least one)

This program does not call the models itself; it runs the CLIs installed on this PC. Install the CLI for each model you want to use and sign in with your subscription account. Follow each CLI's official instructions to install it.

| CLI | Check the version | Check the sign-in | Sign in |
|---|---|---|---|
| Claude Code CLI (`claude`) | `claude --version` | `claude auth status` | `claude auth login` |
| Codex CLI (`codex`) | `codex --version` | `codex login status` | `codex login` |
| Antigravity CLI (`agy`) | `agy --version` | `agy usage` (whether your account limits appear) | Follow agy's instructions (not verified for this document) |

If `agy models` prints a model list, the server can read the Antigravity model list with the same command.

**Where the CLIs are looked for.** The server checks these locations first, and if nothing is there it runs the bare name (`claude`, `codex`, `agy`).

| CLI | Checked first | Set it yourself |
|---|---|---|
| Claude | `%USERPROFILE%\.local\bin\claude.exe` (or `claude`) | Environment variable `CLAUDE_BIN` |
| Codex | `%APPDATA%\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe` | Environment variable `CODEX_BIN` |
| Antigravity | `%LOCALAPPDATA%\agy\bin\agy.exe` | Environment variable `AGY_BIN` |

If a CLI is not found at its location, some features turn off. The code decides "this PC has that CLI" by whether the file actually exists. For example, reading Claude's limits, reading Claude's model name and the automatic update only run when the `CLAUDE_BIN` file exists, and Codex and Antigravity drop out of the delegation targets when their file is missing. Antigravity also disappears from the limits in the usage panel, from the **Ask … to review** buttons and from the **Multiple models** list (the **Antigravity** button in the composer stays). If you installed a CLI elsewhere, put the full path of its executable in one of the three environment variables and start the server. The paths the server really uses are printed in the console at startup as `claude: …`, `codex: …` and `antigravity: …`.

**The server removes API key environment variables.** If variables such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `CODEX_API_KEY` are set, a CLI may bill that key instead of your subscription. So at startup the server removes 16 such API billing variables from its own environment and writes the names it removed on one console line (never the values). The CLIs the server starts do not inherit them. If you do want to run on keys, start the server with `AGENTCHAT_ALLOW_API_KEYS=1`. The server cannot stop a CLI that you signed in with an API key, though, so use the commands in the table above (`codex login status` and so on) to check that each CLI is signed in with your subscription account. The list of removed variables is in [settings-env.md](settings-env.md#5-4-model-clis), and more detail is in [operations.md](operations.md#billing-cautions).

### Optional tools

They are found and used automatically when installed. Conversations work without them.

| Tool | Used for |
|---|---|
| `git` | The list of changed files in the working folder, snapshots, project auto-push |
| `jj` (Jujutsu) | The branch store of the work record. When it is missing, `npm ci` installs it into the program folder ([jj and Dolt installed together](#jj-and-dolt-installed-together)) |
| `dolt` | Branching table data in the work record. When it is missing, `npm ci` installs it into the program folder |
| `gh` (GitHub CLI) | Linking GitHub repositories |
| `python` | Calculation commands in model work |
| `tailscale` | Showing Tailscale devices on the cluster screen |
| `node-pty` (npm package) | Terminal tabs of the [side pane](side-pane.md#what-runs-it). An optional install not listed in `package.json`: run `npm install node-pty` in the program folder, then restart the server. Without it, terminals run through `codex app-server` when the Codex CLI is installed (no model call, no limit used); with neither, terminal tabs do not appear |
| Google Chrome or Chromium | Browser tabs of the [side pane](side-pane.md#what-runs-it-browser) and the models' `browser` tool. Install Chrome on the server computer. Automatic detection no longer selects Edge |

The server looks first in the program folder's `tools\bin`, where `npm ci` installs, then on PATH and in common per-user install folders on Windows (`%USERPROFILE%\.local\bin`, `%APPDATA%\npm`, `%LOCALAPPDATA%\Microsoft\WinGet\Links` and the WinGet package folders, `%LOCALAPPDATA%\Programs\dolt`, `C:\Program Files\Git\cmd`, `C:\Program Files\GitHub CLI`, `C:\Program Files\Tailscale` and others). If a tool is somewhere else, put its full path in the environment variable `STUDIO_BIN_<name>` (for example `STUDIO_BIN_JJ`). You can see what the server found on the **Tools ▾** → **Multi-device cluster · NAS · projects** screen (`/cluster`).

## Getting and installing

```bash
git clone https://github.com/timmy518/acc-studio-desktop.git
cd acc-studio-desktop
npm ci
```

`npm ci` installs the runtime packages `acorn`, `mysql2`, `pg` and `ws`, plus `playwright-core` for tests and, at its end, the work record's optional tools jj and Dolt.

### jj and Dolt installed together

When `npm ci` (or `npm install`) ends, `scripts/install-tools.js` runs and puts Jujutsu (`jj`) 0.48.0 and Dolt 2.8.0 into the program folder's `tools\bin`, the same versions as the NAS Docker image. The server looks in that folder first, so there is nothing to set. Chat and the work record work without the two tools; with them, the work record's jj and Dolt features (the branch store, branching table data) work too ([version-control.md](version-control.md)).

- **Where they come from**: the file for this PC (Windows, macOS or Linux, x64 or arm64) from each tool's official GitHub release (`jj-vcs/jj`, `dolthub/dolt`). On Windows x64 that is about 11 MB for jj and 39 MB for Dolt, which unpack to about 32 MB (`jj.exe`) and 123 MB (`dolt.exe`). Dolt has no Windows build for ARM, so Windows on ARM gets the x64 one (Windows 11 runs it through emulation).
- **Checking**: a download is unpacked and installed only when its SHA-256 equals the value in `scripts/tools.json` (the value GitHub publishes for each release file). Otherwise nothing is installed. After installing, `jj --version` and `dolt version` are run once to check.
- **Administrator rights and PATH**: not needed, and PATH is not changed. To type `jj` in a terminal yourself, install it separately or add `tools\bin` to your PATH.
- **When a tool is already there**: a tool already on this PC (PATH, the default install locations above, `STUDIO_BIN_<name>`) is not downloaded; that one is used. Neither is the same version already in `tools\bin`, so from the second `npm ci` on nothing is downloaded.
- **What the console shows** (example):

  ```
  ACC Studio tools: Jujutsu (jj) 0.48.0, Dolt 2.8.0 into C:\…\acc-studio-desktop\tools\bin
    jj: downloading jj-v0.48.0-x86_64-pc-windows-msvc.zip (10.9 MB)
    jj: installed C:\…\acc-studio-desktop\tools\bin\jj.exe (jj 0.48.0-…)
    dolt: found at C:\…\dolt.exe; left alone (npm run tools -- --force installs ACC Studio's own copy)
  ```

- **When it fails**: if the download is blocked (firewall, proxy, offline), that tool's line says `could not install: …` with a note to try again later with `npm run tools`, and `npm ci` itself still ends successfully.
- **Skipping it**: with `AGENTCHAT_SKIP_TOOLS=1` nothing is downloaded, nor on CI (when the `CI` environment variable is set). `npm ci --ignore-scripts` does not run this step at all.
- **Running it again by hand**: `npm run tools` does the same again. To use ACC Studio's copy instead of a tool already on the PC, `npm run tools -- --force`; for one tool, `npm run tools -- --only jj`. Run by hand, a failure ends with exit code 1.
- **What was installed**: `tools\versions.json` keeps each tool's version, downloaded file, SHA-256 and install time. `tools\` is in `.gitignore`, so it is never committed. To keep it elsewhere, give the same `AGENTCHAT_TOOLS_DIR` (an absolute path) to the install and to the server ([settings-env.md](settings-env.md#5-3-work-record-built-in-version-control)).
- **When the server uses them**: if `jj.exe` or `dolt.exe` cannot be replaced because the server is using it, a note says to stop ACC Studio and run `npm run tools` again.

## First run

```bash
npm start
```

- `npm start` is `node bin/server.js`, and that file simply runs `src/server/live-view.js`.
- Without a port, the server uses **47862**. To change the port, add a number such as `npm start -- 47831` or use the environment variable `PORT`.
- Without launch arguments, it listens only on `127.0.0.1`, so only a browser on this PC can open it.

When it starts normally, the console shows lines like these (the server console stays in Korean whatever the UI language: `기록` means "record" and `기본 폴더` means "default folder").

```
ACC Studio: http://127.0.0.1:47862  (기록: <program folder>\handoff\handoff.jsonl)
claude: …
codex: …
antigravity: … (ACP)
기본 폴더: …
```

Open `http://127.0.0.1:47862/` in a browser. A window opened on this PC does not ask for a password.

If a server is already running on the same port, the new one prints `이 PC에서 이미 47862 포트로 서버가 돌고 있어 새로 띄우지 않습니다` ("a server is already running on port 47862 on this PC, so a new one is not started") and exits with code 3 ([operations.md](operations.md#port-check-and-exit-codes)).

When you start with `npm start`, every record is created inside the program folder.

| What | Where |
|---|---|
| Conversation records | `<program folder>\handoff\handoff.jsonl` |
| State files, work record DB | `<program folder>\handoff\state\` |
| Vault master key | `<program folder>\handoff\agentchat-secrets\master.key` (created when a secret is first saved) |
| Access password file | `<program folder>\access\password.txt` (with the explanation file `README.txt` beside it) |
| Automatic backup | `<program folder>\backups\agentchat-backup\` |

## What a first-time user must adjust

The only thing you must do is item 3, hook registration. Items 1 and 2 do not block you with their defaults, so change them only when you need to.

### 1. Working folder when the window first opens

- The order it is decided in: the folder in ⚙ Settings → **When the window first opens** → **Working folder** (if set) → the environment variable `AGENTS_DEFAULT_CWD` → your home folder (`%USERPROFILE%`). If one of the earlier ones points to a folder that does not exist, it is skipped and the next one is used. When that happens, the server console says `기본 작업 폴더를 건너뜁니다(폴더가 없음): …` ("skipping the default working folder (folder not found)") once.
- So a fresh installation does not refuse its first request because of the folder. The folder that will really be used appears on the `기본 폴더:` line of the console at startup and in the ⌂ field under the composer. If you type a folder into the ⌂ field that does not exist, sending is refused with **Folder not found: …** (in a conversation you continue, the turn runs instead in the last folder that conversation used, if it still exists).
- Where to change it: to work somewhere other than your home folder, open ⚙ at the top right of the screen → **When the window first opens** → **Working folder** and enter the absolute path of the folder you want. The change is saved on the server at once, and a folder that does not exist is not accepted. You can also give `AGENTS_DEFAULT_CWD` when you start the server.
- `npm run start:pc` and `npm run lab` each create their own default folder (`projects\default`, `lab-data\projects\demo`) and set it in `AGENTS_DEFAULT_CWD`.

### 2. Pre-loading a project list (optional)

- The project registry starts empty. The author's project list is not in the repository. Registering projects is covered in [projects.md](projects.md).
- To pre-load your own project list, put `projects.local.json` (a file git ignores) in the program folder. On its first start the server adds the project groups in it once (run record `projects-seed-v1`), and the conversation assignments (`userAssign`, `nameAssign`) are applied by the one-time records correction. That one time is recorded as done even when the file is missing, so the file has to be in place before you start the server for the first time. The format is in the header comment of `src/projects/local-seed.js`, and no folders are created. To use a file in another location, put its path in the environment variable `AGENTCHAT_PROJECTS_SEED`.
- How to remove a group: in **Tools ▾** → **Projects**, press **Remove** on each folder line of the group until no folder is left, then press **Delete**. A group is not deleted while it still has folders, assigned conversations or child projects. If it has a child project (shown in the list as "parent: …"), delete the child first. A group added once is not added again, even after you delete it.

### 3. Hook registration

To use the shared record, you have to register the hooks in each CLI by hand. The server does not write hooks into the CLI settings files for you. The next section explains how.

## Registering hooks (shared record)

### What the hooks do

- **The conversation screen reads its records only from the shared record (`handoff.jsonl`).** What writes the turns that run on this PC into the shared record is the hooks. The server code has no part that writes turns run on this PC directly into the shared record (the server writes only turns run by a remote worker).
- When a turn ends, the hook writes the user's request and the model's answer into the shared record. At session start and just before each request, it adds what other models recorded in the meantime as context.
- CLI sessions used outside this window (a terminal, a desktop app) also go through the hooks, so those conversations show up in the window's list and records too.

### Without hooks

Judging from the code, the following do not work. This was not tried by actually running without hooks.

- You see the card while a turn runs, but once it ends its record does not stay on the conversation screen.
- Features that read the shared record come up empty or do not work, such as the earlier conversation handed over when you continue with another model, automatic titles and conversation summaries.
- The next turn does not receive what other models did as context.

### Hook files

| File | For | Registration |
|---|---|---|
| `hooks/handoff.js` | Claude, Codex | `--agent claude` or `--agent codex`, `--event stop`, `start` or `prompt` |
| `hooks/handoff-agy.js` | Antigravity | First argument `session-start`, `pre-invocation` or `stop` |
| `hooks/handoff-project.js` | A module the two hooks above load | Not registered |

By default the hooks write to `<program folder>\handoff\`, relative to their own location. CLIs started by the server inherit the server's environment variables, so if the server has `AGENTS_HANDOFF_DIR` (`npm run start:pc`, `npm run lab`), they write to that folder.

### Claude

Add three entries under `hooks` in `%USERPROFILE%\.claude\settings.json`. The format in the author's environment is as follows.

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [ { "type": "command", "command": "node <program folder>/hooks/handoff.js --agent claude --event stop", "timeout": 10 } ] }
    ],
    "SessionStart": [
      { "matcher": "startup|resume", "hooks": [ { "type": "command", "command": "node <program folder>/hooks/handoff.js --agent claude --event start", "timeout": 10 } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node <program folder>/hooks/handoff.js --agent claude --event prompt", "timeout": 10 } ] }
    ]
  }
}
```

### Codex

Add the same three entries with `--agent codex` to `%USERPROFILE%\.codex\hooks.json`. In the author's environment, each entry also has the same command as `commandWindows`.

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [ { "type": "command", "command": "node <program folder>/hooks/handoff.js --agent codex --event stop", "commandWindows": "node <program folder>/hooks/handoff.js --agent codex --event stop", "timeout": 10 } ] }
    ],
    "SessionStart": [
      { "matcher": "startup|resume", "hooks": [ { "type": "command", "command": "node <program folder>/hooks/handoff.js --agent codex --event start", "commandWindows": "node <program folder>/hooks/handoff.js --agent codex --event start", "timeout": 10 } ] }
    ],
    "UserPromptSubmit": [
      { "hooks": [ { "type": "command", "command": "node <program folder>/hooks/handoff.js --agent codex --event prompt", "commandWindows": "node <program folder>/hooks/handoff.js --agent codex --event prompt", "timeout": 10 } ] }
    ]
  }
}
```

The author's Codex settings file (`config.toml`) records that these hooks are trusted (`[hooks.state]`). Codex may ask once whether to trust the hooks, but that step was not verified.

### Antigravity

Add them to `%USERPROFILE%\.gemini\config\hooks.json` (the header comment of `hooks/handoff-agy.js` points to this file). The format in the author's environment is as follows.

```json
{
  "agents-handoff": {
    "SessionStart":  [ { "type": "command", "command": "node <program folder>/hooks/handoff-agy.js session-start", "timeout": 20 } ],
    "PreInvocation": [ { "type": "command", "command": "node <program folder>/hooks/handoff-agy.js pre-invocation", "timeout": 20 } ],
    "Stop":          [ { "type": "command", "command": "node <program folder>/hooks/handoff-agy.js stop", "timeout": 20 } ]
  }
}
```

The `PreInvocation` hook is also the route for handing another model's question to a running Antigravity turn ([agent-tools.md](agent-tools.md)).

**When the path contains Korean (non-ASCII) characters.** To keep the hook command lines ASCII-only, the author put a one-line script (`require('<program folder>/hooks/handoff-agy.js')`) on an ASCII path and registered that script instead. If your program folder path has non-ASCII characters, you can do the same.

### Check

After registering a hook, ask that CLI any question once and see whether `<program folder>\handoff\handoff.jsonl` gained lines. When it cannot write to the shared folder, `handoff.js` first writes to `.agents\handoff.jsonl` in the working folder and merges it later. Turns it dropped without recording are listed in `<program folder>\handoff\skipped.log`.

## Sending your first message

<p align="center">
  <img src="../images/en/dark/chat-new.png" alt="Chat window with no conversation selected (after pressing ＋ New conversation)" width="100%">
</p>

*The composer at the bottom has the model buttons, the model, effort and permission choices, the ⌂ working folder field and **Send**.*

1. **Choose a model.** In the row above the input box, press one of **Claude**, **GPT (Codex)** or **Antigravity**. **Multiple models** sends the same text to several models at once. Leave **Model** and **Effort** next to them at **Default** to use the per-model defaults from ⚙ Settings.
2. **Choose a permission.** Under **Permission**, choose **Safe · asks first**. This is recommended at first. The differences from **Auto · reviews risky steps**, **Bypass · never asks**, **Read-only** and **Plan only** are in [permissions.md](permissions.md).
3. **Check the working folder.** The ⌂ field under the input box is the folder the model works in. If you do not see it, press **Permission · folder ▾** at the right of the input box to expand it. Enter an absolute path or pick one from the list.
4. **Send.** Write your request in the input box and press **Send** or Enter. Shift+Enter makes a new line. From this point on, you are using that CLI's subscription limits.
5. **Approval card.** With **Safe** permission, an approval card appears in the conversation when the model wants to run a command. The default buttons are **Allow**, **Keep allowing this tool for this task** and **Decline**. If you do not answer within 10 minutes, it is declined. Details are in [permissions.md](permissions.md).
6. **Answer.** While the turn runs, the card shows progress and tool use; when it ends, the answer stays in the conversation (if you registered the hooks). A new conversation appears in the list on the left.

Each part of the screen is described in [screens.md](screens.md), and all features are in [features.md](features.md).

## Viewing the work record

- Press **Tools ▾** → **Work history · changes per turn** to open the `/versions` screen. For each turn you see the request and answer, the changed files and each file's before-and-after difference.
- **With `npm start`, not every folder is recorded.** This launch runs with "record registered folders only" (`WORK_TRACK_ONLY=1`). The folders recorded are folders registered as projects, folders that contain `work-context.json`, and folders directly under the project area (`<state folder>\projects\`). Registration is covered in [projects.md](projects.md).
- What the work record is for is explained in [version-control.md](version-control.md).

## Four ways to run

Chapter 4 of the old README uses old file names (`node live-view.js 47831`, `node start-option-a.js`, `node start-lab.js`, `node start-worker.js`). Now you run the files under `bin/` with `npm` commands.

| Command | Launcher | Default address | Data location | Access from other devices | When to use it |
|---|---|---|---|---|---|
| `npm start` | `bin/server.js` | `127.0.0.1:47862` | `<program folder>\handoff\` | Turned on with arguments (`--lan`, `--proxy`) | The default. Using it on one PC |
| `npm run start:pc` | `bin/option-a.js` | `0.0.0.0:47862` (change with `PORT`) | `%LOCALAPPDATA%\agentchat-vcs-local\` (change with `AGENTCHAT_LOCAL_DATA`) | Always `--lan --proxy` | Keeping data outside the program folder and attaching a NAS |
| `npm run lab` | `bin/lab.js` | `127.0.0.1:47862` (fixed) | `<program folder>\lab-data\` | None | A first trial, trying things without mixing with existing sessions |
| `npm run worker` | `bin/worker.js` | No server | `%LOCALAPPDATA%\agentchat-worker\` | Not applicable | Attaching this PC as a worker to a NAS coordinator |

What each one does:

- **`npm start`** — starts the server. You can add launch arguments: `npm start -- 47831 --lan --proxy`.
- **`npm run start:pc`** — creates the data folder and a default project folder (`projects\default`), and if the folder `AGENTCHAT_NAS_ROOT` points to exists, puts the materials store, the NAS catalog and the extra backup location there. If the state folder has a hash-method password (`login-auth.json`), it turns on the hash method. **It always adds `--proxy`**, so take care if there is no proxy in front ([security.md](security.md#--lan-and---proxy)).
- **`npm run lab`** — records separately in `lab-data\` inside the program folder and does not import this PC's Claude and Codex session files (`WORK_ISOLATE_IMPORTS=1`). The port is fixed at 47862 and cannot be changed. It keeps a work record in every folder.
- **`npm run worker`** — has no screen. The first time, give it the coordinator address and token (or `--vault-state` and `--master-key`), as in `npm run worker -- --coordinator http://<NAS address>:47862 --token <cluster token>`; it saves the settings, and from then on `npm run worker` alone connects. Details are in [cluster.md](cluster.md).

All four check the Node version at startup (and exit below 24) and remove the API billing environment variables (kept with `AGENTCHAT_ALLOW_API_KEYS=1`).

`npm start`, `npm run start:pc` and `npm run lab` all default to port 47862, so if you start two or more, the later one exits with code 3. To run them together, separate them with `npm start -- <port>` or `PORT` (`lab` is fixed, so change the other one).

How to choose:

- If you are new, try the example with `npm run lab`, then move to `npm start`.
- To use it on one PC with your own folders, `npm start`.
- To separate the program folder from the data and attach a NAS, `npm run start:pc`, or, like the author, `npm start` plus `option-a.local.json` ([environment.md](environment.md#settings-override-file-option-alocaljson)).
- To run the coordinator in Docker on a NAS and attach PCs as workers, `npm run worker`.

## Trying the isolated trial first

`npm run lab` creates an example folder so you can experiment without touching existing sessions.

1. Run `npm run lab` and open `http://127.0.0.1:47862/`. Check that the ⌂ working folder is `<program folder>\lab-data\projects\demo`. On the first run, this folder gets the following files.
   - `sum.js` — `add(a, b)` subtracts (`a - b`) (wrong on purpose).
   - `test.js` — checks that `add(2, 3)` is 5.
   - `example.txt`, `work-context.json` — the example project settings. A requirements file (`guide.txt`: `add(a,b)는 두 정수의 합을 반환`, "add(a,b) returns the sum of two integers") is created in the materials store as well.
2. Pick the model of a CLI you are signed in to and send "Run the test and fix it so that add(2, 3) is 5". This step uses CLI limits. When an approval card appears, check the command and the working folder and allow it.
3. When it ends, open that turn in **Tools ▾** → **Work history · changes per turn**. You see the request and answer, the list of changed files and the before-and-after difference of `sum.js`. You can make a branch from the state before or after this turn and experiment again ([version-control.md](version-control.md)).
4. To move to your own project, enter the folder's absolute path under **Register real projects · unique code (project_id) · GitHub/NAS links** on **Tools ▾** → **Multi-device cluster · NAS · projects** (`/cluster`) and press **Register or update project**. The starting state of the first turn run in that folder becomes the first baseline ([projects.md](projects.md)).

The example files are created only when the `lab-data\projects\demo` folder does not exist. To return to the initial state, stop the server, delete the `lab-data` folder and run it again.

## Connecting from other devices

- **Same network (Wi-Fi, LAN):** add `--lan`, as in `npm start -- 47862 --lan`, and the server listens on every address. The console prints `다른 기기에서 열기(같은 네트워크): http://<PC 주소>:47862` ("open from another device (same network)"). Another device enters the password once and stays signed in for 30 days.
- **From outside:** pick the Tailscale app, Tailscale Funnel or a NAS reverse proxy. You download the connection program yourself from each service's official site. The launch arguments and setup steps for each route are in [remote-access.md](remote-access.md).
  - For a tunnel running on this PC (Tailscale Serve or Funnel, cloudflared and so on), open a tunnel port, as in `--tunnel-port=47864`, and point the tunnel at it. Requests on the tunnel port are always asked for the password.
  - For a reverse proxy running on another device (a NAS and so on), start with `--lan --proxy`. Turn on `--proxy` only when there is a proxy in front.
- **Password:** the first time the server starts (whatever the access options), a random password is created in `<program folder>\access\password.txt`. On a server started with `--lan`, `--proxy` or `--tunnel-port`, open **Tools ▾** → **Access** in a window on this PC to view, copy and regenerate it. You can also edit the first line of the file to a password of your choice.

The hash-method password, the failure lock and the caveats of `--proxy` are in [security.md](security.md).

## Using it without a NAS

You do not need a NAS. `npm start` keeps every record inside the program folder, and automatic backup piles up in `<program folder>\backups` without any setup. To guard against a disk failure as well, add another disk, a USB drive or a cloud sync folder as an **Extra location** in **Tools ▾** → **Automatic backup · secret vault** (`/backup`) ([backup.md](backup.md)).

## Adding a NAS later

After you connect a NAS shared folder to the PC as a drive or path, you can send the following to the NAS.

| What to send | How |
|---|---|
| Extra backup location | Set an **Extra location** on the `/backup` screen, or the server environment variable `NAS_BACKUP_DIR` (once you save on the screen, the screen settings win) |
| Materials store | `WORK_VERSION_LIBRARY` |
| NAS catalog | `NAS_CATALOG_DIR` |
| All three at once | `AGENTCHAT_NAS_ROOT=<NAS path>` with `npm run start:pc`. It uses `data\materials`, `data\nas-catalog` and `backups` under it |
| Conversation records | `AGENTS_HANDOFF_LOG` (or put the program folder itself on the NAS) |

Keeping the work record DB (SQLite) on a local disk of the PC is recommended. The author also keeps the work record DB on the PC and the conversation records on the NAS ([environment.md](environment.md)). If giving these variables every time is tedious, create `option-a.local.json` in the program folder and write them as `{"env": {...}}`. At startup the server fills in only the variables that are not already set. The variable list is in [settings-env.md](settings-env.md), and the NAS Docker setup is in [cluster.md](cluster.md).

## Updating

1. Stop the server while no turn is running (Ctrl+C in the terminal, or **Restart server** if you have an autostart loop).
2. In the program folder, run `git pull` and then `npm ci`. When the new version raised the pinned jj or Dolt version, `npm ci` replaces the copy in `tools\bin` with that version (tools you installed yourself stay as they are).
3. Start the server again. Open windows show **⟳ New version · reload**. Pressing it reloads while keeping your draft and the selected conversation.

The data folders (`handoff\`, `backups\`, `lab-data\`, `access\`) are in `.gitignore`, so `git pull` does not touch them ([security.md](security.md#files-you-must-not-commit)). When you update from 1.3.0 or earlier, the server moves the password folder `접속용 비밀번호\` to `access\` on its first start and keeps the password ([security.md](security.md#password-file-method)).

## Removing

Stop the server and delete the program folder; the records of `npm start` and `npm run lab` and the jj and Dolt that `npm ci` downloaded (`tools\`) go with it. The following stay outside the program folder, so delete them separately if needed.

| What stays | Where |
|---|---|
| Data and backups of `npm run start:pc` | `%LOCALAPPDATA%\agentchat-vcs-local\` (or `AGENTCHAT_LOCAL_DATA`) |
| Settings and vault of `npm run worker` | `%LOCALAPPDATA%\agentchat-worker\` |
| Backups piled up at an extra backup location | `agentchat-backup\` in the folder you chose |
| Hooks registered in each CLI | The matching entries in `.claude\settings.json`, `.codex\hooks.json`, `.gemini\config\hooks.json` |
| Queue files the hooks use briefly | `agents-handoff\` in the temp folder |
| Working folder of helper calls (when it cannot be made next to the conversation records folder) | `agent-chat-helper\` in the temp folder |
| Records the hooks left when they could not write to the shared folder | `.agents\handoff.jsonl` in each working folder |
| CLI session records started by the window | Each CLI's session folder (for example `.claude\projects`, `.codex\sessions`) |

## Related documents

- [environment.md](environment.md) — the author's real setup
- [screens.md](screens.md) — screen guide
- [permissions.md](permissions.md) — permissions and approval cards
- [version-control.md](version-control.md) — work record
- [projects.md](projects.md) — project registration and auto-push
- [backup.md](backup.md) — automatic backup and restore
- [settings-env.md](settings-env.md) — environment variables, launch arguments, configuration files
- [security.md](security.md) — sign-in, outside access, secret vault
- [cluster.md](cluster.md) — multi-device cluster and NAS Docker
- [operations.md](operations.md) — operations and troubleshooting

## Source code

- `package.json` — `npm` commands
- `bin/server.js`, `bin/option-a.js`, `bin/lab.js`, `bin/worker.js` — the ways to run
- `src/server/launch-guard.js` — Node version check, removing API billing environment variables
- `src/projects/local-seed.js`, `src/projects/project-registry.js`, `src/projects/records-migration.js` — pre-loaded project list (`projects.local.json`)
- `src/server/live-view.js` — Local overrides, default paths and service setup
- `src/server/server-listeners.js` — Address and ports, duplicate server check and startup log
- `src/server/cli-runtime.js` — Model CLI locations (`CLAUDE_BIN`, `CODEX_BIN`, `AGY_BIN`)
- `src/server/history-routes.js` — `/api/entries`
- `src/server/window-settings.js` — default working folder selection (`defaultCwd`)
- `src/server/model-catalog.js` — `hasAgentAvailable`
- `src/studio/ops/studio-bins.js` — optional tool detection (the program folder's `tools\bin` first)
- `scripts/install-tools.js`, `scripts/tools.json` — `npm ci` installing jj and Dolt along (versions, files to download, SHA-256)
- `src/versions/work-versions.js` — folders to record (`isTrackedFolder`)
- `src/backup/backup-incremental.js` — default backup location
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js` — hooks
- `web/chat.html` — composer, ⚙ Settings, **Projects**, approval card buttons
- `web/cluster.html` — project registration fields
- `.gitignore`
- Command output: `claude auth --help`, `codex login --help`, `agy --help`, `agy models` (2026-12-09)
