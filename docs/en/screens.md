# Screens

**English** | [한국어](../ko/screens.md)

> As of 2026-12-29 · v1.10.0

ACC Studio has five screens: the chat window (`/`), the work record (`/versions`), automatic backup (`/backup`), the multi-device cluster (`/cluster`), and the login screen (`/login`) that appears when another device connects for the first time.
This document shows, with screenshots, where everything is on each screen. Detailed usage is in the documents linked from each area.

All screenshots were taken on a demo server. They use a small made-up project (`W:\shop-cart`, a shopping-cart total calculation) and model answers produced by a fake CLI, and the computer name is `DEMO-PC`. No real model was called and no real records were used. The window has a single theme, so the screenshots have a single look. The Korean documents use screenshots of the Korean interface, and the English documents use screenshots of the English interface. The screenshots are listed in the [screenshot catalog](../images/en/catalog.md), and how to regenerate them is in [`scripts/docs-shots/README.md`](../../scripts/docs-shots/README.md).

## Contents

- [Screens at a glance](#screens-at-a-glance)
- [Chat window](#chat-window)
  - [Overall layout](#overall-layout)
  - [Top bar](#top-bar)
  - [Conversation list](#conversation-list)
  - [The selected conversation's bar and Conversation ▾](#the-selected-conversations-bar-and-conversation-)
  - [Composer](#composer)
  - [Cards in the conversation area](#cards-in-the-conversation-area)
  - [Approval cards](#approval-cards)
  - [Drawer panels](#drawer-panels)
  - [Confirmation and text input dialogs](#confirmation-and-text-input-dialogs)
  - [Phone width](#phone-width)
  - [What the chat window does not show](#what-the-chat-window-does-not-show)
- [Login screen](#login-screen)
- [Work record](#work-record)
  - [Combined record per conversation](#combined-record-per-conversation)
  - [What you see inside a turn card](#what-you-see-inside-a-turn-card)
  - [Timeline per project](#timeline-per-project)
  - [Turn details](#turn-details)
  - [What the work record keeps and what it does not](#what-the-work-record-keeps-and-what-it-does-not)
- [Automatic backup](#automatic-backup)
- [Multi-device cluster](#multi-device-cluster)
- [Related documents](#related-documents)
- [Source code](#source-code)

## Screens at a glance

| Screen | Address | On this PC | On another device that has logged in |
|---|---|---|---|
| Chat window | `/` | Opens without a password | Opens after logging in with the password (a login lasts 30 days) |
| Login screen | `/login` | Never shown | A device that has not logged in is sent here when it opens `/` |
| Work record | `/versions` | Opens | Opens. If the server is started with `WORK_ALLOW_REMOTE=0`, it opens only on this PC |
| Multi-device cluster | `/cluster` | Opens | Same as the work record |
| Automatic backup | `/backup` | Opens | The screen opens, but reading the backup status and changing settings work only on this PC (except on a server started as the NAS coordinator) |

- By default the server accepts connections only from inside this PC. Other devices can connect only when the server is started with `--lan` or reached through a proxy or tunnel. Details are in [security.md](security.md).
- A few things in the chat window also work only in a window opened on this PC: **Always allow** on approval cards, **In terminal** and the open-in-app items, **Make a new password**, **Apply live**, **Apply UI only**, and **Restart server**.
- The work record screen opens only when the work version store is on (it is off with `WORK_VERSIONS_DISABLE=1`). See [settings-env.md](settings-env.md).

## Chat window

Address `/`. The main screen, where you send requests to Claude, Codex and Antigravity and read their answers.

### Overall layout

<p align="center">
  <img src="../images/en/dark/chat-overview.png" alt="The whole chat window" width="100%">
</p>

- **Record search** and **Filter**: search the records on screen by text, choose which models and user input are shown, or narrow down by folder or computer.
- **Subscription limits**: the usage of each model's 5-hour window and weekly window. Click to open the Usage panel.
- **Tools ▾**: a menu with links to the other screens and items that open various panels.
- **⚙ Settings**: opens the settings panel.
- **Conversation list**: **＋ New conversation**, **Find a conversation**, and the conversations grouped by pinned and by date.
- **The selected conversation's bar**: appears above the conversation area when you select a conversation. It holds the name, Auto review, **Conversation ▾** and **Show all**.
- **Conversation area**: request cards and answer cards pile up in time order.
- **Composer**: the receiving model tabs with permission and **Options ▾** (first line), model, effort and ↯ Ultracode (second line), the target conversation, the input box with the buttons below it (context usage among them), and the folder row.
- **Drawer panel**: opens on the right, one at a time (the screenshot shows Usage). The [side pane](side-pane.md), which opens files, terminals and browser pages as tabs, opens in the same place.

When no conversation is selected, the window is in the **All (every model)** state. The records of all conversations are shown mixed together, and the folder and computer choices in **Filter** are used only in this state.

The window has one look, in the style of a terminal: dark neutral backgrounds, a monospaced font, square corners, and a top bar with dark text on the lime-green accent colour. Colour is used only where it means something: the accent for what is picked and for main buttons, orange, teal and violet for Claude, Codex and Antigravity, yellow for waiting approvals and warnings, red for failures. Details are in [the look and colours in features.md](features.md#131-look-and-colours).

### Top bar

<p align="center">
  <img src="../images/en/dark/chat-menu-tools.png" alt="The Tools ▾ menu" width="248">
</p>

What is in **Tools ▾**:

- **Work history · changes per turn** → the [work record](#work-record) screen
- **Multi-device cluster · NAS · projects** → the [multi-device cluster](#multi-device-cluster) screen
- **Automatic backup · secret vault** → the [automatic backup](#automatic-backup) screen
- Side pane → the [side pane](side-pane.md) (view files · files this conversation worked on)
- Usage, Schedules, Teams, Projects, Codex approvals, Access → [drawer panels](#drawer-panels)
- **⎋ Sign out**: shown only in windows opened on another device (not in a window opened on this PC). It signs out only that device and goes to the login screen.
- Bottom line: the connection status with the server (number of records, time of the last update).

With the password file method, **Access** appears only on this PC when the server starts with `--lan`, `--proxy` or `--tunnel-port`. With the hash method, other signed-in devices also see the menu item.

<p align="center">
  <img src="../images/en/dark/chat-menu-filter.png" alt="The Filter menu" width="554">
</p>

**Filter** turns the shown items (Claude answers, Codex answers, Antigravity answers, user input) on and off, and in the all view narrows down by folder and computer. When anything is filtered out, the button changes to **Filter · N**.

<p align="center">
  <img src="../images/en/dark/chat-limits.png" alt="Subscription limits" width="672">
</p>

The limits show the last value each tool reported. Hover over a number to see when it was recorded. Where the values come from is described in [features.md](features.md).

For app-managed standalone servers, use [Desktop settings → Updates](desktop.md#web-and-windows-app-updates). The following banners apply to servers running from source.

When the installed and running versions differ, a banner on the server PC shows the next step. The running version is on the left and the version in the installation folder is on the right.

Choose **Apply live** and confirm to check the files. Compatible changes take effect while work continues.

<p align="center">
  <img src="../images/en/dark/chat-update-pending.png" alt="Running and installed versions with the Apply live button" width="100%">
</p>

When **Apply UI only** appears, you can use the compatible UI before restarting the server. Confirm and choose **⟳ Refresh**. Apply the remaining server changes separately. If a restart is required, wait for work to finish.

<p align="center">
  <img src="../images/en/dark/chat-update-window.png" alt="Apply UI only button while a server restart is pending" width="100%">
</p>

If you see **Restart server**, let running and queued work finish first. The banner stays visible if a restart is refused. If the check fails, finish copying or correcting the files and try again.

<p align="center">
  <img src="../images/en/dark/chat-update-restart.png" alt="A reminder to restart the server after work finishes" width="100%">
</p>

If validation fails, the error appears below the button. The option to try again stays visible after the message disappears.

<p align="center">
  <img src="../images/en/dark/chat-update-retry.png" alt="Validation error below the Apply live button" width="100%">
</p>

Once the server has applied the update, choose **⟳ Refresh** to keep your draft, attachments, conversation, recipient and permission mode. This button also works on other devices. [Updating the server](operations.md#apply-live)

<p align="center">
  <img src="../images/en/dark/chat-update-ready.png" alt="Refresh in an open window after applying a new version" width="100%">
</p>

### Conversation list

<p align="center">
  <img src="../images/en/dark/chat-conv-list.png" alt="Conversation list" width="300">
</p>

- **＋ New conversation** opens the composer right away. Both new conversation buttons work the same way. The first message waits for the server to confirm a fresh session for this folder. If that step fails, your draft and attachments stay in the composer. Press **Send** to retry. Switching conversations while that confirmation is pending cancels the unsent request and keeps its draft. On smaller screens with limited processing power or memory, the sidebar closes immediately when you start a conversation so you can see the input field.
- **Find a conversation** searches by title, folder and session id (Ctrl+K).
- Conversations are grouped into **Pinned**, **Today**, **Yesterday**, **Last 7 days**, **Last 30 days** and **Older**.
- Each row shows the model tags (Claude, Codex, Antigravity), the name, the role, the first request, the ⌂ folder, the last time, the number of records, **Cross-conversation** (two or more models) and **Made in this window**.
- A conversation that is producing an answer has a moving dot before its name. Answers you have not seen yet are counted with a number, and **Mark all read** clears them.

<p align="center">
  <img src="../images/en/dark/chat-conv-list-search.png" alt="Finding a conversation and hidden conversations" width="299">
</p>

When you turn on **Hidden conversations**, the conversations you hid from the list appear again, marked **(hidden)**.

<p align="center">
  <img src="../images/en/dark/chat-conv-menu.png" alt="The ⋮ menu of a conversation row" width="393">
</p>

When you hover over a row, ✎ (rename), ⤒ (pin), ⊖ (hide) and ⋮ appear at its bottom right. On the selected conversation's row these buttons are always visible. ⋮ holds **Work history of this conversation**, **Changes per turn (diff)**, rename, pin and hide, and at the very end, below a line, a red **Delete conversation** (it opens a [confirmation dialog](#confirmation-and-text-input-dialogs); what goes and what stays is in [features.md](features.md#311-deleting-a-conversation)).

<p align="center">
  <img src="../images/en/dark/chat-child-sessions.png" alt="Helper sessions: &quot;3 helper sessions&quot; unfolded under a conversation row" width="299">
</p>

If a model started sessions of its own in this conversation (helper sessions), a line **▶ n helper sessions** is added below the conversation row. Codex's helper threads and Claude's subagents are listed there, and a Claude subagent's row carries a line in Claude's colour on the left. Click it to unfold one row per helper session; a session started by a Codex helper session is indented one step. Click a name to open that session's work log in the panel on the right; its row is then marked like a chosen conversation. Reloading the page folds the list again.

<p align="center">
  <img src="../images/en/dark/chat-child-log.png" alt="Helper session work log panel" width="464">
</p>

The work log panel: **(name) · Work log** and **Close** at the top, **Helper session of (conversation name)** below, and who it is and what it used (for a Codex helper thread the model and the last running token total; for a Claude subagent, as in the picture below, its kind, model, status, time taken, tool uses and the tokens of all its calls). The step rows look like the steps of an answer card, each with its time (a failed command has a red ✕). Click a row to unfold it. At the bottom are **N work records** and **Refresh** (**Show next records** when more records are left to read). While the panel is open it reads new records every 5 seconds; closing it or opening another panel stops that. Details are in [features.md](features.md#31-conversation-list).

<p align="center">
  <img src="../images/en/dark/chat-child-log-claude.png" alt="A Claude subagent's work log: kind, model, status and the tokens of all its calls, then its task, what it said and its tool calls" width="464">
</p>

A Claude subagent's work log shows its task (**Delegated task · …**), what the agent said and its tool calls (a failure with a red ✕), one row each with the time. Its thinking and the tools' output are not shown.

### The selected conversation's bar and Conversation ▾

<p align="center">
  <img src="../images/en/dark/chat-banner.png" alt="The selected conversation's bar" width="100%">
</p>

When you select a conversation, this bar sits at the very top of the conversation area (right below the top bar, above the records) and stays in place while you scroll the records. Other documents call this bar the banner above the conversation, the header strip or the header row. It shows the model tags and the name, the folder, the number of sessions and the first request, and how the model now receiving requests continues this conversation (for example, for a different model: "… **reads this conversation and answers in it (cross-conversation)**").

- **Auto review**: has another model review each answer when it finishes (Off · Codex reviews · Claude reviews · Antigravity reviews · Claude and Codex review each other).
- **✕ Show all**: clears the selection and shows the records of all conversations.

<p align="center">
  <img src="../images/en/dark/chat-banner-menu.png" alt="Conversation ▾" width="100%">
</p>

What is in **Conversation ▾**: rename, work history, pin, hide, export (.md), summarize, Snapshots, review settings, Fork, Forward, Role, Projects, and under **Open elsewhere**: **Claude in terminal**, **Codex in terminal**, **Antigravity in terminal**, **Hand over to Claude app** (or **Open in Claude app**) and **Open in Codex app**, and at the bottom, below a line, a red **Delete conversation**. Only the items for the models in the conversation are shown. At phone width the Auto review choice also moves into this menu. The menu opens to at most 72% of the screen height (560 px at most) and scrolls inside when it is longer. In the two-model conversation above you have to scroll down to see **Delete conversation** (the picture was taken with this limit lifted to show every item).
What each item does is described in [features.md](features.md).

### Composer

<p align="center">
  <img src="../images/en/dark/chat-composer.png" alt="Composer" width="100%">
</p>

At 641 px and wider, the part above the input box is always two lines, whatever model is picked. Switching models therefore never changes the composer's height, and the conversation above does not jump.

- **First line · receiving model tabs**: **Claude**, **GPT (Codex)**, **Antigravity**, **Multiple models**. The picked tab has dark text on that model's colour (Claude orange, Codex teal, Antigravity violet); **Multiple models** uses the accent colour. The **Antigravity** tab does not hide even when the agy CLI is not installed (in that case it is left out only of the **Multiple models** choice, of **Ask … to review** in the answer's ⋯ menu, and of the per-model defaults in ⚙ Settings).
- **Right of the first line · permission and Options ▾**: the permissions are **Safe · asks first**, **Auto · reviews risky steps**, **Bypass · never asks**, **Read-only** and **Plan only**. With Bypass chosen the box turns red. What each changes is in [permissions.md](permissions.md). **Options ▾** holds Snapshots and Debate mode (screenshot below).
- **Second line · the model row**: the model and effort pickers. Left at **Default**, the per-model defaults in ⚙ Settings are used. There are no **Model** or **Effort** labels beside them (hover to see the current choice, such as **Model · Opus …**). With Claude picked, a **↯ Ultracode** button sits right after the effort picker. Each press turns it on or off; when on it is filled with Claude's colour. A Claude request sent with it on allows the multi-agent workflow and uses a lot of the limit. When the row is short of room the button keeps only ↯. Under **Multiple models** the row becomes one button per model (below).
- **Target conversation**: tells you which conversation this request goes into.
- **Buttons below the input box**: ＋ attach (pasting and drag-and-drop also work), ⇢ to another conversation, ◉ voice input (only in browsers that support it), **Permission · folder ▾** (phone width only; expands the folded rows), the context usage button (below), **Send**. While work is running, **Stop all** appears.
- **Folder row**: ⌂ working folder (absolute path), **Continue** (send as a continuation of this folder's previous session), the session to continue, **New conversation**, **Instructions** (**Instructions on** while fixed instructions are being added).

<p align="center">
  <img src="../images/en/dark/chat-mode-list.png" alt="The four choices of the Permission box" width="100%">
</p>

The four choices of **Permission**. An expanded select list does not show up in screenshots, so for this screenshot only, the select box was turned into a list.

<p align="center">
  <img src="../images/en/dark/chat-composer-attach.png" alt="Attached files" width="100%">
</p>

The picture and CSV have finished uploading. The 32 MiB file archive.bin is at 50%. Click **✕** beside the progress to cancel that transfer, or beside a completed file to remove it from the draft. Scroll the list to see more files. The send button becomes available when uploads finish.

<p align="center">
  <img src="../images/en/dark/chat-composer-options.png" alt="Options ▾" width="100%">
</p>

**Options ▾** holds **Snapshots** (this folder's pre-turn states and revert) and **Debate mode** (two models take turns on the topic you typed).

<p align="center">
  <img src="../images/en/dark/chat-composer-multi.png" alt="The composer with Multiple models chosen: the model tabs on the first line, one button per model and ↯ Ultracode on the second" width="100%">
</p>

Press **Multiple models** and the model tabs on the first line become toggles. A tab that is in gets a ✓ and its model's colour, and each press puts the model in or takes it out. At least two are needed, so taking one out of two turns **Multiple models** off and only the remaining model receives. The second line shows one **■ model name · effort ▾** button for each model that is in. The ■ is the model's colour, and the buttons are in the same order as the tabs above. A long model name is cut short; hover to see the company, model and effort in full. With Claude in, **↯ Ultracode** follows Claude's button. The same request goes into one conversation and each model answers.

<p align="center">
  <img src="../images/en/dark/chat-composer-multi-menu.png" alt="GPT-6.3-Astra and persistent selected in the Codex menu under Multiple models" width="100%">
</p>

A model's button opens its menu upward. The picture shows **GPT-6.3-Astra** with **persistent** selected in the Codex menu. A choice shows on the button at once, and this browser remembers it per model.

**Context usage**

<p align="center">
  <img src="../images/en/dark/chat-context-usage.png" alt="Context usage opened: a row each for Claude, Codex and Antigravity with the model, a bar with the new-session tick, … % used (… of … tokens) and when it was measured" width="100%">
</p>

The small button with a bar and a percent (for example **23%**) in the row under the input box shows how full the context window of the receiving model's session is in the selected conversation. Under **Multiple models** it shows the highest of the models that are in; with no session of that model yet (a new conversation, for example) it shows **—**. When usage reaches **New session threshold** in ⚙ Settings, the button turns warning yellow, and hovering shows **Past the new-session mark (200k tokens): the next turn goes on in a new session**.

Click the button to open its menu. On phones, the menu stays on screen when the last job ends and **Stop all** disappears. The head says **Context usage** and **tick = new session at 200k tokens**; below that each company has a row with its name and model, the **estimate** and **In progress** marks and the time it was measured, a bar in the model's colour (the bright upright tick is the new-session threshold), and **23% used (46k of 200k tokens)**. Where the values come from and what they mean is in [context usage in features.md](features.md#111-context-usage).

<p align="center">
  <img src="../images/en/dark/chat-debate.png" alt="Debate mode" width="100%">
</p>

When you turn on Debate mode, a debate row appears above the composer. Choose **Speaks first**, **Opponent**, the number of **Back-and-forth** rounds, **Mode** (Rebut and verify / Cooperate and complement) and **Tool** (Talk only / Read allowed / Work allowed), then press **Start debate** with the text in the input box as the topic. The total number of turns and the conversation it will continue are shown in the row.

<p align="center">
  <img src="../images/en/dark/chat-new.png" alt="New conversation" width="100%">
</p>

When you press **＋ New conversation**, a new-conversation guide appears in the conversation area. The folder row shows the project the new conversation will belong to (…), and you can click it to change it. If a conversation of another project is using the same folder, a warning and **Create a new folder** appear below it. For projects, see [projects.md](projects.md).

<p align="center">
  <img src="../images/en/dark/chat-new-project.png" alt="The folder warning after choosing another project for a new conversation" width="100%">
</p>

Clicking **… ▾** opens the **Project of the new conversation** menu (by folder, list of projects). The screenshot shows the folder warning after another project was chosen.

### Cards in the conversation area

**Request card**

<p align="center">
  <img src="../images/en/dark/chat-card-user.png" alt="Request card" width="701">
</p>

The request card on the right shows the sender, receiving model and time. Direct input shows **User → Claude**. A lead’s task shows **AI assignment · Claude #1 → Codex**. The card also indicates Ultracode when enabled. Use ⧉ to copy the content or ⋯ to open the turn menu.

**Answer card and the ⋯ menu**

<p align="center">
  <img src="../images/en/dark/chat-card-answer-menu.png" alt="Answer card and the ⋯ menu" width="100%">
</p>

The ⋯ menu of an answer card holds **Ask (another model) to review**, **Copy session ID** (copies only a reference to the session, in the form `Claude session <ID>`), **In terminal**, **Changed files**, **Revert**, **Fork here**, **To another conversation**, **Reuse the same request** and **Work history** (a request card has **Put back in the input box**). In the all view with no conversation selected, **Select this conversation** also appears. Long answers are folded, and **Show all** expands them.

**Steps**

<p align="center">
  <img src="../images/en/dark/chat-steps-closed.png" alt="Steps folded" width="100%">
</p>

The answer card of a turn sent from this window has a **▶ Steps · …** row at the top, with the number of steps and the time taken. The **Changed files** row at the bottom lists the files changed in that turn and a **Work history ↗** link.

While a turn runs with its steps unfolded, the step list follows new steps down to the bottom. While you scroll the step list or the conversation up to read earlier parts, new steps and text do not pull you down. Scroll back to the bottom, or press **N new ↓** (when new records arrived) or **↓ To bottom** (when you are far up) at the lower right of the conversation area, and it follows again. Only your own scrolling changes whether it follows.

<p align="center">
  <img src="../images/en/dark/chat-steps-open.png" alt="Steps expanded" width="100%">
</p>

The range picker appears after 100 steps. Press **Last** to follow new steps. If you select an earlier range during a turn, new steps leave your page in place.

<p align="center">
  <img src="../images/en/dark/chat-steps-pages.png" alt="Last three steps of a 503-step reply" width="100%">
</p>

Click it and the steps unfold one line each. The symbol in front is the kind: ✻ thinking, ❝ interim message, ❯ command, ▤ read, ⌕ search, ✎ edit, ◎ web, ⑂ subagent, ⇄ link (window tool), ⚙ other tool, ✕ failure, ■ stopped. Click a line to see its full content. A command row of a Codex turn ends with a ▤ button (when the server has that command's output); press it and the command's live output opens in the side pane as a read-only **Output: …** tab ([side pane](side-pane.md#the-output-of-commands-codex-runs)). The header row adds counts by kind (2 commands · 1 read · …) and the number of failures. The full input passed to a tool and the full output it returned are in **Steps** in the [work record](#what-you-see-inside-a-turn-card).

<p align="center">
  <img src="../images/en/dark/chat-steps-subagent.png" alt="Steps with a subagent row opened" width="100%">
</p>

When Claude uses a subagent, the call becomes one row **⑂ Subagent · (description)** that ends with the status, time taken, tool uses and tokens Claude Code reported. Click the row and the steps the agent took itself unfold inside a dashed line. The counts in the header row cover only the steps the turn took itself. Details are in [features.md](features.md#51-progress-card-and-steps).

<p align="center">
  <img src="../images/en/dark/side-pane-diff.png" alt="The Change view of the side pane, opened from Changed files" width="464">
</p>

Click a file name in **Changed files** and a tab for that file opens in the [side pane](side-pane.md) on the right, showing the turn's change (removed lines red, added lines green). The tab's **Raw** shows the file as it is now, and **Open large in the work record ↗** opens the work record screen. File links in an answer open in the side pane too.

**Running card**

<p align="center">
  <img src="../images/en/dark/chat-card-running.png" alt="Running card" width="100%">
</p>

While an answer is being produced, the card header shows **(model) · Ns in progress**, with marks such as the folder, the model, instructions and role, and a **Stop** button. Expand the **Working · …** row to see the steps so far; what the model is doing now appears at the end of the row. When a request waits for the same model in the same conversation or session, **Run now** stops that earlier turn and starts the new request.

**New conversation waiting for a slot**

<p align="center">
  <img src="../images/en/dark/chat-queue-limit.png" alt="Claude card in a new conversation showing the queue position, automatic start message and Concurrency settings button" width="100%">
</p>

If other conversations are using all slots for the model, the card shows your request’s position in the queue. It starts automatically when a slot opens. The send button reads **Waiting** while the input is empty. Open **Concurrency settings** to choose 1–4 slots or **Unlimited**. **Stop** on the card cancels only this queued request.

**Finished turns: done, stopped, failed**

A turn ends in one of three ways. A finished card does not stay at the bottom; it sits right under its own request card, in time order.

- **Done**: when the answer reaches the shared record, the running card turns into a record card (answer card). If no record has come 8 seconds after the end, the running card's header gets **· record pending** until the record arrives and the record card takes its place. This message appears only on a turn that succeeded.
- **■ Stopped** (grey): a turn stopped with **Stop** or **Stop all**, a turn cut off to make way for a new request (**Run now**, Ctrl+Enter), or a turn cancelled in the queue. The card's left line is dim grey, its header says **■ Stopped**, and a reason line (for example **Stopped by the user**, **Stopped: replaced by a new request**, **Cancelled while queued**) sits at the bottom. The reason line is a fixed phrase in the current window language. The answer text and steps that came before the stop stay.
- **✕ Failed** (red): a turn that ended with an error or a timeout. The left line is red, the header says **✕ Failed**, and a **⚠ error message** sits at the bottom. The error message is the text the CLI or the server left, as it is. Steps that failed are marked ✕.

A turn that moved to a new session, or the first turn of a new conversation, that stopped or failed without an answer still shows its request and card in place after a reload or a server restart. Such a new conversation is listed under its request text as its title.

<p align="center">
  <img src="../images/en/dark/chat-card-stopped.png" alt="A stopped card: ■ Stopped, the answer text up to the stop, the reason line" width="100%">
</p>

<p align="center">
  <img src="../images/en/dark/chat-card-failed.png" alt="A failed card: ✕ Failed, the ⚠ error message, the failed command in the unfolded steps" width="100%">
</p>

The server keeps stopped and failed turns in its turn record, so after a reload, or in a window on another device, they are drawn again in the same place with the same mark. When the turn's request is not in the shared record yet (the CLIs write a stopped request only when their next turn finishes), the card draws the request card with it. This is the same with a conversation selected and in **Show all**; in **Show all** a finished card carries `⌂ project` like the other cards. **Reuse the same request** in the card's header puts that request in the input box so you can change it and send it again, and ⧉ and ⋯ work as on other cards.

When a turn ends, the browser notification's title also says **Claude Done**, **Claude Stopped** or **Claude Failed** ([features.md](features.md#132-browser-notifications)).

**Send messages between models**

<p align="center">
  <img src="../images/en/dark/chat-notes.png" alt="Two AI notes folded into one line between the request and replies" width="100%">
</p>

Both running cards show **Send** rows for questions between models, relayed requests and lead guidance. You can read the original text before the reply arrives. AI notes appear on the receiving card. Each row identifies the sender, message type, number and recipient. Choose **Show full text** to expand a long message.

Each reply is indented directly below the question or instruction with the same number, even if other messages arrived in between. Compare the two running cards in the [lead mode example](lead-mode.md#following-and-stopping-work). Delivery failures appear in the activity log.

New **Send** messages stay at the bottom of the card until the next step starts. They then move just above that step in the **Working** list. A late reply brings the original question or instruction back to the bottom. The pair moves into the list in order of reply time at the next step. While work continues, text you opened with **Show full text** stays in place until you collapse it.

<p align="center">
  <img src="../images/en/dark/chat-send-earlier.png" alt="The lead’s guidance and the worker’s reply appear just above the next command" width="100%">
</p>

Expand **Steps** after the turn to review exchanges and notes. The header counts messages separately from commands. If the matching turn is missing or has yet to load, select the **Send** line shown below to read the messages. When two conversations exchange messages, you can read the pair in either conversation.

<p align="center">
  <img src="../images/en/dark/chat-send-folded.png" alt="One question and two instructions with replies folded into a single Send line" width="100%">
</p>

On a phone, tap **Send** to expand the same pairs. Searching the conversation automatically expands matching groups.

<p align="center">
  <img src="../images/en/dark/chat-send-mobile.png" alt="Expanded Send history on a phone with each reply below the corresponding question or instruction" width="360">
</p>

<p align="center">
  <img src="../images/en/dark/chat-note-received.png" alt="An AI note left by Claude in another conversation" width="100%">
</p>

If no turn receives an [AI note](agent-tools.md#leave_note), the conversation keeps one copy for the next turn. The row shows the conversation name as the destination.

**Answers from several models**

<p align="center">
  <img src="../images/en/dark/chat-multi-answers.png" alt="Answers from several models side by side" width="100%">
</p>

When you send one request to several models, there is one request card (**User → Claude · Codex · Antigravity**) and the answers are placed side by side as **N answers to the same request**. Switch with **☰ Stack vertically** and **⇄ Side by side** (remembered on this device).

**Direct input and AI assignments**

<p align="center">
  <img src="../images/en/dark/chat-delegation.png" alt="Delegation request and result" width="100%">
</p>

| Entry point | Sender on the card or Send row |
|---|---|
| Select Codex in the composer and send | **User → Codex** |
| Forward directly to a conversation in the window | **User forward → Claude** |
| Claude assigns its first task to Codex in Lead mode | **AI assignment · Claude #1 → Codex** |
| Antigravity relays the user’s words to Claude, the lead | **Antigravity · User request relayed #13 → Claude** |
| The lead sends guidance to worker 1 | **Claude · Lead guidance #14 → Codex #1** |
| Worker 1 replies | **Codex #1 · Answer #14 → Claude** |
| Reference material left with `leave_note` | **Claude · AI Note → README install guide** |

Direct requests and new assignments have request cards. Messages to running models use **Send** rows with just the message body. Identical text from different senders stays separate. Older records can show a partial label such as **AI assignment → Codex** when the sender is unknown.

<p align="center">
  <img src="../images/en/dark/chat-relay.png" alt="Send history grouping a relayed request, lead guidance and a question with their replies" width="100%">
</p>

**Automatic review**

<p align="center">
  <img src="../images/en/dark/chat-review.png" alt="Automatic review turn" width="100%">
</p>

In a conversation with Auto review on, a **Auto review → (reviewer)** request and the review answer are attached each time an answer finishes. The review prompt and the reviewer are set in the [review settings panel](#drawer-panels).

### Notices and questions for you

<p align="center">
  <img src="../images/en/dark/chat-user-choice.png" alt="A Send row in the running turn, a question with choices and a notice above the composer" width="100%">
</p>

**Notice** shows an update while work continues. Close it with × at any time. For **Question for you**, check the model and conversation at the top. Click the heading to collapse it.

<p align="center">
  <img src="../images/en/dark/chat-user-choice-mobile.png" alt="Two touch targets and a text field on a phone" width="390">
</p>

- For one single-choice question, tap or click an option to send it immediately.
- For several questions or a multiple-selection question, choose your answers and press **Send answer**. You can type a custom response when a text box is available.
- Choose **Skip** to leave a question unanswered. Refreshing restores open questions. Once another window has answered or the turn ends, the question closes. Answers leave tool permissions unchanged.

### Approval cards

When a turn with the **Safe** permission tries to do something that needs permission, a yellow **⚠ Approval request · (model)** card appears below the conversation area. If you do not answer within 10 minutes, it is declined. The detailed rules are in [permissions.md](permissions.md).

<p align="center">
  <img src="../images/en/dark/chat-live-approval.png" alt="A running turn and its approval card" width="100%">
</p>

While waiting for approval, that turn's progress card stays **In progress**, and the approval card is attached below it.

<p align="center">
  <img src="../images/en/dark/chat-approval-command.png" alt="Command approval card" width="100%">
</p>

Command approval card: the tool it wants to run (Bash here) and the command, **Show full input**, and **Allow** · **Keep allowing this tool for this task** · **Decline**.

When a model is about to run or type a command in a side pane terminal, a card of the same shape named **Run in terminal** shows the command and folder; when it is about to open a site the turn has not opened before in the side pane browser, an **Open browser** card shows the site and address ([permissions.md](permissions.md)).

<p align="center">
  <img src="../images/en/dark/chat-approval-settings.png" alt="Settings change approval card" width="100%">
</p>

The **Change setting** card: appears when a model tries to change a window setting. It shows the setting to change and the values before and after. The settings a model can change are listed in [agent-settings.md](agent-settings.md).

<p align="center">
  <img src="../images/en/dark/chat-approval-merge.png" alt="Branch merge approval card" width="100%">
</p>

The **Merge branch** card: appears when a model tries to merge what it changed on a work branch into the project folder. It shows which branch is merged into which folder, the files that change, and whether test, security or configuration files are included.

When Codex asks through the app server, a card appears with its own answers for each question (file changes, running outside the sandbox, extra permissions and so on). **Always allow** appears only in windows opened on this PC. An answered card shows the result (✓/✕) for a few seconds and then disappears.

### Drawer panels

Panels open in the drawer on the right, one at a time, and close with each panel's **Close**. At phone width they cover the whole screen.

| Panel | Opened from | What it does | Details |
|---|---|---|---|
| Side pane | **Tools ▾**, a file link in an answer, a file name under **Changed files**, ▤ in the steps, a model's terminal or browser tool | Shows, as tabs, a file's text, preview or picture and the turn's change, terminals, the output of Codex's commands, and browser pages | [side-pane.md](side-pane.md) |
| ⚙ Settings | ⚙ in the top bar | Language, per-model defaults, choices when the window first opens, behaviour, limits on forwarding and delegation between models, commit credit, side pane, this device | [settings.md](settings.md) |
| Usage | **Tools ▾**, the limits display | Subscription limits, turns and tokens, API-equivalent cost, turns per day, totals per model | [features.md](features.md) |
| AI accounts | **Tools ▾**, ⚙ Settings | Choose Claude and Codex accounts per chat or save names and switch Google accounts for Antigravity | [settings.md](settings.md#ai-accounts) |
| Schedules | **Tools ▾** | Running instructions at set times, daily digest | [features.md](features.md) |
| Teams | **Tools ▾** | Splits one task among a group of conversations that have roles | [features.md](features.md) |
| Projects | **Tools ▾**, **Conversation ▾** | Folder groups, project per conversation, memory folder clashes | [projects.md](projects.md) |
| Codex approvals | **Tools ▾** | Whether to get Codex approvals as cards, always-allowed items | [permissions.md](permissions.md) |
| Access | **Tools ▾** | Password for other devices, login management | [security.md](security.md) |
| Fixed instructions | **Instructions** in the folder row | Global and per-folder instructions put before every request | [features.md](features.md) |
| Snapshots | **Options ▾**, **Conversation ▾** | List of pre-turn states and revert | [features.md](features.md) |
| Auto review settings | **Conversation ▾** → **Review settings** | Review permission, models and prompt | [features.md](features.md) |
| Forward to another conversation | ⇢ button, the answer's ⋯ menu, **Conversation ▾** → **Forward** | Sends content and an instruction to another conversation as a new turn | [features.md](features.md) |
| Role | **Conversation ▾** → **Role** | The conversation's role name and role instructions | [features.md](features.md) |
| Helper session work log | A helper session's name below a conversation row | The work steps and token use of a Codex helper thread or a Claude subagent, read again every 5 seconds | [features.md](features.md#31-conversation-list) |

**[AI accounts](settings.md#ai-accounts)** lets you add Claude and Codex logins and choose one for each conversation. For Antigravity, choose **Save current account** to give a login a name, then **Sign in with another account** to switch. Each execution PC uses one active account at a time. Google sign-in is required when switching.

<p align="center">
  <img src="../images/en/dark/chat-panel-settings.png" alt="⚙ Settings with Concurrent runs set to Unlimited" width="464">
</p>

⚙ Settings: **Language** (Auto, 한국어, English), **Per-model defaults** (model and effort for Claude, Codex and Antigravity), **When the window first opens** (receiving model, permission, working folder), **Behaviour** (**Name untitled chats**, concurrent runs, new session threshold), **Forwarding and delegation between models** (depth limit, times per turn, 5-hour and weekly limit % to keep), **Commit credit** (author, credit the model as co-author, commit owner), **Side pane** (**Allow terminal input from other devices**, **Allow driving the browser from other devices**; shown only when this PC has the feature), **This device** (**Notify with a sound and a notification when a turn finishes**). Changes are saved immediately. Only **This device** is saved in this browser; everything else is saved on the server.

<p align="center">
  <img src="../images/en/dark/chat-panel-settings-lang.png" alt="⚙ Settings · language" width="460">
</p>

The **Language** row at the top of the panel. **Auto** follows the language of the computer the server runs on. The value you choose is saved on the server and applies to every device, and only the screen and the server's messages change. The text sent to the models and the conversation contents stay as they are.

Under **Behaviour** → **Concurrent runs**, choose 1–4 jobs per model or **Unlimited**. The default is 3. Selecting **Unlimited**, as shown above, lets requests waiting for capacity start while other conversations keep running. The same model still handles requests in the same conversation or session one at a time.

<p align="center">
  <img src="../images/en/dark/chat-panel-settings-commit.png" alt="⚙ Settings · commit credit" width="460">
</p>

The **Commit credit** group. In **Author** you choose whether commits are authored by you (the model as co-author, the default) or by the model (you as committer and co-author), and you set **Credit the model as co-author** and **Commit owner** (empty means the repository's git settings). The same settings apply whichever model you use. Details are in [projects.md](projects.md).

<p align="center">
  <img src="../images/en/dark/chat-panel-usage.png" alt="Usage" width="464">
</p>

**Usage** opens with the latest subscription limits and usage reported by each tool. Scroll down to compare today, the last seven days and all time, followed by estimated API costs for the past week. **Date range ↓** takes you straight to the date controls below. This example shows two dates applied with **Daily tokens and API estimates** expanded.

<p align="center">
  <img src="../images/en/dark/chat-usage-models.png" alt="Estimated costs for Orchestrator planners and the main and subagent rows of Opus 5.6" width="460">
</p>

Under **By model**, each Orchestrator name identifies the planner used for pricing. In this example, the main Opus 5.6 conversation costs $0.40 and its subagents cost $0.96, for a total of $1.36.

<p align="center">
  <img src="../images/en/dark/chat-panel-schedule.png" alt="Schedules" width="464">
</p>

Schedules: at the top, **Daily digest** (summarizes the records of the last 24 hours; **Save**, **Make now**); below it, the list of schedules (time, days, model, folder, conversation mode; **Turn off**, **Run now**, **Edit**, **Delete**) and **New schedule**. Times are Korea time, and schedules run only while the server is on.

<p align="center">
  <img src="../images/en/dark/chat-panel-team.png" alt="Teams" width="464">
</p>

Teams: the list of teams (how it runs, wrap-up step, member conversations and their roles; **Run**, **Edit**, **Delete**) and **New team**.

<p align="center">
  <img src="../images/en/dark/chat-panel-projects.png" alt="Projects" width="464">
</p>

Projects: the project setting of the **Selected conversation** (when opened with a conversation selected), the list of projects (name, id, number of conversations, folders and their roles; **Rename**, **Parent**, **Add folder**, **Delete**, **Remove**), and **New project**. If any folders share a Claude memory folder, a ⚠ warning appears.

<p align="center">
  <img src="../images/en/dark/chat-panel-projects-clash.png" alt="Projects · memory folder warning" width="470">
</p>

The warning appears below the panel's guide text and shows the overlapping folders, their projects, and the name of the shared memory folder.

<p align="center">
  <img src="../images/en/dark/chat-panel-codex.png" alt="Codex approvals" width="464">
</p>

Codex approvals: **When Codex asks for approval** (Show a card in this window / Decline without asking (old behaviour)) and the **Always allowed** list.

<p align="center">
  <img src="../images/en/dark/chat-panel-access.png" alt="Access panel with the password file method, Apply live and Restart server" width="464">
</p>

The password file method shows the password and **Copy**, the number of signed-in devices, the password file location and the local network address (with `--lan`). **Apply live**, **Apply UI only** and **Restart server** appear next to **Make a new password (signs out every device)**.

<p align="center">
  <img src="../images/en/dark/chat-panel-access-hash.png" alt="Apply live in the Access panel on this PC with the hash method" width="464">
</p>

The hash method lets you change your password, issue an emergency recovery code and **Sign out all other devices**. On this PC, **Apply live** and **Apply UI only** appear next to the sign-out button. With either method, click **Apply live** and confirm to apply compatible changes to new requests and newly started turns while existing jobs continue. See [Operations and troubleshooting](operations.md) for details. For app-managed standalone servers, use [Desktop settings → Updates](desktop.md#web-and-windows-app-updates).

<p align="center">
  <img src="../images/en/dark/chat-panel-instructions.png" alt="Fixed instructions" width="464">
</p>

Fixed instructions: **Apply to every folder (global)**, **This folder only** (each with on/off, which models it applies to, and save), the **Folders with instructions** list, and **What is actually added in this folder now**. The shared record keeps only the request body.

<p align="center">
  <img src="../images/en/dark/chat-panel-snapshots.png" alt="Snapshots" width="464">
</p>

Snapshots: the folder, the **Automatic snapshot before each turn** switch, **Snapshot now**, and the state saved for each turn (time, model, request, **Revert**). **Same as the previous one** marks a snapshot in which nothing had changed.

<p align="center">
  <img src="../images/en/dark/chat-panel-review.png" alt="Auto review settings" width="464">
</p>

Auto review settings: **Review permission** (read-only by default), model and effort for each reviewing model, **Review prompt** (shared by all conversations; `{who}` is replaced by the name of the model that answered), and **Save**.

<p align="center">
  <img src="../images/en/dark/chat-panel-relay.png" alt="Forward to another conversation" width="464">
</p>

Forward to another conversation: **Choose the receiving conversation** (search and list), **Instruction**, **Receiving model**, **Permission**, **Send**. The receiving conversation's record shows it as forwarded from another conversation.

<p align="center">
  <img src="../images/en/dark/chat-panel-role.png" alt="Role" width="464">
</p>

Role: the **Role name** and role instructions, **Save** and **Clear role**. A role note is put before every request sent to this conversation, and team runs show the conversation under this name.

### Confirmation and text input dialogs

<p align="center">
  <img src="../images/en/dark/chat-dialog-confirm.png" alt="Confirmation dialog" width="480">
</p>

Before things that are a hassle to undo, such as setting a conversation's project, registering a folder or deleting a project, a dialog asks once more. Press **Cancel** or **Continue**. Esc cancels and Enter continues.

<p align="center">
  <img src="../images/en/dark/chat-dialog-delete.png" alt="Delete conversation dialog" width="480">
</p>

The dialog of **Delete conversation** says what goes and what stays, and its **Delete** button is red. In this dialog the focus starts on **Cancel**, so Enter and Esc cancel. Enter deletes only after you move the focus to **Delete**.

<p align="center">
  <img src="../images/en/dark/chat-dialog-text.png" alt="Text input dialog" width="480">
</p>

A dialog that takes text, such as renaming or naming a new project. **Cancel** or **OK** (Enter).

### Phone width

<p align="center">
  <img src="../images/en/dark/chat-mobile.png" alt="Chat window at phone width: ☰, the conversation, and a composer showing the model tabs and the model row" width="375">
</p>

When the window is narrow (640px or less), the conversation list opens and closes with ☰. The top bar grows taller for fingers (44 px) and hides the title text. The selected conversation's bar keeps only the name, **Conversation ▾** and ✕.

The composer always shows the model tabs and the model row (model, effort and ↯ Ultracode, or the per-model buttons of **Multiple models**); permission, **Options ▾** and the folder row are folded. The per-model buttons share the row's width equally and show just **■ model name ▾** (the effort is in the button's menu and its tooltip, and a button left on the default model shows only the model name), so that the names still show with three models in. Ultracode shows only ↯, and the **Permission · folder ▾** button shrinks too when the row is narrow. The context usage button shows the percent without its bar. Pickers and the input box use 16 px text, so an iPhone does not zoom in while you type.

<p align="center">
  <img src="../images/en/dark/chat-mobile-config.png" alt="Phone width · permission and folder expanded" width="375">
</p>

Press **Permission · folder ▾** and the folded rows (permission, **Options ▾**, folder row) unfold.

<p align="center">
  <img src="../images/en/dark/chat-mobile-list.png" alt="Phone width · conversation list" width="375">
</p>

<p align="center">
  <img src="../images/en/dark/chat-mobile-panel.png" alt="Phone width · panel" width="375">
</p>

At phone width, panels cover the whole screen. So does the [side pane](side-pane.md#width-wide-view-phone). On a phone the side pane's terminals and browser tabs are view only by default ([On another device](side-pane.md#on-another-device)).

### What the chat window does not show

- **Steps exist only for turns sent from this window.** Turns sent directly from a terminal or a desktop app show only the record (request and answer), with no steps row. In the **Show all** view with no conversation selected, only stopped and failed cards get a steps row; the answer cards of finished turns do not.
- **Changed files are also recorded only for turns sent from this window.** When there is no record, it says "**No file changes were recorded for this turn (only turns sent from this window are recorded).**" **Revert** also works only for turns sent from this window.
- **A subagent's steps are grouped only in the chat window's steps.** In **Steps** of the [work record](#what-you-see-inside-a-turn-card) a subagent's tool calls come in order among the turn's other tool calls. Turns that ended before 1.6.0 are not grouped in the chat window either.
- **Stopped and failed cards also exist only for turns sent from this window.** Only the turns the server ran have their way of ending recorded, so a turn stopped or failed in a terminal or a desktop app shows only what its record holds (request and answer). The running card (**Ns in progress**) exists only while the turn runs; when it ends it becomes one of the three kinds above.
- **Snapshots** pile up only when **Automatic snapshot before each turn** is on and the turn has a permission that can change files (Safe or Auto).
- The expanded lists of native select boxes (model, effort, permission and so on) do not appear in the screenshots above (only the **Permission** choices screenshot turned the box into a list).

## Login screen

Address `/login`. When a device other than this PC first opens `/`, it is sent to this screen.

<p align="center">
  <img src="../images/en/dark/login.png" alt="Login screen" width="460">
</p>

Enter the password and press **Sign in**, and the login lasts 30 days. After 10 wrong attempts that address is locked for 15 minutes. With the hashed password method there is also a **Forgot the password? Reset it with a recovery code** link. The login screen has the same look as the chat window. Details are in [security.md](security.md).

<p align="center">
  <img src="../images/en/dark/login-hash.png" alt="Login screen · hashed method" width="460">
</p>

## Work record

Address `/versions`. Open it from **Tools ▾ → Work history · changes per turn** in the chat window, from **Work history** on an answer card, or from **Work history ↗** in the **Changed files** row.
For every turn that ran in this window it keeps **the request sent and its context, the tool input and output of each step, the file changes (code before and after), and the run history**, and you can start working again (branch) from the file state before or after that turn. How it works is in [version-control.md](version-control.md).

There are two views: **Combined record per conversation** (the default) and **Timeline per project**. Switch with the buttons at the top left. At the top right are **Refresh** and **← Window** (back to the conversation you were viewing). When the width is 900px or less, the list on the left opens and closes with ☰.

By default, work history compares registered folders in the conversation’s project. An old link to a detached version opens the original snapshot with a **Work history correction** notice. A **Restored change list** notice shows the commit IDs used to verify missing changes. See [examples of corrected records](version-control.md).

### Combined record per conversation

<p align="center">
  <img src="../images/en/dark/versions-overview.png" alt="Work record · combined record per conversation" width="100%">
</p>

- **View switch**: **Combined record per conversation** · **Timeline per project**.
- **Search**: find by conversation name or project (Ctrl+K).
- **Number of conversations and model filter**: **All models** / Claude / Codex / Antigravity (Gemini).
- **Project filter** and **Only conversations with code changes**.
- **Conversation list**: name, model tags, **N turns with changes** (number of turns that changed files), project, last time.
- **Selected conversation**: name and **Open window**.
- **Turn filter**: **All turns (N)**, **Only turns with code changes (N)**, per project.
- **Turn cards**: newest turns on top. 40 are shown at a time, and **Show earlier work** shows more.
- **Refresh** · **← Window**.

<p align="center">
  <img src="../images/en/dark/versions-conv-list.png" alt="Conversation list and filters" width="300">
</p>

Turn on **Only conversations with code changes** and only conversations with turns that changed files remain.

<p align="center">
  <img src="../images/en/dark/versions-conv-rows.png" alt="Conversation rows up close" width="299">
</p>

A project tag with a solid border is a registered project; a dotted border means a folder that is not registered (auto-tracked).

### What you see inside a turn card

<p align="center">
  <img src="../images/en/dark/versions-turn-card.png" alt="Turn card" width="100%">
</p>

The turn card's header row shows the model, the result, the changed project and number of files (for example **shop-cart · 1**), and the time. The result text is a run result such as **Succeeded**, **Failed or stopped** or **Run completed**, or, for a turn that did not run in this window, **Conversation history** or **Request history**. Below it is the request text, and for a failed turn the error message appears in red. There are three sections you can expand.

- **View response**: that turn's answer.
- **Changes diff · project (N files)**: code before and after. If no file changed, **No final file changes** appears; if there is no version and only files reported by tools, **N files reported by tools** appears.
- **N steps**: tool input and output for each step.

**Steps**

<p align="center">
  <img src="../images/en/dark/versions-steps.png" alt="Steps" width="100%">
</p>

The last range here covers steps 501–503. Pick a range to load the corresponding inputs and results. The controls stay at the top as you scroll through a long page.

<p align="center">
  <img src="../images/en/dark/versions-steps-pages.png" alt="Commands and results for steps 501–503 in Work history" width="100%">
</p>

Expand **Steps** and each tool call gets its own terminal-style box.

- Bold text at the top of the box: the step name (for example **Run the tests**, **Edit file · cart.js**) and the time taken. A failure adds **Failed**, and an exit code other than 0 adds **Exit code N**.
- The first part of the box (starting with `>`): the input passed to the tool. For a command it is the command line; for a file read it is the file path and the range of lines read.
- Edit steps: removed lines (`-`, red) and added lines (`+`, green). A new file shows only added lines.
- The lower part of the box: the output returned (command output, content read). For a successful edit the change itself says more, so the output part is left out.
- When it is long, only the start and end are shown, with **Long, so only the start and end are shown · N result lines** and **Show all**.
- Thinking, summaries and interim messages appear without a box, as **Thinking**, **Summarize** and **Interim message** tags with their text.

<p align="center">
  <img src="../images/en/dark/versions-steps-long.png" alt="A command box with long output" width="100%">
</p>

**Changes diff and branching**

<p align="center">
  <img src="../images/en/dark/versions-diff.png" alt="Changes diff" width="100%">
</p>

When you expand **Changes diff**, there is a row of buttons at the top.

- **Open version details**: goes to that turn's details in the [timeline per project](#turn-details).
- **Branch before start** · **Branch after finish**: restore the file state before the turn started, or after it finished, into a new folder. When done, **Restore complete · (folder)** and an **Open conversation in the restored folder** link appear; click the link and the chat window opens with that folder as the working folder, so you can work again from there. These buttons are not shown for a running turn, for a point that has files left out of saving, or for a turn recorded only **by modified files**.
  <p align="center">
    <img src="../images/en/dark/versions-fork-done.png" alt="The result of a branch" width="100%">
  </p>
- **＋ Register this folder as a project (local only)**: shown only for turns in an unregistered folder. It asks once more and registers the folder with GitHub auto-push off.

Below that is the code comparison: the **Code changes** heading with the turn's model, **Compare** (this run's start → finish, or, if there is a parent run, the parent run's finish → this run's finish), **Edit tool records**, the **N changed files** list (added, modified, deleted, the model that edited, +/− line counts), and the comparison of the chosen file (**Unified view** · **Side by side** · **Raw**).

<p align="center">
  <img src="../images/en/dark/versions-code-diff.png" alt="Code changes card · unified view" width="100%">
</p>

<p align="center">
  <img src="../images/en/dark/versions-code-split.png" alt="Side by side" width="100%">
</p>

<p align="center">
  <img src="../images/en/dark/versions-code-source.png" alt="Raw" width="100%">
</p>

### Timeline per project

Address `/versions?view=versions`. A view that lists **only the turns that changed files**, in time order.

<p align="center">
  <img src="../images/en/dark/versions-timeline.png" alt="Timeline per project" width="100%">
</p>

- **Turn list**: request, model, project (**· auto** marks an unregistered folder), **N files**, result, time. Above it are **Search requests, projects and changed files**, the model filter and the project filter, and past 200 entries **Show earlier records** appears.
- **Working folder row**: folder name and path, **Combined record of this conversation** (**(deleted conversation)**, not a link, if that conversation was deleted), **＋ Register this folder as a project (local only)** for an unregistered folder, and **Open parent work** if there is an earlier turn.
- **Request card**: this turn's request.
- **Result card**: result, finish time, **Run history (N)**, answer, error. If several jobs overlapped in the same folder, a note says so.
- **Code changes**: the same code comparison as in the [changes diff](#what-you-see-inside-a-turn-card) above.

<p align="center">
  <img src="../images/en/dark/versions-register.png" alt="The working folder row of an unregistered folder" width="100%">
</p>

For a turn in an unregistered folder, the working folder row shows **＋ Register this folder as a project (local only)**.

### Turn details

Pick a turn in the timeline and its details appear on the right. They are the sections that continue below the screenshot above.

<p align="center">
  <img src="../images/en/dark/versions-history.png" alt="Run history" width="100%">
</p>

**Run history**: shows what happened in that turn in time order: **Work started**, **Run environment**, **Session linked**, **Run note** (snapshot saved, model name and so on), tool steps (name · status and input), **Tool result** (output, exit code), **(model) edit tools finished · file**, **Approval request** and **Approval response**, **Same folder used at once**, **Extra context forwarded**. Expand **Details** to see the raw values.

<p align="center">
  <img src="../images/en/dark/versions-version-card.png" alt="Work version" width="100%">
</p>

The **Work version** card:

- **Branch from files: Before start** · **Branch from files: After finish**: the same as **Branch before start** and **Branch after finish** above. For a point with files left out of saving, a **…: excluded from saving (N)** list appears instead of the button. For a turn recorded **by modified files**, only the note **Snapshot of modified files (auto-tracked for large or unregistered folders · no GitHub auto-push)** appears, with no branch button.
- **Materials used (N)**: the list of materials passed to the turn, and **Check saved material**.
- **Context forwarded to the model**: see the screenshot below.
- **Agent setup**: the model, effort, permission and so on when the turn started, and the model the runner reported.
- **Workflow definition**.
- **Edit setup version and apply to a new branch**: edit the per-model guidance and the workflow, **Save new setup version**, and **Branch from the selected saved version after finish**.
- **Project and version IDs**: project, version, parent, git commit before and after, session, job id and so on.
- **Run conditions compared with the parent run** (when there is a parent run): the setup, prompt and materials that differ from the previous turn.
- **Follow-up runs and restore folders**, **Linked delegation, review and team runs** (when present).

<p align="center">
  <img src="../images/en/dark/versions-version-fork.png" alt="After branching from a work version" width="100%">
</p>

Press a branch button and **Restore complete · (folder)** and **Open conversation in the restored folder** appear at the bottom of the card.

<p align="center">
  <img src="../images/en/dark/chat-fork-folder.png" alt="The chat window opened in the restored folder" width="100%">
</p>

Press **Open conversation in the restored folder** and the chat window opens in the new-conversation state, with the restored folder in the working folder box.

<p align="center">
  <img src="../images/en/dark/versions-context.png" alt="Context forwarded to the model" width="100%">
</p>

**Context forwarded to the model**: the full prompt and attachments actually sent to the model in that turn. It contains, in order, the guidance the window adds and the fixed instructions, the context of the conversation being continued, and the user's request.

<p align="center">
  <img src="../images/en/dark/versions-config.png" alt="Agent setup" width="100%">
</p>

### What the work record keeps and what it does not

- Turn details (request, context, steps, run history, version) exist only for **turns that ran in this window**. Turns sent from a terminal or a desktop app take only the request and answer from the shared record and appear as **Conversation history** cards (**Request history** if there is no answer). These cards have no steps and no changes diff.
- Before/after comparison of file changes and branching are most complete in a **registered project folder**. A small unregistered folder is auto-tracked by changed files (**auto**, **by modified files**), and then there are no branch buttons. On a server with auto-tracking turned off (`WORK_DISABLE_TOUCHED=1`), changes in unregistered folders are not kept as versions.
- **Steps** reads tool input and output from turn context. If the selected range has no matching calls, the window says **No saved tool results on this page.**
- For registration and auto-push see [projects.md](projects.md); for how things are stored see [version-control.md](version-control.md).

## Automatic backup

Address `/backup`. Open it from **Tools ▾ → Automatic backup · secret vault** in the chat window. The same access rules apply to reading status and changing settings. A PC server allows access only from a window on that PC. A NAS coordinator (`CLUSTER_ROLE=nas-coordinator`) also accepts signed-in requests from other devices when `WORK_ALLOW_REMOTE=1`.

<p align="center">
  <img src="../images/en/dark/backup-overview.png" alt="Automatic backup" width="100%">
</p>

- **Three buttons at the top**: **Reload backup status**, **Secret vault status** (shows the status of the secret vault that keeps secrets in the box below), **Back up and verify now**.
- **Status box**: the folder on this PC and the additional location (on or off), number of restore points, number of full backups, number and size of chunk packs, the last point, the retention rules, and the list of recent jobs.
- **Change settings**: see the screenshot below.

<p align="center">
  <img src="../images/en/dark/backup-run-done.png" alt="After Back up and verify now" width="785">
</p>

Press **Back up and verify now** and the results of this backup and of the restore check appear at the top of the status box, for each location.

<p align="center">
  <img src="../images/en/dark/backup-settings.png" alt="Backup settings" width="781">
</p>

**Change settings**: **This PC** (back up to a folder on this PC; leave the folder empty for the default location), **Extra location (optional)** (a NAS shared folder or an external disk, with the NAS login account and password if needed), **Retention rules** (number of recent points, number of days to keep one point per day, full backup interval and count), **Encryption** (also encrypt backup files, backup file password), **Save settings** and **Turn off auto backup**. If the additional location is disconnected, it waits until it is connected again and then continues backing up. Secrets are kept in an AES-256-GCM secret vault. Restoring and the retention rules are in [backup.md](backup.md).

## Multi-device cluster

Address `/cluster`. Open it from **Tools ▾ → Multi-device cluster · NAS · projects** in the chat window. It covers splitting work across several PCs and registering projects.

<p align="center">
  <img src="../images/en/dark/cluster-overview.png" alt="Multi-device cluster" width="100%">
</p>

- **Coordinator status**: this server (computer name, role, CPU, free memory) and the number of online workers and their combined resources.
- **Native engine**: whether helper programs such as git are installed.
- **Tailscale peers**: the devices connected through Tailscale (**Tailscale CLI not installed** if it is not installed).
- **Worker connect command**: the command to run on another PC to attach it to this server as a worker.
- **Connected compute worker devices**: for each worker, its status, resources, and the model CLIs and tools it can use. With **Test multi-device parallel fan-out (uses no tokens)** below, you can try splitting a script across the workers.
- **GitHub list and topic for agents**: the GitHub account link status, **Create or check the AI-Agents list**, and applying the list and topic to existing repositories.
- **Register real projects**: see the screenshot below.

Below these are **Existing project cleanup analyzer (read-only preview)** and **Recent distributed jobs**.

<p align="center">
  <img src="../images/en/dark/cluster-projects.png" alt="Project registration" width="100%">
</p>

**Register real projects · unique code (project_id) · GitHub/NAS links**: enter the absolute path of the project folder, the name, the project_id (left empty, one is issued automatically), a separate AI data folder and a private GitHub repository, then press **Register or update project**. In the list of registered projects below, each project has **GitHub auto-push** turn on/turn off, **Push to public repositories too** allow/block (allowing it adds a forbidden words box), the result of the last auto-push, and **Unregister** (it does not delete files). Details are in [projects.md](projects.md) and [cluster.md](cluster.md).

<p align="center">
  <img src="../images/en/dark/cluster-project-autopush.png" alt="A project row in the registered list, with auto-push" width="100%">
</p>

A project row with auto-push turned on and public repository pushes allowed. It shows **GitHub auto-push: on** · **Turn off**, **Push to public repositories too: allowed** · **Block**, the forbidden words box (comma-separated) that appears only when allowed, with **Save forbidden words**, and **Last auto-push: pushed · (time)**. Turning auto-push on or allowing public repository pushes asks once more. On every push to a public repository, if the newly published content contains an email address, a user folder path, an IP address, a DDNS address or a forbidden word, that push is blocked and this row shows **Last auto-push: failed · …**.

## Related documents

- [environment.md](environment.md) Environment
- [getting-started.md](getting-started.md) Installation and initial setup
- [how-it-works.md](how-it-works.md) How it works
- [features.md](features.md) Features and how to use them
- [side-pane.md](side-pane.md) Side pane
- [permissions.md](permissions.md) Permissions and approval cards
- [version-control.md](version-control.md) Work records (built-in version control)
- [projects.md](projects.md) Project registration and auto-push
- [backup.md](backup.md) Automatic backup and restore
- [agent-tools.md](agent-tools.md) Internal tools models use
- [mcp.md](mcp.md) MCP server setup
- [agent-settings.md](agent-settings.md) What you can hand to agents
- [settings.md](settings.md) Full list of settings
- [settings-env.md](settings-env.md) Environment variables, launch arguments and settings files
- [security.md](security.md) Login, remote access and secret vault
- [cluster.md](cluster.md) Multi-device cluster and NAS Docker
- [operations.md](operations.md) Operations and troubleshooting
- [../images/en/catalog.md](../images/en/catalog.md) Screenshot catalog

## Source code

- `web/chat.html`: the whole chat window (top bar, conversation list, the selected conversation's bar `updateBanner`·`bannerMenu`, cards `card`·`tidyCard`·`liveCard`, finished cards `endClass`·`endedCard`·`drawEnded`, steps `stepsHead`·`stepRow`, following the scroll `scrollIntent`·`stepsKeep`, the composer's model row `fillMulti`·`ultraPlace`·`crowSync`, approval cards `approvalCard`, panels, `askBox`)
- `web/chat-ui.css`: the theme variables (`:root`), the composer's two-line layout (`.cbar`, `.crow`), rows that fold at phone width (`#composer:not(.open) .copt`), the menu height limit (`.menu`)
- `web/context-usage.js`: the context usage button and menu
- `web/side-pane.js`, `web/side-terminal.js`, `web/side-browser.js`: the side pane and its terminal and browser tabs (the ▤ button in the steps is `SideTerminal.decorate`)
- `web/chat-ui.js`: helper session list and work log panel (`childSessionList`, `showChildLog`, `childStep`, `childInfo`)
- `src/server/claude-subagents.js`, `src/server/codex-child-sessions.js`: the figures of a subagent row, the helper session list and work logs
- `src/server/live-view.js` — `isLoopback`, `workRemoteOk`
- `src/server/window-access.js` — `authed`, `loginPage`
- `src/server/agent-routes.js` — `/api/approval/ask`, `/api/approval/decide`, `settings`
- `src/server/approvals.js` — `approvalAsk`
- `src/server/work-branch.js` — `branchMerge`
- `src/server/version-routes.js` — backup and vault access checks (`backupAdminOk`)
- `src/server/chat-page.js`: chat window title
- `src/server/page-assets.js` — shared chat and sign-in colors, page files and the language script
- `src/server/turn-end.js`: how a turn ended (`end`: `ok`, `stopped`, `preempted`, `cancelled`, `timeout`, `error`)
- `web/versions.html`: work record (combined record per conversation `conversationHistory`, steps `renderSteps`·`paintTerm`, timeline `load`·`show`, run history `timeline`)
- `web/code-diff.js`: code change comparison (`mount`)
- `web/backup.html`: automatic backup screen
- `web/cluster.html`, `web/cluster-ui.js`: multi-device cluster screen
- `scripts/docs-shots/`: the tool that makes the screenshots in this document
