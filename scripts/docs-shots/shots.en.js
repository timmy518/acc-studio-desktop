'use strict';
// The English catalog's words (docs/images/en/catalog.md) for the shots of shots.js, by shot name:
//   '<name>': { title, desc, how }
// title / desc / how are what shots.js has in Korean, put into English. `how` may be left
// out when the shot was taken as the server drew it (the catalog then writes "Real", or "Intercepted: …" for a shot with intercept).
// A shot with no entry here, or a field left out, gets the Korean text in the English catalog and a warning when it is written.
// The words describe the English pictures: the window's text as the English window shows it (web/i18n/en.json, src/i18n/en.json)
// and the English demo world of world.js. Text that stays Korean in the English window is said to be Korean.
module.exports = {
  'desktop-updates': { title: 'Desktop · automatic web updates and app updates', desc: 'Check the applied web version and download the Windows installer.', how: 'Updates expanded in Desktop settings with sample releases' },
  'desktop-update-restart': { title: 'Desktop · pending restart', desc: 'Restart the updated server or run the downloaded installer.', how: 'Example of a staged server and a verified installer' },
  'desktop-update-rollback': { title: 'Desktop · update recovery', desc: 'The app shows that it returned to the previous version after a live update or startup failed.', how: 'Example of recovery in standalone mode' },
  'desktop-consent': { title: 'Desktop · notification request', desc: 'Review the server and what may appear in notifications.', how: 'Desktop permission prompt for a notification request' },
  'desktop-permissions': { title: 'Desktop · site permissions', desc: 'Reset notification, microphone or clipboard access individually for the current server.', how: 'Permissions for this server expanded in Desktop settings' },
  'desktop-retry': { title: 'Desktop · reopen a workspace', desc: 'Resolve the profile issue and reopen the workspace while keeping the server connected.', how: 'Desktop settings when the workspace window fails to open' },
  'desktop-recovery': { title: 'Desktop · recovery paused', desc: 'The dedicated server is still running but automatic recovery is unavailable.', how: 'Settings after the supervisor has stopped' },
  'desktop-account': { title: 'Desktop · CLI sessions', desc: 'Check who can see account sessions when you show them on a dedicated server.', how: 'The account session option on the dedicated server screen' },
  'desktop-setup': { title: 'Desktop · Windows installation', desc: 'Check which components will be installed for this account and where.', how: 'The native setup dialog on a PC that needs WebView2' },
  'desktop-setup-ready': { title: 'Desktop · installation complete', desc: 'Open the app directly after installation.', how: 'The completion screen of the native setup dialog' },
  'desktop-connect': { title: 'Desktop · existing local server', desc: 'Enter the existing server port and choose whether to reconnect on startup.', how: 'The English connection screen embedded in the app' },
  'desktop-start': { title: 'Desktop · standalone', desc: 'Start the bundled server. By default only this PC can connect.', how: 'First launch of the English connection screen' },
  'desktop-remote': { title: 'Desktop · remote server', desc: 'Enter the HTTPS address of a server running on another computer.', how: 'Remote server selected with an example address' },
  'desktop-remote-bar': { title: 'Desktop · remote sign-in address', desc: 'Check the server address in the toolbar before entering a password.', how: 'The toolbar before sign-in with an example address' },
  'desktop-remote-connected': { title: 'Desktop · remote connection details', desc: 'Review the signed-in server address and status or disconnect.', how: 'Desktop settings with a sample remote connection' },
  'desktop-connected': { title: 'Desktop · connection details', desc: 'Check the server address and version while connected to an existing server.', how: 'Embedded settings with a sample connection' },
  'desktop-bar': { title: 'Desktop · toolbar', desc: 'Back, Forward, Reload, connection status, Open in browser and Desktop settings.', how: 'Embedded toolbar with a sample connection' },
  // ---------------- chat window ----------------
  'chat-overview': {
    title: 'The whole chat window',
    desc: 'The conversation "Fix the cart total bug" chosen and the Usage panel open. Conversation list on the left, the conversation in the middle, the composer below it, the drawer panel on the right.'
  },
  'chat-update-pending': {
    title: 'Update banner · Apply live',
    desc: 'The window shows the running and installed versions on the server PC. Choose Apply live and confirm to validate the new files.'
  },
  'chat-update-window': {
    title: 'Update banner · Apply UI only',
    desc: 'If the server needs a restart, choose Apply UI only to load compatible window files first. Confirm and refresh the window. The server changes take effect when you restart it.'
  },
  'chat-update-restart': {
    title: 'Update banner · Restart server',
    desc: 'When files used by the running host have changed, the banner asks you to restart the server once work is done.'
  },
  'chat-update-retry': {
    title: 'Update banner · Validation failed',
    desc: 'If validation fails, the current code keeps running. The error appears below the button so you can try again after fixing the files.'
  },
  'chat-update-ready': {
    title: 'Update banner · Refresh',
    desc: 'Once the server is up to date, refresh the open window while keeping the current conversation and draft.'
  },
  'chat-limits': {
    title: 'Top bar · plan limits',
    desc: 'The limits badge showing each model\'s usage of its 5-hour and weekly windows. The demo values (Claude 42% and 18%, and so on) were put in beforehand.',
    how: 'Staged: the limit values were put into the demo\'s file (usage-limits.json) beforehand'
  },
  'chat-menu-tools': {
    title: 'The "Tools ▾" menu',
    desc: 'The top bar\'s "Tools ▾" opened: the links "Work history · changes per turn", "Multi-device cluster · NAS · projects" and "Automatic backup · secret vault", the Side pane, Usage, AI accounts, Schedules, Teams, Project, Codex approvals and Access panels, and the connection state at the bottom.'
  },
  'chat-menu-filter': {
    title: 'The "Filter" menu',
    desc: 'The top bar\'s "Filter" opened: "Visible items" (Claude, Codex and Antigravity answers, user input) and "Narrow the full view" by folder and computer.'
  },
  'chat-conv-list': {
    title: 'Conversation list',
    desc: 'The conversation list on the left: the "Pinned" group (⤒), the "Today" group, model tags, folder, time and record count, the "Cross-conversation" and "Made in this window" marks, roles. A conversation whose answer is being written has moving dots.'
  },
  'chat-conv-list-search': {
    title: 'Conversation list · finding and hidden conversations',
    desc: '"notes" typed into "Find a conversation" with "Hidden conversations" on. A hidden conversation shows with a "(hidden)" mark.'
  },
  'chat-conv-menu': {
    title: 'Conversation list · the ⋮ menu of a row',
    desc: 'The ✎, ⤒, ⊖ and ⋮ buttons that appear when the mouse is over a conversation row, and the menu ⋮ opens: "Work history of this conversation", "Changes per turn (diff)", "Rename", "Unpin" (this row is pinned; others show "Pin"), "Hide from list", and below a line at the bottom "Delete conversation".'
  },
  'chat-child-sessions': {
    title: 'Conversation list · helper sessions',
    desc: '"3 helper sessions" unfolded under the row of the conversation "README install guide". Each session Codex started by itself in this conversation gets a row, and a session started by a helper session (test-runner) is indented. The row whose work log is open (install-review) is marked like a chosen conversation.',
    how: 'Staged: the helper sessions\' Codex session files (rollouts) were written into the demo home folder just before the shot and removed after it'
  },
  'chat-child-log': {
    title: 'Helper session work log panel',
    desc: 'The panel on the right opened by clicking the helper session "install-review": "install-review · Work log" and "Close" at the top, the note "Helper session of README install guide", below it "Codex helper thread · gpt-6.2-sol" and the running token total of the thread ("Tokens · input … · cache read … · output …"), step rows like the work steps of an answer card (Work started, Delegated task, Agent message, Tool call, Run command with its exit code (a failure with ✕), Message between agents, Final answer, Work finished) with a time on each row, and "N work records" and "Refresh" at the bottom. It reads again every 5 seconds while open.',
    how: 'Staged: the helper sessions\' Codex session files (rollouts) were written into the demo home folder just before the shot and removed after it'
  },
  'chat-banner': {
    title: 'The chosen conversation\'s bar',
    desc: 'The bar above the conversation area when a conversation is chosen: model tags and name, folder, session count and first request, the Auto review choice, "Conversation ▾", "Show all".'
  },
  'chat-banner-menu': {
    title: '"Conversation ▾"',
    desc: 'The chosen conversation\'s "Conversation ▾" opened: Rename, Work history, Pin, Hide, Export (.md), Summarize, Snapshots, Review settings, Fork, Forward, Role, Project, "Open elsewhere" (terminal, app), and below a line at the bottom "Delete conversation".',
    how: 'Staged: for this conversation the menu is longer than its height limit (560 px) and scrolls inside, so the limit was lifted for the shot to show every item at once'
  },
  'chat-gemini-web': {
    title: 'Gemini Web · Chrome setup', desc: 'Register the ACC address in Chrome, connect one or all conversations, or download the extension ZIP.'
  },
  'chat-gemini-ready': {
    title: 'Gemini Web · send a question', desc: 'Check whether automatic approval is on for other devices and models, choose a task and select the context to share.'
  },
  'chat-gemini-lead': {
    title: 'Gemini Web · choose collaborators and context', desc: 'Choose Gemini as lead, select other models, and edit the conversation excerpt before sending.', how: 'Context preview with a sample conversation'
  },
  'chat-gemini-proposal': {
    title: 'Gemini Web · review a tool request', desc: 'Check the project folder, target file and proposed change. Approve just this action or decline it.'
  },
  'chat-gemini-result': {
    title: 'Gemini Web · edit the result to share', desc: 'Send only the parts Gemini needs or save the original result in ACC alone.'
  },
  'chat-gemini-mobile': {
    title: 'Gemini Web · send from a phone', desc: 'With auto-approval on, send from a signed-in phone without a second prompt in Chrome.'
  },
  'chat-gemini-manual': {
    title: 'Gemini Web · manual entry', desc: 'Copy a question and paste the reply from Gemini without connecting the extension.', how: 'Real composer with a sample question and reply'
  },
  'chat-gemini-answer': {
    title: 'Conversation history · Gemini Web reply', desc: 'A question and reply appear together with their source. Copy the reply or put it in a draft for another model.', how: 'Real card with a sample question and reply'
  },
  'chrome-gemini-choose': {
    title: 'Chrome extension · connect Gemini', desc: 'Choose automatic reconnection and approval separately before connecting the account, or link just one conversation.', how: 'Real extension window with sample conversations'
  },
  'chrome-gemini-account': {
    title: 'Chrome extension · all ACC conversations', desc: 'Change auto-approval while connected, clear saved chat matches or disconnect.', how: 'Real extension window with a sample server'
  },
  'chrome-gemini-review': {
    title: 'Chrome extension · review a Gemini question', desc: 'Review a question from another ACC sign-in and approve or decline it once.', how: 'Real extension window with a sample question'
  },
  'chat-composer': {
    title: 'Composer',
    desc: 'The composer. Two rows on top: the first holds the receiving model tabs (Claude, GPT (Codex), Antigravity, Gemini Web, Multiple models) with the permission choice and "Options ▾", the second the model and effort choices with the "↯ Ultracode" button (for Claude). Below them the conversation it sends to, the text box with ＋ attach, ⇢ to another conversation, ◉ voice input, the context usage (%) and Send, and at the bottom the folder row (⌂ working folder, Continue, session, New conversation, Instructions). ("Permission · folder ▾" appears only at phone width.)'
  },
  'chat-composer-options': {
    title: 'Composer · "Options ▾"',
    desc: '"Options ▾" opened: Snapshots, Lead mode and Debate mode. (Ultracode is not in this menu: it is the "↯ Ultracode" button on the second row.)'
  },
  'chat-lead-manual': { title: 'Lead mode · Manual', desc: 'Claude leads two instances of the same GPT model with different roles and reasoning efforts.' },
  'chat-lead-auto': { title: 'Lead mode · Automatic', desc: 'Let the lead choose models and efforts to suit the difficulty of each task.' },
  'chat-lead-unavailable': { title: 'Lead mode · unavailable choices', desc: 'If a saved model or reasoning effort disappears, choose a replacement for each highlighted option before applying.' },
  'chat-lead-mobile': { title: 'Lead mode on a phone', desc: 'Assign different roles and reasoning efforts to the same model on a phone.' },
  'chat-lead-composer': { title: 'Lead mode · before sending', desc: 'Check or change the lead and worker count, or turn off lead mode.' },
  'chat-lead-running': { title: 'Lead mode · automatic assignments', desc: 'Each assignment shows its model, effort, difficulty and selection reason. Both cards group the lead’s guidance with the first worker’s reply.' },
  'chat-send-earlier': { title: 'An exchange in the step list', desc: 'When the worker starts the next command, the guidance and reply move from the bottom of the card to just above that command.' },
  'chat-composer-multi': {
    title: 'Composer · multiple models',
    desc: '"Multiple models" pressed. The model tabs on the first row add or remove a receiving model (a chosen tab has a √); the second row has a "■ model · effort ▾" button per chosen model (■ in that model\'s colour), with "↯ Ultracode" after Claude\'s. The line about the conversation it sends to names the models too.'
  },
  'chat-composer-multi-menu': {
    title: 'Composer · the menu of a model button (multiple models)',
    desc: 'Claude, Codex and Antigravity under "Multiple models", with the menu of Codex\'s "■ model · effort ▾" button (GPT-6.3-Astra · persistent) open: the company (Codex) at its head and that model\'s "Model" and "Effort" choices. What is picked becomes the button\'s label.'
  },
  'chat-context-usage': {
    title: 'Composer · context usage',
    desc: 'The context usage button under the text box (the % of the chosen model\'s session) pressed and unfolded. For the conversation "Views on rounding", a row per company (Claude, Codex, Antigravity): name, model, a bar with the new-session tick, "n% used (used of window tokens)", when it was measured, and "estimate" on estimated values.',
    how: 'Staged: the context size of each turn is a demo value the fake CLI reported. Claude\'s window is the fake CLI\'s answer to `claude -p /context` (1M); Codex runs in exec mode in the demo and sends no notification, so its window comes from the table (an estimate); Antigravity\'s is always an estimate'
  },
  'chat-composer-attach': {
    title: 'Composer · attached files',
    desc: 'The picture and CSV are attached. The 32 MiB file archive.bin is halfway through uploading. Click × next to its progress to cancel that upload.'
  },
  'chat-new': {
    title: 'New conversation',
    desc: '"＋ New conversation" pressed: the conversation area shows the new-conversation help, and the folder row has the new conversation\'s project choice ("Project: Shop service · by folder ▾").'
  },
  'chat-new-project': {
    title: 'New conversation · choosing a project and the folder warning',
    desc: 'In a new conversation, another project (Admin tools) chosen with "… ▾" on the folder row. The folder is already used by conversations of another project (Shop service), so a warning "⚠ n conversations of other projects (…) also use this folder…" and "Create a new folder" appear below. (The open menu is not in the picture: the screen redraws right away.)',
    how: 'Staged: the project "Admin tools" to compare with was made just before the shot and removed after it'
  },
  'chat-mode-list': {
    title: 'Composer · the "Permission" choices',
    desc: 'The four choices of the composer\'s "Permission" box: Safe · asks first, Auto · no asking, Read-only, Plan only.',
    how: 'Staged: an unfolded select list does not appear in a screenshot, so the same select box was turned into a list (size=4)'
  },

  // ---------------- cards ----------------
  'chat-card-user': {
    title: 'Request card',
    desc: 'A request card sent by the user: sender → receiving model, time, copy (⧉) and the ⋯ menu.'
  },
  'chat-card-answer-menu': {
    title: 'Answer card and the ⋯ menu',
    desc: 'The Antigravity answer card (an answer with a table) of the conversation "Dependency check" and its ⋯ menu: Ask Claude to review, Ask Codex to review, Copy session ID, In terminal, Changed files, Revert, Fork here, To another conversation, Reuse the same request, Work history. ("Select this conversation" appears only in Show all.)'
  },
  'chat-steps-closed': {
    title: '"Steps" folded',
    desc: 'The "▶ Steps · n · time taken" line at the top of an answer card (folded) and the "Changed files" line below.'
  },
  'chat-steps-pages': {
    title: 'Steps beyond 500 in chat',
    desc: 'The last page of a 503-step reply. Pick a range or use the buttons to move through the steps.'
  },
  'chat-steps-subagent': {
    title: '"Steps" · a subagent',
    desc: 'The "Steps" of a Claude turn that used a subagent, unfolded, with the subagent\'s row opened. The head counts only the steps the turn took itself (Thinking 1 · Subagent 1). The subagent row (⑂ "Subagent · Find functions without tests") ends with the figures Claude Code reported (Done · time taken · 3 tool uses · tokens), and the steps the subagent took (a remark, a content search, two file reads, what it found) are indented below it inside a dashed line. The usage line under the answer adds "subagents etc. input … · output …".',
    how: 'Reproduced: the fake Claude prints the subagent events Claude Code 2.1.341 prints (task_started, task_progress, task_notification, the subagent\'s messages with parent_tool_use_id, the per-model usage of the result)'
  },
  'chat-child-log-claude': {
    title: 'Helper sessions · a Claude subagent\'s work log',
    desc: 'The panel on the right opened from the helper session list of "Fix the cart total bug" for the Claude subagent "Find functions without tests". Under the note "Helper session of Fix the cart total bug" it says who it is and what it used (Claude subagent · Explore · Haiku 5.5 · Done · time taken · 3 tool uses) and the tokens of all its calls (input · cache read · cache write · output · calls), then one row each, with the time, for the delegated task, a remark, the content search, the file reads and what it found.',
    how: 'Reproduced: the fake Claude leaves the subagent\'s record the way Claude Code does, in the demo home folder\'s .claude\\projects\\…\\subagents (removed after the shot)'
  },
  'chat-steps-open': {
    title: '"Steps" unfolded',
    desc: '"Steps" unfolded: thinking (✻), search (⌕), read (▤), command (❯, ✕ when it failed), remarks along the way (❝) and edits (✎), one line each in order. Clicking a line unfolds all of it.'
  },
  'chat-changed-files-diff': {
    title: 'A changed file opened in the side pane',
    desc: 'cart.js clicked under the answer card\'s "Changed files". A cart.js tab opens in the side pane on the right with the turn\'s change (removed and added lines). The tab\'s "Current file" shows the file as it is now, and "Open large in the work record ↗" opens the work history page.'
  },
  'chat-card-files-menu': {
    title: 'Answer card · the "Changed files" line and the ⋯ menu',
    desc: 'A Claude answer card that changed a file (the cart total fix): the "Changed files: cart.js" line under the card with "Work history ↗" at its end, and the ⋯ menu at the top right opened ("Work history" at the bottom).'
  },
  'chat-live-approval': {
    title: 'A running turn\'s steps and its approval card',
    desc: 'A Claude turn running with the permission "Safe" (make a coverage report) at the moment it wants to run a command. The same turn\'s approval card (Allow · Keep allowing this tool for this task · Decline), the request card, and the running card below it ("n s in progress" and one thinking line of the unfolded steps). The window was opened again while the approval was waiting, so the approval card is at the top (in a window left open it sits under the running card).',
    how: 'Staged: the other conversations\' running cards are hidden so only this turn\'s cards remain (as it looks with that conversation chosen)'
  },
  'chat-note-received': {
    title: 'An AI note from another conversation',
    desc: 'Claude left a note. When there is no running recipient, the conversation keeps one Send row for the next turn.'
  },
  'chat-user-choice': {
    title: 'Send messages, notices and questions during a turn',
    desc: 'Claude’s note appears under the running Codex turn. The notice and the question about the report format appear above the composer.'
  },
  'chat-user-choice-mobile': {
    title: 'Answer a question on a phone',
    desc: 'Tap a choice to reply or type an answer of your own.'
  },
  'chat-card-running': {
    title: 'Running card',
    desc: 'A Claude card whose answer is being written: "Claude · n s in progress", folder, Instructions, the "Stop" button, the unfolded "Working" step list and a remark along the way.'
  },
  'chat-queue-limit': {
    title: 'New conversation waiting for a slot',
    desc: 'Other conversations are using all Claude slots. The card shows the queue position, the automatic start message and the “Concurrency settings” button. The button beside the input reads “Waiting”.',
    how: 'Send a request in a new conversation while four simulated Claude jobs are running. After the shot, open “Concurrency settings” on the card, choose “Unlimited”, verify that the waiting request finishes and restore the limit.'
  },
  'chat-card-failed': {
    title: 'Failed card',
    desc: 'The request and the card of a Codex turn that failed. The card sits right under its request, in time order, with a red "✕ Failed" after "Codex", the failed command in the unfolded steps (✕ Run command … exit 1) and the ⚠ error text at the bottom. Its left edge is red.'
  },
  'chat-card-stopped': {
    title: 'Stopped card',
    desc: 'The request and the card of a Claude turn stopped with "Stop" while it worked: a grey "■ Stopped" after "Claude", the unfolded steps (a thought, a file read), the part of the answer received before it stopped, and the reason at the bottom. Its left edge is a faint grey, and after a reload it is drawn again in the same place under its request.',
    how: 'Real (a turn the fake CLI had partly answered, stopped with /api/stop)'
  },
  'chat-approval-command': {
    title: 'Command approval card',
    desc: 'The approval card that appears when a Claude turn with the permission "Safe" wants to run a command: ⚠ Approval request · Claude, tool Bash, the command to run, "Show full input", Allow · Keep allowing this tool for this task · Decline.'
  },
  'chat-approval-settings': {
    title: '"Change setting" approval card',
    desc: 'The approval card that appears when a model wants to change a window setting (here the new-session threshold, 200K → 400K tokens): tool "Change setting", the setting, its current → new value and when it takes effect.'
  },
  'chat-approval-merge': {
    title: '"Merge branch" approval card',
    desc: 'The approval card that appears when a model wants to merge a work branch (work_branch) into the project folder: tool "Merge branch", the branch to merge, the files that change, and whether test, security or config files are among them.',
    how: 'Staged: no real branch; a card with the same text was raised through the same approval path (/api/approval/ask)'
  },
  'chat-notes': {
    title: 'AI notes in the conversation',
    desc: 'Two consecutive AI notes from Codex share a collapsed Send row. Select it to read both notes.'
  },
  'chat-multi-answers': {
    title: 'Answers of several models side by side',
    desc: 'One request sent to three models at once. There is one request card (User → Claude · Codex · Antigravity), and the answers sit side by side as "3 answers to the same request". "☰ Stack vertically" switches the layout.'
  },
  'chat-delegation': {
    title: 'Delegation request and result',
    desc: 'Codex receives two requests. “AI assignment · Claude #1 → Codex” marks the review assigned by Claude. “User → Codex” marks the user’s follow-up question.'
  },
  'chat-send-folded': {
    title: 'Collapsed Send history',
    desc: 'One question and two instructions, each with a reply, fit on a single line.'
  },
  'chat-relay': {
    title: 'Replies grouped with instructions and questions',
    desc: 'Each indented reply connects to the instruction or question with the same number.'
  },
  'chat-send-mobile': {
    title: 'Send history on a phone',
    desc: 'Tap Send to read each instruction or question with its reply.'
  },
  'chat-review': {
    title: 'Automatic review turn',
    desc: 'The "Auto review → Claude" request card and Claude\'s review answer. This conversation has the chosen conversation\'s bar set to have Claude review, so a review turn follows every Codex answer. The request text is the default review prompt for the models, which stays Korean in the English window.'
  },

  // ---------------- drawer panels ----------------
  'chat-panel-settings': {
    title: '⚙ Settings panel',
    desc: '⚙ Settings includes Language, AI accounts, per-model defaults, when the window first opens (receiving model, permission, working folder), behaviour (titles, concurrent runs set to “Unlimited”, new-session threshold), forwarding and delegation between models (limits), commit credit (author, "Credit the model as co-author", commit owner), side pane (allow terminal input and driving the browser from other devices), this device ("Notify with a sound and a notification when a turn finishes"). Only "This device" is kept in this browser; the rest is kept on the server. (The window has one theme, so there is nothing to pick for it.)'
  },
  'chat-panel-accounts': {
    title: '⚙ Settings · AI accounts',
    desc: 'Check CLI sign-ins and limits and choose accounts for each chat. For Antigravity, select a saved name and sign in again with Google.'
  },
  'chat-panel-settings-lang': {
    title: '⚙ Settings · Language',
    desc: 'The "Language" row at the top of ⚙ Settings: Auto (the language of the computer the server runs on), 한국어, English. It is kept on the server and applies to every device; only the screens and the server\'s messages change, not what is sent to the models or the conversations.'
  },
  'chat-panel-settings-side-pane': {
    title: '⚙ Settings · Side pane',
    desc: 'The "Side pane" group of ⚙ Settings: "Allow terminal input from other devices" and "Allow driving the browser from other devices" (both off by default), each with its explanation. Turning one on asks once, and only a window opened on this PC can change them. The terminal row is missing when this PC has no way to start a terminal (node-pty or the Codex CLI), the browser row when it has neither Chrome nor Chromium.'
  },
  'chat-panel-settings-commit': {
    title: '⚙ Settings · Commit credit',
    desc: 'The "Commit credit" group of ⚙ Settings: Author ("You (the model as co-author)" / the model, with you as committer and co-author), "Credit the model as co-author", Commit owner (empty = the repository\'s git settings), each with its explanation.'
  },
  'chat-panel-usage': {
    title: 'Usage panel',
    desc: 'The panel opens with subscription limits, a comparison of today, the past seven days and all time, and estimated API costs for the past week. Below that, a custom seven-day range in Korea time shows token counts and estimates by day and model.'
  },
  'chat-usage-models': {
    title: 'Usage · API estimates by model',
    desc: 'Each Orchestrator estimate uses the selected planner rate. Opus 5.6 shows the main conversation and subagent usage on separate rows.'
  },
  'chat-panel-schedule': {
    title: 'Schedules panel',
    desc: 'Schedules · daily digest: schedules that run an instruction at a set time (demo: weekdays 09:00, "Morning test check") and the once-a-day digest.'
  },
  'chat-panel-team': {
    title: 'Teams panel',
    desc: 'Teams: a team splits one task among several conversations that have roles (demo: "Build and review", sequential).'
  },
  'chat-panel-projects': {
    title: 'Projects panel',
    desc: 'Projects opened with the conversation "Fix the cart total bug" chosen: the project of the "Selected conversation" (Not set · by folder: Shop service, "Set"), the project list (demo: "Shop service" with the main folder W:\\shop-cart and the docs folder W:\\shop-docs, "Rename", "Parent", "Add folder", "Delete", "Remove"), and "New project".'
  },
  'chat-panel-projects-all': {
    title: 'Projects panel · no conversation chosen',
    desc: 'Projects opened with no conversation chosen: the help text, the list "Projects (n)" (demo: "Shop service" with its id and conversation count, "Rename", "Parent", "Add folder", "Delete", and the folder rows "⌂ path · role" (a version-tracked folder adds "· version tracked") with "Remove"), and "New project" at the bottom.'
  },
  'chat-panel-projects-clash': {
    title: 'Projects panel · memory folder warning',
    desc: 'The "⚠ Claude memory folders overlap: …" warning at the top of the panel when the folders W:\\shop admin and W:\\shop-admin of two different projects (Order management, Payment management) end up with the same Claude memory folder name, W--shop-admin (Claude Code turns every character other than a Latin letter or a digit into "-").',
    how: 'Staged: two projects whose folder names differ only in a space and a hyphen were made just before the shot and removed after it'
  },
  'chat-panel-codex': {
    title: 'Codex approvals panel',
    desc: 'Codex approvals: "When Codex asks for approval" (Show a card in this window) with its explanation, and the "Always allowed" list (demo: one item, "Computer Use · Google Chrome") with "Revoke".',
    how: 'Staged: the one "always allow" item was put into the demo\'s settings file (webchat-sessions.json) beforehand'
  },
  'chat-panel-access': {
    title: 'Access panel',
    desc: 'Access from other devices (plain password mode, server started in proxy mode): the password another device enters (a demo value) with "Copy", the number of signed-in devices, where the password file is (access\\password.txt in the program folder; W:\\acc-studio\\access\\password.txt in the demo), a note on the outside proxy mode, "Make a new password (signs out every device)", "Apply live", "Apply UI only" and "Restart server". (Started with --lan, it also shows a line of local network addresses.)',
    how: 'Real (the password is a demo value; the password folder is W:\\acc-studio\\access on the demo drive)'
  },
  'chat-panel-instructions': {
    title: 'Fixed instructions panel',
    desc: 'Fixed instructions: the global instructions put before every request ("Apply to every folder"), this folder\'s instructions ("This folder only"), and the models they apply to.'
  },
  'chat-panel-snapshots': {
    title: 'Snapshots panel',
    desc: 'Snapshots: the states saved in this folder before turns started ("Before turn · id"), and "Revert" for each.'
  },
  'chat-panel-review': {
    title: 'Auto review settings panel',
    desc: '"Auto review settings": this conversation\'s review permission, the reviewer model for each model that is reviewed, and the review prompt. The prompt box shows the default prompt as its placeholder, which is Korean in both languages.'
  },
  'chat-panel-relay': {
    title: 'Forward to another conversation panel',
    desc: 'Forward to another conversation: the panel that sends the typed instruction (and the chosen answers) to another conversation as a new turn.'
  },
  'chat-panel-role': {
    title: 'Role',
    desc: '"Role": this conversation\'s role name and role instructions (used by teams).'
  },
  'chat-debate': {
    title: 'The debate mode bar',
    desc: 'The composer with "Options ▾ → Debate mode" on: who speaks first, the opponent, back-and-forth count, the mode (rebut and verify / cooperate and fill in), the tool (talk only / read allowed / work allowed), and "Start debate".'
  },
  'chat-dialog-confirm': {
    title: 'Confirmation dialog',
    desc: 'The dialog that asks once more before something that is a bother to undo, such as registering or assigning (here assigning a conversation to a project): "Cancel" and "Continue".'
  },
  'chat-dialog-text': {
    title: 'Text input dialog',
    desc: 'A dialog that takes text, such as rename: the text box, "Cancel" and "OK" (Enter also confirms).'
  },
  'chat-dialog-delete': {
    title: 'Delete conversation dialog',
    desc: 'The dialog "Delete conversation" in "Conversation ▾" (or a row\'s ⋮) opens: "Delete the conversation “Fix the cart total bug”?", what goes (what this window keeps of the conversation: requests, answers, work steps, turn records, attached files; it cannot be undone) and what stays (the session files each CLI keeps, the projects\' file version history), "Cancel" and a red "Delete".'
  },

  // ---------------- side pane ----------------
  'side-pane-file': {
    title: 'Side pane · a file',
    desc: 'src/cart.js opened in the side pane from the conversation "Fix the cart total bug". At the head "Side pane", "Files ▾", ⤢ wide view and "Close"; the tab row (❐ cart.js), the file path, "Wrap", "Copy", "Copy path" and ⟳ reload; the text with line numbers (comments, strings, numbers and keywords in colour). It holds the two lines these turns fixed (the total that multiplies by quantity, the 0-won floor).'
  },
  'side-pane-preview': {
    title: 'Side pane · Markdown preview',
    desc: 'The project\'s design note docs/rounding.md opened. A Markdown file opens in "Preview", with its headings, list, table and code block drawn; "Raw" shows the text with line numbers. A file link in the preview (src/cart.js) opens that file in a new tab.'
  },
  'side-pane-diff': {
    title: 'Side pane · the turn\'s change',
    desc: 'The tab opened by clicking cart.js under "Changed files" of the answer card of the turn that added the coupon tests: "Change" (the lines the turn changed: removed and added lines, line numbers) and "Current file" to switch between, and "Open large in the work record ↗" at the bottom.'
  },
  'side-pane-terminal': {
    title: 'Side pane · terminal',
    desc: 'A terminal tab opened with "Files ▾ → New tab → New terminal" (conversation "Fix the cart total bug"). The tab is named after the shell (powershell); at its head "● Running" and the working folder (W:\\shop-cart), "Copy" and "■ End". The screen is a shell opened in the conversation\'s working folder, where the user typed git status -s and npm test (four changed files, 5 tests passed).',
    how: 'Staged: a scripted terminal (demo-pty.js) that prints set output stands in for the shell; what is typed goes through the server\'s terminal input path (/api/term/input)'
  },
  'side-pane-terminal-ask': {
    title: 'Side pane · a terminal waiting for input',
    desc: 'git push, run by Claude with the window\'s terminal tool, asks for a user name. When the model handed the typing to the user (ask_user), the side pane opened by itself and brought that tab to the front. At its head "● Running · Command run by a model"; below, "Input needed" with the model\'s message, "Click the terminal below and type. When you are done, press Input done." and the "Input done" button. The screen shows git\'s Username prompt.',
    how: 'Staged: a Bypass turn of the fake Claude calls the terminal tool (run and ask_user of /api/agent/terminal) through the real path; the terminal is a scripted one (demo-pty.js) that prints set output'
  },
  'side-pane-waiting': {
    title: 'Side pane · another conversation waiting for input',
    desc: 'While the conversation "README install guide" is on screen, git push, run by Claude with the window\'s terminal tool in another conversation, "Fix the cart total bug", waits for the user to type. The side pane belongs to the conversation on screen, so it stays as it is; instead the row of that conversation in the list on the left got "❯ Input needed" (with the moving dot too, since the turn is still running). Clicking the row switches to that conversation, opens the side pane and brings the waiting terminal tab to the front.',
    how: 'Staged: a Bypass turn of the fake Claude calls the terminal tool (run and ask_user of /api/agent/terminal) through the real path; the terminal is a scripted one (demo-pty.js) that prints set output'
  },
  'side-pane-terminal-output': {
    title: 'Side pane · Codex command output',
    desc: 'The "Output: …" tab with the output of npm test that Codex is running in the conversation "README install guide". At its head "● Running · Command run by Codex · read only"; the screen shows the output so far (one test name per line) and takes no input. It opens from the ▤ button on that command\'s row in the turn\'s steps.',
    how: 'Staged: taken while a fake Codex run through app-server (codexRunner appserver) sends the command\'s output in pieces'
  },
  'chrome-account': {
    title: 'Chrome extension · auto-connect', desc: 'Check the signed-in ACC address and enable auto-connect for this Chrome profile.', how: 'Real extension window with a sample address'
  },
  'chrome-choose': {
    title: 'Chrome extension · conversation picker', desc: 'When several conversations are open at one ACC address, pick one to share with.', how: 'Real extension window with sample conversations'
  },
  'chrome-connect': {
    title: 'Chrome extension · pairing', desc: 'The selected site and the pairing code field.', how: 'Real extension window with a sample site'
  },
  'chrome-review': {
    title: 'Chrome extension · review', desc: 'In Safe, deny or allow once, for this turn, for this site or for all connected sites.', how: 'Real extension window with a simulated request'
  },
  'chrome-permissions': {
    title: 'Chrome extension · saved permissions', desc: 'Revoke access for the connected site or clear saved permissions.', how: 'Real extension window with a sample site'
  },
  'side-pane-chrome-menu': {
    title: 'Side pane · new tab menu',
    desc: 'Under New tab in the Files menu, open a new browser tab or connect a signed-in Chrome tab.'
  },
  'side-pane-chrome-linked': {
    title: 'Side pane · connected through ACC',
    desc: 'Check the site shared with this conversation and disconnect it.',
    how: 'Simulated connection to an example site with remote control enabled'
  },
  'side-pane-chrome-ready': {
    title: 'Side pane · Chrome ready to auto-connect',
    desc: 'ACC has a signed-in session and a registered extension. The user can now choose a tab to share.',
    how: 'Simulated readiness with remote control enabled and no tab shared'
  },
  'side-pane-chrome': {
    title: 'Side pane · connect a Chrome tab',
    desc: 'Download the extension, connect through your ACC login or request a one-time code for the server PC.',
    how: 'Real pairing screen before generating a code'
  },
  'side-pane-browser': {
    title: 'Side pane · browser',
    desc: 'A browser tab ("Files ▾ → New tab → New browser tab") with the demo project\'s dev server preview open (http://localhost:5173/, a cart page). The tab is named after the page title; on top ←, → and ⟳ and the address bar, below the page as the server\'s Chrome on this PC draws it. Click, scroll and type on that picture.',
    how: 'Real (drawn by Chrome on this PC; the page is a demo page the screenshot tool serves on this PC)'
  },
  'side-pane-mobile': {
    title: 'Side pane · phone width',
    desc: 'The side pane with src/cart.js at phone width (375 px). It covers the whole screen, and "Close" goes back to the conversation. Long lines scroll sideways or fold with "Wrap".'
  },

  // ---------------- phone · login ----------------
  'chat-mobile': {
    title: 'Chat window at phone width',
    desc: '375 px wide. The conversation list opens and closes with ☰. The composer shows the model tab row and the model row (model, effort and ↯ Ultracode, narrowed to "↯"); permission, options and the folder row are folded behind "Permission · folder ▾".'
  },
  'chat-mobile-config': {
    title: 'Phone width · "Permission · folder ▾"',
    desc: '"Permission · folder ▾" pressed at phone width: the permission and "Options ▾" row and the folder row unfolded.'
  },
  'chat-mobile-list': {
    title: 'Phone width · conversation list',
    desc: 'The conversation list opened with ☰ at phone width.'
  },
  'chat-mobile-panel': {
    title: 'Phone width · panel',
    desc: 'The ⚙ Settings panel opened at phone width. The panel covers the whole screen.'
  },
  login: {
    title: 'Login page',
    desc: 'The password page a device other than this PC sees the first time (plain password mode, in the window\'s theme): the "Password" box, the line below it that names the password file, and "Sign in". With the default layout the line reads "Password: the first line of access\\password.txt in the program folder"; when the password folder (LIVE_VIEW_TOKEN_DIR) is outside the program folder, as in the demo, only its last folders are shown ("Password: the first line of …\\acc-studio\\access\\password.txt on the server PC"). The page is seen before signing in, so it never shows the whole path.',
    how: 'Real (opened with an X-Forwarded-For header so the request looks as if it came from another device; the password folder is W:\\acc-studio\\access on the demo drive)'
  },
  'login-hash': {
    title: 'Login page · hashed method',
    desc: 'The login page of a server started with the hashed password method (login-auth.json): the "Access password" box, "Sign in", and below them "Forgot the password? Reset it with a recovery code".',
    how: 'Real (the demo password was stored as a hash and the server restarted, then opened with an X-Forwarded-For header)'
  },
  'chat-panel-access-hash': {
    title: 'Access panel · hashed method',
    desc: 'The "Access security · password / recovery code" panel of the hashed password method: the authentication method, the number of signed-in devices, whether an emergency recovery code is registered, "Sign out all other devices", "Apply live" and "Apply UI only" (on this PC only), the "Change password" boxes and the boxes to issue a new recovery code.',
    how: 'Real (the demo password was stored as a hash and the server restarted)'
  },

  // ---------------- work history (/versions) ----------------
  'versions-overview': {
    title: 'Work history · combined record per conversation',
    desc: 'The default view of the work history page (combined record per conversation) with "Fix the cart total bug" chosen.'
  },
  'versions-turn-card': {
    title: 'Work history · turn card',
    desc: 'One turn card: model, result (Succeeded), the project changed and its file count (shop-cart · 1), time, the request, "View response" unfolded, "Changes diff", and "n steps".'
  },
  'versions-steps': {
    title: 'Work history · the steps',
    desc: '"n steps" unfolded. For each tool call a terminal-like box shows the input passed in (top) and the result returned (bottom). A failed command has a red border and "Failed", an edit shows the removed lines (-) and the added lines (+), and thinking and interim messages appear as text.'
  },
  'versions-diff': {
    title: 'Work history · code before and after',
    desc: 'A turn card\'s "Changes diff" unfolded: "Open version details", "Branch before start" and "Branch after finish" at the top, the changed files and the before/after comparison of each file below (added lines green, removed lines red).'
  },
  'versions-fork-done': {
    title: 'Work history · the result of a branch',
    desc: 'After pressing "Branch before start" in "Changes diff": the files as they were before that turn started are restored into a new folder, and "Restore complete · (folder)" with the "Open conversation in the restored folder" link appears.'
  },
  'versions-feed': {
    title: 'Work history · the turn filter row and turn cards',
    desc: 'The top of the right-hand body with the conversation "Fix the cart total bug" open: the conversation name and "Open window", the turn filter row ("All turns", "Only turns with code changes", project buttons), and three turn cards below (newest on top). The bottom card has "Changes diff" and "n steps" folded.'
  },
  'versions-conv-rows': {
    title: 'Work history · conversation rows up close',
    desc: 'Part of the conversation list on the left. "CSV export draft" changed the registered project shop-cart, so its project tag has a solid border; "Write the changelog" changed a folder that is not registered (W:\\shop-docs), so its tag has a dashed border (tracked automatically). Each row has the conversation name, model tags, "n turns with changes" and the last time.'
  },
  'versions-steps-pages': {
    title: 'Work history · steps 501–503',
    desc: 'The last three commands of a 503-step turn with their inputs and results. Selecting another range loads that page.'
  },
  'versions-steps-long': {
    title: 'Work history · a command with long output',
    desc: 'A command in the steps whose output is longer than 3,000 characters (git log, 120 lines). Only the start and the end of the output show under the input box, with "Long, so only the start and end are shown · n result lines" and "Show all" at the bottom.'
  },
  'versions-conv-list': {
    title: 'Work history · conversation list and filters',
    desc: 'The conversation list on the left with "Only conversations with code changes" on. Each conversation has model tags, "n turns with changes", project and last time.'
  },
  'versions-timeline': {
    title: 'Work history · timeline per project',
    desc: 'The "Timeline per project" view with the turn "The cart total doesn\'t seem to account for quantity…" chosen. On the left the turns that changed files; on the right that turn\'s working folder row, the request, the result ("Run history (21)"), the code changes (one line of cart.js), and the start of "Work version" below.'
  },
  'versions-code-diff': {
    title: 'Work history · the "Code changes" card (unified view)',
    desc: 'The "Code changes" card of a timeline detail (the coupon test turn): "Compare" at the top (this run start → end), the changed files (Edit or Add, +n −n, tags of the models that reported the edit), the unified view of the chosen file (before and after line numbers, removed lines red, added lines green, changed words highlighted), and the "Unified view", "Side by side" and "Raw" buttons.'
  },
  'versions-code-split': {
    title: 'Work history · side by side',
    desc: 'The same file switched to "Side by side": before the change on the left, after it on the right.'
  },
  'versions-code-source': {
    title: 'Work history · raw',
    desc: 'The same file switched to "Raw": the whole file in two columns, "Start of this run" and "End of this run", each with its size and line ending style.'
  },
  'versions-correction': {
    title: 'Work history · corrected version link',
    desc: 'An old link to a detached version shows a correction and the folder path above the original record.'
  },
  'versions-reviewed': {
    title: 'Work history · restored changes',
    desc: 'A version with a restored change list shows the Git commit IDs used to verify the files.'
  },
  'versions-register': {
    title: 'Work history · a version of an unregistered folder',
    desc: 'The strip at the top of the version detail of a turn that changed files in a folder that is not registered (W:\\shop-docs): folder name and path, "Combined record of this conversation", "＋ Register this folder as a project (local only)". (The confirmation it asks is the browser\'s own dialog and is not in the picture.)'
  },
  'versions-version-fork': {
    title: 'Work history · after branching from "Work version"',
    desc: 'After pressing "Branch from files: After finish" on the "Work version" card: "Restore complete · (restored folder)" and the "Open conversation in the restored folder" link appear under the buttons.'
  },
  'chat-fork-folder': {
    title: 'The chat window opened in the restored folder',
    desc: 'The chat window right after "Open conversation in the restored folder": a new conversation with none chosen, the restored folder in the working folder box, and "Continue" off.'
  },
  'versions-history': {
    title: 'Work history · "Run history"',
    desc: 'The "Run history" of a timeline detail (the cart total fix turn) unfolded: work started, run notes (pre-turn snapshot, model), run environment, session linked, tool steps (run/done/fail) with their input, and tool results (search results, the contents of a file read, the output of the failing tests), in time order.'
  },
  'versions-version-card': {
    title: 'Work history · "Work version" and branching',
    desc: 'The "Work version" card at the bottom of a timeline detail: the "Branch from files: Before start" and "Branch from files: After finish" buttons, materials used, context forwarded to the model, agent setup, workflow definition, edit setup version and apply to a new branch, project and version IDs, follow-up runs and restore folders.'
  },
  'versions-context': {
    title: 'Work history · "Context forwarded to the model"',
    desc: '"Context forwarded to the model" unfolded: the full prompt actually sent in that turn (fixed instructions, earlier conversation context, the request) and attachments. The window\'s own instructions for the models at the start of the prompt are Korean in both languages.'
  },
  'versions-config': {
    title: 'Work history · "Agent setup"',
    desc: '"Agent setup" unfolded: the settings when the turn started, such as model, effort and permission, and the model the runner reported. Recorded values such as "CLI 기본" and "기본" (default) stay Korean.'
  },

  // ---------------- backup · cluster ----------------
  'backup-overview': {
    title: 'Automatic backup page',
    desc: 'The Automatic backup · secret vault page (after the demo server made a few backups).'
  },
  'backup-settings': {
    title: 'Automatic backup · Change settings',
    desc: '"Change settings" unfolded: This PC (back up to a folder on this PC, the folder), Extra location (a NAS or external disk folder, NAS login account and password), Retention rules (number of recent points, days to keep one per day, full backup interval and number of full backups), Encryption (encrypt backup files, password), "Save settings" and "Turn off auto backup".'
  },
  'backup-run-done': {
    title: 'Automatic backup · after "Back up and verify now"',
    desc: 'The status box after pressing "Back up and verify now": "Backup and restore check finished." at the top and the result per location, and the usual status below (where it is kept, number of restore points, retention rules, recent work).'
  },
  'backup-remote': {
    title: 'Automatic backup · a window opened on another device',
    desc: '/backup opened on another device (a signed-in phone and so on) with a button pressed. The message "This setting can only be viewed and changed in a window opened on this PC (http://localhost:<server port>). …" appears and the status is empty. The port in the address is the one the server really uses (47881, the demo server\'s, in the picture).',
    how: 'Real (an X-Forwarded-For header makes it look like another device; signed in with the demo password, signed out after the shot)'
  },
  'cluster-overview': {
    title: 'Multi-device cluster page',
    desc: 'The Multi-device cluster · NAS · projects page. In the demo, one worker device and the Tailscale peers were filled in by interception.',
    how: 'Intercepted: /api/cluster/status (coordinator, engines, Tailscale, workers), /api/work-versions/github-list (GitHub account)'
  },
  'cluster-projects': {
    title: 'Multi-device cluster · project registration',
    desc: 'The "Register real projects" area: folder, name, project_id, data folder and GitHub repository inputs, "Register or update project", and the registered list below (demo: shop-cart). Each project has "GitHub auto-push: off" with "Turn on", "Push to public repositories too: blocked (private repositories only)" with "Allow", and "Unregister".',
    how: 'Intercepted: /api/cluster/status, /api/work-versions/github-list (the project list is real)'
  },
  'cluster-project-autopush': {
    title: 'Multi-device cluster · a project\'s auto-push',
    desc: 'A project row of the registered list (shop-cart): "GitHub auto-push: on" with "Turn off", "Push to public repositories too: allowed" with "Block", the forbidden words box and "Save forbidden words" (shown only while public pushes are allowed), "Last auto-push: pushed · time", and "Unregister". (The confirmation that "Turn on" and "Allow" ask is the browser\'s own dialog and is not in the picture.)',
    how: 'Intercepted: /api/work-versions/projects (auto-push on, public pushes allowed, forbidden words), /api/work-versions/autopush/status (the last push), /api/cluster/status, /api/work-versions/github-list. The demo server never pushes'
  },
  'cluster-project-autopush-blocked': {
    title: 'Multi-device cluster · an auto-push stopped by the public push check',
    desc: 'The same project row when the last auto-push was stopped by the public push check: "Last auto-push: failed · time · Push blocked: what would go to the public repository looks like personal information — …", followed by up to five findings (kind "value" @ file (commit)). Here, two forbidden words.',
    how: 'Intercepted: /api/work-versions/autopush/status (a push stopped by the public push check, in the words the server writes), /api/work-versions/projects, /api/cluster/status, /api/work-versions/github-list. The demo server never pushes'
  }
};
