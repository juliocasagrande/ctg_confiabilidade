'use strict';

const { sql, getPool } = require('../config/database');
const { executiveCache } = require('../services/readCache');

const MONTH_LABELS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const saoPauloDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
});
const MPP_TYPES = ['MPP0', 'MPP1', 'MPP2'];

const ORDER_TYPE_META = Object.freeze({
  HPPA: { key: 'preventiva', label: 'Preventiva', group: 'proactive' },
  HPPI: { key: 'preventiva', label: 'Preventiva', group: 'proactive' },
  HPDA: { key: 'preditiva', label: 'Preditiva', group: 'proactive' },
  HPRD: { key: 'preditiva', label: 'Preditiva', group: 'proactive' },
  HPRA: { key: 'preditiva', label: 'Preditiva', group: 'proactive' },
  HPRI: { key: 'preditiva', label: 'Preditiva', group: 'proactive' },
  HPMA: { key: 'melhoria', label: 'Melhoria', group: 'proactive' },
  HPMI: { key: 'melhoria', label: 'Melhoria', group: 'proactive' },
  HREA: { key: 'melhoria', label: 'Melhoria', group: 'proactive' },
  HREI: { key: 'melhoria', label: 'Melhoria', group: 'proactive' },
  HCPA: { key: 'corretiva_programada', label: 'Corret. programada', group: 'corrective' },
  HCPI: { key: 'corretiva_programada', label: 'Corret. programada', group: 'corrective' },
  HCIA: { key: 'corretiva_imediata', label: 'Corret. imediata', group: 'corrective' },
  HCII: { key: 'corretiva_imediata', label: 'Corret. imediata', group: 'corrective' },
  HADA: { key: 'administrativo', label: 'Administrativo', group: 'admin' }
});

const TEAM_OPTIONS = Object.freeze([
  'Manutenção Eletroeletrônica',
  'Manutenção Mecânica',
  'Mantenedores',
  'Outros'
]);

/** Normaliza strings para comparações seguras sem acentos ou caixa. */
function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/** Classifica um código de tipo de ordem SAP em categoria gerencial. */
function classifyOrderType(rawType) {
  const code = String(rawType || '').trim().toUpperCase();
  return ORDER_TYPE_META[code] || { key: 'outros', label: 'Outros', group: 'other' };
}

/** Normaliza o grupo de equipe do centro de trabalho SAP. */
function normalizeTeamGroup(rawGroup) {
  const clean = normalizeText(rawGroup);
  if (!clean) return 'Outros';
  if (clean.includes('eletr')) return 'Manutenção Eletroeletrônica';
  if (clean.includes('mecan')) return 'Manutenção Mecânica';
  if (clean.includes('mantenedor')) return 'Mantenedores';
  return 'Outros';
}

/** Agrupa a classificação geral de objeto técnico SAP nos 4 macrogrupos de equipamento. */
function normalizeEquipmentGroup(rawClass) {
  const clean = normalizeText(rawClass);
  if (clean === 'geracao' || clean === 'maquina') return 'Unid. Geradora';
  if (clean === 'auxiliares' || clean === 'bop') return 'Auxiliares';
  if (clean === 'subestacao') return 'Subestação';
  return 'Outros';
}

/** Classifica estágio de backlog de uma ordem aberta SAP. */
function classifyBacklogStage(statusUsuario) {
  const usr = String(statusUsuario || '').toUpperCase();
  if (usr.includes('EXEC')) return 'pronto';
  if (usr.includes('PROG') || usr.includes('RPRG')) return 'planejado';
  return 'planejavel';
}

/** Arredonda valor numérico ou retorna null se não for finito. */
function round(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
}

/** Calcula percentual seguro (0..100+) evitando divisão por zero. */
function pct(num, den, digits = 1) {
  const a = Number(num);
  const b = Number(den);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return null;
  return round((a / b) * 100, digits);
}

/** Converte data SQL para string ISO YYYY-MM-DD. */
function toIsoDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Classifica idade em dias nas 6 faixas padrão de aging do backlog. */
function getAgingBucketIndex(ageDays) {
  const d = Number(ageDays);
  if (!Number.isFinite(d) || d <= 30) return 0;
  if (d <= 60) return 1;
  if (d <= 90) return 2;
  if (d <= 120) return 3;
  if (d <= 365) return 4;
  return 5;
}

/** Agrega os registros de MPP (MPP0, MPP1, MPP2) em resumo global e por tipo. */
function aggregateMpps(rows) {
  const initBucket = (type) => ({
    type,
    label: type === 'MPP0' ? 'Preventiva Nível 0' : type === 'MPP1' ? 'Preventiva Nível 1' : 'Preventiva Nível 2',
    programmed: 0,
    executed: 0,
    inProgress: 0,
    pending: 0,
    rescheduled: 0,
    canceled: 0,
    totalDays: 0,
    executedDays: 0
  });

  const byTypeMap = new Map(MPP_TYPES.map((t) => [t, initBucket(t)]));
  const summary = {
    programmed: 0,
    executed: 0,
    inProgress: 0,
    pending: 0,
    rescheduled: 0,
    canceled: 0,
    totalDays: 0,
    executedDays: 0,
    executionRatePct: null,
    usesBaseline: false
  };
  const items = [];

  for (const row of rows || []) {
    const type = String(row.type || '').trim().toUpperCase();
    if (!byTypeMap.has(type)) continue;
    if (row.fromBaseline) summary.usesBaseline = true;
    const bucket = byTypeMap.get(type);
    const statusNorm = normalizeText(row.status);
    const days = Number(row.durationDays) || 0;

    if (statusNorm === 'cancelado') {
      bucket.canceled += 1;
      summary.canceled += 1;
      continue;
    }

    bucket.programmed += 1;
    bucket.totalDays += days;
    summary.programmed += 1;
    summary.totalDays += days;

    if (statusNorm === 'executado') {
      bucket.executed += 1;
      bucket.executedDays += days;
      summary.executed += 1;
      summary.executedDays += days;
    } else if (statusNorm === 'em andamento') {
      bucket.inProgress += 1;
      summary.inProgress += 1;
    } else {
      bucket.pending += 1;
      summary.pending += 1;
      if (statusNorm === 'reprogramado') {
        bucket.rescheduled += 1;
        summary.rescheduled += 1;
      }
    }

    items.push({
      planId: Number(row.planId),
      plantId: Number(row.plantId),
      plantName: String(row.plantName || '').trim(),
      plantAcronym: String(row.plantAcronym || '').trim(),
      unitName: String(row.unitName || '').trim(),
      type,
      description: String(row.description || '').trim(),
      status: String(row.status || '').trim(),
      start: toIsoDate(row.startDate),
      end: toIsoDate(row.endDate),
      baselineStart: toIsoDate(row.baselineStartDate),
      baselineEnd: toIsoDate(row.baselineEndDate),
      durationDays: round(days, 1) || 0
    });
  }

  summary.totalDays = round(summary.totalDays, 1) || 0;
  summary.executedDays = round(summary.executedDays, 1) || 0;
  summary.executionRatePct = pct(summary.executed, summary.programmed, 1);

  const byType = MPP_TYPES.map((t) => {
    const b = byTypeMap.get(t);
    return {
      ...b,
      totalDays: round(b.totalDays, 1) || 0,
      executedDays: round(b.executedDays, 1) || 0,
      executionRatePct: pct(b.executed, b.programmed, 1)
    };
  });

  items.sort((a, b) => {
    const orderStatus = (s) => {
      const n = normalizeText(s);
      if (n === 'em andamento') return 0;
      if (n === 'programado' || n === 'reprogramado' || n === 'planejado') return 1;
      return 2;
    };
    const d = orderStatus(a.status) - orderStatus(b.status);
    if (d !== 0) return d;
    return String(a.start || '').localeCompare(String(b.start || ''));
  });

  return { summary, byType, items };
}

function monthsInPeriod(startYear, endYear) {
  return Array.from({ length: (endYear - startYear + 1) * 12 }, (_, idx) => {
    const year = startYear + Math.floor(idx / 12);
    const month = idx % 12 + 1;
    const name = MONTH_LABELS[month - 1];
    return { year, month, label: startYear === endYear ? name : `${name}/${year}` };
  });
}

/** Consulta o catálogo de usinas hidrelétricas ativas com código SAP e anos disponíveis. */
async function loadCatalog(pool) {
  return executiveCache.get('maint-ind:catalog', async () => {
    const result = await pool.request().query(`
      SELECT U.UP_COD AS id,
        LTRIM(RTRIM(U.NOME)) AS name,
        LTRIM(RTRIM(COALESCE(U.NOME_CURTO, U.NOME))) AS shortName,
        LTRIM(RTRIM(U.SIGLA)) AS acronym,
        LTRIM(RTRIM(COALESCE(U.POLO_NOME, ''))) AS complexName,
        U.ORDEM AS sortOrder
      FROM dbo.ENG_UHES U
      WHERE U.ATIVO = 1
      ORDER BY U.ORDEM, U.NOME_CURTO;

      SELECT YEAR(DATA_CRIACAO) AS yr
      FROM dbo.PERF_SAP_ORDENS_MANUT
      WHERE DATA_CRIACAO IS NOT NULL
      UNION
      SELECT YEAR(P.INICIO)
      FROM dbo.vPLAN_MANUTENCAO_UGS P
      WHERE P.PLANO = 'Sim' AND LTRIM(RTRIM(P.TIPO)) IN (N'MPP0', N'MPP1', N'MPP2')
      UNION
      SELECT YEAR(P.TERMINO)
      FROM dbo.vPLAN_MANUTENCAO_UGS P
      WHERE P.PLANO = 'Sim' AND LTRIM(RTRIM(P.TIPO)) IN (N'MPP0', N'MPP1', N'MPP2');

      SELECT
        (SELECT MAX(DATA_CRIACAO) FROM dbo.PERF_SAP_ORDENS_MANUT) AS maxOrderDate,
        (SELECT MAX(DATA_FIM_EXEC) FROM dbo.PERF_SAP_ORDEM_CONF_HORAS) AS maxConfDate,
        (SELECT MAX(DATA_CRIACAO) FROM dbo.PERF_SAP_NOTAS_MANUT) AS maxNoteDate;
    `);

    const plants = result.recordsets[0].map((r) => ({
      id: Number(r.id),
      name: r.name,
      shortName: r.shortName,
      acronym: r.acronym,
      complexName: r.complexName,
      sortOrder: Number(r.sortOrder) || 999
    }));

    const availableYears = result.recordsets[1]
      .map((r) => Number(r.yr))
      .filter((y) => Number.isInteger(y) && y >= 2020 && y <= 2035);

    const maxDates = result.recordsets[2][0] || {};
    const candidates = [maxDates.maxOrderDate, maxDates.maxConfDate, maxDates.maxNoteDate]
      .map(toIsoDate)
      .filter(Boolean)
      .sort();
    const lastUpdate = candidates[candidates.length - 1] || null;

    return { plants, availableYears, lastUpdate };
  });
}

/**
 * Monta o payload completo da página "Indicadores Manutenção" para os filtros selecionados.
 */
async function getMaintenanceIndicators({
  year = null,
  startYear = null,
  endYear = null,
  complex = null,
  complexes: requestedComplexes = complex ? [complex] : [],
  plantId = null,
  plantIds = plantId ? [plantId] : [],
  team = null,
  allowedPlantIds = null
} = {}) {
  const pool = await getPool();
  const catalog = await loadCatalog(pool);

  const allowedSet = Array.isArray(allowedPlantIds)
    ? new Set(allowedPlantIds.map(Number).filter(Number.isInteger))
    : null;

  const accessiblePlants = allowedSet
    ? catalog.plants.filter((p) => allowedSet.has(p.id))
    : catalog.plants;

  const today = saoPauloDate.format(new Date());
  const currentYear = Number(today.slice(0, 4));
  const firstYear = Math.min(currentYear, ...catalog.availableYears);
  const lastYear = Math.max(currentYear, ...catalog.availableYears);
  const availableYears = Array.from({ length: lastYear - firstYear + 1 }, (_, idx) => lastYear - idx);
  const legacyYear = availableYears.includes(Number(year)) ? Number(year) : currentYear;
  const from = availableYears.includes(Number(startYear)) ? Number(startYear) : null;
  const to = availableYears.includes(Number(endYear)) ? Number(endYear) : null;
  const [selectedStartYear, selectedEndYear] = [from ?? to ?? legacyYear, to ?? from ?? legacyYear]
    .sort((a, b) => a - b);

  const complexes = [...new Set(accessiblePlants.map((p) => p.complexName).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const complexValues = new Set(requestedComplexes.map((value) => String(value).trim()).filter(Boolean));
  const selectedComplexes = complexes.filter((name) => complexValues.has(name));
  const selectedIdSet = new Set(plantIds.map(Number).filter((id) => Number.isInteger(id) && id > 0));
  const complexPlants = complexValues.size
    ? accessiblePlants.filter((p) => complexValues.has(p.complexName))
    : accessiblePlants;
  const targetPlants = selectedIdSet.size
    ? complexPlants.filter((p) => selectedIdSet.has(p.id))
    : complexPlants;
  const targetPlantIds = targetPlants.map((p) => p.id);

  const cleanTeam = String(team || '').trim();
  const selectedTeam = TEAM_OPTIONS.includes(cleanTeam) ? cleanTeam : '';

  const yearStart = new Date(Date.UTC(selectedStartYear, 0, 1));
  const yearEnd = new Date(Date.UTC(selectedEndYear + 1, 0, 1));
  const referenceDate = [today, catalog.lastUpdate || today, `${selectedEndYear}-12-31`].sort()[0];
  const backlogEnd = new Date(`${referenceDate}T00:00:00Z`);
  backlogEnd.setUTCDate(backlogEnd.getUTCDate() + 1);
  const filters = {
    year: selectedEndYear,
    startYear: selectedStartYear,
    endYear: selectedEndYear,
    currentYear,
    availableYears,
    complex: selectedComplexes.length === 1 ? selectedComplexes[0] : '',
    selectedComplexes,
    complexes,
    plantId: selectedIdSet.size && targetPlantIds.length === 1 ? targetPlantIds[0] : null,
    plantIds: selectedIdSet.size ? targetPlantIds : [],
    plants: accessiblePlants.map(({ id, name, shortName, acronym, complexName }) => ({
      id, name, shortName, acronym, complexName
    })),
    team: selectedTeam,
    teams: [...TEAM_OPTIONS],
    lastUpdate: catalog.lastUpdate,
    referenceDate
  };

  if (!targetPlantIds.length) return { filters, ...buildEmptyPayload() };

  const cacheKey = `maint-ind:v3:${selectedStartYear}:${selectedEndYear}:${referenceDate}:${selectedTeam}:${targetPlantIds.join(',')}`;
  const payload = await executiveCache.get(cacheKey, async () => {
    const req = pool.request()
      .input('yearStart', sql.DateTime, yearStart)
      .input('yearEnd', sql.DateTime, yearEnd)
      .input('backlogEnd', sql.DateTime, backlogEnd)
      .input('plantIdsJson', sql.NVarChar(sql.MAX), JSON.stringify(targetPlantIds));

    const queryResult = await req.query(`
      -- MPPs do período: usa a baseline anual (vPLAN_MANUTENCAO_UGS_BASELINE) cruzada com o cronograma vivo
      -- (vPLAN_MANUTENCAO_UGS) para medir aderência real ao planejado inicialmente; para anos sem baseline,
      -- faz fallback para o cronograma vivo.
      ;WITH TargetPlants AS (
        SELECT CONVERT(int, value) AS UP_COD FROM OPENJSON(@plantIdsJson)
      ),
      BaselineYears AS (
        SELECT DISTINCT YEAR(B.INICIO) AS yr
        FROM dbo.vPLAN_MANUTENCAO_UGS_BASELINE B
        WHERE B.PLANO = 'Sim'
          AND LTRIM(RTRIM(B.TIPO)) IN (N'MPP0', N'MPP1', N'MPP2')
      ),
      BaselineMpps AS (
        SELECT
          B.PLAN_ID AS planId,
          B.UHE_ID AS plantId,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, B.UHE))) AS plantName,
          LTRIM(RTRIM(COALESCE(U.SIGLA, B.UHE))) AS plantAcronym,
          LTRIM(RTRIM(B.UG)) AS unitName,
          LTRIM(RTRIM(B.TIPO)) AS type,
          LTRIM(RTRIM(COALESCE(A.DESCRICAO, B.DESCRICAO, B.TIPO))) AS description,
          LTRIM(RTRIM(COALESCE(A.STATUS, B.STATUS))) AS status,
          COALESCE(A.INICIO, B.INICIO) AS startDate,
          COALESCE(A.TERMINO, B.TERMINO) AS endDate,
          B.INICIO AS baselineStartDate,
          B.TERMINO AS baselineEndDate,
          ISNULL(
            COALESCE(A.DURACAO_DIAS, B.DURACAO_DIAS),
            DATEDIFF(DAY, COALESCE(A.INICIO, B.INICIO), COALESCE(A.TERMINO, B.TERMINO)) + 1
          ) AS durationDays,
          CAST(1 AS bit) AS fromBaseline
        FROM dbo.vPLAN_MANUTENCAO_UGS_BASELINE B
        INNER JOIN dbo.ENG_UHES U ON U.UP_COD = B.UHE_ID
        INNER JOIN TargetPlants TP ON TP.UP_COD = B.UHE_ID
        LEFT JOIN dbo.vPLAN_MANUTENCAO_UGS A ON A.PLAN_ID = B.PLAN_ID
        WHERE B.PLANO = 'Sim'
          AND LTRIM(RTRIM(B.TIPO)) IN (N'MPP0', N'MPP1', N'MPP2')
          AND B.INICIO >= @yearStart AND B.INICIO < @yearEnd
      ),
      LiveMpps AS (
        SELECT
          P.PLAN_ID AS planId,
          P.UHE_ID AS plantId,
          LTRIM(RTRIM(COALESCE(U.NOME_CURTO, P.UHE))) AS plantName,
          LTRIM(RTRIM(COALESCE(U.SIGLA, P.UHE))) AS plantAcronym,
          LTRIM(RTRIM(P.UG)) AS unitName,
          LTRIM(RTRIM(P.TIPO)) AS type,
          LTRIM(RTRIM(COALESCE(P.DESCRICAO, P.TIPO))) AS description,
          LTRIM(RTRIM(P.STATUS)) AS status,
          P.INICIO AS startDate,
          P.TERMINO AS endDate,
          CAST(NULL AS datetime) AS baselineStartDate,
          CAST(NULL AS datetime) AS baselineEndDate,
          ISNULL(P.DURACAO_DIAS, DATEDIFF(DAY, P.INICIO, P.TERMINO) + 1) AS durationDays,
          CAST(0 AS bit) AS fromBaseline
        FROM dbo.vPLAN_MANUTENCAO_UGS P
        INNER JOIN dbo.ENG_UHES U ON U.UP_COD = P.UHE_ID
        INNER JOIN TargetPlants TP ON TP.UP_COD = P.UHE_ID
        WHERE P.PLANO = 'Sim'
          AND LTRIM(RTRIM(P.TIPO)) IN (N'MPP0', N'MPP1', N'MPP2')
          AND P.INICIO < @yearEnd AND P.TERMINO >= @yearStart
          AND NOT EXISTS (SELECT 1 FROM BaselineYears BYr WHERE BYr.yr = YEAR(P.INICIO))
      )
      SELECT * FROM BaselineMpps
      UNION ALL
      SELECT * FROM LiveMpps;

      -- Horas apontadas no período (incluindo o ano para a evolução mensal)
      ;WITH TargetPlants AS (
        SELECT CONVERT(int, value) AS UP_COD FROM OPENJSON(@plantIdsJson)
      ),
      SapMap AS (
        SELECT S.UP_COD, LTRIM(RTRIM(S.CODIGO_SAP)) AS CODIGO_SAP
        FROM dbo.ENG_UHE_SAP S INNER JOIN TargetPlants TP ON TP.UP_COD = S.UP_COD
        UNION ALL
        SELECT 14, N'1132' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 14)
        UNION ALL
        SELECT 15, N'1133' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 15)
      ),
      CtMap AS (
        SELECT SIGLA, MIN(LTRIM(RTRIM(CENTRO))) AS CENTRO, MIN(CLASSIFICACAO_GRUPO) AS CLASSIFICACAO_GRUPO
        FROM dbo.PERF_SAP_CENTRO_TRABALHO GROUP BY SIGLA
      ),
      ObjMap AS (
        SELECT [OBJETO TECNICO] AS obj, MIN([CLASSIFICACAO GERAL]) AS cls
        FROM dbo.PERF_SAP_OBJETOS_TECNICOS GROUP BY [OBJETO TECNICO]
      )
      SELECT
        SM.UP_COD AS plantId,
        LTRIM(RTRIM(O.TIPO)) AS orderType,
        COALESCE(CT.CLASSIFICACAO_GRUPO, N'Outros') AS teamGroup,
        COALESCE(OB.cls, N'Outros') AS equipClass,
        YEAR(H.DATA_FIM_EXEC) AS execYear,
        MONTH(H.DATA_FIM_EXEC) AS execMonth,
        SUM(ISNULL(H.CONF_HORAS_TRABALHO, 0)) AS confirmedHours
      FROM dbo.PERF_SAP_ORDEM_CONF_HORAS H
      INNER JOIN dbo.PERF_SAP_ORDENS_MANUT O ON O.ORDEM = H.ORDEM
      INNER JOIN CtMap CT ON CT.SIGLA = O.CENTRO_TRABALHO
      INNER JOIN SapMap SM ON SM.CODIGO_SAP = CT.CENTRO
      LEFT JOIN ObjMap OB ON OB.obj = O.OBJETO_TECNICO
      WHERE H.DATA_FIM_EXEC >= @yearStart AND H.DATA_FIM_EXEC < @yearEnd
      GROUP BY SM.UP_COD, LTRIM(RTRIM(O.TIPO)), COALESCE(CT.CLASSIFICACAO_GRUPO, N'Outros'), COALESCE(OB.cls, N'Outros'),
        YEAR(H.DATA_FIM_EXEC), MONTH(H.DATA_FIM_EXEC);

      -- Ordens emitidas no período (Encerramento, Tipos, Plano Auxiliares)
      ;WITH TargetPlants AS (
        SELECT CONVERT(int, value) AS UP_COD FROM OPENJSON(@plantIdsJson)
      ),
      SapMap AS (
        SELECT S.UP_COD, LTRIM(RTRIM(S.CODIGO_SAP)) AS CODIGO_SAP
        FROM dbo.ENG_UHE_SAP S INNER JOIN TargetPlants TP ON TP.UP_COD = S.UP_COD
        UNION ALL
        SELECT 14, N'1132' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 14)
        UNION ALL
        SELECT 15, N'1133' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 15)
      ),
      CtMap AS (
        SELECT SIGLA, MIN(LTRIM(RTRIM(CENTRO))) AS CENTRO, MIN(CLASSIFICACAO_GRUPO) AS CLASSIFICACAO_GRUPO
        FROM dbo.PERF_SAP_CENTRO_TRABALHO GROUP BY SIGLA
      ),
      ObjMap AS (
        SELECT [OBJETO TECNICO] AS obj, MIN([CLASSIFICACAO GERAL]) AS cls
        FROM dbo.PERF_SAP_OBJETOS_TECNICOS GROUP BY [OBJETO TECNICO]
      )
      SELECT
        SM.UP_COD AS plantId,
        LTRIM(RTRIM(O.TIPO)) AS orderType,
        COALESCE(CT.CLASSIFICACAO_GRUPO, N'Outros') AS teamGroup,
        COALESCE(OB.cls, N'Outros') AS equipClass,
        COUNT(*) AS issuedCount,
        SUM(CASE WHEN O.STATUS_SISTEMA LIKE '%ENTE%' OR O.STATUS_SISTEMA LIKE '%ENCE%' OR ISNULL(O.STATUS_USUARIO, '') LIKE '%CONC%' THEN 1 ELSE 0 END) AS closedCount,
        SUM(ISNULL(O.HORAS_TRABALHO_PLAN, 0)) AS plannedHours
      FROM dbo.PERF_SAP_ORDENS_MANUT O
      INNER JOIN CtMap CT ON CT.SIGLA = O.CENTRO_TRABALHO
      INNER JOIN SapMap SM ON SM.CODIGO_SAP = CT.CENTRO
      LEFT JOIN ObjMap OB ON OB.obj = O.OBJETO_TECNICO
      WHERE O.DATA_CRIACAO >= @yearStart AND O.DATA_CRIACAO < @yearEnd
      GROUP BY SM.UP_COD, LTRIM(RTRIM(O.TIPO)), COALESCE(CT.CLASSIFICACAO_GRUPO, N'Outros'), COALESCE(OB.cls, N'Outros');

      -- Notas de manutenção no período (Gatekeeper e PPMC)
      ;WITH TargetPlants AS (
        SELECT CONVERT(int, value) AS UP_COD FROM OPENJSON(@plantIdsJson)
      ),
      SapMap AS (
        SELECT S.UP_COD, LTRIM(RTRIM(S.CODIGO_SAP)) AS CODIGO_SAP
        FROM dbo.ENG_UHE_SAP S INNER JOIN TargetPlants TP ON TP.UP_COD = S.UP_COD
        UNION ALL
        SELECT 14, N'1132' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 14)
        UNION ALL
        SELECT 15, N'1133' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 15)
      ),
      NoteOrders AS (
        SELECT DISTINCT NOTA FROM dbo.PERF_SAP_NOTAS_ORDENS
      )
      SELECT
        SM.UP_COD AS plantId,
        LTRIM(RTRIM(COALESCE(N.STATUS_SISTEMA, ''))) AS statusSistema,
        CASE WHEN NO.NOTA IS NOT NULL THEN 1 ELSE 0 END AS hasOrder,
        COUNT(*) AS cnt
      FROM dbo.PERF_SAP_NOTAS_MANUT N
      INNER JOIN SapMap SM ON SM.CODIGO_SAP = LTRIM(RTRIM(N.CENTRO_PLANEJAMENTO))
      LEFT JOIN NoteOrders NO ON NO.NOTA = N.NOTA
      WHERE N.DATA_CRIACAO >= @yearStart AND N.DATA_CRIACAO < @yearEnd
      GROUP BY SM.UP_COD, LTRIM(RTRIM(COALESCE(N.STATUS_SISTEMA, ''))), CASE WHEN NO.NOTA IS NOT NULL THEN 1 ELSE 0 END;

      -- Ordens abertas de backlog criadas até a data de referência
      ;WITH TargetPlants AS (
        SELECT CONVERT(int, value) AS UP_COD FROM OPENJSON(@plantIdsJson)
      ),
      SapMap AS (
        SELECT S.UP_COD, LTRIM(RTRIM(S.CODIGO_SAP)) AS CODIGO_SAP
        FROM dbo.ENG_UHE_SAP S INNER JOIN TargetPlants TP ON TP.UP_COD = S.UP_COD
        UNION ALL
        SELECT 14, N'1132' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 14)
        UNION ALL
        SELECT 15, N'1133' WHERE EXISTS (SELECT 1 FROM TargetPlants WHERE UP_COD = 15)
      ),
      CtMap AS (
        SELECT SIGLA, MIN(LTRIM(RTRIM(CENTRO))) AS CENTRO, MIN(CLASSIFICACAO_GRUPO) AS CLASSIFICACAO_GRUPO
        FROM dbo.PERF_SAP_CENTRO_TRABALHO GROUP BY SIGLA
      )
      SELECT
        O.ORDEM AS ordem,
        LTRIM(RTRIM(COALESCE(O.DESCRICAO, ''))) AS descricao,
        SM.UP_COD AS plantId,
        LTRIM(RTRIM(O.TIPO)) AS orderType,
        COALESCE(CT.CLASSIFICACAO_GRUPO, N'Outros') AS teamGroup,
        LTRIM(RTRIM(COALESCE(O.STATUS_USUARIO, ''))) AS statusUsuario,
        LTRIM(RTRIM(COALESCE(O.STATUS_SISTEMA, ''))) AS statusSistema,
        ISNULL(O.HORAS_TRABALHO_PLAN, 0) AS plannedHours,
        O.DATA_CRIACAO AS createdAt
      FROM dbo.PERF_SAP_ORDENS_MANUT O
      INNER JOIN CtMap CT ON CT.SIGLA = O.CENTRO_TRABALHO
      INNER JOIN SapMap SM ON SM.CODIGO_SAP = CT.CENTRO
      WHERE O.DATA_CRIACAO < @backlogEnd
        AND NOT (O.STATUS_SISTEMA LIKE '%ENTE%' OR O.STATUS_SISTEMA LIKE '%ENCE%' OR O.STATUS_SISTEMA LIKE '%BLOQ%')
        AND ISNULL(O.STATUS_USUARIO, '') NOT LIKE '%CONC%'
        AND LTRIM(RTRIM(O.TIPO)) <> N'HADA';
    `);

    const [mppRows, confHourRows, issuedOrderRows, noteRows, backlogRows] = queryResult.recordsets;
    const plantById = new Map(targetPlants.map((p) => [p.id, p]));
    const mpps = aggregateMpps(mppRows);
    const months = monthsInPeriod(selectedStartYear, selectedEndYear);

    // Per-plant accumulator for Fleet Comparison table
    const plantStats = new Map();
    for (const p of targetPlants) {
      plantStats.set(p.id, {
        plantId: p.id,
        shortName: p.shortName,
        acronym: p.acronym,
        complexName: p.complexName,
        sortOrder: p.sortOrder,
        mppProgrammed: 0,
        mppExecuted: 0,
        mppInProgress: 0,
        proactiveHours: 0,
        correctiveHours: 0,
        totalHours: 0,
        issuedOrders: 0,
        closedOrders: 0,
        totalNotes: 0,
        treatedNotes: 0,
        backlogOrders: 0,
        backlogHours: 0
      });
    }
    for (const item of mpps.items) {
      const ps = plantStats.get(item.plantId);
      if (!ps) continue;
      ps.mppProgrammed += 1;
      const st = normalizeText(item.status);
      if (st === 'executado') ps.mppExecuted += 1;
      else if (st === 'em andamento') ps.mppInProgress += 1;
    }

    // 3. Maintenance Index + Confirmed Hours (Filtered by Team if selected)
    const breakdownHours = {
      preventiva: 0,
      preditiva: 0,
      melhoria: 0,
      corretiva_programada: 0,
      corretiva_imediata: 0
    };
    let totalConfirmedHours = 0;
    let adminHours = 0;
    let auxExecutedHours = 0;
    const equipHoursMap = new Map([
      ['Unid. Geradora', 0],
      ['Auxiliares', 0],
      ['Subestação', 0],
      ['Outros', 0]
    ]);
    const monthlyHours = months.map((month) => ({
      ...month,
      proactiveHours: 0,
      correctiveHours: 0,
      adminHours: 0,
      totalHours: 0
    }));

    for (const row of confHourRows) {
      const teamGrp = normalizeTeamGroup(row.teamGroup);
      if (selectedTeam && teamGrp !== selectedTeam) continue;

      const hrs = Number(row.confirmedHours) || 0;
      const meta = classifyOrderType(row.orderType);
      const equipGrp = normalizeEquipmentGroup(row.equipClass);
      const month = monthlyHours[(Number(row.execYear) - selectedStartYear) * 12 + Number(row.execMonth) - 1];
      const ps = plantStats.get(Number(row.plantId));

      totalConfirmedHours += hrs;
      if (ps) ps.totalHours += hrs;

      if (meta.group === 'admin') {
        adminHours += hrs;
      } else if (meta.key in breakdownHours) {
        breakdownHours[meta.key] += hrs;
      }
      if (ps) {
        if (meta.group === 'proactive') ps.proactiveHours += hrs;
        else if (meta.group === 'corrective') ps.correctiveHours += hrs;
      }

      if (String(row.orderType || '').trim().toUpperCase() === 'HPPA' && equipGrp === 'Auxiliares') {
        auxExecutedHours += hrs;
      }

      equipHoursMap.set(equipGrp, (equipHoursMap.get(equipGrp) || 0) + hrs);

      if (month) {
        month.totalHours += hrs;
        if (meta.group === 'proactive') month.proactiveHours += hrs;
        else if (meta.group === 'corrective') month.correctiveHours += hrs;
        else if (meta.group === 'admin') month.adminHours += hrs;
      }
    }

    const proactiveHours = breakdownHours.preventiva + breakdownHours.preditiva + breakdownHours.melhoria;
    const correctiveHours = breakdownHours.corretiva_programada + breakdownHours.corretiva_imediata;
    const maintBaseHours = proactiveHours + correctiveHours;

    const maintenanceIndex = {
      totalMaintenanceHours: round(maintBaseHours, 1) || 0,
      proactiveHours: round(proactiveHours, 1) || 0,
      correctiveHours: round(correctiveHours, 1) || 0,
      proactivePct: pct(proactiveHours, maintBaseHours, 1),
      correctivePct: pct(correctiveHours, maintBaseHours, 1),
      breakdown: [
        { key: 'preventiva', label: 'Preventivas', group: 'proactive', hours: round(breakdownHours.preventiva, 1) || 0, pct: pct(breakdownHours.preventiva, maintBaseHours, 1) },
        { key: 'preditiva', label: 'Preditivas', group: 'proactive', hours: round(breakdownHours.preditiva, 1) || 0, pct: pct(breakdownHours.preditiva, maintBaseHours, 1) },
        { key: 'melhoria', label: 'Melhorias', group: 'proactive', hours: round(breakdownHours.melhoria, 1) || 0, pct: pct(breakdownHours.melhoria, maintBaseHours, 1) },
        { key: 'corretiva_programada', label: 'Corretivas programadas', group: 'corrective', hours: round(breakdownHours.corretiva_programada, 1) || 0, pct: pct(breakdownHours.corretiva_programada, maintBaseHours, 1) },
        { key: 'corretiva_imediata', label: 'Corretivas imediatas', group: 'corrective', hours: round(breakdownHours.corretiva_imediata, 1) || 0, pct: pct(breakdownHours.corretiva_imediata, maintBaseHours, 1) }
      ]
    };

    // 4. Issued Orders, Closure Rate, Orders by Type & Auxiliaries Plan
    let issuedTotal = 0;
    let closedTotal = 0;
    let auxPlannedHours = 0;
    let auxOrderCount = 0;
    const orderTypeCounts = new Map([
      ['corretiva_programada', { key: 'corretiva_programada', label: 'Corret. programada', count: 0 }],
      ['preventiva', { key: 'preventiva', label: 'Preventiva', count: 0 }],
      ['melhoria', { key: 'melhoria', label: 'Melhoria', count: 0 }],
      ['preditiva', { key: 'preditiva', label: 'Preditiva', count: 0 }],
      ['corretiva_imediata', { key: 'corretiva_imediata', label: 'Corret. imediata', count: 0 }],
      ['administrativo', { key: 'administrativo', label: 'Administrativo', count: 0 }]
    ]);

    for (const row of issuedOrderRows) {
      const teamGrp = normalizeTeamGroup(row.teamGroup);
      if (selectedTeam && teamGrp !== selectedTeam) continue;

      const cnt = Number(row.issuedCount) || 0;
      const cls = Number(row.closedCount) || 0;
      const planH = Number(row.plannedHours) || 0;
      const meta = classifyOrderType(row.orderType);
      const equipGrp = normalizeEquipmentGroup(row.equipClass);
      const ps = plantStats.get(Number(row.plantId));

      issuedTotal += cnt;
      closedTotal += cls;
      if (ps) {
        ps.issuedOrders += cnt;
        ps.closedOrders += cls;
      }

      if (orderTypeCounts.has(meta.key)) {
        orderTypeCounts.get(meta.key).count += cnt;
      }

      if (String(row.orderType || '').trim().toUpperCase() === 'HPPA' && equipGrp === 'Auxiliares') {
        auxPlannedHours += planH;
        auxOrderCount += cnt;
      }
    }

    // 5. Notes: Gatekeeper & PPMC
    let totalNotes = 0;
    let pendingGatekeeperNotes = 0;
    let notesWithOrder = 0;
    let rejectedWithoutOrder = 0;
    for (const row of noteRows) {
      const cnt = Number(row.cnt) || 0;
      const st = String(row.statusSistema || '').toUpperCase();
      const hasOrd = Number(row.hasOrder) === 1;
      const ps = plantStats.get(Number(row.plantId));

      totalNotes += cnt;
      if (ps) ps.totalNotes += cnt;

      if (st === 'MSPN') {
        pendingGatekeeperNotes += cnt;
      } else if (ps) {
        ps.treatedNotes += cnt;
      }

      if (hasOrd || st.includes('ORDA')) {
        notesWithOrder += cnt;
      } else if (st.includes('MSEN') || st.includes('MREL')) {
        rejectedWithoutOrder += cnt;
      }
    }
    const treatedNotes = totalNotes - pendingGatekeeperNotes;
    const ppmcEligible = Math.max(0, totalNotes - rejectedWithoutOrder);

    const hoursByEquipment = [...equipHoursMap.entries()]
      .map(([label, hours]) => ({
        label,
        hours: round(hours, 1) || 0,
        pct: pct(hours, totalConfirmedHours, 1)
      }))
      .sort((a, b) => b.hours - a.hours);

    const ordersByType = [...orderTypeCounts.values()]
      .filter((e) => e.count > 0)
      .map((e) => ({ ...e, pct: pct(e.count, issuedTotal, 1) }))
      .sort((a, b) => b.count - a.count);

    const executionAndWorkflow = {
      auxiliariesPlan: {
        plannedHours: round(auxPlannedHours, 1) || 0,
        executedHours: round(auxExecutedHours, 1) || 0,
        executionRatePct: pct(auxExecutedHours, auxPlannedHours, 1),
        orderCount: auxOrderCount
      },
      gatekeeper: {
        totalNotes,
        treatedNotes,
        pendingNotes: pendingGatekeeperNotes,
        ratePct: pct(treatedNotes, totalNotes, 1)
      },
      ppmc: {
        eligibleNotes: ppmcEligible,
        notesWithOrder,
        ratePct: pct(notesWithOrder, ppmcEligible, 1)
      },
      orderClosure: {
        issuedCount: issuedTotal,
        closedCount: closedTotal,
        openCount: Math.max(0, issuedTotal - closedTotal),
        ratePct: pct(closedTotal, issuedTotal, 1)
      },
      totalHours: {
        total: round(totalConfirmedHours, 1) || 0,
        maintenanceHours: round(Math.max(0, totalConfirmedHours - adminHours), 1) || 0,
        adminHours: round(adminHours, 1) || 0,
        maintenancePct: pct(Math.max(0, totalConfirmedHours - adminHours), totalConfirmedHours, 1),
        adminPct: pct(adminHours, totalConfirmedHours, 1)
      },
      ordersByType,
      hoursByEquipment,
      monthlyHours: monthlyHours.map((m) => ({
        ...m,
        proactiveHours: round(m.proactiveHours, 1) || 0,
        correctiveHours: round(m.correctiveHours, 1) || 0,
        adminHours: round(m.adminHours, 1) || 0,
        totalHours: round(m.totalHours, 1) || 0
      }))
    };

    // 6. Backlog Management
    const refDate = new Date(`${referenceDate}T00:00:00Z`);
    const activeWeeks = Math.max(1, (backlogEnd - yearStart) / (86400000 * 7));
    const weeklyCapacityHours = maintBaseHours / activeWeeks;
    const estimatedHeadcount = weeklyCapacityHours > 0 ? Math.max(1, Math.round(weeklyCapacityHours / 30)) : 0;

    const stageMap = new Map([
      ['planejavel', { key: 'planejavel', label: 'Backlog planejável', orders: 0, hours: 0 }],
      ['planejado', { key: 'planejado', label: 'Backlog planejado', orders: 0, hours: 0 }],
      ['pronto', { key: 'pronto', label: 'Pronto p/ execução', orders: 0, hours: 0 }]
    ]);
    const agingBuckets = [
      { label: '0–30 dias', orders: 0, hours: 0, critical: false },
      { label: '31–60 dias', orders: 0, hours: 0, critical: false },
      { label: '61–90 dias', orders: 0, hours: 0, critical: false },
      { label: '91–120 dias', orders: 0, hours: 0, critical: false },
      { label: '121–365 dias', orders: 0, hours: 0, critical: true },
      { label: 'Acima de 365 dias', orders: 0, hours: 0, critical: true }
    ];

    let backlogTotalOrders = 0;
    let backlogTotalHours = 0;
    let ageSum = 0;
    let over120Count = 0;
    const monthlyBacklog = months.map((month) => ({
      ...month,
      correctiveHours: 0,
      proactiveHours: 0,
      correctiveOrders: 0,
      proactiveOrders: 0
    }));
    let carryCorrectiveHours = 0;
    let carryProactiveHours = 0;
    const openOrdersDetailed = [];

    for (const row of backlogRows) {
      const teamGrp = normalizeTeamGroup(row.teamGroup);
      if (selectedTeam && teamGrp !== selectedTeam) continue;

      const stageKey = classifyBacklogStage(row.statusUsuario);
      const hrs = Math.max(0, Number(row.plannedHours) || 0);
      const meta = classifyOrderType(row.orderType);
      const createdIso = toIsoDate(row.createdAt);
      const createdDate = createdIso ? new Date(`${createdIso}T00:00:00Z`) : refDate;
      const ageDays = Math.max(0, Math.round((refDate - createdDate) / 86400000));
      const pId = Number(row.plantId);
      const plant = plantById.get(pId);
      const ps = plantStats.get(pId);

      backlogTotalOrders += 1;
      backlogTotalHours += hrs;
      ageSum += ageDays;
      if (ageDays > 120) over120Count += 1;

      const stage = stageMap.get(stageKey);
      stage.orders += 1;
      stage.hours += hrs;

      const agingIdx = getAgingBucketIndex(ageDays);
      agingBuckets[agingIdx].orders += 1;
      agingBuckets[agingIdx].hours += hrs;

      if (ps) {
        ps.backlogOrders += 1;
        ps.backlogHours += hrs;
      }

      const monthIdx = (createdDate.getUTCFullYear() - selectedStartYear) * 12 + createdDate.getUTCMonth();
      const month = monthlyBacklog[monthIdx];
      const isCorrective = meta.group === 'corrective';
      if (monthIdx < 0) {
        if (isCorrective) carryCorrectiveHours += hrs;
        else carryProactiveHours += hrs;
      } else if (month) {
        if (isCorrective) {
          month.correctiveHours += hrs;
          month.correctiveOrders += 1;
        } else {
          month.proactiveHours += hrs;
          month.proactiveOrders += 1;
        }
      }

      openOrdersDetailed.push({
        ordem: String(row.ordem),
        descricao: row.descricao,
        plantId: pId,
        plantName: plant?.shortName || '',
        plantAcronym: plant?.acronym || '',
        tipo: String(row.orderType || '').trim(),
        categoria: meta.label,
        grupo: isCorrective ? 'Corretiva' : 'Proativa',
        statusUsuario: row.statusUsuario || 'PLAN',
        stage: stageKey,
        equipe: teamGrp,
        horasPlanejadas: round(hrs, 1) || 0,
        dataCriacao: createdIso,
        ageDays
      });
    }

    const activeMonthIndex = (refDate.getUTCFullYear() - selectedStartYear) * 12 + refDate.getUTCMonth();
    let cumCorrH = carryCorrectiveHours;
    let cumProH = carryProactiveHours;
    const monthlyTrend = monthlyBacklog.map((m, idx) => {
      cumCorrH += m.correctiveHours;
      cumProH += m.proactiveHours;
      const active = idx <= activeMonthIndex;
      return {
        year: m.year,
        month: m.month,
        label: m.label,
        active,
        correctiveOrders: m.correctiveOrders,
        proactiveOrders: m.proactiveOrders,
        correctiveWeeks: active && weeklyCapacityHours > 0 ? round(cumCorrH / weeklyCapacityHours, 1) : null,
        proactiveWeeks: active && weeklyCapacityHours > 0 ? round(cumProH / weeklyCapacityHours, 1) : null
      };
    });

    const stagePriority = { pronto: 0, planejado: 1, planejavel: 2 };
    openOrdersDetailed.sort((a, b) => {
      const s = stagePriority[a.stage] - stagePriority[b.stage];
      if (s !== 0) return s;
      if (b.horasPlanejadas !== a.horasPlanejadas) return b.horasPlanejadas - a.horasPlanejadas;
      return b.ageDays - a.ageDays;
    });

    const prontoStage = stageMap.get('pronto');
    const backlog = {
      summary: {
        totalOrders: backlogTotalOrders,
        totalPlannedHours: round(backlogTotalHours, 1) || 0,
        readyOrders: prontoStage.orders,
        readyHours: round(prontoStage.hours, 1) || 0,
        weeklyCapacityHours: round(weeklyCapacityHours, 1) || 0,
        estimatedHeadcount,
        readyWeeks: weeklyCapacityHours > 0 ? round(prontoStage.hours / weeklyCapacityHours, 1) : null,
        totalWeeks: weeklyCapacityHours > 0 ? round(backlogTotalHours / weeklyCapacityHours, 1) : null,
        avgAgeDays: backlogTotalOrders > 0 ? Math.round(ageSum / backlogTotalOrders) : 0,
        over120DaysCount: over120Count,
        over120DaysPct: pct(over120Count, backlogTotalOrders, 1),
        benchmarkMinWeeks: 6,
        benchmarkMaxWeeks: 8
      },
      byStage: [...stageMap.values()].map((s) => ({ ...s, hours: round(s.hours, 1) || 0 })),
      byAging: agingBuckets.map((b) => ({ ...b, hours: round(b.hours, 1) || 0 })),
      monthlyTrend,
      ordersTable: openOrdersDetailed.slice(0, 200)
    };

    const plantComparison = [...plantStats.values()]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((ps) => {
        const maintH = ps.proactiveHours + ps.correctiveHours;
        return {
          plantId: ps.plantId,
          shortName: ps.shortName,
          acronym: ps.acronym,
          complexName: ps.complexName,
          mppProgrammed: ps.mppProgrammed,
          mppExecuted: ps.mppExecuted,
          mppInProgress: ps.mppInProgress,
          mppPct: pct(ps.mppExecuted, ps.mppProgrammed, 1),
          proactivePct: pct(ps.proactiveHours, maintH, 1),
          closurePct: pct(ps.closedOrders, ps.issuedOrders, 1),
          gatekeeperPct: pct(ps.treatedNotes, ps.totalNotes, 1),
          totalHours: round(ps.totalHours, 1) || 0,
          backlogOrders: ps.backlogOrders,
          backlogHours: round(ps.backlogHours, 1) || 0
        };
      });

    return {
      mpps,
      maintenanceIndex,
      executionAndWorkflow,
      backlog,
      plantComparison
    };
  });
  return { filters, ...payload };
}

function buildEmptyPayload() {
  return {
    mpps: aggregateMpps([]),
    maintenanceIndex: {
      totalMaintenanceHours: 0, proactiveHours: 0, correctiveHours: 0,
      proactivePct: null, correctivePct: null, breakdown: []
    },
    executionAndWorkflow: {
      auxiliariesPlan: { plannedHours: 0, executedHours: 0, executionRatePct: null, orderCount: 0 },
      gatekeeper: { totalNotes: 0, treatedNotes: 0, pendingNotes: 0, ratePct: null },
      ppmc: { eligibleNotes: 0, notesWithOrder: 0, ratePct: null },
      orderClosure: { issuedCount: 0, closedCount: 0, openCount: 0, ratePct: null },
      totalHours: { total: 0, maintenanceHours: 0, adminHours: 0, maintenancePct: null, adminPct: null },
      ordersByType: [], hoursByEquipment: [], monthlyHours: []
    },
    backlog: {
      summary: {
        totalOrders: 0, totalPlannedHours: 0, readyOrders: 0, readyHours: 0,
        weeklyCapacityHours: 0, estimatedHeadcount: 0, readyWeeks: null, totalWeeks: null,
        avgAgeDays: 0, over120DaysCount: 0, over120DaysPct: null,
        benchmarkMinWeeks: 6, benchmarkMaxWeeks: 8
      },
      byStage: [], byAging: [], monthlyTrend: [], ordersTable: []
    },
    plantComparison: []
  };
}

module.exports = {
  getMaintenanceIndicators,
  classifyOrderType,
  normalizeTeamGroup,
  normalizeEquipmentGroup,
  classifyBacklogStage,
  aggregateMpps,
  getAgingBucketIndex
};
