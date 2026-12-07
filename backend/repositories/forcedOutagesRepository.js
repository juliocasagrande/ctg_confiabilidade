const { getPool, sql } = require('../config/database');

/** Valida IDs opcionais dos filtros; filtros inválidos geram HTTP 400. */
function parseId(value, name = 'UHE ou UG') {
  if (value === null || value === undefined || value === '') return null;
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 2147483647) {
    const error = new Error(`Filtro de ${name} inválido.`);
    error.statusCode = 400;
    throw error;
  }
  return Number(value);
}

/** Valida filtros Sim/Não: vazio inclui todos; somente 0 e 1 são aceitos. */
function parseFlag(value, name) {
  if (value === null || value === undefined || value === '') return null;
  if (!['0', '1'].includes(String(value))) {
    const error = new Error(`Filtro ${name} inválido. Use 0 ou 1.`);
    error.statusCode = 400;
    throw error;
  }
  return Number(value);
}

/**
 * Lista DEM/DAU/DUR do ano atual em America/Sao_Paulo e catálogos dependentes.
 * Busca o próximo evento da UG em todos os estados e anos usando OUTER APPLY.
 * IDs são usados pelos filtros; o cliente não os apresenta na tabela.
 */
async function listForcedOutages(filters = {}) {
  const plant = parseId(filters.plant);
  const unit = parseId(filters.unit);
  const defectType = parseId(filters.defectType, 'tipo de defeito');
  const validated = parseFlag(filters.validated, 'Validado');
  const countedCTG = parseFlag(filters.countedCTG, 'Contabilizado CTG');
  const state = filters.state === undefined || filters.state === '' ? null : filters.state;
  if (state !== null && !['DEM', 'DAU', 'DUR'].includes(state)) {
    const error = new Error('Filtro de estado inválido. Use DEM, DAU ou DUR.');
    error.statusCode = 400;
    throw error;
  }
  const complex = String(filters.complex || '').trim() || null;
  const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(new Date()));
  const pool = await getPool();
  const result = await pool.request()
    .input('allowedPlants',sql.NVarChar(sql.MAX),filters.allowedPlantIds==null ? null : JSON.stringify(filters.allowedPlantIds))
    .input('year', sql.Int, year)
    .input('complex', sql.NVarChar(255), complex)
    .input('plant', sql.Int, plant)
    .input('unit', sql.Int, unit)
    .input('defectType', sql.Int, defectType)
    .input('validated', sql.Int, validated)
    .input('countedCTG', sql.Bit, countedCTG)
    .input('state', sql.NVarChar(3), state)
    .query(`
      ;WITH PlantPower AS
      (
          SELECT ATV2.UHE_ID, SUM(CAST(ISNULL(U2.POTENCIA, 0) AS float)) AS plantPower
          FROM dbo.ENG_ATIVOS_UHE ATV2
          INNER JOIN dbo.ENG_UGS U2 ON U2.UG_COD = ATV2.ATIVO_UHE_ID
          GROUP BY ATV2.UHE_ID
      ),
      InicioEvento AS
      (
          SELECT
              SG.ID,
              SG.NUMERO_ONS,
              SG.UG_ID,
              SG.DATA_INICIO_VERIFICADA,
              SG.ORIGEM_ID,
              SG.CONDICAO_ID,
              SG.COMENTARIOS,
              ATV.UHE_ID,
              ATV.NOME AS unitName,
              E.ESTADO
          FROM dbo.PERF_ONS_SAGER SG
          INNER JOIN dbo.ENG_ATIVOS_UHE ATV
              ON SG.UG_ID = ATV.ATIVO_UHE_ID
          INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E
              ON E.ESTADO_ID = SG.ESTADO_ID
          OUTER APPLY
          (
              SELECT TOP (1) SE2.ESTADO AS estadoAnterior
              FROM dbo.PERF_ONS_SAGER S2
              INNER JOIN dbo.PERF_ONS_SAGER_ESTADO SE2
                  ON SE2.ESTADO_ID = S2.ESTADO_ID
              WHERE S2.UG_ID = SG.UG_ID
                AND (S2.DATA_INICIO_VERIFICADA < SG.DATA_INICIO_VERIFICADA
                  OR (S2.DATA_INICIO_VERIFICADA = SG.DATA_INICIO_VERIFICADA AND S2.ID < SG.ID))
              ORDER BY S2.DATA_INICIO_VERIFICADA DESC, S2.ID DESC
          ) PREV
          WHERE SG.DATA_INICIO_VERIFICADA >= DATEFROMPARTS(@year, 1, 1)
            AND SG.DATA_INICIO_VERIFICADA < DATEFROMPARTS(@year + 1, 1, 1)
            AND E.ESTADO IN ('DAU', 'DEM', 'DUR')
            AND (PREV.estadoAnterior IS NULL OR PREV.estadoAnterior NOT IN ('DAU', 'DEM', 'DUR'))
            AND (@allowedPlants IS NULL OR ATV.UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
      )
      SELECT
          SG.ID AS Id,
          SG.NUMERO_ONS AS sagerNumber,
          P.POLO_NOME AS complexName,
          SG.UHE_ID AS plantId,
          P.NOME_CURTO AS plantShortName,
          P.NR_UGS_ONS AS unitNumbers,
          SG.UG_ID AS unitId,
          SG.unitName,
          SG.DATA_INICIO_VERIFICADA AS started,
          COALESCE
          (
              LIG.DATA_INICIO_VERIFICADA,
              DATEADD
              (
                  DAY,
                  1,
                  CAST(EOMONTH(SG.DATA_INICIO_VERIFICADA) AS DATETIME)
              )
          ) AS finished,
          ORG.ORIGEM AS origin,
          C.CONDICAO AS condition,
          RTRIM(SG.ESTADO) AS state,
          ISNULL(F.CONTABILIZADO_CTG, 0) AS countedCTG,
          CASE WHEN
            ISNULL(F.SAGER_ID,0) = 0
            OR ISNULL(F.CAUSA_RAIZ_TIPO_ID,0) = 0
            OR ISNULL(F.SISTEMA_ID,0) = 0
            OR ISNULL(F.EQUIPAMENTO_ID,0) = 0
            OR ISNULL(F.MODO_FALHA_ID,0) = 0
          THEN
            0
          ELSE
            1
          END AS validated,
          SG.COMENTARIOS AS comments,
          ISNULL(F.OCORRENCIA,'') AS occurrence,
          ISNULL(F.ROP_NUMERO,'') AS ropNumber,
          ISNULL(F.ROP_LINK,'') AS ropLink,
          ISNULL(CR.CAUSA_RAIZ_TIPO_PT,'') AS rootCause,
          ISNULL(EQ.EQUIPAMENTO_PT,'') AS equipment,
          F.TIPO_DEFEITO AS defectTypeId,
          CAST(ISNULL(U.POTENCIA, 0) AS float) AS unitPower,
          ISNULL(PP.plantPower, 0) AS plantPower
      INTO #Outages
      FROM InicioEvento SG
      LEFT JOIN dbo.PERF_DESLIG_FORCADO F
          ON F.SAGER_ID = SG.ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ CR
          ON CR.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS EQ
          ON EQ.ID = F.EQUIPAMENTO_ID
      INNER JOIN dbo.PERF_ONS_SAGER_ORIGEM ORG
          ON ORG.ORIGEM_ID = SG.ORIGEM_ID
      INNER JOIN dbo.PERF_ONS_SAGER_CONDICAO C
          ON C.CONDICAO_ID = SG.CONDICAO_ID
      INNER JOIN dbo.ENG_UHES P
          ON SG.UHE_ID = P.UP_COD
      INNER JOIN dbo.ENG_UG_ONS_NAME O
          ON SG.UG_ID = O.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UGS U
          ON SG.UG_ID = U.UG_COD
      LEFT JOIN PlantPower PP
          ON PP.UHE_ID = SG.UHE_ID
      OUTER APPLY
      (
          SELECT TOP (1)
              SG2.DATA_INICIO_VERIFICADA
          FROM dbo.PERF_ONS_SAGER SG2
          INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E2
              ON E2.ESTADO_ID = SG2.ESTADO_ID
          WHERE SG2.UG_ID = SG.UG_ID
            AND E2.ESTADO IN ('LIG', 'DCO')
            AND SG2.DATA_INICIO_VERIFICADA > SG.DATA_INICIO_VERIFICADA
          ORDER BY SG2.DATA_INICIO_VERIFICADA, SG2.ID
      ) LIG;

      SELECT O.*,
        (CASE WHEN O.finished IS NOT NULL THEN CAST((DATEDIFF(MINUTE, O.started, O.finished) / 60.0) AS numeric(15, 2)) ELSE NULL END) AS unavailabilit, 
        (CASE WHEN O.finished IS NOT NULL THEN
          CAST((
            100.0 * (DATEDIFF(MINUTE, O.started, O.finished) / 60.0) *
            CASE WHEN O.plantPower > 0 AND O.unitPower > 0 THEN O.unitPower ELSE 1.0 END /
            NULLIF(
              DATEDIFF(
                HOUR,
                DATEADD(MONTH, -60, DATEFROMPARTS(YEAR(O.started), MONTH(O.started), 1)),
                DATEFROMPARTS(YEAR(O.started), MONTH(O.started), 1)
              ) * CASE WHEN O.plantPower > 0 AND O.unitPower > 0 THEN O.plantPower ELSE CAST(O.unitNumbers AS float) END,
              0
            )
          ) AS numeric(15, 8))
        ELSE NULL END) AS impactToAvailability
      FROM #Outages O
      WHERE (@complex IS NULL OR complexName = @complex)
        AND (@plant IS NULL OR plantId = @plant)
        AND (@unit IS NULL OR unitId = @unit)
        AND (@validated IS NULL OR validated = @validated)
        AND (@countedCTG IS NULL OR countedCTG = @countedCTG)
        AND (@state IS NULL OR state = @state)
        AND (@defectType IS NULL OR defectTypeId = @defectType)
      ORDER BY plantShortName, unitName, started;
      SELECT DISTINCT complexName AS name FROM #Outages WHERE complexName IS NOT NULL ORDER BY name;
      SELECT DISTINCT plantId AS id, plantShortName AS name FROM #Outages
      WHERE (@complex IS NULL OR complexName = @complex) ORDER BY name, id;
      SELECT DISTINCT unitId AS id, unitName AS name, plantShortName FROM #Outages
      WHERE (@complex IS NULL OR complexName = @complex)
        AND (@plant IS NULL OR plantId = @plant) ORDER BY plantShortName, name, id;
      DROP TABLE #Outages;
      SELECT ID AS id, DESCRICAO AS name FROM dbo.PERF_DESLIG_FORCADO_TIPOS_DEFEITOS ORDER BY ID;
    `);
  return { year, items: result.recordsets[0], complexes: result.recordsets[1], plants: result.recordsets[2], units: result.recordsets[3], defectTypes: result.recordsets[4] };
}

module.exports = { listForcedOutages };
