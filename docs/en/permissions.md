# Permissions and approval cards

**English** | [한국어](../ko/permissions.md)

> As of 2026-12-26 · v1.9.18

**Permission** in the composer decides whether a model edits files or runs commands without asking, asks with an approval card, or is blocked. Since 1.5.0 the permissions follow each program's own modes (Claude Code, Codex, Antigravity) as they come, and one more, **Bypass**, skips ordinary approval prompts. Even under the same permission name the CLIs differ, so the way the permission is passed on and the details of its behaviour differ. This document describes, based on the code, what each of the five permissions does for each model, how approval cards appear and what happens when you do not answer, and the security limits you must know about.

**[Gemini Web](side-pane.md#gemini-web)** has its own approval dialog. Auto and Bypass automate reads only. Review each file change, command or assignment, then edit the result before sharing. Read-only blocks changes and commands. Plan only blocks local tools. In account mode, **Auto-approve questions from other devices and models** skips per-request Chrome confirmation for both HTTPS sign-ins to the same server with remote browser control enabled and model questions in the same conversation (`ask_gemini_web`). Chrome still asks about other sign-ins on individual tab links. Click the numbered icon to review pending requests. Closing the popup leaves a decision pending.

## Contents

1. [The five permissions at a glance](#1-the-five-permissions-at-a-glance)
2. [Claude](#2-claude)
3. [Codex](#3-codex)
4. [Antigravity](#4-antigravity)
5. [Approval cards](#5-approval-cards)
6. [The Codex approval method and the Always allow list](#6-the-codex-approval-method-and-the-always-allow-list)
7. [Permissions of turns started by delegation, forwarding and the like](#7-permissions-of-turns-started-by-delegation-forwarding-and-the-like)
8. [Permissions of the window tools, settings tool and work branch tool](#8-permissions-of-the-window-tools-settings-tool-and-work-branch-tool)
9. [Warning: turns on the same PC can call the server without a password](#9-warning-turns-on-the-same-pc-can-call-the-server-without-a-password)

---

## 1. The five permissions at a glance

<p align="center">
  <img src="../images/en/dark/chat-mode-list.png" alt="The five choices of the composer's Permission box" width="100%">
</p>

*To show the unfolded list, the picture was taken with the select box turned into a list.*

On screen they are called **Safe · asks first**, **Auto · reviews risky steps**, **Bypass · never asks**, **Read-only** and **Plan only**. The table below shortens them to Safe, Auto, Bypass, Read-only and Plan only.

| | Safe | Auto | Bypass | Read-only | Plan only |
|---|---|---|---|---|---|
| **Claude** | Only eligible edits inside the working folder are auto-allowed (§2). Commands (Bash, PowerShell), web and MCP tools ask with a card | Claude Code's auto mode (`auto`). Claude Code's own reviewer lets safe steps run and stops risky ones. Whatever it still asks about is a card | `bypassPermissions`. Nothing is asked. Anything asked anyway, the server allows without a card | Edit and command tools are blocked. An edit or command request that reaches the server is refused at once. Anything else the CLI asks about asks with a card | Claude Code's plan mode. A request to leave the plan and run is refused at once |
| **Codex** (default: app-server runner) | Sandbox that can write to the working folder. Commands and file changes outside the sandbox, network, extra permissions and app use ask with a card | Same sandbox. Codex's automatic review (`auto_review`) judges what Codex would ask, in place of a person | No sandbox (`danger-full-access`), no approvals (`never`). An approval that still comes, the server allows right away, for that one request only | Read-only sandbox. Nothing is asked; everything is declined | Same as Read-only |
| **Codex** (old `exec` runner) | Sandbox that can write to the working folder. It cannot ask, so Codex itself declines requests outside the sandbox | `--approve-for-me --sandbox workspace-write` (Codex's automatic review) | `--dangerously-bypass-approvals-and-sandbox` | Read-only sandbox | Same as Read-only |
| **Antigravity** (ACP) | Edits inside the folder do not ask. Other requests that need permission ask with a card | Antigravity's auto mode (`auto`). Whatever it still asks about is a card. Without auto mode on the account it works as Safe | The server allows every request (including deletes and moves) without asking | Edits, deletes, moves, commands and mode switches are declined. Other requests ask with a card | Plan mode. Same decline rules as Read-only |

Good to know:

- **Auto leaves it to each program.** Claude Code's auto mode and Codex's automatic review judge every step with a reviewer model on the program's side, so those judgements use a little more of each subscription's allowance. Claude edit requests that reach the server also go through the path checks in §2.
- **When Auto is not available**: Claude Code falls back to its default permissions when its plan, the model or fast mode rules out auto mode. The turn card then says **Claude's auto mode is not available for this model or plan, so commands are asked about as in Safe.** and asks as Safe does. A Codex build without automatic review says **This Codex does not take automatic review, so it asks through approval cards as in Safe.**, and an Antigravity account without auto mode says **Antigravity offers no auto mode on this account, so commands are asked about as in Safe.**
- **Bypass has an exception for enabling remote control (§8).** Deleting files, writing outside the working folder, commands outside any sandbox, settings changes and merges a project wants reviewed by a person all go ahead at once. What a model asks the user for (a question, terminal input, handing a sign-in in the browser over) and opening a link are requests, not permissions, so they still show. With Bypass chosen, the composer's Permission box turns red.

Requests the server allowed on your behalf under Bypass are left on the turn card. For Claude and Antigravity it is **⚙ tool name · content (auto-allowed)**; for Codex it is **ℹ … — allowed without asking (Bypass)**. Under Safe and Auto, Claude's auto-allowed edits are left as **(edit auto-allowed)**, and the verdicts of Codex's automatic review as **ℹ Codex auto-review allowed (risk …): …**.

The permission when the window first opens is set by ⚙ Settings → **When the window first opens** → **Permission** (Safe by default, saved on the server). The permission is set per turn, and there is no button to change the permission of a running turn.

---

## 2. Claude

For Claude turns running on the server PC the server runs `claude -p --output-format stream-json --verbose …` and feeds the request through standard input. The launch arguments added per permission are:

| Permission | Launch arguments |
|---|---|
| Safe | `--permission-mode manual` |
| Auto | `--permission-mode auto --allowedTools mcp__agentchat` |
| Bypass | `--permission-mode bypassPermissions` |
| Read-only | `--permission-mode manual --disallowedTools Edit Write MultiEdit NotebookEdit Bash PowerShell` |
| Plan only | `--permission-mode plan --disallowedTools Edit Write MultiEdit NotebookEdit Bash PowerShell` |

Under Auto only the window tools (`mcp__agentchat`) are on the allowed list, because the window tools ask or refuse for themselves by permission ([section 8](#8-permissions-of-the-window-tools-settings-tool-and-work-branch-tool)).

Every permission also gets `--permission-prompt-tool mcp__approvals__ask` and the approval MCP server (`hooks/approval-mcp.js`). When the CLI needs permission it calls this tool, and the tool asks the server's `/api/approval/ask` with the turn's key. The server answers in this order:

1. A request that is not a running turn's own, or whose key does not match, is refused at once. No card shows.
2. If a Read-only or Plan only turn asks about a file edit tool (Edit, Write, MultiEdit, NotebookEdit) or a command (Bash, PowerShell), it is refused at once with **(denied: Read-only)**. A Plan only turn that tries to leave the plan and run (`ExitPlanMode`) is refused and told to report the plan as its answer.
3. Under Safe and Auto (`safe`, `auto`), the server marks `Edit`, `Write`, `MultiEdit` and `NotebookEdit` **(edit auto-allowed)** only for verified paths inside the working folder (`job.cwd`). It resolves the real path, using the closest existing parent for a new file. Outside paths, `.git/hooks`, server secret, state, vault, backup and CLI account directories, and unverifiable paths trigger an approval card. Bypass is unchanged.
4. Among the window tools, the lookup tools (`list_conversations`, `conversation_status`, `read_conversation`) and the settings, terminal and browser tools are allowed at once. These tools are asked about separately by the server when they change something ([section 8](#8-permissions-of-the-window-tools-settings-tool-and-work-branch-tool)).
5. Reading a file attached through this window with Read is allowed at once.
6. A tool for which **Keep allowing this tool for this task** was pressed in this turn is allowed at once.
7. In a Bypass turn anything is allowed without a card and **(auto-allowed)** is left.
8. WebSearch and WebFetch in a **Read allowed** debate turn are allowed at once.
9. Everything else raises an approval card. That includes what Claude Code's auto mode hands to the user in an Auto turn.

Good to know:

- On Windows Claude Code runs commands with PowerShell, so Bash and PowerShell are listed together.
- If the CLI asks about a tool Read-only does not block (web reading, MCP tools and so on), a card appears.
- The window's Claude turns run with `--settings {"crossSessionInbound":"accept"}` so that they can receive messages from other models ([Features 4.10](features.md#410-working-models-asking-each-other-questions)).
- What Claude Code's auto mode lets through and what it stops is Claude Code's own behaviour and could not be confirmed in this repository. The tables above are the arguments the server passes and the rules by which the server answers.

---

## 3. Codex

A Codex turn runs in one of two ways. The default is the app-server runner (`codex app-server`); the **Codex approvals** panel can switch to the old runner (`codex exec`) ([section 6](#6-the-codex-approval-method-and-the-always-allow-list)).

### 3.1 App-server runner (default)

For every turn one `codex app-server` is started and a thread is opened over JSON-RPC. The policy per permission (`policyFor`) is:

| Permission | `approvalPolicy` | `sandbox` | `approvalsReviewer` | When an approval request comes |
|---|---|---|---|---|
| Safe | `on-request` | `workspace-write` | `user` | Asked with a card |
| Auto | `on-request` | `workspace-write` | `auto_review` | Codex's automatic review judges it, and its verdicts are left on the turn card as notices. A request that still reaches this window is asked with a card |
| Bypass | `never` | `danger-full-access` | `user` | The server allows that one request right away and leaves a notice |
| Read-only | `never` | `read-only` | `user` | Declined without asking |
| Plan only | `never` | `read-only` | `user` | Declined without asking |

In every permission but Auto, approvals come to this window even if your Codex settings name another reviewer. If the sandbox Codex actually opened is wider than the one asked for (overridden by a managed policy or `config.toml`), the turn is not started and ends with an error. A Codex build that does not take `auto_review` gets the reviewer `user` instead, runs as Safe, and a notice says so. A `readOnly` request also aborts before the turn starts if the returned sandbox reports `networkAccess === true`.

Requests Codex asks about, and how they are handled:

| Codex request | Safe, Auto | Bypass |
|---|---|---|
| Running a command outside the sandbox, network access | Card **Run command** / **Network access** | Allowed at once, notice **Outside the sandbox: …** |
| A file change outside the sandbox | Card **File change** | Allowed at once, notice **n file changes outside the sandbox** |
| Extra permissions (file system, network) | Card **Extra permissions** | Allowed for that turn only, notice |
| Approval for an MCP server's tool use (for example computer use "may I use this app?") | Card (goes ahead without asking if allowed earlier **for this conversation** or **always**) | Allowed at once, nothing remembered |
| A link an MCP server wants opened | Card **OK** / **Decline** | Card (shows under Bypass too) |
| A multiple-choice question from the model to the user | Card **Question from Codex** | Card (shows under Bypass too) |

Under Auto, Codex's automatic review judges these requests first, so most of them never reach this window.

Good to know:

- A request that does not say what it would run or change is declined even under Bypass.
- An MCP request that wants an input form filled in is declined, because this window cannot fill one in. A question asking for free text or a secret gets an empty answer.
- If an approval request arrives in a Read-only or Plan only turn, the notice **Codex asked for approval; declined without asking because this is a Read-only / Plan only turn** is left, and nothing allowed earlier is applied.
- Bypass runs commands without a sandbox, with this PC's user rights.
- The window tools (agentchat) are attached with `default_tools_approval_mode="approve"`. Codex does not ask about these tools; the server applies its own permission rules ([section 8](#8-permissions-of-the-window-tools-settings-tool-and-work-branch-tool)).

### 3.2 Old runner (`exec`)

It runs as `codex exec --json --skip-git-repo-check …`.

| Permission | Launch arguments |
|---|---|
| Safe | `--sandbox workspace-write` |
| Auto | `--approve-for-me --sandbox workspace-write` (Codex's automatic review, sandbox that can write to the working folder) |
| Bypass | `--dangerously-bypass-approvals-and-sandbox` |
| Read-only, Plan only | `--sandbox read-only` |

In this runner Codex has no way to ask a person. Under Safe, Codex itself declines requests that would have to leave the sandbox, and no approval card appears. The model is passed with `-m` and the effort with `-c model_reasoning_effort="…"`.

Plan only runs in a read-only sandbox under both runners; no argument that turns on a plan mode in Codex was found.

---

## 4. Antigravity

The default is `agy acp` (Agent Client Protocol). After opening a session the server sets the mode with `session/set_mode`. If auto mode cannot be set, it falls back to `accept-edits` and asks as Safe; if any other mode cannot be set, the turn ends, so that it never runs in a looser mode than asked.

| Permission | ACP mode | What the server does (`agy-acp.js` / `agyPermission`) |
|---|---|---|
| Safe | `accept-edits` | The CLI does not ask about edits inside the folder. Other requests the CLI asks permission for are asked with a card. |
| Auto | `auto` (`accept-edits` when the account has none) | Antigravity's auto mode judges. Requests the CLI still asks permission for are asked with a card. |
| Bypass | `accept-edits` | Every request the CLI asks permission for (commands, files, deletes and moves, search, web) is allowed by the server at once and **(auto-allowed)** is left. |
| Read-only | `default` | Edit, delete, move, command and mode switch (`switch_mode`) requests are declined with **(denied: Read-only)**. Other requests are asked with a card. |
| Plan only | `plan` | The same decline rules as Read-only (**(denied: Plan only)**). Other requests are asked with a card. |

Good to know:

- The Antigravity CLI ends a turn silently when one request is declined. So the server adds a note saying what was declined (`[Automatic notice]`) and carries the turn on up to twice. The progress card shows **Continuing without the denied request: …**. A turn that only gets declines and never answers ends as failed.
- Read-only and Plan only turns get a note in front of the request saying that files cannot be changed and shell commands cannot be run.
- Reading a file attached through this window is not asked about. Nor are reading, searching and looking things up in a **Read allowed** debate turn.
- **Print mode** applies when `AGY_PRINT=1`. In Read-only and Plan only, `agyPreApproved` checks `~/.gemini/antigravity-cli/settings.json` and the project’s `<cwd>/.gemini/settings.json` each turn. A nonempty `permissions.allow` or `toolPermission` set to `always-proceed` or `proceed-in-sandbox` triggers print mode. Corrupt or unreadable settings trigger the same restrictions. Missing or empty files count as unconfigured.
- Print mode uses `--mode accept-edits` without cards or window tools. For Read-only and Plan only, `--settings` sets `permissions.deny` to nine patterns. `write_file(*)`, `command(*)`, `edit_file(*)`, `write_to_file(*)`, `replace_file_content(*)`, `multi_replace_file_content(*)`, `run_command(*)`, `delete_file(*)`, `move_file(*)`.

### 4.1 Blocking paid credits

- This window uses Antigravity on its subscription allowance only. If `useG1Credits` in agy's settings (`~/.gemini/antigravity-cli/settings.json`) or `userSettings.useAiCredits` in the settings it shares with the Antigravity app (`~/.gemini/config/config.json`) is on, the Antigravity turn is not started and ends with "Not run because **Use AI Credits** is on". Turn it off in agy's `/config` or in the Antigravity app's settings and send again.
- In print mode, every run puts `useG1Credits:false` into `--settings` (for that run only, not saved).
- The environment variable `AGY_ALLOW_CREDITS=1` lifts this block. The turn card then carries the notice "Warning: running with **Use AI Credits** on … paid credits may be used".

---

## 5. Approval cards

<p align="center">
  <img src="../images/en/dark/chat-approval-command.png" alt="An approval card that appeared below the history when Claude tried to run a command" width="100%">
</p>

*The **⚠ Approval request · Claude** header, the command to run, **Show full input** and three buttons are visible. The card for Codex app use is not in this picture.*

### 5.1 What it looks like

The card appears at the very bottom of the history (below the progress cards). Its header holds **⚠ Approval request · model name**, the time of the request and the **tool name** or **request name**; below come a one-line explanation, a summary such as the command, file or URL, **Show full input** (unfolds the whole input, up to 30,000 characters) and the buttons. The summary shows up to 1,600 characters as they are; a longer one keeps the head and the tail and shortens the middle to **(n characters omitted in the middle)**, so that something like `&& rm -rf …` at the end of a command is never hidden. Once answered, the buttons are replaced by **✓ Allowed** / **✕ Declined** (or the name of the button pressed), and the card disappears after 6 seconds.

The card is always visible whatever conversation is selected. Even if a turn of another conversation asks, it appears on the current screen. With browser notifications on, a sound plays when a card appears, and when the tab is hidden its title becomes "(n) Approval request · ACC Studio".

### 5.2 Kinds and buttons

| Card (tool or request name in the header) | Who raises it | Buttons |
|---|---|---|
| Claude tool (for example `Bash`, `PowerShell`, `WebFetch`, `mcp__agentchat__delegate`) | Claude Safe, Auto and Read-only turns | **Allow** **Keep allowing this tool for this task** **Decline** |
| Antigravity tool (commands, files, search and so on) | Antigravity Safe, Auto, Read-only and Plan only turns | **Allow** **Keep allowing this tool for this task** **Decline** |
| **Run command** / **Network access** | Codex Safe turns (under Auto only what the automatic review hands on) | **Allow** **Allow the same request for this turn** (only when Codex permits) **Decline** |
| **File change** | Codex Safe turns (under Auto only what the automatic review hands on) | **Allow** **Keep allowing this turn** **Decline** |
| **Extra permissions** | Codex Safe turns (under Auto only what the automatic review hands on) | **Allow for this turn** **Decline** |
| **MCP server …** (tool use approval, computer use app approval and the like) | Codex Safe and Auto turns | **Allow once** **Allow for this conversation** (or **Allow the same request for this conversation**) **Always allow** (or **Always allow the same request**) **Decline**. The last two buttons only show when the MCP server permits. |
| **MCP server …** (opening a link) | Every Codex turn that may write | **OK** **Decline** |
| **Question from Codex** | Every Codex turn that may write | One button per option (up to 6), **Don't answer** |
| **Change setting** | When a model tries to change a value with the settings tool (Safe, and some keys under Auto, see §8 for remote control) | **Allow** **Keep allowing this tool for this task** **Decline** |
| **Merge branch** | When a model tries to merge a branch into the folder with `work_branch` (Safe, and Auto for required human review or changes to protected files) | **Allow** **Keep allowing this tool for this task** **Decline** |
| **Run in terminal** | When the model of a Safe or Auto turn tries to run a command (`run`) in a terminal of the side pane with `terminal`, type into one (`write`) or end one (`kill`). The card shows the command and the folder (or the text to type, the terminal to end) | **Allow** **Keep allowing this tool for this task** **Decline** |
| **Open browser** | When the model of a Safe turn tries to open, with `browser`, a site (origin) it has not opened in that turn yet, or the model of an Auto turn tries to open an address on this PC or the home network. The card shows the site and the address | **Allow** **Keep allowing this tool for this task** **Decline** |
| **Change context record** | When the model of a Safe turn tries to pin or supersede a context index entry | **Allow** **Keep allowing this tool for this task** **Decline** |

What the buttons mean:

- **Allow** / **Allow once** / **OK**: allows this one request only.
- **Keep allowing this tool for this task**: requests with the same tool name are not asked again until this turn ends. The next turn asks again. See §§2 and 8 for exceptions covering edit paths, individual settings and local approvals.
- **… this turn** (Codex): Codex's "for the session" allowance. This window starts a new Codex process every turn, so in practice it lasts this turn.
- **Allow for this conversation**: the same approval (for computer use the same app; otherwise a request with the same server, tool, question and arguments) is not asked again in this conversation. It stays in server memory through **Apply live**. A server restart clears it.
- **Always allow**: saved in the window settings under this PC's name, so it survives a server restart. It can be withdrawn in the **Codex approvals** panel ([section 6](#6-the-codex-approval-method-and-the-always-allow-list)). Nothing is written to Codex's own settings files.
- **Decline** / **Don't answer**: declines. Claude receives "the user declined"; Antigravity carries on without the declined request (section 4).

### 5.3 If you don't answer

- A card waits 10 minutes by default. With no answer by then it counts as declined and the model gets "declined after the wait (10 minutes) ran out".
- The app approval card of Codex computer use waits 4 minutes 30 seconds (Codex gives up after 5 minutes on its side).
- When a model cuts tool calls short (such as Antigravity's settings tool), the card waits correspondingly shorter.
- When a turn ends or is stopped its cards are withdrawn too, and when Codex withdraws a request the card closes with "Codex withdrew the request".
- Claude's approval MCP server waits up to 11 minutes for the server's answer. That is a minute longer than the card's 10, so that the refusal of a card that ran out still gets back.

### 5.4 Answering from another device

- The server sends cards to every open window over the event stream. A window opened after signing in on another device, such as a phone, shows the same card and can answer it. The first answer wins. A newly opened window fetches the waiting cards from the start. Only a window on the server PC can decide a local-only request.
- **Always allow**, however, can only be pressed in a window opened on this PC. Other devices do not see that button, and the server too refuses with "**Always allow** can only be pressed in a window opened on this PC". Use **Allow for this conversation** instead.
- Approval requests of turns running on another PC worker ([multi-device cluster](cluster.md)) come to this server's cards as well.

### 5.5 What Bypass and automatic review leave behind

Instead of a card, what the server or the program decided is left in the turn card's tool lines and notices.

- Bypass, Claude: the tool name and summary followed by **(auto-allowed)**, like **⚙ Bash · command (auto-allowed)**.
- Bypass, Antigravity: **⚙ tool · target (auto-allowed)**.
- Bypass, Codex (app server): a notice like **ℹ Outside the sandbox: … — allowed without asking (Bypass)**.
- Auto, Codex (app server): the automatic review's verdict and reason, like **ℹ Codex auto-review allowed (risk low): …** / **… declined …**.

In folders with the work record on, these are also stored as events of the turn.

---

## 6. The Codex approval method and the Always allow list

<p align="center">
  <img src="../images/en/dark/chat-panel-codex.png" alt="The Codex approval panel: the When Codex asks for approval box, its explanation, the always-allowed items and Withdraw" width="464">
</p>

- **Where**: **Tools ▾** → **Codex approvals**.
- **When Codex asks for approval**:
  - **Show approval cards in this window** (default): the app-server runner. It works as in the table of 3.1.
  - **Decline without asking (old way)**: the `exec` runner. It works as in 3.2.
  - A change is saved on the server and applies from the next Codex turn. If the app-server module cannot be loaded, `exec` is used whatever this says.
- **Always allowed items**: the items for which **Always allow** was pressed on an MCP approval card, with their times. **Withdraw** removes one. The list is saved under this PC's name only; even if the settings file is shared with another PC (on a NAS and so on), the other PC does not inherit it.
- **Good to know**: **Always allow** does not change the Codex app's own settings. Read-only and Plan only turns do not apply this list either.

---

## 7. Permissions of turns started by delegation, forwarding and the like

Turns a person did not send from the composer get their permission by these rules:

| How it started | Permission |
|---|---|
| A model's delegation (`delegate`) | The value the model chose (Read-only, Safe or Auto; Read-only by default), but never higher than the delegating turn's permission. Read-only if the delegating turn is Plan only. The model cannot request `bypass` directly. When Antigravity (Gemini) runs in **Bypass**, its Codex assignments with `safe` or `auto` inherit **Bypass**. A new assignment with no permission or with `readonly` stays read-only. |
| A model sending to another conversation (`send_to_conversation`, when a new turn starts) | The sender’s permission, with `bypass` reduced to `auto` when the recipient is Claude |
| A person sending with **Forward** | The forward panel's **Permission** (the composer's value by default) |
| Automatic review | **Review permission** of the review settings: Read-only (default) or Safe |
| The **Have … review** button, fork | The composer's permission |
| Team run | The **Permission** chosen when running |
| Schedule | The **Permission** set per schedule |
| Debate | **Talk only** and **Read allowed** are Read-only. **Work allowed** takes the composer's permission when it is Auto or Bypass, otherwise Safe |
| Work branch run (`work_branch`'s `run`) | See [Internal tools the models use](agent-tools.md) |

Turns started by delegation, forwarding, a team, a debate, an automatic review, a schedule, a branch or Studio automation (`kind: 'studio'`) have no settings, terminal or browser tool, and cannot stop another conversation or carry a user's instruction. The step limit and the number per turn set in ⚙ Settings → **Forwarding and delegation between models** apply to both delegation and forwarding ([Features 4.9](features.md#49-delegation-the-models-decide-on)).

In [lead mode](lead-mode.md), `command_workers` checks the running lead’s key and the assignment ID. Workers default to read-only. The lead can request Safe or Auto up to its own permission. Workers of a Plan turn are read-only. Workers can only use this tool to ask their lead a question. They share the lead’s folder. When an Antigravity lead runs in Bypass, both Codex and Antigravity workers inherit Bypass for Safe and Auto assignments. Read-only assignments stay read-only. In that case Codex runs commands without a sandbox and can change files outside the working folder.

---

## 8. Permissions of the window tools, settings tool and work branch tool

Other documents cover the detailed rules. This section only sums up where they touch the permissions.

- **The turn's key**: the MCP helpers that run the window tools get a random key the server makes for each turn (`AGENT_CHAT_KEY`) and send it with every call. The server treats only calls with the right key from a running turn (`me.status === 'running'`) that has not been stopped as that turn's, and refuses those without it, or with a wrong one, with 403. Knowing a job id is not enough to act as another turn.
- **Window tools (looking at conversations, sending, notes, stopping, delegating)**: Read-only and Plan only turns cannot send to another conversation (`send_to_conversation`) or stop it (`stop_conversation`). Notes (`leave_note`) and looking things up work. In a Safe turn Claude asks with a card before sending, leaving a note, stopping and delegating, and Antigravity also asks about the window tools other than lookups. Codex does not ask about the window tools. Auto and Bypass turns do not ask. A conversation the user hid cannot be found except by a turn of that conversation itself, and job status (`delegate_status`) shows only jobs of the turn's own conversation or jobs it handed out. Stopping another conversation and carrying a user's instruction (`as_user_instruction`) work only in turns the user sent. [Internal tools the models use](agent-tools.md).
- **Settings tool (`settings`)**: Read-only and Plan only turns can only look. Safe turns ask with a **Change setting** card for every change. Auto turns change at once, but the keys that affect later turns' prompts or permissions (the permission on first open, the Codex approval method, fixed instructions, roles, the automatic review prompt, delegation limits, commit credit, remote control of the side pane) ask even under Auto. Disabling `snapshots`, enabling automatic review with write access or setting `conversation.review.perm` to `safe` also requires approval. For `ask: true`, a remembered grant applies only to that setting in this turn. If a remotely started turn enables `sidePane.remoteTerminal` or `sidePane.remoteBrowser`, someone on the server PC must approve even under Bypass or with a previous grant. Bypass skips other setting approvals. The result is left on the turn card as **⚙ Settings change: …**. [What you can hand to agents](agent-settings.md).
- **Work branch tool (`work_branch`)**: Read-only and Plan only turns see status and diffs only. Omitting `permission` on `run` defaults to `safe` even under a `bypass` parent. The server checks the per-turn limit (`perTurn`) and target model quota. Safe requires **Merge branch** approval for changes. Auto requires it when human review is mandatory or protected files change (`hits.length > 0`). A remembered merge grant for this turn avoids a repeat prompt. Bypass turns merge without asking, a review requirement included. [Internal tools the models use](agent-tools.md).
- **Terminal tool (`terminal`)**: Read-only and Plan only turns can only read output (`read`) and list (`list`). Safe and Auto turns ask with a **Run in terminal** card for every run, typing and ending; Bypass turns run at once. Such a command passes through no program's sandbox or review and runs on this PC with the user's rights, which is why Auto asks too. `ask_user`, which asks the user for input, and waiting (`wait`) are not asked about ([Side pane](side-pane.md#terminal-tabs)). Read-only and Plan only turns can still read output from an open shell in the same conversation. This is intentional and unchanged.
- **Browser tool (`browser`)**: Read-only and Plan only turns can only read (`read`) and take screenshots (`screenshot`). Safe turns ask with an **Open browser** card for each site they open for the first time in that turn. Auto turns open internet addresses at once and ask only for this PC (localhost on another port), the home network (private IPs, the Tailscale range, names such as `.local`) or a destination DNS cannot verify as public. Bypass turns open at once. This chat server's own address is never opened under any permission. A model can pick and read only its own conversation's tabs (and the shared tabs opened with no conversation picked). It cannot click or type; things a person must do, such as signing in, are handed over with `wait_user` ([Side pane](side-pane.md#browser-tabs)).
- The settings, terminal and browser tools are attached only to turns the user sent. Delegated, forwarded, team, debate, automatic review, scheduled and branch turns do not have them. Studio automation also lacks these three tools, `stop_conversation` and `as_user_instruction`. `studio-runtime.js` applies a draft’s `settings.mode` only when it lowers permissions.

---

## 9. Warning: turns on the same PC can call the server without a password

The server accepts requests from the same PC (addresses `127.0.0.1`, `::1`) without signing in. That is why a window opened on this PC opens without a password. State-changing screen POST requests require the `X-Agent-Chat: 1` header. A model's turn is also a program running on the same PC, so a turn that can run commands can call this server's screen API directly. The window tool routes (`/api/agent/*`, `/api/approval/ask`) want the turn's key, but the screen routes trust this PC's requests. **Requiring separate authentication for loopback admin APIs and enforcing OS-level isolation for model processes remain future hardening options.**

As a result, **a turn that runs commands without asking** (a Bypass turn, and in an Auto turn the commands each program's review let through) can do the following, bypassing the settings tool's approval rules:

- Change the window settings (permission on first open, the Codex approval method, delegation limits, the automatic review prompt, default models and so on) by calling `POST /api/setting` with a command such as `curl`. Keys the settings tool asks about even under Auto are not asked about here. The same goes for other routes such as `/api/instructions` (fixed instructions), `/api/role` (roles) and `/api/review` (automatic review).
- Change the sign-in password with the vault command. With the one-way hash method, `node deploy/vault-cli.js set-password --state <state folder>` takes the new password from the environment variable `VAULT_NEW_PASSWORD` and saves it at once, and the server rereads the changed hash on the next request. With the password file method it can make a new password with `POST /api/token/rotate` (allowed from this PC only) or edit the first line of the password file. Either way, other devices are signed out.
- In the same way, call `/api/approval/decide` to answer another turn's waiting approval card on its behalf (the request comes from this PC, so **Always allow** is accepted too).

Under Safe permission such commands are asked first with the command card of Claude and Antigravity. Codex Safe turns ask with a card for what the sandbox blocks. Look at the command on the card and decline it if it contains `/api/` or `vault-cli`. Read-only and Plan only turns cannot run commands.

Use Bypass only for work you trust. The server refuses a restart (`/api/restart`) while jobs are running or queued.

**Apply live** (`/api/reload`) updates new requests and turns while running jobs continue. A turn that can run commands on this PC can also request a live update. Use it only when you trust the code in the installation folder. See [Operations and troubleshooting](operations.md) for supported changes and when to restart.

## Related documents

- [Features and how to use them](features.md)
- [Internal tools the models use](agent-tools.md)
- [What you can hand to agents](agent-settings.md)
- [MCP server setup](mcp.md)
- [Sign-in, outside access and the secret vault](security.md)
- [All settings](settings.md)
- [How it works](how-it-works.md)

## Source code

- `src/server/auto-review.js` — `maybeAutoReview` uses the conversation’s review settings to create a read-only or safe-mode review turn.
- `src/server/model-choices.js` — `MODES`, `asMode`, `asAgent`
- `src/server/cli-runtime.js` — `jobKey`
- `src/server/request-trust.js` — `isLocal` (`isLoopback`)
- `src/server/window-http.js` — `sameOrigin`, `/api/reload`, `/api/restart`, `/api/token/rotate`
- `src/server/window-access.js` — `authed`
- `src/server/agent-routes.js` — `keyOk`, `ownJob`, `settingsToolOn`, `/api/approval/ask`, `/api/approval/decide`, `/api/agent/*`
- `src/server/window-status.js` — `/api/approval/list`
- `src/server/conversation-messaging.js` — `resolveConversation`, `relayTurn`
- `src/server/cluster-routes.js` — `/api/cluster/approval` (`answerApproval`)
- `src/server/agy-acp.js` — `AGY_ACP_MODE`, `agyPermission`, `agyPreApproved`, `agyCreditsOn`, `startAgyAcp`
- `src/server/window-settings.js` — shared settings handler for the window and the `settings` tool (`applySetting`), per-conversation review permissions (`setConvReview`)
- `src/server/conversation-routes.js` — `/api/open`, `/api/setting`, `remoteTerminal`, `remoteBrowser`
- `src/server/agent-command.js` — `buildCommand`, `toolEnv`, `codexToolArgs`, `agyMcpServers`
- `src/server/approvals.js` — `askTool`, `approvalAsk`, `approvalDecide`, `approvalSummary`, `approvalView`, `codexAllowed`, `codexAllow`, `APPROVAL_TIMEOUT_MS`
- `src/server/debates.js` — `nextDebateTurn`
- `src/server/schedules.js` — `runSchedule`
- `src/server/teams.js` — `teamMemberJob`
- `src/server/work-branch.js` — permission checks (`workBranch`), the permission limit on a branch task (`branchRun`) and merge approval (`branchMerge`)
- `src/server/prompts.js`: `composePrompt` (the Read-only and Plan only note)
- `src/server/codex-appserver.js`: `policyFor`, `onServerRequest` (cards per request kind and what Bypass allows), the `item/autoApprovalReview/completed` notice, the sandbox check
- `hooks/approval-mcp.js` and `hooks/agentchat-mcp.js`: approval and window tool calls with the turn's key
- `src/server/agent-settings.js`: settings keys that ask even under Auto (`ask: true`)
- `src/server/terminals.js` and `src/server/browser-pane.js`: what the `terminal` and `browser` tools do per permission, the **Run in terminal** and **Open browser** cards, `privateHost`, tabs per conversation (`ownTabs`)
- `deploy/vault-cli.js`: `set-password`
- `web/chat.html`: `approvalCard`, `approvalDone`, `openCodexPanel`, the permission box (`MODES`, `MODE_NAME`)
