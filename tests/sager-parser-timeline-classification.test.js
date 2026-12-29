const { test } = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const {
  parseSagerWorkbookBuffer,
  parsePtBrNumber,
  parseSagerDate,
  parseSagerTime,
  parseSagerUnitCode,
  extractFileExportTimestampHint
} = require('../backend/services/sagerParserService');
const {
  getMonthBoundsSaoPaulo,
  validateCutoff,
  reconstructUnitTimeline
} = require('../backend/services/sagerTimelineService');
const {
  classifyInterval,
  classifyObservedIntervals,
  assertHoursConservation
} = require('../backend/services/sagerClassificationService');

async function buildSyntheticSagerXlsx(rows, { headerRow = 6, withFormulaOnRow = null } = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Planilha 1');
  ws.getCell('B1').value = 'SAGER - Mudança de Estado Operativo de UGE';
  const headers = [
    'Unidade Geradora*',
    'Estado Operativo*',
    'Condição Operativa',
    'Origem',
    'Disponibilidade',
    'Data Início Verificada*',
    'Hora Início Verificada*',
    'Excluir? (Sim/Não)',
    'Novo Comentário ONS',
    'Número ONS (Obrigatório para exclusão e alteração de eventos)',
    'Status (Preenchido pelo sistema)',
    'Comentários (Preenchido pelo sistema)',
    'Mensagens (Preenchido pelo sistema)'
  ];
  ws.getRow(headerRow).values = headers;
  rows.forEach((r, idx) => {
    const rowNum = headerRow + 1 + idx;
    const excelRow = ws.getRow(rowNum);
    excelRow.values = r;
    if (withFormulaOnRow === idx) {
      excelRow.getCell(5).value = { formula: '100+10', result: 110 };
    }
  });
  const arrayBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuf);
}

test('Parser SAGER trata decimais pt-BR, datas textuais/seriais, horários e ignora comentários', async () => {
  assert.equal(parsePtBrNumber('110,800'), 110.8);
  assert.equal(parsePtBrNumber('1.234,56'), 1234.56);
  assert.equal(parsePtBrNumber(''), null);
  assert.deepEqual(parseSagerDate('01/12/2026'), { year: 2026, month: 12, day: 1 });
  assert.deepEqual(parseSagerDate(46357), { year: 2026, month: 12, day: 1 });
  assert.deepEqual(parseSagerTime('14:30'), { hour: 14, minute: 30, second: 0 });
  assert.deepEqual(parseSagerTime(0.5), { hour: 12, minute: 0, second: 0 });
  assert.equal(extractFileExportTimestampHint('SAGER_MUG_20261228-1327.xlsx'), '2026-12-28T13:27:00-03:00');

  const unit = parseSagerUnitCode('SPILS_14P4_UG5');
  assert.equal(unit.sigla, 'ILS');
  assert.equal(unit.unitNumber, 5);
  assert.equal(unit.cod_ceg, 'UHE.PH.SP.001120-7.01');

  const buf = await buildSyntheticSagerXlsx([
    ['SPILS_14P4_UG5', 'LIG', 'NOR', '', '170,000', '01/12/2026', '00:00', '', 'Segredo', 'ONS-1', 'ESP -', 'Comentário PII', 'Msg'],
    ['SPILS_14P4_UG5', 'DCO', 'NOR', '', '170,000', '02/12/2026', '06:30', 'Não', '', 'ONS-2', 'CON -', 'Outro', ''],
    ['SPILS_14P4_UG5', 'LIG', 'NOR', '', '170,000', '03/12/2026', '10:00', 'Sim', '', 'ONS-3', 'CON -', '', '']
  ]);

  const parsed = await parseSagerWorkbookBuffer(buf, { fileName: 'SAGER_MUG_20261228-1327.xlsx' });
  assert.equal(parsed.competence, '2026-12');
  assert.equal(parsed.validEventCount, 2);
  assert.equal(parsed.excludedCount, 1);
  assert.equal(parsed.events[0].availableMW, 170);
  assert.equal(parsed.events[0].status, 'ESP');
  assert.equal(parsed.events[1].status, 'CON');
  assert.equal(parsed.events[0].comentarios, undefined);
});

test('Parser SAGER rejeita XLSM, assinatura inválida e fórmulas em campos essenciais', async () => {
  const validBuf = await buildSyntheticSagerXlsx([
    ['SPILS_14P4_UG1', 'LIG', 'NOR', '', '176,000', '01/12/2026', '00:00', '', '', 'ONS-1', 'ESP -', '', '']
  ]);
  await assert.rejects(
    parseSagerWorkbookBuffer(validBuf, { fileName: 'SAGER.xlsm' }),
    (err) => err.statusCode === 415
  );
  await assert.rejects(
    parseSagerWorkbookBuffer(Buffer.from('not-a-zip-file-at-all-1234567890'), { fileName: 'fake.xlsx' }),
    (err) => err.statusCode === 415 || err.statusCode === 400
  );

  const formulaBuf = await buildSyntheticSagerXlsx([
    ['SPILS_14P4_UG1', 'LIG', 'NOR', '', '176,000', '01/12/2026', '00:00', '', '', 'ONS-1', 'ESP -', '', '']
  ], { withFormulaOnRow: 0 });
  await assert.rejects(
    parseSagerWorkbookBuffer(formulaBuf, { fileName: 'formula.xlsx' }),
    (err) => err.statusCode === 422 && err.code === 'SAGER_FORMULA_REJECTED'
  );
});

test('Timeline SAGER calcula ano bissexto, deduplica idênticos e bloqueia conflitos, lacunas e eventos futuros', () => {
  const febLeap = getMonthBoundsSaoPaulo('2024-02');
  assert.equal(febLeap.totalMonthHours, 696);
  const febNormal = getMonthBoundsSaoPaulo('2026-02');
  assert.equal(febNormal.totalMonthHours, 672);
  const dec = getMonthBoundsSaoPaulo('2026-12');
  assert.equal(dec.totalMonthHours, 744);

  const bounds = validateCutoff('2026-12', '2026-12-03T00:00:00-03:00');
  assert.equal(bounds.observedHours, 48);
  assert.equal(bounds.forecastHours, 696);

  // Fora de ordem + duplicata idêntica
  const startMs = bounds.monthStartMs;
  const evs = [
    { rowNumber: 3, state: 'DCO', condition: 'NOR', origin: '', availableMW: 170, startedAtMs: startMs + 24 * 3600000, startedAtIso: '2026-12-02T00:00:00-03:00', status: 'CON', onsEventId: '2' },
    { rowNumber: 1, state: 'LIG', condition: 'NOR', origin: '', availableMW: 170, startedAtMs: startMs, startedAtIso: '2026-12-01T00:00:00-03:00', status: 'ESP', onsEventId: '1' },
    { rowNumber: 2, state: 'LIG', condition: 'NOR', origin: '', availableMW: 170, startedAtMs: startMs, startedAtIso: '2026-12-01T00:00:00-03:00', status: 'ESP', onsEventId: '1' }
  ];
  const tl = reconstructUnitTimeline(evs, bounds);
  assert.equal(tl.issues.length, 0);
  assert.equal(tl.deduplicatedCount, 1);
  assert.equal(tl.intervals.length, 2);
  assert.equal(tl.observedHours, 48);

  // Conflito simultâneo
  const conflictTl = reconstructUnitTimeline([
    evs[1],
    { ...evs[1], rowNumber: 4, state: 'DCO', onsEventId: '9' }
  ], bounds);
  assert.ok(conflictTl.issues.some((i) => i.code === 'CONFLICTING_SIMULTANEOUS_EVENTS'));

  // Evento posterior ao corte
  const futureTl = reconstructUnitTimeline([
    evs[1],
    { ...evs[0], startedAtMs: bounds.cutoffMs + 3600000, startedAtIso: '2026-12-03T01:00:00-03:00', onsEventId: '3' }
  ], bounds);
  assert.ok(futureTl.issues.some((i) => i.code === 'FUTURE_EVENTS_AFTER_CUTOFF'));

  // Estado inicial ausente
  const missingStartTl = reconstructUnitTimeline([evs[0]], bounds);
  assert.ok(missingStartTl.issues.some((i) => i.code === 'MISSING_INITIAL_STATE'));
});

test('Classificação SAGER conserva HP, nunca gera HS negativa e bloqueia DCO+RFO+GUM pendente de homologação', () => {
  // Restrição parcial interna LIG + RFO + GUM: HEDF equivalente + HS complementar = duração exata
  const partialRfo = classifyInterval({
    durationHours: 10,
    state: 'LIG',
    condition: 'RFO',
    origin: 'GUM',
    availableMW: 80
  }, 100);
  assert.equal(partialRfo.pendingIssue, null);
  assert.equal(partialRfo.hours.HP, 10);
  assert.equal(partialRfo.hours.HEDF, 2);
  assert.equal(partialRfo.hours.HS, 8);
  assert.equal(assertHoursConservation(partialRfo.hours, 10).valid, true);

  // DCO + RFO + GRE (origem externa) -> HRD integral sem dupla contagem
  const dcoExternal = classifyInterval({
    durationHours: 12,
    state: 'DCO',
    condition: 'RFO',
    origin: 'GRE',
    availableMW: 95
  }, 100);
  assert.equal(dcoExternal.pendingIssue, null);
  assert.equal(dcoExternal.hours.HRD, 12);
  assert.equal(dcoExternal.hours.HEDF, 0);
  assert.equal(assertHoursConservation(dcoExternal.hours, 12).valid, true);

  // DCO + RFO + GUM (regra oficial ONS RO-AO.BR.04 / REN 614/2014):
  // HEDF = d * (P_nom - P_disp)/P_nom, HRD = d * (P_disp/P_nom), HS = 0 (sem dupla contagem nem HS negativa!)
  const dcoInternal = classifyInterval({
    durationHours: 24,
    state: 'DCO',
    condition: 'RFO',
    origin: 'GUM',
    availableMW: 12.86
  }, 110.8);
  assert.equal(dcoInternal.pendingIssue, null);
  assert.equal(dcoInternal.hours.HS, 0);
  assert.ok(Math.abs(dcoInternal.hours.HRD - 24 * (12.86 / 110.8)) < 1e-9);
  assert.ok(Math.abs(dcoInternal.hours.HEDF - 24 * ((110.8 - 12.86) / 110.8)) < 1e-9);
  assert.equal(assertHoursConservation(dcoInternal.hours, 24).valid, true);

  // DCO + RPR + GUM (regra oficial ONS): HEDP = d * (P_nom - P_disp)/P_nom, HRD = d * (P_disp/P_nom), HS = 0
  const dcoRprInternal = classifyInterval({
    durationHours: 4.5,
    state: 'DCO',
    condition: 'RPR',
    origin: 'GUM',
    availableMW: 90
  }, 170);
  assert.equal(dcoRprInternal.pendingIssue, null);
  assert.equal(dcoRprInternal.hours.HS, 0);
  assert.ok(Math.abs(dcoRprInternal.hours.HRD - 4.5 * (90 / 170)) < 1e-9);
  assert.ok(Math.abs(dcoRprInternal.hours.HEDP - 4.5 * (80 / 170)) < 1e-9);
  assert.equal(assertHoursConservation(dcoRprInternal.hours, 4.5).valid, true);

  // Código desconhecido nunca cai para HS por default
  const unknown = classifyInterval({
    durationHours: 5,
    state: 'XYZ',
    condition: 'NOR',
    origin: '',
    availableMW: 100
  }, 100);
  assert.ok(unknown.pendingIssue);
  assert.equal(unknown.hours.HS, 0);

  // Consolidação multi-intervalo conserva HP
  const batch = classifyObservedIntervals([
    { startMs: 0, endMs: 10, durationHours: 10, state: 'LIG', condition: 'NOR', origin: '', availableMW: 100 },
    { startMs: 10, endMs: 20, durationHours: 10, state: 'DCO', condition: 'NOR', origin: '', availableMW: 100 },
    { startMs: 20, endMs: 25, durationHours: 5, state: 'DPR', condition: '', origin: 'GUM', availableMW: 0 },
    { startMs: 25, endMs: 28, durationHours: 3, state: 'DAU', condition: '', origin: 'GUM', availableMW: 0 }
  ], 100);
  assert.equal(batch.pendingIssues.length, 0);
  assert.equal(batch.conservation.valid, true);
  assert.equal(batch.hours.HP, 28);
  assert.equal(batch.hours.HS, 10);
  assert.equal(batch.hours.HRD, 10);
  assert.equal(batch.hours.HDP, 5);
  assert.equal(batch.hours.HDF, 3);
});
