'use strict';
// Real Dolt SQL version-controlled database engine (Area 5).
// Uses the native `dolt` CLI binary for per-agent-session DB branches, full SQL (DDL/DML/all types),
// row & schema diff, 3-way merge with conflict detection, and one-click rollback.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { findBin } = require('../ops/studio-bins');
const { quietEnv } = require('../ops/studio-gate');
const T = require('../core/studio-tree');

const execFileAsync = promisify(execFile);
const VALID_DB = /^[a-zA-Z][a-zA-Z0-9_-]{0,48}$/;
const VALID_BRANCH = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,80}$/;

const WRITE_SQL = /\b(?:insert|update|delete|create|alter|drop|truncate|replace|merge|rename|grant|revoke|set|use|load\s+data|load_file|into\s+(?:outfile|dumpfile)|call|dolt_(?:commit|checkout|reset|merge|branch|tag|clean|cherry_pick|revert|rebase|gc|purge|pull|push|fetch|clone|backup))\b/i;

function readonlySql(sql) {
  const deny = () => { throw Error('읽기 전용 모드에서는 조회 SQL 한 문장만 실행할 수 있습니다.'); };
  // Keep comment markers inside strings intact. Run the same comment-free
  // statement that was checked, and never accept executable MySQL comments.
  const token = /'(?:''|\\[\s\S]|[^'\\])*'|"(?:""|\\[\s\S]|[^"\\])*"|\x60(?:\x60\x60|[^\x60])*\x60|\/\*[\s\S]*?\*\/|(?:--|#)[^\r\n]*|[^'"\x60#/-]+|-(?!-)|\/(?!\*)/gy;
  let statement = '', code = '', offset = 0;
  while (offset < sql.length) {
    const match = token.exec(sql);
    if (!match) deny();
    const part = match[0];
    offset = token.lastIndex;
    if (/^\/\*(?:M)?!/i.test(part)) deny();
    if (/^(?:\/\*|--|#)/.test(part)) {
      statement += ' ';
      code += ' ';
    } else {
      statement += part;
      // Quoted names and strings are data. Still recognize a quoted function call.
      if (/^\x60(?:dolt_\w+|load_file)\x60$/i.test(part)) code += '\x00';
      else code += /^['"\x60]/.test(part) ? '?' : part;
    }
  }
  code = code.trim().replace(/;$/, '');
  if (!/^(select|show|describe|desc|explain|with)\b/i.test(code) || code.includes(';') || WRITE_SQL.test(code) ||
      /(?:\bdolt_\w+|\x00)\s*\(/i.test(code)) deny();
  return statement;
}

function doltBin() {
  const bin = findBin('dolt');
  if (!bin) throw Error('Dolt 바이너리가 설치되어 있지 않습니다.');
  return bin;
}

function dbDir(s, p, dbName = 'maindb') {
  if (!VALID_DB.test(dbName)) throw Error('DB 이름은 영문자로 시작하는 1–49자(영숫자/_/-)여야 합니다.');
  return path.join(s.v.state, 'dolt', T.digest(Buffer.from(p)).slice(0, 12), dbName);
}

async function runDolt(cwd, args, timeout = 30000) {
  const bin = doltBin();
  const env = { ...quietEnv(), DOLT_CLI_NO_PAGER: '1', NO_COLOR: '1' };
  for (const k of ['HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'DOLT_ROOT_PATH']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  const r = await execFileAsync(bin, args, {
    cwd, env, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024
  });
  return { stdout: r.stdout || '', stderr: r.stderr || '' };
}

function parseDoltJson(text) {
  const s = String(text || '').trim();
  if (!s) return { rows: [] };
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) return { statements: parsed, rows: parsed.at(-1)?.rows || [] };
    return parsed;
  } catch {
    // Multiple JSON objects concatenated on separate lines by multi-statement dolt sql
    const parts = [];
    let buf = '';
    for (const line of s.split(/\r?\n/)) {
      buf += line + '\n';
      try { parts.push(JSON.parse(buf)); buf = ''; } catch { /* accumulate */ }
    }
    if (parts.length) return { statements: parts, rows: parts.at(-1)?.rows || [] };
    return { raw: s, rows: [] };
  }
}

class DoltBridge {
  constructor(studio) {
    this.s = studio;
    this.locks = new Map();
  }

  available() { return !!findBin('dolt'); }

  // Per-database serialized lock so concurrent branches never collide on `dolt checkout`
  async withLock(p, dbName, fn) {
    const key = p + '\0' + dbName;
    const prev = this.locks.get(key) || Promise.resolve();
    let release;
    const next = new Promise(r => { release = r; });
    this.locks.set(key, prev.then(() => next));
    await prev;
    try { return await fn(); }
    finally {
      release();
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }

  async ensureDb(p, dbName = 'maindb') {
    const dir = dbDir(this.s, p, dbName);
    if (!fs.existsSync(path.join(dir, '.dolt'))) {
      fs.mkdirSync(dir, { recursive: true });
      await runDolt(dir, ['init', '--name', 'Work Versions', '--email', 'studio@localhost']);
    }
    return dir;
  }

  branchForTask(taskId) {
    return 'agent-' + String(taskId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  }

  async listBranchesRaw(dir) {
    const { stdout } = await runDolt(dir, ['sql', '-r', 'json', '-q', 'SELECT name, hash, latest_commit_message, latest_commit_date FROM dolt_branches ORDER BY name']);
    return parseDoltJson(stdout).rows || [];
  }

  async checkoutBranch(dir, branch, baseBranch = 'main', create = true) {
    if (!VALID_BRANCH.test(branch)) throw Error('잘못된 Dolt 브랜치 이름입니다.');
    const branches = await this.listBranchesRaw(dir);
    if (branches.some(b => b.name === branch)) {
      await runDolt(dir, ['checkout', branch]);
      return { created: false, branch };
    }
    if (!create || !VALID_BRANCH.test(baseBranch) || !branches.some(b => b.name === baseBranch)) throw Error('기준 Dolt 브랜치를 찾을 수 없습니다: ' + baseBranch);
    await runDolt(dir, ['checkout', '-b', branch, baseBranch]);
    return { created: true, branch };
  }

  async listDbs(p) {
    const root = path.join(this.s.v.state, 'dolt', T.digest(Buffer.from(p)).slice(0, 12));
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && fs.existsSync(path.join(root, d.name, '.dolt'))).map(d => d.name).sort();
  }

  async branches(p, dbName = 'maindb') {
    return this.withLock(p, dbName, async () => {
      const dir = await this.ensureDb(p, dbName);
      return { db: dbName, branches: await this.listBranchesRaw(dir) };
    });
  }

  async query(p, { db = 'maindb', branch = 'main', baseBranch = 'main', sql, readonly = false, commitMessage = '', createBranch = true }) {
    if (typeof sql !== 'string' || !sql.trim() || sql.length > 200000) throw Error('실행할 SQL을 입력하세요.');
    if (readonly) sql = readonlySql(sql);
    return this.withLock(p, db, async () => {
      const dir = await this.ensureDb(p, db);
      const bc = await this.checkoutBranch(dir, branch, baseBranch, createBranch);
      const { stdout } = await runDolt(dir, ['sql', '-r', 'json', '-q', sql]);
      const parsed = parseDoltJson(stdout);
      let committed = false, commitHash = null;
      if (!readonly) {
        const st = await runDolt(dir, ['status']);
        if (!/nothing to commit|working tree clean/i.test(st.stdout)) {
          await runDolt(dir, ['add', '-A']);
          const msg = (commitMessage || ('SQL on ' + branch + ': ' + sql.replace(/\s+/g, ' ').slice(0, 90))).trim();
          await runDolt(dir, ['commit', '-m', msg]);
          committed = true;
        }
      }
      const head = await runDolt(dir, ['sql', '-r', 'json', '-q', 'SELECT commit_hash, message, date FROM dolt_log LIMIT 1']);
      commitHash = parseDoltJson(head.stdout).rows?.[0]?.commit_hash || null;
      return { db, branch, branchCreated: bc.created, committed, commitHash, rows: parsed.rows || [], ...(parsed.statements ? { statements: parsed.statements.length } : {}) };
    });
  }

  async diff(p, { db = 'maindb', from = 'main', to }) {
    if (!to || !VALID_BRANCH.test(to) || !VALID_BRANCH.test(from)) throw Error('비교할 Dolt 브랜치를 지정하세요.');
    return this.withLock(p, db, async () => {
      const dir = await this.ensureDb(p, db);
      const summary = await runDolt(dir, ['sql', '-r', 'json', '-q', `SELECT * FROM dolt_diff_summary('${from}', '${to}')`]);
      const tables = parseDoltJson(summary.stdout).rows || [];
      const rowDiffs = {};
      for (const t of tables) {
        const tbl = t.to_table_name || t.from_table_name;
        if (!tbl || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tbl)) continue;
        try {
          const r = await runDolt(dir, ['sql', '-r', 'json', '-q', `SELECT * FROM dolt_diff('${from}', '${to}', '${tbl}') LIMIT 200`]);
          rowDiffs[tbl] = parseDoltJson(r.stdout).rows || [];
        } catch {
          rowDiffs[tbl] = [];
        }
      }
      let schemaDiff = '';
      try { schemaDiff = (await runDolt(dir, ['diff', '--schema', from, to])).stdout.trim(); } catch { /* ignore */ }
      return { db, from, to, summary: tables, rowDiffs, schemaDiff };
    });
  }

  async merge(p, { db = 'maindb', source, target = 'main', resolve = null, message = '' }) {
    if (!source || !VALID_BRANCH.test(source) || !VALID_BRANCH.test(target)) throw Error('병합할 Dolt 브랜치를 지정하세요.');
    return this.withLock(p, db, async () => {
      const dir = await this.ensureDb(p, db);
      await this.checkoutBranch(dir, target);
      try {
        const args = ['merge', source, '--no-ff', '-m', message || `Merge ${source} into ${target}`];
        const r = await runDolt(dir, args);
        return { ok: true, merged: true, db, source, target, output: r.stdout.trim() };
      } catch (e) {
        // Check for real merge conflicts
        let conflicts = [];
        try {
          const c = await runDolt(dir, ['sql', '-r', 'json', '-q', 'SELECT * FROM dolt_conflicts']);
          conflicts = parseDoltJson(c.stdout).rows || [];
        } catch { /* ignore */ }

        const tbls = conflicts.map(x => x.table);
        if (tbls.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(name) || name.startsWith('-'))) {
          await runDolt(dir, ['merge', '--abort']);
          throw Error('잘못된 Dolt 충돌 테이블 이름입니다.');
        }
        if (conflicts.length && (resolve === 'ours' || resolve === 'theirs')) {
          await runDolt(dir, ['conflicts', 'resolve', resolve === 'ours' ? '--ours' : '--theirs', ...tbls]);
          await runDolt(dir, ['add', '-A']);
          await runDolt(dir, ['commit', '-m', message || `Merge ${source} into ${target} (resolved ${resolve})`]);
          return { ok: true, merged: true, resolved: resolve, tables: tbls, db, source, target };
        }

        const details = {};
        for (const c of conflicts) {
          try {
            const rows = await runDolt(dir, ['sql', '-r', 'json', '-q', `SELECT * FROM \`dolt_conflicts_${c.table}\` LIMIT 100`]);
            details[c.table] = parseDoltJson(rows.stdout).rows || [];
          } catch { /* ignore */ }
        }
        // Abort cleanly so target branch stays uncorrupted until resolved
        try { await runDolt(dir, ['merge', '--abort']); } catch { /* ignore */ }
        if (conflicts.length) {
          return { ok: false, merged: false, conflict: true, db, source, target, conflicts, details, error: 'Dolt 병합 충돌이 발생했습니다. 충돌 행을 확인한 뒤 resolve(ours/theirs)로 병합하세요.' };
        }
        throw Error('Dolt 병합 실패: ' + (e.stderr || e.stdout || e.message));
      }
    });
  }

  async rollback(p, { db = 'maindb', branch = 'main', toCommit = null, dropBranch = false }) {
    if (!VALID_BRANCH.test(branch)) throw Error('잘못된 Dolt 브랜치 이름입니다.');
    return this.withLock(p, db, async () => {
      const dir = await this.ensureDb(p, db);
      if (dropBranch) {
        if (branch === 'main') throw Error('main 브랜치는 삭제할 수 없습니다.');
        await runDolt(dir, ['checkout', 'main']);
        await runDolt(dir, ['branch', '-D', branch]);
        return { ok: true, dropped: branch, db };
      }
      await this.checkoutBranch(dir, branch);
      const target = toCommit && /^[a-z0-9]{6,64}$/i.test(toCommit) ? toCommit : 'HEAD~1';
      await runDolt(dir, ['reset', '--hard', target]);
      const head = await runDolt(dir, ['sql', '-r', 'json', '-q', 'SELECT commit_hash, message, date FROM dolt_log LIMIT 3']);
      return { ok: true, db, branch, resetTo: target, log: parseDoltJson(head.stdout).rows || [] };
    });
  }

  async log(p, { db = 'maindb', branch = 'main', limit = 20 }) {
    return this.withLock(p, db, async () => {
      const dir = await this.ensureDb(p, db);
      await this.checkoutBranch(dir, branch);
      const n = Math.min(Math.max(Number(limit) || 20, 1), 100);
      const r = await runDolt(dir, ['sql', '-r', 'json', '-q', `SELECT commit_hash, committer, date, message FROM dolt_log LIMIT ${n}`]);
      return { db, branch, commits: parseDoltJson(r.stdout).rows || [] };
    });
  }
}

module.exports = { DoltBridge, dbDir };
