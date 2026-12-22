'use strict';

const fs = require('node:fs');
const { promisify } = require('node:util');
const exec = promisify(require('node:child_process').execFile);
const { findBin } = require('../studio/ops/studio-bins');

// Studio tasks already have isolated Git branches. Keep the authentication
// header out of command lines, repository configuration and model processes.
function studioWorker({ coordinator, token, safeBranch, routeChoice }) {
  async function urlFor(task) {
    const file = new URL(task.repoUrl, coordinator).pathname;
    if (!/^\/work-git\/[a-zA-Z0-9_.-]+\.git$/.test(file)) throw Error('Invalid studio URL');
    return new URL(file, routeChoice ? await routeChoice.get() : coordinator).href;
  }
  const git = async (cwd, args, remote = false) => {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
    delete env.CLUSTER_TOKEN;
    if (remote) Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: 'X-Cluster-Token: ' + token });
    const r = await exec(findBin('git') || 'git', ['-c', 'http.followRedirects=false', '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args],
      { cwd, env, windowsHide: true, encoding: 'utf8' });
    return r.stdout.trim();
  };
  async function checkout(task, cwd) {
    const branch = safeBranch(task.payload.branch);
    if (!branch || fs.readdirSync(cwd).length) throw Error('Invalid studio checkout');
    await git(cwd, ['clone', '--depth', '1', '--branch', branch, '--', await urlFor(task), '.'], true);
  }
  async function publish(task, cwd) {
    const pushedBranch = safeBranch(task.payload.pushBranch);
    if (!pushedBranch || ['readonly', 'plan'].includes(task.payload.mode)) return {};
    if (await git(cwd, ['status', '--porcelain'])) {
      await git(cwd, ['add', '-A']);
      await git(cwd, ['-c', 'user.name=Worker Agent', '-c', 'user.email=worker@localhost', 'commit', '-m', 'worker: ' + task.taskId]);
    }
    const commit = await git(cwd, ['rev-parse', 'HEAD']);
    if (commit === await git(cwd, ['rev-parse', 'refs/remotes/origin/' + safeBranch(task.payload.branch)])) return {};
    await git(cwd, ['push', '--', await urlFor(task), 'HEAD:refs/heads/inbox/' + pushedBranch], true);
    return { pushedBranch, commit };
  }
  return { checkout, publish };
}

module.exports = { studioWorker };
