/**
 * Modelo interativo de projeção e simulação de AjI (Ilha Solteira e Jupiá).
 *
 * Responsabilidades:
 * - Consolidar ciclos tarifários 2019/20–2047/48 (histórico, homologado, Fcst e IPCA histórico)
 * - Integrar os IDs de corte (dezembro) de cenários salvos ou do Plano Oficial
 * - Propagar edições manuais de IPCA em cascata sobre o GAG anual atualizado de cada ciclo
 * - Recalcular AjI e desvios vs. Plano Oficial em tempo real para edições manuais de ID e IPCA
 * - Produzir KPIs executivos, tabela de fatores IPCA e nomes padronizados para exportação PNG
 */

import {
  AJI_CONCESSION_END_YEAR,
  AJI_ILS_CEG,
  AJI_JUP_CEG,
  CALC_VERSION,
  DEFAULT_ID_REF_AJI,
  calculateAjiCycle,
  calculateIdRefAji,
  computeHistoricalIpcaRate,
  ensureAjiCyclesToConcessionEnd,
  roundBrl,
  roundDecimal
} from './fid-financial-engine.mjs';

function tariffCycleLabelFromStart(startYear) {
  return `${startYear}/${String(startYear + 1).slice(-2)}`;
}

export { AJI_ILS_CEG, AJI_JUP_CEG, AJI_CONCESSION_END_YEAR, CALC_VERSION, DEFAULT_ID_REF_AJI };

export const PLANT_SCOPE_LABELS = Object.freeze({
  both: 'Ilha Solteira e Jupiá',
  ils: 'Ilha Solteira',
  jup: 'Jupiá'
});

export const STATUS_META = Object.freeze({
  HOMOLOGADO_CARENCIA: { short: 'CARÊNCIA', label: 'Homologado (Carência)', group: 'historico' },
  HISTORICO_CORP: { short: 'HIST', label: 'Histórico Corporativo', group: 'historico' },
  HOMOLOGADO: { short: 'HOM', label: 'Homologado ANEEL', group: 'homologado' },
  HOMOLOGADO_CORP: { short: 'CORP', label: 'Homologado / Despacho', group: 'homologado' },
  PROJETADO_FCST: { short: 'FCST', label: 'Forecast Corporativo', group: 'fcst' },
  PROJETADO_IPCA: { short: 'IPCA', label: 'Projetado IPCA Histórico', group: 'ipca' }
});

/** Calcula diferença de meses entre duas competências YYYY-MM. */
export function monthsBetween(startYm, endYm) {
  const [sy, sm] = String(startYm || '').split('-').map(Number);
  const [ey, em] = String(endYm || '').split('-').map(Number);
  if (!Number.isFinite(sy) || !Number.isFinite(sm) || !Number.isFinite(ey) || !Number.isFinite(em)) return 24;
  return Math.max(1, (ey - sy) * 12 + (em - sm));
}

/** Constrói mapa { 'YYYY-MM': id_verificado } a partir dos resultados projetados de um cenário. */
export function buildCutoffIdMapFromResults(resultados = []) {
  const map = new Map();
  for (const row of resultados || []) {
    if (!row?.mes || !String(row.mes).endsWith('-12')) continue;
    const idv = Number(row.id_verificado);
    if (Number.isFinite(idv)) map.set(row.mes, idv);
  }
  return map;
}

/**
 * Resolve o IDv consolidado de um ciclo para uma usina (cenário selecionado, histórico ou fallback).
 */
function resolveCycleIdv(cycleRow, cutoffMap, fallbackCutoffMap) {
  if (!cycleRow) return { idv: null, source: 'missing' };
  const corteMes = String(cycleRow.corte_idv || '').slice(0, 7);
  if (corteMes && cutoffMap instanceof Map && cutoffMap.has(corteMes)) {
    return { idv: cutoffMap.get(corteMes), source: 'scenario' };
  }
  if (corteMes && fallbackCutoffMap instanceof Map && fallbackCutoffMap.has(corteMes)) {
    return { idv: fallbackCutoffMap.get(corteMes), source: 'official' };
  }
  if (cycleRow.status === 'HOMOLOGADO_CARENCIA') {
    return { idv: calculateIdRefAji(cycleRow.teif_ref_aji, cycleRow.ip_ref_aji), source: 'carencia' };
  }
  if (cycleRow.fator_aji_esperado != null && Number.isFinite(Number(cycleRow.fator_aji_esperado))) {
    const idRef = calculateIdRefAji(cycleRow.teif_ref_aji, cycleRow.ip_ref_aji);
    return { idv: idRef + Number(cycleRow.fator_aji_esperado), source: 'historico_ssot' };
  }
  return { idv: null, source: 'missing' };
}

/**
 * Monta a série completa de ciclos (2019/20–2047/48) com cascata de IPCA e overrides manuais de ID/IPCA.
 */
export function buildAjiProjectionModel({
  rawCycles = [],
  endCycleYear = AJI_CONCESSION_END_YEAR,
  ilsScenarioCutoffs = new Map(),
  jupScenarioCutoffs = new Map(),
  ilsOfficialCutoffs = new Map(),
  jupOfficialCutoffs = new Map(),
  ilsBaseCutoffs = null,
  jupBaseCutoffs = null,
  useSimGagForBase = false,
  ipcaOverrides = {},
  idOverridesIls = {},
  idOverridesJup = {},
  fatorPrecisao = 4
} = {}) {
  const effectiveIlsBaseCutoffs = ilsBaseCutoffs || ilsOfficialCutoffs;
  const effectiveJupBaseCutoffs = jupBaseCutoffs || jupOfficialCutoffs;
  const allCycles = ensureAjiCyclesToConcessionEnd(rawCycles, {
    endCycleStartYear: endCycleYear,
    useFallbackSeed: true
  });
  const historicalIpcaRate = computeHistoricalIpcaRate(allCycles);

  const ilsByStart = new Map();
  const jupByStart = new Map();
  for (const row of allCycles) {
    if (!row?.ciclo_inicio) continue;
    if (row.cod_ceg === AJI_ILS_CEG) ilsByStart.set(row.ciclo_inicio, row);
    else if (row.cod_ceg === AJI_JUP_CEG) jupByStart.set(row.ciclo_inicio, row);
  }

  const allStarts = [...new Set([...ilsByStart.keys(), ...jupByStart.keys()])].sort();

  const rows = [];
  let prevBaseIlsGag = null;
  let prevBaseJupGag = null;
  let prevSimIlsGag = null;
  let prevSimJupGag = null;
  let ipcaDiverged = false;
  let cumIpcaBaseFactor = 1;
  let cumIpcaSimFactor = 1;

  for (let idx = 0; idx < allStarts.length; idx += 1) {
    const cicloInicio = allStarts[idx];
    const startYear = Number(cicloInicio.slice(0, 4));
    const cicloLabel = tariffCycleLabelFromStart(startYear);
    const ilsRaw = ilsByStart.get(cicloInicio) || null;
    const jupRaw = jupByStart.get(cicloInicio) || null;
    const refRow = ilsRaw || jupRaw;
    const corteIdv = refRow?.corte_idv || `${startYear - 1}-12-31`;
    const corteMes = corteIdv.slice(0, 7);
    const status = String(refRow?.status || 'PROJETADO_IPCA').toUpperCase();
    const statusMeta = STATUS_META[status] || { short: status, label: status, group: 'ipca' };

    const baseGagIls = ilsRaw?.gag_brl_ano != null ? Number(ilsRaw.gag_brl_ano) : null;
    const baseGagJup = jupRaw?.gag_brl_ano != null ? Number(jupRaw.gag_brl_ano) : null;

    // IPCA base do ciclo (tabela SSOT ou taxa histórica para PROJETADO_IPCA)
    const rawIpca = refRow?.ipca_tabela_ref != null && Number.isFinite(Number(refRow.ipca_tabela_ref))
      ? Number(refRow.ipca_tabela_ref)
      : (prevBaseIlsGag && baseGagIls ? roundDecimal((baseGagIls / prevBaseIlsGag) - 1, 6) : historicalIpcaRate);

    const hasIpcaOverride = Object.prototype.hasOwnProperty.call(ipcaOverrides, cicloLabel)
      && ipcaOverrides[cicloLabel] !== null
      && ipcaOverrides[cicloLabel] !== ''
      && Number.isFinite(Number(ipcaOverrides[cicloLabel]));
    const simIpcaRate = hasIpcaOverride ? Number(ipcaOverrides[cicloLabel]) : rawIpca;

    if (hasIpcaOverride && Math.abs(simIpcaRate - rawIpca) > 1e-7) {
      ipcaDiverged = true;
    }

    // Cálculo do GAG atualizado com cascata de IPCA editável
    let simGagIls = baseGagIls;
    let simGagJup = baseGagJup;

    if (idx > 0 && ipcaDiverged) {
      if (hasIpcaOverride) {
        if (prevSimIlsGag != null) simGagIls = roundBrl(prevSimIlsGag * (1 + simIpcaRate));
        if (prevSimJupGag != null) simGagJup = roundBrl(prevSimJupGag * (1 + simIpcaRate));
      } else {
        const ilsGrowth = (prevBaseIlsGag && baseGagIls) ? (baseGagIls / prevBaseIlsGag) : (1 + simIpcaRate);
        const jupGrowth = (prevBaseJupGag && baseGagJup) ? (baseGagJup / prevBaseJupGag) : (1 + simIpcaRate);
        if (prevSimIlsGag != null) simGagIls = roundBrl(prevSimIlsGag * ilsGrowth);
        if (prevSimJupGag != null) simGagJup = roundBrl(prevSimJupGag * jupGrowth);
      }
    }

    if (idx > 0) {
      cumIpcaBaseFactor *= (1 + rawIpca);
      cumIpcaSimFactor *= (1 + simIpcaRate);
    }

    // IDv (Base de Comparação vs. Cenário Ativo + Edição Manual)
    const baseIdIlsInfo = resolveCycleIdv(ilsRaw, effectiveIlsBaseCutoffs, ilsOfficialCutoffs);
    const baseIdJupInfo = resolveCycleIdv(jupRaw, effectiveJupBaseCutoffs, jupOfficialCutoffs);
    const scenIdIlsInfo = resolveCycleIdv(ilsRaw, ilsScenarioCutoffs, ilsOfficialCutoffs);
    const scenIdJupInfo = resolveCycleIdv(jupRaw, jupScenarioCutoffs, jupOfficialCutoffs);

    const hasIdOverrideIls = Object.prototype.hasOwnProperty.call(idOverridesIls, cicloLabel)
      && idOverridesIls[cicloLabel] !== null
      && idOverridesIls[cicloLabel] !== ''
      && Number.isFinite(Number(idOverridesIls[cicloLabel]));
    const hasIdOverrideJup = Object.prototype.hasOwnProperty.call(idOverridesJup, cicloLabel)
      && idOverridesJup[cicloLabel] !== null
      && idOverridesJup[cicloLabel] !== ''
      && Number.isFinite(Number(idOverridesJup[cicloLabel]));

    const simIdIls = hasIdOverrideIls ? Number(idOverridesIls[cicloLabel]) : scenIdIlsInfo.idv;
    const simIdJup = hasIdOverrideJup ? Number(idOverridesJup[cicloLabel]) : scenIdJupInfo.idv;

    // Cálculo determinístico do AjI via motor único SSOT
    const ilsCalcSim = ilsRaw ? calculateAjiCycle({
      cod_ceg: AJI_ILS_CEG,
      idv: simIdIls,
      corte_mes: corteMes,
      ciclo: { ...ilsRaw, gag_brl_ano: simGagIls },
      fator_precisao: fatorPrecisao
    }) : null;
    const jupCalcSim = jupRaw ? calculateAjiCycle({
      cod_ceg: AJI_JUP_CEG,
      idv: simIdJup,
      corte_mes: corteMes,
      ciclo: { ...jupRaw, gag_brl_ano: simGagJup },
      fator_precisao: fatorPrecisao
    }) : null;

    const ilsCalcBase = ilsRaw ? calculateAjiCycle({
      cod_ceg: AJI_ILS_CEG,
      idv: baseIdIlsInfo.idv,
      corte_mes: corteMes,
      ciclo: useSimGagForBase ? { ...ilsRaw, gag_brl_ano: simGagIls } : ilsRaw,
      fator_precisao: fatorPrecisao
    }) : null;
    const jupCalcBase = jupRaw ? calculateAjiCycle({
      cod_ceg: AJI_JUP_CEG,
      idv: baseIdJupInfo.idv,
      corte_mes: corteMes,
      ciclo: useSimGagForBase ? { ...jupRaw, gag_brl_ano: simGagJup } : jupRaw,
      fator_precisao: fatorPrecisao
    }) : null;

    const ajiIlsBrl = ilsCalcSim?.aji_brl ?? null;
    const ajiJupBrl = jupCalcSim?.aji_brl ?? null;
    const ajiTotalBrl = (ajiIlsBrl != null || ajiJupBrl != null)
      ? roundBrl((ajiIlsBrl || 0) + (ajiJupBrl || 0))
      : null;

    const ajiBaseIlsBrl = ilsCalcBase?.aji_brl ?? null;
    const ajiBaseJupBrl = jupCalcBase?.aji_brl ?? null;
    const ajiBaseTotalBrl = (ajiBaseIlsBrl != null || ajiBaseJupBrl != null)
      ? roundBrl((ajiBaseIlsBrl || 0) + (ajiBaseJupBrl || 0))
      : null;

    const deltaIlsBrl = (ajiIlsBrl != null && ajiBaseIlsBrl != null) ? roundBrl(ajiIlsBrl - ajiBaseIlsBrl) : null;
    const deltaJupBrl = (ajiJupBrl != null && ajiBaseJupBrl != null) ? roundBrl(ajiJupBrl - ajiBaseJupBrl) : null;
    const deltaTotalBrl = (ajiTotalBrl != null && ajiBaseTotalBrl != null) ? roundBrl(ajiTotalBrl - ajiBaseTotalBrl) : null;

    rows.push({
      index: idx,
      startYear,
      cicloLabel,
      cicloInicio,
      cicloFim: refRow?.ciclo_fim || `${startYear + 1}-06-30`,
      corteIdv,
      corteMes,
      status,
      statusShort: statusMeta.short,
      statusLabel: statusMeta.label,
      statusGroup: statusMeta.group,
      fonteAto: refRow?.ato_versao || refRow?.fonte_gag_aji || '—',
      idRefAji: calculateIdRefAji(refRow?.teif_ref_aji, refRow?.ip_ref_aji),
      baseIpcaRate: rawIpca,
      simIpcaRate,
      ipcaEdited: hasIpcaOverride,
      ipcaCascaded: ipcaDiverged && !hasIpcaOverride,
      cumIpcaBaseFactor: roundDecimal(cumIpcaBaseFactor, 6),
      cumIpcaSimFactor: roundDecimal(cumIpcaSimFactor, 6),
      ils: {
        baseGagBrl: baseGagIls,
        gagBrl: simGagIls,
        baseIdv: baseIdIlsInfo.idv,
        scenarioIdv: scenIdIlsInfo.idv,
        idv: simIdIls,
        idSource: hasIdOverrideIls ? 'manual' : scenIdIlsInfo.source,
        idEdited: hasIdOverrideIls,
        fatorAji: ilsCalcSim?.fator_aji ?? null,
        fatorBaseAji: ilsCalcBase?.fator_aji ?? null,
        ajiBrl: ajiIlsBrl,
        ajiBaseBrl: ajiBaseIlsBrl,
        deltaBrl: deltaIlsBrl
      },
      jup: {
        baseGagBrl: baseGagJup,
        gagBrl: simGagJup,
        baseIdv: baseIdJupInfo.idv,
        scenarioIdv: scenIdJupInfo.idv,
        idv: simIdJup,
        idSource: hasIdOverrideJup ? 'manual' : scenIdJupInfo.source,
        idEdited: hasIdOverrideJup,
        fatorAji: jupCalcSim?.fator_aji ?? null,
        fatorBaseAji: jupCalcBase?.fator_aji ?? null,
        ajiBrl: ajiJupBrl,
        ajiBaseBrl: ajiBaseJupBrl,
        deltaBrl: deltaJupBrl
      },
      gagTotalBrl: roundBrl((simGagIls || 0) + (simGagJup || 0)),
      gagBaseTotalBrl: roundBrl((baseGagIls || 0) + (baseGagJup || 0)),
      ajiTotalBrl,
      ajiBaseTotalBrl,
      deltaTotalBrl,
      hasAnyManualEdit: hasIpcaOverride || hasIdOverrideIls || hasIdOverrideJup
    });

    prevBaseIlsGag = baseGagIls;
    prevBaseJupGag = baseGagJup;
    prevSimIlsGag = simGagIls;
    prevSimJupGag = simGagJup;
  }

  return {
    calcVersion: CALC_VERSION,
    historicalIpcaRate,
    endCycleYear,
    rows
  };
}

/** Filtra linhas do modelo pelo intervalo de ciclos (startCycleLabel..endCycleLabel). */
export function sliceProjectionRows(rows = [], startCycleLabel = '', endCycleLabel = '') {
  return rows.filter((row) => {
    if (startCycleLabel && row.cicloLabel < startCycleLabel) return false;
    if (endCycleLabel && row.cicloLabel > endCycleLabel) return false;
    return true;
  });
}

/**
 * Calcula KPIs consolidados para o período e escopo de usinas selecionado (`both` | `ils` | `jup`).
 */
export function computeAjiKpis(rows = [], { scope = 'both', historicalIpcaRate = 0.050487 } = {}) {
  const validScope = scope === 'ils' || scope === 'jup' ? scope : 'both';

  let totalAjiCentavos = 0;
  let totalBaseCentavos = 0;
  let totalIlsCentavos = 0;
  let totalJupCentavos = 0;
  let totalGagCentavos = 0;
  let activeCycles = 0;
  let bestCycle = null;
  let worstCycle = null;
  let idvSum = 0;
  let idvCount = 0;
  let fatorSum = 0;
  let fatorCount = 0;
  let ipcaProduct = 1;
  let ipcaCount = 0;
  let editedIpcaCount = 0;
  let editedIdCount = 0;

  const seriesCumulative = [];
  let runningAji = 0;
  let runningBase = 0;

  for (const row of rows) {
    const ajiVal = validScope === 'ils' ? row.ils.ajiBrl : (validScope === 'jup' ? row.jup.ajiBrl : row.ajiTotalBrl);
    const baseVal = validScope === 'ils' ? row.ils.ajiBaseBrl : (validScope === 'jup' ? row.jup.ajiBaseBrl : row.ajiBaseTotalBrl);
    const gagVal = validScope === 'ils' ? row.ils.gagBrl : (validScope === 'jup' ? row.jup.gagBrl : row.gagTotalBrl);

    if (row.ipcaEdited) editedIpcaCount += 1;
    if ((validScope === 'both' || validScope === 'ils') && row.ils.idEdited) editedIdCount += 1;
    if ((validScope === 'both' || validScope === 'jup') && row.jup.idEdited) editedIdCount += 1;

    if (Number.isFinite(row.simIpcaRate)) {
      ipcaProduct *= (1 + row.simIpcaRate);
      ipcaCount += 1;
    }

    if (gagVal != null) totalGagCentavos += Math.round(gagVal * 100);

    if (ajiVal != null) {
      totalAjiCentavos += Math.round(ajiVal * 100);
      runningAji = roundBrl(runningAji + ajiVal);
      if (row.status !== 'HOMOLOGADO_CARENCIA') {
        activeCycles += 1;
        if (!bestCycle || ajiVal > bestCycle.ajiBrl) bestCycle = { cicloLabel: row.cicloLabel, ajiBrl: ajiVal };
        if (!worstCycle || ajiVal < worstCycle.ajiBrl) worstCycle = { cicloLabel: row.cicloLabel, ajiBrl: ajiVal };
      }
    }
    if (baseVal != null) {
      totalBaseCentavos += Math.round(baseVal * 100);
      runningBase = roundBrl(runningBase + baseVal);
    }
    if (row.ils.ajiBrl != null) totalIlsCentavos += Math.round(row.ils.ajiBrl * 100);
    if (row.jup.ajiBrl != null) totalJupCentavos += Math.round(row.jup.ajiBrl * 100);

    // IDv e fator médios ponderados pelo GAG no modo "both"
    if (row.status !== 'HOMOLOGADO_CARENCIA') {
      if (validScope === 'ils') {
        if (row.ils.idv != null) { idvSum += row.ils.idv; idvCount += 1; }
        if (row.ils.fatorAji != null) { fatorSum += row.ils.fatorAji; fatorCount += 1; }
      } else if (validScope === 'jup') {
        if (row.jup.idv != null) { idvSum += row.jup.idv; idvCount += 1; }
        if (row.jup.fatorAji != null) { fatorSum += row.jup.fatorAji; fatorCount += 1; }
      } else {
        const wIls = row.ils.gagBrl || 0;
        const wJup = row.jup.gagBrl || 0;
        const wTot = wIls + wJup;
        if (wTot > 0 && row.ils.idv != null && row.jup.idv != null) {
          idvSum += (row.ils.idv * wIls + row.jup.idv * wJup) / wTot;
          idvCount += 1;
        }
        if (wTot > 0 && row.ils.fatorAji != null && row.jup.fatorAji != null) {
          fatorSum += (row.ils.fatorAji * wIls + row.jup.fatorAji * wJup) / wTot;
          fatorCount += 1;
        }
      }
    }

    seriesCumulative.push({
      cicloLabel: row.cicloLabel,
      ajiAcumuladoBrl: runningAji,
      baseAcumuladoBrl: runningBase
    });
  }

  const totalAjiBrl = totalAjiCentavos / 100;
  const totalBaseBrl = totalBaseCentavos / 100;
  const deltaVsBaseBrl = roundBrl(totalAjiBrl - totalBaseBrl);
  const deltaVsBasePct = Math.abs(totalBaseBrl) > 0.01 ? (deltaVsBaseBrl / Math.abs(totalBaseBrl)) : null;

  const firstRow = rows[0] || null;
  const lastRow = rows[rows.length - 1] || null;
  const startGagBrl = firstRow
    ? (validScope === 'ils' ? firstRow.ils.gagBrl : (validScope === 'jup' ? firstRow.jup.gagBrl : firstRow.gagTotalBrl))
    : null;
  const endGagBrl = lastRow
    ? (validScope === 'ils' ? lastRow.ils.gagBrl : (validScope === 'jup' ? lastRow.jup.gagBrl : lastRow.gagTotalBrl))
    : null;

  const avgIpcaGeometric = ipcaCount > 0 ? Math.pow(ipcaProduct, 1 / ipcaCount) - 1 : historicalIpcaRate;
  const periodCumulativeIpcaFactor = ipcaCount > 0 ? ipcaProduct : 1;

  return {
    scope: validScope,
    cyclesCount: rows.length,
    activeCycles,
    totalAjiBrl,
    totalBaseBrl,
    totalIlsBrl: totalIlsCentavos / 100,
    totalJupBrl: totalJupCentavos / 100,
    totalGagBrl: totalGagCentavos / 100,
    deltaVsBaseBrl,
    deltaVsBasePct,
    avgAnnualAjiBrl: activeCycles > 0 ? roundBrl(totalAjiBrl / activeCycles) : null,
    bestCycle,
    worstCycle,
    avgIdv: idvCount > 0 ? idvSum / idvCount : null,
    avgFatorAji: fatorCount > 0 ? fatorSum / fatorCount : null,
    startGagBrl,
    endGagBrl,
    startCycleLabel: firstRow?.cicloLabel || null,
    endCycleLabel: lastRow?.cicloLabel || null,
    avgIpcaGeometric,
    historicalIpcaRate,
    periodCumulativeIpcaFactor,
    editedIpcaCount,
    editedIdCount,
    editedTotalCount: editedIpcaCount + editedIdCount,
    seriesCumulative
  };
}

/** Normaliza partes de nome de arquivo PNG (sem acentos, seguro em Windows/Linux/macOS). */
export function sanitizeFilenamePart(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\//g, '-')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** Gera nome padronizado e descritivo para exportação PNG de gráficos e tabelas da Projeção de AjI. */
export function buildAjiPngFilename({
  prefix = 'Projecao_AjI',
  scope = 'both',
  metricLabel = '',
  startCycle = '',
  endCycle = '',
  hasEdits = false
} = {}) {
  const parts = [
    sanitizeFilenamePart(prefix),
    sanitizeFilenamePart(PLANT_SCOPE_LABELS[scope] || scope),
    sanitizeFilenamePart(metricLabel),
    startCycle && endCycle ? `${sanitizeFilenamePart(startCycle)}_a_${sanitizeFilenamePart(endCycle)}` : '',
    hasEdits ? 'Simulacao_Editada' : ''
  ].filter(Boolean);
  return `${parts.join('_')}.png`;
}
