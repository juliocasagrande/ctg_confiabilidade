const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { parseFilters } = require('../backend/repositories/failureAnalysisRepository');
const { suggestFailureClassification } = require('../backend/services/failureSuggestionService');
const finEngine = require('../public/js/fid-financial-engine.mjs');

const root = path.resolve(__dirname, '..');

function loadModule(file, requireStub) {
  const context = { module: { exports: {} }, require: requireStub };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), context);
  return context.module.exports;
}

test('authorizationService controla /failure-analysis.html via RBAC ENGENHARIA/ANALISE_FALHAS', async () => {
  let permissions = [];
  const { authorizePage, can, PAGE_APPLICATIONS } = loadModule('backend/services/authorizationService.js', () => ({
    listUserPermissions: async () => permissions
  }));

  assert.deepEqual({ ...PAGE_APPLICATIONS['/failure-analysis.html'] }, { application: 'ENGENHARIA', module: 'ANALISE_FALHAS' });

  const admin = { id: '1806', admin: true };
  const userWithoutGrant = { id: '2000', admin: false };
  const userWithView = { id: '1808', admin: false };

  await authorizePage(admin, '/failure-analysis.html');
  await authorizePage(admin, '/failure-bank.html');
  await assert.rejects(() => authorizePage(userWithoutGrant, '/failure-bank.html'), { statusCode: 403 });
  await assert.rejects(() => authorizePage(userWithoutGrant, '/failure-analysis.html'), { statusCode: 403 });

  permissions = [{ application: 'FORCED_OUTAGES', module: 'GERAL', plantId: 1, permission: 'VISUALIZAR' }];
  await assert.rejects(() => authorizePage(userWithView, '/failure-analysis.html'), { statusCode: 403 });

  permissions = [{ application: 'ENGENHARIA', module: 'ANALISE_FALHAS', plantId: 1, permission: 'VISUALIZAR' }];
  await authorizePage(userWithView, '/failure-analysis.html');
  assert.equal(can({ admin: false, permissions }, 'ENGENHARIA', 'VISUALIZAR', null, 'ANALISE_FALHAS'), true);
  assert.equal(can({ admin: false, permissions }, 'ENGENHARIA', 'EDITAR', null, 'ANALISE_FALHAS'), false);
  assert.equal(can({ admin: false, permissions }, 'ENGENHARIA', 'SINCRONIZAR_MERCADO', null, 'ANALISE_FALHAS'), false);

  permissions.push({ application: 'ENGENHARIA', module: 'ANALISE_FALHAS', plantId: 1, permission: 'EDITAR' });
  assert.equal(can({ admin: false, permissions }, 'ENGENHARIA', 'EDITAR', null, 'ANALISE_FALHAS'), true);
  await assert.rejects(() => authorizePage(userWithView, '/failure-bank.html'), { statusCode: 403 });
  permissions.push({ application: 'ENGENHARIA', module: 'BANCO_FALHAS', plantId: 1, permission: 'VISUALIZAR' });
  await authorizePage(userWithView, '/failure-bank.html');
  assert.equal(can({ admin: false, permissions }, 'ENGENHARIA', 'SINCRONIZAR_MERCADO', null, 'ANALISE_FALHAS'), false);
});

test('consulta anual usa os filtros originais e preserva as permissões por usina de cada módulo', async () => {
  const legacy = (plantId, permission) => ({ application: 'FORCED_OUTAGES', module: 'GERAL', plantId, permission });
  const history = (plantId, permission) => ({ application: 'ENGENHARIA', module: 'ANALISE_FALHAS', plantId, permission });
  const bank = (plantId, permission) => ({ application: 'ENGENHARIA', module: 'BANCO_FALHAS', plantId, permission });
  const permissions = [legacy(1, 'VISUALIZAR'), legacy(1, 'EDITAR'), history(2, 'VISUALIZAR'), history(3, 'EDITAR'), legacy(3, 'VISUALIZAR')];
  const access = loadModule('backend/services/authorizationService.js', () => ({
    listUserPermissions: async () => permissions,
    getRecordPlant: async (_kind, id) => Number(id)
  }));
  const queries = [];
  const saves = [];
  const dependencies = {
    '../services/authorizationService': access,
    '../repositories/failureAnalysisRepository': {
      getFailureAnalysisData: async (filters) => { queries.push(filters); return { catalogs: {}, events: [], totalEventsCount: 0 }; },
      getFailureEventDetail: async (id) => ({ item: { plantId: Number(id) } })
    },
    '../repositories/forcedOutagesRepository': { listForcedOutages: async (filters) => { queries.push(filters); return { items: [] }; } },
    '../repositories/forcedOutageEditRepository': {
      getForcedOutageForm: async (id) => ({ item: { plantId: Number(id) } }),
      saveForcedOutage: async (_id, _payload, plants) => { saves.push([...plants]); return {}; }
    },
    './dashboardRequest': { readJsonBody: async () => ({}) },
    '../services/readCache': { executiveCache: { clear() {} } }
  };
  const { handleApiRequest } = loadModule('backend/controllers/dashboardController.js', (name) => dependencies[name] || {});
  async function request(method, suffix, route = '/api/failure-analysis/current-year') {
    let result;
    await handleApiRequest({ method, auth: { id: '42' } }, {}, new URL(`http://localhost${route}${suffix}`), (_response, status, data) => {
      assert.equal(status, 200);
      result = data;
    });
    return result;
  }
  await request('GET', '?complex=Sul&state=DUR&defectType=2&validated=0&countedCTG=1');
  assert.deepEqual([...queries[0].allowedPlantIds].sort(), [1, 2, 3]);
  const { allowedPlantIds, ...filters } = queries[0];
  assert.deepEqual(filters, { complex: 'Sul', state: 'DUR', defectType: '2', validated: '0', countedCTG: '1', plant: null, unit: null });
  await assert.rejects(request('GET', '?plant=4'), { statusCode: 403 });
  assert.equal((await request('GET', '/event/1')).canEdit, true);
  await request('PUT', '/event/1');
  assert.deepEqual(saves, [[1]]);
  await assert.rejects(request('GET', '/event/2'), { statusCode: 403 });
  await assert.rejects(request('PUT', '/event/3'), { statusCode: 403 });

  permissions.splice(0, permissions.length, legacy(1, 'VISUALIZAR'));
  await request('GET', '?plant=1');
  await assert.rejects(request('GET', '', '/api/failure-analysis'), { statusCode: 403 });
  permissions.push(history(2, 'VISUALIZAR'));
  await request('GET', '?countedCTG=0', '/api/failure-analysis');
  assert.deepEqual([...queries.at(-1).allowedPlantIds], [2]);
  assert.equal(queries.at(-1).countedCTG, '0');

  await assert.rejects(request('GET', '', '/api/failure-bank/current-year'), { statusCode: 403 });
  permissions.push(bank(2, 'VISUALIZAR'), bank(3, 'VISUALIZAR'), bank(3, 'EDITAR'));
  await request('GET', '?scope=intempestivas', '/api/failure-bank');
  assert.deepEqual([...queries.at(-1).allowedPlantIds], [2, 3]);
  assert.equal(queries.at(-1).scope, 'intempestivas');
  assert.equal(queries.at(-1).forBank, true);

  const annual = '/api/failure-bank/current-year';
  await request('GET', '', annual);
  assert.deepEqual([...queries.at(-1).allowedPlantIds], [2, 3]);
  assert.equal((await request('GET', '/event/2', annual)).canEdit, false);
  await assert.rejects(request('PUT', '/event/2', annual), { statusCode: 403 });
  await assert.rejects(request('GET', '/event/1', annual), { statusCode: 403 });
  assert.equal((await request('GET', '/event/3', annual)).canEdit, true);
  await request('PUT', '/event/3', annual);
  assert.deepEqual(saves.at(-1), [3]);

  const bankApi = '/api/failure-bank';
  assert.equal((await request('GET', '/event/2', bankApi)).canEdit, false);
  await assert.rejects(request('PUT', '/event/2', bankApi), { statusCode: 403 });
  assert.equal((await request('GET', '/event/3', bankApi)).canEdit, true);
  await request('PUT', '/event/3', bankApi);
  assert.deepEqual(saves.at(-1), [3]);
});

test('API de eventos autoriza a classificação pela UHE do evento e reflete mudanças de perfil', async () => {
  const grant = (plantId, permission) => ({ application: 'ENGENHARIA', module: 'ANALISE_FALHAS', plantId, permission });
  const permissions = [grant(1, 'VISUALIZAR'), grant(2, 'VISUALIZAR'), grant(2, 'EDITAR')];
  const access = loadModule('backend/services/authorizationService.js', () => ({
    listUserPermissions: async () => permissions,
    getRecordPlant: async (kind, id) => {
      assert.equal(kind, 'outage');
      return Number(id);
    }
  }));
  const payload = { SISTEMA_ID: 7 };
  const saves = [];
  const dependencies = {
    '../services/authorizationService': access,
    '../repositories/failureAnalysisRepository': {
      getFailureEventDetail: async (id) => ({ item: { plantId: Number(id) } })
    },
    '../repositories/forcedOutageEditRepository': {
      saveForcedOutage: async (id, data, plants) => {
        saves.push({ id, data, plants: [...plants] });
        return { id };
      }
    },
    './dashboardRequest': { readJsonBody: async () => payload },
    '../services/readCache': { executiveCache: { clear() {} } }
  };
  const { handleApiRequest } = loadModule('backend/controllers/dashboardController.js', (name) => dependencies[name] || {});
  async function request(method, eventId) {
    const url = new URL(`http://localhost/api/failure-analysis/event/${eventId}`);
    let result;
    await handleApiRequest({ method, auth: { id: '42' } }, {}, url, (_response, status, body) => {
      assert.equal(status, 200);
      result = body;
    });
    return result;
  }

  assert.equal((await request('GET', 1)).canEdit, false);
  assert.equal((await request('GET', 2)).canEdit, true);
  await assert.rejects(request('GET', 3), { statusCode: 403 });
  await assert.rejects(request('PUT', 1), { statusCode: 403 });
  assert.equal((await request('PUT', 2)).item.id, '2');

  permissions.pop();
  assert.equal((await request('GET', 2)).canEdit, false);
  await assert.rejects(request('PUT', 2), { statusCode: 403 });
  assert.deepEqual(saves, [{ id: '2', data: payload, plants: [2] }]);
});

test('failureAnalysisRepository.parseFilters valida períodos, escopos e IDs', () => {
  const def = parseFilters({});
  assert.equal(def.period, '60m');
  assert.equal(def.scope, 'intempestivas');
  assert.equal(def.countedCTG, 1);
  assert.equal(def.granularity, 'month');

  const current = parseFilters({ period: 'current-year' });
  assert.equal(current.period, 'current-year');
  assert.equal(current.startDate.toISOString().slice(5, 10), '01-01');
  assert.equal(current.startDate.getUTCFullYear(), current.goalYear);

  const all = parseFilters({ period: 'all', scope: 'ctg', plant: '2', unit: '45' });
  assert.equal(all.period, 'all');
  assert.equal(all.scope, 'ctg');
  assert.equal(all.plantId, 2);
  assert.equal(all.unitId, 45);
  assert.equal(all.granularity, 'quarter');

  assert.equal(parseFilters({ countedCTG: '0' }).countedCTG, 0);
  assert.equal(parseFilters({ countedCTG: 'all' }).countedCTG, null);
  assert.equal(parseFilters({ forBank: true }).countedCTG, null);
  assert.equal(parseFilters({ forBank: true, scope: 'ctg' }).countedCTG, 1);
  assert.throws(() => parseFilters({ countedCTG: 'invalid' }), { statusCode: 400 });
  assert.throws(() => parseFilters({ period: '2010' }), { statusCode: 400 });
  assert.throws(() => parseFilters({ period: 'invalid' }), { statusCode: 400 });
  assert.throws(() => parseFilters({ scope: 'drop_table' }), { statusCode: 400 });
  assert.throws(() => parseFilters({ plant: '-5' }), { statusCode: 400 });
});

test('Análise de Falhas agrega eventos pelo filtro CTG e calcula AjI apenas para Ilha Solteira e Jupiá', async () => {
  const jupPlant = { plantId: 1, shortName: 'Jupiá', acronym: 'JUP', powerMw: 1551.2, nrUgs: 14 };
  const canoasPlant = { plantId: 2, shortName: 'Canoas I', acronym: 'CAN1', powerMw: 82.5, nrUgs: 3 };
  const units = [
    { plantId: 1, unitId: 11, unitName: 'UG-01', powerMw: 110.8 },
    { plantId: 2, unitId: 21, unitName: 'UG-01', powerMw: 27.5 }
  ];
  const candidate = { plantId: 1, unitId: 11, started: '2026-02-02T09:00:00Z', state: 'DAU', origin: 'GUM' };
  const events = [
    { ...candidate, sagerId: 1, durationHours: 2, countedCTG: true, systemName: 'Turbina' },
    { ...candidate, sagerId: 2, durationHours: 10, countedCTG: false, systemName: 'Gerador' },
    { ...candidate, sagerId: 3, durationHours: 15, countedCTG: null }
  ];
  const queries = [];
  const cached = new Map();
  function request() {
    const inputs = new Map();
    return {
      input(name, _type, value) { inputs.set(name, value); return this; },
      async query(sqlText) {
        const ctg = inputs.get('countedCTG');
        assert.match(sqlText, /AND \(@countedCTG IS NULL OR F\.CONTABILIZADO_CTG = @countedCTG\s+OR \(@countedCTG = 0 AND F\.CONTABILIZADO_CTG IS NULL\)\)/);
        queries.push(ctg);
        const filtered = ctg === null ? events : events.filter(event => Number(Boolean(event.countedCTG)) === ctg);
        return { recordsets: [[jupPlant, canoasPlant], units, [], filtered] };
      }
    };
  }
  const ajiCycles = finEngine.ensureAjiCyclesToConcessionEnd(finEngine.AJI_REFERENCE_BASE_CYCLES);
  const dependencies = {
    '../config/database': {
      sql: { NVarChar() {}, VarChar() {} },
      getPool: async () => ({ request })
    },
    '../services/onsCatalog': {
      resolveCtgOnsMeta: ({ sigla, name }) => {
        if (sigla === 'JUP' || /Jupi/i.test(name || '')) return { cod_ceg: finEngine.AJI_JUP_CEG };
        if (sigla === 'CAN1' || /Canoas/i.test(name || '')) return { cod_ceg: 'UHE.PH.SP.000647-5.01' };
        return null;
      }
    },
    './fidFinancialRepository': {
      getFinancialSnapshot: async () => ({
        migrated: true,
        data_revision: 'TEST',
        fim_concessao_ano: 2047,
        ipca_historico_anual: finEngine.DEFAULT_HISTORICAL_IPCA_RATE,
        aji_ciclos: ajiCycles
      })
    },
    '../../public/js/fid-financial-engine.mjs': finEngine,
    '../services/readCache': { executiveCache: { get(key, load) {
      if (!cached.has(key)) cached.set(key, load());
      return cached.get(key);
    } } }
  };
  const { getFailureAnalysisData } = loadModule('backend/repositories/failureAnalysisRepository.js', name => dependencies[name] || {});
  for (const scope of ['all_forced', 'intempestivas', 'gum', 'ctg']) {
    const analysis = await getFailureAnalysisData({ period: 'all', scope });
    assert.equal(queries.at(-1), 1);
    assert.equal(analysis.kpis.totalFailures, 1);
    assert.equal(analysis.kpis.eventDurationHours, 2);
    assert.equal(analysis.kpis.energyNotAvailableMwh, 222);
    assert.equal(analysis.kpis.hasAjiEligiblePlants, true);
    assert.ok(analysis.kpis.ajiFinancialImpactBrl < 0);
    assert.deepEqual(Array.from(analysis.pareto.byFailures, row => row.name), ['Turbina']);
  }

  for (const scope of ['intempestivas', 'ctg']) {
    const withoutCtg = await getFailureAnalysisData({ period: 'all', scope, countedCTG: '0' });
    assert.equal(queries.at(-1), 0);
    assert.equal(withoutCtg.kpis.totalFailures, 2);
    assert.equal(withoutCtg.kpis.eventDurationHours, 25);
    assert.equal(withoutCtg.kpis.countedCtgEvents, 0);
    assert.deepEqual(Array.from(withoutCtg.pareto.byFailures, row => row.name), ['Gerador']);

    const both = await getFailureAnalysisData({ period: 'all', scope, countedCTG: 'all' });
    assert.equal(queries.at(-1), null);
    assert.equal(both.kpis.totalFailures, 3);
    assert.equal(both.kpis.eventDurationHours, 27);
    assert.equal(both.kpis.countedCtgEvents, 1);
  }

  // Filtrando apenas usina não elegível (Canoas I) -> sem card AjI (hasAjiEligiblePlants = false, ajiFinancialImpactBrl = null)
  const canoasOnly = await getFailureAnalysisData({ period: 'all', scope: 'intempestivas', plant: '2' });
  assert.equal(canoasOnly.kpis.hasAjiEligiblePlants, false);
  assert.equal(canoasOnly.kpis.ajiFinancialImpactBrl, null);

  const bank = await getFailureAnalysisData({ period: 'all', scope: 'all_forced', forBank: true });
  assert.equal(queries.at(-1), null);
  assert.deepEqual(Array.from(bank.events, event => event.countedCTG), [true, false, false]);
  assert.equal(bank.events[0].ajiEligible, true);
  assert.ok(bank.events[0].ajiImpactBrl < 0);
});

test('failure-analysis.html, sidebar e auth-session seguem CSP, ícones locais e restrição owner-only', () => {
  const html = fs.readFileSync(path.join(root, 'public/failure-analysis.html'), 'utf8');
  const bank = fs.readFileSync(path.join(root, 'public/failure-bank.html'), 'utf8');
  assert.doesNotMatch(html, /id="(?:events-panel|fa-edit-dialog)"/);
  assert.match(html, /<option value="intempestivas" selected>/);
  assert.match(html, /<select id="fa-ctg"[^>]*>\s*<option value="1" selected>Sim<\/option>\s*<option value="0">Não<\/option>\s*<option value="all">Ambos<\/option>/);
  assert.match(bank, /id="events-body"/);
  assert.equal((bank.match(/<tbody\b/g) || []).length, 1);
  const titleBar = bank.match(/<header[^>]+>[\s\S]+?<\/header>/)[0];
  const columnHeaders = bank.match(/<thead>[\s\S]+?<\/thead>/)[0];
  assert.doesNotMatch(columnHeaders, /<select\b/);
  assert.equal((columnHeaders.match(/data-column-filter/g) || []).length, 7);
  assert.match(bank, /id="bank-column-filter" popover/);
  for (const id of ['fa-plant', 'fa-unit', 'fa-event-type', 'fa-system', 'fa-defect-type', 'fa-counted-ctg', 'fa-validated']) {
    assert.ok(columnHeaders.includes(`id="${id}"`));
    assert.ok(!titleBar.includes(`id="${id}"`));
  }
  for (const id of ['fa-period', 'fa-scope', 'fa-complex', 'fa-classification', 'events-search']) {
    assert.ok(titleBar.includes(`id="${id}"`));
  }
  assert.match(bank, /<option value="current-year">/);
  assert.match(bank, /id="fa-edit-dialog"/);
  const sidebar = fs.readFileSync(path.join(root, 'public/js/sidebar.mjs'), 'utf8');
  const authSession = fs.readFileSync(path.join(root, 'public/js/auth-session.js'), 'utf8');
  const icons = new Set(
    fs.readdirSync(path.join(root, 'public/assets/icons'))
      .filter((f) => f.endsWith('.svg'))
      .map((f) => f.replace(/\.svg$/, ''))
  );

  assert.ok(html.includes('data-ctg-sidebar'), 'HTML deve montar a sidebar compartilhada');
  assert.ok(html.includes('/js/sidebar.mjs'), 'HTML deve carregar sidebar.mjs');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'HTML não deve conter script inline (CSP)');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'HTML não deve conter handlers inline (CSP)');

  for (const m of (html + bank).matchAll(/data-local-icon="([^"]+)"/g)) {
    assert.ok(icons.has(m[1]), `Ícone local inexistente no HTML: ${m[1]}`);
  }

  assert.ok(
    sidebar.includes('href="/failure-analysis.html" data-access-application="ENGENHARIA" data-access-module="ANALISE_FALHAS"'),
    'Link da sidebar deve estar vinculado ao módulo RBAC ENGENHARIA/ANALISE_FALHAS'
  );
  assert.ok(
    authSession.includes('/failure-analysis.html') && authSession.includes("'ANALISE_FALHAS'"),
    'auth-session.js deve controlar visibilidade de Análise de Falhas via ENGENHARIA/ANALISE_FALHAS'
  );

  assert.ok(html.includes('id="kpi-aji-card"'), 'HTML de Análise de Falhas deve conter o card exclusivo de AjI');
  assert.doesNotMatch(html, /\bPLD\b|\bCCEE\b/, 'HTML de Análise de Falhas não deve referenciar PLD ou CCEE');
  assert.ok(bank.includes('Impacto AjI'), 'Banco de Falhas deve exibir a coluna Impacto AjI');

  assert.match(sidebar, /href="\/failure-bank\.html" data-access-application="ENGENHARIA" data-access-module="BANCO_FALHAS"/);
  const upSql = fs.readFileSync(path.join(root, 'backend/migrations/027_add_failure_analysis_access.up.sql'), 'utf8');
  const downSql = fs.readFileSync(path.join(root, 'backend/migrations/027_add_failure_analysis_access.down.sql'), 'utf8');
  assert.ok(upSql.includes("'ANALISE_FALHAS'") && upSql.includes("N'Análise de Falhas'"));
  assert.ok(upSql.includes("'VISUALIZAR'") && upSql.includes("'EDITAR'") && upSql.includes("'SINCRONIZAR_MERCADO'"));
  assert.ok(downSql.includes("'ANALISE_FALHAS'"));
});

test('suggestFailureClassification sugere sistema, equipamento e causa raiz por origem GMT e palavras-chave', () => {
  const catalogs = {
    systems: [
      { id: 1, name: 'Informação Não Disponível' },
      { id: 2, name: 'Turbina Hidraulica' },
      { id: 3, name: 'Regulador de Tensão' },
      { id: 4, name: 'Sistema de Mancais' }
    ],
    equipment: [
      { id: 10, name: 'Grades' },
      { id: 11, name: 'Mancal de Escora' }
    ],
    failureModes: [
      { id: 20, name: 'Obstrução plantas aquáticas' }
    ],
    causes: [
      { id: 30, name: 'Plantas aquáticas' }
    ]
  };

  const gmt = suggestFailureClassification({ origin: 'GMT', sagerComments: 'Limpeza de grade', catalogs });
  assert.equal(gmt.systemId, 2);
  assert.equal(gmt.equipmentId, 10);
  assert.equal(gmt.failureModeId, 20);
  assert.equal(gmt.rootCauseTypeId, 30);
  assert.equal(gmt.confidence, 'alta');

  const mancal = suggestFailureClassification({
    origin: 'GUM',
    sagerComments: 'Temperatura elevada no mancal de escora durante operação',
    catalogs
  });
  assert.equal(mancal.systemId, 4);
  assert.equal(mancal.equipmentId, 11);
});

test('calculateAjiIndexDeltaImpact calcula impacto financeiro da falha por ΔID × GAG atualizado somente para ILS e JUP', () => {
  const gagIls2026 = 464379322.27;
  // Queda de 0,05 p.p. (-0,0005) no ID com GAG 2026/27 de Ilha Solteira
  const impactIls = finEngine.calculateAjiIndexDeltaImpact({
    cod_ceg: finEngine.AJI_ILS_CEG,
    delta_id: -0.0005,
    gag_brl_ano: gagIls2026,
    fator_precisao: 'FULL'
  });
  assert.equal(impactIls, -232189.66);

  // Jupiá elegível
  const impactJup = finEngine.calculateAjiIndexDeltaImpact({
    cod_ceg: finEngine.AJI_JUP_CEG,
    delta_id: -0.001,
    gag_brl_ano: 200679978.84,
    fator_precisao: 'FULL'
  });
  assert.equal(impactJup, -200679.98);

  // Qualquer outra usina (ex: Canoas I) retorna null
  const impactOther = finEngine.calculateAjiIndexDeltaImpact({
    cod_ceg: 'UHE.PH.SP.000647-5.01',
    delta_id: -0.001,
    gag_brl_ano: 200000000,
    fator_precisao: 'FULL'
  });
  assert.equal(impactOther, null);
});
