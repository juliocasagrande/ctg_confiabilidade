import {
  buildOfficialBaselineScenario,
  buildScenarioSavePayload,
  evaluateScenarioProjection,
  sliceScenarioMetrics
} from './fid-scenario-model.mjs';
import { PRESETS, plantAssumptions } from './fid-stochastic-input.mjs?v=20261217-aji';

const ACCOUNT_ID = '1806'; // Júlio Lima Casagrande (SSO).
const EXPORT_CACHE_KEY = 'fid-scenario-export:v1';
const MAX_CACHED_SCENARIOS = 12;
const exportDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset'
});

export const canExportFidScenario = (user) => String(user?.id) === ACCOUNT_ID;
export const fidScenarioName = (name) => name?.trim() || 'Caso_Base';
const normalizarNome = (label) => label.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase()
  .replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');

const select = (source, keys) => Object.fromEntries(keys.map((key) => [key, source?.[key]]));
const byMonth = (rows) => new Map(rows.map((row) => [row.mes, row]));

function orderedKeys(_key, value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]));
  }
  return value;
}

function scenarioSource(data, scenario) {
  if (!scenario) return null;
  const { config, eventos } = buildScenarioSavePayload(scenario, data);
  const eventInputs = eventos.map(({ _uid, descricao, ...inputs }) => JSON.stringify(inputs, orderedKeys)).sort();
  const signature = JSON.stringify([data.mes_base, scenario.horizonte_meses, config, eventInputs], orderedKeys);
  return { key: JSON.stringify([scenario.cod_ceg, scenario.id || null]), signature };
}

export function readScenarioExportResults(data, scenario) {
  try {
    const source = scenarioSource(data, scenario);
    if (!source) return {};
    const entries = JSON.parse(sessionStorage.getItem(EXPORT_CACHE_KEY) || '[]');
    return entries.find(({ key, signature }) => key === source.key && signature === source.signature)?.results ?? {};
  } catch {
    return {};
  }
}

export function storeScenarioExportResult(data, scenario, kind, result) {
  try {
    const source = scenarioSource(data, scenario);
    if (!source) return;
    const entries = JSON.parse(sessionStorage.getItem(EXPORT_CACHE_KEY) || '[]');
    const existing = entries.find(({ key, signature }) => key === source.key && signature === source.signature);
    const next = { ...source, results: { ...existing?.results, [kind]: result } };
    const recent = entries.filter((entry) => entry !== existing).slice(0, MAX_CACHED_SCENARIOS - 1);
    sessionStorage.setItem(EXPORT_CACHE_KEY, JSON.stringify([next, ...recent]));
  } catch {
    // A exportação determinística segue disponível quando o navegador restringe o armazenamento da aba.
  }
}

export function summarizeStochasticExport(suite, config, strategy) {
  const { projecao, drivers_variancia, financeiro } = suite.analyses[suite.activeIndex];
  const final = projecao.at(-1);
  let worstMedian = null;
  let minCvar = Infinity;
  let maxRisk = -Infinity;
  let monthsBelow = 0;
  for (const row of projecao) {
    if (Number.isFinite(row.p50) && (!worstMedian || row.p50 < worstMedian.p50)) worstMedian = row;
    if (Number.isFinite(row.cvar95)) minCvar = Math.min(minCvar, row.cvar95);
    if (Number.isFinite(row.prob_violacao)) maxRisk = Math.max(maxRisk, row.prob_violacao);
    if (Number.isFinite(row.p50) && Number.isFinite(row.idr) && row.p50 < row.idr) monthsBelow++;
  }
  const ajiFields = ['ciclo_inicio', 'ciclo_fim', 'corte_idv', 'status', 'flag_projetado', 'ato_versao', 'gag_brl_ano', 'ipca_tabela_ref', 'fator_medio_pct', 'fator_cvar5_pct', 'receita_media_brl', 'receita_media_mi', 'receita_cvar5_mi', 'prob_bonus_pct'];
  const ajiMap = financeiro?.aji || {};
  const cycle = Object.keys(ajiMap).sort().at(-1);
  const finMeta = financeiro?.meta || {};
  const eligibleAji = Boolean(finMeta.elegivel_aji);
  return {
    schema_version: '4.0.0',
    calc_version: finMeta.calc_version || '4.0.0-aji',
    data_revision: finMeta.data_revision || config.data_revision || 'REF_IPCA',
    fator_precisao: finMeta.fator_precisao ?? config.fator_precisao ?? 4,
    status_dados: finMeta.status_dados || 'SQL_SSOT',
    config,
    strategy: { ...strategy, name: suite.analyses[suite.activeIndex].nome },
    data: {
      n_sim: suite.trajetorias,
      kpis_finais: {
        mes: final.mes, idv_p50: final.p50, idv_cvar95: final.cvar95,
        prob_violacao_idr: final.prob_violacao,
        gap_vs_deterministico_pp: Number.isFinite(final.det) ? (final.p50 - final.det) * 100 : null
      },
      pior_janela_horizonte: {
        mes_min_p50: worstMedian?.mes, min_p50: worstMedian?.p50, min_cvar95: minCvar,
        max_prob_violacao_idr: maxRisk, meses_p50_abaixo_idr: monthsBelow
      },
      historico_anual_forcadas: suite.historico_anual_forcadas.map((row) => select(row, ['ano', 'hdf', 'hedf'])),
      drivers_variancia: drivers_variancia.map((row) => select(row, ['fator', 'spearman', 'peso_pct'])),
      posteriores_bayes: suite.posteriores_bayes.map((row) => select(row, ['familia', 'evidencia', 'media', 'ic90', 'unidade'])),
      series_mensais: projecao.map((row) => select(row, ['mes', 'det', 'p05', 'p25', 'p50', 'p75', 'p90', 'cvar95', 'prob_violacao'])),
      financeiro: eligibleAji ? {
        meta: finMeta,
        aji_por_ciclo: Object.entries(ajiMap).sort(([a], [b]) => a.localeCompare(b))
          .map(([ciclo, row]) => ({ ciclo, ...select(row, ajiFields) })),
        contrafactuais_aji: cycle ? suite.analyses.slice(0, PRESETS.length).map(({ nome, financeiro: { aji } }) => ({
          estrategia: nome,
          ciclo: cycle,
          flag_projetado: Boolean(aji?.[cycle]?.flag_projetado),
          media_mi: aji?.[cycle]?.receita_media_mi ?? null,
          cvar5_mi: aji?.[cycle]?.receita_cvar5_mi ?? null
        })) : []
      } : null
    }
  };
}

export function summarizeMilpExport(result, cutMonth, applied = false) {
  if (!result.catalog) return null;
  return {
    status: result.status,
    aplicado: applied,
    mes_corte_aji: cutMonth,
    teto_hdp_h: result.ceiling,
    pico_hdp_original_h: result.peakOriginal,
    pico_hdp_otimizado_h: result.peakOptimized,
    total_realocacoes: result.changes.length,
    cortes_aji: result.cuts.map(({ mes, idr, idvOriginal, idvOptimized, ajiOriginal, ajiOptimized }) => ({
      mes, idr, idv_original: idvOriginal, idv_otimizado: idvOptimized, aji_original: ajiOriginal, aji_otimizado: ajiOptimized
    }))
  };
}

export function projectionHourTotals(plan) {
  return plan.reduce((totals, row) => {
    totals.hdp_total_h += (row.HDP || 0) + (row.HEDP || 0);
    totals.hdf_total_h += (row.HDF || 0) + (row.HEDF || 0);
    totals.expurgo_total_h += (row.HRD || 0) + (row.HDCE || 0);
    return totals;
  }, { hdp_total_h: 0, hdf_total_h: 0, expurgo_total_h: 0 });
}

function buildComparisonEntry(evaluation, id, name, startMonth, endMonth) {
  const { scenario, usina, byMonthHours, margem } = evaluation;
  const { rows, lastRes, minFidRes, riskMonths, totals } = sliceScenarioMetrics(evaluation, startMonth, endMonth);
  return {
    id,
    cenario_id: scenario.isOfficialBaseline ? null : scenario.id,
    nome: name,
    usina: usina.usina,
    cod_ceg: usina.cod_ceg,
    plant_id: usina.plantId,
    plano_oficial: scenario.isOfficialBaseline,
    incluir_plano: scenario.incluirPlano,
    aplicar_expurgos: scenario.aplicarExpurgos,
    quantidade_eventos: scenario.isOfficialBaseline ? null : scenario.eventos.length,
    idr_inicial: evaluation.idRef,
    series_mensais: rows.map((row) => {
      const hours = byMonthHours.get(row.mes);
      return {
        mes: row.mes,
        id: row.id_verificado,
        idr: row.id_referencia,
        ...select(row, ['fid_bruto', 'fid_mra', 'teifa', 'teip']),
        hdp: hours?.HDP,
        hedp: hours?.HEDP,
        hdf: hours?.HDF,
        hedf: hours?.HEDF,
        hrd: hours?.HRD,
        hdce: hours?.HDCE
      };
    }),
    kpis: {
      id_final: lastRes?.id_verificado,
      fid_bruto_final: lastRes?.fid_bruto,
      fid_mra_final: lastRes?.fid_mra,
      pior_fid_bruto: minFidRes?.fid_bruto,
      pior_fid_mes: minFidRes?.mes,
      meses_fid_menor_1: riskMonths,
      teifa_final: lastRes?.teifa,
      teip_final: lastRes?.teip,
      headroom_hdp_h: margem?.margem_horas_hdp_ug_media,
      headroom_dias_ug: margem?.margem_dias_hdp_ug_media,
      hdp_total_h: totals.HDP + totals.HEDP,
      hdf_total_h: totals.HDF + totals.HEDF,
      expurgo_total_h: totals.HRD + totals.HDCE
    }
  };
}

function buildScenarioComparison(data, scenario, name) {
  // O Plano Oficial depende dos dados de planejamento operacional.
  if (!scenario || data.sql_conectado === false) return null;

  const { cod_ceg, horizonte_meses, idRefPct, periodosReferencia, aplicarExpurgos } = scenario;
  const official = buildOfficialBaselineScenario(data, cod_ceg, horizonte_meses, {
    idRefPct, periodosReferencia, aplicarExpurgos
  });
  const selectedEvaluation = evaluateScenarioProjection(data, scenario);
  const officialEvaluation = evaluateScenarioProjection(data, official);
  const { resultados } = selectedEvaluation;
  const startMonth = resultados[0].mes;
  const endMonth = resultados.at(-1).mes;
  const baselineId = `official:${cod_ceg}`;
  const selectedId = scenario.id == null ? 'sc:local' : `sc:${scenario.id}`;

  return {
    janela: {
      mes_inicio: startMonth,
      mes_fim: endMonth,
      total_meses: resultados.length,
      mes_base_ons: data.mes_base
    },
    base_delta_id: baselineId,
    cenarios: [
      buildComparisonEntry(officialEvaluation, baselineId, official.nome, startMonth, endMonth),
      buildComparisonEntry(selectedEvaluation, selectedId, name, startMonth, endMonth)
    ]
  };
}

export function buildFidScenarioExport({ data, scenario, name, projection, flow, results, now = new Date() }) {
  const { usina, idRef, simProj, planProj, lastRes, minFidRes, riskMonths, margem } = projection;
  const { estocastico, milp } = results ?? readScenarioExportResults(data, scenario);
  const config = estocastico?.config ?? plantAssumptions(usina, data.configs);
  const strategy = estocastico?.strategy ?? PRESETS[0];
  const parts = Object.fromEntries(exportDate.formatToParts(now).map(({ type, value }) => [type, value]));
  const { year, month, day, hour, minute, second, timeZoneName } = parts;
  const offset = timeZoneName.slice(3) || '+00:00';
  const plantKey = normalizarNome(usina.usina.replace(/^UHE\s+/i, '')) || normalizarNome(usina.cod_ceg);
  const scenarioName = fidScenarioName(name);
  const { conciliacao_resumo: conc } = data;
  const units = (data.ugs ?? []).filter(({ cod_ceg }) => cod_ceg === usina.cod_ceg);
  const avgPower = units.length ? units.reduce((sum, unit) => sum + Number(unit.potencia_mw), 0) / units.length : null;
  const planMonths = byMonth(planProj.resultados);
  const flowMonths = byMonth(flow);
  const payload = {
    schema_version: '1.0',
    exported_at: `${year}-${month}-${day}T${hour}:${minute}:${second}${offset}`,
    metadados: {
      usina: usina.usina,
      usina_key: plantKey,
      nome_cenario: scenarioName,
      base_ons_ultimo_mes: data.mes_base,
      conciliacao_ons: conc ? `${conc.ok}/${conc.total} OK` : null,
      horizonte_inicio: simProj.resultados[0]?.mes,
      horizonte_fim: lastRes.mes,
      total_meses: simProj.resultados.length,
      ug_media_mw: margem?.pot_media_mw ?? avgPower,
      premissas: {
        ...select(config, ['teif_ref', 'ip_ref', 'mod_ugs', 'gsu_mode', 'aplica_aji']),
        idr: idRef,
        gsu_reserva: Boolean(config.gsu_reserva),
        mes_corte_aji: config.aplica_aji
          ? (estocastico ? config.mes_corte_aji : (milp?.mes_corte_aji ?? config.mes_corte_aji))
          : null,
        contrafactuais_ativos: {
          preset: strategy.name, hedf_reduction: strategy.hedfReduction,
          hdp_slip_scale: strategy.hdpSlip, sev_old_reduction: strategy.severeReduction
        }
      }
    },
    deterministico: {
      kpis: {
        id_final: lastRes.id_verificado, fid_bruto_final: lastRes.fid_bruto, fid_mra_final: lastRes.fid_mra,
        pior_fid_bruto: minFidRes?.fid_bruto, pior_fid_mes: minFidRes?.mes,
        teifa_final: lastRes.teifa, teip_final: lastRes.teip, meses_fid_menor_1: riskMonths,
        ...projectionHourTotals(simProj.plano),
        headroom_hdp_h: margem?.margem_horas_hdp_ug_media, headroom_hdf_h: margem?.margem_horas_hdf_ug_media,
        headroom_dias_ug: margem?.margem_dias_hdp_ug_media,
        margem_id_pp: margem ? (margem.id_atual - margem.id_ref) * 100 : null
      },
      series_mensais: simProj.resultados.map((row) => {
        const plan = planMonths.get(row.mes);
        const entry = flowMonths.get(row.mes);
        return {
          mes: row.mes, id: row.id_verificado, fid_bruto: row.fid_bruto, fid_bruto_plano: plan?.fid_bruto,
          fid_mra: row.fid_mra, teip: row.teip, teip_plano: plan?.teip, teifa: row.teifa,
          entrando_h_ug: entry?.entrandoNeg, saindo_h_ug: entry?.saindoTotal, saldo_fid1_h_ug: entry?.saldoAcumulado
        };
      })
    },
    estocastico: estocastico?.data ?? null,
    milp: milp ?? null
  };
  const label = normalizarNome(scenarioName) || 'CASO_BASE';
  // Mantém o arredondamento da versão 1.0 nos campos legados.
  const legacyPayload = JSON.parse(JSON.stringify(payload, (_key, value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? Number(value.toFixed(5)) : null;
    return value ?? null;
  }));
  const comparador = buildScenarioComparison(data, scenario, scenarioName);
  return {
    filename: `${plantKey}_${label}_${year}${month}${day}_${hour}${minute}.json`,
    json: JSON.stringify({ ...legacyPayload, comparador }, (_key, value) => value ?? null, 2)
  };
}

export function downloadFidScenarioJson({ filename, json }) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
