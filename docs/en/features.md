# Features and how to use them

**English** | [한국어](../ko/features.md)

> As of 2026-12-25 · v1.9.16

This document collects every feature a person can use in the chat window (address `/`). For each feature it says what it is, where on the screen you find it, what happens when you use it, and what to keep in mind. The screen layout itself is covered in detail by the [screen guide](screens.md), and permissions and approval cards by [Permissions and approval cards](permissions.md).

## Contents

1. [Terms to know first](#1-terms-to-know-first)
2. [Sending](#2-sending)
3. [Working with conversations](#3-working-with-conversations)
4. [Models working together](#4-models-working-together)
5. [Watching progress and stepping in](#5-watching-progress-and-stepping-in)
6. [What you can do from a turn card](#6-what-you-can-do-from-a-turn-card)
7. [Fixed instructions and roles](#7-fixed-instructions-and-roles)
8. [Schedules and the digest](#8-schedules-and-the-digest)
9. [Snapshots and reverting](#9-snapshots-and-reverting)
10. [Usage and limit display](#10-usage-and-limit-display)
11. [Context usage, new sessions and compaction recovery](#11-context-usage-new-sessions-and-compaction-recovery)
12. [Opening in other apps](#12-opening-in-other-apps)
13. [Convenience features](#13-convenience-features)
14. [The ⚙ settings panel](#14-the--settings-panel)
15. [Access management and restarting the server](#15-access-management-and-restarting-the-server)
16. [Features covered by other documents](#16-features-covered-by-other-documents)
17. [Server features with no button](#17-server-features-with-no-button)

---

## 1. Terms to know first

- **Model**: there are three — Claude (Claude Code CLI), Codex (OpenAI Codex CLI, shown on screen as **GPT (Codex)**) and Antigravity (Google Antigravity CLI `agy`). The three CLIs must be installed on this PC. If Antigravity is missing, the Antigravity button and the related choices are hidden or left out.
- **Turn**: one request and one answer from a model. The server runs the matching CLI once per turn.
- **Session**: one conversation history on the CLI side. Each model has its own.
- **Conversation**: the unit in which this window groups several sessions. One conversation can hold a Claude session and a Codex session together. A conversation is identified by the ID of its very first session (called "root" on screen).
- **Shared record**: the file where the request and answer of every turn pile up. Its default location is `<program folder>\handoff\handoff.jsonl`; change it with the environment variable `AGENTS_HANDOFF_LOG`. Server-side state such as conversation names, pins, ⚙ settings and schedules is saved in `state\webchat-sessions.json` in the same folder.
- **Values saved in the browser**: things like the input draft, the chosen model and effort, the **Multiple models** lineup, whether Ultracode is on, notifications, read marks, the side pane's width and the file tabs left open per conversation stay only in that browser. You set them separately on other devices. The "Keep in mind" part of each feature says where it is saved.

---

## 2. Sending

<p align="center">
  <img src="../images/en/dark/chat-composer.png" alt="Composer: the model tabs with permission and Options ▾ on the first line, model, effort and ↯ Ultracode on the second, target conversation, input box with the buttons below it, working folder row" width="100%">
</p>

The composer sits at the very bottom of the screen. From top to bottom:

1. First line: the receiving model tabs (**Claude**, **GPT (Codex)**, **Antigravity**, **Multiple models**) and **Gemini Web**, with the permission picker and **Options ▾** on the right.
2. Second line (the model row): the model and effort pickers and **↯ Ultracode** (for Claude), or the per-model buttons of **Multiple models**.
3. A one-line "Sending to:" note.
4. The input box and the row of buttons below it (＋, ⇢, ◉, context usage, **Send**).
5. The working folder row.

At 641 px and wider, 1 and 2 are always two lines whatever model is picked, so switching models never changes the composer's height. For phone width, see the last item of [2.5](#25-working-folder-and-continue).

### 2.1 Choosing the receiving model

- **Where**: the **Claude**, **GPT (Codex)**, **Antigravity** and **Multiple models** tabs on the left of the composer's first line.
- **What happens**: the model you press receives the next request. The picked tab gets dark text on that model's colour (Claude orange, Codex teal, Antigravity violet). The placeholder in the input box changes too, for example "Message for Claude Code". The company is named in the tooltip you see when hovering over a tab (for Antigravity: **Sends to the Antigravity CLI (Gemini · Google plan limits)**).
- **Keep in mind**: when you select a conversation and the currently chosen model has never answered in it, the choice switches automatically to that conversation's first model (not when **Multiple models** is on). You can still press another model and send. It then works like [4.1 Switching models within a conversation](#41-switching-models-within-a-conversation).
- Connect the Google account in Chrome on your main PC once in **[Gemini Web](side-pane.md#gemini-web)**. Enable **Auto-approve questions from other devices and models** to send directly from any HTTPS sign-in to this server and from other AI models (`ask_gemini_web`) in the same conversation. Each ACC conversation gets its own Gemini chat. Close its tab and the next question reopens it. Send a question alone or edit and include recent context. Under **Mode**, choose Use tools, Gemini leads, Debate or Compare models. Review results before sharing, or choose **Continue with another model** to put the reply in a draft.

### 2.2 Model and effort

- **Where**: the two pickers on the composer's second line (the model row): the model first, the effort second. They carry no **Model** or **Effort** label; hover to see the current choice, as in **Model · Opus …** or **Effort · high**.
- **What happens**: they set the model name and reasoning effort for this request. Choosing **Default** uses **Per-model defaults** in ⚙ Settings, and if that is empty too, the model set in each CLI. The model that will actually be used is shown next to **Default** (for example **Default · Opus …**).
- **Ultracode**: with Claude picked, a **↯ Ultracode** button sits right after the effort picker (after Claude's button when Claude is among **Multiple models**). Each press turns it on or off. When on, the button has dark text on Claude's colour, and a keyword line (`ultracode`) that allows Claude Code's multi-agent workflow goes in front of the request to Claude. Several agents run, so it uses a lot of the limit. A request card sent with it on carries the **Ultracode** mark. This browser remembers it. When the model row is short of room the button keeps only ↯; hover to see its name.
- **Antigravity** groups models under Gemini, **Claude·GPT (separate Antigravity limit)** and Other. For models with one ID per effort, the window sends the full listed ID, such as `…-high`.
- **Codex** uses the model list reported by the CLI that runs the turn. With **Default** selected, the picker shows the efforts for the model set in Settings. For GPT-6.3-Astra, choose `persistent` to request long-running work. If a project sets its own model or effort, ACC Studio checks the final combination before starting the turn.
- **Keep in mind**: the chosen values are saved per model in this browser (`localStorage`). The server reads the model lists from each CLI.

### 2.3 Permission

- **Where**: the **Permission** box. There are five choices: **Safe · asks first**, **Auto · reviews risky steps**, **Bypass · never asks**, **Read-only** and **Plan only**. Auto is each program's own auto mode (Claude Code's auto mode, Codex's automatic review, Antigravity's auto mode); Bypass asks nothing.
- **What happens**: it decides whether the model asks, just goes ahead, or is blocked when it edits files or runs commands. What exactly changes for each model is tabulated in [Permissions and approval cards](permissions.md).
- **Keep in mind**: the permission when the window first opens is set by **When the window first opens** → **Permission** in ⚙ Settings (saved on the server; Safe by default).

### 2.4 Options ▾

- **Where**: **Options ▾** beside the permission picker, on the right of the first line.
- **Items**:
  - **Snapshots**: opens the snapshot panel from [section 9](#9-snapshots-and-reverting).
  - **Lead mode** lets you choose a lead and [how to assign workers](lead-mode.md).
  - **Debate mode**: opens the debate bar from [4.6 Debate](#46-debate).

### 2.5 Working folder and Continue

- **Where**: the **⌂** box below the input box, the **Continue** checkbox, the session note, the **New conversation** button and the **Instructions** button.
- **Working folder**: the absolute path of the folder the model works in. Clicking the box shows a list of recently used folders. Selecting a conversation switches it to that conversation's folder. If it is empty, the default folder from ⚙ Settings is used, and failing that, the folder set on the server.
- **Continue**: when on, the request continues the selected conversation (or the last session in this folder). When off, it starts a new session even with a conversation selected. The "Sending to:" line then ends with **· new session**.
- **Session note**: tells you where the request will go if you send it now. Examples: "Claude session of the selected conversation 1a2b3c4d continues", "Codex reads this conversation and answers from there", "Starts a new conversation in this folder".
- **Keep in mind**:
  - You cannot send in the "show all" state with no conversation selected. The note "⚠ No conversation selected (showing all)" appears and **Send** does nothing. Select a conversation in the list on the left or press **＋ New conversation**.
  - If the folder a conversation first used has been deleted, the server runs in another folder the conversation used last and leaves the note **⌂ This conversation's original folder is gone, so it runs in the last folder used (…)** on the turn card. If no folder is left, you get a "Folder not found" error.
  - On narrow screens such as phones (640 px wide or less), the model tabs and the model row are always shown, while permission, **Options ▾** and the folder row are folded. Press **Permission · folder ▾** below the input box to unfold them. Pickers and the input box use 16 px text, so an iPhone does not zoom in while you type.

### 2.6 Project of a new conversation

- **Where**: when you have started a new conversation (no conversation selected + **＋ New conversation**), a **project name · by folder ▾** button appears in the folder row.
- **What happens**: you choose which project the new conversation goes into. **by folder** keeps the project the working folder belongs to. If conversations of another project use the same folder, you get the warning "⚠ … conversations of other projects (…) also use this folder" and a **Create a new folder** button. **Create a new folder** asks for a name, creates a new folder for that project, and switches the working folder to it. A name written only in Hangul gets a Latin suffix so that Claude memory folders do not collide.
- Projects themselves are explained in [Project registration and auto-push](projects.md).

### 2.7 Attachments

- **Where**: **＋** at the lower right of the input box. You can also paste into the input box (Ctrl+V) or drag files onto the composer.
- **What happens**: the file is uploaded to the server and saved in `<program folder>\handoff\uploads` (`uploads` next to the shared record folder), and a chip appears above the input box (a preview for images, ❐ for anything else). Remove it with the chip's **✕**. When you send, `[Attached files]` and the list of file paths are added to the end of the request, and the model reads those paths.
- **Keep in mind**:
  - The app sets no limit on file size or the number of files in a request. It saves files with identical names separately. Check available server space and how much the selected model can read.
  - Files selected together upload in order. Track each file above the composer. Click **✕** to cancel a queued file or one in progress. **Send** becomes available once this draft finishes uploading. Switching conversations keeps files with the original draft.
  - The request includes every file path. Claude uses its Read tool. A new Codex thread also receives images with its first request. If the launch command would be too long, Codex can open the remaining images by path. Over ACP, Antigravity receives images of up to 8 MB each directly in the request, up to 80 MB in total. It can open the rest by path.
  - No approval card is shown when a model reads a file uploaded through this window.
  - The list of attachments not yet sent stays per conversation in this browser tab (`sessionStorage`).

### 2.8 Voice input

- **Where**: **◉**. Shown only when the browser supports speech recognition (Web Speech API).
- **What happens**: press it to start listening in the interface language (**Language** in ⚙ Settings; the button turns into **⏹**), and press again to stop. What it hears is appended to the input box.
- **Keep in mind**: microphone permission is needed. The browser does the recognition.

### 2.9 Send button and shortcuts

- **Send**: the **Send** button or Enter. Shift+Enter is a line break.
- **Ctrl+Enter** interrupts an earlier turn of the same model in this conversation or session and gives the new request priority ([5.4](#54-replacing-with-a-new-request-interrupt-and-run-now)).
- **↑ / ↓**: with the input box empty, ↑ brings back recent requests sent from this browser (up to 30) one by one.
- A brief notice appears when a request enters the queue. The card shows its position and the reason for waiting.

### 2.10 Draft keeping

- **What happens**: what you were typing in the input box is saved automatically per conversation in this browser (`localStorage`). Move to another conversation and back, and that conversation's draft returns. There is one separate draft for new conversations.
- **Keep in mind**: drafts are not shared with other devices. They are cleared when you send.

---

## 3. Working with conversations

<p align="center">
  <img src="../images/en/dark/chat-conv-list.png" alt="Conversation list on the left: ＋ New conversation, conversation search, Pin and Today groups with conversation rows" width="300">
</p>

*Hovering over a conversation row shows the ✎, ⤒, ⊖ and ⋮ buttons (see "The ⋮ menu of a conversation row" in the [screen guide](screens.md#conversation-list)).*

### 3.1 Conversation list

Codex creates internal sessions to review permission requests. ACC Studio filters those sessions out of the conversation list by their recorded source. You can see review decisions on the turn that requested permission. A conversation you name “Guardian review” yourself stays in the list.

- **Where**: the left side of the screen. On narrow screens (900 px wide or less) it is hidden; open it with **☰** at the left of the header.
- **What you see**: **All (every model)** at the top, and below it the conversations grouped under **Pinned**, **Today**, **Yesterday**, **Last 7 days**, **Last 30 days** and **Older**. Each row shows tags for the models that took part, the name, the folder, the last time and the number of records, and where it applies, **Cross-conversation** (several models took part), **Made in this window**, **Imported copy**, **Fork ← original** and **role name**. A dot blinks while an answer is being made.
- **Unread count**: the number of answers you have not seen yet is shown on the conversation row, on **☰** and in the browser tab title. **Mark all read** clears them all. Read marks are saved only in this browser.
- **Helper sessions**: if a model started sessions of its own in this conversation, a line **▶ n helper sessions** appears right below the conversation row. The threads Codex started and, since 1.6.0, the subagents Claude started (the Agent tool) are listed there. Claude subagents are read from the records Claude Code leaves in the session folder's `subagents\`, carry a line in Claude's colour on the left, and show up to the newest 60 per conversation (older ones: **n older Claude subagents are left out of the list**). Click the line to unfold one row per helper session; a session started by a Codex helper session is indented below it. Click a name to open that session's work log in the panel on the right (**(name) · Work log**); its row is then marked like a chosen conversation. The top of the panel says who it is and what it used: for a Claude subagent **Claude subagent · kind · model · Done (or Running, Not finished) · time taken · n tool uses** and, over all its calls, **Tokens · input · cache read · cache write · output · n calls**; for a Codex helper thread **Codex helper thread · model** and the thread's last running token total. Like the **Steps** of an answer card, the log shows one step per row with its time. For Codex: **Run command · exit code n** (a failure with a red ✕), **File changes**, **Tool call**, **Delegated task**, **Agent message**, **Message between agents**, **Final answer**, **Work started**, **Work finished** and **Work stopped**; for Claude: **Delegated task · (first line of its task)**, what the agent said, and its tool calls (a failure with a red ✕). Click a row to unfold it. It reads up to 80 records at a time; if there are more, **Show next records** reads on. Once everything is read, it reads new records every 5 seconds while the panel is open (the button is then **Refresh**). **Close**, Esc or opening another panel stops the reading. The log shows neither the model's reasoning nor tool output, and text that looks like a secret is masked. Helper sessions do not appear in the conversation list on their own. Pictures are in the [screen guide](screens.md#conversation-list).
- **Sessions started outside the window**: Claude sessions started in the desktop app or a terminal are listed too. Since 1.6.0 a record with no conversation in it (such as the one a single `claude -p /cost` run leaves) and a `claude -p` run this window did not start (a session a script or a test left) are left out. A session whose first message is only a command, so that no title can be taken from it, takes its first answer as its title.
- **Keep in mind**: the list is read from the server again every 15 seconds. It shows up to the 200 most recent conversations.

### 3.2 New conversation

- **Where**: **＋ New conversation** at the top of the conversation list, or **New conversation** in the folder row of the composer.
- **What happens**: an empty screen opens with a "new conversation" note. The server forgets the last session of the current model in this folder (all chosen models with **Multiple models**). When you send the first request a new session is created, and the conversation opens automatically as soon as the session is confirmed.
- **Keep in mind**: it does not continue an earlier session in this folder. Choose the new conversation's project in [2.6](#26-project-of-a-new-conversation).

### 3.3 Selecting a conversation and its address

- **Where**: click a conversation in the list, or press **Select this conversation** on a record card.
- **What happens**: the middle shows only that conversation's records, and a conversation banner (name, folder, number of sessions, **Conversation ▾** and so on) appears above them. The end of the browser address changes to `#c=<conversation ID>`. Copy this address to open the same conversation directly later.
- **Record length**: at first only the latest 60 records are shown. Scroll all the way up or press **Show earlier records · n** to see 60 more at a time.
- **Clearing the selection**: **✕ Show all** at the right of the banner, or **All (every model)** in the list.

### 3.4 Show all and filters

- **Show all**: with no conversation selected, the records of every conversation are shown mixed in time order. You cannot send in this state.
- **Where (filter)**: **Filter** in the header.
- **Items**: under **Visible items**, turn **Claude answers**, **Codex answers**, **Antigravity answers** and **User input** on and off. **Folder** and **Computer** under **Narrow the full view** narrow only the show-all view. The number of active filters is shown as **Filter · n**.
- **Keep in mind**: filters are not saved. Reloading clears them.

### 3.5 Search

- **Record search**: the **Search records** box in the header. It searches summary text, folders and session IDs in the visible records. Matches are highlighted in yellow, and a long answer that is folded unfolds if the match is further down.
- **Conversation search**: the **Find a conversation (title, folder, session)** box above the list. It narrows the list by conversation name, title, folder and session ID. Ctrl+K jumps straight to this box (on narrow screens it also opens the list).

### 3.6 Names and automatic titles

- **Renaming**: **✎** on the conversation row, **Rename** in the row's **⋮** menu, or **Rename** in **Conversation ▾**. Clearing the name returns to the automatic title. Up to 80 characters.
- **Automatic titles**: turn on **Name untitled chats** in ⚙ Settings, and once an unnamed conversation has its first request and first answer, Haiku gives it a title of about 12 characters. One Haiku call per conversation.
- **Keep in mind**: names are saved on the server and are the same on every device. Without a name, a title taken from the first request is shown.

### 3.7 Pinning and hiding

- **Where**: **⤒** (pin to top / unpin) and **⊖** (hide from list; **↩** for a hidden conversation) on the conversation row, the **⋮** menu, or **Pin** and **Hide** in **Conversation ▾**.
- **What happens**: a pinned conversation goes to the **Pinned** group at the top of the list. A hidden conversation leaves the list. Turn on **Hidden conversations** above the list to see them again (marked **(hidden)**).
- **Keep in mind**: saved on the server. The unread count of hidden conversations is not included in the tab title total. Hidden conversations also do not appear in the target lists for forwarding and teams. Hiding only takes a conversation out of the list and keeps its records. To remove the records too, use [3.11 Deleting a conversation](#311-deleting-a-conversation).

### 3.8 The ⋮ menu of a conversation row

- **Work history of this conversation**: opens `/versions#c=<conversation ID>`.
- **Changes per turn (diff)**: opens `/versions?view=versions`.
- **Rename**, **Pin to top / Unpin**, **Hide from list / ↩ Unhide**.
- **Delete conversation** at the very end, below a line: [3.11](#311-deleting-a-conversation).

### 3.9 Conversation ▾ (conversation banner)

<p align="center">
  <img src="../images/en/dark/chat-banner-menu.png" alt="Conversation ▾ opened: menu items, the Open elsewhere group, and the Auto review box on the banner" width="100%">
</p>

When you select a conversation, a banner appears above the records. The banner keeps the conversation name, the **Auto review** box, **Conversation ▾** and **✕ Show all**; everything else goes into the menu. At phone width (640 px or less), **Auto review** also moves to the top of the menu. The menu opens to at most 72% of the screen height (560 px at most) and scrolls inside when it is longer, so in a conversation with several models you have to scroll down to **Delete conversation** at the bottom (the picture above was taken with this limit lifted).

| Menu item | What it does | Described in |
|---|---|---|
| **Rename** | Rename | [3.6](#36-names-and-automatic-titles) |
| **Work history** | This conversation's work record screen | [Version control](version-control.md) |
| **Pin**/**Unpin**, **Hide**/**Unhide** | Pin and hide | [3.7](#37-pinning-and-hiding) |
| **Export (.md)** | Download the conversation records as a Markdown file | [3.10](#310-export-and-summary) |
| **Summarize**/**Summarize again** | Five-line summary by Haiku | [3.10](#310-export-and-summary) |
| **Snapshots** | Snapshot panel for this conversation's folder | [Section 9](#9-snapshots-and-reverting) |
| **Review settings** | Permission, models and prompt for automatic review | [4.8](#48-automatic-review) |
| **Fork** | Split the whole conversation off into a new one | [4.5](#45-fork-branching) |
| **Forward** | Hand the last 3 turns to another conversation | [4.4](#44-forwarding-to-another-conversation) |
| **Role** | This conversation's role | [7.2](#72-roles) |
| **Project: …** | Assign this conversation's project | [Projects](projects.md) |
| Open elsewhere: **Claude in terminal**, **Codex in terminal**, **Antigravity in terminal**, **Open in Claude app**, **Hand over to Claude app**, **Open in Codex app** | Open in other apps | [Section 12](#12-opening-in-other-apps) |
| **Delete conversation** (at the bottom, below a line) | Delete this conversation | [3.11](#311-deleting-a-conversation) |

### 3.10 Export and summary

- **Export**: **Export (.md)** in **Conversation ▾**. Downloads an `.md` file with the conversation name, folder, session list, export time and all records (who, when, what). Times are written in UTC.
- **Summary**: **Summarize** in **Conversation ▾**. Haiku summarizes the conversation records in five lines or fewer (what was decided, what was made, what is left). The summary shows as a **Summary** card below the banner and is saved on the server, and the button changes to **Summarize again**. One call.
- **Keep in mind**: the summary is based on the shared record this window keeps. While a summary is being made, a server restart is refused.

### 3.11 Deleting a conversation

<p align="center">
  <img src="../images/en/dark/chat-dialog-delete.png" alt="The delete conversation dialog: what goes and what stays, Cancel and a red Delete" width="480">
</p>

- **Where**: **Delete conversation** at the bottom of a conversation row's **⋮** menu, or at the bottom of **Conversation ▾**. A hidden conversation can be deleted too, after turning on **Hidden conversations** above the list.
- **What happens**: a dialog asks **Delete the conversation “(name)”?**. Press the red **Delete** and the server deletes the conversation; it disappears at once from the list and the records in every other window open on the same server (other devices too). If it was the selected conversation, the view goes back to show all and **Conversation deleted** appears. In this dialog the focus starts on **Cancel**, so Enter and Esc cancel. Enter deletes only after you move the focus to **Delete**.
- **What goes**: for every session of the conversation (the sessions of every model that took part, sessions continued in a new session, sessions of delegated and branch turns):
  - the requests, answers and notes in the shared record, including the older record files split off past 30 MB (`handoff-….jsonl`);
  - the lines in the **Changed files** record (`turn-files.jsonl`) and the step files (`state/steps/<session>.jsonl`);
  - the turn records in the work record DB (turn context: steps, file references, search index, links to and from other conversations);
  - the per-conversation state: name, pin, hide, automatic title, summary, automatic review settings, role, fork mark, conversation links, project assignment, any **Keep allowing this tool for this task** given to its sessions, and the last session remembered per folder (so a new message in that folder does not continue a deleted session);
  - terminals attached to that conversation. Terminals in other conversations keep running.
  - the files attached to its requests, only when they are inside the `uploads` folder and no other record uses them;
  - in the browser: the conversation's draft, its unsent attachment list, its read marks and the remembered last conversation, in the windows open at the time.
- **What stays**: the session files each CLI keeps in its own folder (you can still open the session in a terminal or the CLI's app, but it does not come back to the window's list), the file versions and file journal of the work record (**Timeline per project**), snapshots, the usage records (the totals in Usage), the daily digests, the merge notes (`merge-log.jsonl`) and the backups. Opening a version made by a deleted conversation in the work record shows **(deleted conversation)** instead of **Combined record of this conversation** ([Work record](version-control.md#36-timeline-per-project-and-version-details)).
- **When it is refused**: in these cases the server does not delete and shows the reason in a notice:
  - the conversation has a turn running or waiting in the queue;
  - an approval card is waiting for your answer;
  - a debate in this conversation, or a team run it takes part in, is going on;
  - an automatic review is about to start, or other work for this conversation such as a restore or a summary is under way;
  - a schedule uses this conversation with **Continue the same conversation**, or a team uses it as a member or for the wrap-up step. Remove that schedule or team, or point it at another conversation, first.
- **Keep in mind**:
  - It cannot be undone. The backup points made before the delete still hold it, until the backup retention rules delete those points ([Automatic backup and restore](backup.md#11-things-to-know)).
  - Forks stay (a fork is a conversation of its own).
  - If you go on with the same session in a terminal or an app after the delete, it shows up in the list as a new conversation that holds only the new records. The records up to the time of the delete do not come back.
  - While the clean-up runs (usually a moment), a server restart is refused. If the clean-up is cut short (the server stops, say), it is finished at the next start. In between, the deleted conversation's records stay hidden.
  - Long bodies (such as long tool outputs) that are in the work record DB's shared content store stay. Other versions or turns can share the same content, so it is not deleted, and there is no clean-up yet for content nothing uses.
  - Records the hooks wrote to the working folder's `.agents/handoff.jsonl` while the shared record could not be written (the NAS was cut off) are not deleted. If they are moved into the shared record later, those up to the time of the delete stay hidden.
  - A draft of the conversation left in a window that was not open at the time (another browser or device) stays in that browser.
  - Models cannot delete conversations. Neither the `settings` tool nor the conversation tools offer it. A turn that runs commands without asking (Bypass, for one) can still call the server API directly with a command, so that path is not closed ([What you can hand to the agents](agent-settings.md#part-4-limits-and-cautions)).

---

## 4. Models working together

### 4.1 Switching models within a conversation

- **Where**: after selecting a conversation, choose another model with the model buttons and send.
- **What happens**:
  - If that model is answering in this conversation for the first time: it opens a new session and hands over the conversation so far in front of the request (`[Context of this conversation so far]`). The banner shows "Codex reads this conversation and answers in it (cross-conversation)", and the progress card shows "Reading the other conversation and answering from there".
  - If that model has answered in this conversation before: it continues its own session and puts in front only what passed with other models since its last answer (`[What was said in this conversation meanwhile]`).
- **How much context is handed over**: about 12,000 characters go over in full. If it is longer, only the recent records go in full, and the part before them is shortened to a one-line-per-record table of contents (up to 60 lines, 90 characters each). A model with the conversation tools on is told to call `read_conversation` with the times in the table of contents to open the earlier part. If the folder has a work record, a table of contents, files and decisions summary from the work record (about 2,500 tokens) is added and the `turn_context` tool is provided.
- **Claude desktop app sessions**: when continuing a Claude session this window did not make (a session opened in the desktop app or a terminal), it continues as a branch with `--fork-session` so the original is left untouched. The banner shows "a session opened in an app, so it continues as a fork".

### 4.2 Sending to several models at once

<p align="center">
  <img src="../images/en/dark/chat-composer-multi-menu.png" alt="The menu of Claude's button under Multiple models: the Model and Effort pickers" width="100%">
</p>

- **Where**: turn on the **Multiple models** tab. While it is on, pressing a model tab (**Claude** and so on) adds or removes that model (two or more). A tab that is in gets a ✓ and its model's colour. Taking one out of two turns **Multiple models** off, and only the remaining model receives.
- **Per-model buttons**: the second line shows one **■ model name · effort ▾** button for each model that is in, in the same order as the tabs. The ■ is the model's colour. A button opens a menu upward with the company name at the top and the **Model** and **Effort** pickers below it. The buttons share the row's width, and a long model name is cut short. Hover over a button to see company, model and effort in full, as in **Claude · Opus … · high**.
- **What happens**: the same request goes to all chosen models at the same time. If a conversation is selected, they all continue in it. If no conversation is selected and **Continue** is on, it continues the conversation that holds the last sessions of all chosen models in this folder if they are all in the same one, and otherwise creates a new joint conversation. The answers gather in one conversation.
- **Request card**: only one request card remains, with the names of the receiving models gathered, like "User → Claude · Codex".
- **Keep in mind**: the **Multiple models** lineup (who is in it) and each model's model and effort are saved in this browser. The default lineup is Claude and Codex. Each model uses its own limit.

### 4.3 Comparing answers

- **What happens**: when two or more models answer one request, their answer cards gather into a **n answers to the same request** group. On a wide window they sit side by side.
- **Where**: **⇄ Side by side** / **☰ Stack vertically** at the head of the group.
- **Keep in mind**: this choice is saved in this browser.

### 4.4 Forwarding to another conversation

<p align="center">
  <img src="../images/en/dark/chat-panel-relay.png" alt="Forward to another conversation panel: choose the receiving conversation, instruction box, receiving model and permission, Send" width="464">
</p>

- **Where**: you can open it from three places.
  - **⇢** next to the input box: takes what you typed in the input box along as the instruction (this conversation stays as it is).
  - **Forward** in **Conversation ▾**: hands over this conversation's last 3 turns too.
  - **To another conversation** in an answer card's **⋯** menu: hands over that one answer as a quote.
- **Panel**: **Content to forward** (if there is a quote), **Choose the receiving conversation** (search by name, folder and role, up to 40), **Instruction**, **Receiving model** (**That conversation's latest model** or a specific one), **Permission** (Safe, Auto, Read-only, Plan only; the composer's value is the default), **Send**.
- **What happens**: the receiving conversation's model gets it as a new turn within that conversation's context. The record shows it as `[Forwarded from another conversation: <sending conversation name>]`. After sending, **View that conversation** takes you there.
- **Keep in mind**: you cannot send to the same conversation. Quotes go over up to 8,000 characters. The receiving side's model and effort follow the values that model last used in that conversation.

### 4.5 Fork (branching)

- **Where**: **Fork** in **Conversation ▾** (the whole conversation), or **Fork here** in a record card's **⋯** menu (up to that turn).
- **What happens**: it asks for the first message and then the new conversation's name (the default name is "original name (fork)"), and makes a new conversation that goes its own way from the original. The new conversation opens automatically once it exists.
  - Forking the whole conversation with Claude copies the Claude session as it is (`--resume … --fork-session`).
  - Forking with Codex or Antigravity, or forking up to a particular turn, hands over the records up to that point in front of the new session (`[Context of the conversation this one was forked from]`).
- **Keep in mind**: the model used for the fork is the one chosen in the composer (the original's first model with **Multiple models**). The permission is also the composer's value. The list shows **Fork ← original**, and the banner shows **Forked from: …**.

### 4.6 Debate

<p align="center">
  <img src="../images/en/dark/chat-debate.png" alt="Debate bar of the composer with Debate mode on" width="100%">
</p>

- **Where**: **Options ▾** → **Debate mode**. A debate bar opens above the composer. Write the topic in the input box below.
- **Choices**:
  - **Speaks first**, **Opponent** (**Auto (Claude↔Codex · Antigravity with Claude)** or a specific one).
  - **Back-and-forth** 1 to 5 times (default 3). The total number of turns is back-and-forths × 2.
  - **Mode**: **Rebut and verify** or **Cooperate and complement**.
  - **Tool**: **Talk only** (statements only, no tools), **Read allowed** (debate while reading files and the web and citing evidence; files are not changed), **Work allowed** (they take turns making changes directly, with the composer's permission when it is Auto or Bypass and Safe otherwise, with a snapshot before each statement). This browser remembers the choice, and the default is **Read allowed**.
- **What happens**: press **Start debate** and the two models speak in turn. The banner shows **Debate in progress · topic · k/n** and **Stop debate**. When it ends, **Debate finished** appears with **View conversation** and **Close**.
- **Keep in mind**: if a conversation is selected and **Continue** is on, the debate happens inside that conversation; otherwise a new conversation named `Debate: <topic>` is created. Fixed instructions are not added to a **Talk only** debate. In a **Read allowed** debate, Claude's web search and web reading and Antigravity's reading, searching and lookups are allowed without approval cards. If one statement fails, the debate stops.

### 4.7 Teams

<p align="center">
  <img src="../images/en/dark/chat-panel-team.png" alt="Teams panel (demo team “Build and review”)" width="464">
</p>

- **Where**: **Tools ▾** → **Teams**.
- **What a team is**: a group of several conversations (2 to 6) with roles. Set a conversation's role by selecting it and using **Role**, or give each member its own role name in the team editing screen.
- **Creating one**: **New team** → **Name**, **Mode** (**Parallel** or **Sequential (pipeline)**), the **Wrap-up step** checkbox and the **Wrap-up by** conversation, adding members (search and click, **▲** to move up, **Remove**) → **Save**.
- **Running**: **Run** on the team row → the task (the text in the input box is filled in beforehand) and **Permission** → **Run (n turns)**.
  - Parallel: all member conversations answer at once in their own roles.
  - Sequential: it proceeds in order, passing each conversation's answer to the next. If one step fails, it stops.
  - With the wrap-up step on, the wrap-up conversation combines the members' answers at the end.
- **Progress and result**: the banner shows **Team “…” running · k/n** and **Stop**. When it ends, a **Team result** card shows the beginning of each member's answer and **View conversation**. You can also **Stop** a running run from **Run history** in the panel.
- **Keep in mind**: each run uses as many turns of quota as there are conversations (including the wrap-up step). Team definitions are saved on the server, and run history stays in the panel only for 30 minutes after a run ends.

### 4.8 Automatic review

- **Where**: the **Auto review** box on the conversation banner and **Review settings** in **Conversation ▾**.
- **Choices**: **Off**, **Codex reviews**, **Claude reviews**, **Antigravity reviews**, **Claude and Codex review each other**.
- **What happens**: every time an answer finishes in this conversation, about 5 seconds later the reviewer model reviews that answer as a new turn in the same conversation. The progress card carries the **Auto review** mark. An answer that has been reviewed is not reviewed again. With **review each other**, Antigravity's answers are not reviewed.
- **Review settings panel**: **Review permission** (**Read-only** by default, or **Safe (edits automatic, commands ask)**), **Reviewer model** and **Effort** for each model, **Review prompt** (shared by all conversations; `{who}` is replaced by the name of the model that answered; empty means the default prompt). **Save**.
- **Keep in mind**: every turn costs one more call to the reviewer model. Per-conversation settings are saved on the server. Failed turns, debate statements and team steps are not reviewed.
- **One-off review**: buttons like **Ask Codex to review** in an answer card's **⋯** menu hand only that one answer to another model for review ([section 6](#6-what-you-can-do-from-a-turn-card)).

### 4.9 Delegation the models decide on

- **What**: this is not something a person presses. While working, a model decides on its own to hand a sub-task to a model from another company in the same conversation (conversation tool `delegate`). The tools models use are in [Internal tools the models use](agent-tools.md).
- **What you see**: the delegating turn's card gets the note **Delegated to Codex: …**, the delegated turn's progress card shows the **Delegated by Claude** mark, and its request card shows **Handed over by another model**. When it finishes, the delegating turn gets the note **✓ Codex delegate task done: …**.
- **Rules**:
  - Regular `delegate` requires a different provider and an installed model. Use [lead mode](lead-mode.md) to run multiple instances of a model.
  - The delegated turn's permission is read-only by default, and even if the model asks for more, it cannot exceed the delegating turn's permission ([Permissions](permissions.md#7-permissions-of-turns-started-by-delegation-forwarding-and-the-like)).
  - It does not delegate to models with no 5-hour or weekly limit left. `models` in `list_conversations` tells the model how much limit is left (only the windows in the plan; for Claude the weekly window per model, for Antigravity the window of the model family in use).
  - When the model delegates without waiting for the result (`wait=false`), the result comes into the delegating turn as `[Delegation result]` as soon as it is done. If the delegating turn has already finished, it is left in the conversation as a note. When waiting, it waits 600 seconds by default and up to 1,500 seconds.
- **Limits you set**: in **Forwarding and delegation between models** in ⚙ Settings, you set **Depth limit** (how deep a turn started by a model can start further turns; A→B→C is 2 levels), **Times per turn** (how many times one turn may ask, send or delegate), **5-hour limit % to keep** and **Weekly limit % to keep**. Leave a box empty for no limit (the default). Saved on the server.

### 4.10 Working models asking each other questions

- **What**: when a model talks to another conversation (or another model in the same conversation) with `send_to_conversation` and the other model's turn is running right now, the question goes into that running turn instead of starting a new turn.
- **Delivery routes**: Claude receives through its session inbox (the window's Claude turns run with the `crossSessionInbound: accept` setting), Codex through app-server's `turn/steer`, and Antigravity through a hook that runs before every model call (`hooks/handoff-agy.js`).
- **Answers**: the receiving model does not interrupt the step it is on, and answers with the `reply` tool before its next step. The answer goes back to the tool call that was waiting, or, if nobody is waiting, into the asking side's running turn.
- **Order and timing**: questions to one turn are handed over one at a time. It moves to the next question once the previous one is answered, 20 minutes pass, or the turn ends. Answers, delegation results and notes are handed over right away in the order they arrive. Even if two models ask each other at the same moment, nothing stalls, because a waiting call ends as soon as it receives the other's question.
- **When it cannot be put in**: if the other turn is not running, a new turn starts in that conversation as before (the progress card shows **Sent by a model in another conversation**). If the other turn ends without answering, the asking side gets a note saying so, with the end of the last answer.
- **Keep in mind**: Read-only and Plan only turns cannot send to other conversations or stop them (notes are allowed). The code behind this is `src/server/agent-messages.js` and `src/server/claude-inbox.js`.

### 4.11 Notes

- **What**: short notes a model leaves in a conversation with `leave_note`, and notes the server leaves (for example a record that work was stopped at another conversation's request).
- **On screen**: they show in the record as **Note** cards. When several come in a row they fold into one **n notes** line, which unfolds when clicked. **Select this conversation** on the card takes you to that conversation.
- **Keep in mind**: in a conversation several models share, a note left in their own conversation becomes the way the models tell each other things. Other models see the note through `read_conversation` and in their next turn.

### 4.12 Lead mode

Open **Options ▾ → Lead mode** in the composer. Choose one lead. **Manual** lets you specify each worker’s model, effort and role. **Automatic** lets the lead choose the number of workers, models and efforts and explain its choices.

The list comes from the CLIs on this PC. **Refresh models** picks up new models and efforts and keeps the roles you entered. Replace highlighted choices that are no longer available. In Automatic, the lead can refresh the list while working.

<p align="center">
  <img src="../images/en/dark/chat-lead-manual.png" alt="A manually chosen lead and two workers" width="692">
</p>

Workers use separate sessions in the same folder. Stop a single worker on its card, or stop the lead to cancel its entire group. See [Using lead mode and managing capacity](lead-mode.md).

---

## 5. Watching progress and stepping in

### 5.1 Progress card and steps

<p align="center">
  <img src="../images/en/dark/chat-card-running.png" alt="Running Claude card: elapsed time, folder, Instructions, Stop, and the unfolded Working step list" width="100%">
</p>

- **What**: a sent request first appears as a request card ("User → Claude", "Sent"), then as a progress card ("Claude · in progress 12s"). The progress card's head shows the start time, the folder name, the model and effort, and whichever marks apply (**Instructions**, **Auto review**, **Ultracode**, **Fork**, **Forwarded**, **Sent by a model in another conversation**, **Team**, **Delegated by …**, **Role**).
- **Steps line**: above the answer a line **Working · Command n · Read n · Search n · Edit n · Web n · Thinking n · Failed n · elapsed time** appears, and while running, the current step is shown beside it. Click it to unfold the step list (thinking, tool calls, things said along the way), and click one step to see its full content. When it ends, it folds into **Steps · n steps · time**. A command row of a Codex turn ends with a ▤ button; press it and the command's live output opens in a **Command output** tab of the [side pane](side-pane.md#the-output-of-commands-codex-runs) (when the terminal feature is on and Codex runs through app-server).
- **Long turns** show 100 steps at a time. The total includes subagent steps. Pick a range or use **Previous** and **Next**. The page stays put while you read earlier steps. Press **Last** to follow new steps again.
- **Subagents**: when Claude uses a subagent (the Agent tool), the call is one row **⑂ Subagent · (description)** that ends with the figures Claude Code reports: **Running** (**Running in the background** for a background agent), **Done**, **Failed** or **Stopped**, the time taken, **n tool uses** and **n tokens**. While it runs, the description's place shows what the agent is doing now. Click the row and the steps the agent took itself (thinking, tool calls, things said along the way) unfold inside a dashed line. Subagent steps have no count limit. When they continue on another page, the agent’s name appears again above them. The counts in the head line (**Subagent n** among them) cover only the steps the turn took itself. While it runs, the current step beside the head line reads **(agent description) › (step)**. What a subagent says does not go into the answer. The tokens at the end of the row are those of the agent's last call (its context and output); the sum over all its calls is in the [usage panel](#102-usage-panel) and the helper session list. A turn that used a background agent stays in progress until the agent is done and Claude has answered its result, and the answer holds both replies. The picture is at the end of this section.
- **Tool lines**: below the card, **⚙ tool name · content** (latest 30) and **ℹ Notice** lines pile up. When it ends, **elapsed time · input · (cache) · output · model** and **Changed files: …** are added. A Claude turn that used subagents adds **· subagents etc. input n · output n**. Click a changed file name and a tab for that file opens in the [side pane](side-pane.md) on the right, showing the turn's change.
- **Scrolling**: while a turn runs, the conversation area and an unfolded step list follow new text and new steps down to the bottom. While you scroll up to read, they do not pull you down; scroll back to the bottom or press **n new ↓** or **↓ To bottom** and they follow again. Only your own scrolling changes whether they follow.
- **After it finishes**: once the answer is in the shared record, the progress card disappears and turns into a record card. You can unfold the **Steps** line on the record card too (only for turns sent from this window). A stopped or failed turn stays as a marked card, as in [5.7](#57-finished-turns-done-stopped-failed).
- **Keep in mind**: the server sends progress over an event stream (`/api/events`), so you see the same progress when you open the window on another device. If the connection drops it reconnects after 3 seconds and then receives the progress of running turns from the beginning again. If the answer is empty, **⚠ The answer is empty** is added.

<p align="center">
  <img src="../images/en/dark/chat-steps-subagent.png" alt="The steps of a Claude turn that used a subagent: the subagent row ending with status, time, tool uses and tokens, and the subagent's own steps below it inside a dashed line" width="100%">
</p>

### 5.2 Running indicators

- In the conversation list, a dot blinks before the name of a running conversation.
- The dot next to the header title is lit while connected to the server. If the server cannot be reached, a bar "Cannot reach the server. It resumes automatically once reconnected." appears above the records.
- At the very bottom of the **Tools ▾** menu there is a status line "n records · size · updated time".

### 5.3 Stopping

- **Just this job**: **Stop** on the progress card. If it is running, the CLI is ended together with the commands it started (a shell, npm, a dev server and so on; on Windows the whole process tree, with `taskkill /T`); if it is queued, it is taken out of the queue and ends as "Cancelled while queued". The stopped turn's card stays under its request, marked **■ Stopped** ([5.7](#57-finished-turns-done-stopped-failed)).
- **Everything**: **Stop all** to the right of the input box. Shown only when there is running or queued work, it stops all unfinished work on this server (including work in other conversations).
- **Debates and teams**: **Stop debate** and **Stop** on the banner.

### 5.4 Replacing with a new request (interrupt and run now)

You can interrupt an earlier turn only when the new request is waiting for the same model in the same conversation or session. The new request gets priority. Work in other conversations continues.

- Press Ctrl+Enter when sending a new request.
- For a request already in the queue, choose **Run now** on its card. With the composer empty, you can also choose **Interrupt and run now** or press Enter.

### 5.5 The queue and the number of concurrent runs

The card shows the request’s position in the model’s queue and why it is waiting. It updates when either changes and shows the current state after reconnection.

| Reason for waiting | What you can do |
|---|---|
| Same model busy in this conversation or session | Wait for the earlier turn to finish or choose **Run now** to interrupt it. |
| Model at its concurrency limit | The request starts automatically when a slot opens. **Concurrency settings** takes you to the **Concurrent runs** selector in Settings. |
| Claude CLI updating | The request starts automatically when the update finishes. Set `CLAUDE_AUTO_UPDATE=0` to disable automatic updates. |

When the composer is empty and all pending requests are waiting for a slot or an update, the send button reads **Waiting** and is disabled. **Stop** on a card cancels only that queued request.

In ⚙ Settings → **Behaviour** → **Concurrent runs**, choose 1, 2, 3 (default), 4 or **Unlimited**. Different conversations can run at the same time within the limit, even in the same folder. **Unlimited** removes only the per-model concurrency limit. Turn order within each conversation, Claude CLI update waits and provider usage limits still apply. A `work_branch` job in a separate copy can run alongside the original conversation and counts toward any numeric limit.

- **Keep in mind**: by default a turn has no time limit. ⚙ Settings → **Behaviour** → **Turn time limit** sets one from 30 minutes to 24 hours, and a model can change it when you ask (settings key `turnTimeoutMin`). The stop button always works.

### 5.6 Approval cards

- When a model tries to run a command or similar under Safe permission, a **⚠ Approval request · model** card appears below the records. The card's buttons, how long it waits, and answering from other devices are in [Permissions and approval cards](permissions.md). If browser notifications are on, a sound plays when a card appears too, and when the tab is hidden its title changes to "(n) Approval request · ACC Studio".

### 5.7 Finished turns: done, stopped, failed

- **What**: the server records how each turn ended, and the window shows it in three ways.

| Mark | When | What the card looks like |
|---|---|---|
| (no mark) done | The turn finished its answer | The running card turns into a record card. If no shared record has come 8 seconds after the end, the running card's header gets **· record pending** (only on a turn that succeeded). |
| **■ Stopped** (grey) | Stopped with **Stop** or **Stop all**, cut off for a new request ([5.4](#54-replacing-with-a-new-request-interrupt-and-run-now)), cancelled while queued, a debate or team stopped | Dim grey left line. The answer text and steps up to the stop, and a reason line (for example **Stopped by the user**, **Stopped: replaced by a new request**, **Cancelled while queued**, **Stopped: timed out**). The reason line is a fixed phrase in the current window language. |
| **✕ Failed** (red) | An error, or a timeout (when `AGENT_CHAT_JOB_TIMEOUT_MS` is set) | Red left line. A **⚠ error message** (the text the CLI or the server left, as it is), and the failed steps (✕) in the steps |

- **Where it sits**: a stopped or failed card does not stay at the bottom; it sits right under its own request card, in time order. When the same request went to several models, it takes its place among that request's other answers by time.
- **After a reload**: it is kept in the server's turn record (the step files), so after a reload, or in a window on another device, it is drawn again in the same place with the same mark. When the request is not in the shared record yet (the CLIs write a stopped request only when their next turn finishes), the card draws the request card with it. This holds too for a turn that moved to a new session because the context passed the new session threshold, and for the first turn of a new conversation that ended without an answer: after a reload or a server restart the request and the card are in place, and such a new conversation is listed under its request text as its title.
- **Show all**: with no conversation selected, the stopped and failed turns of every session on screen are drawn the same way, and the cards carry `⌂ project`. They follow the model, folder and computer choices in **Filter**.
- **What you can do on the card**: **Reuse the same request** in the header puts that request in the input box (change it and send, and it becomes a new turn in the same conversation). ⧉ copy and the ⋯ menu are there too.
- **Notifications**: the browser notification's title says **Claude Done**, **Claude Stopped** or **Claude Failed** ([13.2](#132-browser-notifications)).
- **Keep in mind**: only turns this window (the server) ran have their way of ending recorded. A turn stopped in a terminal or a desktop app shows only what the shared record holds. Automatic review does not review a failed or stopped turn. Through the API, `/api/steps?view=summary` (one conversation) and `/api/steps?view=ended&sessions=…&since=…` (several sessions) give `ok:false`, `end`, `error`, `request` and `text` for stopped and failed turns.

---

## 6. What you can do from a turn card

<p align="center">
  <img src="../images/en/dark/chat-card-answer-menu.png" alt="The ⋯ menu of an answer card in the record, opened" width="100%">
</p>

*The **⧉** to the left of **⋯** is the copy button.*

At the right of a record card's head are **⧉** (copy content) and **⋯** (this turn's menu). Long answers (over 1,200 characters) are folded; unfold them with **Show all** / **Collapse** at the bottom.

| **⋯** menu item | On which cards | What it does |
|---|---|---|
| **Select this conversation** | All cards | Selects the conversation this card belongs to. |
| **Ask Claude to review**, **Ask Codex to review**, **Ask Antigravity to review** | Answer cards (except the model's own) | Quotes that answer and sends a "review this" request to that model as a new turn in the same conversation. The permission is the composer's value. |
| **Copy session ID** | All cards | Copies only a reference to that card's session: `Claude session <ID>` (for Codex `Codex session <ID>`, for Antigravity `Antigravity session <ID>`). No command and no sentence after it. Paste it into another conversation's input box or give it to another model to point at "this session". The window's tools find a conversation from the full ID of any of its sessions ([Internal tools the models use](agent-tools.md#how-the-tools-are-attached-and-common-rules)). To continue the session in a terminal, use **In terminal**. |
| **In terminal** | Answer cards | Opens that session again in a terminal ([section 12](#12-opening-in-other-apps)). |
| **Changed files** | Answer cards | Shows below the card, as **Changed files: …**, the file changes recorded within 2 minutes before and after that turn. Click a file name to open the turn's change in the [side pane](side-pane.md). Only turns sent from this window are recorded. |
| **Revert** | Answer cards | Returns the folder to the snapshot from before that turn started ([section 9](#9-snapshots-and-reverting)). |
| **Fork here** | All cards | Splits off a new conversation with the content up to this turn ([4.5](#45-fork-branching)). |
| **To another conversation** | Answer cards | Forwards this answer to another conversation ([4.4](#44-forwarding-to-another-conversation)). |
| **Put back in the input box** | Request cards | Puts that request text into the input box. You can edit it and send it again. |
| **Reuse the same request** | Answer cards | Puts the request text this answer replied to into the input box. Sending it adds a new turn to the same conversation. |
| **Work history** | All cards | Opens this conversation's work record screen (`/versions#c=…`). |

The sender shown on a request card is one of **User**, **Handed over by another model**, **Model in another conversation**, **Auto review** and **Debate**.

---

## 7. Fixed instructions and roles

### 7.1 Fixed instructions

<p align="center">
  <img src="../images/en/dark/chat-panel-instructions.png" alt="Fixed instructions panel: global instructions and this folder's instructions" width="464">
</p>

- **Where**: **Instructions** in the composer's folder row. While instructions apply, the button changes to **Instructions on** and changes colour.
- **Panel**:
  - The **Apply to every folder (global)** box, the **On** checkbox, **Applies to** (**All models**, **Claude only**, **Codex only**, **Antigravity only**), **Save global**.
  - The **This folder only · current working folder** box, **On**, **Applies to**, **Save folder**, **Delete this folder's instructions**.
  - The **Folders with instructions** list with an open button on each row (it switches the working folder to that folder and opens the panel again).
  - **What is actually added in this folder now**.
- **What happens**: the text you write is automatically put in front of every request sent from this window and goes to the model. When there are both global and folder instructions, the global ones come first. The shared record keeps only the request itself.
- **Keep in mind**: they are not added to **Talk only** debate statements. Each set of instructions can be up to 4,000 characters. They are saved on the server and apply the same on every device. They take effect from the next turn.

### 7.2 Roles

- **Where**: after selecting a conversation, **Conversation ▾** → **Role**. When a role is set, the menu item reads **Role: name**.
- **Panel**: **Role name** (40 characters), role instructions (2,000 characters), **Save**, **Clear role**.
- **What happens**: every request sent to this conversation starts with `[Role] In this conversation you take the role '○○'.` plus the role instructions. In team runs it is shown under this role name. The conversation list shows **name**.
- **Keep in mind**: it is not added to debate statements. Saved on the server.

---

## 8. Schedules and the digest

<p align="center">
  <img src="../images/en/dark/chat-panel-schedule.png" alt="Schedules panel: one schedule (weekdays 09:00, “Morning test check”) and the daily digest" width="464">
</p>

- **Where**: **Tools ▾** → **Schedules**.

### 8.1 Scheduled runs

- **Creating one**: **New schedule** → **Name**, **Time**, **If missed** (**⚙ As in settings**, **Skip**, **Run if within 1, 3, 6, 12 or 24 hours**, **Run however late (no limit)**), **Days** (none checked means every day), **Receiving model**, **Model**, **Effort**, **Permission**, **Conversation** (**New conversation each time** or **Continue the same conversation**), working folder, the instruction to run → **Save**.
- **Schedule row**: name, time, days, model, folder and conversation mode, the start of the instruction, the next run time, the last run result (success/failure), and the buttons **Turn off**/**Turn on**, **Run now**, **Edit**, **Delete** (asks once more).
- **What happens**: at the set time (Korea time) it sends that instruction to that model. Results pile up in the list as a **◷ name** conversation (**◷ name month-day** with a new conversation each time).
- **Keep in mind**:
  - This server must be running for it to run. The server checks scheduled times every 30 seconds. A run missed while the server was off follows the schedule's **If missed** value, or with **⚙ As in settings** ⚙ Settings → **Behaviour** → **Missed scheduled runs** (default **Skip**). Skipping records a schedule more than 3 minutes late as "Skipped: the scheduled time was missed"; a set time runs it once within that time. A model can change it when you ask (settings key `missedRuns`).
  - Each run uses that model's limit.
  - The instruction can be up to 4,000 characters. It is not saved if the folder does not exist.
  - Turns started by a schedule do not get the models' settings tool.

### 8.2 Daily digest

- **Where**: the **Daily digest** row in the same panel. The **Every day** checkbox, a time (default 08:30), **Save**, **Make now**.
- **What happens**: Haiku groups the last 24 hours of the shared record by conversation and writes `Today's work digest` (a one-line overview, 1 to 3 lines per conversation, what is left), in the window's language. One call a day. The result is saved in `<program folder>\handoff\digests\YYYY-MM-DD.md`, and when it is made it opens as a **Digest date** card below the banner (**Close**).
- **Earlier digests**: press a date button in the panel (latest 14) to open that day's digest.
- **Keep in mind**: nothing is made if there are no records in the last 24 hours. With many records it is cut at 40,000 characters and the remaining conversations are left out.

---

## 9. Snapshots and reverting

<p align="center">
  <img src="../images/en/dark/chat-panel-snapshots.png" alt="Snapshots panel" width="464">
</p>

- **Where**: **Options ▾** → **Snapshots** (current working folder), **Conversation ▾** → **Snapshots** (that conversation's folder), an answer card's **⋯** → **Revert** (before that turn).
- **What**: the state of a folder's files (except files listed in `.gitignore`) stored inside git. When **Automatic snapshot before each turn** is on, one is saved automatically before a turn with a permission that can change files starts.
- **Default state**: on a server with the work record feature on (the default) this automatic saving is off by default; on a server with the work record feature off it is on by default. The checkbox in the panel shows whether a snapshot is really taken before a turn (since 1.5.0).
- **Panel**: the folder path, the **Automatic snapshot before each turn (when the permission allows file changes)** checkbox (saved on the server), **Snapshot now**, the snapshot list (up to 100; time, model, kind **Before turn**/**Manual**/**State right before a revert**, the first 7 characters of the commit, "same as the previous one", revert history, request text) and **Revert** on each row.
- **Reverting**: pressing it first shows the list of files that will change (up to 15; deleted, restored, reverted) and asks once more. Press **Continue** to change only the files back to that point. Commits and branches are not touched. The state right before the revert is also kept as a snapshot, so you can revert again. When it finishes, it tells you how many files were restored and deleted.
- **Keep in mind**:
  - The folder must be a git repository. Otherwise you see "This folder is not a git repository, so snapshots cannot be made." and a **Create a git repository for snapshots** button. Pressing it asks once more and runs `git init` in that folder.
  - **Revert** looks for a "before turn" snapshot within the 3 hours before that turn's time. If there is none, it tells you "No snapshot was saved before this turn". Only turns sent from this window qualify.
  - In project folders with the work record (`/versions`) on, a separate per-turn record is kept. For that, see [Work record](version-control.md).

---

## 10. Usage and limit display

<p align="center">
  <img src="../images/en/dark/chat-limits.png" alt="Limit badges at the right of the header (5-hour and weekly use per model)" width="672">
</p>

<p align="center">
  <img src="../images/en/dark/chat-panel-usage.png" alt="Subscription limits and a usage comparison above tokens and API estimates for seven selected dates" width="464">
</p>

### 10.1 Limit badges in the header

- **Where**: at the right of the header, left of **Tools ▾**. Hidden when the window is 1,180 px wide or less.
- **What you see**: **5-hour n%** and **Weekly n%** for each model. 75% or more is yellow, 90% or more red. A window not in the plan shows **None**, an old value past its reset shows **—**, and a value older than 26 hours is shown faded. Hover over a number to see when it was recorded.
- **When clicked**: the usage panel opens.

### 10.2 Usage panel

- **Where**: **Tools ▾** → **Usage**, or the limit badges.
- **Contents**:
  - **Subscription limits** appear first. Check five-hour and weekly usage, reset times and the latest update for each model. Some tools also report the plan, credit balance and overage status. Claude lists model-specific limits such as **Fable · Weekly** below the combined five-hour and weekly limits.
  - The table below compares **today, the last 7 days and all time**. The API estimates for the past seven days follow. These figures stay the same when you change the dates below.
  - Click **Date range ↓** to jump to the controls below the comparison. The default is the last 14 days. Choose today, yesterday, the last 7, 14, 30 or 90 days, this month, last month or all time for an immediate report. Reopening the panel takes you back to the limits and keeps the selected dates.
  - Choose a **Start date** and **End date** and click **Apply**. Both dates count in Korea time (KST). Set both to the same day for a single day. The latest possible date is today. While you edit, the dates above the totals identify the last applied range.
  - **Total tokens** adds output to input, including cache. It counts each subagent, helper thread and helper model once. For subagent and helper thread rows the Turns column counts agents or threads.
  - In **API estimate for selected dates**, Claude includes the helper and subagents. GPT includes Codex helper threads.
  - The server keeps token usage by model indefinitely. Choose **All time** to see it from the first recorded day. Selecting a period changes only the view. Saved totals survive server restarts and CLI cleanup. Each local, standalone or remote server keeps its own history.
  - Expand **Daily tokens and API estimates** for input, output, total tokens and costs by date. Periods longer than 366 days show only days with usage. **By model** and **Subagents by day** follow the same selection. The last 15 turns in the period show subagent usage below input and output with a plus sign.
- **How subagents etc. are counted**: when a turn ends, Claude Code reports the usage per model (`model_usage_since_last_result`) and the main conversation's own usage (`usage`) apart. What the first has beyond the second is **Subagents etc.**: mostly subagents, plus, if any, calls made outside the main conversation such as an auto-mode check or a context compaction. A turn with several results, like one with a background agent, adds them all up. Turns that ended before 1.6.0 have no such figure. **Helper threads** belong to Codex turns in this window. The first observed total counts on the date of the latest measurement at that point. Later increases count toward the date and model of the new measurement. A thread active on several days counts once in the thread count for the whole period.
- **Where the limit values come from**: for Codex, the latest value left in the Codex session files (with the app-server runner it updates during a turn too); for Claude, the value reported by this window's Claude turns or `claude /usage` (no model call, at most once every 10 minutes); for Antigravity, the remaining ratio reported by agy's `/usage`, turned into a usage figure. If there is no value yet, "No limit information reported yet" is shown with the conditions under which it fills in.
- For **GPT-6.3 Astra**, the `gpt-6.3-astra` row in **By model** shows the USD estimate for the selected period. Helper threads have their own row and contribute to the GPT total for the selected dates. [Rates by request size and cache usage](operations.md#cost-estimates-in-the-usage-tab)
- **How the API-equivalent cost is calculated**: for Claude, how much the session total reported by the CLI each turn (`total_cost_usd`) grew over the previous record of the same session. That figure already covers the subagents, so the tables move the tokens of subagents etc. at standard rates onto the **Subagents etc.** row; the two rows together are the turn's cost. A first turn that brings a total built up outside the window is priced by multiplying its tokens by standard rates, and since 1.6.0 the subagents' tokens are part of that (before, a new session's first turn that used subagents lost their share). For Codex helper threads, GPT and Gemini it is an estimate that multiplies the recorded tokens by standard text rates. Models with no rate and turns that cannot be converted are left out of the total and shown as **(n turns left out)**. It can differ from the subscription bill.
- **Keep in mind**: only turns that went through this window are counted. Turns run directly in the desktop app or a terminal are left out. Antigravity models are grouped into one row regardless of effort, with the number of turns per effort written beside it. When a new turn ends or a limit changes, an open panel refreshes by itself.

---

## 11. Context usage, new sessions and compaction recovery

### 11.1 Context usage

<p align="center">
  <img src="../images/en/dark/chat-context-usage.png" alt="Context usage opened: a row each for Claude, Codex and Antigravity with the model, a bar with the new-session tick, … % used (… of … tokens) and when it was measured" width="100%">
</p>

- **What**: how full each model's context window is in the selected conversation. It works the way Claude Code's `/context` puts it: the tokens the session's latest model call carried, divided by that model's context window. For example **23% used (46k of 200k tokens)**.
- **Where**: in the row of buttons under the input box, after ＋, ⇢ and ◉: a small button with a bar and a percent.
- **The value on the button**: that of the receiving model. Under **Multiple models** it is the highest of the models that are in; with no session of that model yet (a new conversation, or none selected) it is **—**. When any model's usage reaches **New session threshold** in ⚙ Settings, the button turns warning yellow, and hovering shows **Past the new-session mark (200k tokens): the next turn goes on in a new session**. At phone width it shows the percent without the bar.
- **When clicked**: a menu opens upward. The head says **Context usage** and **tick = new session at 200k tokens**; below it Claude, Codex and Antigravity each get a row (Antigravity only when the agy CLI is there) with:
  - the name and the model the session used (for example `claude-opus-…`);
  - **estimate** (when the value or the window is an estimate), **In progress** (a value taken while the turn runs) and the time it was measured;
  - a bar in the model's colour with a bright upright tick where the new-session threshold is. With the threshold **Off**, or larger than the window, there is no tick;
  - **23% used (46k of 200k tokens)**, or **—** when that model has no value.
- **How each company is measured**:

| Model | Tokens used | Context window |
|---|---|---|
| Claude | Input + cache reads + cache writes of the session's latest model call. While a turn runs it changes with every model call. | Read by running `claude -p /context --model <model>` without a session. No model is called (0 tokens, no cost, about 2 seconds); it is read once per model and kept in `state/context-windows.json`. Before it is read, or after a failed read (tried again 30 minutes later), the table value below is used and marked **estimate**. |
| Codex | As the Codex app counts it: the total tokens of the latest call (`last.totalTokens` of `thread/tokenUsage/updated`). | `modelContextWindow` from the same notification. |
| Antigravity | agy reports only a turn's total, so that total divided by the number of model calls (tool calls + 1) is taken as the size of the latest call. | agy does not report it, so a table of known models is used (Gemini 1,048,576, Antigravity's Claude models 200,000, GPT-OSS 131,072 tokens). The Antigravity row is therefore always **estimate**. |

- **When it updates**: when a conversation is picked, when a turn ends, when a model call's usage arrives while a turn runs (the server event `ctx.usage`), and when you click the button.
- **Keep in mind**: it is computed from the records of turns this window ran. Turns that continued the same session in a terminal are not counted. The values can also be read with `GET /api/context-usage?root=<conversation>`. How it relates to the new-session threshold is in 11.2 right below.

### 11.2 Moving to a new session (the inherited context pack)

- **What**: when the context of the session being continued grows large, the next turn starts in a new session of the same model within the same conversation. A tailored pack (recent turns, a table of contents of earlier records, notes on related files, the decisions so far) is pasted into the new session as `[Context carried over]`. For the rest, the model pulls out only what it needs with the `turn_context` tool.
- **Threshold**: **New session threshold** in ⚙ Settings (**Off**, **100K tokens**, **200K tokens**, **400K tokens**, **600K tokens**; default 200K). It moves over when the context of the previous model call is at or above the threshold.
- **The same value as context usage**: the "context of the previous model call" that decides the move is the same value as "tokens used" in [11.1](#111-context-usage): input plus cache for Claude, input plus output of the latest call for Codex (calls of subagents left out), the estimated size of the latest call for Antigravity. So when the context usage bar reaches the tick and the button turns yellow, the next turn to that model starts in a new session.
- **On screen**: that turn's progress card gets the note **The resumed session's context is about nK tokens (threshold nK), so it continues in a new session · tailored pack about n.nK tokens**. The conversation stays the same; only the number of sessions grows.
- **Keep in mind**: it needs the turn record store (the work record feature). It does not apply to debates, forks or workspace turns.

### 11.3 Compaction recovery

- **What**: in project folders with the work record on, after Claude or Codex compacts its own conversation, the next turn gets the currently valid decisions and a record index pasted in once. This lets the model find context lost to compaction again.
- **Keep in mind**: there is no button to turn it on or off. The detailed behaviour is covered by [Work record](version-control.md) and [How it works](how-it-works.md).

---

## 12. Opening in other apps

These features work only on Windows. The server uses `cmd.exe`, `start`, Windows Terminal (`wt.exe`) and registry lookups (`reg.exe`). They also work only in a window opened on this PC. Pressing them on another device gives the error "Can be opened only from a window on this PC".

- **Where**: the **Open elsewhere** group in **Conversation ▾**, and **In terminal** in an answer card's **⋯**.
- **Claude in terminal**, **Codex in terminal**, **Antigravity in terminal**: open that model's latest session in that conversation again in a new terminal window. With Windows Terminal it opens there; otherwise in Command Prompt. The commands run are `claude --resume <ID>`, `codex resume <ID>` and `agy --conversation <ID>`, starting in the working folder.
- **Open in Claude app**: if the Claude desktop app already knows the session (a session the app made or one already handed over), it opens that session's window with a `claude://` link.
- **Hand over to Claude app**: registers the latest Claude session continued in this window with the desktop app and opens it. It asks once more (**Continue**), runs `claude --desktop --resume <ID>` in a minimized window, then waits up to 20 seconds until it is registered in the app's list. Meanwhile the button reads **Opening…**.
  - After handing it over, continue in only one of the window and the app. Using the same session from both makes the records diverge.
  - If that session's history file is not on this PC (a conversation made on another PC), it cannot be handed over.
  - If registration is not confirmed within 20 seconds, you get an error. If a minimized claude window is left on the taskbar, it shows the actual reason.
- **Open in Codex app**: opens it in the Codex desktop app with a `codex://threads/<ID>` link. Conversations the window made do not appear in the app's list, so you open them with this button. It fails if `codex://` links are not registered or that thread's file is not on this PC.
- **Keep in mind**: handing over to the app and opening in the Codex app are refused while that conversation is running or queued in the window. Antigravity has no desktop app button (terminal only).

---

## 13. Convenience features

### 13.1 Look and colours

<p align="center">
  <img src="../images/en/dark/chat-mobile.png" alt="Chat window at phone width: the accent-coloured top bar, dark backgrounds, cards with their model's colour line" width="375">
</p>

- **There is one theme.** There is nothing to choose; the chat window, work record, backup, cluster and login screens all have the same look.
- **Style**: the style of a terminal.
  - A monospaced font (Consolas, Cascadia Mono and others, with Malgun Gothic and others for Korean). The window's frame is 13 px; the conversation text (in request and answer cards), being read at length, is 14 px with a line height of 1.6, and 15 px on a phone. The smallest text is 11 px.
  - All corners are square. Only status dots and the spinning progress mark are round.
  - The top bar is dark text on the accent colour. Buttons on it have no background and dark text, and things that need a status colour, such as the limit badges, sit in small dark chips (coloured text on the accent would be hard to read).
  - Floating boxes such as menus, dialogs and toasts are set off by a 1 px accent-coloured border.
  - Scroll bars are thin, and colour changes take at most 0.1 seconds. With reduced motion turned on in the operating system, blinking and transitions are all off.
- **Colour is used only where it means something.** Backgrounds and text are neutral (pure white and pure black are avoided against glare), and colour carries only the five meanings below.

| Colour | Meaning | Where |
|---|---|---|
| Lime green (the accent) | What is picked, the main action, progress and success | The top bar, picked tabs and chips (dark text on the accent), panel titles, main buttons such as **Send**, the focus outline, links, the left line of the user's request cards, the in-progress dot |
| Orange · teal · violet | Claude · Codex · Antigravity | Model names and tags, the left line of answer cards, the background of the picked model tab, the ■ on **Multiple models** buttons, the context usage bars. **↯ Ultracode** when on is filled with Claude's colour |
| Yellow | Waiting, warning | Approval request cards, limits at 75% or more, context usage past the new-session threshold, the text found by record search |
| Red | Failure, deleting | **✕ Failed** and the left line of a failed card, error messages, **Delete conversation**, limits at 90% or more |
| Grey | Stopped, secondary | **■ Stopped** and the left line of a stopped card, secondary text |

- **Picked rows**: a row with a lot in it, such as the picked conversation in the list, is not inverted; it gets a faint green background, a 2 px accent line on the left and a bright title only. That keeps the colours of the model tags in it readable.
- **Legibility targets**: body text at least 7:1 contrast against its background, small and secondary text at least 4.5:1 on every background, dark text on the accent or a model colour at least 7:1. The computed values are: body text 13.7:1, secondary text 6.4:1 (5.2:1 on the background with the least contrast), the accent 11.0:1, dark text on the accent and model colours 7.1 to 11.1:1. State is never told by colour alone; symbols and words such as ■ ✕ ⚠ go with it.
- **Keep in mind**: the colour values live in one place, the `:root` variables (`--accent`, `--claude`, `--danger` and so on) at the top of `web/chat-ui.css`, which every screen reads.

### 13.2 Browser notifications

- **Where**: ⚙ Settings → **This device** → **Notify with a sound and a notification when a turn finishes**.
- **What happens**: turning it on plays a short sound as a check, and the first time the browser asks to allow notifications. After that, a short sound plays when a turn ends or an approval card appears. When the tab is hidden, a browser notification appears according to how the turn ended: **Claude Done** (with the start of the answer), **Claude Stopped** or **Claude Failed** (with the reason), and a number is added to the tab title.
- **Keep in mind**: saved in this browser. Notification windows appear only if you allow browser notifications.

### 13.3 New version notice and automatic reload

- **The update banner** compares the open window with the running server. Even a server-only change can show **⟳ Refresh**. On the server PC, a staged version can also show **Apply live** or **Restart server**. [See the three banners](screens.md)
- **When clicked**: it reloads while keeping your draft, attachments, selected conversation, receiving model and permission.
- **Automatic**: when the tab is hidden, no work is running and no right-side panel is open, it reloads by itself (checked every 20 seconds).

### 13.4 Phones and narrow screens

- 1,180 px wide or less: the right-side panel opens over the screen, and clicking the dark area outside closes it. The limit badges are hidden.
- 900 px wide or less: the conversation list is hidden; open it with **☰**.
- 641 px wide or more: the upper part of the composer is two lines at every width (the model tabs with permission and **Options ▾** on the first, the model row on the second). When the model row is short of room, its pickers and buttons shrink and **↯ Ultracode** keeps only ↯.
- 640 px wide or less: the top bar grows to 44 px and the title text is hidden. The composer always shows only the model tabs and the model row; permission, **Options ▾** and the folder row unfold with **Permission · folder ▾**. The buttons of **Multiple models** share the width equally and hide the effort (it is in each button's menu and tooltip); a button left on the default model shows just the model name. The **Permission · folder ▾** button shrinks when the row is narrow. The context usage button shows only the percent. Pickers and input boxes use 16 px text (so an iPhone does not zoom in). The extra details on the banner are hidden, and **Auto review** moves into **Conversation ▾**. Drawer panels and the [side pane](side-pane.md) cover the whole screen. The steps header wraps, and long paths and addresses in unfolded steps wrap inside the card instead of pushing it sideways.
- On touch screens, buttons and input boxes get bigger.
- To connect from other devices, start the server with whichever of `--lan`, `--proxy` or `--tunnel-port` fits and sign in with the password ([Access from outside](remote-access.md), [Sign-in, outside access and secret vault](security.md)).

### 13.5 Other conveniences

- **New item notice and following**: at the bottom, the view follows new records and text in progress. While you are scrolled up it does not pull you down; when new records arrive a **n new ↓** button appears, and when you are far up, **↓ To bottom**. Press it or scroll to the bottom yourself and it follows again. Only your own scrolling changes whether it follows (the program moving the view does not).
- **Esc**: closes, in this order, an open menu → an open conversation list → an open panel.
- **Toasts**: confirmation and error messages show briefly in a corner of the screen and close when clicked.
- **Prompt boxes**: name inputs and "Continue?" questions appear as boxes inside the window. Enter confirms; Esc or clicking outside cancels.
- **Copying code blocks**: code blocks in answers have a copy button.

### 13.6 Side pane

- **What**: a panel on the right of the conversation.
  - **File** (❐): opens files as tabs to show their text (line numbers, highlighting), a Markdown preview, pictures and the turn's change.
  - **Terminal** (❯): opens a shell (PowerShell on Windows) in the conversation's working folder for you to type in. Commands a model runs with its `terminal` tool show here live too, and when a model asks for input (**Input needed**) you type it in that tab. The output of commands Codex runs shows in read-only **Command output** (▤) tabs.
  - **Browser** (◎): runs this PC's Chrome without a window, shows its picture in the tab and hands back clicks, the wheel and keys. It has its own profile, so sign-ins stay. A model opens and reads pages with its `browser` tool and hands things a person must do, such as signing in, over with **The model is waiting: …** and **Continue**.
  - **[Connect a Chrome tab](side-pane.md#connect-a-chrome-tab)** (◉) provides the extension and connects a tab you choose on a signed-in device. Auto-connect skips the code. Auto and Bypass execute immediately. Safe lets you choose the scope. Read only and Plan block clicks and typing. Closing the toolbar popup keeps the link active. Click the numbered icon to review pending requests.
- **Where**: it opens by itself when you click a file link in an answer or a file name under **Changed files**. **Tools ▾** → **Side pane** opens it too. Under **Files ▾** → **New tab**, choose **New terminal**, **New browser tab** or **Connect a Chrome tab**.
- **Keep in mind**:
  - File tabs open only files in the conversation's working folders or a registered project folder, or files its turn records name. They never open the server's password or state folder, and a file whose name suggests secrets opens only after a confirmation in a window opened on this PC. After a reload the file tabs left open come back per conversation (this browser remembers them).
  - Terminals exist only with `node-pty` (an optional install) or the Codex CLI. Running through the Codex CLI calls no model and uses no limit. Up to 8 at once.
  - The browser opens only `http` and `https` and never this server's own address. Downloads, uploads and sound do not work. Up to 6 tabs.
  - Other devices only watch terminals and browser tabs. ⚙ Settings → **Side pane** in a window opened on this PC can allow terminal input and browser control from other devices (off by default).
  - Each conversation has its own tabs. Picking another conversation shows its tabs only (the previous one's are hidden, not closed), and tabs opened in the whole view form a set of their own. When a terminal or the browser of another conversation waits for input, the screen stays and that conversation's row in the list gets **❯ Input needed** ([Tabs per conversation](side-pane.md#tabs-per-conversation)).
  - Drag its border to change the width (this browser remembers it), and use ⤢ to cover the conversation area for a wide view. Details are in [Side pane](side-pane.md).

---

## 14. The ⚙ settings panel

**[AI accounts](settings.md#ai-accounts)** lets you add Claude and Codex logins and choose one for each conversation. For Antigravity, choose **Save current account** to give a login a name, then **Sign in with another account** to switch. Each execution PC uses one active account at a time. Google sign-in is required when switching.

- **Where**: **⚙** at the far right of the header.
- **What happens**: changes are saved immediately. Only the **This device** items are saved in this browser; the rest are saved on the server and used the same on PC and phone.
- **Groups**: **Language** (Auto, 한국어, English; saved on the server and applied to every device), **Per-model defaults** (model and effort for Claude, Codex and Antigravity; **Tool default** uses each CLI's setting as it is; also used by schedules, automatic review, teams and delegation that do not set a model of their own), **When the window first opens** (receiving model, permission, working folder), **Behaviour** (titling, concurrent runs, new session threshold, turn time limit, missed scheduled runs), **Forwarding and delegation between models** (depth limit, times per turn, limits to keep), **Commit credit** (author, list the model as co-author, commit owner), **Side pane** (**Allow terminal input from other devices**, **Allow driving the browser from other devices**; shown only when the feature exists, changed only in a window opened on this PC), **This device** (**Notify with a sound and a notification when a turn finishes**).
- The default and range of each item are in the [full settings list](settings.md). How to have a model change settings is in [What you can hand to the agents](agent-settings.md).

---

## 15. Access management and restarting the server

### 15.1 The Access panel

- **Where**: **Tools ▾** → **Access**. This item is shown only in a window opened on this PC when the server was started with `--lan`, `--proxy` or `--tunnel-port`, or when the one-way hash sign-in method is used.
- **Password file method (default)**: the current password and **Copy**, the number of signed-in devices, the password file location, the list of addresses on the same network, **Make a new password (signs out every device)** and **Restart server**. Another device opens the address and enters the password once, and stays signed in for 30 days.
- **One-way hash method**: the number of signed-in devices, whether a recovery code is registered, **Sign out all other devices**, **Change password** (current and new password, 6 characters or more), **Issue recovery code** / **Issue a new recovery code (the old one stops working)**. This method's panel has no **Restart server** button.
- Both methods show **Apply live** when you open **Access** on this PC. Other devices cannot see this button, even after signing in.
- Sign-in methods, lockout rules (10 wrong tries within 15 minutes locks that address for 15 minutes) and recovery are covered by [Sign-in, outside access and secret vault](security.md).

### 15.2 ⎋ Sign out

- Shown at the very bottom of **Tools ▾** only in windows that came in from another device with the password. Pressing it clears that device's sign-in and goes to the sign-in screen.

### 15.3 Restart server

- **Where**: **Restart server** in the **Access** panel (password file method).
- **What happens**: it asks once more and shuts the server down. The auto-start loop brings it back up with the new code within a few seconds. After 15 seconds the window reloads by itself.
- **When it is refused**:
  - When work is running or queued, or something is in progress such as the next step of a debate or team, an automatic review about to start, a revert, or writing a summary or digest.
  - When a command a model ran in a side pane terminal has not finished. Shells you opened and browser tabs do not block it (a restart ends the shells and clears the browser tab list).
  - When `live-view.js` or a module on the [restart checklist](../../src/server/restart-guard.js) has a syntax error.
  - When the auto-start loop is not running (shutting down would leave the server down). The loop is started by the auto-start script in the startup programs ([Operations and troubleshooting](operations.md)).
  - While the Claude CLI is being updated, or an immediate backup or restore is in progress.
- **Keep in mind**: it works only in a window opened on this PC. Once a restart is accepted, new requests are refused with the error "The server is restarting".

### 15.4 Apply live

In the banner or **Access** on the server PC, click **Apply live** and confirm. The server loads compatible changes to the interface, HTTP handlers and turn handlers from the trusted local installation. Running turns and pending approval cards stay in place. New requests and newly started turns use the updated code, including queued turns when they start.

Once the server applies the update, choose **⟳ Refresh** at the top. After the server has started on 1.9.2, live changes to the price table also recalculate earlier usage. Changes to startup, authentication or storage require a restart after work finishes. [Compatibility and local API](operations.md#apply-live)

---

## 16. Features covered by other documents

- **Work record (`/versions`)**: **Tools ▾** → **Work history · changes per turn**. With a conversation selected, it opens that conversation's records. Per-turn changes, diffs and branches are in [Work record](version-control.md).
- **Multi-device cluster, NAS and projects (`/cluster`)**: **Tools ▾** → **Multi-device cluster · NAS · projects**. [Multi-device cluster and NAS Docker](cluster.md).
- **Automatic backup and secret vault (`/backup`)**: **Tools ▾** → **Automatic backup · secret vault**. [Automatic backup and restore](backup.md), [Sign-in, outside access and secret vault](security.md).
- **Projects panel**: **Tools ▾** → **Projects**, **Conversation ▾** → **Project: …**. Creating projects, names, parents, adding and removing folders, deleting, assigning a project per conversation, and the Claude memory folder clash warning. [Project registration and auto-push](projects.md).
- **Codex approvals panel**: **Tools ▾** → **Codex approvals**. [Permissions and approval cards](permissions.md#6-the-codex-approval-method-and-the-always-allow-list).
- **Tools the models use** (conversation tools, `turn_context`, `settings`, `terminal`, `browser`, `work_branch` and so on): [Internal tools the models use](agent-tools.md), [MCP server setup](mcp.md).
- **Settings table, environment variables**: [Full settings list](settings.md), [Environment variables, launch arguments and settings files](settings-env.md).

---

## 17. Server features with no button

The following features have a route on the server but no button in the chat window. Only what was checked is listed.

- `/api/split-sends`: finds groups that were sent to several models together but ended up in separate conversations (GET), and merges them into one conversation with POST.
- `/api/link`: merges one conversation into another (with `into`), or takes a merged one back out.
- `/api/turns`: looks up the version records of past turns (for the screen and tests).
- For the model-only routes (`/api/agent/*`, `/api/work-branch`, `/api/studio-agent`, `/api/approval/ask`), see [Internal tools the models use](agent-tools.md) and [Permissions and approval cards](permissions.md).

## Related documents

- [Screen guide](screens.md)
- [Side pane](side-pane.md)
- [How it works](how-it-works.md)
- [Permissions and approval cards](permissions.md)
- [Work record (built-in version control)](version-control.md)
- [Project registration and auto-push](projects.md)
- [Internal tools the models use](agent-tools.md)
- [What you can hand to the agents](agent-settings.md)
- [Full settings list](settings.md)
- [Sign-in, outside access and secret vault](security.md)
- [Operations and troubleshooting](operations.md)

## Code references

- `web/chat.html` (composer, the model row and the **Multiple models** buttons `fillMulti`, `mpLabel`, Ultracode `ultraPlace`, `ultraSet`, conversation list, banner and conversation menu, turn cards, progress cards, finished cards `endClass`, `endedCard`, `drawEnded`, following the scroll `scrollIntent`, `stepsKeep`, all panels, approval cards, shortcuts, drafts and history, new version reload, copy session ID `sessionRef`, deleting a conversation `deleteConv` and `dropConv`)
- `web/chat-ui.js` (helper session list and work log panel `childSessionList`, `showChildLog`, `childStep`, copy, Markdown `md`)
- `web/chat-ui.css` (theme variables `:root`, the composer's two-line layout, narrow screen layout: 1180, 900 and 640 px, touch screens)
- `web/context-usage.js` (the context usage button and menu), `src/server/context-usage.js` (the measurement per company, the table of windows, reading `claude -p /context`)
- `web/side-pane.js`, `src/server/file-scope.js`, `src/server/file-view.js` (the side pane; see [Side pane](side-pane.md#source-code))
- `src/server/turn-end.js` (how a turn ended, `end`)
- `src/server/turn-steps.js` — live step assembly and updates, tool labels, subagent steps, and finished-turn record storage and lookup; uses the existing `turn-step-store.js` journal cache.
- `src/server/conversation-batches.js` tracks requests sent together, finds the conversation shared by the selected models and identifies earlier sends that can be merged.
- `src/server/open-session.js` — `claudeAppLinks`, `handOffToClaudeApp`, `openElsewhere`
- `src/server/model-catalog.js` selects the Codex and Antigravity model lists and orders the reasoning effort choices supported by the Codex models.
- `src/server/model-choices.js` passes each model’s advertised effort levels to the window and tools. New levels are accepted as the CLI reports them.
- `src/server/auto-review.js` selects a reviewer and its permission mode, builds the review prompt and schedules the review in the same conversation after five seconds.
- `src/server/context-continuation.js` prepares a context pack for a fresh session, builds an index of older turns for a model joining the conversation, and passes `turn_context` queries to the turn store.
- `src/server/conversation-helpers.js` generates titles for untitled conversations and summarizes conversation transcripts with Claude Haiku.
- `src/server/turn-files.js` tracks the files reported by tools during a turn and reads saved file lists for the conversation’s sessions.
- `src/server/shared-log.js` reads the shared conversation log, caches archived entries, rotates the current file and filters deleted sessions by timestamp.
- `src/server/teams.js` — team member jobs and prompts, parallel and pipeline execution, result merging, completion and cancellation. `collaboration-routes.js` handles HTTP requests.
- `src/server/debates.js` — debate prompts, alternating turns, session reuse, waits between turns, completion and cancellation. `collaboration-routes.js` handles HTTP requests.
- `src/server/conversations.js` — known session discovery, linked conversation lists, titles, sorting and child-session listing.
- `src/server/schedules.js` — due-time calculation, missed-run handling, scheduled jobs, and daily digest generation and listing. `collaboration-routes.js` handles HTTP requests and `server-timers.js` schedules the checks.
- `src/server/snapshot-git.js` — Git work tree checks, repository setup, snapshot commands and the effective automatic snapshot setting
- `src/server/snapshots.js` — snapshot storage, capture, restore preview, restoration and old-reference cleanup. `src/server/history-routes.js` reads the current list on each request.
- `src/server/job-queue.js` — queue reasons (`blockedBy`), queueing and starting jobs (`enqueue`, `pump`), Run now (`preemptJob`)
- `src/server/history-routes.js` — `/api/entries`, `/api/sessions`, `/api/deleted`, `/api/child-session-log`, `/api/usage`, `/api/context-usage`, `/api/files`, `/api/steps`, `/api/diff`, `/api/export`, `/api/summarize`, `/api/snapshots`
- `src/server/restart-guard.js` — `restartBlocker`, `busyReason`
- `src/server/window-http.js` — `/api/reload`, `/api/restart`, `/api/token/rotate`
- `src/server/prompts.js` — `composeBody`, `transcriptOf`
- `src/server/conversation-messaging.js` — `attachToConversation`
- `src/server/conversation-routes.js` — `/api/setting`, `POST /api/instructions`, `/api/flag`, `/api/name`, `/api/delete`, `/api/reset`, `/api/open`, `/api/split-sends`, `/api/link`
- `src/server/project-routes.js` — `/api/projects`, `/api/conv-project`, `/api/project-folder`, `/api/snapshot`, `/api/restore`, `/api/gitinit`
- `src/server/collaboration-routes.js` — `/api/role`, `/api/review`, `/api/team*`, `/api/debate*`, `/api/schedule*`, `/api/digest*`
- `src/server/job-routes.js` — `/api/send`, `/api/preempt`, `/api/stop`, `/api/upload`, `/api/relay`, `/api/fork`, `/api/job`
- `src/server/agent-routes.js` — `/api/agent/*`, `/api/approval/ask`, `/api/approval/decide`, `/api/work-branch`, `/api/studio-agent`
- `src/server/window-status.js` — `/api/meta`, `/api/instructions`, `/api/events`, `/api/approval/list`
- `src/server/conversation-purge.js` (deleting a conversation with `deleteConversation`, retrying pending cleanup with `purgePending`)
- `src/server/conversation-delete.js` (rewriting record files safely when deleting, finding attachment paths)
- `src/server/codex-child-sessions.js` (reading the helper session list and work logs, the helper threads' tokens)
- `src/server/claude-subagents.js` (Claude subagents: a turn's live record `subEvent`, `subResult`, `subView`, its usage outside the main loop `noteResult`, `outsideMain`, the helper session list and work log `ClaudeSubagentFiles`)
- `src/server/agent-messages.js` (questions and answers between running turns, 20-minute limit)
- `src/server/agent-settings.js` (list of settings keys)
