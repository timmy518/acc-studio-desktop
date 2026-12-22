# Installing the legacy NAS coordinator and PC workers

**English** | [한국어](NAS-install-guide.ko.md)

> This page covers the original `deploy/docker-compose.yml`. For a new installation see [Central NAS setup and rollback](../docs/en/nas-central.md). Allow space on the PC for temporary copies and caches based on the project and task.

This setup keeps every VCS DB (SQLite WAL), the context FTS5 index, `jj`, Dolt, the material list and backups **only on the local file system inside the NAS container**, and connects PCs and laptops only as workers that run the subscription CLIs.

> Scope of checking: revised on 2026-12-09 to match the files in `deploy/` (`Dockerfile`, `docker-compose.yml`, `start-nas.js`, `vault-cli.js`) and the server code. It was not checked by installing from scratch in Synology Container Manager. Steps checked only by reading code, and steps not checked, are marked where they appear.

## 1. Folder layout (Synology Container Manager)

The compose file `deploy/docker-compose.yml` has its build context at `..` (the top of the repository), and its volume paths are relative to the folder the compose file is in. So put **a copy of the whole repository** on the NAS, and use the compose file where it is, inside the repository's `deploy/`. `agentchat-vcs` below is an example name.

```text
/volume1/docker/agentchat-vcs/      # copy of the repository (top folder)
├── agentchat-secrets/
│   └── master.key          # AES-256-GCM master key (created beforehand in step 2 of section 2, mounted :ro read-only into the container)
├── deploy/
│   ├── docker-compose.yml  # Container Manager project file (build.context: ..)
│   ├── Dockerfile
│   ├── start-nas.js        # container start script
│   ├── vault-cli.js        # vault and sign-in password commands
│   ├── data/               # SQLite WAL, FTS5, jj, Dolt, material catalog, secrets.enc.json (created at first start)
│   └── backups/            # NAS automatic backup store (default: path-only integrity archives AGBK03)
├── src/
└── …                       # the rest of the repository
```

- The master key (`master.key`) and the secret vault (`secrets.enc.json`) are kept apart. The cluster token, backup passphrase and NAS account password are stored only as ciphertext in the vault, and the web sign-in password only as a one-way hash, so **none of them is stored in plain text anywhere.**
- `agentchat-secrets/`, `deploy/data/` and `deploy/backups/` are in `.gitignore` and do not go into git.
- When the image is built, `.dockerignore` leaves out `deploy/data/`, `deploy/backups/`, `agentchat-secrets/` and files such as `*.sqlite`, `secrets.enc.json` and `*.key` in every folder. So rebuilding the image after data exists does not copy records, DBs, the sign-in hash or the encrypted vault into the image (fixed in 1.1.0; checked from the files, not from a build).

## 2. Build and run in Synology Container Manager

1. Put the repository at `/volume1/docker/agentchat-vcs` on the NAS (for example `git clone https://github.com/timmy518/acc-studio-desktop.git /volume1/docker/agentchat-vcs`, or copy it from a PC through the shared folder).
2. **Create the master key first.** The compose file mounts `../agentchat-secrets` read-only, so without a key the container cannot create one at first start: it fails while saving the cluster token and, because of `restart: always`, keeps restarting (from reading the code). On a PC with Node 24, connect the NAS share and run the following from the repository copy folder. The key file format is one line holding 32 bytes in base64 (or 64 hex characters).

   ```powershell
   node deploy\vault-cli.js init-key --master-key "<NAS_MOUNT>\docker\agentchat-vcs\agentchat-secrets\master.key"
   ```

   Signing in to the NAS over SSH and saving the output of `openssl rand -base64 32` to `agentchat-secrets/master.key` gives the same format. This method was not tried on a NAS. If the key is lost, the values in the vault (cluster token, backup passphrase and so on) cannot be decrypted, so keep it separately.
3. DSM → **Container Manager → Project → Create**
4. Choose `/docker/agentchat-vcs/deploy` as the path → use the existing `docker-compose.yml` (whether Container Manager recognizes this file name right away was not checked)
5. Click **Build and start** (installs `Node 24 + Git + jj 0.48.0 + Dolt 2.8.0 + gh 2.69.0 + Python 3 + SQLite3` automatically, amd64 and arm64. Model CLIs are not in the image)
6. When the status becomes `healthy`, open **`http://<NAS-IP>:47862/`** (the chat window) in a browser. `/versions`, `/cluster` and `/backup` open too. `/versions/studio` from the old guide is now closed by default and gives 404 (it opens only when the server starts with `WORK_STUDIO_UI=1`).

## 3. Managing the web sign-in password & emergency recovery code (one-way `scrypt` hash)

- **The password at first start**: if there is no sign-in password hash, `start-nas.js` saves the environment variable `LIVE_VIEW_TOKEN` (6 characters or more) as the first password, and without it sets **a random password that is shown to no one**. The compose file has no `LIVE_VIEW_TOKEN`, so starting it as is gives a random password, and the container log tells you to run `set-password`. So set the password with method 1 below right after the first start.
- Operational tokens (`cluster.token`, the backup passphrase and so on) are kept in the AES-256-GCM secret vault (`secrets.enc.json`).
- **The web sign-in password and the single-use emergency recovery code** are stored only as a **one-way `scrypt` hash** that cannot be decrypted at all (`deploy/data/handoff/state/login-auth.json`, `/data/handoff/state/login-auth.json` inside the container).
- Changing the password **takes effect at once without restarting the container**, and existing sign-ins and the 15-minute lock (triggered by 10 wrong attempts) are reset automatically.

```bash
# Method 1 (Synology DSM → Container Manager → container agentchat-vcs → Terminal → bash)
node /app/deploy/vault-cli.js set-password

# Method 2 (reset directly through the NAS mount path from PowerShell on a PC, run from the repository copy folder)
node deploy\vault-cli.js set-password --state "<NAS_MOUNT>\docker\agentchat-vcs\deploy\data\handoff\state"

# Check the status (never prints plain text or any part of it)
node /app/deploy/vault-cli.js status
```

- **Emergency recovery from outside**: the first run of `set-password` (or, after signing in, **Tools ▾** → **Access** → **Issue recovery code**) shows a single-use recovery code (`XXXX-XXXX-XXXX-XXXX`) once. If you forget the password while away, **Forgot the password? Reset it with a recovery code** on the sign-in screen changes it to a new password right away.
- If the recovery code is lost too, you can force a reset at any time with **method 1 (DSM terminal)** or **method 2 (home PC)** above.

## 4. Connecting Windows PCs / laptops as compute workers (almost no local disk use)

A device used as a worker needs a copy of the repository, Node 24, and the CLIs it will run (signed in). On the first run on a PC, the cluster token is kept encrypted in the PC's local AES-256-GCM vault, and after that it runs without arguments. Run the commands below from the repository copy folder (`npm run worker -- …` works the same).

```powershell
# Method A: decrypt the token directly from the vault in the NAS shared folder and connect (no need to copy the token)
node bin/worker.js --coordinator http://<NAS-IP>:47862 --vault-state <NAS-mount>\docker\agentchat-vcs\deploy\data\handoff\state --master-key <NAS-mount>\docker\agentchat-vcs\agentchat-secrets\master.key

# Method B: on a remote laptop (Tailscale and so on), give the token once, then it is saved encrypted in the local vault
node bin/worker.js --coordinator http://<NAS-Tailscale-IP>:47862 --token <CLUSTER_TOKEN> --max-jobs 3

# From the second time on, run only this line
node bin/worker.js
```

- The token value for method B: the token the container created at first is only in the vault and cannot be viewed on screen (the connection command on `/cluster` also shows the placeholder `<CLUSTER_TOKEN>`) or with `vault-cli.js`. To use method B, set the token yourself. Run `node /app/deploy/vault-cli.js set cluster.token --value <new token>` in the container terminal and restart the container, or put `CLUSTER_TOKEN=<new token>` in the compose file's `environment` and restart; `start-nas.js` then uses that value and saves it in the vault (from reading the code). Workers that were already connected must reconnect with the new token.
- A PC worker clones the branch into an OS temporary folder only while it works, runs Claude/Codex/Antigravity, pushes the changes to the NAS over Smart HTTP Git, and deletes the temporary folder right away.
- When a PC is turned off, work fails over automatically to other PC/laptop workers connected to the NAS.
