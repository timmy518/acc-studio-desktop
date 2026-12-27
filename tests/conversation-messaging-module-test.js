'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: tick } = require('node:timers/promises');
const { createConversationMessaging } = require('../src/server/conversation-messaging');
const { createPrompts, byLang, CONTEXT_END } = require('../src/server/prompts');
const { T } = require('../src/server/i18n');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const LOG = path.join(dir, 'test.jsonl');
  const sessions = { settings: {}, created: {}, turnStart: {} };
  const cache = { entries: [] }, jobs = new Map(), queued = [], events = [];
  const a = { root: 'source-abc', members: ['source-abc', 'a-more'], agents: ['claude'], name: 'Source', latest: { claude: 'a-more' } };
  const b = { root: 'target-def', members: ['target-def'], agents: ['codex'], name: 'Target', latest: { codex: 'target-def' } };
  const convs = [a, b];
  const findConversation = id => convs.find(c => c.root === id);
  const rootOf = id => convs.find(c => c.members.includes(id))?.root || id;
  const NAME = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };
  const { fmtTurn } = createPrompts({ NAME });
  let usage = [], seq = 0;
  const api = createConversationMessaging({
    sessions, jobs, cache, LOG, getUsageLog: () => usage, nextJobId: () => 'job' + ++seq,
    defaultCwd: () => dir, enqueue: j => queued.push(j), broadcast: (event, data) => events.push({ event, data }),
    refresh() {}, membersOf: id => new Set([id]), rootOf, findConversation, conversationList: () => convs,
    asAgent: x => x, stripContext: x => x, fmtTurn, byLang, T, NAME, CONTEXT_END,
    claudeInbox: { post() { throw Error('unexpected delivery'); } },
  });
  const job = (c, agent) => {
    const j = { id: 'from-' + c.root, root: c.root, status: 'running', agent, mode: 'safe' };
    jobs.set(j.id, j);
    return j;
  };
  const row = (session_id, summary, role = 'assistant') => ({
    ts: new Date(Date.UTC(2026, 1, 12, 8, cache.entries.length)).toISOString(), session_id, agent: 'claude', role, summary,
  });
  return { ...api, row, job, sessions, cache, a, b, queued, events, LOG, update: rows => { usage = rows; } };
}

test('quoted history distinguishes user input and AI tasks even with identical content', t => {
  const f = fixture(t);
  const text = '[위임] check';
  f.cache.entries.push({ ...f.row(f.a.root, text, 'user'), promptSource: { kind: 'user' } },
    { ...f.row(f.a.root, text, 'user'), promptSource: { kind: 'delegate', agent: 'codex' } });
  const quoted = f.quoteRecent(new Set(f.a.members), 2);
  assert.match(quoted, /사용자 → Claude/);
  assert.match(quoted, /AI 위임 · Codex → Claude/);
  assert.deepEqual(f.turnsOf(f.a, 2).map(r => r.promptSource.kind), ['user','delegate']);
  assert.equal(f.relayTurn, undefined);
});

test('quote limits apply after membership filtering', t => {
  const f = fixture(t);
  for (let i = 0; i < 14; i++) f.cache.entries.push(f.row(f.a.root, 'entry-' + i + '!'), f.row(f.b.root, 'exclude'));
  const members = new Set(f.a.members);
  assert.equal(f.quoteRecent(members, 0), '');
  assert.equal(f.quoteRecent(members, 0.5), '');
  const ten = f.quoteRecent(members, 100);
  assert.equal(ten.match(/entry-/g).length, 10);
  assert.doesNotMatch(ten, /entry-3!|exclude/);
  for (const e of f.cache.entries) e.summary = 'x'.repeat(9000);
  assert.equal(f.quoteRecent(members, 10).length, 8000);
});

test('relays reuse current usage records, ignoring helper calls', t => {
  const f = fixture(t);
  const me = f.job(f.a, 'claude');
  f.update([{ root: f.b.root, agent: 'codex', model: 'first' }]);
  assert.equal(f.lastChoiceFor(f.b.root, 'codex').model, 'first');
  f.update([{ session_id: f.b.root, agent: 'codex', model: 'second', effort: 'persistent' },
    { root: f.b.root, agent: 'codex', model: 'helper', kind: 'helper' }]);
  assert.deepEqual(f.lastChoiceFor(f.b.root, 'codex'), { model: 'second', effort: 'persistent' });
});

test('hidden conversations are visible only to their own model and ambiguous names stay ambiguous', t => {
  const f = fixture(t);
  f.a.hidden = true;
  assert.ok(f.resolveConversation('a-more').error);
  assert.equal(f.resolveConversation('a-more', null, f.a.root).conv, f.a);
  assert.equal(f.resolveConversation('source', f.a.root).own, true);
  f.a.hidden = false;
  f.b.name = f.a.name;
  assert.equal(f.resolveConversation('source').conv, f.a); // ID prefixes take precedence.
  f.a.name = f.b.name = 'Shared name';
  assert.ok(f.resolveConversation('shared name').error);
  assert.equal(f.resolveConversation('target').conv, f.b);
});

test('resuming an external Claude session forks unless explicitly direct', t => {
  const f = fixture(t);
  f.cache.entries.push(f.row('a-more', 'last response'));
  f.sessions.turnStart['a-more'] = '2026-02-12T07:59:00.000Z';
  const j = { agent: 'claude' };
  f.attachToConversation(j, f.a.root, false);
  assert.equal(j.resumeId, 'a-more');
  assert.equal(j.fork, true);
  assert.equal(j.interimFrom, f.sessions.turnStart['a-more']);
  const direct = { agent: 'claude' };
  f.attachToConversation(direct, f.a.root, true);
  assert.equal(direct.fork, undefined);
  const other = { agent: 'codex' };
  f.attachToConversation(other, f.a.root, false);
  assert.equal(other.crossFrom, f.a.root);
});

test('native forks do not mark the parent busy and a queue stays distinct from a running turn', t => {
  const f = fixture(t);
  const j = f.job(f.a, 'claude');
  delete j.root;
  j.resumeId = 'a-more';
  j.kind = 'fork';
  assert.equal(f.convSummary(f.a).busy, false);
  j.kind = 'chat';
  assert.equal(f.convSummary(f.a).busy, true);
  j.status = 'queued';
  assert.equal(f.convSummary(f.a).queued, 1);
  assert.equal(f.convSummary(f.a).busy, false);
});

test('missed questions expire without waking the recipient, even from older callers', async t => {
  const f = fixture(t);
  const sender = f.job(f.a, 'claude'), receiver = f.job(f.b, 'codex');
  const ask = () => f.messenger.post({ kind: 'question', text: 'ask', from: f.msgParty(sender), to: f.msgParty(receiver) });
  ask();
  await tick();
  assert.equal(f.queued.length, 0);
  sender.relayDepth = 1;
  f.sessions.settings.agentLimits = { depth: 1, perTurn: 1 };
  ask();
  await tick();
  assert.equal(f.queued.length, 0);
  assert.equal(f.overTurnLimit(sender), '');
  assert.ok(f.overTurnLimit(sender));
});

test('a note already logged does not get written again if delivery fails', async t => {
  const f = fixture(t);
  const from = f.msgParty(f.job(f.a, 'claude')), to = f.msgParty(f.job(f.b, 'codex'));
  assert.equal(f.noteEntry(f.b, from.label, 'notice').ok, true);
  f.messenger.post({ kind: 'notice', text: 'notice', from, to, meta: { noted: true } });
  await tick();
  const line = JSON.parse(fs.readFileSync(f.LOG, 'utf8'));
  assert.equal(line.session_id, f.b.root);
  assert.match(line.summary, /notice/);
  assert.equal(f.events.filter(e => e.event === 'conv.note').length, 1);
});

test('a newer worker answer never changes the main resume cursor, model choice or speaker', t => {
  const f = fixture(t);
  f.a.members.push('worker', 'other');
  f.sessions.branchSessions = { worker: 'lead-job' };
  f.cache.entries.push(f.row('a-more', 'main'));
  f.cache.entries.push({ ...f.row('other', 'note between'), agent: 'codex' });
  f.cache.entries.push(f.row('worker', 'subtask'));
  f.update([
    { session_id: 'a-more', agent: 'claude', model: 'sonnet', effort: 'medium' },
    { session_id: 'worker', agent: 'claude', model: 'opus', effort: 'high' },
  ]);
  const j = { agent: 'claude' };
  f.attachToConversation(j, f.a.root, true);
  assert.equal(j.resumeId, 'a-more');
  assert.equal(j.interim, f.cache.entries[0].ts);
  assert.equal(f.lastAgentOf(f.a.root, f.a), 'codex');
  assert.deepEqual(f.lastChoiceFor(f.a.root, 'claude'), { model: 'sonnet', effort: 'medium' });
});

test('a carried instruction is acknowledged like a send, without waiting behind an unanswered question', async t => {
  const f = fixture(t);
  const sender = f.job(f.a, 'claude'), receiver = f.job(f.b, 'codex');
  const text = '공개설정 유지하라고 지휘모델한테 전해';
  Object.assign(sender, { promptSource: { kind: 'user' }, userText: text });
  const delivered = [];
  receiver.child = { steer: async text => { delivered.push(text); return { ok: true, via: 'steer' }; } };
  const pair = { from: f.msgParty(sender), to: f.msgParty(receiver), meta: { exactJob: true } };
  const q = f.messenger.post({ ...pair, kind: 'question', text: 'ETA?' });
  assert.throws(() => f.messenger.post({ ...pair, kind: 'instruction', text: '바꿔' }));
  const ins = f.messenger.post({ ...pair, kind: 'instruction', text });
  const guidance = f.messenger.post({ ...pair, kind: 'question', text: 'Keep the scope.', meta: { exactJob:true, guidance:true } });
  await f.messenger.pump(receiver.id);
  assert.equal(delivered.length, 3);
  assert.match(delivered[1], /사용자 지시|User instruction/);
  assert.ok(delivered[1].includes(text));
  assert.doesNotMatch(delivered[1], /^\[(?:알림|Note|질문|Question)/);
  assert.match(delivered[2], /지휘 모델의 추가 지시|Lead guidance/);
  const waiting = f.messenger.wait(ins.id, 2000, sender.id);
  assert.ok(f.messenger.reply(receiver, ins.id, '확인했습니다').ok);
  assert.deepEqual(await waiting, { state: 'answered', answer: '확인했습니다' });
  assert.equal(q.state, 'delivered');
  assert.equal(guidance.state, 'delivered');
  const rows = fs.readFileSync(f.LOG, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const ack = rows.pop();
  assert.equal(ack.inboxJob, sender.id);
  assert.equal(ack.agent, sender.agent);
  assert.equal(ack.summary, '확인했습니다');
  assert.deepEqual(ack.promptSource, { kind:'peer', agent:'codex', channel:'answer', number:ins.id });
  assert.deepEqual(rows.map(e => e.promptSource.channel), ['question', 'instruction', 'guidance']);
  assert.deepEqual(rows.map(e => e.summary), ['ETA?', text, 'Keep the scope.']);
  assert.ok(rows.every(e => e.role === 'user' && e.promptSource.kind === 'peer' &&
    e.promptSource.agent === 'claude' && e.agent === 'codex' && e.inboxJob === receiver.id));
  assert.equal(f.events.filter(e => e.event === 'conv.message').length, 4);
  assert.ok(!f.events.some(e => e.event === 'conv.note'));
  assert.equal(f.queued.length, 0);
});
