# Side pane

**English** | [한국어](../ko/side-pane.md)

> As of 2026-12-25 · v1.9.17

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
- [Gemini Web](#gemini-web)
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
| **Files ▾** → **New tab** → **Connect a Chrome tab** | [Download the extension and connect a tab](#connect-a-chrome-tab) from a signed-in device or disconnect it. |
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

With **ACC Studio for Chrome 1.5.2** and the **1.9.17** direct PC server, sign in to ACC and connect a tab without copying a code. For example, when you open ACC on your laptop, you can share a tab from that laptop. Install the extension and sign in to ACC on each device that shares an ordinary tab. Devices that only send questions to [Gemini Web](#gemini-web) can use the main PC’s connection.

In **Chrome 116 or later**, pin ACC from the Extensions menu. Click the icon to open a popup just below it. Click outside to hide the popup. Choose **Disconnect** to end sharing.

- **ON** means a link is active. Use the list at the top of the popup to switch between links.
- **A number** counts pending reviews. Click the icon from another tab to review a request without sharing the tab you are viewing.

1. To use another device, open **⚙ Settings → Side pane → Allow driving the browser from other devices** in a local window on the server PC. This also lets signed-in devices control the server PC’s side pane browser. Use HTTPS to reach ACC remotely.
2. In the Chrome profile you want to use, sign in to ACC and choose a conversation. Open **Tools ▾ → Side pane → Files ▾ → New tab → Connect a Chrome tab** and choose **Download Chrome extension (.zip)**.

<p align="center">
  <img src="../images/en/dark/side-pane-chrome-menu.png" alt="Connect a Chrome tab in the Files menu" width="248">
</p>

<p align="center">
  <img src="../images/en/dark/side-pane-chrome.png" alt="Download the extension and set up auto-connect" width="464">
</p>

3. Extract the ZIP to a folder you plan to keep. Open `chrome://extensions` in a regular Chrome window. Turn on **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. You can also use the bundled `chrome-extension` folder. When updating, replace the files in the same folder, reload the extension on its card and refresh the ACC tab.
4. Once per profile, click the extension icon in the **signed-in ACC tab**. Check your ACC address, choose **Enable auto-connect on this device** and allow that site in Chrome. You can close the setup popup. The profile remembers one address. Registering another one removes the previous address and its saved grants.

<p align="center">
  <img src="../images/en/dark/chrome-account.png" alt="Check your ACC address and enable auto-connect" width="410">
</p>

On your next sign-in to that address in this Chrome profile, the extension automatically recognizes ACC. **Ready to auto-connect** means you can choose a tab. No tab content has been shared yet. The registered address stays in local extension storage. Neither the address nor the login is synced to other devices.

<p align="center">
  <img src="../images/en/dark/side-pane-chrome-ready.png" alt="Ready to auto-connect after signing in" width="464">
</p>

5. Leave your ACC conversation open and click the icon on the **HTTPS tab you want to share**. If you see an existing connection or a pending review, select **Connect current tab** from the list at the top. One open conversation connects automatically. If several are open, select one. Check the site, conversation and ACC address. Keep both tabs open. You can close the popup.

<p align="center">
  <img src="../images/en/dark/chrome-choose.png" alt="Choose one of several open ACC conversations" width="410">
</p>

Once connected, the side pane shows the site shared with this conversation. Choose **Disconnect** to stop sharing. Your Chrome profile stays ready for the next tab. If you revoke site access in Chrome, registering that ACC address again clears the action permissions you saved for it.

<p align="center">
  <img src="../images/en/dark/side-pane-chrome-linked.png" alt="Shared site and Disconnect button" width="464">
</p>

**To reconnect** when the extension cannot find a conversation, sign in at the saved ACC address in the same profile, select a conversation and choose **Check again**. To remove the address, click the icon in the ACC tab and choose **Forget this ACC address**. Disconnect any existing tab or pending code for the conversation in the side pane first.

**To use a code on the server PC**, choose **Get a code for the server PC → Copy code** in the side pane. Paste it only into the extension popup for the HTTPS tab you selected on that PC. Choose **Connect** and keep the shared tab open. You can close the popup. Even codes generated remotely must be entered on the server PC. Keep codes and login details out of chat.

<p align="center">
  <img src="../images/en/dark/chrome-connect.png" alt="Auto-connect instructions and the optional server PC code" width="410">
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
- **Always allow** covers every site you explicitly connect to the same ACC address in this profile. Code-based connections have separate grants. Click the icon for each new tab you want to share.

<p align="center">
  <img src="../images/en/dark/chrome-review.png" alt="Review a model’s request to read the tab" width="410">
</p>

Site and global choices stay in this Chrome profile. Select **Revoke for this site** to remove a site grant. **Clear all permissions** removes saved choices and turn grants on all active tab connections in this profile. Auto and Bypass continue to run immediately. To stop access, select **Disconnect**.

<p align="center">
  <img src="../images/en/dark/chrome-permissions.png" alt="Revoke the current site or clear saved choices" width="410">
</p>

- Codes work once within five minutes. A conversation can connect to one tab at a time. Changing the conversation or closing the ACC tab used for auto-connect ends the connection. Revoking the remote login or disabling remote control also ends the affected connection.
- An approved read sends up to 20,000 characters of page text and up to 80 visible controls to the model. Shared text may appear in the conversation or work history. Avoid sensitive pages.
- Handle sign-ins and payments yourself. The extension excludes passwords, existing drafts, file inputs and other frames from text entry. A site may process input immediately. Disconnecting cannot undo an action.
- Choose **Disconnect** in the extension popup or side pane. The connection ends after one hour, when the shared tab’s address changes or when you close or reload the shared tab. Click the icon to reconnect. For manual pairing, generate a new code.
- Incognito windows, IP addresses, local-only names and internal browser pages are unsupported. Chrome may restrict extension access on some HTTPS sites too. Check the popup and conversation and inspect the original tab before repeating an uncertain action.

## Gemini Web

With **1.9.17** on the PC and **ACC Studio for Chrome 1.5.2**, connect a Google account once to use [Gemini](https://gemini.google.com/app) across existing and future ACC conversations. Each conversation gets its own Gemini chat. The model, web limits and activity settings come from the signed-in Google account in Chrome. No API key is needed. ACC does not switch to the web service automatically when AGY reaches a limit.

### Connect once for all conversations

1. In an existing conversation, choose **Gemini Web → Connect in Chrome → Chrome extension ZIP**. Follow the [installation instructions](#connect-a-chrome-tab). To update, replace the files in the same folder and reload **ACC Studio for Chrome** at `chrome://extensions`. Reload the ACC page too.
2. Sign in to ACC in the Chrome profile you use for Gemini. Click the extension icon on the **ACC tab**, check the address and select **Enable auto-connect on this device**. Even if Chrome closes the popup while showing its permission prompt, clicking **Allow** completes registration in the background. Skip this step if the same address is already registered.
3. On the main PC, sign in to Gemini in a regular Chrome tab. Check the Google account and click the extension icon on the **Gemini tab**. To send from other devices or other AI models without a second prompt, select **Auto-approve questions from other devices and models**. To keep that choice across restarts, also select **Reconnect to the same account when Chrome restarts**.
4. Choose **Connect all ACC conversations with this account** and grant access to the Gemini site when Chrome asks. Even if Chrome closes the popup during the permission prompt, allowing access completes the connection in the background and shows **ON** on the icon.
5. Keep **Chrome and a signed-in ACC tab** open on the main PC. Once you see **ON** on the icon, you can close the popup. On a laptop, phone or connected desktop app, sign in to the same server and open a conversation. You can skip signing in to Gemini on that device. A standalone installation running its own server has a separate connection.

<p align="center">
  <img src="../images/en/dark/chat-gemini-web.png" alt="Gemini Web connection steps and extension download" width="580">
</p>

<p align="center">
  <img src="../images/en/dark/chrome-gemini-choose.png" alt="Choose automatic reconnection and approval for other devices" width="410">
</p>

<p align="center">
  <img src="../images/en/dark/chrome-gemini-account.png" alt="Change auto-approval while connected to all conversations" width="410">
</p>

### Send remotely without a second prompt on the main PC

On the server PC, enable **⚙ Settings → Side pane → Allow driving the browser from other devices**. This also lets signed-in devices control the server browser. Sign in at the registered HTTPS address on the other device and check the auto-approval message in **Gemini Web**.

- **Auto-approve questions from other devices and models** starts off. It covers **all current and future HTTPS sign-ins** to this server, as well as questions from other AI models (`ask_gemini_web`) in the same conversation. Leave it off if you share server access with other people.
- The connected Google account receives the questions and context you send, the results you explicitly share after review, and questions sent by other AI models via `ask_gemini_web`. Chrome still asks about questions from other sign-ins on individual tab links. Review file changes, commands, assignments and sharing in ACC on the requesting device.
- Change the setting in the extension popup while connected. Questions already waiting when you enable it still need review. Turn it off to review new questions again. This cannot recall a message already sent.

### How conversations continue

- Choose **Gemini Web** in an existing conversation. When you see **Ready to send**, type your question and choose **Send to Gemini** or press **Ctrl+Enter** (**⌘+Enter** on Mac). The first question opens a dedicated tab. Later questions use the same Gemini chat, reopening it if needed. **Fresh Gemini chat** starts over for this ACC conversation only. The match changes after a reply arrives. The original Google chat stays available.
- **Include recent messages and project details** starts unchecked. It previews the project name, conversation title and up to eight recent user, model and Gemini entries in this conversation. Edit up to 8,000 characters before sending. Check for private data even though some secrets are masked. **Use current draft** copies only the text of the current draft. ACC does not automatically send attachments or the project folder.
- Questions you send from the connected ACC sign-in go straight to Gemini. Local windows on the same PC share local access. When ACC is waiting for Chrome, click the numbered icon, review the text and click **Send this question** or **Decline**. A declined request never reaches the Gemini text box. Regular tab grants and CLI permissions have no effect on this check.
- Each ACC server supports one account connection. To link an existing Gemini chat directly, click the extension icon in that tab. If the account link appears, select **Connect current tab**. Choose **Connect →** beside the open ACC conversation. That link takes priority for this conversation only. Keep both tabs open. You can close the popup. Changing chats, closing a tab or reaching one hour ends this individual link. Choose **Use as a regular Chrome tab** to use the ordinary browser tools.

<p align="center">
  <img src="../images/en/dark/chat-gemini-ready.png" alt="Choose a mode or a fresh Gemini chat after connecting" width="580">
</p>

<p align="center">
  <img src="../images/en/dark/chat-gemini-mobile.png" alt="Ask a question from a phone through the connected Chrome window" width="390">
</p>

<p align="center">
  <img src="../images/en/dark/chrome-gemini-review.png" alt="Review and approve or decline a question from another sign-in" width="410">
</p>

### Modes and collaboration

| Mode | What happens |
| --- | --- |
| Chat only | Send your question and any context you selected. Commands in a reply are never executed. |
| Use tools | Gemini requests an action. Review its target and details in ACC, run it, then review the result. |
| Gemini leads | Choose GPT, Claude or AGY. Approve the assignments proposed by Gemini to run the CLIs in this ACC conversation. A plain text draft gives you the option of requesting a read-only review by the selected models. |
| Debate | The selected models critique Gemini’s opening argument and give their reasons. Send their results back for a summary of agreements and differences. |
| Compare models | Each selected model gets the question without Gemini’s opening answer. Send their independent responses back for comparison. |

<p align="center">
  <img src="../images/en/dark/chat-gemini-lead.png" alt="Choose collaborators and edit context with Gemini as lead" width="580">
</p>

Collaboration uses each CLI’s allowance and ACC’s delegation limits. The web workflow supports a subset of the regular lead controls. If another model needs approval, close the dialog, review its card in the conversation and reopen **Gemini Web**. In the other direction, a direct writable CLI turn can use [ask_gemini_web](agent-tools.md#ask_gemini_web) at your request to ask the matching Gemini chat. When **Auto-approve questions from other devices and models** is on, it sends immediately; otherwise each question requires approval in Chrome.

### Running actions and sharing results

1. In this conversation’s working folder you can list a directory, read or create UTF-8 text files and replace exactly one matching passage. Files must be at most 512 KiB before and after an edit. A new file can contain up to 12,000 characters. Both the original passage and its replacement are limited to 8,000 characters each. Commands are limited to `git status`, `git diff --stat`, `git diff --check` and `node --check`. The conversation tools are `agentchat.turn_context` for the contents or search and `agentchat.read_conversation` for the current conversation. Arbitrary shells, file deletion, other conversations and unrestricted external MCP access are unavailable.
2. **Safe** asks before each action. Only reads are automatic in **Auto** and **Bypass**. Changes, commands and requests to other models require **Run this request**. **Read-only** blocks changes and commands. **Plan only** blocks local tools. Debate, comparison, Read-only and Plan only use read-only collaborators. Lead assignments use Auto when selected and Safe in the other writable modes.
3. Before clicking **Send result**, keep only what Gemini needs. You control sharing even for automatic reads. **Save only in ACC** saves the unedited result in ACC and finishes. Changes already made remain in place. A question can have up to six action rounds.

<p align="center">
  <img src="../images/en/dark/chat-gemini-proposal.png" alt="Review a file change in the working folder" width="580">
</p>

<p align="center">
  <img src="../images/en/dark/chat-gemini-result.png" alt="Edit a result to share or save only in ACC" width="580">
</p>

ACC saves the question and final text reply as a pair. It does not import pictures or files. Later models may see the pair as conversation context. **Continue with another model** places the quoted reply in an empty draft. Pick a model, review the draft and send it yourself.

<p align="center">
  <img src="../images/en/dark/chat-gemini-answer.png" alt="Gemini reply with the option to continue with another model" width="100%">
</p>

### Reconnecting, stopping and saving manually

- If you opted in, the next Chrome session can reconnect once in the background when both the registered ACC page and Gemini with the same Google account are open in the same signed-in profile. After confirming the same account and server, Chrome restores your auto-approval choice. Reconnection itself opens no site and sends no question. If the account or page cannot be verified, reconnect from that tab. Matches stay in this Chrome profile and do not sync to other devices.
- **Stop this request** affects only that request. **Disconnect account** ends the account connection across conversations. **Disconnect** in the extension also clears automatic reconnection and saved auto-approval. **Forget saved chat matches** turns both off and removes the matches for this profile, server and account. Your Google and ACC conversations stay in place. Closing the ACC question dialog alone keeps work running.
- Queue at most one request per conversation and six per account connection. Chrome handles one at a time. The link expires after 45 seconds without a heartbeat. Each send allows up to 32,000 characters including context and instructions. Replies can be up to 160,000 characters and shared results up to 12,000. Each exchange has five minutes, each review fifteen minutes and each round of model work thirty minutes.
- If a connection drops or Google changes the page, check the Gemini tab first. An earlier question may still be processing. ACC never resends automatically. Under **Copy and save a reply manually**, enter the question, paste the reply and select **Save in this conversation**. This works without the extension or remote control and sends nothing to Google.

<p align="center">
  <img src="../images/en/dark/chat-gemini-manual.png" alt="Save a question and reply without an extension connection" width="580">
</p>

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
| ◉ Connect a Chrome tab | Hidden by default. Remote control enables extension download, pairing and disconnection | Enable auto-connect in the signed-in ACC tab on that device. Turning off remote control ends remote codes and connections. |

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
