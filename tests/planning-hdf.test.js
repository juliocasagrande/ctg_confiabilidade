const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const fractionalDays = 6.607955 / 24;
const dateFields = { start: '2031-07-01', end: '2031-07-01', stateId: 2 };
const planFields = { unitId: 7, typeId: 9, description: 'HDF mensal' };

function mockPlanningRepository(current, targetState = 'Reprogramado', previousTypeId = 9) {
  const writtenPeriods = [];
  const insertedPlans = [];

  class Request {
    inputs = {};

    input(name, type, value) {
      this.inputs[name] = value;
      return this;
    }

    async query(statement) {
      if (statement.includes('AS validUnit')) return { recordset: [{ validUnit: 1, validType: 1 }] };
      if (statement.includes('INSERT INTO dbo.PLAN_MANUTENCAO') && statement.includes('RETORNO_DIARIO')) {
        insertedPlans.push(this.inputs);
        return { recordset: [{ planId: 4001, stateId: 1 }] };
      }
      if (statement.includes('AS unitId, TIPO_ID AS typeId')) {
        return { recordset: [{ unitId: 7, typeId: previousTypeId }] };
      }
      if (statement.includes('SELECT @@ROWCOUNT')) return { recordset: [{ affected: 1 }] };
      if (statement.startsWith('SELECT PLAN_ID')) return { recordset: [{ PLAN_ID: 3532 }] };
      if (statement.includes('AS nextIndex')) {
        return { recordsets: [[{ stateName: targetState }], [{ nextIndex: 2 }], current ? [current] : []] };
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
    require: (name) => {
      if (name.includes('database')) return { getPool: async () => ({}), sql };
      if (name.includes('partialSchedule')) return require('../backend/services/partialSchedule');
      return { syncKpiProjectionsSafely: async () => {} };
    }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../backend/repositories/planningRepository'), 'utf8'), context);
  return { ...context.module.exports, writtenPeriods, insertedPlans };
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

test('createPlanning preserves dailyReturn flag for duplicated and manual plannings', async () => {
  const repoTrue = mockPlanningRepository(null, 'Planejado');
  await repoTrue.createPlanning({
    ...planFields,
    start: '2027-04-01',
    end: '2027-04-03',
    dailyReturn: true
  });
  assert.equal(repoTrue.insertedPlans.length, 1);
  assert.equal(repoTrue.insertedPlans[0].dailyReturn, 1);

  const repoDefault = mockPlanningRepository(null, 'Planejado');
  await repoDefault.createPlanning({
    ...planFields,
    start: '2027-04-01',
    end: '2027-04-03'
  });
  assert.equal(repoDefault.insertedPlans.length, 1);
  assert.equal(repoDefault.insertedPlans[0].dailyReturn, 0);
});

test('createPlanning and updatePlanning support manualHours precision, zero hours, clearManualHours, and bounds validation', async () => {
  const exactHours = 4.09306528272586;
  const repoManual = mockPlanningRepository(null, 'Planejado');
  await repoManual.createPlanning({
    ...planFields,
    start: '2026-12-01',
    end: '2026-12-01',
    expurgoHoras: 0,
    manualHours: exactHours
  });
  assert.equal(repoManual.writtenPeriods.length, 1);
  assert.ok(Math.abs(repoManual.writtenPeriods[0].days - (exactHours / 24)) < 1e-12);

  const repoZero = mockPlanningRepository({ typeCode: 'HDF', status: 'Planejado', durationDays: 1 }, 'Reprogramado');
  await repoZero.updatePlanning(3532, {
    ...planFields,
    ...dateFields,
    expurgoHoras: 0,
    manualHours: 0
  });
  assert.equal(repoZero.writtenPeriods[0].days, 0);

  const repoCleared = mockPlanningRepository({ typeCode: 'HDF', status: 'Planejado', durationDays: fractionalDays }, 'Reprogramado');
  await repoCleared.updatePlanning(3532, {
    ...planFields,
    ...dateFields,
    clearManualHours: true
  });
  assert.equal(repoCleared.writtenPeriods[0].days, 1);

  const repoExceedPeriod = mockPlanningRepository(null, 'Planejado');
  await assert.rejects(
    () => repoExceedPeriod.createPlanning({
      ...planFields,
      start: '2026-12-01',
      end: '2026-12-01',
      manualHours: 25
    }),
    { statusCode: 400 }
  );

  const repoExceedExpurgo = mockPlanningRepository(null, 'Planejado');
  await assert.rejects(
    () => repoExceedExpurgo.createPlanning({
      ...planFields,
      start: '2026-12-01',
      end: '2026-12-01',
      expurgoHoras: 6,
      manualHours: 4
    }),
    { statusCode: 400 }
  );
});

test('createPlanning and updatePlanning compute exact durationDays from partialSchedule', async () => {
  const repoWeekdaysOnly = mockPlanningRepository(null, 'Planejado');
  await repoWeekdaysOnly.createPlanning({
    ...planFields,
    start: '2026-12-07',
    end: '2026-12-13',
    expurgoHoras: 0,
    partialSchedule: {
      enabled: true,
      weekdayStart: '07:00',
      weekdayEnd: '17:00',
      includeWeekends: false
    }
  });
  assert.equal(repoWeekdaysOnly.insertedPlans[0].dailyReturn, 0);
  assert.ok(Math.abs(repoWeekdaysOnly.writtenPeriods[0].days - (50 / 24)) < 1e-9);

  const repoCustomWeekend = mockPlanningRepository({ typeCode: 'PRED', status: 'Planejado', durationDays: 7 }, 'Reprogramado');
  await repoCustomWeekend.updatePlanning(3532, {
    ...planFields,
    start: '2026-12-07',
    end: '2026-12-13',
    stateId: 2,
    expurgoHoras: 5,
    partialSchedule: {
      enabled: true,
      weekdayStart: '08:00',
      weekdayEnd: '17:00',
      includeWeekends: true,
      customWeekendHours: true,
      saturdayEnabled: true,
      saturdayStart: '08:00',
      saturdayEnd: '12:00',
      sundayEnabled: false
    }
  });
  assert.ok(Math.abs(repoCustomWeekend.writtenPeriods[0].days - (49 / 24)) < 1e-9);

  const repoInvalidTime = mockPlanningRepository(null, 'Planejado');
  await assert.rejects(
    () => repoInvalidTime.createPlanning({
      ...planFields,
      start: '2026-12-07',
      end: '2026-12-07',
      partialSchedule: {
        enabled: true,
        weekdayStart: '18:00',
        weekdayEnd: '07:00',
        includeWeekends: false
      }
    }),
    { statusCode: 400 }
  );
});
