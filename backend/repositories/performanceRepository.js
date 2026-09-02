const { getPool } = require('../config/database');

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

/** Normaliza os seis KPIs executivos retornados pelas fontes operacionais. */
async function listExecutiveKpis() {
  const pool = await getPool();
  const result = await pool.request().query(`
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
      FROM dbo.PERF_FORCED_OUTAGES
      WHERE CONTABILIZADO_CTG = 1
        AND DATA_INICIO >= @InicioConsulta
        AND DATA_INICIO < @FimConsulta
      GROUP BY DATEFROMPARTS(YEAR(DATA_INICIO), MONTH(DATA_INICIO), 1)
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

    INSERT INTO @Kpis
    SELECT
      1,
      CONCAT(N'DISPONIBILIDADE DEZ/', D.ANO),
      CONCAT(FORMAT(D.ID_DEZ * 100, 'N2', 'pt-BR'), N'%'),
      CONCAT(N'Meta: ', FORMAT(D.[ID GOAL 120%], 'N2', 'pt-BR'), N'%'),
      CASE
        WHEN (D.ID_DEZ * 100) - D.[ID GOAL 120%] >= 0 THEN CONCAT(N'▲ ', FORMAT((D.ID_DEZ * 100) - D.[ID GOAL 120%], 'N2', 'pt-BR'), N' p.p.')
        ELSE CONCAT(N'▼ ', FORMAT((D.ID_DEZ * 100) - D.[ID GOAL 120%], 'N2', 'pt-BR'), N' p.p.')
      END,
      NULL,
      CASE WHEN (D.ID_DEZ * 100) - D.[ID GOAL 120%] >= 0 THEN 'green' ELSE 'red' END,
      1,
      NULL,
      (
        SELECT STUFF((
          SELECT ',' + CONVERT(varchar(30), CAST(M.[ID %] AS decimal(10, 2)))
          FROM dbo.vPERF_KPI_PARAMETROS_MENSAL M
          WHERE DATEFROMPARTS(M.ANO, M.MES, 1) BETWEEN DATEFROMPARTS(YEAR(@Hoje) - 1, MONTH(@Hoje), 1) AND @MesAtual
            AND M.UHE_SIGLA = D.UHE_SIGLA
          ORDER BY M.ANO, M.MES
          FOR XML PATH(''), TYPE
        ).value('.', 'varchar(max)'), 1, 1, '')
      )
    FROM dbo.vPERF_KPI_PARAMETROS_ANUAL D
    WHERE D.ANO = YEAR(@Hoje)
      AND UPPER(LTRIM(RTRIM(D.UHE_SIGLA))) = 'CTG';

    ;WITH Spark AS
    (
      SELECT STUFF((
        SELECT ',' + CONVERT(varchar(30), CONVERT(decimal(10, 2), U.POTENCIA))
        FROM dbo.ENG_UHES U
        WHERE U.ATIVO = 1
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
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE ANO = YEAR(@Hoje)
      GROUP BY MES
    ),
    Totais AS
    (
      SELECT
        COUNT(*) AS PLANEJADAS,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(STATUS))) = 'EXECUTADO' THEN 1 ELSE 0 END) AS EXECUTADAS,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(STATUS))) != 'EXECUTADO' AND @Hoje between INICIO and TERMINO THEN 1 ELSE 0 END) AS EXECUTANDO
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE ANO = YEAR(@Hoje) AND PLANO = 'SIM' AND TIPO_ID IN (2, 3, 4, 5, 6, 7)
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
      FROM Engenharia.dbo.vPERF_CONTROLE_RISCOS
      WHERE STATUS = 'em aberto'
        AND CRITICIDADE = 1
    ),
    RiscosPorUHE AS
    (
      SELECT
        UHE,
        CONVERT(decimal(10, 2), 100.0 * SUM(CASE WHEN STATUS_ID = 1 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0)) AS PERCENTUAL
      FROM Engenharia.dbo.vPERF_CONTROLE_RISCOS
      WHERE CRITICIDADE = 1
      GROUP BY UHE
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
  `);

  return result.recordset.map((row) => ({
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

/**
 * Retorna a projeção de dezembro por UHE e o histórico mensal consolidado da CTG.
 * A view contém uma linha adicional (UHE_ID = 0) consolidando toda a empresa.
 */
async function listCurrentYearAvailabilityProjection() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      ORDEM AS sortOrder,
      UHE_ID AS id,
      UHE AS name,
      UHE_SIGLA AS acronym,
      ANO AS year,
      ID_JAN AS januaryIndex,
      ID_FEV AS februaryIndex,
      ID_MAR AS marchIndex,
      ID_ABR AS aprilIndex,
      ID_MAI AS mayIndex,
      ID_JUN AS juneIndex,
      ID_JUL AS julyIndex,
      ID_AGO AS augustIndex,
      ID_SET AS septemberIndex,
      ID_OUT AS octoberIndex,
      ID_NOV AS novemberIndex,
      ID_DEZ AS decemberIndex,
      [ID GOAL 80%] AS goal80,
      [ID GOAL 100%] AS goal100,
      [ID GOAL 120%] AS goal120
    FROM dbo.vPERF_KPI_PARAMETROS_ANUAL
    WHERE ANO = YEAR(GETDATE())
      AND ID_DEZ IS NOT NULL
    ORDER BY
      CASE WHEN UHE_ID = 0 OR UPPER(LTRIM(RTRIM(UHE_SIGLA))) = 'CTG' THEN 1 ELSE 0 END,
      ORDEM,
      UHE
  `);

  const items = result.recordset.map((row) => ({
    order: Number(row.sortOrder) || 0,
    id: Number(row.id),
    name: row.name,
    acronym: row.acronym,
    value: toPercentage(row.decemberIndex),
    goals: {
      goal80: toPercentage(row.goal80),
      goal100: toPercentage(row.goal100),
      goal120: toPercentage(row.goal120)
    },
    isCtg: Number(row.id) === 0 || String(row.acronym || '').trim().toUpperCase() === 'CTG'
  }));

  const year = result.recordset[0]?.year || new Date().getFullYear();
  const ctgRow = result.recordset.find((row) => Number(row.id) === 0
    || String(row.acronym || '').trim().toUpperCase() === 'CTG');
  const monthFields = [
    ['jan', 'januaryIndex'], ['fev', 'februaryIndex'], ['mar', 'marchIndex'],
    ['abr', 'aprilIndex'], ['mai', 'mayIndex'], ['jun', 'juneIndex'],
    ['jul', 'julyIndex'], ['ago', 'augustIndex'], ['set', 'septemberIndex'],
    ['out', 'octoberIndex'], ['nov', 'novemberIndex'], ['dez', 'decemberIndex']
  ];

  return {
    year,
    items,
    history: {
      year,
      months: monthFields.map(([month]) => `${month}/${String(year).slice(-2)}`),
      values: monthFields.map(([, field]) => toPercentage(ctgRow?.[field])),
      goals: {
        goal80: toPercentage(ctgRow?.goal80),
        goal100: toPercentage(ctgRow?.goal100),
        goal120: toPercentage(ctgRow?.goal120)
      }
    }
  };
}

/** Retorna as paradas forçadas e metas por UHE, incluindo o total da CTG Brasil. */
async function listForcedOutageHistory() {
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
      FROM dbo.PERF_FORCED_OUTAGES AS PFO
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
        ISNULL(MT.[GOAL 120%], 0) AS meta120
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
      Dados.meta120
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
        1
      FROM PorUhe
    ) AS Dados
    ORDER BY Dados.ordem, Dados.uhe;
  `);

  return result.recordset.map((row) => ({
    uhe: String(row.uhe || '').trim(),
    year: Number(row.year),
    foAtual: Number(row.foAtual) || 0,
    foAnterior: Number(row.foAnterior) || 0,
    referenciaAnterior: Number(row.referenciaAnterior) || 0,
    meta80: Number(row.meta80) || 0,
    meta100: Number(row.meta100) || 0,
    meta120: Number(row.meta120) || 0
  }));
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

/** Retorna os indicadores da tabela Desempenho por Usina. */
async function listPlantPerformance() {
  const pool = await getPool();
  const result = await pool.request().query(`
    WITH UHES AS (
      SELECT
        UH.UP_COD AS UHE_ID,
        UH.PREFIXO AS TIPO,
        UH.NOME_CURTO AS UHE,
        UH.POTENCIA AS [POTENCIA INSTALADA]
      FROM dbo.ENG_UHES AS UH
      WHERE UH.ATIVO = 1
    ),
    UGS AS (
      SELECT
        ATV.UHE_ID,
        UGS.UG_COD AS UG_ID,
        ATV.NOME AS UG
      FROM dbo.ENG_UGS AS UGS
      INNER JOIN dbo.ENG_ATIVOS_UHE AS ATV
        ON ATV.ATIVO_UHE_ID = UGS.UG_COD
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
      FROM Engenharia.dbo.vPERF_ONS_SAGER_PARAMETROS AS SG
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
      ISNULL(DP.DISP, 100.0) AS availability,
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
    ORDER BY ISNULL(DP.DISP, 100.0) DESC, UH.UHE;
  `);

  return result.recordset.map((row, index) => ({
    id: row.id,
    rank: index + 1,
    slug: toSlug(row.name) || String(row.id),
    name: String(row.name || '').trim(),
    type: row.type === null || row.type === undefined ? null : String(row.type).trim(),
    power: nullableNumber(row.installedPower),
    availability: nullableNumber(row.availability),
    occurrences: nullableNumber(row.occurrences),
    hours: nullableNumber(row.outageHours),
    mtbf: nullableNumber(row.mtbf),
    mttr: nullableNumber(row.mttr),
    manProg: nullableNumber(row.scheduledMaintenances),
    manExec: nullableNumber(row.executedMaintenances),
    modernization: nullableNumber(row.lastModernization)
  }));
}

module.exports = {
  listCurrentYearAvailabilityProjection,
  listExecutiveKpis,
  listForcedOutageHistory,
  listPlantPerformance
};
