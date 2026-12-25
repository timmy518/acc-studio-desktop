'use strict';
// Multi-runtime policy, security, syntax, lint, and test gatekeeper for Nool / Cursor Origin style merges.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { rel, own, materialize } = require('../core/studio-tree');
const { parseJS } = require('../core/studio-merge');
const { findBin } = require('./studio-bins');
const { utf8 } = require('../../versions/version-inputs');

const run = promisify(execFile);
const quietEnv = () => Object.fromEntries(['SystemRoot', 'WINDIR', 'LANG', 'TZ', 'PATH', 'PATHEXT', 'TEMP', 'TMP'].filter(k => process.env[k]).map(k => [k, process.env[k]]));

// UTF-16 often contains NUL bytes. Without a BOM, look for a run of
// printable ASCII code units in one byte order (also in multilingual text).
function decodeUtf16(buf) {
  if (buf.length < 2) return null;
  const bom = buf.readUInt16LE(0);
  let encoding = bom === 0xfeff ? 'utf-16le' : bom === 0xfffe ? 'utf-16be' : null;
  if (!encoding) {
    if (!buf.includes(0)) return null;
    let le = 0, be = 0;
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const a = buf[i], b = buf[i + 1];
      le = !b && a >= 32 && a < 127 ? le + 1 : 0;
      be = !a && b >= 32 && b < 127 ? be + 1 : 0;
      if (le >= 8 || be >= 8) { encoding = le ? 'utf-16le' : 'utf-16be'; break; }
    }
  }
  return encoding ? new TextDecoder(encoding).decode(buf) : null;
}

const SECRET_PATTERNS = [
  { name: 'Private Key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'AWS Access Key', re: /\bAKIA[0-9A-Z]{16,20}\b/ },
  { name: 'GitHub Token', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: 'OpenAI/Anthropic Key', re: /\bsk-(?:ant-api\d\d-|proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ }
];

const PROTECTED_PATH_PATTERNS = [
  /(?:^|\/)(?:tests?|__tests__|spec)\//i,
  /(?:^|\/)(?:test|[^/]+\.(?:test|spec))\.[cm]?[jt]sx?$/i,
  /(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.(?:py|go))$/i,
  /(?:^|\/)(?:\.gitignore|work-context\.json|privacy-check\.js|package\.json|pytest\.ini|pyproject\.toml|tsconfig\.json)$/i,
  /(?:^|\/)\.github\/workflows\//i
];

function findProtectedChanges(oldFiles, newFiles, spec = {}) {
  const gates = (spec && spec.gates) || {};
  if (gates.allowAutoMergeProtected === true) return [];
  const custom = Array.isArray(gates.protectedPaths) ? gates.protectedPaths : [];
  const oldMap = oldFiles || {};
  const newMap = newFiles || {};
  const changed = [...new Set([...Object.keys(oldMap), ...Object.keys(newMap)])]
    .filter(k => own(oldMap, k) !== own(newMap, k));
  return changed.filter(name =>
    custom.some(p => p === name || name.startsWith(p + '/')) ||
    PROTECTED_PATH_PATTERNS.some(re => re.test(name))
  );
}

const ALLOWED_CMD_BINS = new Set(['node', 'npm', 'npx', 'python', 'py', 'pytest', 'git', 'jj', 'dolt', 'cargo', 'go', 'ruff', 'eslint', 'tsc', 'lean']);

function parseCommand(spec) {
  if (Array.isArray(spec)) {
    if (!spec.length || spec.some(x => typeof x !== 'string' || /[\0\r\n]/.test(x))) throw Error('게이트 명령 배열 형식이 잘못되었습니다.');
    return { bin: spec[0], args: spec.slice(1), label: spec.join(' ') };
  }
  if (typeof spec !== 'string' || !spec.trim()) throw Error('게이트 명령 문자열을 입력하세요.');
  // Simple safe tokenizer (no shell meta-execution)
  if (/[\0\r\n;&|`$<>]/.test(spec)) throw Error('게이트 명령에 셸 제어 문자를 넣을 수 없습니다: ' + spec);
  const parts = spec.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map(s => s.replace(/^['"]|['"]$/g, '')) || [];
  if (!parts.length) throw Error('빈 게이트 명령입니다.');
  return { bin: parts[0], args: parts.slice(1), label: spec };
}

async function check(v, base, tree, spec) {
  const steps = [];
  const gates = spec.gates || {};
  const old = base.files, files = tree.files;
  const changed = [...new Set([...Object.keys(old), ...Object.keys(files)])].filter(k => own(old, k) !== own(files, k));
  let folder;
  const ensureFolder = () => {
    if (!folder) {
      folder = fs.mkdtempSync(path.join(os.tmpdir(), 'work-gate-'));
      materialize(v, files, folder);
    }
    return folder;
  };
  try {
    const pyChanged = [];
    for (const name of changed) {
      rel(name);
      if ((gates.deny || []).some(f => f === name || name.startsWith(f + '/'))) throw Error('보호 경로 정책 · ' + name);
      if (!own(files, name)) continue;
      const raw = v.object(files[name]);
      const wide = decodeUtf16(raw);
      const binary = wide === null && raw.subarray(0, 8192).includes(0);
      const text = wide ?? (!binary && raw.length <= 2 * 1024 * 1024 ? utf8(raw) : null);
      // The secret scan reads every text file, also over 2 MiB and also one that is not valid UTF-8 (a key in a big log is still a key)
      if (!binary && gates.securityScan !== false) {
        const scan = text !== null ? text : raw.toString('utf8');
        for (const p of SECRET_PATTERNS) {
          if (p.re.test(scan)) throw Error(`보안 정책 위반(${p.name} 노출 의심) · ${name}`);
        }
      }
      if (/\.py$/i.test(name)) pyChanged.push(name);
      if (!/\.(?:[cm]?js|json)$/i.test(name)) continue;
      const cleanText = (text ?? raw.toString('utf8')).replace(/^\uFEFF/, '');
      try {
        if (name.endsWith('.table.json')) require('../db/studio-tables').validate(JSON.parse(cleanText));
        else if (/\.json$/i.test(name)) JSON.parse(cleanText);
        else parseJS(cleanText);
      } catch (e) { throw Error(name + ' · ' + e.message); }
      if (gates.trailingWhitespace && /[ \t]+$/m.test(cleanText)) throw Error('줄 끝 공백 · ' + name);
    }
    steps.push({ name: '경로·보안·구문 검사', ok: true, files: changed.length });

    // Python syntax check if .py files changed and python is available
    if (pyChanged.length) {
      const py = findBin('python') || findBin('py');
      if (py) {
        const dir = ensureFolder();
        try {
          await run(py, ['-m', 'py_compile', ...pyChanged.map(n => path.join(dir, ...n.split('/')))], {
            cwd: dir, env: quietEnv(), timeout: 15000, windowsHide: true, maxBuffer: 1024 * 1024
          });
          steps.push({ name: 'Python 구문 검사', ok: true, files: pyChanged.length });
        } catch (e) {
          steps.push({ name: 'Python 구문 검사', ok: false, output: (e.stderr || e.stdout || e.message).slice(-4000) });
          throw Error('Python 구문 오류');
        }
      }
    }

    const customCommands = Array.isArray(gates.commands) ? gates.commands : [];
    const tests = gates.tests?.length ? gates.tests : [...new Set([...Object.keys(old), ...Object.keys(files)])].filter(n => /(?:^|\/)(?:test|[^/]+\.(?:test|spec))\.[cm]?js$/.test(n));
    if (!tests.length && !customCommands.length && gates.allowNoTests !== true) {
      throw Error('필수 테스트가 없습니다. 테스트를 추가하거나 구성에서 테스트 없는 병합을 허용하세요.');
    }

    if (tests.length) {
      if (tests.some(n => !own(files, n))) throw Error('필수 테스트 파일이 사라졌습니다.');
      const dir = ensureFolder();
      async function test(label) {
        const paths = tests.map(n => path.join(dir, ...rel(n).split('/')));
        try {
          const env = quietEnv(), start = Date.now(), logs = [];
          for (const file of paths) {
            const remaining = 30000 - (Date.now() - start);
            if (remaining <= 0) throw Error('테스트 시간 초과');
            const args = ['--permission', '--allow-fs-read=' + dir, file];
            const r = await run(process.execPath, args, { cwd: dir, env, timeout: remaining, windowsHide: true, maxBuffer: 1024 * 1024 });
            if (/(?:^|\n)(?:#|ℹ) pass 0\s*(?:\n|$)/m.test(r.stdout)) throw Error('실행된 테스트가 없습니다.');
            logs.push(r.stdout.slice(-4000));
          }
          steps.push({ name: label, ok: true, tests, output: logs.join('\n').slice(-4000) });
        } catch (e) {
          steps.push({ name: label, ok: false, tests, output: (e.stdout || e.stderr || e.message).slice(-4000) });
          throw Error('테스트 통과 실패');
        }
      }
      await test('병합 후보 테스트');
      const pinned = tests.filter(n => own(old, n) && old[n] !== files[n]);
      if (pinned.length) {
        for (const n of pinned) fs.writeFileSync(path.join(dir, ...n.split('/')), v.object(old[n]));
        await test('기준 버전 테스트');
      }
    }

    // Multi-runtime custom test / lint commands (pytest, npm test, ruff, eslint, cargo, go, etc.)
    if (customCommands.length) {
      const dir = ensureFolder();
      const timeoutMs = Math.min(Math.max(Number(gates.commandTimeoutMs) || 60000, 3000), 300000);
      for (const rawCmd of customCommands) {
        const parsed = parseCommand(rawCmd);
        const baseBin = path.basename(parsed.bin).replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
        if (!ALLOWED_CMD_BINS.has(baseBin)) throw Error('허용되지 않은 게이트 실행기: ' + parsed.bin);
        const resolved = baseBin === 'node' ? process.execPath : findBin(baseBin);
        if (!resolved) throw Error('게이트 실행기를 찾을 수 없습니다: ' + baseBin);
        if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(resolved) &&
            parsed.args.some(arg => /[;&|`$<>^%!"()]/.test(arg))) {
          throw Error('게이트 명령에 셸 제어 문자를 넣을 수 없습니다.');
        }
        try {
          const r = await run(resolved, parsed.args, { cwd: dir, env: quietEnv(), timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
          steps.push({ name: '명령 게이트 · ' + parsed.label, ok: true, output: ((r.stdout || '') + '\n' + (r.stderr || '')).trim().slice(-4000) });
        } catch (e) {
          steps.push({ name: '명령 게이트 · ' + parsed.label, ok: false, output: ((e.stdout || '') + '\n' + (e.stderr || '') + '\n' + (e.message || '')).trim().slice(-4000) });
          throw Error('명령 게이트 실패 · ' + parsed.label);
        }
      }
    }

    return { ok: true, steps, tests: tests.length + customCommands.length };
  } catch (e) {
    return { ok: false, steps, error: e.message };
  } finally {
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  }
}

module.exports = { check, quietEnv, decodeUtf16, SECRET_PATTERNS, PROTECTED_PATH_PATTERNS, findProtectedChanges, ALLOWED_CMD_BINS };
