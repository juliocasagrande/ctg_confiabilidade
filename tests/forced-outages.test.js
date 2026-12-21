const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ExcelJS = require('exceljs');

const tableSource = fs.readFileSync(path.join(__dirname, '../public/js/failure-bank.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/^init\(\)[\s\S]*$/m, '');

test('Banco de Falhas exporta todos os eventos filtrados em um XLSX estilizado', async () => {
  const { buildStyledWorkbook } = await import('../public/js/styled-workbook.mjs');
  const page = fs.readFileSync(path.join(__dirname, '../public/failure-bank.html'), 'utf8');
  assert.match(page, /<button\b[^>]*id="fa-export-xlsx"[^>]*aria-label="Exportar XLSX"[^>]*>\s*<i data-local-icon="file-spreadsheet"><\/i>\s*<\/button>/);
  assert.doesNotMatch(page, /id="fa-(?:financial-impact|refresh|export-csv)"/);
  const anchor = { click() {}, remove() {} };
  let downloaded;
  const context = vm.createContext({
    buildStyledWorkbook, Blob, Date, setTimeout() {}, fmt: String,
    createFilterState: () => ({ period: '60m', scope: 'all_forced' }),
    URL: { createObjectURL(blob) { downloaded = blob; return 'blob:falhas'; } },
    document: {
      getElementById: id => id === 'toast' ? null : { value: '' },
      createElement: () => anchor,
      body: { appendChild() {} }
    }
  });
  const events = Array.from({ length: 152 }, (_, i) => ({
    plantShortName: 'Jupiá', state: i === 151 ? 'DAU' : 'DUR', started: '2026-12-07T11:38:00Z',
    durationHours: 13.52, energyMwh: 8.1, ajiImpactBrl: i === 1 ? null : -7319, impactToAvailability: 0.00157618,
    sagerNumber: '000123', occurrence: i === 1 ? '=1+1' : 'Relé; "falha"\nSegunda linha'
  }));
  context.events = events;
  vm.runInContext(`${tableSource}\nstate.data = { events }; state.page = 2;
    state.columnFilters.set('fa-event-type', new Set(['DUR'])); exportEventsXlsx();`, context);

  assert.equal(anchor.download, 'banco-de-falhas-60m-all_forced.xlsx');
  assert.equal(downloaded.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await downloaded.arrayBuffer());
  const sheet = workbook.getWorksheet('Banco de Falhas');
  assert.equal(sheet.rowCount, 155);
  assert.equal(sheet.views[0].ySplit, 4);
  assert.equal(sheet.autoFilter, 'A4:T155');
  assert.equal(sheet.getCell('A1').value, 'Banco de Falhas');
  assert.equal(sheet.getCell('A4').font.bold, true);
  assert.equal(sheet.getCell('A4').fill.fgColor.argb, 'FFEAF0F6');
  assert.equal(sheet.getCell('A6').fill.fgColor.argb, 'FFF7FAFC');
  assert.equal(sheet.getCell('A5').value.toISOString(), new Date(events[0].started).toISOString());
  assert.equal(sheet.getCell('B5').value, null);
  assert.equal(sheet.getCell('C5').value, 13.52);
  assert.equal(sheet.getCell('E5').value, -7319);
  assert.match(sheet.getCell('E5').numFmt, /R\$/);
  assert.equal(sheet.getCell('E6').value, null);
  assert.equal(sheet.getCell('F5').value, events[0].impactToAvailability / 100);
  assert.equal(sheet.getCell('F5').numFmt, '0.00000000%');
  assert.equal(sheet.getCell('G5').value, 'Jupiá');
  assert.equal(sheet.getCell('R5').value, '000123');
  assert.equal(sheet.getCell('T5').value, events[0].occurrence);
  assert.equal(sheet.getCell('T6').value, '=1+1');
  assert.equal(sheet.getCell('I155').value, 'DUR');
});

test('tabela unificada exibe os dois impactos, filtra por tipo e pagina todos os eventos', () => {
  const nodes = {};
  const context = {
    createFilterState: () => ({}),
    esc: value => String(value ?? ''),
    fmt: (value, decimals = 0) => value == null ? '—' : Number(value).toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }),
    canAccess: (_app, permission, plantId) => permission === 'VISUALIZAR' || plantId === 1,
    document: { getElementById: id => nodes[id] ||= { value: '' } }
  };
  vm.createContext(context);
  vm.runInContext(tableSource + `\nstate.data = { events: Array.from({ length: 151 }, (_, i) => ({
    sagerId: i + 1, plantId: i === 0 ? 1 : 2, plantAcronym: 'JUP', unitName: 'UG-01',
    state: i === 150 ? 'DUR' : 'DAU', system: 'Sistema', rootCauseType: 'Causa',
    impactToAvailability: 0.00001234, ajiEligible: true, ajiImpactBrl: -100, ajiGagUpdatedBrl: 200679978.84, ajiGagCycleLabel: '2026/27',
    validated: i === 150, defectTypeId: 2,
    ropLink: i === 0 ? 'https://example.com/rop/123' : 'javascript:alert(1)', ropNumber: '123'
  })) }; state.defectTypes.set(2, '2 - Defeito');`, context);
  context.renderEventsTable();
  assert.equal((nodes['events-body'].innerHTML.match(/<tr /g) || []).length, 150);
  assert.match(nodes['events-body'].innerHTML, /0,00001234/);
  assert.match(nodes['events-body'].innerHTML, /-R\$ 100/);
  assert.match(nodes['events-body'].innerHTML, /2 - Defeito/);
  assert.match(nodes['events-body'].innerHTML, /Editar<\/button>/);
  assert.match(nodes['events-body'].innerHTML, /Visualizar<\/button>/);
  assert.doesNotMatch(nodes['events-body'].innerHTML, /javascript:alert/);
  assert.equal(nodes['events-next'].disabled, false);
  vm.runInContext('state.page = 2; renderEventsTable();', context);
  assert.equal((nodes['events-body'].innerHTML.match(/<tr /g) || []).length, 1);
  assert.match(nodes['events-body'].innerHTML, />DUR</);
  vm.runInContext("state.columnFilters.set('fa-event-type', new Set(['DUR', 'DEM'])); state.columnFilters.set('fa-validated', new Set(['Sim']));", context);
  context.renderEventsTable();
  assert.equal(nodes['events-pagination'].hidden, true);
  assert.match(nodes['events-foot'].textContent, /de 1 eventos/);
});

function repository(result, error, filename = 'forcedOutageEditRepository.js') {
  const calls = [];
  const database = {
    sql: { Int: 'Int', Bit: 'Bit', Real: 'Real', MAX: -1, NVarChar: n => n },
    getPool: async () => ({ request() {
      const call = { inputs: {} };
      calls.push(call);
      return {
        input(name, type, value) { call.inputs[name] = value; return this; },
        async query(query) { call.query = query; if (error) throw error; return result; }
      };
    } })
  };
  const context = { module: { exports: {} }, require: () => database };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories', filename), 'utf8'), context);
  return { ...context.module.exports, calls };
}

test('filtro de estado é opcional, combinado com os demais e aplicado após agrupar os eventos', async () => {
  const repo = repository({ recordsets: [[], [], [], []] }, null, 'forcedOutagesRepository.js');
  for (const state of [undefined, '', 'DEM', 'DAU', 'DUR']) {
    await repo.listForcedOutages({ state, plant: '1', unit: '10', validated: '1', countedCTG: '0', allowedPlantIds: [1] });
    const call = repo.calls.at(-1);
    assert.equal(call.inputs.state, state || null);
    assert.equal(call.inputs.plant, 1);
    assert.equal(call.inputs.unit, 10);
    assert.equal(call.inputs.validated, 1);
    assert.equal(call.inputs.countedCTG, 0);
    assert.equal(call.inputs.allowedPlants, '[1]');
    const [events, catalogs] = call.query.split('SELECT DISTINCT complexName');
    assert.match(events, /FROM #Outages O[\s\S]*AND \(@state IS NULL OR state = @state\)/);
    assert.doesNotMatch(events.split('INTO #Outages')[0], /@state/);
    assert.doesNotMatch(catalogs, /@state/);
  }
});

test('estados inválidos retornam HTTP 400 antes de consultar o banco', async () => {
  const repo = repository({ recordsets: [[], [], [], []] }, null, 'forcedOutagesRepository.js');
  for (const state of ['LIG', 'DCO', 'dem', 'DEM,DAU', "DEM' OR 1=1--"]) {
    await assert.rejects(repo.listForcedOutages({ state }), e => e.statusCode === 400);
  }
  assert.equal(repo.calls.length, 0);
});

test('filtro de tipo de defeito é opcional e retorna o catálogo completo junto à lista filtrada', async () => {
  const types = [{ id: 1, name: 'Maiores Defeitos' }, { id: 2, name: 'Defeitos Significantes' }];
  const repo = repository({ recordsets: [[], [], [], [], types] }, null, 'forcedOutagesRepository.js');
  for (const value of [undefined, null, '', '1', '2']) {
    const data = await repo.listForcedOutages({ defectType: value, state: 'DEM', plant: '1', validated: '1', allowedPlantIds: [1] });
    assert.deepEqual(data.defectTypes, types);
    const call = repo.calls.at(-1);
    assert.equal(call.inputs.defectType, value ? Number(value) : null);
    assert.equal(call.inputs.state, 'DEM');
    assert.equal(call.inputs.plant, 1);
    assert.equal(call.inputs.validated, 1);
    const [events, catalogs] = call.query.split('SELECT DISTINCT complexName');
    assert.match(events, /FROM #Outages O[\s\S]*AND \(@defectType IS NULL OR defectTypeId = @defectType\)/);
    assert.doesNotMatch(events.split('INTO #Outages')[0], /@defectType/);
    assert.doesNotMatch(catalogs, /@defectType/);
  }
});

test('tipo de defeito inválido no filtro retorna HTTP 400 antes da consulta', async () => {
  const repo = repository({ recordsets: [[], [], [], [], []] }, null, 'forcedOutagesRepository.js');
  for (const defectType of ['0', '-1', '1.5', 'abc', '2147483648', '1 OR 1=1']) {
    await assert.rejects(repo.listForcedOutages({ defectType }), e => e.statusCode === 400 && /tipo de defeito/.test(e.message));
  }
  assert.equal(repo.calls.length, 0);
});

test('salva sem número ONS e impõe o vínculo do evento mesmo se o cliente enviar outro', async () => {
  const repo = repository({ recordset: [{ id: 42 }] });
  const result = await repo.saveForcedOutage(123, {
    CAUSA_RAIZ_TIPO_ID: 1, SISTEMA_ID: 2, CONTABILIZADO_CTG: 0, CHT_FALHA: 1.5,
    SAGER_ID: 999, SAGER_NR: 'antigo', NUMERO_ONS: 'outro'
  });
  assert.equal(result.id, 42);
  assert.equal(repo.calls[0].inputs.eventId, 123);
  assert.equal(repo.calls[0].inputs.SAGER_ID, undefined);
  assert.doesNotMatch(repo.calls[0].query, /SAGER_NR|PERF_FORCED_OUTAGES|50002/);
  assert.match(repo.calls[0].query, /SAGER_ID = EV.sagerId/);
  assert.match(repo.calls[0].query, /unitId, started, finished, sagerId FROM #Event/);
});

test('formulário aceita evento sem número ONS e carrega o catálogo de tipos de defeito', async () => {
  const defectTypes = [{ id: 1, name: 'Maiores Defeitos' }, { id: 2, name: 'Defeitos Significantes' }];
  const repo = repository({ recordsets: [[{ sagerId: 123, sagerNumber: null, ID: null, TIPO_DEFEITO: null }], [], [], [], [], [], defectTypes] });
  const result = await repo.getForcedOutageForm(123);
  assert.equal(result.item.sagerId, 123);
  assert.equal(result.item.sagerNumber, null);
  assert.equal(result.item.TIPO_DEFEITO, null);
  assert.deepEqual(result.catalogs.defectTypes, defectTypes);
  assert.match(repo.calls[0].query, /DESCRICAO AS name FROM dbo.PERF_DESLIG_FORCADO_TIPOS_DEFEITOS/);
  assert.match(repo.calls[0].query, /F.SAGER_ID = EV.sagerId/);
  assert.match(repo.calls[0].query, /E\.ESTADO IN \('DEM', 'DAU', 'DUR'\)/);
  assert.match(repo.calls[0].query, /estadoAnterior NOT IN \('DEM', 'DAU', 'DUR'\)/);
  assert.match(repo.calls[0].query, /E2\.ESTADO IN \('LIG', 'DCO'\)/);
});

test('Banco de Falhas carrega a classificação no modal e só permite salvar com acesso de edição', async () => {
  const controls = {};
  const names = ['started', 'finished', 'sagerNumber', 'TIPO_DEFEITO', 'CONTABILIZADO_CTG', 'ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'CHT_FALHA', 'OCORRENCIA', 'CAUSA_RAIZ', 'FATOR_CONTRIBUINTE', 'ROP_NUMERO', 'ROP_LINK'];
  for (const name of names) controls[name] = { value: '', replaceChildren(...options) { this.options = options; } };
  const form = { elements: controls };
  const dialog = { open: false, showModal() { this.open = true; } };
  const nodes = { 'fa-edit-form': form, 'fa-edit-dialog': dialog };
  let resolve;
  const context = {
    canAccess: () => true,
    createFilterState: () => ({}),
    document: {
      getElementById: id => nodes[id] ||= {},
      createElement: () => ({}),
      createDocumentFragment() { return { options: [], appendChild(option) { this.options.push(option); } }; }
    },
    getJson: (url) => {
      assert.equal(url, '/api/failure-bank/event/123');
      return new Promise(done => { resolve = done; });
    }
  };
  for (const control of Object.values(controls)) control.replaceChildren = function (fragment) { this.options = fragment.options; };
  vm.runInNewContext(tableSource, context);
  const event = { Id: 123, started: '2026-01-02T03:04:05Z', finished: '2026-01-02T06:07:08Z', sagerNumber: 'ONS-123', countedCTG: true, plantShortName: 'UHE', unitName: 'UG01' };
  const pending = context.openEventDialog(event.Id);
  assert.equal(nodes['fa-edit-save'].disabled, true);
  const catalogs = Object.fromEntries(['states', 'causes', 'systems', 'equipment', 'failureModes', 'defectTypes'].map(key => [key, [{ id: 7, name: 'Opção salva' }]]));
  resolve({ item: { ...event, ID: 42, ESTADO_ID: 7, CAUSA_RAIZ_TIPO_ID: 7, SISTEMA_ID: 7, EQUIPAMENTO_ID: 7, MODO_FALHA_ID: 7, TIPO_DEFEITO: 7, CONTABILIZADO_CTG: false }, catalogs, canEdit: true });
  await pending;
  assert.match(controls.started.value, /02\/01\/2026.*03:04/);
  assert.match(controls.finished.value, /06:07/);
  assert.equal(controls.sagerNumber.value, 'ONS-123');
  for (const name of ['ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'TIPO_DEFEITO']) {
    assert.equal(controls[name].value, '7');
    assert.equal(controls[name].options[1].textContent, name === 'TIPO_DEFEITO' ? '7 - Opção salva' : 'Opção salva');
  }
  assert.equal(controls.CONTABILIZADO_CTG.value, '0');
  assert.equal(nodes['fa-edit-save'].disabled, false);
  assert.equal(nodes['fa-edit-save'].hidden, false);

  dialog.open = false;
  const readOnly = context.openEventDialog(event.Id);
  resolve({ item: { ...event, ID: 42, SISTEMA_ID: 7 }, catalogs, canEdit: false });
  await readOnly;
  assert.equal(dialog.open, true);
  assert.equal(controls.SISTEMA_ID.value, '7');
  assert.equal(nodes['fa-classification-fields'].disabled, true);
  assert.equal(nodes['fa-edit-save'].hidden, true);
  assert.equal(nodes['fa-edit-save'].disabled, true);
  assert.equal(nodes['fa-edit-cancel'].textContent, 'Fechar');
});

test('grava tipo de defeito na inclusão/edição e permite limpar a classificação', async () => {
  const repo = repository({ recordset: [{ id: 42 }] });
  for (const [value, expected] of [['2', 2], ['', null], [null, null], [undefined, null]]) {
    await repo.saveForcedOutage(123, { CONTABILIZADO_CTG: 0, CHT_FALHA: 0, TIPO_DEFEITO: value });
    const call = repo.calls.at(-1);
    assert.equal(call.inputs.TIPO_DEFEITO, expected);
    assert.match(call.query, /UPDATE F SET[^;]*TIPO_DEFEITO = @TIPO_DEFEITO/);
    assert.match(call.query, /INSERT INTO dbo.PERF_DESLIG_FORCADO \([^)]*TIPO_DEFEITO[,)]/);
  }
});

test('tipo de defeito inválido ou inexistente retorna HTTP 400', async () => {
  const payload = { CONTABILIZADO_CTG: 0, CHT_FALHA: 0 };
  const repo = repository({ recordset: [{ id: 42 }] });
  for (const TIPO_DEFEITO of ['abc', '-1', '0', '1.5', '2147483648']) {
    await assert.rejects(repo.saveForcedOutage(123, { ...payload, TIPO_DEFEITO }), e => e.statusCode === 400);
  }
  const invalidReference = repository(null, { number: 547 });
  await assert.rejects(invalidReference.saveForcedOutage(123, { ...payload, TIPO_DEFEITO: 999 }), e => e.statusCode === 400);
});

test('modal e gravação exigem apenas Contabilizado CTG e CHT de falha como obrigatórios', async () => {
  const page = fs.readFileSync(path.join(__dirname, '../public/failure-bank.html'), 'utf8');
  const fieldset = page.match(/<fieldset[^>]*id="fa-classification-fields"[\s\S]*?<\/fieldset>/)?.[0] || '';
  const requiredNames = [...fieldset.matchAll(/name="([^"]+)"[^>]*\brequired\b/g)].map(match => match[1]);
  assert.deepEqual(requiredNames, ['CONTABILIZADO_CTG', 'CHT_FALHA']);
  assert.match(fieldset, /<label>Contabilizado CTG \*<select name="CONTABILIZADO_CTG" required>/);
  assert.match(fieldset, /<label>CHT de falha \*<input name="CHT_FALHA"[^>]*required \/>/);
  assert.match(fieldset, /<label>Sistema<select name="SISTEMA_ID"><\/select><\/label>/);
  assert.match(fieldset, /<label>Tipo de causa raiz<select name="CAUSA_RAIZ_TIPO_ID"><\/select><\/label>/);

  const repo = repository({ recordset: [{ id: 42 }] });
  const saved = await repo.saveForcedOutage(123, { CONTABILIZADO_CTG: '0', CHT_FALHA: '0' });
  assert.equal(saved.id, 42);
  assert.equal(repo.calls[0].inputs.CONTABILIZADO_CTG, false);
  assert.equal(repo.calls[0].inputs.CHT_FALHA, 0);
  assert.equal(repo.calls[0].inputs.SISTEMA_ID, null);
  assert.equal(repo.calls[0].inputs.CAUSA_RAIZ_TIPO_ID, null);

  for (const CHT_FALHA of [undefined, null, '', '   ', '-1', 'abc', false]) {
    await assert.rejects(repo.saveForcedOutage(123, { CONTABILIZADO_CTG: '1', CHT_FALHA }), e => e.statusCode === 400);
  }
  for (const CONTABILIZADO_CTG of [undefined, null, '', 'sim']) {
    await assert.rejects(repo.saveForcedOutage(123, { CONTABILIZADO_CTG, CHT_FALHA: 2.5 }), e => e.statusCode === 400);
  }
});

test('duplicidade do vínculo impede edição e gravação com HTTP 409', async () => {
  const form = repository({ recordsets: [[{ ID: 1 }, { ID: 2 }]] });
  await assert.rejects(form.getForcedOutageForm(123), e => e.statusCode === 409);
  const save = repository(null, { number: 50003 });
  await assert.rejects(save.saveForcedOutage(123, {
    CONTABILIZADO_CTG: 0, CHT_FALHA: 0
  }), e => e.statusCode === 409);
});
