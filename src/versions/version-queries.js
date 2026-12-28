'use strict';

// Keep the guarded expressions identical in the index and the query. Invalid
// records must not block a schema upgrade or an older writer updating a row.
// Flag 10 accepts SQLite's JSON text syntax and strictly checks JSONB blobs.
const field = (column, name, fn = 'json_extract') =>
  `CASE WHEN json_valid(${column},10) THEN ${fn}(${column},'$.${name}') END`;
const root = field('initial', 'root');
const session = field('final', 'session');
const captureMode = field('initial', 'captureMode');
const agent = field('initial', 'agent');
const linkKeys = ['job', 'parentJob', 'reviewOf', 'teamRun', 'debate'].map(key => field('initial', key));
const request = field('initial', 'request');
const preview = `substr(${request},1,200)`;
const outcome = field('final', 'ok');
const listType = field('final', 'changes', 'json_type');
// Some older records may contain a JSON-encoded list. A broken string must
// never reach json_each, JSON.parse or an index expression.
const rawChanges = `json_extract(final,'$.changes')`;
const changeList = `CASE WHEN json_valid(final,10) THEN CASE json_type(final,'$.changes')
  WHEN 'array' THEN ${rawChanges}
  WHEN 'text' THEN CASE WHEN json_valid(${rawChanges}) THEN ${rawChanges} END END END`;
const count = `CASE WHEN json_valid(final,10) THEN CASE json_type(final,'$.changes')
  WHEN 'array' THEN json_array_length(final,'$.changes')
  WHEN 'text' THEN CASE WHEN json_valid(${rawChanges}) THEN json_array_length(${rawChanges}) END END END`;

// Keep small values in the index. Larger inputs must remain searchable
// in full, including multibyte text and embedded NULs.
const small = value => `CASE WHEN length(CAST(${value} AS BLOB))<=256 THEN ${value} END`;

// Two fresh connections can both try to switch out of rollback mode.
// SQLite can return SQLITE_BUSY immediately for this lock upgrade even
// with busy_timeout set. Only retry that pragma, before opening any tx.
function enableWal(db) {
  db.exec('PRAGMA busy_timeout=15000');
  const deadline = Date.now() + 15000;
  for (let wait = 5; ; wait = Math.min(100, wait * 2)) {
    try { db.exec('PRAGMA journal_mode=WAL'); return; }
    catch (error) {
      if ((error.errcode & 255) !== 5 || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

// Called under the existing BEGIN IMMEDIATE migration lock. SQLite stores the
// rowid last, so scanning the time indexes backwards also breaks ties newest first.
function initVersionQueries(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS runs_started ON runs(started);
    CREATE INDEX IF NOT EXISTS runs_list_preview ON runs(
      +started,${agent},${root},${session},${captureMode},${outcome},${count},${listType},${preview});
    CREATE INDEX IF NOT EXISTS runs_project_started ON runs(project,started);
    CREATE INDEX IF NOT EXISTS runs_agent_started ON runs(${agent},started);
    CREATE INDEX IF NOT EXISTS runs_agent_search ON runs(
      ${agent},+started,${count},id,project,folder,${small(request)},${small(changeList)});
    CREATE INDEX IF NOT EXISTS runs_root_links ON runs(${root},${linkKeys.join(',')},id);
    CREATE INDEX IF NOT EXISTS runs_session_history ON runs(
      ${session},${count},${root},${captureMode},id,project,folder,started) WHERE final IS NOT NULL;`);
}

// Only fixed query shapes are cached. Never retain a user's search or cache
// results across edits, reviews, detaches or writes by another connection.
const statements = new WeakMap();
function prepare(db, sql) {
  let cache = statements.get(db);
  if (!cache) statements.set(db, cache = new Map());
  if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
  return cache.get(sql);
}

// The view excludes detached versions. Join the review separately so that
// counting a run can use the indexed length without reading the snapshot.
const from = `FROM visible_work_runs r
  LEFT JOIN reviewed_changes review ON review.version=r.id
  LEFT JOIN registered_projects rp ON rp.project_id=r.project`;
const reviewed = (raw, corrected) => `CASE WHEN review.version IS NULL THEN ${raw}
  WHEN json_valid(review.changes) THEN ${corrected} END`;
const searchChanges = reviewed(`coalesce(${small(changeList)},${changeList})`, 'review.changes');
const changes = reviewed(changeList, 'review.changes');
// An empty array is already fully described by its indexed length and type.
// Always read corrected lists and legacy text encodings from their source.
const previewChanges = reviewed(`CASE WHEN ${listType}='array' AND ${count}=0
  THEN '[]' ELSE ${changeList} END`, 'review.changes');
const changeCount = reviewed(count, 'json_array_length(review.changes)');
const journal = `EXISTS(SELECT 1 FROM file_journal_turns t JOIN file_journal_entries e ON e.turn=t.id
  WHERE t.run=r.id AND e.source<>'gap' AND e.after_hash IS NOT e.before_hash)`;

// For a global text search, rule out runs with no files using only the
// history index. Narrower filters can check their candidates directly.
const mayHaveFiles = `(review.version IS NOT NULL OR r.rowid IN
  (SELECT rowid FROM runs WHERE final IS NOT NULL AND ${count}>0))`;

function listRuns(db, query, offset, agentFilter, changedOnly, project, fileJournal, after, tuples = false) {
  const filters = [], args = [];
  let skip = Math.max(0, Math.trunc(Number(offset) || 0));
  // Unary + preserves the timestamp value while selecting the expression
  // index. Agent searches have their own bounded search columns. Keep
  // the narrow time indexes for paging and plain agent/project filters.
  const showPreview = !skip && project === '' && agentFilter === '';
  const agentSearch = query !== '' && agentFilter !== '' && project === '';
  // Resolve the cursor on this connection, through the visibility view.
  // Deleting or detaching it restores the caller's original offset. No
  // search strings, marker rows or page keys are stored in the database.
  if (skip && typeof after === 'string' && after) {
    const anchor = prepare(db, 'SELECT started,rowid FROM visible_work_runs WHERE id=?').get(after);
    if (anchor) {
      filters.push('(r.started,r.rowid)<(?,?)');
      args.push(anchor.started, anchor.rowid);
      skip = 0;
    }
  }
  if (project !== '') { filters.push('r.project=?'); args.push(project); }
  if (agentFilter !== '') {
    // A narrow project is more selective than an agent. Unary + on this
    // expression (no SQLite type affinity) keeps the project/time plan
    // without a second sort, including databases without ANALYZE results.
    filters.push((project !== '' ? '+' : '') + agent + '=?');
    args.push(agentFilter);
  }
  if (changedOnly) filters.push(`(${changeCount}>0${fileJournal ? ' OR ' + journal : ''})`);
  if (query !== '') {
    const matchRequest = agentSearch ? `coalesce(${small(request)},${request})` : request;
    // The global preview already carries the count, so avoid building
    // a temporary set of every changed rowid on the first page.
    const candidates = showPreview ? `(review.version IS NOT NULL OR ${count}>0)` : mayHaveFiles;
    const files = filters.length ? '' : candidates + ' AND ';
    filters.push(`(instr(lower(coalesce(rp.name,r.folder)),lower(?))>0 OR instr(lower(${matchRequest}),lower(?))>0
      OR (${files}EXISTS(SELECT 1 FROM json_each(${agentSearch ? searchChanges : changes}) c
        WHERE c.type='object' AND instr(lower(json_extract(c.value,'$.file')),lower(?))>0)))`);
    args.push(query, query, query);
  }
  const stmt = prepare(db, `SELECT r.id,r.project,coalesce(rp.name,r.project) AS projectName,r.parent,r.started,r.folder,
    ${agent} agent,${root} root,${session} session,${captureMode} captureMode,
    ${preview} request,${outcome} ok,${showPreview ? previewChanges : changes} changes
    ${from} ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
    ORDER BY ${showPreview || agentSearch ? '+' : ''}r.started DESC,r.rowid DESC LIMIT 200 OFFSET ?`);
  // The page mapper builds the public object once, with the same field order.
  // Direct callers still get named rows, even when reusing this statement.
  stmt.setReturnArrays(tuples);
  return stmt.all(...args, skip);
}

function summaryRows(db, stream = false) {
  // Keep the session-ordered scan separate with LIMIT -1. Otherwise
  // ANALYZE can steer SQLite into reading every snapshot. Merge pending
  // reviews by rowid so the newest inserted folder still wins, even when
  // timestamps tie or arrive out of order. The streaming caller already
  // has the registered project names and can skip that join.
  const name = stream ? '' : 'coalesce(rp.name,r.project) AS projectName,';
  const rows = `SELECT +r.rowid AS ord,r.project,r.folder,${name}
    ${root} root,${session} session,${captureMode} captureMode,r.started ${from}`;
  const stmt = prepare(db, `SELECT * FROM (
    ${rows} WHERE r.final IS NOT NULL AND ${changeCount}>0
    ORDER BY ${session} LIMIT -1)
    UNION ALL
    ${rows} WHERE r.id IN (SELECT version FROM reviewed_changes) AND r.final IS NULL AND ${changeCount}>0
    ORDER BY ord DESC`);
  if (!stream) return stmt.all();
  // Stream tuples directly into the summary instead of retaining one
  // row object per changed run. This SQL has a separate statement key.
  stmt.setReturnArrays(true);
  return stmt.iterate();
}

function conversationRows(db, ids) {
  const jsonIds = JSON.stringify(ids);
  // A missing session already matches by root. IN removes duplicate rowids
  // before fetching the large records, including matches on both indexes.
  return prepare(db, `SELECT r.id AS version,r.project,r.folder,coalesce(rp.name,r.project) AS projectName,
    CASE WHEN rp.project_id IS NOT NULL THEN 1 ELSE 0 END AS registered,
    ${captureMode} captureMode,${field('initial', 'job')} jobId,${agent} agent,
    ${request} request,coalesce(${field('final', 'at')},r.started) ts,
    r.started,coalesce(${session},${root}) session_id,
    substr(${field('final', 'answer')},1,1600) answer,${changes} changes,
    CASE WHEN ${field('final', 'after.files', 'json_type')}='object'
      AND coalesce(${field('initial', 'base.skipped', 'json_array_length')},0)=0
      AND coalesce(${field('final', 'after.skipped', 'json_array_length')},0)=0 THEN 1 ELSE 0 END completeDiff,
    ${field('final', 'ok')} ok,${field('final', 'error')} error
    ${from} WHERE r.rowid IN (
      SELECT rowid FROM runs WHERE ${root} IN (SELECT value FROM json_each(?))
      UNION ALL
      SELECT rowid FROM runs WHERE final IS NOT NULL AND ${session} IN (SELECT value FROM json_each(?))
    ) ORDER BY r.rowid ASC`).all(jsonIds, jsonIds);
}

function changeFiles(changes) {
  if (!changes) return null;
  if (changes === '[]') return [];
  const items = JSON.parse(changes);
  return Array.isArray(items) ? items.map(c => c?.file) : null;
}

// Walk the compact relation keys in the root index. A run may have many
// overlapping relationships, so retrieve each matching row once in rowid
// order. Avoid decoding every unrelated before/after tree in the store.
function relatedRuns(db, id, initial) {
  const { job, parentJob, reviewOf, teamRun, debate, concurrent = [] } = initial;
  const [self, parent, review, team, discussion] = linkKeys;
  return prepare(db, `SELECT id,${agent} agent,substr(${request},1,120) request FROM runs
    WHERE rowid IN (SELECT rowid FROM runs INDEXED BY runs_root_links
      WHERE id<>? AND (${self} IN (?,?) OR ${parent}=? OR ${review}=?
        OR ${team}=? OR ${discussion}=? OR id IN (SELECT value FROM json_each(?))))
    ORDER BY rowid`).all(id, parentJob ?? null, reviewOf ?? null, job, job,
      teamRun ?? null, debate ?? null, JSON.stringify(concurrent));
}

module.exports = { relatedRuns, enableWal, initVersionQueries, listRuns, summaryRows, conversationRows, changeFiles };
