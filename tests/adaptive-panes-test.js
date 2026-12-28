'use strict';
// Exercise the actual scripts together without a browser, network or real timers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const settle = () => new Promise(resolve => setImmediate(resolve));

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.events = {};
    this.dataset = {};
    this.attrs = {};
    this.style = { setProperty() {} };
    this.value = this.className = this.text = '';
    this.offsetParent = {};
    this.writes = 0;
    const classes = () => new Set(this.className.split(' ').filter(Boolean));
    const toggle = (c, on) => {
      const set = classes();
      if (on) set.add(c); else set.delete(c);
      this.className = [...set].join(' ');
    };
    this.classList = { contains: c => classes().has(c), toggle, add: c => toggle(c, true), remove: c => toggle(c, false) };
  }
  set textContent(s) { this.text = String(s); this.children = []; }
  get textContent() { return this.text + this.children.map(c => c.textContent ?? c).join(''); }
  set innerHTML(s) { this.html = s; this.writes++; }
  get firstChild() { return this.children[0]; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  append(...items) { this.children.push(...items); }
  remove() {}
  focus() {}
  scrollIntoView() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.emit('close'); }
  querySelectorAll(sel) {
    return this.children.flatMap(c => c instanceof Element ?
      [...(c.classList.contains(sel.slice(1)) || c.tag === sel ? [c] : []), ...c.querySelectorAll(sel)] : []);
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  getBoundingClientRect() { return { width: 500, height: 300 }; }
  addEventListener(k, fn) { (this.events[k] ||= []).push(fn); }
  emit(k, data) { for (const fn of this.events[k] || []) fn({ data: JSON.stringify(data) }); }
}

function page(handler) {
  const ids = new Map(), storage = new Map(), timers = new Map(), observers = new Set();
  const get = id => {
    if (!ids.has(id)) ids.set(id, new Element(id));
    return ids.get(id);
  };
  const document = Object.assign(new Element('document'), {
    createElement: tag => new Element(tag), createDocumentFragment: () => new Element('fragment'),
    body: get('body'), documentElement: get('html'), getElementById: get, hidden: false,
  });
  const scroll = get('scroll'); scroll.className = 'gw-scroll'; get('gwDialog').append(scroll);
  get('ctxBtn').querySelector = () => get('meter');
  const calls = [], errors = [], es = new Element('events'), terminals = [];
  let seq = 0;
  function timer(fn, ms, repeat) { timers.set(++seq, { fn, ms, repeat }); return seq; }
  function tick(ms) {
    for (const [id, t] of [...timers]) if (t.ms === ms && timers.has(id)) {
      if (!t.repeat) timers.delete(id);
      t.fn();
    }
  }
  class Observer {
    constructor(fn) { this.fn = fn; }
    observe(target) { this.target = target; observers.add(this); }
    disconnect() { observers.delete(this); }
  }
  class Terminal {
    constructor(options) { this.options = options; this.text = ''; this.rows = 30; this.cols = 100; terminals.push(this); }
    loadAddon() {}
    open() {}
    attachCustomKeyEventHandler() {}
    onData(fn) { this.type = fn; }
    focus() { this.focused = true; }
    write(text) { this.text += text; }
    reset() { this.text = ''; }
    dispose() { this.disposed = true; }
  }
  const ctx = vm.createContext({
    state: { sel: { root: 'a' }, meta: { local: true }, es, agent: 'codex', entries: [] },
    pageEvents: es, document, URL, URLSearchParams, Node: Element, Image: Element, Terminal,
    FitAddon: { FitAddon: class { fit() {} } }, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    T: (s, ...args) => s.replace(/\{(\d+)\}/g, (_, i) => args[i]), esc: String, NAME: { codex: 'GPT' },
    MutationObserver: Observer, ResizeObserver: Observer, CustomEvent: class {},
    AbortSignal: { timeout() {} }, localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    setTimeout: (fn, ms) => timer(fn, ms), setInterval: (fn, ms) => timer(fn, ms, true),
    clearTimeout: id => timers.delete(id), clearInterval: id => timers.delete(id),
    requestAnimationFrame: queueMicrotask, queueMicrotask, dispatchEvent() {},
    addEventListener: document.addEventListener.bind(document), console: { error: e => errors.push(e) },
    async fetch(url, options = {}) {
      const body = options.body && JSON.parse(options.body);
      calls.push({ url, body });
      const result = await handler(url, body);
      return { ok: true, json: async () => result };
    },
  });
  ctx.window = ctx;
  function load(name) {
    const file = path.join(__dirname, '..', 'web', name + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  const hide = hidden => { document.hidden = hidden; document.emit('visibilitychange'); };
  const count = prefix => calls.filter(c => c.url.startsWith(prefix)).length;
  const watching = target => [...observers].filter(o => o.target === target).length;
  return { ctx, load, document, hide, get, calls, count, timers, tick, watching, storage, errors, es, terminals };
}

test('restoring files reads only the visible selection and keeps saved views', async () => {
  const p = page(url => ({ ok: true, path: url, name: 'note.txt', kind: 'text', text: 'one\ntwo\n' }));
  const tabs = Array.from({ length: 20 }, (_, i) => ({ type: 'file', args: { path: i + '.txt' }, state: { view: 'source' } }));
  p.storage.set('agentchat.sidePane.tabs', JSON.stringify({ a: { tabs, active: 11, shown: false } }));
  p.load('side-pane');
  p.document.emit('agentchat:select');
  await settle();
  const sp = p.ctx.SidePane;
  assert.equal(sp.tabs().length, 20);
  assert.equal(sp.active().args.path, '11.txt');
  assert.equal(p.calls.length, 0);
  sp.show();
  await settle();
  assert.equal(sp.active().data.rendered, 'source');
  assert.equal(p.count('/api/file?'), 1);
  p.hide(true);
  sp.tabs()[2].activate();
  assert.equal(p.calls.length, 1);
  p.hide(false);
  await settle();
  assert.equal(sp.active().data.rendered, 'source');
  sp.tabs()[11].activate();
  await settle();
  assert.equal(p.calls.length, 2);
  assert.deepEqual(p.errors, []);
});

test('browser streams, prompts, IME and read-only changes follow the active tab', async () => {
  const tab = { id: 'b', conv: 'a', w: 500, h: 300, url: 'https://example.com', dialog: { type: 'prompt', message: '?' } };
  const state = { available: true, control: true, chrome: true, tabs: [tab] };
  const p = page(url => url === '/api/browser/tabs' ? state : { ok: true });
  p.load('side-pane'); p.load('side-browser');
  await settle();
  const sp = p.ctx.SidePane, browser = sp.active(), d = browser.data;
  assert.equal(p.watching(d.screen), 0);
  assert.ok(!d.streaming);
  sp.show();
  assert.equal(p.watching(d.screen), 1);
  assert.match(d.img.src, /^\/api\/browser\/stream/);
  const answer = d.notes.querySelector('input');
  answer.value = '작업 중';
  p.document.activeElement = d.url;
  d.url.value = 'typing';
  for (let i = 0; i < 100; i++) p.es.emit('browser.state', { ...tab, title: String(i) });
  assert.equal(d.notes.querySelector('input'), answer);
  assert.equal(answer.value, '작업 중');
  assert.equal(d.url.value, 'typing');
  d.ime.emit('compositionend', '가');
  await settle();
  assert.equal(p.count('/api/browser/input'), 1);
  p.tick(150); // clear the unrelated pane persistence timer
  d.ro.fn();
  p.hide(true);
  assert.equal(p.watching(d.screen), 0);
  assert.equal(d.streaming, false);
  assert.doesNotMatch(d.img.src, /stream/);
  assert.ok(![...p.timers.values()].some(t => t.ms === 150));
  p.hide(false);
  assert.equal(d.n, 2);
  d.img.onerror();
  p.hide(true); p.tick(2000);
  assert.equal(d.n, 2);
  p.hide(false);
  assert.equal(d.n, 3);
  state.control = false;
  await p.ctx.SideBrowser.refresh();
  assert.equal(d.notes.querySelector('input'), null);
  assert.ok(d.url.readOnly && d.ime.disabled);
  d.ime.emit('compositionend', '나');
  assert.equal(p.count('/api/browser/input'), 1);
  state.control = true;
  await p.ctx.SideBrowser.refresh();
  const fresh = sp.open('browser', { id: 'new-test' });
  p.es.emit('browser.state', { id: 'created', req: 'new-test', w: 400, h: 200 });
  assert.equal(fresh.data.n, 1);
  fresh.close();
  const chrome = sp.open('chrome');
  await settle();
  assert.equal(d.streaming, false);
  assert.equal(p.count('/api/browser/chrome-status'), 1);
  assert.equal(p.watching(p.document.documentElement), 1);
  p.hide(true); p.tick(2000);
  await settle();
  assert.equal(p.count('/api/browser/chrome-status'), 1);
  assert.equal(p.watching(p.document.documentElement), 0);
  p.hide(false);
  await settle();
  assert.equal(p.count('/api/browser/chrome-status'), 2);
  p.get('sidePanel').style.display = 'none'; // the style observer has not fired yet
  browser.activate();
  assert.ok(d.streaming);
  assert.equal(p.watching(p.document.documentElement), 0);
  chrome.close(); browser.close();
  assert.equal(p.watching(d.screen), 0);
  assert.deepEqual(p.errors, []);
});

test('cold terminals retain snapshot + deltas, reconnect, input, attention and final output', async () => {
  const terms = Array.from({ length: 12 }, (_, i) => ({
    id: 't' + i, kind: 'run', conv: i === 1 ? 'b' : 'a', status: 'running', input: true, cols: 100, rows: 30,
  }));
  let text = 'abc';
  const p = page(url => {
    if (url === '/api/terms') return { on: true, terms, canInput: true };
    if (url.startsWith('/api/term?id=')) return { ...terms.find(m => url.endsWith('=' + m.id)), text, seq: text.length };
    return { ok: true };
  });
  p.load('side-pane'); p.load('side-terminal');
  await settle();
  const sp = p.ctx.SidePane;
  assert.equal(sp.tabs().length, 12);
  assert.equal(p.terminals.length, 0);
  assert.equal(p.count('/api/term?id='), 12);
  p.es.emit('term.out', { id: 't0', data: 'cde', seq: 5 });
  p.es.emit('term.out', { id: 't0', data: 'e', seq: 5 });
  sp.show();
  await settle();
  const d = sp.active().data;
  assert.equal(p.terminals.length, 1);
  assert.equal(d.term.text, 'abcde');
  assert.equal(p.watching(d.ui.screen), 1);
  d.term.type('한'); d.term.type('글');
  d.ro.fn();
  p.hide(true);
  p.tick(8);
  await settle();
  assert.equal(p.calls.find(c => c.url === '/api/term/input').body.data, '한글');
  assert.equal(p.watching(d.ui.screen), 0);
  p.es.emit('term.out', { id: 't0', data: 'f', seq: 6 });
  assert.equal(d.term.text, 'abcde');
  p.hide(false);
  assert.equal(d.term.text, 'abcdef');
  text = 'after reconnect';
  const es = new Element('events');
  p.ctx.SideTerminal.listen(es, true);
  await settle();
  assert.equal(d.term.text, text);
  es.emit('term.ask', { id: 't1', message: 'input' });
  assert.equal(sp.waiting('b'), true);
  assert.equal(sp.active().data, d);
  p.ctx.state.sel = { root: 'b' };
  p.document.emit('agentchat:select');
  await settle();
  assert.equal(sp.waiting('b'), false);
  assert.equal(sp.active().data.ui.askText.textContent, 'input');
  assert.equal(p.watching(d.ui.screen), 0);
  assert.equal(p.terminals.length, 2);
  es.emit('term.out', { id: 't0', data: '!', seq: text.length + 1 });
  es.emit('term.close', { id: 't0' });
  p.ctx.state.sel = { root: 'a' };
  p.document.emit('agentchat:select');
  await settle();
  assert.equal(d.term.text, text + '!');
  assert.equal(d.term.options.disableStdin, true);
  sp.active().close();
  assert.equal(d.term.disposed, true);
  assert.deepEqual(p.errors, []);
});

test('identical context renders reuse the menu and hidden events refresh once', async () => {
  let percent = 40;
  const p = page(() => ({ root: 'a', resetTokens: 50, models: [{ agent: 'codex', used: percent, window: 100, percent }] }));
  p.load('context-usage');
  const cu = p.ctx.ctxUsage;
  cu.listen(p.es);
  cu.show();
  await settle();
  for (let i = 0; i < 100; i++) cu.show();
  assert.equal(p.get('ctxMenu').writes, 1);
  assert.equal(p.get('ctxPct').textContent, '40%');
  p.es.emit('ctx.usage'); p.hide(true);
  for (let i = 0; i < 100; i++) p.es.emit('job.done');
  p.tick(300);
  assert.equal(p.calls.length, 1);
  percent = 70;
  p.hide(false);
  await settle();
  assert.equal(p.calls.length, 2);
  assert.equal(p.get('ctxPct').textContent, '70%');
  assert.equal(p.get('ctxMenu').writes, 2);
  assert.ok(p.get('ctxBtn').classList.contains('hot'));
});

test('Gemini status pauses without losing a draft or submitting it', async () => {
  const p = page(() => ({ ok: true, state: 'ready', link: 'link' }));
  p.load('gemini-web');
  p.get('agGeminiWeb').onclick();
  await settle();
  p.get('gwQuestion').value = '초안';
  p.get('gwQuestion').oninput();
  p.hide(true);
  for (let i = 0; i < 5; i++) { p.tick(2000); await settle(); }
  assert.equal(p.calls.length, 1);
  assert.equal(p.timers.size, 0);
  p.hide(false);
  await settle();
  assert.equal(p.get('gwQuestion').value, '초안');
  assert.equal(p.get('gwSend').disabled, false);
  p.get('gwClose').onclick();
  p.hide(true); p.hide(false);
  assert.equal(p.timers.size, 0);
  assert.deepEqual(p.calls.map(c => c.body.op), ['status', 'status']);
});

test('unified interleaved pairs use the same highlights as split rows across pages', () => {
  const p = page();
  p.load('code-diff');
  const patch = '@@ -1,3 +1,3 @@\n' + '-a old\n+b NEW\n+z next\n-z was\n c\n'.repeat(99);
  const marks = split => {
    const host = new Element('host');
    p.ctx.WorkCodeDiff.paintPatch(host, patch, split);
    const more = host.querySelector('button');
    for (let n = 0; !more.hidden && n < 4; n++) more.onclick();
    assert.ok(more.hidden);
    return host.querySelectorAll('mark').map(m => m.textContent).sort();
  };
  const unified = marks(false);
  assert.equal(unified.length, 99 * 6);
  assert.deepEqual(unified, marks(true));
});

test('hidden file responses wait, closed files cannot render, and secrets require confirmation', async () => {
  let release;
  const p = page(() => new Promise(resolve => { release = resolve; }));
  p.load('side-pane');
  const sp = p.ctx.SidePane, first = sp.openFile('a.txt');
  await settle();
  p.hide(true);
  release({ ok: true, path: 'a.txt', name: 'a.txt', kind: 'text', text: 'abc' });
  await settle();
  assert.ok(!first.data.rendered);
  p.hide(false);
  assert.equal(first.data.rendered, 'source');
  const closed = sp.openFile('b.txt');
  await settle();
  closed.close();
  release({ ok: true, path: 'b.txt', name: 'b.txt', kind: 'text', text: 'xyz' });
  await settle();
  assert.ok(!closed.data.data);
  const secret = sp.openFile('secret.txt');
  await settle();
  release({ ok: false, secret: true, canReveal: true, path: 'secret.txt' });
  await settle();
  const confirm = secret.host.querySelector('.sp-pad').querySelector('button');
  p.ctx.askYes = async () => false;
  await confirm.onclick();
  assert.equal(p.count('/api/file?'), 3);
  p.ctx.askYes = async () => true;
  await confirm.onclick();
  assert.match(p.calls.at(-1).url, /reveal=1/);
  release({ ok: true, kind: 'text', path: 'secret.txt', text: 'test' });
  await settle();
  assert.equal(secret.data.rendered, 'source');
  assert.deepEqual(p.errors, []);
});

test('terminal reconnect during an outstanding snapshot merges only new output', async () => {
  const term = { id: 'run', conv: 'a', kind: 'run', status: 'running', input: true, cols: 100, rows: 30 };
  let release;
  const p = page(url => url === '/api/terms' ? { on: true, canInput: true, terms: [term] }
    : new Promise(resolve => { release = resolve; }));
  p.load('side-pane'); p.load('side-terminal');
  await settle();
  const es = new Element('events');
  p.ctx.SideTerminal.listen(es, true);
  await settle();
  release({ ...term, seq: 3, text: 'old' });
  await settle();
  assert.equal(p.count('/api/term?id='), 2);
  es.emit('term.out', { id: term.id, seq: 6, data: 'def' });
  release({ ...term, seq: 4, text: 'abcd' });
  await settle();
  p.ctx.SidePane.show();
  await settle();
  const d = p.ctx.SidePane.active().data;
  assert.equal(d.term.text, 'abcdef');
  p.hide(true);
  es.emit('term.out', { id: term.id, seq: 10, data: '\x1b[6n' });
  assert.equal(d.term.text, 'abcdef\x1b[6n');
  assert.equal(p.watching(d.ui.screen), 0);
  assert.deepEqual(p.errors, []);
});
