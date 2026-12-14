const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const { createRequire } = require('node:module');
const { EventEmitter, once } = require('node:events');
const { Readable } = require('node:stream');
const { createReadCache } = require('../backend/services/readCache');
const root = path.resolve(__dirname, '..');
const serverPath = path.join(root, 'server.js');
const requireFromServer = createRequire(serverPath);
function serverHarness() {
  let handler, reads = 0, calls = 0, clears = 0;
  let user = { id: '1', admin: true };
  const context = { __dirname: root, URL, Buffer, process: { env: {}, on() {} }, console: { log() {}, error() {} }, require(name) {
    if (name === 'node:http') return { createServer(fn) { handler = fn; return { listen() {} }; } };
    if (name === 'node:path') return path;
    if (name === 'node:fs') return { stat: (_, cb) => cb(null, { isFile: () => true, size: 123, mtimeMs: 456 }),
      createReadStream: () => ({ on() { return this; }, pipe(res) { res.end('asset'); } }) };
    if (name === 'dotenv') return { config() {} };
    if (name.includes('config/auth')) return { getAuthConfig: () => ({ redirectUri: 'http://dashboard.test/blank.html' }) };
    if (name.includes('readCache')) return { executiveCache: { clear() { clears++; } } };
    if (name.includes('authorizationService')) return { authorizePage: async () => {} };
    if (name.includes('authController')) {
      const auth = { module: { exports: {} }, URL, require: item => item.includes('config/auth')
        ? { getAuthConfig: () => ({ redirectUri: 'http://dashboard.test/blank.html' }) } : {} };
      vm.runInNewContext(fs.readFileSync(path.join(root, 'backend/controllers/authController.js'), 'utf8'), auth);
      return { ...auth.module.exports, authenticateRequest: async () => { reads++; return user; } };
    }
    if (name.includes('dashboardController')) return { handleApiRequest: async (req, res, url, send) => { calls++; send(res, 200, { ok: true }); return true; } };
    return requireFromServer(name);
  } };
  vm.runInNewContext(fs.readFileSync(serverPath, 'utf8'), context);
  return { async invoke(url, method = 'GET', headers = {}) {
    const res = new EventEmitter(); res.headers = {}; res.headersSent = false;
    res.setHeader = (key, value) => { res.headers[key.toLowerCase()] = value; };
    res.writeHead = (status, values = {}) => { res.status = status; for (const [key, value] of Object.entries(values)) res.setHeader(key, value); res.headersSent = true; };
    res.end = body => { res.body = body; res.emit('finish'); }; res.destroy = () => { res.destroyed = true; };
    await handler({ url, method, headers: { host: 'dashboard.test', ...headers } }, res);
    return res;
  }, setUser(value) { user = value; }, get reads() { return reads; }, get calls() { return calls; }, get clears() { return clears; } };
}
test('Host/URL malformados retornam 400 e o servidor continua atendendo', async () => {
  const server = serverHarness();
  assert.equal((await server.invoke('/api/health', 'GET', { host: '%' })).status, 400);
  assert.equal((await server.invoke('/%zz')).status, 400);
  assert.equal((await server.invoke('/api/health')).status, 200);
  assert.equal((await server.invoke('/' + 'a'.repeat(8192))).status, 414);
});
test('mutações rejeitam origem externa, same-site externo e mídia simples antes de executar a API', async () => {
  const server = serverHarness();
  for (const headers of [{ origin: 'http://evil.dashboard.test', 'content-type': 'application/json' },
    { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, { 'content-type': 'text/plain' }]) {
    assert.ok([403, 415].includes((await server.invoke('/api/planning', 'POST', headers)).status));
  }
  assert.equal(server.calls, 0);
  assert.equal(server.reads, 0);
  assert.equal(server.clears, 0);
  assert.equal((await server.invoke('/api/planning', 'POST', { origin: 'http://dashboard.test', 'content-type': 'application/json; charset=utf-8' })).status, 200);
  assert.equal(server.calls, 1); assert.equal(server.reads, 1); assert.equal(server.clears, 2);
});
test('sessão e limite de upload são verificados sem servir conteúdo do cache', async () => {
  const server = serverHarness(); server.setUser(null);
  assert.equal((await server.invoke('/api/executive')).status, 401);
  assert.equal(server.calls, 0);
  assert.equal((await server.invoke('/api/planning', 'POST', { 'content-type': 'application/json', 'content-length': String(8 * 1024 * 1024) })).status, 413);
  assert.equal(server.calls, 0);
});
test('assets usam ETag/HEAD e HTML protegido sempre exige sessão e no-store', async () => {
  const server = serverHarness();
  const first = await server.invoke('/js/app.js');
  assert.equal(first.status, 200); assert.match(first.headers.etag, /^W\/"/);
  assert.equal(first.headers['x-content-type-options'], 'nosniff');
  assert.equal(first.headers['x-frame-options'], 'SAMEORIGIN');
  const unchanged = await server.invoke('/js/app.js', 'GET', { 'if-none-match': first.headers.etag });
  assert.equal(unchanged.status, 304); assert.equal(unchanged.body, undefined);
  const head = await server.invoke('/js/app.js', 'HEAD'); assert.equal(head.status, 200); assert.equal(head.body, undefined);
  const page = await server.invoke('/index.html', 'GET', { 'if-none-match': '*' });
  assert.equal(page.status, 200); assert.equal(page.headers['cache-control'], 'no-store');
  server.setUser(null); assert.equal((await server.invoke('/index.html')).status, 302);
});
test('retorno do login permanece na mesma origem, inclusive barras e caracteres codificados', () => {
  const source = fs.readFileSync(path.join(root, 'public/js/auth-login.js'), 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/initLogin\(\);\s*$/, '');
  const element = { querySelector: () => ({}) };
  const context = { URL, URLSearchParams, document: { querySelector: () => element }, window: { location: { origin: 'https://dashboard.test', search: '' } } };
  vm.runInNewContext(source, context);
  for (const value of ['/\\evil.test', '//evil.test', '/%5cevil.test', '/%2f%2fevil.test', '/\nevil.test', 'https://evil.test', '/a/../login.html', '/%6cogin.html', '/blank.html', '/%zz']) {
    context.window.location.search = '?returnTo=' + encodeURIComponent(value);
    assert.equal(context.getReturnTo(), '/index.html', value);
  }
  context.window.location.search = '?returnTo=' + encodeURIComponent('/risks.html?plant=1#form');
  assert.equal(context.getReturnTo(), '/risks.html?plant=1#form');
});
test('cache reúne consultas simultâneas e expira após a conclusão', async () => {
  let time = 0, loads = 0, release;
  const cache = createReadCache({ ttlMs: 100, now: () => time });
  const load = () => { loads++; return new Promise(resolve => { release = resolve; }); };
  const one = cache.get('a', load), two = cache.get('a', load);
  await Promise.resolve(); assert.equal(loads, 1); time = 500; release('result');
  assert.deepEqual(await Promise.all([one, two]), ['result', 'result']);
  time = 599; assert.equal(await cache.get('a', () => 'unexpected'), 'result');
  time = 600; assert.equal(await cache.get('a', () => 'fresh'), 'fresh');
});
test('cache não guarda falhas, limita chaves pendentes e invalida consultas antigas em voo', async () => {
  const cache = createReadCache({ maxEntries: 1 });
  await assert.rejects(cache.get('a', () => { throw Error('SQL unavailable'); }));
  assert.equal(await cache.get('a', () => 'recovered'), 'recovered'); cache.clear();
  let release; const old = cache.get('a', () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve(); await assert.rejects(cache.get('b', () => 'other'), e => e.statusCode === 503);
  cache.clear(); assert.equal(await cache.get('a', () => 'current'), 'current'); release('old'); await old;
  assert.equal(await cache.get('a', () => 'incorrect'), 'current');
  const disabled = createReadCache({ ttlMs: 0 }); let loads = 0;
  await disabled.get('a', () => ++loads); await disabled.get('a', () => ++loads); assert.equal(loads, 2);
});
test('painel executivo compartilha consultas e não duplica capacidade no consolidado', async () => {
  const counts = {}; const cache = createReadCache();
  const result = {
    listActiveCapacityByPrefix: [],
    getExecutiveKpiData: { annualAvailability: { items: [], history: {}, fidHistory: {} }, kpis: [], ctgKpis: null },
    listForcedOutageHistory: [], listPlantPerformance: [], listPeriodSummary: {}, listExecutiveLastUpdate: 'now'
  };
  const repo = Object.fromEntries(Object.entries(result).map(([name, value]) => [name, async () => { counts[name] = (counts[name] || 0) + 1; return value; }]));
  const context = { module: { exports: {} }, Buffer, require: name => name.includes('readCache') ? { executiveCache: cache } : repo };
  loadLocalModule(path.join(root, 'backend/controllers/dashboardController.js'), context);
  const invoke = () => context.module.exports.handleApiRequest({ method: 'GET' }, {}, new URL('http://dashboard.test/api/executive'), () => {});
  await Promise.all([invoke(), invoke()]); await invoke();
  for (const name of Object.keys(result)) assert.equal(counts[name], 1, name);
  cache.clear(); await invoke(); assert.equal(counts.listActiveCapacityByPrefix, 2);
});
test('payloads JSON null, arrays e primitivos recebem 400 antes da autenticação Azure', async () => {
  let logins = 0;
  const context = { module: { exports: {} }, Buffer, require: name => name.includes('config/auth')
    ? { getAuthConfig: () => ({ redirectUri: 'http://dashboard.test/blank.html' }) }
    : { authenticateAzureUser: async () => { logins++; } } };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'backend/controllers/authController.js'), 'utf8'), context);
  for (const value of ['null', '[]', '42', '"text"']) {
    const request = Readable.from([Buffer.from(value)]); request.method = 'POST'; request.headers = { 'content-type': 'application/json' };
    await assert.rejects(context.module.exports.handleAuthRequest(request, {}, new URL('http://dashboard.test/api/auth/azure-login'), () => {}), e => e.statusCode === 400);
  }
  assert.equal(logins, 0);
});

test('cabeçalhos de segurança estritos (CSP, HSTS, CORP, Permissions-Policy), dotfiles e fail-closed HTML', async () => {
  let handler;
  let user = null;
  let secureCookie = true;
  const zlib = require('node:zlib');
  const context = {
    __dirname: root, URL, Buffer, process: { env: {}, on() {} }, console: { log() {}, error() {} },
    require(name) {
      if (name === 'node:http') return { createServer(fn) { handler = fn; return { listen() {} }; } };
      if (name === 'node:path') return path;
      if (name === 'node:fs') return {
        realpathSync: (p) => p,
        realpath: (p, cb) => cb(null, p.includes('escape') ? path.resolve(root, 'outside.txt') : p),
        stat: (_, cb) => cb(null, { isFile: () => true, size: 123, mtimeMs: 456 }),
        createReadStream: () => ({ on() { return this; }, destroy() {}, pipe(res) { res.end('ok'); } })
      };
      if (name === 'dotenv') return { config() {} };
      if (name.includes('config/auth')) return { getAuthConfig: () => ({ redirectUri: 'https://dashboard.test/blank.html', secureCookie }) };
      if (name.includes('readCache')) return { executiveCache: { clear() {} } };
      if (name.includes('authorizationService')) return { authorizePage: async () => {} };
      if (name.includes('authController')) {
        const auth = { module: { exports: {} }, URL, require: item => item.includes('config/auth')
          ? { getAuthConfig: () => ({ redirectUri: 'https://dashboard.test/blank.html', secureCookie }) } : {} };
        vm.runInNewContext(fs.readFileSync(path.join(root, 'backend/controllers/authController.js'), 'utf8'), auth);
        return { ...auth.module.exports, authenticateRequest: async () => user };
      }
      if (name.includes('dashboardController')) return {
        handleApiRequest: async (req, res, url, send) => { await send(res, 200, { data: 'x'.repeat(2048) }); return true; }
      };
      return requireFromServer(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(serverPath, 'utf8'), context);
  const invoke = async (url, method = 'GET', headers = {}) => {
    const res = new EventEmitter(); res.headers = {}; res.headersSent = false;
    res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
    res.writeHead = (s, vals = {}) => { res.status = s; for (const [k, v] of Object.entries(vals)) res.setHeader(k, v); res.headersSent = true; };
    res.end = b => { res.body = b; res.emit('finish'); };
    res.destroy = () => { res.destroyed = true; res.emit('close'); };
    const finished = once(res, 'finish');
    await handler({ url, method, headers: { host: 'dashboard.test', ...headers }, socket: { remoteAddress: '127.0.0.1' } }, res);
    await finished;
    return res;
  };

  // CSP rigoroso, HSTS, Permissions-Policy, CORP e COOP
  const pub = await invoke('/login.html');
  assert.equal(pub.status, 200);
  assert.match(pub.headers['content-security-policy'], /default-src 'self'/);
  assert.match(pub.headers['content-security-policy'], /script-src 'self'/);
  assert.match(pub.headers['strict-transport-security'], /max-age=31536000/);
  assert.equal(pub.headers['cross-origin-resource-policy'], 'same-origin');
  assert.match(pub.headers['permissions-policy'], /camera=\(\)/);

  // Nenhum HTML em public/ possui script inline (permite script-src 'self')
  for (const file of fs.readdirSync(path.join(root, 'public')).filter(f => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(root, 'public', file), 'utf8');
    const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].filter(m => m[1].trim().length > 0);
    assert.equal(inlineScripts.length, 0, `${file} não deve ter script inline`);
  }

  // Dotfiles, symlinks fora de public e novas páginas HTML (fail-closed)
  assert.equal((await invoke('/.env')).status, 400);
  assert.equal((await invoke('/.git/config')).status, 400);
  assert.equal((await invoke('/escape.js')).status, 403);
  assert.equal((await invoke('/nova-pagina-futura.html')).status, 302);
  assert.equal((await invoke('/offline.html')).status, 200);

  // Cache-Control diferenciado para /vendor/*
  const vendorRes = await invoke('/vendor/echarts/echarts.min.js');
  assert.match(vendorRes.headers['cache-control'], /max-age=604800/);

  // Compressão Brotli/Gzip em respostas JSON >= 1 KB
  user = { id: '1', admin: true };
  const compressed = await invoke('/api/health', 'GET', { 'accept-encoding': 'br, gzip' });
  assert.equal(compressed.status, 200);
  assert.equal(compressed.headers['content-encoding'], 'br');
  assert.equal(compressed.headers['vary'], 'Accept-Encoding');
  assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(compressed.body).toString('utf8')), { data: 'x'.repeat(2048) });

  // CSRF: rejeita same-site e Referer cross-origin
  assert.equal((await invoke('/api/planning', 'POST', { 'sec-fetch-site': 'same-site', 'content-type': 'application/json' })).status, 403);
  assert.equal((await invoke('/api/planning', 'POST', { referer: 'https://evil.test/form', 'content-type': 'application/json' })).status, 403);
});

test('logout revoga o JWT da sessão no servidor antes da expiração', async () => {
  const jose = await import('jose');
  const secret = 'revocation-test-secret-with-more-than-32-characters';
  const cfg = { sessionSecret: secret, sessionDurationHours: 8, sessionCookieName: 'sid', tenantId: 't', clientId: 'c', issuer: 'i', jwksUri: 'https://example.invalid/k' };
  const revoked = new Set();
  const context = {
    module: { exports: {} }, URL, TextEncoder,
    jose,
    require(name) {
      if (name === 'node:crypto') return require(name);
      if (name.includes('config/auth')) return { getAuthConfig: () => cfg };
      if (name === '../repositories/authRepository') {
        return {
          findCurrentSessionUser: async (_employeeId, sessionId) => revoked.has(sessionId) ? null : {
            employeeId: '7', name: 'Ana', ssoEnabled: true, employeeActive: true, blocked: false
          },
          revokeStoredSession: async sessionId => { revoked.add(sessionId); }
        };
      }
      throw new Error(`Unexpected require: ${name}`);
    }
  };
  const source = fs.readFileSync(path.join(root, 'backend/services/authService.js'), 'utf8').replace("import('jose')", 'Promise.resolve(jose)');
  vm.runInNewContext(source, context);
  const { createSessionToken, verifySessionToken, revokeSessionToken } = context.module.exports;
  const token = await createSessionToken({ id: '7', name: 'Ana', email: 'ana@test.invalid' });
  assert.equal((await verifySessionToken(token))?.id, '7');
  await revokeSessionToken(token);
  assert.equal(await verifySessionToken(token), null);
});

test('proteções contra prototype lookup, URLs inseguras, anos ONS fora da faixa e ícones maliciosos', async () => {
  const { normalizeRbacEntity } = require('../backend/repositories/rbacSettingsRepository');
  assert.throws(() => normalizeRbacEntity('constructor', {}), e => e.statusCode === 404);
  assert.throws(() => normalizeRbacEntity('toString', {}), e => e.statusCode === 404);

  const { getRecordPlant } = require('../backend/repositories/authorizationRepository');
  await assert.rejects(getRecordPlant('constructor', 1), /inválida/);

  const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');
  assert.throws(() => parseScenarioPayload({ nome: 'Teste', plantId: 1, mes_base: '2026-99' }), e => e.statusCode === 400);
  assert.throws(() => parseScenarioPayload({ nome: 'Teste', plantId: 1, horizonte_meses: 500 }), e => e.statusCode === 400);
  assert.throws(() => parseScenarioPayload({ nome: 'Teste', plantId: 1, config: { pad: 'a'.repeat(70000) } }), e => e.statusCode === 400);

  const { triggerSync } = require('../backend/services/onsSyncService');
  assert.throws(() => triggerSync({ action: 'atualizar_ons', yearStart: 1, yearEnd: 99999 }), e => e.statusCode === 400);

  // icons.js ignora nomes fora da allowlist (evita injeção CSS url())
  const iconSource = fs.readFileSync(path.join(root, 'public/js/icons.js'), 'utf8').replace(/^export /gm, '');
  let replaced = 0;
  const makeNode = (name) => ({ dataset: { localIcon: name }, className: '', replaceWith() { replaced++; } });
  const iconCtx = { document: { createElement: () => ({ style: { setProperty() {} }, setAttribute() {} }) } };
  vm.runInNewContext(iconSource, iconCtx);
  iconCtx.replaceLocalIcons({ querySelectorAll: () => [makeNode("../evil')"), makeNode('bell')] });
  assert.equal(replaced, 1);
});
