'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { treeKillOn } = require('./kill-tree');
const { T } = require('./i18n');

// Never forward a command, an OAuth URL, stdout, stderr, or a credential to a
// browser, the shared log, or the NAS. Only pass explicitly recognized fields.
const mail = value => String(value || '').match(/[\w.+-]{1,90}@[\w.-]{1,120}\.[a-z]{2,24}\b/i)?.[0] || '';
const plan = value => /^[a-z0-9_ -]{1,40}$/i.test(value || '') ? value : '';
const commands = {
  claude: { status: ['auth', 'status', '--json'], login: ['auth', 'login', '--claudeai'], logout: ['auth', 'logout'] },
  codex: { status: ['app-server'], login: ['login'], logout: ['logout'] },
  antigravity: { status: ['login', '--status'], login: ['login'], logout: ['logout'] },
};

function createCliAuth({ profiles, bins, spawnModel, cleanChildEnv, timeout = 12000, loginTimeout = 300000 }) {
  function run(agent, id, action, state) {
    return new Promise((resolve, reject) => {
      const checking = action === 'status', rpc = checking && agent === 'codex';
      const cwd = path.join(profiles.dir, 'helper');
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
      const child = treeKillOn(spawnModel(bins[agent], commands[agent][action], {
        cwd, windowsHide: true, stdio: ['pipe', checking ? 'pipe' : 'ignore', checking ? 'pipe' : 'ignore'],
        env: cleanChildEnv({ AGENTS_HANDOFF_SKIP: '1', ...profiles.env(agent, id) }),
      }));
      let done = false, out = '', err = '', account;
      const timer = setTimeout(() => finish(account), action === 'login' ? loginTimeout : timeout);
      function finish(result) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (state) state.cancel = null;
        if (child.exitCode == null && child.signalCode == null && child.pid) {
          try { child.kill(); } catch {}
        }
        if (!result) reject(Error(T('CLI 응답을 확인하지 못했습니다. 설치 상태와 실행 PC의 로그인 창을 확인하세요.')));
        else resolve(result);
      }
      if (state) state.cancel = () => { state.cancelled = true; finish(); };
      child.on('error', () => finish());
      child.stdin.on('error', () => {});
      child.once('close', code => {
        if (done) return;
        if (!checking) return finish(code === 0 ? { ok: true } : null);
        if (rpc) return finish(account);
        if (agent === 'antigravity' && (code === 0 || code === 1))
          return finish({ signedIn: code === 0, email: code === 0 ? mail(out + ' ' + err) : '' });
        try {
          const o = JSON.parse(out);
          if (typeof o.loggedIn === 'boolean') return finish({ signedIn: o.loggedIn, email: o.loggedIn ? mail(o.email) : '',
            plan: o.loggedIn ? plan(o.subscriptionType || o.planTier) : '' });
        } catch {}
        finish();
      });
      const send = o => child.stdin.write(JSON.stringify(o) + '\n');
      if (rpc) send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'acc_accounts', version: '1.0.0' } } });
      else if (checking || action === 'logout') child.stdin.end();
      child.stderr?.setEncoding('utf8').on('data', s => { if (err.length < 4096) err += s.slice(0, 4096); });
      child.stdout?.setEncoding('utf8').on('data', s => {
        if (done) return;
        out += s;
        if (out.length > 1024 * 1024) return finish(account);
        if (!rpc) return;
        while (!done && out.includes('\n')) {
          const split = out.indexOf('\n'), line = out.slice(0, split);
          out = out.slice(split + 1);
          let r;
          try { r = JSON.parse(line); } catch { continue; }
          if (r.id === 1 && r.result) {
            send({ method: 'initialized', params: {} });
            send({ id: 2, method: 'account/read', params: { refreshToken: false } });
          } else if (r.id === 2 && r.result && 'account' in r.result) {
            const a = r.result.account;
            account = { signedIn: !!a, email: mail(a?.email), plan: plan(a?.planType) };
            if (a?.type !== 'chatgpt') return finish(account);
            send({ id: 3, method: 'account/rateLimits/read', params: {} });
          } else if (r.id === 3 && account) {
            const rl = r.result?.rateLimits;
            if (rl) {
              const windows = {};
              for (const k of ['primary', 'secondary']) {
                const w = rl[k], duration = Number(w?.windowDurationMins), ts = Number(w?.resetsAt) * 1000;
                if (![300, 10080].includes(duration) || !Number.isFinite(w?.usedPercent)) continue;
                windows[duration === 300 ? 'five_hour' : 'seven_day'] = {
                  pct: w.usedPercent, resetsAt: ts > 0 && ts < 8e15 ? new Date(ts).toISOString() : null,
                };
              }
              if (Object.keys(windows).length) account.limits = { windows, at: new Date().toISOString(), plan: account.plan };
            }
            finish(account);
          } else if (r.error && (r.id === 1 || r.id === 2)) finish();
        }
      });
    });
  }
  return { run };
}

// Check the OS login again just before dispatch. A terminal or another
// Antigravity app can change it without touching ACC's catalogue or locks.
async function verifyAgyLogin(profiles, auth, generation) {
  const info = await auth.run('antigravity', 'auto', 'status').catch(() => null);
  if (!info?.signedIn || !profiles.matchesAgy(info.email, generation))
    throw require('./cli-profiles').unavailable();
}
module.exports = { createCliAuth, verifyAgyLogin };
