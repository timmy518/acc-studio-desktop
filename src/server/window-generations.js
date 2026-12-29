'use strict';

// The public listener chooses one immutable HTML/asset set per request.
// Delayed imports carry its build even if another version arrived meanwhile.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { constants } = require('node:fs');
const { createWindowBundle, windowMarkup, PAGE_FILES } = require('./page-assets');

const pages = PAGE_FILES.map(file => 'web/' + file);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const api = '1'; // Bump on incompatible changes to the window/server protocol.
// Matching route names alone cannot prove a setting will be honored. Only
// the booted server can declare which optional controls it implements.
const supported = new Set();

function windowId(bytes) {
  return digest(JSON.stringify(pages.map(name => digest(bytes.get(name)))));
}

// chat.html and the dictionary are bundle inputs, never public asset routes.
const routes = new Set(PAGE_FILES.filter(file => /\.(js|css)$/.test(file)).map(file => '/' + file));

// The diff and terminal loaders request literal paths only when a pane opens.
// Reject a partial copy with a new dependency or an older, unversioned loader.
function compatibleScript(source) {
  if (!/["'\x60][\w./-]+\.(?:m?js|css)(?:[?#"'\x60])/.test(source)) return true;
  // Tokenize only potential loaders. A path in a comment or in UI text is
  // not a request. Do not evaluate candidate code on the host.
  const { tokenizer } = require('acorn');
  try {
    for (const token of tokenizer(source, { ecmaVersion: 'latest' })) {
      if (!['string', 'template'].includes(token.type.label) ||
          !/^[\w./-]+\.(?:m?js|css)(?:[?#].*)?$/.test(token.value)) continue;
      const quoteWidth = token.type.label === 'template' ? 1 : 0;
      const before = source.slice(0, token.start - quoteWidth);
      const after = source.slice(token.end + quoteWidth);
      const helper = /\bscript\(\s*$/.test(before);
      const direct = /^\s*\+\s*query\b/.test(after);
      const load = /(?:\b(?:src|href)\s*=|\b(?:import|loadScript|loadStyle|fetch)\s*\()\s*$/.test(before);
      if (!direct && !helper && !load) continue;
      const url = URL.parse(token.value, 'https://window.invalid/');
      if (!routes.has(url?.pathname) || !source.includes('accBuild') || !source.includes('?acc=')) return false;
      // xterm's script(src) adds the query in the shared helper.
      if (!direct && !(helper && /\.src\s*=\s*src\s*\+\s*query\b/.test(source))) return false;
    }
    return true;
  } catch { return false; }
}

function compatible(bytes) {
  const html = bytes.get('web/chat.html')?.toString('utf8') || '';
  const { body, urls, scripts } = windowMarkup(html);
  if (body?.get('data-acc-build') !== '{{ACC_BUILD}}' || body.get('data-acc-api') !== api) return false;
  const required = body.get('data-acc-requires');
  if (required !== undefined && !required.trim().split(/\s+/).every(name => supported.has(name))) return false;
  if (!urls.every(url => routes.has(url)) || !scripts.every(compatibleScript)) return false;
  return pages.every(name => !name.endsWith('.js') || compatibleScript(bytes.get(name)?.toString('utf8') || ''));
}

const directories = new Set(pages.flatMap(file => {
  const parts = file.split('/');
  return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join('/'));
}));

async function readFile(root, name) {
  const file = path.join(root, name);
  if (!(await fs.lstat(file)).isFile()) throw new Error('Expected a regular file: ' + name);
  return fs.readFile(file, { flag: constants.O_RDONLY | (constants.O_NOFOLLOW || 0) });
}

// Explicit window refresh never opens a server module. Even a partial copy of
// src/ or a broken lock file cannot block it. Version is informational only.
async function readWindow(root) {
  for (const name of directories) {
    if (!(await fs.lstat(path.join(root, name))).isDirectory()) throw new Error('Expected a directory: ' + name);
  }
  const bytes = new Map();
  for (let i = 0; i < pages.length; i += 6) {
    const names = pages.slice(i, i + 6);
    const files = await Promise.all(names.map(name => readFile(root, name)));
    names.forEach((name, n) => bytes.set(name, files[n]));
  }
  let version = null;
  try {
    const pkg = JSON.parse(await readFile(root, 'package.json'));
    if (typeof pkg.version === 'string' && /^\d+\.\d+\.\d+$/.test(pkg.version)) version = pkg.version;
  } catch { /* An unfinished package copy is independent of the window. */ }
  return { bytes, version, id: windowId(bytes) };
}

function createWindows(limit = 8) {
  // Bound memory even over weeks of small releases. An expired key is a 410,
  // never an answer from a different build. Unversioned clients get the latest.
  const retained = new Map();
  let current, generation = 0;
  function bundle(screen) {
    const build = digest(screen.assets.pageBuild() + '.' + (screen.server || '')).slice(0, 10);
    return retained.get(build) || createWindowBundle(screen.assets, build);
  }
  function remember(value) {
    retained.delete(value.build);
    retained.set(value.build, value);
    while (retained.size > limit) retained.delete(retained.keys().next().value);
    return value;
  }
  function select(screen) {
    const next = bundle(screen);
    if (!current || current.id !== screen.id) generation++;
    current = screen;
    return remember(next);
  }
  function windowFor(key) {
    const active = bundle(current);
    if (!retained.has(active.build)) remember(active); // Language change.
    return key == null ? active : retained.get(key);
  }
  return { bundle, select, windowFor, get current() { return current; }, get generation() { return generation; } };
}

module.exports = { createWindows, readWindow, compatible, windowId, pages };
