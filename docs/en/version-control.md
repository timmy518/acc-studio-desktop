# Work records (built-in version control)

**English** | [한국어](../ko/version-control.md)

> As of 2026-12-14 · v1.8.1

For every turn sent from the chat window, ACC Studio keeps the request, the prompt actually sent to the model, the steps (the input and output of each tool call), the answer, and the before/after contents of files together as one unit. This document calls that unit a "version", and the collection of versions the "work record". It runs separately from git and works even when the folder has no git repository. This document explains, in order, what is recorded and when, what you find where on the `/versions` screen, how to work again from a past point, and what you cannot see.

## Contents

1. [What the work record is](#1-what-the-work-record-is)
2. [What is recorded and when](#2-what-is-recorded-and-when)
3. [Viewing it on screen: the work record screen (/versions)](#3-viewing-it-on-screen-the-work-record-screen-versions)
4. [Working again from a past point](#4-working-again-from-a-past-point)
5. [What you can and cannot see](#5-what-you-can-and-cannot-see)
6. [How models use the same record](#6-how-models-use-the-same-record)
7. [Storage location and size](#7-storage-location-and-size)
8. [Model-only work branches and the closed screen](#8-model-only-work-branches-and-the-closed-screen)

## 1. What the work record is

### 1.1 Two kinds of record

The work record is made of two linked records. Both go into the same database file.

| Record | When it is created | What it holds |
|---|---|---|
| Turn context record | Every turn sent from the window, including turns that changed no files and turns in unregistered folders | The request, the full prompt sent to the model, interim messages and thinking, the input and output of every tool call, the answer, usage, context size, automatic tags, the files touched |
| File version record | Turns that changed files. Turns in a tracked folder (section 2.2) get one even when no file changed | File contents before the turn started and after it ended, the list of changed files, run history, agent setup, materials used, the git commit hash (if any) |

The **Steps** box on screen reads the turn context record; the **Code changes** card and the **Branch from files: Before start** button read the file version record.

### 1.2 Relation to git

- git is not required. File differences are computed with git when the git executable is available, and with the line-by-line comparer built into the program when it is not.
- If the folder has a git repository, the HEAD commit hash at the start and end of the turn is recorded too. Uncommitted changes are also saved as file contents, so you can compare regardless of git commits.
- The work record does not rewrite git history. The only thing that leaves commits in git is auto-push, which you turn on separately (auto-push in [projects.md](projects.md)).

### 1.3 On by default, and how to turn it off

- When you start the server with `npm start`, it is on with no settings.
- To turn it off, set the environment variable `WORK_VERSIONS_DISABLE=1` when starting the server. Then:
  - The file version record stops, and the `/versions` screen does not open; it fails with a **Local preview only** error.
  - The turn context record keeps being written. In this case it is stored in `turn-context.sqlite` in the state folder.
  - Automatic backup is turned off too, because automatic backup relies on the work record database ([backup.md](backup.md)).
- There is no switch on screen to turn it off. The list of environment variables is in [settings-env.md](settings-env.md).

## 2. What is recorded and when

### 2.1 The flow of one turn

1. **You press Send.** The server completes the prompt (the final version with the fixed instructions, role, project guidelines and so on attached).
2. **A baseline is taken.** Before running the model, the state of the files in the folders to watch is captured. Which folders are captured and how is described in section 2.2. At the same time the turn context record opens, and the prompt sent is stored as is.
3. **The model works.** Each time the model calls a tool, its input is recorded, and when the result comes back the output, success or failure, and exit code are added. Just before an edit tool changes a file, the file's contents before the change are captured separately (used by the method that captures only modified files).
4. **The turn ends.** The same folders are captured again and compared with the baseline. If any files changed, they are saved as that turn's version. The answer, usage and context size are added to the turn context record.
5. **The chat window is notified.** If files changed, the answer card gets a **Per-turn change record · <project name> (n files)** note and a **Changed files:** line.

### 2.2 Capturing the whole folder vs. only modified files

| Case | How it is captured | On screen |
|---|---|---|
| Turns whose working folder is a **tracked folder** | The whole working folder is captured at the start and end. The run history (tool results, approvals, notes) is also kept in that version | Solid project tag |
| **Folders registered with the work record** ([projects.md](projects.md) chapter 5), by default on turns in the same project | Each registered folder is captured in full at the start and end. Folders judged large at registration are not captured | Solid |
| **Small** unregistered working folders | That whole folder is captured at the start and end | **· auto**, dashed tag |
| Other folders (large folders, files outside the working folder) | Only the files an edit tool reported changing are captured, before and after | **Snapshot of modified files** note, dashed tag |

Terms:

- **Tracked folder**: one of these. A folder registered with the work record, a work record branch folder (directly under `<data folder>/handoff/state/projects`), a folder with `work-context.json` at its top, and **any folder that has ever had a change recorded**. Because of the last condition, a folder that was recorded automatically once is treated like a tracked folder from then on.
- **Small folder**: for a git repository, one with 1,500 or fewer files tracked by git; otherwise, one with 3,000 or fewer files totalling 100 MB or less.
- These folders are never captured automatically, even as the working folder: a drive root, the user folder (`%USERPROFILE%`) and the Desktop, Documents and Downloads folders right under it, Windows, Program Files, ProgramData, the Recycle Bin, and anything under `AppData` (including the temp folder). The names of two grouping folders under the Desktop, matched to the author's setup, are also in the code.
- When a whole folder is captured and the folder has both `.git` and `.gitignore`, only the files git deals with (including new files not in the ignore list) are captured. Otherwise the whole folder is scanned.

### 2.3 Files left out automatically

Whichever method is used, the contents of the following are not saved.

- Folder names: `.git`, `.jj`, `.dolt`, `node_modules`, `.venv`, `venv`, `__pycache__`, `.ssh`, `.aws`, `.gnupg`, `.gradle`, `.next`, `dist`, `build`, `target`. These folders are not even listed.
- Sensitive file names: `.env` and files starting with `.env.`, the extensions `.pem` `.key` `.pfx` `.p12`, and `.npmrc` `.pypirc` `.netrc` `_netrc` `.credentials.json` `credentials.json` `auth.json` `id_rsa` `id_ed25519`. Their contents are not saved; only the name goes on the **Not saved** list.
- Symbolic links, anything that is not a regular file, files over the size limit, and files that changed while being read also go on the **Not saved** list.
- In the method that captures only modified files, these are skipped as well: files inside the folders `.codex` `.claude` `.gemini` `agentchat-secrets` `agentchat-backup` `handoff` `접속용 비밀번호` (the password folder's name up to 1.3.0), and the sign-in password folder itself (`<program folder>\access` or `LIVE_VIEW_TOKEN_DIR`, matched by its full path, not by name); files whose names contain `password` or `비밀번호`; the files `login-auth.json` `webchat-logins.json` `secrets.enc.json` `backup-settings.json` `option-a.local.json` `master.key`; the extensions `.sqlite` `.sqlite3` `.sqlite-wal` `.sqlite-shm` `.agbackup` `.agpack`; and this program's record and state folders.

**Note:** You cannot branch from a point that has even one **Not saved** item (section 4.1). For example, if there is a `.env` at the top of the folder, that folder's versions show a **Before start: excluded from saving (n)** box instead of the branch button.

### 2.4 Size limits

| Item | Default | Environment variable to change it |
|---|---|---|
| One file | 512 MiB | `WORK_MAX_FILE_BYTES` |
| Total per capture | 2 GiB | `WORK_MAX_TOTAL_BYTES` |
| Entries per capture | 50,000 (beyond that, starting that turn's version fails) | `WORK_MAX_ENTRIES` |
| File size up to which the screen shows contents and diffs | 16 MiB | `WORK_DIFF_MAX_BYTES` |
| Tool result body in the run history | First 4,000 characters | None |
| Steps in the step list | No count limit. 100 per page. | None |

### 2.5 What one version holds

| What | Description | Where to see it on screen |
|---|---|---|
| Original request | Input text and sender for the turn | Sender card in turn details and the turn card in the conversation feed |
| The prompt actually sent to the model | The final version, including the `[Notes from this window and standing instructions]` the window puts in front, the role, project work guidelines, input material excerpts, branch handover text and so on | **Context forwarded to the model** in the turn details |
| Fixed instructions | The instructions applied to that folder and model | `instructions` in **Agent setup**, and inside the prompt above |
| Interim messages and thinking | What the model said while using tools, and the thinking or summaries the CLI emitted | **Interim message**, **Thinking** and **Summarize** in **Steps** |
| Tool calls | For each call: the raw input, the raw output, success or failure, exit code, time taken | The terminal-style boxes in **Steps** |
| File contents before and after, and the diff | Contents before the start and after the end, line-by-line diff | The **Code changes** card |
| The answer | The model's final answer | The model card in the turn details, **View response** |
| Usage and context size | Token usage, the context size carried by the last model call | Not shown on the `/versions` screen (section 3.9) |
| Run conditions | Model, effort, permission, run method, CLI version, whether window tools were used, hashes of the connection files | **Agent setup** |
| Identifiers | Version ID, parent version, session, git commit before and after, computer name, various hashes | **Project and version IDs** |

Text is kept as is, with nothing masked or encrypted. If a secret slips into an output, it stays there. This was decided because each CLI also keeps the same content in plain text in its own session files.

### 2.6 When several turns change the same folder at once

The default diff shows changes attributed to the selected turn. Comparing the parent’s end with this turn’s end compares both full folder snapshots.

The server checks for overlap until each turn finishes, even after 12 hours. Reading a file before a denied or cancelled edit does not establish who changed it. When a subfolder belongs to a separate project, the parent folder’s file history excludes it. The recorder saves confirmed tool edits in that subfolder once, under its own project.

The server compares each turn’s start and finish times. When the timestamps tie, it uses the order of events on that server. If B starts before A finishes, the turns overlap. If B starts after A finishes, they are consecutive. An edit A confirmed before B started is part of B’s baseline.

When two turns work in the same folder at the same time, the diff computed after a turn ends also includes the other turn's changes. So the changed files are split into three groups.

- Files confirmed as changed by that turn's edit tools, or files no other turn could have changed because no turns overlapped: saved as that turn's changes.
- Files confirmed as changed by another overlapping turn: left out of that turn's changes, with only a note of which turn changed them.
- Files whose author cannot be determined: noted separately as of unknown origin (`출처 불명`).

The turn details show the warning **Several works overlapped in this folder. The model name next to a file comes from successful edit tool records; who wrote each line cannot be told apart.** How auto-push handles files of unknown origin is in [projects.md](projects.md).

## 3. Viewing it on screen: the work record screen (/versions)

### 3.1 Where to open it

Open it from any of these. They all go to the same screen.

1. **Tools ▾** at the top of the chat window → **Work history · changes per turn**. If a conversation is selected, that conversation's record opens.
2. In the conversation list on the left, a conversation row's **⋮** (More) → **Work history of this conversation** or **Changes per turn (diff)**.
3. After selecting a conversation, **Conversation ▾** in the header → **Work history**.
4. **⋯** at the top right of an answer card → **Work history**.
5. **Work history ↗** at the end of the **Changed files:** line under an answer card. It goes straight to that turn's version details.
6. Type `http://127.0.0.1:<port>/versions` into the address bar.

<p align="center">
  <img src="../images/en/dark/chat-menu-tools.png" alt="The Tools ▾ menu" width="248">
</p>

*The top item, **Work history · changes per turn**, links to the work record screen.*

<p align="center">
  <img src="../images/en/dark/chat-card-files-menu.png" alt="An answer card that changed files, with its ⋯ menu" width="100%">
</p>

*The work record screen opens from **Work history ↗** at the end of the **Changed files:** line under the card, or from **Work history** at the bottom of the **⋯** menu.*

### 3.2 Screen layout

- **Header**: on the left, **☰** (opens the list on narrow screens) and the title **Work history**; on the right, **Refresh** and **← Window**. **← Window** returns to the conversation you were viewing.
- **Left list**: at the top, two view buttons, **Combined record per conversation** and **Timeline per project**; below them a search box, a model picker (**All models**), a project picker (**All projects**), and the list.
- **Right body**: the contents of the selected conversation or version.
- At widths of 900px or less the left list folds away and opens with **☰**. At any width, `Ctrl+K` jumps to the search box.

<p align="center">
  <img src="../images/en/dark/versions-overview.png" alt="The combined record per conversation view on the work record screen" width="100%">
</p>

*Each part is explained in the matching section of [Screens](screens.md#combined-record-per-conversation).*

### 3.3 Combined record per conversation (default view)

Opening the screen with nothing added to the address shows this view. It gathers the turns of one conversation in time order (newest on top). Even if one conversation changed several folders or projects, they are gathered in one place.

**Left conversation list**

- Each row shows the conversation name, tags for the models that took part, **n turns with changes** (the number of turns that changed files), tags for the projects changed (up to 2), and the last time.
- A **dashed** project tag means a folder not registered with the work record (tracked automatically).
- The search box (**Search conversation names and projects**) filters by conversation name, title, folder and changed project name.
- Picking a model in **All models** keeps only conversations that model took part in.
- Picking a project in **All projects** keeps only conversations that changed that project. **(n turns)** after an item is the number of turns with changes, and **· auto** means an unregistered folder.
- Turning on **Only conversations with code changes** keeps only conversations that changed files.
- **n conversations** above the list is the number of conversations currently shown.

<p align="center">
  <img src="../images/en/dark/versions-conv-rows.png" alt="Conversation rows in the left list: a solid project tag (registered folder) and a dashed tag (unregistered folder)" width="299">
</p>

*Each row shows the conversation name, model tags, **n turns with changes**, project tags and the last time.*

**When you open one conversation**

1. At the top are the conversation name and **Open window** (opens that conversation in the chat window).
2. Below that are filter buttons: **All turns (n)**, **Only turns with code changes (n)**, and one **<project name> (n)** per project. If no turn changed files, this row does not appear.
3. Below that, turn cards appear 40 at a time, and **Show earlier work** at the bottom loads more.

**One turn card**

- Top line: model tag, status, tags for the projects changed (the number after it is the file count), time.
  - What the status words mean: **Succeeded** is a successful turn that left a file version; **Failed or stopped** is a turn that failed or was stopped; **Run completed** is a turn that ended without a file version; **No end record** is a turn during which the server went down before the end was recorded; **Conversation history** and **Request history** are turns found only in the conversation history (shared record); **Running** and **Waiting** are turns still going.
- Body: the request text, and red text if there was an error.
- **View response**: expands to show the answer.
- **Changes diff · <project name> (n files)**: only on turns that changed files. If **· by modified files** follows, the version captured only modified files. Expanding it shows:
  - **Open version details**: goes to that version's details in the timeline per project (section 3.6).
  - **Branch before start** and **Branch after finish**: section 4.1.
  - **＋ Register this folder as a project (local only)**: only for unregistered folders ([projects.md](projects.md)).
  - The **Code changes** card: section 3.5.
- **n files reported by tools**: appears on turns with no version where tools reported changing files. **No final file changes** means that, on comparison, no files had changed.
- **n steps**: expands to show the boxes in section 3.4.
- Records that could not be matched to a turn become separate cards: **User request**, **Answer** and **Note** cards, and the **File records with no identifiable turn** card.

<p align="center">
  <img src="../images/en/dark/versions-feed.png" alt="The right body with one conversation open: the filter button row and three turn cards" width="100%">
</p>

*The bottom card has **Changes diff** and **n steps**, both collapsed.*

<p align="center">
  <img src="../images/en/dark/versions-diff.png" alt="A turn card with Changes diff expanded" width="100%">
</p>

*At the top are **Open version details**, **Branch before start** and **Branch after finish**; below them is the code changes card.*

### 3.4 Reading the Steps box

Expanding **n steps** shows, in order, what the model did to reach its answer. **Loading tool inputs and results…** appears briefly, then each box fills in.

**Spoken steps** appear as grey text with a vertical bar on the left. The small text above says what kind it is.

- **Interim message**: something the model said between tool uses
- **Thinking**: thinking the CLI emitted (or a summary of it)
- **Summarize**: several earlier tool calls condensed into one line

For more than 100 steps, select a range or use **Previous**, **Next** or **Last**. In a turn with 503 steps, **Last** opens steps 501–503. Work history loads tool inputs and results only for the selected page.

**One tool call** appears as a title line and one terminal-style box.

- Title line: tool name or description, status, time taken (when 1 second or more).
  - **Failed**: the tool reported failure. The box border turns red too.
  - **Stop**: the turn was stopped before the call could finish.
  - **In progress**: no result yet.
  - **Exit code n**: the command ended with a non-zero code.
- Top part of the box (input): what was given to the tool.
  - For a command, it is one command line starting with `> `. For Codex, the actual command is shown with the shell wrapper removed.
  - A file read appears as `file path · start~end line`.
  - MCP tools and subagents appear as `name: value` lines.
- Middle part of the box (change): for a file edit, the change made. Red lines starting with `- ` are removed lines, green lines starting with `+ ` are added lines. When a new file was written, every line is a `+` line. Edits in several places are separated by `…`.
- Bottom part of the box (output): what the tool returned, in grey text. When an edit succeeded, the output is omitted and only the middle part is shown.
- **Long, so only the start and end are shown · n result lines** and **Show all** at the bottom of the box: when the input exceeds 2,000 characters or the output 3,000, only about the first 70% and the last 30% are shown. **Show all** reloads just that step and shows it to the end (up to 2 million characters per step).

When no tool calls match the selected range, the window displays **No saved tool results on this page.** Any saved step names and descriptions remain visible.

**Reopen older turns that stopped at 500 steps.** The window adds the remaining steps for display only when the job, model, session, start and end times and sequence of saved steps match a single turn context record. The original file stays intact. If the record is missing or ambiguous, the original list remains visible. Missing subagent associations cannot be reconstructed.

<p align="center">
  <img src="../images/en/dark/versions-steps.png" alt="Steps expanded" width="100%">
</p>

*The top of each box is the input passed in, and the grey part below is the result returned. A failed command shows **Failed** and **Exit code 1**; a file edit shows red - lines and green + lines.*

<p align="center">
  <img src="../images/en/dark/versions-steps-long.png" alt="A command box with long output" width="100%">
</p>

*Only the start and end of the output are shown, with **Long, so only the start and end are shown · n result lines** and **Show all** at the bottom.*

### 3.5 Code change history: the Code changes card

This card appears inside **Changes diff** on a turn card and in the version details.

**Top line**

- The **Code changes** title and a **Turn <model name>** tag.
- **Compare**: **This run start → end** (what that turn changed) or **Parent run end → this run end** (compared with the state at the end of the previous version). It cannot be chosen when there is no parent version.
- **Edit tool records**: filters the changed files by "the model that reported a successful edit tool on that file". The options are **All files**, each model name (with a count), and **No records** (files that changed with no edit tool report, such as files created by a command). If there are no model records, this field is hidden.

**Warning line**

- **Some items were not saved, so only files that can be checked are compared.**: there are files excluded from saving as described in section 2.3.

**File list**

- The **n changed files** heading. Beyond 24 files, **Before** and **Next** paging is added.
- One file row: status (**Edit**, **Add**, **Delete**, **Not saved**), path, the tag of the model that edited it or **No tool records**, and the number of changed lines (`+n` added, `−n` removed). Files that cannot be compared show **Binary**, **Large file** or **Cannot compare** instead of line counts.
- The first file is selected at first. Clicking another file changes the comparison view below.

**Comparison view**

- At the top are the file path and `+n −n`, and on the right three view buttons.
  - **Unified view**: shows removed and added lines mixed in one column. The two left columns are the **Before** and **After** line numbers, then the `+`/`-` mark, and last the code.
  - **Side by side**: splits into **Before** on the left and **After** on the right. Your last choice is remembered. At widths of 640px or less it opens in unified view.
  - **Raw**: shows the whole file at **Start of this run** (or **Parent run end**) and at **End of this run** side by side, with the size, line ending style and whether there is a UTF-8 BOM. For non-text files it shows the SHA-256 value.
- Line colours: a green background is an added line, a red background a removed line, and no background a context line. A `@@ -start,count +start,count @@` line marks where a changed hunk begins.
- The words that actually changed within a line are highlighted.
- **No newline at end of file**: there is no line break after that line.
- If only the line ending style changed, it is shown at the top, like `CRLF → LF`.
- Lines are drawn 200 at a time; if there are more, **Show next n lines** appears.

**Messages when a file cannot be compared**

- **This is a binary or non-UTF-8 file…**: look at the size and SHA-256 at both points in **Raw**.
- **This file is larger than 128 KiB…**: the message says 128 KiB, but the actual limit is 16 MiB (`WORK_DIFF_MAX_BYTES`). The screen message and the actual behaviour differ.
- **The changes cannot be shown because saving was excluded at one of the points.**: a file excluded from saving.
- **The saved file contents are the same at both points.**: the file did not change.

<p align="center">
  <img src="../images/en/dark/versions-code-diff.png" alt="Unified view in the Code changes card" width="100%">
</p>

*At the top are **Compare** and **Edit tool records**, in the middle the file list (edit/add, +n −n, model tags), and at the bottom the comparison table (before/after line numbers, red and green lines, highlighted words).*

<p align="center">
  <img src="../images/en/dark/versions-code-split.png" alt="The same file switched to Side by side: Before on the left, After on the right" width="100%">
</p>

<p align="center">
  <img src="../images/en/dark/versions-code-source.png" alt="The same file switched to Raw: two columns, Start of this run and End of this run" width="100%">
</p>

*Each column shows the size and line ending style.*

### 3.6 Timeline per project and version details

Clicking **Timeline per project** at the top left, or coming in through **Open version details**, switches to this view. The 36 characters after `#` at the end of the address are the version ID.

**Left version list**

- Only versions that changed files are listed, newest first, 200 at a time. To see more, click **Show earlier records**.
- Each row shows the start of the request, the model, the project tag (dashed for versions that captured only modified files), **n files**, status and time.
- Status: **Succeeded**, **Failed or stopped**, **Running**, **No end record** (the server went down suddenly and there is no end record).
- The search box (**Search requests, projects and changed files**) searches request text, project names and folders, and changed file names. The model and project pickers work as in section 3.3.

**Right version details** (top to bottom)

After review, a detached version no longer contributes to a conversation’s change count, project labels, diffs or context search. Other versions and steps of that turn remain available. The old link shows a correction above the original snapshot. Installing an update does not bulk-edit historical records.

<p align="center">
  <img src="../images/en/dark/versions-correction.png" alt="Correction notice and folder path above a detached snapshot" width="100%">
</p>

If concurrent work left the editor of a file uncertain, a review can restore the change list. The reviewer checks the turn log for the commits it made, then compares the full set of changed paths and the contents before and after with the saved files. The **Restored change list** notice shows the verified commit IDs. Overlap alone never triggers a restoration.

<p align="center">
  <img src="../images/en/dark/versions-reviewed.png" alt="Restored change list notice and two verified commit IDs" width="100%">
</p>

1. Banner: the folder name and full path, **Combined record of this conversation** (goes to that conversation's combined record; if that conversation was deleted, **(deleted conversation)** appears instead, not a link, with the tooltip **The conversation that made this version was deleted**. Deleting a conversation keeps the versions and file contents it made in this view; it only leaves the **Combined record per conversation** list), **＋ Register this folder as a project (local only)** for unregistered folders, and **Open parent work** if there is a parent version.
2. The sender card shows the original text, time and source, for example **User → Claude** or **AI assignment · Claude #1 → Codex**.
   Relayed requests identify the sender, as in **Claude · User request relayed #13 → Codex**. A direct request with the same text stays separate. During the turn, look for the [Send row in chat](screens.md).
3. The model card: status (green **Succeeded**, red **Failed or stopped**), end time, **Run history (n)**, answer, error.
   - **Run history** is the event list of a tracked-folder turn. It shows, with times: **Work started**, **Session linked**, **Run environment** (the model and tool list the CLI reported), **Approval request**, **Approval response**, **Run note**, **Same folder used at once**, **Extra context forwarded**, tool steps, **Tool result · <state> · Exit code n** (first 4,000 characters of the body; beyond that, **(only part of the output saved)**), and **<model> edit tools finished · <file>**.
4. The **Code changes** card (section 3.5). If there are no files from the end point: **Could not save the files at finish.**
5. The **Work version** card:
   - For a version that captured only modified files, the note **Snapshot of modified files (auto-tracked for large or unregistered folders · no GitHub auto-push)** appears and there are no branch buttons.
   - **Branch from files: Before start** and **Branch from files: After finish** (section 4.1). If there are files excluded from saving, **Before start: excluded from saving (n)** and **After finish: excluded from saving (n)** boxes appear instead; expanding them shows the names of the files left out.
   - **Materials used (n)**: the input materials declared in `work-context.json`. List version, material ID and version, location and path, SHA-256, **Excerpt forwarded**, **Check saved material**.
   - **Context forwarded to the model**: section 3.8.
   - **Agent setup**: the run conditions and `reportedModel` (the actual model the CLI reported; if none, **Not reported by runner**).
   - **Workflow definition**: the turn type (conversation, debate, team and so on), automatic review, team and debate settings.
   - **Edit setup version and apply to a new branch**: section 4.2.
   - **Project and version IDs**: version, parent, session and job IDs, git commit before and after (`gitBefore` `gitAfter`), computer name, setup and context hashes.
   - **Run conditions compared with the parent run**: shows the setup, prompt and materials that differ from the parent version as **Changed run conditions (n)**.
   - **Follow-up runs and restore folders**: versions that continued from this version, and branch folders.
   - **Linked delegation, review and team runs**: other versions belonging to the same delegation, review, team or debate.

<p align="center">
  <img src="../images/en/dark/versions-timeline.png" alt="One version open in the timeline per project" width="100%">
</p>

*Each part is explained in the matching section of [Screens](screens.md#timeline-per-project). The **Work version** card is in the screenshot in [Screens](screens.md#turn-details).*

<p align="center">
  <img src="../images/en/dark/versions-history.png" alt="Run history expanded" width="100%">
</p>

*Each entry has a time and a type, and tool results appear in output boxes.*

### 3.7 Command runs and their output

Command runs (shell, PowerShell and so on) can be seen in two places.

- **Steps** (section 3.4): every turn. The command appears as a `> ` line, the output in the grey part below, and a non-zero exit code as **Exit code n** in the title line. The raw output is kept in full, so you open it with **Show all**.
- **Run history** (section 3.6): tracked-folder turns only. Output is kept up to the first 4,000 characters.

### 3.8 That turn's context: the prompt sent and the instructions

In the version details, expanding **Context forwarded to the model** on the **Work version** card shows `prompt` (the full prompt sent) and `attachments` (the names, sizes and SHA-256 of attached files). These are the headers you can find in the prompt.

- `[Notes from this window and standing instructions]`: the window tool guidance, the role and the fixed instructions. Your new request comes below it.
- `[프로젝트 작업 지침]` ("project work guidelines"): the per-model guidelines and workflow written in the tracked folder's `work-context.json`.
- `[입력 자료 · 아래 발췌는 참조용 데이터]` ("input materials · the excerpts below are reference data"): excerpts from the declared materials.
- `[분기된 작업 이력 · 이전 요청은 참고용]` ("branched work history · the earlier request is for reference"): the handover text added to the first turn in a branch folder (section 4.1).
- `[Context carried over]`: the pack added when a long conversation continues in a new session (chapter 6).

The system prompt and tool definitions that the CLI adds on its own are not here (chapter 5).

### 3.9 Answers and usage

- You see the answer on the model card in the version details and with **View response** on the turn card.
- Usage (tokens) and context size are recorded but not shown on the `/versions` screen. See per-model totals in the chat window under **Tools ▾** → **Usage**; a model reads a single turn's values with the `turn_context` tool ([agent-tools.md](agent-tools.md)). How full the current session's context window is shows in the composer's context usage ([settings.md](settings.md#2-2-context-usage)).

### 3.10 Viewing directly in the chat window

Some things can be seen in the chat window without going to `/versions`.

- **Changed files: <file name>, …** under an answer card: clicking a file name opens a tab for that file in the side pane on the right of the chat window, showing what that turn changed (**Change**). Switching to **Raw** shows the whole current file with line numbers, and **Open large in the work record ↗** goes to that turn's version details. File links in an answer open in the same side pane. The side pane's screens and what it can open are in [Side pane](side-pane.md#a-turns-change).
- An answer card's **⋯** → **Changed files**: shows the file changes recorded within 2 minutes before and after that turn. If there are none: **No file changes were recorded for this turn (only turns sent from this window are recorded).**
- The list of work steps above the answer is explained in [features.md](features.md).

<p align="center">
  <img src="../images/en/dark/side-pane-diff.png" alt="A file clicked under Changed files, with the turn's change open in the side pane" width="464">
</p>

*Above the tab you switch between **Change** and **Raw**; **Open large in the work record ↗** at the end of the change opens the version details.*

## 4. Working again from a past point

### 4.1 Branching from the Before start or After finish point

This takes the file state of a past version out into a **new folder** and starts a new conversation there. The original folder is not touched.

**Steps**

1. In `/versions`, open the version you want to start again from (expand **Changes diff** on a turn card in section 3.3, or the version details in section 3.6).
2. Choose a button.
   - **Branch from files: Before start** (**Branch before start** in the combined record): the file state just before that turn started work.
   - **Branch from files: After finish** (**Branch after finish** in the combined record): the file state just after that turn ended.
3. **Restore complete · <new folder path>** and **Open conversation in the restored folder** appear below the button.
4. Clicking **Open conversation in the restored folder** opens the chat window in the new-conversation state, with the new folder in the working folder field and **Continue** turned off.
5. Choose a model and send your request.

**What happens to the files**

- The new folder is created at `<data folder>/handoff/state/projects/branch-<random characters>` (you can change this with `WORK_VERSION_AREA`).
- Only the files and folders saved at that point go in. The folders left out in section 2.3 (`.git`, `node_modules` and so on) are not there. So the branch folder is not a git repository, and dependencies must be installed again.
- The branch folder is a tracked folder, so every turn in it is recorded by capturing the whole folder.

**What happens to the context**

- `[분기된 작업 이력 · 이전 요청은 참고용]` ("branched work history · the earlier request is for reference") is added to the very front of the prompt for the **first turn** in the branch folder. It contains the original version's ID, the first 1,200 characters of the original request, and
  - for Before start, `시작 전 파일을 복원했습니다.` ("the files from before the start were restored")
  - for After finish, the original turn's answer, the list of changed files and any error (3,000 characters in total at most).
- The model session starts fresh. It does not take over the original conversation's CLI session, so the new session does not know anything from the conversation that is not in the handover text.
- From the second turn on, no handover text is added.
- This branch folder appears under **Follow-up runs and restore folders** in the original version's details, and versions created in the branch folder have the original version as their parent (**Open parent work**, and **Parent run end → this run end** under Compare).

**When you cannot branch**

- Versions that captured only modified files (**by modified files**): there is no whole folder, so there are no buttons.
- A point with files excluded from saving: branching works. Files the point could not keep because of the secret-name rule (such as `.env`), links or the size limit are not copied into the new folder, and below the restore line the page says **n files not copied (secret-name rule, size limit and the like): …** (since 1.5.0; before, **Cannot branch: there is no complete checkpoint** blocked it).
- A running turn: you can branch after it ends.
- A **No end record** version: there is no end point, so only Before start is possible.

<p align="center">
  <img src="../images/en/dark/versions-version-fork.png" alt="After clicking Branch from files: After finish on the Work version card" width="100%">
</p>

*At the bottom appear **Restore complete · <path>** and the **Open conversation in the restored folder** link.*

<p align="center">
  <img src="../images/en/dark/chat-fork-folder.png" alt="The chat window opened with Open conversation in the restored folder" width="100%">
</p>

*It is in the new-conversation state, the working folder field holds the restored folder (`branch-…`), and **Continue** is off.*

### 4.2 Branching with changed guidelines (setup versions)

This lets you change the per-model guidelines and workflow written in the tracked folder's `work-context.json` and try again from the same point.

1. In the version details, expand **Edit setup version and apply to a new branch** on the **Work version** card.
2. In **Setup to load**, choose **Setup at the start of the work** or a setup you saved.
3. Edit **New setup name**, **Claude instructions**, **Codex instructions**, **Antigravity instructions** and **Workflow** (up to 8,000 characters each).
4. Click **Save new setup version**. No model is called.
5. Clicking **Branch from the selected saved version after finish** branches into a new folder at the After finish point with the edited `work-context.json` in it. If you edited without saving, **Save your edits as a new version, then branch.** appears.

### 4.3 Reverting the original folder

- **The work record has no feature that overwrites the original folder with a past state.** If you need a past state, take it out into a new folder as in section 4.1 and copy the files you need yourself.
- Reverting the original folder is done by the separate **Snapshots** feature (for folders that are git repositories only). Use it from the composer's **Permission · folder ▾** → **Options ▾** → **Snapshots**, from **Snapshots** in the conversation menu, or from an answer card's **⋯** → **Revert**. Before reverting, it shows the list of files that will change and asks once more. Details are in [features.md](features.md).
- Note: when the work record is on, the automatic snapshot before each turn is **off** by default (snapshots are taken only if the setting is explicitly on). Yet the **Automatic snapshot before each turn** checkbox in the **Snapshots** window looks **checked** if the setting has never been changed. The screen and the actual behaviour differ. To use automatic snapshots, uncheck the box once and check it again so the value is saved.

## 5. What you can and cannot see

| Item | Is it recorded? |
|---|---|
| Turns sent directly from each company's app (the Claude app, the Codex app and so on) or a terminal | No file versions and no steps. Only the request and answer summaries a hook left in the shared record appear, as **Conversation history** cards in the combined record per conversation |
| Files changed by a (shell) command in a large unregistered folder | Missed, because the method that captures only modified files catches only the files edit tools reported |
| Shell-only changes outside the working folder and the registered folders compared on this turn | May be missed |
| Sensitive files such as `.env` and key files, excluded folders such as `node_modules` | No contents (section 2.3) |
| Files over 16 MiB or non-text files | The contents are saved (up to 512 MiB), but the screen shows only the size and SHA-256 |
| The CLI's system prompt, tool definitions, the model's hidden reasoning | Not kept |
| Tool results the CLI trimmed before passing them to the model | Kept as trimmed |
| Effects a tool has already had outside (messages sent, changes on a remote server and so on) | Branching does not undo them |
| Line-by-line authorship between two turns that ran in the same folder at once | Not distinguished (section 2.6) |
| Usage and context size | Recorded but not shown in `/versions` |
| Turns before 2026-12-08 | No raw tool results, so only inputs appear in the steps |

**Opening it from another device**

- A browser on another device can also view `/versions` once signed in (`WORK_ALLOW_REMOTE` is on by default). Sign-in and outside access are covered in [security.md](security.md).
- When you click a branch button, the new folder is created on **the PC where the server runs**.

**Retention**: there is no deletion rule. Records keep accumulating.

## 6. How models use the same record

Details are in [agent-tools.md](agent-tools.md) and [features.md](features.md). This is only a summary.

- **The `turn_context` tool**: lets a model see a table of contents of past turns and read just the version, the single tool call, or the few output lines it needs. A version is referred to as `v<8 characters>`, and an item within it as `v<8 characters>#<number>` (`#0` is the request). The 8 characters are the first 8 of the file version ID if there is one, and match the `auto-push turn <8 characters>` in auto-push commit messages. This tool is not attached to every turn; it is attached only to sessions started with the pack below, or to the turns of a model newly joining a long conversation.
- **`[Context carried over]`**: when the context of the session being resumed exceeds **New session threshold** in ⚙ Settings (default 200,000 tokens), that turn starts a new session within the same conversation and puts this pack in front of the prompt. The chat window shows a **… so it continues in a new session** note.
- There is also a read path for the screen and for tests, `GET /api/turns`.

## 7. Storage location and size

- The work record database: `<data folder>/handoff/state/work-versions.sqlite` (in the default run, `<data folder>` is `<program folder>`). You can point it to another folder with `WORK_VERSION_STATE_DIR`. The file version record, the turn context record and the project registry all go into the same file.
- The turn context record when the work record is turned off: `<data folder>/handoff/state/turn-context.sqlite`.
- Branch folders: `<data folder>/handoff/state/projects/`.
- **Each piece of content is stored only once**: file contents and long text (tool output over 4 KB and the like) are stored once, named by their SHA-256 hash. Capturing the same file a hundred times, or getting the same output a hundred times, leaves one copy. Content over 256 KB is split into 64 KB–512 KB chunks and stored compressed, so when only part of a large file changes, only the changed chunks are added. Integrity is checked against the hash every time content is read back.
- When a successful turn that left a version ends, automatic backup backs up this database ([backup.md](backup.md)).
- The related environment variables (`WORK_VERSIONS_DISABLE`, `WORK_VERSION_STATE_DIR`, `WORK_VERSION_AREA`, `WORK_TRACK_ONLY`, `WORK_DISABLE_TOUCHED`, `WORK_ALLOW_TEMP_AUTO`, `WORK_MAX_*` and so on) are collected in [settings-env.md](settings-env.md).

## 8. Model-only work branches and the closed screen

This is only an overview. The design and details are in [design/work-versions.md](design/work-versions.md) and [design/context-versions.md](design/context-versions.md).

- **The `work_branch` tool**: a tool for models, given to turns that run in a project folder registered with the work record (a tracked folder). There is no screen for people to click. The flow is:
  1. `fork` copies the folder. Choosing an owner does not launch a model.
  2. The former `run` request is rejected. Use [Lead mode](lead-mode.md) to assign work.
  3. `diff` shows recorded changes to the copy.
  4. `merge`: a 3-way merge of the state before the branch, the current folder, and the copy's end state. Where changes overlap, the model chooses which side to use. New files excluded by the project's `.gitignore` are not written.
  - Checks before merging: the path, security (secrets) and syntax checks must pass, and if the project has tests, the tests must pass too. A project with no tests merges without them unless its setup has `allowNoTests: false`.
  - By permission: **Read-only** and **Plan only** turns get only `status` and `diff`; **Safe** turns ask with a **Merge branch** approval card before merging; **Auto** turns merge as soon as the checks pass. **Bypass** turns merge without asking even when the project requires human review ([permissions.md](permissions.md)).
- **The closed Studio screen**: the old human workspace screen `/versions/studio` and its API are closed. They open only when the server is started with `WORK_STUDIO_UI=1`, and existing tests use them. Opening it while closed gives the error **The agent workspace is for models only…**.
- **jj, Dolt and git integration**: the workspace engine connects to Jujutsu (`jj`) repositories, Dolt database branches, and local git export (`/work-git/`). On a local PC `npm ci` installs jj and Dolt along ([jj and Dolt installed together](getting-started.md#jj-and-dolt-installed-together)), and whether they are installed is shown under **Native engine** on the `/cluster` screen. For usage and limits, see [design/work-versions.md](design/work-versions.md).
- **Other features the engine has**: the human screen is closed, and models use them through the operations of the `work_version` tool ([agent-tools.md](agent-tools.md)).
  - Undo (`op-undo`, `op-restore`): goes back in a work branch's operation history by the last single operation, several steps (`steps: N`), or to a specified past operation or revision.
  - jj operation history: queries `jj op log` and undoes with `jj undo`. Several steps are handled with `jj op restore`, up to 20 steps at a time. It can also restore to a specified operation.
  - DB table versions (`table-capture`, `table-diff`, `table-publish`): captures, compares and publishes tables of MySQL and PostgreSQL databases registered in the connection file, table by table. Only tables with a primary key work, up to 20,000 rows and 12 MB at a time. SQLite files and Dolt branches are handled separately.
  - Setup rollout (stable and canary): there is a canary that applies a new setup version to only a share first, and promotion to the stable version. It needs an evaluation result that passed by actually running with that setup; a mock (dry-run) evaluation does not promote.
  - Context index (the `context_index` tool): a SQLite FTS5 (trigram) full-text search index. Like the turn context record in section 2.5, it keeps the original text as is; secrets are not masked (the user's decision of 2026-12-08: the CLIs keep the same text in their own session files).
  - Line-by-line comparison: the built-in comparison used when git is not available uses the Myers algorithm.

## Related documents

- [features.md](features.md): the chat window's list of work steps, snapshots and revert, fork
- [projects.md](projects.md): project registration, origin judgement and auto-push
- [backup.md](backup.md): automatic backup and restore of the work record database
- [agent-tools.md](agent-tools.md): tools for models such as `turn_context` and `work_branch`
- [permissions.md](permissions.md): permission types and approval cards
- [settings-env.md](settings-env.md): related environment variables
- [screens.md](screens.md): a guide to every screen
- [design/work-versions.md](design/work-versions.md), [design/context-versions.md](design/context-versions.md): design documents

## Source code

- `src/versions/work-versions.js` (baseline, automatic tracking scope, exclusion rules, origin judgement, branching, lists)
- `src/versions/version-inputs.js` (sensitive file names, instruction files, materials)
- `src/versions/work-diff.js` (diff calculation, the 16 MiB limit, paging by 24)
- `src/versions/file-journal.js` (the per-save history used only with `WORK_ENABLE_FILE_JOURNAL=1`, off by default)
- `src/studio/ops/turn-context.js` (turn context record, step list, trimmed display)
- `src/studio/core/studio-objects.js` (content chunk storage)
- `src/server/work-branch.js` (`work_branch` requests and merge approval)
- `src/studio/core/studio-branch.js` (creating branch copies, comparing changes and merging files)
- `src/server/turn-recording.js` — `beginTurnRecords`, `captureBaselines`, `recoveryFor`
- `src/server/turn-completion.js` — `finishJob`, `finishVersions`, `finishContext`
- `src/server/history-routes.js` — `/api/turns`, `/api/steps`, `/api/files`, `/api/snapshots`, `/api/diff`
- `src/server/project-routes.js` — `/api/snapshot`, `/api/restore`, `/api/gitinit`
- `src/server/version-routes.js` — `/versions`, `/api/work-versions`, `/api/work-versions/file-journal`, `/api/work-versions/context`
- `web/versions.html`, `web/code-diff.js`, `web/chat.html`
- `docs/en/design/work-versions.md`, `docs/en/design/context-versions.md`, items 2) and 3) of chapter 1 of the old `README.md`
