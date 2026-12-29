'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MODES, EFFORT_RE, othersOf } = require('./model-choices');

// The replaceable application server. Constructing a standby must not open a
// store, bind a port, register a timer, dispatch work or change shared state.
// All persistent capabilities are supplied once by live-view.js.
function buildServer(require, host, assets, live, initial, sourceHash) {
  const {
    APP_ROOT, claudeModelName, stripContext, timed, i18n, T, PORT, LAN, LOG, STATE_DIR, UPLOAD_DIR, versions,
    fileJournal, turnCtx, registry, shouldVersion, STUDIO_PAGE, nasBackups, jobs, windowEvents, broadcast,
    cluster, remoteTaskJobs, HOME, DEFAULT_CWD_ENV, ENV_TIMEOUT_MS, timeoutLabel, AGENTS, NAME, asAgent,
    asMode, other, CLAUDE_BIN, CODEX_BIN, AGY_BIN, APPROVAL_MCP, AGENTCHAT_MCP, spawnModel, cleanChildEnv,
    cleanChildOverrides, jobKey, safeEq, isLoopback, isHttps, restartState, access, authed,
    noteAgySessionModels, agyLimitsRefresh, refreshCodexModels, effectiveCodexModels, hasAgentAvailable, cache,
    isDeleted, refresh, sessions, saveSessions, norm, skey, rootOf, membersOf, openElsewhere, claudeSubs,
    claudeSubFiles, getUsageLog, recordUsage, codexChildren, readWorkPage, conversationList, findConversation,
    enqueue, pump, WEB_DIR, queues, running, nextJobId, messaging, jobRoot, lastChoiceFor,
    attachToConversation, agentLimitsOf, messenger, resolveConversation, holdWork, later, busyReason,
    restartBlocker, scheduleExit, TURN_FILES, AUTO_EXCLUDES, fileScope, blockedDirs, terminals, browserPane,
    git, snapshotsOn, snapshotStore, saveSnapshots, takeSnapshot, restoreSnapshot, modelChoices, sendBatch,
    sharedConversationOf, mergeNote, linkConversations, splitSends, projEnv, resolveProject, markBranchSession,
    linkSession, convProjectOf, scheduleHookMap, usageInputs, noteLimits, limitLine, availability,
    modelsSummary, accounts, noteCodexLive, normalizeClaudeLimits, approvals, askTool, approvalAsk,
    approvalSummary, approvalDecide, pendingApprovals, approvalsOf, revokeCodex, claudeModelList,
    claudeCliState, claudeNoteModel, isClaudeUpdating, ctxLive, ctxCodex, ctxFinish, ctxView, maybeAutoName,
    summarize, debateService, debates, teamService, teamRuns, schedules, MISSED_CHOICES, deleteConversation,
    workRemoteOk, leadBins, leadAvailable, leadChoices, refreshLeadModels, AGY_PRINT, sequences,
    uploadTransfers, geminiState,
  } = host;
  const { json, readBody, createHandler } = require('./window-http').createWindowHttp(restartState);
  const { createPrompts, CONTEXT_END, byLang, toolsHeadVer } = require('./prompts');
  const { createWindowStatus } = require('./window-status');

  // Prompt composition reads the current state without owning a second copy.
  const prompts = createPrompts({
    getSessions: () => sessions, getEntries: () => cache.entries,
    norm, rootOf, agentLimitsOf: () => agentLimitsOf(), NAME, AGENTS, othersOf,
  });
  const { transcriptOf, instructionsFor, roleFor, composePrompt } = prompts;

  const fileView = require('./file-view').createFileView({
    isLocal: req => isLoopback(req),
    scope: fileScope.scope, never: () => blockedDirs,
    maxText: Number(process.env.AGENTCHAT_FILE_VIEW_MAX_TEXT) || undefined, // tests make the limits small
    maxImage: Number(process.env.AGENTCHAT_FILE_VIEW_MAX_IMAGE) || undefined
  });

  const reports = require('./usage').createUsage({ ...usageInputs, rates: require('./usage-rates').createRates() });
  const { claudeUsage, codexUsage, agyUsage } = reports;

  // The CLI reports update state when a job is checked and calls pump when the update ends.
  const queue = require('./job-queue').createJobQueue({
    accounts, AGENTS, jobs, running, queues, jobRoot, getSettings: () => sessions.settings,
    isClaudeUpdating: () => isClaudeUpdating(), startJob: job => live.startJob(job),
    approvalsOf, approvalDecide, broadcast, T,
  });
  const { queuedView, preemptJob } = queue;

  // The shared restart gate, scheduler and CLI callbacks always see the
  // active queue. All generations use the same queues, slots and jobs.
  const settings = require('./window-settings').createWindowSettings({
    getSessions: () => sessions, saveSessions, norm, broadcast, T, i18n,
    invalidatePageBuild: () => live.windowAssets.invalidatePageBuild(),
    pump: () => pump(), isMissedChoice: value => MISSED_CHOICES.includes(value),
    revokeCodex: id => revokeCodex(id), onBrowserSettingChanged: () => browserPane.settingChanged(),
    effectiveCodexModels, claudeModels: () => claudeModelList(), AGENTS, MODES, EFFORT_RE, HOME, DEFAULT_CWD_ENV, ENV_TIMEOUT_MS,
  });
  const {
    turnTimeoutMs, effortModel, supportsEffort, defaultsOf, defaultCwd, applyDefaults,
    applySetting, setInstructions, setConvRole, setConvReview, setConvFlags, setConvName,
  } = settings;

  // The models' settings tool (agentchat `settings`): the keys above, described, checked and applied by agent-settings.js.
  const agentSettings = require('./agent-settings').createAgentSettings({
    get sessions() { return sessions; }, saveSessions: () => saveSessions(), norm, defaultsOf, applySetting, setInstructions, setConvRole, setConvReview, setConvFlags, setConvName,
    models: modelChoices,
    contextResetLimit: () => live.current.contextResetLimit(), snapshotsOn: () => snapshotsOn(), turnTimeoutMin: () => Math.round(turnTimeoutMs() / 60000),
    isDir: p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } },
    resolveConversation: (ref, mine) => resolveConversation(ref, null, mine), findConversation: root => findConversation(root),
  });

  // Keep branch jobs on the same ID sequence and queue as other turns.
  const { workBranch } = require('./work-branch').createWorkBranch({
    versions, T, NAME, broadcast, hasAgentAvailable, availability, agentLimitsOf, jobRoot, lastChoiceFor,
    EFFORT_RE, findConversation, byLang, CONTEXT_END, attachToConversation, enqueue, approvalAsk,
    nextJobId,
  });

  const { reviewDefault, maybeAutoReview } = require('./auto-review').createAutoReview({
    sessions, rootOf, AGENTS, NAME, byLang, CONTEXT_END, lastChoiceFor,
    nextJobId,
    broadcast, T, later, refresh, attachToConversation, enqueue,
  });

  const windowStatus = createWindowStatus({
    json, windowEvents, AGENTS, LOG, LAN, PORT, sessions, norm, defaultCwd, instructionsFor,
    cache, refresh, running, queues, jobRoot, queuedView, pendingApprovals, busyReason,
    bins: leadBins, leadAvailable,
    refreshCodexModels, modelChoices, claudeCliState, hasAgentAvailable,
    access, terminals, browserPane, reviewDefault, turnTimeoutMs,
  });

  const { createJobRoutes, createUploads } = require('./job-routes');
  const { createAgentRoutes, settingsToolOn, hiddenConversations } = require('./agent-routes');
  const uploads = createUploads(UPLOAD_DIR, { transfers: uploadTransfers, holdWork });
  const { validAttachment } = uploads;
  // the terminal tool goes to the same turns as the settings tool, and only when this PC can start a terminal
  function termToolOn(job) { return terminals.on && settingsToolOn(job); }
  const { createCliRecords, createCliEvents, toolSummary } = require('./cli-events');
  const cliRecords = createCliRecords({ versions, turnCtx });
  const { versionEvent, versionToolResult } = cliRecords;
  const turnFiles = require('./turn-files').createTurnFiles({
    TURN_FILES, AUTO_EXCLUDES, versions, fileJournal, versionEvent,
  });
  const { recordTurnFiles, turnFilesFor } = turnFiles;
  // the models' browser tool goes where the settings tool goes (turns the user sent), when this PC has a browser
  const browserToolOn = job => browserPane.available && settingsToolOn(job);
  const turnSteps = require('./turn-steps').createTurnSteps({
    STATE_DIR, getTurnCtx: () => turnCtx, getVersions: () => versions,
    broadcast, claudeSubs, claudeModelName, claudeSubFiles, jobRoot, toolSummary, versionToolResult, T,
  });
  const { stepsFile, recordTurnSteps } = turnSteps;
  const userPrompts = require('./user-prompts').createUserPrompts({ broadcast, steps: turnSteps, jobRoot, findConversation });
  const { createAgyPolicy, createAgyAcp, AGY_CREDITS_MSG } = require('./agy-acp');
  const { agyPrintFor, agyCreditsOn } = createAgyPolicy({ HOME, AGY_PRINT });

  const { createTurnNotes, createTurnRunner } = require('./turn-runner');
  const { preStartNote, flushPreNotes } = createTurnNotes(broadcast);
  const { tcToolOn, contextResetLimit, maybeStartFresh, prepareCross, turnQuery } =
    require('./context-continuation').createContextContinuation({
      turnCtx, sessions, rootOf, membersOf, findConversation, preStartNote, T, transcriptOf, cache, byLang, NAME,
      getHiddenConvs: root => hiddenConversations(conversationList, root),
      hasAgentChatMcp: () => fs.existsSync(AGENTCHAT_MCP),
    });
  const command = require('./command-workers').createCommand({
    jobs, queues, running, getSettings: () => sessions.settings, nextJobId, enqueue,
    finishJob: live.finishJob, modelChoices: leadChoices, hasAgentAvailable: leadAvailable, availability, broadcast, messaging,
    refreshModels: refreshLeadModels, applyDefaults,
  });
  const { finishJob: complete } = require('./turn-completion').createTurnCompletion({
    accounts, command, userPrompts,
    sessions, skey, stripContext, markBranchSession, toolsHeadVer, linkSession, saveSessions,
    approvalsOf, approvalDecide, versions, AUTO_EXCLUDES, fileJournal, jobRoot,
    recordTurnFiles, recordTurnSteps, recordUsage, ctxFinish, turnCtx, tcToolOn,
    snapshotStore, saveSnapshots, flushPreNotes, broadcast, running, messenger, pump,
    releaseJob: live.releaseJob, onJobFault: live.onJobFault,
    maybeAutoReview, refresh, maybeAutoName, jobs,
  });

  const finishJob = live.finishJob;
  const { shouldUseWorker, runRemoteTurn } = require('./remote-turn').createRemoteTurn({
    cluster, remoteTaskJobs, versions, fileJournal, NAME, PORT, LOG,
    jobRoot, rootOf, membersOf, transcriptOf, byLang, CONTEXT_END, refresh, broadcast, finishJob,
  });

  // ---------- conversation tools for the models (agentchat-mcp.js): look at other conversations, hand work over, leave notes ----------
  const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp)$/i;
  const { buildCommand, codexToolArgs, agyMcpServers } = require('./agent-command').createAgentCommand({
    CLAUDE_BIN, AGY_BIN, CODEX_BIN, APPROVAL_MCP, AGENTCHAT_MCP, PORT, IMAGE_TYPES,
    jobKey, projEnv, shouldVersion, tcToolOn, settingsToolOn, termToolOn, browserToolOn, agyPrintFor,
  });
  const { startAgyAcp, agyUpdate } = createAgyAcp({
    launch: { AGY_BIN, PORT, IMAGE_TYPES, spawnModel, cleanChildEnv, jobKey, projEnv },
    session: { agyMcpServers, agyCreditsOn, agyLimitsRefresh, noteAgySessionModels, agyUsage, linkSession },
    turn: { broadcast, finishJob, turnTimeoutMs, timeoutLabel, versionEvent, versionToolResult },
    approvals: { approvalsOf, approvalDecide, askTool, validAttachment },
    files: turnFiles, steps: turnSteps,
  });
  const { handleLine, codexTool, claudeFinal } = createCliEvents({
    userPrompts, broadcast, finishJob, linkSession, timeoutLabel, ctxLive, claudeSubs, claudeNoteModel, agyUpdate,
    records: cliRecords, steps: turnSteps, files: turnFiles, fileJournal,
    usage: { claudeUsage, agyUsage, codexUsage },
    limits: { agyLimitsRefresh, noteCodexLive, noteLimits, normalizeClaudeLimits, limitLine },
    approvals: { approvalsOf, approvalDecide },
  });
  const { startCliProcess } = require('./cli-process').createCliProcess({
    spawnModel, cleanChildEnv, PORT, jobKey, projEnv, turnTimeoutMs, timeoutLabel,
    handleLine, broadcast, finishJob, claudeFinal, claudeUsage,
  });

  // App-server is optional. Both turn recording and launch use the actual runner.
  const codexAdapter = require('./codex-adapter').createCodexAdapter({
    launch: { CODEX_BIN, PORT, IMAGE_TYPES, turnTimeoutMs, codexToolArgs, cleanChildOverrides, jobKey, projEnv },
    broadcast, linkSession, shouldVersion, codexTool, ctxCodex, noteCodexLive, finishJob,
    onMissingRollout: (job, prompt) => recoverCodexResume(job, prompt),
    records: cliRecords, steps: turnSteps, files: turnFiles, fileJournal, terminals, approvals, userPrompts,
  });
  let codexRunner = null;
  try {
    codexRunner = require('./codex-appserver.js').createCodexAppServer(codexAdapter);
  } catch (e) {
    if (!initial) throw e;
    console.error('codex-appserver.js를 읽지 못했습니다. Codex는 exec 방식으로 실행합니다:', e.message);
  }

  const { beginTurnRecords, prepareRecording, recoverCodexResume } = require('./turn-recording').createTurnRecording({
    versions, shouldVersion, sessions, teamRuns, debates, codexRunner, fileJournal, turnCtx,
    APP_ROOT, sourceHash, AUTO_EXCLUDES, roleFor, instructionsFor, toolsHeadVer, byLang, jobRoot, preStartNote,
    membersOf, transcriptOf, composePrompt, jobs,
    getHiddenConvs: root => hiddenConversations(conversationList, root),
  });
  const { startJob } = createTurnRunner({
    accounts, command,
    running, broadcast, finishJob, flushPreNotes, sessions,
    setup: { refreshCodexModels, applyDefaults, resolveProject, effortModel, maybeStartFresh, prepareCross },
    records: {
      versions, shouldVersion, prepareRecording, snapshotsOn, takeSnapshot,
      beginTurnRecords: timed('turn.open', beginTurnRecords),
    },
    buildCommand, composePrompt, shouldUseWorker, runRemoteTurn, codexRunner, startCliProcess,
    antigravity: { agyCreditsOn, AGY_CREDITS_MSG, startAgyAcp, AGY_PRINT },
  });

  const { PAGE, pageAssets, i18nScript } = assets;
  // The ledger and active turns stay with the host. Each new report uses this
  // generation's validated rates, even for usage recorded before the update.
  const usageReport = timed('usage.report', reports.usageReport);
  const accountUsage = timed('usage.account', reports.accountUsage);
  const clusterRoutes = require('./cluster-routes').createClusterRoutes({
    cluster, versions, remoteTaskJobs, WEB_DIR, isLoopback, workRemoteOk, json, readBody,
    ownerRoutes: job => live.ownerOf(job)?.clusterRoutes,
    handleLine: live.handleLine, broadcast, approvalAsk, approvalSummary, askTool, userPrompts,
  });

  const versionRoutes = require('./version-routes').createVersionRoutes({
    WEB_DIR, PORT, STUDIO_PAGE, versions, fileJournal, nasBackups, cluster,
    workRemoteOk, isLoopback, fileView, authed, isHttps, json, readBody, holdWork,
    membersOf, rootOf, jobs, nextJobId, enqueue,
  });

  const historyRoutes = require('./history-routes').createHistoryRoutes({
    json, readBody, pageBuild: live.pageBuild, NAME, norm, workRemoteOk, isLoopback, fileView,
    conversations: { sessions, rootOf, membersOf, findConversation, conversationList, summarize },
    log: { cache, refresh, isDeleted, getUsageLog, usageReport, turnQuery, ctxView },
    children: { claudeSubFiles, claudeModelName, codexChildren, readWorkPage },
    steps: turnSteps, jobs, jobRoot, versions, fileJournal, turnFilesFor, snapshotStore, snapshotsOn, git,
  });
  const geminiWeb = require('./gemini-web').createGeminiWeb({
    state: geminiState, json, readBody, isLoopback, isHttps, chromeLogin: access.chromeLogin, browserPane,
    remoteAllowed: () => !!sessions.settings.sidePane?.remoteBrowser,
    findConversation, cache, refresh, broadcast, LOG,
    extensionZip: require('./chrome-extension-zip').extensionZip,
    workspace: {
      blocked: [APP_ROOT, path.dirname(LOG), ...blockedDirs],
      attachToConversation, lastChoiceFor, agentLimitsOf, nextJobId, enqueue, queues,
      finishJob: live.finishJob, hasAgentAvailable, availability, turnQuery, turnsOf: messaging.turnsOf,
    },
  });
  const agentRoutes = createAgentRoutes({
    command, geminiWeb, blockedDirs,
    ownerRoutes: job => live.ownerOf(job)?.agentRoutes,
    json, readBody, safeEq, isLoopback, validAttachment, broadcast, versions, workBranch, turnQuery,
    jobs, queues, nextJobId, enqueue, finishJob: live.finishJob, refresh, findConversation, conversationList,
    approvals, messaging, userPrompts,
    models: { AGENTS, NAME, EFFORT_RE, availability, modelsSummary, hasAgentAvailable, refreshCodexModels },
    tools: { termToolOn, terminals, agentSettings, browserToolOn, browserPane },
  });

  const jobRoutes = createJobRoutes({
    command, isLoopback,
    json, readBody, broadcast, uploads, jobs, queues, nextJobId, enqueue, preemptJob, finishJob: live.finishJob,
    conversations: { sessions, skey, cache, refresh, rootOf, membersOf, findConversation, sendBatch, sharedConversationOf },
    messaging,
    models: { AGENTS, asAgent, asMode, EFFORT_RE, refreshCodexModels, supportsEffort, defaultsOf },
    folders: { defaultCwd, norm, versions, shouldVersion, registry },
  });

  const collaborationRoutes = require('./collaboration-routes').createCollaborationRoutes({
    json, readBody, sessions, saveSessions, rootOf, refresh, findConversation, defaultCwd,
    AGENTS, asAgent, other, asMode, EFFORT_RE, setConvRole, setConvReview,
    schedules, teams: teamService, debates: debateService, sequences,
  });

  const projectRoutes = require('./project-routes').createProjectRoutes({
    json, readBody, APP_ROOT, registry, turnCtx, rootOf, conversationList, convProjectOf, scheduleHookMap,
    versions, shouldVersion, takeSnapshot, restoreSnapshot, git, isLoopback, fileView,
  });

  const conversationRoutes = require('./conversation-routes').createConversationRoutes({
    json, readBody, isLoopback, sessions, saveSessions, broadcast, rootOf, findConversation, skey, defaultCwd,
    AGENTS, asAgent, refreshCodexModels, applySetting, setInstructions, setConvFlags, setConvName,
    deleteConversation, openElsewhere, splitSends, linkConversations, mergeNote,
  });

  const handleRequest = createHandler({
    accounts: (req, res) => accounts.handle(req, res, { readBody, json, isLoopback, findConversation, usage: accountUsage }),
    access, isLoopback, busyReason, restartBlocker, scheduleExit, live,
    pageAssets, i18nScript, PAGE, fileView, terminals, browserPane,
    clusterRoutes, versionRoutes, historyRoutes, windowStatus, agentRoutes,
    jobRoutes, collaborationRoutes, projectRoutes, conversationRoutes,
  });

  if (!initial && typeof codexRunner?.run !== 'function') throw new Error('Missing Codex runner');
  return {
    startJob, finishJob: complete, handleLine, handleRequest, stepsFile, turnFilesFor, contextResetLimit,
    cancelPrompts: userPrompts.cancel,
    assets, agentRoutes, clusterRoutes, queue, settings, prompts, reports,
  };
}

module.exports = { buildServer };
