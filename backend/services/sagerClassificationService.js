'use strict';

/**
 * Matriz determinística de classificação de eventos SAGER nos 8 parâmetros ONS:
 * HP, HS, HRD, HDCE, HDP, HDF, HEDP, HEDF.
 *
 * Princípios:
 * - Alocação mutuamente exclusiva por intervalo: soma exata = duração (sem HS negativa).
 * - Rejeita / bloqueia combinações ambíguas ou não homologadas (ex.: DCO + RFO + origem interna)
 *   em vez de reproduzir erros da planilha ou zerar saldos negativos arbitrariamente.
 */

const SAGER_CLASSIFICATION_VERSION = 'sager-matrix-v1';

const INTERNAL_ORIGINS = Object.freeze(new Set(['GUM', 'GGE', 'GTR', 'GOT', 'GAC', 'GAG', 'GRH']));
const HRD_ORIGINS = Object.freeze(new Set(['GCI', 'GIS', 'GIC', 'GIM', 'GVO', 'GMP', 'GMT']));
const HDCE_ORIGINS = Object.freeze(new Set(['GHN', 'GHT', 'GHI', 'GHC', 'GRE', 'GRB', 'GOU', 'GOO', 'GHM']));

const SYNCHRONIZED_STATES = Object.freeze(new Set(['LIG', 'LCS', 'LCC']));
const PROGRAMMED_OUTAGE_STATES = Object.freeze(new Set(['DPR', 'DUR']));
const FORCED_OUTAGE_STATES = Object.freeze(new Set(['DAU', 'DEM']));
const RESERVE_STATES = Object.freeze(new Set(['DCO']));

const HOUR_KEYS = Object.freeze(['HP', 'HS', 'HRD', 'HDCE', 'HDP', 'HDF', 'HEDP', 'HEDF']);
const CONSERVATION_TOLERANCE = 1e-6;

function createEmptyHours() {
  return { HP: 0, HS: 0, HRD: 0, HDCE: 0, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0 };
}

function addHours(target, delta) {
  for (const key of HOUR_KEYS) {
    target[key] += Number(delta[key]) || 0;
  }
  return target;
}

function roundHoursObject(hours, digits = 6) {
  const factor = 10 ** digits;
  const out = {};
  for (const key of HOUR_KEYS) {
    const val = Math.round((Number(hours[key]) || 0) * factor) / factor;
    out[key] = Object.is(val, -0) ? 0 : val;
  }
  return out;
}

function assertHoursConservation(hours, expectedHp = null) {
  for (const key of HOUR_KEYS) {
    const v = Number(hours[key]);
    if (!Number.isFinite(v) || v < -CONSERVATION_TOLERANCE) {
      return {
        valid: false,
        reason: `Parâmetro ${key} inválido ou negativo (${v}).`
      };
    }
  }
  const hp = Number(hours.HP);
  const sum = Number(hours.HS) + Number(hours.HRD) + Number(hours.HDCE)
    + Number(hours.HDP) + Number(hours.HDF) + Number(hours.HEDP) + Number(hours.HEDF);
  if (Math.abs(hp - sum) > CONSERVATION_TOLERANCE) {
    return {
      valid: false,
      reason: `Violação de fechamento: HP=${hp.toFixed(6)} vs soma=${sum.toFixed(6)}.`
    };
  }
  if (expectedHp !== null && Math.abs(hp - expectedHp) > CONSERVATION_TOLERANCE) {
    return {
      valid: false,
      reason: `HP (${hp.toFixed(6)}) difere do período esperado (${expectedHp.toFixed(6)}).`
    };
  }
  return { valid: true };
}

/**
 * Classifica um único intervalo [startMs, endMs) para uma UG com potência nominal conhecida.
 * Retorna:
 *  - hours: { HP, HS, HRD, HDCE, HDP, HDF, HEDP, HEDF }
 *  - dispatchCategory: 'ON' | 'RESERVE' | 'UNAVAILABLE_FORCED' | 'UNAVAILABLE_PROGRAMMED' | 'UNAVAILABLE_EXTERNAL' | 'PENDING'
 *  - ruleCode: identificador auditável da regra aplicada
 *  - pendingIssue: objeto de bloqueio caso a combinação não seja homologada
 *  - warning: aviso não bloqueante (quando aplicável)
 */
function classifyInterval(interval, nominalMW) {
  const d = Number(interval?.durationHours);
  const pNom = Number(nominalMW);
  const hours = createEmptyHours();

  if (!Number.isFinite(d) || d <= 0) {
    return { hours, dispatchCategory: 'PENDING', ruleCode: 'ZERO_DURATION', pendingIssue: null, warning: null };
  }
  if (!Number.isFinite(pNom) || pNom <= 0) {
    return {
      hours,
      dispatchCategory: 'PENDING',
      ruleCode: 'INVALID_NOMINAL_POWER',
      pendingIssue: {
        code: 'INVALID_NOMINAL_POWER',
        message: `Potência nominal inválida para a UG (${nominalMW}).`
      },
      warning: null
    };
  }

  hours.HP = d;
  const state = String(interval.state || '').trim().toUpperCase();
  const condition = String(interval.condition || '').trim().toUpperCase();
  const origin = String(interval.origin || '').trim().toUpperCase();
  const pDisp = Number(interval.availableMW);

  if (!Number.isFinite(pDisp) || pDisp < 0) {
    return {
      hours,
      dispatchCategory: 'PENDING',
      ruleCode: 'INVALID_AVAILABLE_MW',
      pendingIssue: {
        code: 'INVALID_AVAILABLE_MW',
        message: `Disponibilidade (MW) inválida no evento (${interval.availableMW}).`
      },
      warning: null
    };
  }

  // 1. Desligamento forçado (DAU / DEM)
  if (FORCED_OUTAGE_STATES.has(state)) {
    if (INTERNAL_ORIGINS.has(origin)) {
      hours.HDF = d;
      return { hours, dispatchCategory: 'UNAVAILABLE_FORCED', ruleCode: 'FORCED_INTERNAL_HDF', pendingIssue: null, warning: null };
    }
    if (HRD_ORIGINS.has(origin)) {
      hours.HRD = d;
      return { hours, dispatchCategory: 'UNAVAILABLE_EXTERNAL', ruleCode: 'FORCED_PURGED_HRD', pendingIssue: null, warning: null };
    }
    if (HDCE_ORIGINS.has(origin)) {
      hours.HDCE = d;
      return { hours, dispatchCategory: 'UNAVAILABLE_EXTERNAL', ruleCode: 'FORCED_EXTERNAL_HDCE', pendingIssue: null, warning: null };
    }
    return {
      hours,
      dispatchCategory: 'PENDING',
      ruleCode: 'UNKNOWN_FORCED_ORIGIN',
      pendingIssue: {
        code: 'UNAPPROVED_EVENT_COMBINATION',
        combo: `${state}|${condition}|${origin}`,
        message: `Combinação não homologada para desligamento forçado: ${state}/${condition || '—'}/${origin || '—'}.`
      },
      warning: null
    };
  }

  // 2. Desligamento programado ou urgência (DPR / DUR)
  if (PROGRAMMED_OUTAGE_STATES.has(state)) {
    if (INTERNAL_ORIGINS.has(origin)) {
      hours.HDP = d;
      return { hours, dispatchCategory: 'UNAVAILABLE_PROGRAMMED', ruleCode: 'PROGRAMMED_INTERNAL_HDP', pendingIssue: null, warning: null };
    }
    if (HRD_ORIGINS.has(origin)) {
      hours.HRD = d;
      return { hours, dispatchCategory: 'UNAVAILABLE_EXTERNAL', ruleCode: 'PROGRAMMED_PURGED_HRD', pendingIssue: null, warning: null };
    }
    if (HDCE_ORIGINS.has(origin)) {
      hours.HDCE = d;
      return { hours, dispatchCategory: 'UNAVAILABLE_EXTERNAL', ruleCode: 'PROGRAMMED_EXTERNAL_HDCE', pendingIssue: null, warning: null };
    }
    return {
      hours,
      dispatchCategory: 'PENDING',
      ruleCode: 'UNKNOWN_PROGRAMMED_ORIGIN',
      pendingIssue: {
        code: 'UNAPPROVED_EVENT_COMBINATION',
        combo: `${state}|${condition}|${origin}`,
        message: `Combinação não homologada para desligamento programado/urgência: ${state}/${condition || '—'}/${origin || '—'}.`
      },
      warning: null
    };
  }

  // 3. Reserva / Conveniência Operativa (DCO)
  if (RESERVE_STATES.has(state)) {
    if (!condition || condition === 'NOR' || condition === 'TST' || condition === 'NOT') {
      hours.HRD = d;
      return {
        hours,
        dispatchCategory: 'RESERVE',
        ruleCode: `RESERVE_DCO_${condition || 'NOR'}_HRD`,
        pendingIssue: null,
        warning: null
      };
    }
    if (condition === 'RFO' || condition === 'RPR') {
      if (HDCE_ORIGINS.has(origin) || HRD_ORIGINS.has(origin)) {
        hours.HRD = d;
        return {
          hours,
          dispatchCategory: 'RESERVE',
          ruleCode: `RESERVE_DCO_${condition}_EXTERNAL_HRD`,
          pendingIssue: null,
          warning: null
        };
      }
      if (INTERNAL_ORIGINS.has(origin)) {
        // Regra oficial ONS (RO-AO.BR.04 / ANEEL REN 614/2014), verificada em PERF_ONS_SAGER_PARAMETROS:
        // fração indisponível vai para HEDF/HEDP e fração disponível (P_disp / P_nom) vai para HRD (HS = 0).
        const capped = pDisp > pNom + 1e-2;
        const clampedDisp = Math.min(pNom, Math.max(0, pDisp));
        const frac = (pNom - clampedDisp) / pNom;
        const eqHours = d * frac;
        const reserveHours = d - eqHours;
        if (condition === 'RFO') {
          hours.HEDF = eqHours;
          hours.HRD = reserveHours;
        } else {
          hours.HEDP = eqHours;
          hours.HRD = reserveHours;
        }
        return {
          hours,
          dispatchCategory: 'RESERVE',
          ruleCode: `RESERVE_DCO_${condition}_INTERNAL_${condition === 'RFO' ? 'HEDF' : 'HEDP'}_HRD`,
          pendingIssue: null,
          warning: capped ? {
            code: 'AVAILABLE_MW_CAPPED_AT_NOMINAL',
            message: `Disponibilidade informada (${pDisp} MW) superior à nominal (${pNom} MW); limitada à nominal conforme apuração ONS.`
          } : null
        };
      }
    }
    return {
      hours,
      dispatchCategory: 'PENDING',
      ruleCode: 'UNKNOWN_DCO_COMBINATION',
      pendingIssue: {
        code: 'UNAPPROVED_EVENT_COMBINATION',
        combo: `${state}|${condition}|${origin}`,
        message: `Combinação não homologada em reserva: ${state}/${condition || '—'}/${origin || '—'}.`
      },
      warning: null
    };
  }

  // 4. Estados sincronizados / em operação (LIG, LCS, LCC)
  if (SYNCHRONIZED_STATES.has(state)) {
    const syncWarning = (state === 'LCS' || state === 'LCC')
      ? {
        code: 'SYNC_CONDENSER_STATE_NOTE',
        message: `Estado ${state} contabilizado na parcela sincronizada (HS/equivalente) conforme prática operacional.`
      }
      : null;

    if (!condition || condition === 'NOR') {
      hours.HS = d;
      return { hours, dispatchCategory: 'ON', ruleCode: `SYNC_${state}_NOR_HS`, pendingIssue: null, warning: syncWarning };
    }

    if (condition === 'TST' || condition === 'NOT') {
      hours.HS = d;
      return {
        hours,
        dispatchCategory: 'ON',
        ruleCode: `SYNC_${state}_${condition}_HS`,
        pendingIssue: null,
        warning: (pDisp < pNom - 1e-3) ? {
          code: 'CONDITION_TST_NOT_REDUCED_MW',
          message: `Condição ${condition} com disponibilidade reduzida (${pDisp} MW < ${pNom} MW) contabilizada em HS conforme apuração ONS.`
        } : null
      };
    }

    if (condition === 'RFO' || condition === 'RPR') {
      const capped = pDisp > pNom + 1e-2;
      const clampedDisp = Math.min(pNom, Math.max(0, pDisp));
      const frac = (pNom - clampedDisp) / pNom;
      const capWarning = capped ? {
        code: 'AVAILABLE_MW_CAPPED_AT_NOMINAL',
        message: `Disponibilidade informada (${pDisp} MW) superior à nominal (${pNom} MW); limitada à nominal conforme apuração ONS.`
      } : syncWarning;

      if (INTERNAL_ORIGINS.has(origin)) {
        const eqHours = d * frac;
        const serviceHours = d - eqHours;
        if (condition === 'RFO') {
          hours.HEDF = eqHours;
          hours.HS = serviceHours;
          return { hours, dispatchCategory: 'ON', ruleCode: `SYNC_${state}_RFO_INTERNAL_HEDF`, pendingIssue: null, warning: capWarning };
        }
        hours.HEDP = eqHours;
        hours.HS = serviceHours;
        return { hours, dispatchCategory: 'ON', ruleCode: `SYNC_${state}_RPR_INTERNAL_HEDP`, pendingIssue: null, warning: capWarning };
      }

      if (HDCE_ORIGINS.has(origin) || HRD_ORIGINS.has(origin)) {
        hours.HS = d;
        return {
          hours,
          dispatchCategory: 'ON',
          ruleCode: `SYNC_${state}_${condition}_EXTERNAL_HS`,
          pendingIssue: null,
          warning: capWarning
        };
      }
    }

    return {
      hours,
      dispatchCategory: 'PENDING',
      ruleCode: 'UNKNOWN_SYNC_COMBINATION',
      pendingIssue: {
        code: 'UNAPPROVED_EVENT_COMBINATION',
        combo: `${state}|${condition}|${origin}`,
        message: `Combinação não homologada em operação: ${state}/${condition || '—'}/${origin || '—'}.`
      },
      warning: null
    };
  }

  return {
    hours,
    dispatchCategory: 'PENDING',
    ruleCode: 'UNKNOWN_STATE',
    pendingIssue: {
      code: 'UNAPPROVED_EVENT_COMBINATION',
      combo: `${state}|${condition}|${origin}`,
      message: `Estado operativo desconhecido: ${state}.`
    },
    warning: null
  };
}

/** Classifica todos os intervalos observados de uma UG e valida conservação de HP. */
function classifyObservedIntervals(intervals, nominalMW) {
  const totals = createEmptyHours();
  const classifiedIntervals = [];
  const pendingIssues = [];
  const warnings = [];
  const seenWarningCodes = new Set();
  const rulesApplied = new Set();

  for (const interval of intervals || []) {
    const res = classifyInterval(interval, nominalMW);
    rulesApplied.add(res.ruleCode);
    if (res.pendingIssue) {
      pendingIssues.push({
        ...res.pendingIssue,
        startMs: interval.startMs,
        endMs: interval.endMs,
        durationHours: interval.durationHours
      });
    } else {
      addHours(totals, res.hours);
    }
    if (res.warning && !seenWarningCodes.has(res.warning.code)) {
      seenWarningCodes.add(res.warning.code);
      warnings.push(res.warning);
    }
    classifiedIntervals.push({
      ...interval,
      classification: res
    });
  }

  const conservation = pendingIssues.length
    ? { valid: false, reason: 'UG possui combinações pendentes de homologação.' }
    : assertHoursConservation(totals);

  return {
    matrixVersion: SAGER_CLASSIFICATION_VERSION,
    hours: totals,
    classifiedIntervals,
    pendingIssues,
    warnings,
    rulesApplied: [...rulesApplied],
    conservation
  };
}

module.exports = {
  SAGER_CLASSIFICATION_VERSION,
  INTERNAL_ORIGINS,
  HRD_ORIGINS,
  HDCE_ORIGINS,
  HOUR_KEYS,
  createEmptyHours,
  addHours,
  roundHoursObject,
  assertHoursConservation,
  classifyInterval,
  classifyObservedIntervals
};
