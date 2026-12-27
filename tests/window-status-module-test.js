'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createWindowEvents, createWindowStatus } = require('../src/server/window-status');

function fixture() {
  const jobs = new Map(), changes = [], calls = [], models = { codex: ['base'] };
  const versions = { event: (...args) => changes.push(args) };
  const windowEvents = createWindowEvents({ versions, jobs });
  const AGENTS = ['claude', 'codex', 'antigravity'];
  const running = Object.fromEntries(AGENTS.map(a => [a, new Set()]));
  const queues = Object.fromEntries(AGENTS.map(a => [a, []]));
  const sessions = { settings: {}, byFolder: { demo: 'session' }, summaries: {}, autoNamed: {} };
  const pending = [{ id: 'pending', jobId: 'c' }];
  const cache = { entries: [], cur: { size: 10 }, archives: new Map([['a', true]]) };
  const deps = {
    json: (res, code, data) => { res.code = code; res.data = data; },
    windowEvents, AGENTS, LOG: 'fixture', LAN: false, PORT: 3456,
    sessions, norm: s => s.toLowerCase(), defaultCwd: () => 'default',
    instructionsFor: (cwd, agent) => agent + '@' + cwd, cache, refresh: () => calls.push('refresh'),
    running, queues, jobRoot: j => j.root, queuedView: (j, pos) => ({ jobId: j.id, pos }),
    pendingApprovals: () => pending.slice(), busyReason: () => jobs.size ? 'running' : '',
    bins: { codex: 'cli' }, refreshCodexModels: async () => { await Promise.resolve(); calls.push('models'); },
    modelChoices: () => { calls.push('choices'); return { ...models }; },
    claudeCliState: () => ({ available: true }), hasAgentAvailable: a => a === 'antigravity',
    access: { info: req => ({ tunnel: req.tunnel }) }, terminals: { info: req => ({ type: req.local }) },
    browserPane: { meta: req => ({ address: req.local }) }, reviewDefault: () => 'codex', turnTimeoutMs: () => 90000,
  };
  const { match } = createWindowStatus(deps);
  async function request(name, opts = {}) {
    const url = new URL('/api/' + name, 'http://test');
    const req = Object.assign(new EventEmitter(), { method: 'GET', local: true }, opts);
    const res = {
      writes: [], writeHead(code, headers) { this.code = code; this.headers = headers; },
      write(line) { this.writes.push(line); },
    };
    const handler = match(req, url);
    if (!handler) return null;
    await handler(req, res, url);
    return { req, res };
  }
  function active(agent, id, extra = {}) {
    const j = { agent, id, status: 'running', root: 'root', ...extra };
    running[agent].add(j);
    jobs.set(id, j);
    return j;
  }
  return { windowEvents, jobs, active, queues, pending, models, calls, changes, sessions, cache, request };
}

function frames(res) {
  return res.writes.filter(s => s.startsWith('event: ')).map(s => {
    const [type, data, blank, end] = s.split('\n');
    assert.equal(blank, '');
    assert.equal(end, '');
    return { type: type.slice(7), data: JSON.parse(data.slice(6)) };
  });
}

test('SSE replay follows model order, then the active ID snapshot and pending approvals', async () => {
  const f = fixture();
  f.active('codex', 'c');
  f.active('claude', 'a');
  f.queues.claude.push({ id: 'q1' }, { id: 'q2' });
  const { res } = await f.request('events');
  assert.equal(res.headers['X-Accel-Buffering'], 'no');
  assert.equal(res.writes[0], ': connected\n\n');
  const events = frames(res);
  assert.deepEqual(events.map(e => e.type), ['job.start', 'job.queued', 'job.queued', 'job.start', 'jobs.snapshot', 'approval.ask']);
  assert.deepEqual(events[1].data, { jobId: 'q1', pos: 1 });
  assert.deepEqual(events[2].data, { jobId: 'q2', pos: 2 });
  assert.deepEqual(events[4].data.active, ['a', 'q1', 'q2', 'c']);
  assert.deepEqual(events[5].data, f.pending[0]);
  assert.equal(f.changes.length, 0);
});

test('window reconnection replays the two actual senders without deriving them from the same text', async () => {
  const f = fixture();
  const user = {kind:'user'}, assigned = {kind:'delegate', agent:'claude', number:3};
  f.active('claude', 'lead', {text:'[위임] request', promptSource:user});
  f.active('codex', 'child', {text:'[위임] request', promptSource:assigned});
  const {res} = await f.request('events');
  const senders = Object.fromEntries(frames(res).filter(e=>e.type==='job.start').map(e=>[e.data.jobId,e.data.promptSource]));
  assert.deepEqual(senders, {lead:user, child:assigned});
});

test('replay carries only the unsaved tail when steps already hold the answer', async () => {
  const f = fixture();
  f.active('codex', 'c', { text_out: 'saved tail', sayBuf: 'tail', steps: [{ kind: 'say', text: 'saved' }], effort: 'persistent' });
  f.active('antigravity', 'g', { text_out: 'all words', steps: [] });
  const events = frames((await f.request('events')).res);
  assert.equal(events[0].data.replay, true);
  assert.equal(events[0].data.effort, 'persistent');
  assert.equal(events[0].data.textSoFar, 'tail');
  assert.equal(events[1].data.textSoFar, 'all words');
});

test('disconnects and failed writes remove only that browser', async () => {
  const f = fixture();
  const a = await f.request('events'), b = await f.request('events'), c = await f.request('events');
  const n = a.res.writes.length;
  a.req.emit('close');
  let failed = 0;
  b.res.write = () => { failed++; throw Error('gone'); };
  f.windowEvents.ping();
  f.windowEvents.broadcast('job.text', { jobId: 'j', text: 'line\nline' });
  assert.equal(a.res.writes.length, n);
  assert.equal(failed, 1);
  assert.equal(c.res.writes[n], ': ping\n\n');
  assert.equal(frames(c.res).at(-1).data.text, 'line\nline');
});

test('recorded approvals include only the summary and session announcements add the known root', async () => {
  const f = fixture();
  const { res } = await f.request('events');
  f.active('codex', 'c', { version: 'v', root: 'batch' });
  const data = { jobId: 'c', id: 'a', tool: 'read', summary: 'display', extra: 'card' };
  f.windowEvents.broadcast('approval.ask', data);
  f.windowEvents.broadcast('job.step', { jobId: 'c', step: { kind: 'say' } });
  f.windowEvents.broadcast('job.step', { jobId: 'c', step: { kind: 'tool' } });
  f.windowEvents.broadcast('job.session', { jobId: 'c', sessionId: 'session' });
  assert.deepEqual(f.changes.map(c => c[1]), ['approval.ask', 'job.step', 'job.session']);
  assert.deepEqual(f.changes[0][2], { id: 'a', tool: 'read', summary: 'display' });
  assert.equal(f.changes[2][2].root, undefined);
  assert.equal(frames(res).at(-1).data.root, 'batch');
});

test('meta awaits model refresh, reads live settings and uses the calling device for panel permissions', async () => {
  const f = fixture();
  const first = (await f.request('meta')).res.data;
  assert.deepEqual(f.calls, ['models', 'refresh', 'choices']);
  assert.deepEqual(first.models.codex, ['base']);
  assert.equal(first.turnTimeoutMin, 2);
  f.active('claude', 'x');
  f.queues.codex.push({ id: 'next' });
  f.models.codex = ['new'];
  f.sessions.settings = { example: true };
  const info = (await f.request('meta', { local: false, tunnel: true })).res.data;
  assert.deepEqual(info.models.codex, ['new']);
  assert.deepEqual(info.running.claude, ['x']);
  assert.equal(info.queued.codex, 1);
  assert.equal(info.busy, 'running');
  assert.equal(info.settings.example, true);
  assert.equal(info.terminal.type, false);
  assert.equal(info.browser.address, false);
  assert.equal(info.tunnel, true);
});

test('recent folders omit helper folders and keep the newest spelling and the default', async () => {
  const f = fixture();
  f.cache.entries.push(...['older', 'work', 'x/Temp/job', 'scratch-workspaces/foo', 'x/OpenAI/Codex', 'WORK'].map(cwd => ({ cwd })));
  assert.deepEqual((await f.request('meta')).res.data.folders, ['default', 'WORK', 'older']);
  for (let i = 0; i < 18; i++) f.cache.entries.push({ cwd: 'item' + i });
  const list = (await f.request('meta')).res.data.folders;
  assert.equal(list.length, 16);
  assert.equal(list[1], 'item17');
  assert.equal(list.at(-1), 'item3');
});

test('folder instructions are normalized and effective text is computed per agent', async () => {
  const f = fixture();
  f.sessions.settings.instructions = { global: 'all', folders: { work: { text: 'one' } } };
  const data = (await f.request('instructions?cwd=Work')).res.data;
  assert.equal(data.folder.text, 'one');
  assert.equal(data.folders[0].apply, 'both');
  assert.equal(data.effective.codex, 'codex@Work');
  assert.equal((await f.request('instructions')).res.data.effective, null);
  assert.equal(await f.request('instructions', { method: 'POST' }), null);
});

test('each reconnect reads the current list of pending cards', async () => {
  const f = fixture();
  assert.equal((await f.request('approval/list')).res.data.pending.length, 1);
  f.pending.length = 0;
  const events = frames((await f.request('events')).res);
  assert.deepEqual(events, [{ type: 'jobs.snapshot', data: { active: [] } }]);
  assert.deepEqual((await f.request('approval/list')).res.data.pending, []);
  assert.equal(await f.request('other'), null);
});
