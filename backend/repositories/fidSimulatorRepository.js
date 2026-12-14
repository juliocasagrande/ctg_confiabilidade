/**
 * Repositório do Simulador FID:
 * - Combina o dataset regulatório ONS/MME (60 meses) com o planejamento SQL Server
 *   (vPLAN_MANUTENCAO_UGS, ENG_UHES, ENG_ATIVOS_UHE, ENG_UGS, PLAN_MANUTENCAO_TIPOS).
 * - Gerencia CRUD de cenários simulados em PERF_SIMULACAO_CENARIO e PERF_SIMULACAO_CENARIO_EVENTO.
 * - Promove eventos simulados selecionados para o planejamento oficial
 *   (PLAN_MANUTENCAO + PLAN_MANUTENCAO_PERIODO) em transação SERIALIZABLE com validação RBAC.
 */

const { getPool, sql } = require('../config/database');
const stochasticConfigs = require('../config/plants_stochastic_config.json');
const { LIMITS } = require('../services/workbookSafety');
const { getOnsDataset, readStochasticOnsHours } = require('../services/onsSyncService');
const { normalizeKey, resolveCtgOnsMeta } = require('../services/onsCatalog');
const { catalogCache, fidDataCache, sagerEventsCache, clearFidCaches } = require('../services/readCache');
const { syncKpiProjectionsSafely } = require('../services/kpiProjectionService');
const {
  normalizarEventoSql,
  agregarManutencoesMensal,
  CLASSIFICADORES_ONS
} = require('../services/onsMaintenanceEngine');
const {
  normalizePartialSchedule,
  serializePartialSchedule
} = require('../services/partialSchedule');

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

const SLIM_HORAS_CACHE = new WeakMap();

/** Projeta apenas os campos de `horas` realmente consumidos pelo motor FID (-61% de JSON). */
function getSlimHoras(dataset) {
  const raw = dataset?.horas;
  if (!Array.isArray(raw)) return [];
  const cached = SLIM_HORAS_CACHE.get(raw);
  if (cached && cached.length === raw.length) return cached;
  const slim = raw.map((h) => ({
    cod_ceg: h.cod_ceg,
    data: h.data,
    ug: h.ug,
    potencia_ug_mw: h.potencia_ug_mw,
    HP: h.HP,
    HS: h.HS,
    HDP: h.HDP,
    HDF: h.HDF,
    HEDP: h.HEDP,
    HEDF: h.HEDF,
    HRD: h.HRD,
    HDCE: h.HDCE,
    ...(h.valido !== undefined ? { valido: h.valido } : {})
  }));
  SLIM_HORAS_CACHE.set(raw, slim);
  return slim;
}

function getHistoricalLowerBoundDate() {
  const d = new Date();
  d.setUTCMonth(d.getUTCMonth() - 66);
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function plantScopeCacheKey(prefix, allowedPlantIds) {
  if (allowedPlantIds === null || allowedPlantIds === undefined) return `${prefix}:ALL`;
  const sorted = [...new Set(allowedPlantIds.map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
  return `${prefix}:${sorted.join(',')}`;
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

function extractUnitNumber(unitName) {
  const text = String(unitName || '').trim();
  if (/^UGA/i.test(text)) return null;
  const match = text.match(/^UG[-\s]*0*(\d+)$/i) || text.match(/^0*(\d+)$/);
  return match ? Number(match[1]) : null;
}

const SAGER_STAGE_PREFIX_RE = /^(?:Migrado do SAMUG|Novo Evento Inclu[ií]do|Verificado e Disponibilizado|Acordado|Consistido Informado|Solicita[cç][aã]o de Inclus[aã]o|Deferido|Em Processo de Retifica[cç][aã]o|Retificado Informado|N[aã]o Acordado)\s*-\s*[^-\r\n]*(?:-\s*|$)/i;
const SAGER_BRACKET_TAG_RE = /\[(?:Consistido|Disponibilizado|Deferido|Inserido|N[aã]o Acordado)[^\]]*\]/gi;
const SAGER_ADMIN_LINE_RE = /^(?:Novo Evento Inclu[ií]do por|Verificado e Disponibilizado por|Em Processo de Retifica[cç][aã]o por|Retificado(?: Informado)? por|Deferido(?: pelo ONS)?\b|De acordo(?:,\s*conforme|\s+com a)?\s+(?:solicita[cç][aã]o|informa[cç][aã]o)|Favor inserir este evento\b)/i;
const SAGER_SGI_PREFIX_RE = /^SGI(?:\s+Di[aá]rio|\s*\(sem desligamento\))?\s*(?:n[º°o]\.?)?\s*[\d./-]+\s*[-–:\s]*/i;

function truncateTooltipText(text, maxLen = 110) {
  const clean = String(text || '').replace(/[\u0000-\u001f¢‡]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

const SAGER_EMPTY_EQUIP_RE = /^(?:informa[cç][aã]o\s+n[aã]o\s+dispon[ií]vel|n[aã]o\s+informado|n\/?a|-+)$/i;

/**
 * Extrai uma descrição técnica concisa e legível a partir dos campos de um evento SAGER/ONS.
 */
function extractSagerEventDescription({ ocorrencia = '', equipamento = '', comentarios = '', estado = '', condicao = '' } = {}) {
  const eqRaw = String(equipamento || '').replace(/\s+/g, ' ').trim();
  const eq = SAGER_EMPTY_EQUIP_RE.test(eqRaw) ? '' : eqRaw;
  const oc = String(ocorrencia || '').replace(/\s+/g, ' ').trim();
  if (oc) {
    const hasEq = eq && oc.toLowerCase().includes(eq.toLowerCase());
    return truncateTooltipText(hasEq || !eq ? oc : `${eq}: ${oc}`);
  }

  const rawLines = String(comentarios || '').split(/\r?\n/);
  const candidates = [];
  const seen = new Set();
  for (const rawLine of rawLines) {
    let line = rawLine.trim();
    if (!line) continue;
    line = line.replace(SAGER_STAGE_PREFIX_RE, '').replace(SAGER_BRACKET_TAG_RE, '').trim();
    line = line.replace(/^[-–•*\s]+/, '').trim();
    if (!line || SAGER_ADMIN_LINE_RE.test(line)) continue;
    const hadSgi = /^SGI\b/i.test(line);
    if (hadSgi) {
      line = line.replace(SAGER_SGI_PREFIX_RE, '').replace(/^[-–•*\s]+/, '').trim();
    }
    line = line.replace(/\s+/g, ' ').trim();
    if (!line || SAGER_ADMIN_LINE_RE.test(line) || /^[\d.,;:/-]+$/.test(line)) continue;
    const normKey = line.toLowerCase();
    if (seen.has(normKey)) continue;
    seen.add(normKey);
    candidates.push({ line, hadSgi });
  }

  if (candidates.length) {
    const preferred = candidates.find((c) => c.hadSgi && c.line.length >= 12)
      || candidates.find((c) => c.line.length >= 12)
      || candidates[0];
    return truncateTooltipText(preferred.line);
  }

  if (eq) return truncateTooltipText(eq);

  const st = String(estado || '').trim().toUpperCase();
  const cond = String(condicao || '').trim().toUpperCase();
  if (st === 'DPR') return 'Desligamento programado (DPR)';
  if (st === 'DUR') return 'Desligamento em urgência (DUR)';
  if (st === 'DAU') return 'Desligamento automático (DAU)';
  if (st === 'DEM') return 'Desligamento em emergência (DEM)';
  if (cond === 'RFO') return 'Restrição forçada (HEDF)';
  if (cond === 'RPR') return 'Restrição programada (HEDP)';
  return 'Indisponibilidade registrada (ONS)';
}

/** Carrega eventos históricos consolidados do SAGER/ONS (últimos 66 meses) para explicação de saída/entrada na janela de 60m. */
async function loadSqlHistoricalSagerEvents(allowedPlantIds = null, { plantId = null } = {}) {
  const pool = await getPool();
  const allowedJson = allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds);
  const minDate = getHistoricalLowerBoundDate();
  const filterPlant = plantId != null ? asOptionalInt(plantId, 'UHE') : null;
  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedJson)
    .input('plantId', sql.Int, filterPlant)
    .input('minDate', sql.DateTime, minDate)
    .query(`
      ;WITH Agg AS (
        SELECT
          P.UHE_ID,
          RTRIM(ISNULL(P.UHE, '')) AS UHE,
          P.UG_ID,
          RTRIM(ISNULL(P.UG, '')) AS UG,
          P.ANO,
          P.MES,
          RTRIM(ISNULL(P.ESTADO, '')) AS ESTADO,
          RTRIM(ISNULL(P.ORIGEM, '')) AS ORIGEM,
          RTRIM(ISNULL(P.CONDICAO, '')) AS CONDICAO,
          RTRIM(ISNULL(P.NUMERO_ONS, '')) AS NUMERO_ONS,
          MIN(P.INICIO) AS INICIO,
          MAX(P.TERMINO) AS TERMINO,
          SUM(CAST(ISNULL(P.HDP, 0) AS float)) AS HDP,
          SUM(CAST(ISNULL(P.HEDP, 0) AS float)) AS HEDP,
          SUM(CAST(ISNULL(P.HDF, 0) AS float)) AS HDF,
          SUM(CAST(ISNULL(P.HEDF, 0) AS float)) AS HEDF
        FROM dbo.vPERF_ONS_SAGER_PARAMETROS P
        WHERE P.INICIO >= @minDate
          AND (ISNULL(P.HDP, 0) + ISNULL(P.HEDP, 0) + ISNULL(P.HDF, 0) + ISNULL(P.HEDF, 0)) > 0
          AND (@plantId IS NULL OR P.UHE_ID = @plantId)
          AND (@allowedPlants IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        GROUP BY
          P.UHE_ID, RTRIM(ISNULL(P.UHE, '')), P.UG_ID, RTRIM(ISNULL(P.UG, '')), P.ANO, P.MES,
          RTRIM(ISNULL(P.ESTADO, '')), RTRIM(ISNULL(P.ORIGEM, '')),
          RTRIM(ISNULL(P.CONDICAO, '')), RTRIM(ISNULL(P.NUMERO_ONS, ''))
        HAVING SUM(CAST(ISNULL(P.HDP, 0) + ISNULL(P.HEDP, 0) + ISNULL(P.HDF, 0) + ISNULL(P.HEDF, 0) AS float)) >= 0.05
      )
      SELECT
        A.UHE_ID, A.UHE, A.UG_ID, A.UG, A.ANO, A.MES,
        A.ESTADO, A.ORIGEM, A.CONDICAO, A.NUMERO_ONS,
        A.INICIO, A.TERMINO, A.HDP, A.HEDP, A.HDF, A.HEDF,
        ISNULL(F.OCORRENCIA, '') AS OCORRENCIA,
        ISNULL(EQ.EQUIPAMENTO_PT, '') AS EQUIPAMENTO,
        CASE
          WHEN NULLIF(LTRIM(RTRIM(ISNULL(F.OCORRENCIA, ''))), '') IS NOT NULL THEN N''
          ELSE LEFT(ISNULL(S.COMENTARIOS, N''), 2000)
        END AS COMENTARIOS
      FROM Agg A
      OUTER APPLY (
        SELECT TOP 1 SG.ID, SG.COMENTARIOS
        FROM dbo.PERF_ONS_SAGER SG
        WHERE SG.UG_ID = A.UG_ID AND SG.NUMERO_ONS = A.NUMERO_ONS
        ORDER BY SG.DATA_INICIO_VERIFICADA
      ) S
      LEFT JOIN dbo.PERF_DESLIG_FORCADO F ON F.SAGER_ID = S.ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS EQ ON EQ.ID = F.EQUIPAMENTO_ID
      ORDER BY A.ANO, A.MES, A.UHE, (A.HDP + A.HEDP + A.HDF + A.HEDF) DESC;
    `);

  return (result.recordset || []).map((row) => {
    const hdp = Number(row.HDP) || 0;
    const hedp = Number(row.HEDP) || 0;
    const hdf = Number(row.HDF) || 0;
    const hedf = Number(row.HEDF) || 0;
    const prog = Number((hdp + hedp).toFixed(4));
    const forc = Number((hdf + hedf).toFixed(4));
    const ugStr = String(row.UG || '').trim();
    const ugNum = extractUnitNumber(ugStr);
    const mes = `${row.ANO}-${String(row.MES).padStart(2, '0')}`;
    const toIsoDateOnly = (val) => {
      if (!val) return null;
      if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString().slice(0, 10);
      const m = String(val).trim().match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? m[1] : null;
    };
    const inicio = toIsoDateOnly(row.INICIO);
    const termino = toIsoDateOnly(row.TERMINO);
    const estado = String(row.ESTADO || '').trim().toUpperCase();
    const condicao = String(row.CONDICAO || '').trim().toUpperCase();
    return {
      uhe_id: Number(row.UHE_ID) || null,
      sigla: String(row.UHE || '').trim().toUpperCase(),
      ug: ugNum,
      ug_str: ugStr || (ugNum != null ? `UG-${String(ugNum).padStart(2, '0')}` : ''),
      mes,
      estado,
      condicao,
      origem: String(row.ORIGEM || '').trim().toUpperCase(),
      numero_ons: String(row.NUMERO_ONS || '').trim(),
      equipamento: String(row.EQUIPAMENTO || '').trim(),
      inicio,
      termino,
      hdp: Number(hdp.toFixed(4)),
      hedp: Number(hedp.toFixed(4)),
      hdf: Number(hdf.toFixed(4)),
      hedf: Number(hedf.toFixed(4)),
      prog,
      forc,
      descricao: extractSagerEventDescription({
        ocorrencia: row.OCORRENCIA,
        equipamento: row.EQUIPAMENTO,
        comentarios: row.COMENTARIOS,
        estado,
        condicao
      })
    };
  });
}

/** Carrega catálogo de UHEs/UGs, tipos de manutenção e (opcionalmente) eventos do SQL Server. */
async function loadSqlPlanningContext(allowedPlantIds = null, { includeEvents = true } = {}) {
  const pool = await getPool();
  const partialCols = await getPartialScheduleColumns(pool);
  const allowedJson = allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds);
  const minDate = getHistoricalLowerBoundDate();
  const eventsQuery = includeEvents
    ? `
      SELECT P.PLAN_ID, P.POLO, P.UHE_ID, P.UHE, P.UG_ID, P.UG,
        P.[UG PRINCIPAL] AS ugPrincipal,
        P.POTENCIA, P.CLASSIFICACAO, P.RETORNO_DIARIO, P.TIPO_ID, P.TIPO,
        ${partialCols.plan ? 'PM.JORNADA_PARCIAL_JSON' : 'CAST(NULL AS nvarchar(500))'} AS JORNADA_PARCIAL_JSON,
        P.DESCRICAO, LEFT(ISNULL(P.DESCRICAO_COMPLETA, N''), 400) AS DESCRICAO_COMPLETA,
        P.STATUS, N'' AS OBSERVACAO,
        P.MES, P.ANO, P.INICIO, P.TERMINO, P.DURACAO_DIAS,
        P.EXPURGO_HORAS, P.INDISP_HORAS, P.PLANO, P.BASELINE
      FROM dbo.vPLAN_MANUTENCAO_UGS AS P
      ${partialCols.plan ? 'LEFT JOIN dbo.PLAN_MANUTENCAO AS PM ON PM.PLAN_ID = P.PLAN_ID' : ''}
      WHERE P.PLANO = 'Sim'
        AND P.TERMINO >= @minDate
        AND UPPER(LTRIM(RTRIM(ISNULL(P.STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND (@allowedPlants IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
      ORDER BY P.INICIO, P.UHE, P.UG, P.PLAN_ID;`
    : '';

  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedJson)
    .input('minDate', sql.DateTime, minDate)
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
      ${eventsQuery}
    `);

  const plantsByCeg = new Map();
  const plantsById = new Map();

  for (const row of result.recordsets[0]) {
    const plantId = Number(row.plantId);
    let entry = plantsById.get(plantId);
    if (!entry) {
      const onsMeta = resolveCtgOnsMeta({
        acronym: row.acronym,
        shortName: row.shortName,
        name: row.fullName
      });
      entry = {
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
    entry.units.push({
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

  const normalizedEvents = includeEvents && result.recordsets[2]
    ? result.recordsets[2].map((row) => normalizarEventoSql(row)).filter(Boolean)
    : [];

  return { plantsByCeg, plantsById, maintenanceTypes, normalizedEvents };
}

function buildVisibleCatalog(dataset, sqlCtx, allowedPlantIds) {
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

  return { usinas, ugs, visibleCegs };
}

/** Catálogo leve (UHEs, UGs, tipos e classificadores) para rotas auxiliares de Excel. */
async function getFidCatalogData({ allowedPlantIds = null } = {}) {
  const cacheKey = plantScopeCacheKey('fid-catalog', allowedPlantIds);
  return catalogCache.get(cacheKey, async () => {
    let sqlCtx = null;
    const [dataset, sqlRes] = await Promise.all([
      getOnsDataset(),
      loadSqlPlanningContext(allowedPlantIds, { includeEvents: false })
        .then((value) => ({ ok: true, value }))
        .catch((error) => ({ ok: false, error }))
    ]);
    if (sqlRes.ok) {
      sqlCtx = sqlRes.value;
    } else if (allowedPlantIds !== null) {
      throw sqlRes.error;
    }
    const { usinas, ugs } = buildVisibleCatalog(dataset, sqlCtx, allowedPlantIds);
    return {
      usinas,
      ugs,
      tipos_manutencao: sqlCtx?.maintenanceTypes || [],
      classificacoes_ons: CLASSIFICADORES_ONS
    };
  });
}

/** Carrega eventos históricos SAGER sob demanda para 1 usina (ou escopo permitido), com cache longo. */
async function getFidSagerEvents({ allowedPlantIds = null, plantId = null } = {}) {
  const filterPlant = asOptionalInt(plantId, 'UHE');
  if (filterPlant !== null && allowedPlantIds !== null && !allowedPlantIds.includes(filterPlant)) {
    throw Object.assign(new Error('Usina não permitida para o seu perfil de acesso.'), { statusCode: 403 });
  }
  const cacheKey = filterPlant !== null
    ? `fid-sager:plant:${filterPlant}`
    : plantScopeCacheKey('fid-sager', allowedPlantIds);
  return sagerEventsCache.get(cacheKey, async () => {
    const [sqlCtx, rawEvents] = await Promise.all([
      loadSqlPlanningContext(filterPlant !== null ? [filterPlant] : allowedPlantIds, { includeEvents: false }).catch(() => null),
      loadSqlHistoricalSagerEvents(filterPlant !== null ? [filterPlant] : allowedPlantIds, { plantId: filterPlant })
        .catch((error) => {
          console.error('Eventos históricos SAGER indisponíveis no Simulador FID:', error.message);
          return [];
        })
    ]);
    const items = [];
    for (const ev of (rawEvents || [])) {
      const codCeg = sqlCtx?.plantsById.get(ev.uhe_id)?.cod_ceg
        || resolveCtgOnsMeta({ sigla: ev.sigla })?.cod_ceg
        || null;
      if (!codCeg) continue;
      ev.cod_ceg = codCeg;
      items.push(ev);
    }
    return { items, total: items.length };
  });
}

/** Carrega base completa (ALL) de ONS + Planejamento SQL uma única vez e filtra por RBAC em memória. */
async function getUnfilteredFidBase() {
  return fidDataCache.get('fid-base:ALL', async () => {
    const [dataset, sqlRes] = await Promise.all([
      getOnsDataset(),
      loadSqlPlanningContext(null, { includeEvents: true })
        .then((value) => ({ ok: true, value }))
        .catch((error) => ({ ok: false, error }))
    ]);
    const sqlCtx = sqlRes.ok ? sqlRes.value : null;
    const sqlError = sqlRes.ok ? null : sqlRes.error;
    const allOnsEvents = (sqlCtx?.normalizedEvents || []).filter((ev) => ev.no_escopo_ons);
    const allManutMensal = agregarManutencoesMensal(allOnsEvents);
    const slimHoras = getSlimHoras(dataset);
    return { dataset, sqlCtx, sqlError, allOnsEvents, allManutMensal, slimHoras };
  });
}

/** Monta o payload completo para o Simulador FID respeitando o escopo RBAC de UHEs. */
async function getFidSimulatorData({ allowedPlantIds = null, includeSager = true, includeSin = false } = {}) {
  const variant = includeSager ? 'fid-data' : 'fid-data-lazy';
  const scopeKey = plantScopeCacheKey(includeSin ? `${variant}:sin` : variant, allowedPlantIds);
  return fidDataCache.get(scopeKey, async () => {
    const base = await getUnfilteredFidBase();
    const { dataset, sqlCtx, sqlError, allOnsEvents, allManutMensal, slimHoras } = base;
    let sqlWarning = null;

    if (!sqlCtx) {
      if (allowedPlantIds !== null) {
        throw sqlError || new Error('Planejamento SQL indisponível.');
      }
      console.error('Planejamento SQL indisponível no Simulador FID:', sqlError?.message || 'sem conexão');
      sqlWarning = 'Planejamento SQL indisponível localmente. Exibindo base regulatória ONS.';
    }

    const { usinas, ugs, visibleCegs } = buildVisibleCatalog(dataset, sqlCtx, allowedPlantIds);
    const configs = Object.fromEntries(Object.entries(stochasticConfigs).filter(([name]) => {
      const plant = resolveCtgOnsMeta({ name: name.replaceAll('_', ' '), sigla: normalizeKey(name) });
      return visibleCegs.has(plant?.cod_ceg);
    }));
    const horas = slimHoras.filter((h) => visibleCegs.has(h.cod_ceg));
    const mensal = dataset.mensal.filter((m) => visibleCegs.has(m.cod_ceg));
    const visibleEvents = allOnsEvents.filter((ev) => visibleCegs.has(ev.cod_ceg));
    const manutencoesMensal = allManutMensal.filter((m) => visibleCegs.has(m.cod_ceg));

    let sagerEventos = [];
    if (includeSager && sqlCtx) {
      const sagerAll = await sagerEventsCache.get('fid-sager:ALL', async () => {
        const raw = await loadSqlHistoricalSagerEvents(null).catch((error) => {
          console.error('Eventos históricos SAGER indisponíveis no Simulador FID:', error.message);
          return [];
        });
        const mapped = [];
        for (const ev of raw) {
          const codCeg = sqlCtx.plantsById.get(ev.uhe_id)?.cod_ceg
            || resolveCtgOnsMeta({ sigla: ev.sigla })?.cod_ceg
            || null;
          if (!codCeg) continue;
          ev.cod_ceg = codCeg;
          mapped.push(ev);
        }
        return mapped;
      });
      sagerEventos = sagerAll.filter((ev) => visibleCegs.has(ev.cod_ceg));
    }

    return {
      mes_base: dataset.mes_base,
      gerado_utc: dataset.gerado_utc,
      conciliacao_resumo: dataset.conciliacao_resumo,
      sql_conectado: Boolean(sqlCtx),
      sql_aviso: sqlWarning,
      usinas,
      ugs,
      configs,
      horas,
      mensal,
      projecao_faixas: dataset.projecao_faixas || [],
      ...(includeSin ? {
        acumulado: (dataset.acumulado || []).filter((m) => visibleCegs.has(m.cod_ceg)),
        sin_usinas: dataset.sin_usinas,
        sin_meses: dataset.sin_meses,
        sin_taxas_hist: dataset.sin_taxas_hist,
        validacao_2022: dataset.validacao_2022
      } : {}),
      manutencoes_mensal: manutencoesMensal,
      manutencoes_eventos: visibleEvents,
      sager_eventos: sagerEventos,
      ...(includeSager ? {} : { sager_eventos_lazy: true }),
      tipos_manutencao: sqlCtx?.maintenanceTypes || [],
      classificacoes_ons: CLASSIFICADORES_ONS
    };
  });
}

async function getFidStochasticData({ allowedPlantIds = null } = {}) {
  return fidDataCache.get(plantScopeCacheKey('fid-stochastic', allowedPlantIds), async () => {
    const [base, hours] = await Promise.all([
      getFidSimulatorData({ allowedPlantIds, includeSager: false }),
      fidDataCache.get('fid-hours-stochastic:ALL', () => readStochasticOnsHours())
    ]);
    const visible = new Set(base.usinas.map(({ cod_ceg }) => cod_ceg));
    return {
      mes_base: base.mes_base,
      usinas: base.usinas,
      ugs: base.ugs,
      horas: hours.filter(({ cod_ceg }) => visible.has(cod_ceg)),
      manutencoes_eventos: base.manutencoes_eventos,
      classificacoes_ons: base.classificacoes_ons,
      configs: base.configs,
      sql_aviso: base.sql_aviso
    };
  });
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

function mapScenarioEventRow(ev) {
  let ugs = ['ALL'];
  try { ugs = JSON.parse(ev.ugs_json || '["ALL"]'); } catch { ugs = ['ALL']; }
  return {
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
    partial_schedule: normalizePartialSchedule(ev.jornada_parcial_json),
    horas: Number(ev.horas_brutas) || 0,
    horas_brutas: Number(ev.horas_brutas) || 0,
    expurgada: Boolean(ev.expurgada),
    expurgo_horas: Number(ev.expurgo_horas) || 0,
    destino_expurgo: ev.destino_expurgo || 'HRD',
    descricao: ev.descricao || '',
    efetivado: Boolean(ev.efetivado)
  };
}

function mapScenarioRow(row, { actorId, sharedWith = [], eventos = null, eventosCount = 0 } = {}) {
  let config = {};
  try { config = row.edicoes_json ? JSON.parse(row.edicoes_json) : {}; } catch { config = {}; }
  const meta = resolveCtgOnsMeta({ acronym: row.uheSigla, shortName: row.uheNome });
  const id = Number(row.id);
  const isOwner = Number(row.criado_por_id) === actorId;
  const sharePerm = !isOwner
    ? (String(row.compartilhado_permissao || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura')
    : null;
  const out = {
    id,
    nome: row.nome,
    descricao: row.descricao || '',
    plantId: Number(row.plantId),
    cod_ceg: meta ? meta.cod_ceg : (config.cod_ceg || row.cod_ceg_json || null),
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
    eventos_count: Array.isArray(eventos) ? eventos.length : Number(eventosCount) || 0,
    isOwner,
    canEdit: isOwner || sharePerm === 'editor',
    criado_por_id: Number(row.criado_por_id),
    criado_por: row.criado_por || null,
    criado_em: row.criado_em,
    alterado_por: row.alterado_por || null,
    alterado_em: row.alterado_em,
    compartilhado_com: isOwner ? sharedWith : [],
    compartilhado_com_count: isOwner ? sharedWith.length : 0,
    compartilhado_comigo: !isOwner,
    compartilhado_permissao: sharePerm,
    compartilhado_em: !isOwner ? (row.compartilhado_em || null) : null
  };
  if (Array.isArray(eventos)) out.eventos = eventos;
  return out;
}

/**
 * Lista cenários ativos do próprio usuário ou compartilhados com ele (somente metadados + contagem de eventos;
 * eventos completos são carregados sob demanda em getScenarioById para evitar payloads gigantes).
 */
async function listScenarios({ authUser = null, allowedPlantIds = null, plantId = null, includeEvents = false } = {}) {
  const filterPlant = asOptionalInt(plantId, 'UHE');
  const actorId = getActorId(authUser);
  if (!actorId) return { items: [], total: 0 };
  try {
    const pool = await getPool();
    const partialCols = await getPartialScheduleColumns(pool);
    const eventsSql = includeEvents
      ? `
        SELECT E.EVENTO_ID AS id, E.CENARIO_ID AS cenario_id, E.UGS_JSON AS ugs_json,
          E.TIPO_ID AS tipo_id, E.TIPO_CODIGO AS tipo_codigo,
          E.CLASSIFICADOR_ONS AS classificador_ons, E.ESTAGIO AS estagio,
          E.CAMPO_IMPACTO AS campo_impacto, E.DATA_INICIO AS data_inicio,
          E.DATA_FIM AS data_fim, E.RETORNO_DIARIO AS retorno_diario,
          ${partialCols.scenarioEvent ? 'E.JORNADA_PARCIAL_JSON' : 'CAST(NULL AS nvarchar(500))'} AS jornada_parcial_json,
          E.HORAS_BRUTAS AS horas_brutas, E.EXPURGADA AS expurgada,
          E.EXPURGO_HORAS AS expurgo_horas, E.DESTINO_EXPURGO AS destino_expurgo,
          E.DESCRICAO AS descricao, E.EFETIVADO AS efetivado
        FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = E.CENARIO_ID
        LEFT JOIN dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS SME
          ON SME.CENARIO_ID = C.CENARIO_ID AND SME.FUNCIONARIO_COD = @actorId
        WHERE C.ATIVO = 1
          AND (@plantId IS NULL OR C.UHE_ID = @plantId)
          AND (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
          AND (C.CRIADO_POR = @actorId OR SME.FUNCIONARIO_COD IS NOT NULL)
        ORDER BY E.CENARIO_ID, E.EVENTO_ID;`
      : '';

    const edicoesCol = includeEvents
      ? 'C.EDICOES_JSON AS edicoes_json,'
      : "CAST(NULL AS nvarchar(max)) AS edicoes_json, JSON_VALUE(C.EDICOES_JSON, '$.cod_ceg') AS cod_ceg_json,";
    const result = await pool.request()
      .input('actorId', sql.BigInt, actorId)
      .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
      .input('plantId', sql.Int, filterPlant)
      .query(`
        ;WITH Accessible AS (
          SELECT C.CENARIO_ID, CAST(NULL AS datetime2) AS COMPARTILHADO_EM, CAST(NULL AS nvarchar(20)) AS PERMISSAO
          FROM dbo.PERF_SIMULACAO_CENARIO AS C
          WHERE C.ATIVO = 1
            AND C.CRIADO_POR = @actorId
            AND (@plantId IS NULL OR C.UHE_ID = @plantId)
          UNION ALL
          SELECT S.CENARIO_ID, S.COMPARTILHADO_EM, S.PERMISSAO
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = S.CENARIO_ID
          WHERE S.FUNCIONARIO_COD = @actorId
            AND C.ATIVO = 1
            AND C.CRIADO_POR <> @actorId
            AND (@plantId IS NULL OR C.UHE_ID = @plantId)
        )
        SELECT C.CENARIO_ID AS id, C.UHE_ID AS plantId,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME, ''))) AS uheNome,
          LTRIM(RTRIM(COALESCE(U.SIGLA, ''))) AS uheSigla,
          C.NOME AS nome, C.DESCRICAO AS descricao, C.MES_BASE AS mes_base,
          C.HORIZONTE_MESES AS horizonte_meses, C.ID_REFERENCIA AS id_referencia,
          C.APLICAR_EXPURGOS AS aplicar_expurgos, C.BASE_MODO AS base_modo,
          ${edicoesCol}
          C.CRIADO_POR AS criado_por_id,
          COALESCE(FC.NOME, CAST(C.CRIADO_POR AS nvarchar(50))) AS criado_por,
          C.CRIADO_EM AS criado_em,
          C.ALTERADO_POR AS alterado_por_id,
          COALESCE(FA.NOME, CAST(C.ALTERADO_POR AS nvarchar(50))) AS alterado_por,
          C.ALTERADO_EM AS alterado_em,
          ACC.COMPARTILHADO_EM AS compartilhado_em,
          ACC.PERMISSAO AS compartilhado_permissao,
          ISNULL(EC.eventosCount, 0) AS eventosCount
        FROM Accessible AS ACC
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = ACC.CENARIO_ID
        LEFT JOIN dbo.ENG_UHES AS U ON U.UP_COD = C.UHE_ID
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS FC ON FC.FUNCIONARIO_COD = C.CRIADO_POR
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS FA ON FA.FUNCIONARIO_COD = C.ALTERADO_POR
        OUTER APPLY (
          SELECT COUNT(*) AS eventosCount
          FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E
          WHERE E.CENARIO_ID = C.CENARIO_ID
        ) AS EC
        WHERE (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY COALESCE(C.ALTERADO_EM, C.CRIADO_EM) DESC, C.CENARIO_ID DESC;

        SELECT S.CENARIO_ID AS cenario_id,
          S.FUNCIONARIO_COD AS userId,
          LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
          LTRIM(RTRIM(COALESCE(EU.AZURE_UPN, F.EMAIL, ''))) AS email,
          LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
          S.PERMISSAO AS permission,
          S.COMPARTILHADO_EM AS sharedAt
        FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = S.CENARIO_ID
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_USUARIOS AS EU ON EU.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
        WHERE C.ATIVO = 1
          AND C.CRIADO_POR = @actorId
          AND (@plantId IS NULL OR C.UHE_ID = @plantId)
          AND (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
        ORDER BY S.CENARIO_ID, F.NOME, S.FUNCIONARIO_COD;
        ${eventsSql}
      `);

    const sharesByScenario = new Map();
    for (const row of (result.recordsets[1] || [])) {
      const sid = Number(row.cenario_id);
      if (!sharesByScenario.has(sid)) sharesByScenario.set(sid, []);
      sharesByScenario.get(sid).push({
        id: Number(row.userId),
        name: row.name || '',
        email: row.email || '',
        area: row.area || '',
        permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
        sharedAt: row.sharedAt
      });
    }

    const eventsByScenario = includeEvents ? new Map() : null;
    if (includeEvents) {
      for (const ev of (result.recordsets[2] || [])) {
        const sid = Number(ev.cenario_id);
        if (!eventsByScenario.has(sid)) eventsByScenario.set(sid, []);
        eventsByScenario.get(sid).push(mapScenarioEventRow(ev));
      }
    }

    const items = result.recordsets[0].map((row) => {
      const id = Number(row.id);
      return mapScenarioRow(row, {
        actorId,
        sharedWith: sharesByScenario.get(id) || [],
        eventos: includeEvents ? (eventsByScenario.get(id) || []) : null,
        eventosCount: row.eventosCount
      });
    });

    return { items, total: items.length };
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Carrega um cenário específico com todos os seus eventos (respeitando privacidade e RBAC). */
async function getScenarioById(scenarioIdValue, { authUser = null, allowedPlantIds = null } = {}) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const partialCols = await getPartialScheduleColumns(pool);
    const result = await pool.request()
      .input('id', sql.BigInt, scenarioId)
      .input('actorId', sql.BigInt, actorId)
      .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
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
          C.ALTERADO_EM AS alterado_em,
          SME.COMPARTILHADO_EM AS compartilhado_em,
          SME.PERMISSAO AS compartilhado_permissao
        FROM dbo.PERF_SIMULACAO_CENARIO AS C
        LEFT JOIN dbo.ENG_UHES AS U ON U.UP_COD = C.UHE_ID
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS FC ON FC.FUNCIONARIO_COD = C.CRIADO_POR
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS FA ON FA.FUNCIONARIO_COD = C.ALTERADO_POR
        LEFT JOIN dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS SME
          ON SME.CENARIO_ID = C.CENARIO_ID AND SME.FUNCIONARIO_COD = @actorId
        WHERE C.CENARIO_ID = @id
          AND C.ATIVO = 1
          AND (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
          AND (C.CRIADO_POR = @actorId OR SME.FUNCIONARIO_COD IS NOT NULL);

        SELECT E.EVENTO_ID AS id, E.CENARIO_ID AS cenario_id, E.UGS_JSON AS ugs_json,
          E.TIPO_ID AS tipo_id, E.TIPO_CODIGO AS tipo_codigo,
          E.CLASSIFICADOR_ONS AS classificador_ons, E.ESTAGIO AS estagio,
          E.CAMPO_IMPACTO AS campo_impacto, E.DATA_INICIO AS data_inicio,
          E.DATA_FIM AS data_fim, E.RETORNO_DIARIO AS retorno_diario,
          ${partialCols.scenarioEvent ? 'E.JORNADA_PARCIAL_JSON' : 'CAST(NULL AS nvarchar(500))'} AS jornada_parcial_json,
          E.HORAS_BRUTAS AS horas_brutas, E.EXPURGADA AS expurgada,
          E.EXPURGO_HORAS AS expurgo_horas, E.DESTINO_EXPURGO AS destino_expurgo,
          E.DESCRICAO AS descricao, E.EFETIVADO AS efetivado
        FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO AS E
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = E.CENARIO_ID
        LEFT JOIN dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS SME
          ON SME.CENARIO_ID = C.CENARIO_ID AND SME.FUNCIONARIO_COD = @actorId
        WHERE E.CENARIO_ID = @id
          AND C.ATIVO = 1
          AND (@allowedPlants IS NULL OR C.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@allowedPlants)))
          AND (C.CRIADO_POR = @actorId OR SME.FUNCIONARIO_COD IS NOT NULL)
        ORDER BY E.EVENTO_ID;

        SELECT S.FUNCIONARIO_COD AS userId,
          LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
          LTRIM(RTRIM(COALESCE(EU.AZURE_UPN, F.EMAIL, ''))) AS email,
          LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
          S.PERMISSAO AS permission,
          S.COMPARTILHADO_EM AS sharedAt
        FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
        INNER JOIN dbo.PERF_SIMULACAO_CENARIO AS C ON C.CENARIO_ID = S.CENARIO_ID
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_USUARIOS AS EU ON EU.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
        WHERE S.CENARIO_ID = @id
          AND C.ATIVO = 1
          AND C.CRIADO_POR = @actorId
        ORDER BY F.NOME, S.FUNCIONARIO_COD;
      `);

    const row = result.recordsets[0][0];
    if (!row) {
      throw Object.assign(new Error('Cenário não encontrado ou sem permissão de acesso.'), { statusCode: 404 });
    }
    const eventos = (result.recordsets[1] || []).map(mapScenarioEventRow);
    const sharedWith = (result.recordsets[2] || []).map((s) => ({
      id: Number(s.userId),
      name: s.name || '',
      email: s.email || '',
      area: s.area || '',
      permission: String(s.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
      sharedAt: s.sharedAt
    }));
    return mapScenarioRow(row, { actorId, sharedWith, eventos });
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Consulta rápida de acesso e papel ('owner' | 'editor' | 'leitura') do ator autenticado em um cenário. */
async function getScenarioAccess(scenarioIdValue, { authUser = null, allowedPlantIds = null } = {}) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const res = await pool.request()
      .input('id', sql.BigInt, scenarioId)
      .input('actorId', sql.BigInt, actorId)
      .query(`
        SELECT C.CENARIO_ID AS id, C.UHE_ID AS plantId, C.NOME AS nome, C.CRIADO_POR AS criadoPor,
          COALESCE(C.ALTERADO_EM, C.CRIADO_EM) AS [version],
          SME.PERMISSAO AS sharePermission
        FROM dbo.PERF_SIMULACAO_CENARIO AS C
        LEFT JOIN dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS SME
          ON SME.CENARIO_ID = C.CENARIO_ID AND SME.FUNCIONARIO_COD = @actorId
        WHERE C.CENARIO_ID = @id AND C.ATIVO = 1;
      `);
    const row = res.recordset?.[0];
    if (!row) {
      throw Object.assign(new Error('Cenário não encontrado ou sem permissão de acesso.'), { statusCode: 404 });
    }
    const plantId = Number(row.plantId);
    if (allowedPlantIds !== null && !allowedPlantIds.includes(plantId)) {
      throw Object.assign(new Error('Você não possui permissão para acessar este cenário nesta UHE.'), { statusCode: 403 });
    }
    const ownerId = Number(row.criadoPor);
    const isOwner = ownerId === actorId;
    const sharePerm = row.sharePermission
      ? (String(row.sharePermission).trim().toLowerCase() === 'editor' ? 'editor' : 'leitura')
      : null;
    if (!isOwner && !sharePerm) {
      throw Object.assign(new Error('Cenário não encontrado ou sem permissão de acesso.'), { statusCode: 404 });
    }
    const permission = isOwner ? 'owner' : sharePerm;
    return {
      id: scenarioId,
      plantId,
      version: row.version,
      nome: row.nome || '',
      ownerId,
      isOwner,
      role: permission,
      permission,
      canEdit: isOwner || permission === 'editor'
    };
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

async function insertScenarioEvents(transaction, scenarioId, eventos, { supportsPartial = false } = {}) {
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
    partialScheduleJson: ev.partialScheduleJson ?? null,
    horasBrutas: ev.horasBrutas,
    expurgada: ev.expurgada ? 1 : 0,
    expurgoHoras: ev.expurgoHoras,
    destinoExpurgo: ev.destinoExpurgo,
    descricao: ev.descricao
  }));
  const insertedEvents = await new sql.Request(transaction)
    .input('scenarioId', sql.BigInt, scenarioId)
    .input('eventsJson', sql.NVarChar(sql.MAX), JSON.stringify(rows))
    .query(`
      INSERT INTO dbo.PERF_SIMULACAO_CENARIO_EVENTO
        (CENARIO_ID, UGS_JSON, TIPO_ID, TIPO_CODIGO, CLASSIFICADOR_ONS, ESTAGIO,
         CAMPO_IMPACTO, DATA_INICIO, DATA_FIM, RETORNO_DIARIO${supportsPartial ? ', JORNADA_PARCIAL_JSON' : ''}, HORAS_BRUTAS,
         EXPURGADA, EXPURGO_HORAS, DESTINO_EXPURGO, DESCRICAO)
      SELECT
        @scenarioId, E.ugsJson, E.tipoId, E.tipoCodigo, E.classificadorOns, E.estagio,
        E.campoImpacto, E.dataInicio, E.dataFim, E.retornoDiario${supportsPartial ? ', E.partialScheduleJson' : ''}, E.horasBrutas,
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
        ${supportsPartial ? "partialScheduleJson nvarchar(500) '$.partialScheduleJson'," : ''}
        horasBrutas decimal(14, 6) '$.horasBrutas',
        expurgada bit '$.expurgada',
        expurgoHoras decimal(14, 6) '$.expurgoHoras',
        destinoExpurgo varchar(10) '$.destinoExpurgo',
        descricao nvarchar(240) '$.descricao'
      ) AS E;
      SELECT @@ROWCOUNT AS insertedCount;
    `);
  const insertedCount = Number(insertedEvents.recordset?.[0]?.insertedCount ?? 0);
  if (insertedCount !== rows.length) {
    throw new Error('Não foi possível confirmar a gravação dos eventos do cenário no banco de dados.');
  }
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
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida para salvar o cenário.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const partialCols = await getPartialScheduleColumns(pool);
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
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
      const id = Number(inserted.recordset?.[0]?.id);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new Error('Não foi possível confirmar a gravação do cenário no banco de dados.');
      }
      await insertScenarioEvents(transaction, id, data.eventos, { supportsPartial: partialCols.scenarioEvent });
      await transaction.commit();
      return {
        id,
        nome: data.nome,
        isOwner: true,
        persisted: true,
        criado_por_id: actorId,
        criado_por: authUser?.name || authUser?.email || null,
        compartilhado_com: [],
        compartilhado_com_count: 0,
        compartilhado_comigo: false
      };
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
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida para atualizar o cenário.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .input('actorId', sql.BigInt, actorId)
        .query(`
          SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor, NOME AS nome, DESCRICAO AS descricao,
            COALESCE(ALTERADO_EM, CRIADO_EM) AS [version],
            (SELECT TOP 1 PERMISSAO FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO WITH (HOLDLOCK)
             WHERE CENARIO_ID = C.CENARIO_ID AND FUNCIONARIO_COD = @actorId) AS sharePermission
          FROM dbo.PERF_SIMULACAO_CENARIO AS C WITH (UPDLOCK, HOLDLOCK)
          WHERE C.CENARIO_ID = @id AND C.ATIVO = 1;
        `);
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const existingRow = existing.recordset[0];
      const originPlant = Number(existingRow.plantId);
      const ownerId = Number(existingRow.criadoPor);
      const isOwner = ownerId === actorId;
      const sharePerm = existingRow.sharePermission
        ? String(existingRow.sharePermission).trim().toLowerCase()
        : null;
      const isSharedEditor = !isOwner && sharePerm === 'editor';
      if (!isOwner && !isSharedEditor) {
        throw Object.assign(
          new Error('Somente o autor ou editores autorizados podem salvar este cenário diretamente. Use "Salvar como" para criar sua própria versão.'),
          { statusCode: 403 }
        );
      }
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para editar este cenário.'), { statusCode: 403 });
      }
      if (!isOwner && data.plantId !== originPlant) {
        throw Object.assign(new Error('Somente o autor do cenário pode alterar a usina vinculada.'), { statusCode: 403 });
      }
      if (isSharedEditor && payload.version == null) {
        throw Object.assign(new Error('Reabra o cenário compartilhado para carregar a versão atual antes de salvar.'), { statusCode: 409 });
      }
      if (payload.version != null && new Date(existingRow.version).toISOString() !== String(payload.version)) {
        throw Object.assign(new Error('O cenário foi salvo por outra pessoa. Reabra o cenário para obter a versão atual.'), { statusCode: 409 });
      }

      const effectivePlantId = isOwner ? data.plantId : originPlant;
      const effectiveNome = isOwner ? data.nome : (existingRow.nome || data.nome);
      const effectiveDescricao = isOwner ? data.descricao : (existingRow.descricao ?? null);

      const updated = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .input('plantId', sql.Int, effectivePlantId)
        .input('nome', sql.NVarChar(100), effectiveNome)
        .input('descricao', sql.NVarChar(240), effectiveDescricao)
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
               ALTERADO_POR = @actorId,
               ALTERADO_EM = CASE WHEN SYSUTCDATETIME() <= DATEADD(millisecond, 1, COALESCE(ALTERADO_EM, CRIADO_EM))
                 THEN DATEADD(millisecond, 1, COALESCE(ALTERADO_EM, CRIADO_EM)) ELSE SYSUTCDATETIME() END
          OUTPUT INSERTED.CENARIO_ID AS id,
                 INSERTED.NOME AS nome,
                 INSERTED.DESCRICAO AS descricao,
                 INSERTED.ALTERADO_EM AS alterado_em
          WHERE CENARIO_ID = @id AND ATIVO = 1;
          DELETE FROM dbo.PERF_SIMULACAO_CENARIO_EVENTO WHERE CENARIO_ID = @id;
        `);
      const updatedRow = updated.recordset?.[0];
      if (Number(updatedRow?.id) !== scenarioId) {
        throw Object.assign(new Error('Cenário não encontrado para atualização.'), { statusCode: 404 });
      }
      const partialCols = await getPartialScheduleColumns(pool);
      await insertScenarioEvents(transaction, scenarioId, data.eventos, { supportsPartial: partialCols.scenarioEvent });
      await transaction.commit();
      return {
        id: scenarioId,
        nome: updatedRow.nome || effectiveNome,
        descricao: updatedRow.descricao ?? '',
        isOwner,
        canEdit: true,
        compartilhado_permissao: isOwner ? null : 'editor',
        alterado_por: authUser?.name || authUser?.email || null,
        alterado_em: updatedRow.alterado_em || new Date().toISOString(),
        persisted: true
      };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

async function updateScenarioMetadata(scenarioIdValue, payload = {}, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const nome = asText(payload?.nome, 'Nome do cenário', 100, true);
  const descricao = asText(payload?.descricao, 'Descrição', 240, false);
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida para editar o cenário.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      const ownerId = Number(existing.recordset[0].criadoPor);
      if (ownerId !== actorId) {
        throw Object.assign(
          new Error('Somente o autor do cenário pode editar o nome e a descrição.'),
          { statusCode: 403 }
        );
      }
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para editar este cenário.'), { statusCode: 403 });
      }

      const updated = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .input('nome', sql.NVarChar(100), nome)
        .input('descricao', sql.NVarChar(240), descricao)
        .input('actorId', sql.BigInt, actorId)
        .query(`
          UPDATE dbo.PERF_SIMULACAO_CENARIO
          SET NOME = @nome,
              DESCRICAO = @descricao,
              ALTERADO_POR = @actorId,
              ALTERADO_EM = CASE WHEN SYSUTCDATETIME() <= DATEADD(millisecond, 1, COALESCE(ALTERADO_EM, CRIADO_EM))
                THEN DATEADD(millisecond, 1, COALESCE(ALTERADO_EM, CRIADO_EM)) ELSE SYSUTCDATETIME() END
          OUTPUT INSERTED.CENARIO_ID AS id,
                 INSERTED.NOME AS nome,
                 INSERTED.DESCRICAO AS descricao,
                 INSERTED.ALTERADO_EM AS alterado_em
          WHERE CENARIO_ID = @id AND ATIVO = 1;
        `);
      const row = updated.recordset?.[0];
      if (Number(row?.id) !== scenarioId) {
        throw Object.assign(new Error('Cenário não encontrado para atualização.'), { statusCode: 404 });
      }
      await transaction.commit();
      return {
        id: scenarioId,
        nome: row.nome ?? nome,
        descricao: row.descricao ?? '',
        alterado_em: row.alterado_em || null,
        isOwner: true,
        persisted: true
      };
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
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida para excluir o cenário.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      const ownerId = Number(existing.recordset[0].criadoPor);
      if (ownerId !== actorId) {
        throw Object.assign(new Error('Somente o autor do cenário pode excluí-lo.'), { statusCode: 403 });
      }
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

/** Lista usuários ativos elegíveis para receber compartilhamento de cenário na UHE. */
async function listShareableUsers({ authUser = null, plantId = null, allowedPlantIds = null } = {}) {
  const actorId = getActorId(authUser);
  const filterPlant = asOptionalInt(plantId, 'UHE');
  if (!actorId) return { items: [], total: 0 };
  if (filterPlant !== null && allowedPlantIds !== null && !allowedPlantIds.includes(filterPlant)) {
    throw Object.assign(new Error('Você não possui permissão para compartilhar cenários nesta UHE.'), { statusCode: 403 });
  }
  const allItems = await catalogCache.get(`fid-share-users:${filterPlant ?? 'ALL'}`, async () => {
    const pool = await getPool();
    const result = await pool.request()
      .input('actorId', sql.BigInt, -1)
      .input('plantId', sql.Int, filterPlant)
      .query(`
      SELECT
        U.FUNCIONARIO_COD AS id,
        LTRIM(RTRIM(F.NOME)) AS name,
        LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
        LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
        LTRIM(RTRIM(COALESCE(F.FUNCAO, ''))) AS jobTitle,
        CAST(CASE
          WHEN U.ADMIN = 1 THEN 1
          WHEN NOT EXISTS (
            SELECT 1
            FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE AS BLK
            INNER JOIN dbo.ENG_ACESSO_APLICACOES AS APP ON APP.APLICACAO_ID = BLK.APLICACAO_ID AND APP.CODIGO = 'ENGENHARIA'
            INNER JOIN dbo.ENG_ACESSO_MODULOS AS M ON M.APLICACAO_ID = APP.APLICACAO_ID AND M.CODIGO = 'SIMULADOR_FID'
            WHERE BLK.FUNCIONARIO_COD = U.FUNCIONARIO_COD
              AND (@plantId IS NULL OR BLK.UP_COD = @plantId)
              AND (BLK.MODULO_ID = M.MODULO_ID OR BLK.MODULO_ID IS NULL)
              AND (BLK.ATIVO = 0 OR BLK.BLOQUEADO = 1)
          ) THEN 1
          ELSE 0
        END AS bit) AS canSaveScenario
      FROM dbo.ENG_USUARIOS AS U
      INNER JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = U.FUNCIONARIO_COD
      LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
      WHERE U.BLOQUEADO = 0
        AND U.SSO_HABILITADO = 1
        AND F.ATIVO = 1
        AND U.FUNCIONARIO_COD <> @actorId
        AND (
          U.ADMIN = 1
          OR NOT EXISTS (
            SELECT 1
            FROM dbo.ENG_ACESSO_USUARIO_APLICACAO_UHE AS BLK
            INNER JOIN dbo.ENG_ACESSO_APLICACOES AS APP ON APP.APLICACAO_ID = BLK.APLICACAO_ID AND APP.CODIGO = 'ENGENHARIA'
            INNER JOIN dbo.ENG_ACESSO_MODULOS AS M ON M.APLICACAO_ID = APP.APLICACAO_ID AND M.CODIGO = 'SIMULADOR_FID'
            WHERE BLK.FUNCIONARIO_COD = U.FUNCIONARIO_COD
              AND (@plantId IS NULL OR BLK.UP_COD = @plantId)
              AND (BLK.MODULO_ID = M.MODULO_ID OR BLK.MODULO_ID IS NULL)
              AND (BLK.ATIVO = 0 OR BLK.BLOQUEADO = 1)
          )
        )
      ORDER BY F.NOME, U.FUNCIONARIO_COD;
    `);
    return result.recordset.map((row) => ({
      id: Number(row.id),
      name: row.name || '',
      email: row.email || '',
      area: row.area || '',
      jobTitle: row.jobTitle || '',
      canSaveScenario: Boolean(row.canSaveScenario)
    }));
  });
  const items = allItems.filter((u) => u.id !== actorId);
  return { items, total: items.length };
}

/** Consulta os destinatários atuais de compartilhamento de um cenário (somente autor). */
async function getScenarioShares(scenarioIdValue, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }
  try {
    const pool = await getPool();
    const res = await pool.request()
      .input('id', sql.BigInt, scenarioId)
      .query(`
        SELECT CENARIO_ID AS id, UHE_ID AS plantId, NOME AS nome, CRIADO_POR AS criadoPor
        FROM dbo.PERF_SIMULACAO_CENARIO
        WHERE CENARIO_ID = @id AND ATIVO = 1;

        SELECT S.FUNCIONARIO_COD AS id,
          LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
          LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
          LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
          S.PERMISSAO AS permission,
          S.COMPARTILHADO_EM AS sharedAt
        FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
        LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_USUARIOS AS U ON U.FUNCIONARIO_COD = S.FUNCIONARIO_COD
        LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
        WHERE S.CENARIO_ID = @id
        ORDER BY F.NOME, S.FUNCIONARIO_COD;
      `);
    const sc = res.recordsets[0][0];
    if (!sc) {
      throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
    }
    if (Number(sc.criadoPor) !== actorId) {
      throw Object.assign(new Error('Somente o autor do cenário pode gerenciar o compartilhamento.'), { statusCode: 403 });
    }
    if (allowedPlantIds !== null && !allowedPlantIds.includes(Number(sc.plantId))) {
      throw Object.assign(new Error('Você não possui permissão para compartilhar este cenário.'), { statusCode: 403 });
    }
    const sharedWith = (res.recordsets[1] || []).map((row) => ({
      id: Number(row.id),
      name: row.name || '',
      email: row.email || '',
      area: row.area || '',
      permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
      sharedAt: row.sharedAt
    }));
    return {
      id: scenarioId,
      plantId: Number(sc.plantId),
      nome: sc.nome,
      sharedWith
    };
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Substitui a lista de destinatários e permissões ('leitura' | 'editor') de compartilhamento de um cenário (somente autor). */
async function updateScenarioShares(scenarioIdValue, payload = {}, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }

  let normalizedEntries = null;
  if (Array.isArray(payload.shares)) {
    if (payload.shares.length > 200) {
      throw Object.assign(new Error('É possível compartilhar com no máximo 200 pessoas por cenário.'), { statusCode: 400 });
    }
    normalizedEntries = payload.shares.map((entry) => {
      if (!entry || typeof entry !== 'object') {
        throw Object.assign(new Error('Item inválido na lista de compartilhamento.'), { statusCode: 400 });
      }
      const uid = Number(entry.userId ?? entry.id);
      if (!Number.isSafeInteger(uid) || uid <= 0) {
        throw Object.assign(new Error('Identificador de usuário inválido na lista de compartilhamento.'), { statusCode: 400 });
      }
      const permission = normalizeSharePermission(entry.permission, { defaultValue: 'leitura' });
      return { userId: uid, permission };
    });
  } else if (Array.isArray(payload.userIds)) {
    if (payload.userIds.length > 200) {
      throw Object.assign(new Error('É possível compartilhar com no máximo 200 pessoas por cenário.'), { statusCode: 400 });
    }
    normalizedEntries = payload.userIds.map((raw) => {
      const uid = Number(raw);
      if (!Number.isSafeInteger(uid) || uid <= 0) {
        throw Object.assign(new Error('Identificador de usuário inválido na lista de compartilhamento.'), { statusCode: 400 });
      }
      return { userId: uid, permission: 'leitura' };
    });
  } else {
    throw Object.assign(new Error('Informe a lista de compartilhamento (shares ou userIds).'), { statusCode: 400 });
  }

  const shareMap = new Map();
  for (const item of normalizedEntries) {
    if (item.userId === actorId) continue;
    shareMap.set(item.userId, item.permission);
  }
  const uniqueShares = [...shareMap.entries()].map(([userId, permission]) => ({ userId, permission }));
  const uniqueIds = uniqueShares.map((item) => item.userId);

  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      const ownerId = Number(existing.recordset[0].criadoPor);
      if (ownerId !== actorId) {
        throw Object.assign(new Error('Somente o autor do cenário pode gerenciar o compartilhamento.'), { statusCode: 403 });
      }
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para compartilhar este cenário.'), { statusCode: 403 });
      }

      if (uniqueIds.length) {
        const validCheck = await new sql.Request(transaction)
          .input('userIds', sql.NVarChar(sql.MAX), JSON.stringify(uniqueIds))
          .query(`
            SELECT COUNT(DISTINCT U.FUNCIONARIO_COD) AS validCount
            FROM dbo.ENG_USUARIOS AS U
            INNER JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = U.FUNCIONARIO_COD
            WHERE U.BLOQUEADO = 0
              AND U.SSO_HABILITADO = 1
              AND F.ATIVO = 1
              AND U.FUNCIONARIO_COD IN (SELECT CONVERT(bigint, value) FROM OPENJSON(@userIds));
          `);
        if (Number(validCheck.recordset[0]?.validCount || 0) !== uniqueIds.length) {
          throw Object.assign(new Error('Um ou mais usuários selecionados não estão ativos para compartilhamento.'), { statusCode: 400 });
        }
      }

      const prevRes = await new sql.Request(transaction)
        .input('scenarioId', sql.BigInt, scenarioId)
        .query(`
          SELECT FUNCIONARIO_COD AS userId, PERMISSAO AS permission
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO WITH (HOLDLOCK)
          WHERE CENARIO_ID = @scenarioId;
        `);
      const prevMap = new Map(
        (prevRes.recordset || []).map((row) => [
          Number(row.userId),
          String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura'
        ])
      );
      const revokedUserIds = [];
      const changedPermissions = [];
      for (const [prevUserId, prevPerm] of prevMap.entries()) {
        if (!shareMap.has(prevUserId)) {
          revokedUserIds.push(prevUserId);
        } else {
          const nextPerm = shareMap.get(prevUserId);
          if (nextPerm !== prevPerm) {
            changedPermissions.push({ userId: prevUserId, from: prevPerm, to: nextPerm });
          }
        }
      }

      const syncRes = await new sql.Request(transaction)
        .input('scenarioId', sql.BigInt, scenarioId)
        .input('actorId', sql.BigInt, actorId)
        .input('sharesJson', sql.NVarChar(sql.MAX), JSON.stringify(uniqueShares))
        .query(`
          ;WITH Target AS (
            SELECT CONVERT(bigint, userId) AS userId, permission
            FROM OPENJSON(@sharesJson) WITH (
              userId bigint '$.userId',
              permission varchar(10) '$.permission'
            )
          )
          DELETE FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO
          WHERE CENARIO_ID = @scenarioId
            AND FUNCIONARIO_COD NOT IN (SELECT userId FROM Target);

          ;WITH Target AS (
            SELECT CONVERT(bigint, userId) AS userId, permission
            FROM OPENJSON(@sharesJson) WITH (
              userId bigint '$.userId',
              permission varchar(10) '$.permission'
            )
          )
          UPDATE S
          SET S.PERMISSAO = T.permission,
              S.COMPARTILHADO_POR = @actorId
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          INNER JOIN Target AS T ON T.userId = S.FUNCIONARIO_COD
          WHERE S.CENARIO_ID = @scenarioId
            AND ISNULL(S.PERMISSAO, 'leitura') <> T.permission;

          ;WITH Target AS (
            SELECT CONVERT(bigint, userId) AS userId, permission
            FROM OPENJSON(@sharesJson) WITH (
              userId bigint '$.userId',
              permission varchar(10) '$.permission'
            )
          )
          INSERT INTO dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO
            (CENARIO_ID, FUNCIONARIO_COD, PERMISSAO, COMPARTILHADO_POR, COMPARTILHADO_EM)
          SELECT @scenarioId, T.userId, T.permission, @actorId, SYSUTCDATETIME()
          FROM Target AS T
          WHERE NOT EXISTS (
            SELECT 1
            FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
            WHERE S.CENARIO_ID = @scenarioId
              AND S.FUNCIONARIO_COD = T.userId
          );

          SELECT S.FUNCIONARIO_COD AS id,
            LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
            LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
            LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
            S.PERMISSAO AS permission,
            S.COMPARTILHADO_EM AS sharedAt
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_USUARIOS AS U ON U.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
          WHERE S.CENARIO_ID = @scenarioId
          ORDER BY F.NOME, S.FUNCIONARIO_COD;
        `);

      await transaction.commit();
      const sharedWith = (syncRes.recordset || []).map((row) => ({
        id: Number(row.id),
        name: row.name || '',
        email: row.email || '',
        area: row.area || '',
        permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
        sharedAt: row.sharedAt
      }));
      return { id: scenarioId, sharedWith, revokedUserIds, changedPermissions };
    } catch (err) {
      await transaction.rollback().catch(() => {});
      throw err;
    }
  } catch (error) {
    throw mapScenarioTableError(error);
  }
}

/** Revoga o compartilhamento de um único usuário em um cenário (somente autor). */
async function revokeScenarioShare(scenarioIdValue, targetUserIdValue, authUser, allowedPlantIds = null) {
  const scenarioId = asInt(scenarioIdValue, 'Cenário');
  const targetUserId = Number(targetUserIdValue);
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
    throw Object.assign(new Error('Identificador de usuário inválido para revogação.'), { statusCode: 400 });
  }
  const actorId = getActorId(authUser);
  if (!actorId) {
    throw Object.assign(new Error('Sessão inválida.'), { statusCode: 401 });
  }

  try {
    const pool = await getPool();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.READ_COMMITTED ?? sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
      const existing = await new sql.Request(transaction)
        .input('id', sql.BigInt, scenarioId)
        .query('SELECT UHE_ID AS plantId, CRIADO_POR AS criadoPor FROM dbo.PERF_SIMULACAO_CENARIO WITH (UPDLOCK, HOLDLOCK) WHERE CENARIO_ID = @id AND ATIVO = 1;');
      if (!existing.recordset.length) {
        throw Object.assign(new Error('Cenário não encontrado.'), { statusCode: 404 });
      }
      const originPlant = Number(existing.recordset[0].plantId);
      const ownerId = Number(existing.recordset[0].criadoPor);
      if (ownerId !== actorId) {
        throw Object.assign(new Error('Somente o autor do cenário pode revogar acessos.'), { statusCode: 403 });
      }
      if (allowedPlantIds !== null && !allowedPlantIds.includes(originPlant)) {
        throw Object.assign(new Error('Você não possui permissão para gerenciar o compartilhamento deste cenário.'), { statusCode: 403 });
      }

      const res = await new sql.Request(transaction)
        .input('scenarioId', sql.BigInt, scenarioId)
        .input('targetUserId', sql.BigInt, targetUserId)
        .query(`
          DELETE FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO
          WHERE CENARIO_ID = @scenarioId AND FUNCIONARIO_COD = @targetUserId;
          SELECT @@ROWCOUNT AS deletedCount;

          SELECT S.FUNCIONARIO_COD AS id,
            LTRIM(RTRIM(COALESCE(F.NOME, CAST(S.FUNCIONARIO_COD AS nvarchar(50))))) AS name,
            LTRIM(RTRIM(COALESCE(NULLIF(U.AZURE_UPN, ''), F.EMAIL, ''))) AS email,
            LTRIM(RTRIM(COALESCE(A.SIGLA, ''))) AS area,
            S.PERMISSAO AS permission,
            S.COMPARTILHADO_EM AS sharedAt
          FROM dbo.PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO AS S
          LEFT JOIN dbo.ENG_FUNCIONARIOS AS F ON F.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_USUARIOS AS U ON U.FUNCIONARIO_COD = S.FUNCIONARIO_COD
          LEFT JOIN dbo.ENG_AREAS AS A ON A.AREA_COD = F.AREA_COD
          WHERE S.CENARIO_ID = @scenarioId
          ORDER BY F.NOME, S.FUNCIONARIO_COD;
        `);

      const deletedCount = Number(res.recordsets[0]?.[0]?.deletedCount ?? 0);
      const sharedWith = (res.recordsets[1] || []).map((row) => ({
        id: Number(row.id),
        name: row.name || '',
        email: row.email || '',
        area: row.area || '',
        permission: String(row.permission || '').trim().toLowerCase() === 'editor' ? 'editor' : 'leitura',
        sharedAt: row.sharedAt
      }));
      await transaction.commit();
      return {
        id: scenarioId,
        revokedUserId: targetUserId,
        revoked: deletedCount > 0,
        revokedUserIds: deletedCount > 0 ? [targetUserId] : [],
        changedPermissions: [],
        sharedWith
      };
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
  if (events.length > LIMITS.events) {
    throw Object.assign(new Error(`Limite máximo de ${LIMITS.events} eventos por envio ao planejamento.`), { statusCode: 400 });
  }

  const normalized = events.map((ev, idx) => {
    const start = asIsoDate(ev.start || ev.inicio, `Data inicial do evento #${idx + 1}`);
    const end = asIsoDate(ev.end || ev.termino, `Data final do evento #${idx + 1}`);
    if (end < start) {
      throw Object.assign(new Error(`Evento #${idx + 1}: data final anterior à data inicial.`), { statusCode: 400 });
    }
    const calendarDays = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    const partialScheduleJson = serializePartialSchedule(ev.partial_schedule ?? ev.partialSchedule ?? null);
    const retornoDiario = partialScheduleJson ? false : Boolean(ev.retornoDiario ?? ev.retorno_diario);
    const rawHoras = ev.horasBrutas ?? ev.horas_brutas;
    let dias = calendarDays;
    if (rawHoras !== undefined && rawHoras !== null && rawHoras !== '') {
      const horasNum = Number(rawHoras);
      if (!Number.isFinite(horasNum) || horasNum < 0 || horasNum > 100000) {
        throw Object.assign(new Error(`Horas brutas inválidas no evento #${idx + 1}.`), { statusCode: 400 });
      }
      if (horasNum > (calendarDays * 24) + 1e-7) {
        throw Object.assign(
          new Error(`Evento #${idx + 1}: horas brutas (${horasNum}) excedem o limite de 24 h/dia para ${calendarDays} dia(s).`),
          { statusCode: 400 }
        );
      }
      dias = horasNum / (retornoDiario ? 12 : 24);
    }
    const expurgoHorasRaw = Number(ev.expurgoHoras ?? ev.expurgo_horas ?? 0);
    if (!Number.isFinite(expurgoHorasRaw) || expurgoHorasRaw < 0 || expurgoHorasRaw > 100000) {
      throw Object.assign(new Error(`Horas de expurgo inválidas no evento #${idx + 1}.`), { statusCode: 400 });
    }
    const rawDesc = String(ev.description || ev.descricao || 'Manutenção Simulada (FID)').trim() || 'Manutenção Simulada (FID)';
    const rawFullDesc = String(ev.fullDescription || ev.descricaoCompleta || rawDesc).trim();
    return {
      unitId: asInt(ev.unitId ?? ev.ugId, `UG do evento #${idx + 1}`),
      typeId: asInt(ev.typeId ?? ev.tipoId, `Tipo de manutenção do evento #${idx + 1}`),
      description: asText(rawDesc.slice(0, 150), `Descrição do evento #${idx + 1}`, 150, true),
      fullDescription: asText(rawFullDesc.slice(0, 4000), 'Descrição completa', 4000, false),
      classification: asText(ev.classification || ev.classificacao || 'GUM', 'Classificação', 50, true).toUpperCase(),
      legend: asText(ev.legend || ev.legenda || 'SIM-FID', 'Legenda', 150, false),
      expurgoHoras: expurgoHorasRaw,
      retornoDiario,
      partialScheduleJson,
      dias,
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
          SUM(CASE WHEN @allowedPlants IS NOT NULL AND AP.uheId IS NULL THEN 1 ELSE 0 END) AS disallowedCount
        FROM dbo.ENG_ATIVOS_UHE AS A WITH (HOLDLOCK)
        INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
        LEFT JOIN (
          SELECT DISTINCT CONVERT(int, value) AS uheId
          FROM OPENJSON(@allowedPlants)
        ) AS AP ON AP.uheId = A.UHE_ID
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

    const partialCols = await getPartialScheduleColumns(pool);
    const batchRows = normalized.map((item, idx) => ({
      seq: idx + 1,
      unitId: item.unitId,
      typeId: item.typeId,
      description: item.description,
      fullDescription: item.fullDescription,
      classification: item.classification,
      expurgoHoras: item.expurgoHoras,
      retornoDiario: item.retornoDiario ? 1 : 0,
      partialScheduleJson: item.partialScheduleJson ?? null,
      dias: item.dias,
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
          ${partialCols.plan ? 'partialScheduleJson nvarchar(500) NULL,' : ''}
          dias float NOT NULL,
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
          E.expurgoHoras, E.retornoDiario${partialCols.plan ? ', E.partialScheduleJson' : ''}, E.dias, E.legend,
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
          ${partialCols.plan ? "partialScheduleJson nvarchar(500) '$.partialScheduleJson'," : ''}
          dias float '$.dias',
          legend nvarchar(150) '$.legend',
          startIso varchar(30) '$.startIso',
          endIso varchar(30) '$.endIso',
          observation nvarchar(max) '$.observation',
          autoGenerated bit '$.autoGenerated',
          autoFactor decimal(6, 4) '$.autoFactor'
        ) AS E;

        INSERT INTO dbo.PLAN_MANUTENCAO
          (PLAN_ID, ATIVO_UHE_ID, DESCRICAO, CLASSIFICACAO, PRINCIPAL, TIPO_ID,
           EXPURGO_HORAS, RETORNO_DIARIO${partialCols.plan ? ', JORNADA_PARCIAL_JSON' : ''}, BASELINE, GANTT, PLANO, LEGENDA_GRAFICO,
           DESCRICAO_COMPLETA, ATIVO)
        SELECT
          planId, unitId, description, classification, 1, typeId,
          expurgoHoras, retornoDiario${partialCols.plan ? ', partialScheduleJson' : ''}, 0, 1, 1, legend, fullDescription, 1
        FROM @Batch;

        INSERT INTO dbo.PLAN_MANUTENCAO_PERIODO
          (PLAN_ID, INICIO, TERMINO, ESTADO_ID, DIAS, OBSERVACAO, IDX)
        SELECT
          planId, startDate, endDate, @stateId, dias, observation, 1
        FROM @Batch;

        INSERT INTO dbo.PLAN_MPP_AUTO_ORIGEM (PLAN_ID, ORIGEM, FATOR_UTILIZACAO, GERADO_POR)
        SELECT planId, 'AUTO_MPP', autoFactor, @actorId
        FROM @Batch
        WHERE autoGenerated = 1;

        SELECT planId FROM @Batch ORDER BY planId;
      `);

    const createdIds = insertRes.recordset.map((r) => Number(r.planId));

    await transaction.commit();
    clearFidCaches();
    // Recálculo de KPIs em background para não bloquear a resposta HTTP da gravação no planejamento
    void syncKpiProjectionsSafely({ unitIds: uniqueUnitIds }).catch((err) => {
      console.error('Falha ao recalcular projeções KPI em background após commit FID:', err?.message || err);
    });
    return { createdIds, total: createdIds.length };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = {
  getFidStochasticData,
  getFidSimulatorData,
  getFidCatalogData,
  getFidSagerEvents,
  listScenarios,
  getScenarioById,
  getScenarioAccess,
  createScenario,
  updateScenario,
  updateScenarioMetadata,
  deleteScenario,
  listShareableUsers,
  getScenarioShares,
  updateScenarioShares,
  revokeScenarioShare,
  commitSimulatedEventsToPlanning,
  parseScenarioPayload,
  normalizeSharePermission,
  extractSagerEventDescription
};
