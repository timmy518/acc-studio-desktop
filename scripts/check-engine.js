'use strict';

// Compare only the shared engine. The two shells intentionally have
// different platform permissions, user flows, Git policy and packaging.
const fs = require('node:fs');
const path = require('node:path');
const files = require('./shared-engine.json');
const root = path.resolve(__dirname, '..');
const peer = process.argv[2] && path.resolve(process.argv[2]);
const runtime = process.argv.includes('--runtime');
if (process.argv[2] === '--runtime' || process.argv.length > (runtime ? 4 : 3)) {
  throw Error('Usage: node scripts/check-engine.js [other-checkout [--runtime]]');
}
if (new Set(files).size !== files.length) throw Error('Duplicate engine module');
const read = (base, name) => {
  if (!/^(?:src|web|scripts|tests)\/(?:[a-zA-Z0-9-]+\/)*[a-zA-Z0-9-]+\.(?:js|c|json)$/.test(name)) {
    throw Error('Invalid engine path ' + name);
  }
  const file = path.join(base, name);
  if (!fs.lstatSync(file).isFile()) throw Error('Not a regular file ' + name);
  return fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
};
let count = 0;
for (const name of files) {
  if (runtime && !name.startsWith('src/') && !name.startsWith('web/')) continue;
  const source = read(root, name);
  if (peer && read(peer, name) !== source) {
    process.exitCode = 1;
    console.error('Engine mismatch in ' + name);
  }
  count++;
}
if (!process.exitCode) console.log(count + (peer ? ' shared files match' : ' shared files present'));
