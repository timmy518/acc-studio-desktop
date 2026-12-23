# Full list of settings

**English** | [한국어](../ko/settings.md)

> As of 2026-12-16 · v1.9.6

This document collects every setting you can change on screen, grouped by where you change it. For each item it gives what it does, the default, the values you can choose, when the change takes effect, where it is saved, and whether you can hand it to an agent. Values that are not on screen and can only be changed through environment variables or files are in [settings-env.md](settings-env.md).

## Contents

- [How to read the tables](#how-to-read-the-tables)
- [1. ⚙ Settings panel](#1--settings-panel)
- [2. Composer: what you choose for each send](#2-composer-what-you-choose-for-each-send)
- [3. Fixed instructions](#3-fixed-instructions)
- [4. Per-conversation settings: Conversation ▾](#4-per-conversation-settings-conversation-)
- [5. Panels under Tools ▾](#5-panels-under-tools-)
- [6. Work history screen (/versions)](#6-work-history-screen-versions)
- [7. Backup screen (/backup)](#7-backup-screen-backup)
- [8. Cluster screen (/cluster)](#8-cluster-screen-cluster)
- [9. Values saved only in this browser](#9-values-saved-only-in-this-browser)
- [10. What is not on screen and changes only through environment variables or files](#10-what-is-not-on-screen-and-changes-only-through-environment-variables-or-files)
- [11. Every settings key an agent can change](#11-every-settings-key-an-agent-can-change)
- [12. Fixed values you cannot change](#12-fixed-values-you-cannot-change)
- [13. Where the screen and the actual behaviour differ](#13-where-the-screen-and-the-actual-behaviour-differ)
- [Related documents](#related-documents)
- [Source code](#source-code)

## How to read the tables

- **Takes effect**
  - Right away: from the moment it is saved.
  - Next turn: a turn that is already running keeps the old value; turns that start afterwards use the new one.
  - When reopened: when you open a new window (browser tab) or reload the page.
  - After a server restart: the server process has to be started again.
- **Saved in**
  - Server: saved in `<state folder>/webchat-sessions.json`. Every device (PC, phone) connected to the same server uses the same value. For where the state folder is, see [settings-env.md](settings-env.md#8-configuration-and-state-files).
  - This browser: saved only in that browser's localStorage. Other devices and other browsers are not affected.
  - Not saved: reloading the page brings back the initial value.
- The **Agent** column says whether a model can change the value with the agentchat tool `settings`. It follows the key list in `src/server/agent-settings.js`.
  - `key name`: can be changed.
  - `key name` (approval): even in an **Auto** permission turn, the user is asked first with an approval card (a **Bypass** turn does not ask).
  - No: a model cannot change it with this tool.
  - The per-permission rules (Read-only and Plan only can only read; Safe asks for every change) and the turns where the tool is missing are explained in [agent-settings.md](agent-settings.md).

## 1. ⚙ Settings panel

Press the **⚙** button at the right end of the top bar and the **⚙ Settings** panel opens in the drawer on the right. A changed value is saved right away, and **Saved** shows briefly at the top of the panel. As the panel's note says, only the **This device** group is saved in this browser; everything else is saved on the server.

<p align="center">
  <img src="../images/en/dark/chat-panel-settings.png" alt="⚙ Settings panel: the groups from Language down to This device" width="464">
</p>

### AI accounts

Open **⚙ Settings → AI accounts** to see the current CLI sign-ins and select an account. All three providers start with **Existing CLI login**. Leave this selected to continue using the login you already have.

<p align="center">
  <img src="../images/en/dark/chat-panel-accounts.png" alt="Default account, this chat’s account, sign-in status and remaining limits" width="464">
</p>

1. In a local window on the PC that runs the model, choose **＋ Add account** under Claude Code or GPT (Codex). Give it a unique name for that provider and choose **Save**.
2. Choose **Sign in** on the new row and authenticate in the browser on that PC. Keep passwords and authorization codes out of ACC. If you closed the browser page, choose **Cancel sign-in** and try again.
3. Set **Default account** to use it across chats. To change just one conversation, open that chat and select an account under **This chat**. Choose **Use default** to clear the override. Requests already sent keep their original account, including queued requests.
4. Choose **Refresh** to recheck the CLI. Remaining limits and reset times appear when the CLI reports them. Account totals include tokens and estimated API costs from the start of account tracking. Earlier records remain in the overall usage totals.

#### Switch Google accounts in Antigravity

1. Under **Antigravity** on the execution PC, check the signed-in email. Choose **Save current account** and enter a name such as “Work”. A connected NAS can see this name, so leave out email addresses and passwords.
2. Choose **Sign in with another account**, confirm, then select the account on Google’s sign-in page. Once the new email appears, choose **Save current account** to add a second name. You can also switch without saving a name.
3. To return to a saved account, choose **Saved accounts → Switch to this account** and sign in to that account with Google again. If the login differs from the one you chose, ACC blocks requests. Switch again or choose **Use current account** only after checking the displayed email.
4. Renaming or removing a saved entry keeps the login, conversations and usage intact. Choose an account again for NAS chats that used a removed name.

[Google authentication](https://antigravity.google/docs/install/?tab=cli) shares one Antigravity login across the app and CLI for the same OS user. **Switching affects all Antigravity chats on this PC.** Wait for active and queued jobs to finish. Switching signs you out first. If you cancel and remain signed out, choose **Sign in**.

ACC keeps account names and local identifiers on the PC. It never copies Google passwords or tokens. If you change accounts in a terminal, choose **Refresh**. Saving a name requires the CLI to report an email. To use two accounts at once, connect PCs signed in to different accounts to a [central NAS](nas-central.md) and choose a PC and account name for each chat.

#### Shared settings

**Sharing chat history** · When a different account takes over, ACC keeps the conversation and passes context from it to a new CLI session. Check the scope in the confirmation dialog. Schedules, teams, reviews and delegated tasks follow the chat’s choice for the target model first. If a selected account is unavailable or signed out, sign in again on the execution PC or select another account.

**Open in a terminal** · A CLI session reopens with its original login. If a change of account prevents it from opening, sign back in to the original account and choose **Refresh**. Sessions from separate profiles cannot be opened in the provider’s desktop app.

**Storage and access** · Added Claude subscriptions and Codex accounts use separate profiles under `%LOCALAPPDATA%\.acc-studio\cli-accounts` on the execution PC, or `.acc-studio/cli-accounts` under the user’s home on other systems. Each CLI manages its own login and settings in that profile. ACC only links transcripts from separate profiles to the ACC server that started those sessions. Turning off CLI session imports in Desktop also disables imports from those profiles. Keep this folder private and outside projects because it holds credentials. Profiles do not provide a security boundary between programs running as the same OS user.

Signed-in ACC users on other devices can select a registered account by name for a chat. Signing in, signing out and viewing email addresses require a local window. On a [central NAS](nas-central.md), choose an account registered on a connected PC. Account management is unavailable through the model settings tool.

### 1-0. Language

<p align="center">
  <img src="../images/en/dark/chat-panel-settings-lang.png" alt="The Language row at the top of ⚙: Auto, 한국어, English" width="460">
</p>

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Language | The language of every screen (chat window, work history, backup, cluster, sign-in) and of the notices and error messages the server sends | Auto | Auto (the language of the computer the server runs on), 한국어, English | Right away. The window where you chose it reloads and keeps your draft; other open windows show **⟳ Refresh** | Server (`settings.lang`) | Yes (`lang`) |

- **Auto** uses the environment variable `AGENTCHAT_LANG` (`ko` or `en`) if it is set, and otherwise the language setting of the server computer. Anything other than Korean means English.
- What changes: buttons, menus, notes and confirmation dialogs, how dates and times are written, the errors, notices, approval cards and step names the server sends, the recognition language of voice input, and what the window writes for the models (the window tools notice, delegated and branch tasks, notes, the automatic review and its default prompt, team and debate instructions, messages between running turns, the attached files list, and what it asks of the helper that writes automatic titles, summaries and the digest, which come out in that language).
- What does not change: conversation content and conversation and project names, notes, requests and step names already recorded (they stay in the language they were recorded in), the descriptions of the models' tools and most of the text their results carry, the headers the work record adds (such as `[프로젝트 작업 지침]`) and the lines of a new session's context pack (Korean), and the server console log.
- Text without a translation shows in Korean. How to add new text is in the header comments of `scripts/i18n/scan.js` and `phrases.js`; to check for missing translations, run `node tests/i18n/i18n-test.js`.

### 1-1. Per-model defaults

When you leave the model or effort on **Default** in the composer, the values set here are used. The same values are used by schedules, automatic review, teams and delegation that do not name a model. **Tool default** means using the model configured in each CLI (Claude Code, Codex, Antigravity) as is.

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Claude · Model | Default model for Claude turns | Tool default | Tool default or a model or alias listed by the CLI | Next turn | Server | `defaults.claude.model` |
| Claude · Effort | Default reasoning effort for Claude turns | Tool default | Tool default or an effort supported by the chosen model | Next turn | Server | `defaults.claude.effort` |
| Codex · Model | Default model for Codex turns | Tool default | The model list the installed Codex reports | Next turn | Server | `defaults.codex.model` |
| Codex · Effort | Default reasoning effort for Codex turns | Tool default | Only the levels the chosen model supports are shown | Next turn | Server | `defaults.codex.effort` |
| Antigravity · Model | Default model for Antigravity turns | Tool default | The models `agy models` reports | Next turn | Server | `defaults.antigravity.model` |
| Antigravity · Effort | Effort level of the chosen model | Model default | The levels that model has | Next turn | Server | Part of `defaults.antigravity.model` |

- For Antigravity the effort is attached to the end of the model identifier (for example `…-high`). So the screen shows model and effort separately, but the saved value is a single identifier, and there is only one agent key, `defaults.antigravity.model`.
- The Antigravity row is hidden if the server cannot find the Antigravity CLI.
- If you change the default Claude or Codex model and it lacks the previous effort, the setting returns to **Tool default**. [Lead mode](lead-mode.md) asks you to replace a saved model or effort that has disappeared.
- You can select `persistent` only for models that Codex lists as supporting it. With **Tool default**, the server checks the default model reported by Codex. If you choose another model for a single turn, the saved `persistent` effort applies only if that model supports it.

### 1-2. When the window first opens

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Receiving model | The model selected in the composer when the window opens | Claude | Claude, GPT (Codex), Antigravity, Multiple models | When reopened | Server | `defaults.agent` |
| Permission | The composer's initial permission when the window opens | Safe · asks first | Safe · asks first, Auto · reviews risky steps, Bypass · never asks, Read-only, Plan only | When reopened | Server | `defaults.mode` (approval) |
| Working folder | Default working folder for new conversations | Empty (the folder set on the server) | Absolute path of an existing folder, or empty | When reopened | Server | `defaults.cwd` |

- **Receiving model** applies only when the window opens with no conversation selected. Once you pick a conversation, that conversation's model is selected.
- If you enter a folder that does not exist in **Working folder**, you get a **Folder not found** error and nothing is saved. If a saved folder disappears later, the folder set on the server is used.
- "The folder set on the server" is the environment variable `AGENTS_DEFAULT_CWD`; if it is not set or that folder does not exist, it is your home folder. It differs by launch method (`npm run start:pc`, `npm run lab`, NAS) ([settings-env.md](settings-env.md#3-values-set-automatically-by-each-way-of-running)).
- Who goes into **Multiple models** is not chosen here. Turn on **Multiple models** in the composer and click model names; that choice is saved in this browser (section 9).

### 1-3. Behaviour

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Name untitled chats (one Haiku call per chat) | Makes a short title from the first message of a new conversation | `npm start`: on / `start:pc`, `lab`, NAS: off | On, off | Next new conversation | Server | `autoName` |
| Concurrent runs | How many turns each model (Claude, Codex, Antigravity) can run at the same time | 3 | 1, 2, 3, 4, Unlimited | Right away | Server | `parallel` |
| New session threshold | When the context of the session being continued goes over this size, the next turn starts a new session inside the same conversation | 200K tokens | Off, 100K, 200K, 400K, 600K tokens | Next turn | Server | `contextResetTokens` |
| Turn time limit | A turn that runs longer than this is stopped | Off | Off, 30 min, 1, 2, 3, 6, 12, 24 hours | Next turn | Server | `turnTimeoutMin` |
| Missed scheduled runs | A schedule whose time passed while the server was off runs once when the server is back, if it is no later than this | Skip | Skip, run if within 1, 3, 6, 12 or 24 hours, run however late (no limit) | Right away | Server | `missedRuns` |

- Why the title default differs by launch method: the server code's default is on, but `npm run start:pc`, `npm run lab` and the NAS launch write off when they first create the state file. If a state file already exists, its value is used.
- **Concurrent runs** counts each model separately. With the default of 3, a Codex turn can start even when three Claude turns are running. Raising the limit starts eligible requests automatically. Lowering it lets active turns finish.
- **Unlimited** removes only ACC Studio’s per-model concurrency limit. The same model still serves requests in order within a conversation or session. Claude requests still wait for Claude CLI updates. Provider usage limits still apply.
- On a [NAS coordinator](nas-central.md), different agents in one chat can share a PC folder concurrently. The worker’s `--max-jobs` sets the total capacity of that PC. With two slots occupied by GPT and Antigravity, a third job waits for a free slot.
- [Lead mode](lead-mode.md) workers have separate sessions and can run concurrently in one conversation. A lead uses one slot. A limit of three allows a lead and two workers on the same provider.
- A job in a separate copy created by `work_branch` can run alongside the original conversation. It counts toward any numeric limit you set.
- The window, the `settings` tool and `POST /api/setting` all change the same setting. In the API, send `{"parallel":"unlimited"}` to select **Unlimited** or `{"parallel":3}` to restore the default.
- When saving, the window sends the last value it read as `ifParallel`. If another window changed it first, the server returns HTTP 409 and keeps the newer setting. Check the refreshed value and select the one you want.
- With **Turn time limit** off (the default) a turn runs without a limit and only the stop button ends it. Leave it off if you hand over work that takes hours. A server where nothing was ever chosen on screen starts from the environment variable `AGENT_CHAT_JOB_TIMEOUT_MS` (milliseconds, default 0 = off). A turn stopped by the limit ends with "Stopped: timed out (n min)".
- **Missed scheduled runs** is the default of every schedule, and each schedule can choose for itself in its **If missed** box (section 5-2). Schedules made before 1.5.0 that were saved as "run when the server starts" follow this value.
- When **New session threshold** starts a new session, only the table of contents of the past record and the relevant parts are put in; the model pulls out the rest with the record tool (`turn_context`). It does not apply to team runs, debates or branch work. How it works in detail is in [how-it-works.md](how-it-works.md).
- **New session threshold** shows as a tick in the composer's context usage (section 2-2). When the current session is at or past it, the usage button takes the warning colour and the next turn starts a new session. With **Off** there is no tick.
- The value compared with the threshold is the one the context usage shows: the size of the context the session's latest model call carried. For Claude it is the latest call's input + cache reads + cache writes; for Codex, the latest call's total tokens, input and output together; in both, calls made by subagents are not counted. Antigravity often does not report the size of its latest call, so it counts an estimate: the turn's input and cache tokens together divided by the number of model calls (tool calls + 1).
- **Automatic snapshot before each turn**, which belongs with this group, is in the snapshot panel rather than the ⚙ panel (section 4-6).

### 1-4. Forwarding and delegation between models

While working, a model asks other models questions and, at its own judgement, hands work to other models. This group limits how often and how deep that goes. All four boxes are empty by default, and an empty box means no limit. The forwarding feature itself is in [agent-tools.md](agent-tools.md).

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Depth limit | How deep a turn started by a model can start further turns. A→B→C is 2 levels | Empty (no limit) | Empty or 0–20 | Next request | Server | `agentLimits.depth` (approval) |
| Times per turn | How many asks, sends and hand-offs to other models one turn can make in total | Empty (no limit) | Empty or 0–100 | Next request | Server | `agentLimits.perTurn` (approval) |
| 5-hour limit % to keep | Work is not handed to a model whose 5-hour limit has this much or less left | Empty (0) | Empty or 0–100 | Next request | Server | `agentLimits.reserve5h` (approval) |
| Weekly limit % to keep | Work is not handed to a model whose weekly limit has this much or less left | Empty (0) | Empty or 0–100 | Next request | Server | `agentLimits.reserveWeek` (approval) |

- Emptying a box or entering 0 removes that limit. The boxes take an empty value and 0 (before 1.5.0 their minimum was 1, so a 0 was marked as invalid). A number above the maximum is saved as the maximum (20 or 100).
- Even with the limit boxes empty, work is not handed to a model reported as having 0% left (in the code: refused when the remaining value is at or below the setting, and the setting defaults to 0).
- The limits are the values each tool last reported. A value whose reported reset time has passed is not used. Windows the plan does not have (for example a plan without a 5-hour window) are not looked at.

### 1-5. Commit credit

Sets the order in which you and the model that did the work are written in a commit. It is a per-user value, and the choice applies the same way whichever model you use, and whether the commit is an auto-push or one the model made itself. The full rules are in section 7.6 of [projects.md](projects.md).

<p align="center">
  <img src="../images/en/dark/chat-panel-settings-commit.png" alt="The Commit credit group in ⚙: Author, Credit the model as co-author, Commit owner" width="460">
</p>

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Author | Whether the commit author is you, or, for a turn by a single model, that model | You (the model as co-author) | You (the model as co-author), Model (you as committer and co-author) | Next commit | Server | `commit.author` (approval) |
| Credit the model as co-author | Writes the turn's model into the commit as `Co-authored-by:` | On | On, off | Next commit | Server | `commit.credit` (approval) |
| Commit owner | The name and address left in commits as the person | Empty (the repository's git settings) | `Name <email>` | Next commit | Server | `commit.owner` (approval) |

- Changing **Commit owner** asks once more, because from the next commit that name and address go up to public repositories too. A malformed value or a model's address is not saved.
- Even with **Model**, a commit that several models changed together or whose origin is unknown has you as the author. If you turn off **Credit the model as co-author**, the author is always you.
- To make commits the model creates itself follow the same order, install the commit-msg hook in the repository (`node scripts/install-git-hooks.js`, section 7.6 of [projects.md](projects.md)). The hook blocks a commit made in a different order from the one you chose and shows the command to redo it.

### 1-6. Side pane

Whether other devices (a phone, for example) may control the [side pane](side-pane.md)'s terminal and browser tabs too. Each row shows only when this PC has the feature (terminal: node-pty or the Codex CLI; browser: Chrome or Chromium).

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Allow terminal input from other devices | On: any signed-in device can open side pane terminals, type, resize and end them. Off: other devices only watch | Off | On, off | Right away | Server | `sidePane.remoteTerminal` (approval) |
| Allow driving the browser from other devices | Signed-in devices can control the side pane browser and [manage Chrome pairing](side-pane.md#connect-a-chrome-tab). Turning this off ends remote codes and connections and restores view-only access | Off | On, off | Right away | Server | `sidePane.remoteBrowser` (approval) |

- Both can be changed only in a window opened on this PC. On another device the checkbox is dimmed, and the server refuses a change sent from another device as well.
- Select **Allow** to enable each switch. Signed-in devices can run commands with terminal input enabled. Browser control lets them use existing sign-ins and manage Chrome pairing. Select the tab yourself in the extension on the server PC. A [NAS worker](nas-central.md) also needs `--chrome-tabs`.
- Typing into a terminal is running commands on this PC, and the side pane browser uses the sign-ins kept in its own profile. That is why both are off by default ([security.md](security.md)).
- On the server they are saved as `settings.sidePane.remoteTerminal` and `settings.sidePane.remoteBrowser` in `webchat-sessions.json` (absent when off).

### 1-7. This device

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Notify with a sound and a notification when a turn finishes | Plays a sound when a turn finishes or fails, and shows a system notification if the tab is hidden | Off | On, off | Right away | This browser | No |

- The first time you turn notifications on, the browser asks for notification permission. If you deny it, only the sound plays.
- The notification title is the model name followed by **Done**, **Stopped** or **Failed**, depending on how the turn ended.
- Screen colours cannot be chosen. Every screen uses one theme (chapter 12).

## 2. Composer: what you choose for each send

The choices around the input box at the bottom of the screen apply only to that request. Most of them are not saved on the server. What this browser remembers is listed separately in section 9.

<p align="center">
  <img src="../images/en/dark/chat-composer.png" alt="Composer: model tabs, permission, Options ▾, model, effort, ↯ Ultracode, context usage, ⌂ working folder, Continue, Instructions" width="100%">
</p>

*On a wide screen every box is spread out. How it looks on a phone-width screen when expanded with **Permission · folder ▾** is in the [screen guide](screens.md#phone-width).*

| Name (on screen) | What it does | Default | Values | Remembered | Agent |
|---|---|---|---|---|---|
| Receiving model buttons | The model that receives the request | ⚙ **Receiving model** | Claude, GPT (Codex), Antigravity, Multiple models | Not saved | No |
| Models in Multiple models | After turning on **Multiple models**, click the model tabs to add or remove models. Each model in gets a **■ model name · effort ▾** button in the model row (■ in that model's colour); clicking it opens a menu to pick that model's model and effort | Claude and Codex | Two or more of the installed models | This browser | No |
| Model | The model for this request. **Default · name** means the ⚙ default | Default | Same as section 1-1 | This browser (per model) | No |
| Effort | The reasoning effort for this request | Default | Same as section 1-1 | This browser (per model) | No |
| Permission | What the model may do in this request | ⚙ **Permission** | Safe · asks first, Auto · reviews risky steps, Bypass · never asks, Read-only, Plan only | Not saved | No |
| ↯ **Ultracode** | Puts the keyword that allows Claude Code's multi-agent workflow (ultracode) before a Claude request. Several agents run, so it uses a lot of quota. Shown right beside the effort box when Claude is picked (after the Claude button under Multiple models); when on, it is filled with Claude's colour. On a narrow row only **↯** is left | Off | On, off | This browser | No |
| **Context usage** | The percent button in the row under the input box. Shows how full the picked model's session's context window is (section 2-2) | — | View only | Not saved | No |
| ⌂ working folder | The folder the model works in (absolute path) | The selected conversation's folder, or the server's default folder | An existing folder | Not saved | No |
| Continue | On continues the previous session; off starts a new CLI session | On | On, off | Not saved | No |
| project ▾ (only for a new conversation) | Which project to assign the new conversation to | By folder | By folder, a registered project | Not saved | No |
| ＋ Attach | Attaches files and images to the request. Pasting and drag and drop work too | None | No file size or count limit | Until the tab is closed | No |

- What the four **Permission** levels allow for each model is explained in [permissions.md](permissions.md).
- At a width of 641 px or more, the area above the input box is always two rows, whichever model you pick. The first row has the model tabs (Claude · GPT (Codex) · Antigravity · Multiple models) and the permission and **Options ▾**; the second is the model row (model, effort and ↯ **Ultracode**, or the buttons of Multiple models). **Options ▾** holds **Snapshots** and **Debate mode**.
- At phone width (640 px or less) only the tab row and the model row show; the permission and options are behind **Permission · folder ▾**. The **Permission · folder ▾** button only expands or collapses the permission, folder and options rows. It does not change any value.
- Enter sends and Shift+Enter adds a line break. If the same model is already working in this conversation or session, Ctrl+Enter interrupts that turn and sends the new request. Work in other conversations continues.
- The **New conversation** button and **＋ New conversation** are actions, not settings. They open a new session instead of continuing the previous session in this folder.
- ⇢ (send to another conversation) and ◉ (voice input, shown only if the browser supports it) are actions too. Voice recognition follows the Language setting.

### 2-1. Debate mode

Press **Options ▾** → **Debate mode** and a debate row opens above the composer. The text in the input box becomes the debate topic. How to use it is in [features.md](features.md).

| Name (on screen) | What it does | Default | Values | Remembered | Agent |
|---|---|---|---|---|---|
| Speaks first | The model that speaks first | Claude | Claude, GPT (Codex), Antigravity | Not saved | No |
| Opponent | The second model | Auto (Claude↔Codex · Antigravity with Claude) | Auto, Claude, GPT (Codex), Antigravity | Not saved | No |
| Back-and-forth | How many times the two models go back and forth | 3 | 1–5 | Not saved | No |
| Mode | The debate style | Rebut and verify | Rebut and verify, Cooperate and complement | Not saved | No |
| Tool | The tools models may use during the debate | Read allowed | Talk only, Read allowed, Work allowed | This browser | No |

- With **Work allowed**, the models take turns changing files with the composer's permission (Safe or Auto). If the composer's permission is Read-only or Plan only, it runs as Safe (in the code: anything other than Auto is safe).
- Debates get no conversation role, and **Talk only** debates do not get fixed instructions either.

### 2-2. Context usage

The small percent button in the row under the input box (beside ＋, ⇢ and **Permission · folder ▾**). It shows how full the context window of the picked model's session in the selected conversation is. There is nothing to set, and no model is called to show it.

<p align="center">
  <img src="../images/en/dark/chat-context-usage.png" alt="Context usage expanded: a row each for Claude, Codex and Antigravity with a bar, the new-session tick, the percent and the token counts" width="100%">
</p>

- **The button:** the percent of the model picked now. Under **Multiple models**, the highest of the models in; with no value (a new conversation, or no session of that model yet), **—**. When the session is at or past **New session threshold** (section 1-3) it takes the warning colour, and hovering shows **Past the new-session mark (200k tokens): the next turn goes on in a new session**.
- **The menu:** a row per company (Claude, Codex, Antigravity; Antigravity is left out when its CLI is missing) with the name and model, a bar, a line such as **63% used (126k of 200k tokens)**, and when it was measured. **In progress** is added while a turn runs, and **estimate** when the amount used or the window is an estimate. The tick on the bar is the new-session threshold, and the menu's head says, for example, **tick = new session at 200k tokens**. There is no tick when the threshold is larger than the model's window or set to **Off**.
- **Updates:** it reads again when you pick a conversation or a model, and while a turn runs it updates with each model call (the server's `ctx.usage` event, at most once every 1.5 seconds per turn).

The figure is "the context the session's latest model call carried ÷ the model's context window". The session is the one that model last used in the conversation, which is the session the next turn continues.

| Company | Amount used | Window |
|---|---|---|
| Claude | The latest call's input + cache reads + cache writes (subagent calls left out) | Read by running `claude -p /context --model <model>` without a session. The command calls no model (0 turns, no cost, about 2 seconds); it runs once per model and the result is kept in `<state folder>/context-windows.json`. A failure is tried again after 30 minutes |
| Codex | As the Codex app counts it: the latest call's total tokens (`last.totalTokens` of the app-server notification `thread/tokenUsage/updated`, subagent calls left out) | `modelContextWindow` from the same notification |
| Antigravity | When usage comes per step, the latest step's input + cache reads; otherwise the turn's input and cache tokens together divided by the number of model calls (tool calls + 1). Always an **estimate** | Antigravity does not report its window, so a table in the code is used (Gemini 1,048,576, Claude 200,000, gpt-oss 131,072 tokens) |

- A model with no measured window uses the table in the code or a default, marked **estimate**.
- The server logs a `/context` check as `limits` only if the result reports any turns, cost or token use. From then on, the server checks at most once a day ([operations.md](operations.md#billing-cautions)).
- A server with the work record feature off does not use the new-session threshold, so there is no tick.

## 3. Fixed instructions

Press the **Instructions** button at the bottom of the composer and the **Fixed instructions** panel opens. The text written here is put before every request sent from this window and passed to the model. The shared record keeps only the request itself. While instructions are in effect, the button reads **Instructions on**. They are saved only when you press **Save global** or **Save folder** under each box.

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Apply to every folder (global) | Text put before requests in every conversation and every folder | Empty | Up to 4,000 characters | Next turn | Server | `instructions.global` (approval) |
| Global · On | Turns the text on and off without deleting it | On | On, off | Next turn | Server | `instructions.global.on` (approval) |
| Global · Applies to | Which models' requests get it | All models | All models, Claude only, Codex only, Antigravity only | Next turn | Server | `instructions.global.apply` (approval) |
| This folder only | Text put only before requests that run in the composer's ⌂ working folder | Empty | Up to 4,000 characters | Next turn | Server | `conversation.instructions` (approval) |
| This folder · On | Turns the folder instructions on and off | On | On, off | Next turn | Server | `conversation.instructions.on` (approval) |
| This folder · Applies to | The models that get the folder instructions | All models | Same as global | Next turn | Server | `conversation.instructions.apply` (approval) |

- When there are both global and folder instructions, the global ones come first.
- Saving an empty box deletes those instructions. The **Delete this folder's instructions** button does the same.
- In the **Folders with instructions** list at the bottom of the panel, press **Open** to move to that folder and edit it. **What is actually added in this folder now** shows the text that is actually put in.
- The agent key `conversation.instructions` changes the instructions of "that conversation's working folder". On screen, **This folder only** targets "the folder written in the composer". Only the way the target is chosen differs; they are saved in the same place (per folder path).

## 4. Per-conversation settings: Conversation ▾

When you pick a conversation in the list on the left, that conversation's banner appears above the record. The banner has the conversation name, the **Auto review** selector and **✕ Show all**; the other items are inside **Conversation ▾**. On a narrow screen such as a phone, **Auto review** also moves into the menu. All the values below are saved on the server separately for each conversation.

<p align="center">
  <img src="../images/en/dark/chat-banner-menu.png" alt="Conversation ▾ expanded" width="100%">
</p>

### 4-1. Name, pin, hide

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Rename | The name shown in the conversation list | Automatic title (when titling is on) | Up to 80 characters. Empty means the automatic title | Right away | Server | `conversation.name` |
| Pin / Unpin | Puts it in the **Pinned** group at the top of the list | Unpinned | Pinned, unpinned | Right away | Server | `conversation.pinned` |
| Hide / Unhide | Hides it from the list. Turn on **Hidden conversations** above the list to see it again | Shown | Hidden, shown | Right away | Server | `conversation.hidden` |

**Delete conversation** at the bottom of the same menu is not a setting but an action that removes records, so it is not in this table. It has no agent key either, so models cannot delete conversations. What goes and what stays is in [features.md](features.md#311-deleting-a-conversation).

### 4-2. Auto review and Review settings

With automatic review on, every time an answer in this conversation finishes, another model reviews it in a new turn inside the same conversation. Review answers are not reviewed again. Each answer adds one turn of the reviewing model, so it uses that model's quota.

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Auto review | Who reviews | Off | Off, Codex reviews, Claude reviews, Antigravity reviews, Claude and Codex review each other | Next answer | Server (per conversation) | `conversation.review` |
| Review settings → Review permission | The permission of the review turn | Read-only | Read-only, Safe (edits automatic, commands ask) | Next answer | Server (per conversation) | `conversation.review.perm` |
| Review settings → Reviewer model (per model) | The model Codex, Claude or Antigravity uses when reviewing | Default (the ⚙ default model) | The models of section 1-1 | Next answer | Server (per conversation) | `conversation.review.claude.model`, `conversation.review.codex.model`, `conversation.review.antigravity.model` |
| Review settings → Effort (per model) | The effort of the review turn | Default (the ⚙ default effort) | The efforts of section 1-1 | Next answer | Server (per conversation) | `conversation.review.claude.effort`, `conversation.review.codex.effort` (Antigravity's is part of the model) |
| Review settings → Review prompt | Text added when asking for a review. `{who}` is replaced by the name of the model that answered | Empty (built-in prompt) | Up to 2,000 characters | Next automatic review | Server (**shared by all conversations**) | `reviewPrompt` (approval) |

- With **Claude and Codex review each other**, Codex reviews Claude's answers and Claude reviews Codex's answers. Antigravity's answers are not reviewed in this mode. In the other modes, the reviewing model does not review its own answers.
- **Save** in the **Review settings** panel saves the review prompt (shared by all conversations) together with this conversation's review settings.
- Switching automatic review to **Off** also removes the review permission, model and effort saved for this conversation. Turning it on again starts from the initial values (Read-only, default model).
- A review request contains only the first 8,000 characters of the answer, and starts 5 seconds after the answer finishes (section 12).

### 4-3. Role

Press **Conversation ▾** → **Role** and the **Role** panel opens. Every request sent to this conversation starts with "In this conversation you take the role ○○" plus the role instructions. In team runs the conversation is shown under this name. It is saved only when you press **Save**.

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Role name | The conversation's role name | None | Up to 40 characters | Next turn | Server (per conversation) | `conversation.role.name` (approval) |
| Role instructions | Text added to every turn of this conversation | None | Up to 2,000 characters | Next turn | Server (per conversation) | `conversation.role.prompt` (approval) |

Pressing **Clear role**, or saving with both boxes empty, removes the role. Debate turns get no role.

### 4-4. Project

Press **Conversation ▾** → **Project: …** and the **Projects** panel opens. In **Selected conversation** at the top, choose this conversation's project and press **Set** (it asks once more).

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Selected conversation · project | The project this conversation belongs to | Not set (uses the project the working folder belongs to) | Not set, a registered project | Right away | Server (work history DB) | No |

What a project is and what changes when you assign one is in [projects.md](projects.md).

### 4-5. Actions (not settings)

The following menu items are actions that run once each time you press them. Nothing is saved.

- **Work history**: opens this conversation in the work history screen (/versions).
- **Export (.md)**: downloads the conversation record as a Markdown file.
- **Summarize** / **Summarize again**: Haiku summarizes this conversation in 5 lines (one call). The summary is saved on the server.
- **Fork**: splits this conversation off into a new conversation. It asks for the first message and the name, and uses the composer's model and permission.
- **Forward**: sends this conversation's last 3 turns and an instruction to another conversation. In the panel you pick the receiving conversation, the receiving model (default: that conversation's most recent model) and the permission (default: the composer's permission). The record sent along is at most 10 turns and 8,000 characters.
- The **Open elsewhere** group (**Claude in terminal**, **Codex in terminal**, **Antigravity in terminal**, **Open in Claude app**, **Hand over to Claude app**, **Open in Codex app**): works only in a window opened on this PC, and needs Windows Terminal and each desktop app. The detailed conditions are in [features.md](features.md).

### 4-6. Snapshots

Press **Conversation ▾** → **Snapshots**, or **Options ▾** → **Snapshots** in the composer, and the **Snapshots** panel opens. The list and **Revert** belong to that folder, but the switch in the panel is a setting **shared by all conversations**.

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Automatic snapshot before each turn (when the permission allows file changes) | Saves the working folder as a git tree before a Safe, Auto or Bypass turn starts. The checkbox shows the actual value | Server with work history on: off / server with it off: on | On, off | Next turn | Server | `snapshots` |

- Until you choose a value, `src/server/snapshot-git.js` uses the work history setting to determine the default. An explicit on or off choice takes precedence.
- If the folder is not a git repository, snapshots cannot be made. **Create a git repository for snapshots** in the panel creates a `.git` in that folder.
- With work history (built-in version control) on, a change history is kept separately for every turn. The difference between the two features is in [version-control.md](version-control.md).

## 5. Panels under Tools ▾

The **Tools ▾** menu at the right of the top bar has links to three screens (**Work history · changes per turn**, **Multi-device cluster · NAS · projects**, **Automatic backup · secret vault**) and six panels (Usage, Schedules, Teams, Projects, Codex approvals, Access). **Access** appears only when its conditions are met (section 5-6). The agent settings tool cannot change the values in these panels (with one exception: **When Codex asks for approval** in the Codex approvals panel).

<p align="center">
  <img src="../images/en/dark/chat-menu-tools.png" alt="Tools ▾ menu: three screen links and the panel items" width="248">
</p>

### 5-1. Usage

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Period (top right of the panel) | The period of the per-day and per-model tables | 14 days | 7 days, 14 days, 30 days | Right away | Not saved | No |

Clicking the limit display in the top bar (5-hour and weekly usage of Claude, Codex and Antigravity) also opens this panel. Only turns that went through this window are counted.

### 5-2. Schedules

This is the **Schedules · daily digest** panel. Times are Korea time, and runs happen only while the server is up. Results pile up in the list as "◷ name" conversations. All schedules are saved on the server.

**Daily digest**

| Name (on screen) | What it does | Default | Values | Takes effect | Agent |
|---|---|---|---|---|---|
| Every day | Haiku summarizes the last 24 hours of records once a day | Off | On, off | After **Save** | No |
| Time | When to make it | 08:30 | HH:mm | After **Save** | No |

**Make now** makes one right away. Digest files are saved in `<records folder>/digests/<date>.md`.

**Schedule list** (**New schedule**, or **Edit** on a schedule)

| Name (on screen) | What it does | Default | Values | Agent |
|---|---|---|---|---|
| Name | The name shown in the list | Empty ("Schedule") | Up to 60 characters | No |
| Time | When to run | 09:00 | HH:mm | No |
| If missed | What to do when the time was missed because the server was off | ⚙ As in settings (the current value in brackets) | ⚙ As in settings, Skip, Run if within 1, 3, 6, 12 or 24 hours, Run however late (no limit) | No (the ⚙ value is `missedRuns`) |
| Days | The days to run on | All unchecked (= every day) | Sun–Sat | No |
| Receiving model | The model to run | Claude | Claude, Codex, Antigravity | No |
| Model · Effort | That model's model and effort | Default | Same as section 1-1 | No |
| Permission | The run's permission | Safe | Safe, Auto, Read-only, Plan only | No |
| Conversation | Where to leave the result | New conversation each time | New conversation each time, Continue the same conversation | No |
| Working folder | The folder to run in (required) | The composer's folder | An existing folder | No |
| Instruction to run | The request to run (required) | Empty | Up to 4,000 characters | No |

- **Turn off** / **Turn on** in the list pause and resume a schedule. **Run now** runs it once right away.
- With **Skip**, a run more than 3 minutes late is not run.
- Schedules often run while nobody is watching, so choose the permission carefully. How approval cards are handled in a scheduled turn has not been confirmed.

### 5-3. Teams

This is the **Teams** panel. A team is a group of conversations with roles; give it a task and each conversation answers in its role. Team definitions are saved on the server.

| Name (on screen) | What it does | Default | Values | Agent |
|---|---|---|---|---|
| Name | The team name | Empty ("Team") | Up to 60 characters | No |
| Mode | The order in which members work | Parallel | Parallel, Sequential (pipeline) | No |
| Wrap-up step | At the end, one conversation combines the answers | On | On, off | No |
| Wrap-up by | The conversation that combines them | The first member | One of the members | No |
| Members | The participating conversations and their order (▲ moves up) | None | 2–6 | No |
| Member role name | A role name used only in this team | Empty (that conversation's role) | Up to 40 characters | No |
| Run → Permission | The permission of the team run | The composer's permission | Safe, Auto, Read-only, Plan only | No |

- The run button shows the number of turns it will use, as **Run (N turns)**. It is the number of members plus 1 turn for the wrap-up step.
- The server API accepts a separate model, effort and role instructions for each member, but the screen has no boxes for them yet.

### 5-4. Projects

The **Projects** panel creates and edits groups of folders (projects). If you open it with a conversation selected, **Selected conversation** also shows at the top (section 4-4). Every button that changes something asks once more. Values are saved in the work history DB (`<state folder>/projects.sqlite` if work history is off).

| Name (on screen) | What it does | Values | Agent |
|---|---|---|---|
| New project | Creates a project | Name | No |
| Name | Renames the project | Text | No |
| Parent | Sets the parent project | None, another project | No |
| Add folder | Adds a folder and that folder's role | Role: Main folder, Development, Public, Deployment, Variant, Prototype, Docs, Module | No |
| Remove / Delete | Removes a folder or deletes the project | Not deleted while folders, conversations or child projects remain | No |

If **⚠ Claude memory folders overlap** shows at the top of the panel, two folders with different names are using the same Claude memory folder. Details are in [projects.md](projects.md).

### 5-5. Codex approvals

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| When Codex asks for approval | How Codex is run | Show a card in this window | Show a card in this window (app-server), Decline without asking (old behaviour) (exec) | Next Codex turn | Server | `codexRunner` (approval) |
| Always allowed → Revoke | Revokes items you allowed with **Always allow** on an approval card | None | Revoke per item | Right away | Server (per name of this PC) | No |

- With **Show a card in this window**, under the Safe permission, commands and file changes outside the working folder and app use are asked by card; under Auto Codex's automatic review decides and the turn card notes its verdicts; under Bypass they are allowed without asking and the turn card notes what was allowed. A card is declined if you do not answer within 10 minutes (4 minutes 30 seconds for app-use approval). Details are in [permissions.md](permissions.md).
- **Always allow** is saved only in this chat window's settings and does not change the settings of the Codex app itself. **Always allow** can be pressed only on cards in a window opened on this PC.

### 5-6. Access

**Access** appears in the menu only in these cases: the window was opened on this PC and the server was started with `--lan`, `--proxy` or `--tunnel-port`, or the sign-in method is the hash method. A window opened remotely shows **Sign out** instead. The panel content and sign-in behaviour are covered by [security.md](security.md); only the parts that are settings are listed here.

| Name (on screen) | What it does | Saved in | Agent |
|---|---|---|---|
| Make a new password (signs out every device) | Makes a new password with the password file method. Works only in a window opened on this PC | `<program folder>/access/password.txt` | No |
| Change password · Issue recovery code · Sign out all other devices | Shown with the hash method | `<state folder>/login-auth.json` | No |
| Restart server | Starts the server again. Refused if work is running | None | No |

**Restart server** works only if an auto-start loop that restarts the server is running. That loop script is not included in this repository ([operations.md](operations.md)).

## 6. Work history screen (/versions)

Open it with **Tools ▾** → **Work history · changes per turn**. The search words, the model and project filters and choices such as **Only conversations with code changes** on this screen narrow the view and are not saved. How to use the screen is in [version-control.md](version-control.md). One value stays as a setting.

| Name (on screen) | What it does | Default | Values | Saved in | Agent |
|---|---|---|---|---|---|
| Code diff view | How before and after are shown | Unified view | Unified view, Side by side, Raw | This browser (**Raw** is not saved) | No |

## 7. Backup screen (/backup)

Open it with **Tools ▾** → **Automatic backup · secret vault**. This screen can be viewed and changed only in a window opened on this PC (localhost). In the NAS Docker launch (`CLUSTER_ROLE=nas-coordinator`), a signed-in remote window can do it too. Expand **Change settings**, edit the values and press **Save settings** to save them. How it works and how to restore are in [backup.md](backup.md).

<p align="center">
  <img src="../images/en/dark/backup-settings.png" alt="Change settings expanded on /backup: This PC, extra location, retention rules, encryption" width="781">
</p>

| Name (on screen) | What it does | Default | Values | Takes effect | Saved in | Agent |
|---|---|---|---|---|---|---|
| Back up to a folder on this PC | Whether to back up to the default location | On | On, off | Next backup | Server | No |
| This PC · Folder | The backup folder | Empty (default location) | Absolute path | Next backup | Server | No |
| Also back up to the extra location | Also back up to a NAS shared folder or an external disk | Off | On, off | Next backup | Server | No |
| Extra location · Folder | A Windows mapped drive path or UNC path | Empty | Absolute path | Next backup | Server | No |
| NAS login account (optional) | The NAS account name | Empty | Up to 120 characters | On save | Server | No |
| NAS login password (optional) | The NAS password. Saved in the secret vault when entered | Empty (keeps the existing value) | Text | On save | Secret vault | No |
| Number of recent points | How many recent points to keep | 20 | 1–1000 | Next cleanup | Server | No |
| Days to keep one per day | How long to keep one point per day | 30 | 0–3650 | Next cleanup | Server | No |
| Full backup interval (days, 0 = never) | How often a full backup is made | 7 | 0–365 | Next backup | Server | No |
| Number of full backups | How many full backups to keep | 4 | 1–100 | Next cleanup | Server | No |
| Encrypt backup files too | Whether to encrypt backup files | Off | On, off | Next backup | Server | No |
| Backup file password | The encryption password. 8 characters or more. Saved in the secret vault when entered | Empty (keeps the existing value) | 8 characters or more | Next backup | Secret vault | No |

- The "default location" is a `backups` folder near the work history state folder. If the state folder is `…/handoff/state`, it is `…/backups`.
- "Server" means `<work history state folder>/backup-settings.json`; passwords are saved separately in `secrets.enc.json` (the secret vault). Plain-text passwords never go into the settings file.
- If the extra location is not connected, backup waits until it reconnects and then continues. It does not create the extra location's folder.
- The NAS login account and password are saved, but no part of the backup code that connects to the shared folder directly with these values was found. Connect the shared folder in the operating system first.
- If you start the server with the environment variable `NAS_BACKUP_DIR`, the environment variables decide the extra location and encryption. Once you save on this screen, the screen settings win from then on ([settings-env.md](settings-env.md#5-5-automatic-backup)).
- **Turn off auto backup** turns off both locations. **Back up and verify now** is an action, not a setting.

## 8. Cluster screen (/cluster)

Open it with **Tools ▾** → **Multi-device cluster · NAS · projects**. It opens in a window opened on this PC, or in a signed-in remote window when `WORK_ALLOW_REMOTE=1` (on by default). Most input boxes on this screen are inputs for a one-off task; the settings saved are the project registration details and the auto-push settings you set for each project in the registered list. The screen is described in [cluster.md](cluster.md) and [projects.md](projects.md).

| Name (on screen) | What it does | Default | Values | Saved in | Agent |
|---|---|---|---|---|---|
| Register real projects → Absolute path of the project folder | The project folder to keep work history for | Empty (required) | Absolute path | Server (work history DB, NAS catalog) | No |
| Project name (optional) | Display name | Folder name | Text | Server | No |
| Project unique code project_id | Project identifier | Assigned automatically | Text | Server | No |
| Separate AI data folder path (optional) | This project's reference material folder | Empty | Path | Server | No |
| GitHub repository | The repository to link (`owner/repo`). Whether public repositories may be pushed to is set in the registered list (blocked by default) | Empty | `owner/repo` | Server | No |
| Registered list → GitHub auto-push | When a turn ends, commits the files that turn changed and pushes them to GitHub | Off | On, off (asks once more when turning on) | Server (work history DB) | No |
| Registered list → Push to public repositories too | Auto-pushes even if the target repository is public | Blocked | Allowed, blocked (asks once more when allowing) | Server (work history DB, registration details) | No |
| Registered list → Forbidden words | Words the public push check blocks (comma-separated). Shown only when **Push to public repositories too** is allowed | Empty | Text | Server (work history DB, registration details) | No |

- **Register or update project** asks once more and then saves. If the folder is already registered, it updates the details.
- A newly registered project has auto-push off. Change it on the project's row in the registered list with **Turn on** / **Turn off** and **Allow** / **Block**; forbidden words are saved only when you press **Save forbidden words**. The result of the last auto-push shows as **Last auto-push** on the same row. Details are in [projects.md](projects.md).
- The list and topic names in the **GitHub list for agents · topic** box are changed with the environment variables `AGENTCHAT_GH_LIST` and `AGENTCHAT_GH_TOPIC` (defaults `AI-Agents`, `agent-managed`).
- The runtime (Node.js, Python) and script of **Test multi-device parallel fan-out (uses no tokens)** are one-off inputs and are not saved.

## 9. Values saved only in this browser

The values below live only in the browser's localStorage (sessionStorage for attachment drafts and reload recovery). Other devices, other browsers and private windows each have their own. Clearing the browser data brings back the initial values. An agent cannot change any of them.

| Stored name | What | Where it changes | Initial value |
|---|---|---|---|
| `agentchat.notify` | Turn-finished notification | ⚙ **Notify with a sound and a notification when a turn finishes** | Off |
| `agentchat.model.claude`, `agentchat.model.codex`, `agentchat.model.antigravity` | The model last chosen in the composer (per model) | Composer **Model** | Default |
| `agentchat.effort.claude`, `agentchat.effort.codex` | The effort last chosen in the composer | Composer **Effort** | Default |
| `agentchat.multi` | The models put into **Multiple models** | Model names after turning on **Multiple models** | Claude, Codex |
| `agentchat.ultracode` | Ultracode on or off | The composer's ↯ **Ultracode** button | Off |
| `agentchat.debate.tools` | The debate's tool choice | **Tool** in the debate row | Read allowed |
| `agentchat.cmp` | Whether to show the answers of multiple models side by side or stacked | **☰ Stack vertically** / **⇄ Side by side** on an answer group | Side by side |
| `agentchat.history` | The last 30 inputs (recalled with the ↑ key) | Automatically when sending | Empty |
| `agentchat.draft.<conversation>` | The draft you were writing, per conversation | Automatically when typing in the input box | Empty |
| `agentchat.draft.<conversation>.attachments` | Attachment draft (sessionStorage, gone when the tab is closed) | Automatically when attaching | None |
| `agentchat.keep` | Briefly keeps the draft, attachments, conversation, model and permission during **⟳ Refresh** (sessionStorage) | The reload button | None |
| `agentchat.seen` | How far you have read in each conversation (the unread mark) | When opening a conversation, **Mark all read** | Empty |
| `agentchat.lastConv` | The conversation last chosen | When choosing a conversation | None |
| `agentchat.diff-layout` | Code diff view | Code diff screen | Unified view |
| `agentchat.sidePane.width`, `agentchat.sidePane.wide`, `agentchat.sidePane.wrap` | The side pane's width, wide view, and line wrapping in file tabs | Dragging the side pane's edge (double-click for the default width), **⤢**, **Wrap** | Default width, off, off |
| `agentchat.sidePane.tabs` | The file tabs left open in the side pane per conversation (path, line, view), the picked tab, and whether the pane was open (the last 30 conversations; the whole view's set as `*`). After a reload, picking the conversation opens these tabs again | Automatic when tabs are opened, closed or picked | None |

Some screen choices are not saved at all. **Search records** in the top bar, the **Filter** menu (the **Claude answers**, **Codex answers**, **Antigravity answers** and **User input** checkboxes, the folder and computer selectors), **Find a conversation** and the **Hidden conversations** checkbox in the list on the left, and the usage period go back to their initial values when you reload.

## 10. What is not on screen and changes only through environment variables or files

The following kinds of values are not on screen. Their names, defaults and which side wins are all in [settings-env.md](settings-env.md).

- Port, access from other devices (`--lan`), running behind a proxy (`--proxy`), sign-in method (`LIVE_VIEW_AUTH_MODE`).
- Where the records, state, work history and materials folders are (`AGENTS_HANDOFF_LOG`, `AGENTS_STATE_DIR`, `WORK_VERSION_STATE_DIR` and so on).
- Turning work history off (`WORK_VERSIONS_DISABLE`), recording only registered folders (`WORK_TRACK_ONLY`), opening work history and the cluster from remote windows (`WORK_ALLOW_REMOTE`), opening the closed agent workspace screen (`WORK_STUDIO_UI`).
- Snapshot size limits (`WORK_MAX_FILE_BYTES` and so on), turn time limit (`AGENT_CHAT_JOB_TIMEOUT_MS`, none by default).
- Where each CLI executable is (`CLAUDE_BIN`, `CODEX_BIN`, `AGY_BIN`), turning off Claude CLI auto-update (`CLAUDE_AUTO_UPDATE=0`), Antigravity print mode (`AGY_PRINT=1`), allowing extra Antigravity credits (`AGY_ALLOW_CREDITS=1`).
- Setting the backup extra location and password on the server (`NAS_BACKUP_DIR`, `NAS_BACKUP_ENCRYPT`, `BACKUP_PASSPHRASE`).
- Cluster role and token, worker settings, vault file location, GitHub list and topic names.
- `option-a.local.json` in the program folder can supply defaults for the environment variables above all at once.

## 11. Every settings key an agent can change

These are all 44 keys in `src/server/agent-settings.js`. A model cannot change any other value with the `settings` tool. "Approval" marks keys that ask the user first even in an Auto permission turn (a Bypass turn does not ask). How to use them and the permission rules are in [agent-settings.md](agent-settings.md).

**Settings for the whole window (29)**

| Key | Where on screen | Approval | Takes effect (as the tool reports it) |
|---|---|---|---|
| `defaults.claude.model` | ⚙ Per-model defaults · Claude model | | From the next request whose model is left on **Default** |
| `defaults.claude.effort` | ⚙ Per-model defaults · Claude effort | | From the next request whose effort is left on **Default** |
| `defaults.codex.model` | ⚙ Per-model defaults · Codex model | | From the next request whose model is left on **Default** |
| `defaults.codex.effort` | ⚙ Per-model defaults · Codex effort | | From the next request whose effort is left on **Default** |
| `defaults.antigravity.model` | ⚙ Per-model defaults · Antigravity model and effort | | From the next request whose model is left on **Default** |
| `defaults.agent` | ⚙ When the window first opens · Receiving model | | When a window is opened again |
| `defaults.mode` | ⚙ When the window first opens · Permission | Approval | When a window is opened again |
| `defaults.cwd` | ⚙ When the window first opens · Working folder | | When a window is opened again |
| `autoName` | ⚙ Behaviour · titling | | From the next new conversation |
| `lang` | ⚙ Language | | Right away (open windows show a reload notice) |
| `parallel` | ⚙ Behaviour · Concurrent runs | | Right away |
| `contextResetTokens` | ⚙ Behaviour · New session threshold | | From the next turn |
| `turnTimeoutMin` | ⚙ Behaviour · Turn time limit | | From the next turn |
| `missedRuns` | ⚙ Behaviour · Missed scheduled runs | | Right away |
| `snapshots` | Snapshots · Automatic snapshot before each turn | | From the next turn |
| `codexRunner` | Codex approvals · When Codex asks for approval | Approval | From the next Codex turn |
| `reviewPrompt` | Review settings · Review prompt | Approval | From the next automatic review |
| `commit.author` | ⚙ Commit credit · Author | Approval | From the next commit |
| `commit.credit` | ⚙ Commit credit · Credit the model as co-author | Approval | From the next commit |
| `commit.owner` | ⚙ Commit credit · Commit owner | Approval | From the next commit |
| `agentLimits.depth` | ⚙ Forwarding and delegation between models · Depth limit | Approval | From the next request |
| `agentLimits.perTurn` | ⚙ Forwarding and delegation between models · Times per turn | Approval | From the next request |
| `agentLimits.reserve5h` | ⚙ Forwarding and delegation between models · 5-hour limit % to keep | Approval | From the next request |
| `agentLimits.reserveWeek` | ⚙ Forwarding and delegation between models · Weekly limit % to keep | Approval | From the next request |
| `sidePane.remoteTerminal` | ⚙ Side pane · Allow terminal input from other devices | Approval | Right away |
| `sidePane.remoteBrowser` | ⚙ Side pane · Allow driving the browser from other devices | Approval | (no wording; in fact right away) |
| `instructions.global` | Fixed instructions · global text | Approval | From the next turn |
| `instructions.global.on` | Fixed instructions · global On | Approval | From the next turn |
| `instructions.global.apply` | Fixed instructions · global Applies to | Approval | From the next turn |

**Per-conversation settings (15)** — give the conversation's name or id; if you leave it empty, it is the turn's own conversation.

| Key | Where on screen | Approval | Takes effect |
|---|---|---|---|
| `conversation.name` | Conversation menu · Rename | | Right away |
| `conversation.pinned` | Conversation menu · Pin | | Right away |
| `conversation.hidden` | Conversation menu · Hide | | Right away |
| `conversation.role.name` | Role · Role name | Approval | From the next turn |
| `conversation.role.prompt` | Role · Role instructions | Approval | From the next turn |
| `conversation.instructions` | Fixed instructions · This folder only (that conversation's working folder) | Approval | From the next turn |
| `conversation.instructions.on` | Fixed instructions · folder On | Approval | From the next turn |
| `conversation.instructions.apply` | Fixed instructions · folder Applies to | Approval | From the next turn |
| `conversation.review` | Auto review | | From the next answer |
| `conversation.review.perm` | Review settings · Review permission | | From the next answer |
| `conversation.review.claude.model` | Review settings · Claude model | | From the next answer |
| `conversation.review.claude.effort` | Review settings · Claude effort | | From the next answer |
| `conversation.review.codex.model` | Review settings · Codex model | | From the next answer |
| `conversation.review.codex.effort` | Review settings · Codex effort | | From the next answer |
| `conversation.review.antigravity.model` | Review settings · Antigravity model (effort included) | | From the next answer |

Areas the tool declares "out of scope": schedules and digests, teams, starting debates, project registration and assignment, automatic backup and the secret vault, the Codex **Always allow** list, and values saved in each browser (turn-finished notification, the model chosen in the composer).

## 12. Fixed values you cannot change

Of the values hard-coded as constants that cannot be changed on screen or through environment variables, these are the ones worth knowing. Limits you can change through environment variables (snapshot size, turn time limit and so on) are in [settings-env.md](settings-env.md).

**Screens**

| What | Value | Meaning |
|---|---|---|
| Screen colours and font | One theme: dark neutral background, a green accent (`--accent`), a monospace font, square corners | The chat window, work history, backup, cluster and sign-in screens all use the `:root` variables in `web/chat-ui.css`. They do not follow a light theme set in the browser or the operating system |

**Conversations and switching models**

| What | Value | Meaning |
|---|---|---|
| Earlier conversation passed on when another model takes over | 12,000 characters in total, 2,500 per turn | If you switch models mid-conversation, the new model receives this much of the past conversation |
| Index of older turns by other models | Up to 60 | Past turns beyond the amount above appear only as a table of contents |
| Record sent along when forwarding to another conversation | Up to 10 turns, 8,000 characters | **Forward** and a model sending between conversations |
| Answer passed to automatic review | First 8,000 characters of the answer, starting 5 seconds after the answer finishes | The end of a long answer is not reviewed |
| Debate back-and-forth | Up to 5 times | |
| Team members | 2–6 conversations | |
| Time for grouping answers from multiple models | 120 seconds | Answers sent with the same request and folder within 120 seconds are grouped |
| Attachments | No file size or count limit | Each file uploads in 1 MiB pieces and needs space on the server |
| Input history | Last 30 | Previous inputs recalled with the ↑ key |

**Waiting times**

| What | Value | Meaning |
|---|---|---|
| Approval card | 10 minutes (4 minutes 30 seconds for Codex app-use approval) | If you do not answer, it counts as declined |
| Time to wait for a delegation result | 600 seconds by default, 30–1,500 seconds (set by the model when it calls) | Past that, the delegation keeps running and its result comes into that turn later |
| Missed schedules | **Skip** 3 minutes, **Run when the server starts** 6 hours | Later than this, that run is skipped |
| Cluster worker offline judgement | 45 seconds | If the heartbeat is older than this, no work is assigned |

**Sign-in**

| What | Value | Meaning |
|---|---|---|
| Sign-in failure lockout | 10 failures within 15 minutes locks that address for 15 minutes | The 5 times in the old README was wrong |
| Staying signed in | 30 days | Lifetime of the sign-in cookie on other devices |
| Password length | 6–256 characters | Hash method |

**Records and storage**

| What | Value | Meaning |
|---|---|---|
| Shared record file rotation | 30 MB | When `handoff.jsonl` goes over this size, it moves to a new file |
| Work steps recorded for one turn | No count limit | Includes subagent steps. Chat and Work history display 100 at a time. |
| Snapshot list | Last 2,000 | How many are kept in `snapshots.json` |
| Length hooks leave in the shared record | 8,000 characters for the question, 20,000 for the answer | The same when you use a CLI outside the window |
| Other models' records hooks put in at session start and on input | 9,000 characters at start (1,500 per item), 3,600 on input (700 per item) | |

**Automatic behaviour**

| What | Value | Meaning |
|---|---|---|
| Model used for titles, summaries and digests | Haiku, effort low, 1 turn | Independent of the main conversation's model choice |
| Re-reading Claude limits | Every 10 minutes (30 minutes later after a failure) | `claude /usage`, no model call |
| Reading a Claude context window | Once per model (30 minutes later after a failure) | `claude -p /context`, no model call. Kept in `context-windows.json` |
| Claude CLI auto-update | Once a day, when no turn is running | Turned off with `CLAUDE_AUTO_UPDATE=0` |
| Automatic backup queue check | Every 5 seconds | |
| Backup failure retry | Doubling from 30 seconds, up to 1 hour | |
| Day boundary | Korea time (Asia/Seoul) | Daily usage, schedule times |

## 13. Where the screen and the actual behaviour differ

These are differences confirmed in the code.

- **Codex Decline without asking (old behaviour):** in this mode approval questions do not come to the window. Safe runs in a sandbox that can write to the working folder, Auto with Codex's automatic review (`--approve-for-me`), Bypass with no sandbox and no approvals, and Read-only and Plan only read-only.
- **Team member settings:** the server accepts a model, effort and role instructions for each member, but the screen has only the role name box.

## Related documents

- [settings-env.md](settings-env.md) — environment variables, launch arguments and settings files
- [agent-settings.md](agent-settings.md) — rules for handing settings to agents
- [screens.md](screens.md) — where everything is on screen
- [features.md](features.md) — how to use each feature
- [permissions.md](permissions.md) — the four permission levels and approval cards
- [version-control.md](version-control.md) — work history
- [projects.md](projects.md) — project registration and auto-push
- [backup.md](backup.md) — automatic backup and restore
- [security.md](security.md) — sign-in, remote access and the secret vault
- [cluster.md](cluster.md) — multi-device cluster

## Source code

- `src/server/agent-settings.js` — agent settings key list, allowed values, approval marks
- `web/side-terminal.js`, `web/side-browser.js` — the two switches of ⚙ **Side pane** (`spRemoteTerm`, `spRemoteBrowser`)
- `web/side-pane.js` — the browser values `agentchat.sidePane.*`
- `src/server/conversation-routes.js` — `/api/setting`, `POST /api/instructions`, `/api/flag`, `/api/name`, `/api/reset`
- `src/server/collaboration-routes.js` — `/api/schedule`, `/api/team`, `/api/debate`, `/api/role`, `/api/review`
- `src/server/job-routes.js` — `/api/send`, `/api/relay`, `/api/fork`
- `src/server/window-status.js` — `GET /api/instructions`
- `src/server/conversation-messaging.js` — `agentLimitsOf`
- `src/server/agent-routes.js` — `settings`, `delegate`
- `src/server/model-choices.js` — `createModelChoices`, `AGENTS`, `MODES`, `EFFORT_RE`
- `src/server/window-settings.js` — `applySetting`, `setInstructions`, `setConvRole`, `setConvReview`, `setConvFlags`, `setConvName`, `defaultsOf`, `applyDefaults`, `supportsPersistent`, `defaultCwd`, `turnTimeoutMs`
- `web/chat.html` — ⚙ Settings panel, composer, conversation menu, each panel, localStorage keys
- `web/chat-ui.css` — the colour and font variables every screen shares (`:root`)
- `web/code-diff.js` — code diff view
- `web/backup.html` — backup screen
- `web/cluster.html`, `web/cluster-ui.js` — cluster screen, project registration
- `src/auth/secret-vault.js` — backup settings file and retention rule defaults
- `src/backup/backup-automatic.js`, `src/backup/backup-incremental.js` — backup settings from environment variables, default location, retries
- `src/auth/login-auth.js` — password length
- `src/server/codex-appserver.js` — app-use approval time
- `src/cluster/cluster-coordinator.js` — worker offline judgement
- `hooks/handoff.js` — hook record and injection lengths
- `bin/option-a.js`, `bin/lab.js`, `deploy/start-nas.js` — initial settings per launch method
