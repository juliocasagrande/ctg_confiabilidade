const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tableSource = fs.readFileSync(path.join(__dirname, '../public/js/failure-analysis-outages.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');

test('CSV preserva acentos, casas decimais, aspas, ponto e vírgula e quebras de linha', () => {
  const context = { document: { querySelector: () => ({}) } };
  vm.runInNewContext(tableSource, context);
  const csv = context.buildOutagesCsv(['UHE', 'Comentários', 'Impacto'], [
    ['Jupiá', 'Relé; "falha"\r\nSegunda linha', '0,00001234'],
    ['Ilha Solteira', null, '0,00']
  ]);
  assert.equal(csv, '\uFEFF"UHE";"Comentários";"Impacto"\r\n"Jupiá";"Relé; ""falha""\r\nSegunda linha";"0,00001234"\r\n"Ilha Solteira";"";"0,00"\r\n');
});

test('CSV trata textos iniciados com fórmulas como texto de planilha', () => {
  const context = { document: { querySelector: () => ({}) } };
  vm.runInNewContext(tableSource, context);
  const csv = context.buildOutagesCsv(['Texto'], [['=1+1'], ['  @SUM(1)'], ['+123'], ['-cmd'], ['\tcomando']]);
  assert.equal(csv, '\uFEFF"Texto"\r\n"\'=1+1"\r\n"\'  @SUM(1)"\r\n"\'+123"\r\n"\'-cmd"\r\n"\'\tcomando"\r\n');
});

test('tabela anual usa os componentes do histórico e preserva os campos no CSV', () => {
  function element() {
    return { children: [], listeners: {}, append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items[0]?.fragment ? items[0].children : items; }, setAttribute() {},
      addEventListener(type, listener) { this.listeners[type] = listener; } };
  }
  const nodes = {};
  const context = {
    canAccess: (application, permission, plantId) => application === 'FORCED_OUTAGES' && permission === 'EDITAR' && plantId === 1,
    URL, window: { location: { href: 'https://dashboard.example/failure-analysis.html' } },
    document: { querySelector: selector => nodes[selector] ||= element(), createElement: element,
      createDocumentFragment: () => ({ ...element(), fragment: true }) }
  };
  vm.runInNewContext(tableSource, context);
  const opened = [];
  context.bindOutages(event => opened.push(event));
  const item = { plantId: 1, complexName: 'Complexo oculto', plantShortName: 'Jupiá', unitName: 'UG01', state: 'DUR', countedCTG: true,
    validated: false, occurrence: 'Ocorrência registrada', comments: 'Comentário antigo', rootCause: 'Causa registrada',
    equipment: 'Turbina', defectTypeId: 2, unavailabilit: 0, impactToAvailability: 0.00001234,
    ropNumber: 'ROP-123', ropLink: 'https://example.com/rop/123' };
  context.render({ year: 2026, items: [item, { ...item, ropLink: '' }, { ...item, ropLink: 'javascript:alert(1)' }, { plantId: 2 }] });
  const rows = nodes['#outages-body'].children;
  const cells = rows[0].children;
  assert.equal(cells.length, 13);
  assert.equal(cells[1].children[0].textContent, item.plantShortName);
  assert.equal(cells[1].children[1], ' · UG01');
  assert.equal(cells[2].children[0].className, 'fa-mini-tag dur');
  assert(!cells.some(cell => cell.textContent === item.complexName));
  assert.equal(cells[4].className, 'num');
  assert.equal(cells[4].textContent, '0,00');
  assert.equal(cells[5].className, 'num');
  assert.equal(cells[5].textContent, '0,00001234');
  assert.equal(cells[6].textContent, item.equipment);
  assert.equal(cells[7].textContent, item.defectTypeId);
  assert.equal(cells[8].textContent, item.rootCause);
  assert.equal(cells[9].children[0].className, 'fa-pill fa-pill-ok');
  assert.equal(cells[10].children[0].className, 'fa-mini-tag');
  assert.equal(cells[11].className, 'fa-desc-cell');
  assert.equal(cells[11].children[0].textContent, item.occurrence);
  assert.equal(cells[11].children[0].title, item.occurrence);
  assert.equal(cells[11].children[1].className, 'fa-rop-link');
  assert.equal(cells[11].children[1].href, item.ropLink);
  assert.equal(cells[11].children[1].rel, 'noopener noreferrer');
  assert.equal(cells[12].children[0].textContent, 'Editar');
  assert.equal(rows[0].className, 'fa-event-row');
  assert.equal(cells[12].children[0].listeners.click, undefined);
  rows[0].listeners.click({ target: { closest: () => cells[11].children[1] } });
  assert.deepEqual(opened, []);
  rows[0].listeners.click({ target: { closest: () => null } });
  assert.deepEqual(opened, [item]);
  assert.equal(rows[3].listeners.click, undefined);
  assert.equal(rows[3].children[12].children[0].textContent, '—');
  for (const row of rows.slice(1, 3)) {
    assert.equal(row.children[11].children[1].textContent, item.ropNumber);
    assert.equal(row.children[11].children[1].href, undefined);
  }
  assert.equal(rows[3].children[4].textContent, '—');
  assert.equal(rows[3].children[7].textContent, '—');
  assert.equal(rows[3].children[11].children[0].textContent, '—');

  const [header, record] = context.serializeOutagesCsv([item]).trim().split('\r\n');
  assert.match(header, /^"UHE";"UG";"Início";"Término"/u);
  assert.match(header, /"Tipo de defeito";"ROP"$/u);
  assert.match(record, /^"Jupiá";"UG01";/u);
  assert.match(record, /"0,00";"0,00001234";"DUR";"Sim";"Não";/u);
  assert.match(record, /"Ocorrência registrada";"Causa registrada";"Turbina";"2";"ROP-123"$/u);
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
    CAUSA_RAIZ_TIPO_ID: 1, SISTEMA_ID: 2, CONTABILIZADO_CTG: 0,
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

test('edição anual abre formulário compartilhado, consulta o evento e carrega classificações salvas', async () => {
  const controls = {};
  const names = ['started', 'finished', 'sagerNumber', 'TIPO_DEFEITO', 'CONTABILIZADO_CTG', 'ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'CHT_FALHA', 'OCORRENCIA', 'CAUSA_RAIZ', 'FATOR_CONTRIBUINTE', 'ROP_NUMERO', 'ROP_LINK'];
  for (const name of names) controls[name] = { value: '', replaceChildren(...options) { this.options = options; } };
  const form = { elements: controls };
  const dialog = { open: false, showModal() { this.open = true; } };
  const nodes = { 'fa-edit-form': form, 'fa-edit-dialog': dialog };
  let resolve;
  const context = {
    canAccess: () => true,
    document: {
      getElementById: id => nodes[id] ||= {},
      createElement: () => ({}),
      createDocumentFragment() { return { options: [], appendChild(option) { this.options.push(option); } }; }
    },
    getJson: (url) => {
      assert.equal(url, '/api/failure-analysis/current-year/event/123');
      return new Promise(done => { resolve = done; });
    }
  };
  for (const control of Object.values(controls)) control.replaceChildren = function (fragment) { this.options = fragment.options; };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/failure-analysis.js'), 'utf8')
    .replace(/^import [\s\S]*?;\r?\n/gm, '').replace(/^init\(\)[\s\S]*$/m, '');
  vm.runInNewContext(source, context);
  const event = { Id: 123, started: '2026-01-02T03:04:05Z', finished: '2026-01-02T06:07:08Z', sagerNumber: 'ONS-123', countedCTG: true, plantShortName: 'UHE', unitName: 'UG01' };
  const pending = context.openEventDialog(event.Id, event);
  assert.match(nodes['fa-edit-summary'].textContent, /UHE · UG01 · 02\/01\/2026/);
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
});

test('grava tipo de defeito na inclusão/edição e permite limpar a classificação', async () => {
  const repo = repository({ recordset: [{ id: 42 }] });
  for (const [value, expected] of [['2', 2], ['', null], [null, null], [undefined, null]]) {
    await repo.saveForcedOutage(123, { CAUSA_RAIZ_TIPO_ID: 1, SISTEMA_ID: 2, CONTABILIZADO_CTG: 0, TIPO_DEFEITO: value });
    const call = repo.calls.at(-1);
    assert.equal(call.inputs.TIPO_DEFEITO, expected);
    assert.match(call.query, /UPDATE F SET[^;]*TIPO_DEFEITO = @TIPO_DEFEITO/);
    assert.match(call.query, /INSERT INTO dbo.PERF_DESLIG_FORCADO \([^)]*TIPO_DEFEITO[,)]/);
  }
});

test('tipo de defeito inválido ou inexistente retorna HTTP 400', async () => {
  const payload = { CAUSA_RAIZ_TIPO_ID: 1, SISTEMA_ID: 2, CONTABILIZADO_CTG: 0 };
  const repo = repository({ recordset: [{ id: 42 }] });
  for (const TIPO_DEFEITO of ['abc', '-1', '0', '1.5', '2147483648']) {
    await assert.rejects(repo.saveForcedOutage(123, { ...payload, TIPO_DEFEITO }), e => e.statusCode === 400);
  }
  const invalidReference = repository(null, { number: 547 });
  await assert.rejects(invalidReference.saveForcedOutage(123, { ...payload, TIPO_DEFEITO: 999 }), e => e.statusCode === 400);
});

test('duplicidade do vínculo impede edição e gravação com HTTP 409', async () => {
  const form = repository({ recordsets: [[{ ID: 1 }, { ID: 2 }]] });
  await assert.rejects(form.getForcedOutageForm(123), e => e.statusCode === 409);
  const save = repository(null, { number: 50003 });
  await assert.rejects(save.saveForcedOutage(123, {
    CAUSA_RAIZ_TIPO_ID: 1, SISTEMA_ID: 2, CONTABILIZADO_CTG: 0
  }), e => e.statusCode === 409);
});
