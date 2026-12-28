'use strict';
// No network or browser required. Exercise the page's card builder and
// replacement path with the small part of the DOM that they interact with.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = name => fs.readFileSync(path.join(__dirname, '../web', name), 'utf8').replace(/\r\n/g, '\n');
const html = read('chat.html');
function section(start, end) {
  const i = html.indexOf(start), j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i, start);
  return html.slice(i, j);
}
class Element extends EventTarget {
  children = [];
  dataset = {};
  parts = new Map();
  style = { contentVisibility: '', setProperty(k, v) { this[k] = v; } };
  appendChild(child) { this.children.push(child); }
  setAttribute(key, value) { this[key] = value; }
  get menuButton() { return this.querySelector('.meta').children.at(-1).querySelector('[data-menu]'); }
  get menu() { return this.querySelector('.meta').children.at(-1).querySelector('.menu'); }
  querySelector(key) {
    if (key === 'button[data-more]') return null;
    if (!this.parts.has(key)) this.parts.set(key, new Element());
    return this.parts.get(key);
  }
  querySelectorAll() { return []; }
  set innerHTML(text) { this.html = text; this.children = []; }
}

function fixture() {
  const list = new Element(), scroll = { scrollTop: 0 };
  const c = vm.createContext({
    document: { createElement: () => new Element(), querySelectorAll: () => [], addEventListener() {} },
    window: { addEventListener() {} },
    state: { entries: [], atBottom: true, f: {}, meta: { agy: false } },
    T: (s, ...args) => s.replace(/\{(\d+)\}/g, (_, i) => args[i]),
    $: id => id === '#list' ? list : scroll,
    entryKey: e => e.ts, pageRoot: id => id, passes: () => true, routeViewReady: () => true,
    kday: () => 'day', kst: ts => ts, markHits() {}, groupAnswers() {}, drawEnded() {}, scrollBottom() {},
    getComputedStyle: () => ({ contentVisibility: 'auto', paddingBlockStart: '10px',
      paddingBlockEnd: '10px', borderBlockStartWidth: '1px', borderBlockEndWidth: '1px' }),
  });
  vm.runInContext(read('chat-ui.js'), c);
  vm.runInContext(section('const NAME=', 'const state=') +
    section('function shortId(', 'function inSel(') +
    section('function putCard(', '// The header of the selected conversation') +
    section('function render(reason)', 'function append(newOnes)'), c);
  return { c, list, scroll };
}
const record = i => ({ ts: String(i).padStart(4, '0'), session_id: 's"><b>', role: 'assistant',
  agent: 'codex', summary: 'Text **' + i + '** <item>' });

test('all 400 messages and copy controls are ready before the first turn menu opens', () => {
  const { c, list } = fixture();
  c.state.entries = Array.from({ length: 400 }, (_, i) => record(i));
  c.render();
  const cards = list.children.slice(1); // one day heading
  assert.equal(cards.length, 400);
  for (const [i, card] of cards.entries()) {
    assert.equal(card._raw, record(i).summary);
    assert.ok(card.html.includes('Text <b>' + i + '</b> &lt;item&gt;'));
    assert.equal(card.querySelector('.meta').children[0].dataset.copy, '1');
    assert.equal(card.menu.children.length, 0);
    assert.equal(card.menu.html, undefined);
  }
  c.state.meta.agy = true;
  const card = cards[172];
  card.menuButton.dispatchEvent(new Event('click'));
  assert.match(card.menu.html, /data-review="claude"/);
  assert.doesNotMatch(card.menu.html, /data-review="antigravity"/);
  assert.match(card.menu.html, /data-pick="s&quot;&gt;&lt;b&gt;"/);
  const actions = [...card.menu.children];
  assert.ok(actions.length > 0);
  card.menuButton.dispatchEvent(new Event('click'));
  assert.equal(card.menu.children.length, actions.length);
  actions.forEach((button, i) => assert.equal(card.menu.children[i], button));
  assert.equal(cards[173].menu.html, undefined);
});

test('a late insert keeps fractional content sizes with the original records', () => {
  const { c, list, scroll } = fixture();
  c.state.entries = [record(1), record(3)];
  c.render();
  list.children[1].getBoundingClientRect = () => ({ height: 112.25 });
  list.children[2].getBoundingClientRect = () => ({ height: 75.75 });
  c.state.atBottom = false;
  scroll.scrollTop = 30;
  c.state.entries.splice(1, 0, record(2));
  c.render('refresh');
  assert.deepEqual(list.children.slice(1).map(e => e.style['--turn-height']), ['90.25px', undefined, '53.75px']);
  assert.equal(scroll.scrollTop, 30);
  c.state.atBottom = true;
  c.render();
  assert.ok(list.children.every(e => !e.style['--turn-height']));
});
