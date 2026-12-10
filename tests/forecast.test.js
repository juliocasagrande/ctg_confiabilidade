const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('Forecast, Simulador FID e Projeção ID Ref usam a mesma base oficial para ID e FID', async (t) => {
  const { horasMes, moverMes, projetarPlanoOficial } = await import('../public/js/fid-engine.mjs');
  const { computeHistoricalWindowMetrics, evaluatePlanPlant } = await import('../public/js/fid-plan-model.mjs');
  const { normalizarEventoSql, agregarManutencoesMensal } = require('../backend/services/onsMaintenanceEngine');
  const base = '2026-10';
  const evento = normalizarEventoSql({
    UHE: 'Ilha Solteira', UG: 'UG-01', TIPO: 'HDF', PLANO: 'Sim',
    INICIO: '2026-11-06', TERMINO: '2026-11-09', DURACAO_DIAS: 0.5,
    JORNADA_PARCIAL_JSON: JSON.stringify({
      enabled: true, weekdayStart: '08:00', weekdayEnd: '14:00', includeWeekends: false
    })
  });
  const plants = [
    { ORDEM: 1, UHE_ID: 1, UHE: 'Ilha Solteira', UHE_SIGLA: 'A', power: 100 },
    { ORDEM: 2, UHE_ID: 2, UHE: 'Jupiá', UHE_SIGLA: 'B', power: 300 }
  ];
  const usinas = plants.map(({ UHE_ID: plantId, UHE_SIGLA, UHE }) => ({
    plantId, cod_ceg: plantId === 1 ? evento.cod_ceg : UHE_SIGLA, usina: UHE, id_referencia: 0.953456789
  }));
  const mensal = usinas.flatMap(({ cod_ceg }) => Array.from({ length: 60 }, (_, index) => {
    const mes = moverMes(base, index - 59);
    return {
      cod_ceg, mes, mes_valido: true,
      numerador_teifa: 0, denominador_teifa: 100 * horasMes(mes),
      numerador_teip: 0, denominador_teip: 100 * horasMes(mes)
    };
  }));
  const dados = {
    mes_base: base, sql_conectado: true, usinas, mensal,
    horas: usinas.map(({ cod_ceg }) => ({ cod_ceg, data: base, ug: 1, potencia_ug_mw: 100 })),
    manutencoes_mensal: agregarManutencoesMensal([evento, {
      ...evento, tipo_manut: 'MOD', campo_impacto: 'HDP',
      data_inicio: '2026-11-12', data_fim: '2026-11-12', partial_schedule: null,
      horas_brutas: 24, expurgo_horas: 4, destino_expurgo: 'HRD'
    }]),
    sin_meses: ['2026-09']
  };
  assert.equal(dados.manutencoes_mensal[0].hdf_forcado, 12);
  let allowed;
  let year = 2026;
  const db = require('../backend/config/database');
  const sim = require('../backend/repositories/fidSimulatorRepository');
  t.mock.method(db, 'getPool', async () => ({
    request: () => ({
      input(name, _type, value) {
        if (name === 'allowedPlants') allowed = JSON.parse(value);
        if (name === 'year') year = value;
        return this;
      },
      async query(statement) {
        assert.match(statement, /SELECT \[ORDEM\], \[UHE_ID\], \[UHE\], \[UHE_SIGLA\]/);
        const unrestricted = allowed === null;
        const rows = plants.filter((plant) => unrestricted || allowed.includes(plant.UHE_ID))
          .map(({ ORDEM, UHE_ID, UHE, UHE_SIGLA }) => ({ ORDEM, UHE_ID, UHE, UHE_SIGLA, SET: 0.91, OUT: 0.92, NOV: 0.88, '100%': 0.79 }));
        return {
          recordsets: [
            rows.filter((row) => row.UHE_ID === 1).map((row) => ({ ...row })), rows,
            unrestricted ? ['FID', 'ID'].map((KPI) => ({ KPI, OUT: 0.93, '100%': 0.8 })) : [],
            [{ ANO: 2026 }], [{ year, currentYear: 2026, canViewCtg: unrestricted ? 1 : 0 }], plants
          ]
        };
      }
    })
  }));
  const projectionRequests = [];
  t.mock.method(sim, 'getFidSimulatorData', async ({ allowedPlantIds, includeSager, includeSin }) => {
    assert.equal(includeSager, false);
    if (includeSin) projectionRequests.push(allowedPlantIds);
    return { ...dados, usinas: dados.usinas.filter(({ plantId }) => allowedPlantIds === null || allowedPlantIds.includes(plantId)) };
  });
  const { listForecast } = require('../backend/repositories/forecastRepository');
  const { getIdRefProjectionData } = require('../backend/repositories/idRefProjectionRepository');
  const forecast = await listForecast(2026);
  const refData = await getIdRefProjectionData({ allowedPlantIds: [1] });
  assert.deepEqual(projectionRequests, [[1]]);
  assert.equal(refData.mes_base, base);
  assert.equal(refData.manutencoes_mensal, dados.manutencoes_mensal);
  const expected = usinas.map(({ cod_ceg }) => projetarPlanoOficial(dados, cod_ceg, 24).resultados[0]);
  const historical = computeHistoricalWindowMetrics(dados, usinas[0].cod_ceg, base, 95.3457 / 100);
  assert.equal(forecast.id[0].SET, 0.91);
  assert.equal(forecast.id[0].OUT, historical.id_verificado);
  assert.equal(forecast.fid[0].OUT, historical.fid_bruto);
  assert.equal(forecast.id[0]['100%'], 0.79);
  assert.deepEqual(forecast.id.map((row) => row.UHE), ['Ilha Solteira', 'Jupiá']);
  assert.deepEqual(forecast.fid.map((row) => row.UHE), ['Ilha Solteira', 'Jupiá']);
  assert.equal(forecast.fid[1].OUT, historical.fid_bruto);
  assert.equal(forecast.ctg[0].OUT, historical.fid_bruto);
  assert.equal(forecast.ctg[0]['100%'], 0.8);
  expected.forEach((row, index) => {
    assert.equal(forecast.id[index].NOV, row.id_verificado);
    assert.equal(forecast.fid[index].NOV, row.fid_bruto);
  });
  assert.equal(forecast.ctg[0].NOV, (100 * expected[0].fid_bruto + 300 * expected[1].fid_bruto) / 400);
  assert.equal(forecast.ctg[1].NOV, (100 * expected[0].id_verificado + 300 * expected[1].id_verificado) / 400);

  const yearOfProjection = await listForecast(2028);
  const { cod_ceg: codCeg } = refData.usinas[0];
  const ref24 = projetarPlanoOficial(refData, codCeg, 24).resultados.at(-1);
  const chart = evaluatePlanPlant(dados, { codCeg, year: 2028, chartEndYear: 2028, hdfMode: 'scenario_only' });
  const october = chart.monthlyMetrics[9];
  assert.equal(ref24.mes, '2028-10');
  assert.equal(yearOfProjection.id[0].OUT, ref24.id_verificado);
  assert.equal(yearOfProjection.fid[0].OUT, ref24.fid_bruto);
  assert.equal(october.id_verificado, ref24.id_verificado);
  assert.equal(october.fid_bruto, ref24.fid_bruto);

  const restricted = await listForecast(2026, [1]);
  assert.deepEqual(restricted.ctg, []);
  assert.deepEqual(restricted.id.map((row) => row.UHE_ID), [1]);
  assert.equal(restricted.fid[0].NOV, forecast.fid[0].NOV);
});

test('Forecast consolida FID, ID, HDP, HDF e Projeção Meta com expansão por UGs, plano oficial e card de gráficos', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/forecast.html'), 'utf8');
  assert.equal((html.match(/class="planning-panel ps-section-panel forecast-card"/g) || []).length, 1);
  assert.equal(html.includes('id="forecast-table-tab"'), true);
  for (const tab of [
    'data-forecast-tab="fid"',
    'data-forecast-tab="id"',
    'data-forecast-tab="hdp"',
    'data-forecast-tab="hdf"',
    'data-forecast-tab="targets"'
  ]) {
    assert.equal(html.includes(tab), true, `forecast.html deve conter ${tab}`);
  }
  assert.equal(html.includes('>FID</button>'), true);
  assert.equal(html.includes('>ID</button>'), true);
  assert.equal(html.includes('>Projeção Meta</button>'), true);
  assert.equal(html.includes('data-forecast-tab="ctg"'), false);
  for (const tableId of [
    'id="forecast-fid-table"',
    'id="forecast-id-table"',
    'id="forecast-hdp-table"',
    'id="forecast-hdf-table"',
    'id="forecast-targets-table"'
  ]) {
    assert.equal(html.includes(tableId), true, `forecast.html deve conter ${tableId}`);
  }
  for (const col of ['ID Meta 80%', 'ID Meta 100%', 'ID Meta 120%', 'FID Meta 80%', 'FID Meta 100%', 'FID Meta 120%']) {
    assert.equal(html.includes(col), true, `forecast.html deve conter coluna ${col}`);
  }
  assert.equal(html.includes('id="forecast-table-note"'), false);
  assert.equal(html.includes('<caption>'), false);
  assert.equal(html.includes('ps-hdf-memory'), false);
  assert.ok(html.indexOf('id="forecast-year"') < html.indexOf('id="forecast-table-tab"'));
  assert.ok(html.indexOf('id="forecast-table-card"') < html.indexOf('id="forecast-year"'));
  assert.equal(html.includes('id="ps-hdp-tbody"'), true);
  assert.equal(html.includes('id="ps-hdf-tbody"'), true);
  assert.equal(html.includes('id="ps-targets-tbody"'), true);
  assert.equal(html.includes('id="btn-ps-matrix-expand"'), true);
  assert.equal(html.includes('id="btn-ps-matrix-collapse"'), true);
  assert.equal(html.includes('id="btn-ps-matrix-png"'), true);
  assert.equal(html.includes('id="ps-chart-fid1"'), true);
  assert.equal(html.includes('id="ps-chart-mode"'), true);
  assert.equal(html.includes('id="ps-chart-granularity"'), true);
  assert.equal(html.includes('id="ps-chart-end-year"'), true);
  assert.equal(html.includes('id="ps-chart-labels"'), true);

  const js = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  assert.equal(js.includes("hdfMode: 'scenario_only'"), true);
  assert.doesNotMatch(js, /ps-source-mini/);

  const css = fs.readFileSync(path.resolve(__dirname, '../public/css/forecast.css'), 'utf8');
  for (const cls of ['.forecast-goal-80', '.forecast-goal-100', '.forecast-goal-120']) {
    assert.equal(css.includes(cls), true, `forecast.css deve estilizar ${cls}`);
  }
});
