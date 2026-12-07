// Dev helper: find getElementById calls across ui/app.js and ui/js/*.js referencing ids missing in ui/index.html.
const fs = require('fs');
const path = require('path');
const uiDir = path.join(__dirname, '..', 'ui');

function readAllUiJs() {
  const files = [path.join(uiDir, 'app.js')];
  const jsDir = path.join(uiDir, 'js');
  if (fs.existsSync(jsDir)) {
    for (const entry of fs.readdirSync(jsDir)) {
      if (entry.endsWith('.js')) files.push(path.join(jsDir, entry));
    }
  }
  return files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
}

const html = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');
const js = readAllUiJs();

const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const jsCreatedIds = new Set(
  [...js.matchAll(/\.id\s*=\s*'([^']+)'/g)]
    .map((m) => m[1])
    .concat([...js.matchAll(/id="([^"]+)"/g)].map((m) => m[1]))
);

const referenced = [...js.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]);
const missing = [...new Set(referenced)].filter(
  (id) => !htmlIds.has(id) && !jsCreatedIds.has(id)
);

console.log('referenced ids:', new Set(referenced).size);
console.log('missing ids:', missing.length ? missing : 'none');
if (missing.length) process.exit(1);
