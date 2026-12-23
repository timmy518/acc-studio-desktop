'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { randomBytes, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { stage, verify, cold, hashes } = require('../deploy/central-data');
const { prepare } = require('../deploy/central-prepare');
const { addresses, serverChoice } = require('../src/cluster/server-choice');

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-source-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = name => { const p = path.join(root, name); fs.mkdirSync(p, { recursive: true }); return p; };
  const file = (name, value) => {
    const p = path.join(root, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, value);
    return p;
  };
  const handoff = dir('legacy/handoff'), cwd = dir('legacy/source');
  const db = path.join(root, 'legacy/store.sqlite');
  const database = new DatabaseSync(db);
  database.exec('CREATE TABLE spaces (folder TEXT PRIMARY KEY, project TEXT NOT NULL, head TEXT)');
  database.prepare('INSERT INTO spaces VALUES (?,?,NULL)').run(cwd, 'fixture');
  database.close();
  const masterKey = file('legacy/master.key', randomBytes(32).toString('base64'));
  const id = randomUUID();
  file('legacy/handoff/handoff.jsonl', JSON.stringify({ ts: new Date().toISOString(), agent: 'codex', role: 'user',
    session_id: id, cwd, summary: 'original text' }) + '\n');
  file('legacy/handoff/state/usage.jsonl', JSON.stringify({ ts: '2001-01-01T00:00:00.000Z', input: 123, cwd }) + '\n');
  file('legacy/handoff/state/webchat-sessions.json', JSON.stringify({ byFolder: { ['codex|' + cwd]: { id, cwd } } }));
  file('legacy/handoff/uploads/sample.txt', 'preserve me');
  file('legacy/handoff/state/webchat-logins.json', 'no old cookies');
  file('legacy/source/work-context.json', JSON.stringify({ project_id: 'fixture' }));
  file('legacy/source/src/a.txt', 'code');
  file('legacy/source/src/empty.bin', '');
  file('legacy/source/src/.env', 'fixture');
  file('legacy/source/src/credentials.json', 'fixture');
  file('legacy/source/src/old/skip.txt', 'big');
  file('legacy/source/unselected.bin', 'not moved');
  const options = { handoff, db, masterKey, out: path.join(root, 'trial'), native: true,
    projects: { [cwd]: { mode: 'copy', include: ['src'], exclude: ['src/old'] } } };
  return { root, file, dir, options, id };
}

test('fresh installation never replaces existing files or regenerates the key', t => {
  const { root } = setup(t);
  const target = path.join(root, 'fresh');
  assert.equal(prepare(target).standby, true);
  const secret = path.join(target, 'keys/master.key');
  const first = fs.readFileSync(secret, 'utf8');
  assert.throws(() => prepare(target));
  assert.equal(fs.readFileSync(secret, 'utf8'), first);
});

test('staging copies selected files, historical usage and the session mapping without touching its source', async t => {
  const { root, options, id } = setup(t);
  const before = await hashes(path.join(root, 'legacy'));
  const report = await stage({ ...options, preview: true });
  assert.equal(report.modes.copy, 1);
  const r = await verify(options.out);
  assert.equal(r.preview, true);
  assert.equal(r.changed, false);
  assert.equal(r.verified, report.files);
  assert.equal(report.counts.sessionIds, 1);
  assert.equal(report.counts.uploads, 1);
  const state = path.join(options.out, 'data/handoff/state');
  const get = name => JSON.parse(fs.readFileSync(path.join(state, name), 'utf8'));
  assert.equal(get('central-source.json').ready, false);
  assert.equal(get('usage.jsonl').input, 123);
  assert.ok(!fs.existsSync(path.join(state, 'webchat-logins.json')));
  const db = new DatabaseSync(path.join(state, 'work-versions.sqlite'), { readOnly: true });
  try {
    const cwd = db.prepare('SELECT folder FROM spaces').get().folder;
    assert.equal(get('usage.jsonl').cwd, cwd);
    assert.equal(Object.values(get('webchat-sessions.json').byFolder)[0].cwd, cwd);
    assert.equal(db.prepare('SELECT native FROM central_sessions').get().native, id);
    assert.deepEqual(Object.keys(await hashes(path.join(options.out, 'data/projects', path.basename(cwd)))).sort(),
      ['src/a.txt', 'src/empty.bin', 'work-context.json']);
  } finally { db.close(); }
  await assert.rejects(stage(options));
  await assert.rejects(stage({ ...options, out: path.join(options.handoff, 'nested') }));
  assert.deepEqual(await hashes(path.join(root, 'legacy')), before);
});

test('stage binds named choices, session owners, quotas and usage to the source PC without importing login files', async t => {
  const { root, file, options, id } = setup(t);
  const profile = randomUUID(), generation = randomUUID(), worker = 'source-pc';
  const owner = profile + '/' + generation, target = worker + ':' + profile;
  const state = path.join(options.handoff, 'state');
  const put = (name, obj) => fs.writeFileSync(path.join(state, name), JSON.stringify(obj) + '\n');
  const key = (root, agent) => JSON.stringify([root, agent]);
  const choices = { [key('', 'claude')]: profile, [key(id, 'codex')]: profile, [key(id, 'claude')]: 'auto' };
  put('ai-accounts.json', choices);
  put('webchat-sessions.json', { cliOwners: { [id]: owner, original: 'auto/' + generation } });
  put('usage-limits.json', { ['codex:' + profile]: { plan: 'mock' }, claude: null });
  put('usage.jsonl', { agent: 'codex', account: owner, input: 123 });
  put('usage-codex-children.jsonl', { thread: 'child', account: profile, input: 42 });
  file('legacy/handoff/state/profiles.json', 'private');
  const before = await hashes(path.join(root, 'legacy'));
  const report = await stage({ ...options, worker, preview: true });
  assert.equal(report.counts.accountChoices, 3);
  assert.equal((await verify(options.out)).changed, false);
  const dest = path.join(options.out, 'data/handoff/state');
  const get = name => JSON.parse(fs.readFileSync(path.join(dest, name), 'utf8'));
  assert.deepEqual(get('ai-accounts.json'), {
    [key('', 'claude')]: target, [key(id, 'codex')]: target, [key(id, 'claude')]: 'auto',
  });
  assert.deepEqual(get('usage-limits.json'), { ['codex:' + target]: { plan: 'mock' }, claude: null });
  assert.deepEqual(get('usage.jsonl'), { agent: 'codex', account: target + '/' + generation, input: 123 });
  assert.deepEqual(get('usage-codex-children.jsonl'), { thread: 'child', account: target, input: 42 });
  assert.equal(fs.existsSync(path.join(dest, 'profiles.json')), false);
  const sessions = get('webchat-sessions.json');
  assert.deepEqual(sessions.cliOwners, { [id]: target + '/' + generation, original: 'auto/' + generation });
  const advertised = { agent: 'codex', id: profile, generation, alias: 'Work' };
  const pc = workerId => ({ workerId, agents: ['codex'], profiles: [advertised] });
  const workers = [pc('wrong-pc')];
  const accounts = require('../src/server/ai-accounts').createAccounts({
    central: true, STATE_DIR: dest, sessions, jobRoot: () => id, membersOf: () => [id],
    cluster: { onlineWorkers: () => workers }, auth: {}, profiles: {},
  });
  const resume = () => ({ agent: 'codex', resumeId: id });
  assert.throws(() => accounts.start(resume()));
  workers.push(pc(worker));
  const match = resume();
  accounts.start(match);
  assert.equal(match.account.worker, worker);
  assert.equal(match.resumeId, id);
  advertised.generation = randomUUID();
  const switched = resume();
  accounts.start(switched);
  assert.equal(switched.resumeId, null);
  assert.deepEqual(await hashes(path.join(root, 'legacy')), before);
});

test('invalid choices stop staging instead of silently falling back to an automatic login', async t => {
  const { options, file } = setup(t);
  file('legacy/handoff/state/ai-accounts.json', JSON.stringify({ [JSON.stringify(['', 'claude'])]: 'path/to/private' }));
  await assert.rejects(stage(options), /Invalid AI account selection/);
  assert.equal(fs.existsSync(path.join(options.out, 'manifest.json')), false);
});

test('rollback snapshots keep post-cutover changes, refuse a live writer and validate all files and the original key', async t => {
  const { root, file, options } = setup(t);
  const r = await stage(options);
  const saved = path.join(root, 'saved'), restored = path.join(root, 'restored');
  const gate = active => file('trial/data/handoff/state/central-active.json', JSON.stringify({ id: r.serverId, active }));
  gate(true);
  await assert.rejects(cold({ from: options.out, out: saved }), /standby/);
  file('trial/data/projects/new/result.txt', 'created on NAS');
  file('trial/data/handoff/state/webchat-logins.json', 'no copied tokens');
  file('trial/network-state/tailscaled.state', 'fixture');
  gate(false);
  const point = await cold({ from: options.out, out: saved });
  assert.equal(point.serverId, r.serverId);
  await cold({ from: saved, out: restored, restore: true });
  assert.equal(fs.readFileSync(path.join(restored, 'data/projects/new/result.txt'), 'utf8'), 'created on NAS');
  assert.ok(!fs.existsSync(path.join(restored, 'data/handoff/state/webchat-logins.json')));
  assert.deepEqual(fs.readdirSync(path.join(restored, 'network-state')), []);
  await assert.rejects(cold({ from: saved, out: restored, restore: true }));
  file('saved/data/projects/new/result.txt', 'tampered');
  await assert.rejects(verify(saved), /verification/);
  file('restored/keys/master.key', randomBytes(32).toString('base64'));
  await assert.rejects(verify(restored), /key verification/);
});

test('the worker never sends credentials during selection, skips a standby/foreign server and rotates after an outage', async t => {
  const id = randomUUID(), rows = [];
  async function listen(identity) {
    const server = http.createServer((req, res) => {
      rows.push([req.url, req.headers.cookie, req.headers['x-cluster-token']]);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id, protocol: 1, role: 'nas-coordinator', standby: false, ...identity }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    return 'http://127.0.0.1:' + server.address().port;
  }
  const a = await listen({}), b = await listen({}), c = await listen({ standby: true }), d = await listen({ id: randomUUID() });
  const select = serverChoice([c, d, a, b], id);
  assert.equal(await select.get(), a);
  select.failed(a);
  assert.equal(await select.get(), b);
  assert.ok(rows.every(([url, cookie, key]) => url === '/api/central/identity' && !cookie && !key));
  assert.throws(() => addresses(['http://studio.example.org'], id));
  assert.throws(() => addresses(['https://studio.example.org/?token=fixture'], id));
});


test('each new PC has an isolated vault, worker id and fixed NAS identity through route changes', t => {
  const { root, file } = setup(t);
  const { enroll } = require('../deploy/central-control');
  const { loadOrSaveConfig } = require('../bin/worker');
  const id = randomUUID(), token = randomBytes(32).toString('hex');
  const env = ['AGENTCHAT_MASTER_KEY_FILE', 'AGENTCHAT_VAULT_FILE', 'CLUSTER_TOKEN', 'CLUSTER_COORDINATOR']
    .map(k => [k, process.env[k]]);
  t.after(() => { for (const [k, value] of env) { if (value != null) process.env[k] = value; else delete process.env[k]; } });
  const untouched = file('foreign/secrets.enc.json', 'do not overwrite');
  process.env.AGENTCHAT_VAULT_FILE = untouched;
  process.env.AGENTCHAT_MASTER_KEY_FILE = file('foreign/master.key', randomBytes(32).toString('base64'));
  process.env.CLUSTER_TOKEN = randomUUID();
  process.env.CLUSTER_COORDINATOR = 'https://foreign.example.org';
  const a = enroll(id, token, root), b = enroll(id, token, root);
  assert.notEqual(a.workerId, b.workerId);
  assert.notEqual(fs.readFileSync(path.join(a.folder, 'agentchat-secrets/master.key'), 'utf8'),
    fs.readFileSync(path.join(b.folder, 'agentchat-secrets/master.key'), 'utf8'));
  const startup = ['--home', a.folder];
  const cfg = loadOrSaveConfig([...startup, '--coordinator', 'https://nas.example.org', '--cache-gib', '0']);
  assert.ok(cfg.token === token);
  const moved = loadOrSaveConfig([...startup, '--coordinator', 'https://another.example.org']);
  assert.ok(moved.token === token && moved.cacheBytes === 0);
  assert.equal(loadOrSaveConfig(startup).coordinator, 'https://another.example.org');
  assert.throws(() => loadOrSaveConfig([...startup, '--server-id', randomUUID()]));
  assert.throws(() => loadOrSaveConfig([...startup, '--worker-id', b.workerId]));
  assert.equal(fs.readFileSync(untouched, 'utf8'), 'do not overwrite');
  for (const name of ['config.json', 'state/secrets.enc.json'])
    assert.ok(!fs.readFileSync(path.join(a.folder, name), 'utf8').includes(token));
});


test('estimate separates NAS originals from the selected checkout and still respects private and excluded paths', async t => {
  const { options } = setup(t);
  const { measure } = require('../deploy/central-data');
  const partial = await measure(options.projects);
  Object.values(options.projects)[0].archiveAll = true;
  const full = await measure(options.projects);
  assert.equal(full.nasBytes, partial.nasBytes + Buffer.byteLength('not moved'));
  assert.equal(full.workingBytes, 4);
  assert.equal(full.files, 4);
  await stage(options);
  const original = JSON.parse(fs.readFileSync(path.join(options.out, 'paths.json'), 'utf8'))[0];
  assert.equal(original.workingBytes, 4);
  assert.equal(original.nasBytes, full.nasBytes);
  const copied = await hashes(path.join(options.out, 'data/projects', original.folder));
  assert.deepEqual(Object.keys(copied).sort(), ['src/a.txt', 'src/empty.bin', 'unselected.bin', 'work-context.json']);
});

test('staging preserves managed Git history and empty projects without executable hooks or remote settings', async t => {
  const { root, dir, file, options } = setup(t);
  const name = 'a'.repeat(64) + '.git';
  const source = dir('legacy/project-git/' + name);
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = (cwd, args, input) => require('node:child_process').execFileSync('git',
    ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', ...args],
    { env, cwd, input, stdio: 'pipe', encoding: 'utf8', windowsHide: true }).trim();
  git(source, ['init', '--bare', '--initial-branch=main']);
  const tree = git(source, ['mktree'], '');
  const commit = git(source, ['commit-tree', tree, '-m', 'test']);
  git(source, ['update-ref', 'refs/heads/main', commit]);
  git(source, ['pack-refs', '--all']);
  git(source, ['config', 'remote.upstream.url', 'https://example.org/unused']);
  file('legacy/project-git/' + name + '/hooks/post-update', 'fixture');
  const report = await stage({ ...options, projects: {} });
  assert.equal(report.counts.managedGit, 1);
  const out = path.join(root, 'snapshot');
  await cold({ from: options.out, out });
  const restored = path.join(out, 'data/handoff/state/project-git', name);
  assert.equal(git(restored, ['rev-parse', 'HEAD']), commit);
  assert.equal(git(restored, ['remote']), '');
  assert.equal(fs.existsSync(path.join(restored, 'hooks/post-update')), false);
  const projects = path.join(out, 'data/projects');
  const empty = path.join(projects, fs.readdirSync(projects)[0]);
  assert.deepEqual(fs.readdirSync(empty), []);
  fs.rmdirSync(empty);
  await assert.rejects(verify(out), /Directory verification/);
});

test('staging opens each encrypted journal object before allowing a cutover', async t => {
  const { root, options } = setup(t);
  const old = process.env.AGENTCHAT_MASTER_KEY_FILE;
  const db = new DatabaseSync(options.db);
  try {
    process.env.AGENTCHAT_MASTER_KEY_FILE = options.masterKey;
    const j = new (require('../src/versions/file-journal').FileJournal)({ db, state: path.dirname(options.db) });
    const body = Buffer.from('restorable journal');
    j.save(body, require('../src/cluster/workspace-files').digest(body));
  } finally {
    db.close();
    if (old == null) delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    else process.env.AGENTCHAT_MASTER_KEY_FILE = old;
  }
  const result = await stage(options);
  assert.equal(result.counts.verifiedJournal, 1);
  assert.equal((await verify(options.out)).verifiedJournal, 1);
  const damaged = new DatabaseSync(options.db);
  try { damaged.exec('UPDATE journal_blocks SET body=zeroblob(length(body))'); } finally { damaged.close(); }
  const out = path.join(root, 'bad');
  await assert.rejects(stage({ ...options, out }));
  assert.equal(fs.existsSync(path.join(out, 'manifest.json')), false);
});

test('measuring imported projects counts files with or without a project manifest', async t => {
  const { options, root, file } = setup(t);
  const folder = path.join(root, 'plain');
  file('plain/example.txt', 'abc');
  const measured = await require('../deploy/central-data').measure({ ...options.projects, [folder]: { mode: 'copy' } });
  assert.equal(measured.projects[1].files, 1);
  assert.equal(measured.projects[1].nasBytes, 3);
  assert.equal(measured.files, 4);
});
