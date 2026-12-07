const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const validation = require('../backend/repositories/accessValidation');

function load(file, resolve) {
  const context = { module: { exports: {} }, Buffer, require: resolve };
  const source = fs.readFileSync(path.join(__dirname, '..', 'backend', file), 'utf8');
  vm.runInNewContext(source, context);
  return context.module.exports;
}

function groupRepository({ migration = true, failure } = {}) {
  const calls = { fields: {} };
  class Transaction {
    async begin() { calls.began = true; }
    async commit() { calls.committed = true; }
    async rollback() { calls.rolledBack = true; }
  }
  class Request {
    input(key, type, value) { calls.fields[key] = value; return this; }
    async query(query) {
      calls.saveQuery = query;
      if (failure) throw failure;
      return { recordset: [{ id: 4 }] };
    }
  }
  const pool = {
    request: () => ({
      async query(query) {
        if (query.includes('AS version')) calls.listQuery = query;
        return query.includes('AS groupView')
          ? { recordset: [{ groupView: migration ? 1 : null }] }
          : { recordsets: [[{ id: 4 }], [{ groupId: 4, userId: '9007199254740993' }], [], [], []] };
      },
    }),
  };
  const repository = load('repositories/accessGroupRepository.js', name => name === './accessValidation'
    ? validation
    : { getPool: async () => pool, sql: { Transaction, Request, NVarChar: n => n, VarChar: n => n, ISOLATION_LEVEL: { SERIALIZABLE: 4 } } });
  return { repository, calls };
}

const payload = {
  name: ' Simulação ',
  active: true,
  memberIds: ['9007199254740993', '9007199254740993'],
  grants: [{ moduleId: '10', uheId: null, roleId: '6' }, { moduleId: 10, uheId: '1', roleId: 7 }],
};

test('grupo grava membros bigint e perfis de pagina por UHE ou em todas as UHEs', async () => {
  const { repository, calls } = groupRepository();
  const catalog = await repository.listAccessGroups();
  assert.equal(catalog.members[0].userId, '9007199254740993');
  assert.match(calls.listQuery, /CONVERT\(varchar\(18\),CONVERT\(binary\(8\),VERSAO\),1\) AS version/);
  assert.equal((await repository.saveAccessGroup(null, payload, '7')).id, 4);
  assert.equal(calls.fields.name, 'Simulação');
  assert.equal(calls.fields.actor, '7');
  assert.deepEqual(JSON.parse(calls.fields.members), ['9007199254740993']);
  assert.deepEqual(JSON.parse(calls.fields.grants), [{ moduleId: 10, uheId: null, roleId: 6 }, { moduleId: 10, uheId: 1, roleId: 7 }]);
  assert.match(calls.saveQuery, /r.PERFIL_ID=rg.roleId AND r.APLICACAO_ID=m.APLICACAO_ID/);
  assert.match(calls.saveQuery, /p.MODULO_ID=m.MODULO_ID/);
  assert.match(calls.saveQuery, /DELETE gu FROM dbo.ENG_ACESSO_GRUPO_USUARIOS gu WHERE gu.GRUPO_ID=@id/);
  assert.match(calls.saveQuery, /DELETE gp FROM dbo.ENG_ACESSO_GRUPO_PERFIS gp WHERE gp.GRUPO_ID=@id/);
  assert.equal(calls.committed, true);
});

test('grupo rejeita escopos incompletos, usuarios imprecisos e edicao sem versao', async () => {
  const { repository, calls } = groupRepository();
  await assert.rejects(repository.saveAccessGroup('4', payload, '7'), /versão atual/);
  await assert.rejects(repository.saveAccessGroup(null, { ...payload, grants: [{ moduleId: 10, roleId: 6 }] }, '7'), /Informe a UHE/);
  await assert.rejects(repository.saveAccessGroup(null, { ...payload, memberIds: [9007199254740992] }, '7'), /usuário do grupo/);
  assert.equal(calls.began, undefined);
});

test('conflito de edicao e falha de escopo revertem a transacao de grupo', async () => {
  for (const [number, status] of [[50003, 409], [50001, 400], [2627, 409]]) {
    const { repository, calls } = groupRepository({ failure: Object.assign(new Error('Grupo inválido.'), { number }) });
    await assert.rejects(repository.saveAccessGroup('4', { ...payload, version: '0x0000000000000010' }, '7'), error => error.statusCode === status);
    assert.match(calls.saveQuery, /WHERE GRUPO_ID=@id AND VERSAO=CONVERT\(binary\(8\),@version,1\)/);
    assert.equal(calls.rolledBack, true);
    assert.equal(calls.committed, undefined);
  }
});

test('banco sem migracao bloqueia somente a configuracao de grupos', async () => {
  const { repository, calls } = groupRepository({ migration: false });
  await assert.rejects(repository.listAccessGroups(), error => error.statusCode === 503);
  await assert.rejects(repository.saveAccessGroup(null, payload, '7'), error => error.statusCode === 503);
  assert.equal(calls.began, undefined);
});

test('autorizacao soma perfis de grupo a perfis diretos sem duplicar permissoes', async () => {
  const row = { application: 'PLANEJAMENTO', module: 'SIMULADOR_FID', moduleId: 10, plantId: 1, permission: 'VISUALIZAR' };
  const other = { ...row, plantId: 2 };
  let query;
  const auth = load('repositories/authorizationRepository.js', () => ({
    sql: {},
    getPool: async () => ({ request: () => ({
      input() { return this; },
      async query(sql) {
        query = sql;
        return { recordset: [row], recordsets: [[row], [row, other]] };
      },
    }) }),
  }));
  assert.deepEqual(Array.from(await auth.listUserPermissions('7')), [row, other]);
  assert.match(query, /WHERE employeeId=@user/);
  const migration = fs.readFileSync(path.join(__dirname, '../backend/migrations/018_add_access_groups.sql'), 'utf8');
  assert.match(migration, /gp.UP_COD IS NULL OR gp.UP_COD=h.UP_COD/);
  assert.match(migration, /p.MODULO_ID=m.MODULO_ID AND p.ATIVO=1/);
  assert.match(migration, /individual.ATIVO=1 AND individual.BLOQUEADO=0/);
  assert.match(migration, /individual.VALIDO_DE<=SYSUTCDATETIME\(\)/);
  assert.match(migration, /individual.VALIDO_ATE>=SYSUTCDATETIME\(\)/);
});

test('rotas de grupos exigem administrador e atribuem autoria da sessao', async () => {
  let saved;
  const controller = load('controllers/dashboardController.js', name => name.includes('accessGroupRepository') ? {
    listAccessGroups: async () => ({ groups: [] }),
    saveAccessGroup: async (...args) => { saved = args; return { id: 4 }; },
  } : {});
  const route = '/api/settings/access-groups';
  async function request(method, pathname, admin) {
    const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
    Object.assign(req, { method, auth: { id: '7', admin } });
    let result;
    await controller.handleApiRequest(req, {}, { pathname }, (_, status, body) => { result = { status, body }; });
    return result;
  }
  assert.equal((await request('GET', route, false)).status, 403);
  assert.equal((await request('POST', route, false)).status, 403);
  assert.equal((await request('PUT', route + '/4', false)).status, 403);
  assert.equal((await request('GET', route, true)).status, 200);
  assert.equal((await request('POST', route, true)).status, 201);
  assert.equal(saved[0], null);
  assert.equal(saved[2], '7');
  assert.equal((await request('PUT', route + '/4', true)).status, 200);
  assert.equal(saved[0], '4');
});
