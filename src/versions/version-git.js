'use strict';

const { spawnSync } = require('node:child_process');
const { gitHead } = require('./version-inputs');

// Desktop uses its original Git invocation and portable configuration.
function versionGit(root, args, options) {
  return spawnSync('git', ['-c', 'safe.directory=*', '-C', root, ...args], {
    windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, ...options,
  });
}

module.exports = { versionGit, gitHead };
