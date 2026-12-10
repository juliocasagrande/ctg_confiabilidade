const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const lakehouseOwner = { id: '1806', admin: true };

function loadAuthService(repository = {}) {
  const context = { module: { exports: {} }, require: () => repository };
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'backend/services/authorizationService.js'), 'utf8'),
    context
  );
  return context.module.exports;
}

function loadProxyService({ user = null, permissions = [], authService } = {}) {
  const s = authService || loadAuthService({ listUserPermissions: async () => permissions });
  const modPath = path.join(root, 'backend/services/lakehouseProxyService.js');
  const req = createRequire(modPath);
  const context = {
    module: { exports: {} },
    Buffer,
    URL,
    process,
    console: { log() {}, error() {} },
    require(specifier) {
      if (specifier.includes('authController')) {
        return {
          authenticateRequest: async () => user,
          assertSameOrigin: () => {}
        };
      }
      if (specifier.includes('authorizationService')) {
        return s;
      }
      return req(specifier);
    }
  };
  vm.runInNewContext(fs.readFileSync(modPath, 'utf8'), context);
  return context.module.exports;
}

const perm = (application, plantId, permission, module = 'GERAL') => ({
  application,
  plantId,
  permission,
  module
});

test('authorizationService protege as 4 subpáginas Lakehouse por aplicação e módulo RBAC', async () => {
  let granted = [];
  const s = loadAuthService({ listUserPermissions: async () => granted });

  assert.deepEqual({ ...s.PAGE_APPLICATIONS['/lakehouse.html'] }, { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'VISUALIZAR' });
  assert.deepEqual({ ...s.PAGE_APPLICATIONS['/lakehouse-analysis.html'] }, { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'VISUALIZAR' });
  assert.deepEqual({ ...s.PAGE_APPLICATIONS['/lakehouse-health.html'] }, { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'SAUDE_PI_MDM' });
  assert.deepEqual({ ...s.PAGE_APPLICATIONS['/lakehouse-data.html'] }, { application: 'ENGENHARIA', module: 'LAKEHOUSE', permission: 'LAKEHOUSE_DADOS' });

  // Sem permissão ENGENHARIA/LAKEHOUSE: 403 em todas as 4 subpáginas
  for (const page of ['/lakehouse.html', '/lakehouse-health.html', '/lakehouse-analysis.html', '/lakehouse-data.html']) {
    await assert.rejects(() => s.authorizePage({ id: 10, admin: false }, page), (e) => e.statusCode === 403);
  }

  // A conta autorizada continua sujeita às permissões do módulo quando não tem papel de administrador.
  const ownerWithoutAdmin = { ...lakehouseOwner, admin: false };
  granted = [perm('ENGENHARIA', 1, 'VISUALIZAR', 'LAKEHOUSE')];
  await s.authorizePage(ownerWithoutAdmin, '/lakehouse.html');
  await s.authorizePage(ownerWithoutAdmin, '/lakehouse-analysis.html');
  await assert.rejects(() => s.authorizePage(ownerWithoutAdmin, '/lakehouse-health.html'), (e) => e.statusCode === 403);
  await assert.rejects(() => s.authorizePage(ownerWithoutAdmin, '/lakehouse-data.html'), (e) => e.statusCode === 403);

  // Delegação manual Saúde PI & MDM: libera /lakehouse-health.html
  granted.push(perm('ENGENHARIA', 1, 'SAUDE_PI_MDM', 'LAKEHOUSE'));
  await s.authorizePage(ownerWithoutAdmin, '/lakehouse-health.html');
  await assert.rejects(() => s.authorizePage(ownerWithoutAdmin, '/lakehouse-data.html'), (e) => e.statusCode === 403);

  // Delegação manual Lakehouse & Dados: libera /lakehouse-data.html
  granted.push(perm('ENGENHARIA', 1, 'LAKEHOUSE_DADOS', 'LAKEHOUSE'));
  await s.authorizePage(ownerWithoutAdmin, '/lakehouse-data.html');

  for (const [page, rule] of Object.entries(s.PAGE_APPLICATIONS)) {
    if (rule.module !== 'LAKEHOUSE') continue;
    await s.authorizePage(lakehouseOwner, page);
    await assert.rejects(() => s.authorizePage({ id: '1', admin: true }, page), (e) => e.statusCode === 403);
    await assert.rejects(() => s.authorizePage({ id: '10', admin: false }, page), (e) => e.statusCode === 403);
  }
});

test('lakehouseProxyService mapeia hierarquia de 3 níveis e assina contexto HMAC-SHA256', () => {
  const { resolveLakehouseAccess, signLakehouseContext } = loadProxyService();

  const adminRes = resolveLakehouseAccess(lakehouseOwner, { admin: true, lakehouseOwner: true, permissions: [] });
  assert.equal(adminRes.authorized, true);
  assert.equal(adminRes.role, 'SUPERADMIN');
  assert.equal(adminRes.allowedPlantIds, null);
  assert.equal(adminRes.permissions.length, 5);

  const noneRes = resolveLakehouseAccess({ id: 2, admin: false }, { admin: false, permissions: [] });
  assert.equal(noneRes.authorized, false);
  assert.equal(noneRes.role, null);

  const viewerRes = resolveLakehouseAccess(
    { id: 3, admin: false },
    { admin: false, lakehouseOwner: true, permissions: [perm('ENGENHARIA', 7, 'VISUALIZAR', 'LAKEHOUSE')] }
  );
  assert.equal(viewerRes.authorized, true);
  assert.equal(viewerRes.role, 'VIEWER');
  assert.deepEqual([...viewerRes.permissions], ['GERAL:VISUALIZAR']);
  assert.deepEqual([...viewerRes.allowedPlantIds], [7]);

  const catalogAdminRes = resolveLakehouseAccess(
    { id: 4, admin: false },
    {
      admin: false,
      lakehouseOwner: true,
      permissions: [
        perm('ENGENHARIA', 7, 'VISUALIZAR', 'LAKEHOUSE'),
        perm('ENGENHARIA', 7, 'SAUDE_PI_MDM', 'LAKEHOUSE'),
        perm('ENGENHARIA', 7, 'GERENCIAR_CATALOGO', 'LAKEHOUSE')
      ]
    }
  );
  assert.equal(catalogAdminRes.authorized, true);
  assert.equal(catalogAdminRes.role, 'ADMIN');
  assert.deepEqual([...catalogAdminRes.permissions], ['GERAL:VISUALIZAR', 'GERAL:SAUDE_PI_MDM', 'GERAL:GERENCIAR_CATALOGO']);

  const superAdminRes = resolveLakehouseAccess(
    { id: 5, admin: false },
    {
      admin: false,
      lakehouseOwner: true,
      permissions: [
        perm('ENGENHARIA', 7, 'VISUALIZAR', 'LAKEHOUSE'),
        perm('ENGENHARIA', 7, 'SAUDE_PI_MDM', 'LAKEHOUSE'),
        perm('ENGENHARIA', 7, 'GERENCIAR_CATALOGO', 'LAKEHOUSE'),
        perm('ENGENHARIA', 7, 'LAKEHOUSE_DADOS', 'LAKEHOUSE'),
        perm('ENGENHARIA', 7, 'ADMINISTRAR_LAKEHOUSE', 'LAKEHOUSE')
      ]
    }
  );
  assert.equal(superAdminRes.role, 'SUPERADMIN');

  const secret = 'a'.repeat(64);
  const { encoded, signature } = signLakehouseContext(
    { id: 42, email: 'eng@ctgbr.com.br', name: 'Engenharia CTG', admin: false },
    catalogAdminRes,
    secret
  );
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  assert.equal(signature, expectedSig);
  const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  assert.equal(decoded.user_id, 42);
  assert.equal(decoded.role, 'ADMIN');
  assert.equal(decoded.ctg_admin, false);
  assert.deepEqual(decoded.allowed_plant_ids, [7]);
  assert.ok(decoded.exp > decoded.iat);
});

test('proxyLakehouseRequest valida segredo, sessão, RBAC e encaminha JSON e SSE com assinatura HMAC', async (t) => {
  const prevUrl = process.env.LAKEHOUSE_API_URL;
  const prevSecret = process.env.LAKEHOUSE_PROXY_SECRET;

  const received = [];
  const upstream = http.createServer((req, res) => {
    received.push({ url: req.url, method: req.method, headers: req.headers });
    if (req.url === '/api/telemetry/stream') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'set-cookie': 'leak=1',
        'x-powered-by': 'Express'
      });
      res.end('event: tick\ndata: {"ok":true}\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'x-powered-by': 'Express' });
    res.end(JSON.stringify({ items: [1, 2, 3] }));
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const { port } = upstream.address();

  t.after(async () => {
    await new Promise((resolve) => upstream.close(resolve));
    if (prevUrl === undefined) delete process.env.LAKEHOUSE_API_URL;
    else process.env.LAKEHOUSE_API_URL = prevUrl;
    if (prevSecret === undefined) delete process.env.LAKEHOUSE_PROXY_SECRET;
    else process.env.LAKEHOUSE_PROXY_SECRET = prevSecret;
  });

  function invokeProxy(proxyFn, pathname) {
    return new Promise((resolve, reject) => {
      const req = new EventEmitter();
      req.method = 'GET';
      req.headers = { host: 'localhost:3301', accept: 'application/json' };
      req.socket = { remoteAddress: '127.0.0.1' };
      const res = new EventEmitter();
      res.headers = {};
      res.headersSent = false;
      const chunks = [];
      res.writeHead = (status, headers = {}) => {
        res.status = status;
        for (const [k, v] of Object.entries(headers)) res.headers[k.toLowerCase()] = v;
        res.headersSent = true;
      };
      res.write = (chunk) => { chunks.push(Buffer.from(chunk)); return true; };
      res.end = (chunk) => {
        if (chunk !== undefined) chunks.push(Buffer.from(chunk));
        res.body = Buffer.concat(chunks).toString('utf8');
        resolve(res);
      };
      res.destroy = () => resolve(res);

      const sendJson = (response, status, payload) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      proxyFn(req, res, new URL(pathname, 'http://localhost:3301'), sendJson).catch(reject);
    });
  }

  // Sem segredo configurado -> 503
  delete process.env.LAKEHOUSE_PROXY_SECRET;
  process.env.LAKEHOUSE_API_URL = `http://127.0.0.1:${port}`;
  const noSecretProxy = loadProxyService({ user: { id: 1, admin: true } });
  const r503 = await invokeProxy(noSecretProxy.proxyLakehouseRequest, '/lakehouse-api/api/assets');
  assert.equal(r503.status, 503);

  const secret = 'b'.repeat(64);
  process.env.LAKEHOUSE_PROXY_SECRET = secret;

  // Rota fora de /api/ -> 404
  const r404 = await invokeProxy(noSecretProxy.proxyLakehouseRequest, '/lakehouse-api/health');
  assert.equal(r404.status, 404);

  // Sem sessão -> 401
  const unauthProxy = loadProxyService({ user: null });
  const r401 = await invokeProxy(unauthProxy.proxyLakehouseRequest, '/lakehouse-api/api/assets');
  assert.equal(r401.status, 401);

  // Outro administrador não recebe acesso ao proxy.
  const forbiddenProxy = loadProxyService({ user: { id: 9, admin: true } });
  const r403 = await invokeProxy(forbiddenProxy.proxyLakehouseRequest, '/lakehouse-api/api/assets');
  assert.equal(r403.status, 403);

  // Autorizado JSON + SSE
  const okProxy = loadProxyService({
    user: { ...lakehouseOwner, admin: false },
    permissions: [perm('ENGENHARIA', 3, 'VISUALIZAR', 'LAKEHOUSE')]
  });
  const r200 = await invokeProxy(okProxy.proxyLakehouseRequest, '/lakehouse-api/api/assets?tree=1');
  assert.equal(r200.status, 200);
  assert.deepEqual(JSON.parse(r200.body), { items: [1, 2, 3] });
  assert.equal(r200.headers['x-powered-by'], undefined);
  assert.equal(received[0].url, '/api/assets?tree=1');
  assert.ok(received[0].headers['x-ctg-auth-context']);
  assert.equal(
    received[0].headers['x-ctg-auth-signature'],
    crypto.createHmac('sha256', secret).update(received[0].headers['x-ctg-auth-context']).digest('base64url')
  );

  const rSse = await invokeProxy(okProxy.proxyLakehouseRequest, '/lakehouse-api/api/telemetry/stream');
  assert.equal(rSse.status, 200);
  assert.equal(rSse.headers['cache-control'], 'no-cache, no-transform');
  assert.equal(rSse.headers['x-accel-buffering'], 'no');
  assert.equal(rSse.headers['set-cookie'], undefined);
  assert.match(rSse.body, /event: tick/);
});

test('server.js entrega SPA Lakehouse com CSP dedicado, proteção RBAC e cache imutável de assets', async () => {
  const serverPath = path.join(root, 'server.js');
  const reqFromServer = createRequire(serverPath);
  let handler;
  let user = null;
  let granted = [];
  const authSvc = loadAuthService({ listUserPermissions: async () => granted });

  const context = {
    __dirname: root,
    URL,
    Buffer,
    process: { env: {}, on() {} },
    console: { log() {}, error() {} },
    require(name) {
      if (name === 'node:http') return { createServer(fn) { handler = fn; return { listen() {} }; } };
      if (name === 'node:path') return path;
      if (name === 'node:fs') {
        return {
          stat: (fp, cb) => fs.stat(fp, cb),
          createReadStream: (fp) => fs.createReadStream(fp)
        };
      }
      if (name === 'dotenv') return { config() {} };
      if (name.includes('config/auth')) return { getAuthConfig: () => ({ redirectUri: 'http://dashboard.test/blank.html' }) };
      if (name.includes('readCache')) return { executiveCache: { clear() {} } };
      if (name.includes('authorizationService')) return authSvc;
      if (name.includes('authController')) {
        return {
          handleAuthRequest: async () => false,
          authenticateRequest: async () => user,
          assertSameOrigin: () => {}
        };
      }
      if (name.includes('dashboardController')) return { handleApiRequest: async () => false };
      return reqFromServer(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(serverPath, 'utf8'), context);

  function invoke(urlPath) {
    return new Promise((resolve, reject) => {
      const res = new EventEmitter();
      res.headers = {};
      res.headersSent = false;
      const chunks = [];
      res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
      res.writeHead = (status, headers = {}) => {
        res.status = status;
        for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
        res.headersSent = true;
      };
      res.write = (c) => { chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); return true; };
      res.end = (c) => {
        if (c !== undefined) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)));
        res.body = Buffer.concat(chunks).toString('utf8');
        resolve(res);
      };
      res.destroy = () => resolve(res);
      handler({ url: urlPath, method: 'GET', headers: { host: 'dashboard.test' } }, res).catch(reject);
    });
  }

  // Sem login -> 302 para /login.html
  assert.equal((await invoke('/lakehouse.html')).status, 302);
  assert.equal((await invoke('/lakehouse')).status, 302);

  // Logado sem permissão -> 403
  user = { id: 10, admin: false };
  granted = [];
  assert.equal((await invoke('/lakehouse.html')).status, 403);
  assert.equal((await invoke('/lakehouse')).status, 403);

  // Conta autorizada com permissão de visualização.
  user = { ...lakehouseOwner, admin: false };
  granted = [perm('ENGENHARIA', 1, 'VISUALIZAR', 'LAKEHOUSE')];
  const spaRes = await invoke('/lakehouse.html');
  assert.equal(spaRes.status, 200);
  assert.match(spaRes.body, /Supervisório Lakehouse/);
  assert.match(spaRes.headers['content-security-policy'], /'unsafe-inline'/);
  assert.equal((await invoke('/lakehouse-health.html')).status, 403);
  assert.equal((await invoke('/lakehouse-data.html')).status, 403);

  // Logado com SAUDE_PI_MDM e LAKEHOUSE_DADOS -> 200 em /lakehouse-health.html e /lakehouse-data.html
  granted.push(perm('ENGENHARIA', 1, 'SAUDE_PI_MDM', 'LAKEHOUSE'));
  granted.push(perm('ENGENHARIA', 1, 'LAKEHOUSE_DADOS', 'LAKEHOUSE'));
  assert.equal((await invoke('/lakehouse-health.html')).status, 200);
  assert.equal((await invoke('/lakehouse-data.html')).status, 200);

  user = { id: '10', admin: true };
  const entryPoints = ['/lakehouse', '/lakehouse/', '/lakehouse/index.html', '/lakehouse-health.html',
    '/lakehouse-analysis.html', '/lakehouse-data.html', '/lakehouse-api.html'];
  for (const page of entryPoints) assert.equal((await invoke(page)).status, 403, page);
  user = lakehouseOwner;
  for (const page of entryPoints) assert.equal((await invoke(page)).status, 200, page);
});

test('bundle public/lakehouse, sidebars, Service Worker e migração 020 estão íntegros', () => {
  // Bundle React compilado e assets referenciados
  const lakehouseIndex = fs.readFileSync(path.join(publicDir, 'lakehouse/index.html'), 'utf8');
  const assetRefs = [...lakehouseIndex.matchAll(/(?:src|href)="(\/lakehouse\/assets\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(assetRefs.length >= 2, 'index.html do Lakehouse deve referenciar assets compilados');
  for (const ref of assetRefs) {
    assert.ok(fs.existsSync(path.join(publicDir, ref.replace(/^\//, ''))), `Asset ausente: ${ref}`);
  }

  const sidebar = fs.readFileSync(path.join(publicDir, 'js/sidebar.mjs'), 'utf8');
  for (const ref of [
    'data-access-application="ENGENHARIA" data-access-module="LAKEHOUSE"',
    'href="/lakehouse.html"',
    'href="/lakehouse-health.html"',
    'href="/lakehouse-analysis.html"',
    'href="/lakehouse-data.html"',
    'href="/lakehouse-api.html"',
    'data-access-permission="SAUDE_PI_MDM"',
    'data-access-permission="LAKEHOUSE_DADOS"',
  ]) {
    assert.ok(sidebar.includes(ref), 'Sidebar compartilhada sem ' + ref);
  }

  const hostedSidebar = fs.readFileSync(path.join(root, 'lakehouse/frontend/src/components/HostedSidebar.tsx'), 'utf8');
  assert.ok(hostedSidebar.includes('/js/sidebar.mjs'));
  assert.ok(hostedSidebar.includes('/css/sidebar.css'));

  // Service Worker nunca intercepta /lakehouse-api/*
  const swSource = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
  assert.ok(swSource.includes("lowerPath.startsWith('/lakehouse-api/')"));

  // Migração 020 contém aplicação, módulos, permissões e perfis esperados
  const sqlMigration = fs.readFileSync(
    path.join(root, 'backend/migrations/020_add_lakehouse_access_control.sql'),
    'utf8'
  );
  for (const token of [
    "'LAKEHOUSE'",
    "'GERAL'",
    "'LAKEHOUSE_DADOS'",
    "'VISUALIZAR'",
    "'GERENCIAR_CATALOGO'",
    "'ADMINISTRAR_LAKEHOUSE'",
    "'VISUALIZADOR'",
    "'ADMINISTRADOR_CATALOGO'",
    "'SUPERADMIN_LAKEHOUSE'"
  ]) {
    assert.ok(sqlMigration.includes(token), `Migração 020 sem ${token}`);
  }
});
