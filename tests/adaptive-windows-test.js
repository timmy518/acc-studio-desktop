'use strict';
// Exercise the compiled shell's scripts without a browser, profile or listener.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { render, strings } = require('../desktop/render');

function scripts(html) {
  return Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), match => match[1]);
}

test('the English shell keeps every label and leaves the native dictionary intact', () => {
  const en = render('en'), ko = render('ko');
  const [boot, logic] = scripts(en);
  const dict = JSON.parse(boot.match(/window\.__I18N_BOOT=(.*?);\n/)[1]).dict;
  assert.deepEqual(strings, require('../web/i18n/en.json'));
  assert.ok(Buffer.byteLength(JSON.stringify(dict)) < Buffer.byteLength(JSON.stringify(strings)) / 4);
  assert.deepEqual(JSON.parse(scripts(ko)[0].match(/window\.__I18N_BOOT=(.*?);\n/)[1]).dict, {});
  const labels = en.replace(/<(script|style)>[\s\S]*?<\/\1>/g, '')
    .matchAll(/>([^<>]+)<|(?:title|placeholder|aria-label|alt|data-tip|label|data-title)="([^"]+)"/g);
  const keys = [...labels].map(m => (m[1] || m[2]).replace(/\s+/g, ' ').trim()).filter(k => /[가-힣]/.test(k));
  for (const m of logic.matchAll(/\bT\(\s*(['"])(.*?)\1/g)) keys.push(m[2]);
  assert.ok(keys.length > 90);
  for (const key of keys) {
    assert.ok(strings[key], key);
    assert.equal(dict[key], strings[key], key);
  }
});

for (const lang of ['ko', 'en']) test(lang + ' progress only replaces the changed label', () => {
  const elements = new Map(), changes = [], messages = [];
  function element(id) {
    let text = '';
    return {
      classList: { toggle() {} }, append() {}, setAttribute() {},
      set textContent(value) { changes.push(id); text = value; },
      get textContent() { return text; },
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element(id));
    return elements.get(id);
  }
  const window = {
    document: { body: element(), documentElement: {}, getElementById: get, createElement: element,
      addEventListener() {}, querySelectorAll: () => [] },
    chrome: { webview: { addEventListener() {}, postMessage(msg) { messages.push(msg); } } },
    MutationObserver: class { observe() {} },
  };
  window.window = window;
  vm.runInNewContext(scripts(render(lang)).join('\n'), window);
  const updates = { enabled: true, automatic: true, installed: true, app: 'downloading', percent: 1 };
  const state = { panel: true, connected: true, own: true, updates };
  window.showDesktop(state);
  changes.length = 0;
  updates.percent = 2;
  window.showDesktop(state);
  assert.deepEqual(changes, ['appUpdate']);
  assert.ok(get('appUpdate').textContent.includes((lang === 'ko' ? '다운로드 중' : strings['다운로드 중 · {0}%'].split('{0}')[0])));
  assert.match(get('appUpdate').textContent, /2%/);
  Object.assign(updates, { app: 'ready', appVersion: '2.0.0', appKey: 'latest' });
  window.showDesktop(state);
  assert.equal(get('appAction').hidden, false);
  get('appAction').onclick();
  assert.equal(messages[0].action, 'updateApp');
  assert.equal(messages[0].updateKey, 'latest');
});
