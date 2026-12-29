'use strict';

/**
 * Repositório estritamente somente leitura para a prévia SAGER.
 * Consulta exclusivamente o cadastro de ativos/UGs, base oficial ONS e planejamento ativo
 * via getFidSimulatorData (sem qualquer escrita no banco e sem acionar sincronizações).
 */

const crypto = require('node:crypto');
const fidSimulatorRepository = require('./fidSimulatorRepository');
const { buildSaoPauloTimestamp } = require('../services/sagerParserService');

/**
 * Converte eventos do planejamento oficial ativo (manutencoes_eventos) em intervalos
 * [startMs, endMs) para uma UG e competência específica.
 * Eventos cancelados/inativos são previamente excluídos pelo motor oficial.
 */
function buildPlannedIntervalsForUnit(events, codCeg, unitNumber, bounds) {
  if (!Array.isArray(events) || !events.length) return [];
  const { monthStartMs, monthEndExclusiveMs } = bounds;
  const result = [];

  for (const ev of events) {
    if (!ev || ev.cod_ceg !== codCeg) continue;
    if (Number(ev.ug) !== Number(unitNumber)) continue;
    if (ev.ativa === false || ev.ativa_base === false || ev.cancelada === true) continue;
    const statusText = String(ev.status || ev.estado || '').trim().toUpperCase();
    if (statusText === 'CANCELADA' || statusText === 'CANCELADO') continue;

    const startStr = String(ev.data_inicio || '').trim();
    const endStr = String(ev.data_fim || ev.data_inicio || '').trim();
    const startMatch = startStr.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
    const endMatch = endStr.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
    if (!startMatch || !endMatch) continue;

    const sTs = buildSaoPauloTimestamp(
      Number(startMatch[1]),
      Number(startMatch[2]),
      Number(startMatch[3]),
      startMatch[4] ? Number(startMatch[4]) : 0,
      startMatch[5] ? Number(startMatch[5]) : 0,
      0
    );
    // Se não houver hora explícita na data fim, o planejamento diário cobre até o fim do dia (00:00 do dia seguinte)
    const hasEndTime = Boolean(endMatch[4]);
    let eMs = null;
    if (hasEndTime) {
      const eTs = buildSaoPauloTimestamp(
        Number(endMatch[1]),
        Number(endMatch[2]),
        Number(endMatch[3]),
        Number(endMatch[4]),
        Number(endMatch[5]),
        0
      );
      eMs = eTs?.utcMs ?? null;
    } else {
      const nextDay = new Date(Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]) + 1));
      const eTs = buildSaoPauloTimestamp(
        nextDay.getUTCFullYear(),
        nextDay.getUTCMonth() + 1,
        nextDay.getUTCDate(),
        0,
        0,
        0
      );
      eMs = eTs?.utcMs ?? null;
    }
    if (!sTs || !Number.isFinite(eMs) || eMs <= sTs.utcMs) continue;
    if (eMs <= monthStartMs || sTs.utcMs >= monthEndExclusiveMs) continue;

    // Determina parâmetro ONS resultante considerando expurgo integral
    let parameter = 'HDP';
    const campo = String(ev.campo_impacto || 'HDP').trim().toUpperCase();
    const expurgoIntegral = Boolean(ev.expurgada_integral || (Number(ev.expurgo_horas) > 0 && Number(ev.indisponibilidade_horas) === 0));
    if (expurgoIntegral) {
      parameter = String(ev.destino_expurgo || 'HRD').trim().toUpperCase() === 'HDCE' ? 'HDCE' : 'HRD';
    } else if (campo === 'HDF') {
      parameter = 'HDF';
    } else if (campo === 'HRD' || campo === 'HDCE') {
      parameter = campo;
    }

    result.push({
      startMs: sTs.utcMs,
      endMs: eMs,
      parameter,
      source: 'official_planning'
    });
  }

  return result;
}

/**
 * Carrega o contexto oficial somente leitura estritamente filtrado pelas UHEs autorizadas.
 */
async function loadOfficialSagerContext(allowedPlantIds) {
  if (!Array.isArray(allowedPlantIds) || !allowedPlantIds.length) {
    return {
      mes_base: null,
      officialBaseVersion: 'empty',
      usinas: [],
      ugsByCeg: new Map(),
      plannedEvents: [],
      homologatedMonthsByCeg: new Map()
    };
  }

  const data = await fidSimulatorRepository.getFidSimulatorData({
    allowedPlantIds,
    includeSager: false,
    includeSin: false,
    includeFinancial: false
  });

  const base = String(data?.mes_base || '').slice(0, 7);
  const usinas = Array.isArray(data?.usinas) ? data.usinas : [];
  const ugs = Array.isArray(data?.ugs) ? data.ugs : [];
  const horas = Array.isArray(data?.horas) ? data.horas : [];
  const mensal = Array.isArray(data?.mensal) ? data.mensal : [];
  const plannedEvents = Array.isArray(data?.manutencoes_eventos) ? data.manutencoes_eventos : [];

  // Potência nominal vigente por (cod_ceg, ug) a partir de horas na mes_base (com fallback para cadastro ugs)
  const powerByCegUg = new Map();
  for (const h of horas) {
    if (!h || !h.cod_ceg) continue;
    if (base && String(h.data || '').slice(0, 7) !== base) continue;
    const p = Number(h.potencia_ug_mw);
    if (Number.isFinite(p) && p > 0) {
      powerByCegUg.set(`${h.cod_ceg}|${Number(h.ug)}`, p);
    }
  }

  const ugsByCeg = new Map();
  for (const g of ugs) {
    if (!g || !g.cod_ceg) continue;
    const ugNum = Number(g.ug);
    if (!Number.isInteger(ugNum) || ugNum <= 0) continue;
    const nominalMW = powerByCegUg.get(`${g.cod_ceg}|${ugNum}`) || Number(g.potencia_mw) || 0;
    let list = ugsByCeg.get(g.cod_ceg);
    if (!list) {
      list = [];
      ugsByCeg.set(g.cod_ceg, list);
    }
    list.push({
      cod_ceg: g.cod_ceg,
      unitId: g.unitId ?? g.ativo_uhe_id ?? null,
      ug: ugNum,
      unitName: g.unitName || `UG${String(ugNum).padStart(2, '0')}`,
      potencia_ug_mw: nominalMW
    });
  }
  for (const list of ugsByCeg.values()) {
    list.sort((a, b) => a.ug - b.ug);
  }

  // Meses já homologados na base ONS por CEG
  const homologatedMonthsByCeg = new Map();
  for (const m of mensal) {
    if (!m || !m.cod_ceg || !m.mes_valido) continue;
    const ym = String(m.mes || '').slice(0, 7);
    if (!ym) continue;
    let set = homologatedMonthsByCeg.get(m.cod_ceg);
    if (!set) {
      set = new Set();
      homologatedMonthsByCeg.set(m.cod_ceg, set);
    }
    set.add(ym);
  }

  const versionDigest = crypto
    .createHash('sha256')
    .update(`${base}|${data?.gerado_utc || ''}|${usinas.length}|${plannedEvents.length}`)
    .digest('hex')
    .slice(0, 16);

  return {
    mes_base: base,
    gerado_utc: data?.gerado_utc || null,
    officialBaseVersion: `${base}:${versionDigest}`,
    usinas,
    ugsByCeg,
    plannedEvents,
    homologatedMonthsByCeg
  };
}

module.exports = {
  buildPlannedIntervalsForUnit,
  loadOfficialSagerContext
};
