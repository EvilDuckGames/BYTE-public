#!/usr/bin/env node
'use strict';
// Sets the BYTE owner password (the one that opens the games dashboard).
//   node scripts/set-owner-password.js
// Only a salted scrypt hash is stored, in data/owner.json (readable by you only).
// The password itself is never written anywhere. No restart needed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const dir = path.resolve(process.env.BYTE_DATA || path.join(__dirname, '..', 'data'));
function ask(q) {
  return new Promise(ok => {
    if (!process.stdin.isTTY) {                       // piped in: one line per answer
      if (!ask.rl) {
        ask.lines = []; ask.waiting = [];
        ask.rl = readline.createInterface({ input: process.stdin });
        ask.rl.on('line', l => (ask.waiting.length ? ask.waiting.shift()(l) : ask.lines.push(l)));
        ask.rl.on('close', () => { if (ask.waiting.length) { console.error('Input ended early. Nothing was changed.'); process.exit(1); } });
      }
      return ask.lines.length ? ok(ask.lines.shift()) : ask.waiting.push(ok);
    }
    process.stdout.write(q);
    let s = '';
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    const on = c => {
      for (const ch of c) {
        if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', on); process.stdout.write('\n'); return ok(s); }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(1); }
        if (ch === '\u007f' || ch === '\b') s = s.slice(0, -1); else s += ch;
      }
    };
    process.stdin.on('data', on);
  });
}
(async () => {
  const a = await ask('New owner password (at least 11 characters, nothing is shown): ');
  if (a.length < 11) { console.error('Too short. Nothing was changed.'); process.exit(1); }
  const b = await ask('Again: ');
  if (a !== b) { console.error('They do not match. Nothing was changed.'); process.exit(1); }
  const salt = crypto.randomBytes(16), N = 65536;
  const hash = crypto.scryptSync(a, salt, 64, { N, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'owner.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify({ salt: salt.toString('base64'), hash: hash.toString('base64'), N, set: new Date().toISOString() }), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
  console.log('Owner password saved (' + file + ').');
  process.exit(0);
})();
