'use strict';
// Administrative extraction only. Do not install or uninstall on the builder.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { version } = require('../../desktop/release.json');
const root = path.resolve(__dirname, '../..');
const out = path.resolve(__dirname, '../../desktop/out');
const built = path.join(out, 'ACC Studio');
const name = 'ACC-Studio-Desktop-' + version + '-win-x64';
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run = (exe, args) => execFileSync(path.join(process.env.SystemRoot, 'System32', exe),
  args, { timeout: 300000, stdio: 'inherit', windowsHide: true });
function manifest(dir) {
  const entries = fs.readdirSync(dir, { recursive: true }).sort();
  const files = {};
  for (const rel of entries) {
    const file = path.join(dir, rel), stat = fs.lstatSync(file);
    if (stat.isDirectory()) continue;
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), rel);
    assert.doesNotMatch(rel, /(^|[\\/])(\.git|\.env|\.npmrc|WindowTest\.exe|runtime\.json|stop\.json|handoff\.jsonl|.*\.(db|sqlite|pem|key|log))($|[\\/])/i);
    files[rel] = sha(file);
  }
  return files;
}
function verify(where, wanted) {
  const roots = fs.readdirSync(where, { recursive: true }).filter(rel => path.basename(rel) === 'ACC Studio.exe');
  assert.equal(roots.length, 1, 'Expected one executable in ' + where);
  const dir = path.dirname(path.join(where, roots[0]));
  const actual = manifest(dir);
  assert.deepEqual(Object.keys(actual), Object.keys(wanted), 'File list does not match');
  for (const rel of Object.keys(wanted)) assert.equal(actual[rel], wanted[rel], rel);
  console.log('PASS ' + path.basename(where) + ' matched all ' + Object.keys(actual).length + ' files');
}
function main() {
  if (process.platform !== 'win32') throw Error('Run the package verification on Windows');
  const expected = manifest(built);
  for (const rel of ['ACC Studio.exe', 'WebView2Loader.dll', 'server/node.exe', 'server/desktop/engine.js',
    'server/desktop/engine-cache.js', 'server/desktop/web-release.js', 'server/desktop/engine-updates.js',
    'server/tools/bin/jj.exe', 'server/tools/bin/dolt.exe', 'server/node_modules/node-pty/prebuilds/win32-x64/conpty.node',
    'chrome-extension/manifest.json', 'chrome-extension/panel.html', 'chrome-extension/worker.js',
    'server/src/server/chrome-tab.js', 'server/node_modules/ws/package.json', 'server/bin/server.js', 'server/hooks/agentchat-mcp.js', 'LICENSE.txt', 'NOTICE.txt'])
    assert.ok(expected[path.normalize(rel)], rel);
  for (const file of fs.readdirSync(path.join(root, 'chrome-extension'), { recursive: true })) {
    const source = path.join(root, 'chrome-extension', file);
    if (fs.statSync(source).isFile()) assert.equal(sha(path.join(built, 'chrome-extension', file)), sha(source), file);
  }
  assert.equal(require(path.join(built, 'server/package.json')).version, require('../../package.json').version);
  const sums = fs.readFileSync(path.join(out, 'SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/);
  for (const suffix of ['-Setup.exe', '.msi', '.zip']) {
    const file = name + suffix;
    assert.ok(sums.includes(sha(path.join(out, file)) + '  ' + file), file);
  }
  execFileSync(path.join(out, name + '-Setup.exe'), ['--verify'],
    { timeout: 180000, stdio: 'inherit', windowsHide: true });
  console.log('PASS installer extracted and checked both payloads without installing');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-verify-'));
  try {
    const zip = path.join(tmp, 'zip'), msi = path.join(tmp, 'msi');
    fs.mkdirSync(zip);
    fs.mkdirSync(msi);
    run('tar.exe', ['-xf', path.join(out, name + '.zip'), '-C', zip]);
    verify(zip, expected);
    run('msiexec.exe', ['/a', path.join(out, name + '.msi'), '/qn', '/norestart', 'TARGETDIR=' + msi]);
    verify(msi, expected);
  } finally {
    if (path.dirname(tmp) !== os.tmpdir() || !path.basename(tmp).startsWith('acc-verify-') ||
        fs.lstatSync(tmp).isSymbolicLink()) throw Error('Unexpected verification folder');
    fs.rmSync(tmp, { recursive: true, maxRetries: 15, retryDelay: 200 });
  }
}
main();
