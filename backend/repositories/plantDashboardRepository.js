const { sql, getPool } = require('../config/database');
const {
  formatYm,
  getOfficialMonthlyKpis,
  getOfficialPlantMetric,
  computeOfficialWeightedMetric
} = require('../services/officialKpiService');
const { getRealtimeStatus } = require('../services/ugRealtimeService');

const PLACEHOLDER_LABELS = new Set([
  '',
  'informacao nao disponivel',
  'informação não disponível',
  'nao informado',
  'não informado',
  'nao informada',
  'não informada',
  'n/a',
  '-'
]);

const SAGER_STATE_META = Object.freeze({
  LIG: { label: 'Operação', shortLabel: 'Gerando (LIG)', category: 'generating', tone: 'ok' },
  LCS: { label: 'Síncrono (LCS)', shortLabel: 'Comp. Síncrono (LCS)', category: 'sync', tone: 'info' },
  LCC: { label: 'Síncrono (LCC)', shortLabel: 'Comp. Síncrono (LCC)', category: 'sync', tone: 'info' },
  DCO: { label: 'Reserva (DCO)', shortLabel: 'Conv. Operativa (DCO)', category: 'standby', tone: 'neutral' },
  DPR: { label: 'Prog. (DPR)', shortLabel: 'Parada Programada (DPR)', category: 'scheduled', tone: 'warn' },
  DUR: { label: 'Urgência (DUR)', shortLabel: 'Deslig. Urgência (DUR)', category: 'scheduled', tone: 'warn' },
  DAU: { label: 'Forçada (DAU)', shortLabel: 'Deslig. Automático (DAU)', category: 'forced', tone: 'err' },
  DEM: { label: 'Emerg. (DEM)', shortLabel: 'Deslig. Emergência (DEM)', category: 'forced', tone: 'err' },
  DCA: { label: 'Agente (DCA)', shortLabel: 'Nec. Agente (DCA)', category: 'forced', tone: 'err' }
});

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

function normalizeLabel(value, fallback = 'Não classificado') {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;
  const folded = clean
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (PLACEHOLDER_LABELS.has(folded) || PLACEHOLDER_LABELS.has(clean.toLowerCase())) {
    return fallback;
  }
  return clean;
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

function formatPercent(value, fractionDigits = 2) {
  const number = toPercentage(value);
  return number === null ? 'NA' : `${formatNumber(number, fractionDigits)}%`;
}

function formatPercentValue(value, fractionDigits = 2) {
  const number = nullableNumber(value);
  return number === null ? 'NA' : `${formatNumber(number, fractionDigits)}%`;
}

function fractionToPercent(value) {
  const number = nullableNumber(value);
  return number === null ? null : number * 100;
}

function formatRatio(value, fractionDigits = 4) {
  const number = nullableNumber(value);
  return number === null ? 'NA' : formatNumber(number, fractionDigits);
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR').format(new Date(value));
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'UTC'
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
    trend: `vs ano ant.: ${change >= 0 ? '+' : ''}${formatNumber(change, 1)}%`,
    direction: improved ? 'down' : 'up'
  };
}

function formatSaoPauloDateTime(value) {
  if (value === null || value === undefined || value === '') return '—';
  const dt = typeof value === 'number' ? new Date(value * 1000) : new Date(value);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'America/Sao_Paulo'
  }).format(dt);
}

function getTodaySaoPauloIso() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function classifyPiUnitState(piUnit) {
  const status = String(piUnit?.status || '').trim().toLowerCase();
  const rawUpper = String(piUnit?.raw || '').trim().toUpperCase();
  if (status === 'operacao') {
    if (rawUpper.includes('COMPENSADOR')) {
      return {
        code: 'COMP',
        label: 'Compensador (PI)',
        shortLabel: `Em operação · ${piUnit.raw || 'COMPENSADOR'} (PI System)`,
        category: 'sync',
        piStatus: 'operacao',
        tone: 'info'
      };
    }
    return {
      code: 'OP',
      label: 'Em operação',
      shortLabel: `Em operação · ${piUnit.raw || 'ACOPLADO'} (PI System)`,
      category: 'generating',
      piStatus: 'operacao',
      tone: 'ok'
    };
  }
  if (status === 'parada') {
    return {
      code: 'PAR',
      label: 'Parada',
      shortLabel: `Parada · ${piUnit.raw || 'PARADO'} (PI System)`,
      category: 'stopped',
      piStatus: 'parada',
      tone: 'neutral'
    };
  }
  if (status === 'indefinido') {
    return {
      code: 'IND',
      label: 'Indefinida',
      shortLabel: `Indefinida · ${piUnit.raw || 'INDEFINIDO'} (PI System)`,
      category: 'unknown',
      piStatus: 'indefinido',
      tone: 'warn'
    };
  }
  if (status === 'invalidos') {
    return {
      code: 'INV',
      label: 'Dados inválidos',
      shortLabel: `Dados inválidos · ${piUnit.raw || 'Bad'} (PI System)`,
      category: 'unknown',
      piStatus: 'invalidos',
      tone: 'err'
    };
  }
  return {
    code: '',
    label: 'Sem dados',
    shortLabel: 'Sem dados no PI System',
    category: 'unknown',
    piStatus: 'sem_dados',
    tone: 'neutral'
  };
}

function summarizeUnitNames(units, limit = 8) {
  if (!units.length) return 'Nenhuma';
  const names = units.map((u) => u.unit);
  if (names.length <= limit) return names.join(', ');
  return `${names.slice(0, limit).join(', ')} (+${names.length - limit})`;
}

async function loadPlantPiRealtime(plantId, referenceDate = null) {
  if (referenceDate && referenceDate !== getTodaySaoPauloIso()) return null;
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT || process.execArgv?.includes('--test')) return null;
  try {
    const realtime = await getRealtimeStatus([Number(plantId)]);
    if (!realtime || !Array.isArray(realtime.units) || !realtime.units.length) return null;
    const byUnitId = new Map();
    for (const unit of realtime.units) {
      if (unit?.unitId != null) byUnitId.set(Number(unit.unitId), unit);
    }
    return {
      connection: realtime.connection || 'waiting',
      coveredUntil: realtime.coveredUntil ?? null,
      refreshedAt: realtime.refreshedAt ?? null,
      byUnitId
    };
  } catch {
    return null;
  }
}

function classifyUnitState(rawState) {
  const code = String(rawState || '').trim().toUpperCase();
  if (!code) {
    return { code: '', label: 'Sem telemetria', shortLabel: 'Sem telemetria', category: 'unknown', tone: 'neutral' };
  }
  const meta = SAGER_STATE_META[code];
  if (meta) return { code, ...meta };
  return { code, label: code, shortLabel: code, category: 'other', tone: 'neutral' };
}

function mergeNormalizedBuckets(rows = []) {
  const acc = new Map();
  for (const row of rows) {
    const name = normalizeLabel(row.name, 'Não classificado');
    const prev = acc.get(name) || { name, value: 0, hours: 0 };
    prev.value += Number(row.value) || 0;
    prev.hours += nullableNumber(row.hours) ?? 0;
    acc.set(name, prev);
  }
  return [...acc.values()]
    .sort((a, b) => (b.value - a.value) || (b.hours - a.hours) || a.name.localeCompare(b.name, 'pt-BR'))
    .slice(0, 5)
    .map((entry) => ({
      name: entry.name,
      value: entry.value,
      hours: Number(entry.hours.toFixed(2))
    }));
}

/**
 * Carrega, em uma única ida ao SQL Server, os indicadores usados no detalhe de uma UHE.
 * Alinhado com a fonte oficial de 60 meses (Visão CTG, Forecast e Simulador FID),
 * com as horas em serviço SAGER (Análise de Falhas) e com Planejamento/Riscos.
 */
async function getPlantDashboard(plant, referenceDate = null, options = {}) {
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

      -- [0] Métricas consolidadas SQL (fallback quando 60m oficial não estiver disponível)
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

      -- Materializa desligamentos forçados da UHE (2 anos) uma única vez
      SELECT
        F.ATIVO_UHE_ID,
        F.DATA_INICIO,
        F.DATA_FINAL,
        F.SISTEMA_ID,
        F.CAUSA_RAIZ_TIPO_ID
      INTO #PlantOutages
      FROM dbo.PERF_DESLIG_FORCADO AS F
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = F.ATIVO_UHE_ID
      WHERE A.UHE_ID = @plantId
        AND F.CONTABILIZADO_CTG = 1
        AND F.DATA_INICIO >= @InicioAnoAnterior
        AND F.DATA_INICIO < DATEADD(DAY, 1, @Hoje);

      -- [1] Série mensal de 13 meses (ID, FID e Metas 80/100/120%)
      ;WITH Meses AS
      (
        SELECT @InicioSerie AS monthDate
        UNION ALL
        SELECT DATEADD(MONTH, 1, monthDate)
        FROM Meses
        WHERE monthDate < DATEFROMPARTS(YEAR(@Hoje), MONTH(@Hoje), 1)
      ),
      KpiPlant AS
      (
        SELECT ANO, MES,
          [ID %], [ID GOAL 80%], [ID GOAL 100%], [ID GOAL 120%],
          FID, [FID GOAL 80%], [FID GOAL 100%], [FID GOAL 120%],
          ROW_NUMBER() OVER (PARTITION BY ANO, MES ORDER BY UHE_ID) AS rn
        FROM dbo.vPERF_KPI_PARAMETROS_MENSAL
        WHERE UHE_ID = @plantId
          AND ANO BETWEEN YEAR(@InicioSerie) AND YEAR(@Hoje)
      ),
      KpiCtg AS
      (
        SELECT ANO, MES, [ID %], FID,
          ROW_NUMBER() OVER (PARTITION BY ANO, MES ORDER BY CASE WHEN UHE_ID = 0 THEN 0 ELSE 1 END) AS rn
        FROM dbo.vPERF_KPI_PARAMETROS_MENSAL
        WHERE (UHE_ID = 0 OR UPPER(LTRIM(RTRIM(UHE_SIGLA))) = 'CTG')
          AND ANO BETWEEN YEAR(@InicioSerie) AND YEAR(@Hoje)
      )
      SELECT
        M.monthDate,
        P.[ID %] AS plantValue,
        P.[ID GOAL 100%] AS targetValue,
        P.[ID GOAL 80%] AS target80Value,
        P.[ID GOAL 120%] AS target120Value,
        C.[ID %] AS companyValue,
        P.FID AS fidPlantValue,
        P.[FID GOAL 100%] AS fidTargetValue,
        P.[FID GOAL 80%] AS fidTarget80Value,
        P.[FID GOAL 120%] AS fidTarget120Value,
        C.FID AS fidCompanyValue
      FROM Meses AS M
      LEFT JOIN KpiPlant AS P ON P.ANO = YEAR(M.monthDate) AND P.MES = MONTH(M.monthDate) AND P.rn = 1
      LEFT JOIN KpiCtg AS C ON C.ANO = YEAR(M.monthDate) AND C.MES = MONTH(M.monthDate) AND C.rn = 1
      ORDER BY M.monthDate
      OPTION (MAXRECURSION 20);

      -- [2] Resumo de paradas forçadas YTD vs ano anterior (CONTABILIZADO_CTG = 1)
      SELECT
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAno THEN 1 ELSE 0 END) AS currentCount,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAnoAnterior AND F.DATA_INICIO < @FimReferenciaAnterior THEN 1 ELSE 0 END) AS previousCount,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAno
          THEN DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0 ELSE 0 END) AS currentHours,
        SUM(CASE WHEN F.DATA_INICIO >= @InicioAnoAnterior AND F.DATA_INICIO < @FimReferenciaAnterior
          THEN DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @FimReferenciaAnterior THEN @FimReferenciaAnterior ELSE F.DATA_FINAL END) / 60.0 ELSE 0 END) AS previousHours
      FROM #PlantOutages AS F;

      -- [3] Top sistemas ofensores YTD (com contagem e horas)
      SELECT
        COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não classificado') AS name,
        COUNT(*) AS value,
        SUM(DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0) AS hours
      FROM #PlantOutages AS F
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_SISTEMAS AS M ON M.SISTEMA_ID = F.SISTEMA_ID
      WHERE F.DATA_INICIO >= @InicioAno
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(M.SISTEMA_PT)), ''), N'Não classificado')
      ORDER BY COUNT(*) DESC, hours DESC, name;

      -- [4] Top causas raiz YTD (com contagem e horas)
      SELECT
        COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não classificado') AS name,
        COUNT(*) AS value,
        SUM(DATEDIFF(MINUTE, F.DATA_INICIO, CASE WHEN F.DATA_FINAL IS NULL OR F.DATA_FINAL > @Agora THEN @Agora ELSE F.DATA_FINAL END) / 60.0) AS hours
      FROM #PlantOutages AS F
      LEFT JOIN dbo.PERF_DESLIG_FORCADO_CAUSA_RAIZ AS C ON C.CAUSA_RAIZ_TIPO_ID = F.CAUSA_RAIZ_TIPO_ID
      WHERE F.DATA_INICIO >= @InicioAno
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(C.CAUSA_RAIZ_TIPO_PT)), ''), N'Não classificado')
      ORDER BY COUNT(*) DESC, hours DESC, name;

      -- [5] Detalhamento por Unidade Geradora (HS SAGER alinhado à Análise de Falhas; próxima parada sem HDF/HEDF)
      ;WITH UnitSagerMensal AS
      (
        SELECT
          S.UG_ID,
          S.ANO,
          S.MES,
          MAX(ISNULL(S.HP, 0)) AS availableHours,
          SUM(ISNULL(S.HDF, 0) + ISNULL(S.HEDF, 0)) AS forcedHours,
          SUM(ISNULL(S.HDP, 0) + ISNULL(S.HEDP, 0)) AS scheduledHours,
          SUM(ISNULL(S.HDF, 0) + ISNULL(S.HEDF, 0) + ISNULL(S.HS, 0) + ISNULL(S.HDCE, 0) + ISNULL(S.HRD, 0)) AS teifaDenHours,
          SUM(ISNULL(S.HS, 0)) AS hsHours,
          SUM(CASE WHEN UPPER(LTRIM(RTRIM(S.ESTADO))) IN ('LIG', 'LCS', 'LCC')
            THEN DATEDIFF(SECOND, S.INICIO, CASE WHEN S.TERMINO > @Agora THEN @Agora ELSE S.TERMINO END) / 3600.0 ELSE 0 END) AS fallbackServiceHours
        FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
        WHERE S.UHE_ID = @plantId
          AND S.ANO = YEAR(@Hoje)
          AND S.MES <= MONTH(@Hoje)
          AND S.INICIO < @Agora
        GROUP BY S.UG_ID, S.ANO, S.MES
      ),
      UnitSagerAgg AS
      (
        SELECT
          UG_ID,
          SUM(availableHours) AS availableHours,
          SUM(forcedHours) AS forcedHours,
          SUM(scheduledHours) AS scheduledHours,
          SUM(teifaDenHours) AS teifaDenHours,
          CASE WHEN SUM(hsHours) > 0 THEN SUM(hsHours) ELSE SUM(fallbackServiceHours) END AS operatingHours
        FROM UnitSagerMensal
        GROUP BY UG_ID
      ),
      UnitOutages AS
      (
        SELECT
          ATIVO_UHE_ID,
          COUNT(*) AS outages,
          SUM(DATEDIFF(MINUTE, DATA_INICIO, CASE WHEN DATA_FINAL IS NULL OR DATA_FINAL > @Agora THEN @Agora ELSE DATA_FINAL END) / 60.0) AS outageHours
        FROM #PlantOutages
        WHERE DATA_INICIO >= @InicioAno
        GROUP BY ATIVO_UHE_ID
      ),
      UnitLastState AS
      (
        SELECT S.UG_ID, LTRIM(RTRIM(S.ESTADO)) AS currentState,
          ROW_NUMBER() OVER (PARTITION BY S.UG_ID ORDER BY S.TERMINO DESC, S.INICIO DESC) AS rn
        FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
        WHERE S.UHE_ID = @plantId
          AND S.INICIO <= @Agora
      ),
      UnitNextStop AS
      (
        SELECT
          M.UG_ID,
          M.INICIO AS nextStop,
          M.TERMINO AS nextStopEnd,
          LTRIM(RTRIM(M.TIPO)) AS nextStopType,
          LTRIM(RTRIM(M.STATUS)) AS nextStopStatus,
          LTRIM(RTRIM(M.DESCRICAO)) AS nextStopDescription,
          ROW_NUMBER() OVER (PARTITION BY M.UG_ID ORDER BY M.INICIO ASC, M.PLAN_ID ASC) AS rn
        FROM dbo.vPLAN_MANUTENCAO_UGS AS M
        WHERE M.UHE_ID = @plantId
          AND M.INICIO >= @Hoje
          AND M.PLANO = 'sim'
          AND UPPER(LTRIM(RTRIM(ISNULL(M.STATUS, '')))) NOT LIKE 'CANCELAD%'
          AND UPPER(LTRIM(RTRIM(ISNULL(M.TIPO, '')))) NOT IN ('HDF', 'HEDF')
      )
      SELECT
        A.ATIVO_UHE_ID AS unitId,
        A.NOME AS unitName,
        G.POTENCIA AS power,
        G.PRODUCAO AS production,
        G.MODERNIZADA AS modernized,
        G.CHT_ATUAL AS horimeter,
        CASE
          WHEN O.availableHours IS NULL OR O.availableHours = 0 OR O.teifaDenHours = 0 THEN NULL
          ELSE 100.0
            * (1.0 - O.forcedHours / NULLIF(O.teifaDenHours, 0))
            * (1.0 - O.scheduledHours / NULLIF(O.availableHours, 0))
        END AS availability,
        COALESCE(G.POTENCIA, 1.0) * O.forcedHours AS teifaNum,
        COALESCE(G.POTENCIA, 1.0) * O.teifaDenHours AS teifaDen,
        COALESCE(G.POTENCIA, 1.0) * O.scheduledHours AS teipNum,
        COALESCE(G.POTENCIA, 1.0) * O.availableHours AS teipDen,
        O.forcedHours AS sagerForcedHours,
        O.scheduledHours AS sagerScheduledHours,
        O.operatingHours,
        ISNULL(FO.outages, 0) AS outages,
        ISNULL(FO.outageHours, 0) AS outageHours,
        CASE WHEN ISNULL(FO.outages, 0) = 0 THEN NULL ELSE O.operatingHours / FO.outages END AS mtbf,
        CASE WHEN ISNULL(FO.outages, 0) = 0 THEN NULL ELSE FO.outageHours / FO.outages END AS mttr,
        LS.currentState,
        NM.nextStop,
        NM.nextStopEnd,
        NM.nextStopType,
        NM.nextStopStatus,
        NM.nextStopDescription
      FROM dbo.ENG_ATIVOS_UHE AS A
      INNER JOIN dbo.ENG_UGS AS G ON G.UG_COD = A.ATIVO_UHE_ID
      LEFT JOIN UnitSagerAgg AS O ON O.UG_ID = A.ATIVO_UHE_ID
      LEFT JOIN UnitOutages AS FO ON FO.ATIVO_UHE_ID = A.ATIVO_UHE_ID
      LEFT JOIN UnitLastState AS LS ON LS.UG_ID = A.ATIVO_UHE_ID AND LS.rn = 1
      LEFT JOIN UnitNextStop AS NM ON NM.UG_ID = A.ATIVO_UHE_ID AND NM.rn = 1
      WHERE A.UHE_ID = @plantId
        AND G.PRODUCAO = 1
      ORDER BY A.NOME;

      -- [6] Manutenções programadas do ano (mesmo critério da Visão CTG: executadas / executando / planejadas)
      SELECT
        SUM(CASE WHEN ANO = YEAR(@Hoje) AND MES <= MONTH(@Hoje) THEN 1 ELSE 0 END) AS currentScheduled,
        SUM(CASE WHEN ANO = YEAR(@Hoje) - 1 AND MES <= MONTH(@Hoje) THEN 1 ELSE 0 END) AS previousScheduled,
        SUM(CASE WHEN ANO = YEAR(@Hoje) THEN 1 ELSE 0 END) AS totalYearScheduled,
        SUM(CASE WHEN ANO = YEAR(@Hoje) AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) = 'EXECUTADO' THEN 1 ELSE 0 END) AS executedScheduled,
        SUM(CASE WHEN ANO = YEAR(@Hoje) AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) <> 'EXECUTADO' AND @Hoje BETWEEN INICIO AND TERMINO THEN 1 ELSE 0 END) AS runningScheduled
      FROM dbo.vPLAN_MANUTENCAO_UGS
      WHERE UHE_ID = @plantId
        AND PLANO = 'sim'
        AND UPPER(LTRIM(RTRIM(ISNULL(STATUS, '')))) NOT LIKE 'CANCELAD%'
        AND TIPO_ID IN (2, 3, 4, 5, 6, 7)
        AND ANO IN (YEAR(@Hoje), YEAR(@Hoje) - 1);

      -- [7] Última modernização cadastrada por UG
      ;WITH UltimaManutencao AS (
        SELECT PHM.*, A.NOME AS UG_NOME,
          ROW_NUMBER() OVER (PARTITION BY PHM.ATIVO_UHE_ID ORDER BY PHM.INICIO DESC) AS RN
        FROM dbo.PLAN_HORIMETRO_MANUTENCOES AS PHM
        INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON PHM.ATIVO_UHE_ID = A.ATIVO_UHE_ID
        WHERE PHM.TIPO_COD = 2 AND A.UHE_ID = @plantId
      )
      SELECT
        U.UP_COD AS UHE_ID,
        U.SIGLA AS UHE_SIGLA,
        U.NOME_CURTO AS UHE,
        UM.ATIVO_UHE_ID AS UG_ID,
        UM.UG_NOME AS UG,
        UM.INICIO,
        UM.TERMINO,
        UM.TIPO_COD,
        T.TIPO,
        UM.HORIMETRO
      FROM UltimaManutencao AS UM
      INNER JOIN dbo.ENG_UHES AS U ON U.UP_COD = @plantId
      INNER JOIN dbo.PLAN_MANUTENCAO_TIPOS AS T ON UM.TIPO_COD = T.TIPO_ID
      WHERE UM.RN = 1
      ORDER BY UM.INICIO DESC, UM.UG_NOME;

      -- [8] Ano da última modernização concluída
      SELECT YEAR(MAX(M.TERMINO)) AS lastModernization
      FROM dbo.PLAN_HORIMETRO_MANUTENCOES AS M
      INNER JOIN dbo.ENG_ATIVOS_UHE AS A ON A.ATIVO_UHE_ID = M.ATIVO_UHE_ID
      WHERE A.UHE_ID = @plantId
        AND M.TIPO_COD IN (2, 6)
        AND M.TERMINO < DATEADD(DAY, 1, @Hoje);

      -- [9] Última atualização SAGER da UHE
      SELECT MAX(
        CASE
          WHEN S.TERMINO <= @Agora THEN S.TERMINO
          ELSE S.INICIO
        END
      ) AS lastUpdate
      FROM dbo.vPERF_ONS_SAGER_PARAMETROS AS S
      WHERE S.UHE_ID = @plantId
        AND S.INICIO <= @Agora;

      -- [10] Pesos ONS para ponderação CTG
      SELECT UP_COD AS id, CAST(POTENCIA_ONS AS float) AS weight
      FROM dbo.ENG_UHES
      WHERE ATIVO = 1 AND POTENCIA_ONS > 0;

      -- [11] Metas anuais CTG da UHE (80% / 100% / 120% para ID e FID)
      SELECT TOP (1)
        CAST([ID GOAL 80%] AS float) AS goal80,
        CAST([ID GOAL 100%] AS float) AS goal100,
        CAST([ID GOAL 120%] AS float) AS goal120,
        CAST([FID GOAL 80%] AS float) AS fidGoal80,
        CAST([FID GOAL 100%] AS float) AS fidGoal100,
        CAST([FID GOAL 120%] AS float) AS fidGoal120
      FROM dbo.PERF_METAS_CTG
      WHERE UHE_ID = @plantId
        AND ANO = YEAR(@Hoje);

      -- [12] Gestão de Riscos (desvios abertos e críticos — mesmo critério da Visão CTG)
      SELECT
        COUNT(*) AS totalOpen,
        SUM(CASE WHEN R.CRITICIDADE = 1 THEN 1 ELSE 0 END) AS criticalOpen,
        SUM(CASE WHEN R.CRITICIDADE = 1 AND R.ESPECIALIDADE_ID = 1 THEN 1 ELSE 0 END) AS critEletr,
        SUM(CASE WHEN R.CRITICIDADE = 1 AND R.ESPECIALIDADE_ID = 2 THEN 1 ELSE 0 END) AS critMec
      FROM dbo.vPERF_CONTROLE_RISCOS AS R
      INNER JOIN dbo.ENG_UHES AS U
        ON UPPER(LTRIM(RTRIM(U.SIGLA))) = UPPER(LTRIM(RTRIM(R.UHE)))
      WHERE U.UP_COD = @plantId
        AND R.STATUS = 'em aberto';

      DROP TABLE #PlantOutages;
    `);

  const metrics = { ...(result.recordsets[0]?.[0] || {}) };
  let seriesRows = result.recordsets[1] || [];
  const outageSummary = result.recordsets[2]?.[0] || {};
  const systemsRaw = result.recordsets[3] || [];
  const causesRaw = result.recordsets[4] || [];
  const unitRows = result.recordsets[5] || [];
  const maintenance = result.recordsets[6]?.[0] || {};
  const modernizationRows = result.recordsets[7] || [];
  const lastModernization = result.recordsets[8]?.[0]?.lastModernization;
  const lastUpdate = result.recordsets[9]?.[0]?.lastUpdate;
  const onsPlants = result.recordsets[10] || [];
  const plantGoalsRow = result.recordsets[11]?.[0] || {};
  const risksRow = result.recordsets[12]?.[0] || {};

  const refDateObj = referenceDate ? new Date(`${referenceDate}T12:00:00Z`) : new Date();
  const refYear = refDateObj.getUTCFullYear();
  const refMonth = refDateObj.getUTCMonth() + 1;
  const [official, piRealtime] = await Promise.all([
    getOfficialMonthlyKpis({ referenceYear: refYear }).catch(() => null),
    typeof options.realtimeProvider === 'function'
      ? options.realtimeProvider(plant.id, referenceDate)
      : loadPlantPiRealtime(plant.id, referenceDate)
  ]);
  let officialIdRef = null;
  let hasOfficial60m = false;

  if (official) {
    const refMetric = getOfficialPlantMetric(official, plant.id, formatYm(refYear, refMonth));
    if (refMetric) {
      if (refMetric.id_verificado !== null && refMetric.id_verificado !== undefined) {
        metrics.availabilityIndex = refMetric.id_verificado;
        hasOfficial60m = true;
      }
      if (refMetric.fid_bruto !== null && refMetric.fid_bruto !== undefined) {
        metrics.fid = refMetric.fid_bruto;
      }
      if (refMetric.teifa !== null && refMetric.teifa !== undefined) {
        metrics.teifa = refMetric.teifa;
      }
      if (refMetric.teip !== null && refMetric.teip !== undefined) {
        metrics.teip = refMetric.teip;
      }
      if (refMetric.id_referencia !== null && refMetric.id_referencia !== undefined) {
        officialIdRef = refMetric.id_referencia;
      }
    }
    seriesRows = seriesRows.map((row) => {
      const dt = row.monthDate ? new Date(row.monthDate) : null;
      if (!dt || Number.isNaN(dt.getTime())) return row;
      const ym = formatYm(dt.getUTCFullYear(), dt.getUTCMonth() + 1);
      const plantMetric = getOfficialPlantMetric(official, plant.id, ym);
      const companyIdMetric = computeOfficialWeightedMetric(official, onsPlants, ym, 'id_verificado');
      const companyFidMetric = computeOfficialWeightedMetric(official, onsPlants, ym, 'fid_bruto');
      return {
        ...row,
        plantValue: plantMetric?.id_verificado != null ? plantMetric.id_verificado * 100 : row.plantValue,
        companyValue: companyIdMetric != null ? companyIdMetric * 100 : row.companyValue,
        fidPlantValue: plantMetric?.fid_bruto != null ? plantMetric.fid_bruto : row.fidPlantValue,
        fidCompanyValue: companyFidMetric != null ? companyFidMetric : row.fidCompanyValue
      };
    });
  }

  // Unidades Geradoras: situação em tempo real via PI System (mesma fonte de "Fator Utilização UGs")
  // com fallback para último estado SAGER em datas históricas ou indisponibilidade do PI.
  const matchedPiUnitsCount = piRealtime
    ? unitRows.filter((row) => piRealtime.byUnitId.has(Number(row.unitId))).length
    : 0;
  const usePiRealtime = Boolean(piRealtime && matchedPiUnitsCount > 0);
  const piUpdatedLabel = usePiRealtime
    ? formatSaoPauloDateTime(piRealtime.coveredUntil ?? piRealtime.refreshedAt)
    : null;

  const generators = unitRows.map((row) => {
    const piUnit = usePiRealtime ? piRealtime.byUnitId.get(Number(row.unitId)) : null;
    const state = piUnit ? classifyPiUnitState(piUnit) : classifyUnitState(row.currentState);
    const hasNextStop = Boolean(row.nextStop);
    const nextStopMeta = hasNextStop ? {
      start: formatDatabaseDate(row.nextStop),
      end: formatDatabaseDate(row.nextStopEnd || row.nextStop),
      type: String(row.nextStopType || 'Programada').trim(),
      status: String(row.nextStopStatus || 'Planejado').trim(),
      description: String(row.nextStopDescription || '').trim()
    } : null;

    const effectiveHorimeter = piUnit?.horimeter != null && Number(piUnit.horimeter) > 0
      ? Number(piUnit.horimeter)
      : (row.horimeter != null && Number(row.horimeter) > 0 ? Number(row.horimeter) : null);

    const fallbackUnitPower = nullableNumber(piUnit?.powerMw)
      ?? (nullableNumber(plant.installedPower) && unitRows.length ? plant.installedPower / unitRows.length : null);
    const unitPowerNumber = nullableNumber(row.power) > 0 ? nullableNumber(row.power) : fallbackUnitPower;

    return {
      unit: String(row.unitName || row.unitId || '—').trim(),
      power: formatNumber(unitPowerNumber),
      type: plant.turbineModel || 'NA',
      modernized: Boolean(row.modernized),
      status: state.label,
      statusCode: state.code,
      statusShortLabel: state.shortLabel,
      statusCategory: state.category,
      statusTone: state.tone,
      statusSource: piUnit ? 'PI' : 'SAGER',
      piStatus: piUnit ? state.piStatus : null,
      piRaw: piUnit?.raw || null,
      piStateSince: piUnit?.stateSince ? formatSaoPauloDateTime(piUnit.stateSince) : null,
      piFactor: piUnit?.factor != null && Number.isFinite(Number(piUnit.factor)) ? Number(piUnit.factor) : null,
      availability: formatPercent(row.availability),
      hours: formatNumber(row.operatingHours),
      outages: formatInteger(row.outages),
      outageHours: formatNumber(row.outageHours),
      mtbf: formatNumber(row.mtbf),
      mttr: formatNumber(row.mttr),
      horimeter: effectiveHorimeter !== null ? formatNumber(effectiveHorimeter, 0) : 'NA',
      nextStop: formatDatabaseDate(row.nextStop),
      nextStopMeta,
      powerValue: unitPowerNumber ?? 0,
      hoursValue: nullableNumber(row.operatingHours) ?? 0,
      outageHoursValue: nullableNumber(row.outageHours) ?? 0,
      outageCount: nullableNumber(row.outages) ?? 0,
      availabilityValue: toPercentage(row.availability),
      teifaNum: nullableNumber(row.teifaNum) ?? 0,
      teifaDen: nullableNumber(row.teifaDen) ?? 0,
      teipNum: nullableNumber(row.teipNum) ?? 0,
      teipDen: nullableNumber(row.teipDen) ?? 0,
      sagerForcedHours: nullableNumber(row.sagerForcedHours) ?? 0,
      sagerScheduledHours: nullableNumber(row.sagerScheduledHours) ?? 0
    };
  });

  const totalPower = generators.reduce((sum, unit) => sum + unit.powerValue, 0);
  const generatingUnitsList = generators.filter((unit) => unit.statusCategory === 'generating');
  const syncUnitsList = generators.filter((unit) => unit.statusCategory === 'sync');
  const standbyUnitsList = generators.filter((unit) => unit.statusCategory === 'standby');
  const stoppedPiUnitsList = generators.filter((unit) => unit.statusCategory === 'stopped');
  const unknownPiUnitsList = generators.filter((unit) => unit.statusCategory === 'unknown');
  const scheduledStopUnits = generators.filter((unit) => unit.statusCategory === 'scheduled');
  const forcedStopUnits = generators.filter((unit) => unit.statusCategory === 'forced');

  const operatingUnitsList = [...generatingUnitsList, ...syncUnitsList];
  const synchronizedUnits = operatingUnitsList.length;
  const availableUnitsList = usePiRealtime
    ? operatingUnitsList
    : [...generatingUnitsList, ...syncUnitsList, ...standbyUnitsList];
  const stoppedUnitsCount = usePiRealtime
    ? stoppedPiUnitsList.length
    : (scheduledStopUnits.length + forcedStopUnits.length);

  const generatingPower = generatingUnitsList.reduce((sum, unit) => sum + unit.powerValue, 0);
  const syncPower = syncUnitsList.reduce((sum, unit) => sum + unit.powerValue, 0);
  const availablePower = availableUnitsList.reduce((sum, unit) => sum + unit.powerValue, 0);
  const operatingHours = generators.reduce((sum, unit) => sum + unit.hoursValue, 0);
  const generatorOutageHours = generators.reduce((sum, unit) => sum + unit.outageHoursValue, 0);
  const generatorOutages = generators.reduce((sum, unit) => sum + unit.outageCount, 0);
  const totalSagerForcedHours = generators.reduce((sum, unit) => sum + unit.sagerForcedHours, 0);
  const totalSagerScheduledHours = generators.reduce((sum, unit) => sum + unit.sagerScheduledHours, 0);

  // Acumulado SAGER YTD ponderado por potência efetiva (mesmo método ONS)
  const sumTeifaNum = generators.reduce((sum, unit) => sum + unit.teifaNum, 0);
  const sumTeifaDen = generators.reduce((sum, unit) => sum + unit.teifaDen, 0);
  const sumTeipNum = generators.reduce((sum, unit) => sum + unit.teipNum, 0);
  const sumTeipDen = generators.reduce((sum, unit) => sum + unit.teipDen, 0);
  const ytdTeifaPct = sumTeifaDen > 0 ? (sumTeifaNum / sumTeifaDen) * 100 : fractionToPercent(metrics.forcedUnavailability);
  const ytdTeipPct = sumTeipDen > 0 ? (sumTeipNum / sumTeipDen) * 100 : fractionToPercent(metrics.scheduledUnavailability);
  const weightedYtdAvailability = sumTeifaDen > 0 && sumTeipDen > 0
    ? 100 * (1 - sumTeifaNum / sumTeifaDen) * (1 - sumTeipNum / sumTeipDen)
    : toPercentage(metrics.availability);

  // Indicadores oficiais de 60 meses (alinhados com Visão CTG, Forecast e Simulador FID)
  const officialIdPct = toPercentage(metrics.availabilityIndex);
  const officialIdRefPct = toPercentage(officialIdRef);
  const primaryAvailabilityPct = officialIdPct ?? weightedYtdAvailability;
  const is60mAvailability = officialIdPct !== null;

  const latestTarget100 = nullableNumber(plantGoalsRow.goal100)
    ?? [...seriesRows].reverse().find((row) => nullableNumber(row.targetValue) !== null)?.targetValue;
  const latestTarget80 = nullableNumber(plantGoalsRow.goal80)
    ?? [...seriesRows].reverse().find((row) => nullableNumber(row.target80Value) !== null)?.target80Value;
  const latestTarget120 = nullableNumber(plantGoalsRow.goal120)
    ?? [...seriesRows].reverse().find((row) => nullableNumber(row.target120Value) !== null)?.target120Value;

  const target80 = toPercentage(latestTarget80);
  const target100 = toPercentage(latestTarget100);
  const target120 = toPercentage(latestTarget120);
  const availabilityGap = primaryAvailabilityPct !== null && target100 !== null
    ? primaryAvailabilityPct - target100
    : null;

  const idTone = (() => {
    if (primaryAvailabilityPct === null) return 'neutral';
    if (target120 !== null && primaryAvailabilityPct >= target120) return 'green';
    if (target100 !== null && primaryAvailabilityPct >= target100) return 'green';
    if (target80 !== null && primaryAvailabilityPct >= target80) return 'warn';
    if (target100 !== null) return 'red';
    return 'neutral';
  })();

  const idBadge = (() => {
    if (primaryAvailabilityPct === null || target100 === null) return 'Sem meta';
    if (target120 !== null && primaryAvailabilityPct >= target120) return 'Acima Meta 120%';
    if (primaryAvailabilityPct >= target100) return 'Acima Meta 100%';
    if (target80 !== null && primaryAvailabilityPct >= target80) return 'Faixa 80%–100%';
    return 'Abaixo Meta 80%';
  })();

  const fidValue = nullableNumber(metrics.fid);
  const fidGoal80 = nullableNumber(plantGoalsRow.fidGoal80)
    ?? [...seriesRows].reverse().find((row) => nullableNumber(row.fidTarget80Value) !== null)?.fidTarget80Value;
  const fidGoal100 = nullableNumber(plantGoalsRow.fidGoal100)
    ?? [...seriesRows].reverse().find((row) => nullableNumber(row.fidTargetValue) !== null)?.fidTargetValue;
  const fidGoal120 = nullableNumber(plantGoalsRow.fidGoal120)
    ?? [...seriesRows].reverse().find((row) => nullableNumber(row.fidTarget120Value) !== null)?.fidTarget120Value;
  const validFidGoal100 = fidGoal100 != null && fidGoal100 > 0 ? fidGoal100 : null;
  const validFidGoal80 = fidGoal80 != null && fidGoal80 > 0 ? fidGoal80 : null;
  const validFidGoal120 = fidGoal120 != null && fidGoal120 > 0 ? fidGoal120 : null;
  const fidRefTarget = validFidGoal100 ?? 1.0;
  const fidGap = fidValue !== null ? fidValue - fidRefTarget : null;
  const fidTone = (() => {
    if (fidValue === null) return 'neutral';
    if (validFidGoal100 !== null) {
      if (fidValue >= validFidGoal100) return 'green';
      if (fidValue >= 1.0) return 'warn';
      return 'red';
    }
    return fidValue >= 1.0 ? 'green' : 'red';
  })();

  const teip60mPct = fractionToPercent(metrics.teip);
  const teifa60mPct = fractionToPercent(metrics.teifa);
  const primaryTeipPct = teip60mPct ?? ytdTeipPct;
  const primaryTeifaPct = teifa60mPct ?? ytdTeifaPct;

  const forcedCount = nullableNumber(outageSummary.currentCount) ?? 0;
  const previousForcedCount = nullableNumber(outageSummary.previousCount);
  const forcedHours = nullableNumber(outageSummary.currentHours) ?? 0;
  const previousForcedHours = nullableNumber(outageSummary.previousHours);

  const mtbf = forcedCount > 0 ? operatingHours / forcedCount : null;
  const mttr = forcedCount > 0 ? forcedHours / forcedCount : null;

  const scheduledYtdCount = nullableNumber(maintenance.currentScheduled) ?? 0;
  const scheduledYearTotal = nullableNumber(maintenance.totalYearScheduled) ?? scheduledYtdCount;
  const scheduledExecuted = nullableNumber(maintenance.executedScheduled) ?? 0;
  const scheduledRunning = nullableNumber(maintenance.runningScheduled) ?? 0;
  const scheduledPending = Math.max(0, scheduledYearTotal - scheduledExecuted - scheduledRunning);
  const scheduledExecRatePct = scheduledYearTotal > 0 ? (scheduledExecuted / scheduledYearTotal) * 100 : null;

  const totalOpenRisks = nullableNumber(risksRow.totalOpen) ?? 0;
  const criticalOpenRisks = nullableNumber(risksRow.criticalOpen) ?? 0;
  const critEletrRisks = nullableNumber(risksRow.critEletr) ?? 0;
  const critMecRisks = nullableNumber(risksRow.critMec) ?? 0;

  const type = String(plant.prefix || 'UHE').trim().toUpperCase();
  const displayName = `${type} ${plant.shortName || plant.name}`;
  const location = plant.address || plant.complexName || 'Localização não informada';
  const status = generators.length
    ? (synchronizedUnits > 0 ? 'EM OPERAÇÃO' : (!usePiRealtime && availableUnitsList.length > 0 ? 'RESERVA' : 'SEM GERAÇÃO'))
    : 'ATIVA';
  const period = buildPeriodMetadata(referenceDate);
  const systems = mergeNormalizedBuckets(systemsRaw);
  const causes = mergeNormalizedBuckets(causesRaw);

  const availPowerPct = totalPower > 0 ? (availablePower * 100) / totalPower : 0;
  const genPowerPct = totalPower > 0 ? (generatingPower * 100) / totalPower : 0;
  const syncUnitsPct = generators.length ? (synchronizedUnits * 100) / generators.length : 0;
  const stoppedUnitsPct = generators.length ? (stoppedUnitsCount * 100) / generators.length : 0;
  const piConnectionBadge = piRealtime?.connection === 'live' ? 'PI Ao Vivo' : 'PI Recente';

  return {
    meta: {
      id: plant.id,
      plant: displayName,
      shortName: plant.shortName || plant.name,
      acronym: plant.acronym || '',
      company: plant.companyName || 'CTG Brasil',
      complexName: plant.complexName || '',
      river: plant.river ? `Rio ${String(plant.river).replace(/^Rio\s+/i, '')}` : 'Rio não informado',
      city: location,
      locationLabel: plant.address ? 'Localização' : 'Complexo',
      onsLabel: plant.onsName ? 'ONS' : 'Sigla',
      onsCode: plant.onsName || plant.acronym || 'NA',
      status,
      installedPower: plant.installedPower,
      photoUrl: plant.hasPhoto ? `/api/settings/uhes/${encodeURIComponent(plant.id)}/photo` : null,
      lastUpdate: formatDateTime(lastUpdate),
      piUpdatedAt: piUpdatedLabel,
      piConnection: usePiRealtime ? piRealtime.connection : null,
      mesBase: official?.mesBase || null,
      ...period
    },
    profile: [
      { icon: 'building-2', label: 'Tipo de Usina', value: type },
      { icon: 'zap', label: 'Potência Instalada', value: formatWithUnit(plant.installedPower, 'MW') },
      { icon: 'cpu', label: 'Nº de Unidades Geradoras', value: formatInteger(plant.generatingUnits) },
      { icon: 'cog', label: 'Modelo de Turbina', value: plant.turbineModel || 'NA' },
      { icon: 'calendar-days', label: 'Início da Operação', value: formatYear(plant.operationStart) },
      { icon: 'wrench', label: 'Última Modernização', value: formatYear(lastModernization) },
      { icon: 'chart-no-axes-combined', label: 'Garantia Física', value: formatWithUnit(plant.physicalGuarantee, 'MW médios') },
      { icon: 'columns-3', label: 'Queda Nominal', value: formatWithUnit(plant.nominalHead, 'm') },
      { icon: 'calendar-off', label: 'Fim da Concessão', value: formatYear(plant.concessionEnd) }
    ],
    kpis: [
      {
        id: 'id-60m',
        featured: true,
        label: is60mAvailability ? 'ID VERIFICADO (60M)' : 'DISPONIBILIDADE (YTD)',
        value: formatPercentValue(primaryAvailabilityPct),
        target: target100 === null ? '' : `Meta 100%: ${formatPercentValue(target100)}`,
        gap: availabilityGap === null ? '' : `${availabilityGap >= 0 ? '▲ +' : '▼ '}${formatNumber(availabilityGap)} p.p.`,
        tone: idTone,
        tooltip: {
          title: is60mAvailability ? 'Índice de Disponibilidade Verificado (60m)' : 'Disponibilidade Ponderada (YTD)',
          badge: idBadge,
          subtitle: hasOfficial60m
            ? `Janela móvel oficial ONS (60 meses) · Base ${official?.mesBase || refYear}`
            : 'Cálculo ponderado por potência (SAGER YTD)',
          pills: [
            { label: is60mAvailability ? 'ID 60m' : 'Disp. YTD', value: formatPercentValue(primaryAvailabilityPct) },
            { label: 'Meta 100%', value: formatPercentValue(target100) },
            { label: 'SAGER YTD', value: formatPercentValue(weightedYtdAvailability) }
          ],
          kv: [
            { label: 'Meta 120%', value: formatPercentValue(target120) },
            { label: 'Meta 80%', value: formatPercentValue(target80) },
            { label: 'ID Referência', value: formatPercentValue(officialIdRefPct) },
            { label: 'Gap vs Meta 100%', value: availabilityGap === null ? 'NA' : `${availabilityGap >= 0 ? '+' : ''}${formatNumber(availabilityGap)} p.p.` }
          ],
          note: 'Alinhado ao motor oficial de 60 meses usado na Visão CTG, Forecast e Simulador FID.'
        }
      },
      {
        id: 'fid-60m',
        label: 'FID (60M)',
        value: formatRatio(fidValue, 4),
        target: validFidGoal100 !== null ? `Meta 100%: ${formatRatio(validFidGoal100, 4)}` : 'Ref.: 1,0000',
        gap: fidGap === null ? '' : `${fidGap >= 0 ? '▲ +' : '▼ '}${formatNumber(fidGap, 4)}`,
        tone: fidTone,
        tooltip: {
          title: 'Fator de Indisponibilidade (FID · 60m)',
          badge: fidValue === null ? 'Indisponível' : (fidValue >= 1 ? 'Prêmio (≥ 1,0)' : 'Penalidade (< 1,0)'),
          subtitle: 'FID = ID Verificado ÷ ID de Referência (ANEEL / ONS)',
          pills: [
            { label: 'FID Bruto', value: formatRatio(fidValue, 4) },
            { label: 'ID Verif.', value: formatPercentValue(officialIdPct) },
            { label: 'ID Ref.', value: formatPercentValue(officialIdRefPct) }
          ],
          kv: [
            { label: 'FID Meta 120%', value: formatRatio(validFidGoal120, 4) },
            { label: 'FID Meta 100%', value: formatRatio(validFidGoal100, 4) },
            { label: 'FID Meta 80%', value: formatRatio(validFidGoal80, 4) },
            { label: 'Gap vs Ref.', value: fidGap === null ? 'NA' : `${fidGap >= 0 ? '+' : ''}${formatNumber(fidGap, 4)}` }
          ],
          note: 'Mesmo indicador regulatório exibido na Visão CTG e no Simulador FID.'
        }
      },
      {
        id: 'teip',
        label: teip60mPct !== null ? 'TEIP (60M)' : 'INDISP. PROG. (YTD)',
        value: formatPercentValue(primaryTeipPct),
        sub: teip60mPct !== null && ytdTeipPct !== null ? `SAGER YTD: ${formatPercentValue(ytdTeipPct)}` : '',
        tone: 'neutral',
        tooltip: {
          title: 'Taxa Equivalente de Indisponibilidade Programada (TEIP)',
          badge: teip60mPct !== null ? '60 meses ONS' : 'SAGER YTD',
          subtitle: 'TEIP = Σ[P × (HDP + HEDP)] ÷ Σ[P × HP]',
          pills: [
            { label: 'TEIP 60m', value: formatPercentValue(teip60mPct) },
            { label: 'SAGER YTD', value: formatPercentValue(ytdTeipPct) },
            { label: 'Horas YTD', value: formatWithUnit(totalSagerScheduledHours, 'h', 1) }
          ],
          kv: [
            { label: 'Critério oficial', value: 'Janela móvel 60 meses' },
            { label: 'Composição ID', value: '(1 - TEIP) × (1 - TEIFa)' }
          ],
          note: 'Coerente com TEIP do Forecast, Simulador FID e Visão CTG.'
        }
      },
      {
        id: 'teifa',
        label: teifa60mPct !== null ? 'TEIFa (60M)' : 'INDISP. FORÇADA (YTD)',
        value: formatPercentValue(primaryTeifaPct),
        sub: teifa60mPct !== null && ytdTeifaPct !== null ? `SAGER YTD: ${formatPercentValue(ytdTeifaPct)}` : '',
        tone: 'neutral',
        tooltip: {
          title: 'Taxa Equivalente de Indisponibilidade Forçada (TEIFa)',
          badge: teifa60mPct !== null ? '60 meses ONS' : 'SAGER YTD',
          subtitle: 'TEIFa = Σ[P × (HDF + HEDF)] ÷ Σ[P × (HDF + HEDF + HS + HDCE + HRD)]',
          pills: [
            { label: 'TEIFa 60m', value: formatPercentValue(teifa60mPct) },
            { label: 'SAGER YTD', value: formatPercentValue(ytdTeifaPct) },
            { label: 'Horas YTD', value: formatWithUnit(totalSagerForcedHours, 'h', 1) }
          ],
          kv: [
            { label: 'Critério oficial', value: 'Janela móvel 60 meses' },
            { label: 'Horas PF CTG', value: formatWithUnit(forcedHours, 'h', 2) }
          ],
          note: 'TEIFa 60m segue a apuração ONS/ANEEL; Horas PF CTG refletem eventos contabilizados na CTG.'
        }
      },
      {
        id: 'forced-outages',
        label: 'PARADAS FORÇADAS (YTD)',
        value: formatInteger(forcedCount),
        sub: `${formatNumber(forcedHours)} h acumuladas`,
        ...variation(forcedCount, previousForcedCount),
        tooltip: {
          title: 'Paradas Forçadas Contabilizadas CTG (YTD)',
          badge: `${formatInteger(forcedCount)} ${forcedCount === 1 ? 'evento' : 'eventos'}`,
          subtitle: `Período ${period.referencePeriod} · CONTABILIZADO_CTG = 1`,
          pills: [
            { label: 'Eventos YTD', value: formatInteger(forcedCount) },
            { label: 'Ano Anterior', value: formatInteger(previousForcedCount) },
            { label: 'Horas PF YTD', value: formatWithUnit(forcedHours, 'h', 1) }
          ],
          kv: [
            { label: 'Horas ano anterior', value: formatWithUnit(previousForcedHours, 'h', 1) },
            { label: 'Var. horas PF', value: variation(forcedHours, previousForcedHours).trend || 'Sem base ant.' }
          ],
          note: 'Mesmo critério da Visão CTG e da Análise de Falhas (CTG = Sim).'
        }
      },
      {
        id: 'mtbf',
        label: 'MTBF (YTD)',
        value: mtbf !== null ? formatInteger(mtbf) : 'NA',
        unit: mtbf !== null ? 'h' : '',
        sub: `Horas em serviço: ${formatInteger(operatingHours)} h`,
        tone: 'neutral',
        tooltip: {
          title: 'Mean Time Between Failures — Operacional (YTD)',
          badge: mtbf !== null ? `${formatNumber(mtbf, 1)} h` : 'Sem falhas',
          subtitle: 'MTBF = Horas em Serviço SAGER (HS) ÷ Nº de Paradas Forçadas',
          pills: [
            { label: 'MTBF', value: mtbf !== null ? formatWithUnit(mtbf, 'h', 1) : 'NA' },
            { label: 'Horas HS', value: formatWithUnit(operatingHours, 'h', 1) },
            { label: 'Falhas YTD', value: formatInteger(forcedCount) }
          ],
          kv: [
            { label: 'Base de horas', value: 'SAGER HS (LIG + LCS + LCC)' },
            { label: 'Alinhamento', value: 'Análise de Falhas' }
          ],
          note: 'Quando há zero paradas forçadas no período, o MTBF é exibido como NA.'
        }
      },
      {
        id: 'mttr',
        label: 'MTTR (YTD)',
        value: mttr !== null ? formatNumber(mttr) : 'NA',
        unit: mttr !== null ? 'h' : '',
        sub: `Horas de PF: ${formatNumber(forcedHours)} h`,
        tone: 'neutral',
        tooltip: {
          title: 'Mean Time To Repair — Reparo Médio (YTD)',
          badge: mttr !== null ? `${formatNumber(mttr, 2)} h` : 'Sem falhas',
          subtitle: 'MTTR = Soma da Duração das Paradas Forçadas ÷ Nº de Eventos',
          pills: [
            { label: 'MTTR Médio', value: mttr !== null ? formatWithUnit(mttr, 'h', 2) : 'NA' },
            { label: 'Horas PF', value: formatWithUnit(forcedHours, 'h', 2) },
            { label: 'Falhas YTD', value: formatInteger(forcedCount) }
          ],
          kv: [
            { label: 'Critério', value: 'PERF_DESLIG_FORCADO (CTG = 1)' },
            { label: 'Alinhamento', value: 'Análise de Falhas' }
          ],
          note: 'Representa o tempo médio de recomposição das unidades após desligamento forçado.'
        }
      },
      {
        id: 'scheduled-maint',
        label: `MANUTENÇÕES PROG. (${refYear})`,
        value: formatInteger(scheduledYearTotal),
        sub: `${formatInteger(scheduledExecuted)} executadas · ${formatInteger(scheduledRunning)} em andamento`,
        tone: scheduledRunning > 0 ? 'info' : 'neutral',
        tooltip: {
          title: `Manutenções Programadas no Plano (${refYear})`,
          badge: scheduledExecRatePct !== null ? `${formatNumber(scheduledExecRatePct, 1)}% exec.` : 'Sem plano',
          subtitle: 'Plano vigente de manutenção das UGs (exclui canceladas e HDF)',
          pills: [
            { label: 'Executadas', value: formatInteger(scheduledExecuted) },
            { label: 'Em andamento', value: formatInteger(scheduledRunning) },
            { label: 'A executar', value: formatInteger(scheduledPending) }
          ],
          kv: [
            { label: 'Total no ano', value: formatInteger(scheduledYearTotal) },
            { label: 'No período YTD', value: formatInteger(scheduledYtdCount) }
          ],
          note: 'Mesmo critério do cartão Manutenções Programadas da Visão CTG.'
        }
      }
    ],
    operational: [
      usePiRealtime
        ? {
          id: 'sync-units',
          label: 'Unidades em Operação (PI)',
          value: `${synchronizedUnits} / ${generators.length}`,
          detail: [
            generatingUnitsList.length ? `${generatingUnitsList.length} acoplada${generatingUnitsList.length === 1 ? '' : 's'}` : null,
            syncUnitsList.length ? `${syncUnitsList.length} compensador` : null,
            !synchronizedUnits ? 'Nenhuma em operação' : null,
            `Atualiz. ${piUpdatedLabel}`
          ].filter(Boolean).join(' · '),
          percent: syncUnitsPct,
          accent: synchronizedUnits > 0 ? 'green' : 'warn',
          href: `/ug-status.html`,
          tooltip: {
            title: 'Unidades em Operação — PI System (Tempo Real)',
            badge: piConnectionBadge,
            subtitle: `Leitura PI: ${piUpdatedLabel} · Mesma fonte de Fator Utilização UGs`,
            pills: [
              { label: 'Em operação', value: String(synchronizedUnits) },
              { label: 'Paradas', value: String(stoppedPiUnitsList.length) },
              { label: 'Indef. / S. dados', value: String(unknownPiUnitsList.length) }
            ],
            kv: [
              { label: `Acopladas (${generatingUnitsList.length})`, value: summarizeUnitNames(generatingUnitsList) },
              { label: `Compensador (${syncUnitsList.length})`, value: summarizeUnitNames(syncUnitsList) },
              { label: `Paradas (${stoppedPiUnitsList.length})`, value: summarizeUnitNames(stoppedPiUnitsList) },
              { label: 'Potência em operação', value: formatWithUnit(availablePower, 'MW') }
            ],
            hint: 'Clique para abrir Fator Utilização UGs (monitoramento PI em tempo real)'
          }
        }
        : {
          id: 'sync-units',
          label: 'Unidades Sincronizadas',
          value: `${synchronizedUnits} / ${generators.length}`,
          detail: [
            `${generatingUnitsList.length} gerando`,
            syncUnitsList.length ? `${syncUnitsList.length} síncrono` : null,
            standbyUnitsList.length ? `${standbyUnitsList.length} reserva` : null
          ].filter(Boolean).join(' · '),
          percent: syncUnitsPct,
          accent: synchronizedUnits > 0 ? 'green' : 'warn',
          tooltip: {
            title: 'Situação das Unidades Geradoras (Último Estado SAGER)',
            badge: `${formatNumber(syncUnitsPct, 1)}% sincr.`,
            subtitle: `Atualização SAGER: ${formatDateTime(lastUpdate)}`,
            pills: [
              { label: 'Gerando (LIG)', value: String(generatingUnitsList.length) },
              { label: 'Síncrono (LCS)', value: String(syncUnitsList.length) },
              { label: 'Reserva (DCO)', value: String(standbyUnitsList.length) }
            ],
            kv: [
              { label: 'Parada Prog. (DPR/DUR)', value: String(scheduledStopUnits.length) },
              { label: 'Parada Forçada', value: String(forcedStopUnits.length) }
            ],
            note: 'Unidades em LIG e LCS/LCC estão sincronizadas ao SIN; DCO indica disponibilidade em reserva.'
          }
        },
      usePiRealtime
        ? {
          id: 'available-power',
          label: 'Potência em Operação (PI)',
          value: formatWithUnit(availablePower, 'MW'),
          detail: syncPower > 0
            ? `Acopladas: ${formatWithUnit(generatingPower, 'MW')} (${formatNumber(genPowerPct, 1)}%) · Comp.: ${formatWithUnit(syncPower, 'MW')}`
            : `Nominal em operação · Base: ${formatWithUnit(totalPower || plant.installedPower, 'MW')}`,
          percent: availPowerPct,
          accent: 'blue',
          tooltip: {
            title: 'Potência Nominal das UGs em Operação (PI System)',
            badge: `${formatNumber(availPowerPct, 1)}% da usina`,
            subtitle: `Leitura PI: ${piUpdatedLabel} · Soma da potência nominal das UGs em operação`,
            pills: [
              { label: 'Em operação', value: formatWithUnit(availablePower, 'MW', 0) },
              { label: 'Acopladas', value: formatWithUnit(generatingPower, 'MW', 0) },
              { label: 'Compensador', value: formatWithUnit(syncPower, 'MW', 0) }
            ],
            kv: [
              { label: 'Potência instalada', value: formatWithUnit(totalPower || plant.installedPower, 'MW') },
              { label: '% em operação', value: `${formatNumber(availPowerPct, 2)}%` }
            ]
          }
        }
        : {
          id: 'available-power',
          label: 'Potência Disponível',
          value: formatWithUnit(availablePower, 'MW'),
          detail: `Gerando: ${formatWithUnit(generatingPower, 'MW')} (${formatNumber(genPowerPct, 1)}%)`,
          percent: availPowerPct,
          accent: 'blue',
          tooltip: {
            title: 'Potência Disponível e Sincronizada',
            badge: `${formatNumber(availPowerPct, 2)}% disp.`,
            subtitle: 'Soma das potências das UGs em LIG, LCS/LCC e DCO (disponíveis ao SIN)',
            pills: [
              { label: 'Disponível', value: formatWithUnit(availablePower, 'MW', 0) },
              { label: 'Gerando', value: formatWithUnit(generatingPower, 'MW', 0) },
              { label: 'Instalada', value: formatWithUnit(totalPower || plant.installedPower, 'MW', 0) }
            ],
            kv: [
              { label: '% Disponível', value: `${formatNumber(availPowerPct, 2)}%` },
              { label: '% Gerando (LIG)', value: `${formatNumber(genPowerPct, 2)}%` }
            ]
          }
        },
      usePiRealtime
        ? {
          id: 'stopped-units',
          label: 'Unidades Paradas (PI)',
          value: `${stoppedUnitsCount} / ${generators.length}`,
          detail: unknownPiUnitsList.length
            ? `${stoppedPiUnitsList.length} parada${stoppedPiUnitsList.length === 1 ? '' : 's'} · ${unknownPiUnitsList.length} indefinida/sem dados`
            : `${stoppedPiUnitsList.length} parada${stoppedPiUnitsList.length === 1 ? '' : 's'} no momento`,
          percent: stoppedUnitsPct,
          accent: stoppedUnitsCount > 0 ? 'warn' : 'green',
          tooltip: {
            title: 'Unidades Paradas — PI System (Tempo Real)',
            badge: `${stoppedUnitsCount} parada${stoppedUnitsCount === 1 ? '' : 's'}`,
            subtitle: `Leitura PI: ${piUpdatedLabel}`,
            kv: [
              { label: `Paradas (${stoppedPiUnitsList.length})`, value: summarizeUnitNames(stoppedPiUnitsList) },
              { label: `Indef./Invál./Sem dados (${unknownPiUnitsList.length})`, value: summarizeUnitNames(unknownPiUnitsList) }
            ],
            note: 'Inclui paradas por conveniência operativa, manutenção programada ou forçada conforme estado instantâneo do PI.'
          }
        }
        : {
          id: 'stopped-units',
          label: 'Unidades em Parada',
          value: `${stoppedUnitsCount} / ${generators.length}`,
          detail: `${scheduledStopUnits.length} programada${scheduledStopUnits.length === 1 ? '' : 's'} · ${forcedStopUnits.length} forçada${forcedStopUnits.length === 1 ? '' : 's'}`,
          percent: stoppedUnitsPct,
          accent: forcedStopUnits.length > 0 ? 'red' : (stoppedUnitsCount > 0 ? 'warn' : 'green'),
          tooltip: {
            title: 'Unidades Fora de Operação (Paradas)',
            badge: forcedStopUnits.length > 0 ? `${forcedStopUnits.length} forçada(s)` : (stoppedUnitsCount > 0 ? 'Apenas programada' : 'Zero paradas'),
            subtitle: 'Último estado registrado na base SAGER',
            kv: [
              { label: 'Programadas (DPR/DUR)', value: summarizeUnitNames(scheduledStopUnits) },
              { label: 'Forçadas (DAU/DEM/DCA)', value: summarizeUnitNames(forcedStopUnits) }
            ]
          }
        },
      {
        id: 'ytd-availability',
        label: 'Disponibilidade SAGER (YTD)',
        value: formatPercentValue(weightedYtdAvailability),
        detail: `TEIP YTD ${formatPercentValue(ytdTeipPct)} · TEIFa YTD ${formatPercentValue(ytdTeifaPct)}`,
        percent: weightedYtdAvailability ?? 0,
        accent: 'blue',
        tooltip: {
          title: 'Disponibilidade Acumulada no Ano (SAGER YTD)',
          badge: formatPercentValue(weightedYtdAvailability),
          subtitle: `Período ${period.referencePeriod} · Ponderada por potência efetiva`,
          pills: [
            { label: 'Disp. YTD', value: formatPercentValue(weightedYtdAvailability) },
            { label: 'TEIP YTD', value: formatPercentValue(ytdTeipPct) },
            { label: 'TEIFa YTD', value: formatPercentValue(ytdTeifaPct) }
          ],
          kv: [
            { label: 'ID Oficial (60m)', value: formatPercentValue(officialIdPct) },
            { label: 'Alinhamento', value: 'Total da tabela de UGs' }
          ],
          note: 'Diferente do ID (60m), reflete exclusivamente o desempenho acumulado dentro do ano selecionado.'
        }
      },
      {
        id: 'plan-execution',
        label: `Execução do Plano (${refYear})`,
        value: scheduledExecRatePct !== null ? `${formatNumber(scheduledExecRatePct, 1)}%` : 'NA',
        detail: `${formatInteger(scheduledExecuted)} de ${formatInteger(scheduledYearTotal)} executadas · ${formatInteger(scheduledRunning)} em andamento`,
        percent: scheduledExecRatePct ?? 0,
        accent: 'green',
        tooltip: {
          title: `Acompanhamento de Execução do Plano (${refYear})`,
          badge: scheduledExecRatePct !== null ? `${formatNumber(scheduledExecRatePct, 1)}%` : 'NA',
          subtitle: 'Percentual de manutenções programadas já concluídas no ano',
          pills: [
            { label: 'Executadas', value: formatInteger(scheduledExecuted) },
            { label: 'Em andamento', value: formatInteger(scheduledRunning) },
            { label: 'Pendentes', value: formatInteger(scheduledPending) }
          ]
        }
      },
      {
        id: 'open-risks',
        label: 'Riscos Críticos Abertos',
        value: formatInteger(criticalOpenRisks),
        detail: `${formatInteger(critEletrRisks)} Eletroel. · ${formatInteger(critMecRisks)} Mec. · ${formatInteger(totalOpenRisks)} total abertos`,
        accent: criticalOpenRisks > 0 ? 'warn' : 'green',
        href: '/risks.html',
        tooltip: {
          title: 'Gestão de Riscos — Desvios em Aberto',
          badge: `${formatInteger(criticalOpenRisks)} críticos`,
          subtitle: 'Critério Visão CTG: Status "em aberto" e Criticidade 1',
          pills: [
            { label: 'Críticos', value: formatInteger(criticalOpenRisks) },
            { label: 'Eletroeletr.', value: formatInteger(critEletrRisks) },
            { label: 'Mecânica', value: formatInteger(critMecRisks) }
          ],
          kv: [
            { label: 'Total abertos (todas crit.)', value: formatInteger(totalOpenRisks) },
            { label: 'Módulo', value: 'Controle de Riscos' }
          ],
          hint: 'Clique para abrir o módulo de Controle de Riscos'
        }
      }
    ],
    availability: {
      label: displayName,
      mesBase: official?.mesBase || null,
      idRef: toPercentage(officialIdRef),
      months: seriesRows.map((row) => new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(row.monthDate)).replace('.', '')),
      plant: seriesRows.map((row) => toPercentage(row.plantValue)),
      target: seriesRows.map((row) => toPercentage(row.targetValue)),
      target80: seriesRows.map((row) => toPercentage(row.target80Value)),
      target120: seriesRows.map((row) => toPercentage(row.target120Value)),
      company: seriesRows.map((row) => toPercentage(row.companyValue)),
      fidPlant: seriesRows.map((row) => nullableNumber(row.fidPlantValue)),
      fidTarget: seriesRows.map((row) => {
        const v = nullableNumber(row.fidTargetValue);
        return v !== null && v > 0 ? v : null;
      }),
      fidTarget80: seriesRows.map((row) => {
        const v = nullableNumber(row.fidTarget80Value);
        return v !== null && v > 0 ? v : null;
      }),
      fidTarget120: seriesRows.map((row) => {
        const v = nullableNumber(row.fidTarget120Value);
        return v !== null && v > 0 ? v : null;
      }),
      fidCompany: seriesRows.map((row) => nullableNumber(row.fidCompanyValue))
    },
    outages: {
      total: forcedCount,
      totalHours: Number(forcedHours.toFixed(2)),
      systems,
      causes
    },
    generators: generators.map(({
      powerValue, hoursValue, outageHoursValue, outageCount, availabilityValue,
      teifaNum, teifaDen, teipNum, teipDen, sagerForcedHours, sagerScheduledHours,
      statusCategory, ...unit
    }) => unit),
    generatorTotals: {
      power: formatNumber(totalPower),
      availability: formatPercentValue(weightedYtdAvailability),
      hours: formatNumber(operatingHours),
      outages: formatInteger(generatorOutages),
      outageHours: formatNumber(generatorOutageHours),
      mtbf: formatNumber(mtbf),
      mttr: formatNumber(mttr)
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
