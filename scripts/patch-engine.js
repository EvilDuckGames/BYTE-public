#!/usr/bin/env node
'use strict';
// Makes the full engine's main file run on older browsers. As published it needs
// Chrome 125 (two regular expressions use the "(?i:...)" form) and Chrome 120
// (URL.canParse); with these two changes it needs Chrome 94. Nothing else is touched.
// Safe to run again: it does nothing when the file is already patched.
// Run after every `npm ci` (deploy/stage.sh does this on the server).
const fs = require('fs'), path = require('path');
const file = path.join(__dirname, '..', 'node_modules', '@mercuryworkshop', 'scramjet', 'dist', 'scramjet.js');
const MARK = '/*byte-compat*/';
const POLY = MARK + 'URL.canParse||(URL.canParse=function(u,b){try{new URL(u,b);return!0}catch(e){return!1}});';
let src;
try { src = fs.readFileSync(file, 'utf8'); } catch { console.log('patch-engine: engine not installed, nothing to do'); process.exit(0); }
if (src.startsWith(MARK)) { console.log('patch-engine: already patched'); process.exit(0); }
const n = (src.match(/\(\?i:url\)/g) || []).length;
const out = POLY + src.replace(/\(\?i:url\)/g, '(?:[uU][rR][lL])');
const left = (out.match(/\(\?[a-z]+(?:-[a-z]+)?:/g) || []).length;
if (left) console.warn('patch-engine: WARNING ' + left + ' other modifier group(s) remain; older browsers will still fail');
fs.writeFileSync(file, out);
console.log('patch-engine: patched (' + n + ' expressions rewritten)');
