# Multi-device cluster and NAS Docker

**English** | [한국어](../ko/cluster.md)

> As of 2026-12-11 · v1.5.0

The cluster connects other PCs or laptops as "workers" so that the server can run jobs on those devices. Its main use is a setup where a NAS runs the server around the clock in Docker and hands the actual model runs to a PC worker that is switched on. You do not need it when you use a single PC.

**For a new installation or a migration from a working PC server**, read [Central NAS setup and rollback](nas-central.md) first. The timeouts, missing-worker behaviour and deployment commands below describe the legacy cluster. The new mode keeps requests on the NAS while it waits for an eligible PC.

## Contents

- [What the cluster does](#what-the-cluster-does)
- [How the coordinator works](#how-the-coordinator-works)
- [The /cluster screen](#the-cluster-screen)
- [Connecting a worker](#connecting-a-worker)
- [How jobs are sent and results come back](#how-jobs-are-sent-and-results-come-back)
- [NAS Docker setup](#nas-docker-setup)
- [Git Smart HTTP and WebDAV](#git-smart-http-and-webdav)
- [What is confirmed and what is not](#what-is-confirmed-and-what-is-not)
- [Related documents](#related-documents)
- [Source code](#source-code)

## What the cluster does

There are two parts.

- **Coordinator**: the side that registers workers and hands out jobs. It is not a separate program; every AgentChat server (`src/server/live-view.js`) has one inside (`src/cluster/cluster-coordinator.js`). A server started on a PC has the role name `coordinator`, and a server started in NAS Docker has `nas-coordinator`.
- **Worker**: a process you start on another device with `npm run worker` (`bin/worker.js`). It connects to the coordinator, reports the CLIs and tools installed on its device, runs the jobs it receives on that device and sends the results back (`src/cluster/worker-agent.js`). A worker has no screen.

What it is used for depends on the coordinator's role.

| Coordinator | Conversation turns | What workers do |
|---|---|---|
| PC server (`coordinator`) | Always run with this PC's CLI. Never handed to a worker | The fan-out test on the `/cluster` screen, jobs sent through the cluster API, and workspace workflow steps told to use the cluster |
| NAS server (`nas-coordinator`) | The container has no CLIs, so turns are handed automatically to an online worker that has that model | Everything above, plus every conversation turn |

With a single PC there is no reason to start a worker. The server works the same without workers, and the `/cluster` screen only shows "No remote worker PCs connected yet".

## How the coordinator works

- **Registration and liveness.** At start, a worker sends its details (host name, OS, CPU count, memory, Tailscale address, installed CLIs, tools, model list, concurrent job limit) with `POST /api/cluster/register`. After that it sends a `heartbeat` every 10 seconds. The coordinator marks a worker it has not heard from for 45 seconds as `offline`.
- **Picking up jobs.** A worker asks "is there a job for me?" with `POST /api/cluster/poll`; if there is none, the coordinator holds the request and waits (long polling, 8 seconds by default on the worker, limited to 0.5–30 seconds by the server). If a job is assigned in the meantime, it answers at once. Because the worker opens the connection to the coordinator, the coordinator never needs to connect to the worker.
- **Assignment rule (`pickWorker`).** Candidates are workers that are online, have room under their concurrent job limit, are the named worker (`targetWorker`) if one is named, and have the required model (`requireAgent`) and tools (`requireTools`). Among them it picks the one with the lowest load ratio (running jobs ÷ limit, or ÷ CPU count when there is no limit); on a tie, the one with the larger "CPU count × 1000 + free memory (MiB)".
- **Jobs of a lost worker.** When a worker shuts down normally and sends `unregister`, the jobs assigned to it or running on it go back to waiting. When it goes `offline` because it stopped reporting, the jobs it had not picked up yet (assigned only) go back to waiting, and a job that was already running fails at once, so that it never runs twice and the waiting side hears about it (since 1.5.0; before, it stayed running). Only the worker a job is assigned to can report it done, and only once.
- **Records.** The worker and job lists are kept only in server memory. They are empty after a server restart, and workers register again automatically. The screen shows up to the last 50 jobs.
- **Token.** The APIs that workers on other devices call (`register`, `heartbeat`, `unregister`, `poll`, `complete`, `stream`, `approval`) and `/work-git/` need an `X-Cluster-Token` header (or `Authorization: Bearer`) equal to the coordinator's token. Requests from the same PC (127.0.0.1) are accepted without a token. The coordinator's token is set as follows.
  - PC server: the value of the environment variable `CLUSTER_TOKEN` at start, if present; otherwise **a random value made fresh at every start**. This random value is never saved or shown anywhere. So to attach a worker on another device to a PC server, you must set `CLUSTER_TOKEN` when you start the server (from reading the code).
  - NAS server: `deploy/start-nas.js` reads `cluster.token` from the vault, or makes one once and saves it in the vault. It stays the same across container restarts.

## The /cluster screen

Open it with **Tools ▾** → **Multi-device cluster · NAS · projects** in the chat window header, or at the address `/cluster`. It opens if you opened it on this PC, or on another device if you are signed in and `WORK_ALLOW_REMOTE=1` (the default). The headings below are the screen text as it is.

<p align="center">
  <img src="../images/en/dark/cluster-overview.png" alt="The /cluster screen with one worker connected" width="100%">
</p>

*On the left are the coordinator status, native engines and Tailscale peers; the main area has the worker connection command and the card of the connected worker. Host names and addresses are demo values. Each part is explained in the [screen guide](screens.md#multi-device-cluster).*

**Left column**

- **Coordinator status**: this server's host name and role (`coordinator` or `nas-coordinator`), OS, number of CPU cores, free memory, and "n workers online · total CPU · total free RAM".
- **Native engine**: the list of executables found on this server. Installed ones show `✓` and the version; missing ones show `×` and "Not installed".
- **Tailscale peers**: reads `tailscale status --json` on this server and shows itself and its peers (online `●`, offline `○`). Without the Tailscale CLI it shows "Tailscale CLI not installed".
- **Refresh** button: reloads the whole screen. The screen does not refresh by itself.

**Main area**

- **Connected compute worker devices (0-token GUI)**
  - The box at the top shows the worker connection command. It has the form `node bin/worker.js --coordinator http://<address>:<port> --token <CLUSTER_TOKEN> --max-jobs 4`; the address is the Tailscale address if there is one, otherwise the address you opened the screen with. In a window opened on this PC the real token is filled in; in a window opened on another device the slot shows the literal text `<CLUSTER_TOKEN>`. The note below the command says which. A server started without `CLUSTER_TOKEN` warns that its token changes at every restart.
  - Below it come the worker cards, one per worker: "● host name (worker id)", "OS · Tailscale address · CPU · free RAM · active n/limit (0 means unlimited)", "Model CLI: … · tools: …".
  - The collapsed **Test multi-device parallel fan-out (uses no tokens)**: choose a runtime (Node.js or Python), write one script per line and press **Run in parallel on connected workers**; each line becomes one job (`compute`), spread over the connected workers. No model is called, so no subscription usage is spent. The result JSON appears in the box below and "Distributed run done: succeeded/total (workers used: …)" shows on the status line. Without an online worker it gives an error.
- **GitHub list for agents (`AI-Agents`) · topic (`agent-managed`)**: manages a GitHub star list and topic with this server's `gh` sign-in. Details are in [projects.md](projects.md).
- **Register real projects · unique code (project_id) · GitHub/NAS links**: registers a project folder as a target of the work record and auto-push. Auto-push and public repository permission are turned on per project in the registered list below, and the same row shows the last auto-push result. See [projects.md](projects.md#7-auto-push).

  <p align="center">
    <img src="../images/en/dark/cluster-project-autopush.png" alt="A project row in the /cluster registered list: auto-push on, push to public repositories allowed, forbidden words box, last auto-push succeeded" width="100%">
  </p>

- **Existing project cleanup analyzer (read-only preview)**: only reads a folder and sorts it into code, materials to split off, and old version and duplicate candidates. The design is in [design/work-versions.md](design/work-versions.md).
- **Recent distributed jobs**: shows the last 20 jobs as "[status] name · worker host · created". The status is `queued`, `assigned`, `running`, `done` or `failed`.

## Connecting a worker

A device used as a worker needs a copy of this repository, Node.js 24 or later, and the CLIs it will run on that device (signed in). At start, the worker looks for `claude`, `codex`, `agy` and `git`, `jj`, `dolt`, `gh`, `python`, `node`, `tailscale` on the PATH and in the default install locations (the program folder's `tools\bin` included) and reports them to the coordinator. It reads the Codex model list from its configured CLI using `model/list` and the Antigravity model list with `agy models`, and sends them. When workers offer the same Codex model, the coordinator combines their supported efforts and gives preference to a worker that offers the requested model and effort.

```powershell
# First time — method A: give the token directly
npm run worker -- --coordinator http://<coordinator address>:47862 --token <cluster token> --max-jobs 3

# First time — method B: read the token from the vault on the NAS share (no copying of the token)
npm run worker -- --coordinator http://<NAS address>:47862 `
  --vault-state <NAS share>\…\data\handoff\state `
  --master-key <NAS share>\…\agentchat-secrets\master.key

# From the second time on
npm run worker
```

| Argument | Meaning |
|---|---|
| `--coordinator <address>` | Coordinator address. The environment variable `CLUSTER_COORDINATOR` also works. Once given, it is saved in the config file |
| `--token <value>` | Cluster token. The environment variable `CLUSTER_TOKEN` also works |
| `--vault-state <folder>`, `--master-key <file>` | The vault holding the token (the coordinator's state folder) and its master key |
| `--name <name>` | The name shown to the coordinator. Defaults to the device's host name |
| `--max-jobs <number>` | Number of jobs taken at once. `0` or `unlimited` means unlimited (default) |
| `--replace` | If a worker is already running, stop it and start a new one. Without this it prints "already running" and exits |

The token is looked up in this order.

1. If `--token` or `CLUSTER_TOKEN` is given, that value is used and saved, encrypted, in this device's local vault.
2. Otherwise it is read from the vault given by `--vault-state` (master key from `--master-key`). The value read is also copied, encrypted, into the local vault, so that the next run works even right after boot when the NAS share is mounted late.
3. If there is still nothing, it is read from the local vault.

The token is never written to a file in plain text. The worker writes the files below. The worker folder is `AGENTCHAT_WORKER_HOME`, or `%LOCALAPPDATA%\agentchat-worker` if that is not set.

| File | Contents |
|---|---|
| `<worker folder>\config.json` | Coordinator address, name, concurrent job count, vault paths (no token) |
| `<worker folder>\state\secrets.enc.json` | Local vault (token ciphertext) |
| `<worker folder>\agentchat-secrets\master.key` | Master key of the local vault (created if missing) |
| `<worker folder>\worker.pid` | Prevents running twice |
| `%TEMP%\agentchat-worker-ephemeral\` | Working folder. Jobs that fetch a repository make a temporary folder in here and delete it when done |
| The file set in `AGENTCHAT_WORKER_LOG` | If set, the log is appended to this file (emptied when it passes 2 MB) |

Like the server, the worker removes the API billing environment variables (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `CODEX_API_KEY` and so on) at start, so the CLIs it starts are not billed to an API key instead of the subscription. With `AGENTCHAT_ALLOW_API_KEYS=1` it leaves them alone ([operations.md](operations.md#billing-cautions)).

The worker does not exit when the coordinator goes down or the network drops; it keeps trying to reconnect (starting at 1.5 seconds, at most every 5 seconds). When the coordinator comes back, the worker registers again automatically.

## How jobs are sent and results come back

There are two kinds of job.

- **`compute`**: runs a script or an allowed executable. With `payload.script` and `payload.runtime` (`node` or `python`) the script is written to a file and run; with `payload.bin` and `payload.args` that executable is run. Allowed executables are only `node`, `python`, `py`, `pytest`, `git`, `jj` and `dolt`. The time limit is 1 minute by default and 5 minutes at most.
- **`agent`**: runs one model turn with that device's CLI.

There are four ways to create a job.

1. **Conversation turns on a NAS server (automatic).** A turn sent on a NAS server becomes an `agent` job and goes to a worker when the container lacks that CLI. If no online worker has that model, it fails at once with "No online PC worker that can run the "…" model is connected". Details follow below.
2. **The fan-out test on screen.** The fan-out box in `/cluster` calls `POST /api/cluster/fanout`. With two or more workers it names a worker for each job in turn to spread them evenly.
3. **Calling the API directly.** There are `POST /api/cluster/dispatch` (one job; by default waits until it ends, up to 5 minutes) and `POST /api/cluster/dispatch-agent` (one model job). No screen button calls `dispatch-agent`. Both need the `X-Agent-Chat: 1` header.
4. **Workspace branches.** When a turn or workflow step running in a branch copy (workspace) goes to a worker, the repository address (`/work-git/…`) and the branch name are sent with it. For this path see [Git Smart HTTP and WebDAV](#git-smart-http-and-webdav) below.

Results come back like this.

- When a job ends, the worker sends success and the result (standard output, answer, changed files, pushed branch) with `POST /api/cluster/complete`.
- Model jobs that need live display gather CLI output lines and send them with `POST /api/cluster/stream` every 150 ms (or every 10 lines). The coordinator feeds these lines into the same parser (`handleLine`) as a turn run on this PC, so answer pieces and work steps show on screen in exactly the same way. With `deferFinish`, a result line is stored in `job.remoteTerminal`. The coordinator finishes the turn after the worker reports completion. Output arriving after the job has finished is ignored.
- When an approval is needed, the worker asks with `POST /api/cluster/approval`; the coordinator shows an approval card on screen and sends the answer back. Before asking, the worker sends the output lines it has gathered so the order stays right.

**What is different when a NAS server sends a conversation turn to a worker** (from reading the code):

- Sessions are not continued on the worker. The coordinator assigns a random session number, and for a continuing turn it puts the recent record of this conversation (within 12,000 characters of the shared record) in front of the prompt as `[Earlier record — …]`.
- The worker's CLI run gets only the approval bridge, not the window tools (`agentchat`). So a turn that ran on a worker cannot use window tools such as `send_to_conversation` and `delegate`.
- The worker runs the CLI with `AGENTS_HANDOFF_SKIP=1` so that the hooks on that device do not record. Instead, for a successful turn the coordinator writes the request and answer directly into the shared record on the NAS. A failed turn is not kept in the shared record.
- Working folder: without a repository address, the default is the worker's temporary working folder. If the worker was started with `--vault-state <…\handoff\state>`, the folder two levels above it is taken as the NAS data folder, `/data/...` paths inside the container are mapped to the same place on the NAS share, and the CLI runs in that folder. In that case the NAS project files are changed directly through the share.
- The coordinator waits up to 10 minutes for a conversation turn job and sends the same 10 minutes as the time limit. The upper limit a worker accepts is 15 minutes.
- `src/server/model-catalog.js` looks for Codex and Antigravity models on a NAS coordinator by checking connected workers, the last saved worker list (`worker-models-cache.json`), local models and the built-in list in order. A PC tries local models first, followed by connected workers and the saved worker list. On a NAS server all three agents show as "available".

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant N as NAS coordinator
    participant W as PC worker
    participant C as CLI on the PC

    W->>N: register (CLIs, tools, model list)
    loop every 10 seconds
        W->>N: heartbeat
    end
    B->>N: POST /api/send
    N->>N: no CLI → create agent job
    W->>N: poll (long polling)
    N-->>W: job (prompt, permission, model)
    W->>C: run CLI (AGENTS_HANDOFF_SKIP=1)
    loop while running
        C-->>W: output lines
        W->>N: stream (batch of lines)
        N-->>B: SSE job.text · job.step
        opt approval needed
            W->>N: approval
            N-->>B: approval card
            B->>N: allow or deny
            N-->>W: answer
        end
    end
    W->>N: complete (answer, result)
    N->>N: write request and answer to handoff.jsonl, finish the work record
    N-->>B: SSE job.done
```

## NAS Docker setup

It lives in the `deploy/` folder. The server (coordinator) and all records run on the NAS; the workers and CLIs run on the PCs.

| Where | What |
|---|---|
| NAS container | The server (`deploy/start-nas.js` → `src/server/live-view.js`), the screens, the shared record, the state folder, the work record DB, the materials library, the NAS catalog, automatic backup, the sign-in hash, the vault |
| Outside the NAS container (same NAS) | The master key folder `agentchat-secrets` (mounted read-only into the container) |
| PC | The worker (`bin/worker.js`), the Claude, Codex and Antigravity CLIs and their sign-ins |

**NAS coordinator behavior (`CLUSTER_ROLE=nas-coordinator`).** Conversation turns run on workers. With `WORK_ALLOW_REMOTE=1`, signed-in users on other devices can view backup and vault status, change settings and run a backup immediately. The same checks apply to the create, verify and restore API.

**Compose file (`deploy/docker-compose.yml`).** Service name `agentchat-nas`, container name `agentchat-vcs`, `restart: always`, port `47862:47862`. It adds `LIVE_VIEW_PROXY=1` (behind a reverse proxy), `WORK_ALLOW_REMOTE=1` and `NAS_DEFAULT_BACKUP_MOUNT=/backups` to the environment. The volumes are the three below, with paths relative to the folder of the compose file.

| Relative to the compose file | Inside the container |
|---|---|
| `./data` | `/data` |
| `./backups` | `/backups` |
| `../agentchat-secrets` | `/run/secrets/agentchat` (read-only) |

The compose file's `build.context` is `..` and its `dockerfile` is `deploy/Dockerfile`. In other words, it assumes the compose file sits inside the repository's `deploy/` folder and puts the whole repository into the image. Used as it is, `data` and `backups` must be under `<repository>/deploy/` and the master key folder at `<repository>/agentchat-secrets`.

**Start sequence (`deploy/start-nas.js`).**

1. Creates `projects`, `handoff`, `handoff/state`, `materials`, `nas-catalog`, `access` and `pending` under `/data`, and puts an empty `handoff.jsonl` and default settings there. If `projects` has no folder at all, it creates `projects/default` (with `work-context.json`) and uses it as the default working folder.
2. Reads `cluster.token` from the vault; if missing, makes one and saves it (if the environment variable `CLUSTER_TOKEN` is set, that value is saved).
3. If there is no sign-in password hash, it saves the hash of `LIVE_VIEW_TOKEN` (6 characters or more) if set, otherwise of a random value. Nobody knows the random value, so you must set the password from the container terminal (step 4 of the install order below).
4. If `/backups` exists and there are no backup settings, `/backups` becomes this container's default backup location (no encryption).
5. After filling in the environment variables, it starts the server with `live-view.js <port> --lan`. Sign-in is always in one-way hash mode.

**What is different on a NAS server (`CLUSTER_ROLE=nas-coordinator`).** Besides handing conversation turns to workers, it also lets other signed-in devices view the backup status and change its settings (a PC server allows this only from a window opened on that PC).

**Materials library and NAS catalog.**

- **Materials library** (`WORK_VERSION_LIBRARY`, `/data/materials` in the container): a place that keeps a project's large reference materials apart from the code folder. When a tracked folder's `work-context.json` points to materials, the server puts that list in front of the prompt.
- **NAS catalog** (`NAS_CATALOG_DIR`, `/data/nas-catalog` in the container): a single file, `catalog-registry.json`. For each project unique code (`project_id`) it records the name, GitHub repository, whether auto-push is on, the folder and materials paths on each device, and the version of the materials bundle. It is meant to link the same project by its unique code even when it sits at a different path on each device. It is updated when a project is registered.
- If you start a PC with `npm run start:pc` and give `AGENTCHAT_NAS_ROOT`, these two are placed on the NAS side (`<NAS>/data/materials`, `<NAS>/data/nas-catalog`). In that case the PC server is not connected to the NAS as a coordinator; it just uses the NAS folders as files.

**Install order summary.** This is a shortened version of the order in [deploy/NAS-install-guide.md](../../deploy/NAS-install-guide.md) (that guide was corrected against the code on 2026-12-09). It was not checked by actually installing on a NAS.

1. Put a full copy of the repository on the NAS. Use the repository's `deploy/docker-compose.yml` in place as the compose file (its build path is `..`, so it is right only when it is inside `deploy/`).
2. Create the master key first. The compose file mounts the key folder read-only, so the container cannot create a key (from reading the code). Where Node is available, you can create it with `node deploy/vault-cli.js init-key --master-key <repository>/agentchat-secrets/master.key`.
3. Create a project in Container Manager or similar, build and start it. Once the status is `healthy`, it opens at `http://<NAS address>:47862/`. `/versions`, `/cluster` and `/backup` open too. `/versions/studio` is closed by default and returns 404.
4. In the container terminal, set the sign-in password with `node /app/deploy/vault-cli.js set-password`. The first time, a single-use recovery code is shown once. Check the state with `node /app/deploy/vault-cli.js status`.
5. Connect a worker on each PC ([Connecting a worker](#connecting-a-worker)). To read the token from the vault through the NAS share on a PC, give `<share>\…\data\handoff\state` to `--vault-state` and `<share>\…\agentchat-secrets\master.key` to `--master-key`.

Passwords and the vault are covered in detail in [security.md](security.md).

## Git Smart HTTP and WebDAV

Both are part of the agent workspace (branch copy) feature. They are not features you use directly in the chat window.

**Git Smart HTTP (`/work-git/<64-character hash>.git/…`).** Serves the `project-git/<hash>.git` repository in the work state folder over git's HTTP protocol. It accepts both fetching (`git-upload-pack`) and pushing (`git-receive-pack`).

- Who uses it: remote workers. When a turn or workflow step running in a branch copy is sent to a worker, the coordinator publishes the workspace to this repository (`git.publish`) and puts the address and branch (`tasks/<branch id>`) in the job. The worker fetches shallowly with the `X-Cluster-Token` header (`git clone --depth 1`), runs the CLI, and if anything changed, commits and pushes to an `inbox/<name>` branch. The coordinator brings that branch into the workspace and applies it to the working folder. Read-only and plan turns do not push.
- Remote workers use the cluster token to access Git. A signed-in window can access Git on this PC or when `WORK_ALLOW_REMOTE=1`. `/work-mount/` follows the access rules for a signed-in window.
- The address the coordinator gives workers is `CLUSTER_ADVERTISE_URL` if set, otherwise `http://127.0.0.1:<port>`. If the address a worker receives is 127.0.0.1 and its own coordinator address is not, the worker replaces it with the coordinator address.

**WebDAV (`/work-mount/<token>/`).** Serves one open branch of the workspace as a file tree. It accepts `OPTIONS`, `PROPFIND`, `GET`, `HEAD`, `PUT` and `DELETE`. The token in the address is made separately for each branch and expires after 8 hours.

- Who uses it: this link is made only by the "mount" action (`op: mount`) of the workspace screen. That screen and its API are now closed by default (open only with `WORK_STUDIO_UI=1`), so in a normal run there is no way to make a mount link. No place in the model tools that calls this action was found.

## What is confirmed and what is not

**What the tests cover.** These are what the repository's test code covers. The tests were not run again while writing this document.

- `tests/nas-coordinator-test.js`
  1. Whether the NAS `vault-cli` and the worker store the cluster token and sign-in details without plain text
  2. Whether a NAS coordinator without CLIs hands conversation turns to an online PC worker, the error text when there is no worker, whether the model list the worker sent and the default model and effort are passed on, and whether the work steps, shared record and conversation list record it (the worker uses a fake runner)
  3. One-way hash sign-in, password change and recovery code on the NAS
  4. Whether workers reattach after the NAS restarts, and whether they fall back to the local vault when the NAS share is missing
  5. Whether approval cards of remote worker turns reach the screen for Claude, Codex and Antigravity alike
- `tests/full-upgrade-test.js`: attaches two real workers over HTTP and fans out four `compute` jobs to check that both workers are used, that the remaining worker gets jobs after one is stopped, and that a real `git clone` and `git push` work through `/work-git/`. It runs only on a PC with jj, dolt and python installed, and `npm run test:all` skips it when any of the three is missing.
- `tests/system-completion-test.js` also tests with an attached worker (its individual items were not read).

These tests use a fake runner instead of real model CLIs, so whether a real CLI runs to the end on a worker is outside their scope.

**The author's environment.** The author runs this setup's coordinator container on a NAS. However, at the time of writing (2026-12-09) no worker process was running on the author's PC, and no worker was connected to the PC server's cluster either.

**Not confirmed.**

- A record of splitting real model jobs across several PC workers
- Real Claude, Codex and Antigravity turns on a NAS coordinator being handed to a worker and running to the end
- The guide's Synology Container Manager steps (not installed for real)
- Attaching a remote laptop through a Tailscale address
- Attaching the WebDAV mount in a real file explorer

## Related documents

- [how-it-works.md](how-it-works.md) — overall structure and differences between ways of running
- [projects.md](projects.md) — project registration, auto-push, GitHub list
- [backup.md](backup.md) — automatic backup (including NAS locations)
- [security.md](security.md) — sign-in, outside access, secret vault
- [settings-env.md](settings-env.md) — environment variables and run arguments
- [environment.md](environment.md) — the author's actual setup
- [operations.md](operations.md) — operations and troubleshooting

## Source code

- `src/cluster/cluster-coordinator.js` — registration, liveness, assignment rule, long polling, fan-out, token check
- `src/cluster/worker-agent.js` — capability detection, job execution (`compute`, `agent`), stream and approval relay, repository fetch and push, reconnection
- `bin/worker.js` — run arguments, token lookup order, config file, PID lock, NAS path mapping
- `bin/option-a.js` — PC + local disk + NAS setup
- `src/server/remote-turn.js` — turn handoff and worker results on the NAS coordinator (`shouldUseWorker`, `runRemoteTurn`)
- `src/server/cluster-routes.js` — `/cluster`, `/api/cluster/`, `/work-git/`, `/work-mount/`
- `src/server/model-catalog.js` — model lists from workers and cache
- `src/server/cli-events.js` — worker events and deferred turn completion
- `deploy/Dockerfile`, `deploy/docker-compose.yml`, `deploy/start-nas.js`, `deploy/vault-cli.js`, `deploy/NAS-install-guide.md`
- `src/studio/vcs/studio-git-http.js`, `src/studio/vcs/studio-dav.js`, `src/studio/vcs/studio-catalog.js`, `src/studio/core/studio-operations.js`
- `src/auth/secret-vault.js` — vault and master key location
- `web/cluster.html`, `web/cluster-ui.js`
- `tests/nas-coordinator-test.js`, `tests/full-upgrade-test.js`
