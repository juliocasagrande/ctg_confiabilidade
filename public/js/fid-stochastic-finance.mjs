import { normalCdf, normalGenerator, normalQuantile, quantile, randomGenerator, tailMean } from './fid-stochastic-stats.mjs';
import { referenciaNoMes } from './fid-engine.mjs';

const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const REGIMES = ['seco', 'tipico', 'umido'];
const MRA_TITLES = { seco: 'Seco (< 80%)', tipico: 'Típico (80% a 90%)', umido: 'Úmido (> 90%)' };

function truncatedNormal(u, mean, sigma, min, max) {
  const start = normalCdf((min - mean) / sigma);
  const end = normalCdf((max - mean) / sigma);
  if (end <= start) return mean < min ? min : max;
  return mean + sigma * normalQuantile(start + (end - start) * u);
}

export function drawMarket(config, n, seed) {
  const normal = normalGenerator(randomGenerator(seed + 81));
  return Array.from({ length: n }, () => {
    const x = normal();
    const y = -0.75 * x + Math.sqrt(1 - 0.75 ** 2) * normal();
    const gsf = truncatedNormal(normalCdf(x), config.gsf_mean, 0.075, 0.62, 1.02);
    const pld = Math.exp(truncatedNormal(normalCdf(y), Math.log(config.pld_median), 0.55, Math.log(61.07), Math.log(716.80)));
    const regime = gsf < 0.8 ? 'seco' : (gsf > 0.9 ? 'umido' : 'tipico');
    return { gsf, pld, regime };
  });
}

function mraSummary(losses) {
  if (!losses.length) return null;
  const ordered = losses.slice().sort((a, b) => a - b);
  return {
    count: losses.length,
    prob_corte_pct: 100 * losses.filter((loss) => loss > 0).length / losses.length,
    perda_media_mi: average(losses),
    var95_mi: quantile(ordered, 0.95),
    cvar95_mi: tailMean(ordered, 0.05, true),
    cvar99_mi: tailMean(ordered, 0.01, true)
  };
}

function histogram(values, min, max, count) {
  const width = (max - min) / count;
  const bins = new Float64Array(count);
  for (const value of values) {
    const index = Math.max(0, Math.min(count - 1, Math.floor((value - min) / width)));
    bins[index]++;
  }
  return {
    centers: Array.from({ length: count }, (_, i) => min + (i + 0.5) * width),
    probabilities: Array.from(bins, (value) => values.length ? value * 100 / values.length : 0)
  };
}

export function financeResults(scenarios, months, config, idr, seed) {
  const market = drawMarket(config, scenarios[0].idv[0].length, seed);
  const gfMre = config.gf_mwmed * (1 - config.pct_cotas);
  const results = scenarios.map(({ idv }) => {
    const mra = {};
    const aji = {};
    const annual = new Map();
    for (const [index, { mes, hp }] of months.entries()) {
      const year = Number(mes.slice(0, 4));
      if (!annual.has(year)) annual.set(year, []);
      const reference = referenciaNoMes(mes, idr, config.periodosReferencia);
      annual.get(year).push({ hp, idv: idv[index], reference });
      if (Number(mes.slice(5)) !== config.mes_corte_aji || config.pct_cotas <= 0) continue;
      const factors = idv[index].map((value) => 100 * Math.max(-0.1, Math.min(0.025, (value - reference) / reference)));
      const mean = average(factors);
      const cvar = tailMean(factors.slice().sort(), 0.05);
      aji[`${year}/${String(year + 1).slice(-2)}`] = {
        mes, fator_medio_pct: mean, fator_cvar5_pct: cvar,
        receita_media_mi: mean * config.gag_om_mi / 100,
        receita_cvar5_mi: cvar * config.gag_om_mi / 100,
        prob_bonus_pct: 100 * factors.reduce((total, value) => total + Number(value > 0), 0) / factors.length,
        histograma: histogram(factors, -10, 2.5, 50)
      };
    }
    for (const [year, entries] of annual) {
      if (entries.length !== 12) continue;
      const grouped = { seco: [], tipico: [], umido: [] };
      const losses = market.map(({ gsf, pld, regime }, i) => {
        let hoursCut = 0;
        for (const entry of entries) hoursCut += Math.max(0, 1 - entry.idv[i] / entry.reference) * entry.hp;
        const loss = gfMre * hoursCut * gsf * pld / 1e6;
        grouped[regime].push(loss);
        return loss;
      });
      const selected = config.hydro === 'todos' ? losses : (grouped[config.hydro] ?? losses);
      mra[year] = {
        ...mraSummary(selected),
        regimes: REGIMES.map((regime) => ({
          regime, label: MRA_TITLES[regime], share: grouped[regime].length / losses.length,
          ...mraSummary(grouped[regime])
        })),
        selected
      };
    }
    return { aji, mra };
  });
  for (const year of Object.keys(results[0].mra)) {
    let max = 1;
    for (const result of results) {
      for (const loss of result.mra[year].selected) max = Math.max(max, loss);
    }
    for (const result of results) {
      const entry = result.mra[year];
      entry.histograma = histogram(entry.selected, 0, max, 50);
      delete entry.selected;
    }
  }
  return results;
}
