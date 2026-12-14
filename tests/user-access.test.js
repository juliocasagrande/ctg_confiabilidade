const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const validation = require('../backend/repositories/accessValidation');
function repo(failure, row = { id: '12' }) {
  const calls = { inputs: {} };
  class Transaction { async begin() {} async commit() { calls.commit = true; } async rollback() { calls.rollback = true; } }
  class Request {
    input(key, type, value) { calls.inputs[key] = value; return this; }
    async query(query) { calls.query = query; if (failure) throw failure; return { recordset: [row] }; }
  }
  const context = { module: { exports: {} }, require: name => name === './accessValidation' ? validation : ({ sql: { Transaction, Request, NVarChar: n => n, ISOLATION_LEVEL: { SERIALIZABLE: 4 } }, getPool: async () => ({}) }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/userAccessRepository.js'), 'utf8'), context);
  return { ...context.module.exports, calls };
}
const payload = { applicationId: 1, uheId: 2, active: true, blocked: false, roleIds: [3, '3'], validFrom: null, validUntil: null };
const accountPayload = { login: 'funcionario', admin: false, ssoEnabled: true, blocked: false };
test('conta exige login na criacao e booleanos sem coercoes', async () => {
  const repository = repo();
  for (const fields of [{login:''}, {login:'x'.repeat(51)}, {admin:'false'}, {ssoEnabled:1}, {blocked:null}]) {
    await assert.rejects(repository.saveUserAccount('1', {...accountPayload,...fields}, '7', true), error => error.statusCode === 400);
  }
  assert.equal(repository.calls.query, undefined);
});
test('cria conta auditada sem concessao, senha ou identidade Azure informada pelo cliente', async () => {
  const repository = repo();
  await repository.saveUserAccount('9007199254740993', {...accountPayload, login:' funcionario ', actorId:'999', employeeId:'999', senha:'segredo'}, '7', true);
  assert.equal(repository.calls.inputs.user, '9007199254740993');
  assert.equal(repository.calls.inputs.actor, '7');
  assert.equal(repository.calls.inputs.login, 'funcionario');
  assert.equal(repository.calls.inputs.admin, false);
  assert.match(repository.calls.query, /INSERT dbo.ENG_USUARIOS/);
  assert.match(repository.calls.query, /CRIADO_EM,CRIADO_POR/);
  assert.match(repository.calls.query, /WITH \(UPDLOCK,HOLDLOCK\)/);
  assert.doesNotMatch(repository.calls.query, /ENG_ACESSO_|SENHA|AZURE_OID\s*=/);
  assert.equal(repository.calls.commit, true);
});
test('salva conta sem login ou escopo e sinaliza revogacao da propria sessao', async () => {
  const repository = repo();
  const result = await repository.saveUserAccount('7', {admin:true,ssoEnabled:true,blocked:true}, '7');
  assert.equal(result.reauthenticate, true);
  assert.equal(repository.calls.inputs.create, false);
  assert.match(repository.calls.query, /ALTERADO_EM=SYSUTCDATETIME\(\),ALTERADO_POR=@actor/);
});
test('conta duplicada, funcionario ausente e email invalido revertem a transacao', async () => {
  for (const [number, status] of [[50003,409],[2627,409],[50002,404],[50001,400]]) {
    const repository = repo(Object.assign(new Error('Cadastro inválido'), {number}));
    await assert.rejects(repository.saveUserAccount('1',accountPayload,'7',true), error => error.statusCode === status);
    assert.equal(repository.calls.rollback,true);
    assert.equal(repository.calls.commit,undefined);
  }
});
test('valida perfis, booleanos, datas reais e intervalo', () => {
  const repository = repo();
  assert.equal(JSON.stringify(repository.normalizeGrant(payload).roleIds), '[3]');
  assert.equal(repository.normalizeGrant({ ...payload, moduleId: '10' }).moduleId, 10);
  assert.throws(() => repository.normalizeGrant({ ...payload, moduleId: 'invalido' }));
  assert.throws(() => repository.normalizeGrant({ ...payload, uheId: '' }), /Identificador inválido \(UHE\)/);
  for (const fields of [{ roleIds: '3' }, { active: 'false' }, { uheId: -1 }, { validFrom: '2026-02-30T00:00:00.000Z' }, { validFrom: '2026-01-02T00:00:00.000Z', validUntil: '2026-01-01T00:00:00.000Z' }]) assert.throws(() => repository.normalizeGrant({ ...payload, ...fields }));
});
test('valida ADMIN/SSO sem coercoes e preserva compatibilidade quando os campos nao sao enviados', () => {
  const repository = repo();
  assert.equal(repository.normalizeGrant(payload).account, undefined);
  const grant = repository.normalizeGrant({ ...payload, account: { admin: false, ssoEnabled: true, blocked: true } });
  assert.equal(grant.account.admin, false); assert.equal(grant.account.ssoEnabled, true);
  assert.equal(grant.account.blocked, undefined);
  for (const account of [null, {}, { admin: 'false', ssoEnabled: true }, { admin: true, ssoEnabled: 1 }]) assert.throws(() => repository.normalizeGrant({ ...payload, account }));
});
test('salva as flags da conta na mesma transacao e usa autoria e usuario corretos', async () => {
  const repository = repo();
  const result = await repository.saveUserGrant('1', '12', { ...payload, moduleId: 10, account: { admin: true, ssoEnabled: false } }, '7');
  assert.equal(repository.calls.inputs.accountProvided, true);
  assert.equal(repository.calls.inputs.admin, true); assert.equal(repository.calls.inputs.ssoEnabled, false);
  assert.match(repository.calls.query, /UPDATE dbo.ENG_USUARIOS SET ADMIN=@admin,SSO_HABILITADO=@ssoEnabled,ALTERADO_EM=SYSUTCDATETIME\(\),ALTERADO_POR=@actor/);
  assert.match(repository.calls.query, /WHERE FUNCIONARIO_COD=@user AND \(ISNULL\(ADMIN,0\)<>@admin/);
  assert.equal(result.account.admin, true); assert.equal(result.reauthenticate, false);
  assert.equal(repository.calls.commit, true);
  const broken = repo(Object.assign(new Error('Concessão inválida'), { number: 50002 }));
  await assert.rejects(broken.saveUserGrant('1', '12', { ...payload, account: { admin: true, ssoEnabled: false } }, '7'));
  assert.equal(broken.calls.rollback, true); assert.equal(broken.calls.commit, undefined);
});
test('edicao da propria conta sinaliza necessidade de atualizar a sessao', async () => {
  const repository = repo();
  assert.equal((await repository.saveUserGrant('7', '12', { ...payload, account: { admin: false, ssoEnabled: true } }, '7')).reauthenticate, true);
  assert.equal((await repository.saveUserGrant('7', '12', { ...payload, account: { admin: true, ssoEnabled: false } }, '7')).reauthenticate, true);
  assert.equal((await repository.saveUserGrant('7', '12', { ...payload, account: { admin: true, ssoEnabled: true } }, '7')).reauthenticate, false);
});
test('todas as UHEs exige modulo, somente criacao e selecao sem ambiguidade', async () => {
  const repository = repo();
  const all = { ...payload, moduleId: 10, uheId: null, allUhes: true };
  assert.equal(repository.normalizeGrant(all).uheId, null);
  for (const invalid of [{ allUhes: 'true' }, { uheId: 2 }, { moduleId: null }]) assert.throws(() => repository.normalizeGrant({ ...all, ...invalid }));
  await assert.rejects(repository.saveUserGrant('1', '12', all, '7'), error => error.statusCode === 400);
  assert.equal(repository.calls.query, undefined);
});
test('lote seleciona so ativas sem concessao modular ou global, preservando existentes', async () => {
  const repository = repo(null, { id: null, createdCount: 2, skippedCount: 3, activeCount: 5 });
  const result = await repository.saveUserGrant('1', null, { ...payload, moduleId: 10, uheId: null, allUhes: true }, '7');
  assert.equal(result.createdCount, 2); assert.equal(result.skippedCount, 3);
  assert.equal(repository.calls.inputs.allUhes, true);
  assert.equal(repository.calls.inputs.uhe, null);
  const bulk = repository.calls.query.split('IF @allUhes=1 BEGIN')[1].split('END ELSE BEGIN')[0];
  assert.match(bulk, /u.ATIVO=1 AND NOT EXISTS/);
  assert.match(bulk, /WITH \(UPDLOCK,HOLDLOCK\)/);
  assert.match(bulk, /g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.UP_COD=u.UP_COD/);
  assert.match(bulk, /g.MODULO_ID=@module OR g.MODULO_ID IS NULL/);
  assert.match(bulk, /INTO @created\(id,uheId\)/);
  assert.match(bulk, /FROM @created c CROSS JOIN OPENJSON\(@roles\)/);
  assert.doesNotMatch(bulk, /\bUPDATE\b|\bDELETE\b/);
  assert.equal(repository.calls.commit, true);
});
test('lote sem novas concessoes retorna zero e falha no lote provoca rollback', async () => {
  const all = { ...payload, moduleId: 10, uheId: null, allUhes: true };
  const repository = repo(null, { id: null, createdCount: 0, skippedCount: 5, activeCount: 5 });
  assert.equal((await repository.saveUserGrant('1', null, all, '7')).createdCount, 0);
  const broken = repo(new Error('Falha ao vincular perfil'));
  await assert.rejects(broken.saveUserGrant('1', null, all, '7'));
  assert.equal(broken.calls.rollback, true); assert.equal(broken.calls.commit, undefined);
});
test('replica perfis para todas as UHEs ativas da pagina com concessoes novas, diretas ou herdadas', async () => {
  const repository = repo(null, { id: null, activeCount: 4, createdCount: 2 });
  const page = { ...payload, moduleId: '10', uheId: null, allUhes: true, applyToExisting: true };
  assert.equal((await repository.saveUserGrant('1', null, page, '7')).activeCount, 4);
  assert.equal(repository.calls.inputs.applyToExisting, true);
  const sql = repository.calls.query.split('IF @applyToExisting=1 BEGIN')[1].split('END ELSE IF @allUhes=1 BEGIN')[0];
  assert.match(sql, /COALESCE\(inherited.ATIVO,1\),COALESCE\(inherited.BLOQUEADO,0\)/);
  assert.match(sql, /inherited.VALIDO_DE,inherited.VALIDO_ATE/);
  assert.match(sql, /perm.MODULO_ID=@module/);
  assert.match(sql, /JOIN dbo.ENG_UHES u ON u.UP_COD=g.UP_COD AND u.ATIVO=1/);
  assert.match(sql, /g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.MODULO_ID=@module/);
  assert.match(sql, /p.USUARIO_APLICACAO_UHE_ID=g.USUARIO_APLICACAO_UHE_ID AND p.PERFIL_ID=CONVERT\(int,j.value\)/);
  assert.doesNotMatch(sql, /DELETE|SET ATIVO|SET BLOQUEADO/);
  await assert.rejects(repository.saveUserGrant('1', null, { ...page, roleIds: [] }, '7'), /Selecione perfis/);
  await assert.rejects(repository.saveUserGrant('1', null, { ...page, allUhes: false, uheId: '1' }, '7'), /Selecione perfis/);
  await assert.rejects(repository.saveUserGrant('1', '12', page, '7'), /novos acessos/);
});
test('catalogo de UHEs e validacao de novas concessoes individuais exigem UHE ativa', async () => {
  let query;
  const context = { module: { exports: {} }, require: name => name === './accessValidation' ? validation : ({ sql: {}, getPool: async () => ({ request: () => ({ input() { return this; }, async query(sql) { query=sql; return { recordsets: [[{id:'1'}],[],[],[],[],[],[],[]] }; } }) }) }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/userAccessRepository.js'), 'utf8'), context);
  await context.module.exports.getUserAccess('1');
  assert.match(query, /FROM dbo.ENG_UHES WHERE ATIVO=1 ORDER BY NOME/);
  assert.match(query, /u.SSO_HABILITADO AS ssoEnabled/);
  const repository = repo();
  await repository.saveUserGrant('1', null, { ...payload, moduleId: 10 }, '7');
  assert.match(repository.calls.query, /@allUhes=0 AND @id IS NULL AND NOT EXISTS \(SELECT 1 FROM dbo.ENG_UHES WHERE UP_COD=@uhe AND ATIVO=1\)/);
});
test('salva modulo de forma independente e exige perfis com permissoes nesse modulo', async () => {
  const repository = repo();
  await repository.saveUserGrant('1', '12', { ...payload, moduleId: 10 }, '7');
  assert.equal(repository.calls.inputs.module, 10);
  assert.match(repository.calls.query, /MODULO_ID=@module OR \(MODULO_ID IS NULL AND @module IS NULL\)/);
  assert.match(repository.calls.query, /p.MODULO_ID=@module/);
  assert.match(repository.calls.query, /MODULO_ID=@module AND APLICACAO_ID=@app/);
});
test('mantem vinculo antigo sem permissoes para manutencao somente no mesmo usuario e escopo', async () => {
  const repository = repo();
  await repository.saveUserGrant('1', '12', { ...payload, moduleId: 10, blocked: true }, '7');
  assert.equal(repository.calls.inputs.blocked, true);
  assert.match(repository.calls.query, /old.USUARIO_APLICACAO_UHE_ID=@id AND old.PERFIL_ID=CONVERT\(int,j.value\)/);
  assert.match(repository.calls.query, /g.FUNCIONARIO_COD=@user AND g.APLICACAO_ID=@app AND g.MODULO_ID=@module AND g.UP_COD=@uhe/);
  assert.match(repository.calls.query, /Novos perfis devem possuir/);
  assert.equal(repository.calls.commit, true);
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
  const access = { getUserAccess: async id => ({ user: { id } }), saveUserGrant: async (...args) => { saved = args; return { id: '12' }; }, saveUserAccount: async (...args) => { saved = args; return {id:args[0]}; } };
  const context = { module: { exports: {} }, Buffer, require: name => name.includes('userAccessRepository') ? access : {} };
  loadLocalModule(path.join(__dirname, '../backend/controllers/dashboardController.js'), context);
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
  for (const method of ['GET','POST','PUT','DELETE']) assert.equal((await request(method,'/api/settings/user-access/1/account',false)).status,403);
  assert.equal((await request('POST','/api/settings/user-access/1/account',true)).status,201);
  assert.equal(saved[0],'1'); assert.equal(saved[2],'7'); assert.equal(saved[3],true);
  assert.equal((await request('PUT','/api/settings/user-access/1/account',true)).status,200);
  assert.equal(saved[3],false);
  assert.equal((await request('GET','/api/settings/user-access/1/account',true)).status,405);
});
