'use strict';

// The work_branch tool uses Studio for the checkout, file comparisons and writes.
// live-view.js checks the per-turn key before it calls workBranch. A branch job works
// in its own copy, outside the conversation's queue for turns in the original folder.
// Load the Studio helpers only when the corresponding operation needs them.
const BRANCH_RANK = { readonly: 0, plan: 0, safe: 1, auto: 2, bypass: 3 };

function createWorkBranch({
  versions, T, NAME, broadcast, hasAgentAvailable, availability, agentLimitsOf, jobRoot, lastChoiceFor,
  EFFORT_RE, findConversation, byLang, CONTEXT_END, attachToConversation, enqueue, approvalAsk,
  nextJobId,
}) {
  async function workBranch(me, b) {
    const B = require('../studio/core/studio-branch'), op = String(b.op || 'status');
    if (me.noRelay && op === 'run') throw Error('이 턴은 다른 모델에 위임할 수 없다.');
    const where = B.projectOf(versions, me.cwd);
    if (['fork', 'run', 'merge', 'close'].includes(op) && !(BRANCH_RANK[me.mode] >= 1))
      throw Error('이 턴은 읽기 전용이라 분기를 만들거나 바꿀 수 없다(status·diff만 된다). 필요하면 사용자에게 안전 이상 권한으로 다시 맡겨 달라고 하라.');
    if (op === 'status') return B.status(versions, where.p);
    if (op === 'fork') {
      if (!me.version) throw Error('이 턴에는 작업 기록이 없어 분기를 만들 수 없다.');
      const r = B.fork(versions, { ...where, record: versions.record(me.version), owner: String(b.agent || ''), title: b.title });
      broadcast('job.note', { jobId: me.id, note: T`${NAME[r.owner]} 분기를 만들었다: ${r.title}` });
      return { ...r, next: 'run으로 담당 모델에게 이 분기 작업을 맡기고, 끝나면 diff로 보고 merge로 이 폴더에 합쳐라.' };
    }
    const t = B.branchOf(versions, where.p, b.branch);
    if (op === 'diff') return B.diff(versions, where.p, t, b.path ? String(b.path) : '');
    if (op === 'close') {
      const r = B.close(versions, where.p, t);
      broadcast('job.note', { jobId: me.id, note: T`분기를 닫았다: ${t.title}` });
      return r;
    }
    if (op === 'run') return branchRun(me, where, t, b);
    if (op === 'merge') return branchMerge(me, where, t, b);
    throw Error('op는 status·fork·run·diff·merge·close 중 하나다.');
  }

  async function branchRun(me, where, t, b) {
    const B = require('../studio/core/studio-branch');
    if (t.state !== 'open') throw Error(`열린 분기에만 작업을 맡길 수 있다 (지금 상태: ${t.state})`);
    const target = t.owner;
    if (target !== 'claude' && !hasAgentAvailable(target)) throw Error(`${NAME[target]}가 이 PC에 없다`);
    const depth = me.relayDepth || 0, { depth: maxDepth, perTurn } = agentLimitsOf?.() || {};
    if (maxDepth && depth >= maxDepth) throw Error(`위임·전달 사슬이 사용자가 정한 ${maxDepth}단계에 닿아 더 맡길 수 없다. 사용자에게 알려라.`);
    const instruction = String(b.instruction || '').trim();
    if (!instruction) throw Error('instruction이 비어 있다.');
    if (me.branchRuns >= 6) throw Error('한 턴에 분기 작업은 6번까지 맡길 수 있다.');
    if (perTurn && (me.agentOut || 0) >= perTurn) throw Error(`한 턴에 다른 모델에게 보내거나 맡기는 일은 사용자가 정한 ${perTurn}번까지다.`);
    const mine = me.mode === 'plan' ? 'readonly' : me.mode;
    const want = ['readonly', 'safe', 'auto'].includes(b.permission) ? b.permission : (mine === 'readonly' ? 'readonly' : 'safe');
    const mode = BRANCH_RANK[want] > BRANCH_RANK[mine] ? mine : want; // never more than the calling turn's own permission
    const myRoot = jobRoot(me);
    const lc = myRoot ? lastChoiceFor(myRoot, target) : { model: '', effort: '' };
    const model = /^[a-z0-9.\-]{0,40}$/i.test(String(b.model || '')) ? String(b.model || '') : '';
    const effort = EFFORT_RE.test(String(b.effort || '')) ? String(b.effort || '') : '';
    if (availability && !availability(target, model || lc.model, myRoot)?.available) {
      throw Error(`${NAME[target]}의 구독 한도가 남지 않았다. 다른 모델에 맡기거나 직접 하라.`);
    }
    const folder = B.ensureCheckout(versions, where.p, t);
    me.branchRuns = (me.branchRuns || 0) + 1;
    me.agentOut = (me.agentOut || 0) + 1;
    const conv = myRoot ? findConversation(myRoot) : null;
    const by = byLang(`'${(conv && conv.name) || NAME[me.agent] + ' 대화'}'의 ${NAME[me.agent]}`, `${NAME[me.agent]} in '${(conv && conv.name) || NAME[me.agent] + ' conversation'}'`);
    const text = byLang(`[분기 작업 · ${by}가 맡김] 아래는 사용자가 아니라 같은 대화의 다른 모델이 맡긴 작업이다. 지금 작업 폴더는 이 프로젝트의 분기 사본('${t.title}')이고 담당은 너다. 이 폴더 안에서만 고치고 원래 프로젝트 폴더는 건드리지 마라. 합치기는 맡긴 모델이 한다. 네가 할 일은 아래 [분기 작업] 한 가지뿐이다.\n${CONTEXT_END}\n[분기 작업] ${instruction}\n\n답은 맡긴 쪽이 바로 쓸 수 있게 결과부터 적어라. 바꾼 파일과, 하지 못했거나 확인하지 못한 것이 있으면 덧붙여라.`,
      `[Branch task · from ${by}] Below is a task handed over not by the user but by another model of the same conversation. The working folder is now a branch copy of this project ('${t.title}'), and it is yours. Change things inside this folder only and leave the original project folder alone. The delegating model does the merge. Your only job is the [Branch task] below.\n${CONTEXT_END}\n[Branch task] ${instruction}\n\nStart your answer with the result, so the delegating side can use it right away. Add the files you changed, and anything you could not do or could not check.`);
    const job = {
      id: nextJobId(), agent: target, text, cwd: folder, mode, model: model || lc.model, effort: effort || lc.effort,
      attachments: [], resumeId: null, fork: false, status: 'new', createdAt: new Date().toISOString(),
      relayFrom: myRoot || 'agent', relayBy: 'agent', relayKind: 'delegate', relayDepth: depth + 1,
      kind: 'delegate', delegateFrom: me.id, delegateFromAgent: me.agent, branchOf: t.id,
    };
    if (myRoot) attachToConversation(job, myRoot, false);
    const done = new Promise(resolve => {
      job.onDone = j => {
        broadcast('job.note', {
          jobId: me.id,
          note: T`${j.ok ? '✓' : '⚠'} ${NAME[target]} 분기 작업 ${j.ok ? T('끝남') : T('실패')}: ${String(j.text_out || j.error || '').replace(/\s+/g, ' ').slice(0, 100)}`,
        });
        resolve(j);
      };
    });
    broadcast('job.note', { jobId: me.id, note: T`${NAME[target]}에 분기 작업을 맡김(${t.title}): ${instruction.slice(0, 100)}` });
    enqueue(job);
    if (b.wait === false) return {
      ok: true, branch: t.id, childJobId: job.id, agent: target,
      note: '기다리지 않고 돌아왔다. 결과는 delegate_status(child_job_id)로, 분기는 status·diff로 확인하라.',
    };
    const limit = Math.min(Math.max(Number(b.timeout_sec) || 600, 30), 1500) * 1000;
    const j = await Promise.race([done, new Promise(r => setTimeout(() => r(null), limit))]);
    if (!j) return {
      ok: false, running: true, branch: t.id, childJobId: job.id, agent: target,
      note: `${limit / 1000}초 안에 끝나지 않았다. 계속 진행 중이니 delegate_status(child_job_id)로 확인하라.`,
    };
    let changed = [];
    try {
      const now = versions.studio.task(where.p, t.id);
      changed = B.changedPaths(versions.studio.rev(where.p, now.base).tree.files, versions.studio.rev(where.p, now.tip).tree.files);
    } catch (e) { /* unreadable revision */ }
    return {
      ok: !!j.ok, branch: t.id, agent: target, childJobId: j.id,
      answer: String(j.text_out || '').slice(0, 20000), error: j.error || null, branchChanged: changed.slice(0, 100),
      ...(j.ok ? { next: 'diff로 확인하고 merge로 이 폴더에 합쳐라.' } : {}),
    };
  }

  async function branchMerge(me, where, t, b) {
    const B = require('../studio/core/studio-branch'), gate = require('../studio/ops/studio-gate');
    const prep = B.prepareMerge(versions, { ...where, t, choices: Array.isArray(b.choices) ? b.choices : [] });
    if (prep.conflicts) return {
      ok: false, branch: t.id, conflicts: prep.conflicts,
      next: '양쪽이 같은 곳을 바꾼 파일이다. choices에 파일마다 use=folder(이 폴더 쪽)·branch(분기 쪽)·base(분기 전)·text(직접 합친 전체 내용, text에 넣음)를 정해 merge를 다시 부르거나, run으로 분기를 고친 뒤 다시 합쳐라.',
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
