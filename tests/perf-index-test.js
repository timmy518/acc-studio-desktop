'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { ContextIndex, extractAutoLabels } = require('../src/studio/ops/studio-context-index');

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return new ContextIndex(db);
}

test('branch queries refresh merge visibility and respect the order and scope of linked decisions', t => {
  const idx = fixture(t);
  const { db } = idx;
  db.exec(`
    CREATE TABLE studio_revs(id TEXT PRIMARY KEY, p TEXT, parent TEXT, other TEXT);
    CREATE TABLE studio_tasks(id TEXT PRIMARY KEY, p TEXT, parent TEXT);
    CREATE TABLE studio_ops(p TEXT, ref TEXT, before TEXT, after TEXT, kind TEXT);
    INSERT INTO studio_tasks VALUES ('A','p',NULL),('B','p',NULL);
    INSERT INTO studio_revs VALUES ('root','p',NULL,NULL),('a','p','root',NULL),('b','p','root',NULL);
    INSERT INTO studio_ops VALUES ('p','A','root','a','write'),('p','B','root','b','write');
  `);
  const scope = { projectId: 'p', taskId: 'A', tipRevId: 'a', scope: 'branch' };
  const add = args => idx.recordTurn({ projectId: 'p', convRoot: 'c', ...args }).entry_uid;
  const common = add({ requestText: 'must not change', pinned: true });
  const sibling = add({ requestText: '다른 분기 결정', revId: 'b', taskId: 'B' });
  const foreign = add({ projectId: 'q', requestText: 'never include', pinned: true });
  const edit = add({ requestText: 'write x.js', revId: 'a', taskId: 'A' });
  assert.deepEqual(idx.getEntry(edit).active_decisions, [common]);
  assert.deepEqual(idx.search(scope).map(x => x.entry_uid), [common, edit]);
  assert.ok(!idx.buildRecoveryPrompt({ ...scope, force: true }).text.includes(sibling));
  db.exec("UPDATE studio_revs SET other='b' WHERE id='a'");
  assert.deepEqual(idx.activeDecisions(scope).map(x => x.entry_uid), [common, sibling]);
  db.prepare('UPDATE context_archive SET active_decisions_json=? WHERE entry_uid=?')
    .run(JSON.stringify([sibling, foreign, common, 'missing', sibling]), edit);
  const result = idx.getEntry(edit, { window: 10 });
  assert.deepEqual(result.resolved_decisions.map(x => x.entry_uid), [sibling, common, sibling]);
  assert.deepEqual(result.surrounding.map(x => x.entry_uid), [common, sibling, edit]);
  assert.deepEqual(idx.traceFor({ ...scope, revId: 'a' }).pre_edit_decisions.map(x => x.entry_uid), [sibling, common]);
  db.exec("UPDATE studio_revs SET other=NULL WHERE id='a'");
  assert.deepEqual(idx.traceFor({ ...scope, revId: 'a' }).pre_edit_decisions.map(x => x.entry_uid), [common]);
});

test('reindex, label removal, reviewed files, detached runs and deleted entries are immediately visible', t => {
  const idx = fixture(t);
  const { db } = idx;
  const opt = { projectId: 'x' };
  const add = runId => idx.recordTurn({ ...opt, runId, requestText: '파란색 수정', answerText: 'ok', toolsText: 'tool output' });
  const first = add('one');
  const second = add('two');
  const find = query => idx.search({ ...opt, query });
  idx.pinEntry(first.entry_uid, { ...opt, reason: 'preserve' });
  assert.equal(find('pinned')[0].entry_uid, first.entry_uid);
  idx.pinEntry(first.entry_uid, { ...opt, pinned: false });
  assert.deepEqual(find('pinned'), []);
  db.prepare('INSERT INTO reviewed_changes VALUES(?,?,?,?,?)').run('one', 't', '[]', '[{"file":"review.md"}]', 'now');
  idx.pinEntry(first.entry_uid, { ...opt, label: 'reviewed' });
  assert.deepEqual(find('review.md')[0].files, ['review.md']);
  assert.match(find('파란')[0].summary, /review\.md/);
  assert.equal(idx.getEntry(first.entry_uid).tools_text, 'tool output');
  assert.equal('tools_text' in find('output')[0], false);
  db.exec("INSERT INTO detached_versions VALUES('one','t',NULL,'removed','now')");
  assert.throws(() => idx.getEntry(first.entry_uid));
  assert.deepEqual(find('파란색').map(x => x.entry_uid), [second.entry_uid]);
  assert.equal(idx.stats('x').pinned, 0);
  db.prepare('DELETE FROM context_archive WHERE entry_uid=?').run(second.entry_uid);
  assert.deepEqual(find('파란색'), []);
  assert.equal(idx.buildRecoveryPrompt({ ...opt, force: true }), null);
});

test('label reasons, token threshold and one-shot recovery retain their original semantics', t => {
  const idx = fixture(t);
  const requestText = '  결정 하나\r\n 결정 둘 \n반드시 유지';
  const labels = extractAutoLabels({ requestText, answerText: 'decision\nTODO fix', ok: false, toolsText: 'error details' });
  assert.deepEqual([...labels], [['constraint', '반드시 유지'], ['decision', '결정 하나'], ['bugfix', 'TODO fix'],
    ['todo', 'TODO fix'], ['error', 'error details']]);
  const scope = { projectId: 'x', agent: 'codex', sessionId: 's', convRoot: 'c' };
  const observe = usage => idx.observeUsage({ ...scope, usage });
  idx.recordTurn({ ...scope, requestText });
  assert.equal(observe({ input: 10000, cached: 10000, cache_write: 10000 }), null);
  assert.equal(observe({ input: 16500 }), null);
  assert.equal(observe({ cached: 30000 }), null);
  assert.equal(observe({ input: 16499 }).reason, 'token_drop');
  assert.equal(idx.buildRecoveryPrompt({ ...scope, maxChars: 1 }).charCount, 1);
  assert.match(idx.buildRecoveryPrompt({ ...scope, runId: 'r', toolHint: 'work_version' }).text, /work_version/);
  assert.equal(idx.buildRecoveryPrompt(scope), null);
});

test('long revision walks keep merge order, stop at cycles and enforce the task depth limit', t => {
  const idx = fixture(t);
  idx.db.exec(`
    CREATE TABLE studio_revs(id TEXT PRIMARY KEY, p TEXT, parent TEXT, other TEXT);
    CREATE TABLE studio_tasks(id TEXT PRIMARY KEY, p TEXT, parent TEXT);
    WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM n WHERE i<510)
    INSERT INTO studio_revs SELECT 'r'||i,'p','r'||max(0,i-1),NULL FROM n;
    INSERT INTO studio_tasks SELECT id,p,parent FROM studio_revs;
    INSERT INTO studio_revs VALUES('side','p','r1',NULL);
    UPDATE studio_revs SET other='side' WHERE id='r254';
  `);
  const revs = [...idx.ancestorRevisions('p', 'r510')];
  assert.equal(revs.length, 512);
  assert.deepEqual(revs.slice(256, 262), ['r254', 'r253', 'side', 'r1', 'r0', 'r252']);
  const add = taskId => idx.recordTurn({ projectId: 'p', taskId, requestText: taskId });
  add('r10');
  add('r11');
  const results = idx.search({ projectId: 'p', taskId: 'r510', scope: 'branch', tipRevId: 'r510' });
  assert.deepEqual(results.map(x => x.task_id), ['r11']);
});

test('summary handles long whitespace and Markdown runs without changing the archive', t => {
  const idx = fixture(t);
  const requestText = ' '.repeat(800) + 'hello  world';
  const answerText = '*'.repeat(800) + 'answer   ' + '가'.repeat(500);
  const row = idx.recordTurn({ projectId: 'p', requestText, answerText });
  assert.equal(row.summary, 'hello world → answer ' + '가'.repeat(113));
  assert.equal(idx.getEntry(row.entry_uid).answer_text, answerText);
});
