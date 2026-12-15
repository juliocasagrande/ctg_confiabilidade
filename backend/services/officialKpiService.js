'use strict';

/**
 * Fonte única de verdade para ID (60m), FID, TEIFa e TEIP das páginas de Visão Geral,
 * reutilizando exatamente o mesmo motor oficial do Simulador FID e do Desempenho - Forecast
 * (getFidSimulatorData + computeHistoricalWindowMetrics + projetarPlanoOficial).
 */

const { getFidSimulatorData } = require('../repositories/fidSimulatorRepository');
const { executiveCache } = require('./readCache');

function formatYm(year, month) {
  return `${Number(year)}-${String(Number(month)).padStart(2, '0')}`;
}

function listMonthRange(startMonth, endMonth) {
  const [y0, m0] = String(startMonth).split('-').map(Number);
  const [y1, m1] = String(endMonth).split('-').map(Number);
  if (!Number.isInteger(y0) || !Number.isInteger(m0) || !Number.isInteger(y1) || !Number.isInteger(m1)) {
    return [];
  }
  const startSeq = y0 * 12 + (m0 - 1);
  const endSeq = y1 * 12 + (m1 - 1);
  if (endSeq < startSeq) return [];
  const list = [];
  for (let seq = startSeq; seq <= endSeq; seq += 1) {
    const year = Math.floor(seq / 12);
    const month = (seq % 12) + 1;
    list.push(formatYm(year, month));
  }
  return list;
}

function defaultWindowBounds(referenceYear = new Date().getFullYear()) {
  const year = Number(referenceYear) || new Date().getFullYear();
  return {
    startMonth: formatYm(year - 1, 1),
    endMonth: formatYm(year, 12)
  };
}

/**
 * Calcula e armazena em cache os indicadores oficiais (janela móvel de 60 meses)
 * por usina e competência YYYY-MM. Retorna null caso o dataset ONS/planejamento
 * esteja indisponível, permitindo fallback seguro para as views SQL.
 */
async function getOfficialMonthlyKpis({ startMonth = null, endMonth = null, referenceYear = null } = {}) {
  const defaults = defaultWindowBounds(referenceYear || new Date().getFullYear());
  const start = startMonth || defaults.startMonth;
  const end = endMonth || defaults.endMonth;
  const cacheKey = `official-kpi:${start}:${end}`;

  const compute = async () => {
    let data;
    try {
      data = await getFidSimulatorData({ allowedPlantIds: null, includeSager: false });
    } catch {
      return null;
    }
    if (!data || !data.sql_conectado || !data.mes_base || !Array.isArray(data.usinas)) {
      return null;
    }

    const { idReferenciaPadraoPct, projetarPlanoOficial } = await import('../../public/js/fid-engine.mjs');
    const {
      computeHistoricalWindowMetrics,
      evaluateAvailabilityTargetsForPlants,
      consolidateAvailabilityTargets
    } = await import('../../public/js/fid-plan-model.mjs');

    const months = listMonthRange(start, end);
    if (!months.length) return null;

    const [baseYear, baseMonth] = String(data.mes_base).split('-').map(Number);
    const [endYear, endMonthNum] = String(end).split('-').map(Number);
    const horizon = (endYear - baseYear) * 12 + (endMonthNum - baseMonth);
    const historicalMonths = months.filter((ym) => ym <= data.mes_base);
    const byPlantMonth = new Map();

    for (const plant of data.usinas) {
      const plantId = Number(plant.plantId);
      if (!Number.isInteger(plantId) || plantId <= 0) continue;
      const idRef = idReferenciaPadraoPct(plant.id_referencia) / 100;
      if (!(idRef > 0 && idRef <= 1)) continue;

      const monthMap = new Map();
      for (const ym of historicalMonths) {
        const result = computeHistoricalWindowMetrics(data, plant.cod_ceg, ym, idRef);
        if (result && result.id_verificado !== null) {
          monthMap.set(ym, {
            id_verificado: result.id_verificado,
            fid_bruto: result.fid_bruto,
            teifa: result.teifa,
            teip: result.teip,
            id_referencia: result.id_referencia
          });
        }
      }

      if (horizon > 0 && horizon <= 264) {
        try {
          const { resultados } = projetarPlanoOficial(data, plant.cod_ceg, horizon, { idRef });
          for (const result of resultados) {
            if (!result || result.mes < start || result.mes > end || result.id_verificado === null) continue;
            monthMap.set(result.mes, {
              id_verificado: result.id_verificado,
              fid_bruto: result.fid_bruto,
              teifa: result.teifa,
              teip: result.teip,
              id_referencia: result.id_referencia
            });
          }
        } catch {
          // Mantém métricas históricas já calculadas se alguma usina tiver cadastro incompleto
        }
      }

      if (monthMap.size) {
        byPlantMonth.set(plantId, monthMap);
      }
    }

    if (!byPlantMonth.size) return null;
    let availabilityTargets;
    return {
      mesBase: data.mes_base,
      startMonth: start,
      endMonth: end,
      byPlantMonth,
      getAvailabilityTargets() {
        availabilityTargets ??= evaluateAvailabilityTargetsForPlants(data, data.usinas, {
          year: endYear,
          chartStartYear: Number(start.slice(0, 4))
        });
        return availabilityTargets;
      },
      consolidateAvailabilityTargets
    };
  };

  if (executiveCache && typeof executiveCache.get === 'function') {
    return executiveCache.get(cacheKey, compute);
  }
  return compute();
}

function getOfficialPlantMetric(official, plantId, ym) {
  if (!official || !official.byPlantMonth) return null;
  const map = official.byPlantMonth.get(Number(plantId));
  return map ? (map.get(ym) || null) : null;
}

/** Lê as metas de dezembro para uma usina ou para o conjunto selecionado. */
function getOfficialAvailabilityGoals(official, plantIds, year) {
  if (!official) return null;
  const selected = new Set(plantIds.map(Number));
  const entries = official.getAvailabilityTargets().filter((entry) => selected.has(Number(entry.plantId)));
  if (!entries.length) return null;
  const summary = entries.length > 1 ? official.consolidateAvailabilityTargets(entries) : entries[0];
  const index = summary.decembers.indexOf(formatYm(year, 12));
  if (index < 0) return null;
  return summary.targets.map((target) => ({ level: target.level, id: target.annual[index], fid: target.fidAnnual[index] }));
}

/**
 * Calcula a média ponderada por potência (POTENCIA_ONS) de um campo oficial
 * ('id_verificado', 'fid_bruto', 'teifa', 'teip') para um conjunto de usinas em uma competência.
 */
function computeOfficialWeightedMetric(official, plants, ym, field) {
  if (!official || !Array.isArray(plants) || !plants.length) return null;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const plant of plants) {
    const weight = Number(plant.weight ?? plant.power ?? 0);
    if (!(weight > 0)) continue;
    const metric = getOfficialPlantMetric(official, plant.id ?? plant.UHE_ID ?? plant.plantId, ym);
    const value = metric?.[field];
    if (value === null || value === undefined || !Number.isFinite(Number(value))) continue;
    weightedSum += Number(value) * weight;
    totalWeight += weight;
  }
  return totalWeight > 0 ? weightedSum / totalWeight : null;
}

module.exports = {
  formatYm,
  getOfficialMonthlyKpis,
  getOfficialPlantMetric,
  getOfficialAvailabilityGoals,
  computeOfficialWeightedMetric
};
