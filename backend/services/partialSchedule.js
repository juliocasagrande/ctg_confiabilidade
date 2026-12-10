/**
 * Validação e cálculo server-side de indisponibilidade parcial diária
 * (espelho exato de public/js/partial-schedule.mjs).
 */

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const DEFAULT_PARTIAL_SCHEDULE = Object.freeze({
  enabled: true,
  weekdayStart: '07:00',
  weekdayEnd: '17:00',
  includeWeekends: false,
  customWeekendHours: false,
  saturdayEnabled: true,
  saturdayStart: '07:00',
  saturdayEnd: '17:00',
  sundayEnabled: true,
  sundayStart: '07:00',
  sundayEnd: '17:00'
});

function parseTimeToMinutes(value) {
  const text = String(value ?? '').trim();
  const match = TIME_RE.exec(text);
  if (!match) return NaN;
  return (Number(match[1]) * 60) + Number(match[2]);
}

function timeRangeHours(startTime, endTime) {
  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) return NaN;
  return (endMin - startMin) / 60;
}

function round6(value) {
  const rounded = Math.round(Number(value) * 1e6) / 1e6;
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

function normalizePartialSchedule(raw) {
  if (!raw) return null;
  let obj = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  if (obj.enabled === false) return null;

  const weekdayStart = String(obj.weekdayStart ?? DEFAULT_PARTIAL_SCHEDULE.weekdayStart).trim();
  const weekdayEnd = String(obj.weekdayEnd ?? DEFAULT_PARTIAL_SCHEDULE.weekdayEnd).trim();
  const includeWeekends = Boolean(obj.includeWeekends);
  const customWeekendHours = includeWeekends && Boolean(obj.customWeekendHours);
  const saturdayEnabled = obj.saturdayEnabled === undefined ? true : Boolean(obj.saturdayEnabled);
  const sundayEnabled = obj.sundayEnabled === undefined ? true : Boolean(obj.sundayEnabled);
  const saturdayStart = String(obj.saturdayStart ?? weekdayStart).trim();
  const saturdayEnd = String(obj.saturdayEnd ?? weekdayEnd).trim();
  const sundayStart = String(obj.sundayStart ?? weekdayStart).trim();
  const sundayEnd = String(obj.sundayEnd ?? weekdayEnd).trim();

  return {
    enabled: true,
    weekdayStart,
    weekdayEnd,
    includeWeekends,
    customWeekendHours,
    saturdayEnabled,
    saturdayStart,
    saturdayEnd,
    sundayEnabled,
    sundayStart,
    sundayEnd
  };
}

function validatePartialSchedule(raw) {
  const schedule = normalizePartialSchedule(raw);
  if (!schedule) return null;

  const weekdayHours = timeRangeHours(schedule.weekdayStart, schedule.weekdayEnd);
  if (!Number.isFinite(weekdayHours)) {
    throw Object.assign(
      new Error('Informe horários válidos de início e término para dias úteis (término posterior ao início).'),
      { statusCode: 400 }
    );
  }

  if (schedule.includeWeekends && schedule.customWeekendHours) {
    if (!schedule.saturdayEnabled && !schedule.sundayEnabled) {
      throw Object.assign(
        new Error('Marque ao menos sábado ou domingo ao personalizar horários de final de semana, ou desmarque o trabalho aos finais de semana.'),
        { statusCode: 400 }
      );
    }
    if (schedule.saturdayEnabled && !Number.isFinite(timeRangeHours(schedule.saturdayStart, schedule.saturdayEnd))) {
      throw Object.assign(
        new Error('Informe horários válidos de início e término para sábado (término posterior ao início).'),
        { statusCode: 400 }
      );
    }
    if (schedule.sundayEnabled && !Number.isFinite(timeRangeHours(schedule.sundayStart, schedule.sundayEnd))) {
      throw Object.assign(
        new Error('Informe horários válidos de início e término para domingo (término posterior ao início).'),
        { statusCode: 400 }
      );
    }
  }

  return schedule;
}

function serializePartialSchedule(raw) {
  const validated = validatePartialSchedule(raw);
  return validated ? JSON.stringify(validated) : null;
}

function calculatePartialScheduleHours(startDate, endDate, rawSchedule) {
  const startText = typeof startDate?.toISOString === 'function' ? startDate.toISOString().slice(0, 10) : String(startDate || '').slice(0, 10);
  const endText = typeof endDate?.toISOString === 'function' ? endDate.toISOString().slice(0, 10) : String(endDate || '').slice(0, 10);
  if (!ISO_DATE_RE.test(startText) || !ISO_DATE_RE.test(endText)) {
    throw Object.assign(new Error('Informe datas válidas de início e término.'), { statusCode: 400 });
  }
  const startMs = Date.parse(`${startText}T00:00:00Z`);
  const endMs = Date.parse(`${endText}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    throw Object.assign(new Error('A data final não pode ser anterior à data inicial.'), { statusCode: 400 });
  }

  const schedule = validatePartialSchedule(rawSchedule);
  const calendarDays = Math.floor((endMs - startMs) / 86400000) + 1;
  if (!schedule) {
    return { totalHours: round6(calendarDays * 24), calendarDays, activeDays: calendarDays };
  }

  const weekdayHoursPerDay = timeRangeHours(schedule.weekdayStart, schedule.weekdayEnd);
  const saturdayHoursPerDay = !schedule.includeWeekends
    ? 0
    : (!schedule.customWeekendHours
      ? weekdayHoursPerDay
      : (schedule.saturdayEnabled ? timeRangeHours(schedule.saturdayStart, schedule.saturdayEnd) : 0));
  const sundayHoursPerDay = !schedule.includeWeekends
    ? 0
    : (!schedule.customWeekendHours
      ? weekdayHoursPerDay
      : (schedule.sundayEnabled ? timeRangeHours(schedule.sundayStart, schedule.sundayEnd) : 0));

  let activeDays = 0;
  let totalHours = 0;
  for (let i = 0; i < calendarDays; i += 1) {
    const dow = new Date(startMs + (i * 86400000)).getUTCDay();
    if (dow === 6) {
      if (saturdayHoursPerDay > 0) { activeDays += 1; totalHours += saturdayHoursPerDay; }
    } else if (dow === 0) {
      if (sundayHoursPerDay > 0) { activeDays += 1; totalHours += sundayHoursPerDay; }
    } else {
      activeDays += 1;
      totalHours += weekdayHoursPerDay;
    }
  }

  return {
    totalHours: round6(totalHours),
    calendarDays,
    activeDays,
    weekdayHoursPerDay: round6(weekdayHoursPerDay),
    saturdayHoursPerDay: round6(saturdayHoursPerDay),
    sundayHoursPerDay: round6(sundayHoursPerDay)
  };
}

module.exports = {
  DEFAULT_PARTIAL_SCHEDULE,
  parseTimeToMinutes,
  timeRangeHours,
  normalizePartialSchedule,
  validatePartialSchedule,
  serializePartialSchedule,
  calculatePartialScheduleHours
};
