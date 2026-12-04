const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const fractionalDays = 6.607955 / 24;
const dateFields = { start: '2031-07-01', end: '2031-07-01', stateId: 2 };
const planFields = { unitId: 7, typeId: 9, description: 'HDF mensal' };

function mockPlanningRepository(current, targetState = 'Reprogramado', previousTypeId = 9) {
  const writtenPeriods = [];

  class Request {
    inputs = {};

    input(name, type, value) {
      this.inputs[name] = value;
      return this;
    }

    async query(statement) {
      if (statement.includes('AS validUnit')) return { recordset: [{ validUnit: 1, validType: 1 }] };
      if (statement.includes('AS unitId, TIPO_ID AS typeId')) {
        return { recordset: [{ unitId: 7, typeId: previousTypeId }] };
      }
      if (statement.includes('SELECT @@ROWCOUNT')) return { recordset: [{ affected: 1 }] };
      if (statement.startsWith('SELECT PLAN_ID')) return { recordset: [{ PLAN_ID: 3532 }] };
      if (statement.includes('AS nextIndex')) {
        return { recordsets: [[{ stateName: targetState }], [{ nextIndex: 2 }], [current]] };
      }
      if (statement.includes('SET DIAS = @days')) {
        writtenPeriods.push(this.inputs);
        return {};
      }
      throw new Error(`Unexpected query: ${statement}`);
    }
  }

  class Transaction {
    async begin() {}
    async commit() {}
    async rollback() {}
  }

  const sql = { Request, Transaction, NVarChar: () => {}, ISOLATION_LEVEL: {} };
  const context = {
    module: { exports: {} },
    require: (name) => name.includes('database')
      ? { getPool: async () => ({}), sql }
      : { syncKpiProjectionsSafely: async () => {} }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../backend/repositories/planningRepository'), 'utf8'), context);
  return { ...context.module.exports, writtenPeriods };
}

test('editing and rescheduling preserve the stored decimal duration of a planned HDF', async () => {
  const current = { typeCode: 'HDF', status: 'Planejado', durationDays: fractionalDays };
  const repo = mockPlanningRepository(current);
  await repo.updatePlanning(3532, { ...dateFields, ...planFields });
  await repo.changePlanningState(3532, { ...dateFields, start: '2031-07-02', end: '2031-07-02' });

  assert.deepEqual(repo.writtenPeriods.map(({ days }) => days), [fractionalDays, fractionalDays]);
  assert.equal(repo.writtenPeriods[1].start.toISOString(), '2031-07-02T00:00:00.000Z');
});

test('zero-hour HDF stays at zero and other calendar periods use inclusive dates', async () => {
  const zero = mockPlanningRepository({ typeCode: 'HDF', status: 'Planejado', durationDays: 0 });
  await zero.changePlanningState(3532, dateFields);
  assert.equal(zero.writtenPeriods[0].days, 0);

  const other = mockPlanningRepository({ typeCode: 'PRED', status: 'Programado', durationDays: 1.5 });
  await other.changePlanningState(3532, { ...dateFields, end: '2031-07-03' });
  assert.equal(other.writtenPeriods[0].days, 3);

  const changedType = mockPlanningRepository({ typeCode: 'HDF', status: 'Planejado', durationDays: 1.5 }, 'Reprogramado', 8);
  await changedType.updatePlanning(3532, { ...dateFields, ...planFields });
  assert.equal(changedType.writtenPeriods[0].days, 1);
});

test('executed HDF uses actual timestamps even when the original plan has decimal hours', async () => {
  const repo = mockPlanningRepository({ typeCode: 'HDF', status: 'Planejado', durationDays: fractionalDays }, 'Executado');
  await repo.changePlanningState(3532, { ...dateFields, start: '2031-07-01T08:00', end: '2031-07-01T10:30' });
  assert.equal(repo.writtenPeriods[0].days, 2.5 / 24);
});
