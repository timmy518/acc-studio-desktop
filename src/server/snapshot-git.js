'use strict';

// Project setup, history queries and snapshots share this Git runner. The snapshot
// store owns the saved records. Read settings and running jobs at the time of use.
function createSnapshotGit({ spawn, versions, sessions, jobs }) {
  function snapshotsOn() {
    return versions ? sessions.settings.snapshots === true : sessions.settings.snapshots !== false;
  }

  function activeJobs() {
    return [...jobs.values()].filter(job => job.status === 'running');
  }

  function git(args, opts) {
    return new Promise(resolve => {
      let child;
      try {
        const env = { ...process.env, ...opts.env };
        for (const key of Object.keys(env)) {
          if (/^(?:LIVE_VIEW_TOKEN|CLUSTER_TOKEN|BACKUP_PASSPHRASE|AGENTCHAT_MASTER_KEY_FILE|AGENTCHAT_VAULT_FILE|WORK_VERSION_CONNECTIONS)$/i.test(key)) delete env[key];
        }
        child = spawn('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=', ...args], {
          cwd: opts.cwd, env, windowsHide: true,
        });
      } catch (e) {
        return resolve({ code: -1, out: Buffer.alloc(0), err: e.message });
      }

      // A restored blob can contain arbitrary bytes. Decode only diagnostics.
      const out = [], err = [];
      child.stdout.on('data', chunk => out.push(chunk));
      child.stderr.on('data', chunk => err.push(chunk));
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* already closed */ }
      }, opts.timeout || 60000);
      child.on('error', e => {
        clearTimeout(timer);
        const message = /ENOENT/.test(e.message) ? 'git이 설치되어 있지 않습니다' : e.message;
        resolve({ code: -1, out: Buffer.alloc(0), err: message });
      });
      child.on('close', code => {
        clearTimeout(timer);
        resolve({ code, out: Buffer.concat(out), err: Buffer.concat(err).toString('utf8') });
      });
    });
  }

  return { git, snapshotsOn, activeJobs };
}

module.exports = { createSnapshotGit };
