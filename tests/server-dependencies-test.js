'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const acorn = require('acorn');
const { CHECKED_MODULES } = require('../src/server/restart-guard');

const src = path.join(__dirname, '..', 'src');
const server = path.join(src, 'server');
const files = fs.readdirSync(server).filter(name => name.endsWith('.js'));
const entry = path.join(server, 'live-view.js');

test('each extracted server module is checked once before restarting', () => {
  assert.equal(new Set(CHECKED_MODULES).size, CHECKED_MODULES.length);
  assert.ok(!CHECKED_MODULES.includes('live-view.js')); // The entry is checked first, separately.
  for (const name of CHECKED_MODULES) assert.ok(files.includes(name), 'missing module ' + name);
  // Keep coverage independent of the list shared by the guard and its HTTP test.
  const required = new Set(['codex-models.js', 'browser-pane.js', 'chrome-channel.js', 'chrome-extension-zip.js']);
  for (const name of fs.readdirSync(__dirname)) {
    if (!name.endsWith('-module-test.js')) continue;
    const stem = name.slice(0, -'-module-test.js'.length);
    const file = [stem + '.js', stem + 's.js'].find(name => files.includes(name));
    assert.ok(file, 'no server module for ' + name);
    required.add(file);
  }
  for (const name of required) assert.ok(CHECKED_MODULES.includes(name), 'missing restart check for ' + name);
});

// Follow static relative paths without loading the server or starting any listeners.
function dependencies(file) {
  const source = fs.readFileSync(file, 'utf8');
  const options = { ecmaVersion: 'latest', allowHashBang: true };
  let tree;
  try { tree = acorn.parse(source, options); }
  catch { tree = acorn.parse(source, { ...options, sourceType: 'module' }); }
  const result = new Set();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    let arg;
    if (node.type === 'CallExpression' && node.callee.name === 'require') arg = node.arguments[0];
    if (['ImportDeclaration', 'ImportExpression', 'ExportAllDeclaration', 'ExportNamedDeclaration'].includes(node.type)) arg = node.source;
    const target = arg?.type === 'TemplateLiteral' && !arg.expressions.length ? arg.quasis[0].value.cooked : arg?.value;
    if (typeof target === 'string' && target.startsWith('.')) {
      const resolved = require.resolve(path.resolve(path.dirname(file), target));
      if (resolved.startsWith(src + path.sep) && resolved.endsWith('.js')) result.add(resolved);
    }
    for (const child of Object.values(node)) walk(child);
  }
  walk(tree);
  return result;
}

test('server modules never import the entry or depend on themselves through other source files', () => {
  const graph = new Map();
  for (const name of files) {
    const start = path.join(server, name);
    const seen = new Set();
    function visit(file, chain) {
      if (seen.has(file)) return;
      seen.add(file);
      if (!graph.has(file)) graph.set(file, dependencies(file));
      for (const next of graph.get(file)) {
        if (next === start || next === entry) {
          assert.fail([...chain, next].map(f => path.relative(src, f)).join(' -> '));
        }
        visit(next, [...chain, next]);
      }
    }
    visit(start, [start]);
  }
});
