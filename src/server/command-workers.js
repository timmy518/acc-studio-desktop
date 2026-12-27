'use strict';

const { T } = require('./i18n');
const { byLang, CONTEXT_END } = require('./prompts');
const { parallelSetting } = require('./window-settings');

const { AGENTS, MODEL_TOKEN, modelAt, modelEfforts, agyVariants } = require('./model-choices');
const label = value => typeof value === 'string' ? value.trim() : '';
const active = job => job && !job.stopped && job.status === 'running';
const requireValue = (value, message) => { if (!value) throw Error(message); };

// Only options the installed programs actually advertise. Antigravity encodes
// reasoning in the slug. Never send a second, contradictory effort flag.
function workerCatalog(models, installed, availability) {
  const rows = [];
  for (const agent of AGENTS) {
    if (!installed(agent)) continue;
    const options = agent === 'antigravity' ? agyVariants(models[agent]) : models[agent];
    for (const row of options || []) {
      const { slug, name, family, id } = row;
      if (typeof slug !== 'string' || !MODEL_TOKEN.test(slug) || !availability(agent, slug).available) continue;
      rows.push({ agent, model: slug, efforts: modelEfforts(models, agent, row),
        ...(name && name !== slug ? { name } : {}), ...(family ? { family } : {}),
        ...(id ? { resolvedModel: id } : {}), ...(row.isDefault ? { isDefault: true } : {}) });
    }
  }
  return rows;
}

function validateLead(lead, models, expected) {
  const { agent, model = '', effort = '' } = lead;
  const row = modelAt(models, agent, model);
  // No model and no effort explicitly requested lets the CLI use its default.
  requireValue((!model && !effort || row) && (!effort || (agent !== 'antigravity' &&
    modelEfforts(models, agent, row).includes(effort))) &&
    (!expected?.resolvedModel || expected.resolvedModel === row?.id) &&
    (!expected || (expected.model === model && expected.effort === effort)),
    T('지휘 모델이나 추론 강도가 변경되었습니다. 최신 목록에서 다시 선택하세요.'));
  return { model, effort, ...(row?.id && model ? { resolvedModel: row.id } : {}) };
}

function workerChoice(catalog, input) {
  const row = catalog.find(x => x.agent === input?.agent && x.model === input.model);
  requireValue(row && (!input.resolvedModel || row.resolvedModel === input.resolvedModel), T('사용 가능한 하위 모델을 선택하세요. 설치 상태와 구독 한도를 확인하세요.'));
  const effort = label(input.effort) || (row.agent === 'antigravity' ? row.efforts[0] || '' : '');
  requireValue(row.efforts.length ? row.efforts.includes(effort) : !effort,
    T('선택한 하위 모델에서 지원하는 추론 강도를 지정하세요.'));
  const role = label(input.role);
  requireValue(role.length <= 80 && !role.includes(CONTEXT_END), T('역할은 80자 이내로 입력하세요.'));
  return { agent: row.agent, model: row.model, effort, role,
    ...(row.resolvedModel ? { resolvedModel: row.resolvedModel } : {}) };
}

function commandPlan(input, catalog) {
  requireValue(input && ['manual', 'auto'].includes(input.mode), T('지휘 모드를 다시 선택하세요.'));
  requireValue(catalog.length, T('사용 가능한 하위 모델이 없습니다.'));
  if (input.mode === 'auto') return { mode: 'auto' };
  requireValue(Array.isArray(input.workers) && input.workers.length, T('하위 에이전트를 한 명 이상 추가하세요.'));
  return { mode: 'manual', workers: input.workers.map((w, i) => ({ ...workerChoice(catalog, w), slot: i + 1 })) };
}

// A model can request safe or auto, never Bypass. Only the user's
// Antigravity turn can pass Bypass to writable Codex or Antigravity work.
function delegatedMode(parent, agent, requested) {
  const modes = ['readonly', 'safe', 'auto'];
  if (!modes.includes(requested) || requested === 'readonly') return 'readonly';
  if (parent.mode === 'bypass') {
    const inherit = parent.agent === 'antigravity' && (agent === 'codex' || agent === 'antigravity');
    return inherit ? 'bypass' : requested;
  }
  const ceiling = modes.indexOf(parent.mode);
  return ceiling < 0 ? 'readonly' : modes[Math.min(ceiling, modes.indexOf(requested))];
}

function leadPrompt(plan, catalog, inheritBypass) {
  const manual = plan.mode === 'manual';
  const choices = JSON.stringify(manual ? plan.workers : catalog);
  return byLang(
    '[지휘 모드 · 이번 요청 전용] 사용자가 너를 지휘 모델로 지정했다. 사용자의 목표를 구체적인 작업으로 나누고 반드시 agentchat의 command_workers(op="run", tasks=[...])로 직접 지휘하라. ' +
    (manual ? '사용자가 정한 아래 모든 slot에 각각 instruction을 부여하라. 같은 모델도 번호별로 서로 다른 작업자다. 모델과 강도를 바꾸지 마라. ' :
      '작업마다 적임 모델을 직접 선택하라. tasks의 항목마다 instruction, role, difficulty(simple/standard/complex), 선택 이유 reason, agent, model, effort를 지정하라. 단순 조회에는 낮은 강도, 구현에는 중간 강도, 복잡한 설계·검증에는 높은 강도를 우선하되 실제 난이도와 모델의 역량에 맞춰라. status(refresh=true)로 최신 목록과 새 강도를 확인하라. 목록이 바뀌면 다시 조회해 선택하라. 목록에 있는 값만 쓰고 강도가 없으면 생략하라. ') +
    '각 작업자는 새 세션에서 네가 준 지시만 본다. 목적·경로·검증 기준을 명시하고 공유 폴더에서 쓰는 파일이 겹치지 않게 하라. permission은 기본 readonly, 수정은 safe 또는 auto다. ' +
    (inheritBypass ? 'Codex 또는 Antigravity 작업에 safe 또는 auto를 지정하면 사용자가 선택한 권한 무시가 적용된다. 조회 전용 작업은 readonly를 유지하라. ' : '') +
    '같은 모델도 여러 번 병렬로 쓸 수 있다. 독립 작업은 한 번의 run으로 병렬 실행하라. status로 확인하고 message로 지시하거나 stop으로 중단하라. wait=false 또는 시간 초과 시 wait로 결과를 모두 회수하라. 같은 세션에 재지시하려면 followup을 써라. ' +
    '오류를 확인하고 부족한 부분은 재배정하거나 직접 해결하라. 모든 결과를 검증·통합한 후에만 최종 답변하라. 사용자의 추가 지시와 중단을 존중하라. 서버가 전달한 사용자 요청 원문도 반영하고 reply로 수신을 확인하라. 하위 작업에 보내는 추가 지시는 command_workers의 message를 사용하라. 다른 위임 수단은 쓰지 마라. 목록 ' + choices,
    '[Lead mode · this request only] The user chose you to lead. Break down the goal and dispatch work using the agentchat tool command_workers(op="run", tasks=[...]). You must use this tool. ' +
    (manual ? 'Give every listed slot an instruction. Repeated models are separate workers. Keep the assigned models and efforts. ' :
      'Choose the best fit for each task. Set instruction, role, difficulty (simple/standard/complex), reason for the choice, agent, model and effort in each task. Prefer low effort for lookups, medium for implementation and high for difficult design or verification. Adjust to complexity and capability. Use status with refresh=true to discover new models and efforts. If choices change, refresh and choose again. Use only listed options. Omit effort if none are listed. ') +
    'Each worker starts fresh with your instructions. Specify purpose, paths and acceptance criteria. Assign disjoint files for edits in the shared folder. Permission defaults to readonly. Request safe or auto for edits. ' +
    (inheritBypass ? 'Codex and Antigravity tasks requesting safe or auto inherit the user’s Bypass mode. Keep read-only tasks on readonly. ' : '') +
    'You can reuse a model in parallel. Dispatch independent tasks in a single run. Use status, message and stop to supervise. After wait=false or a timeout, collect all results with wait. Use followup for a new instruction in the same worker session. ' +
    'Check failures, reassign or resolve gaps and verify and integrate all results before the final answer. Respect user corrections and stops. Apply original user requests relayed by the server and acknowledge them with reply. Use command_workers message for guidance to workers. Use only this tool for delegation. Choices ' + choices);
}

function workerPrompt(job) {
  const identity = JSON.stringify({ number: job.worker.number, role: job.worker.role, lead: job.delegateFromAgent });
  if (!job.agentTools) return byLang(
    '[하위 에이전트] 이 작업만 맡아 범위 안에서 수행하라. 재위임하지 마라. 질문이 있으면 결과와 함께 보고하라. ',
    '[Worker] Stay within your assignment. Do not delegate. Include any questions with the result. ') +
    identity;
  return byLang(
    '[하위 에이전트] 지휘 모델이 맡긴 아래 작업만 수행하라. 다른 작업자가 같은 폴더에서 일하고 있다. 맡은 범위 밖은 수정하지 마라. 재위임하지 말고 질문은 command_workers(op="ask", message=...)로 지휘 모델에 직접 하라. 결과·검증·변경한 파일·남은 문제를 보고하라. ',
    '[Worker] Complete only the assignment below from the lead. Other workers share this folder. Edit only your assigned files. Do not delegate. Ask the lead directly via command_workers(op="ask", message=...). Report results, verification, changed files and outstanding issues. ') +
    identity;
}

function createCommand({
  jobs, queues, running, getSettings, nextJobId, enqueue, finishJob, modelChoices, hasAgentAvailable,
  refreshModels, applyDefaults, availability, broadcast, messaging: { jobRoot, agentLimitsOf, overTurnLimit, messenger, msgParty },
}) {
  const catalog = job => workerCatalog(modelChoices(), hasAgentAvailable,
    (agent, model) => availability(agent, model, job && jobRoot(job)));
  async function menu(root) {
    await refreshModels(true);
    const models = modelChoices();
    const choices = workerCatalog(models, hasAgentAvailable, (agent, model) => availability(agent, model, root));
    const agents = AGENTS.filter(a => choices.some(x => x.agent === a));
    return { agents, choices, defaults: Object.fromEntries(agents.map(a => {
      const row = modelAt(models, a, '');
      return [a, { efforts: modelEfforts(models, a, row), model: row?.slug || '' }];
    })) };
  }
  function plan(input, lead, root) {
    const plan = commandPlan(input, catalog(root ? { root } : lead));
    requireValue(hasAgentAvailable(lead.agent), T('이 PC에서 지휘 모델을 실행할 수 없습니다.'));
    applyDefaults?.(lead);
    const models = modelChoices();
    if (lead.agent === 'codex' && lead.effort && !lead.model) {
      lead.model = modelAt(models, 'codex', '')?.slug || '';
    }
    lead.commandChoice = validateLead(lead, models, input.resolvedModel ?
      { model: lead.model, effort: lead.effort, resolvedModel: input.resolvedModel } : null);
    const parallel = parallelSetting(getSettings().parallel);
    requireValue(parallel !== 1 || !plan.workers?.some(w => w.agent === lead.agent),
      T('지휘 모델과 같은 실행 도구를 쓰려면 모델별 동시 실행을 2 이상으로 설정하세요.'));
    const perTurn = agentLimitsOf().perTurn;
    requireValue(!perTurn || !(plan.workers?.length > perTurn), T('사용자가 정한 턴당 위임 횟수를 초과합니다.'));
    return plan;
  }

  function choicesFor(lead) {
    const parallel = parallelSetting(getSettings().parallel);
    return catalog(lead).filter(x => parallel !== 1 || x.agent !== lead.agent);
  }
  // Remember what the lead was shown. Even between a status read and a run,
  // a CLI update can redirect an alias to a different model.
  function rememberAliases(lead, options) {
    lead.offeredAliases = new Map(options.filter(x => x.resolvedModel)
      .map(x => [x.agent + '/' + x.model, x.resolvedModel]));
    return options;
  }
  function prepare(job) {
    if (job.worker) {
      const w = job.worker;
      workerChoice(catalog(job), w);
      requireValue(job.agent === w.agent && job.model === w.model && (job.effort || '') ===
        (w.agent === 'antigravity' ? '' : w.effort), T('하위 모델 또는 강도가 변경되어 실행을 중단했습니다.'));
      requireValue(active(jobs.get(job.delegateFrom)), T('지휘 턴이 종료되었습니다.'));
      job.commandPrompt = workerPrompt(job);
      return;
    }
    requireValue(job.agentTools && !job.agyPrint, T('지휘 모드에는 창 도구를 사용할 수 있는 실행 방식이 필요합니다.'));
    validateLead(job, modelChoices(), job.commandChoice);
    const available = choicesFor(job);
    requireValue(available.length, T('사용 가능한 하위 모델이 없습니다.'));
    for (const worker of job.command.workers || []) workerChoice(available, worker);
    if (job.command.mode === 'auto') rememberAliases(job, available);
    job.commandPrompt = leadPrompt(job.command, available, delegatedMode(job, 'codex', 'safe') === 'bypass');
    // State belongs to the turn, including across a live update. Results survive
    // expiration of the short-lived jobs cache until the lead finishes.
    job.assignments = new Map();
  }

  function endChild(job) {
    if (!job || job.status === 'done' || job.stopped) return;
    job.stopped = true;
    if (job.status === 'queued') {
      queues[job.agent] = queues[job.agent].filter(x => x !== job);
      finishJob(job, { ok: false, error: T('대기 중 취소') });
    } else {
      try { job.child?.kill(); } catch { /* already exiting */ }
    }
  }

  function stopChildren(lead) {
    const children = [...(lead.assignments?.keys() || [])].map(id => jobs.get(id)).filter(Boolean);
    // Detach the whole waiting set first. finishJob pumps every queue.
    for (const agent of new Set(children.map(c => c.agent))) {
      queues[agent] = queues[agent].filter(j => j.delegateFrom !== lead.id);
    }
    for (const child of children) endChild(child);
  }

  function checkCompletion(lead) {
    const rows = [...(lead.assignments?.values() || [])];
    const slots = new Set(rows.map(r => r.worker.slot));
    if (!rows.length || lead.command.workers?.some(w => !slots.has(w.slot))) {
      return T('지휘 모델이 지정된 하위 작업을 모두 배정하지 않았습니다.');
    }
    if (rows.some(r => !r.result || !r.collected)) return T('지휘 모델이 모든 결과를 확인하기 전에 종료했습니다.');
    return '';
  }

  function pick(lead, task, available, busy, previous) {
    const instruction = label(task?.instruction);
    requireValue(instruction && !instruction.includes(CONTEXT_END), T('하위 작업의 지시가 비어 있습니다.'));
    const plan = lead.command;
    let choice;
    if (previous) {
      requireValue(previous.result?.sessionId && previous.collected && !previous.continued, T('이어갈 수 있는 하위 세션이 없습니다.'));
      workerChoice(available, previous.worker);
      choice = { ...previous.worker, previous: previous.id };
    } else if (plan.mode === 'manual') {
      choice = plan.workers.find(w => w.slot === task.slot);
      requireValue(choice && !['agent', 'model', 'effort', 'role'].some(k => task[k] && task[k] !== choice[k]),
        T('사용자가 지정한 하위 에이전트 번호와 설정을 유지하세요.'));
      workerChoice(available, choice);
    } else {
      choice = workerChoice(available, task);
      const offered = lead.offeredAliases?.get(choice.agent + '/' + choice.model);
      requireValue(!offered || choice.resolvedModel === offered,
        T('모델 별칭이 가리키는 모델이 바뀌었습니다. status로 목록을 다시 확인하세요.'));
      requireValue(['simple', 'standard', 'complex'].includes(task.difficulty) && label(task.reason),
        T('작업 난이도와 모델·강도 선택 이유를 입력하세요.'));
      choice.difficulty = task.difficulty;
      choice.reason = task.reason.trim().slice(0, 300);
    }
    if (choice.slot) {
      requireValue(!busy.has(choice.slot), T('이미 작업 중인 번호입니다. 다른 번호를 사용하거나 완료를 기다리세요.'));
      busy.add(choice.slot);
    }
    const limit = parallelSetting(getSettings().parallel);
    requireValue(limit === 'unlimited' || [...running[choice.agent]].filter(j => j.command).length < limit,
      T('지휘 모델이 이 모델의 동시 실행 자리를 모두 사용 중입니다. 다른 모델을 선택하거나 한도를 조정하세요.'));
    // A follow-up may continue a worker that already inherited Bypass.
    // Validate the requested level separately from that effective permission.
    const want = task.permission || previous?.requested || previous?.mode || 'readonly';
    requireValue(['readonly', 'safe', 'auto'].includes(want), T('하위 작업 권한을 확인하세요.'));
    const mode = delegatedMode(lead, choice.agent, want);
    return { choice, instruction, mode, requested: want, previous };
  }

  function start(lead, { choice, instruction, mode, requested, previous }) {
    const id = nextJobId();
    const worker = { ...choice, number: lead.assignments.size + 1, lead: lead.id };
    const job = {
      id, agent: worker.agent, cwd: lead.cwd, mode, model: worker.model,
      effort: worker.agent === 'antigravity' ? '' : worker.effort,
      root: jobRoot(lead), resumeId: previous?.result.sessionId || null, fork: false,
      text: byLang('[위임] ', '[Delegated task] ') + instruction,
      attachments: [], status: 'new', createdAt: new Date().toISOString(),
      kind: 'delegate', relayKind: 'delegate', relayDepth: (lead.relayDepth || 0) + 1,
      delegateFrom: lead.id, delegateFromAgent: lead.agent, worker,
      promptSource: { kind: 'delegate', agent: lead.agent, number: worker.number },
    };
    if (previous) previous.continued = id;
    const row = { id, worker, mode, requested };
    row.done = new Promise(resolve => {
      job.onDone = j => {
        const answer = String(j.workerAnswer || j.text_out || '');
        row.result = {
          ok: !!j.ok, end: j.end, error: j.error || null, sessionId: j.sessionId || null,
          answer: answer.slice(0, 20000), truncated: answer.length > 20000,
          files: (j.files || []).map(f => f.path),
        };
        resolve();
        broadcast('job.note', { jobId: lead.id, note: T('하위 작업 #{0} · {1} · {2}', worker.number, worker.model,
          j.ok ? T('완료') : j.error || T('중단')) });
      };
    });
    lead.assignments.set(id, row);
    broadcast('job.note', { jobId: lead.id, note: T('하위 작업 #{0} · {1} · {2}', worker.number,
      [worker.model, worker.effort].filter(Boolean).join(' · '), instruction.slice(0, 100)) });
    enqueue(job);
    return row;
  }

  function view(row, collect) {
    const job = jobs.get(row.id);
    const info = { id: row.id, ...row.worker, permission: row.mode, status: row.result ? 'done' : job?.status };
    if (!row.result) return { ...info, partial: String(job?.text_out || '').slice(-1500) };
    if (collect) row.collected = true;
    return { ...info, collected: !!row.collected, ...(collect ? row.result : { ok: row.result.ok }) };
  }

  async function collect(lead, rows, b) {
    const pending = rows.filter(r => !r.result);
    let timer, asked;
    if (pending.length && b.wait !== false) {
      const seconds = Math.max(1, Math.min(1500, Number(b.timeout_sec) || 600));
      asked = messenger.incoming(lead.id);
      try {
        await Promise.race([
          Promise.all(pending.map(r => r.done)), asked.promise,
          new Promise(resolve => { timer = setTimeout(resolve, seconds * 1000); }),
        ]);
      } finally { clearTimeout(timer); asked.cancel(); }
    }
    return { ok: true, pending: rows.some(r => !r.result), workers: rows.map(r => view(r, true)) };
  }

  async function execute(me, b) {
    requireValue(active(me) && (me.command || me.worker), T('실행 중인 지휘 작업에서만 사용할 수 있습니다.'));
    const op = b.op;
    const lead = me.command ? me : jobs.get(me.delegateFrom);
    requireValue(active(lead) && lead.assignments && (!me.worker || (op === 'ask' && lead.assignments.has(me.id))),
      T('이 작업을 지휘할 수 없습니다.'));
    if (refreshModels && (op === 'run' || op === 'followup' || (op === 'status' && lead.command.mode === 'auto'))) {
      await refreshModels(op !== 'status' || b.refresh === true);
      requireValue(active(lead), T('지휘 턴이 종료되었습니다.'));
    }
    const all = [...lead.assignments.values()];
    const selected = b.id ? lead.assignments.get(b.id) : null;
    if (b.id || ['stop', 'message', 'followup'].includes(op)) {
      requireValue(selected, T('이 지휘 턴에서 배정한 작업 번호가 아닙니다.'));
    }
    if (op === 'status') {
      return { ok: true, plan: lead.command, ...(lead.command.mode === 'auto' ? { catalog: rememberAliases(lead, choicesFor(lead)) } : {}),
        workers: (selected ? [selected] : all).map(r => view(r, false)) };
    }
    if (op === 'wait') return collect(lead, selected ? [selected] : all.filter(r => !r.collected), { ...b, wait: true });
    if (op === 'stop') {
      endChild(jobs.get(selected.id));
      return { ok: true, worker: view(selected, true) };
    }
    if (op === 'message' || op === 'ask') {
      const to = op === 'ask' ? lead : jobs.get(selected.id);
      requireValue(active(to) && to !== me && label(b.message), T('실행 중인 상대와 보낼 내용이 필요합니다.'));
      const over = overTurnLimit(me);
      if (over) throw Error(over);
      // A command is addressed to one exact job. Never convert a missed
      // question into an unrelated fresh turn in the main conversation.
      const from = msgParty(me);
      if (me.worker) from.label += ` · #${me.worker.number} (${me.id})`;
      const m = messenger.post({ kind: 'question', from, to: msgParty(to),
        text: label(b.message), meta: { exactJob: true, guidance: op === 'message' } });
      await messenger.pump(to.id);
      return { ok: m.state !== 'undeliverable', messageId: m.id, state: m.state, error: m.error };
    }
    requireValue(op === 'run' || op === 'followup', T('지휘 작업 종류를 확인하세요.'));
    const tasks = op === 'followup' ? [b] : b.tasks;
    requireValue(Array.isArray(tasks) && tasks.length, T('하위 작업을 한 개 이상 지정하세요.'));
    const limits = agentLimitsOf();
    requireValue(!limits.depth || (lead.relayDepth || 0) < limits.depth, T('사용자가 정한 위임 단계 제한에 도달했습니다.'));
    requireValue(!limits.perTurn || (lead.agentOut || 0) + tasks.length <= limits.perTurn,
      T('사용자가 정한 턴당 위임 횟수를 초과합니다.'));
    const available = catalog(lead);
    const busy = new Set(all.filter(r => !r.result).map(r => r.worker.slot));
    // Validate the entire batch before enqueuing even the first item.
    const batch = tasks.map(t => pick(lead, t, available, busy, op === 'followup' ? selected : null));
    lead.agentOut = (lead.agentOut || 0) + batch.length;
    return collect(lead, batch.map(item => start(lead, item)), b);
  }

  return { menu, refreshModels, plan, prepare, execute, stopChildren, checkCompletion };
}

module.exports = { delegatedMode, workerCatalog, workerChoice, commandPlan, createCommand };
