# Operations and troubleshooting

**English** | [한국어](../ko/operations.md)

> As of 2026-12-29 · v1.10.0

This document covers how to keep the server running, when to use **Apply live**, **Apply UI only** and **Restart server**, how the Claude CLI auto-update and the limit numbers are read, billing cautions, where to look at logs, a troubleshooting table, and how to run the tests. The repository has no autostart tool, so it describes the author's setup in general terms.

## Contents

- [Keeping the server running](#keeping-the-server-running)
- [Background tasks at startup](#background-tasks-at-startup)
- [Port check and exit codes](#port-check-and-exit-codes)
- [Apply live](#apply-live)
- [Restart server](#restart-server)
- [Claude CLI auto-update and model names](#claude-cli-auto-update-and-model-names)
- [How the subscription limit numbers are read](#how-the-subscription-limit-numbers-are-read)
- [Cost estimates in the usage tab](#cost-estimates-in-the-usage-tab)
- [Billing cautions](#billing-cautions)
- [Logs and state files](#logs-and-state-files)
- [Finding out why a turn failed](#finding-out-why-a-turn-failed)
- [Troubleshooting table](#troubleshooting-table)
- [Running the tests](#running-the-tests)
- [Files you must not commit](#files-you-must-not-commit)
- [Related documents](#related-documents)
- [Source code](#source-code)

## Keeping the server running

### What the repository has and does not have

- The repository has **no** tool that starts the server automatically or restarts it after it ends. `npm start` runs once in a terminal, and when the server ends, that is the end.
- The server side only has a hook for working with a loop. If the environment variable `AGENT_CHAT_LOOP_PID` holds the process ID of a watcher process and that process is alive, the server considers that "there is a loop" and accepts **Restart server**. After accepting, it exits with exit code 0 half a second later.
- There is no script in the repository that starts the `npm run worker` worker automatically either.

### The author's autostart loop

The author keeps a PowerShell script on the PC and starts it from Windows Startup ([environment.md](environment.md#keeping-the-server-running)). It works like this.

1. **Start:** at Windows sign-in, a vbs in the Startup folder starts the loop with PowerShell (`-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File …`) with the window hidden.
2. **Preventing duplicates:** it takes a named mutex (`Local\AgentChatAutostartLoop`). If another loop already holds it, it ends right away.
3. **Cleaning the environment:** it removes the API key environment variables (11 of them, such as `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `GEMINI_API_KEY`) and puts its own process ID in `AGENT_CHAT_LOOP_PID`.
4. **Waiting:** if there is no `node.exe` it checks again every 60 seconds, and if the server file is missing (the NAS drive is not connected yet) every 15 seconds. If it waits for the drive for more than 3 minutes, it tells you once with a Windows message box.
5. **Port check:** if something is already listening on the port (47831), it does not start the server and checks again every 10 seconds. In effect, if you started a server by hand, it waits until that one ends.
6. **Run:** it runs `node <server file> 47831 --lan --proxy` from the user folder. Standard output and errors go to `server.log` and `server.err`, and the previous five are kept as `.1` to `.5`.
7. **Watching:** every 5 seconds it checks whether the server has ended. If the server does not open the port within 120 seconds, it ends the server.
8. **Restarting:** if the server ended with exit code 0, at least 5 seconds after it started, the loop takes it as **Restart server** and starts it again 2 seconds later. For any other exit it counts the exits within 30 seconds and restarts after 10 seconds × that count (60 seconds at most). Three quick exits in a row are logged.
9. **Stopping:** when a `stop` file appears in the loop folder, it ends the server and the loop ends too. The author's stop script creates the `stop` file and ends the `node.exe` whose command line contains the server file name and the port.
10. **Log:** the loop's own record goes to `autostart.log` (moved to `autostart.old.log` past 1 MB).

### What to keep in mind if you build your own

- Before running the server, put the **process ID of a live watcher process** in `AGENT_CHAT_LOOP_PID`. Without it, **Restart server** is refused.
- Take exit code 0 as "please restart" and start it again right away. Exit code 3 means the port is already in use ([below](#port-check-and-exit-codes)), so do not restart immediately; leave a gap. Restart after other abnormal exits too, with growing gaps (to avoid an endless loop when the server dies right away from reading a file that is being saved).
- Make sure only one loop runs at a time.
- Check the port first. The server checks it too, but checking in the loop cuts needless runs and log lines.
- The server removes the API billing environment variables itself at startup ([Billing cautions](#billing-cautions)). To also remove variables not on the server's list (`ANTHROPIC_BASE_URL` and so on), remove them in the loop before starting the server.
- Capture the server's output to a file. The server does not write a log file of its own; it writes only to the console.
- Do not start the loop from a shell inside another app. According to the comments in the author's script, a loop started inside the Claude desktop app ends together with the app, so when the script notices that case it re-runs the Startup entry through Explorer and bows out. Also, files the app created under `%LOCALAPPDATA%` are sometimes not visible at Windows sign-in, so the loop folder is kept outside `AppData`.
- Windows PowerShell 5.1 may read a script without a BOM in the ANSI code page, so do not write Korean paths directly in the script (the author assembles them from code points).

## Background tasks at startup

`src/server/server-timers.js` registers timers as each service becomes ready. The table shows the default check times. Each service decides whether to refresh data or run work.

| Task | First run | Subsequent runs |
|---|---|---|
| Antigravity models | After 1.5 seconds if the executable exists | No repeats |
| Interrupted conversation cleanup | After 3 seconds if work remains | No repeats |
| Antigravity subscription limits | After 8 seconds | No repeats |
| Check for shared log rotation | After 10 seconds | Hourly from registration |
| Keep the event stream alive | After 15 seconds | Every 15 seconds |
| Check for scheduled jobs | After 15 seconds | Every 30 seconds from registration |
| Prune old snapshot references | After 20 seconds | No repeats |
| Check Claude subscription limits | After 1 minute | Every 30 minutes after the first check |
| Check Claude model names | After 90 seconds | Every 30 minutes after the first check |
| Check for Claude CLI updates | After 10 minutes | Every 10 minutes after the first check |

For example, the server checks for scheduled work at 15, 30 and 60 seconds. It checks Claude limits at 1, 31 and 61 minutes and fetches fresh values only when the previous reading is old enough. `CLAUDE_PROBE_START_MS` sets the initial delay for model discovery. `CLAUDE_UPDATE_CHECK_MS` sets the update check interval. Unless you set `CLAUDE_UPDATE_START_MS`, the first update check uses the same delay.

## Port check and exit codes

Before listening, the server tries to connect to `127.0.0.1:<port>`. If something answers within 2 seconds, it does not start. On Windows one process can hold `0.0.0.0:<port>` while another holds `127.0.0.1:<port>`, so without this check two servers would write the same state files.

The console messages are in Korean only.

| Situation | Console message | Exit code |
|---|---|---|
| A server is already running on the same port on this PC | `이 PC에서 이미 <포트> 포트로 서버가 돌고 있어 새로 띄우지 않습니다. …` ("a server is already running on port <port> on this PC, so a new one is not started") | 3 |
| Another program is using the port (`EADDRINUSE`) | `포트 <포트> 을 이미 다른 프로그램이 쓰고 있어 서버를 띄우지 못했습니다.` ("another program is already using port <port>, so the server could not start") | 3 |
| Any other listen error | `서버 오류: …` ("server error: …") | 1 |
| **Restart server** was accepted | `페이지에서 다시 시작을 요청해 서버를 끕니다` ("the page asked for a restart, stopping the server") | 0 |

## Apply live

If a new conversation is waiting for capacity, open **Concurrency settings** on its card and raise the limit or choose **Unlimited**. This takes effect without a restart. Requests still wait for earlier turns in the same session or a Claude CLI update. [Concurrency settings](settings.md)

For app-managed standalone servers, use [Desktop settings → Updates](desktop.md#web-and-windows-app-updates). A fresh install of Desktop 0.6.2 runs server 1.10.0 from the first launch. The app applies compatible changes immediately and stages host changes for the next start. The Access panel hides source update buttons while the app manages updates.

Desktop 0.6.0 and 0.6.1 still receive stable web releases. Starting with server 1.10.0, these apps stage subsequent updates for a normal startup because they cannot restore the boot selection after a live rollback. Even on 0.6.2, the first switch from the bundled server to a web release requires a normal start if their startup code or hooks differ. The current window stays in use until the server supports the features the new window requires.

**When upgrading a server running from source** to 1.10.0, let running and queued work finish and [restart once](#restart-server). After that, use the steps below to apply compatible changes while work continues.

When the server runs from a boot copy, it still finds jj and Dolt in `tools/bin` and reads the initial project list from `projects.local.json` in the installation folder. The paths set in `AGENTCHAT_TOOLS_DIR` and `AGENTCHAT_PROJECTS_SEED` take precedence. Docker builds exclude temporary `.acc-host-*` copies in the installation folder.

A visible window on the server PC checks the installed `package.json` about once a minute. A different version or a previous rejection prompts the server to check the files. Windows share the result. A pending local change or refresh takes priority. If you edited files without changing the version, check manually with **Access → Apply live** or the API below.

- Choose **Apply live** and confirm to validate the current files again. If files are incomplete or a rate is invalid, the running code stays in use. Correct the files and try again.
- [**Apply UI only**](../images/en/dark/chat-update-window.png) loads compatible chat files while leaving the running server code in place. You can also choose it in **Access**. Choose **⟳ Refresh** in each window to use the new UI and retain drafts and attachments. Apply the server changes separately.
- **Restart server** appears for changes the running process cannot load. The banner stays if work is in progress or the autostart loop is missing. Refreshing the window alone leaves the server version unchanged.
- **⟳ Refresh** appears when the server has applied an update and the window still has an older build. The first check also catches updates that arrived just after the page loaded. Remote windows show only this button.

When Web and Desktop share a server, the **running server** calculates both cost estimates. If Astra still shows **Cannot convert**, check `version` in the API below. Once a server with Astra rates is running, reopen Usage to include past records.

### Which changes qualify?

| Change | How to apply it |
|---|---|
| Chat HTML, scripts, styles and English UI translations | For compatible files, choose Apply UI only or Apply live, then refresh each window. |
| `server-generation.js` and request and turn modules registered as replaceable at startup, plus server translations | Apply live for incoming requests and turns starting for the first time. |
| Price changes in `src/server/usage-rates.js` after starting on 1.9.2 | Apply live and reopen Usage to recalculate costs with the new rates. The original records stay intact. |
| Host startup and generation switching, sign-in infrastructure, ports, session storage, scheduled timers, database, launchers, hooks, extension files or package dependencies | Restart normally after work finishes. |
| Environment variables, installed packages themselves and local configuration | Outside the live update checks. Update those components separately and restart as needed. |


Running turns finish with the code they started with. Turns already in the queue take the code in effect **when they start**. Requests continue while the server checks the update. A second update or restart must wait for that check to finish. The port and process ID (PID) stay the same. Approval cards, event streams, terminals and browser tabs stay open. Conversation and model concurrency limits still apply.

### Applying and verifying a change

1. Back up the previous files. Copy the complete, trusted release into the **running installation** before applying it. This code runs with the server’s privileges.
2. On the server PC, choose **Apply live** in the banner or in **Tools ▾ → Access** and confirm. With password file mode and remote access off, **Access** is hidden. Use the banner or the local API below.
3. Check `generation` and `version` under the same PID with `GET /api/reload`. A UI-only change advances `windowGeneration` and leaves the server generation unchanged. Identical files return `changed: false`.

Run this example in PowerShell on the server PC. Adjust the address if you changed the default port. The first three lines only read status. The last line applies the update.

```powershell
$uri = 'http://127.0.0.1:47862/api/reload'
$headers = @{ 'X-Agent-Chat' = '1' }
Invoke-RestMethod -Uri $uri -Headers $headers
Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -ContentType 'application/json' -Body '{}'
```

Both requests require window authentication, an origin check and `X-Agent-Chat: 1` on the server PC. To apply only the UI, replace `-Uri $uri` in the last line with `-Uri "$uri/window"`. Both POST routes take an empty JSON object `{}`.

In `GET /api/reload`, `build` identifies the last full build and `draining` counts turns still using earlier generations. `windowVersion` reports the package version read with the UI files, or `null` if unknown. If `enabled` is false, the server could not verify its baseline at startup.

`GET /api/reload?check=1` also returns `pending` without applying anything. A value of `null` means there is no action to show. Otherwise `action` is `apply`, `window`, `restart` or `retry`, with the installed version when available.

- **409 managed** — Use the update manager in Desktop settings for standalone mode.
- **409** — For `window_incompatible`, the current UI stays in use. Retry if another update or restart is in progress or the files changed during verification. For `restart_required`, restart normally when work has finished. The server never forces an exit or starts an automatic restart on rejection.
- **422** — Reading files, parsing code, validating translations or building handlers failed. Check the server log, correct the files and apply again.

A UI-only update checks the compatibility marker, syntax, translations and responses for the [chat files](../../src/server/page-assets.js) and compares the files again. It skips server modules and the lockfile. A full update also compares program files under `src`, `web`, `bin`, `hooks` and `chrome-extension`, package metadata and the lockfile. The server prepares new code in the same process with the same port and stores, then switches after response checks pass.

**Automatic recovery** — If the post-switch probe fails or the server detects an internal fault in a new request or turn handler, it switches back one generation. If the UI fails its check after a UI-only update, the previous UI returns and the server generation stays the same. Ordinary model refusals, limits and cancellations do not trigger recovery. Requests and model calls are never replayed. Started turns and stored data keep their state.

Check `rollback` in `GET /api/reload`. The field `window: true` indicates a UI-only recovery. If `recovery: true` appears, check the installation folder or the Desktop boot selection before restarting. Use your backup to restore files copied by hand. This mechanism cannot recover from process exit or damaged data.

## Restart server

### Where it is

- It is the **Restart server** button at the bottom of the **Tools ▾** → **Access** panel.
- The button shows only when all of these conditions hold.
  - It is **a window opened on this PC** (other devices do not have this button, and requests from them are refused with 403).
  - The server runs with `--lan`, `--proxy` or `--tunnel-port`. In password file mode, **Access** stays hidden if all three are off.
  - The sign-in method is the **password file method**. The **Access** panel of the hash method has no such button.
- So if you started `npm start` without arguments, or you use the hash method, you cannot restart from the screen. In that case stop the server in the terminal and start it again.

<p align="center">
  <img src="../images/en/dark/chat-panel-access.png" alt="The Access panel in a window on this PC (password file method, server started in proxy mode)" width="464">
</p>

*It shows the password, the number of signed-in devices, **Make a new password (signs out every device)**, **Apply live**, **Apply UI only** and **Restart server**. Started with `--lan`, it also shows a line with the local network addresses.*

### When you press it

1. It asks once more: "Restart the server? It is refused while work is in progress."
2. The server checks the conditions below. If any applies, it refuses with 409 and shows the reason in a notice.
3. If it passes, it shows "Stopping the server. The auto-start loop brings it back with the new code in a few seconds." and exits with exit code 0 half a second later. That window reloads itself 15 seconds later.
4. From the moment it accepts until it exits, incoming requests do not start new work and are answered with 503 ("The server is restarting. Try again in a few seconds"). Scheduled jobs do not start in that time either.

### Conditions that refuse it (409)

| Condition | Refusal message |
|---|---|
| A turn is running or waiting | Restart after the running work finishes |
| A debate is waiting for the next speech | A debate is in progress (waiting for the next speech). Restart after it ends or is stopped |
| A team task is waiting for the next step | A team task is in progress (waiting for the next step). Restart after it ends or is stopped |
| An auto review is about to start (for 5 seconds after an answer ends) | An auto review is about to start. Restart after it finishes |
| Files are being reverted from a snapshot | Reverting files. Restart after it finishes |
| A conversation summary is being made | Summarizing a conversation. Restart after it finishes |
| The daily digest is being written | Writing the daily digest. Restart after it finishes |
| An immediate backup and verification is running | Backup and verification in progress |
| A backup or restore job is running | Backup or restore in progress |
| The Claude CLI is being updated | Updating Claude CLI |
| A command a model ran in a side pane terminal is still running | A command a model ran in a terminal has not finished (…). Restart once it ends, or end it in the side pane first |
| A syntax error in `live-view.js` or a module on the checklist | The saved … has a syntax error, so the server was not restarted. … |
| There is no autostart loop | The auto-start loop is not running, so the server would not come back if stopped now. … |

The `busy` field of `GET /api/meta` identifies work that would be interrupted. It is empty when idle. The server runs `node --check` on `live-view.js` first and then on each module in [`CHECKED_MODULES`](../../src/server/restart-guard.js) in order. A syntax error names the first file that failed. It also checks the browser, Chrome channel and extension download modules. This check excludes unlisted modules and page files.

`npm test` checks that the list includes the extracted modules. It also follows static relative imports to detect server modules that load `live-view.js` or depend on themselves through other files.

### When there is no loop

- The button is refused with the last message in the table above. The message goes on: "Start the loop first with “`acc-studio-autostart.vbs`” in Startup, then press again". That file exists only on the author's PC and is not in the repository.
- Through the server API, sending `POST /api/restart` with `{"force":true}` from this PC stops the server even without a loop. The answer then is "Stopping the server. There is no auto-start loop, so start it again yourself." The button on screen does not send this value. A syntax error and running work cannot be overridden even with `force`.

### The screen after a restart

- While the server is down, "Cannot reach the server. It resumes automatically once reconnected." appears at the top of open windows.
- When the server is back, the window reconnects through the lookup it does about every 2 seconds.
- Side pane: shells you opened end, and their tab says **This terminal has ended: the server restarted or the terminal was closed.** (open shells do not block a restart). The browser tab list is gone; only the sign-ins in its own profile stay. File tabs come back as they were ([Side pane](side-pane.md#reloading-and-restarting-the-server)).
- If the server build has changed since the window opened, **⟳ Refresh** appears at the top. It keeps your draft, conversation and recipient. A hidden tab reloads on its own when there is no active turn and the panel is closed.
- The button's description says "The autostart loop brings the server back within 10 seconds". The actual time depends on the loop (the author's loop restarts it about 2 seconds later).

### Restarting when things are quiet

For a full restart, an external helper can poll `busy` from `GET /api/meta` (header `X-Agent-Chat: 1`) every 10 seconds. After 60 continuously idle seconds it sends `POST /api/restart` (same header, body `{}`). If a new job blocks it, the helper waits again. The helper sets its own timeout. The server does not queue a restart automatically.

## Claude CLI auto-update and model names

### Auto-update

- In a window that only uses `claude -p`, the CLI does not update itself. Before this feature, the author's window stayed on 2.1.318 from 2026-11-04 to 12-08.
- From 10 minutes after startup, the server checks every 10 minutes and runs `claude update` when 24 hours have passed since the last attempt and **no work is running or waiting**. It waits up to 10 minutes.
- A Claude turn that comes in during the update waits on its waiting card with "starts after the Claude CLI update finishes". **Restart server** is refused.
- The result is kept in `claudeCli` of `GET /api/meta`: `version`, `updated` (`from`, `to`, `at`), `updateError`, `updateAt`. It is also saved in `claude-models.json` in the state folder.
- To turn it off, set the server environment variable `CLAUDE_AUTO_UPDATE=0`.
- If there is no executable at the `CLAUDE_BIN` location, it does not run ([getting-started.md](getting-started.md#model-clis-at-least-one)).

### Reading model names

- The Claude models **Fable**, **Opus**, **Sonnet** and **Haiku** in the picker are aliases. Which model each resolves to is decided by the installed CLI version (for example, `fable` is Fable 5.1 in 2.1.318 and Fable 5.2 from 2.1.321).
- [Lead mode](lead-mode.md) reads names, resolved aliases and `supportedEffortLevels` from Claude’s `initialize` control response without submitting a user prompt. Codex provides `supportedReasoningEfforts` per model in `model/list`. Antigravity provides full IDs via `agy models`. New entries in those formats appear in both modes without a code change. The server queries the CLIs in parallel and shares each pending query with concurrent requests.
- From 90 seconds after startup, the server runs `claude -p /cost --model <alias>` once per alias, reads the actual model written on the first line, and shows it like **Opus 5.5**. **Default** gets the model the CLI picks by itself appended. This command does not call a model (the code comments note this was checked on 2.1.318 and 2.1.339).
- An alias that failed is read again 30 minutes later. The first line of a Claude turn also updates it. If the executable's size or modification time changes, the values read are dropped and read again.
- If the CLI ever starts spending tokens on this command, the server records that usage in the usage record as kind `limits` and does not read it again for that build.

## How the subscription limit numbers are read

The limit display at the right of the header (click it for the **Usage** panel) shows the usage of the 5-hour window and the weekly window for each model. Each number is "the value that tool last reported". The server does not spend model turns to find out the limits.

| Model | Where it is read from | When it is refreshed | How old the value can be |
|---|---|---|---|
| Claude | ① limit events sent by Claude turns run in the window ② the values the Claude CLI writes to `~/.claude.json` (or `CLAUDE_CONFIG_DIR`) (read at most once a minute; Claude Code in a terminal also updates these values) ③ `claude -p /usage` (no model call) when those values are old | Opening the usage panel (`/api/usage`) re-reads values older than 10 minutes. Even without opening the panel, it re-reads values older than 6 hours 1 minute after startup and every 30 minutes after that. On failure it tries again 30 minutes later | About 10 minutes while you are watching the panel, a little over 6 hours when nobody is |
| Codex | Live readings from local or worker turns and up to eight recent `rollout-*.jsonl` files in `~/.codex/sessions` | Turn events apply immediately. Usage requests check the last 400 KiB of each file for a newer reading at most once a minute | As old as the last reading Codex reported |
| Antigravity | `agy -p /usage` reports the percentage remaining. Usage is 100 minus that percentage | The startup check runs after 8 seconds regardless of the previous check time. Turn completion and usage requests respect a 10-minute interval. A check in progress prevents a second launch | About 10 minutes, longer if you neither open the panel nor use Antigravity |

What the display means:

- **A number %** — the usage of that window. Hover over it to see when it was recorded.
- **—** — the window's reset time has passed, so the number held is from a window that has already ended. It shows like this until a new value arrives.
- **A faded number** — a value recorded more than 26 hours ago.
- **None** — that plan does not have that window (5-hour or weekly).
- The usage panel also shows Codex's plan name and credit balance, whether Claude is using extra usage, and whether the last Claude limit check failed.
- **Claude's window names** — **5-hour** and **Weekly** count all models together; a row with a model name, such as **Fable · Weekly**, is a weekly window that counts that model on its own (it shows in the usage panel, not in the header badge). A turn's limit event names the same window by Claude Code's internal name (such as `seven_day_overage_included`, at present Fable's weekly window); the server files it under the name `/usage` uses, so one window is one row and the newer value stays. A window under an internal name the server does not know is not shown.

The limit values are saved in `usage-limits.json` in the state folder and survive a server restart.

Delegation is declined if any applicable window has no more quota left than the configured reserve. For example, with a 10% weekly reserve, exactly 10% remaining still blocks delegation. Once the reset time has passed, that reading no longer blocks delegation.

## Usage retention

- Each turn that reports usage adds a line to `usage.jsonl` in the state folder. Entries do not expire with age or when a chat is removed from the list.
- Starting with server 1.9.5, `usage-codex-children.jsonl` also keeps measurements for Codex helper threads whose parent session has usage on this server. It contains only a hash of the individual thread ID, timestamp, model and token counts. Threads that share a parent remain distinct.
- The server collects measurements at startup, after a Codex turn and during session discovery. It attributes the first total to the last recorded day, then counts only increases. Duplicate or regressing counters add nothing. Files removed before the first observation cannot be reconstructed.
- Both files are included in [chat record backups](backup.md). Keep them together when moving the server. Expiring backup copies does not shorten the history on the running server.

## Cost estimates in the usage tab

The amounts in the **Usage** panel are not actual charges but an estimate of "what the same tokens would have cost on the API".

- **Claude** uses the increase in the CLI session total (`total_cost_usd`) since the preceding record in that session. For an opening record or a reset, ACC Studio estimates the cost of the main conversation and side calls from their tokens. If the reported total exceeds 1.5 times that estimate plus $0.05, ACC Studio uses the estimate. When API time and every token count are explicitly zero and there are no side calls, the balance only sets the baseline for the next turn. ACC Studio applies the five-minute rate to cache writes marked as such and the one-hour rate to the remaining writes. The cost of side calls moves from the main row to **Subagents etc.** so the total counts it once.
- **Subagents etc. and helper threads:** the tokens a Claude turn used outside its main conversation are the per-model usage the CLI gives at the end of the turn (`model_usage_since_last_result`) less the main conversation's own usage (`usage`), kept as `sub` in the ledger. For each Codex helper thread the server reads the cumulative counters (`total_token_usage` in `token_count`) and applies the model’s rates.
- **Codex (GPT)** includes cache reads and writes in input. The ledger subtracts reads, then the estimate separates writes from ordinary input. Each write counts once in the displayed input. Estimates exclude tool fees and speed-tier adjustments.
- **Antigravity:** it already reports plain input and cache reads separately, so the cache is not subtracted from the input. Entries before 2026-12-08 often have an input of 0 (the cache was subtracted once more back then). Gemini models use Gemini rates, and Claude models reached through Antigravity use Claude rates.
- A Claude CLI balance can include charges for tools such as web search. Token estimates add no separate tool fees. Totals exclude turns with neither a usable amount nor an applicable rate.
- The period in **Usage** controls token totals, breakdowns by tool, model and day, subagents and estimated costs. Unpriced turns still count toward tokens. The subscription limits, comparison table and seven-day estimates above the date controls stay independent of the selected dates. Antigravity shows each effort count on the same model row.
- `GET /api/usage?from=2026-12-01&to=2026-12-07` covers December 1 at midnight through the instant before December 8 at midnight in Korea. The response gives dates and duration in `range` and subtotals in `totals.selected`. The existing `days=7` includes today. The `period` options are `yesterday`, `month`, `previous` and `all`. Combining selectors, omitting an endpoint or using a future date returns HTTP 400.
- When first upgrading to **1.9.3**, restart the server once after all work finishes to load the updated usage calculations. Existing usage records stay intact.

**Claude 5.6 and Gemini Orchestrator** use the following reference prices in US dollars per million tokens. Rates were checked on December 28, 2026 against [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), the [Gemini API](https://ai.google.dev/gemini-api/docs/pricing) and [Google Cloud’s global Argon rates](https://cloud.google.com/model-garden/pricing).

| Model | Ordinary input | Cache read | Cache write, 5 min / 1 hr | Output |
|---|---:|---:|---:|---:|
| Claude Opus 5.6 | $4 | $0.20 | $5 / $8 | $20 |
| Claude Sonnet 5.6 | $2 | $0.10 | $2.50 / $4 | $10 |
| Orchestrator (Neon) | $3 | $0.15 | — | $15 |
| Orchestrator (Carbon) | $4 | $0.20 | — | $20 |
| Orchestrator (Argon) | $4 | $0.20 | — | $20 |

[Orchestrator](https://antigravity.google/docs/models/) uses different models for planning and execution. Antigravity reports their tokens together, so ACC Studio applies the selected planner’s rate once to the combined usage. `gemini-pro-orchestrator` maps to Carbon, and the `-neon` and `-argon` suffixes select Neon and Argon. The estimate can differ from pricing each call separately depending on how much work the executor did. ACC Studio adds no extra execution fee or unreported cache writes.

For example, suppose the first Opus 5.6 record includes a previous balance and shows $121.36. If the main conversation used $0.40 in tokens and the subagents used $0.96, the total for the turn is $1.36. The next turn uses the original $121.36 as the baseline for the increase. ACC Studio recalculates earlier records when you open the report and preserves the original cumulative amounts.

For **GPT-6.3 Astra**, ACC Studio uses [OpenAI standard text rates](https://developers.openai.com/api/docs/models/gpt-6.3-astra), checked on 2026-12-15. Prices are in US dollars per million tokens.

| Input tokens per request | Ordinary input | Cache read | Cache write (30 min) | Output |
|---|---:|---:|---:|---:|
| Up to 272,000 | $8 | $0.40 | $10 | $40 |
| Over 272,000 | $16 | $0.80 | $20 | $60 |

A request with 8,000 ordinary input tokens, 20,000 cache reads, 2,000 cache writes and 500 output tokens costs an estimated $0.112. The window rounds this to $0.11 and shows 30,000 input tokens.

When the Codex app server reports individual calls, the total input for each call, including cache reads and writes, determines its rate. In a turn with several calls, the long rate applies only to long calls. Starting with 1.9.1, `long_context` in `usage.jsonl` stores their token subtotals. This field contains no prompt text.

Older records without a breakdown, `codex exec` aggregates and cumulative helper-thread totals use the short rate. The server calculates the estimate when you open the report, leaving the original records intact. Codex records lack a retention interval, so the estimate assumes [30-minute cache writes](https://developers.openai.com/api/docs/guides/prompt-caching). Long calls or 12-hour writes in these totals may make the estimate too low. Other GPT models retain their existing reference rates.

Reference rates live in `apiRates`, `longAstraRates` and `claudeRates` in `src/server/usage-rates.js`. The table needs updating when providers change their prices.

## Billing cautions

### What was built so that only subscription sign-ins are used

- Models are called only through each CLI, using the CLI's sign-in as it is.
- **Removing the API billing environment variables:** whichever way the server is started (`npm start`, `npm run start:pc`, `npm run lab`, NAS Docker, running `live-view.js` directly), it removes the 16 variables below from its own environment at startup. The worker (`npm run worker`) removes the same variables when it starts. So the CLIs the server or the worker starts do not inherit them. The list holds only the names confirmed in each CLI's official documentation as "if present, billing goes to an API account instead of the subscription" (`BILLING_ENV` in `src/server/launch-guard.js`).
  - OpenAI and Codex: `OPENAI_API_KEY`, `CODEX_API_KEY`
  - Anthropic and Claude Code keys and tokens: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_AWS_API_KEY`, `ANTHROPIC_FOUNDRY_API_KEY`, `ANTHROPIC_FOUNDRY_AUTH_TOKEN`, `AWS_BEARER_TOKEN_BEDROCK`
  - Claude Code cloud provider switches: `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_MANTLE`
  - Google and Gemini: `GEMINI_API_KEY`, `GOOGLE_API_KEY`
- When it removed something, it writes one line with the names only to the server console (never the values): `[ACC Studio] CLI가 구독 대신 API로 과금되지 않게 환경변수를 지웠습니다: OPENAI_API_KEY, … (그대로 쓰려면 AGENTCHAT_ALLOW_API_KEYS=1)` ("removed environment variables so the CLIs are not billed on the API instead of the subscription: …; to keep them, AGENTCHAT_ALLOW_API_KEYS=1"; the line is in Korean only). When there is nothing to remove, it writes nothing.
- If you want to run on API keys, give `AGENTCHAT_ALLOW_API_KEYS=1` when starting the server. Then nothing is removed.
- Subscription sign-in tokens (`CLAUDE_CODE_OAUTH_TOKEN`, `CODEX_ACCESS_TOKEN`) and the Google settings for Vertex (`GOOGLE_CLOUD_PROJECT` and others) are not removed. On top of the server's list, the author's autostart loop also removes `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `AZURE_OPENAI_API_KEY`.
- **Blocking paid Antigravity credits:** the Antigravity CLI spends paid credits only when **Use AI Credits** is on. If `useG1Credits` in `~/.gemini/antigravity-cli/settings.json` or `userSettings.useAiCredits` in `~/.gemini/config/config.json` is on, the server does not run the Antigravity turn and ends it with "Not run because “Use AI Credits” is on in Antigravity settings. …". It also passes `useG1Credits: false` to the CLI on every turn.
  - The environment variable that lifts this block is `AGY_ALLOW_CREDITS=1`. With it on, turns run with the credit setting on, and the turn gets the note "Note: running with “Use AI Credits” on (AGY_ALLOW_CREDITS=1). Paid credits may be used once the subscription limit is exceeded."
- **Quota checks** apply when the lead assigns work. Models at or below the configured five-hour or weekly reserve, including exhausted quotas, are excluded.
- If `claude -p /usage` reports a model turn or token use, the server records it under `limits` and waits at least 24 hours between checks with that command until the server restarts. If the model name check (`claude -p /cost`) reports a turn or token use, the server records it and stops probing that CLI build.
- The window size behind context usage is read by running `claude -p /context --model <model>` without a session. The server saves the window size and reuses it. The check normally makes no model call. If it reports any turns, cost or token use, the server logs that check as `limits` and restricts future checks to once a day ([settings.md](settings.md#2-2-context-usage)).

### What you need to check yourself

- **The server cannot block an API key sign-in saved in a CLI.** The server only removes environment variables. In the following cases a CLI may be billed at API rates instead of the subscription.
  - You saved a key in Codex with `codex login --with-api-key`. Check with `codex login status`.
  - You signed in to Claude Code with a Console (API) account through `/login`. Check with `/status`. The `apiKeyHelper` or the `env` block in Claude Code's settings files can also put back a key the server removed.
  - You saved API key authentication in Antigravity. Which environment variables and saved values the Antigravity CLI (`agy`) reads has not been confirmed.
- **Each CLI's own settings** (Claude's extra usage, Codex credits and so on) are not changed by this program. The usage panel shows the Codex credit balance and Claude's "using extra usage", but does not block anything.
- **Ultracode:** turning on the composer's ↯ **Ultracode** button makes Claude run several agents and use a lot of the limit. While it is on, the button is filled with Claude's colour.
- **Automatic titles:** **Name untitled chats** in ⚙ Settings calls Haiku once per conversation.

## Logs and state files

| What | Where |
|---|---|
| Server log | The server's standard output and errors. With `npm start`, that terminal; in the author's setup, `server.log` and `server.err` in the loop folder |
| Conversation record | `<data>\handoff\handoff.jsonl`. Past 30 MB it is split into `handoff-<date>-<time>.jsonl` |
| State folder | `<data>\handoff\state\` |
| ⚙ settings, conversation names, pins, hides, schedules, tombstones of deleted conversations and so on | `webchat-sessions.json` in the state folder |
| Usage per turn | `usage.jsonl` in the state folder (one line per usage report, including `ok`) |
| Codex helper thread usage | `usage-codex-children.jsonl` in the state folder (counters per thread) |
| Subscription limits | `usage-limits.json` in the state folder |
| Snapshot list | `snapshots.json` in the state folder |
| Claude model names and update history | `claude-models.json` in the state folder |
| Context window per model (what context usage divides by) | `context-windows.json` in the state folder |
| A turn's steps (tool call steps) | `steps\<job number>.jsonl` in the state folder |
| Signed-in devices | `webchat-logins.json` in the state folder |
| Project map the hooks use | `project-map.json` in the state folder |
| Report of corrections to past records | `records-migration-report.md` in the state folder (once, the first time) |
| Turns the hooks discarded without recording | `<data>\handoff\skipped.log` |
| Attachments | `<data>\handoff\uploads\<date>\` |

When the server starts, it prints the actual paths to the console (the record file, the three CLI executables, the default folder). While it runs, you can also see them in `log`, `bins` and `defaultCwd` of `GET http://127.0.0.1:<port>/api/meta`.

## Uploading large files

After updating the server, click **⟳ Refresh** in any open window. Older windows use `/api/upload` and send the entire file in one JSON request, which can be rejected for large files. The updated composer sends up to 1 MiB per request and imposes no limit on file size or count. For remote connections, check that any proxy accepts each request.

The server stages transfers in `handoff/uploads.pending`. Only complete files move to `handoff/uploads`. The server removes a partial file on cancellation or after ten minutes waiting for the next piece. If refreshing or losing the connection interrupts a transfer, select the file again. Allow space for the original and for copies in work history. Each model still has its own input limits and supported formats.

## Finding out why a turn failed

1. Look at **the turn card's mark and error message**. A grey **■ Stopped** is a turn someone stopped (the user, a new request that took over, a cancel while waiting); it is not a failure. A red **✕ Failed** is an error or a timeout, and the card gets a reason line. The server passes on the CLI's error as it is and, in cases it knows, adds how to fix it (for example, an expired Claude sign-in). How the turn ended is kept in `end` of `job.done` and of the step record ([how-it-works.md](how-it-works.md#5-what-follows-the-end-of-a-turn)). To send the same request again, use the card's **⋯** → **Reuse the same request**.
2. Open **Steps**. A turn card's steps show what each tool call did and where it was denied or failed (`steps\` in the state folder).
3. Look at **the server console**. HTTP handling errors are printed as `HTTP 요청 처리 오류:` ("HTTP request handling error:").
4. In **the usage record** (`usage.jsonl`), check whether that turn's `ok` is `false` and whether the model and time match.
5. Run **the CLI directly** in the same folder. Check the sign-in (`claude auth status`, `codex login status`) and the version.

### Search and session recovery

Each search process opens the history database read-only. A temporary in-memory index links short searches to the relevant entries. Short searches across all conversations scan once. Longer queries use the existing trigram index. Identical requests with the same scope and visibility share one search. Results expire after 2.5 seconds or when the database changes. The server logs event loop delays of 250 ms or more to standard error at most once every ten seconds. These diagnostics omit search terms and conversation content.

Recovery from a writer lock runs only before dispatch in an ordinary local Codex `app-server` conversation. ACC leaves the original session and lock untouched and displays a notice when switching sessions. Running tools and internal state outside the saved history stay in the old session. ACC never automatically replays a dispatched request.

## Troubleshooting table

| Symptom | Cause | Fix |
|---|---|---|
| Conversation search is slow or the queue is full. | Two search processes can run at once and up to eight requests can wait. | Narrow the scope and try again. Each search stops after five seconds including queue time. Check `[ACC] turn search timeout` and `[ACC] event-loop delay` on the server’s standard error stream for timestamps and counts of active and queued searches. |
| Codex reports `already has an active writer`. | Another window has the session open. | ACC retries the original session first. If the last turn completed and saved history is available, ACC links a new session to the conversation and sends the current request with recent history. It waits briefly for active work. If still busy or uncertain, it leaves the request unsent. Check the original window before resending. |
| Codex reports `no rollout found for thread id …` in one conversation | The run used `--ephemeral` or the session file is gone. | If the local `app-server` confirms the exact session is missing before a chat or lead turn starts, ACC Studio links a new session, supplies the recent saved history and sends only the current request. Later turns resume that session. The original internal state is lost. Recovery requires saved history and does not apply to sign-in errors, workers, teams, debates, relays, forks or workspace tasks. |
| Every Claude turn fails at once, and the error has "The Claude CLI sign-in on this PC has expired" added | The Claude CLI sign-in expired. The server adds this hint when the error contains `Failed to authenticate`, `OAuth session expired`, `not logged in`, `Please run /login` or `Invalid API key` | `claude auth login` in a terminal. Check with `claude auth status`. Typing it in the side pane's **Files ▾** → **New tab** → **New terminal** works too (it uses the server's `CLAUDE_CONFIG_DIR`) |
| **New terminal** is missing under **New tab** in the side pane's **Files ▾** | This PC has no way to start a terminal (neither `node-pty` nor the Codex CLI), or the window is on another device that may not type | `npm install node-pty` and restart the server, or install the Codex CLI. Check `terminal.on` and `provider` in `/api/meta`. On another device, allow it in ⚙ → **Side pane** in a window on this PC |
| **New browser tab** is missing | This PC has neither Chrome nor Chromium, or `AGENTCHAT_BROWSER=off` | Install Chrome or Chromium, or put the program's path in `AGENTCHAT_BROWSER_BIN`, and restart the server. Check `browser.available` in `/api/meta` |
| **Connect a Chrome tab** is missing or no conversation is found | Remote control is off or the ACC address, profile or version differs | Check Chrome and the remote control setting on the server PC. With PC version 1.9.18 and extension 1.5.2, restart the server when idle and reload the extension at `chrome://extensions`. Sign in at the registered ACC address in the same profile and [enable auto-connect](side-pane.md#connect-a-chrome-tab). Choose a conversation and select **Check again** |
| The icon opens a separate window | An older extension is running | Use Chrome 116 or later. Update the original folder and reload **ACC Studio for Chrome** in `chrome://extensions`. Check for **1.5.2**, then refresh the ACC tab |
| **Gemini Web** stays disconnected | Extension version, address, sign-in or site access differs | Follow [setup](side-pane.md#gemini-web) in the same Chrome profile. Register the ACC address, connect all conversations on the Gemini tab, sign in on both sites and keep the signed-in ACC tab open. You may close the popup |
| A previous Gemini chat will not open | Changed account or profile, or deleted chat | Check the original profile and Google account. Choose **Fresh Gemini chat** to start over for just this conversation |
| A question from another device or model is waiting for Chrome | Auto-approval is off, the request predates the change or the link is for one tab | Click the numbered ACC icon on the main PC to review the question. To send future questions directly, connect all conversations, select **Auto-approve questions from other devices and models** and sign in remotely over HTTPS |
| **Gemini Web** did not save the reply | Sign-in, a draft, attachments, interruption, timeout or a Google page change | Check the Gemini tab first. If the reply exists, copy it and save it manually. Keep both tabs open |
| A Chrome conversation is in use or permission prompts keep appearing | An existing tab or code is active, or Safe has a one-time grant | Disconnect in the side pane and click the icon on the tab to share. In Safe, choose the permission scope you need in the extension popup |
| On a phone you cannot type into a side pane terminal, and **View only · …** shows | Other devices only watch by default | ⚙ → **Side pane** → **Allow terminal input from other devices** in a window on this PC (for the browser, **Allow driving the browser from other devices**). It is the same as letting that device run commands on this PC, so keep it on only while you need it |
| The side pane browser refuses an address with **Blocked address: …** | The address is not `http` or `https`, or it is this chat window server's own address | A fixed limit ([Side pane](side-pane.md#addresses-it-refuses-and-what-it-cannot-do)). Open the chat window in another tab of your own browser |
| A request you sent is refused with "Folder not found: …" | The folder in the ⌂ field or in ⚙ **Working folder** does not exist on disk | Put an existing folder in the ⌂ field, or fix ⚙ → **When the window first opens** → **Working folder** ([getting-started.md](getting-started.md#1-working-folder-when-the-window-first-opens)) |
| The server or the worker ends right away and prints `ACC Studio에는 Node.js 24 이상이 필요합니다(지금 …)` followed by "ACC Studio needs Node.js 24 or later (found …)" | The Node version is lower than 24 (it uses the built-in `node:sqlite`) | Install Node.js 24 LTS from https://nodejs.org and run it again |
| `jj: could not install: …` (or `dolt: …`) at the end of `npm ci` | jj or Dolt could not be downloaded (firewall, proxy, offline), the download's SHA-256 differs from `scripts/tools.json`, or the server is using the file | Chat and the work record work as before. Run `npm run tools` when the network allows; if the note says the file is in use, stop the server first. Installing them yourself works too ([getting-started.md](getting-started.md#jj-and-dolt-installed-together)) |
| The server stops as soon as it starts, with `이미 <포트> 포트로 서버가 돌고 있어` ("a server is already running on port …") or `다른 프로그램이 쓰고 있어` ("another program is using it") | The port is in use (exit code 3). A server is already running, or `start`, `start:pc` and `lab` were started together | If one is already running, open that address in the browser. To use them together, give them different ports |
| **Delete conversation** is refused with a notice that says what to finish first | The conversation has a turn running or waiting, an approval card waiting for an answer, a debate, a team run, an automatic review about to start, a restore or a summary, or a schedule (**Continue the same conversation**) or a team uses it | Delete again after that ends or is stopped, or after removing that schedule or team or pointing it at another conversation ([features.md](features.md#311-deleting-a-conversation)) |
| The address does not open from another device | The server listens only on `127.0.0.1` (no `--lan`) | Start it again with `--lan`. Use the address on the console line `다른 기기에서 열기` ("open from another device"). Network settings such as the firewall are not handled by this program |
| "Too many attempts. Try again in 15 minutes, or recover or reset the password." on another device | 10 wrong tries from that address within 15 minutes, or 30 from all addresses together, locked sign-in for 15 minutes | Wait 15 minutes. The lock is only in memory, so restarting the server also lifts it. If it was the limit over all addresses, someone may be guessing the password: read the console's `로그인 실패` ("sign-in failure") lines and change the password ([security.md](security.md#failure-lock)) |
| Pressing a button on a screen reached through a proxy gives `forbidden` or does nothing | The server blocks a request with 403 when its `Origin` differs from `Host`. It happens when the proxy rewrites the original `Host` | Set the proxy to pass the original `Host` header unchanged (a condition confirmed in the code; no specific proxy product's settings were checked) |
| **Restart server** does not show | Not a window on this PC, no `--lan`, `--proxy` or `--tunnel-port`, or the hash method | See the conditions in [Restart server](#where-it-is). Restart it from the terminal |
| **Restart server** is refused with "The auto-start loop is not running…" | `AGENT_CHAT_LOOP_PID` is not set or that process does not exist | Build a loop, or restart from the terminal |
| No approval card appears and things run right away | The permission is **Bypass**, or under **Auto** the program's own review let it through | Switch to **Safe** ([permissions.md](permissions.md)) |
| The turn card says **⚠ The work record could not start, so this turn runs without one · …** | The work record cannot start, for example because the working folder has more than 50,000 entries. The turn runs on and only the record is missing (before 1.5.0 the turn failed) | Leave a big folder out of the work record, or fix what the reason names ([version-control.md](version-control.md)) |
| The turn card says **Claude's auto mode is not available for this model or plan…** | Claude Code's auto mode is not offered for that plan, model or fast mode | That turn asks as Safe does. Choose **Bypass** for no questions ([permissions.md](permissions.md)) |
| No approval card appears and Codex commands are denied | **Decline without asking (old behaviour)** was chosen in **Codex approvals** | Switch to **Show a card in this window** |
| Antigravity turns have no approval cards | The server runs with `AGY_PRINT=1` (print mode has no cards and no conversation tools). The console start line shows `print 모드: 승인 카드 없음` ("print mode: no approval cards") | Remove `AGY_PRINT` and start it again |
| An approval card is denied by itself | Not answered within 10 minutes (4 minutes 30 seconds for Codex app-use approvals) | Send it again |
| An Antigravity turn ends with "Not run because “Use AI Credits” is on in Antigravity settings" | Credit use is on in the Antigravity settings | Turn it off in agy's `/config` or the Antigravity app settings. To use paid credits, `AGY_ALLOW_CREDITS=1` |
| The limit display shows **—** | The window of the number held has already reset | Use that model once or open the usage panel to get a new value. Codex is not asked separately by the server, so it stays until you use Codex |
| The limit display keeps an old value for Claude | No executable at the `CLAUDE_BIN` location, so `claude -p /usage` is not run; or the last check failed | Look at the "last check failed (…)" text in the usage panel and, if needed, set `CLAUDE_BIN` |
| The turn ended but no record stays in the conversation | No hook is registered for that CLI, or the hook writes to a different record folder | [getting-started.md](getting-started.md#registering-hooks-shared-record) |
| The waiting card says "starts after the Claude CLI update finishes" | The once-a-day CLI update is running | Wait (up to 10 minutes). To turn it off, `CLAUDE_AUTO_UPDATE=0` |
| The turn is not on the work record screen | `npm start` records only registered folders | Register the folder as a project ([projects.md](projects.md)) |

## Running the tests

### How ACC adjusts background work

ACC checks available CPU capacity, memory and JavaScript heap space when work arrives. It reuses that reading for five seconds. It scales down as soon as it detects pressure and waits for two healthy readings before scaling up. These checks run locally and require no configuration.

- File snapshots and history reads use separate queues. With one CPU, snapshots run one at a time. Two history reads can overlap while memory permits. Idle workers release their memory. File scans adapt to storage latency and keep the original order of results.
- Search releases idle readers sooner on smaller machines. The file splitter includes a WebAssembly implementation built from C and a JavaScript fallback. Both read the same stored files.
- Long conversations keep their messages available for search and copying. Supported browsers can skip layout for off-screen cards. While an answer arrives, the window reuses complete paragraphs and updates the part still being written.

ACC keeps the selected models, reasoning effort and concurrency settings. The number of background readers has no effect on how many model requests you can start.

Run `npm run test:low` to check the adaptive paths with one test file at a time and a 128 MiB limit on V8 old space. The full test run includes this check. It exercises memory pressure and fallback behavior. Browser rendering and storage latency still depend on the device.

### Measuring performance and investigating delays

Run these commands on the same machine after other tests finish. The benchmark uses temporary directories and synthetic data. It needs no real conversations or models. The `--baseline` flag executes code from the directory you specify, so use a trusted previous checkout.

```sh
npm run bench
node scripts/bench-acc.js --baseline ../previous --long
```

The short run takes five samples after one warm-up. The long run takes 100 samples per operation after five warm-ups. When comparing checkouts, first check that `comparison.equivalent` is `true`. A difference in the output hashes causes the command to fail. If the results match, compare `p50Ms` for typical times and `p95Ms` for slower requests. Per-process memory figures include the runtime.

If you see `[ACC] slow operation` in the server log, check the operation name and elapsed time in milliseconds. The server logs operations taking at least 250 ms at most once per operation type every ten seconds. An in-process subscriber to the `acc.performance` diagnostics channel receives names and timings. These measurements omit paths, conversation text and session IDs. Recent operations listed alongside an event loop delay include I/O waits. Check for a causal link before attributing a delay to any one operation.

On the diagnostics channel, `turn.queue` measures time waiting in the queue, `turn.prepare` measures setup and `turn.firstText` measures the delay from dispatch to the first text. `turn.provider` covers the whole execution phase. `turn.stream` covers the part from first text to completion, so do not add the two values. Waiting for external tools or user decisions may be included. `turn.persist` covers finalization and writing the record. Queue and provider waits do not trigger server delay warnings.

The server reads titles and links for app conversations on a separate thread and checks whether the source files have changed before listing them. The diagnostics channel reports this preparation time as `discovery.headers`. When saving a snapshot of small files, the server reads and hashes the files first, then writes up to 64 objects or 512 KiB per batch.

The first time you open work versions, building query indexes can take extra time and disk space. The server starts separate threads for snapshots and history reads on demand and closes them when idle. It reads recently edited files and files with changed metadata again. The NAS log reader reads additions and rebuilds the list on detecting replacement or deletion. Restarting the server clears these in-memory caches. Changes to the main server and its worker threads take effect on the next restart. Let active jobs finish first.

While the stream is healthy, the server checks the log once for all subscribed windows. Each window resumes from its previous position in the file, including records that arrived late or share a timestamp. If the connection drops, windows poll directly. After a restart or file replacement, they resync using timestamps and recent entries. Conversation search runs in a separate read-only process. It keeps the temporary index for short queries in memory and builds it through the regular search table if the storage layout is unfamiliar.

### Checking shared code and file chunking

Run `npm run engine:check -- ../acc-studio` to compare the shared files in two checkouts. Substitute the path to the other checkout. The check covers the files listed in `scripts/shared-engine.json` so each edition can keep its own startup and permission settings.

The file splitter ships with WebAssembly built from `scripts/chunk/scan.c`. When WebAssembly is unavailable, JavaScript applies the same boundary rules. Running the app needs no compiler. To verify the generated module, install Clang and wasm-ld from LLVM 23.1.2 and run `npm run chunk:build -- --check`. Set `LLVM_BIN` to specify the directory containing the tools. After editing the C code, regenerate it with `npm run chunk:build` and run `npm test` to check compatibility with existing files.

For a Windows build, run `npm run desktop:package` followed by `npm run desktop:verify` to check the bundled server and installer.

The build and update tests use the same list of server files. That list includes newly split shared modules even before Git tracks them. If a window reading the update status file temporarily prevents Windows from replacing it, the app keeps the previous status visible and retries the replacement. It does not repeat an update that was already applied or prepared for the next launch.

### Commands

| Command | What it does |
|---|---|
| `npm test` | Runs the core test files listed in `package.json` with `node --test`. They run in temporary folders and use no model and no network. No optional tools are needed either (without jj, that one item is skipped). One of them, `tests/launch-defaults-test.js`, starts a server with fake CLIs on port 47894 to check the startup defaults (port, default working folder, API key removal, Node version). `tests/prompt-module-test.js` checks prompt assembly without a server, including current settings and records, roles, context handover and both languages. `tests/usage-module-test.js` checks usage normalization and accounting without a server. `tests/claude-limits-module-test.js` checks how the server matches Claude limit windows, reads the cache and times retries. `tests/claude-cli-module-test.js` checks how the model name cache responds to a change of CLI build and when automatic updates can run. `tests/snapshot-module-test.js` checks snapshot capture, preview, restoration, undo and old-reference cleanup in temporary Git repositories, plus busy-job and restart-lock handling. `tests/conversation-module-test.js` checks session discovery and conversation grouping without a server, including changing records and settings, titles, hidden sessions and child sessions. `tests/schedule-module-test.js` checks due times in Korean time, missed-run settings, scheduled-job completion, duplicate-run prevention, digest generation and restart protection without a server or model call. `tests/turn-steps-module-test.js` checks step ordering and limits, buffered text, tool and subagent updates, bilingual labels and finished-turn persistence without a server or model call. `tests/debate-module-test.js` checks bilingual debate prompts, alternating turns, session continuation, inter-turn waits, cancellation and cleanup without a server or model call. `tests/team-module-test.js` checks member selection, parallel and pipeline execution, merging, cancellation and cleanup without a server or model call. `tests/shared-log-module-test.js` uses temporary files to check incremental reads, archive discovery, deletion cutoffs and rotation. `tests/turn-files-module-test.js` checks how tool results are matched to file edits and how file lists are saved and retrieved by session. `tests/conversation-helpers-module-test.js` uses a fake CLI process to check helper output, usage records, automatic naming and summaries. `tests/conversation-batches-module-test.js` checks group reuse, matching earlier sends and merge records. `tests/context-monitor-module-test.js` checks which context reading takes priority when both live and saved values are available. `tests/context-continuation-module-test.js` checks the new-session threshold, cross-model handover and turn-record queries. `tests/approvals-module-test.js` checks card responses, timeouts and how Codex permissions apply to each conversation and PC. `tests/job-queue-module-test.js` checks per-model concurrency limits, queue order and which turns Run now can interrupt. `tests/agent-command-module-test.js` checks CLI arguments for each permission mode and the window tool settings for Claude, Codex and Antigravity. `tests/window-settings-module-test.js` checks how the server validates settings changes and applies defaults at the start of a turn. `tests/conversation-purge-module-test.js` checks when the server refuses deletion and how it retries unfinished cleanup. `tests/auto-review-module-test.js` covers reviewer and permission selection, the review prompt and scheduling. The tests compare the server's Korean messages, so `tests/setup-env.js` sets `AGENTCHAT_LANG` to `ko` when it is not set (`npm run test:all` does the same); that is why they also pass on an English system. `tests/model-catalog-module-test.js` checks list priority and cache updates. `tests/open-session-module-test.js` checks desktop handoff and terminal selection. `tests/work-branch-module-test.js` checks permission limits on branch tasks and merge approval. About 30 seconds. |
| `npm run test:all` | `scripts/run-all-tests.js` runs `npm test` and the rest of the tests one suite at a time and prints one line per suite: PASS, FAIL or SKIP, the time taken and the number passed. Exit code 1 if any fails. About 7 minutes |
| `npm run test:chrome` | Separate check. First run `node node_modules/playwright-core/cli.js install chromium --no-shell` to get Chrome for Testing. The test loads the extension in a disposable profile and checks toolbar activation, pairing, approval and denial, reading, filling, clicking and disconnecting on a mock site. The manual CI job `all` also runs this check |
| `npm run test:all -- <words…>` | Runs only the suites picked by group name (`unit`, `page`, `window`, `browser`, `tools`) or by part of a suite name. For example `npm run test:all -- window` or `npm run test:all -- permissions` |
| `npm run test:all -- --list` | Shows the suites and the files left out on purpose (helpers, the measurement script `tests/studio-scale.js`) with the reasons, and runs nothing. It also reports any new test file that is in no list |
| `npm run test:all -- --verbose` | Shows each suite's whole output. Without this option, only failed suites show their last 40 lines |
| `npm run check` | `scripts/privacy-check.js` (privacy and secret check), then `tests/page/page-test.js` (server file syntax, page script syntax, and that every element the page script looks for exists), then `scripts/docs/check.js` (checks that the Korean and English documents match). If one fails, the ones after it do not run |
| `npm run docs:check` | Runs only the document pair check. It checks the structure of the two language versions (heading order, table row counts, code block counts, image order), broken links and anchors, image blocks and the sync record, and warns about screen words missing from the English version. Exit code 1 on errors |
| `npm run docs:stamp` | Run it after editing both language versions. For each pair it writes the sha256 of both files to `docs/i18n-sync.json`. It refuses a pair where only one side changed (`--force` overrides) |

The groups of `npm run test:all` are as follows. The `browser` suites are shown as SKIP rather than as failures when Chrome is missing, and so is `full-upgrade` when any of jj, dolt or python is missing.

| Group | Contents |
|---|---|
| `unit` | `npm test`, and the server-free unit tests (`node --test`) not included in `npm test` |
| `page` | Page script tests that start neither a server nor a browser |
| `window` | The tests in the table under "Individual tests run with fake CLIs" below |
| `browser` | Page tests that need headless Chrome (with fake APIs) |
| `tools` | Tests that use optional tools (jj, dolt, doltgres, python). Most of them skip their own parts when a tool is missing |

### Commit attribution checks for events in the same millisecond

Version 1.6.33 fixes event ordering within one millisecond. Run `node --test --test-name-pattern="same millisecond" tests/attribution-test.js` to check overlapping and consecutive turns, edits before and after a baseline, and the final file list with a frozen clock.

With a frozen clock, 1.6.32 omitted the unattributed record in `g2` with auto-push both on and off. In `h` it assigned B2’s edit of `x.js` to A2. Version 1.6.33 passed both tests under the same conditions.

The reports below describe earlier versions. Logs without timestamps cannot establish that every past failure had this cause.

On 2026-12-12, `g2` in `tests/attribution-test.js` failed both in the full 1.6.5 run and when rerun separately (12 of that suite's 13 tests passed). In a project with auto-push disabled, two overlapping turns both recorded an unclaimed `n.txt` change as their own. The expected number of `unattributed_changes` records was 1; the actual number was 0.

In 1.6.5, `attribute` used strict timestamp comparisons, so it could not order starts and finishes within a millisecond.

In the full 1.6.9 run, the attribution suite passed 11 of 13 tests. Only the last 40 lines of its output were retained: they confirm a failure in `h` at `tests/attribution-test.js:216`, where A2 was expected to have no commit record after B2 claimed `x.js`, but had one record owning that file. The other failed test's name was not retained, so this run does not confirm another `g2` failure. A separate rerun passed all 13 tests. Neither the test file nor `src/versions/work-versions.js` changed in the team-module extraction; this suite exercises `WorkVersions` directly without importing `live-view.js` or `teams.js`. A separate diagnostic with controlled timestamps found that `WorkVersions.attribute` returned `own` for both kinds of case when the start and attribution times matched, but `foreign` for the `h` case and `unknown` for the `g2` case after 1 ms. This boundary can explain the symptoms, but the original failure timestamps are unavailable, so the cause remains unconfirmed. It is still unfixed; the passing rerun does not establish a fix.

In the full 1.6.13 run, `g2` also failed with auto-push enabled. The first turn recorded the unclaimed change to `a.txt` as its own. The file was restored before the second turn ended, and the test found 0 of the expected 1 `unattributed_changes` records. A separate rerun passed all 13 attribution tests. The issue remains open.

In 1.6.14, the full run failed at `h` (line 216): A2 recorded `x.js` after B2 claimed it. On a separate run, `h` passed and `g2` (line 189) failed with auto-push disabled, with 0 unattributed records where 1 was expected. Each run passed 12 of the 13 attribution tests.

In 1.6.17, `g2` (line 189) failed with auto-push off in the full run and on in a separate rerun. Both runs passed 12 of 13 attribution tests. On a copy of 1.6.16, setting the second turn’s start time equal to the first turn’s end time reproduced the failure with both settings. Each produced zero unattributed records instead of one. With 1 ms of overlap, `g2` passed. The original failure timestamps are unavailable, and the issue remains open.

In 1.6.22, both the full run and a separate rerun failed `h` at line 216 (12 of 13 tests passed each time). A2 recorded B2’s edit to `x.js` as its own. We ran `h` six times on a copy of 1.6.21, logging the turn timestamps without adjusting the clock. The one run in which B2 started in the same millisecond that A2 ended reproduced the error. All five runs with 1 ms of overlap passed. The two 1.6.22 runs did not log those timestamps. The Codex limits extraction leaves attribution code unchanged and the issue remains open.

In 1.6.23, both the full run and a separate rerun failed `g2` at line 189 (12 of 13 tests passed each time). With auto-push on, the first turn recorded `a.txt` as its own in the full run. With auto-push off, both turns claimed `n.txt` in the rerun. Each case produced zero unattributed records instead of one. On a copy of 1.6.22 we observed eight runs per setting without adjusting the clock. The two cases where the second turn started in the same millisecond the first ended failed. All 14 cases with 1–2 ms of overlap passed. The 1.6.23 failures lack those timestamps. Attribution remains unresolved.

In 1.6.24, the full run failed `h` at line 216 when A2 recorded B2’s edit to `x.js` as its own. In a separate rerun, `h` passed but `g2` failed at line 189 with auto-push off. Both turns recorded `n.txt` as their own. Each run passed 12 of 13 tests. Six additional runs of each test on a separate copy with timestamps logged showed 1–2 ms of overlap and no failures. The first two runs lack those timestamps. Attribution remains unresolved.

In the full 1.6.25 run, `g2` failed at line 189 with auto-push enabled. The first turn claimed `a.txt`, leaving zero unattributed records instead of one. All 13 tests passed on a separate rerun. We then logged timestamps on a copy and ran each of `g2` and `h` six times. All six `g2` runs passed. Only the `h` run where B2 started in the same millisecond that A2 ended failed. The original `g2` failure lacks these timestamps and the issue remains open.

In the full 1.6.29 run, `g2` failed at line 189 with auto-push enabled. The first turn recorded `a.txt` as its own change, leaving zero unattributed records instead of one. All 13 tests passed on a separate rerun. On a copy of 1.6.28, we ran `g2` and `h` six times each. The turns overlapped by 1–2 ms and all runs passed. The original failure lacks these timestamps, so the cause remains unconfirmed. The attribution code is unchanged and the issue remains open.

The full 1.6.31 run also failed `g2` with auto-push enabled. All 13 tests passed on a separate rerun. In a controlled test of the same attribution code, the server missed an overlap when the turns started and ended in the same millisecond. It detected the overlap with a 1–2 ms interval. The original run did not record those timestamps.

### Individual tests run with fake CLIs

The tests below start the server as a second instance and use fake CLIs (the ones in `tests/shared-conversation`) instead of the real ones. They call no model and do not touch the production server's state files. Run them one at a time with `node <file>`, or all in a row with `npm run test:all -- window`.

| Test | Port | What it checks |
|---|---|---|
| `tests/server-guard/guard-test.js` | 47841 | That a second server on the same port ends with exit code 3 |
| `tests/shared-conversation/shared-test.js` | 47843 | That one message sent to several models becomes one conversation |
| `tests/debate/debate-test.js` | 47845 | The three tool steps of debate mode, a debate inside an existing conversation |
| `tests/permissions/claude-test.js` | 47847 | What a Claude turn can do without asking, per permission |
| `tests/permissions/antigravity-test.js` | 47849 | What an Antigravity turn can do without asking, per permission |
| `tests/restart-busy/restart-busy-test.js` | 47851 | That **Restart server** refuses when it would cut off work |
| `tests/live-reload/live-reload-test.js` | 47896 | Preserve approvals and the queue on one port, reject invalid candidates, switch new turns and restore earlier code |
| `tests/limits/claude-limits-test.js` | 47853 | Claude limit refresh and display |
| `tests/token-opt/token-opt-test.js` | 47855 | Two token savings that do not change behavior |
| `tests/preempt/preempt-test.js` | 47857 | Cutting off a running turn and starting a new request right away |
| `tests/turn-context/window-test.js` | 47857 | Per-turn context records and reading them |
| `tests/work-branch/work-branch-test.js` | 47859 | Work branches used by models (`work_branch`) |
| `tests/claude-cli/claude-cli-test.js` | 47861 | Claude model names and the once-a-day CLI update |
| `tests/usage/usage-cost-test.js` | 47863 | Cost estimates in the usage tab |
| `tests/subagents/subagents-test.js` | 47879 | Claude subagents: grouped steps, usage outside the main loop, helper session list and log, records the conversation list leaves out |
| `tests/command-workers-window-test.js` | 47912 | Lead tools, concurrent instances of one model, follow-ups, cancellation and saved results using fake CLIs |
| `tests/agent-messages/agent-messages-test.js` | 47865 | Asking and answering between running turns, delegation limits |
| `tests/agent-settings/agent-settings-test.js` | 47865 | The models' settings tool |
| `tests/projects/projects-window-test.js` | 47865 | The window's project features |
| `tests/i18n/i18n-test.js` | 47873 | The English UI: that every screen word goes through the translation function, and that switching the language changes the dictionary and the sign-in screen |
| `tests/prompt-language/prompt-language-test.js` | 47897 | What the window writes for the models follows its language (an English window writes its notices, delegated tasks, notes, reviews and messages in English), and the code that reads those marks back knows both languages |
| `tests/commit-credit/commit-credit-window-test.js` | 47877 | The ⚙ **Commit credit** settings and the commit details passed into the turn environment |
| `tests/work-versions-test.js` | Picks a free port | The work record screen and the recorder |
| `tests/codex-appserver/fake-test.js` | None | Drives `codex-appserver.js` against a scripted fake app-server, without a server |

The description next to each test is a shortened version of the comment at the top of each file. For scripted fake CLIs you can set the interpreter with `AGENT_CHAT_CLI_RUNNER`. The server passes the CLI path and the original arguments to that program, in that order.

### Page tests that do not start a server

| Test | What it checks |
|---|---|
| `tests/page/page-test.js` | The syntax of the server file and the page script, and that every element the page script looks for exists (also part of `npm run check`) |
| `tests/preempt/ui-test.js` | How the page handles forked conversations running at the same time. It runs only the page script |
| `tests/page/poll-dedup-test.js` | That an answer card is added only once even when the 2-second lookups overlap. It takes only the page script's functions and runs them without starting a server |
| `tests/page/conversation-routing-test.cjs` | Switching conversations, lazy loading of steps, restoring records. It loads the real page in headless Chrome and answers every API with fakes (needs Chrome) |
| `tests/page/studio-layout-test.js` | That the agent workspace's editor and diff view fit narrow and wide screens. It loads the real markup and styles in headless Chrome (needs Chrome) |

### Why they must not run at the same time

- As the table above shows, several tests use the same port (two on 47857, three on 47865). Run together, the test server that starts later trips over the port check, ends with exit code 3, and the test fails.
- `tests/full-upgrade-test.js` and `tests/context-index-test.js` also use the same port value (47899). `tests/launch-defaults-test.js` in `npm test` uses 47894.
- The tests in the table above do not use the production port (47831) or the default port (47862). But they fail if another server is running on a test port.
- This is why `npm run test:all` runs only one suite at a time.

### CI

- `.github/workflows/ci.yml` runs `npm ci` → `npm run check` → `npm test` on GitHub Actions with Windows (`windows-latest`) and Node 24, on every push and pull request and when started by hand. On CI, `npm ci` does not download jj and Dolt (the `CI` environment variable).
- Even if `npm run check` fails, `npm test` still runs, so you can see both results separately.
- When a new push arrives on the same branch, the earlier run is cancelled. A run started by hand is not cancelled by a push.
- The full test run (`npm run test:all`) is not run on every push. It takes about 7 minutes, several fake CLI tests depend on timing in the range of a few hundred milliseconds, and one backup test has failed once on a Windows file lock. It runs as the `all` job only when started by hand with "Run workflow" in the Actions tab.

## Files you must not commit

What is in `.gitignore` and the check before pushing are in [security.md](security.md#files-you-must-not-commit). In short: do not upload the access password, sign-in sessions, the vault, the master key, backups, conversation records, SQLite files or `option-a.local.json`, and before pushing to a public repository, make sure `npm run check` finishes without errors (that the privacy check says `PASS`).

## Related documents

- [environment.md](environment.md) — the author's actual setup
- [getting-started.md](getting-started.md) — installation and initial setup
- [security.md](security.md) — sign-in, outside access, secret vault
- [permissions.md](permissions.md) — permissions and approval cards
- [backup.md](backup.md) — automatic backup and restore
- [agent-settings.md](agent-settings.md) — what you can leave to the agents
- [settings-env.md](settings-env.md) — environment variables, launch arguments, settings files

## Source code

- `src/server/live-view.js` — configuration, paths, service initialization and startup
- `src/server/conversations.js` — session discovery, conversation grouping and listing, title selection, transcript-head cache
- `src/server/turn-steps.js` — live steps, tool labels, subagent updates and finished-turn records; uses the existing step journal cache
- `src/server/conversation-batches.js` — multi-model sends, merge candidates and the merge history in `merge-log.jsonl`
- `src/server/open-session.js` — opening sessions in the Claude and Codex apps and selecting a terminal
- `src/server/work-branch.js` — per-model work branches and merge approval
- `src/server/model-catalog.js` — model list selection, worker list caching and agent availability checks
- `src/server/approvals.js` — approval requests and responses (`askTool`, `approvalAsk`, `approvalDecide`), pending cards (`pendingApprovals`), Codex permission checks and withdrawal (`codexAllowed`, `revokeCodex`)
- `src/server/agent-command.js` — CLI arguments and window tool settings for each model (`buildCommand`), shared tool arguments for both Codex runners (`codexToolArgs`), Antigravity ACP tool settings (`agyMcpServers`)
- `src/server/window-access.js` — access checks (`authed`), sign-in and recovery (`guest`), signing out other devices (`logoutAll`), sign-in rate limits
- `src/server/conversation-messaging.js` binds questions to running turns and expires undeliverable questions without starting a turn.
- `src/server/project-records.js` — project selection, session links, updates to the project map for hooks and startup record migration
- `src/server/agy-acp.js` — Antigravity runner and credit checks, ACP sessions, permission requests, streamed answers and tool records
- `src/server/cli-events.js` — CLI and worker output parsing (`handleLine`), tool results, context compaction and Claude sign-in errors (`authHint`)
- `src/server/cluster-routes.js` — worker APIs and approval relay, cluster administration, Git and WebDAV access
- `src/server/version-routes.js` — work versions and file history, backup and vault access checks, context search and Studio workflow requests
- `src/server/history-routes.js` — conversation and helper session history, steps, diffs, snapshot and usage queries, exports and summary requests
- `src/server/window-status.js` — window model, folder and connection status, instructions, live events and replay of active jobs and pending approvals
- Version 1.8.1 changes the work history store. Restart the server once all active turns have finished. The local `detached_versions` table holds reviewed link corrections. The `reviewed_changes` table stores verified change lists and commit IDs. Neither table overwrites the original snapshots. See [work history](version-control.md).
- `src/server/command-workers.js` handles [lead mode](lead-mode.md) selection, model, effort and quota checks, control and results. Installing 1.8.0 changes startup code, so restart once after work finishes.
- `src/server/agent-routes.js` validates turn keys and permissions for questions, notes, stops and settings. It rejects normal-turn assignments and impersonation.
- `src/server/job-routes.js` — Checks attachments and folders for requests from the page and queues each job with its conversation, model and effort. Handles job status, stops, forwarding and forks.
- `src/server/collaboration-routes.js` — Handles team configuration and runs, debate starts and stops, schedule edits and manual runs, and digest requests. Also routes role and review changes to the conversation settings.
- `src/server/project-routes.js` — Lists projects, registers paths, assigns conversations, creates folders and handles Git initialization and snapshot capture and restore requests.
- `src/server/conversation-routes.js` — Handles settings and instruction updates, conversation names, visibility, grouping and deletion. Starting a new conversation clears only the selected models’ resume entries for the folder.
- `src/server/window-http.js` — Shares one HTTP handler between the main and tunnel ports. Once a restart is accepted, even a request for new work whose body arrives late receives HTTP 503. Request body limits apply to the length of the decoded JavaScript string.
- `src/server/page-assets.js` — Computes the page build ID from the HTML, CSS and JavaScript loaded at startup and the ETag of the current language script. A language setting change triggers a fresh calculation on the next read.
- `src/server/usage-log.js` — Loads readable rows with timestamps from `usage.jsonl` at startup. Each usage report adds a row in memory, appends it to disk and sends `usage.turn`. If the write fails, the running server can still show the row.
- `src/server/turn-completion.js` — Finalizes a turn once even when both the CLI result and the process exit arrive. The outcome in `job.done` takes work version and file journal errors into account. Step records for stopped or failed turns include the same reason.
- `src/server/remote-turn.js` — Keeps the conversation session when the NAS sends a turn to a worker. The task ID links live output and approval requests to that turn only while the coordinator waits for the result.
- `src/server/turn-recording.js` — Adds materials, instructions, handoff and recovery context before opening the work version. If that fails, a normal folder turn continues with a warning. A branch turn requires a version and stops.
- `src/server/cli-process.js` — Claude print, Codex `exec` and Antigravity print start a process for each turn. The server processes the last line even without a trailing newline before deciding how the process ended. A split Antigravity warning is reported once, on a newline or when the process closes.
- `src/server/turn-runner.js` — Reserves a running slot before waiting for the model list. Validates effort after applying workspace settings and opens the records before sending the start event and any setup notes. Routes remote work to a worker and other turns to the appropriate local runner.
- `src/server/session-state.js` — Reads the last session per folder, conversation links, settings and deletion markers from `webchat-sessions.json`. Converts legacy folder maps in memory. Each save writes a temporary file in the same directory and replaces the original. Changes stay in memory if the save fails.
- `src/server/cli-runtime.js` — Resolves each CLI at server startup. Conversation names and summaries first use the `helper` folder next to the shared log, then `agent-chat-helper` in the temporary directory, then the current working directory. Window tools share a key for the duration of one turn.
- `src/server/codex-adapter.js` — Records the model and session reported by Codex and routes command output to the terminal and the step log. When Codex withdraws an approval request, it closes matching cards for that turn. Terminal cleanup precedes turn completion.
- `src/server/work-stores.js` — Chooses folders and tracking defaults, then opens the turn context and project registry. Both share the work record database when version recording is on. Once the server starts listening, it checks each project in turn. A failure in one project does not stop checks for the rest. The server keeps the absolute path set by `NAS_BACKUP_DIR` on the exclusion lists after clearing the backup settings from the environment. The lists do not contain the passphrase.
- `src/server/file-scope.js` — Collects working folders from linked sessions, files named in turn records and registered project folders on each request. A changed file in a work record adds only that file. Before reading the file, `file-view.js` compares its real path with the allowed and blocked paths.
- `src/server/snapshot-git.js` — Runs Git in the selected working folder. It requests termination after 60 seconds for ordinary commands and after 180 seconds for a snapshot’s `git add`. File contents stay in bytes and diagnostics use UTF-8. The restore check sees the jobs currently running.
- `src/server/server-listeners.js` — Before binding, the server tries the same port on `127.0.0.1`. It exits with code 3 if another program answers or already holds the main port. If only the tunnel port fails to open, the server logs the error and keeps the primary listener running.
- `src/server/restart-guard.js` — Checks for running and queued turns and work in progress between steps. It checks saved files and the autostart loop before a restart and schedules exit half a second after the request is accepted.
- `src/server/live-reload.js` — Active generation and update status, compatibility checks and switching handlers
- `src/server/model-choices.js` — Defines the accepted agent names and permission modes and their defaults. Each request from the window or the settings tool reads the current model lists and reasoning effort choices.
- `src/server/server-timers.js` — Schedules initial checks and recurring work as each service becomes ready.
- `src/server/conversation-purge.js` — checks and deletion markers for a conversation (`deleteConversation`), retries for pending cleanup (`purgePending`)
- `src/server/window-settings.js` — default working folder selection (`defaultCwd`), turn timeout calculation (`turnTimeoutMs`) and settings changes (`applySetting`)
- `src/server/job-queue.js` — queueing and wait reasons (`enqueue`, `blockedBy`), queued card data (`queuedView`), starting and switching turns (`pump`, `preemptJob`)
- `src/server/auto-review.js` — automatic answer review and review scheduling
- `src/server/context-monitor.js` — live updates (`ctxLive`, `ctxCodex`), turn completion (`ctxFinish`), Claude context window checks (`claudeCtxProbe`) and `/api/context-usage` responses (`ctxView`)
- `src/server/context-continuation.js` — fresh-session continuation, cross-model handover and turn-record queries
- `src/server/conversation-helpers.js` — automatic naming, conversation summaries and Haiku helper usage
- `src/server/turn-files.js` — per-turn file tracking and session lookup in `turn-files.jsonl`
- `src/server/shared-log.js` — current and archived log reads, deletion cutoffs and file rotation
- `src/server/teams.js` — team member jobs, parallel and pipeline coordination, result merging, completion and cancellation, restart protection between pipeline steps
- `src/server/debates.js` — debate prompts and turn coordination, session continuation, completion and cancellation, restart protection between speeches
- `src/server/schedules.js` — due times and missed-run handling, scheduled jobs, digest generation and listing, restart protection during generation
- `src/server/snapshots.js` — snapshot persistence, capture and restoration, restart protection during restoration, old-reference cleanup
- `src/server/claude-cli.js` — model discovery (`claudeProbe`, `claudeNoteModel`), model list (`claudeModelList`), automatic updates (`claudeUpdate`) and status (`claudeCliState`)
- `src/server/subscription-limits.js` — storage and display (`noteLimits`, `limitView`, `limitLine`), delegation checks and model summaries (`availability`, `modelsSummary`)
- `src/server/codex-limits.js` — merging server and worker limit events (`noteCodexLive`) and checking session files (`codexLimitsFromRollouts`)
- `src/server/agy-cli.js` — model list updates from the CLI and sessions (`agyModels`, `noteAgySessionModels`), quota checks and usage conversion (`agyLimitsRefresh`, `parseAgyUsage`)
- `src/server/claude-limits.js` — matching window names (`normalizeClaudeLimits`), cache and CLI checks (`claudeLimitsRefresh`), last check and next attempt (`claudeLimitState`)
- `src/server/usage.js` — `createUsage`, `claudeUsage`, `codexUsage`, `agyUsage`, `claudeTurnCosts`, `apiEquivalent`, `usageReport`, `kstDay`
- `src/server/usage-rates.js` — `createRates`, `apiRates`, `longAstraRates`, `claudeRates`
- `web/chat.html` — the **Access** panel and the **Restart server** button, **⟳ Refresh**, the disconnected notice, the limit display (`limitsBadge`, `limState`), usage panel text, waiting card text, approval cards
- `src/server/launch-guard.js` — removing the API billing environment variables (`BILLING_ENV`, `stripApiKeys`), Node version check (`checkNode`)
- `package.json` — `npm test`, `npm run test:all`, `npm run check`, `npm run docs:check`, `npm run docs:stamp`, `engines`
- `scripts/run-all-tests.js` — test suites and groups, files left out on purpose
- `scripts/docs/check.js` — document pair check and sync record
- `.github/workflows/ci.yml` — CI
- `scripts/privacy-check.js`, `tests/page/page-test.js`, the top of each test file in the tables
- Outside the repository (on the author's PC, checked by reading): the autostart loop, the restart-waiting script, the Startup vbs, the autostart stop script
