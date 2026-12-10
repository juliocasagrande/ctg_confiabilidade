const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const backendPartial = require('../backend/services/partialSchedule');

test('partial-schedule calculates weekdays only, weekends same hours, and custom weekend hours identically on frontend and backend', async () => {
  const frontendPartial = await import('../public/js/partial-schedule.mjs');

  const weekdaysOnly = {
    enabled: true,
    weekdayStart: '07:00',
    weekdayEnd: '17:00',
    includeWeekends: false
  };
  const fe1 = frontendPartial.calculatePartialScheduleHours('2026-12-07', '2026-12-13', weekdaysOnly);
  const be1 = backendPartial.calculatePartialScheduleHours('2026-12-07', '2026-12-13', weekdaysOnly);
  assert.equal(fe1.totalHours, 50);
  assert.equal(be1.totalHours, 50);
  assert.equal(fe1.weekdayDays, 5);
  assert.equal(fe1.saturdayDays, 0);
  assert.equal(fe1.sundayDays, 0);

  const weekendsSame = {
    enabled: true,
    weekdayStart: '06:00',
    weekdayEnd: '18:00',
    includeWeekends: true,
    customWeekendHours: false
  };
  const fe2 = frontendPartial.calculatePartialScheduleHours('2026-12-07', '2026-12-13', weekendsSame);
  const be2 = backendPartial.calculatePartialScheduleHours('2026-12-07', '2026-12-13', weekendsSame);
  assert.equal(fe2.totalHours, 84);
  assert.equal(be2.totalHours, 84);
  assert.equal(fe2.activeDays, 7);

  const customWeekend = {
    enabled: true,
    weekdayStart: '07:30',
    weekdayEnd: '17:00',
    includeWeekends: true,
    customWeekendHours: true,
    saturdayEnabled: true,
    saturdayStart: '08:00',
    saturdayEnd: '12:30',
    sundayEnabled: true,
    sundayStart: '09:00',
    sundayEnd: '12:00'
  };
  const fe3 = frontendPartial.calculatePartialScheduleHours('2026-12-07', '2026-12-13', customWeekend);
  const be3 = backendPartial.calculatePartialScheduleHours('2026-12-07', '2026-12-13', customWeekend);
  assert.equal(fe3.totalHours, 55);
  assert.equal(be3.totalHours, 55);

  const fe4 = frontendPartial.calculatePartialScheduleHours('2026-12-12', '2026-12-13', weekdaysOnly);
  const be4 = backendPartial.calculatePartialScheduleHours('2026-12-12', '2026-12-13', weekdaysOnly);
  assert.equal(fe4.totalHours, 0);
  assert.equal(be4.totalHours, 0);
});

test('partial-schedule validates invalid time ranges and empty custom weekend selections', async () => {
  const frontendPartial = await import('../public/js/partial-schedule.mjs');

  assert.throws(() => frontendPartial.validatePartialSchedule({
    enabled: true,
    weekdayStart: '17:00',
    weekdayEnd: '07:00'
  }));
  assert.throws(() => backendPartial.validatePartialSchedule({
    enabled: true,
    weekdayStart: '07:00',
    weekdayEnd: '17:00',
    includeWeekends: true,
    customWeekendHours: true,
    saturdayEnabled: false,
    sundayEnabled: false
  }), { statusCode: 400 });
});

test('fid-engine and fid-scenario-model compute and preserve partial_schedule', async () => {
  const { resumirManutencaoSimulada } = await import('../public/js/fid-engine.mjs');
  const { normalizeScenarioEvent } = await import('../public/js/fid-scenario-model.mjs');

  const schedule = {
    enabled: true,
    weekdayStart: '08:00',
    weekdayEnd: '16:00',
    includeWeekends: true,
    customWeekendHours: true,
    saturdayEnabled: true,
    saturdayStart: '08:00',
    saturdayEnd: '12:00',
    sundayEnabled: false
  };

  const summary = resumirManutencaoSimulada({
    data_inicio: '2026-12-07',
    data_fim: '2026-12-13',
    retorno_diario: true,
    partial_schedule: schedule,
    expurgada: false,
    expurgo_horas: 0,
    campo_impacto: 'HDP'
  });
  assert.equal(summary.horas_brutas, 44);
  assert.equal(summary.indisponibilidade_horas, 44);

  const normalized = normalizeScenarioEvent({
    ug: '1',
    data_inicio: '2026-12-07',
    data_fim: '2026-12-13',
    partial_schedule: schedule
  });
  assert.equal(normalized.retorno_diario, true);
  assert.equal(normalized.partial_schedule.weekdayStart, '08:00');
  assert.equal(normalized.partial_schedule.saturdayEnd, '12:00');
  assert.equal(normalized.partial_schedule.sundayEnabled, false);
});

test('planning.html and fid-scenario-planning.html mirror the partial-day schedule controls', () => {
  const planningHtml = fs.readFileSync(path.resolve(__dirname, '../public/planning.html'), 'utf8');
  const scenarioHtml = fs.readFileSync(path.resolve(__dirname, '../public/fid-scenario-planning.html'), 'utf8');

  const requiredFields = [
    'name="partialWeekdayStart"',
    'name="partialWeekdayEnd"',
    'name="partialIncludeWeekends"',
    'name="partialCustomWeekend"',
    'name="partialSaturdayEnabled"',
    'name="partialSaturdayStart"',
    'name="partialSaturdayEnd"',
    'name="partialSundayEnabled"',
    'name="partialSundayStart"',
    'name="partialSundayEnd"'
  ];
  for (const field of requiredFields) {
    assert.equal(planningHtml.includes(field), true, `planning.html missing ${field}`);
    assert.equal(scenarioHtml.includes(field), true, `fid-scenario-planning.html missing ${field}`);
  }
});
