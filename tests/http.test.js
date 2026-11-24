const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function httpClient(fetch) {
  const delays = [];
  const warnings = [];
  const context = {
    fetch, TypeError, Error,
    console: { warn: (...args) => warnings.push(args) },
    setTimeout: (callback, ms) => { delays.push(ms); callback(); }
  };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/http.js'), 'utf8').replace(/export /g, '');
  vm.runInNewContext(source, context);
  return { request: context.fetchWithRetry, delays, warnings };
}

test('consulta inicial recupera uma conexão interrompida e preserva as opções', async () => {
  const options = { credentials: 'same-origin', headers: { Accept: 'application/json' } };
  const response = { ok: true };
  let attempts = 0;
  const client = httpClient(async (url, actualOptions) => {
    assert.equal(url, '/api/auth/session');
    assert.equal(actualOptions, options);
    if (++attempts < 3) throw new TypeError('Failed to fetch');
    return response;
  });
  assert.equal(await client.request('/api/auth/session', options), response);
  assert.equal(attempts, 3);
  assert.deepEqual(client.delays, [400, 1000]);
});

test('falha persistente termina com contexto do endpoint e preserva o erro original', async () => {
  const cause = new TypeError('Failed to fetch');
  let attempts = 0;
  const client = httpClient(async () => { attempts++; throw cause; });
  await assert.rejects(client.request('/api/executive'), error => {
    assert.match(error.message, /\/api\/executive/);
    assert.equal(error.cause, cause);
    return true;
  });
  assert.equal(attempts, 3);
});

test('POST de login não é repetido automaticamente após uma falha de rede', async () => {
  let attempts = 0;
  const client = httpClient(async () => { attempts++; throw new TypeError('Failed to fetch'); });
  await assert.rejects(client.request('/api/auth/azure-login', { method: 'POST' }));
  assert.equal(attempts, 1);
  assert.deepEqual(client.delays, []);
});

test('respostas HTTP, cancelamento e erros de programação não provocam novas tentativas', async () => {
  for (const status of [401, 403, 500]) {
    let attempts = 0;
    const response = { ok: false, status };
    const client = httpClient(async () => { attempts++; return response; });
    assert.equal(await client.request('/api/auth/session'), response);
    assert.equal(attempts, 1);
  }
  for (const error of [Object.assign(new Error('Cancelado'), { name: 'AbortError' }), new SyntaxError('Inválido')]) {
    const client = httpClient(async () => { throw error; });
    await assert.rejects(client.request('/api/auth/session'), actual => actual === error);
    assert.deepEqual(client.delays, []);
  }
});

function loginPage({ failConfig = false, rejectLogin = false } = {}) {
  const label = { textContent: '' };
  const button = { querySelector: () => label };
  const status = { textContent: '', classList: { toggle() {} } };
  const calls = { redirects: [], msalReturns: 0, posts: 0, errors: [] };
  let failPost = true;
  const context = {
    URLSearchParams,
    console: { error: (...args) => calls.errors.push(args) },
    document: { querySelector: selector => selector === '#login-status' ? status : button },
    window: {
      location: { search: '', replace: url => calls.redirects.push(url) },
      msal: { PublicClientApplication: class {
        async initialize() {}
        async handleRedirectPromise() { calls.msalReturns++; return { idToken: 'test-id-token' }; }
      } }
    },
    fetchWithRetry: async (url, options) => {
      if (url === '/api/auth/config') {
        if (failConfig) { failConfig = false; throw new TypeError('Failed to fetch'); }
        return { ok: true, json: async () => ({}) };
      }
      if (url === '/api/auth/session') return { ok: true, json: async () => ({ authenticated: false }) };
      assert.equal(url, '/api/auth/azure-login');
      assert.equal(JSON.parse(options.body).idToken, 'test-id-token');
      calls.posts++;
      if (rejectLogin) return { ok: false, status: 401, json: async () => ({ error: 'Token expirado.' }) };
      if (failPost) { failPost = false; throw new TypeError('Failed to fetch'); }
      return { ok: true, json: async () => ({ authenticated: true }) };
    }
  };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/auth-login.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/initLogin\(\);\s*$/, '');
  vm.runInNewContext(source, context);
  return { init: context.initLogin, button, status, label, calls };
}

test('perda da conexão após retorno SSO permite tentar a sessão novamente sem consumir outro retorno MSAL', async () => {
  const page = loginPage();
  await page.init();
  assert.equal(page.button.disabled, false);
  assert.equal(page.label.textContent, 'Tentar novamente');
  assert.equal(page.calls.posts, 1);
  assert.match(page.calls.errors[0][0], /criação da sessão local/);
  assert.deepEqual(page.calls.redirects, []);
  await page.button.onclick();
  assert.equal(page.calls.posts, 2);
  assert.equal(page.calls.msalReturns, 1);
  assert.deepEqual(page.calls.redirects, ['/index.html']);
});

test('falha ao carregar configuração mantém uma ação de recuperação disponível', async () => {
  const page = loginPage({ failConfig: true });
  await page.init();
  assert.equal(page.button.disabled, false);
  assert.equal(page.label.textContent, 'Tentar novamente');
  assert.equal(typeof page.button.onclick, 'function');
  assert.equal(page.calls.msalReturns, 0);
  assert.match(page.calls.errors[0][0], /consulta da configuração e da sessão local/);
  await page.button.onclick();
  assert.equal(page.calls.msalReturns, 1);
});

test('token rejeitado pelo servidor é descartado antes de uma nova autenticação', async () => {
  const page = loginPage({ rejectLogin: true });
  await page.init();
  assert.equal(page.status.textContent, 'Token expirado.');
  await page.button.onclick();
  assert.equal(page.calls.msalReturns, 2);
});
