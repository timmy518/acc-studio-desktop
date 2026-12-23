'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { EventEmitter } = require('node:events');
const { createAgyCli } = require('../src/server/agy-cli');

const START = Date.parse('2026-01-01T00:00:00Z');
const MINUTE = 60000;
const env = { clean: true, AGENTS_HANDOFF_SKIP: '1' };

function fixture(t, bin = __filename) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: START });
  const state = { children: [], events: [], notes: [], attempts: 0 };
  function spawnModel(file, args, options) {
    state.attempts++;
    if (state.failSpawn) throw Error('spawn failed');
    const child = Object.assign(new EventEmitter(), {
      file, args, options, stdout: new EventEmitter(), stderr: new EventEmitter(), kills: 0,
      kill() { this.kills++; },
      write(text) { this.stdout.emit('data', Buffer.from(text)); },
      finish(text = '') { this.write(text); this.emit('close', 0); },
    });
    state.children.push(child);
    return child;
  }
  const api = createAgyCli({
    AGY_BIN: bin, spawnModel, cleanChildEnv: extra => ({ clean: true, ...extra }), helperDir: () => __dirname,
    broadcast: (event, body) => state.events.push([event, body]),
    noteLimits: (agent, reading) => state.notes.push([agent, reading]),
  });
  return { ...api, state, children: state.children };
}

test('old model and quota callbacks cannot overwrite a new Antigravity login', async t => {
  const { refreshAgyModels, agyLimitsRefresh, resetAgy, agyModels, state, children } = fixture(t);
  const previous = refreshAgyModels();
  agyLimitsRefresh();
  resetAgy(false);
  assert.equal(children.length, 2);
  resetAgy(true);
  children[2].finish('new\tNew');
  children[3].finish('Gemini Models\tWeekly\t80');
  children[0].finish('old\tOld');
  children[1].finish('Gemini Models\tWeekly\t0');
  assert.deepEqual(await previous, [{ slug: 'new', name: 'New' }]);
  assert.equal(agyModels()[0].slug, 'new');
  assert.equal(state.notes.length, 1);
  assert.equal(state.notes[0][1].windows.seven_day.pct, 20);
});

test('models refresh in the background once an hour and announce changed choices', t => {
  const { agyModels, state, children } = fixture(t);
  assert.deepEqual(agyModels(), []);
  assert.deepEqual(agyModels(), []);
  assert.equal(children.length, 1);
  assert.equal(children[0].file, __filename);
  assert.deepEqual(children[0].args, ['models']);
  assert.deepEqual(children[0].options, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, env });
  children[0].write('header\r\nbad slug\tIgnore\r\n Model-1.0 \t Mo');
  children[0].finish('del One \textra\r\nother\tOther\n');
  const first = [{ slug: 'Model-1.0', name: 'Model One' }, { slug: 'other', name: 'Other' }];
  t.mock.timers.tick(60 * MINUTE - 1);
  assert.deepEqual(agyModels(), first);
  assert.equal(children.length, 1);
  assert.equal(children[0].kills, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(agyModels(), first);
  children[1].finish('new\tNew');
  assert.deepEqual(agyModels(), [{ slug: 'new', name: 'New' }]);
  assert.deepEqual(state.events, [['meta.changed', {}], ['meta.changed', {}]]);
});

test('ACP sessions seed the cache and empty offers leave the list and its age alone', t => {
  const { agyModels, noteAgySessionModels, state } = fixture(t);
  noteAgySessionModels({ models: { availableModels: [null, {}, { modelId: 7 }, { modelId: 'a', name: 'A' }] } });
  const offered = [{ slug: '7', name: '7' }, { slug: 'a', name: 'A' }];
  t.mock.timers.tick(60 * MINUTE - 1);
  for (const s of [{}, { models: { availableModels: 'bad' } }, { models: { availableModels: [] } }]) noteAgySessionModels(s);
  assert.deepEqual(agyModels(), offered);
  assert.equal(state.attempts, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(agyModels(), offered);
  assert.equal(state.attempts, 1);
  assert.deepEqual(state.events, []);
});

test('failed model launches, child errors and unusable output keep the cache and retry in five minutes', t => {
  const { agyModels, noteAgySessionModels, state, children } = fixture(t);
  noteAgySessionModels({ models: { availableModels: [{ modelId: 'old' }] } });
  t.mock.timers.tick(60 * MINUTE);
  const old = [{ slug: 'old', name: 'old' }];
  state.failSpawn = true;
  assert.deepEqual(agyModels(), old);
  state.failSpawn = false;
  for (let attempt = 1; attempt <= 3; attempt++) {
    t.mock.timers.tick(5 * MINUTE - 1);
    assert.deepEqual(agyModels(), old);
    assert.equal(state.attempts, attempt);
    t.mock.timers.tick(1);
    assert.deepEqual(agyModels(), old);
    assert.equal(state.attempts, attempt + 1);
    if (attempt === 1) children[0].emit('error', Error('failed'));
    if (attempt === 2) children[1].finish('bad id\tInvalid\n');
  }
  children[2].finish('ok\tOK');
  assert.equal(agyModels()[0].slug, 'ok');
  assert.equal(children[0].kills, 0);
});

test('model and quota helpers can overlap, with separate 20 and 70 second timeouts', t => {
  const { agyModels, agyLimitsRefresh, children } = fixture(t);
  agyModels();
  agyLimitsRefresh();
  agyLimitsRefresh(true);
  assert.equal(children.length, 2);
  t.mock.timers.tick(19999);
  assert.equal(children[0].kills, 0);
  t.mock.timers.tick(1);
  assert.equal(children[0].kills, 1);
  t.mock.timers.tick(49999);
  assert.equal(children[1].kills, 0);
  t.mock.timers.tick(1);
  assert.equal(children[1].kills, 1);
});

test('usage converts remaining percentages and distinguishes Gemini and other family windows', t => {
  const { agyLimitsRefresh, state, children } = fixture(t);
  agyLimitsRefresh();
  const child = children[0];
  assert.equal(child.file, __filename);
  assert.deepEqual(child.args, ['-p', '/usage', '--output-format', 'text', '--print-timeout', '60s']);
  assert.deepEqual(child.options, { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
  child.stderr.emit('data', 'Ignore\tWeekly\t45');
  child.write('header\r\nGemini Models\tFive Hour\t87.66%\t2026-01-01T10:00:00+09:00\r\ngemini models\tWEEK');
  child.finish('LY\t105\tunknown\nOther\tFive hour\t50\nOther\tWeekly\t0\nOther\tDaily\t33\nInvalid\tDaily\t-\n');
  assert.deepEqual(state.notes, [['antigravity', {
    at: new Date(START).toISOString(), source: 'agy /usage (남은 비율을 사용률로 환산)',
    windows: {
      five_hour: { pct: 12.3, resetsAt: '2026-01-01T01:00:00.000Z' },
      seven_day: { pct: 0, resetsAt: null },
      'Other · 5시간': { pct: 50, resetsAt: null },
      'Other · 주간': { pct: 100, resetsAt: null },
      'Other · Daily': { pct: 67, resetsAt: null },
    },
  }]]);
});

test('usage waits ten minutes from launch and a forced refresh still respects a pending call', t => {
  const { agyLimitsRefresh, state, children } = fixture(t);
  agyLimitsRefresh();
  t.mock.timers.tick(1000);
  children[0].finish('not a reading\nUnknown\tDaily\tNaN');
  t.mock.timers.tick(10 * MINUTE - 1001);
  agyLimitsRefresh();
  assert.equal(children.length, 1);
  assert.equal(children[0].kills, 0);
  t.mock.timers.tick(1);
  agyLimitsRefresh();
  assert.equal(children.length, 2);
  children[1].finish();
  agyLimitsRefresh(true);
  agyLimitsRefresh(true);
  assert.equal(children.length, 3);
  assert.deepEqual(state.notes, []);
});

test('usage failures release the busy flag and preserve the ordinary polling interval', t => {
  const { agyLimitsRefresh, state, children } = fixture(t);
  state.failSpawn = true;
  agyLimitsRefresh();
  state.failSpawn = false;
  agyLimitsRefresh();
  assert.equal(state.attempts, 1);
  agyLimitsRefresh(true);
  children[0].emit('error', Error('failed'));
  agyLimitsRefresh();
  assert.equal(state.attempts, 2);
  t.mock.timers.tick(10 * MINUTE);
  agyLimitsRefresh();
  assert.equal(state.attempts, 3);
  assert.equal(children[0].kills, 0);
  assert.deepEqual(state.notes, []);
});

test('a missing executable skips even a forced quota check', t => {
  const { agyLimitsRefresh, state } = fixture(t, __filename + '.missing');
  agyLimitsRefresh(true);
  assert.equal(state.attempts, 0);
});
