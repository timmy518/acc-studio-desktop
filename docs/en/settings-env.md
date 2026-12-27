# Environment variables, launch arguments and configuration files

**English** | [한국어](../ko/settings-env.md)

> As of 2026-12-15 · v1.9.5

This document gathers the settings that are not on any screen: the commands and arguments that start the server, every environment variable the code reads, and where the configuration and state files the program creates and reads are kept. Settings you change on screen are in [settings.md](settings.md).

## Contents

- [1. Launch commands](#1-launch-commands)
- [2. Server launch arguments](#2-server-launch-arguments)
- [3. Values set automatically by each way of running](#3-values-set-automatically-by-each-way-of-running)
- [4. Arguments of the helper commands](#4-arguments-of-the-helper-commands)
- [5. Environment variables: set by you](#5-environment-variables-set-by-you)
- [6. Environment variables: internal values the server passes to turns](#6-environment-variables-internal-values-the-server-passes-to-turns)
- [7. option-a.local.json](#7-option-alocaljson)
- [8. Configuration and state files](#8-configuration-and-state-files)
- [9. Hook settings on the CLI side](#9-hook-settings-on-the-cli-side)
- [10. Files you must not commit](#10-files-you-must-not-commit)
- [Related documents](#related-documents)
- [Source code](#source-code)

Placeholders in this document: `<program folder>` is the folder you cloned the repository into, `<user>` is the Windows user name, and `<state folder>` and `<record folder>` are defined in chapter 8.

## 1. Launch commands

These are the scripts in `package.json` and the files under `bin/`. Run all of them in `<program folder>`. For the order of installation and the first run, see [getting-started.md](getting-started.md).

| Command | File that actually runs | What it does |
|---|---|---|
| `npm start` | `bin/server.js` → `src/server/live-view.js` | The default launch. Keeps every record and all state under `<program folder>/handoff/`. Port 47862 by default, reachable only from this PC (127.0.0.1) |
| `npm run start:pc` | `bin/option-a.js` | The recommended PC setup. Keeps state in `%USERPROFILE%\AppData\Local\agentchat-vcs-local`, and if a NAS is connected, puts materials, the catalog and the extra backup location on the NAS. Starts with `--lan --proxy` turned on |
| `npm run lab` | `bin/lab.js` | Isolated trial. Uses only `<program folder>/lab-data/` and does not import the PC's Claude and Codex session lists. Port fixed at 47862, reachable only from this PC |
| `npm run worker` | `bin/worker.js` | Attaches another PC to the NAS coordinator as a remote worker ([cluster.md](cluster.md)) |
| `npm run backup -- <command>` | `bin/backup.js` → `src/backup/backup-state.js` | Create, verify and restore manual backups (section 4-1) |
| `npm run check` | `scripts/privacy-check.js`, `tests/page/page-test.js`, `scripts/docs/check.js` | Pre-push check for secrets and personal information, a syntax check of the web pages and a check of the document pairs. Does not call any model |
| `npm test` | `node --test tests/…` | 21 core test files. Runs in temp folders and does not call any model (about 30 seconds) |
| `npm run test:all` | `scripts/run-all-tests.js` | Runs every test, one suite at a time (about 7 minutes). Arguments pick a subset (for example `npm run test:all -- window`; `-- --list` shows the list) |
| `npm run docs:check` | `scripts/docs/check.js` | Checks the Korean and English documents: pairing, structure, links and images |
| `npm run docs:stamp` | `scripts/docs/check.js --stamp` | Records the hashes of both files of each document pair in `docs/i18n-sync.json` |
| `npm run docs:embed` | `scripts/docs/embed.js` | Turns screenshot lines in the documents into picture blocks |
| (no script) `node bin/ops-health.js` | `src/studio/ops/studio-ops-health.js` | Cleans up unused objects in the work record store (section 4-2) |
| (no script) `node bin/gateway.js <spec.json>` | `src/studio/ops/studio-gateway.js` | An external worker gateway for the agent workspace. Targets `lab-data` only and opens on the spec file's `port` (default 47863) and `host` (default 127.0.0.1). For testing |
| (no script) `node deploy/start-nas.js` | Start command of the NAS Docker image | Runs the NAS coordinator (chapter 3, [cluster.md](cluster.md)) |
| (no script) `node deploy/vault-cli.js` | Manages the secret vault and the sign-in password (section 4-3) | |

**Watch the port.** Running `npm start` without arguments starts on `47862`. To use 47831, pass the port, as in `npm start -- 47831`. `npm run start:pc` and `npm run lab` also default to 47862, so to run both together you have to give `start:pc` a different `PORT` (`lab` cannot change its port).

## 2. Server launch arguments

Pass them as `npm start -- <arguments>` or `node bin/server.js <arguments>`. There are only these four.

| Argument | Effect | Matching environment variable | Precedence |
|---|---|---|---|
| A number (for example `47831`) | Opens on that port | `PORT` | Number argument > `PORT` > 47862 |
| `--lan` | Accepts connections on every network address (0.0.0.0). Other devices on the same network can connect, and they must sign in with the password | `LIVE_VIEW_HOST=0.0.0.0` or `::` | Either one turns it on |
| `--proxy` | Assumes a reverse proxy in front. For requests from a trusted proxy (`AGENTCHAT_TRUSTED_PROXIES`) the client address is read from the last `X-Forwarded-For` value, and if the proxy forwards over https the cookie gets Secure. A request carrying a forwarding header always counts as another device, with or without this argument | `LIVE_VIEW_PROXY=1` | Either one turns it on |
| `--tunnel-port=<port>` | Listens once more on `127.0.0.1:<port>` and counts every request on that port as another device. Point tunnels running on this PC (Tailscale Serve or Funnel and so on) at it. Join the value with `=` | `AGENTCHAT_TUNNEL_PORT` | The argument wins. With a space or an invalid value the server does not start |

- Giving `LIVE_VIEW_HOST` another address without `--lan` makes the server accept connections only on that address.
- If you turn on `--proxy` with no proxy in front, a device on the same network can fake its address with a header and dodge the per-address sign-in lock. Turn it on only when you use a proxy, and narrow it by putting the proxy's address in `AGENTCHAT_TRUSTED_PROXIES`. Access security is covered in [security.md](security.md), the routes from outside in [remote-access.md](remote-access.md).

## 3. Values set automatically by each way of running

`start:pc`, `lab` and the NAS launch set environment variables before starting the server. "Forced" means the value overrides the same environment variable even if you set it.

| Value | `npm start` | `npm run start:pc` | `npm run lab` | NAS (`deploy/start-nas.js`) |
|---|---|---|---|---|
| Data root | `<program folder>` | `AGENTCHAT_LOCAL_DATA`, otherwise `%USERPROFILE%\AppData\Local\agentchat-vcs-local` (outside Windows: `~/.local/share/agentchat-vcs-local`) | `<program folder>/lab-data` | `NAS_DATA_DIR`, otherwise `<program folder>/nas-data` (Docker: `/data`) |
| Record folder | `<program folder>/handoff` | `<data root>/handoff` (forced) | `<data root>/handoff` (forced) | `<data root>/handoff` (forced) |
| State folder | `<record folder>/state` | `<record folder>/state` (forced) | Same (forced) | Same (forced) |
| Work record workspace | `<state folder>/projects` | `<data root>/projects` (forced) | Same (forced) | Same (forced) |
| Materials folder | None | `<NAS root>/data/materials` if a NAS is present, otherwise `<data root>/materials` | `<data root>/materials` | `<data root>/materials` |
| NAS catalog | `<state folder>/nas-catalog` | `<NAS root>/data/nas-catalog` if a NAS is present, otherwise `<data root>/nas-catalog` | Default | `<data root>/nas-catalog` |
| Default working folder | Your home folder | `<data root>/projects/default` | `<data root>/projects/demo` (with example files) | The first folder inside `<data root>/projects` |
| Access password folder | `<program folder>/access` | `<data root>/access` | `<data root>/access` | `<data root>/access` |
| Port | Argument > `PORT` > 47862 | `PORT` > 47862 | 47862 (fixed) | `PORT` > 47862 |
| Listening address | 127.0.0.1 | `--lan` (forced) | 127.0.0.1 (forced) | `--lan` (forced) |
| Proxy mode | Off | On (forced) | Off (forced) | Follows `LIVE_VIEW_PROXY` (1 in the Compose file) |
| Sign-in method | Hash if the hash file exists, otherwise the password file | Same | Same | Hash (forced) |
| Cluster role | coordinator | coordinator (`CLUSTER_ROLE` removed) | coordinator | nas-coordinator (forced) |
| Work record and cluster from remote windows | Allowed | Allowed | Allowed | Allowed (forced) |
| Titles and automatic snapshots for a new state file | Titles on | Both off | Both off | Both off |
| Initial automatic backup settings | This PC's default location | This PC's default location + `<NAS root>/backups` (or `AGENTCHAT_NAS_BACKUP_DIR`) as the extra location if a NAS is present, encryption off | This PC's default location | `/backups` (or `NAS_DEFAULT_BACKUP_MOUNT`) as this PC's location if it exists, encryption off |
| Record registered folders only (`WORK_TRACK_ONLY`) | On | Off (because it sets the workspace path) | Off | Off |

- Environment variables each launch removes: `start:pc` removes `AGENT_CHAT_JOB`, `AGENT_CHAT_PORT`, `LIVE_VIEW_TOKEN`, `AGENTS_HANDOFF_SKIP` and `CLUSTER_ROLE`. `lab` removes `AGENT_CHAT_LOOP_PID` and `LIVE_VIEW_PROXY` instead of `CLUSTER_ROLE`. The API billing environment variables are removed by the server at startup, whatever the way of running (section 5-4; kept with `AGENTCHAT_ALLOW_API_KEYS=1`).
- If the NAS already has a hash sign-in file (`<NAS root>/data/handoff/state/login-auth.json`) and this PC does not, `start:pc` copies it over once.
- The NAS launch decides the cluster token in the order `CLUSTER_TOKEN` → the vault → a newly made one, and stores it in the vault. If there is no sign-in password, it hashes `LIVE_VIEW_TOKEN` (6 characters or more) as the first password and stores it; if that is missing too, it picks a random value and tells you to change it with `vault-cli.js set-password`. It then removes `LIVE_VIEW_TOKEN`.

## 4. Arguments of the helper commands

### 4-1. Backup (`npm run backup -- …`)

| Command | Arguments | What it does |
|---|---|---|
| `create` | `--state <folder>` (otherwise `AGENTS_STATE_DIR`, otherwise `<program folder>/lab-data/handoff/state`), `--out <file>` (otherwise the OS temp folder), `--catalog`, `--library`, `--area` | Makes one backup file of that state folder. If `--state` is a different folder from the server's, the catalog, materials and workspace folders from the environment variables are not pulled in |
| `verify` | `--in <file>` (or the first argument), `--store <folder>` | Restores into a temp folder as a test and deletes it |
| `restore` | `--in <file>`, `--to <new folder>`, `--store <folder>` | Restores into a new folder. Does not touch the files of a running server |

For an encrypted backup, give the passphrase with the `BACKUP_PASSPHRASE` environment variable (or `--passphrase`). If both are given, the environment variable wins. For the backup structure and the restore steps, see [backup.md](backup.md).

### 4-2. Store cleanup (`node bin/ops-health.js`)

There is one form: `node bin/ops-health.js gc-objects <state folder> [--apply]`. Without `--apply`, it only shows what it would delete. Use it with the server stopped ([operations.md](operations.md)).

### 4-3. Secret vault (`node deploy/vault-cli.js`)

Common arguments: `--state <state folder>` (otherwise `AGENTS_STATE_DIR`, otherwise `/data/handoff/state`, a path inside Docker, so always give it on a PC), `--master-key <file>`.

| Command | What it does |
|---|---|
| `status` | Vault and sign-in status (key names only; values are never printed) |
| `auth-status` | Hash sign-in status |
| `set-password` | Stores the access password as a hash. Takes it from the `VAULT_NEW_PASSWORD` environment variable, `--stdin` or a prompt. `--new-recovery` makes a new recovery code, and `--json` prints the result as JSON. Takes effect without restarting the server and signs out every device |
| `reset-recovery` | Issues a new recovery code (the old one is discarded) |
| `init-key` | Creates the master key if there is none |
| `set <name>` | Stores a value in the vault. `--value` or `VAULT_SECRET_VALUE` |
| `delete <name>` | Deletes it from the vault |
| `ensure-nas-tokens` | Creates a random cluster token and sign-in password if they are missing |

The vault key names are `cluster.token`, `backup.passphrase` and `nas.password`. For the vault structure, see [security.md](security.md).

### 4-4. Worker (`npm run worker -- …`)

| Argument | What it does | Saved in |
|---|---|---|
| `--coordinator <address>` | The coordinator to connect to. Otherwise `CLUSTER_COORDINATOR`, then the saved value. Required the first time | The worker's `config.json` |
| `--name <name>` | The name shown in the cluster. Otherwise the saved value, then the computer name | `config.json` |
| `--max-jobs <n>` | How many jobs to take at once. `0` or `unlimited` means no limit (the default) | `config.json` |
| `--vault-state <folder>` | The state folder of the NAS-side vault to read the cluster token from | `config.json` |
| `--master-key <file>` | That vault's master key | `config.json` |
| `--token <value>` | Gives the cluster token directly. Otherwise `CLUSTER_TOKEN`, then the NAS vault, then this PC's vault | This PC's vault (never stored in plain text) |
| `--replace` | Stops a worker that is already running and starts a new one. Without it, the command just exits when a worker is already running | Not saved |

The worker folder is `AGENTCHAT_WORKER_HOME`, otherwise `%USERPROFILE%\AppData\Local\agentchat-worker` (outside Windows: `~/.config/agentchat-worker`).

### 4-5. Privacy check (`node scripts/privacy-check.js [folder]`)

Looks for secrets and personal information that must not be committed, in the folder you give (or the repository root). The secret patterns are in this file; the rules for e-mail addresses, user paths, IPs and DDNS are in `src/studio/vcs/public-scan.js`, the same rules the public push check uses.

## 5. Environment variables: set by you

These are all the names the code reads with `process.env.`, grouped. "Read by" means the server (`src/server/live-view.js` and its modules), the hooks (`hooks/handoff*.js`), MCP (`hooks/*-mcp.js`), the worker (`bin/worker.js`, `src/cluster/worker-agent.js`), the launchers (`bin/option-a.js`, `bin/lab.js`), NAS (`deploy/start-nas.js`) or the CLIs (`bin/backup.js`, `deploy/vault-cli.js`). Every value the server reads takes effect only after a server restart. In Windows PowerShell, set one like `$env:NAME = "value"; npm start`.

### 5-1. Access and sign-in

| Name | Default | Meaning | Read by | When it overlaps a screen setting |
|---|---|---|---|---|
| `PORT` | 47862 | Server port | Server, launchers, NAS | A number argument wins |
| `LIVE_VIEW_HOST` | 127.0.0.1 | Listening address. `0.0.0.0` or `::` is the same as `--lan` | Server, launchers, NAS | None |
| `LIVE_VIEW_PROXY` | None | `1` is the same as `--proxy` | Server | None |
| `AGENTCHAT_TUNNEL_PORT` | None | Same as `--tunnel-port=<port>`. The local tunnel connects to `127.0.0.1`. Choose an integer from 1 to 65535 different from the main port | Server | The argument wins |
| `AGENTCHAT_TRUSTED_PROXIES` | None (this PC and every private-network address) | Addresses or ranges of the proxies whose client-address header is trusted, comma separated (for example `192.0.2.10, 198.51.100.0/24`). This PC (loopback) is always trusted | Server | None |
| `AGENTCHAT_CLIENT_IP_HEADER` | `x-forwarded-for` | The header in which a trusted proxy puts the visitor's address. For `x-forwarded-for` the last value is read; for any other name (for example `cf-connecting-ip`, `x-real-ip`) the first value | Server | None |
| `AGENTCHAT_LOGIN_GLOBAL_LIMIT` | 30 | When this many wrong passwords from all addresses together fall within 15 minutes, every sign-in from other devices is refused for 15 minutes. `0` turns it off | Server | None |
| `LIVE_VIEW_AUTH_MODE` | None (password file method) | `hash` means hash sign-in. The hash method is also used when `<state folder>/login-auth.json` exists | Server, launchers | None |
| `LIVE_VIEW_TOKEN` | None | The password to use at startup with the password file method. The first password for the NAS launch | Server, NAS | If the password file exists, the server switches to the file's value the first time it checks (code behaviour). In practice it is used only when there is no file |
| `LIVE_VIEW_TOKEN_DIR` | `<program folder>/access` | Folder of the password file (`password.txt`) | Server, launchers, NAS | **Make a new password (signs out every device)** in **Access** edits the file in this folder |
| `AGENTCHAT_LANG` | None (the server computer's language) | The language to use when ⚙ **Language** is **Auto**. Korean if it starts with `ko`, otherwise English | Server (also passed to the backup worker process) | Choosing 한국어 or English on screen wins over it |

### 5-2. Record and state folder locations

| Name | Default | Meaning | Read by | When it overlaps |
|---|---|---|---|---|
| `AGENTS_HANDOFF_LOG` | `<program folder>/handoff/handoff.jsonl` | The shared record file. Its folder is the `<record folder>` | Server; set by the launchers and NAS | None |
| `AGENTS_STATE_DIR` | `<record folder>/state` | State folder: conversation names, ⚙ settings, sign-ins, usage and so on | Server, backup CLI, vault CLI | None |
| `AGENTS_HANDOFF_DIR` | `../handoff` next to the hook files | The central folder the hooks write records to | Hooks (when the launchers or NAS set it, the hooks of CLIs started from the window inherit it) | None |
| `AGENTS_HANDOFF_PENDING` | `agents-handoff` in the OS temp folder | Folder where the hooks briefly keep questions | Hooks | None |
| `AGENTS_DEFAULT_CWD` | None (your home folder) | The server's default working folder | Server | ⚙ **Working folder** comes first. If the folder it names does not exist, it is skipped and the home folder is used |
| `AGENTCHAT_PROJECTS_SEED` | `<program folder>/projects.local.json` | File of project groups and conversation assignments to add once at the first start (section 8-1) | Server | None |

### 5-3. Work record (built-in version control)

| Name | Default | Meaning | Read by | When it overlaps |
|---|---|---|---|---|
| `WORK_VERSIONS_DISABLE` | None (on) | `1` turns off work recording, automatic backups, `/versions` and cluster project features. Turn context and the project registry use `turn-context.sqlite` and `projects.sqlite` in the state folder, respectively | `src/server/work-stores.js` | When it is off, automatic snapshots default to on ([settings.md](settings.md#4-6-snapshots)) |
| `WORK_VERSION_STATE_DIR` | The state folder | Folder holding the work record DB (`work-versions.sqlite`), backup settings and the vault | Server | None |
| `WORK_VERSION_AREA` | `<work record state folder>/projects` | Workspace and branch folders | Server, backup CLI | None |
| `WORK_VERSION_LIBRARY` | None | Folder for project reference materials. The server creates it when set | Server, backup CLI | None |
| `NAS_CATALOG_DIR` | `<work record state folder>/nas-catalog` | Project catalog folder | Server, backup CLI | None |
| `WORK_TRACK_ONLY` | `1` unless the workspace path is set separately | `1` keeps a work record only in registered project folders and folders that contain `work-context.json` | Server | None |
| `WORK_ALLOW_ANY_FOLDER` | `1` | `1` allows any folder except system folders as a working folder | Server | None |
| `WORK_ALLOW_REMOTE` | `1` | `1` opens /versions, /cluster and the work record Git paths to signed-in remote windows too | Server | None |
| `WORK_STUDIO_UI` | None | `1` opens the closed agent workspace screen (`/versions/studio`) and its API. Used by older test suites | Server | None |
| `WORK_ISOLATE_IMPORTS` | None (1 for `lab`) | `1` does not import the PC's Claude and Codex session lists | Server | None |
| `WORK_ENABLE_FILE_JOURNAL` | None | `1` turns on the file change journal (record, vault and backup folders excluded) | Server | None |
| `WORK_DISABLE_TOUCHED` | None | `1` turns off the before-and-after record of files a turn touched | Server | None |
| `WORK_ALLOW_TEMP_AUTO` | None | `1` also includes folders under AppData and /tmp in automatic recording | Server | None |
| `WORK_SCOPE_BASELINES` | `1` | Compare registered folders in the current project. `0` compares all registered folders | Server | None |
| `WORK_MAX_FILE_BYTES` | 512 MiB | Largest single file to snapshot | Server | None |
| `WORK_MAX_TOTAL_BYTES` | 2 GiB | Total size to snapshot at once | Server | None |
| `WORK_MAX_ENTRIES` | 50,000 | Number of files to record at once | Server | None |
| `WORK_DIFF_MAX_BYTES` | 16 MiB | Largest file whose difference and content are shown | Server | None |
| `WORK_VERSION_CONNECTIONS` | `<work record state folder>/../../native-connections.json` | File defining the agent workspace's external table connections | Server | None |
| `STUDIO_BIN_<name>` | Found in the program folder's `tools\bin`, then on PATH, then in the default install locations | Executable path of `jj`, `dolt`, `git`, `gh`, `python` or `tailscale` (for example `STUDIO_BIN_JJ`). Used only if the file really exists | Server | Wins over every folder |
| `AGENTCHAT_TOOLS_DIR` | `<program folder>\tools` | Folder where `npm ci` and `npm run tools` put jj and Dolt (in its `bin`). The server looks in its `bin` first too. An absolute path, given the same to the install and to the server | Install script (`scripts/install-tools.js`), server | None |
| `AGENTCHAT_SKIP_TOOLS` | None | `1`: `npm ci` and `npm install` do not download jj and Dolt (nor do they when `CI` is set). `npm run tools` runs regardless | Install script | None |

For what the work record feature means, see [version-control.md](version-control.md). `src/server/cli-runtime.js` removes these 13 server-only variables from the child environment when launching a local turn.

- `WORK_VERSION_STATE_DIR`, `WORK_VERSION_AREA`, `WORK_VERSION_LIBRARY`, `NAS_CATALOG_DIR`
- `WORK_ALLOW_ANY_FOLDER`, `WORK_ALLOW_REMOTE`, `WORK_TRACK_ONLY`
- `WORK_ISOLATE_IMPORTS`, `WORK_ENABLE_FILE_JOURNAL`, `WORK_VERSIONS_DISABLE`, `WORK_ALLOW_TEMP_AUTO`
- `WORK_STUDIO_UI`, `AGENT_CHAT_LOOP_PID`

### 5-4. Model CLIs

| Name | Default | Meaning | Read by | When it overlaps |
|---|---|---|---|---|
| `CLAUDE_BIN` | The server checks `.local/bin/claude.exe` and `.local/bin/claude` under the home directory, then `claude` on PATH | Claude Code executable | Server, worker, `hooks/claude-mcp.js` | None |
| `CODEX_BIN` | The `codex.exe` of the global npm install if it exists, otherwise `codex` | Codex executable | Server, worker | None |
| `AGY_BIN` | `%USERPROFILE%\AppData\Local\agy\bin\agy.exe` if it exists, otherwise `agy` | Antigravity CLI executable | Server, worker | None |
| `AGENT_CHAT_CLI_RUNNER` | None | When set, every model CLI is started as `<this value> <executable> <arguments…>` (for running as a service) | Server | None |
| `AGENT_CHAT_JOB_TIMEOUT_MS` | 0 (no limit) | The starting value of one turn's time limit, in milliseconds. With 0 it runs until you press **Stop all** | Server | Once ⚙ **Turn time limit** is chosen, that value wins |
| `MCP_TOOL_TIMEOUT` | 1800000 (30 minutes) | MCP tool time limit passed to Claude turns. Long because of slow tools such as delegation | Passed by the server to Claude | None |
| `CLAUDE_AUTO_UPDATE` | None (on) | `0` turns off the once-a-day `claude update` | Server | None |
| `CLAUDE_UPDATE_CHECK_MS` | 600000 (10 minutes) | How often to check whether it is time to update | Server | None |
| `CLAUDE_UPDATE_START_MS` | Same as `CLAUDE_UPDATE_CHECK_MS` | Time from server start to the first check | Server | None |
| `CLAUDE_PROBE_START_MS` | 90000 (90 seconds) | Time from server start until it first finds out the Claude model name | Server | None |
| `CLAUDE_CONFIG_DIR` | Your home folder | Folder where the server reads `.claude.json` | Server | None |
| `CLAUDE_SESSIONS_DIR` | See below | Claude session file folder | Server (`claude-inbox.js`, `studio-rewind.js`) | None |
| `CODEX_SESSIONS_DIR` | `%USERPROFILE%\.codex\sessions` | Codex session folder read by work record rewind | Server (`studio-rewind.js`) | None |
| `AGY_PRINT` | None | `1` runs Antigravity in print mode instead of ACP. Approval cards and the window tools go away | Server | None |
| `AGY_ALLOW_CREDITS` | None | `1` does not block Antigravity's AI credits outside the subscription. Without it, the server asks to turn credits off, and if credits are on in the CLI settings, it does not start the turn | Server, worker | None |
| `AGENTCHAT_ALLOW_API_KEYS` | None (removed) | `1` keeps the API billing environment variables below and passes them to the CLIs | Server, worker | None |

- **API billing environment variables the server removes (16).** So that the CLIs do not bill an API account instead of your subscription login, the server removes the following variables from its own environment at startup (right after reading `option-a.local.json`). This happens whatever the way of running (`npm start`, `start:pc`, `lab`, NAS, running `live-view.js` directly), and the worker (`npm run worker`) removes the same variables when it starts. When it removed any, the console shows only the names, as `[ACC Studio] CLI가 구독 대신 API로 과금되지 않게 환경변수를 지웠습니다: …` ("removed environment variables so the CLIs are not billed via API instead of the subscription"); values are never printed.
  - OpenAI and Codex: `OPENAI_API_KEY`, `CODEX_API_KEY`
  - Anthropic and Claude Code: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_AWS_API_KEY`, `ANTHROPIC_FOUNDRY_API_KEY`, `ANTHROPIC_FOUNDRY_AUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`
  - Claude Code's cloud provider switches: `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_MANTLE`
  - Google and Gemini: `GEMINI_API_KEY`, `GOOGLE_API_KEY`
- The subscription sign-in tokens (`CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_ACCESS_TOKEN`), `*_BASE_URL` and `AZURE_OPENAI_API_KEY` are not removed. The server also cannot stop a CLI you signed in with an API key (a stored key, or `apiKeyHelper` or the `env` block in Claude Code's settings) ([operations.md](operations.md#billing-cautions)).
- `CLAUDE_SESSIONS_DIR` is read with a different meaning by two modules. `claude-inbox.js`, which puts other models' questions into a Claude turn, defaults to `~/.claude/sessions`; `studio-rewind.js`, for work record rewind, defaults to `~/.claude/projects`. Setting this variable makes one of them look in the wrong folder, so it is safer not to set it.
- The session folders the window's conversation list reads (`~/.claude/projects`, `~/.codex/sessions`) are always relative to your home folder, regardless of the variables above.

### 5-5. Automatic backup

| Name | Default | Meaning | Read by | When it overlaps |
|---|---|---|---|---|
| `NAS_BACKUP_DIR` | None | Extra backup location (absolute path). The file journal and automatic recording of individual edits exclude the folder supplied at startup for the lifetime of the server | Server | When set, this value is used instead of the extra location and encryption settings of the backup screen. Once you press **Save settings** on the backup screen, the screen settings win from then on |
| `NAS_BACKUP_ENCRYPT` | None | With `NAS_BACKUP_DIR`, `0` or `false` means no encryption. **Without it, backups are encrypted** | Server | Same as above |
| `BACKUP_PASSPHRASE` | None | The passphrase for encrypting with `NAS_BACKUP_DIR` (8 characters or more). Also the passphrase of the backup CLI | Server, backup CLI | The server uses this instead of the backup passphrase in the vault |
| `AGENTCHAT_NAS_BACKUP_DIR` | `<NAS root>/backups` | The extra location `start:pc` uses when it first creates the backup settings | Launchers | Not used if the backup settings file already exists |
| `NAS_DEFAULT_BACKUP_MOUNT` | `/backups` | The location the NAS launch uses when it first creates the backup settings | NAS | Not used if the backup settings file already exists |

- If you give only `NAS_BACKUP_DIR` without `BACKUP_PASSPHRASE`, encryption is on with no passphrase, so backups stop and the problem **Set a server backup passphrase of at least 8 characters.** is shown. To back up without a passphrase, also give `NAS_BACKUP_ENCRYPT=0`.
- After reading these three values, the server removes them from the environment, so the model CLIs it starts do not receive them.

### 5-6. PC launch (`start:pc`) and NAS

| Name | Default | Meaning | Read by |
|---|---|---|---|
| `AGENTCHAT_LOCAL_DATA` | `%USERPROFILE%\AppData\Local\agentchat-vcs-local` | Data root of `start:pc` | Launchers |
| `AGENTCHAT_NAS_ROOT` | None | Path where the NAS is connected. If that path really exists, materials and the catalog go on the NAS and the NAS becomes the extra backup location | Launchers |
| `NAS_DATA_DIR` | `<program folder>/nas-data` (Compose: `/data`) | Data root of the NAS launch | NAS |
| `TZ` | (Compose and Dockerfile: `Asia/Seoul`) | Container time zone | Docker |

For the rest of the Docker image and Compose file values (port mapping, volumes), see [cluster.md](cluster.md).

### 5-7. Cluster and worker

| Name | Default | Meaning | Read by |
|---|---|---|---|
| `CLUSTER_ROLE` | coordinator | `nas-coordinator` makes it act as the NAS coordinator (sends model turns to remote workers and opens the backup screen to remote windows) | Server; forced by NAS |
| `CLUSTER_TOKEN` | Server: random at every start / NAS: the vault value | Token a worker uses to attach to the coordinator | Server, NAS, worker |
| `CLUSTER_ADVERTISE_URL` | `http://127.0.0.1:<port>` or the address of the request | This server's address that workers use to fetch the work store | Server |
| `CLUSTER_COORDINATOR` | None | Coordinator address the worker attaches to (`--coordinator` wins) | Worker |
| `AGENTCHAT_WORKER_HOME` | `%USERPROFILE%\AppData\Local\agentchat-worker` | Worker settings, vault and PID folder | Worker |
| `AGENTCHAT_WORKER_LOG` | None (console) | Worker log file. Emptied and rewritten when it passes 2 MB | Worker |

### 5-8. Secret vault

| Name | Default | Meaning | Read by |
|---|---|---|---|
| `AGENTCHAT_MASTER_KEY_FILE` | `<parent of the work record state folder>/agentchat-secrets/master.key` (NAS: the container secret mount if present) | Vault master key file | Server, worker, NAS, vault CLI |
| `AGENTCHAT_VAULT_FILE` | `<work record state folder>/secrets.enc.json` | Encrypted vault file | Server |
| `VAULT_NEW_PASSWORD` | None | New password for `vault-cli.js set-password` | Vault CLI |
| `VAULT_SECRET_VALUE` | None | Value for `vault-cli.js set` | Vault CLI |

### 5-9. GitHub integration

| Name | Default | Meaning | Read by |
|---|---|---|---|
| `AGENTCHAT_GH_LIST` | `AI-Agents` | Name of the GitHub list that collects the repositories agents manage | Server |
| `AGENTCHAT_GH_TOPIC` | `agent-managed` | GitHub topic added to those repositories | Server |
| `AGENTCHAT_DISABLE_AUTO_PUSH` | None | `1` turns off auto-push regardless of project settings | Server |

For auto-push and the GitHub list, see [projects.md](projects.md).

### 5-10. Values provided by the operating system

The code reads these, but you never need to set them: `HOME`, `USERPROFILE`, `LOCALAPPDATA`, `APPDATA`, `ProgramFiles`, `PATH` (finding executables), `USERNAME` (on Windows, restricting the vault file so only that user can read it).

### 5-11. The side pane's terminal and browser

Values for the terminal and browser tabs of the [side pane](side-pane.md). The server reads them all, and they take effect after a server restart.

| Name | Default | Meaning | Read by | When it overlaps |
|---|---|---|---|---|
| `AGENT_CHAT_TERMINAL_PROVIDER` | None (automatic) | How terminals are started: `node-pty`, `codex`, `off`, or the path of a module that exports a provider (a fake PTY for tests, such as `tests/terminal/fake-pty.js`). Unset: node-pty when it is installed, else the Codex CLI (`CODEX_BIN`), else off | Server | None |
| `AGENT_CHAT_TERM_MAX` | 8 | How many terminals (your shells and models' commands together) may run at once | Server | None |
| `AGENT_CHAT_TERM_BUFFER` | 262144 | Recent output kept per terminal (characters) | Server | None |
| `AGENTCHAT_BROWSER` | None (on) | `off`, `0`, `false` or `no` turns off browser tabs and the models' `browser` tool | Server | When this turns it off, `AGENTCHAT_BROWSER_BIN` is ignored |
| `AGENTCHAT_BROWSER_BIN` | None (found automatically) | The browser program to use (Chrome, Chromium or an explicit override). If set to a file that does not exist, the feature is off. By default ACC Studio looks for Chrome, then Chromium on supported platforms | Server | None |
| `AGENTCHAT_BROWSER_MAX_TABS` | 6 | How many browser tabs may be open | Server | None |
| `AGENTCHAT_BROWSER_FPS` | 25 | At most how many pictures a second are sent (2 to 60) | Server | None |
| `AGENTCHAT_BROWSER_QUALITY` | 60 | JPEG quality of the pictures (20 to 95) | Server | None |
| `AGENTCHAT_BROWSER_IDLE_MS` | 180000 (3 minutes) | How long with no tab before the browser is closed | Server | None |
| `AGENTCHAT_BROWSER_SLEEP_MS` | 1800000 (30 minutes) | How long tabs may go unwatched and unused before the browser is closed and the tabs sleep | Server | None |

- Allowing terminal input and browser control from other devices is not an environment variable but a ⚙ **Side pane** setting (`sidePane.remoteTerminal`, `sidePane.remoteBrowser`) ([settings.md](settings.md#1-6-side-pane)).
- What is in use now shows in `terminal.provider` and `browser.name` of `GET /api/meta`.

## 6. Environment variables: internal values the server passes to turns

The server sets these when it starts a model CLI and the MCP servers and hooks inside it. They are not for you to set. When you use a CLI directly outside the server, they are empty.

| Name | Value set | Received by | Meaning |
|---|---|---|---|
| `AGENT_CHAT_PORT` | Server port | MCP (`agentchat-mcp.js`, `approval-mcp.js`), Antigravity hook | The address to call back to the window server. Without it, MCP assumes 47862 |
| `AGENT_CHAT_JOB` | Turn ID | MCP and hooks | Identifies the calling turn |
| `AGENT_CHAT_PROMPT_SOURCE` | Server-generated JSON | CLI record hooks | Identifies direct input, user forwards, assignments, AI messages and automatic turns. Never grants permission |
| `AGENT_CHAT_CONV` | Conversation ID | Hooks | To write the conversation into the shared record |
| `AGENT_CHAT_PROJECT` | The conversation's project ID | Hooks | To add only records of the same project |
| `AGENTS_PROJECT_MAP` | `<state folder>/project-map.json` | Hooks | Project map file. Without it, the hooks look at `<record folder>/state/project-map.json` |
| `AGENT_CHAT_AGENT` | The turn's model kind (`claude`, `codex`, `antigravity`) | git commit-msg hook | To credit that model as co-author on commits the model makes itself ([projects.md](projects.md) section 7.6) |
| `AGENT_CHAT_MODEL` | The turn's model (for example `claude-opus-5-5`) | git commit-msg hook | To put the model in the co-author name |
| `AGENT_CHAT_COMMIT_AUTHOR` | The author in ⚙ commit credit: `owner` (default) or `model` | git commit-msg hook | So that commits the model makes itself keep the chosen order |
| `AGENT_CHAT_COMMIT_OWNER` | The ⚙ commit owner (`Name <email>`) or empty | git commit-msg hook | To write this person as the owner instead of the repository setting |
| `AGENT_CHAT_COMMIT_CREDIT` | `0` if model credit is turned off, otherwise empty | git commit-msg hook | To leave out the model line |
| `AGENTS_HANDOFF_SKIP` | `1` | Hooks | Stops recording for helper calls such as titles, summaries and limit checks, and for worker runs |
| `AGENT_CHAT_SETTINGS` | `1` | MCP | Shows the `settings` tool to the model (only in turns the user sent) |
| `AGENT_CHAT_TERMINAL` | `1` | MCP | Shows the `terminal` tool to the model (in the same turns as `settings`, only when this PC can start a terminal) |
| `AGENT_CHAT_BROWSER` | `1` | MCP | Shows the `browser` tool to the model (in the same turns as `settings`, only when this PC has Chrome or Chromium) |
| `AGENT_CHAT_TURN_CONTEXT` | `1` | MCP | Shows the `turn_context` tool |
| `WORK_CONTEXT_INDEX` | `1` | MCP | Shows the `context_index` tool in folders with the work record on |
| `WORK_BRANCH_KEY` | Random key | MCP | Opens the `work_branch` tool and is attached to server requests |
| `WORK_CAP` | Random key | MCP | Opens the `work_version` tool in agent workspace turns |
| `AGENT_CHAT_MAX_WAIT` | `150` (Antigravity turns only) | MCP | Upper limit in seconds, so that long-waiting tools return "still in progress" in time on a CLI that cuts tool calls short |
| `AGENT_CHAT_LOOP_PID` | Process ID of the autostart loop | Server | Lets **Restart server** check that a loop exists to bring the server back. The loop script is not in the repository |
| `SHARED_TEST_DIR` | Set by the test suites | Server | Used only when testing with the fake CLI |

The internal tools the models use are in [agent-tools.md](agent-tools.md), and the MCP server setup is in [mcp.md](mcp.md).

## 7. option-a.local.json

If `<program folder>/option-a.local.json` exists, the server reads it at startup. The values of the `env` object in the file are put in as environment variable defaults. Every server launch reads it, whatever the way of running (`npm start`, `start:pc`, `lab`, NAS).

```json
{
  "env": {
    "WORK_VERSION_STATE_DIR": "D:/agentchat-local/handoff/state",
    "WORK_VERSION_AREA": "D:/agentchat-local/projects",
    "WORK_TRACK_ONLY": "1"
  }
}
```

- Environment variables that are already set are not overwritten. Values given in the shell, and values that `start:pc`, `lab` and NAS set beforehand (chapter 3), win.
- Empty strings and `null` are skipped. All values are turned into strings.
- You can put the port in as `PORT`, but a number argument wins.
- Backup settings (`NAS_BACKUP_DIR` and so on) can also go in this file. The server reads this file first and the backup values after.
- A file in the wrong format is silently ignored.
- It is in `.gitignore`, so it is not committed. It contains paths, so do not share it.

## 8. Configuration and state files

Folder names are for `npm start`. For the locations in other ways of running, see the table in chapter 3.

- `<record folder>` = the folder where `AGENTS_HANDOFF_LOG` is. By default `<program folder>/handoff`.
- `<state folder>` = `AGENTS_STATE_DIR`. By default `<record folder>/state`.
- `<work record state folder>` = `WORK_VERSION_STATE_DIR`. By default the same as `<state folder>`.

### 8-1. Program folder

| File or folder | What | Created by |
|---|---|---|
| `option-a.local.json` | Environment variable defaults (chapter 7) | You |
| `projects.local.json` | Seed of your project groups and conversation assignments (optional, ignored by git). Read only if it is in place before the server's first start. The format is in the header comment of `src/projects/local-seed.js` | You |
| `access/password.txt` | The access password for the password file method (first line). The `접속용 비밀번호/비밀번호.txt` of 1.3.0 and earlier is moved here on the first start ([security.md](security.md#password-file-method)). When you edit and save it, the server reads it again at once and signs out other devices | Server (randomly, on the first run with the password file method) |
| `access/README.txt` | Explains the file above (English, then Korean) | Server |
| `handoff/` | Record folder (8-2) | Server, hooks |
| `lab-data/` | All the data of `npm run lab` | Launchers |
| `nas-data/` | Data when the NAS launch is run outside Docker | NAS |
| `.agentchat-project.json` | File linking this repository as a registered project (project ID, catalog version, GitHub repository). Created by auto-push (in `.gitignore`) | Server |

### 8-2. Record folder

| File or folder | What |
|---|---|
| `handoff.jsonl` | The shared record. Every model's questions and answers pile up one line each. Moves on to a new file past 30 MB |
| `turn-files.jsonl` | List of files changed in each turn |
| `uploads/<date>/` | Files attached in the composer |
| `digests/<date>.md` | Daily digests |
| `helper/` | Working folder of helper calls such as titles and summaries (the OS temp folder if it cannot be created) |
| `skipped.log` | Turns the hooks skipped without recording |
| `state/` | State folder (8-3). The hooks also keep a per-session "how far I have read" marker here |

### 8-3. State folder

| File or folder | What | Backup |
|---|---|---|
| `webchat-sessions.json` | Most server-side settings: ⚙ settings, fixed instructions, conversation names, pinning, hiding, roles, auto review, schedules, teams, Codex **Always allow**, summaries and so on | Included |
| `webchat-logins.json` | Sign-in sessions of other devices | Excluded |
| `login-auth.json` | Hashes of the hash-method password and recovery codes | Excluded |
| `usage.jsonl` | Tokens, time and model for turns that report usage | Included |
| `usage-codex-children.jsonl` | Codex helper counters, model, time and a hash of the thread ID. Neither usage file expires | Included |
| `usage-limits.json` | The subscription limits each tool last reported | Included |
| `snapshots.json` | List of pre-turn snapshots (latest 2,000) | Included |
| `steps/` | Work step records of turns | Included |
| `project-map.json` | Project map read by the hooks | Included |
| `claude-models.json` | The model name the Claude CLI really uses, and the update history | Included |
| `context-windows.json` | The context window measured per Claude and Codex model (what context usage divides by), and when a `/context` check showed a model call | Included |
| `worker-models-cache.json` | Model lists reported by remote workers | Included |
| `merge-log.jsonl` | Record of merging or splitting conversations (for reverting by hand) | Included |
| `records-migration-report.md` | Result of the past work record correction | Included |
| `turn-context.sqlite`, `projects.sqlite` | Turn context and project stores created only when the work record feature is off | Excluded (automatic backup is off then too) |
| `isolated-imports/` | Empty session folders used instead when `WORK_ISOLATE_IMPORTS=1` | Excluded |
| `browser-profile-chrome/` | Dedicated Chrome profile for side pane tabs. ACC Studio keeps the old `browser-profile/` directory and does not import Edge sign-ins | Excluded |

The "Backup" column says whether automatic backup includes the file as a conversation record. The rule in the code: it takes the `.json`, `.jsonl`, `.md` and `.txt` files directly under the state folder plus `steps/`, and leaves out files named `webchat-logins.json`, `login-auth.json`, `secrets.enc.json`, `master.key`, `webchat-token.txt`, `password.txt` and `비밀번호.txt` (its name up to 1.3.0). From the record folder it takes `handoff.jsonl`, `uploads/`, `digests/` and `imported/` (not `turn-files.jsonl`, `skipped.log` or `helper/`). The work record DB is included separately. For details, see [backup.md](backup.md).

### 8-4. Work record state folder

| File or folder | What |
|---|---|
| `work-versions.sqlite` (with `-wal`, `-shm`) | Work record DB: per-turn changes, file contents, turn context, project registry |
| `backup-settings.json` | Backup screen settings (locations, retention rules, encryption, NAS account name). No passphrases inside |
| `secrets.enc.json` | The secret vault. `cluster.token`, `backup.passphrase` and `nas.password` are each encrypted |
| `nas-catalog/` | Project catalog (when `NAS_CATALOG_DIR` is not set) |
| `projects/` | Workspace and branch folders (when `WORK_VERSION_AREA` is not set) |
| `../agentchat-secrets/master.key` | Vault master key. Kept outside the state folder. If you lose this file, the vault cannot be opened |
| `../../native-connections.json` | External table connection definitions (only if present) |
| Default backup location `backups/` | `…/backups` when the state folder is `…/handoff/state`. `agentchat-backup/store`, `points` and `full` are created inside |

### 8-5. Worker folder

Under `AGENTCHAT_WORKER_HOME`, the worker creates `config.json` (coordinator address, name, number of concurrent jobs, vault paths; no token), `state/` (this PC's vault, a copy of the cluster token) and `worker.pid`. Jobs run in `agentchat-worker-ephemeral` in the OS temp folder and are deleted when they end.

### 8-6. Inside a project folder

| File | What |
|---|---|
| `work-context.json` | Project definition: `project_id`, per-model instructions `agents` (model name → text), `workflow` (text), reference materials `materials`, `catalog_version`, `definition_revision`. Up to 64 KiB. A folder with this file is recorded even without registration |
| `.agentchat-project.json` | Registered project link (same as 8-1) |
| `.git/refs/agent-chat/*` | Pre-turn snapshots (when the folder is a git repository) |
| `.agents/handoff.jsonl` | Where the hooks write for a while when they cannot write to the central record folder. Merged into the central record later |

### 8-7. Files the server reads on each CLI's side

Files the server only reads and never changes.

| File | What it is used for |
|---|---|
| `~/.claude/projects/` | Shows Claude sessions made outside the window in the conversation list |
| `~/.claude.json` (`CLAUDE_CONFIG_DIR`) | The subscription usage cache the Claude CLI leaves (limits display) |
| `~/.codex/sessions/`, `~/.codex/session_index.jsonl` | Codex session list and Codex limits |
| Executable selected by `CODEX_BIN` | Reports models and supported efforts through `model/list` |
| `~/.gemini/antigravity-cli/settings.json` | Antigravity tool pre-approval rules, credit settings |
| `~/.gemini/config/config.json` | AI credit setting of the Antigravity app |

`~` is `%USERPROFILE%`. With `npm run lab`, the server looks under `<state folder>/isolated-imports` instead of `~/.claude/projects` and `~/.codex/sessions`.

## 9. Hook settings on the CLI side

The hooks in the `hooks/` folder run when each CLI starts and ends a turn: they write the shared record (`handoff.jsonl`) and add other models' recent records. They make the same record appear whether a turn was sent from the window or the CLI was used directly. For how it works, see [how-it-works.md](how-it-works.md).

| Hook file | Run as | For |
|---|---|---|
| `hooks/handoff.js` | `node handoff.js --agent <claude\|codex> --event <start\|prompt\|stop>` | Claude Code, Codex |
| `hooks/handoff-agy.js` | `node handoff-agy.js <session-start\|pre-invocation\|stop>` | Antigravity |
| `hooks/handoff-project.js` | Loaded by the two hooks above | Must be copied along with them |

- **This repository has no install script that registers the hooks in each CLI.** The server does not create or edit hook settings files either. You have to put the commands above into each CLI's hook settings yourself.
- The code comment gives `~/.gemini/config/hooks.json` as the location of the Antigravity hook settings. The location and format of the Claude Code and Codex hook settings files could not be confirmed from the code. Registration examples from the author's environment are in [getting-started.md](getting-started.md#registering-hooks-shared-record); beyond that, follow each CLI's documentation.
- The folder the hooks write records to is `AGENTS_HANDOFF_DIR`, otherwise `../handoff` next to the hook files (that is, `<program folder>/handoff`). With a launch that moves the record folder, such as `start:pc`, if you use a CLI directly outside the window, the hooks do not inherit the environment variable and write to `<program folder>/handoff`.
- CLIs that the server starts from the window get the MCP servers (`agentchat-mcp.js`, `approval-mcp.js`) through command arguments. This does not change the CLI settings files ([mcp.md](mcp.md)).

## 10. Files you must not commit

`.gitignore` blocks the following. These files hold passwords, tokens, keys and paths on the user's PC.

- Secrets: `/access/`, `password.txt`, `접속용 비밀번호/`, `비밀번호.txt`, `webchat-logins.json`, `webchat-token.txt`, `login-auth.json`, `worker-models-cache.json`, `cluster-token.txt`, `native-connections.json`, `credentials.json`, `auth.json`, `secrets.enc.json`, `agentchat-secrets/`, `backup-settings.json`, `option-a.local.json`, `master.key`, `*.agbackup`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.crt`
- Records and data created while running: `handoff/`, `lab-data/`, `nas-data/`, `nas-deploy/data/`, `nas-deploy/.env`, `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`, `*.db`, `*.log`, `*.bak*`, `backups/`, `deploy/data/`, `deploy/backups/`
- Personal operation notes and environment-specific launchers: `README.local.md`, `acc-studio-open-proxy.cmd` (the author's launcher for outside access; its name up to 1.3.0, `통합대화창 열기(외부망).cmd`, too), `*.local.*` (including `projects.local.json`), `*.private.*`, `*-local.json`
- The project link file auto-push writes: `.agentchat-project.json`
- Dependencies and OS files: `node_modules/`, `.DS_Store`, `Thumbs.db`

`.agentchat-project.json` is in this repository's `.gitignore`, so it is not committed. Auto-push writes this file in every registered project folder and commits it along unless that repository ignores it. It contains the GitHub repository name (`owner/repo`), so if the repository is public, add the file to that repository's `.gitignore`. Before pushing, you can run `npm run check` to check for secrets and personal information.

## Related documents

- [settings.md](settings.md) — every setting you change on screen
- [getting-started.md](getting-started.md) — installation and first run
- [how-it-works.md](how-it-works.md) — how the shared record and the hooks work
- [security.md](security.md) — sign-in methods, outside access, secret vault
- [backup.md](backup.md) — automatic backup and restore
- [cluster.md](cluster.md) — multi-device cluster and NAS Docker
- [mcp.md](mcp.md) — MCP server setup
- [agent-tools.md](agent-tools.md) — internal tools the models use
- [operations.md](operations.md) — operations and troubleshooting

## Source code

- `package.json` — npm scripts, `engines`
- `src/server/launch-guard.js` — Node version check, the API billing environment variables it removes (`BILLING_ENV`), `AGENTCHAT_ALLOW_API_KEYS`
- `src/projects/local-seed.js` — `projects.local.json`, `AGENTCHAT_PROJECTS_SEED`
- `scripts/run-all-tests.js`, `scripts/docs/check.js`, `scripts/docs/embed.js` — `npm run test:all`, document tools
- `bin/server.js`, `bin/option-a.js`, `bin/lab.js`, `bin/worker.js`, `bin/backup.js`, `bin/gateway.js`, `bin/ops-health.js` — launch commands and the values each way of running sets
- `deploy/start-nas.js`, `deploy/vault-cli.js`, `deploy/docker-compose.yml`, `deploy/Dockerfile` — NAS launch, vault CLI, container values
- `src/server/live-view.js` — Server environment and state file paths
- `src/server/server-listeners.js` — `PORT`, `LIVE_VIEW_HOST`, `LIVE_VIEW_PROXY`, `AGENTCHAT_TUNNEL_PORT`
- `src/server/cli-runtime.js` — Environment passed to model CLIs (`cleanChildEnv`)
- `src/server/cli-runtime.js`, `src/server/cli-command.js`, `src/server/claude-inbox.js`, `src/server/chat-page.js` — `AGENT_CHAT_CLI_RUNNER`, `CLAUDE_SESSIONS_DIR`, `WORK_ISOLATE_IMPORTS`
- `src/backup/backup-automatic.js`, `src/backup/backup-state.js`, `src/backup/backup-incremental.js` — backup environment variables, backup CLI, default backup location
- `src/auth/secret-vault.js`, `src/auth/login-auth.js` — locations of the vault, backup settings and sign-in files
- `src/versions/work-versions.js`, `src/versions/work-diff.js`, `src/versions/file-journal.js` — work record environment variables, `work-context.json` format
- `src/studio/ops/studio-bins.js`, `src/studio/db/studio-tables.js`, `src/studio/core/studio-rewind.js`, `src/studio/vcs/studio-catalog.js`, `src/studio/ops/studio-gateway.js`, `src/studio/ops/studio-ops-health.js` — executable paths, external table connections, session folders, GitHub integration, helper commands
- `src/cluster/cluster-coordinator.js`, `src/cluster/worker-agent.js` — cluster environment variables
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js`, `hooks/agentchat-mcp.js`, `hooks/approval-mcp.js`, `hooks/claude-mcp.js` — environment variables read by the hooks and MCP
- `scripts/privacy-check.js` — privacy check arguments
- `.gitignore` — list of files kept out of commits
