'use strict';
// Both the Windows build and scripts/docs-shots render the same two documents.
const fs = require('node:fs');
const path = require('node:path');
const { png } = require('./artwork');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const strings = require('../web/i18n/en.json');
function render(lang) {
  const boot = { lang, dict: lang === 'en' ? strings : {} };
  return read('window.html')
    .replaceAll('APPVERSION', require('./release.json').version)
    .replaceAll('ENGINEVERSION', require('../package.json').version)
    .replace('ICON', png(64).toString('base64'))
    .replace('/*STYLE*/', () => read('window.css'))
    .replace('/*I18N*/', () => 'window.__I18N_BOOT=' + JSON.stringify(boot).replaceAll('<', '\\u003c') + ';\n' + read('../web/i18n.js'))
    .replace('/*LOGIC*/', () => read('window.js').replaceAll('APPVERSION', require('./release.json').version));
}
module.exports = { render, strings };
