'use strict';
// UI regressions for concurrent forked conversations. Requires no server or model process.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const page = require('../page/read-page').readPage(path.join(__dirname, '..', '..', 'src', 'server', 'live-view.js'));
function section(from, to) {
  const start = page.indexOf(from);
  const finish = page.indexOf(to, start);
  assert.ok(start !== -1 && finish > start, from);
  return page.slice(start, finish);
}

const controls = {
  go: { disabled: false, classList: { toggle() {}, remove() {} } },
  text: { value: '', focus() {}, addEventListener(event, fn) { this[event] = fn; } },
  toasts: { children: [], appendChild(el) { this.children.push(el); } },
};
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

const state = { jobs: {}, agent: 'codex', attachments: [], sel: { root: 'fork', members: ['fork-session'] } };
const identityT = (s, ...v) => s && s.raw ? s.reduce((a, x, i) => a + (i ? String(v[i - 1]) : '') + x, '') : String(s).replace(/\{(\d+)\}/g, (m, i) => (i < v.length ? String(v[i]) : m)); // the pages' T (web/i18n.js) with no dictionary
const ui = vm.createContext({
  T: identityT, crypto: require('node:crypto').webcrypto, TextEncoder,
  state,
  $: selector => controls[selector.slice(1)],
  composerRouteReady: () => true, draftUploadTarget: () => state.sel.root, draftTargetKey: x => x,
  draftKey: () => state.sel?.root || '_new', draftAttachments: () => [], draftAttachmentsSave() {}, lsGet: () => '',
  multiList: () => ['codex', 'claude'],
  document: { querySelector: () => null, createElement: () => ({}) },
  setTimeout() {}, draftSave() {}, fitText() {}, histPush() {}, renderChips() {},
  alert(message) { throw Error(message); },
});
vm.runInContext(section('const requestNumber=', 'async function postSend('), ui);
vm.runInContext(section('function draftUploads()', 'function attachmentSize('), ui);
vm.runInContext(section('function jobInConversation(', "$('#stop').onclick="), ui);
const toast = page.slice(page.indexOf('function toast('));
vm.runInContext(toast.slice(0, toast.indexOf('\n', toast.indexOf('setTimeout('))), ui);

vm.runInContext(section('function openPendingFork()', '// ---- automatic review chain'), ui);
async function run() {
  function queue(id, agent, root, sessionId) {
    state.jobs[id] = { jobId: id, agent, root, sessionId, status: 'queued', reason: 'lane' };
  }
  const ids = () => Array.from(ui.queuedForView(), item => item.jobId);
  queue('old', 'codex', 'fork');
  queue('latest', 'codex', 'fork');
  queue('parent', 'codex', 'parent', 'fork-session');
  queue('claude', 'claude', 'fork');
  assert.deepEqual(ids(), ['latest']);
  state.agent = 'both';
  assert.deepEqual(ids(), ['latest', 'claude']);

  state.jobs.claude.reason = 'update';
  assert.deepEqual(ids(), ['latest']);
  state.jobs.claude.reason = 'lane';
  const reply = deferred();
  let preempts = 0;
  ui.fetch = async (_path, options) => {
    preempts++;
    assert.deepEqual(JSON.parse(options.body).jobIds, ['latest']);
    return { json: () => reply.promise };
  };
  state.uploads = [{ key: 'fork' }, { key: 'other' }];
  ui.updateGoBtn();
  assert.equal(controls.go.disabled, true);
  assert.equal(controls.go.textContent, '업로드 중');
  let blocked = false;
  controls.text.keydown({ key: 'Enter', ctrlKey: true, preventDefault() { blocked = true; } });
  assert.ok(blocked);
  assert.equal(preempts, 0);
  state.uploads.shift();
  ui.updateGoBtn();
  assert.equal(controls.go.disabled, false, 'uploads in another conversation leave this queue available');
  state.uploads.length = 0;
  const first = ui.preemptJobs(['latest', 'latest']);
  await ui.preemptJobs(['latest']);
  assert.equal(preempts, 1);
  assert.deepEqual(ids(), ['claude']);
  reply.resolve({ error: '대기 중' });
  await first;
  assert.deepEqual(ids(), ['latest', 'claude']);
  ui.toast('대기 중', 'err');
  assert.equal(controls.toasts.children.length, 1);

  controls.text.value = '원래 요청';
  let prevented = false;
  controls.text.keydown({ key: 'Enter', repeat: true, preventDefault() { prevented = true; } });
  assert.ok(prevented);
  const response = deferred();
  const requests = [], posted = deferred();
  const messages = () => [{ agent: 'claude', text: 'one' }, { agent: 'codex', text: 'one' }];
  const one = messages(), retry = messages(), after = messages();
  const firstSend = await ui.identifySend(one, false);
  const nextSend = await ui.identifySend(retry, false);
  assert.equal(firstSend.group, nextSend.group);
  assert.equal(one[0].requestId, retry[0].requestId);
  assert.notEqual(one[0].requestId, one[1].requestId);
  nextSend.finish();
  const newSend = await ui.identifySend(after, false);
  assert.notEqual(one[0].requestId, after[0].requestId);
  newSend.finish();
  ui.agentBody = (agent, text) => ({ agent, text, root: state.sel.root });
  ui.postSend = async body => {
    requests.push(body);
    posted.resolve();
    return requests.length === 1 ? response.promise : { status: 'running' };
  };
  const sending = ui.send(false);
  await ui.send(true);
  await posted.promise;
  assert.equal(requests.length, 1);
  state.sel = { root: 'other', members: [] };
  controls.text.value = '다른 대화 초안';
  response.resolve({ status: 'running' });
  await sending;
  assert.deepEqual(requests.map(x => [x.agent, x.root]), [['codex', 'fork'], ['claude', 'fork']]);
  assert.equal(controls.text.value, '다른 대화 초안');
  assert.equal(controls.go.disabled, false);
  state.sel = { root: 'origin', members: [] };
  state.convs = [];
  const forkResponse = deferred(), submitted = deferred();
  const opened = [];
  ui.askText = async () => '포크';
  ui.lsGet = () => '';
  controls.mode = {value: 'safe'};
  ui.selectConv = c => { state.sel = c; opened.push(c.root); };
  ui.loadConvs = () => {};
  ui.fetch = async () => { submitted.resolve(); return { json: () => forkResponse.promise }; };
  const origin = { root: 'origin', cwd: 'folder', agents: ['codex'] };
  const creating = ui.forkConv(origin);
  await submitted.promise;
  ui.forkSessionSeen({ jobId: 'other-job', forkFrom: 'origin' }, 'other-session');
  ui.forkSessionSeen({ jobId: 'my-job', forkFrom: 'origin' }, 'my-session');
  forkResponse.resolve({ jobId: 'my-job' });
  await creating;
  assert.equal(state.pendingFork.sessionId, 'my-session');
  assert.deepEqual(opened, []);
  state.convs = [{root: 'other-session'}, {root: 'my-session'}];
  ui.openPendingFork();
  assert.deepEqual(opened, ['my-session']);
  const later = ui.forkConv(origin);
  await later;
  state.sel = { root: 'different', members: [] };
  ui.forkSessionSeen({ jobId: 'my-job' }, 'my-session');
  ui.openPendingFork();
  assert.deepEqual(opened, ['my-session']);
  // A new chat cannot interrupt a different conversation at the model limit.
  state.jobs = {};
  state.sel = null;
  state.fresh = true;
  state.freshJobs = new Set();
  state.agent = 'codex';
  controls.text.value = 'new conversation';
  ui.draftUploadTarget = () => state.freshJobs;
  ui.liveFilter = () => {};
  ui.agentBody = (agent, text) => ({ agent, text, resume: false });
  ui.postSend = async body => {
    assert.equal(body.interrupt, undefined);
    return { agent: 'codex', jobId: 'new', status: 'queued', reason: 'limit' };
  };
  ui.fetch = () => assert.fail('a limit or update cannot preempt');
  await ui.send(true);
  assert.equal(controls.text.value, '');
  assert.equal(controls.go.textContent, '대기 중');
  assert.equal(controls.go.disabled, true);
  assert.match(controls.go.title, /자동으로 시작/);
  assert.deepEqual(ids(), []);
  for (const reason of ['limit', 'update', undefined]) {
    state.jobs.new.reason = reason;
    ui.updateGoBtn();
    assert.equal(controls.go.disabled, true);
    await ui.preemptJobs(['new']);
    await ui.send(false);
    assert.deepEqual(ids(), []);
  }
  controls.text.value = 'another request';
  ui.updateGoBtn();
  assert.equal(controls.go.disabled, false);
  assert.equal(controls.go.textContent, '보내기');
  const select=controls.parallel={ value: 'unlimited', addEventListener(event, fn) { this[event]=fn; } };
  vm.runInContext(section("$('#parallel').addEventListener", "$('#ctxReset').addEventListener"), ui);
  let error, refreshes=0;
  state.meta={settings:{parallel:4}};
  ui.loadMeta=async () => { refreshes++; };
  ui.alert=message => { error=message; };
  ui.fetch=async () => { throw Error('offline'); };
  await select.change({target:select});
  assert.equal(error, 'offline');
  assert.equal(refreshes, 1);
  assert.equal(select.disabled, false);
  assert.equal(select.value, '4');
  select.value='unlimited';
  ui.fetch=async (url, opts) => {
    assert.equal(url, '/api/setting');
    assert.deepEqual(JSON.parse(opts.body), {parallel:'unlimited', ifParallel:4});
    return {json:async () => ({ok:true, settings:{parallel:'unlimited'}})};
  };
  await select.change({target:select});
  assert.equal(select.value,'unlimited');
  assert.equal(state.meta.settings.parallel,'unlimited');
  console.log('ok: an offline choice reverts and a saved choice stays visible');
  console.log('ok: fresh conversations and CLI updates wait without offering interruption');
  console.log('ok: fork/model targeting, request deduplication, held Enter, draft preservation, early fork session and navigation isolation');
}
run().catch(err => { console.error(err); process.exitCode = 1; });
