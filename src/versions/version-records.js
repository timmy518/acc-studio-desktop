'use strict';

const crypto = require('node:crypto');
const { T } = require('../server/i18n');
const { relatedRuns } = require('./version-queries');
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

// Only the detail page needs the event stream, descendants and related
// runs. Recording a turn or restoring a file needs just one checkpoint.
function readCheckpoint(store, version) {
  const r=store.db.prepare('SELECT * FROM runs WHERE id=?').get(version);
  if(!r) throw Error(T('작업 버전을 찾을 수 없습니다'));
  if (store.db.prepare('SELECT 1 FROM detached_versions WHERE version=?').get(version)) r.detached = true;
  r.initial=JSON.parse(r.initial);r.final=JSON.parse(r.final);
  const review = store.review(version);
  if (review) {
    r.reviewedCommits = review.commits;
    r.final.changes = review.changes;
    r.final.unknown = [];
  }
  return r;
}

function completionRecord(db, version) {
  const row = db.prepare(`SELECT r.folder,r.project,
    coalesce(c.changes,json_extract(r.final,'$.changes')) AS changes
    FROM runs r LEFT JOIN reviewed_changes c ON c.version=r.id WHERE r.id=?`).get(version);
  if (!row) throw Error(T('작업 버전을 찾을 수 없습니다'));
  return { folder: row.folder, project: row.project, final: { changes: JSON.parse(row.changes || '[]') } };
}

function recordDetail(store, version) {
  const r = readCheckpoint(store, version);
  r.status=r.final?(r.final.ok?'성공':'실패·중단'):(store.active.has(version)?'실행 중':'종료 기록 없음');
  r.events=store.db.prepare('SELECT seq,at,type,body FROM events WHERE run=? ORDER BY seq').all(version).map(e=>({...e,body:JSON.parse(e.body)}));
  const reported=r.events.filter(e=>e.type==='agent.ready').map(e=>e.body);
  r.observedConfigVersion=hash(JSON.stringify({requested:r.initial.configVersion,model:r.final?.model??null,reported}));
  r.children=store.db.prepare("SELECT id,folder,json_extract(initial,'$.agent') agent,substr(json_extract(initial,'$.request'),1,120) request FROM runs WHERE parent=? ORDER BY rowid").all(r.id);
  r.branches=store.db.prepare('SELECT folder,point FROM forks WHERE source=? ORDER BY rowid').all(r.id);
  r.related = relatedRuns(store.db, r.id, r.initial);
  return r;
}

module.exports = { readCheckpoint, completionRecord, recordDetail };
