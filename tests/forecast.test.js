const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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
  const manutencoes_eventos = [evento, {
    ...evento, tipo_manut: 'MOD', campo_impacto: 'HDP',
    data_inicio: '2026-11-12', data_fim: '2026-11-12', partial_schedule: null,
    horas_brutas: 24, expurgo_horas: 4, destino_expurgo: 'HRD'
  }];
  const dados = {
    mes_base: base, sql_conectado: true, usinas, mensal, manutencoes_eventos,
    horas: usinas.map(({ cod_ceg }) => ({ cod_ceg, data: base, ug: 1, potencia_ug_mw: 100 })),
    manutencoes_mensal: agregarManutencoesMensal(manutencoes_eventos),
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
        if (statement.includes('-- RS0: Usinas no escopo filtrado')) {
          return { recordsets: [plants.map((plant) => ({
            plantId: plant.UHE_ID, name: plant.UHE, acronym: plant.UHE_SIGLA
          })), [], [], []] };
        }
        assert.match(statement, /SELECT \[ORDEM\], \[UHE_ID\], \[UHE\], \[UHE_SIGLA\]/);
        const unrestricted = allowed === null;
        const rows = plants.filter((plant) => unrestricted || allowed.includes(plant.UHE_ID))
          .map(({ ORDEM, UHE_ID, UHE, UHE_SIGLA }) => ({ ORDEM, UHE_ID, UHE, UHE_SIGLA, SET: 0.91, OUT: 0.92, NOV: 0.88 }));
        return {
          recordsets: [
            rows.filter((row) => row.UHE_ID === 1).map((row) => ({ ...row })), rows,
            unrestricted ? ['FID', 'ID'].map((KPI) => ({ KPI, OUT: 0.93 })) : [],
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
  const { getPlanningCascade } = require('../backend/repositories/planningCascadeRepository');
  const forecast = await listForecast(2026);
  const cascade = await getPlanningCascade({ year: 2026 });
  const refData = await getIdRefProjectionData({ allowedPlantIds: [1] });
  assert.deepEqual(projectionRequests, [[1]]);
  assert.equal(refData.mes_base, base);
  assert.equal(refData.manutencoes_mensal, dados.manutencoes_mensal);
  const expected = usinas.map(({ cod_ceg }) => projetarPlanoOficial(dados, cod_ceg, 24).resultados[0]);
  const historical = computeHistoricalWindowMetrics(dados, usinas[0].cod_ceg, base, 95.3457 / 100);
  assert.equal(forecast.id[0].SET, 0.91);
  assert.equal(forecast.id[0].OUT, historical.id_verificado);
  assert.equal(forecast.fid[0].OUT, historical.fid_bruto);
  assert.equal(forecast.id[0]['120%'], forecast.id[0].DEZ);
  assert.deepEqual(forecast.id.map((row) => row.UHE), ['Ilha Solteira', 'Jupiá']);
  assert.deepEqual(forecast.fid.map((row) => row.UHE), ['Ilha Solteira', 'Jupiá']);
  assert.equal(forecast.fid[1].OUT, historical.fid_bruto);
  assert.equal(forecast.ctg[0].OUT, historical.fid_bruto);
  assert.deepEqual(cascade.goals.map((goal) => goal.hours), [32, 128, 224]);
  const ctgId = forecast.ctg.find((row) => row.KPI === 'ID');
  for (const goal of cascade.goals) assert.equal(goal.idPct, ctgId[`${goal.key}%`] * 100);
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

test('Forecast exibe quatro tabelas com expansão por UGs, plano oficial e card de gráficos', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/forecast.html'), 'utf8');
  assert.equal((html.match(/class="planning-panel ps-section-panel forecast-card"/g) || []).length, 1);
  assert.equal(html.includes('id="forecast-table-tab"'), true);
  for (const tab of [
    'data-forecast-tab="fid"',
    'data-forecast-tab="id"',
    'data-forecast-tab="hdp"',
    'data-forecast-tab="hdf"'
  ]) {
    assert.equal(html.includes(tab), true, `forecast.html deve conter ${tab}`);
  }
  assert.equal(html.includes('>FID</button>'), true);
  assert.equal(html.includes('>ID</button>'), true);
  assert.equal(html.includes('data-forecast-tab="targets"'), false);
  assert.equal(html.includes('data-chart-mode="targets"'), true);
  assert.equal(html.includes('data-forecast-tab="ctg"'), false);
  for (const tableId of [
    'id="forecast-fid-table"',
    'id="forecast-id-table"',
    'id="forecast-hdp-table"',
    'id="forecast-hdf-table"'
  ]) {
    assert.equal(html.includes(tableId), true, `forecast.html deve conter ${tableId}`);
  }
  assert.equal(html.includes('id="forecast-targets-table"'), false);
  assert.equal(html.includes('id="forecast-table-note"'), false);
  assert.equal(html.includes('<caption>'), false);
  assert.equal(html.includes('ps-hdf-memory'), false);
  assert.ok(html.indexOf('id="forecast-year"') < html.indexOf('id="forecast-table-tab"'));
  assert.ok(html.indexOf('id="forecast-table-card"') < html.indexOf('id="forecast-year"'));
  assert.equal(html.includes('id="ps-hdp-tbody"'), true);
  assert.equal(html.includes('id="ps-hdf-tbody"'), true);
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

test('Tabelas de ID e FID exibem as metas de dezembro entregues pela API', () => {
  const createElement = () => ({
    children: [],
    dataset: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {}
  });
  const table = { tHead: createElement(), tBodies: [createElement()] };
  const status = createElement();
  const elements = { '#forecast-id-table': table, '#forecast-fid-table': table,
    '#forecast-id-status': status, '#forecast-fid-status': status };
  const uhe = { UHE_ID: 1, UHE: 'UHE A', DEZ: 0.97, '80%': 0.8, '100%': 0.9, '120%': 0.95 };
  const context = vm.createContext({
    MIN_AVAILABILITY_HDP_STEP_HOURS: 48,
    document: { createElement, querySelector: (selector) => elements[selector] || null },
    data: { year: 2026, currentYear: 2026, id: [uhe], fid: [uhe], ctg: [{ ...uhe, KPI: 'ID' }] },
    evaluations: [{ plantId: 1, cod_ceg: 'CEG-A', unitMetrics: [
      { unitName: 'UG 01', idMonths: Array(12).fill(0.98) }
    ] }]
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  vm.runInContext(source.replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/void init\(\);\s*$/, ''), context);
  const render = (key) => vm.runInContext(`renderCard('${key}', data)`, context);
  const goalsFor = (rowIndex) => table.tBodies[0].children[rowIndex].children.slice(-3).map((cell) => cell.textContent);

  vm.runInContext(`
    chartState.selectedYear = 2026;
    chartState.evaluations = evaluations;
    chartState.idExpandedPlants.add('1');
  `, context);
  render('id');
  assert.deepEqual(table.tHead.children[0].children.slice(-3).map((cell) => cell.textContent), ['Meta 80%', 'Meta 100%', 'Meta 120%']);
  assert.deepEqual(goalsFor(0), ['80,00%', '90,00%', '95,00%']);
  assert.deepEqual(goalsFor(1), ['—', '—', '—']);
  assert.deepEqual(goalsFor(2), goalsFor(0));
  render('fid');
  assert.deepEqual(goalsFor(0), ['0,800000', '0,900000', '0,950000']);

  vm.runInContext(`
    data.year = 2027;
    data.id = [{ ...data.id[0], '80%': 0.96854, '100%': 0.96984, '120%': 0.97114 }];
    data.fid = [{ ...data.fid[0], '80%': 1.05, '100%': 1.06, '120%': 1.07 }];
    data.ctg = [{ ...data.ctg[0], '80%': 0.90, '100%': 0.91, '120%': 0.92 }];
  `, context);
  render('id');
  assert.equal(table.tBodies[0].children[0].children.at(-4).textContent, '97,0000%');
  assert.deepEqual(goalsFor(0), ['96,85%', '96,98%', '97,11%']);
  assert.deepEqual(goalsFor(2), ['90,00%', '91,00%', '92,00%']);
  render('fid');
  assert.deepEqual(goalsFor(0), ['1,050000', '1,060000', '1,070000']);
  assert.equal(table.tBodies[0].children.length, 1);
});
