'use strict';
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { cliCommand } = require('./cli-command');
const { cleanChildEnv } = require('./cli-runtime');
const { createCatalogCache, effortNames, MODEL_TOKEN } = require('./model-choices');
const { killTree } = require('./kill-tree');

// Use the same model/list RPC as a Codex client. No thread or turn is created.
function queryCodexModels(bin) {
  return new Promise((resolve, reject) => {
    const child = spawn(...cliCommand(bin, ['app-server']), {
      stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
      env: cleanChildEnv({ AGENTS_HANDOFF_SKIP: '1' }),
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let requestId = 1;
    const list = [];
    const cursors = new Set();
    let done = false;
    function stop() {
      if (child.exitCode === null && child.signalCode === null) killTree(child.pid, () => child.kill());
    }
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      if (error) { stop(); reject(error); }
      else {
        const grace = setTimeout(stop, 1000);
        grace.unref();
        child.once('exit', () => clearTimeout(grace));
        resolve(list);
      }
    }
    const timeout = setTimeout(() => finish(Error('Codex model list timed out')), 8000);
    function send(message) { child.stdin.write(JSON.stringify(message) + '\n'); }
    child.on('error', finish);
    child.stdin.on('error', finish);
    child.on('close', () => finish(Error('Codex exited before returning its model list')));
    lines.on('line', line => {
      if (done) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || msg.id !== requestId || msg.method) return;
      if (msg.error) return finish(Error(msg.error.message || 'Codex model list failed'));
      if (requestId === 1) {
        send({ method: 'initialized' });
        send({ id: ++requestId, method: 'model/list', params: { limit: 100 } });
        return;
      }
      if (!Array.isArray(msg.result?.data)) return finish(Error('Invalid Codex model list'));
      for (const item of msg.result.data) {
        if (!item || item.hidden || typeof item.model !== 'string' || !MODEL_TOKEN.test(item.model)) continue;
        list.push({
          slug: item.model, name: String(item.displayName || item.model), default_level: effortNames([item.defaultReasoningEffort])[0] || '',
          levels: effortNames(Array.isArray(item.supportedReasoningEfforts)
            ? item.supportedReasoningEfforts.map(level => typeof level === 'string' ? level : level?.reasoningEffort) : []),
          ...(item.isDefault ? { isDefault: true } : {}),
        });
      }
      const cursor = msg.result.nextCursor;
      if (!cursor) return finish();
      if (cursors.has(cursor)) return finish(Error('Repeated Codex model list cursor'));
      cursors.add(cursor);
      send({ id: ++requestId, method: 'model/list', params: { limit: 100, cursor } });
    });
    send({ id: requestId, method: 'initialize', params: { clientInfo: { name: 'agent_chat', title: 'Agent Chat', version: '1.0.0' } } });
  });
}

// The server and worker each keep the result from their own CLI. Another app may
// rewrite ~/.codex/models_cache.json whenever it opens or refreshes its model list.
function createCodexModelList({ query = queryCodexModels, ...options }) {
  return createCatalogCache({ ...options, query });
}

module.exports = { createCodexModelList, queryCodexModels };
