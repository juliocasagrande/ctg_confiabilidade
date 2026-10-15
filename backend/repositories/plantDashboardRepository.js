const { sql, getPool } = require('../config/database');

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

function formatNumber(value, fractionDigits = 2) {
  const number = nullableNumber(value);
  if (number === null) return 'NA';
  return number.toLocaleString('pt-BR', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  });
}

function formatInteger(value) {
  const number = nullableNumber(value);
  return number === null ? 'NA' : Math.round(number).toLocaleString('pt-BR');
}

function formatYear(value) {
  const number = nullableNumber(value);
  return number === null ? 'NA' : String(Math.round(number));
}

function formatWithUnit(value, unit, fractionDigits = 2) {
  const number = nullableNumber(value);
  return number === null ? 'NA' : `${formatNumber(number, fractionDigits)} ${unit}`;
}

function formatPercent(value) {
  const number = toPercentage(value);
  return number === null ? 'NA' : `${formatNumber(number)}%`;
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR').format(new Date(value));
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(new Date(value));
}

function formatDatabaseDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(new Date(value));
}

function buildPeriodMetadata(referenceDate = null) {
  const today = referenceDate ? new Date(`${referenceDate}T12:00:00`) : new Date();
  const currentStart = new Date(today.getFullYear(), 0, 1);
  return {
    referenceDate: [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-'),
    referencePeriod: `${formatDate(currentStart)} até ${formatDate(today)}`
  };
}

function variation(current, previous, lowerIsBetter = true) {
  const currentNumber = nullableNumber(current);
  const previousNumber = nullableNumber(previous);
  if (currentNumber === null || previousNumber === null || previousNumber === 0) return {};
  const change = ((currentNumber - previousNumber) * 100) / previousNumber;
  const improved = lowerIsBetter ? change <= 0 : change >= 0;
  return {
    trend: `vs ano ant.: ${change >= 0 ? '+' : ''}${formatNumber(change)}%`,
    direction: improved ? 'down' : 'up'
  };
}

/**
 * Carrega, em uma única ida ao SQL Server, os indicadores usados no detalhe de uma UHE.
 * As fontes e os critérios são os mesmos usados nos consolidados da página executiva.
 */
async function getPlantDashboard(plant, referenceDate = null) {
  const pool = await getPool();
  const result = await pool.request()
    .input('plantId', sql.Int, plant.id)
    .input('referenceDate', sql.Date, referenceDate)
    .query(`
      DECLARE @DataAtual date = CAST(SYSDATETIME() AS date);
      DECLARE @Hoje date = COALESCE(@referenceDate, @DataAtual);
      DECLARE @Agora datetime2 = CASE
        WHEN @Hoje = @DataAtual THEN SYSDATETIME()
        ELSE DATEADD(DAY, 1, CAST(@Hoje AS datetime2))
      END;
      DECLARE @InicioAno date = DATEFROMPARTS(YEAR(@Hoje), 1, 1);
      DECLARE @InicioAnoAnterior date = DATEADD(YEAR, -1, @InicioAno);
      DECLARE @FimReferenciaAnterior date = DATEADD(DAY, 1, DATEADD(YEAR, -1, @Hoje));
      DECLARE @InicioSerie date = DATEADD(MONTH, -12, DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1));

      SELECT TOP (1)
        DISPONIBILIDADE_ANO AS availability,
        INDISPONIBILIDADE_PROGRAMADA_ANO AS scheduledUnavailability,
        INDISPONIBILIDADE_FORCADA_ANO AS forcedUnavailability,
        TEIP AS teip,
        TEIFA AS teifa,
        IDv AS availabilityIndex,
        FID AS fid
      FROM dbo.PERF_KPI_PARAMETROS
      WHERE UHE_ID = @plantId
        AND ANO = YEAR(@Hoje)
        AND MES <= MONTH(@Hoje)
      ORDER BY MES DESC;

      ;WITH Meses AS
      (
        SELECT @InicioSerie AS monthDate
        UNION ALL
        SELECT DATEADD(MONTH, 1, monthDate)
        FROM Meses
        WHERE monthDate < DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
      )
      SELECT
        M.monthDate,
        P.[ID %] AS plantValue,
        P.[ID GOAL 100%] AS targetValue,
        C.[ID %] AS companyValue
      FROM Meses AS M
      OUTER APPLY
      (
        SELECT TOP (1) [ID %], [ID GOAL 100%]
        FROM dbo.vPERF_KPI_PARAMETROS_MENSAL
        WHERE UHE_ID = @plantId
          AND ANO = YEAR(M.monthDate)
          AND MES = MONTH(M.monthDate)
      ) AS P
      OUTER APPLY
      (
        SELECT TOP (1) [ID %]
        FROM dbo.vPERF_KPI_PARAMETROS_MENSAL
        WHERE (UHE_ID = 0 OR UPPER(LTRIM(RTRIM(UHE_SIGLA))) = 'CTG')
          AND ANO = YEAR(M.monthDate)
          AND MES = MONTH(M.monthDate)
        ORDER BY CASE WHEN UHE_ID = 0 THEN 0 ELSE 1 END
      ) AS C
      ORDER BY M.monthDate
      OPTION (MAXRECURSION 20);

      SELECT
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje) THEN 1 ELSE 0 END) AS currentCount,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAnoAnterior AND F.DATA_INICIO < @FimReferenciaAnterior THEN 1 ELSE 0 END) AS previousCount,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAno AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje)
          THEN DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0 ELSE 0 END) AS currentHours,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAnoAnterior AND F.DATA_INICIO < @FimReferenciaAnterior
          THEN DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @FimReferenciaAnterior THEN @FimReferenciaAnterior ELSE F.DATA_FINAL END) / 60.0 ELSE 0 END) AS previousHours
      FROM dbo.PERF_DESLIG_FORCADO AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      WHERE A.UHE_ID = @plantId
        AND F.CONTABILIZADO_CTG = 1
        AND F.DATA_INICIO >= @InicioAnoAnterior
        AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje);

      SELECT TOP (5)
        COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não informado') AS name,
        COUNT(*) AS value
      FROM dbo.PERF_DESLIG_FORCADO AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_SISTEMAS AS M ON M.SISTEMA_ID = F.SISTEMA_ID
      WHERE A.UHE_ID = @plantId
        AND F.CONTABILIZADO_CTG = 1
        AND F.DATA_INICIO >= @InicioAno
        AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje)
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não informado')
      ORDER BY COUNT(*) DESC, name;

      SELECT TOP (5)
        COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não informada') AS name,
        COUNT(*) AS value
      FROM dbo.PERF_DESLIG_FORCADO AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ AS C ON C.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      WHERE A.UHE_ID = @plantId
        AND F.CONTABILIZADO_CTG = 1
        AND F.DATA_INICIO >= @InicioAno
        AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje)
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não informada')
      ORDER BY COUNT(*) DESC, name;

      SELECT
        A.ATIVO_UHE_ID AS unitId,
        A.NOME AS unitName,
        G.POTENCIA AS power,
        G.PRODUCAO AS production,
        G.MODERNIZADA AS modernized,
        O.availability,
        O.operatingHours,
        ISNULL(FO.outages, 0) AS outages,
        ISNULL(FO.outageHours, 0) AS outageHours,
        CASE WHEN ISNULL(FO.outages, 0) = 0 THEN NULL ELSE O.operatingHours / FO.outages END AS mtbf,
        LS.currentState,
        NM.nextStop
      FROM dbo.ENG_ATIVOS_UHE AS A
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
      OUTER APPLY
      (
        SELECT
          CASE WHEN SUM(M.availableHours) = 0 THEN NULL
            ELSE 100.0 * (SUM(M.availableHours) - SUM(M.forcedHours) - SUM(M.scheduledHours)) / SUM(M.availableHours)
          END AS availability,
          SUM(M.operatingHours) AS operatingHours
        FROM
        (
          SELECT
            S.ANO,
            S.MES,
            MAX(ISNULL(S.HP, 0)) AS availableHours,
            SUM(ISNULL(S.HDF, 0)) AS forcedHours,
            SUM(ISNULL(S.HDP, 0)) AS scheduledHours,
            SUM(CASE WHEN UPPER(LTRIM(RTRIM(S.ESTADO))) = 'LIG'
              THEN DATEDIFF(SECOND, S.INICIO, S.TERMINO) / 3600.0 ELSE 0 END) AS operatingHours
          FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
          WHERE S.UG_ID = A.ATIVO_UHE_ID
            AND S.ANO = YEAR(@Hoje)
            AND S.MES <= MONTH(@Hoje)
          GROUP BY S.ANO, S.MES
        ) AS M
      ) AS O
      OUTER APPLY
      (
        SELECT
          COUNT(*) AS outages,
          SUM(DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0) AS outageHours
        FROM dbo.PERF_DESLIG_FORCADO AS F
        WHERE F.ATIVO_UHE_ID = A.ATIVO_UHE_ID
          AND F.CONTABILIZADO_CTG = 1
          AND F.DATA_INICIO >= @InicioAno
          AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje)
      ) AS FO
      OUTER APPLY
      (
        SELECT TOP (1) LTRIM(RTRIM(S.ESTADO)) AS currentState
        FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
        WHERE S.UG_ID = A.ATIVO_UHE_ID
          AND S.INICIO <= @Agora
        ORDER BY S.TERMINO DESC, S.INICIO DESC
      ) AS LS
      OUTER APPLY
      (
        SELECT MIN(M.INICIO) AS nextStop
        FROM dbo.vPLAN_MANUTENCAO_UGS AS M
        WHERE M.UG_ID = A.ATIVO_UHE_ID
          AND M.INICIO >= @Hoje
          AND M.PLANO = 'sim'
      ) AS NM
      WHERE A.UHE_ID = @plantId
        AND G.PRODUCAO = 1
      ORDER BY A.NOME;

      SELECT
        SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN 1 ELSE 0 END) AS currentScheduled,
        SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN 1 ELSE 0 END) AS previousScheduled
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE UHE_ID = @plantId
        AND PLANO = 'sim'
        AND TIPO_ID IN (2, 3, 4, 5, 6, 7)
        AND ANO IN (YEAR(@Hoje), YEAR(@Hoje) - 1);

      ;WITH UltimaManutencao AS (
        SELECT PHM.*,
          ROW_NUMBER() OVER (PARTITION BY PHM.ATIVO_UHE_ID ORDER BY PHM.INICIO DESC) AS RN
        FROM dbo.PLAN_HORIMETRO_MANUTENCOES AS PHM
        WHERE PHM.TIPO_COD = 2
      )
      SELECT
        U.UP_COD AS UHE_ID,
        U.SIGLA AS UHE_SIGLA,
        U.NOME_CURTO AS UHE,
        UM.ATIVO_UHE_ID AS UG_ID,
        A.NOME AS UG,
        UM.INICIO,
        UM.TERMINO,
        UM.TIPO_COD,
        T.TIPO,
        UM.HORIMETRO
      FROM UltimaManutencao AS UM
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON UM.ATIVO_UHE_ID = A.ATIVO_UHE_ID
      INNER JOIN dbo.ENG_UHES AS U ON A.UHE_ID = U.UP_COD
      INNER JOIN dbo.PLAN_MANUTENCAO_TIPOS AS T ON UM.TIPO_COD = T.TIPO_ID
      WHERE UM.RN = 1 AND U.UP_COD = @plantId
      ORDER BY UM.INICIO DESC, A.NOME;

      SELECT YEAR(MAX(M.TERMINO)) AS lastModernization
      FROM dbo.PLAN_HORIMETRO_MANUTENCOES AS M
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = M.ATIVO_UHE_ID
      WHERE A.UHE_ID = @plantId
        AND M.TIPO_COD IN (2, 6)
        AND M.TERMINO < DATEADD(DAY, 1, @Hoje);

      SELECT MAX(
        CASE
          WHEN S.TERMINO <= @Agora THEN S.TERMINO
          ELSE S.INICIO
        END
      ) AS lastUpdate
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = S.UG_ID
      WHERE A.UHE_ID = @plantId
        AND S.INICIO <= @Agora;
    `);

  const metrics = result.recordsets[0]?.[0] || {};
  const seriesRows = result.recordsets[1] || [];
  const outageSummary = result.recordsets[2]?.[0] || {};
  const systems = result.recordsets[3] || [];
  const causes = result.recordsets[4] || [];
  const unitRows = result.recordsets[5] || [];
  const maintenance = result.recordsets[6]?.[0] || {};
  const modernizationRows = result.recordsets[7] || [];
  const lastModernization = result.recordsets[8]?.[0]?.lastModernization;
  const lastUpdate = result.recordsets[9]?.[0]?.lastUpdate;

  const availability = toPercentage(metrics.availability ?? metrics.availabilityIndex);
  const latestTarget = [...seriesRows].reverse().find((row) => nullableNumber(row.targetValue) !== null)?.targetValue;
  const target = toPercentage(latestTarget);
  const availabilityGap = availability !== null && target !== null ? availability - target : null;
  const forcedCount = nullableNumber(outageSummary.currentCount) ?? 0;
  const forcedHours = nullableNumber(outageSummary.currentHours) ?? 0;
  const scheduledCount = nullableNumber(maintenance.currentScheduled) ?? 0;

  const generators = unitRows.map((row) => ({
    unit: String(row.unitName || row.unitId || '—').trim(),
    power: formatNumber(row.power),
    type: plant.turbineModel || 'NA',
    status: String(row.currentState || 'Sem telemetria').trim() === 'LIG' ? 'Operação' : String(row.currentState || 'Sem telemetria').trim(),
    availability: formatPercent(row.availability),
    hours: formatNumber(row.operatingHours),
    outages: formatInteger(row.outages),
    outageHours: formatNumber(row.outageHours),
    mtbf: formatNumber(row.mtbf),
    nextStop: formatDatabaseDate(row.nextStop),
    online: String(row.currentState || '').trim().toUpperCase() === 'LIG',
    powerValue: nullableNumber(row.power) ?? 0,
    hoursValue: nullableNumber(row.operatingHours) ?? 0,
    outageHoursValue: nullableNumber(row.outageHours) ?? 0,
    outageCount: nullableNumber(row.outages) ?? 0,
    availabilityValue: toPercentage(row.availability)
  }));

  const totalPower = generators.reduce((sum, unit) => sum + unit.powerValue, 0);
  const onlinePower = generators.filter((unit) => unit.online).reduce((sum, unit) => sum + unit.powerValue, 0);
  const operatingUnits = generators.filter((unit) => unit.online).length;
  const operatingHours = generators.reduce((sum, unit) => sum + unit.hoursValue, 0);
  const generatorOutageHours = generators.reduce((sum, unit) => sum + unit.outageHoursValue, 0);
  const generatorOutages = generators.reduce((sum, unit) => sum + unit.outageCount, 0);
  const mtbf = generatorOutages ? operatingHours / generatorOutages : null;
  const mttr = generatorOutages ? generatorOutageHours / generatorOutages : null;
  const totalAvailabilityWeight = generators.reduce((sum, unit) => sum + (unit.availabilityValue === null ? 0 : unit.powerValue), 0);
  const weightedAvailability = totalAvailabilityWeight
    ? generators.reduce((sum, unit) => sum + (unit.availabilityValue === null ? 0 : unit.availabilityValue * unit.powerValue), 0) / totalAvailabilityWeight
    : availability;

  const type = String(plant.prefix || 'UHE').trim().toUpperCase();
  const displayName = `${type} ${plant.shortName || plant.name}`;
  const location = plant.address || plant.complexName || 'Localização não informada';
  const status = generators.length ? (operatingUnits ? 'EM OPERAÇÃO' : 'SEM GERAÇÃO') : 'ATIVA';
  const period = buildPeriodMetadata(referenceDate);

  return {
    meta: {
      id: plant.id,
      plant: displayName,
      company: plant.companyName || 'CTG Brasil',
      river: plant.river ? `Rio ${String(plant.river).replace(/^Rio\s+/i, '')}` : 'Rio não informado',
      city: location,
      locationLabel: plant.address ? 'Localização' : 'Complexo',
      onsLabel: plant.onsName ? 'ONS' : 'Sigla',
      onsCode: plant.onsName || plant.acronym || 'NA',
      status,
      installedPower: plant.installedPower,
      photoUrl: plant.hasPhoto ? `/api/settings/uhes/${encodeURIComponent(plant.id)}/photo` : null,
      lastUpdate: formatDateTime(lastUpdate),
      ...period
    },
    profile: [
      { icon: 'building-2', label: 'Tipo de Usina', value: type },
      { icon: 'zap', label: 'Potência Instalada', value: formatWithUnit(plant.installedPower, 'MW') },
      { icon: 'cpu', label: 'Nº de Unidades Geradoras', value: formatInteger(plant.generatingUnits) },
      { icon: 'calendar-days', label: 'Início da Operação', value: formatYear(plant.operationStart) },
      { icon: 'wrench', label: 'Última Modernização', value: formatYear(lastModernization) },
      { icon: 'chart-no-axes-combined', label: 'Garantia Física', value: formatWithUnit(plant.physicalGuarantee, 'MW médios') },
      { icon: 'columns-3', label: 'Queda Nominal', value: formatWithUnit(plant.nominalHead, 'm') },
      { icon: 'calendar-off', label: 'Fim da Concessão', value: formatYear(plant.concessionEnd) }
    ],
    kpis: [
      {
        label: 'Disponibilidade Atual (YTD)',
        value: formatPercent(availability),
        target: target === null ? '' : `Meta: ${formatPercent(target)}`,
        gap: availabilityGap === null ? '' : `Gap: ${availabilityGap >= 0 ? '+' : ''}${formatNumber(availabilityGap)} p.p.`,
        tone: availabilityGap === null || availabilityGap >= 0 ? 'green' : 'neutral'
      },
      { label: 'Indisp. Programada (YTD)', value: formatPercent(metrics.scheduledUnavailability), tone: 'neutral' },
      { label: 'Indisp. Forçada (YTD)', value: formatPercent(metrics.forcedUnavailability), tone: 'neutral' },
      { label: 'Horas Operadas (YTD)', value: formatNumber(operatingHours), unit: 'h', tone: 'neutral' },
      { label: 'Paradas Forçadas (YTD)', value: formatInteger(forcedCount), ...variation(forcedCount, outageSummary.previousCount) },
      { label: 'Horas de PF (YTD)', value: formatNumber(forcedHours), unit: 'h', ...variation(forcedHours, outageSummary.previousHours) },
      { label: 'Paradas Programadas (YTD)', value: formatInteger(scheduledCount), ...variation(scheduledCount, maintenance.previousScheduled) },
      { label: 'MTBF (YTD)', value: formatNumber(mtbf), unit: 'h' },
      { label: 'MTTR (YTD)', value: formatNumber(mttr), unit: 'h' }
    ],
    operational: [
      { label: 'Unidades em Operação', value: `${operatingUnits} / ${generators.length}`, accent: operatingUnits ? 'green' : '' },
      { label: 'Potência Disponível', value: formatWithUnit(onlinePower, 'MW'), percent: totalPower ? (onlinePower * 100) / totalPower : 0, accent: 'blue' },
      { label: 'Disponibilidade YTD', value: formatPercent(availability), percent: availability ?? 0, accent: 'blue' },
      { label: 'Indisponibilidade Forçada', value: formatPercent(metrics.forcedUnavailability) },
      { label: 'Manutenções Programadas', value: formatInteger(scheduledCount) },
      { label: 'Potência Instalada', value: formatWithUnit(plant.installedPower, 'MW'), percent: 100, accent: 'blue' }
    ],
    availability: {
      label: displayName,
      months: seriesRows.map((row) => new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(row.monthDate)).replace('.', '')),
      plant: seriesRows.map((row) => toPercentage(row.plantValue)),
      target: seriesRows.map((row) => toPercentage(row.targetValue)),
      company: seriesRows.map((row) => toPercentage(row.companyValue))
    },
    outages: {
      total: forcedCount,
      systems: systems.map((row) => ({ name: String(row.name).trim(), value: Number(row.value) || 0 })),
      causes: causes.map((row) => ({ name: String(row.name).trim(), value: Number(row.value) || 0 }))
    },
    generators: generators.map(({ online, powerValue, hoursValue, outageHoursValue, outageCount, availabilityValue, ...unit }) => unit),
    generatorTotals: {
      power: formatNumber(totalPower),
      availability: formatPercent(weightedAvailability),
      hours: formatNumber(operatingHours),
      outages: formatInteger(generatorOutages),
      outageHours: formatNumber(generatorOutageHours),
      mtbf: formatNumber(mtbf)
    },
    modernizations: modernizationRows.map((row) => ({
      year: row.TERMINO ? String(new Date(row.TERMINO).getUTCFullYear()) : '—',
      title: String(row.UG || row.UG_ID || 'UG não informada').trim(),
      type: String(row.TIPO || 'Modernização').trim(),
      start: formatDatabaseDate(row.INICIO),
      end: formatDatabaseDate(row.TERMINO),
      endDate: row.TERMINO ? new Date(row.TERMINO).toISOString().slice(0, 10) : null,
      horimeter: formatWithUnit(row.HORIMETRO, 'h')
    }))
  };
}

module.exports = { getPlantDashboard };
