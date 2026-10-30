const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/js/availability-charts.js'), 'utf8');
const chartModule = import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const items = [
  { UHE_ID: 1, UHE: 'Jupiá', ANO: 2026, JAN: '10.5', FEV: 20, INDISPONIBILIDADE: 30.5, TotalHorasAno: 17520 },
  { UHE_ID: 2, UHE: 'Ilha Solteira', ANO: 2026, JAN: 5, FEV: null, INDISPONIBILIDADE: 5, TotalHorasAno: 26280 }
];

test('ano e todas as UHEs: barras mensais por UHE e cascata mensal com o mesmo total', async () => {
  const { buildAvailabilityChartData } = await chartModule;
  const model = buildAvailabilityChartData(items, { year: '2026' });
  assert.equal(model.labels.length, 12);
  assert.deepEqual(model.series.map((entry) => entry.name), ['Jupiá', 'Ilha Solteira']);
  assert.deepEqual(model.series[0].values.slice(0, 3), [10.5, 20, 0]);
  assert.deepEqual(model.contributions.slice(0, 3), [15.5, 20, 0]);
  assert.equal(model.total, 35.5);
  assert.equal(model.totalLabel, 'Total 2026');
});

test('ano e uma UHE: soma horas por UG, sem usar as horas possíveis do ano', async () => {
  const { buildAvailabilityChartData } = await chartModule;
  const units = [
    { ...items[0], UG_ID: 101, UG: 'UG 01', INDISPONIBILIDADE: '20.5' },
    { ...items[0], UG_ID: 102, UG: 'UG 02', INDISPONIBILIDADE: 8 },
    { ...items[0], UG_ID: 101, UG: 'UG 01', INDISPONIBILIDADE: 2 }
  ];
  const model = buildAvailabilityChartData(units, { year: '2026', plant: '1', plantName: 'Jupiá' });
  assert.deepEqual(model.labels, ['UG 01', 'UG 02']);
  assert.deepEqual(model.series[0].values, [22.5, 8]);
  assert.deepEqual(model.contributions, [22.5, 8]);
  assert.equal(model.total, 30.5);
  assert.match(model.barsTitle, /UG.*Jupiá.*2026/);
});

test('todos os anos, com todas as UHEs ou uma UHE: agrupa e ordena os anos', async () => {
  const { buildAvailabilityChartData } = await chartModule;
  const history = [...items, { ...items[0], ANO: 2025, INDISPONIBILIDADE: 10 }];
  const all = buildAvailabilityChartData(history);
  assert.deepEqual(all.labels, ['2025', '2026']);
  assert.deepEqual(all.series[0].values, [10, 35.5]);
  assert.deepEqual(all.contributions, [10, 35.5]);
  assert.equal(all.total, 45.5);
  assert.equal(all.totalLabel, 'Total geral');
  const plant = buildAvailabilityChartData(history.filter((item) => item.UHE_ID === 1), { plant: '1', plantName: 'Jupiá' });
  assert.deepEqual(plant.labels, ['2025', '2026']);
  assert.deepEqual(plant.contributions, [10, 30.5]);
  assert.equal(plant.total, 40.5);
  assert.match(plant.barsTitle, /Jupiá/);
});

test('sem registros é diferente de registros com zero horas de paradas', async () => {
  const { buildAvailabilityChartData } = await chartModule;
  for (const selection of [{}, { year: '2026' }, { plant: '1' }, { year: '2026', plant: '1' }]) {
    const empty = buildAvailabilityChartData([], selection);
    assert.equal(empty.empty, true);
    assert.equal(empty.total, 0);
  }
  const zero = buildAvailabilityChartData([{ ANO: 2026, INDISPONIBILIDADE: null }]);
  assert.equal(zero.empty, false);
  assert.deepEqual(zero.contributions, [0]);
});
