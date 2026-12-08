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

function chartContext() {
  const options = [];
  const elements = {};
  const context = {
    createToast: () => () => {},
    document: {
      documentElement: { dataset: {} },
      querySelector: selector => elements[selector] ||= {}
    },
    window: { echarts: { init: () => ({ setOption: option => options.push(option) }) } }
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
  assert.equal(options[1].series[0].label.formatter({ value: 95 }), '95,0%');
  assert.equal(options[1].yAxis.interval, 1);
});
