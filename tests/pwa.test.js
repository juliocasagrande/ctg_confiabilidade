const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');

const root = path.resolve(__dirname, '..');
const publicDir = path.join(root, 'public');
const serverPath = path.join(root, 'server.js');
const requireFromServer = createRequire(serverPath);

function createServerHarness() {
  let handler;
  let user = null;
  const context = {
    __dirname: root,
    URL,
    process: { env: {}, on() {} },
    console: { log() {}, error() {} },
    require(name) {
      if (name === 'node:http') return { createServer(fn) { handler = fn; return { listen() {} }; } };
      if (name === 'node:path') return path;
      if (name === 'node:fs') {
        return {
          stat: (filePath, cb) => fs.stat(filePath, cb),
          createReadStream: (filePath) => fs.createReadStream(filePath)
        };
      }
      if (name === 'dotenv') return { config() {} };
      if (name.includes('config/auth')) return { getAuthConfig: () => ({ redirectUri: 'http://dashboard.test/blank.html' }) };
      if (name.includes('readCache')) return { executiveCache: { clear() {} } };
      if (name.includes('authorizationService')) return { authorizePage: async () => {} };
      if (name.includes('authController')) {
        return {
          handleAuthRequest: async () => false,
          authenticateRequest: async () => user,
          assertSameOrigin: () => {}
        };
      }
      if (name.includes('dashboardController')) return { handleApiRequest: async () => false };
      return requireFromServer(name);
    }
  };
  vm.runInNewContext(fs.readFileSync(serverPath, 'utf8'), context);

  return {
    setUser(value) { user = value; },
    invoke(url, method = 'GET', headers = {}) {
      return new Promise((resolve, reject) => {
        const res = new EventEmitter();
        res.headers = {};
        res.headersSent = false;
        const chunks = [];
        res.setHeader = (key, value) => { res.headers[key.toLowerCase()] = value; };
        res.writeHead = (status, values = {}) => {
          res.status = status;
          for (const [k, v] of Object.entries(values)) res.setHeader(k, v);
          res.headersSent = true;
        };
        res.write = (chunk) => { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
        res.end = (chunk) => {
          if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
          res.body = Buffer.concat(chunks).toString('utf8');
          res.emit('finish');
          resolve(res);
        };
        res.destroy = () => { res.destroyed = true; resolve(res); };
        handler({ url, method, headers: { host: 'dashboard.test', ...headers } }, res).catch(reject);
      });
    }
  };
}

function createServiceWorkerHarness({ fetchImpl } = {}) {
  const listeners = new Map();
  const stores = new Map();
  let skipWaitingCalled = false;
  let claimCalled = false;

  function makeCache(name) {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    const keyOf = (req) => (typeof req === 'string' ? req : new URL(req.url).pathname);
    return {
      async addAll(urls) {
        for (const url of urls) {
          map.set(url, { ok: true, status: 200, type: 'basic', url, body: `cached:${url}`, clone() { return { ...this }; } });
        }
      },
      async match(req) {
        return map.get(keyOf(req)) || undefined;
      },
      async put(req, res) {
        map.set(keyOf(req), res);
      }
    };
  }

  const caches = {
    async open(name) { return makeCache(name); },
    async keys() { return Array.from(stores.keys()); },
    async delete(name) { return stores.delete(name); },
    async match(req) {
      for (const name of stores.keys()) {
        const hit = await makeCache(name).match(req);
        if (hit) return hit;
      }
      return undefined;
    }
  };

  class FakeResponse {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.statusText = init.statusText ?? 'OK';
      this.headers = init.headers ?? {};
      this.ok = this.status >= 200 && this.status < 300;
      this.type = init.type ?? 'basic';
    }
    clone() {
      return new FakeResponse(this.body, {
        status: this.status,
        statusText: this.statusText,
        headers: this.headers,
        type: this.type
      });
    }
  }

  const selfObj = {
    location: { origin: 'https://dashboard.test' },
    addEventListener(type, fn) { listeners.set(type, fn); },
    skipWaiting() { skipWaitingCalled = true; },
    clients: { async claim() { claimCalled = true; } }
  };

  const context = {
    self: selfObj,
    caches,
    URL,
    Response: FakeResponse,
    fetch: fetchImpl || (async (req) => new FakeResponse(`net:${req.url}`, { status: 200 }))
  };

  const source = fs.readFileSync(path.join(publicDir, 'sw.js'), 'utf8');
  vm.runInNewContext(source, context);
  const { staticCache, runtimeCache } = vm.runInContext(
    '({ staticCache: STATIC_CACHE, runtimeCache: RUNTIME_CACHE })', context
  );

  return {
    stores,
    staticCache,
    runtimeCache,
    FakeResponse,
    get skipWaitingCalled() { return skipWaitingCalled; },
    get claimCalled() { return claimCalled; },
    async triggerInstall() {
      let pending;
      listeners.get('install')({ waitUntil(p) { pending = p; } });
      await pending;
    },
    async triggerActivate() {
      let pending;
      listeners.get('activate')({ waitUntil(p) { pending = p; } });
      await pending;
    },
    triggerMessage(data) {
      listeners.get('message')({ data });
    },
    async dispatchFetch({ url, method = 'GET', mode = 'cors', accept = '*/*' }) {
      let responded = false;
      let responsePromise = null;
      const waitList = [];
      const event = {
        request: {
          url,
          method,
          mode,
          headers: { get: (k) => (k.toLowerCase() === 'accept' ? accept : null) }
        },
        respondWith(p) { responded = true; responsePromise = Promise.resolve(p); },
        waitUntil(p) { waitList.push(Promise.resolve(p)); }
      };
      listeners.get('fetch')(event);
      const response = responded ? await responsePromise : null;
      await Promise.all(waitList);
      return { responded, response };
    }
  };
}

test('manifest.webmanifest é válido e todos os ícones e atalhos existem em public/', () => {
  const manifestPath = path.join(publicDir, 'manifest.webmanifest');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.scope, '/');
  assert.ok(manifest.name && manifest.short_name);
  assert.ok(manifest.start_url.startsWith('/'));
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);

  const sizes = new Set(manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`));
  assert.ok(sizes.has('192x192:any'));
  assert.ok(sizes.has('512x512:any'));
  assert.ok(sizes.has('192x192:maskable'));
  assert.ok(sizes.has('512x512:maskable'));

  for (const icon of manifest.icons) {
    const filePath = path.join(publicDir, icon.src.replace(/^\//, ''));
    assert.ok(fs.existsSync(filePath), `Ícone ausente: ${icon.src}`);
  }
  for (const shortcut of manifest.shortcuts || []) {
    const pagePath = path.join(publicDir, shortcut.url.split('?')[0].replace(/^\//, ''));
    assert.ok(fs.existsSync(pagePath), `Atalho aponta para página ausente: ${shortcut.url}`);
  }
});

test('server.js entrega manifest, Service Worker e página offline com cabeçalhos corretos', async () => {
  const server = createServerHarness();

  const manifestRes = await server.invoke('/manifest.webmanifest');
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers['content-type'], 'application/manifest+json; charset=utf-8');

  const swRes = await server.invoke('/sw.js');
  assert.equal(swRes.status, 200);
  assert.equal(swRes.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(swRes.headers['service-worker-allowed'], '/');
  assert.match(swRes.headers['cache-control'], /no-cache/);
  assert.match(swRes.headers.etag, /^W\/"/);

  const swUnchanged = await server.invoke('/sw.js', 'GET', { 'if-none-match': swRes.headers.etag });
  assert.equal(swUnchanged.status, 304);
  assert.equal(swUnchanged.headers['service-worker-allowed'], '/');

  // offline.html é pública para permitir pré-cache mesmo antes do login; index.html segue protegida.
  const offlineRes = await server.invoke('/offline.html');
  assert.equal(offlineRes.status, 200);
  assert.match(offlineRes.body, /Você está sem conexão/);

  const indexUnauth = await server.invoke('/index.html');
  assert.equal(indexUnauth.status, 302);
});

test('todas as telas HTML da aplicação incluem manifest, ícones e scripts PWA sem afetar blank.html', () => {
  const htmlFiles = fs.readdirSync(publicDir).filter((file) => file.endsWith('.html'));
  assert.ok(htmlFiles.length >= 13);

  for (const file of htmlFiles) {
    const content = fs.readFileSync(path.join(publicDir, file), 'utf8');
    if (file === 'blank.html') {
      assert.doesNotMatch(content, /\/js\/pwa\.js/, 'blank.html não deve registrar SW');
      continue;
    }
    assert.match(content, /rel="manifest"\s+href="\/manifest\.webmanifest"/, `${file} sem manifest`);
    assert.match(content, /apple-touch-icon/, `${file} sem apple-touch-icon`);
    assert.match(content, /name="theme-color"/, `${file} sem theme-color`);
    assert.match(content, /\/css\/pwa\.css/, `${file} sem pwa.css`);
    if (file !== 'offline.html') {
      assert.match(content, /\/js\/pwa\.js/, `${file} sem pwa.js`);
    }
  }
});

test('Service Worker pré-armazena arquivos existentes, limpa caches antigos e respeita SKIP_WAITING', async () => {
  const sw = createServiceWorkerHarness();
  sw.stores.set('ctg-pwa-static-v0', new Map([['/old.css', {}]]));
  sw.stores.set('other-cache', new Map([['/keep', {}]]));

  await sw.triggerInstall();
  const precached = sw.stores.get(sw.staticCache);
  assert.ok(precached && precached.size > 0);
  for (const url of precached.keys()) {
    const filePath = path.join(publicDir, url.replace(/^\//, ''));
    assert.ok(fs.existsSync(filePath), `URL em PRECACHE_URLS não existe: ${url}`);
  }

  await sw.triggerActivate();
  assert.equal(sw.stores.has('ctg-pwa-static-v0'), false);
  assert.equal(sw.stores.has('other-cache'), true);
  assert.equal(sw.claimCalled, true);

  sw.triggerMessage({ type: 'SKIP_WAITING' });
  assert.equal(sw.skipWaitingCalled, true);
});

test('Service Worker nunca intercepta APIs, MSAL bridge ou requisições externas e nunca armazena HTML protegido', async () => {
  let networkAvailable = true;
  const sw = createServiceWorkerHarness({
    fetchImpl: async (req) => {
      if (!networkAvailable) throw new Error('Network offline');
      return { ok: true, status: 200, type: 'basic', url: req.url, body: `live:${req.url}`, clone() { return { ...this }; } };
    }
  });
  await sw.triggerInstall();

  // Nunca intercepta /api/*, /lakehouse-api/*, /blank.html, /sw.js, POST ou origens externas.
  for (const request of [
    { url: 'https://dashboard.test/api/executive' },
    { url: 'https://dashboard.test/api/auth/session' },
    { url: 'https://dashboard.test/lakehouse-api/api/telemetry/stream' },
    { url: 'https://dashboard.test/lakehouse-api/api/assets' },
    { url: 'https://dashboard.test/blank.html', mode: 'navigate' },
    { url: 'https://dashboard.test/sw.js' },
    { url: 'https://dashboard.test/index.html', method: 'POST' },
    { url: 'https://login.microsoftonline.com/common/oauth2' }
  ]) {
    const result = await sw.dispatchFetch(request);
    assert.equal(result.responded, false, `Não deveria interceptar ${request.url} (${request.method || 'GET'})`);
  }

  // Navegação HTML online busca sempre da rede e não grava no cache runtime.
  const onlineNav = await sw.dispatchFetch({ url: 'https://dashboard.test/index.html', mode: 'navigate' });
  assert.equal(onlineNav.responded, true);
  assert.equal(onlineNav.response.body, 'live:https://dashboard.test/index.html');
  assert.equal(sw.stores.get(sw.runtimeCache)?.has('/index.html') ?? false, false);

  // Navegação HTML offline devolve a página /offline.html pré-armazenada.
  networkAvailable = false;
  const offlineNav = await sw.dispatchFetch({ url: 'https://dashboard.test/planning.html', mode: 'navigate' });
  assert.equal(offlineNav.responded, true);
  assert.equal(offlineNav.response.body, 'cached:/offline.html');

  // Assets estáticos públicos são armazenados e servidos em cache.
  networkAvailable = true;
  const assetOnline = await sw.dispatchFetch({ url: 'https://dashboard.test/vendor/echarts/echarts.min.js' });
  assert.equal(assetOnline.responded, true);
  assert.equal(assetOnline.response.body, 'live:https://dashboard.test/vendor/echarts/echarts.min.js');

  networkAvailable = false;
  const assetOffline = await sw.dispatchFetch({ url: 'https://dashboard.test/vendor/echarts/echarts.min.js' });
  assert.equal(assetOffline.responded, true);
  assert.equal(assetOffline.response.body, 'live:https://dashboard.test/vendor/echarts/echarts.min.js');
});
