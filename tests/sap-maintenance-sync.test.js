'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  REQUIRED_FILES,
  parseParenCode,
  parseNumber,
  parseExcelDate,
  parsePriority,
  convertToHours,
  isEstornoValue,
  inspectImportFolder,
  transformSapRows,
  runSapMaintenanceImport,
  msUntilNextDailyRun
} = require('../backend/services/sapMaintenanceSyncService');
const { parseCliArgs } = require('../backend/scripts/runSapMaintenanceSync');

test('helpers SAP convertem códigos entre parênteses, prioridades, datas e unidades de horas', () => {
  assert.deepEqual(parseParenCode('REFORMA DO ESTALEIRO (10000000)'), {
    desc: 'REFORMA DO ESTALEIRO',
    code: '10000000'
  });
  assert.deepEqual(parseParenCode(' (FF_T3PARAUJO)'), {
    desc: null,
    code: 'FF_T3PARAUJO'
  });

  assert.equal(parseNumber('12.5 H'), 12.5);
  assert.equal(parseNumber('3,5'), 3.5);
  assert.equal(parseNumber(40), 40);

  assert.equal(parsePriority('P1-Alta (A)'), 'P1');
  assert.equal(parsePriority('(3)'), 'P3');
  assert.equal(parsePriority(''), 'D ');
  assert.equal(parsePriority('', null), null);

  assert.equal(parseExcelDate('12/28/2026').toISOString().slice(0, 10), '2026-12-28');
  assert.equal(parseExcelDate('2026-12-28').toISOString().slice(0, 10), '2026-12-28');
  assert.equal(parseExcelDate(45820).toISOString().slice(0, 10), '2025-06-12');

  assert.equal(convertToHours(45, 'MIN', false), 0.75);
  assert.equal(convertToHours(3, 'D', false), 72);
  assert.equal(convertToHours(1, 'S', true), -168);
  assert.equal(convertToHours(1, 'MS', false), 720);
  assert.equal(convertToHours(1, 'MES', false), 720);

  assert.equal(isEstornoValue('Sim'), true);
  assert.equal(isEstornoValue(1), true);
  assert.equal(isEstornoValue('Não'), false);
  assert.equal(isEstornoValue(0), false);
});

test('transformSapRows agrega operações por ordem, gera vínculos nota-ordem e soma confirmações por grupo', () => {
  const ctBySigla = new Map([['ELEILS02', 15]]);
  const validTipos = new Set(['H1', 'H4']);
  const validPrios = new Set(['D', 'P1', 'P2', 'P3', 'P4']);

  const dataset = transformSapRows({
    orderRows: [
      ['Troca disjuntor (1000000001)', 'Corretiva (HCPA)', 'Obj (OBJ1)', 'Eletrica (ELEILS02)', '4.0 H', 'P2-Média', '12/20/2026', '12/18/2026', 'Nota A (10000001)', 'PROG', 'LIB', '12/21/2026', 'Plano (200)', ' (USER1)'],
      ['Troca disjuntor (1000000001)', 'Corretiva (HCPA)', 'Obj (OBJ1)', 'Eletrica (ELEILS02)', '6.0 H', 'P2-Média', '12/20/2026', '12/18/2026', 'Nota A (10000001)', 'PROG', 'LIB', '12/21/2026', 'Plano (200)', ' (USER1)']
    ],
    noteRows: [
      ['Nota A (10000001)', 'Defeito (H1)', 'Obj (OBJ1)', 'Eletrica (ELEILS02)', '12/17/2026', 'Troca disjuntor (1000000001)', '(1)', '12/22/2026', 'MSEN ORDA', ' (USER1)', 'ILS (1102)']
    ],
    confRows: [
      ['Troca disjuntor (1000000001)', 'Eletrica (ELEILS02)', '2.0 H', 'H', '1102', 'HCPA', 'Não', '12/21/2026', '12/21/2026'],
      ['Troca disjuntor (1000000001)', 'Eletrica (ELEILS02)', '30', 'MIN', '1102', 'HCPA', 'Não', '12/21/2026', '12/21/2026'],
      ['Troca disjuntor (1000000001)', 'Eletrica (ELEILS02)', '0.5 H', 'H', '1102', 'HCPA', 'Sim', '12/21/2026', '12/21/2026']
    ],
    ctBySigla,
    validTipos,
    validPrios
  });

  assert.equal(dataset.orders.length, 1);
  assert.equal(dataset.orders[0].HORAS_TRABALHO_PLAN, 10);
  assert.equal(dataset.notes.length, 1);
  assert.equal(dataset.notes[0].CENTRO_TRABALHO, 15);
  assert.equal(dataset.notes[0].PRIORIDADE, 'P1');
  assert.deepEqual(dataset.noteOrders, [{ NOTA: '10000001', ORDEM: '1000000001' }]);
  assert.equal(dataset.confirmations.length, 2);
  assert.equal(dataset.confirmations[0].CONF_HORAS_TRABALHO, 2.5);
  assert.equal(dataset.confirmations[0].CONF_ESTORNO, false);
  assert.equal(dataset.confirmations[0].CONTADOR, 1);
  assert.equal(dataset.confirmations[1].CONF_HORAS_TRABALHO, -0.5);
  assert.equal(dataset.confirmations[1].CONF_ESTORNO, true);
  assert.equal(dataset.confirmations[1].CONTADOR, 2);
});

test('inspectImportFolder e runSapMaintenanceImport ignoram pasta vazia ou incompleta sem apagar arquivos', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sap-sync-test-'));
  try {
    const logs = [];
    const logger = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };

    assert.equal(inspectImportFolder(tmpDir).status, 'empty');
    const emptyRes = await runSapMaintenanceImport({ importDir: tmpDir, logger });
    assert.equal(emptyRes.status, 'skipped_empty');

    const partialFile = path.join(tmpDir, REQUIRED_FILES.notes);
    fs.writeFileSync(partialFile, 'placeholder');
    const partialInspect = inspectImportFolder(tmpDir);
    assert.equal(partialInspect.status, 'incomplete');
    assert.equal(partialInspect.found.length, 1);
    assert.equal(partialInspect.missing.length, 2);

    const incompleteRes = await runSapMaintenanceImport({ importDir: tmpDir, logger });
    assert.equal(incompleteRes.status, 'skipped_incomplete');
    assert.equal(fs.existsSync(partialFile), true, 'arquivo parcial não pode ser apagado');

    fs.writeFileSync(path.join(tmpDir, REQUIRED_FILES.orders), 'placeholder');
    fs.writeFileSync(path.join(tmpDir, REQUIRED_FILES.confirmations), 'placeholder');
    assert.equal(inspectImportFolder(tmpDir).status, 'ready');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseCliArgs interpreta --dir, --dry-run, --keep-files, --download e --headed', () => {
  assert.deepEqual(parseCliArgs([]), {
    importDir: null,
    downloadFromSap: false,
    headed: false,
    dryRun: false,
    deleteAfterSync: true
  });
  assert.deepEqual(parseCliArgs(['--download', '--headed', '--dry-run', '--keep-files', '--dir="E:\\temp\\sap"']), {
    importDir: 'E:\\temp\\sap',
    downloadFromSap: true,
    headed: true,
    dryRun: true,
    deleteAfterSync: false
  });
});

test('msUntilNextDailyRun agenda para hoje se ainda não passou das 07:00 e para amanhã se já passou', () => {
  const before = new Date(2026, 11, 28, 6, 30, 0, 0);
  assert.equal(msUntilNextDailyRun('07:00', before), 30 * 60 * 1000);

  const after = new Date(2026, 11, 28, 8, 0, 0, 0);
  assert.equal(msUntilNextDailyRun('07:00', after), 23 * 60 * 60 * 1000);
});
