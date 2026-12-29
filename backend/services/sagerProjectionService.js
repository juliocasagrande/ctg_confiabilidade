'use strict';

/**
 * Motor preditivo SAGER — Modelo 3: Perfil Temporal Adaptativo (padrão),
 * com baselines internos de proporção mensal e persistência para auditoria/backtesting.
 *
 * Princípios:
 * - Separa rigorosamente tempo disponível ao despacho de indisponibilidades físicas/manutenções.
 * - Calibra p_op = h_lig / (h_lig + h_res) por interseção temporal em 3 janelas sobrepostas
 *   (mês acumulado 0,30; últimos 7 dias 0,45; últimos 3 dias 0,25) sem vazamento pós-corte.
 * - Hierarquia determinística de fallback em 5 níveis com suporte mínimo configurável.
 * - Garante conservação exata de HP e não negatividade em todos os 8 parâmetros ONS.
 */

const {
  createEmptyHours,
  addHours,
  roundHoursObject,
  assertHoursConservation,
  INTERNAL_ORIGINS
} = require('./sagerClassificationService');

const ADAPTIVE_MODEL_VERSION = 'adaptive-v1';

const DEFAULT_ADAPTIVE_CONFIG = Object.freeze({
  modelVersion: ADAPTIVE_MODEL_VERSION,
  bucketHours: 4, // 6 faixas/dia (00-04, 04-08, 08-12, 12-16, 16-20, 20-24)
  minSlotExposureHours: 4,
  minSlotDistinctDays: 2,
  minGlobalExposureHours: 24,
  windows: Object.freeze([
    Object.freeze({ id: 'month', days: null, weight: 0.30 }),
    Object.freeze({ id: 'last7d', days: 7, weight: 0.45 }),
    Object.freeze({ id: 'last3d', days: 3, weight: 0.25 })
  ])
});

const MS_PER_HOUR = 3600000;
const MS_PER_DAY = 86400000;
const SAO_PAULO_OFFSET_MS = -3 * MS_PER_HOUR;

/** Extrai dia da semana (0=Dom..6=Sáb), tipo de dia, faixa horária e chave de dia civil em UTC-3. */
function getLocalTimeSlot(utcMs, bucketHours = 4) {
  const localMs = utcMs + SAO_PAULO_OFFSET_MS;
  const d = new Date(localMs);
  const dow = d.getUTCDay();
  const hour = d.getUTCHours();
  const dayType = (dow === 0 || dow === 6) ? 'weekend' : 'weekday';
  const bucket = Math.floor(hour / bucketHours);
  const dayKey = `${d.getUTCFullYear()}-${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
  return { dow, hour, dayType, bucket, dayKey };
}

/** Calcula o próximo limite de faixa horária (ex.: múltiplo de bucketHours em hora local). */
function nextBucketBoundaryMs(utcMs, bucketHours = 4) {
  const localMs = utcMs + SAO_PAULO_OFFSET_MS;
  const bucketMs = bucketHours * MS_PER_HOUR;
  const nextLocalMs = (Math.floor(localMs / bucketMs) + 1) * bucketMs;
  return nextLocalMs - SAO_PAULO_OFFSET_MS;
}

/** Acumula exposição (h_on, h_res, dias distintos) para intervalos despacháveis em uma janela [winStartMs, cutoffMs). */
function buildWindowProfile(classifiedIntervals, winStartMs, cutoffMs, config) {
  const { bucketHours } = config;
  const byDowBucket = new Map();
  const byDayTypeBucket = new Map();
  const byBucket = new Map();
  const globalStats = { onHours: 0, resHours: 0, days: new Set() };

  const addToMap = (map, key, isOn, hours, dayKey) => {
    let entry = map.get(key);
    if (!entry) {
      entry = { onHours: 0, resHours: 0, days: new Set() };
      map.set(key, entry);
    }
    if (isOn) entry.onHours += hours;
    else entry.resHours += hours;
    entry.days.add(dayKey);
  };

  for (const seg of classifiedIntervals) {
    const cat = seg.classification?.dispatchCategory;
    if (cat !== 'ON' && cat !== 'RESERVE') continue;
    const isOn = cat === 'ON';

    let cursor = Math.max(seg.startMs, winStartMs);
    const limit = Math.min(seg.endMs, cutoffMs);
    while (cursor < limit) {
      const nextBoundary = Math.min(limit, nextBucketBoundaryMs(cursor, bucketHours));
      const hours = (nextBoundary - cursor) / MS_PER_HOUR;
      if (hours > 0) {
        const slot = getLocalTimeSlot(cursor, bucketHours);
        addToMap(byDowBucket, `${slot.dow}|${slot.bucket}`, isOn, hours, slot.dayKey);
        addToMap(byDayTypeBucket, `${slot.dayType}|${slot.bucket}`, isOn, hours, slot.dayKey);
        addToMap(byBucket, String(slot.bucket), isOn, hours, slot.dayKey);
        if (isOn) globalStats.onHours += hours;
        else globalStats.resHours += hours;
        globalStats.days.add(slot.dayKey);
      }
      cursor = nextBoundary;
    }
  }

  return { byDowBucket, byDayTypeBucket, byBucket, globalStats };
}

function resolveWindowSlotProbability(profile, slot, config) {
  const { minSlotExposureHours, minSlotDistinctDays, minGlobalExposureHours } = config;

  const evalEntry = (entry, level, minHours, minDays) => {
    if (!entry) return null;
    const total = entry.onHours + entry.resHours;
    if (total >= minHours && entry.days.size >= minDays && total > 0) {
      return {
        p: Math.min(1, Math.max(0, entry.onHours / total)),
        level,
        exposureHours: total,
        distinctDays: entry.days.size
      };
    }
    return null;
  };

  return evalEntry(profile.byDowBucket.get(`${slot.dow}|${slot.bucket}`), 1, minSlotExposureHours, minSlotDistinctDays)
    || evalEntry(profile.byDayTypeBucket.get(`${slot.dayType}|${slot.bucket}`), 2, minSlotExposureHours, minSlotDistinctDays)
    || evalEntry(profile.byBucket.get(String(slot.bucket)), 3, minSlotExposureHours, minSlotDistinctDays)
    || evalEntry(profile.globalStats, 4, minGlobalExposureHours, 1);
}

/**
 * Mescla intervalos futuros de manutenção/restrição planejada em segmentos disjuntos
 * dentro de [cutoffMs, monthEndExclusiveMs), evitando sobreposição e dupla contagem.
 */
function normalizeFuturePlannedIntervals(plannedEvents, cutoffMs, monthEndExclusiveMs) {
  if (!Array.isArray(plannedEvents) || !plannedEvents.length) return [];

  const clipped = [];
  for (const ev of plannedEvents) {
    if (!ev) continue;
    const startMs = Math.max(cutoffMs, Number(ev.startMs));
    const endMs = Math.min(monthEndExclusiveMs, Number(ev.endMs));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
    clipped.push({
      startMs,
      endMs,
      parameter: ev.parameter || 'HDP', // HDP | HDF | HRD | HDCE
      priority: ev.parameter === 'HDF' ? 3 : ev.parameter === 'HDP' ? 2 : 1,
      source: ev.source || 'planned_maintenance'
    });
  }
  if (!clipped.length) return [];

  // Particiona pelos pontos extremos e escolhe maior prioridade em caso de sobreposição
  const points = [...new Set(clipped.flatMap((seg) => [seg.startMs, seg.endMs]))].sort((a, b) => a - b);
  const merged = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (b <= a) continue;
    const covering = clipped.filter((seg) => seg.startMs <= a && seg.endMs >= b);
    if (!covering.length) continue;
    covering.sort((x, y) => y.priority - x.priority);
    const chosen = covering[0];
    const prev = merged[merged.length - 1];
    if (prev && prev.endMs === a && prev.parameter === chosen.parameter && prev.source === chosen.source) {
      prev.endMs = b;
    } else {
      merged.push({ startMs: a, endMs: b, parameter: chosen.parameter, source: chosen.source });
    }
  }
  return merged;
}

/** Determina qual parâmetro ONS corresponde a uma indisponibilidade ativa no instante de corte. */
function resolveActiveOutageParameter(lastClassified) {
  if (!lastClassified?.classification) return null;
  const cat = lastClassified.classification.dispatchCategory;
  if (cat === 'UNAVAILABLE_FORCED') return 'HDF';
  if (cat === 'UNAVAILABLE_PROGRAMMED') return 'HDP';
  if (cat === 'UNAVAILABLE_EXTERNAL') {
    const h = lastClassified.classification.hours;
    return h.HDCE > 0 ? 'HDCE' : 'HRD';
  }
  return null;
}

/** Determina eventual restrição interna ativa (HEDF/HEDP) no corte quando a UG está disponível. */
function resolveActiveInternalRestriction(lastClassified, nominalMW) {
  if (!lastClassified) return null;
  const cond = String(lastClassified.condition || '').trim().toUpperCase();
  const origin = String(lastClassified.origin || '').trim().toUpperCase();
  if ((cond !== 'RFO' && cond !== 'RPR') || !INTERNAL_ORIGINS.has(origin)) return null;
  if (!(nominalMW > 0)) return null;
  const pDisp = Math.min(nominalMW, Math.max(0, Number(lastClassified.availableMW) || 0));
  const frac = (nominalMW - pDisp) / nominalMW;
  if (frac <= 1e-9) return null;
  return {
    parameter: cond === 'RFO' ? 'HEDF' : 'HEDP',
    fraction: frac,
    availableMW: pDisp
  };
}

/**
 * Projeta o horizonte [cutoffMs, monthEndExclusiveMs) para uma única UG.
 * Suporta method: 'adaptive' (padrão — Modelo 3), 'proportional' e 'persistence'.
 */
function projectUnitFuture({
  classifiedIntervals = [],
  observedHours = createEmptyHours(),
  bounds,
  nominalMW,
  plannedEvents = [],
  method = 'adaptive',
  config = DEFAULT_ADAPTIVE_CONFIG
}) {
  const { monthStartMs, cutoffMs, monthEndExclusiveMs, totalMonthHours } = bounds;
  const projected = createEmptyHours();
  const warnings = [];
  const forecastDuration = Math.max(0, (monthEndExclusiveMs - cutoffMs) / MS_PER_HOUR);

  if (forecastDuration <= 0) {
    const total = addHours(createEmptyHours(), observedHours);
    return {
      modelVersion: config.modelVersion || ADAPTIVE_MODEL_VERSION,
      method,
      observed: roundHoursObject(observedHours),
      projected: roundHoursObject(projected),
      total: roundHoursObject(total),
      conservation: assertHoursConservation(total, totalMonthHours),
      profileQuality: {
        method,
        fallback: false,
        confidence: 'high',
        dispatchableExposureHours: 0,
        fallbackLevelMax: 0
      },
      warnings
    };
  }

  const lastClassified = classifiedIntervals.length ? classifiedIntervals[classifiedIntervals.length - 1] : null;
  const activeOutageParam = resolveActiveOutageParameter(lastClassified);

  // Combina indisponibilidade ativa no corte + manutenções futuras aprovadas no planejamento
  const forcedSegments = [];
  const futurePlanned = normalizeFuturePlannedIntervals(plannedEvents, cutoffMs, monthEndExclusiveMs);

  if (activeOutageParam) {
    // Procura manutenção planejada cobrindo o corte para conhecer a data de retorno
    const coveringPlan = futurePlanned.find((seg) => seg.startMs <= cutoffMs && seg.endMs > cutoffMs);
    if (coveringPlan) {
      forcedSegments.push({
        startMs: cutoffMs,
        endMs: coveringPlan.endMs,
        parameter: activeOutageParam,
        source: 'active_outage_with_planned_return'
      });
    } else {
      // Sem previsão de retorno confiável: persiste a indisponibilidade até o fim do mês e sinaliza
      forcedSegments.push({
        startMs: cutoffMs,
        endMs: monthEndExclusiveMs,
        parameter: activeOutageParam,
        source: 'active_outage_conservative'
      });
      warnings.push({
        code: 'ACTIVE_OUTAGE_NO_KNOWN_RETURN',
        message: `UG indisponível (${activeOutageParam}) no corte sem data de retorno no planejamento; indisponibilidade mantida até o fim do mês.`
      });
    }
  }

  for (const seg of futurePlanned) {
    forcedSegments.push(seg);
  }

  const normalizedForced = normalizeFuturePlannedIntervals(forcedSegments, cutoffMs, monthEndExclusiveMs);

  // Calcula segmentos disponíveis ao despacho = complemento de normalizedForced em [cutoffMs, monthEndExclusiveMs)
  const dispatchableSegments = [];
  let cursor = cutoffMs;
  for (const seg of normalizedForced) {
    if (seg.startMs > cursor) {
      dispatchableSegments.push({ startMs: cursor, endMs: seg.startMs });
    }
    const dur = (seg.endMs - seg.startMs) / MS_PER_HOUR;
    projected.HP += dur;
    projected[seg.parameter] += dur;
    cursor = Math.max(cursor, seg.endMs);
  }
  if (cursor < monthEndExclusiveMs) {
    dispatchableSegments.push({ startMs: cursor, endMs: monthEndExclusiveMs });
  }

  // Calibra perfis nas 3 janelas (somente sobre intervalos observados <= cutoffMs)
  const monthProfile = buildWindowProfile(classifiedIntervals, monthStartMs, cutoffMs, config);
  const monthOn = monthProfile.globalStats.onHours;
  const monthRes = monthProfile.globalStats.resHours;
  const monthDispatchable = monthOn + monthRes;

  const windowProfiles = config.windows.map((w) => {
    if (w.days === null) return { ...w, profile: monthProfile };
    const winStart = Math.max(monthStartMs, cutoffMs - w.days * MS_PER_DAY);
    return { ...w, profile: buildWindowProfile(classifiedIntervals, winStart, cutoffMs, config) };
  });

  // Último estado despachável conhecido (para fallback nível 5 e baseline persistência)
  let lastDispatchableIsOn = null;
  for (let i = classifiedIntervals.length - 1; i >= 0; i -= 1) {
    const cat = classifiedIntervals[i].classification?.dispatchCategory;
    if (cat === 'ON') { lastDispatchableIsOn = true; break; }
    if (cat === 'RESERVE') { lastDispatchableIsOn = false; break; }
  }

  const activeRestriction = activeOutageParam ? null : resolveActiveInternalRestriction(lastClassified, nominalMW);
  let usedFallback = false;
  let maxFallbackLevel = 0;
  let projectedOnHours = 0;
  let projectedResHours = 0;

  const computeSlotProbability = (slot) => {
    if (method === 'persistence') {
      return { p: lastDispatchableIsOn === false ? 0 : 1, level: 5, fallback: false };
    }
    if (method === 'proportional') {
      if (monthDispatchable > 0) {
        return { p: Math.min(1, Math.max(0, monthOn / monthDispatchable)), level: 4, fallback: false };
      }
      return { p: lastDispatchableIsOn === false ? 0 : 1, level: 5, fallback: true };
    }

    // Modelo 3 — Perfil temporal adaptativo
    let weightedSum = 0;
    let weightTotal = 0;
    let worstLevel = 1;
    for (const wp of windowProfiles) {
      const resolved = resolveWindowSlotProbability(wp.profile, slot, config);
      if (resolved) {
        weightedSum += resolved.p * wp.weight;
        weightTotal += wp.weight;
        if (resolved.level > worstLevel) worstLevel = resolved.level;
      }
    }
    if (weightTotal > 0) {
      return {
        p: Math.min(1, Math.max(0, weightedSum / weightTotal)),
        level: worstLevel,
        fallback: worstLevel >= 4
      };
    }

    // Fallback nível 5: proporção global do mês (mesmo com pouca exposição) ou último estado válido
    if (monthDispatchable > 0) {
      return {
        p: Math.min(1, Math.max(0, monthOn / monthDispatchable)),
        level: 5,
        fallback: true
      };
    }
    return {
      p: lastDispatchableIsOn === false ? 0 : 1,
      level: 5,
      fallback: true
    };
  };

  for (const seg of dispatchableSegments) {
    let segCursor = seg.startMs;
    while (segCursor < seg.endMs) {
      const nextBoundary = Math.min(seg.endMs, nextBucketBoundaryMs(segCursor, config.bucketHours));
      const d = (nextBoundary - segCursor) / MS_PER_HOUR;
      if (d > 0) {
        const slot = getLocalTimeSlot(segCursor, config.bucketHours);
        const { p, level, fallback } = computeSlotProbability(slot);
        if (fallback) usedFallback = true;
        if (level > maxFallbackLevel) maxFallbackLevel = level;

        const hOn = d * p;
        const hRes = d * (1 - p);
        projectedOnHours += hOn;
        projectedResHours += hRes;
        projected.HP += d;

        if (activeRestriction) {
          const eqOn = hOn * activeRestriction.fraction;
          const eqRes = hRes * activeRestriction.fraction;
          projected[activeRestriction.parameter] += eqOn + eqRes;
          projected.HS += hOn - eqOn;
          projected.HRD += hRes - eqRes;
        } else {
          projected.HS += hOn;
          projected.HRD += hRes;
        }
      }
      segCursor = nextBoundary;
    }
  }

  if (dispatchableSegments.length > 0 && monthDispatchable < config.minGlobalExposureHours) {
    warnings.push({
      code: 'LOW_DISPATCHABLE_SUPPORT',
      message: `Baixa exposição despachável observada (${monthDispatchable.toFixed(1)} h < ${config.minGlobalExposureHours} h); aplicado fallback determinístico.`
    });
  }

  const totalRaw = addHours(addHours(createEmptyHours(), observedHours), projected);
  const conservation = assertHoursConservation(totalRaw, totalMonthHours);

  const confidence = !dispatchableSegments.length
    ? 'high'
    : (maxFallbackLevel <= 2 && monthDispatchable >= 72)
      ? 'high'
      : (maxFallbackLevel <= 4 && monthDispatchable >= config.minGlobalExposureHours)
        ? 'medium'
        : 'low';

  return {
    modelVersion: config.modelVersion || ADAPTIVE_MODEL_VERSION,
    method,
    observed: roundHoursObject(observedHours),
    projected: roundHoursObject(projected),
    total: roundHoursObject(totalRaw),
    conservation,
    profileQuality: {
      method,
      fallback: usedFallback,
      confidence,
      dispatchableExposureHours: Number(monthDispatchable.toFixed(4)),
      monthUtilizationRatio: monthDispatchable > 0 ? Number((monthOn / monthDispatchable).toFixed(6)) : null,
      projectedOnHours: Number(projectedOnHours.toFixed(4)),
      projectedReserveHours: Number(projectedResHours.toFixed(4)),
      fallbackLevelMax: maxFallbackLevel,
      plannedFutureSegments: normalizedForced.length,
      activeOutageAtCutoff: activeOutageParam,
      activeRestrictionAtCutoff: activeRestriction ? activeRestriction.parameter : null
    },
    warnings
  };
}

module.exports = {
  ADAPTIVE_MODEL_VERSION,
  DEFAULT_ADAPTIVE_CONFIG,
  getLocalTimeSlot,
  buildWindowProfile,
  normalizeFuturePlannedIntervals,
  projectUnitFuture
};
