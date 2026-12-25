'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createProfiles } = require('../src/server/cli-profiles');
const { createAccounts } = require('../src/server/ai-accounts');
const { createSubscriptionLimits } = require('../src/server/subscription-limits');
const { createUsage } = require('../src/server/usage');

function setup(t) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'acc-account-'));
  t.after(() => temp.remove());
  const dir = temp.path, profiles = createProfiles(path.join(dir, 'pc'));
  const state = path.join(dir, 'server'), sessions = {};
  const jobs = new Map();
  const auth = { run: async () => ({ signedIn: true, email: 'local-only', plan: 'Test' }) };
  const opts = { profiles, STATE_DIR: state, LOG: path.join(state, 'chat'), jobs, sessions, auth,
    jobRoot: j => j.root || '', rootOf: id => id, membersOf: root => new Set([root]), saveSessions() {},
    refresh() {}, limits: {}, noteLimits() {}, limitView: l => l, holdWork: () => () => {} };
  const accounts = createAccounts(opts);
  const id = profiles.add('codex', 'personal').id;
  profiles.mark('codex', id, true);
  return { dir, profiles, state, opts, accounts, id };
}

test('the catalogue owns paths, holds no credentials and protects running PC jobs from another process', t => {
  const { profiles, id } = setup(t);
  const other = createProfiles(profiles.dir);
  const before = process.env.CODEX_HOME;
  assert.throws(() => profiles.env('claude', id));
  assert.throws(() => profiles.env('codex', '../../elsewhere'));
  assert.throws(() => profiles.add('antigravity', 'shared'));
  assert.throws(() => profiles.add('codex', 'PERSONAL'));
  assert.throws(() => profiles.add('claude', 'bad\ninput'));
  const a = profiles.use('codex', id), b = other.use('codex', id);
  assert.equal(a.env.CODEX_HOME, path.join(profiles.dir, id));
  assert.equal(process.env.CODEX_HOME, before);
  assert.throws(() => other.lock('codex', id, true));
  b.release(); a.release();
  const release = other.lock('codex', id, true);
  assert.throws(() => profiles.use('codex', id));
  release();
  profiles.mark('codex', id, false, true);
  assert.throws(() => profiles.use('codex', id));
  assert.equal(other.find('codex', id).signedIn, false);
});

test('login holds its lease until the provider identity is confirmed', async t => {
  const { profiles, accounts, id, opts } = setup(t);
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  opts.auth.run = async (agent, id, action) => {
    if (action === 'status') { started.resolve(); return pending.promise; }
    return { ok: true };
  };
  accounts.change('codex', id, 'login');
  await started.promise;
  const other = createProfiles(profiles.dir);
  assert.throws(() => other.use('codex', id, other.find('codex', id).generation));
  pending.resolve({ signedIn: true, email: 'account-one' });
  await accounts.state({ agent: 'codex', id }).done;
  other.use('codex', id, other.find('codex', id).generation).release();
});

test('local-only identity checks separate shared logins, including a return to the first identity', t => {
  const { profiles } = setup(t);
  const see = who => profiles.identify('antigravity', 'auto', who).generation;
  const original = see('first-person');
  const other = see('somebody-else');
  assert.notEqual(original, other);
  profiles.mark('antigravity', 'auto', true, true);
  assert.equal(see('first-person'), original);
  assert.ok(!JSON.stringify(profiles.read()).includes('first-person'));
});

test('Antigravity names stay on the PC, use one lock and follow the verified OS login', async t => {
  const { profiles, opts, accounts } = setup(t);
  const agent = 'antigravity', id = 'auto';
  let person = 'first';
  opts.auth.run = async () => ({ signedIn: true, email: person });
  assert.throws(() => profiles.saveAgy('unknown'));
  await accounts.inspect(agent, id);
  const one = profiles.saveAgy('Work');
  assert.throws(() => profiles.saveAgy('Duplicate login'));
  const active = () => accounts.view('', true, {}).accounts.find(r => r.agent === agent).shared.active;
  assert.equal(active(), one.id);
  const lease = profiles.use(agent, one.id, one.generation);
  assert.throws(() => createProfiles(profiles.dir).lock(agent, id, true));
  lease.release();
  const job = { agent, root: 'x', resumeId: 'x' };
  accounts.start(job);
  assert.equal(job.resumeId, 'x');
  await job.verifyAccount();
  person = 'second';
  await assert.rejects(job.verifyAccount());
  job.releaseAccount();
  await accounts.inspect(agent, id);
  assert.equal(active(), '');
  assert.throws(() => profiles.use(agent, one.id, one.generation));
  assert.throws(() => profiles.saveAgy(' work '));
  const two = profiles.saveAgy('Home');
  assert.notEqual(two.generation, one.generation);
  assert.equal(active(), two.id);
  const remote = accounts.view('', false, {}).accounts.find(x => x.agent === agent);
  assert.ok(!('email' in remote) && !('shared' in remote));
  profiles.expectAgy(one.id);
  assert.throws(() => accounts.start({ agent }));
  assert.throws(() => profiles.forgetAgy(one.id));
  assert.equal(accounts.view('', true, {}).accounts.find(r => r.agent === agent).shared.blocked, true);
  assert.ok(createProfiles(profiles.dir).agyAccounts().blocked);
  person = 'FIRST';
  await accounts.inspect(agent, id);
  assert.equal(active(), one.id);
  assert.equal(profiles.agyAccounts().target, undefined);
  const raw = JSON.stringify(profiles.read());
  assert.ok(!raw.includes('first') && !raw.includes('second'));
  profiles.forgetAgy(one.id);
  assert.equal(active(), '');
  assert.ok(profiles.matchesAgy(person, ''));
});

test('external terminal resume stays on the session owner after swapping the default login', t => {
  const { profiles, accounts, id, opts } = setup(t);
  assert.equal(accounts.externalEnv('codex', 'before', 'terminal'), null);
  profiles.identify('codex', 'auto', 'initial');
  profiles.identify('codex', 'auto', 'different');
  assert.throws(() => accounts.externalEnv('codex', 'before', 'terminal'));
  profiles.identify('codex', 'auto', 'initial');
  assert.equal(accounts.externalEnv('codex', 'before', 'terminal'), null);
  opts.sessions.cliOwners = { private: id };
  assert.equal(path.basename(accounts.externalEnv('codex', 'private', 'terminal').CODEX_HOME), id);
  assert.throws(() => accounts.externalEnv('codex', 'private', 'app'));
  profiles.mark('codex', id, false, true);
  assert.throws(() => accounts.externalEnv('codex', 'private', 'terminal'));
});

test('a missing binding or a logged-out profile cannot fall back to another login', t => {
  const { profiles, accounts, opts, id } = setup(t);
  accounts.select('codex', 'chat', id);
  const job = { agent: 'codex', root: 'chat', resumeId: 'default-thread' };
  accounts.pin(job);
  assert.equal(job.resumeId, null);
  assert.equal(job.crossFrom, 'chat');
  profiles.mark('codex', id, false, true);
  assert.throws(() => accounts.start(job));
  assert.throws(() => accounts.start({ agent: 'codex', root: 'chat' }));
  const service = createAccounts({ ...opts, profiles: createProfiles(path.join(opts.STATE_DIR, 'empty')) });
  assert.throws(() => service.start({ agent: 'codex', root: 'chat' }));
  service.drop('chat');
  assert.equal(service.limitFor('codex', 'chat'), 'auto');
});

test('a remote window can select a profile for this chat but cannot inspect login details, manage logins or alter global defaults', async t => {
  const { accounts, id } = setup(t);
  await accounts.inspect('codex', id);
  const invoke = async body => accounts.handle({ method: 'POST', headers: { 'x-agent-chat': '1' } }, null, {
    readBody: () => JSON.stringify(body), json: (_, status, value) => ({ status, value }),
    findConversation: () => ({}), usage: () => ({}), isLoopback: () => false,
  });
  assert.equal((await invoke({ op: 'logout', agent: 'codex', id, confirm: true })).status, 403);
  assert.equal((await invoke({ op: 'status' })).status, 403);
  const b = { op: 'select', agent: 'codex', id, confirm: true };
  assert.equal((await invoke(b)).status, 409);
  const result = await invoke({ ...b, root: 'chat' });
  assert.equal(result.status, 200);
  assert.equal(result.value.choices.find(x => x.agent === 'codex').override, id);
  assert.ok(!JSON.stringify(result).includes('local-only'));
  assert.ok(!JSON.stringify(result).includes('fingerprint'));
  assert.equal((await invoke({ ...b, root: 'chat', agent: 'antigravity', id: 'auto' })).status, 409);
  for (const op of ['remember', 'change', 'forget', 'accept', 'login', 'logout']) {
    assert.equal((await invoke({ op, agent: 'antigravity', id: 'auto', confirm: true })).status, 403);
  }
});

test('delegation checks the target chat’s own quota and never merges windows between profiles', t => {
  const { state, accounts, id } = setup(t);
  accounts.select('codex', 'work', id);
  const { noteLimits, availability, modelsSummary } = createSubscriptionLimits({
    STATE_DIR: state, LIMITS_FILE: path.join(state, 'limits.json'), AGENTS: ['codex'], running: {},
    getSettings: () => ({}), agentLimitsOf: () => ({ reserve5h: 5, reserveWeek: 0 }),
    hasAgentAvailable: () => true, accountOf: accounts.limitFor, broadcast() {},
  });
  noteLimits('codex', { windows: { five_hour: { pct: 99 }, seven_day: { pct: 30 } } });
  noteLimits('codex', { windows: { five_hour: { pct: 40 } } }, true, id);
  assert.equal(availability('codex', '', 'work').available, true);
  assert.equal(availability('codex', '', 'other').available, false);
  assert.deepEqual(modelsSummary('work')[0].left, { five_hour: '60%' });
});

test('the account ledger excludes legacy rows, prices Claude deltas and counts Codex cache writes just once', () => {
  const base = { agent: 'codex', model: 'gpt-6.3-astra', input: 100, cached: 50, cache_write: 30, output: 10 };
  const cli = { agent: 'claude', session_id: 'sid', model: 'unknown', input: 100, output: 3, account: 'A' };
  const getUsageLog = () => [base, { ...base, account: 'B' }, { ...cli, cost: 2 }, { ...cli, cost: 3 }];
  const { accountUsage } = createUsage({ claudeModelName: name => name, getClaudeIds: () => ({}), getUsageLog, getChildUsage: () => [{ ...base, account: 'B' }] });
  const result = accountUsage();
  assert.deepEqual(Object.keys(result).sort(), ['claude:A', 'codex:B']);
  assert.equal(result['claude:A'].cost, 3);
  assert.equal(result['codex:B'].tokens, 320);
});
