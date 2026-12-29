# Sign-in, outside access and the secret vault

**English** | [한국어](../ko/security.md)

> As of 2026-12-29 · v1.10.0

A window opened on this PC opens without signing in; other devices must sign in with a password. This document covers the sign-in cookie and the failure lock, the two password methods and how to change the password, what `--lan`, `--proxy` and `--tunnel-port` mean and what to watch out for, the secret vault that holds operational secrets, and the files you must not commit along with the check to run before pushing. The routes for reaching the window from a phone or from outside (same network, Tailscale, Funnel, NAS reverse proxy) are in [remote-access.md](remote-access.md).

## Contents

- [Who opens it without signing in](#who-opens-it-without-signing-in)
- [Sign-in cookie](#sign-in-cookie)
- [Failure lock](#failure-lock)
- [Managing signed-in devices (Access)](#managing-signed-in-devices-access)
- [Two password methods](#two-password-methods)
- [Password file method](#password-file-method)
- [Hash method and single-use recovery codes](#hash-method-and-single-use-recovery-codes)
- [Vault commands (deploy/vault-cli.js)](#vault-commands-deployvault-clijs)
- [--lan and --proxy](#--lan-and---proxy)
- [Request forgery protection](#request-forgery-protection)
- [Side pane file view](#side-pane-file-view)
- [Diffs and work records](#diffs-and-work-records)
- [Side pane terminal and browser](#side-pane-terminal-and-browser)
- [Secret vault](#secret-vault)
- [Cluster and backups](#cluster-and-backups)
- [Model turns running on the same PC](#model-turns-running-on-the-same-pc)
- [Files you must not commit](#files-you-must-not-commit)
- [Check before pushing](#check-before-pushing)
- [Where the screen text differs from reality](#where-the-screen-text-differs-from-reality)
- [Related documents](#related-documents)
- [Source code](#source-code)

## Who opens it without signing in

- **A browser or helper on this PC:** only a request that meets all of these passes without signing in and may do the things only this PC can do (**Always allow**, **Apply live**, **Restart server**, seeing or renewing the password, the automatic backup settings and so on):
  - it came from `127.0.0.1` (any 127.x) or `::1`;
  - its `Host` header (the address-bar name) is `localhost`, `127.0.0.1` or `[::1]`. A browser on this PC always sends one of these, while an HTTP proxy or tunnel on the same PC passes on the outside name the visitor typed. This also stops web pages that rebind their own name to 127.0.0.1 (DNS rebinding);
  - it carries no forwarding header at all (`X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded`, `Via`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP`, `Tailscale-Funnel-Request` and so on), with or without `--proxy`;
  - it did not arrive on the tunnel port (`--tunnel-port`). A request on the tunnel port is another device, whatever it carries.

  Up to 1.2.1 coming from `127.0.0.1` was enough, and forwarding headers were looked at only with `--proxy`. So a tunnel on the same PC used without `--proxy` let outside visitors in without a password and even handed them the password shown in **Access**.
- **Other devices:** need a sign-in cookie. Without one, the screen address (`/`) redirects to the sign-in screen (`/login`), and the API returns 401.
  - If the session is already active when you open `/login`, the server sends you back to its own chat page (`/`). This also works if you signed in in another tab or the session came back during reconnection. The server ignores any destination in the link.
- If the server listens only on `127.0.0.1` without `--lan`, other devices cannot connect at all.

<p align="center">
  <img src="../images/en/dark/login.png" alt="Sign-in screen for the password file method" width="460">
</p>

<p align="center">
  <img src="../images/en/dark/login-hash.png" alt="Sign-in screen for the hash method: it adds Forgot the password? Reset it with a recovery code" width="460">
</p>

## Sign-in cookie

| Item | Value |
|---|---|
| Name | `agentchat` |
| Value | A random session ID (24 bytes) made fresh at every sign-in. The password itself is never put in the cookie |
| Attributes | `HttpOnly`, `SameSite=Lax`, `Path=/` |
| `Secure` | Only when a request under `--proxy` or on the tunnel port came through a trusted proxy and the proxy added `X-Forwarded-Proto: https` |
| Lifetime | 30 days from sign-in. It is not extended while in use |
| Stored in | `webchat-logins.json` in the server state folder (creation time, client address, first 120 characters of the browser info, last use time) |

- The last use time is rewritten at most once every 10 minutes.
- Only a sign-in session ID passes. Up to 1.2.1, with the password file method and no `--proxy`, a cookie whose value equaled the password passed too. That path compared the password on every request without counting failures, so the password could be guessed with no lock; it was removed in 1.3.0.
- The sign-in session file is not included in automatic backup ([backup.md](backup.md)).
- The server atomically replaces `webchat-logins.json` and the password file (`TOKEN_FILE`) by renaming a temporary file created with mode `0o600`. Malformed cookie values are skipped if `decodeURIComponent` fails. Revoking a session also closes its server-sent event (SSE) streams.

## Failure lock

- **10 failures from the same address within 15 minutes** lock that address for **15 minutes**. IPv6 addresses that share their first 64 bits (/64) count as one address, because one home connection usually gets a whole /64 and could change address on every try. The "5 times" in the old README is wrong.
- **30 failures from all addresses together within 15 minutes** refuse every password entry from other devices for **15 minutes** (the right password too). This stops guessing that keeps changing address. The cost is that while someone keeps failing, no new device can sign in. Devices already signed in and this PC's window keep working. The environment variable `AGENTCHAT_LOGIN_GLOBAL_LIMIT` changes the count; `0` turns it off.
- While locked, sign-in requests are refused with 429, and the screen shows **Too many attempts. Try again in 15 minutes, or recover or reset the password.**
- With the hash method, failed recovery code entries count toward the same totals. The same `loginLimit` applies to current-password checks on `/api/auth/change-password` and `/api/auth/recovery-code`. `recoverWithCode` validates the proposed password before checking the recovery code.
- Signing in with the right password clears that address's failure count (the count over all addresses stays).
- The lock record lives only in server memory. Restarting the server clears it. With the hash method, a change to the password file (`login-auth.json`) also lifts every lock.
- The "address" is usually the IP of the connecting device. When a request under `--proxy` or on the tunnel port came through a trusted proxy, the last `X-Forwarded-For` value, the one the proxy appended, is used ([Client address and trusted proxies](#client-address-and-trusted-proxies)).
- The server console prints `로그인 실패 N회: <address>` ("sign-in failure N times") and, when it locks, `→ 15분 잠금` ("15-minute lock"). When the limit over all addresses is reached, `· 모든 주소를 합쳐 15분 안에 30회 틀려 15분 동안 다른 기기의 로그인을 모두 막습니다` ("30 failures from all addresses within 15 minutes: every sign-in from other devices is held for 15 minutes") is added.

## Managing signed-in devices (Access)

Open **Tools ▾** → **Access**. When this menu is shown, and what it contains, depends on the password method.

| | Password file method | Hash method |
|---|---|---|
| Where the menu is shown | In the window on this PC, only when the server runs with `--lan`, `--proxy` or `--tunnel-port` | On this PC and on other signed-in devices |
| What it shows | The current password and **Copy**, the number of signed-in devices, the password file path, the addresses on the same network | Authentication method, number of signed-in devices, whether a recovery code is registered |
| Signing out every other device | **Make a new password (signs out every device)** | **Sign out all other devices** (the current device stays signed in) |
| Changing the password | Edit the first line of the password file | **Change password** |
| Apply live, Apply UI only | This PC only | This PC only |
| Other | **Restart server** ([operations.md](operations.md#restart-server)) | **Issue recovery code** |

- There is no per-device list to view and cut off one by one. Only the **number** of signed-in devices is shown, and they are cut off all at once.
- On another device, **⎋ Sign out** near the bottom of **Tools ▾** signs out only that device. The window on this PC does not have this button.

<p align="center">
  <img src="../images/en/dark/chat-panel-access-hash.png" alt="The Access panel for the hash method on this PC with the number of signed-in devices, Sign out all other devices, Apply live, Apply UI only, change password and issue recovery code" width="464">
</p>

## Two password methods

| | Password file method (default) | Hash method |
|---|---|---|
| Storage | The plain password on the first line of a file | Only a scrypt one-way hash, in `login-auth.json` |
| When it is on | When the conditions on the right do not apply | When the environment variable `LIVE_VIEW_AUTH_MODE=hash` is set at server start, or `login-auth.json` in the state folder has a password |
| Seeing the password | **Access** in the window on this PC | Not possible |
| If you forget it | Open the file on this PC | A recovery code, or the vault command on this PC or the server |
| The author's setup | Uses this method | Does not use it |

The method is decided **once, when the server starts**. If you create `login-auth.json` while the server is running with the password file method, it switches to the hash method only after a restart. `npm run start:pc` turns on `LIVE_VIEW_AUTH_MODE=hash` before starting the server if the state folder has a hashed password.

## Password file method

- **Location:** `<password folder>\password.txt`. The folder defaults to `<program folder>\access\` and can be changed with the environment variable `LIVE_VIEW_TOKEN_DIR` (`npm run start:pc` uses `<data>\access\`, `npm run lab` uses `lab-data\access\`). An explanation file, `README.txt` (English, then Korean), is created in the same folder.
- **Moving from the names used up to 1.3.0:** up to 1.3.0 the default folder was `<program folder>\접속용 비밀번호\` and the files were `비밀번호.txt` and `읽어주세요.txt` (Korean for "access password", "password" and "read me"). At startup the server looks for that layout once, moves it to the new names and keeps the password other devices already know. There is nothing for you to do.
  - If there is no `access\` folder and `접속용 비밀번호\` sits right beside where it would be, that folder is renamed to `access`.
  - If `password.txt` holds no password, the old `비밀번호.txt` (first the one in the new folder, then the one in the old folder) is renamed to `password.txt`. If it cannot be renamed, the password is written into `password.txt` and the old file is removed.
  - If `password.txt` already holds a password, it wins. Old password files are left as they are.
  - The old explanation file `읽어주세요.txt` is removed, and so is the old folder once it is empty.
  - Every step only renames inside the same parent folder (nothing is copied to another drive). If `password.txt` cannot be written either, the server keeps reading and watching the old file, so signing in never stops working. What was done is printed to the server console.
- **The hint on the sign-in screen:** under the password field it says **Password: the first line of `access\password.txt` in the program folder**. When the password folder is outside the program folder (`npm run start:pc` and so on), it shows only the last two folders and the file name, as in **Password: the first line of `…\agentchat-vcs-local\access\password.txt` on the server PC**. The screen is seen before signing in, so it never shows the full path (which can hold a user name).
- **At first:** when the server starts for the first time and the file does not exist, it creates and writes a random password (12 characters). A password at the old location (`webchat-token.txt` in the state folder) is moved over and the old file deleted.
- **Changing it:**
  - Edit the first line of the file to any text you like and save. The server notices the change on the next request, uses the new password, and signs out every other device. No restart is needed.
  - In the window on this PC, **Access** → **Make a new password (signs out every device)** changes it to a random password (16 characters) and signs out every device.
- **If you forget it:** open the file on this PC, or look in **Access**.
- You can also give the password with the environment variable `LIVE_VIEW_TOKEN` (the detailed order of precedence is in [settings-env.md](settings-env.md)).
- Because the plain password is in a file, any person or program that can read files on this PC knows the password.

## Hash method and single-use recovery codes

### How it is stored

- The password is stored only as a scrypt hash (N=16384, r=8, p=1, 32 bytes, random 16-byte salt). The plain password is never kept in files, logs or API responses. Verification checks the stored scrypt parameters. N must be a power of two from 1,024 to 1,048,576, r must be 1–32 and p must be 1–16. The key length must match both the stored hash and the configured length.
- The password must be 6 to 256 characters after trimming leading and trailing spaces.
- A recovery code is 16 characters in the form `XXXX-XXXX-XXXX-XXXX` (from 32 characters, leaving out the easily confused 0, O, 1 and I). It too is stored only as a hash and is shown **only once**, when issued.

### First setup

The hash method has no place on screen to set the first password. Set it with the vault command.

```bash
node deploy/vault-cli.js set-password --state "<state folder>"
```

- `<state folder>` is the server's state folder: `<program folder>\handoff\state` with `npm start`, `%LOCALAPPDATA%\agentchat-vcs-local\handoff\state` with `npm run start:pc`.
- It asks for the new password twice (shown as `*` on screen) and, if there is no recovery code yet, creates one and shows it once.
- A server already running with the hash method notices the file changed, uses the new password without a restart, signs out every device and lifts the locks. A server that was running with the password file method needs a restart to switch to the hash method.

### Changing it

- In **Access** → **Change password**, enter the current password and the new password (6 characters or more, twice) and click **Change**. The current device stays signed in and every other device is signed out.
- Under **Emergency recovery code for outside access (single use)**, enter the current password and click **Issue recovery code** (or **Issue a new recovery code (the old one stops working)** if one exists). The new code is shown once and the previous code can no longer be used.

### If you forget it

1. **If you have a recovery code:** on the sign-in screen, click **Forgot the password? Reset it with a recovery code** and enter the recovery code and a new password. On success the password changes, every other device is signed out, the current device is signed in, and a **new recovery code** is shown once. A used code cannot be used again.
2. **If you have no recovery code either:** run the vault command `set-password` on the PC (or container) where the server runs. The window on this PC opens without signing in, so if you are at this PC you can simply set a new one with `set-password`.

## Vault commands (deploy/vault-cli.js)

The actual path is `<program folder>\deploy\vault-cli.js`. Inside the NAS Docker container it is `/app/deploy/vault-cli.js`.

```bash
node deploy/vault-cli.js <command> [item name] [--state <state folder>] [--master-key <key file>]
```

- Without `--state`, it uses the environment variable `AGENTS_STATE_DIR`, or if that is not set either, `/data/handoff/state` (the value for the container). On a PC, always give `--state`.
- `--master-key` points directly to the vault master key file (the same as the environment variable `AGENTCHAT_MASTER_KEY_FILE`).
- It never prints a secret's plain value, any part of it, or its length. The one exception is a newly created recovery code, shown once.

| Command | What it does |
|---|---|
| `status` | Vault status (whether there is a master key, key ID, stored item names, vault and key paths) and sign-in hash status |
| `auth-status` | Sign-in hash status only |
| `set-password` | Stores the sign-in password as a hash. Issues a recovery code if there is none; with `--new-recovery`, issues a new one even if one exists. With `--stdin` or non-terminal input, it uses the first line of standard input; if the environment variable `VAULT_NEW_PASSWORD` is set, it uses that value. With `--json`, the output is JSON |
| `reset-recovery` | Issues a new recovery code (the old one is discarded). A password must exist first |
| `init-key` | Creates the master key if there is none |
| `set <name> --value <value>` | Stores a secret in the vault (the value can also come from the environment variable `VAULT_SECRET_VALUE`). Refuses `live_view.token` |
| `delete <name>` | Deletes a vault item |
| `ensure-nas-tokens` | Creates a cluster token if there is none, and sets a random sign-in password if there is none. The password set this way is **never shown anywhere**, so you must set it again with `set-password` right away |

## --lan and --proxy

| Argument | Equivalent environment variable | What it does |
|---|---|---|
| `--lan` | `LIVE_VIEW_HOST=0.0.0.0` (or `::`) | Listens on every address. Devices on the same network or VPN can connect, and signing in is required. The console and **Access** show this PC's network addresses |
| `--proxy` | `LIVE_VIEW_PROXY=1` | Assumes a reverse proxy in front. For requests from a trusted proxy address, the client address is read from the header the proxy appended, and the cookie gets `Secure` when forwarded over HTTPS. What counts as this PC does not depend on this argument (a request with forwarding headers is always another device) |
| `--tunnel-port=<port>` | `AGENTCHAT_TUNNEL_PORT=<port>` | Listens once more on `127.0.0.1:<port>`. Every request on this port counts as another device. Point tunnels running on this PC (Tailscale Serve or Funnel, cloudflared and so on) at it. On this port the client address is read from the tunnel's header even without `--proxy`. Join the value with `=` (with a space the server does not start). The server port itself is not accepted |

Without `--lan`, giving a specific address in `LIVE_VIEW_HOST` makes the server listen only on that address. The defaults for each way of running are in [getting-started.md](getting-started.md#four-ways-to-run). `npm run start:pc` always starts with `--lan --proxy`.

### Client address and trusted proxies

When `--proxy` is on or a request arrived on the tunnel port, the server reads the client address from request headers only if the connection comes from a **trusted proxy**. For every other request it ignores the headers and uses the connection's own address.

- **Trusted proxies:** the addresses or ranges listed, comma separated, in the environment variable `AGENTCHAT_TRUSTED_PROXIES` (for example `192.0.2.10, 198.51.100.0/24`). Without it, every private-network address is trusted (10.x, 172.16–31.x, 192.168.x, 100.64–127.x, link-local, IPv6 private and link-local). This PC (loopback) is always trusted. Values that cannot be read as addresses are left out and reported in the server console.
- **Header read:** by default the **last value** of `X-Forwarded-For`. That is the value the proxy right in front appended or wrote; anything further left can be written freely by the visitor. If the proxy gives the address only in one other header, put that name in `AGENTCHAT_CLIENT_IP_HEADER` (for example `cf-connecting-ip`, `x-real-ip`). For HTTPS detection the server uses the rightmost nonempty `X-Forwarded-Proto` value from a trusted proxy.
- Up to 1.2.1 the server read `CF-Connecting-IP`, the **first value** of `X-Forwarded-For`, then `X-Real-IP`, without checking whether the connection came from a proxy. So even behind a proxy, a visitor could change that value on every try and dodge the per-address lock.

Cautions:

- With the default trusted proxies (all private addresses) and `--lan`, a device on the same network can connect to the server directly and dodge the per-address lock by making up `X-Forwarded-For`. Narrow the list by putting the proxy's address in `AGENTCHAT_TRUSTED_PROXIES`. The limit over all addresses still applies.
- Without a proxy in front, do not turn on `--proxy`. If you only use the same network or a VPN, use only `--lan`.
- Requests that came through an HTTP proxy or tunnel on the same PC count as other devices with or without `--proxy`. A tunnel that passes raw TCP through (`tailscale funnel --tcp`, `ssh -R` and so on) cannot be noticed by the server, so always point it at the tunnel port ([remote-access.md](remote-access.md)).

## Request forgery protection

- On every request, if there is an `Origin` header, it must equal `http://<Host>` or `https://<Host>`. Otherwise the answer is 403 `forbidden`.
- POST requests that change state must carry the `X-Agent-Chat: 1` header. The screens send this header. This includes `/api/login`, `/api/logout`, `/api/restart` and `/api/token/rotate`.
- Responses carry `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- **Apply live**, **Apply UI only**, **Restart server** and password rotation require a window on the server PC. See [Cluster and backups](#cluster-and-backups) for the NAS exception for backup administration and vault status.
- Checking live update status (`GET /api/reload`) and applying changes (`POST /api/reload` or `POST /api/reload/window` with JSON body `{}`) both require window authentication, an origin check and the `X-Agent-Chat: 1` header on this PC. Other devices cannot use these operations, even after signing in. The server accepts no path, URL or force option. Use only trusted files because the code runs with server privileges. For app-managed standalone servers, use [Desktop settings → Updates](desktop.md#web-and-windows-app-updates).
- Deploy only trusted changes. The server reads code from its installation folder. Requests cannot specify a file path or URL. Changes to server startup, authentication or storage require a [normal restart](operations.md#restart-server).
- `hooks/handoff.js` validates local log fields including agent, role, timestamp and session ID. `shared-log.js` filters malformed rows and replaces invalid agent names. `web/chat.html` and `web/versions.html` escape values such as names and attributes from records before inserting them into HTML.
- Chunked uploads allow 512 MiB per file, 32 active transfers including lists, and 10,000 items per list. `open-session.js` checks Claude app link `sessionId` values against `^[0-9a-zA-Z_-]{1,128}$`. It creates a fresh UUID-named `.cmd` for terminal launches and schedules deletion after 15 seconds.

## Side pane file view

The side pane on the right of the chat window opens file links in an answer and the files under **Changed files** as tabs (the screen and how to use it are in [Side pane](side-pane.md)). The server hands out file contents one file at a time with `GET /api/file?conv=<conversation>&path=<file>[&cwd=<base folder>][&reveal=1]`, and pictures with `GET /api/file/raw`. Only requests that passed the sign-in check (the sections above) get this far. The server never lists a folder.

**Files that can be opened.** Judged on the real path: shortcuts and links, `..`, letter case and 8.3 short names are all resolved before comparing. Before calling `fs.realpathSync.native`, `file-view.js` rejects UNC shares outside the allowed scope and `file://` paths pointing to them.

- files under the conversation's working folders (the folders its turns ran in);
- files under every registered project folder;
- files named by the conversation's turn records (`turn-files.jsonl` and the changed files of the work record), even outside the folders above.
- A relative path is looked up from the request's `cwd`, then from the folders above. Any other file is refused with **Only files in this conversation's working folders or a registered project folder, or files its turn records name, can be opened.** (403). Asking for a folder gives **A folder cannot be opened. Pick a file.**

**What is never opened.** A file inside these paths is refused with **This file cannot be opened (the server's password or state folder).**, even when it is in scope and even in a window on this PC:

- the server's state folder (the `<state folder>` with the sign-in sessions, the password hash, the vault file and so on);
- the separate work state directory (`WORK_STATE_DIR`) and `cli-accounts` directories excluded by `never()` in `file-scope.js`;
- the sign-in password folder (`<program folder>\access` or `LIVE_VIEW_TOKEN_DIR`) and the `접속용 비밀번호` folder of 1.3.0 and earlier;
- `option-a.local.json` in the program folder and `backup-settings.json` in both the server and work record state folders
- the vault file and master key for each state folder. The default key location blocks the entire `agentchat-secrets` folder. `AGENTCHAT_VAULT_FILE` and `AGENTCHAT_MASTER_KEY_FILE` select specific files to block.

**Secret-looking names.** Filtered with the same rules as the work record (`sensitive` in `src/versions/version-inputs.js`, `secretDir` and `privateFile` in `src/versions/file-journal.js`): a folder such as `.ssh`, `.aws`, `.codex`, `.claude`, `.gemini`, `agentchat-secrets` or `handoff` anywhere in the path, a file named like `.env`, or a file name containing words such as `password`, `비밀번호`, `credentials`, `secret`, `master.key` or `login-auth`.

- In a window opened on this PC: **This file may hold secrets. It opens after you confirm.** with a **Confirm and open** button. Pressing it asks once more, showing the path, and only **Open** reads the file again with `reveal=1`.
- In a window opened on another device: refused with **A file that may hold secrets can be viewed only in a window opened on this PC.** There is no confirm button.

**Size and format.**

- Text files are sent up to their first 2 MB. The screen draws without highlighting past 256 KB, draws only the first 50,000 lines of a longer file, and previews Markdown up to 512 KB.
- UTF-8 (with or without a BOM), UTF-16 (with a BOM) and text in the old Korean Windows code page (EUC-KR) are read. Other binary files show only their size and type; the content is not sent.
- Pictures (png, jpg, gif, webp, svg) are sent up to 10 MB through `/api/file/raw`, with `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`, so an svg opened by itself in a tab runs none of its scripts.
- The answer of `/api/file` is always JSON. The browser has no way to run a file's content as a page.
- Only GET is accepted. When the browser says the request comes from elsewhere (`Sec-Fetch-Site` is `cross-site` or `same-site`), it is refused with **Requests from another site are not accepted.** This keeps another web page from borrowing this browser's sign-in cookie to read files.

## Diffs and work records

- **Diffs.** `/api/diff` rejects remote UNC paths and checks the supplied and resolved targets for protected directories and secret names (`secretName`). Local `reveal=1` skips only the name check. To limit external programs run by Git, `gitDiff` uses `core.fsmonitor=false`, an empty `core.hooksPath`, `--no-ext-diff` and `--no-textconv`.
- **Folder selection.** `/api/gitinit`, folder changes through `/api/projects` and `/api/work-versions/analyze` reject remote UNC paths and protected state and secret directories. Remote reads of `/api/work-versions/<id>/file` and before or after downloads under `/api/work-versions/file-journal` also check `secretName`.
- **Recorded files.** `turn-files.js` removes paths from denied or failed edits while retaining confirmed edits to the same file. `version-inputs.js`, `file-journal.js` and `work-versions.js` exclude account files, credentials and secret directories. A Studio copy inside state can snapshot ordinary project files only if its root matches both the task and checkout records in the database. Secret path and symlink restrictions still apply inside the copy.

## Side pane terminal and browser

The side pane's terminal tabs run a shell on this PC, and its browser tabs run this PC's Chrome without a window ([Side pane](side-pane.md#terminal-tabs)). Both act on this PC directly, so viewing and control are handled apart.

**Terminal.**

- Typing into a terminal is running commands on this PC. Commands run with the rights of the user who started the server and no sandbox (`dangerFullAccess` when running through the Codex CLI too).
- Watching output (`GET /api/terms`, `GET /api/term`, the `term.*` events) is open to every signed-in device.
- Opening a terminal, typing, resizing, ending and **Input done** (`POST /api/term/*`) are accepted only with the `X-Agent-Chat: 1` header and from this PC. Another device is refused with **Terminals can be used only from a window opened on this PC (other devices can be allowed in ⚙ Settings → Side pane).** (403).
- With ⚙ **Side pane → Allow terminal input from other devices** (`sidePane.remoteTerminal`, off by default) on, every signed-in device can control terminals. The switch can be turned on only in a window on this PC (an `/api/setting` request from another device gets 403), and changing it with a model's `settings` tool goes through an approval card even under Auto. A remote turn enabling it needs approval on the server PC even under Bypass. While it is on, anyone who knows the password can run commands on this PC, so keep it on only while you need it from outside.
- The shell's environment drops the server-only variables (`AGENT_CHAT_*`, `AGENTCHAT_*`, `LIVE_VIEW_*`, `CLAUDE*`, `ANTHROPIC*` and so on) and the API billing variables. Only `CLAUDE_CONFIG_DIR` is kept.
- Requests from another site (`Sec-Fetch-Site` `cross-site` or `same-site`) are refused, GET included.

**Browser.**

- The browser uses its own profile (`<state folder>/browser-profile-chrome`). Sign-ins and cookies made there stay, so whoever can control this browser uses those sign-ins as they are. The profile is inside the state folder, so the side pane's file view cannot open it, and it is kept out of the work record and the backups.
- It is driven through a pipe with no debugging port open. No other program on this PC can attach to it.
- **Address limits.** Only `http` and `https` open. Other schemes such as `file:` are refused because they could step around the side pane file view's limits. This server's own address (its server and tunnel ports on any of this PC's names) is refused too: the browser runs on this PC, so the server would let it in without a password. The check covers the address bar, redirects, frames, popups and requests from page scripts.
- For model navigation, `resolvesPrivateOrSelf` in `browser-pane.js` checks all DNS answers. The `loopHost`, `privateHost` and `selfPatterns` checks cover cases such as trailing dots, mapped addresses like `::ffff:0:0`, `.ts.net` and wildcard DNS names that can resolve to private addresses. Failed lookups count as private and are blocked on server ports.
- The tab’s `tab.navPolicy` rechecks each top-level redirect during model navigation. Safe and Auto block private destinations outside the specifically authorized private origin. Safe also blocks unapproved origins unless blanket permission was granted. The server itself stays blocked even under Bypass.
- Downloads are refused, file choosers are not opened, and sound is muted.
- The picture stream (`GET /api/browser/stream`, `/api/browser/frame`) and the tab list go only to signed-in devices. Requests from another site are refused, GET included. MJPEG streams recheck authorization when sending frames and every 15 seconds, and close when access is revoked.
- **[Connect a Chrome tab](side-pane.md#connect-a-chrome-tab)** remembers one ACC address and your chosen action grants in each Chrome profile. Chrome grants site access by host. The extension also checks the scheme and port. Only allow a trusted ACC address. The signed-in ACC tab carries requests without copying the login cookie or password into the extension. Remote connections require HTTPS and browser control permission. Manual codes use a temporary loopback port on the server PC.
- **[Gemini Web](side-pane.md#gemini-web)** links a selected tab or one Google account. Only account mode asks for access to the Gemini site. The extension checks the account shown on the page without sending the Google email address or cookies to ACC. This Chrome profile stores a random salt, hashes scoped to the server, account and conversation, and Gemini chat IDs. Optional reconnection also stores the server address, a hash for checking the account and your auto-approval choice. On shared computers use **Forget saved chat matches** and **Disconnect**.
- **Auto-approve questions from other devices and models** (`autoApprove`) is off by default and available only in account mode. It lets all current and future HTTPS sign-ins to the same server send questions and share reviewed results while remote browser control is allowed, and lets other AI models (`ask_gemini_web`) in the same conversation send questions without a per-request prompt. It applies to every such sign-in. Leave it off if you share access. The final send check fails if the session expires or is revoked, remote control is disabled, auto-approval is turned off or the connection ends.
- When auto-approval is off, Chrome asks about model requests, and it always asks about other sign-ins on single-tab links. Google activity settings apply to questions, context you include and results you share. Later models may see the ACC record. Check for secrets before sharing.
- ACC checks each Gemini action against the current request and permission level. You decide whether to run assignments, file changes and the limited commands. File tools reject paths outside the project, installation and state directories, protected names, symbolic links and files with multiple hard links. Use only trusted working folders. Stopping may leave changes or questions already sent in place.
- Gemini file actions reject 8.3 short-name patterns and recheck paths with `fs.realpathSync.native`. Supported Git commands resolve system Git outside the working folder and reject `[filter]`, `[include]`, `[includeIf]` and executable directives in files such as `.git/config`. `node --check` receives a validated relative path.
- Gemini assignments use `noRelay` to block further delegation, sending and stopping conversations. `ask_gemini_web` uses `safe()` to redact recognized secrets from questions. `safeStrEq` checks byte lengths and compares equal-length Chrome and Gemini connection tokens in constant time. Remote Gemini requests require an HTTPS origin and pass an additional `isHttps` check when supplied by the server.
- The extension replaces bidirectional text controls and other control characters in previews. It restricts automated filling and submit actions in forms containing password fields. A pending permission grant cannot overwrite a different server origin saved in the meantime.
- **Shared tabs** retain the site’s login. Auto, Bypass and saved Safe grants can change the site without another prompt. Avoid sensitive pages. Choose **Disconnect** to stop and **Clear all permissions** to remove saved action grants. In the ACC tab, choose **Forget this ACC address** to remove the address. Turning off remote control ends remotely initiated connections and codes. Closing the popup keeps the connection and its permissions active. Click the numbered icon to review pending requests.
- Control (`POST /api/browser/*`: going to an address, clicks and keys, opening and closing tabs, answering the page's questions, **Continue**) is accepted only with the `X-Agent-Chat: 1` header and from this PC. With ⚙ **Side pane → Allow driving the browser from other devices** (`sidePane.remoteBrowser`, off by default) on, every signed-in device controls it. This switch too is turned on only in a window on this PC, and a model changing it is asked for approval even under Auto. A remote turn enabling it needs approval on the server PC even under Bypass.

**Models.** The models' `terminal` and `browser` tools are attached only to turns you sent yourself, and depending on the permission they are blocked or go through an approval card ([permissions.md](permissions.md)). Still, as in "Model turns running on the same PC" below, a turn that runs commands without asking (Bypass, or what a program's review lets through under Auto) can run commands on this PC without these tools.

## Secret vault

A store used so that operational secrets are not left in plain text in files.

### What it holds

| Item name | Content | Where it is entered |
|---|---|---|
| `backup.passphrase` | Backup file passphrase | The **Automatic backup · secret vault** screen ([backup.md](backup.md)) |
| `nas.password` | NAS account password | The same screen |
| `cluster.token` | Cluster token | NAS coordinator server and workers ([cluster.md](cluster.md)) |

The sign-in password does not go into the vault (the hash method uses `login-auth.json`, the file method the password file). A `live_view.token` left in the vault from earlier is deleted when a hashed password is set.

### How it is stored

- Each item is encrypted with AES-256-GCM, using a fresh random 12-byte nonce per item and `agentchat-vault:v1:<item name>` as additional authenticated data. If the name changes or the file is tampered with, it does not decrypt.
- The ciphertext is kept in `secrets.enc.json` in the state folder (change it with the environment variable `AGENTCHAT_VAULT_FILE`). The file also holds the master key's fingerprint (the first 16 characters of its SHA-256), so writing with a different key is refused.
- Item names are letters, digits, `.`, `_` and `-`, up to 80 characters.

### Master key

- A file with a 32-byte random key written in base64. It is created the first time a secret is stored.
- **Location:** where the environment variable `AGENTCHAT_MASTER_KEY_FILE` points if set; otherwise `agentchat-secrets\master.key` **one level above the state folder**.
  - `npm start`: `<program folder>\handoff\agentchat-secrets\master.key`. Outside the state folder, but inside the program folder.
  - `npm run start:pc`: `%LOCALAPPDATA%\agentchat-vcs-local\handoff\agentchat-secrets\master.key`.
  - NAS Docker: the `agentchat-secrets` folder outside the container is mounted read-only at `/run/secrets/agentchat/master.key`.
- `vault-cli init-key` creates the key with restricted permissions and preserves an existing key. On Windows, `icacls` removes inherited permissions and restricts access using the user SID, falling back to owner rights. Other systems use `0600` for the key file.
- The state folder the vault uses is the work record's state folder (`WORK_VERSION_STATE_DIR`, or the conversation side's state folder if that is not set). If you split the two folders as in the author's setup, the sign-in files and the vault are in different places ([environment.md](environment.md#what-is-where)).
- **If you lose the key**, the vault items cannot be decrypted, and you must enter the backup passphrase and the rest again. The relation between encrypted backups and the vault key is in [backup.md](backup.md). The master key and the vault file are not included in automatic backup.

## Cluster and backups

- **Task assignment.** `checkToken` rejects empty tokens and unequal UTF-8 byte lengths before comparing equal-length tokens with `timingSafeEqual`. Completion requires `workerId === task.assignedTo`. The worker’s Claude approval bridge checks a per-task `AGENT_CHAT_KEY`.
- **Read-only and Plan only.** Remote turns ignore `pushedBranch`. The worker accepts only ACP permission requests for `read` and `search` without commands and rejects unknown tool kinds.
- **Transport and execution.** Workers supply Git authentication headers through `GIT_CONFIG_*` environment variables. Git HTTP request bodies are capped at 512 MiB. The worker checks that the resolved `nasCwd` stays within the NAS root. The Docker image keeps `/app` owned by root and read-only for ordinary users. Compose sets `no-new-privileges`.
- **Remote backups.** On a NAS coordinator with `WORK_ALLOW_REMOTE=1`, authenticated remote administrators can manage backups and check vault status. `/api/work-versions/backup` and its configuration route reject remote UNC inputs. Output files, backup files and restore directories must stay inside the current backup folder. Destination changes must stay within existing configured roots. These checks include resolved paths.
- **Backup verification.** `sensitive()` excludes sensitive materials and records. Incremental restore rejects FTS definitions with `content=` and verifies SHA-256 digests for `content_chunks`.

## Model turns running on the same PC

Model turns run on this PC, so they can call the server API through `127.0.0.1`, and those requests pass without signing in. This means a turn that runs commands without asking (under **Bypass**, or a command a program's review lets through under **Auto**) could call the settings API with a command, delete a conversation (`/api/delete`), or change the sign-in password with the vault command. What each permission blocks is in [permissions.md](permissions.md). **Separate authentication for loopback admin APIs and OS-level isolation for model processes remain future hardening options.**

Model tools and approval requests require the key (`AGENT_CHAT_KEY`) of a running turn that has not been stopped. Screen APIs still trust requests from this PC.

`cleanChildEnv` and `cleanChildOverrides` remove server-only values such as `LIVE_VIEW_TOKEN`, `CLUSTER_TOKEN`, `BACKUP_PASSPHRASE`, `AGENTCHAT_MASTER_KEY_FILE`, `AGENTCHAT_VAULT_FILE` and `WORK_VERSION_CONNECTIONS` from model launches. `codex-models.js`, `terminals.js`, `snapshot-git.js` and `worker-agent.js` also filter secrets from the environments used for model discovery, shells, snapshot Git and worker subprocesses.

Every screen carries the parts of a content security policy that change nothing the pages do (`object-src 'none'; frame-ancestors 'none'; base-uri 'none'`): no plugins, no other site can put this screen in a frame, and no `<base>` tag can move relative addresses. The pages' scripts are inline, so no `script-src` limit is set yet.

## Files you must not commit

What `.gitignore` covers:

| Category | Entries |
|---|---|
| Passwords, sessions, keys | `/access/`, `password.txt`, `접속용 비밀번호/`, `비밀번호.txt` (the last two are the names up to 1.3.0), `webchat-logins.json`, `webchat-token.txt`, `login-auth.json`, `cluster-token.txt`, `native-connections.json`, `credentials.json`, `auth.json`, `secrets.enc.json`, `agentchat-secrets/`, `master.key`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.crt`, `.env`, `.env.*` |
| Settings | `backup-settings.json`, `option-a.local.json`, `worker-models-cache.json`, `*.local.*`, `*.private.*`, `*-local.json` |
| Records and data | `handoff/`, `lab-data/`, `nas-data/`, `nas-deploy/data/`, `nas-deploy/.env`, `*.sqlite`, `*.sqlite-wal`, `*.sqlite-shm`, `*.db`, `*.log`, `*.bak*`, `*.agbackup`, `backups/`, `deploy/data/`, `deploy/backups/` |
| Personal operational files | `README.local.md`, `acc-studio-open-proxy.cmd` (the author's launcher for outside access) and its name up to 1.3.0, `통합대화창 열기(외부망).cmd` |
| Other | `node_modules/`, `.DS_Store`, `Thumbs.db` |

**Backup folders:** the default backup location of `npm start`, `<program folder>\backups\`, is ignored as a whole by `backups/` in `.gitignore`. Not only the backup point files (`*.agbackup`) but also the chunk packs (`pack-*.agpack`, `pack-*.keys` and `store.json` under `agentchat-backup\store\`) are left out. The `deploy/data/` and `deploy/backups/` folders of the NAS Docker setup are ignored too. The chunk packs contain file contents from the work record DB, so if you moved the backup location somewhere else inside the program folder, check before using `git add -A` or `git add .`.

## Check before pushing

Studio’s `studio-gate.js` and `studio-catalog.js` scan UTF-16 text for secrets. `public-scan.js` also checks multi-label dynamic DNS names, Unix paths containing personal account names and IPv4-mapped IPv6 addresses.

```bash
npm run check
```

`npm run check` runs `node scripts/privacy-check.js` first and, if it passes, runs the page check (`tests/page/page-test.js`). To run only the privacy check: `node scripts/privacy-check.js [folder]`.

What `privacy-check.js` does:

- It reads every file git could put in a commit (tracked files and new files not caught by `.gitignore`). Binary files and the script itself are skipped.
- It looks for the following.
  - Secrets (the 7 patterns inside `privacy-check.js`): private keys (PEM), AWS access keys, GitHub tokens, OpenAI and Anthropic keys (`sk-…`), Google API keys, Slack tokens, Tailscale keys. Stripe tokens are not part of this check.
  - Personal details and network addresses (the same rules as the public push check, `src/studio/vcs/public-scan.js`): e-mail addresses; Windows user folder paths containing a person's name (`<drive>:\Users\<name>`, and `/c/Users/<name>` in Git Bash; generic account names such as `USER`, `Public` and `Administrator` and placeholders such as `%USERNAME%` are left out); IPs (private-network, Tailscale/CGNAT and public IPv4, global and unique-local IPv6; documentation ranges and public DNS are left out); DDNS and remote-access addresses (Synology, QNAP, ipTIME, ASUS, DuckDNS, No-IP, `ts.net`, ngrok, Cloudflare quick tunnels and so on).
- Exceptions: the AI co-author addresses (`noreply@anthropic.com`, `codex@openai.com`, `gemini@google.com`), `@github.com` addresses, service addresses (addresses starting with `noreply@` or `git@`, `users.noreply.github.com`, `localhost` and `local`, example domains), and `@local` addresses and the set test dummy values inside `tests/`.
- If it finds anything, it prints `FAIL` with the kind, file and line, and exits with code 1. Otherwise `PASS`.

This check looks only for set patterns. It cannot find things like people's names, folder names below the user folder (such as a project folder containing a real name), or project names. What no pattern can know (a real name, a home domain and so on) can be blocked with the project's forbidden words when auto-pushing to a public repository, and the hand-run `node scripts/privacy-check.js` reads a list of forbidden words kept outside the repository too (`--deny <file>`, the environment variable `AGENTCHAT_PRIVACY_DENY_FILE`, or the git-ignored `scripts/privacy-deny.local.txt`, one per line). Without a list (on CI, say) it says that part was skipped. A hit names only the file, the line and the word's number, never the word itself ([projects.md](projects.md#78-secret-check-before-pushing)). Before publishing, have a person look once more.

## Where the screen text differs from reality

| Where | Screen text | Reality |
|---|---|---|
| Sign-in screen (hash method), **Access** panel (hash method) | If the recovery code is lost too: "If the recovery code is lost too, run `node /app/deploy/vault-cli.js set-password` in a Synology DSM Container Manager terminal to reset it at once." | The path was fixed in 1.5.0. The message still points only to the NAS container, even on a PC server; on a PC it is `node deploy/vault-cli.js set-password --state "<state folder>"` |
| **Restart server** refusal message | "…Start the loop first with “acc-studio-autostart.vbs” in Startup, then press again." | This file exists only on the author's PC and is not in the repository ([operations.md](operations.md#when-there-is-no-loop)) |
| Section 6 of the old README | 15-minute lock after 5 failures | 15-minute lock after 10 failures within 15 minutes |
| Section 6 of the old README | Vault command `node nas-deploy/vault-cli.js` | `node deploy/vault-cli.js` |
| Section 6 of the old README | The master key is "outside the project/state folder" | It is outside the state folder, but with `npm start` it is inside the program folder (`handoff\agentchat-secrets\`) |

## Related documents

- [remote-access.md](remote-access.md) — access from outside: same network, Tailscale, Funnel, NAS reverse proxy
- [getting-started.md](getting-started.md) — connecting from other devices
- [permissions.md](permissions.md) — permissions and approval cards, API access by turns on the same PC
- [backup.md](backup.md) — the backup passphrase and the vault key
- [cluster.md](cluster.md) — the cluster token
- [settings-env.md](settings-env.md) — `LIVE_VIEW_*` and `AGENTCHAT_*` environment variables
- [operations.md](operations.md) — **Apply live**, **Apply UI only**, **Restart server**, troubleshooting
- [environment.md](environment.md) — the author's outside access setup

## Source code

- `src/server/server-listeners.js` — Main address and port, proxy mode and loopback-only tunnel listener
- `src/server/window-http.js` — origin checks (`sameOrigin`), worker and window authentication order, `/api/reload` and response headers
- `src/server/window-access.js` — file and hash password verification, the sign-in page (`loginPage`), session creation and expiry, sign-in limits, password changes and recovery, and access information for `/api/meta`
- `src/server/token-files.js` — the password folder and file names and the move from the names up to 1.3.0 (`settle`), the explanation file `README.txt`
- `src/server/file-scope.js` — Side pane file scope and blocked paths
- `src/server/file-view.js` — `/api/file`, `/api/file/raw` check real paths and secret names
- `src/server/terminals.js` — terminal control limited to this PC (`canInput`), the shell's environment (`shellEnv`)
- `src/server/browser-pane.js` — browser control limits (`canControl`), the address check (`checkUrl`, `loopHost`), blocked downloads, file choosers and sound, its own profile
- `src/server/request-trust.js` — what counts as this PC (`isLocal`), trusted proxies, the client address (`clientIp`), `isHttps`
- `src/server/login-limit.js` — per-address and overall failure limits, IPv6 per /64
- `src/auth/login-auth.js` — scrypt hashing, recovery codes
- `src/auth/secret-vault.js` — the vault, master key location and permissions, secrets in the backup settings
- `deploy/vault-cli.js` — vault commands
- `deploy/Dockerfile`, `deploy/docker-compose.yml` — paths inside the container and the key location
- `bin/option-a.js` — the PC launcher's choice of the hash method
- `src/backup/backup-incremental.js` — backup folder structure
- `web/chat.html` — the **Access** panel, **⎋ Sign out**
- `.gitignore`, `scripts/privacy-check.js`, `src/studio/vcs/public-scan.js`
