'use strict';

// Probe each configured origin without cookies, keys or redirects. Never
// replay a POST on a different endpoint: only its caller knows if it is safe.
function addresses(list, id) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Invalid NAS server ID');
  return [...new Set(list.map(value => {
    const u = new URL(value);
    if (u.username || u.password || u.pathname !== '/' || u.search || u.hash ||
        !(u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)))) {
      throw Error('Use a trusted HTTPS address for the NAS');
    }
    return u.origin;
  }))];
}

async function identify(origin, id, timeout = 3500) {
  const r = await fetch(origin + '/api/central/identity', { redirect: 'error', credentials: 'omit', cache: 'no-store',
    signal: AbortSignal.timeout(timeout) });
  if (!r.ok || !String(r.headers.get('content-type')).startsWith('application/json')) throw Error('No coordinator');
  const body = await r.json();
  if (body?.standby || body?.role !== 'nas-coordinator' || body.protocol !== 1 || !/^[a-f0-9-]{36}$/i.test(body.id) ||
      (id && id !== body.id)) throw Error('Different NAS server');
  return body.id;
}

function serverChoice(list, id) {
  const urls = addresses(list, id);
  let current = '', connecting, failedLast = '';
  async function select() {
    const order = [...urls.filter(origin => origin !== failedLast), ...urls.filter(origin => origin === failedLast)];
    for (const origin of order) {
      try {
        await identify(origin, id);
        current = origin;
        return origin;
      } catch {}
    }
    throw Error('No matching NAS server is reachable');
  }
  async function get() {
    if (current) return current;
    if (!connecting) connecting = select().finally(() => { connecting = null; });
    return connecting;
  }
  return { get, failed(origin) { if (origin === current) { failedLast = origin; current = ''; } } };
}

module.exports = { addresses, identify, serverChoice };
