'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function loadPlantDashboardWithMocks({ recordsets, officialMetric = null, companyId = null, companyFid = null } = {}) {
  const dbPath = require.resolve('../backend/config/database');
  const officialPath = require.resolve('../backend/services/officialKpiService');
  const repoPath = require.resolve('../backend/repositories/plantDashboardRepository');

  const prevDb = require.cache[dbPath];
  const prevOfficial = require.cache[officialPath];
  const prevRepo = require.cache[repoPath];
  let capturedSql = '';

  const mockPool = {
    request() {
      return {
        input() { return this; },
        async query(statement) {
          capturedSql = statement;
          return { recordsets };
        }
      };
    }
  };

  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: { sql: { Int: 'Int', Date: 'Date' }, getPool: async () => mockPool }
  };

  require.cache[officialPath] = {
    id: officialPath,
    filename: officialPath,
    loaded: true,
    exports: {
      formatYm: (y, m) => `${y}-${String(m).padStart(2, '0')}`,
      getOfficialMonthlyKpis: async () => (officialMetric ? { mesBase: '2026-11', byPlantMonth: new Map() } : null),
      getOfficialPlantMetric: () => officialMetric,
      computeOfficialWeightedMetric: (_off, _plants, _ym, field) => (field === 'fid_bruto' ? companyFid : companyId)
    }
  };

  delete require.cache[repoPath];
  const { getPlantDashboard } = require(repoPath);

  const restore = () => {
    if (prevDb) require.cache[dbPath] = prevDb; else delete require.cache[dbPath];
    if (prevOfficial) require.cache[officialPath] = prevOfficial; else delete require.cache[officialPath];
    if (prevRepo) require.cache[repoPath] = prevRepo; else delete require.cache[repoPath];
  };

  return { getPlantDashboard, getCapturedSql: () => capturedSql, restore };
}

test('Visão por Usina alinha ID/FID/TEIP/TEIFa (60m), evita dupla conversão percentual e normaliza placeholders', async () => {
  const recordsets = [
    [{ availability: 0.9491, scheduledUnavailability: 0.0428, forcedUnavailability: 0.0084, teip: 0.0358, teifa: 0.0088, availabilityIndex: 0.9557, fid: 1.0086 }],
    [
      {
        monthDate: new Date('2026-11-01T00:00:00Z'),
        plantValue: 95.62, targetValue: 95.17, target80Value: 94.94, target120Value: 95.49, companyValue: 96.04,
        fidPlantValue: 1.0091, fidTargetValue: 1.0097, fidTarget80Value: 1.0068, fidTarget120Value: 1.0112, fidCompanyValue: 1.021
      },
      {
        monthDate: new Date('2026-12-01T00:00:00Z'),
        plantValue: 95.57, targetValue: 95.17, target80Value: 94.94, target120Value: 95.49, companyValue: 96.04,
        fidPlantValue: 1.0086, fidTargetValue: 1.0097, fidTarget80Value: 1.0068, fidTarget120Value: 1.0112, fidCompanyValue: 1.021
      }
    ],
    [{ currentCount: 1, previousCount: 6, currentHours: 48.92, previousHours: 399.0 }],
    [{ name: 'Informação Não Disponível', value: 1, hours: 48.92 }],
    [{ name: 'Informação Não Disponível', value: 1, hours: 48.92 }],
    [
      {
        unitId: 1, unitName: 'UG-01', power: 176, production: 1, modernized: true, horimeter: 3568,
        availability: 96.0, teifaNum: 176 * 8, teifaDen: 176 * 1000, teipNum: 176 * 40, teipDen: 176 * 1000,
        sagerForcedHours: 8, sagerScheduledHours: 40, operatingHours: 5000,
        outages: 1, outageHours: 48.92, mtbf: 5000, mttr: 48.92,
        currentState: 'LIG',
        nextStop: new Date('2027-06-14T00:00:00Z'), nextStopEnd: new Date('2027-06-23T00:00:00Z'),
        nextStopType: 'MPAIE', nextStopStatus: 'Reprogramado', nextStopDescription: 'Inspeção 4000h'
      },
      {
        unitId: 2, unitName: 'UG-02', power: 176, production: 1, modernized: false, horimeter: 421040,
        availability: 99.0, teifaNum: 0, teifaDen: 176 * 1000, teipNum: 0, teipDen: 176 * 1000,
        sagerForcedHours: 0, sagerScheduledHours: 0, operatingHours: 4000,
        outages: 0, outageHours: 0, mtbf: null, mttr: null,
        currentState: 'LCS',
        nextStop: new Date('2027-02-15T00:00:00Z'), nextStopEnd: new Date('2027-02-19T00:00:00Z'),
        nextStopType: 'MPP0', nextStopStatus: 'Planejado', nextStopDescription: 'MPP0 programada'
      }
    ],
    [{ currentScheduled: 30, previousScheduled: 19, totalYearScheduled: 30, executedScheduled: 13, runningScheduled: 1 }],
    [],
    [{ lastModernization: 2026 }],
    [{ lastUpdate: new Date('2026-12-13T20:39:00Z') }],
    [{ id: 2, weight: 3444 }],
    [{ goal80: 94.94, goal100: 95.17, goal120: 95.49, fidGoal80: 1.0068, fidGoal100: 1.0097, fidGoal120: 1.0112 }],
    [{ totalOpen: 339, criticalOpen: 193, critEletr: 82, critMec: 111 }]
  ];

  const harness = loadPlantDashboardWithMocks({
    recordsets,
    officialMetric: {
      id_verificado: 0.9557737,
      fid_bruto: 1.008615,
      teifa: 0.008784,
      teip: 0.035756,
      id_referencia: 0.94761
    },
    companyId: 0.9604,
    companyFid: 1.021
  });

  try {
    const dash = await harness.getPlantDashboard(
      { id: 2, prefix: 'UHE', shortName: 'Ilha Solteira', installedPower: 3444, generatingUnits: 20, turbineModel: 'Francis' },
      '2026-12-18'
    );

    const kpiById = new Map(dash.kpis.map((k) => [k.id, k]));
    assert.equal(kpiById.get('id-60m').value, '95,58%');
    assert.equal(kpiById.get('id-60m').tone, 'green');
    assert.equal(kpiById.get('fid-60m').value, '1,0086');
    assert.equal(kpiById.get('teip').value, '3,58%');
    assert.equal(kpiById.get('teifa').value, '0,88%');
    assert.equal(kpiById.get('teifa').sub, 'SAGER YTD: 0,40%');
    assert.equal(kpiById.get('mtbf').value, '9.000');
    assert.equal(kpiById.get('scheduled-maint').value, '30');
    assert.match(kpiById.get('scheduled-maint').sub, /13 executadas/);

    // LCS conta como sincronizada e disponível
    const opById = new Map(dash.operational.map((o) => [o.id, o]));
    assert.equal(opById.get('sync-units').value, '2 / 2');
    assert.equal(opById.get('available-power').value, '352,00 MW');
    assert.equal(opById.get('open-risks').value, '193');

    // Placeholders normalizados
    assert.equal(dash.outages.systems[0].name, 'Não classificado');
    assert.equal(dash.outages.causes[0].name, 'Não classificado');

    // SQL exclui HDF/HEDF da próxima parada e usa HS SAGER
    const sqlText = harness.getCapturedSql();
    assert.match(sqlText, /NOT IN \('HDF', 'HEDF'\)/);
    assert.match(sqlText, /SUM\(ISNULL\(S\.HS, 0\)\)/);

    // Próxima parada inclui metadados para tooltip Gantt
    assert.equal(dash.generators[0].nextStop, '14/06/2027');
    assert.equal(dash.generators[0].nextStopMeta.type, 'MPAIE');
    assert.equal(dash.generators[0].horimeter, '3.568');

    // Integração PI System em tempo real (mesma fonte de Fator Utilização UGs)
    const dashPi = await harness.getPlantDashboard(
      { id: 2, prefix: 'UHE', shortName: 'Ilha Solteira', installedPower: 3444, generatingUnits: 20, turbineModel: 'Francis' },
      null,
      {
        realtimeProvider: async () => ({
          connection: 'live',
          coveredUntil: 1797596197,
          refreshedAt: '2026-12-18T12:16:37.000Z',
          byUnitId: new Map([
            [1, { unitId: 1, status: 'operacao', raw: 'COMPENSADOR', horimeter: 3262, factor: 0.58 }],
            [2, { unitId: 2, status: 'parada', raw: 'PARADO', horimeter: 421040, factor: 0.996 }]
          ])
        })
      }
    );
    const piOpById = new Map(dashPi.operational.map((o) => [o.id, o]));
    assert.equal(piOpById.get('sync-units').label, 'Unidades em Operação (PI)');
    assert.equal(piOpById.get('sync-units').value, '1 / 2');
    assert.equal(piOpById.get('available-power').value, '176,00 MW');
    assert.equal(piOpById.get('stopped-units').value, '1 / 2');
    assert.equal(dashPi.generators[0].status, 'Compensador (PI)');
    assert.equal(dashPi.generators[0].horimeter, '3.262');
    assert.equal(dashPi.generators[1].status, 'Parada');
  } finally {
    harness.restore();
  }
});

test('Visão por Usina utiliza padrão visual de layout e tooltips do Gráfico de Gantt', () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/uhe.html'), 'utf8');
  const chartsJs = fs.readFileSync(path.join(__dirname, '../public/js/charts.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');

  assert.match(html, /\/css\/planning\.css/);
  assert.match(html, /class="planning-body uhe-body"/);
  assert.match(html, /class="planning-header uhe-header"/);
  assert.match(html, /class="planning-panel /);
  assert.match(chartsJs, /class="cascade-tip"/);
  assert.match(chartsJs, /class="gantt-tip-head"/);
  assert.match(chartsJs, /class="gantt-tip-hours"/);
  assert.match(chartsJs, /class="gantt-tip-grid"/);
  assert.match(appJs, /bindScrollableGanttTooltip/);
  assert.match(appJs, /class="gantt-tip-head"/);
});
