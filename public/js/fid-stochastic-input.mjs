import { horasMes, moverMes, ratearManutencaoSimulada, resumirManutencaoSimulada } from './fid-engine.mjs';
import { AJI_CONCESSION_END_YEAR, ensureAjiCyclesToConcessionEnd, isAjiEligible } from './fid-financial-engine.mjs';
import { listScenarioVisibleMaintenances } from './fid-scenario-model.mjs?v=20261211-1';

const DAY_MS = 86_400_000;
const HOUR_FIELDS = ['HP', 'HS', 'HDF', 'HEDF', 'HDP', 'HEDP', 'HRD', 'HDCE'];
const HEAVY_TYPES = new Set(['MOD', 'MPP0', 'MPP1', 'MPP2', 'MPAIE']);

export const PRESETS = [
  { name: 'Caso-Base', hedfReduction: 0, hdpSlip: 1, severeReduction: 0 },
  { name: 'Ação A (-70% HEDF)', hedfReduction: 0.7, hdpSlip: 1, severeReduction: 0 },
  { name: 'Ação B (-70% HEDF + Prazo HDP)', hedfReduction: 0.7, hdpSlip: 0.3, severeReduction: 0 }
];

function plantKey(value) {
  return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replaceAll('_', ' ').trim().toUpperCase().replace(/^UHE\s+/, '').replace(/\s+/g, ' ');
}

export function plantAssumptions(plant, configs = {}, financeiroSsot = null) {
  const keys = [plantKey(plant.usina), plantKey(plant.sigla)];
  const entry = Object.entries(configs).find(([key]) => keys.includes(plantKey(key)))?.[1];
  const eligibleAji = isAjiEligible({ cod_ceg: plant.cod_ceg });
  const endCycleYear = financeiroSsot?.fim_concessao_ano || entry?.fim_concessao_ano || AJI_CONCESSION_END_YEAR;
  const rawCycles = (financeiroSsot?.aji_ciclos || []).filter((row) => row.cod_ceg === plant.cod_ceg);
  const ajiCiclos = eligibleAji
    ? ensureAjiCyclesToConcessionEnd(rawCycles, {
      endCycleStartYear: endCycleYear,
      codCeg: plant.cod_ceg,
      useFallbackSeed: true
    })
    : [];

  const merged = {
    isDefault: !entry,
    cod_ceg: plant.cod_ceg || entry?.cod_ceg || null,
    teif_ref: entry?.teif_ref ?? plant.teif_referencia ?? 0.03,
    ip_ref: entry?.ip_ref ?? plant.ip_referencia ?? 0.05,
    mod_ugs: [],
    gsu_mode: 'dedicado',
    gsu_grupos: [],
    gsu_reserva: true,
    aplica_aji: eligibleAji,
    mes_corte_aji: eligibleAji ? 12 : null,
    fim_concessao_ano: eligibleAji ? endCycleYear : null,
    fator_precisao: 4,
    aji_ciclos: ajiCiclos,
    data_revision: financeiroSsot?.data_revision || 'REF_IPCA',
    fonte_financeira: financeiroSsot?.migrated ? 'SQL_SSOT' : (entry?.fonte_financeira || 'REF_IPCA'),
    ...Object.fromEntries(
      Object.entries(entry ?? {}).filter(([key, value]) => (
        value != null && !['mes_corte_aji', 'aplica_aji', 'aji_ciclos'].includes(key)
      ))
    )
  };
  merged.aplica_aji = isAjiEligible({ cod_ceg: merged.cod_ceg });
  if (!merged.aplica_aji) {
    merged.mes_corte_aji = null;
    merged.fim_concessao_ano = null;
    merged.aji_ciclos = [];
  }
  return merged;
}

export function scenarioInterventions(data, plant, scenario) {
  const current = scenario ?? { cod_ceg: plant.cod_ceg, incluirPlano: true, aplicarExpurgos: true };
  return listScenarioVisibleMaintenances(data, current).map((item) => {
    const rateio = {
      campo_impacto: item.campo_impacto,
      horas_brutas: item.horas_brutas,
      expurgada: current.aplicarExpurgos !== false && item.expurgada,
      expurgo_horas: item.expurgo_horas,
      destino_expurgo: item.destino_expurgo
    };
    const base = {
      id: item.key,
      descricao: item.descricao,
      ug: item.ug,
      ...(item.ugs ? { ugs: item.ugs } : {}),
      tipo: item.tipo_codigo,
      inicio: item.data_inicio,
      termino: item.data_fim
    };
    const start = dateMs(base.inicio);
    if (!(dateMs(base.termino) >= start)) return base;
    const summary = resumirManutencaoSimulada({ ...rateio, data_inicio: base.inicio, data_fim: base.termino }, {
      expandirDuracaoFracionaria: true
    });
    const { inconsistencia, indisponibilidade_horas: loss, expurgo_horas: excluded } = summary;
    return {
      ...base,
      ...(inconsistencia ? {
        termino: iso(start + (summary.duracao_dias - 1) * DAY_MS),
        duracaoAjustada: { terminoOriginal: base.termino, ...inconsistencia }
      } : {}),
      rateio,
      hdp: item.campo_impacto === 'HDP' ? loss : 0,
      hdf: item.campo_impacto === 'HDF' ? loss : 0,
      hedf: item.campo_impacto === 'HEDF' ? loss : 0,
      hedp: item.campo_impacto === 'HEDP' ? loss : 0,
      hrd: item.destino_expurgo === 'HRD' ? excluded : 0
    };
  });
}

const dateMs = (iso) => Date.parse(`${iso}T00:00:00Z`);
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const hours = (value) => Math.max(0, Number(value) || 0);

export function interventionUnits(event, units) {
  if (event.ugs?.length && !event.ugs.includes('ALL')) {
    return units.filter((ug) => event.ugs.some((number) => Number(number) === ug));
  }
  return event.ug === 'ALL' ? units : units.filter((ug) => ug === Number(event.ug));
}

export function ratearIntervencao(event) {
  return ratearManutencaoSimulada({ ...event.rateio, data_inicio: event.inicio, data_fim: event.termino }).meses;
}

function period(plantHistory, unit, start, cutoff, field) {
  const startMonth = start.slice(0, 7);
  return plantHistory.reduce((sum, row) => row.ug === unit && row.mes >= startMonth && row.mes <= cutoff
    ? sum + row[field] : sum, 0);
}

function outstanding(planned, observed) {
  // Um total inteiro do catálogo pode representar o arredondamento das horas ONS.
  if (Number.isInteger(planned) && Math.round(observed) === planned) return 0;
  return Math.max(0, planned - observed);
}

export function allocateModernization(event, unit, history, slots, lastReal) {
  const start = dateMs(event.inicio);
  const end = dateMs(event.termino);
  const firstFuture = dateMs(`${moverMes(lastReal, 1)}-01`);
  const ongoing = start < firstFuture;
  const observedHrd = ongoing ? period(history, unit, event.inicio, lastReal, 'HRD') : 0;
  const observedHdp = ongoing ? period(history, unit, event.inicio, lastReal, 'HDP') : 0;
  let hrd = outstanding(hours(event.hrd), observedHrd);
  let hdp = outstanding(hours(event.hdp), observedHdp);
  const requested = hrd + hdp;
  const begin = Math.max(start, firstFuture);
  const dayHours = new Map();
  let allocatedHrd = 0;
  let allocatedHdp = 0;
  for (let day = begin; day <= end && hrd > 0; day += DAY_MS) {
    const take = Math.min(hrd, 24);
    dayHours.set(day, take);
    slots.get(iso(day).slice(0, 7)).hrd += take;
    hrd -= take;
    allocatedHrd += take;
  }
  // Saldo em andamento segue a ordem cronológica. MOD futura preserva o HDP
  // no fim da janela, avançando para datas anteriores se o saldo exigir.
  const step = ongoing ? DAY_MS : -DAY_MS;
  for (let day = ongoing ? begin : end; day >= begin && day <= end && hdp > 0; day += step) {
    const take = Math.min(hdp, 24 - (dayHours.get(day) ?? 0));
    slots.get(iso(day).slice(0, 7)).heavy += take;
    hdp -= take;
    allocatedHdp += take;
  }
  return {
    ug: unit, inicio: event.inicio, termino: event.termino, ongoing,
    observedHrd, observedHdp, allocatedHrd, allocatedHdp,
    unallocated: Math.max(0, requested - allocatedHrd - allocatedHdp)
  };
}

function spreadIntervention(event, slots) {
  const field = event.tipo === 'PRED' ? 'pred' : (HEAVY_TYPES.has(event.tipo) ? 'heavy' : 'other');
  if (event.rateio) {
    for (const month of ratearIntervencao(event)) {
      const target = slots.get(month.mes);
      if (!target) continue;
      target[field] += month.HDP;
      target.hrd += month.HRD;
      target.hedp += month.HEDP;
      target.hdf += month.HDF;
      target.hedf += month.HEDF;
    }
    return;
  }
  const start = dateMs(event.inicio);
  const end = dateMs(event.termino);
  const days = (end - start) / DAY_MS + 1;
  if (event.tipo === 'HDF' && days === 1 && !event.hrd) {
    const month = slots.get(event.inicio.slice(0, 7));
    if (month) month.hdf += hours(event.hdf);
    return;
  }
  for (const [month, target] of slots) {
    const from = Math.max(start, dateMs(`${month}-01`));
    const to = Math.min(end + DAY_MS, dateMs(`${moverMes(month, 1)}-01`));
    if (from >= to) continue;
    const share = (to - from) / DAY_MS / days;
    target[field] += hours(event.hdp) * share;
    target.hrd += hours(event.hrd) * share;
    target.hedp += hours(event.hedp) * share;
    target.hdf += hours(event.hdf) * share;
    target.hedf += hours(event.hedf) * share;
  }
}

function applyManualHours(slot, edit) {
  if (edit === null || edit.HDP != null) {
    slot.heavy = 0;
    slot.pred = 0;
    slot.other = hours(edit?.HDP);
  }
  for (const field of ['HDF', 'HEDP', 'HEDF', 'HRD']) {
    if (edit === null || edit[field] != null) slot[field.toLowerCase()] = hours(edit?.[field]);
  }
}

export function prepareStochasticInput({ data, plant, catalog, manual = {}, sager = [], useHistoricalHdp = true, horizonEnd }) {
  const ceg = plant.cod_ceg;
  const units = data.ugs.filter((row) => row.cod_ceg === ceg && row.potencia_mw > 0)
    .map(({ ug, potencia_mw }) => ({ ug: Number(ug), power: Number(potencia_mw) }));
  const unitNumbers = units.map(({ ug }) => ug);
  const history = data.horas.filter((row) => row.cod_ceg === ceg && row.HP > 0 && unitNumbers.includes(Number(row.ug)))
    .map((row) => ({
      ug: Number(row.ug), mes: row.data.slice(0, 7),
      ...Object.fromEntries(HOUR_FIELDS.map((field) => [field, hours(row[field])]))
    }))
    .sort((a, b) => a.mes.localeCompare(b.mes));
  if (!history.length) throw new Error('Sem histórico ONS com horas de período para esta usina.');
  const lastReal = history.at(-1).mes;
  const firstReal = history[0].mes;
  const firstFuture = moverMes(lastReal, 1);
  const interventions = catalog.filter((event) => interventionUnits(event, unitNumbers).length
    && Number.isFinite(dateMs(event.inicio)) && dateMs(event.termino) >= dateMs(event.inicio));
  const futureCatalog = interventions.filter((event) => event.termino.slice(0, 7) >= firstFuture);
  const manualMonths = Object.keys(manual).map((key) => key.split('|')[0]).filter((month) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month));
  const finalMonth = [moverMes(lastReal, 24), ...futureCatalog.map((ev) => ev.termino.slice(0, 7)), ...manualMonths,
    ...(horizonEnd ? [horizonEnd] : [])].sort().at(-1);
  const months = [];
  for (let mes = firstFuture; mes <= finalMonth; mes = moverMes(mes, 1)) months.push({ mes, hp: horasMes(mes) });
  const schedule = new Map(units.map(({ ug }) => [ug, new Map(months.map(({ mes }) => [mes, {
    heavy: 0, pred: 0, other: 0, hedp: 0, hrd: 0, hdf: 0, hedf: 0
  }]))]));

  const historicalHdp = new Map();
  const fiveYears = moverMes(lastReal, -59);
  for (const row of history) {
    if (row.mes < fiveYears) continue;
    const key = `${row.ug}|${row.mes.slice(5)}`;
    const totals = historicalHdp.get(key) ?? { sum: 0, count: 0 };
    totals.sum += row.HDP;
    totals.count += 1;
    historicalHdp.set(key, totals);
  }
  const usesHistoricalHdp = useHistoricalHdp && !futureCatalog.some(({ tipo }) => tipo !== 'HDF');
  if (usesHistoricalHdp) {
    for (const [ug, slots] of schedule) {
      for (const [mes, slot] of slots) {
        const observed = historicalHdp.get(`${ug}|${mes.slice(5)}`);
        if (observed) slot.heavy = observed.sum / observed.count;
      }
    }
  }

  const reconciliations = [];
  const modernizations = [];
  for (const event of interventions) {
    const affected = interventionUnits(event, unitNumbers);
    for (const ug of affected) {
      if (event.tipo === 'MOD') {
        modernizations.push({ ug, inicio: event.inicio, termino: event.termino });
        if (event.termino.slice(0, 7) >= firstFuture) {
          reconciliations.push(allocateModernization(event, ug, history, schedule.get(ug), lastReal));
        }
      } else if (event.termino.slice(0, 7) >= firstFuture) {
        spreadIntervention(event, schedule.get(ug));
      }
    }
  }
  for (const [key, edit] of Object.entries(manual)) {
    const [month, ug] = key.split('|');
    const slot = schedule.get(Number(ug))?.get(month);
    if (slot && (edit === null || typeof edit === 'object')) applyManualHours(slot, edit);
  }

  const gsuEvents = sager.filter((event) => event.hdf > 0 && event.inicio
    && event.inicio.slice(0, 7) >= firstReal && event.inicio.slice(0, 7) <= lastReal
    && /\bGSU\b|TRANSFORMADOR(?:ES)?\s+ELEVADOR/i.test(plantKey(event.equipamento)));
  for (const [index, unit] of units.entries()) {
    unit.schedule = [...schedule.get(unit.ug).values()];
    unit.index = index;
  }
  return { units, history, months, lastReal, firstReal, reconciliations, modernizations, usesHistoricalHdp, gsuEvents };
}
