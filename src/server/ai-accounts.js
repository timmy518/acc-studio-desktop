'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { T } = require('./i18n');
const { agents, createProfiles, unavailable, inUse, save } = require('./cli-profiles');
const { createCliAuth } = require('./cli-auth');

const slot = r => r.worker ? r.worker + ':' + r.id : r.id;
const identity = r => slot(r) + (r.generation ? '/' + r.generation : '');
const aliasKey = (root, agent) => JSON.stringify([root, agent]);
const same = (a, b) => a.agent === b.agent && slot(a) === slot(b);
const active = j => j.status === 'running' || j.status === 'queued';
const brief = r => ({ id: r.id, agent: r.agent, generation: r.generation || '', ...(r.worker && { worker: r.worker }) });

function createAccounts({ broadcast, STATE_DIR, LOG, jobs, sessions, jobRoot, membersOf, rootOf, saveSessions, refresh, cluster, central,
  limits, noteLimits, limitView, holdWork, profiles = createProfiles(), auth, ...runtime }) {
  const localAuth = auth || createCliAuth({ profiles, ...runtime });
  const settingsFile = path.join(STATE_DIR, 'ai-accounts.json');
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') settings = null; }
  const states = new Map();
  function rows() {
    if (central) {
      const remote = cluster.onlineWorkers().flatMap(w => (w.profiles || []).filter(r => w.agents.includes(r.agent))
        .map(r => ({ ...r, worker: w.workerId, host: w.hostname, signedIn: true })));
      return [...agents.map(agent => ({ agent, id: 'auto' })), ...remote];
    }
    const data = profiles.read();
    return [...agents.map(agent => profiles.find(agent, 'auto', data)), ...data.profiles];
  }
  function selected(agent, root) {
    if (!settings) throw unavailable();
    return settings[aliasKey(root || '', agent)] || settings[aliasKey('', agent)] || 'auto';
  }
  function choose(agent, root) {
    const id = selected(agent, root);
    const match = rows().find(r => r.agent === agent && slot(r) === id);
    if (!match) throw unavailable();
    return match;
  }
  function select(agent, root, id) {
    if (!settings || !agents.includes(agent) || typeof id !== 'string') throw unavailable();
    if (id || !root) {
      const row = rows().find(r => r.agent === agent && slot(r) === id);
      if (!row || (row.id !== 'auto' && !row.signedIn)) throw unavailable();
    }
    const next = { ...settings }, key = aliasKey(root, agent);
    if (id) next[key] = id;
    else delete next[key];
    save(settingsFile, next);
    settings = next;
    broadcast?.('usage.limits', { agent });
  }
  function drop(root) {
    if (!settings || !root) return;
    const next = { ...settings };
    for (const agent of agents) delete next[aliasKey(root, agent)];
    if (Object.keys(next).length === Object.keys(settings).length) return;
    save(settingsFile, next);
    settings = next;
  }
  function pin(job) {
    if (job.account) return;
    const root = jobRoot(job) || job.forkFrom || '';
    try {
      const r = choose(job.agent, root);
      job.account = brief(r);
      if (r.id !== 'auto' && !r.signedIn) job.accountUnavailable = true;
    } catch { job.accountUnavailable = true; }
    if (job.resumeId && job.account && (sessions.cliOwners?.[job.resumeId] || 'auto') !== identity(job.account)) {
      // A named profile cannot resume a different login's native session.
      // The existing, bounded handoff uses the conversation selected in ACC.
      if (job.worker) { job.accountUnavailable = true; return; }
      if (!job.forkFrom) {
        job.root = root;
        job.members ||= membersOf(root);
        job.crossFrom = root;
      }
      job.fork = false;
      job.resumeId = job.interim = job.interimFrom = null;
    }
  }
  function start(job) {
    pin(job);
    if (job.accountUnavailable) throw unavailable();
    if (central) { if (job.agent === 'claude' && !job.id) throw unavailable(); return; }
    const { id, agent, generation } = job.account;
    const lease = profiles.use(agent, id, generation);
    Object.defineProperty(job, 'accountEnv', { value: { ...lease.env, ...(id !== 'auto' && { AGENTS_HANDOFF_SKIP: '1' }) } });
    Object.defineProperty(job, 'releaseAccount', { value: lease.release });
  }
  function remember(job) {
    if (!job.sessionId || !job.account) return;
    const key = identity(job.account);
    if (key !== 'auto' && sessions.cliOwners?.[job.sessionId] !== key) {
      (sessions.cliOwners ||= {})[job.sessionId] = key;
      saveSessions();
    }
  }
  function finish(job, answer) {
    job.releaseAccount?.();
    remember(job);
    if (central || !job.accountEnv || job.account.id === 'auto' || !job.sessionId || !answer) return;
    // Isolated homes do not inherit the default CLI's handoff hooks. Write
    // the user text (never the internal prompt) and the final response once.
    const base = { agent: job.agent, session_id: job.sessionId, cwd: job.cwd, host: os.hostname(),
      project: path.basename(job.cwd || '') || 'default' };
    const records = [
      { ...base, ts: job.startedAt, role: 'user', summary: String(job.text || '') },
      { ...base, ts: job.finishedAt, role: 'assistant', model: job.modelSeen || job.model || '', summary: String(answer) },
    ];
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, records.map(r => JSON.stringify(r) + '\n').join(''));
    refresh();
  }
  function externalEnv(agent, sessionId, target) {
    const key = sessions.cliOwners?.[sessionId] || 'auto';
    // A session created before account management belongs to the original
    // CLI login. Do not open it under a replacement login in a terminal.
    const r = rows().find(item => item.agent === agent && identity(item) === key);
    if (!r || central || (r.id !== 'auto' && (target === 'app' || !r.signedIn))) throw unavailable();
    return r.id === 'auto' ? null : profiles.env(agent, r.id);
  }
  function limitFor(agent, root) {
    try { return selected(agent, root); } catch { return 'missing'; }
  }
  function working(r) {
    return [...jobs.values()].filter(j => active(j) && same(j.account || { agent: j.agent, id: 'auto' }, r)).length;
  }
  function state(r) {
    const k = r.agent + ':' + slot(r);
    if (!states.has(k)) states.set(k, {});
    return states.get(k);
  }
  async function check(r, ownLock = false) {
    const s = state(r);
    if (s.pending || s.checking) return s.checking;
    s.checking = (async () => {
      let release;
      try {
        // Do not observe a second ACC process halfway through a login.
        if (!ownLock) release = profiles.lock(r.agent, r.id, false);
        const info = await localAuth.run(r.agent, r.id, 'status');
        const current = profiles.find(r.agent, r.id);
        if (s.pending || identity(current) !== identity(r)) return;
        if (r.id !== 'auto' && current.signedIn !== info.signedIn) profiles.mark(r.agent, r.id, info.signedIn);
        const identified = info.signedIn && info.email ? profiles.identify(r.agent, r.id, info.email) : current;
        if (identity(identified) !== identity(current)) noteLimits(r.agent, { at: new Date().toISOString(), windows: {} }, true, r.id);
        s.info = { signedIn: info.signedIn, email: info.email || '', plan: info.plan || '', generation: identity(identified) };
        if (info.limits) noteLimits(r.agent, info.limits, true, r.id);
        s.failed = false;
      } catch { s.failed = true; s.info = null; }
      finally { release?.(); }
    })();
    try { await s.checking; } finally { s.checking = null; }
  }
  async function inspect(agent, id) {
    if (central) throw unavailable();
    const list = rows().filter(r => !agent || (agent === r.agent && r.id === id));
    if (!list.length) throw unavailable();
    // Keep CLI startup costs bounded when many profiles have been saved.
    await Promise.all(Array.from({ length: Math.min(list.length, 3) }, async () => {
      while (list.length) await check(list.shift());
    }));
  }
  function change(agent, id, action) {
    if (central || !['login', 'logout', 'change', 'cancel'].includes(action)) throw unavailable();
    const r = profiles.find(agent, id), s = state(r);
    if (action === 'cancel') {
      if (s.pending !== 'login' || !s.cancel) throw unavailable();
      s.cancel(); return;
    }
    if (action === 'change' && agent !== 'antigravity') throw unavailable();
    if (s.pending || s.checking || working(r)) throw inUse();
    const unlock = profiles.lock(agent, id, true);
    const release = holdWork(T('CLI 계정 변경 중입니다.'));
    s.pending = action; s.error = ''; s.cancelled = false;
    s.done = (async () => {
      try {
        if (action !== 'login') {
          await localAuth.run(agent, id, 'logout', s);
          profiles.mark(agent, id, false, true);
          noteLimits(agent, { at: new Date().toISOString(), windows: {} }, true, id);
          s.info = null;
        }
        if (action !== 'logout') {
          s.pending = 'login';
          await localAuth.run(agent, id, 'login', s);
          profiles.mark(agent, id, true, true);
          noteLimits(agent, { at: new Date().toISOString(), windows: {} }, true, id);
        }
      } catch {
        s.error = s.cancelled ? T('로그인을 취소했습니다.') : T('계정 변경을 마치지 못했습니다. 로그인 상태를 확인하세요.');
      } finally {
        s.pending = null;
        // Keep the writer lease through identity reconciliation. An earlier
        // login may be restored by the status check, changing the generation.
        try { await check(profiles.find(agent, id), true); } catch { s.failed = true; }
        finally { unlock(); release(); }
      }
    })();
  }
  function view(root, local, usage) {
    if (!settings) throw unavailable();
    const choices = agents.map(agent => ({ agent, default: selected(agent, ''),
      override: root ? settings[aliasKey(root, agent)] || '' : '', selected: selected(agent, root) }));
    const accounts = rows().map(r => {
      const s = state(r), info = s.info?.generation === identity(r) && s.info;
      const lim = limitView(limits[r.id === 'auto' ? r.agent : r.agent + ':' + slot(r)]);
      const used = usage[r.agent + ':' + identity(r)];
      return { agent: r.agent, id: slot(r), alias: r.alias || '', host: r.host || '', running: working(r),
        signedIn: s.failed ? null : (info ? info.signedIn : r.signedIn ?? null),
        pending: s.pending || '', checking: !!s.checking, failed: !!s.failed,
        ...(local && { email: info?.email || '', error: s.error || '' }),
        plan: info?.plan || lim?.plan || '', windows: lim?.windows || {}, usage: used || null };
    });
    return { local, central: !!central, root, choices, accounts };
  }
  async function handle(req, res, { readBody, json, isLoopback, findConversation, usage }) {
    if (req.method !== 'POST' || req.headers['x-agent-chat'] !== '1') return json(res, 403, { error: T('요청을 확인할 수 없습니다.') });
    const local = !central && isLoopback(req);
    try {
      const b = JSON.parse(await readBody(req, 4096));
      const { op, agent, id } = b;
      const root = b.root ? rootOf(String(b.root)) : '';
      if (root && (root.length > 256 || !findConversation(root))) throw unavailable();
      if (op === 'select') {
        const target = b.scope === 'default' ? '' : root;
        if (!target && !local && !central) throw unavailable();
        if (b.confirm !== true) throw unavailable();
        select(agent, target, id);
      } else if (op !== 'list') {
        if (!local) return json(res, 403, { error: T('이 PC의 창에서만 할 수 있습니다') });
        if (op === 'add' || op === 'rename') {
          if (op === 'rename' && !id) throw unavailable();
          profiles.add(agent, b.alias, op === 'rename' ? id : null);
        } else if (op === 'status') await inspect(agent, id);
        else if (b.confirm === true) change(agent, id, op);
        else throw unavailable();
      }
      return json(res, 200, view(root, local, usage()));
    } catch (e) {
      return json(res, 409, { error: e.safeMessage || T('계정 설정을 적용할 수 없습니다. 별칭과 로그인 상태, 진행 중인 작업을 확인하세요.') });
    }
  }
  return { handle, pin, externalEnv, start, remember, finish, select, limitFor, drop, inspect, change, state, view, profiles };
}

module.exports = { createAccounts, identity, slot };
