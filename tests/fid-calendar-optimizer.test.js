const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { before, describe, test } = require('node:test');
const ExcelJS = require('exceljs');
const createHighs = require('highs');
const configs = require('../backend/config/plants_stochastic_config.json');
const { buildFidCalendarWorkbookBuffer, parseFidEventsWorkbookBuffer } = require('../backend/services/fidExcelService');
const { computeOnsDatasetFromParquets, readStochasticOnsHours } = require('../backend/services/onsSyncService');
const { PAGE_APPLICATIONS } = require('../backend/services/authorizationService');

const model = import('../public/js/fid-calendar-optimizer-model.mjs');
const inputs = import('../public/js/fid-stochastic-input.mjs');
const catalogPath = process.env.FID_JUPIA_CATALOG;
const DAY = 86_400_000;

let solver;
before(async () => {
  solver = await createHighs();
});

async function sample(catalog, manual) {
  const plant = { cod_ceg: 'UHE.TEST', usina: 'Usina de teste' };
  const { plantAssumptions } = await inputs;
  const ugs = [1, 2, 3].map((ug) => ({ cod_ceg: plant.cod_ceg, ug, potencia_mw: 50 }));
  return {
    data: { ugs, horas: ugs.map((unit) => ({ ...unit, data: '2026-12-01', HP: 744 })) },
    plant, catalog, manual, config: plantAssumptions(plant)
  };
}

const job = (id, ug, inicio, termino, hdp, tipo = 'MPP0') => ({ id, ug, tipo, inicio, termino, hdp });

function validateAssignments(result, input, maxUnits = 3) {
  assert.equal(result.catalog.length, input.catalog.length);
  for (const [index, event] of result.catalog.entries()) {
    const original = input.catalog[index];
    assert.equal(event.id, original.id);
    assert.equal(event.hdp, original.hdp);
    assert.equal(Date.parse(event.termino) - Date.parse(event.inicio), Date.parse(original.termino) - Date.parse(original.inicio));
    if (event.tipo === 'MOD') assert.deepEqual(event, original);
  }
  for (const unit of result.units) {
    const tasks = result.timeline.filter((task) => task.units.includes(unit)).map(({ after }) => after);
    tasks.sort((a, b) => a.inicio.localeCompare(b.inicio));
    assert.ok(tasks.every((item, index) => !index || item.inicio > tasks[index - 1].termino), `Sobreposição na UG ${unit}`);
  }
  for (const { mes } of result.series) {
    const heavy = result.timeline.filter(({ after }) => (after.hdp >= 240 || after.tipo === 'MOD')
      && after.inicio.slice(0, 7) <= mes && after.termino.slice(0, 7) >= mes);
    const ugs = heavy.flatMap(({ units }) => units);
    assert.equal(new Set(ugs).size, ugs.length, `Paradas pesadas da mesma UG em ${mes}`);
    assert.ok(ugs.length <= maxUnits, `Limite de UGs em ${mes}`);
  }
}

test('solver respeita capacidade, duração, blackout, tarefas fixas e UGs', async () => {
  const { optimizeCalendar } = await model;
  const payload = await sample([
    job('fixa', 1, '2027-01-01', '2027-01-10', 240),
    job('A', 1, '2027-01-01', '2027-01-10', 240),
    job('B', 2, '2027-01-01', '2027-01-10', 240),
    job('C', 3, '2027-01-25', '2027-02-03', 240)
  ]);
  const result = optimizeCalendar(solver, payload, { ceiling: 480, maxUnits: 2, blackout: ['2027-02'], locks: ['fixa'] });
  assert.equal(result.status, 'optimal');
  assert.ok(result.peakOptimized <= 480);
  assert.deepEqual(result.catalog[0], payload.catalog[0]);
  for (const event of result.catalog.slice(1)) {
    assert.equal(event.inicio.slice(0, 4), '2027');
    assert.notEqual(event.inicio.slice(0, 7), '2027-02');
    assert.notEqual(event.termino.slice(0, 7), '2027-02');
  }
  validateAssignments(result, payload, 2);
});

test('teto inferior às horas fixas retorna a menor ampliação viável e identifica o mês', async () => {
  const { optimizeCalendar } = await model;
  const payload = await sample([job('fixa', 1, '2027-01-01', '2027-01-10', 240)]);
  const result = optimizeCalendar(solver, payload, { ceiling: 100, locks: ['fixa'] });
  assert.equal(result.status, 'relaxed');
  assert.equal(result.peakOptimized, 240);
  assert.deepEqual(result.diagnostics, [{ code: 'capacity', month: '2027-01', hours: 240, fixedHours: 240 }]);
});

test('distingue janela bloqueada, sobreposição fixa e limite de UGs', async () => {
  const { optimizeCalendar } = await model;
  const jobs = [
    job('A', 1, '2027-01-01', '2027-01-10', 240),
    job('B', 2, '2027-01-01', '2027-01-10', 240),
    job('C', 3, '2027-01-01', '2027-01-10', 240)
  ];
  const payload = await sample(jobs);
  const blackout = ['2027-02', '2027-03'];
  const limited = optimizeCalendar(solver, payload, { ceiling: 1000, window: 'pm2', maxUnits: 2, blackout });
  assert.equal(limited.status, 'infeasible');
  assert.equal(limited.diagnostics[0].code, 'unit_limit');
  const noWindow = optimizeCalendar(solver, payload, { window: 'pm2', blackout: ['2027-01', ...blackout] });
  assert.ok(noWindow.diagnostics.every(({ code, reasons }) => code === 'no_window' && reasons.includes('blackout')));
  const conflict = optimizeCalendar(solver, await sample([jobs[0], { ...jobs[1], ug: 1 }]), { locks: ['A', 'B'] });
  assert.equal(conflict.diagnostics[0].code, 'fixed_overlap');
});

test('preserva edições manuais e resolve configurações de usinas com campos opcionais', async () => {
  const { optimizeCalendar } = await model;
  const { plantAssumptions } = await inputs;
  const config = plantAssumptions({ usina: 'UHE Salto Grande' }, configs);
  assert.equal(config.isDefault, false);
  assert.ok(Array.isArray(config.mod_ugs));
  assert.equal(config.aplica_aji, false);
  assert.equal(config.mes_corte_aji, null);
  const catalog = [job('editada', 1, '2027-01-01', '2027-01-10', 240)];
  const payload = await sample(catalog, { '2027-01|1': { HDP: 300 } });
  const result = optimizeCalendar(solver, payload, { ceiling: 400 });
  assert.equal(result.status, 'optimal');
  assert.deepEqual(result.catalog, catalog);
  assert.equal(result.series[0].hdpOptimized, 300);
});

test('grava as datas do MILP em uma cópia com intervenções oficiais e simuladas', async () => {
  const { optimizeCalendar } = await model;
  const { scenarioInterventions, prepareStochasticInput } = await inputs;
  const { normalizeScenario } = await import('../public/js/fid-scenario-model.mjs');
  const { buildOptimizedScenarioPayload } = await import('../public/js/fid-calendar-scenario.mjs');
  const { runStochasticSuite } = await import('../public/js/fid-stochastic-engine.mjs');
  const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');
  const payload = await sample([]);
  const { data, plant } = payload;
  plant.plantId = 1;
  plant.id_referencia = 0.95;
  Object.assign(data, {
    usinas: [plant], mes_base: '2026-12',
    manutencoes_eventos: [7, 8, 9].map((id) => ({
      id_evento: id, cod_ceg: plant.cod_ceg, numero_ug: 1, tipo_manut: 'MPP1',
      data_inicio: id === 9 ? '2027-06-01' : '2027-01-01', data_fim: id === 9 ? '2027-06-10' : '2027-01-10',
      horas_brutas: 240, expurgo_horas: 12, destino_expurgo: 'HRD'
    }))
  });
  const partial = { enabled: true, weekdayStart: '07:00', weekdayEnd: '19:00' };
  const source = normalizeScenario({
    id: 51, nome: 'Estudo', plantId: 1, cod_ceg: plant.cod_ceg,
    config: { idRefPct: 96, periodosReferencia: [{ inicio: '2027-04', idRefPct: 95 }],
      oficialExclusoes: [8], edicoesManuais: { '2027-09|1': { HDP: 40 } } },
    eventos: [{ _uid: 'simulada', ugs: [2, 3], tipo_codigo: 'MPP2', inicio: '2027-01-11', termino: '2027-01-22',
      horas_brutas: 144, partial_schedule: partial }]
  }, data);
  payload.catalog = scenarioInterventions(data, plant, source);
  payload.manual = source.edicoesManuais;
  payload.config = { ...payload.config, idr: source.idRefPct / 100, periodosReferencia: source.periodosReferencia };
  const result = optimizeCalendar(solver, payload, { ceiling: 300, maxUnits: null, blackout: ['2027-01'], locks: ['official:9'] });
  assert.equal(result.status, 'optimal');
  assert.deepEqual(result.changes.map(({ before }) => before.id).sort(), ['official:7', 'sim:simulada']);
  const copy = buildOptimizedScenarioPayload(data, plant, source, result, 'Estudo otimizado');
  assert.doesNotThrow(() => parseScenarioPayload(copy));
  assert.equal(copy.id, undefined);
  assert.deepEqual(copy.config.oficialExclusoes, [7, 8]);
  assert.deepEqual(source.oficialExclusoes, [8]);
  assert.equal(source.eventos[0].data_inicio, '2027-01-11');
  assert.deepEqual(copy.config.edicoesManuais, source.edicoesManuais);
  assert.deepEqual(copy.config.periodosReferencia, source.periodosReferencia);
  assert.deepEqual(copy.eventos[0].ugs, [2, 3]);
  assert.equal(copy.eventos[0].partial_schedule.weekdayEnd, '19:00');
  assert.equal(copy.eventos[1].expurgo_horas, 12);

  const savedCatalog = scenarioInterventions(data, plant, normalizeScenario(copy, data));
  const schedule = (catalog) => prepareStochasticInput({ ...payload, catalog, useHistoricalHdp: false });
  assert.deepEqual(schedule(savedCatalog).units, schedule(result.catalog).units);
  const suite = runStochasticSuite(schedule(savedCatalog), payload.config, undefined, { n: 64 });
  assert.equal(suite.analyses[0].projecao[0].idr, 0.96);
  assert.equal(suite.analyses[0].projecao.find(({ mes }) => mes === '2027-04').idr, 0.95);
  const officialCopy = buildOptimizedScenarioPayload(data, plant, null, {
    ...result, changes: result.changes.filter(({ before }) => before.id === 'official:7')
  }, 'SGI otimizado');
  assert.deepEqual(officialCopy.config.oficialExclusoes, [7]);
  assert.equal(officialCopy.eventos.length, 1);
});

test('duração ajustada ocupa a UG e distribui as horas pelos meses da cópia salva', async () => {
  const { inspectCalendar, optimizeCalendar } = await model;
  const { scenarioInterventions } = await inputs;
  const { normalizeScenario, buildScenarioMergedEditions } = await import('../public/js/fid-scenario-model.mjs');
  const { buildOptimizedScenarioPayload } = await import('../public/js/fid-calendar-scenario.mjs');
  const { parseScenarioPayload } = require('../backend/repositories/fidSimulatorRepository');
  const payload = await sample([]);
  const { data, plant } = payload;
  plant.plantId = 1;
  const official = (id, ug, date, gross, excluded = 0) => ({
    id_evento: id, cod_ceg: plant.cod_ceg, numero_ug: ug, tipo_manut: 'MPP1',
    data_inicio: date, data_fim: date, horas_brutas: gross, expurgo_horas: excluded, destino_expurgo: 'HRD'
  });
  Object.assign(data, {
    usinas: [plant], mes_base: '2026-12', manutencoes_mensal: [],
    manutencoes_eventos: [
      official(1577, 1, '2026-12-10', 35.7), official(1578, 1, '2027-01-31', 36, 12),
      official(1579, 3, '2027-03-31', 130)
    ]
  });
  const source = normalizeScenario({
    cod_ceg: plant.cod_ceg, config: { idRefPct: 96 },
    eventos: [{ _uid: 'simulada', ug: 2, inicio: '2027-02-10', termino: '2027-02-10', horas_brutas: 25 }]
  }, data);
  payload.catalog = scenarioInterventions(data, plant, source);
  const inspection = inspectCalendar(payload);
  assert.deepEqual(inspection.adjustments.map(({ id, inHorizon, termino }) => [id, inHorizon, termino]), [
    ['official:1578', true, '2027-02-01'], ['sim:simulada', true, '2027-02-11'],
    ['official:1579', true, '2027-04-05'], ['official:1577', false, '2026-12-11']
  ]);

  const overlapping = { ...payload, catalog: [...payload.catalog, job('vizinha', 1, '2027-02-01', '2027-02-01', 12)] };
  assert.equal(optimizeCalendar(solver, overlapping, { ceiling: 300 }).diagnostics[0].code, 'fixed_overlap');
  const result = optimizeCalendar(solver, payload, { ceiling: 300, blackout: ['2027-01', '2027-03'] });
  assert.equal(result.status, 'optimal');
  assert.deepEqual(result.series.slice(0, 2).map(({ hdpOptimized }) => hdpOptimized), [6, 43]);
  assert.notEqual(result.changes[0].after.inicio, '2027-03-31');
  const copy = buildOptimizedScenarioPayload(data, plant, source, result, 'Estudo otimizado');
  assert.doesNotThrow(() => parseScenarioPayload(copy));
  assert.deepEqual(copy.config.oficialExclusoes, [1578, 1579]);
  assert.equal(copy.eventos.find(({ _uid }) => _uid === 'milp-official-1578').termino, '2027-02-01');
  assert.equal(copy.eventos.find(({ _uid }) => _uid === 'simulada').termino, '2027-02-11');
  assert.equal(source.eventos[0].data_fim, '2027-02-10');
  assert.equal(data.manutencoes_eventos[1].data_fim, '2027-01-31');

  const { merged, avisos } = buildScenarioMergedEditions(data, normalizeScenario(copy, data));
  assert.deepEqual(avisos, []);
  assert.equal(merged['2027-01|1'].HDP, 6);
  assert.equal(merged['2027-01|1'].HRD, 12);
  assert.equal(merged['2027-02|1'].HDP, 18);
  assert.equal(merged['2027-02|2'].HDP, 25);
});

test('Excel contém datas e valores numéricos e a subpágina exige acesso ao Simulador FID', async () => {
  const buffer = await buildFidCalendarWorkbookBuffer({ rows: [{
    ug: 'UG-03', tipo: 'MPP0', hours: 960, originalMonth: '2027-04', optimizedMonth: '2027-06',
    delta: 2, reason: 'Após o corte AjI'
  }] });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.getWorksheet('Realocações');
  assert.equal(sheet.getCell('C2').value, 960);
  assert.equal(sheet.getCell('D2').value.toISOString(), '2027-04-01T00:00:00.000Z');
  assert.equal(sheet.getCell('F2').value, 2);
  assert.deepEqual(PAGE_APPLICATIONS['/fid-calendar-optimizer.html'], { application: 'ENGENHARIA', module: 'SIMULADOR_FID' });
});

// A aproximação de referência do MILP.md atribui o HDP móvel integralmente ao mês de início.
// Esta correção reproduz esse rateio apenas na validação, mantendo o calendário real por data na aplicação.
function startMonthDifference(events, cut, start, end) {
  return events.reduce((difference, event) => {
    const days = (Date.parse(event.termino) + DAY - Date.parse(event.inicio)) / DAY;
    const overlap = Math.max(0, Math.min(end, Date.parse(event.termino) + DAY) - Math.max(start, Date.parse(event.inicio)));
    return difference + event.hdp * (Number(event.inicio.slice(0, 7) <= cut) - overlap / DAY / days);
  }, 0);
}

describe('Benchmark MILP.md · UHE Jupiá', { skip: !catalogPath && 'Informe FID_JUPIA_CATALOG com a planilha de Jupiá' }, () => {
  let payload;
  let result;
  let expectedStartMonthGains;

  before(async () => {
    const { normalizeScenario } = await import('../public/js/fid-scenario-model.mjs');
    const { plantAssumptions, scenarioInterventions } = await inputs;
    const { optimizeCalendar } = await model;
    const [base, horas, workbook] = await Promise.all([computeOnsDatasetFromParquets(), readStochasticOnsHours(), fs.readFile(catalogPath)]);
    const plant = base.usinas.find(({ cod_ceg }) => cod_ceg === 'UHE.PH.SP.001282-3.01');
    const ugs = base.ugs.filter(({ cod_ceg }) => cod_ceg === plant.cod_ceg);
    const { items, warnings } = await parseFidEventsWorkbookBuffer(workbook, { ugs });
    assert.deepEqual(warnings, []);
    const data = { ...base, horas, ugs };
    const scenario = normalizeScenario({ cod_ceg: plant.cod_ceg, config: { incluirPlano: false }, eventos: items }, data);
    const config = { ...plantAssumptions(plant, configs), mes_corte_aji: 4, gag_om_mi: 480 };
    assert.equal(config.teif_ref, 0.03190);
    assert.equal(config.ip_ref, 0.05923);
    const catalog = scenarioInterventions(data, plant, scenario);
    payload = { data, plant, catalog, config };
    result = optimizeCalendar(solver, payload, { ceiling: 1500, window: 'same_year', lockMod: true });
    assert.equal(result.status, 'optimal');
    assert.deepEqual(result.cuts.map(({ mes }) => mes), ['2027-04', '2028-04']);
    const { moverMes, horasMes } = await import('../public/js/fid-engine.mjs');
    const moved = result.timeline.filter(({ fixed }) => !fixed);
    expectedStartMonthGains = result.cuts.map(({ mes, idvOriginal, idvOptimized }) => {
      const first = moverMes(mes, -59);
      const firstFuture = result.series[0].mes;
      const hpHistorical = horas.filter((row) => row.cod_ceg === plant.cod_ceg && row.data >= first)
        .reduce((sum, row) => sum + row.HP, 0);
      const hpFuture = result.series.filter((row) => row.mes <= mes)
        .reduce((sum, row) => sum + horasMes(row.mes) * ugs.length, 0);
      const start = Date.parse(`${firstFuture}-01`);
      const end = Date.parse(`${moverMes(mes, 1)}-01`);
      const adjustment = startMonthDifference(moved.map(({ before }) => before), mes, start, end)
        - startMonthDifference(moved.map(({ after }) => after), mes, start, end);
      return ((idvOptimized - idvOriginal) + adjustment / (hpHistorical + hpFuture)) * 100;
    });
  });

  test('otimização, pico mensal, UGs e modernizações', () => {
    assert.equal(result.peakOriginal, 2064);
    assert.ok(result.peakOptimized <= 1500);
    assert.deepEqual(result.catalog.filter(({ tipo }) => tipo === 'MOD').map(({ ug }) => Number(ug)).sort(), [7, 9]);
    validateAssignments(result, payload);
  });

  test('ganhos nos cortes com o rateio real e com a convenção mensal do benchmark', (t) => {
    const actual = result.cuts.map(({ idvOriginal, idvOptimized }) => (idvOptimized - idvOriginal) * 100);
    assert.ok(actual[0] >= 0.145);
    assert.ok(actual[1] >= 0.08);
    assert.ok(Math.abs(expectedStartMonthGains[0] - 0.26) < 0.02);
    assert.ok(Math.abs(expectedStartMonthGains[1] - 0.14) < 0.02);
    t.diagnostic(JSON.stringify({
      solverMs: result.elapsedMs, originalPeak: result.peakOriginal, optimizedPeak: result.peakOptimized,
      cuts: result.cuts, actualGainsPp: actual, referenceGainsPp: expectedStartMonthGains
    }));
  });

  test('300 h/mês retorna relaxamento verificável', async () => {
    const { optimizeCalendar } = await model;
    const relaxed = optimizeCalendar(solver, payload, { ceiling: 300 });
    assert.equal(relaxed.status, 'relaxed');
    assert.ok(relaxed.diagnostics.some(({ fixedHours }) => fixedHours > 300));
    assert.ok(relaxed.peakOptimized >= Math.max(...relaxed.diagnostics.map(({ fixedHours }) => fixedHours)));
    validateAssignments(relaxed, payload);
  });
});
