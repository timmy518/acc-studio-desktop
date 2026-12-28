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

// Rank rowids before opening entries or generating snippets. An ascending
// scan can otherwise call snippet() for every hit as newer turns displace
// older ones. Both phases must see the same snapshot, including on the CLI.
function searchRows(db, input, map, tryRecent, stored = false) {
  const { query, kind, scope } = input;
  const q = String(query || '').trim();
  if (!q) throw Error('query가 필요합니다');
  const w = scopeWhere(input);
  const limit = Math.min(100, Math.max(1, Math.trunc(Number(input.limit) || 15)));
  // FTS5 counts Unicode characters, not UTF-16 code units.
  const match = Array.from(q).length >= 3;
  const term = match ? '"' + q.replace(/"/g, '""') + '"' : q;
  const filter = match ? 'tc_fts MATCH ?' : 'instr(f.text, ?) > 0';
  const entries = 'LEFT JOIN tc_entries e ON f.seq<>0 AND e.turn_id=t.id AND e.seq=f.seq';
  const kindSql = kind ? ' AND (e.kind=? OR e.tool_kind=?)' : '';
  const kindArgs = kind ? [kind, kind] : [];
  const seek = !match && scope !== 'all' && !!map;
  const snip = match ? "snippet(tc_fts, 3, '[', ']', '…', 14)" : 'substr(f.text, max(1, instr(f.text, ?) - 40), 120)';
  const cols = `t.id,t.vcs_id,t.conv_root,t.started_at,f.seq,e.kind,e.tool_kind,${snip} snip`;
  const args = [term, ...w.args, ...kindArgs, limit];
  const snipArgs = match ? [] : [q];

  function rank(direct) {
    // Lock the join order. Without MATCH, starting with tc_turns can
    // otherwise scan the entire FTS table once per turn.
    const from = seek
      ? 'tc_turns t CROSS JOIN temp.tc_search_map m ON m.turn_id=t.id CROSS JOIN tc_fts f ON f.rowid=m.rid AND f.turn_id=t.id'
      : !match && stored
        ? '(SELECT id rowid,c0 turn_id,c1 seq,c3 text FROM main.tc_fts_content NOT INDEXED) f CROSS JOIN tc_turns t ON t.id=f.turn_id'
        : 'tc_fts f CROSS JOIN tc_turns t ON t.id=f.turn_id';
    const rows = db.prepare(`SELECT ${direct ? cols : 'f.rowid rid'} FROM ${from} ${direct || kind ? entries : ''}
      WHERE ${filter} AND ${w.sql}${kindSql}
      ORDER BY t.started_at DESC LIMIT ?`).all(...(direct ? snipArgs : []), ...args);
    return direct ? rows : fetch(rows.map(r => r.rid));
  }

  function fetch(ids, fromMap = false) {
    if (!ids.length) return [];
    // The bounded rowid list is already ranked. Ordering by json_each's
    // rowid lets SQLite stop at LIMIT without sorting all matches again.
    const verify = fromMap ? 'CROSS JOIN temp.tc_search_map m ON m.turn_id=t.id AND m.rid=f.rowid' : '';
    return db.prepare(`SELECT ${cols}
      FROM json_each(?) i CROSS JOIN tc_fts f ON f.rowid=i.value CROSS JOIN tc_turns t ON t.id=f.turn_id
      ${verify} ${entries} WHERE ${filter} AND ${w.sql}${kindSql}
      ORDER BY i.rowid LIMIT ?`)
      .all(...snipArgs, JSON.stringify(ids), ...args);
  }

  // The bounded MATCH probe has already found every candidate. Read only
  // their stored id and sequence number to rank them. Keep the visibility
  // and kind predicates on both passes inside the same read transaction.
  function narrowMatches(candidates) {
    const ids = db.prepare(`SELECT f.rowid rid
      FROM json_each(?) i CROSS JOIN
        (SELECT id rowid,c0 turn_id,c1 seq FROM main.tc_fts_content) f ON f.rowid=i.value
      CROSS JOIN tc_turns t ON t.id=f.turn_id ${kind ? entries : ''}
      WHERE ${w.sql}${kindSql} ORDER BY t.started_at DESC,i.key LIMIT ?`)
      .all(candidates, ...w.args, ...kindArgs, limit).map(row => row.rid);
    if (ids.length < 2) return fetch(ids);
    const low = Math.min(...ids), high = Math.max(...ids);
    if (high - low >= 4096 * ids.length) return fetch(ids);
    // Make all snippets with a single MATCH cursor. The unary plus keeps
    // the IN filter from re-opening the phrase for each selected document.
    const rows = db.prepare(`SELECT f.rowid rid,${cols}
      FROM tc_fts f CROSS JOIN tc_turns t ON t.id=f.turn_id ${entries}
      WHERE tc_fts MATCH ? AND f.rowid BETWEEN ? AND ?
        AND +f.rowid IN (SELECT value FROM json_each(?))
        AND ${w.sql}${kindSql}`)
      .all(term, BigInt(low), BigInt(high), JSON.stringify(ids), ...w.args, ...kindArgs);
    const byId = new Map(rows.map(r => [r.rid, r]));
    return ids.map(id => byId.get(id)).filter(Boolean);
  }

  function selectRows() {
    if (seek) map();
    // A conversation seek is already in order. Keep long phrases on a
    // single MATCH cursor to avoid parsing every trigram once per result.
    if (match ? q.length > 24 : seek && scope !== 'folder' && scope !== 'project') return rank(true);
    if (!tryRecent) return rank(false);
    if (match) {
      if (stored) {
        // Bound this list even on very frequent phrases. It holds rowids,
        // never messages, and is discarded before the next request.
        const hits = db.prepare(`SELECT count(*) n,json_group_array(rowid) ids FROM
          (SELECT rowid FROM tc_fts WHERE tc_fts MATCH ? ORDER BY rowid LIMIT 4096)`).get(term);
        if (hits.n < 4096) return hits.n ? narrowMatches(hits.ids) : [];
      } else if (!db.prepare('SELECT rowid FROM tc_fts WHERE tc_fts MATCH ? LIMIT 1 OFFSET 4095').get(term)) {
        return rank(false);
      }
    }
    return tryRecent({ seek, match, term, w, limit, fetch }) ?? rank(false);
  }

  function select() {
    return selectRows().map(r => {
      const label = r.kind ? (KIND_NAME[r.tool_kind] || KIND_NAME[r.kind] || r.kind) : '요청·답';
      const snip = String(r.snip || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      return { root: r.conv_root, line: `v${String(r.vcs_id || r.id).slice(0, 8)}#${r.seq || 0}  ${label}  ${snip}` };
    });
  }

  if (db.isTransaction !== false) return select();
  db.exec('BEGIN');
  try { return select(); } finally { db.exec('COMMIT'); }
}

// Read only the required fields when this file has exactly the built-in
// trigram table and its standard content layout. A virtual table scan can
// otherwise load every large text value just to read the turn id and seq.
// No writes to FTS storage. Unrecognized layouts use only the public FTS
// interface, as do MATCH and the final retrieval/visibility checks.
function knownContent(db) {
  try {
    const schema = db.prepare('SELECT sql FROM main.sqlite_schema WHERE type=\'table\' AND name=?');
    if (schema.get('tc_fts')?.sql !== "CREATE VIRTUAL TABLE tc_fts USING fts5(turn_id UNINDEXED, seq UNINDEXED, conv_root UNINDEXED, text, tokenize='trigram')") return false;
    if (schema.get('tc_fts_content')?.sql !== "CREATE TABLE 'tc_fts_content'(id INTEGER PRIMARY KEY, c0, c1, c2, c3)") return false;
    return db.prepare("SELECT type FROM pragma_table_list('tc_fts_content') WHERE schema='main'").get()?.type === 'shadow';
  } catch { return false; }
}

function openReader(file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true, timeout: 300 });
  // One private B-tree, no second copy of all turn ids. No text is indexed
  // here and both the index and SQLite's sort buffers stay off disk.
  db.exec(`PRAGMA temp_store=MEMORY;
    CREATE TEMP TABLE tc_search_map(turn_id TEXT NOT NULL,rid INTEGER,seq INTEGER,
      PRIMARY KEY(turn_id,rid)) WITHOUT ROWID`);
  const cache = new Map();
  const dataVersion = db.prepare('PRAGMA main.data_version');
  const tail = db.prepare('SELECT rowid rid,turn_id,seq FROM tc_fts ORDER BY rowid DESC LIMIT 1');
  const anchor = db.prepare('SELECT turn_id,seq FROM tc_fts WHERE rowid=?');
  const append = db.prepare('INSERT INTO temp.tc_search_map SELECT turn_id,rowid,seq FROM tc_fts WHERE rowid>?');
  const schemaVersion = db.prepare('PRAGMA main.schema_version');
  let version, indexedVersion, last, prefix, schema, metadata;

  function refreshSchema() {
    const next = schemaVersion.get().schema_version;
    if (schema === next) return;
    metadata = null;
    if (knownContent(db)) {
      try {
        metadata = db.prepare('INSERT INTO temp.tc_search_map SELECT c0,id,c1 FROM main.tc_fts_content WHERE id>?');
      } catch { /* Standard scan below. */ }
    }
    if (schema !== undefined) {
      db.exec('DELETE FROM temp.tc_search_map');
      indexedVersion = last = undefined;
    }
    schema = next;
  }

  function commonPrefix(end) {
    if (!end) return 0;
    const known = db.prepare('SELECT seq FROM temp.tc_search_map WHERE turn_id=? AND rid=?');
    const earlier = db.prepare('SELECT rowid rid,turn_id,seq FROM tc_fts WHERE rowid<=? ORDER BY rowid DESC LIMIT 1');
    const bound = Math.min(last.rid, end.rid);
    let probe = end;
    for (let gap = 64; probe; gap *= 2) {
      if (known.get(probe.turn_id, probe.rid)?.seq === probe.seq) return probe.rid;
      if (gap >= bound) break;
      probe = earlier.get(BigInt(bound - gap));
    }
    return 0;
  }

  function syncMap() {
    if (indexedVersion === version) return;
    // ACC appends rows or deletes whole turns. The tail may have been
    // removed and its rowids reused. Preserve a verified prefix instead
    // of rebuilding the entire index on a short truncation.
    const end = tail.get();
    let after = last?.rid || 0;
    if (last) {
      const row = end?.rid === after ? end : anchor.get(after);
      if (row?.turn_id !== last.turn_id || row.seq !== last.seq) {
        after = commonPrefix(end);
        db.prepare('DELETE FROM temp.tc_search_map WHERE rid>?').run(after);
      }
    }
    // node:sqlite binds Number as REAL. FTS5 needs an INTEGER lower
    // bound to seek directly to the tail rather than scan all documents.
    if (end && end.rid > after) (metadata || append).run(BigInt(after));
    last = end;
    indexedVersion = version;
  }

  function tryRecent({ seek, match, term, w, limit, fetch }) {
    // Sample only to choose a plan, never to exclude rows.
    let size = 257;
    if (!match && !seek) {
      const sample = db.prepare('SELECT 1 FROM (SELECT text FROM tc_fts LIMIT 256) WHERE instr(text,?) LIMIT 16').all(term);
      if (sample.length < 16) {
        // For less frequent terms, try a wider prefix only on a warm map.
        if (sample.length < 2 || !last) return;
        size = 2049;
      }
    }
    // Don't build a large temporary index just to try a short prefix.
    if (!seek && !last && tail.get()?.rid > 262144) return;
    syncMap();
    // Reuse only rowids for the same scope and visibility between writes.
    const key = JSON.stringify([seek, w.sql, w.args]);
    if (prefix?.key !== key || prefix.size !== size) prefix = recentIds(w, seek, key, size);
    const rows = fetch(prefix.ids, true);
    // Do not cut through a timestamp tie. A miss, including a filtered
    // kind, must still be able to find matches arbitrarily far back.
    if (prefix.complete || (rows.length === limit && rows.at(-1).started_at !== prefix.cutoff)) return rows;
  }

  function recentIds(w, seek, key, size) {
    // Try a bounded prefix in newest-first order. A LEFT JOIN includes
    // empty turns so the inner LIMIT can never omit a newer candidate.
    // Scans break ties by FTS rowid. Scoped short queries visit turns
    // in scope order and then each turn's rows in ascending rowid order.
    const tie = seek ? '' : ',m.rid';
    const batch = db.prepare(`SELECT m.rid,t.started_at FROM
      (SELECT id,started_at FROM tc_turns t WHERE ${w.sql} ORDER BY started_at DESC LIMIT ?) t
      LEFT JOIN temp.tc_search_map m ON m.turn_id=t.id
      ORDER BY t.started_at DESC${tie} LIMIT ?`).all(...w.args, size, size);
    const ids = batch.filter(r => r.rid != null).map(r => r.rid);
    return { key, ids, size, complete: batch.length < size, cutoff: batch.at(-1)?.started_at };
  }

  function read(input) {
    // Pin one WAL snapshot for the change check, index refresh and query.
    db.exec('BEGIN');
    try {
      const next = dataVersion.get().data_version;
      if (next !== version) { refreshSchema(); cache.clear(); prefix = null; version = next; }
      const key = JSON.stringify(input, (k, v) => v instanceof Set ? [...v] : v);
      const hit = cache.get(key);
      if (hit && hit.until > performance.now()) return hit.rows;
      const rows = searchRows(db, input, syncMap, tryRecent, !!metadata);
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
