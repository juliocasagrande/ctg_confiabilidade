const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function repository({ recordsets = [[{ code: 4, active: 1 }], [{ uheId: 2 }]], failure } = {}) {
  const calls = { inputs: {} };
  class Transaction {
    async begin(level) { calls.isolation = level; }
    async commit() { calls.commit = true; }
    async rollback() { calls.rollback = true; }
  }
  class Request {
    input(name, type, value) { calls.inputs[name] = value; return this; }
    async query(query) {
      calls.query = query;
      if (failure) throw failure;
      return { recordsets, recordset: recordsets[0] };
    }
  }
  const database = {
    sql: { Transaction, Request, Int: 'int', Bit: 'bit', MAX: 'max', NVarChar: (n) => n, ISOLATION_LEVEL: { SERIALIZABLE: 'serializable' } },
    getPool: async () => ({ request: () => new Request() })
  };
  const context = { module: { exports: {} }, require: () => database };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/settingsRepository.js'), 'utf8'), context);
  return { ...context.module.exports, calls };
}

const payload = { code: 4, acronym: 'eng', name: 'Engenharia', active: true, uheIds: [2, '2', 3] };

test('lista áreas com vínculos distintos e lista vazia para áreas sem UHE', async () => {
  const repo = repository({ recordsets: [[{ code: 4, active: 1 }, { code: 5, active: 0 }], [
    { areaCode: 4, uheId: 2 }, { areaCode: 4, uheId: 2 }, { areaCode: 4, uheId: 3 }
  ]] });
  const areas = await repo.listConfiguredAreas();
  assert.equal(JSON.stringify(areas.map((area) => area.uheIds)), '[[2,3],[]]');
  assert.equal(areas[1].active, false);
});

test('criação grava área e vínculos normalizados na mesma transação', async () => {
  const repo = repository();
  const area = await repo.createConfiguredArea(payload);
  assert.equal(repo.calls.inputs.uheIds, '[2,3]');
  assert.equal(repo.calls.inputs.acronym, 'ENG');
  assert.equal(repo.calls.inputs.syncUhes, true);
  assert.equal(repo.calls.isolation, 'serializable');
  assert.equal(repo.calls.commit, true);
  assert.equal(JSON.stringify(area.uheIds), '[2]');
  assert.match(repo.calls.query, /INSERT INTO dbo\.ENG_AREAS/);
  assert.match(repo.calls.query, /INSERT INTO dbo\.ENG_AREA_UHE/);
  assert.match(repo.calls.query, /WHERE NOT EXISTS/);
  assert.match(repo.calls.query, /LEFT JOIN dbo\.ENG_UHES/);
});

test('edição permite remover todos os vínculos sem recriar os mantidos', async () => {
  const repo = repository({ recordsets: [[{ code: 4, active: 1 }], []] });
  const area = await repo.updateConfiguredArea(4, { ...payload, uheIds: [] });
  assert.equal(repo.calls.inputs.uheIds, '[]');
  assert.equal(repo.calls.inputs.syncUhes, true);
  assert.equal(JSON.stringify(area.uheIds), '[]');
  assert.match(repo.calls.query, /UPDATE dbo\.ENG_AREAS/);
  assert.match(repo.calls.query, /DELETE FROM dbo\.ENG_AREA_UHE\s+WHERE AREA_COD = @code AND UP_COD NOT IN/);
  assert.match(repo.calls.query, /WHERE au\.AREA_COD = @code AND au\.UP_COD = CONVERT/);
});

test('clientes que omitem uheIds preservam os vínculos existentes', async () => {
  const repo = repository();
  const { uheIds, ...legacyPayload } = payload;
  await repo.updateConfiguredArea(4, legacyPayload);
  assert.equal(repo.calls.inputs.syncUhes, false);
  assert.match(repo.calls.query, /IF @syncUhes = 1 BEGIN/);
});

test('rejeita listas e identificadores inválidos antes de iniciar a transação', async () => {
  for (const uheIds of ['2', null, [0], [-1], ['abc'], [1.5], [2147483648]]) {
    const repo = repository();
    await assert.rejects(repo.createConfiguredArea({ ...payload, uheIds }), (error) => error.statusCode === 400);
    assert.equal(repo.calls.isolation, undefined);
  }
});

test('falhas de UHE, área ausente e persistência revertem toda a transação', async () => {
  for (const [number, status] of [[50001, 400], [50002, 404], [547, undefined]]) {
    const repo = repository({ failure: Object.assign(new Error('Falha SQL'), { number }) });
    await assert.rejects(repo.updateConfiguredArea(4, payload), (error) => error.statusCode === status);
    assert.equal(repo.calls.rollback, true);
    assert.equal(repo.calls.commit, undefined);
  }
});

test('formulário carrega vínculos na edição, limpa na criação e envia as UHEs marcadas', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../public/js/settings.js'), 'utf8');
  const nodes = new Map();
  const node = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, {});
    return nodes.get(selector);
  };
  let saved;
  const fields = { code: { value: '4' }, acronym: { value: 'ENG' }, name: { value: 'Engenharia' }, active: { checked: true } };
  const context = {
    state: {
      areas: [{ code: 4, name: 'Engenharia', uheIds: [2], active: true }],
      areaUhes: [{ id: 2, name: 'UHE A', active: true }, { id: 3, name: 'UHE B', active: false }]
    },
    areaForm: { reset() {}, elements: { namedItem: (name) => fields[name] }, reportValidity: () => true,
      querySelectorAll: () => [{ value: '3' }] },
    areaDialog: { showModal() {}, close() {} },
    document: { querySelector: node },
    setCatalogFormValue() {}, escapeHtml: (value) => String(value),
    requestJson: async (url, options) => { saved = { url, ...options }; },
    loadAreas: async () => {}, showToast() {}
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function openAreaDialog('), source.indexOf('function renderCompanyTable(')), context);
  context.openAreaDialog(4);
  assert.match(node('#area-uhe-options').innerHTML, /value="2" checked/);
  assert.doesNotMatch(node('#area-uhe-options').innerHTML, /value="3" checked/);
  assert.match(node('#area-uhe-options').innerHTML, /UHE B \(inativa\)/);
  await context.saveArea({ preventDefault() {} });
  assert.equal(saved.url, '/api/settings/areas/4');
  assert.equal(saved.method, 'PUT');
  assert.deepEqual(JSON.parse(saved.body).uheIds, [3]);
  context.openAreaDialog();
  assert.doesNotMatch(node('#area-uhe-options').innerHTML, / checked/);
  await context.saveArea({ preventDefault() {} });
  assert.equal(saved.url, '/api/settings/areas');
  assert.equal(saved.method, 'POST');
});
