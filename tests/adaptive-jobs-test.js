'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createCliProcess } = require('../src/server/cli-process');
const { createCliRecords } = require('../src/server/cli-events');
const { createTurnSteps } = require('../src/server/turn-steps');

function mockStream(handleLine) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
  });
  const finished = [];
  const job = { id: 'mock', agent: 'codex', model: 'custom' };
  createCliProcess({
    spawnModel: () => child, cleanChildEnv: () => ({}), projEnv: () => ({}),
    jobKey: () => 'mock', turnTimeoutMs: () => 0, handleLine,
    finishJob: (_, result) => finished.push(result),
  }).startCliProcess(job, 'mock', [], 'prompt');
  return { child, finished };
}

test('fragmented JSON, adjacent events and an unterminated result retain order and UTF-8', () => {
  const lines = [];
  const { child, finished } = mockStream((_, line) => lines.push(JSON.parse(line)));
  const events = [{ text: '\ud83d\udcbe\ud55c'.repeat(32000) }, { id: 1 }, { id: 2 }, { text: 'end' }];
  const bytes = Buffer.from('  ' + events.map(x => JSON.stringify(x)).join(' \r\n\n ') + ' ');
  for (let i = 0; i < bytes.length; i += 4093) child.stdout.write(bytes.subarray(i, i + 4093));
  assert.deepEqual(lines, events.slice(0, -1));
  child.emit('close', 0);
  assert.deepEqual(lines, events);
  assert.deepEqual(finished, [{ ok: true, error: null }]);
});

test('preview boundaries count separators and keep the full Studio and context records', () => {
  let event, indexed;
  const records = createCliRecords({
    versions: { active: new Set(), event: (_, type, body) => { event = body; } },
    turnCtx: { toolResult: (_job, _id, _state, content) => { indexed = content; } },
  });
  for (const n of [0, 3997, 3998, 3999, 4000, 4001, 32000]) {
    const prefix = 'x'.repeat(n);
    const content = [{ type: 'text', text: prefix }, null, { type: 'image' },
      { type: 'text', text: '' }, { content: { type: 'text', text: '\ud83d\udcbe' } }];
    const expected = (prefix ? prefix + '\n' : '') + '\ud83d\udcbe';
    for (const studio of [false, true]) {
      records.versionToolResult({ version: 'v', tc: {}, studio }, 'tool', 'done', content, 0);
      assert.equal(indexed, content);
      assert.equal(event.output, studio ? expected : expected.slice(0, 4000));
      assert.equal(event.truncated, !studio && expected.length > 4000);
      assert.equal(event.reported, studio ? content : undefined);
    }
  }
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adaptive-jobs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const steps = createTurnSteps({
    STATE_DIR: dir, getTurnCtx: () => null, getVersions: () => null, broadcast() {},
  });
  return { steps, job: { id: 'mock', sessionId: 's', ok: true, steps: [{ kind: 'say' }] } };
}

test('Markdown labels and journal tails match full normalization, including long whitespace', t => {
  const { steps, job } = fixture(t);
  for (const value of ['\n***\n > **Title**\r\n' + 'Body\n'.repeat(8000), '---\n**', '\tA * b*** ', '']) {
    const first = value.split('\n').map(x => x.replace(/^[#*>\s-]+/, '').replace(/[*\s]+$/, '')).find(Boolean);
    assert.equal(steps.stepFirst(value), first || value);
  }
  const values = ['short', 'a'.repeat(80) + ' '.repeat(800) + ' b \r\n',
    'a'.repeat(256) + '\u00a0\n'.repeat(128), 'a \t\ud83d\udcbe'.repeat(4000), '\t'.repeat(500)];
  for (const text_out of values) steps.recordTurnSteps({ ...job, text_out });
  assert.deepEqual(steps.turnStepsFor(['s']).map(r => r.tail),
    values.map(s => s.replace(/\s+/g, ' ').trim().slice(-80)));
});

test('recreate a removed journal directory but never repeat a failed write', t => {
  const { steps, job } = fixture(t);
  steps.recordTurnSteps(job);
  const file = steps.stepsFile('s');
  fs.unlinkSync(file);
  fs.rmdirSync(path.dirname(file));
  steps.recordTurnSteps({ ...job, id: 'restored' });
  assert.deepEqual(steps.turnStepsFor(['s']).map(r => r.jobId), ['restored']);
  let attempts = 0;
  steps.turnStepStore.append = () => {
    attempts++;
    throw Object.assign(new Error('write failed'), { code: 'ENOENT', syscall: 'write' });
  };
  steps.recordTurnSteps(job);
  assert.equal(attempts, 1);
});
