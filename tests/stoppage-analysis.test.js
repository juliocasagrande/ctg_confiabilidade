'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  classifySagerStoppage,
  computeEmergencyUrgencyStats,
  computeSimultaneity,
  computeAdherenceStats
} = require('../backend/repositories/stoppageAnalysisRepository');

const chartsSource = fs.readFileSync(path.join(__dirname, '../public/js/availability-charts.js'), 'utf8');
const chartModulePromise = import(`data:text/javascript;base64,${Buffer.from(chartsSource).toString('base64')}`);

test('classifySagerStoppage: ignora conveniência operativa (DCO/NOR) e queda útil (GRE), mantém paradas e restrições', () => {
  const dcoNor = classifySagerStoppage({
    ugId: 1, plantId: 1, estado: 'DCO', condicao: 'NOR', origem: '', hrd: 120, hdp: 0, hdf: 0, hedf: 0, hedp: 0
  });
  assert.equal(dcoNor, null);

  const dcoGre = classifySagerStoppage({
    ugId: 1, plantId: 1, estado: 'DCO', condicao: 'RFO', origem: 'GRE', hrd: 200, hdp: 0, hdf: 0, hedf: 0, hedp: 0
  });
  assert.equal(dcoGre, null);

  const dprGim = classifySagerStoppage({
    ugId: 1, plantId: 1, powerMw: 100, ano: 2026, mes: 3,
    inicio: '2026-03-01T00:00:00Z', termino: '2026-03-02T00:00:00Z',
    estado: 'DPR', condicao: '', origem: 'GIM', hdp: 0, hdf: 0, hedf: 0, hedp: 0, hrd: 24, hdce: 0
  });
  assert.equal(dprGim.typeCode, 'DPR');
  assert.equal(dprGim.expurgo, 24);
  assert.equal(dprGim.liquido, 0);
  assert.equal(dprGim.isShutdown, true);

  const hedfRow = classifySagerStoppage({
    ugId: 2, plantId: 1, powerMw: 150, ano: 2026, mes: 5,
    inicio: '2026-05-10T00:00:00Z', termino: '2026-05-10T10:00:00Z',
    estado: 'LIG', condicao: 'RFO', origem: 'GUM', hdp: 0, hdf: 0, hedf: 4.5, hedp: 0, hrd: 0, hdce: 0
  });
  assert.equal(hedfRow.typeCode, 'HEDF');
  assert.equal(hedfRow.nature, 'forced');
  assert.equal(hedfRow.isShutdown, false);
  assert.equal(hedfRow.liquido, 4.5);
  assert.equal(hedfRow.mwhLiquid, 675);
});

test('computeEmergencyUrgencyStats: calcula (DEM+DUR)/Total em duração e quantidade com deduplicação de virada de mês', () => {
  const make = (overrides) => classifySagerStoppage({
    ugId: 10, plantId: 1, plantName: 'Jupiá', plantAcronym: 'JUP', powerMw: 100,
    ano: 2026, mes: 1, condicao: '', origem: 'GUM',
    hdp: 0, hedp: 0, hdf: 0, hedf: 0, hrd: 0, hdce: 0,
    ...overrides
  });

  // 1 evento DPR que cruza Jan->Fev (deve contar como 1 evento de 40h, não 2)
  const rows = [
    make({ estado: 'DPR', numeroOns: 'ONS-1', inicio: '2026-01-31T00:00:00Z', termino: '2026-02-01T00:00:00Z', hdp: 24, mes: 1 }),
    make({ estado: 'DPR', numeroOns: 'ONS-1', inicio: '2026-02-01T00:00:00Z', termino: '2026-02-01T16:00:00Z', hdp: 16, mes: 2 }),
    // 1 evento DUR de 15h
    make({ ugId: 11, estado: 'DUR', numeroOns: 'ONS-2', inicio: '2026-02-05T00:00:00Z', termino: '2026-02-05T15:00:00Z', hdp: 15, mes: 2 }),
    // 1 evento DEM de 5h
    make({ ugId: 12, estado: 'DEM', numeroOns: 'ONS-3', inicio: '2026-02-06T00:00:00Z', termino: '2026-02-06T05:00:00Z', hdf: 5, mes: 2 }),
    // 1 evento DAU de 20h
    make({ ugId: 13, estado: 'DAU', numeroOns: 'ONS-4', inicio: '2026-02-07T00:00:00Z', termino: '2026-02-07T20:00:00Z', hdf: 20, mes: 2 })
  ];

  const stats = computeEmergencyUrgencyStats(rows);
  // Total = 4 eventos distintos (1 DPR, 1 DUR, 1 DEM, 1 DAU) e 80h totais
  // DEM + DUR = 2 eventos e 20h => 25.0% em duração e 50.0% em quantidade
  assert.equal(stats.totalShutdownCount, 4);
  assert.equal(stats.emergencyUrgencyCount, 2);
  assert.equal(stats.totalShutdownHours, 80);
  assert.equal(stats.emergencyUrgencyHours, 20);
  assert.equal(stats.durationPct, 25);
  assert.equal(stats.countPct, 50);
});

test('computeSimultaneity: identifica pico simultâneo de UGs e MW corretamente', () => {
  const sim = computeSimultaneity([
    { ugId: 1, powerMw: 170, startMs: Date.parse('2026-05-01T00:00:00Z'), endMs: Date.parse('2026-05-05T00:00:00Z') },
    { ugId: 2, powerMw: 170, startMs: Date.parse('2026-05-02T00:00:00Z'), endMs: Date.parse('2026-05-04T00:00:00Z') },
    { ugId: 3, powerMw: 110, startMs: Date.parse('2026-05-03T00:00:00Z'), endMs: Date.parse('2026-05-06T00:00:00Z') },
    // Intervalo contíguo não deve somar com o fim do anterior
    { ugId: 4, powerMw: 50, startMs: Date.parse('2026-05-06T00:00:00Z'), endMs: Date.parse('2026-05-07T00:00:00Z') }
  ]);
  assert.equal(sim.peakSimultaneousUnits, 3);
  assert.equal(sim.peakSimultaneousMw, 450);
  assert.equal(sim.byMonth.get('2026-05').peakUnits, 3);
  assert.equal(sim.byMonth.get('2026-05').peakMw, 450);
});

test('computeAdherenceStats: calcula desvios de duração, estouros, reprogramações e cancelamentos', () => {
  const adh = computeAdherenceStats([
    {
      plantId: 1, plantName: 'Jupiá', type: 'MPP1', currentStatus: 'Executado',
      baseDays: 10, currentDays: 15, revisionCount: 2, rescheduledStates: 1,
      baseStart: '2026-01-10', currentStart: '2026-01-15'
    },
    {
      plantId: 1, plantName: 'Jupiá', type: 'MPP0', currentStatus: 'Executado',
      baseDays: 10, currentDays: 10, revisionCount: 1, rescheduledStates: 0,
      baseStart: '2026-02-01', currentStart: '2026-02-01'
    },
    {
      plantId: 2, plantName: 'Ilha Solteira', type: 'MPAIE', currentStatus: 'Cancelado',
      baseDays: 5, currentDays: 5, revisionCount: 2, rescheduledStates: 0
    }
  ]);
  assert.equal(adh.summary.totalPlans, 2);
  assert.equal(adh.summary.executedCount, 2);
  assert.equal(adh.summary.canceledCount, 1);
  assert.equal(adh.summary.overrunCount, 1);
  assert.equal(adh.summary.plannedDaysBase, 20);
  assert.equal(adh.summary.executedDays, 25);
  assert.equal(adh.summary.durationDeviationPct, 25);
  assert.equal(adh.summary.rescheduledPct, 50);
});

test('buildStoppageWaterfallModel: suporta agrupamento por mês, natureza e usina com totais consistentes', async () => {
  const { buildStoppageWaterfallModel } = await chartModulePromise;
  const payload = {
    filters: { startYear: 2026, endYear: 2026 },
    kpis: { dprHours: 100, durHours: 40, dcaHours: 10, hedpHours: 5, hdfHours: 30, hedfHours: 15 },
    monthlySeries: [
      { label: 'Jan', totalLiquid: 80 },
      { label: 'Fev', totalLiquid: 120 }
    ],
    byPlant: [
      { acronym: 'ILS', usina: 'Ilha Solteira', totalLiquid: 140 },
      { acronym: 'JUP', usina: 'Jupiá', totalLiquid: 60 }
    ]
  };
  const m = buildStoppageWaterfallModel(payload, 'month');
  const n = buildStoppageWaterfallModel(payload, 'nature');
  const p = buildStoppageWaterfallModel(payload, 'plant');
  assert.equal(m.total, 200);
  assert.equal(n.total, 200);
  assert.equal(p.total, 200);
  assert.equal(n.labels.length, 5);
  assert.deepEqual(p.labels, ['ILS', 'JUP']);
});
