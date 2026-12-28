'use strict';

// Build and exercise exactly the same release payload from a working copy.
// Include only the audited engine modules when a new module is not in Git yet.
// Platform-specific files under desktop/ belong to the installed host only.
const { execFileSync } = require('node:child_process');
const modules = require('../scripts/shared-engine.json').filter(name => name.startsWith('src/'));
modules.push('src/versions/version-git.js');

function runtimeFiles(root) {
  const tracked = execFileSync('git', ['ls-files','-z','--','src','web','bin','hooks','chrome-extension'],
    { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  for (const name of modules) {
    if (!/^src\/(?:[a-z0-9-]+\/)+[a-z0-9-]+\.js$/.test(name)) throw Error('Invalid engine module ' + name);
  }
  return [...new Set([...tracked, ...modules, 'package.json', 'package-lock.json'])];
}

module.exports = { runtimeFiles };
