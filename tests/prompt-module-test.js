'use strict';
// No server or CLI: exercise the extracted prompt module against live, replaceable state.
const assert = require('node:assert/strict');
const test = require('node:test');
const i18n = require('../src/server/i18n');
const { createPrompts, CONTEXT_END, toolsHead, toolsHeadVer, ultraLine, ULTRA_LINES } = require('../src/server/prompts');

const NAME = { claude: 'Claude', codex: 'Codex(GPT)', antigravity: 'Antigravity' };
const AGENTS = Object.keys(NAME);
const ts = n => `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z`;
const entry = (n, summary, extra = {}) => ({ ts: ts(n), session_id: 'original', agent: 'claude', role: 'assistant', summary, ...extra });
const job = extra => ({ agent: 'codex', cwd: '/work', mode: 'safe', text: 'New request', ...extra });
function fixture() {
  const state = { sessions: { settings: {}, roles: {}, toolsSeen: {} }, entries: [], depth: 0 };
  const api = createPrompts({
    getSessions: () => state.sessions,
    getEntries: () => state.entries,
    norm: p => String(p).replace(/\\/g, '/').replace(/\/$/, '').toLowerCase(),
    rootOf: id => id === 'child' ? 'original' : id,
    agentLimitsOf: () => ({ depth: state.depth }),
    NAME, AGENTS, othersOf: agent => AGENTS.filter(a => a !== agent).map(a => NAME[a]).join('·')
  });
  return { state, api };
}
function inLanguage(lang, fn) {
  const before = i18n.chosen();
  try { i18n.setLang(lang); fn(); } finally { i18n.setLang(before); }
}
const hangul = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/;

test('plain requests are preserved, and a header adds only the required context delimiter', () => {
  const { api, state } = fixture();
  for (const text of ['', '  keep\nspacing  ', `quoted\n${CONTEXT_END}\nActual request`]) {
    assert.equal(api.composePrompt(job({ text })), text);
  }
  state.sessions.settings.instructions = { global: { text: 'Standing instruction' } };
  const text = `quoted\n${CONTEXT_END}\nActual request`;
  const prompt = api.composePrompt(job({ text }));
  assert.equal(prompt.split(CONTEXT_END).length - 1, 1);
  assert.ok(prompt.endsWith(text));
  assert.ok(api.composePrompt(job({ text: '' })).endsWith(CONTEXT_END + '\n'));
});

test('standing instructions and roles follow replacement state and retain per-agent selection', () => {
  const { api, state } = fixture();
  assert.equal(api.instructionsFor('/work', 'codex'), '');
  state.sessions = {
    settings: { instructions: {
      global: { text: '  Global instruction  ', apply: 'both' },
      folders: { '/work': { text: '  Codex instruction  ', apply: 'codex' } }
    } },
    roles: { original: { name: 'Reviewer', prompt: 'Check the change' } }, toolsSeen: {}
  };
  assert.equal(api.instructionsFor('/WORK/', 'codex'), 'Global instruction\n\nCodex instruction');
  assert.equal(api.instructionsFor('/work', 'claude'), 'Global instruction');
  assert.equal(api.roleFor(job({ resumeId: 'child' })), state.sessions.roles.original);
  const override = { prompt: 'Review only this turn' };
  assert.equal(api.roleFor(job({ root: 'original', roleOverride: override })), override);
  const j = job({ resumeId: 'child' });
  assert.match(api.composePrompt(j), /Check the change/);
  assert.equal(j.roleName, 'Reviewer');
  assert.equal(j.instr, true);
  state.sessions.settings.instructions.global.on = false;
  assert.equal(api.instructionsFor('/work', 'claude'), '');
  state.sessions = { settings: {}, roles: {}, toolsSeen: {} };
  assert.equal(api.roleFor(job({ resumeId: 'child' })), null);
  assert.equal(api.composePrompt(job()), 'New request');
});

test('tool notice refreshes at the version, language and turn-count boundaries', () => inLanguage('en', () => {
  const { api, state } = fixture();
  const resumed = job({ agentTools: true, resumeId: 'child' });
  assert.equal(api.needsToolsHead(job()), false);
  assert.equal(api.needsToolsHead(job({ agentTools: true })), true);
  assert.equal(api.needsToolsHead(resumed), true);
  const enVersion = toolsHeadVer();
  state.sessions.toolsSeen.child = { v: enVersion, n: 19 };
  assert.equal(api.needsToolsHead(resumed), false);
  state.sessions.toolsSeen.child.n = 20;
  assert.equal(api.needsToolsHead(resumed), true);
  state.sessions.toolsSeen.child = { v: 'outdated', n: 0 };
  assert.equal(api.needsToolsHead(resumed), true);
  state.sessions.toolsSeen.child = { v: enVersion, n: 0 };
  i18n.setLang('ko');
  assert.notEqual(toolsHeadVer(), enVersion);
  assert.equal(api.needsToolsHead(resumed), true);
  const j = { ...resumed };
  assert.match(api.composePrompt(j), /^\[이 창의 안내와 고정 지시문\]/);
  assert.equal(j.toolsHeadSent, true);
  assert.equal(api.needsToolsHead({ ...resumed, debateId: 'debate' }), false);
}));

test('tool notices cannot authorize delegation or impersonation, even with no configured limits', () => inLanguage('en', () => {
  const { api, state } = fixture();
  state.sessions.toolsSeen.child = { v: 'outdated', n: 0 };
  for (const depth of [0, 1, 3]) {
    state.depth = depth;
    const prompt = api.composePrompt(job({ resumeId:'child', agentTools:true, promptSource:{ kind:'user' } }));
    assert.match(prompt, /Only the lead/);
    assert.match(prompt, /as_user_instruction=true/);
    assert.doesNotMatch(prompt, /even if the user did not ask|choose.*idle/i);
  }
  const worker = api.composePrompt(job({ worker:{number:1}, kind:'delegate', delegateFromAgent:'codex',
    relayFrom:'a', relayBy:'agent', relayKind:'delegate', commandPrompt:'work', text:'[User] start' }));
  assert.match(worker, /Sender: AI assignment · codex/);
  assert.doesNotMatch(worker, /user's new request|Passed on by the user/);
}));

test('talk-only debate omits standing instructions and roles; tool-enabled debate keeps instructions', () => inLanguage('en', () => {
  const { api, state } = fixture();
  state.sessions.settings.instructions = { global: { text: 'Standing instruction' } };
  state.sessions.roles.original = { name: 'Reviewer', prompt: 'Review instruction' };
  const debate = job({ debateId: 'debate', root: 'original', agentTools: true });
  assert.equal(api.composePrompt({ ...debate }), 'New request');
  const prompt = api.composePrompt({ ...debate, debateTools: 'work' });
  assert.match(prompt, /Standing instruction/);
  assert.doesNotMatch(prompt, /Review instruction|\[Window tools\]/);
}));

test('workspace requests bypass conversation handoff but retain workspace tools and instructions', () => inLanguage('en', () => {
  const { api, state } = fixture();
  state.sessions.settings.instructions = { global: { text: 'Standing instruction' } };
  const prompt = api.composePrompt(job({ studio: { task: 'task' }, agentTools: true, contextPack: 'OLD PACK' }));
  assert.match(prompt, /\[Workspace tools\]/);
  assert.match(prompt, /Standing instruction/);
  assert.doesNotMatch(prompt, /OLD PACK|\[Context carried over\]/);
  assert.ok(prompt.endsWith(CONTEXT_END + '\nNew request'));
}));

test('transcript reads replacement entries and applies exclusive start, inclusive end and member filters', () => inLanguage('en', () => {
  const { api, state } = fixture();
  const members = new Set(['original']);
  assert.deepEqual(api.transcriptOf(members), { text: '', turns: 0, dropped: 0 });
  state.entries = [entry(1, 'before'), entry(2, 'at-start'), entry(3, 'middle'), entry(4, 'at-end'), entry(5, 'after'), entry(3, 'other-conversation', { session_id: 'other' })];
  const result = api.transcriptOf(members, ts(2), ts(4));
  assert.equal(result.turns, 2);
  assert.ok(result.text.indexOf('middle') < result.text.indexOf('at-end'));
  assert.doesNotMatch(result.text, /before|at-start|after|other-conversation/);
  assert.equal(api.transcriptOf(members, ts(2), ts(4), e => e.summary === 'at-end').turns, 1);
  state.entries = [entry(6, 'replacement')];
  assert.match(api.transcriptOf(members).text, /replacement/);
  assert.doesNotMatch(api.transcriptOf(members).text, /middle/);
}));

test('history is bounded by per-turn and total limits while keeping the newest records in order', () => inLanguage('en', () => {
  const { api, state } = fixture();
  assert.ok(api.fmtTurn(entry(1, 'x'.repeat(2500))).endsWith('x'.repeat(2500)));
  assert.ok(api.fmtTurn(entry(1, 'x'.repeat(2501))).endsWith('x'.repeat(2500) + ' …(rest left out)'));
  state.entries = Array.from({ length: 7 }, (_, i) => entry(i + 1, `record-${i + 1}:` + 'x'.repeat(2600)));
  const result = api.transcriptOf(new Set(['original']));
  assert.equal(result.turns, 4);
  assert.equal(result.dropped, 3);
  assert.ok(result.text.length <= 12000);
  assert.doesNotMatch(result.text, /record-[123]:/);
  assert.ok(result.text.indexOf('record-4:') < result.text.indexOf('record-7:'));
}));

test('handoff packs and forks preserve the user request and respect the fork cut', () => {
  for (const lang of ['ko', 'en']) inLanguage(lang, () => {
    const { api, state } = fixture();
    const members = new Set(['original']);
    state.entries = [entry(1, 'before-cut'), entry(2, 'at-cut'), entry(3, 'after-cut')];
    const pack = api.composeBody(job({ contextPack: 'PACK', forkFrom: 'original', members }));
    assert.ok(pack.endsWith(`PACK\n${CONTEXT_END}\nNew request`));
    assert.doesNotMatch(pack, /before-cut/);
    const native = api.composeBody(job({ forkFrom: 'original', fork: true, members }));
    assert.doesNotMatch(native, /before-cut|after-cut/);
    assert.ok(native.endsWith(CONTEXT_END + '\nNew request'));
    const soft = api.composeBody(job({ forkFrom: 'original', cutTs: ts(2), members }));
    assert.match(soft, /before-cut/);
    assert.match(soft, /at-cut/);
    assert.doesNotMatch(soft, /after-cut/);
    state.entries = [];
    assert.equal(api.composeBody(job({ forkFrom: 'original', members })), 'New request');
    assert.equal(api.composeBody(job({ crossFrom: 'original', members })), 'New request');
  });
});

test('cross-model handoff names actual speakers and includes the index only for omitted history', () => inLanguage('en', () => {
  const { api, state } = fixture();
  const j = job({ crossFrom: 'original', members: new Set(['original']), crossIndex: 'INDEX', crossTc: true, agentTools: true });
  state.entries = [entry(1, 'answer'), entry(2, 'note', { role: 'note', agent: 'antigravity' })];
  const short = api.composeBody(j);
  assert.match(short, /user and Claude have said/);
  assert.doesNotMatch(short, /user and .*Antigravity|INDEX|turn_context/);
  state.entries = Array.from({ length: 7 }, (_, i) => entry(i + 1, 'x'.repeat(2600)));
  const long = api.composeBody(j);
  assert.match(long, /latest 4 records/);
  assert.match(long, /the 3 before them/);
  assert.match(long, /INDEX/);
  assert.match(long, /read_conversation/);
  assert.match(long, /turn_context/);
  assert.doesNotMatch(api.composeBody({ ...j, agentTools: false }), /read_conversation|turn_context/);
}));

test('interim handoff keeps others and notes since the last turn started, omitting the model own messages', () => inLanguage('en', () => {
  const { api, state } = fixture();
  state.entries = [entry(1, 'too-early'), entry(3, 'other-answer'), entry(3, 'own-answer', { agent: 'codex' }), entry(4, 'own-request', { agent: 'codex', role: 'user' }), entry(4, 'shared-note', { agent: 'codex', role: 'note' }), entry(5, 'outside', { session_id: 'other' })];
  const j = job({ interim: ts(4), interimFrom: ts(2), members: new Set(['original']) });
  const prompt = api.composeBody(j);
  assert.match(prompt, /other-answer/);
  assert.match(prompt, /shared-note/);
  assert.match(prompt, /since your \(Codex\(GPT\)\) last turn started/);
  assert.doesNotMatch(prompt, /too-early|own-answer|own-request|outside/);
  assert.equal(api.composeBody({ ...j, interimFrom: ts(5) }), 'New request');
}));

test('window-authored English stays English across relay, permissions and module constants', () => inLanguage('en', () => {
  const { api } = fixture();
  const instruction = api.composePrompt(job({ relayBy: 'agent', relayKind: 'instruction' }));
  const question = api.composePrompt(job({ relayBy: 'agent', agentTools: true }));
  const user = api.composePrompt(job({ relayFrom: 'original', relayBy: 'user' }));
  const readonly = api.composePrompt(job({ agent: 'antigravity', mode: 'readonly' }));
  const plan = api.composePrompt(job({ agent: 'antigravity', mode: 'plan' }));
  assert.match(instruction, /\[AI sender\]/);
  assert.doesNotMatch(instruction, /User instruction passed on/);
  assert.match(question, /\[AI sender\]/);
  assert.match(user, /\[User forward\]/);
  assert.match(readonly, /\[Read-only turn\]/);
  assert.match(plan, /\[Planning turn\]/);
  for (const prompt of [instruction, question, user, readonly, plan, toolsHead(), ultraLine()]) assert.doesNotMatch(prompt, hangul);
  assert.equal(ultraLine(), ULTRA_LINES[1]);
  i18n.setLang('ko');
  assert.match(toolsHead(), /^\[창 도구\]/);
  assert.match(toolsHead(), /질문 도구.*사용자 알림/);
  assert.equal(ultraLine(), ULTRA_LINES[0]);
}));

test('legacy sender marks agree in both languages, without overriding a recorded user', () => {
  const { legacySource, sourceLabel } = require('../src/server/prompts');
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const ui = fs.readFileSync(path.resolve(__dirname, '../web/chat-ui.js'), 'utf8');
  const input = vm.runInNewContext(ui.slice(ui.indexOf('function legacySource('),
    ui.indexOf('// End of shared prompt labels.')) + ';inputSource');
  for (const [kind, markers] of [
    ['delegate', ['[위임]', '[위임 작업 · Codex가 맡김]', '[입력자: AI 위임 · codex]',
      '[Sender: AI assignment · codex]', '[Gemini Web과 협업]', '[Working with Gemini Web]']],
    ['peer', ['[사용자 지시 전달 · example]', '[User instruction #12]', '[AI 발신]', '[AI sender]']],
    ['forward', ['[사용자 직접 전달]', '[User forward]', '[다른 대화에서 전달됨: example]',
      '[Passed on by the user from another conversation]']],
  ]) for (const header of markers) {
    const summary = header + ' example';
    assert.equal(legacySource(summary), kind, header);
    assert.equal(input({ summary }).kind, kind, header);
    const direct = { summary, promptSource: { kind: 'user' } };
    assert.equal(input(direct).kind, 'user');
    assert.equal(sourceLabel(direct, (_, en) => en), 'User');
  }
});

test('model context preserves the relaying model, message type and number', () => {
  const { sourceLabel } = require('../src/server/prompts');
  const promptSource = { kind:'peer', agent:'claude', channel:'instruction', number:13 };
  const ko = s => s, en = (_, s) => s;
  assert.equal(sourceLabel({ promptSource }, ko), 'Claude · 사용자 지시 전달 #13');
  assert.equal(sourceLabel({ promptSource }, en), 'Claude · User request relayed #13');
  assert.equal(sourceLabel({ promptSource: { ...promptSource, channel:'question' } }, en), 'Claude · Question #13');
  assert.equal(sourceLabel({ promptSource: { ...promptSource, channel:'answer', senderWorker:1 } }, ko), 'Claude #1 · 답변 #13');
  assert.equal(sourceLabel({ promptSource: { ...promptSource, channel:'guidance' } }, ko), 'Claude · 추가 지시 #13');
  assert.equal(sourceLabel({ promptSource: { kind:'peer' }, summary:'[사용자 지시 전달 #13] quoted' }, en), 'AI message');
});
