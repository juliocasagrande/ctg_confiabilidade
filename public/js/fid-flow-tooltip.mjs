/**
 * Atribuição de eventos (histórico ONS/SAGER + plano oficial + cenários + edições manuais)
 * e renderização de tooltip estilizada como Gantt para o gráfico Entrada / Saída (60m).
 */

import { escapeTooltipHtml } from './chart-tooltip.mjs?v=20261203-1';
import {
  mesDe,
  moverMes,
  horasMes,
  ratearManutencaoSimulada,
  buildEventDaySlices
} from './fid-engine.mjs?v=20261204-5';
import {
  getUgsForCeg,
  isOfficialEventExcluded,
  normalizeOficialExclusoes
} from './fid-scenario-model.mjs?v=20261204-5';

const GENERIC_SAGER_DESCRIPTIONS = new Set([
  'Desligamento programado (DPR)',
  'Desligamento em urgência (DUR)',
  'Desligamento automático (DAU)',
  'Desligamento em emergência (DEM)',
  'Restrição forçada (HEDF)',
  'Restrição programada (HEDP)',
  'Indisponibilidade registrada (ONS)'
]);

const HOUR_FORMATTERS = new Map();
function getHourFormatter(decimals) {
  let fmt = HOUR_FORMATTERS.get(decimals);
  if (!fmt) {
    fmt = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    HOUR_FORMATTERS.set(decimals, fmt);
  }
  return fmt;
}

const fmtHourVal = (v, decimals = 1) => (Number.isFinite(Number(v))
  ? getHourFormatter(decimals).format(Number(v))
  : '—');

const DIAS_MES_FIXO = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function diasNoMes(ano, mes) {
  if (mes === 2) return (ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0)) ? 29 : 28;
  return DIAS_MES_FIXO[mes] || 30;
}

const OFFICIAL_PRORATE_CACHE = new WeakMap();
const HISTORICAL_FLOW_CACHE = new WeakMap();
const VALID_FLOW_CAMPOS = new Set(['HDF', 'HEDF', 'HEDP', 'HDP']);

function formatUgLabel(ug) {
  if (ug === null || ug === undefined || ug === '') return 'Usina';
  const num = Number(ug);
  if (!Number.isFinite(num)) return String(ug);
  return `UG-${String(num).padStart(2, '0')}`;
}

function sortFlowEventsDesc(list) {
  return (list || [])
    .filter((item) => item && Number(item.horas) >= 0.05)
    .map((item) => ({
      ...item,
      horas: Number(Number(item.horas).toFixed(4))
    }))
    .sort((a, b) => (
      (b.horas - a.horas)
      || String(a.ug || '').localeCompare(String(b.ug || ''))
      || String(a.descricao || '').localeCompare(String(b.descricao || ''))
    ));
}

/** Rateia um evento do plano oficial por mês em O(meses) com cache por (ev, aplicarExpurgos). */
function prorateOfficialEventAllMonths(ev, aplicarExpurgos = true) {
  let byMode = OFFICIAL_PRORATE_CACHE.get(ev);
  if (!byMode) {
    byMode = { true: null, false: null };
    OFFICIAL_PRORATE_CACHE.set(ev, byMode);
  }
  const modeKey = aplicarExpurgos ? 'true' : 'false';
  if (byMode[modeKey]) return byMode[modeKey];

  const evIni = String(ev?.data_inicio || '').slice(0, 10);
  const evFim = String(ev?.data_fim || evIni).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(evIni) || !/^\d{4}-\d{2}-\d{2}$/.test(evFim)) {
    byMode[modeKey] = [];
    return byMode[modeKey];
  }

  const iniY = Number(evIni.slice(0, 4));
  const iniM = Number(evIni.slice(5, 7));
  const iniD = Number(evIni.slice(8, 10));
  const fimY = Number(evFim.slice(0, 4));
  const fimM = Number(evFim.slice(5, 7));
  const fimD = Number(evFim.slice(8, 10));
  const tIni = Date.UTC(iniY, iniM - 1, iniD);
  const tFim = Date.UTC(fimY, fimM - 1, fimD);
  if (Number.isNaN(tIni) || Number.isNaN(tFim) || tFim < tIni) {
    byMode[modeKey] = [];
    return byMode[modeKey];
  }

  const durOriginal = Math.round((tFim - tIni) / 86400000) + 1;
  const taxaPadrao = Boolean(ev.retorno_diario) ? 12 : 24;
  const horasBrutasRaw = ev.horas_brutas !== undefined && ev.horas_brutas !== null && ev.horas_brutas !== ''
    ? Number(ev.horas_brutas)
    : durOriginal * taxaPadrao;
  if (!Number.isFinite(horasBrutasRaw) || horasBrutasRaw <= 0) {
    byMode[modeKey] = [];
    return byMode[modeKey];
  }

  const { slices, hasExactTime } = buildEventDaySlices(ev, horasBrutasRaw, { expandirDuracaoFracionaria: true });
  let expRestante = aplicarExpurgos
    ? Math.min(horasBrutasRaw, Math.max(0, Number(ev.expurgo_horas) || 0))
    : 0;

  const out = [];
  if (hasExactTime) {
    const byMonth = new Map();
    for (let i = 0; i < slices.length; i += 1) {
      const { diaIso, hours } = slices[i];
      const expD = Math.min(hours, expRestante);
      const indD = Math.max(0, hours - expD);
      expRestante = Math.max(0, expRestante - expD);
      if (indD > 0) {
        const m = diaIso.slice(0, 7);
        byMonth.set(m, (byMonth.get(m) || 0) + indD);
      }
    }
    for (const [mes, horas] of byMonth.entries()) {
      out.push({ mes, horas });
    }
  } else {
    const maxBrutasOriginal = durOriginal * 24;
    const dur = horasBrutasRaw > maxBrutasOriginal + 1e-6
      ? Math.max(durOriginal, Math.ceil(horasBrutasRaw / 24 - 1e-9))
      : durOriginal;
    const taxaDia = Math.min(24, horasBrutasRaw / dur);

    let ano = iniY;
    let mesNum = iniM;
    let dia = iniD;
    let restantes = dur;
    while (restantes > 0) {
      const dim = diasNoMes(ano, mesNum);
      const diasMes = Math.min(restantes, dim - dia + 1);
      const totalBloco = diasMes * taxaDia;
      const expBloco = Math.min(totalBloco, expRestante);
      const indBloco = Math.max(0, totalBloco - expBloco);
      expRestante = Math.max(0, expRestante - expBloco);
      if (indBloco > 0) {
        out.push({ mes: `${ano}-${mesNum < 10 ? `0${mesNum}` : mesNum}`, horas: indBloco });
      }
      restantes -= diasMes;
      dia = 1;
      mesNum += 1;
      if (mesNum > 12) {
        mesNum = 1;
        ano += 1;
      }
    }
  }

  byMode[modeKey] = out;
  return out;
}

function prorateOfficialEventByMonth(ev, { aplicarExpurgos = true, minMes = null, maxMes = null } = {}) {
  const all = prorateOfficialEventAllMonths(ev, aplicarExpurgos);
  if (!minMes && !maxMes) return all;
  const filtered = [];
  for (let i = 0; i < all.length; i += 1) {
    const entry = all[i];
    if (minMes && entry.mes < minMes) continue;
    if (maxMes && entry.mes > maxMes) continue;
    filtered.push(entry);
  }
  return filtered;
}

function resolveSagerEventType(row, categoria) {
  const hdp = Number(row.hdp) || 0;
  const hedp = Number(row.hedp) || 0;
  const hdf = Number(row.hdf) || 0;
  const hedf = Number(row.hedf) || 0;
  const prog = Number(row.prog) || (hdp + hedp);
  const forc = Number(row.forc) || (hdf + hedf);
  if (hedf > 0 && hdf === 0 && prog === 0) return 'HEDF';
  if (hedp > 0 && hdp === 0 && forc === 0) return 'HEDP';
  if (row.estado && row.estado !== 'LIG') return String(row.estado).trim().toUpperCase();
  return categoria === 'forc' ? 'HDF' : 'HDP';
}

/**
 * Constrói um índice `Map<mes, FlowEventItem[]>` ordenado das maiores horas para as menores,
 * cobrindo tanto meses históricos (<= mes_base, via SAGER + `dados.horas`) quanto meses projetados
 * (> mes_base, via Plano Oficial filtrado + eventos simulados + reserva TEIFa + edições manuais).
 */
export function buildMonthlyFlowEventsIndex({
  dados,
  codCeg,
  horizonte = 24,
  proj = null,
  incluirPlano = true,
  aplicarExpurgos = true,
  mppExclusoes = [],
  oficialExclusoes = [],
  eventosSimulados = [],
  edicoesManuais = {},
  usedHdfReserve = false,
  hdfReserveHoursByMonth = null
} = {}) {
  const eventsByMonth = new Map();
  if (!dados || !codCeg) return eventsByMonth;

  const pushItem = (mes, item) => {
    if (!mes || !item || !(Number(item.horas) >= 0.05)) return;
    let bucket = eventsByMonth.get(mes);
    if (!bucket) {
      bucket = [];
      eventsByMonth.set(mes, bucket);
    }
    bucket.push(item);
  };

  const base = mesDe(dados.mes_base);
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, horizonte);
  const allPlantUgNums = getUgsForCeg(dados, codCeg).map((g) => Number(g.ug)).filter(Number.isFinite);
  const validUgSet = new Set(allPlantUgNums);
  const oficialExclusoesSet = new Set(normalizeOficialExclusoes(oficialExclusoes));

  // 1) Meses históricos (<= mes_base) + lista de eventos oficiais da usina — cacheados por (dados, codCeg, aplicarExpurgos)
  let dadosCache = HISTORICAL_FLOW_CACHE.get(dados);
  if (!dadosCache) {
    dadosCache = new Map();
    HISTORICAL_FLOW_CACHE.set(dados, dadosCache);
  }
  const sagerLen = Array.isArray(dados.sager_eventos) ? dados.sager_eventos.length : 0;
  const histCacheKey = `${codCeg}|${aplicarExpurgos ? 1 : 0}|${base}|${sagerLen}`;
  let cachedHist = dadosCache.get(histCacheKey);
  if (!cachedHist) {
    const histEventsByMonth = new Map();
    const pushHistItem = (mes, item) => {
      if (!mes || !item || !(Number(item.horas) >= 0.05)) return;
      let bucket = histEventsByMonth.get(mes);
      if (!bucket) {
        bucket = [];
        histEventsByMonth.set(mes, bucket);
      }
      bucket.push(item);
    };

    const officialBestByMonthUg = new Map();
    const officialListByMonth = new Map();
    const plantOfficialEvents = (dados.manutencoes_eventos || []).filter(
      (ev) => ev && ev.cod_ceg === codCeg && ev.ativa_no_plano !== false
    );
    for (const ev of plantOfficialEvents) {
      const ugNum = Number(ev.numero_ug);
      if (!Number.isFinite(ugNum)) continue;
      const desc = String(ev.descricao_breve || ev.descricao_completa || ev.tipo_manut || '').trim();
      const tipo = String(ev.tipo_manut || 'HDP').trim().toUpperCase();
      for (const { mes, horas } of prorateOfficialEventAllMonths(ev, aplicarExpurgos)) {
        if (horas < 0.05) continue;
        if (mes <= base) {
          const key = `${mes}|${ugNum}`;
          const prevBest = officialBestByMonthUg.get(key);
          if (!prevBest || horas > prevBest.horas) {
            officialBestByMonthUg.set(key, { tipo, desc, horas });
          }
          let list = officialListByMonth.get(mes);
          if (!list) {
            list = [];
            officialListByMonth.set(mes, list);
          }
          list.push({ ugNum, tipo, desc: desc || tipo, horas });
        }
      }
    }

    const histByMonthUg = new Map();
    const histTotalsByMonth = new Map();
    for (const h of (dados.horas || [])) {
      if (!h || h.cod_ceg !== codCeg) continue;
      const mes = mesDe(h.data);
      if (mes > base) continue;
      const prog = (Number(h.HDP) || 0) + (Number(h.HEDP) || 0);
      const forc = (Number(h.HDF) || 0) + (Number(h.HEDF) || 0);
      if (prog + forc <= 0) continue;

      let ugMap = histByMonthUg.get(mes);
      if (!ugMap) {
        ugMap = new Map();
        histByMonthUg.set(mes, ugMap);
      }
      const ugNum = Number(h.ug);
      const prevUg = ugMap.get(ugNum) || { prog: 0, forc: 0 };
      prevUg.prog += prog;
      prevUg.forc += forc;
      ugMap.set(ugNum, prevUg);

      const prevTot = histTotalsByMonth.get(mes) || { prog: 0, forc: 0, total: 0 };
      prevTot.prog += prog;
      prevTot.forc += forc;
      prevTot.total = prevTot.prog + prevTot.forc;
      histTotalsByMonth.set(mes, prevTot);
    }

    const sagerByMonth = new Map();
    for (const s of (dados.sager_eventos || [])) {
      if (!s || s.cod_ceg !== codCeg) continue;
      const mes = mesDe(s.mes);
      if (mes > base) continue;
      let list = sagerByMonth.get(mes);
      if (!list) {
        list = [];
        sagerByMonth.set(mes, list);
      }
      list.push(s);
    }

    const histMonths = new Set([...histTotalsByMonth.keys(), ...sagerByMonth.keys()]);
    for (const mes of histMonths) {
      const sagerList = sagerByMonth.get(mes) || [];
      const histTot = histTotalsByMonth.get(mes);
      const ugMap = histByMonthUg.get(mes);

      if (sagerList.length) {
        let sagerSum = 0;
        let sagerProg = 0;
        let sagerForc = 0;
        const sagerByUg = new Map();

        for (const s of sagerList) {
          const prog = Number(s.prog) || ((Number(s.hdp) || 0) + (Number(s.hedp) || 0));
          const forc = Number(s.forc) || ((Number(s.hdf) || 0) + (Number(s.hedf) || 0));
          const horas = prog + forc;
          if (horas < 0.05) continue;

          const categoria = forc >= prog ? 'forc' : 'prog';
          let tipo = resolveSagerEventType(s, categoria);
          let descricao = String(s.descricao || '').trim();
          if (categoria === 'prog' && s.ug != null && (!descricao || GENERIC_SAGER_DESCRIPTIONS.has(descricao))) {
            const planMatch = officialBestByMonthUg.get(`${mes}|${Number(s.ug)}`);
            if (planMatch?.desc) {
              descricao = planMatch.desc;
              if (planMatch.tipo) tipo = planMatch.tipo;
            }
          }

          pushHistItem(mes, {
            ug: s.ug != null ? formatUgLabel(s.ug) : (s.ug_str || 'Usina'),
            tipo,
            categoria,
            origem: 'ONS/SAGER',
            descricao: descricao || 'Indisponibilidade registrada (ONS)',
            horas,
            prog,
            forc
          });

          sagerSum += horas;
          sagerProg += prog;
          sagerForc += forc;
          if (s.ug != null) {
            const ugNum = Number(s.ug);
            const prev = sagerByUg.get(ugNum) || { prog: 0, forc: 0 };
            prev.prog += prog;
            prev.forc += forc;
            sagerByUg.set(ugNum, prev);
          }
        }

        if (histTot && histTot.total - sagerSum >= 0.5) {
          const residual = histTot.total - sagerSum;
          const resProg = Math.max(0, histTot.prog - sagerProg);
          const resForc = Math.max(0, histTot.forc - sagerForc);
          const categoria = resForc >= resProg ? 'forc' : 'prog';

          const ugResiduals = [];
          if (ugMap) {
            for (const [ugNum, hv] of ugMap.entries()) {
              const sv = sagerByUg.get(ugNum) || { prog: 0, forc: 0 };
              const diff = (hv.prog + hv.forc) - (sv.prog + sv.forc);
              if (diff >= 0.5) {
                ugResiduals.push({ ugNum, diff });
              }
            }
          }
          const singleUg = ugResiduals.length === 1 ? ugResiduals[0] : null;
          pushHistItem(mes, {
            ug: singleUg ? formatUgLabel(singleUg.ugNum) : 'Usina',
            tipo: singleUg ? (categoria === 'forc' ? 'HDF' : 'HDP') : 'ONS',
            categoria,
            origem: 'ONS',
            descricao: singleUg
              ? 'Outros registros / ajuste de fechamento ONS'
              : 'Outros desligamentos / ajustes de fechamento ONS',
            horas: residual,
            prog: resProg,
            forc: resForc
          });
        }
      } else if (ugMap) {
        const attrProgByUg = new Map();
        for (const off of (officialListByMonth.get(mes) || [])) {
          const ugHist = ugMap.get(off.ugNum);
          const already = attrProgByUg.get(off.ugNum) || 0;
          const avail = ugHist ? Math.max(0, ugHist.prog - already) : off.horas;
          const h = Math.min(off.horas, avail);
          if (h >= 0.05) {
            pushHistItem(mes, {
              ug: formatUgLabel(off.ugNum),
              tipo: off.tipo,
              categoria: 'prog',
              origem: 'Plano Oficial',
              descricao: off.desc,
              horas: h,
              prog: h,
              forc: 0
            });
            attrProgByUg.set(off.ugNum, already + h);
          }
        }
        for (const [ugNum, vals] of ugMap.entries()) {
          const remProg = Math.max(0, vals.prog - (attrProgByUg.get(ugNum) || 0));
          if (remProg >= 0.05) {
            pushHistItem(mes, {
              ug: formatUgLabel(ugNum),
              tipo: 'HDP',
              categoria: 'prog',
              origem: 'Histórico ONS',
              descricao: 'Indisponibilidade programada (ONS)',
              horas: remProg,
              prog: remProg,
              forc: 0
            });
          }
          if (vals.forc >= 0.05) {
            pushHistItem(mes, {
              ug: formatUgLabel(ugNum),
              tipo: 'HDF',
              categoria: 'forc',
              origem: 'Histórico ONS',
              descricao: 'Indisponibilidade forçada (ONS)',
              horas: vals.forc,
              prog: 0,
              forc: vals.forc
            });
          }
        }
      }
    }

    for (const [mes, list] of histEventsByMonth.entries()) {
      const sorted = sortFlowEventsDesc(list);
      if (sorted.length) histEventsByMonth.set(mes, sorted);
      else histEventsByMonth.delete(mes);
    }

    cachedHist = { histEventsByMonth, plantOfficialEvents };
    dadosCache.set(histCacheKey, cachedHist);
  }

  for (const [mes, sortedList] of cachedHist.histEventsByMonth.entries()) {
    eventsByMonth.set(mes, sortedList);
  }
  const plantOfficialEvents = cachedHist.plantOfficialEvents;

  // 2) Meses projetados (> mes_base)
  const cellSingleItems = new Map();
  const cellAllUgAttr = new Map();

  const registerSingleCellItem = (mes, ugNum, item) => {
    const key = `${mes}|${ugNum}`;
    let arr = cellSingleItems.get(key);
    if (!arr) {
      arr = [];
      cellSingleItems.set(key, arr);
    }
    arr.push(item);
    pushItem(mes, item);
  };

  if (incluirPlano) {
    const activeRules = (mppExclusoes || []).filter((r) => !r.cod_ceg || r.cod_ceg === codCeg);
    let hasDetailedOfficial = false;
    for (const ev of plantOfficialEvents) {
      const ugNum = Number(ev.numero_ug);
      if (validUgSet.size && !validUgSet.has(ugNum)) continue;
      hasDetailedOfficial = true;
      if (isOfficialEventExcluded(ev, { codCeg, mppExclusoes: activeRules, oficialExclusoesSet })) continue;
      const desc = String(ev.descricao_breve || ev.descricao_completa || ev.tipo_manut || 'Manutenção programada').trim();
      const tipo = String(ev.tipo_manut || 'HDP').trim().toUpperCase();
      const campoRaw = String(ev.campo_impacto || tipo).trim().toUpperCase();
      const campo = VALID_FLOW_CAMPOS.has(campoRaw) ? campoRaw : 'HDP';
      const isForc = campo === 'HDF' || campo === 'HEDF';
      for (const { mes, horas } of prorateOfficialEventByMonth(ev, { aplicarExpurgos, minMes: mesMin, maxMes: mesMax })) {
        if (horas < 0.05) continue;
        if (edicoesManuais?.[`${mes}|${ugNum}`] === null) continue;
        registerSingleCellItem(mes, ugNum, {
          ug: formatUgLabel(ugNum),
          tipo,
          categoria: isForc ? 'forc' : 'prog',
          origem: 'Plano Oficial',
          descricao: desc,
          horas,
          prog: isForc ? 0 : horas,
          forc: isForc ? horas : 0
        });
      }
    }

    // Fallback para fixtures que só preenchem `manutencoes_mensal`
    if (!hasDetailedOfficial) {
      for (const row of (dados.manutencoes_mensal || [])) {
        if (!row || row.cod_ceg !== codCeg) continue;
        const mes = mesDe(row.mes);
        if (mes < mesMin || mes > mesMax) continue;
        const ugNum = Number(row.ug);
        if (!Number.isFinite(ugNum) || (validUgSet.size && !validUgSet.has(ugNum))) continue;
        if (edicoesManuais?.[`${mes}|${ugNum}`] === null) continue;
        const hdpBase = (Number(row.hdp_programado) || 0) + (Number(row.hedp_programado) || 0);
        const hdfBase = (Number(row.hdf_forcado) || 0) + (Number(row.hedf_forcado) || 0);
        const exp = aplicarExpurgos ? 0 : ((Number(row.hrd_expurgado) || 0) + (Number(row.hdce_expurgado) || 0));
        const hp = horasMes(mes);
        const progHoras = Math.min(hp, hdpBase + exp);
        const forcHoras = Math.min(Math.max(0, hp - progHoras), hdfBase);
        const tipo = String(row.tipos_manut || 'HDP').trim().toUpperCase();
        if (progHoras >= 0.05) {
          registerSingleCellItem(mes, ugNum, {
            ug: formatUgLabel(ugNum),
            tipo,
            categoria: 'prog',
            origem: 'Plano Oficial',
            descricao: row.tipos_manut ? `Manutenção ${row.tipos_manut}` : 'Manutenção programada (Plano)',
            horas: progHoras,
            prog: progHoras,
            forc: 0
          });
        }
        if (forcHoras >= 0.05) {
          registerSingleCellItem(mes, ugNum, {
            ug: formatUgLabel(ugNum),
            tipo: tipo || 'HDF',
            categoria: 'forc',
            origem: 'Plano Oficial',
            descricao: row.tipos_manut ? `Saída forçada ${row.tipos_manut}` : 'Saída forçada (Plano)',
            horas: forcHoras,
            prog: 0,
            forc: forcHoras
          });
        }
      }
    }
  }

  for (const ev of (eventosSimulados || [])) {
    if (!ev || (ev.cod_ceg && ev.cod_ceg !== codCeg)) continue;
    let rateio;
    try {
      rateio = ratearManutencaoSimulada(ev, { aplicarExpurgos, mesMin, mesMax });
    } catch {
      continue;
    }
    const targetUgs = ev.ug === 'ALL'
      ? allPlantUgNums
      : [Number(ev.ug)].filter((u) => Number.isFinite(u) && (!validUgSet.size || validUgSet.has(u)));
    if (!targetUgs.length) continue;

    const tipo = String(ev.tipo_codigo || ev.campo_impacto || 'HDP').trim().toUpperCase();
    const origem = ev.auto_generated ? 'Auto (MPP)' : 'Simulado';
    const desc = String(ev.descricao || ev.tipo_codigo || 'Evento simulado').trim();

    for (const m of (rateio.meses || [])) {
      const activeUgs = targetUgs.filter((ugNum) => edicoesManuais?.[`${m.mes}|${ugNum}`] !== null);
      if (!activeUgs.length) continue;
      const progPerUg = (Number(m.HDP) || 0) + (Number(m.HEDP) || 0);
      const forcPerUg = (Number(m.HDF) || 0) + (Number(m.HEDF) || 0);
      const totalPerUg = progPerUg + forcPerUg;
      if (totalPerUg < 0.05) continue;

      if (ev.ug === 'ALL') {
        const mult = activeUgs.length;
        pushItem(m.mes, {
          ug: `Todas UGs (${mult})`,
          tipo,
          categoria: forcPerUg >= progPerUg ? 'forc' : 'prog',
          origem,
          descricao: desc,
          horas: totalPerUg * mult,
          prog: progPerUg * mult,
          forc: forcPerUg * mult
        });
        for (const ugNum of activeUgs) {
          const key = `${m.mes}|${ugNum}`;
          const prev = cellAllUgAttr.get(key) || { prog: 0, forc: 0 };
          prev.prog += progPerUg;
          prev.forc += forcPerUg;
          cellAllUgAttr.set(key, prev);
        }
      } else {
        registerSingleCellItem(m.mes, activeUgs[0], {
          ug: formatUgLabel(activeUgs[0]),
          tipo,
          categoria: forcPerUg >= progPerUg ? 'forc' : 'prog',
          origem,
          descricao: desc,
          horas: totalPerUg,
          prog: progPerUg,
          forc: forcPerUg
        });
      }
    }
  }

  if (usedHdfReserve && hdfReserveHoursByMonth) {
    const entries = hdfReserveHoursByMonth instanceof Map
      ? [...hdfReserveHoursByMonth.entries()]
      : Object.entries(hdfReserveHoursByMonth);
    for (const [mes, totalReserve] of entries) {
      const val = Number(totalReserve) || 0;
      if (val >= 0.05) {
        pushItem(mesDe(mes), {
          ug: 'Usina',
          tipo: 'HDF',
          categoria: 'forc',
          origem: 'Reserva TEIFa',
          descricao: 'Reserva de parada forçada (TEIFa × HP)',
          horas: val,
          prog: 0,
          forc: val
        });
      }
    }
  }

  // Reconciliação com o resultado final de `proj.plano` (teto 24h/dia, sobreposições e edições manuais)
  for (const cell of (proj?.plano || [])) {
    const mes = mesDe(cell.mes);
    const ugNum = Number(cell.ug);
    const key = `${mes}|${ugNum}`;
    const actProg = (Number(cell.HDP) || 0) + (Number(cell.HEDP) || 0);
    const actForc = (Number(cell.HDF) || 0) + (Number(cell.HEDF) || 0);
    const allUg = cellAllUgAttr.get(key) || { prog: 0, forc: 0 };
    const singleItems = cellSingleItems.get(key) || [];

    let singleProgSum = 0;
    let singleForcSum = 0;
    for (let sIdx = 0; sIdx < singleItems.length; sIdx += 1) {
      singleProgSum += singleItems[sIdx].prog || 0;
      singleForcSum += singleItems[sIdx].forc || 0;
    }

    const targetSingleProg = Math.max(0, actProg - allUg.prog);
    if (singleProgSum > targetSingleProg + 0.05 && singleProgSum > 0) {
      const ratio = targetSingleProg / singleProgSum;
      singleProgSum = 0;
      for (let sIdx = 0; sIdx < singleItems.length; sIdx += 1) {
        const it = singleItems[sIdx];
        it.prog = (it.prog || 0) * ratio;
        it.horas = (it.prog || 0) + (it.forc || 0);
        singleProgSum += it.prog;
      }
    }

    const targetSingleForc = Math.max(0, actForc - allUg.forc);
    if (singleForcSum > targetSingleForc + 0.05 && singleForcSum > 0) {
      const ratio = targetSingleForc / singleForcSum;
      singleForcSum = 0;
      for (let sIdx = 0; sIdx < singleItems.length; sIdx += 1) {
        const it = singleItems[sIdx];
        it.forc = (it.forc || 0) * ratio;
        it.horas = (it.prog || 0) + (it.forc || 0);
        singleForcSum += it.forc;
      }
    }

    const manualSlot = edicoesManuais?.[key];
    if (manualSlot && manualSlot !== null) {
      const diffProg = actProg - (allUg.prog + singleProgSum);
      if (diffProg >= 0.05) {
        pushItem(mes, {
          ug: formatUgLabel(ugNum),
          tipo: 'HDP',
          categoria: 'prog',
          origem: 'Manual',
          descricao: 'Edição manual de horas programadas',
          horas: diffProg,
          prog: diffProg,
          forc: 0
        });
      }

      const hasExplicitManualForc = (Number(manualSlot.HDF) || 0) > 0 || (Number(manualSlot.HEDF) || 0) > 0;
      const diffForc = actForc - (allUg.forc + singleForcSum);
      if (diffForc >= 0.05 && (!usedHdfReserve || hasExplicitManualForc)) {
        pushItem(mes, {
          ug: formatUgLabel(ugNum),
          tipo: 'HDF',
          categoria: 'forc',
          origem: 'Manual',
          descricao: 'Edição manual de horas forçadas',
          horas: diffForc,
          prog: 0,
          forc: diffForc
        });
      }
    }
  }

  for (const [mes, list] of eventsByMonth.entries()) {
    if (mes <= base) continue;
    const sorted = sortFlowEventsDesc(list);
    if (sorted.length) {
      eventsByMonth.set(mes, sorted);
    } else {
      eventsByMonth.delete(mes);
    }
  }

  return eventsByMonth;
}

/**
 * Configuração base do tooltip do ECharts para o gráfico Entrada / Saída,
 * removendo a caixa padrão do ECharts para exibir diretamente o cartão `.flow-tooltip` estilo Gantt.
 */
export function flowTooltipChrome({ mob = false, chartDom = null } = {}) {
  const cfg = {
    trigger: 'axis',
    axisPointer: { type: 'shadow' },
    renderMode: 'html',
    transitionDuration: 0,
    appendToBody: !mob,
    confine: mob,
    padding: 0,
    backgroundColor: 'transparent',
    borderColor: 'transparent',
    borderWidth: 0,
    extraCssText: 'box-shadow: none; background: transparent; border: 0; padding: 0; z-index: 9999; pointer-events: none; white-space: normal;'
  };

  if (!mob && chartDom) {
    // Cache leve de geometria no próprio elemento (invalidado em scroll/resize/pointerenter) para evitar forced reflow no mousemove
    if (!chartDom.__flowTipGeo) {
      const geo = { box: null, vw: 0, vh: 0, stamp: 0 };
      chartDom.__flowTipGeo = geo;
      if (typeof window !== 'undefined') {
        const invalidateBox = () => { geo.box = null; };
        if (typeof chartDom.addEventListener === 'function') {
          chartDom.addEventListener('pointerenter', invalidateBox, { passive: true });
        }
        if (typeof window.addEventListener === 'function') {
          window.addEventListener('resize', invalidateBox, { passive: true });
          window.addEventListener('scroll', invalidateBox, { passive: true, capture: true });
        }
      }
    }
    const geo = chartDom.__flowTipGeo;
    cfg.position = (point, _params, dom, _rect, size) => {
      if (typeof window === 'undefined' || !chartDom.getBoundingClientRect) {
        return [Math.round(point[0] + 12), Math.round(point[1] + 12)];
      }
      const now = performance.now();
      if (!geo.box || now - geo.stamp > 250) {
        geo.box = chartDom.getBoundingClientRect();
        geo.vw = (typeof document !== 'undefined' && document.documentElement?.clientWidth) || window.innerWidth;
        geo.vh = (typeof document !== 'undefined' && document.documentElement?.clientHeight) || window.innerHeight;
        geo.stamp = now;
      }
      const box = geo.box;
      const clientX = box.left + point[0];
      const clientY = box.top + point[1];
      const vw = geo.vw;
      const vh = geo.vh;
      const contentSize = size?.contentSize || [490, 360];
      const w = Math.max(dom?.offsetWidth || 0, contentSize[0] || 0) || 490;
      const h = Math.max(dom?.offsetHeight || 0, contentSize[1] || 0) || 360;
      const gap = 12;
      const margin = 10;

      let left = clientX + gap;
      if (left + w > vw - margin) {
        left = clientX - w - gap;
      }
      left = Math.max(margin, Math.min(left, Math.max(margin, vw - w - margin)));

      let top = clientY - Math.min(40, h * 0.15);
      if (top + h > vh - margin) {
        top = clientY - h - gap;
      }
      top = Math.max(margin, Math.min(top, Math.max(margin, vh - h - margin)));

      // ECharts com appendToBody: true soma box.left/box.top ao retornar de position;
      // descontar box.left/box.top aqui evita duplo deslocamento e garante pixels inteiros no viewport.
      return [Math.round(left) - box.left, Math.round(top) - box.top];
    };
  }

  return cfg;
}

function renderEventSection({
  toneClass,
  sign,
  heading,
  totalHours,
  events,
  limit,
  emptyMessage,
  alreadySorted = false
}) {
  const sorted = alreadySorted ? (events || []) : sortFlowEventsDesc(events);
  const visible = sorted.slice(0, limit);
  const hidden = sorted.slice(limit);
  const hiddenSum = hidden.reduce((acc, ev) => acc + (Number(ev.horas) || 0), 0);
  const totalTxt = totalHours > 0.05
    ? `${sign}${fmtHourVal(totalHours, 1)} h·UG`
    : '0,0 h·UG';

  const rowsHtml = visible.length
    ? visible.map((ev) => {
      const originBadge = ev.origem && ev.origem !== 'Plano Oficial' && ev.origem !== 'ONS/SAGER' && ev.origem !== 'Histórico ONS'
        ? `<span class="flow-tip-origin">${escapeTooltipHtml(ev.origem)}</span>`
        : '';
      const typeClass = ev.categoria === 'forc' ? 'is-forc' : 'is-prog';
      return `
        <div class="flow-tip-event">
          <span class="flow-tip-ug">${escapeTooltipHtml(ev.ug || 'Usina')}</span>
          <span class="flow-tip-type ${typeClass}">${escapeTooltipHtml(ev.tipo || 'HDP')}</span>
          ${originBadge}
          <span class="flow-tip-desc" title="${escapeTooltipHtml(ev.descricao)}">${escapeTooltipHtml(ev.descricao)}</span>
          <strong class="flow-tip-val ${sign === '+' ? 'is-pos' : 'is-neg'}">${sign}${fmtHourVal(ev.horas, 1)} h</strong>
        </div>`;
    }).join('')
    : `<div class="flow-tip-empty">${escapeTooltipHtml(emptyMessage)}</div>`;

  const moreHtml = hidden.length
    ? `<div class="flow-tip-more">+ ${hidden.length} outro${hidden.length === 1 ? '' : 's'} evento${hidden.length === 1 ? '' : 's'} (${sign}${fmtHourVal(hiddenSum, 1)} h)</div>`
    : '';

  return `
    <div class="flow-tip-section ${toneClass}">
      <div class="flow-tip-sec-head">
        <span class="flow-tip-sec-title">
          <span class="flow-tip-dot" aria-hidden="true"></span>
          <span>${escapeTooltipHtml(heading)}</span>
        </span>
        <strong class="flow-tip-sec-total ${sign === '+' ? 'is-pos' : 'is-neg'}">${escapeTooltipHtml(totalTxt)}</strong>
      </div>
      <div class="flow-tip-events">${rowsHtml}</div>
      ${moreHtml}
    </div>`;
}

/**
 * Renderiza o cartão HTML estilo Gantt para a tooltip do gráfico Entrada / Saída (60m),
 * separando os eventos de impacto positivo (saída -60m) e negativo (entrada no mês),
 * ordenados das maiores horas para as menores.
 */
export function renderFlowImpactTooltip({
  plantName = '',
  monthLabel = '',
  leavingMonthLabel = '',
  subtitle = 'Fluxo na janela móvel de 60 meses',
  saindoTotal = 0,
  saindoProg = 0,
  saindoForc = 0,
  entrandoTotal = 0,
  entrandoProg = 0,
  entrandoForc = 0,
  saldoMensal = 0,
  saldoAcumulado = null,
  saldoAcumuladoDias = null,
  fidBruto = null,
  leavingEvents = [],
  enteringEvents = [],
  maxEventsPerSection = 6,
  isDark = false
} = {}) {
  const net = Number(saldoMensal) || 0;
  const isPos = net > 0.05;
  const isNeg = net < -0.05;
  const accentColor = isPos
    ? (isDark ? '#4ade80' : '#157a43')
    : isNeg
      ? (isDark ? '#f87171' : '#c0342b')
      : (isDark ? '#3eb4e4' : '#005bac');
  const netSign = net > 0 ? '+' : '';
  const statusTag = isPos ? 'Positivo' : isNeg ? 'Negativo' : 'Neutro';
  const badgeText = `${netSign}${fmtHourVal(net, 1)} h · ${statusTag}`;
  const badgeTone = isPos ? 'is-pos' : isNeg ? 'is-neg' : 'is-neutral';

  const leavingSorted = sortFlowEventsDesc(leavingEvents);
  const enteringSorted = sortFlowEventsDesc(enteringEvents);
  const leavingLimit = enteringSorted.length === 0 ? maxEventsPerSection + 3 : maxEventsPerSection;
  const enteringLimit = leavingSorted.length === 0 ? maxEventsPerSection + 3 : maxEventsPerSection;

  const detSaindo = Number(saindoForc) > 0.05
    ? `Prog ${fmtHourVal(saindoProg, 1)} · Forç ${fmtHourVal(saindoForc, 1)}`
    : '';
  const detEntrando = Number(entrandoForc) > 0.05
    ? `Prog ${fmtHourVal(entrandoProg, 1)} · Forç ${fmtHourVal(entrandoForc, 1)}`
    : '';

  const hasFoot = (saldoAcumulado !== null && saldoAcumulado !== undefined && Number.isFinite(Number(saldoAcumulado)))
    || Number.isFinite(Number(fidBruto));
  const acumVal = Number(saldoAcumulado);
  const acumSign = acumVal > 0 ? '+' : '';
  const acumTone = acumVal >= 0 ? 'folga' : 'déficit';
  const diasTxt = Number.isFinite(Number(saldoAcumuladoDias))
    ? ` (${fmtHourVal(Math.abs(Number(saldoAcumuladoDias)), 1)} d-UG ${acumTone})`
    : '';
  const fidVal = Number(fidBruto);
  const fidHtml = Number.isFinite(fidVal)
    ? `<div class="flow-tip-kv">
        <span>FID Bruto</span>
        <strong class="${fidVal >= 1 ? 'is-pos' : 'is-neg'}">${fmtHourVal(fidVal, 4)}</strong>
      </div>`
    : '';
  const acumHtml = Number.isFinite(acumVal)
    ? `<div class="flow-tip-kv">
        <span>Saldo acumulado (FID = 1)</span>
        <strong class="${acumVal >= 0 ? 'is-pos' : 'is-neg'}">${acumSign}${fmtHourVal(acumVal, 1)} h·UG${escapeTooltipHtml(diasTxt)}</strong>
      </div>`
    : '';

  return `
    <div class="flow-tooltip ${isDark ? 'is-dark' : ''}" style="--tip-accent:${escapeTooltipHtml(accentColor)};">
      <div class="flow-tip-head">
        <strong class="flow-tip-title">${escapeTooltipHtml(`${plantName} · ${monthLabel}`)}</strong>
        <span class="flow-tip-badge ${badgeTone}">${escapeTooltipHtml(badgeText)}</span>
      </div>
      ${subtitle ? `<div class="flow-tip-sub">${escapeTooltipHtml(subtitle)}</div>` : ''}
      <div class="flow-tip-kpis">
        <div class="flow-tip-kpi">
          <span>Saindo (${escapeTooltipHtml(leavingMonthLabel)})</span>
          <strong class="is-pos">+${fmtHourVal(saindoTotal, 1)} h</strong>
          ${detSaindo ? `<small>${escapeTooltipHtml(detSaindo)}</small>` : ''}
        </div>
        <div class="flow-tip-kpi">
          <span>Entrando (${escapeTooltipHtml(monthLabel)})</span>
          <strong class="is-neg">-${fmtHourVal(entrandoTotal, 1)} h</strong>
          ${detEntrando ? `<small>${escapeTooltipHtml(detEntrando)}</small>` : ''}
        </div>
        <div class="flow-tip-kpi">
          <span>Variação líquida</span>
          <strong class="${isPos ? 'is-pos' : isNeg ? 'is-neg' : ''}">${netSign}${fmtHourVal(net, 1)} h</strong>
        </div>
      </div>
      ${renderEventSection({
        toneClass: 'is-positive',
        sign: '+',
        heading: `Impacto positivo · Saída (${leavingMonthLabel}, -60m)`,
        totalHours: Number(saindoTotal) || 0,
        events: leavingSorted,
        limit: leavingLimit,
        emptyMessage: 'Nenhuma indisponibilidade saindo da janela.',
        alreadySorted: true
      })}
      ${renderEventSection({
        toneClass: 'is-negative',
        sign: '-',
        heading: `Impacto negativo · Entrada (${monthLabel})`,
        totalHours: Number(entrandoTotal) || 0,
        events: enteringSorted,
        limit: enteringLimit,
        emptyMessage: 'Nenhuma indisponibilidade entrando neste mês.',
        alreadySorted: true
      })}
      ${hasFoot ? `<div class="flow-tip-foot">${acumHtml}${fidHtml}</div>` : ''}
    </div>
  `;
}
