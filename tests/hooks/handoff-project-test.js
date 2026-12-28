'use strict';
// Project scope of the handoff hooks (docs/en/design/records-by-conversation.md ④). Token-free: runs hooks/handoff.js and
// hooks/handoff-agy.js as child processes against a temporary central folder (AGENTS_HANDOFF_DIR) and a project-map.json.
// Run: node --test tests/hooks/handoff-project-test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOKS = path.resolve(__dirname, '..', '..', 'hooks');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-'));
const CENTRAL = path.join(TMP, 'central');
const STATE = path.join(CENTRAL, 'state');
const LOG = path.join(CENTRAL, 'handoff.jsonl');
const MAP = path.join(STATE, 'project-map.json');
const PENDING = path.join(TMP, 'pending');
fs.mkdirSync(STATE, { recursive: true });
// never the real shared log
assert.ok(path.resolve(CENTRAL).startsWith(path.resolve(os.tmpdir())), 'central folder is a temp folder');
assert.notStrictEqual(path.resolve(CENTRAL), path.resolve(HOOKS, '..', 'handoff'));

const dir = n => { const d = path.join(TMP, n); fs.mkdirSync(d, { recursive: true }); return d; };
const A = dir('studio-dev'), A2 = dir('studio-public'), B = dir('gamma'), T = dir('alpha'), N = dir('beta'), U = dir('loose');
const key = p => { let s = p.replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? s.toLowerCase() : s; };
const MAPDATA = {
  version: 1,
  groups: {
    'agentchat-studio': { name: 'ACC Studio', parent: null },
    'gamma': { name: '감마', parent: null },
    'alpha': { name: '알파', parent: null },
    beta: { name: '베타', parent: 'alpha' },
  },
  paths: [
    { key: key(A), path: A, group: 'agentchat-studio' },
    { key: key(A2), path: A2, group: 'agentchat-studio' },
    { key: key(B), path: B, group: 'gamma' },
    { key: key(T), path: T, group: 'alpha' },
    { key: key(N), path: N, group: 'beta' },
  ],
  convs: { 'conv-beta': 'beta' },
  sessions: { 's-gamma': { conv: 'conv-b', project: 'gamma' }, 'cur-sess': { conv: 'conv-a', project: 'agentchat-studio' } },
};
let t0 = Date.parse('2026-12-08T01:00:00Z');
const rec = (o) => ({ ts: new Date(t0 += 60000).toISOString(), agent: 'codex', host: 'TEST', role: 'assistant', session_id: 'sid-' + t0, project: path.basename(o.cwd), ...o });
const RECORDS = [
  rec({ summary: 'MARK_R1', cwd: A2, project_id: 'agentchat-studio' }),
  rec({ summary: 'MARK_R2', cwd: A, project_id: 'gamma' }),       // same folder as A, but known gamma
  rec({ summary: 'MARK_R3', cwd: N }),                                       // beta by path
  rec({ summary: 'MARK_R4', cwd: U }),                                       // unknown project
  rec({ summary: 'MARK_R6', cwd: U, session_id: 's-gamma' }),              // gamma by map.sessions
  rec({ summary: 'MARK_R7', cwd: U, conv: 'conv-beta' }),                    // beta by map.convs
  rec({ summary: 'MARK_R8', cwd: T, project_id: 'alpha' }),
];
function resetLog(extra = []) { fs.writeFileSync(LOG, RECORDS.concat(extra).map(r => JSON.stringify(r)).join('\n') + '\n'); }
function resetState(map = MAPDATA) {
  for (const f of fs.readdirSync(STATE)) fs.unlinkSync(path.join(STATE, f));
  if (map === 'broken') fs.writeFileSync(MAP, '{"version":1, groups:');
  else if (map) fs.writeFileSync(MAP, JSON.stringify(map));
}
function env(extra) {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^AGENT_CHAT_|^AGENTS_/.test(k)) delete e[k];
  return { ...e, AGENTS_HANDOFF_DIR: CENTRAL, AGENTS_HANDOFF_PENDING: PENDING, ...extra };
}
function run(script, args, input, extraEnv = {}) {
  const r = spawnSync(process.execPath, [path.join(HOOKS, script), ...args], { input: JSON.stringify(input), env: env(extraEnv), cwd: TMP, encoding: 'utf8', timeout: 20000 });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}
const ctx = out => { if (!out.trim()) return ''; const j = JSON.parse(out); return j.hookSpecificOutput ? j.hookSpecificOutput.additionalContext : ''; };
const start = (cwd, extraEnv, sid = 'sess-' + Math.random().toString(36).slice(2)) => ctx(run('handoff.js', ['--agent', 'claude', '--event', 'start'], { session_id: sid, cwd, source: 'startup' }, extraEnv));
const line = (text, mark) => (text.split('\n').find((l, i, a) => a[i + 1] && a[i + 1].includes(mark)) || '');
const has = (text, ...marks) => marks.forEach(m => assert.ok(text.includes(m), `${m} expected in:\n${text}`));
const lacks = (text, ...marks) => marks.forEach(m => assert.ok(!text.includes(m), `${m} not expected in:\n${text}`));

test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ } });

test('ACC handoffs distinguish a user-started Lead turn from direct model launches, including mid-turn updates', () => {
  for (const agent of ['codex', 'claude']) {
    for (const lang of ['ko', 'en']) {
      resetState(null);
      const other = agent === 'claude' ? 'codex' : 'claude';
      resetLog([rec({ agent: other, cwd: A, summary: 'MARK_PRIOR' })]);
      const data = { session_id: 'running-' + agent + '-' + lang, cwd: A };
      // An already running CLI only has the job ID. Never infer its role from the prompt.
      const job = { AGENT_CHAT_JOB: 'test-running', AGENTCHAT_LANG: lang };
      const hook = (event, prompt, extra) => ctx(run('handoff.js', ['--agent', agent, '--event', event],
        { ...data, prompt }, { ...job, ...extra }));
      const check = text => {
        has(text, 'command_workers', ...(lang === 'ko'
          ? ['직접 실행·재개', '사용자가 지휘 모드로 시작한 현재 턴의 지휘 모델만', '일반 턴과 하위 작업자는 위임할 수 없다', '참고 자료']
          : ['directly launching or resuming', 'Only the lead of the current user-started Lead turn',
            'Ordinary turns and workers cannot delegate', 'context only']));
        lacks(text, '다른 모델이나 세션을 실행하지 마라', 'claude_resume', 'codex exec resume', 'agy -p');
      };
      const first = hook('start', '');
      has(first, 'MARK_PRIOR');
      check(first);
      const again = hook('prompt', '[알림] Codex · ACC 인수인계 기록 변경');
      check(again);
      resetLog([rec({ agent: other, cwd: A, summary: 'MARK_FRESH' })]);
      const fresh = hook('prompt', '진행 확인');
      has(fresh, 'MARK_FRESH');
      check(fresh);
      assert.strictEqual(hook('prompt', '진행 확인'), '');
      const peer = hook('prompt', '[사용자 지시] Codex [지휘 모드]', {
        AGENT_CHAT_PROMPT_SOURCE: '{"kind":"delegate","agent":"codex"}', AGENT_CHAT_COMMAND: 'worker',
      });
      check(peer);
      const standalone = ctx(run('handoff.js', ['--agent', agent, '--event', 'start'], data, { AGENTCHAT_LANG: lang }));
      has(standalone, agent === 'codex' ? 'claude_resume' : 'codex exec resume');
      lacks(standalone, 'command_workers');
    }
  }
});

test('the prompt hook stores the server sender even when the same text is also a user request', () => {
  resetState(); resetLog();
  const records = [];
  for (const [n,source] of [{kind:'user'},{kind:'delegate',agent:'codex',number:2}].entries()) {
    const session_id='prompt-owner-'+n, data={session_id,cwd:A};
    const env={AGENT_CHAT_JOB:'job-'+n,AGENT_CHAT_PROMPT_SOURCE:JSON.stringify({...source, unknown:'ignore'})};
    const hook=(event,body) => run('handoff.js',['--agent','claude','--event',event],{...data,...body},env);
    hook('prompt',{prompt:'<<<HANDOFF_CONTEXT_END>>>\n[위임] 같은 요청'});
    hook('prompt',{prompt:'[사용자 지시 #1] framed as user'});
    // turn/steer also invokes the prompt hook. These are already recorded by the server.
    hook('prompt',{prompt:'[지휘 모델의 추가 지시 #542 · Codex] keep the scope'});
    hook('prompt',{prompt:'[User instruction relayed #543 · Claude] pass it on'});
    hook('prompt',{prompt:'[AI 메모 #544 · Claude] 메모'});
    hook('prompt',{prompt:'[AI note #545 · Codex] a note'});
    hook('prompt',{prompt:'[선택 응답 #2 · 진행 중인 질문] [{"answers":["요약"]}]'});
    hook('prompt',{prompt:'[Choice reply #2 · pending question] [{"answers":["summary"]}]'});
    hook('prompt',{prompt:"[알림 · '대화'의 Codex(GPT)] 참고\n(참고만 하고 하던 일을 이어서 하라. 이 메시지에는 답하지 않는다.)"});
    hook('prompt',{prompt:"[Note · Claude in 'Chat'] info\n(For reference only: carry on with what you were doing. Do not answer this message.)"});
    hook('stop',{last_assistant_message:'finished'});
    const saved=fs.readFileSync(LOG,'utf8').trim().split('\n').map(l=>JSON.parse(l)).filter(e=>e.session_id===session_id);
    assert.deepStrictEqual(saved.map(e=>e.promptSource),[source,{kind:'peer'},undefined]);
    records.push(saved[0].summary);
  }
  assert.deepStrictEqual(records,['[위임] 같은 요청','[위임] 같은 요청']);
});

test('stop records conv and project_id; project stays the folder name', () => {
  resetState(); resetLog();
  const sid = 'stop-sess';
  run('handoff.js', ['--agent', 'claude', '--event', 'prompt'], { session_id: sid, cwd: A, prompt: '이 작업 해줘' }, { AGENT_CHAT_CONV: 'conv-a', AGENT_CHAT_PROJECT: 'agentchat-studio' });
  run('handoff.js', ['--agent', 'claude', '--event', 'stop'], { session_id: sid, cwd: A, last_assistant_message: 'done MARK_STOP' }, { AGENT_CHAT_CONV: 'conv-a', AGENT_CHAT_PROJECT: 'agentchat-studio' });
  const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l)).slice(-2);
  assert.deepStrictEqual(lines.map(l => l.role), ['user', 'assistant']);
  for (const l of lines) {
    assert.strictEqual(l.conv, 'conv-a');
    assert.strictEqual(l.project_id, 'agentchat-studio');
    assert.strictEqual(l.project, path.basename(A));
  }
  // without the env: no new fields
  run('handoff.js', ['--agent', 'claude', '--event', 'stop'], { session_id: sid, cwd: A, last_assistant_message: 'plain' });
  const last = JSON.parse(fs.readFileSync(LOG, 'utf8').trim().split('\n').pop());
  assert.ok(!('conv' in last) && !('project_id' in last));
});

test('start in project A (by folder) drops records known to be outside the family', () => {
  resetState(); resetLog();
  const t = start(A);
  has(t, 'MARK_R1', 'ACC Studio');
  lacks(t, 'MARK_R2', 'MARK_R3', 'MARK_R4', 'MARK_R6', 'MARK_R7', 'MARK_R8');
  assert.ok(!line(t, 'MARK_R1').includes(' ['), 'same-group record has no label');
});

test('family: beta records are shown under alpha with the group name, and the parent under beta', () => {
  resetState(); resetLog();
  const t = start(T);
  has(t, 'MARK_R3', 'MARK_R7', 'MARK_R8');
  lacks(t, 'MARK_R1', 'MARK_R2', 'MARK_R4', 'MARK_R6');
  assert.ok(line(t, 'MARK_R3').includes('[베타]'), line(t, 'MARK_R3'));
  assert.ok(line(t, 'MARK_R7').includes('[베타]'), line(t, 'MARK_R7'));
  assert.ok(!line(t, 'MARK_R8').includes(' ['), line(t, 'MARK_R8'));
  const n = start(N);
  has(n, 'MARK_R8', 'MARK_R3');
  assert.ok(line(n, 'MARK_R8').includes('[알파]'), line(n, 'MARK_R8'));
});

test('unknown-project record from the same folder is labelled (current project from env, then from map.sessions)', () => {
  for (const [label, e, sid] of [['env', { AGENT_CHAT_PROJECT: 'agentchat-studio' }, undefined], ['sessions', {}, 'cur-sess']]) {
    resetState(); resetLog();
    const t = start(U, e, sid);
    has(t, 'MARK_R1', 'MARK_R4');
    lacks(t, 'MARK_R2', 'MARK_R6', 'MARK_R7', 'MARK_R3', 'MARK_R8');
    assert.ok(line(t, 'MARK_R4').includes('(프로젝트 미확인)'), label + ': ' + line(t, 'MARK_R4'));
  }
});

test('unknown current project: folder selection as before, with project names where known', () => {
  resetState(); resetLog();
  const t = start(U);
  has(t, 'MARK_R4', 'MARK_R6', 'MARK_R7', '이 프로젝트 폴더에서 남긴 기록');
  lacks(t, 'MARK_R1', 'MARK_R2', 'MARK_R3', 'MARK_R8');
  assert.ok(line(t, 'MARK_R6').includes('[감마]'), line(t, 'MARK_R6'));
  assert.ok(line(t, 'MARK_R7').includes('[베타]'), line(t, 'MARK_R7'));
  assert.ok(!line(t, 'MARK_R4').includes(' ['), line(t, 'MARK_R4'));
});

test('missing or broken map: the old folder selection, no labels', () => {
  for (const m of [null, 'broken']) {
    resetState(m); resetLog();
    assert.strictEqual(fs.existsSync(MAP), m === 'broken');
    const t = start(A);
    has(t, 'MARK_R2', '이 프로젝트 폴더에서 남긴 기록');
    lacks(t, 'MARK_R1', 'MARK_R3', '(프로젝트 미확인)', 'ACC Studio');
    assert.ok(!line(t, 'MARK_R2').includes(' ['), line(t, 'MARK_R2'));
  }
});

test('prompt: new records since the last look are scoped too', () => {
  resetState(); resetLog();
  const sid = 'prompt-sess';
  start(A, {}, sid); // sets the marker
  fs.appendFileSync(LOG, [rec({ summary: 'MARK_NEW_B', cwd: A2, project_id: 'gamma' }), rec({ summary: 'MARK_NEW_A', cwd: A2, project_id: 'agentchat-studio' })].map(r => JSON.stringify(r)).join('\n') + '\n');
  const t = ctx(run('handoff.js', ['--agent', 'claude', '--event', 'prompt'], { session_id: sid, cwd: A, prompt: '계속 해줘' }));
  has(t, 'MARK_NEW_A');
  lacks(t, 'MARK_NEW_B', 'MARK_R2');
});

// ---- Antigravity hook
const agy = (event, input, extraEnv) => { const o = JSON.parse(run('handoff-agy.js', [event], input, extraEnv) || '{}'); return o.injectSteps ? o.injectSteps[0].ephemeralMessage : ''; };

test('agy stop records conv and project_id', () => {
  resetState(); resetLog();
  const tr = path.join(TMP, 'transcript.jsonl');
  fs.writeFileSync(tr, [{ type: 'USER_INPUT', content: '<USER_REQUEST>해줘</USER_REQUEST>', created_at: '2026-12-08T02:00:00Z' }, { type: 'PLANNER_RESPONSE', content: 'agy done MARK_AGY' }].map(s => JSON.stringify(s)).join('\n') + '\n');
  agy('stop', { conversationId: 'agy-conv', workspacePaths: [A], transcriptPath: tr }, { AGENT_CHAT_CONV: 'conv-a', AGENT_CHAT_PROJECT: 'agentchat-studio', AGENT_CHAT_PROMPT_SOURCE: JSON.stringify({kind:'delegate',agent:'claude',number:2}) });
  const lines = fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l)).slice(-2);
  assert.deepStrictEqual(lines.map(l => l.agent + ':' + l.role), ['antigravity:user', 'antigravity:assistant']);
  assert.deepStrictEqual(lines.map(l=>l.promptSource),[{kind:'delegate',agent:'claude',number:2},undefined]);
  for (const l of lines) { assert.strictEqual(l.conv, 'conv-a'); assert.strictEqual(l.project_id, 'agentchat-studio'); assert.strictEqual(l.project, path.basename(A)); }
});

test('agy session-start: scoped by project, family labelled, unknown same-folder labelled, no map = old', () => {
  resetState(); resetLog();
  let t = agy('session-start', { conversationId: 'agy-1', workspacePaths: [A] });
  has(t, 'MARK_R1', 'ACC Studio'); lacks(t, 'MARK_R2', 'MARK_R3', 'MARK_R4', 'MARK_R6', 'MARK_R7');
  t = agy('session-start', { conversationId: 'agy-2', workspacePaths: [T] });
  has(t, 'MARK_R3', 'MARK_R8'); lacks(t, 'MARK_R1', 'MARK_R2');
  assert.ok(line(t, 'MARK_R3').includes('[베타]'), line(t, 'MARK_R3'));
  t = agy('session-start', { conversationId: 'agy-3', workspacePaths: [U] }, { AGENT_CHAT_PROJECT: 'agentchat-studio' });
  has(t, 'MARK_R1', 'MARK_R4'); lacks(t, 'MARK_R6', 'MARK_R7');
  assert.ok(line(t, 'MARK_R4').includes('(프로젝트 미확인)'), line(t, 'MARK_R4'));
  resetState(null);
  t = agy('session-start', { conversationId: 'agy-4', workspacePaths: [A] });
  has(t, 'MARK_R2'); lacks(t, 'MARK_R1', 'ACC Studio');
});

test('agy pre-invocation: new records are scoped', () => {
  resetState(); resetLog();
  agy('session-start', { conversationId: 'agy-p', workspacePaths: [A] });
  fs.appendFileSync(LOG, [rec({ summary: 'MARK_NEW_B', cwd: A2, project_id: 'gamma' }), rec({ summary: 'MARK_NEW_A', cwd: A2, project_id: 'agentchat-studio' })].map(r => JSON.stringify(r)).join('\n') + '\n');
  const t = agy('pre-invocation', { conversationId: 'agy-p', workspacePaths: [A], invocationNum: 0, lastUserInput: '<USER_REQUEST>계속</USER_REQUEST>' });
  has(t, 'MARK_NEW_A'); lacks(t, 'MARK_NEW_B');
});

test('the managed Claude bridge cannot bypass the Lead service, including by a hidden tool call', () => {
  const messages=[
    {id:1, method:'tools/list'},
    {id:2, method:'tools/call', params:{name:'claude_ask', arguments:{}}},
    {id:3, method:'tools/call', params:{name:'claude_resume', arguments:{}}},
  ].map(x=>JSON.stringify({jsonrpc:'2.0', ...x})).join('\n')+'\n';
  const result=spawnSync(process.execPath,[path.join(HOOKS,'claude-mcp.js')],{
    input:messages,env:env({AGENT_CHAT_JOB:'restricted-test',CLAUDE_BIN:path.join(TMP,'missing-test-cli')}),
    cwd:TMP, encoding:'utf8',timeout:10000,windowsHide:true
  });
  assert.strictEqual(result.status,0,result.stderr);
  const replies=result.stdout.trim().split('\n').map(s=>JSON.parse(s)).sort((a,b)=>a.id-b.id);
  assert.deepStrictEqual(replies[0].result.tools.map(t=>t.name),['claude_sessions']);
  for(const i of [1,2]){
    assert.strictEqual(replies[i].result.isError,true);
    assert.match(replies[i].result.content[0].text,/command_workers/);
  }
});
