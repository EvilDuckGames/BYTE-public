'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { server } = require('./server');

function request(url) {
  return new Promise(resolve => {
    const state = { headers: {} };
    const res = {
      setHeader(key, value) { state.headers[key.toLowerCase()] = value; },
      writeHead(status, headers = {}) { state.status = status; Object.assign(state.headers, headers); },
      end(body) { state.body = body; resolve(state); },
    };
    server.emit('request', { url, method: 'GET', headers: { host: '127.0.0.1' }, socket: { remoteAddress: '127.0.0.1' } }, res);
  });
}

test('BYTE home page defers Full engine files while keeping their routes available', async () => {
  const page = await request('/browse');
  assert.equal(page.status, 200);
  const html = page.body.toString();
  assert.doesNotMatch(html, /\/scram\/scramjet\.js|\/sjc\/controller\.api\.js/);
  assert.doesNotMatch(html, /data-byte-inline|BYTE_INLINE_ENGINE/);
  assert.ok(page.body.length < 100_000);

  for (const url of ['/scram/scramjet.js', '/sjc/controller.api.js']) {
    const script = await request(url);
    assert.equal(script.status, 200, url);
    assert.match(script.headers['content-type'], /javascript/);
    assert.ok(script.body.length > 20_000, url);
  }
});
