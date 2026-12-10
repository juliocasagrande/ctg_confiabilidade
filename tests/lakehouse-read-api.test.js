const test = require('node:test');
const assert = require('node:assert/strict');
const { createLakehouseReadApi, resolvePlantScope } = require('../backend/services/lakehouseReadApi');
const { loadAuthorization } = require('../backend/services/authorizationService');

const user = { id: '17', sessionId: '38a41874-2df1-4e52-b6c2-8af75ca07e44', sessionExpiresAt: 600_000 };
const grants = { admin: false, lakehouseOwner: true, permissions: ['VISUALIZAR', 'LAKEHOUSE_DADOS'].map(permission => ({
  application: 'ENGENHARIA', module: 'LAKEHOUSE', plantId: 3, permission
})) };
const adminOrigin = 'http://localhost';
const dataRoute = '/api/lakehouse/v1/tags?plant_id=JUP&limit=2';
const tokenRoute = '/api/lakehouse/access-token';

function setup(t, options = {}) {
  t.mock.method(console, 'error', () => {});
  const previousSecret = process.env.LAKEHOUSE_PROXY_SECRET;
  const previousTrust = process.env.ENG_TRUST_IIS_PROXY;
  process.env.ENG_TRUST_IIS_PROXY = 'false';
  process.env.LAKEHOUSE_PROXY_SECRET = 'secret-only-for-local-read-api-tests';
  t.after(() => {
    if (previousTrust === undefined) delete process.env.ENG_TRUST_IIS_PROXY;
    else process.env.ENG_TRUST_IIS_PROXY = previousTrust;
    if (previousSecret === undefined) delete process.env.LAKEHOUSE_PROXY_SECRET;
    else process.env.LAKEHOUSE_PROXY_SECRET = previousSecret;
  });
  let calls = 0;
  let currentClock = 0;
  const api = createLakehouseReadApi({
    authenticate: async () => user,
    revalidate: async () => user,
    authorization: async () => grants,
    listUhes: async () => [{ id: 3, prefix: ' Jup ' }, { id: 4, prefix: 'ILS' }],
    now: () => currentClock,
    fetchUpstream: async (url, init) => {
      calls += 1;
      assert.match(url.pathname, /^\/internal\/read-v1\//);
      assert.equal(init.redirect, 'error');
      const context = JSON.parse(Buffer.from(init.headers['x-ctg-auth-context'], 'base64url'));
      assert.deepEqual(context.read_plant_ids, ['JUP']);
      assert.deepEqual(context.permissions, ['API_LEITURA:CONSULTAR']);
      assert.equal(context.ctg_admin, false);
      assert.ok(!('authorization' in init.headers));
      return { ok: true, json: async () => ({ data: [] }) };
    },
    ...options
  });
  async function send(method, path, { token, headers = {} } = {}) {
    const req = {
      method, socket: { remoteAddress: '127.0.0.1' },
      headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers }
    };
    const result = { headers: {} };
    const res = { setHeader: (name, value) => { result.headers[name.toLowerCase()] = value; } };
    await api(req, res, new URL(path, adminOrigin), (_r, code, body) => Object.assign(result, { code, body }));
    return result;
  }
  const key = async (method = 'POST') => send(method, tokenRoute, { headers: { 'content-type': 'application/json' } });
  return { send, key, calls: () => calls, tick: ms => { currentClock += ms; } };
}

test('outro administrador não pode emitir chaves da API de leitura', async t => {
  const { key, calls } = setup(t, {
    authenticate: async () => ({ ...user, admin: true }),
    authorization: loadAuthorization
  });
  assert.equal((await key()).code, 403);
  assert.equal(calls(), 0);
});

test('a API aceita somente GET com chave e parâmetros limitados', async t => {
  const { send, key, calls } = setup(t);
  const issued = await key();
  const token = issued.body.token;
  assert.equal(issued.code, 201);
  assert.equal(issued.headers['cache-control'], 'no-store');
  assert.equal((await send('GET', tokenRoute)).body.token, undefined);
  assert.equal((await send('GET', dataRoute)).code, 401);
  assert.equal((await send('GET', dataRoute, { headers: { cookie: 'dashboard_session=example' } })).code, 401);
  assert.equal((await send('DELETE', dataRoute, { token })).code, 405);
  assert.equal((await send('GET', '/api/lakehouse/v1/tags?limit=101', { token })).code, 400);
  assert.equal((await send('GET', '/api/lakehouse/v1/tags?limit=1&limit=2', { token })).code, 400);
  assert.equal((await send('GET', '/api/lakehouse/v1/tags?start=1', { token })).code, 400);
  assert.equal((await send('GET', dataRoute, { token })).code, 200);
  assert.equal(calls(), 1);
});

test('girar, revogar e expirar a chave impedem novas consultas', async t => {
  const { send, key, calls, tick } = setup(t);
  const previous = (await key()).body.token;
  const token = (await key()).body.token;
  assert.equal((await send('GET', dataRoute, { token: previous })).code, 401);
  assert.equal((await key('DELETE')).code, 200);
  assert.equal((await send('GET', dataRoute, { token })).code, 401);
  const expiring = (await key()).body.token;
  tick(user.sessionExpiresAt);
  assert.equal((await send('GET', dataRoute, { token: expiring })).code, 401);
  assert.equal(calls(), 0);
});

test('a sessão e as permissões vigentes são revalidadas', async t => {
  let signedIn = true;
  let hasGrant = true;
  const { send, key, calls } = setup(t, {
    revalidate: async () => signedIn ? user : null,
    authorization: async () => hasGrant ? grants : { admin: false, permissions: [] }
  });
  const token = (await key()).body.token;
  hasGrant = false;
  assert.equal((await send('GET', dataRoute, { token })).code, 403);
  signedIn = false;
  assert.equal((await send('GET', dataRoute, { token })).code, 401);
  assert.equal(calls(), 0);
});

test('o limite por usuário devolve 429 e informa o tempo para repetir', async t => {
  const { send, key, calls, tick } = setup(t);
  const token = (await key()).body.token;
  for (let i = 0; i < 30; i += 1) assert.equal((await send('GET', dataRoute, { token })).code, 200);
  const limited = await send('GET', dataRoute, { token });
  assert.equal(limited.code, 429);
  assert.equal(limited.headers['retry-after'], '60');
  assert.equal(limited.headers['ratelimit-remaining'], '0');
  assert.equal(calls(), 30);
  tick(60_000);
  assert.equal((await send('GET', dataRoute, { token })).code, 200);
});

test('a terceira consulta simultânea é recusada antes de abrir outra operação', async t => {
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  const { send, key } = setup(t, { fetchUpstream: async () => pending });
  const token = (await key()).body.token;
  const first = send('GET', dataRoute, { token });
  const second = send('GET', dataRoute, { token });
  const third = await send('GET', dataRoute, { token });
  assert.equal(third.code, 503);
  assert.equal(third.headers['retry-after'], '2');
  complete({ ok: true, json: async () => ({ data: [] }) });
  assert.deepEqual((await Promise.all([first, second])).map(result => result.code), [200, 200]);
});

test('prefixos ambíguos ou sem vínculo ficam fora do escopo', () => {
  const uhes = [{ id: '3', prefix: 'JUP' }, { id: 5, prefix: 'jup' }, { id: 4, prefix: 'ILS' }, { id: 2, prefix: '' }];
  assert.deepEqual(resolvePlantScope(uhes, [2, 3, 4]), ['ILS']);
  assert.deepEqual(resolvePlantScope(uhes, [2, 3]), []);
  assert.deepEqual(resolvePlantScope(uhes, null), ['ILS']);
});

test('o limite por IP é aplicado antes da autenticação', async t => {
  const { send, calls } = setup(t);
  for (let i = 0; i < 90; i += 1) assert.equal((await send('GET', dataRoute)).code, 401);
  const result = await send('GET', dataRoute, { headers: { 'x-eng-client-ip': '234.12.34.56' } });
  assert.equal(result.code, 429);
  assert.equal(result.headers['retry-after'], '60');
  assert.equal(calls(), 0);
});

test('a cota global agrega consultas de contas e IPs diferentes', async t => {
  let account = 0;
  let opened = 0;
  const api = createLakehouseReadApi({
    now: () => 0,
    authenticate: async () => ({ ...user, id: String(account) }),
    revalidate: async id => ({ ...user, id }),
    authorization: async () => grants,
    listUhes: async () => [{ id: 3, prefix: 'JUP' }],
    fetchUpstream: async () => { opened += 1; return { ok: true, json: async () => ({ data: [] }) }; }
  });
  const prior = process.env.LAKEHOUSE_PROXY_SECRET;
  const trust = process.env.ENG_TRUST_IIS_PROXY;
  process.env.LAKEHOUSE_PROXY_SECRET = 'test-only-proxy-secret-for-global-quota';
  process.env.ENG_TRUST_IIS_PROXY = 'true';
  t.after(() => {
    if (prior === undefined) delete process.env.LAKEHOUSE_PROXY_SECRET;
    else process.env.LAKEHOUSE_PROXY_SECRET = prior;
    if (trust === undefined) delete process.env.ENG_TRUST_IIS_PROXY;
    else process.env.ENG_TRUST_IIS_PROXY = trust;
  });
  const invoke = async (method, path, token) => {
    const request = { method, socket: { remoteAddress: '127.0.0.1' }, headers: {
      'x-eng-client-ip': '192.0.2.' + account,
      ...(token ? { authorization: 'Bearer ' + token } : { 'content-type': 'application/json' })
    } };
    const output = {};
    await api(request, { setHeader() {} }, new URL(path, adminOrigin), (_r, code, body) => Object.assign(output, { code, body }));
    return output;
  };
  for (account = 1; account <= 5; account += 1) {
    const token = (await invoke('POST', tokenRoute)).body.token;
    const count = account === 5 ? 1 : 30;
    for (let i = 0; i < count; i += 1) {
      assert.equal((await invoke('GET', dataRoute, token)).code, account === 5 ? 429 : 200);
    }
  }
  assert.equal(opened, 120);
});
