/**
 * Motor compartilhado de cálculo de indisponibilidade parcial diária
 * (atividades que não indisponibilizam a UG por 24 h/dia).
 *
 * Permite configurar horário de início/término em dias úteis (seg–sex),
 * habilitar trabalho aos finais de semana e personalizar horários para sábado e domingo.
 */

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const DEFAULT_PARTIAL_SCHEDULE = Object.freeze({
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

/** Equivalente legado ao antigo flag `RETORNO_DIARIO = 1` (12 h/dia todos os dias). */
export const LEGACY_DAILY_RETURN_SCHEDULE = Object.freeze({
  enabled: true,
  weekdayStart: '06:00',
  weekdayEnd: '18:00',
  includeWeekends: true,
  customWeekendHours: false,
  saturdayEnabled: true,
  saturdayStart: '06:00',
  saturdayEnd: '18:00',
  sundayEnabled: true,
  sundayStart: '06:00',
  sundayEnd: '18:00'
});

/** Converte HH:mm em minutos desde 00:00, ou NaN se inválido. */
export function parseTimeToMinutes(value) {
  const text = String(value ?? '').trim();
  const match = TIME_RE.exec(text);
  if (!match) return NaN;
  return (Number(match[1]) * 60) + Number(match[2]);
}

/** Calcula a duração em horas entre dois horários HH:mm no mesmo dia. */
export function timeRangeHours(startTime, endTime) {
  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (!Number.isFinite(startMin) || !Number.isFinite(endMin) || endMin <= startMin) return NaN;
  return (endMin - startMin) / 60;
}

function round6(value) {
  const rounded = Math.round(Number(value) * 1e6) / 1e6;
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

function formatCompactHours(hours) {
  const clean = round6(hours);
  return `${clean.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} h`;
}

/** Normaliza um objeto ou JSON de jornada parcial; retorna null se desabilitado/ausente. */
export function normalizePartialSchedule(raw) {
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

/** Valida horários de uma jornada parcial normalizada, lançando erro amigável em caso de inconsistência. */
export function validatePartialSchedule(raw) {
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
    if (schedule.saturdayEnabled) {
      const satHours = timeRangeHours(schedule.saturdayStart, schedule.saturdayEnd);
      if (!Number.isFinite(satHours)) {
        throw Object.assign(
          new Error('Informe horários válidos de início e término para sábado (término posterior ao início).'),
          { statusCode: 400 }
        );
      }
    }
    if (schedule.sundayEnabled) {
      const sunHours = timeRangeHours(schedule.sundayStart, schedule.sundayEnd);
      if (!Number.isFinite(sunHours)) {
        throw Object.assign(
          new Error('Informe horários válidos de início e término para domingo (término posterior ao início).'),
          { statusCode: 400 }
        );
      }
    }
  }

  return schedule;
}

/**
 * Calcula o total de horas e o detalhamento por tipo de dia no intervalo civil [startIso, endIso].
 */
export function calculatePartialScheduleHours(startIso, endIso, rawSchedule) {
  const startText = String(startIso || '').slice(0, 10);
  const endText = String(endIso || '').slice(0, 10);
  if (!ISO_DATE_RE.test(startText) || !ISO_DATE_RE.test(endText)) {
    throw Object.assign(new Error('Informe datas válidas de início e término.'), { statusCode: 400 });
  }
  const startMs = Date.parse(`${startText}T00:00:00Z`);
  const endMs = Date.parse(`${endText}T00:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    throw Object.assign(new Error('A data final não pode ser anterior à data inicial.'), { statusCode: 400 });
  }

  const schedule = validatePartialSchedule(rawSchedule);
  if (!schedule) {
    const calendarDays = Math.floor((endMs - startMs) / 86400000) + 1;
    return {
      totalHours: round6(calendarDays * 24),
      calendarDays,
      activeDays: calendarDays,
      weekdayDays: 0,
      saturdayDays: 0,
      sundayDays: 0,
      weekdayHoursPerDay: 24,
      saturdayHoursPerDay: 24,
      sundayHoursPerDay: 24,
      summaryText: `${calendarDays} dia${calendarDays === 1 ? '' : 's'} (24 h/dia)`
    };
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

  const calendarDays = Math.floor((endMs - startMs) / 86400000) + 1;
  let weekdayDays = 0;
  let saturdayDays = 0;
  let sundayDays = 0;
  let totalHours = 0;

  for (let i = 0; i < calendarDays; i += 1) {
    const dow = new Date(startMs + (i * 86400000)).getUTCDay();
    if (dow === 6) {
      if (saturdayHoursPerDay > 0) {
        saturdayDays += 1;
        totalHours += saturdayHoursPerDay;
      }
    } else if (dow === 0) {
      if (sundayHoursPerDay > 0) {
        sundayDays += 1;
        totalHours += sundayHoursPerDay;
      }
    } else {
      weekdayDays += 1;
      totalHours += weekdayHoursPerDay;
    }
  }

  const activeDays = weekdayDays + saturdayDays + sundayDays;
  const parts = [];
  if (weekdayDays > 0) {
    parts.push(`${weekdayDays} dia${weekdayDays === 1 ? '' : 's'} út${weekdayDays === 1 ? 'il' : 'eis'} (${schedule.weekdayStart}–${schedule.weekdayEnd})`);
  }
  if (!schedule.includeWeekends) {
    parts.push('sem fins de semana');
  } else if (!schedule.customWeekendHours) {
    const weekendDays = saturdayDays + sundayDays;
    if (weekendDays > 0) {
      parts.push(`${weekendDays} fim de semana (${schedule.weekdayStart}–${schedule.weekdayEnd})`);
    }
  } else {
    if (saturdayDays > 0) {
      parts.push(`${saturdayDays} sáb (${schedule.saturdayStart}–${schedule.saturdayEnd})`);
    }
    if (sundayDays > 0) {
      parts.push(`${sundayDays} dom (${schedule.sundayStart}–${schedule.sundayEnd})`);
    }
  }
  if (activeDays === 0) {
    parts.unshift('0 dias com serviço no período');
  }

  return {
    totalHours: round6(totalHours),
    calendarDays,
    activeDays,
    weekdayDays,
    saturdayDays,
    sundayDays,
    weekdayHoursPerDay: round6(weekdayHoursPerDay),
    saturdayHoursPerDay: round6(saturdayHoursPerDay),
    sundayHoursPerDay: round6(sundayHoursPerDay),
    summaryText: parts.join(' · ')
  };
}

/** Formata um resumo curto de uma jornada parcial para tooltips e metadados. */
export function formatPartialScheduleBadge(rawSchedule) {
  const schedule = normalizePartialSchedule(rawSchedule);
  if (!schedule) return '';
  const wkHours = timeRangeHours(schedule.weekdayStart, schedule.weekdayEnd);
  if (!Number.isFinite(wkHours)) return 'Horário parcial';
  const base = `${schedule.weekdayStart}–${schedule.weekdayEnd} (${formatCompactHours(wkHours)}/dia)`;
  if (!schedule.includeWeekends) return `${base} · seg–sex`;
  if (!schedule.customWeekendHours) return `${base} · seg–dom`;
  const wknd = [];
  if (schedule.saturdayEnabled) wknd.push(`sáb ${schedule.saturdayStart}–${schedule.saturdayEnd}`);
  if (schedule.sundayEnabled) wknd.push(`dom ${schedule.sundayStart}–${schedule.sundayEnd}`);
  return wknd.length ? `${base} · ${wknd.join(', ')}` : `${base} · seg–sex`;
}
