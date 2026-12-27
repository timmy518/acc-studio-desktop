'use strict';

// The child accepts data, never a SQL fragment. Scope, visibility and display
// rules are shared with the synchronous TurnContext API used by local tools.
const KIND_NAME = { read: '파일 읽기', edit: '파일 수정', search: '검색', exec: '명령 실행', web: '웹', mcp: 'MCP 도구', agent: '하위 에이전트', other: '도구', say: '중간 발언', think: '생각' };

function visibility(hiddenConvs, alias = 't') {
  if (!hiddenConvs?.size && !hiddenConvs?.length) return { sql: '', args: [] };
  const ids = JSON.stringify([...hiddenConvs].filter(Boolean).map(String));
  return {
    sql: ` AND COALESCE(${alias}.conv_root, '') NOT IN (SELECT value FROM json_each(?))
           AND COALESCE(${alias}.session_id, '') NOT IN (SELECT value FROM json_each(?))
           AND COALESCE(${alias}.resume_id, '') NOT IN (SELECT value FROM json_each(?))`,
    args: [ids, ids, ids],
  };
}

function scopeWhere({ scope, conv, cwd, family, hiddenConvs }) {
  const visible = visibility(hiddenConvs);
  const where = (sql, args = []) => ({ sql: sql + visible.sql, args: [...args, ...visible.args] });
  if (scope === 'all') return where('1=1');
  if (scope === 'folder') return where('lower(t.cwd)=lower(?)', [cwd || '']);
  if (scope === 'project' && family?.length) {
    return where(`(t.project IN (${family.map(() => '?').join(',')}) OR t.conv_root=?)`, [...family, conv || '']);
  }
  return where('t.conv_root=?', [conv || '']);
}

// FTS5's trigram tokenizer counts Unicode characters, not UTF-16 code units.
// Without MATCH, starting with tc_turns can scan the entire FTS table once per
// turn. Lock the join order: either seek by rowid, or scan the FTS table once.
function searchRows(db, input, map) {
  const { query, kind, scope } = input;
  const q = String(query || '').trim();
  if (!q) throw Error('query가 필요합니다');
  const w = scopeWhere(input);
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(input.limit) || 15)));
  const match = Array.from(q).length >= 3;
  const seek = !match && scope !== 'all' && map;
  if (seek) map();
  const from = seek
    ? 'tc_turns t CROSS JOIN temp.tc_search_map m ON m.turn_id=t.id CROSS JOIN tc_fts f ON f.rowid=m.rid AND f.turn_id=t.id'
    : 'tc_fts f CROSS JOIN tc_turns t ON t.id=f.turn_id';
  const snip = match ? "snippet(tc_fts, 3, '[', ']', '…', 14)" : 'substr(f.text, max(1, instr(f.text, ?) - 40), 120)';
  const filter = match ? 'tc_fts MATCH ?' : 'instr(f.text, ?) > 0';
  const args = match ? ['"' + q.replace(/"/g, '""') + '"'] : [q, q];
  const rows = db.prepare(`SELECT t.id,t.vcs_id,t.conv_root,f.seq,e.kind,e.tool_kind,${snip} snip
    FROM ${from} LEFT JOIN tc_entries e ON f.seq<>0 AND e.turn_id=t.id AND e.seq=f.seq
    WHERE ${filter} AND ${w.sql}${kind ? ' AND (e.kind=? OR e.tool_kind=?)' : ''}
    ORDER BY t.started_at DESC LIMIT ?`).all(...args, ...w.args, ...(kind ? [kind, kind] : []), limit);
  return rows.map(r => {
    const label = r.kind ? (KIND_NAME[r.tool_kind] || KIND_NAME[r.kind] || r.kind) : '요청·답';
    const snip = String(r.snip || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    return { root: r.conv_root, line: `v${String(r.vcs_id || r.id).slice(0, 8)}#${r.seq || 0}  ${label}  ${snip}` };
  });
}

function openReader(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true, timeout: 300 });
  // Only the private TEMP database can be written. Keep both the index and
  // SQLite's sort buffers off disk, including for a read-only network share.
  db.exec(`PRAGMA temp_store=MEMORY;
    CREATE TEMP TABLE tc_search_map(rid INTEGER PRIMARY KEY,turn_id TEXT NOT NULL,seq INTEGER);
    CREATE INDEX temp.tc_search_turn ON tc_search_map(turn_id)`);
  const cache = new Map();
  let version;
  function syncMap() {
    // ACC only appends FTS rows and deletes entire turns. A deleted suffix can
    // reuse rowids. Check its last anchor before appending, and always join on
    // BOTH keys so that removed turns and old mappings cannot leak results.
    const last = db.prepare('SELECT rid,turn_id,seq FROM temp.tc_search_map ORDER BY rid DESC LIMIT 1').get();
    let after = last?.rid || 0;
    if (last) {
      const anchor = db.prepare('SELECT turn_id,seq FROM tc_fts WHERE rowid=?').get(after);
      if (anchor?.turn_id !== last.turn_id || anchor.seq !== last.seq) {
        db.exec('DELETE FROM temp.tc_search_map');
        after = 0;
      }
    }
    // Even an empty FTS5 range scan (rowid > ?) can visit every document.
    // Use one descending probe and exact seeks for the usual small tail.
    const end = db.prepare('SELECT rowid rid FROM tc_fts ORDER BY rowid DESC LIMIT 1').get()?.rid || 0;
    if (end <= after) return;
    if (after && end - after <= 4096) {
      db.prepare(`WITH RECURSIVE ids(rid) AS (VALUES(?) UNION ALL SELECT rid+1 FROM ids WHERE rid<?)
        INSERT INTO temp.tc_search_map SELECT f.rowid,f.turn_id,f.seq
        FROM ids CROSS JOIN tc_fts f ON f.rowid=ids.rid`).run(after + 1, end);
    } else {
      db.prepare('INSERT INTO temp.tc_search_map SELECT rowid,turn_id,seq FROM tc_fts WHERE rowid>?').run(after);
    }
  }
  function read(input) {
    // Pin one WAL snapshot for the change check, index refresh and query.
    db.exec('BEGIN');
    try {
      const next = db.prepare('PRAGMA main.data_version').get().data_version;
      if (next !== version) { cache.clear(); version = next; }
      const key = JSON.stringify(input);
      const hit = cache.get(key);
      if (hit && hit.until > performance.now()) return hit.rows;
      const rows = searchRows(db, input, syncMap);
      if (cache.size >= 24) cache.delete(cache.keys().next().value);
      cache.set(key, { until: performance.now() + 2500, rows });
      return rows;
    } finally {
      db.exec('COMMIT');
    }
  }
  return { read, close: () => db.close() };
}

if (require.main === module && process.send) {
  let reader;
  process.on('disconnect', () => { reader?.close(); process.exit(0); });
  process.on('message', ({ id, file, input }) => {
    try {
      reader ||= openReader(file);
      process.send({ id, rows: reader.read(input) });
    } catch {
      // SQL, file names, queries and snippets do not belong in diagnostics.
      process.send({ id, failed: true });
    }
  });
}

module.exports = { KIND_NAME, visibility, scopeWhere, searchRows, openReader };
