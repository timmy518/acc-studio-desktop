# docs-shots: screenshots for the docs

**English** | [한국어](README.ko.md)

`node scripts/docs-shots/capture.js --only desktop-*` opens the embedded Korean and English connection screens in Chrome. Connection details are examples. For the installation and completion pictures the .NET Framework C# compiler builds just the native Windows dialog and the capture code. The preview contains no installation logic or payload. The tool checks visible labels before saving the picture. Selecting only these shots skips the chat server and demo drive.

This tool makes the screenshots in the docs, `docs/images/<ko|en>/dark/<name>.png`, and the screenshot catalog of each language, `docs/images/<ko|en>/catalog.md`, from scratch. It shoots the Korean and the English window. The window has one theme (since 1.4.0), so there is one picture per name; the folder keeps its old name `dark` because the docs' links use that path. It calls no real model and reads none of this PC's own conversation records.

## Requirements

- Windows 10/11
- Google Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`; set the `CHROME_BIN` environment variable if it is elsewhere)
- Node 24 or later (for the built-in WebSocket and `node:sqlite`; no outside packages are needed)
- `git` on the PATH (the demo project is made a git repository, and snapshots use git trees)
- Port 47881 free
- One free drive letter from W: to P: (see "What it does" below)

## Usage

From the top folder of the repository:

```
node scripts/docs-shots/capture.js                    everything: both languages
node scripts/docs-shots/capture.js --lang en          one language (ko | en | all, default all)
node scripts/docs-shots/capture.js --only chat-overview,versions-*   some shots (a trailing * matches a prefix)
node scripts/docs-shots/capture.js --out <folder>     write to <folder>/<lang>/ instead of docs/images (a trial that leaves the repository's pictures alone)
node scripts/docs-shots/capture.js --keep             leave the last language's demo server running at the end (Ctrl+C stops it)
node scripts/docs-shots/capture.js --reuse --only …   shoot again on a server left by --keep (quick: the demo records are not made again)
node scripts/docs-shots/capture.js --catalog-only     rewrite the catalogs only, pictures untouched (after editing the text in shots.js or shots.en.js)
node scripts/docs-shots/capture.js --lang-report      take every picture even when its language check fails, and list what failed (a survey, best with --out)
```

- Output: `docs/images/<lang>/dark/<name>.png` per shot, one `docs/images/<lang>/catalog.md` per language, and the language record `docs/images/<lang>/lang-check.json` (see "The language check" below). The catalogs are rewritten every time from `shots.js` (Korean) and `shots.en.js` (English).
- Time: about 9 minutes per language on this PC (about 50 seconds of demo records and 102 pictures). Without options, Korean is shot first, then English. Where a command may not run longer than 10 minutes, split the run with `--only` (each part makes the demo records again).
- A run without `--only` removes the pictures of shots that are no longer in `shots.js` from that language's folder, and the folder of the old light theme (`docs/images/<lang>/light`).
- When a preparation step finds nothing or a wait runs out of time, a `  !` line is printed, and such shots are listed at the end as "with warnings". The picture was taken, but it may not show what it should: open it.
- `--reuse` shoots only in the language of the running server (a different `--lang` is refused). The hashed-password shots (`server: 'hash'`) need a server restart and cannot be taken with `--reuse`.
- `--catalog-only` follows `--lang` and `--out` too.
- At the end the server and Chrome are stopped and the drive letter and temporary folder are removed. The exit code is 2 if any shot failed (a picture that failed its language check counts as failed).
- While a server started with `--keep` runs, you can open `http://127.0.0.1:47881` in a browser and look around.

## What it does

For each language, in order:

1. It attaches the folder `%TEMP%\agentchat-docs-shots` to a free drive letter (usually `W:`) with `subst`, so paths in the pictures read short, like `W:\shop-cart`, and never show the user folder name.
2. It makes the state folder, shared log, fake CLIs and that language's scenarios (`scenarios.json`) in `W:\_demo`, and a small invented Node project (a shopping cart total and a design note, `docs/rounding.md`) in `W:\shop-cart`. The password folder is laid out as on a real install, in `W:\acc-studio\access` (the repository's own `access` folder is never written to: it may hold a password in use). The window's language setting (`settings.lang`) and `AGENTCHAT_LANG` are set to that language.
3. It starts the server (`src/server/live-view.js`) on port 47881 through `demo-server.js`. This wrapper changes the computer name to `DEMO-PC`, the account name to `demo` and the network address to `192.0.2.20`. It also points `AGENTCHAT_PROJECTS_SEED` at a file that does not exist, so this PC's `projects.local.json`, if any, never reaches the demo server's registry. The server gets only the environment variables it needs, with its home folder moved to `W:\_demo\home` (so this PC's Claude and Codex session lists are not read).
4. `seed()` in `capture.js` makes the demo conversations through the server API: a Claude bug fix, coupon tests and a delegation to Codex; a question sent to three models at once, with notes (the context usage shot takes its values from these turns); a Codex README edit with an automatic review by Claude; an Antigravity dependency check; a failed Codex turn; a pinned conversation, with a turn in it stopped with "Stop" while it worked (the fake Claude sends part of its answer, then `/api/stop`); a hidden conversation; a conversation in a folder that is not a registered project (`W:\shop-docs`, with a long command output and a note left in another conversation); pinned instructions, schedules, a team and a project group.
   `demo-cli.js` (fake claude/codex/agy) plays what the models do from the scenarios in `world.js`. File edits, command output, approval requests, settings changes, delegations and notes all go through the server's real paths. It also answers `claude -p /context`, which the server runs to read a Claude model's context window, without calling a model.
   The data of the helper session shots (`chat-child-sessions`, `chat-child-log`) is made just before those shots, not by `seed()`: the prep step `{ helpers: 'readme' }` writes the Codex session files (rollouts) of three helper sessions under the Codex session of "README install guide" into `W:\_demo\home\.codex\sessions`, and `{ helpers: null }` removes them after the shot (names and texts from `D.helpers` in `world.js`). So no other picture shows helper sessions.
5. It drives a headless Chrome over the DevTools protocol (CDP) and takes the shots of `shots.js` one by one. Each shot starts from a clean page with the browser storage cleared, goes through its preparation steps, and is taken.
6. Shots that need something still at work, such as approval cards or a running card (`live: true`), are taken later, with turns started that wait. After them come the shots marked `late: true`, which add a turn of their own to a demo conversation that no other picture should show (the side pane's terminal input request, another conversation's wait for input, and Codex command output); the waiting turns are let go first.
7. Shots with `server: 'hash'` (hashed-password login) are taken last. Before them, a demo password is stored as a hash (`login-auth.json`) and the server is restarted once.
8. It writes that language's catalog, stops the server, removes the drive letter and temporary folder, and moves on to the next language.

## The English window and English text

- The English pictures are English in both the window and the demo content. The window changes through its language setting; the demo conversations, files and project names come from the English world of `world.js` (`world('en')`). The English world is the Korean one put into English sentence by sentence, so both editions of the docs describe the same scene.
- Steps that look for window text never use a Korean word directly: they get the run language's text with `ui('Korean key')` from `ui.js` (from the English dictionaries `web/i18n/en.json` and `src/i18n/en.json`). Keys that a step looked for and that have no English are listed at the end of the run.
- `ui.js` reads the two marks of the dictionaries as the product does. A translation such as `'{0} {0|step|steps}'` picks the word for the count (`ui()` fills it with the product's own `fill` from `src/server/i18n.js`, so `ui('바뀌는 파일 {0}개: {1}', 2, …)` is `2 files change: …`), and `uiRe()` matches either word. A note in a key, such as `'고정{#묶음}'`, is never shown (`Pinned` in English, `고정` in Korean).
- What the window writes for the models is English too: since 1.6.1 the server writes the head of notes, delegated tasks, the automatic review and its default prompt, the window's notes at the start of "Context forwarded to the model" and the recorded defaults of "Agent setup" in the window's language. Before, these stayed Korean in the English pictures.
- The English catalog's text (title, description, how it was made) is read from `shots.en.js`. A missing entry or field gets the Korean text instead, and writing the catalog warns how many fields were missing. `tests/docs-check-test.js` checks that every shot has its English text.
- The shot of two projects whose memory folders collide (`chat-panel-projects-clash`) uses `D.clashFolders` of `world.js`: Korean-only folder names of the same length in Korean, names that differ only in a space and a hyphen (`shop admin`, `shop-admin`) in English. Both collide by the same rule.

## The language check

Every picture is checked for its language just before it is taken (`lang-scan.js`, run in the page):

- **English pictures show no Hangul.** It looks at what is drawn in the picture's area: text, the value or placeholder of an input box, the shown choice of a select box. A text counts when part of it lies inside the area and inside every box that clips it (scrolling areas, `overflow`), and it is shown (no `display: none`, `visibility: hidden`, opacity 0 or transparent colour). It does not look under other elements, and it cannot read pictures inside the page (the browser tab's demo site is checked from its source, `world.js` `sitePage()`).
- **Both languages:** the window must be in the run's language (`window.I18N.lang`).
- The name of a language written in that language (「한국어」 in the language picker) is always allowed. A shot whose subject needs other text may list it in `langAllow` (exact strings or RegExps); keep that for text that has to stay, never for something the demo or the server could write in English.
- A picture that fails is **not written**: the run prints what was found and where (`Korean in the picture: "…" (div#list > div.card …)`), the shot counts as failed and the old picture stays. Fix the cause: the demo text in `world.js` (both worlds), the shot's `intercept` answer, or the window or server text (window text through `T()`, text for the models through `byLang` in `live-view.js`).
- `--lang-report` takes the pictures anyway and writes every finding to `<out>/<lang>/lang-report.json`. Use it with `--out` to survey all pictures at once.
- The pictures that passed are recorded by their SHA-256 in `docs/images/<lang>/lang-check.json` (a run with `--only` updates only its shots; a full run drops shots that are gone). `npm run docs:check` reports a picture that is not in the record or differs from it, so a picture that skipped the check, failed it or was edited by hand cannot get into the docs unnoticed.

## Adding a shot

Add an entry to `shots.js`. The fields are described in the comment at the top of the file. In short:

```js
{ name: 'chat-something',            // file name (lowercase letters and -); the docs use the same name
  title: '무슨 화면', desc: '무엇이 찍혔는지 구체적으로',   // goes into the Korean catalog
  url: '/#c=@fix',                   // @fix = root of a conversation seed() made (fix · rounding · readme · outdated · deploy · csv · old · docs)
  width: 1366, height: 860,          // page size
  prep: [{ click: '#toolsBtn' }, { click: '#usageBtn', wait: 900 }],   // what to click or open
  clip: '#drawer > .panel' }         // cut out this element only (none = the whole page)
```

Then add the English text under the same name in `shots.en.js`:

```js
'chat-something': { title: 'Which screen', desc: 'What exactly is in the picture' },
```

- When a step picks an element by window text, use `ui('Korean key')` or `uiRe()`; when it picks by demo content, use values from `world.js` such as `D.m.*`. A Korean word written as is will not be found in the English window.
- Close-ups (panels, cards) are cut out with `clip`.
- Nothing is drawn on a picture: no numbered badges, circles or outlines, the README's first picture included (the owner's rule since 2026-12-10). The docs name the parts in words; a part that needs to be seen gets a close-up shot of its own. `capture.js` refuses a shot that has `marks`.
- Each picture is in its edition's language (the owner's rule since 2026-12-11): an English picture with Korean in it is not written (see "The language check"). Every text a new shot shows must come from the run's world or the run's window language.
- The window has one theme. `capture.js` refuses a shot that still has the old `themes` mark, and a list that uses a name twice.
- A screen the fake CLIs cannot produce is filled in with `intercept: { '/api/path': answer }`, which replaces what the page receives. Write the text inside the answer in the run's language, as in `lang === 'en' ? … : …`. Such pictures are marked "Intercepted" in the catalog. For a picture where only the situation was staged through the server's paths, write `how: '재현: …'`, and its English in the `how` of `shots.en.js`.
- A new demo situation needs request text (`REQ`) and sentences in both the Korean and the English world of `world.js`, a scenario in `scenarios()`, and the sending order in `seed()` of `capture.js`.
- To check a change quickly, start once with `--keep`, then shoot again with `--reuse --only <name>`.

With the environment variable `DOCS_SHOTS_DEBUG=1`, it prints the address it opens, the preparation steps, the clip area and the `eval` results for each shot.

Open the pictures yourself, in both languages, and check that the text is readable and nothing overlaps or is cut off.

### Side pane tabs

The side pane shots (`web/side-pane.js`) open a tab with the preparation step `{ pane: kind, args, ready, readyJs }`. Like a click on a file link in an answer, it calls the page's `SidePane.open(kind, args, { focus, show })`; `'@conv'` and `'@cwd'` in `args` become the selected conversation's root and working folder, `'@term:<shell|run|exec>'` the id of the newest running terminal of that kind, and `'@browser'` the server tab the last `{ browserOpen }` step opened. Then it waits until the `ready` selector shows inside the visible tab and, when given, until `readyJs` (an expression; `h` is the tab's area) is true. A kind that is not registered (the feature is off in this demo) is reported with a `  !` line. In `shots.js`, use the helpers:

```js
prep: paneFile('src/cart.js')                                   // a file tab (path relative to the working folder)
prep: paneFile('docs/rounding.md', { view: 'source' })          // then press one of its view buttons (source | preview | diff)
prep: sidePane('termout', { id: '@term:exec' }, TERM_READY, { readyJs: termShows('…') })   // another kind: kind, args, ready, options
```

The terminal shots (`side-pane-terminal`, `side-pane-terminal-ask`, `side-pane-terminal-output`) need no shell, node-pty or Codex on this PC: `capture.js` points the demo server's `AGENT_CHAT_TERMINAL_PROVIDER` at `demo-pty.js`, a scripted terminal that starts no process. It looks like PowerShell (`PS W:\shop-cart> `) and prints what `world.js` puts in `PTY` (written to `W:\_demo\pty.json`): `git status -s` and `npm test` for a shell the user opened, and the prompts of `git push origin main` for a command a model runs. The steps `{ termInput }`, `{ waitTerm }` and `{ closeTerms }` type into a terminal, wait for its output and close every terminal after the shot (a terminal that is still running would come back as a tab in later side pane shots). The input request is an auto turn of the fake Claude that calls the window's terminal tool (`{ terminal: 'run' | 'ask_user' }` in a scenario, the real `/api/agent/terminal` path); the "Command output" tab is a Codex turn run through app-server (`codexRunner: 'appserver'` for that shot only), where `demo-cli.js` answers as `codex app-server` and sends the command's output line by line, then waits until the shot's `{ release: 'termout' }`.

The browser shot (`side-pane-browser`) needs Google Chrome or Chromium, which the demo server itself starts headless with its own profile under `W:\_demo\state\browser-profile` (the home folder `W:\_demo\home` does not stop it). The page is a demo site that `capture.js` serves on loopback only (`startSite`, the cart page of `world.js` `sitePage()` in the run's language), on port 5173 so that the address bar reads `http://localhost:5173/`; if that port is busy another one is used and a `  !` line says so. The shot waits until the picture stream sends frames at the tab's own width with the page's title, then 1.5 seconds more, and closes the server tab afterwards (`{ browserClose: true }`), since server tabs show in every window. `{ browserOpen }` opens the tab for the conversation picked on screen at that moment (the side pane shows tabs per conversation).

## Pitfalls

- A headless Chrome window narrower than 500 px is laid out at 500 px and then cut. The width is set with `Emulation.setDeviceMetricsOverride` (`cdp.js`).
- Shooting after scrolling the top-level window gives black pictures. Scroll a scrolling area inside the page instead (`#scroll` and so on; the `scroll` step of `prep`).
- Going from `/#c=a` to `/#c=b` changes only the hash and does not reload the page. `cdp.js` opens a blank page in between every time.
- The window language is one value per server, so one demo server cannot shoot both languages. That is why each language gets new demo records and its own server.
- The open list of a native select box (`<select>`) and the browser's confirmation dialogs do not appear in screenshots.
- The card of a stopped or failed turn is not a live card (`#live`): it is drawn again inside the conversation (`#list .card.ended.stopped`, `.failed`) from that turn's record. Wait for that card before shooting.

## Putting pictures into the docs

In the docs, a picture goes in as a block with the one picture of the document's language (`images/<lang>/dark/<name>.png`), at its own size: a picture narrower than the page keeps its pixel width, a wider one takes the full width. Blocks are made with the tool, not by hand.

```
node scripts/docs/embed.js               turn old picture lines into blocks, and the old light and dark pair blocks and blocks
                                         pointing at a light picture into blocks of the one dark picture; add the language switch line
node scripts/docs/embed.js --relayout    recompute block widths after picture widths changed
npm run docs:check                       check the structure, links and pictures of both editions
```

- Write one line `![description](../images/<name>.png)` in a Korean doc and run `embed.js`: it becomes a block of `images/ko/dark`. An English doc gets an `images/en/dark` block the same way.
- When you add or change a picture, put it into the Korean and the English doc in the same order. `npm run docs:check` reports an error if the picture order differs, a picture is missing (in either language), a PNG under `docs/images` is used by no doc and no catalog, anything of the light theme is left (a light and dark pair block, a picture in a `light` folder, a block pointing at a light picture), or a picture is not in its language's `lang-check.json` or differs from it.
- When you edit this guide, edit the Korean (`README.ko.md`) and the English (`README.md`) edition together and record them with `npm run docs:stamp`.

## Files

| File | What it does |
|---|---|
| `capture.js` | The whole run per language (drive, server, demo records, shooting, cleanup) and the catalog of each language |
| `shots.js` | The list of shots (declarative) and the Korean catalog's text |
| `shots.en.js` | The English catalog's text, by shot name |
| `world.js` | The invented project files, request texts and fake models' scenarios (a Korean and an English world) |
| `ui.js` | Window text in the run's language (looked up in the English dictionaries; count and note marks as in the product) |
| `lang-scan.js` | The language check of a picture (run in the page before the shot) and what its result means for a run language |
| `demo-cli.js` | Fake claude/codex/agy (plays scenarios in the real CLIs' output formats) |
| `demo-server.js` | Wrapper that sets neutral machine facts and blocks the registry seed, then starts the server |
| `cdp.js` | Headless Chrome and the DevTools protocol |
