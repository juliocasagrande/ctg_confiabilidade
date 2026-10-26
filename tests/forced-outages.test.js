const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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
  const item = { occurrence: 'Ocorrência registrada', comments: 'Comentário antigo', rootCause: 'Causa registrada', equipment: 'Turbina', unavailabilit: 0,
    impactToAvailability: 0.00001234, ropNumber: 'ROP-123', ropLink: 'https://example.com/rop/123' };
  context.render({ year: 2026, items: [item, { ...item, ropLink: '' }, { ...item, ropLink: 'javascript:alert(1)' }, {}] });
  const rows = nodes['#outages-body'].children;
  const cells = rows[0].children;
  assert.equal(cells.length, 15);
  assert.equal(cells[5].textContent, '0,00');
  assert.equal(cells[6].textContent, '0,00001234');
  assert.equal(cells[10].textContent, item.occurrence);
  assert.equal(cells[11].textContent, item.rootCause);
  assert.equal(cells[12].textContent, item.equipment);
  assert.equal(cells[13].children[0].href, item.ropLink);
  assert.equal(cells[13].children[0].textContent, item.ropNumber);
  assert.equal(cells[13].children[0].rel, 'noopener noreferrer');
  assert.equal(cells[14].children[0].textContent, 'Editar');
  for (const row of rows.slice(1, 3)) {
    assert.equal(row.children[13].textContent, item.ropNumber);
    assert.equal(row.children[13].children.length, 0);
  }
  assert.equal(rows[3].children[5].textContent, '—');
  assert.equal(rows[3].children[13].textContent, '—');
});

function repository(result, error) {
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
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/forcedOutageEditRepository.js'), 'utf8'), context);
  return { ...context.module.exports, calls };
}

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

test('formulário aceita evento sem número ONS e sem análise', async () => {
  const repo = repository({ recordsets: [[{ sagerId: 123, sagerNumber: null, ID: null }], [], [], [], [], []] });
  const result = await repo.getForcedOutageForm(123);
  assert.equal(result.item.sagerId, 123);
  assert.equal(result.item.sagerNumber, null);
  assert.match(repo.calls[0].query, /F.SAGER_ID = EV.sagerId/);
  assert.match(repo.calls[0].query, /E\.ESTADO IN \('DEM', 'DAU', 'DUR'\)/);
  assert.match(repo.calls[0].query, /estadoAnterior NOT IN \('DEM', 'DAU', 'DUR'\)/);
  assert.match(repo.calls[0].query, /E2\.ESTADO IN \('LIG', 'DCO'\)/);
});

test('edição preenche dados da linha durante a consulta e carrega classificações salvas', async () => {
  const controls = {};
  const names = ['started', 'finished', 'sagerNumber', 'CONTABILIZADO_CTG', 'ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'CHT_FALHA', 'OCORRENCIA', 'CAUSA_RAIZ', 'FATOR_CONTRIBUINTE', 'ROP_NUMERO', 'ROP_LINK'];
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
  const catalogs = Object.fromEntries(['states', 'causes', 'systems', 'equipment', 'failureModes'].map(key => [key, [{ id: 7, name: 'Opção salva' }]]));
  resolve({ item: { ...event, ID: 42, ESTADO_ID: 7, CAUSA_RAIZ_TIPO_ID: 7, SISTEMA_ID: 7, EQUIPAMENTO_ID: 7, MODO_FALHA_ID: 7, CONTABILIZADO_CTG: false }, catalogs });
  await pending;
  for (const name of ['ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID']) {
    assert.equal(controls[name].value, 7);
    assert.equal(controls[name].options[1].text, 'Opção salva');
  }
  assert.equal(controls.CONTABILIZADO_CTG.value, '0');
  assert.equal(nodes['#outage-save'].disabled, false);
});

test('duplicidade do vínculo impede edição e gravação com HTTP 409', async () => {
  const form = repository({ recordsets: [[{ ID: 1 }, { ID: 2 }]] });
  await assert.rejects(form.getForcedOutageForm(123), e => e.statusCode === 409);
  const save = repository(null, { number: 50003 });
  await assert.rejects(save.saveForcedOutage(123, {
    CAUSA_RAIZ_TIPO_ID: 1, SISTEMA_ID: 2, CONTABILIZADO_CTG: 0
  }), e => e.statusCode === 409);
});
