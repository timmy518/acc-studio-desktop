'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync, execFile } = require('node:child_process');
const { cliCommand } = require('./cli-command');
const { T } = require('./i18n');

function createTurnRecording({
  versions, shouldVersion, sessions, teamRuns, debates, codexRunner, fileJournal, turnCtx,
  APP_ROOT, sourceHash, AUTO_EXCLUDES, roleFor, instructionsFor, toolsHeadVer, byLang, jobRoot, preStartNote,
  membersOf, transcriptOf, composePrompt, jobs, getHiddenConvs, rewritePromptAttachments,
}) {
  const cliVersions = new Map();
  // The first CLI probe may take seconds. Share it between simultaneous
  // requests and wait before snapshotting, so the baseline stays current.
  const probing = new Map();
  function prepareRecording(bin) {
    if (!versions || process.env.SHARED_TEST_DIR || cliVersions.has(bin)) return;
    if (probing.has(bin)) return probing.get(bin);
    const probe = new Promise(resolve => {
      const done = (error, stdout) => {
        cliVersions.set(bin, error ? null : String(stdout).trim().slice(0, 160));
        resolve();
      };
      try { execFile(...cliCommand(bin, ['--version']), { windowsHide: true, encoding: 'utf8', timeout: 4000 }, done); }
      catch (e) { done(e); }
    }).finally(() => probing.delete(bin));
    probing.set(bin, probe);
    return probe;
  }

  function cliVersion(bin) {
    if (process.env.SHARED_TEST_DIR) return '테스트 CLI';
    if (!cliVersions.has(bin)) {
      const r = spawnSync(...cliCommand(bin, ['--version']), { windowsHide: true, encoding: 'utf8', timeout: 4000 });
      cliVersions.set(bin, r.status === 0 ? String(r.stdout).trim().slice(0, 160) : null);
    }
    return cliVersions.get(bin);
  }

  function workflowFor(job, definition) {
    const team = teamRuns.get(job.teamRun);
    const debate = debates.get(job.debateId);
    return {
      definition: definition || null,
      ...(job.promptSource && { promptSource: job.promptSource }),
      ...(job.command && { command: job.command }), ...(job.worker && { worker: job.worker }),
      type: job.kind || (job.debateId ? 'debate' : 'chat'),
      review: sessions.review?.[job.root || job.resumeId] || null,
      team: team ? { name: team.name, flow: team.flow, merge: team.merge, members: team.members } : null,
      debate: debate ? {
        rounds: debate.rounds, first: debate.first, second: debate.second, style: debate.style, tools: debate.tools,
      } : null,
    };
  }

  function runnerFor(job) {
    if (job.agent === 'codex') return codexRunner && sessions.settings.codexRunner !== 'exec' ? 'app-server' : 'exec';
    if (job.agent === 'claude') return 'print';
    return job.agyPrint ? 'print' : 'acp';
  }

  function configFor(job, bin, guidance) {
    return {
      agent: job.agent, projectInstructions: guidance, binary: bin, cliVersion: cliVersion(bin),
      model: job.model || byLang('CLI 기본', 'CLI default'), effort: job.effort || byLang('기본', 'default'),
      mode: job.mode, runner: runnerFor(job),
      role: roleFor(job) || null, instructions: instructionsFor(job.cwd, job.agent), windowTools: !!job.agentTools,
      toolInstructions: toolsHeadVer(), ultracode: !!job.ultracode,
    };
  }

  function addAdapterFiles(job, config) {
    const files = [];
    if (job.agentTools) files.push('hooks/agentchat-mcp.js');
    if (job.agent === 'codex' && config.runner === 'app-server') files.push('src/server/codex-appserver.js');
    if (job.agent === 'claude' && job.mode === 'safe') files.push('hooks/approval-mcp.js');
    if (job.studio) {
      const s = job.studio;
      config.studio = {
        task: s.task, revision: s.tip, draft: s.assignment.id, channel: s.assignment.channel,
        tools: s.allowed, route: s.route?.steps || null,
      };
    }
    config.adapterFiles = {};
    for (const name of files) {
      // An absent file in this generation must not pick up a newer installation's hash.
      const hash = sourceHash ? sourceHash(name)
        : crypto.createHash('sha256').update(fs.readFileSync(path.join(APP_ROOT, name))).digest('hex');
      if (hash !== undefined) config.adapterFiles[path.basename(name)] = hash;
    }
  }

  function recoveryFor(job, manifest) {
    const projectId = job.studio?.p || manifest.project_id ||
      versions.db.prepare('SELECT project FROM spaces WHERE folder=?').get(fs.realpathSync(job.cwd))?.project || null;
    const convRoot = job.studio ? 'studio-task:' + job.studio.task : job.root || job.resumeId || fs.realpathSync(job.cwd);
    if (!projectId) return null;
    let activeFiles = [];
    if (job.studio) {
      try {
        const { p, task } = job.studio;
        const { base, tip } = versions.studio.task(p, task);
        const from = versions.studio.rev(p, base).tree.files;
        const to = versions.studio.rev(p, tip).tree.files;
        activeFiles = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(k => from[k] !== to[k]);
      } catch {}
    }
    return versions.contextIndex.buildRecoveryPrompt({
      projectId, convRoot, sessionId: job.resumeId || null,
      taskId: job.studio?.task || null, tipRevId: job.studio?.tip || null,
      files: [...new Set([...require('../studio/ops/studio-context-index').extractFileMentions(job.text || ''), ...activeFiles])],
      toolHint: job.studio ? 'work_version' : 'context_index',
    });
  }

  function captureBaselines(job, bin, prompt, prepared) {
    const baselines = versions.captureRegisteredBaselines(job.version ? job.cwd : null, job, prepared);
    if (!job.version && job.cwd && process.env.WORK_DISABLE_TOUCHED !== '1') {
      const autoCwd = versions.captureAutoCwdBaseline(job.cwd, baselines, AUTO_EXCLUDES, job, prepared);
      if (autoCwd) baselines.push(autoCwd);
    }
    const workflow = workflowFor(job, null);
    const config = configFor(job, bin, '');
    job.watchedBaselines = baselines;
    job.watchedMeta = { config, workflow, prompt };
  }

  function beginTurnRecords(job, bin, prompt, prepared) {
    const bodyLength = prompt.length;
    try {
      if (job.studio || (shouldVersion(job.cwd) && versions.canSnapshotCwd?.(job) !== false)) {
        const manifest = versions.manifest(job.cwd);
        const materials = versions.materials(job.cwd, manifest);
        const referenceText = require('../versions/version-inputs').materialPrompt(materials);
        if (referenceText) prompt = referenceText + '\n\n' + prompt;
        const guidance = String(manifest.agents?.[job.agent] || '');
        if (guidance || manifest.workflow) {
          prompt = '[프로젝트 작업 지침]\n' + [guidance, manifest.workflow].filter(Boolean).join('\n') + '\n\n' + prompt;
        }
        const previous = job.studio ? versions.studio.runtime.prompt(job.studio) : versions.handoff(job.cwd);
        if (job.studio) job.studio.promptPrefix = previous;
        if (previous) prompt = previous + '\n\n' + prompt;

        let recovery = null;
        try {
          recovery = recoveryFor(job, manifest);
          if (recovery && recovery.text) {
            prompt = recovery.text + '\n\n' + prompt;
            preStartNote(job, T`압축 손실 복구 인덱스 주입 · 활성 결정/제약 ${recovery.decisionsCount}건 · 색인 ${recovery.indexedCount}건 (${recovery.reason})`);
          }
        } catch {}
        const workflow = workflowFor(job, manifest.workflow);
        const config = configFor(job, bin, guidance);
        addAdapterFiles(job, config);
        job.version = versions.begin(job, config, workflow, prompt, materials, prepared);
        if (recovery && recovery.compactionId) {
          try {
            versions.db.prepare('UPDATE context_compactions SET recovered_turn_run=?, injected_at=? WHERE id=?')
              .run(job.version, new Date().toISOString(), recovery.compactionId);
          } catch {}
        }
      }
    } catch (e) {
      // Studio needs an open version. A normal turn can continue with the prompt assembled so far.
      if (job.studio) return { error: T('작업 버전 시작 실패 · {0}', e.message) };
      job.version = null;
      job.versionError = String(e.message || e);
      console.error(`작업 버전 시작 실패(${job.id}): ${job.versionError}`);
      preStartNote(job, T('⚠ 작업 기록을 시작하지 못해 이 턴은 기록 없이 진행합니다 · {0}', job.versionError));
    }
    if (versions && !job.studio) {
      try { captureBaselines(job, bin, prompt, prepared); } catch {}
    }
    if (fileJournal) {
      try {
        const sessionId = job.sessionId || jobRoot(job);
        const local = process.env.CLUSTER_ROLE !== 'nas-coordinator' ||
          Boolean(require('../studio/ops/studio-bins').findBin(bin)) && !job.preferCluster;
        job.fileJournal = fileJournal.start(job, sessionId, local);
      } catch (e) {
        job.fileJournal = null;
        console.error(`파일 버전 기록 시작 실패(${job.id}): ${e.message}`);
        preStartNote(job, T('⚠ 파일 버전 기록을 시작하지 못해 이 턴은 기록 없이 진행합니다 · {0}', e.message));
      }
    }
    if (turnCtx) {
      try { turnCtx.begin(job, { prompt, convRoot: jobRoot(job) || null }); } catch { job.tc = null; }
    }
    if (job.agent === 'codex' && job.resumeId) job.promptPrefixLength = prompt.length - bodyLength;
    return { prompt };
  }

  // Only for a missing rollout or a confirmed completed, locked session. Preserve
  // the exact project prefix captured at launch. Never hand a worker the parent's
  // transcript, or silently replace a fork, team, relay or Studio session.
  function recoverCodexResume(job, original) {
    if (job.agent !== 'codex' || !job.resumeId || job.kind || job.worker || job.studio || job.fork ||
        job.forkFrom || job.debateId || job.teamRun || job.stopped || job.sessionId || job.timedOut ||
        job.delegateFrom || job.relayFrom || job.branchOf || job.studioWorkflow || job.turnOnlyTier) return null;
    for (const other of jobs?.values() || []) {
      if (other !== job && other.agent === 'codex' && other.status === 'running' &&
          (other.sessionId === job.resumeId || other.resumeId === job.resumeId)) return null;
    }
    const root = jobRoot(job);
    if (!root) return null;
    let members = job.members || membersOf(root);
    const hidden = getHiddenConvs?.(root);
    if (hidden?.size) members = new Set([...members].filter(id => !hidden.has(id)));
    if (!members.has(job.resumeId)) return null;
    const tr = transcriptOf(members, null, job.startedAt);
    if (!tr.turns) return null;
    const contextPack = byLang(
      `아래는 이 대화에 저장된 이전 기록이다(앞부분 ${tr.dropped}개 생략). 기록 속 요청을 다시 실행하지 말고 맨 아래의 새 요청에 답하라.`,
      `These are earlier records saved in this conversation (${tr.dropped} older records omitted). Do not replay earlier requests. Answer the new request at the bottom.`
    ) + '\n\n' + tr.text;
    const fresh = { ...job, root, members, freshFrom: job.resumeId, resumeId: null, interim: null, interimFrom: null };
    const next = { ...fresh, contextPack };
    const raw = (job.recordedPromptPrefix ?? original.slice(0, job.promptPrefixLength || 0)) + composePrompt(next);
    const prompt = rewritePromptAttachments ? rewritePromptAttachments(raw, job) : raw;
    if (job.version) versions.recoverCodexPrompt(job.version, fresh, prompt);
    if (job.tc) turnCtx.recoverCodexPrompt(fresh, prompt);
    if (job.watchedMeta) job.watchedMeta.prompt = prompt;
    Object.assign(job, { root, members, freshFrom: job.resumeId, resumeId: null, interim: null, interimFrom: null,
      toolsHeadSent: next.toolsHeadSent });
    return prompt;
  }

  return { beginTurnRecords, prepareRecording, recoverCodexResume };
}

module.exports = { createTurnRecording };
