const { getPool, sql } = require('../config/database');
const { syncKpiProjectionsSafely } = require('../services/kpiProjectionService');
const { CLASSIFICADORES_ONS = [] } = require('../services/onsMaintenanceEngine');
const {
  normalizePartialSchedule,
  validatePartialSchedule,
  serializePartialSchedule,
  calculatePartialScheduleHours
} = require('../services/partialSchedule');

const partialColumnCache = new WeakMap();

/** Verifica (com cache por pool) se PLAN_MANUTENCAO já possui a coluna JORNADA_PARCIAL_JSON. */
async function hasPartialScheduleColumn(pool) {
  if (!pool || typeof pool.request !== 'function') return false;
  if (partialColumnCache.has(pool)) return partialColumnCache.get(pool);
  try {
    const res = await pool.request().query(`
      SELECT CASE WHEN COL_LENGTH(N'dbo.PLAN_MANUTENCAO', N'JORNADA_PARCIAL_JSON') IS NOT NULL THEN 1 ELSE 0 END AS hasCol;
    `);
    const hasCol = Boolean(res.recordset?.[0]?.hasCol);
    partialColumnCache.set(pool, hasCol);
    return hasCol;
  } catch {
    return false;
  }
}

/** Converte e valida identificadores inteiros positivos recebidos pela API. */
function asInteger(value, field) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 2147483647) {
    const error = new Error(`${field} inválido.`);
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

/** Normaliza textos opcionais ou obrigatórios e aplica o limite da coluna SQL. */
function asText(value, field, maxLength, required = true) {
  const text = String(value ?? '').trim();
  if (required && !text) {
    const error = new Error(`${field} é obrigatório.`);
    error.statusCode = 400;
    throw error;
  }
  if (text.length > maxLength) {
    const error = new Error(`${field} deve ter no máximo ${maxLength} caracteres.`);
    error.statusCode = 400;
    throw error;
  }
  return text || null;
}

/** Valida uma data civil (AAAA-MM-DD) ou data/hora real (AAAA-MM-DDTHH:mm[:ss]) em UTC wall-clock. */
function asDateOrDateTime(value, field) {
  const text = String(value || '').trim();
  const dateOnlyMatch = /^(\d{4}-\d{2}-\d{2})$/.exec(text);
  if (dateOnlyMatch) {
    const date = new Date(`${dateOnlyMatch[1]}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateOnlyMatch[1]) {
      const error = new Error(`${field} inválida.`);
      error.statusCode = 400;
      throw error;
    }
    return { date, hasTime: false };
  }
  const dateTimeMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(text);
  if (dateTimeMatch) {
    const [, datePart, timePart, secPartRaw] = dateTimeMatch;
    const secPart = secPartRaw || '00';
    const date = new Date(`${datePart}T${timePart}:${secPart}.000Z`);
    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== datePart ||
      date.toISOString().slice(11, 16) !== timePart ||
      date.toISOString().slice(17, 19) !== secPart
    ) {
      const error = new Error(`${field} inválida.`);
      error.statusCode = 400;
      throw error;
    }
    return { date, hasTime: true };
  }
  const error = new Error(`${field} deve usar o formato AAAA-MM-DD ou AAAA-MM-DDTHH:mm.`);
  error.statusCode = 400;
  throw error;
}

/** Converte e valida horas expurgadas (>= 0), assumindo 0 quando vazio. */
function asExpurgoHoras(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 0;
  const normalized = typeof value === 'string' ? value.trim().replace(',', '.') : value;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
    const error = new Error('Horas expurgadas inválidas. Informe um valor maior ou igual a zero.');
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

/** Converte e valida horas manuais opcionais (>= 0), retornando null quando vazio. */
function asManualHours(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const normalized = typeof value === 'string' ? value.trim().replace(',', '.') : value;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
    const error = new Error('Horas manuais inválidas. Informe um valor maior ou igual a zero.');
    error.statusCode = 400;
    throw error;
  }
  return parsed;
}

/** Valida o payload de criação, edição ou alteração isolada de período. */
function parsePayload(payload, options = {}) {
  const startParsed = asDateOrDateTime(payload.start, 'Data inicial');
  const endParsed = asDateOrDateTime(payload.end, 'Data final');
  if (endParsed.date < startParsed.date) {
    const error = new Error('A data final não pode ser anterior à data inicial.');
    error.statusCode = 400;
    throw error;
  }
  const hasExpurgoHoras = Object.prototype.hasOwnProperty.call(payload, 'expurgoHoras') && payload.expurgoHoras !== undefined;
  const hasDailyReturn = Object.prototype.hasOwnProperty.call(payload, 'dailyReturn') && payload.dailyReturn !== undefined;
  const hasPartialSchedule = Object.prototype.hasOwnProperty.call(payload, 'partialSchedule');
  const partialSchedule = !options.periodOnly && hasPartialSchedule
    ? validatePartialSchedule(payload.partialSchedule)
    : null;
  return {
    unitId: options.periodOnly ? null : asInteger(payload.unitId, 'UG'),
    typeId: options.periodOnly ? null : asInteger(payload.typeId, 'Tipo de manutenção'),
    description: options.periodOnly ? null : asText(payload.description, 'Descrição', 150),
    fullDescription: options.periodOnly ? null : asText(payload.fullDescription, 'Descrição completa', 4000, false),
    classification: options.periodOnly ? null : asText(payload.classification || 'GUM', 'Classificação', 50),
    legend: options.periodOnly ? null : asText(payload.legend, 'Legenda', 150, false),
    expurgoHoras: options.periodOnly ? (hasExpurgoHoras ? asExpurgoHoras(payload.expurgoHoras) : null) : asExpurgoHoras(payload.expurgoHoras),
    manualHours: asManualHours(payload.manualHours),
    clearManualHours: Boolean(payload.clearManualHours),
    dailyReturn: options.periodOnly || !hasDailyReturn ? null : Boolean(payload.dailyReturn),
    hasPartialSchedule: !options.periodOnly && hasPartialSchedule,
    partialSchedule,
    start: startParsed.date,
    end: endParsed.date,
    startHasTime: startParsed.hasTime,
    endHasTime: endParsed.hasTime,
    stateId: options.initial ? null : asInteger(payload.stateId, 'Estado'),
    observation: asText(payload.observation, 'Observação', 4000, false)
  };
}

/** Adiciona ao request os parâmetros pertencentes ao cadastro do planejamento. */
function bindPlanFields(request, values) {
  return request
    .input('unitId', sql.Int, values.unitId)
    .input('typeId', sql.Int, values.typeId)
    .input('description', sql.NVarChar(150), values.description)
    .input('fullDescription', sql.NVarChar(sql.MAX), values.fullDescription)
    .input('classification', sql.NVarChar(50), values.classification)
    .input('legend', sql.NVarChar(150), values.legend)
    .input('expurgoHoras', sql.Float, values.expurgoHoras);
}

/** Adiciona ao request os parâmetros do período e de seu estado histórico. */
function bindPeriodFields(request, values) {
  return request
    .input('start', sql.DateTime, values.start)
    .input('end', sql.DateTime, values.end)
    .input('stateId', sql.Int, values.stateId)
    .input('observation', sql.NVarChar(sql.MAX), values.observation);
}

/** Identifica uma HDF planejada com duração própria, inclusive lançamentos de 0 h. */
function plannedHdfDurationDays(typeCode, status, durationDays) {
  if (typeCode !== 'HDF' || status.toLowerCase() === 'executado' || durationDays == null) return null;
  const days = Number(durationDays);
  return Number.isFinite(days) && days >= 0 && (days === 0 || !Number.isInteger(days)) ? days : null;
}

const { catalogCache } = require('../services/readCache');
const { queryRead } = require('../services/sqlReadRequest');

/** Carrega UHEs/UGs, tipos de manutenção e estados usados nos formulários. */
async function listPlanningCatalogs(pool, allowedPlantIds = null) {
  const result = await pool.request().input('allowedPlants',sql.NVarChar(sql.MAX),allowedPlantIds==null ? null : JSON.stringify(allowedPlantIds)).query(`
    SELECT U.UP_COD AS plantId, U.ORDEM AS plantOrder, U.NOME_CURTO AS plantName,
      U.SIGLA AS plantAcronym, U.POLO_NOME AS complexName,
      A.ATIVO_UHE_ID AS unitId, A.NOME AS unitName
    FROM dbo.ENG_UHES AS U
    INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.UHE_ID = U.UP_COD
    INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
    WHERE U.ATIVO = 1
      AND (@allowedPlants IS NULL OR U.UP_COD IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
    ORDER BY U.ORDEM, U.NOME_CURTO, A.NOME;

    SELECT TIPO_ID AS id, LTRIM(RTRIM(TIPO)) AS code,
      LTRIM(RTRIM(COALESCE(TIPO_DESCRICAO, TIPO))) AS name
    FROM dbo.PLAN_MANUTENCAO_TIPOS ORDER BY TIPO_ID;

    SELECT ESTADO_ID AS id, LTRIM(RTRIM(ESTADO_NOME)) AS name
    FROM dbo.PLAN_MANUTENCAO_ESTADOS ORDER BY ESTADO_ID;
  `);
  const plants = new Map();
  result.recordsets[0].forEach((row) => {
    const plantId = Number(row.plantId);
    if (!plants.has(plantId)) {
      plants.set(plantId, {
        id: plantId,
        name: String(row.plantName || row.plantAcronym).trim(),
        acronym: String(row.plantAcronym || '').trim(),
        complexName: String(row.complexName || '').trim(),
        units: []
      });
    }
    plants.get(plantId).units.push({ id: Number(row.unitId), name: String(row.unitName).trim() });
  });
  return {
    plants: [...plants.values()],
    types: result.recordsets[1].map((row) => ({ id: Number(row.id), code: row.code, name: row.name })),
    states: result.recordsets[2].map((row) => ({ id: Number(row.id), name: row.name })),
    classifications: CLASSIFICADORES_ONS.filter((c) => c.aplica_uhe).map((c) => ({
      codigo: c.codigo,
      nome: c.nome,
      grupo_ons: c.grupo_ons,
      grupo_label: c.grupo_label,
      impacta_taxas: Boolean(c.impacta_taxas),
      expurgo_integral: Boolean(c.expurgo_integral),
      destino_parametro: c.destino_parametro,
      destino_expurgo: c.destino_expurgo,
      franquia_tipo: c.franquia_tipo,
      franquia_horas: c.franquia_horas
    }))
  };
}

/** Lista planejamentos que cruzam o intervalo de anos e aplica os demais filtros. */
async function listPlannings(filters = {}) {
  const year = Number(filters.year) || new Date().getFullYear();
  const endYear = filters.endYear == null ? year : Number(filters.endYear);
  if (!Number.isInteger(year) || !Number.isInteger(endYear) || year < 2000 || endYear > 2200 || endYear < year) {
    const error = new Error('Intervalo de anos inválido.');
    error.statusCode = 400;
    throw error;
  }
  const plantIds = (filters.plantIds ?? [filters.plantId]).filter(Boolean).map((id) => asInteger(id, 'UHE'));
  const unitIds = (filters.unitIds ?? [filters.unitId]).filter(Boolean).map((id) => asInteger(id, 'UG'));
  const typeIds = (filters.typeIds ?? [filters.typeId]).filter(Boolean).map((id) => asInteger(id, 'Tipo de manutenção'));
  const pool = await getPool();
  const supportsPartial = await hasPartialScheduleColumn(pool);
  const request = pool.request()
    .input('allowedPlants',sql.NVarChar(sql.MAX),filters.allowedPlantIds==null ? null : JSON.stringify(filters.allowedPlantIds))
    .input('yearStart', sql.DateTime, new Date(`${year}-01-01T00:00:00.000Z`))
    .input('yearEnd', sql.DateTime, new Date(`${endYear + 1}-01-01T00:00:00.000Z`))
    .input('plantIds', sql.NVarChar(sql.MAX), plantIds.length ? JSON.stringify(plantIds) : null)
    .input('unitIds', sql.NVarChar(sql.MAX), unitIds.length ? JSON.stringify(unitIds) : null)
    .input('typeIds', sql.NVarChar(sql.MAX), typeIds.length ? JSON.stringify(typeIds) : null);
  filters.signal?.throwIfAborted();
  const scope = filters.allowedPlantIds == null ? null : [...new Set(filters.allowedPlantIds.map(Number))].sort((a, b) => a - b);
  const [catalogs, result] = await Promise.all([
    catalogCache.get(`planning:catalogs:${JSON.stringify(scope)}`, () => listPlanningCatalogs(pool, scope)),
    queryRead(request, `
      SELECT P.PLAN_ID AS id, P.UHE_ID AS plantId, LTRIM(RTRIM(P.UHE)) AS plant,
        LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
        P.UG_ID AS unitId, LTRIM(RTRIM(P.UG)) AS unitName,
        LTRIM(RTRIM(P.DESCRICAO)) AS description,
        LTRIM(RTRIM(COALESCE(P.DESCRICAO_COMPLETA, ''))) AS fullDescription,
        LTRIM(RTRIM(P.CLASSIFICACAO)) AS classification,
        LTRIM(RTRIM(COALESCE(P.LEGENDA_GRAFICO, ''))) AS legend,
        P.EXPURGO_HORAS AS expurgoHoras,
        P.INDISP_HORAS AS indispHoras,
        LTRIM(RTRIM(COALESCE(P.RETORNO_DIARIO, ''))) AS dailyReturn,
        ${supportsPartial ? 'PM.JORNADA_PARCIAL_JSON' : 'CAST(NULL AS nvarchar(500))'} AS partialScheduleJson,
        P.TIPO_ID AS typeId, LTRIM(RTRIM(P.TIPO)) AS typeCode,
        LTRIM(RTRIM(COALESCE(P.TIPO_DESCRICAO, P.TIPO))) AS typeName,
        LTRIM(RTRIM(P.STATUS)) AS status, LTRIM(RTRIM(COALESCE(P.OBSERVACAO, ''))) AS observation,
        P.INICIO AS startDate, P.TERMINO AS endDate, P.DURACAO_DIAS AS durationDays, P.IDX AS stateIndex,
        AO.ORIGEM AS autoOrigin, AO.FATOR_UTILIZACAO AS autoFactor, AO.GERADO_EM AS autoGeneratedAt
      FROM dbo.vPLAN_MANUTENCAO_UGS AS P
      ${supportsPartial ? 'LEFT JOIN dbo.PLAN_MANUTENCAO AS PM ON PM.PLAN_ID = P.PLAN_ID' : ''}
      LEFT JOIN dbo.ENG_UHES AS U ON U.UP_COD = P.UHE_ID
      LEFT JOIN dbo.PLAN_MPP_AUTO_ORIGEM AS AO ON AO.PLAN_ID = P.PLAN_ID
      WHERE P.PLANO = 'Sim'
        AND P.INICIO < @yearEnd AND P.TERMINO >= @yearStart
        AND (@plantIds IS NULL OR P.UHE_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@plantIds)))
        AND (@unitIds IS NULL OR P.UG_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@unitIds)))
        AND (@typeIds IS NULL OR P.TIPO_ID IN (SELECT CONVERT(int, value) FROM OPENJSON(@typeIds)))
        AND (@allowedPlants IS NULL OR P.UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
      ORDER BY U.ORDEM, P.UHE, P.UG, P.INICIO, P.PLAN_ID;
    `, filters.signal)
  ]);
  filters.signal?.throwIfAborted();
  return {
    ...catalogs,
    year,
    endYear,
    items: result.recordset.map((row) => {
      const startIso = row.startDate.toISOString();
      const endIso = row.endDate.toISOString();
      const hasRealTime = startIso.slice(11, 16) !== '00:00' || endIso.slice(11, 16) !== '00:00';
      const dailyReturn = row.dailyReturn === 'Sim';
      const partialSchedule = normalizePartialSchedule(row.partialScheduleJson);
      const durationDays = Number(row.durationDays);
      const expurgoHoras = row.expurgoHoras != null ? Number(row.expurgoHoras) : 0;
      const indispHoras = row.indispHoras != null
        ? Number(row.indispHoras)
        : (durationDays * (dailyReturn ? 12 : 24)) - expurgoHoras;
      return {
        id: Number(row.id), plantId: Number(row.plantId), plant: row.plant, complexName: row.complexName,
        unitId: Number(row.unitId), unitName: row.unitName, description: row.description,
        fullDescription: row.fullDescription, classification: row.classification, legend: row.legend,
        expurgoHoras,
        indispHoras,
        dailyReturn,
        partialSchedule,
        typeId: Number(row.typeId), typeCode: row.typeCode, typeName: row.typeName,
        status: row.status, observation: row.observation,
        start: startIso.slice(0, 10), end: endIso.slice(0, 10),
        startDateTime: startIso.slice(0, 16), endDateTime: endIso.slice(0, 16),
        hasRealTime,
        durationDays, stateIndex: Number(row.stateIndex),
        plannedHdfDurationDays: plannedHdfDurationDays(row.typeCode, row.status, row.durationDays),
        isAutoGenerated: Boolean(row.autoOrigin),
        autoFactor: row.autoFactor != null ? Number(row.autoFactor) : null,
        autoGeneratedAt: row.autoGeneratedAt ? new Date(row.autoGeneratedAt).toISOString() : null
      };
    })
  };
}

/** Revalida UHE de origem/destino sob os bloqueios da transação de gravação. */
async function assertWriteScope(transaction, allowedPlantIds, planId, unitId) {
  if (allowedPlantIds==null) return;
  try {
    await new sql.Request(transaction).input('allowedPlants',sql.NVarChar(sql.MAX),JSON.stringify(allowedPlantIds))
      .input('scopePlan',sql.Int,planId).input('scopeUnit',sql.Int,unitId).query(`
        IF @scopePlan IS NOT NULL AND EXISTS (
          SELECT 1 FROM dbo.PLAN_MANUTENCAO p WITH (UPDLOCK,HOLDLOCK)
          JOIN dbo.ENG_ATIVOS_UHE a WITH (HOLDLOCK) ON a.ATIVO_UHE_ID=p.ATIVO_UHE_ID
          WHERE p.PLAN_ID=@scopePlan AND a.UHE_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))
        ) THROW 50003,'Sem permissão na UHE de origem.',1;
        IF @scopeUnit IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM dbo.ENG_ATIVOS_UHE WITH (HOLDLOCK) WHERE ATIVO_UHE_ID=@scopeUnit
          AND UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))
        ) THROW 50003,'Sem permissão na UHE de destino.',1;
      `);
  } catch (error) { if(error.number===50003) error.statusCode=403; throw error; }
}

/** Confirma que a UG e o tipo informados existem antes de qualquer gravação. */
async function assertReferences(transaction, values) {
  const result = await new sql.Request(transaction)
    .input('unitId', sql.Int, values.unitId)
    .input('typeId', sql.Int, values.typeId)
    .query(`
      SELECT
        CASE WHEN EXISTS (SELECT 1 FROM dbo.ENG_ATIVOS_UHE A INNER JOIN dbo.ENG_UGS G ON G.UG_COD = A.ATIVO_UHE_ID WHERE A.ATIVO_UHE_ID = @unitId) THEN 1 ELSE 0 END AS validUnit,
        CASE WHEN EXISTS (SELECT 1 FROM dbo.PLAN_MANUTENCAO_TIPOS WHERE TIPO_ID = @typeId) THEN 1 ELSE 0 END AS validType;
    `);
  if (!result.recordset[0].validUnit || !result.recordset[0].validType) {
    const error = new Error('A UG ou o tipo de manutenção informado não existe.');
    error.statusCode = 400;
    throw error;
  }
}

/** Acrescenta ou atualiza um período no histórico, promovendo-o como estado atual. */
async function insertPeriod(transaction, planId, values, options = {}) {
  const supportsPartial = Boolean(options.supportsPartial);
  const request = bindPeriodFields(new sql.Request(transaction), values).input('planId', sql.Int, planId);
  const state = await request.query(`
    SELECT ESTADO_NOME AS stateName FROM dbo.PLAN_MANUTENCAO_ESTADOS WHERE ESTADO_ID = @stateId;
    SELECT ISNULL(MAX(IDX), 0) + 1 AS nextIndex FROM dbo.PLAN_MANUTENCAO_PERIODO WITH (UPDLOCK, HOLDLOCK)
    WHERE PLAN_ID = @planId;

    SELECT TOP (1) P.DIAS AS durationDays, LTRIM(RTRIM(T.TIPO)) AS typeCode,
      LTRIM(RTRIM(E.ESTADO_NOME)) AS status, M.RETORNO_DIARIO AS dailyReturn${supportsPartial ? ', M.JORNADA_PARCIAL_JSON AS partialScheduleJson' : ''}
    FROM dbo.PLAN_MANUTENCAO_PERIODO P WITH (UPDLOCK, HOLDLOCK)
    INNER JOIN dbo.PLAN_MANUTENCAO M ON M.PLAN_ID = P.PLAN_ID
    INNER JOIN dbo.PLAN_MANUTENCAO_TIPOS T ON T.TIPO_ID = M.TIPO_ID
    INNER JOIN dbo.PLAN_MANUTENCAO_ESTADOS E ON E.ESTADO_ID = P.ESTADO_ID
    WHERE P.PLAN_ID = @planId
    ORDER BY P.IDX DESC;
  `);
  if (!state.recordsets[0].length) {
    const error = new Error('Estado de planejamento inexistente.');
    error.statusCode = 400;
    throw error;
  }
  const stateName = String(state.recordsets[0][0].stateName).trim();
  const isExecuted = stateName.toLowerCase() === 'executado';
  let start = values.start;
  let end = values.end;
  let durationDays;
  if (isExecuted) {
    if (!values.startHasTime || !values.endHasTime) {
      const error = new Error('Para marcar como Executado, informe a data e hora real de início e término.');
      error.statusCode = 400;
      throw error;
    }
    if (end <= start) {
      const error = new Error('A data e hora de término real devem ser posteriores à data e hora de início real.');
      error.statusCode = 400;
      throw error;
    }
    durationDays = (end.getTime() - start.getTime()) / 86400000;
  } else {
    start = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
    end = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()));
    if (end < start) {
      const error = new Error('A data final não pode ser anterior à data inicial.');
      error.statusCode = 400;
      throw error;
    }
    const calendarDays = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    const current = state.recordsets[2][0];
    const effectivePartialSchedule = values.hasPartialSchedule
      ? values.partialSchedule
      : normalizePartialSchedule(current?.partialScheduleJson);
    const isDailyReturn = !effectivePartialSchedule && Boolean(
      values.dailyReturn ?? (current?.dailyReturn === 1 || current?.dailyReturn === true || current?.dailyReturn === 'Sim')
    );
    const hoursPerDay = isDailyReturn ? 12 : 24;
    if (values.manualHours !== null && values.manualHours !== undefined) {
      if (values.manualHours > (calendarDays * hoursPerDay) + 1e-7) {
        const error = new Error(
          `As horas manuais (${values.manualHours}) excedem o limite de ${hoursPerDay} h/dia para ${calendarDays} dia(s).`
        );
        error.statusCode = 400;
        throw error;
      }
      if (values.expurgoHoras !== null && values.expurgoHoras > values.manualHours + 1e-7) {
        const error = new Error('As horas expurgadas excedem o total de horas manuais informado.');
        error.statusCode = 400;
        throw error;
      }
      durationDays = values.manualHours / hoursPerDay;
    } else if (effectivePartialSchedule) {
      const partialResult = calculatePartialScheduleHours(start, end, effectivePartialSchedule);
      if (values.expurgoHoras !== null && values.expurgoHoras > partialResult.totalHours + 1e-7) {
        const error = new Error('As horas expurgadas excedem o total de horas do horário parcial informado.');
        error.statusCode = 400;
        throw error;
      }
      durationDays = partialResult.totalHours / 24;
    } else {
      const preservedDays = !values.clearManualHours && current && !values.typeChanged
        ? plannedHdfDurationDays(current.typeCode, current.status, current.durationDays)
        : null;
      durationDays = preservedDays ?? calendarDays;
    }
  }
  await bindPeriodFields(new sql.Request(transaction), { ...values, start, end })
    .input('planId', sql.Int, planId)
    .input('days', sql.Float, durationDays)
    .input('nextIndex', sql.Int, Number(state.recordsets[1][0].nextIndex)).query(`
    IF EXISTS (
      SELECT 1 FROM dbo.PLAN_MANUTENCAO_PERIODO WITH (UPDLOCK, HOLDLOCK)
      WHERE PLAN_ID = @planId AND INICIO = @start AND TERMINO = @end AND ESTADO_ID = @stateId
    )
      UPDATE dbo.PLAN_MANUTENCAO_PERIODO
      SET DIAS = @days, OBSERVACAO = @observation, IDX = @nextIndex, INSERIDO_EM = GETDATE()
      WHERE PLAN_ID = @planId AND INICIO = @start AND TERMINO = @end AND ESTADO_ID = @stateId;
    ELSE
      INSERT INTO dbo.PLAN_MANUTENCAO_PERIODO
        (PLAN_ID, INICIO, TERMINO, ESTADO_ID, DIAS, OBSERVACAO, IDX)
      VALUES
        (@planId, @start, @end, @stateId, @days, @observation, @nextIndex);
  `);
}

/** Cria o planejamento e seu primeiro período Planejado em uma única transação. */
async function createPlanning(payload, allowedPlantIds = null) {
  const values = parsePayload(payload, { initial: true });
  const pool = await getPool();
  const supportsPartial = await hasPartialScheduleColumn(pool);
  const partialJson = values.partialSchedule ? serializePartialSchedule(values.partialSchedule) : null;
  const effectiveDailyReturn = values.partialSchedule ? 0 : (values.dailyReturn ? 1 : 0);
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await assertWriteScope(transaction,allowedPlantIds,null,values.unitId);
    await assertReferences(transaction, values);
    const request = bindPlanFields(new sql.Request(transaction), values)
      .input('dailyReturn', sql.Bit, effectiveDailyReturn);
    if (supportsPartial) {
      request.input('partialScheduleJson', sql.NVarChar(500), partialJson);
    }
    const result = await request.query(`
      DECLARE @planId int;
      SELECT @planId = ISNULL(MAX(PLAN_ID), 0) + 1 FROM dbo.PLAN_MANUTENCAO WITH (UPDLOCK, HOLDLOCK);
      INSERT INTO dbo.PLAN_MANUTENCAO
        (PLAN_ID, ATIVO_UHE_ID, DESCRICAO, CLASSIFICACAO, PRINCIPAL, TIPO_ID,
         EXPURGO_HORAS, RETORNO_DIARIO${supportsPartial ? ', JORNADA_PARCIAL_JSON' : ''}, BASELINE, GANTT, PLANO, LEGENDA_GRAFICO,
         DESCRICAO_COMPLETA, ATIVO)
      VALUES
        (@planId, @unitId, @description, @classification, 1, @typeId,
         @expurgoHoras, @dailyReturn${supportsPartial ? ', @partialScheduleJson' : ''}, 0, 1, 1, @legend, @fullDescription, 1);
      SELECT @planId AS planId,
        (SELECT TOP (1) ESTADO_ID FROM dbo.PLAN_MANUTENCAO_ESTADOS WHERE UPPER(LTRIM(RTRIM(ESTADO_NOME))) = N'PLANEJADO') AS stateId;
    `);
    const planId = Number(result.recordset[0].planId);
    const stateId = Number(result.recordset[0].stateId);
    if (!stateId) throw new Error('O estado Planejado não está cadastrado.');
    await insertPeriod(transaction, planId, { ...values, stateId }, { supportsPartial });
    await transaction.commit();
    await syncKpiProjectionsSafely({ unitIds: [values.unitId] });
    return { id: planId };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

/** Atualiza os dados principais e registra o novo estado/período atomicamente. */
async function updatePlanning(planIdValue, payload, allowedPlantIds = null) {
  const planId = asInteger(planIdValue, 'Planejamento');
  const values = parsePayload(payload);
  const pool = await getPool();
  const supportsPartial = await hasPartialScheduleColumn(pool);
  const partialJson = values.partialSchedule ? serializePartialSchedule(values.partialSchedule) : null;
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await assertWriteScope(transaction,allowedPlantIds,planId,values.unitId);
    await assertReferences(transaction, values);
    const prevUnitRes = await new sql.Request(transaction)
      .input('planId', sql.Int, planId)
      .query('SELECT ATIVO_UHE_ID AS unitId, TIPO_ID AS typeId FROM dbo.PLAN_MANUTENCAO WITH (UPDLOCK, HOLDLOCK) WHERE PLAN_ID = @planId AND ATIVO = 1;');
    const previous = prevUnitRes.recordset[0];
    const request = bindPlanFields(new sql.Request(transaction), values).input('planId', sql.Int, planId);
    const extraSet = [];
    if (values.hasPartialSchedule) {
      request.input('dailyReturn', sql.Bit, 0);
      extraSet.push('RETORNO_DIARIO = @dailyReturn');
      if (supportsPartial) {
        request.input('partialScheduleJson', sql.NVarChar(500), partialJson);
        extraSet.push('JORNADA_PARCIAL_JSON = @partialScheduleJson');
      }
    } else if (values.dailyReturn !== null) {
      request.input('dailyReturn', sql.Bit, values.dailyReturn ? 1 : 0);
      extraSet.push('RETORNO_DIARIO = @dailyReturn');
    }
    const extraSql = extraSet.length ? `, ${extraSet.join(', ')}` : '';
    const result = await request.query(`
      UPDATE dbo.PLAN_MANUTENCAO SET ATIVO_UHE_ID = @unitId, DESCRICAO = @description,
        CLASSIFICACAO = @classification, TIPO_ID = @typeId, EXPURGO_HORAS = @expurgoHoras,
        LEGENDA_GRAFICO = @legend, DESCRICAO_COMPLETA = @fullDescription${extraSql}
      WHERE PLAN_ID = @planId AND ATIVO = 1;
      SELECT @@ROWCOUNT AS affected;
    `);
    if (!Number(result.recordset[0].affected)) {
      const error = new Error('Planejamento não encontrado.');
      error.statusCode = 404;
      throw error;
    }
    await insertPeriod(transaction, planId, { ...values, typeChanged: Number(previous.typeId) !== values.typeId }, { supportsPartial });
    await transaction.commit();
    await syncKpiProjectionsSafely({ unitIds: [Number(previous.unitId), values.unitId] });
    return { id: planId };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

/** Registra somente uma mudança de estado para um planejamento existente. */
async function changePlanningState(planIdValue, payload, allowedPlantIds = null) {
  const planId = asInteger(planIdValue, 'Planejamento');
  const values = parsePayload(payload, { periodOnly: true });
  const pool = await getPool();
  const supportsPartial = await hasPartialScheduleColumn(pool);
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await assertWriteScope(transaction,allowedPlantIds,planId,null);
    const exists = await new sql.Request(transaction).input('planId', sql.Int, planId)
      .query('SELECT PLAN_ID FROM dbo.PLAN_MANUTENCAO WITH (UPDLOCK, HOLDLOCK) WHERE PLAN_ID = @planId AND ATIVO = 1;');
    if (!exists.recordset.length) {
      const error = new Error('Planejamento não encontrado.');
      error.statusCode = 404;
      throw error;
    }
    await insertPeriod(transaction, planId, values, { supportsPartial });
    if (values.expurgoHoras !== null) {
      await new sql.Request(transaction)
        .input('planId', sql.Int, planId)
        .input('expurgoHoras', sql.Float, values.expurgoHoras)
        .query('UPDATE dbo.PLAN_MANUTENCAO SET EXPURGO_HORAS = @expurgoHoras WHERE PLAN_ID = @planId AND ATIVO = 1;');
    }
    await transaction.commit();
    await syncKpiProjectionsSafely({ planIds: [planId] });
    return { id: planId };
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = { listPlannings, createPlanning, updatePlanning, changePlanningState };
