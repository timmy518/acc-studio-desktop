'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {EventEmitter} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {FileJournal} = require('../src/versions/file-journal');
const {createSnapshots} = require('../src/server/snapshots');

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-case-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const cwd = path.join(root, 'work'), state = path.join(root, 'state');
  fs.mkdirSync(cwd);
  fs.mkdirSync(state);
  return {cwd, state};
}

function watches(t) {
  const {cwd, state} = workspace(t);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const journal = new FileJournal({db, state, tx: fn => fn(), recordScopes:new WeakMap()});
  journal.encryptionKey = Buffer.alloc(32, 42);
  const handles = [];
  t.mock.method(fs, 'watch', (dir, opts, notify) => {
    assert.deepEqual(opts, {recursive:true, persistent:false});
    const handle = new EventEmitter();
    handle.fire = file => notify('change', file);
    handle.close = () => { handle.closed = true; handle.emit('close'); };
    handles.push(handle);
    return handle;
  });
  const start = (name, watch=true, root=cwd) => journal.start({agent:name, cwd:root}, name, watch);
  return {cwd, journal, handles, start};
}

test('one recursive watch keeps edit boundaries, live ownership, gaps and independent lifetimes', t => {
  const {cwd, journal, handles, start} = watches(t);
  const a = start('a'), b = start('b');
  assert.equal(handles.length, 1);
  const h = handles[0];
  const name = '한 글.txt', file = path.join(cwd, name);
  function write(value) {
    fs.writeFileSync(file, value);
    h.fire(name);
  }
  write('1');
  h.fire(name);
  write('2');
  h.fire(null);
  h.fire(null);
  assert.deepEqual(journal.list().filter(r=>r.source==='shared').map(r=>journal.download(r.id,'after').body.toString()), ['2','1']);
  for (const session of ['a','b']) assert.deepEqual(journal.list({sessions:[session]}).map(r=>r.source), ['gap','gap']);
  journal.v.recordScopes.set(a.job, {allows:()=>false});
  write('3');
  journal.capture(b, name, 'tool');
  journal.stop(a);
  assert.ok(!h.closed);
  write('4');
  fs.writeFileSync(file,'5'); // No watch event. Finish must still re-read known paths.
  journal.stop(b);
  assert.ok(h.closed);
  h.fire(name);
  assert.deepEqual(journal.list({sessions:['b']}).filter(r=>r.hasAfter).map(r=>[r.source,journal.download(r.id,'after').body.toString()]),
    [['finish','5'],['watch','4'],['tool','3']]);
  assert.equal(journal.watchers.size,0);
});

test('nested and tool-only owners count, failed watches retire, late notifications are ignored', t => {
  const {cwd, journal, handles, start} = watches(t);
  const child = path.join(cwd,'child');
  fs.mkdirSync(child);
  const a = start('a'), b = start('b'), c = start('child',true,child), d = start('manual',false);
  assert.equal(handles.length,2);
  fs.writeFileSync(path.join(child,'file'),'nested');
  handles[0].fire('child/file');
  handles[1].fire('file');
  assert.deepEqual(journal.list().filter(r=>r.hasAfter).map(r=>[r.source,r.file]), [['shared','child/file']]);
  assert.equal(journal.list({sessions:['manual']}).length,0);
  journal.stop(c);
  journal.stop(b);
  fs.writeFileSync(path.join(cwd,'file'),'shared');
  handles[0].fire('file');
  assert.equal(journal.list()[0].source,'shared');
  const e = start('e');
  handles[0].emit('error', Error('watch stopped'));
  for (const s of [a,e]) {
    assert.equal(journal.list({turn:s.id})[0].status,'폴더 감시 중단');
    journal.stop(s);
  }
  journal.stop(d);
  const f = start('new');
  handles[0].fire('file');
  assert.equal(journal.list({turn:f.id}).length,0);
  handles[2].fire('file');
  assert.equal(journal.list({turn:f.id})[0].source,'watch');
  journal.stop(f);
});

test('every snapshot checks the tree, but an existing commit needs no HEAD lookup, including after restart', async t => {
  const {cwd, state} = workspace(t);
  const calls = [];
  let tree = 'first', diff = '';
  const deps = {stateDir:state, T:x=>x, activeJobs:()=>[], holdWork:()=>()=>{}, broadcast:()=>{},
    git: async args => {
      while (args[0]==='-c') args = args.slice(2);
      calls.push(args);
      const out = {
        'rev-parse':args.includes('HEAD') ? 'head' : cwd,
        'write-tree':tree, 'commit-tree':'commit-'+tree, diff,
        'cat-file':Buffer.of(0,255,10)
      }[args[0]];
      return {code:0, out:Buffer.from(out || ''), err:''};
    }};
  const saved = await createSnapshots(deps).takeSnapshot(cwd,{});
  assert.ok(calls.find(a=>a[0]==='commit-tree').includes('head'));
  calls.length = 0;
  const api = createSnapshots(deps);
  const same = await api.takeSnapshot(cwd,{});
  assert.equal(same.commit,saved.commit);
  assert.deepEqual(calls.map(a=>a[0]),['rev-parse','add','write-tree','update-ref']);
  tree = 'second';
  diff = 'M\0한 글\nfile\0'+'A\0a\0'.repeat(5100);
  const preview = await api.restoreSnapshot(saved.id,true);
  assert.equal(preview.total,5101);
  assert.equal(preview.changes.length,500);
  assert.deepEqual(preview.changes[0],{status:'M',path:'한 글\nfile'});
  assert.equal(api.list().length,2);
  diff = 'D\0data.bin\0M\0../outside\0';
  const result = await api.restoreSnapshot(saved.id,false);
  assert.equal(result.restored,1);
  assert.deepEqual(result.errors,['../outside']);
  assert.deepEqual(fs.readFileSync(path.join(cwd,'data.bin')),Buffer.of(0,255,10));
  assert.equal(api.list().at(-1).id,result.undo);
});
