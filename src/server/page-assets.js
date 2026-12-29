'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { loadChatPage } = require('./chat-page');

const ASSETS = [
  ['/chat-ui.css', 'text/css; charset=utf-8'],
  ['/chat-ui.js', 'text/javascript; charset=utf-8'],
  ['/context-usage.js', 'text/javascript; charset=utf-8'],
  ['/side-pane.css', 'text/css; charset=utf-8'], // the side pane beside the conversation (tabs: files, later terminal and browser)
  ['/side-pane.js', 'text/javascript; charset=utf-8'],
  ['/side-browser.css', 'text/css; charset=utf-8'], // the side pane's 「브라우저」 tabs (src/server/browser-pane.js)
  ['/side-browser.js', 'text/javascript; charset=utf-8'],
  ['/gemini-web.js', 'text/javascript; charset=utf-8'],
  ['/code-diff.css', 'text/css; charset=utf-8'], // the side pane draws a turn's change with the work record's diff view
  ['/code-diff.js', 'text/javascript; charset=utf-8'],
  // terminal tabs of the side pane (web/side-terminal.js) and xterm.js, which they load the first time a tab opens (web/vendor/xterm/README.md)
  ['/side-terminal.css', 'text/css; charset=utf-8'],
  ['/side-terminal.js', 'text/javascript; charset=utf-8'],
  ['/vendor/xterm/xterm.css', 'text/css; charset=utf-8'],
  ['/vendor/xterm/xterm.js', 'text/javascript; charset=utf-8'],
  ['/vendor/xterm/addon-fit.js', 'text/javascript; charset=utf-8']
];
const PAGE_FILES = ['chat.html', 'i18n.js', 'i18n/en.json', ...ASSETS.map(([url]) => url.slice(1))];

function createPageAssets({ WEB_DIR, i18n, snapshot }) {
  const read = snapshot || fs.readFileSync;
  // Load the exact bytes served by this instance. Their order is part of the page build ID.
  const pageAssets = new Map(ASSETS.map(([url, type]) => [url, { type, body: read(path.join(WEB_DIR, url.slice(1))) }]));
  const PAGE = loadChatPage(WEB_DIR, undefined, read);
  const themeVars = () => (/:root\{[^}]*\}/.exec(pageAssets.get('/chat-ui.css').body.toString('utf8')) || [''])[0];

  // Refresh only the language script when the selected language or a source file changes.
  let i18nCache = null;
  function i18nScript() {
    const lang = i18n.current();
    const file = path.join(WEB_DIR, 'i18n.js');
    const dictFile = path.join(WEB_DIR, 'i18n', lang + '.json');
    let stamp = `${lang}|${i18n.chosen()}`;
    if (!snapshot) try {
      stamp += '|' + fs.statSync(file).mtimeMs + (lang === 'ko' ? '' : '|' + fs.statSync(dictFile).mtimeMs);
    } catch { /* A missing file is handled below. */ }
    if (i18nCache && i18nCache.stamp === stamp) return i18nCache;
    let dict = null, runtime;
    if (lang !== 'ko') {
      try { dict = JSON.parse(read(dictFile, 'utf8')); } catch { dict = {}; }
    }
    try {
      runtime = read(file, 'utf8');
    } catch {
      runtime = "window.I18N={lang:'ko',locale:'ko-KR'};window.T=function(s){if(s&&s.raw){var o=s[0];for(var i=1;i<arguments.length;i++)o+=arguments[i]+s[i];return o}return s};";
    }
    const body = `window.__I18N_BOOT=${JSON.stringify({ lang, chosen: i18n.chosen(), dict })};\n${runtime}`;
    i18nCache = { stamp, body, etag: '"' + crypto.createHash('sha1').update(body).digest('hex').slice(0, 16) + '"' };
    return i18nCache;
  }

  let pageBuildId = '', buildLanguage;
  function pageBuild() {
    // A rollback can reselect assets that missed the active window's invalidation.
    const language = i18n.current() + '|' + i18n.chosen();
    if (!pageBuildId || buildLanguage !== language) {
      const digest = crypto.createHash('sha1').update(PAGE).update(i18nScript().etag); // a language change is a new page for the pages that are open
      for (const asset of pageAssets.values()) digest.update(asset.body);
      pageBuildId = digest.digest('hex').slice(0, 10);
      buildLanguage = language;
    }
    return pageBuildId;
  }

  function invalidatePageBuild() { pageBuildId = ''; }

  return { PAGE, pageAssets, themeVars, i18nScript, pageBuild, invalidatePageBuild };
}

// Identity is the fallback unless it has an explicit weight or *;q=0 excludes it.
function negotiateEncoding(header, identityOnly) {
  if (!header) return 'identity';
  const weights = new Map();
  for (const item of header.toLowerCase().split(',')) {
    const [name, ...params] = item.split(';').map(part => part.trim());
    if (!['br', 'gzip', 'identity', '*'].includes(name)) continue;
    const q = params.length === 1 && /^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?|\.\d{1,3})$/.exec(params[0]);
    const value = !params.length ? 1 : q ? Number(q[1]) : 0;
    weights.set(name, Math.min(weights.get(name) ?? 1, value));
  }
  const wildcard = weights.get('*');
  const br = weights.get('br') ?? wildcard ?? 0;
  const gzip = weights.get('gzip') ?? wildcard ?? 0;
  const identity = weights.get('identity') ?? (wildcard === 0 ? 0 : -1);
  if (identityOnly) return identity === 0 ? null : 'identity';
  if (identity > Math.max(br, gzip)) return 'identity';
  if (br || gzip) return br >= gzip ? 'br' : 'gzip';
  return identity === 0 ? null : 'identity';
}

function matchesTag(header, etag) {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const target = etag.replace(/^W\//, '');
  return header.split(',').some(tag => tag.trim().replace(/^W\//, '') === target);
}

const compress = {
  br: promisify(zlib.brotliCompress),
  gzip: promisify(zlib.gzip),
};
const options = {
  br: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } },
  gzip: { level: 6 },
};

// One cache per handler generation. Script and HTML objects are replaced on
// language/build changes. Only requested variants are compressed, once per asset.
function createStaticResponses({ PAGE, pageAssets, i18nScript, live }) {
  const variants = new WeakMap();
  let html;
  function page() {
    const build = live?.pageBuild?.();
    if (!html || html.build !== build) {
      html = { build, body: build == null ? PAGE : PAGE.replace('{{ACC_BUILD}}', build) };
    }
    return html;
  }

  function cacheFor(asset) {
    let cache = variants.get(asset);
    if (!cache) {
      cache = {};
      variants.set(asset, cache);
    }
    return cache;
  }

  function variant(asset, coding) {
    const cache = cacheFor(asset);
    if (!cache[coding]) {
      cache[coding] = compress[coding](asset.body, options[coding]).catch(error => {
        delete cache[coding];
        throw error;
      });
    }
    return cache[coding];
  }

  async function send(req, res, asset, type, noStore = false, identityOnly = false) {
    if (res.destroyed || res.writableEnded) return;
    const coding = negotiateEncoding(req.headers['accept-encoding'], identityOnly);
    const vary = String(res.getHeader?.('Vary') || '');
    const varies = /(?:^|,)\s*(?:\*|accept-encoding)\s*(?:,|$)/i.test(vary);
    const headers = { Vary: varies ? vary : vary ? vary + ', Accept-Encoding' : 'Accept-Encoding' };
    if (!coding) {
      res.writeHead(406, { ...headers, 'Cache-Control': 'no-store' });
      return res.end();
    }
    noStore ||= /\bno-store\b/i.test(res.getHeader?.('Cache-Control') || '') ||
      /\bno-store\b/i.test(req.headers['cache-control'] || '');
    const privateResponse = req.headers.cookie || req.headers.authorization || res.getHeader?.('Set-Cookie');
    headers['Cache-Control'] = noStore ? 'no-store' : privateResponse ? 'private, no-cache' : 'no-cache';
    if (!noStore) {
      // Preserve the original i18n validator. Encoded variants are weak
      // because different zlib versions can produce different bytes.
      const cache = cacheFor(asset);
      cache.etag ??= asset.etag || '"' + crypto.createHash('sha256').update(asset.body).digest('hex').slice(0, 32) + '"';
      const tag = cache.etag;
      headers.ETag = coding === 'identity' ? tag : 'W/' + tag.slice(0, -1) + '-' + coding + '"';
      if (matchesTag(req.headers['if-none-match'], headers.ETag)) {
        res.writeHead(304, headers);
        return res.end();
      }
    }
    let body = asset.body;
    if (coding !== 'identity') {
      try { body = await variant(asset, coding); }
      catch { return send(req, res, asset, type, noStore, true); }
      headers['Content-Encoding'] = coding;
    }
    if (res.destroyed || res.writableEnded) return;
    headers['Content-Type'] = type;
    headers['Content-Length'] = Buffer.byteLength(body);
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : body);
  }

  return {
    sendAsset(req, res, asset, noStore = false) {
      return send(req, res, asset, asset.type, noStore);
    },
    sendLanguage(req, res) {
      return send(req, res, i18nScript(), 'text/javascript; charset=utf-8');
    },
    sendPage(req, res) { return send(req, res, page(), 'text/html; charset=utf-8', true); },
  };
}

// Use the same list for the compatibility check and for binding the HTML to
// a build. Skip comments, raw script text and quoted values of other attributes.
function windowMarkup(html, build, pageAssets) {
  const tags = /<!--[\s\S]*?-->|<([a-z][\w:-]*)(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
  const scripts = [], urls = [];
  let body, page = '', start = 0;
  for (let match; (match = tags.exec(html));) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    if (['script', 'style', 'textarea', 'title'].includes(name)) {
      const close = new RegExp('</' + name + '\\s*>', 'ig');
      close.lastIndex = tags.lastIndex;
      const end = close.exec(html);
      if (name === 'script') scripts.push(html.slice(tags.lastIndex, end?.index));
      tags.lastIndex = end ? close.lastIndex : html.length;
    }
    if (!['script', 'link', 'body'].includes(name)) continue;
    const attr = /([^\s"'=<>/]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>"']+))?/g;
    attr.lastIndex = name.length + 1;
    const attrs = new Map();
    for (let field; (field = attr.exec(match[0]));) {
      const key = field[1].toLowerCase();
      const raw = field[2] || '';
      const quote = /^["']/.test(raw) ? raw[0] : '';
      const value = quote ? raw.slice(1, -1) : raw;
      if (!attrs.has(key)) attrs.set(key, value);
      if (key !== (name === 'script' ? 'src' : 'href') || name === 'body') continue;
      const url = URL.parse(value.trim(), 'https://window.invalid/');
      if (!url || url.origin !== 'https://window.invalid') {
        urls.push(null);
        continue;
      }
      urls.push(url.pathname);
      if (build && raw && (url.pathname === '/i18n.js' || pageAssets.has(url.pathname))) {
        const q = quote || '"';
        const query = url.search ? '&amp;' + url.search.slice(1) : '';
        const offset = match.index + attr.lastIndex;
        page += html.slice(start, offset - raw.length) + q + url.pathname + '?acc=' + build + query + url.hash + q;
        start = offset;
      }
    }
    if (name === 'body') body ??= attrs;
  }
  return { PAGE: page + html.slice(start), body, urls, scripts };
}

// A window keeps its own language and response cache across later reloads.
function createWindowBundle(assets, build) {
  if (typeof build !== 'string' || !/^[0-9a-f]{10}$/i.test(build)) throw new TypeError('Invalid window build');
  const { pageAssets } = assets;
  const language = assets.i18nScript();
  const i18nScript = () => language;
  const { PAGE } = windowMarkup(assets.PAGE.replaceAll('{{ACC_BUILD}}', build), build, pageAssets);
  return { build, PAGE, pageAssets, i18nScript, ...createStaticResponses({ PAGE, pageAssets, i18nScript }) };
}

module.exports = { createPageAssets, createStaticResponses, createWindowBundle, windowMarkup, PAGE_FILES };
