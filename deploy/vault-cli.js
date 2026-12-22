'use strict';
// Safe CLI for managing AgentChat AES-256-GCM Secret Vault (master.key + secrets.enc.json)
// and one-way scrypt web login password + one-time recovery code (login-auth.json).
// NEVER prints plaintext secrets, partial characters, or secret lengths.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vault = require('../src/auth/secret-vault');
const loginAuth = require('../src/auth/login-auth');

function arg(args, flag) {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
}

function readHiddenLine(promptText) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(promptText);
    let buf = '';
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY && typeof stdin.setRawMode === 'function') stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (stdin.isTTY && typeof stdin.setRawMode === 'function') stdin.setRawMode(!!wasRaw);
      stdin.pause();
    };
    const onData = chunk => {
      for (const ch of chunk) {
        if (ch === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(Error('취소되었습니다.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          stdout.write('\n');
          resolve(buf);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buf.length > 0) {
            const chars = Array.from(buf);
            chars.pop();
            buf = chars.join('');
            stdout.write('\b \b');
          }
          continue;
        }
        if (ch >= ' ') {
          buf += ch;
          stdout.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

function readAllStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', d => { data += d; });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const stateDir = path.resolve(arg(rest, '--state') || process.env.AGENTS_STATE_DIR || '/data/handoff/state');
  const masterKey = arg(rest, '--master-key');
  if (masterKey) process.env.AGENTCHAT_MASTER_KEY_FILE = path.resolve(masterKey);
  else if (process.env.ACC_NAS_CENTRAL === '1' && fs.existsSync('/home/node/.agentchat/master.key'))
    process.env.AGENTCHAT_MASTER_KEY_FILE = '/home/node/.agentchat/master.key';

  if (cmd === 'init-key') {
    const mp = vault.masterKeyPath(stateDir);
    if (fs.existsSync(mp)) {
      const st = vault.vaultStatus(stateDir);
      console.log(JSON.stringify({ ok: true, existed: true, masterKeyPath: mp, keyId: st.keyId }, null, 2));
      return;
    }
    fs.mkdirSync(path.dirname(mp), { recursive: true });
    const raw = crypto.randomBytes(32);
    fs.writeFileSync(mp, raw.toString('base64') + '\n', { mode: 0o600 });
    const st = vault.vaultStatus(stateDir);
    console.log(JSON.stringify({ ok: true, created: true, masterKeyPath: mp, keyId: st.keyId }, null, 2));
    return;
  }

  if (cmd === 'status') {
    console.log(JSON.stringify({
      ...vault.vaultStatus(stateDir),
      masterKeyPath: vault.masterKeyPath(stateDir),
      vaultPath: vault.vaultPath(stateDir),
      loginAuth: loginAuth.authStatus(stateDir)
    }, null, 2));
    return;
  }

  if (cmd === 'auth-status') {
    console.log(JSON.stringify({ ok: true, ...loginAuth.authStatus(stateDir) }, null, 2));
    return;
  }

  if (cmd === 'set-password') {
    const jsonOut = rest.includes('--json');
    const newRecovery = rest.includes('--new-recovery');
    const useStdin = rest.includes('--stdin');
    let pw = '';
    if (process.env.VAULT_NEW_PASSWORD) {
      pw = process.env.VAULT_NEW_PASSWORD;
    } else if (useStdin || !process.stdin.isTTY) {
      pw = (await readAllStdin()).split(/\r?\n/)[0] || '';
    } else {
      pw = await readHiddenLine('새 접속 비밀번호 (6자 이상): ');
      const pw2 = await readHiddenLine('새 접속 비밀번호 확인: ');
      if (pw.trim() !== pw2.trim()) throw Error('두 비밀번호가 서로 일치하지 않습니다.');
    }

    const r = loginAuth.setPassword(stateDir, pw, {
      generateRecovery: newRecovery,
      ensureRecovery: true,
      scrubLegacyVault: true
    });
    if (jsonOut || !process.stdin.isTTY) {
      console.log(JSON.stringify({
        ok: true,
        updatedAt: r.updatedAt,
        hasRecovery: r.hasRecovery,
        recoveryCode: r.recoveryCode
      }, null, 2));
    } else {
      console.log('\n✅ 접속 비밀번호가 단방향 해시(scrypt)로 저장되었습니다.');
      console.log('   - 컨테이너를 재시작하지 않아도 즉시 반영되며 기존 로그인/잠금은 초기화됩니다.');
      if (r.recoveryCode) {
        console.log('\n🔑 비상 복구 코드 (지금 한 번만 표시됩니다 — 안전한 곳에 보관하세요):');
        console.log(`   ${r.recoveryCode}`);
        console.log('   ※ 이 복구 코드도 서버에는 단방향 해시로만 저장됩니다.');
        console.log('   ※ 외부에서 비밀번호를 잊었을 때 로그인 화면의 [복구 코드로 재설정]에서 사용하세요.');
      } else {
        console.log('   - 기존 비상 복구 코드는 그대로 유지됩니다. (새로 발급하려면 --new-recovery 추가 또는 reset-recovery 실행)');
      }
    }
    return;
  }

  if (cmd === 'reset-recovery') {
    const jsonOut = rest.includes('--json');
    const r = loginAuth.rotateRecoveryCode(stateDir);
    if (jsonOut || !process.stdin.isTTY) {
      console.log(JSON.stringify({ ok: true, createdAt: r.createdAt, recoveryCode: r.recoveryCode }, null, 2));
    } else {
      console.log('\n🔑 새 비상 복구 코드가 발급되었습니다 (기존 코드는 폐기됨):');
      console.log(`   ${r.recoveryCode}`);
      console.log('   ※ 지금 한 번만 표시됩니다. 서버에는 단방향 해시로만 저장됩니다.');
    }
    return;
  }

  if (cmd === 'set') {
    const name = rest[0];
    if (name === 'live_view.token') {
      throw Error('웹 접속 비밀번호는 금고가 아니라 단방향 해시로 관리됩니다. 대신 `set-password` 명령을 사용하세요.');
    }
    const value = arg(rest, '--value') || process.env.VAULT_SECRET_VALUE || '';
    if (!name || name.startsWith('--')) throw Error('항목 이름을 지정하세요 (예: cluster.token, backup.passphrase, nas.password).');
    if (!value) throw Error('저장할 값을 --value 또는 VAULT_SECRET_VALUE 환경변수로 지정하세요.');
    console.log(JSON.stringify(vault.setSecret(stateDir, name, value), null, 2));
    return;
  }

  if (cmd === 'delete') {
    const name = rest[0];
    if (!name || name.startsWith('--')) throw Error('삭제할 항목 이름을 지정하세요.');
    console.log(JSON.stringify(vault.deleteSecret(stateDir, name), null, 2));
    return;
  }

  if (cmd === 'ensure-nas-tokens') {
    let createdCluster = false, createdLogin = false;
    let cTok = vault.getSecret(stateDir, 'cluster.token');
    if (!cTok) {
      cTok = crypto.randomBytes(24).toString('hex');
      vault.setSecret(stateDir, 'cluster.token', cTok);
      createdCluster = true;
    }
    const authSt = loginAuth.authStatus(stateDir);
    if (!authSt.hasPassword) {
      const initPw = crypto.randomBytes(12).toString('base64url');
      loginAuth.setPassword(stateDir, initPw, { ensureRecovery: false, scrubLegacyVault: true });
      createdLogin = true;
    }
    const st = vault.vaultStatus(stateDir);
    console.log(JSON.stringify({
      ok: true,
      keyId: st.keyId,
      createdCluster,
      createdLogin,
      authMode: 'scrypt'
    }, null, 2));
    return;
  }

  console.error('Usage: node deploy/vault-cli.js <status|auth-status|set-password|reset-recovery|init-key|set|delete|ensure-nas-tokens> [name] [--state dir] [--master-key file]');
  process.exit(1);
}

main().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
