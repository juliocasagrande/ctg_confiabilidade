/**
 * Modelo compartilhado de cenários do Simulador FID.
 * Centraliza normalização, exclusões oficiais por cenário (copy-on-write),
 * consolidação de edições, avaliação da projeção em 60 meses, listagem de
 * manutenções para Gantt/Tabela e serialização para persistência no banco.
 */

import {
  CAMPOS,
  mesDe,
  moverMes,
  horasMes,
  projetar,
  normalizarPeriodosReferencia,
  construirEdicoesPlano,
  resumirManutencaoSimulada,
  ratearManutencaoSimulada,
  buildEventDaySlices,
  resolveDayPriorityIntervals
} from './fid-engine.mjs?v=20261204-5';
import { normalizePartialSchedule } from './partial-schedule.mjs?v=20261209-1';

export const MPP_ONLY_TYPES = new Set(['MPP0', 'MPP1', 'MPP2']);

const VALID_CAMPOS_IMPACTO = new Set(['HDP', 'HDF', 'HEDP', 'HEDF']);
const ORDEM_CAMPOS_RATEIO = ['HDCE', 'HRD', 'HDP', 'HEDP', 'HDF', 'HEDF'];

/** Converte valores numéricos opcionais preservando zero e tratando vazio como undefined. */
export function optionalHours(value) {
  if (value === '' || value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Formata data ISO (YYYY-MM-DD) para DD/MM/AAAA. */
export function formatDateBr(iso) {
  if (!iso) return '—';
  const str = String(iso).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  const [y, m, d] = str.split('-');
  return `${d}/${m}/${y}`;
}

/** Formata competência (YYYY-MM) para MM/AAAA. */
export function formatMonthBr(ym) {
  if (!ym) return '—';
  const clean = mesDe(ym);
  if (!/^\d{4}-\d{2}$/.test(clean)) return clean;
  const [y, m] = clean.split('-');
  return `${m}/${y}`;
}

/** Normaliza e deduplica lista de IDs de manutenções oficiais excluídas no cenário. */
export function normalizeOficialExclusoes(list) {
  if (!Array.isArray(list)) return [];
  const ids = new Set();
  for (const item of list) {
    if (typeof item === 'boolean' || item === null || item === '') continue;
    const n = Number(item);
    if (Number.isInteger(n) && n > 0 && n <= 2147483647) {
      ids.add(n);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

/** Constrói mapa de classificadores ONS indexado por código. */
function buildClsMap(dados) {
  const map = new Map();
  for (const cls of (dados?.classificacoes_ons || [])) {
    if (cls?.codigo) map.set(String(cls.codigo).toUpperCase(), cls);
  }
  return map;
}

/** Encontra a usina no dataset a partir de cod_ceg ou plantId. */
export function findUsinaInData(dados, { codCeg = null, plantId = null } = {}) {
  const usinas = dados?.usinas || [];
  if (codCeg) {
    const byCeg = usinas.find((u) => u.cod_ceg === codCeg);
    if (byCeg) return byCeg;
  }
  if (plantId != null) {
    const numId = Number(plantId);
    const byId = usinas.find((u) => Number(u.plantId) === numId);
    if (byId) return byId;
  }
  return null;
}

/** Retorna as UGs pertencentes a uma usina ordenadas por número da UG. */
export function getUgsForCeg(dados, codCeg) {
  return (dados?.ugs || [])
    .filter((g) => g && g.cod_ceg === codCeg)
    .slice()
    .sort((a, b) => Number(a.ug) - Number(b.ug));
}

/** Normaliza um evento armazenado ou editado no cenário para o formato canônico do motor. */
export function normalizeScenarioEvent(ev = {}, { codCeg = null, fallbackMonth = '2026-01', clsByCode = null, uid = null } = {}) {
  const cls = String(ev.classificacao || ev.classificador_ons || 'GUM').trim().toUpperCase() || 'GUM';
  const clsInfo = clsByCode instanceof Map ? clsByCode.get(cls) : null;
  const campoRaw = String(ev.campo_impacto || ev.tipo || 'HDP').trim().toUpperCase();
  const campoImpacto = VALID_CAMPOS_IMPACTO.has(campoRaw) ? campoRaw : 'HDP';
  const rawUg = Array.isArray(ev.ugs)
    ? (ev.ugs.length === 1 ? ev.ugs[0] : 'ALL')
    : (ev.ug ?? 'ALL');
  const ug = String(rawUg).toUpperCase() === 'ALL' || rawUg === '' || rawUg == null
    ? 'ALL'
    : String(Number(rawUg));

  const dataInicio = String(ev.data_inicio || ev.inicio || `${ev.mes_referencia || fallbackMonth}-01`).slice(0, 10);
  const dataFim = String(ev.data_fim || ev.termino || dataInicio).slice(0, 10);
  const expHoras = Math.max(0, Number(ev.expurgo_horas) || 0);
  const tipoCodigo = String(ev.tipo_codigo || '').trim().toUpperCase() || campoImpacto;
  const estagio = String(ev.estagio || '').trim() || (ev.auto_generated ? 'Auto (MPP)' : 'Planejado');

  return {
    _uid: uid || ev._uid || `ev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    cod_ceg: ev.cod_ceg || codCeg || null,
    ug,
    ...(Array.isArray(ev.ugs) && ev.ugs.length > 1 ? { ugs: [...ev.ugs] } : {}),
    tipo_id: ev.tipo_id != null && ev.tipo_id !== '' ? Number(ev.tipo_id) : null,
    tipo_codigo: tipoCodigo,
    campo_impacto: campoImpacto,
    data_inicio: dataInicio,
    data_fim: dataFim,
    classificacao: cls,
    retorno_diario: Boolean(ev.retorno_diario || ev.partial_schedule || ev.partialSchedule),
    partial_schedule: normalizePartialSchedule(ev.partial_schedule ?? ev.partialSchedule),
    horas_brutas: optionalHours(ev.horas_brutas ?? ev.horas),
    expurgada: Boolean(ev.expurgada || expHoras > 0 || clsInfo?.expurgo_integral),
    expurgo_horas: expHoras > 0 ? expHoras : (clsInfo?.expurgo_integral ? 999999 : 0),
    destino_expurgo: ev.destino_expurgo === 'HDCE' || clsInfo?.destino_expurgo === 'HDCE' ? 'HDCE' : 'HRD',
    descricao: String(ev.descricao ?? ev.motivo ?? '').trim(),
    estagio,
    auto_generated: Boolean(ev.auto_generated) || estagio === 'Auto (MPP)'
  };
}

/** Normaliza um cenário vindo da API para uso nas páginas do Simulador, Comparador e Planejamento. */
export function normalizeScenario(sc, dados = null) {
  const usina = findUsinaInData(dados, { codCeg: sc?.cod_ceg || sc?.config?.cod_ceg, plantId: sc?.plantId });
  const codCeg = sc?.cod_ceg || sc?.config?.cod_ceg || usina?.cod_ceg || null;
  const clsByCode = buildClsMap(dados);
  const base = dados?.mes_base || sc?.mes_base || new Date().toISOString().slice(0, 7);
  const fallbackMonth = moverMes(base, 1);

  let periodosReferencia = [];
  try {
    periodosReferencia = normalizarPeriodosReferencia(sc?.config?.periodosReferencia ?? []);
  } catch {
    periodosReferencia = [];
  }

  const idRefPctRaw = sc?.config?.idRefPct != null
    ? Number(sc.config.idRefPct)
    : (Number(sc?.id_referencia) > 0 ? Number(sc.id_referencia) * 100 : (usina ? usina.id_referencia * 100 : 95));

  const mppExclusoes = Array.isArray(sc?.config?.mppExclusoes)
    ? JSON.parse(JSON.stringify(sc.config.mppExclusoes))
    : [];
  const oficialExclusoes = normalizeOficialExclusoes(sc?.config?.oficialExclusoes);
  const edicoesManuais = sc?.config?.edicoesManuais && typeof sc.config.edicoesManuais === 'object' && !Array.isArray(sc.config.edicoesManuais)
    ? JSON.parse(JSON.stringify(sc.config.edicoesManuais))
    : {};

  const eventos = (sc?.eventos || []).map((ev, idx) => normalizeScenarioEvent(ev, {
    codCeg,
    fallbackMonth,
    clsByCode,
    uid: ev._uid || `sc-${sc?.id ?? 'local'}-${idx}`
  }));

  return {
    id: sc?.id != null ? Number(sc.id) : null,
    version: sc?.alterado_em ?? sc?.criado_em ?? null,
    nome: String(sc?.nome || 'Cenário sem nome').trim(),
    descricao: String(sc?.descricao || '').trim(),
    plantId: sc?.plantId != null ? Number(sc.plantId) : (usina?.plantId ?? null),
    cod_ceg: codCeg,
    uheNome: sc?.uheNome || usina?.usina || '',
    mes_base: sc?.mes_base || base,
    horizonte_meses: Math.max(1, Number(sc?.horizonte_meses) || 24),
    idRefPct: Number.isFinite(idRefPctRaw) && idRefPctRaw > 0 ? idRefPctRaw : 95,
    periodosReferencia,
    incluirPlano: sc?.config?.incluirPlano !== undefined ? Boolean(sc.config.incluirPlano) : true,
    aplicarExpurgos: sc?.config?.aplicarExpurgos !== undefined ? Boolean(sc.config.aplicarExpurgos) : true,
    edicoesManuais,
    mppExclusoes,
    oficialExclusoes,
    eventos,
    isOwner: sc?.isOwner !== false,
    canEdit: sc?.canEdit ?? (sc?.isOwner !== false || sc?.compartilhado_permissao === 'editor'),
    isOfficialBaseline: Boolean(sc?.isOfficialBaseline),
    criado_por: sc?.criado_por || null,
    alterado_em: sc?.alterado_em || sc?.criado_em || null,
    compartilhado_comigo: Boolean(sc?.compartilhado_comigo),
    compartilhado_com_count: Number(sc?.compartilhado_com_count) || 0
  };
}

/** Verifica se uma manutenção do plano oficial está excluída por regra MPP ou exclusão pontual no cenário. */
export function isOfficialEventExcluded(ev, { codCeg, mppExclusoes = [], oficialExclusoesSet = new Set() } = {}) {
  if (!ev) return true;
  if (ev.id_evento != null && oficialExclusoesSet.has(Number(ev.id_evento))) {
    return true;
  }
  const activeRules = (mppExclusoes || []).filter((r) => !r.cod_ceg || r.cod_ceg === codCeg);
  if (!activeRules.length) return false;
  const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
  if (!MPP_ONLY_TYPES.has(tipo)) return false;
  const estagio = String(ev.estagio || '').trim().toLowerCase();
  if (estagio === 'executado' || estagio === 'cancelado') return false;
  const ugNum = Number(ev.numero_ug);
  const evIni = String(ev.data_inicio || '').slice(0, 10);
  const evFim = String(ev.data_fim || evIni).slice(0, 10);
  return activeRules.some((rule) => {
    if (!Array.isArray(rule.tipos) || !rule.tipos.includes(tipo)) return false;
    if (!Array.isArray(rule.ugs) || !rule.ugs.length || !rule.ugs.includes(ugNum)) return false;
    return evIni <= rule.fim && evFim >= rule.inicio;
  });
}

/**
 * Constrói o mapa mensal do plano oficial filtrado por mppExclusoes e oficialExclusoes,
 * mantendo paridade com a precedência HDCE > HRD > HDP e limite de 24 h/dia.
 */
export function buildFilteredOfficialEditions(dados, {
  codCeg,
  horizonte,
  aplicarExpurgos = true,
  mppExclusoes = [],
  oficialExclusoes = []
} = {}) {
  const activeRules = (mppExclusoes || []).filter((r) => !r.cod_ceg || r.cod_ceg === codCeg);
  const oficialExclusoesSet = new Set(normalizeOficialExclusoes(oficialExclusoes));

  if (!activeRules.length && !oficialExclusoesSet.size) {
    return {
      edicoes: construirEdicoesPlano(dados, codCeg, horizonte, { aplicarExpurgos }),
      avisos: []
    };
  }

  const base = dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, horizonte);
  const ugsValidos = new Set(getUgsForCeg(dados, codCeg).map((g) => Number(g.ug)));
  const dayIntervals = new Map();
  const extraPorMes = new Map();
  const avisos = [];

  for (const ev of (dados.manutencoes_eventos || [])) {
    if (ev.cod_ceg !== codCeg || ev.ativa_no_plano === false) continue;
    const ugNum = Number(ev.numero_ug);
    if (!ugsValidos.has(ugNum)) continue;
    if (isOfficialEventExcluded(ev, { codCeg, mppExclusoes: activeRules, oficialExclusoesSet })) continue;

    const evIni = String(ev.data_inicio || '').slice(0, 10);
    const evFim = String(ev.data_fim || evIni).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(evIni) || !/^\d{4}-\d{2}-\d{2}$/.test(evFim)) continue;

    const dIni = new Date(`${evIni}T00:00:00Z`);
    const dFim = new Date(`${evFim}T00:00:00Z`);
    if (Number.isNaN(dIni.getTime()) || Number.isNaN(dFim.getTime()) || dFim < dIni) continue;

    const durOriginal = Math.round((dFim.getTime() - dIni.getTime()) / 86400000) + 1;
    const taxaPadrao = Boolean(ev.retorno_diario) ? 12 : 24;
    const horasBrutasRaw = ev.horas_brutas !== undefined && ev.horas_brutas !== null && ev.horas_brutas !== ''
      ? Number(ev.horas_brutas)
      : durOriginal * taxaPadrao;
    if (!Number.isFinite(horasBrutasRaw) || horasBrutasRaw <= 0) continue;

    const { slices } = buildEventDaySlices(ev, horasBrutasRaw, { expandirDuracaoFracionaria: true });
    if (!slices.length) continue;

    let expRestante = Math.min(horasBrutasRaw, Math.max(0, Number(ev.expurgo_horas) || 0));
    const destExp = (ev.destino_expurgo === 'HDCE' || ev.destino_ons === 'HDCE') ? 'HDCE' : 'HRD';
    const expPrio = destExp === 'HDCE' ? 3 : 2;
    const tipoUp = String(ev.campo_impacto || ev.tipo_manut || '').trim().toUpperCase();
    const campoImpacto = ['HDF', 'HEDF', 'HEDP'].includes(tipoUp) ? tipoUp : 'HDP';

    for (let i = 0; i < slices.length; i += 1) {
      const { diaIso, startH, hours } = slices[i];
      const mes = diaIso.slice(0, 7);
      const expD = Math.min(hours, expRestante);
      const indD = Math.max(0, hours - expD);
      expRestante = Math.max(0, expRestante - expD);

      if (mes < mesMin || mes > mesMax) continue;

      if (campoImpacto === 'HDP') {
        const chaveDia = `${ugNum}|${diaIso}`;
        let list = dayIntervals.get(chaveDia);
        if (!list) {
          list = [];
          dayIntervals.set(chaveDia, list);
        }
        if (aplicarExpurgos) {
          if (expD > 1e-9) list.push([startH, startH + expD, expPrio]);
          if (indD > 1e-9) list.push([startH + expD, startH + expD + indD, 1]);
        } else if (expD + indD > 1e-9) {
          list.push([startH, startH + expD + indD, 1]);
        }
      } else {
        const key = `${mes}|${ugNum}`;
        let ex = extraPorMes.get(key);
        if (!ex) {
          ex = { HDF: 0, HEDF: 0, HEDP: 0, HRD: 0, HDCE: 0 };
          extraPorMes.set(key, ex);
        }
        if (aplicarExpurgos) {
          if (indD > 0) ex[campoImpacto] += indD;
          if (expD > 0) ex[destExp] += expD;
        } else {
          ex[campoImpacto] += expD + indD;
        }
      }
    }
  }

  const acumuladoMes = new Map();
  for (const [chaveDia, intervals] of dayIntervals.entries()) {
    const [ugStr, diaIso] = chaveDia.split('|');
    const mes = diaIso.slice(0, 7);
    const key = `${mes}|${ugStr}`;
    let slot = acumuladoMes.get(key);
    if (!slot) {
      slot = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
      acumuladoMes.set(key, slot);
    }
    const { hdceD, hrdD, hdpD, bloqD } = resolveDayPriorityIntervals(intervals);
    if (aplicarExpurgos) {
      slot.HDCE += hdceD;
      slot.HRD += hrdD;
      slot.HDP += hdpD;
    } else {
      slot.HDP += bloqD;
    }
  }

  for (const [key, ex] of extraPorMes.entries()) {
    let slot = acumuladoMes.get(key);
    if (!slot) {
      slot = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
      acumuladoMes.set(key, slot);
    }
    slot.HDF += ex.HDF;
    slot.HEDF += ex.HEDF;
    slot.HEDP += ex.HEDP;
    slot.HRD += ex.HRD;
    slot.HDCE += ex.HDCE;
  }

  const edicoes = {};
  for (const [key, vals] of acumuladoMes.entries()) {
    const mes = key.split('|')[0];
    const hp = horasMes(mes);
    let rem = hp;
    const alloc = (raw) => {
      const val = Number(Math.min(rem, raw).toFixed(6));
      rem = Math.max(0, rem - val);
      return val;
    };
    const slot = {};
    if (aplicarExpurgos) {
      const hdce = alloc(vals.HDCE);
      const hrd = alloc(vals.HRD);
      const hdp = alloc(vals.HDP);
      const hedp = alloc(vals.HEDP);
      const hdf = alloc(vals.HDF);
      const hedf = alloc(vals.HEDF);
      if (hdp > 0) slot.HDP = hdp;
      if (hdf > 0) slot.HDF = hdf;
      if (hedp > 0) slot.HEDP = hedp;
      if (hedf > 0) slot.HEDF = hedf;
      if (hrd > 0) slot.HRD = hrd;
      if (hdce > 0) slot.HDCE = hdce;
    } else {
      const hdp = alloc(vals.HDP);
      const hedp = alloc(vals.HEDP);
      const hdf = alloc(vals.HDF);
      const hedf = alloc(vals.HEDF);
      if (hdp > 0) slot.HDP = hdp;
      if (hdf > 0) slot.HDF = hdf;
      if (hedp > 0) slot.HEDP = hedp;
      if (hedf > 0) slot.HEDF = hedf;
    }
    if (Object.keys(slot).length) edicoes[key] = slot;
  }

  return { edicoes, avisos };
}

/** Mescla plano oficial filtrado + eventos simulados + edições manuais de um cenário. */
export function buildScenarioMergedEditions(dados, scenario, { horizonteOverride = null } = {}) {
  const codCeg = scenario.cod_ceg;
  const horizonte = Math.max(1, Number(horizonteOverride || scenario.horizonte_meses) || 24);
  const base = dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, horizonte);

  const filteredPlan = scenario.incluirPlano
    ? buildFilteredOfficialEditions(dados, {
        codCeg,
        horizonte,
        aplicarExpurgos: scenario.aplicarExpurgos,
        mppExclusoes: scenario.mppExclusoes,
        oficialExclusoes: scenario.oficialExclusoes
      })
    : { edicoes: {}, avisos: [] };

  const baseByKey = {};
  for (const [k, slot] of Object.entries(filteredPlan.edicoes)) {
    baseByKey[k] = { ...slot };
  }

  const simByKey = {};
  const avisos = [...filteredPlan.avisos];
  const simHoursByMonth = {};
  const allPlantUgNums = getUgsForCeg(dados, codCeg).map((g) => Number(g.ug));

  for (const ev of (scenario.eventos || [])) {
    if (ev.cod_ceg && ev.cod_ceg !== codCeg) continue;
    let rateio;
    try {
      rateio = ratearManutencaoSimulada(ev, {
        aplicarExpurgos: scenario.aplicarExpurgos,
        mesMin,
        mesMax
      });
    } catch (err) {
      avisos.push({
        origem: 'Cenário Simulado',
        severidade: 'error',
        etiqueta: `${ev.ug === 'ALL' ? 'Todas UGs' : `UG${String(ev.ug).padStart(2, '0')}`} · ${ev.tipo_codigo || ev.campo_impacto}`,
        motivo: err?.message || 'Evento simulado inválido.'
      });
      continue;
    }

    const targetUgs = ev.ug === 'ALL' ? allPlantUgNums : [Number(ev.ug)];
    for (const ugNum of targetUgs) {
      for (const m of rateio.meses) {
        const key = `${m.mes}|${ugNum}`;
        let simSlot = simByKey[key];
        if (!simSlot) {
          simSlot = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
          simByKey[key] = simSlot;
        }
        for (const campo of ORDEM_CAMPOS_RATEIO) {
          const add = Number(m[campo]) || 0;
          if (add > 0) simSlot[campo] += add;
        }
      }
    }
  }

  const merged = {};
  for (const key of new Set([...Object.keys(baseByKey), ...Object.keys(simByKey)])) {
    const mes = key.split('|')[0];
    const hp = horasMes(mes);
    let rem = hp;
    const baseSlot = baseByKey[key] || {};
    const simSlot = simByKey[key] || {};
    const slot = {};
    for (const campo of ORDEM_CAMPOS_RATEIO) {
      const baseVal = Math.max(0, Number(baseSlot[campo]) || 0);
      const simVal = Math.max(0, Number(simSlot[campo]) || 0);
      if (baseVal <= 0 && simVal <= 0) continue;
      const appliedBase = Number(Math.min(rem, baseVal).toFixed(6));
      rem = Math.max(0, rem - appliedBase);
      const appliedSim = Number(Math.min(rem, simVal).toFixed(6));
      rem = Math.max(0, rem - appliedSim);
      const totalField = Number((appliedBase + appliedSim).toFixed(6));
      if (totalField > 0) slot[campo] = totalField;
      if (appliedSim > 0 && (campo === 'HDP' || campo === 'HDF' || campo === 'HEDP' || campo === 'HEDF')) {
        simHoursByMonth[mes] = (simHoursByMonth[mes] || 0) + appliedSim;
      }
    }
    if (Object.keys(slot).length) merged[key] = slot;
  }

  for (const [key, manualSlot] of Object.entries(scenario.edicoesManuais || {})) {
    const mes = key.split('|')[0];
    if (mes < mesMin || mes > mesMax) continue;
    if (manualSlot === null) {
      delete merged[key];
      continue;
    }
    merged[key] = { ...(merged[key] || {}), ...manualSlot };
  }

  return { merged, simHoursByMonth, avisos };
}

/** Avalia a projeção FID completa de um cenário normalizado e consolida totais de horas e riscos. */
export function evaluateScenarioProjection(dados, scenario, { horizonteOverride = null } = {}) {
  const usina = findUsinaInData(dados, { codCeg: scenario.cod_ceg, plantId: scenario.plantId });
  if (!usina) {
    throw new Error(`Usina não encontrada para o cenário "${scenario.nome}".`);
  }
  const horizonte = Math.max(1, Number(horizonteOverride || scenario.horizonte_meses) || 24);
  const idRef = Number(scenario.idRefPct) / 100;
  const { merged, simHoursByMonth, avisos } = buildScenarioMergedEditions(dados, scenario, { horizonteOverride: horizonte });
  const simProj = projetar(
    dados,
    usina.cod_ceg,
    horizonte,
    merged,
    idRef,
    undefined,
    scenario.periodosReferencia || []
  );

  const byMonthHours = new Map();
  const totals = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
  for (const cell of simProj.plano) {
    let bucket = byMonthHours.get(cell.mes);
    if (!bucket) {
      bucket = { mes: cell.mes, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
      byMonthHours.set(cell.mes, bucket);
    }
    for (const campo of CAMPOS) {
      const val = Number(cell[campo]) || 0;
      bucket[campo] += val;
      totals[campo] += val;
    }
  }

  const lastRes = simProj.resultados[simProj.resultados.length - 1] || null;
  const minFidRes = simProj.resultados.reduce(
    (best, cur) => (cur.fid_bruto !== null && (best === null || cur.fid_bruto < best.fid_bruto) ? cur : best),
    null
  );
  const riskMonths = simProj.resultados.filter((r) => r.fid_bruto !== null && r.fid_bruto < 1).length;

  return {
    scenario,
    usina,
    horizonte,
    idRef,
    merged,
    simProj,
    resultados: simProj.resultados,
    byMonthHours,
    totals,
    lastRes,
    minFidRes,
    riskMonths,
    margem: simProj.margem_final || null,
    simHoursByMonth,
    avisos
  };
}

/** Recorta os KPIs de uma projeção já avaliada para uma janela de meses (startMonth..endMonth). */
export function sliceScenarioMetrics(evaluation, startMonth = '', endMonth = '') {
  const rows = (evaluation?.resultados || []).filter((r) => {
    if (startMonth && r.mes < startMonth) return false;
    if (endMonth && r.mes > endMonth) return false;
    return true;
  });

  const lastRes = rows[rows.length - 1] || null;
  const minFidRes = rows.reduce(
    (best, cur) => (cur.fid_bruto !== null && (best === null || cur.fid_bruto < best.fid_bruto) ? cur : best),
    null
  );
  const riskMonths = rows.filter((r) => r.fid_bruto !== null && r.fid_bruto < 1).length;

  const totals = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
  for (const r of rows) {
    const mh = evaluation.byMonthHours?.get(r.mes);
    if (!mh) continue;
    for (const campo of CAMPOS) {
      totals[campo] += mh[campo] || 0;
    }
  }

  const isFullWindow = rows.length > 0 && lastRes?.mes === evaluation.lastRes?.mes;
  const margem = isFullWindow ? evaluation.margem : null;

  return {
    rows,
    lastRes,
    minFidRes,
    riskMonths,
    totals,
    margem
  };
}

/** Constrói um cenário virtual representando o Plano Oficial puro da UHE para comparação. */
export function buildOfficialBaselineScenario(dados, codCeg, horizonte = 24, {
  idRefPct = null,
  periodosReferencia = [],
  aplicarExpurgos = true
} = {}) {
  const usina = findUsinaInData(dados, { codCeg });
  if (!usina) throw new Error('Usina não encontrada para montar a linha de base oficial.');
  const refPct = idRefPct != null ? Number(idRefPct) : Number((usina.id_referencia * 100).toFixed(4));
  return normalizeScenario({
    id: `official:${codCeg}`,
    nome: `Plano Oficial — ${usina.usina || usina.sigla}`,
    descricao: 'Referência oficial de manutenções programadas (PLAN_MANUTENCAO)',
    plantId: usina.plantId,
    cod_ceg: usina.cod_ceg,
    uheNome: usina.usina,
    mes_base: dados.mes_base,
    horizonte_meses: horizonte,
    id_referencia: refPct / 100,
    isOwner: false,
    isOfficialBaseline: true,
    config: {
      cod_ceg: usina.cod_ceg,
      idRefPct: refPct,
      periodosReferencia,
      incluirPlano: true,
      aplicarExpurgos,
      edicoesManuais: {},
      mppExclusoes: [],
      oficialExclusoes: []
    },
    eventos: []
  }, dados);
}

/**
 * Lista todas as manutenções visíveis de um cenário (oficiais herdadas + simuladas/auto MPP)
 * em formato unificado para renderização em Gantt e Tabela na página Planejamento do Cenário.
 */
export function listScenarioVisibleMaintenances(dados, scenario, { includeOfficial = true } = {}) {
  const codCeg = scenario.cod_ceg;
  const ugs = getUgsForCeg(dados, codCeg);
  const ugByNum = new Map(ugs.map((g) => [Number(g.ug), g]));
  const ugsValidos = new Set(ugs.map((g) => Number(g.ug)));
  const oficialExclusoesSet = new Set(normalizeOficialExclusoes(scenario.oficialExclusoes));
  const activeRules = (scenario.mppExclusoes || []).filter((r) => !r.cod_ceg || r.cod_ceg === codCeg);
  const items = [];

  if (includeOfficial && scenario.incluirPlano) {
    for (const ev of (dados.manutencoes_eventos || [])) {
      if (ev.cod_ceg !== codCeg || ev.ativa_no_plano === false) continue;
      const ugNum = Number(ev.numero_ug);
      if (!ugsValidos.has(ugNum)) continue;
      if (isOfficialEventExcluded(ev, { codCeg, mppExclusoes: activeRules, oficialExclusoesSet })) continue;

      const ugMeta = ugByNum.get(ugNum);
      const dataInicio = String(ev.data_inicio || '').slice(0, 10);
      const dataFim = String(ev.data_fim || dataInicio).slice(0, 10);
      const horasBrutas = Math.max(0, Number(ev.horas_brutas) || 0);
      const expurgoHoras = scenario.aplicarExpurgos ? Math.min(horasBrutas, Math.max(0, Number(ev.expurgo_horas) || 0)) : 0;
      const indispHoras = Math.max(0, horasBrutas - expurgoHoras);
      const duracaoDias = ev.duracao_dias !== null && ev.duracao_dias !== undefined && Number.isFinite(Number(ev.duracao_dias))
        ? Number(ev.duracao_dias)
        : Math.max(1, Math.round((Date.parse(`${dataFim}T00:00:00Z`) - Date.parse(`${dataInicio}T00:00:00Z`)) / 86400000) + 1);
      const tipoCodigo = String(ev.tipo_manut || 'OUTROS').trim().toUpperCase();
      const campoImpacto = VALID_CAMPOS_IMPACTO.has(ev.campo_impacto)
        ? ev.campo_impacto
        : (VALID_CAMPOS_IMPACTO.has(tipoCodigo) ? tipoCodigo : 'HDP');

      items.push({
        key: `official:${ev.id_evento}`,
        origin: 'official',
        officialId: Number(ev.id_evento),
        eventUid: null,
        cod_ceg: codCeg,
        ug: String(ugNum),
        ugLabel: ugMeta?.unitName || ev.ug_str || `UG${String(ugNum).padStart(2, '0')}`,
        ugOrder: ugNum,
        tipo_id: null,
        tipo_codigo: tipoCodigo,
        campo_impacto: campoImpacto,
        data_inicio: dataInicio,
        data_fim: dataFim,
        duracao_dias: duracaoDias,
        retorno_diario: Boolean(ev.retorno_diario || ev.partial_schedule),
        partial_schedule: normalizePartialSchedule(ev.partial_schedule),
        horas_brutas: horasBrutas,
        expurgada: expurgoHoras > 0,
        expurgo_horas: expurgoHoras,
        indisponibilidade_horas: indispHoras,
        destino_expurgo: ev.destino_expurgo || 'HRD',
        classificacao: ev.classificador || 'GUM',
        estagio: ev.estagio || 'Planejado',
        descricao: String(ev.descricao_completa || ev.descricao_breve || ev.tipo_manut || '').trim(),
        descricao_breve: String(ev.descricao_breve || ev.descricao_completa || ev.tipo_manut || '').trim(),
        descricao_completa: String(ev.descricao_completa || '').trim(),
        observacao: String(ev.observacao || '').trim(),
        auto_generated: false
      });
    }
  }

  for (const ev of (scenario.eventos || [])) {
    if (ev.cod_ceg && ev.cod_ceg !== codCeg) continue;
    const isAll = ev.ug === 'ALL';
    const ugNum = isAll ? 0 : Number(ev.ug);
    const ugMeta = isAll ? null : ugByNum.get(ugNum);
    let summary = null;
    try {
      summary = resumirManutencaoSimulada(ev, {
        aplicarExpurgos: scenario.aplicarExpurgos,
        expandirDuracaoFracionaria: true
      });
    } catch {
      const d1 = Date.parse(`${ev.data_inicio}T00:00:00Z`);
      const d2 = Date.parse(`${ev.data_fim}T00:00:00Z`);
      const dur = Number.isFinite(d1) && Number.isFinite(d2) && d2 >= d1 ? Math.round((d2 - d1) / 86400000) + 1 : 1;
      const bruto = Number(ev.horas_brutas) || dur * (ev.retorno_diario ? 12 : 24);
      summary = {
        duracao_dias: dur,
        horas_brutas: bruto,
        expurgo_horas: 0,
        indisponibilidade_horas: bruto,
        destino_expurgo: ''
      };
    }

    items.push({
      key: `sim:${ev._uid}`,
      origin: ev.auto_generated ? 'auto_mpp' : 'simulated',
      officialId: null,
      eventUid: ev._uid,
      cod_ceg: codCeg,
      ug: isAll ? 'ALL' : String(ugNum),
      ...(ev.ugs ? { ugs: ev.ugs } : {}),
      ugLabel: isAll ? 'Todas UGs' : (ugMeta?.unitName || `UG${String(ugNum).padStart(2, '0')}`),
      ugOrder: ugNum,
      tipo_id: ev.tipo_id ?? null,
      tipo_codigo: String(ev.tipo_codigo || ev.campo_impacto || 'HDP').trim().toUpperCase(),
      campo_impacto: ev.campo_impacto || 'HDP',
      data_inicio: ev.data_inicio,
      data_fim: ev.data_fim,
      duracao_dias: summary.duracao_dias,
      retorno_diario: Boolean(ev.retorno_diario || ev.partial_schedule),
      partial_schedule: normalizePartialSchedule(ev.partial_schedule),
      horas_brutas: summary.horas_brutas,
      expurgada: Boolean(ev.expurgada || summary.expurgo_horas > 0),
      expurgo_horas: summary.expurgo_horas,
      indisponibilidade_horas: summary.indisponibilidade_horas,
      destino_expurgo: summary.destino_expurgo || ev.destino_expurgo || 'HRD',
      classificacao: ev.classificacao || 'GUM',
      estagio: ev.estagio || (ev.auto_generated ? 'Auto (MPP)' : 'Planejado'),
      descricao: ev.descricao || '',
      descricao_breve: String(ev.descricao_breve || ev.descricao || '').trim(),
      descricao_completa: String(ev.descricao_completa || '').trim(),
      observacao: '',
      auto_generated: Boolean(ev.auto_generated)
    });
  }

  items.sort((a, b) => (
    String(a.data_inicio).localeCompare(String(b.data_inicio))
    || a.ugOrder - b.ugOrder
    || String(a.tipo_codigo).localeCompare(String(b.tipo_codigo))
  ));

  return items;
}

/** Monta o payload JSON completo esperado por POST/PUT /api/fid-simulator/scenarios. */
export function buildScenarioSavePayload(scenario, dados, { nomeOverride = null, descricaoOverride = null } = {}) {
  const usina = findUsinaInData(dados, { codCeg: scenario.cod_ceg, plantId: scenario.plantId });
  const codCeg = scenario.cod_ceg || usina?.cod_ceg || null;
  const plantId = scenario.plantId || usina?.plantId || null;
  const oficialExclusoes = normalizeOficialExclusoes(scenario.oficialExclusoes);
  const periodosReferencia = normalizarPeriodosReferencia(scenario.periodosReferencia || []);

  const config = {
    cod_ceg: codCeg,
    idRefPct: Number(scenario.idRefPct),
    periodosReferencia,
    incluirPlano: Boolean(scenario.incluirPlano),
    aplicarExpurgos: Boolean(scenario.aplicarExpurgos),
    edicoesManuais: scenario.edicoesManuais || {},
    mppExclusoes: (scenario.mppExclusoes || []).filter((r) => !r.cod_ceg || r.cod_ceg === codCeg)
  };
  if (oficialExclusoes.length) {
    config.oficialExclusoes = oficialExclusoes;
  }

  const eventos = (scenario.eventos || [])
    .filter((ev) => !ev.cod_ceg || !codCeg || ev.cod_ceg === codCeg)
    .map((ev) => {
      const preview = resumirManutencaoSimulada(ev, { aplicarExpurgos: scenario.aplicarExpurgos });
      return {
        _uid: ev._uid,
        ug: ev.ug,
        ugs: ev.ugs || (ev.ug === 'ALL' ? ['ALL'] : [Number(ev.ug)]),
        inicio: ev.data_inicio,
        termino: ev.data_fim,
        retorno_diario: Boolean(ev.retorno_diario || ev.partial_schedule),
        partial_schedule: normalizePartialSchedule(ev.partial_schedule),
        horas_brutas: preview.horas_brutas,
        expurgada: Boolean(ev.expurgada || preview.expurgo_horas > 0),
        expurgo_horas: preview.expurgo_horas,
        destino_expurgo: ev.destino_expurgo || 'HRD',
        campo_impacto: ev.campo_impacto,
        tipo: ev.campo_impacto,
        tipo_id: ev.tipo_id ?? null,
        tipo_codigo: ev.tipo_codigo || ev.campo_impacto,
        estagio: ev.estagio || (ev.auto_generated ? 'Auto (MPP)' : 'Planejado'),
        classificacao: ev.classificacao || 'GUM',
        descricao: ev.descricao || ''
      };
    });

  return {
    nome: String(nomeOverride ?? scenario.nome ?? '').trim().slice(0, 100),
    descricao: String(descricaoOverride ?? scenario.descricao ?? '').trim().slice(0, 240),
    plantId,
    cod_ceg: codCeg,
    mes_base: scenario.mes_base || dados?.mes_base || new Date().toISOString().slice(0, 7),
    horizonte_meses: Math.max(1, Number(scenario.horizonte_meses) || 24),
    id_referencia: Number(scenario.idRefPct) / 100,
    config,
    eventos
  };
}
