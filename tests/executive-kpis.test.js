const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createReadCache } = require('../backend/services/readCache');

function repository(recordset) {
  const executiveCache = createReadCache();
  const context = {
    module: { exports: {} },
    require(name) {
      if (name === '../services/readCache') return { executiveCache };
      if (name === '../config/database') {
        return { getPool: async () => ({ request: () => ({ query: async () => ({ recordset }) }) }) };
      }
      throw new Error(`Unexpected require: ${name}`);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/performanceRepository.js'), 'utf8'), context);
  return context.module.exports;
}

const ctg = {
  id: 0, acronym: 'CTG', year: 2026, januaryIndex: 0.95, decemberIndex: 0.96,
  goal80: 94, goal100: 95, goal120: 96,
  januaryFid: 1.0236058629, decemberFid: 1.0199876843,
  fidGoal80: 1.0164692, fidGoal100: 1.0184693, fidGoal120: 1.0199035
};
const plants = [
  { id: 1, acronym: 'A', complexName: 'Complexo A', weight: 100, decemberIndex: 0.98,
    januaryFid: 1.01, decemberFid: 1.02, fidGoal80: 1, fidGoal100: 1.01, fidGoal120: 1.02 },
  { id: 2, acronym: 'B', complexName: 'Complexo A', weight: 300, decemberIndex: null,
    januaryFid: 1.03, decemberFid: 1.04, fidGoal80: 1.02, fidGoal100: 1.03, fidGoal120: 1.04 },
  { id: 3, acronym: 'C', complexName: 'Outro', weight: 1000, decemberIndex: 0.90,
    januaryFid: 2, decemberFid: 2, fidGoal80: 2, fidGoal100: 2, fidGoal120: 2 }
];

test('FID preserva o fator e as três metas; disponibilidade continua percentual', async () => {
  const data = await repository([ctg, ...plants]).listCurrentYearAvailabilityProjection();
  assert.equal(data.history.values[0], 95);
  assert.equal(data.history.goals.goal100, 95);
  assert.equal(data.fidHistory.values[0], ctg.januaryFid);
  assert.equal(data.fidHistory.values[11], ctg.decemberFid);
  assert.equal(data.fidHistory.goals.goal80, ctg.fidGoal80);
  assert.equal(data.fidHistory.goals.goal100, ctg.fidGoal100);
  assert.equal(data.fidHistory.goals.goal120, ctg.fidGoal120);
  assert.deepEqual(Array.from(data.fidHistory.months), [
    'jan/26', 'fev/26', 'mar/26', 'abr/26', 'mai/26', 'jun/26',
    'jul/26', 'ago/26', 'set/26', 'out/26', 'nov/26', 'dez/26'
  ]);
});

test('complexo pondera FID por potência, inclui usina sem ID de dezembro e mantém CTG', async () => {
  const data = await repository([ctg, ...plants]).listCurrentYearAvailabilityProjection('Complexo A');
  assert.equal(data.fidHistory.label, 'Complexo A');
  assert.ok(Math.abs(data.fidHistory.values[0] - 1.025) < 1e-12);
  assert.ok(Math.abs(data.fidHistory.values[11] - 1.035) < 1e-12);
  assert.ok(Math.abs(data.fidHistory.goals.goal100 - 1.025) < 1e-12);
  assert.equal(data.fidHistory.ctgValues[0], ctg.januaryFid);
  assert.equal(data.fidHistory.ctgGoals.goal100, ctg.fidGoal100);
  assert.equal(data.items.some(item => item.id === 2), false);
  assert.equal(data.items.some(item => item.id === 3), false);
});

test('FID ignora pesos e valores ausentes sem converter meses vazios em zero', async () => {
  const rows = [ctg, { ...plants[0], januaryFid: 0 }, { ...plants[1], januaryFid: null },
    { ...plants[0], weight: 0, januaryFid: 9 }];
  const data = await repository(rows).listCurrentYearAvailabilityProjection('Complexo A');
  assert.equal(data.fidHistory.values[0], 0);
  assert.equal(data.fidHistory.values[1], null);
  const empty = await repository([]).listCurrentYearAvailabilityProjection();
  assert.equal(empty.fidHistory.values.length, 12);
  assert.ok(empty.fidHistory.values.every(value => value === null));
  assert.equal(empty.fidHistory.goals.goal100, null);
});

function chartContext(imports = {}) {
  const options = [];
  const elements = {};
  const makeEl = () => ({
    textContent: '',
    innerHTML: '',
    dataset: {},
    setAttribute() {},
    classList: { toggle() {} },
    querySelectorAll: () => []
  });
  const context = {
    ...imports,
    createToast: () => () => {},
    document: {
      documentElement: { dataset: {} },
      querySelector: selector => (elements[selector] ||= makeEl()),
      getElementById: id => (elements[`#${id}`] ||= makeEl()),
      querySelectorAll: () => []
    },
    window: {
      echarts: {
        init: () => ({
          setOption: option => options.push(option),
          resize() {},
          dispose() {}
        })
      }
    }
  };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/index.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/init\(\);\s*$/, '');
  vm.runInNewContext(source, context);
  return { context, options, elements };
}

test('gráfico FID mostra fator, metas e comparação CTG com escala adequada', async () => {
  const data = await repository([ctg, ...plants]).listCurrentYearAvailabilityProjection('Complexo A');
  const { context, options, elements } = chartContext();
  context.renderAnnualKpiChart(data.fidHistory, { id: 'fid', title: 'EVOLUÇÃO DO FID GLOBAL', isFid: true });
  const chart = options[0];
  assert.equal(chart.series.length, 5);
  assert.equal(chart.series[0].data[0], data.fidHistory.values[0]);
  assert.equal(chart.series[1].name, 'CTG');
  assert.equal(chart.series[2].data.length, 12);
  assert.equal(chart.series[2].data[0], data.fidHistory.goals.goal80);
  assert.equal(chart.series[3].data[0], data.fidHistory.goals.goal100);
  assert.equal(chart.series[4].data[0], data.fidHistory.goals.goal120);
  assert.equal(chart.yAxis.axisLabel.formatter(1.025), '1,0250');
  assert.equal(chart.series[0].label.formatter({ value: 1.025 }), '1,0250');
  assert.equal(chart.tooltip.valueFormatter(null), '—');
  assert.ok(chart.yAxis.min < Math.min(...data.fidHistory.values.filter(Number.isFinite)));
  assert.ok(chart.yAxis.max > Math.max(...data.fidHistory.values.filter(Number.isFinite)));
  assert.match(elements['#global-fid-title'].textContent, /Complexo A \+ CTG\/2026/);
});

test('gráficos sem dados mantêm escala finita e disponibilidade mantém percentual', async () => {
  const { context, options } = chartContext();
  const empty = await repository([]).listCurrentYearAvailabilityProjection();
  context.renderAnnualKpiChart(empty.fidHistory, { id: 'fid', title: 'FID', isFid: true });
  assert.ok(Number.isFinite(options[0].yAxis.min));
  assert.ok(options[0].yAxis.max > options[0].yAxis.min);
  const data = await repository([ctg]).listCurrentYearAvailabilityProjection();
  context.renderAnnualKpiChart(data.history, { id: 'availability', title: 'Disponibilidade' });
  assert.equal(options[1].series[0].label.formatter({ value: 95 }), '95,00%');
  assert.equal(options[1].yAxis.interval, 1);
});

test('título da projeção usa hífen em DEZ/ANO e gauges classificam faixas 80%, 100% e 120%', async () => {
  const data = await repository([ctg, ...plants]).listCurrentYearAvailabilityProjection();
  const { context, elements } = chartContext();
  context.renderAvailabilityProjection({ year: 2026, items: data.items, activeComplex: null });
  assert.equal(elements['#availability-projection-title'].textContent, 'PROJEÇÃO DA DISPONIBILIDADE (%) - DEZ/2026');

  const below = context.evaluateIdGoalStatus({ value: 93.0, goals: { goal80: 94, goal100: 95, goal120: 96 } });
  const at80 = context.evaluateIdGoalStatus({ value: 94.5, goals: { goal80: 94, goal100: 95, goal120: 96 } });
  const at100 = context.evaluateIdGoalStatus({ value: 95.5, goals: { goal80: 94, goal100: 95, goal120: 96 } });
  const at120 = context.evaluateIdGoalStatus({ value: 96.5, goals: { goal80: 94, goal100: 95, goal120: 96 } });
  assert.equal(below.tone, 'below');
  assert.ok(below.t < 0.25);
  assert.equal(at80.tone, 'goal80');
  assert.ok(at80.t >= 0.25 && at80.t < 0.5);
  assert.equal(at100.tone, 'goal100');
  assert.ok(at100.t >= 0.5 && at100.t < 0.75);
  assert.equal(at120.tone, 'goal120');
  assert.ok(at120.t >= 0.75);

  context.renderIdGauges({ year: 2026, items: data.items, activeComplex: null });
  assert.equal(elements['#id-gauges-title'].textContent, 'SITUAÇÃO DO ID (%) — CTG BRASIL E USINAS (DEZ/2026)');
  const html = elements['#id-gauges-body'].innerHTML;
  assert.match(html, /CTG BRASIL/);
  assert.match(html, /80%/);
  assert.match(html, /100%/);
  assert.match(html, /120%/);
  assert.match(html, /Média das Usinas:/);
  assert.match(html, /2 Usinas Monitoradas/);
});

test('barras de disponibilidade alinham cada usina às suas próprias metas e mantêm o ID no rótulo', () => {
  const { context, options } = chartContext();
  const plant = (acronym, goal80, goal100, goal120, isCtg = false) => ({
    acronym, name: acronym, value: 95, goals: { goal80, goal100, goal120 }, isCtg
  });
  context.renderAvailabilityProjection({ year: 2026, items: [
    plant('CTG', 92, 94, 96, true),
    plant('ACIMA', 90, 91, 93),
    plant('META100', 92, 94, 96),
    plant('SEM', null, 95, 96),
    plant('ABAIXO', 96, 97, 98),
    plant('META80', 94, 96, 98)
  ] });

  const { xAxis, yAxis, series: [bars], tooltip } = options[0];
  assert.deepEqual(Array.from(xAxis.data), ['ABAIXO', 'META80', 'META100', 'ACIMA', 'SEM', 'CTG']);
  assert.deepEqual(Array.from(bars.data, ({ value }) => value), [0.5, 1.5, 2.5, 3.5, null, 2.5]);
  assert.equal(yAxis.max, 4);
  assert.deepEqual(Array.from(bars.markArea.data, ([start, end]) => [start.yAxis, end.yAxis]), [[0, 1], [1, 2], [2, 3], [3, 4]]);
  assert.equal(bars.label.formatter({ dataIndex: 0 }), '95,00%');
  assert.match(tooltip.formatter([{ dataIndex: 0 }]), /Abaixo de 80%/);
  assert.match(tooltip.formatter([{ dataIndex: 3 }]), /120% ou mais/);
  assert.match(tooltip.formatter([{ dataIndex: 4 }]), /Faixa da meta indisponível/);

  assert.equal(context.getProjectionGoalPosition(plant('LIMITE80', 95, 96, 97)), 1);
  assert.equal(context.getProjectionGoalPosition(plant('LIMITE100', 94, 95, 96)), 2);
  assert.equal(context.getProjectionGoalPosition(plant('LIMITE120', 93, 94, 95)), 3);
  assert.equal(context.getProjectionGoalPosition(plant('METAS_IGUAIS', 95, 95, 95)), 3);
  assert.equal(context.getProjectionGoalPosition(plant('METAS_INVÁLIDAS', 98, 95, 96)), null);
});

test('toggle de evolução alterna entre ID e FID no mesmo card', async () => {
  const data = await repository([ctg, ...plants]).listCurrentYearAvailabilityProjection();
  const { context, options, elements } = chartContext();
  const payload = { availabilityHistory: data.history, fidHistory: data.fidHistory };

  context.renderEvolutionChart(payload);
  assert.match(elements['#global-evolution-title'].textContent, /EVOLUÇÃO DA DISPONIBILIDADE GLOBAL \(%\) — CTG\/2026/);
  assert.equal(options[0].yAxis.interval, 1);

  vm.runInNewContext('activeEvolutionMode = "fid";', context);
  context.renderEvolutionChart(payload);
  assert.match(elements['#global-evolution-title'].textContent, /EVOLUÇÃO DO FID GLOBAL — CTG\/2026/);
  assert.equal(options[1].yAxis.axisLabel.formatter(1.02), '1,0200');
});

test('evolução de ID e FID mostra apenas a usina e suas metas ao selecionar uma usina', async () => {
  const rows = [ctg, ...plants.map(plant => ({
    ...plant, name: `Usina ${plant.acronym}`, januaryIndex: 0.97, goal100: 96
  }))];
  const repo = repository(rows);
  const { context, options, elements } = chartContext();
  const render = ({ history, fidHistory }) => context.renderEvolutionChart({
    availabilityHistory: history, fidHistory
  });
  const annual = await repo.listCurrentYearAvailabilityProjection();

  render(annual);
  const select = elements['#evolution-plant-select'];
  assert.equal(select.value, '');
  assert.match(select.innerHTML, /Todas \(CTG\)/);
  assert.match(select.innerHTML, /B — Usina B/);
  assert.doesNotMatch(select.innerHTML, /value="0"/);
  assert.equal(options.at(-1).series[0].data[0], 95);

  vm.runInNewContext('selectedEvolutionPlantId = "2";', context);
  render(annual);
  assert.equal(options.at(-1).series[0].name, 'B');
  assert.equal(options.at(-1).series[0].data[0], 97);
  assert.equal(options.at(-1).series[0].data[11], null);
  assert.equal(options.at(-1).series.some(series => series.name === 'CTG'), false);
  assert.equal(options.at(-1).legend.data.includes('CTG'), false);
  assert.match(elements['#global-evolution-title'].textContent, / — B\/2026$/);
  assert.equal(options.at(-1).series.find(series => series.name === 'Goal 100').data[0], 96);

  vm.runInNewContext('activeEvolutionMode = "fid";', context);
  render(annual);
  assert.equal(select.value, '2');
  assert.equal(options.at(-1).series[0].data[0], 1.03);
  assert.equal(options.at(-1).series.some(series => series.name === 'CTG'), false);
  assert.equal(options.at(-1).legend.data.includes('CTG'), false);
  assert.match(elements['#global-evolution-title'].textContent, / — B\/2026$/);
  assert.equal(options.at(-1).series.find(series => series.name === 'Goal 100').data[0], 1.03);

  render(await repo.listCurrentYearAvailabilityProjection('Outro'));
  assert.equal(select.value, '');
  assert.match(select.innerHTML, /Todas \(Outro\)/);
  assert.doesNotMatch(select.innerHTML, /Usina B/);
  assert.equal(options.at(-1).series[0].name, 'Outro');
  assert.equal(options.at(-1).series[1].name, 'CTG');
});

test('histórico de paradas começa com todas as usinas e filtra por polo mantendo CTG', () => {
  const { context, options, elements } = chartContext();
  const metrics = { foAnterior: 3, meta120: 1, meta100: 2, meta80: 3, foAtual: 1, referenciaAnterior: 2 };
  const outageHistory = [
    { ...metrics, uhe: 'ILS', complexName: 'Polo A' },
    { ...metrics, uhe: 'JUP', complexName: 'Polo A' },
    { ...metrics, uhe: 'CHV', complexName: 'Polo B' },
    { ...metrics, uhe: 'CTG Brasil', foAtual: 8 }
  ];
  const payload = { outageHistory };
  const categories = () => Array.from(options.at(-1).xAxis).flatMap(axis => Array.from(axis.data));

  context.renderOutagesPanel(payload);
  const select = elements['#outage-complex-select'];
  assert.equal(select.hidden, false);
  assert.equal(select.value, '');
  assert.match(select.innerHTML, /Todas \(CTG\)/);
  assert.equal(select.innerHTML.match(/value="Polo A"/g).length, 1);
  assert.deepEqual(categories(), ['ILS', 'JUP', 'CHV', 'CTG Brasil']);

  vm.runInNewContext('selectedOutageComplex = "Polo B";', context);
  context.renderOutagesPanel(payload);
  assert.equal(select.value, 'Polo B');
  assert.deepEqual(categories(), ['CHV', 'CTG Brasil']);

  vm.runInNewContext('selectedOutageComplex = "";', context);
  context.renderOutagesPanel(payload);
  assert.deepEqual(categories(), ['ILS', 'JUP', 'CHV', 'CTG Brasil']);

  vm.runInNewContext('selectedOutageComplex = "Polo B";', context);
  context.renderOutagesPanel({
    activeComplex: 'Polo A',
    outageHistory: outageHistory.filter(item => item.complexName !== 'Polo B')
  });
  assert.equal(select.value, '');
  assert.match(select.innerHTML, /Todas \(Polo A\)/);
  assert.deepEqual(categories(), ['ILS', 'JUP', 'CTG Brasil']);
});

test('TEIFa e TEIP consolidam média ponderada por potência e alternam no card de paradas', async () => {
  const rateRows = [
    { year: 2026, month: 1, plantId: 1, acronym: 'ILS', name: 'Ilha Solteira', sortOrder: 1, teifa: 0.01, teip: 0.03, complexName: 'Complexo A', weight: 100 },
    { year: 2026, month: 1, plantId: 2, acronym: 'JUP', name: 'Jupiá', sortOrder: 2, teifa: 0.03, teip: 0.05, complexName: 'Complexo B', weight: 300 },
    { year: 2026, month: 2, plantId: 1, acronym: 'ILS', name: 'Ilha Solteira', sortOrder: 1, teifa: 0.02, teip: 0.04, complexName: 'Complexo A', weight: 100 }
  ];
  const ctgRates = await repository(rateRows).listCurrentYearTeifaTeipHistory();
  assert.equal(ctgRates.year, 2026);
  assert.equal(ctgRates.label, 'CTG');
  assert.equal(ctgRates.teifa[0], 2.5);
  assert.equal(ctgRates.teip[0], 4.5);
  assert.equal(ctgRates.teifa[1], 2);
  assert.equal(ctgRates.teifa[2], null);
  assert.equal(ctgRates.plants.length, 2);
  assert.equal(ctgRates.plants[0].acronym, 'ILS');
  assert.equal(ctgRates.plants[0].teifa[0], 1);

  const complexRates = await repository(rateRows).listCurrentYearTeifaTeipHistory('Complexo A');
  assert.equal(complexRates.label, 'Complexo A');
  assert.equal(complexRates.teifa[0], 1);
  assert.equal(complexRates.ctgTeifa[0], 2.5);
  assert.equal(complexRates.plants.length, 1);

  const { buildPlantRateReferenceSeries } = await import('../public/js/plant-rate-references.mjs');
  const { context, options, elements } = chartContext({ buildPlantRateReferenceSeries });
  const dashboardPayload = {
    outageHistory: [{ uhe: 'CTG', foAnterior: 10, meta120: 5, meta100: 8, meta80: 12, foAtual: 4, referenciaAnterior: 9 }],
    activeComplex: null,
    teifaTeipHistory: ctgRates
  };
  context.renderOutagesPanel(dashboardPayload);
  assert.equal(elements['#outages-panel-title'].textContent, 'PARADAS FORÇADAS - HISTÓRICO');
  assert.equal(elements['#teifa-teip-plant-select'].hidden, true);

  vm.runInNewContext('activeOutagesMode = "rates";', context);
  context.renderOutagesPanel(dashboardPayload);
  assert.equal(elements['#outages-panel-title'].textContent, 'TEIFa / TEIP — CTG BRASIL/2026');
  assert.equal(elements['#teifa-teip-plant-select'].hidden, false);
  assert.equal(elements['#outage-complex-select'].hidden, true);
  const ratesOpt = options[options.length - 1];
  assert.equal(ratesOpt.series[0].name, 'TEIFa (%)');
  assert.equal(ratesOpt.series[1].name, 'TEIP (%)');
  assert.equal(ratesOpt.series[0].data[0], 2.5);
  assert.equal(ratesOpt.series[1].data[0], 4.5);

  vm.runInNewContext('selectedTeifaPlantId = "1";', context);
  context.renderOutagesPanel(dashboardPayload);
  assert.equal(elements['#outages-panel-title'].textContent, 'TEIFa / TEIP — ILHA SOLTEIRA/2026');
  const plantRatesOpt = options[options.length - 1];
  assert.equal(plantRatesOpt.series[0].name, 'TEIFa (ILS)');
  assert.equal(plantRatesOpt.series[0].data[0], 1);
  assert.equal(plantRatesOpt.series.length, 4);
  assert.equal(plantRatesOpt.series[2].name, 'TEIFa de referência');
  assert.equal(plantRatesOpt.series[3].name, 'TEIP de referência');
  assert.equal(plantRatesOpt.series[2].lineStyle.type, 'dotted');
  assert.equal(plantRatesOpt.series[3].lineStyle.type, 'dotted');
  assert.deepEqual(plantRatesOpt.series[2].data, Array(12).fill(1.591));
  assert.deepEqual(plantRatesOpt.series[3].data, Array(12).fill(3.707));

  vm.runInNewContext('selectedTeifaPlantId = "2";', context);
  context.renderOutagesPanel(dashboardPayload);
  const jupiaRatesOpt = options[options.length - 1];
  assert.deepEqual(jupiaRatesOpt.series[2].data, Array(12).fill(3.190));
  assert.deepEqual(jupiaRatesOpt.series[3].data, Array(12).fill(5.923));
  assert.ok(jupiaRatesOpt.yAxis.max >= 5.923);
});

test('Visão Geral exibe as referências de TEIFa e TEIP para Canoas 01 e Canoas 02', async () => {
  const { buildPlantRateReferenceSeries } = await import('../public/js/plant-rate-references.mjs');
  const { context, options } = chartContext({ buildPlantRateReferenceSeries });
  const rateRows = ['01', '02'].map((number, index) => ({
    year: 2026, month: 1, plantId: index + 1, acronym: `CN${index + 1}`, name: `Canoas ${number}`,
    sortOrder: index + 1, teifa: 0.0028, teip: 0.0205, weight: 100
  }));
  const teifaTeipHistory = await repository(rateRows).listCurrentYearTeifaTeipHistory();

  vm.runInNewContext('activeOutagesMode = "rates";', context);
  for (const { plantId } of rateRows) {
    vm.runInNewContext(`selectedTeifaPlantId = "${plantId}";`, context);
    context.renderOutagesPanel({ teifaTeipHistory });
    const chart = options.at(-1);
    for (const [name, rate] of [['TEIFa de referência', 1.684], ['TEIP de referência', 3.796]]) {
      assert.ok(chart.legend.data.includes(name), `${name} deve aparecer na legenda da usina ${plantId}`);
      const reference = chart.series.find(series => series.name === name);
      assert.equal(reference.lineStyle.type, 'dotted');
      assert.deepEqual(reference.data, Array(12).fill(rate));
      assert.ok(chart.yAxis.max >= rate);
    }
  }
});

test('Visão Geral (CTG, Usina e UGs) exibe os mesmos ID, FID, TEIFa e TEIP do Simulador FID e Forecast', async (t) => {
  const { horasMes, moverMes, idReferenciaPadraoPct, projetarPlanoOficial } = await import('../public/js/fid-engine.mjs');
  const { computeHistoricalWindowMetrics } = await import('../public/js/fid-plan-model.mjs');
  const { normalizarEventoSql, agregarManutencoesMensal } = require('../backend/services/onsMaintenanceEngine');
  const { clearAllCaches } = require('../backend/services/readCache');
  const db = require('../backend/config/database');
  const sim = require('../backend/repositories/fidSimulatorRepository');

  clearAllCaches();
  const now = new Date();
  const year = now.getFullYear();
  const base = `${year}-11`;
  const decYm = `${year}-12`;

  const evento = normalizarEventoSql({
    UHE: 'Ilha Solteira', UG: 'UG-01', TIPO: 'MOD', PLANO: 'Sim',
    INICIO: `${year}-12-01`, TERMINO: `${year}-12-10`, DURACAO_DIAS: 10
  });
  const catalog = [
    { id: 1, name: 'Ilha Solteira', acronym: 'ILS', complexName: 'Polo Ilha Solteira', weight: 3444, onsWeight: 3444, cod_ceg: evento.cod_ceg, id_referencia: 0.94761 },
    { id: 2, name: 'Jupiá', acronym: 'JUP', complexName: 'Polo Jupiá', weight: 1551.2, onsWeight: 1551.2, cod_ceg: 'UHE.PH.SP.001279-3.01', id_referencia: 0.91078 }
  ];
  const usinas = catalog.map((p) => ({
    plantId: p.id, cod_ceg: p.cod_ceg, usina: p.name, id_referencia: p.id_referencia
  }));
  const mensal = usinas.flatMap(({ cod_ceg }, idx) => Array.from({ length: 72 }, (_, i) => {
    const mes = moverMes(base, i - 71);
    const hp = horasMes(mes);
    const nf = idx === 0 ? 100 * hp * 0.015 : 100 * hp * 0.025;
    const np = idx === 0 ? 100 * hp * 0.028 : 100 * hp * 0.045;
    return {
      cod_ceg, mes, mes_valido: true,
      numerador_teifa: nf, denominador_teifa: 100 * hp,
      numerador_teip: np, denominador_teip: 100 * hp
    };
  }));
  const dados = {
    mes_base: base, sql_conectado: true, usinas, mensal,
    horas: usinas.map(({ cod_ceg }) => ({ cod_ceg, data: base, ug: 1, potencia_ug_mw: 100 })),
    manutencoes_mensal: agregarManutencoesMensal([evento])
  };

  // Valores oficiais do Simulador FID (fonte da verdade)
  const expectedByPlant = new Map();
  for (const p of catalog) {
    const idRef = idReferenciaPadraoPct(p.id_referencia) / 100;
    const nov = computeHistoricalWindowMetrics(dados, p.cod_ceg, base, idRef);
    const dec = projetarPlanoOficial(dados, p.cod_ceg, 1, { idRef }).resultados[0];
    expectedByPlant.set(p.id, { nov, dec });
  }
  const totalOnsWeight = catalog.reduce((sum, p) => sum + p.onsWeight, 0);
  const expectedCtgDecId = catalog.reduce((sum, p) => sum + expectedByPlant.get(p.id).dec.id_verificado * p.onsWeight, 0) / totalOnsWeight;
  const expectedCtgDecFid = catalog.reduce((sum, p) => sum + expectedByPlant.get(p.id).dec.fid_bruto * p.onsWeight, 0) / totalOnsWeight;

  t.mock.method(sim, 'getFidSimulatorData', async () => dados);

  // Simula SQL retornando valores propositalmente defasados/incoerentes (ex.: 0.9000 em vez do oficial)
  const staleAnnualRows = [
    ...catalog.map((p, idx) => ({
      sortOrder: idx + 1, id: p.id, name: p.name, acronym: p.acronym, year,
      complexName: p.complexName, weight: p.weight, onsWeight: p.onsWeight,
      januaryIndex: 0.90, februaryIndex: 0.90, marchIndex: 0.90, aprilIndex: 0.90,
      mayIndex: 0.90, juneIndex: 0.90, julyIndex: 0.90, augustIndex: 0.90,
      septemberIndex: 0.90, octoberIndex: 0.90, novemberIndex: 0.90, decemberIndex: 0.90,
      goal80: 94.94, goal100: 95.17, goal120: 95.49,
      januaryFid: 0.95, februaryFid: 0.95, marchFid: 0.95, aprilFid: 0.95,
      mayFid: 0.95, juneFid: 0.95, julyFid: 0.95, augustFid: 0.95,
      septemberFid: 0.95, octoberFid: 0.95, novemberFid: 0.95, decemberFid: 0.95,
      fidGoal80: 1.00, fidGoal100: 1.01, fidGoal120: 1.02
    })),
    {
      sortOrder: 99, id: 0, name: 'CTG Brasil', acronym: 'CTG', year,
      complexName: null, weight: totalOnsWeight, onsWeight: totalOnsWeight,
      januaryIndex: 0.90, februaryIndex: 0.90, marchIndex: 0.90, aprilIndex: 0.90,
      mayIndex: 0.90, juneIndex: 0.90, julyIndex: 0.90, augustIndex: 0.90,
      septemberIndex: 0.90, octoberIndex: 0.90, novemberIndex: 0.90, decemberIndex: 0.90,
      goal80: 94.0, goal100: 94.5, goal120: 95.0,
      januaryFid: 0.95, februaryFid: 0.95, marchFid: 0.95, aprilFid: 0.95,
      mayFid: 0.95, juneFid: 0.95, julyFid: 0.95, augustFid: 0.95,
      septemberFid: 0.95, octoberFid: 0.95, novemberFid: 0.95, decemberFid: 0.95,
      fidGoal80: 1.00, fidGoal100: 1.01, fidGoal120: 1.02
    }
  ];

  t.mock.method(db, 'getPool', async () => ({
    request: () => ({
      input() { return this; },
      async query(statement) {
        if (statement.includes('vPERF_KPI_PARAMETROS_ANUAL') && statement.includes('decemberIndex')) {
          return { recordset: staleAnnualRows };
        }
        if (statement.includes('DISPONIBILIDADE DEZ/')) {
          return {
            recordset: [{
              sortOrder: 1, label: `DISPONIBILIDADE DEZ/${year}`, value: '90,00%',
              note: 'Meta: 95,00%', variation: '▼ -5,00 p.p.', tone: 'red', featured: true,
              sparkType: null, sparkList: '90.00'
            }]
          };
        }
        if (statement.includes('P.TEIFA AS teifa')) {
          return {
            recordset: catalog.map((p, idx) => ({
              year, month: 12, plantId: p.id, acronym: p.acronym, name: p.name,
              sortOrder: idx + 1, teifa: 0.09, teip: 0.09, complexName: p.complexName, weight: p.onsWeight
            }))
          };
        }
        if (statement.includes('KpiPlant')) {
          return {
            recordsets: [
              [{ availability: null, availabilityIndex: 0.90, fid: 0.95 }],
              [
                { monthDate: new Date(`${year}-11-01T00:00:00Z`), plantValue: 90, targetValue: 95.17, companyValue: 90 },
                { monthDate: new Date(`${year}-12-01T00:00:00Z`), plantValue: 90, targetValue: 95.17, companyValue: 90 }
              ],
              [{}], [], [], [], [{}], [], [{}], [{}],
              catalog.map((p) => ({ id: p.id, weight: p.onsWeight }))
            ]
          };
        }
        if (statement.includes('#UgSager')) {
          return {
            recordsets: [
              [{}], [{}], [], [{}], [], [], [{}],
              catalog.map((p) => ({ id: p.id, name: p.name, value: 0.90 })),
              [], []
            ]
          };
        }
        return { recordset: [], recordsets: [] };
      }
    })
  }));

  const {
    listCurrentYearAvailabilityProjection,
    listExecutiveKpis,
    listCurrentYearTeifaTeipHistory
  } = require('../backend/repositories/performanceRepository');
  const { getPlantDashboard } = require('../backend/repositories/plantDashboardRepository');
  const { getUgDynamicData } = require('../backend/repositories/UGRepository');

  // 1. Visão CTG — Projeção DEZ, Evolução ID e Evolução FID (todas as usinas + CTG)
  const projection = await listCurrentYearAvailabilityProjection();
  for (const p of catalog) {
    const exp = expectedByPlant.get(p.id);
    const barItem = projection.items.find((item) => item.id === p.id);
    const idPlant = projection.history.plants.find((item) => item.id === p.id);
    const fidPlant = projection.fidHistory.plants.find((item) => item.id === p.id);
    assert.ok(Math.abs(barItem.value - exp.dec.id_verificado * 100) < 1e-10, `ID_DEZ divergente em ${p.acronym}`);
    assert.ok(Math.abs(idPlant.values[10] - exp.nov.id_verificado * 100) < 1e-10, `ID NOV divergente em ${p.acronym}`);
    assert.ok(Math.abs(idPlant.values[11] - exp.dec.id_verificado * 100) < 1e-10, `ID DEZ divergente em ${p.acronym}`);
    assert.ok(Math.abs(fidPlant.values[10] - exp.nov.fid_bruto) < 1e-10, `FID NOV divergente em ${p.acronym}`);
    assert.ok(Math.abs(fidPlant.values[11] - exp.dec.fid_bruto) < 1e-10, `FID DEZ divergente em ${p.acronym}`);
  }
  assert.ok(Math.abs(projection.history.values[11] - expectedCtgDecId * 100) < 1e-10);
  assert.ok(Math.abs(projection.fidHistory.values[11] - expectedCtgDecFid) < 1e-10);

  // 2. Visão CTG — KPI executivo DISPONIBILIDADE DEZ/YYYY
  const kpis = await listExecutiveKpis();
  const expectedKpiText = `${(expectedCtgDecId * 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
  assert.equal(kpis[0].value, expectedKpiText);

  // 3. Visão CTG — TEIFa e TEIP
  const rates = await listCurrentYearTeifaTeipHistory();
  for (const p of catalog) {
    const exp = expectedByPlant.get(p.id);
    const plantRates = rates.plants.find((item) => item.id === p.id);
    assert.equal(plantRates.teifa[11], Number((exp.dec.teifa * 100).toFixed(4)));
    assert.equal(plantRates.teip[11], Number((exp.dec.teip * 100).toFixed(4)));
  }

  // 4. Visão por Usina (uhe.html)
  const plantDash = await getPlantDashboard({ id: 1, shortName: 'Ilha Solteira', prefix: 'UHE' }, `${decYm}-15`);
  assert.ok(Math.abs(plantDash.availability.plant[0] - expectedByPlant.get(1).nov.id_verificado * 100) < 1e-10);
  assert.ok(Math.abs(plantDash.availability.plant[1] - expectedByPlant.get(1).dec.id_verificado * 100) < 1e-10);
  assert.ok(Math.abs(plantDash.availability.company[1] - expectedCtgDecId * 100) < 1e-10);

  // 5. Unidades Geradoras (UG.html)
  const ugData = await getUgDynamicData({ referenceDate: `${decYm}-15` });
  for (const p of catalog) {
    const row = ugData.availabilityByPlant.find((item) => item.name === p.name);
    assert.ok(Math.abs(row.value - expectedByPlant.get(p.id).dec.id_verificado * 100) < 1e-10);
  }
});

test('gráfico Tempo para FID = 1 alterna entre visão Anual (entre anos) e Mensal (dentro de um ano)', () => {
  const { context, options, elements } = chartContext({
    evaluatePlanPlant: (_data, { year }) => ({
      decemberSeries: [2024, 2025, 2026].map((y, idx) => ({
        year: y,
        mes: `${y}-12`,
        label: `Dez/${String(y).slice(-2)}`,
        isHistorical: y < 2026,
        id_verificado: 0.96,
        fid_bruto: 1.01,
        tempo_fid1_meses: 2 + idx,
      })),
      monthlyMetrics: Array.from({ length: 12 }, (_, monthIndex) => ({
        mes: `${year}-${String(monthIndex + 1).padStart(2, '0')}`,
        monthIndex,
        isHistorical: monthIndex < 5,
        id_verificado: 0.97,
        fid_bruto: 1.015,
        tempo_fid1_meses: 1 + monthIndex * 0.5,
      })),
    }),
  });

  elements['#fid-time-plant'] = { value: 'CEG-1', disabled: false };
  vm.runInNewContext('fidTimeData = { mes_base: "2026-06" };', context);

  context.renderFidTime();
  assert.deepEqual(Array.from(options[0].xAxis.data), ['Dez/24', 'Dez/25', 'Dez/26']);
  assert.match(options[0].tooltip.formatter([{ dataIndex: 2 }]), /Dezembro de 2026/);
  assert.equal(elements['#fid-time-year-wrap'].hidden, true);

  vm.runInNewContext('activeFidTimeMode = "monthly";', context);
  elements['#fid-time-year'].value = '2027';
  context.renderFidTime();
  assert.equal(options[1].xAxis.data.length, 12);
  assert.equal(options[1].xAxis.data[0], 'Jan/27');
  assert.equal(options[1].xAxis.data[11], 'Dez/27');
  assert.match(options[1].tooltip.formatter([{ dataIndex: 2 }]), /Março de 2027/);
  assert.equal(elements['#fid-time-year-wrap'].hidden, false);
});
