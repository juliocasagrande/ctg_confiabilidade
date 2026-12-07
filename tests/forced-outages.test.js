const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('CSV preserva acentos, casas decimais, aspas, ponto e vírgula e quebras de linha', () => {
  const context = { document: { querySelector: () => ({}) } };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/forced-outages.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/init\(\);\s*$/, '');
  vm.runInNewContext(source, context);
  const csv = context.buildOutagesCsv(['UHE', 'Comentários', 'Impacto'], [
    ['Jupiá', 'Relé; "falha"\r\nSegunda linha', '0,00001234'],
    ['Ilha Solteira', null, '0,00']
  ]);
  assert.equal(csv, '\uFEFF"UHE";"Comentários";"Impacto"\r\n"Jupiá";"Relé; ""falha""\r\nSegunda linha";"0,00001234"\r\n"Ilha Solteira";"";"0,00"\r\n');
});

test('CSV trata textos iniciados com fórmulas como texto de planilha', () => {
  const context = { document: { querySelector: () => ({}) } };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/forced-outages.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/init\(\);\s*$/, '');
  vm.runInNewContext(source, context);
  const csv = context.buildOutagesCsv(['Texto'], [['=1+1'], ['  @SUM(1)'], ['+123'], ['-cmd'], ['\tcomando']]);
  assert.equal(csv, '\uFEFF"Texto"\r\n"\'=1+1"\r\n"\'  @SUM(1)"\r\n"\'+123"\r\n"\'-cmd"\r\n"\'\tcomando"\r\n');
});

test('tabela usa ocorrência, indicadores e ROP seguro antes das ações', () => {
  function element() {
    return { children: [], append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }, setAttribute() {}, addEventListener() {} };
  }
  const nodes = {};
  const context = {
    canAccess: () => true,
    URL, window: { location: { href: 'https://dashboard.example/forced-outages.html' } },
    document: { querySelector: selector => nodes[selector] ||= element(), createElement: element }
  };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/forced-outages.js'), 'utf8')
    .replace(/^import .*;\r?\n/gm, '').replace(/init\(\);\s*$/, '');
  vm.runInNewContext(source, context);
  const item = { complexName: 'Complexo oculto', plantShortName: 'Jupiá', occurrence: 'Ocorrência registrada', comments: 'Comentário antigo', rootCause: 'Causa registrada', equipment: 'Turbina', defectTypeId: 2, unavailabilit: 0,
    impactToAvailability: 0.00001234, ropNumber: 'ROP-123', ropLink: 'https://example.com/rop/123' };
  context.render({ year: 2026, items: [item, { ...item, ropLink: '' }, { ...item, ropLink: 'javascript:alert(1)' }, {}] });
  const rows = nodes['#outages-body'].children;
  const cells = rows[0].children;
  assert.equal(cells.length, 15);
  assert.equal(cells[0].textContent, item.plantShortName);
  assert(!cells.some(cell => cell.textContent === item.complexName));
  assert.equal(cells[4].textContent, '0,00');
  assert.equal(cells[5].textContent, '0,00001234');
  assert.equal(cells[9].textContent, item.occurrence);
  assert.equal(cells[9].className, 'event-comments');
  assert.equal(cells[10].textContent, item.rootCause);
  assert.equal(cells[10].className, 'event-root-cause');
  assert.equal(cells[11].textContent, item.equipment);
  assert.equal(cells[12].textContent, item.defectTypeId);
  assert.equal(cells[13].children[0].href, item.ropLink);
  assert.equal(cells[13].children[0].textContent, item.ropNumber);
  assert.equal(cells[13].children[0].rel, 'noopener noreferrer');
  assert.equal(cells[14].children[0].textContent, 'Editar');
  for (const row of rows.slice(1, 3)) {
    assert.equal(row.children[13].textContent, item.ropNumber);
    assert.equal(row.children[13].children.length, 0);
  }
  assert.equal(rows[3].children[4].textContent, '—');
  assert.equal(rows[3].children[12].textContent, '—');
  assert.equal(rows[3].children[13].textContent, '—');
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

test('edição preenche dados da linha durante a consulta e carrega classificações salvas', async () => {
  const controls = {};
  const names = ['started', 'finished', 'sagerNumber', 'TIPO_DEFEITO', 'CONTABILIZADO_CTG', 'ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'CHT_FALHA', 'OCORRENCIA', 'CAUSA_RAIZ', 'FATOR_CONTRIBUINTE', 'ROP_NUMERO', 'ROP_LINK'];
  for (const name of names) controls[name] = { value: '', replaceChildren(...options) { this.options = options; } };
  const form = { reset() { for (const control of Object.values(controls)) control.value = ''; }, elements: { namedItem: name => controls[name] } };
  const dialog = { open: false, showModal() { this.open = true; } };
  const nodes = { '#outage-form': form, '#outage-dialog': dialog };
  let resolve;
  const context = {
    canAccess: () => true,
    document: { querySelector: selector => nodes[selector] ||= {} },
    Option: function (text, value) { this.text = text; this.value = value; },
    getJson: () => new Promise(done => { resolve = done; })
  };
  const source = fs.readFileSync(path.join(__dirname, '../public/js/forced-outages.js'), 'utf8').replace(/^import .*;\r?\n/gm, '').replace(/init\(\);\s*$/, '');
  vm.runInNewContext(source, context);
  const event = { Id: 123, started: '2026-01-02T03:04:05Z', finished: '2026-01-02T06:07:08Z', sagerNumber: 'ONS-123', countedCTG: true, plantShortName: 'UHE', unitName: 'UG01' };
  const pending = context.openEdit(event);
  assert.match(controls.started.value, /02\/01\/2026/);
  assert.match(controls.finished.value, /06:07:08/);
  assert.equal(controls.sagerNumber.value, 'ONS-123');
  assert.equal(controls.CONTABILIZADO_CTG.value, '1');
  assert.equal(nodes['#outage-save'].disabled, true);
  const catalogs = Object.fromEntries(['states', 'causes', 'systems', 'equipment', 'failureModes', 'defectTypes'].map(key => [key, [{ id: 7, name: 'Opção salva' }]]));
  resolve({ item: { ...event, ID: 42, ESTADO_ID: 7, CAUSA_RAIZ_TIPO_ID: 7, SISTEMA_ID: 7, EQUIPAMENTO_ID: 7, MODO_FALHA_ID: 7, TIPO_DEFEITO: 7, CONTABILIZADO_CTG: false }, catalogs });
  await pending;
  for (const name of ['ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'TIPO_DEFEITO']) {
    assert.equal(controls[name].value, 7);
    assert.equal(controls[name].options[1].text, name === 'TIPO_DEFEITO' ? '7 - Opção salva' : 'Opção salva');
  }
  assert.equal(controls.CONTABILIZADO_CTG.value, '0');
  assert.equal(nodes['#outage-save'].disabled, false);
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
