// Makes public/launcher.html (BYTE's own home page) from unpkg/index.html, so the two launchers stay the same.
// Run after changing unpkg/index.html:   node scripts/build-launcher.js        (--check only compares)
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'unpkg/index.html'), 'utf8');
const SITE = "var BYTE_SITE = 'https://byte.example.com';";
if (!src.includes(SITE)) throw new Error('unpkg/index.html no longer has the BYTE_SITE line');
const out = src.replace(SITE, "var BYTE_SITE = '';   // this copy is served by BYTE itself (made by scripts/build-launcher.js)");
const file = path.join(root, 'public/launcher.html');
if (process.argv.includes('--check')) { if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== out) { console.error('public/launcher.html is out of date: run node scripts/build-launcher.js'); process.exit(1); } }
else fs.writeFileSync(file, out);
