'use strict';
// Execution and delivery are deliberately separate. Only delivery is retryable.
// A process restart cannot prove whether a CLI already acted on a request.
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: pause } = require('node:timers/promises');
const { bytes, digest, inventory } = require('./workspace-files');
const { prepareCheckout, uploadCheckout } = require('./worker-checkout');
const { location, closeSlot } = require('./working-slot');
const { runTurn } = require('./worker-turn');
const { T } = require('../server/i18n');

function save(file, state) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600, flush: true });
  fs.renameSync(file + '.tmp', file);
}

function centralWorker({ api, home, workerId, opts, running, studio }) {
  const active = new Map();
  const pending = path.join(home, 'pending');
  const runs = path.join(home, 'runs');
  const warn = e => opts.onWaiting?.(e);
  const delay = Math.max(150, Number(opts.reconnectMs) || 1500);
  const transient = e => !e.status || e.status >= 500 || [408, 429].includes(e.status);
  const stateFile = id => {
    if (!/^ct-[a-f0-9-]+$/.test(id)) throw Error('Invalid task');
    return path.join(pending, id + '.json');
  };
  function channel(task) {
    const auth = { taskId: task.taskId, workerId, claim: task.claim };
    const post = (op, b) => api('/api/cluster/' + op, { ...b, ...auth });
    async function send(op, body) {
      if (!['stream', 'complete', 'relay', 'approval'].includes(op)) return post(op, body);
      const raw = Buffer.from(JSON.stringify(body));
      if (raw.length < 900000) return post(op, body);
      const head = { action: op, digest: digest(raw) };
      let offset = 0;
      while (offset < raw.length) {
        const r = await post('packet', { ...head, offset, data: raw.subarray(offset, offset + bytes).toString('base64') });
        if (!Number.isSafeInteger(r.next) || r.next <= offset || r.next > raw.length) throw Error('Packet was not acknowledged');
        offset = r.next;
      }
      return post('packet', { ...head, offset, end: true });
    }
    return async (op, body = {}) => {
      let backoff = delay;
      for (;;) {
        try { return await send(op, body); }
        catch (e) {
          // A lost tool response might have changed another conversation.
          if (!running() || ['relay', 'approval', 'control'].includes(op) || !transient(e)) throw e;
          await pause(backoff);
          backoff = Math.min(backoff * 2, 10000);
          if (op === 'complete') {
            const r = await post('receipt', {}).catch(() => null);
            if (r?.confirmed) return { ok: true, confirmed: true };
          }
        }
      }
    };
  }

  function follow(call, listener) {
    let closed = false, timer, ack;
    const tick = async () => {
      try {
        const r = await call('control', ack);
        ack = undefined;
        if (closed) return;
        if (r.stop) listener.stop();
        const m = r.messages?.[0];
        if (m && listener.steer) {
          try {
            const result = await listener.steer(m.text);
            ack = { ack: m.id, ok: !!result?.ok, error: result?.error };
          } catch (e) { ack = { ack: m.id, ok: false, error: e.message }; }
        }
      } catch (e) { if (e.status === 409) listener.stop(); }
      if (!closed && running()) timer = setTimeout(tick, ack ? 1 : (opts.controlMs || 1000));
    };
    void tick();
    return () => { closed = true; clearTimeout(timer); };
  }

  function stream(task, call) {
    const dir = path.join(pending, task.taskId + '.progress');
    return require('./worker-stream').workerStream(dir, call);
  }

  async function cleanUp(state) {
    const { task } = state;
    await closeSlot(home, task, state);
    const { keep } = state;
    const dir = path.join(runs, task.taskId);
    const file = stateFile(task.taskId);
    if (!keep && fs.existsSync(dir)) {
      if (fs.realpathSync(dir) !== path.join(fs.realpathSync(runs), task.taskId)) throw Error('Invalid checkout folder');
      fs.rmSync(dir, { recursive: true, force: true });
    }
    if (keep && fs.existsSync(dir)) {
      save(path.join(dir, 'recovery.json'), { task: task.taskId, status: state.outcome.error || 'Local files kept', nas: task.central.cwd });
    }
    const progress = path.join(pending, task.taskId + '.progress');
    if (fs.existsSync(progress) && fs.realpathSync(progress) === path.join(fs.realpathSync(pending), task.taskId + '.progress'))
      fs.rmSync(progress, { recursive: true, force: true });
    fs.unlinkSync(file);
  }

  async function deliver(state, call) {
    const { task, outcome } = state;
    const file = stateFile(task.taskId);
    const dir = path.join(runs, task.taskId);
    const policy = task.central.policy;
    if (state.phase === 'publish') {
      const check = { cwd: location(home, task), dir, task, verify: hash => { state.verified = hash; },
        data: JSON.parse(fs.readFileSync(path.join(dir, 'baseline.json'), 'utf8')), transfer: part => call('transfer', part) };
      try {
        if (policy.mode === 'studio') Object.assign(outcome.result, await studio.publish(task, check.cwd));
        else if (policy.mode !== 'bound') {
          outcome.result.changedFiles = await uploadCheckout(check);
          const outside = [];
          const files = await inventory(check.cwd, policy, name => outside.push(name));
          state.verified ||= digest(JSON.stringify(check.data.files));
          if (outside.length || digest(JSON.stringify(files)) !== state.verified) {
            state.keep = true;
            outcome.result.retained = true;
          }
        }
        outcome.result.published = true;
      } catch (e) {
        if (!running() && transient(e)) throw e;
        state.keep = true;
        outcome.ok = false;
        outcome.error = e.message + ' · ' + dir;
        outcome.result.retained = true;
      }
      state.phase = 'report';
      save(file, state);
    }
    const ack = await call('complete', outcome);
    if (!ack.confirmed) throw Error('No durable receipt');
    await cleanUp(state);
  }

  async function execute(task) {
    const call = channel(task);
    const file = stateFile(task.taskId);
    const state = { workerId, phase: 'claim', task, keep: false, delivery: require('node:crypto').randomBytes(16).toString('hex') };
    fs.mkdirSync(pending, { recursive: true, mode: 0o700 });
    if (fs.existsSync(file)) throw Error('Pending claim already exists');
    fs.writeFileSync(file, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
    if (!(await call('accepted', { delivery: state.delivery })).ok) {
      fs.unlinkSync(file);
      return;
    }
    state.phase = 'executing';
    save(file, state);
    const listener = { stop() { this.cancelled = true; } };
    const stopFollowing = follow(call, listener);
    const events = stream(task, call);
    let lease;
    try {
      const profiles = opts.profiles || require('../server/cli-profiles').createProfiles();
      const selected = task.central.account;
      if (selected && (selected.worker !== workerId || selected.agent !== task.requireAgent || selected.id === 'auto'))
        throw Error('Invalid PC account');
      const profile = selected || profiles.find(task.requireAgent, 'auto');
      lease = profiles.use(task.requireAgent, profile.id, profile.generation);
      const check = await prepareCheckout({ task, transfer: part => call('transfer', part), home,
        bindings: opts.bindings, cacheBytes: opts.cacheBytes });
      if (task.central.policy.mode === 'studio') await studio.checkout(task, check.cwd);
      if (lease.verify) {
        const { createCliAuth, verifyAgyLogin } = require('../server/cli-auth');
        const cli = require('../server/cli-runtime').createCliRuntime({
          HOME: require('node:os').homedir(), APP_ROOT: path.resolve(__dirname, '../..'), LOG: path.join(check.dir, 'log'),
        });
        const auth = opts.accountAuth || createCliAuth({ ...cli, bins: { antigravity: cli.AGY_BIN }, profiles });
        await verifyAgyLogin(profiles, auth, profile.generation);
      }
      if (listener.cancelled || !running()) throw Error(T('사용자가 중단'));
      const closeWatch = require('./worker-changes').watchChanges({ cwd: check.cwd, task, emitLine: events.emitLine });
      let changes;
      const { ok, error, ...result } = await runTurn({
        task, accountEnv: lease.env, check, workerId, call, ...events, executor: opts.agentExecutor, register: actions => Object.assign(listener, actions),
      }).finally(() => { changes = closeWatch(); });
      if (task.central.policy.mode === 'bound') result.changedFiles = changes;
      if (task.requireAgent === 'codex' && result.nativeSession && (!opts.agentExecutor || opts.codexSessions)) {
        const sessions = opts.codexSessions || path.join(lease.env.CODEX_HOME || process.env.CODEX_HOME || path.join(require('node:os').homedir(), '.codex'), 'sessions');
        try { result.childUsage = await require('./worker-usage').childMeasurements(sessions, result.nativeSession); }
        catch { /* A temporarily unavailable CLI store must not discard this turn. */ }
      }
      state.outcome = { ok, error: error || null, result: { ...result, workerId } };
      state.phase = ok ? 'publish' : 'report';
      state.keep = !ok;
    } catch (e) {
      state.keep = true;
      state.phase = 'report';
      state.outcome = { ok: false, error: e.message, result: { retained: true } };
    } finally { lease?.release(); stopFollowing(); }
    events.flush();
    // The CLI has ended. Durably mark that boundary even if the NAS is down.
    save(file, state);
    await events.done();
    await deliver(state, call);
  }

  function track(id, fn) {
    if (active.has(id)) return active.get(id);
    const operation = fn().catch(warn).finally(() => active.delete(id));
    active.set(id, operation);
    return operation;
  }

  function recover() {
    if (!fs.existsSync(pending)) return;
    for (const name of fs.readdirSync(pending)) {
      if (!/^ct-[a-f0-9-]+\.json$/.test(name)) continue;
      const id = name.slice(0, -5);
      track(id, async () => {
        const state = JSON.parse(fs.readFileSync(stateFile(id), 'utf8'));
        if (state.workerId !== workerId || state.task.taskId !== id) return;
        const call = channel(state.task);
        const receipt = await call('receipt');
        if (receipt.confirmed) return cleanUp(state);
        if (!receipt.active) return;
        if (state.phase === 'claim') {
          if (!(await call('accepted', { delivery: state.delivery })).ok) return fs.unlinkSync(stateFile(id));
          state.phase = 'executing';
        }
        if (state.phase === 'executing') {
          // The process that held this job is gone. Do not run it again or
          // publish an incomplete workspace. Keep its files for inspection.
          state.keep = true;
          state.phase = 'report';
          state.outcome = { ok: false, error: T('PC 워커가 실행 중 종료되었습니다. 작업 사본을 보존했습니다. {0}', path.join(runs, id)),
            result: { retained: true } };
          save(stateFile(id), state);
        }
        await stream(state.task, call).replay();
        return deliver(state, call);
      });
    }
  }
  return { active: () => [...active.keys()], run: task => track(task.taskId, () => execute(task)), recover };
}

module.exports = { centralWorker };
