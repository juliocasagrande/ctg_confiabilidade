const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

/** Carrega o repositório com SQL simulado para verificar filtros sem acessar o banco. */
function createRepository() {
  const calls = [];
  const database = {
    sql: { Int: 'Int' },
    getPool: async () => ({ request() {
      const call = { inputs: {} };
      calls.push(call);
      return {
        input(name, type, value) { call.inputs[name] = value; return this; },
        async query(query) { call.query = query; return { recordset: [{ PLAN_ID: 1 }] }; }
      };
    } })
  };
  const context = { module: { exports: {} }, require: () => database };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/repositories/availabilityRepository.js'), 'utf8'), context);
  return { list: context.module.exports.listAvailabilitySchedules, calls };
}

test('consolidado usa ano/UHE e mantém todas as UGs; detalhe acrescenta UG', async () => {
  const { list, calls } = createRepository();
  const result = await list({ year: '2026', plant: '1' });
  assert.equal(result.items[0].PLAN_ID, 1);
  assert.deepEqual(calls[0].inputs, { year: 2026, plant: 1, unit: null });
  assert.match(calls[0].query, /plano = 'sim' AND baseline = 'sim'/);
  assert.match(calls[0].query, /ANO = @year AND UHE_ID = @plant/);
  assert.match(calls[0].query, /@unit IS NULL OR UG_ID = @unit/);
  await list({ year: '2025', plant: '2', unit: '10' });
  assert.deepEqual(calls[1].inputs, { year: 2025, plant: 2, unit: 10 });
});

test('rejeita filtros incompletos ou inválidos antes de consultar SQL', async () => {
  const { list, calls } = createRepository();
  for (const filters of [{}, { year: 2026 }, { plant: 1 },
    { year: 10000, plant: 1 }, { year: 2026, plant: '1 OR 1=1' },
    { year: 2026, plant: 1, unit: -1 }]) {
    await assert.rejects(list(filters), (error) => error.statusCode === 400);
  }
  assert.equal(calls.length, 0);
});
