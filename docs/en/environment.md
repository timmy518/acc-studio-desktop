# The author's actual setup

**English** | [한국어](../ko/environment.md)

> As of 2026-12-10 · v1.4.0

This document describes, as it is, the setup the person who made ACC Studio uses every day. The server and the three CLIs run on one PC, and a NAS holds a copy of the program, the conversation records, materials and an extra backup. All measurements in the other documents (backup time, size and so on) are from this PC.

## Contents

- [At a glance](#at-a-glance)
- [Diagram](#diagram)
- [What is where](#what-is-where)
- [PC](#pc)
- [The three CLIs and sign-in](#the-three-clis-and-sign-in)
- [Keeping the server running](#keeping-the-server-running)
- [Running copy and development repository](#running-copy-and-development-repository)
- [Settings override file (option-a.local.json)](#settings-override-file-option-alocaljson)
- [Hook registration](#hook-registration)
- [NAS](#nas)
- [Access from outside the home](#access-from-outside-the-home)
- [Backup](#backup)
- [Web and desktop repositories](#web-and-desktop-repositories)
- [How it differs from a single PC without a NAS](#how-it-differs-from-a-single-pc-without-a-nas)
- [What was not checked in this setup](#what-was-not-checked-in-this-setup)
- [Related documents](#related-documents)
- [Source code](#source-code)

## At a glance

- **One PC is the center.** The server (`live-view.js`), Claude Code CLI, Codex CLI and Antigravity CLI (`agy`) all run on a Windows 11 Pro PC. Every model turn runs on this PC.
- **The server is always on.** When the author signs in to Windows, a startup item launches the autostart loop, and the loop runs the server on port `47831` with `--lan --proxy`. When the server ends, the loop starts it again.
- **The NAS is secondary.** A shared folder on a Synology NAS is mapped to a drive letter on the PC, and the program's running copy, the conversation records, the materials library and the extra backup live there. Data used often, such as the work record DB, stays on the PC's local disk.
- **From outside, access comes through an HTTPS reverse proxy.** The NAS's reverse proxy passes requests to the PC server, and you sign in with a password. Tailscale is installed as a backup route. It is also used from a phone browser.
- **No API keys are used.** The three CLIs use only subscription sign-ins, and the autostart loop removes the API key environment variables before it starts the server. The server also removes the API billing environment variables once more when it starts.

The design direction is "this one PC is the base, and the NAS is an option you can add". The repository's default way of running (`npm start`) keeps all records inside the program folder without a NAS. The author's setup adds a NAS on top of that.

## Diagram

```mermaid
flowchart LR
  subgraph OUT["Outside the home"]
    phone["Phone and laptop browsers"]
  end
  subgraph NAS["Synology NAS"]
    rp["Reverse proxy (HTTPS)"]
    share["Shared folder<br/>· program running copy<br/>· conversation records handoff/<br/>· access password file"]
    docker["Docker folder<br/>· NAS coordinator container<br/>· materials library materials<br/>· NAS catalog<br/>· extra backup location"]
  end
  subgraph PC["Windows 11 PC"]
    loop["Autostart loop<br/>(startup vbs → PowerShell)"]
    server["Server live-view.js<br/>port 47831 --lan --proxy"]
    cli["Claude Code CLI · Codex CLI · agy"]
    local["Local disk<br/>· work record DB (SQLite)<br/>· branch stores jj · Dolt<br/>· vault master key<br/>· default backup location"]
    browser["Browser on this PC<br/>(opens without signing in)"]
  end
  phone -- "HTTPS + password" --> rp
  phone -. "backup: Tailscale" .-> server
  rp -- "HTTP forward" --> server
  browser --> server
  loop -- "start and restart" --> server
  server -- "run turns" --> cli
  server <-- "mapped drive letter (RaiDrive)" --> share
  server -- "materials, catalog, extra backup" --> docker
  server --> local
  cli -- "hooks record turns" --> share
```

## What is where

Paths are written as placeholders. `<running copy>` is the program folder inside the NAS shared folder, `<local data>` is `%LOCALAPPDATA%\agentchat-vcs-local`, and `<NAS Docker folder>` is the Docker project folder on the NAS.

| What | Where | Notes |
|---|---|---|
| Server and screen code | `<running copy>` (NAS) | Visible on the PC as a drive letter. The server reads these files from the PC and runs them. |
| Conversation record `handoff.jsonl` | `<running copy>\handoff\` (NAS) | The hooks of the three CLIs write turns here. |
| State files (conversation names, ⚙ settings, schedules, usage, sign-in sessions and so on) | `<running copy>\handoff\state\` (NAS) | |
| Access password file | `<running copy>\access\password.txt` (NAS) | Used with the password file method. [security.md](security.md) |
| Work record DB `work-versions.sqlite` | `<local data>\handoff\state\` (PC) | Work record, file changes, turn context. |
| Project area | `<local data>\projects\` (PC) | |
| Branch stores (jj, Dolt) | Under `<local data>\handoff\state\` (PC) | |
| Vault master key | `<local data>\handoff\agentchat-secrets\master.key` (PC) | One level above the work record state folder. |
| Materials library | `<NAS Docker folder>\data\materials` (NAS) | |
| NAS catalog | `<NAS Docker folder>\data\nas-catalog` (NAS) | |
| Default automatic backup location | `<local data>\backups` (PC) | [backup.md](backup.md) |
| Extra automatic backup location | NAS folder | Set as the **Extra location**. |
| Autostart loop, restart waiter script, autostart stop file (`acc-studio-autostart-stop.cmd`), server log | `%USERPROFILE%\.agents-bridge\agent-chat\` (PC) | Not in the repository. |
| Startup item | `acc-studio-autostart.vbs` in the Windows Startup folder (PC) | Not in the repository. |
| Hook settings | `%USERPROFILE%\.claude\settings.json`, `.codex\hooks.json`, `.gemini\config\hooks.json` (PC) | [getting-started.md](getting-started.md#registering-hooks-shared-record) |
| CLI executables | `%USERPROFILE%\.local\bin\claude.exe`, `codex.exe` in the npm global folder, `%LOCALAPPDATA%\agy\bin\agy.exe` (PC) | The server looks in these places first. |

Note that the state folder of the work record (PC) and the state folder of the conversations (NAS) are different. The sign-in password and sign-in sessions use the conversation state folder; the vault and backup settings use the work record state folder. In the default way of running, the two folders are the same.

## PC

| Item | Value |
|---|---|
| Operating system | Windows 11 Pro |
| CPU | 128 logical processors |
| Memory | 128 GB |
| Node.js | v24.21.0 |
| git | 2.52.0 |
| jj | 0.48.0 |
| Dolt | 2.8.0 |
| GitHub CLI (gh) | 2.105.0 |
| Python | 3.14.2 |
| Tailscale | 1.104.5 |

The side pane's terminal tabs run through the Codex CLI's `codex app-server`, since `node-pty` is not installed, and its browser tabs use this PC's Microsoft Edge ([Side pane](side-pane.md)).

jj and Dolt are not on the PATH, but the server finds and uses them in user install folders (the WinGet package folder and so on). The versions above were read with the server's tool detection code (`src/studio/ops/studio-bins.js`).

## The three CLIs and sign-in

| CLI | Version (2026-12-09) | Sign-in |
|---|---|---|
| Claude Code CLI (`claude`) | 2.1.339 | Subscription sign-in |
| Codex CLI (`codex`) | 0.172.0 | Subscription sign-in. The plan shown in the usage screen is `pro` |
| Antigravity CLI (`agy`) | 1.5.26 | Subscription sign-in |

- No API key environment variables are set. Before starting the server, the autostart loop removes `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `CODEX_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `AZURE_OPENAI_API_KEY`, `CLAUDE_CODE_USE_BEDROCK` and `CLAUDE_CODE_USE_VERTEX`. The server also removes 16 API billing environment variables when it starts (`BILLING_ENV` in `src/server/launch-guard.js`); that list includes all 8 of the variables above other than `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `AZURE_OPENAI_API_KEY`. Only the loop removes those three ([operations.md](operations.md#billing-cautions)).
- The server updates the Claude CLI by itself once a day. From 2026-11-04 to 12-08 this feature did not exist, and it stayed at 2.1.318 ([operations.md](operations.md#claude-cli-auto-update-and-model-names)).
- The plan names of Claude and Antigravity are not in the values the server receives, so they are not listed.

## Keeping the server running

The repository has no autostart tool. The author keeps the server running with three scripts kept separately on the PC. These scripts are not put in the repository and are only described in the docs. They are for keeping a PC server running, not for worker mode.

1. **The vbs in Startup (`acc-studio-autostart.vbs`)** — runs when you sign in to Windows. A three-line file that starts the autostart loop with PowerShell, with the window hidden.
2. **Autostart loop (`agent-chat-autostart.ps1`)** — runs the server as `node <running copy>\live-view.js 47831 --lan --proxy` and starts it again when it ends. If the server ends with exit code 0 (**Restart server**), it restarts after about 2 seconds; any other exit, after 10–60 seconds. The loop passes its own process ID to the server as `AGENT_CHAT_LOOP_PID`. The server uses this value to see whether the loop is alive, and refuses **Restart server** if it is not.
3. **Restart waiter script (`restart-waiter.ps1`)** — after code changes are copied in, it takes care of "restart when idle". Every 10 seconds it looks at `busy` in `GET /api/meta`, and once it has stayed empty for 60 seconds it sends `POST /api/restart`. If refused (409) it waits again, and gives up after 3 hours.

The loop's detailed behaviour (preventing double runs, waiting for the NAS drive, log location) and what to keep in mind when you make your own are in [operations.md](operations.md#keeping-the-server-running).

## Running copy and development repository

- The **running copy** is in the NAS shared folder, mapped to a drive letter on the PC with RaiDrive. The server reads this copy and runs on the PC.
- **Development** happens in the development repository on the PC. Changed files are copied into the same subfolder (`src\server\` and so on) of the running copy, and then the server is restarted. The chat window's screen files (`web\chat.html` and so on) are also read when the server starts, so they take effect only after a restart. After a restart, open windows show **⟳ New version · reload** ([operations.md](operations.md#the-screen-after-a-restart)).
- At the top of the running copy there are one-line files that are not in the repository. `live-view.js` loads `src/server/live-view`, and `handoff.js` and `handoff-agy.js` load the files of the same name under `hooks/`. They exist so the hook and autostart paths registered under the old folder structure keep working. A new install does not need them; use the repository paths (`bin/server.js`, `hooks/handoff.js`).
- The running copy also has three `.cmd` files opened by hand on the PC: `acc-studio-open.cmd` (this PC only), `acc-studio-open-lan.cmd` (same network) and `acc-studio-open-proxy.cmd` (outside access through the reverse proxy). If the port is already in use they only open the browser; otherwise they start the server. These are not in the repository either.

## Settings override file (option-a.local.json)

At start the server reads `option-a.local.json` in the program folder and fills its `env` values into environment variables that are not set yet (at the top of `src/server/live-view.js`). This file is in `.gitignore`. The values in the author's running copy are of these kinds.

| Environment variable | Author's value (generalized) | Meaning |
|---|---|---|
| `PORT` | `47831` | Also given as a run argument, so the same value. |
| `WORK_VERSION_STATE_DIR` | `<local data>\handoff\state` (PC) | State folder of the work record DB, the vault and the backup settings. |
| `WORK_VERSION_AREA` | `<local data>\projects` (PC) | Project area. |
| `WORK_VERSION_LIBRARY` | `<NAS Docker folder>\data\materials` (NAS) | Materials library. |
| `NAS_CATALOG_DIR` | `<NAS Docker folder>\data\nas-catalog` (NAS) | NAS catalog. |
| `WORK_ALLOW_ANY_FOLDER` | `1` | Allow work in any folder. |
| `WORK_ALLOW_REMOTE` | `1` | Other signed-in devices can open the work record screen too. |
| `WORK_TRACK_ONLY` | `1` | Keep work records only in registered project folders. |

The conversation record location (`AGENTS_HANDOFF_LOG`) is not set, so it is the default `<running copy>\handoff\handoff.jsonl` (NAS). The working folder for when the window first opens is not set in this file either (no `AGENTS_DEFAULT_CWD`); it is set in ⚙ **When the window first opens** → **Working folder**. Without both, the code's default, the user's home folder, is used ([settings.md](settings.md#1-2-when-the-window-first-opens)). The detailed meaning of each variable is in [settings-env.md](settings-env.md).

`npm run start:pc` (`bin/option-a.js`) makes a similar layout, but the author does not use this launcher; the server is run with the override file above and `live-view.js 47831 --lan --proxy`.

## Hook registration

Hooks are registered by hand in the user settings file of each of the three CLIs. The hooks point to the scripts in the running copy.

- Claude: three hooks in `hooks` of `~/.claude/settings.json`: `Stop`, `SessionStart` (matcher `startup|resume`) and `UserPromptSubmit`.
- Codex: the same three in `~/.codex/hooks.json`. The Codex config file `config.toml` also records that these hooks are trusted (`[hooks.state]`).
- Antigravity: `SessionStart`, `PreInvocation` and `Stop` in `~/.gemini/config/hooks.json`. To keep Korean paths out of the command line, a small script with an ASCII path sits in `%USERPROFILE%\.agents-bridge\`, and that script loads `handoff-agy.js` from the running copy.

How to register them and the format are in [getting-started.md](getting-started.md#registering-hooks-shared-record).

## NAS

- It is a Synology NAS. The shared folder is mapped to a drive letter on the PC with RaiDrive.
- The NAS runs the NAS-side coordinator (`CLUSTER_ROLE=nas-coordinator`, `deploy/docker-compose.yml`) in Docker. The materials library and the NAS catalog sit under the same Docker folder.
- The PC server reads and writes those folders directly through the mapped drive. On 2026-12-09 the PC server's `/api/cluster/status` showed 0 connected workers. The PC server does not work through the NAS coordinator. The cluster setup is in [cluster.md](cluster.md).
- If the NAS drive is not connected, the running copy cannot be read and the server does not start. The autostart loop waits until the drive appears and shows a notice on screen once after 3 minutes.

## Access from outside the home

- **Main route:** Synology's reverse proxy (HTTPS) passes requests that arrive at the outside address to port `47831` of the PC server. The server runs with `--proxy`, so it counts wrong passwords by the last `X-Forwarded-For` value, the visitor's address the proxy appended. When forwarded over HTTPS, the sign-in cookie gets `Secure`. Requests with forwarding headers count as other devices and are asked for the password. The trusted proxies are the default (every private-network address); `AGENTCHAT_TRUSTED_PROXIES` is not set. The setup steps are in [remote-access.md](remote-access.md#through-a-nas-reverse-proxy).
- **Backup route:** Tailscale is installed on the PC. The server listens on all addresses with `--lan`, so it also opens at the Tailscale address, and asks for the password there too.
- **Sign-in method:** the password file method (`authMode: token`). Windows on this PC open without a password.
- **Phone:** the same address is opened in the phone browser.

Details are in [security.md](security.md).

## Backup

- The default location is `<local data>\backups` on the PC, and a NAS folder is the **Extra location**.
- One backup point takes about 30 MB, and the first run also used about 290 MB for the chunk packs (2026-12-09, measured on this PC).
- Backup encryption is off.

Details are in [backup.md](backup.md).

## Web and desktop repositories

- **[Desktop repository](https://github.com/timmy518/acc-studio-desktop)** — This repository maintains the Windows app and the bundled server. The [Windows installer](desktop.md) is built from `main`.
- **Public web repository (`timmy518/acc-studio`)** — the auto-push target of the development folder. The development repository folder is registered as a project, so when a turn in that folder ends, the changed files are committed automatically and pushed to this repository ([projects.md](projects.md#7-auto-push)). This project allows **Push to public repositories too** in `/cluster`, and every push goes through the public push check ([projects.md](projects.md#78-secret-check-before-pushing)). The privacy check with the same rules can also be run with `npm run check` ([security.md](security.md#check-before-pushing)).
- **Private archive repository** — a separate private repository that only keeps the history from before going public (82 commits). Nothing is pushed to it any more.

## How it differs from a single PC without a NAS

| Item | Author's setup | Single PC (`npm start`) |
|---|---|---|
| Program location | NAS shared folder (mapped drive) | Any folder on the PC |
| Conversation records and state files | NAS | `<program folder>\handoff\` |
| Work record DB | PC local disk | `<program folder>\handoff\state\` |
| Materials library and NAS catalog | NAS Docker folder | No materials library unless `WORK_VERSION_LIBRARY` is set. The NAS catalog is `nas-catalog` under the state folder |
| Backup | PC default + NAS extra location | `<program folder>\backups` only. Set another disk, USB drive and so on as the extra location if you want |
| Port | 47831 (run argument) | 47862 (the default when nothing is given) |
| Access from other devices | `--lan --proxy`, NAS reverse proxy | Only this PC by default. Add `--lan` if needed; from outside, a VPN or tunnel |
| Keeping the server running | Autostart loop | None. Run it yourself in a terminal |
| **Restart server** | Works | The button is not shown (no access panel) or is refused |
| When the NAS drive drops | The server does not start | Not applicable |

The install steps for a single PC are in [getting-started.md](getting-started.md), and how to add a NAS later is in [getting-started.md](getting-started.md#adding-a-nas-later).

## What was not checked in this setup

- The PC server has never been run on macOS or Linux. The code has Windows-only path lookups and features (CLI locations, opening in other apps and so on).
- There is no record of viewing the screens in Safari or Firefox. The author uses a PC browser and a phone browser, and did not check each browser type separately.
- The hash sign-in method (`login-auth.json`) is not used on this PC server. Only the password file method is used daily.
- The route by which Antigravity receives another model's question during a running turn was not tested with a real turn.
- A setup where the server works as a worker of the NAS coordinator (`npm run worker`) is not used in this environment.
- The `node-pty` path of the side pane terminal was not run, since this PC has no `node-pty`. Only the Codex CLI path was checked for real.
- Typing by hand with a real Korean input method in the side pane browser, and a phone keyboard and touch, were not checked.

## Related documents

- [getting-started.md](getting-started.md) — installation and first setup
- [operations.md](operations.md) — operations and troubleshooting
- [security.md](security.md) — sign-in, outside access, secret vault
- [backup.md](backup.md) — automatic backup and restore
- [cluster.md](cluster.md) — multi-device cluster and NAS Docker
- [settings-env.md](settings-env.md) — environment variables, run arguments, settings files
- [projects.md](projects.md) — project registration and auto-push

## Source code

- `src/server/live-view.js` — local configuration file and default paths
- `src/server/server-listeners.js` — `PORT`, `--lan`, `--proxy`, `--tunnel-port`
- `src/server/cli-runtime.js` — `CLAUDE_BIN`, `CODEX_BIN`, `AGY_BIN`
- `src/server/restart-guard.js` — `AGENT_CHAT_LOOP_PID`
- `src/server/window-status.js` — `/api/meta`
- `src/server/history-routes.js` — `/api/usage`
- `src/server/launch-guard.js` — the API billing environment variables the server removes at start
- `bin/option-a.js` — path layout of the PC launcher
- `src/backup/backup-incremental.js` — default backup location (`defaultLocalBackupDir`)
- `src/auth/secret-vault.js` — master key location
- `src/studio/ops/studio-bins.js` — optional tool detection
- `deploy/docker-compose.yml`, `deploy/start-nas.js` — NAS coordinator
- `hooks/handoff.js`, `hooks/handoff-agy.js` — hooks
- Outside the repository (on the author's PC, checked by reading): the autostart loop, the restart waiter script, the startup vbs, the autostart stop script, the hook settings files of the three CLIs, `option-a.local.json` in the running copy
- Run results: `claude --version`, `codex --version`, `agy --version`, `node --version`, the operating server's `GET /api/meta`, `/api/usage` and `/api/cluster/status` (2026-12-09)
