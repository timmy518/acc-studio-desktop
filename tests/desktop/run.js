'use strict';
// Launch the compiled WinForms/WebView2 test target on a fresh private profile.
// No browser debug port, real CLI login or live history is required.
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { profile } = require('./fixtures');
const { remoteFixture } = require('./https-fixture');

(async () => {
  const f = await profile();
  const exe = path.join(process.argv[2], 'WindowTest.exe');
  let proxy;
  try {
    // Run on the bundled Node. A leaked pipe or worker prevents natural
    // exit even when the terminal gave the right output and an exit code.
    const server = path.join(process.argv[2], 'server');
    const output = execFileSync(path.join(server, 'node.exe'),
      [path.join(__dirname, 'terminal.js'), server], { windowsHide: true, timeout: 20000,
        encoding: 'utf8', env: f.env, cwd: f.profile });
    if (!output.includes('ACC_TERMINAL_OK')) throw Error('Missing native terminal output');
    console.log('PASS native terminal output and natural cleanup');
    // A historical record (no per-request breakdown) in this fixture alone.
    const state = path.join(f.root, 'handoff', 'state');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(path.join(state, 'usage.jsonl'), JSON.stringify({
      ts: new Date().toISOString(), agent: 'codex', model: 'gpt-6.3-astra',
      input: 1000000, cached: 0, cache_write: 0, output: 0,
    }) + '\n', { flag: 'wx' });
    proxy = await remoteFixture(f);
    const child = spawn(exe, [String(f.port), ...proxy.args], {
      env: { ...f.env, AGENT_CHAT_CLI_RUNNER: path.join(process.argv[2],'server/node.exe') },
      windowsHide: true, stdio: 'inherit', timeout: 300000,
    });
    const result = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    const report = fs.readFileSync(path.join(f.profile,'test-results.txt'), 'utf8');
    console.log(report);
    if (result !== 0 || !report.includes('PASS complete')) throw Error('Window integration failed: ' + result);
  } finally {
    proxy?.close();
    await f.stop();
    f.clean();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
