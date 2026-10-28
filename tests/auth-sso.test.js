const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function service({ payload = {}, linked = null, candidate = null, invalidToken = false } = {}) {
  const calls = { lookups: [], writes: [] };
  const context = {
    module: { exports: {} }, URL,
    jose: {
      createRemoteJWKSet: () => ({}),
      jwtVerify: async (_, __, options) => {
        calls.verifyOptions = options;
        if (invalidToken) throw new Error('Invalid signature');
        return { payload: { tid: 'tenant', oid: 'object', ...payload } };
      },
    },
    require(name) {
      if (name === 'node:crypto') return {};
      if (name.includes('config/auth')) return { getAuthConfig: () => ({
        tenantId: 'tenant', clientId: 'client', issuer: 'issuer', jwksUri: 'https://example.com/keys',
      }) };
      return {
        findUserByAzureIdentity: async (...args) => { calls.identity = args; return linked; },
        findUniqueUserByIdentifiers: async ids => { calls.lookups.push(Array.from(ids)); return candidate; },
        recordSuccessfulSsoLogin: async (...args) => { calls.writes.push(args); },
      };
    },
  };
  const source = fs.readFileSync(path.join(__dirname, '../backend/services/authService.js'), 'utf8')
    .replace("import('jose')", 'Promise.resolve(jose)');
  vm.runInNewContext(source, context);
  return { ...context.module.exports, calls };
}
const activeUser = { employeeId: '1802', name: 'Teste', email: 'jose.queiroz@ctgbr.com.br',
  ssoEnabled: true, blocked: false, employeeActive: true };

test('primeiro login considera email mesmo quando preferred_username e diferente e grava o vinculo', async () => {
  const auth = service({ payload: { preferred_username: 'outro.upn@example.com', email: activeUser.email }, candidate: activeUser });
  const user = await auth.authenticateAzureUser('signed-token');
  assert.equal(user.id, '1802');
  assert.deepEqual(auth.calls.lookups, [['outro.upn@example.com', activeUser.email]]);
  assert.deepEqual(auth.calls.writes, [['1802', 'tenant', 'object', 'outro.upn@example.com']]);
  assert.equal(auth.calls.verifyOptions.audience, 'client');
  assert.equal(auth.calls.verifyOptions.issuer, 'issuer');
});

test('normaliza, deduplica e ignora claims vazias ou que nao sejam texto', () => {
  const auth = service();
  assert.deepEqual(Array.from(auth.extractAzureIdentifiers({preferred_username: '  ', email: ' A@B.COM ', unique_name: 'a@b.com', upn: 'rede@example.com'})), ['a@b.com','rede@example.com']);
  assert.deepEqual(Array.from(auth.extractAzureIdentifiers({preferred_username: {}, email: ['a@b.com']})), []);
  assert.equal(auth.extractAzureEmail({preferred_username:' ',email:' A@B.COM '}),'a@b.com');
});

test('vinculo existente por OID e tenant tem prioridade sem tentar reassociar pelo email', async () => {
  const auth = service({payload:{email:'outro@example.com'},linked:activeUser});
  assert.equal((await auth.authenticateAzureUser('signed-token')).id,'1802');
  assert.deepEqual(auth.calls.identity,['tenant','object']);
  assert.equal(auth.calls.lookups.length,0);
});

test('identidade ausente ou ambigua e estados locais impedem login sem gravar vinculo', async () => {
  for (const candidate of [null, {...activeUser,blocked:true}, {...activeUser,ssoEnabled:false}, {...activeUser,employeeActive:false}]) {
    const auth = service({payload:{email:activeUser.email},candidate});
    await assert.rejects(auth.authenticateAzureUser('signed-token'),error=>error.statusCode===403);
    assert.equal(auth.calls.writes.length,0);
  }
});

test('token invalido, outro tenant ou OID ausente nao consultam nem alteram contas', async () => {
  for (const options of [{invalidToken:true},{payload:{tid:'other'}},{payload:{oid:null}}]) {
    const auth = service({...options,candidate:activeUser});
    await assert.rejects(auth.authenticateAzureUser('signed-token'),error=>error.statusCode===401);
    assert.equal(auth.calls.identity,undefined);
    assert.equal(auth.calls.writes.length,0);
  }
});

function repository(rows) {
  const calls = {};
  const request = { input(key, type, value) { calls[key] = value; return this; },
    async query(query) { calls.query = query; return {recordset:rows}; } };
  const context = { module:{exports:{}}, require: () => ({
    sql:{NVarChar:n=>n,MAX:-1},getPool:async()=>({request:()=>request}),
  }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../backend/repositories/authRepository.js'),'utf8'),context);
  return {...context.module.exports,calls};
}

test('busca parametriza todos os identificadores e compara UPN, LOGIN_REDE e email sem duplicar a mesma conta', async () => {
  const repo = repository([activeUser]);
  assert.equal((await repo.findUniqueUserByIdentifiers([' Outro@Example.com ',activeUser.email])).employeeId,'1802');
  assert.deepEqual(JSON.parse(repo.calls.identifiers),['outro@example.com',activeUser.email]);
  assert.match(repo.calls.query,/EXISTS\s*\(\s*SELECT 1 FROM OPENJSON\(@identifiers\)/);
  for (const field of ['u.AZURE_UPN','u.LOGIN_REDE','f.EMAIL']) assert.ok(repo.calls.query.includes(field));
  assert.match(repo.calls.query,/u.AZURE_OID IS NULL\s+AND u.AZURE_TENANT_ID IS NULL/);
  assert.doesNotMatch(repo.calls.query,/jose\.queiroz|outro@example/);
});

test('mais de uma conta em qualquer identificador impede escolher arbitrariamente um funcionario', async () => {
  const repo = repository([activeUser,{...activeUser,employeeId:'1803'}]);
  assert.equal(await repo.findUniqueUserByIdentifiers([activeUser.email,'outro@example.com']),null);
  assert.equal(await repository([]).findUniqueUserByIdentifiers(['unknown@example.com']),null);
  const empty = repository([]);
  assert.equal(await empty.findUniqueUserByIdentifiers([' ']),null);
  assert.equal(empty.calls.query,undefined);
});
