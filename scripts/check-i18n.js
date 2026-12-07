// Dev helper: cross-check i18n keys used across ui/ (index.html, app.js, js/*.js) vs ui/i18n/*.json.
const fs = require('fs');
const path = require('path');
const uiDir = path.join(__dirname, '..', 'ui');

const ar = JSON.parse(fs.readFileSync(path.join(uiDir, 'i18n/ar.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(uiDir, 'i18n/en.json'), 'utf8'));

const flat = (o, p = '') =>
  Object.entries(o).flatMap(([k, v]) =>
    typeof v === 'object' && v !== null ? flat(v, p + k + '.') : [p + k]
  );

const arK = new Set(flat(ar));
const enK = new Set(flat(en));

const jsFiles = [path.join(uiDir, 'app.js')];
const jsDir = path.join(uiDir, 'js');
if (fs.existsSync(jsDir)) {
  for (const entry of fs.readdirSync(jsDir)) {
    if (entry.endsWith('.js')) jsFiles.push(path.join(jsDir, entry));
  }
}

const code =
  jsFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n') +
  '\n' +
  fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');

const used = new Set(
  [...code.matchAll(/\bt\('([a-z0-9_.]+)'/g)]
    .map((m) => m[1])
    .concat(
      [...code.matchAll(/data-i18n(?:-placeholder|-title|-label)?="([a-z0-9_.]+)"/g)].map(
        (m) => m[1]
      )
    )
);

const isDynamicKey = (k) =>
  /^header\.(accounts|launcher|games|backup|settings|performance)_(title|desc)$/.test(k) ||
  k.startsWith('platforms.') ||
  /^servers\.(normal|minor|major|offline)$/.test(k);

const missAr = [...used].filter((k) => !arK.has(k));
const missEn = [...used].filter((k) => !enK.has(k));
const arOnly = [...arK].filter((k) => !enK.has(k));
const enOnly = [...enK].filter((k) => !arK.has(k));
const unused = [...arK].filter((k) => !used.has(k) && !isDynamicKey(k));

console.log('scanned js files:', jsFiles.length);
console.log('used keys:', used.size);
console.log('missing in ar.json:', missAr.length ? missAr : 'none');
console.log('missing in en.json:', missEn.length ? missEn : 'none');
console.log('ar-only keys:', arOnly.length ? arOnly : 'none');
console.log('en-only keys:', enOnly.length ? enOnly : 'none');
console.log('unused keys:', unused.length ? unused : 'none');
if (missAr.length || missEn.length || arOnly.length || enOnly.length || unused.length) {
  process.exit(1);
}
