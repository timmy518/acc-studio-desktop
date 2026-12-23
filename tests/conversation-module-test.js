'use strict';
// Conversation discovery uses isolated transcript files and replaceable server state, without servers or model calls.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createConversations, readHead, readTail, stripContext } = require('../src/server/conversations');
const { ChildSessions } = require('../src/server/codex-child-sessions');
const { CONTEXT_END, ULTRA_LINES } = require('../src/server/prompts');
const AGENTS = ['claude', 'codex', 'antigravity'];
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
const norm = p => String(p || '').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
const user = text => ({ type: 'user', message: { content: text } });
const event = text => ({ type: 'event_msg', payload: { type: 'user_message', message: text } });
const record = (id, agent, n, extra = {}) => ({ session_id: id, agent, ts: at(n), role: 'user', cwd: '/work/project', project: 'project', summary: 'Request ' + id, ...extra });
function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agentchat-conversation-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const paths = Object.fromEntries(['CLAUDE_PROJECTS', 'CODEX_SESSIONS', 'AGY_BRAIN', 'HELPER_FALLBACK'].map(k => [k, path.join(base, k)]));
  for (const value of Object.values(paths)) fs.mkdirSync(value);
  paths.CODEX_INDEX = path.join(base, 'codex-index.jsonl'); paths.LOG = path.join(base, 'handoff', 'log.jsonl');
  const state = {
    sessions: { created: {}, byFolder: {}, quiet: {}, links: {}, names: {}, pins: {}, hidden: {}, review: {}, forks: {}, roles: {}, branchSessions: {}, deleted: {} },
    entries: [], usage: [], running: { claude: [], codex: [], antigravity: [] }, links: {}, subs: new Map(), refreshes: 0, onRefresh: null
  };
  const codexChildren = new ChildSessions(); const convNameCache = new Map();
  const deps = {
    ...paths, AGENTS, INTERNAL_DIR: /[\\/]internal-helper([\\/]|$)/i, norm,
    getSessions: () => state.sessions, getEntries: () => state.entries, getRunning: () => state.running, getUsageLog: () => state.usage,
    refresh: () => { state.refreshes++; if (state.onRefresh) state.onRefresh(); },
    isDeleted: (id, ts) => !!state.sessions.deleted[id] && String(ts) <= state.sessions.deleted[id],
    rootOf: id => { const seen = new Set(); while (state.sessions.links[id] && !seen.has(id)) { seen.add(id); id = state.sessions.links[id]; } return id; },
    claudeAppLinks: () => state.links, claudeModelName: model => model === 'claude-test-model' ? 'Friendly model' : '',
    codexChildren, claudeSubFiles: { children: id => state.subs.get(id) || [] }, convNameCache
  };
  let sequence = 0;
  function write(file, rows, second) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof rows === 'string' ? rows : rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const stamp = new Date(at(second === undefined ? ++sequence : second)); fs.utimesSync(file, stamp, stamp);
    return file;
  }
  function claude(id, rows, second) { return write(path.join(paths.CLAUDE_PROJECTS, 'project', id + '.jsonl'), rows, second); }
  function codex(id, rows, second) { return write(path.join(paths.CODEX_SESSIONS, '2026', '01', '01', 'rollout-' + id + '.jsonl'), rows, second); }
  const cwd = path.join(base, 'project'); fs.mkdirSync(cwd);
  const meta = (id, source = 'cli', extra = {}) => ({ type: 'session_meta', payload: { id, cwd, source, ...extra } });
  return { api: createConversations(deps), state, deps, base, cwd, paths, write, claude, codex, meta, codexChildren, convNameCache };
}

test('head and tail readers obey byte bounds and handle empty files', t => {
  const f = fixture(t); const file = f.write(path.join(f.base, 'bytes.txt'), '0123456789');
  assert.equal(readHead(file, 4), '0123'); assert.equal(readTail(file, 4), '6789');
  assert.equal(readHead(file, 100), '0123456789'); assert.equal(readTail(file, 0), '');
  fs.writeFileSync(file, ''); assert.equal(readHead(file, 10), ''); assert.equal(readTail(file, 10), '');
  assert.throws(() => readHead(path.join(f.base, 'missing'), 5), /ENOENT/);
});

test('additional homes only import sessions belonging to this server and the matching profile', t => {
  const f = fixture(t), owner = uuid(11), home = path.join(f.base, owner);
  const api = createConversations({ ...f.deps, profileFolders: () => [home] });
  f.state.sessions.cliOwners = { [uuid(1)]: owner, [uuid(2)]: owner + '/' + uuid(13), [uuid(3)]: uuid(12) };
  for (const n of [1, 3, 4]) {
    f.write(path.join(home, 'projects', 'sandbox', uuid(n) + '.jsonl'), [{ cwd: f.cwd }, user('Claude ' + n)]);
  }
  for (const n of [2, 5]) {
    f.write(path.join(home, 'sessions', 'rollout-' + uuid(n) + '.jsonl'), [f.meta(uuid(n)), event('Codex ' + n)]);
  }
  assert.deepEqual(api.allSessions(true).map(r => r.session_id).sort(), [uuid(1), uuid(2)]);
  f.state.sessions.cliOwners = {};
  assert.deepEqual(api.allSessions(true), []);
});

test('context stripping keeps only the final request and recognizes both workflow notices', () => {
  assert.equal(stripContext('  literal\nrequest'), '  literal\nrequest');
  for (const line of ULTRA_LINES) {
    assert.equal(stripContext('old' + CONTEXT_END + 'nested' + CONTEXT_END + '\n  ' + line + '\n request'), 'request');
    assert.equal(stripContext('\n' + line + '\nrequest'), 'request');
  }
  assert.equal(stripContext(null), ''); assert.equal(stripContext(CONTEXT_END), '');
});

test('Claude SDK helper exclusion rechecks live and created sessions without a transcript mtime change', t => {
  const f = fixture(t); const id = uuid(1);
  const file = f.claude(id, [{ cwd: f.cwd, entrypoint: 'sdk-cli' }, user('Real user request')]);
  const mtime = fs.statSync(file).mtimeMs;
  assert.deepEqual(f.api.allSessions(true), []);
  f.state.running = { claude: [{ sessionId: id }], codex: [], antigravity: [] };
  assert.equal(f.api.allSessions(true)[0].session_id, id);
  f.state.running = { claude: [], codex: [], antigravity: [] };
  assert.deepEqual(f.api.allSessions(true), []);
  f.state.sessions = { ...f.state.sessions, created: { [id]: true } };
  const conv = f.api.conversationList(true)[0]; assert.equal(conv.root, id); assert.equal(conv.webchat, true);
  assert.equal(fs.statSync(file).mtimeMs, mtime);
});

test('Claude scans skip helper and command-only files, use answer fallback, and retain the last custom title', t => {
  const f = fixture(t);
  f.claude(uuid(1), [{ cwd: f.cwd }, { type: 'system', message: 'usage only' }]);
  f.claude(uuid(2), [{ cwd: path.join(path.dirname(f.paths.LOG), 'helper') }, user('Hidden helper')]);
  f.claude(uuid(3), [{ cwd: f.paths.HELPER_FALLBACK }, user('Hidden fallback')]);
  f.claude(uuid(4), [{ cwd: f.cwd }, { type: 'assistant', message: { content: [{ type: 'text', text: 'First answer fallback' }] } }]);
  const id = uuid(5);
  const head = [{ cwd: f.cwd }, user('history' + CONTEXT_END + '\nActual first request'), { type: 'custom-title', customTitle: 'Old title' }].map(JSON.stringify).join('\n');
  f.claude(id, head + '\n' + ' '.repeat(300 * 1024) + '\n' + JSON.stringify({ type: 'custom-title', customTitle: 'Last "quoted" title' }) + '\n');
  const list = f.api.allSessions(true);
  assert.deepEqual(new Set(list.map(s => s.session_id)), new Set([uuid(4), id]));
  assert.equal(list.find(s => s.session_id === uuid(4)).title, 'First answer fallback');
  assert.equal(list.find(s => s.session_id === id).title, 'Actual first request');
  assert.equal(f.api.findConversation(id).name, 'Last "quoted" title');
});

test('changed transcript mtimes invalidate cached titles and factories have separate caches', t => {
  const f = fixture(t); const id = uuid(1);
  f.claude(id, [{ cwd: f.cwd }, user('Initial title')], 1);
  assert.equal(f.api.findConversation(id).title, 'Initial title');
  f.claude(id, [{ cwd: f.cwd }, user('Replacement title')], 2);
  assert.equal(f.api.findConversation(id).title, 'Replacement title');
  const other = fixture(t); other.claude(id, [{ cwd: other.cwd }, user('Independent title')], 2);
  assert.equal(other.api.findConversation(id).title, 'Independent title');
  assert.equal(f.api.findConversation(id).title, 'Replacement title');
});

test('Codex imports stay optional, agent_chat app-server sessions stay native, and children attach to their parent', t => {
  const f = fixture(t); const imported = uuid(1), parent = uuid(2), child = uuid(3), internal = uuid(4);
  f.codex(imported, [f.meta(imported, 'vscode'), event('Imported request')]);
  f.codex(parent, [f.meta(parent, 'vscode', { originator: 'agent_chat' }), { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text: '# AGENTS.md\nignored instructions' }] } }, event('Parent request')]);
  f.codex(child, [f.meta(child, { subagent: { thread_spawn: { parent_thread_id: parent, agent_path: '/root/check' } } }), event('Child task')]);
  f.codex(internal, [f.meta(internal, 'cli', { cwd: path.join(f.base, 'internal-helper') }), event('Internal')]);
  f.write(f.paths.CODEX_INDEX, [{ id: parent, thread_name: 'Application title' }]);
  assert.deepEqual(f.api.conversationList(false).map(c => c.root), [parent]);
  const conv = f.api.findConversation(parent);
  assert.equal(conv.name, 'Application title'); assert.equal(conv.childSessions[0].id, child); assert.equal(conv.childSessions[0].agent, 'codex');
  assert.equal(f.codexChildren.children.has(child), true);
  assert.equal(f.api.findConversation(child), null);
  assert.deepEqual(new Set(f.api.allSessions(true).map(s => s.session_id)), new Set([imported, parent]));
});

test('Guardian rollouts are excluded before the scan limit and ordinary conversations keep their titles and children', t => {
  const f = fixture(t), ordinary = uuid(1), child = uuid(2);
  const guardian = { subagent: { other: 'guardian' } };
  f.codex(ordinary, [f.meta(ordinary), event('Guardian review')], 1);
  f.write(f.paths.CODEX_INDEX, [{ id: ordinary, thread_name: 'Guardian review' }]);
  f.codex(child, [f.meta(child, { subagent: { thread_spawn: { parent_thread_id: ordinary, agent_path: '/root/guardian' } } })], 2);
  for (let n = 3; n < 85; n++) f.codex(uuid(n), [f.meta(uuid(n), guardian), event('Internal work')], n);
  f.state.entries = [record(uuid(3), 'codex', 81), record(uuid(4), 'claude', 82, { role: 'note' })];
  f.state.sessions.quiet[uuid(5)] = { agent: 'codex', request: 'Stopped review', at: at(5) };
  f.state.sessions.names[uuid(3)] = 'Renamed review';
  for (const includeImports of [false, true]) {
    const list = f.api.conversationList(includeImports);
    assert.deepEqual(list.map(c => c.root), [ordinary]);
    assert.equal(list[0].name, 'Guardian review');
    assert.deepEqual(list[0].childSessions.map(c => c.id), [child]);
    assert.equal(f.api.allSessions(includeImports).length, 1);
  }
  assert.equal(f.api.findConversation(uuid(3)), null);
});

test('Codex state identifies log-only guardians and follows WAL updates while rollout source takes precedence', t => {
  const f = fixture(t), normal = uuid(1), review = uuid(2), later = uuid(3), malformed = uuid(4);
  const db = new (require('node:sqlite').DatabaseSync)(path.join(f.base, 'state_5.sqlite'));
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE threads(id TEXT PRIMARY KEY, source TEXT)');
    const write = db.prepare('INSERT INTO threads VALUES(?, ?)');
    const guardian = JSON.stringify({ subagent: { other: 'guardian' } });
    write.run(review, guardian);
    write.run(malformed, 'cli');
    write.run(normal, guardian);
    f.codex(normal, [f.meta(normal, 'cli'), event('Real conversation')]);
    f.state.entries = [normal, review, later, malformed].map((id, i) => record(id, 'codex', i, { summary: 'Guardian review' }));
    const visible = () => f.api.conversationList(true).map(c => c.root).sort();
    assert.deepEqual(visible(), [normal, later, malformed]);
    write.run(later, guardian);
    assert.deepEqual(visible(), [normal, malformed]);
  } finally { db.close(); }
});

test('Codex retains an old parent beyond the ordinary transcript scan limit', t => {
  const f = fixture(t); const parent = uuid(1), child = uuid(2);
  f.codex(parent, [f.meta(parent), event('Old parent')], 1);
  for (let i = 3; i < 85; i++) f.codex(uuid(i), [f.meta(uuid(i)), event('Ordinary ' + i)], i);
  f.codex(child, [f.meta(child, { subagent: { thread_spawn: { parent_thread_id: parent } } }), event('Child')], 100);
  const list = f.api.conversationList(true);
  assert.ok(list.some(c => c.root === parent)); assert.equal(list.length, 81);
  assert.equal(list.find(c => c.root === parent).childSessions[0].id, child);
});

test('Antigravity discovery follows replaceable usage and folder state and requires an on-disk conversation', t => {
  const f = fixture(t); const id = uuid(1), helper = uuid(2), missing = uuid(3);
  for (const sid of [id, helper]) fs.mkdirSync(path.join(f.paths.AGY_BRAIN, sid));
  f.state.usage = [record(id, 'antigravity', 1), record(helper, 'antigravity', 2, { kind: 'helper' }), record(missing, 'antigravity', 3)];
  assert.deepEqual(f.api.allSessions(true).map(s => s.session_id), [id]);
  const moved = path.join(f.base, 'moved');
  f.state.sessions = { ...f.state.sessions, byFolder: { 'antigravity|folder': { session_id: id, cwd: moved, updated: at(10) } } };
  assert.equal(f.api.allSessions(true)[0].cwd, moved);
  f.state.usage = [];
  assert.equal(f.api.allSessions(true)[0].last_ts, at(10));
  f.state.sessions = { ...f.state.sessions, byFolder: {} };
  assert.deepEqual(f.api.allSessions(true), []);
});

test('notes belong to the actual session owner and never create a phantom model conversation', t => {
  const f = fixture(t); const logged = uuid(1), app = uuid(2);
  f.claude(app, [{ cwd: f.cwd }, user('App prompt')]);
  f.state.entries = [record(logged, 'codex', 1, { role: 'note', summary: 'A note' }), record(logged, 'claude', 2), record(app, 'codex', 3, { role: 'note', summary: 'Another note' })];
  const list = f.api.allSessions(true);
  assert.equal(list.length, 2); assert.ok(list.every(s => s.agent === 'claude'));
  assert.equal(list.find(s => s.session_id === logged).count, 2);
  assert.equal(list.find(s => s.session_id === app).title, 'App prompt');
  assert.deepEqual(f.api.findConversation(logged).agents, ['claude']);
});

test('linked conversations keep root names, metadata and model order while branches do not replace the latest session', t => {
  const f = fixture(t); const root = uuid(1), child = uuid(2), branch = uuid(3), other = uuid(4);
  f.state.entries = [record(root, 'claude', 1, { summary: 'Root request', cwd: f.cwd }), record(child, 'codex', 4), record(branch, 'claude', 9), record(other, 'antigravity', 20)];
  Object.assign(f.state.sessions, { links: { [child]: root, [branch]: root }, branchSessions: { [branch]: true }, names: { [root]: 'Saved name' }, pins: { [root]: true }, hidden: { [root]: true }, created: { [child]: true }, review: { [root]: 'review-setting' }, forks: { [root]: 'source-conversation' }, roles: { [root]: 'role-setting' } });
  f.state.links = { [root]: { link: 'claude://fixture' } };
  const list = f.api.conversationList(false); const conv = list[0];
  assert.equal(conv.root, root); assert.equal(conv.name, 'Saved name'); assert.equal(conv.named, true);
  assert.deepEqual(conv.agents, ['claude', 'codex']); assert.deepEqual(conv.latest, { claude: root, codex: child });
  assert.equal(conv.title, 'Root request'); assert.equal(conv.cwd, f.cwd); assert.equal(conv.count, 3); assert.equal(conv.last_ts, at(9));
  assert.equal(conv.pinned, true); assert.equal(conv.hidden, true); assert.equal(conv.webchat, true);
  assert.equal(conv.review, 'review-setting'); assert.equal(conv.forkOf, 'source-conversation'); assert.equal(conv.role, 'role-setting');
  assert.equal(conv.appLinks[root], 'claude://fixture'); assert.equal(f.convNameCache.get(root), 'Saved name');
});

test('quiet sessions and running forks are visible before their first answer is recorded', t => {
  const f = fixture(t); const quiet = uuid(1), fork = uuid(2);
  f.state.sessions = { ...f.state.sessions, quiet: { [quiet]: { agent: 'codex', cwd: f.cwd, request: 'Stopped request', at: at(1) } } };
  f.state.running = { claude: [{ kind: 'fork', root: fork, sessionId: fork, cwd: f.cwd, forkName: 'Live fork', startedAt: at(2) }], codex: [], antigravity: [] };
  assert.equal(f.api.findConversation(quiet).title, 'Stopped request'); assert.equal(f.api.findConversation(fork).title, 'Live fork');
  f.state.entries = [record(quiet, 'codex', 5, { summary: 'Logged request' })];
  assert.equal(f.api.allSessions(true).filter(s => s.session_id === quiet).length, 1);
  assert.equal(f.api.findConversation(quiet).title, 'Logged request');
});

test('refresh replacement is read before grouping, and deletion filters use the latest session timestamp', t => {
  const f = fixture(t); const id = uuid(1);
  f.state.entries = [record(uuid(2), 'codex', 1)];
  f.state.onRefresh = () => { f.state.entries = [record(id, 'claude', 2, { summary: 'Freshly loaded request' })]; f.state.sessions = { ...f.state.sessions, names: { [id]: 'Freshly loaded name' } }; };
  assert.equal(f.api.findConversation(id).name, 'Freshly loaded name'); assert.equal(f.state.refreshes, 1);
  f.state.onRefresh = null; f.state.sessions.deleted = { [id]: at(2) };
  assert.deepEqual(f.api.allSessions(true), []);
  f.state.entries = [record(id, 'claude', 3)];
  assert.equal(f.api.findConversation(id).last_ts, at(3));
});

test('Claude helper details are newest-first, capped across linked sessions, and model display names are applied', t => {
  const f = fixture(t); const root = uuid(1), child = uuid(2);
  f.state.entries = [record(root, 'claude', 1), record(child, 'claude', 2)]; f.state.sessions.links[child] = root;
  f.state.subs.set(root, Array.from({ length: 32 }, (_, i) => ({ id: 'a' + i, mtime: i, last_ts: at(i), name: 'A ' + i, type: 'review', model: 'raw-model' })));
  f.state.subs.set(child, Array.from({ length: 31 }, (_, i) => ({ id: 'b' + i, mtime: 100 + i, last_ts: at(100 + i), name: 'B ' + i, type: 'code', model: 'claude-test-model', bg: true })));
  const conv = f.api.findConversation(root);
  assert.equal(conv.childSessions.length, 60); assert.equal(conv.childMore, 3);
  assert.equal(conv.childSessions[0].id, 'b30'); assert.equal(conv.childSessions[0].model, 'Friendly model'); assert.equal(conv.childSessions[0].bg, true);
  assert.equal(conv.childSessions.at(-1).id, 'a3'); assert.equal(conv.childSessions.at(-1).model, 'raw-model');
});

test('names omit context, Markdown, fenced code and URLs, and explicit list limits retain sorting', t => {
  const f = fixture(t); const first = uuid(1), second = uuid(2);
  f.state.entries = [record(first, 'claude', 1, { summary: 'old' + CONTEXT_END + '\n**Useful request** https://example.test/path ```code```' }), record(second, 'codex', 2, { summary: 'A sufficiently long sentence. Ignore the next sentence' })];
  assert.equal(f.api.findConversation(first).name, 'Useful request');
  assert.equal(f.api.findConversation(second).name, 'A sufficiently long sentence');
  assert.deepEqual(f.api.conversationList(true, 0), []);
  assert.deepEqual(f.api.conversationList(true, 1).map(c => c.root), [second]);
  f.state.entries = Array.from({ length: 205 }, (_, i) => record(uuid(i + 1), 'claude', i));
  assert.equal(f.api.conversationList(true).length, 200);
  assert.equal(f.api.conversationList(true, 250).length, 205);
  assert.equal(f.api.findConversation(uuid(1)), null);
});

test('empty directories and malformed transcript lines are tolerated', t => {
  const f = fixture(t);
  assert.deepEqual(f.api.allSessions(true), []);
  f.claude(uuid(1), 'not-json\n');
  f.codex('broken-id', 'not-json\n');
  assert.deepEqual(f.api.allSessions(true), []);
  const id = uuid(2);
  f.claude(id, 'bad record\n' + JSON.stringify({ cwd: f.cwd }) + '\n' + JSON.stringify(user('Valid request')) + '\n');
  assert.equal(f.api.findConversation(id).title, 'Valid request');
});
