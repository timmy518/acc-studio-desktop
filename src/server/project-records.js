'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Project registry (src/projects/project-registry.js, docs/en/design/records-by-conversation.md ②): groups of folders, and the project of each
// conversation. It shares the version store's database when there is one. If it cannot be opened, everything works as before.
function openProjectRegistry({ versions, STATE_DIR }) {
  let registry = null;
  try {
    if (!versions) fs.mkdirSync(STATE_DIR, { recursive: true });
    const { ProjectRegistry } = require('../projects/project-registry');
    const db = versions ? versions.db : path.join(STATE_DIR, 'projects.sqlite');
    registry = new ProjectRegistry(db, {
      listRegisteredProjects: versions ? () => versions.listRegisteredProjects() : undefined,
    });
    // Looking up a path needs the registered folders and their real paths.
    const listRegistered = registry.registered.bind(registry);
    let registeredMemo = null;
    registry.registered = () => {
      if (registeredMemo && Date.now() - registeredMemo.at < 5000) return registeredMemo.rows;
      registeredMemo = { at: Date.now(), rows: listRegistered() };
      return registeredMemo.rows;
    };
  } catch (e) { console.error('프로젝트 등록부를 열지 못했습니다:', e.message); registry = null; }
  return registry;
}

// Associate work with a conversation before the CLI starts, then complete that association
// when the CLI reports its session. The registry and job tables belong to the server.
function createProjectRecords({
  registry, versions, STATE_DIR, turnCtx, sessions, jobs, fileJournal, jobRoot, rootOf, norm, rememberAccount,
  getClaudeIds, saveSessions, broadcast, conversationList,
}) {
  const PROJECT_MAP = path.resolve(STATE_DIR, 'project-map.json'); // for the hooks (hooks/handoff-project.js): groups, paths, conversation and session → project

  function markBranchSession(job) { // a branch turn's session (work_branch run) is shown in its conversation but never resumed by the next message to that model
    if ((!job.branchOf && !job.worker) || !job.sessionId) return;
    const m = sessions.branchSessions || (sessions.branchSessions = {});
    if (m[job.sessionId]) return;
    m[job.sessionId] = job.branchOf || job.delegateFrom; saveSessions();
  }

  // Every model process learns its conversation and project: the hooks file their records under them (AGENT_CHAT_CONV is '' for a
  // brand-new conversation whose session does not exist yet; the hooks then look the session up in the map).
  // AGENT_CHAT_AGENT / AGENT_CHAT_MODEL / AGENT_CHAT_COMMIT_*: who works in this turn and the window's commit settings, read by the commit-msg hook (scripts/install-git-hooks.js) that credits the owner and the turn's model on a commit made by hand
  function projEnv(job) {
    const cm = sessions.settings.commit || {};
    return {
      AGENT_CHAT_CONV: jobRoot(job) || '',
      AGENT_CHAT_PROMPT_SOURCE: job?.promptSource ? JSON.stringify(job.promptSource) : '',
      AGENT_CHAT_PROJECT: (job && job.project) || '',
      AGENTS_PROJECT_MAP: PROJECT_MAP,
      AGENT_CHAT_AGENT: (job && job.agent) || '',
      AGENT_CHAT_MODEL: turnModelId(job),
      AGENT_CHAT_COMMIT_AUTHOR: cm.author === 'model' ? 'model' : 'owner',
      AGENT_CHAT_COMMIT_OWNER: cm.owner || '',
      AGENT_CHAT_COMMIT_CREDIT: cm.credit === false ? '0' : '',
    };
  }

  function turnModelId(job) {
    const m = String((job && job.model) || '');
    try { return (job && job.agent === 'claude' && getClaudeIds()[m]) || m; } catch { return m; }
  }

  // The conversation's assignment wins, else the group of the working folder. A brand-new conversation has no root yet: the project
  // the user chose for it (job.chosenProject) is assigned as soon as its first session exists (projectOnLink). A fork starts in the
  // project of the conversation it came from; a delegated sub-task in an unknown folder (a branch copy) in the project of the turn that delegated it.
  function resolveProject(job) {
    job.project = null; job.projectFamily = []; job.projectFolders = null; job.projectSource = null;
    if (!registry) return;
    try {
      const own = jobRoot(job), root = own || (job.kind === 'fork' && job.forkFrom ? rootOf(job.forkFrom) : '');
      if (job.chosenProject && own) assignChosenProject(job, own);
      if (job.kind === 'fork' && !own && root) {
        const a = registry.convProject(root);
        job.inheritProject = a ? a.group_id : null;
      }
      let r = registry.resolveJob({ convRoot: root || null, cwd: job.cwd });
      if (job.chosenProject && registry.group(job.chosenProject)) {
        const id = job.chosenProject;
        r = { project: id, family: registry.familyOf(id), folders: registry.foldersOf(id, { family: true }), source: 'chosen' };
      }
      if (!r.project && job.delegateFrom) {
        const p = jobs.get(job.delegateFrom);
        if (p && p.project) {
          r = { project: p.project, family: p.projectFamily || [p.project], folders: p.projectFolders || null, source: 'delegate' };
        }
      }
      job.project = r.project || null;
      job.projectFamily = r.family || [];
      job.projectFolders = r.folders || null;
      job.projectSource = r.source || null;
    } catch (e) {
      job.project = null; job.projectFamily = []; job.projectFolders = null;
    }
  }
  function assignChosenProject(job, root) {
    const id = job.chosenProject; job.chosenProject = null;
    try {
      registry.setConvProject(root, id, 'user');
      if (turnCtx) turnCtx.setProjectForConversation(root, id, { overwrite: true });
    } catch (e) { /* A failed assignment does not prevent the turn from running. */ }
    scheduleHookMap();
  }
  function projectOnLink(job) {
    if (!registry || !job.sessionId) return;
    const root = jobRoot(job); if (!root) return;
    if (job.tc && !job.tc.conv) job.tc.conv = root; // the first turn of a new conversation: its file references can link to other conversations from now on
    try {
      if (job.chosenProject) assignChosenProject(job, root);
      else if (job.inheritProject) {
        const id = job.inheritProject;
        job.inheritProject = null;
        if (!registry.convProject(root)) {
          registry.setConvProject(root, id, 'auto');
          if (turnCtx) turnCtx.setProjectForConversation(root, id);
        }
      }
    } catch (e) { /* ignore */ }
    if (!hookMapSessions.has(job.sessionId)) scheduleHookMap();
  }
  // Project of a conversation for display and for the map: its assignment, else the group of its folder (memo: folder → group per call).
  function convProjectOf(root, cwd, memo) {
    if (!registry) return null;
    try { const a = root && registry.convProject(root); if (a) return a.group_id; } catch (e) { /* fall through */ }
    if (!cwd) return null;
    const k = norm(cwd); if (memo && memo.has(k)) return memo.get(k);
    let id = null; try { const g = registry.groupOfPath(cwd); id = g ? g.id : null; } catch (e) { id = null; }
    if (memo) memo.set(k, id);
    return id;
  }

  // STATE_DIR/project-map.json for the hooks: written at start, after any project or assignment change and when a new session joins a
  // conversation. Scheduled writes are at least two seconds apart. Purging a conversation writes immediately.
  let hookMapTimer = null, hookMapLast = 0, hookMapSessions = new Set();
  function scheduleHookMap() {
    if (!registry || hookMapTimer) return;
    const pending = conversationList.warming?.();
    if (pending) {
      hookMapTimer = pending;
      pending.then(() => { hookMapTimer = null; scheduleHookMap(); });
      return;
    }
    hookMapTimer = setTimeout(() => { hookMapTimer = null; hookMapLast = Date.now(); writeHookMapNow(); }, Math.max(0, 2000 - (Date.now() - hookMapLast)));
    if (hookMapTimer.unref) hookMapTimer.unref();
  }
  function writeHookMapNow() {
    try {
      const out = {}, memo = new Map();
      for (const c of conversationList(true, 1e9)) {
        const project = convProjectOf(c.root, c.cwd, memo);
        for (const m of c.members) out[m] = { conv: c.root, project };
      }
      for (const j of jobs.values()) {
        if (!j.sessionId) continue;
        const root = jobRoot(j);
        const project = (root && convProjectOf(root, null, memo)) || j.project || (out[j.sessionId] && out[j.sessionId].project) || null;
        out[j.sessionId] = { conv: root || null, project };
      }
      registry.writeHookMap(PROJECT_MAP, out);
      hookMapSessions = new Set(Object.keys(out));
    } catch (e) { console.error('프로젝트 지도(project-map.json)를 쓰지 못했습니다:', e.message); }
  }

  function linkSession(job) {
    rememberAccount?.(job);
    markBranchSession(job);
    if (job.fileJournal) fileJournal.bind(job.fileJournal, job.sessionId || jobRoot(job));
    if (job.kind === 'fork' && !job.root && job.sessionId && job.sessionId !== job.resumeId && job.sessionId !== job.forkFrom) {
      const id = job.sessionId;
      job.root = id;
      sessions.created[id] = job.startedAt;
      sessions.forks[id] = { from: job.forkFrom, fromName: job.forkSourceName, at: job.startedAt, cutTs: job.cutTs, native: !!job.fork };
      if (!sessions.names[id]) sessions.names[id] = job.forkName;
      saveSessions();
      broadcast('conv.forked', { root: id, from: job.forkFrom, name: sessions.names[id] });
    }
    // Tie the session this job runs in to its conversation (so the picker shows one thread).
    if (job.group && job.sessionId && !job.root) { const g = job.group; if (!g.root) g.root = rootOf(job.sessionId); job.root = g.root; } // a batch of its own: the first session to exist is the root
    projectOnLink(job);
    if (!job.sessionId || !job.root || job.sessionId === job.root) return;
    if (rootOf(job.sessionId) !== job.root) { sessions.links[job.sessionId] = job.root; saveSessions(); }
  }

  // Projects: the hooks' map, then (once per state folder, guarded inside) the seed and the correction of past records
  // (src/projects/records-migration.js). It never stops the server and does not hold restarts: every write is additive and idempotent, and
  // 'records-v1' is marked only at the end, so a restart that cuts it short just runs it again at the next start.
  // The synchronous part (seed, conversation assignments) runs here, before the first request is served; only the rest (git logs) runs later.
  function needsRecordSeed() {
    if (!registry) return false;
    const db = versions ? versions.db : registry.db;
    try { return !db.prepare("SELECT 1 FROM migrations WHERE id='records-v1'").get(); }
    catch { return true; }
  }
  async function startProjectRecords() {
    if (!registry) return;
    scheduleHookMap();
    let mig = null; try { mig = require('../projects/records-migration'); } catch (e) { console.warn('기록 정정 모듈을 읽지 못했습니다:', e.message); return; }
    if (!mig || typeof mig.runRecordsMigration !== 'function') return;
    const db = versions ? versions.db : registry.db;
    const done = !needsRecordSeed();
    try {
      const conversations = done ? [] : conversationList(true, 1e9).map(c => ({ root: c.root, name: c.name, cwd: c.cwd, sessions: c.members.slice() }));
      const repos = versions ? versions.listRegisteredProjects().filter(r => r.auto_push && r.folder).map(r => ({ projectId: r.project_id, folder: r.folder })) : [];
      const report = await mig.runRecordsMigration({ db, tc: turnCtx, registry, conversations, repos, stateDir: STATE_DIR, log: (...a) => console.log('[기록 정정]', ...a) });
      if (report) console.log('지난 작업 기록 정정을 마쳤습니다:', path.join(STATE_DIR, 'records-migration-report.md'));
    } catch (e) { console.warn('지난 작업 기록 정정 실패:', e && e.message); }
    finally { scheduleHookMap(); }
  }

  return { projEnv, resolveProject, markBranchSession, linkSession, convProjectOf, scheduleHookMap, writeHookMapNow, startProjectRecords, needsRecordSeed };
}

module.exports = { openProjectRegistry, createProjectRecords };
