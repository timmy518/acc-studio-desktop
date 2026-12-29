'use strict';

// Trusted, installed application code only. This is a generation boundary, not
// a sandbox. No URL, module name or source text comes from the HTTP caller.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const i18n = require('./i18n');
const { T } = i18n;
const { createPageAssets } = require('./page-assets');
const { createWindows, readWindow, compatible, windowId, pages } = require('./window-generations');
const { createRouter } = require('./generation-router');
class UpdateError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const english = 'src/i18n/en.json';
const packages = ['package.json', 'package-lock.json'];
const support = ['bin', 'hooks', 'chrome-extension', 'web'];
const helper = name => !pages.includes(name) && support.some(dir => name.startsWith(dir + '/'));
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const sourceKey = id => 'src/server/' + id.slice(2).replace(/\.js$/, '') + '.js';

function sourceFiles(root, entries) {
  const files = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) throw new Error('Linked program file: ' + entry.name);
    if (!entry.isFile() || !/\.(?:[cm]?js|json|css|html|png|svg|wasm)$/i.test(entry.name)) continue;
    const name = path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (!pages.includes(name)) files.push(name);
  }
  return [...files.sort(), ...pages, ...packages];
}

// Version numbers and npm scripts do not change the running host. Changed
// dependency declarations, the lock graph or a different Node target do.
function describe(bytes) {
  const hashes = new Map(), lfSources = new Map();
  // Download workers finish out of order. A build ID and the lockfile
  // comparison must not depend on their completion order.
  const version = bytes.has('package.json') ? JSON.parse(bytes.get('package.json')).version : null;
  for (const name of [...bytes.keys()].sort()) {
    const data = bytes.get(name);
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
  const runtimeId = hash(JSON.stringify([version, ...[...hashes].filter(([name]) => !pages.includes(name))]));
  return { hashes, lfSources, version, id, runtimeId, windowId: windowId(bytes) };
}

function atStartup(root) {
  const entries = ['src', ...support].flatMap(dir => {
    const folder = path.join(root, dir);
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (!stat && dir !== 'src' && dir !== 'web') return [];
    if (!stat?.isDirectory()) throw new Error('Invalid program directory: ' + dir);
    return fs.readdirSync(folder, { recursive: true, withFileTypes: true });
  });
  const bytes = new Map();
  for (const name of sourceFiles(root, entries)) {
    const file = path.join(root, name);
    if (packages.includes(name) && !fs.existsSync(file)) continue; // standalone test servers
    if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular file: ' + name);
    bytes.set(name, fs.readFileSync(file));
  }
  return bytes;
}

// Keep serving approvals, events and sends even on a slow network drive.
async function readCandidate(root) {
  const entries = (await Promise.all(['src', ...support].map(async dir => {
    const folder = path.join(root, dir);
    let stat;
    try { stat = await fs.promises.lstat(folder); }
    catch (e) { if (dir !== 'src' && dir !== 'web' && e.code === 'ENOENT') return []; throw e; }
    if (!stat.isDirectory()) throw new Error('Invalid program directory: ' + dir);
    return fs.promises.readdir(folder, { recursive: true, withFileTypes: true });
  }))).flat();
  const files = sourceFiles(root, entries);
  const bytes = new Map();
  for (let i = 0; i < files.length; i += 8) {
    const batch = await Promise.all(files.slice(i, i + 8).map(async name => {
      try {
        const file = path.join(root, name);
        if (!(await fs.promises.lstat(file)).isFile()) throw new Error('Expected a regular file: ' + name);
        return [name, await fs.promises.readFile(file, { flag: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) })];
      }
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

function translations(bytes, names = ['web/i18n/en.json', english]) {
  const dict = {};
  for (const name of names) {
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

// The host calls the returned services after promotion, including from
// long-lived callbacks. A candidate must implement the initial interface.
function serviceContract(server) {
  const methods = obj => Object.keys(obj).filter(k => typeof obj[k] === 'function');
  const root = methods(server);
  const nested = Object.entries(server)
    .filter(([, value]) => value && typeof value === 'object')
    .map(([key, value]) => [key, methods(value)]);
  return next => {
    for (const key of root) {
      if (typeof next?.[key] !== 'function') throw Error('Missing handler: ' + key);
    }
    for (const [key, names] of nested) {
      if (!next?.[key]) throw Error('Missing service: ' + key);
      for (const name of names) {
        if (typeof next[key][name] !== 'function') throw Error('Missing service: ' + key + '.' + name);
      }
    }
  };
}

function createLiveReload({
  APP_ROOT, bootRoot = APP_ROOT, installable = true, buildGeneration, holdWork, isRestarting, rescueJob,
  read = readCandidate, readPage = readWindow, probe: testStandby,
}) {
  const allowed = new Set(), contracts = new Map();
  const windows = createWindows();
  const router = createRouter(() => active, failGeneration, rescueJob, () => windows.current);
  let active, applying = false, generation = 1;
  let managed = process.env.ACC_DESKTOP_UPDATES === '1' && !!process.env.ACC_DESKTOP_LANG;
  let pendingRestart = null;
  let poll, rejected = null, staged;
  let previous, screenTrial, pendingFailure, lastRollback;
  const pageBuild = () => windows.windowFor().build;
  const status = () => ({
    ok: true, pid: process.pid, generation, version: active.version,
    build: active.id, enabled: !!active.id, applying,
    draining: router.draining(), windowGeneration: windows.generation,
    ...(managed && { managed: true }),
    windowVersion: windows.current.version,
    ...(lastRollback && { rollback: lastRollback }),
  });
  const live = {
    status, apply: () => apply(), applyWindow: () => apply(null, null, true),
    installRelease: prepare => apply(prepare), inspect, pageBuild,
    activateSnapshot: snapshot => apply(null, snapshot),
    get current() { return active.handlers; },
    get windowAssets() { return windows.current.assets; },
    windowFor: windows.windowFor,
    ...router.dispatch,
  };

  // Initialize persistent resources only in the host. Discover the server
  // factories once. A candidate cannot expand its own replacement boundary.
  let baseline, assets, dictionary;
  try {
    const boot = atStartup(bootRoot);
    dictionary = translations(boot);
    assets = assetsFor(APP_ROOT, boot);
    baseline = describe(boot);
    i18n.reload(dictionary);
  } catch (e) {
    console.error('Live updates disabled:', e.message);
    assets = createPageAssets({ WEB_DIR: path.join(APP_ROOT, 'web'), i18n });
    baseline = { version: null, id: null };
  }
  function original(id) {
    if (id.startsWith('./')) allowed.add(sourceKey(id));
    return require(id);
  }
  const handlers = buildGeneration(checkedLoader(original, contracts, true), assets, live, true,
    baseline.hashes && (name => baseline.hashes.get(name)));
  const verifyServices = serviceContract(handlers);
  active = { ...baseline, handlers, dictionary };
  windows.select({ assets, server: active.id, id: baseline.windowId, version: baseline.version });

  function failure(status, code, error, extra) {
    return { status, body: { ok: false, code, error, generation, ...extra } };
  }
  function success(changed, pending = null) {
    return { status: 200, body: { ...status(), applying: false, changed, pending } };
  }

  function needsRestart(candidate, snapshot = false) {
    const names = new Set([...baseline.hashes.keys(), ...candidate.hashes.keys()]);
    for (const name of names) {
      if (allowed.has(name) || name === english || pages.includes(name)) continue;
      const before = baseline.hashes.get(name), after = candidate.hashes.get(name);
      if (before === after) continue;
      // Older desktop supervisors verify non-engine paths themselves and
      // send only page and src/ bytes. Their restart flag is authoritative.
      if (snapshot && helper(name) && !candidate.hashes.has(name)) continue;
      if (snapshot && (baseline.lfSources.get(name) ?? before) === (candidate.lfSources.get(name) ?? after)) continue;
      return name;
    }
    return null;
  }
  function canSplit(bytes, id) {
    return windows.current.id !== id && compatible(bytes);
  }
  function actionFor(bytes, candidate) {
    if (candidate.runtimeId === active.runtimeId && candidate.windowId === windows.current.id) return null;
    const action = needsRestart(candidate)
      ? canSplit(bytes, candidate.windowId) ? 'window' : 'restart'
      : (rejected?.id === candidate.id || !compatible(bytes)) ? 'retry' : 'apply';
    return { action, version: candidate.version };
  }

  // A poll is advisory only. It can never publish a previously read candidate.
  async function inspect() {
    if (applying) return { ...status(), pending: null };
    if (managed) return { ...status(), pending: pendingRestart };
    if (!poll || Date.now() >= poll.expires) {
      const entry = { expires: Date.now() + 60000 };
      poll = entry;
      entry.result = (async () => {
        try {
          const pkg = JSON.parse(await fs.promises.readFile(path.join(APP_ROOT, 'package.json'), 'utf8'));
          if (!pkg.version || typeof pkg.version !== 'string') throw Error('package.json');
          if (pkg.version === active.version && !rejected && windows.current.id === active.windowId) {
            if (poll === entry) staged = undefined;
            return null;
          }
          if (staged?.version === pkg.version && Date.now() < staged.until) return staged.pending;
          if (!baseline.id) return { action: 'restart', version: pkg.version };
          const bytes = await read(APP_ROOT);
          const candidate = describe(bytes);
          const pending = actionFor(bytes, candidate);
          if (poll === entry && pending?.action !== 'retry') {
            staged = { version: candidate.version, until: Date.now() + 300000, pending };
          }
          return pending;
        } catch (err) {
          if (!active.version && err.code === 'ENOENT') return null;
          return { action: 'retry', version: null };
        }
      })();
    }
    const entry = poll, pending = await entry.result;
    return { ...status(), pending: entry === poll && !applying ? pending : null };
  }

  async function check(server, screen) {
    const bundle = windows.bundle(screen);
    if (testStandby) await testStandby((req, res) => server.handleRequest(req, res, bundle));
  }

  // Keep just one rollback point. Old turns hold their actual owners, so
  // replacing this point never cancels those turns. Never retry a request.
  function failGeneration(failed, screen) {
    if (active !== failed || (screen && screen !== windows.current)) return;
    const uiOnly = screen && screenTrial?.next === screen;
    if (!uiOnly && !previous) return;
    if (applying) {
      // A server fault takes precedence over a simultaneous page fault.
      if (!pendingFailure || !uiOnly) pendingFailure = { failed, screen };
      return;
    }
    clearTimeout(screenTrial?.timer);
    if (uiOnly) {
      windows.select(screenTrial.before);
      screenTrial = null;
      poll = staged = undefined;
      lastRollback = { version: screen.version, generation, window: true, recovery: false };
      return;
    }
    screenTrial = null;
    const good = previous;
    previous = undefined;
    clearTimeout(good.timer);
    applying = true;
    const release = holdWork(T('무중단 적용 또는 서버 재시작이 진행 중입니다. 잠시 뒤 다시 시도하세요.'));
    generation++;
    active = good.active;
    i18n.reload(active.dictionary);
    windows.select(good.screen);
    rejected = { id: failed.id };
    // A newer boot snapshot can already be selected. Rolling back the
    // running handlers must not misreport that snapshot as a failed update.
    const newerBoot = pendingRestart?.action === 'restart';
    lastRollback = { version: failed.version, generation, recovery: managed && !good.undo && !newerBoot };
    if (managed && !newerBoot) pendingRestart = { action: 'retry', version: failed.version };
    // A verified installer has a compare-before-write undo operation. A
    // manual file copy has no journal and must never be overwritten here.
    Promise.resolve().then(() => good.undo?.()).catch(() => {
      lastRollback.recovery = true;
      console.error('Live update: disk recovery failed');
    }).finally(() => {
      poll = staged = undefined;
      applying = false;
      release();
    });
  }

  function publishWindow(screen) {
    clearTimeout(screenTrial?.timer);
    const trial = { before: windows.current, next: screen };
    windows.select(screen);
    screenTrial = trial;
    if (lastRollback?.window) lastRollback = null;
    if (!testStandby) return;
    const owner = active;
    trial.timer = setTimeout(() => {
      if (screenTrial !== trial) return;
      check(owner.handlers, screen).catch(() => {
        if (screenTrial === trial) failGeneration(owner, screen);
      });
    }, 1000);
    trial.timer.unref?.();
  }

  function publish(next, screen, undo) {
    clearTimeout(screenTrial?.timer);
    screenTrial = null;
    clearTimeout(previous?.timer);
    previous = { active, screen: windows.current, undo };
    generation++;
    active = next;
    i18n.reload(next.dictionary);
    windows.select(screen);
    rejected = lastRollback = null;
    // Probe again through the published handler. A stale failure must never
    // roll back a later promotion or the wrong window.
    if (testStandby) {
      previous.timer = setTimeout(() => {
        if (active !== next || windows.current !== screen) return;
        check(next.handlers, screen).catch(() => {
          if (windows.current === screen) failGeneration(next);
        });
      }, 1000);
      previous.timer.unref?.();
    }
  }

  const changedFiles = () => new UpdateError('files_changed',
    T('검사 중 파일이 바뀌었습니다. 복사가 끝난 뒤 다시 적용하세요.'));

  function ensureHealthy() {
    if (pendingFailure) throw new UpdateError('busy',
      T('무중단 적용 또는 서버 재시작이 진행 중입니다. 잠시 뒤 다시 시도하세요.'));
  }

  async function applyPage() {
    const { bytes, version, id } = await readPage(APP_ROOT);
    if (!compatible(bytes)) return failure(409, 'window_incompatible',
      T('새 화면이 실행 중인 서버와 호환되지 않아 기존 화면을 유지했습니다.'));
    validatePage(bytes);
    translations(bytes, ['web/i18n/en.json']);
    const changed = windows.current.id !== id;
    const screen = { id, assets: assetsFor(APP_ROOT, bytes), version, server: active.id };
    if (changed) await check(active.handlers, screen);
    const again = await readPage(APP_ROOT);
    if (again.id !== id || again.version !== version) throw changedFiles();
    ensureHealthy();
    const pending = staged?.pending || rejected?.pending;
    if (changed) publishWindow(screen);
    // Never turn a partial install into a successful server upgrade.
    return success(changed, pending?.action === 'window' ? { action: 'restart', version: pending.version } : pending);
  }

  async function apply(prepare, snapshot, windowOnly = false) {
    if (managed && !snapshot) return failure(409, 'managed', T('독립 실행 서버는 데스크톱 설정 → 업데이트에서 확인하세요.'));
    if (prepare && !installable) return failure(409, 'read_only',
      T('기동 파일 사본을 만들지 못해 설치를 중단했습니다. 설치 폴더의 쓰기 권한과 남은 공간을 확인하세요.'));
    if (!baseline.id) return failure(409, 'restart_required', T('서버 시작 시 파일을 확인할 수 없었습니다. 서버 로그를 확인한 뒤 다시 시작하세요.'));
    const busy = T('무중단 적용 또는 서버 재시작이 진행 중입니다. 잠시 뒤 다시 시도하세요.');
    if (applying || isRestarting()) return failure(409, 'busy', busy);
    applying = true;
    const release = holdWork(busy);
    let checkedId, transaction;
    try {
      if (windowOnly) return await applyPage();
      if (prepare) {
        const unchanged = async () => {
          const local = describe(await read(APP_ROOT));
          if (local.runtimeId !== active.runtimeId || local.windowId !== windows.current.id) {
            throw new UpdateError('modified', T('설치 파일과 실행 중인 코드가 다릅니다. 로컬 변경 사항을 먼저 확인하세요.'));
          }
        };
        await unchanged();
        const plan = await prepare();
        await unchanged();
        ensureHealthy();
        transaction = plan;
        await transaction.write();
      }
      const bytes = snapshot ? snapshot.bytes : await read(APP_ROOT);
      if (transaction) transaction.verify(bytes);
      const candidate = describe(bytes);
      checkedId = candidate.id;
      if (snapshot && snapshot.version !== candidate.version) throw Error('Snapshot version mismatch');
      if (transaction && transaction.version !== candidate.version) throw Error('Installed release version mismatch');

      ensureHealthy();
      // A legacy desktop supervisor can commit its boot slot but cannot
      // restore it after a live fault. Leave both code and UI on this boot
      // and use that supervisor's normal startup recovery instead.
      const legacy = snapshot && typeof snapshot.rollback !== 'function' &&
        (candidate.id !== active.id || candidate.windowId !== windows.current.id);
      const name = legacy || snapshot?.restart || transaction?.restart || needsRestart(candidate, !!snapshot);
      if (name) {
        const pending = {
          action: !snapshot && canSplit(bytes, candidate.windowId) ? 'window' : 'restart',
          version: candidate.version,
        };
        if (!snapshot && !transaction) {
          rejected = { id: checkedId, pending };
          return failure(409, 'restart_required', pending.action === 'window'
            ? T('서버를 다시 시작해야 하는 변경이 있습니다. 호환되는 화면은 먼저 적용할 수 있습니다.')
            : T('실행 중에 교체할 수 없는 파일이 바뀌었습니다({0}). 작업이 끝나면 서버를 다시 시작하세요.', name), { pending });
        }
        validatePage(bytes);
        translations(bytes);
        if (snapshot) {
          // The desktop supervisor is the only authority for boot selection.
          // Its verified snapshot can carry an independent, compatible window.
          let screen;
          if (!legacy && canSplit(bytes, candidate.windowId)) {
            screen = { id: candidate.windowId, assets: assetsFor(APP_ROOT, bytes),
              version: candidate.version, server: active.id };
            await check(active.handlers, screen);
          }
          ensureHealthy();
          snapshot.commit();
          if (screen) publishWindow(screen);
          managed = true;
          pendingRestart = pending;
        } else {
          if (describe(await read(APP_ROOT)).id !== candidate.id) throw changedFiles();
          ensureHealthy();
          rejected = { id: checkedId, pending };
        }
        // A newer verified installation now owns the next boot. A late
        // fault in this serving generation may restore memory only.
        if (previous) previous.undo = null;
        return success(false, pending);
      }

      if (!compatible(bytes)) throw new UpdateError('window_incompatible',
        T('새 화면이 실행 중인 서버와 호환되지 않아 기존 화면을 유지했습니다.'));
      const identical = (candidate.id === active.id || (!snapshot && !transaction && candidate.runtimeId === active.runtimeId)) &&
        candidate.windowId === windows.current.id;
      if (identical) {
        if (snapshot && pendingRestart) {
          snapshot.commit();
          managed = true;
          pendingRestart = null;
        }
        rejected = null;
        return success(false);
      }
      validatePage(bytes);
      const dictionary = translations(bytes);
      const assets = assetsFor(APP_ROOT, bytes);
      const load = privateLoader(bootRoot, bytes, allowed);
      const server = buildGeneration(checkedLoader(load, contracts, false), assets, live, false,
        name => (helper(name) ? baseline : candidate).hashes.get(name));
      verifyServices(server);
      const screen = { id: candidate.windowId, assets, server: candidate.id, version: candidate.version };
      await check(server, screen);
      // No yielding after the last comparison. Both request dispatch and
      // first starts see the same application server on the next tick.
      if (!snapshot && describe(await read(APP_ROOT)).id !== candidate.id) throw changedFiles();
      ensureHealthy();
      if (snapshot) {
        snapshot.commit();
        managed = true;
        pendingRestart = null;
      }
      const undo = snapshot?.rollback || (transaction && (async () => {
        if (describe(await read(APP_ROOT)).id !== candidate.id) throw changedFiles();
        await transaction.rollback({ published: true });
      }));
      publish({ ...candidate, handlers: server, dictionary }, screen, undo);
      return success(true);
    } catch (error) {
      if (transaction) {
        try { await transaction.rollback(); }
        catch {
          return failure(500, 'recovery', T('설치 파일을 모두 복원하지 못했습니다. 서버를 다시 시작하기 전에 설치 폴더를 확인하세요.'));
        }
      }
      if (error instanceof UpdateError) return failure(409, error.code, error.message);
      if (!snapshot && !windowOnly) rejected = { id: checkedId };
      console.error('Live update rejected:', error.message);
      return failure(422, 'invalid_candidate', T('새 파일을 읽거나 검사하지 못해 기존 코드를 유지했습니다. 서버 로그를 확인하세요.'));
    } finally {
      poll = staged = undefined;
      applying = false;
      release();
      if (pendingFailure) {
        const { failed, screen } = pendingFailure;
        pendingFailure = null;
        failGeneration(failed, screen);
      }
    }
  }
  return live;
}

module.exports = { createLiveReload, readCandidate };
