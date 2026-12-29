/**
 * Funções puras de overlay SAGER sobre os datasets oficiais da página Indicadores.
 *
 * Garantias:
 * - Nunca muta officialChartData nem officialForecastData (retorna novas referências).
 * - Reutiliza integralmente fid-engine.mjs (projetarPlanoOficial, moverMes, idReferenciaPadraoPct)
 *   para manter paridade exata entre tabelas ID/FID/HDP/HDF, linhas UG, consolidado CTG e gráficos.
 * - Preserva meses anteriores à competência importada e metas oficiais homologadas.
 */

import {
  idReferenciaPadraoPct,
  moverMes,
  projetarPlanoOficial
} from './fid-engine.mjs?v=20261215-1';

const MONTHS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

export function buildSnapshotRevision(snapshot) {
  if (!snapshot) return 'official';
  return `sager:${snapshot.month}:${snapshot.cutoff}:${snapshot.source?.sha256?.slice(0, 12) || ''}:${snapshot.coverage?.unitCount || 0}`;
}

/**
 * Determina se uma competência YYYY-MM é afetada pela janela móvel de 60 meses
 * a partir do mês simulado (m até m+59).
 */
export function isMonthAffectedBySnapshot(competence, snapshotMonth) {
  if (!competence || !snapshotMonth) return false;
  if (competence < snapshotMonth) return false;
  const limit = moverMes(snapshotMonth, 59);
  return competence <= limit;
}

/**
 * Produz um novo chartData derivado substituindo exclusivamente a competência do snapshot
 * nas UHEs cobertas dentro de manutencoes_mensal (sem mutar officialChartData).
 */
export function buildEffectiveChartData(officialChartData, snapshot) {
  if (!officialChartData || !snapshot || !Array.isArray(snapshot.unitHours) || !snapshot.unitHours.length) {
    return officialChartData;
  }

  const targetMonth = String(snapshot.month || '').slice(0, 7);
  const baseMonth = String(officialChartData.mes_base || '').slice(0, 7);
  if (!targetMonth || (baseMonth && targetMonth <= baseMonth)) {
    return officialChartData;
  }

  const coveredCegs = new Set(snapshot.mensal.map((m) => m.cod_ceg));
  const existingManut = Array.isArray(officialChartData.manutencoes_mensal)
    ? officialChartData.manutencoes_mensal
    : [];

  // Remove quaisquer entradas planejadas na competência simulada para as UHEs cobertas (evita dupla contagem)
  const filteredManut = existingManut.filter((item) => {
    if (!item || !coveredCegs.has(item.cod_ceg)) return true;
    return String(item.mes || '').slice(0, 7) !== targetMonth;
  });

  // Injeta os insumos normalizados SAGER (realizado + projetado) por UG
  const injectedEntries = snapshot.unitHours.map((u) => ({
    cod_ceg: u.cod_ceg,
    mes: targetMonth,
    ug: Number(u.ug),
    hdp_programado: Number(u.total?.HDP) || 0,
    hdf_forcado: Number(u.total?.HDF) || 0,
    hedp_programado: Number(u.total?.HEDP) || 0,
    hedf_forcado: Number(u.total?.HEDF) || 0,
    hrd_expurgado: Number(u.total?.HRD) || 0,
    hdce_expurgado: Number(u.total?.HDCE) || 0,
    tem_mod: false,
    tem_mpp: false,
    tipos_manut: 'SAGER_PREVIEW',
    sager_preview: true
  }));

  return {
    ...officialChartData,
    manutencoes_mensal: [...filteredManut, ...injectedEntries],
    _sagerOverlay: {
      revision: buildSnapshotRevision(snapshot),
      month: targetMonth,
      cutoff: snapshot.cutoff,
      modelVersion: snapshot.modelVersion,
      coveredCegs: [...coveredCegs],
      partial: Boolean(snapshot.coverage?.partial)
    }
  };
}

/**
 * Produz um novo objeto forecast (ID, FID, CTG) coerente com effectiveChartData,
 * recalculando apenas os meses afetados (snapshotMonth até snapshotMonth+59) das UHEs cobertas
 * e o consolidado CTG ponderado pela potência instalada oficial das UHEs.
 */
export function buildEffectiveForecastData(officialForecastData, effectiveChartData, snapshot) {
  if (!officialForecastData || !effectiveChartData || !snapshot || !Array.isArray(snapshot.mensal) || !snapshot.mensal.length) {
    return officialForecastData;
  }

  const targetYear = Number(officialForecastData.year);
  const snapshotMonth = String(snapshot.month || '').slice(0, 7);
  const baseMonth = String(effectiveChartData.mes_base || '').slice(0, 7);
  if (!Number.isFinite(targetYear) || !snapshotMonth || !baseMonth || snapshotMonth <= baseMonth) {
    return officialForecastData;
  }

  const [baseYear, baseM] = baseMonth.split('-').map(Number);
  const horizon = (targetYear - baseYear) * 12 + 12 - baseM;
  if (horizon <= 0 || horizon > 264) {
    return officialForecastData;
  }

  const affectedMonthIndices = [];
  for (let mIdx = 0; mIdx < 12; mIdx += 1) {
    const ym = `${targetYear}-${String(mIdx + 1).padStart(2, '0')}`;
    if (isMonthAffectedBySnapshot(ym, snapshotMonth)) {
      affectedMonthIndices.push({ mIdx, ym, col: MONTHS[mIdx] });
    }
  }
  if (!affectedMonthIndices.length) {
    return officialForecastData;
  }

  const coveredCegs = new Set(snapshot.mensal.map((m) => m.cod_ceg));
  const usinas = Array.isArray(effectiveChartData.usinas) ? effectiveChartData.usinas : [];
  const usinaByPlantId = new Map(usinas.map((u) => [Number(u.plantId), u]));
  const usinaBySigla = new Map(usinas.map((u) => [String(u.sigla || '').trim().toUpperCase(), u]));

  // Calcula potência total por usina a partir das UGs na base (ponderação oficial CTG)
  const powerByPlantId = new Map();
  for (const h of (effectiveChartData.horas || [])) {
    if (!h || String(h.data || '').slice(0, 7) !== baseMonth) continue;
    const usina = usinas.find((u) => u.cod_ceg === h.cod_ceg);
    if (!usina) continue;
    const pid = Number(usina.plantId);
    powerByPlantId.set(pid, (powerByPlantId.get(pid) || 0) + (Number(h.potencia_ug_mw) || 0));
  }
  for (const u of usinas) {
    const pid = Number(u.plantId);
    if (!powerByPlantId.get(pid)) {
      const pUgs = (effectiveChartData.ugs || [])
        .filter((g) => g.cod_ceg === u.cod_ceg)
        .reduce((acc, g) => acc + (Number(g.potencia_mw) || 0), 0);
      if (pUgs > 0) powerByPlantId.set(pid, pUgs);
    }
  }

  // Projeta somente as usinas cobertas pelo snapshot usando o motor oficial fid-engine.mjs
  const projectedByCeg = new Map();
  for (const usina of usinas) {
    if (!coveredCegs.has(usina.cod_ceg)) continue;
    const idRef = idReferenciaPadraoPct(usina.id_referencia) / 100;
    if (!(idRef > 0 && idRef <= 1)) continue;
    try {
      const { resultados } = projetarPlanoOficial(effectiveChartData, usina.cod_ceg, horizon, { idRef });
      const byMonth = new Map(resultados.map((r) => [r.mes, r]));
      projectedByCeg.set(usina.cod_ceg, byMonth);
    } catch {
      // Preserva valor oficial caso a usina não possua histórico suficiente
    }
  }

  const updateRows = (rows, field) => (rows || []).map((row) => {
    const usina = usinaByPlantId.get(Number(row.UHE_ID))
      || usinaBySigla.get(String(row.UHE_SIGLA || '').trim().toUpperCase());
    if (!usina || !projectedByCeg.has(usina.cod_ceg)) {
      return { ...row };
    }
    const nextRow = { ...row };
    const byMonth = projectedByCeg.get(usina.cod_ceg);
    for (const { ym, col } of affectedMonthIndices) {
      const res = byMonth.get(ym);
      if (res && res[field] !== null && res[field] !== undefined) {
        nextRow[col] = res[field];
      }
    }
    return nextRow;
  });

  const nextIdRows = updateRows(officialForecastData.id, 'id_verificado');
  const nextFidRows = updateRows(officialForecastData.fid, 'fid_bruto');

  // Recalcula consolidado CTG pela mesma média ponderada por potência instalada do forecastRepository
  const nextCtgRows = (officialForecastData.ctg || []).map((ctgRow) => {
    const nextCtg = { ...ctgRow };
    const kpi = String(ctgRow.KPI || '').toUpperCase();
    const sourceRows = kpi === 'FID' ? nextFidRows : nextIdRows;

    for (const { col } of affectedMonthIndices) {
      let weightedSum = 0;
      let totalPower = 0;
      let complete = true;
      for (const row of sourceRows) {
        const power = powerByPlantId.get(Number(row.UHE_ID)) || 0;
        if (!(power > 0)) continue;
        const val = row[col];
        if (val === null || val === undefined || !Number.isFinite(Number(val))) {
          complete = false;
          break;
        }
        weightedSum += Number(val) * power;
        totalPower += power;
      }
      if (complete && totalPower > 0) {
        nextCtg[col] = weightedSum / totalPower;
      }
    }
    return nextCtg;
  });

  return {
    ...officialForecastData,
    id: nextIdRows,
    fid: nextFidRows,
    ctg: nextCtgRows,
    _sagerOverlay: {
      revision: buildSnapshotRevision(snapshot),
      month: snapshotMonth,
      cutoff: snapshot.cutoff,
      modelVersion: snapshot.modelVersion,
      coveredPlantIds: [...new Set(snapshot.mensal.map((m) => Number(m.plantId)).filter(Number.isFinite))],
      coveredCegs: [...coveredCegs],
      affectedMonths: affectedMonthIndices.map((m) => m.col),
      partial: Boolean(snapshot.coverage?.partial)
    }
  };
}

/**
 * Monta o contexto efetivo completo (tabela + gráficos) sem mutar as fontes oficiais.
 */
export function buildEffectiveForecastContext({
  officialForecastData,
  officialChartData,
  snapshot
}) {
  if (!snapshot) {
    return {
      revision: 'official',
      active: false,
      effectiveChartData: officialChartData,
      effectiveForecastData: officialForecastData
    };
  }
  const effectiveChartData = buildEffectiveChartData(officialChartData, snapshot);
  const effectiveForecastData = buildEffectiveForecastData(officialForecastData, effectiveChartData, snapshot);
  return {
    revision: buildSnapshotRevision(snapshot),
    active: Boolean(effectiveChartData?._sagerOverlay),
    effectiveChartData,
    effectiveForecastData
  };
}
