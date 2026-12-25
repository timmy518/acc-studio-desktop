'use strict';
// Lossless Plaintext Context Archive, 3-Layer Linkage (conversation lineage + code revision + active decisions),
// Deterministic Zero-Token Auto/Manual Labeling, SQLite FTS5 Trigram Full-Text Index,
// and Compaction Detection + Recovery Index Injection.
const crypto = require('node:crypto');

const REDACT_RULES = [
  { tag: 'PRIVATE_KEY', re: /-----BEGIN ((?:(?:ENCRYPTED|RSA|EC|DSA|OPENSSH) )?PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----[\s\S]*?(?:-----END \1-----|$)/g },
  { tag: 'AWS_KEY', re: /\bAKIA[0-9A-Z]{16,20}\b/g },
  { tag: 'GITHUB_TOKEN', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { tag: 'API_KEY', re: /\bsk-(?:ant-api\d\d-|proj-)?[A-Za-z0-9_-]{24,}\b/g },
  { tag: 'GOOGLE_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { tag: 'TOKEN', re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b|\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g },
  { tag: 'JWT', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g }
];

const BEARER_RE = /(\bBearer\s+)([A-Za-z0-9._~+/=-]{20,})/gi;
const ENV_SECRET_RE = /((?:^|[\s,{'"\x60])(?:[A-Z0-9_]*?(?:API_KEY|APIKEY|SECRET_KEY|SECRET|PASSWORD|PASSWD|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_KEY|CLIENT_SECRET|WEBHOOK_SECRET|DATABASE_URL|DB_PASS))['"]?\s*[:=]\s*)(?:"((?:\\.|[^"\\])*)(?:"|$)|'((?:\\.|[^'\\])*)(?:'|$)|([^\s'",}\x60]+))/gi;
const PLACEHOLDER_RE = /^(?:\[REDACTED(?::[A-Z_]+)?\]|<[^>]+>|\*{4,}|\.{3,})$/i;

function redactSecrets(input) {
  let text = String(input || '');
  let count = 0;
  for (const rule of REDACT_RULES) {
    text = text.replace(rule.re, () => { count++; return `[REDACTED:${rule.tag}]`; });
  }
  text = text.replace(BEARER_RE, (full, prefix, val) => {
    if (PLACEHOLDER_RE.test(val)) return full;
    count++;
    return `${prefix}[REDACTED:BEARER]`;
  });
  text = text.replace(ENV_SECRET_RE, (full, prefix, doubleQuoted, singleQuoted, bare) => {
    const value = doubleQuoted ?? singleQuoted ?? bare;
    if (!value || PLACEHOLDER_RE.test(value)) return full;
    count++;
    const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : '';
    return prefix + quote + '[REDACTED:ENV_SECRET]' + quote;
  });
  return { text, count };
}
// The archive keeps what was written as it was (the user's decision, 2026-12-08: the CLIs keep the same text in their own
// session files). redactSecrets stays available for the places that still want it.
const verbatim = s => ({ text: String(s == null ? '' : s), count: 0 });

const AUTO_LABEL_RULES = [
  {
    label: 'constraint',
    re: /(?:절대|금지|하면\s*안|안\s*돼|안\s*됨|건드리지|수정하지\s*마|올리지\s*마|제외해|반드시|필수|유지해야|바꾸면\s*안|must\s+not|never\s+|do\s+not\s+|don't\s+|forbidden|constraint|prohibited)/i
  },
  {
    label: 'decision',
    re: /(?:결정|합의|채택|방식으로|구조로|기준으로|로\s*정하|로\s*가자|선택했|확정|decided|agreed|chosen|architecture\s+decision|we\s+will\s+use)/i
  },
  {
    label: 'bugfix',
    re: /(?:버그|오류|에러|실패|원인|고쳤|수정했|해결했|충돌|회귀|TypeError|AssertionError|EPERM|ENOENT|bug|fix(?:ed)?|root\s+cause|regression)/i
  },
  {
    label: 'requirement',
    re: /(?:요구사항|기능|구현해|만들어|충족|추가해|지원해야|가능하게|requirement|feature|implement|must\s+support)/i
  },
  {
    label: 'todo',
    re: /(?:남은\s*(?:일|과제|단계)|추후|나중에|미완료|TODO|FIXME|해야\s*할|다음\s*단계|follow[- ]?up|remaining)/i
  }
];

const FILE_MENTION_RE = /(?:^|[\s(`'"[\]/\\])([A-Za-z0-9_가-힣.-]+(?:\/[A-Za-z0-9_가-힣.-]+)*\.(?:js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|kt|cs|c|cc|cpp|h|hpp|sql|json|md|html|css|yml|yaml|toml|sh|ps1|cmd|sqlite|db|csv|parquet))\b/g;

function extractFileMentions(text) {
  const out = new Set();
  const s = String(text || '');
  FILE_MENTION_RE.lastIndex = 0;
  let m;
  while ((m = FILE_MENTION_RE.exec(s)) !== null) {
    const f = m[1].replace(/^\.\//, '');
    if (f.length >= 3 && f.length <= 180 && !/^v?\d+\.\d+/.test(f)) out.add(f);
    if (out.size >= 40) break;
  }
  return [...out];
}

function firstMatchingLine(text, re) {
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.length < 3) continue;
    if (re.test(line)) return line.slice(0, 220);
  }
  return '';
}

function makeSummary(requestText, answerText, changedFiles) {
  const req = String(requestText || '').replace(/\s+/g, ' ').trim().slice(0, 110);
  const ans = String(answerText || '').replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const filesPart = changedFiles && changedFiles.length ? ` [수정: ${changedFiles.slice(0, 4).join(', ')}${changedFiles.length > 4 ? ` 외 ${changedFiles.length - 4}` : ''}]` : '';
  return `${req}${filesPart}${ans ? ' → ' + ans : ''}`.slice(0, 280);
}

function extractAutoLabels({ requestText, answerText, toolsText, changedFiles, ok }) {
  const combined = `${requestText || ''}\n${answerText || ''}`;
  const labels = new Map();
  for (const rule of AUTO_LABEL_RULES) {
    const line = firstMatchingLine(requestText, rule.re) || firstMatchingLine(answerText, rule.re);
    if (line) labels.set(rule.label, line);
  }
  if (changedFiles && changedFiles.length) {
    labels.set('code_change', `변경 파일 ${changedFiles.length}개: ${changedFiles.slice(0, 8).join(', ')}`);
  }
  if (ok === false) {
    const errLine = firstMatchingLine(toolsText || answerText || '', /error|실패|오류|중단|exception/i) || '실행 실패·중단';
    labels.set('error', errLine);
  }
  return labels;
}

// Rank scoped entries before LIMIT so earlier decisions about active files surface.
function fileRanking(files) {
  const normalized = [...new Set((Array.isArray(files) ? files : []).map(f =>
    String(f).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase()))];
  if (!normalized.length) return { sql: '0.0', args: [] };
  return {
    sql: "EXISTS (SELECT 1 FROM json_each(a.files_json) af WHERE lower(replace(af.value, char(92), '/')) IN (SELECT value FROM json_each(?)))",
    args: [JSON.stringify(normalized)]
  };
}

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

class ContextIndex {
  constructor(db) {
    this.db = db;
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

  _hasTable(name) {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  }

  // Walk studio_revs DAG backwards (parent + merge other) to compute exact ancestor revision set
  ancestorRevisions(projectId, tipRevId) {
    const set = new Set();
    if (!projectId || !tipRevId) return set;
    set.add(tipRevId);
    if (!this._hasTable('studio_revs')) return set;
    const stmt = this.db.prepare('SELECT parent, other FROM studio_revs WHERE p=? AND id=?');
    const stack = [tipRevId];
    while (stack.length && set.size < 20000) {
      const id = stack.pop();
      const row = stmt.get(projectId, id);
      if (!row) continue;
      if (row.parent && !set.has(row.parent)) { set.add(row.parent); stack.push(row.parent); }
      if (row.other && !set.has(row.other)) { set.add(row.other); stack.push(row.other); }
    }
    return set;
  }

  // Compute both ancestor revisions AND tasks belonging to this branch lineage (current task, parent tasks, and merged tasks)
  _branchLineage(projectId, tipRevId, taskId = null) {
    const revSet = this.ancestorRevisions(projectId, tipRevId);
    const taskSet = new Set();
    if (taskId) taskSet.add(taskId);
    if (projectId && taskId && this._hasTable('studio_tasks')) {
      const tStmt = this.db.prepare('SELECT parent FROM studio_tasks WHERE p=? AND id=?');
      let cur = taskId;
      const seen = new Set([cur]);
      while (cur && seen.size < 500) {
        const row = tStmt.get(projectId, cur);
        if (!row || !row.parent || seen.has(row.parent)) break;
        seen.add(row.parent);
        taskSet.add(row.parent);
        cur = row.parent;
      }
    }
    if (projectId && revSet.size && this._hasTable('studio_ops')) {
      const revJson = JSON.stringify([...revSet]);
      // Include any task that actually authored a revision in revSet (exclude passive fork/undo/archive ops on shared bases)
      const opRows = this.db.prepare(`
        SELECT DISTINCT ref FROM studio_ops
        WHERE p = ? AND ref <> 'main'
          AND after IN (SELECT value FROM json_each(?))
          AND before IS NOT NULL AND after <> before
          AND kind NOT IN ('fork', 'archive', 'undo', 'op-restore')
          AND kind NOT LIKE 'undo-%'
      `).all(projectId, revJson);
      for (const r of opRows) taskSet.add(r.ref);

      if (this._hasTable('studio_revs')) {
        // Also include tasks whose from-record forked tip was merged directly via studio_revs.other
        const mergedForks = this.db.prepare(`
          SELECT DISTINCT o.ref
          FROM studio_revs r
          JOIN studio_ops o ON o.p = r.p AND o.after = r.other AND o.ref <> 'main' AND o.kind = 'fork'
          WHERE r.p = ? AND r.other IS NOT NULL AND r.id IN (SELECT value FROM json_each(?))
        `).all(projectId, revJson);
        for (const r of mergedForks) taskSet.add(r.ref);
      }
    }
    return { revSet, taskSet, revIds: [...revSet], taskIds: [...taskSet] };
  }

  _branchFilterSql(alias, projectId, tipRevId, taskId = null, lineage = null) {
    if (!tipRevId || !projectId) return null;
    const lin = lineage || this._branchLineage(projectId, tipRevId, taskId);
    const revJson = JSON.stringify(lin.revIds);
    const taskJson = JSON.stringify(lin.taskIds);
    const sql = `(
      (${alias}.rev_id IS NOT NULL
        AND ${alias}.rev_id IN (SELECT value FROM json_each(?))
        AND (${alias}.task_id IS NULL OR ${alias}.task_id IN (SELECT value FROM json_each(?))))
      OR
      (${alias}.rev_id IS NULL
        AND (${alias}.task_id IS NULL OR ${alias}.task_id IN (SELECT value FROM json_each(?))))
    )`;
    return { sql, params: [revJson, taskJson, taskJson], lineage: lin };
  }

  _entryVisibleInBranch(row, lineage) {
    if (!lineage) return true;
    if (row.rev_id) {
      if (!lineage.revSet.has(row.rev_id)) return false;
      return !row.task_id || lineage.taskSet.has(row.task_id);
    }
    return !row.task_id || lineage.taskSet.has(row.task_id);
  }

  // Active pinned / constraint / decision entries currently in force for this branch lineage (or conversation & project)
  activeDecisions({ projectId, convRoot = null, taskId = null, tipRevId = null, files = [], limit = 20 }) {
    const maxN = Math.min(Math.max(Number(limit) || 20, 1), 60);
    const rank = fileRanking(files);
    let rows;
    if (tipRevId && projectId) {
      const lin = this._branchLineage(projectId, tipRevId, taskId);
      const bf = this._branchFilterSql('a', projectId, tipRevId, taskId, lin);
      const supBf = this._branchFilterSql('sup', projectId, tipRevId, taskId, lin);
      rows = this.db.prepare(`
        SELECT DISTINCT a.id, a.entry_uid, a.conv_root, a.seq, a.task_id, a.rev_id, a.agent, a.created_at, a.summary, a.files_json, a.pinned, ${rank.sql} AS file_match
        FROM visible_context_archive a
        LEFT JOIN context_labels l ON l.entry_id = a.id
        WHERE a.project_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM context_supersessions e JOIN visible_context_archive sup ON sup.entry_uid = e.newer
            WHERE e.older = a.entry_uid AND ${supBf.sql}
          )
          AND (a.pinned = 1 OR l.label IN ('constraint', 'decision'))
          AND ${bf.sql}
        ORDER BY a.pinned DESC, file_match DESC, a.id DESC
        LIMIT ?
      `).all(...rank.args, projectId, ...supBf.params, ...bf.params, maxN);
    } else {
      rows = this.db.prepare(`
        SELECT DISTINCT a.id, a.entry_uid, a.conv_root, a.seq, a.task_id, a.rev_id, a.agent, a.created_at, a.summary, a.files_json, a.pinned, ${rank.sql} AS file_match
        FROM visible_context_archive a
        LEFT JOIN context_labels l ON l.entry_id = a.id
        WHERE a.project_id = ?
          AND a.superseded_by IS NULL
          AND (a.pinned = 1 OR l.label IN ('constraint', 'decision'))
          AND (? IS NULL OR a.conv_root = ? OR a.pinned = 1 OR l.label = 'constraint')
        ORDER BY a.pinned DESC, file_match DESC, a.id DESC
        LIMIT ?
      `).all(...rank.args, projectId, convRoot || null, convRoot || null, maxN);
    }

    return rows.map(r => {
      const lbls = this.db.prepare('SELECT label, reason, source FROM context_labels WHERE entry_id=?').all(r.id);
      const rFiles = JSON.parse(r.files_json || '[]');
      const fileMatch = !!r.file_match;
      const keyReason = lbls.find(x => x.label === 'pinned')?.reason || lbls.find(x => x.label === 'constraint' || x.label === 'decision' || x.label === 'pinned')?.reason || r.summary;
      return {
        entry_uid: r.entry_uid,
        conv_root: r.conv_root,
        seq: r.seq,
        task_id: r.task_id || null,
        rev_id: r.rev_id,
        agent: r.agent,
        created_at: r.created_at,
        pinned: !!r.pinned,
        fileMatch,
        labels: lbls.map(x => x.label),
        reason: keyReason,
        summary: r.summary,
        files: rFiles
      };
    });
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
    const nextSeq = (this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM context_archive WHERE project_id=? AND conv_root=?').get(projectId, convKey)?.n || 0) + 1;

    const reqRed = verbatim(requestText || '');
    const ansRed = verbatim(answerText || '');
    const tlsRed = verbatim(toolsText || '');
    const req = reqRed.text;
    const ans = ansRed.text;
    const tls = tlsRed.text;
    const changed = Array.isArray(changedFiles) ? changedFiles.map(f => verbatim(f).text) : [];
    const mentioned = extractFileMentions(req + '\n' + ans);
    const allFiles = [...new Set([...changed, ...mentioned])];

    // Snapshot currently active pre-edit decisions & constraints on THIS branch lineage BEFORE inserting this turn
    const active = this.activeDecisions({
      projectId,
      convRoot: convKey,
      taskId: taskId || null,
      tipRevId: revId || parentRevId || null,
      files: allFiles,
      limit: 25
    });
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

    const info = this.db.prepare(`
      INSERT INTO context_archive(entry_uid, project_id, conv_root, parent_conv, seq, run_id, task_id, rev_id, agent, created_at, request_text, answer_text, tools_text, summary, files_json, active_decisions_json, pinned, superseded_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)
    `).run(uid, projectId, convKey, parentConv || null, nextSeq, runId || null, taskId || null, revId || null, agent, now, req, ans, tls, summary, JSON.stringify(allFiles), JSON.stringify(activeIds), pinned ? 1 : 0);

    const entryId = Number(info.lastInsertRowid);
    const insLbl = this.db.prepare('INSERT OR REPLACE INTO context_labels(entry_id, label, reason, source) VALUES(?,?,?,?)');
    for (const [lbl, reason] of autoMap.entries()) {
      insLbl.run(entryId, lbl, reason, lbl === 'pinned' ? 'user' : 'auto');
    }

    const labelStr = [...autoMap.keys()].join(' ');
    const filesStr = allFiles.join(' ');
    const fullContent = [req, ans, tls].filter(Boolean).join('\n\n');
    this.db.prepare('INSERT INTO context_fts(entry_id, project_id, conv_root, labels, files, summary, content) VALUES(?,?,?,?,?,?,?)')
      .run(entryId, projectId, convKey, labelStr, filesStr, summary, fullContent);

    return {
      id: entryId,
      entry_uid: uid,
      project_id: projectId,
      conv_root: convKey,
      seq: nextSeq,
      task_id: taskId || null,
      rev_id: revId || null,
      labels: [...autoMap.keys()],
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
    this.db.prepare('UPDATE context_archive SET rev_id=?, task_id=COALESCE(?, task_id) WHERE run_id=?').run(revId, taskId, runId);
  }

  pinEntry(entryUid, { projectId, pinned = true, label = null, reason = '', source = 'user' } = {}) {
    const row = this.db.prepare('SELECT * FROM visible_context_archive WHERE entry_uid=?').get(entryUid);
    if (!row || (projectId != null && row.project_id !== projectId)) throw Error('컨텍스트 항목을 찾을 수 없습니다: ' + entryUid);
    const safeReason = verbatim(reason || row.summary).text;
    this.db.prepare('UPDATE context_archive SET pinned=? WHERE id=?').run(pinned ? 1 : 0, row.id);
    if (pinned) {
      this.db.prepare('INSERT OR REPLACE INTO context_labels(entry_id, label, reason, source) VALUES(?,?,?,?)')
        .run(row.id, 'pinned', safeReason, source);
    } else {
      this.db.prepare("DELETE FROM context_labels WHERE entry_id=? AND label='pinned'").run(row.id);
    }
    if (label && /^[a-zA-Z0-9_가-힣-]{1,40}$/.test(label)) {
      this.db.prepare('INSERT OR REPLACE INTO context_labels(entry_id, label, reason, source) VALUES(?,?,?,?)')
        .run(row.id, label.toLowerCase(), safeReason, source);
    }
    this._reindexEntry(row.id);
    return this.getEntry(entryUid, { projectId });
  }

  supersede(oldUid, newUid, { projectId = null, taskId = null, tipRevId = null } = {}) {
    this.db.exec('SAVEPOINT ctx_supersede');
    try {
      const lookup = this.db.prepare('SELECT project_id, task_id, rev_id FROM visible_context_archive WHERE entry_uid=?');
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
      const cycle = this.db.prepare(`
        WITH RECURSIVE successors(uid) AS (
          SELECT ? UNION SELECT e.newer FROM context_supersessions e JOIN successors s ON s.uid = e.older
        )
        SELECT 1 FROM successors WHERE uid=? LIMIT 1
      `).get(newUid, oldUid);
      if (cycle) throw Error('컨텍스트 대체 이력에 순환이 생깁니다.');
      this.db.prepare('INSERT OR IGNORE INTO context_supersessions(older,newer) VALUES(?,?)').run(oldUid, newUid);
      this.db.prepare('UPDATE context_archive SET superseded_by=? WHERE entry_uid=?').run(newUid, oldUid);
      this.db.exec('RELEASE ctx_supersede');
      return { ok: true, superseded: oldUid, by: newUid };
    } catch (err) {
      this.db.exec('ROLLBACK TO ctx_supersede; RELEASE ctx_supersede');
      throw err;
    }
  }

  _reindexEntry(entryId) {
    const row = this.db.prepare('SELECT * FROM visible_context_archive WHERE id=?').get(entryId);
    if (!row) return;
    const labels = this.db.prepare('SELECT label FROM context_labels WHERE entry_id=?').all(entryId).map(x => x.label).join(' ');
    const files = JSON.parse(row.files_json || '[]').join(' ');
    const content = [row.request_text, row.answer_text, row.tools_text].filter(Boolean).join('\n\n');
    this.db.prepare('DELETE FROM context_fts WHERE entry_id=?').run(entryId);
    this.db.prepare('INSERT INTO context_fts(entry_id, project_id, conv_root, labels, files, summary, content) VALUES(?,?,?,?,?,?,?)')
      .run(entryId, row.project_id, row.conv_root, labels, files, row.summary, content);
  }

  _formatRow(r, snippet = null, full = false) {
    const lbls = this.db.prepare('SELECT label, reason, source FROM context_labels WHERE entry_id=?').all(r.id);
    const out = {
      id: r.id,
      entry_uid: r.entry_uid,
      project_id: r.project_id,
      conv_root: r.conv_root,
      parent_conv: r.parent_conv,
      seq: r.seq,
      run_id: r.run_id,
      task_id: r.task_id,
      rev_id: r.rev_id,
      agent: r.agent,
      created_at: r.created_at,
      pinned: !!r.pinned,
      superseded_by: r.superseded_by || null,
      labels: lbls,
      files: JSON.parse(r.files_json || '[]'),
      active_decisions: JSON.parse(r.active_decisions_json || '[]'),
      summary: r.summary,
      ...(snippet !== null ? { snippet } : {})
    };
    if (full) {
      out.request_text = r.request_text;
      out.answer_text = r.answer_text;
      out.tools_text = r.tools_text;
    }
    return out;
  }

  // Full-text (FTS5 trigram + short-token fallback), label, file, revision, branch/conversation/project search
  search({ projectId = null, convRoot = null, scope = 'project', taskId = null, tipRevId = null, query = '', label = '', file = '', revId = '', pinnedOnly = false, limit = 15, preferredFiles = [] } = {}) {
    const maxN = Math.min(Math.max(Number(limit) || 15, 1), 100);
    const q = String(query || '').trim();
    const rank = fileRanking(preferredFiles);
    const where = [];
    const params = [];

    if (projectId) { where.push('a.project_id = ?'); params.push(projectId); }
    if (scope === 'branch' && tipRevId && projectId) {
      const bf = this._branchFilterSql('a', projectId, tipRevId, taskId);
      if (bf) { where.push(bf.sql); params.push(...bf.params); }
    } else if (scope === 'conversation' && convRoot) {
      where.push('a.conv_root = ?');
      params.push(convRoot);
    }
    if (revId) { where.push('a.rev_id = ?'); params.push(revId); }
    if (pinnedOnly) { where.push('a.pinned = 1'); }
    if (label) {
      where.push('EXISTS (SELECT 1 FROM context_labels cl WHERE cl.entry_id = a.id AND cl.label = ?)');
      params.push(String(label).toLowerCase());
    }
    if (file) {
      where.push('instr(lower(a.files_json), lower(?)) > 0');
      params.push(String(file));
    }

    // Use SQLite FTS5 trigram index for queries >= 3 chars (great for Korean substrings & English terms)
    if (q.length >= 3) {
      // Split whitespace terms and quote each literal for safe FTS5 MATCH
      const terms = q.split(/\s+/).filter(t => t.length >= 3).slice(0, 6);
      if (terms.length) {
        const matchExpr = terms.map(t => '"' + t.replace(/"/g, '""') + '"').join(' AND ');
        const sql = `
          SELECT a.*, snippet(context_fts, 6, '«', '»', '…', 18) AS hit_snippet
          FROM context_fts
          JOIN visible_context_archive a ON a.id = context_fts.entry_id
          WHERE context_fts MATCH ?
          ${where.length ? 'AND ' + where.join(' AND ') : ''}
          ORDER BY ${rank.sql} DESC, a.pinned DESC, a.id DESC
          LIMIT ?
        `;
        try {
          const rows = this.db.prepare(sql).all(matchExpr, ...params, ...rank.args, maxN);
          return rows.map(r => this._formatRow(r, r.hit_snippet || r.summary, false));
        } catch {
          // Fall through to LIKE if FTS syntax rejects unusual characters
        }
      }
    }

    if (q) {
      where.push('(instr(lower(a.request_text), lower(?)) > 0 OR instr(lower(a.answer_text), lower(?)) > 0 OR instr(lower(a.tools_text), lower(?)) > 0 OR instr(lower(a.files_json), lower(?)) > 0)');
      params.push(q, q, q, q);
    }

    const sql = `
      SELECT a.*
      FROM visible_context_archive a
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ${rank.sql} DESC, a.pinned DESC, a.id DESC
      LIMIT ?
    `;
    const rows = this.db.prepare(sql).all(...params, ...rank.args, maxN);
    return rows.map(r => this._formatRow(r, null, false));
  }

  // Retrieve FULL lossless plaintext of a specific archive entry + optional surrounding conversation turns (`window`)
  getEntry(entryUid, { projectId, window = 0 } = {}) {
    const r = this.db.prepare('SELECT * FROM visible_context_archive WHERE entry_uid=?').get(entryUid);
    if (!r || (projectId != null && r.project_id !== projectId)) throw Error('컨텍스트 항목을 찾을 수 없습니다: ' + entryUid);
    const main = this._formatRow(r, null, true);

    // Resolve active_decisions linked to this entry so caller immediately sees pre-edit decisions!
    if (main.active_decisions.length) {
      main.resolved_decisions = main.active_decisions.map(uid => {
        const d = this.db.prepare('SELECT entry_uid, conv_root, seq, rev_id, agent, created_at, summary, pinned FROM visible_context_archive WHERE entry_uid=? AND project_id=?').get(uid, r.project_id);
        if (!d) return null;
        const lbls = this.db.prepare('SELECT label, reason FROM context_labels WHERE entry_id=(SELECT id FROM visible_context_archive WHERE entry_uid=?)').all(uid);
        return { ...d, pinned: !!d.pinned, labels: lbls };
      }).filter(Boolean);
    }

    const w = Math.min(Math.max(Number(window) || 0, 0), 10);
    if (w > 0 && r.conv_root) {
      const nearby = this.db.prepare(`
        SELECT * FROM visible_context_archive
        WHERE project_id = ? AND conv_root = ? AND seq BETWEEN ? AND ?
        ORDER BY seq ASC
      `).all(r.project_id, r.conv_root, r.seq - w, r.seq + w);
      main.surrounding = nearby.map(x => this._formatRow(x, null, true));
    }
    return main;
  }

  // Trace full causal context for a code revision OR a file path — INCLUDING pre-edit decisions & earlier mentions,
  // strictly isolated to the revision DAG ancestry when branch scope is active!
  traceFor({ projectId, revId = null, file = null, taskId = null, tipRevId = null, scope = null, limit = 30 }) {
    const anchorRev = tipRevId || revId || null;
    const effScope = scope || (anchorRev ? 'branch' : 'project');
    const branchTip = effScope === 'branch' ? anchorRev : null;
    const lineage = (branchTip && projectId) ? this._branchLineage(projectId, branchTip, taskId) : null;

    const direct = this.search({
      projectId,
      revId: revId || '',
      file: file || '',
      scope: effScope,
      taskId: taskId || null,
      tipRevId: branchTip,
      limit
    });
    const directSet = new Set(direct.map(d => d.entry_uid));
    const preEditIds = new Set();
    for (const d of direct) {
      for (const uid of d.active_decisions || []) {
        if (!directSet.has(uid)) preEditIds.add(uid);
      }
    }
    // Also surface active decisions currently in force at this branch/revision even if `direct` is empty (e.g. newly forked branch)
    if (projectId) {
      const currentActive = this.activeDecisions({
        projectId,
        taskId: taskId || null,
        tipRevId: branchTip,
        files: file ? [file] : [],
        limit: 20
      });
      for (const d of currentActive) {
        if (!directSet.has(d.entry_uid)) preEditIds.add(d.entry_uid);
      }
    }
    const preEditDecisions = [];
    for (const uid of preEditIds) {
      const r = this.db.prepare('SELECT * FROM visible_context_archive WHERE entry_uid=?').get(uid);
      if (r && r.project_id === projectId && this._entryVisibleInBranch(r, lineage)) preEditDecisions.push(this._formatRow(r, null, false));
    }
    // Also find earlier no-code discussion turns mentioning the same file(s) within this branch lineage
    const mentionedFiles = file ? [file] : [...new Set(direct.flatMap(d => d.files || []))].slice(0, 6);
    const earlierDiscussions = [];
    for (const mf of mentionedFiles) {
      const hits = this.search({
        projectId,
        file: mf,
        scope: effScope,
        taskId: taskId || null,
        tipRevId: branchTip,
        limit: 15
      });
      for (const h of hits) {
        if (!directSet.has(h.entry_uid) && !preEditIds.has(h.entry_uid)) {
          directSet.add(h.entry_uid);
          earlierDiscussions.push(h);
        }
      }
    }
    return {
      project_id: projectId,
      scope: effScope,
      task_id: taskId || null,
      tip_rev_id: branchTip,
      rev_id: revId || null,
      file: file || null,
      direct,
      pre_edit_decisions: preEditDecisions,
      earlier_discussions: earlierDiscussions.slice(0, 20)
    };
  }

  // Track input tokens per session to detect sudden compaction drops across ALL 3 CLIs (including Antigravity!)
  observeUsage({ projectId, convRoot, sessionId, agent, usage }) {
    if (!sessionId || !usage) return null;
    const totalIn = (Number(usage.input) || 0) + (Number(usage.cached) || 0) + (Number(usage.cache_write) || 0);
    if (totalIn <= 0) return null;
    const key = `${agent}:${sessionId}`;
    const prev = this.db.prepare('SELECT * FROM context_token_track WHERE session_key=?').get(key);
    let detected = null;
    if (prev && prev.last_input_tokens >= 30000 && totalIn < prev.last_input_tokens * 0.55) {
      detected = this.markCompaction({
        projectId: projectId || prev.project_id || '__global__',
        convRoot: convRoot || prev.conv_root || null,
        sessionId,
        agent,
        reason: 'token_drop',
        lastInputTokens: prev.last_input_tokens,
        newInputTokens: totalIn
      });
    }
    this.db.prepare(`
      INSERT INTO context_token_track(session_key, project_id, conv_root, last_input_tokens, turns, updated_at)
      VALUES(?,?,?,?,?,?)
      ON CONFLICT(session_key) DO UPDATE SET
        project_id=COALESCE(excluded.project_id, project_id),
        conv_root=COALESCE(excluded.conv_root, conv_root),
        last_input_tokens=excluded.last_input_tokens,
        turns=turns+1,
        updated_at=excluded.updated_at
    `).run(key, projectId || null, convRoot || null, totalIn, (prev?.turns || 0) + 1, new Date().toISOString());
    return detected;
  }

  markCompaction({ projectId, convRoot = null, sessionId = null, agent = null, reason = 'manual', lastInputTokens = null, newInputTokens = null }) {
    const info = this.db.prepare(`
      INSERT INTO context_compactions(project_id, conv_root, session_id, agent, detected_at, reason, last_input_tokens, new_input_tokens, recovered_turn_run, injected_at)
      VALUES(?,?,?,?,?,?,?,?,NULL,NULL)
    `).run(projectId || '__global__', convRoot || null, sessionId || null, agent || null, new Date().toISOString(), reason, lastInputTokens, newInputTokens);
    return { id: Number(info.lastInsertRowid), reason, projectId, convRoot, sessionId };
  }

  pendingCompaction({ projectId, convRoot = null, sessionId = null }) {
    return this.db.prepare(`
      SELECT * FROM context_compactions
      WHERE recovered_turn_run IS NULL AND project_id = ?
        AND (session_id = ? OR (session_id IS NULL AND (conv_root = ? OR conv_root IS NULL)))
      ORDER BY id DESC LIMIT 1
    `).get(projectId, sessionId, convRoot) || null;
  }

  // Build concise, lossless-pointer recovery index when compaction was detected (or explicitly requested).
  // Enforces a strict character/token budget (`maxChars`) and prioritizes active files + pinned rules to prevent compaction loops.
  buildRecoveryPrompt({ projectId, convRoot = null, sessionId = null, taskId = null, tipRevId = null, files = [], maxChars = 4000, runId = null, force = false, toolHint = 'context_index' }) {
    const pending = force ? { id: null, reason: 'manual' } : this.pendingCompaction({ projectId, convRoot, sessionId });
    if (!pending) return null;

    const requested = Number(maxChars);
    const budget = Math.min(16000, Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 4000));
    const decisions = this.activeDecisions({ projectId, convRoot, taskId, tipRevId, files, limit: 20 });
    const recentIndex = this.search({
      projectId, convRoot, taskId, tipRevId, preferredFiles: files, limit: 20,
      scope: tipRevId ? 'branch' : (convRoot ? 'conversation' : 'project')
    });
    if (!decisions.length && !recentIndex.length) {
      if (pending.id && runId) {
        this.db.prepare('UPDATE context_compactions SET recovered_turn_run=?, injected_at=? WHERE id=?').run(runId, new Date().toISOString(), pending.id);
      }
      return null;
    }

    const scopeNote = tipRevId ? ' · 분기 ' + String(tipRevId).slice(0, 8) : '';
    const header = '[압축(컴팩션) 컨텍스트 복구 인덱스' + scopeNote + ']';
    const footer = toolHint === 'work_version'
      ? '원문 조회: work_version의 get-context 또는 search-context.'
      : '원문 조회: context_index의 get 또는 search.';
    const lines = [];
    let remaining = budget - header.length - footer.length - 1;
    let includedDecisions = 0;
    let includedIndex = 0;
    let truncated = false;
    const append = (prefix, detail) => {
      if (remaining <= prefix.length + 1) { truncated = true; return false; }
      const available = remaining - prefix.length - 1;
      const line = prefix + (detail.length <= available ? detail : detail.slice(0, available - 1) + '…');
      if (detail.length > available) truncated = true;
      lines.push(line);
      remaining -= line.length + 1;
      return true;
    };
    const seen = new Set();
    for (const d of decisions) {
      const prefix = '- ' + (d.pinned ? '📌 ' : '') + (d.fileMatch ? '★ ' : '') + d.entry_uid + ' ';
      if (!append(prefix, String(d.reason || d.summary || '').slice(0, 220))) break;
      seen.add(d.entry_uid);
      includedDecisions++;
    }
    for (const item of recentIndex) {
      if (seen.has(item.entry_uid)) continue;
      if (!append('- ' + item.entry_uid + ' ', String(item.summary || '').slice(0, 160))) break;
      includedIndex++;
    }
    const fullText = [header, ...lines, footer].join('\n').slice(0, budget);

    if (pending.id && runId) {
      this.db.prepare('UPDATE context_compactions SET recovered_turn_run=?, injected_at=? WHERE id=?').run(runId, new Date().toISOString(), pending.id);
    }

    return {
      compactionId: pending.id,
      reason: pending.reason,
      decisionsCount: includedDecisions,
      indexedCount: includedIndex,
      truncated,
      charCount: fullText.length,
      maxChars: budget,
      text: fullText
    };
  }

  stats(projectId = null) {
    const total = projectId
      ? this.db.prepare('SELECT count(*) n FROM visible_context_archive WHERE project_id=?').get(projectId).n
      : this.db.prepare('SELECT count(*) n FROM visible_context_archive').get().n;
    const pinned = projectId
      ? this.db.prepare('SELECT count(*) n FROM visible_context_archive WHERE project_id=? AND pinned=1').get(projectId).n
      : this.db.prepare('SELECT count(*) n FROM visible_context_archive WHERE pinned=1').get().n;
    const labelCounts = projectId
      ? this.db.prepare('SELECT cl.label, count(*) n FROM context_labels cl JOIN visible_context_archive a ON a.id=cl.entry_id WHERE a.project_id=? GROUP BY cl.label ORDER BY n DESC').all(projectId)
      : this.db.prepare('SELECT cl.label, count(*) n FROM context_labels cl JOIN visible_context_archive a ON a.id=cl.entry_id GROUP BY cl.label ORDER BY n DESC').all();
    const compactions = projectId
      ? this.db.prepare('SELECT * FROM context_compactions WHERE project_id=? ORDER BY id DESC LIMIT 10').all(projectId)
      : this.db.prepare('SELECT * FROM context_compactions ORDER BY id DESC LIMIT 10').all();
    return { total, pinned, labels: labelCounts, compactions };
  }
}

module.exports = { ContextIndex, initContextView, extractFileMentions, extractAutoLabels, redactSecrets };
