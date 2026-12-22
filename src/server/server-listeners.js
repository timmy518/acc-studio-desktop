'use strict';

const http = require('node:http');
const net = require('node:net');

function listenAddress(argv = process.argv, env = process.env) {
  const PORT = Number((argv.slice(2).find(a => /^\d+$/.test(a))) || env.PORT || 47862);
  const LAN = argv.includes('--lan') || /^(0\.0\.0\.0|::)$/.test(env.LIVE_VIEW_HOST || '');
  const HOSTNAME = LAN ? '0.0.0.0' : (env.LIVE_VIEW_HOST || '127.0.0.1');
  return { PORT, LAN, HOSTNAME };
}

function proxyOptions(PORT, argv = process.argv, env = process.env) {
  const TRUST_PROXY = argv.includes('--proxy') || env.LIVE_VIEW_PROXY === '1';
  if (argv.includes('--tunnel-port')) {
    console.error('--tunnel-port 에는 값을 = 로 붙여 주세요. 예: --tunnel-port=47864');
    process.exit(2);
  }
  const arg = argv.find(x => x.startsWith('--tunnel-port='));
  const value = arg ? arg.slice('--tunnel-port='.length) : env.AGENTCHAT_TUNNEL_PORT;
  if (value === undefined || value === '') return { TRUST_PROXY, TUNNEL_PORT: 0 };
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535 || n === PORT) {
    console.error('터널 포트 값이 맞지 않습니다: ' + value + ' (1~65535, 서버 포트 ' + PORT + '와 달라야 합니다)');
    process.exit(2);
  }
  return { TRUST_PROXY, TUNNEL_PORT: n };
}

// On Windows different processes can listen on 0.0.0.0 and 127.0.0.1 at the same
// port. Check loopback first so clients and the MCP helpers reach one server.
function whenPortFree(server, PORT, start) {
  server.on('error', e => {
    console.error(e.code === 'EADDRINUSE' ? `포트 ${PORT} 을 이미 다른 프로그램이 쓰고 있어 서버를 띄우지 못했습니다.` : `서버 오류: ${e.message}`);
    process.exit(e.code === 'EADDRINUSE' ? 3 : 1);
  });
  const probe = net.connect({ host: '127.0.0.1', port: PORT });
  let settled = false;
  const done = busy => {
    if (settled) return;
    settled = true;
    probe.destroy();
    if (!busy) return start();
    console.error(`이 PC에서 이미 ${PORT} 포트로 서버가 돌고 있어 새로 띄우지 않습니다. ACC Studio가 떠 있다면 브라우저에서 http://localhost:${PORT} 을 열면 됩니다.`);
    process.exit(3);
  };
  probe.setTimeout(2000, () => done(false));
  probe.once('connect', () => done(true));
  probe.once('error', () => done(false));
}

function startListeners({
  address: { PORT, LAN, HOSTNAME },
  proxy: { TRUST_PROXY, TUNNEL_PORT },
  startup: { LOG, CLAUDE_BIN, CODEX_BIN, AGY_BIN, AGY_PRINT, defaultCwd, TOKEN_FILE, LOGIN_GLOBAL_LIMIT },
  handleRequest, reqTrust, lanAddresses, onReady,
}) {
  const server = http.createServer(handleRequest);
  if (server.listening) return;
  whenPortFree(server, PORT, () => server.listen(PORT, HOSTNAME, () => {
    console.log(`ACC Studio: http://${HOSTNAME === '0.0.0.0' ? 'localhost' : HOSTNAME}:${PORT}  (기록: ${LOG})`);
    console.log(`claude: ${CLAUDE_BIN}\ncodex: ${CODEX_BIN}\nantigravity: ${AGY_BIN} (${AGY_PRINT ? 'print 모드: 승인 카드 없음' : 'ACP'})\n기본 폴더: ${defaultCwd()}`);
    if (LAN) {
      console.log('다른 기기에서 열기(같은 네트워크): ' + (lanAddresses().map(a => `http://${a.address}:${PORT}`).join('  ') || '(네트워크 주소 없음)'));
      console.log(`비밀번호: ${TOKEN_FILE} 파일의 한 줄 (다른 기기에서 처음 열 때 한 번 입력)`);
    }
    onReady();
    if (TRUST_PROXY) console.log(`외부 프록시 모드(--proxy): ${reqTrust.defaultTrusted ? '이 PC와 사설망 주소' : 'AGENTCHAT_TRUSTED_PROXIES의 주소와 이 PC'}에서 온 요청은 접속 주소를 ${reqTrust.ipHeader === 'x-forwarded-for' ? 'X-Forwarded-For의 마지막 값' : reqTrust.ipHeader}에서 읽고, https로 전달되면 Secure 쿠키를 씁니다.`);
    if (reqTrust.badTrusted.length) console.warn(`AGENTCHAT_TRUSTED_PROXIES에서 주소로 읽지 못해 뺀 값: ${reqTrust.badTrusted.join(', ')}`);
    console.log(`로그인 제한: 한 주소에서 15분 안에 10회 틀리면 그 주소를 15분 잠급니다${LOGIN_GLOBAL_LIMIT ? `. 모든 주소를 합쳐 ${LOGIN_GLOBAL_LIMIT}회면 15분 동안 다른 기기의 로그인을 모두 막습니다` : ''}. 전달 헤더가 붙었거나 주소창 이름이 localhost가 아닌 요청은 이 PC에서 왔어도 비밀번호를 요구합니다.`);
    // Optional direct HTTPS on the private LAN. A missing certificate must
    // never disable the independent tailnet route or downgrade it to HTTP.
    if (process.env.ACC_NAS_CENTRAL === '1' && process.env.ACC_LAN_TLS_DIR) {
      const dir = process.env.ACC_LAN_TLS_DIR;
      const read = name => require('node:fs').readFileSync(require('node:path').join(dir, name));
      try {
        const tls = require('node:https').createServer({ key: read('privkey.pem'), cert: read('fullchain.pem'), minVersion: 'TLSv1.2' }, handleRequest);
        tls.on('error', e => console.error('LAN HTTPS unavailable:', e.code));
        tls.listen(Number(process.env.ACC_LAN_TLS_PORT || 47865), HOSTNAME);
      } catch (e) { console.warn('LAN HTTPS unavailable:', e.code || 'invalid certificate'); }
    }
    if (TUNNEL_PORT) {
      const tunnel = http.createServer(handleRequest);
      tunnel.on('error', e => console.error(`터널 포트 ${TUNNEL_PORT} 을 열지 못했습니다(${e.code || e.message}). 터널이 이 포트로 보내는 요청은 닿지 않습니다.`));
      tunnel.listen(TUNNEL_PORT, '127.0.0.1', () => console.log(`터널 포트: 127.0.0.1:${TUNNEL_PORT} — 이 포트로 들어온 요청은 모두 다른 기기로 보고 비밀번호를 요구합니다. 이 PC의 터널(Tailscale Funnel 등)은 이 포트로 보내세요.`));
    }
  }));
}

module.exports = { listenAddress, proxyOptions, startListeners };
