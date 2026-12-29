'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');
const { secretName } = require('./file-view');
const { byLang } = require('./prompts');
const { deniedAssignment, deniedMessage, leadOnly, userOnly, carriedInstruction, relayError } = require('./agent-command');

// Settings are available only on a direct turn. This never grants a model the user's identity.
function settingsToolOn(job) {
  return !job.kind && !job.studioWorkflow && !job.debateId && !job.teamRun && !job.branchOf && !job.delegateFrom && !job.review && !job.relayFrom;
}

function within(root, file) {
  const rel = path.relative(root, file); // case-insensitive on Windows
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Missing files inherit the real path of their closest existing parent. A dangling
// link, an inaccessible segment or a link that leaves the workspace needs a card.
function canonicalPath(file, root) {
  let parent = file;
  while (!fs.lstatSync(parent, { throwIfNoEntry: false })) {
    const next = path.dirname(parent);
    if (next === parent) throw Error('Missing path root');
    parent = next;
  }
  if (root) {
    let cur = root;
    for (const part of path.relative(root, parent).split(path.sep)) {
      cur = path.join(cur, part);
      if (fs.lstatSync(cur).isSymbolicLink() && !within(root, fs.realpathSync.native(cur))) throw Error('External link');
    }
  }
  return path.resolve(fs.realpathSync.native(parent), path.relative(parent, file));
}

function hiddenConversations(conversationList, myRoot) {
  const hidden = new Set();
  for (const c of conversationList(true, Infinity)) {
    if (!c.hidden || c.root === myRoot) continue;
    hidden.add(c.root);
    for (const id of c.members || []) hidden.add(id);
  }
  return hidden;
}

function editPathAllowed(job, input, blockedDirs, versions) {
  const target = input?.file_path ?? input?.notebook_path;
  if (!job.cwd || typeof target !== 'string' || !target.trim() || target.includes('\0')) return false;
  if (input.file_path != null && input.notebook_path != null && input.file_path !== input.notebook_path) return false;
  try {
    const cwd = path.resolve(job.cwd), realCwd = fs.realpathSync.native(cwd);
    if (!fs.statSync(realCwd).isDirectory()) return false;
    const file = path.resolve(cwd, target);
    const local = within(cwd, file) ? path.resolve(realCwd, path.relative(cwd, file)) : file;
    if (!within(realCwd, local) || !path.relative(realCwd, local)) return false;
    if (process.platform === 'win32' && path.relative(realCwd, local).split(path.sep).some(p => /[ .]$|:/.test(p))) return false;
    // A parent traversal through a link can resolve differently from path.resolve().
    if (target.includes('..')) {
      const { root } = path.parse(target);
      let current = root || cwd;
      for (const part of target.slice(root.length).split(path.sep === '/' ? /\// : /[\\/]/)) {
        if (part === '..' && fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
        current = path.join(current, part);
      }
    }
    const real = canonicalPath(local, realCwd);
    if (!within(realCwd, real) || !path.relative(realCwd, real)) return false;
    const copy = versions?.isVerifiedCopy?.(realCwd);
    for (const p of [local, real]) {
      const rel = path.relative(realCwd, p);
      if (/(?:^|[\\/])\.git[\\/]hooks(?:[\\/]|$)/i.test(rel)) return false;
      // Only the verified copy's ancestors may contain the private handoff directory.
      if (secretName(copy ? path.join(path.parse(realCwd).root, rel) : p)) return false;
    }
    const hooks = path.join(realCwd, '.git', 'hooks');
    if (within(hooks, local) || within(hooks, real) || within(canonicalPath(hooks), real)) return false;
    const realState = versions?.state ? canonicalPath(path.resolve(versions.state)) : '';
    return !blockedDirs.some(dir => {
      if (!dir) return false;
      const blocked = canonicalPath(path.resolve(dir));
      if (copy && realState && within(blocked, realState)) return false;
      return within(blocked, local) || within(blocked, real);
    });
  } catch { return false; }
}

function delegateResult(j) {
  const answer = String(j.text_out || '');
  const files = (j.files || []).map(f => f.path);
  const seenImg = new Set();
  const images = [];
  const mentioned = answer.match(/[A-Za-z]:[\\/][^\s"'<>|*?]+?\.(?:png|jpe?g|gif|webp)/gi) || [];
  for (const file of files.concat(mentioned)) {
    const n = String(file).replace(/\\/g, '/');
    if (/\.(png|jpe?g|gif|webp)$/i.test(n) && !seenImg.has(n.toLowerCase()) && fs.existsSync(n)) {
      seenImg.add(n.toLowerCase());
      images.push(n);
    }
  }
  return {
    ok: !!j.ok,
    agent: j.agent,
    childJobId: j.id,
    answer: answer.slice(0, 20000),
    error: j.error || null,
    files,
    images,
    sessionId: j.sessionId || null,
    ms: j.startedAt && j.finishedAt ? new Date(j.finishedAt) - new Date(j.startedAt) : null,
    note: images.length ? '이미지는 네 도구로 직접 열어 확인한 뒤 사용자에게 보고하라.' : undefined
  };
}

function createAgentRoutes({
  command, geminiWeb, userPrompts, blockedDirs = [],
  json, readBody, safeEq, isLoopback, validAttachment, broadcast, versions, workBranch, turnQuery,
  jobs, ownerRoutes, queues, finishJob, refresh, findConversation, conversationList,
  approvals: { askTool, approvalAsk, approvalSummary, approvalDecide, pendingApprovals },
  messaging: {
    jobRoot, overTurnLimit,
    messenger, msgParty, convSummary, refersTo, OWN_CONV_MSG, resolveConversation, turnsOf, noteEntry,
  },
  models: { AGENTS, NAME, modelsSummary, refreshCodexModels },
  tools: { termToolOn, terminals, agentSettings, browserToolOn, browserPane },
}) {
  const routes = { match };

  // The caller checks the window session, origin and POST header before dispatch.
  function match(req, url) {
    if (req.method !== 'POST') return null;
    // Only model routes may consume turn credentials. In particular the window's
    // approval, review, collaboration and message actions are never agent tools.
    if (!url.pathname.startsWith('/api/agent/') && !['/api/approval/ask','/api/work-branch','/api/studio-agent'].includes(url.pathname)
        && ['x-agent-key','x-work-key','x-work-cap'].some(key => req.headers?.[key] != null)) {
      return (_req, res) => json(res, 403, { error: userOnly() });
    }
    switch (url.pathname) {
      case '/api/gemini-web': return geminiWeb || null;
      case '/api/approval/ask': return requestApproval;
      case '/api/approval/decide': return decideApproval;
      case '/api/user-prompts/list': return (_req, res) => json(res, 200, { pending: userPrompts.list(jobs) });
      case '/api/user-prompts/answer': return answerPrompt;
      case '/api/work-branch': return branch;
      case '/api/studio-agent': return studio;
      default: return url.pathname.startsWith('/api/agent/') ? agent : null;
    }
  }

  function keyOk(req, job) { return !!(job && job.key && safeEq(String(req.headers['x-agent-key'] || ''), job.key)); }

  // Only the server can supply the fourth handler argument. Re-match and
  // authenticate in the owning generation, without reading the stream again
  // or allowing a second hop (even if the owner points back to us).
  function forwardToOwner(req, res, url, body, job, received) {
    if (received) {
      if (received.job !== job) return Promise.resolve(json(res, 403, { error: 'Job mismatch' }));
      return null;
    }
    if (!job || job.status !== 'running' || job.stopped) return null;
    const owner = ownerRoutes?.(job);
    if (!owner || owner === routes) return null;
    const handler = owner.match(req, url);
    if (!handler) return Promise.resolve(json(res, 404, { error: 'Unknown owner route' }));
    return Promise.resolve(handler(req, res, url, { body, job }));
  }

  // A job a model may look at through its job and delegate_status tools: one of its own conversation, or one it handed out
  function ownJob(me, myRoot, j) { return !!(j && me && (j.delegateFrom === me.id || j.id === me.id || (myRoot && jobRoot(j) === myRoot))); }

  async function requestApproval(req, res, url, received) {
    let b;
    try { b = received ? received.body : JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { behavior: 'deny', message: 'bad json' }); }
    const job = jobs.get(String(b.jobId || ''));
    const tool = String(b.tool_name || '도구');
    // only a running turn's own helper, with that turn's key, may ask: anything else is refused and never becomes a card
    if (!job || job.status !== 'running' || job.stopped || !keyOk(req, job)) return json(res, 200, { behavior: 'deny', message: '실행 중인 턴의 요청이 아니어서 거부했습니다' });
    const forwarded = forwardToOwner(req, res, url, b, job, received);
    if (forwarded) return forwarded;
    const denied = deniedAssignment(job, tool, b.input);
    if (denied) return json(res, 200, { behavior: 'deny', message: denied });
    // AskUserQuestion is a request for information, even when tool
    // approvals are remembered or bypassed. Only this exact tool may return answers.
    if (job.agent === 'claude' && tool === 'AskUserQuestion') {
      return json(res, 200, await userPrompts.claude(job, b.input));
    }
    const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
    // read-only and plan turns: a change, a command or leaving plan mode is refused at once, not asked
    if ((job.mode === 'readonly' || job.mode === 'plan') && (EDIT_TOOLS.has(tool) || tool === 'Bash' || tool === 'PowerShell' || tool === 'ExitPlanMode')) {
      broadcast('job.tool', { jobId: job.id, name: tool, detail: T('{0} (읽기 전용이라 거부)', approvalSummary(tool, b.input, 300)) });
      return json(res, 200, { behavior: 'deny', message: tool === 'ExitPlanMode' ? '이 턴은 계획만 세우는 턴이다. 실행하지 말고 계획을 답으로 보고하라.' : '이 턴은 읽기 전용(읽기만/계획만)이라 파일을 바꾸거나 명령을 실행할 수 없다. 할 수 없는 부분은 그대로 보고하라.' });
    }
    if ((job.mode === 'safe' || job.mode === 'auto') && EDIT_TOOLS.has(tool)) {
      if (!editPathAllowed(job, b.input, blockedDirs, versions)) return json(res, 200, await askTool(job, tool, b.input));
      broadcast('job.tool', {
        jobId: job.id,
        name: tool,
        detail: T('{0} (편집 자동 허용)', approvalSummary(tool, b.input, 300))
      });
      return json(res, 200, { behavior: 'allow', updatedInput: b.input });
    }
    // looking at other conversations changes nothing, so it needs no question; sending, notes and stops are asked like any other tool.
    // The settings, terminal and browser tools ask their own question for each change, command or new site (agent-settings.js,
    // terminals.js, browser-pane.js) and refuse those in read-only and plan turns, so the CLI's card would only ask twice.
    if (/^mcp__agentchat__(list_conversations|conversation_status|read_conversation|settings|terminal|browser|notify_user|ask_user)$/.test(tool)) return json(res, 200, { behavior: 'allow', updatedInput: b.input || {} });
    // reading a file the user attached through this page needs no question
    if (tool === 'Read' && b.input && b.input.file_path && validAttachment({ path: b.input.file_path })) return json(res, 200, { behavior: 'allow', updatedInput: b.input });
    if (job && job.allowTools && job.allowTools.has(tool)) return json(res, 200, { behavior: 'allow', updatedInput: b.input || {} });
    // 권한 무시: whatever the CLI still asks about is allowed here without a card; the line in the turn's card says it was let through.
    // 자동 asks what Claude Code's auto mode leaves to the user.
    if (job.mode === 'bypass') { broadcast('job.tool', {
      jobId: job.id,
      name: tool,
      detail: T('{0} (자동 허용)', approvalSummary(tool, b.input, 300))
    });
    return json(res, 200, { behavior: 'allow', updatedInput: b.input || {} }); }
    /* a "read" debate runs unattended between turns and can change nothing here: looking things up on the web needs no question */
    if (job.debateTools === 'read' && (tool === 'WebSearch' || tool === 'WebFetch')) { broadcast('job.tool', {
      jobId: job.id,
      name: tool,
      detail: T('{0} (토론: 조회 자동 허용)', approvalSummary(tool, b.input, 300))
    });
    return json(res, 200, { behavior: 'allow', updatedInput: b.input || {} }); }
    return json(res, 200, await askTool(job, tool, b.input));
  }

  async function answerPrompt(req, res, url, received) {
    let b;
    try { b = received ? received.body : JSON.parse(await readBody(req, 128 * 1024)); } catch { return json(res, 400, { ok: false }); }
    if (typeof b?.id !== 'string' || typeof b.jobId !== 'string') return json(res, 400, { ok: false });
    const job = jobs.get(b.jobId);
    const forwarded = forwardToOwner(req, res, url, b, job, received);
    if (forwarded) return forwarded;
    const { status, state } = await userPrompts.decide(job, b);
    return json(res, status, { ok: status === 200, state });
  }

  async function decideApproval(req, res) {
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    // a grant that outlives the conversation is given only from this PC's own window, like the other lasting settings here
    if (b.choice === 'always' && !isLoopback(req)) return json(res, 403, { ok: false, error: T('「항상 허용」은 이 PC에서 연 창에서만 누를 수 있습니다. 다른 기기에서는 「이 대화 동안 허용」을 쓰세요.') });
    const id = String(b.id || '');
    if (!isLoopback(req) && pendingApprovals?.().some(card => card.id === id && card.localOnly)) {
      return json(res, 403, { ok: false, error: byLang('이 승인은 이 PC에서 연 창에서만 결정할 수 있습니다.', 'Decide this request in a window on this PC.') });
    }
    const ok = approvalDecide(id, !!b.allow, !!b.remember, b.allow ? null : '사용자가 거부했습니다', typeof b.choice === 'string' ? b.choice : null);
    return json(res, ok ? 200 : 404, { ok });
  }

  // A model key can never submit a user turn. The command service validates
  // the server's live lead, its plan and every worker slot independently.
  async function branch(req, res, url, received) {
    if (!versions || !isLoopback(req)) return json(res, 403, { error: '이 PC의 모델 도구 전용입니다' });
    let b; try { b = received ? received.body : JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    const me = jobs.get(String(b.jobId || ''));
    if (!me || me.status !== 'running' || me.stopped || !me.branchKey || !safeEq(String(req.headers['x-work-key'] || ''), me.branchKey)) return json(res, 403, { error: '실행 중인 턴의 분기 열쇠가 필요합니다.' });
    if (String(b.op) === 'run') return json(res, 200, { error: leadOnly() });
    const forwarded = forwardToOwner(req, res, url, b, me, received);
    if (forwarded) return forwarded;
    try { return json(res, 200, await workBranch(me, b)); } catch (e) { return json(res, 200, { error: e.message }); }
  }

  async function studio(req, res, url, received) {
    if (!versions || !isLoopback(req)) return json(res, 403, { error: '로컬 시험판 전용' });
    try {
      const a = received ? received.body : JSON.parse(await readBody(req));
      const job = jobs.get(String(a.jobId));
      if (!job?.studio || job.status !== 'running' || job.stopped || !job.version || !job.studio.cap ||
          !safeEq(String(req.headers['x-work-cap'] || ''), String(job.studio.cap || ''))) {
        return json(res, 403, { error: '활성 작업 인증이 필요합니다.' });
      }
      const forwarded = forwardToOwner(req, res, url, a, job, received);
      if (forwarded) return forwarded;
      return json(res, 200, await require('../studio/core/studio-agent').apply(versions, job, a, card => approvalAsk(job, card)));
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  async function agent(req, res, url, received) {
    // called by agentchat-mcp.js on behalf of the model running job b.jobId
    let b; try { b = received ? received.body : JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    // Only a turn's own helpers may call these, with that turn's key. Antigravity's hook may also ask hook_inbox by conversation id.
    const claimed = jobs.get(String(b.jobId || '')) || null;
    const me = claimed?.status === 'running' && !claimed.stopped && keyOk(req, claimed) ? claimed : null;
    if (!me && url.pathname !== '/api/agent/hook_inbox') return json(res, 403, { error: '실행 중인 턴의 열쇠가 없는 요청이다. 창 도구는 그 턴 안에서만 쓸 수 있다.' });
    if (url.pathname === '/api/agent/terminal' && !isLoopback(req)) return json(res, 403, { error: '이 PC의 모델 도구 전용입니다' });
    // A session credential is valid only for hook pickup. Keep it separate from me.
    const caller = me || hookJob(req, b);
    const forwarded = forwardToOwner(req, res, url, b, caller, received);
    if (forwarded) return forwarded;
    const myRoot = me ? jobRoot(me) : '';
    refresh();
    const myConv = myRoot ? findConversation(myRoot) : null;
    const myLabel = byLang(`'${(myConv && myConv.name) || (me ? NAME[me.agent] + ' 대화' : '알 수 없는 대화')}'의 ${me ? NAME[me.agent] : '모델'}`, `${me ? NAME[me.agent] : 'a model'} in '${(myConv && myConv.name) || (me ? NAME[me.agent] + ' conversation' : 'an unknown conversation')}'`);
    const op = url.pathname.slice('/api/agent/'.length);
    if (op === 'delegate') return json(res, 200, { error: leadOnly() });
    if (b.as_user_instruction != null && b.as_user_instruction !== false &&
        (op !== 'send' || !carriedInstruction(me, b))) return json(res, 200, { error: relayError() });
    if (['send','note','reply','command_workers','gemini'].includes(op)) {
      const denied = deniedMessage(b, op === 'command_workers');
      if (denied) return json(res, 200, { error: denied });
    }
    const readOnlyTurn = me && (me.mode === 'readonly' || me.mode === 'plan');
    const ctx = { me, myRoot, myConv, myLabel, op, b, readOnlyTurn };
    if (me?.noRelay && ['send', 'stop'].includes(op)) {
      return json(res, 200, { error: byLang('이 턴은 다른 모델에 위임하거나 대화에 보내거나 중단시킬 수 없다.', 'This turn cannot delegate, send messages or stop conversations.') });
    }
    if (op === 'command_workers') {
      if ((!me.command && !me.worker) || me.noRelay || (me.worker && b.op !== 'ask')) return json(res, 200, { error: leadOnly() });
      try { return json(res, 200, await command.execute(me, b)); }
      catch (e) { return json(res, 200, { error: e.message }); }
    }
    if ((me?.command || me?.worker) && (op === 'delegate_status' || (me.worker && ['send', 'stop'].includes(op)))) {
      return json(res, 200, { error: T('지휘 모드에서는 command_workers를 사용하세요.') });
    }
    switch (op) {
      case 'gemini':
        if (!me || me.status !== 'running' || !myConv || !settingsToolOn(me) || me.worker || readOnlyTurn ||
            !geminiWeb?.fromAgent) return json(res, 403, { error: 'Gemini Web unavailable for this turn' });
        return json(res, 200, geminiWeb.fromAgent(me, myRoot, b, overTurnLimit));
      case 'notify_user':
      case 'ask_user': {
        if (me?.status !== 'running' || me.stopped || me.timedOut || !settingsToolOn(me) || me.worker || me.noRelay || deniedMessage(b)) {
          return json(res, 403, { error: 'Unavailable for this turn' });
        }
        if (op === 'notify_user') {
          const posted = userPrompts.notice(me, b.message);
          return json(res, 200, posted ? { ok: true } : { error: 'Cannot show this notice' });
        }
        const timeout = b.max_wait > 0 ? Math.min(600000, Math.max(1000, Number(b.max_wait) * 1000)) : 600000;
        const answers = await userPrompts.ask(me, b.questions, { timeout });
        return json(res, 200, answers ? { ok: true, answers } : { ok: false, error: 'No answer. Do not assume a choice.' });
      }
      case 'turns': return turns(res, ctx);
      case 'context':
        if (versions) return context(res, ctx);
        break;
      case 'conversations': return conversations(res, ctx);
      case 'reply': return json(res, 200, messenger.reply(me, b.id, b.message));
      case 'msg_wait': return waitForMessage(res, ctx);
      case 'hook_inbox':
        if (caller?.agent !== 'antigravity' || caller.status !== 'running' || caller.stopped) return json(res, 200, { text: '' });
        return json(res, 200, { text: messenger.hookPickup(caller) });
      case 'status':
      case 'read': return readConversation(res, ctx);
      case 'note': return leaveNote(res, ctx);
      case 'terminal': return terminal(res, ctx);
      case 'settings': return settings(res, ctx);
      case 'browser': return browser(res, ctx);
      case 'send':
      case 'stop':
        if (readOnlyTurn) return json(res, 200, { error: '이 턴은 읽기 전용(읽기만/계획만) 권한이라 다른 대화에 보내거나 중단시킬 수 없다. 메모(leave_note)는 가능하다. 필요하면 사용자에게 안전·자동 권한으로 다시 요청해 달라고 말하라.' });
        return op === 'send' ? send(res, ctx) : stop(res, ctx);
      case 'delegate_status': return delegateStatus(res, ctx);
      case 'job': return jobStatus(res, ctx);
    }
    return json(res, 404, { error: 'unknown agent op' });
  }

  async function turns(res, { me, myRoot, b }) {
    if (!me || me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있습니다' });
    try {
      if (String(b.op) === 'steps') return json(res, 403, { error: 'steps is available only in the window' });
      const ctx = { conv: myRoot, cwd: me.cwd, project: me.project || null };
      if (conversationList) ctx.hiddenConvs = hiddenConversations(conversationList, myRoot);
      return json(res, 200, await turnQuery(b, ctx));
    } catch (e) { return json(res, 200, { error: e.message }); }
  }

  async function context(res, { me, myRoot, b }) {
    try {
      const projId = me ? (versions.manifest(me.cwd)?.project_id || versions.db.prepare('SELECT project FROM spaces WHERE folder=?').get(fs.realpathSync(me.cwd))?.project || null) : null;
      const convKey = myRoot || (me ? fs.realpathSync(me.cwd) : null);
      const sub = String(b.op || 'search');
      if (!me || me.status !== 'running' || !projId) throw Error('활성 프로젝트 작업이 필요합니다.');
      if (sub === 'supersede' || sub === 'pin') {
        if (['plan', 'readonly'].includes(me.mode)) throw Error('읽기 전용 작업입니다.');
        if (me.mode === 'safe') {
          const input = { op: sub, entryUid: b.entryUid, oldUid: b.oldUid, newUid: b.newUid };
          const decision = await approvalAsk(me, { tool: '맥락 기록 변경', summary: JSON.stringify(input), input });
          if (decision?.behavior !== 'allow' || me.status !== 'running') throw Error('맥락 변경 승인이 필요합니다.');
        }
      }
      if (sub === 'search') return json(res, 200, { results: versions.contextIndex.search({
        projectId: projId,
        convRoot: convKey,
        scope: b.scope || 'project',
        query: b.query || '',
        label: b.label || '',
        file: b.file || '',
        revId: b.revId || '',
        pinnedOnly: b.pinned === true,
        limit: b.limit || 15
      }) });
      if (sub === 'get') return json(res, 200, versions.contextIndex.getEntry(String(b.entryUid || ''), { projectId: projId, window: b.window || 0 }));
      if (sub === 'pin') return json(res, 200, versions.contextIndex.pinEntry(String(b.entryUid || ''), {
        projectId: projId, pinned: b.pinned !== false,
        label: b.label || null,
        reason: b.reason || '',
        source: 'agent'
      }));
      if (sub === 'supersede') return json(res, 200, versions.contextIndex.supersede(String(b.oldUid || ''), String(b.newUid || ''), { projectId: projId }));
      if (sub === 'trace') return json(res, 200, versions.contextIndex.traceFor({
        projectId: projId || '',
        revId: b.revId || null,
        file: b.file || null
      }));
      return json(res, 200, { error: '지원하지 않는 context op: ' + sub });
    } catch (e) { return json(res, 200, { error: e.message }); }
  }

  function conversations(res, { myRoot, myConv, b }) {
    const q = String(b.query || '').toLowerCase();
    const list = conversationList(false).filter(c => !c.hidden || c.root === myRoot).filter(c => !q || ((c.name || '') + ' ' + (c.title || '') + ' ' + ((c.role && c.role.name) || '') + ' ' + (c.project || '')).toLowerCase().includes(q)).slice(0, Math.min(Number(b.limit) || 30, 100));
    return json(res, 200, {
      me: myRoot ? { id: myRoot, name: myConv ? myConv.name : '' } : null,
      models: modelsSummary(myRoot),
      conversations: list.map(c => ({ ...convSummary(c), me: c.root === myRoot }))
    });
  }

  // Messages between running turns (agent-messages.js): the receiver answers a [질문 #n] with reply; the asker's send_to_conversation
  // waits through msg_wait; Antigravity's PreInvocation hook asks hook_inbox before each model call.
  async function waitForMessage(res, { me, b }) {
    const m = messenger.get(b.id);
    if (!m || !me || m.from.jobId !== me.id) return json(res, 200, { error: '이 턴이 보낸 질문이 아니다' });
    const r = await messenger.wait(m.id, Math.min(Math.max(Number(b.timeout_sec) || 180, 1), 1500) * 1000, me.id);
    return json(res, 200, { id: m.id, ...r });
  }

  function hookJob(req, b) {
    const cid = String(b.conversationId || '');
    if (!cid) return null;
    return [...jobs.values()].find(x => x.status === 'running' && !x.stopped && x.agent === 'antigravity' &&
      x.sessionId === cid && jobs.get(x.id) === x && keyOk(req, x)) || null;
  }

  function readConversation(res, { myRoot, op, b }) {
    const r = resolveConversation(b.conversation, null, myRoot);
    if (r.error) return json(res, 200, { error: r.error });
    return json(res, 200, {
      ...convSummary(r.conv), me: r.conv.root === myRoot,
      turns: turnsOf(r.conv, op === 'read' ? (b.turns || 6) : 2, op === 'read' && b.before ? String(b.before) : null),
    });
  }

  async function leaveNote(res, { me, myRoot, myConv, b }) {
    // In a conversation several models share (one message sent to all of them) a note in one's own conversation is how they
    // tell each other things: the others see it through read_conversation and in their next turn.
    const own = !!(me && myRoot && refersTo(b.conversation, myConv, myRoot) && (me.sendGroup || (myConv && myConv.agents.length > 1)));
    const r = own ? { conv: myConv || {
      root: myRoot,
      name: NAME[me.agent] + byLang(' 대화', ' conversation'),
      cwd: me.cwd,
      project: path.basename(me.cwd),
      agents: [me.agent]
    } } : resolveConversation(b.conversation, myRoot);
    if (r.error) return json(res, 200, { error: r.error });
    const msg = String(b.message || '').trim(); if (!msg) return json(res, 200, { error: 'message가 비어 있다' });
    const live = [...jobs.values()].filter(j => j !== me && !j.worker && !j.branchOf && !j.delegateFrom && j.kind !== 'delegate' &&
      !j.stopped && !j.timedOut && j.status === 'running' && jobRoot(j) === r.conv.root);
    const from = msgParty(me);
    // Each actual delivery owns its inbox row. Only the last failed recipient
    // may save a conversation note, including a hook that never picks it up.
    const { root, agents, cwd, project } = r.conv;
    const batch = { size: live.length, failed: 0, target: { root, agents, cwd, project } };
    const sent = live.map(j => messenger.post({ kind: 'notice', from, to: msgParty(j), text: msg, meta: { batch } }));
    await Promise.all(live.map(j => messenger.pump?.(j.id)));
    const delivered = live.filter((j, i) => sent[i].state === 'done');
    const pending = live.filter((j, i) => sent[i].state === 'pickup');
    const ne = live.length ? batch.receipt || { ok: true, ts: sent[0].createdAt } : noteEntry(r.conv, from, msg);
    if (ne.error) return json(res, 200, ne);
    return json(res, 200, {
      ...ne,
      to: r.conv.name,
      toId: r.conv.root,
      same_conversation: own || undefined,
      delivered_live: delivered.length ? delivered.map(j => NAME[j.agent]) : undefined,
      pending_live: pending.length ? pending.map(j => NAME[j.agent]) : undefined
    });
  }

  async function terminal(res, { me, b }) {
    if (!termToolOn(me)) return json(res, 200, { error: '이 턴에는 terminal 도구가 없다.' });
    try { return json(res, 200, await terminals.tool(me, b)); }
    catch (e) { return json(res, 200, { error: e.message }); }
  }

  // settings (agent-settings.js): the window's settings by key, only in turns the user sent. Reading is free. A change asks the user
  // (approval card) unless the turn runs with 권한 무시, or with 자동 and the key is not one that changes later prompts or permissions.
  async function settings(res, { me, myRoot, b, readOnlyTurn }) {
    if (!me || me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있습니다' });
    if (!settingsToolOn(me)) return json(res, 200, { error: '이 턴에는 settings 도구가 없다(사용자가 직접 보낸 턴에서만 쓴다).' });
    if (String(b.op) === 'set' && /^conversation\.review(?:\.|$)/.test(String(b.key).trim())) {
      return json(res, 200, { error: byLang('자동 검토는 사용자가 대화창에서 직접 설정하세요.', 'Configure automatic reviews directly in the window.') });
    }
    const sub = String(b.op || 'list'), ctx = {
      conversation: b.conversation ? String(b.conversation) : '',
      myRoot,
      myCwd: me.cwd || ''
    };
    try {
      if (sub === 'list' || String(b.key || '').includes('.codex.')) await refreshCodexModels();
      if (me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있습니다' });
      if (sub === 'list') return json(res, 200, agentSettings.list({ ...ctx, query: b.query || '' }));
      if (sub === 'get') return json(res, 200, agentSettings.get(b.key, ctx));
      if (sub !== 'set') return json(res, 200, { error: 'op는 list·get·set 중 하나다' });
      if (readOnlyTurn) return json(res, 200, { error: '이 턴은 읽기 전용(읽기만/계획만) 권한이라 설정을 바꿀 수 없다. 조회(list·get)는 된다. 바꿔야 하면 사용자에게 안전·자동 권한으로 다시 요청해 달라고 말하라.' });
      const p = agentSettings.plan(b.key, b.value, ctx);
      if (p.error) return json(res, 200, { error: p.error });
      if (p.same) return json(res, 200, { ok: true, unchanged: true, key: p.key, label: p.label, value: p.shown.after });
      let by = 'auto';
      const localOnly = me.fromLocal === false && p.after === true &&
        (p.key === 'sidePane.remoteTerminal' || p.key === 'sidePane.remoteBrowser');
      const rememberKey = p.ask ? '설정 변경:' + p.key : '설정 변경';
      const auto = me.mode === 'bypass' || (me.mode === 'auto' && !p.ask) || me.allowTools?.has(rememberKey);
      if (localOnly || !auto) {
        const wait = Number(b.max_wait) > 0 ? Math.max(20, Number(b.max_wait) - 10) * 1000 : undefined; // a host that cuts tool calls short (Antigravity) gets its answer in time
        const ans = await approvalAsk(me, {
          tool: '설정 변경', rememberKey, localOnly,
          summary: p.summary,
          input: { key: p.key, value: p.after, ...(p.conversation ? { conversation: p.conversation.name || p.conversation.id } : {}) },
          timeoutMs: wait
        });
        if (!ans || ans.behavior !== 'allow') return json(res, 200, {
          ok: false,
          key: p.key,
          error: '사용자가 설정 변경을 허용하지 않았다' + (ans && ans.message ? ` (${ans.message})` : '') + '. 바꾸지 않았다고 그대로 보고하라.'
        });
        if (me.status !== 'running' || me.stopped) return json(res, 200, { ok: false, key: p.key, error: '턴이 끝나 바꾸지 않았다.' });
        by = 'user';
      }
      const r = p.apply();
      if (r.error) return json(res, 200, { ok: false, key: p.key, error: r.error });
      broadcast(p.scope === 'conversation' ? 'conv.renamed' : 'meta.changed', {});
      broadcast('job.note', { jobId: me.id, note: T`⚙ 설정 변경: ${p.conversation ? T`대화 '${p.conversation.name || p.conversation.id.slice(0, 8)}'의 ` : ''}${p.label} ${p.shown.before} → ${p.shown.after}${by === 'user' ? T(' (사용자 허용)') : ''}` });
      return json(res, 200, {
        ok: true,
        key: p.key,
        label: p.label,
        before: p.shown.before,
        after: p.shown.after,
        applies: p.applies,
        approved_by: by
      });
    } catch (e) { return json(res, 200, { error: e.message }); }
  }

  async function browser(res, { me, myRoot, b, readOnlyTurn }) {
    if (!me || me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있습니다' });
    if (!browserToolOn(me)) return json(res, 200, { error: '이 턴에는 browser 도구가 없다.' });
    try {
      return json(res, 200, await browserPane.tool(me, b, { root: myRoot || '', mode: me.mode, readOnly: !!readOnlyTurn, allowed: !!(me.allowTools && me.allowTools.has('브라우저 열기')),
        ask: card => approvalAsk(me, card), running: () => me.status === 'running', maxWait: Number(b.max_wait) || 0 }));
    } catch (e) { return json(res, 200, { error: e.message }); }
  }

  async function send(res, { me, myRoot, myConv, b }) {
    const msg = String(b.message || '').trim(); if (!msg) return json(res, 200, { error: 'message가 비어 있다' });
    const own = !!(me && myRoot && refersTo(b.conversation, myConv, myRoot)); // another model of this same conversation
    let c = null;
    if (own) c = myConv || {
      root: myRoot,
      name: NAME[me.agent] + byLang(' 대화', ' conversation'),
      cwd: me.cwd,
      project: path.basename(me.cwd),
      agents: [me.agent],
      members: [myRoot]
    }; // a conversation's first turn is not in the list yet
    else { const r = resolveConversation(b.conversation, myRoot); if (r.error) return json(res, 200, { error: r.error });
    c = r.conv; }
    if (!c) return json(res, 200, { error: OWN_CONV_MSG });
    const relay = b.as_user_instruction === true;
    const text = relay ? carriedInstruction(me, b) : msg;
    if (!text || (relay && deniedMessage({ message: text }))) return json(res, 200, { error: relayError() });
    const lead = b.agent === 'lead';
    if (b.agent && !lead && !AGENTS.includes(b.agent)) return json(res, 200, {
      error: byLang('수신 모델을 확인하세요.', 'Check the recipient model.') });
    const want = lead ? '' : b.agent || '';
    if (own && !lead && (!want || want === me.agent)) return json(res, 200, { error: want ? '자기 자신에게는 보낼 수 없다. agent에 이 대화를 함께 쓰는 다른 모델을 정하라.' : OWN_CONV_MSG });
    // Resolve the lead by its actual turn, never by a worker's display name,
    // the newest activity in the conversation, or a caller-supplied job ID.
    const live = [...jobs.values()]
      .filter(j => j !== me && !j.worker && !j.branchOf && !j.delegateFrom && j.kind !== 'delegate' && !j.stopped && !j.timedOut && j.status === 'running' &&
        jobRoot(j) === c.root && (!lead || j.command) && (!want || j.agent === want))
      .sort((x, y) => String(y.startedAt || '').localeCompare(String(x.startedAt || '')))[0];
    if (!live) return json(res, 200, { error: lead || relay ? byLang(
      '지정한 모델이 작업 중이 아니어서 전달하지 못했습니다. 메모나 다른 모델로 대체하지 마세요.',
      'The requested model is not running. Do not substitute a note or another recipient.') : byLang(
      '작업 중인 모델에만 질문할 수 있습니다. 새 턴은 시작하지 않았습니다. 참고 사항은 leave_note로 남길 수 있습니다.',
      'Only a running model can receive a question. No turn was started. Use leave_note for information only.') });
    const over = overTurnLimit(me);
    if (over) return json(res, 200, { error: over });
    const m = messenger.post({ kind: relay ? 'instruction' : 'question', from: msgParty(me), to: msgParty(live),
      text, meta: { exactJob: true, ...(relay && { userRelay: true }) } });
    // Register a synchronous waiter before a fast answer can be steered
    // back into the sender's turn as a second, unsolicited message.
    if (relay && !b.wait) await messenger.pump?.(live.id);
    if (m.state === 'undeliverable' || m.state === 'failed') return json(res, 200, { ok: false, messageId: m.id, error: m.error });
    return json(res, 200, {
      ok: true, messageId: m.id, to: c.name, toId: c.root, agent: live.agent, into_running_turn: true, state: m.state,
      ...(relay && { as_user_instruction: true }),
      note: relay ? byLang('실행 중인 턴에 사용자 요청 원문을 보냈습니다. reply로 수신을 확인하세요.',
        'Sent the original request to the running turn. Check its reply for acknowledgement.') :
        byLang('실행 중인 턴에 AI 질문으로 보냈습니다. 새 턴은 시작하지 않습니다.',
          'Sent as an AI question to the running turn. This never starts another turn.'),
    });
  }

  // A read-only handle for work started by earlier versions.
  function delegateStatus(res, { me, myRoot, b }) {
    const j = jobs.get(String(b.id || b.child_job_id || ''));
    if (!ownJob(me, myRoot, j)) return json(res, 200, { error: 'no such job' });
    if (j.status !== 'done') return json(res, 200, {
      running: true,
      status: j.status,
      agent: j.agent,
      partial: String(j.text_out || '').slice(-2000)
    });
    return json(res, 200, delegateResult(j));
  }

  function jobStatus(res, { me, myRoot, b }) {
    const targetId = String(b.id || '');
    if (me.worker && targetId !== me.id) return json(res, 200, { error: 'no such job' });
    const j = jobs.get(targetId);
    if (!ownJob(me, myRoot, j)) return json(res, 200, { error: 'no such job' });
    return json(res, 200, {
      status: j.status, ok: j.ok,
      text: j.status === 'done' ? String(j.text_out || '').slice(0, 12000) : String(j.text_out || '').slice(-2000),
      error: j.error || null,
    });
  }

  function stop(res, { me, myRoot, myLabel, b }) {
    // stopping another conversation: only from a running turn the user sent (the tool is for the user's explicit request)
    if (me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있다' });
    if (!settingsToolOn(me)) return json(res, 200, { error: '다른 대화를 멈추는 것은 사용자가 직접 보낸 턴에서만 할 수 있다. 사용자에게 알려라.' });
    const r = resolveConversation(b.conversation, myRoot); if (r.error) return json(res, 200, { error: r.error });
    let n = 0;
    for (const j of jobs.values()) {
      if ((j.status !== 'running' && j.status !== 'queued') || jobRoot(j) !== r.conv.root) continue;
      j.stopped = true;
      try { if (j.child) j.child.kill(); } catch (e) { /* ignore */ }
      if (j.status === 'queued') {
        queues[j.agent] = queues[j.agent].filter(x => x !== j);
        finishJob(j, { ok: false, error: T('다른 대화의 요청으로 중단') });
      }
      n++;
    }
    if (n) noteEntry(r.conv, myLabel, (byLang(`진행 중이던 작업 ${n}개를 중단했다.`, `Stopped ${n} piece(s) of work that were under way.`) + ' ' + String(b.reason || '').slice(0, 300)).trim());
    return json(res, 200, { ok: true, stopped: n, to: r.conv.name });
  }

  return routes;
}

module.exports = { createAgentRoutes, settingsToolOn, hiddenConversations };
