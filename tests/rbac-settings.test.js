const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const { Readable } = require('node:stream');

function repository(failure = null) {
  const calls = { inputs: {} };
  class Transaction {
    async begin(level) { calls.isolation = level; }
    async commit() { calls.commit = true; }
    async rollback() { calls.rollback = true; }
  }
  class Request {
    input(key, type, value) { calls.inputs[key] = value; return this; }
    async query(query) { calls.query = query; if (failure) throw failure; return { recordset: [{ id: 17 }] }; }
  }
  const database = { sql: { Transaction, Request, ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' }, NVarChar: n => n, VarChar: n => n }, getPool: async () => ({}) };
  const context = { module: { exports: {} }, require: () => database };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/rbacSettingsRepository.js'), 'utf8'), context);
  return { ...context.module.exports, calls };
}
const payload = { code: ' teste.regra ', name: "Teste ' SQL", description: null, active: true };

test('normaliza os quatro cadastros, rejeitando escopos e campos invalidos', () => {
  const repo = repository();
  assert.equal(repo.normalizeRbacEntity('applications', payload).code, 'TESTE.REGRA');
  assert.equal(repo.normalizeRbacEntity('modules', { ...payload, applicationId: 1 }).applicationId, 1);
  assert.equal(repo.normalizeRbacEntity('permissions', { ...payload, applicationId: 1, moduleId: 2 }).moduleId, 2);
  assert.equal(JSON.stringify(repo.normalizeRbacEntity('roles', { ...payload, applicationId: 1, permissionIds: [2, '2', 3] }).permissionIds), '[2,3]');
  for (const bad of [{ active: 'false' }, { name: '' }, { code: 'A; DROP' }, { description: 'x'.repeat(501) }]) {
    assert.throws(() => repo.normalizeRbacEntity('applications', { ...payload, ...bad }));
  }
  assert.throws(() => repo.normalizeRbacEntity('permissions', { ...payload, applicationId: 1, moduleId: 2147483648 }));
  assert.throws(() => repo.normalizeRbacEntity('roles', { ...payload, applicationId: 1, permissionIds: '2' }));
  assert.throws(() => repo.normalizeRbacEntity('users', payload));
});

test('nova aplicacao parametriza texto e autoria autenticada e confirma a transacao', async () => {
  const repo = repository();
  const result = await repo.saveRbacEntity('applications', null, { ...payload, createdBy: '999' }, '9007199254740993');
  assert.equal(result.id, 17);
  assert.equal(repo.calls.inputs.actor, '9007199254740993');
  assert.equal(repo.calls.inputs.name, payload.name);
  assert.equal(repo.calls.inputs.id, null);
  assert.equal(repo.calls.isolation, 'serializable');
  assert.equal(repo.calls.commit, true);
  assert.ok(!repo.calls.query.includes(payload.name));
  assert.match(repo.calls.query, /INSERT dbo.ENG_ACESSO_APLICACOES/);
});

test('perfil sincroniza permissoes sem recriar associacoes mantidas', async () => {
  const repo = repository();
  await repo.saveRbacEntity('roles', 4, { ...payload, applicationId: 1, permissionIds: [] }, '7');
  assert.equal(repo.calls.inputs.permissionIds, '[]');
  assert.match(repo.calls.query, /DELETE dbo.ENG_ACESSO_PERFIL_PERMISSOES/);
  assert.match(repo.calls.query, /NOT EXISTS \(SELECT 1 FROM dbo.ENG_ACESSO_PERFIL_PERMISSOES/);
  assert.match(repo.calls.query, /p.APLICACAO_ID=@applicationId/);
  assert.match(repo.calls.query, /ALTERADO_EM=SYSUTCDATETIME\(\),ALTERADO_POR=@actor/);
});
test('perfil continua pertencendo a aplicacao e pode reunir permissoes de varios modulos', async () => {
  const repo = repository();
  await repo.saveRbacEntity('roles', 4, { ...payload, applicationId: 1, permissionIds: [20, 21] }, '7');
  assert.equal(repo.calls.inputs.permissionIds, '[20,21]');
  assert.equal(repo.calls.inputs.applicationId, 1);
  assert.equal(repo.calls.inputs.moduleId, undefined);
  assert.match(repo.calls.query, /p.APLICACAO_ID=@applicationId/);
  assert.equal(repo.calls.commit, true);
});
test('catalogo inclui contagem de atribuicoes por modulo com compatibilidade anterior a migracao', async () => {
  let query;
  const recordsets = [[], [], [], [], [], [{ roleId: 4, moduleId: 10, grantCount: 2 }]];
  const context = { module: { exports: {} }, require: () => ({ getPool: async () => ({ request: () => ({ query: async sql => { query = sql; return { recordsets }; } }) }) }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/rbacSettingsRepository.js'), 'utf8'), context);
  const result = await context.module.exports.listRbacStructure();
  assert.equal(result.roleAssignments[0].grantCount, 2);
  assert.match(query, /COL_LENGTH\('dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE','MODULO_ID'\)/);
  assert.match(query, /CAST\(NULL AS int\) AS moduleId/);
});

test('falhas de escopo ou registro ausente revertem a transacao', async () => {
  for (const [number, status] of [[50001, 400], [50002, 404], [2627, undefined]]) {
    const repo = repository(Object.assign(new Error('Falha SQL'), { number }));
    await assert.rejects(repo.saveRbacEntity('permissions', 3, { ...payload, applicationId: 1, moduleId: 2 }, '7'), error => error.statusCode === status);
    assert.equal(repo.calls.rollback, true);
    assert.equal(repo.calls.commit, undefined);
  }
});

function controller(repo) {
  const context = { module: { exports: {} }, Buffer, require: name => name.includes('rbacSettingsRepository') ? repo : {} };
  loadLocalModule(path.join(__dirname, '../backend/controllers/dashboardController.js'), context);
  return context.module.exports.handleApiRequest;
}
async function invoke(handle, method, pathname, admin, body = {}) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]);
  request.method = method; request.auth = { id: '7', admin };
  let result;
  await handle(request, {}, { pathname }, (_, status, payload) => { result = { status, payload }; });
  return result;
}
test('API bloqueia todas as consultas e escritas sem ADMIN', async () => {
  const handle = controller({});
  for (const [method, route] of [['GET', ''], ['POST', '/applications'], ['PUT', '/roles/2']]) {
    assert.equal((await invoke(handle, method, '/api/settings/rbac' + route, false)).status, 403);
  }
});
test('API cria, edita e traduz duplicidade; rejeita metodos e rotas invalidas', async () => {
  const calls = [];
  const handle = controller({ listRbacStructure: async () => ({ applications: [] }), saveRbacEntity: async (...args) => { calls.push(args); return { id: 1 }; } });
  assert.equal((await invoke(handle, 'GET', '/api/settings/rbac', true)).status, 200);
  assert.equal((await invoke(handle, 'POST', '/api/settings/rbac/applications', true, payload)).status, 201);
  assert.equal((await invoke(handle, 'PUT', '/api/settings/rbac/modules/2', true, payload)).status, 200);
  assert.equal(calls[0][3], '7');
  assert.equal(calls[1][1], '2');
  assert.equal((await invoke(handle, 'DELETE', '/api/settings/rbac/roles/2', true)).status, 405);
  assert.equal((await invoke(handle, 'POST', '/api/settings/rbac/users', true)).status, 404);
  const duplicate = controller({ saveRbacEntity: async () => { throw Object.assign(new Error('Duplicado'), { number: 2627 }); } });
  assert.equal((await invoke(duplicate, 'POST', '/api/settings/rbac/applications', true, payload)).status, 409);
});
