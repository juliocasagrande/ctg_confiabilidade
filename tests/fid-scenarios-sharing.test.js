const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const { createRequire } = require('node:module');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const {
  listScenarios,
  getScenarioById,
  updateScenarioMetadata,
  listShareableUsers,
  updateScenarioShares,
  getScenarioShares
} = require('../backend/repositories/fidSimulatorRepository');

function request(method, url, body = null) {
  const buffer = body == null ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body), 'utf8');
  const req = Readable.from(buffer.length ? [buffer] : []);
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress: '127.0.0.1' };
  req.headers = {
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
    accept: 'application/json'
  };
  if (buffer.length) {
    req.headers['content-type'] = 'application/json';
    req.headers['content-length'] = String(buffer.length);
  }
  return req;
}

function response() {
  const headers = {};
  return {
    statusCode: 0,
    headers,
    headersSent: false,
    body: null,
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    writeHead(status, extra = {}) {
      this.statusCode = status;
      this.headersSent = true;
      Object.entries(extra).forEach(([k, v]) => { headers[k.toLowerCase()] = v; });
    },
    end(chunk = '') {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk || '');
      try { this.body = JSON.parse(text); } catch { this.body = text; }
    },
    once() {}
  };
}

function loadServerWithMocks({ user = { id: '10', name: 'Alice', email: 'alice@ctg.com', admin: false }, canSave = true, repoMocks = {} } = {}) {
  const calls = [];
  const serverPath = path.resolve(__dirname, '../server.js');
  const controllerPath = path.resolve(__dirname, '../backend/controllers/dashboardController.js');
  const fidRepoPath = path.resolve(__dirname, '../backend/repositories/fidSimulatorRepository.js');
  const authServicePath = path.resolve(__dirname, '../backend/services/authorizationService.js');
  const realControllerRequire = createRequire(controllerPath);
  const realServerRequire = createRequire(serverPath);

  const mockFidRepo = {
    getFidSimulatorData: async () => ({ usinas: [], ugs: [], tipos_manutencao: [], classificacoes_ons: [] }),
    listScenarios: async (args) => { calls.push({ fn: 'listScenarios', args }); return { items: [], total: 0 }; },
    getScenarioById: async (id, args) => { calls.push({ fn: 'getScenarioById', id, args }); return { id: Number(id), nome: 'Estudo', eventos: [] }; },
    createScenario: async (payload, authUser, plants) => { calls.push({ fn: 'createScenario', payload, authUser, plants }); return { id: 1, nome: payload.nome, isOwner: true }; },
    updateScenario: async (id, payload, authUser, plants) => { calls.push({ fn: 'updateScenario', id, payload, authUser, plants }); return { id: Number(id), nome: payload.nome, isOwner: true }; },
    updateScenarioMetadata: async (id, payload, authUser, plants) => {
      calls.push({ fn: 'updateScenarioMetadata', id, payload, authUser, plants });
      return { id: Number(id), nome: payload.nome, descricao: payload.descricao || '', isOwner: true, persisted: true };
    },
    deleteScenario: async (id, authUser, plants) => { calls.push({ fn: 'deleteScenario', id, authUser, plants }); return { id: Number(id), deleted: true }; },
    listShareableUsers: async (args) => { calls.push({ fn: 'listShareableUsers', args }); return { items: [{ id: 20, name: 'Bruno', email: 'bruno@ctg.com', area: 'ENG' }], total: 1 }; },
    getScenarioShares: async (id, authUser, plants) => { calls.push({ fn: 'getScenarioShares', id, authUser, plants }); return { id: Number(id), plantId: 10, nome: 'Estudo', sharedWith: [] }; },
    updateScenarioShares: async (id, payload, authUser, plants) => { calls.push({ fn: 'updateScenarioShares', id, payload, authUser, plants }); return { id: Number(id), sharedWith: [{ id: 20, name: 'Bruno', email: 'bruno@ctg.com' }] }; },
    commitSimulatedEventsToPlanning: async () => ({ createdIds: [], total: 0 }),
    ...repoMocks
  };

  const mockAuthService = {
    loadAuthorization: async () => ({ admin: Boolean(user.admin), permissions: [] }),
    assertPermission: (_access, _app, perm = 'VISUALIZAR') => {
      if (perm === 'SALVAR_CENARIO' && !canSave) {
        throw Object.assign(new Error('Sem permissão para salvar cenários.'), { statusCode: 403 });
      }
    },
    assertRecord: async () => 10,
    allowedPlants: () => [10],
    authorizePage: async () => {}
  };

  const controllerModule = { exports: {} };
  loadLocalModule(controllerPath, {
    module: controllerModule,
    exports: controllerModule.exports,
    require(specifier) {
      const resolved = realControllerRequire.resolve(specifier);
      if (resolved === fidRepoPath) return mockFidRepo;
      if (resolved === authServicePath) return mockAuthService;
      return realControllerRequire(specifier);
    },
    __dirname: path.dirname(controllerPath),
    __filename: controllerPath,
    Buffer,
    URL,
    console,
    process
  });

  let handle = null;
  const serverModule = { exports: {} };
  vm.runInNewContext(fs.readFileSync(serverPath, 'utf8'), {
    module: serverModule,
    exports: serverModule.exports,
    require(specifier) {
      if (specifier === 'node:http') {
        return {
          createServer(fn) {
            handle = fn;
            return { listen() {} };
          }
        };
      }
      if (specifier === './backend/controllers/dashboardController') return controllerModule.exports;
      if (specifier === './backend/controllers/authController') {
        return {
          handleAuthRequest: async () => false,
          authenticateRequest: async () => user,
          assertSameOrigin() {}
        };
      }
      if (specifier === './backend/config/auth') return { getAuthConfig: () => ({ secureCookie: false }) };
      if (specifier === './backend/services/authorizationService') return mockAuthService;
      return realServerRequire(specifier);
    },
    __dirname: path.dirname(serverPath),
    __filename: serverPath,
    Buffer,
    URL,
    console,
    process
  });

  return { handle, calls };
}

test('GET /api/fid-simulator/scenarios passes authenticated user for strict privacy filtering', async () => {
  const user = { id: '42', name: 'Alice', email: 'alice@ctg.com', admin: false };
  const app = loadServerWithMocks({ user });
  const res = response();
  await app.handle(request('GET', '/api/fid-simulator/scenarios?plant=10'), res);
  assert.equal(res.statusCode, 200);
  const call = app.calls.find((c) => c.fn === 'listScenarios');
  assert.ok(call, 'listScenarios should be invoked');
  assert.equal(call.args.authUser.id, '42');
  assert.deepEqual(call.args.allowedPlantIds, [10]);
  assert.equal(call.args.plantId, '10');
});

test('GET /api/fid-simulator/share-users returns eligible colleagues and rejects non-GET', async () => {
  const app = loadServerWithMocks();
  const getRes = response();
  await app.handle(request('GET', '/api/fid-simulator/share-users?plant=10'), getRes);
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.body.items.length, 1);
  assert.equal(getRes.body.items[0].name, 'Bruno');

  const postRes = response();
  await app.handle(request('POST', '/api/fid-simulator/share-users', {}), postRes);
  assert.equal(postRes.statusCode, 405);
});

test('GET and PUT /api/fid-simulator/scenarios/:id/shares enforce permissions and methods', async () => {
  const app = loadServerWithMocks({ canSave: true });
  const getRes = response();
  await app.handle(request('GET', '/api/fid-simulator/scenarios/7/shares'), getRes);
  assert.equal(getRes.statusCode, 200);
  assert.equal(getRes.body.id, 7);

  const putRes = response();
  await app.handle(request('PUT', '/api/fid-simulator/scenarios/7/shares', { userIds: [20] }), putRes);
  assert.equal(putRes.statusCode, 200);
  assert.equal(putRes.body.item.sharedWith.length, 1);

  const delRes = response();
  await app.handle(request('DELETE', '/api/fid-simulator/scenarios/7/shares'), delRes);
  assert.equal(delRes.statusCode, 405);

  const readOnlyApp = loadServerWithMocks({ canSave: false });
  const forbiddenPut = response();
  await readOnlyApp.handle(request('PUT', '/api/fid-simulator/scenarios/7/shares', { userIds: [20] }), forbiddenPut);
  assert.equal(forbiddenPut.statusCode, 403);
});

test('repository guards reject missing actor and malformed share payloads before hitting DB', async () => {
  const emptyScenarios = await listScenarios({ authUser: null });
  assert.deepEqual(emptyScenarios, { items: [], total: 0 });

  const emptyUsers = await listShareableUsers({ authUser: null });
  assert.deepEqual(emptyUsers, { items: [], total: 0 });

  await assert.rejects(
    getScenarioShares(1, null),
    { statusCode: 401 }
  );
  await assert.rejects(
    updateScenarioShares(1, { userIds: 'invalid' }, { id: '10' }),
    { statusCode: 400 }
  );
  await assert.rejects(
    updateScenarioShares(1, { userIds: [-5] }, { id: '10' }),
    { statusCode: 400 }
  );
  await assert.rejects(
    updateScenarioShares(1, { userIds: Array.from({ length: 201 }, (_, i) => i + 1) }, { id: '10' }),
    { statusCode: 400 }
  );
  await assert.rejects(
    getScenarioById(1, { authUser: null }),
    { statusCode: 401 }
  );
  await assert.rejects(
    getScenarioById('abc', { authUser: { id: '10' } }),
    { statusCode: 400 }
  );
});

test('GET /api/fid-simulator/scenarios/:id loads scenario details lazily with strict actor scoping', async () => {
  const user = { id: '42', name: 'Alice', email: 'alice@ctg.com', admin: false };
  const app = loadServerWithMocks({ user });
  const res = response();
  await app.handle(request('GET', '/api/fid-simulator/scenarios/7'), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.item.id, 7);
  const call = app.calls.find((c) => c.fn === 'getScenarioById');
  assert.ok(call, 'getScenarioById should be invoked');
  assert.equal(call.id, '7');
  assert.equal(call.args.authUser.id, '42');
  assert.deepEqual(call.args.allowedPlantIds, [10]);
});

function loadRepositoryWithMockDb({ onQuery, onCommit = async () => {} } = {}) {
  const repoPath = path.resolve(__dirname, '../backend/repositories/fidSimulatorRepository.js');
  const dbPath = path.resolve(__dirname, '../backend/config/database.js');
  const realRepoRequire = createRequire(repoPath);
  const state = { commits: 0, rollbacks: 0, queries: [] };

  class MockTransaction {
    async begin() {}
    async commit() {
      await onCommit();
      state.commits += 1;
    }
    async rollback() {
      state.rollbacks += 1;
    }
  }

  class MockRequest {
    constructor() { this.inputs = {}; }
    input(name, _type, value) { this.inputs[name] = value; return this; }
    async query(sqlText) {
      state.queries.push({ sqlText, inputs: { ...this.inputs } });
      return onQuery(sqlText, this.inputs, state.queries.length);
    }
  }

  const mockSql = {
    Transaction: MockTransaction,
    Request: MockRequest,
    ISOLATION_LEVEL: { SERIALIZABLE: 4 },
    Int: 'Int',
    BigInt: 'BigInt',
    Bit: 'Bit',
    MAX: 'MAX',
    NVarChar: () => 'NVarChar',
    VarChar: () => 'VarChar',
    Char: () => 'Char',
    Decimal: () => 'Decimal'
  };

  const repoModule = { exports: {} };
  loadLocalModule(repoPath, {
    module: repoModule,
    exports: repoModule.exports,
    require(specifier) {
      const resolved = realRepoRequire.resolve(specifier);
      if (resolved === dbPath) {
        return { getPool: async () => ({}), sql: mockSql };
      }
      return realRepoRequire(specifier);
    },
    __dirname: path.dirname(repoPath),
    __filename: repoPath,
    Buffer,
    URL,
    console,
    process
  });

  return { repo: repoModule.exports, state };
}

function sampleScenarioPayload(overrides = {}) {
  return {
    plantId: 10,
    nome: 'Ilha Solteira - Cenário 01',
    descricao: 'Estudo base',
    mes_base: '2026-12',
    horizonte_meses: 24,
    id_referencia: 0.95,
    config: { aplicarExpurgos: true, incluirPlano: true },
    eventos: [
      {
        ugs: [1],
        inicio: '2027-01-10',
        termino: '2027-01-12',
        horas_brutas: 48,
        campo_impacto: 'HDP',
        tipo_codigo: 'MPP1',
        estagio: 'Planejado'
      }
    ],
    ...overrides
  };
}

test('createScenario and updateScenario only return persisted:true after DB confirmation and commit', async () => {
  const actor = { id: '42', name: 'Alice', email: 'alice@ctg.com' };

  const created = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/INSERT INTO dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return { recordset: [{ id: 101 }] };
      }
      if (/INSERT INTO dbo\.PERF_SIMULACAO_CENARIO_EVENTO\b/i.test(sqlText)) {
        return { recordset: [{ insertedCount: 1 }] };
      }
      throw new Error(`Unexpected query: ${sqlText}`);
    }
  });
  const createdItem = await created.repo.createScenario(sampleScenarioPayload(), actor, [10]);
  assert.equal(createdItem.id, 101);
  assert.equal(createdItem.persisted, true);
  assert.equal(created.state.commits, 1);
  assert.equal(created.state.rollbacks, 0);

  const updated = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/SELECT UHE_ID AS plantId/i.test(sqlText)) {
        return { recordset: [{ plantId: 10, criadoPor: 42 }] };
      }
      if (/UPDATE dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return { recordset: [{ id: 101 }] };
      }
      if (/INSERT INTO dbo\.PERF_SIMULACAO_CENARIO_EVENTO\b/i.test(sqlText)) {
        return { recordset: [{ insertedCount: 1 }] };
      }
      throw new Error(`Unexpected query: ${sqlText}`);
    }
  });
  const updatedItem = await updated.repo.updateScenario(101, sampleScenarioPayload(), actor, [10]);
  assert.equal(updatedItem.id, 101);
  assert.equal(updatedItem.persisted, true);
  assert.equal(updated.state.commits, 1);
  assert.equal(updated.state.rollbacks, 0);
});

test('createScenario and updateScenario roll back and reject if DB row/events/commit confirmation fails', async () => {
  const actor = { id: '42', name: 'Alice', email: 'alice@ctg.com' };

  const missingEventConfirm = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/INSERT INTO dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return { recordset: [{ id: 101 }] };
      }
      if (/INSERT INTO dbo\.PERF_SIMULACAO_CENARIO_EVENTO\b/i.test(sqlText)) {
        return { recordset: [{ insertedCount: 0 }] };
      }
      return { recordset: [] };
    }
  });
  await assert.rejects(
    missingEventConfirm.repo.createScenario(sampleScenarioPayload(), actor, [10]),
    /confirmar a gravação dos eventos/i
  );
  assert.equal(missingEventConfirm.state.commits, 0);
  assert.equal(missingEventConfirm.state.rollbacks, 1);

  const missingUpdateConfirm = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/SELECT UHE_ID AS plantId/i.test(sqlText)) {
        return { recordset: [{ plantId: 10, criadoPor: 42 }] };
      }
      if (/UPDATE dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return { recordset: [] };
      }
      return { recordset: [] };
    }
  });
  await assert.rejects(
    missingUpdateConfirm.repo.updateScenario(101, sampleScenarioPayload(), actor, [10]),
    { statusCode: 404 }
  );
  assert.equal(missingUpdateConfirm.state.commits, 0);
  assert.equal(missingUpdateConfirm.state.rollbacks, 1);

  const failedCommit = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/SELECT UHE_ID AS plantId/i.test(sqlText)) {
        return { recordset: [{ plantId: 10, criadoPor: 42 }] };
      }
      if (/UPDATE dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return { recordset: [{ id: 101 }] };
      }
      if (/INSERT INTO dbo\.PERF_SIMULACAO_CENARIO_EVENTO\b/i.test(sqlText)) {
        return { recordset: [{ insertedCount: 1 }] };
      }
      return { recordset: [] };
    },
    async onCommit() {
      throw new Error('Commit falhou no SQL Server');
    }
  });
  await assert.rejects(
    failedCommit.repo.updateScenario(101, sampleScenarioPayload(), actor, [10]),
    /Commit falhou/
  );
  assert.equal(failedCommit.state.commits, 0);
  assert.equal(failedCommit.state.rollbacks, 1);
});

test('fid-simulator direct save removes success banner and requires confirmed DB persistence before flashing button', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../public/js/fid-simulator.js'), 'utf8');
  assert.doesNotMatch(source, /showBanner\([^)]*salvo com sucesso/i);
  const directFnMatch = source.match(/async function saveActiveScenarioDirectly\(\) \{[\s\S]*?\n\}/);
  assert.ok(directFnMatch, 'saveActiveScenarioDirectly should exist');
  const directFn = directFnMatch[0];
  assert.doesNotMatch(directFn, /showBanner\([^)]*['"]success['"]\)/);
  assert.ok(
    directFn.indexOf('assertScenarioPersisted(res, sc.id)') > 0
      && directFn.indexOf('assertScenarioPersisted(res, sc.id)') < directFn.indexOf("flashSaveButton('Salvo ✓')"),
    'flashSaveButton must only run after assertScenarioPersisted confirms DB save'
  );
});

test('PUT /api/fid-simulator/scenarios/:id/metadata enforces permissions and methods', async () => {
  const user = { id: '42', name: 'Alice', email: 'alice@ctg.com', admin: false };
  const app = loadServerWithMocks({ user, canSave: true });
  const putRes = response();
  await app.handle(
    request('PUT', '/api/fid-simulator/scenarios/7/metadata', { nome: 'Novo nome', descricao: 'Nova descrição' }),
    putRes
  );
  assert.equal(putRes.statusCode, 200);
  assert.equal(putRes.body.item.id, 7);
  assert.equal(putRes.body.item.nome, 'Novo nome');
  assert.equal(putRes.body.item.descricao, 'Nova descrição');
  assert.equal(putRes.body.item.persisted, true);

  const call = app.calls.find((c) => c.fn === 'updateScenarioMetadata');
  assert.ok(call, 'updateScenarioMetadata should be invoked');
  assert.equal(call.id, '7');
  assert.equal(call.payload.nome, 'Novo nome');
  assert.equal(call.payload.descricao, 'Nova descrição');
  assert.equal(call.authUser.id, '42');
  assert.deepEqual(call.plants, [10]);

  for (const method of ['GET', 'POST', 'DELETE']) {
    const res = response();
    await app.handle(request(method, '/api/fid-simulator/scenarios/7/metadata', method === 'POST' ? {} : null), res);
    assert.equal(res.statusCode, 405);
  }

  const readOnlyApp = loadServerWithMocks({ user, canSave: false });
  const forbiddenPut = response();
  await readOnlyApp.handle(
    request('PUT', '/api/fid-simulator/scenarios/7/metadata', { nome: 'Novo nome', descricao: '' }),
    forbiddenPut
  );
  assert.equal(forbiddenPut.statusCode, 403);
});

test('updateScenarioMetadata validates inputs, enforces ownership/RBAC and updates only name/description', async () => {
  const actor = { id: '42', name: 'Alice', email: 'alice@ctg.com' };

  await assert.rejects(updateScenarioMetadata(7, { nome: 'Ok', descricao: '' }, null, [10]), { statusCode: 401 });
  await assert.rejects(updateScenarioMetadata('abc', { nome: 'Ok', descricao: '' }, actor, [10]), { statusCode: 400 });
  await assert.rejects(updateScenarioMetadata(7, { nome: '   ', descricao: '' }, actor, [10]), { statusCode: 400 });
  await assert.rejects(updateScenarioMetadata(7, { nome: 'a'.repeat(101), descricao: '' }, actor, [10]), { statusCode: 400 });
  await assert.rejects(updateScenarioMetadata(7, { nome: 'Ok', descricao: 'd'.repeat(241) }, actor, [10]), { statusCode: 400 });

  const success = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/SELECT UHE_ID AS plantId/i.test(sqlText)) {
        return { recordset: [{ plantId: 10, criadoPor: 42 }] };
      }
      if (/UPDATE dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return {
          recordset: [{
            id: 101,
            nome: 'Cenário Renomeado',
            descricao: 'Descrição atualizada',
            alterado_em: '2026-12-03T12:00:00.000Z'
          }]
        };
      }
      throw new Error(`Unexpected query: ${sqlText}`);
    }
  });
  const updated = await success.repo.updateScenarioMetadata(
    101,
    { nome: '  Cenário Renomeado  ', descricao: '  Descrição atualizada  ' },
    actor,
    [10]
  );
  assert.equal(updated.id, 101);
  assert.equal(updated.nome, 'Cenário Renomeado');
  assert.equal(updated.descricao, 'Descrição atualizada');
  assert.equal(updated.alterado_em, '2026-12-03T12:00:00.000Z');
  assert.equal(updated.isOwner, true);
  assert.equal(updated.persisted, true);
  assert.equal(success.state.commits, 1);
  assert.equal(success.state.rollbacks, 0);
  assert.equal(
    success.state.queries.some((q) => /PERF_SIMULACAO_CENARIO_EVENTO/i.test(q.sqlText)),
    false
  );

  const nonOwner = loadRepositoryWithMockDb({
    onQuery() {
      return { recordset: [{ plantId: 10, criadoPor: 99 }] };
    }
  });
  await assert.rejects(nonOwner.repo.updateScenarioMetadata(101, { nome: 'Novo', descricao: '' }, actor, [10]), { statusCode: 403 });
  assert.equal(nonOwner.state.commits, 0);
  assert.equal(nonOwner.state.rollbacks, 1);

  const disallowedPlant = loadRepositoryWithMockDb({
    onQuery() {
      return { recordset: [{ plantId: 20, criadoPor: 42 }] };
    }
  });
  await assert.rejects(disallowedPlant.repo.updateScenarioMetadata(101, { nome: 'Novo', descricao: '' }, actor, [10]), { statusCode: 403 });
  assert.equal(disallowedPlant.state.commits, 0);
  assert.equal(disallowedPlant.state.rollbacks, 1);

  const missingScenario = loadRepositoryWithMockDb({
    onQuery() {
      return { recordset: [] };
    }
  });
  await assert.rejects(missingScenario.repo.updateScenarioMetadata(101, { nome: 'Novo', descricao: '' }, actor, [10]), { statusCode: 404 });
  assert.equal(missingScenario.state.commits, 0);
  assert.equal(missingScenario.state.rollbacks, 1);

  const failedCommit = loadRepositoryWithMockDb({
    onQuery(sqlText) {
      if (/SELECT UHE_ID AS plantId/i.test(sqlText)) {
        return { recordset: [{ plantId: 10, criadoPor: 42 }] };
      }
      if (/UPDATE dbo\.PERF_SIMULACAO_CENARIO\b/i.test(sqlText)) {
        return { recordset: [{ id: 101, nome: 'Novo', descricao: '' }] };
      }
      return { recordset: [] };
    },
    async onCommit() {
      throw new Error('Commit falhou no SQL Server');
    }
  });
  await assert.rejects(failedCommit.repo.updateScenarioMetadata(101, { nome: 'Novo', descricao: '' }, actor, [10]), /Commit falhou/);
  assert.equal(failedCommit.state.commits, 0);
  assert.equal(failedCommit.state.rollbacks, 1);
});
test('FID collaboration rejects outdated writes and keeps the accepted draft through a save', async (t) => {
  const service = require('../backend/services/fidCollabService');
  t.after(() => service.closeAll());
  const owner = { id: 7, name: 'Autor' };
  const editor = { id: 8, name: 'Editor' };
  const version = '2026-12-07T12:00:00.000Z';
  const scenario = {
    id: 20, plantId: 10, cod_ceg: 'UHE.TESTE', nome: 'Colaboração',
    horizonte_meses: 12, id_referencia: 0.95, config: {}, eventos: [], criado_em: version
  };
  const room = await service.getOrCreateRoom(scenario.id, async () => scenario);
  const stale = { epoch: room.epoch, rev: room.rev };
  const key = '2026-12|1';
  const draft = { ...scenario, config: { edicoesManuais: { [key]: { HDF: 7 } } } };
  const applied = await service.applyClientPatch(scenario.id, { user: editor, draft, revision: stale });
  assert.equal(applied.rev, stale.rev + 1);

  await assert.rejects(service.saveScenario(scenario.id, {
    payload: { ...scenario, _revision: stale }, by: owner,
    persist: () => assert.fail('stale save reached persistence')
  }), { statusCode: 409 });
  await assert.rejects(service.applyClientPatch(scenario.id, { user: owner, draft: scenario, revision: stale }),
    { statusCode: 409 });
  const latest = { epoch: room.epoch, rev: applied.rev };
  let finishWrite;
  const write = service.saveScenario(scenario.id, {
    payload: { ...draft, _revision: latest }, by: editor,
    persist: (expectedVersion) => {
      assert.equal(expectedVersion, version);
      return new Promise((resolve) => { finishWrite = resolve; });
    }
  });
  await assert.rejects(service.applyClientPatch(scenario.id, { user: owner, draft: scenario, revision: latest }),
    { statusCode: 409 });
  finishWrite({ id: scenario.id, alterado_em: '2026-12-07T12:01:00.000Z' });
  const saved = await write;
  const snapshot = service.pollRoomState(room, { user: owner, role: 'owner', canEdit: true });
  assert.equal(snapshot.state.edicoesManuais[key].HDF, 7);
  assert.equal(snapshot.rev, saved.collabRev);
  assert.equal(snapshot.savedRev, snapshot.rev);
});

test('a missing collaboration endpoint only detaches when the scenario is inaccessible', async () => {
  const { createFidCollaboration } = await import('../public/js/fid-collaboration.mjs');
  for (const canOpenScenario of [true, false]) {
    const requests = [];
    const notices = [];
    const collaboration = createFidCollaboration({
      clientId: 'owner',
      readSignature: () => 'draft',
      isEditing: () => false,
      onChange() {},
      onDetach: (message) => notices.push(message),
      async request(url) {
        requests.push(url);
        if (url.includes('/collab/') || !canOpenScenario) {
          throw Object.assign(new Error('Endpoint não encontrado.'), { status: 404 });
        }
        return { item: { id: 20, isOwner: true } };
      }
    });
    try {
      collaboration.open({ id: 20, canEdit: true });
      await new Promise(setImmediate);
      assert.equal(requests.at(-1), '/api/fid-simulator/scenarios/20');
      if (canOpenScenario) {
        assert.equal(notices.length, 0);
        assert.match(collaboration.getStatus().error, /continua aberto/);
      } else {
        assert.equal(notices.length, 1);
        assert.equal(collaboration.getStatus(), null);
      }
    } finally {
      collaboration.close();
    }
  }
});
