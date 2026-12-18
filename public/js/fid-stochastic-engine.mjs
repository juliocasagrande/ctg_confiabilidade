import { moverMes, referenciaNoMes } from './fid-engine.mjs';
import { PRESETS } from './fid-stochastic-input.mjs?v=20261217-aji';
import { financeResults } from './fid-stochastic-finance.mjs?v=20261217-aji';
import { repairLogMedian, resolveFleetReliability } from './fid-fleet-reliability.mjs';
import {
  distribution, gammaDraw, latinHypercube, normalCdf, normalGenerator, posteriorQuantile,
  randomGenerator, rankCorrelation, ranks
} from './fid-stochastic-stats.mjs';

const ROLLING_MONTHS = 60;
const HOUR_NAMES = ['hp', 'planned', 'forced', 'hdf', 'hedf', 'hedp'];
const DRIVER_NAMES = [
  'HEDF Sazonal (Jan–Mai)', 'Falhas Severas (>500 h)', 'Falha GSU',
  'Estouro Programadas (HDP)', 'HDF Rotina — UGs Não Mod.', 'HDF Rotina — UGs Modernizadas', 'HEDF (Jun–Dez)'
];
const total = (values) => values.reduce((sum, value) => sum + value, 0);
const emptyMonth = () => Object.fromEntries(HOUR_NAMES.map((field) => [field, 0]));
const sumMonths = (rows) => rows.reduce((sum, row) => {
  for (const field of HOUR_NAMES) sum[field] += row[field];
  return sum;
}, emptyMonth());
const isWet = (month) => Number(month.slice(5)) <= 5;

function rates(hp, planned, forced) {
  const teip = hp > 0 ? planned / hp : 0;
  const teifa = hp > planned ? forced / (hp - planned) : 0;
  return { teip, teifa, idv: (1 - teip) * (1 - teifa) };
}

function aggregateHistory(input, weights) {
  const months = new Map();
  for (let mes = input.firstReal; mes <= input.lastReal; mes = moverMes(mes, 1)) {
    months.set(mes, { mes, ...emptyMonth() });
  }
  for (const row of input.history) {
    const month = months.get(row.mes);
    const weight = weights.get(row.ug);
    month.hp += weight * row.HP;
    month.planned += weight * (row.HDP + row.HEDP);
    month.forced += weight * (row.HDF + row.HEDF);
    month.hedp += weight * row.HEDP;
    month.hdf += row.HDF;
    month.hedf += row.HEDF;
  }
  return [...months.values()];
}

function transformerGroups(units, config) {
  const assigned = new Set();
  const groups = [];
  const valid = new Set(units.map(({ ug }) => ug));
  if (config.gsu_mode === 'compartilhado') {
    for (const group of config.gsu_grupos) {
      const members = [];
      for (const ug of group) {
        if (!valid.has(ug) || assigned.has(ug)) continue;
        assigned.add(ug);
        members.push(ug);
      }
      if (members.length) groups.push(members);
    }
  }
  for (const { ug } of units) {
    if (!assigned.has(ug)) groups.push([ug]);
  }
  return groups;
}

function calibrate(input, history, config, groups) {
  const modernized = new Set(config.mod_ugs);
  const confirmed = new Map();
  for (const event of input.gsuEvents) {
    const group = groups.findIndex((members) => members.includes(Number(event.ug)));
    if (group < 0) continue;
    const eventKey = `${group}|${event.numero_ons || event.inicio}`;
    if (!confirmed.has(eventKey)) confirmed.set(eventKey, `${group}|${event.inicio}`);
  }
  const gsuFailures = new Set(confirmed.values()).size;
  const gsuExposure = total(groups.map((group) => new Set(input.history
    .filter(({ ug }) => group.includes(ug)).map(({ mes }) => mes)).size)) / 12;

  const groupStats = [{ active: 0, routine: 0, severe: 0 }, { active: 0, routine: 0, severe: 0 }];
  for (const { ug } of input.units) {
    const unitHistory = input.history.filter((row) => row.ug === ug);
    const completed = input.modernizations.filter((mod) => mod.ug === ug && mod.termino.slice(0, 7) < input.lastReal)
      .map((mod) => mod.termino.slice(0, 7)).sort().at(-1);
    const proxy = unitHistory.findLast((row) => row.HDP + row.HRD > 500)?.mes;
    const cutoff = completed ?? (modernized.has(ug) ? proxy : null);
    let episode = 0;
    let episodeGroup = 0;
    let previousMonth = '';
    for (const row of unitHistory) {
      const group = Number(Boolean(completed || modernized.has(ug)) && (!cutoff || row.mes > cutoff));
      const active = row.HDP + row.HRD < 600;
      const severe = active && row.HDF > 100;
      if (episode && (!severe || episodeGroup !== group || moverMes(previousMonth, 1) !== row.mes)) {
        groupStats[episodeGroup].severe += Number(episode > 500);
        episode = 0;
      }
      if (active) {
        groupStats[group].active++;
        groupStats[group].routine += Number(row.HDF > 0);
      }
      if (severe) {
        episodeGroup = group;
        episode += row.HDF;
      }
      previousMonth = row.mes;
    }
    groupStats[episodeGroup].severe += Number(episode > 500);
  }
  const [old, modern] = groupStats;
  const gamma = (familia, count, exposure, a, b, units, evidence) => ({
    familia, a: a + count, b: b + exposure,
    evidencia: `${count} ${evidence} / ${exposure.toFixed(1)} ${units}-anos`,
    unidade: `ev/${units}-ano`
  });
  const posteriors = [
    gamma('HDF Rotina — UGs Modernizadas', modern.routine, modern.active / 12, 2, 2.5, 'UG', 'meses'),
    gamma('HDF Rotina — UGs Não Modernizadas', old.routine, old.active / 12, 2.5, 2.5, 'UG', 'meses'),
    gamma('Falha Severa — UGs Modernizadas', modern.severe, modern.active / 12, 1, 100, 'UG', 'eventos'),
    gamma('Falha Severa — UGs Não Modernizadas', old.severe, old.active / 12, 1.5, 50, 'UG', 'eventos'),
    gamma(`Transformador GSU (${config.gsu_mode})`, gsuFailures, gsuExposure, 2, 210.5, 'GSU', 'falhas confirmadas')
  ];
  const regimes = [history.filter(({ mes }) => isWet(mes)), history.filter(({ mes }) => !isWet(mes))];
  const magnitudes = [];
  for (const [i, rows] of regimes.entries()) {
    const logs = rows.filter((row) => row.hedf > 50).map((row) => Math.log(row.hedf));
    posteriors.push({
      familia: i === 0 ? 'Surto Sazonal HEDF (Jan–Mai)' : 'Surto HEDF (Jun–Dez)',
      a: (i === 0 ? 2 : 1) + logs.length, b: (i === 0 ? 5 : 9) + rows.length - logs.length,
      evidencia: `${logs.length} de ${rows.length} meses > 50 h`,
      unidade: 'prob./mês', beta: true
    });
    const mu = logs.length >= 3 ? total(logs) / logs.length : Math.log(i === 0 ? 120 : 95);
    const sigma = logs.length >= 3
      ? Math.sqrt(total(logs.map((value) => (value - mu) ** 2)) / (logs.length - 1))
      : (i === 0 ? 0.8 : 0.65);
    magnitudes.push({ mu, sigma });
  }
  return { posteriors, magnitudes };
}

function futurePlan(input, config, weights, groups, unitsByNumber) {
  return input.months.map(({ mes, hp }, index) => {
    const plan = { hp: 0, heavy: 0, pred: 0, other: 0, hedp: 0, hdf: 0, hedf: 0 };
    const units = input.units.map((unit) => {
      const weight = weights.get(unit.ug);
      const slot = unit.schedule[index];
      plan.hp += hp * weight;
      for (const field of ['heavy', 'pred', 'other', 'hedp', 'hdf', 'hedf']) plan[field] += (slot[field] ?? 0) * weight;
      const mods = input.modernizations.filter((mod) => mod.ug === unit.ug);
      const inProgress = mods.some((mod) => mod.inicio.slice(0, 7) <= mes && mod.termino.slice(0, 7) >= mes);
      const modern = !inProgress && (config.mod_ugs.includes(unit.ug) || mods.some((mod) => mod.termino.slice(0, 7) < mes));
      const active = slot.heavy + slot.pred + slot.other + slot.hrd < hp * 0.95;
      const fleetUnit = unitsByNumber.get(unit.ug);
      const reliability = modern ? fleetUnit.modern : fleetUnit.original;
      const severeSigma = modern ? 0.6 : 0.65;
      const routineSigma = modern ? 0.65 : 1.15;
      return {
        weight, modern, active, group: groups.findIndex((group) => group.includes(unit.ug)),
        lambda: reliability.lambda,
        severeLambda: reliability.severeLambda,
        severeMedian: repairLogMedian(reliability.severeMttrHours, severeSigma) ?? Math.log(modern ? 1200 : 1600),
        severeSigma,
        routineMedian: repairLogMedian(reliability.mttrHours, routineSigma) ?? Math.log(modern ? 22 : 20),
        routineSigma,
        effectivePower: fleetUnit.power * reliability.productivity
      };
    });
    const groupsActive = groups.map((_, group) => units.some((unit) => unit.group === group && unit.active));
    return { ...plan, units, groupsActive };
  });
}

function triangular(u, lo, mode, hi) {
  const span = hi - lo;
  return u < (mode - lo) / span
    ? lo + Math.sqrt(u * span * (mode - lo))
    : hi - Math.sqrt((1 - u) * span * (hi - mode));
}

function poisson(u, lambda, probabilityZero) {
  let probability = probabilityZero;
  let count = 0;
  while (u >= probability && probability > Number.EPSILON) {
    u -= probability;
    probability *= lambda / ++count;
  }
  return count;
}

function summarizeMonth(mes, det, idr, values, plannedRate, forcedRate) {
  const idv = distribution(values);
  const teip = distribution(plannedRate, true);
  const teifa = distribution(forcedRate, true);
  const violations = values.reduce((sum, value) => sum + Number(value < idr), 0);
  return {
    mes, det, idr, ...idv, teip, teifa, teip_p50: teip.p50, teifa_p50: teifa.p50, teifa_p90: teifa.p90,
    prob_violacao: violations / values.length
  };
}

function summarizeDrivers(simulation) {
  if (!simulation.drivers) return [];
  const outcomeRanks = ranks(simulation.idv.at(-1));
  const correlations = simulation.drivers.map((values) => rankCorrelation(ranks(values), outcomeRanks));
  const totalSquared = total(correlations.map((rho) => rho * rho));
  return correlations.map((spearman, i) => ({
    fator: DRIVER_NAMES[i], spearman, peso_pct: totalSquared ? 100 * spearman ** 2 / totalSquared : 0
  })).sort((a, b) => b.peso_pct - a.peso_pct);
}

function sameStrategy(a, b) {
  return a.hedfReduction === b.hedfReduction && a.hdpSlip === b.hdpSlip && a.severeReduction === b.severeReduction;
}

export function runStochasticSuite(input, config, active = PRESETS[0], { n = 10000, seed = 42 } = {}) {
  const strategies = [...PRESETS];
  let activeIndex = strategies.findIndex((entry) => sameStrategy(entry, active));
  if (activeIndex === -1) activeIndex = strategies.push({ ...active, name: 'Contrafactual ativo' }) - 1;
  const idr = config.idr ?? (1 - config.teif_ref) * (1 - config.ip_ref);
  const meanPower = total(input.units.map(({ power }) => power)) / input.units.length;
  const weights = new Map(input.units.map(({ ug, power }) => [ug, power / meanPower]));
  const history = aggregateHistory(input, weights);
  const groups = transformerGroups(input.units, config);
  const { unitsByNumber, transformers } = resolveFleetReliability(input.units, groups, config);
  const { posteriors, magnitudes } = calibrate(input, history.filter(({ hp }) => hp > 0), config, groups);
  const posteriorsOut = posteriors.map((posterior) => {
    const inverse = posteriorQuantile(posterior);
    return {
      ...posterior, media: posterior.a / (posterior.beta ? posterior.a + posterior.b : posterior.b),
      ic90: [inverse(0.05), inverse(0.95)]
    };
  });
  const random = randomGenerator(seed);
  const normal = normalGenerator(random);
  const [routineMod, routineOld, severeMod, severeOld, lambdaGsu, wetHedf, dryHedf] =
    latinHypercube(posteriors, n, randomGenerator(seed + 1));
  const plan = futurePlan(input, config, weights, groups, unitsByNumber);
  const historicalLock = history.slice(-59);
  const historicalHedp = Math.max(1, sumMonths(history.slice(-60)).hedp / Math.min(60, history.length));
  const historical = history.map((row, t) => {
    const { hp, planned, forced } = sumMonths(history.slice(Math.max(0, t - 59), t + 1));
    return { ...row, ...rates(hp, planned, forced) };
  });
  const annual = new Map();
  for (const { mes, hdf, hedf, hp } of historical) {
    if (!hp) continue;
    const ano = Number(mes.slice(0, 4));
    const row = annual.get(ano) ?? { ano, hdf: 0, hedf: 0 };
    row.hdf += hdf;
    row.hedf += hedf;
    annual.set(ano, row);
  }

  const inWindow = [];
  const simulations = strategies.map((strategy, index) => ({
    strategy, idv: [], projecao: [], planned: [], forced: [],
    teip: new Float64Array(n), teifa: new Float64Array(n),
    plannedSum: new Float64Array(n), forcedSum: new Float64Array(n),
    drivers: index === 0 || index === activeIndex ? DRIVER_NAMES.map(() => new Float64Array(n)) : null
  }));
  const plannedNoise = new Float64Array(n);
  const predNoise = new Float64Array(n);
  const gsuRemaining = new Float64Array(n * groups.length);
  const groupHours = new Float64Array(groups.length);
  const severes = new Float64Array(n * input.units.length);
  const reducedSeveres = active.severeReduction ? new Float64Array(severes.length) : null;
  const groupTtrMedian = Math.log(config.gsu_reserva ? 1080 : 8760);
  const groupTtrSigma = config.gsu_reserva ? 0.65 : 0.45;
  const groupMedians = transformers.map(({ mttrHours }) => repairLogMedian(mttrHours, groupTtrSigma) ?? groupTtrMedian);
  const AR = 0.4;
  // Para AR(1), esta recorrência aplica Cholesky sem materializar a matriz.
  const innovation = Math.sqrt(1 - AR * AR);

  for (const [t, { mes, hp }] of input.months.entries()) {
    const schedule = plan[t];
    const historicalPart = sumMonths(historicalLock.slice(t));
    const days = hp / 8760;
    const isWetMonth = isWet(mes);
    const hedfPosterior = isWetMonth ? wetHedf : dryHedf;
    const { mu, sigma } = magnitudes[isWetMonth ? 0 : 1];
    const deterministicPlanned = schedule.heavy + schedule.pred + schedule.other + schedule.hedp;
    inWindow.push({ hp: schedule.hp, planned: deterministicPlanned, forced: schedule.hdf + schedule.hedf, hdf: 0, hedf: 0, hedp: 0 });
    const simulatedPart = sumMonths(inWindow.slice(-ROLLING_MONTHS));
    const rollingHp = historicalPart.hp + simulatedPart.hp;
    const deterministic = rates(rollingHp, historicalPart.planned + simulatedPart.planned,
      historicalPart.forced + simulatedPart.forced).idv;

    const slot = t % ROLLING_MONTHS;
    for (const simulation of simulations) {
      simulation.idv.push(new Float64Array(n));
      simulation.planned[slot] ??= new Float64Array(n);
      simulation.forced[slot] ??= new Float64Array(n);
    }

    for (let i = 0; i < n; i++) {
      plannedNoise[i] = t ? AR * plannedNoise[i] + innovation * normal() : normal();
      predNoise[i] = t ? AR * predNoise[i] + innovation * normal() : normal();
      const majorProbability = normalCdf(plannedNoise[i]);
      const predProbability = normalCdf(predNoise[i]);
      const hedp = gammaDraw(1.5, random, normal) * historicalHedp / 1.5;
      const pGsu = -Math.expm1(-lambdaGsu[i] * days);
      for (let group = 0; group < groups.length; group++) {
        const index = i * groups.length + group;
        const groupLambda = transformers[group].lambda;
        const hit = random() < (groupLambda === undefined ? pGsu : -Math.expm1(-groupLambda * days));
        const clock = gsuRemaining[index] || (hit && schedule.groupsActive[group]
          ? Math.exp(groupMedians[group] + groupTtrSigma * normal()) : 0);
        groupHours[group] = Math.min(hp, clock);
        gsuRemaining[index] = Math.max(0, clock - hp);
      }
      const lamMod = routineMod[i] * days;
      const lamOld = routineOld[i] * days;
      const pZeroMod = Math.exp(-lamMod);
      const pZeroOld = Math.exp(-lamOld);
      const pSevereMod = -Math.expm1(-severeMod[i] * days);
      const pSevereOld = -Math.expm1(-severeOld[i] * days);
      const pSevereReduced = -Math.expm1(-severeOld[i] * days * (1 - active.severeReduction));
      let gsu = 0;
      let severe = 0;
      let reducedSevere = 0;
      let routineM = 0;
      let routineO = 0;
      let reducedRoutineO = 0;
      for (let u = 0; u < schedule.units.length; u++) {
        const {
          weight, modern, group, active: online, lambda, severeLambda,
          severeMedian, severeSigma, routineMedian, routineSigma
        } = schedule.units[u];
        const clockIndex = i * input.units.length + u;
        const gsuHours = groupHours[group];
        const available = hp - gsuHours;
        const event = random();
        const probabilitySevere = severeLambda === undefined
          ? (modern ? pSevereMod : pSevereOld) : -Math.expm1(-severeLambda * days);
        const probabilityReduced = severeLambda === undefined
          ? pSevereReduced : -Math.expm1(-severeLambda * days * (1 - active.severeReduction));
        const hit = event < probabilitySevere;
        const duration = online && hit && severeMedian !== -Infinity
          ? Math.max(501, Math.exp(severeMedian + severeSigma * normal()))
          : 0;
        const routineLambda = lambda === undefined ? (modern ? lamMod : lamOld) : lambda * days;
        const probabilityZero = lambda === undefined ? (modern ? pZeroMod : pZeroOld) : Math.exp(-routineLambda);
        const count = online ? poisson(random(), routineLambda, probabilityZero) : 0;
        const routine = count ? Math.exp(routineMedian + routineSigma * normal()) * count : 0;
        const current = severes[clockIndex] || (available > 100 ? duration : 0);
        const reduced = reducedSeveres
          ? reducedSeveres[clockIndex] || (available > 100 && (modern || event < probabilityReduced) ? duration : 0)
          : current;
        severes[clockIndex] = Math.max(0, current - hp);
        if (reducedSeveres) reducedSeveres[clockIndex] = Math.max(0, reduced - hp);
        if (!online) continue;
        const lostSevere = Math.min(available, current);
        const lostReduced = Math.min(available, reduced);
        const routineHours = available - lostSevere > 100 ? Math.min(routine, available - lostSevere) : 0;
        gsu += weight * gsuHours;
        severe += weight * lostSevere;
        if (reducedSeveres) reducedSevere += weight * lostReduced;
        if (modern) routineM += weight * routineHours;
        else {
          routineO += weight * routineHours;
          if (reducedSeveres && available - lostReduced > 100) reducedRoutineO += weight * Math.min(routine, available - lostReduced);
        }
      }
      const surge = random() < hedfPosterior[i];
      const hedf = surge ? Math.min(Math.exp(mu + sigma * normal()), 2500)
        : -Math.log(1 - random()) * (isWetMonth ? 3 : 1.5);

      for (const simulation of simulations) {
        const { strategy } = simulation;
        const major = triangular(majorProbability, 0.95, 1 + 0.03 * strategy.hdpSlip, 1 + 0.25 * strategy.hdpSlip);
        const pred = triangular(predProbability, 0.92, 1, 1 + 0.15 * strategy.hdpSlip);
        const planned = Math.min(schedule.hp, schedule.heavy * major + schedule.pred * pred + schedule.other
          + (schedule.hedp || hedp));
        const hedfHours = hedf * (1 - strategy.hedfReduction);
        const usedSevere = strategy.severeReduction ? reducedSevere : severe;
        const usedRoutine = strategy.severeReduction ? reducedRoutineO : routineO;
        const forced = Math.min(schedule.hp - planned, schedule.hdf + schedule.hedf + gsu + usedSevere + routineM + usedRoutine + hedfHours);
        simulation.plannedSum[i] += planned - simulation.planned[slot][i];
        simulation.forcedSum[i] += forced - simulation.forced[slot][i];
        simulation.planned[slot][i] = planned;
        simulation.forced[slot][i] = forced;
        const rollingPlanned = historicalPart.planned + simulation.plannedSum[i];
        const rollingForced = historicalPart.forced + simulation.forcedSum[i];
        const teip = rollingPlanned / rollingHp;
        const teifa = rollingHp > rollingPlanned ? rollingForced / (rollingHp - rollingPlanned) : 0;
        simulation.teip[i] = teip;
        simulation.teifa[i] = teifa;
        simulation.idv[t][i] = (1 - teip) * (1 - teifa);
        if (simulation.drivers && t >= input.months.length - ROLLING_MONTHS) {
          const drivers = simulation.drivers;
          drivers[isWetMonth ? 0 : 6][i] += hedfHours;
          drivers[1][i] += usedSevere;
          drivers[2][i] += gsu;
          drivers[3][i] += schedule.heavy * (major - 1) + schedule.pred * (pred - 1);
          drivers[4][i] += usedRoutine;
          drivers[5][i] += routineM;
        }
      }
    }
    const monthReference = referenciaNoMes(mes, idr, config.periodosReferencia);
    for (const simulation of simulations) {
      simulation.projecao.push(summarizeMonth(mes, deterministic, monthReference, simulation.idv[t], simulation.teip, simulation.teifa));
    }
  }

  const finances = financeResults(simulations, input.months, config, idr, seed);
  const analyses = simulations.map((simulation, index) => ({
    nome: simulation.strategy.name,
    projecao: simulation.projecao,
    drivers_variancia: summarizeDrivers(simulation),
    financeiro: finances[index]
  }));
  return {
    idr, ultimo_mes_real: input.lastReal,
    potencia_equivalente_mw: plan.map(({ units }, index) => ({
      mes: input.months[index].mes,
      potencia_mw: total(units.map(({ effectivePower }) => effectivePower))
    })),
    historico_mensal: historical.filter(({ hp }) => hp > 0).slice(-24),
    historico_anual_forcadas: [...annual.values()],
    janela_historica: history.slice(-60),
    posteriores_bayes: posteriorsOut,
    conciliacoes: input.reconciliations,
    usesHistoricalHdp: input.usesHistoricalHdp,
    trajetorias: n, seed, analyses, activeIndex
  };
}
