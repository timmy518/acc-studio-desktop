'use strict';
// Run inside the central container. Neither an external browser nor a worker
// can change which server accepts writes.
const path = require('node:path');
const fs = require('node:fs');
const vault = require('../src/auth/secret-vault');
const { randomUUID } = require('node:crypto');
const os = require('node:os');

// Issue a distinct worker profile without exporting the server master key,
// printing a credential or copying any sessions or existing PC bindings.
function enroll(id, token, parent = os.tmpdir()) {
  if (!/^[a-f0-9-]{36}$/i.test(id) || !token) throw Error('Missing coordinator identity');
  const folder = fs.mkdtempSync(path.join(parent, 'acc-worker-'));
  const config = { serverId: id, workerId: 'w-' + randomUUID(), cacheGiB: 2, bindings: {} };
  const prev = process.env.AGENTCHAT_MASTER_KEY_FILE;
  const previousVault = process.env.AGENTCHAT_VAULT_FILE;
  delete process.env.AGENTCHAT_MASTER_KEY_FILE;
  delete process.env.AGENTCHAT_VAULT_FILE;
  try {
    fs.mkdirSync(path.join(folder, 'state'), { mode: 0o700 });
    vault.setSecret(path.join(folder, 'state'), 'cluster.token', token);
    fs.writeFileSync(path.join(folder, 'config.json'), JSON.stringify(config) + '\n', { flag: 'wx', mode: 0o600, flush: true });
    return { folder, workerId: config.workerId, serverId: id };
  } finally {
    if (prev !== undefined) process.env.AGENTCHAT_MASTER_KEY_FILE = prev;
    if (previousVault !== undefined) process.env.AGENTCHAT_VAULT_FILE = previousVault;
  }
}

async function main(action, id) {
  const base = 'http://127.0.0.1:' + Number(process.env.PORT || 47862);
  const res = await fetch(base + '/api/central/identity', { redirect: 'error' });
  if (!res.ok) throw Error('The coordinator is not reachable');
  const info = await res.json();
  if (action === 'status') return info;
  if (!['activate', 'rollback', 'enroll'].includes(action) || !id || id !== info.id) throw Error('Use status, enroll <server-id>, activate <server-id> or rollback <server-id>');
  const state = path.join(process.env.NAS_DATA_DIR || '/data', 'handoff', 'state');
  const localKey = '/home/node/.agentchat/master.key';
  if (fs.existsSync(localKey)) process.env.AGENTCHAT_MASTER_KEY_FILE = localKey;
  const token = vault.getSecret(state, 'cluster.token');
  if (!token) throw Error('The local deployment key is missing');
  if (action === 'enroll') return enroll(id, token);
  const r = await fetch(base + '/api/central/switch', {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'X-Agent-Chat': '1', 'X-Cluster-Token': token },
    body: JSON.stringify({ action, id }),
  });
  const result = await r.json();
  if (!r.ok) throw Error(result.error);
  return result;
}

if (require.main === module) main(...process.argv.slice(2)).then(r => console.log(JSON.stringify(r, null, 2)),
  e => { console.error(e.message); process.exitCode = 1; });
module.exports = { main, enroll };
