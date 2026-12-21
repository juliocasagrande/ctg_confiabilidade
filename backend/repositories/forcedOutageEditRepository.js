const { getPool, sql } = require('../config/database');

function fail(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
}

/** Valida identificadores enviados ao formulário e à rota do evento. */
function id(value, required = false, minimum = 0) {
  if (value === null || value === undefined || value === '') {
    if (required) fail('Preencha os campos obrigatórios.');
    return null;
  }
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum || Number(value) > 2147483647) fail('Identificador inválido.');
  return Number(value);
}

// Datas e vínculo são sempre obtidos do evento no banco, inclusive durante a gravação.
// Usa OUTER APPLY TOP(1) direcionado pelo @eventId em vez de LAG() sobre toda a tabela SAGER.
const EVENT_SQL = `
  SELECT S.ID AS sagerId, S.NUMERO_ONS AS sagerNumber, S.UG_ID AS unitId,
    S.DATA_INICIO_VERIFICADA AS started,
    COALESCE(PROX.DATA_INICIO_VERIFICADA,
      DATEADD(DAY, 1, CAST(EOMONTH(S.DATA_INICIO_VERIFICADA) AS DATETIME))) AS finished,
    A.NOME AS unitName, P.UP_COD AS plantId, P.NOME_CURTO AS plantShortName
  FROM dbo.PERF_ONS_SAGER S
  INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E ON E.ESTADO_ID = S.ESTADO_ID
  INNER JOIN dbo.ENG_ATIVOS_UHE A ON A.ATIVO_UHE_ID = S.UG_ID
  INNER JOIN dbo.ENG_UHES P ON P.UP_COD = A.UHE_ID
  OUTER APPLY (
    SELECT TOP (1) SE2.ESTADO AS estadoAnterior
    FROM dbo.PERF_ONS_SAGER S2
    INNER JOIN dbo.PERF_ONS_SAGER_ESTADO SE2 ON SE2.ESTADO_ID = S2.ESTADO_ID
    WHERE S2.UG_ID = S.UG_ID
      AND (S2.DATA_INICIO_VERIFICADA < S.DATA_INICIO_VERIFICADA
        OR (S2.DATA_INICIO_VERIFICADA = S.DATA_INICIO_VERIFICADA AND S2.ID < S.ID))
    ORDER BY S2.DATA_INICIO_VERIFICADA DESC, S2.ID DESC
  ) PREV
  OUTER APPLY (
    SELECT TOP (1) SG2.DATA_INICIO_VERIFICADA
    FROM dbo.PERF_ONS_SAGER SG2
    INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E2 ON E2.ESTADO_ID = SG2.ESTADO_ID
    WHERE SG2.UG_ID = S.UG_ID AND E2.ESTADO IN ('LIG', 'DCO') AND SG2.DATA_INICIO_VERIFICADA > S.DATA_INICIO_VERIFICADA
    ORDER BY SG2.DATA_INICIO_VERIFICADA, SG2.ID
  ) PROX
  WHERE S.ID = @eventId AND E.ESTADO IN ('DEM', 'DAU', 'DUR')
    AND (PREV.estadoAnterior IS NULL OR PREV.estadoAnterior NOT IN ('DEM', 'DAU', 'DUR'))
`;

/** Carrega evento, registro associado e catálogos de edição sem alterar o banco. */
async function getForcedOutageForm(eventId) {
  const pool = await getPool();
  const result = await pool.request().input('eventId', sql.Int, id(eventId, true, 1)).query(`
    SELECT EV.*, F.* FROM (${EVENT_SQL}) EV
    LEFT JOIN dbo.PERF_DESLIG_FORCADO F ON F.SAGER_ID = EV.sagerId;
    SELECT ESTADO_ID AS id, NOME AS name FROM dbo.PERF_DESLIG_FORCADO_ESTADOS ORDER BY NOME;
    SELECT CAUSA_RAIZ_TIPO_ID AS id, CAUSA_RAIZ_TIPO_PT AS name FROM dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ ORDER BY CAUSA_RAIZ_TIPO_PT;
    SELECT SISTEMA_ID AS id, SISTEMA_PT AS name FROM dbo.PERF_DESLIG_FORCADO_SISTEMAS ORDER BY SISTEMA_PT;
    SELECT ID AS id, EQUIPAMENTO_PT AS name FROM dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS ORDER BY EQUIPAMENTO_PT;
    SELECT ID AS id, MODO_PT AS name FROM dbo.PERF_DESLIG_FORCADO_MODO_FALHAS ORDER BY MODO_PT;
    SELECT ID AS id, DESCRICAO AS name FROM dbo.PERF_DESLIG_FORCADO_TIPOS_DEFEITOS ORDER BY ID;
  `);
  if (!result.recordsets[0].length) fail('Evento não encontrado.', 404);
  if (result.recordsets[0].length > 1) fail('Há mais de um registro vinculado ao evento. Corrija a duplicidade antes de editar.', 409);
  return { item: result.recordsets[0][0], catalogs: {
    states: result.recordsets[1], causes: result.recordsets[2], systems: result.recordsets[3], equipment: result.recordsets[4], failureModes: result.recordsets[5], defectTypes: result.recordsets[6]
  } };
}

/** Salva ou cadastra o registro vinculado, impondo datas, ativo e SAGER_ID do evento. */
async function saveForcedOutage(eventId, payload = {}, allowedPlantIds = null) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail('Dados do formulário inválidos.');
  const pool = await getPool();
  const request = pool.request().input('eventId', sql.Int, id(eventId, true, 1));
  request.input('allowedPlants',sql.NVarChar(sql.MAX),allowedPlantIds==null ? null : JSON.stringify(allowedPlantIds));
  for (const field of ['ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID']) {
    request.input(field, sql.Int, id(payload[field], false));
  }
  request.input('TIPO_DEFEITO', sql.Int, id(payload.TIPO_DEFEITO, false, 1));
  if (![true, false, 0, 1, '0', '1'].includes(payload.CONTABILIZADO_CTG)) fail('Contabilizado CTG deve ser Sim ou Não.');
  request.input('CONTABILIZADO_CTG', sql.Bit, [true, 1, '1'].includes(payload.CONTABILIZADO_CTG));
  const rawHours = typeof payload.CHT_FALHA === 'string' ? payload.CHT_FALHA.trim() : payload.CHT_FALHA;
  if (rawHours === '' || rawHours === null || rawHours === undefined) fail('Preencha o campo obrigatório CHT de falha.');
  const hours = typeof rawHours === 'number' || typeof rawHours === 'string' ? Number(rawHours) : NaN;
  if (!Number.isFinite(hours) || hours < 0 || hours > 3.4e38) fail('CHT de falha deve ser um número não negativo.');
  request.input('CHT_FALHA', sql.Real, hours);
  for (const [field, max] of [['OCORRENCIA', 20000], ['CAUSA_RAIZ', 20000], ['FATOR_CONTRIBUINTE', 20000], ['ROP_NUMERO', 50], ['ROP_LINK', 500]]) {
    const value = payload[field] === undefined || payload[field] === null ? '' : String(payload[field]).trim();
    if (value.length > max) fail(`${field} ultrapassa o limite de ${max} caracteres.`);
    if (field === 'ROP_LINK' && value) {
      let parsedUrl;
      try { parsedUrl = new URL(value); } catch { fail('ROP_LINK deve ser uma URL HTTP ou HTTPS válida.'); }
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) fail('ROP_LINK deve usar protocolo HTTP ou HTTPS.');
    }
    request.input(field, sql.NVarChar(max > 500 ? sql.MAX : max), value || null);
  }
  const fields = ['ESTADO_ID', 'CONTABILIZADO_CTG', 'CHT_FALHA', 'OCORRENCIA', 'CAUSA_RAIZ', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'FATOR_CONTRIBUINTE', 'ROP_NUMERO', 'ROP_LINK', 'TIPO_DEFEITO'];
  try {
    const result = await request.query(`
      SET XACT_ABORT ON;
      BEGIN TRY
        BEGIN TRANSACTION;
        SELECT * INTO #Event FROM (${EVENT_SQL}) EV;
        IF @allowedPlants IS NOT NULL AND EXISTS (SELECT 1 FROM #Event WHERE plantId NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))) THROW 50004,'Sem permissão de edição nesta UHE.',1;
        IF NOT EXISTS (SELECT 1 FROM #Event) THROW 50001, 'Evento não encontrado.', 1;
        DECLARE @count int;
        SELECT @count = COUNT(*) FROM dbo.PERF_DESLIG_FORCADO WITH (UPDLOCK, HOLDLOCK)
          WHERE SAGER_ID = (SELECT sagerId FROM #Event);
        IF @count > 1 THROW 50003, 'Há mais de um registro vinculado ao evento.', 1;
        IF @count = 1
          UPDATE F SET ${fields.map(field => `${field} = @${field}`).join(', ')},
            ATIVO_UHE_ID = EV.unitId, DATA_INICIO = EV.started, DATA_FINAL = EV.finished,
            SAGER_ID = EV.sagerId
          FROM dbo.PERF_DESLIG_FORCADO F CROSS JOIN #Event EV WHERE F.SAGER_ID = EV.sagerId;
        ELSE
          INSERT INTO dbo.PERF_DESLIG_FORCADO (${fields.join(', ')}, ATIVO_UHE_ID, DATA_INICIO, DATA_FINAL, SAGER_ID)
          SELECT ${fields.map(field => `@${field}`).join(', ')}, unitId, started, finished, sagerId FROM #Event;
        SELECT F.ID AS id FROM dbo.PERF_DESLIG_FORCADO F JOIN #Event EV ON F.SAGER_ID = EV.sagerId;
        DROP TABLE #Event;
        COMMIT TRANSACTION;
      END TRY
      BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
        THROW;
      END CATCH;
    `);
    return result.recordset[0];
  } catch (error) {
    if (error.number===50004) fail(error.message,403);
    if (error.number === 50001) fail('Evento não encontrado.', 404);
    if (error.number === 50003) fail('Há mais de um registro vinculado ao evento.', 409);
    if (error.number === 547) fail('Selecione opções válidas nos campos de classificação.');
    throw error;
  }
}

module.exports = { getForcedOutageForm, saveForcedOutage };
