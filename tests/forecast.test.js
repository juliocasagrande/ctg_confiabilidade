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
  for (const { cod_ceg, plantId } of usinas) {
    const firstMonth = plantId === 1 ? '2001-01' : '2003-01';
    for (let i = 0; i < 72; i += 1) {
      mensal.push({
        cod_ceg, mes: moverMes(firstMonth, i), mes_valido: true,
        numerador_teifa: 1, denominador_teifa: 100,
        numerador_teip: 2, denominador_teip: 100
      });
    }
  }
  mensal.sort((a, b) => a.mes.localeCompare(b.mes));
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
  const { createReadCache, forecastCache } = require('../backend/services/readCache');
  t.mock.method(forecastCache, 'get', createReadCache().get);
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
        const rows = plants.filter((plant) => year >= 2019 && (unrestricted || allowed.includes(plant.UHE_ID)))
          .map(({ ORDEM, UHE_ID, UHE, UHE_SIGLA }) => ({ ORDEM, UHE_ID, UHE, UHE_SIGLA, SET: 0.91, OUT: 0.92, NOV: 0.88, '100%': 0.79 }));
        return {
          recordsets: [
            rows.filter((row) => row.UHE_ID === 1).map((row) => ({ ...row })), rows,
            unrestricted && rows.length ? ['FID', 'ID'].map((KPI) => ({ KPI, OUT: 0.93, '100%': 0.8 })) : [],
            [{ ANO: 2026 }], [{ year, currentYear: 2026, canViewCtg: unrestricted ? 1 : 0 }], plants
          ]
        };
      }
    })
  }));
  const projectionRequests = [];
  const dataByScope = new Map();
  t.mock.method(sim, 'getFidSimulatorData', async ({ allowedPlantIds, includeSager, includeSin }) => {
    assert.equal(includeSager, false);
    if (includeSin) projectionRequests.push(allowedPlantIds);
    const scope = JSON.stringify(allowedPlantIds);
    if (!dataByScope.has(scope)) {
      dataByScope.set(scope, { ...dados, usinas: dados.usinas.filter(({ plantId }) => allowedPlantIds === null || allowedPlantIds.includes(plantId)) });
    }
    return dataByScope.get(scope);
  });
  const { listForecast } = require('../backend/repositories/forecastRepository');
  const { getIdRefProjectionData } = require('../backend/repositories/idRefProjectionRepository');
  const forecast = await listForecast(2026);
  const refData = await getIdRefProjectionData({ allowedPlantIds: [1] });
  assert.deepEqual(forecast.projectedMonths, ['NOV', 'DEZ']);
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

  assert.equal(forecast.years.at(-1), 2006);
  const initialHistory = await listForecast(2006);
  assert.deepEqual(initialHistory.id.map((row) => row.UHE_ID), [1, 2]);
  assert.equal(initialHistory.id[0].JAN, (1 - 0.01) * (1 - 0.02));
  assert.ok(initialHistory.fid[0].JAN > 0);
  assert.equal(initialHistory.id[1].DEZ, undefined);
  assert.deepEqual(initialHistory.ctg, []);

  const jupiaOnly = await listForecast(2007, [2]);
  assert.equal(jupiaOnly.years.at(-1), 2006);
  assert.deepEqual(jupiaOnly.id.map((row) => row.UHE_ID), [2]);
  assert.equal(jupiaOnly.id[0].JAN, undefined);
  assert.equal(jupiaOnly.id[0].DEZ, (1 - 0.01) * (1 - 0.02));

  const yearOfProjection = await listForecast(2028);
  assert.equal(yearOfProjection.projectedMonths.length, 12);
  assert.deepEqual((await listForecast(2025)).projectedMonths, []);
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
  assert.strictEqual(await listForecast(2026, [1, 1]), restricted);
  dataByScope.delete('[1]');
  const updated = await listForecast(2026, [1]);
  assert.notStrictEqual(updated, restricted);
  assert.deepEqual(updated, restricted);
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
  assert.equal(html.includes('id="ps-chart-start-year"'), true);
  assert.equal(html.includes('id="ps-chart-end-year"'), true);
  assert.equal(html.includes('id="ps-chart-horizon-wrap" hidden'), false);
  assert.equal(html.includes('id="ps-chart-labels"'), true);

  const js = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  assert.equal(js.includes("hdfMode: 'scenario_only'"), true);
  assert.doesNotMatch(js, /ps-source-mini/);

  const css = fs.readFileSync(path.resolve(__dirname, '../public/css/forecast.css'), 'utf8');
  for (const cls of ['.forecast-goal-80', '.forecast-goal-100', '.forecast-goal-120']) {
    assert.equal(css.includes(cls), true, `forecast.css deve estilizar ${cls}`);
  }
});

test('Tabelas de ID e FID distinguem meses e metas projetados', () => {
  const createElement = () => ({
    children: [],
    dataset: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute() {},
    get classList() {
      return { add: (name) => { this.className = [this.className, name].filter(Boolean).join(' '); } };
    }
  });
  const table = { tHead: createElement(), tBodies: [createElement()] };
  const status = createElement();
  const elements = { '#forecast-id-table': table, '#forecast-fid-table': table,
    '#forecast-id-status': status, '#forecast-fid-status': status };
  const uhe = { UHE_ID: 1, UHE: 'UHE A', OUT: 0.96, DEZ: 0.97, '80%': 0.8, '100%': 0.9, '120%': 0.950012 };
  const targets = (codCeg, start) => ({
    codCeg,
    targets: [80, 100, 120].map((level, index) => ({
      level,
      monthly: [...Array(11).fill(0.1), start + index / 100],
      fidMonthly: [...Array(11).fill(0.2), 1.05 + start + index * 0.010123]
    }))
  });
  const context = vm.createContext({
    document: { createElement, querySelector: (selector) => elements[selector] || null },
    data: { year: 2026, currentYear: 2026, projectedMonths: ['NOV', 'DEZ'], id: [uhe], fid: [uhe], ctg: [{ ...uhe, KPI: 'ID' }] },
    evaluations: [{
      plantId: 1, cod_ceg: 'CEG-A',
      monthlyMetrics: Array.from({ length: 12 }, (_, index) => ({ isHistorical: index < 10 })),
      unitMetrics: [{ unitName: 'UG 01', idMonths: Array(12).fill(0.98) }]
    }],
    projected: [targets('CEG-A', 0), targets('', 0.9)]
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  vm.runInContext(source.replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/void init\(\);\s*$/, ''), context);
  const render = (key) => vm.runInContext(`renderCard('${key}', data)`, context);
  const cellsFor = (rowIndex) => table.tBodies[0].children[rowIndex].children;
  const goalsFor = (rowIndex) => cellsFor(rowIndex).slice(-3).map((cell) => cell.textContent);

  vm.runInContext(`
    chartState.selectedYear = 2026;
    chartState.evaluations = evaluations;
    chartState.availabilityTargets = projected;
    chartState.idExpandedPlants.add('1');
  `, context);
  render('id');
  assert.deepEqual(table.tHead.children[0].children.slice(-3).map((cell) => cell.textContent), ['Meta 80%', 'Meta 100%', 'Meta 120%']);
  assert.deepEqual(goalsFor(0), ['80,00%', '90,00%', '95,00%']);
  assert.deepEqual(goalsFor(1), ['—', '—', '—']);
  assert.deepEqual(goalsFor(2), goalsFor(0));
  for (const rowIndex of [0, 1, 2]) {
    const cells = cellsFor(rowIndex);
    assert.doesNotMatch(cells[10].className, /forecast-projected/);
    assert.match(cells[12].className, /forecast-projected/);
    assert.ok(cells.slice(-3).every((cell) => !cell.className.includes('forecast-projected')));
  }
  assert.doesNotMatch(cellsFor(0)[11].className, /forecast-projected/);
  render('fid');
  assert.deepEqual(goalsFor(0), ['0,800000', '0,900000', '0,950012']);
  assert.match(cellsFor(0)[12].className, /forecast-projected/);

  vm.runInContext('data.year = 2027;', context);
  render('id');
  assert.deepEqual(goalsFor(0), ['—', '—', '—']);
  vm.runInContext('chartState.selectedYear = 2027;', context);
  render('id');
  assert.equal(table.tBodies[0].children[0].children.at(-4).textContent, '97,0000%');
  assert.deepEqual(goalsFor(0), ['0,00%', '1,00%', '2,00%']);
  assert.ok(cellsFor(0).slice(-3).every((cell) => cell.className.includes('forecast-projected')));
  assert.deepEqual(goalsFor(2), ['90,00%', '91,00%', '92,00%']);
  render('fid');
  assert.deepEqual(goalsFor(0), ['1,050000', '1,060123', '1,070246']);
  assert.equal(table.tBodies[0].children.length, 1);
});

test('Tabelas de HDP e HDF distinguem competências projetadas e totais que as incluem', () => {
  const tbody = {};
  const monthlyMetrics = Array.from({ length: 12 }, (_, index) => ({ isHistorical: index < 10 }));
  const values = { months: [...Array(10).fill(2), 3, 0], total: 23 };
  const hours = { ...values, units: [{ unitName: 'UG 01', ...values }] };
  const context = vm.createContext({
    document: { querySelector: (selector) => selector === '#hours' ? tbody : null },
    evaluations: [{ cod_ceg: 'CEG-A', usina: 'UHE A', monthlyMetrics, hdpTable: hours, hdfTable: hours }]
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  vm.runInContext(source.replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/void init\(\);\s*$/, ''), context);
  vm.runInContext('chartState.evaluations = evaluations;', context);

  const render = (keyField) => vm.runInContext(`renderHoursMatrix({
    tbodySelector: '#hours', keyField: '${keyField}', expandedSet: new Set(['CEG-A'])
  })`, context);

  for (const key of ['hdpTable', 'hdfTable']) {
    render(key);
    assert.equal((tbody.innerHTML.match(/class="ps-cell-nonzero forecast-projected">3,0/g) || []).length, 3);
    assert.equal((tbody.innerHTML.match(/class="ps-cell-zero forecast-projected">0,0/g) || []).length, 3);
    assert.equal((tbody.innerHTML.match(/class="ps-col-total forecast-projected"/g) || []).length, 3);
    assert.doesNotMatch(tbody.innerHTML, /class="ps-cell-nonzero forecast-projected">2,0/);
  }
  monthlyMetrics.forEach((month) => { month.isHistorical = true; });
  render('hdpTable');
  assert.doesNotMatch(tbody.innerHTML, /forecast-projected/);
});

test('TEIFa e TEIP respeitam ano inicial/final no modo mensal e anual e aplicam referências 2018-2022 e 2023+', async () => {
  const { moverMes } = await import('../public/js/fid-engine.mjs');
  const { MONTH_LABELS } = await import('../public/js/fid-plan-model.mjs');
  const {
    buildPlantRateReferenceSeries,
    buildPlantIdReferenceSeries,
    getPlantReferenceForMonth
  } = await import('../public/js/plant-rate-references.mjs');
  const ratePoint = (mes, rate) => ({
    mes,
    teifa: rate,
    teip: rate * 2,
    id_verificado: 1 - rate * 3,
    fid_bruto: 1.01,
    tempo_fid1_meses: 4.5
  });
  const monthlyMetrics = Array.from({ length: 12 }, (_, index) => ratePoint(moverMes('2006-01', index), 0.01));
  const projectedSeries = [...monthlyMetrics, ratePoint('2026-12', 0.03), ratePoint('2030-12', 0.04), ratePoint('2031-01', 0.05)];
  const evaluations = ['ILS', 'JUP'].map((cod_ceg) => ({
    cod_ceg, usina: cod_ceg, sigla: cod_ceg, monthlyMetrics, projectedSeries, decemberSeries: []
  }));
  let options;
  const context = vm.createContext({
    document: { querySelector: (selector) => (selector === '#ps-chart-end-year' || selector === '#ps-chart-start-year') ? null : {} },
    evaluations, MONTH_LABELS, moverMes,
    buildPlantRateReferenceSeries,
    buildPlantIdReferenceSeries,
    computeHistoricalWindowMetrics: (_data, ceg, mes) => mes === '2007-02' && ceg === 'JUP'
      ? { mes, teifa: null, teip: null, id_verificado: null, fid_bruto: null, tempo_fid1_meses: null }
      : ratePoint(mes, ceg === 'ILS' ? 0.02 : 0.025),
    getPlantColor: () => '#00acc1',
    tooltipChrome: () => ({}),
    renderTooltipCard: () => '',
    setOption: (value) => { options = value; }
  });
  const source = fs.readFileSync(path.resolve(__dirname, '../public/js/forecast.js'), 'utf8');
  vm.runInContext(source.replace(/^import[\s\S]*?;\r?\n/gm, '').replace(/void init\(\);\s*$/, ''), context);
  vm.runInContext(`
    chartState.dados = { mes_base: '2026-11' };
    chartState.selectedYear = 2006;
    chartState.chartStartYear = 2006;
    chartState.chartEndYear = 2030;
    chartState.chartGranularity = 'monthly';
    chartState.chartFid1 = { setOption };
    renderChartTaxas(evaluations, { red: '#c00', amber: '#f90' }, false);
  `, context);

  assert.equal(options.xAxis.data.length, 300);
  assert.equal(options.xAxis.data[11], 'Dez/06');
  assert.equal(options.xAxis.data[12], 'Jan/07');
  assert.equal(options.xAxis.data[250], 'Nov/26');
  assert.equal(options.xAxis.data[251], 'Dez/26');
  assert.equal(options.xAxis.data.at(-1), 'Dez/30');
  assert.equal(options.series[0].data[250], 2);
  assert.equal(options.series[0].data[251], 3);
  assert.equal(options.series[0].data.at(-1), 4);
  assert.equal(options.series[2].data[12], 2.5);
  assert.equal(options.series[2].data[13], null);
  assert.equal(options.series[2].data[14], 2.5);

  vm.runInContext(`
    chartState.chartGranularity = 'annual';
    renderChartTaxas(evaluations, { red: '#c00', amber: '#f90' }, false);
  `, context);
  assert.equal(options.xAxis.data.length, 25);
  assert.equal(options.xAxis.data[0], 'Dez/06');
  assert.equal(options.xAxis.data.at(-1), 'Dez/30');

  // Single plant 2017-2024: verifica referência estendida para <2018 e troca em Jan/2023 para TEIFa, TEIP e ID
  vm.runInContext(`
    chartState.chartStartYear = 2017;
    chartState.chartEndYear = 2024;
    chartState.chartGranularity = 'monthly';
    renderChartTaxas([evaluations[0]], { red: '#c00', amber: '#f90' }, false);
  `, context);
  assert.equal(options.xAxis.data.length, 96);
  const teifaRef = options.series.find((s) => s.name === 'TEIFa de referência');
  const teipRef = options.series.find((s) => s.name === 'TEIP de referência');
  assert.ok(teifaRef && teipRef);
  assert.equal(teifaRef.data[0], 2.533);      // Jan/2017 (< Jan/18 estendido)
  assert.equal(teipRef.data[0], 8.091);       // Jan/2017 (< Jan/18 estendido)
  assert.equal(teifaRef.data[11], 2.533);     // Dez/2017 (< Jan/18 estendido)
  assert.equal(teipRef.data[11], 8.091);      // Dez/2017 (< Jan/18 estendido)
  assert.equal(teifaRef.data[12], 2.533);     // Jan/2018
  assert.equal(teipRef.data[12], 8.091);      // Jan/2018
  assert.equal(teifaRef.data[71], 2.533);     // Dez/2022
  assert.equal(teipRef.data[71], 8.091);      // Dez/2022
  assert.equal(teifaRef.data[72], 1.591);     // Jan/2023
  assert.equal(teipRef.data[72], 3.707);      // Jan/2023

  // Gráfico de ID: linha suave leve + linha tracejada de referência estendida até Dez/2022 e 2023+
  vm.runInContext(`
    renderChartMetric([evaluations[0]], METRIC_CHARTS.id, {}, false);
  `, context);
  assert.equal(options.xAxis.data.length, 96);
  assert.equal(options.series[0].smooth, 0.12);
  assert.equal(options.series[0].smoothMonotone, 'x');
  const idRef = options.series.find((s) => s.name === 'ID de referência');
  assert.ok(idRef);
  assert.equal(idRef.lineStyle.type, 'dashed');
  assert.ok(Math.abs(idRef.data[0] * 100 - 89.580945) < 1e-5);  // Jan/2017 ILS
  assert.ok(Math.abs(idRef.data[11] * 100 - 89.580945) < 1e-5); // Dez/2017 ILS
  assert.ok(Math.abs(idRef.data[12] * 100 - 89.580945) < 1e-5); // Jan/2018 ILS
  assert.ok(Math.abs(idRef.data[71] * 100 - 89.580945) < 1e-5); // Dez/2022 ILS
  assert.ok(Math.abs(idRef.data[72] * 100 - 94.760978) < 1e-5); // Jan/2023 ILS

  // Verifica todas as usinas da tabela 2018-2022
  const expected2018 = [
    ['ILS', 2.533, 8.091, 89.581],
    ['JUP', 2.533, 8.091, 89.581],
    ['STO', 1.982, 5.292, 92.831],
    ['GAR', 1.638, 6.141, 92.322],
    ['JUR', 1.982, 5.292, 92.831],
    ['CHV', 1.638, 6.141, 92.322],
    ['SAG', 2.068, 4.660, 93.368],
    ['CN2', 2.068, 4.660, 93.368],
    ['CN1', 2.068, 4.660, 93.368],
    ['CPV', 1.638, 6.141, 92.322],
    ['TAQ', 1.638, 6.141, 92.322],
    ['ROS', 1.638, 6.141, 92.322]
  ];
  for (const [sigla, teif, ip, idRefPct3] of expected2018) {
    const ref = getPlantReferenceForMonth(sigla, '2020-06');
    assert.equal(ref.teifa, teif, `${sigla} TEIF 2018-2022`);
    assert.equal(ref.teip, ip, `${sigla} IP 2018-2022`);
    assert.equal(Number((ref.idRef * 100).toFixed(3)), idRefPct3, `${sigla} ID ref 2018-2022`);
  }

  // FID e Tempo para FID = 1 também respeitam o período selecionado no modo mensal
  vm.runInContext(`
    chartState.chartStartYear = 2024;
    chartState.chartEndYear = 2026;
    chartState.chartGranularity = 'monthly';
    renderChartMetric([evaluations[0]], METRIC_CHARTS.fid, {}, false);
  `, context);
  assert.equal(options.xAxis.data.length, 36);
  assert.equal(options.xAxis.data[0], 'Jan/24');
  assert.equal(options.xAxis.data.at(-1), 'Dez/26');

  vm.runInContext(`
    renderChartFid1([evaluations[0]], { red: '#c00' }, false);
  `, context);
  assert.equal(options.xAxis.data.length, 36);
  assert.equal(options.xAxis.data[0], 'Jan/24');
  assert.equal(options.xAxis.data.at(-1), 'Dez/26');
});
