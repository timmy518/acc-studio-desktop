'use strict';

// The Windows bootstrap is shipped with the app. It never updates itself from a
// web release. A public tag selects server resources, not a shell command.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { isDeepStrictEqual } = require('node:util');

const repo = 'timmy518/acc-studio';
const api = 'https://api.github.com/repos/' + repo;
const sha = /^[a-f0-9]{40}$/;
const validVersion = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/;
const limit = 32 * 1024 * 1024;
const runtime = /^(?:(?:src|web|bin|hooks|chrome-extension)\/|package(?:-lock)?\.json$)/;
const required = ['package.json', 'package-lock.json', 'bin/server.js', 'src/server/live-view.js',
  'src/server/live-reload.js', 'src/server/launch-guard.js', 'src/i18n/en.json',
  'web/chat.html', 'web/i18n/en.json', 'web/i18n.js', 'hooks/agentchat-mcp.js', 'chrome-extension/manifest.json'];
function newer(a, b) {
  if (![a,b].every(v => typeof v === 'string' && validVersion.test(v))) return false;
  const delta = a.split('.').map((n, i) => +n - +b.split('.')[i]);
  return (delta[0] || delta[1] || delta[2]) > 0;
}
function check(ok, code = 'invalid') {
  if (!ok) throw Object.assign(new Error(code), { code });
}
function fileName(name) {
  check(typeof name === 'string' && runtime.test(name) && name.length <= 180);
  for (const part of name.split('/')) {
    check(/^[A-Za-z0-9_-][\w.-]*$/.test(part) && !part.endsWith('.') &&
      !/^(?:con|aux|prn|nul|com\d|lpt\d)(?:\.|$)/i.test(part) &&
      !/^(?:node_modules|handoff|backups|access|desktop|tools)$/i.test(part) &&
      !/(?:\.local\.|\.private\.|\.(?:exe|dll|node|cmd|bat|msi|lnk|ps1|pem|sqlite|key|db)$)/i.test(part));
  }
}
function manifest(data) {
  check(data?.truncated === false && sha.test(data.sha) && Array.isArray(data.tree) && data.tree.length <= 12000);
  const files = new Map(), paths = new Set();
  let total = 0;
  for (const entry of data.tree) {
    const { path: name, type, mode, size } = entry;
    check(typeof name === 'string');
    if (!runtime.test(name) || (type === 'tree' && mode === '040000')) continue;
    fileName(name);
    check(type === 'blob' && mode === '100644' && sha.test(entry.sha) &&
      Number.isSafeInteger(size) && size >= 0 && size <= 8 * 1024 * 1024 &&
      (total += size) <= limit && files.size < 1500 && !paths.has(name.toLowerCase()));
    paths.add(name.toLowerCase());
    files.set(name, { size, sha: entry.sha });
  }
  check(required.every(k => files.has(k)));
  return files;
}
function blob(bytes) {
  return crypto.createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
}
function matches(bytes, entry) {
  return bytes?.length === entry.size && blob(bytes) === entry.sha;
}
function compatible(files, base, version) {
  function shape(bytes, lockBytes, expected) {
    const pkg = JSON.parse(bytes), lock = JSON.parse(lockBytes), main = lock.packages?.[''];
    check(pkg.name === 'acc-studio' && lock.name === pkg.name && main?.name === pkg.name &&
      pkg.version === expected && lock.version === expected && main.version === expected &&
      lock.lockfileVersion === 3 && !!pkg.engines?.node);
    const graph = Object.fromEntries(Object.entries(lock.packages).filter(([k, v]) => k && !v.dev));
    const { engines, type, dependencies, optionalDependencies, peerDependencies, imports } = pkg;
    return { engines, type, dependencies, optionalDependencies, peerDependencies, imports, graph };
  }
  const target = shape(files.get('package.json'), files.get('package-lock.json'), version);
  check(isDeepStrictEqual(target, shape(base.pkg, base.lock, base.version)), 'dependencies');
}
function syntax(name, bytes) {
  if (name.endsWith('.json')) JSON.parse(bytes);
  if (/^(src|bin|hooks)\/.*\.(?:js|cjs)$/.test(name)) {
    vm.compileFunction(bytes.toString('utf8'), ['exports','require','module','__filename','__dirname'], { filename: name });
  }
  if (name.startsWith('web/') && name.endsWith('.js')) new vm.Script(bytes.toString('utf8'), { filename: name });
  if (name === 'web/chat.html') {
    const html = bytes.toString('utf8');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
    check(html.includes('{{CHAT_TITLE}}') && scripts.length);
    for (const [,script] of scripts) new vm.Script(script, { filename: name });
  }
}

function github(request = fetch) {
  async function get(url, max, missing = false) {
    const response = await request(url, {
      headers: { 'User-Agent': 'ACC-Studio-Desktop', Accept: 'application/vnd.github+json' },
      redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (!response.ok || (!response.headers.get('content-encoding') && Number(response.headers.get('content-length')) > max)) {
      await response.body?.cancel();
      if (response.status === 404 && missing) return null;
      const limited = [403,429].includes(response.status);
      const until = Math.max(Number(response.headers.get('x-ratelimit-reset')) * 1000 || 0,
        Date.now() + (Number(response.headers.get('retry-after')) || 60) * 1000);
      throw Object.assign(Error('Download refused'), { retryAfter: limited ? until : 0 });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      check((size += chunk.length) <= max);
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  }
  const json = async route => JSON.parse(await get(api + route, 4 * 1024 * 1024));
  return {
    async latest(current) {
      const bytes = await get(api + '/releases/latest', 512 * 1024, true);
      if (!bytes) return null;
      const release = JSON.parse(bytes);
      const tag = release.tag_name;
      if (release.draft !== false || release.prerelease !== false || !Number.isSafeInteger(release.id) ||
          release.id <= 0 || typeof tag !== 'string' || !tag.startsWith('v') || !newer(tag.slice(1), current)) return null;
      // Resolve only the exact tag, never a same-named branch. Support annotated tags too.
      const ref = await json('/git/ref/tags/' + tag);
      check(ref.ref === 'refs/tags/' + tag);
      let object = ref.object;
      if (object?.type === 'tag' && sha.test(object.sha)) object = (await json('/git/tags/' + object.sha)).object;
      check(object?.type === 'commit' && sha.test(object.sha));
      return { id: release.id, version: tag.slice(1), sha: object.sha };
    },
    async tree(commit) {
      check(sha.test(commit));
      const info = await json('/git/commits/' + commit);
      check(info.sha === commit && sha.test(info.tree?.sha));
      const data = await json('/git/trees/' + info.tree.sha + '?recursive=1');
      check(data.sha === info.tree.sha);
      return data;
    },
    async file(commit, name, size) {
      check(sha.test(commit));
      fileName(name);
      return get('https://raw.githubusercontent.com/' + repo + '/' + commit + '/' + name, size);
    },
  };
}

async function readLocal(root, name, entry) {
  try {
    const file = path.join(root, name);
    const info = await fs.lstat(file);
    if (!info.isFile() || info.size > 2 * entry.size) return;
    const bytes = await fs.readFile(file);
    if (matches(bytes, entry)) return bytes;
    if (!bytes.includes(0) && bytes.includes('\r\n')) {
      const normalized = Buffer.from(bytes.toString('utf8').replaceAll('\r\n', '\n'));
      if (matches(normalized, entry)) return normalized;
    }
  } catch { /* Fetch the verified blob instead. */ }
}

// Keep a slow fetch from blocking the other lanes. Stop on the first error
// and drain every in-flight write before a failed slot can be removed.
async function forEachLimit(items, count, run) {
  let next = 0, failure;
  async function consume() {
    while (next < items.length) {
      try { await run(items[next++]); }
      catch (err) {
        if (!failure) failure = { err };
        return;
      }
      if (failure) return;
    }
  }
  await Promise.all(Array.from({ length: Math.min(count, items.length) }, consume));
  if (failure) throw failure.err;
}

async function download(source, offer, currentRoot, base) {
  check(sha.test(offer.sha) && newer(offer.version, base.version));
  const items = manifest(await source.tree(offer.sha));
  const files = new Map();
  const load = async name => {
    const entry = items.get(name);
    // Installed builds keep the unpacked extension beside the server. A
    // downloaded server needs its own copy for the in-app extension ZIP.
    const local = await readLocal(currentRoot, name, entry) ||
      (name.startsWith('chrome-extension/') && currentRoot === base.bundled &&
        await readLocal(path.dirname(currentRoot), name, entry));
    const bytes = local || await source.file(offer.sha, name, entry.size);
    // readLocal already verified the exact bytes, including CRLF normalization.
    if (!local) check(matches(bytes, entry));
    try { syntax(name, bytes); } catch { check(false); }
    files.set(name, bytes);
  };
  await Promise.all(['package.json','package-lock.json'].map(load));
  compatible(files, base, offer.version);
  const names = [...items.keys()].filter(key => !files.has(key));
  await forEachLimit(names, 5, load);
  return files;
}

module.exports = { check, newer, fileName, manifest, github, download, compatible, validVersion, limit, forEachLimit };
