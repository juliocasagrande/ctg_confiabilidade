'use strict';

/**
 * Reconstrução temporal determinística de eventos SAGER por unidade geradora.
 * Modela intervalos semiabertos [início, fim) em America/Sao_Paulo, separando
 * estritamente o período observado [monthStart, cutoff) do horizonte futuro [cutoff, monthEndExclusive).
 */

const { buildSaoPauloTimestamp, parseIsoSaoPaulo } = require('./sagerParserService');

function getMonthBoundsSaoPaulo(competence) {
  const match = String(competence || '').trim().match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!match) {
    throw Object.assign(new Error('Competência inválida. Use o formato AAAA-MM.'), { statusCode: 400 });
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const start = buildSaoPauloTimestamp(year, month, 1, 0, 0, 0);
  const endExclusive = buildSaoPauloTimestamp(nextYear, nextMonth, 1, 0, 0, 0);
  const totalMonthHours = (endExclusive.utcMs - start.utcMs) / 3600000;
  return {
    competence: `${year}-${String(month).padStart(2, '0')}`,
    monthStartMs: start.utcMs,
    monthStartIso: start.iso,
    monthEndExclusiveMs: endExclusive.utcMs,
    monthEndExclusiveIso: endExclusive.iso,
    totalMonthHours
  };
}

function validateCutoff(competence, cutoffIso) {
  const bounds = getMonthBoundsSaoPaulo(competence);
  const parsed = parseIsoSaoPaulo(cutoffIso);
  if (!parsed) {
    throw Object.assign(
      new Error('Data/hora de corte inválida. Informe no formato AAAA-MM-DDTHH:mm (horário de Brasília).'),
      { statusCode: 400, code: 'SAGER_INVALID_CUTOFF' }
    );
  }
  if (parsed.utcMs <= bounds.monthStartMs || parsed.utcMs > bounds.monthEndExclusiveMs) {
    throw Object.assign(
      new Error(`A data/hora de corte deve estar entre ${bounds.monthStartIso} (exclusivo) e ${bounds.monthEndExclusiveIso} (inclusivo).`),
      { statusCode: 422, code: 'SAGER_CUTOFF_OUT_OF_MONTH' }
    );
  }
  return {
    ...bounds,
    cutoffMs: parsed.utcMs,
    cutoffIso: parsed.iso,
    observedHours: (parsed.utcMs - bounds.monthStartMs) / 3600000,
    forecastHours: (bounds.monthEndExclusiveMs - parsed.utcMs) / 3600000
  };
}

function isSameEventPayload(a, b) {
  return a.state === b.state
    && a.condition === b.condition
    && a.origin === b.origin
    && Math.abs(a.availableMW - b.availableMW) <= 1e-6
    && a.status === b.status;
}

/**
 * Reconstrói a linha do tempo observada [monthStartMs, cutoffMs) para uma única UG.
 * - Deduplica eventos idênticos no mesmo timestamp.
 * - Bloqueia conflitos simultâneos ou número ONS inconsistente.
 * - Bloqueia eventos futuros posteriores ao corte confirmado.
 * - Exige estado inicial válido em monthStartMs (sem mascarar lacunas).
 */
function reconstructUnitTimeline(unitEvents, bounds) {
  const { monthStartMs, cutoffMs } = bounds;
  const issues = [];
  const warnings = [];
  let deduplicatedCount = 0;

  if (!Array.isArray(unitEvents) || !unitEvents.length) {
    return {
      intervals: [],
      lastEvent: null,
      latestEventMs: null,
      latestEventIso: null,
      observedHours: 0,
      gapAfterLastEventHours: null,
      deduplicatedCount: 0,
      issues: [{ code: 'MISSING_UNIT_EVENTS', message: 'UG sem eventos no arquivo SAGER.' }],
      warnings
    };
  }

  // Ordenação determinística por timestamp e linha original
  const sorted = [...unitEvents].sort((a, b) => a.startedAtMs - b.startedAtMs || a.rowNumber - b.rowNumber);

  // Verifica eventos posteriores ao corte
  const futureEvents = sorted.filter((ev) => ev.startedAtMs > cutoffMs);
  if (futureEvents.length) {
    issues.push({
      code: 'FUTURE_EVENTS_AFTER_CUTOFF',
      message: `${futureEvents.length} evento(s) com início posterior ao corte informado (${bounds.cutoffIso}). Ajuste a data/hora de corte.`,
      count: futureEvents.length,
      firstFutureIso: futureEvents[0].startedAtIso
    });
  }

  // Deduplica e detecta conflitos no mesmo timestamp ou mesmo Número ONS inconsistente
  const byOnsId = new Map();
  const cleaned = [];
  for (const ev of sorted) {
    if (ev.startedAtMs > cutoffMs) continue;
    if (ev.onsEventId) {
      const prevOns = byOnsId.get(ev.onsEventId);
      if (prevOns && (prevOns.startedAtMs !== ev.startedAtMs || !isSameEventPayload(prevOns, ev))) {
        issues.push({
          code: 'INCONSISTENT_ONS_EVENT_ID',
          message: `Número ONS duplicado com atributos conflitantes (${ev.onsEventId}).`,
          onsEventId: ev.onsEventId
        });
        continue;
      }
      byOnsId.set(ev.onsEventId, ev);
    }

    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.startedAtMs === ev.startedAtMs) {
      if (isSameEventPayload(prev, ev)) {
        deduplicatedCount += 1;
        continue;
      }
      issues.push({
        code: 'CONFLICTING_SIMULTANEOUS_EVENTS',
        message: `Eventos conflitantes no mesmo instante (${ev.startedAtIso}): ${prev.state}/${prev.condition} vs ${ev.state}/${ev.condition}.`,
        timestampIso: ev.startedAtIso
      });
      continue;
    }
    cleaned.push(ev);
  }

  // Status NAC (Não Acordado) e REV (Revisado ONS): na apuração mensal provisória do SAGER/ONS
  // (RO-AO.BR.04), o registro vigente no ONS é computado enquanto a contestação não é deferida;
  // sinalizamos como alerta auditável sem bloquear o cálculo da prévia.
  const nacEvents = cleaned.filter((ev) => ev.status === 'NAC');
  if (nacEvents.length) {
    warnings.push({
      code: 'STATUS_NAC_PROVISIONAL',
      message: `${nacEvents.length} evento(s) com status NAC (Não Acordado) computado(s) provisoriamente conforme registro vigente do ONS.`,
      count: nacEvents.length
    });
  }
  const revEvents = cleaned.filter((ev) => ev.status === 'REV');
  if (revEvents.length) {
    warnings.push({
      code: 'STATUS_REV_PRESENT',
      message: `${revEvents.length} evento(s) com status REV (Revisado ONS) considerado(s) na simulação.`,
      count: revEvents.length
    });
  }

  // Exige estado de abertura válido em monthStartMs (evento exatamente em monthStartMs ou anterior)
  const coveringStart = cleaned.filter((ev) => ev.startedAtMs <= monthStartMs);
  if (!coveringStart.length) {
    issues.push({
      code: 'MISSING_INITIAL_STATE',
      message: `Ausência de estado inicial válido em ${bounds.monthStartIso} (primeiro evento em ${cleaned[0]?.startedAtIso || '—'}).`
    });
    return {
      intervals: [],
      lastEvent: cleaned[cleaned.length - 1] || null,
      latestEventMs: cleaned.length ? cleaned[cleaned.length - 1].startedAtMs : null,
      latestEventIso: cleaned.length ? cleaned[cleaned.length - 1].startedAtIso : null,
      observedHours: 0,
      gapAfterLastEventHours: null,
      deduplicatedCount,
      issues,
      warnings
    };
  }

  // Mantém apenas o último evento <= monthStartMs como estado de abertura + todos os eventos em (monthStartMs, cutoffMs]
  const openingEvent = coveringStart[coveringStart.length - 1];
  const inMonthEvents = cleaned.filter((ev) => ev.startedAtMs > monthStartMs && ev.startedAtMs <= cutoffMs);
  const timelineEvents = [openingEvent, ...inMonthEvents];

  const intervals = [];
  for (let i = 0; i < timelineEvents.length; i += 1) {
    const current = timelineEvents[i];
    const next = timelineEvents[i + 1];
    const startMs = Math.max(monthStartMs, current.startedAtMs);
    const endMs = next ? Math.min(cutoffMs, next.startedAtMs) : cutoffMs;
    if (endMs <= startMs) continue;
    intervals.push({
      startMs,
      endMs,
      durationHours: (endMs - startMs) / 3600000,
      state: current.state,
      condition: current.condition,
      origin: current.origin,
      availableMW: current.availableMW,
      status: current.status,
      onsEventId: current.onsEventId,
      rowNumber: current.rowNumber
    });
  }

  const lastEvent = timelineEvents[timelineEvents.length - 1];
  const observedHours = intervals.reduce((sum, seg) => sum + seg.durationHours, 0);
  const gapAfterLastEventHours = Math.max(0, (cutoffMs - lastEvent.startedAtMs) / 3600000);

  return {
    intervals,
    lastEvent,
    latestEventMs: lastEvent.startedAtMs,
    latestEventIso: lastEvent.startedAtIso,
    observedHours,
    gapAfterLastEventHours,
    deduplicatedCount,
    issues,
    warnings
  };
}

module.exports = {
  getMonthBoundsSaoPaulo,
  validateCutoff,
  reconstructUnitTimeline
};
