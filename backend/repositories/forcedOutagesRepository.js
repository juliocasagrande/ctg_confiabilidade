const { getPool, sql } = require('../config/database');

/** Valida IDs opcionais dos filtros; filtros inválidos geram HTTP 400. */
function parseId(value) {
  if (value === null || value === undefined || value === '') return null;
  if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 2147483647) {
    const error = new Error('Filtro de UHE ou UG inválido.');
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
 * Lista DEM/DAU do ano atual em America/Sao_Paulo e catálogos dependentes.
 * Busca o próximo evento da UG em todos os estados e anos usando OUTER APPLY.
 * IDs são usados pelos filtros; o cliente não os apresenta na tabela.
 */
async function listForcedOutages(filters = {}) {
  const plant = parseId(filters.plant);
  const unit = parseId(filters.unit);
  const validated = parseFlag(filters.validated, 'Validado');
  const countedCTG = parseFlag(filters.countedCTG, 'Contabilizado CTG');
  const complex = String(filters.complex || '').trim() || null;
  const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric' }).format(new Date()));
  const pool = await getPool();
  const result = await pool.request()
    .input('allowedPlants',sql.NVarChar(sql.MAX),filters.allowedPlantIds==null ? null : JSON.stringify(filters.allowedPlantIds))
    .input('year', sql.Int, year)
    .input('complex', sql.NVarChar(255), complex)
    .input('plant', sql.Int, plant)
    .input('unit', sql.Int, unit)
    .input('validated', sql.Int, validated)
    .input('countedCTG', sql.Bit, countedCTG)
    .query(`
      WITH Eventos AS
      (
          SELECT
              SG.*,
              ISNULL(F.OCORRENCIA,'') AS OCORRENCIA,
              ISNULL(F.ROP_NUMERO,'') AS ROP_NUMERO,
              ISNULL(F.ROP_LINK,'') AS ROP_LINK,
              ISNULL(C.CAUSA_RAIZ_TIPO_PT,'') AS CAUSA_RAIZ,
              ISNULL(EQ.EQUIPAMENTO_PT,'') AS EQUIPAMENTO,
              ATV.UHE_ID,
              E.ESTADO,
              LAG(E.ESTADO) OVER
              (
                  PARTITION BY ATV.UHE_ID, SG.UG_ID
                  ORDER BY SG.DATA_INICIO_VERIFICADA, SG.ID
              ) AS estadoAnterior
          FROM dbo.PERF_ONS_SAGER SG
          INNER JOIN dbo.ENG_ATIVOS_UHE ATV
              ON SG.UG_ID = ATV.ATIVO_UHE_ID
          INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E
              ON E.ESTADO_ID = SG.ESTADO_ID
          LEFT JOIN dbo.PERF_DESLIG_FORCADO F
              ON F.SAGER_ID =  SG.ID
          LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ C
              ON C.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
          LEFT JOIN dbo.PERF_DESLIG_FORCADO_EQUIPAMENTOS EQ
              ON EQ.ID = F.EQUIPAMENTO_ID
      ),
      InicioEvento AS
      (
          SELECT *
          FROM Eventos
          WHERE ESTADO IN ('DAU', 'DEM', 'DUR')
            AND
            (
                estadoAnterior IS NULL
                OR estadoAnterior NOT IN ('DAU', 'DEM', 'DUR')
            )
      )
      SELECT
          SG.ID AS Id,
          SG.NUMERO_ONS AS sagerNumber,
          P.POLO_NOME AS complexName,
          ATV.UHE_ID AS plantId,
          P.NOME_CURTO AS plantShortName,
          P.NR_UGS_ONS AS unitNumbers,
          SG.UG_ID AS unitId,
          ATV.NOME AS unitName,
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
          SG.ESTADO  AS state,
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
          SG.OCORRENCIA AS occurrence,
          SG.ROP_NUMERO AS ropNumber,
          sg.ROP_LINK AS ropLink,
          sg.CAUSA_RAIZ as rootCause,
          sg.EQUIPAMENTO as equipment
      INTO #Outages
      FROM InicioEvento SG
      LEFT JOIN dbo.PERF_DESLIG_FORCADO F
          ON F.SAGER_ID = SG.ID
      INNER JOIN dbo.PERF_ONS_SAGER_ORIGEM ORG
          ON ORG.ORIGEM_ID = SG.ORIGEM_ID
      INNER JOIN dbo.PERF_ONS_SAGER_CONDICAO C
          ON C.CONDICAO_ID = SG.CONDICAO_ID
      INNER JOIN dbo.ENG_ATIVOS_UHE ATV
          ON SG.UG_ID = ATV.ATIVO_UHE_ID
        AND SG.UHE_ID = ATV.UHE_ID
      INNER JOIN dbo.ENG_UHES P
          ON ATV.UHE_ID = P.UP_COD
      INNER JOIN dbo.ENG_UG_ONS_NAME O
          ON ATV.ATIVO_UHE_ID = O.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UGS U
          ON ATV.ATIVO_UHE_ID = U.UG_COD
      OUTER APPLY
      (
          SELECT TOP (1)
              SG2.DATA_INICIO_VERIFICADA
          FROM dbo.PERF_ONS_SAGER SG2
          INNER JOIN dbo.ENG_ATIVOS_UHE ATV2
              ON SG2.UG_ID = ATV2.ATIVO_UHE_ID
            AND ATV2.UHE_ID = SG.UHE_ID
          INNER JOIN dbo.PERF_ONS_SAGER_ESTADO E2
              ON E2.ESTADO_ID = SG2.ESTADO_ID
          WHERE SG2.UG_ID = SG.UG_ID
            AND E2.ESTADO IN ('LIG', 'DCO')
            AND SG2.DATA_INICIO_VERIFICADA > SG.DATA_INICIO_VERIFICADA
          ORDER BY SG2.DATA_INICIO_VERIFICADA, SG2.ID
      ) LIG
      WHERE SG.DATA_INICIO_VERIFICADA >= DATEFROMPARTS(@year, 1, 1)
        AND SG.DATA_INICIO_VERIFICADA <  DATEFROMPARTS(@year + 1, 1,1)
        AND (@allowedPlants IS NULL OR ATV.UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)));

      SELECT O.*,
        (CASE WHEN O.finished IS NOT NULL THEN CAST((DATEDIFF(MINUTE, O.started, O.finished) / 60.0) AS numeric(15, 2)) ELSE NULL END) AS unavailabilit, 
        (CASE WHEN O.finished IS NOT NULL THEN CAST((((DATEDIFF(MINUTE, O.started, O.finished) / 60.0) / (438 * o.unitNumbers))) AS numeric(15, 8)) ELSE NULL END) AS impactToAvailability
      FROM #Outages O
      WHERE (@complex IS NULL OR complexName = @complex)
        AND (@plant IS NULL OR plantId = @plant)
        AND (@unit IS NULL OR unitId = @unit)
        AND (@validated IS NULL OR validated = @validated)
        AND (@countedCTG IS NULL OR countedCTG = @countedCTG)
      ORDER BY plantShortName, unitName, started;
      SELECT DISTINCT complexName AS name FROM #Outages WHERE complexName IS NOT NULL ORDER BY name;
      SELECT DISTINCT plantId AS id, plantShortName AS name FROM #Outages
      WHERE (@complex IS NULL OR complexName = @complex) ORDER BY name, id;
      SELECT DISTINCT unitId AS id, unitName AS name, plantShortName FROM #Outages
      WHERE (@complex IS NULL OR complexName = @complex)
        AND (@plant IS NULL OR plantId = @plant) ORDER BY plantShortName, name, id;
      DROP TABLE #Outages;
    `);
  return { year, items: result.recordsets[0], complexes: result.recordsets[1], plants: result.recordsets[2], units: result.recordsets[3] };
}

module.exports = { listForcedOutages };
