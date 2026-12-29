# Changelog

**English** | [한국어](CHANGELOG.ko.md)

The server version is in `package.json` and the Windows app version is in `desktop/release.json`. The newest changes appear first.

## Desktop 0.6.2 / Bundled server 1.10.0 — 2026-12-29

- New installs include server 1.10.0. Compatible updates reach new requests and newly started turns while running turns, approvals and event streams stay active. Servers running from source also support [Apply UI only](docs/en/operations.md#apply-live).
- When the [standalone server](docs/en/desktop.md) rolls back a faulty live update, the next launch uses the last successfully booted version. A delayed rollback leaves newer installations intact. Automatic checks skip the failed release.

## Desktop 0.6.1 / Bundled server 1.9.18 — 2026-12-29

- New [Send messages](docs/en/screens.md) appear below the card. When the next step starts, each question and its reply move into the step list together. Expand a long reply to read it in full.
- Select an option or enter your own answer on the chat card. [Requests relayed to the lead](docs/en/agent-tools.md#send_to_conversation) show the original text and the model that passed it on.
- [Usage](docs/en/features.md) now avoids counting Claude session totals and subagent costs twice. It shows Opus 5.6 subagent costs separately and estimates Gemini Orchestrator costs at the planning model’s rates.
- [History searches](docs/en/operations.md) and file snapshots run separately. ACC adjusts background work to the available CPU and memory.

## Desktop 0.6.0 / Bundled server 1.9.18 — 2026-12-27

- The [standalone server](docs/en/desktop.md#web-and-windows-app-updates) checks and applies stable web releases automatically. Desktop settings shows the version and when it takes effect.
- Server files are stored separately from the installation. If a new server cannot start, the previous version is restored.
- The Windows app checks for separate stable releases and verifies the SHA-256 digest of the selected installer or ZIP.

## Desktop 0.5.6 / ACC Studio 1.9.18 — 2026-12-26

- Aligned the bundled desktop server with the direct PC edition **ACC Studio 1.9.18** and **ACC Studio for Chrome 1.5.2**, and updated the [desktop window](docs/en/desktop.md#notifications-microphone-and-clipboard-permissions) to deny unlisted WebView2 permission requests by default.
- Tightened [permission checks](docs/en/permissions.md) without changing the layout or workflow. Claude edits outside the working folder or in protected paths require approval in Safe and Auto. Auto also requires approval for branch merges that change protected files.
- Extended [security checks](docs/en/security.md) across model environments, work records, browser navigation, Gemini Web, clusters and backups. Revoking a session also closes its event and browser screen streams.
- Added regression coverage in `tests/sandbox-hardening-test.js` for edit paths, turn access, secret handling and backup restoration.

## 1.9.15 — 2026-12-25

- Chrome extension 1.5.0 opens a [toolbar popup](docs/en/side-pane.md#connect-a-chrome-tab) in Chrome 116 or later. Shared tabs and Gemini Web stay connected when you close it.
- **ON** on the icon indicates an active link. A number shows how many requests need review. Click the icon to review them. Optional reconnection restores the same account without opening a window.

## 1.9.14 — 2026-12-25

- [Gemini Web](docs/en/side-pane.md#gemini-web) account connections now offer **Auto-approve questions from other devices** in Chrome extension 1.4.1. It starts off. Turn it on to send questions and results you explicitly share from any HTTPS sign-in to the same ACC server without a second prompt.
- Change the setting in Chrome while connected. Enabling it leaves pending questions, model requests, individual tab links and tool permissions unchanged.

## 1.9.13 — 2026-12-25

- [Gemini Web](docs/en/side-pane.md#gemini-web) now connects one account across conversations with Chrome extension 1.4.0. Resume each chat, opt into reconnection, preview recent context, review tool requests and share results. Gemini can lead assignments, debate or compare answers.
- Direct CLI turns can use [ask_gemini_web](docs/en/agent-tools.md#ask_gemini_web) to consult the matching Gemini chat. Each question requires approval in Chrome.

## 1.9.12 — 2026-12-24

- Added [Gemini Web](docs/en/side-pane.md#gemini-web) to the PC composer. Chrome extension 1.3.0 sends each question to the Gemini tab you select and saves the new reply in the same conversation. Review requests from another ACC sign-in individually in Chrome, or save a pasted reply manually.

## 1.9.11 — 2026-12-24

- Fixed approval prompts for Antigravity workers assigned Safe or Auto by an Antigravity lead running in Bypass. Read-only assignments stay read-only.

## 1.9.10 — 2026-12-24

- Download extension 1.2.0 from [Connect a Chrome tab](docs/en/side-pane.md#connect-a-chrome-tab). Enable auto-connect in a signed-in ACC window to connect a tab from that device without a code. Choose a conversation if several are open.
- Safe can approve one request, a turn, a site or all connected sites. Auto and Bypass run immediately. Read only and Plan are limited to reading.

## 1.9.9 — 2026-12-23

- In [AI accounts](docs/en/settings.md#ai-accounts) on the PC server, choose default and per-chat Claude and Codex accounts. Antigravity checks the Google login when you switch to a saved name.

## Desktop 0.3.8 / ACC Studio 1.9.8 — 2026-12-22

- When you choose Bypass for Antigravity (Gemini), Codex workers and delegates assigned Safe or Auto run without approval prompts. Read-only tasks stay read-only.

## Desktop 0.3.7 / ACC Studio 1.9.7 — 2026-12-16

- Usage now opens at the top with subscription limits, the comparison for today, the last seven days and all time, and the past week’s API estimates. Select **Date range ↓** to jump to the date controls and totals below.

## Desktop 0.3.6 / ACC Studio 1.9.6 — 2026-12-16

- Removed the 25 MB per-file limit and the ten-file limit per request. Delegated tasks also keep the full file list.
- Uploads travel in 1 MiB pieces. Check progress or cancel an individual file in the composer. In windows already open, click **⟳ Refresh** after updating the server.

## Desktop 0.3.5 / ACC Studio 1.9.5 — 2026-12-15

[Usage by model](docs/en/features.md#102-usage-panel) has no expiry date. The server saves the totals it observes for each Codex helper thread so they remain available after the CLI removes its records. Repeated readings count once. Only increases add to later dates and models.

## Desktop 0.3.4 / ACC Studio 1.9.4 — 2026-12-15

If your session is active when you reach the [sign-in page](docs/en/security.md) during reconnection, the server now returns you to the chat. This fixes a `404 not found` response. If your session has expired, you still need to sign in.

Fixed a sign-in prompt that could stay in the toolbar after the app restored the remote conversation and draft.

## Desktop 0.3.3 / ACC Studio 1.9.3 — 2026-12-15

Choose a start and end date in [Usage](docs/en/features.md#102-usage-panel). View total, input and output tokens, daily and per-model usage and estimated API costs for those dates in Korea time. The **Subagents by day** table uses the same dates. The comparison still includes the seven-day estimate.

The desktop app now recognizes local server versions with build metadata such as `+local.2`. This fixes an incorrect “Reconnecting…” status while the server is reachable.

## Desktop 0.3.2 / ACC Studio 1.9.2 — 2026-12-15

The [update banner](docs/en/screens.md) shows when to apply files, restart the server or refresh a window. Open windows detect server-only changes too. After starting the server on 1.9.2, you can apply new API rates live and recalculate past usage while work continues.

## Desktop 0.3.1 / ACC Studio 1.9.1 — 2026-12-15

The [Usage panel](docs/en/operations.md#cost-estimates-in-the-usage-tab) includes historical GPT-6.3 Astra turns and helper threads in API cost estimates. When request sizes are available, only long requests receive long-context rates. The window also counts Codex cache writes just once in displayed input totals.

## Desktop 0.3.0 / ACC Studio 1.9.0 — 2026-12-15

Browser tabs use Chrome first and no longer launch Edge automatically. [ACC Studio for Chrome](docs/en/side-pane.md#connect-a-chrome-tab) pairs one signed-in tab with a conversation. Review each read, click or text entry in the extension window.

## Separate desktop repository — 2026-12-15

Windows development and builds moved to `main` in [acc-studio-desktop](https://github.com/timmy518/acc-studio-desktop), preserving the history of `desktop-version`. If you already have 0.2.0 installed, you can keep using it. [Get the installer](docs/en/desktop.md)

## Desktop 0.2.0 — 2026-12-15

Choose Standalone, Existing local server or Remote server at startup. Sign in to another computer over HTTPS to continue a conversation and run tasks there. Each remote server address has its own sign-in, drafts, last conversation and permissions. Upgrades keep your saved connection. [Three ways to connect](docs/en/desktop.md)

## Desktop 0.1.11 — 2026-12-15

Fixed Windows Installer error 1603 when running the setup EXE after installing the same build with the standalone MSI. Both installers now use the same MSI filename. [Reinstallation guide](docs/en/desktop.md)

## Desktop 0.1.10 — 2026-12-14

Fixed a startup issue where switching languages after a failed connection saved the failed port for automatic reconnection. Desktop settings now labels the bundled server version separately from the connected server version. [Connecting to an existing server](docs/en/desktop.md)

## Desktop 0.1.9 — 2026-12-14

Reopen the workspace after a profile error or a lost WebView2 window without restarting the server. The current workspace remains usable if saving connection preferences fails. [Window recovery](docs/en/desktop.md)

## Desktop 0.1.8 — 2026-12-14

Review requests for task notifications, microphone access and clipboard reads in the app. Reset each permission separately. [Manage site permissions](docs/en/desktop.md)

## Desktop 0.1.7 — 2026-12-14

Reconnect to the selected conversation and its saved text draft. If only the supervisor exits, the dedicated server can finish the active response and accept a stop request when idle. [Recovery guide](docs/en/desktop.md)

## Desktop 0.1.6 — 2026-12-14

Choose whether to show this Windows account’s CLI sessions on a dedicated server. Removed the lab label from the dedicated server. Changing languages now keeps unfinished port numbers and checkbox choices. [Session visibility](docs/en/desktop.md)

## Desktop 0.1.5 — 2026-12-14

Windows builds on `desktop-version` check installation, removal, user data retention and simulated requests through all three CLIs. Successful runs provide the setup EXE, MSI, ZIP and checksums as separate downloads. [Download instructions](docs/en/desktop.md)

## Desktop 0.1.4 — 2026-12-14

The Korean and English setup program combines the MSI and the offline WebView2 installer in one file. Check the components, install and open the app in the same window. [Installation screens](docs/en/desktop.md)

## Desktop 0.1.3 — 2026-12-14

Build a per-user Windows MSI and a portable ZIP. Check the SHA-256 of every file in both packages against the original build. [Installation guide](docs/en/desktop.md)

## Desktop 0.1.2 — 2026-12-14

Bundled the native Windows terminal provider, protected the data directory while a worker is still running and adjusted the toolbar height when switching displays. Added window tests for switching among all three simulated agents. [Desktop guide](docs/en/desktop.md)

## Desktop 0.1.1 — 2026-12-14

The Windows app connects to an existing server or starts a dedicated one. Includes a tray menu, Korean and English screens, per-port profiles and connection status. [Desktop guide](docs/en/desktop.md)

## Desktop 0.1.0 — 2026-12-14

The dedicated Windows server shares the ACC Studio 1.8.1 entry point. It isolates profiles, blocks duplicate launches, declines shutdown during work and supports idle restarts. [Developer checks](docs/en/desktop.md)

## 1.8.1 — 2026-12-14

- Work history now compares registered folders in the conversation’s project by default. Confirmed tool edits elsewhere get separate records. See [tracking scope](docs/en/projects.md).
- Turns stay active until they end, even after 12 hours. A pre-edit read from a denied or cancelled edit no longer counts as a write.
- When a reviewed version link is detached, conversation lists, diffs and context searches reflect the correction. Old links open a notice and the original snapshot. A restored change list shows the Git commits used to verify the files. See [work history](docs/en/version-control.md).

## 1.8.0 — 2026-12-14

- [Lead mode](docs/en/lead-mode.md) lets you choose a lead and workers or let the lead select models and reasoning efforts per task.
- Both modes read models and reasoning efforts from the installed CLIs. **Refresh models** picks up new options. The window asks you to choose again if a saved option disappears or an alias points to a different model.
- Multiple instances of the same model run concurrently in separate sessions. The lead can direct individual jobs, collect results and resume a worker for follow-up work.
- Live cards and completed records show assignments. Stopping the lead also cancels its workers. Ordinary chat continuation and delegation remain unchanged.
- Fixed a Codex `app-server` failure when resuming a missing session. The new session receives saved conversation history. Earlier requests are never automatically resubmitted.

## 1.7.1 — 2026-12-14

### Fixed

- Long turns now keep steps beyond 500, including all reported subagent steps. Chat and Work history show 100 steps at a time and can jump directly to the last page.
- When an older list stopped at 500, the window shows any additional steps it can verify against the same turn’s context record. The original stays intact. Work history loads tool inputs and results only for the selected range.
- This release changes how the server reads turn context. Apply it with a normal restart once active work has finished.

## 1.7.0 — 2026-12-14

### Added

- **Access → Apply live** on the server PC updates compatible chat files and request and turn handlers. Running turns finish with their original code. New requests and turns starting from the queue use the update. The port, approval cards and event connections stay open.
- Use local-only `GET /api/reload` to check the running version and generation and `POST /api/reload` to apply changes. A startup or storage change or failed validation leaves the current generation active. The initial upgrade and incompatible changes require a normal restart when work finishes. [Operations guide](docs/en/operations.md#apply-live)
- Under **Settings → Concurrent runs**, select 1–4 or **Unlimited** per model. The default is three. Switching to Unlimited starts requests waiting only for capacity. The same model still processes requests in the same conversation or session in order.

### Fixed

- A new conversation waiting for capacity or a Claude CLI update could display **Interrupt and run now**. The window now updates the reason and queue position, offers a shortcut to concurrency settings at capacity and shows the interrupt action only for requests waiting on the same conversation or session.

## 1.6.65 — 2026-12-13

### Changed

- Collected the initial checks and recurring server tasks in `src/server/server-timers.js`. Services still register timers in the same order and use the same intervals. The README and implementation guide group server files and their main functions in the same order.
- Added the module to the pre-restart syntax checks and added tests for early and recurring log and schedule checks, Claude polling intervals, initial Antigravity queries and resuming interrupted conversation cleanup.

## 1.6.64 — 2026-12-13

### Changed

- Moved agent names, permission modes, effort syntax and the choices shown in the window and the settings tool to `src/server/model-choices.js`. The per-model checks for `persistent` are unchanged.
- Added the module to the pre-restart syntax checks and added tests for agent and permission defaults, debate partners, catalog changes and retry after a failed lookup.

## 1.6.63 — 2026-12-13

### Changed

- Moved checks for work in progress, saved files and the autostart loop to `src/server/restart-guard.js`. The server and the integration test now share the list of files to check.
- Added the module to the pre-restart syntax checks and added tests for release order, syntax errors blocking forced restarts, autostart loop detection, missing checks and circular dependencies in server modules.

## 1.6.62 — 2026-12-13

### Changed

- Moved address and port selection, the duplicate server check and both listeners to `src/server/server-listeners.js`. Argument and environment precedence, port errors and startup messages are unchanged.
- Added the module to the pre-restart syntax checks and added tests for defaults and LAN addresses, invalid tunnel options, duplicate servers, probe timeouts and tunnel errors.

## 1.6.61 — 2026-12-13

### Changed

- Moved Git execution, automatic snapshot defaults and running job lookups to `src/server/snapshot-git.js`. Snapshot capture and restoration still use the same steps and temporary Git index.
- Added the module to the pre-restart syntax checks and added tests for live settings and job state, command arguments and environment, binary output, spawn errors and timeouts.

## 1.6.60 — 2026-12-13

### Changed

- Moved the side pane’s file scope and blocked path lists into `src/server/file-scope.js`. Conversation and project scope and the rules for passwords and vault files are unchanged.
- Added the module to the pre-restart syntax checks and added tests for linked working folders, individual files, registered projects and blocked sign-in and vault paths across two state folders.

## 1.6.59 — 2026-12-13

### Fixed

- Clearing backup settings at startup used to drop the path set by `NAS_BACKUP_DIR` from the exclusion lists. The file journal and automatic recording of individual edits now skip that folder and its contents. Existing records are unchanged.

## 1.6.58 — 2026-12-13

### Changed

- Moved work store initialization, path exclusions for automatic recording and project startup checks to `src/server/work-stores.js`. Turn context and the project registry remain available in the state folder with work recording off.
- Added the module to the pre-restart syntax checks and added tests for work folders, tracking defaults, shared and separate databases, conversation labels, path exclusions and startup failures.

## 1.6.57 — 2026-12-13

### Changed

- Moved the connection between Codex app-server and the window into `src/server/codex-adapter.js`. Approval cards, file edits and terminal events keep their original processing order.
- Added the module to the pre-restart syntax checks and added tests for launch settings and images, session links, tool output, edit records, approval withdrawal and cleanup order.

## 1.6.56 — 2026-12-13

### Changed

- Moved CLI discovery, helper directory selection and child process setup to `src/server/cli-runtime.js`. The search order and per-turn scope of tool keys are unchanged.
- Added the module to the pre-restart syntax checks and added tests for executable selection, helper folders, removal of server-only settings, per-turn keys and launch arguments.

## 1.6.55 — 2026-12-13

### Changed

- Moved session loading, saving and conversation membership lookups to `src/server/session-state.js`. Existing files and per-model folder keys remain compatible.
- Added the module to the pre-restart syntax checks and added tests for legacy files, saving and reopening, failed writes, linked sessions and cycles.

## 1.6.54 — 2026-12-13

### Changed

- Moved turn preparation, start notifications, snapshots and runner selection into `src/server/turn-runner.js`. The server checks that the final model supports an explicitly selected `persistent` effort before launch.
- Added the module to the pre-restart syntax checks and added tests for cancellation during model discovery, effort checks, notification order, stops during snapshots and runner selection.

## 1.6.53 — 2026-12-13

### Fixed

- Fixed garbled Korean text and emoji when a window request, local CLI output or Antigravity ACP message split a UTF-8 character across chunks. The fix also covers process errors and keeps split Antigravity warnings together.

## 1.6.52 — 2026-12-13

### Changed

- Moved local CLI environment and input handling, line processing, time limits and process exit handling to `src/server/cli-process.js`. Each model keeps its input format and the same rules determine the outcome.
- Added the module to the pre-restart syntax checks and added tests for split output, the last line, stops, timeouts and partial Claude usage.

## 1.6.51 — 2026-12-13

### Changed

- Moved material and recovery prompts, work version startup, baselines, file journals and context records to `src/server/turn-recording.js`. The order of inputs and the behavior on recording errors stay the same.
- Added the module to the pre-restart syntax checks and added tests for input order, runner settings, baseline scope and recording failures.

## 1.6.50 — 2026-12-13

### Changed

- Moved the NAS coordinator’s choice of worker execution, history forwarding, branch updates and reply storage to `src/server/remote-turn.js`. Model, effort, permissions and the wait limit stay the same.
- Added the module to the pre-restart syntax checks and added tests for worker selection, follow-up turns, duplicate output and cleanup after errors.

## 1.6.49 — 2026-12-13

### Changed

- Moved session updates, pending approval cleanup, work and context records and queue handoff to `src/server/turn-completion.js`. Turn outcomes and notification order stay the same.
- Added the module to the pre-restart syntax checks and added tests for duplicate completions, cancellations in the queue, recording failures and follow-up order.

## 1.6.48 — 2026-12-13

### Changed

- Moved reading and appending usage records and looking up model names in Codex sessions to `src/server/usage-log.js`. Token totals, cost calculations and the storage format stay the same.
- Added the module to the pre-restart syntax checks and added tests for partial records, failed writes, token fields and Codex session search limits.

## 1.6.47 — 2026-12-13

### Changed

- Moved chat assets, sign-in colors, language script caching and page build IDs to `src/server/page-assets.js`. The browser receives the same files and the build ID uses the same input order.
- Added the module to the pre-restart syntax checks and added tests for asset order, language changes, missing translations and cache refresh.

## 1.6.46 — 2026-12-13

### Changed

- Moved HTTP routing, origin and session checks, response headers and the restart gate to `src/server/window-http.js`. Request order and the access rules for sign-in, workers and tunnels stay the same.
- Added the module to the pre-restart syntax checks and added tests for request order, late request bodies, response caching and restart protection.

## 1.6.45 — 2026-12-13

### Changed

- Moved updates to window settings, instructions, conversation management and opening sessions in other apps to `src/server/conversation-routes.js`. Only the host PC may change whether other devices can control its terminal or browser.
- Added the module to the pre-restart syntax checks and added tests for device permissions, linking and unlinking, deletion conflicts and starting fresh per model.

## 1.6.44 — 2026-12-13

### Changed

- Moved project, folder and Git snapshot requests to `src/server/project-routes.js`. The server still preserves paths when expanding a virtual group, records conversation assignments and supports restore previews.
- Added the module to the pre-restart syntax checks and added tests for virtual groups, folder validation, conversation assignments, Git initialization and restore.

## 1.6.43 — 2026-12-13

### Changed

- Moved team, debate, schedule and daily digest requests to `src/server/collaboration-routes.js`. The existing modules track active runs and the server still starts the schedule timers.
- Added the module to the pre-restart syntax checks and added tests for editing and running schedules, team size, debate permissions, roles and review settings.

## 1.6.42 — 2026-12-13

### Changed

- Moved requests from the composer and job status checks to `src/server/job-routes.js`. Folder recovery, multi-model sends, Run now, forwarding and forks work as before.
- Added the module to the pre-restart syntax checks and added tests for attachment paths and counts, persistent support, job switching and conversation reuse.

## 1.6.41 — 2026-12-13

### Changed

- Moved model tool and approval requests to `src/server/agent-routes.js`. Checks on callers and recipients, the scope of approvals and delivery to running turns stay the same.
- Added the module to the pre-restart syntax checks and added tests for per-turn access, approval scope, messaging and delegation.

## 1.6.40 — 2026-12-13

### Changed

- Moved window status, live events and replay of jobs and approvals to `src/server/window-status.js`. Window status and the settings tool now use the same function to build the list of model choices.
- Added the module to the pre-restart syntax checks and added tests for replay order, answer continuity, connection cleanup and window status updates.

## 1.6.39 — 2026-12-13

### Changed

- Moved conversation and child session history, step, snapshot and diff queries, exports and summary requests to `src/server/history-routes.js`. The timeline still combines usage, steps, versions and running jobs in the same order.
- Added the module to the pre-restart syntax checks and added tests for conversation scope, multi-project work records, file comparisons and exports.

## 1.6.38 — 2026-12-13

### Changed

- Moved work version, file history, backup, vault, context search and Studio routes to `src/server/version-routes.js`. Documented the backup access rules for PC servers and NAS coordinators.
- Added the module to the pre-restart syntax checks and added tests for file history and downloads, backup access and restart holds, context search and version lookups.

## 1.6.37 — 2026-12-13

### Changed

- Moved worker communication, approval relay, cluster administration, Git and WebDAV requests to `src/server/cluster-routes.js`. Worker and signed-in window checks run in their original order.
- Added the module to the pre-restart syntax checks and added tests for worker registration and results, approval relay, management requests and access to shared paths.

## 1.6.36 — 2026-12-13

### Changed

- Moved output parsing for the three CLIs and workers to `src/server/cli-events.js`. Local and worker Codex app-server runs now share the handler for tool updates.
- Added the module to the pre-restart syntax checks and added tests for model responses, tool results, background jobs and deferred completion on workers.

## 1.6.35 — 2026-12-13

### Changed

- Moved Antigravity session startup and resume, permission requests, tool and response handling and pre-launch settings to `src/server/agy-acp.js`. Local runs and worker updates share the same handler.
- Added the module to the pre-restart syntax checks and added tests for session resume, auto mode fallback, approvals, cancellation and work records.

## 1.6.34 — 2026-12-13

### Changed

- Moved project associations for conversations and work records to `src/server/project-records.js`. New conversations, forks and delegated work keep their existing project selection and inheritance rules.
- Added the module to the pre-restart syntax checks and added tests for project selection, session links and updates to the map.

## 1.6.33 — 2026-12-13

### Fixed

- When turn boundaries in the same folder shared a millisecond, one turn could incorrectly take credit for another turn’s edit or an unclaimed file. The server now breaks ties using the order in which it recorded starts, confirmed edits and finishes.

## 1.6.32 — 2026-12-13

### Changed

- Moved conversation messaging into `src/server/conversation-messaging.js`. Fixed a server error when forwarding recent records from the window or using `include_recent_turns` to quote them in a new turn.
- Added the module to the pre-restart syntax checks and added tests for quotation limits, session resumption and message delivery.

## 1.6.31 — 2026-12-13

### Changed

- Moved sign-in, password changes and recovery to `src/server/window-access.js`. Session lifetimes and sign-in limits stay the same.
- Added the module to the pre-restart syntax checks and added tests for session expiry, signing out other devices and replacing recovery codes.

## 1.6.30 — 2026-12-13

### Changed

- Moved the checks for deleting a conversation, the deletion markers and record cleanup into `src/server/conversation-purge.js`. The server still removes the same records and retries unfinished cleanup on startup.
- Added the module to the syntax checks before restart and added regression tests for conversation deletion and cleanup retries.

## 1.6.29 — 2026-12-13

### Changed

- Moved the settings code shared by the window and the models’ `settings` tool, along with the logic for applying turn defaults, into `src/server/window-settings.js`. Saved settings and approval rules stay the same.
- Added the module to the syntax checks before restart. Regression tests cover settings changes and the defaults applied to a turn.

## 1.6.28 — 2026-12-13

### Changed

- Moved the code that builds CLI arguments and window tool settings for Claude, Codex and Antigravity into `src/server/agent-command.js`. Permission modes and session resumption work as before.
- Added the module to the syntax checks before restart. Regression tests check the arguments and window tool settings passed to each CLI.

## 1.6.27 — 2026-12-13

### Changed

- Moved per-model queues and **Run now** into `src/server/job-queue.js`. The concurrency limits and rules for interrupting a turn stay the same.
- Added the module to the syntax checks before restart. Regression tests cover queue order and confirm that turns in other conversations keep running even when they share a working folder.

## 1.6.26 — 2026-12-13

### Changed

- Moved approval cards, responses and saved Codex permissions into `src/server/approvals.js`. The rules for when to ask and how long permissions last stay the same.
- Added the module to the syntax checks before restart. Regression tests cover timeouts and the scope of permissions for each conversation and PC.

## 1.6.25 — 2026-12-13

### Changed

- Moved context usage updates and lookups for each conversation into `src/server/context-monitor.js`. The usage calculation and the threshold for starting a new session stay the same.
- Added the module to the syntax checks before restart. Regression tests check when to show a running turn’s live reading and when to use a saved value.

## 1.6.24 — 2026-12-13

### Changed

- Moved subscription limit storage, display and quota checks for delegation into `src/server/subscription-limits.js` for Claude, Codex and Antigravity. The module uses the existing `usage-limits.json` file and settings.
- Added the module to the syntax checks before restart. Regression tests cover per-window timestamps, resets and the quota reserved during delegation.

## 1.6.23 — 2026-12-13

### Changed

- Moved Antigravity model discovery and subscription limit checks into `src/server/agy-cli.js`. The current list stays available during a refresh. Models reported by an ACP session update the same cache.
- Added the module to the syntax checks before restart. Regression tests cover model list retries and conversion of remaining quota to usage.

## 1.6.22 — 2026-12-12

### Changed

- Moved Codex limit handling for local and worker turns and session file lookups into `src/server/codex-limits.js`. Live updates still apply immediately and file scans still run at most once a minute.
- Added the module to the syntax checks before restart. Regression tests cover partial updates and session files with older readings.

## 1.6.21 — 2026-12-12

### Changed

- Moved Claude model discovery and automatic CLI updates into `src/server/claude-cli.js`. It saves the model each alias resolves to and the update result in `claude-models.json`.
- Added the new module to the syntax checks before a restart. Regression tests cover the model name cache and when updates can run.

## 1.6.20 — 2026-12-12

### Changed

- Moved Claude subscription limit refreshes into `src/server/claude-limits.js`. It matches window names across turn events and `/usage` and checks the local cache before starting the CLI.
- Added the module to the restart syntax check. Regression tests cover cache updates and retry timing.

## 1.6.19 — 2026-12-12

### Fixed

- Read the Codex model list from the CLI that runs turns. Updates to a shared cache by another Codex version no longer hide available models.
- Exclude internal Guardian review sessions from the conversation list. Review results remain visible on the corresponding turn.
- Offer and send the `persistent` effort for GPT-6.3-Astra. The effort picker also resolves the model selected through the window default.

## 1.6.18 — 2026-12-12

### Changed

- Moved the `work_branch` tool handler into `src/server/work-branch.js`. Models use the same commands and approval rules to divide work and merge the results.
- Added the module to the restart syntax check and language check. Regression tests cover permission limits on branch tasks and merge approval.

## 1.6.17 — 2026-12-12

### Changed

- Moved the code for opening sessions in the Claude and Codex desktop apps and resuming sessions for all three agents in a terminal into `src/server/open-session.js`.
- Added the module to the restart syntax check and language check. Regression tests cover desktop handoff and terminal selection.

## 1.6.16 — 2026-12-12

### Changed

- Moved Codex and Antigravity model list selection, worker list caching and agent availability checks into `src/server/model-catalog.js`.
- Added the module to the restart syntax check and language check. Regression tests cover list priority on PCs and NAS coordinators and cache updates.

## 1.6.15 — 2026-12-12

### Changed

- Moved reviewer selection, review prompt assembly and scheduling of the review turn into `src/server/auto-review.js`.
- Added the module to the restart syntax check and language check. Regression tests cover review eligibility, permissions, Korean and English prompts, and scheduling.

## 1.6.14 — 2026-12-12

### Changed

- Moved the decision to continue in a fresh session, the index of older turns handed to another model and `turn_context` query dispatch into `src/server/context-continuation.js`.
- Added the module to the restart syntax check and language check. Regression tests cover the new-session threshold, cross-model handover and turn-record queries.

## 1.6.13 — 2026-12-12

### Changed

- Moved the grouping of requests sent to several models into `src/server/conversation-batches.js`. It also finds earlier sends that ended up in separate conversations and records merges and manual unlinks in `merge-log.jsonl`.
- Added the module to the restart syntax check and language check. Regression tests cover group reuse, matching earlier sends and saving merge information.

## 1.6.12 — 2026-12-12

### Changed

- Moved automatic conversation titles, on-demand summaries and the Claude Haiku call they share into `src/server/conversation-helpers.js`. Daily digests use the same call.
- Added `conversation-helpers.js` to the restart syntax check and language check. Regression tests cover helper output, usage records, naming and summaries.

## 1.6.11 — 2026-12-12

### Changed

- Moved per-turn file tracking into `src/server/turn-files.js`. It collects paths reported by tools, forwards confirmed edits to the work record and saves the turn’s file list in `turn-files.jsonl`.
- Added `turn-files.js` to the restart syntax check and language check. Regression tests cover tool results, repeated paths, and saving and reading session records.

## 1.6.10 — 2026-12-12

### Changed

- Moved shared conversation log reading and rotation into `src/server/shared-log.js`. It combines new lines from `handoff.jsonl` with archived entries in timestamp order and filters out a deleted session’s entries through its deletion time.
- Added `shared-log.js` to the restart syntax check and language check. The regression tests use temporary files to check incremental reads, archive discovery, deletion cutoffs and the rotation threshold.

## 1.6.9 — 2026-12-12

### Changed

- Moved team member jobs and prompts, parallel and pipeline execution, result merging, the team run state map, and finish and stop handling into `src/server/teams.js`. Roles, model choices, conversation links, progress events and waits between steps keep their existing behavior. Getters and callbacks connect current server state, job IDs, queueing and lifecycle operations; HTTP validation and team run IDs remain in `live-view.js`.
- The restart syntax check and language check include `teams.js`. Added regression coverage for member selection, parallel and pipeline execution, merging, cancellation and cleanup.

## 1.6.8 — 2026-12-12

### Changed

- Moved debate prompts, alternating turns, session reuse, the debate state map, waits between turns, and finish and stop handling into `src/server/debates.js`. Prompt text, turn order, conversation links and restart protection keep their existing behavior. Getters and callbacks connect current server state, job IDs, queueing and lifecycle operations; HTTP validation and debate IDs remain in `live-view.js`.
- The restart syntax check and language check include `debates.js`. Added regression coverage for bilingual prompts, round progression, session continuation, cancellation and cleanup.

## 1.6.7 — 2026-12-12

### Changed

- Moved turn-step assembly, tool labels, subagent steps, live step updates and finished-turn step records into `src/server/turn-steps.js`. Step order, limits, saved record formats and the existing journal cache in `turn-step-store.js` keep their behavior. The module reads current context and version services through getters and uses server callbacks; CLI lifecycle handling and HTTP routes remain in `live-view.js`.
- The restart syntax check and language check include `turn-steps.js`. Added regression coverage for buffered text, step limits, tool completion, subagent updates and finished-turn persistence.

## 1.6.6 — 2026-12-12

### Changed

- Moved scheduled runs and daily digests into `src/server/schedules.js`. Due times in Korean time, missed-run handling, scheduled-job creation and completion records, and digest generation and listing keep their existing behavior. The module reads current settings, shared history and restart state through getters and callbacks; HTTP routes and timers remain in the server.
- The restart syntax check and language check include `schedules.js`. Added regression coverage for due-time boundaries, changing settings, duplicate-run prevention, digest results and restart protection.
- Recorded the unresolved `g2` commit-attribution test failure in the operations guide. Time comparisons within the same millisecond are a suspected cause, not yet confirmed; this extraction includes no fix for it.

## 1.6.5 — 2026-12-12

### Changed

- Moved session discovery and conversation lists into `src/server/conversations.js`. Known CLI sessions, shared records and forks whose first turn has not reached the log are combined and grouped as before, with the existing titles, ordering, hidden-session handling and child-session display. The module reads current server state through getters and callbacks.
- The restart syntax check and language check include `conversations.js`. Added regression coverage for session discovery, conversation grouping and changes to the state read by the module.

## 1.6.4 — 2026-12-12

### Changed

- Moved Git snapshot storage, capture, restore and old-reference cleanup into `src/server/snapshots.js`. Snapshot files and refs, previews, undo snapshots and the startup cleanup schedule keep their existing behavior. Restore guards read the server's current jobs and conversation links.
- The restart syntax check and language check include `snapshots.js`. Regression tests cover restoring and undoing changes in temporary repositories, preserving HEAD and the staging index, previews, persistence and cleanup. Busy-restore fixtures use the repository path returned by Git so Windows short temporary paths do not change the assertion.

## 1.6.3 — 2026-12-12

### Changed

- Moved token normalization, cost estimates and daily, model and subagent usage totals into `src/server/usage.js`. The existing rates and calculations are preserved. Ledger storage, model discovery and subscription-limit polling stay in the server and are read through callbacks.
- The restart syntax check and language check include `usage.js`. Added regression coverage for cost deltas, changing aliases and records, cache tokens, Korean date boundaries and subagent totals.

## 1.6.2 — 2026-12-12

### Changed

- Moved standing instructions, roles, conversation context and bilingual prompt guidance from `live-view.js` into `src/server/prompts.js`. The prompt text, ordering and notice version hashes are preserved; settings and records are read from the server's current state.
- The restart syntax check and language check include the extracted module. Added 12 regression tests for prompt composition and tests that a broken prompt file blocks even a forced restart.

## 1.6.1 — 2026-12-11

### Fixed

- **What the window writes for the models follows the window's language.** In an English window the server now writes in English what it used to write in Korean whatever the language: the window's notes and the window tools notice at the start of a prompt, the head and closing note of a delegated or branch task, a note's head (`[Note · Claude in '…']`), the automatic review and its default prompt (which asked for an answer in Korean), team and debate instructions, the messages between running turns and their errors, the attached files list, the context headers handed to another model, the name of a debate conversation, a branch's default title and the recorded defaults in **Agent setup** (`CLI default`). Automatic titles, conversation summaries and the daily digest are asked for in the window's language too. A Korean window is unchanged. Records keep the language they were written in, and what reads these marks back (request cards, the work record, attachment clean-up, the repair of split sends, the Antigravity hook) knows both forms. A session that got the window tools notice in one language gets it again after the language changes.
- **The English screenshots no longer show Korean.** A survey of all 105 English pictures found Korean in 16 of them, from seven sources: the six kinds of text above that the window wrote for the models, and the Korean folder names of the English demo's memory-folder collision example (now `W:\shop admin` and `W:\shop-admin`). Every picture was retaken in both languages.

### Added

- **The screenshot tool checks each picture's language.** Before it takes a picture, `scripts/docs-shots/capture.js` looks at what is drawn in its area: an English picture may show no Hangul (the name of a language written in that language excepted), and the window must be in the run's language. A picture that fails is not written, and the run says which text and where. `--lang-report` takes the pictures anyway and lists every finding (for a survey). The pictures that passed are recorded in `docs/images/<lang>/lang-check.json`, and `npm run docs:check` rejects a picture missing from that record or different from it. The rule is item 10 of `AGENTS.md`.
- New token-free test `tests/prompt-language` (the prompts of an English window, the switch back to Korean, the code that reads both forms).

## 1.6.0 — 2026-12-11

### Added

- **The steps fold a Claude subagent into one row.** When Claude uses a subagent (the Agent tool), the call becomes one row **⑂ Subagent · (description)** that ends with what Claude Code reported: the status (Running, Running in the background, Done, Failed, Stopped), the time taken, the tool uses and the tokens. While it runs, the description's place shows what it is doing now. Click the row and the steps the agent took itself unfold inside a dashed line (up to 150 steps per agent and 2,000 per turn). The counts in the head line cover only the steps the turn took itself, with a new **Subagent n**. Turns recorded since 1.6.0 look the same on their record cards after a reload.
- **The usage panel counts the tokens subagents used apart.** The **Turns · tokens** table has a **└ Subagents etc.** row (Claude) and a **└ Helper threads** row (Codex), the by-model table has rows for the models the subagents used, and there is a new **Subagents · by day** table. For Claude it is the per-model usage the CLI reports for each turn less the main conversation's share (calls made outside the main conversation, such as an auto-mode check or a context compaction, are part of it); for Codex it is the last running total of each thread Codex started by itself in this window's turns. The usage line of an answer card and the **Recent turns** table show it too. Records from before 1.6.0 have no such figure.
- **The helper session list adds Claude subagents.** Under a conversation row, **n helper sessions** lists the subagents Claude Code left in the session folder's `subagents\`, up to the newest 60 per conversation. Click one and the panel on the right shows its task, what it said and its tool calls, with its kind, model, status, time taken, tool uses and the tokens of all its calls at the top. The panel of a Codex helper thread now shows its model and running token total too.

### Fixed

- **What a subagent says no longer gets into the answer.** Before, a running card showed a subagent's remarks in the answer's place, and its tool calls mixed with the turn's own steps.
- **The answer of a turn that used a background agent is no longer cut short.** Such a turn prints two results (the first waits until the agent is done); only the first one's text became the answer and the later usage was lost. The turn now ends when the CLI exits, with the text and usage of all results. The **session …** label that a restarted main loop's init line added to the card a second time is gone too.
- **A new session's first turn that used subagents no longer loses their share of the cost.** The CLI's total was far above the price of the main conversation's tokens and was taken for "a total built up outside the window"; the comparison now includes the subagents' tokens.
- **Claude records with no conversation in them no longer show up as 0-turn "(untitled)" conversations.** A record of a slash command alone (such as `claude -p /cost` run without `--no-session-persistence`) and a `claude -p` run this window did not start (a session a script or a test left) are left out of the list. A session whose first message is only a command takes its first answer as its title.
- The README said there were four permissions; it now lists the five (Safe, Auto, Bypass, Read-only, Plan only).

## 1.5.1 — 2026-12-11

### Screen changes

- **Colour emoji that clashed with the theme are gone from the window.** The **Tools ▾** and **Options ▾** menus keep their names and descriptions without picture icons, and panel titles (Usage, Schedules, Teams, Projects, Codex approvals, Access, Snapshots, Fixed instructions and others), button names (**Revert**, **Fork here**, **Work history**, **Delete conversation** and others), card marks and notes lost their emoji too. Buttons and marks that were only a picture now use monochrome symbols like the step list: attach ＋, send to another conversation ⇢, voice input ◉, working folder ⌂, rename ✎ · pin to top ⤒ · hide ⊖ on a conversation row, side pane tabs file ❐ · terminal ❯ · browser ◎, the Ultracode button ↯, schedules ◷, approval results ✓ · ✕. The terminal tab's ⌨, which Windows drew in colour, and the list's **⌨ Input needed** are now ❯ as well.
- A conversation's role shows as **Role: name**, and the new conversation's project picker as **Project: name ▾**.
- Conversations that scheduled runs make from now on are named **◷ name**. Existing conversations keep their names.

## 1.5.0 — 2026-12-11

### Changed

- **The permissions follow each program's own modes, and a new Bypass asks nothing at all.** **Auto** is now Claude Code's auto mode (`--permission-mode auto`), Codex's automatic review (`approvalsReviewer: auto_review`; `--approve-for-me` in the old runner) and Antigravity's auto mode. Each program's own review lets safe steps run and stops or asks about risky ones; this window's server no longer allows anything on its own. That review uses a little more of each subscription's allowance. For the old Auto that asked nothing, choose the new **Bypass · never asks** (Claude `bypassPermissions`, Codex with no sandbox and no approvals, Antigravity with every request allowed). Where the plan, model or account offers no auto mode, the turn asks as Safe does and the turn card says why. With Bypass chosen the permission box turns red.
- **Window tools in Auto turns:** commands in the side pane's terminal (`terminal` run, write, kill) ask with a **Run in terminal** card under Auto too, and the browser (`browser`) asks only when it opens an address on this PC or the home network. Bypass asks about neither, nor about the settings tool's "asks under Auto too" keys or a merge in a project that wants a person's review.
- **Edit and command requests of Read-only and Plan only turns are refused at once, without a card.** A Plan only turn that tries to leave the plan and run is refused and told to report the plan. A request that is not a running turn's own (an unknown job, a wrong key) is refused without a card too.
- **The window tools act only with the turn's key.** The server makes a random key for every turn (`AGENT_CHAT_KEY`) and gives it only to that turn's MCP helpers; `/api/agent/*` and `/api/approval/ask` accept only calls with the right key (403 otherwise).
- **What a model can reach is narrower.** The browser tool picks and reads only its own conversation's tabs. A conversation the user hid cannot be found except by a turn of that conversation. Stopping another conversation, carrying a user's instruction and the settings tool work only in turns the user sent. Job status shows only jobs of the turn's own conversation or jobs it handed out.
- **Stopping also ends what the CLI started.** On Windows the whole process tree of model turns and terminals is ended with `taskkill /T`.
- **Concurrent runs: the server too takes 4 at most** (as the screen does).

### Added

- **⚙ Turn time limit** (off by default, 30 minutes to 24 hours) and **Missed scheduled runs** (Skip by default; run if within 1, 3, 6, 12 or 24 hours; run however late). Models can change them with the settings tool too (`turnTimeoutMin`, `missedRuns`). Each schedule can choose for itself in **If missed**, **⚙ As in settings** by default. Schedules saved before 1.5.0 as "run when the server starts" follow the ⚙ value.
- **A failed auto-push is reported.** When it fails because git was busy or the network dropped, it is tried once more 20 seconds later, and if it still fails every open window shows a notice. A failed shared commit of unknown-origin changes is tried again when the next turn ends.

### Fixed

- The **Automatic snapshot before each turn** box in the 📸 Snapshots panel shows the actual value (at first it looked on while it was off).
- A work record that cannot start (for example a folder with more than 50,000 entries) no longer fails the turn; the turn runs without a record.
- Branching from a point of the work record is no longer blocked by one excluded file such as `.env`; the folder is made without such files and a **files not copied** list is shown.
- The secret check before a merge reads text files over 2 MiB too.
- A branch merge that stops half-way puts back the files it already wrote.
- Auto-push checks for secrets before it commits, so a blocked commit no longer stays behind and blocks every later push.
- Cluster: the cluster token goes only to the coordinator's address, repository addresses must be http(s), branch names and `nasCwd` are checked, only the assigned worker can finish a job and only once, and a job running on a worker that went silent ends as failed. The join command on /cluster shows the real token in a window opened on this PC and warns when no `CLUSTER_TOKEN` is set. The registration box is now called **GitHub repository**.
- An upload over the limit gets a 413 with a message instead of a cut connection.
- The page's `esc()` escapes single quotes too. Antigravity's helper runs (model list, usage) go through the child environment cleanup.
- The work record showed a delegated turn's request as the model-facing prompt; it now shows **🔁 Handed over by Claude · task** (in English on the English screen).
- The vault command path on the sign-in screen and in the **🔑 Access** panel is now `/app/deploy/vault-cli.js`.
- Approval card summaries show up to 1,600 characters and keep the head and the tail of longer ones (only the first 400 before).
- The backup screen shows each location's failed last point or full backup, and the status's last result counts as success only when every location succeeded.
- Pages carry the harmless parts of a content security policy (`object-src 'none'; frame-ancestors 'none'; base-uri 'none'`).
- The docs that said the context index masks secrets now match the code (verbatim), and the always-zero `redactedCount` is gone.
- On a PC without git, an automatic merge of a plain text file says that git is missing instead of failing without a reason.

### Repository and deployment

- The NAS image runs as the `node` user instead of root and installs jj, Dolt and gh only after checking their SHA-256. The compose file's `version` line is gone.
- The hand-run privacy check reads a list of forbidden words kept outside the repository (skipped without one).
- The `adapter.txt` committed by mistake is removed, and `package-lock.json` was regenerated with the name `acc-studio`.

## 1.4.2 — 2026-12-10

### Added

- **`npm ci` installs jj and Dolt along with ACC Studio.** So that an install on a PC without a NAS can use the work record's jj and Dolt features (the branch store, branching table data) right away, `scripts/install-tools.js` runs when `npm ci` (or `npm install`) ends and puts Jujutsu 0.48.0 and Dolt 2.8.0 (the versions of the NAS image) from their official GitHub releases into the program folder's `tools\bin`. A download is unpacked only when it matches the SHA-256 in `scripts/tools.json`; no administrator rights, no PATH change. A tool already on this PC is not downloaded, and a failed download still ends the install successfully, with `npm run tools` to try again later (`--force`, `--only`). It is skipped with `AGENTCHAT_SKIP_TOOLS=1` and on CI. The server's tool search looks in `tools\bin` (or `bin` of `AGENTCHAT_TOOLS_DIR`) first. The NAS Docker image installs both tools itself, so its `npm ci` runs with `--ignore-scripts` ([Installation and initial setup](docs/en/getting-started.md#jj-and-dolt-installed-together)).

## 1.4.1 — 2026-12-10

### Changed behaviour

- **Side pane tabs are per conversation.** Picking another conversation hides the current one's tabs (they are not closed, so a terminal keeps running) and brings back that conversation's tabs, with the tab last looked at there picked. A conversation with no tab shows the empty pane (the files it worked on), and the pane stays open or closed as it was. A tab you open belongs to the conversation picked at that moment; a tab a model opens with its terminal or browser tool belongs to that turn's conversation (while you look at another conversation it appears there quietly). Tabs opened in the whole view (**All (every model)**, no conversation picked) and in a new conversation before its first request form a set of their own. The same file opened in two conversations is a tab in each, and **Reopen a closed tab** and **Close all tabs** in **Files ▾** act on the current conversation's tabs only. After a reload the tabs kept per conversation (the whole view's as `*`) open again when you pick that conversation ([Side pane](docs/en/side-pane.md#tabs-per-conversation)).
- **A tab of another conversation that waits for you puts ⌨ Input needed on its row.** When a model asks for input in a terminal of a conversation you are not looking at (`ask_user`), or waits in the browser for something a person must do (`wait_user`), the screen and the side pane stay as they are: that conversation's row gets **⌨ Input needed** and a toast **Side pane of “<conversation name>”: …** appears. Clicking the row opens the side pane with the waiting tab in front. The mark goes when you look at that tab or when the wait is over (typing in another window and the command ending included). Before, even a tab of another conversation opened the side pane and came to the front.
- Browser tabs remember on the server which conversation they belong to (`conv` of `POST /api/browser/open`; a tab you open belongs to the conversation picked then). For people who write other tab kinds: a kind's `oneTab`, `tab.conv`, `tab.inView()`, `tab.settle()`, `SidePane.waiting(root)` and the event `sidepane:waiting` are new (head comment of `web/side-pane.js`).

## 1.4.0 — 2026-12-10

### Fixed

- **Scrolling up during a turn no longer drags the view back down.** While you scroll up to read, new steps and text no longer pull the conversation or the **Steps** box down. Scrolling back to the bottom or pressing **↓** follows again. Whether to follow changes only when you scroll yourself.
- **A stopped turn no longer looks failed.** The server records how a turn ended as `end` (`ok`, `stopped`, `preempted`, `cancelled`, `timeout`, `error`) in the `job.done` event and the turn's step record. The window shows a stop while running, a new request taking over and a cancel while waiting as a grey **■ Stopped**, and only errors and timeouts as a red **✕ Failed** with a reason line. The desktop notification title also says **Done**, **Stopped** or **Failed**.
- **Stopped and failed cards no longer stay at the bottom or change after a reload.** Such a card now sits right under its own request, in time order, and is drawn the same way again after a reload or a server restart. The **record pending** mark appears only on turns that succeeded. The conversation view and the all-conversations view behave the same, and an ended card in the all-conversations view gets `📁 project`. The card's **⋯** menu has **🔁 Reuse the same request** and copy. On the server side, `/api/steps?view=summary` gives stopped and failed turns `ok:false`, `end`, `error`, `request`, `text`, `started` and `agent`, and the new `/api/steps?view=ended&sessions=a,b,…&since=<time>` returns the stopped and failed turns of every visible session in one request.
- **File names the program creates are in English instead of Korean.** The sign-in password file moves from `접속용 비밀번호\비밀번호.txt` to `access\password.txt`, and the explanation file `읽어주세요.txt` becomes `access\README.txt` (English, then Korean). The default folder is `access` in the program folder; `LIVE_VIEW_TOKEN_DIR` changes it. On its first start the server moves the old folder and files by itself and keeps the same password, so signed-in devices stay signed in and there is nothing to do. If both exist the new file wins, and if the move fails the old file keeps being read, so signing in never stops working. The sign-in screen's hint shows the real place, as in **Password: the first line of `access\password.txt` in the program folder**, instead of the Korean text that named the author's folder ("MCP 폴더"), and the screen before signing in never shows the full path. The author's launcher named in the **Restart server** refusal message is `acc-studio-autostart.vbs`.
- **Ultracode is easier to turn on and off.** The checkbox inside **Options ▾** is gone; when Claude is picked, an ⚡ **Ultracode** button shows right beside the effort box (after the Claude button under Multiple models). When on it is filled with Claude's colour; it shows on phones too, and on a narrow row only **⚡** is left. **Options ▾** now holds only snapshots and debate mode.
- **Switching models no longer changes the composer's height and makes the conversation jump.** At 641 px and wider the area above the input box is always two rows: the model tabs (Claude · GPT (Codex) · Antigravity · Multiple models) with the permission and options, then the model row (model, effort and Ultracode, or the buttons of Multiple models). On a phone (640 px or less) it is the tab row and the model row, with the permission and options behind **Permission · folder ▾**. **Multiple models** has one **■ model name · effort ▾** button per model (■ in that model's colour) instead of two picker boxes; clicking it opens a menu to pick the model and effort. On phones the composer's picker text is 16 px, so iOS does not zoom in.
- **Steps no longer push the page sideways on a phone.** The **Steps** heading wraps, and expanded rows, long paths and addresses break inside the card, so nothing overflows at 390 px.
- **A turn that moved to a new session, or a new conversation's first turn, no longer loses its card after a reload when it stopped without an answer.** When such a turn stops or fails with no answer, its request and card are in place after a reload or a server restart, and such a new conversation is listed under its request text as its title.
- **Stop reasons are no longer left in Korean in an English window.** Reasons such as **Stopped by the user**, **Stopped: replaced by a new request**, **Cancelled while queued** and **Stopped: timed out** are fixed phrases in the current window language. The error text of a failure stays as it was recorded.
- **On a phone, three models under Multiple models no longer leave two or three letters of each name.** The phone's Multiple models buttons hide the effort (it is in each button's menu and tooltip), and a button left on the default model shows just the model name. The **Permission · folder ▾** button shrinks too when the row is narrow.
- **The side pane's file tabs no longer vanish on a reload.** The file tabs left open are kept per conversation in this browser (`agentchat.sidePane.tabs`, the last 30 conversations) and open again when you pick the conversation after a reload, or after the page reloads itself for a new version; the picked tab and whether the pane was open come back too. A link with only a file name and no folder, such as `app.js:3`, opens as well, and the line number column of the text view no longer drifts from the text. For people adding tab kinds, a kind can now have `persist`, a tab gets `tab.restored`, and there are `SidePane.persist()` and the `sidepane:restore` event (the head comment of `web/side-pane.js`).

### Changed screens

- **New theme.** There is now one theme: dark neutral background with a single green accent, square corners, a monospace font and an accent-coloured header. Colour is used only where it means something (the accent, states, telling Claude, Codex and Antigravity apart). Picked tabs and chips are dark text on the accent, a picked list row has a faint background and an accent line on its left, and menus and dialogs are set apart by an accent border. The user's request card has an accent line on its left, an answer card a line in the model's colour (red when failed, faint grey when stopped). The chat window, work history, studio, backup, cluster and sign-in screens all use it. Body text contrast is 13.7:1, secondary text 5.2 to 6.4:1 depending on the background. The light and dark themes, **Theme** under ⚙ **This device** (only the notification setting is left there), the **Theme** pickers in the headers of the work history, studio, backup and cluster screens, and the browser value `agentchat.theme` are gone.

### Added

- **Context usage.** A small percent button sits in the row under the input box. It shows how full the context window of the picked model's session is (the highest of them under Multiple models, **—** with no value) and takes the warning colour past **New session threshold**. Clicking it shows a row each for Claude, Codex and Antigravity with the model, a bar, a line such as **63% used (126k of 200k tokens)**, the new-session tick and when it was measured; estimates are marked **estimate**. For Claude the turn record's value is divided by the window read with `claude -p /context` (no model call; read once per model and kept in `state/context-windows.json`). Codex is counted as the Codex app counts it (the latest call's total tokens ÷ the window in its notification), and Antigravity, which does not report its window, is an estimate from a table. New API `GET /api/context-usage?root=`; live updates come as the SSE event `ctx.usage` ([settings 2-2](docs/en/settings.md#2-2-context-usage)).
  - Changed with it: the value **New session threshold** is judged on is now the one shown. Codex counts the latest call's input and output together, not only the input, and leaves out subagent calls. Antigravity counts the estimated size of its latest call instead of the whole turn's total, so it moves to a new session later than before.
- **Side pane (file view).** The right-hand drawer of the chat window has a side pane with tabs. It opens by itself when you click a file link in an answer or a file under **📝 Changed files**, and from **Tools ▾** → **Side pane** in the header. Drag its edge to change the width (kept in the browser), use **⤢** for a wide view; on a phone it fills the screen. A file tab shows the text with line numbers (horizontal scrolling, a wrap toggle, light highlighting of comments, strings, numbers and keywords), switches between a Markdown preview and the text, shows pictures, switches between the turn's **Change** and **Raw**, and has copy, copy path and reload. The empty pane and the **Files ▾** menu offer **Files this conversation worked on**, **Open by path** and reopening closed tabs. Clicking a changed file no longer expands the change under the card; it opens in the side pane.
  - What it can read: the conversation's working folders, registered project folders and files the conversation's turn records name. The server's state folder and the password folder are never opened. Secret-looking names (`.env`, key, token and password files) open only in a window on this PC after **Confirm and open**, and are refused on other devices. Big files show their first 2 MB. New APIs `GET /api/file` and `GET /api/file/raw` ([sign-in, outside access and the secret vault](docs/en/security.md#side-pane-file-view)).
- **Terminal tabs in the side pane.** **Files ▾** → **New tab** → **New terminal** opens a shell (PowerShell on Windows) in the conversation's working folder. It is drawn with xterm.js 6.0.0 and its fit addon 0.11.0 (MIT, `web/vendor/xterm/`, credited in `NOTICE`). The tab's top row has the state (**● Running** / **■ Ended · Exit code …**), the working folder, **Copy** and **■ End**. Up to 8 terminals run at once, each keeps its last 256K characters, and a reload reattaches to terminals still running. Closing the tab of a shell you opened ends it, and deleting a conversation ends its terminals. The shell's environment drops the server-only and API billing variables but keeps `CLAUDE_CONFIG_DIR`, so a `claude auth login` typed there signs in where the server's Claude runs ([Side pane](docs/en/side-pane.md#terminal-tabs)).
  - What runs it: the npm package `node-pty` when installed (an optional install, not in `package.json`), else the terminal execution of the Codex CLI's `codex app-server` (it starts no thread or turn, so no model is called and no limit is used; it runs with your rights and no sandbox), else the feature is off. `terminal` in `/api/meta` reports it, and `AGENT_CHAT_TERMINAL_PROVIDER` forces one.
  - The models' `terminal` tool (only in turns you sent, only with the feature on): `run`, `read`, `wait`, `write`, `kill`, `ask_user`, `list`. `run` runs a command in the window's terminal where you watch it live; `ask_user` opens the side pane with **⌨ Input needed** and a note on that tab, and returns when you are done (the command ends, **Input done**, or 4 quiet seconds after an Enter). Read-only and Plan only turns get only `read` and `list`, Safe turns a **Run in terminal** approval card for every `run`, `write` and `kill`, Auto turns run at once.
  - Live output of the commands Codex runs: the command's row in the steps gets a ▤ button that opens a read-only **Output: …** tab. With the side pane open, the tab appears quietly.
  - Other devices only watch, unless ⚙ **Side pane → Allow terminal input from other devices** (setting key `sidePane.remoteTerminal`, off by default, asks once, can be turned on only on this PC) is on. **Restart server** is blocked only while a command a model ran has not finished.
  - New APIs: `GET /api/terms`, `GET /api/term`, `POST /api/term/open|input|resize|kill|done|close`, `POST /api/agent/terminal` for models. Events `term.open`, `term.update`, `term.out`, `term.ask`, `term.close`.
- **Browser tabs in the side pane.** **Files ▾** → **New tab** → **New browser tab** (🌐) opens web pages. The server runs this PC's Edge (Chrome when there is no Edge) without a window, streams its picture as JPEG frames (at most 25 a second, about 70 to 150 KB/s on a moving page) and hands back the tab's clicks, wheel, keys, pasted text and Korean input (finished syllables). It has ←, →, ⟳ and an address bar; there is no search. Its own profile (`<state folder>/browser-profile`) keeps sign-ins and stays out of the file view, the work record and backups. The tabs live in the server, so every window shows the same tabs and they survive a reload. A page's new window becomes a new tab, and alert, confirm and prompt are answered in the tab's note row ([Side pane](docs/en/side-pane.md#browser-tabs)).
  - Limits: only `http` and `https` open; other schemes such as `file:` and this server's own address are refused whether typed, reached by a redirect or requested by a page script. Downloads are refused, uploads only show a notice, and there is no sound. Up to 6 tabs. With no tab Edge is closed after 3 minutes, and with tabs nobody has looked at for 30 minutes it is closed and the tabs sleep. With neither Edge nor Chrome the feature is off.
  - The models' `browser` tool (only in turns you sent, only with Edge or Chrome): `open` (opens a page in your side pane), `read` (address, title and up to 20,000 characters of visible text), `screenshot` (a PNG path), `wait_user` (shows **🤖 The model is waiting: …** and waits for **Continue**). Models cannot click or type. Read-only and Plan only turns get only `read` and `screenshot`, Safe turns an **Open browser** card for each new site, Auto turns open at once.
  - Other devices only watch, unless ⚙ **Side pane → Allow driving the browser from other devices** (setting key `sidePane.remoteBrowser`, off by default, asks once, can be turned on only on this PC) is on.
  - New APIs: `GET /api/browser/tabs`, `/api/browser/stream`, `/api/browser/frame`, `POST /api/browser/open|nav|input|resize|close|dialog|continue|copy`, `POST /api/agent/browser` for models. Events `browser.tabs`, `browser.state`, `browser.attention`. Environment variables `AGENTCHAT_BROWSER_MAX_TABS`, `AGENTCHAT_BROWSER_FPS` and more ([environment variables](docs/en/settings-env.md#5-11-the-side-panes-terminal-and-browser)).

### Docs

- The screenshots of both languages are retaken for the new theme. Light pictures are gone; there is one picture per window language ([AGENTS.md](AGENTS.md) rule 1).
- [Settings](docs/en/settings.md), [sign-in, outside access and the secret vault](docs/en/security.md), [access from outside](docs/en/remote-access.md), [how it works](docs/en/how-it-works.md), [operations and troubleshooting](docs/en/operations.md), [environment variables, launch arguments and settings files](docs/en/settings-env.md), [work history](docs/en/version-control.md) and [the author's environment](docs/en/environment.md) now match the new behaviour and the new file names.
- New document [Side pane](docs/en/side-pane.md): file, terminal and browser tabs, how models use the terminal and browser, what can be opened and the limits, reloads and restarts, the limits on other devices, width and phone layout.
- [Features](docs/en/features.md) and [Screens](docs/en/screens.md) gained context usage, how ended turns are shown, the new composer, the side pane and the ▤ button in the steps; [Internal tools the models use](docs/en/agent-tools.md), [MCP server setup](docs/en/mcp.md), [Permissions and approval cards](docs/en/permissions.md), [What you can hand to agents](docs/en/agent-settings.md), [Installation and initial setup](docs/en/getting-started.md) and [Automatic backup and restore](docs/en/backup.md) describe the `terminal` and `browser` tools, the two approval cards, the ⚙ **Side pane** keys, the optional installs (`node-pty`, Edge or Chrome) and the browser profile that is not backed up.

## 1.3.0 — 2026-12-10

### Security fixes

- **Requests through a tunnel on the same PC no longer count as this PC.** The server let requests from `127.0.0.1` in without a password and looked at forwarding headers only with `--proxy`. So with a tunnel running on the same PC (Tailscale Funnel and so on) and no `--proxy`, outside visitors got in without a password and could even get the password shown in **🔑 Access** and the actions only this PC may do. Now a request counts as this PC only when it comes from `127.0.0.1`, its address-bar name is `localhost`, `127.0.0.1` or `[::1]`, and it carries no forwarding header at all.
- **The sign-in lock can no longer be dodged.** Under `--proxy` the client address was read from `CF-Connecting-IP` or the first `X-Forwarded-For` value, so a visitor could change that value on every try and dodge the per-address lock. Now headers are read only on requests from a trusted proxy (`AGENTCHAT_TRUSTED_PROXIES`, by default this PC and the private-network addresses), and the last `X-Forwarded-For` value, the one the proxy appended, is used.
- **A cookie holding the password itself no longer signs in.** On a server started without `--proxy`, the cookie value was compared with the password on every request without counting failures, so the password could be guessed with no lock. A device still signed in with one of those very old cookies signs in once more.

### Added

- **Tunnel port `--tunnel-port=<port>` (environment variable `AGENTCHAT_TUNNEL_PORT`).** The server listens once more on `127.0.0.1:<port>`, and every request on that port counts as another device, whatever it carries. Point a tunnel on this PC at it and outside visitors never count as this PC, even through TCP forwarding that adds no headers.
- **A failure limit over all addresses.** 30 wrong passwords within 15 minutes (`AGENTCHAT_LOGIN_GLOBAL_LIMIT`, `0` turns it off) refuse every new sign-in from other devices for 15 minutes. Devices already signed in and this PC's window keep working. The per-address lock now counts IPv6 addresses per /64.
- `AGENTCHAT_CLIENT_IP_HEADER` for proxies that give the visitor's address in another header.

### Docs

- New guide [Access from outside](docs/en/remote-access.md): how to choose between the same network, the Tailscale app, Tailscale Funnel and a NAS reverse proxy, and the setup steps for each. Tailscale is used through its official app, downloaded by the user; ACC Studio contains no Tailscale code.
- [Sign-in, outside access and the secret vault](docs/en/security.md), [environment variables and launch arguments](docs/en/settings-env.md), [installation and first setup](docs/en/getting-started.md) and the docs that point to them now match the new behaviour.

## 1.2.1 — 2026-12-10

### Fixed

- **Asking a model to pass the user's instruction to another model left a note instead.** When the user tells a model "tell that model (or that window) …", the model sends it with `send_to_conversation` and `as_user_instruction=true`. In that case the server did not look at whether the receiving model was working: to another model of the same conversation it answered "not working right now" even while that model worked, and to another conversation it started a separate new turn beside the running one. A model that was refused left a note (`leave_note`) instead. Now, if the receiving model is working, the instruction goes straight into its turn as `[사용자 지시 #번호]` ("user instruction #number"); the model follows it as the user's own and acknowledges it with `reply`. If the model is idle, the instruction starts its turn (also for another model of the same conversation).
- **Notes did not reach a model that was working.** A note left with `leave_note` was only written to the record and never put into the receiving model's running turn. Its next turn received only the record after that model's last answer, so notes and other models' answers that came while its turn ran were never shown to it. Now a working model gets the note at once as `[알림 · …]` ("note · …"), and the next turn receives the record from the start of the previous turn.
- The window-tools guidance and the tool descriptions the models get now say: when the user says "tell" or "pass it on", use `send_to_conversation` with `as_user_instruction=true`, not `leave_note`; `leave_note` is only for something to read that needs neither an answer nor an action.

### Docs

- Screenshots no longer carry red numbered circles or outlines (the owner's rule). The README's first picture and the four other numbered pictures of the screens, work record, backup and cluster docs were taken again without numbers, and their numbered legends became bullet lists. The screenshot tool (`scripts/docs-shots/capture.js`) refuses a shot with `marks`, and the rule is in [AGENTS.md](AGENTS.md).
- The `send_to_conversation`, `leave_note` and `reply` sections of [Window tools](docs/en/agent-tools.md) follow the new behaviour.

## 1.2.0 — 2026-12-10

### Added

- **Deleting a conversation.** A conversation row's **⋮** menu and **Conversation ▾** now end with **🗑 Delete conversation**. After a confirmation dialog with a red **Delete**, it removes what this window keeps of the conversation: the requests, answers and notes in the shared record (including the older record files split off from it), the **Changed files** record, the steps, the turn records in the work record DB, the per-conversation state such as name, pin, hide, role and project assignment, and attached files no other record uses. Each CLI's session files, the projects' file version history, the usage records, the daily digests and the backups stay. It is refused, with the reason, while the conversation has a turn running or waiting, an approval card waiting for an answer, a debate or a team run, or while a schedule or a team uses it. Models have no tool to delete a conversation. Details are in [Features 3.11](docs/en/features.md#311-deleting-a-conversation).

### Changed behaviour

- **Copy resume command is now Copy session ID.** In a card's **⋯** menu it now copies only `Claude session <ID>` (the same form for Codex and Antigravity), with no CLI command and no sentence after it. Use it to point another conversation or another model at that session. The window's tools find a conversation from the full ID of any of its sessions. To continue the session in a terminal, use **In terminal**.
- **Helper sessions look like the window's other lists and panels.** The sessions Codex starts by itself unfold one per row under **▶ n helper sessions** below the conversation row (a session started by a helper session is indented), and clicking a name opens its work log in the panel on the right instead of a dialog. The log shows one step per row with its time, like the **Steps** of an answer card, and reads again every 5 seconds while it is open.

### Documentation

- The documentation shows each screen as one picture in the dark theme. Only the pictures used where the docs explain the theme (such as "Phone width and the dark theme" in the screen guide) stay as a light and dark pair.
- The rule that every push changing behaviour, screens, settings or tools carries the matching change to the README, the detailed docs and the affected screenshots, in both languages and in the same push, is now written in [AGENTS.md](AGENTS.md) and the README. It holds without the owner having to ask.
- The detailed docs and screenshots were brought up to the features above (the delete conversation dialog, the helper session list and work log panel, a row's ⋮ menu, **Conversation ▾**, a card's ⋯ menu).

### Fixed

- The usage display listed Claude's Fable weekly limit twice, once under its internal name (`seven_day_overage_included`). It now shows once as **Fable · Weekly**, keeping the newer of the two figures. A limit type the code does not know is left out instead of being shown under its internal name.
- After a server restart, sessions that had been started fresh with a context pack lost the `turn_context` tool, and work-branch sessions lost their mark. Both now survive a restart.

## 1.1.0 — 2026-12-09

### Check these yourself

- **The default working folder is now your home folder.** If you start with `npm start` and have set neither ⚙ **When the window first opens** → **Working folder** nor the `AGENTS_DEFAULT_CWD` environment variable, the window now opens in your home folder (`%USERPROFILE%`) instead of a folder on the author's desktop that was written into the code. To work in another folder, enter it in ⚙ **Working folder** or pass `AGENTS_DEFAULT_CWD` when you start the server. Existing conversations keep using their own folder. The default folders of `npm run start:pc`, `npm run lab` and NAS Docker have not changed.
- **The server and the worker remove API billing variables.** Whichever way it is started, the server removes variables such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` and `CODEX_API_KEY` when it starts, and prints their names in the console. The worker (`npm run worker`) does the same. To use API keys on purpose, set `AGENTCHAT_ALLOW_API_KEYS=1`. The server cannot stop a CLI that is logged in with an API key, so check each CLI's login ([Billing caution](docs/en/operations.md#billing-cautions)).
- **Node.js 24 or later is required.** On an older version the server and the programs in `bin/` print the version they need and exit at once. `package.json` also says `>=24` under `engines`.
- **If you registered the MCP servers by hand outside the window, check the port.** The default port of `hooks/agentchat-mcp.js` and `hooks/approval-mcp.js` changed from 47831 to 47862. Turns started by the window always get the real port, so they are not affected. If you registered them by hand and run the server on a port other than 47862, set `AGENT_CHAT_PORT` to match.

### Commit credit

- Every commit keeps both the repository owner and the turn's model. By default the owner is the author and the model follows in a `Co-authored-by:` line. The co-author name carries the turn's model (for example `Claude Opus 5.5 <noreply@anthropic.com>`).
- Each user sets **Author** (you or the model), **Credit the model as co-author** and **Commit owner** in ⚙ **Commit credit**. The agent tool keys are `commit.author`, `commit.credit` and `commit.owner`; changing them shows an approval card even with the **Auto** permission.
- A commit-msg hook keeps the same order on commits a model makes by hand during a turn (`node scripts/install-git-hooks.js`). The full rules are in [projects.md](docs/en/projects.md#76-co-author-credit-co-authored-by).

### Screen text

- **Counts in the English window use the singular for 1**: **1 turn with changes**, **1 changed file**, **1 file**, **1 step**, **1 note**, **1 worker online**, **1 core** and so on (before, the plural was shown even for 1). The Korean window is unchanged.
- **English labels**: the pinned group of the conversation list is **Pinned** (the button stays **Pin**); the name field of the schedule and team editors is **Name** (it said **Rename**); the tool names on approval cards are **Change setting**, **Merge branch**, **Change context record** and **Work version · …** (they were shown in Korean).
- **📊 Usage** in the English window: smaller header text and cell padding, so the **Turns · tokens** table is no longer cut off and model names fit on one line.
- **Sign-in screen (password file method), both languages**: the field now just says **Password**, and a hint line under it says where the password is (**The password is the first line of the password file in the server folder.**). The **Depth limit** and **Times per turn** fields in ⚙ are wider, so **No limit** shows in full in both languages.
- **Public push check**: on the Korean screen, the kinds of findings (forbidden word, e-mail address, user folder path, public IP, IPv6 address, DDNS host) are now shown in Korean.
- **Backup status box**: in the English window, labels and values are separated by a colon (**This PC: Done**, **last point: …**, **full backup: every 7 days, 4 kept**, **vault key: Not created**).
- **Schedules**: the weekdays in the English list are separated by spaces (**Mon Tue Wed Thu Fri**).

### Documentation

- English editions of the detailed docs (`docs/en/`) were added. The Korean and English editions are paired by file name.
- The design docs moved to `docs/ko/design/` and `docs/en/design/` (work versions, turn context, work records by conversation), now in both languages.
- The NAS install guide was corrected against the code and now comes in both languages: [deploy/NAS-install-guide.md](deploy/NAS-install-guide.md) (Korean: `deploy/NAS-install-guide.ko.md`). It uses `deploy/docker-compose.yml` in place, creates the master key first, and no longer points to the closed `/versions/studio`.
- A check that the two editions match was added: `npm run docs:check` (structure, links, images, sync record, screen text against the UI dictionaries), `npm run docs:stamp` (record a pair after editing both editions) and `npm run docs:embed` (insert image blocks). The sync record is `docs/i18n-sync.json`.
- Screenshots are taken of the Korean and the English window, each in the light and the dark theme (`docs/images/<ko|en>/<light|dark>/`), with a screenshot catalog per language. How to take them is in [scripts/docs-shots/README.md](scripts/docs-shots/README.md).
- This changelog, a [contributing and issues guide](CONTRIBUTING.md) and rule files for coding agents (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) were added.

### Changed behaviour

- The default port is 47862 everywhere. The server's real default was already 47862, but the header comment of the server file, the notice on the backup page and the MCP servers' default said 47831. The backup page notice now shows the port the server actually listens on.
- The author's folder name was removed from the code. The first working folder is taken from ⚙ **Working folder**, then `AGENTS_DEFAULT_CWD`, then your home folder; a value that points to a folder that does not exist is skipped, with one line in the server console.
- The worker's usage text and error messages now give `npm run worker` (or `node bin/worker.js`) instead of the old file name `node start-worker.js`.
- Git ignores `.agentchat-project.json` in this repository. Auto-push still writes this file in each registered project folder and commits it there unless that repository ignores it.

### Fixed

- Auto-push no longer fails on files that git ignores. When only the files a turn changed were committed, git refused the command that asks which files are ignored, so the ignore list was always empty; a file listed in `.gitignore` among them made `git add`, and so the whole push, fail.
- The NAS Docker image no longer takes in the container's data. `.dockerignore` named only the old folders `nas-deploy/data/` and `nas-deploy/backups/`, and patterns such as `*.sqlite` matched only the top folder, so rebuilding after data existed could copy `deploy/data/` and `deploy/backups/` (records, DBs, the sign-in hash, the encrypted vault) into the image. Both folders, and such files in any folder, are now left out.

### Tests and CI

- `npm test` runs 17 core test files, with the duplicate entry removed and the launch-defaults test added (about 30 seconds, no model calls).
- `npm run test:all` was added. It runs every test suite one at a time and prints one line per suite with its result and time (about 7 minutes). Pick suites by group or part of a name, as in `-- window`; `-- --list` shows the list. Suites that need Chrome or jj, dolt and python are shown as SKIP when those are missing.
- `npm run check` now runs the bilingual docs check after the privacy check and the page check.
- GitHub Actions (`.github/workflows/ci.yml`) runs `npm ci`, `npm run check` and `npm test` on Windows with Node 24 for every push and pull request. `npm run test:all` runs only when started by hand from the Actions tab.

## 1.0.0 — 2026-12-09

- The first public release: Claude Code, Codex and the Antigravity CLI in one browser window, with a work record of each turn's request, instructions, tool results and changed files. It includes delegation between models, sending to several models at once, approval cards, automatic backups and an optional NAS and multi-device setup.
- It came with defaults that work on a single PC, a Korean documentation set, a Korean or English window, and a privacy check before pushing to a public repository.
- The license is Apache-2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)).
- The history from before going public (82 commits) was combined into the first commit. How the project grew from the first problem statement on 2026-11-04 to this release is in the [development history](docs/en/history.md).
