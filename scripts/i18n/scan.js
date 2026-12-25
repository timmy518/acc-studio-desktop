#!/usr/bin/env node
'use strict';
/* Finds the Korean text the pages show and turns it into translation keys.

   node scripts/i18n/scan.js                 count what would be wrapped and what is left alone, per file
   node scripts/i18n/scan.js --write         wrap it in place (see below)
   node scripts/i18n/scan.js --keys out.json write every key (static HTML text included) with where it is used
   node scripts/i18n/scan.js --list skip     print what is left alone, with the reason (or: wrap, regex, attr-other)
   node scripts/i18n/scan.js <files...>      only these files (paths relative to the repo)

   Wrapping:
   - '한글'                      -> T('한글')
   - `한글 ${x}`                 -> T`한글 ${x}`                     key: 한글 {0}
   - '총 '+n+'개 · '+(a?'b':'c') -> T('총 {0}개 · {1}', n, (a?T('b'):T('c')))
     A run of a string concatenation that holds Korean becomes one key, values written {0}, {1}, ...
     Plain markup pieces ('<div class="x">') end a run, so keys stay sentence-sized.
   Strings that are compared, looked up or used as keys are left alone (--list skip shows them).
   Static HTML text and attributes are not rewritten: web/i18n.js translates them in the browser by the same
   key (whitespace collapsed). */
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

const ROOT = path.resolve(__dirname, '..', '..');
const HANGUL = /[ㄱ-ㆎ가-힣]/;
const PAGE_FILES = ['web/chat.html', 'web/versions.html', 'web/backup.html', 'web/cluster.html', 'web/chat-ui.js', 'web/code-diff.js', 'web/cluster-ui.js', 'web/context-usage.js', 'web/side-pane.js', 'web/side-terminal.js', 'web/side-browser.js', 'web/gemini-web.js'];
const ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'data-tip', 'label', 'data-title', 'value']);
// a string handed to one of these is compared or looked up, not shown
const LOGIC_METHODS = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'split', 'match', 'matchAll', 'search', 'test', 'has', 'get', 'delete', 'querySelector', 'querySelectorAll', 'closest', 'matches', 'getElementById', 'getItem', 'setItem', 'removeItem', 'localeCompare', 'getAttribute', 'hasAttribute']);
const FIRST_ARG_LOGIC = new Set(['replace', 'replaceAll', 'set', 'setAttribute']);
const MAX_VALUES = 12;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', rarr: '→', larr: '←', times: '×', ndash: '–', mdash: '—', bull: '•', copy: '©' };
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] ?? m));
const norm = s => s.replace(/\s+/g, ' ').trim();
const lineOf = (text, pos) => { let n = 1; for (let i = 0; i < pos && i < text.length; i++) if (text.charCodeAt(i) === 10) n++; return n; };

function htmlParts(text) {
  const scripts = [], statics = [];
  const re = /<!--[\s\S]*?-->|<(script|style|textarea)\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/\1\s*>|<\/?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let last = 0, m;
  const textChunk = (chunk, at) => { const t = norm(decode(chunk)); if (HANGUL.test(t)) statics.push({ kind: 'text', key: t, pos: at }); };
  const attrs = (src, at) => {
    const ar = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g; let a;
    while ((a = ar.exec(src))) {
      const name = a[1].toLowerCase(), val = a[3] ?? a[4] ?? a[5] ?? '';
      if (!HANGUL.test(val)) continue;
      statics.push({ kind: ATTRS.has(name) ? 'attr' : 'attr-other', attr: name, key: norm(decode(val)), pos: at });
    }
  };
  while ((m = re.exec(text))) {
    textChunk(text.slice(last, m.index), last);
    if (m[1]) {
      attrs(m[2] || '', m.index);
      const tag = m[1].toLowerCase();
      if (tag === 'script' && !/\bsrc\s*=/i.test(m[2] || '')) scripts.push({ start: m.index + m[0].indexOf('>') + 1, code: m[3] });
      if (tag === 'textarea') textChunk(m[3], m.index);
    } else if (m[4]) attrs(m[5] || '', m.index);
    last = re.lastIndex;
  }
  textChunk(text.slice(last), last);
  return { scripts, statics };
}

function walk(node, parent, visit) {
  if (!node || typeof node.type !== 'string') return;
  Object.defineProperty(node, '__parent', { value: parent, enumerable: false, configurable: true });
  visit(node);
  for (const k of Object.keys(node)) {
    if (k === 'loc' || k === 'start' || k === 'end') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') walk(c, node, visit); }
    else if (v && typeof v.type === 'string') walk(v, node, visit);
  }
}

const calleeName = c => !c ? '' : c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier' ? c.property.name : '';
const upParens = n => { let x = n; while (x.__parent && x.__parent.type === 'ParenthesizedExpression') x = x.__parent; return x; };
function classify(node0) {
  const node = upParens(node0), p = node.__parent;
  if (!p) return 'wrap';
  if (p.type === 'Property' && p.key === node && !p.computed) return 'skip:key';
  if (p.type === 'MemberExpression' && p.property === node) return 'skip:member';
  if (p.type === 'BinaryExpression' && ['===', '!==', '==', '!=', 'in'].includes(p.operator)) return 'skip:compare';
  if (p.type === 'SwitchCase' && p.test === node) return 'skip:case';
  if (p.type === 'TaggedTemplateExpression') return p.tag.type === 'Identifier' && p.tag.name === 'T' ? 'done' : 'skip:tagged';
  if (p.type === 'ImportDeclaration' || p.type === 'ExportAllDeclaration') return 'skip:module';
  if ((p.type === 'CallExpression' || p.type === 'NewExpression') && p.arguments.includes(node)) {
    const name = calleeName(p.callee), idx = p.arguments.indexOf(node);
    if (name === 'T') return 'done';
    if (name === 'RegExp') return 'skip:regexp';
    if (FIRST_ARG_LOGIC.has(name)) return idx === 0 ? 'skip:logic' : 'wrap';
    if (LOGIC_METHODS.has(name)) return 'skip:logic';
  }
  if (p.type === 'ArrayExpression') {
    const g = upParens(p).__parent;
    if (g && g.type === 'MemberExpression' && upParens(g.object) === upParens(p) && LOGIC_METHODS.has(calleeName(g))) return 'skip:logic-array';
  }
  return 'wrap';
}

const isStrLit = n => n && n.type === 'Literal' && typeof n.value === 'string';
const isPlainTpl = n => n && n.type === 'TemplateLiteral' && n.expressions.length === 0;
const textOf = n => isStrLit(n) ? n.value : isPlainTpl(n) ? (n.quasis[0].value.cooked ?? n.quasis[0].value.raw) : null;
const LS = String.fromCharCode(8232), PS = String.fromCharCode(8233);
function quote(s) {
  s = s.split(LS).join('\\' + 'u2028').split(PS).join('\\' + 'u2029');
  const q = (s.match(/'/g) || []).length > (s.match(/"/g) || []).length ? '"' : "'";
  return q + s.replace(/\\/g, '\\\\').replace(q === "'" ? /'/g : /"/g, '\\' + q).replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + q;
}

// the operands of a left-leaning a + b + c chain (parenthesised groups stay one operand)
function spine(node) {
  const ops = [];
  let x = node;
  while (x.type === 'BinaryExpression' && x.operator === '+') { ops.unshift(x.right); x = x.left; }
  ops.unshift(x);
  return ops;
}
const kindOf = n => { const t = textOf(n); if (t === null) return 'E'; if (HANGUL.test(t)) return 'H'; return /[<>]/.test(t) ? 'M' : 'P'; };
// runs [a, b] of operand indexes that become one T(...) each
function runsOf(ops) {
  const kinds = ops.map(kindOf), runs = [];
  let i = 0;
  while (i < ops.length) {
    if (kinds[i] !== 'H') { i++; continue; }
    let a = i, b = i;
    const free = x => x >= 0 && !runs.some(r => r[1] >= x);
    if (free(a - 1) && kinds[a - 1] === 'E') a--;
    while (free(a - 1) && kinds[a - 1] === 'P') a--; // '「'+name+'」 …' keeps its opening mark
    let j = i + 1;
    while (j < ops.length) {
      if (kinds[j] === 'H') { b = j; j++; continue; }
      if (kinds[j] === 'M') break;
      let k = j; while (k < ops.length && (kinds[k] === 'E' || kinds[k] === 'P')) k++;
      if (k < ops.length && kinds[k] === 'H') { b = k; j = k + 1; continue; }
      break;
    }
    if (b + 1 < ops.length && kinds[b + 1] === 'E' && (b + 2 >= ops.length || kinds[b + 2] !== 'H')) b++;
    let values = 0; for (let x = a; x <= b; x++) if (kinds[x] === 'E') values++;
    if (values > MAX_VALUES) { runs.push(...[...Array(b - a + 1).keys()].map(x => x + a).filter(x => kinds[x] === 'H').map(x => [x, x])); }
    else runs.push([a, b]);
    i = b + 1;
  }
  return runs;
}

function jsUnits(code, offset) {
  const units = [], regexes = [], skipped = [], done = [];
  let ast;
  try { ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, preserveParens: true }); }
  catch (e) { throw new Error(`parse error at ${offset + (e.pos || 0)}: ${e.message}`); }
  const consumed = new Set();
  walk(ast, null, node => {
    if (node.type === 'BinaryExpression' && node.operator === '+' && !(node.__parent && node.__parent.type === 'BinaryExpression' && node.__parent.operator === '+' && node.__parent.left === node)) {
      const ops = spine(node);
      if (!ops.some(o => kindOf(o) === 'H')) return;
      const action = classify(node);
      const stringy = isStrLit(ops[0]) || ops[0].type === 'TemplateLiteral' || isStrLit(ops[1]) || ops[1].type === 'TemplateLiteral';
      if (action !== 'wrap') { for (const o of ops) if (kindOf(o) === 'H') { consumed.add(o); skipped.push({ key: textOf(o), start: offset + o.start, action }); } return; }
      if (!stringy) return; // a + b + '개' may add numbers first: leave the literals to be wrapped one by one
      for (const [a, b] of runsOf(ops)) {
        const part = ops.slice(a, b + 1);
        let key = '', values = [];
        for (const o of part) { const t = textOf(o); if (t === null) { key += `{${values.length}}`; values.push(o); } else key += t; consumed.add(o); }
        units.push({ kind: 'run', key, start: offset + part[0].start, end: offset + part[part.length - 1].end, values: values.map(v => ({ start: offset + v.start, end: offset + v.end })) });
      }
      return;
    }
    if (consumed.has(node)) return;
    if (isStrLit(node) && HANGUL.test(node.value)) {
      const action = classify(node);
      if (action === 'wrap') units.push({ kind: 'lit', key: node.value, start: offset + node.start, end: offset + node.end });
      else if (action === 'done') done.push({ key: node.value, start: offset + node.start });
      else skipped.push({ key: node.value, start: offset + node.start, action });
    } else if (node.type === 'Literal' && node.regex && HANGUL.test(node.regex.pattern)) {
      regexes.push({ key: node.raw, start: offset + node.start });
    } else if (node.type === 'TemplateLiteral' && node.quasis.some(q => HANGUL.test(q.value.cooked ?? q.value.raw))) {
      let key = '';
      node.quasis.forEach((q, i) => { key += q.value.cooked ?? q.value.raw; if (i < node.expressions.length) key += `{${i}}`; });
      const action = classify(node);
      if (action === 'wrap') units.push({ kind: 'tpl', key, start: offset + node.start, end: offset + node.end });
      else if (action === 'done') done.push({ key, start: offset + node.start });
      else skipped.push({ key, start: offset + node.start, action });
    }
  });
  return { units, regexes, skipped, done };
}

// the text of [start, end) with every unit inside it rewritten; units nest (a value of a run may hold more units)
function render(text, units, start, end, skip) {
  const inside = units.filter(u => u !== skip && u.start >= start && u.end <= end).sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '', pos = start;
  for (const u of inside) {
    if (u.start < pos) continue; // nested in one already written
    out += text.slice(pos, u.start);
    const pad = /[\w$]/.test(out.slice(-1) || text[u.start - 1] || '') ? ' ' : '';
    if (u.kind === 'lit') out += `${pad}T(${text.slice(u.start, u.end)})`;
    else if (u.kind === 'tpl') out += `${pad}T${render(text, units, u.start, u.end, u)}`;
    else out += `${pad}T(${quote(u.key)}${u.values.map(v => ', ' + render(text, units, v.start, v.end)).join('')})`;
    pos = u.end;
  }
  return out + text.slice(pos, end);
}

function scanFile(rel) {
  const file = path.join(ROOT, rel);
  const text = fs.readFileSync(file, 'utf8');
  const res = { rel, file, text, units: [], regexes: [], skipped: [], done: [], statics: [] };
  const add = r => { res.units.push(...r.units); res.regexes.push(...r.regexes); res.skipped.push(...r.skipped); res.done.push(...r.done); };
  if (rel.endsWith('.html')) {
    const parts = htmlParts(text);
    res.statics = parts.statics;
    for (const s of parts.scripts) add(jsUnits(s.code, s.start));
  } else add(jsUnits(text, 0));
  return res;
}

function main() {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const keysAt = args.includes('--keys') ? args[args.indexOf('--keys') + 1] : '';
  const listWhat = args.includes('--list') ? args[args.indexOf('--list') + 1] : '';
  const files = args.filter((a, i) => !a.startsWith('--') && !['--keys', '--list'].includes(args[i - 1]));
  const keys = new Map();
  const addKey = (key, where) => { if (!keys.has(key)) keys.set(key, []); const w = keys.get(key); if (w.length < 4) w.push(where); };
  const totals = {};
  for (const rel of files.length ? files : PAGE_FILES) {
    const r = scanFile(rel);
    const count = { units: r.units.length, done: r.done.length, skipped: r.skipped.length, regex: r.regexes.length, staticText: 0, staticAttr: 0 };
    for (const d of r.done) addKey(d.key, `${rel}:${lineOf(r.text, d.start)}`);
    for (const u of r.units) { addKey(u.key, `${rel}:${lineOf(r.text, u.start)}`); if (listWhat === 'wrap') console.log(`${rel}:${lineOf(r.text, u.start)} [${u.kind}] ${JSON.stringify(u.key).slice(0, 200)}`); }
    for (const s of r.skipped) if (listWhat === 'skip') console.log(`${rel}:${lineOf(r.text, s.start)} [${s.action}] ${JSON.stringify(s.key).slice(0, 160)}`);
    for (const s of r.regexes) if (listWhat === 'regex') console.log(`${rel}:${lineOf(r.text, s.start)} ${s.key}`);
    for (const s of r.statics) {
      if (s.kind === 'attr-other') { if (listWhat === 'attr-other') console.log(`${rel}:${lineOf(r.text, s.pos)} [${s.attr}] ${s.key.slice(0, 160)}`); continue; }
      count[s.kind === 'text' ? 'staticText' : 'staticAttr']++;
      addKey(s.key, `${rel}:${lineOf(r.text, s.pos)}`);
    }
    totals[rel] = count;
    if (write) {
      const next = render(r.text, r.units, 0, r.text.length);
      if (next !== r.text) fs.writeFileSync(r.file, next);
    }
  }
  const extra = path.join(__dirname, 'extra-keys.txt');
  if (fs.existsSync(extra)) for (const line of fs.readFileSync(extra, 'utf8').split(/\r?\n/)) if (line.trim() && !line.startsWith('#')) addKey(line.trim(), 'extra-keys.txt');
  if (keysAt) fs.writeFileSync(keysAt, JSON.stringify(Object.fromEntries(keys), null, 1));
  if (!listWhat) { console.log(JSON.stringify(totals)); console.log('unique keys', keys.size); }
}

if (require.main === module) main();
module.exports = { scanFile, htmlParts, jsUnits, render, norm, decode, HANGUL, PAGE_FILES };
