'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Writable } = require('node:stream');
const { once } = require('node:events');
const zlib = require('node:zlib');
const { test } = require('node:test');
const { negotiateEncoding, compressBuffer } = require('../backend/services/httpCompression');
const { clientAddress, createRateLimiter } = require('../backend/services/requestRateLimiter');

test('encoding negotiation honors q=0, priorities and wildcard exclusions', () => {
  const choose = value => negotiateEncoding({ headers: { 'accept-encoding': value } });
  assert.equal(choose('br;q=0, gzip'), 'gzip');
  assert.equal(choose('br;q=0.2, gzip;q=0.8'), 'gzip');
  assert.equal(choose('gzip, br'), 'br');
  assert.equal(choose('*;q=0.5, br;q=0'), 'gzip');
  assert.equal(choose('br;q=0, gzip;q=0'), null);
  assert.equal(choose(''), null);
});

test('compression is asynchronous, lossless and falls back without an unbounded queue', async () => {
  const input = Buffer.from('same data, dates and precision: 0.000001; '.repeat(20000));
  for (const encoding of ['br', 'gzip']) {
    let completed = false;
    const pending = compressBuffer(input, encoding).then(value => { completed = true; return value; });
    assert.equal(completed, false);
    const compressed = await pending;
    assert.ok(compressed);
    assert.deepEqual(encoding === 'br' ? zlib.brotliDecompressSync(compressed) : zlib.gunzipSync(compressed), input);
  }
  const burst = await Promise.all(Array.from({ length: 12 }, () => compressBuffer(input, 'br')));
  assert.equal(burst.filter(Boolean).length, 4);
  assert.equal(burst.filter(value => value === null).length, 8);
  assert.ok(await compressBuffer(input, 'gzip'));
});

test('rate limit isolates authenticated users behind the same IIS address', () => {
  let clock = 0;
  const check = createRateLimiter({ now: () => clock, maxBuckets: 2 });
  const rule = { pattern: /excel/, limit: 2, windowMs: 1000 };
  const req = id => ({ auth: { id }, socket: { remoteAddress: '127.0.0.1' }, headers: {} });
  assert.equal(check(req(1), rule), true);
  assert.equal(check(req(1), rule), true);
  assert.equal(check(req(1), rule), false);
  assert.equal(check(req(2), rule), true);
  assert.equal(check(req(3), rule), false);
  assert.equal(check(req(1), rule), false);
  clock = 1001;
  assert.equal(check(req(3), rule), true);
  assert.equal(check(req(1), rule), true);
});

test('only explicitly trusted loopback proxy can supply a single valid client IP', () => {
  const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-eng-client-ip': '192.0.2.11' } };
  assert.equal(clientAddress(req, true), '192.0.2.11');
  assert.equal(clientAddress(req, false), '127.0.0.1');
  req.socket.remoteAddress = '192.0.2.1';
  assert.equal(clientAddress(req, true), '192.0.2.1');
  req.socket.remoteAddress = '::1';
  for (const value of ['192.0.2.11, 192.0.2.12', 'invalid', '']) {
    req.headers['x-eng-client-ip'] = value;
    assert.equal(clientAddress(req, true), '::1');
  }
});

function serverHelpers(compress = compressBuffer) {
  const filename = path.resolve(__dirname, '../server.js');
  const nativeRequire = createRequire(filename);
  const context = {
    module: { exports: {} }, __dirname: path.dirname(filename), Buffer, URL, process, setTimeout, clearTimeout,
    console: { log() {}, error() {} },
    require(name) {
      if (name === 'node:http') return { createServer() { return { listen() {} }; } };
      if (name === 'dotenv') return { config() {} };
      if (name.endsWith('/httpCompression')) return { negotiateEncoding, compressBuffer: compress };
      if (name === './backend/controllers/dashboardController') return { handleApiRequest: async () => false };
      if (name === './backend/controllers/authController') return { authenticateRequest: async () => ({ id: 1 }), assertSameOrigin() {} };
      if (name === './backend/config/auth') return { getAuthConfig: () => ({ secureCookie: false }) };
      if (name === './backend/services/authorizationService') return { authorizePage: async () => {} };
      return nativeRequire(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8') + '\nmodule.exports = { sendJson, serveStatic };', context, { filename });
  return context.module.exports;
}

class Response extends Writable {
  constructor() { super(); this.headers = {}; this.parts = []; this.headersSent = false; }
  setHeader(name, value) { this.headers[name.toLowerCase()] = value; }
  writeHead(status, headers = {}) { this.statusCode = status; this.headersSent = true; for (const [name, value] of Object.entries(headers)) this.setHeader(name, value); }
  _write(chunk, _encoding, done) { this.parts.push(Buffer.from(chunk)); done(); }
  body() { return Buffer.concat(this.parts); }
}

test('JSON and static HTTP responses retain bytes, headers, HEAD and ETag behavior', async () => {
  const app = serverHelpers();
  const payload = { items: Array.from({ length: 600 }, (_, i) => ({ date: '2026-12-02', value: i / 1000000 })) };
  for (const encoding of ['gzip', 'br', 'br;q=0, gzip;q=0']) {
    const res = new Response();
    const finished = once(res, 'finish');
    await app.sendJson(res, 200, payload, { headers: { 'accept-encoding': encoding } });
    await finished;
    const body = res.headers['content-encoding'] === 'br' ? zlib.brotliDecompressSync(res.body())
      : res.headers['content-encoding'] === 'gzip' ? zlib.gunzipSync(res.body()) : res.body();
    assert.deepEqual(JSON.parse(body), payload);
    assert.equal(Number(res.headers['content-length']), res.body().length);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  let etag;
  for (const method of ['GET', 'HEAD']) {
    const res = new Response();
    const finished = once(res, 'finish');
    app.serveStatic('/js/api.js', res, { method, headers: { 'accept-encoding': 'gzip' } });
    await finished;
    assert.equal(res.statusCode, 200);
    if (method === 'HEAD') assert.equal(res.body().length, 0);
    else {
      const bytes = res.headers['content-encoding'] ? zlib.gunzipSync(res.body()) : res.body();
      assert.deepEqual(bytes, fs.readFileSync(path.resolve(__dirname, '../public/js/api.js')));
      etag = res.headers.etag;
    }
  }
  const res = new Response();
  const finished = once(res, 'finish');
  app.serveStatic('/js/api.js', res, { method: 'GET', headers: { 'if-none-match': etag } });
  await finished;
  assert.equal(res.statusCode, 304);
  assert.equal(res.body().length, 0);
});

test('cold cacheable responses share compression for the same payload and encoding', async () => {
  let calls = 0;
  const app = serverHelpers(async (buffer, encoding) => {
    calls += 1;
    return await compressBuffer(buffer, encoding);
  });
  const payload = { items: Array(4096).fill('maintenance') };
  const responses = await Promise.all(Array.from({ length: 16 }, async () => {
    const response = new Response();
    const finished = once(response, 'finish');
    await app.sendJson(response, 200, payload, { headers: { 'accept-encoding': 'br' } }, { cacheable: true });
    await finished;
    return response;
  }));
  assert.equal(calls, 1);
  for (const response of responses) {
    assert.equal(response.headers['content-encoding'], 'br');
    assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(response.body())), payload);
  }
});
