'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createHistoryRoutes } = require('../src/server/history-routes');

const time = '2026-12-10T03:00:00.000Z';
function fixture() {
  const rootOf = id => id === 'member' ? 'root' : id;
  const membersOf = root => new Set(root === 'root' ? ['root', 'member'] : [root]);
  const events = [], log = (name, result) => (...args) => { events.push([name, ...args]); return result; };
  const row = { session_id: 'member', ts: time, jobId: 'saved', ok: false, steps: [{ id: 1 }, { parent: 1 }] };
  const store = new Map([['member', [row]], ['gone', [{ ...row, session_id: 'gone' }]]]);
  const cache = { cur: { size: 5 }, entries: ['member', 'other', 'root'].map((id, n) => ({
    ts: '2026-12-10T03:00:0' + n + '.000Z', session_id: id, role: 'user', agent: 'codex', summary: 'text-' + n,
  })) };
  const state = { usage: [], runs: [], snapshots: [], jobs: new Map() };
  const childPage = async (child, cursor) => { if (cursor < 0) throw new RangeError(); return { id: child.id, cursor }; };
  const deps = {
    json: (res, code, data) => { res.writeHead(code); res.end(data); }, readBody: r => r.body,
    pageBuild: () => 'build', NAME: { codex: 'Codex' }, norm: x => String(x || '').toLowerCase(), workRemoteOk: r => r.local,
    conversations: {
      sessions: { settings: {}, deleted: { gone: time } }, rootOf, membersOf,
      findConversation: root => ({ name: 'a/b', root, members: [...membersOf(root), 'extra'] }),
      conversationList: log('list', []), summarize: log('summary', { text: 'summary' }),
    },
    log: {
      cache, refresh: log('refresh'), isDeleted: id => id === 'gone', getUsageLog: () => state.usage,
      usageReport: log('report', {}), turnQuery: log('turns', {}), ctxView: log('context', {}),
    },
    children: {
      claudeSubFiles: { child: id => id === 'claude' ? { session: 'member', id } : null, page: childPage },
      claudeModelName: String, codexChildren: {
        children: new Map([['codex', { id: 'codex' }]]), lineage: () => ({ ancestor: 'member' }),
      }, readWorkPage: childPage,
    },
    steps: {
      turnStepStore: {
        read: id => store.get(id) || [],
        messageReader: () => state.liveReader || (r => r.messages || []),
        toolPage(row, offset, limit, whole) {
          if (state.toolFailure) throw new Error('offline');
          return log('toolPage', [{ position: offset }])(row, offset, limit, whole);
        },
      }, endedFields: r => ({ ok: r.ok }),
      claudeStepOf: () => ({}), turnStepsFor: ids => [...ids].flatMap(id => (store.get(id) || []).map(r => ({ ...r }))),
    },
    jobs: state.jobs, jobRoot: j => j.root,
    versions: {
      detachedVersions: () => state.detached, conversationRuns: () => state.runs.slice(), active: new Set(),
      record: () => ({ folder: process.cwd(), project: 'demo' }), getRegisteredProject: () => ({ name: 'Demo' }),
      compareFiles: log('diff', { patch: '-old\n+new' }),
    },
    fileJournal: { conversationEdits: ids => ids }, turnFilesFor: ids => [...ids], git: log('git', { code: 0 }),
    snapshotStore: { list: () => state.snapshots }, snapshotsOn: () => true,
  };
  const routes = createHistoryRoutes(deps);
  async function send(name, { local = true, method = 'GET', body } = {}) {
    const url = new URL('/api/' + name, 'http://test');
    const req = { local, method, body: JSON.stringify(body) };
    const handler = routes.match(req, url) || routes.matchRecords(url) || routes.matchExport(req, url);
    if (!handler) return null;
    const result = { count: 0 };
    await handler(req, {
      writeHead(code, headers) { Object.assign(result, { code, headers }); },
      end(data) { result.count++; result.data = data; },
    }, url);
    assert.equal(result.count, 1);
    return result;
  }
  return { ...routes, send, state, events, row, cache, of: k => events.filter(e => e[0] === k) };
}

test('entries select linked sessions before limiting and support full history', async () => {
  const f = fixture();
  const r = await f.send('entries?session=member&limit=1');
  assert.deepEqual(r.data.entries.map(e => e.summary), ['text-2']);
  assert.equal(r.data.total, 3);
  const all = await f.send('entries?session=member&limit=1&history=1');
  assert.deepEqual(all.data.entries.map(e => e.summary), ['text-0', 'text-2']);
  assert.equal((await f.send('entries?since=' + time)).data.entries.length, 2);
  assert.deepEqual((await f.send('files?session=root')).data.records, ['root', 'member']);
  await f.send('sessions?history=1&imports=1');
  assert.deepEqual(f.of('list')[0], ['list', true, Infinity]);
  assert.equal((await f.send('deleted?session=gone')).data.deleted, time);
  assert.equal((await f.send('deleted?session=toString')).data.deleted, null);
});

test('Claude and Codex child logs are scoped to their parent conversation', async () => {
  const f = fixture();
  for (const id of ['claude', 'codex']) {
    const p = 'child-session-log?session=' + id;
    assert.equal((await f.send(p + '&root=other')).code, 404);
    assert.equal((await f.send(p + '&root=root&cursor=-1')).code, 400);
    assert.deepEqual((await f.send(p + '&root=root&cursor=2')).data, { id, cursor: 2 });
    assert.equal(await f.send(p, { method: 'POST' }), null);
  }
  assert.equal((await f.send('child-session-log?root=root&session=unknown')).code, 404);
});

test('ended summaries exclude deleted sessions and count only top-level steps', async () => {
  const f = fixture();
  const r = await f.send('steps?view=ended&sessions=member,gone,member&since=' + time);
  assert.equal(r.data.records.length, 1);
  assert.equal(r.data.records[0].stepCount, 1);
  assert.equal(r.data.records[0].ok, false);
  assert.equal((await f.send('steps?view=ended&sessions=member&since=2027')).data.records.length, 0);
});

test('single-turn step retrieval matches both the job and timestamp', async () => {
  const f = fixture(), q = 'steps?view=turn&session=member&ts=' + time;
  assert.equal((await f.send(q + '&job=other')).code, 404);
  assert.deepEqual((await f.send(q + '&job=saved')).data.steps, f.row.steps);
});

test('timeline keeps the step identity before merging projects and reads only the requested page', async () => {
  const f = fixture(), query = 'steps?session=root&history=1';
  f.row.steps = Array.from({ length: 503 }, (_, n) => ({ n, kind: 'tool', id: 'call' + n }));
  f.state.runs = [{ version: 'v2', project: 'p', jobId: 'saved', ts: '2026-12-10T03:00:01.000Z', session_id: 'root' }];
  const [summary] = (await f.send(query + '&view=timeline')).data.records;
  assert.equal(summary.steps, undefined);
  assert.equal(summary.stepTotal, 503);
  assert.deepEqual(summary.stepRef, { session: 'member', ts: time, job: 'saved' });
  assert.equal((await f.send(query)).data.records[0].steps.length, 503);
  const q = 'steps?view=turn&' + new URLSearchParams(summary.stepRef) + '&tools=1';
  assert.equal((await f.send(q)).data.steps.length, 503);
  assert.equal((await f.send(q + '&offset=400')).data.steps.length, 100);
  const res = await f.send(q + '&offset=500&limit=100');
  assert.deepEqual(res.data, { offset: 500, total: 503, steps: f.row.steps.slice(500), entries: [{ position: 500 }] });
  assert.deepEqual(f.of('toolPage').map(e => e.slice(2)), [[400, 100, false], [500, 100, false]]);
  assert.equal((await f.send(q + '&offset=500', { local: false })).data.entries, undefined);
  assert.equal(f.of('toolPage').length, 2);
  assert.equal((await f.send(q + '&offset=503')).data.steps.length, 0);
  for (const suffix of ['limit=0', 'limit=101', 'offset=-1', 'offset=2.1', 'offset=NaN', 'offset=1e20']) {
    assert.equal((await f.send(q + '&' + suffix)).code, 400, suffix);
  }
  assert.equal((await f.send('steps?view=turn&session=gone&ts=' + time + '&job=saved&offset=0')).code, 404);
  assert.equal((await f.send(q + '&offset=501&whole=1&limit=2')).code, 400);
  await f.send(q + '&offset=501&whole=1&limit=1');
  assert.deepEqual(f.of('toolPage').at(-1).slice(2), [501, 1, true]);
  f.state.toolFailure = true;
  const failed = await f.send(q + '&offset=502');
  assert.equal(failed.data.entries, null);
  assert.equal(failed.data.steps[0].n, 502);
});

test('a time-bound live reference follows a completed job but never a reused id or another session', async () => {
  const f = fixture(), started = '2026-12-10T02:59:51.000Z';
  f.state.jobs.set('saved', { id: 'saved', agent: 'claude', sessionId: 'member', root: 'root',
    startedAt: started, status: 'running', steps: [{ n: 0, label: 'running' }] });
  const [row] = (await f.send('steps?session=root&view=timeline&history=1')).data.records;
  assert.deepEqual(row.stepRef, { session: 'member', ts: started, job: 'saved', live: 1 });
  const q = 'steps?view=turn&offset=0&' + new URLSearchParams(row.stepRef);
  assert.equal((await f.send(q)).data.steps[0].label, 'running');
  assert.equal((await f.send(q, { local: false })).code, 404);
  assert.equal((await f.send(q.replace('member', 'root'))).code, 404);
  f.state.jobs.get('saved').startedAt = time;
  assert.equal((await f.send(q)).code, 404);
  f.row.started = started;
  assert.deepEqual((await f.send(q)).data.steps, f.row.steps);
  f.state.jobs.clear();
  assert.deepEqual((await f.send(q)).data.steps, f.row.steps);
});

test('version links are deduplicated and a run without steps remains visible', async () => {
  const f = fixture();
  const v = { version: 'v1', jobId: 'saved', changedFiles: ['a'], project: 'p' };
  f.state.runs = [v, v, { ...v, version: 'v2', jobId: 'only' }];
  const r = (await f.send('steps?session=member&view=summary')).data.records;
  assert.equal(r.length, 2);
  assert.equal(r[0].stepCount, 1);
  assert.equal(r[0].versions.length, 1);
  assert.equal(r[1].jobId, 'only');
  assert.equal(r[1].stepCount, 0);
  assert.ok(!f.row.versions);
});

test('the timeline reads replaced usage records and separates equal paths across projects', async () => {
  const f = fixture(), p = 'steps?session=root&history=1';
  await f.send(p);
  f.state.usage = [{ jobId: 'meter', root: 'root', ts: time, ms: 1000 }, { jobId: 'outside', root: 'other' }];
  f.state.runs = ['p', 'q'].map(project => ({
    version: project, project, jobId: 'saved', session_id: 'member', ts: time, ok: false, changedFiles: ['file'], completeDiff: true,
  }));
  f.state.jobs.set('next', { id: 'next', status: 'queued', root: 'root', text: 'next question' });
  const data = (await f.send(p)).data;
  assert.deepEqual(data.records.map(r => r.jobId), ['meter', 'saved', 'next']);
  assert.equal(data.records[0].started, '2026-12-10T02:59:59.000Z');
  assert.deepEqual(data.records[1].changedFiles, ['p/file', 'q/file']);
  assert.equal(data.records[1].completeDiff, 1);
  assert.equal(data.records[2].request, 'next question');
  assert.deepEqual(data.fileEdits, ['root', 'member']);
  assert.equal((await f.send(p, { local: false })).data.records.some(r => r.jobId === 'meter'), false);
});

test('snapshot lookup includes discovered members with a strict three-hour boundary', async () => {
  const f = fixture();
  f.state.snapshots = [{ sessionId: 'extra', kind: 'turn', ts: time }];
  const q = 'snapshots?session=root&before=2026-12-10T';
  assert.equal((await f.send(q + '05:59:59.999Z')).data.match.ts, time);
  assert.equal((await f.send(q + '06:00:00.000Z')).data.match, null);
});

test('diff prefers the requested version or the latest matching run', async () => {
  const f = fixture();
  f.state.runs = ['old', 'new'].map(version => ({ version, folder: process.cwd(), changedFiles: ['example'] }));
  assert.equal((await f.send('diff?version=old&rel=example')).data.version, 'old');
  const q = 'diff?session=root&file=' + encodeURIComponent(path.resolve('example'));
  assert.equal((await f.send(q)).data.version, 'new');
  assert.equal(f.of('diff').length, 2);
  assert.equal((await f.send('diff')).code, 400);
});

test('usage, context and turn queries retain their default ranges and roots', async () => {
  const f = fixture();
  await f.send('usage'); await f.send('context-usage?root=member'); await f.send('turns?conv=member&project=');
  assert.deepEqual(f.of('report')[0], ['report', 7]);
  assert.deepEqual(f.of('context')[0], ['context', 'root']);
  assert.deepEqual(f.of('turns')[0][2], { conv: 'root', cwd: '', project: null });
});

test('export includes only the selected conversation and the summary handler requires POST', async () => {
  const f = fixture();
  const r = await f.send('export?session=member');
  assert.match(r.headers['Content-Disposition'], /a_b\.md/);
  assert.match(r.data, /text-0/);
  assert.doesNotMatch(r.data, /text-1/);
  assert.match(r.data, /text-2/);
  assert.equal(await f.send('summarize'), null);
  assert.equal((await f.send('summarize', { method: 'POST', body: { root: 'member' } })).code, 200);
  assert.deepEqual(f.of('summary')[0], ['summary', 'root']);
});

test('corrected step pointers cannot restore a detached version in the timeline', async () => {
  const f = fixture();
  f.row.version = 'detached';
  f.state.detached = new Map([['detached', 'right']]);
  f.state.runs = [{ version: 'right', jobId: 'saved', session_id: 'member', project: 'p', changedFiles: ['a'], ok: true }];
  const read = async () => (await f.send('steps?session=root&history=1&view=timeline')).data.records[0];
  assert.deepEqual((await read()).versions.map(v => v.version), ['right']);
  f.state.runs = [];
  f.state.detached.set('detached', null);
  assert.equal((await read()).version, null);
  assert.equal((await f.send('steps?session=root')).data.records[0].version, null);
  assert.equal(f.row.version, 'detached');
});

test('Send links join opposite deliveries, including a single side of a paged conversation', async () => {
  const f = fixture();
  const ask = { ts:time, role:'user', host:'one', agent:'codex', session_id:'root', inboxJob:'receiver', inboxPeer:'sender',
    promptSource:{kind:'peer', agent:'codex', channel:'guidance', number:42, recipientWorker:1}, summary:'limit scope' };
  const answer = { ...ask, ts:'2026-12-10T03:00:03.000Z', session_id:'other', inboxJob:'sender', inboxPeer:'receiver',
    promptSource:{kind:'peer', agent:'codex', channel:'answer', number:42, senderWorker:1}, summary:'confirmed', cwd:'private' };
  const get = async (suffix='') => (await f.send('entries?sendPairs=1'+suffix)).data;
  f.cache.entries = [ask];
  assert.deepEqual((await get()).sendPairs, []);
  f.cache.entries.push(answer);
  assert.equal((await f.send('entries')).data.sendPairs, undefined);
  assert.deepEqual((await get()).sendPairs, [[0,1]]);
  const reply = await get('&session=other');
  assert.deepEqual(reply.entries,[answer]);
  assert.equal(reply.sendPairs[0][0].summary,'limit scope');
  assert.equal(reply.sendPairs[0][1],0);
  const received = await get('&session=root');
  assert.deepEqual(received.entries,[ask]);
  assert.equal(received.sendPairs[0][0],0);
  assert.equal(received.sendPairs[0][1].summary,'confirmed');
  assert.equal(received.sendPairs[0][1].cwd,undefined);
  assert.deepEqual((await get('&limit=1')).sendPairs, reply.sendPairs);
  f.cache.entries = [answer];
  assert.deepEqual((await get()).sendPairs, []);
  for (const e of [{...answer,inboxPeer:'earlier'}, {...answer,host:'two'}, {...answer,agent:'claude'},
    {...answer,promptSource:{...answer.promptSource,senderWorker:2}}, {...answer,promptSource:{kind:'user'}},
    {...answer,promptSource:{...answer.promptSource,channel:'note'}}]) {
    f.cache.entries = [ask,e];
    assert.deepEqual((await get()).sendPairs, []);
  }
  f.cache.entries = [ask,{...answer,role:'note'}];
  assert.deepEqual((await get()).sendPairs, [[0,1]]);
  f.cache.entries = [answer,ask];
  assert.deepEqual((await get()).sendPairs, [[1,0]]);
  f.cache.entries.push({...answer,summary:'a different message'});
  assert.deepEqual((await get()).sendPairs, []);
});

test('older Send links use the exact exchange, never just the model and a reused number', async () => {
  const f = fixture();
  const q = {ts:time, role:'user', agent:'codex', session_id:'member', inboxJob:'saved',
    promptSource:{kind:'peer',agent:'claude',channel:'question',number:87},summary:'line one\nline two'};
  const a = {ts:'2026-12-10T03:00:04.100Z', role:'user', agent:'claude', session_id:'other', inboxJob:'ask',
    promptSource:{kind:'peer',agent:'codex',channel:'answer',number:87},summary:'yes'};
  const get = async () => (await f.send('entries?sendPairs=1')).data.sendPairs;
  f.cache.entries = [q,a];
  assert.deepEqual(await get(),[]);
  f.state.jobs.set('saved',{id:'saved',status:'running',sessionId:'member',startedAt:time});
  f.state.liveReader = r => r.live && r.jobId==='saved' && r.started===time
    ? [{kind:'question',incoming:true,number:87,text:q.summary,answer:a.summary,at:time,answeredAt:a.ts}] : [];
  assert.deepEqual(await get(),[[0,1]]);
  f.state.jobs.clear();
  f.cache.entries = [q,a];
  f.row.messages = [{kind:'question',incoming:true,number:87,text:'line one\n│ line two',answer:'yes',
    at:time,answeredAt:'2026-12-10T03:00:04.000Z'}];
  assert.deepEqual(await get(),[[0,1]]);
  for (const other of [{...q,inboxJob:'earlier'},{...q,summary:'quoted'},{...q,promptSource:{...q.promptSource,channel:'instruction'}}]) {
    f.cache.entries = [other,a];
    assert.deepEqual(await get(),[]);
  }
  f.cache.entries = [q,{...a,summary:'no'}];
  assert.deepEqual(await get(),[]);
  f.cache.entries = [q,{...a,ts:time}];
  assert.deepEqual(await get(),[]);
});
