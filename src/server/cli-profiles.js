'use strict';

// This directory belongs to the OS user on the execution PC. Never put it
// under the shared handoff, a checkout or a coordinator backup. The CLIs own
// their credential stores. ACC only reads its own catalogue of opaque IDs.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHmac } = require('node:crypto');
const { T } = require('./i18n');
const agents = ['claude', 'codex', 'antigravity'];
const isId = id => typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);
const validAlias = alias => typeof alias === 'string' && alias.trim().length > 0 && alias.length <= 48 &&
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(alias);
const validProfile = r => isId(r?.id) && ['claude', 'codex'].includes(r.agent) && validAlias(r.alias);
const validAgy = r => isId(r?.id) && validAlias(r.alias) && (r.generation === '' || isId(r.generation));
const fingerprint = (salt, agent, id, email) => createHmac('sha256', salt)
  .update(agent + '/' + id + '/' + email.trim().toLowerCase()).digest('hex');
const accountError = message => Object.assign(Error(message), { safeMessage: message });
const unavailable = () => accountError(T('이 계정을 사용할 수 없습니다. AI 계정 관리에서 로그인과 실행 PC를 확인하세요.'));
const inUse = () => accountError(T('이 계정에서 진행 중인 작업이나 로그인이 끝난 뒤 다시 시도하세요.'));

function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + randomUUID();
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
}

function catalogueDir() {
  const testing = process.env.SHARED_TEST_DIR;
  return path.join(testing || process.env.LOCALAPPDATA || os.homedir(), '.acc-studio', 'cli-accounts');
}

function createProfiles(dir = catalogueDir()) {
  const file = path.join(dir, 'profiles.json');
  function read() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.profiles.every(validProfile) && data.auto && (data.agyAccounts || []).every(validAgy)) return data;
    } catch (e) { if (e.code === 'ENOENT') return { profiles: [], auto: {} }; }
    throw unavailable();
  }
  // Leases protect a profile across web, desktop and PC worker processes.
  // A writer excludes new turns, then checks for already registered readers.
  function lease(key, write) {
    const folder = path.join(dir, 'locks', key);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const current = path.join(folder, write ? 'change' : process.pid + '-' + randomUUID());
    const busy = name => {
      const entry = path.join(folder, name);
      try {
        const pid = Number(fs.readFileSync(entry, 'utf8'));
        if (!Number.isSafeInteger(pid) || pid < 1) return true;
        try { process.kill(pid, 0); return true; }
        catch (e) { if (e.code !== 'ESRCH') return true; }
        fs.unlinkSync(entry);
        return false;
      } catch (e) { return e.code !== 'ENOENT'; }
    };
    if (busy('change')) throw inUse();
    try { fs.writeFileSync(current, String(process.pid), { flag: 'wx', mode: 0o600 }); }
    catch { throw inUse(); }
    let held = true;
    const close = () => { if (held) { held = false; try { fs.unlinkSync(current); } catch {} } };
    if (write ? fs.readdirSync(folder).some(n => n !== 'change' && busy(n)) : busy('change')) {
      close(); throw inUse();
    }
    return close;
  }
  function update(fn) {
    const release = lease('catalogue', true);
    try {
      const data = read(), result = fn(data);
      save(file, data);
      return result;
    } finally { release(); }
  }
  function find(agent, id, data = read()) {
    if (!agents.includes(agent)) throw unavailable();
    if (id === 'auto') return { id, agent, alias: '', ...data.auto[agent] };
    const row = data.profiles.find(r => r.agent === agent && r.id === id);
    if (!row) throw unavailable();
    return row;
  }
  function add(agent, alias, id) {
    return update(data => {
      if (!['claude', 'codex'].includes(agent) || !validAlias(alias) ||
          data.profiles.some(r => r.agent === agent && r.id !== id && r.alias.toLowerCase() === alias.trim().toLowerCase()))
        throw accountError(T('같은 모델에서 아직 쓰지 않는 별칭을 48자 이내로 입력하세요.'));
      if (id) {
        if (id === 'auto') throw unavailable();
        const row = find(agent, id, data);
        row.alias = alias.trim();
        return row;
      }
      const row = { id: randomUUID(), agent, alias: alias.trim(), signedIn: false };
      const home = path.join(dir, row.id);
      fs.mkdirSync(home, { mode: 0o700 });
      // A new Codex home is independent even on machines using a shared keyring.
      if (agent === 'codex') fs.writeFileSync(path.join(home, 'config.toml'),
        'cli_auth_credentials_store = "file"\n', { flag: 'wx', mode: 0o600 });
      data.profiles.push(row);
      return row;
    });
  }
  function env(agent, id) {
    if (!id || id === 'auto') return {};
    find(agent, id);
    const home = path.join(dir, id);
    if (!fs.existsSync(home) || fs.realpathSync(home) !== path.join(fs.realpathSync(dir), id)) throw unavailable();
    const vars = agent === 'claude' ? { CLAUDE_CONFIG_DIR: home } : { CODEX_HOME: home };
    // undefined removes the inherited value in both spawn and app-server.
    const billing = require('./launch-guard').BILLING_ENV;
    const remove = new Set([...billing, 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR',
      'CLAUDE_SESSIONS_DIR', 'CODEX_ACCESS_TOKEN', 'CODEX_AUTH_JSON', 'CODEX_SQLITE_HOME', 'CODEX_CLI_AUTH_CREDENTIALS_STORE']);
    for (const key of Object.keys(process.env)) if (remove.has(key.toUpperCase())) vars[key] = undefined;
    return vars;
  }
  // Keep a provider identity local. Rechecking the same login can recover
  // its ledger without putting a mailbox or an account token on the NAS.
  function identify(agent, id, email) {
    const data = read();
    const digest = salt => fingerprint(salt, agent, id, email);
    const existing = find(agent, id, data);
    if (!email || (data.salt && existing.fingerprint === digest(data.salt) && existing.signedIn)) return existing;
    return update(store => {
      const current = find(agent, id, store);
      const k = digest(store.salt ||= randomUUID());
      const known = store.known ||= {};
      if (!Object.hasOwn(known, k)) known[k] = current.fingerprint ? randomUUID() : current.generation || '';
      current.generation = known[k];
      current.fingerprint = k;
      if (id === 'auto') {
        current.signedIn = true;
        store.auto[agent] = { generation: current.generation, signedIn: true, fingerprint: k };
        if (agent === 'antigravity' && store.agyTarget && !agyAccounts(store).blocked) delete store.agyTarget;
      }
      return current;
    });
  }
  function mark(agent, id, signedIn, rotate = false) {
    return update(data => {
      const row = find(agent, id, data);
      if (rotate) { row.generation = randomUUID(); delete row.fingerprint; }
      row.signedIn = signedIn;
      if (id === 'auto') data.auto[agent] = { generation: row.generation, signedIn, fingerprint: row.fingerprint };
      return row;
    });
  }
  function lock(agent, id, write) {
    if (!agents.includes(agent) || (id !== 'auto' && !isId(id))) throw unavailable();
    // All Antigravity aliases use the same OS sign-in, including on a PC worker.
    return lease(agent + '-' + (agent === 'antigravity' ? 'auto' : id), write);
  }
  // A saved Antigravity account labels an already verified identity. It has
  // no private home, email address or credentials. Keep the original generation
  // (including the empty generation) so adding an alias never splits a ledger.
  function agyAccounts(data = read()) {
    const saved = data.agyAccounts || [], login = data.auto.antigravity;
    const current = login?.signedIn && login.fingerprint && saved.find(x => x.generation === login.generation);
    const target = saved.find(x => x.id === data.agyTarget);
    return { saved, current, target, blocked: !!data.agyTarget && data.agyTarget !== current?.id };
  }
  function saveAgy(alias, id) {
    return update(data => {
      const { saved, current, blocked } = agyAccounts(data);
      const login = data.auto.antigravity;
      const row = id ? saved.find(x => x.id === id) : current;
      if (id && !row) throw unavailable();
      if (!id && (!login?.signedIn || !login.fingerprint || blocked || row)) throw unavailable();
      if (!validAlias(alias) || saved.some(x => x !== row && x.alias.toLowerCase() === alias.trim().toLowerCase()))
        throw accountError(T('같은 모델에서 아직 쓰지 않는 별칭을 48자 이내로 입력하세요.'));
      if (row) { row.alias = alias.trim(); return row; }
      const added = { id: randomUUID(), alias: alias.trim(), generation: login.generation };
      (data.agyAccounts ||= []).push(added);
      return added;
    });
  }
  function forgetAgy(id) {
    update(data => {
      if (!isId(id) || data.agyTarget === id || !data.agyAccounts?.some(x => x.id === id)) throw unavailable();
      data.agyAccounts = data.agyAccounts.filter(x => x.id !== id);
    });
  }
  function expectAgy(id) {
    update(data => {
      if (id && !data.agyAccounts?.some(x => x.id === id)) throw unavailable();
      if (id) data.agyTarget = id;
      else delete data.agyTarget;
    });
  }
  function matchesAgy(email, generation) {
    const data = read(), row = data.auto.antigravity;
    return !!(email && row?.signedIn && data.salt && (row.generation || '') === (generation || '') &&
      row.fingerprint === fingerprint(data.salt, 'antigravity', 'auto', email));
  }
  function use(agent, id, generation) {
    const release = lock(agent, id, false);
    try {
      if (agent === 'antigravity') {
        const data = read(), row = find(agent, 'auto', data);
        const { current, blocked } = agyAccounts(data);
        if (blocked || row.signedIn === false || (id !== 'auto' && current?.id !== id) ||
            (row.generation || '') !== (generation || '')) throw unavailable();
        return { env: {}, release, verify: !!row.fingerprint };
      }
      const row = find(agent, id);
      if ((row.generation || '') !== (generation || '') || (id !== 'auto' && !row.signedIn)) throw unavailable();
      return { env: env(agent, id), release };
    } catch (e) { release(); throw e; }
  }
  // Only names and IDs are advertised, never paths, addresses or CLI output.
  function advertise() {
    try {
      const data = read(), { current, blocked } = agyAccounts(data);
      const rows = data.profiles.filter(r => r.signedIn);
      if (current && !blocked) rows.push({ ...current, agent: 'antigravity' });
      return rows.map(({ agent, id, alias, generation }) =>
        ({ agent, id, alias, generation: generation || '' }));
    } catch { return []; }
  }
  return { read, add, find, mark, identify, lock, use, env, advertise, dir,
    agyAccounts, saveAgy, forgetAgy, expectAgy, matchesAgy };
}

function workerProfiles(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(r => r?.agent === 'antigravity' ? validAgy(r) : validProfile(r) && (!r.generation || isId(r.generation)))
    .map(({ id, alias, agent, generation }) => ({ id, alias, agent, generation: generation || '' }));
}

module.exports = { agents, createProfiles, workerProfiles, isId, save, unavailable, inUse };
