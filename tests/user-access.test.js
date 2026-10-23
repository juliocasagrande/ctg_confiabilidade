const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
function repo(failure) {
  const calls = { inputs: {} };
  class Transaction { async begin() {} async commit() { calls.commit = true; } async rollback() { calls.rollback = true; } }
  class Request {
    input(key, type, value) { calls.inputs[key] = value; return this; }
    async query(query) { calls.query = query; if (failure) throw failure; return { recordset: [{ id: '12' }] }; }
  }
  const context = { module: { exports: {} }, require: () => ({ sql: { Transaction, Request, NVarChar: n => n, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }, getPool: async () => ({}) }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/userAccessRepository.js'), 'utf8'), context);
  return { ...context.module.exports, calls };
}
const payload = { applicationId: 1, uheId: 2, active: true, blocked: false, roleIds: [3, '3'], validFrom: null, validUntil: null };
test('valida perfis, booleanos, datas reais e intervalo', () => {
  const repository = repo();
  assert.equal(JSON.stringify(repository.normalizeGrant(payload).roleIds), '[3]');
  for (const fields of [{ roleIds: '3' }, { active: 'false' }, { uheId: -1 }, { validFrom: '2026-02-30T00:00:00.000Z' }, { validFrom: '2026-01-02T00:00:00.000Z', validUntil: '2026-01-01T00:00:00.000Z' }]) assert.throws(() => repository.normalizeGrant({ ...payload, ...fields }));
});
test('grava apenas no usuario da rota e usa a autoria da sessao; preserva escopo e criacao', async () => {
  const repository = repo();
  await repository.saveUserGrant('9007199254740993', '12', { ...payload, employeeId: '999', actorId: '999', roleIds: [] }, '7');
  assert.equal(repository.calls.inputs.user, '9007199254740993');
  assert.equal(repository.calls.inputs.actor, '7');
  assert.equal(repository.calls.inputs.roles, '[]');
  assert.match(repository.calls.query, /WHERE USUARIO_APLICACAO_UHE_ID=@id AND FUNCIONARIO_COD=@user AND APLICACAO_ID=@app AND UP_COD=@uhe/);
  assert.match(repository.calls.query, /p.APLICACAO_ID=@app/);
  assert.match(repository.calls.query, /DELETE dbo.ENG_ACESSO_USUARIO_PERFIS/);
  assert.equal(repository.calls.commit, true);
});
test('perfil de outra aplicacao, conta ausente e concessao de outro usuario revertem a transacao', async () => {
  for (const [number, statusCode] of [[50001, 400], [50002, 404]]) {
    const repository = repo(Object.assign(new Error('Escopo inválido'), { number }));
    await assert.rejects(repository.saveUserGrant('1', '12', payload, '7'), error => error.statusCode === statusCode);
    assert.equal(repository.calls.rollback, true);
    assert.equal(repository.calls.commit, undefined);
  }
});
test('rotas exigem ADMIN inclusive para consulta e transmitem identidade da URL/sessao', async () => {
  let saved;
  const access = { getUserAccess: async id => ({ user: { id } }), saveUserGrant: async (...args) => { saved = args; return { id: '12' }; } };
  const context = { module: { exports: {} }, Buffer, require: name => name.includes('userAccessRepository') ? access : {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/controllers/dashboardController.js'), 'utf8'), context);
  async function request(method, route, admin) {
    const req = Readable.from([Buffer.from(JSON.stringify(payload))]); Object.assign(req, { method, auth: { id: '7', admin } });
    let result;
    await context.module.exports.handleApiRequest(req, {}, { pathname: route }, (_, status, body) => { result = { status, body }; }); return result;
  }
  for (const method of ['GET', 'POST', 'PUT']) assert.equal((await request(method, '/api/settings/user-access/1', false)).status, 403);
  assert.equal((await request('GET', '/api/settings/user-access/1', true)).body.user.id, '1');
  assert.equal((await request('PUT', '/api/settings/user-access/1/grants/12', true)).status, 200);
  assert.equal(saved[0], '1'); assert.equal(saved[1], '12'); assert.equal(saved[3], '7');
  assert.equal((await request('DELETE', '/api/settings/user-access/1/grants/12', true)).status, 405);
});
