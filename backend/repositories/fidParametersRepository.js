const { LIMITS } = require('../services/workbookSafety');
const { serializePartialSchedule } = require('../services/partialSchedule');

const partialColsCache = new WeakMap();

async function getPartialScheduleColumns(pool) {
  if (!pool || typeof pool.request !== 'function') {
    return { plan: false, scenarioEvent: false };
  }
  if (partialColsCache.has(pool)) return partialColsCache.get(pool);
  try {
    const res = await pool.request().query(`
      SELECT
        CASE WHEN COL_LENGTH(N'dbo.PLAN_MANUTENCAO', N'JORNADA_PARCIAL_JSON') IS NOT NULL THEN 1 ELSE 0 END AS hasPlan,
        CASE WHEN COL_LENGTH(N'dbo.PERF_SIMULACAO_CENARIO_EVENTO', N'JORNADA_PARCIAL_JSON') IS NOT NULL THEN 1 ELSE 0 END AS hasScenarioEvent;
    `);
    const flags = {
      plan: Boolean(res.recordset?.[0]?.hasPlan),
      scenarioEvent: Boolean(res.recordset?.[0]?.hasScenarioEvent)
    };
    partialColsCache.set(pool, flags);
    return flags;
  } catch {
    return { plan: false, scenarioEvent: false };
  }
}

function asOptionalInt(value, field) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
    throw Object.assign(new Error(`${field} inválido.`), { statusCode: 400 });
  }
  return parsed;
}

function asInt(value, field) {
  const parsed = asOptionalInt(value, field);
  if (parsed === null) {
    throw Object.assign(new Error(`${field} é obrigatório.`), { statusCode: 400 });
  }
  return parsed;
}

function asText(value, field, maxLen, required = false) {
  const text = String(value ?? '').trim();
  if (required && !text) {
    throw Object.assign(new Error(`${field} é obrigatório.`), { statusCode: 400 });
  }
  if (text.length > maxLen) {
    throw Object.assign(new Error(`${field} deve ter no máximo ${maxLen} caracteres.`), { statusCode: 400 });
  }
  return text || null;
}

function asIsoDate(value, field) {
  const text = String(value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    throw Object.assign(new Error(`${field} deve usar o formato AAAA-MM-DD.`), { statusCode: 400 });
  }
  const d = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== text) {
    throw Object.assign(new Error(`${field} inválida.`), { statusCode: 400 });
  }
  return d;
}

/** Valida e normaliza o payload de cenário simulado para o schema da migration 006. */
function parseScenarioPayload(payload = {}) {
  const nome = asText(payload.nome, 'Nome do cenário', 100, true);
  const descricao = asText(payload.descricao, 'Descrição', 240, false);
  const plantId = asInt(payload.plantId ?? payload.uheId, 'UHE');
  const mesBase = asText(payload.mes_base || payload.mesBase || new Date().toISOString().slice(0, 7), 'Mês base', 7, true);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(mesBase)) {
    throw Object.assign(new Error('Mês base inválido (use AAAA-MM).'), { statusCode: 400 });
  }
  const horizonteMeses = Number(payload.horizonte_meses ?? payload.horizonteMeses ?? 60);
  if (!Number.isInteger(horizonteMeses) || horizonteMeses < 1 || horizonteMeses > 264) {
    throw Object.assign(new Error('Horizonte de simulação inválido (deve ser entre 1 e 264 meses).'), { statusCode: 400 });
  }
  const configObj = payload.config && typeof payload.config === 'object' && !Array.isArray(payload.config)
    ? { ...payload.config }
    : {};
  if (configObj.periodosReferencia !== undefined) {
    const periodos = configObj.periodosReferencia;
    const meses = new Set();
    if (!Array.isArray(periodos)) {
      throw Object.assign(new Error('Os períodos de referência devem ser uma lista.'), { statusCode: 400 });
    }
    for (const periodo of periodos) {
      if (typeof periodo?.inicio !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodo.inicio)
        || meses.has(periodo.inicio) || !Number.isFinite(periodo.idRefPct) || periodo.idRefPct <= 0 || periodo.idRefPct > 100) {
        throw Object.assign(new Error('Período de referência inválido: informe meses distintos e ID maior que 0 e até 100%.'), { statusCode: 400 });
      }
      meses.add(periodo.inicio);
    }
  }
  if (configObj.oficialExclusoes !== undefined) {
    const exclusoes = configObj.oficialExclusoes;
    if (!Array.isArray(exclusoes) || exclusoes.length > 5000) {
      throw Object.assign(new Error('Lista de exclusões oficiais inválida.'), { statusCode: 400 });
    }
    const normalizedIds = [];
    for (const rawId of exclusoes) {
      if (typeof rawId === 'boolean' || rawId === null || rawId === '') {
        throw Object.assign(new Error('Lista de exclusões oficiais inválida.'), { statusCode: 400 });
      }
      const n = Number(rawId);
      if (!Number.isInteger(n) || n <= 0 || n > 2147483647) {
        throw Object.assign(new Error('Lista de exclusões oficiais inválida.'), { statusCode: 400 });
      }
      normalizedIds.push(n);
    }
    configObj.oficialExclusoes = [...new Set(normalizedIds)].sort((a, b) => a - b);
  }
  const edicoesJson = JSON.stringify(configObj);
  if (edicoesJson.length > 65536) {
    throw Object.assign(new Error('A configuração do cenário excede o limite de 64 KB.'), { statusCode: 400 });
  }
  const idRefRaw = Number(payload.id_referencia ?? (configObj.idRefPct ? Number(configObj.idRefPct) / 100 : 0.95));
  if (!Number.isFinite(idRefRaw) || idRefRaw <= 0 || idRefRaw > 1) {
    throw Object.assign(new Error('ID de referência inválido (deve estar entre 0 e 1).'), { statusCode: 400 });
  }
  const aplicarExpurgos = configObj.aplicarExpurgos !== undefined ? Boolean(configObj.aplicarExpurgos) : true;
  const baseModo = configObj.incluirPlano === false ? 'zero' : 'plano';
  const eventosRaw = Array.isArray(payload.eventos) ? payload.eventos : [];
  if (eventosRaw.length > LIMITS.events) {
    throw Object.assign(new Error(`Um cenário suporta no máximo ${LIMITS.events} eventos simulados.`), { statusCode: 400 });
  }

  const eventos = eventosRaw.map((ev, index) => {
    const inicioStr = String(ev.data_inicio || ev.inicio || `${mesBase}-01`).slice(0, 10);
    const fimStr = String(ev.data_fim || ev.termino || inicioStr).slice(0, 10);
    const dIni = asIsoDate(inicioStr, `Data inicial do evento #${index + 1}`);
    const dFim = asIsoDate(fimStr, `Data final do evento #${index + 1}`);
    if (dFim < dIni) {
      throw Object.assign(new Error(`Evento #${index + 1}: data final anterior à inicial.`), { statusCode: 400 });
    }
    const duracaoDias = Math.round((dFim.getTime() - dIni.getTime()) / 86400000) + 1;
    const maxHorasPeriodo = duracaoDias * 24;
    const horasRaw = ev.horas_brutas ?? ev.horas;
    const horasBrutas = Number(horasRaw);
    if (horasRaw === '' || horasRaw == null || !Number.isFinite(horasBrutas) || horasBrutas < 0 || horasBrutas > 90000) {
      throw Object.assign(new Error(`Horas brutas inválidas no evento #${index + 1}.`), { statusCode: 400 });
    }
    if (horasBrutas > maxHorasPeriodo + 1e-7) {
      throw Object.assign(
        new Error(`Evento #${index + 1}: horas brutas (${horasBrutas}) excedem o limite de 24 h/dia para ${duracaoDias} dia(s) (máx. ${maxHorasPeriodo} h).`),
        { statusCode: 400 }
      );
    }
    const campoImpacto = ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(String(ev.campo_impacto || ev.tipo || 'HDP').toUpperCase())
      ? String(ev.campo_impacto || ev.tipo || 'HDP').toUpperCase()
      : 'HDP';
    const rawUgsList = Array.isArray(ev.ugs)
      ? ev.ugs
      : (ev.ug === 'ALL' || ev.ug === null || ev.ug === undefined ? ['ALL'] : [Number(ev.ug)]);
    if (!rawUgsList.length || rawUgsList.length > 200) {
      throw Object.assign(new Error(`Lista de UGs inválida no evento #${index + 1}.`), { statusCode: 400 });
    }
    const ugsList = rawUgsList.map((u) => {
      if (String(u).toUpperCase() === 'ALL') return 'ALL';
      const n = Number(u);
      if (!Number.isInteger(n) || n <= 0 || n > 9999) {
        throw Object.assign(new Error(`UG inválida no evento #${index + 1}.`), { statusCode: 400 });
      }
      return n;
    });
    const ugsJson = JSON.stringify(ugsList);
    if (ugsJson.length > 500) {
      throw Object.assign(new Error(`Lista de UGs excede o limite no evento #${index + 1}.`), { statusCode: 400 });
    }
    const expHoras = Math.max(0, Number(ev.expurgo_horas) || 0);
    const partialScheduleJson = serializePartialSchedule(ev.partial_schedule ?? ev.partialSchedule ?? null);
    return {
      ugsJson,
      tipoId: asOptionalInt(ev.tipo_id ?? ev.typeId, 'Tipo de manutenção'),
      tipoCodigo: asText(ev.tipo_codigo || ev.tipo || campoImpacto, 'Código do tipo', 30, true),
      classificadorOns: asText(ev.classificador_ons || ev.classificacao || 'GUM', 'Classificador ONS', 10, false),
      estagio: asText(ev.estagio || 'Planejado', 'Estágio', 30, true),
      campoImpacto,
      dataInicio: dIni,
      dataFim: dFim,
      retornoDiario: Boolean(ev.retorno_diario || partialScheduleJson),
      partialScheduleJson,
      horasBrutas,
      expurgada: Boolean(ev.expurgada || expHoras > 0),
      expurgoHoras: expHoras,
      destinoExpurgo: asText(ev.destino_expurgo || (expHoras > 0 ? 'HRD' : ''), 'Destino expurgo', 10, false),
      descricao: asText(ev.descricao ?? ev.motivo ?? '', 'Descrição do evento', 240, false)
    };
  });

  return {
    nome,
    descricao,
    plantId,
    mesBase,
    horizonteMeses,
    idReferencia: Number(idRefRaw.toFixed(8)),
    aplicarExpurgos,
    baseModo,
    edicoesJson,
    eventos
  };
}

/** Normaliza a permissão de compartilhamento ('leitura' ou 'editor'). */
function normalizeSharePermission(value, { defaultValue = 'leitura' } = {}) {
  if (value === null || value === undefined || value === '') return defaultValue;
  const norm = String(value).trim().toLowerCase();
  if (norm === 'leitura' || norm === 'editor') return norm;
  throw Object.assign(new Error('Permissão de compartilhamento inválida (use leitura ou editor).'), { statusCode: 400 });
}

/** Verifica se a tabela PERF_SIMULACAO_CENARIO ou a coluna PERMISSAO já foi criada via migration. */
function mapScenarioTableError(error) {
  if (error && (
    error.number === 208
    || error.number === 207
    || /Invalid object name.*PERF_SIMULACAO_CENARIO/i.test(error.message || '')
    || /Invalid column name.*PERMISSAO/i.test(error.message || '')
  )) {
    return Object.assign(
      new Error('Tabelas de cenários simulados desatualizadas ou não instaladas. Execute npm run db:migrate:fid-scenarios.'),
      { statusCode: 503 }
    );
  }
  return error;
}

function getActorId(authUser) {
  const id = Number(authUser?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

module.exports = {
  parseScenarioPayload,
  normalizeSharePermission,
  asOptionalInt,
  getPartialScheduleColumns,
  getActorId,
  mapScenarioTableError,
  asInt,
  asText,
  asIsoDate
};
