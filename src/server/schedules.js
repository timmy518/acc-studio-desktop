'use strict';
// Scheduled prompts and daily digests. State and job IDs come from the running
// server; this factory does not start timers or call a model on its own.
const fs = require('fs');
const path = require('path');

function createSchedules({
  getSessions, getCache, isRestarting, nextJobId,
  LOG, T, byLang, asAgent, asMode, attachToConversation, saveSessions,
  broadcast, enqueue, kstDay, refresh, conversationList, holdWork, askHaiku,
  AGENTS, NAME,
}) {
  // Missed schedule runs: ⚙ 「놓친 예약 실행」 (settings.missedRuns) and a schedule's own choice. 'skip' (the default) or the most hours a run
  // may be late and still start once the server is back; 'always' has no limit. '' on a schedule follows ⚙.
  const MISSED_CHOICES = ['skip', '1h', '3h', '6h', '12h', '24h', 'always'];
  function missedGraceMs(sch) {
    const v = MISSED_CHOICES.includes(sch && sch.missed) ? sch.missed : (MISSED_CHOICES.includes(getSessions().settings.missedRuns) ? getSessions().settings.missedRuns : 'skip');
    if (v === 'skip') return 3 * 60 * 1000; // a few minutes late is only the 30-second tick, not a missed run
    if (v === 'always') return Infinity;
    return Number(v.slice(0, -1)) * 3600 * 1000;
  }
  const DIGEST_DIR = path.join(path.dirname(LOG), 'digests');
  let formatter;
  function kstParts(d) {
    formatter ??= new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
    const p = {}; for (const x of formatter.formatToParts(d)) p[x.type] = x.value;
    return { y: +p.year, m: +p.month, d: +p.day, hh: +p.hour % 24, mm: +p.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
  }
  // A tick or schedule listing shares one timestamp. Keep only its parts
  // internally so a caller mutating the public kstParts result cannot affect it.
  let lastTime, lastParts;
  function dueParts(now) {
    const time = now.getTime();
    if (time !== lastTime) {
      lastParts = kstParts(now);
      lastTime = time;
    }
    return lastParts;
  }
  const allowedDay = (sch, t) => !sch.days || !sch.days.length || sch.days.includes(kstParts(new Date(t)).wd);
  function lastDue(sch, now) { // the most recent scheduled moment at or before now (KST = UTC+9, no DST)
    const [hh, mm] = String(sch.time || '09:00').split(':').map(Number); const k = dueParts(now);
    for (let back = 0; back < 8; back++) { const t = Date.UTC(k.y, k.m - 1, k.d - back, hh - 9, mm); if (t <= now.getTime() && allowedDay(sch, t)) return t; }
    return null;
  }
  function nextDue(sch, now) {
    const [hh, mm] = String(sch.time || '09:00').split(':').map(Number); const k = dueParts(now);
    for (let ahead = 0; ahead < 8; ahead++) { const t = Date.UTC(k.y, k.m - 1, k.d + ahead, hh - 9, mm); if (t > now.getTime() && allowedDay(sch, t)) return t; }
    return null;
  }
  function runSchedule(sch, why) {
    if (sch.kind === 'digest') return runDigest(sch, why);
    if (!sch.text || !sch.cwd || !fs.existsSync(sch.cwd)) { sch.lastRun = new Date().toISOString(); sch.lastResult = { ok: false, error: T('폴더나 지시가 비어 있습니다'), at: sch.lastRun }; saveSessions(); return null; }
    const job = { id: nextJobId(), agent: asAgent(sch.agent), text: sch.text, cwd: sch.cwd, mode: asMode(sch.mode), model: sch.model || '', effort: sch.effort || '', attachments: [], resumeId: null, fork: false, status: 'new', createdAt: new Date().toISOString(), kind: 'schedule', scheduleId: sch.id, scheduleName: sch.name };
    if (sch.conv === 'same' && sch.root) { try { attachToConversation(job, sch.root, false); } catch (e) { /* start fresh */ } }
    job.onDone = j => {
      sch.lastRun = j.finishedAt; sch.lastResult = { ok: j.ok, error: j.error || null, sessionId: j.sessionId || null, at: j.finishedAt, why };
      const root = j.root || j.sessionId;
      if (root) { if (sch.conv === 'same' && !sch.root) sch.root = root; if (!getSessions().names[root]) getSessions().names[root] = `◷ ${sch.name || byLang('예약', 'Schedule')}${sch.conv === 'same' ? '' : ' ' + kstDay(j.finishedAt).slice(5)}`; }
      saveSessions(); broadcast('schedule.ran', { id: sch.id, name: sch.name, ok: j.ok, error: j.error || null, root: root || null });
    };
    sch.lastRun = new Date().toISOString(); saveSessions(); // marked now so a long run is not started twice
    broadcast('schedule.start', { id: sch.id, name: sch.name, jobId: job.id, why });
    enqueue(job);
    return { jobId: job.id };
  }
  async function runDigest(sch, why) {
    const now = new Date(); const since = new Date(now.getTime() - 24 * 3600 * 1000).toISOString(); const date = kstDay(now);
    refresh();
    const list = getCache().entries.filter(e => String(e.ts) > since);
    sch.lastRun = now.toISOString(); saveSessions();
    if (!list.length) { sch.lastResult = { ok: false, error: T('지난 24시간 기록이 없습니다'), at: now.toISOString() }; saveSessions(); broadcast('digest.ready', { date, empty: true }); return { error: T('지난 24시간 기록이 없습니다') }; }
    // Preserve the first match (including duplicate memberships) and the
    // original entry order, even when different sessions share a display name.
    const names = new Map();
    for (const c of conversationList(true)) {
      for (const sid of c.members) if (!names.has(sid)) names.set(sid, c.name);
    }
    const groups = new Map();
    for (const e of list) {
      const sid = e.session_id;
      const name = names.has(sid) ? names.get(sid) : String(sid).slice(0, 8);
      let group = groups.get(name);
      if (!group) groups.set(name, group = []);
      group.push(e);
    }
    let text = '', used = 0, shown = 0;
    for (const [name, es] of groups) {
      let block = `## ${name} (${es[0].project || ''})\n`;
      for (const e of es) {
        block += `- ${e.role === 'user' ? require('./prompts').sourceLabel(e, byLang) : NAME[e.agent] || e.agent} ${String(e.ts).slice(11, 16)}Z: ${String(e.summary || '').replace(/\s+/g, ' ').slice(0, 500)}\n`;
        if (used + block.length > 40000) break;
      }
      if (used + block.length > 40000) { text += '\n' + byLang(`(기록이 많아 ${groups.size - shown}개 대화는 생략)`, `(${groups.size - shown} more conversations left out: too many records)`) + '\n'; break; }
      text += block + '\n'; used += block.length; shown++;
    }
    const release = holdWork(T('하루 요약(다이제스트)을 쓰는 중입니다. 끝난 뒤 다시 시작하세요')); let md; // the run is already marked as done for today, so a restart now would lose it
    try { md = await askHaiku(byLang(`다음은 지난 24시간 동안 사용자와 AI(${AGENTS.map(a => NAME[a]).join('·')})가 나눈 대화 기록이다(대화별로 묶음, 시각은 UTC). 한국어 마크다운으로 "오늘의 작업 다이제스트"를 써라. 구성: 1) 한 줄 총평 2) 대화별로 한 항목씩, 무엇을 했고 무엇이 결정·완성됐는지 1~3줄 3) 남은 일·주의할 점 목록. 추측하지 말고 기록에 있는 것만 적어라. 전체 25줄 이내.`,
      `Below is the record of what the user and AI (${AGENTS.map(a => NAME[a]).join(', ')}) said in the last 24 hours (grouped by conversation, times in UTC). Write "Today's work digest" in English Markdown. Structure: 1) a one-line overview 2) one item per conversation: what was done and what was decided or finished, in 1 to 3 lines 3) a list of what is left and what to watch out for. Do not guess: write only what is in the record. At most 25 lines in all.`) + `\n\n${text}`, 180000, 'digest'); } finally { release(); }
    if (!md) { sch.lastResult = { ok: false, error: T('요약 생성 실패(Claude 호출 실패)'), at: now.toISOString() }; saveSessions(); return { error: T('요약 생성 실패(Claude 호출 실패)') }; }
    fs.mkdirSync(DIGEST_DIR, { recursive: true });
    const head = byLang(`# ${date} 다이제스트\n\n- 만든 시각: ${now.toISOString()} (${why})\n- 대상: 지난 24시간 기록 ${list.length}건, 대화 ${groups.size}개\n\n`, `# Digest ${date}\n\n- Made at: ${now.toISOString()} (${({ '수동 실행': 'run by hand', '예정 시각': 'at the scheduled time', '놓친 실행 보충': 'a missed run made up' })[why] || why})\n- Covers: ${list.length} records of the last 24 hours, ${groups.size} conversations\n\n`);
    fs.writeFileSync(path.join(DIGEST_DIR, `${date}.md`), head + md + '\n');
    sch.lastResult = { ok: true, at: now.toISOString(), file: date }; saveSessions();
    broadcast('digest.ready', { date });
    return { ok: true, date, text: head + md };
  }
  function digestList() { try { return fs.readdirSync(DIGEST_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse().map(f => ({ date: f.slice(0, 10), size: fs.statSync(path.join(DIGEST_DIR, f)).size })); } catch (e) { return []; } }
  function tickSchedules() {
    if (isRestarting()) return; // the next start picks up what is due
    const now = new Date();
    for (const sch of getSessions().schedules) {
      if (!sch.enabled) continue;
      const due = lastDue(sch, now); if (!due) continue;
      if (sch.lastRun && new Date(sch.lastRun).getTime() >= due) continue;
      const late = now.getTime() - due;
      const grace = missedGraceMs(sch);
      if (late > grace) { if (sch.skippedDue !== due) { sch.skippedDue = due; sch.lastResult = { ok: false, error: T('예정 시각을 놓쳐 건너뜀(그때 서버가 꺼져 있었음)'), at: now.toISOString() }; saveSessions(); } continue; }
      try { Promise.resolve(runSchedule(sch, late > 2 * 60 * 1000 ? '놓친 실행 보충' : '예정 시각')).catch(() => {}); } catch (e) { /* ignore */ }
    }
  }

  return { MISSED_CHOICES, DIGEST_DIR, missedGraceMs, kstParts, lastDue, nextDue,
    runSchedule, runDigest, digestList, tickSchedules };
}

module.exports = { createSchedules };
