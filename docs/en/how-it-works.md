# How it works

**English** | [한국어](../ko/how-it-works.md)

> As of 2026-12-29 · v1.10.0

ACC Studio is a program in which one Node server (`src/server/live-view.js`) starts the Claude Code, Codex and Antigravity CLIs installed on this PC as processes, runs them, and passes their output to the browser in real time. It never calls a model API directly, so it uses the subscription you are signed in to in each CLI as it is. This document explains what happens, and in what order, from the moment a request comes in until it is left behind as an answer and a record, and which files the results end up in.

## Contents

- [The structure at a glance](#the-structure-at-a-glance)
- [The life of a turn](#the-life-of-a-turn)
  - [1. Sending and the queue](#1-sending-and-the-queue)
  - [2. Assembling the prompt](#2-assembling-the-prompt)
  - [3. Running the CLI](#3-running-the-cli)
  - [4. Live delivery](#4-live-delivery)
  - [5. What follows the end of a turn](#5-what-follows-the-end-of-a-turn)
- [Conversations and sessions](#conversations-and-sessions)
- [Shared record and hooks](#shared-record-and-hooks)
- [How tools and approvals are attached](#how-tools-and-approvals-are-attached)
- [How messages travel between models](#how-messages-travel-between-models)
- [How the work record is made](#how-the-work-record-is-made)
- [Where data is stored](#where-data-is-stored)
- [Address list](#address-list)
- [Structural differences by launch mode](#structural-differences-by-launch-mode)
- [In-depth design documents](#in-depth-design-documents)
- [Related documents](#related-documents)
- [Source code](#source-code)

## The structure at a glance

```mermaid
flowchart LR
    B["Browser<br/>chat window · /versions · /backup · /cluster"]
    S["Server (one Node process)<br/>src/server/live-view.js"]
    C1["claude -p"]
    C2["codex app-server<br/>or codex exec"]
    C3["agy acp<br/>or agy print mode"]
    M["MCP servers (new for every turn)<br/>agentchat-mcp.js · approval-mcp.js"]
    H["CLI hooks<br/>handoff.js · handoff-agy.js"]
    L["Shared record<br/>handoff.jsonl"]
    ST["State folder<br/>webchat-sessions.json etc."]
    DB["Work record DB<br/>work-versions.sqlite"]

    B -- "HTTP requests · SSE /api/events" --> S
    S -- "start process · stdin" --> C1
    S --> C2
    S --> C3
    C1 -- "stdout events" --> S
    C2 --> S
    C3 --> S
    C1 -. "tool calls" .-> M
    C2 -.-> M
    C3 -.-> M
    M -- "/api/agent/* · /api/approval/ask" --> S
    C1 -. "turn start · end" .-> H
    C2 -.-> H
    C3 -.-> H
    H -- "appends a line per turn" --> L
    S -- "reads every 2 s" --> L
    S --> ST
    S --> DB
```

The parts are as follows.

- **Browser**: the chat window (`/`) and the secondary screens. It sends requests to the server over HTTP and receives progress through a single SSE stream (`/api/events`). The conversation body is refreshed by re-reading `/api/entries` every 2 seconds, and the conversation list by `/api/sessions` every 15 seconds.
- **Server startup** begins when `bin/server.js` checks for Node.js 24 or later and loads `src/server/live-view.js`. One process handles HTTP, queues, prompt assembly, CLI launches, approvals, work records, scheduled backups and cluster coordination.
- `src/server/server-timers.js` registers each service’s timers. See [background tasks at startup](operations.md#background-tasks-at-startup) for the initial delays and repeat intervals.
- At startup, `host-image.js` copies program files to a private directory. Deferred imports, search and SQL workers, and MCP helpers use the same copy. Settings and conversation records stay in their original locations.
- For [Apply live](operations.md#apply-live), `live-view.js` uses `server-generation.js` to prepare new HTTP routes and turn handlers while existing code keeps running. Both generations share one process, listener, stores, queue, approvals, timers and event streams. `generation-probe.js` checks rejection of an invalid origin, then checks HTML and script responses. `live-reload.js` switches the validated handlers together and repeats the checks shortly afterwards.
- `generation-router.js` selects the current generation when a request arrives or a queued turn starts. The original generation handles that turn’s tool calls, remote worker events and completion.
- When running from source, **Apply UI only** leaves server handlers in place. `window-generations.js` keeps up to eight builds of HTML and supporting assets. Deferred scripts request the build that served the page. Refresh the window if an expired build returns HTTP 410. For app-managed standalone servers, use [Desktop settings → Updates](desktop.md#web-and-windows-app-updates).
- `src/server/usage-log.js` stores usage records. `src/server/usage.js` reads current records and model aliases, normalizes token counts, estimates costs and builds reports. It requests limit information through a callback.
- `src/server/snapshot-git.js` reads the automatic snapshot setting and runs Git. `src/server/snapshots.js` saves and restores snapshots. It checks for running jobs before a restore and holds off restarts until the restore finishes. `server-timers.js` schedules old reference cleanup for 20 seconds after startup. `src/server/history-routes.js` reads the latest list on each request. `src/server/project-routes.js` handles manual snapshots and restores. Set `dry` on a restore request to preview the changes.
- `src/server/claude-cli.js` reads the model name and version for each alias from local Claude turn startup events and `claude -p /cost`. It refreshes the model cache when the CLI executable changes size or modification time. It also runs `claude update`. `server-timers.js` schedules the checks. `window-status.js` serves the model list and update status through `/api/meta`. During an update, `job-queue.js` queues incoming Claude turns.
- `src/server/subscription-limits.js` stores readings for all three tools in `usage-limits.json` with a timestamp for each window. It marks a reading stale in the usage panel at its reset time. Both `list_conversations` and `command_workers` check the five-hour and weekly windows that apply to the target model against the user’s reserves.
- `src/server/codex-limits.js` handles Codex limit events from the local server and workers. If a turn reports only the five-hour usage, the weekly reading and its timestamp, plan and credit balance stay intact. The module accepts a session file reading only if it is newer than the current one. In `subscription-limits.js`, `noteLimits` saves the result and notifies the page.
- `src/server/agy-cli.js` runs `agy models` in the background and returns the cached list immediately. The list is reused for an hour. After a failed lookup, another request can retry after five minutes. Opening or resuming an ACP session updates the same cache if the session supplies a nonempty list. The module also converts the remaining percentages from `agy -p /usage` to usage. `server-timers.js` schedules the startup checks.
- `src/server/claude-limits.js` matches Claude turn events to the window names used by `/usage` and reconciles duplicate entries in older records. It reads the CLI cache in `.claude.json` and runs `claude -p /usage` when a refresh is due. `server-timers.js` schedules background checks. `history-routes.js` handles `/api/usage`. A turn event updates only the windows it reports. A full snapshot replaces all Claude windows.
- `src/server/open-session.js` checks the Claude app’s session index and local Codex records and opens sessions in a desktop app or terminal. `conversation-routes.js` checks that `/api/open` requests come from this PC and validates the session ID.
- `work_branch` checks the local running turn and branch key. `src/server/work-branch.js` manages copies, comparisons, merges, approval and closing. It cannot launch a model.
- `src/server/model-catalog.js` queries the local Codex CLI for its model list and saves the Codex and Antigravity lists received from workers in `worker-models-cache.json`. It gets the local Antigravity list from `agyModels` in `agy-cli.js`.
- `src/server/model-choices.js` supplies the same model lists and effort options to the window and the `settings` tool. The selected Codex model must support `persistent` to use that effort. `window-settings.js` checks model support when saving and applying defaults. `job-routes.js` checks explicit choices on incoming requests.
- `src/server/conversation-batches.js` keeps track of which requests were sent together. For older conversations, it finds distinct models that received the same first request in the same folder within two minutes. `job-routes.js` uses the first request to choose which conversation the batch will continue.
- `src/server/context-monitor.js` tracks context usage for each model in a conversation. For `/api/context-usage`, it prefers a running turn’s live reading. If none is available, it looks up the session’s turn record, then falls back to the last value in memory if the record is missing or unreadable. `context-usage.js` stores model window sizes and calculates usage percentages.
- `src/server/context-continuation.js` compares the last model call’s context size with the configured threshold and prepares a pack for a fresh session. When another model joins a long conversation, it indexes the older turns. `turn-runner.js` starts the turn and sends its notices.
- `src/server/conversation-helpers.js` calls Claude Haiku to name an untitled conversation from its first request and answer, or to summarize the transcript when requested. The server triggers naming after a turn. `src/server/history-routes.js` handles `/api/summarize`. Daily digests in `schedules.js` share the same Haiku runner, which records usage and processes rate-limit updates.
- `src/server/turn-files.js` tracks paths reported by tools and matches pending edits to their results by tool call ID. It forwards confirmed edits to the work record and keeps one entry per path in the turn’s file list. When the turn ends with files to record, it appends the list to `turn-files.jsonl`. The server supplies the record path, excluded paths and connections to the work record and file journal.
- At startup, `src/server/work-stores.js` adds the absolute path from `NAS_BACKUP_DIR` to the exclusions for the file journal and automatic recording of individual edits. Opening that directory or a subdirectory as the working folder skips the automatic baseline. Full snapshots of registered projects keep their existing rules.
- `src/server/shared-log.js` reads the **shared conversation log** from the last byte offset, collects complete lines and combines them with entries from newly discovered archives in timestamp order. For a session with a deletion timestamp, it filters out entries at or before that time. `server-timers.js` schedules rotation checks. `conversation-purge.js` requests log cleanup when a conversation is deleted.
- **Conversation discovery and lists**: `src/server/conversations.js` scans known Claude, Codex and Antigravity sessions, combines them with shared history and forks whose first turn has not reached the log, and groups linked sessions into conversations. It owns the transcript-head cache, title selection, ordering and child-session listing. Persisted settings, running jobs and child-session scanners stay in the server; getters and callbacks give the module the current sessions, entries, jobs, usage and links.
- **Scheduled runs and digests**: `src/server/schedules.js` calculates previous and next due times in Korean time and the grace period for missed runs. It creates scheduled jobs, records their completion, and generates and lists digests of the last 24 hours of shared history. Getters supply session settings, shared history and restart state; server callbacks supply job IDs, queueing, persistence, notifications, model calls and restart protection. `collaboration-routes.js` handles schedule and digest requests. `server-timers.js` starts the timers.
- **Turn steps**: `src/server/turn-steps.js` assembles the live step list, buffers text until its role is known, labels tool calls and updates their state, and groups subagent steps. It records finished turns through the existing `turn-step-store.js` journal cache and reads them back for the server. Getters provide the current context and version services; callbacks connect notifications, tool results, model names and conversation roots. `src/server/history-routes.js` serves the history. When a turn changes several projects, the timeline prefixes each file path with its project name. The summary counts top-level steps only.
- **Teams**: `src/server/teams.js` owns the team run state map, member jobs and prompts, parallel and pipeline execution, result merging, and completion and cancellation. Getters read current session roles, jobs and queues; callbacks connect job IDs, conversation lookup, member model choices, queueing, notifications and lifecycle handling. The wait callback keeps restart protection active between pipeline steps. `collaboration-routes.js` validates input, saves team definitions and assigns run IDs.
- **Debates**: `src/server/debates.js` owns the debate state map, prompts and alternating turns, session continuation, waits between turns, and completion and cancellation. Getters read current sessions, jobs and queues; callbacks connect job IDs, conversation lookup, queueing, notifications and lifecycle handling. The wait callback keeps restart protection active between speeches. `collaboration-routes.js` validates input and assigns debate IDs.
- The server uses `src/server/cli-runtime.js` to locate **three model CLIs** and runs them as child processes. Set `CLAUDE_BIN`, `CODEX_BIN` or `AGY_BIN` to choose an executable. Otherwise the server checks the default installation paths under the home directory and then PATH. By default each CLI uses the signed-in subscription. At startup, `src/server/launch-guard.js` removes API billing variables such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `CODEX_API_KEY` unless `AGENTCHAT_ALLOW_API_KEYS=1` is set. See the full list in [operations.md](operations.md#billing-cautions).
- **MCP servers**: small Node programs attached to the CLI for every turn. When a model calls one of the window's tools, this program sends a request to the server's `/api/agent/*`.
- **Hooks**: scripts registered in each CLI's settings. Whether a turn ran in the window or in a vendor app or terminal, they write the request and the answer to the shared record (`handoff.jsonl`) at the end of every turn.
- **Storage**: the shared record file, the JSON files in the state folder and the work record DB (SQLite). The full list is in [Where data is stored](#where-data-is-stored).

## The life of a turn

A "turn" is one request sent to one model until the answer comes back. Inside the server, one `job` object is one turn.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant S as Server
    participant C as CLI process
    participant M as MCP server
    participant H as Hook
    participant F as Files · DB

    B->>S: POST /api/send (model · folder · permission · conversation)
    S->>S: attach to conversation, check queue and concurrency
    alt blocked (same conversation running, or limit reached)
        S-->>B: SSE job.queued
    end
    S->>S: assemble prompt (guidance · fixed instructions · role · handed-over context)
    S->>F: start work record (tracked folder only)
    S-->>B: SSE job.start
    S->>C: start process, pass prompt
    C->>H: session start · prompt submit hooks
    H-->>C: inject other agents' recent records
    loop while running
        C-->>S: stdout events, one line at a time
        S-->>B: SSE job.text · job.tool · job.step · job.note
        C->>M: tool call
        M->>S: /api/agent/* or /api/approval/ask
        opt when approval is needed
            S-->>B: SSE approval.ask (approval card)
            B->>S: POST /api/approval/decide
            S-->>M: allow or deny
        end
    end
    C->>H: Stop hook
    H->>F: append request and answer to handoff.jsonl
    C-->>S: end event, process exits
    S->>F: close work record, save steps and usage
    S-->>B: SSE job.done
    S->>S: start next queued turn, schedule auto review
    B->>S: GET /api/entries every 2 s
    S-->>B: requests and answers newly added to the record file
```

### 1. Sending and the queue

When you select a file, the page sends its name, type and size to `POST /api/upload/start`. It uses the returned transfer ID and a byte offset to send up to 1 MiB at a time to `POST /api/upload/chunk` in order. The server checks the final length before moving the temporary file into the uploads folder and returning its path. Cancelling calls `POST /api/upload/cancel`. For a long attachment list, the page sends paths in batches to `POST /api/upload/list` and includes the list ID and total count in the final request. The server checks the count and order and consumes the list only once.

1. When you send from the composer, the page calls `POST /api/send`. The body carries the model (`agent`), the text, the working folder (`cwd`), the permission (`safe`, `auto`, `readonly`, `plan`), the model and effort, attachments, the conversation to continue (`sessionId`) and a multi-model group marker (`group`).
2. The server checks that the folder actually exists. If the folder the conversation was using is gone, it moves the run to the most recent folder that conversation used that still exists, and says so.
3. `job-routes.js` resolves each attachment path and keeps every regular file inside the upload folder, in request order. It appends the `[Attached files]` list and instructions for opening them. When you select `persistent` for Codex, the server refreshes the model list and checks the selected or default model. It returns an error before queueing if the model lacks support.
4. It decides which conversation the turn attaches to. The rules are in [Conversations and sessions](#conversations-and-sessions).
5. In `src/server/job-queue.js`, `enqueue` calls `blockedBy` to check the following conditions in order. The first match gives the reason for waiting.
   - `update` — Only Claude turns wait for a Claude CLI update to finish.
   - `limit` — Other turns fill the model’s available slots even after excluding the earlier turn in this conversation. For example, lowering the limit to one while two conversations run prevents the window from offering to interrupt either one. Set `parallel` to 1, 2, 3 (default), 4 or the string `"unlimited"`. Unlimited skips only this check. Provider usage limits still apply.
   - `lane` waits when the same model is working in the same conversation or session. Before a primary session exists, the send group identifies the conversation.
6. A turn starts immediately if nothing blocks it. When it enters the queue, `queuedView` builds the `job.queued` event with its position (`position`) and reason for waiting (`reason`). If either changes when `pump` checks the queue, the server sends the event again. Reconnecting pages also receive the current values.
7. When a turn ends, the concurrency setting changes or a Claude CLI update finishes, `pump` starts eligible turns. A request from another conversation can start ahead of one waiting for its own conversation to finish.
8. The page offers **Run now** only for `lane`. A call to `/api/preempt` invokes `preemptJob`, which interrupts only the same model’s running turns in this conversation or session and moves the chosen request to the front of the queue. For `limit`, the card offers **Concurrency settings**. For `update`, the request waits for the update to finish.

### 2. Assembling the prompt

When a turn starts (`src/server/turn-runner.js`, `startJob`), the server builds the prompt it hands to the CLI by putting several blocks in front of what you wrote. `src/server/prompts.js` assembles the window guidance, standing instructions, role and conversation context (`composePrompt`, `composeBody`). The server supplies functions that read the latest settings and conversation entries when the prompt is built. The table lists the blocks in prompt order.

| Order | Block | When it is added |
|---|---|---|
| 1 | Compaction-loss recovery index | Once, in a tracked folder, when there is a record that the CLI compacted its context in an earlier turn |
| 2 | Handover from earlier work (`versions.handoff`) | In a tracked folder |
| 3 | `[프로젝트 작업 지침]` ("project work guidelines") | When the tracked folder's `work-context.json` has per-model guidelines or a workflow |
| 4 | List of reference materials | When the tracked folder's configuration has materials |
| 5 | `[Notes from this window and standing instructions]` | When at least one of the items below applies |
| 6 | Handed-over context | When you switch to another model, a carried-over context pack, a fork, what was exchanged in between |
| 7 | Your request | Always |

Block 5 contains the following.

- The window tools guide (`TOOLS_HEAD`): added for a new session, a session that moved over from another model, when the guide's content has changed, and every 20 turns in the same session.
- A marker that the request was relayed from another model or another conversation.
- The role set for the conversation (`[Role] In this conversation you take the role '…'.`).
- Fixed instructions: one common to everything and one per folder. You can choose which models each applies to.
- For Antigravity read-only and plan turns, what not to do is written up front, because Antigravity ends the turn when a request is denied.

After blocks 5 and 6 the server puts a `<<<HANDOFF_CONTEXT_END>>>` marker. Hooks and the screen treat only what follows this marker as your words. That is why the added guidance does not get into the shared record or the conversation title.

The window writes block 5, the headers of block 6, the marks of the turns it or a model starts (delegated and branch tasks, automatic reviews, team and debate requests, notes, messages between running turns) and the attached files list in its own language (⚙ **Language**): the English forms quoted in this guide in an English window, Korean ones in a Korean window. What it asks of the helper that writes titles, summaries and the digest follows the language too. Code that reads such a mark back (request cards, the work record, attachment clean-up) knows both forms, and a record keeps the language it was written in. Blocks 1 to 4 come from the work record and stay Korean in both.

A tracked folder is a folder the work record covers. With the default (`WORK_TRACK_ONLY=1`), that is only a registered project folder or a folder with `work-context.json`. Blocks 1 to 4 are added only in tracked folders.

### 3. Running the CLI

At the start of a turn, `startJob` calls `applyDefaults` in `src/server/window-settings.js`. It fills in the model and effort only where the request left them unspecified. Codex inherits a default effort of `persistent` only if the selected model supports it. After workspace settings are applied, an explicit request for `persistent` ends before launch if the final model does not support it.

Before assembling the prompt, `startJob` calls `buildCommand` in `src/server/agent-command.js` to select the executable, build the arguments and mark whether window tools are available. `toolEnv` builds the environment for the window tools across all three models. Both Codex runners use the tool arguments from `codexToolArgs`. `codex-appserver.js` takes only those arguments from the module and adds them to its own app-server command. For Antigravity, `startAgyAcp` in `agy-acp.js` passes the settings from `agyMcpServers` when opening the ACP session.

The server starts a process for each model in the forms below. Every run gets the working folder as its `cwd`, and the environment gets `AGENT_CHAT_PORT` (server port), `AGENT_CHAT_JOB` (turn number), `AGENT_CHAT_CONV` (conversation number), `AGENT_CHAT_PROJECT` (project number), `AGENTS_PROJECT_MAP` (the project map the hooks read) and `AGENT_CHAT_AGENT` and `AGENT_CHAT_MODEL` (the turn's model, for the commit co-author hook). Server-only settings (`WORK_VERSION_*` and so on) are removed from the child environment. If `AGENT_CHAT_CLI_RUNNER` is set, the executable and arguments are handed to that program to run (for tests).

| Permission | Claude Code arguments | Codex `exec` arguments |
|---|---|---|
| Safe | `--permission-mode manual` | `--sandbox workspace-write` |
| Auto | `--permission-mode auto --allowedTools mcp__agentchat` | `--approve-for-me` |
| Bypass | `--permission-mode bypassPermissions` | `--dangerously-bypass-approvals-and-sandbox` |
| Read-only | `--permission-mode manual --disallowedTools Edit Write NotebookEdit Bash PowerShell` | `--sandbox read-only` |
| Plan only | `--permission-mode plan` | `--sandbox read-only` |

**Claude Code** — one way.

```text
claude -p --output-format stream-json --verbose
       --permission-mode <manual | auto | bypassPermissions | plan>   (see the table above)
       [--model <alias>] [--effort <effort>]
       [--resume <session id> [--fork-session]]
       --permission-prompt-tool mcp__approvals__ask
       --mcp-config '{"mcpServers":{"approvals":{…},"agentchat":{…}}}'
       --settings '{"crossSessionInbound":"accept"}'
```

- The prompt goes in through standard input. The output is one JSON object per line (stream-json).
- `crossSessionInbound: accept` in `--settings` lets messages sent by other models in without a human confirming them. It is added only to turns that have the window tools attached.

**Codex** — two ways. The default is app-server; set `codexRunner` to `exec` in the settings to use exec.

```text
# app-server (default): one process per turn, JSON-RPC
codex app-server -c mcp_servers.agentchat.command=… -c mcp_servers.agentchat.args=[…] -c mcp_servers.agentchat.env={…}
  → thread/start or thread/resume → turn/start

# exec (the old way)
codex exec --json --skip-git-repo-check <permission arguments from the table above>
      [-m <model>] [-c model_reasoning_effort="<effort>"] -c mcp_servers.agentchat.…
      [-i <image>] -C <folder> -  (new session)
      resume <session id> -   (continue)
```

- With app-server, when Codex asks about running a command, editing a file, extra permissions or using an MCP app, the question is turned into an approval card (`src/server/codex-appserver.js`). `turn/steer`, which puts a message into a running turn, also works only this way.
- `exec` cannot display approval cards. In Safe mode Codex declines requests outside the sandbox. In Auto mode Codex reviews them itself.
- Both ways attach the window tools (`agentchat`) with `-c` overrides and let Codex use them without asking (`default_tools_approval_mode="approve"`). The server decides what to allow.

**Antigravity** — two ways. The default is ACP.

```text
# ACP (default): JSON-RPC
agy acp
  → initialize → session/new or session/resume (session/load if that fails)
  → session/set_model → session/set_mode → session/prompt

# print mode
agy --input-format stream-json --output-format stream-json --disable-slash-commands --mode accept-edits
    [--settings '{"useG1Credits":false,"permissions":{"deny":[…]}}'] [--model <model>] [--effort <effort>]
    [--conversation <conversation id>]
```

- With ACP, when the CLI asks for permission (`session/request_permission`), an approval card comes up. The window tools are also attached to every session. Permissions map to modes: Safe and Bypass = `accept-edits`, Auto = `auto` (`accept-edits` when the account has none), Plan = `plan`, Read-only = `default`. Under Bypass the server answers "allow" right away to command, file, search and web requests.
- Print mode cannot ask. It has no approval cards and no window tools. With `AGY_PRINT=1` every turn runs this way; even without it, if agy's settings have rules allowed in advance, only read-only and plan turns run this way, so that deny rules can block writes and commands.
- If **Use AI Credits** is on in the Antigravity settings, the server does not run the turn. With `AGY_ALLOW_CREDITS=1` it does.

### 4. Live delivery

The server reads window request bodies and the output and error streams of local CLIs and Antigravity ACP as UTF-8. When a character such as a Korean syllable or emoji spans multiple chunks, the decoder waits for the remaining bytes before returning the character.

`src/server/cli-process.js` collects local CLI output one line at a time. In `src/server/cli-events.js`, `handleLine` parses lines from Claude, Codex exec, Antigravity print mode and workers. For local Codex turns, `codex-adapter.js` routes events from `codex-appserver.js` to session, terminal, approval and recording handlers. It shares the `codexTool` handler with workers. Local Antigravity ACP runs use `agy-acp.js`. Open browsers receive the following events over SSE.

| Event | Contents |
|---|---|
| `job.queued` | Queue entry, changes in position or reason, current values on reconnect |
| `job.start` | Turn started: model, folder, permission, original request, conversation |
| `jobs.snapshot` | IDs of all running and queued jobs on connection |
| `meta.changed` | Open windows reload server information after changes such as a new concurrency limit |
| `job.session` | The CLI reported its session ID. For a new conversation, the conversation ID is fixed at this point |
| `job.text` | A piece of the answer body |
| `job.tool` / `job.step` | Tool calls and their results, thinking summaries. They become the **Steps** list above the answer. A Claude subagent's steps carry `parent` (the id of its Agent call), and the step of the Agent call carries `sub` (status, tool uses, tokens, time) |
| `job.note` | Server notices (model name, moved to a new session, snapshot and so on) |
| `approval.ask` / `approval.done` | Show and close an approval card |
| `job.done` | Turn ended: success, how it ended (`end`, section 5 below), final answer, usage, changed files, work record number |
| `usage.turn` | One usage entry |
| `ctx.usage` | A running turn's context size changed (at most once every 1.5 seconds per turn), or a Claude model's window was read. The page calls `/api/context-usage` again |
| `term.open` / `term.update` / `term.close` | A side pane terminal appeared (a user's shell, a model's `terminal` command, the output of a Codex command), its state, size or input request changed, it left the list |
| `term.out` | A piece of terminal output (`seq` is the number of characters written so far). Batched, at most once every 30 ms per terminal |
| `term.ask` | A model asked for input with `ask_user`. The page opens the side pane with that tab in front (while another conversation is on screen, that conversation's row in the list gets **❯ Input needed**) |
| `browser.tabs` / `browser.state` | The side pane browser's tab list changed; one tab's address, title, loading state, page question or notice changed |
| `browser.attention` | A model opened a page (`open`) or is waiting for the user (`wait`) |

**Claude subagents.** Claude Code prints `task_started`, `task_progress` and `task_notification` events for each subagent (the Agent tool), and the messages a subagent sends carry `parent_tool_use_id` (the id of its Agent call). The server (`src/server/claude-subagents.js`) uses them to group the steps under the Agent call, and does not send a subagent's text as the answer (`job.text`). When a turn ends, the CLI reports the main conversation's usage (`usage`) and the usage per model (`model_usage_since_last_result`) apart; the difference is **Subagents etc.** in the usage panel. A turn that used a background agent prints more than one result (the first waits until the agent is done), so the server ends the turn when the CLI exits, with all of its results.

When a browser connects to `/api/events`, `src/server/window-status.js` sends the running turns followed by the queued turns for each model. If steps already contain part of an answer, `textSoFar` carries only the remaining text. With no steps it contains the full answer so far. The server then sends `jobs.snapshot` and pending approval cards. An SSE comment (`: ping`) every 15 seconds keeps the connection open.

<p align="center">
  <img src="../images/en/dark/chat-live-approval.png" alt="Steps of a running Claude turn and the approval card the same turn raised" width="100%">
</p>

### 5. What follows the end of a turn

When the CLI reports a result or its process exits, the server calls `finishJob` in `src/server/turn-completion.js`. It ignores further completion signals for that turn. Once the work version and file journal close, `src/server/turn-end.js` determines the outcome stored in `end`. The `job.done` event and the cards use this value. Step records for stopped or failed turns also store `end` so the card can show the same reason after a reload. A saved step record for a successful turn carries `ok: true`.

| `end` | Meaning | On screen |
|---|---|---|
| `ok` | Finished | The answer card |
| `stopped` | Stopped while running (by the user, a debate or team, or a request from another conversation) | Grey **■ Stopped** |
| `preempted` | A new request took its place (**Run now**, a send that interrupts) | Grey **■ Stopped** |
| `cancelled` | Stopped while still waiting in the queue | Grey **■ Stopped** |
| `timeout` | Ran past the per-turn time limit | Red **✕ Failed** with a reason line |
| `error` | Any other failure | Red **✕ Failed** with a reason line |

The server finishes each turn in this order.

1. Session bookkeeping: saves the session this model last used in this folder (`byFolder`), the list of sessions the window created (`created`) and the conversation links (`links`) to `webchat-sessions.json`.
2. Closes the approval cards still open for that turn with "The work has ended".
3. Closes the work record: for a tracked-folder turn it closes the work version (`versions.finish`), and records the baseline comparison of registered projects and the files the model edited (`commitWatchedChanges`, `commitTouchedEdits`). When a record is made, it sends a **Per-turn change record** note.
4. Schedules auto-push: if step 3 was a successful turn of a registered project with auto-push on, the push starts as soon as the same event loop is free (`runAutoPush`). The detailed conditions are in [projects.md](projects.md).
5. Appends the changed files to `turn-files.jsonl` and the steps to `state/steps/<session>.jsonl`. With work versions off, a successful turn with no steps skips the step record. When the turn reports usage, it also appends a line to `state/usage.jsonl`. For a stopped or failed turn the step line also holds `ok: false`, `end`, the request (up to 8,000 characters), the error (up to 2,000) and the answer so far (up to 20,000), so after a reload or a server restart its card is drawn again, looking the same, right under its own request. Codex helper thread counters are saved in `state/usage-codex-children.jsonl`. Repeated measurements do not add to the totals.
6. Closes the turn context record (`turn-context`). The next turn's carried-over context pack and the `turn_context` tool use this record.
7. Sends `job.done`.
8. Removes the turn from the running list, cleans up the messages between models that were in flight in this turn (`messenger.jobEnded`) and scans the queue again.
9. If auto review is on for the conversation, it queues a review turn 5 seconds later (`src/server/auto-review.js` · `maybeAutoReview`).
10. 4 seconds later it re-reads the shared record (giving the hook time to write the answer) and tries to name the conversation automatically.

Automatic backup runs outside this sequence. The moment a successful turn's result is written to the `runs` table of the work record DB, an SQLite trigger adds a line to the backup queue; the backup module looks at the queue every 5 seconds and makes a backup point in a separate process. The details are in [backup.md](backup.md).

## Conversations and sessions

One **conversation** on screen groups several CLI **sessions**. Each vendor's CLI numbers its own sessions, so if Claude and Codex take turns answering in one conversation, there are at least two sessions.

- The grouping is in `links` in `webchat-sessions.json`, in the form "session → the conversation's first session (root)". The root session's ID is the conversation ID. In `src/server/session-state.js`, `rootOf` follows up to 20 links and `membersOf` gathers the root and its linked sessions.
- The conversation list is built by combining the sessions that appear in the shared record (`handoff.jsonl`) with each CLI's session files, then grouping those with the same root. That is why sessions created outside the window also appear in the list. Claude session files with no conversation in them (a run of a slash command alone) and `claude -p` runs this window did not start (records whose `entrypoint` is `sdk-cli`: scripts and tests) are left out since 1.6.0. Sessions a model starts by itself (helper sessions) do not become conversations of their own; they fold under the parent conversation's row. The server recognizes a Codex helper thread by `source.subagent.thread_spawn` (the parent session id and a name) in the first line of the Codex session file, and finds Claude subagents in the records Claude Code leaves in the session folder's `subagents\agent-*.jsonl` and `agent-*.meta.json`. The screen reads a work log 80 records at a time from `/api/child-session-log`.

**Sending to the same model again.** When you pick a conversation and send, the server continues the session this model last used in that conversation (Claude `--resume`, Codex `resume`/`thread/resume`, Antigravity `session/resume`/`--conversation`). The CLI holds the whole earlier conversation in its own session, so the server does not resend the conversation history. However, if another model answered after this model's last answer, only that part is added as `[What was said in this conversation meanwhile]`.

**Switching to another model.** If that model is speaking in this conversation for the first time, a new session is created and the conversation so far is handed over as `[Context of this conversation so far]`. The amount handed over is as follows.

- Shared record entries are collected from the newest backwards; each entry is cut at 2,500 characters and the total goes up to 12,000 characters.
- A long conversation that exceeds this limit does not drop the overflowing early part but shrinks it into a table of contents: one line per entry (time, who, first 90 characters), up to 60 lines. If there is a turn context record, a small context pack goes in too, with a hint to open the early part with the `read_conversation` or `turn_context` tool when needed.

**Sending to several models together.** When you turn on **Multiple models** and send, the page calls `/api/send` separately for each model but attaches the same group marker (`group`). The server's rules are as follows.

- If a conversation is selected, every model attaches to that conversation.
- If no conversation is selected and **Continue** is on, the conversation is continued only when the last sessions of the chosen models in this folder all belong to the same conversation (`sharedConversationOf`).
- Otherwise it becomes a new conversation. The session of the model whose session was created first in the group becomes the root, and the other models' sessions are linked to it. The group information is kept only in server memory, for 6 hours.

**Claude sessions that may be open in an app.** When continuing a Claude session the window did not create (one started in the desktop app or a terminal), the server always adds `--fork-session` and takes it over as a new forked session. This keeps two programs from writing to the original session file at the same time. The new forked session is recorded as a session created by the window, so from the next turn on it is continued as is. Codex and Antigravity sessions get no such treatment.

**When a long session is replaced by a new one.** If the last model call of the session about to be continued actually had a context at or above the threshold (200,000 tokens by default, setting `contextResetTokens`, 0 turns it off), that session is not continued (`maybeStartFresh`). A new session of the same model is created within the same conversation, with a `[Context carried over]` pack at the very front. The pack holds the recent turns, a table of contents, notes on related files and the decisions so far; anything else the model opens with the `turn_context` tool. The screen shows a `The resumed session's context is about …K tokens … so it continues in a new session` note. This does not apply to fork, debate or branch turns. How the pack is made is in [design/context-versions.md](design/context-versions.md).

**When a conversation is deleted.** **Delete conversation** calls `POST /api/delete` with `{root}`. After checking the request and resolving the conversation ID, `conversation-routes.js` calls `deleteConversation` in `conversation-purge.js`. The server returns HTTP 409 for a running or queued turn, an unanswered approval card, an active debate or team run, a pending automatic review, or an ongoing restore or summary. It also returns 409 if a schedule or team references the conversation.

1. The server marks each session as deleted (`sessions.deleted[session] = deletion time`) and clears the conversation's name, pin, hidden status, summary, review, role, links, last session per folder and other state. It saves the markers and the pending cleanup list (`sessions.deletePending`) together in `webchat-sessions.json`. The markers stay in place. The shared record and conversation list omit entries up to the deletion time. Only later entries in the same session appear as a new conversation.
2. The server sends the SSE event `conv.deleted` with the conversation ID and session list to every open window. The windows remove the conversation from their lists, records and drafts. The server closes that conversation's terminals.
3. `purgePending` processes one item at a time. `purgeDeleted` removes the matching entries from the shared record, its archives, `turn-files.jsonl` and `steps/<session>.jsonl`. It also removes turn records from the work record DB (`tc_turns` and their entries, file references, search index and links), clears the project assignment and updates the hooks' map. It removes attachments only inside `uploads` and only if no other record or job uses them. The server refuses restarts during cleanup.
4. Completed items leave `deletePending`. Three seconds after the next server start, `server-timers.js` requests another cleanup pass for any remaining items.

Other processes can append to the shared record. In `conversation-delete.js`, `guardedRewrite` writes the lines to keep to a temporary file in the same folder, then rechecks the original file's size and modification time. It replaces the file only if both are unchanged. If the original changed, it reads it again, making up to five attempts in all.

Kept on purpose: each CLI's session files, the work versions (the projects' file history) and snapshots, the usage records, the daily digests, the backups, `merge-log.jsonl`, and the work record DB's shared content store (the `objects` table). The description from the screen's side is in [features.md](features.md#311-deleting-a-conversation).

## Shared record and hooks

The window reads the conversation body **only from the shared record file `handoff.jsonl`**. What writes a line at a time to this file is not the server but the hooks registered in each CLI (exceptions: turns the NAS coordinator handed to a remote worker and notes left by models are written by the server directly). So without registered hooks, even turns sent from the window are only shown live, and when you reopen the window those requests and answers do not appear in the conversation (this is from reading the code; it was not tested directly). How to register the hooks is in [getting-started.md](getting-started.md).

There are three hook files.

| File | CLI it attaches to | How it runs |
|---|---|---|
| `hooks/handoff.js` | Claude Code, Codex | `node handoff.js --agent <claude\|codex> --event <start\|prompt\|stop>` |
| `hooks/handoff-agy.js` | Antigravity | `node handoff-agy.js <session-start\|pre-invocation\|stop>` (`~/.gemini/config/hooks.json`) |
| `hooks/handoff-project.js` | Used by the two hooks above | Not run on its own |

**When a turn ends (stop).** It appends to the shared record, one line each, your request (written to a temporary folder, `%TEMP%\agents-handoff` / `AGENTS_HANDOFF_PENDING`, when it was submitted) and the last answer the CLI passed on. Each line has `ts`, `agent`, `role` (user or assistant), `session_id`, `cwd` (the top of the git repository if it is one), `project` (folder name), `host` and `summary` (the body); for a turn that ran in the window, `conv` (conversation ID) and `project_id` (project ID) are added. Requests are stored up to 8,000 characters and answers up to 20,000. Background jobs whose answer is only a JSON blob and turns in the Codex app's own folder are not written. If the shared record folder cannot be written (the NAS is disconnected), it writes to `.agents/handoff.jsonl` in the working folder and moves it over the next time writing works.

**When a session starts (start).** It puts up to 5 recent answers left by other agents, within 9,000 characters, into the session context. Records from the same project (or the same folder) are chosen first.

**When a request is submitted (prompt).** If the request contains words like "이어서" ("continue"), "클로드가 한 것" ("what Claude did") or "codex", it adds up to 12 recent records; otherwise only up to 5 records that appeared since this session last looked (within 3,600 characters). If there is nothing new, it adds nothing. For each session the "last looked" time is written to `state/<agent>-<session>.json`.

**Project scope.** `project-records.js` rewrites `state/project-map.json` (project groups, folders, project per conversation and session) at most once every two seconds for scheduled updates. Conversation deletion triggers an immediate rewrite. When the hooks can read this map, they add only records from the current project and its parent and child projects; when the map is missing or broken, they choose by folder. The detailed rules are in [design/records-by-conversation.md](design/records-by-conversation.md).

**Work done outside the window.** Turns run in the Claude desktop app, the Codex app or a terminal are written to the same file too, as long as that program runs the hooks registered in the same CLI settings (not checked app by app). The server reads only the newly added part of that file every 2 seconds, so outside turns also show up in their conversation within a few seconds. Sessions that have a session file but no hook record (such as sessions created before the hooks were registered) appear in the list but with an empty body.

There is one thing to watch out for. Without the `AGENTS_HANDOFF_DIR` environment variable, the hooks write to `<program folder>/handoff/`. The server passes its own record folder as an environment variable to the CLIs it starts from the window, but it has no way to pass it to a CLI running in a vendor app or a terminal. With a launch mode that keeps the record folder elsewhere, such as `npm run start:pc`, outside turns do not get into the file the server reads unless you set `AGENTS_HANDOFF_DIR` as a system environment variable (from reading the code). The server's helper runs (naming, summaries) and remote workers' runs set `AGENTS_HANDOFF_SKIP=1` so they are not recorded.

## How tools and approvals are attached

The details are in [mcp.md](mcp.md), [agent-tools.md](agent-tools.md) and [permissions.md](permissions.md). Only the paths are described here.

- For every turn the server attaches fresh MCP servers to the CLI. One is the window tools `agentchat` (`hooks/agentchat-mcp.js`), attached to all three CLIs. The other is the Claude-only approval bridge `approvals` (`hooks/approval-mcp.js`). Each receives the turn number (`AGENT_CHAT_JOB`) in its environment, so the server knows which turn is calling. Depending on the turn, `WORK_BRANCH_KEY`, `WORK_CONTEXT_INDEX`, `AGENT_CHAT_TURN_CONTEXT`, `AGENT_CHAT_SETTINGS`, `AGENT_CHAT_TERMINAL` and `AGENT_CHAT_BROWSER` are added to turn on the matching tools.
- When a model calls a window tool, the MCP server asks the server with `POST /api/agent/<tool>` and returns the server's reply to the model.
- How an approval card comes up differs by CLI.
  - Claude: when the CLI meets a tool that needs permission, it calls `mcp__approvals__ask`, and the approval bridge passes it on to `/api/approval/ask`. Things the server allows right away by policy, such as file edits in Safe mode, go through without a card.
  - When Codex requests approval over JSON-RPC, `codex-appserver.js` builds the card and sends it to the window through `codex-adapter.js`. Withdrawing a request closes only cards with that request ID in the same turn.
  - Antigravity ACP: `session/request_permission` is turned into a card.
- `src/server/approvals.js` keeps track of cards awaiting a reply. Claude and Antigravity use `askTool` for tool approvals, including requests from workers. For cards with options, such as those from Codex, `approvalAsk` returns the key of the selected answer.
- SSE `approval.ask` shows the card on every open screen. When the page sends a reply to `/api/approval/decide`, the server closes the card with `approval.done` and returns the answer to the caller. Unanswered requests time out as denials after at most 10 minutes.
- For Codex, **Allow for this conversation** stays in server memory and expires on restart. **Always allow** is saved in settings for the current PC. `agent-routes.js` checks that this request came from the PC running the server.

## How messages travel between models

When the window or `send_to_conversation` quotes recent records, `quoteRecent` in `conversation-messaging.js` selects only the sending conversation’s records. `fmtTurn` in `prompts.js` adds a sender and timestamp to each. The quotation includes at most 10 records and 8,000 characters in total.

`send_to_conversation` sends a message to one running model in this or another conversation. `agent-routes.js` verifies the sending turn and its key, then selects the exact receiving job. `agent="lead"` selects a lead turn. For `as_user_instruction=true`, `agent-command.js` checks the direct input and the server sends the original text it retained.

| Receiving model | How it is put in |
|---|---|
| Claude | The session inbox. The server connects to the named pipe the Claude CLI registered in `~/.claude/sessions/<pid>.json` and writes an authentication line and one user message line (`src/server/claude-inbox.js`). The CLI reads this message at its next tool step |
| Codex | Adds input to the running turn with app-server's `turn/steer`. exec-mode turns cannot receive |
| Antigravity | The server only holds the message. The hook that runs right before every model call (`handoff-agy.js pre-invocation`) asks `/api/agent/hook_inbox` and picks it up |

The receiving model does not break off the step it is on; it answers with the `reply` tool before moving on to the next step. The answer goes back to the asking side's waiting tool call, or, if no call is waiting, into the asking side's running turn by the same route.

- Ordinary questions arrive one at a time. Relayed user requests, lead guidance, answers and notes can arrive while another question is open.
- Even when two sides ask each other at the same time, the waiting side stops waiting the moment the other's question arrives, so they do not stall each other.
- If the recipient is idle or finishes before delivery, the server starts no replacement turn. Informational messages use `leave_note`.
- Only a request that the user sends in Lead mode can start workers through `command_workers`. The server checks the lead, model, worker number and usage limits.
- `job-routes.js` marks direct input and forwards from the window. `turn-runner.js` resolves `promptSource` from job relationships. Hooks persist the value provided through `AGENT_CHAT_PROMPT_SOURCE`. The CLI’s `role: "user"` describes an input channel. Chat and work records read the actual sender through the same functions in `web/chat-ui.js`.
- `conversation-messaging.js` stores the receiving job in `inboxJob` and the sender, channel and number in `promptSource`. It emits the message body through `conv.message` without model instructions. A live note gets no extra copy in the conversation.
- `user-prompts.js` keeps notices and open questions on the originating job. Window events `user.prompt` and `user.prompt.done` synchronize clients. Reconnecting reloads pending items. Answered questions and ended jobs reject late replies.
- An asynchronous Codex app-server message (`agentMessage` with `delivery: "async"`) shows a [question or notice](screens.md#notices-and-questions-for-you). Answers go back to the same turn through `turn/steer`. Codex `item/tool/requestUserInput` and Claude `AskUserQuestion` receive results through their original requests.

These paths are meant to be confirmed by tests that use fake CLIs (`tests/agent-messages/`). They were not run again with real models while this document was written.

## How the work record is made

Only a summary is given here. The screens and usage are in [version-control.md](version-control.md), and the design in [design/work-versions.md](design/work-versions.md).

- A turn in a tracked folder opens a work version when it starts (`versions.begin`) and writes the original request, the prompt actually sent, the settings and the reference materials. While running it writes tool calls and results and approval cards as events, and at the end it compares the folder state and keeps the changed files with their before and after contents.
- Even outside tracked folders, the server takes a baseline of registered projects and captures each file the model edits right before and right after the edit. At the end it records what actually changed.
- Records go into one work record DB (`work-versions.sqlite`). It works without git.

## Where data is stored

The default locations in the table below are for starting with `npm start` (`bin/server.js`). `<record folder>` is the folder of the file `AGENTS_HANDOFF_LOG` points to; by default `<program folder>/handoff`. `<state folder>` is `AGENTS_STATE_DIR`; by default `<record folder>/state`. For the locations under other launch modes see [Structural differences by launch mode](#structural-differences-by-launch-mode), and for all environment variables see [settings-env.md](settings-env.md).

| Data | Location | Written by |
|---|---|---|
| Shared conversation record | `<record folder>/handoff.jsonl`. Past 30 MB it is renamed to `handoff-YYYYMMDD-HHMM.jsonl` and a new one starts (checked every hour) | Hooks, partly the server |
| Diagnostics for entries the hooks skipped | `<record folder>/skipped.log` (up to 100 KB) | Hooks |
| Requests not yet recorded | `%TEMP%\agents-handoff\` (`AGENTS_HANDOFF_PENDING`) | Hooks |
| Conversation grouping, last session per folder, names, pins, roles, reviews, settings, tombstones of deleted conversations (`deleted`) and clean-up still to do (`deletePending`) | `<state folder>/webchat-sessions.json` | Server |
| Steps (the list of steps above the answer). For a stopped or failed turn also how it ended, the request, the error and the start of the answer | `<state folder>/steps/<session>.jsonl` | Server |
| Changed files per turn | `<record folder>/turn-files.jsonl` | Server |
| Usage | `<state folder>/usage.jsonl`, `usage-codex-children.jsonl`, subscription limits in `usage-limits.json` | Server |
| The hooks' "last looked" time | `<state folder>/<agent>-<session>.json` (deleted after 30 days) | Hooks |
| Project map for the hooks | `<state folder>/project-map.json` | Server |
| Sign-in sessions | `<state folder>/webchat-logins.json` (30 days) | Server |
| One-way hashed password | `<state folder>/login-auth.json` | Server, `deploy/vault-cli.js` |
| Secret vault | `<state folder>/secrets.enc.json`, master key in `<parent of the state folder>/agentchat-secrets/master.key` | Server |
| Backup settings | `<state folder>/backup-settings.json` | Server |
| Context window per model (what context usage divides by) | `<state folder>/context-windows.json` | Server |
| The side pane browser's own profile (sign-ins, cookies) | `<state folder>/browser-profile-chrome` | The Chrome or Chromium the server starts |
| Paired Chrome tab | Connection keys and turn grants are temporary. The extension stores one ACC address and separate site and global grants for each pairing method locally. Shared text may appear in work history | Server and Chrome extension |
| Gemini Web | Account and single-tab keys and requests stay in server memory. Chrome stores chat matches in the profile. If you select automatic reconnection, the extension also restores your auto-approval choice for the same server and Google account. Each completed pair occupies one `role: note` entry in the shared log. Its `geminiWeb` field identifies the source, action names and text offsets | Server and Chrome extension |
| Screenshots taken by the models' `browser` tool | `acc-studio-browser\` in the temp folder (deleted after an hour) | Server |
| Side pane terminal output | Server memory only (the last 256K characters per terminal, up to 30 finished ones). Gone after a server restart | Server |
| Other state | `snapshots.json`, `claude-models.json`, `worker-models-cache.json`, `merge-log.jsonl`, `records-migration-report.md` | Server |
| Work record DB | `<work state folder>/work-versions.sqlite` (`WORK_VERSION_STATE_DIR`, by default the state folder). The turn context and the project registry use the same DB. With `WORK_VERSIONS_DISABLE=1`, `turn-context.sqlite` and `projects.sqlite` are made separately in the state folder | `src/server/work-stores.js` |
| Workspace folders | `<work state folder>/projects` (`WORK_VERSION_AREA`) | Server |
| git repositories for `/work-git/` | `<work state folder>/project-git/<hash>.git` | Server |
| Uploads in progress | `<record folder>/uploads.pending/*.part` | Server |
| Attachments | `<record folder>/uploads/<YYYYMMDD>/` | Server |
| Daily digests | `<record folder>/digests/<date>.md` | Server |
| Working folder for helper runs | `<record folder>/helper/` | Server |
| Access password (token mode) | `<program folder>/access/password.txt` (`LIVE_VIEW_TOKEN_DIR`) | Server, user |
| Browser storage | localStorage: `agentchat.model.<model>`, `agentchat.effort.<model>`, `agentchat.multi`, `agentchat.ultracode`, `agentchat.notify`, `agentchat.draft.*`, `agentchat.seen`, `agentchat.history`, `agentchat.cmp`, `agentchat.lastConv`, `agentchat.debate.tools`, `agentchat.diff-layout`, `agentchat.sidePane.width`, `agentchat.sidePane.wide`, `agentchat.sidePane.wrap`, `agentchat.sidePane.tabs` (the file tabs left open per conversation). sessionStorage: `agentchat.keep`, draft attachments | Page |

Each CLI's own files (the server only reads them):

| CLI | Session files | Other things the server reads |
|---|---|---|
| Claude Code | `%USERPROFILE%\.claude\projects\<folder name>\<session>.jsonl` (the latest 80) | `.claude\sessions\<pid>.json` and the key file (inbox) |
| Codex | `%USERPROFILE%\.codex\sessions\**\rollout-*.jsonl` | `.codex\session_index.jsonl` (conversation names), `model/list` from `codex app-server` (model list) |
| Antigravity | `%USERPROFILE%\.gemini\antigravity-cli\brain\<conversation id>\` | `.gemini\antigravity-cli\settings.json` (pre-allowed rules, credit setting), `.gemini\config\config.json` |

For Antigravity, the server does not scan the vendor app's session files. Of the conversations this window ran (from the usage record and the last session per folder), it lists only those still present in the `brain` folder.

## Address list

Screen paths. The layout inside each screen is in [screens.md](screens.md).

| Path | Screen |
|---|---|
| `/` | Chat window |
| `/login` | Password screen for entering from another device |
| `/versions` | Work record |
| `/backup` | Automatic backup and secret vault. [Backup access](backup.md) differs on PC servers and NAS coordinators. |
| `/cluster` | Multi-device cluster and project registration |
| `/versions/studio` | Agent workspace. Closed by default and returns 404 (open with `WORK_STUDIO_UI=1`) |
| `/work-git/<repository>` | git Smart HTTP ([cluster.md](cluster.md#git-smart-http-and-webdav)) |
| `/work-mount/<token>/` | WebDAV ([cluster.md](cluster.md#git-smart-http-and-webdav)) |

API groups (not a complete list).

| Group | Examples | What it does |
|---|---|---|
| Live and lookup | `/api/events`, `/api/entries`, `/api/sessions`, `/api/meta`, `/api/steps`, `/api/files`, `/api/diff`, `/api/usage`, `/api/turns`, `/api/child-session-log`, `/api/context-usage`, `/api/file`, `/api/file/raw` | SSE, shared record, conversation list, server info, steps, changed files, diffs, usage, turn context, helper session work logs, context usage, one file for the side pane |
| Running turns | `/api/send`, `/api/stop`, `/api/preempt`, `/api/relay`, `/api/fork`, `/api/team*`, `/api/debate*`, `/api/review`, `/api/schedule*`, `/api/digest*`, `/api/summarize` | Send, stop, preempt, relay, fork, team, debate, auto review, schedule, summaries |
| Approvals | `/api/approval/ask`, `/api/approval/decide`, `/api/approval/list` | Open a card, answer, list |
| Conversation management | `/api/reset`, `/api/name`, `/api/flag`, `/api/role`, `/api/link`, `/api/split-sends`, `/api/conv-project`, `/api/export`, `/api/open`, `/api/delete`, `/api/deleted` | New conversation (forget the folder's last session), name, pin and hide, role, join and split conversations, assign a project, export, open a session in a terminal or app (this PC only), delete a conversation, whether a session's conversation was deleted (used by the work record screen) |
| Settings | `/api/setting`, `/api/instructions`, `/api/projects`, `/api/project-folder` | Settings, fixed instructions, project registry |
| Side pane terminal | `GET /api/terms[?conv=]`, `GET /api/term?id=`, `POST /api/term/open`, `input`, `resize`, `kill`, `done`, `close` | The terminal list and feature state, the kept output, opening, typing, resizing, ending, **Input done**, closing. POST only from a window on this PC (or a device ⚙ allows) |
| Side pane browser | `GET /api/browser/tabs`, `GET /api/browser/stream?tab=`, `frame?tab=`, `POST /api/browser/open`, `nav`, `input`, `resize`, `close`, `dialog`, `continue`, `copy` | Tab list, the picture (JPEG stream or one frame), opening an address, back, forward and reload, clicks and keys, size, closing, answering the page's questions, **Continue**, copying the selected text. POST only from a window on this PC (or a device ⚙ allows) |
| [Connect a Chrome tab](side-pane.md#connect-a-chrome-tab) | `GET /api/browser/chrome-extension.zip`, `POST /api/browser/chrome-account`, `chrome-pair`, `chrome-status`, `chrome-close` | The ZIP contains only listed extension files. The signed-in ACC tab opens, polls, verifies actions, replies and closes. The server checks the login session, conversation and transient channel key. Status omits the key. Manual pairing uses a one-time code at the temporary loopback `/tab` on the server PC |
| [Gemini Web](side-pane.md#gemini-web) | `POST /api/gemini-web` | Checks login and conversation, queues account or single-tab requests, previews context, verifies before sending, manages actions, sharing, cancellation, manual entry and extension downloads. Only approved collaboration starts CLI jobs |
| Models only | `/api/agent/*` | Window tools called by the MCP servers (the side pane's `terminal` and `browser` included) |
| Work record | `/api/work-versions/*` | Work record, project registration, backup, auto-push status, vault status |
| Cluster | `/api/cluster/status`, `/api/cluster/dispatch`, `/api/cluster/fanout`, `/api/cluster/dispatch-agent`, and for workers `register`, `heartbeat`, `poll`, `stream`, `approval`, `complete`, `unregister` | [cluster.md](cluster.md) |
| Access | `/api/login`, `/api/logout`, `/api/auth/*`, `/api/token/rotate` | [security.md](security.md) |
| Snapshots | `/api/snapshot`, `/api/snapshots`, `/api/restore`, `/api/gitinit` | The old pre-turn git snapshots and reverting |
| Attachments | `/api/upload/start`, `/api/upload/chunk`, `/api/upload/list`, `/api/upload/cancel` | Start, write a piece, stage a file list, or cancel. Older windows use `/api/upload`. |
| Operations | `GET /api/reload`, `POST /api/reload`, `POST /api/reload/window`, `/api/restart` | Check status, apply live or UI-only updates and restart the server. [operations.md](operations.md) |

The shape of a few lookup APIs:

- `GET /api/steps?session=<session>`: all step lists of the finished turns of that conversation (every session of it). Only turns sent from this window are there.
  - Work history uses `history=1&view=timeline` to fetch the step count and `stepRef` for each turn. The step list stays on the server until you open it.
  - With `view=turn`, pass the fields of `stepRef`, a zero-based `offset` and a `limit` from 1 to 100. Callers with access to Work history can add `tools=1` for that page’s tool inputs and results. Use `whole=1&limit=1` to expand one long result. Leaving out the range still returns the full display list for that turn.
  - `view=summary`: per turn only the session, end time, job number, duration and number of steps. A stopped or failed turn also gets `ok: false`, `end`, `error`, `request`, `text`, `started` and `agent`, so the page can draw its card again after a reload.
  - `view=turn&ts=<end time>&job=<job number>`: the step list of one turn.
  - `view=ended&sessions=a,b,…&since=<ISO time>`: only the stopped and failed turns of several sessions (up to 300) in one answer. The all-conversations view uses it to fetch the ended cards of every conversation it shows with one request.
- `GET /api/context-usage?root=<conversation>`: `{root, resetTokens, models: [{agent, session, model, used, window, percent, estimated, windowSource, at, running}]}`. One entry per company; `resetTokens` is the new-session threshold (0 means off), and `used` is `null` when there is no value yet. How it is computed is in [settings.md](settings.md#2-2-context-usage).
- `GET /api/file?conv=<conversation>&path=<file>[&cwd=…][&reveal=1]` and `GET /api/file/raw`: how the side pane reads one file. The answer is JSON whose `kind` is `text`, `image` or `binary`; a refusal has a `code` of `bad`, `missing`, `folder`, `outside`, `blocked`, `secret` or `cross-site`. The scope and the refusal rules are in [security.md](security.md#side-pane-file-view).
- `terminal` in `GET /api/meta`: `{on, provider, canInput, remoteInput, max}`. `on` says whether the terminal feature is on, `provider` is `node-pty` or `codex`, `canInput` whether this window may type (a window on this PC, or allowed in ⚙), and `max` how many can run at once (8). `GET /api/terms` gives the same values plus `terms` (for each terminal `id`, `kind` (`shell`, `run`, `exec`), `by`, `conv`, `cwd`, `title`, `command`, `status`, `exitCode`, `ask` and so on).
- `browser` in `GET /api/meta`: `{available, name, control, remote}`. `available` says whether Chrome or Chromium is there, `name` is `Chrome` or `Chromium` by default, `control` whether this window may drive it, and `remote` whether ⚙ **Allow driving the browser from other devices** is on.

What to keep in mind when calling it directly on this PC:

- If there is an `Origin` header, it must be the same origin as `Host`. Otherwise you get 403.
- POST requests must carry the `X-Agent-Chat: 1` header. Without it you get 403 (a few, such as the sign-in POST, are exceptions, but the pages always send it).
- Requests from this PC (127.0.0.1) under a name such as `localhost` need no sign-in. A request with forwarding headers (`X-Forwarded-For` and so on) or one that arrived on the tunnel port is not treated as coming from this PC ([security.md](security.md#who-opens-it-without-signing-in)). Other devices need the `agentchat` cookie.
- The cluster API for workers and `/work-git/` need the `X-Cluster-Token` header (or `Authorization: Bearer`) unless the request comes from this PC.

```bash
# Example: list conversations (GET works without the header)
curl http://127.0.0.1:47862/api/sessions

# Example: send (POST needs the X-Agent-Chat header; cwd must be a folder that exists)
curl -X POST http://127.0.0.1:47862/api/send \
     -H 'Content-Type: application/json' -H 'X-Agent-Chat: 1' \
     -d '{"agent":"claude","text":"hello","cwd":"C:/work","mode":"readonly"}'
```

## Structural differences by launch mode

The port is chosen in this order: the number in the launch arguments → the `PORT` environment variable → 47862. All launch arguments and settings files are in [settings-env.md](settings-env.md).

| Launch mode | Command | What runs where |
|---|---|---|
| Default (one PC) | `npm start` or `node bin/server.js [port] [--lan] [--proxy]` | The server and the CLIs run on this PC. The records, state and work record DB are all created under `<program folder>/handoff`. By default it opens on 127.0.0.1 only |
| PC + local disk + NAS | `npm run start:pc` (`bin/option-a.js`) | The server and the CLIs on this PC. The records, state and work record DB on the local disk at `%LOCALAPPDATA%\agentchat-vcs-local` (change with `AGENTCHAT_LOCAL_DATA`). If the folder `AGENTCHAT_NAS_ROOT` points to exists, materials (`data/materials`) and the NAS catalog (`data/nas-catalog`) go there and `<NAS>/backups` becomes an additional backup location. It always opens with `--lan --proxy`, and the default port is 47862 |
| Layering the same setup onto the default server | `<program folder>/option-a.local.json` | When the default server starts, it reads the `env` values in this file and fills only the environment variables not yet set. You have to write the paths yourself |
| NAS Docker + PC worker | NAS: `deploy/docker-compose.yml`, PC: `npm run worker` | The NAS container runs the server (coordinator) and keeps every record on the NAS. The container has no CLIs, so conversation turns are run by a connected PC worker. See [cluster.md](cluster.md) |
| Isolated trial | `npm run lab` (`bin/lab.js`) | Records separately in `<program folder>/lab-data/` and does not import other session lists (`WORK_ISOLATE_IMPORTS=1`). Fixed at 127.0.0.1:47862. On first run it creates a test `projects/demo` (with a deliberately wrong `sum.js` and a `test.js`). The CLI sign-ins are your usual accounts |

The `live-view.js` (at the root), `start-option-a.js`, `start-lab.js`, `start-worker.js` and `nas-deploy/` that the old README used are now `src/server/live-view.js` (`bin/server.js`), `bin/option-a.js`, `bin/lab.js`, `bin/worker.js` and `deploy/`. For the other executables, `bin/backup.js`, `bin/ops-health.js` and `bin/gateway.js`, see [operations.md](operations.md).

```mermaid
flowchart TB
    subgraph A["Default · one PC"]
      A1["Server + CLIs"] --- A2["program folder/handoff"]
    end
    subgraph B["PC + local disk + NAS"]
      B1["Server + CLIs"] --- B2["Local disk<br/>records · state · DB"]
      B1 -. "if present" .- B3["NAS<br/>materials · catalog · extra backups"]
    end
    subgraph C["NAS Docker + PC worker"]
      C1["NAS container<br/>coordinator · all records"] -- "assigns work" --> C2["PC worker<br/>runs CLIs"]
      C2 -- "live lines · results" --> C1
    end
```

## In-depth design documents

- [design/work-versions.md](design/work-versions.md) — design and scenarios of the work record
- [design/context-versions.md](design/context-versions.md) — turn context, table of contents, carried-over context pack
- [design/records-by-conversation.md](design/records-by-conversation.md) — records by conversation and the project registry

## Related documents

- [getting-started.md](getting-started.md) — installation, hook registration, first run
- [screens.md](screens.md) — screen guide
- [features.md](features.md) — feature list
- [permissions.md](permissions.md) — permission modes and approval cards
- [mcp.md](mcp.md), [agent-tools.md](agent-tools.md) — MCP setup and window tools
- [version-control.md](version-control.md) — work record
- [projects.md](projects.md) — project registration and auto-push
- [backup.md](backup.md) — automatic backup
- [settings.md](settings.md), [settings-env.md](settings-env.md) — settings and environment variables
- [security.md](security.md) — sign-in and outside access
- [cluster.md](cluster.md) — multi-device cluster and NAS Docker
- [operations.md](operations.md) — operations and troubleshooting

## Source code

### Startup and restart

- `src/server/live-view.js` — configuration, file paths, service wiring and startup
- `src/server/launch-guard.js` — Node version check, removing the API billing environment variables
- `src/server/server-listeners.js` — `listenAddress`, `proxyOptions`, `startListeners`, `whenPortFree`
- `src/server/server-timers.js` — `startLogRotation`, `startWindowPings`, `scheduleSnapshotCleanup`, `startClaudeLimits`, `claudeTiming`, `repeatAfter`, `primeAntigravity`, `startScheduleChecks`, `schedulePendingCleanup`
- `src/server/restart-guard.js` — `createRestartGuard`, `holdWork`, `later`, `busyReason`, `restartBlocker`, `scheduleExit`, `CHECKED_MODULES`
- `src/server/live-reload.js` — `createLiveReload`, `readCandidate`, `checkedLoader`, `privateLoader`, `apply`, `applyWindow`, `status`
- `src/server/window-http.js` — `createWindowHttp`, `createHandler`, `handle`, `sameOrigin`, `json`, `readBody`, `isRestarting`, `restart`, `languageScript`
- `src/server/window-status.js` — `createWindowEvents`, `broadcast`, `ping`, `connect`, `createWindowStatus`, `meta`, `folderList`, `replay`
- `src/server/page-assets.js` — `createPageAssets`, `pageAssets`, `themeVars`, `i18nScript`, `pageBuild`, `invalidatePageBuild`
- `src/server/chat-page.js` — `loadChatPage`
- `src/server/i18n.js` — `setLang`, `current`, `T`

### Access and tool permissions

- `src/server/request-trust.js` — `createRequestTrust`, `loopbackHost`, `isLoopbackAddr`
- `src/server/window-access.js` — `createWindowAccess`, `authed`, `guest`, `loginOk`, `changePassword`, `recoveryCode`, `logoutAll`
- `src/server/login-limit.js` — `createLoginLimiter`, `addressKey`
- `src/server/token-files.js` — `settle`, `legacyDirFor`
- `src/server/approvals.js` — `createApprovals`, `askTool`, `approvalAsk`, `approvalSummary`, `approvalDecide`, `pendingApprovals`, `approvalsOf`, `codexAllowed`, `codexAllow`, `revokeCodex`, `forgetCodexSessions`
- `src/server/agent-routes.js` — `createAgentRoutes`, `settingsToolOn`, `keyOk`, `requestApproval`, `decideApproval`, `agent`, `send`, `leadOnly`, `ownJob`
- `src/server/agent-settings.js` — `createAgentSettings`
- `src/server/window-settings.js` — `createWindowSettings`, `applySetting`, `applyDefaults`, `codexEffortModel`, `supportsPersistent`, `defaultCwd`, `turnTimeoutMs`

### Conversations and collaboration

- `src/server/session-state.js` — `createSessionState`, `readSessions`, `saveSessions`, `norm`, `skey`, `rootOf`, `membersOf`
- `src/server/shared-log.js` — `createSharedLog`, `refresh`, `rebuild`, `isDeleted`, `rotateIfNeeded`
- `src/server/conversations.js` — `createConversations`, `allSessions`, `conversationList`, `findConversation`, `readHead`, `readTail`, `stripContext`
- `src/server/conversation-routes.js` — `createConversationRoutes`, `instructions`, `settings`, `open`, `flags`, `rename`, `remove`, `batches`, `link`, `reset`
- `src/server/conversation-messaging.js` — `createConversationMessaging`, `resolveConversation`, `attachToConversation`, `jobRoot`, `relayTurn`, `quoteRecent`, `noteEntry`
- `src/server/conversation-batches.js` — `sendBatch`, `sharedConversationOf`, `splitSends`, `linkConversations`, `mergeNote`
- `src/server/conversation-helpers.js` — `createConversationHelpers`, `askHaiku`, `maybeAutoName`, `summarize`
- `src/server/conversation-purge.js` — `createConversationPurge`, `convBusyReason`, `convReferences`, `deleteConversation`, `markDeleted`, `purgePending`, `purgeDeleted`
- `src/server/conversation-delete.js` — `guardedRewrite`, `covered`, `attachmentPaths`, `insideDir`
- `src/server/open-session.js` — `createOpenSession`
- `src/server/agent-messages.js` — `createMessenger`, `post`, `reply`, `wait`
- `src/server/claude-inbox.js` — `createClaudeInbox`
- `src/server/collaboration-routes.js` — `createCollaborationRoutes`, `listSchedules`, `saveSchedule`, `digestNow`, `listTeams`, `team`, `runTeam`, `debate`
- `src/server/debates.js` — `createDebates`, `debatePrompt`, `debateToolPrompt`, `startDebate`, `nextDebateTurn`, `finishDebate`, `stopDebate`
- `src/server/teams.js` — `createTeams`, `teamMemberJob`, `teamTotal`, `startTeamRun`, `teamPipelineStep`, `teamMerge`, `finishTeam`, `stopTeam`
- `src/server/auto-review.js` — `reviewDefault`, `maybeAutoReview`
- `src/server/schedules.js` — `createSchedules`, `missedGraceMs`, `lastDue`, `nextDue`, `runSchedule`, `runDigest`, `digestList`, `tickSchedules`

### Model selection, usage and limits

- `src/server/model-choices.js` — `createModelChoices`, `asAgent`, `asMode`, `other`, `othersOf`, `NAME`, `AGENTS`, `MODES`, `EFFORT_RE`
- `src/server/model-catalog.js` — `createModelCatalog`
- `src/server/codex-models.js` — `createCodexModelList`, `queryCodexModels`
- `src/server/claude-cli.js` — `createClaudeCli`, `claudeModelName`, `claudeModelList`, `claudeNoteModel`, `claudeProbe`, `claudeUpdate`, `claudeCliState`
- `src/server/agy-cli.js` — `createAgyCli`, `agyModels`, `noteAgySessionModels`, `agyLimitsRefresh`, `parseAgyUsage`
- `src/server/usage-log.js` — `createUsageLog`, `readUsageLog`, `getUsageLog`, `recordUsage`, `codexModelOf`
- `src/server/usage.js` — `createUsage`, `claudeUsage`, `codexUsage`, `agyUsage`, `claudeTurnCosts`, `apiEquivalent`, `usageReport`, `kstDay`, `apiRates`, `claudeRates`
- `src/server/subscription-limits.js` — `createSubscriptionLimits`, `noteLimits`, `limitView`, `limitLine`, `windowsFor`, `availability`, `modelsSummary`
- `src/server/claude-limits.js` — `createClaudeLimits`, `normalizeClaudeLimits`, `claudeLimitsRefresh`, `claudeLimitState`
- `src/server/codex-limits.js` — `createCodexLimits`, `noteCodexLive`, `codexLimitsFromRollouts`

### Turn execution and model processes

- `src/server/job-routes.js` — `createUploads`, `validAttachment`, `createJobRoutes`, `send`, `lastFolder`, `preempt`, `stop`, `status`, `relay`, `fork`
- `src/server/job-queue.js` — `createJobQueue`, `sameConversation`, `blockedBy`, `enqueue`, `queuedView`, `pump`, `preemptTargets`, `preemptJob`
- `src/server/prompts.js` — `createPrompts`, `composePrompt`, `composeBody`, `instructionsFor`, `roleFor`, `transcriptOf`, `TOOLS_HEAD`, `toolsHeadVer`, `byLang`
- `src/server/turn-runner.js` — `createTurnNotes`, `preStartNote`, `flushPreNotes`, `createTurnRunner`, `startJob`, `startEvent`, `launch`
- `src/server/agent-command.js` — `createAgentCommand`, `buildCommand`, `toolEnv`, `codexToolArgs`, `agyMcpServers`
- `src/server/cli-runtime.js` — `createCliRuntime`, `firstExisting`, `helperDir`, `spawnModel`, `cleanChildEnv`, `cleanChildOverrides`, `jobKey`
- `src/server/cli-command.js` — `cliCommand`
- `src/server/cli-process.js` — `createCliProcess`, `startCliProcess`, `finishOnClose`
- `src/server/cli-events.js` — `createCliRecords`, `versionToolResult`, `markCompaction`, `createCliEvents`, `handleLine`, `claudeFinal`, `codexTool`, `toolSummary`
- `src/server/kill-tree.js` — `killTree`, `treeKillOn`
- `src/server/agy-acp.js` — `createAgyPolicy`, `agyPrintFor`, `agyCreditsOn`, `createAgyAcp`, `startAgyAcp`, `agyPermission`, `agyUpdate`
- `src/server/codex-adapter.js` — `createCodexAdapter`, `spawnEnv`, `onSession`, `onTool`, `cancelAsk`
- `src/server/codex-appserver.js` — running Codex app-server, permission policy, `turn/steer`
- `src/server/remote-turn.js` — `createRemoteTurn`, `shouldUseWorker`, `runRemoteTurn`, `withHistory`, `receiveBranch`, `appendMessages`
- `src/server/cluster-routes.js` — `createClusterRoutes`, `matchWorker`, `worker`, `answerApproval`, `matchWindow`, `manage`
- `src/server/turn-completion.js` — `createTurnCompletion`, `finishJob`, `rememberSession`, `finishVersions`, `finishContext`, `updateSnapshot`, `completedVersions`
- `src/server/turn-end.js` — `turnEnd`, `END_KINDS`

### Work history and context

- `src/server/history-routes.js` — `createHistoryRoutes`, `entries`, `childLog`, `snapshots`, `steps`, `history`, `diff`, `gitDiff`, `exportMarkdown`, `summarizeConversation`
- `src/server/turn-recording.js` — `createTurnRecording`, `beginTurnRecords`, `workflowFor`, `configFor`, `cliVersion`, `addAdapterFiles`, `recoveryFor`, `captureBaselines`
- `src/server/turn-steps.js` — `createTurnSteps`, `stepAdd`, `stepText`, `stepEnd`, `subStepSync`, `claudeStepOf`, `genericStepOf`, `recordTurnSteps`, `turnStepsFor`
- `src/server/turn-step-store.js` — `createTurnStepStore`
- `src/server/turn-files.js` — `createTurnFiles`, `captureTouchedBefore`, `rememberToolFile`, `finishToolFile`, `addFile`, `recordTurnFiles`, `turnFilesFor`
- `src/server/claude-subagents.js` — Claude subagents: grouping steps from the stream's events, the usage outside the main loop, reading the `subagents\` records
- `src/server/codex-child-sessions.js` — recognizing helper sessions and reading their work logs
- `src/server/context-usage.js` — `createContextUsage`, `agyEstimate`
- `src/server/context-monitor.js` — `createContextMonitor`, `ctxLive`, `ctxCodex`, `ctxFinish`, `claudeCtxProbe`, `ctxView`
- `src/server/context-continuation.js` — `tcToolOn`, `contextResetLimit`, `maybeStartFresh`, `prepareCross`, `turnQuery`

### Projects, versions and recovery

- `src/server/project-routes.js` — `createProjectRoutes`, `listProjects`, `realGroup`, `assignConversation`, `createFolder`, `updateProject`, `snapshot`, `restore`, `gitInit`
- `src/server/project-records.js` — `openProjectRegistry`, `createProjectRecords`, `resolveProject`, `projEnv`, `linkSession`, `convProjectOf`, `scheduleHookMap`, `writeHookMapNow`, `startProjectRecords`
- `src/server/work-stores.js` — `openWorkStores`, `workFolders`, `openTurnContext`, `shouldVersion`, `autoExcludes`, `checkStudioProjects`
- `src/server/work-branch.js` — `createWorkBranch`
- `src/server/version-routes.js` — `createVersionRoutes`, `match`, `backupPage`, `backup`, `context`, `record`, `studio`, `workflow`, `evaluate`
- `src/server/snapshot-git.js` — `createSnapshotGit`, `git`, `snapshotsOn`, `activeJobs`
- `src/server/snapshots.js` — `createSnapshots`, `takeSnapshot`, `restoreSnapshot`, `pruneSnapshots`, snapshot list and persistence

### Side pane

- `src/server/file-scope.js` — `createFileScope`, `scope`, `never`, `vaultFiles`
- `src/server/file-view.js` — `createFileView`, `secretName`, `decodeText`
- `src/server/terminals.js` — `createTerminals`, `pickProvider`, `shellEnv`
- `src/server/browser-pane.js` — `createBrowserPane`, `findBrowser`, `checkUrl`
- `src/server/chrome-tab.js`, `chrome-channel.js`, `chrome-extension-zip.js`, `chrome-extension/` — Chrome pairing by conversation, session checks, extension download and permission management
- `chrome-extension/worker.js` manages each connection with `tab-session.js` or `gemini-session.js`. The toolbar view in `popup.js` can close while sessions remain active. The badge counts pending reviews. Decisions must match both the connection and the request.
- `src/server/gemini-web.js`, `src/server/gemini-tools.js`, `web/gemini-web.js` and `chrome-extension/gemini*.js` handle chat routing and recovery, action checks with a fresh identifier per request, result sharing and recording. Only the connected extension can change auto-approval. The server checks that the grant held when an HTTPS user sent a question or shared a result is still active at delivery. Turning it off and back on never approves earlier requests. `ask_gemini_web` always requires individual review in the same conversation’s account connection.

### Related files

- `src/studio/ops/turn-context.js` — `deleteTurns` removes turn records up to each deletion timestamp
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js`, `hooks/agentchat-mcp.js`, `hooks/approval-mcp.js`
- `src/versions/work-versions.js` — DB file name, auto-push scheduling
- `src/backup/backup-automatic.js` — backup trigger and queue
- `src/auth/secret-vault.js` — vault and master key location
- `bin/server.js`, `bin/option-a.js`, `bin/lab.js`, `bin/worker.js`, `deploy/start-nas.js`, `package.json`
- `web/chat.html`, `web/chat-ui.js` — send body, polling intervals, browser storage
