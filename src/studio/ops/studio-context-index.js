'use strict';
// Lossless Plaintext Context Archive, 3-Layer Linkage (conversation lineage + code revision + active decisions),
// Deterministic Zero-Token Auto/Manual Labeling, SQLite FTS5 Trigram Full-Text Index,
// and Compaction Detection + Recovery Index Injection.
const crypto = require('node:crypto');

const { makeSummary, extractFileMentions, extractAutoLabels, redactSecrets, verbatim } = require('./context-index-summary');
const { ContextSearch } = require('./context-index-search');
const recovery = require('./context-index-recovery');

function initContextView(db) {
  db.function('reviewed_context_summary', { deterministic: true }, (request, answer, changes) =>
    makeSummary(request, answer, JSON.parse(changes).map(c => c.file)));
  db.exec(`
  CREATE TEMP VIEW IF NOT EXISTS visible_context_archive AS
    SELECT a.id,a.entry_uid,a.project_id,a.conv_root,a.parent_conv,a.seq,a.run_id,a.task_id,a.rev_id,
      a.agent,a.created_at,a.request_text,a.answer_text,a.tools_text,
      CASE WHEN c.version IS NULL THEN a.summary ELSE
        reviewed_context_summary(a.request_text,a.answer_text,c.changes) END AS summary,
      CASE WHEN c.version IS NULL THEN a.files_json ELSE
        (SELECT json_group_array(DISTINCT file) FROM (
          SELECT json_extract(value,'$.file') AS file FROM json_each(c.changes)
          UNION ALL SELECT value FROM json_each(a.files_json)
        )) END AS files_json,
      a.active_decisions_json,a.pinned,a.superseded_by
    FROM context_archive a LEFT JOIN reviewed_changes c ON c.version=a.run_id
    WHERE NOT EXISTS (SELECT 1 FROM detached_versions d WHERE d.version=a.run_id);
  `);
}

class ContextIndex extends ContextSearch {
  constructor(db) {
    super(db);
    this.init();
  }

  init() {
    require('../../versions/version-corrections').initVersionCorrections(this.db);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS context_archive (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_uid TEXT UNIQUE NOT NULL,
        project_id TEXT NOT NULL,
        conv_root TEXT,
        parent_conv TEXT,
        seq INTEGER NOT NULL,
        run_id TEXT,
        task_id TEXT,
        rev_id TEXT,
        agent TEXT NOT NULL,
        created_at TEXT NOT NULL,
        request_text TEXT NOT NULL,
        answer_text TEXT NOT NULL,
        tools_text TEXT NOT NULL,
        summary TEXT NOT NULL,
        files_json TEXT NOT NULL,
        active_decisions_json TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        superseded_by TEXT
      );
      CREATE INDEX IF NOT EXISTS ctx_arch_proj ON context_archive(project_id, id DESC);
      CREATE INDEX IF NOT EXISTS ctx_arch_conv ON context_archive(project_id, conv_root, seq);
      CREATE INDEX IF NOT EXISTS ctx_arch_rev ON context_archive(project_id, rev_id);
      CREATE INDEX IF NOT EXISTS ctx_arch_task ON context_archive(project_id, task_id);
      CREATE INDEX IF NOT EXISTS ctx_arch_run ON context_archive(run_id);

      CREATE TABLE IF NOT EXISTS context_supersessions (
        older TEXT NOT NULL, newer TEXT NOT NULL, PRIMARY KEY(older, newer)
      );


      CREATE TABLE IF NOT EXISTS context_labels (
        entry_id INTEGER NOT NULL,
        label TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'auto',
        PRIMARY KEY (entry_id, label)
      );
      CREATE INDEX IF NOT EXISTS ctx_labels_label ON context_labels(label, entry_id DESC);

      CREATE VIRTUAL TABLE IF NOT EXISTS context_fts USING fts5(
        entry_id UNINDEXED,
        project_id UNINDEXED,
        conv_root UNINDEXED,
        labels,
        files,
        summary,
        content,
        tokenize='trigram'
      );

      CREATE TABLE IF NOT EXISTS context_compactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL,
        conv_root TEXT,
        session_id TEXT,
        agent TEXT,
        detected_at TEXT NOT NULL,
        reason TEXT NOT NULL,
        last_input_tokens INTEGER,
        new_input_tokens INTEGER,
        recovered_turn_run TEXT,
        injected_at TEXT
      );
      CREATE INDEX IF NOT EXISTS ctx_comp_pending ON context_compactions(project_id, recovered_turn_run, id DESC);

      CREATE TABLE IF NOT EXISTS context_token_track (
        session_key TEXT PRIMARY KEY,
        project_id TEXT,
        conv_root TEXT,
        last_input_tokens INTEGER NOT NULL,
        turns INTEGER NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT OR IGNORE INTO context_supersessions(older, newer)
        SELECT a.entry_uid, n.entry_uid FROM context_archive a
        JOIN context_archive n ON n.entry_uid = a.superseded_by AND n.project_id = a.project_id;
      UPDATE context_archive SET pinned=1 WHERE pinned=0 AND superseded_by IS NOT NULL
        AND EXISTS(SELECT 1 FROM context_labels l WHERE l.entry_id=context_archive.id AND l.label='pinned');
    `);
    initContextView(this.db);
  }

  recordTurn({
    projectId,
    convRoot = null,
    parentConv = null,
    runId = null,
    taskId = null,
    revId = null,
    parentRevId = null,
    agent = 'codex',
    requestText = '',
    answerText = '',
    toolsText = '',
    changedFiles = [],
    ok = true,
    extraLabels = [],
    pinned = false
  }) {
    if (!projectId) throw Error('projectId가 필요합니다.');
    const convKey = convRoot || '__project__';
    const nextSeq = (this._statement('SELECT COALESCE(MAX(seq), 0) AS n FROM context_archive WHERE project_id=? AND conv_root=?').get(projectId, convKey)?.n || 0) + 1;

    const req = verbatim(requestText || '').text;
    const ans = verbatim(answerText || '').text;
    const tls = verbatim(toolsText || '').text;
    const changed = Array.isArray(changedFiles) ? changedFiles.map(f => verbatim(f).text) : [];
    const mentioned = extractFileMentions(req + '\n' + ans);
    const allFiles = [...new Set([...changed, ...mentioned])];

    // Snapshot currently active pre-edit decisions & constraints on THIS branch lineage BEFORE inserting this turn
    const active = this._decisionRows({
      projectId,
      convRoot: convKey,
      taskId: taskId || null,
      tipRevId: revId || parentRevId || null,
      files: allFiles,
      limit: 25
    }, null, true);
    const activeIds = active.map(x => x.entry_uid);

    const autoMap = extractAutoLabels({ requestText: req, answerText: ans, toolsText: tls, changedFiles: changed, ok });
    for (const item of extraLabels || []) {
      if (typeof item === 'string' && item.trim()) autoMap.set(verbatim(item.trim()).text.toLowerCase(), req.slice(0, 180) || ans.slice(0, 180));
      else if (item && item.label) autoMap.set(verbatim(String(item.label).trim()).text.toLowerCase(), verbatim(String(item.reason || req.slice(0, 180) || ans.slice(0, 180))).text);
    }
    if (pinned) autoMap.set('pinned', req.slice(0, 180) || ans.slice(0, 180));

    const summary = makeSummary(req, ans, changed);
    const uid = crypto.randomUUID();
    const now = new Date().toISOString();

    const info = this._statement(`
      INSERT INTO context_archive(entry_uid, project_id, conv_root, parent_conv, seq, run_id, task_id, rev_id, agent, created_at, request_text, answer_text, tools_text, summary, files_json, active_decisions_json, pinned, superseded_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)
    `).run(uid, projectId, convKey, parentConv || null, nextSeq, runId || null, taskId || null, revId || null, agent, now, req, ans, tls, summary, JSON.stringify(allFiles), JSON.stringify(activeIds), pinned ? 1 : 0);

    const entryId = Number(info.lastInsertRowid);
    const insLbl = this._statement('INSERT OR REPLACE INTO context_labels(entry_id, label, reason, source) VALUES(?,?,?,?)');
    for (const [lbl, reason] of autoMap.entries()) {
      insLbl.run(entryId, lbl, reason, lbl === 'pinned' ? 'user' : 'auto');
    }

    const labels = [...autoMap.keys()];
    const labelStr = labels.join(' ');
    const filesStr = allFiles.join(' ');
    const fullContent = [req, ans, tls].filter(Boolean).join('\n\n');
    this._statement('INSERT INTO context_fts(entry_id, project_id, conv_root, labels, files, summary, content) VALUES(?,?,?,?,?,?,?)')
      .run(entryId, projectId, convKey, labelStr, filesStr, summary, fullContent);

    return {
      id: entryId,
      entry_uid: uid,
      project_id: projectId,
      conv_root: convKey,
      seq: nextSeq,
      task_id: taskId || null,
      rev_id: revId || null,
      labels,
      files: allFiles,
      active_decisions: activeIds,
      summary
    };
  }

  // Record non-AI Studio actions (manual web edits, conflict resolution, merge commits, review decisions, checkpoints, WebDAV/Git imports)
  recordStudioEvent({
    projectId,
    taskId = null,
    revId = null,
    parentRevId = null,
    actor = 'user',
    title = '',
    detail = '',
    changedFiles = [],
    extraLabels = [],
    ok = true
  }) {
    if (!projectId) return null;
    return this.recordTurn({
      projectId,
      convRoot: taskId ? 'studio-task:' + taskId : 'studio-main',
      taskId: taskId || null,
      revId: revId || null,
      parentRevId: parentRevId || null,
      agent: actor || 'user',
      requestText: verbatim(title).text.slice(0, 600),
      answerText: verbatim(detail).text.slice(0, 8000),
      toolsText: '',
      changedFiles: Array.isArray(changedFiles) ? changedFiles : [],
      ok,
      extraLabels
    });
  }

  // Update rev_id on an existing archive entry (e.g., when a Studio revision is captured right after run finishes)
  attachRevision(runId, revId, taskId = null) {
    if (!runId || !revId) return;
    this._statement('UPDATE context_archive SET rev_id=?, task_id=COALESCE(?, task_id) WHERE run_id=?').run(revId, taskId, runId);
  }

  pinEntry(entryUid, { projectId, pinned = true, label = null, reason = '', source = 'user' } = {}) {
    const row = this._statement('SELECT id, project_id, summary FROM visible_context_archive WHERE entry_uid=?').get(entryUid);
    if (!row || (projectId != null && row.project_id !== projectId)) throw Error('컨텍스트 항목을 찾을 수 없습니다: ' + entryUid);
    const safeReason = verbatim(reason || row.summary).text;
    this._statement('UPDATE context_archive SET pinned=? WHERE id=?').run(pinned ? 1 : 0, row.id);
    if (pinned) {
      this._statement('INSERT OR REPLACE INTO context_labels(entry_id, label, reason, source) VALUES(?,?,?,?)')
        .run(row.id, 'pinned', safeReason, source);
    } else {
      this._statement("DELETE FROM context_labels WHERE entry_id=? AND label='pinned'").run(row.id);
    }
    if (label && /^[a-zA-Z0-9_가-힣-]{1,40}$/.test(label)) {
      this._statement('INSERT OR REPLACE INTO context_labels(entry_id, label, reason, source) VALUES(?,?,?,?)')
        .run(row.id, label.toLowerCase(), safeReason, source);
    }
    this._reindexEntry(row.id);
    return this.getEntry(entryUid, { projectId });
  }

  supersede(oldUid, newUid, { projectId = null, taskId = null, tipRevId = null } = {}) {
    this.db.exec('SAVEPOINT ctx_supersede');
    try {
      const lookup = this._statement('SELECT project_id, task_id, rev_id FROM visible_context_archive WHERE entry_uid=?');
      const a = lookup.get(oldUid);
      const b = lookup.get(newUid);
      if (!a || !b || a.project_id !== b.project_id || (projectId && a.project_id !== projectId)) {
        throw Error('같은 프로젝트에 속한 두 컨텍스트 항목을 지정하세요.');
      }
      if (taskId && !tipRevId) throw Error('분기 리비전이 필요합니다.');
      if (tipRevId) {
        const lineage = this._branchLineage(a.project_id, tipRevId, taskId);
        if (![a,b].every(row => this._entryVisibleInBranch(row, lineage))) throw Error('현재 분기 범위 밖의 항목입니다.');
      }
      const cycle = this._statement(`
        WITH RECURSIVE successors(uid) AS (
          SELECT ? UNION SELECT e.newer FROM context_supersessions e JOIN successors s ON s.uid = e.older
        )
        SELECT 1 FROM successors WHERE uid=? LIMIT 1
      `).get(newUid, oldUid);
      if (cycle) throw Error('컨텍스트 대체 이력에 순환이 생깁니다.');
      this._statement('INSERT OR IGNORE INTO context_supersessions(older,newer) VALUES(?,?)').run(oldUid, newUid);
      this._statement('UPDATE context_archive SET superseded_by=? WHERE entry_uid=?').run(newUid, oldUid);
      this.db.exec('RELEASE ctx_supersede');
      return { ok: true, superseded: oldUid, by: newUid };
    } catch (err) {
      this.db.exec('ROLLBACK TO ctx_supersede; RELEASE ctx_supersede');
      throw err;
    }
  }

  _reindexEntry(entryId) {
    const row = this._statement('SELECT project_id, conv_root, files_json, request_text, answer_text, tools_text, summary FROM visible_context_archive WHERE id=?').get(entryId);
    if (!row) return;
    const labels = this._statement('SELECT label FROM context_labels WHERE entry_id=?').all(entryId).map(x => x.label).join(' ');
    const files = JSON.parse(row.files_json || '[]').join(' ');
    const content = [row.request_text, row.answer_text, row.tools_text].filter(Boolean).join('\n\n');
    this._statement('DELETE FROM context_fts WHERE entry_id=?').run(entryId);
    this._statement('INSERT INTO context_fts(entry_id, project_id, conv_root, labels, files, summary, content) VALUES(?,?,?,?,?,?,?)')
      .run(entryId, row.project_id, row.conv_root, labels, files, row.summary, content);
  }

  observeUsage(options) { return recovery.observeUsage(this, options); }
  markCompaction(options) { return recovery.markCompaction(this, options); }
  pendingCompaction(options) { return recovery.pendingCompaction(this, options); }
  buildRecoveryPrompt(options) { return recovery.buildRecoveryPrompt(this, options); }

  stats(projectId = null) {
    const { total, pinned } = this._statement(`
      SELECT count(*) AS total, count(*) FILTER (WHERE pinned=1) AS pinned
      FROM visible_context_archive ${projectId ? 'WHERE project_id=?' : ''}
    `).get(...(projectId ? [projectId] : []));
    const labelCounts = projectId
      ? this._statement('SELECT cl.label, count(*) n FROM context_labels cl JOIN visible_context_archive a ON a.id=cl.entry_id WHERE a.project_id=? GROUP BY cl.label ORDER BY n DESC').all(projectId)
      : this._statement('SELECT cl.label, count(*) n FROM context_labels cl JOIN visible_context_archive a ON a.id=cl.entry_id GROUP BY cl.label ORDER BY n DESC').all();
    const compactions = projectId
      ? this._statement('SELECT * FROM context_compactions WHERE project_id=? ORDER BY id DESC LIMIT 10').all(projectId)
      : this._statement('SELECT * FROM context_compactions ORDER BY id DESC LIMIT 10').all();
    return { total, pinned, labels: labelCounts, compactions };
  }
}

module.exports = { ContextIndex, initContextView, extractFileMentions, extractAutoLabels, redactSecrets };
