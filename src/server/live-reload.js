'use strict';

// Trusted, installed application code only. This is a generation boundary, not
// a sandbox. No URL, module name or source text comes from the HTTP caller.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const i18n = require('./i18n');
const { T } = i18n;
const { createPageAssets, PAGE_FILES } = require('./page-assets');

const english = 'src/i18n/en.json';
const pages = PAGE_FILES.map(name => 'web/' + name);
const packages = ['package.json', 'package-lock.json'];
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sourceKey = id => 'src/server/' + id.slice(2).replace(/\.js$/, '') + '.js';

function sourceFiles(root, entries) {
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.(?:[cm]?js|json)$/.test(entry.name)) continue;
    files.push(path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'));
  }
  return [...files.sort(), ...pages, ...packages];
}

// Version numbers and npm scripts do not change the running host. Changed
// dependency declarations, the lock graph or a different Node target do.
function describe(bytes) {
  const hashes = new Map(), lfSources = new Map();
  let version = null;
  for (const [name, data] of bytes) {
    if (!packages.includes(name)) {
      hashes.set(name, hash(data));
      // Windows checkouts may use CRLF while a Git blob has LF. Preserve
      // exact build/disk identities. Only a verified desktop snapshot may
      // use this second digest to decide whether the host must restart.
      if (name.startsWith('src/') && data.includes('\r\n') && !data.includes(0)) {
        const text = data.toString('utf8');
        if (Buffer.from(text).equals(data)) lfSources.set(name, hash(text.replaceAll('\r\n', '\n')));
      }
      continue;
    }
    const pkg = JSON.parse(data);
    if (name === 'package.json') {
      if (!pkg.version || typeof pkg.version !== 'string') throw new Error(name);
      version = pkg.version;
      delete pkg.scripts;
    } else {
      const root = pkg.packages?.[''];
      if (version && [pkg.version, root?.version].some(v => v && v !== version)) {
        throw new Error('Package versions do not match');
      }
      if (root) delete root.version;
    }
    delete pkg.version;
    hashes.set(name, hash(JSON.stringify(pkg)));
  }
  const id = hash(JSON.stringify([version, ...hashes]));
  return { hashes, lfSources, version, id };
}

function atStartup(root) {
  const entries = fs.readdirSync(path.join(root, 'src'), { recursive: true, withFileTypes: true });
  const bytes = new Map();
  for (const name of sourceFiles(root, entries)) {
    const file = path.join(root, name);
    if (packages.includes(name) && !fs.existsSync(file)) continue; // standalone test servers
    bytes.set(name, fs.readFileSync(file));
  }
  return bytes;
}

// Keep serving approvals, events and sends even on a slow network drive.
async function readCandidate(root) {
  const entries = await fs.promises.readdir(path.join(root, 'src'), { recursive: true, withFileTypes: true });
  const files = sourceFiles(root, entries);
  const bytes = new Map();
  for (let i = 0; i < files.length; i += 8) {
    const batch = await Promise.all(files.slice(i, i + 8).map(async name => {
      try { return [name, await fs.promises.readFile(path.join(root, name))]; }
      catch (e) {
        if (e.code === 'ENOENT' && packages.includes(name)) return null;
        throw e;
      }
    }));
    for (const pair of batch) if (pair) bytes.set(...pair);
  }
  return bytes;
}

function assetsFor(root, bytes) {
  const WEB_DIR = path.join(root, 'web');
  const files = new Map(pages.map(name => [path.join(root, name), bytes.get(name)]));
  function snapshot(file, encoding) {
    const data = files.get(file);
    return encoding ? data.toString(encoding) : data;
  }
  return createPageAssets({ WEB_DIR, i18n, snapshot });
}

function translations(bytes) {
  const dict = {};
  for (const name of ['web/i18n/en.json', english]) {
    const data = JSON.parse(bytes.get(name));
    if (!data || Array.isArray(data) || typeof data !== 'object' ||
        Object.values(data).some(value => typeof value !== 'string')) throw new Error(name);
    Object.assign(dict, data);
  }
  return dict;
}

function validatePage(bytes) {
  for (const file of pages) {
    const source = bytes.get(file).toString('utf8');
    if (!source.trim()) throw new Error(file);
    if (file.endsWith('.js')) new vm.Script(source, { filename: file });
    if (file === 'web/chat.html') {
      const scripts = [...source.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
      if (!scripts.length || !source.includes('{{CHAT_TITLE}}')) throw new Error(file);
      for (const [, script] of scripts) new vm.Script(script, { filename: file });
    }
  }
}

// Compile the bytes we checked. Never clear require.cache or load a candidate
// from its path a second time. Imports outside this set stay with the host.
function privateLoader(root, bytes, allowed) {
  const compiled = new Map(), loaded = new Map();
  for (const name of allowed) {
    const filename = path.join(root, name);
    const fn = vm.compileFunction(bytes.get(name).toString('utf8'),
      ['exports', 'require', 'module', '__filename', '__dirname'], { filename });
    compiled.set(name, fn);
  }
  function load(id) {
    const name = id.startsWith('./') && sourceKey(id);
    if (!compiled.has(name)) return require(id);
    if (!loaded.has(name)) {
      const module = { exports: {} };
      loaded.set(name, module);
      const file = path.join(root, name);
      compiled.get(name).call(module.exports, module.exports, load, module, file, path.dirname(file));
    }
    return loaded.get(name).exports;
  }
  return load;
}

// A successful parse alone does not mean a factory still returns all the
// functions used later by a real turn. Remember the startup interface, not
// its closures or their state. Check the same calls before publishing.
function checkedLoader(load, contracts, initial) {
  function check(key, value) {
    if (initial) {
      contracts.set(key, Object.keys(value).filter(k => typeof value[k] === 'function'));
    } else {
      for (const name of contracts.get(key) || []) {
        if (typeof value?.[name] !== 'function') throw new Error(key + ' missing ' + name);
      }
    }
  }
  return id => {
    const exports = load(id);
    check(id, exports);
    const result = { ...exports };
    for (const [name, fn] of Object.entries(exports)) {
      if (!name.startsWith('create') || typeof fn !== 'function') continue;
      result[name] = (...args) => {
        const service = fn(...args);
        check(id + '.' + name, service);
        return service;
      };
    }
    return result;
  };
}

function createLiveReload({ APP_ROOT, buildGeneration, holdWork, isRestarting, read = readCandidate }) {
  const owners = new WeakMap();
  const allowed = new Set(), contracts = new Map();
  let active, applying = false;
  // A desktop host keeps verified generations outside the installer tree.
  // Once selected, a disk poll must never offer the old bundled files again.
  let managed = false, pendingRestart = null;
  // Stamp the document on delivery. Its first poll may reach a different
  // generation, and prices can change without any change in the HTML.
  const pageBuild = () => hash(active.handlers.assets.pageBuild() + '.' + (active.id || '')).slice(0, 10);
  const status = () => ({
    ok: true, pid: process.pid, generation: active.generation, version: active.version,
    build: active.id, enabled: !!active.id, applying,
  });
  const live = {
    status, apply: () => apply(), inspect, pageBuild,
    activateSnapshot: snapshot => apply(snapshot),
    get current() { return active.handlers; },
    handleRequest(req, res) { return active.handlers.handleRequest(req, res); },
    startJob(job) {
      const owner = active.handlers;
      owners.set(job, owner);
      return owner.startJob(job); // reserves the queue slot synchronously
    },
    finishJob(job, result) { return (owners.get(job) || active.handlers).finishJob(job, result); },
    handleLine(job, ...args) { return (owners.get(job) || active.handlers).handleLine(job, ...args); },
  };

  // Only the direct imports of buildGeneration are replaceable. All host
  // services have already been created exactly once and stay outside this list.
  let baseline, assets;
  try {
    const boot = atStartup(APP_ROOT);
    const dictionary = translations(boot);
    assets = assetsFor(APP_ROOT, boot);
    baseline = describe(boot);
    i18n.reload(dictionary);
  } catch (e) {
    // Optional translations and npm metadata were not required to boot.
    // Preserve that fallback, but never hot-swap against an unknown baseline.
    console.error('Live updates disabled:', e.message);
    assets = createPageAssets({ WEB_DIR: path.join(APP_ROOT, 'web'), i18n });
    baseline = { version: null, id: null };
  }
  function original(id) {
    allowed.add(sourceKey(id));
    return require(id);
  }
  const handlers = buildGeneration(checkedLoader(original, contracts, true), assets, live, true);
  active = { ...baseline, generation: 1, handlers };

  function failure(status, code, error) {
    return { status, body: { ok: false, code, error, generation: active.generation } };
  }

  // Poll just the installed manifest on local windows. A version change warrants
  // one compatibility check, shared between windows and never used to commit.
  let probe, rejected = null, staged;
  function needsRestart(candidate, snapshot = false) {
    const names = new Set([...baseline.hashes.keys(), ...candidate.hashes.keys()]);
    for (const name of names) {
      if (allowed.has(name) || name === english || pages.includes(name)) continue;
      const before = baseline.hashes.get(name), after = candidate.hashes.get(name);
      if (before === after) continue;
      if (snapshot && (baseline.lfSources.get(name) ?? before) === (candidate.lfSources.get(name) ?? after)) continue;
      return name;
    }
    return null;
  }
  async function inspect() {
    if (applying) return { ...status(), pending: null };
    if (managed) return { ...status(), pending: pendingRestart };
    if (!probe || Date.now() >= probe.expires) {
      const entry = { expires: Date.now() + 60000 };
      probe = entry;
      entry.result = (async () => {
        try {
          const pkg = JSON.parse(await fs.promises.readFile(path.join(APP_ROOT, 'package.json'), 'utf8'));
          if (!pkg.version || typeof pkg.version !== 'string') throw Error('package.json');
          if (pkg.version === active.version && !rejected) {
            if (probe === entry) staged = undefined;
            return null;
          }
          // A stable, already classified release can wait for a busy server
          // for hours. Avoid scanning the source tree on every manifest poll.
          if (staged?.version === pkg.version && Date.now() < staged.until) return staged.pending;
          if (!baseline.id) return { action: 'restart', version: pkg.version };
          const candidate = describe(await read(APP_ROOT));
          if (candidate.id === active.id) return null;
          const action = needsRestart(candidate) ? 'restart' :
            rejected?.id === candidate.id ? 'retry' : 'apply';
          const pending = { action, version: candidate.version };
          if (probe === entry && action !== 'retry') {
            staged = { version: candidate.version, until: Date.now() + 300000, pending };
          }
          return pending;
        } catch (err) {
          if (!active.version && err.code === 'ENOENT') return null;
          return { action: 'retry', version: null };
        }
      })();
    }
    const entry = probe, pending = await entry.result;
    return { ...status(), pending: entry === probe && !applying ? pending : null };
  }

  async function apply(snapshot) {
    if (managed && !snapshot) return failure(409, 'managed', T('독립 실행 서버는 데스크톱 설정 → 업데이트에서 확인하세요.'));
    if (!baseline.id) return failure(409, 'restart_required', T('서버 시작 시 파일을 확인할 수 없었습니다. 서버 로그를 확인한 뒤 다시 시작하세요.'));
    const busy = T('무중단 적용 또는 서버 재시작이 진행 중입니다. 잠시 뒤 다시 시도하세요.');
    if (applying || isRestarting()) return failure(409, 'busy', busy);
    applying = true;
    const release = holdWork(busy);
    let checkedId;
    try {
      // Only the in-process host can supply a snapshot. The HTTP entry point
      // above always discards its arguments. Publish exactly the checked bytes.
      const bytes = snapshot ? snapshot.bytes : await read(APP_ROOT);
      const candidate = describe(bytes);
      checkedId = candidate.id;
      if (snapshot && snapshot.version !== candidate.version) throw Error('Snapshot version mismatch');
      const name = snapshot?.restart || needsRestart(candidate, !!snapshot);
      if (name) {
        if (snapshot) {
          validatePage(bytes);
          translations(bytes);
          snapshot.commit();
          managed = true;
          pendingRestart = { action: 'restart', version: candidate.version };
          return { status: 200, body: { ...status(), applying: false, changed: false, pending: pendingRestart } };
        }
        rejected = { id: checkedId };
        return failure(409, 'restart_required', T('실행 중에 교체할 수 없는 파일이 바뀌었습니다({0}). 작업이 끝나면 서버를 다시 시작하세요.', name));
      }
      rejected = null;
      if (candidate.id === active.id) return { status: 200, body: { ...status(), applying: false, changed: false } };
      validatePage(bytes);
      const dictionary = translations(bytes);
      const load = privateLoader(APP_ROOT, bytes, allowed);
      // Reject overlapping copies. The commit below never awaits and never
      // rereads mutable files. Both HTTP and queue dispatch see one new owner.
      if (!snapshot && describe(await read(APP_ROOT)).id !== candidate.id) {
        rejected = { id: checkedId };
        return failure(409, 'files_changed', T('검사 중 파일이 바뀌었습니다. 복사가 끝난 뒤 다시 적용하세요.'));
      }
      const next = buildGeneration(checkedLoader(load, contracts, false), assetsFor(APP_ROOT, bytes), live, false);
      const generation = active.generation + 1;
      if (snapshot) {
        snapshot.commit();
        managed = true;
        pendingRestart = null;
      }
      i18n.reload(dictionary);
      active = { ...candidate, generation, handlers: next };
      return { status: 200, body: { ...status(), applying: false, changed: true } };
    } catch (error) {
      if (!snapshot) rejected = { id: checkedId };
      console.error('Live update rejected:', error.message);
      return failure(422, 'invalid_candidate', T('새 파일을 읽거나 검사하지 못해 기존 코드를 유지했습니다. 서버 로그를 확인하세요.'));
    } finally {
      probe = staged = undefined;
      applying = false;
      release();
    }
  }
  return live;
}

module.exports = { createLiveReload, readCandidate };
