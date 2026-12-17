const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tableSource = fs.readFileSync(path.join(__dirname, '../public/js/failure-bank.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/^init\(\)[\s\S]*$/m, '');

test('CSV preserva acentos, casas decimais, aspas, ponto e vírgula e quebras de linha', () => {
  const context = { createFilterState: () => ({}) };
  vm.runInNewContext(tableSource, context);
  const csv = context.buildEventsCsv(['UHE', 'Comentários', 'Impacto'], [
    ['Jupiá', 'Relé; "falha"\r\nSegunda linha', '0,00001234'],
    ['Ilha Solteira', null, '0,00']
  ]);
  assert.equal(csv, '\uFEFF"UHE";"Comentários";"Impacto"\r\n"Jupiá";"Relé; ""falha""\r\nSegunda linha";"0,00001234"\r\n"Ilha Solteira";"";"0,00"\r\n');
});

test('CSV trata textos iniciados com fórmulas como texto de planilha', () => {
  const context = { createFilterState: () => ({}) };
  vm.runInNewContext(tableSource, context);
  const csv = context.buildEventsCsv(['Texto'], [['=1+1'], ['  @SUM(1)'], ['+123'], ['-cmd'], ['\tcomando']]);
  assert.equal(csv, '\uFEFF"Texto"\r\n"\'=1+1"\r\n"\'  @SUM(1)"\r\n"\'+123"\r\n"\'-cmd"\r\n"\'\tcomando"\r\n');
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
    impactToAvailability: 0.00001234, financialImpactBrl: 100, validated: i === 150, defectTypeId: 2,
    ropLink: i === 0 ? 'https://example.com/rop/123' : 'javascript:alert(1)', ropNumber: '123'
  })) }; state.defectTypes.set(2, '2 - Defeito');`, context);
  context.renderEventsTable();
  assert.equal((nodes['events-body'].innerHTML.match(/<tr /g) || []).length, 150);
  assert.match(nodes['events-body'].innerHTML, /0,00001234/);
  assert.match(nodes['events-body'].innerHTML, /R\$ 100/);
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
