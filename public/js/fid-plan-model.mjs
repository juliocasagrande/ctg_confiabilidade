/**
 * Modelo de consolidação do Plano Oficial, dos cenários e do horímetro das UGs.
 * - Suporta carregamento por Polo (Jupiá, Ilha Solteira, Chavantes e Capivara) ou multi-UHE.
 * - Permite combinar Plano Oficial e Cenários Simulados por usina.
 * - Consolida Horímetro (CHT), HDP mensal, HDF mensal (+ memória TEIFa * HP),
 *   Projeção do ID (60m), Projeção do FID e Tempo para FID = 1 (em meses).
 */

import {
  mesDe,
  moverMes,
  horasMes,
  indicadores,
  referenciaNoMes,
  projetar,
  getProjectionUnits,
  construirEdicoesPlano,
  calcularMargemJanela
} from './fid-engine.mjs?v=20261215-1';
import {
  findUsinaInData,
  getUgsForCeg,
  normalizeScenario,
  buildScenarioMergedEditions,
  buildOfficialBaselineScenario
} from './fid-scenario-model.mjs?v=20261204-5';
import { buildMonthlyFlowEventsIndex } from './fid-flow-tooltip.mjs?v=20261204-5';

export const HORAS_POR_MES_MEDIO = 730.5;
export const DEFAULT_MIN_HDF_HOURS = 48;
export const MIN_AVAILABILITY_HDP_STEP_HOURS = 48;
export const AVAILABILITY_TARGETS = Object.freeze([
  { level: 120, steps: 0 },
  { level: 100, steps: 1 },
  { level: 80, steps: 2 }
]);

/** Exibe horas do plano com uma casa, usando a precisão de seis casas do motor ONS. */
export function roundAvailabilityHours(hours) {
  return Math.round(Math.round(hours * 1e6) / 1e5) / 10;
}
export const PLAN_POLOS = Object.freeze([
  'Polo Jupiá',
  'Polo Ilha Solteira',
  'Polo Chavantes',
  'Polo Capivara'
]);

const MONTH_LABELS = Object.freeze([
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
]);

export { MONTH_LABELS };

export function isLeapYear(year) {
  const y = Number(year);
  return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

export function daysInYear(year) {
  return isLeapYear(year) ? 366 : 365;
}

/** Normaliza nomes de polos vindos do SQL ('Chavantes') ou ONS ('Polo Chavantes'). */
export function normalizePoloName(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const clean = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^POLO\s+/i, '')
    .trim()
    .toUpperCase();
  if (clean === 'JUPIA') return 'Polo Jupiá';
  if (clean === 'ILHA SOLTEIRA') return 'Polo Ilha Solteira';
  if (clean === 'CHAVANTES') return 'Polo Chavantes';
  if (clean === 'CAPIVARA') return 'Polo Capivara';
  return /^polo\s+/i.test(text) ? text : `Polo ${text}`;
}

export function shortPoloLabel(poloName) {
  const normalized = normalizePoloName(poloName);
  return normalized.replace(/^Polo\s+/i, '');
}

/** Calcula diferença em meses (target - base), retornando inteiro (pode ser <= 0). */
export function diffMonths(baseMonth, targetMonth) {
  const [y0, m0] = mesDe(baseMonth).split('-').map(Number);
  const [y1, m1] = mesDe(targetMonth).split('-').map(Number);
  return (y1 - y0) * 12 + (m1 - m0);
}

/** Retorna as usinas ONS pertencentes ao polo informado. */
export function getPlantsByPolo(dados, poloName) {
  const target = normalizePoloName(poloName);
  if (!target) return [];
  return (dados?.usinas || []).filter((u) => normalizePoloName(u.polo) === target);
}

/** Lista os polos disponíveis respeitando o catálogo carregado (priorizando os 4 polos principais). */
export function getPolosCatalog(dados) {
  const usinas = dados?.usinas || [];
  const grouped = new Map();
  for (const polo of PLAN_POLOS) {
    grouped.set(polo, []);
  }
  for (const u of usinas) {
    const p = normalizePoloName(u.polo);
    if (!p) continue;
    if (!grouped.has(p)) grouped.set(p, []);
    grouped.get(p).push(u);
  }
  return [...grouped.entries()]
    .filter(([, list]) => list.length > 0)
    .map(([polo, list]) => ({
      polo,
      label: shortPoloLabel(polo),
      usinas: list,
      cegs: list.map((u) => u.cod_ceg)
    }));
}

/** Resolve ID de referência em % para o modo oficial ('mme2022' ou 'faixa2028'). */
export function resolveOfficialIdRefPct(dados, usina, idRefMode = 'mme2022') {
  if (!usina) return 95;
  if (idRefMode === 'faixa2028') {
    const faixaInfo = (dados?.projecao_faixas || []).find((f) => Number(f.faixa) === Number(usina.faixa));
    const pct2028 = Number(faixaInfo?.id_proj_2028_pct);
    if (Number.isFinite(pct2028) && pct2028 > 0 && pct2028 <= 100) {
      return Number(pct2028.toFixed(4));
    }
  }
  const base = Number(usina.id_referencia);
  return Number.isFinite(base) && base > 0 ? Number((base * 100).toFixed(4)) : 95;
}

function getPotMediaForCeg(dados, codCeg) {
  const base = dados?.mes_base;
  const fromHoras = (dados?.horas || []).filter(
    (h) => h && h.cod_ceg === codCeg && (!base || mesDe(h.data) === base)
  );
  if (fromHoras.length) {
    const total = fromHoras.reduce((acc, h) => acc + (Number(h.potencia_ug_mw) || 0), 0);
    return { potMedia: total / fromHoras.length, numUgs: fromHoras.length };
  }
  const ugs = getUgsForCeg(dados, codCeg);
  if (ugs.length) {
    const total = ugs.reduce((acc, g) => acc + (Number(g.potencia_mw) || 0), 0);
    return { potMedia: total / ugs.length, numUgs: ugs.length };
  }
  return { potMedia: 0, numUgs: 0 };
}

const historicalIndexes = new WeakMap();

function historicalIndex(dados) {
  if (!dados) return { monthlyByPlant: new Map(), powerByPlant: new Map() };
  const { mensal, horas, ugs, mes_base: base } = dados;
  const cached = historicalIndexes.get(dados);
  if (cached && cached.mensal === mensal && cached.horas === horas && cached.ugs === ugs && cached.base === base) {
    return cached;
  }
  const monthlyByPlant = new Map();
  for (const row of mensal || []) {
    if (!row) continue;
    let entries = monthlyByPlant.get(row.cod_ceg);
    if (!entries) {
      entries = [];
      monthlyByPlant.set(row.cod_ceg, entries);
    }
    entries.push({ ym: mesDe(row.mes), row });
  }
  const index = { mensal, horas, ugs, base, monthlyByPlant, powerByPlant: new Map() };
  historicalIndexes.set(dados, index);
  return index;
}

/**
 * Calcula métricas da janela móvel de 60 meses para um mês histórico (<= mes_base)
 * a partir da série mensal consolidada da ONS.
 */
export function computeHistoricalWindowMetrics(dados, codCeg, targetMonth, idRefOverride = null, periodosReferencia = []) {
  const usina = findUsinaInData(dados, { codCeg });
  const target = mesDe(targetMonth);
  const start = moverMes(target, -59);
  const baseIdRef = idRefOverride != null && Number(idRefOverride) > 0
    ? Number(idRefOverride)
    : Number(usina?.id_referencia || 0.95);

  let ref = baseIdRef;
  for (const p of periodosReferencia || []) {
    if (p.inicio <= target) ref = Number(p.idRefPct) / 100;
  }

  let validos = 0;
  let NF = 0;
  let DF = 0;
  let NP = 0;
  let DP = 0;
  const { monthlyByPlant, powerByPlant } = historicalIndex(dados);
  for (const { ym, row: m } of monthlyByPlant.get(codCeg) || []) {
    if (ym < start || ym > target) continue;
    if (m.mes_valido) validos += 1;
    NF += Number(m.numerador_teifa) || 0;
    DF += Number(m.denominador_teifa) || 0;
    NP += Number(m.numerador_teip) || 0;
    DP += Number(m.denominador_teip) || 0;
  }

  const janelaValida = validos === 60;
  const ind = indicadores(NF, DF, NP, DP, ref, janelaValida);
  if (!powerByPlant.has(codCeg)) powerByPlant.set(codCeg, getPotMediaForCeg(dados, codCeg).potMedia);
  const margem = calcularMargemJanela(NF, DF, NP, DP, ref, powerByPlant.get(codCeg), janelaValida);
  const margemHoras = margem ? margem.margem_horas_hdp_ug_media : null;

  return {
    mes: target,
    isHistorical: true,
    meses_validos: validos,
    id_referencia: ref,
    ...ind,
    margem_horas_hdp_ug_media: margemHoras,
    tempo_fid1_meses: margemHoras !== null ? margemHoras / HORAS_POR_MES_MEDIO : null
  };
}

/** Retorna a TEIFa consolidada (janela 60 meses) vigente na competência base do dataset ONS. */
export function computeConsolidatedTeifaAtBase(dados, codCeg, mesBase = dados?.mes_base) {
  const base = mesDe(mesBase || dados?.mes_base || new Date().toISOString().slice(0, 7));
  const metrics = computeHistoricalWindowMetrics(dados, codCeg, base);
  if (metrics.teifa !== null) {
    return { mes: base, teifa: metrics.teifa };
  }
  const latestValid = (dados?.mensal || [])
    .filter((m) => m && m.cod_ceg === codCeg && m.mes_valido && mesDe(m.mes) <= base)
    .sort((a, b) => mesDe(b.mes).localeCompare(mesDe(a.mes)))[0];
  if (!latestValid) return { mes: base, teifa: null };
  const fallbackMetrics = computeHistoricalWindowMetrics(dados, codCeg, mesDe(latestValid.mes));
  return { mes: mesDe(latestValid.mes), teifa: fallbackMetrics.teifa };
}

/**
 * Memória de cálculo do HDF anual conforme item 2.2.x.3 do relatório:
 *   HDF = TEIFa * HP, onde HP = dias_do_ano * 24 * N_UGs, com piso mínimo de 48 h/ano.
 */
export function computeAnnualHdfReference(dados, codCeg, year, {
  minHours = DEFAULT_MIN_HDF_HOURS,
  teifaOverride = null
} = {}) {
  const y = Number(year);
  const days = daysInYear(y);
  const { numUgs } = getPotMediaForCeg(dados, codCeg);
  const hpAno = days * 24 * numUgs;
  const baseTeifa = teifaOverride !== null && teifaOverride !== undefined
    ? { mes: dados?.mes_base || '', teifa: Number(teifaOverride) }
    : computeConsolidatedTeifaAtBase(dados, codCeg, dados?.mes_base);
  const teifa = baseTeifa.teifa;
  const hdfCalculado = teifa !== null && Number.isFinite(teifa) ? teifa * hpAno : 0;
  const floor = Math.max(0, Number(minHours) || 0);
  const hdfAjustado = numUgs > 0 ? Math.max(floor, hdfCalculado) : 0;

  return {
    cod_ceg: codCeg,
    year: y,
    daysInYear: days,
    numUgs,
    hpAno,
    teifa,
    teifaMes: baseTeifa.mes,
    hdfCalculado,
    hdfAjustado,
    minHours: floor,
    appliedFloor: numUgs > 0 && hdfCalculado < floor
  };
}

/**
 * Injeta a reserva mensal de HDF (derivada de TEIFa * HP com piso 48 h/ano) nas edições futuras
 * quando o cenário ainda não possuir HDF/HEDF explícito.
 */
export function applyHdfReserveToEditions(dados, codCeg, edicoes = {}, horizonte = 24, {
  minHours = DEFAULT_MIN_HDF_HOURS,
  preserveExplicitHdf = true
} = {}) {
  const hasExplicitHdf = Object.values(edicoes || {}).some(
    (slot) => slot && ((Number(slot.HDF) || 0) > 0 || (Number(slot.HEDF) || 0) > 0)
  );
  if (preserveExplicitHdf && hasExplicitHdf) {
    return { edicoes, usedReserve: false, reason: 'explicit_hdf_present', reserveByMonth: {} };
  }

  const base = dados?.mes_base;
  if (!base) return { edicoes, usedReserve: false, reason: 'missing_base', reserveByMonth: {} };

  const baseHoursUgs = (dados?.horas || [])
    .filter((h) => h && h.cod_ceg === codCeg && mesDe(h.data) === base)
    .map((h) => Number(h.ug));
  const ugNums = baseHoursUgs.length
    ? [...new Set(baseHoursUgs)].sort((a, b) => a - b)
    : getUgsForCeg(dados, codCeg).map((g) => Number(g.ug));

  if (!ugNums.length) {
    return { edicoes, usedReserve: false, reason: 'no_ugs', reserveByMonth: {} };
  }

  const cloned = {};
  for (const [k, slot] of Object.entries(edicoes || {})) {
    cloned[k] = slot ? { ...slot } : {};
  }

  const reserveByMonth = {};
  const annualRefCache = new Map();
  for (let i = 1; i <= horizonte; i += 1) {
    const mes = moverMes(base, i);
    const y = Number(mes.slice(0, 4));
    let annualRef = annualRefCache.get(y);
    if (!annualRef) {
      annualRef = computeAnnualHdfReference(dados, codCeg, y, { minHours });
      annualRefCache.set(y, annualRef);
    }
    if (annualRef.hdfAjustado <= 0) continue;

    const hp = horasMes(mes);
    const monthlyPlantHdf = annualRef.hdfAjustado * (hp / (annualRef.daysInYear * 24));
    const perUgTarget = monthlyPlantHdf / ugNums.length;

    for (const ugNum of ugNums) {
      const key = `${mes}|${ugNum}`;
      const slot = cloned[key] || {};
      const otherUsed = (Number(slot.HDP) || 0)
        + (Number(slot.HEDP) || 0)
        + (Number(slot.HEDF) || 0)
        + (Number(slot.HRD) || 0)
        + (Number(slot.HDCE) || 0);
      const maxAllowed = Math.max(0, hp - otherUsed);
      const applied = Number(Math.min(maxAllowed, perUgTarget).toFixed(6));
      if (applied > 0) {
        slot.HDF = applied;
        cloned[key] = slot;
        reserveByMonth[mes] = Number(((reserveByMonth[mes] || 0) + applied).toFixed(6));
      }
    }
  }

  return { edicoes: cloned, usedReserve: true, reason: 'applied', reserveByMonth };
}

/** Consolida horas realizadas por mês e UG no ano selecionado a partir de `dados.horas`. */
function collectHistoricalUnitHoursForYear(dados, codCeg, year) {
  const prefix = `${year}-`;
  const byMonthUnit = new Map();
  for (const h of (dados?.horas || [])) {
    if (!h || h.cod_ceg !== codCeg) continue;
    const mes = mesDe(h.data);
    if (!mes.startsWith(prefix)) continue;
    if (dados.mes_base && mes > dados.mes_base) continue;
    const ug = Number(h.ug);
    byMonthUnit.set(`${mes}|${ug}`, {
      HDP: (Number(h.HDP) || 0) + (Number(h.HEDP) || 0),
      HDF: (Number(h.HDF) || 0) + (Number(h.HEDF) || 0),
      EXPURGO: (Number(h.HRD) || 0) + (Number(h.HDCE) || 0)
    });
  }
  return byMonthUnit;
}

/**
 * Monta a série mensal de Entrada/Saída na janela móvel de 60 meses (h·UG) e saldo acumulado para FID = 1.
 * Espelha a lógica de `buildMonthlyFlowSeries` do Simulador FID, estendendo-a opcionalmente para o ano selecionado.
 */
export function buildPlantFlowSeries(dados, codCeg, proj, {
  selectedYear = null,
  idRef = null,
  periodosReferencia = [],
  includeHistoricalYear = true,
  eventsByMonth = null
} = {}) {
  const horasPorMes = new Map();
  const addMes = (mes, prog, forc) => {
    const prev = horasPorMes.get(mes) || { prog: 0, forc: 0, total: 0 };
    prev.prog += prog;
    prev.forc += forc;
    prev.total = prev.prog + prev.forc;
    horasPorMes.set(mes, prev);
  };

  const base = mesDe(dados.mes_base);
  for (const h of (dados?.horas || [])) {
    if (!h || h.cod_ceg !== codCeg) continue;
    const m = mesDe(h.data);
    if (m > base) continue;
    addMes(m, (Number(h.HDP) || 0) + (Number(h.HEDP) || 0), (Number(h.HDF) || 0) + (Number(h.HEDF) || 0));
  }
  for (const item of (proj?.plano || [])) {
    addMes(
      mesDe(item.mes),
      (Number(item.HDP) || 0) + (Number(item.HEDP) || 0),
      (Number(item.HDF) || 0) + (Number(item.HEDF) || 0)
    );
  }

  const timeline = [];
  if (includeHistoricalYear && selectedYear && `${selectedYear}-01` <= base) {
    for (let mIdx = 0; mIdx < 12; mIdx += 1) {
      const ym = `${selectedYear}-${String(mIdx + 1).padStart(2, '0')}`;
      if (ym > base) break;
      const hist = computeHistoricalWindowMetrics(dados, codCeg, ym, idRef, periodosReferencia);
      timeline.push({
        mes: ym,
        mes_excluido: moverMes(ym, -60),
        isHistorical: true,
        teifa: hist.teifa,
        teip: hist.teip,
        id_verificado: hist.id_verificado,
        fid_bruto: hist.fid_bruto,
        margem_horas_hdp_ug_media: hist.margem_horas_hdp_ug_media
      });
    }
  }
  for (const r of (proj?.resultados || [])) {
    timeline.push({
      mes: mesDe(r.mes),
      mes_excluido: mesDe(r.mes_excluido || moverMes(r.mes, -60)),
      isHistorical: false,
      teifa: r.teifa,
      teip: r.teip,
      id_verificado: r.id_verificado,
      fid_bruto: r.fid_bruto,
      margem_horas_hdp_ug_media: r.margem_horas_hdp_ug_media
    });
  }

  return timeline.map((r) => {
    const mesEntrando = mesDe(r.mes);
    const mesSaindo = mesDe(r.mes_excluido || moverMes(r.mes, -60));
    const ent = horasPorMes.get(mesEntrando) || { prog: 0, forc: 0, total: 0 };
    const sai = horasPorMes.get(mesSaindo) || { prog: 0, forc: 0, total: 0 };
    const saindoTotal = Number(sai.total.toFixed(6));
    const entrandoTotal = Number(ent.total.toFixed(6));
    const saldoAcumulado = Number.isFinite(r.margem_horas_hdp_ug_media)
      ? Number(r.margem_horas_hdp_ug_media.toFixed(6))
      : null;
    return {
      mes: mesEntrando,
      mesSaindo,
      isHistorical: Boolean(r.isHistorical),
      saindoTotal,
      saindoProg: Number(sai.prog.toFixed(6)),
      saindoForc: Number(sai.forc.toFixed(6)),
      entrandoTotal,
      entrandoNeg: Number((-entrandoTotal).toFixed(6)),
      entrandoProg: Number(ent.prog.toFixed(6)),
      entrandoForc: Number(ent.forc.toFixed(6)),
      saldoMensal: Number((sai.total - ent.total).toFixed(6)),
      saldoAcumulado,
      saldoAcumuladoDias: Number.isFinite(r.margem_horas_hdp_ug_media)
        ? Number((r.margem_horas_hdp_ug_media / 24).toFixed(6))
        : null,
      fidBruto: r.fid_bruto,
      teifa: r.teifa,
      teip: r.teip,
      id_verificado: r.id_verificado,
      leavingEvents: eventsByMonth?.get(mesSaindo) || [],
      enteringEvents: eventsByMonth?.get(mesEntrando) || []
    };
  });
}

/** Calcula ID e FID em janela móvel de 60 meses por UG para os 12 meses do ano selecionado. */
export function computeUnitMonthlyMetrics(dados, codCeg, year, projPlano = [], idRef = null, periodosReferencia = []) {
  const base = mesDe(dados?.mes_base);
  const ugs = getUgsForCeg(dados, codCeg);
  const byUnitMonth = new Map();

  const recordCell = (ug, mes, src) => {
    const p = Number(src.potencia_ug_mw) || 1;
    const hp = Number(src.HP) > 0 ? Number(src.HP) : horasMes(mes);
    const hdp = Number(src.HDP) || 0;
    const hdf = Number(src.HDF) || 0;
    const hedp = Number(src.HEDP) || 0;
    const hedf = Number(src.HEDF) || 0;
    const hrd = Number(src.HRD) || 0;
    const hdce = Number(src.HDCE) || 0;
    const hs = src.HS !== undefined && src.HS !== null && Number.isFinite(Number(src.HS))
      ? Number(src.HS)
      : Math.max(0, hp - (hdp + hdf + hedp + hedf + hrd + hdce));
    let uMap = byUnitMonth.get(ug);
    if (!uMap) {
      uMap = new Map();
      byUnitMonth.set(ug, uMap);
    }
    uMap.set(mes, {
      nf: p * (hdf + hedf),
      df: p * (hdf + hedf + hs + hdce + hrd),
      np: p * (hdp + hedp),
      dp: p * hp
    });
  };

  for (const h of (dados?.horas || [])) {
    if (!h || h.cod_ceg !== codCeg) continue;
    const mes = mesDe(h.data);
    if (!mes || (base && mes > base)) continue;
    recordCell(Number(h.ug), mes, h);
  }
  for (const cell of (projPlano || [])) {
    if (!cell || !cell.mes || (base && cell.mes <= base)) continue;
    recordCell(Number(cell.ug), cell.mes, cell);
  }

  return ugs.map((ugObj) => {
    const ugNum = Number(ugObj.ug);
    const unitName = ugObj.unitName || `UG${String(ugNum).padStart(2, '0')}`;
    const uMap = byUnitMonth.get(ugNum);
    const idMonths = Array(12).fill(null);
    const fidMonths = Array(12).fill(null);

    if (uMap) {
      for (let mIdx = 0; mIdx < 12; mIdx += 1) {
        const ym = `${year}-${String(mIdx + 1).padStart(2, '0')}`;
        const start = moverMes(ym, -59);
        let nf = 0;
        let df = 0;
        let np = 0;
        let dp = 0;
        let count = 0;
        for (const [m, vals] of uMap.entries()) {
          if (m >= start && m <= ym) {
            nf += vals.nf;
            df += vals.df;
            np += vals.np;
            dp += vals.dp;
            count += 1;
          }
        }
        if (count > 0 && df > 0 && dp > 0) {
          const refMes = referenciaNoMes(ym, idRef, periodosReferencia);
          const ind = indicadores(nf, df, np, dp, refMes, true);
          idMonths[mIdx] = ind.id_verificado;
          fidMonths[mIdx] = ind.fid_bruto;
        }
      }
    }

    return { ug: ugNum, unitName, idMonths, fidMonths };
  });
}

/**
 * Avalia uma única UHE para o ano selecionado, combinando:
 * - Fonte oficial ou cenário simulado escolhido
 * - Quadro HDP mensal (UHE + UGs)
 * - Quadro HDF mensal (UHE + UGs) + memória de cálculo TEIFa * HP
 * - Quadro Projeção ID (60 meses) e FID para o ano selecionado
 * - Série "Tempo para FID = 1" (em meses), "TEIFa & TEIP" e "Entrada / Saída (60m)"
 */
export function evaluatePlanPlant(dados, {
  codCeg,
  scenario = null,
  year,
  chartEndYear = 2032,
  hdfMode = 'teifa_reserve',
  aplicarExpurgosOfficial = true,
  idRefModeOfficial = 'mme2022',
  minHdfHours = DEFAULT_MIN_HDF_HOURS
} = {}) {
  const usina = findUsinaInData(dados, { codCeg });
  if (!usina) {
    throw new Error(`Usina não encontrada (${codCeg}).`);
  }

  const base = mesDe(dados.mes_base);
  const selectedYear = Number(year) || Number(base.slice(0, 4));
  const maxChartYear = Math.max(selectedYear, Number(chartEndYear) || selectedYear);

  const activeScenario = scenario
    ? normalizeScenario(scenario, dados)
    : buildOfficialBaselineScenario(dados, codCeg, 24, {
        idRefPct: resolveOfficialIdRefPct(dados, usina, idRefModeOfficial),
        aplicarExpurgos: aplicarExpurgosOfficial
      });

  const targetEndMonth = `${maxChartYear}-12`;
  const neededFromBase = Math.max(1, diffMonths(base, targetEndMonth));
  const horizonteEval = Math.min(264, Math.max(neededFromBase, Number(activeScenario.horizonte_meses) || 24));

  const mergedInfo = buildScenarioMergedEditions(dados, activeScenario, { horizonteOverride: horizonteEval });
  let finalEditions = mergedInfo.merged;
  let usedHdfReserve = false;
  let reserveByMonth = {};

  if (hdfMode === 'teifa_reserve') {
    const reserveRes = applyHdfReserveToEditions(dados, codCeg, finalEditions, horizonteEval, {
      minHours: minHdfHours,
      preserveExplicitHdf: true
    });
    finalEditions = reserveRes.edicoes;
    usedHdfReserve = reserveRes.usedReserve;
    reserveByMonth = reserveRes.reserveByMonth || {};
  }

  const proj = projetar(
    dados,
    codCeg,
    horizonteEval,
    finalEditions,
    Number(activeScenario.idRefPct) / 100,
    undefined,
    activeScenario.periodosReferencia || []
  );

  const projByMonth = new Map(proj.resultados.map((r) => [r.mes, r]));
  const projUnitCells = new Map();
  for (const cell of proj.plano) {
    projUnitCells.set(`${cell.mes}|${cell.ug}`, cell);
  }
  const historicalHoursMap = collectHistoricalUnitHoursForYear(dados, codCeg, selectedYear);

  const ugs = getUgsForCeg(dados, codCeg);
  const hdpUnits = [];
  const hdfUnits = [];
  const hdpPlantMonths = Array(12).fill(0);
  const hdpExpurgoMonths = Array(12).fill(0);
  const hdfPlantMonths = Array(12).fill(0);

  for (const ugObj of ugs) {
    const ugNum = Number(ugObj.ug);
    const unitName = ugObj.unitName || `UG${String(ugNum).padStart(2, '0')}`;
    const hdpArr = Array(12).fill(0);
    const hdpExpArr = Array(12).fill(0);
    const hdfArr = Array(12).fill(0);

    for (let mIdx = 0; mIdx < 12; mIdx += 1) {
      const ym = `${selectedYear}-${String(mIdx + 1).padStart(2, '0')}`;
      if (ym <= base) {
        const histCell = historicalHoursMap.get(`${ym}|${ugNum}`);
        if (histCell) {
          hdpArr[mIdx] = histCell.HDP;
          hdpExpArr[mIdx] = histCell.EXPURGO;
          hdfArr[mIdx] = histCell.HDF;
        }
      } else {
        const cell = projUnitCells.get(`${ym}|${ugNum}`);
        if (cell) {
          hdpArr[mIdx] = (Number(cell.HDP) || 0) + (Number(cell.HEDP) || 0);
          hdpExpArr[mIdx] = (Number(cell.HRD) || 0) + (Number(cell.HDCE) || 0);
          hdfArr[mIdx] = (Number(cell.HDF) || 0) + (Number(cell.HEDF) || 0);
        }
      }
      hdpPlantMonths[mIdx] += hdpArr[mIdx];
      hdpExpurgoMonths[mIdx] += hdpExpArr[mIdx];
      hdfPlantMonths[mIdx] += hdfArr[mIdx];
    }

    hdpUnits.push({
      ug: ugNum,
      unitName,
      months: hdpArr,
      total: hdpArr.reduce((a, b) => a + b, 0),
      expurgoMonths: hdpExpArr,
      expurgoTotal: hdpExpArr.reduce((a, b) => a + b, 0)
    });
    hdfUnits.push({
      ug: ugNum,
      unitName,
      months: hdfArr,
      total: hdfArr.reduce((a, b) => a + b, 0)
    });
  }

  const monthlyMetrics = [];
  for (let mIdx = 0; mIdx < 12; mIdx += 1) {
    const ym = `${selectedYear}-${String(mIdx + 1).padStart(2, '0')}`;
    let row;
    if (ym <= base) {
      row = computeHistoricalWindowMetrics(
        dados,
        codCeg,
        ym,
        Number(activeScenario.idRefPct) / 100,
        activeScenario.periodosReferencia || []
      );
    } else {
      const pRow = projByMonth.get(ym);
      const margemHoras = pRow?.margem_horas_hdp_ug_media ?? null;
      row = {
        mes: ym,
        isHistorical: false,
        meses_validos: pRow?.meses_validos ?? 0,
        id_referencia: pRow?.id_referencia ?? Number(activeScenario.idRefPct) / 100,
        teifa: pRow?.teifa ?? null,
        teip: pRow?.teip ?? null,
        id_verificado: pRow?.id_verificado ?? null,
        fid_bruto: pRow?.fid_bruto ?? null,
        fid_mra: pRow?.fid_mra ?? null,
        margem_horas_hdp_ug_media: margemHoras,
        tempo_fid1_meses: margemHoras !== null ? margemHoras / HORAS_POR_MES_MEDIO : null
      };
    }
    monthlyMetrics.push({ ...row, monthIndex: mIdx });
  }

  const startDecYear = Math.min(2024, selectedYear, Number(base.slice(0, 4)) - 1);
  const decemberSeries = [];
  for (let y = startDecYear; y <= maxChartYear; y += 1) {
    const ym = `${y}-12`;
    let point;
    if (ym <= base) {
      point = computeHistoricalWindowMetrics(
        dados,
        codCeg,
        ym,
        Number(activeScenario.idRefPct) / 100,
        activeScenario.periodosReferencia || []
      );
    } else {
      const pRow = projByMonth.get(ym);
      const margemHoras = pRow?.margem_horas_hdp_ug_media ?? null;
      point = {
        mes: ym,
        isHistorical: false,
        id_verificado: pRow?.id_verificado ?? null,
        fid_bruto: pRow?.fid_bruto ?? null,
        tempo_fid1_meses: margemHoras !== null ? margemHoras / HORAS_POR_MES_MEDIO : null
      };
    }
    decemberSeries.push({
      year: y,
      mes: ym,
      label: `Dez/${String(y).slice(-2)}`,
      isHistorical: point.isHistorical,
      id_verificado: point.id_verificado,
      fid_bruto: point.fid_bruto,
      tempo_fid1_meses: point.tempo_fid1_meses
    });
  }

  const hdfReference = computeAnnualHdfReference(dados, codCeg, selectedYear, { minHours: minHdfHours });
  const eventsByMonth = buildMonthlyFlowEventsIndex({
    dados,
    codCeg,
    horizonte: horizonteEval,
    proj,
    incluirPlano: activeScenario.incluirPlano,
    aplicarExpurgos: activeScenario.aplicarExpurgos,
    mppExclusoes: activeScenario.mppExclusoes,
    oficialExclusoes: activeScenario.oficialExclusoes,
    eventosSimulados: activeScenario.eventos,
    edicoesManuais: activeScenario.edicoesManuais,
    usedHdfReserve,
    hdfReserveHoursByMonth: reserveByMonth
  });
  const flowSeries = buildPlantFlowSeries(dados, codCeg, proj, {
    selectedYear,
    idRef: Number(activeScenario.idRefPct) / 100,
    periodosReferencia: activeScenario.periodosReferencia || [],
    includeHistoricalYear: true,
    eventsByMonth
  });
  const projectedSeries = flowSeries.map((f) => ({
    mes: f.mes,
    isHistorical: f.isHistorical,
    teifa: f.teifa,
    teip: f.teip,
    id_verificado: f.id_verificado,
    fid_bruto: f.fidBruto,
    margem_horas_hdp_ug_media: f.saldoAcumulado,
    tempo_fid1_meses: f.saldoAcumulado !== null ? f.saldoAcumulado / HORAS_POR_MES_MEDIO : null
  }));

  const unitMetrics = computeUnitMonthlyMetrics(
    dados,
    codCeg,
    selectedYear,
    proj.plano,
    Number(activeScenario.idRefPct) / 100,
    activeScenario.periodosReferencia || []
  );

  return {
    cod_ceg: codCeg,
    usina: usina.usina,
    sigla: usina.sigla,
    polo: normalizePoloName(usina.polo),
    plantId: usina.plantId,
    year: selectedYear,
    sourceLabel: activeScenario.isOfficialBaseline ? 'Plano Oficial' : activeScenario.nome,
    isOfficialBaseline: Boolean(activeScenario.isOfficialBaseline),
    scenarioId: activeScenario.isOfficialBaseline ? null : activeScenario.id,
    avisos: mergedInfo.avisos,
    hdpTable: {
      cod_ceg: codCeg,
      usina: usina.usina,
      sigla: usina.sigla,
      polo: normalizePoloName(usina.polo),
      year: selectedYear,
      months: hdpPlantMonths,
      total: hdpPlantMonths.reduce((a, b) => a + b, 0),
      expurgoMonths: hdpExpurgoMonths,
      expurgoTotal: hdpExpurgoMonths.reduce((a, b) => a + b, 0),
      units: hdpUnits
    },
    hdfTable: {
      cod_ceg: codCeg,
      usina: usina.usina,
      sigla: usina.sigla,
      polo: normalizePoloName(usina.polo),
      year: selectedYear,
      months: hdfPlantMonths,
      total: hdfPlantMonths.reduce((a, b) => a + b, 0),
      units: hdfUnits,
      reference: hdfReference,
      usedReserve: usedHdfReserve
    },
    monthlyMetrics,
    unitMetrics,
    decemberSeries,
    projectedSeries,
    flowSeries
  };
}

function remainingHdpHours(month, slot = {}) {
  const used = (slot.HDP || 0) + (slot.HDF || 0) + (slot.HEDP || 0)
    + (slot.HEDF || 0) + (slot.HRD || 0) + (slot.HDCE || 0);
  return Math.max(0, horasMes(month) - used);
}

/** Usa primeiro as HDPs projetadas. Se o acréscimo anual não couber nelas, distribui o saldo pelas horas disponíveis do ano. */
function applyAvailabilityHdpExtra(adjusted, slots, hours, firstMonth, december, units) {
  const projectingUnits = new Set(units.map(({ ug }) => String(ug)));
  const eligible = slots.filter(([key]) => key.slice(0, 7) >= firstMonth && projectingUnits.has(key.slice(8)));
  const eligibleHdp = eligible.reduce((sum, [, slot]) => sum + slot.HDP, 0);
  let added = 0;
  for (const [key, slot] of eligible) {
    const extra = Math.min(hours * slot.HDP / eligibleHdp, remainingHdpHours(key, slot));
    if (extra > 0) adjusted[key] = { ...slot, HDP: slot.HDP + extra };
    added += extra;
  }

  const shortage = hours - added;
  if (shortage <= 1e-7) return added;
  const available = [];
  let capacity = 0;
  for (let month = firstMonth; month <= december; month = moverMes(month, 1)) {
    for (const { ug } of units) {
      const key = `${month}|${ug}`;
      const remaining = remainingHdpHours(month, adjusted[key]);
      if (remaining <= 0) continue;
      available.push({ key, remaining });
      capacity += remaining;
    }
  }
  const fraction = capacity > 0 ? Math.min(1, shortage / capacity) : 0;
  for (const { key, remaining } of available) {
    const slot = adjusted[key] || {};
    adjusted[key] = { ...slot, HDP: (slot.HDP || 0) + remaining * fraction };
  }
  return added + Math.min(shortage, capacity);
}

/** Metas anuais em horas e em ID/FID, calculadas sobre as mesmas edições do plano oficial. */
export function evaluateAvailabilityTargets(dados, {
  codCeg,
  year,
  chartStartYear,
  chartEndYear = year,
  hdfMode,
  aplicarExpurgosOfficial = true
}) {
  const base = mesDe(dados.mes_base);
  const endYear = Math.max(year, chartEndYear);
  const baseYear = Number(base.slice(0, 4));
  const firstYear = Math.min(year, chartStartYear ?? Math.min(2024, baseYear - 1));
  const horizonte = Math.min(264, Math.max(24, diffMonths(base, `${endYear}-12`)));
  const usina = findUsinaInData(dados, { codCeg });
  const idRef = resolveOfficialIdRefPct(dados, usina) / 100;
  const firstJanuary = `${firstYear}-01`;
  const official = construirEdicoesPlano(dados, codCeg, horizonte, {
    aplicarExpurgos: aplicarExpurgosOfficial,
    inicioPlano: base < firstJanuary ? moverMes(base, 1) : firstJanuary,
    fimPlano: `${endYear}-12`
  });
  const editions = hdfMode === 'teifa_reserve'
    ? applyHdfReserveToEditions(dados, codCeg, official, horizonte).edicoes
    : official;

  const months = Array.from({ length: 12 }, (_, index) => moverMes(`${year}-01`, index));
  const decembers = Array.from({ length: endYear - firstYear + 1 }, (_, index) => `${firstYear + index}-12`);
  const allMonths = decembers.flatMap((dec) => {
    const y = dec.slice(0, 4);
    return Array.from({ length: 12 }, (_, index) => `${y}-${String(index + 1).padStart(2, '0')}`);
  });
  const yearIndex = year - firstYear;
  const annualPlan = decembers.map(() => ({ hdp: 0, hdf: 0 }));
  const slotsByYear = new Map();
  for (const [key, slot] of Object.entries(editions)) {
    const slotYear = Number(key.slice(0, 4));
    const planned = annualPlan[slotYear - firstYear];
    if (!planned) continue;
    if (slot.HDP > 0) {
      if (!slotsByYear.has(slotYear)) slotsByYear.set(slotYear, []);
      slotsByYear.get(slotYear).push([key, slot]);
    }
    planned.hdp += (slot.HDP || 0) + (slot.HEDP || 0);
    planned.hdf += (slot.HDF || 0) + (slot.HEDF || 0);
  }
  const historicalCache = new Map();
  const getHistoricalMetric = (month) => {
    if (!historicalCache.has(month)) {
      historicalCache.set(month, computeHistoricalWindowMetrics(dados, codCeg, month, idRef));
    }
    return historicalCache.get(month);
  };
  const historicalMetrics = new Map(months.filter((month) => year === baseYear && month <= base && base < `${year}-12`)
    .map((month) => [month, getHistoricalMetric(month)]));

  const targets = AVAILABILITY_TARGETS.map(({ level, steps }) => {
    const monthlyResults = new Map(historicalMetrics);
    const allMonthlyResults = new Map();
    const annualHours = [];
    const annualResults = decembers.map((december, index) => {
      const targetYear = firstYear + index;
      const priorDecember = `${targetYear - 1}-12`;
      const projectionBase = base < december ? base : priorDecember;
      const adjusted = steps === 0 ? editions : { ...editions };
      let extraHdp = 0;
      if (steps > 0) {
        const slots = slotsByYear.get(targetYear) || [];
        const hdpStep = Math.max(
          slots.reduce((sum, [, slot]) => sum + slot.HDP, 0) * 0.10,
          MIN_AVAILABILITY_HDP_STEP_HOURS
        );
        const january = `${targetYear}-01`;
        const firstMonth = projectionBase < january ? january : moverMes(projectionBase, 1);
        extraHdp = applyAvailabilityHdpExtra(adjusted, slots, steps * hdpStep,
          firstMonth, december, getProjectionUnits(dados, codCeg, projectionBase));
      }
      annualHours.push(annualPlan[index].hdp + annualPlan[index].hdf + extraHdp);
      const projectionMonths = diffMonths(projectionBase, december);
      if (projectionMonths > 264) return null;
      const { resultados } = projetar(dados, codCeg, projectionMonths, adjusted, idRef, projectionBase, [], {
        includePlano: false,
        includeMargemPorMes: false,
        includeMargemFinal: false
      });
      if (targetYear === baseYear && base < december) {
        for (let mIdx = 0; mIdx < 12; mIdx += 1) {
          const ym = `${targetYear}-${String(mIdx + 1).padStart(2, '0')}`;
          if (ym <= base) allMonthlyResults.set(ym, getHistoricalMetric(ym));
        }
      }
      const yearPrefix = `${targetYear}-`;
      for (const row of resultados.slice(-12)) {
        if (row.mes.startsWith(yearPrefix)) {
          allMonthlyResults.set(row.mes, row);
        }
      }
      if (targetYear < baseYear) {
        for (let mIdx = 0; mIdx < 12; mIdx += 1) {
          const ym = `${targetYear}-${String(mIdx + 1).padStart(2, '0')}`;
          if (ym <= base && allMonthlyResults.get(ym)?.id_verificado == null) {
            allMonthlyResults.set(ym, getHistoricalMetric(ym));
          }
        }
      }
      if (index === yearIndex) {
        for (const row of resultados.slice(-12)) monthlyResults.set(row.mes, row);
      }
      const last = resultados.at(-1);
      if (targetYear < baseYear && last?.id_verificado == null && december <= base) {
        return getHistoricalMetric(december);
      }
      return last;
    });
    return {
      level,
      annualHours,
      monthly: months.map((m) => monthlyResults.get(m)?.id_verificado ?? null),
      allMonthly: allMonths.map((m) => allMonthlyResults.get(m)?.id_verificado ?? null),
      annual: annualResults.map((row) => row?.id_verificado ?? null),
      fidMonthly: months.map((m) => monthlyResults.get(m)?.fid_bruto ?? null),
      fidAnnual: annualResults.map((row) => row?.fid_bruto ?? null)
    };
  });

  const { potMedia, numUgs } = getPotMediaForCeg(dados, codCeg);
  const weight = Number(usina.powerOns) || potMedia * numUgs;
  return { codCeg, plantId: usina.plantId, name: usina.usina, sigla: usina.sigla, weight, months, allMonths, decembers, annualPlan, targets };
}

export function evaluateAvailabilityTargetsForPlants(dados, plants, options) {
  const targets = [];
  for (const { cod_ceg: codCeg } of plants) {
    try {
      targets.push(evaluateAvailabilityTargets(dados, { ...options, codCeg }));
    } catch {
      // Sem dados de UGs para projetar as metas desta usina.
    }
  }
  return targets;
}

export function consolidateAvailabilityTargets(plants) {
  const { months, decembers } = plants[0];
  const allMonths = plants[0].allMonths || [];
  const average = (levelIndex, period, index) => {
    let total = 0;
    let weight = 0;
    for (const plant of plants) {
      const value = plant.targets[levelIndex][period]?.[index];
      if (!Number.isFinite(value) || plant.weight <= 0) continue;
      total += value * plant.weight;
      weight += plant.weight;
    }
    return weight ? total / weight : null;
  };
  return {
    codCeg: '',
    name: 'Consolidado da seleção',
    sigla: 'CTG Brasil',
    months,
    allMonths,
    decembers,
    annualPlan: decembers.map((_, index) => plants.reduce((total, plant) => ({
      hdp: total.hdp + plant.annualPlan[index].hdp,
      hdf: total.hdf + plant.annualPlan[index].hdf
    }), { hdp: 0, hdf: 0 })),
    targets: AVAILABILITY_TARGETS.map(({ level }, index) => ({
      level,
      annualHours: decembers.map((_, yearIndex) => plants.reduce(
        (total, plant) => total + plant.targets[index].annualHours[yearIndex], 0
      )),
      monthly: months.map((_, monthIndex) => average(index, 'monthly', monthIndex)),
      allMonthly: allMonths.map((_, monthIndex) => average(index, 'allMonthly', monthIndex)),
      annual: decembers.map((_, yearIndex) => average(index, 'annual', yearIndex)),
      fidMonthly: months.map((_, monthIndex) => average(index, 'fidMonthly', monthIndex)),
      fidAnnual: decembers.map((_, yearIndex) => average(index, 'fidAnnual', yearIndex))
    }))
  };
}

function classifyThreshold(value, limit) {
  if (value === null || value === undefined || !Number.isFinite(Number(value)) || !Number.isFinite(Number(limit)) || limit <= 0) {
    return 'normal';
  }
  const v = Number(value);
  if (v >= limit) return 'danger';
  if (v >= limit * 0.8) return 'warning';
  return 'normal';
}

const MS_PER_HOUR = 3600 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const HOURS_PER_YEAR = 8760;

function parseIsoDateUtcMs(iso) {
  if (!iso) return null;
  const s = String(iso).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function utcMsToIsoDate(ms) {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addHoursToIsoDate(iso, hours) {
  const baseMs = parseIsoDateUtcMs(iso);
  if (baseMs === null || !Number.isFinite(Number(hours))) return null;
  const clampedHours = Math.min(500000, Math.max(0, Number(hours)));
  return utcMsToIsoDate(baseMs + Math.round(clampedHours * MS_PER_HOUR));
}

function diffHoursNonNeg(startIso, endIso) {
  const startMs = parseIsoDateUtcMs(startIso);
  const endMs = parseIsoDateUtcMs(endIso);
  if (startMs === null || endMs === null) return null;
  return Math.max(0, (endMs - startMs) / MS_PER_HOUR);
}

function diffDaysSigned(fromIso, toIso) {
  const a = parseIsoDateUtcMs(fromIso);
  const b = parseIsoDateUtcMs(toIso);
  if (a === null || b === null) return null;
  return Math.round((b - a) / MS_PER_DAY);
}

function maxIsoDate(...dates) {
  let best = null;
  let bestMs = -Infinity;
  for (const d of dates) {
    const ms = parseIsoDateUtcMs(d);
    if (ms !== null && ms > bestMs) {
      bestMs = ms;
      best = String(d).slice(0, 10);
    }
  }
  return best;
}

/**
 * Monta as linhas do quadro "Contador de Horas Trabalhadas (CHT) das Unidades Geradoras"
 * (item 2.1 do relatório), incluindo UGs das UHEs selecionadas (e PCHs do polo quando aplicável)
 * e metadados de preparação PI para os fatores de utilização.
 *
 * Regra conceitual do ciclo MPP:
 * - O marco zero (t0) para MPP0, MPP1 e MPP2/MOD é a última MPP2 ou Modernização concluída.
 * - Horas desde MPP1 e MPP2/MOD consideram o fator de utilização efetivo (horas corridas × fator).
 * - Datas sugeridas (MPP0/MPP1/MPP2) são calculadas a partir do marco zero (MPP2/MOD),
 *   aplicando o fator de utilização para MPP1 e MPP2/MOD e calendário fixo para MPP0.
 */
/**
 * Consolida o catálogo unificado de usinas (UHEs ONS + PCHs do horímetro)
 * para seleção independente por usina, por polo e por UG na página Horímetro UGs.
 */
export function buildHorimetroPlantsCatalog(dados = null, mppConfig = null) {
  const units = Array.isArray(mppConfig?.units) ? mppConfig.units : [];
  const mppPlants = Array.isArray(mppConfig?.plants) ? mppConfig.plants : [];

  const unitsByCeg = new Map();
  const unitsByPlantId = new Map();
  for (const u of units) {
    const unitInfo = {
      unitId: Number(u.unitId),
      unitName: String(u.unitName || '').trim(),
      numeroUg: u.numeroUg != null ? Number(u.numeroUg) : null
    };
    if (u.codCeg) {
      if (!unitsByCeg.has(u.codCeg)) unitsByCeg.set(u.codCeg, []);
      unitsByCeg.get(u.codCeg).push(unitInfo);
    }
    const pid = Number(u.plantId);
    if (Number.isFinite(pid)) {
      if (!unitsByPlantId.has(pid)) unitsByPlantId.set(pid, []);
      unitsByPlantId.get(pid).push(unitInfo);
    }
  }

  const sortUnits = (list) => [...list].sort((a, b) => {
    if (a.numeroUg != null && b.numeroUg != null && a.numeroUg !== b.numeroUg) {
      return a.numeroUg - b.numeroUg;
    }
    return a.unitName.localeCompare(b.unitName, 'pt-BR', { numeric: true });
  });

  const mppPlantByCeg = new Map();
  for (const p of mppPlants) {
    if (p.codCeg) mppPlantByCeg.set(p.codCeg, p);
  }

  const catalog = [];
  const seenCegs = new Set();
  const seenPlantIds = new Set();

  for (const u of (dados?.usinas || [])) {
    if (!u?.cod_ceg || seenCegs.has(u.cod_ceg)) continue;
    seenCegs.add(u.cod_ceg);
    const mppPlant = mppPlantByCeg.get(u.cod_ceg);
    const plantId = Number.isFinite(Number(u.plantId))
      ? Number(u.plantId)
      : (Number.isFinite(Number(mppPlant?.plantId)) ? Number(mppPlant.plantId) : null);
    if (plantId != null) seenPlantIds.add(plantId);
    const plantUnits = unitsByCeg.get(u.cod_ceg)
      || (plantId != null ? unitsByPlantId.get(plantId) : null)
      || [];
    catalog.push({
      key: u.cod_ceg,
      cod_ceg: u.cod_ceg,
      plantId,
      usina: u.usina,
      sigla: u.sigla || '',
      polo: normalizePoloName(u.polo || mppPlant?.complexName || ''),
      isPch: false,
      units: sortUnits(plantUnits)
    });
  }

  for (const p of mppPlants) {
    const pid = Number(p.plantId);
    if (!Number.isFinite(pid) || seenPlantIds.has(pid)) continue;
    if (p.codCeg && seenCegs.has(p.codCeg)) continue;
    const isPch = String(p.plantPrefix || '').toUpperCase() === 'PCH' || !p.codCeg;
    if (!isPch) continue;
    const plantUnits = unitsByPlantId.get(pid) || [];
    if (!plantUnits.length) continue;
    seenPlantIds.add(pid);
    catalog.push({
      key: `pch:${pid}`,
      cod_ceg: null,
      plantId: pid,
      usina: p.plantName,
      sigla: p.plantAcronym || '',
      polo: normalizePoloName(p.complexName || ''),
      isPch: true,
      units: sortUnits(plantUnits)
    });
  }

  return catalog;
}

export function buildHorimetroRows({
  mppConfig = null,
  selectedCegs = [],
  selectedPchPlantIds = null,
  selectedUnitIds = null,
  selectedPolos = [],
  includePchs = true,
  referenceDate = null
} = {}) {
  if (!mppConfig || !Array.isArray(mppConfig.units) || !mppConfig.units.length) {
    return { rows: [], piStats: { total: 0, piConfigured: 0, piSynced: 0, autoHorimetro: 0, manual: 0 } };
  }

  const cegSet = new Set(selectedCegs.filter(Boolean));
  const hasExplicitPchSelection = selectedPchPlantIds !== null && selectedPchPlantIds !== undefined;
  const pchPlantIdSet = hasExplicitPchSelection
    ? new Set([...selectedPchPlantIds].map((id) => Number(id)).filter((id) => Number.isFinite(id)))
    : null;
  const hasExplicitUnitSelection = selectedUnitIds !== null && selectedUnitIds !== undefined;
  const unitIdSet = hasExplicitUnitSelection
    ? new Set([...selectedUnitIds].map((id) => Number(id)).filter((id) => Number.isFinite(id)))
    : null;
  const poloSet = new Set(selectedPolos.map(normalizePoloName).filter(Boolean));
  const plantsById = new Map((mppConfig.plants || []).map((p) => [Number(p.plantId), p]));
  const refDateIso = referenceDate || new Date().toISOString().slice(0, 10);

  const filteredUnits = mppConfig.units.filter((u) => {
    const isPch = String(u.plantPrefix || '').toUpperCase() === 'PCH' || !u.codCeg;
    let plantMatches = false;
    if (isPch) {
      if (hasExplicitPchSelection) {
        plantMatches = pchPlantIdSet.has(Number(u.plantId));
      } else {
        if (!includePchs) return false;
        const uPolo = normalizePoloName(u.complexName);
        plantMatches = poloSet.has(uPolo);
      }
    } else {
      plantMatches = cegSet.has(u.codCeg);
    }
    if (!plantMatches) return false;
    if (hasExplicitUnitSelection && !unitIdSet.has(Number(u.unitId))) return false;
    return true;
  });

  const piStats = { total: 0, piConfigured: 0, piSynced: 0, autoHorimetro: 0, manual: 0 };

  const rows = filteredUnits.map((u) => {
    const plant = plantsById.get(Number(u.plantId));
    const effectiveParams = plant?.effectiveParams || {
      MPP0: { intervaloHoras: 21900 },
      MPP1: { intervaloHoras: 45000 },
      MPP2: { intervaloHoras: 90000 }
    };
    const isPch = String(u.plantPrefix || '').toUpperCase() === 'PCH' || !u.codCeg;
    const poloLabel = shortPoloLabel(u.complexName || plant?.complexName || '');

    const rawFactor = Number(u.fatorEfetivo ?? u.fatorUtilizacao ?? 1);
    const fatorEfetivo = Number.isFinite(rawFactor) && rawFactor > 0
      ? Math.min(1, Math.max(0.05, rawFactor))
      : 1;

    const mpp0IntervalHours = Number(effectiveParams.MPP0?.intervaloHoras) || 21900;
    const mpp0LimitYears = mpp0IntervalHours / HOURS_PER_YEAR;
    const mpp1LimitHours = Number(effectiveParams.MPP1?.intervaloHoras) || 45000;
    const mpp2LimitHours = Number(effectiveParams.MPP2?.intervaloHoras) || 90000;

    // Marco zero (t0): última MPP2 ou Modernização concluída
    const ultimaMpp2Mod = maxIsoDate(u.modTermino, u.mpp2Termino);
    const ultimaMpp1 = u.mpp1Termino ? String(u.mpp1Termino).slice(0, 10) : null;
    const ultimaMpp0 = u.mpp0Termino ? String(u.mpp0Termino).slice(0, 10) : null;

    // Referências de execução mais recentes para contadores decorridos
    const base0Date = maxIsoDate(ultimaMpp0, ultimaMpp1, ultimaMpp2Mod);
    const base1Date = maxIsoDate(ultimaMpp1, ultimaMpp2Mod);

    const calHoursFromZero = diffHoursNonNeg(ultimaMpp2Mod, refDateIso);
    const calHoursFromBase1 = diffHoursNonNeg(base1Date, refDateIso);
    const calHoursFromBase0 = diffHoursNonNeg(base0Date, refDateIso);

    const anosDesdeZero = calHoursFromZero != null
      ? Number((calHoursFromZero / HOURS_PER_YEAR).toFixed(2))
      : null;

    // MPP0: calendário fixo (anos corridos desde a última manutenção)
    const periodoAnos = calHoursFromBase0 != null
      ? Number((calHoursFromBase0 / HOURS_PER_YEAR).toFixed(2))
      : (u.horasDesdeUltimaMpp != null ? Number((Number(u.horasDesdeUltimaMpp) / HOURS_PER_YEAR).toFixed(2)) : null);

    // MPP1 e MPP2/MOD: horas equivalentes considerando o fator de utilização (horas corridas × fator)
    const horasDesdeMpp2Mod = calHoursFromZero != null
      ? Number((calHoursFromZero * fatorEfetivo).toFixed(1))
      : (u.horimetroDesdeMod ?? u.horimetroDesdeMpp2 ?? null);

    const horasDesdeMpp1 = calHoursFromBase1 != null
      ? Number((calHoursFromBase1 * fatorEfetivo).toFixed(1))
      : (u.horimetroDesdeMpp1 ?? null);

    // Sugestões teóricas ancoradas na última MPP2/MOD como marco zero
    const calInt0Hours = mpp0IntervalHours;
    const calInt1Hours = mpp1LimitHours / fatorEfetivo;
    const calInt2Hours = mpp2LimitHours / fatorEfetivo;

    let cycleStep0 = null;
    let sugestaoMpp0 = null;
    let targetHoursFromZero1 = mpp1LimitHours;
    let hasMpp1AfterZero = false;
    let sugestaoMpp1 = null;
    let sugestaoMpp2Mod = null;

    if (ultimaMpp2Mod) {
      const elapsedToBase0 = diffHoursNonNeg(ultimaMpp2Mod, base0Date || ultimaMpp2Mod) || 0;
      cycleStep0 = Math.max(1, Math.round(elapsedToBase0 / calInt0Hours) + 1);
      sugestaoMpp0 = addHoursToIsoDate(ultimaMpp2Mod, cycleStep0 * calInt0Hours);

      hasMpp1AfterZero = Boolean(ultimaMpp1 && ultimaMpp1 > ultimaMpp2Mod);
      targetHoursFromZero1 = hasMpp1AfterZero ? (mpp2LimitHours + mpp1LimitHours) : mpp1LimitHours;
      sugestaoMpp1 = addHoursToIsoDate(ultimaMpp2Mod, targetHoursFromZero1 / fatorEfetivo);

      sugestaoMpp2Mod = addHoursToIsoDate(ultimaMpp2Mod, calInt2Hours);
    } else {
      sugestaoMpp0 = u.expectativaProximaMpp0 || null;
      sugestaoMpp1 = u.expectativaProximaMpp1 || null;
      sugestaoMpp2Mod = u.expectativaProximaMpp2 || null;
    }

    const officialProx0 = u.proxMpp0 || null;
    const officialProx1 = u.proxMpp1 || null;
    const officialProx2 = u.proxMod || u.proxMpp2 || null;

    const resolveNext = (officialDate, suggestedDate) => {
      if (officialDate) return { date: officialDate, plannedDate: officialDate, source: 'official' };
      if (suggestedDate) return { date: suggestedDate, plannedDate: null, source: 'suggested' };
      return { date: null, plannedDate: null, source: 'none' };
    };

    const next0 = resolveNext(officialProx0, sugestaoMpp0);
    const next1 = resolveNext(officialProx1, sugestaoMpp1);
    const next2 = resolveNext(officialProx2, sugestaoMpp2Mod);

    const buildMppTipMeta = ({
      kind,
      nextInfo,
      suggestedDate,
      intervalHours,
      calendarIntervalHours,
      targetHoursFromZero,
      cycleStep,
      elapsed,
      limit,
      unitLabel,
      usesFactor,
      baseDate,
      hasMpp1AfterZeroFlag = false
    }) => {
      const deltaDays = nextInfo.plannedDate && suggestedDate
        ? diffDaysSigned(suggestedDate, nextInfo.plannedDate)
        : null;
      const overdueDays = suggestedDate && suggestedDate < refDateIso
        ? diffDaysSigned(suggestedDate, refDateIso)
        : 0;
      const usagePct = elapsed != null && limit > 0 ? (elapsed / limit) * 100 : null;
      const remaining = elapsed != null && limit > 0 ? limit - elapsed : null;
      return {
        kind,
        plannedDate: nextInfo.plannedDate,
        plannedSource: nextInfo.source,
        suggestedDate,
        deltaDays,
        overdueDays,
        intervalHours,
        calendarIntervalHours: Number(calendarIntervalHours.toFixed(1)),
        targetHoursFromZero,
        cycleStep,
        elapsed,
        limit,
        remaining: remaining != null ? Number(remaining.toFixed(unitLabel === 'anos' ? 2 : 1)) : null,
        usagePct: usagePct != null ? Number(usagePct.toFixed(1)) : null,
        unitLabel,
        usesFactor,
        baseDate,
        hasMpp1AfterZero: hasMpp1AfterZeroFlag
      };
    };

    const modo = String(u.modoCalculo || 'MANUAL').toUpperCase();
    piStats.total += 1;
    if (modo === 'PI') {
      piStats.piConfigured += 1;
      if (u.fatorPi != null) piStats.piSynced += 1;
    } else if (modo === 'AUTO') {
      piStats.autoHorimetro += 1;
    } else {
      piStats.manual += 1;
    }

    return {
      plantId: u.plantId,
      unitId: u.unitId,
      codCeg: u.codCeg || null,
      isPch,
      polo: poloLabel,
      plantName: u.plantName,
      unitName: u.unitName,
      horimetroAtual: u.horimetroAtual ?? null,
      fatorUtilizacao: fatorEfetivo,
      fatorManual: u.fatorUtilizacao ?? 1,
      fatorHorimetro: u.fatorHorimetro ?? null,
      fatorPi: u.fatorPi ?? null,
      piTag: u.piTag ?? null,
      piUpdatedAt: u.piUpdatedAt ?? null,
      modoCalculo: modo,
      fatorOrigem: u.fatorOrigem || (modo === 'AUTO' ? 'HORIMETRO' : 'MANUAL'),
      ultimaMpp0,
      periodoDesdeUltMppAnos: periodoAnos,
      mpp0Severity: classifyThreshold(periodoAnos, mpp0LimitYears),
      proximaMpp0: next0.date,
      sugestaoMpp0,
      ultimaMpp1,
      horasDesdeMpp1,
      mpp1Severity: classifyThreshold(horasDesdeMpp1, mpp1LimitHours),
      proximaMpp1: next1.date,
      sugestaoMpp1,
      ultimaMpp2Mod,
      horasDesdeMpp2Mod,
      mpp2Severity: classifyThreshold(horasDesdeMpp2Mod, mpp2LimitHours),
      proximaMpp2Mod: next2.date,
      sugestaoMpp2Mod,
      nextFromScenario: false,
      mppMeta: {
        refDate: refDateIso,
        zeroDate: ultimaMpp2Mod,
        anosDesdeZero,
        horasDesdeZeroComFator: horasDesdeMpp2Mod,
        mpp0: buildMppTipMeta({
          kind: 'MPP0',
          nextInfo: next0,
          suggestedDate: sugestaoMpp0,
          intervalHours: mpp0IntervalHours,
          calendarIntervalHours: calInt0Hours,
          targetHoursFromZero: cycleStep0 != null ? cycleStep0 * mpp0IntervalHours : mpp0IntervalHours,
          cycleStep: cycleStep0,
          elapsed: periodoAnos,
          limit: mpp0LimitYears,
          unitLabel: 'anos',
          usesFactor: false,
          baseDate: base0Date
        }),
        mpp1: buildMppTipMeta({
          kind: 'MPP1',
          nextInfo: next1,
          suggestedDate: sugestaoMpp1,
          intervalHours: mpp1LimitHours,
          calendarIntervalHours: calInt1Hours,
          targetHoursFromZero: targetHoursFromZero1,
          cycleStep: hasMpp1AfterZero ? 2 : 1,
          elapsed: horasDesdeMpp1,
          limit: mpp1LimitHours,
          unitLabel: 'h',
          usesFactor: true,
          baseDate: base1Date,
          hasMpp1AfterZeroFlag: hasMpp1AfterZero
        }),
        mpp2: buildMppTipMeta({
          kind: 'MPP2/MOD',
          nextInfo: next2,
          suggestedDate: sugestaoMpp2Mod,
          intervalHours: mpp2LimitHours,
          calendarIntervalHours: calInt2Hours,
          targetHoursFromZero: mpp2LimitHours,
          cycleStep: 1,
          elapsed: horasDesdeMpp2Mod,
          limit: mpp2LimitHours,
          unitLabel: 'h',
          usesFactor: true,
          baseDate: ultimaMpp2Mod
        })
      }
    };
  });

  return { rows, piStats };
}
