const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('foto exige sessão e usa somente o funcionário autenticado, inclusive sem ADMIN', async () => {
  let user = null;
  const reads = [];
  const context = {
    module: { exports: {} },
    process: { env: {} },
    require(name) {
      if (name.includes('config/auth')) return { getAuthConfig: () => ({ sessionCookieName: 'session' }) };
      if (name.includes('authService')) return { verifySessionToken: async () => user };
      if (name.includes('employeeSettingsRepository')) return {
        getConfiguredEmployeePhoto: async id => { reads.push(id); return { dataUrl: 'data:image/png;base64,test' }; }
      };
      return {};
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/controllers/authController.js'), 'utf8'), context);
  const request = { method: 'GET', headers: { cookie: 'session=token' } };
  const url = new URL('http://localhost/api/auth/photo?id=999');
  let result;
  const send = (_, status, body) => { result = { status, body }; };
  await context.module.exports.handleAuthRequest(request, {}, url, send);
  assert.equal(result.status, 401);
  assert.deepEqual(reads, []);
  user = { id: '42', admin: false };
  await context.module.exports.handleAuthRequest(request, {}, url, send);
  assert.equal(result.status, 200);
  assert.deepEqual(reads, ['42']);
});

test('avatar usa a foto disponível e preserva o padrão quando ausente ou indisponível', async () => {
  const image = {};
  let response = { ok: true, json: async () => ({ dataUrl: 'data:image/png;base64,test' }) };
  let requests = 0;
  const source = fs.readFileSync(path.join(__dirname, '../public/js/auth-session.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/export /g, '');
  const context = {
    document: { querySelector: () => image },
    fetch: async () => { requests++; return response; }
  };
  vm.runInNewContext(source, context);
  await context.updateUserPhoto({ name: 'Maria' });
  assert.equal(requests, 0);
  assert.equal(image.src, '/assets/avatar-default.svg');
  await context.updateUserPhoto({ name: 'Maria', photoUrl: '/api/auth/photo' });
  assert.equal(image.src, 'data:image/png;base64,test');
  assert.equal(image.alt, 'Maria');
  image.onerror();
  assert.equal(image.src, '/assets/avatar-default.svg');
  response = { ok: false };
  await context.updateUserPhoto({ photoUrl: '/api/auth/photo' });
  assert.equal(image.src, '/assets/avatar-default.svg');
});
