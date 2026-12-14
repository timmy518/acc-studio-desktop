# MCP server setup

**English** | [한국어](../ko/mcp.md)

> As of 2026-12-15 · v1.9.0

This program has three MCP servers. `agentchat-mcp.js` gives the models conversation tools, and `approval-mcp.js` turns Claude's approval requests into cards on screen. `claude-mcp.js` is used when another program outside the window, such as Codex, calls Claude Code. This document explains what the three servers are and how the window attaches them to each CLI on every turn. It also covers what happens in window turns to the MCP servers you registered in each CLI yourself.

## Contents

- [The three MCP servers](#the-three-mcp-servers)
- [How the window attaches them on each turn](#how-the-window-attaches-them-on-each-turn)
  - [Claude](#claude)
  - [Codex](#codex)
  - [Antigravity](#antigravity)
- [MCP servers, plugins, skills and hooks you registered](#mcp-servers-plugins-skills-and-hooks-you-registered)
- [Adding your own MCP server, and approvals](#adding-your-own-mcp-server-and-approvals)
- [Using them outside the window](#using-them-outside-the-window)
- [Hooks are not MCP](#hooks-are-not-mcp)
- [Why the tools are kept small](#why-the-tools-are-kept-small)
- [Related documents](#related-documents)
- [Source code](#source-code)

## The three MCP servers

All three are Node.js scripts. They talk over standard input and output (stdio), one JSON object per line, and provide only tools (`tools/list`, `tools/call`). There is no package to install separately.

| File | Server name | What it does | Who starts it |
|---|---|---|---|
| `hooks/agentchat-mcp.js` | `agentchat` | Tools to look at other conversations, send messages, delegate, change settings, use the side pane's terminal and browser, read records and branch. Each tool is a passage to `/api/agent/*` of the chat window server on this PC. The tools are described in [Internal tools the models use](agent-tools.md). | The window, on every turn |
| `hooks/approval-mcp.js` | `approvals` | A single `ask` tool. When Claude Code wants to use a tool that needs approval, it calls this tool, which passes the request to the server's `/api/approval/ask`, shows an approval card on screen and returns your answer. If it cannot reach the server, or there is no answer within 11 minutes, it denies. An approval card ends as declined after 10 minutes, so the extra minute is there to receive that refusal. Every call carries the turn's key (`AGENT_CHAT_KEY`). | The window, on every Claude turn |
| `hooks/claude-mcp.js` | `claude-bridge` | `claude_sessions`, `claude_ask`, `claude_resume`. Runs Claude Code on your PC (`claude -p`) with your Claude subscription. | You, by registering it in another program |

Environment variables they read:

| Environment variable | Used by | Meaning |
|---|---|---|
| `AGENT_CHAT_PORT` | agentchat, approvals | Chat window server port. Without it, 47862 (the same as the server's default port) |
| `AGENT_CHAT_JOB` | agentchat, approvals | The number of the turn that started this server. With it the server knows which conversation, model and permission the call belongs to |
| `AGENT_CHAT_MAX_WAIT` | agentchat | Maximum wait (seconds) of tools that wait. Antigravity turns get 150 |
| `AGENT_CHAT_SETTINGS` | agentchat | `1` turns on the `settings` tool |
| `AGENT_CHAT_TERMINAL` | agentchat | `1` turns on the `terminal` tool. The server passes it, among the turns that get `settings`, only when this PC can start a terminal (node-pty or the Codex CLI) |
| `AGENT_CHAT_BROWSER` | agentchat | `1` turns on the `browser` tool. The server passes it, among the turns that get `settings`, only when this PC has Chrome or Chromium |
| `AGENT_CHAT_TURN_CONTEXT` | agentchat | `1` turns on the `turn_context` tool |
| `WORK_BRANCH_KEY` | agentchat | When present, turns on the `work_branch` tool. A key for that turn only |
| `WORK_CONTEXT_INDEX` | agentchat | `1` turns on the `context_index` tool |
| `WORK_CAP` | agentchat | When present, turns on the `work_version` tool (branch copy turns) |
| `AGENT_CHAT_CONV`, `AGENT_CHAT_PROJECT`, `AGENTS_PROJECT_MAP` | (for hooks) | Passed in the agentchat server environment for Claude and in the process environment for Codex. The record hooks use them to write the conversation and project |
| `CLAUDE_BIN` | claude-bridge | Path of the `claude` executable. Without it, it looks in `%USERPROFILE%\.local\bin\claude.exe`, `%APPDATA%\npm\claude.cmd`, then `where claude`, in that order |

Note: the window always passes `AGENT_CHAT_PORT` when it starts them. If you register `agentchat-mcp.js` outside the window and run the server on a port other than 47862 (with the `PORT` environment variable or a number as a run argument), set `AGENT_CHAT_PORT` to match ([Using them outside the window](#using-them-outside-the-window)).

## How the window attaches them on each turn

The window does not edit your CLI settings files. On every turn it adds the servers for that turn only, through run arguments. If a server file is missing, that server is not attached.

### Claude

The window starts Claude Code with `claude -p --output-format stream-json --verbose …` and feeds the request through standard input. The MCP-related arguments are these.

```
--mcp-config '{"mcpServers":{
    "approvals":{"command":"<node path>","args":["<program folder>/hooks/approval-mcp.js"]},
    "agentchat":{"command":"<node path>","args":["<program folder>/hooks/agentchat-mcp.js"],
                 "env":{"AGENT_CHAT_PORT":"…","AGENT_CHAT_JOB":"…", …}}}}'
--permission-prompt-tool mcp__approvals__ask
--settings '{"crossSessionInbound":"accept"}'
```

- `--permission-prompt-tool mcp__approvals__ask`: in print mode (`-p`) Claude Code cannot ask a person, so it calls this tool when it needs approval. An approval card then appears in the window.
- `--settings '{"crossSessionInbound":"accept"}'`: needed to receive messages from other models into the inbox of the running session. It is added only to turns that have the agentchat server.
- Arguments per permission: Auto is `--permission-mode auto --allowedTools mcp__agentchat` (Claude Code's auto mode) and Bypass is `--permission-mode bypassPermissions`. Safe is `--permission-mode manual`; Read-only is `manual` with the edit and shell tools forbidden (`--disallowedTools Edit Write NotebookEdit Bash PowerShell`); Plan only is `--permission-mode plan`.
- The approvals server is attached to every Claude turn whatever the permission, and asks with the turn's key (`AGENT_CHAT_KEY`). When the CLI asks something in a Bypass turn the server allows it without a card; what Claude Code's auto mode hands to the user in an Auto turn is asked with a card.

### Codex

The agentchat server is attached with Codex config overrides (`-c`). Both ways of running use the same arguments.

```
-c mcp_servers.agentchat.command="<node path>"
-c mcp_servers.agentchat.args=["<program folder>/hooks/agentchat-mcp.js"]
-c mcp_servers.agentchat.env={AGENT_CHAT_PORT="…",AGENT_CHAT_JOB="…", …}
-c mcp_servers.agentchat.tool_timeout_sec=1560
-c mcp_servers.agentchat.default_tools_approval_mode="approve"
```

- `default_tools_approval_mode="approve"`: makes Codex not ask for approval for these tools. What may be sent or stopped is decided by the chat window server from the turn's permission.
- `tool_timeout_sec=1560`: set generously because a delegation can wait up to 1,500 seconds.
- **app-server mode (default):** each turn starts one `codex app-server <-c arguments above>` process. In this mode Codex can ask the window, so command, patch, extra permission and MCP server confirmation requests (such as computer use's "allow app use") become approval cards. The process environment also gets `MCP_TOOL_TIMEOUT=1800000`. For details see [Permissions and approval cards](permissions.md).
- **exec mode (the old way):** used when you set **Tools ▾** → **Codex approvals** → **When Codex asks for approval** to **Decline without asking (old way)** (this is not in ⚙ Settings). It has the form `codex exec --json --skip-git-repo-check --sandbox <workspace-write|read-only> <-c arguments above> -C <working folder> -`, and a continuing turn is `resume <session> -`. This mode cannot ask, so Codex refuses such requests by itself, and messages from other models cannot be put into a running turn.

### Antigravity

The default is ACP. The window starts `agy acp` and uses `session/new` for a new conversation or `session/resume` to continue one. If the CLI rejects the resume request and is still running, the server retries with `session/load`. Replayed messages during loading stay out of the current turn. The `mcpServers` list contains one agentchat entry when window tools are available and is empty otherwise.

```
{"name":"agentchat","command":"<node path>","args":["<program folder>/hooks/agentchat-mcp.js"],
 "env":[{"name":"AGENT_CHAT_PORT","value":"…"},{"name":"AGENT_CHAT_JOB","value":"…"},
        {"name":"AGENT_CHAT_MAX_WAIT","value":"150"}, …]}
```

- Antigravity cuts tool calls off at 3 minutes. So `AGENT_CHAT_MAX_WAIT=150` is set to make delegation, answer waits and approval waits return "still in progress" before then.
- The approvals server is not attached. Antigravity's approval requests come as ACP `session/request_permission`, and the server decides by permission or shows a card.
- If you use print mode with the server environment variable `AGY_PRINT=1`, the agentchat server is not attached. That mode runs without the conversation tools.

## MCP servers, plugins, skills and hooks you registered

What was confirmed from the window's run arguments and what was not are listed separately.

| CLI | Confirmed from the run arguments | Conclusion |
|---|---|---|
| Claude | Model turns do not use `--strict-mcp-config` (it is used only for the helper call that checks usage). `--settings` only adds one setting, and no argument restricts the settings sources. | Claude Code reads the MCP servers, plugins, skills and hooks you registered in Claude Code as usual. The window's two servers are added on top. What is actually loaded is up to Claude Code. |
| Codex | The `-c` overrides only add `mcp_servers.agentchat.*` and touch nothing else. A test (`tests/token-opt`) checks that `[mcp_servers.claude]` in the user settings is not turned off. | The MCP servers and hooks in your `config.toml` are used as they are in the window's Codex turns too. |
| Antigravity | Only agentchat is passed to the ACP session. | Whether Antigravity also loads the MCP servers you registered separately in an ACP session was not confirmed. The hook (`handoff-agy.js`) was built on the assumption that it runs, because this hook is the passage for messages from other models. It was not confirmed with a real Antigravity turn. |

Note: if you registered `claude-mcp.js` in Codex, the window's Codex turns can also call `claude_ask` and the others. A Claude run called this way is not a window turn. It bypasses the window's approval cards and records, runs with that tool's `permission_mode` (file edits allowed by default) and uses your Claude subscription limits. The proper way for Codex to hand work to Claude in the window is `delegate`.

## Adding your own MCP server, and approvals

The window has no screen for registering MCP servers. If you register one in a CLI's usual settings, it is used in the window's turns too, as in the table above. For Claude, register it in Claude Code's MCP settings; for Codex, under `[mcp_servers.<name>]` in `%USERPROFILE%\.codex\config.toml`. For Antigravity, this was not confirmed, as noted above.

Approval of those tools depends on the permission.

| Permission | Claude | Codex (app-server) | Antigravity |
|---|---|---|---|
| Safe | An approval card when the CLI asks. Tools allowed in advance in the Claude Code settings are not asked about | A card when the MCP server or Codex asks for confirmation | Card |
| Auto | The allow list has only `mcp__agentchat`; what Claude Code's auto mode hands to the user is asked with a card | Codex's automatic review judges and its verdicts are noted on the turn card | Allowed |
| Bypass | Every check is skipped. Anything the CLI asks anyway, the server allows without a card and leaves "(auto-allowed)" on the turn card | Allows each request at once and notes it on the turn card | Allowed |
| Read-only | A card when the CLI asks | Denies without asking anything | Denied if the tool kind is edit, delete, move or execute; otherwise a card |
| Plan only | Follows Claude Code's plan mode rules (not confirmed) | Same as Read-only | Same as Read-only |

Whether Codex asks for confirmation at all when it calls a user MCP tool depends on that server's Codex settings. In exec mode it cannot ask, so Codex refuses by itself. For the card buttons and **Always allow**, see [Permissions and approval cards](permissions.md).

## Using them outside the window

### claude-mcp.js — calling Claude Code from another program

Purpose: lets an MCP client such as the Codex app or the Codex CLI list your Claude Code sessions, hand it new work or continue an existing session. It runs on its own, independent of the window.

| Tool | What it does | Main arguments |
|---|---|---|
| `claude_sessions` | List of recent sessions in `%USERPROFILE%\.claude\projects` (session id, working folder, first request, modification time, size) | `limit` (1–50, default 10), `cwd` (only sessions of that folder) |
| `claude_ask` | Runs `claude -p` in a new session | `prompt` (required), `cwd` (home folder if missing), `permission_mode`, `allowed_tools`, `max_turns`, `model`, `timeout_sec` |
| `claude_resume` | Continues an existing session | `session_id` and `prompt` (required), `cwd` (finds that session's folder if missing), the rest as above |

- `permission_mode` is one of `acceptEdits` (file edits allowed, default), `manual` (anything that needs approval is denied), `plan` (plan only) and `dontAsk` (everything that would ask is denied). `bypassPermissions` is not accepted.
- The run time is 1,500 seconds by default and 3,000 seconds at most; after that the process is ended. `claude session_id: …` is added at the end of the result. Pass this id to `claude_resume` to continue.
- It uses your Claude subscription limits.

Example of registering it in Codex (`config.toml`):

```toml
[mcp_servers.claude]
command = "node"
args = ["<program folder>/hooks/claude-mcp.js"]
```

`claude_ask` can take a long time, so it is a good idea to set Codex's tool time limit generously. The window gives its own server this value with `tool_timeout_sec`. Check the Codex documentation for whether Codex accepts this key with the same meaning for other servers.

### agentchat-mcp.js — conversation tools in a session outside the window

This server was made for window turns. From the code, part of it works when registered in a session outside the window. It has not actually been tested, though.
- There is no turn number (`AGENT_CHAT_JOB`), so the server treats the call as one from "an unknown turn".
- `list_conversations`, `conversation_status` and `read_conversation` work.
- With `leave_note`, the sender is written as "an unknown conversation".
- `send_to_conversation` does not put the message into a running turn even if the other side is working; it starts a new turn with the Safe permission.
- `stop_conversation` also works.
- `delegate`, `reply`, `settings` and `turn_context` need a running turn and are refused. `terminal` and `browser` are listed only when the window passes `AGENT_CHAT_TERMINAL` or `AGENT_CHAT_BROWSER`, so they do not show unless you set those yourself, and even then they are refused for want of a running turn.
- The chat window server must be running on this PC, and `AGENT_CHAT_PORT` must match the server port.

Example registration (Codex `config.toml`):

```toml
[mcp_servers.agentchat]
command = "node"
args = ["<program folder>/hooks/agentchat-mcp.js"]
env = { AGENT_CHAT_PORT = "<server port>" }
```

### approval-mcp.js

The approval passage of Claude turns started by the window. It is not meant to be registered and used outside the window.

## Hooks are not MCP

The other three files in the `hooks/` folder are not MCP servers but scripts registered as hooks of each CLI. They are not tools that models call; the CLI runs them at fixed moments (session start, just before a request, end of a turn).

- `handoff.js`: the hook for Claude Code and Codex. When a turn ends it writes the request and answer to the shared record (`handoff.jsonl`), and on a new request and at session start it adds what other models did as context.
- `handoff-agy.js`: the hook for Antigravity. It does the same recording. In window turns, right before each model call it picks up the messages from other models that have piled up in the window and adds them.
- `handoff-project.js`: a part used by the two hooks above. It reads the `project-map.json` the server writes and narrows the records to add to the same project.

The principle is in [How it works](how-it-works.md), and how to register them is in [Installation and first setup](getting-started.md).

## Why the tools are kept small

The descriptions and argument definitions of all tools go into the prompt on every turn. The code comments give this as the reason in several places. So the following was done.

- Conditional tools are attached only to the turns that need them. `turn_context` is attached only to sessions newly started with a context bundle, `settings` only to turns you sent yourself, and `terminal` and `browser` only to such turns when this PC has the feature.
- Tool descriptions are kept short. A test (`tests/token-opt/token-opt-test.js`) checks that all the default tool definitions together stay within 3,600 characters, and `tests/agent-settings` checks that the `settings` definition stays within 700 characters. Measured directly for this document: the 9 default tools are 3,589 characters, 4,085 with `settings`, and 7,229 for all 13 when every conditional tool is attached.
- The `[Window tools]` notice is sent once per session rather than every turn, and again every 20 turns in the same session (in case a long session gets compacted).

## Related documents

- [Internal tools the models use](agent-tools.md)
- [What you can hand to the agents](agent-settings.md)
- [Permissions and approval cards](permissions.md)
- [How it works](how-it-works.md)
- [Installation and first setup](getting-started.md)
- [Environment variables, run arguments and settings files](settings-env.md)

## Source code

- `hooks/agentchat-mcp.js`, `hooks/approval-mcp.js`, `hooks/claude-mcp.js`
- `hooks/handoff.js`, `hooks/handoff-agy.js`, `hooks/handoff-project.js` (header comment)
- `src/server/live-view.js` — the `createCodexAppServer` call, `PORT`
- `src/server/agent-routes.js` — `/api/approval/ask`, `/api/agent/*`
- `src/server/agy-acp.js` — `startAgyAcp`, `agyPermission` (`session/new`, `session/resume`, `session/load`)
- `src/server/agent-command.js` — `buildCommand`, `toolEnv`, `codexToolArgs`, `agyMcpServers`
- `src/server/codex-appserver.js` — app-server run, policies per permission, handling of MCP confirmation requests
- `tests/token-opt/token-opt-test.js`, `tests/agent-settings/agent-settings-test.js`
