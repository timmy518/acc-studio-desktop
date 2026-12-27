'use strict';

// The work_branch tool uses Studio for the checkout, file comparisons and writes.
// Branch operations manage copies only. Worker creation belongs to command_workers.
// Load the Studio helpers only when the corresponding operation needs them.
const BRANCH_RANK = { readonly: 0, plan: 0, safe: 1, auto: 2, bypass: 3 };

function createWorkBranch({
  versions, T, NAME, broadcast, approvalAsk,
}) {
  async function workBranch(me, b) {
    const B = require('../studio/core/studio-branch'), op = String(b.op || 'status');
    if (['fork', 'run', 'merge', 'close'].includes(op) && !(BRANCH_RANK[me.mode] >= 1))
      throw Error('이 턴은 읽기 전용이라 분기를 만들거나 바꿀 수 없다(status·diff만 된다). 필요하면 사용자에게 안전 이상 권한으로 다시 맡겨 달라고 하라.');
    if (op === 'run') throw Error('분기 도구로 모델을 실행할 수 없습니다. 작업 위임은 지휘 모드에서만 가능합니다.');
    const where = B.projectOf(versions, me.cwd);
    if (op === 'status') return B.status(versions, where.p);
    if (op === 'fork') {
      if (!me.version) throw Error('이 턴에는 작업 기록이 없어 분기를 만들 수 없다.');
      const r = B.fork(versions, { ...where, record: versions.record(me.version), owner: String(b.agent || ''), title: b.title });
      broadcast('job.note', { jobId: me.id, note: T`${NAME[r.owner]} 분기를 만들었다: ${r.title}` });
      return r;
    }
    const t = B.branchOf(versions, where.p, b.branch);
    if (op === 'diff') return B.diff(versions, where.p, t, b.path ? String(b.path) : '');
    if (op === 'close') {
      const r = B.close(versions, where.p, t);
      broadcast('job.note', { jobId: me.id, note: T`분기를 닫았다: ${t.title}` });
      return r;
    }
    if (op === 'merge') return branchMerge(me, where, t, b);
    throw Error('op는 status·fork·diff·merge·close 중 하나다.');
  }

  async function branchMerge(me, where, t, b) {
    const B = require('../studio/core/studio-branch'), gate = require('../studio/ops/studio-gate');
    const prep = B.prepareMerge(versions, { ...where, t, choices: Array.isArray(b.choices) ? b.choices : [] });
    if (prep.conflicts) return {
      ok: false, branch: t.id, conflicts: prep.conflicts,
      next: '양쪽이 같은 곳을 바꾼 파일이다. choices에 파일마다 use=folder(이 폴더 쪽)·branch(분기 쪽)·base(분기 전)·text(직접 합친 전체 내용, text에 넣음)를 정해 merge를 다시 부르세요.',
    };
    const spec = B.specOf(versions, where.p);
    const hits = gate.findProtectedChanges(prep.ours.files, prep.merged.files, spec);
    const requireReview = !!(spec.gates && spec.gates.requireReview);
    let approvedBy = 'auto';
    // Project review applies even in auto mode. Bypass and a prior grant skip the
    // approval card. The checks below still run before any change is applied.
    if (prep.changed.length && me.mode !== 'bypass' &&
        (me.mode !== 'auto' || requireReview || hits.length > 0) &&
        !(me.allowTools && me.allowTools.has('분기 합치기'))) {
      const list = prep.changed.slice(0, 40).join(', ') + (prep.changed.length > 40 ? T` 외 ${prep.changed.length - 40}개` : '');
      const summary = [T`${NAME[t.owner]} 분기 '${t.title}'을 이 폴더에 합칩니다: ${where.folder}`, T`바뀌는 파일 ${prep.changed.length}개: ${list}`,
        hits.length ? T`시험·보안·설정 파일 포함: ${hits.slice(0, 10).join(', ')}` : '', requireReview ? T('이 프로젝트 구성은 사람 검토를 요구합니다.') : '',
        T('허용하면 구문·보안 검사와 (있으면) 시험을 거친 뒤 파일을 씁니다.')].filter(Boolean).join('\n');
      const ans = await approvalAsk(me, { tool: '분기 합치기', summary, input: { branch: t.id, folder: where.folder, files: prep.changed.slice(0, 200) } });
      if (!ans || ans.behavior !== 'allow') return { ok: false, branch: t.id, error: '사용자가 합치기를 허용하지 않았다' + (ans && ans.message ? ` (${ans.message})` : '') + '. 그대로 보고하라.' };
      if (me.status !== 'running' || me.stopped) return { ok: false, branch: t.id, error: '턴이 끝나 합치지 않았다.' };
      approvedBy = 'user';
    }
    const evidence = await gate.check(versions, prep.ours, prep.merged, B.gateSpec(spec));
    if (me.status !== 'running' || me.stopped) return { ok: false, branch: t.id, error: '턴이 끝나 합치지 않았다.' };
    if (!evidence.ok) return { ok: false, branch: t.id, error: '검사를 통과하지 못해 합치지 않았다: ' + evidence.error, checks: evidence.steps };
    const r = B.applyMerge(versions, { ...where, prep, evidence, approvedBy, by: me.version || null });
    broadcast('job.note', { jobId: me.id, note: T`${NAME[t.owner]} 분기를 합쳤다(${t.title}) · 파일 ${r.written.length + r.removed.length}개` });
    return { ok: true, ...r, ...(hits.length ? { protectedFiles: hits.slice(0, 20) } : {}) };
  }

  return { workBranch };
}

module.exports = { createWorkBranch };
