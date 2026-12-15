/**
 * Motor matemático de disponibilidade (TEIFa, TEIP, ID, FID), projeção em janela móvel
 * de 60 meses, margem de segurança (Headroom) e projeção SIN 2028 por faixas.
 *
 * Portado integralmente de disponibilidade_ctg/scripts/painel/motor.js (fonte da verdade).
 * Meses são sempre strings 'YYYY-MM', sem fuso horário local.
 */

import {
  calculatePartialScheduleHours,
  normalizePartialSchedule
} from './partial-schedule.mjs?v=20261209-1';

export const CAMPOS = ['HDP', 'HDF', 'HEDP', 'HEDF', 'HRD', 'HDCE'];

export const mesDe = (valor) => String(valor).slice(0, 7);

export function idReferenciaPadraoPct(idReferencia) {
  return Number((idReferencia * 100).toFixed(4));
}

const HORAS_MES_CACHE = new Map();
const DIAS_MES_FIXO = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function diasNoMes(ano, mes) {
  if (mes === 2) {
    return (ano % 4 === 0 && (ano % 100 !== 0 || ano % 400 === 0)) ? 29 : 28;
  }
  return DIAS_MES_FIXO[mes] || 30;
}

const VALID_IMPACT_FIELDS = new Set(['HDP', 'HDF', 'HEDP', 'HEDF']);
const round6 = (v) => Math.round(v * 1e6) / 1e6;

export function moverMes(mes, deslocamento) {
  const s = mesDe(mes);
  const ano = Number(s.slice(0, 4));
  const numero = Number(s.slice(5, 7));
  const total = ano * 12 + numero - 1 + deslocamento;
  const y = Math.floor(total / 12);
  const m = ((total % 12) + 12) % 12 + 1;
  return `${y}-${m < 10 ? `0${m}` : m}`;
}

export function horasMes(mes) {
  const key = mesDe(mes);
  const cached = HORAS_MES_CACHE.get(key);
  if (cached !== undefined) return cached;
  const a = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  const horas = diasNoMes(a, m) * 24;
  HORAS_MES_CACHE.set(key, horas);
  return horas;
}

const USINAS_IDX = new WeakMap();
const HORAS_IDX = new WeakMap();
const MENSAL_IDX = new WeakMap();
const MANUT_MENSAL_IDX = new WeakMap();

function getUsinaIndexed(usinas, ceg) {
  if (!Array.isArray(usinas)) return undefined;
  let entry = USINAS_IDX.get(usinas);
  if (!entry || entry.length !== usinas.length) {
    const map = new Map();
    for (let i = 0; i < usinas.length; i += 1) {
      const u = usinas[i];
      if (u && !map.has(u.cod_ceg)) map.set(u.cod_ceg, u);
    }
    entry = { length: usinas.length, map };
    USINAS_IDX.set(usinas, entry);
  }
  return entry.map.get(ceg);
}

function getUgsAtMonthIndexed(horas, ceg, targetMes) {
  if (!Array.isArray(horas)) return [];
  let entry = HORAS_IDX.get(horas);
  if (!entry || entry.length !== horas.length) {
    entry = { length: horas.length, byMonth: new Map() };
    HORAS_IDX.set(horas, entry);
  }
  let monthMap = entry.byMonth.get(targetMes);
  if (!monthMap) {
    monthMap = new Map();
    for (let i = 0; i < horas.length; i += 1) {
      const h = horas[i];
      if (!h || mesDe(h.data) !== targetMes) continue;
      let list = monthMap.get(h.cod_ceg);
      if (!list) {
        list = [];
        monthMap.set(h.cod_ceg, list);
      }
      list.push({ ug: h.ug, potencia_mw: h.potencia_ug_mw });
    }
    entry.byMonth.set(targetMes, monthMap);
  }
  return monthMap.get(ceg) || [];
}

export function getProjectionUnits(dados, ceg, base = dados.mes_base) {
  const units = getUgsAtMonthIndexed(dados.horas, ceg, base);
  return units.length || base === dados.mes_base
    ? units
    : getUgsAtMonthIndexed(dados.horas, ceg, dados.mes_base);
}

function getMensalIndexed(mensal, ceg) {
  if (!Array.isArray(mensal)) return [];
  let entry = MENSAL_IDX.get(mensal);
  if (!entry || entry.length !== mensal.length) {
    const map = new Map();
    for (let i = 0; i < mensal.length; i += 1) {
      const m = mensal[i];
      if (!m) continue;
      let list = map.get(m.cod_ceg);
      if (!list) {
        list = [];
        map.set(m.cod_ceg, list);
      }
      list.push({
        mes: mesDe(m.mes),
        valido: m.mes_valido,
        nf: m.numerador_teifa,
        df: m.denominador_teifa,
        np: m.numerador_teip,
        dp: m.denominador_teip
      });
    }
    entry = { length: mensal.length, map };
    MENSAL_IDX.set(mensal, entry);
  }
  return entry.map.get(ceg) || [];
}

function getManutMensalIndexed(lista, ceg) {
  if (!Array.isArray(lista)) return [];
  let entry = MANUT_MENSAL_IDX.get(lista);
  if (!entry || entry.length !== lista.length) {
    const map = new Map();
    for (let i = 0; i < lista.length; i += 1) {
      const item = lista[i];
      if (!item) continue;
      let bucket = map.get(item.cod_ceg);
      if (!bucket) {
        bucket = [];
        map.set(item.cod_ceg, bucket);
      }
      bucket.push(item);
    }
    entry = { length: lista.length, map };
    MANUT_MENSAL_IDX.set(lista, entry);
  }
  return entry.map.get(ceg) || [];
}

export function indicadores(nf, df, np, dp, idRef, valido) {
  const teifa = valido && df > 0 ? nf / df : null;
  const teip = valido && dp > 0 ? np / dp : null;
  const id = teifa !== null && teip !== null ? (1 - teifa) * (1 - teip) : null;
  const fid = id !== null && idRef > 0 ? id / idRef : null;
  return {
    teifa,
    teip,
    id_verificado: id,
    fid_bruto: fid,
    fid_mra: fid === null ? null : Math.min(1, fid)
  };
}

/** Mudanças entram em vigor no mês informado, até a próxima mudança. */
export function normalizarPeriodosReferencia(periodos = []) {
  if (!Array.isArray(periodos)) throw new Error('Os períodos de referência devem ser uma lista.');
  const meses = new Set();
  return periodos.map((periodo) => {
    const inicio = periodo?.inicio;
    const idRefPct = periodo?.idRefPct;
    if (typeof inicio !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(inicio)) {
      throw new Error('Informe um mês de início válido para cada referência.');
    }
    if (meses.has(inicio)) throw new Error('Há mais de uma referência começando no mesmo mês.');
    meses.add(inicio);
    if (!Number.isFinite(idRefPct) || idRefPct <= 0 || idRefPct > 100) {
      throw new Error('O ID de referência de cada período deve ser maior que 0 e até 100%.');
    }
    return { inicio, idRefPct };
  }).sort((a, b) => a.inicio.localeCompare(b.inicio));
}

/** Recebe períodos previamente validados e ordenados. */
export function referenciaNoMes(mes, idRef, periodos = []) {
  let referencia = idRef;
  for (const periodo of periodos) {
    if (periodo.inicio > mes) break;
    referencia = periodo.idRefPct / 100;
  }
  return referencia;
}

export function projetar(dados, ceg, horizonte, edicoes = {}, idRef = undefined, mesBase = undefined, periodosReferencia = [], opcoes = {}) {
  if (!Number.isInteger(horizonte) || horizonte < 1) {
    throw new Error('Informe um horizonte válido (mínimo 1 mês).');
  }
  const usina = getUsinaIndexed(dados.usinas, ceg);
  if (!usina) throw new Error('Selecione uma usina para simular.');
  if (idRef === undefined) idRef = usina.id_referencia;
  if (!Number.isFinite(idRef) || idRef <= 0 || idRef > 1) {
    throw new Error('O ID de referência deve ser maior que 0 e até 100%.');
  }
  const includePlano = opcoes.includePlano !== false;
  const includeMargemPorMes = opcoes.includeMargemPorMes !== false;
  const includeMargemFinal = opcoes.includeMargemFinal !== false;
  const periodos = normalizarPeriodosReferencia(periodosReferencia);
  const base = mesBase ? mesDe(mesBase) : dados.mes_base;
  const ugs = getProjectionUnits(dados, ceg, base);
  if (!ugs.length || ugs.some((u) => !Number.isFinite(u.potencia_mw) || u.potencia_mw <= 0)) {
    throw new Error('Potência das UGs incompleta.');
  }
  const ugsLen = ugs.length;
  let potTotal = 0;
  for (let uIdx = 0; uIdx < ugsLen; uIdx += 1) potTotal += ugs[uIdx].potencia_mw;
  const potMedia = potTotal / ugsLen;
  const serie = getMensalIndexed(dados.mensal, ceg).filter((m) => m.mes <= base);
  const resultados = new Array(horizonte);
  const plano = [];
  let margemFinal = null;

  // Janela deslizante O(1) por mês: mantém a soma dos elementos em [left..right] com mes >= inicio
  const firstMes = moverMes(base, 1);
  const firstInicio = moverMes(firstMes, -59);
  let left = 0;
  while (left < serie.length && serie[left].mes < firstInicio) left += 1;
  let winValidos = 0;
  let winNF = 0;
  let winDF = 0;
  let winNP = 0;
  let winDP = 0;
  for (let j = left; j < serie.length; j += 1) {
    const m = serie[j];
    if (m.valido) winValidos += 1;
    winNF += m.nf ?? 0;
    winDF += m.df ?? 0;
    winNP += m.np ?? 0;
    winDP += m.dp ?? 0;
  }

  let periodoIdx = 0;
  let referenciaAtual = idRef;
  const hasEdicoes = edicoes && typeof edicoes === 'object' && Object.keys(edicoes).length > 0;

  for (let i = 1; i <= horizonte; i += 1) {
    const mes = moverMes(base, i);
    const hp = horasMes(mes);
    let nf = 0;
    let df = 0;
    let np = 0;
    let dp = 0;
    if (!hasEdicoes && !includePlano) {
      df = potTotal * hp;
      dp = df;
    } else {
      for (let uIdx = 0; uIdx < ugsLen; uIdx += 1) {
        const ug = ugs[uIdx];
        const p = ug.potencia_mw;
        const entrada = hasEdicoes ? edicoes[`${mes}|${ug.ug}`] : undefined;
        if (entrada === undefined) {
          const pHp = p * hp;
          df += pHp;
          dp += pHp;
          if (includePlano) {
            plano.push({ mes, ug: ug.ug, potencia_ug_mw: p, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0, HP: hp, HS: hp });
          }
          continue;
        }
        const HDP = entrada.HDP ?? 0;
        const HDF = entrada.HDF ?? 0;
        const HEDP = entrada.HEDP ?? 0;
        const HEDF = entrada.HEDF ?? 0;
        const HRD = entrada.HRD ?? 0;
        const HDCE = entrada.HDCE ?? 0;
        if (
          typeof HDP !== 'number' || !Number.isFinite(HDP) || HDP < 0
          || typeof HDF !== 'number' || !Number.isFinite(HDF) || HDF < 0
          || typeof HEDP !== 'number' || !Number.isFinite(HEDP) || HEDP < 0
          || typeof HEDF !== 'number' || !Number.isFinite(HEDF) || HEDF < 0
          || typeof HRD !== 'number' || !Number.isFinite(HRD) || HRD < 0
          || typeof HDCE !== 'number' || !Number.isFinite(HDCE) || HDCE < 0
        ) {
          for (const campo of CAMPOS) {
            const valor = entrada[campo] ?? 0;
            if (typeof valor !== 'number' || !Number.isFinite(valor) || valor < 0) {
              throw new Error(`UG ${ug.ug}, ${mes}: ${campo} inválido.`);
            }
          }
        }
        const usadas = HDP + HDF + HEDP + HEDF + HRD + HDCE;
        if (usadas > hp + 1e-7) {
          throw new Error(`UG ${ug.ug}, ${mes}: a soma das horas supera HP (${hp} h).`);
        }
        const hs = Math.max(0, hp - usadas);
        nf += p * (HDF + HEDF);
        df += p * (HDF + HEDF + hs + HDCE + HRD);
        np += p * (HDP + HEDP);
        dp += p * hp;
        if (includePlano) {
          plano.push({ mes, ug: ug.ug, potencia_ug_mw: p, HDP, HDF, HEDP, HEDF, HRD, HDCE, HP: hp, HS: hs });
        }
      }
    }
    const curEntry = { mes, valido: true, nf, df, np, dp };
    serie.push(curEntry);
    winValidos += 1;
    winNF += nf;
    winDF += df;
    winNP += np;
    winDP += dp;

    const inicio = moverMes(mes, -59);
    while (left < serie.length && serie[left].mes < inicio) {
      const old = serie[left];
      if (old.valido) winValidos -= 1;
      winNF -= old.nf ?? 0;
      winDF -= old.df ?? 0;
      winNP -= old.np ?? 0;
      winDP -= old.dp ?? 0;
      left += 1;
    }

    const janelaValida = winValidos === 60;
    while (periodoIdx < periodos.length && periodos[periodoIdx].inicio <= mes) {
      referenciaAtual = periodos[periodoIdx].idRefPct / 100;
      periodoIdx += 1;
    }
    const referencia = referenciaAtual;
    const needMargem = includeMargemPorMes || (includeMargemFinal && i === horizonte);
    const margemJanela = needMargem
      ? calcularMargemJanela(winNF, winDF, winNP, winDP, referencia, potMedia, janelaValida)
      : null;
    if (i === horizonte && includeMargemFinal && margemJanela) {
      margemFinal = {
        mes,
        ...margemJanela,
        pot_media_mw: potMedia,
        pot_total_mw: potTotal
      };
    }
    resultados[i - 1] = {
      mes,
      mes_inicio_historico: inicio,
      mes_referencia_contabil: moverMes(mes, 1),
      mes_excluido: moverMes(mes, -60),
      meses_validos: winValidos,
      id_referencia: referencia,
      ...indicadores(winNF, winDF, winNP, winDP, referencia, janelaValida),
      margem_horas_hdp_ug_media: margemJanela ? margemJanela.margem_horas_hdp_ug_media : null,
      margem_horas_hdf_ug_media: margemJanela ? margemJanela.margem_horas_hdf_ug_media : null
    };
  }
  return { resultados, plano, margem_final: margemFinal };
}

/**
 * Converte paradas programadas mensais em mapa { "YYYY-MM|ug": { HDP, HRD, HDCE } }.
 */
export function construirEdicoesPlano(dados, ceg, horizonte, opcoes = {}) {
  const incluirMod = opcoes.incluirMod !== false;
  const incluirMpp = opcoes.incluirMpp !== false;
  const incluirOutros = opcoes.incluirOutros !== false;
  const aplicarExpurgos = opcoes.aplicarExpurgos !== false;
  const base = opcoes.mesBase ? mesDe(opcoes.mesBase) : dados.mes_base;
  const lista = getManutMensalIndexed(dados.manutencoes_mensal, ceg);
  const mesInicio = opcoes.inicioPlano ?? moverMes(base, 1);
  const mesFim = opcoes.fimPlano ?? moverMes(base, horizonte);
  const ugsBase = getProjectionUnits(dados, ceg, base);
  const ugsValidos = new Set(ugsBase.map((u) => u.ug));
  const edicoes = {};
  for (let idx = 0; idx < lista.length; idx += 1) {
    const item = lista[idx];
    if (!ugsValidos.has(item.ug)) continue;
    const m = mesDe(item.mes);
    if (m < mesInicio || m > mesFim) continue;
    if (!incluirMod || !incluirMpp) {
      const soMod = item.tem_mod && !item.tem_mpp && String(item.tipos_manut || '').trim() === 'MOD';
      const soMpp = item.tem_mpp && !item.tem_mod && !String(item.tipos_manut || '').split(',').some((t) => {
        const s = t.trim();
        return s && !s.startsWith('MPP');
      });
      if (soMod && !incluirMod) continue;
      if (soMpp && !incluirMpp) continue;
    }
    if (!item.tem_mod && !item.tem_mpp && !incluirOutros) continue;

    const hp = horasMes(m);
    const hdpRaw = Math.max(0, Number(item.hdp_programado) || 0);
    const hdfRaw = Math.max(0, Number(item.hdf_forcado) || 0);
    const hedpRaw = Math.max(0, Number(item.hedp_programado) || 0);
    const hedfRaw = Math.max(0, Number(item.hedf_forcado) || 0);
    const hrdRaw = Math.max(0, Number(item.hrd_expurgado) || 0);
    const hdceRaw = Math.max(0, Number(item.hdce_expurgado) || 0);

    if (aplicarExpurgos) {
      let rem = hp;
      const alloc = (raw) => {
        const val = round6(Math.min(rem, raw));
        rem = Math.max(0, rem - val);
        return val;
      };
      const hdce = alloc(hdceRaw);
      const hrd = alloc(hrdRaw);
      const hdp = alloc(hdpRaw);
      const hedp = alloc(hedpRaw);
      const hdf = alloc(hdfRaw);
      const hedf = alloc(hedfRaw);
      let hasAny = false;
      const slot = {};
      if (hdp > 0) { slot.HDP = hdp; hasAny = true; }
      if (hdf > 0) { slot.HDF = hdf; hasAny = true; }
      if (hedp > 0) { slot.HEDP = hedp; hasAny = true; }
      if (hedf > 0) { slot.HEDF = hedf; hasAny = true; }
      if (hrd > 0) { slot.HRD = hrd; hasAny = true; }
      if (hdce > 0) { slot.HDCE = hdce; hasAny = true; }
      if (hasAny) {
        edicoes[`${m}|${item.ug}`] = slot;
      }
    } else {
      let rem = hp;
      const alloc = (raw) => {
        const val = round6(Math.min(rem, raw));
        rem = Math.max(0, rem - val);
        return val;
      };
      const hdp = alloc(hdpRaw + hrdRaw + hdceRaw);
      const hedp = alloc(hedpRaw);
      const hdf = alloc(hdfRaw);
      const hedf = alloc(hedfRaw);
      let hasAny = false;
      const slot = {};
      if (hdp > 0) { slot.HDP = hdp; hasAny = true; }
      if (hdf > 0) { slot.HDF = hdf; hasAny = true; }
      if (hedp > 0) { slot.HEDP = hedp; hasAny = true; }
      if (hedf > 0) { slot.HEDF = hedf; hasAny = true; }
      if (hasAny) {
        edicoes[`${m}|${item.ug}`] = slot;
      }
    }
  }
  return edicoes;
}

/** Projeta o plano publicado no Planejamento a partir da competência base ONS. */
export function projetarPlanoOficial(dados, ceg, horizonte, {
  aplicarExpurgos = true,
  edicoes = construirEdicoesPlano(dados, ceg, horizonte, { aplicarExpurgos }),
  idRef = idReferenciaPadraoPct(getUsinaIndexed(dados.usinas, ceg)?.id_referencia) / 100,
  periodosReferencia = []
} = {}) {
  return projetar(dados, ceg, horizonte, edicoes, idRef, undefined, periodosReferencia, {
    includePlano: false,
    includeMargemPorMes: false,
    includeMargemFinal: false
  });
}

/**
 * Calcula a margem de segurança (Headroom FID = 1,000) em horas e dias de 1 UG média
 * a partir dos somatórios da janela móvel de 60 meses (NF, DF, NP, DP).
 */
export function calcularMargemJanela(NF, DF, NP, DP, idRef, potMedia, valido = true) {
  if (!valido || !Number.isFinite(DF) || !Number.isFinite(DP) || DF <= 0 || DP <= 0 || !Number.isFinite(potMedia) || potMedia <= 0) {
    return null;
  }

  const teifa = NF / DF;
  const teip = NP / DP;
  const idAtual = (1 - teifa) * (1 - teip);

  let margemMwhHdp = 0;
  if (Math.abs(idAtual - idRef) > 1e-12) {
    const lo = -NP;
    const hi = Math.min(DF - NF - 1, DP - NP);
    if (lo < hi) {
      const fLo = (1 - NF / (DF - lo)) * (1 - (NP + lo) / DP);
      if (fLo <= idRef) {
        margemMwhHdp = lo;
      } else {
        const fHi = (1 - NF / (DF - hi)) * (1 - (NP + hi) / DP);
        if (fHi >= idRef) {
          margemMwhHdp = hi;
        } else {
          // Solução algébrica exata em O(1) para (DF - NF - x)(DP - NP - x) = idRef * DP * (DF - x)
          const A = DF - NF;
          const B = DP - NP;
          const C = idRef * DP;
          const b = A + B - C;
          const c = A * B - C * DF;
          const disc = b * b - 4 * c;
          const sqrtD = Math.sqrt(disc > 0 ? disc : 0);
          const root = b > 0 ? (2 * c) / (b + sqrtD) : (b - sqrtD) / 2;
          margemMwhHdp = Math.max(lo, Math.min(hi, root));
        }
      }
    } else {
      margemMwhHdp = (lo + hi) / 2;
    }
  }

  const teifaMax = 1 - idRef / Math.max(1e-9, 1 - teip);
  const margemMwhHdf = DF * teifaMax - NF;

  return {
    id_atual: idAtual,
    id_ref: idRef,
    fid_atual: idAtual / idRef,
    margem_horas_hdp_ug_media: margemMwhHdp / potMedia,
    margem_horas_hdf_ug_media: margemMwhHdf / potMedia,
    margem_dias_hdp_ug_media: margemMwhHdp / (potMedia * 24),
    margem_dias_hdf_ug_media: margemMwhHdf / (potMedia * 24)
  };
}

/**
 * Calcula a margem de segurança (Headroom FID >= 1,000) em horas e dias de 1 UG média.
 */
export function calcularMargemHoras(dados, ceg, mesAlvo, edicoes = {}, idRef = undefined) {
  const usina = getUsinaIndexed(dados.usinas, ceg);
  if (!usina) return null;
  if (idRef === undefined) idRef = usina.id_referencia;
  const ugs = getUgsAtMonthIndexed(dados.horas, ceg, dados.mes_base);
  if (!ugs.length) return null;
  const potTotal = ugs.reduce((s, u) => s + u.potencia_mw, 0);
  const potMedia = potTotal / ugs.length;

  const [a0, m0] = mesDe(dados.mes_base).split('-').map(Number);
  const [a1, m1] = mesDe(mesAlvo).split('-').map(Number);
  const horizonte = (a1 - a0) * 12 + (m1 - m0);
  if (horizonte < 0) return null;

  const serie = getMensalIndexed(dados.mensal, ceg).slice();
  for (let i = 1; i <= horizonte; i += 1) {
    const m = moverMes(dados.mes_base, i);
    const hp = horasMes(m);
    let nf = 0;
    let df = 0;
    let np = 0;
    let dp = 0;
    for (let uIdx = 0; uIdx < ugs.length; uIdx += 1) {
      const ug = ugs[uIdx];
      const ent = edicoes[`${m}|${ug.ug}`] || {};
      const HDP = ent.HDP || 0;
      const HDF = ent.HDF || 0;
      const HEDP = ent.HEDP || 0;
      const HEDF = ent.HEDF || 0;
      const HRD = ent.HRD || 0;
      const HDCE = ent.HDCE || 0;
      const hs = Math.max(0, hp - (HDP + HDF + HEDP + HEDF + HRD + HDCE));
      const p = ug.potencia_mw;
      nf += p * (HDF + HEDF);
      df += p * (HDF + HEDF + hs + HDCE + HRD);
      np += p * (HDP + HEDP);
      dp += p * hp;
    }
    serie.push({ mes: m, valido: true, nf, df, np, dp });
  }
  const inicio = moverMes(mesAlvo, -59);
  let validos = 0;
  let NF = 0;
  let DF = 0;
  let NP = 0;
  let DP = 0;
  for (let j = serie.length - 1; j >= 0; j -= 1) {
    const m = serie[j];
    if (m.mes < inicio) break;
    if (m.mes <= mesAlvo) {
      if (m.valido) validos += 1;
      NF += m.nf || 0;
      DF += m.df || 0;
      NP += m.np || 0;
      DP += m.dp || 0;
    }
  }
  if (validos !== 60) return null;
  const margem = calcularMargemJanela(NF, DF, NP, DP, idRef, potMedia, true);
  if (!margem) return null;

  return {
    mes: mesAlvo,
    ...margem,
    pot_media_mw: potMedia,
    pot_total_mw: potTotal
  };
}

/**
 * Recalcula projeção das 5 faixas SIN com fatores TEIF/TEIP e exclusões de sensibilidade.
 */
export function calcularProjecao2028(sinUsinas, ref2022PorFaixa, opcoes = {}) {
  const fatorTeif = Number(opcoes.fatorTeif ?? 1);
  const fatorTeip = Number(opcoes.fatorTeip ?? 1);
  const excluirPimental = Boolean(opcoes.excluirPimental);
  const excluirBeloMonte = Boolean(opcoes.excluirBeloMonte);
  const incluirItaipu = opcoes.incluirItaipu !== undefined ? Boolean(opcoes.incluirItaipu) : true;
  const overrides = opcoes.overrides || {};

  const faixas = [1, 2, 3, 4, 5].map((f) => ({
    faixa: f,
    faixa_label: ref2022PorFaixa[f]?.faixa_label || `Faixa ${f}`,
    id_ref_2022_pct: ref2022PorFaixa[f]?.id_ref_2022_pct ?? 94.5,
    ugs_sin: 0,
    usinas_sin: 0,
    soma_teifa: 0,
    soma_teip: 0
  }));

  for (const u of (sinUsinas || [])) {
    const elegivelTecnico =
      u.faixa >= 1 && u.faixa <= 5 && u.ugs > 0 && Number.isFinite(u.teifa_pct) && Number.isFinite(u.teip_pct);
    let ativa;
    if (Object.prototype.hasOwnProperty.call(overrides, u.id_sin)) {
      ativa = elegivelTecnico && Boolean(overrides[u.id_sin]);
    } else {
      ativa = Boolean(u.valida_calculo);
      if (u.id_sin === 'SIN83-GERAL') {
        ativa = incluirItaipu && elegivelTecnico;
      }
      if (excluirPimental && u.id_sin === 'TAX165') ativa = false;
      if (excluirBeloMonte && u.id_sin === 'SIN76') ativa = false;
    }
    if (!ativa) continue;
    const slot = faixas[u.faixa - 1];
    if (!slot) continue;
    slot.ugs_sin += u.ugs;
    slot.usinas_sin += 1;
    slot.soma_teifa += u.ugs * u.teifa_pct * fatorTeif;
    slot.soma_teip += u.ugs * u.teip_pct * fatorTeip;
  }

  return faixas.map((s) => {
    const teifa = s.ugs_sin > 0 ? Math.min(100, s.soma_teifa / s.ugs_sin) : null;
    const teip = s.ugs_sin > 0 ? Math.min(100, s.soma_teip / s.ugs_sin) : null;
    const id = teifa !== null && teip !== null ? 100 * (1 - teifa / 100) * (1 - teip / 100) : null;
    return {
      faixa: s.faixa,
      faixa_label: s.faixa_label,
      ugs_sin: s.ugs_sin,
      usinas_sin: s.usinas_sin,
      teifa_proj_pct: teifa,
      teip_proj_pct: teip,
      id_proj_2028_pct: id,
      id_ref_2022_pct: s.id_ref_2022_pct,
      delta_2028_2022_pp: id !== null ? id - s.id_ref_2022_pct : null
    };
  });
}

/**
 * Reconstrói a lista de usinas SIN para uma data de corte (YYYY-MM), aplicando taxas
 * oficiais ONS daquela competência e regra dinâmica de motorização <= mes_corte - 59m.
 */
export function resolverSinUsinasNoMes(dados, mesCorte) {
  const lista = dados.sin_usinas || [];
  const hist = dados.sin_taxas_hist;
  const m = mesCorte ? mesDe(mesCorte) : null;
  if (!m || !hist || !Object.prototype.hasOwnProperty.call(hist, m)) {
    return lista;
  }
  const mapa = hist[m] || {};
  const limiteMotorizacao = `${moverMes(m, -59)}-01`;
  return lista.map((u) => {
    const par = mapa[u.id_sin];
    const teifa = par && Number.isFinite(par[0]) ? par[0] : null;
    const teip = par && Number.isFinite(par[1]) ? par[1] : null;
    const idAtual = teifa !== null && teip !== null ? (1 - teifa / 100) * (1 - teip / 100) * 100 : null;
    const motStr = u.motorizacao ? String(u.motorizacao).slice(0, 10) : null;
    const valida = Boolean(
      u.no_painel_base
      && u.incluida
      && !u.excluida
      && u.faixa >= 1
      && u.faixa <= 5
      && u.ugs > 0
      && motStr
      && motStr <= limiteMotorizacao
      && teifa !== null
      && teip !== null
    );
    return {
      ...u,
      mes_ons: `${m}-01`,
      teifa_pct: teifa,
      teip_pct: teip,
      id_atual_pct: idAtual,
      valida_calculo: valida
    };
  });
}

export function parseIsoDateTime(value) {
  if (!value) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    if (Number.isNaN(ms)) return null;
    const iso = value.toISOString();
    return { dateStr: iso.slice(0, 10), isoTs: iso, ms, hasNonMidnight: (ms % 86400000) !== 0 };
  }
  const text = String(value).trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z)?)?/);
  if (!match) return null;
  const [, y, m, d, hh, mm, ss, msStr] = match;
  const dateStr = `${y}-${m}-${d}`;
  const hasTimePart = hh !== undefined && mm !== undefined;
  const hour = hasTimePart ? Number(hh) : 0;
  const min = hasTimePart ? Number(mm) : 0;
  const sec = ss !== undefined ? Number(ss) : 0;
  const msec = msStr !== undefined ? Number(msStr.padEnd(3, '0')) : 0;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), hour, min, sec, msec);
  if (Number.isNaN(ms)) return null;
  const hasNonMidnight = hasTimePart && (hour !== 0 || min !== 0 || sec !== 0 || msec !== 0);
  return { dateStr, isoTs: new Date(ms).toISOString(), ms, hasNonMidnight };
}

/**
 * Gera fatias diárias [{ diaIso, startH, endH, hours }] respeitando os horários exatos
 * [INICIO, TERMINO) quando presentes; caso contrário, mantém o rateio por dias inclusivos.
 */
export function buildEventDaySlices(ev, horasBrutasRaw, { expandirDuracaoFracionaria = true } = {}) {
  const iniInfo = parseIsoDateTime(ev?.data_inicio_ts || ev?.data_inicio);
  const fimInfo = parseIsoDateTime(ev?.data_fim_ts || ev?.data_fim);
  if (!iniInfo || !fimInfo) return { slices: [], durOriginal: 0, dur: 0, hasExactTime: false };

  const hasExactTime = (iniInfo.hasNonMidnight || fimInfo.hasNonMidnight) && fimInfo.ms > iniInfo.ms;
  if (hasExactTime) {
    const exactTotalHours = (fimInfo.ms - iniInfo.ms) / 3600000;
    const ratio = exactTotalHours > 0 && Math.abs(horasBrutasRaw - exactTotalHours) > 1e-4
      ? Math.min(1, horasBrutasRaw / exactTotalHours)
      : 1;
    const slices = [];
    let dayStart = Date.UTC(
      Number(iniInfo.dateStr.slice(0, 4)),
      Number(iniInfo.dateStr.slice(5, 7)) - 1,
      Number(iniInfo.dateStr.slice(8, 10))
    );
    while (dayStart < fimInfo.ms) {
      const dayEnd = dayStart + 86400000;
      const s = Math.max(iniInfo.ms, dayStart);
      const e = Math.min(fimInfo.ms, dayEnd);
      if (e > s) {
        const rawHours = (e - s) / 3600000;
        const hours = Math.min(24.0, rawHours * ratio);
        const startH = (s - dayStart) / 3600000;
        const endH = Math.min(24.0, startH + hours);
        if (endH - startH > 1e-9) {
          slices.push({
            diaIso: new Date(dayStart).toISOString().slice(0, 10),
            startH,
            endH,
            hours: endH - startH
          });
        }
      }
      dayStart = dayEnd;
    }
    return { slices, durOriginal: slices.length, dur: slices.length, hasExactTime: true };
  }

  const dIni = Date.parse(`${iniInfo.dateStr}T00:00:00Z`);
  const dFim = Date.parse(`${fimInfo.dateStr}T00:00:00Z`);
  const durOriginal = Math.round((dFim - dIni) / 86400000) + 1;
  if (durOriginal <= 0) return { slices: [], durOriginal: 0, dur: 0, hasExactTime: false };

  let dur = durOriginal;
  if (expandirDuracaoFracionaria) {
    const minDias = Math.ceil(horasBrutasRaw / 24.0 - 1e-9);
    if (minDias > dur) dur = minDias;
  }

  const taxaDia = Math.min(24.0, horasBrutasRaw / dur);
  const slices = new Array(dur);
  for (let i = 0; i < dur; i += 1) {
    const dt = new Date(dIni + i * 86400000);
    slices[i] = {
      diaIso: dt.toISOString().slice(0, 10),
      startH: 0,
      endH: taxaDia,
      hours: taxaDia
    };
  }
  return { slices, durOriginal, dur, hasExactTime: false };
}

/**
 * Resolve intervalos [startH, endH, prio] em um dia [0, 24h] com precedência
 * HDCE (3) > HRD (2) > HDP (1), preservando eventos adjacentes sem perda de horas.
 */
export function resolveDayPriorityIntervals(intervals) {
  if (!intervals || !intervals.length) {
    return { hdceD: 0, hrdD: 0, hdpD: 0, expD: 0, bloqD: 0 };
  }
  if (intervals.length === 1) {
    const [s, e, prio] = intervals[0];
    const len = Math.max(0, Math.min(24.0, e) - Math.max(0, s));
    const hdceD = prio === 3 ? len : 0;
    const hrdD = prio === 2 ? len : 0;
    const hdpD = prio === 1 ? len : 0;
    return { hdceD, hrdD, hdpD, expD: hdceD + hrdD, bloqD: len };
  }

  const pts = [];
  for (let i = 0; i < intervals.length; i += 1) {
    const s = Math.max(0, Math.min(24.0, intervals[i][0]));
    const e = Math.max(0, Math.min(24.0, intervals[i][1]));
    if (e - s > 1e-9) pts.push(s, e);
  }
  if (pts.length < 2) {
    return { hdceD: 0, hrdD: 0, hdpD: 0, expD: 0, bloqD: 0 };
  }
  pts.sort((a, b) => a - b);

  let hdceD = 0;
  let hrdD = 0;
  let hdpD = 0;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i];
    const b = pts[i + 1];
    const len = b - a;
    if (len <= 1e-9) continue;
    const mid = (a + b) * 0.5;
    let bestPrio = 0;
    for (let j = 0; j < intervals.length; j += 1) {
      const iv = intervals[j];
      if (iv[0] <= mid && iv[1] >= mid && iv[2] > bestPrio) {
        bestPrio = iv[2];
        if (bestPrio === 3) break;
      }
    }
    if (bestPrio === 3) hdceD += len;
    else if (bestPrio === 2) hrdD += len;
    else if (bestPrio === 1) hdpD += len;
  }
  const expD = hdceD + hrdD;
  return { hdceD, hrdD, hdpD, expD, bloqD: expD + hdpD };
}

function normalizarParametrosManutencao(evento, opcoes = {}) {
  const iniInfo = parseIsoDateTime(evento?.data_inicio_ts || evento?.data_inicio);
  const fimInfo = parseIsoDateTime(evento?.data_fim_ts || evento?.data_fim);
  const iniStr = iniInfo ? iniInfo.dateStr : String(evento?.data_inicio || '').slice(0, 10);
  const fimStr = fimInfo ? fimInfo.dateStr : String(evento?.data_fim || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iniStr) || !/^\d{4}-\d{2}-\d{2}$/.test(fimStr)) {
    throw new Error('Informe datas válidas de início e término.');
  }
  const iniY = Number(iniStr.slice(0, 4));
  const iniM = Number(iniStr.slice(5, 7));
  const iniD = Number(iniStr.slice(8, 10));
  const fimY = Number(fimStr.slice(0, 4));
  const fimM = Number(fimStr.slice(5, 7));
  const fimD = Number(fimStr.slice(8, 10));
  const tIni = Date.UTC(iniY, iniM - 1, iniD);
  const tFim = Date.UTC(fimY, fimM - 1, fimD);
  if (Number.isNaN(tIni) || Number.isNaN(tFim) || tFim < tIni) {
    throw new Error('A data de término deve ser igual ou posterior à data de início.');
  }
  const hasExactTime = Boolean(iniInfo && fimInfo && (iniInfo.hasNonMidnight || fimInfo.hasNonMidnight) && fimInfo.ms > iniInfo.ms);
  const duracaoOriginalDias = Math.round((tFim - tIni) / 86400000) + 1;
  let duracaoDias = duracaoOriginalDias;
  const partialSchedule = normalizePartialSchedule(evento.partial_schedule ?? evento.partialSchedule);
  const retornoDiario = Boolean(evento.retorno_diario || partialSchedule);
  const taxaPadrao = retornoDiario ? 12 : 24;
  const horasPadraoAuto = partialSchedule
    ? calculatePartialScheduleHours(iniStr, fimStr, partialSchedule).totalHours
    : hasExactTime
      ? ((fimInfo.ms - iniInfo.ms) / 3600000) * (retornoDiario ? 0.5 : 1)
      : duracaoDias * taxaPadrao;
  const horasBrutasRaw =
    evento.horas_brutas !== undefined && evento.horas_brutas !== null && evento.horas_brutas !== ''
      ? Number(evento.horas_brutas)
      : horasPadraoAuto;
  if (!Number.isFinite(horasBrutasRaw) || horasBrutasRaw < 0) {
    throw new Error('A quantidade de horas brutas deve ser um número não negativo.');
  }
  const maxBrutasOriginal = duracaoOriginalDias * 24;
  let inconsistencia = null;
  if (horasBrutasRaw > maxBrutasOriginal + 1e-7) {
    const msg = `Horas brutas (${horasBrutasRaw.toFixed(1)} h) excedem o limite de 24 h/dia para ${duracaoOriginalDias} dia(s) (máx. ${maxBrutasOriginal} h).`;
    if (!opcoes.expandirDuracaoFracionaria) {
      throw new Error(msg);
    }
    duracaoDias = Math.max(duracaoOriginalDias, Math.ceil(horasBrutasRaw / 24 - 1e-9));
    inconsistencia = {
      tipo: 'horas_excedem_periodo',
      mensagem: msg,
      duracao_original_dias: duracaoOriginalDias,
      duracao_ajustada_dias: duracaoDias,
      horas_brutas: round6(horasBrutasRaw),
      max_horas_periodo: maxBrutasOriginal
    };
  }
  const maxBrutas = duracaoDias * 24;
  const horasBrutas = Math.min(maxBrutas, horasBrutasRaw);

  const aplicarExpurgos = opcoes.aplicarExpurgos !== false;
  const expurgada = Boolean(evento.expurgada);
  const expurgoInformado = Math.max(0, Number(evento.expurgo_horas) || 0);
  if (!Number.isFinite(expurgoInformado)) {
    throw new Error('Informe um valor numérico válido para horas de expurgo.');
  }
  const expurgoTotal = expurgada ? Math.min(horasBrutas, expurgoInformado) : 0;
  const indispTotal = Math.max(0, horasBrutas - expurgoTotal);

  const destinoExpurgo = evento.destino_expurgo === 'HDCE' ? 'HDCE' : 'HRD';
  const campoImpacto = VALID_IMPACT_FIELDS.has(evento.campo_impacto)
    ? evento.campo_impacto
    : 'HDP';

  const destinoOns =
    !aplicarExpurgos || expurgoTotal <= 1e-7
      ? campoImpacto
      : indispTotal <= 1e-7
        ? destinoExpurgo
        : `${destinoExpurgo} + ${campoImpacto}`;

  return {
    iniY,
    iniM,
    iniD,
    iniInfo,
    fimInfo,
    hasExactTime,
    duracaoOriginalDias,
    duracaoDias,
    horasBrutas,
    expurgoTotal,
    indispTotal,
    aplicarExpurgos,
    destinoExpurgo,
    campoImpacto,
    destinoOns,
    inconsistencia
  };
}

/**
 * Calcula em O(1) os totais de uma manutenção simulada (sem alocar rateio mensal),
 * mantendo validação e precisão idênticas a ratearManutencaoSimulada.
 */
export function resumirManutencaoSimulada(evento, opcoes = {}) {
  const p = normalizarParametrosManutencao(evento, opcoes);
  return {
    duracao_dias: p.duracaoDias,
    duracao_original_dias: p.duracaoOriginalDias,
    horas_brutas: round6(p.horasBrutas),
    expurgo_horas: round6(p.expurgoTotal),
    indisponibilidade_horas: round6(p.indispTotal),
    destino_expurgo: p.expurgoTotal > 0 ? p.destinoExpurgo : '',
    destino_ons: p.destinoOns,
    campo_impacto: p.campoImpacto,
    inconsistencia: p.inconsistencia
  };
}

/**
 * Rateia uma manutenção simulada por mês (YYYY-MM) em O(meses), seguindo exatamente o
 * consumo cronológico de expurgo da rotina ONS RO-AO.BR.04 Rev. 47.
 */
export function ratearManutencaoSimulada(evento, opcoes = {}) {
  const p = normalizarParametrosManutencao(evento, opcoes);
  const mesMin = opcoes.mesMin ? mesDe(opcoes.mesMin) : null;
  const mesMax = opcoes.mesMax ? mesDe(opcoes.mesMax) : null;

  let expRestante = p.expurgoTotal;
  const meses = [];
  let diasNoHorizonte = 0;
  let diasForaHorizonte = 0;

  if (p.hasExactTime) {
    const { slices } = buildEventDaySlices(evento, p.horasBrutas, {
      expandirDuracaoFracionaria: Boolean(opcoes.expandirDuracaoFracionaria)
    });
    const byMonth = new Map();
    for (let i = 0; i < slices.length; i += 1) {
      const { diaIso, hours } = slices[i];
      const m = diaIso.slice(0, 7);
      const expD = Math.min(hours, expRestante);
      const indD = Math.max(0, hours - expD);
      expRestante = Math.max(0, expRestante - expD);
      if ((mesMin && m < mesMin) || (mesMax && m > mesMax)) {
        diasForaHorizonte += 1;
        continue;
      }
      diasNoHorizonte += 1;
      let out = byMonth.get(m);
      if (!out) {
        out = { mes: m, dias: 0, HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
        byMonth.set(m, out);
        meses.push(out);
      }
      out.dias += 1;
      if (p.aplicarExpurgos) {
        if (expD > 0) out[p.destinoExpurgo] += expD;
        if (indD > 0) out[p.campoImpacto] += indD;
      } else {
        out[p.campoImpacto] += hours;
      }
    }
    for (let i = 0; i < meses.length; i += 1) {
      const out = meses[i];
      out.HDP = round6(out.HDP);
      out.HDF = round6(out.HDF);
      out.HEDP = round6(out.HEDP);
      out.HEDF = round6(out.HEDF);
      out.HRD = round6(out.HRD);
      out.HDCE = round6(out.HDCE);
    }
  } else {
    const taxaDia = Math.min(24, p.horasBrutas / p.duracaoDias);
    let ano = p.iniY;
    let mesNum = p.iniM;
    let dia = p.iniD;
    let restantes = p.duracaoDias;

    while (restantes > 0) {
      const dim = diasNoMes(ano, mesNum);
      const diasMes = Math.min(restantes, dim - dia + 1);
      const totalBloco = diasMes * taxaDia;
      const expBloco = Math.min(totalBloco, expRestante);
      const indBloco = Math.max(0, totalBloco - expBloco);
      expRestante = Math.max(0, expRestante - expBloco);

      const m = `${ano}-${mesNum < 10 ? `0${mesNum}` : mesNum}`;
      if ((mesMin && m < mesMin) || (mesMax && m > mesMax)) {
        diasForaHorizonte += diasMes;
      } else {
        diasNoHorizonte += diasMes;
        const out = {
          mes: m,
          dias: diasMes,
          HDP: 0,
          HDF: 0,
          HEDP: 0,
          HEDF: 0,
          HRD: 0,
          HDCE: 0
        };
        if (p.aplicarExpurgos) {
          if (expBloco > 0) out[p.destinoExpurgo] = round6(expBloco);
          if (indBloco > 0) out[p.campoImpacto] = round6(out[p.campoImpacto] + indBloco);
        } else {
          out[p.campoImpacto] = round6(totalBloco);
        }
        meses.push(out);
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

  return {
    duracao_dias: p.duracaoDias,
    duracao_original_dias: p.duracaoOriginalDias,
    horas_brutas: round6(p.horasBrutas),
    expurgo_horas: round6(p.expurgoTotal),
    indisponibilidade_horas: round6(p.indispTotal),
    destino_expurgo: p.expurgoTotal > 0 ? p.destinoExpurgo : '',
    destino_ons: p.destinoOns,
    campo_impacto: p.campoImpacto,
    dias_no_horizonte: diasNoHorizonte,
    dias_fora_horizonte: diasForaHorizonte,
    inconsistencia: p.inconsistencia,
    meses
  };
}

export const MotorCTG = {
  CAMPOS,
  mesDe,
  moverMes,
  horasMes,
  indicadores,
  projetar,
  construirEdicoesPlano,
  calcularMargemJanela,
  calcularMargemHoras,
  calcularProjecao2028,
  resolverSinUsinasNoMes,
  resumirManutencaoSimulada,
  ratearManutencaoSimulada
};
