import { horasMes, moverMes, referenciaNoMes } from './fid-engine.mjs';
import {
  AJI_CONCESSION_END_YEAR,
  aggregateAjiTotals,
  calculateAjiCycle,
  ensureAjiCyclesToConcessionEnd,
  findAjiCycleForCutoff,
  isAjiEligible,
  roundBrl
} from './fid-financial-engine.mjs';
import { allocateModernization, interventionUnits, prepareStochasticInput, ratearIntervencao } from './fid-stochastic-input.mjs?v=20261217-aji';

export const PROFILES = {
  balanceado: { aji: 3, critical: 1.5, peak: 2, distance: 0.15 },
  maximizar_aji: { aji: 5, critical: 1, peak: 1, distance: 0.1 },
  nivelar_equipe: { aji: 1.5, critical: 1, peak: 5, distance: 0.15 }
};

const MOVABLE_TYPES = new Set(['MPP0', 'MPP1', 'MPP2', 'MPAIE', 'PRED', 'C. PROG', 'C.PROG', 'MOD']);
const DEFAULT_CRITICAL = [1, 2, 3, 4, 5];
const DAY = 86_400_000;
const EPS = 1e-5;
const day = (iso) => Date.parse(`${iso}T00:00:00Z`) / DAY;
const iso = (days) => new Date(days * DAY).toISOString().slice(0, 10);
const monthDay = (month) => day(`${month}-01`);
const monthNumber = (month) => Number(month.slice(5));
const ugLabel = (ug) => ug === 'ALL' ? 'Todas as UGs' : `UG-${String(ug).padStart(2, '0')}`;

function validEvent(event, units) {
  return interventionUnits(event, units).length && Number.isFinite(day(event.inicio)) && day(event.termino) >= day(event.inicio);
}

function occupancy(event, units, months) {
  const ugs = interventionUnits(event, units);
  const planned = event.hdp > 0 || (event.tipo === 'MOD' && event.hrd > 0);
  return {
    ugs, planned, heavy: event.hdp >= 240 || event.tipo === 'MOD',
    start: day(event.inicio), end: day(event.termino),
    months: months.filter((month) => event.inicio.slice(0, 7) <= month && event.termino.slice(0, 7) >= month)
  };
}

function overlaps(left, right) {
  return left.start <= right.end && right.start <= left.end && left.ugs.some((ug) => right.ugs.includes(ug));
}

function shiftEvent(event, month) {
  const date = Math.min(Number(event.inicio.slice(8, 10)), horasMes(month) / 24);
  const start = monthDay(month) + date - 1;
  return { ...event, inicio: iso(start), termino: iso(start + day(event.termino) - day(event.inicio)) };
}

function eventHdp(event, task, input) {
  if (event.tipo === 'MOD') {
    const byMonth = new Map(task.months.map((month) => [month, { heavy: 0, hrd: 0 }]));
    for (const ug of task.ugs) allocateModernization(event, ug, input.history, byMonth, input.lastReal);
    return new Map([...byMonth].map(([month, slot]) => [month, slot.heavy]));
  }
  if (event.rateio) {
    return new Map(ratearIntervencao(event).map(({ mes, HDP }) => [mes, HDP * task.ugs.length]));
  }
  const hoursPerDay = event.hdp * task.ugs.length / (task.end - task.start + 1);
  return new Map(task.months.map((month) => {
    const start = Math.max(task.start, monthDay(month));
    const end = Math.min(task.end + 1, monthDay(moverMes(month, 1)));
    return [month, hoursPerDay * (end - start)];
  }));
}

function monthlyTotals(input) {
  return input.months.map(({ mes, hp }, index) => {
    const row = { mes, hp: hp * input.units.length, hdp: 0, hedp: 0, hdf: 0, hedf: 0 };
    for (const unit of input.units) {
      const slot = unit.schedule[index];
      row.hdp += slot.heavy + slot.pred + slot.other;
      row.hedp += slot.hedp;
      row.hdf += slot.hdf;
      row.hedf += slot.hedf;
    }
    return row;
  });
}

function rollingIdv(history, future) {
  const buckets = new Map(future.map(({ mes, hp, hdp, hedp, hdf, hedf }) => [mes, { hp, loss: hdp + hedp + hdf + hedf }]));
  for (const row of history) {
    const bucket = buckets.get(row.mes) ?? { hp: 0, loss: 0 };
    bucket.hp += row.HP;
    bucket.loss += row.HDP + row.HEDP + row.HDF + row.HEDF;
    buckets.set(row.mes, bucket);
  }
  return future.map(({ mes }) => {
    let hp = 0;
    let loss = 0;
    for (let offset = -59; offset <= 0; offset++) {
      const bucket = buckets.get(moverMes(mes, offset));
      hp += bucket?.hp ?? 0;
      loss += bucket?.loss ?? 0;
    }
    return hp > 0 ? 1 - loss / hp : null;
  });
}

function compareCalendars(model, optimized, config, critical) {
  const { original, input, options } = model;
  const idr = config.idr ?? (1 - config.teif_ref) * (1 - config.ip_ref);
  const idvOriginal = rollingIdv(input.history, original);
  const idvOptimized = optimized ? rollingIdv(input.history, optimized) : [];
  const eligibleAji = isAjiEligible(config);
  const endCycleYear = config.fim_concessao_ano || AJI_CONCESSION_END_YEAR;
  const ajiCycles = eligibleAji
    ? ensureAjiCyclesToConcessionEnd(Array.isArray(config.aji_ciclos) ? config.aji_ciclos : [], {
      endCycleStartYear: endCycleYear,
      codCeg: config.cod_ceg,
      useFallbackSeed: true
    })
    : [];
  const fatorPrecisao = config.fator_precisao ?? 4;
  const series = original.map(({ mes, hdp }, index) => ({
    mes, hdpOriginal: hdp, hdpOptimized: optimized?.[index].hdp ?? null,
    idvOriginal: idvOriginal[index], idvOptimized: idvOptimized[index] ?? null,
    idr: referenciaNoMes(mes, idr, config.periodosReferencia),
    critical: critical.has(monthNumber(mes)), cut: monthNumber(mes) === options.cutMonth
  }));
  const origAjiResults = [];
  const optAjiResults = [];
  const cuts = series.filter(({ cut }) => cut).map(({ mes, idvOriginal: idvO, idvOptimized: idvOpt, idr: idrMes }) => {
    const cicloDb = eligibleAji ? findAjiCycleForCutoff(ajiCycles, config.cod_ceg, mes, { endCycleStartYear: endCycleYear }) : null;
    const origRes = calculateAjiCycle({
      cod_ceg: config.cod_ceg,
      aplica_aji: config.aplica_aji,
      idv: idvO,
      ciclo: cicloDb,
      corte_mes: mes,
      fator_precisao: fatorPrecisao
    });
    const optRes = idvOpt !== null
      ? calculateAjiCycle({
        cod_ceg: config.cod_ceg,
        aplica_aji: config.aplica_aji,
        idv: idvOpt,
        ciclo: cicloDb,
        corte_mes: mes,
        fator_precisao: fatorPrecisao
      })
      : null;
    origAjiResults.push(origRes);
    if (optRes) optAjiResults.push(optRes);
    const deltaAjiBrl = (origRes.aji_brl != null && optRes?.aji_brl != null)
      ? roundBrl(optRes.aji_brl - origRes.aji_brl)
      : null;
    return {
      mes,
      ciclo_label: origRes.ciclo_label,
      status: origRes.status,
      flag_projetado: origRes.flag_projetado,
      gag_brl_ano: origRes.gag_brl_ano,
      id_ref_aji: origRes.id_ref_aji,
      idvOriginal: idvO,
      idvOptimized: idvOpt,
      idr: idrMes,
      ajiOriginal: origRes.fator_aji,
      ajiOptimized: optRes?.fator_aji ?? null,
      ajiOriginalBrl: origRes.aji_brl,
      ajiOptimizedBrl: optRes?.aji_brl ?? null,
      deltaAjiBrl
    };
  });

  // Soma receitas já calculadas por ciclo (GAG_ciclo x fator_ciclo) antes de agregar totais
  const origAgg = aggregateAjiTotals(origAjiResults);
  const optAgg = aggregateAjiTotals(optAjiResults);
  const totalGainBrl = (origAgg.total_aji_brl != null && optAgg.total_aji_brl != null)
    ? roundBrl(optAgg.total_aji_brl - origAgg.total_aji_brl)
    : null;

  const financialSummary = {
    elegivel_aji: eligibleAji,
    objetivo_tipo: eligibleAji ? 'FINANCEIRO_AJI' : 'TECNICO_DISPONIBILIDADE',
    totalOriginalBrl: origAgg.total_aji_brl,
    totalOptimizedBrl: optAgg.total_aji_brl,
    totalGainBrl,
    totalGainMi: totalGainBrl != null ? totalGainBrl / 1e6 : null,
    has_projetado: origAgg.flag_projetado || optAgg.flag_projetado,
    has_ipca_projetado: origAgg.has_ipca_projetado || optAgg.has_ipca_projetado,
    has_pendente: origAgg.has_pendente || optAgg.has_pendente
  };

  return {
    series, cuts, idr, financialSummary,
    peakOriginal: Math.max(...original.map(({ hdp }) => hdp)),
    peakOptimized: optimized ? Math.max(...optimized.map(({ hdp }) => hdp)) : null
  };
}

function optionsFor(config, raw, peak) {
  return {
    window: raw.window ?? 'same_year',
    ceiling: raw.ceiling ?? config.max_hdp_mes ?? (peak > 0 ? Math.round(peak * 0.75) : 1500),
    maxUnits: raw.maxUnits === null ? Infinity : (raw.maxUnits ?? 3),
    lockMod: raw.lockMod ?? true,
    locks: new Set(raw.locks ?? []),
    minHours: raw.minHours ?? 120,
    critical: new Set(raw.critical ?? DEFAULT_CRITICAL),
    blackout: new Set(raw.blackout ?? []),
    cutMonth: raw.cutMonth ?? config.mes_corte_aji,
    weights: raw.weights ?? PROFILES[raw.profile] ?? PROFILES.balanceado
  };
}

function prepare({ data, plant, catalog, config, manual = {}, horizonEnd }, raw) {
  const params = { data, plant, manual, horizonEnd, useHistoricalHdp: false };
  const input = prepareStochasticInput({ ...params, catalog });
  const months = input.months.map(({ mes }) => mes);
  params.horizonEnd = months.at(-1);
  const units = input.units.map(({ ug }) => ug);
  const original = monthlyTotals(input);
  const options = optionsFor(config, raw, Math.max(...original.map(({ hdp }) => hdp)));
  const manualHdp = new Set(Object.keys(manual).filter((key) => manual[key] === null || manual[key]?.HDP != null));
  const conflictsWithManual = (task) => task.ugs.some((ug) => task.months.some((month) => manualHdp.has(`${month}|${ug}`)));
  const tasks = catalog.flatMap((event, index) => {
    if (!validEvent(event, units)) return [];
    const task = occupancy(event, units, months);
    if (!task.months.length || !task.planned) return [];
    const fixed = event.hdp <= 0 || event.hdp < options.minHours || !MOVABLE_TYPES.has(event.tipo)
      || event.inicio.slice(0, 7) <= input.lastReal || options.locks.has(event.id)
      || (event.tipo === 'MOD' && options.lockMod) || conflictsWithManual(task);
    return [{ ...task, event, index, fixed }];
  });
  return { input, params, months, units, original, options, tasks, conflictsWithManual };
}

export function inspectCalendar(payload) {
  const model = prepare(payload, {});
  const adjustments = payload.catalog.filter((event) => event.duracaoAjustada && validEvent(event, model.units))
    .map((event) => ({
      ...event,
      inHorizon: event.termino.slice(0, 7) >= model.months[0] && event.inicio.slice(0, 7) <= model.months.at(-1)
    }))
    .sort((a, b) => Number(b.inHorizon) - Number(a.inHorizon));
  return {
    months: model.months, lastReal: model.input.lastReal, ceiling: model.options.ceiling, adjustments,
    tasks: model.tasks.filter(({ event }) => event.hdp >= model.options.minHours && MOVABLE_TYPES.has(event.tipo)
      && event.inicio.slice(0, 7) > model.input.lastReal)
      .map(({ event }) => event)
  };
}

function addTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(value);
}

function fixedOccupancy(fixed, months) {
  const byUnitMonth = new Set();
  const byMonth = new Map(months.map((month) => [month, new Set()]));
  for (const task of fixed.filter(({ heavy }) => heavy)) {
    for (const month of task.months) {
      for (const ug of task.ugs) {
        byUnitMonth.add(`${ug}|${month}`);
        byMonth.get(month).add(ug);
      }
    }
  }
  return { byUnitMonth, byMonth };
}

function withinWindow(month, original, distance, window) {
  if (window === 'same_year') return month.slice(0, 4) === original.slice(0, 4);
  if (window === 'pm2') return distance <= 2;
  if (window === 'pm3') return distance <= 3;
  return true;
}

function buildModel(payload, model) {
  const { months, options, input, params, tasks, conflictsWithManual } = model;
  const fixed = tasks.filter((task) => task.fixed);
  const movable = tasks.filter((task) => !task.fixed);
  const blockers = [];
  for (const [index, task] of fixed.entries()) {
    const conflict = fixed.slice(0, index).find((other) => overlaps(task, other));
    if (conflict) blockers.push({ code: 'fixed_overlap', task: task.event, other: conflict.event });
  }
  const { byMonth: fixedByMonth, byUnitMonth: fixedByUnitMonth } = fixedOccupancy(fixed, months);
  if (Number.isFinite(options.maxUnits)) {
    for (const [month, units] of fixedByMonth) {
      if (units.size > options.maxUnits) blockers.push({ code: 'fixed_units', month, units: units.size });
    }
  }
  const byTask = new Map();
  const vars = [];
  const capacity = new Map(months.map((month) => [month, []]));
  const heavyByMonth = new Map();
  const heavyByUnitMonth = new Map();
  const byUnit = new Map();
  const cuts = months.filter((month) => monthNumber(month) === options.cutMonth);
  const monthIndex = new Map(months.map((month, index) => [month, index]));
  for (const task of movable) {
    const originalMonth = task.event.inicio.slice(0, 7);
    const placements = [];
    const rejected = new Set();
    for (const [index, month] of months.entries()) {
      const distance = Math.abs(index - monthIndex.get(originalMonth));
      if (!withinWindow(month, originalMonth, distance, options.window)) continue;
      const event = shiftEvent(task.event, month);
      if (event.termino.slice(0, 7) > months.at(-1)) continue;
      const placed = occupancy(event, model.units, months);
      if (placed.months.some((item) => options.blackout.has(item))) {
        rejected.add('blackout');
        continue;
      }
      if (conflictsWithManual(placed) || fixed.some((other) => overlaps(placed, other)) ||
          (placed.heavy && placed.ugs.some((ug) => placed.months.some((item) => fixedByUnitMonth.has(`${ug}|${item}`))))) {
        rejected.add('fixed');
        continue;
      }
      const name = `x${vars.length}`;
      const hdp = eventHdp(event, placed, input);
      let cost = 0;
      for (const [item, hours] of hdp) {
        const cutCount = cuts.filter((cut) => item <= cut).length;
        const critical = options.critical.has(monthNumber(item));
        cost += hours * (options.weights.aji * cutCount + options.weights.critical * critical + options.weights.distance * distance);
        if (hours > EPS) capacity.get(item).push([name, hours]);
      }
      const variable = { ...placed, name, task, event, cost, hdp };
      for (const ug of placed.ugs) addTo(byUnit, ug, variable);
      if (placed.heavy) {
        for (const item of placed.months) {
          addTo(heavyByMonth, item, [name, placed.ugs.length]);
          for (const ug of placed.ugs) addTo(heavyByUnitMonth, `${ug}|${item}`, [name, 1]);
        }
      }
      vars.push(variable);
      placements.push([name, 1]);
    }
    if (!placements.length) blockers.push({ code: 'no_window', task: task.event, reasons: [...rejected] });
    byTask.set(task.index, placements);
  }

  const fixedCalendar = payload.catalog.filter((_, index) => !byTask.has(index));
  const fixedTotals = monthlyTotals(prepareStochasticInput({ ...params, catalog: fixedCalendar }));
  const rows = [...byTask.values()].map((terms) => ({ terms, comparison: '=', limit: 1, type: 'task' }));
  for (const [index, { hdp }] of fixedTotals.entries()) {
    rows.push({ terms: [['peak', -1], ...capacity.get(months[index])], limit: -hdp, type: 'capacity' });
  }
  if (Number.isFinite(options.maxUnits)) {
    for (const [month, terms] of heavyByMonth) {
      rows.push({ terms, limit: options.maxUnits - fixedByMonth.get(month).size, type: 'units' });
    }
  }
  for (const terms of heavyByUnitMonth.values()) {
    if (terms.length > 1) rows.push({ terms, limit: 1, type: 'overlap' });
  }
  const emitted = new Set();
  for (const candidates of byUnit.values()) {
    candidates.sort((a, b) => a.start - b.start);
    for (const [index, left] of candidates.entries()) {
      for (let next = index + 1; next < candidates.length && candidates[next].start <= left.end; next++) {
        const right = candidates[next];
        if (left.task === right.task || (left.heavy && right.heavy)) continue;
        const key = [left.name, right.name].sort().join('|');
        if (emitted.has(key)) continue;
        emitted.add(key);
        rows.push({ terms: [[left.name, 1], [right.name, 1]], limit: 1, type: 'overlap' });
      }
    }
  }
  return { rows, vars, blockers, fixedTotals, byTask };
}

function linearTerms(terms) {
  return terms.filter(([, value]) => Math.abs(value) > 1e-9).map(([name, value], index) => {
    const coefficient = Number(Math.abs(value).toFixed(8));
    return `${value < 0 ? '- ' : index ? '+ ' : ''}${coefficient} ${name}`;
  }).join(' ');
}

function solve(solver, model, options, ceiling, { minimumPeak = false, ignoreUnits = false, timeout = 10 } = {}) {
  const weights = minimumPeak ? [['peak', 1]] : [['peak', options.weights.peak], ...model.vars.map(({ name, cost }) => [name, cost])];
  const lp = [
    'Minimize', `obj: ${linearTerms(weights) || '0 peak'}`, 'Subject To',
    ...model.rows.filter(({ type }) => !ignoreUnits || type !== 'units')
      .map(({ terms, comparison, limit }, index) => `c${index}: ${linearTerms(terms)} ${comparison ?? '<='} ${Number(limit.toFixed(8))}`),
    'Bounds', Number.isFinite(ceiling) ? `0 <= peak <= ${ceiling}` : '0 <= peak',
    ...(model.vars.length ? ['Binary', ...model.vars.map(({ name }) => name)] : []), 'End'
  ].join('\n');
  return solver.solve(lp, { time_limit: timeout, mip_rel_gap: 0, mip_abs_gap: 1e-6, random_seed: 7, output_flag: false });
}

function diagnoseConflict(solver, payload, model, lp) {
  const { options } = model;
  const test = { minimumPeak: true, timeout: 2 };
  if (Number.isFinite(options.maxUnits) && solve(solver, lp, options, Infinity, { ...test, ignoreUnits: true }).Status === 'Optimal') {
    return 'unit_limit';
  }
  const probes = [
    ...(options.blackout.size ? [['blackout_limit', { blackout: new Set() }]] : []),
    ...(options.window !== 'free' ? [['window_limit', { window: 'free' }]] : [])
  ];
  for (const [code, relaxation] of probes) {
    const alternate = { ...model, options: { ...options, ...relaxation } };
    const candidate = buildModel(payload, alternate);
    if (!candidate.blockers.length && solve(solver, candidate, alternate.options, Infinity, test).Status === 'Optimal') return code;
  }
  return 'calendar_conflict';
}

function movementReason(task, variable, options, cuts) {
  const original = task.event.inicio.slice(0, 7);
  const updated = variable.event.inicio.slice(0, 7);
  const reasons = [];
  if (cuts.some(({ mes }) => original <= mes && updated > mes)) reasons.push('Após o corte AjI');
  if (options.critical.has(monthNumber(original)) && !options.critical.has(monthNumber(updated))) {
    reasons.push('Fora dos meses críticos de HEDF');
  }
  return reasons.join(' · ') || 'Redução do pico mensal de equipe';
}

export function optimizeCalendar(solver, payload, raw = {}) {
  const started = performance.now();
  const model = prepare(payload, raw);
  const { options, tasks, params, units } = model;
  if (!Number.isFinite(options.ceiling) || options.ceiling < 0
      || Object.values(options.weights).some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error('Informe um teto de HDP e pesos válidos.');
  }
  const lp = buildModel(payload, model);
  const result = (status, details = {}) => ({
    status, ceiling: options.ceiling, units,
    ...compareCalendars(model, null, payload.config, options.critical), ...details,
    elapsedMs: performance.now() - started
  });
  if (lp.blockers.length) return result('infeasible', { diagnostics: lp.blockers });

  let solution = solve(solver, lp, options, options.ceiling);
  let status = 'optimal';
  if (solution.Status === 'Infeasible') {
    const relaxed = solve(solver, lp, options, Infinity, { minimumPeak: true });
    if (relaxed.Status === 'Optimal') {
      status = 'relaxed';
      const minimum = Math.max(options.ceiling, relaxed.Columns.peak.Primal);
      solution = solve(solver, lp, options, minimum + EPS);
    } else if (relaxed.Status === 'Infeasible') {
      const code = diagnoseConflict(solver, payload, model, lp);
      return result('infeasible', { diagnostics: [{ code }] });
    } else {
      solution = relaxed;
    }
  }
  if (solution.Status !== 'Optimal') {
    if (solution.Status === 'Time limit reached') return result('timeout');
    throw new Error(`O HiGHS encerrou o cálculo com o status ${solution.Status}.`);
  }
  const selected = new Map(lp.vars.filter(({ name }) => solution.Columns[name]?.Primal > 0.5).map((item) => [item.task.index, item]));
  if (selected.size !== lp.byTask.size) throw new Error('O solver retornou um calendário incompleto.');
  const catalog = payload.catalog.map((event, index) => selected.get(index)?.event ?? event);
  const optimized = monthlyTotals(prepareStochasticInput({ ...params, catalog }));
  const comparison = compareCalendars(model, optimized, payload.config, options.critical);
  if (status === 'optimal' && comparison.peakOptimized > options.ceiling + EPS) {
    throw new Error('O calendário reconstruído excedeu o teto mensal do problema.');
  }
  const diagnostics = status === 'relaxed' ? optimized.flatMap(({ mes, hdp }, index) => hdp > options.ceiling + EPS
    ? [{ code: 'capacity', month: mes, hours: hdp, fixedHours: lp.fixedTotals[index].hdp }] : []) : [];
  const changes = [];
  const timeline = tasks.map((task) => {
    const optimizedEvent = catalog[task.index];
    const before = task.event;
    const moved = before.inicio !== optimizedEvent.inicio;
    if (moved) {
      const originalMonth = before.inicio.slice(0, 7);
      const optimizedMonth = optimizedEvent.inicio.slice(0, 7);
      const delta = model.months.indexOf(optimizedMonth) - model.months.indexOf(originalMonth);
      changes.push({
        ug: before.ugs ? task.ugs.map(ugLabel).join(', ') : ugLabel(before.ug), tipo: before.tipo, hours: before.hdp, before, after: optimizedEvent, delta,
        reason: movementReason(task, selected.get(task.index), options, comparison.cuts)
      });
    }
    return { ug: before.ug, units: task.ugs, tipo: before.tipo, hours: before.hdp, before, after: optimizedEvent, moved, fixed: task.fixed };
  });
  return result(status, { ...comparison, catalog, changes, timeline, diagnostics });
}
