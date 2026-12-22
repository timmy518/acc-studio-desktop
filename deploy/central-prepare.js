'use strict';

// Explicit bootstrap for an EMPTY installation only. An existing journal must
// keep its original key. Stage migrations with central-data.js instead.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function prepare(directory) {
  const root = path.resolve(directory);
  if (fs.existsSync(root) && (!fs.lstatSync(root).isDirectory() || fs.readdirSync(root).length))
    throw Error('Choose a new, empty instance directory. Existing files will not be replaced.');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const name of ['data', 'keys', 'network-state', 'backups', 'tls']) {
    fs.mkdirSync(path.join(root, name), { mode: 0o700 });
  }
  fs.writeFileSync(path.join(root, 'keys/master.key'), crypto.randomBytes(32).toString('base64') + '\n',
    { mode: 0o600, flag: 'wx', flush: true });
  return { ready: true, standby: true };
}
if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error('central-prepare.js NEW_INSTANCE_PATH');
    console.log(JSON.stringify(prepare(process.argv[2])));
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = { prepare };
