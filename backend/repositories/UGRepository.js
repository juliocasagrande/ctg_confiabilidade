const { getPool, sql } = require('../config/database');

function nullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function toPercentage(value) {
  const number = nullableNumber(value);
  if (number === null) return null;
  return Math.abs(number) <= 1.5 ? number * 100 : number;
}

function formatNumber(value, fractionDigits = 0) {
  const number = nullableNumber(value);
  return number === null ? '—' : number.toLocaleString('pt-BR', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  });
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'UTC'
  }).format(new Date(value));
}

function formatEventDateTime(value) {
  return formatDateTime(value).replace(',', '');
}

function formatMonth(value) {
  if (!value) return '';
  const date = new Date(value);
  const month = new Intl.DateTimeFormat('pt-BR', { month: 'short', timeZone: 'UTC' })
    .format(date)
    .replace('.', '');
  return `${month}/${date.getUTCFullYear()}`;
}

function formatVariation(current, previous, lowerIsBetter = false) {
  const currentValue = nullableNumber(current);
  const previousValue = nullableNumber(previous);
  if (currentValue === null || previousValue === null || previousValue === 0) {
    return { variation: '—', direction: 'stable' };
  }
  const percent = ((currentValue - previousValue) * 100) / Math.abs(previousValue);
  const improved = lowerIsBetter ? percent <= 0 : percent >= 0;
  const arrow = percent > 0 ? '▲' : percent < 0 ? '▼' : '→';
  return {
    variation: `${arrow} ${formatNumber(percent, 1)}% vs. período anterior`,
    direction: improved ? 'up' : 'down'
  };
}

function createPeriodCatalog(referenceDate) {
  const selected = new Date(`${referenceDate}T12:00:00`);
  const candidates = [
    new Date(selected.getFullYear(), selected.getMonth(), 1),
    new Date(selected.getFullYear(), selected.getMonth() - 1, 1),
    new Date(selected.getFullYear() - 1, 11, 1)
  ];
  const unique = new Map();
  candidates.forEach((date) => {
    const value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const endDay = value === referenceDate.slice(0, 7)
      ? Number(referenceDate.slice(8, 10))
      : new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    unique.set(value, {
      value,
      label: `01/01/${date.getFullYear()} - ${String(endDay).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`
    });
  });
  return [...unique.values()];
}

/**
 * Lista as UHEs ativas e suas unidades geradoras cadastradas.
 * O subselect restringe ENG_ATIVOS_UHE aos ativos que realmente existem em ENG_UGS.
 */
async function listUgFilterCatalog() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT
      U.UP_COD AS plantId,
      U.ORDEM AS plantOrder,
      U.PREFIXO AS plantPrefix,
      U.NOME AS plantName,
      U.NOME_CURTO AS plantShortName,
      U.SIGLA AS plantAcronym,
      UG.unitId,
      UG.unitName,
      UG.power
    FROM dbo.ENG_UHES AS U
    LEFT JOIN
    (
      SELECT
        A.UHE_ID AS plantId,
        A.ATIVO_UHE_ID AS unitId,
        A.NOME AS unitName,
        G.POTENCIA AS power
      FROM dbo.ENG_ATIVOS_UHE AS A
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
    ) AS UG ON UG.plantId = U.UP_COD
    WHERE U.ATIVO = 1
    ORDER BY
      CASE WHEN U.ORDEM IS NULL THEN 1 ELSE 0 END,
      U.ORDEM,
      U.NOME,
      UG.unitName,
      UG.unitId
  `);

  const plantsById = new Map();
  result.recordset.forEach((row) => {
    const id = Number(row.plantId);
    if (!plantsById.has(id)) {
      const prefix = String(row.plantPrefix || 'UHE').trim().toUpperCase();
      const shortName = String(row.plantShortName || row.plantName || row.plantAcronym || id).trim();
      plantsById.set(id, {
        id,
        name: String(row.plantName || shortName).trim(),
        shortName,
        acronym: String(row.plantAcronym || '').trim(),
        prefix,
        label: `${prefix} ${shortName}`,
        units: []
      });
    }

    if (row.unitId !== null && row.unitId !== undefined) {
      const unitId = Number(row.unitId);
      const unitName = String(row.unitName || `UG ${unitId}`).trim();
      plantsById.get(id).units.push({
        id: unitId,
        name: unitName,
        label: unitName,
        power: row.power === null || row.power === undefined ? null : Number(row.power)
      });
    }
  });

  const systems = await pool.request().query(`
    SELECT DISTINCT LTRIM(RTRIM(SISTEMA_PT)) AS systemName
    FROM dbo.PERF_DESLIG_FORCADO_MAP
    WHERE NULLIF(LTRIM(RTRIM(SISTEMA_PT)), '') IS NOT NULL
    ORDER BY systemName
  `);

  return {
    plants: [...plantsById.values()],
    systems: systems.recordset.map((row) => String(row.systemName).trim())
  };
}

/** Consulta as parcelas da tela de UGs que possuem fonte e regra já consolidadas. */
async function getUgDynamicData({ referenceDate, plantId = null, unitId = null, system = null }) {
  const pool = await getPool();
  const result = await pool.request()
    .input('referenceDate', sql.Date, referenceDate)
    .input('plantId', sql.Int, plantId)
    .input('unitId', sql.Int, unitId)
    .input('system', sql.NVarChar(255), system || null)
    .query(`
      DECLARE @DataAtual date = CAST(SYSDATETIME() AS date);
      DECLARE @Hoje date = @referenceDate;
      DECLARE @Agora datetime2 = CASE WHEN @Hoje = @DataAtual THEN SYSDATETIME() ELSE DATEADD(DAY, 1, CAST(@Hoje AS datetime2)) END;
      DECLARE @InicioAno date = DATEFROMPARTS(YEAR(@Hoje), 1, 1);
      DECLARE @InicioAnterior date = DATEADD(YEAR, -1, @InicioAno);
      DECLARE @InicioSerie date = DATEADD(MONTH, -16, DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1));

      SELECT MAX(CASE WHEN S.TERMINO <= @Agora THEN S.TERMINO ELSE S.INICIO END) AS lastUpdate
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      WHERE S.INICIO <= @Agora
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR S.UG_ID = @unitId);

      ;WITH UnitMonths AS
      (
        SELECT S.UG_ID, S.ANO, S.MES,
          MAX(ISNULL(S.HP, 0)) AS availableHours,
          SUM(ISNULL(S.HDF + S.HEDF, 0)) AS forcedHours,
          SUM(ISNULL(S.HDP + S.HEDP + S.HRD, 0)) AS scheduledHours,
          SUM(CASE WHEN S.HDF > 0 THEN 1 ELSE 0 END) AS failures,
          SUM(S.HS) AS operatingHours
        FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
        INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
        INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
        WHERE S.INICIO >= @InicioAnterior AND S.INICIO < @Agora
          AND (@plantId IS NULL OR A.UHE_ID = @plantId)
          AND (@unitId IS NULL OR S.UG_ID = @unitId)
        GROUP BY S.UG_ID, S.ANO, S.MES
      ), Summary AS
      (
        SELECT
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN operatingHours ELSE 0 END) AS currentOperating,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN failures ELSE 0 END) AS currentFailures,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN forcedHours ELSE 0 END) AS currentForcedHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN availableHours ELSE 0 END) AS currentAvailable,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN scheduledHours ELSE 0 END) AS currentScheduledHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN operatingHours ELSE 0 END) AS previousOperating,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN failures ELSE 0 END) AS previousFailures,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN forcedHours ELSE 0 END) AS previousForcedHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN availableHours ELSE 0 END) AS previousAvailable,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN scheduledHours ELSE 0 END) AS previousScheduledHours
        FROM UnitMonths
      )
      SELECT *,
        currentOperating / NULLIF(currentFailures, 0) AS currentMtbf,
        currentForcedHours / NULLIF(currentFailures, 0) AS currentMttr,
        previousOperating / NULLIF(previousFailures, 0) AS previousMtbf,
        previousForcedHours / NULLIF(previousFailures, 0) AS previousMttr,
        100.0 * (currentAvailable - currentForcedHours - currentScheduledHours) / NULLIF(currentAvailable, 0) AS currentAvailability,
        100.0 * (previousAvailable - previousForcedHours - previousScheduledHours) / NULLIF(previousAvailable, 0) AS previousAvailability
      FROM Summary;

      ;WITH Meses AS
      (
        SELECT @InicioSerie AS monthDate
        UNION ALL SELECT DATEADD(MONTH, 1, monthDate) FROM Meses
        WHERE monthDate < DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
      ), UnitMonths AS
      (
        SELECT S.UG_ID, DATEFROMPARTS(S.ANO, S.MES, 1) AS monthDate,
          MAX(ISNULL(S.HP, 0)) AS availableHours,
          SUM(ISNULL(S.HDF + S.HEDF, 0)) AS forcedHours,
          SUM(ISNULL(S.HDP + S.HEDP + S.HRD, 0)) AS scheduledHours,
          SUM(CASE WHEN S.HDF > 0 THEN 1 ELSE 0 END) AS failures,
          SUM(ISNULL(S.HS, 0)) AS operatingHours
        FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
        INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
        INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
        WHERE S.INICIO >= @InicioSerie AND S.INICIO < @Agora
          AND (@plantId IS NULL OR A.UHE_ID = @plantId)
          AND (@unitId IS NULL OR S.UG_ID = @unitId)
        GROUP BY S.UG_ID, S.ANO, S.MES
      ), Monthly AS
      (
        SELECT monthDate, SUM(availableHours) AS availableHours, SUM(forcedHours) AS forcedHours,
          SUM(scheduledHours) AS scheduledHours, SUM(failures) AS failures, SUM(operatingHours) AS operatingHours
        FROM UnitMonths GROUP BY monthDate
      )
      SELECT M.monthDate,
        D.operatingHours / NULLIF(D.failures, 0) AS mtbf,
        D.forcedHours / NULLIF(D.failures, 0) AS mttr,
        D.forcedHours,
        100.0 * (D.availableHours - D.forcedHours - D.scheduledHours) / NULLIF(D.availableHours, 0) AS availability
      FROM Meses AS M LEFT JOIN Monthly AS D ON D.monthDate = M.monthDate
      ORDER BY M.monthDate OPTION (MAXRECURSION 20);

      SELECT
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora THEN 1 ELSE 0 END) AS failures,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora THEN DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0 ELSE 0 END) AS stoppedHours
      FROM dbo.PERF_FORCED_OUTAGES AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MAP AS M ON M.MAPEAMENTO_ID = F.MAPEAMENTO_ID
      WHERE F.CONTABILIZADO_CTG = 1 AND F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
        AND (@system IS NULL OR LTRIM(RTRIM(M.SISTEMA_PT)) = @system);

      SELECT COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não informado') AS name,
        COUNT(*) AS failures,
        SUM(DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0) AS hours
      FROM dbo.PERF_FORCED_OUTAGES AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MAP AS M ON M.MAPEAMENTO_ID = F.MAPEAMENTO_ID
      WHERE F.CONTABILIZADO_CTG = 1 AND F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
        AND (@system IS NULL OR LTRIM(RTRIM(M.SISTEMA_PT)) = @system)
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não informado')
      ORDER BY hours DESC;

      SELECT COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não informada') AS name, COUNT(*) AS value
      FROM dbo.PERF_FORCED_OUTAGES AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MAP AS M ON M.MAPEAMENTO_ID = F.MAPEAMENTO_ID
      LEFT JOIN dbo.PERF_CAUSA_RAIZ_TIPO AS C ON C.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      WHERE F.CONTABILIZADO_CTG = 1 AND F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
        AND (@system IS NULL OR LTRIM(RTRIM(M.SISTEMA_PT)) = @system)
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não informada')
      ORDER BY value DESC;

      SELECT COUNT(*) AS planned,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(PM.STATUS))) = 'EXECUTADO' THEN 1 ELSE 0 END) AS completed
      FROM dbo.vPLAN_MANUTENCAO_UGS AS PM
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = PM.UHE_ID AND U.ATIVO = 1
      WHERE PM.PLANO = 'sim' AND PM.TIPO_ID IN (2, 3, 4, 5, 6, 7)
        AND PM.INICIO >= @InicioAno AND PM.INICIO < @Agora
        AND (@plantId IS NULL OR PM.UHE_ID = @plantId)
        AND (@unitId IS NULL OR PM.UG_ID = @unitId);

      ;WITH Latest AS
      (
        SELECT U.UP_COD, U.NOME_CURTO, K.IDv,
          ROW_NUMBER() OVER (PARTITION BY U.UP_COD ORDER BY K.ANO DESC, K.MES DESC) AS position
        FROM dbo.ENG_UHES AS U
        INNER JOIN dbo.PERF_KPI_PARAMETROS AS K ON K.UHE_ID = U.UP_COD
        WHERE U.ATIVO = 1
          AND DATEFROMPARTS(K.ANO, K.MES, 1) <= DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
          AND (@plantId IS NULL OR U.UP_COD = @plantId)
      )
      SELECT NOME_CURTO AS name, IDv AS value FROM Latest WHERE position = 1 ORDER BY IDv DESC;

      SELECT TOP (10)
        F.DATA_INICIO AS eventDate,
        U.NOME_CURTO AS plant,
        A.NOME AS unit,
        COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não informado') AS system,
        COALESCE(NULLIF(LTRIM(RTRIM(F.OCORRENCIA)), ''), NULLIF(LTRIM(RTRIM(F.MODO_FALHA)), ''), N'Sem descrição') AS description,
        DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0 AS duration
      FROM dbo.PERF_FORCED_OUTAGES AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MAP AS M ON M.MAPEAMENTO_ID = F.MAPEAMENTO_ID
      WHERE F.CONTABILIZADO_CTG = 1 AND F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
        AND (@system IS NULL OR LTRIM(RTRIM(M.SISTEMA_PT)) = @system)
      ORDER BY F.DATA_INICIO DESC;

      ;WITH MesesPeriodo AS
      (
        SELECT @InicioAno AS monthDate
        UNION ALL SELECT DATEADD(MONTH, 1, monthDate) FROM MesesPeriodo
        WHERE monthDate < DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
      ), FalhasMensais AS
      (
        SELECT DATEFROMPARTS(YEAR(F.DATA_INICIO), MONTH(F.DATA_INICIO), 1) AS monthDate,
          COUNT(*) AS failures,
          SUM(DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0) AS hours
        FROM dbo.PERF_FORCED_OUTAGES AS F
        INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
        INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
        LEFT JOIN dbo.PERF_DESLIG_FORCADO_MAP AS M ON M.MAPEAMENTO_ID = F.MAPEAMENTO_ID
        WHERE F.CONTABILIZADO_CTG = 1 AND F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora
          AND (@plantId IS NULL OR A.UHE_ID = @plantId)
          AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
          AND (@system IS NULL OR LTRIM(RTRIM(M.SISTEMA_PT)) = @system)
        GROUP BY DATEFROMPARTS(YEAR(F.DATA_INICIO), MONTH(F.DATA_INICIO), 1)
      )
      SELECT M.monthDate, ISNULL(F.failures, 0) AS failures, ISNULL(F.hours, 0) AS hours
      FROM MesesPeriodo AS M LEFT JOIN FalhasMensais AS F ON F.monthDate = M.monthDate
      ORDER BY M.monthDate OPTION (MAXRECURSION 12);
    `);

  const summary = result.recordsets[1]?.[0] || {};
  const trendRows = result.recordsets[2] || [];
  const outageTotals = result.recordsets[3]?.[0] || {};
  const systemRows = result.recordsets[4] || [];
  const causeRows = result.recordsets[5] || [];
  const maintenance = result.recordsets[6]?.[0] || {};
  const causeTotal = causeRows.reduce((sum, row) => sum + (Number(row.value) || 0), 0);
  const planned = nullableNumber(maintenance.planned) ?? 0;
  const completed = nullableNumber(maintenance.completed) ?? 0;

  return {
    meta: {
      lastUpdate: formatDateTime(result.recordsets[0]?.[0]?.lastUpdate),
      period: `01/01/${referenceDate.slice(0, 4)} - ${referenceDate.split('-').reverse().join('/')}`
    },
    periods: createPeriodCatalog(referenceDate),
    metrics: {
      mtbf: { value: formatNumber(summary.currentMtbf), spark: trendRows.map((row) => nullableNumber(row.mtbf)), ...formatVariation(summary.currentMtbf, summary.previousMtbf) },
      mttr: { value: formatNumber(summary.currentMttr, 1), spark: trendRows.map((row) => nullableNumber(row.mttr)), ...formatVariation(summary.currentMttr, summary.previousMttr, true) },
      availability: { value: `${formatNumber(summary.currentAvailability, 2)}%`, spark: trendRows.map((row) => nullableNumber(row.availability)), ...formatVariation(summary.currentAvailability, summary.previousAvailability) },
      unavailableHours: { value: formatNumber(summary.currentForcedHours), spark: trendRows.map((row) => nullableNumber(row.forcedHours)), ...formatVariation(summary.currentForcedHours, summary.previousForcedHours, true) }
    },
    reliabilityTrend: {
      months: trendRows.map((row) => formatMonth(row.monthDate)),
      mtbf: trendRows.map((row) => nullableNumber(row.mtbf)),
      mttr: trendRows.map((row) => nullableNumber(row.mttr))
    },
    failureTotals: {
      failures: formatNumber(outageTotals.failures),
      stoppedHours: formatNumber(outageTotals.stoppedHours)
    },
    systemHours: systemRows.map((row) => ({ name: String(row.name).trim(), hours: Math.round(Number(row.hours) || 0), failures: Number(row.failures) || 0 })),
    failureCauses: causeRows.map((row) => ({
      name: String(row.name).trim(),
      value: causeTotal ? Number(((Number(row.value) * 100) / causeTotal).toFixed(1)) : 0
    })),
    maintenance: {
      planned: formatNumber(planned),
      completed: formatNumber(completed),
      compliance: planned ? Number(((completed * 100) / planned).toFixed(1)) : 0
    },
    availabilityByPlant: (result.recordsets[7] || []).map((row) => ({ name: String(row.name).trim(), value: toPercentage(row.value) })),
    recentEvents: (result.recordsets[8] || []).map((row) => ({
      date: formatEventDateTime(row.eventDate),
      plant: String(row.plant || '').trim(),
      unit: String(row.unit || '').trim(),
      system: String(row.system || '').trim(),
      description: String(row.description || '').trim(),
      duration: formatNumber(row.duration, 1),
      impact: '—'
    })),
    failurePeriods: (result.recordsets[9] || []).map((row) => ({
      month: formatMonth(row.monthDate),
      failures: Number(row.failures) || 0,
      hours: Math.round(Number(row.hours) || 0)
    }))
  };
}

module.exports = { listUgFilterCatalog, getUgDynamicData };
