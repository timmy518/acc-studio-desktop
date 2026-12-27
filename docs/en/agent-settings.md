# What you can hand to agents

**English** | [한국어](../ko/agent-settings.md)

> As of 2026-12-15 · v1.9.0

You can ask models to change settings, look up past records, read other conversations and ask a running model a question. Start in Lead mode if you want the model to assign work.

## Contents

- [First things to know](#first-things-to-know)
- [Part 1 Handing over settings](#part-1-handing-over-settings)
  - [What depends on the permission](#what-depends-on-the-permission)
  - [Full list of settings you can hand over](#full-list-of-settings-you-can-hand-over)
  - [Say this and this happens](#say-this-and-this-happens)
  - [What can be changed only on screen](#what-can-be-changed-only-on-screen)
- [Part 2 Working with other conversations and other models](#part-2-working-with-other-conversations-and-other-models)
  - [What you can ask for and what happens then](#what-you-can-ask-for-and-what-happens-then)
  - [Handing work to another company's model](#handing-work-to-another-companys-model)
  - [When quota is used and when it is not](#when-quota-is-used-and-when-it-is-not)
- [Part 3 Records and work branches](#part-3-records-and-work-branches)
  - [Finding and opening past turn records](#finding-and-opening-past-turn-records)
  - [Per-model work branches](#per-model-work-branches)
- [Part 4 Limits and cautions](#part-4-limits-and-cautions)
- [Related documents](#related-documents)
- [Source code](#source-code)

## First things to know

- What a model does follows the turn's **permission** (the **Permission** box that appears when you expand **Permission · folder ▾** in the composer: Safe, Auto, Read-only, Plan only). The same words may take effect right away, bring up an approval card, or be refused, depending on the permission. What each permission means is in [Permissions and approval cards](permissions.md).
- Approval cards appear inside the turn's card. A normal card has **Allow**, **Keep allowing this tool for this task** and **Decline**, and if you do not press one within 10 minutes it counts as declined.
- The turn card shows settings changed by the model and any worker numbers.
- This works only in turns where the model received the window's tools. When Antigravity runs in print mode (`AGY_PRINT=1`), it has no tools.

<p align="center">
  <img src="../images/en/dark/chat-approval-settings.png" alt="The settings change approval card shown below the turn card when a model in a Safe turn tries to change a window setting" width="100%">
</p>

*It shows the setting to change and the current value → the new value, with **Allow**, **Keep allowing this tool for this task** and **Decline** below.*

## Part 1 Handing over settings

The model reads and changes this window's settings by key name with the `settings` tool. If you say "change the default Codex model", the model changes the key directly instead of hunting around the screen. The new value is saved exactly as if you had changed it on screen (the same save function is used). If the screen is open, it is soon redrawn with the new value.

This tool exists only in **turns the user sent directly from the composer**. Turns sent all at once with **Multiple models** are included. It does not exist in the following turns:
- Tasks assigned by the lead and requests forwarded from the window
- Turns that came in from another conversation through **Forward** on screen
- Turns run by teams, debates, automatic review or schedules
- The first turn of a conversation made with **Fork**, and work branch turns

Settings are for the user to decide, so the tool is not given to turns started by other turns. The tool description also tells the model to "change only what the user asked for".

### What depends on the permission

| Permission | Read | Change |
|---|---|---|
| Read-only, Plan only | Allowed | Not allowed. The model answers "please ask again with the Safe or Auto permission" |
| Safe | Allowed | Every change brings up the **Change setting** approval card. It changes only if you allow it |
| Auto | Allowed | Changes right away. But items marked "asks under Auto too" in the table below bring up a card under Auto as well |
| Bypass | Allowed | Changes right away, the "asks under Auto too" items included |

- The "asks under Auto too" items are the ones that change the prompts or permissions of later turns: the permission when the window first opens, the Codex approval method, the automatic review prompt, the delegation limits, fixed instructions and conversation roles. The side pane's two switches that let other devices control this PC (terminal input, browser control) are among them too.
- If you press **Keep allowing this tool for this task** on the card, later settings changes in that turn are not asked. The next turn asks again.
- If you ask to change something to the value it already has, nothing is asked and the model answers that it stays as is.
- If you decline, nothing changes, and the model is told to report that it did not change anything. If the turn ends while the card is still up, nothing changes either.

**Values the screen cannot show are not accepted.** For **Concurrent runs**, choose 1, 2, 3, 4 or **Unlimited**. The tool rejects 9. **New session threshold** accepts only the five values on screen (Off, 100k, 200k, 400k, 600k tokens) and refuses 300k. Folders that do not exist are refused too. For items picked from a list, you can use the name shown on screen, for example **Multiple models** or **Show a card in this window**. For on/off items, words like "on" and "off" are accepted too.

### Full list of settings you can hand over

The list below is copied straight from the keys in `src/server/agent-settings.js`. "Takes effect" is when the new value starts being used. A turn that is already running is not affected.

**Settings for the whole window**

| Key | Where on screen | Accepted values | Takes effect | Asks under Auto too |
|---|---|---|---|---|
| `defaults.claude.model` | ⚙ → Per-model defaults → Claude model | A model name from the ⚙ list, or empty (tool default). If the list could not be read, a model name in the right format | From the next request whose model is left on **Default** | |
| `defaults.claude.effort` | ⚙ → Per-model defaults → Claude effort | An effort from the ⚙ list, or empty | From the next request whose effort is left on **Default** | |
| `defaults.codex.model` | ⚙ → Per-model defaults → Codex model | Same as above | From the next request whose model is left on **Default** | |
| `defaults.codex.effort` | ⚙ → Per-model defaults → Codex effort | If a default model is set, an effort of that model; otherwise an effort any model has; or empty | From the next request whose effort is left on **Default** | |
| `defaults.antigravity.model` | ⚙ → Per-model defaults → Antigravity model | Same as above | From the next request whose model is left on **Default** | |
| `defaults.agent` | ⚙ → When the window first opens → Receiving model | `claude`, `codex`, `antigravity`, `both` (multiple models) | When a window is opened again | |
| `defaults.mode` | ⚙ → When the window first opens → Permission | `safe`, `auto`, `readonly`, `plan` | When a window is opened again | Yes |
| `defaults.cwd` | ⚙ → When the window first opens → Working folder | Absolute path of an existing folder, or empty (the folder set on the server) | When a window is opened again | |
| `autoName` | ⚙ → Behaviour → Name untitled chats | on, off | From the next new conversation | |
| `lang` | ⚙ → Language | empty (auto), `ko`, `en` | Right away (open windows show a reload notice) | |
| `parallel` | ⚙ → Behaviour → Concurrent runs | 1, 2, 3, 4, Unlimited (`unlimited`) | Right away | |
| `contextResetTokens` | ⚙ → Behaviour → New session threshold | 0 (off), 100000, 200000, 400000, 600000 | From the next turn | |
| `snapshots` | **Snapshots** panel → Automatic snapshot before each turn | on, off | From the next turn | |
| `codexRunner` | Tools ▾ → Codex approvals → When Codex asks for approval | `appserver` (Show a card in this window), `exec` (Decline without asking, the old behaviour) | From the next Codex turn | Yes |
| `reviewPrompt` | **Review settings** next to **Auto review** → review prompt | Text of 2,000 characters or less. Empty means the default prompt | From the next automatic review | Yes |
| `commit.author` | ⚙ → Commit credit → Author | `owner` (you, with the model as co-author; the default), `model` (the model, with you as committer and co-author). Applies the same way to every model and to automatic and direct commits | From the next commit | Yes |
| `commit.credit` | ⚙ → Commit credit → Credit the model as co-author | on, off | From the next commit | Yes |
| `commit.owner` | ⚙ → Commit credit → Commit owner | `Name <email>` (200 characters or less; a model's address is refused) or empty (the repository's git settings) | From the next commit | Yes |
| `agentLimits.depth` | ⚙ → Forwarding and delegation between models → Depth limit | 0 to 20 (0 means no limit) | From the next request | Yes |
| `agentLimits.perTurn` | ⚙ → Forwarding and delegation between models → Times per turn | 0 to 100 (0 means no limit) | From the next request | Yes |
| `agentLimits.reserve5h` | ⚙ → Forwarding and delegation between models → 5-hour limit % to keep | 0 to 100 | From the next request | Yes |
| `agentLimits.reserveWeek` | ⚙ → Forwarding and delegation between models → Weekly limit % to keep | 0 to 100 | From the next request | Yes |
| `sidePane.remoteTerminal` | ⚙ → Side pane → Allow terminal input from other devices | On or off (off by default). On: any signed-in device can type into (run commands in) this PC's terminals | Right away | Yes |
| `sidePane.remoteBrowser` | ⚙ → Side pane → Allow driving the browser from other devices | On or off (off by default). On: every signed-in device can click and type in the side pane browser (this PC's Chrome, with its sign-ins) | Right away (the tool gives no wording for when) | Yes |
| `instructions.global` | **Instructions** → Apply to every folder (global) | Text of 4,000 characters or less. Empty deletes it | From the next turn | Yes |
| `instructions.global.on` | **Instructions** → **On** for global | on, off (refused if the global instructions are empty) | From the next turn | Yes |
| `instructions.global.apply` | **Instructions** → **Applies to** for global | `both` (all models), `claude`, `codex`, `antigravity` | From the next turn | Yes |

Antigravity has no separate effort key. The Antigravity **Effort** on screen is saved as a suffix on the model name (for example `<model>-high`). To change the effort, put the name with the effort suffix into `defaults.antigravity.model`.

**Per-conversation settings** (the target is given by conversation name or id; if you do not say, it is the current conversation)

| Key | Where on screen | Accepted values | Takes effect | Asks under Auto too |
|---|---|---|---|---|
| `conversation.name` | **⋮** on a conversation row → Rename | 80 characters or less. Empty means the automatic title | Right away | |
| `conversation.pinned` | **⋮** → Pin to top | on, off | Right away | |
| `conversation.hidden` | **⋮** → Hide from list | on, off | Right away | |
| `conversation.role.name` | **Role** in the conversation banner → name | 40 characters or less | From the next turn | Yes |
| `conversation.role.prompt` | **Role** → role instructions | 2,000 characters or less | From the next turn | Yes |
| `conversation.instructions` | **Instructions** → This folder only | 4,000 characters or less. Empty deletes it | From the next turn | Yes |
| `conversation.instructions.on` | **Instructions** → **On** for this folder | on, off (refused if the folder instructions are empty) | From the next turn | Yes |
| `conversation.instructions.apply` | **Instructions** → **Applies to** for this folder | `both`, `claude`, `codex`, `antigravity` | From the next turn | Yes |
| `conversation.review` and its subkeys | Automatic review settings | Read-only | Use the window to make changes | N/A |

Note: `conversation.instructions` is a fixed instruction attached not to one conversation but to **that conversation's working folder**. It is also added to turns of other conversations that run in the same folder. If the conversation's working folder is unknown, it is refused.

The "conversation banner" is the bar that appears at the very top of the records when you open a conversation. It holds the conversation's name, its folder, and the **Snapshots**, **Auto review**, **Fork**, **Forward** and **Role** buttons. For the screen layout see [Screens](screens.md).

<p align="center">
  <img src="../images/en/dark/chat-panel-settings.png" alt="⚙ Settings panel: the language, per-model defaults, when the window first opens, behaviour, forwarding and delegation between models, commit credit and this device groups" width="464">
</p>

### Say this and this happens

**"Change the default Codex model to <model name>"**
1. The model checks the key and its accepted values with `list` of `settings` (search word "Codex"), then calls `set` on `defaults.codex.model`.
2. Under the Safe permission, a **Change setting** card appears in the turn card. The card says "Codex default model (defaults.codex.model)", "Tool default → <new model>" and "Takes effect: From the next request whose model is left on “Default”".
3. When you press **Allow**, the value is saved and the turn card keeps `⚙ Setting changed: Codex default model … → … (allowed by the user)`.
4. From then on, requests sent from the composer with Codex's model left on **Default** use the new model. It is also used for schedules, automatic review, teams and delegation that do not set a model of their own.

Under the Auto permission, steps 2 and 3 pass right away without a card. If you name a model that is not in the list, the change is refused with the "values you can use" attached, and the model will show you that list and ask again.

**"Set concurrent runs to Unlimited"** → The model sets `parallel` to `"unlimited"` under the usual approval rules. Requests waiting only for a free slot can start immediately. Requests for the same model in the same conversation or session still run in order. To restore the default, ask for **"Set concurrent runs to 3"**.

**"From now on, pin an instruction that all conversations answer in Korean"** → puts that text into `instructions.global`. A card appears even under Auto, and it shows the full text, like "New value: Answer everything in Korean…". If you allow it, it is put before the requests of every conversation from the next turn. Turning the global instructions on and off is `instructions.global.on`.

**"Name this conversation 'Release prep' and pin it to the top"** → changes `conversation.name` and then `conversation.pinned`. Under Safe a card appears twice. If you press **Keep allowing this tool for this task** on the first card, the second is not asked. The conversation list updates right away.

**To enable automatic review**, open the target conversation and choose a reviewer in its header. A model cannot turn on another model through the settings tool.

**“Limit questions and assignments to five per turn.”** This sets `agentLimits.perTurn` to 5. Removing the limit does not give a normal turn permission to assign work.

**"Let me type into the side pane terminal from my phone too"** → turns `sidePane.remoteTerminal` on. A **Change setting** card appears even under Auto. Once allowed it applies at once, and a signed-in phone can type into the side pane's terminals. That is the same as letting it run commands on this PC, so it is wise to say "turn it off again" when you are done ([Side pane](side-pane.md#on-another-device)).

**"What is the new session threshold now?"** (Read-only permission) → reads it with `get` and answers something like "200k tokens". Reading works even under Read-only.

### What can be changed only on screen

These are not covered by the `settings` tool. The tool's `list` also reports the first seven as "not covered".

- Schedules and digests (Tools ▾ → Schedules)
- Teams (Tools ▾ → Teams)
- Starting a debate (composer **Options ▾** → Debate mode)
- Project registration and assignment (Tools ▾ → Projects)
- Automatic backup and the secret vault (Tools ▾ → Automatic backup · secret vault)
- The Codex **Always allow** list (Tools ▾ → Codex approvals)
- Values saved per browser: the finish notification under ⚙ **This device**, and the model, effort and permission chosen in the composer
- Anything else not in the key list: the access password and login management (Tools ▾ → Access), reverting snapshots, deleting a conversation (**⋮** → **Delete conversation**), actions such as fork and forward, and settings made only through environment variables and launch arguments ([Environment variables, launch arguments and settings files](settings-env.md))

All settings and where to change them are in the [full list of settings](settings.md).

## Part 2 Working with other conversations and other models

The window has several conversations, and one conversation can have several models in it. When you tell a model something that involves another conversation, the model handles it itself with the conversation tools. The tool guidance tells the model: "regardless of the role setting, whenever the user brings in another window in any words, handle it directly with this tool." You can refer to a conversation by the name shown in the list or by its role name. If several names are similar, the model lists the candidates and asks back.

### What you can ask for and what happens then

| Say this | What the model does | What you see on screen | Permission limits |
|---|---|---|---|
| "What is the backend window doing?" | Finds it in the conversation list and reads its status and recent turns | The answer only | None |
| "Read that window's recent content and sum it up" | Reads the recent turns (6 by default, at most 30), up to the first 1,500 characters of each turn | The answer only | None |
| “Ask who is editing this function.” | Ask a running model only. | AI question and answer | Excludes read-only and plan |
| “Tell the lead to keep the project public.” | Send the current request to the running lead. | **Claude · User request relayed #13 → Codex** | Direct input except read-only and plan turns |
| “Continue the work from that conversation.” | Read the record and continue here. | History lookup | Read access |
| “Split this between two models.” | The lead can assign work only if you started this request in Lead mode. | Lead and worker number | Lead mode only |
| "Leave that window a note not to touch this file" | Only leaves a note. The other model's turn does not run | `[Note · …]` in the other conversation | None (works in Read-only too) |
| "Stop that window's work" | Stops all running and waiting work of that conversation and leaves a stop note | The other conversation's turn stops, with a note | Not in Read-only or Plan only |

- When you ask to pass on instructions, the [messaging tool](agent-tools.md#send_to_conversation) forwards your original words. If the recipient is idle, it leaves the conversation untouched.
- The models are told to use "stop that window" only when the user clearly asked for it. The server does not check this separately.
- To send to another conversation yourself, use **⇢** in the composer or **Forward** in the conversation banner ([Features and how to use them](features.md)).

<p align="center">
  <img src="../images/en/dark/chat-note-received.png" alt="A note left by Claude in another conversation, arriving in the receiving conversation as a Note card" width="100%">
</p>

*An informational note is labeled “Note”. A relayed request appears on a chat card with the name of the model that sent it.*

### Handing work to another company's model

When you select a model in the composer, the sender is **User**. To divide work, select [Lead mode](lead-mode.md), choose the lead and assignment method and send. An assignment identifies its sender, for example **AI assignment · Claude #1 → Codex**.

A model in a normal turn cannot assign a task, change its authority by prefixing text with a user label or start another model through the branch tool. The server rejects `delegate` calls even from older clients.

### When quota is used and when it is not

Browsing records, leaving notes and a rejected send to an idle model do not start a turn. A running model’s answer contributes to its existing turn. Direct sends, reviews that you enable and Lead workers each count toward the model that actually runs.

## Part 3 Records and work branches

### Finding and opening past turn records

For every turn the window stores the whole thing: the request, the prompt actually sent, the input and result of every tool call, and the answer ([Work records](version-control.md)). When a conversation gets very long, the next turn starts as a new session inside the same conversation. Then the model is given only a table of contents of the past records and the relevant parts. The threshold is ⚙ **New session threshold** (200k tokens by default). The model in such a session opens only the records it needs with the `turn_context` tool.

- "Look again at how you changed the login function earlier" → finds the records that dealt with that file and function, and opens only the results of those tool calls.
- "Find where we talked about 'timeout' last week" → searches this conversation's records. It can widen the search to the same folder, the same project or everything.
- "Who changed this file in another conversation?" → looks at the records of turns that took and used results from other conversations.

This tool is not something you turn on. The server attaches it only to sessions that started fresh with a context bundle, to models that joined a long conversation for the first time and got the earlier part as a table of contents, and to the later turns that continue such sessions. Models in ordinary sessions do not have this tool: their session already has the context, or they read recent turns with `read_conversation`. It only reads, so the permission makes no difference.

### Per-model work branches

In registered projects, `work_branch` manages copies and recorded differences. Specifying an owner in `fork` does not start the model.

1. Make a copy with `fork`.
2. Inspect recorded differences with `diff`.
3. Use `merge` and choose how to resolve any conflicts per file. Close a copy you no longer need with `close`.

Differences by permission:

| Permission | List and compare | Create and close copies | Merge |
|---|---|---|---|
| Read-only, Plan only | Yes | No | No |
| Safe | Yes | Yes | A **Merge branch** card for every merge (target folder, files that change, whether test, security or configuration files are included) |
| Auto | Yes | Yes | Merges right away if the checks pass. If the project setup requires human review, a card appears even under Auto |
| Bypass | Yes | Yes | Merges without asking once the checks pass (a review requirement included) |

The branch tool rejects the former `run` request. See [project registration](projects.md) and [Lead mode](lead-mode.md).

## Part 4 Limits and cautions

**What agents cannot do with the tools**
- The settings and actions listed in [What can be changed only on screen](#what-can-be-changed-only-on-screen).
- Creating or starting schedules, teams and debates, registering projects, backup and restore, reverting snapshots, deleting a conversation.
- Sending instructions as the user, launching another AI from a normal turn or stopping its own conversation.
- Changing settings in turns the user did not send directly (delegation, forward, team, debate, automatic review, schedule and branch turns).
- Handing work to a model with no quota left, or to a CLI not installed on this PC.
- Going beyond the depth limit and times per turn you set. When the limit is exceeded, the model gets an answer telling it to let you know.

**What a lower permission blocks**

| Permission | What is blocked |
|---|---|
| Read-only and plan | Send questions to another model, stop another conversation, change settings, create, merge or close branches |
| Safe | The above work, but settings changes, branch merges and context record changes bring up a card every time. For Claude and Antigravity, the tool calls themselves — sending messages, notes, delegation — may also bring up cards ([Internal tools models use](agent-tools.md#approval-handling-per-model)) |
| Auto | Each program's auto mode judges. Of the window tools only "asks under Auto too" settings, merges in projects that require human review, terminal commands and opening addresses on this PC or the home network bring up cards |
| Bypass | Asks nothing |

Model tools and the operating system control different permissions. Use isolation for untrusted work. See [permissions and approvals](permissions.md) and [security](security.md).

**Other cautions**
- A setting changed by a model is the same as one changed on screen. Windows opened on other devices show the same value (except the ⚙ **This device** items).
- Sender labels are consistent during execution and in saved records. Looking at a legacy header to recover a missing label never grants authority.

## Related documents

- [Internal tools models use](agent-tools.md) — arguments and availability of each tool
- [Permissions and approval cards](permissions.md)
- [Full list of settings](settings.md)
- [How it works](how-it-works.md) — how messages travel between models
- [Work records](version-control.md)
- [Project registration and auto-push](projects.md)
- [Screens](screens.md), [Features and how to use them](features.md)
- [Login, remote access and secret vault](security.md)

## Source code

- `src/server/agent-settings.js` — setting keys, accepted values, when they take effect, items that ask under Auto too, the not-covered list
- `src/server/agent-routes.js` checks access to conversation, settings and approval routes.
- `src/server/conversation-messaging.js` — `agentLimitsOf`
- `src/server/subscription-limits.js` — `availability`
- `src/server/work-branch.js` — assigning branch tasks to models and limiting their permissions
- `src/server/context-continuation.js` — `tcToolOn`
- `src/server/prompts.js` — `TOOLS_HEAD`, `needsToolsHead`, `toolsHeadVer`
- `src/server/agent-messages.js` — messages into running turns
- `src/studio/core/studio-branch.js` — branches
- `src/studio/ops/turn-context.js` — reading records
- `hooks/agentchat-mcp.js` — tool definitions and availability
- `web/chat.html` — the ⚙ settings panel, **Instructions**, **Auto review** and **Review settings**, **Role**, the **⋮** conversation menu, **Codex approvals**, **Snapshots**, approval card buttons
- `tests/agent-settings/agent-settings-test.js` — checks of behaviour by permission and of value validation
- `docs/readme-backlog.md` items 2 and 3 — leads
