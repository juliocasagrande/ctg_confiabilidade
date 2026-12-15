const { sql, getPool } = require('../config/database');

const ANNUAL_MONTH_INDEX_FIELDS = [
  'januaryIndex', 'februaryIndex', 'marchIndex', 'aprilIndex',
  'mayIndex', 'juneIndex', 'julyIndex', 'augustIndex',
  'septemberIndex', 'octoberIndex', 'novemberIndex', 'decemberIndex'
];
const ANNUAL_MONTH_FID_FIELDS = [
  'januaryFid', 'februaryFid', 'marchFid', 'aprilFid',
  'mayFid', 'juneFid', 'julyFid', 'augustFid',
  'septemberFid', 'octoberFid', 'novemberFid', 'decemberFid'
];

function loadOfficialKpiService() {
  try {
    return require('../services/officialKpiService');
  } catch {
    return null;
  }
}

function isCtgRow(row) {
  return Number(row?.id) === 0 || String(row?.acronym || '').trim().toUpperCase() === 'CTG';
}

function effectiveOnsWeight(row) {
  const ons = nullableNumber(row?.onsWeight);
  if (ons !== null) return ons;
  return nullableNumber(row?.weight) || 0;
}

function applyOfficialAnnualRows(rows, official, officialKpi) {
  if (!Array.isArray(rows) || !rows.length || !official || !officialKpi) return rows;
  const year = Number(rows[0]?.year) || new Date().getFullYear();
  const cloned = rows.map((row) => ({ ...row }));
  const updatedMonths = new Set();

  for (const row of cloned) {
    if (isCtgRow(row)) continue;
    const plantId = Number(row.id);
    if (!Number.isInteger(plantId) || plantId <= 0) continue;
    for (let month = 1; month <= 12; month += 1) {
      const ym = officialKpi.formatYm(year, month);
      const metric = officialKpi.getOfficialPlantMetric(official, plantId, ym);
      if (!metric) continue;
      if (metric.id_verificado !== null && metric.id_verificado !== undefined) {
        row[ANNUAL_MONTH_INDEX_FIELDS[month - 1]] = metric.id_verificado;
        updatedMonths.add(month);
      }
      if (metric.fid_bruto !== null && metric.fid_bruto !== undefined) {
        row[ANNUAL_MONTH_FID_FIELDS[month - 1]] = metric.fid_bruto;
        updatedMonths.add(month);
      }
    }
  }

  const ctgRow = cloned.find(isCtgRow);
  if (ctgRow && updatedMonths.size) {
    const plantRows = cloned.filter((row) => !isCtgRow(row) && Number(row.id) > 0);
    const weightedAvg = (field) => {
      let weightedSum = 0;
      let totalWeight = 0;
      for (const row of plantRows) {
        const weight = effectiveOnsWeight(row);
        const value = nullableNumber(row[field]);
        if (!(weight > 0) || value === null) continue;
        weightedSum += value * weight;
        totalWeight += weight;
      }
      return totalWeight > 0 ? weightedSum / totalWeight : null;
    };
    for (const month of updatedMonths) {
      const idField = ANNUAL_MONTH_INDEX_FIELDS[month - 1];
      const fidField = ANNUAL_MONTH_FID_FIELDS[month - 1];
      const idAvg = weightedAvg(idField);
      const fidAvg = weightedAvg(fidField);
      if (idAvg !== null) ctgRow[idField] = idAvg;
      if (fidAvg !== null) ctgRow[fidField] = fidAvg;
    }
  }

  return cloned;
}

function applyOfficialTeifaTeipRows(rows, official, officialKpi) {
  if (!Array.isArray(rows) || !rows.length || !official || !officialKpi) return rows;
  return rows.map((row) => {
    const metric = officialKpi.getOfficialPlantMetric(
      official,
      row.plantId,
      officialKpi.formatYm(row.year, row.month)
    );
    if (!metric) return row;
    return {
      ...row,
      teifa: metric.teifa !== null && metric.teifa !== undefined ? metric.teifa : row.teifa,
      teip: metric.teip !== null && metric.teip !== undefined ? metric.teip : row.teip
    };
  });
}

const ANNUAL_FALLBACK_SQL = `
  WITH PLANTS AS (
    SELECT
      U.ORDEM AS sortOrder,
      U.UP_COD AS id,
      U.NOME AS name,
      U.SIGLA AS acronym,
      YEAR(GETDATE()) AS year,
      CAST(M.[ID GOAL 80%] AS float) AS goal80,
      CAST(M.[ID GOAL 100%] AS float) AS goal100,
      CAST(M.[ID GOAL 120%] AS float) AS goal120,
      CAST(M.[FID GOAL 80%] AS float) AS fidGoal80,
      CAST(M.[FID GOAL 100%] AS float) AS fidGoal100,
      CAST(M.[FID GOAL 120%] AS float) AS fidGoal120,
      LTRIM(RTRIM(U.POLO_NOME)) AS complexName,
      COALESCE(U.POTENCIA_ONS, U.POTENCIA, 0) AS weight,
      CAST(U.POTENCIA_ONS AS float) AS onsWeight
    FROM dbo.ENG_UHES AS U
    INNER JOIN dbo.PERF_METAS_CTG AS M
      ON M.UHE_ID = U.UP_COD AND M.ANO = YEAR(GETDATE())
    WHERE U.ATIVO = 1
  ),
  POT AS (
    SELECT SUM(weight) AS totalWeight FROM PLANTS
  )
  SELECT * FROM PLANTS
  UNION ALL
  SELECT
    13 AS sortOrder,
    0 AS id,
    'CTG Brasil' AS name,
    'CTG' AS acronym,
    YEAR(GETDATE()) AS year,
    SUM(goal80 * weight) / NULLIF(MAX(POT.totalWeight), 0) AS goal80,
    SUM(goal100 * weight) / NULLIF(MAX(POT.totalWeight), 0) AS goal100,
    SUM(goal120 * weight) / NULLIF(MAX(POT.totalWeight), 0) AS goal120,
    SUM(fidGoal80 * weight) / NULLIF(MAX(POT.totalWeight), 0) AS fidGoal80,
    SUM(fidGoal100 * weight) / NULLIF(MAX(POT.totalWeight), 0) AS fidGoal100,
    SUM(fidGoal120 * weight) / NULLIF(MAX(POT.totalWeight), 0) AS fidGoal120,
    NULL AS complexName,
    MAX(POT.totalWeight) AS weight,
    MAX(POT.totalWeight) AS onsWeight
  FROM PLANTS
  CROSS JOIN POT
  HAVING COUNT(*) > 0
  ORDER BY
    CASE WHEN id = 0 OR UPPER(LTRIM(RTRIM(acronym))) = 'CTG' THEN 1 ELSE 0 END,
    sortOrder,
    name
`;

let lastValidAnnualSnapshot = { year: null, rows: null };

function isCompleteAnnualSnapshot(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  const hasCtg = rows.some(isCtgRow);
  const plantCount = rows.filter((row) => !isCtgRow(row) && Number(row.id) > 0).length;
  return hasCtg && plantCount >= 2;
}

async function getCachedAnnualRows() {
  const pool = await getPool();
  const { executiveCache } = require('../services/readCache');
  return executiveCache.get('performance:annual-rows', async () => {
    const result = await pool.request().query(ANNUAL_PROJECTION_SQL);
    const rows = Array.isArray(result.recordset) ? result.recordset : [];
    const currentYear = Number(rows[0]?.year) || new Date().getFullYear();

    // Protege contra janelas transitórias de DELETE + INSERT externo em PERF_KPI_PARAMETROS.
    const prev = lastValidAnnualSnapshot.year === currentYear ? lastValidAnnualSnapshot.rows : null;
    if (isCompleteAnnualSnapshot(rows) && (!prev || rows.length >= prev.length)) {
      lastValidAnnualSnapshot = { year: currentYear, rows };
      return rows;
    }
    if (prev && prev.length) {
      return prev;
    }
    try {
      const fallback = await pool.request().query(ANNUAL_FALLBACK_SQL);
      if (Array.isArray(fallback.recordset) && fallback.recordset.length) {
        return fallback.recordset;
      }
    } catch {
      // Se o fallback também falhar, devolve o retorno original sem derrubar a rota.
    }
    return rows;
  });
}

/** Converte índices armazenados como fração e metas já percentuais para %. */
function toPercentage(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.abs(number) <= 1.5 ? number * 100 : number;
}

/** Converte a lista CSV produzida pelo SQL Server em valores numéricos do sparkline. */
function parseSparkList(value) {
  if (value === null || value === undefined || value === '') return [];
  return String(value)
    .split(',')
    .map((item) => Number(item.trim()))
    .filter(Number.isFinite);
}

/** Formata a data do registro operacional mais recente para exibição no painel. */
function formatDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'UTC'
  }).format(new Date(value));
}

/** Retorna a data operacional mais recente das usinas ativas no contexto selecionado. */
async function listExecutiveLastUpdate(complexName = null) {
  const pool = await getPool();
  const result = await pool.request()
    .input('complexName', sql.NVarChar(255), complexName || null)
    .query(`
      DECLARE @Agora datetime2 = SYSDATETIME();

      SELECT MAX(
        CASE
          WHEN S.TERMINO <= @Agora THEN S.TERMINO
          ELSE S.INICIO
        END
      ) AS lastUpdate
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID
      WHERE U.ATIVO = 1
        AND S.INICIO <= @Agora
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName);
    `);

  return formatDateTime(result.recordset[0]?.lastUpdate);
}

/** Normaliza os seis KPIs executivos retornados pelas fontes operacionais. */
const EXECUTIVE_KPIS_SQL = `
    DECLARE @Agora datetime2 = SYSDATETIME();
    DECLARE @Hoje date = CAST(@Agora AS date);
    DECLARE @MesAtual date = DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1);
    DECLARE @InicioConsulta date = DATEFROMPARTS(YEAR(@Hoje) - 1, 1, 1);
    DECLARE @FimConsulta date = DATEADD(MONTH, 1, @MesAtual);
    DECLARE @InicioSpark date = DATEADD(MONTH, -11, @MesAtual);

    DECLARE @Kpis TABLE
    (
      sortOrder int NOT NULL,
      label nvarchar(100) NOT NULL,
      value nvarchar(50) NOT NULL,
      note nvarchar(100) NULL,
      variation nvarchar(50) NULL,
      suffix nvarchar(100) NULL,
      tone varchar(20) NOT NULL,
      featured bit NOT NULL,
      sparkType varchar(20) NULL,
      sparkList varchar(max) NULL
    );

    ;WITH Meses AS
    (
      SELECT @InicioConsulta AS DATA_MES
      UNION ALL
      SELECT DATEADD(MONTH, 1, DATA_MES)
      FROM Meses
      WHERE DATEADD(MONTH, 1, DATA_MES) < @FimConsulta
    ),
    DadosMensais AS
    (
      SELECT
        DATEFROMPARTS(YEAR(DATA_INICIO), MONTH(DATA_INICIO), 1) AS DATA_MES,
        COUNT(*) AS DESLIGAMENTOS,
        CAST(SUM(DATEDIFF(MINUTE, DATA_INICIO, COALESCE(DATA_FINAL, @Agora))) / 60.0 AS decimal(18, 2)) AS HORAS
      FROM dbo.PERF_DESLIG_FORCADO AS PFO
      INNER JOIN dbo.ENG_ATIVOS_UHE AS ATV
        ON ATV.ATIVO_UHE_ID = PFO.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS UH
        ON UH.UP_COD = ATV.UHE_ID
      WHERE PFO.CONTABILIZADO_CTG = 1
        AND PFO.DATA_INICIO >= @InicioConsulta
        AND PFO.DATA_INICIO < @FimConsulta
        AND (@complexName IS NULL OR LTRIM(RTRIM(UH.POLO_NOME)) = @complexName)
      GROUP BY DATEFROMPARTS(YEAR(PFO.DATA_INICIO), MONTH(PFO.DATA_INICIO), 1)
    ),
    Base AS
    (
      SELECT
        M.DATA_MES,
        YEAR(M.DATA_MES) AS ANO,
        MONTH(M.DATA_MES) AS MES,
        ISNULL(D.DESLIGAMENTOS, 0) AS DESLIGAMENTOS,
        ISNULL(D.HORAS, 0) AS HORAS
      FROM Meses M
      LEFT JOIN DadosMensais D ON D.DATA_MES = M.DATA_MES
    ),
    Totais AS
    (
      SELECT
        SUM(CASE WHEN ANO = YEAR(@Hoje) THEN DESLIGAMENTOS ELSE 0 END) AS PARADAS_ATUAL,
        SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN DESLIGAMENTOS ELSE 0 END) AS PARADAS_ANTERIOR,
        SUM(CASE WHEN ANO = YEAR(@Hoje) THEN HORAS ELSE 0 END) AS HORAS_ATUAL,
        SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN HORAS ELSE 0 END) AS HORAS_ANTERIOR
      FROM Base
    ),
    Sparks AS
    (
      SELECT
        STUFF((
          SELECT ',' + CONVERT(varchar(20), B.DESLIGAMENTOS)
          FROM Base B
          WHERE B.DATA_MES BETWEEN @InicioSpark AND @MesAtual
          ORDER BY B.DATA_MES
          FOR XML PATH(''), TYPE
        ).value('.', 'varchar(max)'), 1, 1, '') AS PARADAS,
        STUFF((
          SELECT ',' + CONVERT(varchar(30), CAST(B.HORAS AS decimal(18, 2)))
          FROM Base B
          WHERE B.DATA_MES BETWEEN @InicioSpark AND @MesAtual
          ORDER BY B.DATA_MES
          FOR XML PATH(''), TYPE
        ).value('.', 'varchar(max)'), 1, 1, '') AS HORAS
    )
    INSERT INTO @Kpis
    SELECT
      V.sortOrder,
      V.label,
      V.value,
      NULL,
      V.variation,
      N'vs. mesmo período do ano anterior',
      V.tone,
      0,
      V.sparkType,
      V.sparkList
    FROM Totais T
    CROSS JOIN Sparks S
    CROSS APPLY
    (
      VALUES
      (
        2,
        N'PARADAS FORÇADAS (ANO)',
        FORMAT(T.PARADAS_ATUAL, 'N0', 'pt-BR'),
        CASE
          WHEN T.PARADAS_ANTERIOR = 0 THEN N'—'
          WHEN T.PARADAS_ATUAL <= T.PARADAS_ANTERIOR THEN CONCAT(N'▼ ', FORMAT(((T.PARADAS_ATUAL - T.PARADAS_ANTERIOR) * 100.0) / NULLIF(T.PARADAS_ANTERIOR, 0), 'N1', 'pt-BR'), N'%')
          ELSE CONCAT(N'▲ ', FORMAT(((T.PARADAS_ATUAL - T.PARADAS_ANTERIOR) * 100.0) / NULLIF(T.PARADAS_ANTERIOR, 0), 'N1', 'pt-BR'), N'%')
        END,
        CASE WHEN T.PARADAS_ANTERIOR = 0 THEN 'neutral' WHEN T.PARADAS_ATUAL <= T.PARADAS_ANTERIOR THEN 'green' ELSE 'red' END,
        'bar',
        S.PARADAS
      ),
      (
        6,
        N'INDISPONIBILIDADE (h)',
        FORMAT(T.HORAS_ATUAL, 'N2', 'pt-BR'),
        CASE
          WHEN T.HORAS_ANTERIOR = 0 THEN N'—'
          WHEN T.HORAS_ATUAL <= T.HORAS_ANTERIOR THEN CONCAT(N'▼ ', FORMAT(((T.HORAS_ATUAL - T.HORAS_ANTERIOR) * 100.0) / NULLIF(T.HORAS_ANTERIOR, 0), 'N1', 'pt-BR'), N'%')
          ELSE CONCAT(N'▲ ', FORMAT(((T.HORAS_ATUAL - T.HORAS_ANTERIOR) * 100.0) / NULLIF(T.HORAS_ANTERIOR, 0), 'N1', 'pt-BR'), N'%')
        END,
        CASE WHEN T.HORAS_ANTERIOR = 0 THEN 'neutral' WHEN T.HORAS_ATUAL <= T.HORAS_ANTERIOR THEN 'green' ELSE 'red' END,
        NULL,
        S.HORAS
      )
    ) V(sortOrder, label, value, variation, tone, sparkType, sparkList);

    ;WITH Disponibilidade AS
    (
      SELECT
        YEAR(@Hoje) AS ANO,
        CASE
          WHEN @complexName IS NULL
          THEN MAX(CASE WHEN UPPER(LTRIM(RTRIM(D.UHE_SIGLA))) = 'CTG' THEN D.ID_DEZ END)
          ELSE SUM(CASE WHEN LTRIM(RTRIM(U.POLO_NOME)) = @complexName THEN D.ID_DEZ * U.POTENCIA_ONS END)
            / NULLIF(SUM(CASE WHEN LTRIM(RTRIM(U.POLO_NOME)) = @complexName THEN U.POTENCIA_ONS END), 0)
        END AS ID_DEZ,
        CASE
          WHEN @complexName IS NULL
          THEN MAX(CASE WHEN UPPER(LTRIM(RTRIM(D.UHE_SIGLA))) = 'CTG' THEN D.[ID GOAL 120%] END)
          ELSE SUM(CASE WHEN LTRIM(RTRIM(U.POLO_NOME)) = @complexName THEN D.[ID GOAL 120%] * U.POTENCIA_ONS END)
            / NULLIF(SUM(CASE WHEN LTRIM(RTRIM(U.POLO_NOME)) = @complexName THEN U.POTENCIA_ONS END), 0)
        END AS GOAL_120
      FROM dbo.vPERF_KPI_PARAMETROS_ANUAL AS D
      LEFT JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = D.UHE_ID
       AND U.ATIVO = 1
      WHERE D.ANO = YEAR(@Hoje)
    ),
    DisponibilidadeMensal AS
    (
      SELECT
        M.ANO,
        M.MES,
        CASE
          WHEN @complexName IS NULL
          THEN MAX(CASE WHEN UPPER(LTRIM(RTRIM(M.UHE_SIGLA))) = 'CTG' THEN M.[ID %] END)
          ELSE SUM(CASE WHEN LTRIM(RTRIM(U.POLO_NOME)) = @complexName THEN M.[ID %] * U.POTENCIA_ONS END)
            / NULLIF(SUM(CASE WHEN LTRIM(RTRIM(U.POLO_NOME)) = @complexName THEN U.POTENCIA_ONS END), 0)
        END AS ID_PERCENTUAL
      FROM dbo.vPERF_KPI_PARAMETROS_MENSAL AS M
      LEFT JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = M.UHE_ID
       AND U.ATIVO = 1
      WHERE (M.ANO = YEAR(@Hoje) - 1 AND M.MES >= MONTH(@Hoje))
         OR (M.ANO = YEAR(@Hoje) AND M.MES <= MONTH(@Hoje))
      GROUP BY M.ANO, M.MES
    ),
    SparkDisponibilidade AS
    (
      SELECT STUFF((
        SELECT ',' + CONVERT(varchar(30), CAST(M.ID_PERCENTUAL AS decimal(10, 2)))
        FROM DisponibilidadeMensal AS M
        WHERE M.ID_PERCENTUAL IS NOT NULL
        ORDER BY M.ANO, M.MES
        FOR XML PATH(''), TYPE
      ).value('.', 'varchar(max)'), 1, 1, '') AS VALORES
    )
    INSERT INTO @Kpis
    SELECT
      1,
      CONCAT(N'DISPONIBILIDADE DEZ/', D.ANO),
      CONCAT(FORMAT(D.ID_DEZ * 100, 'N2', 'pt-BR'), N'%'),
      CONCAT(N'Meta: ', FORMAT(D.GOAL_120, 'N2', 'pt-BR'), N'%'),
      CASE
        WHEN (D.ID_DEZ * 100) - D.GOAL_120 >= 0 THEN CONCAT(N'▲ ', FORMAT((D.ID_DEZ * 100) - D.GOAL_120, 'N2', 'pt-BR'), N' p.p.')
        ELSE CONCAT(N'▼ ', FORMAT((D.ID_DEZ * 100) - D.GOAL_120, 'N2', 'pt-BR'), N' p.p.')
      END,
      NULL,
      CASE WHEN (D.ID_DEZ * 100) - D.GOAL_120 >= 0 THEN 'green' ELSE 'red' END,
      1,
      NULL,
      S.VALORES
    FROM Disponibilidade AS D
    CROSS JOIN SparkDisponibilidade AS S;

    ;WITH Spark AS
    (
      SELECT STUFF((
        SELECT ',' + CONVERT(varchar(30), CONVERT(decimal(10, 2), U.POTENCIA))
        FROM dbo.ENG_UHES U
        WHERE U.ATIVO = 1
          AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
        ORDER BY U.SIGLA
        FOR XML PATH(''), TYPE
      ).value('.', 'varchar(max)'), 1, 1, '') AS VALORES
    ),
    Painel AS
    (
      SELECT
        N'POTÊNCIA INSTALADA (MW)' AS label,
        FORMAT(ISNULL(SUM(POTENCIA), 0), 'N0', 'pt-BR') AS value,
        CONCAT(
          ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(PREFIXO))) = 'UHE' THEN 1 ELSE 0 END), 0),
          N' UHEs e ',
          ISNULL(SUM(CASE WHEN UPPER(LTRIM(RTRIM(PREFIXO))) = 'PCH' THEN 1 ELSE 0 END), 0),
          N' PCHs'
        ) AS note,
        CAST(NULL AS nvarchar(50)) AS variation,
        CAST(NULL AS nvarchar(100)) AS suffix,
        'neutral' AS tone,
        CAST(0 AS bit) AS featured,
        'bar' AS sparkType
      FROM dbo.ENG_UHES
      WHERE ATIVO = 1
        AND (@complexName IS NULL OR LTRIM(RTRIM(POLO_NOME)) = @complexName)
    )
    INSERT INTO @Kpis
    SELECT
      4,
      P.label,
      P.value,
      P.note,
      P.variation,
      P.suffix,
      P.tone,
      P.featured,
      P.sparkType,
      S.VALORES
    FROM Painel P
    CROSS JOIN Spark S;

    ;WITH Meses AS
    (
      SELECT 1 AS MES
      UNION ALL
      SELECT MES + 1 FROM Meses WHERE MES < 12
    ),
    Manutencoes AS
    (
      SELECT MES, COUNT(*) AS QUANTIDADE
      FROM dbo.vPLAN_MANUTENCAO_UGS AS PM
      INNER JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = PM.UHE_ID
      WHERE PM.ANO = YEAR(@Hoje)
        AND UPPER(LTRIM(RTRIM(ISNULL(PM.STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
      GROUP BY PM.MES
    ),
    Totais AS
    (
      SELECT
        COUNT(*) AS PLANEJADAS,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(STATUS))) = 'EXECUTADO' THEN 1 ELSE 0 END) AS EXECUTADAS,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(STATUS))) != 'EXECUTADO' AND @Hoje between INICIO and TERMINO THEN 1 ELSE 0 END) AS EXECUTANDO
      FROM dbo.vPLAN_MANUTENCAO_UGS AS PM
      INNER JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = PM.UHE_ID
      WHERE PM.ANO = YEAR(@Hoje)
        AND PM.PLANO = 'SIM'
        AND PM.TIPO_ID IN (2, 3, 4, 5, 6, 7)
        AND UPPER(LTRIM(RTRIM(ISNULL(PM.STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
    ),
    Spark AS
    (
      SELECT STUFF((
        SELECT ',' + CONVERT(varchar(20), ISNULL(M.QUANTIDADE, 0))
        FROM Meses ME
        LEFT JOIN Manutencoes M ON M.MES = ME.MES
        ORDER BY ME.MES
        FOR XML PATH(''), TYPE
      ).value('.', 'varchar(max)'), 1, 1, '') AS VALORES
    )
    INSERT INTO @Kpis
    SELECT
      3,
      CONCAT(N'MANUTENÇÕES PROGRAMADAS (', YEAR(@Hoje), N')'),
      CONVERT(nvarchar(20), T.PLANEJADAS),
      CONCAT(ISNULL(T.EXECUTANDO, 0), N' Executando'),
      NULL,
      CONCAT(ISNULL(T.EXECUTADAS, 0), N' Executadas'),
      'green',
      0,
      'bar',
      S.VALORES
    FROM Totais T
    CROSS JOIN Spark S;

    ;WITH Totais AS
    (
      SELECT
        COUNT(*) AS TOTAL_DESVIOS,
        SUM(CASE WHEN ESPECIALIDADE_ID = 2 THEN 1 ELSE 0 END) AS TOTAL_MECANICA,
        SUM(CASE WHEN ESPECIALIDADE_ID = 1 THEN 1 ELSE 0 END) AS TOTAL_ELETROELETRONICA
      FROM dbo.vPERF_CONTROLE_RISCOS AS R
      INNER JOIN dbo.ENG_UHES AS U
        ON UPPER(LTRIM(RTRIM(U.SIGLA))) = UPPER(LTRIM(RTRIM(R.UHE)))
      WHERE R.STATUS = 'em aberto'
        AND R.CRITICIDADE = 1
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
    ),
    RiscosPorUHE AS
    (
      SELECT
        UHE,
        CONVERT(decimal(10, 2), 100.0 * SUM(CASE WHEN STATUS_ID = 1 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)) AS PERCENTUAL
      FROM dbo.vPERF_CONTROLE_RISCOS AS R
      INNER JOIN dbo.ENG_UHES AS U
        ON UPPER(LTRIM(RTRIM(U.SIGLA))) = UPPER(LTRIM(RTRIM(R.UHE)))
      WHERE R.CRITICIDADE = 1
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
      GROUP BY R.UHE
    ),
    Spark AS
    (
      SELECT STUFF((
        SELECT ',' + CONVERT(varchar(30), R.PERCENTUAL)
        FROM RiscosPorUHE R
        ORDER BY R.UHE
        FOR XML PATH(''), TYPE
      ).value('.', 'varchar(max)'), 1, 1, '') AS VALORES
    )
    INSERT INTO @Kpis
    SELECT
      5,
      N'GESTÃO DE RISCOS (DESVIOS)',
      CONVERT(nvarchar(20), T.TOTAL_DESVIOS),
      CONCAT(N'Eletroeletrônica » ', ISNULL(T.TOTAL_ELETROELETRONICA, 0)),
      NULL,
      CONCAT(N'Mecânica » ', ISNULL(T.TOTAL_MECANICA, 0)),
      'green',
      0,
      'bar',
      S.VALORES
    FROM Totais T
    CROSS JOIN Spark S;

    SELECT
      sortOrder,
      label,
      value,
      note,
      variation,
      suffix,
      tone,
      featured,
      sparkType,
      sparkList
    FROM @Kpis
    ORDER BY sortOrder
    OPTION (MAXRECURSION 100);
  `;

function mapExecutiveKpis(rows) {
  return rows.map((row) => ({
    label: row.label,
    value: row.value,
    note: row.note,
    variation: row.variation,
    suffix: row.suffix,
    tone: row.tone || 'neutral',
    featured: Boolean(row.featured),
    sparkType: row.sparkType || null,
    spark: parseSparkList(row.sparkList)
  }));
}


/** Mantém a API de consulta individual para consumidores existentes. */
async function listExecutiveKpis(complexName = null) {
  const pool = await getPool();
  const officialKpi = loadOfficialKpiService();
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const [result, annualRows, official] = await Promise.all([
    pool.request()
      .input('complexName', sql.NVarChar(255), complexName || null)
      .query(EXECUTIVE_KPIS_SQL),
    officialKpi ? getCachedAnnualRows().catch(() => null) : Promise.resolve(null),
    officialKpi ? officialKpi.getOfficialMonthlyKpis({ referenceYear: currentYear }).catch(() => null) : Promise.resolve(null)
  ]);
  const kpis = mapExecutiveKpis(result.recordset);

  if (official && officialKpi && Array.isArray(annualRows) && annualRows.length) {
    const alignedRows = applyOfficialAnnualRows(annualRows, official, officialKpi);
    const annual = mapAnnualAvailability(alignedRows, complexName);
    const dispKpi = kpis.find((item) => item.featured || String(item.label || '').startsWith('DISPONIBILIDADE DEZ/'));
    const decId = annual.history?.values?.[11];
    const goal120 = annual.history?.goals?.goal120;
    if (dispKpi && decId !== null && decId !== undefined && Number.isFinite(decId)) {
      dispKpi.value = `${formatSummaryNumber(decId, 2)}%`;
      if (goal120 !== null && goal120 !== undefined && Number.isFinite(goal120)) {
        const diff = decId - goal120;
        dispKpi.note = `Meta: ${formatSummaryNumber(goal120, 2)}%`;
        dispKpi.variation = `${diff >= 0 ? '▲' : '▼'} ${formatSummaryNumber(diff, 2)} p.p.`;
        dispKpi.tone = diff >= 0 ? 'green' : 'red';
      }
      const scopedPlants = alignedRows
        .filter((row) => !isCtgRow(row) && Number(row.id) > 0 && (!complexName || row.complexName === complexName))
        .map((row) => ({ id: Number(row.id), weight: effectiveOnsWeight(row) }));
      const sparkMonths = [];
      for (let offset = -12; offset <= 0; offset += 1) {
        const d = new Date(Date.UTC(currentYear, currentMonth - 1 + offset, 1));
        const ym = officialKpi.formatYm(d.getUTCFullYear(), d.getUTCMonth() + 1);
        const val = officialKpi.computeOfficialWeightedMetric(official, scopedPlants, ym, 'id_verificado');
        if (val !== null) sparkMonths.push(Number((val * 100).toFixed(2)));
      }
      if (sparkMonths.length) {
        dispKpi.spark = sparkMonths;
      }
    }
  }

  return kpis;
}

const ANNUAL_PROJECTION_SQL = `
    SELECT
      D.ORDEM AS sortOrder,
      D.UHE_ID AS id,
      D.UHE AS name,
      D.UHE_SIGLA AS acronym,
      D.ANO AS year,
      D.ID_JAN AS januaryIndex,
      D.ID_FEV AS februaryIndex,
      D.ID_MAR AS marchIndex,
      D.ID_ABR AS aprilIndex,
      D.ID_MAI AS mayIndex,
      D.ID_JUN AS juneIndex,
      D.ID_JUL AS julyIndex,
      D.ID_AGO AS augustIndex,
      D.ID_SET AS septemberIndex,
      D.ID_OUT AS octoberIndex,
      D.ID_NOV AS novemberIndex,
      D.ID_DEZ AS decemberIndex,
      D.[ID GOAL 80%] AS goal80,
      D.[ID GOAL 100%] AS goal100,
      D.[ID GOAL 120%] AS goal120,
      D.FID_JAN AS januaryFid,
      D.FID_FEV AS februaryFid,
      D.FID_MAR AS marchFid,
      D.FID_ABR AS aprilFid,
      D.FID_MAI AS mayFid,
      D.FID_JUN AS juneFid,
      D.FID_JUL AS julyFid,
      D.FID_AGO AS augustFid,
      D.FID_SET AS septemberFid,
      D.FID_OUT AS octoberFid,
      D.FID_NOV AS novemberFid,
      D.FID_DEZ AS decemberFid,
      D.[FID GOAL 80%] AS fidGoal80,
      D.[FID GOAL 100%] AS fidGoal100,
      D.[FID GOAL 120%] AS fidGoal120,
      LTRIM(RTRIM(U.POLO_NOME)) AS complexName,
      COALESCE(U.POTENCIA_ONS, U.POTENCIA, 0) AS weight,
      CAST(U.POTENCIA_ONS AS float) AS onsWeight
    FROM dbo.vPERF_KPI_PARAMETROS_ANUAL AS D
    LEFT JOIN dbo.ENG_UHES AS U
      ON U.UP_COD = D.UHE_ID
    WHERE D.ANO = YEAR(GETDATE())
    ORDER BY
      CASE WHEN D.UHE_ID = 0 OR UPPER(LTRIM(RTRIM(D.UHE_SIGLA))) = 'CTG' THEN 1 ELSE 0 END,
      D.ORDEM,
      D.UHE
  `;

function mapAnnualAvailability(rows, complexName = null) {
  const isCtg = (row) => Number(row.id) === 0
    || String(row.acronym || '').trim().toUpperCase() === 'CTG';
  const availabilityRows = rows.filter((row) => nullableNumber(row.decemberIndex) !== null);
  const allItems = availabilityRows.map((row) => ({
    order: Number(row.sortOrder) || 0,
    id: Number(row.id),
    name: row.name,
    acronym: row.acronym,
    complexName: row.complexName,
    weight: nullableNumber(row.weight) || 0,
    value: toPercentage(row.decemberIndex),
    goals: {
      goal80: toPercentage(row.goal80),
      goal100: toPercentage(row.goal100),
      goal120: toPercentage(row.goal120)
    },
    isCtg: isCtg(row)
  }));
  const items = complexName
    ? allItems.filter((item) => item.isCtg || item.complexName === complexName)
    : allItems;

  const year = rows[0]?.year || new Date().getFullYear();
  const monthFields = [
    ['jan', 'januaryIndex'], ['fev', 'februaryIndex'], ['mar', 'marchIndex'],
    ['abr', 'aprilIndex'], ['mai', 'mayIndex'], ['jun', 'juneIndex'],
    ['jul', 'julyIndex'], ['ago', 'augustIndex'], ['set', 'septemberIndex'],
    ['out', 'octoberIndex'], ['nov', 'novemberIndex'], ['dez', 'decemberIndex']
  ];
  const plantRows = rows.filter((row) => !isCtg(row)
    && nullableNumber(row.id) > 0
    && (!complexName || row.complexName === complexName));
  const buildHistory = (aggregateRows, fields, goalFields, normalize) => {
    const ctgRow = aggregateRows.find(isCtg);
    const selectedRows = complexName
      ? aggregateRows.filter((row) => !isCtg(row) && row.complexName === complexName)
      : [];
    const weightedValue = (field) => {
      const usableRows = selectedRows.filter((row) => nullableNumber(row[field]) !== null && nullableNumber(row.weight) > 0);
      const totalWeight = usableRows.reduce((sum, row) => sum + Number(row.weight), 0);
      if (!totalWeight) return null;
      return normalize(usableRows.reduce((sum, row) => sum + Number(row[field]) * Number(row.weight), 0) / totalWeight);
    };
    const goalsFor = (row) => Object.fromEntries(goalFields.map(([key, field]) => [key, normalize(row?.[field])]));
    const valuesFor = (row) => fields.map(([, field]) => normalize(row?.[field]));
    const ctgGoals = goalsFor(ctgRow);
    const ctgValues = valuesFor(ctgRow);
    return {
      year,
      label: complexName || 'CTG',
      months: fields.map(([month]) => `${month}/${String(year).slice(-2)}`),
      values: complexName
        ? fields.map(([, field]) => weightedValue(field))
        : ctgValues,
      goals: complexName
        ? Object.fromEntries(goalFields.map(([key, field]) => [key, weightedValue(field)]))
        : ctgGoals,
      ctgValues,
      ctgGoals,
      plants: plantRows.map((row) => ({
        id: Number(row.id),
        name: row.name || row.acronym,
        acronym: row.acronym,
        values: valuesFor(row),
        goals: goalsFor(row)
      }))
    };
  };
  const goalFields = ['goal80', 'goal100', 'goal120'].map((field) => [field, field]);

  return {
    year,
    items,
    history: buildHistory(availabilityRows, monthFields, goalFields, toPercentage),
    fidHistory: buildHistory(
      rows,
      monthFields.map(([month, field]) => [month, field.replace('Index', 'Fid')]),
      goalFields.map(([key]) => [key, `fid${key[0].toUpperCase()}${key.slice(1)}`]),
      nullableNumber
    )
  };
}


async function listCurrentYearAvailabilityProjection(complexName = null) {
  const officialKpi = loadOfficialKpiService();
  const rows = await getCachedAnnualRows();
  const year = Number(rows[0]?.year) || new Date().getFullYear();
  const official = officialKpi
    ? await officialKpi.getOfficialMonthlyKpis({ referenceYear: year }).catch(() => null)
    : null;
  const alignedRows = applyOfficialAnnualRows(rows, official, officialKpi);
  return mapAnnualAvailability(alignedRows, complexName);
}

const ANNUAL_TEIFA_TEIP_SQL = `
  SELECT
    P.ANO AS year,
    P.MES AS month,
    P.UHE_ID AS plantId,
    LTRIM(RTRIM(U.SIGLA)) AS acronym,
    COALESCE(U.NOME_CURTO, U.NOME, U.SIGLA) AS name,
    U.ORDEM AS sortOrder,
    P.TEIFA AS teifa,
    P.TEIP AS teip,
    LTRIM(RTRIM(U.POLO_NOME)) AS complexName,
    COALESCE(U.POTENCIA_ONS, U.POTENCIA, 0) AS weight
  FROM dbo.PERF_KPI_PARAMETROS AS P
  INNER JOIN dbo.ENG_UHES AS U
    ON U.UP_COD = P.UHE_ID
   AND U.ATIVO = 1
  WHERE P.ANO = YEAR(GETDATE())
    AND P.MES BETWEEN 1 AND 12
  ORDER BY P.MES, U.ORDEM, U.UP_COD
`;

function toRatePercentage(value) {
  const number = nullableNumber(value);
  if (number === null) return null;
  return Math.abs(number) <= 1 ? number * 100 : number;
}

function mapTeifaTeipHistory(rows, complexName = null) {
  const year = rows[0]?.year || new Date().getFullYear();
  const shortYear = String(year).slice(-2);
  const monthNames = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const months = monthNames.map((m) => `${m}/${shortYear}`);

  const weightedMonth = (sourceRows, monthNumber, field) => {
    const usable = sourceRows.filter(
      (row) => Number(row.month) === monthNumber && nullableNumber(row[field]) !== null && Number(row.weight) > 0
    );
    const totalWeight = usable.reduce((sum, row) => sum + Number(row.weight), 0);
    if (!totalWeight) return null;
    const weighted = usable.reduce((sum, row) => sum + Number(row[field]) * Number(row.weight), 0) / totalWeight;
    return Number(toRatePercentage(weighted).toFixed(4));
  };

  const ctgTeifa = monthNames.map((_, idx) => weightedMonth(rows, idx + 1, 'teifa'));
  const ctgTeip = monthNames.map((_, idx) => weightedMonth(rows, idx + 1, 'teip'));
  const scopedRows = complexName
    ? rows.filter((row) => String(row.complexName || '').trim() === complexName)
    : rows;

  const plantMap = new Map();
  for (const row of scopedRows) {
    const plantId = Number(row.plantId);
    if (!Number.isFinite(plantId) || plantId <= 0) continue;
    let entry = plantMap.get(plantId);
    if (!entry) {
      entry = {
        id: plantId,
        acronym: String(row.acronym || row.name || '').trim().toUpperCase(),
        name: String(row.name || row.acronym || '').trim(),
        order: Number(row.sortOrder) || 0,
        teifa: Array(12).fill(null),
        teip: Array(12).fill(null)
      };
      plantMap.set(plantId, entry);
    }
    const monthIndex = Number(row.month) - 1;
    if (monthIndex >= 0 && monthIndex < 12) {
      const teifaPct = toRatePercentage(row.teifa);
      const teipPct = toRatePercentage(row.teip);
      if (teifaPct !== null) entry.teifa[monthIndex] = Number(teifaPct.toFixed(4));
      if (teipPct !== null) entry.teip[monthIndex] = Number(teipPct.toFixed(4));
    }
  }

  const plants = [...plantMap.values()]
    .sort((a, b) => a.order - b.order || a.acronym.localeCompare(b.acronym))
    .map(({ id, acronym, name, teifa, teip }) => ({ id, acronym, name, teifa, teip }));

  return {
    year,
    label: complexName || 'CTG',
    months,
    teifa: complexName ? monthNames.map((_, idx) => weightedMonth(scopedRows, idx + 1, 'teifa')) : ctgTeifa,
    teip: complexName ? monthNames.map((_, idx) => weightedMonth(scopedRows, idx + 1, 'teip')) : ctgTeip,
    ctgTeifa,
    ctgTeip,
    plants
  };
}

async function listCurrentYearTeifaTeipHistory(complexName = null) {
  const pool = await getPool();
  const { executiveCache } = require('../services/readCache');
  const officialKpi = loadOfficialKpiService();
  const rows = await executiveCache.get('performance:annual-teifa-teip-rows', async () => {
    const result = await pool.request().query(ANNUAL_TEIFA_TEIP_SQL);
    return result.recordset;
  });
  const year = Number(rows[0]?.year) || new Date().getFullYear();
  const official = officialKpi
    ? await officialKpi.getOfficialMonthlyKpis({ referenceYear: year }).catch(() => null)
    : null;
  const alignedRows = applyOfficialTeifaTeipRows(rows, official, officialKpi);
  return mapTeifaTeipHistory(alignedRows, complexName);
}

/** Reutiliza leituras entre filtros, sem serializar as consultas originais. */
async function getExecutiveKpiData(complexName = null) {
  const { executiveCache } = require('../services/readCache');
  const kpisFor = complex => executiveCache.get(
    'performance:kpis:' + JSON.stringify(complex || null),
    () => listExecutiveKpis(complex)
  );
  const [kpis, ctgKpis, annualAvailability, teifaTeipHistory] = await Promise.all([
    kpisFor(complexName),
    complexName ? kpisFor(null) : Promise.resolve(null),
    listCurrentYearAvailabilityProjection(complexName),
    listCurrentYearTeifaTeipHistory(complexName)
  ]);
  return { kpis, ctgKpis, annualAvailability, teifaTeipHistory };
}

/** Retorna as paradas forçadas e metas por UHE, incluindo o total da CTG Brasil. */
async function listForcedOutageHistory(complexName = null) {
  const pool = await getPool();
  const result = await pool.request().query(`
    DECLARE @Hoje date = CONVERT(date, SYSDATETIME());
    DECLARE @Ano int = YEAR(@Hoje);
    DECLARE @InicioAno date = DATEFROMPARTS(@Ano, 1, 1);
    DECLARE @InicioAnoAnterior date = DATEADD(YEAR, -1, @InicioAno);
    DECLARE @InicioProximoAno date = DATEADD(YEAR, 1, @InicioAno);

    -- Limite exclusivo correspondente ao dia atual no ano anterior.
    DECLARE @FimReferencia date = DATEADD(DAY, 1, DATEADD(YEAR, -1, @Hoje));

    ;WITH FO AS
    (
      SELECT
        ATV.UHE_ID,
        SUM(
          CASE
            WHEN PFO.DATA_INICIO >= @InicioAno
             AND PFO.DATA_INICIO < @InicioProximoAno
            THEN 1 ELSE 0
          END
        ) AS FO_ATUAL,
        SUM(
          CASE
            WHEN PFO.DATA_INICIO >= @InicioAnoAnterior
             AND PFO.DATA_INICIO < @InicioAno
            THEN 1 ELSE 0
          END
        ) AS FO_ANTERIOR,
        SUM(
          CASE
            WHEN PFO.DATA_INICIO >= @InicioAnoAnterior
             AND PFO.DATA_INICIO < @FimReferencia
            THEN 1 ELSE 0
          END
        ) AS FO_REFERENCIA
      FROM dbo.PERF_DESLIG_FORCADO AS PFO
      INNER JOIN dbo.ENG_ATIVOS_UHE AS ATV
        ON ATV.ATIVO_UHE_ID = PFO.ATIVO_UHE_ID
      WHERE PFO.CONTABILIZADO_CTG = 1
        AND PFO.DATA_INICIO >= @InicioAnoAnterior
        AND PFO.DATA_INICIO < @InicioProximoAno
      GROUP BY ATV.UHE_ID
    ),
    PorUhe AS
    (
      SELECT
        UH.SIGLA AS uhe,
        MT.ANO AS [year],
        ISNULL(FO.FO_ATUAL, 0) AS foAtual,
        ISNULL(FO.FO_ANTERIOR, 0) AS foAnterior,
        ISNULL(FO.FO_REFERENCIA, 0) AS referenciaAnterior,
        ISNULL(MT.[GOAL 80%], 0) AS meta80,
        ISNULL(MT.[GOAL 100%], 0) AS meta100,
        ISNULL(MT.[GOAL 120%], 0) AS meta120,
        LTRIM(RTRIM(UH.POLO_NOME)) AS complexName
      FROM dbo.PERF_METAS_CTG AS MT
      INNER JOIN dbo.ENG_UHES AS UH
        ON UH.UP_COD = MT.UHE_ID
      LEFT JOIN FO
        ON FO.UHE_ID = MT.UHE_ID
      WHERE MT.ANO = @Ano
        AND UPPER(LTRIM(RTRIM(UH.SIGLA))) NOT IN ('CTG', 'CTG BRASIL')
    )
    SELECT
      Dados.uhe,
      Dados.[year],
      Dados.foAtual,
      Dados.foAnterior,
      Dados.referenciaAnterior,
      Dados.meta80,
      Dados.meta100,
      Dados.meta120,
      Dados.complexName
    FROM
    (
      SELECT
        uhe,
        [year],
        foAtual,
        foAnterior,
        referenciaAnterior,
        meta80,
        meta100,
        meta120,
        complexName,
        0 AS ordem
      FROM PorUhe

      UNION ALL

      SELECT
        N'CTG Brasil',
        @Ano,
        ISNULL(SUM(foAtual), 0),
        ISNULL(SUM(foAnterior), 0),
        ISNULL(SUM(referenciaAnterior), 0),
        ISNULL(SUM(meta80), 0),
        ISNULL(SUM(meta100), 0),
        ISNULL(SUM(meta120), 0),
        NULL,
        1
      FROM PorUhe
    ) AS Dados
    ORDER BY Dados.ordem, Dados.uhe;
  `);

  const rows = result.recordset.map((row) => ({
    uhe: String(row.uhe || '').trim(),
    complexName: row.complexName,
    year: Number(row.year),
    foAtual: Number(row.foAtual) || 0,
    foAnterior: Number(row.foAnterior) || 0,
    referenciaAnterior: Number(row.referenciaAnterior) || 0,
    meta80: Number(row.meta80) || 0,
    meta100: Number(row.meta100) || 0,
    meta120: Number(row.meta120) || 0
  }));
  return complexName
    ? rows.filter((row) => row.complexName === complexName || ['CTG', 'CTG BRASIL'].includes(row.uhe.toUpperCase()))
    : rows;
}

/** Converte um nome de usina em um identificador seguro para a URL de detalhe. */
function toSlug(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

/** Converte valores do driver SQL em números finitos, preservando null. */
function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Formata números do resumo com a convenção brasileira. */
function formatSummaryNumber(value, fractionDigits = 2) {
  const number = nullableNumber(value);
  if (number === null) return 'NA';
  return number.toLocaleString('pt-BR', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  });
}

/** Compara o valor atual com o período equivalente do ano anterior. */
function formatSummaryVariation(currentValue, previousValue, options = {}) {
  const current = nullableNumber(currentValue);
  const previous = nullableNumber(previousValue);
  if (current === null || previous === null) return { variation: '—', tone: 'neutral' };

  const difference = current - previous;
  if (difference === 0) return { variation: '→ 0,00' + (options.points ? ' p.p.' : '%'), tone: 'neutral' };

  const variation = options.points
    ? difference
    : previous === 0
      ? null
      : (difference * 100) / Math.abs(previous);
  if (variation === null) return { variation: '—', tone: 'neutral' };

  const increased = difference > 0;
  const isGood = options.lowerIsBetter ? !increased : increased;
  return {
    variation: `${increased ? '▲' : '▼'} ${formatSummaryNumber(variation, 2)}${options.points ? ' p.p.' : '%'}`,
    tone: isGood ? (increased ? 'up' : 'down-good') : (increased ? 'up-bad' : 'down-bad')
  };
}

/** Retorna o resumo consolidado do ano atual e sua comparação equivalente. */
async function listPeriodSummary(complexName = null) {
  const pool = await getPool();
  const result = await pool.request()
    .input('complexName', sql.NVarChar(255), complexName || null)
    .query(`
    DECLARE @Agora              DATETIME2(7) = SYSDATETIME();
    DECLARE @AnoAtual           INT          = YEAR(@Agora);
    DECLARE @AnoAnterior        INT          = YEAR(@Agora) - 1;
    DECLARE @MesAtual           INT          = MONTH(@Agora);

    DECLARE @InicioAtual        DATETIME2(7) =
      DATETIME2FROMPARTS(@AnoAtual, 1, 1, 0, 0, 0, 0, 7);

    DECLARE @InicioAnterior     DATETIME2(7) =
      DATETIME2FROMPARTS(@AnoAnterior, 1, 1, 0, 0, 0, 0, 7);

    DECLARE @LimiteAnterior     DATETIME2(7) =
      DATEADD(YEAR, -1, @Agora);

    ;WITH DISPONIBILIDADE AS
    (
      SELECT
        DISPONIBILIDADE_ATUAL =
          100.0 *
          SUM(CASE WHEN P.ANO = @AnoAtual THEN P.IDV * U.POTENCIA_ONS END) /
          NULLIF(SUM(CASE WHEN P.ANO = @AnoAtual THEN U.POTENCIA_ONS END), 0),

        DISPONIBILIDADE_ANTERIOR =
          100.0 *
          SUM(CASE WHEN P.ANO = @AnoAnterior THEN P.IDV * U.POTENCIA_ONS END) /
          NULLIF(SUM(CASE WHEN P.ANO = @AnoAnterior THEN U.POTENCIA_ONS END), 0)
      FROM dbo.PERF_KPI_PARAMETROS AS P
      INNER JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = P.UHE_ID
      WHERE P.MES = @MesAtual
        AND P.ANO BETWEEN @AnoAnterior AND @AnoAtual
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
    ),
    SAGER AS
    (
      SELECT
        NUMERO_FALHAS_ATUAL =
          SUM(CASE
            WHEN SG.INICIO >= @InicioAtual
             AND SG.TERMINO <= @Agora
             AND SG.HDF > 0
            THEN 1 ELSE 0
          END),

        NUMERO_FALHAS_ANTERIOR =
          SUM(CASE
            WHEN SG.INICIO >= @InicioAnterior
             AND SG.TERMINO <= @LimiteAnterior
             AND SG.HDF > 0
            THEN 1 ELSE 0
          END),

        HORAS_INDISPONIBILIDADE_ATUAL =
          SUM(CASE
            WHEN SG.INICIO >= @InicioAtual
             AND SG.TERMINO <= @Agora
            THEN SG.HDF ELSE 0
          END),

        HORAS_INDISPONIBILIDADE_ANTERIOR =
          SUM(CASE
            WHEN SG.INICIO >= @InicioAnterior
             AND SG.TERMINO <= @LimiteAnterior
            THEN SG.HDF ELSE 0
          END),

        TEMPO_OPERACAO_ATUAL =
          SUM(CASE
            WHEN SG.INICIO >= @InicioAtual
             AND SG.TERMINO <= @Agora
             AND SG.ESTADO = 'LIG'
            THEN DATEDIFF_BIG(SECOND, SG.INICIO, SG.TERMINO) / 3600.0 ELSE 0
          END),

        TEMPO_OPERACAO_ANTERIOR =
          SUM(CASE
            WHEN SG.INICIO >= @InicioAnterior
             AND SG.TERMINO <= @LimiteAnterior
             AND SG.ESTADO = 'LIG'
            THEN DATEDIFF_BIG(SECOND, SG.INICIO, SG.TERMINO) / 3600.0 ELSE 0
          END)
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS SG
      INNER JOIN dbo.ENG_ATIVOS_UHE AS ATV
        ON ATV.ATIVO_UHE_ID = SG.UG_ID
      INNER JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = ATV.UHE_ID
      WHERE
        (
          (SG.INICIO >= @InicioAnterior AND SG.TERMINO <= @LimiteAnterior)
          OR
          (SG.INICIO >= @InicioAtual AND SG.TERMINO <= @Agora)
        )
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
    ),
    MANUTENCOES_BASE AS
    (
      SELECT
        PM.INICIO,
        PM.TERMINO,
        STATUS_NORMALIZADO = UPPER(LTRIM(RTRIM(PM.STATUS)))
      FROM dbo.vPLAN_MANUTENCAO_UGS AS PM
      INNER JOIN dbo.ENG_UHES AS U
        ON U.UP_COD = PM.UHE_ID
      WHERE PM.PLANO = 'sim'
        AND PM.TIPO_ID IN (2, 3, 4, 5, 6, 7)
        AND UPPER(LTRIM(RTRIM(ISNULL(PM.STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND PM.INICIO >= @InicioAnterior
        AND PM.INICIO <= @Agora
        AND (@complexName IS NULL OR LTRIM(RTRIM(U.POLO_NOME)) = @complexName)
    ),
    MANUTENCOES AS
    (
      SELECT
        MANUTENCAO_EXECUTADAS_ANTERIOR =
          SUM(CASE
            WHEN PM.INICIO >= @InicioAnterior
             AND PM.TERMINO <= @LimiteAnterior
             AND PM.STATUS_NORMALIZADO = 'EXECUTADO'
            THEN 1 ELSE 0
          END),

        MANUTENCAO_EXECUTADAS_ATUAL =
          SUM(CASE
            WHEN PM.INICIO >= @InicioAtual
             AND
               (
                 (PM.STATUS_NORMALIZADO = 'EXECUTADO' AND PM.TERMINO <= @Agora)
                 OR
                 (PM.STATUS_NORMALIZADO <> 'EXECUTADO' AND @Agora BETWEEN PM.INICIO AND PM.TERMINO)
               )
            THEN 1 ELSE 0
          END)
      FROM MANUTENCOES_BASE AS PM
    )
    SELECT
      CONVERT(VARCHAR(10), @InicioAnterior, 103) + ' a ' +
        CONVERT(VARCHAR(10), @LimiteAnterior, 103) AS Periodo_Anterior,
      CONVERT(VARCHAR(10), @InicioAtual, 103) + ' a ' +
        CONVERT(VARCHAR(10), @Agora, 103) AS Periodo_Atual,
      S.NUMERO_FALHAS_ATUAL,
      S.NUMERO_FALHAS_ANTERIOR,
      D.DISPONIBILIDADE_ATUAL,
      D.DISPONIBILIDADE_ANTERIOR,
      S.HORAS_INDISPONIBILIDADE_ATUAL,
      S.HORAS_INDISPONIBILIDADE_ANTERIOR,
      MTBF_ATUAL = S.TEMPO_OPERACAO_ATUAL / NULLIF(S.NUMERO_FALHAS_ATUAL, 0),
      MTTR_ATUAL = S.HORAS_INDISPONIBILIDADE_ATUAL / NULLIF(S.NUMERO_FALHAS_ATUAL, 0),
      MTBF_ANTERIOR = S.TEMPO_OPERACAO_ANTERIOR / NULLIF(S.NUMERO_FALHAS_ANTERIOR, 0),
      MTTR_ANTERIOR = S.HORAS_INDISPONIBILIDADE_ANTERIOR / NULLIF(S.NUMERO_FALHAS_ANTERIOR, 0),
      M.MANUTENCAO_EXECUTADAS_ATUAL,
      M.MANUTENCAO_EXECUTADAS_ANTERIOR
    FROM SAGER AS S
    CROSS JOIN DISPONIBILIDADE AS D
    CROSS JOIN MANUTENCOES AS M;
  `);

  const row = result.recordset[0] || {};
  let disponibilidadeAtual = row.DISPONIBILIDADE_ATUAL;
  let disponibilidadeAnterior = row.DISPONIBILIDADE_ANTERIOR;

  const officialKpi = loadOfficialKpiService();
  if (officialKpi) {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1;
    const [annualRows, official] = await Promise.all([
      getCachedAnnualRows().catch(() => null),
      officialKpi.getOfficialMonthlyKpis({ referenceYear: currentYear }).catch(() => null)
    ]);
    if (official && Array.isArray(annualRows) && annualRows.length) {
      const scopedPlants = annualRows
        .filter((r) => !isCtgRow(r) && Number(r.id) > 0 && (!complexName || r.complexName === complexName))
        .map((r) => ({ id: Number(r.id), weight: effectiveOnsWeight(r) }));
      const curOfficial = officialKpi.computeOfficialWeightedMetric(
        official, scopedPlants, officialKpi.formatYm(currentYear, currentMonth), 'id_verificado'
      );
      const prevOfficial = officialKpi.computeOfficialWeightedMetric(
        official, scopedPlants, officialKpi.formatYm(currentYear - 1, currentMonth), 'id_verificado'
      );
      if (curOfficial !== null) disponibilidadeAtual = curOfficial * 100;
      if (prevOfficial !== null) disponibilidadeAnterior = prevOfficial * 100;
    }
  }

  const definitions = [
    { indicator: 'Disponibilidade Global (%)', current: disponibilidadeAtual, previous: disponibilidadeAnterior, digits: 2, suffix: '%', points: true },
    { indicator: 'Paradas Forçadas (Nº)', current: row.NUMERO_FALHAS_ATUAL, previous: row.NUMERO_FALHAS_ANTERIOR, digits: 0, lowerIsBetter: true },
    { indicator: 'Horas de Indisponibilidade (h)', current: row.HORAS_INDISPONIBILIDADE_ATUAL, previous: row.HORAS_INDISPONIBILIDADE_ANTERIOR, digits: 2, lowerIsBetter: true },
    { indicator: 'MTBF (h)', current: row.MTBF_ATUAL, previous: row.MTBF_ANTERIOR, digits: 2 },
    { indicator: 'MTTR (h)', current: row.MTTR_ATUAL, previous: row.MTTR_ANTERIOR, digits: 2, lowerIsBetter: true },
    { indicator: 'Manutenções Executadas', current: row.MANUTENCAO_EXECUTADAS_ATUAL, previous: row.MANUTENCAO_EXECUTADAS_ANTERIOR, digits: 0 }
  ];

  return {
    periodCurrent: row.Periodo_Atual || '',
    periodPrevious: row.Periodo_Anterior || '',
    items: definitions.map((item) => ({
      indicator: item.indicator,
      value: `${formatSummaryNumber(item.current, item.digits)}${item.suffix || ''}`,
      ...formatSummaryVariation(item.current, item.previous, item)
    }))
  };
}

/** Retorna os indicadores da tabela Desempenho por Usina. */
async function listPlantPerformance(complexName = null) {
  const pool = await getPool();
  const result = await pool.request()
    .input('complexName', sql.NVarChar(255), complexName || null)
    .query(`
    WITH UHES AS (
      SELECT
        UH.UP_COD AS UHE_ID,
        UH.PREFIXO AS TIPO,
        UH.NOME_CURTO AS UHE,
        UH.POTENCIA AS [POTENCIA INSTALADA]
      FROM dbo.ENG_UHES AS UH
      WHERE UH.ATIVO = 1
        AND (@complexName IS NULL OR LTRIM(RTRIM(UH.POLO_NOME)) = @complexName)
    ),
    UGS AS (
      SELECT
        ATV.UHE_ID,
        UGS.UG_COD AS UG_ID,
        ATV.NOME AS UG
      FROM dbo.ENG_UGS AS UGS
      INNER JOIN dbo.ENG_ATIVOS_UHE AS ATV
        ON ATV.ATIVO_UHE_ID = UGS.UG_COD
      INNER JOIN UHES AS H ON H.UHE_ID = ATV.UHE_ID
    ),
    ULTIMA_MODERNIZACAO AS (
      SELECT
        ATV.UHE_ID,
        YEAR(MAX(PM.TERMINO)) AS TERMINO
      FROM dbo.PLAN_HORIMETRO_MANUTENCOES AS PM
      INNER JOIN dbo.ENG_ATIVOS_UHE AS ATV
        ON ATV.ATIVO_UHE_ID = PM.ATIVO_UHE_ID
       AND PM.TIPO_COD IN (2, 6)
      GROUP BY ATV.UHE_ID
    ),
    DISP_MES_ATUAL AS (
      SELECT
        KPI.UHE_ID,
        KPI.IDV * 100 AS DISP
      FROM dbo.PERF_KPI_PARAMETROS AS KPI
      WHERE KPI.ANO = YEAR(SYSDATETIME())
        AND KPI.MES = MONTH(SYSDATETIME())
    ),
    MANUTENCOES AS (
      SELECT
        UHE_ID,
        COUNT(*) AS PROGRAMADAS,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(STATUS))) = 'EXECUTADO' THEN 1 ELSE 0 END) AS EXECUTADAS,
        SUM(
          CASE
            WHEN UPPER(LTRIM(RTRIM(STATUS))) != 'EXECUTADO'
             AND CAST(SYSDATETIME() AS date) BETWEEN INICIO AND TERMINO
            THEN 1 ELSE 0
          END
        ) AS EXECUTANDO
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE ANO = YEAR(SYSDATETIME())
        AND PLANO = 'sim'
        AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND TIPO_ID IN (2, 3, 4, 5, 6, 7)
      GROUP BY UHE_ID
    ),
    FO_TEMPOS AS (
      SELECT
        SG.UG_ID,
        ISNULL(
          SUM(
            CASE
              WHEN SG.ESTADO = 'LIG'
              THEN CAST(DATEDIFF(SECOND, SG.INICIO, SG.TERMINO) / 3600.0 AS decimal(10, 2))
            END
          ),
          0
        ) AS TEMPO_OPERACAO,
        SUM(SG.HDF) AS TEMPO_FALHA,
        SUM(CASE WHEN SG.HDF > 0 THEN 1 ELSE 0 END) AS NUMERO_FALHAS
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS SG
      WHERE EXISTS (SELECT 1 FROM UGS AS Selected WHERE Selected.UG_ID = SG.UG_ID)
      GROUP BY SG.UG_ID
    ),
    FORCED_OUTAGES AS (
      SELECT
        U.UHE_ID,
        SUM(T.NUMERO_FALHAS) AS [NUMERO FALHAS],
        SUM(T.TEMPO_FALHA) AS [TEMPO FALHA],
        SUM(T.TEMPO_OPERACAO) AS [TEMPO OPERACAO],
        SUM(T.TEMPO_FALHA) / NULLIF(SUM(T.NUMERO_FALHAS), 0) AS MTTR,
        SUM(T.TEMPO_OPERACAO) / NULLIF(SUM(T.NUMERO_FALHAS), 0) AS MTBF
      FROM UGS AS U
      LEFT JOIN FO_TEMPOS AS T ON T.UG_ID = U.UG_ID
      GROUP BY U.UHE_ID
    )
    SELECT
      UH.UHE_ID AS id,
      UH.TIPO AS type,
      UH.UHE AS name,
      UH.[POTENCIA INSTALADA] AS installedPower,
      UM.TERMINO AS lastModernization,
      DP.DISP AS availability,
      ISNULL(FO.[NUMERO FALHAS], 0) AS occurrences,
      ISNULL(FO.[TEMPO FALHA], 0) AS outageHours,
      MN.PROGRAMADAS AS scheduledMaintenances,
      CASE
        WHEN MN.UHE_ID IS NULL THEN NULL
        ELSE ISNULL(MN.EXECUTADAS, 0) + ISNULL(MN.EXECUTANDO, 0)
      END AS executedMaintenances,
      FO.MTBF AS mtbf,
      FO.MTTR AS mttr
    FROM UHES AS UH
    LEFT JOIN DISP_MES_ATUAL AS DP ON DP.UHE_ID = UH.UHE_ID
    LEFT JOIN ULTIMA_MODERNIZACAO AS UM ON UM.UHE_ID = UH.UHE_ID
    LEFT JOIN FORCED_OUTAGES AS FO ON FO.UHE_ID = UH.UHE_ID
    LEFT JOIN MANUTENCOES AS MN ON MN.UHE_ID = UH.UHE_ID
    ORDER BY CASE WHEN DP.DISP IS NULL THEN 1 ELSE 0 END, DP.DISP DESC, UH.UHE;
  `);

  const officialKpi = loadOfficialKpiService();
  const now = new Date();
  const currentYm = officialKpi ? officialKpi.formatYm(now.getFullYear(), now.getMonth() + 1) : null;
  const official = officialKpi
    ? await officialKpi.getOfficialMonthlyKpis({ referenceYear: now.getFullYear() }).catch(() => null)
    : null;

  const items = result.recordset.map((row) => {
    const metric = official && currentYm ? officialKpi.getOfficialPlantMetric(official, row.id, currentYm) : null;
    const availability = metric && metric.id_verificado !== null && metric.id_verificado !== undefined
      ? metric.id_verificado * 100
      : nullableNumber(row.availability);
    return {
      id: row.id,
      slug: toSlug(row.name) || String(row.id),
      name: String(row.name || '').trim(),
      type: row.type === null || row.type === undefined ? null : String(row.type).trim(),
      power: nullableNumber(row.installedPower),
      availability,
      occurrences: nullableNumber(row.occurrences),
      hours: nullableNumber(row.outageHours),
      mtbf: nullableNumber(row.mtbf),
      mttr: nullableNumber(row.mttr),
      manProg: nullableNumber(row.scheduledMaintenances),
      manExec: nullableNumber(row.executedMaintenances),
      modernization: nullableNumber(row.lastModernization)
    };
  });

  items.sort((a, b) => {
    const aNull = a.availability === null ? 1 : 0;
    const bNull = b.availability === null ? 1 : 0;
    if (aNull !== bNull) return aNull - bNull;
    if (a.availability !== b.availability) return (b.availability ?? 0) - (a.availability ?? 0);
    return a.name.localeCompare(b.name, 'pt-BR');
  });

  return items.map((item, index) => ({ ...item, rank: index + 1 }));
}

module.exports = {
  getExecutiveKpiData,
  listCurrentYearAvailabilityProjection,
  listCurrentYearTeifaTeipHistory,
  listExecutiveKpis,
  listForcedOutageHistory,
  listPlantPerformance,
  listPeriodSummary,
  listExecutiveLastUpdate
};
