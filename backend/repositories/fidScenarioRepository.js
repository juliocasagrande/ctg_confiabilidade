const { normalizePartialSchedule } = require('../services/partialSchedule');
const { resolveCtgOnsMeta } = require('../services/onsCatalog');
const { asOptionalInt, getActorId, getPartialScheduleColumns, mapScenarioTableError, asInt, parseScenarioPayload, asText } = require('./fidParametersRepository');
const { getPool, sql } = require('../config/database');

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
      await new Promise((resolve) => setTimeout(resolve, attempt * 200));
    }
  }
  throw lastError;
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
    const result = await runWithDeadlockRetry(() => pool.request()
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
      `));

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
    const result = await runWithDeadlockRetry(() => pool.request()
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
      `));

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

module.exports = {
  listScenarios,
  getScenarioById,
  createScenario,
  updateScenario,
  updateScenarioMetadata,
  deleteScenario
};
