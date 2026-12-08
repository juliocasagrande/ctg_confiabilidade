const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '..');
const config = {
  sessionSecret: 'expiration-test-secret-with-more-than-32-characters',
  sessionCookieName: 'expiration_test',
  sessionDurationHours: 8,
  tenantId: 'test-tenant', clientId: 'test-client', issuer: 'test-issuer',
  jwksUri: 'https://example.invalid/keys'
};
const activeUser = { employeeId: '42', name: 'Teste', ssoEnabled: true, employeeActive: true, blocked: false };

async function authService() {
  const jose = await import('jose');
  const { publicKey, privateKey } = await jose.generateKeyPair('RS256');
  const calls = { reads: 0, writes: 0 };
  const context = {
    module: { exports: {} }, URL, TextEncoder,
    jose: { ...jose, createRemoteJWKSet: () => publicKey },
    require(name) {
      if (name === 'node:crypto') return require(name);
      if (name.includes('config/auth')) return { getAuthConfig: () => config };
      return {
        findCurrentSessionUser: async () => { calls.reads++; return activeUser; },
        findUserByAzureIdentity: async () => { calls.reads++; return activeUser; },
        recordSuccessfulSsoLogin: async () => { calls.writes++; }
      };
    }
  };
  const source = fs.readFileSync(path.join(root, 'backend/services/authService.js'), 'utf8')
    .replace("import('jose')", 'Promise.resolve(jose)');
  vm.runInNewContext(source, context);
  return { ...context.module.exports, calls, jose, privateKey };
}

test('sessão vencida é recusada antes de consultar o banco e uma sessão nova continua válida', async () => {
  const service = await authService();
  const expired = await new service.jose.SignJWT({}).setProtectedHeader({ alg: 'HS256' })
    .setSubject('42').setIssuer('ctg-dashboard').setAudience('ctg-dashboard-session')
    .setIssuedAt(Math.floor(Date.now() / 1000) - 120).setExpirationTime(Math.floor(Date.now() / 1000) - 60)
    .sign(new TextEncoder().encode(config.sessionSecret));
  assert.equal(await service.verifySessionToken(expired), null);
  assert.equal(service.calls.reads, 0);
  const fresh = await service.createSessionToken({ id: '42', name: 'Teste', email: 'test@example.invalid' });
  assert.equal((await service.verifySessionToken(fresh)).id, '42');
  assert.equal(service.calls.reads, 1);
});

test('ID token Microsoft vencido retorna 401, sem consultar ou alterar contas', async () => {
  const service = await authService();
  const expired = await new service.jose.SignJWT({ tid: config.tenantId, oid: 'test-object' })
    .setProtectedHeader({ alg: 'RS256' }).setIssuer(config.issuer).setAudience(config.clientId)
    .setIssuedAt(Math.floor(Date.now() / 1000) - 120).setExpirationTime(Math.floor(Date.now() / 1000) - 60)
    .sign(service.privateKey);
  await assert.rejects(service.authenticateAzureUser(expired), error => error.statusCode === 401);
  assert.equal(service.calls.reads, 0);
  assert.equal(service.calls.writes, 0);
});

test('sessão vencida produz JSON nas APIs e redirecionamento apenas na navegação HTML', async () => {
  const service = await authService();
  const expired = await new service.jose.SignJWT({}).setProtectedHeader({ alg: 'HS256' })
    .setSubject('42').setIssuer('ctg-dashboard').setAudience('ctg-dashboard-session')
    .setExpirationTime(Math.floor(Date.now() / 1000) - 60)
    .sign(new TextEncoder().encode(config.sessionSecret));
  const authContext = {
    module: { exports: {} }, process: { env: {} },
    require(name) {
      if (name.includes('config/auth')) return { getAuthConfig: () => config };
      if (name.includes('authService')) return service;
      return {};
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'backend/controllers/authController.js'), 'utf8'), authContext);
  let handler;
  const serverPath = path.join(root, 'server.js');
  const requireFromServer = createRequire(serverPath);
  vm.runInNewContext(fs.readFileSync(serverPath, 'utf8'), {
    __dirname: root, URL, Buffer, process: { env: {}, on() {} }, console: { log() {}, error() {} },
    require(name) {
      if (name === 'node:http') return { createServer: fn => { handler = fn; return { listen() {} }; } };
      if (name === 'node:path') return path;
      if (name === 'node:fs') return {
        stat: (_, callback) => callback(null, { isFile: () => true, size: 4, mtimeMs: 1 }),
        createReadStream: () => ({ on() { return this; }, pipe: res => res.end('page') })
      };
      if (name === 'dotenv') return { config() {} };
      if (name.includes('authController')) return authContext.module.exports;
      if (name.includes('config/auth')) return { getAuthConfig: () => config };
      if (name.includes('dashboardController')) return { handleApiRequest: async () => false };
      return requireFromServer(name);
    }
  });
  async function get(url) {
    const response = {
      headers: {}, setHeader(name, value) { this.headers[name] = value; }, writeHead(status, headers) { this.status = status; this.headers = headers; },
      end(body) { this.body = body; }
    };
    await handler({ url, method: 'GET', headers: { host: 'localhost:3300', cookie: `${config.sessionCookieName}=${expired}` } }, response);
    return response;
  }
  const session = await get('/api/auth/session');
  assert.equal(session.status, 200);
  assert.deepEqual(JSON.parse(session.body), { authenticated: false, user: null });
  const api = await get('/api/executive');
  assert.equal(api.status, 401);
  assert.equal(api.headers.Location, undefined);
  assert.match(api.headers['Content-Type'], /application\/json/);
  assert.match(JSON.parse(api.body).error, /expirada/);
  const page = await get('/index.html?complex=teste');
  assert.equal(page.status, 302);
  assert.equal(page.headers.Location, '/login.html?returnTo=%2Findex.html%3Fcomplex%3Dteste');
  assert.equal((await get('/login.html')).status, 200);
  assert.equal(service.calls.reads, 0);
});
