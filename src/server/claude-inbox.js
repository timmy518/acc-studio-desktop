'use strict';
// Puts a message into a running Claude Code session the way another Claude session's SendMessage does (Claude Code 2.1.339, checked
// 2026-12-09): every session registers ~/.claude/sessions/<pid>.json with its inbox (`messagingSocketPath`, a named pipe on Windows)
// and keeps a peer token in <pid>.<hash>.key. A client connects, sends {"type":"auth","token"} and then one user message line; the
// session reads it at its next tool round (an idle one starts a turn with it). The line format comes from a usage string inside the
// CLI, not from the public docs: tests/agent-messages keeps a regression check on it.
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net');

function createClaudeInbox(opts = {}) {
  const dirOf = () => opts.sessionsDir || process.env.CLAUDE_SESSIONS_DIR || path.join(os.homedir(), '.claude', 'sessions');
  // pid: the claude process of the turn; sessionId (when known) must match the registration, so a reused pid is never written to.
  function post(pid, sessionId, text, home) {
    const dir = home ? path.join(home, 'sessions') : dirOf();
    let reg = null; try { reg = JSON.parse(fs.readFileSync(path.join(dir, `${pid}.json`), 'utf8')); } catch (e) { return Promise.resolve({ ok: false, registering: true, error: 'Claude 세션 등록 정보를 찾지 못했다' }); }
    if (sessionId && reg.sessionId && reg.sessionId !== sessionId) return Promise.resolve({ ok: false, error: 'Claude 세션 등록 정보가 이 턴의 세션과 다르다' });
    const pipe = reg.messagingSocketPath; if (!pipe) return Promise.resolve({ ok: false, error: '이 Claude 세션에는 수신함이 없다' });
    let token = '';
    try { const k = fs.readdirSync(dir).find(f => f.startsWith(`${pid}.`) && f.endsWith('.key')); if (k) token = String(JSON.parse(fs.readFileSync(path.join(dir, k), 'utf8')).peerToken || ''); } catch (e) { token = ''; }
    if (!token) return Promise.resolve({ ok: false, registering: true, error: 'Claude 세션의 수신함 키를 찾지 못했다' });
    return new Promise(resolve => {
      let done = false;
      const sock = net.connect(pipe);
      const fin = r => { if (done) return; done = true; clearTimeout(t); try { sock.end(); } catch (e) { /* ignore */ } resolve(r); };
      const t = setTimeout(() => fin({ ok: false, error: 'Claude 수신함이 응답하지 않는다' }), 5000);
      sock.on('error', e => fin({ ok: false, error: 'Claude 수신함 연결 실패: ' + e.message }));
      sock.on('connect', () => {
        sock.write(JSON.stringify({ type: 'auth', token }) + '\n');
        setTimeout(() => {
          if (done) return;
          sock.write(JSON.stringify({ type: 'user', message: { role: 'user', content: String(text) } }) + '\n', err => {
            if (err) return fin({ ok: false, error: 'Claude 수신함에 쓰지 못했다: ' + err.message });
            setTimeout(() => fin({ ok: true, via: 'inbox' }), 200);
          });
        }, 200);
      });
    });
  }
  return { post, dirOf };
}

module.exports = { createClaudeInbox };
