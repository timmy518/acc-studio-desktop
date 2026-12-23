'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net');
const { fakeBins } = require('../shared-conversation/instance');
const { setTimeout: sleep } = require('node:timers/promises');

async function profile() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-desktop-'));
  const root = path.join(profile, 'data');
  const port = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => { const p = probe.address().port; probe.close(() => resolve(p)); });
  });
  const env = { ...process.env, ...fakeBins(profile), AGENT_CHAT_CLI_RUNNER: process.execPath,
    ACC_TEST_PROFILE: profile, SHARED_TEST_DIR: profile, ACC_DESKTOP_ROOT: root, AGY_PRINT: '1', USERPROFILE: profile, HOME: profile };
  delete env.CODEX_HOME; delete env.CLAUDE_CONFIG_DIR;
  fs.mkdirSync(path.join(root, 'handoff'), { recursive: true });
  fs.writeFileSync(path.join(root, 'handoff', 'fake.json'), JSON.stringify({ accounts: true, delay: { claude: 2400 }, args: true }));
  const read = name => JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8'));
  const request = (route, body, timeout = 20000) => fetch('http://127.0.0.1:' + port + '/api/' + route, {
    headers: { 'X-Agent-Chat': '1', 'Content-Type': 'application/json' },
    method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
  });
  async function ready(oldPid = -1) {
    for (let n = 0; n < 140; n++) {
      try {
        const info = read('runtime');
        if (info.port === port && info.serverPid && info.serverPid !== oldPid) {
          const state = await (await request('reload', undefined, 1000)).json();
          if (state.ok && state.pid === info.serverPid) return state;
        }
      } catch { /* The worker is starting. */ }
      await sleep(250);
    }
    throw Error('Timed out waiting for a private server');
  }
  async function stop() {
    if (!fs.existsSync(path.join(root, 'runtime.json'))) return;
    const status = await ready(), info = read('runtime');
    if (info.port !== port || status.pid !== info.serverPid) throw Error('Unexpected server');
    if (!info.detached) fs.writeFileSync(path.join(root, 'stop.json'), JSON.stringify({ ...info, expires: Date.now() + 90000 }));
    const response = await request('restart', { force: info.detached === true }, 90000);
    if (!response.ok) throw Error('Stop failed: ' + response.status);
    for (let n = 0; n < 100; n++) {
      if (!fs.existsSync(path.join(root, 'runtime.json'))) return;
      await sleep(100);
    }
    throw Error('Worker did not exit');
  }
  function clean() {
    if (path.dirname(profile) !== os.tmpdir() || !path.basename(profile).startsWith('acc-desktop-') ||
      fs.lstatSync(profile).isSymbolicLink() || fs.existsSync(path.join(root, 'runtime.json'))) throw Error('Unexpected test directory');
    fs.rmSync(profile, { recursive: true, maxRetries: 15, retryDelay: 200 });
  }
  return { profile, root, port, env, ready, stop, request, clean, read };
}
module.exports = { profile };
