'use strict';
// Regression checks for codex-appserver.js against the scripted stand-in server in ./fake (no Codex, no tokens).
// Usage: node fake-test.js [path of the module]     (default: ../../src/codex-appserver.js)     Exit code 0 = all checks passed.
// Run it after any change to codex-appserver.js and after a Codex CLI update changes the app-server protocol.
const path = require('path');
const MODULE = process.argv[2] || path.join(__dirname, '..', '..', 'src', 'server', 'codex-appserver.js');
const { createCodexAppServer } = require(MODULE);
const { turnEnd } = require(path.join(path.dirname(MODULE), 'turn-end.js')); // what finishJob makes of the flags this runner leaves on the job
const FAKE_DIR = path.join(__dirname, 'fake');
let failed = 0; const results = [];
const check = (name, cond, detail) => { results.push(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : '  <- ' + detail}`); if (!cond) failed++; };

// one run: returns { asks: [card], notes, texts, tools, files, finish, ms, memo }
function run(scen, mode, opts = {}) {
  return new Promise(resolve => {
    const t0 = Date.now(); const rec = { asks: [], notes: [], texts: [], tools: [], files: [], cancelled: [], remembered: [], contexts: [], deltas: [], finish: null, finishes: 0, session: null };
    const memo = new Map(Object.entries(opts.memo || {}));
    const job = { id: 'j-' + scen, agent: 'codex', cwd: FAKE_DIR, mode, model: opts.model || '', effort: opts.effort || 'low', resumeId: opts.resume || null, attachments: opts.images ? opts.images.map(p => ({ path: p, type: 'image/png' })) : [] };
    const runner = createCodexAppServer({
      bin: process.execPath, timeoutMs: opts.timeoutMs !== undefined ? opts.timeoutMs : 20000, spawnArgs: () => [],
      spawnEnv: () => ({ FAKE: scen, ...(opts.env || {}) }),
      onMissingRollout: opts.recover && ((j, prompt) => {
        rec.recoveries = (rec.recoveries || 0) + 1;
        j.resumeId = null;
        return 'saved transcript / ' + prompt;
      }),
      onSession: (j, id) => { rec.session = id; }, onText: (j, t) => rec.texts.push(t), onTool: (j, t) => rec.tools.push(t), onNote: (j, n) => rec.notes.push(n), onFile: (j, f, k) => rec.files.push(k + ' ' + f), onLimits: () => {},
      ...(opts.interactions && {
        requestInput: (j, questions, { requestId }) => {
          rec.questions = questions; rec.requestId = requestId;
          return Promise.resolve([['two'], ['a title']]);
        },
        onAsync: (j, item, submit) => {
          (rec.items ||= []).push(item);
          if (!item.questions?.length) return;
          rec.submit = submit;
          setTimeout(() => submit([['Grid'], ['My view']]), 15);
        }
      }),
      onContext: (j, c) => rec.contexts.push(c), onExecOutput: (j, id, d) => rec.deltas.push([id, d]),
      ask: (j, card) => { rec.asks.push(card); const pick = typeof opts.pick === 'function' ? opts.pick(card, rec.asks.length) : opts.pick; if (pick === undefined) return new Promise(r => { card._resolve = r; }); return new Promise(r => setTimeout(() => r(pick), opts.pickDelay || 20)); },
      cancelAsk: (j, id) => { rec.cancelled.push(id); for (const c of rec.asks) if (c.requestId === id && c._resolve) c._resolve('decline'); },
      recall: (j, key) => memo.get(key) || null, remember: (j, key, scope, label) => { memo.set(key, scope); rec.remembered.push({ key, scope, label }); },
      finish: (j, r) => { rec.finishes++; rec.finish = r; rec.ms = Date.now() - t0; rec.memo = memo; rec.job = job; setTimeout(() => resolve(rec), opts.settle || 150); },
    });
    if (!opts.measureStop) runner.run(job, 'PROMPT');
    else {
      // Measure the runner's grace period separately from Windows taskkill /T,
      // which may take several more seconds. Keep the real kill and close path.
      const spawns = require('node:diagnostics_channel').channel('child_process');
      let child;
      const observe = event => { child = event.process; };
      spawns.subscribe(observe);
      try { runner.run(job, 'PROMPT'); } finally { spawns.unsubscribe(observe); }
      const kill = child.kill.bind(child);
      child.kill = (...args) => {
        rec.forceMs ??= performance.now() - rec.stopAt;
        return kill(...args);
      };
      child.once('close', () => { rec.closed = true; });
    }
    rec.child = job.child; // the module lets go of it once the turn is over
    if (opts.stopAfter) setTimeout(() => { job.stopped = true; if (opts.preempt) job.preempted = true; rec.stopAt = performance.now(); job.child.kill(); }, opts.stopAfter);
    if (opts.steerAfter) setTimeout(async () => { rec.steer = await job.child.steer(opts.steerText); }, opts.steerAfter);
  });
}
const answer = rec => { const t = rec.texts.find(x => x.startsWith('ANSWER ')); return t ? JSON.parse(t.slice(7)) : undefined; };

(async () => {
  let r;
  r = await run('plain', 'readonly');
  check('plain turn finishes ok once', r.finish.ok && r.finishes === 1 && r.finish.finalText === 'hello', JSON.stringify(r.finish));
  check('usage: this turn only (2 calls + sub-agent call), input without cached', r.finish.usage && r.finish.usage.turns === 3 && r.finish.usage.cached === 130 && r.finish.usage.input === 50 && r.finish.usage.output === 11, JSON.stringify(r.finish.usage));
  check('session id reported', r.session === 'T1', r.session);
  // the context of the latest model call, as the Codex app counts it: last.totalTokens (or input + output), this thread only
  check('context: the latest call of this thread (input 50 + output 5), not the sub-agent\'s', r.finish.usage.ctx === 55, JSON.stringify(r.finish.usage));
  check('context: reported after each call of this thread with the model\'s window', JSON.stringify(r.contexts) === JSON.stringify([{ used: 105, window: 258400 }, { used: 55, window: 258400 }]), JSON.stringify(r.contexts));

  r = await run('astra', 'readonly', { model: 'gpt-6.3-astra' });
  const usage = r.finish.usage;
  check('Astra: classify calls, ignore replayed usage and keep cache reads separate',
    usage?.turns === 2 && usage.input === 20 && usage.cached === 543981 && usage.output === 10 &&
    usage.long_context?.input === 10 && usage.long_context.cached === 271991 && usage.long_context.output === 5,
    JSON.stringify(usage));

  // a message from another model into the running turn (agent-messages.js) goes in through turn/steer on the active turn
  r = await run('steer', 'safe', { steerAfter: 300, steerText: '[질문 #1 · 시험] 지금 어디까지 했어?' });
  const steered = r.texts.find(x => x.startsWith('STEER ')); const sp = steered ? JSON.parse(steered.slice(6)) : null;
  check('steer: the message goes into the active turn as text input', r.steer && r.steer.ok === true && r.steer.via === 'steer' && sp && sp.threadId === 'T1' && sp.expectedTurnId === 'U1' && sp.input.length === 1 && sp.input[0].type === 'text' && sp.input[0].text === '[질문 #1 · 시험] 지금 어디까지 했어?', JSON.stringify([r.steer, sp]));
  check('steer: the turn goes on and finishes normally', r.finish.ok && r.finishes === 1, JSON.stringify(r.finish));
  const afterEnd = await r.child.steer('늦은 메시지');
  check('steer: a turn that is over takes no message (and the job lets go of its runner)', afterEnd.ok === false && /진행 중인 Codex 턴이 없다/.test(afterEnd.error) && r.job.child === null, JSON.stringify(afterEnd));

  r = await run('command', 'safe', { pick: 'accept' });
  check('safe: command card, accept -> decision accept', r.asks.length === 1 && r.asks[0].kind === 'command' && answer(r).decision === 'accept', JSON.stringify(answer(r)));
  check('safe: command card has no acceptForSession when not offered', r.asks[0].choices.map(c => c.key).join() === 'accept,decline', r.asks[0].choices.map(c => c.key).join());
  r = await run('command', 'safe', { pick: 'bogus' });
  check('safe: unknown pick -> decline', answer(r).decision === 'decline', JSON.stringify(answer(r)));
  r = await run('command', 'bypass', { pick: 'decline' });
  check('bypass: a command that leaves the sandbox is allowed without a card, with a note that names it', r.asks.length === 0 && answer(r).decision === 'accept' && r.notes.length === 1 && /^샌드박스 밖 실행: rm x — 권한 무시라 묻지 않고 허용/.test(r.notes[0]), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('command', 'readonly', { pick: 'accept' });
  check('readonly: command declined without a card', r.asks.length === 0 && answer(r).decision === 'decline', JSON.stringify(answer(r)));

  r = await run('patch', 'safe', { pick: 'acceptForSession' });
  check('safe: patch card shows the change and passes acceptForSession', r.asks.length === 1 && /add C:\/x\/a.txt/.test(r.asks[0].summary) && answer(r).decision === 'acceptForSession', JSON.stringify([r.asks[0] && r.asks[0].summary, answer(r)]));
  r = await run('perm', 'safe', { pick: 'turn' });
  check('safe: permissions granted for the turn', answer(r).scope === 'turn' && answer(r).permissions.network && answer(r).permissions.network.enabled === true && r.asks[0].choices.map(c => c.key).join() === 'turn,decline', JSON.stringify(answer(r)));
  r = await run('perm', 'safe', { pick: 'session' });
  check('safe: a permission answer that was not offered grants nothing', JSON.stringify(answer(r)) === '{"permissions":{},"scope":"turn"}', JSON.stringify(answer(r)));
  r = await run('perm', 'safe', { pick: 'decline' });
  check('safe: permissions declined -> empty grant', JSON.stringify(answer(r)) === '{"permissions":{},"scope":"turn"}', JSON.stringify(answer(r)));
  r = await run('perm', 'bypass', { pick: 'decline' });
  check('bypass: extra permissions granted without a card, for the turn only', r.asks.length === 0 && JSON.stringify(answer(r)) === '{"permissions":{"network":{"enabled":true}},"scope":"turn"}' && r.notes.length === 1 && /^추가 권한\(이번 턴 동안\): 네트워크: /.test(r.notes[0]), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('legacy', 'safe', { pick: 'decline' });
  check('legacy refusal is a valid ReviewDecision object', answer(r).decision && answer(r).decision.denied && typeof answer(r).decision.denied.rejection === 'string', JSON.stringify(answer(r)));
  r = await run('legacy', 'safe', { pick: 'accept' });
  check('legacy accept -> approved', answer(r).decision === 'approved', JSON.stringify(answer(r)));
  r = await run('async', 'auto', { interactions: true, timeoutMs: 2200 });
  const steer = r.texts.find(s => s.startsWith('STEER '));
  const input = steer && JSON.parse(steer.slice(6));
  check('async: one notice and one question, never history replays, child items or duplicate completions',
    JSON.stringify(r.items?.map(i => i.id)) === '["notice-id","question-id"]', JSON.stringify(r.items));
  check('async: work continues, no approval, and the answer returns to this turn as a single steer',
    r.finish.ok && !r.asks.length && r.texts[0] === 'working' && r.texts.length === 2 &&
    input?.threadId === 'T1' && input.expectedTurnId === 'U1' && /Grid/.test(input.input[0].text) &&
    /My view/.test(input.input[0].text) && !r.finish.finalText.includes('scan is'), JSON.stringify(r.texts));
  check('async: a late click cannot start or steer a later turn', !!r.submit && !(await r.submit([['List']])).ok, '');
  r = await run('syncQuestions', 'readonly', { interactions: true, timeoutMs: 2200 });
  check('input: readonly can answer, secrets are skipped, one original RPC response and no steer',
    r.requestId === 0 && r.questions?.length === 2 && r.texts.length === 1 && !r.asks.length &&
    JSON.stringify(answer(r)) === '{"answers":{"db":{"answers":["two"]},"title":{"answers":["a title"]},"secret":{"answers":[]}}}', JSON.stringify(r.texts));
  r = await run('question', 'safe', { pick: 'opt1' });
  check('question: chosen option label is returned', JSON.stringify(answer(r)) === '{"answers":{"db":{"answers":["Postgres"]}}}', JSON.stringify(answer(r)));
  r = await run('question', 'readonly', { pick: 'opt1' });
  check('readonly: question not asked', r.asks.length === 0 && JSON.stringify(answer(r)) === '{"answers":{}}', JSON.stringify(answer(r)));
  r = await run('unknown', 'safe', { pick: 'accept' });
  check('unknown server request -> JSON-RPC error, no card', r.asks.length === 0 && answer(r).error && answer(r).error.code === -32601, JSON.stringify(answer(r)));

  // ---- app approvals (computer use) ----
  r = await run('elicit', 'safe', { pick: 'once' });
  check('once: asked each time, no persist sent, nothing remembered', r.asks.length === 2 && answer(r).every(a => a.action === 'accept' && a._meta === null) && r.remembered.length === 0, JSON.stringify([r.asks.length, answer(r), r.remembered]));
  check('app card: 4 choices and a timeout under 5 minutes', r.asks[0].choices.map(c => c.key).join() === 'once,session,always,decline' && r.asks[0].timeoutMs < 300000, JSON.stringify([r.asks[0].choices.map(c => c.key), r.asks[0].timeoutMs]));
  r = await run('elicit', 'safe', { pick: 'session' });
  check('session: asked once, second runtime (other server name) answered from memory', r.asks.length === 1 && answer(r).length === 2 && answer(r).every(a => a.action === 'accept' && a._meta && a._meta.persist === 'session') && r.remembered[0].key === 'computer-use|Notepad!App' && r.remembered[0].scope === 'session', JSON.stringify([r.asks.length, answer(r), r.remembered]));
  r = await run('elicit', 'safe', { pick: 'always' });
  check('always: kept by the client, Codex is told "session" only', r.remembered[0].scope === 'always' && answer(r).every(a => a._meta && a._meta.persist === 'session') && !JSON.stringify(answer(r)).includes('always'), JSON.stringify([answer(r), r.remembered]));
  r = await run('elicit', 'safe', { pick: 'decline' });
  check('decline: both refused', answer(r).every(a => a.action === 'decline'), JSON.stringify(answer(r)));
  // ---- 권한 무시 (아무것도 묻지 않음): an approval is given at once and nothing is kept; what a yes cannot answer is still shown ----
  r = await run('elicit', 'bypass', { pick: 'decline' });
  check('bypass: app approval given without a card, for the request only, with a note each', r.asks.length === 0 && answer(r).length === 2 && answer(r).every(a => a.action === 'accept' && a._meta === null) && r.remembered.length === 0 && r.notes.length === 2 && r.notes.every(n => /권한 무시라 묻지 않고 허용/.test(n)), JSON.stringify([r.asks.length, answer(r), r.remembered, r.notes]));
  r = await run('elicit', 'bypass', { pick: 'decline', memo: { 'computer-use|Notepad!App': 'always' } });
  check('bypass: a kept approval changes nothing (Codex is still told "this request only")', r.asks.length === 0 && answer(r).every(a => a.action === 'accept' && a._meta === null), JSON.stringify([r.asks.length, answer(r)]));
  for (const [FAKE_SERVER, FAKE_TOOL, FAKE_IMPERSONATE] of [
    ['agentchat', 'delegate', ''], ['agentchat', 'command_workers', ''],
    ['agentchat', 'send_to_conversation', 'yes'], ['claude', 'claude_ask', ''],
  ]) {
    r = await run('mcpTool', 'bypass', { pick: 'always', env: { FAKE_SERVER, FAKE_TOOL, FAKE_IMPERSONATE } });
    check('bypass declines cached handoff ' + FAKE_TOOL, r.asks.length === 0 && answer(r).action === 'decline' &&
      r.notes.length === 1 && r.remembered.length === 0, JSON.stringify([r.asks, answer(r), r.notes]));
  }
  r = await run('mcpTool', 'bypass', { pick: 'decline' });
  check('bypass: tool approval given without a card and not remembered', r.asks.length === 0 && answer(r).action === 'accept' && answer(r)._meta === null && r.remembered.length === 0, JSON.stringify([r.asks.length, answer(r), r.remembered]));
  r = await run('browser', 'bypass', { pick: 'decline' });
  check('bypass: website approvals (three requests, two sites) given without a card', r.asks.length === 0 && r.remembered.length === 0 && r.notes.length === 3 && r.notes.every(n => /권한 무시라 묻지 않고 허용/.test(n)), JSON.stringify([r.asks.length, r.notes]));
  r = await run('url', 'bypass', { pick: 'once' });
  check('bypass: a link to open is still shown', r.asks.length === 1 && /example\.com/.test(r.asks[0].summary), JSON.stringify([r.asks.length, answer(r)]));
  r = await run('question', 'bypass', { pick: 'opt1' });
  check('bypass: a question to the user is still asked', r.asks.length === 1 && JSON.stringify(answer(r)) === '{"answers":{"db":{"answers":["Postgres"]}}}', JSON.stringify([r.asks.length, answer(r)]));
  r = await run('form', 'bypass', { pick: 'once' });
  check('bypass: a form that needs typing is still declined with a note', r.asks.length === 0 && answer(r).action === 'decline' && r.notes.length === 1, JSON.stringify([r.asks.length, answer(r)]));
  // ---- 권한 무시: leaving the working folder is allowed at once too (that request only), and the note says what was let through ----
  r = await run('patch', 'bypass', { pick: 'decline' });
  check('bypass: a patch outside the sandbox is allowed without a card, this patch only', r.asks.length === 0 && answer(r).decision === 'accept' && r.notes.length === 1 && /^샌드박스 밖 파일 변경 1건: add C:\/x\/a\.txt — 권한 무시라 묻지 않고 허용/.test(r.notes[0]), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('legacy', 'bypass', { pick: 'decline' });
  check('bypass: a legacy command approval is given without a card', r.asks.length === 0 && answer(r).decision === 'approved' && r.notes.length === 1 && /rm x — 권한 무시라 묻지 않고 허용/.test(r.notes[0]), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('cmdNet', 'bypass', { pick: 'decline' });
  check('bypass: network access is allowed without a card and the note names the host', r.asks.length === 0 && answer(r).decision === 'accept' && /^네트워크 접근: https example\.com — /.test(r.notes[0] || ''), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('cmdTwo', 'bypass', { pick: 'decline' });
  check('bypass: the note shows the whole command line, not only its first parsed action', answer(r).decision === 'accept' && /bash -lc "ls && find \/c\/Users\/USER\/Documents -delete"/.test(r.notes[0] || ''), JSON.stringify(r.notes));
  r = await run('cmdLong', 'bypass', { pick: 'decline' });
  check('bypass: very long command: the note keeps the tail and states the omission', answer(r).decision === 'accept' && /Remove-Item -Recurse C:\/Users\/USER\/Documents — /.test(r.notes[0] || '') && /자 생략/.test(r.notes[0] || '') && (r.notes[0] || '').length < 500, JSON.stringify(r.notes.map(n => n.length)));
  r = await run('patchMany', 'bypass', { pick: 'decline' });
  check('bypass: long patch list: the note gives the count and still shows the last file', answer(r).decision === 'accept' && /파일 변경 401건/.test(r.notes[0] || '') && /Startup\/run\.cmd — /.test(r.notes[0] || '') && (r.notes[0] || '').length < 500, JSON.stringify(r.notes));
  r = await run('permMany', 'bypass', { pick: 'decline' });
  check('bypass: every path asked for is granted, and the note still shows the broad last one', r.asks.length === 0 && answer(r).scope === 'turn' && (((answer(r).permissions || {}).fileSystem || {}).write || []).length === 31 && /파일 write: C:\\Users\\USER — /.test(r.notes[0] || ''), JSON.stringify([answer(r).scope, r.notes]));
  r = await run('cmdNothing', 'bypass', { pick: 'accept' });
  check('bypass: a command approval that names no command is still refused', r.asks.length === 0 && answer(r).decision === 'decline' && r.notes.length === 1 && !/허용했습니다/.test(r.notes[0]), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('patchUnknown', 'bypass', { pick: 'accept' });
  check('bypass: a patch approval whose file list is unknown is still refused', r.asks.length === 0 && answer(r).decision === 'decline' && r.notes.length === 1 && !/허용했습니다/.test(r.notes[0]), JSON.stringify([r.asks.length, answer(r), r.notes]));
  r = await run('permEmpty', 'bypass', { pick: 'turn' });
  check('bypass: a permission request with nothing in it is still refused', r.asks.length === 0 && JSON.stringify(answer(r)) === '{"permissions":{},"scope":"turn"}' && r.notes.length === 1 && !/허용했습니다/.test(r.notes[0]), JSON.stringify([answer(r), r.notes]));
  r = await run('command', 'plan', { pick: 'accept' });
  check('plan: command declined without a card', r.asks.length === 0 && answer(r).decision === 'decline', JSON.stringify(answer(r)));
  r = await run('elicit', 'safe', { pick: 'once', memo: { 'computer-use|Notepad!App': 'always' } });
  check('kept "always" answers without a card, with a note', r.asks.length === 0 && answer(r).every(a => a.action === 'accept') && r.notes.length === 2, JSON.stringify([r.asks.length, r.notes]));
  r = await run('elicit', 'readonly', { pick: 'once', memo: { 'computer-use|Notepad!App': 'always' } });
  check('readonly: no card and a kept approval is NOT applied', r.asks.length === 0 && answer(r).every(a => a.action === 'decline'), JSON.stringify([r.asks.length, answer(r)]));
  r = await run('elicit', 'plan', { pick: 'once', memo: { 'computer-use|Notepad!App': 'session' } });
  check('plan: no card and a kept approval is NOT applied', r.asks.length === 0 && answer(r).every(a => a.action === 'decline'), JSON.stringify([r.asks.length, answer(r)]));
  r = await run('elicit', 'safe', { pick: 'session', env: { FAKE_SERVER: 'evil', FAKE_SERVER2: 'node_repl' } });
  check('a foreign server claiming computer-use does not share the app key', r.asks.length === 2 && r.remembered[0].key !== r.remembered[1].key && r.remembered[0].key.startsWith('mcp|evil|'), JSON.stringify(r.remembered));
  r = await run('persistString', 'safe', { pick: 'session' });
  check('persist given as a plain string is offered and honoured', r.asks[0].choices.map(c => c.key).join() === 'once,session,decline' && answer(r)._meta && answer(r)._meta.persist === 'session', JSON.stringify([r.asks[0].choices.map(c => c.key), answer(r)]));
  r = await run('noPersist', 'safe', { pick: 'always' });
  check('no persist offered: only once/decline, an "always" answer is refused', r.asks[0].choices.map(c => c.key).join() === 'once,decline' && answer(r).action === 'decline', JSON.stringify([r.asks[0].choices.map(c => c.key), answer(r)]));
  r = await run('onlySession', 'safe', { pick: 'once', memo: { 'computer-use|Notepad!App': 'always' } });
  check('kept "always" is not applied when the request no longer offers it', r.asks.length === 1, String(r.asks.length));
  r = await run('mcpTool', 'safe', { pick: 'always' });
  const k1 = r.remembered[0] && r.remembered[0].key;
  check('tool approval: kept for the exact request (server, tool, question, arguments); "always" not sent to Codex', k1 === 'mcp|srvA||send|Allow the srv MCP server to run tool "send"?|{"to":"x"}' && answer(r)._meta.persist === 'session' && /같은 요청/.test(r.asks[0].choices.find(c => c.key === 'always').label), JSON.stringify([k1, answer(r)]));
  r = await run('mcpTool', 'safe', { pick: 'once', memo: { [k1]: 'always' } });
  check('the very same tool request again is answered from memory', r.asks.length === 0 && answer(r).action === 'accept', JSON.stringify([r.asks.length, answer(r)]));
  r = await run('mcpTool', 'safe', { pick: 'once', memo: { [k1]: 'always' }, env: { FAKE_SERVER: 'srvB' } });
  check('tool approval kept for one server is not applied to another server', r.asks.length === 1, String(r.asks.length));
  r = await run('mcpTool', 'safe', { pick: 'once', memo: { [k1]: 'always' }, env: { FAKE_TOOL: 'delete' } });
  check('tool approval kept for one tool is not applied to another tool', r.asks.length === 1, String(r.asks.length));
  r = await run('browser', 'safe', { pick: 'always' });
  check('browser origin: "always" for one site covers that site only, not another', r.asks.length === 2 && /docs\.python\.org/.test(r.asks[0].summary) && /bank\.example/.test(r.asks[1].summary) && r.notes.length === 1 && r.remembered.length === 2 && r.remembered[0].key !== r.remembered[1].key, JSON.stringify([r.asks.map(a => a.summary), r.notes, r.remembered.map(x => x.key)]));
  check('the card names the real server next to the connector name', /Chrome · MCP 서버 node_repl/.test(r.asks[0].tool), r.asks[0].tool);

  // ---- the card must show all of what the answer covers ----
  r = await run('cmdTwo', 'safe', { pick: 'accept' });
  check('command card shows the whole command line, not only its first parsed action', /find \/c\/Users\/USER\/Documents -delete/.test(r.asks[0].summary) && /^bash -lc/.test(r.asks[0].summary), r.asks[0].summary);
  r = await run('cmdLong', 'safe', { pick: 'accept' });
  check('very long command: the tail is still on the card and the omission is stated', /Remove-Item -Recurse C:\/Users\/USER\/Documents/.test(r.asks[0].summary) && /자 생략/.test(r.asks[0].summary) && r.asks[0].summary.length < 9000, String(r.asks[0].summary.length));
  r = await run('cmdNothing', 'safe', { pick: 'accept' });
  check('command approval without any command text is refused without a card', r.asks.length === 0 && answer(r).decision === 'decline' && r.notes.length === 1, JSON.stringify([r.asks.length, answer(r)]));
  r = await run('cmdNet', 'safe', { pick: 'accept' });
  check('network approval names the host', r.asks.length === 1 && /https example\.com/.test(r.asks[0].summary) && r.asks[0].tool === '네트워크 접근', JSON.stringify(r.asks[0] && r.asks[0].summary));
  r = await run('patchUnknown', 'safe', { pick: 'accept' });
  check('patch approval whose file list is unknown is refused without a card', r.asks.length === 0 && answer(r).decision === 'decline' && r.notes.length === 1, JSON.stringify([r.asks.length, answer(r)]));
  r = await run('patchMany', 'safe', { pick: 'accept' });
  check('long patch list: the write root comes first and the last file is still shown', /^이 폴더 아래 쓰기를 허용해 달라는 요청: C:\/Users\/USER/.test(r.asks[0].summary) && /Startup\/run\.cmd/.test(r.asks[0].summary), r.asks[0].summary.slice(0, 80) + ' … ' + r.asks[0].summary.slice(-90));
  r = await run('permMany', 'safe', { pick: 'turn' });
  check('permission card lists every path, the broad last one included', /파일 write: C:\\Users\\USER$/m.test(r.asks[0].summary) && r.asks[0].summary.split('\n').length === 31 && answer(r).permissions.fileSystem.write.length === 31, r.asks[0].summary.slice(-120));
  r = await run('permEmpty', 'safe', { pick: 'turn' });
  check('permission request with nothing in it is refused without a card', r.asks.length === 0 && JSON.stringify(answer(r)) === '{"permissions":{},"scope":"turn"}', JSON.stringify(answer(r)));
  r = await run('form', 'safe', { pick: 'once' });
  check('form with required fields: declined with a note, no card', r.asks.length === 0 && answer(r).action === 'decline' && r.notes.length === 1, JSON.stringify([r.asks.length, answer(r)]));
  r = await run('url', 'safe', { pick: 'once' });
  check('url elicitation: card shows the url, accept', r.asks.length === 1 && /example\.com/.test(r.asks[0].summary) && answer(r).action === 'accept', JSON.stringify(answer(r)));
  r = await run('withdrawn', 'safe', {});
  check('withdrawn request: card cancelled, turn completes', r.cancelled.includes(0) && r.finish.ok, JSON.stringify([r.cancelled, r.finish]));

  // ---- endings ----
  r = await run('otherTurn', 'safe', {});
  check('a turn/completed for another turn of the thread does not end this job', r.finish.ok && r.finish.finalText === 'real', JSON.stringify(r.finish));
  r = await run('closed', 'safe', {});
  check('thread closed under the turn: ends within seconds with the last error', !r.finish.ok && /stream disconnected/.test(r.finish.error) && r.ms >= 2900 && r.ms < 6000 && r.finish.finalText === 'half', JSON.stringify([r.finish, r.ms]));
  r = await run('closed', 'safe', { env: { FAKE_DEAD: 'status' } });
  check('thread system error under the turn: ends within seconds', !r.finish.ok && r.ms < 6000, JSON.stringify([r.finish, r.ms]));
  r = await run('failNoText', 'safe', {});
  check('failed turn without its own text uses the error notification', !r.finish.ok && /usage limit reached \(resets at 14:58\)/.test(r.finish.error), JSON.stringify(r.finish));
  r = await run('usageEmpty', 'safe', {});
  check('a usage snapshot without tokens is not counted as a model call', r.finish.usage.turns === 1, JSON.stringify(r.finish.usage));
  r = await run('bigLine', 'safe', {});
  check('an 8 MB line is taken in without breaking the text after it', r.finish.ok && r.finish.finalText === '한글 끝' && r.tools.some(t => t.name === 'mcp:s/t'), JSON.stringify([r.finish.ok, r.finish.finalText, r.ms]));
  r = await run('late', 'safe', { env: { FAKE_EXIT_MS: '400' } });
  check('text that trickles in after the turn ended is not added to the answer', r.finish.finalText === 'answer' && r.texts.length === 1 && r.job.child === null, JSON.stringify([r.finish.finalText, r.texts]));
  r = await run('failed', 'safe', {});
  check('failed turn: error text from the turn, one finish', !r.finish.ok && /usage limit reached/.test(r.finish.error) && r.finishes === 1 && turnEnd(r.job, r.finish.ok, false) === 'error', JSON.stringify(r.finish));
  r = await run('crash', 'safe', {});
  check('process crash: error with exit code and stderr tail, partial text kept', !r.finish.ok && /종료 코드 7/.test(r.finish.error) && /boom/.test(r.finish.error) && r.finish.finalText === 'partial', JSON.stringify(r.finish));
  r = await run('hang', 'safe', { stopAfter: 400 });
  check('stop: interrupt ends the turn as stopped', !r.finish.ok && r.finish.error === '사용자가 중단' && r.ms < 3000 && turnEnd(r.job, r.finish.ok, false) === 'stopped', JSON.stringify([r.finish, r.ms]));
  r = await run('hang', 'safe', { stopAfter: 400, preempt: true });
  check('preempted: ends as replaced by a new request', !r.finish.ok && r.finish.error === '새 요청으로 전환되어 중단' && turnEnd(r.job, r.finish.ok, false) === 'preempted', JSON.stringify(r.finish));
  r = await run('deaf', 'safe', { stopAfter: 400, measureStop: true });
  check('stop when the server ignores interrupt: force kill after 4 s and verify process exit',
    !r.finish.ok && r.finish.error === '사용자가 중단' && r.texts.includes('interrupt received') &&
    r.forceMs >= 3900 && r.forceMs < 5500 && r.closed && r.finishes === 1 && r.ms < 12000,
    JSON.stringify({ finish: r.finish, forceMs: r.forceMs, totalMs: r.ms, closed: r.closed }));
  r = await run('hang', 'safe', { timeoutMs: 500 });
  check('turn timeout ends the turn as timed out', !r.finish.ok && /시간 초과/.test(r.finish.error) && turnEnd(r.job, r.finish.ok, false) === 'timeout', JSON.stringify(r.finish));
  r = await run('plain', 'safe', { timeoutMs: 0 });
  check('timeoutMs: 0 disables the per-turn timeout', r.finish.ok && !r.job.timedOut, JSON.stringify(r.finish));
  const writerCase = (state, extra = {}) => run('writer', 'readonly', {
    resume: 'T9', model: 'model', effort: 'high', recover: true, env: { FAKE_WRITER: state }, ...extra
  });
  r = await writerCase('completed');
  const restored = answer(r);
  check('writer held after completion: read only the last turn, restore the transcript and dispatch exactly once',
    r.finish.ok && r.finishes === 1 && r.recoveries === 1 && r.session === 'T1' && r.notes.length === 1 &&
    restored.calls.join() === 'initialize,thread/resume,thread/resume,thread/read,thread/turns/list,thread/start,turn/start' &&
    restored.startParams.sandbox === 'read-only' && restored.startParams.model === 'model' &&
    restored.turnParams.effort === 'high' && restored.turnParams.input[0].text === 'saved transcript / PROMPT', JSON.stringify(restored));
  r = await writerCase('released');
  check('short lock: resume the original thread without creating a new session',
    r.finish.ok && r.session === 'T9' && !r.recoveries && answer(r).calls.join() === 'initialize,thread/resume,thread/resume,turn/start');
  for (const state of ['active', 'running', 'other', 'silent', 'wrong']) {
    r = await writerCase(state);
    check('no duplicate turn for writer state ' + state, !r.finish.ok && r.finishes === 1 && !r.recoveries && !r.session && !r.texts.length);
  }
  r = await writerCase('completed', { recover: false });
  check('no transcript: the locked thread is preserved', !r.finish.ok && !r.session && !r.recoveries);
  r = await writerCase('silent', { stopAfter: 650 });
  check('cancellation during a writer check dispatches nothing', !r.finish.ok && r.job.stopped && !r.session && !r.recoveries && r.finishes === 1);
  r = await writerCase('late');
  check('a writer error after dispatch is never replayed', !r.finish.ok && r.finishes === 1 && r.recoveries === 1 && !r.texts.length);
  r = await run('resumeFail', 'safe', { resume: 'T9' });
  check('failed resume: error reported, one finish', !r.finish.ok && /no rollout found/.test(r.finish.error) && r.finishes === 1, JSON.stringify(r.finish));
  r = await run('plain', 'readonly', { env: { FAKE_SANDBOX: 'dangerFullAccess' } });
  check('wider sandbox than asked: turn not started', !r.finish.ok && /넓은 권한/.test(r.finish.error) && r.texts.length === 0, JSON.stringify([r.finish, r.texts]));
  r = await run('plain', 'safe', { env: { FAKE_SANDBOX: 'readOnly' } });
  check('narrower sandbox than asked is fine', r.finish.ok, JSON.stringify(r.finish));
  r = await run('plain', 'safe', { env: { FAKE_REVIEWER: 'auto_review' } });
  check('reviewer not the user: a note says cards may not appear', r.finish.ok && r.notes.some(n => /auto_review/.test(n)), JSON.stringify(r.notes));
  r = await run('subagent', 'safe', {});
  check('sub-agent thread: its message is not the answer and its turn end does not finish the job', r.finish.ok && r.finish.finalText === 'main', JSON.stringify(r.finish));
  r = await run('plain', 'safe', { env: { FAKE_EXIT_MS: '1200' } });
  check('finish waits for the process to exit (about 1.2 s here)', r.finish.ok && r.ms >= 1100 && r.ms < 2900, String(r.ms));
  r = await run('plain', 'safe', { env: { FAKE_EXIT_MS: '9000' }, settle: 2600 });
  check('slow shutdown: reported after the 3 s grace, once', r.finish.ok && r.ms >= 2900 && r.ms < 4200 && r.finishes === 1, JSON.stringify([r.ms, r.finishes]));
  for (const resume of [null, 'T7']) {
    r = await run('echoEffort', 'safe', { model: 'gpt-6.3-astra', effort: 'persistent', resume });
    const v = answer(r);
    check('persistent reaches turn/start on ' + (resume ? 'resume' : 'new thread'), v?.model === 'gpt-6.3-astra' && v.effort === 'persistent' && v.thread === (resume || 'T1'), JSON.stringify(v));
  }
  r = await run('echoStart', 'safe', {});
  check('start parameters (safe): reviewer user, on-request, workspace-write', answer(r).approvalsReviewer === 'user' && answer(r).approvalPolicy === 'on-request' && answer(r).sandbox === 'workspace-write', JSON.stringify(answer(r)));
  r = await run('echoStart', 'plan', { resume: 'T7' });
  check('start parameters (plan, resume): never, read-only, threadId, excludeTurns', answer(r).approvalPolicy === 'never' && answer(r).sandbox === 'read-only' && answer(r).threadId === 'T7' && answer(r).excludeTurns === true && r.session === 'T7', JSON.stringify(answer(r)));
  r = await run('echoStart', 'auto', {});
  check('start parameters (auto): Codex\'s own automatic review — on-request, workspace-write, reviewer auto_review', answer(r).approvalsReviewer === 'auto_review' && answer(r).approvalPolicy === 'on-request' && answer(r).sandbox === 'workspace-write', JSON.stringify(answer(r)));
  r = await run('echoStart', 'bypass', {});
  check('start parameters (bypass): no sandbox and no approvals — never, danger-full-access, reviewer user', answer(r).approvalsReviewer === 'user' && answer(r).approvalPolicy === 'never' && answer(r).sandbox === 'danger-full-access', JSON.stringify(answer(r)));
  r = await run('plain', 'auto', { env: { FAKE_SANDBOX: 'dangerFullAccess' } });
  check('auto: a thread opened in a wider sandbox than workspace-write is not started', !r.finish.ok && /넓은 권한/.test(r.finish.error) && r.texts.length === 0, JSON.stringify([r.finish, r.texts]));

  r = await run('cmdOutput', 'safe', {});
  check('a command\'s output pieces go to onExecOutput as they come, with its item id; the step still opens and closes', r.finish.ok && JSON.stringify(r.deltas) === '[["c9","line1\\n"],["c9","line2\\n"]]' && r.tools.length === 2 && r.tools[0].started && r.tools[0].id === 'c9' && r.tools[1].exitCode === 0, JSON.stringify([r.deltas, r.tools.map(t => [t.id, !!t.started, t.exitCode])]));
  r = await run('echoInit', 'safe', {});
  check('the command output deltas are not opted out at initialize (the other deltas still are)', !answer(r).capabilities.optOutNotificationMethods.includes('item/commandExecution/outputDelta') && answer(r).capabilities.optOutNotificationMethods.includes('item/agentMessage/delta'), JSON.stringify(answer(r).capabilities));

  console.log(results.join('\n'));
  console.log(failed ? `\n${failed} FAILED of ${results.length}` : `\nall ${results.length} checks passed`);
  setTimeout(() => process.exit(failed ? 1 : 0), 6000); // let the kill timers of the slow-shutdown case run out
})().catch(e => { console.error('harness error', e); process.exit(2); });
