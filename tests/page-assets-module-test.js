'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createPageAssets } = require('../src/server/page-assets');

const files = [
  'chat-ui.css', 'chat-ui.js', 'context-usage.js', 'side-pane.css', 'side-pane.js',
  'side-browser.css', 'side-browser.js', 'gemini-web.js', 'code-diff.css', 'code-diff.js',
  'side-terminal.css', 'side-terminal.js', 'vendor/xterm/xterm.css',
  'vendor/xterm/xterm.js', 'vendor/xterm/addon-fit.js',
];

function fixture(t, lang = 'ko') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acc-page-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let stamp = 1700000000;
  const write = (name, text) => {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    stamp += 10;
    fs.utimesSync(file, stamp, stamp);
  };
  const state = { lang, choice: '' };
  const i18n = { current: () => state.lang, chosen: () => state.choice };
  for (const name of files) write(name, name);
  write('chat.html', 'head {{CHAT_HEADING}} title {{CHAT_TITLE}}');
  write('chat-ui.css', 'a{}:root{--fg:black}:root{--small:1}');
  const load = () => createPageAssets({ WEB_DIR: dir, i18n });
  return { dir, state, write, load };
}

function boot(script) {
  return JSON.parse(script.body.split('\n')[0].slice('window.__I18N_BOOT='.length, -1));
}

test('the build uses the exact page, script tag and asset bytes in serving order', t => {
  const { load, dir } = fixture(t);
  const { pageAssets, PAGE, i18nScript, pageBuild } = load();
  assert.match(PAGE, /^head ACC Studio/);
  assert.doesNotMatch(PAGE, /\{\{/);
  assert.deepEqual([...pageAssets.keys()], files.map(name => '/' + name));
  const digest = crypto.createHash('sha1').update(PAGE).update(i18nScript().etag);
  for (const name of files) {
    const asset = pageAssets.get('/' + name);
    const expected = fs.readFileSync(path.join(dir, name));
    assert.deepEqual(asset.body, expected);
    assert.equal(asset.type, name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8');
    digest.update(expected);
  }
  assert.equal(pageBuild(), digest.digest('hex').slice(0, 10));
});

test('theme and static assets stay with the server that read them', t => {
  const { write, load } = fixture(t);
  const first = load(), old = first.pageBuild();
  assert.equal(first.themeVars(), ':root{--fg:black}');
  write('chat-ui.css', 'body{}');
  write('chat.html', 'replacement');
  const second = load();
  assert.equal(second.themeVars(), '');
  assert.equal(second.PAGE, 'replacement');
  assert.notEqual(second.pageBuild(), old);
  first.invalidatePageBuild();
  assert.equal(first.pageBuild(), old);
  assert.equal(first.themeVars(), ':root{--fg:black}');
});

test('Korean uses source text and never needs a dictionary', t => {
  const { write, load } = fixture(t);
  write('i18n.js', 'runtime');
  write('i18n/ko.json', '{"하나":"other"}');
  const { i18nScript } = load(), script = i18nScript();
  assert.deepEqual(boot(script), { lang: 'ko', chosen: '', dict: null });
  assert.ok(script.body.endsWith('\nruntime'));
  assert.equal(script.etag, '"' + crypto.createHash('sha1').update(script.body).digest('hex').slice(0, 16) + '"');
  write('i18n/ko.json', '{}');
  assert.equal(i18nScript(), script);
});

test('an explicit language choice changes the script even if the displayed language is the same', t => {
  const { state, load } = fixture(t, 'en');
  const { i18nScript, invalidatePageBuild, pageBuild } = load();
  const old = pageBuild(), auto = i18nScript();
  state.choice = 'en';
  invalidatePageBuild();
  assert.equal(boot(i18nScript()).chosen, 'en');
  assert.notEqual(i18nScript().etag, auto.etag);
  assert.notEqual(pageBuild(), old);
  state.choice = '';
  invalidatePageBuild();
  assert.equal(pageBuild(), old);
});

test('a change of language replaces the dictionary and invalidates the page ID', t => {
  const { load, write, state } = fixture(t);
  write('i18n.js', 'runtime');
  write('i18n/en.json', '{"하나":"one"}');
  const page = load(), ko = page.pageBuild();
  state.lang = state.choice = 'en';
  page.invalidatePageBuild();
  assert.deepEqual(boot(page.i18nScript()), { lang: 'en', chosen: 'en', dict: { 하나: 'one' } });
  assert.notEqual(page.pageBuild(), ko);
  state.lang = state.choice = 'ko';
  page.invalidatePageBuild();
  assert.equal(boot(page.i18nScript()).dict, null);
});

test('runtime and dictionary file times refresh the script independently of the cached build', t => {
  const { write, load } = fixture(t, 'en');
  write('i18n.js', 'first');
  write('i18n/en.json', '{}');
  const page = load(), old = page.pageBuild(), first = page.i18nScript();
  assert.equal(page.i18nScript(), first);
  write('i18n/en.json', '{"a":"A"}');
  const second = page.i18nScript();
  assert.notEqual(second.etag, first.etag);
  assert.equal(boot(second).dict.a, 'A');
  write('i18n.js', 'second');
  assert.ok(page.i18nScript().body.endsWith('\nsecond'));
  assert.equal(page.pageBuild(), old);
  page.invalidatePageBuild();
  assert.notEqual(page.pageBuild(), old);
});

test('missing runtime, missing dictionary and malformed translations have usable fallbacks', t => {
  const { write, load } = fixture(t, 'en');
  const { i18nScript } = load();
  assert.match(i18nScript().body, /window\.T=function/);
  write('i18n.js', 'runtime');
  assert.deepEqual(boot(i18nScript()).dict, {});
  write('i18n/en.json', '{');
  assert.deepEqual(boot(i18nScript()).dict, {});
  write('i18n/en.json', '{"key":"value"}');
  assert.equal(boot(i18nScript()).dict.key, 'value');
});

test('a missing required asset stops startup', t => {
  const { dir, load } = fixture(t);
  fs.unlinkSync(path.join(dir, 'side-terminal.js'));
  assert.throws(load, { code: 'ENOENT' });
});
