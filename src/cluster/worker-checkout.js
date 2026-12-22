'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { bytes, digest, safeFile, safeHash, hashFile, inventory, freeSpace, readChunk } = require('./workspace-files');
const { openSlot, reuse } = require('./working-slot');
const { T } = require('../server/i18n');

// A many-file project must not enumerate and sort the entire cache on
// every download. Share one LRU index between overlapping checkouts in
// this worker and release it when the last checkout finishes.
const indexes = new Map();
function openCache(dir) {
  let index = indexes.get(dir);
  if (!index) {
    const rows = [];
    for (const name of fs.readdirSync(dir)) {
      if (!safeHash(name)) continue;
      const file = path.join(dir, name);
      const st = fs.lstatSync(file, { throwIfNoEntry: false });
      if (st?.isFile() && !st.isSymbolicLink() && st.nlink === 1)
        rows.push({ file, stamp: st.mtimeMs, size: st.size });
    }
    rows.sort((a,b) => a.stamp - b.stamp);
    index = { count: 0, size: rows.reduce((n,r) => n + r.size, 0), items: new Map(rows.map(r => [r.file, r.size])) };
    indexes.set(dir, index);
  }
  index.count++;
  function forget(file) {
    index.size -= index.items.get(file) || 0;
    index.items.delete(file);
  }
  function trim(budget) {
    for (const file of index.items.keys()) {
      if (index.size <= budget) break;
      try { fs.unlinkSync(file); }
      catch (e) { if (e.code !== 'ENOENT') continue; }
      forget(file);
    }
    return index.size <= budget;
  }
  return {
    trim,
    has(file) { return index.items.has(file); },
    touch(file, size) { forget(file); index.items.set(file, size); index.size += size; },
    discard(file) {
      try { fs.unlinkSync(file); }
      catch (e) { if (e.code !== 'ENOENT') return; }
      forget(file);
    },
    close() { if (--index.count === 0) indexes.delete(dir); },
  };
}

function trimCache(dir, budget) {
  const cache = openCache(dir);
  try { cache.trim(budget); } finally { cache.close(); }
}

async function prepareCheckout({ task, transfer, home, bindings = {}, cacheBytes = 2 * 1024 ** 3 }) {
  const policy = task.central.policy;
  if (policy.cacheGiB != null) cacheBytes = Math.min(cacheBytes, Math.floor(policy.cacheGiB * 1024 ** 3));
  const id = task.taskId;
  if (!/^ct-[a-f0-9-]+$/.test(id)) throw Error('Invalid checkout id');
  const dir = path.join(home, 'runs', id);
  const cache = path.join(home, 'cache');
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  // Never reuse a directory left behind by a run whose outcome is unknown.
  fs.mkdirSync(dir, { mode: 0o700 });
  const first = await transfer({ op: 'list', paged: true, offset: 0 });
  const data = { files: first.files, attachments: first.attachments };
  for (let offset = first.next; offset != null;) {
    if (!Number.isSafeInteger(offset) || offset <= 0 || offset !== data.files.length + data.attachments.length)
      throw Error('Invalid inventory page');
    const page = await transfer({ op: 'list', paged: true, offset });
    if (!page.files.length && !page.attachments.length) throw Error('Incomplete inventory');
    data.files.push(...page.files);
    data.attachments.push(...page.attachments);
    offset = page.next;
  }
  fs.writeFileSync(path.join(dir, 'baseline.json'), JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  const slot = policy.mode === 'bound' ? null : await openSlot(home, dir, task);
  const cwd = slot ? slot.cwd : fs.realpathSync(bindings[policy.binding]);
  if (!fs.statSync(cwd).isDirectory()) throw Error('Worker folder is missing');
  const all = [...data.files, ...data.attachments];
  if (all.some(r => !safeHash(r.hash) || !Number.isSafeInteger(r.size) || r.size < 0)) throw Error('Invalid manifest');
  const needed = all.reduce((n, f) => n + (slot?.matches.get(f.name) === f.hash && !f.path ? 0 : f.size), 0);
  try { freeSpace(dir, needed); } catch { trimCache(cache, 0); freeSpace(dir, needed); }
  const lru = openCache(cache);
  try {
    lru.trim(cacheBytes);
    return await fill();
  } finally { lru.close(); }

  async function fill() {
    let remaining = needed;
    const bundled = new Map();
    async function fetchBlock(attachment, index, offset) {
      if (!attachment && first.bundles && !offset && data.files[index].size <= bytes) {
        if (!bundled.has(index)) {
          const indexes = [];
          let total = 0;
          for (let i = index; i < data.files.length && i < index + 128; i++) {
            const row = data.files[i];
            if (i !== index && (slot?.matches.get(row.name) === row.hash || lru.has(path.join(cache, row.hash)))) continue;
            if (total + row.size > bytes) break;
            indexes.push(i);
            total += row.size;
          }
          if (indexes.length > 1) {
            const batch = await transfer({ op: 'bundle', indexes });
            if (batch.files?.length !== indexes.length) throw Error('Incomplete download bundle');
            indexes.forEach((n,i) => bundled.set(n, batch.files[i]));
          }
        }
        if (bundled.has(index)) return { data: bundled.get(index) };
      }
      return transfer({ op: 'get', attachment, index, offset });
    }
    async function download(to, r, index, attachment) {
      if (!attachment && reuse(slot, r, to)) return;
      remaining -= r.size;
      fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
      const hit = path.join(cache, r.hash);
      if (cacheBytes > 0 && lru.has(hit)) {
        try {
          const st = fs.lstatSync(hit, { throwIfNoEntry: false });
          if (st?.isFile() && st.nlink === 1 && st.size === r.size && (await hashFile(hit)) === r.hash && lru.has(hit)) {
            fs.copyFileSync(hit, to, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
            fs.chmodSync(to, r.executable ? 0o700 : 0o600);
            lru.touch(hit, r.size);
            try { fs.utimesSync(hit, new Date(), new Date()); } catch {}
            return;
          }
          if (lru.has(hit)) lru.discard(hit);
        } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
      const f = await fs.promises.open(to, 'wx', r.executable ? 0o700 : 0o600);
      try {
        for (let offset = 0; offset < r.size;) {
          const block = await fetchBlock(attachment, index, offset);
          const buf = Buffer.from(block.data, 'base64');
          if (!buf.length || buf.length > bytes || offset + buf.length > r.size) throw Error('Broken download');
          await f.writeFile(buf);
          offset += buf.length;
        }
      } finally { await f.close(); }
      if (await hashFile(to) !== r.hash) throw Error(T('가져오는 동안 원본이 변경되었습니다. 다시 시도하세요.'));
      if (!attachment && !lru.has(hit) && r.size > 0 && r.size <= cacheBytes) {
        try {
          if (!lru.trim(cacheBytes - r.size)) return;
          freeSpace(dir, r.size + remaining);
          fs.copyFileSync(to, hit, fs.constants.COPYFILE_FICLONE | fs.constants.COPYFILE_EXCL);
          lru.touch(hit, r.size);
        } catch { /* cache is optional */ }
      }
    }
    for (const [i, f] of data.files.entries()) {
      await download(safeFile(cwd, f.name), f, i, false);
      bundled.delete(i);
    }
    const attachments = [];
    let fallback = task.payload.prompt;
    let prompt = task.central.resume ? task.central.directPrompt : fallback;
    for (const [i, a] of data.attachments.entries()) {
      const safe = path.basename(a.path).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(-100);
      const file = path.join(dir, 'attachments', i + '-' + safe);
      await download(file, a, i, true);
      const local = file.replace(/\\/g, '/');
      prompt = prompt.replaceAll(a.path, () => local);
      fallback = fallback.replaceAll(a.path, () => local);
      attachments.push({ ...a, path: local });
    }
    return { cwd, dir, data, attachments, prompt, fallback };
  }
}

async function uploadCheckout({ cwd, data, task, transfer, verify }) {
  const policy = task.central.policy;
  if (!['copy', 'chat'].includes(policy.mode) || ['readonly', 'plan'].includes(task.payload.mode)) return [];
  const after = await inventory(cwd, policy);
  verify?.(digest(JSON.stringify(after)));
  const removed = new Map(data.files.map(f => [f.name, f.hash]));
  const edits = [];
  const sent = new Set();
  for (const row of after) {
    const prev = removed.get(row.name);
    removed.delete(row.name);
    if (prev === row.hash) continue;
    edits.push(row);
    if (sent.has(row.hash)) continue;
    let offset = 0;
    do {
      const block = await readChunk(safeFile(cwd, row.name), offset);
      const { next } = await transfer({ op: 'put', hash: row.hash, size: row.size, offset, data: block.toString('base64') });
      if (!Number.isSafeInteger(next) || next > row.size || (next <= offset && row.size)) throw Error('File changed while sending');
      offset = next;
    } while (offset < row.size);
    sent.add(row.hash);
  }
  for (const name of removed.keys()) edits.push({ name, hash: null });
  let pages = 0;
  for (let offset = 0; offset < edits.length; offset += 128)
    await transfer({ op: 'changes', page: pages++, rows: edits.slice(offset, offset + 128) });
  const response = await transfer({ op: 'commit', pages, digest: digest(JSON.stringify(edits)) });
  if (!response.applied) throw Error('The NAS has not acknowledged publication.');
  return edits.map(e => e.name);
}

module.exports = { prepareCheckout, uploadCheckout, trimCache };
