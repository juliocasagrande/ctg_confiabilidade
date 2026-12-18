const { getPool, sql } = require('../config/database');
const { asOptionalInt, getPartialScheduleColumns } = require('./fidParametersRepository');
const { resolveCtgOnsMeta, normalizeKey } = require('../services/onsCatalog');
const { normalizarEventoSql, CLASSIFICADORES_ONS, agregarManutencoesMensal } = require('../services/onsMaintenanceEngine');
const { catalogCache, sagerEventsCache, fidDataCache } = require('../services/readCache');
const { getOnsDataset, readStochasticOnsHours } = require('../services/onsSyncService');
const { getFinancialSnapshot } = require('./fidFinancialRepository');
const { AJI_ELIGIBLE_CEGS } = require('../services/fidFinancialImportService');
const stochasticConfigs = require('../config/plants_stochastic_config.json');

const TECHNICAL_CONFIG_KEYS = [
  'teif_ref', 'ip_ref', 'mod_ugs', 'gsu_mode', 'gsu_grupos', 'gsu_reserva',
  'confiabilidade_ugs', 'confiabilidade_gsus', 'max_hdp_mes'
];

function buildMergedPlantConfigs(visibleCegs, financialSnapshot) {
  const result = {};
  for (const [name, raw] of Object.entries(stochasticConfigs)) {
    const plant = resolveCtgOnsMeta({ name: name.replaceAll('_', ' '), sigla: normalizeKey(name) });
    if (!plant || !visibleCegs.has(plant.cod_ceg)) continue;
    const technical = Object.fromEntries(
      TECHNICAL_CONFIG_KEYS.filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]])
    );
    const aplicaAji = AJI_ELIGIBLE_CEGS.has(plant.cod_ceg);
    result[name] = {
      ...technical,
      cod_ceg: plant.cod_ceg,
      aplica_aji: aplicaAji,
      mes_corte_aji: aplicaAji ? 12 : null,
      fim_concessao_ano: aplicaAji ? (financialSnapshot?.fim_concessao_ano || 2047) : null,
      fonte_financeira: financialSnapshot?.migrated ? 'SQL_SSOT' : 'REF_IPCA'
    };
  }
  return result;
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
        LTRIM(RTRIM(COALESCE(P.LEGENDA_GRAFICO, ''))) AS LEGENDA_GRAFICO,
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
        CAST(U.POTENCIA_ONS AS float) AS powerOns,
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
        powerOns: row.powerOns,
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
      powerOns: sqlPlant?.powerOns ?? null,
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
  if (!payload.sql_conectado && typeof fidDataCache.delete === 'function') {
    fidDataCache.delete(scopeKey);
  }
  return payload;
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
function isSqlDeadlockError(error) {
  return Boolean(error && (
    error.number === 1205
    || error.originalError?.info?.number === 1205
    || /deadlock/i.test(error.message || '')
  ));
}

async function runWithDeadlockRetry(fn, maxAttempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isSqlDeadlockError(error) || attempt >= maxAttempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 250));
    }
  }
  throw lastError;
}

async function getUnfilteredFidBase() {
  const loader = async () => {
    const [dataset, sqlRes] = await Promise.all([
      getOnsDataset(),
      runWithDeadlockRetry(() => loadSqlPlanningContext(null, { includeEvents: true }))
        .then((value) => ({ ok: true, value }))
        .catch((error) => ({ ok: false, error }))
    ]);
    const sqlCtx = sqlRes.ok ? sqlRes.value : null;
    const sqlError = sqlRes.ok ? null : sqlRes.error;
    const allOnsEvents = (sqlCtx?.normalizedEvents || []).filter((ev) => ev.no_escopo_ons);
    const allManutMensal = agregarManutencoesMensal(allOnsEvents);
    const slimHoras = getSlimHoras(dataset);
    return { dataset, sqlCtx, sqlError, allOnsEvents, allManutMensal, slimHoras };
  };

  const result = await fidDataCache.get('fid-base:ALL', loader);
  if (!result.sqlCtx && typeof fidDataCache.delete === 'function') {
    fidDataCache.delete('fid-base:ALL');
  }
  return result;
}

/** Monta o payload completo para o Simulador FID respeitando o escopo RBAC de UHEs. */
async function getFidSimulatorData({
  allowedPlantIds = null,
  includeSager = true,
  includeSin = false,
  includeFinancial = true
} = {}) {
  const variant = includeSager ? 'fid-data' : 'fid-data-lazy';
  const sinSuffix = includeSin ? ':sin' : '';
  const financeSuffix = includeFinancial ? '' : ':official';
  const scopeKey = plantScopeCacheKey(`${variant}${sinSuffix}${financeSuffix}`, allowedPlantIds);
  const payload = await fidDataCache.get(scopeKey, async () => {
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
    const financialSnapshot = includeFinancial && sqlCtx
      ? await runWithDeadlockRetry(() => getFinancialSnapshot({ visibleCegs })).catch((error) => {
        console.error('Snapshot financeiro AjI indisponível:', error.message);
        return { migrated: false, data_revision: 'ERROR', fim_concessao_ano: 2047, ipca_historico_anual: 0.050487, aji_ciclos: [] };
      })
      : { migrated: false, data_revision: 'OFFLINE', fim_concessao_ano: 2047, ipca_historico_anual: 0.050487, aji_ciclos: [] };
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
      ...(includeFinancial ? {
        configs: buildMergedPlantConfigs(visibleCegs, financialSnapshot),
        financeiro_ssot: financialSnapshot
      } : {}),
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
  if (!payload.sql_conectado && typeof fidDataCache.delete === 'function') {
    fidDataCache.delete(scopeKey);
  }
  return payload;
}

async function getFidStochasticData({ allowedPlantIds = null } = {}) {
  const key = plantScopeCacheKey('fid-stochastic', allowedPlantIds);
  return fidDataCache.get(key, async () => {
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
      financeiro_ssot: base.financeiro_ssot,
      sql_aviso: base.sql_aviso
    };
  });
}

module.exports = {
  extractSagerEventDescription,
  getFidCatalogData,
  getFidSagerEvents,
  getFidSimulatorData,
  getFidStochasticData
};
