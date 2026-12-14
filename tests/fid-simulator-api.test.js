const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadLocalModule } = require('./helpers/load-local-module');
const { Readable } = require('node:stream');
const fidCollabService = require('../backend/services/fidCollabService');
const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');

function loadAuthService(repo = {}) {
  const context = { module: { exports: {} }, require: () => repo };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/services/authorizationService.js'), 'utf8'), context);
  return context.module.exports;
}

function loadController(access, overrides = {}) {
  const calls = [];
  const authService = loadAuthService({ getRecordPlant: async (_, id) => (Number(id) === 2 ? 2 : 1) });
  const mocks = {
    getFidSimulatorData: async (opts) => { calls.push(['fid-data', opts]); return { usinas: [] }; },
    getFidStochasticData: async (opts) => { calls.push(['fid-stochastic', opts]); return { usinas: [] }; },
    listScenarios: async (opts) => { calls.push(['sc-list', opts]); return { items: [] }; },
    createScenario: async (body, user, allowed) => { calls.push(['sc-create', body, allowed]); return { id: 10 }; },
    updateScenario: async (id, body, user, allowed) => { calls.push(['sc-update', id, allowed]); return { id: Number(id) }; },
    deleteScenario: async (id, user, allowed) => { calls.push(['sc-delete', id, allowed]); return { id: Number(id), deleted: true }; },
    commitSimulatedEventsToPlanning: async (body, user, allowed) => { calls.push(['commit', body, allowed]); return { createdIds: [99], total: 1 }; },
    createPlanning: async (body, allowed) => { calls.push(['plan-create', body, allowed]); return { id: 50 }; },
    applyMppScheduleToPlanning: async (body, user, allowed) => { calls.push(['mpp-apply', body, allowed]); return { createdCount: 1 }; },
    getIdRefProjectionData: async (opts) => { calls.push(['id-ref', opts]); return { projecao_faixas: [] }; },
    listAvailabilityAnalytics: async (opts) => { calls.push(['avail-analytics', opts]); return { kpis: {} }; },
    getSyncStatus: () => ({ status: 'idle', writeSqlEnabled: true }),
    triggerSync: (opts) => { calls.push(['ons-trigger', opts]); return { status: 'running' }; },
    getOnsDataset: async () => ({ mes_base: '2026-10', conciliacao_resumo: { ok: 22, total: 24 }, usinas: [], sin_usinas: [] }),
    getSqlOnsSyncSummary: async () => ({ connected: true, parametros: { totalRows: 5576, totalUgs: 68 } }),
    ...overrides
  };
  const context = {
    module: { exports: {} },
    Buffer,
    require: (name) => (name.includes('authorizationService')
      ? { ...authService, loadAuthorization: async () => access }
      : name.endsWith('/fidCollabService') ? fidCollabService : mocks)
  };
  loadLocalModule(path.join(__dirname, '../backend/controllers/dashboardController.js'), context);
  async function invoke(method, route, body = {}) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = method;
    req.auth = { id: '7', name: 'Tester', admin: Boolean(access.admin) };
    let res;
    await context.module.exports.handleApiRequest(req, {}, new URL(route, 'http://localhost'), (_, status, payload) => {
      res = { status, payload };
    });
    return res;
  }
  return { invoke, calls };
}

test('the scenario owner can open both the scenario and its collaborative session', async (t) => {
  t.after(() => fidCollabService.closeAll());
  const permissions = ['VISUALIZAR', 'SALVAR_CENARIO'].map((permission) => ({
    application: 'ENGENHARIA', module: 'SIMULADOR_FID', plantId: 1, permission
  }));
  permissions.push({ application: 'PLANEJAMENTO', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' });
  const scenario = { id: 45, plantId: 1, isOwner: true, config: {}, eventos: [] };
  const controller = loadController({ admin: false, permissions }, {
    async getScenarioById() { return scenario; },
    async getScenarioAccess() { return { plantId: 1, role: 'owner', canEdit: true }; }
  });
  const url = '/api/fid-simulator/scenarios/45';
  assert.equal((await controller.invoke('GET', url)).payload.item.isOwner, true);
  const state = await controller.invoke('GET', url + '/collab/state?clientId=owner');
  assert.equal(state.status, 200);
  assert.equal(state.payload.role, 'owner');
  assert.equal(state.payload.canEdit, true);
});

test('RBAC protege paginas e APIs do Simulador FID, Projecao ID Ref, Analytics e ONS Sync', async () => {
  const auth = loadAuthService({ listUserPermissions: async () => [] });
  assert.deepEqual({ ...auth.PAGE_APPLICATIONS['/fid-simulator.html'] }, { application: 'ENGENHARIA', module: 'SIMULADOR_FID' });
  assert.equal(auth.PAGE_APPLICATIONS['/id-ref-projection.html'], 'KPIS');

  const viewer = {
    admin: false,
    permissions: [
      { application: 'PLANEJAMENTO', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'ENGENHARIA', module: 'SIMULADOR_FID', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'KPIS', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' }
    ]
  };
  const cView = loadController(viewer);
  assert.equal((await cView.invoke('GET', '/api/fid-simulator/data')).status, 200);
  assert.equal((await cView.invoke('GET', '/api/fid-simulator/stochastic-data')).status, 200);
  assert.deepEqual(Array.from(cView.calls.find(([name]) => name === 'fid-stochastic')[1].allowedPlantIds), [1]);
  assert.equal((await cView.invoke('GET', '/api/fid-simulator/scenarios')).status, 200);
  assert.equal((await cView.invoke('GET', '/api/id-ref-projection')).status, 200);
  assert.equal((await cView.invoke('GET', '/api/availability/analytics?year=2026')).status, 200);

  // Usuário apenas VISUALIZAR não pode salvar cenários, gravar planejamento nem sincronizar ONS
  await assert.rejects(cView.invoke('POST', '/api/fid-simulator/scenarios', { nome: 'Teste', plantId: 1 }), (e) => e.statusCode === 403);
  await assert.rejects(cView.invoke('POST', '/api/fid-simulator/commit-planning', { events: [] }), (e) => e.statusCode === 403);
  assert.equal((await cView.invoke('GET', '/api/settings/ons-sync')).status, 403);
  assert.equal((await cView.invoke('POST', '/api/settings/ons-sync', { action: 'recalcular' })).status, 403);

  // Usuário apenas EDITAR (planejamento) pode alterar planejamento/MPP, mas NÃO salvar cenários nem gravar em produção pelo FID
  const plannerOnly = {
    admin: false,
    permissions: [
      { application: 'PLANEJAMENTO', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'PLANEJAMENTO', module: 'GERAL', plantId: 1, permission: 'EDITAR' }
    ]
  };
  const cPlan = loadController(plannerOnly);
  await assert.rejects(cPlan.invoke('GET', '/api/fid-simulator/stochastic-data'), (error) => error.statusCode === 403);
  assert.equal((await cPlan.invoke('POST', '/api/planning', { unitId: 1 })).status, 201);
  assert.equal((await cPlan.invoke('POST', '/api/mpp-scheduler/apply-planning', { events: [] })).status, 201);
  await assert.rejects(cPlan.invoke('POST', '/api/fid-simulator/scenarios', { nome: 'C1', plantId: 1 }), (e) => e.statusCode === 403);
  await assert.rejects(cPlan.invoke('POST', '/api/fid-simulator/commit-planning', { events: [{ unitId: 1 }] }), (e) => e.statusCode === 403);

  // Usuário com SALVAR_CENARIO na UHE 1 pode salvar/editar/excluir cenários na UHE 1, mas NÃO na UHE 2, nem gravar em produção ou alterar planejamento
  const scenarioSaver = {
    admin: false,
    permissions: [
      { application: 'PLANEJAMENTO', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'ENGENHARIA', module: 'SIMULADOR_FID', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'ENGENHARIA', module: 'SIMULADOR_FID', plantId: 1, permission: 'SALVAR_CENARIO' }
    ]
  };
  const cScenario = loadController(scenarioSaver);
  assert.equal((await cScenario.invoke('POST', '/api/fid-simulator/scenarios', { nome: 'C1', plantId: 1 })).status, 201);
  assert.equal((await cScenario.invoke('PUT', '/api/fid-simulator/scenarios/10', { nome: 'C1b', plantId: 1 })).status, 200);
  assert.equal((await cScenario.invoke('DELETE', '/api/fid-simulator/scenarios/10')).status, 200);
  await assert.rejects(cScenario.invoke('POST', '/api/fid-simulator/scenarios', { nome: 'C2', plantId: 2 }), (e) => e.statusCode === 403);
  await assert.rejects(cScenario.invoke('POST', '/api/fid-simulator/commit-planning', { events: [{ unitId: 1 }] }), (e) => e.statusCode === 403);
  await assert.rejects(cScenario.invoke('POST', '/api/planning', { unitId: 1 }), (e) => e.statusCode === 403);

  // Usuário com GRAVAR_PRODUCAO na UHE 1 pode efetivar eventos simulados em produção, mas NÃO alterar planejamento diretamente nem salvar cenários
  const prodCommitter = {
    admin: false,
    permissions: [
      { application: 'PLANEJAMENTO', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'ENGENHARIA', module: 'SIMULADOR_FID', plantId: 1, permission: 'VISUALIZAR' },
      { application: 'ENGENHARIA', module: 'SIMULADOR_FID', plantId: 1, permission: 'GRAVAR_PRODUCAO' }
    ]
  };
  const cProd = loadController(prodCommitter);
  assert.equal((await cProd.invoke('POST', '/api/fid-simulator/commit-planning', { events: [{ unitId: 1 }] })).status, 201);
  await assert.rejects(cProd.invoke('POST', '/api/fid-simulator/scenarios', { nome: 'C1', plantId: 1 }), (e) => e.statusCode === 403);
  await assert.rejects(cProd.invoke('POST', '/api/planning', { unitId: 1 }), (e) => e.statusCode === 403);

  // ADMIN acessa /api/settings/ons-sync e todas as operações protegidas
  const cAdmin = loadController({ admin: true, permissions: [] });
  assert.equal((await cAdmin.invoke('GET', '/api/settings/ons-sync')).status, 200);
  assert.equal((await cAdmin.invoke('POST', '/api/settings/ons-sync', { action: 'recalcular' })).status, 202);
  assert.equal((await cAdmin.invoke('POST', '/api/fid-simulator/scenarios', { nome: 'Adm', plantId: 1 })).status, 201);
  assert.equal((await cAdmin.invoke('POST', '/api/fid-simulator/commit-planning', { events: [{ unitId: 1 }] })).status, 201);
});

test('parseScenarioPayload valida campos obrigatorios e limites', () => {
  const ok = parseScenarioPayload({
    nome: 'Cenário Teste',
    plantId: 3,
    horizonte_meses: 60,
    eventos: [{ ug: 1, inicio: '2027-01-01', termino: '2027-01-05', horas: 120, tipo: 'HDP', classificacao: 'GUM' }]
  });
  assert.equal(ok.nome, 'Cenário Teste');
  assert.equal(ok.eventos.length, 1);
  const ok264 = parseScenarioPayload({
    nome: 'Cenário 264m',
    plantId: 3,
    horizonte_meses: 264
  });
  assert.equal(ok264.horizonteMeses, 264);
  assert.throws(() => parseScenarioPayload({ nome: '' }), (e) => e.statusCode === 400);
  assert.throws(() => parseScenarioPayload({ nome: 'X', plantId: 3, horizonte_meses: 265 }), (e) => e.statusCode === 400 && /264/.test(e.message));
  assert.throws(() => parseScenarioPayload({ nome: 'X', plantId: 3, horizonte_meses: 999 }), (e) => e.statusCode === 400);
});
