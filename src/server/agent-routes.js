'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { T } = require('./i18n');
const { secretName } = require('./file-view');
const { delegatedMode } = require('./command-workers');
const { byLang, CONTEXT_END } = require('./prompts');

// Only a direct user turn carries instructions from the user or gets the settings tool.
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
  command, geminiWeb, blockedDirs = [],
  json, readBody, safeEq, isLoopback, validAttachment, broadcast, versions, workBranch, turnQuery,
  jobs, queues, nextJobId, enqueue, finishJob, refresh, findConversation, conversationList,
  approvals: { askTool, approvalAsk, approvalSummary, approvalDecide, pendingApprovals },
  messaging: {
    jobRoot, lastAgentOf, lastChoiceFor, attachToConversation, agentLimitsOf, overTurnLimit,
    messenger, msgParty, convSummary, refersTo, OWN_CONV_MSG, resolveConversation, turnsOf, noteEntry, relayTurn,
  },
  models: { AGENTS, NAME, EFFORT_RE, availability, modelsSummary, hasAgentAvailable, refreshCodexModels },
  tools: { termToolOn, terminals, agentSettings, browserToolOn, browserPane },
}) {
  // The caller checks the window session, origin and POST header before dispatch.
  function match(req, url) {
    if (req.method !== 'POST') return null;
    switch (url.pathname) {
      case '/api/gemini-web': return geminiWeb || null;
      case '/api/approval/ask': return requestApproval;
      case '/api/approval/decide': return decideApproval;
      case '/api/work-branch': return branch;
      case '/api/studio-agent': return studio;
      default: return url.pathname.startsWith('/api/agent/') ? agent : null;
    }
  }

  function keyOk(req, job) { return !!(job && job.key && safeEq(String(req.headers['x-agent-key'] || ''), job.key)); }

  // A job a model may look at through its job and delegate_status tools: one of its own conversation, or one it handed out
  function ownJob(me, myRoot, j) { return !!(j && me && (j.delegateFrom === me.id || j.id === me.id || (myRoot && jobRoot(j) === myRoot))); }

  async function requestApproval(req, res) {
    let b;
    try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { behavior: 'deny', message: 'bad json' }); }
    const job = jobs.get(String(b.jobId || ''));
    const tool = String(b.tool_name || '도구');
    // only a running turn's own helper, with that turn's key, may ask: anything else is refused and never becomes a card
    if (!job || job.status !== 'running' || job.stopped || !keyOk(req, job)) return json(res, 200, { behavior: 'deny', message: '실행 중인 턴의 요청이 아니어서 거부했습니다' });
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
    if (/^mcp__agentchat__(list_conversations|conversation_status|read_conversation|settings|terminal|browser)$/.test(tool)) return json(res, 200, { behavior: 'allow', updatedInput: b.input || {} });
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

  async function branch(req, res) {
    if (!versions || !isLoopback(req)) return json(res, 403, { error: '이 PC의 모델 도구 전용입니다' });
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    const me = jobs.get(String(b.jobId || ''));
    if (!me || me.status !== 'running' || me.stopped || !me.branchKey || !safeEq(String(req.headers['x-work-key'] || ''), me.branchKey)) return json(res, 403, { error: '실행 중인 턴의 분기 열쇠가 필요합니다.' });
    if (me.noRelay && String(b.op) === 'run') return json(res, 200, { error: byLang('이 턴은 다른 모델에 위임하거나 대화에 보내거나 중단시킬 수 없다.', 'This turn cannot delegate, send messages or stop conversations.') });
    try { return json(res, 200, await workBranch(me, b)); } catch (e) { return json(res, 200, { error: e.message }); }
  }

  async function studio(req, res) {
    if (!versions || !isLoopback(req)) return json(res, 403, { error: '로컬 시험판 전용' });
    try {
      const a = JSON.parse(await readBody(req));
      const job = jobs.get(String(a.jobId));
      if (!job?.studio || job.status !== 'running' || job.stopped || !job.version || !job.studio.cap ||
          !safeEq(String(req.headers['x-work-cap'] || ''), String(job.studio.cap || ''))) {
        return json(res, 403, { error: '활성 작업 인증이 필요합니다.' });
      }
      return json(res, 200, await require('../studio/core/studio-agent').apply(versions, job, a, card => approvalAsk(job, card)));
    } catch (e) { return json(res, 400, { error: e.message }); }
  }

  async function agent(req, res, url) {
    // called by agentchat-mcp.js on behalf of the model running job b.jobId
    let b; try { b = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, 400, { error: 'bad json' }); }
    // Only a turn's own helpers may call these, with that turn's key. Antigravity's hook may also ask hook_inbox by conversation id.
    const claimed = jobs.get(String(b.jobId || '')) || null;
    const me = claimed?.status === 'running' && !claimed.stopped && keyOk(req, claimed) ? claimed : null;
    const myRoot = me ? jobRoot(me) : '';
    if (!me && url.pathname !== '/api/agent/hook_inbox') return json(res, 403, { error: '실행 중인 턴의 열쇠가 없는 요청이다. 창 도구는 그 턴 안에서만 쓸 수 있다.' });
    refresh();
    const myConv = myRoot ? findConversation(myRoot) : null;
    const myLabel = byLang(`'${(myConv && myConv.name) || (me ? NAME[me.agent] + ' 대화' : '알 수 없는 대화')}'의 ${me ? NAME[me.agent] : '모델'}`, `${me ? NAME[me.agent] : 'a model'} in '${(myConv && myConv.name) || (me ? NAME[me.agent] + ' conversation' : 'an unknown conversation')}'`);
    const op = url.pathname.slice('/api/agent/'.length);
    const readOnlyTurn = me && (me.mode === 'readonly' || me.mode === 'plan');
    const ctx = { me, myRoot, myConv, myLabel, op, b, readOnlyTurn };
    if (me?.noRelay && ['delegate', 'send', 'stop'].includes(op)) {
      return json(res, 200, { error: byLang('이 턴은 다른 모델에 위임하거나 대화에 보내거나 중단시킬 수 없다.', 'This turn cannot delegate, send messages or stop conversations.') });
    }
    if (op === 'command_workers') {
      try { return json(res, 200, await command.execute(me, b)); }
      catch (e) { return json(res, 200, { error: e.message }); }
    }
    if ((me?.command || me?.worker) && (['delegate', 'delegate_status'].includes(op) || (me.worker && ['send', 'stop'].includes(op)))) {
      return json(res, 200, { error: T('지휘 모드에서는 command_workers를 사용하세요.') });
    }
    switch (op) {
      case 'gemini':
        if (!me || me.status !== 'running' || !myConv || !settingsToolOn(me) || me.worker || readOnlyTurn ||
            !geminiWeb?.fromAgent) return json(res, 403, { error: 'Gemini Web unavailable for this turn' });
        return json(res, 200, geminiWeb.fromAgent(me, myRoot, b, overTurnLimit));
      case 'turns': return turns(res, ctx);
      case 'context':
        if (versions) return context(res, ctx);
        break;
      case 'conversations': return conversations(res, ctx);
      case 'reply': return json(res, 200, messenger.reply(me, b.id, b.message));
      case 'msg_wait': return waitForMessage(res, ctx);
      case 'hook_inbox': return hookInbox(req, res, ctx);
      case 'status':
      case 'read': return readConversation(res, ctx);
      case 'note': return leaveNote(res, ctx);
      case 'terminal': return terminal(req, res, ctx);
      case 'settings': return settings(res, ctx);
      case 'browser': return browser(res, ctx);
      case 'send':
      case 'stop':
        if (readOnlyTurn) return json(res, 200, { error: '이 턴은 읽기 전용(읽기만/계획만) 권한이라 다른 대화에 보내거나 중단시킬 수 없다. 메모(leave_note)는 가능하다. 필요하면 사용자에게 안전·자동 권한으로 다시 요청해 달라고 말하라.' });
        return op === 'send' ? send(res, ctx) : stop(res, ctx);
      case 'delegate':
      case 'delegate_status': return delegate(res, ctx);
      case 'job': return jobStatus(res, ctx);
    }
    return json(res, 404, { error: 'unknown agent op' });
  }

  function turns(res, { me, myRoot, b }) {
    if (!me || me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있습니다' });
    try {
      if (String(b.op) === 'steps') return json(res, 403, { error: 'steps is available only in the window' });
      const ctx = { conv: myRoot, cwd: me.cwd, project: me.project || null };
      if (conversationList) ctx.hiddenConvs = hiddenConversations(conversationList, myRoot);
      return json(res, 200, turnQuery(b, ctx));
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

  function hookInbox(req, res, { me, b }) {
    const cid = String(b.conversationId || '');
    const j = me || (cid ? [...jobs.values()].find(x => x.status === 'running' && x.agent === 'antigravity' && x.sessionId === cid && keyOk(req, x)) : null);
    if (!j || j.agent !== 'antigravity' || j.status !== 'running' || j.stopped) return json(res, 200, { text: '' });
    return json(res, 200, { text: messenger.hookPickup(j) });
  }

  function readConversation(res, { myRoot, op, b }) {
    const r = resolveConversation(b.conversation, null, myRoot);
    if (r.error) return json(res, 200, { error: r.error });
    return json(res, 200, {
      ...convSummary(r.conv), me: r.conv.root === myRoot,
      turns: turnsOf(r.conv, op === 'read' ? (b.turns || 6) : 2, op === 'read' && b.before ? String(b.before) : null),
    });
  }

  function leaveNote(res, { me, myRoot, myConv, myLabel, b }) {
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
    const ne = noteEntry(r.conv, myLabel, msg); if (ne.error) return json(res, 200, ne);
    // A model working in that conversation right now gets the note at once as [알림] (it asks for no answer); the others see it in
    // their next turn. meta.noted: if that turn ends before the hand-over, the note is in the log already (no second copy).
    const live = me ? [...jobs.values()].filter(j => j !== me && !j.worker && j.status === 'running' && jobRoot(j) === r.conv.root) : [];
    for (const j of live) messenger.post({ kind: 'notice', from: msgParty(me), to: msgParty(j), text: msg, meta: { noted: true } });
    return json(res, 200, {
      ...ne,
      to: r.conv.name,
      toId: r.conv.root,
      same_conversation: own || undefined,
      delivered_live: live.length ? live.map(j => NAME[j.agent]) : undefined
    });
  }

  async function terminal(req, res, { me, b }) {
    if (!isLoopback(req)) return json(res, 403, { error: '이 PC의 모델 도구 전용입니다' });
    if (!termToolOn(me)) return json(res, 200, { error: '이 턴에는 terminal 도구가 없다.' });
    try { return json(res, 200, await terminals.tool(me, b)); }
    catch (e) { return json(res, 200, { error: e.message }); }
  }

  // settings (agent-settings.js): the window's settings by key, only in turns the user sent. Reading is free. A change asks the user
  // (approval card) unless the turn runs with 권한 무시, or with 자동 and the key is not one that changes later prompts or permissions.
  async function settings(res, { me, myRoot, b, readOnlyTurn }) {
    if (!me || me.status !== 'running') return json(res, 200, { error: '실행 중인 턴에서만 쓸 수 있습니다' });
    if (!settingsToolOn(me)) return json(res, 200, { error: '이 턴에는 settings 도구가 없다(사용자가 직접 보낸 턴에서만 쓴다).' });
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

  function send(res, { me, myRoot, myConv, b }) {
    const msg = String(b.message || '').trim(); if (!msg) return json(res, 200, { error: 'message가 비어 있다' });
    const asUser = b.as_user_instruction === true; // the sender is only carrying the user's own instruction to that conversation
    // only a turn the user sent can carry the user's words: a delegated, relayed, team, debate, review or scheduled turn has none to carry
    if (asUser && !settingsToolOn(me)) return json(res, 200, { error: '사용자 지시를 옮기는 것은 사용자가 직접 보낸 턴에서만 할 수 있다. 네 메시지로 보내려면 as_user_instruction 없이 보내라.' });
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
    const want = AGENTS.includes(b.agent) ? b.agent : '';
    if (own && (!want || want === me.agent)) return json(res, 200, { error: want ? '자기 자신에게는 보낼 수 없다. agent에 이 대화를 함께 쓰는 다른 모델을 정하라.' : OWN_CONV_MSG });
    // The model asked is working right now: the message goes into that running turn and no turn is started, a question as
    // [질문 #n] and the user's instruction this model carries as [사용자 지시 #n] (followed as the user's own). The receiver answers
    // through reply (msg_wait, or into this turn). A user's instruction does not go into a delegated sub-task or a branch run.
    const live = me ? [...jobs.values()]
      .filter(j => j !== me && !j.worker && j.status === 'running' && jobRoot(j) === c.root &&
        (!want || j.agent === want) && !(asUser && (j.kind === 'delegate' || j.branchOf)))
      .sort((x, y) => String(y.startedAt || '').localeCompare(String(x.startedAt || '')))[0] : null;
    if (live) {
      const over = overTurnLimit(me); if (over) return json(res, 200, { error: over });
      const m = messenger.post({ kind: asUser ? 'instruction' : 'question', from: msgParty(me), to: msgParty(live), text: msg });
      return json(res, 200, {
        ok: true,
        messageId: m.id,
        to: c.name,
        toId: c.root,
        agent: live.agent,
        into_running_turn: true,
        ...(asUser ? { as_user_instruction: true } : {}),
        note: asUser ? '사용자 지시를 그 모델의 실행 중인 턴에 [사용자 지시]로 넣었다(새 턴 없음). 받았다는 답은 그 모델이 reply로 보낸다.' : '그 모델의 실행 중인 턴에 넣는다(새 턴 없음). 답은 그 모델이 reply로 보낸다.'
      });
    }
    if (own && !asUser) return json(res, 200, { error: `이 대화의 ${NAME[want]}는 지금 작업 중이 아니다. 일을 맡기려면 delegate를, 참고만 할 것이면 leave_note를 써라(다음 턴에 보인다). 사용자의 지시를 옮기는 것이면 as_user_instruction=true로 보내라(그 지시로 새 턴이 시작된다).` });
    const maxDepth = agentLimitsOf().depth, depth = (me && me.relayDepth) || 0;
    if (maxDepth && depth >= maxDepth) return json(res, 200, { error: `전달 사슬이 사용자가 정한 ${maxDepth}단계에 닿아 더 보낼 수 없다. 사용자에게 알려라.` });
    { const over = overTurnLimit(me); if (over) return json(res, 200, { error: over }); }
    if (me?.command && !asUser) return json(res, 200, { error: T('지휘 모드에서는 command_workers를 사용하세요.') });
    const job = relayTurn(me, c, want || lastAgentOf(c.root, c), msg, asUser, b.include_recent_turns);
    return json(res, 200, {
      ok: true,
      jobId: job.id,
      to: c.name,
      toId: c.root,
      agent: job.agent,
      queued: job.status === 'queued',
      note: job.status === 'queued' ? '그 대화의 다른 작업이 끝나면 시작한다' : '바로 시작했다'
    });
  }

  async function delegate(res, { me, myRoot, myLabel, b, op }) {
    if (op === 'delegate_status') {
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
    if (!me) return json(res, 200, { error: '어느 턴에서 부른 것인지 알 수 없어 위임할 수 없다' });
    const target = AGENTS.includes(b.agent) ? b.agent : '';
    if (!target) return json(res, 200, { error: `대상 모델(agent)을 ${AGENTS.join('/')} 중에서 지정하라` });
    if (target === me.agent) return json(res, 200, { error: '같은 모델에는 위임하지 않는다. 직접 하거나 네 서브에이전트를 써라.' });
    if (target === 'codex' && !hasAgentAvailable('codex')) return json(res, 200, { error: 'Codex가 이 PC에 없다' });
    if (target === 'antigravity' && !hasAgentAvailable('antigravity')) return json(res, 200, { error: 'Antigravity가 이 PC에 없다' });
    const depth = me.relayDepth || 0, maxDepth = agentLimitsOf().depth;
    if (maxDepth && depth >= maxDepth) return json(res, 200, { error: `위임·전달 사슬이 사용자가 정한 ${maxDepth}단계에 닿아 더 맡길 수 없다. 사용자에게 알려라.` });
    const instruction = String(b.instruction || '').trim();
    if (!instruction) return json(res, 200, { error: 'instruction이 비어 있다' });
    { const over = overTurnLimit(me); if (over) return json(res, 200, { error: over }); }
    const skill = String(b.skill || '').trim().slice(0, 80);
    const mode = delegatedMode(me, target, b.permission);
    const attachments = [];
    for (const file of Array.isArray(b.files) ? b.files : []) {
      if (typeof file !== 'string' || !file.trim()) continue;
      const f = file.trim();
      const type = /\.png$/i.test(f) ? 'image/png' : /\.jpe?g$/i.test(f) ? 'image/jpeg' : /\.gif$/i.test(f) ? 'image/gif' : /\.webp$/i.test(f) ? 'image/webp' : 'application/octet-stream';
      const attachment = validAttachment({ path: f, type });
      if (attachment === true) attachments.push({ path: f, name: path.basename(f), type });
      else if (attachment) attachments.push(attachment);
    }
    const lc = myRoot ? lastChoiceFor(myRoot, target) : { model: '', effort: '' };
    const model = /^[a-z0-9.\-]{0,40}$/i.test(String(b.model || '')) ? String(b.model || '') : '';
    const effort = EFFORT_RE.test(String(b.effort || '')) ? String(b.effort || '') : '';
    // No more left in a 5-hour or weekly window of that model (or no more than the user keeps back): its turn would fail or run on paid
    // extra usage, so the delegating model is told to pick another one.
    const av = availability(target, model || lc.model || '', myRoot);
    if (!av.available) { const L = agentLimitsOf(); return json(res, 200, { error: `${NAME[target]}의 구독 한도가 남지 않았다(${av.blockedBy.join(', ')}${L.reserve5h || L.reserveWeek ? ` · 사용자가 남겨 두라고 한 5시간 ${L.reserve5h}%·주간 ${L.reserveWeek}% 포함` : ''}). 다른 모델에 맡기거나 직접 하라.`, models: modelsSummary(myRoot) }); }
    const look = byLang(target === 'claude' ? 'Read 도구로 열면 보인다' : target === 'codex' ? 'view_image 도구로 볼 수 있다' : '열어 보라', target === 'claude' ? 'show when you open them with the Read tool' : target === 'codex' ? 'can be seen with the view_image tool' : 'open them to look');
    const fileNote = attachments.length ? '\n' + byLang(`첨부 파일(절대 경로, 이미지는 ${look}):`, `Attached files (absolute paths; images ${look}):`) + `\n${attachments.map(a => '- ' + a.path).join('\n')}` : '';
    // The sub-task text carries only the sub-task. Quoting the delegating turn's own request here (tried 2026-11-11) made a
    // small model carry out that request instead of the [위임] line, so whatever context the sub-task needs goes into `instruction`.
    const text = byLang(`[위임 작업 · ${myLabel}가 맡김] 아래는 사용자가 아니라 같은 대화의 다른 모델이 맡긴 하위 작업이다. 이 대화의 맥락 안에서, 주어진 권한 범위에서 수행하라. 네가 할 일은 아래 [위임] 한 가지뿐이다. 대화 기록에 보이는 다른 요청(맡긴 모델이 사용자에게 받은 요청 포함)은 맡긴 모델의 몫이니 수행하지 마라. 결과는 맡긴 모델에게 그대로 전달된다.\n${CONTEXT_END}\n[위임] ${instruction}${skill ? `\n(가능하면 '${skill}' 스킬·도구를 써서 하라.)` : ''}${fileNote}\n\n일하다 꼭 확인할 것이 생기면 send_to_conversation(conversation=이 대화 id, agent=${me.agent})로 맡긴 모델에게 물을 수 있다(그 턴이 실행 중이면 바로 전달된다). 답은 맡긴 쪽이 바로 쓸 수 있게 결과부터 적어라. 만들거나 바꾼 파일이 있으면 절대 경로(이미지 포함)를, 하지 못했거나 확인하지 못한 것이 있으면 그것도 덧붙여라. 없으면 적지 마라.`,
      `[Delegated task · from ${myLabel}] Below is a sub-task handed over not by the user but by another model of the same conversation. Carry it out within this conversation's context and the permissions you were given. Your only job is the [Delegated task] below. Other requests you see in the conversation record (the ones the delegating model got from the user included) are that model's to do: do not carry them out. Your result goes back to the delegating model as it is.\n${CONTEXT_END}\n[Delegated task] ${instruction}${skill ? `\n(Use the '${skill}' skill or tool if you can.)` : ''}${fileNote}\n\nIf you must check something while you work, you can ask the delegating model with send_to_conversation(conversation=this conversation's id, agent=${me.agent}) (if its turn is running, the question reaches it at once). Start your answer with the result, so the delegating side can use it right away. Add the absolute paths of any files you made or changed (images included), and anything you could not do or could not check. Leave those out if there are none.`);
    const job = {
      id: nextJobId(),
      agent: target,
      text,
      cwd: me.cwd,
      mode,
      model: model || lc.model,
      effort: effort || lc.effort,
      attachments,
      resumeId: null,
      fork: false,
      status: 'new',
      createdAt: new Date().toISOString(),
      relayFrom: myRoot || 'agent',
      relayBy: 'agent',
      relayKind: 'delegate',
      relayDepth: depth + 1,
      kind: 'delegate',
      delegateFrom: me.id,
      delegateFromAgent: me.agent
    };
    if (myRoot) attachToConversation(job, myRoot, false);
    // Nobody waiting for the result (wait=false, the wait ran out, or a question to the delegating turn ended the wait): it goes into the
    // delegating turn as a [위임 결과] message, or into the conversation as a note when that turn is over.
    let waiting = b.wait !== false;
    const pushResult = j => {
      const r = delegateResult(j);
      const text = `${NAME[j.agent]} ${r.ok ? '끝남' : '실패'}${r.error ? ` (${r.error})` : ''}: ${r.answer.slice(0, 6000)}${r.files.length ? `\n파일: ${r.files.join(', ')}` : ''}`;
      messenger.post({ kind: 'result', from: msgParty(j), to: msgParty(me), text, meta: { childJobId: j.id } });
    };
    const done = new Promise(resolve => {
      job.onDone = j => {
        broadcast('job.note', { jobId: me.id, note: T`${j.ok ? '✓' : '⚠'} ${NAME[target]} 위임 ${j.ok ? T('끝남') : T('실패')}: ${String(j.text_out || j.error || '').replace(/\s+/g, ' ').slice(0, 100)}` });
        if (!waiting) {
          try { pushResult(j); } catch (e) { /* delegate_status still has it */ }
        }
        resolve(j);
      };
    });
    broadcast('job.note', { jobId: me.id, note: T`${NAME[target]}에 위임: ${instruction.slice(0, 100)}` });
    enqueue(job);
    if (!waiting) return json(res, 200, {
      ok: true,
      childJobId: job.id,
      agent: target,
      queued: job.status === 'queued',
      note: '기다리지 않고 돌아왔다. 결과는 끝나는 대로 이 턴에 [위임 결과]로 들어온다(이 턴이 먼저 끝나면 대화에 알림으로 남는다). delegate_status(child_job_id)로도 볼 수 있다.'
    });
    const limit = Math.min(Math.max(Number(b.timeout_sec) || 600, 30), 1500) * 1000;
    const asked = messenger.incoming(me.id); // the sub-task's model (or anyone) asking this turn something ends the wait: it could not answer while waiting
    const result = await Promise.race([done, new Promise(r => setTimeout(() => r(null), limit)), asked.promise.then(q => ({ incoming: q }))]);
    asked.cancel();
    if (result && result.incoming) { waiting = false; return json(res, 200, {
      ok: false,
      running: true,
      childJobId: job.id,
      agent: target,
      incoming: result.incoming,
      note: '기다리는 동안 이 턴에 질문이 왔다. reply로 먼저 답하라. 위임은 계속 진행되고, 결과는 끝나는 대로 이 턴에 [위임 결과]로 들어온다.'
    }); }
    if (!result) { waiting = false; return json(res, 200, {
      ok: false,
      running: true,
      childJobId: job.id,
      agent: target,
      note: `${limit / 1000}초 안에 끝나지 않았다. 계속 진행 중이며, 결과는 끝나는 대로 이 턴에 [위임 결과]로 들어온다. delegate_status(child_job_id)로도 볼 수 있다.`
    }); }
    return json(res, 200, delegateResult(result));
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

  return { match };
}

module.exports = { createAgentRoutes, settingsToolOn, hiddenConversations };
