'use strict';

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

// Search and trace never need the three unbounded plaintext columns.
const metadata = `a.id, a.entry_uid, a.project_id, a.conv_root, a.parent_conv, a.seq, a.run_id,
  a.task_id, a.rev_id, a.agent, a.created_at, a.pinned, a.superseded_by, a.files_json,
  a.active_decisions_json, a.summary`;

class ContextSearch {
  constructor(db) {
    this.db = db;
    this._statements = new Map();
  }

  // Cache statement shapes per connection, never rows or visibility decisions.
  _statement(sql) {
    let stmt = this._statements.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      if (this._statements.size >= 64) this._statements.delete(this._statements.keys().next().value);
      this._statements.set(sql, stmt);
    }
    return stmt;
  }

  _labelsById(rows, withSource = true) {
    const groups = new Map();
    if (!rows.length) return groups;
    const labels = this._statement(`
      SELECT entry_id, label, reason${withSource ? ', source' : ''} FROM context_labels
      WHERE entry_id IN (SELECT value FROM json_each(?)) ORDER BY entry_id, label
    `).all(JSON.stringify(rows.map(row => row.id)));
    for (const label of labels) {
      const id = label.entry_id;
      delete label.entry_id;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(label);
    }
    return groups;
  }

  _hasTable(name) {
    return !!this._statement("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  }

  // Walk studio_revs DAG backwards (parent + merge other) to compute exact ancestor revision set
  ancestorRevisions(projectId, tipRevId) {
    const set = new Set();
    if (!projectId || !tipRevId) return set;
    set.add(tipRevId);
    if (!this._hasTable('studio_revs')) return set;
    // Read linear runs in bounded batches. At a merge, resume the same other-first
    // depth-first walk so even a truncated history has exactly the original scope.
    const chain = this._statement(`
      WITH RECURSIVE path(parent, other) AS (
        SELECT parent, other FROM studio_revs WHERE p=? AND id=?
        UNION ALL
        SELECT r.parent, r.other FROM path
        JOIN studio_revs r ON r.id=path.parent AND r.p=?
        WHERE path.other IS NULL AND path.parent IS NOT NULL
        LIMIT 256
      )
      SELECT parent, other FROM path
    `);
    const stack = [tipRevId];
    while (stack.length && set.size < 20000) {
      const rows = chain.all(projectId, stack.pop(), projectId);
      for (let i = 0; i < rows.length && set.size < 20000; i++) {
        const { parent, other } = rows[i];
        const follow = parent && !set.has(parent);
        if (follow) {
          set.add(parent);
          if (i === rows.length - 1) stack.push(parent);
        }
        if (other && !set.has(other)) { set.add(other); stack.push(other); }
        if (!follow) break;
      }
    }
    return set;
  }

  // Compute both ancestor revisions AND tasks belonging to this branch lineage (current task, parent tasks, and merged tasks)
  _branchLineage(projectId, tipRevId, taskId = null) {
    const revSet = this.ancestorRevisions(projectId, tipRevId);
    const taskSet = new Set();
    if (taskId) taskSet.add(taskId);
    if (projectId && taskId && this._hasTable('studio_tasks')) {
      const ancestors = this._statement(`
        WITH RECURSIVE tasks(id) AS (
          SELECT ? UNION SELECT t.parent FROM tasks
          JOIN studio_tasks t ON t.id=tasks.id AND t.p=?
          WHERE t.parent IS NOT NULL AND t.parent <> ''
          LIMIT 500
        )
        SELECT id FROM tasks
      `).all(taskId, projectId);
      for (const row of ancestors) taskSet.add(row.id);
    }
    const revIds = [...revSet];
    const revJson = JSON.stringify(revIds);
    if (projectId && revSet.size && this._hasTable('studio_ops')) {
      // Include any task that actually authored a revision in revSet (exclude passive fork/undo/archive ops on shared bases)
      const opRows = this._statement(`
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
        const mergedForks = this._statement(`
          SELECT DISTINCT o.ref
          FROM studio_revs r
          JOIN studio_ops o ON o.p = r.p AND o.after = r.other AND o.ref <> 'main' AND o.kind = 'fork'
          WHERE r.p = ? AND r.other IS NOT NULL AND r.id IN (SELECT value FROM json_each(?))
        `).all(projectId, revJson);
        for (const r of mergedForks) taskSet.add(r.ref);
      }
    }
    const taskIds = [...taskSet];
    return { revSet, taskSet, revIds, taskIds, revJson, taskJson: JSON.stringify(taskIds) };
  }

  _branchFilterSql(alias, projectId, tipRevId, taskId = null, lineage = null) {
    if (!tipRevId || !projectId) return null;
    const lin = lineage || this._branchLineage(projectId, tipRevId, taskId);
    const sql = `(
      (${alias}.rev_id IS NULL OR ${alias}.rev_id IN (SELECT value FROM json_each(?)))
      AND (${alias}.task_id IS NULL OR ${alias}.task_id IN (SELECT value FROM json_each(?)))
    )`;
    return { sql, params: [lin.revJson, lin.taskJson], lineage: lin };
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
  _decisionRows({ projectId, convRoot = null, taskId = null, tipRevId = null, files = [], limit = 20 }, lineage, idsOnly = false) {
    const maxN = Math.min(Math.max(Number(limit) || 20, 1), 60);
    const rank = fileRanking(files);
    // A turn only stores references. Skip reviewed summaries and label reasons for that snapshot.
    const columns = idsOnly ? 'a.entry_uid' :
      'a.id, a.entry_uid, a.conv_root, a.seq, a.task_id, a.rev_id, a.agent, a.created_at, a.summary, a.files_json, a.pinned';
    const select = `SELECT ${columns}, ${rank.sql} AS file_match FROM visible_context_archive a`;
    if (tipRevId && projectId) {
      const lin = lineage || this._branchLineage(projectId, tipRevId, taskId);
      const bf = this._branchFilterSql('a', projectId, tipRevId, taskId, lin);
      const supBf = this._branchFilterSql('sup', projectId, tipRevId, taskId, lin);
      return this._statement(`
        ${select}
        WHERE a.project_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM context_supersessions e JOIN visible_context_archive sup ON sup.entry_uid = e.newer
            WHERE e.older = a.entry_uid AND ${supBf.sql}
          )
          AND (a.pinned = 1 OR EXISTS (
            SELECT 1 FROM context_labels l WHERE l.entry_id = a.id AND l.label IN ('constraint', 'decision')
          ))
          AND ${bf.sql}
        ORDER BY a.pinned DESC, file_match DESC, a.id DESC
        LIMIT ?
      `).all(...rank.args, projectId, ...supBf.params, ...bf.params, maxN);
    } else {
      return this._statement(`
        ${select}
        WHERE a.project_id = ?
          AND a.superseded_by IS NULL
          AND (a.pinned = 1 OR EXISTS (
            SELECT 1 FROM context_labels l WHERE l.entry_id = a.id AND l.label IN ('constraint', 'decision')
              AND (? IS NULL OR a.conv_root = ? OR l.label = 'constraint')
          ))
        ORDER BY a.pinned DESC, file_match DESC, a.id DESC
        LIMIT ?
      `).all(...rank.args, projectId, convRoot || null, convRoot || null, maxN);
    }
  }

  activeDecisions(options) {
    return this._activeDecisions(options, null);
  }

  _activeDecisions(options, lineage) {
    const rows = this._decisionRows(options, lineage);
    const labels = this._labelsById(rows);
    return rows.map(r => {
      const lbls = labels.get(r.id) || [];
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

  _formatRows(rows, { full = false, snippets = false } = {}) {
    const labels = this._labelsById(rows);
    return rows.map(row => this._formatRow(row, snippets ? row.hit_snippet || row.summary : null, full, labels.get(row.id) || []));
  }

  _formatRow(r, snippet = null, full = false, lbls = null) {
    if (!lbls) lbls = this._statement('SELECT label, reason, source FROM context_labels WHERE entry_id=?').all(r.id);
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
  search(options = {}) {
    return this._search(options, null);
  }

  _search({ projectId = null, convRoot = null, scope = 'project', taskId = null, tipRevId = null, query = '', label = '', file = '', revId = '', pinnedOnly = false, limit = 15, preferredFiles = [] }, lineage, summariesOnly = false) {
    const maxN = Math.min(Math.max(Number(limit) || 15, 1), 100);
    const q = String(query || '').trim();
    const rank = fileRanking(preferredFiles);
    const where = [];
    const params = [];

    if (projectId) { where.push('a.project_id = ?'); params.push(projectId); }
    if (scope === 'branch' && tipRevId && projectId) {
      const bf = this._branchFilterSql('a', projectId, tipRevId, taskId, lineage);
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
        // Ranking visits FTS rows in insertion order. Generate snippets
        // only after LIMIT, not every time an older hit is displaced.
        // Keep long expressions on one cursor to avoid parsing them up to
        // 100 times. A pin can change the FTS rowid, so carry both ids.
        const from = `FROM context_fts CROSS JOIN visible_context_archive a ON a.id = context_fts.entry_id
          WHERE context_fts MATCH ? ${where.length ? 'AND ' + where.join(' AND ') : ''}`;
        const columns = `${metadata}, snippet(context_fts, 6, '«', '»', '…', 18) AS hit_snippet`;
        const direct = matchExpr.length > 72;
        const sql = direct
          ? `SELECT ${columns} ${from} ORDER BY ${rank.sql} DESC, a.pinned DESC, a.id DESC LIMIT ?`
          : `WITH hits AS MATERIALIZED (
               SELECT context_fts.rowid AS rid, a.id, a.pinned, ${rank.sql} AS preferred
               ${from} ORDER BY preferred DESC, a.pinned DESC, a.id DESC LIMIT ?
             )
             SELECT ${columns} FROM hits h
             CROSS JOIN context_fts ON context_fts.rowid=h.rid
             CROSS JOIN visible_context_archive a ON a.id=h.id
             WHERE context_fts MATCH ?
             ORDER BY h.preferred DESC, h.pinned DESC, h.id DESC, h.rid`;
        try {
          const rows = direct
            ? this._statement(sql).all(matchExpr, ...params, ...rank.args, maxN)
            : this._statement(sql).all(...rank.args, matchExpr, ...params, maxN, matchExpr);
          return this._formatRows(rows, { snippets: true });
        } catch {
          // Fall through to instr if FTS syntax rejects unusual characters
        }
      }
    }

    if (q) {
      // SQLite lower() folds ASCII only. For caseless searches (including
      // Korean) avoid copying and lowercasing every archived tool output.
      const caseless = q.toUpperCase() === q.toLowerCase();
      const fields = ['a.request_text', 'a.answer_text', 'a.tools_text', 'a.files_json'];
      where.push('(' + fields.map(col => caseless
        ? `instr(${col}, ?) > 0`
        : `instr(lower(${col}), lower(?)) > 0`).join(' OR ') + ')');
      params.push(q, q, q, q);
    }

    const sql = `
      SELECT ${summariesOnly ? 'a.entry_uid, a.summary' : metadata}
      FROM visible_context_archive a
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY ${rank.sql} DESC, a.pinned DESC, a.id DESC
      LIMIT ?
    `;
    const rows = this._statement(sql).all(...params, ...rank.args, maxN);
    return summariesOnly ? rows : this._formatRows(rows);
  }

  // Retrieve FULL lossless plaintext of a specific archive entry + optional surrounding conversation turns (`window`)
  getEntry(entryUid, { projectId, window = 0 } = {}) {
    const r = this._statement('SELECT * FROM visible_context_archive WHERE entry_uid=?').get(entryUid);
    if (!r || (projectId != null && r.project_id !== projectId)) throw Error('컨텍스트 항목을 찾을 수 없습니다: ' + entryUid);
    const main = this._formatRow(r, null, true);

    // Resolve active_decisions linked to this entry so caller immediately sees pre-edit decisions!
    if (main.active_decisions.length) {
      const decisions = this._statement(`
        SELECT a.id, a.entry_uid, a.conv_root, a.seq, a.rev_id, a.agent, a.created_at, a.summary, a.pinned
        FROM json_each(?) link CROSS JOIN visible_context_archive a
        WHERE a.entry_uid = link.value AND a.project_id = ? ORDER BY link.key
      `).all(r.active_decisions_json, r.project_id);
      const labels = this._labelsById(decisions, false);
      main.resolved_decisions = decisions.map(({ id, ...d }) => ({
        ...d, pinned: !!d.pinned, labels: labels.get(id) || []
      }));
    }

    const w = Math.min(Math.max(Number(window) || 0, 0), 10);
    if (w > 0 && r.conv_root) {
      const nearby = this._statement(`
        SELECT * FROM visible_context_archive
        WHERE project_id = ? AND conv_root = ? AND seq BETWEEN ? AND ?
        ORDER BY seq ASC
      `).all(r.project_id, r.conv_root, r.seq - w, r.seq + w);
      main.surrounding = this._formatRows(nearby, { full: true });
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

    const direct = this._search({
      projectId,
      revId: revId || '',
      file: file || '',
      scope: effScope,
      taskId: taskId || null,
      tipRevId: branchTip,
      limit
    }, lineage);
    const directSet = new Set(direct.map(d => d.entry_uid));
    const preEditIds = new Set();
    for (const d of direct) {
      for (const uid of d.active_decisions || []) {
        if (!directSet.has(uid)) preEditIds.add(uid);
      }
    }
    // Also surface active decisions currently in force at this branch/revision even if `direct` is empty (e.g. newly forked branch)
    if (projectId) {
      const currentActive = this._decisionRows({
        projectId,
        taskId: taskId || null,
        tipRevId: branchTip,
        files: file ? [file] : [],
        limit: 20
      }, lineage, true);
      for (const d of currentActive) {
        if (!directSet.has(d.entry_uid)) preEditIds.add(d.entry_uid);
      }
    }
    const linked = preEditIds.size ? this._statement(`
      SELECT ${metadata} FROM json_each(?) link CROSS JOIN visible_context_archive a
      WHERE a.entry_uid = link.value AND a.project_id = ? ORDER BY link.key
    `).all(JSON.stringify([...preEditIds]), projectId ?? null) : [];
    const preEditDecisions = this._formatRows(linked.filter(r =>
      r.project_id === projectId && this._entryVisibleInBranch(r, lineage)));
    // Also find earlier no-code discussion turns mentioning the same file(s) within this branch lineage
    const mentionedFiles = file ? [file] : [...new Set(direct.flatMap(d => d.files || []))].slice(0, 6);
    const earlierDiscussions = [];
    for (const mf of mentionedFiles) {
      if (earlierDiscussions.length >= 20) break;
      const hits = this._search({
        projectId,
        file: mf,
        scope: effScope,
        taskId: taskId || null,
        tipRevId: branchTip,
        limit: 15
      }, lineage);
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
}

module.exports = { ContextSearch };
