# ACC Studio detailed docs (English)

**English** | [한국어](../ko/README.md)

> As of 2026-12-15 · v1.9.0

These guides cover ACC Studio Desktop and its bundled server. The Korean edition with the same content and structure is in the [Korean detailed docs](../ko/README.md) under the same file names. To go back to the top-level README, open the [English README](../../README.md) or the [Korean README](../../README.ko.md). The list of screenshots used in the docs is in the [screenshot list](../images/en/catalog.md) (the window has a single theme, so the screenshots have a single look).

## If you are new, read them in this order

For Windows installation or connecting to an existing server, start with the [desktop guide](desktop.md). To operate a server yourself, follow the list below.

1. [environment.md](environment.md) — first see how the author actually uses it.
2. [getting-started.md](getting-started.md) — install it and send your first conversation. Be sure to register the hooks.
3. [screens.md](screens.md) — see what is where on each screen.
4. [features.md](features.md) — skim the features you can use.
5. [permissions.md](permissions.md) — read it before choosing a permission.
6. [version-control.md](version-control.md) — learn how to read the work record.

After that, pick the docs you need from the list below.

## Getting started

- [desktop.md](desktop.md) — Windows installation, three connection modes and build verification.
- [environment.md](environment.md) — The author's actual setup. One PC + NAS, what lives where, what has not been verified in this setup.
- [getting-started.md](getting-started.md) — Installation and initial setup. Requirements, first run, what a first-time user must adjust, hook registration, four ways to run, updating and removing.
- [how-it-works.md](how-it-works.md) — How it works. How one request becomes an answer and a record, the shared record and the hooks, where data is kept, URL list.

## Screens and features

- [screens.md](screens.md) — Screens. The chat window, login, work history, backup and cluster screens explained with screenshots.
- [lead-mode.md](lead-mode.md) — Choose a lead, assign workers manually or automatically, send follow-ups, stop work and manage concurrency.
- [features.md](features.md) — Features and usage. Sending, handling conversations, models working together, how finished turns are marked (done, stopped, failed), schedules, snapshots, usage, context usage, the look and colours, the ⚙ Settings panel and more.
- [side-pane.md](side-pane.md) — Side pane. The panel on the right that opens answers' file links and **Changed files** as tabs, the text, preview, picture and turn-change views, which files it can open, terminal tabs (a shell, models' commands and input requests, the output of Codex's commands), browser tabs (this PC's Chrome, pages a model opens and **Continue**, address limits), [pairing a signed-in Chrome tab](side-pane.md#connect-a-chrome-tab), reloads and restarts, the limits on other devices, width and phone layout.
- [permissions.md](permissions.md) — Permissions and approval cards. What Safe, Auto, Bypass, Read-only and Plan only do for each model, approval cards, security limits.

## Work records (version control)

- [version-control.md](version-control.md) — Work records. What is recorded and when, how to read `/versions`, working again from a past point, storage location and size.
- [projects.md](projects.md) — Project registration and auto-push. Folder-group projects, folders registered with the work record, conditions for GitHub auto-push and what the commits look like.
- [backup.md](backup.md) — Automatic backup and restore. Backup locations, what is included, retention rules, encryption, restoring by command.

## Agents

- [agent-tools.md](agent-tools.md) — Internal tools models use. What each tool does, its arguments, when it is provided, differences by permission, waiting times.
- [mcp.md](mcp.md) — MCP servers. The three MCP servers, how they attach to each CLI for every turn, adding your own MCP server.
- [agent-settings.md](agent-settings.md) — What you can hand to agents. Handing over settings, handling other conversations and models, records and work branches, limits.

## Settings

- [settings.md](settings.md) — Full settings list. Defaults, allowed values and when each setting changed on screen takes effect, and whether agents can change it.
- [settings-env.md](settings-env.md) — Environment variables, arguments, settings files. Run commands and arguments, every environment variable, locations of settings and state files.

## Operations and security

- [remote-access.md](remote-access.md) — Access from outside. How to choose between the same network, the Tailscale app, Tailscale Funnel and a NAS reverse proxy, and the setup steps for each. You download connection programs yourself from their official sites.
- [security.md](security.md) — Login, remote access, secret vault. What counts as this PC, login cookies and failure lockout, the two password methods, `--lan`, `--proxy` and `--tunnel-port`, files never to commit.
- [nas-central.md](nas-central.md) — Central NAS migration and rollback, Tailscale access, PC storage and recovery after an outage.
- [cluster.md](cluster.md) — Multi-device cluster and NAS Docker. Connecting workers, how jobs are sent and received, NAS Docker setup, Git Smart HTTP and WebDAV.
- [operations.md](operations.md) — Operations and troubleshooting. Keeping the server running, **Restart server**, Claude CLI auto-update, billing caution, logs, troubleshooting table, tests.

## Other documents

- [Screenshot list](../images/en/catalog.md) — the screenshots used in the docs and how they were taken. The list of Korean interface screenshots is in the [Korean screenshot list](../images/ko/catalog.md).
- [history.md](history.md) — Development history in brief. What was changed and why, from the first problem statement on 2026-11-04 to the first public release.
- In-depth design docs: [design/work-versions.md](design/work-versions.md) (work version trial), [design/context-versions.md](design/context-versions.md) (turn context), [design/records-by-conversation.md](design/records-by-conversation.md) (work records by conversation).
- Changelog [CHANGELOG.md](../../CHANGELOG.md), contributing and issues [CONTRIBUTING.md](../../CONTRIBUTING.md).
- Korean detailed docs: [docs/ko](../ko/README.md).
