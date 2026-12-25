'use strict';

const os = require('node:os');
const path = require('node:path');

// The sign-in store uses STATE_DIR. Backups and the file journal can use a different
// state folder. Only the default master key lives in a dedicated private directory.
function vaultFiles(STATE_DIR, WORK_STATE_DIR) {
  const vault = require('../auth/secret-vault');
  const out = [];
  for (const dir of new Set([STATE_DIR, WORK_STATE_DIR])) {
    if (!dir) continue;
    const key = vault.masterKeyPath(dir);
    out.push(key, vault.vaultPath(dir), vault.backupSettingsPath(dir));
    if (!(process.env.AGENTCHAT_MASTER_KEY_FILE || '').trim()) out.push(path.dirname(key));
  }
  return out;
}

// Build the side pane's scope for each request. file-view.js resolves real paths
// and enforces the same rules for text previews and raw images.
function createFileScope({
  paths: { APP_ROOT, STATE_DIR, WORK_STATE_DIR, TOKEN_DIR, TOKEN_FILE, tokenFiles },
  rootOf, membersOf, refresh, cache, jobs, jobRoot, turnFilesFor, versions, registry,
}) {
  function scope(conv) {
    const folders = new Set(), files = new Set();
    if (conv) {
      const root = rootOf(conv);
      const ids = membersOf(root);
      ids.add(conv);
      try { refresh(); } catch { /* use the log as last read */ }
      for (const e of cache.entries) {
        if (e.cwd && ids.has(e.session_id)) folders.add(e.cwd);
      }
      for (const j of jobs.values()) {
        if (j.cwd && (ids.has(j.sessionId) || jobRoot(j) === root)) folders.add(j.cwd);
      }
      for (const r of turnFilesFor(ids)) {
        if (r.cwd) folders.add(r.cwd);
        for (const f of r.files || []) {
          if (f && f.path) files.add(path.resolve(r.cwd || '', String(f.path)));
        }
      }
      // A work record contributes only the paths of the files it lists.
      if (versions) {
        try {
          for (const r of versions.conversationRuns([...ids])) {
            if (!r.folder || !Array.isArray(r.changedFiles)) continue;
            for (const f of r.changedFiles) files.add(path.resolve(r.folder, String(f)));
          }
        } catch { /* no work record */ }
      }
    }
    if (registry) {
      try {
        for (const g of registry.groups({ virtual: true })) {
          for (const p of g.paths || []) if (p.path) folders.add(p.path);
        }
      } catch { /* no registry */ }
    }
    return { folders: [...folders], files: [...files] };
  }

  function never() {
    return [
      STATE_DIR, ...(WORK_STATE_DIR ? [WORK_STATE_DIR] : []),
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), '.acc-studio', 'cli-accounts'),
      path.join(os.homedir(), '.acc-studio', 'cli-accounts'),
      TOKEN_DIR, path.dirname(TOKEN_FILE), tokenFiles.legacyDirFor(TOKEN_DIR),
      path.join(APP_ROOT, '접속용 비밀번호'), path.join(APP_ROOT, 'option-a.local.json'),
      ...vaultFiles(STATE_DIR, WORK_STATE_DIR),
    ];
  }

  return { scope, never };
}

module.exports = { createFileScope };
