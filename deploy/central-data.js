'use strict';

// Offline, one-way staging. The source is opened read-only. The output MUST
// be a new folder. No secrets or conversation text are written to stdout.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync, backup } = require('node:sqlite');
const vault = require('../src/auth/secret-vault');
const login = require('../src/auth/login-auth');
const { FileJournal } = require('../src/versions/file-journal');
const { CentralStore } = require('../src/cluster/central-store');
const { ClusterCoordinator } = require('../src/cluster/cluster-coordinator');
const { agents, isId } = require('../src/server/cli-profiles');
const { hashFile, inventory, safeFile, relative, selected, freeSpace } = require('../src/cluster/workspace-files');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
const write = (file, obj) => {
  mkdir(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
};
const key = s => String(s).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const isFile = p => !!fs.lstatSync(p, { throwIfNoEntry: false })?.isFile();
const table = (db, name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const entries = dir => fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [];

function checkedDB(db) {
  if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())
    throw Error('Work database integrity check failed');
  const counts = {};
  for (const name of ['runs', 'spaces', 'tc_turns', 'registered_projects', 'file_journal_entries', 'journal_content', 'project_paths']) {
    if (table(db, name)) counts[name] = db.prepare('SELECT count(*) n FROM ' + name).get().n;
  }
  return counts;
}

function copyFile(src, dest) {
  if (!isFile(src)) throw Error('Only regular files may be staged');
  mkdir(path.dirname(dest));
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(dest, 0o600);
}
function copyTree(src, dest) {
  if (!fs.existsSync(src)) return;
  if (!fs.lstatSync(src).isDirectory()) throw Error('An input folder must be a regular directory');
  mkdir(dest);
  for (const e of entries(src)) {
    const a = path.join(src, e.name), b = path.join(dest, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else if (e.isFile()) copyFile(a, b);
    else throw Error('Links inside the handoff cannot be staged');
  }
}
async function hashes(dir, prefix = '', result = {}) {
  for (const e of entries(dir)) {
    const file = path.join(dir, e.name), rel = prefix + e.name;
    if (e.isDirectory()) await hashes(file, rel + '/', result);
    else if (e.isFile()) result[rel] = { sha256: await hashFile(file), bytes: fs.statSync(file).size };
    else throw Error('Unexpected link in snapshot');
  }
  return result;
}

function directoryList(root, prefix = '', paths = []) {
  for (const entry of entries(root)) {
    if (!entry.isDirectory()) continue;
    const name = prefix + entry.name;
    paths.push(name);
    directoryList(path.join(root, entry.name), name + '/', paths);
  }
  return prefix ? paths : paths.sort();
}

// The bare repositories created by Studio live beside the database. Preserve
// their commits and refs independently of the user's project working copies.
// Never import hooks, remote URLs, local Git settings or external object stores.
async function copyManagedGit(source, target) {
  if (!fs.existsSync(source)) return 0;
  if (!fs.lstatSync(source).isDirectory()) throw Error('Unexpected project Git storage');
  const repos = entries(source);
  let count = 0;
  for (const repo of repos) {
    if (!repo.isDirectory() || !/^[a-f0-9]{64}\.git$/.test(repo.name)) throw Error('Unrecognized project Git repository');
    const a = path.join(source, repo.name), b = path.join(target, repo.name);
    for (const name of ['objects/info/alternates', 'objects/info/http-alternates', 'commondir', 'shallow'])
      if (fs.existsSync(path.join(a, name))) throw Error('Resolve external or shallow Git storage before staging');
    for (const name of ['HEAD', 'packed-refs', 'objects', 'refs']) {
      const dir = path.join(a, name), out = path.join(b, name);
      if (name === 'packed-refs' && !fs.existsSync(dir)) continue;
      if (name === 'objects' || name === 'refs') {
        if (!fs.lstatSync(dir).isDirectory()) throw Error('Missing managed Git objects or refs');
        copyTree(dir, out);
        if (JSON.stringify(await hashes(dir)) !== JSON.stringify(await hashes(out))) throw Error('Managed Git data changed during staging');
      } else {
        copyFile(dir, out);
        if (await hashFile(dir) !== await hashFile(out)) throw Error('Managed Git references changed during staging');
      }
    }
    fs.writeFileSync(path.join(b, 'config'), '[core]\n\tbare = true\n\trepositoryformatversion = 0\n', { flag: 'wx', mode: 0o600 });
    // Only the sanitized, self-contained copy is opened with Git.
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
    require('node:child_process').execFileSync('git', ['--git-dir=' + b, '-c', 'core.hooksPath=/dev/null',
      'fsck', '--full', '--no-dangling'], { env, cwd: b, windowsHide: true, stdio: 'pipe' });
    count++;
  }
  return count;
}

function checkProtectedState(db, state, secret) {
  const oldKey = process.env.AGENTCHAT_MASTER_KEY_FILE, oldVault = process.env.AGENTCHAT_VAULT_FILE;
  try {
    process.env.AGENTCHAT_MASTER_KEY_FILE = secret;
    delete process.env.AGENTCHAT_VAULT_FILE;
    if (!vault.getSecret(state, 'cluster.token')) throw Error('Missing cluster credential');
    let verified = 0;
    if (table(db, 'journal_content') && db.prepare('SELECT 1 FROM journal_content LIMIT 1').get()) {
      const journal = new FileJournal({ db, state });
      for (const row of db.prepare('SELECT hash FROM journal_content').iterate()) {
        journal.readContent(row.hash);
        verified++;
      }
    }
    return verified;
  } finally {
    if (oldKey === undefined) delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    else process.env.AGENTCHAT_MASTER_KEY_FILE = oldKey;
    if (oldVault === undefined) delete process.env.AGENTCHAT_VAULT_FILE;
    else process.env.AGENTCHAT_VAULT_FILE = oldVault;
  }
}

function profile(worker, source, dest) {
  const id = hash(key(source)).slice(0, 16);
  const slug = key(source).split('/').pop()?.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 44) || 'folder';
  const folder = slug + '-' + id.slice(0, 10);
  const binding = 'folder-' + id;
  return { source, folder, target: dest + '/projects/' + folder, worker, binding };
}

// A PC stores a named profile by UUID. The coordinator addresses the same
// profile as worker:UUID. A generation suffix belongs to that particular
// login, so never discard it or replace an unavailable profile with auto.
function accountOnWorker(value, worker) {
  if (typeof value === 'string' && isId(value.split('/')[0])) return worker + ':' + value;
  return value;
}

function accountSettings(file, label) {
  let data;
  try { data = read(file); } catch { /* Do not print a fragment of a private settings file. */ }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid ' + label);
  return data;
}

function stageChoices(file, dest, worker) {
  const choices = accountSettings(file, 'AI account selections');
  const mapped = {};
  for (const [key, id] of Object.entries(choices)) {
    let pair;
    try { pair = JSON.parse(key); } catch { /* Reject unknown keys without echoing their contents. */ }
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || pair[0].length > 256 ||
        !agents.includes(pair[1]) || JSON.stringify(pair) !== key || (id !== 'auto' && !isId(id)))
      throw Error('Invalid AI account selection');
    mapped[key] = accountOnWorker(id, worker);
  }
  write(dest, mapped);
  return Object.keys(mapped).length;
}

function rewriteSessions(s, mapped, worker) {
  for (const [id, owner] of Object.entries(s.cliOwners || {})) s.cliOwners[id] = accountOnWorker(owner, worker);
  function fields(v) {
    if (!v || typeof v !== 'object') return;
    for (const [k, a] of Object.entries(v)) {
      if ((k === 'cwd' || k === 'folder') && typeof a === 'string' && a) v[k] = mapped(a);
      else if (typeof a === 'object') fields(a);
    }
  }
  const byFolder = {};
  for (const [k, v] of Object.entries(s.byFolder || {})) {
    const split = k.indexOf('|');
    if (split < 0) throw Error('Unknown session folder key');
    const folder = mapped(v.cwd || k.slice(split + 1));
    byFolder[k.slice(0, split + 1) + key(folder)] = { ...v, cwd: folder };
  }
  delete s.byFolder;
  fields(s);
  s.byFolder = byFolder;
  const instructions = s.settings?.instructions;
  if (instructions?.folders) instructions.folders = Object.fromEntries(Object.entries(instructions.folders)
    .map(([k, v]) => [key(v.cwd || mapped(k)), v]));
  return s;
}

function rewriteDB(db, mapped) {
  for (const [tab, col] of Object.entries({ spaces: 'folder', runs: 'folder', pins: 'folder', forks: 'folder',
    tc_turns: 'cwd', registered_projects: 'folder', studio_tasks: 'folder', studio_checkouts: 'folder',
    unattributed_changes: 'folder', project_paths: 'path' })) {
    if (!table(db, tab)) continue;
    const rows = db.prepare('SELECT DISTINCT ' + col + ' AS original FROM ' + tab).all();
    const change = db.prepare('UPDATE ' + tab + ' SET ' + col + '=? WHERE ' + col + '=?');
    for (const row of rows) {
      if (!row.original) continue;
      const target = mapped(row.original);
      if (tab === 'project_paths') db.prepare('UPDATE project_paths SET path=?, key=? WHERE path=?').run(target, target, row.original);
      else change.run(target, row.original);
    }
  }
  if (table(db, 'registered_projects')) {
    // Detached projects must not automatically publish from the wrong checkout.
    db.exec("UPDATE registered_projects SET auto_push=0, materials_dir='', nas_catalog_dir=''");
  }
}

// Full records are retained. Only the navigation fields are translated. Model
// output, historic prompts, blobs and archived usage amounts remain unchanged.
function copyLines(src, dest, transform) {
  if (!isFile(src)) return 0;
  const raw = fs.readFileSync(src, 'utf8');
  const fd = fs.openSync(dest, 'wx', 0o600);
  let n = 0;
  try {
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      transform(r);
      fs.writeFileSync(fd, JSON.stringify(r) + '\n');
      n++;
    }
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  return n;
}

function checkNewDestination(work, source) {
  const existing = path.resolve(source);
  if (fs.existsSync(work) || key(work) === key(existing) || key(work).startsWith(key(existing) + '/'))
    throw Error('Use a new destination outside the source');
  let parent = path.dirname(work);
  while (!fs.existsSync(parent)) {
    const next = path.dirname(parent);
    if (next === parent) throw Error('Missing destination volume');
    parent = next;
  }
  const resolved = fs.realpathSync(parent);
  if (key(resolved) === key(existing) || key(resolved).startsWith(key(existing) + '/'))
    throw Error('Destination links back into the source');
}

// An explicit archiveAll keeps the eligible original tree on the NAS while
// the working set can be much smaller. Both still respect exclusions.
function importPolicy(policy, project) {
  return project.archiveAll === true ? { ...policy, include: [] } : policy;
}

async function measure(projects) {
  const totals = { files: 0, nasBytes: 0, workingBytes: 0, projects: [] };
  for (const [folder, project] of Object.entries(projects)) {
    if (!project || project.mode !== 'copy') continue;
    const root = fs.realpathSync(project.source || folder);
    const policy = { include: (project.include || []).map(relative), exclude: (project.exclude || []).map(relative) };
    const rows = await inventory(root, importPolicy(policy, project), undefined, true);
    const context = path.join(root, 'work-context.json');
    const manifestBytes = isFile(context) ? fs.statSync(context).size : 0;
    const files = rows.length + Number(isFile(context));
    const nasBytes = rows.reduce((n, f) => n + f.size, manifestBytes);
    const workingBytes = rows.reduce((n, f) => n + (selected(f.name, policy.include) ? f.size : 0), 0);
    totals.projects.push({ id: hash(key(folder)).slice(0, 16), files, nasBytes, workingBytes });
    totals.files += files;
    totals.nasBytes += nasBytes;
    totals.workingBytes += workingBytes;
  }
  return totals;
}

async function stage(options) {
  const source = fs.realpathSync(options.handoff);
  const original = fs.realpathSync(options.db);
  const work = path.resolve(options.out);
  if (fs.existsSync(work) || !isFile(options.masterKey)) throw Error('Use a new output folder and the original journal master key');
  checkNewDestination(work, source);
  checkNewDestination(work, path.dirname(original));
  const dest = (options.mount || '/data').replace(/\/$/, '');
  if (!/^\/[a-zA-Z0-9_/-]+$/.test(dest)) throw Error('Expected an absolute container mount');
  const worker = options.worker || ('w-' + crypto.randomUUID());
  if (!/^[\w-]{1,64}$/.test(worker)) throw Error('Invalid worker id');
  const data = path.join(work, 'data'), out = path.join(data, 'handoff'), state = path.join(out, 'state');
  const dbPath = path.join(state, 'work-versions.sqlite'), secret = path.join(work, 'keys/master.key');
  const pc = path.join(work, 'worker'), local = path.join(pc, 'state');
  const plan = new Map(Object.entries(options.projects || {}).map(([k, v]) => [key(k), v]));
  const paths = new Map(), owners = new Map(), bindings = {};
  const mapped = s => {
    if (!s || typeof s !== 'string' || s.startsWith(dest + '/projects/')) return s;
    if (!/^(?:[a-zA-Z]:[\\/]|[\\/])/.test(s)) return s;
    if (!paths.has(key(s))) paths.set(key(s), profile(worker, s, dest));
    return paths.get(key(s)).target;
  };
  for (const dir of [state, local, path.join(data, 'projects'), path.join(out, 'uploads')]) mkdir(dir);
  const token = crypto.randomBytes(32).toString('base64url');
  const log = path.join(source, 'handoff.jsonl');
  const current = path.join(source, 'state/webchat-sessions.json');
  if (!isFile(log) || !isFile(current)) throw Error('The source must contain handoff.jsonl and state/webchat-sessions.json');
  const choicesFile = path.join(source, 'state/ai-accounts.json');
  const monitored = [log, current, choicesFile, path.join(source, 'state/usage.jsonl'), path.join(source, 'state/usage-codex-children.jsonl')];
  const from = new DatabaseSync(original, { readOnly: true });
  from.exec('PRAGMA busy_timeout=10000');
  const stamp = () => monitored.map(p => {
    const st = fs.statSync(p, { throwIfNoEntry: false });
    return st ? [st.size, st.mtimeMs] : null;
  }).concat(from.prepare('PRAGMA data_version').get().data_version, isFile(choicesFile) ? hash(fs.readFileSync(choicesFile)) : null);
  const oldKey = process.env.AGENTCHAT_MASTER_KEY_FILE, oldVault = process.env.AGENTCHAT_VAULT_FILE;
  delete process.env.AGENTCHAT_VAULT_FILE;
  let db;
  try {
    const startStamp = stamp();
    await backup(from, dbPath, { rate: 1024 });
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode=DELETE;PRAGMA synchronous=FULL');
    const before = checkedDB(db);
    if (table(db, 'central_meta')) throw Error('Use a cold backup for an existing central server');
    copyFile(options.masterKey, secret);
    process.env.AGENTCHAT_MASTER_KEY_FILE = secret;
    if (table(db, 'journal_key_check')) new FileJournal({ db, state }).key();
    vault.setSecret(state, 'cluster.token', token);
    if (options.loginHash) {
      copyFile(options.loginHash, login.authFilePath(state));
      if (!login.authStatus(state).hasPassword) throw Error('Invalid login file');
    } else if (options.passwordFile) {
      login.setPassword(state, fs.readFileSync(options.passwordFile, 'utf8').trim(), { ensureRecovery: false });
    }
    delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    vault.setSecret(local, 'cluster.token', token);
    process.env.AGENTCHAT_MASTER_KEY_FILE = secret;

    const counts = {};
    counts.managedGit = await copyManagedGit(path.join(path.dirname(original), 'project-git'), path.join(state, 'project-git'));
    counts.verifiedJournal = checkProtectedState(db, state, secret);
    function record(r) {
      if (r.cwd) r.cwd = mapped(r.cwd);
      if (r.session_id && ['claude', 'codex', 'antigravity'].includes(r.agent)) {
        owners.set(r.session_id + '/' + r.agent, { id: r.session_id, agent: r.agent });
      }
      if (r.summary && options.uploadPrefix) r.summary = r.summary.replaceAll(options.uploadPrefix, () => dest + '/handoff/uploads/');
    }
    for (const e of entries(source)) {
      if (e.isFile() && /^(?:handoff[^/]*|turn-files)\.jsonl$/.test(e.name))
        counts[e.name] = copyLines(path.join(source, e.name), path.join(out, e.name), record);
    }
    for (const name of ['uploads', 'digests', 'imported']) copyTree(path.join(source, name), path.join(out, name));
    const stateIn = path.join(source, 'state');
    copyTree(path.join(stateIn, 'steps'), path.join(state, 'steps'));
    if (fs.lstatSync(choicesFile, { throwIfNoEntry: false })) {
      if (!isFile(choicesFile)) throw Error('Expected a regular AI account selections file');
      counts.accountChoices = stageChoices(choicesFile, path.join(state, 'ai-accounts.json'), worker);
    }
    for (const e of entries(stateIn)) {
      if (!e.isFile()) continue;
      const src = path.join(stateIn, e.name), to = path.join(state, e.name);
      if (/^usage(?:-[\w-]+)?\.jsonl$/.test(e.name)) counts[e.name] = copyLines(src, to, r => {
        if (r.cwd) r.cwd = mapped(r.cwd);
        if (r.account) r.account = accountOnWorker(r.account, worker);
      });
      else if (e.name === 'usage-limits.json') {
        const limits = accountSettings(src, 'usage limits');
        write(to, Object.fromEntries(Object.entries(limits).map(([key, value]) => {
          const parts = key.split(':');
          if (parts.length === 2 && agents.includes(parts[0]) && isId(parts[1]))
            return [parts[0] + ':' + worker + ':' + parts[1], value];
          return [key, value];
        })));
      }
      else if (/^(?:context-windows|claude-models|(?:antigravity|claude|codex)-[\w-]+)\.json$/.test(e.name)) copyFile(src, to);
    }
    const sessions = rewriteSessions(read(current), mapped, worker);
    write(path.join(state, 'webchat-sessions.json'), sessions);
    counts.sessionIds = new Set(fs.readFileSync(path.join(out, 'handoff.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map(l => JSON.parse(l).session_id).filter(Boolean)).size;
    const cluster = new ClusterCoordinator({ token, role: 'nas-coordinator' });
    const store = new CentralStore(db, { stateDir: state, area: path.join(data, 'projects'), uploads: path.join(out, 'uploads'), cluster });
    db.exec('BEGIN IMMEDIATE');
    rewriteDB(db, mapped);
    for (const name of plan.keys()) if (!paths.has(name)) throw Error('A project in the migration plan is not in the source records');
    const modes = { copy: 0, bound: 0, hold: 0, chat: 0 };
    for (const [name, p] of paths) {
      const custom = plan.get(name);
      const dir = path.join(data, 'projects', p.folder);
      mkdir(dir);
      const mode = custom?.mode || (options.bindExisting && /^[cC]:[\\/]/.test(p.source) &&
        fs.statSync(p.source, { throwIfNoEntry: false })?.isDirectory() ? 'bound' : 'hold');
      let policy = { mode, worker: '', include: [], exclude: [] };
      if (mode === 'bound') {
        const source = custom?.source || p.source;
        if (!path.isAbsolute(source) || !fs.statSync(source).isDirectory()) throw Error('Missing PC project');
        bindings[p.binding] = fs.realpathSync(source);
        policy = { ...policy, worker, binding: p.binding };
      } else if (mode === 'copy') {
        const root = fs.realpathSync(custom.source || p.source);
        if (key(work).startsWith(key(root) + '/') || key(root).startsWith(key(work) + '/')) throw Error('Project and output cannot overlap');
        policy = store.workspaces.validatePolicy({ mode, worker: custom.worker, cacheGiB: custom.cacheGiB,
          keep: custom.keep, include: custom.include, exclude: custom.exclude });
        const context = path.join(root, 'work-context.json');
        if (isFile(context)) {
          if (fs.statSync(context).size > 65536 || typeof read(context) !== 'object') throw Error('Invalid project manifest');
          copyFile(context, path.join(dir, 'work-context.json'));
        }
        const filter = importPolicy(policy, custom);
        const rows = await inventory(root, filter);
        p.nasBytes = rows.reduce((n, f) => n + f.size, isFile(context) ? fs.statSync(context).size : 0);
        p.workingBytes = rows.reduce((n, f) => n + (selected(f.name, policy.include) ? f.size : 0), 0);
        freeSpace(data, p.nasBytes);
        for (const r of rows) {
          const destFile = safeFile(dir, r.name);
          copyFile(safeFile(root, r.name), destFile);
          if (await hashFile(destFile) !== r.hash) throw Error('Project changed during staging');
          if (r.executable) fs.chmodSync(destFile, 0o700);
        }
        // Also catch edits, deletions and additions after each original was read.
        if (JSON.stringify(await inventory(root, filter)) !== JSON.stringify(rows) ||
            isFile(context) !== isFile(path.join(dir, 'work-context.json')) ||
            (isFile(context) && await hashFile(context) !== await hashFile(path.join(dir, 'work-context.json'))))
          throw Error('Project changed during staging');
      } else if (!['hold', 'chat'].includes(mode)) throw Error('Unsupported project policy');
      p.mode = mode;
      modes[mode]++;
      db.prepare('INSERT INTO central_projects VALUES (?,?)').run(p.target, JSON.stringify(policy));
    }
    if (options.native) for (const o of owners.values()) {
      if (/^[\w.:~-]{1,256}$/.test(o.id)) db.prepare('INSERT OR IGNORE INTO central_sessions VALUES (?,?,?,?)').run(o.id, o.agent, worker, o.id);
    }
    db.exec('COMMIT');
    const after = checkedDB(db);
    if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('Row count mismatch');
    db.close(); db = null;
    const marker = path.join(state, 'central-source.json');
    write(marker, { ready: false, serverId: store.id });
    const files = await hashes(data);
    counts.uploads = Object.keys(files).filter(f => f.startsWith('handoff/uploads/')).length;
    const sourceUploads = await hashes(path.join(source, 'uploads'));
    if (Object.keys(sourceUploads).length !== counts.uploads ||
        Object.entries(sourceUploads).some(([k, v]) => files['handoff/uploads/' + k]?.sha256 !== v.sha256)) throw Error('Attachment mismatch');
    const changed = JSON.stringify(stamp()) !== JSON.stringify(startStamp);
    const serverId = store.id;
    write(path.join(pc, 'config.json'), { workerId: worker, serverId, bindings, cacheGiB: 2 });
    write(path.join(work, 'paths.json'), [...paths.values()]);
    const report = { serverId, counts, tables: before, modes, changed, preview: !!options.preview, login: login.authStatus(state).hasPassword,
      files: Object.keys(files).length, bytes: Object.values(files).reduce((n, f) => n + f.bytes, 0) };
    if (!changed && !options.preview) {
      fs.writeFileSync(marker, JSON.stringify({ ready: true, serverId }) + '\n', { mode: 0o600, flush: true });
      const meta = files['handoff/state/central-source.json'];
      report.bytes -= meta.bytes;
      meta.sha256 = await hashFile(marker);
      meta.bytes = fs.statSync(marker).size;
      report.bytes += meta.bytes;
    }
    write(path.join(work, 'manifest.json'), { ...report, keyDigest: await hashFile(secret), directories: directoryList(data), files });
    if (changed && !options.preview) throw Error('The source changed. Keep the old server active and stage a fresh copy after draining work.');
    write(path.join(work, 'report.json'), report);
    return report;
  } finally {
    db?.close();
    from.close();
    if (oldKey === undefined) delete process.env.AGENTCHAT_MASTER_KEY_FILE;
    else process.env.AGENTCHAT_MASTER_KEY_FILE = oldKey;
    if (oldVault === undefined) delete process.env.AGENTCHAT_VAULT_FILE;
    else process.env.AGENTCHAT_VAULT_FILE = oldVault;
  }
}

async function verify(work) {
  const data = path.join(work, 'data');
  const manifest = read(path.join(work, 'manifest.json'));
  const keyFile = path.join(work, 'keys/master.key');
  if (!isFile(keyFile) || !manifest.keyDigest || manifest.keyDigest !== await hashFile(keyFile)) throw Error('Master key verification failed');
  const files = await hashes(data);
  if (manifest.directories && JSON.stringify(directoryList(data)) !== JSON.stringify(manifest.directories))
    throw Error('Directory verification failed');
  if (Object.keys(files).length !== Object.keys(manifest.files).length ||
      Object.entries(files).some(([k, v]) => manifest.files[k]?.sha256 !== v.sha256)) throw Error('File verification failed');
  const db = new DatabaseSync(path.join(data, 'handoff/state/work-versions.sqlite'), { readOnly: true });
  let verifiedJournal;
  try {
    verifiedJournal = checkProtectedState(db, path.join(data, 'handoff/state'), keyFile);
    if (JSON.stringify(checkedDB(db)) !== JSON.stringify(manifest.tables) ||
        db.prepare("SELECT value FROM central_meta WHERE name='server'").get().value !== manifest.serverId) throw Error('Database verification failed');
  } finally { db.close(); }
  return { verified: Object.keys(files).length, verifiedJournal, changed: manifest.changed, preview: manifest.preview, bytes: manifest.bytes };
}

// Cold rollback point, including project originals. Keep the keys outside
// /data and never copy a tailnet identity, a WebView profile or a login cookie.
// Restore produces a NEW standby instance and re-checks the full manifest.
async function cold({ from, out, restore = false }) {
  const root = fs.realpathSync(from), work = path.resolve(out);
  checkNewDestination(work, root);
  const source = path.join(root, 'data'), data = path.join(work, 'data');
  const sourceState = path.join(source, 'handoff/state');
  const marker = path.join(sourceState, 'central-active.json');
  if (restore) await verify(root);
  if (fs.existsSync(marker) && read(marker).active !== false) throw Error('Switch to standby and stop the container before taking a cold copy');
  const keyFile = path.join(root, 'keys/master.key');
  if (!isFile(keyFile) || !isFile(path.join(sourceState, 'work-versions.sqlite'))) throw Error('Missing central state or master key');
  const before = await hashes(source);
  const directories = directoryList(source);
  for (const name of directories) mkdir(path.join(data, name));
  const dir = path.join(data, 'handoff/state');
  mkdir(dir);
  for (const folder of ['keys', 'backups', 'tls', 'network-state']) mkdir(path.join(work, folder));
  const secret = path.join(work, 'keys/master.key');
  copyFile(keyFile, secret);
  for (const [name, expected] of Object.entries(before)) {
    if (/^handoff\/state\/(?:webchat-logins\.json|work-versions\.sqlite-shm)$/.test(name)) continue;
    const file = path.join(data, name), src = path.join(source, name);
    copyFile(src, file);
    if (expected.sha256 !== await hashFile(file)) throw Error('Changed source during cold copy');
    if (fs.statSync(src).mode & 0o111) fs.chmodSync(file, 0o700);
  }
  const db = new DatabaseSync(path.join(dir, 'work-versions.sqlite'));
  let tables, serverId;
  try {
    db.exec('PRAGMA journal_mode=DELETE');
    tables = checkedDB(db);
    serverId = db.prepare("SELECT value FROM central_meta WHERE name='server'").get().value;
    if (db.prepare("SELECT 1 FROM central_jobs WHERE phase!='done'").get()) throw Error('Drain pending work before a cold rollback');
    if (fs.existsSync(marker) && read(marker).id !== serverId) throw Error('Unexpected coordinator identity');
    if (restore && read(path.join(root, 'manifest.json')).serverId !== serverId) throw Error('Unexpected backup identity');
  } finally { db.close(); }
  if (JSON.stringify(directoryList(source)) !== JSON.stringify(directories) ||
      JSON.stringify(await hashes(source)) !== JSON.stringify(before) || await hashFile(keyFile) !== await hashFile(secret))
    throw Error('The source changed during the cold copy');
  const files = await hashes(data);
  const report = { serverId, tables, changed: false, preview: isFile(path.join(dir, 'central-source.json')) &&
    !read(path.join(dir, 'central-source.json')).ready, bytes: Object.values(files).reduce((total, f) => total + f.bytes, 0) };
  write(path.join(work, 'manifest.json'), { ...report, keyDigest: await hashFile(secret), directories: directoryList(data), files });
  await verify(work);
  return { ...report, files: Object.keys(files).length, standby: true };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = k => args.includes(k) ? args[args.indexOf(k) + 1] : undefined;
  const run = async () => {
    if (args[0] === 'size' && get('--plan')) return measure(read(get('--plan')));
    if (args[0] === 'verify' && get('--out')) return verify(path.resolve(get('--out')));
    if (['snapshot', 'restore'].includes(args[0]) && get('--from') && get('--out'))
      return cold({ from: get('--from'), out: get('--out'), restore: args[0] === 'restore' });
    if (args[0] !== 'stage' || !['--handoff', '--db', '--master-key', '--out'].every(get))
      throw Error('size --plan FILE | stage --handoff PATH --db FILE --master-key FILE --out NEW_PATH [--plan FILE] [--password-file FILE] [--bind-existing] [--native] [--preview]  |  verify --out PATH  |  snapshot/restore --from PATH --out NEW_PATH');
    return stage({ handoff: get('--handoff'), db: get('--db'), masterKey: get('--master-key'), out: get('--out'),
      passwordFile: get('--password-file'), loginHash: get('--login-hash'), worker: get('--worker-id'), uploadPrefix: get('--upload-prefix'),
      projects: get('--plan') ? read(get('--plan')) : {}, bindExisting: args.includes('--bind-existing'),
      native: args.includes('--native'), preview: args.includes('--preview') });
  };
  run().then(report => console.log(JSON.stringify(report, null, 2)), e => { console.error(e.message); process.exitCode = 1; });
}
module.exports = { stage, verify, cold, hashes, checkedDB, measure };
