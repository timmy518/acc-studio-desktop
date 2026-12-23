# Moving to a central NAS server

**English** | [한국어](../ko/nas-central.md)

Since ACC Studio 1.10.0, one Docker container on a NAS can handle requests from every device. Choose the [dedicated Compose configuration](../../deploy/central/compose.yaml) to enable it. Updating an existing PC server or [legacy cluster](cluster.md) leaves its storage and execution mode in place.

## Where data lives

| Location | Contents |
| --- | --- |
| `instance/data` on the NAS | Conversations, session links, settings, attachments, token history, queued jobs and results, project originals and the version database |
| `instance/keys` on the NAS | The original key for the journal and vault. Protect it separately and restore it with the data. |
| `instance/backups` on the NAS | Server backups. Use `snapshot` below to keep a separate full recovery point including project originals and the key. |
| Worker PC | Model CLIs and subscription sign-ins, worker profile, working copies, download cache and results awaiting delivery |
| Viewing device | The connected server's UI and drafts. Windows only saves recent excerpts if you opt in. |

Use a native file system on a NAS volume for `data`. Never open the SQLite database over a mapped drive or let two containers write to the same directory. Devices open the same conversations and jobs on one server. The server ID is a public identifier for matching addresses. Each address still requires trusted HTTPS and an ACC sign-in.

**Worker sign-ins** · Sign in through [AI accounts](settings.md#ai-accounts) on the worker PC, then choose the PC and account name on the paired coordinator. The worker advertises identifiers and account names. Login files stay on the PC. The named profile must be available on that PC. An account with the same name on another worker cannot take over. The default **Existing CLI login** follows the assigned PC’s CLI settings.

**Multiple Antigravity accounts** · Sign in with Google on each execution PC and choose **Save current account** to name the login. On the coordinator, open a chat and select a name and PC under **AI accounts → Antigravity → This chat**. Each PC advertises only the name matching its active login. Chats on different PCs can use different accounts at once. If an account becomes unavailable, sign back in on its PC or choose a different PC for that chat.

## Estimating space per project

Open **Tools ▾ → Central NAS · Work settings** or `/cluster`, then select the project and worker. Before saving, click **Estimate space** to see the selected file count, total size, possible extra cache space and free space on the connected PC.

<p align="center">
  <img src="../images/en/dark/cluster-nas.png" alt="Selecting project files and estimating space" width="100%">
</p>

| Choice | Originals and work |
| --- | --- |
| Get a working copy from the NAS (`copy`) | The NAS holds the originals. Leave includes empty to get all eligible files. Selecting paths fetches just those files and subtrees. |
| Chat and attachments only (`chat`) | Start in an empty folder. Newly created eligible files go back to the NAS. |
| Use an existing folder on a specific PC (`bound`) | Work directly on that PC. Originals stay there. The NAS records the conversation, work history and detected file names. Back up the originals separately. |
| Hold until the source is connected (`hold`) | Conversations remain readable and new runs for the project are blocked. |

- Enter one project-relative path per line, such as `src`, `public/icons` or `package.json`. Excluding `build` skips that name at any depth. Excluding `src/build` skips only that subtree. Wildcards are unsupported.
- The transfer skips vaults, `.env`, `.git`, `node_modules` and some sensitive file names. Review the selection because names alone cannot identify every secret. Resolve links, special files, names unsupported by Windows and case-only collisions in advance. Preserve Git history in the original repository.
- The PC fetches long file lists in pages. One request can carry up to 128 small project files totaling 512 KiB. Larger files travel in chunks. These are transfer sizes, so the full attachment count and size can exceed them.
- The PC download cache defaults to 2 GiB. Use `--cache-gib 0` to disable it. The lower of the project and PC limits applies. Trimming this cache leaves active files, retained copies and unsent results alone.
- A fresh checkout of 512 MiB plus 80 MiB of attachments needs 592 MiB. Caching every project file adds up to 512 MiB. Allow extra room for parallel runs, build output, retained copies and recovery folders. A full build that needs 100 GiB still needs that working space.
- Starting with server 1.11.4, GPT, Claude and Antigravity can work in the same PC folder (`bound`) at the same time in one chat. Send from the same device or another laptop, select multiple agents together, or have one agent pass your instruction to another. Two simultaneous jobs need two available worker slots.
- Concurrent edits to one file can overwrite each other. Assign different files or run one agent in read-only mode. Regular requests to the same agent in one chat run in order. Writes from separate chats sharing a folder or from projects bound to overlapping parent and child folders still wait their turn. Only the relationships between aliases reach the NAS. Keep the paths on the PC and use one worker profile for each folder.
- For a write, the NAS compares the original hashes before applying the changes. If another device edited the same file first, the whole patch is held. Compare the NAS original with `central/runs/<task-id>/files` on the PC and merge the changes you want. Keeping a verified copy lets a later turn in the same session reuse matching files.

## 1. Preserve the old server and rehearse the migration

Run the commands from the program directory on a PC with Node.js 24. Back up the installed files, startup command, Desktop connection settings, original projects, conversations, attachments, version database and original encryption key. Copying a live SQLite file on its own can omit changes in the WAL. `stage` uses the SQLite backup API. Stop writes before the final migration to keep the other files at the same point in time.

Put the project plan in a private directory. Each key is a folder recorded by the old server. Set `source` if its files now live elsewhere. Keep the mapping between PC folders and new NAS paths in the private output file `paths.json`.

```json
{
  "C:/Projects/storefront": {
    "mode": "copy",
    "archiveAll": true,
    "include": ["src", "public/icons", "package.json"],
    "exclude": ["dist", "build"],
    "cacheGiB": 2
  },
  "C:/Projects/local-tools": { "mode": "bound" }
}
```

```powershell
node deploy/central-data.js size --plan "D:/Private/projects.json"
node deploy/central-data.js stage --preview --handoff "D:/Original/handoff" --db "D:/State/work-versions.sqlite" --master-key "D:/Keys/master.key" --password-file "D:/Private/password.txt" --plan "D:/Private/projects.json" --worker-id primary --native --out "D:/Private/rehearsal"
node deploy/central-data.js verify --out "D:/Private/rehearsal"
```

- `size` compares the project bytes going to the NAS with the working files for one run of each copied project. Add space for the database, messages, backups and build output. With `archiveAll: true` the NAS receives the eligible originals subject to exclusions and `include` applies only to the PC checkout. Otherwise only the selected paths are migrated.
- Unlisted folders are on hold by default. `--bind-existing` binds existing C drive folders to the original PC. That can include temporary folders. Review `paths.json` and prefer an explicit plan. Use `--native` only with the original PC that still holds the same model accounts and sessions.
- **Check account choices.** If the PC server saved default or per-chat choices, `stage` records their count in `report.json` under `counts.accountChoices`. Named profiles, their sessions, usage, child usage and limits are tied to the PC specified by `--worker-id`. Existing CLI logins keep automatic selection. Sign-in files stay on the PC. After connecting the PC, check the default and per-chat choices in **AI accounts**. If a selected profile is unavailable, reconnect the original PC or choose another account. If invalid choices stop migration, check the account settings on the source PC and rerun the command with a new destination.
- If your server has a login hash, pass that file with `--login-hash` in place of `--password-file`. To rewrite old upload paths in messages, pass `--upload-prefix "D:/Original/handoff/uploads/"`. Existing sign-in cookies and automatic pushes are left behind. Review any external material locations separately on the NAS.
- Compare conversation, session, attachment, usage and work counts in `report.json` and check `changed` and `preview`. Run `verify` before the first startup modifies the database. It checks file hashes, the key, database integrity and the server ID. Each operation needs a new destination. A `--preview` copy refuses activation.

- With Git installed, `stage` copies the bare Git repositories that ACC manages under `project-git` beside the database. It verifies the objects and refs with `git fsck` and leaves out hooks, remote addresses and machine settings. Check `counts.managedGit` and `counts.verifiedJournal` in the report. Verification opens every encrypted file history entry using the original key and checks the directory list, including empty project folders.

## 2. Start in read-only mode on the NAS

Keep real projects and secrets outside the source repository and image build inputs. Attach them only at the dedicated paths under `deploy/central` in the deployment copy. Use separate instance directories for the rehearsal and final cutover. Leave the running installation alone.

1. For a migration, transfer `data` and `keys` securely into `instance/data` and `instance/keys`. Create `instance/backups`, `instance/tls` and `instance/network-state`. Keep `worker` on the PC. Copy `manifest.json` to verify the transfer again on the NAS, then store it separately. For a completely empty installation only, run `node deploy/central-prepare.js deploy/central/instance` from the program root.
2. As the NAS administrator run the following commands from `deploy/central`. Once `central` is healthy, `tailscale` starts. Check that `status` reports `standby` as `true`. Limit access to the service account, data, keys and network state.

```sh
docker compose up -d --build
docker compose exec -u node central node deploy/central-control.js status
docker compose exec -u node central node deploy/vault-cli.js auth-status
docker compose exec tailscale tailscale status
docker compose exec tailscale tailscale serve status
```

To set or reset the first sign-in password, use `docker compose exec -u node central node deploy/vault-cli.js set-password` in a private console. Store the displayed recovery code separately. For an existing password, test it on the new sign-in page.

<p align="center">
  <img src="../images/en/dark/chat-nas-standby.png" alt="The read-only chat screen before activation" width="100%">
</p>

## 3. Check the three addresses

| Route | Setup and checks |
| --- | --- |
| LAN HTTPS | Put a trusted certificate chain `fullchain.pem` and private key `privkey.pem` under `instance/tls`. Set `ACC_LAN_IP` in the Compose `.env` file to the NAS interface on the LAN, then recreate the container. For example, use `https://lan.example.org:47873` if local DNS resolves that name to the NAS and the certificate matches it. The listener stays off without a certificate. |
| Tailnet HTTPS | Follow the private sign-in instructions in the `tailscale` container to join your tailnet. If needed, use `docker compose exec tailscale tailscale login` in a private console. Enable HTTPS for the tailnet and allow only approved devices to reach port 443. Use the actual name reported by `tailscale serve status`. |
| Existing HTTPS | Keep the current route and connect a separate test host in the NAS reverse proxy to `http://127.0.0.1:47872`. Forward the original Host and HTTPS headers. Record the original destination. |

The configuration uses [Tailscale's container settings](https://tailscale.com/docs/features/containers/docker/docker-params) and [Serve](https://tailscale.com/docs/features/tailscale-serve). ACC owns the network namespace. A separate container sends private HTTPS traffic to **tunnel port 47864, which requires sign-in**. Funnel is off. Keep `network-state` unique to this device. [Tailscale on Synology](https://tailscale.com/docs/integrations/synology) is a separate option for NAS administration.

Use the most recent sign-in link in the container logs and keep it private. The `30m` value of `TS_BOOT_TIMEOUT` prevents a restart every 60 seconds while you sign in. It limits container startup time. Request a fresh sign-in link if yours expires. For an existing [DSM project](https://kb.synology.com/en-global/DSM/help/ContainerManager/docker_project?version=7), update the Compose file, choose **Action → Build**, then **Start**. Restart alone preserves the old settings. Issuing an [HTTPS certificate](https://tailscale.com/docs/how-to/set-up-https-certificates) puts the device’s fully qualified domain name in a public log.

In a browser, open an available address directly. Compare `id` at `/api/central/identity` for all addresses. Confirm that each blocks guest access to conversations and opens the same chat after sign-in. Never register a different server, another data copy or a proxy that still points to the original PC as an alternate.

## 4. Switch to one writable server

1. Review jobs and schedules on the original server and pause new submissions. Once work has drained, stop its automatic launcher and writer. Leave the original files and settings in place.
2. Repeat `stage` into a new directory, omitting `--preview`. Both `changed` and `preview` must be `false`. Run `verify` and deploy the final copy as in step 2. Use its new server ID and worker folder. Retire the rehearsal profile.
3. Check the conversations, attachments, work history, usage and project originals. Replace `SERVER_ID` with the final ID from `status`. The server checks for unfinished jobs and verifies a backup before enabling writes. A failed backup leaves the server in read-only mode.

```sh
docker compose exec -u node central node deploy/central-control.js activate SERVER_ID
docker compose exec -u node central node deploy/central-control.js status
```

## 5. Connect a worker PC

For the original PC, use `worker` from the final migration. For an empty installation or another PC, issue a separate profile per PC with the commands below. In the second command substitute the issued path and a new, private destination. Transfer it securely to that PC only, then remove the transfer copies. The profile contains both the encrypted cluster credential and its key.

```sh
docker compose exec -u node central node deploy/central-control.js enroll SERVER_ID
docker compose cp central:/tmp/acc-worker-XXXXXX ./worker-transfer
```

Install the same program version and the required model CLIs on the worker, then sign in to the model accounts. The first line configures and starts the worker. Use only the second line on subsequent starts. Omit `--alternatives` for a single address.

```powershell
node bin/worker.js --home "D:/Private/worker" --coordinator https://lan.example.org:47873 --alternatives https://studio.example.org,https://proxy.example.org --max-jobs 2
node bin/worker.js --home "D:/Private/worker"
```

### Connect Chrome on a worker

Use server and worker version 1.11.3 or later. Start only the PCs you want to use for pairing with the command below. The profile must already have the coordinator ID. Specify the flag each time. Stopping the worker ends its connections.

```powershell
node bin/worker.js --home "D:/Private/worker" --chrome-tabs
```

Enable **Allow driving the browser from other devices**. Migration retains this setting. To change it on a NAS, ask the model in a direct turn to set `sidePane.remoteBrowser` and approve if prompted. In [Connect a Chrome tab](side-pane.md#connect-a-chrome-tab), choose the **PC running Chrome** and enter the code there. Check worker IDs if two names match. You select the tab yourself. The PC listens on loopback only. The worker uses its existing NAS connection to relay requests and results. A read-only migration preview cannot accept workers.

The worker checks each address for a matching active server ID without credentials before connecting. To bind a PC folder, supply a JSON file such as `{"source":"C:/Projects/local-tools"}` with `--bindings` and select that PC and `source` in the window. Connect trusted PCs only. The Windows account and model permission mode determine what the CLI can do on the PC.

## Interruptions and reconnection

- A request waits in the NAS database while no eligible worker is connected. A worker starts the CLI only after accepting ownership. After a server restart, only unclaimed jobs are eligible for reassignment. Long runs use the configured turn timeout.
- Use `GET /api/job?id=JOB_ID` to check the result after a restart or after a completed job leaves memory. The central server reads the status from the receipt and the answer from the visible conversation history. It keeps no second copy of the answer. Results from deleted conversations stay hidden. Model tools retain the same conversation access checks.
- Retrying an unacknowledged send with the same content in the same tab reuses its request ID. A fresh submission on another device is a separate instruction. If the outcome is unclear, check the queue and work history first. File conflict detection cannot undo actions in external services.
- Reconnect a temporarily offline PC using the same worker profile. It delivers finished results and missing progress records. If the worker process exits during CLI execution, the worker retains the copy and avoids automatically repeating the command. Only after confirming that the PC has stopped working, use **Review interruption** and the task ID to block late publication.
- The original PC can continue an available native model session. Another PC receives context from the conversation history on the NAS. Each PC keeps its own native sessions and account sign-ins. The worker relays approval requests and the conversation tools allowed for the session to the central server.
- At the end of a Codex turn the worker sends usage for native children of that session. The child ledger keeps only a hashed thread identifier, timestamp, model and token counters. Repeated cumulative measurements contribute only the increase.
- During a full NAS outage, Windows Desktop can open opted-in recent excerpts or a separate emergency workspace. Emergency history stays separate. After recovery, bring only the required information back into the original conversation.

## Cancel the switch or restore a full recovery point

**Before enabling writes**, stop the rehearsal containers. Restore the original startup command and addresses if you stopped the original server. **After enabling writes**, keep the original server off. Pause new submissions and drain all jobs and transfers, then follow these steps. Substitute the actual `SERVER_ID`. Run the last three commands in an environment with Node.js 24 and secure access to the instance directory.

```sh
docker compose exec -u node central node deploy/central-control.js rollback SERVER_ID
docker compose exec -u node central node deploy/central-control.js status
docker compose stop
node ../central-data.js snapshot --from ./instance --out /private/cutover-backup
node ../central-data.js verify --out /private/cutover-backup
node ../central-data.js restore --from /private/cutover-backup --out /private/restored
```

`rollback` makes a verified backup and puts the central server in read-only mode. Take the snapshot after the container has stopped. Keep a protected copy of the data, project originals, original key and verification manifest on a separate disk. Sign-in cookies, TLS private keys and the Tailscale device identity are excluded. `restore` requires a new destination and checks the files and database again.

- To recover on the same central release, detach and preserve the old instance. Mount the restored folder as `instance`, restore certificates and connectivity, compare the read-only state and activate it. Never serve two copies with the same server ID at once.
- To return to the previous PC setup, leave the new server stopped. Restore the original startup command, connection settings and proxy destination. Work after the switch does not flow back automatically. Compare the required conversations and files with the new snapshot and keep the databases separate.

[Legacy cluster](cluster.md) · [Security and access](security.md) · [Operations](operations.md)
