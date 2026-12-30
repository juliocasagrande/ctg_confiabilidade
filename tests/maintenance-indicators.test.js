const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  classifyOrderType,
  normalizeTeamGroup,
  normalizeEquipmentGroup,
  classifyBacklogStage,
  aggregateMpps,
  getAgingBucketIndex
} = require('../backend/repositories/maintenanceIndicatorsRepository');
const { PAGE_APPLICATIONS } = require('../backend/services/authorizationService');

test('aggregateMpps contabiliza Programadas, Executadas e Em andamento por MPP0, MPP1 e MPP2 excluindo Cancelado', () => {
  const result = aggregateMpps([
    { planId: 1, plantId: 1, plantName: 'Jupiá', plantAcronym: 'JUP', unitName: 'UG-01', type: 'MPP0', description: 'MPP0 UG01', status: 'Executado', startDate: '2026-02-01', endDate: '2026-02-10', durationDays: 10 },
    { planId: 2, plantId: 1, plantName: 'Jupiá', plantAcronym: 'JUP', unitName: 'UG-02', type: 'MPP0', description: 'MPP0 UG02', status: 'Em andamento', startDate: '2026-03-01', endDate: '2026-03-12', durationDays: 12 },
    { planId: 3, plantId: 2, plantName: 'Ilha Solteira', plantAcronym: 'ILS', unitName: 'UG-03', type: 'MPP1', description: 'MPP1 UG03', status: 'Programado', startDate: '2026-06-01', endDate: '2026-06-20', durationDays: 20 },
    { planId: 4, plantId: 2, plantName: 'Ilha Solteira', plantAcronym: 'ILS', unitName: 'UG-04', type: 'MPP1', description: 'MPP1 UG04', status: 'Cancelado', startDate: '2026-07-01', endDate: '2026-07-15', durationDays: 15 },
    { planId: 5, plantId: 7, plantName: 'Chavantes', plantAcronym: 'CHV', unitName: 'UG-01', type: 'MPP2', description: 'MPP2 UG01', status: 'Executado', startDate: '2026-04-01', endDate: '2026-05-01', baselineStartDate: '2026-03-01', baselineEndDate: '2026-03-31', durationDays: 31, fromBaseline: true }
  ]);

  assert.equal(result.summary.programmed, 4);
  assert.equal(result.summary.executed, 2);
  assert.equal(result.summary.inProgress, 1);
  assert.equal(result.summary.pending, 1);
  assert.equal(result.summary.canceled, 1);
  assert.equal(result.summary.executionRatePct, 50);
  assert.equal(result.summary.usesBaseline, true);

  const byType = Object.fromEntries(result.byType.map((t) => [t.type, t]));
  assert.deepEqual(
    { p: byType.MPP0.programmed, e: byType.MPP0.executed, a: byType.MPP0.inProgress },
    { p: 2, e: 1, a: 1 }
  );
  assert.deepEqual(
    { p: byType.MPP1.programmed, e: byType.MPP1.executed, a: byType.MPP1.inProgress, c: byType.MPP1.canceled },
    { p: 1, e: 0, a: 0, c: 1 }
  );
  assert.deepEqual(
    { p: byType.MPP2.programmed, e: byType.MPP2.executed, a: byType.MPP2.inProgress },
    { p: 1, e: 1, a: 0 }
  );
  // Ordenação coloca "Em andamento" primeiro na lista detalhada
  assert.equal(result.items[0].status, 'Em andamento');
});

test('classifyOrderType, normalizeTeamGroup, normalizeEquipmentGroup e backlog helpers classificam códigos SAP', () => {
  assert.deepEqual(classifyOrderType('HPPA'), { key: 'preventiva', label: 'Preventiva', group: 'proactive' });
  assert.deepEqual(classifyOrderType('HPDA'), { key: 'preditiva', label: 'Preditiva', group: 'proactive' });
  assert.deepEqual(classifyOrderType('HPMA'), { key: 'melhoria', label: 'Melhoria', group: 'proactive' });
  assert.deepEqual(classifyOrderType('HCPA'), { key: 'corretiva_programada', label: 'Corret. programada', group: 'corrective' });
  assert.deepEqual(classifyOrderType('HCIA'), { key: 'corretiva_imediata', label: 'Corret. imediata', group: 'corrective' });
  assert.deepEqual(classifyOrderType('HADA'), { key: 'administrativo', label: 'Administrativo', group: 'admin' });

  assert.equal(normalizeTeamGroup('Manutenção Elétrica'), 'Manutenção Eletroeletrônica');
  assert.equal(normalizeTeamGroup('Manutenção Eletrônica'), 'Manutenção Eletroeletrônica');
  assert.equal(normalizeTeamGroup('Manutenção Mecânica'), 'Manutenção Mecânica');
  assert.equal(normalizeTeamGroup('Mantenedores'), 'Mantenedores');
  assert.equal(normalizeTeamGroup('Civil'), 'Outros');

  assert.equal(normalizeEquipmentGroup('Geração'), 'Unid. Geradora');
  assert.equal(normalizeEquipmentGroup('Máquina'), 'Unid. Geradora');
  assert.equal(normalizeEquipmentGroup('Auxiliares'), 'Auxiliares');
  assert.equal(normalizeEquipmentGroup('BOP'), 'Auxiliares');
  assert.equal(normalizeEquipmentGroup('Subestação'), 'Subestação');

  assert.equal(classifyBacklogStage('EXEC PMRS'), 'pronto');
  assert.equal(classifyBacklogStage('PROG'), 'planejado');
  assert.equal(classifyBacklogStage('RPRG'), 'planejado');
  assert.equal(classifyBacklogStage('PLAN'), 'planejavel');

  assert.equal(getAgingBucketIndex(15), 0);
  assert.equal(getAgingBucketIndex(45), 1);
  assert.equal(getAgingBucketIndex(80), 2);
  assert.equal(getAgingBucketIndex(110), 3);
  assert.equal(getAgingBucketIndex(250), 4);
  assert.equal(getAgingBucketIndex(400), 5);
});

test('páginas Indicadores e Backlog de Manutenção estão registradas em RBAC, sidebar e contêm estrutura completa', () => {
  assert.deepEqual({ ...PAGE_APPLICATIONS['/maintenance-indicators.html'] }, { application: 'ENGENHARIA', module: 'MANUTENCAO_INDICADORES' });
  assert.deepEqual({ ...PAGE_APPLICATIONS['/maintenance-backlog.html'] }, { application: 'ENGENHARIA', module: 'MANUTENCAO_BACKLOG' });

  const sidebar = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'sidebar.mjs'), 'utf8');
  assert.match(sidebar, /id="maintenance-menu-toggle"[\s\S]*<span>Manutenção<\/span>/);
  assert.match(sidebar, /href="\/planning\.html"[\s\S]*<span>Cronograma<\/span>/);
  assert.match(sidebar, /href="\/maintenance-indicators\.html"[\s\S]*<span>Indicadores<\/span>/);
  assert.match(sidebar, /href="\/maintenance-backlog\.html"[\s\S]*<span>Backlog<\/span>/);

  const indicatorsHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'maintenance-indicators.html'), 'utf8');
  assert.match(indicatorsHtml, /data-mi-view="indicators"/);
  assert.match(indicatorsHtml, /id="mi-mpp-gauge"/);
  assert.match(indicatorsHtml, /id="mi-mpp-types-grid"/);
  assert.match(indicatorsHtml, /id="mi-orders-type-chart"/);
  assert.doesNotMatch(indicatorsHtml, /id="mi-tabs"/);
  assert.doesNotMatch(indicatorsHtml, /id="mi-backlog-panel"/);

  const backlogHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'maintenance-backlog.html'), 'utf8');
  assert.match(backlogHtml, /data-mi-view="backlog"/);
  assert.match(backlogHtml, /id="mi-bl-stage-chart"/);
  assert.match(backlogHtml, /id="mi-bl-monthly-chart"/);
  assert.match(backlogHtml, /id="mi-bl-aging-chart"/);
  assert.match(backlogHtml, /id="mi-bl-tbody"/);
  assert.doesNotMatch(backlogHtml, /id="mi-tabs"/);
  assert.doesNotMatch(backlogHtml, /id="mi-indicators-panel"/);
});

test('combina polos e UHEs autorizadas e agrega os meses de todos os anos do período', async (t) => {
  const database = require('../backend/config/database');
  const { executiveCache } = require('../backend/services/readCache');
  const repositoryPath = require.resolve('../backend/repositories/maintenanceIndicatorsRepository');
  const originalModule = require.cache[repositoryPath];
  const requests = [];
  const catalog = [
    { id: 1, shortName: 'A', complexName: 'Leste' },
    { id: 2, shortName: 'B', complexName: 'Oeste' },
    { id: 3, shortName: 'C', complexName: 'Norte' },
    { id: 4, shortName: 'D', complexName: 'Leste' }
  ];
  const sqlRequests = {
    request() {
      const params = {};
      return {
        input(name, type, value) {
          params[name] = value;
          return this;
        },
        async query(statement) {
          if (!params.plantIdsJson) {
            return { recordsets: [catalog, [{ yr: 2024 }, { yr: 2025 }, { yr: 2027 }], [{ maxConfDate: '2026-12-15' }]] };
          }
          requests.push(params);
          assert.match(statement, /vPLAN_MANUTENCAO_UGS_BASELINE/);
          assert.match(statement, /P\.INICIO < @yearEnd AND P\.TERMINO >= @yearStart/);
          assert.match(statement, /H\.DATA_FIM_EXEC >= @yearStart AND H\.DATA_FIM_EXEC < @yearEnd/);
          assert.match(statement, /O\.DATA_CRIACAO >= @yearStart AND O\.DATA_CRIACAO < @yearEnd/);
          assert.match(statement, /N\.DATA_CRIACAO >= @yearStart AND N\.DATA_CRIACAO < @yearEnd/);
          assert.match(statement, /O\.DATA_CRIACAO < @backlogEnd/);
          return { recordsets: [
            [{ plantId: 1, type: 'MPP0', status: 'Executado', startDate: '2024-12-30', endDate: '2025-01-04' }],
            [
              { plantId: 1, orderType: 'HPPA', execYear: 2024, execMonth: 1, confirmedHours: 10 },
              { plantId: 2, orderType: 'HCIA', execYear: 2025, execMonth: 1, confirmedHours: 30 }
            ],
            [],
            [],
            [
              { ordem: '1', plantId: 1, orderType: 'HPPA', createdAt: '2023-12-01', plannedHours: 10 },
              { ordem: '2', plantId: 2, orderType: 'HCIA', createdAt: '2025-01-15', plannedHours: 20 }
            ]
          ] };
        }
      };
    }
  };
  const getPool = t.mock.method(database, 'getPool', async () => sqlRequests);
  executiveCache.clear();
  t.after(() => executiveCache.clear());
  delete require.cache[repositoryPath];
  let getMaintenanceIndicators;
  try {
    ({ getMaintenanceIndicators } = require(repositoryPath));
  } finally {
    require.cache[repositoryPath] = originalModule;
    getPool.mock.restore();
  }

  const filters = {
    complexes: ['Oeste', 'Leste'],
    plantIds: ['1', '2', '3', '4'],
    startYear: 2024,
    endYear: 2025
  };
  const data = await getMaintenanceIndicators({ ...filters, allowedPlantIds: [1, 2, 3] });
  assert.deepEqual(JSON.parse(requests[0].plantIdsJson), [1, 2]);
  assert.equal(requests[0].yearStart.toISOString(), '2024-01-01T00:00:00.000Z');
  assert.equal(requests[0].yearEnd.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.equal(requests[0].backlogEnd.toISOString(), '2026-01-01T00:00:00.000Z');
  assert.deepEqual(data.filters.plantIds, [1, 2]);
  assert.equal(data.mpps.summary.programmed, 1);
  assert.equal(data.maintenanceIndex.totalMaintenanceHours, 40);
  const { monthlyHours } = data.executionAndWorkflow;
  assert.equal(monthlyHours.length, 24);
  assert.deepEqual([monthlyHours[0].label, monthlyHours[0].proactiveHours], ['Jan/2024', 10]);
  assert.deepEqual([monthlyHours[12].label, monthlyHours[12].correctiveHours], ['Jan/2025', 30]);
  assert.equal(data.backlog.summary.totalOrders, 2);
  assert.ok(data.backlog.monthlyTrend[0].proactiveWeeks > 0);
  assert.equal(data.backlog.monthlyTrend[12].correctiveOrders, 1);

  const narrowerAccess = await getMaintenanceIndicators({ ...filters, allowedPlantIds: [1, 2] });
  assert.deepEqual(narrowerAccess.filters.plants.map((plant) => plant.id), [1, 2]);
  assert.equal(requests.length, 1);

  const defaults = await getMaintenanceIndicators({ allowedPlantIds: [] });
  assert.equal(defaults.filters.startYear, defaults.filters.currentYear);
  assert.equal(defaults.filters.endYear, defaults.filters.currentYear);
  assert.ok(defaults.filters.availableYears.includes(defaults.filters.currentYear));
});
