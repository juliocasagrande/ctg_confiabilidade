/**
 * Repositório do Simulador FID:
 * - Combina o dataset regulatório ONS/MME (60 meses) com o planejamento SQL Server
 *   (vPLAN_MANUTENCAO_UGS, ENG_UHES, ENG_ATIVOS_UHE, ENG_UGS, PLAN_MANUTENCAO_TIPOS).
 * - Gerencia CRUD de cenários simulados em PERF_SIMULACAO_CENARIO e PERF_SIMULACAO_CENARIO_EVENTO.
 * - Promove eventos simulados selecionados para o planejamento oficial
 *   (PLAN_MANUTENCAO + PLAN_MANUTENCAO_PERIODO) em transação SERIALIZABLE com validação RBAC.
 */

const { getPool, sql } = require('../config/database');
const { getOnsDataset } = require('../services/onsSyncService');
const { resolveCtgOnsMeta } = require('../services/onsCatalog');
const { loadSagerFranchiseConsumption } = require('./onsSyncRepository');
const {
  normalizarEventoSql,
  agregarManutencoesMensal,
  calcularAuditoriaFranquias,
  CLASSIFICADORES_ONS
} = require('../services/onsMaintenanceEngine');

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

function extractUnitNumber(unitName) {
  const text = String(unitName || '').trim();
  if (/^UGA/i.test(text)) return null;
  const match = text.match(/^UG[-\s]*0*(\d+)$/i) || text.match(/^0*(\d+)$/);
  return match ? Number(match[1]) : null;
}

/** Carrega catálogo de UHEs/UGs, tipos de manutenção e eventos do SQL Server. */
async function loadSqlPlanningContext(allowedPlantIds = null) {
  const pool = await getPool();
  const allowedJson = allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds);

  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedJson)
    .query(`
      SELECT U.UP_COD AS plantId, U.ORDEM AS plantOrder,
        LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS shortName,
        LTRIM(RTRIM(COALESCE(U.NOME, U.NOME_CURTO))) AS fullName,
        LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS acronym,
        LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
        A.ATIVO_UHE_ID AS unitId,
        LTRIM(RTRIM(A.NOME)) AS unitName,
        CAST(ISNULL(G.POTENCIA, 0) AS float) AS powerMw
      FROM dbo.ENG_UHES AS U
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.UHE_ID = U.UP_COD
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
      WHERE U.ATIVO = 1
        AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
      ORDER BY U.ORDEM, U.NOME_CURTO, A.NOME;

      SELECT TIPO_ID AS id, LTRIM(RTRIM(TIPO)) AS code,
        LTRIM(RTRIM(COALESCE(TIPO_DESCRICAO, TIPO))) AS name
      FROM dbo.PLAN_MANUTENCAO_TIPOS
      ORDER BY TIPO_ID;

      SELECT P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG,
        P.[UG PRINCIPAL] AS ugPrincipal,
        P.POTENCIA, P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO_ID, P.TIPO,
        P.DESCRICAO, P.DESCRICAO_COMPLETA, P.STATUS, P.OBSERVACAO,
        P.MES, P.ANO, P.INICIO, P.TERMINO, P.DURACAO_DIAS,
        P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE
      FROM dbo.vPLAN_MANUTENCAO_UGS AS P
      WHERE P.PLANO = 'Sim'
        AND (@allowedPlants IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
      ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;
    `);

  const plantsByCeg = new Map();
  const plantsById = new Map();

  for (const row of result.recordsets[0]) {
    const plantId = Number(row.plantId);
    const onsMeta = resolveCtgOnsMeta({
      acronym: row.acronym,
      shortName: row.shortName,
      name: row.fullName
    });
    if (!plantsById.has(plantId)) {
      const entry = {
        plantId,
        shortName: row.shortName,
        fullName: row.fullName,
        acronym: row.acronym,
        complexName: row.complexName,
        cod_ceg: onsMeta ? onsMeta.cod_ceg : null,
        sigla: onsMeta ? onsMeta.sigla : row.acronym,
        units: []
      };
      plantsById.set(plantId, entry);
      if (onsMeta) plantsByCeg.set(onsMeta.cod_ceg, entry);
    }
    plantsById.get(plantId).units.push({
      unitId: Number(row.unitId),
      unitName: row.unitName,
      numeroUg: extractUnitNumber(row.unitName),
      powerMw: Number(row.powerMw) || 0
    });
  }

  const maintenanceTypes = result.recordsets[1].map((row) => ({
    id: Number(row.id),
    code: row.code,
    name: row.name
  }));

  const normalizedEvents = result.recordsets[2]
    .map((row) => normalizarEventoSql(row))
    .filter(Boolean);

  return { plantsByCeg, plantsById, maintenanceTypes, normalizedEvents };
}

/** Monta o payload completo para o Simulador FID respeitando o escopo RBAC de UHEs. */
async function getFidSimulatorData({ allowedPlantIds = null } = {}) {
  let sqlCtx = null;
  let sqlWarning = null;
  let sagerFranquias = null;

  const [dataset, sqlRes, sagerRes] = await Promise.all([
    getOnsDataset(),
    loadSqlPlanningContext(allowedPlantIds).then((value) => ({ ok: true, value })).catch((error) => ({ ok: false, error })),
    loadSagerFranchiseConsumption({ allowedPlantIds }).catch(() => null)
  ]);

  if (sqlRes.ok) {
    sqlCtx = sqlRes.value;
    sagerFranquias = sagerRes;
  } else {
    // Se RBAC restringir explicitamente a lista de UHEs e o banco estiver inacessível,
    // nunca amplia visibilidade além do permitido.
    if (allowedPlantIds !== null) {
      throw sqlRes.error;
    }
    console.error('Planejamento SQL indisponível no Simulador FID:', sqlRes.error.message);
    sqlWarning = 'Planejamento SQL indisponível localmente. Exibindo base regulatória ONS.';
  }

  let usinas = dataset.usinas.map((u) => {
    const sqlPlant = sqlCtx?.plantsByCeg.get(u.cod_ceg) || null;
    return {
      ...u,
      plantId: sqlPlant ? sqlPlant.plantId : null,
      sqlUnits: sqlPlant ? sqlPlant.units : []
    };
  });

  if (allowedPlantIds !== null) {
    const allowedSet = new Set(allowedPlantIds.map(Number));
    usinas = usinas.filter((u) => u.plantId !== null && allowedSet.has(u.plantId));
  }

  const visibleCegs = new Set(usinas.map((u) => u.cod_ceg));
  const ugs = dataset.ugs.filter((g) => visibleCegs.has(g.cod_ceg)).map((g) => {
    const sqlPlant = sqlCtx?.plantsByCeg.get(g.cod_ceg);
    const matchedUnit = sqlPlant?.units.find((u) => u.numeroUg === Number(g.ug));
    return {
      ...g,
      plantId: sqlPlant ? sqlPlant.plantId : null,
      unitId: matchedUnit ? matchedUnit.unitId : null,
      unitName: matchedUnit ? matchedUnit.unitName : `UG${String(g.ug).padStart(2, '0')}`
    };
  });

  const horas = dataset.horas.filter((h) => visibleCegs.has(h.cod_ceg));
  const mensal = dataset.mensal.filter((m) => visibleCegs.has(m.cod_ceg));
  const acumulado = dataset.acumulado.filter((a) => visibleCegs.has(a.cod_ceg));
  const conciliacao = dataset.conciliacao.filter((c) => visibleCegs.has(c.cod_ceg));

  const visibleEvents = (sqlCtx?.normalizedEvents || []).filter(
    (ev) => ev.no_escopo_ons && visibleCegs.has(ev.cod_ceg)
  );
  const manutencoesMensal = agregarManutencoesMensal(visibleEvents);
  const auditoriaFranquias = calcularAuditoriaFranquias(visibleEvents, sagerFranquias);

  return {
    mes_base: dataset.mes_base,
    gerado_utc: dataset.gerado_utc,
    conciliacao_resumo: dataset.conciliacao_resumo,
    sql_conectado: Boolean(sqlCtx),
    sql_aviso: sqlWarning,
    usinas,
    ugs,
    horas,
    mensal,
    acumulado,
    conciliacao,
    projecao_faixas: dataset.projecao_faixas || [],
    manutencoes_mensal: manutencoesMensal,
    manutencoes_eventos: visibleEvents,
    auditoria_franquias: auditoriaFranquias,
    tipos_manutencao: sqlCtx?.maintenanceTypes || [],
    classificacoes_ons: CLASSIFICADORES_ONS
  };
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
  if (!Number.isInteger(horizonteMeses) || horizonteMeses < 1 || horizonteMeses > 240) {
    throw Object.assign(new Error('Horizonte de simulação inválido (deve ser entre 1 e 240 meses).'), { statusCode: 400 });
  }
  const configObj = payload.config && typeof payload.config === 'object' && !Array.isArray(payload.config) ? payload.config : {};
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
  if (eventosRaw.length > 500) {
    throw Object.assign(new Error('Um cenário suporta no máximo 500 eventos simulados.'), { statusCode: 400 });
  }

  const eventos = eventosRaw.map((ev, index) => {
    const horasBrutas = Number(ev.horas_brutas ?? ev.horas);
    if (!Number.isFinite(horasBrutas) || horasBrutas <= 0 || horasBrutas > 9000) {
      throw Object.assign(new Error(`Horas brutas inválidas no evento #${index + 1}.`), { statusCode: 400 });
    }
    const inicioStr = String(ev.data_inicio || ev.inicio || `${mesBase}-01`).slice(0, 10);
    const fimStr = String(ev.data_fim || ev.termino || inicioStr).slice(0, 10);
    const dIni = asIsoDate(inicioStr, `Data inicial do evento #${index + 1}`);
    const dFim = asIsoDate(fimStr, `Data final do evento #${index + 1}`);
    if (dFim < dIni) {
      throw Object.assign(new Error(`Evento #${index + 1}: data final anterior à inicial.`), { statusCode: 400 });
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
    return {
      ugsJson,
      tipoId: asOptionalInt(ev.tipo_id ?? ev.typeId, 'Tipo de manutenção'),
      tipoCodigo: asText(ev.tipo_codigo || ev.tipo || campoImpacto, 'Código do tipo', 30, true),
      classificadorOns: asText(ev.classificador_ons || ev.classificacao || 'GUM', 'Classificador ONS', 10, false),
      estagio: asText(ev.estagio || 'Planejado', 'Estágio', 30, true),
      campoImpacto,
      dataInicio: dIni,
      dataFim: dFim,
      retornoDiario: Boolean(ev.retorno_diario),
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

/** Verifica se a tabela PERF_SIMULACAO_CENARIO já foi criada via migration 006. */
function mapScenarioTableError(error) {
  if (error && (error.number === 208 || /Invalid object name.*PERF_SIMULACAO_CENARIO/i.test(error.message || ''))) {
    return Object.assign(
      new Error('Tabelas de cenários simulados não instaladas. Execute npm run db:migrate:fid-scenarios.'),
      { statusCode: 503 }
    );
  }
  return error;
}

/** Lista cenários ativos visíveis ao usuário conforme escopo de UHEs. */
async function listScenarios({ allowedPlantIds = null, plantId = null } = {}) {
  const filterPlant = asOptionalInt(plantId, 'UHE');
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
      .input('plantId', sql.Int, filterPlant)
      .query(`
        SELECT C.CENARIO_ID AS id, C.UHE_ID AS plantId,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME, ''))) AS uheNome,
          LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS uheSigla,
          C.NOME AS nome, C.DESCRICAO AS descricao, C.MES_BASE AS mes_base,
          C.HORIZONTE_MESES AS horizonte_meses, C.ID_REFERENCIA AS id_referencia,
          C.APLICAR_EXPURGOS AS aplicar_expurgos, C.BASE_MODO AS base_modo,
          C.EDICOES_JSON AS edicoes_json,
          C.CRIADO_POR AS criado_por_id,
          COALESCE(FC.NOME, CAST(C.CRIADO_POR AS nvarchar(50))) AS criado_por,
          C.CRIADO_EM AS criado_em,
          C.ALTERADO_POR AS alterado_por_id,
          COALESCE(FA.NOME, CAST(C.ALTERADO_POR AS nvarchar(50))) AS alterado_por,
          C.ALTERADO_EM AS alterado_em
        FROM dbo.PERF_SIMULACAO_CENARIO AS C
        LEFT JOIN dbo.ENG_UHES AS U ON U.UP_COD = C.UHE_ID
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS FC ON FC.FUNCIONARIO_COD = C.CRIADO_POR
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS FA ON FA.FUNCIONARIO_COD = C.ALTERADO_POR
        WHERE C.ATIVO = 1
          AND (@plantId IS NULL OR C.UHE_ID = @plantId)
          AND (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY COALESCE(C.ALTERADO_EM, C.CRIADO_EM) DESC, C.CENARIO_ID DESC;

        SELECT E.EVENTO_ID AS id, E.CENARIO_ID AS cenario_id, E.UGS_JSON AS ugs_json,
          E.TIPO_ID AS tipo_id, E.TIPO_CODIGO AS tipo_codigo,
          E.CLASSIFICADOR_ONS AS classificador_ons, E.ESTAGIO AS estagio,
          E.CAMPO_IMPACTO AS campo_impacto, E.DATA_INICIO AS data_inicio,
          E.DATA_FIM AS data_fim, E.RETORNO_DIARIO AS retorno_diario,
          E.HORAS_BRUTAS AS horas_brutas, E.EXPURGADA AS expurgada,
          E.EXPURGO_HORAS AS expurgo_horas, E.DESTINO_EXPURGO AS destino_expurgo,
          E.DESCRICAO AS descricao, E.EFETIVADO AS efetivado
        FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = E.CENARIO_ID
        WHERE C.ATIVO = 1
          AND (@plantId IS NULL OR C.UHE_ID = @plantId)
          AND (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY E.CENARIO_ID, E.EVENTO_ID;
      `);

    const eventsByScenario = new Map();
    for (const ev of result.recordsets[1]) {
      const sid = Number(ev.cenario_id);
      if (!eventsByScenario.has(sid)) eventsByScenario.set(sid, []);
      let ugs = ['ALL'];
      try { ugs = JSON.parse(ev.ugs_json || '["ALL"]'); } catch { ugs = ['ALL']; }
      eventsByScenario.get(sid).push({
        id: Number(ev.id),
        ugs,
        ug: ugs.length === 1 ? ugs[0] : 'ALL',
        tipo_id: ev.tipo_id ? Number(ev.tipo_id) : null,
        tipo_codigo: ev.tipo_codigo || '',
        tipo: ev.campo_impacto || ev.tipo_codigo || 'HDP',
        campo_impacto: ev.campo_impacto || 'HDP',
        classificacao: ev.classificador_ons || 'GUM',
        estagio: ev.estagio || 'Planejado',
        inicio: ev.data_inicio ? new Date(ev.data_inicio).toISOString().slice(0, 10) : null,
        termino: ev.data_fim ? new Date(ev.data_fim).toISOString().slice(0, 10) : null,
        retorno_diario: Boolean(ev.retorno_diario),
        horas: Number(ev.horas_brutas) || 0,
        horas_brutas: Number(ev.horas_brutas) || 0,
        expurgada: Boolean(ev.expurgada),
        expurgo_horas: Number(ev.expurgo_horas) || 0,
        destino_expurgo: ev.destino_expurgo || 'HRD',
        descricao: ev.descricao || '',
        efetivado: Boolean(ev.efetivado)
      });
    }

    const items = result.recordsets[0].map((row) => {
      let config = {};
      try { config = row.edicoes_json ? JSON.parse(row.edicoes_json) : {}; } catch { config = {}; }
      const meta = resolveCtgOnsMeta({ acronym: row.uheSigla, shortName: row.uheNome });
      const id = Number(row.id);
      return {
        id,
        nome: row.nome,
        descricao: row.descricao || '',
        plantId: Number(row.plantId),
        cod_ceg: meta ? meta.cod_ceg : (config.cod_ceg || null),
        uheNome: row.uheNome || meta?.usina || '',
        mes_base: row.mes_base,
        horizonte_meses: Number(row.horizonte_meses) || 60,
        id_referencia: Number(row.id_referencia),
        config: {
          ...config,
          idRefPct: Number((Number(row.id_referencia) * 100).toFixed(3)),
          incluirPlano: row.base_modo !== 'zero',
          aplicarExpurgos: Boolean(row.aplicar_expurgos)
        },
        eventos: eventsByScenario.get(id) || [],
        criado_por: row.criado_por || null,
        criado_em: row.criado_em,
        alterado_por: row.alterado_por || null,
        alterado_em: row.alterado_em
      };
    });

    return { items, total: items.length };
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

async function insertScenarioEvents(transaction, scenarioId, eventos) {
  if (!eventos.length) return;
  const rows = eventos.map((ev) => ({
    ugsJson: ev.ugsJson,
    tipoId: ev.tipoId,
    tipoCodigo: ev.tipoCodigo,
    classificadorOns: ev.classificadorOns,
    estagio: ev.estagio,
    campoImpacto: ev.campoImpacto,
    dataInicio: ev.dataInicio instanceof Date ? ev.dataInicio.toISOString().slice(0, 10) : String(ev.dataInicio).slice(0, 10),
    dataFim: ev.dataFim instanceof Date ? ev.dataFim.toISOString().slice(0, 10) : String(ev.dataFim).slice(0, 10),
    retornoDiario: ev.retornoDiario ? 1 : 0,
    horasBrutas: ev.horasBrutas,
    expurgada: ev.expurgada ? 1 : 0,
    expurgoHoras: ev.expurgoHoras,
    destinoExpurgo: ev.destinoExpurgo,
    descricao: ev.descricao
  }));
  await new sql.Request(transaction)
    .input('scenarioId', sql.BigInt, scenarioId)
    .input('eventsJson', sql.NVarChar(sql.MAX), JSON.stringify(rows))
    .query(`
      INSERT INTO dbo.PERF_SIMULACAO_CENARIO_EVENTO
        (CENARIO_ID, UGS_JSON, TIPO_ID, TIPO_CODIGO, CLASSIFICADOR_ONS, ESTAGIO,
         CAMPO_IMPACTO, DATA_INICIO, DATA_FIM, RETORNO_DIARIO, HORAS_BRUTAS,
         EXPURGADA, EXPURGO_HORAS, DESTINO_EXPURGO, DESCRICAO)
      SELECT
        @scenarioId, E.ugsJson, E.tipoId, E.tipoCodigo, E.classificadorOns, E.estagio,
        E.campoImpacto, E.dataInicio, E.dataFim, E.retornoDiario, E.horasBrutas,
        E.expurgada, E.expurgoHoras, E.destinoExpurgo, E.descricao
      FROM OPENJSON(@eventsJson) WITH (
        ugsJson nvarchar(500) '$.ugsJson',
        tipoId int '$.tipoId',
        tipoCodigo nvarchar(30) '$.tipoCodigo',
        classificadorOns varchar(10) '$.classificadorOns',
        estagio nvarchar(30) '$.estagio',
        campoImpacto varchar(10) '$.campoImpacto',
        dataInicio date '$.dataInicio',
        dataFim date '$.dataFim',
        retornoDiario bit '$.retornoDiario',
        horasBrutas decimal(12, 4) '$.horasBrutas',
        expurgada bit '$.expurgada',
        expurgoHoras decimal(12, 4) '$.expurgoHoras',
        destinoExpurgo varchar(10) '$.destinoExpurgo',
        descricao nvarchar(240) '$.descricao'
      ) AS E;
    `);
}

function getActorId(authUser) {
  const id = Number(authUser?.id);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

async function createScenario(payload, authUser, allowedPlantIds = null) {
  const data = parseScenarioPayload(payload);
  if (allowedPlantIds !== null && !allowedPlantIds.includes(data.plantId)) {
    throw Object.assign(new Error('Você não possui permissão para salvar cenários nesta UHE.'), { statusCode: 403 });
  }
  const actorId = getActorId(authUser);
  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const inserted = await new sql.Request(transaction)
        .input('plantId', sql.Int, data.plantId)
        .input('nome', sql.NVarChar(100), data.nome)
        .input('descricao', sql.NVarChar(240), data.descricao)
        .input('mesBase', sql.Char(7), data.mesBase)
        .input('horizonte', sql.Int, data.horizonteMeses)
        .input('idRef', sql.Decimal(10, 8), data.idReferencia)
        .input('aplicarExp', sql.Bit, data.aplicarExpurgos ? 1 : 0)
        .input('baseModo', sql.VarChar(10), data.baseModo)
        .input('edicoesJson', sql.NVarChar(sql.MAX), data.edicoesJson)
        .input('actorId', sql.BigInt, actorId)
        .query(`
          INSERT INTO dbo.PERF_SIMULACAO_CENARIO
            (UHE_ID, NOME, DESCRICAO, MES_BASE, HORIZONTE_MESES, ID_REFERENCIA,
             APLICAR_EXPURGOS, BASE_MODO, EDICOES_JSON, ATIVO, CRIADO_POR, CRIADO_EM)
          OUTPUT INSERTED.CENARIO_ID AS id
          VALUES
            (@plantId, @nome, @descricao, @mesBase, @horizonte, @idRef,
             @aplicarExp, @baseModo, @edicoesJson, 1, @actorId, SYSUTCDATETIME());
        `);
      const id = Number(inserted.recordset[0].id);
      await insertScenarioEvents(transaction, id, data.eventos);
      await transaction.commit();
      return { id, nome: data.nome };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

async function updateScenario(scenarioIdValue, payload, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const data = parseScenarioPayload(payload);
  if (allowedPlantIds !== null && !allowedPlantIds.includes(data.plantId)) {
    throw Object.assign(new Error('Você não possui permissão para salvar cenários nesta UHE.'), { statusCode: 403 });
  }
  const actorId = getActorId(authUser);
  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para editar este cenário.'), { statusCode: 403 });
      }

      await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .input('plantId', sql.Int, data.plantId)
        .input('nome', sql.NVarChar(100), data.nome)
        .input('descricao', sql.NVarChar(240), data.descricao)
        .input('mesBase', sql.Char(7), data.mesBase)
        .input('horizonte', sql.Int, data.horizonteMeses)
        .input('idRef', sql.Decimal(10, 8), data.idReferencia)
        .input('aplicarExp', sql.Bit, data.aplicarExpurgos ? 1 : 0)
        .input('baseModo', sql.VarChar(10), data.baseModo)
        .input('edicoesJson', sql.NVarChar(sql.MAX), data.edicoesJson)
        .input('actorId', sql.BigInt, actorId)
        .query(`
          UPDATE dbo.PERF_SIMULACAO_CENARIO
          SET UHE_ID = @plantId, NOME = @nome, DESCRICAO = @descricao, MES_BASE = @mesBase,
              HORIZONTE_MESES = @horizonte, ID_REFERENCIA = @idRef,
              APLICAR_EXPURGOS = @aplicarExp, BASE_MODO = @baseModo, EDICOES_JSON = @edicoesJson,
              ALTERADO_POR = @actorId, ALTERADO_EM = SYSUTCDATETIME()
          WHERE CENARIO_ID = @id AND ATIVO = 1;
          DELETE FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO WHERE CENARIO_ID = @id;
        `);
      await insertScenarioEvents(transaction, scenarioId, data.eventos);
      await transaction.commit();
      return { id: scenarioId, nome: data.nome };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

async function deleteScenario(scenarioIdValue, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para excluir este cenário.'), { statusCode: 403 });
      }
      await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .input('actorId', sql.BigInt, actorId)
        .query(`
          UPDATE dbo.PERF_SIMULACAO_CENARIO
          SET ATIVO = 0, ALTERADO_POR = @actorId, ALTERADO_EM = SYSUTCDATETIME()
          WHERE CENARIO_ID = @id AND ATIVO = 1;
        `);
      await transaction.commit();
      return { id: scenarioId, deleted: true };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/**
 * Grava manutenções simuladas selecionadas diretamente no planejamento oficial
 * (PLAN_MANUTENCAO + PLAN_MANUTENCAO_PERIODO), validando RBAC por UHE na transação.
 */
async function commitSimulatedEventsToPlanning(payload = {}, authUser, allowedPlantIds = null) {
  const events = Array.isArray(payload.events) ? payload.events : [];
  if (!events.length) {
    throw Object.assign(new Error('Selecione ao menos um evento simulado para gravar no planejamento.'), { statusCode: 400 });
  }
  if (events.length > 100) {
    throw Object.assign(new Error('Limite máximo de 100 eventos por envio ao planejamento.'), { statusCode: 400 });
  }

  const normalized = events.map((ev, idx) => {
    const start = asIsoDate(ev.start || ev.inicio, `Data inicial do evento #${idx + 1}`);
    const end = asIsoDate(ev.end || ev.termino, `Data final do evento #${idx + 1}`);
    if (end < start) {
      throw Object.assign(new Error(`Evento #${idx + 1}: data final anterior à data inicial.`), { statusCode: 400 });
    }
    const expurgoHorasRaw = Number(ev.expurgoHoras ?? ev.expurgo_horas ?? 0);
    if (!Number.isFinite(expurgoHorasRaw) || expurgoHorasRaw < 0 || expurgoHorasRaw > 9000) {
      throw Object.assign(new Error(`Horas de expurgo inválidas no evento #${idx + 1}.`), { statusCode: 400 });
    }
    return {
      unitId: asInt(ev.unitId ?? ev.ugId, `UG do evento #${idx + 1}`),
      typeId: asInt(ev.typeId ?? ev.tipoId, `Tipo de manutenção do evento #${idx + 1}`),
      description: asText(ev.description || ev.descricao || 'Manutenção Simulada (FID)', `Descrição do evento #${idx + 1}`, 150, true),
      fullDescription: asText(ev.fullDescription || ev.descricaoCompleta || ev.description || ev.descricao, 'Descrição completa', 4000, false),
      classification: asText(ev.classification || ev.classificacao || 'GUM', 'Classificação', 50, true).toUpperCase(),
      legend: asText(ev.legend || ev.legenda || 'SIM-FID', 'Legenda', 150, false),
      expurgoHoras: Number(expurgoHorasRaw.toFixed(2)),
      retornoDiario: Boolean(ev.retornoDiario ?? ev.retorno_diario),
      start,
      end,
      observation: asText(
        ev.observation || `Originado do Simulador FID por ${authUser?.name || authUser?.email || 'usuário'}`,
        'Observação',
        4000,
        false
      ),
      autoGenerated: Boolean(ev.autoGenerated ?? ev.auto_generated),
      autoFactor: (() => {
        const raw = ev.fatorUtilizacao ?? ev.fator_utilizacao;
        if (raw === null || raw === undefined || raw === '') return null;
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0 || n > 1) {
          throw Object.assign(new Error(`Fator de utilização inválido no evento #${idx + 1}.`), { statusCode: 400 });
        }
        return Number(n.toFixed(4));
      })()
    };
  });

  const uniqueUnitIds = [...new Set(normalized.map((item) => item.unitId))];
  const uniqueTypeIds = [...new Set(normalized.map((item) => item.typeId))];

  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const preflight = await new sql.Request(transaction)
      .input('unitIds', sql.NVarChar(sql.MAX), JSON.stringify(uniqueUnitIds))
      .input('typeIds', sql.NVarChar(sql.MAX), JSON.stringify(uniqueTypeIds))
      .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds === null ? null : JSON.stringify(allowedPlantIds))
      .query(`
        SELECT TOP (1) ESTADO_ID AS stateId
        FROM dbo.PLAN_MANUTENCAO_ESTADOS
        WHERE UPPER(LTRIM(RTRIM(ESTADO_NOME))) = N'PLANEJADO';

        SELECT
          COUNT(DISTINCT A.ATIVO_UHE_ID) AS validUnitCount,
          SUM(CASE WHEN @allowedPlants IS NOT NULL AND A.UHE_ID NOT IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)) THEN 1 ELSE 0 END) AS disallowedCount
        FROM dbo.ENG_ATIVOS_UHE AS A WITH (HOLDLOCK)
        INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
        WHERE A.ATIVO_UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds));

        SELECT COUNT(DISTINCT TIPO_ID) AS validTypeCount
        FROM dbo.PLAN_MANUTENCAO_TIPOS
        WHERE TIPO_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@typeIds));
      `);

    const stateId = Number(preflight.recordsets[0][0]?.stateId);
    if (!stateId) {
      throw new Error('O estado Planejado não está cadastrado em PLAN_MANUTENCAO_ESTADOS.');
    }
    const validUnitCount = Number(preflight.recordsets[1][0]?.validUnitCount || 0);
    const disallowedCount = Number(preflight.recordsets[1][0]?.disallowedCount || 0);
    const validTypeCount = Number(preflight.recordsets[2][0]?.validTypeCount || 0);
    if (disallowedCount > 0) {
      throw Object.assign(new Error('Você não possui permissão para gravar cenários em produção na UHE de destino.'), { statusCode: 403 });
    }
    if (validUnitCount !== uniqueUnitIds.length || validTypeCount !== uniqueTypeIds.length) {
      throw Object.assign(new Error('UG ou tipo de manutenção inexistente no cadastro oficial.'), { statusCode: 400 });
    }

    const batchRows = normalized.map((item, idx) => ({
      seq: idx + 1,
      unitId: item.unitId,
      typeId: item.typeId,
      description: item.description,
      fullDescription: item.fullDescription,
      classification: item.classification,
      expurgoHoras: item.expurgoHoras,
      retornoDiario: item.retornoDiario ? 1 : 0,
      legend: item.legend,
      startIso: item.start instanceof Date ? item.start.toISOString().slice(0, 19) : `${String(item.start).slice(0, 10)}T00:00:00`,
      endIso: item.end instanceof Date ? item.end.toISOString().slice(0, 19) : `${String(item.end).slice(0, 10)}T00:00:00`,
      observation: item.observation,
      autoGenerated: item.autoGenerated ? 1 : 0,
      autoFactor: item.autoFactor
    }));

    const insertRes = await new sql.Request(transaction)
      .input('eventsJson', sql.NVarChar(sql.MAX), JSON.stringify(batchRows))
      .input('stateId', sql.Int, stateId)
      .input('actorId', sql.BigInt, getActorId(authUser) || null)
      .query(`
        DECLARE @basePlanId int;
        SELECT @basePlanId = ISNULL(MAX(PLAN_ID), 0) FROM dbo.PLAN_MANUTENCAO WITH (UPDLOCK, HOLDLOCK);

        DECLARE @Batch TABLE (
          planId int NOT NULL PRIMARY KEY,
          unitId int NOT NULL,
          typeId int NOT NULL,
          description nvarchar(150) NOT NULL,
          fullDescription nvarchar(max) NULL,
          classification nvarchar(50) NOT NULL,
          expurgoHoras float NOT NULL,
          retornoDiario bit NOT NULL,
          legend nvarchar(150) NULL,
          startDate datetime NOT NULL,
          endDate datetime NOT NULL,
          observation nvarchar(max) NULL,
          autoGenerated bit NOT NULL,
          autoFactor decimal(6, 4) NULL
        );

        INSERT INTO @Batch
        SELECT
          @basePlanId + E.seq,
          E.unitId, E.typeId, E.description, E.fullDescription, E.classification,
          E.expurgoHoras, E.retornoDiario, E.legend,
          CONVERT(datetime, E.startIso, 126),
          CONVERT(datetime, E.endIso, 126),
          E.observation, E.autoGenerated, E.autoFactor
        FROM OPENJSON(@eventsJson) WITH (
          seq int '$.seq',
          unitId int '$.unitId',
          typeId int '$.typeId',
          description nvarchar(150) '$.description',
          fullDescription nvarchar(max) '$.fullDescription',
          classification nvarchar(50) '$.classification',
          expurgoHoras float '$.expurgoHoras',
          retornoDiario bit '$.retornoDiario',
          legend nvarchar(150) '$.legend',
          startIso varchar(30) '$.startIso',
          endIso varchar(30) '$.endIso',
          observation nvarchar(max) '$.observation',
          autoGenerated bit '$.autoGenerated',
          autoFactor decimal(6, 4) '$.autoFactor'
        ) AS E;

        INSERT INTO dbo.PLAN_MANUTENCAO
          (PLAN_ID, ATIVO_UHE_ID, DESCRICAO, CLASSIFICACAO, PRINCIPAL, TIPO_ID,
           EXPURGO_HORAS, RETORNO_DIARIO, BASELINE, GANTT, PLANO, LEGENDA_GRAFICO,
           DESCRICAO_COMPLETA, ATIVO)
        SELECT
          planId, unitId, description, classification, 1, typeId,
          expurgoHoras, retornoDiario, 0, 1, 1, legend, fullDescription, 1
        FROM @Batch;

        INSERT INTO dbo.PLAN_MANUTENCAO_PERIODO
          (PLAN_ID, INICIO, TERMINO, ESTADO_ID, DIAS, OBSERVACAO, IDX)
        SELECT
          planId, startDate, endDate, @stateId, DATEDIFF(DAY, startDate, endDate) + 1, observation, 1
        FROM @Batch;

        INSERT INTO dbo.PLAN_MPP_AUTO_ORIGEM (PLAN_ID, ORIGEM, FATOR_UTILIZACAO, GERADO_POR)
        SELECT planId, 'AUTO_MPP', autoFactor, @actorId
        FROM @Batch
        WHERE autoGenerated = 1;

        SELECT planId FROM @Batch ORDER BY planId;
      `);

    const createdIds = insertRes.recordset.map((r) => Number(r.planId));

    await transaction.commit();
    return { createdIds, total: createdIds.length };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = {
  getFidSimulatorData,
  listScenarios,
  createScenario,
  updateScenario,
  deleteScenario,
  commitSimulatedEventsToPlanning,
  parseScenarioPayload
};
