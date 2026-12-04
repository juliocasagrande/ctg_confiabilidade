const assert = require('node:assert/strict');
const { test } = require('node:test');
const gridModule = import('../public/js/bulk-spreadsheet.mjs');
const catalog = {
  ugs: [{ ug: 1 }, { ug: 2 }],
  types: [{ code: 'MPP1', label: 'MPP1 — Preventiva' }],
  classifications: [{ codigo: 'GUM', nome: 'Responsabilidade' }, { codigo: 'GIM', nome: 'Modernização' }]
};
const range = (top, left, bottom = top, right = left) => ({ top, left, bottom, right });
const row = (extra = {}) => ({
  ug: '1', tipo_codigo: 'MPP1', campo_impacto: 'HDP',
  data_inicio: '2026-12-01', data_fim: '2026-12-02', classificacao: 'GUM',
  horas_brutas: '', expurgo_horas: 0, retorno_diario: false, descricao: '', ...extra
});

test('Excel clipboard round trip preserves quoted tabs, newlines, quotes and empty cells', async () => {
  const { parseClipboard, serializeClipboard } = await gridModule;
  const matrix = [['UG01', '', 'texto\tcom tab'], ['UG02', 'duas\nlinhas', 'ele disse "sim"']];
  assert.deepEqual(parseClipboard(serializeClipboard(matrix) + '\r\n'), matrix);
  assert.deepEqual(parseClipboard('\t\r\n'), [['', '']]);
  assert.deepEqual(parseClipboard(''), [['']]);
});
test('malformed clipboard blocks are rejected', async () => {
  const { parseClipboard } = await gridModule;
  assert.throws(() => parseClipboard('1\t2\n3'), /mesmo número/);
  assert.throws(() => parseClipboard('"não fechado'), /aspas/);
});
test('catalog validation accepts UG labels, ONS labels and decimal hours', async () => {
  const { createMaintenanceColumns } = await gridModule;
  const cols = createMaintenanceColumns(catalog);
  assert.equal(cols[0].parse('UG02 (170,0 MW)'), '2');
  assert.equal(cols[0].parse('Todas as UGs'), 'ALL');
  assert.equal(cols[1].parse('mpp1'), 'MPP1');
  assert.equal(cols[2].parse('HDF — Forçada'), 'HDF');
  assert.equal(cols[5].parse('GIM — Modernização'), 'GIM');
  assert.equal(cols[6].parse('1.234,12345'), 1234.12345);
  assert.equal(cols[6].parse('12.12345'), 12.12345);
  assert.equal(cols[6].parse('Auto'), '');
  assert.equal(cols[7].parse(''), 0);
  assert.equal(cols[8].parse('Sim'), true);
  assert.equal(cols[8].parse('Não'), false);
});
test('invalid catalog values and negative or malformed hours are rejected', async () => {
  const { createMaintenanceColumns } = await gridModule;
  const cols = createMaintenanceColumns(catalog);
  for (const [index, value] of [[0, 'UG99'], [1, 'INVÁLIDO'], [2, 'XYZ'], [5, 'XYZ'], [6, '-1'], [7, '1.2.3'], [8, 'talvez']]) {
    assert.throws(() => cols[index].parse(value));
  }
  assert.throws(() => cols[9].parse('x'.repeat(201)));
});
test('dates validate calendar days including leap years', async () => {
  const { createMaintenanceColumns } = await gridModule;
  const parse = createMaintenanceColumns(catalog)[3].parse;
  assert.equal(parse('1/12/2026'), '2026-12-01');
  assert.equal(parse('29/02/2028'), '2028-02-29');
  for (const value of ['29/02/2027', '31/04/2026', '2026-13-01', 'abc']) assert.throws(() => parse(value));
});
test('one value fills every selected cell without mutating draft during validation', async () => {
  const { planChanges, createMaintenanceColumns } = await gridModule;
  const rows = [row(), row(), row()];
  const snapshot = JSON.stringify(rows);
  const result = planChanges(rows, createMaintenanceColumns(catalog), range(0, 7, 2, 7), [['12,12345']]);
  assert.equal(result.changes.length, 3);
  assert.ok(result.changes.every((change) => change.after === 12.12345));
  assert.equal(JSON.stringify(rows), snapshot);
});
test('rectangular Excel paste uses the selected cell as origin', async () => {
  const { planChanges, createMaintenanceColumns } = await gridModule;
  const rows = [row(), row()];
  const result = planChanges(rows, createMaintenanceColumns(catalog), range(0, 3), [
    ['03/12/2026', '04/12/2026'], ['05/12/2026', '06/12/2026']
  ]);
  assert.equal(result.changes.length, 4);
  assert.deepEqual(result.range, range(0, 3, 1, 4));
  assert.equal(result.changes[3].after, '2026-12-06');
});
test('a bad cell rejects the entire paste without partial changes', async () => {
  const { planChanges, createMaintenanceColumns } = await gridModule;
  const rows = [row(), row()];
  const before = JSON.stringify(rows);
  assert.throws(() => planChanges(rows, createMaintenanceColumns(catalog), range(0, 3), [
    ['03/12/2026', '04/12/2026'], ['05/12/2026', '31/02/2026']
  ]), /Linha 2, Data final/);
  assert.equal(JSON.stringify(rows), before);
});
test('paste rejects overflow and a rectangle with a different size', async () => {
  const { planChanges, createMaintenanceColumns } = await gridModule;
  const cols = createMaintenanceColumns(catalog), rows = [row(), row()];
  assert.throws(() => planChanges(rows, cols, range(1, 9), [['a'], ['b']]), /ultrapassa/);
  assert.throws(() => planChanges(rows, cols, range(0, 9), [['a', 'b']]), /ultrapassa/);
  assert.throws(() => planChanges(rows, cols, range(0, 3, 1, 4), [['2026-12-03'], ['2026-12-04']]), /mesmo tamanho/);
});
test('only visible row references are included when editing filtered data', async () => {
  const { planChanges, createMaintenanceColumns } = await gridModule;
  const all = [row(), row(), row()];
  const result = planChanges([all[0], all[2]], createMaintenanceColumns(catalog), range(0, 9, 1, 9), [['nova descrição']]);
  assert.deepEqual(result.changes.map((change) => all.indexOf(change.row)), [0, 2]);
  assert.equal(all[1].descricao, '');
});
test('bulk undo/redo restores all cells and placeholder state together', async () => {
  const { BulkSpreadsheet, planChanges, createMaintenanceColumns } = await gridModule;
  const rows = [row({ _isDefaultPlaceholder: true }), row()];
  const grid = Object.create(BulkSpreadsheet.prototype);
  Object.assign(grid, {
    rows, columns: createMaintenanceColumns(catalog), undoStack: [], redoStack: [],
    editing: null, sync() {}, onCommit() {}, paint() {}, focus() {}
  });
  const { changes } = planChanges(rows, grid.columns, range(0, 6, 1, 7), [['24', '1'], ['48', '2']]);
  grid.commit(changes);
  assert.equal(rows[0]._isDefaultPlaceholder, false);
  assert.equal(rows[1].expurgo_horas, 2);
  grid.undo();
  assert.equal(rows[0]._isDefaultPlaceholder, true);
  assert.equal(rows[0].horas_brutas, '');
  assert.equal(rows[1].expurgo_horas, 0);
  grid.undo(true);
  assert.equal(rows[0]._isDefaultPlaceholder, false);
  assert.equal(rows[1].expurgo_horas, 2);
});

test('bulk search text covers every column and matches case/accent-insensitively', async () => {
  const { normalizeBulkSearchText, buildBulkRowSearchText, matchesBulkSearch } = await gridModule;

  assert.equal(normalizeBulkSearchText('  Forçada — Inspeção  '), 'forcada — inspecao');

  const sampleRow = row({
    ug: '5',
    tipo_codigo: 'MPAIE',
    campo_impacto: 'HDF',
    data_inicio: '2042-03-01',
    data_fim: '2042-04-14',
    classificacao: 'GUM',
    horas_brutas: '1080',
    expurgo_horas: 12.5,
    retorno_diario: false,
    descricao: 'Curto-circuito monofásico'
  });

  const hay = buildBulkRowSearchText(sampleRow, {
    rowNumber: 5251,
    ugLabel: 'UG05 (174,0 MW)',
    tipoLabel: 'MPAIE — Manutenção Preventiva',
    campoLabel: 'HDF — Forçada',
    dataInicioDisplay: '01/03/2042',
    dataFimDisplay: '14/04/2042',
    classificacaoLabel: 'GUM — Responsabilidade',
    horasBrutasDisplay: '1.080',
    expurgoDisplay: '12,5',
    liquidoDisplay: '1.067,5 h',
    liquidoRaw: 1067.5
  });

  for (const query of [
    '5251', '#5251',
    'UG05', 'UG5', '174,0 MW',
    'MPAIE', 'preventiva',
    'HDF', 'Forçada', 'forcada',
    '01/03/2042', '2042-03-01', '14/04/2042', '2042-04-14',
    'GUM', 'Responsabilidade',
    '1.080', '1080',
    '12,5', '12.5',
    'Não', 'nao',
    'monofasico', 'CURTO-CIRCUITO',
    '1.067,5 h', '1067.5'
  ]) {
    assert.equal(matchesBulkSearch(hay, query), true, `Expected query "${query}" to match`);
  }

  assert.equal(matchesBulkSearch(hay, 'opcional'), false);
  assert.equal(matchesBulkSearch(hay, 'UG5 2042 monofasico'), true);
  assert.equal(matchesBulkSearch(hay, 'UG5 2042 trifasico'), false);

  const autoAllRow = row({
    ug: 'ALL',
    tipo_codigo: '',
    horas_brutas: '',
    retorno_diario: true,
    descricao: ''
  });
  const autoAllHay = buildBulkRowSearchText(autoAllRow, {
    rowNumber: 1,
    ugLabel: 'Todas as UGs',
    tipoLabel: '',
    campoLabel: 'HDP — Prog.',
    dataInicioDisplay: '01/12/2026',
    dataFimDisplay: '02/12/2026',
    classificacaoLabel: 'GUM — Responsabilidade',
    horasBrutasDisplay: 'Auto',
    expurgoDisplay: '0',
    liquidoDisplay: 'Erro',
    liquidoError: 'Data final anterior à data inicial.'
  });

  assert.equal(matchesBulkSearch(autoAllHay, 'Todas as UGs'), true);
  assert.equal(matchesBulkSearch(autoAllHay, 'Auto'), true);
  assert.equal(matchesBulkSearch(autoAllHay, 'Sim'), true);
  assert.equal(matchesBulkSearch(autoAllHay, 'Erro anterior'), true);
  assert.equal(matchesBulkSearch(autoAllHay, 'opcional'), false);
});

test('toggling retorno_diario in BulkSpreadsheet delegates to prepareChanges and undoes/redoes atomically', async () => {
  const { BulkSpreadsheet, createMaintenanceColumns } = await gridModule;
  const rows = [row({ data_inicio: '2027-07-30', data_fim: '2027-11-26', horas_brutas: 2880, retorno_diario: false })];
  let commits = 0;
  const grid = Object.create(BulkSpreadsheet.prototype);
  Object.assign(grid, {
    rows,
    columns: createMaintenanceColumns(catalog),
    undoStack: [],
    redoStack: [],
    renderedRows: new Map(),
    paintedCells: new Set(),
    editing: null,
    createCellEditor: () => {},
    ensureRowVisible() {},
    cell() { return { tagName: 'TD' }; },
    finishEditing() {},
    prepareChanges(changes, editedKeys) {
      if (editedKeys.has('horas_brutas')) return changes;
      const out = [...changes];
      for (const change of changes) {
        if (change.key === 'retorno_diario') {
          const dias = 120;
          const nextHours = dias * (change.after ? 12 : 24);
          out.push({ row: change.row, key: 'horas_brutas', before: change.row.horas_brutas, after: nextHours });
        }
      }
      return out;
    },
    sync() {},
    onCommit() { commits += 1; },
    paint() {},
    focus() {}
  });

  grid.startEditing({ r: 0, c: 8 });
  assert.equal(commits, 1);
  assert.equal(rows[0].retorno_diario, true);
  assert.equal(rows[0].horas_brutas, 1440);

  grid.undo();
  assert.equal(rows[0].retorno_diario, false);
  assert.equal(rows[0].horas_brutas, 2880);

  grid.undo(true);
  assert.equal(rows[0].retorno_diario, true);
  assert.equal(rows[0].horas_brutas, 1440);
});

