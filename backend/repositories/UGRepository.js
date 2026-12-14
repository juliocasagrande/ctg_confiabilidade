const { getPool, sql } = require('../config/database');
const {
  formatYm,
  getOfficialMonthlyKpis,
  getOfficialPlantMetric
} = require('../services/officialKpiService');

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
  return number === null ? '0' : number.toLocaleString('pt-BR', {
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
  const { catalogCache } = require('../services/readCache');
  const load = async () => {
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
        UG.unitId;

      SELECT DISTINCT LTRIM(RTRIM(SISTEMA_PT)) AS systemName
      FROM dbo.PERF_DESLIG_FORCADO_SISTEMAS
      WHERE NULLIF(LTRIM(RTRIM(SISTEMA_PT)), '') IS NOT NULL
      ORDER BY systemName;
    `);

    const plantsById = new Map();
    result.recordsets[0].forEach((row) => {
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

    return {
      plants: [...plantsById.values()],
      systems: result.recordsets[1].map((row) => String(row.systemName).trim())
    };
  };
  return catalogCache ? catalogCache.get('ug-filter-catalog', load) : load();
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
      DECLARE @MinSagerStart date = CASE WHEN @InicioAnterior < @InicioSerie THEN @InicioAnterior ELSE @InicioSerie END;

      -- Materializa SAGER (uma única varredura cobrindo tanto Summary quanto série 17m) e Desligamentos Forçados (uma única varredura)
      SELECT S.UG_ID, S.ANO, S.MES,
        DATEFROMPARTS(S.ANO, S.MES, 1) AS monthDate,
        COALESCE(G.POTENCIA, 1.0) AS powerWeight,
        MAX(ISNULL(S.HP, 0)) AS availableHours,
        SUM(ISNULL(S.HDF, 0) + ISNULL(S.HEDF, 0)) AS forcedHours,
        SUM(ISNULL(S.HDP, 0) + ISNULL(S.HEDP, 0)) AS scheduledHours,
        SUM(ISNULL(S.HDF, 0) + ISNULL(S.HEDF, 0) + ISNULL(S.HS, 0) + ISNULL(S.HDCE, 0) + ISNULL(S.HRD, 0)) AS teifaDenominatorHours,
        SUM(CASE WHEN S.ESTADO IN ('DAU','DEM') THEN 1 ELSE 0 END) AS failures,
        SUM(ISNULL(S.HS, 0)) AS operatingHours,
        MAX(CASE WHEN S.TERMINO <= @Agora THEN S.TERMINO ELSE S.INICIO END) AS maxUpdate
      INTO #UgSager
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
      LEFT JOIN dbo.ENG_UGS AS G ON G.UG_COD = S.UG_ID
      WHERE S.INICIO >= @MinSagerStart AND S.INICIO < @Agora
        AND (@plantId IS NULL OR S.UHE_ID = @plantId)
        AND (@unitId IS NULL OR S.UG_ID = @unitId)
      GROUP BY S.UG_ID, S.ANO, S.MES, G.POTENCIA
      OPTION (RECOMPILE);

      SELECT
        F.DATA_INICIO AS eventDate,
        DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0 AS duration,
        U.NOME_CURTO AS plant,
        A.NOME AS unit,
        COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não informado') AS systemName,
        COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não informada') AS causeName,
        COALESCE(NULLIF(LTRIM(RTRIM(F.OCORRENCIA)), ''), NULLIF(LTRIM(RTRIM(MF.MODO_PT)), ''), N'Sem descrição') AS description
      INTO #UgOutages
      FROM dbo.PERF_DESLIG_FORCADO AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = A.UHE_ID AND U.ATIVO = 1
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_SISTEMAS AS M ON M.SISTEMA_ID = F.SISTEMA_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ AS C ON C.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_MODO_FALHAS AS MF ON MF.ID = F.MODO_FALHA_ID
      WHERE F.CONTABILIZADO_CTG = 1 AND F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < @Agora
        AND (@plantId IS NULL OR A.UHE_ID = @plantId)
        AND (@unitId IS NULL OR F.ATIVO_UHE_ID = @unitId)
        AND (@system IS NULL OR LTRIM(RTRIM(M.SISTEMA_PT)) = @system)
      OPTION (RECOMPILE);

      SELECT MAX(maxUpdate) AS lastUpdate FROM #UgSager;

      ;WITH Summary AS
      (
        SELECT
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN operatingHours ELSE 0 END) AS currentOperating,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN failures ELSE 0 END) AS currentFailures,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN forcedHours ELSE 0 END) AS currentForcedHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN availableHours ELSE 0 END) AS currentAvailable,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN scheduledHours ELSE 0 END) AS currentScheduledHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN powerWeight * forcedHours ELSE 0 END) AS currentTeifaNum,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN powerWeight * teifaDenominatorHours ELSE 0 END) AS currentTeifaDen,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN powerWeight * scheduledHours ELSE 0 END) AS currentTeipNum,
          SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN powerWeight * availableHours ELSE 0 END) AS currentTeipDen,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN operatingHours ELSE 0 END) AS previousOperating,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN failures ELSE 0 END) AS previousFailures,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN forcedHours ELSE 0 END) AS previousForcedHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN availableHours ELSE 0 END) AS previousAvailable,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN scheduledHours ELSE 0 END) AS previousScheduledHours,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN powerWeight * forcedHours ELSE 0 END) AS previousTeifaNum,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN powerWeight * teifaDenominatorHours ELSE 0 END) AS previousTeifaDen,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN powerWeight * scheduledHours ELSE 0 END) AS previousTeipNum,
          SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN powerWeight * availableHours ELSE 0 END) AS previousTeipDen
        FROM #UgSager
        WHERE monthDate >= @InicioAnterior
      )
      SELECT *,
        currentOperating / NULLIF(currentFailures, 0) AS currentMtbf,
        currentForcedHours / NULLIF(currentFailures, 0) AS currentMttr,
        previousOperating / NULLIF(previousFailures, 0) AS previousMtbf,
        previousForcedHours / NULLIF(previousFailures, 0) AS previousMttr,
        100.0 * (1.0 - currentTeifaNum / NULLIF(currentTeifaDen, 0)) * (1.0 - currentTeipNum / NULLIF(currentTeipDen, 0)) AS currentAvailability,
        100.0 * (1.0 - previousTeifaNum / NULLIF(previousTeifaDen, 0)) * (1.0 - previousTeipNum / NULLIF(previousTeipDen, 0)) AS previousAvailability
      FROM Summary;

      ;WITH Meses AS
      (
        SELECT @InicioSerie AS monthDate
        UNION ALL SELECT DATEADD(MONTH, 1, monthDate) FROM Meses
        WHERE monthDate < DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
      ), Monthly AS
      (
        SELECT monthDate, SUM(availableHours) AS availableHours, SUM(forcedHours) AS forcedHours,
          SUM(scheduledHours) AS scheduledHours, SUM(failures) AS failures, SUM(operatingHours) AS operatingHours,
          SUM(powerWeight * forcedHours) AS teifaNum,
          SUM(powerWeight * teifaDenominatorHours) AS teifaDen,
          SUM(powerWeight * scheduledHours) AS teipNum,
          SUM(powerWeight * availableHours) AS teipDen
        FROM #UgSager
        WHERE monthDate >= @InicioSerie
        GROUP BY monthDate
      )
      SELECT M.monthDate,
        D.operatingHours / NULLIF(D.failures, 0) AS mtbf,
        D.forcedHours / NULLIF(D.failures, 0) AS mttr,
        D.forcedHours,
        100.0 * (1.0 - D.teifaNum / NULLIF(D.teifaDen, 0)) * (1.0 - D.teipNum / NULLIF(D.teipDen, 0)) AS availability
      FROM Meses AS M LEFT JOIN Monthly AS D ON D.monthDate = M.monthDate
      ORDER BY M.monthDate OPTION (MAXRECURSION 20);

      SELECT COUNT(*) AS failures, ISNULL(SUM(duration), 0) AS stoppedHours FROM #UgOutages;

      SELECT systemName AS name, COUNT(*) AS failures, SUM(duration) AS hours
      FROM #UgOutages
      GROUP BY systemName
      ORDER BY hours DESC;

      SELECT causeName AS name, COUNT(*) AS value
      FROM #UgOutages
      GROUP BY causeName
      ORDER BY value DESC;

      SELECT COUNT(*) AS planned,
        SUM(CASE WHEN UPPER(LTRIM(RTRIM(PM.STATUS))) = 'EXECUTADO' THEN 1 ELSE 0 END) AS completed
      FROM dbo.vPLAN_MANUTENCAO_UGS AS PM
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = PM.UHE_ID AND U.ATIVO = 1
      WHERE PM.PLANO = 'sim' AND PM.TIPO_ID IN (2, 3, 4, 5, 6, 7)
        AND UPPER(LTRIM(RTRIM(ISNULL(PM.STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND PM.INICIO >= @InicioAno AND PM.INICIO < @Agora
        AND (@plantId IS NULL OR PM.UHE_ID = @plantId)
        AND (@unitId IS NULL OR PM.UG_ID = @unitId)
      OPTION (RECOMPILE);

      ;WITH Latest AS
      (
        SELECT U.UP_COD, U.NOME_CURTO, K.IDv,
          ROW_NUMBER() OVER (PARTITION BY U.UP_COD ORDER BY K.ANO DESC, K.MES DESC) AS position
        FROM dbo.ENG_UHES AS U
        INNER JOIN dbo.PERF_KPI_PARAMETROS AS K ON K.UHE_ID = U.UP_COD
        WHERE U.ATIVO = 1
          AND (K.ANO < YEAR(@Hoje) OR (K.ANO = YEAR(@Hoje) AND K.MES <= MONTH(@Hoje)))
          AND (@plantId IS NULL OR U.UP_COD = @plantId)
      )
      SELECT UP_COD AS id, NOME_CURTO AS name, IDv AS value FROM Latest WHERE position = 1 ORDER BY IDv DESC;

      SELECT TOP (10)
        eventDate, plant, unit, systemName AS system, description, duration
      FROM #UgOutages
      ORDER BY eventDate DESC;

      ;WITH MesesPeriodo AS
      (
        SELECT @InicioAno AS monthDate
        UNION ALL SELECT DATEADD(MONTH, 1, monthDate) FROM MesesPeriodo
        WHERE monthDate < DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
      ), FalhasMensais AS
      (
        SELECT DATEFROMPARTS(YEAR(eventDate), MONTH(eventDate), 1) AS monthDate,
          COUNT(*) AS failures,
          SUM(duration) AS hours
        FROM #UgOutages
        GROUP BY DATEFROMPARTS(YEAR(eventDate), MONTH(eventDate), 1)
      )
      SELECT M.monthDate, ISNULL(F.failures, 0) AS failures, ISNULL(F.hours, 0) AS hours
      FROM MesesPeriodo AS M LEFT JOIN FalhasMensais AS F ON F.monthDate = M.monthDate
      ORDER BY M.monthDate OPTION (MAXRECURSION 12);

      DROP TABLE #UgSager;
      DROP TABLE #UgOutages;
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

  const [refYear, refMonth] = String(referenceDate).split('-').map(Number);
  const official = await getOfficialMonthlyKpis({ referenceYear: refYear }).catch(() => null);
  const targetYm = Number.isInteger(refYear) && Number.isInteger(refMonth) ? formatYm(refYear, refMonth) : null;
  const availabilityByPlant = (result.recordsets[7] || [])
    .map((row) => {
      const metric = official && targetYm && row.id != null
        ? getOfficialPlantMetric(official, row.id, targetYm)
        : null;
      const value = metric?.id_verificado != null
        ? metric.id_verificado * 100
        : toPercentage(row.value);
      return { name: String(row.name).trim(), value };
    })
    .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));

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
    availabilityByPlant,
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
