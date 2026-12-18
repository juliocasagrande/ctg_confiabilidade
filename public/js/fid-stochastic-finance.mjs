import { tailMean } from './fid-stochastic-stats.mjs';
import {
  AJI_CONCESSION_END_YEAR,
  CALC_VERSION,
  STATUS_CODE,
  calculateAjiCycle,
  calculateIdRefAji,
  computeHistoricalIpcaRate,
  ensureAjiCyclesToConcessionEnd,
  findAjiCycleForCutoff,
  isAjiEligible,
  roundBrl,
  tariffCycleFromCutoff
} from './fid-financial-engine.mjs';

const average = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

function histogram(values, min, max, count) {
  const valid = values.filter((v) => Number.isFinite(v));
  const lo = Number.isFinite(min) ? min : 0;
  const hi = Number.isFinite(max) && max > lo ? max : lo + 1;
  const width = (hi - lo) / count;
  const bins = new Float64Array(count);
  for (const value of valid) {
    const index = Math.max(0, Math.min(count - 1, Math.floor((value - lo) / width)));
    bins[index]++;
  }
  return {
    centers: Array.from({ length: count }, (_, i) => lo + (i + 0.5) * width),
    probabilities: Array.from(bins, (value) => (valid.length ? value * 100 / valid.length : 0))
  };
}

function resolveStatusDados(config) {
  return config.fonte_financeira || 'REF_IPCA';
}

/**
 * Avaliação financeira estocástica — exclusiva para AjI (Ilha Solteira e Jupiá),
 * com projeção de GAG pelo IPCA histórico até o final da concessão (2047).
 * Para demais usinas, retorna `aji: {}` e `meta.elegivel_aji: false`.
 */
export function financeResults(scenarios, months, config, _idr, seed) {
  const n = scenarios[0]?.idv?.[0]?.length || 0;
  const eligibleAji = isAjiEligible(config);
  const fatorPrecisao = config.fator_precisao ?? 4;
  const endCycleYear = config.fim_concessao_ano || AJI_CONCESSION_END_YEAR;
  const ajiCycles = eligibleAji
    ? ensureAjiCyclesToConcessionEnd(Array.isArray(config.aji_ciclos) ? config.aji_ciclos : [], {
      endCycleStartYear: endCycleYear,
      codCeg: config.cod_ceg,
      useFallbackSeed: true
    })
    : [];

  const meta = {
    calc_version: CALC_VERSION,
    data_revision: config.data_revision || 'REF_IPCA',
    fator_precisao: fatorPrecisao,
    status_dados: resolveStatusDados(config),
    seed,
    elegivel_aji: eligibleAji,
    fim_concessao_ano: eligibleAji ? endCycleYear : null,
    ipca_historico_anual: eligibleAji ? computeHistoricalIpcaRate(ajiCycles) : null
  };

  return scenarios.map(({ idv }) => {
    const aji = {};

    if (eligibleAji) {
      for (const [index, { mes }] of months.entries()) {
        if (!mes.endsWith('-12')) continue;
        const mappedCycle = tariffCycleFromCutoff(mes);
        if (!mappedCycle) continue;
        const cicloDb = findAjiCycleForCutoff(ajiCycles, config.cod_ceg, mes, {
          endCycleStartYear: endCycleYear
        });
        const idRefAji = cicloDb
          ? calculateIdRefAji(cicloDb.teif_ref_aji, cicloDb.ip_ref_aji)
          : calculateIdRefAji();

        const factorsPct = [];
        const revenuesBrl = [];
        let sampleResult = null;

        for (let i = 0; i < n; i++) {
          const res = calculateAjiCycle({
            cod_ceg: config.cod_ceg,
            aplica_aji: config.aplica_aji,
            idv: idv[index][i],
            ciclo: cicloDb,
            corte_mes: mes,
            fator_precisao: fatorPrecisao
          });
          if (!sampleResult) sampleResult = res;
          if (res.fator_aji !== null) factorsPct.push(res.fator_aji * 100);
          if (res.aji_brl !== null) revenuesBrl.push(res.aji_brl);
        }

        const orderedFactors = factorsPct.slice().sort((a, b) => a - b);
        const orderedRevenues = revenuesBrl.slice().sort((a, b) => a - b);
        const meanFactorPct = average(factorsPct);
        const cvar5FactorPct = orderedFactors.length ? tailMean(orderedFactors, 0.05) : null;
        const meanRevBrl = average(revenuesBrl);
        const cvar5RevBrl = orderedRevenues.length ? tailMean(orderedRevenues, 0.05) : null;

        const minF = orderedFactors.length ? Math.min(-2, Math.floor(orderedFactors[0] - 0.5)) : -2;
        const maxF = orderedFactors.length ? Math.max(8, Math.ceil(orderedFactors.at(-1) + 0.5)) : 8;

        aji[mappedCycle.ciclo_label] = {
          ciclo_label: mappedCycle.ciclo_label,
          ciclo_inicio: mappedCycle.ciclo_inicio,
          ciclo_fim: mappedCycle.ciclo_fim,
          mes,
          corte_idv: mappedCycle.corte_idv,
          codigo: sampleResult?.codigo || STATUS_CODE.PENDENTE,
          status: sampleResult?.status || STATUS_CODE.PENDENTE,
          flag_projetado: Boolean(sampleResult?.flag_projetado),
          fonte_gag_aji: sampleResult?.fonte_gag_aji || null,
          ato_versao: sampleResult?.ato_versao || null,
          id_ref_aji: idRefAji,
          gag_brl_ano: sampleResult?.gag_brl_ano ?? null,
          ipca_tabela_ref: sampleResult?.ipca_tabela_ref ?? null,
          fator_precisao: fatorPrecisao,
          fator_medio_pct: meanFactorPct,
          fator_cvar5_pct: cvar5FactorPct,
          receita_media_brl: meanRevBrl != null ? roundBrl(meanRevBrl) : null,
          receita_cvar5_brl: cvar5RevBrl != null ? roundBrl(cvar5RevBrl) : null,
          receita_media_mi: meanRevBrl != null ? meanRevBrl / 1e6 : null,
          receita_cvar5_mi: cvar5RevBrl != null ? cvar5RevBrl / 1e6 : null,
          prob_bonus_pct: factorsPct.length
            ? 100 * factorsPct.reduce((total, value) => total + Number(value > 0), 0) / factorsPct.length
            : null,
          histograma: factorsPct.length ? histogram(factorsPct, minF, maxF, 50) : null,
          motivo: sampleResult?.motivo || null
        };
      }
    }

    return { meta, aji };
  });
}
