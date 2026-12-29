'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createPageAssets, createWindowBundle, PAGE_FILES } = require('../src/server/page-assets');
const { compatible, createWindows, readWindow } = require('../src/server/window-generations');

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

test('window URLs and language stay bound to the supplied build', async t => {
  const { load, write, state } = fixture(t);
  const other = '<a href="/chat-ui.js">link</a><script src="https://example.org/chat-ui.js"></script><script src="/other.js"></script>';
  write('chat.html', '<body data-acc-build="{{ACC_BUILD}}"><link href="/chat-ui.css"><script src="/i18n.js"></script><script defer src="/chat-ui.js"></script>' + other);
  const assets = load(), build = '012345abcd';
  assert.throws(() => createWindowBundle(assets, 'bad'), TypeError);
  const bundle = createWindowBundle(assets, build);
  assert.equal(bundle.build, build);
  assert.equal(bundle.PAGE, '<body data-acc-build="012345abcd"><link href="/chat-ui.css?acc=012345abcd"><script src="/i18n.js?acc=012345abcd"></script><script defer src="/chat-ui.js?acc=012345abcd"></script>' + other);
  assert.ok(assets.PAGE.includes('{{ACC_BUILD}}'));
  const initial = assets.i18nScript();
  state.lang = 'en';
  assets.invalidatePageBuild();
  assert.notEqual(assets.i18nScript().etag, initial.etag);
  assert.equal(bundle.i18nScript().body, initial.body);

  async function request(send, headers = {}, method = 'GET') {
    const res = {
      writeHead(status, fields) { this.status = status; this.headers = fields; },
      end(body) { this.body = body; },
    };
    await send({ headers, method }, res);
    return res;
  }
  const page = await request(bundle.sendPage);
  assert.equal(page.body, bundle.PAGE);
  assert.equal(page.headers['Cache-Control'], 'no-store');
  const language = await request(bundle.sendLanguage);
  assert.equal(language.body, initial.body);
  assert.equal(language.headers.ETag, initial.etag);
  const asset = bundle.pageAssets.get('/chat-ui.js');
  const send = (req, res) => bundle.sendAsset(req, res, asset);
  const headers = { 'accept-encoding': 'gzip' };
  const response = await request(send, headers);
  assert.deepEqual(require('node:zlib').gunzipSync(response.body), asset.body);
  const head = await request(send, headers, 'HEAD');
  assert.deepEqual(head.headers, response.headers);
  assert.equal(head.body, undefined);
  assert.equal((await request(send, { ...headers, 'if-none-match': response.headers.ETag })).status, 304);
});

const markedBody = '<body data-acc-build="{{ACC_BUILD}}" data-acc-api="1">';

test('a window can only request assets served by this host', async () => {
  const { bytes } = await readWindow(path.join(__dirname, '..'));
  assert.ok(compatible(bytes));
  const setPage = html => bytes.set('web/chat.html', Buffer.from(html));
  const simple = markedBody + '{{CHAT_TITLE}}<script src="/chat-ui.js"></script><script>void 0</script>';
  setPage(simple + '<!-- <script src="/absent.js"></script> --><a href="/other.js"></a>');
  assert.ok(compatible(bytes));
  setPage(simple + '<script>/* import("/ignored.js") */ const label = "/example.js";</script>');
  assert.ok(compatible(bytes));
  for (const ref of [
    '<script defer src="/missing.js"></script>',
    "<LINK rel='stylesheet' href = './missing.css?v=1#section'>",
    '<script data-src="/chat-ui.js" SRC=unknown.js></script>',
    '<script src="/i18n/en.json"></script>', // dictionary input, not a public route
    '<link href="/chat.html">',
    '<script src="/vendor/xterm/new.js"></script>',
    '<script>import("/new.js")</script>',
    '<script>import("./future.js")</script>',
  ]) {
    setPage(simple + ref);
    assert.equal(compatible(bytes), false, ref);
  }
  setPage(simple.replace('api="1"', 'api="2"'));
  assert.equal(compatible(bytes), false);
  setPage(simple.replace(markedBody, '<body>'));
  assert.equal(compatible(bytes), false);
});

test('local URLs keep the selected build with relative paths, queries and fragments', t => {
  const { load, write } = fixture(t);
  const html = markedBody + "<LINK href = './chat-ui.css?v=1#style'><script defer SRC=chat-ui.js></script>";
  write('chat.html', html);
  assert.ok(compatible(new Map([['web/chat.html', Buffer.from(html)]])));
  const { PAGE } = createWindowBundle(load(), '012345abcd');
  assert.match(PAGE, /chat-ui\.css\?acc=012345abcd&amp;v=1#style/);
  assert.match(PAGE, /chat-ui\.js\?acc=012345abcd/);
});

test('a partial copy cannot leave old or unknown delayed diff and terminal assets', async () => {
  const { bytes } = await readWindow(path.join(__dirname, '..'));
  for (const [file, url] of [
    ['web/side-pane.js', '/code-diff.js'],
    ['web/side-terminal.js', '/vendor/xterm/addon-fit.js'],
  ]) {
    const original = bytes.get(file);
    const source = original.toString('utf8');
    bytes.set(file, Buffer.from(source.replace("'" + url + "'", "'/future.js'")));
    assert.equal(compatible(bytes), false, url);
    bytes.set(file, Buffer.from(source.replaceAll(' + query', '')));
    assert.equal(compatible(bytes), false, file);
    bytes.set(file, original);
  }
  assert.ok(compatible(bytes));
});

test('rollback rebuilds the old window in the current language and preserves keyed responses', t => {
  const { state, write, load } = fixture(t);
  const windows = createWindows();
  write('i18n.js', 'runtime');
  write('i18n/en.json', '{"one":"first"}');
  const first = { id: 'first', assets: load() };
  const initial = windows.select(first);
  write('chat.html', 'second');
  const second = { id: 'second', assets: load() };
  windows.select(second);
  state.lang = state.choice = 'en';
  second.assets.invalidatePageBuild();
  const english = windows.windowFor();
  const restored = windows.select(first);
  assert.notEqual(restored.build, initial.build);
  assert.deepEqual(boot(restored.i18nScript()), { lang: 'en', chosen: 'en', dict: { one: 'first' } });
  assert.equal(windows.windowFor(), restored);
  assert.equal(windows.windowFor(initial.build), initial);
  assert.equal(boot(initial.i18nScript()).lang, 'ko');
  assert.equal(windows.windowFor(english.build), english);
  state.choice = '';
  const auto = windows.windowFor();
  assert.notEqual(auto.build, restored.build);
  assert.equal(boot(auto.i18nScript()).chosen, '');
  assert.equal(boot(windows.windowFor(restored.build).i18nScript()).chosen, 'en');
});

test('reading a candidate refuses a symbolic link in place of a page file', async t => {
  const { dir, write } = fixture(t);
  for (const file of PAGE_FILES) write('web/' + file, file);
  const target = path.join(dir, 'web/chat-ui.js');
  try {
    fs.unlinkSync(target);
    fs.symlinkSync(path.join(dir, 'chat-ui.js'), target, 'file');
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    // Windows may forbid creating a file symlink. Keep a readable file and
    // exercise the same lstat result so following the file would fail the test.
    write('web/chat-ui.js', 'regular file');
    const promises = require('node:fs/promises');
    const stat = promises.lstat;
    t.mock.method(promises, 'lstat', async file => file === target
      ? { isFile: () => false, isSymbolicLink: () => true } : stat(file));
  }
  await assert.rejects(readWindow(dir), /web\/chat-ui\.js/);
});

test('a linked web directory cannot supply a window', async t => {
  const { dir, write } = fixture(t);
  write('linked/chat.html', 'candidate');
  fs.symlinkSync(path.join(dir, 'linked'), path.join(dir, 'web'), 'junction');
  await assert.rejects(readWindow(dir), /directory: web/);
});
