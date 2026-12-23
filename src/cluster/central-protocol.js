'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { bytes, safeHash, digest, freeSpace } = require('./workspace-files');
const { T } = require('../server/i18n');

// No general-purpose HTTP forwarding. Only the active turn and its existing
// capability may be used. The worker never receives the server-side job keys.
const agentPath = /^\/api\/agent\/(?:turns|context|conversations|reply|msg_wait|hook_inbox|status|read|note|settings|send|stop|delegate|delegate_status|job|command_workers)$/;
const privateRelay = Symbol('verified central worker');
function allowRelay(route, details) {
  if (route === '/api/approval/ask') return true;
  if (route === '/api/work-branch') return !!details.branch;
  if (route === '/api/studio-agent') return !!details.studio;
  if (route === '/api/agent/settings') return !!details.settings;
  if (route === '/api/agent/browser') return details.settings === true && details.chrome === true;
  if (route === '/api/agent/context') return !!details.context;
  return agentPath.test(route);
}

async function relay(task, job, b, agent, jobKey, res) {
  if (!job || job.status !== 'running' || task.stop || typeof b.route !== 'string' ||
      (b.route === '/api/agent/browser' && !['chrome_read', 'chrome_click', 'chrome_fill'].includes(b.body?.op)) ||
      !allowRelay(b.route, task.central)) throw Error('Unavailable worker tool');
  const url = new URL(b.route, 'http://localhost');
  const req = Readable.from([Buffer.from(JSON.stringify({ ...b.body, jobId: job.id }))]);
  req.method = 'POST';
  req.headers = { 'x-agent-chat': '1', 'x-agent-key': jobKey(job), 'x-work-key': job.branchKey, 'x-work-cap': job.studio?.cap };
  req[privateRelay] = true;
  const handler = agent().match(req, url);
  if (!handler) throw Error('Unknown tool');
  return handler(req, res, url);
}

// Split oversized worker events and results without raising the window's
// request limit. A packet is private to one claimed task and is verified before
// parsing. A duplicate POST never repeats a delivered final result.
function packet(central, task, b) {
  if (!safeHash(b.digest) || !Number.isSafeInteger(b.offset) || b.offset < 0 ||
      !['complete', 'stream', 'relay', 'approval'].includes(b.action)) throw Error('Invalid packet');
  const dir = path.join(central.workspaces.stage, task.taskId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'event-' + b.digest);
  const have = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
  if (!b.end) {
    const data = Buffer.from(String(b.data), 'base64');
    if (!data.length || data.length > bytes || have < b.offset) throw Error('Invalid chunk');
    if (have === b.offset) {
      freeSpace(dir, data.length);
      fs.appendFileSync(file, data, { mode: 0o600 });
    }
    return { next: fs.statSync(file).size };
  }
  if (b.offset !== have) throw Error('Incomplete packet');
  const data = fs.readFileSync(file);
  if (digest(data) !== b.digest) throw Error('Invalid packet digest');
  const body = JSON.parse(data.toString('utf8'));
  fs.unlinkSync(file);
  return { body: { ...body, taskId: b.taskId, workerId: b.workerId, claim: b.claim } };
}

function progress(central, job, task, seq) {
  task.lastStream = seq;
  task.progress = { files: job.files, steps: job.steps, ctxTokens: job.ctxTokens, claudeInit: job.claudeInit,
    text_out: job.text_out, modelSeen: job.modelSeen, remoteTerminal: job.remoteTerminal,
    tc: job.tc && { ...job.tc, byTool: [...job.tc.byTool] } };
  if (job.remoteTerminal || !task.checkpoint || Date.now() - task.checkpoint > 3000) {
    task.checkpoint = Date.now();
    task.saved = seq;
    try { central.save(task); }
    catch (e) { task.checkpoint = task.saved = 0; throw e; }
  }
}

function status(central) {
  const folders = new Set(central.policies.keys());
  for (const e of fs.readdirSync(central.area, { withFileTypes: true })) {
    if (e.isDirectory() && !e.name.startsWith('.')) folders.add(path.join(central.area, e.name));
  }
  const disk = fs.statfsSync(central.area);
  return { ...central.info(), availableBytes: disk.bavail * disk.bsize,
    queued: central.db.prepare("SELECT COUNT(*) n FROM central_jobs WHERE phase='queued'").get().n,
    projects: [...folders].sort().map(cwd => ({ cwd, ...central.policy(cwd) })) };
}

function reconcile(central, task, confirm) {
  if (!task?.central || task.status !== 'running' || confirm !== task.taskId ||
      central.cluster.onlineWorkers().some(w => w.workerId === task.assignedTo)) throw Error(T('오프라인 작업과 확인 번호를 확인하세요.'));
  central.cluster.failTask(task, T('작업자가 오프라인이어서 사용자가 이 작업을 종료했습니다. PC의 미전송 변경 사항은 보존됩니다.'));
  return { ok: true };
}

module.exports = { allowRelay, privateRelay, relay, packet, progress, status, reconcile };
