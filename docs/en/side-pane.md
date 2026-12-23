# Side pane

**English** | [한국어](../ko/side-pane.md)

> As of 2026-12-15 · v1.9.0

The side pane opens to the right of the conversation. **File tabs** show files that models mention or change. **Terminal tabs** let you run commands and watch commands a model runs. Open a **browser tab** in the dedicated Chrome profile or [connect a Chrome tab](#connect-a-chrome-tab) where you have already signed in. For the rest of the window, see the [screen guide](screens.md) and [feature list](features.md).

## Contents

- [What it is](#what-it-is)
- [Opening it](#opening-it)
- [Tabs per conversation](#tabs-per-conversation)
  - [When a tab of another conversation waits for you](#when-a-tab-of-another-conversation-waits-for-you)
- [File tabs](#file-tabs)
  - [The text view](#the-text-view)
  - [Markdown preview](#markdown-preview)
  - [Pictures and other files](#pictures-and-other-files)
  - [A turn's change](#a-turns-change)
  - [The buttons at the top of a tab](#the-buttons-at-the-top-of-a-tab)
- [The Files menu and the empty pane](#the-files-menu-and-the-empty-pane)
- [Which files open and which never do](#which-files-open-and-which-never-do)
- [Terminal tabs](#terminal-tabs)
  - [Opening a new terminal](#opening-a-new-terminal)
  - [The parts of a terminal tab](#the-parts-of-a-terminal-tab)
  - [What runs it](#what-runs-it)
  - [When a model uses the terminal](#when-a-model-uses-the-terminal)
  - [The output of commands Codex runs](#the-output-of-commands-codex-runs)
  - [Terminal lifetime and limits](#terminal-lifetime-and-limits)
- [Connect a Chrome tab](#connect-a-chrome-tab)
- [Browser tabs](#browser-tabs)
  - [Opening a new browser tab](#opening-a-new-browser-tab)
  - [The parts of a browser tab](#the-parts-of-a-browser-tab)
  - [What runs it (browser)](#what-runs-it-browser)
  - [When a model uses the browser](#when-a-model-uses-the-browser)
  - [Addresses it refuses and what it cannot do](#addresses-it-refuses-and-what-it-cannot-do)
  - [Browser lifetime](#browser-lifetime)
- [Reloading and restarting the server](#reloading-and-restarting-the-server)
- [On another device](#on-another-device)
- [Width, wide view, phone](#width-wide-view-phone)
- [Related documents](#related-documents)
- [Source code](#source-code)

## What it is

<p align="center">
  <img src="../images/en/dark/side-pane-file.png" alt="The side pane: its title row with Files ▾, ⤢ and Close, the tab row, and cart.js with line numbers and highlighting" width="464">
</p>

- It is one panel of the drawer on the right (where panels such as ⚙ Settings and Usage open). Its title row holds **Side pane**, **Files ▾**, ⤢ (wide view) and **Close**; below it are the tab row and then the content of the picked tab.
- There are four tab kinds, told apart by the icon before the tab's name.

| Icon | Tab | Content |
|---|---|---|
| ❐ | File | One file's text, preview or picture, or the change a turn made ([File tabs](#file-tabs)) |
| ❯ | Terminal | A shell you opened, or a command a model ran with its `terminal` tool ([Terminal tabs](#terminal-tabs)) |
| ▤ | Command output | The live output of a command Codex ran in its turn, read only ([The output of commands Codex runs](#the-output-of-commands-codex-runs)) |
| ◎ | Browser | A web page open in this PC's Chrome ([Browser tabs](#browser-tabs)) |
| ◉ | Connect a Chrome tab | [Pair one signed-in tab with this conversation](#connect-a-chrome-tab) |

- Terminal and command output tabs exist only when this PC has a way to start a terminal, browser tabs only when this PC has Chrome or Chromium. Without them the kind does not appear, not even in the menu.
- Within a conversation, one thing is one tab: opening a file or terminal that already has a tab goes to that tab instead of making a new one. Each conversation has its own tabs ([Tabs per conversation](#tabs-per-conversation)).
- A tab shows its icon, its name and ×. Hover over a tab to see the full path (for a terminal the command and folder, for a browser tab the address). Close a tab with × or the middle mouse button. When the tabs do not fit, scroll the mouse wheel over the tab row to move sideways.
- Terminal and browser tabs carry a **PC** mark after their name: that tab can be controlled only from a window opened on this PC ([On another device](#on-another-device)). The mark goes away when ⚙ allows other devices.
- A tab with something you have not looked at yet, such as a tab a model opened or a terminal waiting for input, is marked in the tab row; looking at it clears the mark.
- Like the other drawer panels, only one is shown at a time. Open ⚙ Settings while the side pane is open and the side pane is hidden; open the side pane again and its tabs are still there. Closing the pane with **Close** keeps the tabs too.
- File tabs only read files. The pane does not edit or delete them.

## Opening it

| What you do | What happens |
|---|---|
| Click a file link in an answer | The file opens in a new tab (or its existing tab). If the link has a line number, the pane goes to that line and marks it (the whole range, for a range). |
| Click a file name under **Changed files: …** on an answer card | The change that turn made to the file opens in the **Change** view ([A turn's change](#a-turns-change)). |
| **Tools ▾** → **Side pane** | Opens the pane. With no tab open, the [empty pane](#the-files-menu-and-the-empty-pane) shows. |
| **Files ▾** → **New tab** → **New terminal** | Opens a shell in the selected conversation's working folder ([Opening a new terminal](#opening-a-new-terminal)). |
| **Files ▾** → **New tab** → **New browser tab** | Opens an empty browser tab ([Opening a new browser tab](#opening-a-new-browser-tab)). |
| **Files ▾** → **New tab** → **Connect a Chrome tab** | Generate a code to [pair a signed-in tab](#connect-a-chrome-tab) with this conversation. |
| Click the ▤ button on a Codex command row in a turn's steps | Opens that command's **Command output** tab (named **Output: <command>**). |
| A model uses its terminal or browser tool | The tab appears by itself, in that turn's conversation. When the model waits for your input or your go-ahead, the pane opens with that tab in front; while you look at another conversation, the pane stays and that conversation's row in the list gets **❯ Input needed** ([When a model uses the terminal](#when-a-model-uses-the-terminal), [When a model uses the browser](#when-a-model-uses-the-browser), [When a tab of another conversation waits for you](#when-a-tab-of-another-conversation-waits-for-you)). |

- **File links**: links shown with a dotted underline in an answer. A model that points at a file with a Markdown link such as `[cart.js](src/cart.js#L42)` makes one. A link with only a file name and no folder, such as `app.js:3`, opens too. `http` and `https` addresses are not file links; they open in a new browser tab. Text that is not a link, such as a path in backticks (`src/cart.js`), does not open.
- **How a line number is written**: `cart.js:42`, `cart.js:42-50`, `cart.js#L42`, `cart.js#L42-L50`. A `file:///W:/shop-cart/cart.js` address works too.
- **Relative paths** are looked up from the selected conversation's working folder. Links inside a Markdown preview are looked up from that file's folder.

## Tabs per conversation

<p align="center">
  <img src="../images/en/dark/side-pane-waiting.png" alt="The conversation list: the picked conversation “README install guide”, and ❯ Input needed on the row of another conversation, “Fix the cart total bug”" width="300">
</p>

A side pane tab belongs to the conversation it was opened in. Pick another conversation in the list and the pane shows that conversation's tabs only.

- **Switching conversations**: the current conversation's tabs are hidden and the picked conversation's come back, with the tab you last looked at there picked. Hidden tabs are not closed: a terminal keeps running, a browser page stays as it was, and the tabs are still there when you come back. When the picked conversation has no tab, the tab row disappears and the [empty pane](#the-files-menu-and-the-empty-pane) (the files that conversation worked on) shows. Whether the pane is open or closed does not change when you switch.
- **Which conversation a tab joins**: a tab you open (a file link in an answer, **Changed files**, **New terminal**, **New browser tab**) belongs to the conversation picked at that moment. A tab a model opens with its `terminal` or `browser` tool belongs to that turn's conversation: while you look at another conversation it appears there quietly and shows when you pick that conversation. A Codex command output tab appears only while that conversation is on screen with the pane open.
- **The whole view's own tabs**: tabs opened with no conversation picked (**All (every model)**, or a new conversation from **＋ New conversation** before its first request) go into a set of their own that belongs to no conversation. A file link clicked on an answer card in the whole view opens there too. That set shows only while no conversation is picked. Sending the first request of a new conversation picks that conversation, so tabs opened before it stay in the whole view's set.
- **The same file in two conversations**: each conversation gets a tab of its own. Terminal and browser tabs stand for one thing on the server, so they exist only in the conversation they belong to.
- **The Files ▾ menu**: **Reopen a closed tab** and **Close all tabs** act on the current conversation's tabs only.
- **After a reload**: file tabs are kept in this browser per conversation (the whole view's as `*`) and open again when you pick that conversation. Whether the pane was open comes back only with the first conversation whose tabs come back after the reload ([Reloading and restarting the server](#reloading-and-restarting-the-server)).

### When a tab of another conversation waits for you

When a model asks for input in a terminal of another conversation (`ask_user`), or waits in the browser for something a person must do (`wait_user`), the screen and the side pane stay as they are. Instead:

- The row of that conversation in the list gets **❯ Input needed**. Hover over it for **A side pane tab is waiting for you · click to open it**. For a tab of the whole view's set it goes on the **All (every model)** row.
- A toast **Side pane of “<conversation name>”: Input needed: …** appears at the top. With notifications on under ⚙ **This device** a sound plays, plus a desktop notification when the window is hidden.
- Click that row: the window switches to that conversation, the side pane opens and the waiting tab comes to the front.
- The mark goes when you look at that tab, when the wait is over (the input is done, **Input done** or **Continue** is pressed, someone typed in another window, the command ended), or when the tab is closed.
- Something that is not a wait, such as a model opening a page in another conversation's browser (`open`), only adds the conversation's name to the toast and marks nothing in the list. The mark left on the tab shows when you pick that conversation.

## File tabs

At the top of a tab are the file's path (the folder dimmed, the file name in bold) and the [button row](#the-buttons-at-the-top-of-a-tab); below them come notes and the content. The view it opens in:

- **Change** when opened from **Changed files** or **Files this conversation worked on**.
- **Preview** for a Markdown file (`.md`, `.markdown`, `.mdx`) opened without a line number.
- **Raw** otherwise.

When a file can be shown more than one way, the left of the button row holds whichever of **Change** · **Raw** · **Preview** apply, to switch between them. For a file that is not text, such as a picture, **Current file** takes the place of **Raw**.

### The text view

- Every line has its number on the left. Long lines are not wrapped; they scroll sideways. **Wrap** folds them at the pane's width, and pressing it again unfolds them (this browser remembers it).
- Languages it knows get comments, strings, numbers and keywords in colour: JavaScript, TypeScript and JSON, Python, PowerShell, shell scripts, CSS, HTML, XML and SVG, Markdown, the C family (C, C++, C#, Java, Kotlin, Go, Rust, Swift, PHP), and settings files (YAML, TOML, INI and similar). Other files are shown without colour.
- Opened with a line number, the view scrolls that line to about a third of the way down and marks it (or the range).
- Big files get a note:
  - over 2 MB, only the first 2 MB are read: **A big file: showing the first 2.0 MB (of …).**
  - over 256 KB: **A big file: shown without highlighting.**
  - over 50,000 lines, only the first 50,000 are shown.
- The text encoding is read as UTF-8 first; UTF-16 (with a BOM) and the old Korean Windows encoding (EUC-KR) are read too. Anything other than UTF-8 is named in a note, such as **Text encoding: EUC-KR**.

### Markdown preview

<p align="center">
  <img src="../images/en/dark/side-pane-preview.png" alt="README.md previewed in the side pane: headings, lists and a code block drawn, with the Change, Raw and Preview buttons" width="464">
</p>

- Markdown is drawn the same way as the answers in the conversation (headings, lists, tables, code blocks, links).
- **Raw** switches to the text with line numbers.
- Click a file link inside the preview and that file opens in a new tab of the side pane. Relative paths are taken from this Markdown file's folder.
- A file over 512 KB says **Too big for the preview: showing the text.** and shows the text.

### Pictures and other files

- **Pictures** (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`): shown to fit the pane, with a note giving the type, size and width×height in pixels (for example `image/png · 48.0 KB · 1366×860`). A picture over 10 MB is not shown. An SVG is drawn only as a picture; scripts inside it do not run.
- **Files that are not text** (programs, archives and so on): the content is not shown, only the size and extension, as in **Not a text file, so its content is not shown. Size … · type ZIP**.

### A turn's change

<p align="center">
  <img src="../images/en/dark/side-pane-diff.png" alt="The Change view of the side pane: the lines a turn removed from and added to cart.js, and Open large in the work record ↗ below" width="464">
</p>

- It opens when you click a file name under **Changed files: …** on an answer card. It shows the change that turn made to the file the same way the work record screen compares code: removed lines on a red background with `-`, added lines on a green background with `+`.
- A file the turn created shows **A new file.** and its content. With nothing to show, it says **No change to show.**
- When the turn has a work record version, **Open large in the work record ↗** appears at the bottom. It goes to that version on the work record screen (`/versions`), where the side-by-side view, branching and the rest are ([Work record](version-control.md)).
- **Raw** shows the file as it is on disk now; **Change** goes back to the change.
- Changes are recorded only for turns sent from this window. A turn sent from a terminal or a desktop app has no **Changed files** row.

### The buttons at the top of a tab

| Button | What it does |
|---|---|
| **Change** · **Raw** (or **Current file**) · **Preview** | Switch the view. Shown only when there is more than one view. |
| **Wrap** | Folds or unfolds long lines of the text. Shown only in the text view. |
| **Copy** | Copies the file's content. Shown only for a text file and not in the **Change** view. For a big file of which only the first part was read, it copies that part and says so. |
| **Copy path** | Copies the file's full path. |
| ⟳ | Reads the file again, keeping the scroll position. Use it to see a file after a model changed it. |

## The Files menu and the empty pane

**Files ▾** in the title row opens a menu.

- **Files this conversation worked on**: the files the selected conversation's turns changed (40, newest first). Each shows its name and folder; a deleted file is marked **· deleted**. Click one to open it in the **Change** view. With no conversation selected it says **Pick a conversation first**.
- Under **New tab**, choose **New terminal** for a shell in this conversation’s folder or **New browser tab** for a web page. Only windows with input permission offer a terminal. **Connect a Chrome tab** is available locally and to signed-in remote windows with browser control enabled.
- **Reopen a closed tab**: reopens a tab recently closed in this conversation (up to 5). Shown only when a tab of this conversation was closed.
- **Close all tabs**: closes every open tab of this conversation; other conversations' tabs stay. Shown only when this conversation has tabs open.

With no tab open in this conversation, the pane shows its empty view:

- A note at the top: **Click a file link in an answer or a file under 「Changed files」 to open it here as a tab. Tabs stay when you open another panel and come back.**
- **Files this conversation worked on**: the same list as the menu, up to 200. It is built from the records of turns sent from this window, so without such turns it says **This conversation's turn records have no files (only turns sent from this window are recorded).**
- **Open by path**: type a file path in the box and press **Open** (or Enter). An absolute path works, and so does a path relative to the working folder. A line number such as `cart.js:42` works too.

## Which files open and which never do

Before opening a file the server judges its real path (links, `..`, letter case and short 8.3 names all resolved). There is no listing of the files in a folder.

**Files that open**

- Files in the conversation's working folders (the folders its turns ran in).
- Files in a registered project folder ([Project registration and auto-push](projects.md)).
- Files the conversation's turn records name (the changed-files record and the work record's changed files), even outside those folders.

Any other file does not open, with the note **Only files in this conversation's working folders or a registered project folder, or files its turn records name, can be opened.**

**Files that never open**

- The sign-in password folder (`<program folder>\access` by default, or the folder set with `LIVE_VIEW_TOKEN_DIR`).
- The server's state folder (`state`, with the sign-in records, the secrets and the browser tabs' own profile), the secret vault and its master key.

These are refused with **This file cannot be opened (the server's password or state folder).** even inside a project folder or named in a turn record.

**Files that open after a confirmation**

A file whose name suggests it may hold secrets (`.env`, key and certificate files, token, credential and password files and so on; the same rule the work record uses for files whose content it does not save) does not open at once. A window opened on this PC shows **This file may hold secrets. It opens after you confirm.** and a **Confirm and open** button. Press it, answer the question that follows with **Open**, and the content shows. The confirmation applies to that tab only.

## Terminal tabs

<p align="center">
  <img src="../images/en/dark/side-pane-terminal.png" alt="A terminal tab in the side pane: ● Running and the working folder at the top, Copy and ■ End, the shell below" width="464">
</p>

A shell on this PC, inside the side pane. It works like a terminal window next to the conversation: you type commands yourself, watch the commands a model runs as they run, and type where a model asks a person to, for a sign-in for example. The screen is drawn with xterm.js, so colours, cursor movement and progress bars that terminal programs use show as they are.

### Opening a new terminal

1. Pick a conversation in the list. The terminal opens in that conversation's working folder (with no conversation picked, in the folder in the folder box under the composer, else in the server's default folder).
2. Press **Files ▾** → **New tab** → **New terminal** in the side pane's title row.
3. A new ❯ tab opens with a shell. On Windows it is Windows PowerShell (`powershell.exe -NoLogo`, `cmd.exe` if there is none); on macOS and Linux it is `$SHELL` (`/bin/sh` if unset) as a login shell. The tab is named after the shell (for example `powershell`).
4. Click the shell and type. Change the tab's width and the shell's line width follows.

Example: if the Claude sign-in expired and a turn failed with **The Claude CLI sign-in on this PC has expired.**, type `claude auth login` in a new terminal and sign in as it says. The terminal inherits the server's `CLAUDE_CONFIG_DIR`, so the window's Claude turns use the sign-in you made here.

**New terminal** is shown only in a window that may type into terminals (a window opened on this PC, or another device that ⚙ allows).

### The parts of a terminal tab

| Place | What it shows |
|---|---|
| First item at the top | The state: **● Running**; when it ends **■ Ended · Exit code 0** (or **✕ Ended · Exit code 1** for a non-zero code). A command a model ran adds **· Command run by a model**. A terminal gone because the server restarted says **This terminal has ended: the server restarted or the terminal was closed.** |
| Next to it | The working folder. Hover to see the command and the folder. |
| **Copy** | Copies the text selected in the shell, or all the text on screen when nothing is selected. |
| **■ End** | Ends the program running in this terminal. Shown only while it runs and when this window may type. |
| Input request row | Shown only when a model asked for input ([When a model uses the terminal](#when-a-model-uses-the-terminal)). |
| The shell | Output and cursor. Click it to type. |

- **Copy and Ctrl+C**: with text selected in the shell, Ctrl+C copies it and clears the selection. With nothing selected, Ctrl+C goes to the shell and stops the running command, as usual.
- **View only**: in a window that may not type, keys do not reach the shell, and the screen is drawn at the shell's real size.

### What runs it

At start the server picks once how to start terminals.

1. **node-pty**: if the npm package `node-pty` is installed in the program folder, it is used. It is an optional install, not listed in `package.json` (`npm install node-pty` in the program folder, then restart the server). This path was not run on a real PC when this document was written.
2. **Codex CLI**: without node-pty, if the Codex CLI is installed, the terminal execution of `codex app-server` (`command/exec` with a tty) is used. All terminals share one app-server, which ends a minute after the last terminal ends. It starts no conversation thread and no turn, so **no model is called and no limit is used**. It runs with your own rights and no sandbox (`dangerFullAccess`), like any terminal.
3. **Neither**: the terminal feature is off. **New terminal**, terminal tabs, the models' `terminal` tool and Codex's ▤ button all stay hidden.

`terminal.provider` in `/api/meta` says which was picked (`node-pty` or `codex`). The environment variable `AGENT_CHAT_TERMINAL_PROVIDER` (`node-pty`, `codex`, `off`) forces one ([Environment variables](settings-env.md)).

The shell inherits the server's environment variables except the ones only the server uses (`AGENT_CHAT_*`, `AGENTCHAT_*`, `LIVE_VIEW_*`, `CLAUDE*`, `ANTHROPIC*` and so on) and the API billing variables. Only `CLAUDE_CONFIG_DIR` is kept (the `claude auth login` example above). `TERM` is `xterm-256color`.

### When a model uses the terminal

<p align="center">
  <img src="../images/en/dark/side-pane-terminal-ask.png" alt="A terminal tab where a model asks for input: Input needed, its message, the Input done button, and a Password: prompt below" width="464">
</p>

In turns you send from this window, the model can run commands in a side pane terminal with the MCP tool `terminal` (only while the terminal feature is on; arguments and permissions are in [Agent tools](agent-tools.md)). It is meant for commands that take long or may need a person to type a sign-in or a password.

- **Running**: when the model calls `run`, the turn's progress card shows **Ran in a terminal: <command>**, and a ❯ tab for the command appears quietly among that conversation's side pane tabs (the pane is not opened; while you look at another conversation it shows when you pick that one). The tab is named after the start of the command, and its state is **● Running · Command run by a model**. Open the pane to watch the output live.
- **Asking for input**: when the model calls `ask_user`, a window showing that conversation opens the side pane with that tab in front, and below the tab's top row come **Input needed**, the model's message (for example "Please type your GitHub password"), **Click the terminal below and type. When you are done, press Input done.** and an **Input done** button. A toast **Input needed: …** appears at the top, and with notifications on under ⚙ **This device** a sound plays, plus a desktop notification when the window is hidden. While you look at another conversation, the pane stays and that conversation's row in the list gets **❯ Input needed** ([When a tab of another conversation waits for you](#when-a-tab-of-another-conversation-waits-for-you)).
- **Typing and handing back**: click the shell and type (at a password prompt the characters you type are not shown, which is normal). The model gets control back when the command ends, when you press **Input done**, or when the output has been quiet for 4 seconds after you pressed Enter. It receives the output text and the exit code and goes on.
- **Approval**: in a turn with **Safe** permission, every run (`run`), typing (`write`) and ending (`kill`) first raises an approval card named **Run in terminal**. The card shows the command and folder (or the text to type). Pressing **Keep allowing this tool for this task** on the card stops the questions for the rest of that turn. **Auto** turns are asked too (such a command passes through no program's sandbox or review). **Bypass** turns are not asked; **Read-only** and **Plan only** turns can only read output and list terminals ([Permissions](permissions.md)).
- **Closing the tab**: a command a model ran keeps running when you close its tab. Reopen it with **Files ▾** → **Reopen a closed tab**. To stop it, press **■ End** on the tab.

Seen from another device that may not type, a tab asking for input shows **You can't type on this device. Type in a window opened on this PC.** under the message, and no **Input done**.

### The output of commands Codex runs

<p align="center">
  <img src="../images/en/dark/side-pane-terminal-output.png" alt="The ▤ button at the end of a command row in a Codex turn's steps, and the side pane's Output: … tab (Command run by Codex · read only)" width="464">
</p>

When a Codex turn runs a shell command, the server collects its output as it comes (when Codex runs through app-server, that is with ⚙ **When Codex asks for approval** at its default, **Show a card in this window**).

- In the progress card's steps, a ▤ button appears at the end of that command's row. Press it and an **Output: <command>** tab opens in the side pane. Its state reads **● Running · Command run by Codex · read only**, with the exit code once the command ends.
- In a window showing that conversation with the side pane already open, an output tab appears quietly for each Codex command. With the pane closed none appears; open them with ▤.
- It is read only: no typing, no ending. **Copy** works.
- Claude reports a command's output only once it ends, so Claude turns have no such tab. Antigravity does not have it either.
- The server keeps only the latest 30 finished terminals and command outputs. Pressing ▤ on an older command says **The server no longer keeps this command's output.**

### Terminal lifetime and limits

- **8 at once**: your shells and models' commands together, up to 8 running at a time (command outputs do not count). Beyond that: **Up to 8 terminals can run at once. End one you no longer use and try again.**
- **Output kept**: the last 256K characters per terminal. Opening the tab again or reloading draws this much again.
- **Closing a tab**: closing the tab of a shell you opened ends the shell. A command a model ran keeps running when its tab is closed.
- **Deleting a conversation** ends its terminals and takes them out of the list.
- **Restarting the server**: while a command a model ran has not finished, **Restart server** is refused with **A command a model ran in a terminal has not finished (…). Restart once it ends, or end it in the side pane first**. Shells you opened do not block it; a restart ends them, and their tab says **This terminal has ended: the server restarted or the terminal was closed.**

## Connect a Chrome tab

Add **ACC Studio for Chrome** once to work with a signed-in tab. The web and Windows desktop editions use the same extension. Check the site and conversation before sharing a page with a model.

**On a NAS coordinator**, use the [worker PC that allows Chrome pairing](nas-central.md) wherever the steps below refer to the server PC. Enable remote browser control and start the worker with `--chrome-tabs`. Select that PC under **PC running Chrome** before generating a code. The model handling the conversation may run on another worker.

<p align="center">
  <img src="../images/en/dark/side-pane-chrome-worker.png" alt="Choose the worker PC running Chrome" width="464">
</p>

1. On the computer running the server, open a regular window in Chrome 106 or later. Go to `chrome://extensions`, turn on **Developer mode** and choose **Load unpacked**.
2. Select the program's `chrome-extension` folder. For an installed desktop copy, use `%LOCALAPPDATA%\Programs\ACC Studio Desktop\chrome-extension`. For the ZIP, look beside `ACC Studio.exe`. Pin the extension. After updating the files, use **Reload** on its extension card.
3. Choose a conversation and open **Tools ▾ → Side pane → Files ▾ → New tab → Connect a Chrome tab**. To issue a code remotely, enable **⚙ Settings → Side pane → Allow driving the browser from other devices** in a local window on the server PC. Use server 1.11.2 or later with extension 1.1.0 or later. Restart the server and reload the extension after updating. Older versions still ask for each action.

<p align="center">
  <img src="../images/en/dark/side-pane-chrome-menu.png" alt="Connect a Chrome tab in the Files menu" width="248">
</p>

4. On the server PC, open the HTTPS tab in Chrome and click **ACC Studio for Chrome**. In ACC Studio, choose **Generate code**, then **Copy code**. Paste it only in the extension window on the server PC, even if you generated it remotely. Select **Connect** and keep the extension window and tab open.

<p align="center">
  <img src="../images/en/dark/side-pane-chrome.png" alt="Generate a code in the side pane" width="464">
</p>

<p align="center">
  <img src="../images/en/dark/chrome-connect.png" alt="The selected site and the code field" width="442">
</p>

In that conversation, try “Read this tab and summarize it.” The **permission mode of the current turn** determines how the extension responds. Use **KO** or **EN** to change the extension language.

| ACC Studio mode | What happens on the tab you selected |
|---|---|
| Read only or Plan | Reading starts immediately. Clicks and typing stay blocked even with saved permissions. |
| Auto or Bypass | Reading, clicking and filling empty fields run without a prompt. |
| Safe | If no grant applies, review the site, conversation, model and request. Deny or choose one of the following scopes. |

- **Allow once** covers just the action shown.
- **Allow for this turn** covers the model’s current turn on this connection.
- **Always allow on this site** covers the exact HTTPS host and port. Subdomains and other ports are separate.
- **Always allow** covers all sites you explicitly connect in this Chrome profile. Each new connection still requires choosing a tab and entering a code.

<p align="center">
  <img src="../images/en/dark/chrome-review.png" alt="Review a model’s request to read the tab" width="442">
</p>

Site and global choices stay in this Chrome profile. Select **Revoke for this site** to remove a site grant. **Clear all permissions** removes saved choices and turn grants in this window. Auto and Bypass continue to run immediately. To stop access, select **Disconnect**.

<p align="center">
  <img src="../images/en/dark/chrome-permissions.png" alt="Revoke the current site or clear saved choices" width="442">
</p>

- Each code works once within five minutes. A conversation can connect to one tab at a time. Switching conversations does not transfer access.
- An approved read sends up to 20,000 characters of page text and up to 80 visible controls to the model. Shared text may appear in the conversation or work history. Avoid sensitive pages.
- Handle sign-ins and payments yourself. The extension excludes passwords, existing drafts, file inputs and other frames from text entry. A site may process input immediately. Disconnecting cannot undo an action.
- Choose **Disconnect** in the extension window or the side pane. Closing or reloading the tab or extension window, changing the tab's address or reaching one hour ends the connection. Reconnect with a new code.
- Incognito windows, IP addresses, local-only names and internal browser pages are unsupported. Chrome may restrict extension access on some HTTPS sites too. Check both windows and inspect the original tab before repeating an uncertain action.

## Browser tabs

<p align="center">
  <img src="../images/en/dark/side-pane-browser.png" alt="A browser tab in the side pane: the ←, → and ⟳ buttons and the address bar, with a sign-in page below" width="464">
</p>

Web pages inside the side pane, which you can view and click. Most sites refuse to be shown inside another page's frame (iframe), so the server runs this PC's Chrome without a window, sends its picture to the tab and hands the clicks and keys of the tab back to Chrome. Use it to look at a site you are developing, to read a page a model opened alongside it, or to do a sign-in a model cannot do for you.

### Opening a new browser tab

1. Press **Files ▾** → **New tab** → **New browser tab** in the side pane's title row.
2. The empty ◎ tab says **Type an address above. It opens in Chrome on this PC, and sign-ins stay in this browser.**
3. Type `https://example.com`, `example.com` or `localhost:3000` in the address bar (**Type an address and press Enter**) and press Enter. Without a scheme, `https://` is added, or `http://` for `localhost` and IP addresses. Text that is not an address, such as words with spaces, is refused with **That is not an address. Type one starting with https:// or a name like example.com.** There is no search.
4. When the page opens, the tab takes the page's title as its name.

### The parts of a browser tab

| Place | What it does |
|---|---|
| ← / → | Back / Forward. Dimmed when there is nowhere to go. |
| ⟳ | Reload. While the page loads it turns into ✕ (Stop). |
| Address bar | The current address. Click it, edit, and press Enter to go. Esc puts the current address back. |
| Note rows | Shown under the address bar only when needed: the model waiting (**The model is waiting: …** with **Continue**), the page's questions (alert, confirm, prompt), and notices from the server (a blocked address, an upload and so on, closed with ×). |
| The page | The page as Chrome draws it. The tab's size is the page's size. |

- **Clicks and the wheel**: click the picture and Chrome clicks the same spot (double and triple clicks and dragging included). The mouse wheel scrolls the page. On a touch screen a finger drag scrolls and a short tap clicks.
- **Keyboard**: click the page once and keys go to it. Korean is sent one finished syllable at a time, so the page does not show a syllable while it is being composed; it appears when the syllable is done. Pasting (Ctrl+V) goes in as text, and text selected in the page and copied with Ctrl+C lands in this window's clipboard (Ctrl+X copies and then deletes).
- **The page's questions**: when the page shows `alert`, `confirm` or `prompt`, a note row says **The page asks: …** with **OK** and **Cancel** (and an answer box for a prompt). A confirmation before leaving says **Leave this page?**.
- **New windows**: a new window the page opens (`target=_blank`, a popup) becomes a new browser tab in the side pane.
- **Screen states**: before the first picture **Loading the screen…**, while a sleeping browser starts again **Waking the browser…**, and when the page dies **The page stopped working. Reload it with ⟳.**

Browser tabs live in the server. Other windows on this PC and the window on your phone see the same tabs, and when one window goes to another address the tab changes in the other windows too. Each tab belongs to a conversation (the one you opened it in, the turn's conversation for a tab a model opened, the opener's for a new window a page opened), and any window shows it when that conversation is picked. Closing a tab from a window that may control it closes the server's tab, so it leaves every window.

### What runs it (browser)

- **The browser**: Google Chrome on this PC or Chromium when available, started without a window (`--headless=new`). With neither, browser tabs and the models' `browser` tool do not appear. The environment variable `AGENTCHAT_BROWSER_BIN` names the program to use, and `AGENTCHAT_BROWSER=off` turns the feature off ([Environment variables](settings-env.md)).
- **The connection**: it is driven through a pipe (`--remote-debugging-pipe`), with no debugging port open. No other program on this PC can take the browser over, and however the server ends, the browser ends with it.
- **Its own profile**: `<state folder>/browser-profile-chrome`, separate from the Chrome you use day to day. Sign-ins and cookies made here stay for next time. The folder is inside the state folder, so the side pane's file view cannot open it, and it is kept out of the work record and the backups.
- **The picture**: the server streams JPEG frames (at most 25 a second). A moving page costs about 70 to 150 KB/s, a still page almost nothing. A tab that is not visible, or a hidden window, receives nothing. The page's language follows the window language (`ko-KR` for a Korean window, `en-US` for an English one).

### When a model uses the browser

In turns you send from this window, the model uses the side pane's browser with the MCP tool `browser` (only when this PC has Chrome or Chromium; arguments and permissions are in [Agent tools](agent-tools.md)).

- **Opening**: when the model opens an address with `open`, a new ◎ tab appears in that turn's conversation with a toast **The model opened a page in the side pane: example.com**. With that conversation on screen and the pane open the tab comes to the front; with the pane closed the tab is only marked. While you look at another conversation the toast starts with that conversation's name.
- **Reading and screenshots**: `read` gives the model the address, title and visible text (up to 20,000 characters); `screenshot` saves the page as a PNG and gives the model its path. The PNG is deleted after an hour.
- **Handing over to you**: for something a person must do, such as signing in, the model calls `wait_user`. With that conversation on screen the side pane opens (while you look at another conversation, that conversation's row in the list gets **❯ Input needed** instead) and the tab's note row shows **The model is waiting: <the model's message>** with a **Continue** button. Sign in on the page, press **Continue**, and the model gets control back. One wait lasts up to 10 minutes; if you have not pressed it by then, the model can wait again.
- **Approval**: in a turn with **Safe** permission, each site (origin) the turn opens for the first time raises an approval card **Open browser** with the site and address. **Keep allowing this tool for this task** stops the questions for the rest of that turn's sites. **Auto** turns are not asked for internet addresses, only for this PC (localhost on another port) or the home network (private IPs, the Tailscale range, names such as `.local`). **Bypass** turns are not asked; **Read-only** and **Plan only** turns can only `read` and `screenshot`. A model picks and reads only its own conversation's tabs (and the shared tabs opened with no conversation picked) ([Permissions](permissions.md)).
- **What a model cannot do**: click and type. Clicking and typing on the page are yours alone.

### Addresses it refuses and what it cannot do

- **Only `http` and `https`**: other schemes such as `file:`, `chrome:`, `edge:`, `devtools:`, `javascript:` and `data:` are refused with **Only http and https addresses open (file: does not).** This keeps the browser from stepping around the limits of the side pane's file view.
- **This server's own address**: the chat window server's ports on any of this PC's own names (`localhost`, `127.0.0.1` and so on) are refused with **This server's own address cannot be opened in the side pane browser.** The browser runs on this PC, so the server would let it in without a password.
- The check covers not just what you type in the address bar but redirects, frames inside a page, popups and requests a page's scripts send. When something is blocked, a note row says **Blocked address: … · reason**.
- **Downloads**: refused. Clicking a download link saves nothing.
- **Uploads**: no file chooser opens; a note says **Uploading files is not possible in the side pane browser yet.**
- **Sound**: muted.
- **Tab count**: up to 6 (`AGENTCHAT_BROWSER_MAX_TABS`). Beyond that: **Up to 6 browser tabs can be open. Close one you do not need.** A new window a page opens beyond the limit does not open either.
- **Not verified**: typing by hand with a real Korean input method, and a phone keyboard and touch, were not checked on real devices when this document was written (the automated tests check only the path that sends finished syllables). The page's mouse cursor shape and its right-click menu are not shown.

### Browser lifetime

- The server starts Chrome when the first browser tab opens.
- With no tab left, Chrome is closed after 3 minutes.
- With tabs that nobody has looked at or used for 30 minutes, Chrome is closed and the tabs sleep. A sleeping tab remembers its address and title and opens again after **Waking the browser…** when someone looks at it. Chrome is not closed while a model waits with `wait_user`.
- Restarting the server clears the tab list; only the sign-ins in the profile remain.
- Browser tabs do not block **Restart server**.

## Reloading and restarting the server

| Tab | After a reload | After a server restart |
|---|---|---|
| ❐ File | The tabs you had open come back per conversation (the whole view's too). Pick the conversation and its tabs open again (content read anew), with the picked tab. Whether the pane was open comes back only with the first conversation restored after the reload. Kept in this browser (`agentchat.sidePane.tabs`, the last 30 conversations). | Same as a reload. |
| ❯ Terminal | Reattaches to terminals still running and draws the output the server kept. A terminal waiting for input comes to the front (one of another conversation puts **❯ Input needed** on that conversation's row). | Shells and commands end: **This terminal has ended: the server restarted or the terminal was closed.** |
| ▤ Command output | Not reopened. Open it again with ▤ in the steps. | The output is gone. |
| ◎ Browser | The server's tabs come back as they were. | The tab list is gone. Sign-ins stay in the profile. |

## On another device

On another signed-in device, you can view files, terminal output and pages in the dedicated browser. **By default, only local windows on the server computer have control.**

| Tab | Works on another device | Only in a window opened on this PC |
|---|---|---|
| ❐ File | Viewing files in the range above | Opening files whose names suggest secrets. Another device gets no confirm button: **A file that may hold secrets can be viewed only in a window opened on this PC.** |
| ❯ Terminal, ▤ Command output | Watching the output live, copying | Opening a new terminal, typing, resizing, ending, **Input done** |
| ◎ Browser | Seeing the page | Going to an address, clicking, typing, opening and closing tabs, **Continue**, answering the page's questions |
| ◉ Connect a Chrome tab | Hidden by default. With remote control enabled, issue a code, check status or disconnect | Select the tab and enter the code on the server PC. Disabling remote control ends codes and connections created remotely. |

- A tab another device may not control carries a note at the top of its content. Terminal: **View only · you can type into terminals only in a window opened on this PC (allow it in ⚙ Settings → Side pane)**. Browser: **View only · the browser can be driven only from a window opened on this PC (⚙ Settings → Side pane on this PC can allow it)**. Closing a browser tab on another device removes it from that window only; the server's tab stays.
- **Allowing it**: in a window opened on this PC, turn on **Allow terminal input from other devices** or **Allow driving the browser from other devices** under ⚙ Settings → **Side pane**. Both are off by default and ask once when turned on. Another device cannot turn them on ([Settings](settings.md)). Allowing terminal input lets any signed-in device run commands on this PC; allowing browser control lets other devices use the sign-ins kept in that browser. What that means is in [Login, remote access and secret vault](security.md).
- Requests sent by a page of another site are refused. Only the chat window page works.

How to connect from another device is in [Access from outside](remote-access.md), and what counts as this PC is in [Login, remote access and secret vault](security.md).

## Width, wide view, phone

- **A wide window (1,181 px or more)**: the side pane becomes a column on the right, and the conversation area narrows to make room. Its first width is 34% of the window (400 to 560 px).
- **Changing the width**: drag the pane's left border. It goes down to 320 px and up to the point that leaves the conversation list (300 px) and 360 px of conversation area. Double-click the border for the first width again. This browser remembers the width. Terminal and browser tabs follow the new width with the shell's line width and the page's size.
- **A narrow window (1,180 px or less)**: like the other drawer panels it opens from the right over the conversation (540 px at first).
- **⤢ Wide view**: the pane covers the whole conversation area. The conversation list stays in sight (at 900 px or less the pane covers the screen to its left edge). The button turns into ⤡; press it to go back to the normal width. This browser remembers this choice too.
- **Phone (640 px or less)**: the pane covers the whole screen. There is no border to drag and no ⤢, and **Close**, the tabs and the buttons get bigger for fingers.

<p align="center">
  <img src="../images/en/dark/side-pane-mobile.png" alt="The side pane at phone width: a file tab covering the whole screen" width="375">
</p>

## Related documents

- [Screens](screens.md)
- [Features and how to use them](features.md)
- [Agent tools](agent-tools.md) (`terminal`, `browser`)
- [Permissions](permissions.md) (the approval cards for the terminal and **Open browser**)
- [Settings](settings.md) (⚙ **Side pane**)
- [Work record (built-in version control)](version-control.md)
- [Project registration and auto-push](projects.md)
- [Login, remote access and secret vault](security.md)

## Source code

- `web/side-pane.js`: the pane and its tabs (`SidePane.open`, `register`, tabs per conversation `applyView`, `paintStrip`, waiting tabs `marks`, `SidePane.waiting`, the empty pane `paintEmpty`, the **Files ▾** menu `fillMenu`, width `setWidth`, `dragStart`, wide view `setWide`, tabs kept over a reload `persistNow`, `restoreConv`), the file tab (`fileTab`: text `renderSource`, highlighting `highlight`, preview, pictures `renderImage`, change `renderDiff`), links in answers (`parseRef`). Its head comment explains how another tab kind is added (`SidePane.register`, `persist`).
- `web/side-pane.css`: width and layout (1180, 900 and 640 px, wide view `sp-wide`)
- `web/side-terminal.js`, `.css`: terminal and command output tabs (xterm.js in `web/vendor/xterm/`), the input request row, the ▤ button (`decorate`), ⚙ **Allow terminal input from other devices**
- `src/server/terminals.js`: picking the terminal provider (`pickProvider`: node-pty, `codex app-server`), the shell's environment (`shellEnv`), `/api/terms`, `/api/term/*`, the models' `terminal` tool (`tool`), Codex command output (`execStart`, `execOutput`, `execEnd`)
- `web/side-browser.js`, `.css`: browser tabs (the picture, passing clicks, wheel and keys, note rows), ⚙ **Allow driving the browser from other devices**
- `src/server/browser-pane.js`: finding Chrome or Chromium (`findBrowser`), the address check (`checkUrl`), the picture stream, `/api/browser/*`, the models' `browser` tool (`tool`), closing and sleeping
- `src/server/file-scope.js` — Conversation and project folders, individual files named in records and paths that are always blocked
- `src/server/file-view.js` — `GET /api/file`, `GET /api/file/raw` check real paths, secret names and size limits (2 MB for text, 10 MB for images)
- `web/chat.html`: **Side pane** in **Tools ▾** (`sidePaneBtn`), **❯ Input needed** in the conversation list (`spWait`), the file names under **Changed files** (`a[data-diff]`), ⚙ **Side pane** (`spTermRow`, `spBrowserRow`)
