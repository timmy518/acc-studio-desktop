# Automatic backup and restore

**English** | [한국어](../ko/backup.md)

> As of 2026-12-15 · v1.9.0

ACC Studio automatically backs up the work history database and the conversation records. With no settings at all it backs up to a folder on this PC, and you can add a NAS shared folder or an external disk as an **Extra location**. A backup is made of "points", which hold only what changed, and occasional "full backups". Restoring is done with a command, not on screen.

## Contents

1. [When and what is backed up](#1-when-and-what-is-backed-up)
2. [Backup locations](#2-backup-locations)
3. [Backup screen (/backup)](#3-backup-screen-backup)
4. [What is included and what is left out](#4-what-is-included-and-what-is-left-out)
5. [The three folders inside the backup folder](#5-the-three-folders-inside-the-backup-folder)
6. [Retention rules](#6-retention-rules)
7. [Encryption and the secret vault](#7-encryption-and-the-secret-vault)
8. [Restoring](#8-restoring)
9. [When you have only one disk](#9-when-you-have-only-one-disk)
10. [Old-style backup files](#10-old-style-backup-files)
11. [Things to know](#11-things-to-know)

## 1. When and what is backed up

- **When it is on**: work history has to be on ([version-control.md](version-control.md)). If you turn work history off with `WORK_VERSIONS_DISABLE=1`, there is no automatic backup either.
- **When a point is made**: when a **successful** turn that left a version in work history ends, it is queued for backup. The server checks the queue every 5 seconds, gathers the queued turns and makes one point per location. Turns that end in the meantime share the same point.
  - A turn that left no version because no file changed does not make a point. A turn in a tracked folder leaves a version even when no file changed, so it does make a point.
  - A failed turn does not make a point. It is included in the point of the next successful turn.
- **Cleanup**: every 10 minutes it checks, for each location, whether a full backup is due (every 7 days by default) and deletes old points according to the retention rules.
- **How it runs**: backup runs in a separate process from the server, so it does not freeze the chat window. Even if two servers use the same database, only one backs up at a time.

## 2. Backup locations

### 2.1 This PC (default location)

- On by default.
- If you do not set a folder, it uses a `backups` folder next to the data folder. If the state folder is `<data folder>/handoff/state`, it is `<data folder>/backups`. In the basic launch with `npm start`, it is `<program folder>/backups`.
- If the folder does not exist, it is created.

### 2.2 Extra location (optional)

- A folder outside this PC or on another disk, such as a NAS shared folder, an external disk or a cloud sync folder. Use a drive path mapped in Windows (`Z:\…`) or a UNC path (`\\NAS\share\…`). It must be an absolute path.
- **It does not create the folder.** The folder must already exist.
- **When it is not connected** (the share is not attached or the disk is unplugged): only that location is recorded as failed, and the This PC location keeps being backed up. A failed location is retried from 30 seconds later, doubling the interval after each failure up to one hour, and it keeps trying. Once it reconnects, the turns that piled up are backed up as one point. The backup screen shows **Cannot open the folder. Backup resumes once it is connected.**, and when that location's last point or full backup failed, a line **⚠ The last backup point failed (time): reason** / **⚠ The last full backup failed (time): reason** sits under it even if another location succeeded. The status API's last result, too, counts as success only when every location succeeded, and is marked `partial` when only some did (since 1.5.0).

### 2.3 Setting it with server environment variables

- If you give `NAS_BACKUP_DIR` when starting the server, that folder becomes the extra location.
- In that case **backup file encryption is on by default.** You must also give `BACKUP_PASSPHRASE` (8 characters or more); without it, automatic backup stops with the problem **Set a server backup passphrase of at least 8 characters.** To skip encryption, also give `NAS_BACKUP_ENCRYPT=0`.
- The extra location box on the backup screen is greyed out and locked, with **(server setting)** added.
- Once you press **Save settings** on the backup screen even once, the screen settings replace the server environment variables from then on. If you save while the extra location box is locked, the screen setting's extra location (usually empty) is used, so the extra location set by the environment variable is no longer used.
- The list of environment variables is in [settings-env.md](settings-env.md).

## 3. Backup screen (/backup)

### 3.1 Where to open it and conditions

- **Tools ▾** → **Automatic backup · secret vault** at the top of the chat window.
- It can be viewed and changed **only in a window opened on this PC** (`http://127.0.0.1:<port>` or `http://localhost:<port>`). In a window opened from another device or an outside address, the screen opens but every button shows "This setting can only be viewed and changed in a window opened on this PC (http://localhost:<server port>). …". The port in that message is the port the server is listening on now. The exception is NAS Docker coordinator mode with remote access allowed and a signed-in window ([cluster.md](cluster.md)).

<p align="center">
  <img src="../images/en/dark/backup-overview.png" alt="Automatic backup screen: three buttons at the top, the status box, and Change settings collapsed" width="100%">
</p>

*Each part is explained in the matching section of the [screen guide](screens.md#automatic-backup).*

### 3.2 The top buttons and the status box

When the screen opens, it reads the status once and shows it in the box below.

- **Reload backup status**: reads the status again.
- **Secret vault status**: shows as JSON whether the vault file and master key exist, the key fingerprint, the names of stored items (values are not shown) and errors.
- **Back up and verify now**: makes one point now at every location that is on, actually restores that point into a temporary folder at each location to check it, and then runs cleanup. It starts right away with no confirmation dialog. While it runs, **Restart server** is refused. When it finishes, you see **Backup and restore check finished.** (or **Failed at some locations.**) and, for each location, "Point size, n new chunks (size), restore check passed".

How to read the status box:

| Line | Meaning |
|---|---|
| `This PC · path (default location)` | The This PC location and folder. With **(off)** added, it is off |
| `Extra location · path (server setting)` | The extra location. `Extra location · off` means none is set |
| `n restore points · n full backups · n chunk packs · size · last point: … · last full backup: …` | What is at that location (section 5) |
| `No backup points yet.` | The location opens but has no points |
| `Cannot open the folder. Backup resumes once it is connected.` | The extra location is not connected |
| `n old-style backups · size (not deleted automatically)` | Section 10 |
| `Keep: latest 20 + one per day for 30 days · full backup: every 7 days, 4 kept · …` | Retention rules (section 6) and format: **Encrypted archive (AGBK02)** or **Path-only integrity archive (AGBK03)**, then the **vault key:** fingerprint |
| `Auto backup is off.` | Both locations are off |
| `Problem: …` | A settings problem or the reason for the last failure |
| Lines under `Recent work:` | The last 8 turns: first 8 characters of the version, git commit, `This PC: Done`/`Waiting`/`N/A`, `Extra location: …`, error |

### 3.3 Change settings

Expanding it shows the following boxes.

**This PC**

- **Back up to a folder on this PC**: on or off.
- **Folder (leave empty for the default location)**: the grey text in the box is the default location path.

**Extra location (optional)**

- **Also back up to the extra location**: on or off. It cannot be turned on while the folder box is empty.
- **Folder (Windows mapped drive or UNC path)**.
- **NAS login account (optional)**, **NAS login password (optional · saved to the secret vault when entered)**: the account is saved in the settings file and the password in the secret vault. **However, the current code has no part that connects to the NAS with this account and password.** They are only saved and never used, so sign in to and connect the NAS share in Windows beforehand.

**Retention rules**

- **Number of recent points** (1–1000), **Days to keep one per day** (0–3650), **Full backup interval (days, 0 = never)** (0–365), **Number of full backups** (1–100). A value outside the range gives an error when you save.

**Encryption**

- **Encrypt backup files too (on your own PC or personal NAS you can turn this off and use paths only)**.
- **Backup file password (8+ characters · saved to the secret vault when entered, never stored in plain text)**: if the grey text in the box is **Stored in the secret vault (enter only to change)**, one is already saved. Leaving it empty keeps the existing password.

**Buttons**

- **Save settings**: takes effect right away. You do not need to restart the server.
- **Turn off auto backup**: after the confirmation dialog "Turn off auto backup? Backups stop on this PC and at the extra location. Existing backups are not deleted.", it turns off both locations. To turn it on again, check the boxes and press **Save settings**.

Settings are saved in `<data folder>/handoff/state/backup-settings.json` (no secrets) and in the secret vault (secrets).

<p align="center">
  <img src="../images/en/dark/backup-settings.png" alt="Change settings expanded: This PC, extra location, retention rules and encryption boxes with Save settings and Turn off auto backup" width="781">
</p>

<p align="center">
  <img src="../images/en/dark/backup-run-done.png" alt="The status box after pressing Back up and verify now" width="785">
</p>

*The top two lines are the results of this backup and restore check (per location); below them is the usual status.*

<p align="center">
  <img src="../images/en/dark/backup-remote.png" alt="Pressing a button on the /backup screen opened from another device" width="100%">
</p>

*The message "This setting can only be viewed and changed in a window opened on this PC (…)." appears at the top, and the status box is empty.*

## 4. What is included and what is left out

| Kind | Content |
|---|---|
| Included: work history | The work history database (`work-versions.sqlite`). File versions, file content chunks, turn context records and the project registry are all inside it. It is copied safely even while the server is running |
| Included: branch repositories | Studio's jj repository and workspaces, the Dolt database, the local git export repository (if any) |
| Included: materials | Material files declared in a registered folder's `work-context.json`, the shared materials folder, the NAS materials list (catalog) and the materials published there |
| Included: conversation records | The shared record `handoff.jsonl`, the state files in the state folder (conversation names, ⚙ settings, schedules, usage, session links and other `.json` `.jsonl` `.md` `.txt` files), work step records (`state/steps`), attachments (`uploads`), the `digests` and `imported` folders |
| Left out: sign-in and secrets | `webchat-logins.json`, `login-auth.json`, `secrets.enc.json` (the secret vault), `master.key`, `webchat-token.txt`, `password.txt` (and `비밀번호.txt`, its name up to 1.3.0), the sign-in password folder `access` |
| Left out: the project code folders themselves | Working folders and registered folders are not copied whole. But the file contents work history captured (before and after each turn) are inside the database, so they are included |
| Left out: other | Each company CLI's session files and personal settings, external SQL server originals, the chat window's **Changed files** helper record (`turn-files.jsonl`), values saved in the browser (the finish notification, the model chosen in the composer, the tabs left open in the side pane and so on), the side pane browser's own profile (`<state folder>/browser-profile-chrome`, with its sign-ins and cookies) |

## 5. The three folders inside the backup folder

At each location, three folders are created under `<location>/agentchat-backup/`.

| Folder | Files | Meaning |
|---|---|---|
| `store/` | `pack-<time>-<random>.agpack`, a `.keys` file with the same name, (when encrypted) `store.json` | **Chunk packs.** Content chunks of the work history database (file contents, long tool output) are stored only once per location. A chunk is named by its hash and never changes, so a new point adds only the chunks that location does not have yet. `.keys` is the list of chunks in the pack. When 24 small packs pile up, they are merged into one |
| `points/` | `point-<time>-<version>-<random>.agbackup` | **Restore points.** A small file holding the database with its content chunks emptied (all rows and hashes kept), the conversation records, the branch repositories and the materials. The search index is left out to keep it small and is rebuilt on restore. Restoring needs the `store/` of the same location |
| `full/` | `full-<time>-<random>.agbackup` | **Full backups.** A complete file that restores on its own without the chunk packs. Made every 7 days by default; after making one, it runs a real restore check at that location and also restore-checks the newest point |

- Times are in UTC, shaped like `20261209T031500Z`.
- The first point writes every content chunk so far into `store/`, so it is large. Later points are small.
- Temporary files left by an interrupted write (`.tmp-…`) are deleted by cleanup after an hour.

## 6. Retention rules

| Item | Default | Meaning |
|---|---|---|
| Number of recent points | 20 | Keeps the 20 newest points |
| Days to keep one per day | 30 | For 30 days from today, also keeps the newest point of each day (in the PC's time zone) |
| Full backup interval | 7 days | Makes a new one when 7 days have passed since the last full backup. 0 means never. Not made at a location that has no points at all |
| Number of full backups | 4 | Keeps the 4 newest full backups |

- Points and full backups that fall outside these rules are deleted by cleanup (every 10 minutes).
- Chunk packs in `store/` are not deleted (only merged).
- Files outside `agentchat-backup/` are never deleted.
- Where to change them: backup screen **Change settings** → **Retention rules** → **Save settings**.

## 7. Encryption and the secret vault

### 7.1 Two formats

| Format | When | Protection |
|---|---|---|
| AGBK03 (path-only integrity archive) | The screen setting's default, with **Encrypt backup files too** off | Not encrypted. SHA-256 checks only for tampering and damage |
| AGBK02 (encrypted archive) | With **Encrypt backup files too** on and a backup password saved, or the default when set with `NAS_BACKUP_DIR` | AES-256-GCM encryption. The key is derived from the password with scrypt |

- With encryption on, the chunk packs and the `.keys` lists are encrypted too. Instead of chunk hashes, `.keys` holds values re-hashed with a key derived from the password, so the list alone does not reveal what content is there.
- If you change the password, later packs are made with the new password. Packs made with the old password do not open with the new one, so they are not merged and stay as they are; restoring an old point needs the old password.
- If encryption is on but the vault has no password, automatic backup stops with the problem **Backup file encryption is on, but the vault has no backup passphrase.**

### 7.2 How it relates to the secret vault

- The backup password and NAS login password entered on screen are never written in plain text to the settings file or records; they are kept AES-256-GCM encrypted in the secret vault `<data folder>/handoff/state/secrets.enc.json`.
- The master key that opens the vault is outside the state folder, at `<data folder>/handoff/agentchat-secrets/master.key` (changeable with the environment variables `AGENTCHAT_MASTER_KEY_FILE` and `AGENTCHAT_VAULT_FILE`).
- **The vault and the master key are not included in backups.** So if the disk fails, the backup password stored in the vault is lost with it. To open an encrypted backup again, write the backup password down separately.
- If the master key and the vault file do not match, automatic backup stops with the problem **Check the secret vault (master key mismatch or damage).** The vault as a whole is explained in [security.md](security.md).

## 8. Restoring

### 8.1 There is no restore button on screen

Restore from the command line. No screen calls the restore API (`POST /api/work-versions/backup`). A PC server allows access only from a window on that PC. A NAS coordinator (`CLUSTER_ROLE=nas-coordinator`) also accepts signed-in requests from other devices when `WORK_ALLOW_REMOTE=1`.

### 8.2 Choosing what to restore from

- The most recent state: the newest `point-…agbackup` in that location's `points/`. The `store/` of the same location must be there too.
- When the chunk packs are missing or broken: a `full-…agbackup` in `full/`. It restores on its own.
- Old-style files: section 10.

### 8.3 Step by step

1. Open PowerShell in the program folder.
2. If the backup was encrypted, put the backup password in an environment variable.

   ```powershell
   $env:BACKUP_PASSPHRASE = '<backup password>'
   ```

   If it was not encrypted, skip this step.
3. First try a check only (`verify`). It actually restores into a temporary folder and then deletes it.

   ```powershell
   npm run backup -- verify --in "<location>\agentchat-backup\points\point-….agbackup"
   ```

4. If the result JSON has `"ok": true` and no errors, pick **a new folder that does not exist yet** and restore into it.

   ```powershell
   npm run backup -- restore --in "<location>\agentchat-backup\points\point-….agbackup" --to "D:\restore-20261209"
   ```

   - If you moved the point file somewhere else, point to the chunk pack folder with `--store "<location>\agentchat-backup\store"`. The default is the `store/` next to the point file.
   - For a full backup file, give the `full-…agbackup` to `--in`; `--store` is not needed.
   - If you give an existing folder to `--to`, it stops with "An existing path cannot be overwritten. Specify a new folder."
5. When it finishes, the result JSON is printed. Check `restoredTo` (the restored folder), `files` (size and SHA-256 of each file), `sqliteCheck` (the database integrity check result and the number of versions), `incremental` (the number of chunks filled in) and `records` (the number of conversation record files).

**What is checked**: the checksum or encryption authentication of the whole file, SHA-256 of each entry, the hashes and count of the chunks filled in, and the SQLite integrity check. If anything does not match, it stops and leaves no new folder behind. If chunks are missing, you see "n incremental backup chunks are missing from the store".

### 8.4 What appears where after a restore

The following appear inside the new folder you gave with `--to`.

| Inside the restore folder | Where it originally was |
|---|---|
| `work-versions.sqlite` | `<data folder>/handoff/state/work-versions.sqlite` |
| `records/handoff.jsonl` | `<data folder>/handoff/handoff.jsonl` |
| `records/state/…` | `<data folder>/handoff/state/…` (state files, `steps/`) |
| `records/uploads/`, `records/digests/`, `records/imported/` | The same names under `<data folder>/handoff/` |
| `dolt/`, the `jj` folders, `project-git/` | The same names inside the state folder |
| `backup-materials/` | Material files. Their original places are written in `materialPaths` in the result JSON and in `backup-materials/project-inputs.json` |

- **The running server's files are not touched.** A restore always writes only to a new folder.
- Putting the restored files to actual use is not automatic. Stop the server and move them yourself to the original places in the table above, or point the server at the restored location with `AGENTS_HANDOFF_LOG`, `AGENTS_STATE_DIR` and `WORK_VERSION_STATE_DIR` when starting it ([settings-env.md](settings-env.md)). There is no command that does this all the way automatically (not confirmed: the full behaviour after moving the files was not run while writing this document).
- The vault, sign-in information and access password are not in the backup, so you have to set them up again.
- To restore a backup that contains a jj or Dolt repository, that PC needs the `jj` and `dolt` executables.

### 8.5 Manual full backup command (create)

You can also make a single full backup file by hand with `npm run backup -- create --out <file>`. It differs from automatic backup in a few ways.

- It always encrypts. Without `BACKUP_PASSPHRASE` (8 characters or more), it stops with "The backup passphrase must be at least 8 characters."
- Without `--state` or `AGENTS_STATE_DIR`, it tries to back up the trial folder (`<program folder>/lab-data/handoff/state`). To back up your real data, give `--state "<data folder>\handoff\state"`.
- It does not include the conversation records (`records/`). If you need those too, use automatic backup or **Back up and verify now**.

## 9. When you have only one disk

- Even with no settings, it backs up automatically to a folder on this PC, so you can recover from accidental deletion or a broken database.
- But the default location is on **the same disk**. If the disk fails, you lose the original and the backup together.
- Recommended:
  1. On the backup screen, add one of another disk, a USB external disk, a NAS shared folder or a cloud sync folder as the **Extra location**.
  2. If you encrypt backups, **write the backup password down separately.** The vault and the master key are on the same disk, so if the disk fails, you can open the encrypted backups only if you remember the password.
  3. Now and then, use **Back up and verify now** to see that the restore check passes at the extra location.

## 10. Old-style backup files

- Before the 2026-12-09 overhaul, every turn made one full backup file directly under the backup folder, named `agentchat-<…>.agbackup`.
- The current method **does not delete** these files. The retention rules only handle what is inside `agentchat-backup/`. The backup screen's status box shows them as "n old-style backups · size (not deleted automatically)".
- These files are full backups, so they can be restored as is with `restore --in <file> --to <new folder>` from section 8.3 (`--store` not needed).
- If you do not need them, delete them yourself. Before deleting, first confirm that new-style points or full backups exist and that **Back up and verify now** passes.

## 11. Things to know

- **Deleting a registered folder can make backups fail.** If a folder registered in work history disappears from the disk, backup stops with the error "The registered folder needed to check project materials is missing". Before removing a folder, **Unregister** it in `/cluster` ([projects.md](projects.md)).
- While a backup or restore is running, another backup or restore cannot start (**Another backup or restore is in progress.**).
- Backup files and temporary files must not be inside the materials folder ("Keep the backup file and temporary folder outside the materials folder").
- Backup queue records more than 90 days old are deleted by cleanup. This has nothing to do with the backup files themselves.
- **A deleted conversation stays in older backups.** **Delete conversation** removes only the current records ([features.md](features.md#311-deleting-a-conversation)). The points and full backups made before the delete still hold the conversation's records (shared record, state files, steps, attachments, turn records in the work record DB), and they go when the retention rules (section 6) delete those points. Points made after the delete do not include them. But the pack bundles in `store/` are never deleted, so content chunks already in them (such as long tool outputs) stay at that location. The work record DB's shared content store does not delete a deleted conversation's long bodies either.

## Related documents

- [version-control.md](version-control.md): work history, which is what gets backed up
- [security.md](security.md): secret vault, sign-in, access password
- [settings-env.md](settings-env.md): `NAS_BACKUP_DIR`, `BACKUP_PASSPHRASE`, `NAS_BACKUP_ENCRYPT`, `AGENTCHAT_MASTER_KEY_FILE`, `AGENTCHAT_VAULT_FILE`, state folder environment variables
- [settings.md](settings.md): full list of settings
- [cluster.md](cluster.md): NAS Docker coordinator mode
- [operations.md](operations.md): operations and troubleshooting
- [environment.md](environment.md): the author's actual backup setup

## Source code

- `src/backup/backup-automatic.js` (locations, queue, 5-second cycle, retry interval, cleanup cycle, immediate backup, status)
- `src/backup/backup-incremental.js` (the three folders, default location, chunk packs, retention, merging, filling in on restore, recognizing old files)
- `src/backup/backup-state.js` (formats AGBK02 and AGBK03, what is included, checks, restore, command line `create`, `verify`, `restore`)
- `src/backup/backup-records.js` (conversation record scope and the secret files left out)
- `src/backup/backup-materials.js`, `src/backup/backup-jj.js`, `src/backup/backup-inventory.js`
- `src/auth/secret-vault.js` (settings file, vault, master key location, retention rule defaults and ranges)
- `bin/backup.js`, the `backup` script in `package.json`
- `web/backup.html`
- `src/server/version-routes.js` — `/backup`, `/api/work-versions/backup`, `/api/work-versions/backup/*`, `/api/work-versions/vault/status`, `backupAdminOk`
- `tests/backup-incremental-test.js`
- `docs/readme-backlog.md` items 4 and 7
