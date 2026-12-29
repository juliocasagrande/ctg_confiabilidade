const { sql, getPool } = require('../config/database');
const { getFidSimulatorData } = require('./fidSimulatorRepository');
const { forecastCache } = require('../services/readCache');

const forecastRevisions = new WeakMap();
let nextRevision = 0;

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const goals = ['80%', '100%', '120%'];
// Os dados anteriores podem compor a janela de 60 meses dos anos exibidos.
const FIRST_FORECAST_YEAR = 2006;

async function applyOfficialPlan(forecast, catalog, canViewAnnualCtg, allowedPlantIds, data) {
  const [baseYear, baseMonth] = data.mes_base.split('-').map(Number);
  const horizon = (forecast.year - baseYear) * 12 + 12 - baseMonth;
  if (!data.sql_conectado) {
    if (horizon > 0) {
      throw Object.assign(new Error('Plano de manutenção indisponível para calcular o Forecast.'), { statusCode: 503 });
    }
    return;
  }

  const { idReferenciaPadraoPct, moverMes, projetarPlanoOficial } = await import('../../public/js/fid-engine.mjs');
  const { computeHistoricalWindowMetrics } = await import('../../public/js/fid-plan-model.mjs');
  const lastComparisonYear = Number(moverMes(data.mes_base, 24).slice(0, 4));
  const comparisonYears = Array.from({ length: lastComparisonYear - baseYear + 1 }, (_, offset) => baseYear + offset);
  const visibleCegs = new Set(data.usinas.map(({ cod_ceg }) => cod_ceg));
  const historicalYears = new Set();
  const historicalCegs = new Set();
  for (const { cod_ceg, mes, mes_valido } of data.mensal) {
    if (!mes_valido || !visibleCegs.has(cod_ceg)) continue;
    const year = Number(mes.slice(0, 4));
    historicalYears.add(year);
    if (year === forecast.year) historicalCegs.add(cod_ceg);
  }
  forecast.years = [...new Set([...forecast.years, ...historicalYears, ...comparisonYears])];
  if (!forecast.years.includes(forecast.year) && forecast.year !== forecast.currentYear) return;

  const firstMonth = forecast.year < baseYear ? 12 : forecast.year === baseYear ? baseMonth : 0;
  const projectedMonths = months.slice(firstMonth);
  forecast.projectedMonths = projectedMonths;
  const historicalMonths = months.slice(0, firstMonth);
  const allowed = allowedPlantIds === null ? null : new Set(allowedPlantIds.map(Number));
  const plants = new Map(catalog.map((plant) => [plant.UHE_ID, plant]));
  const weightedPlants = catalog.filter((plant) => plant.power > 0);
  const canViewCtg = canViewAnnualCtg && (!allowed || weightedPlants.every((plant) => allowed.has(plant.UHE_ID)));
  const annualId = new Map(forecast.id.map((row) => [row.UHE_ID, row]));
  const annualFid = new Map(forecast.fid.map((row) => [row.UHE_ID, row]));
  const consolidated = new Map(forecast.ctg.map((row) => [row.KPI, row]));
  const officialByPlant = new Map();

  for (const row of [...forecast.id, ...forecast.fid, ...forecast.ctg]) {
    for (const month of projectedMonths) row[month] = null;
  }
  for (const plant of data.usinas) {
    const catalogPlant = plants.get(plant.plantId);
    if (!catalogPlant) continue;
    if (horizon <= 0 && !historicalCegs.has(plant.cod_ceg)
        && !annualId.has(plant.plantId) && !annualFid.has(plant.plantId)) continue;
    const { ORDEM, UHE_ID, UHE, UHE_SIGLA } = catalogPlant;
    const labels = { ORDEM, UHE_ID, UHE, UHE_SIGLA };
    const id = annualId.get(plant.plantId) || { ...labels };
    const fid = annualFid.get(plant.plantId) || { ...labels };
    annualId.set(plant.plantId, id);
    annualFid.set(plant.plantId, fid);
    const idRef = idReferenciaPadraoPct(plant.id_referencia) / 100;
    if (!(idRef > 0 && idRef <= 1)) continue;
    const officialMonths = new Map();
    officialByPlant.set(plant.plantId, officialMonths);
    const addMonth = (month, result) => {
      officialMonths.set(month, result);
      id[month] = result.id_verificado;
      fid[month] = result.fid_bruto;
    };
    historicalMonths.forEach((month, index) => {
      const competence = `${forecast.year}-${String(index + 1).padStart(2, '0')}`;
      const result = computeHistoricalWindowMetrics(data, plant.cod_ceg, competence, idRef);
      if (result.id_verificado !== null) addMonth(month, result);
    });
    if (horizon > 0 && horizon <= 264) {
      const { resultados } = projetarPlanoOficial(data, plant.cod_ceg, horizon, { idRef });
      const recent = resultados.slice(-projectedMonths.length);
      projectedMonths.forEach((month, index) => addMonth(month, recent[index]));
    }
  }

  const sortPlants = (a, b) => a.ORDEM - b.ORDEM
    || (a.UHE_SIGLA ?? '').localeCompare(b.UHE_SIGLA ?? '')
    || a.UHE_ID - b.UHE_ID;
  forecast.id = [...annualId.values()].sort(sortPlants);
  forecast.fid = [...annualFid.values()].sort(sortPlants);

  if (canViewCtg && weightedPlants.length) {
    const totalPower = weightedPlants.reduce((total, plant) => total + plant.power, 0);
    forecast.ctg = [['FID', 'fid_bruto'], ['ID', 'id_verificado']].flatMap(([kpi, field]) => {
      if (horizon <= 0 && !consolidated.has(kpi)) return [];
      const row = consolidated.get(kpi) || { KPI: kpi };
      for (const month of months) {
        let weighted = 0;
        for (const plant of weightedPlants) {
          const value = officialByPlant.get(plant.UHE_ID)?.get(month)?.[field];
          if (value == null) {
            weighted = null;
            break;
          }
          weighted += value * plant.power;
        }
        if (weighted !== null) row[month] = weighted / totalPower;
      }
      return [row];
    });
  }
}

function applySqlGoalsFallback(forecast, catalog, metaRows) {
  if (!Array.isArray(metaRows) || !metaRows.length) return;
  const byPlant = new Map(metaRows.map((row) => [Number(row.UHE_ID), row]));
  const fillRow = (target, meta, prefix) => {
    if (!target || !meta) return;
    for (const goal of goals) {
      const current = Number(target[goal]);
      const fallback = Number(meta[`${prefix}_${goal}`]);
      if ((!Number.isFinite(current) || current === 0) && Number.isFinite(fallback) && fallback > 0) {
        target[goal] = fallback;
      }
    }
  };
  for (const row of forecast.id) fillRow(row, byPlant.get(Number(row.UHE_ID)), 'ID');
  for (const row of forecast.fid) fillRow(row, byPlant.get(Number(row.UHE_ID)), 'FID');

  const weightedPlants = (catalog || []).filter((plant) => Number(plant.power) > 0 && byPlant.has(Number(plant.UHE_ID)));
  const totalPower = weightedPlants.reduce((sum, plant) => sum + Number(plant.power), 0);
  if (totalPower > 0) {
    for (const ctgRow of forecast.ctg) {
      const prefix = ctgRow.KPI === 'FID' ? 'FID' : 'ID';
      for (const goal of goals) {
        const current = Number(ctgRow[goal]);
        if (Number.isFinite(current) && current > 0) continue;
        let weighted = 0;
        let powerUsed = 0;
        for (const plant of weightedPlants) {
          const val = Number(byPlant.get(Number(plant.UHE_ID))?.[`${prefix}_${goal}`]);
          if (Number.isFinite(val) && val > 0) {
            weighted += val * Number(plant.power);
            powerUsed += Number(plant.power);
          }
        }
        if (powerUsed > 0) ctgRow[goal] = weighted / powerUsed;
      }
    }
  }
}

/** Usa a janela ONS e o plano oficial, com metas e histórico legado da view anual. */
async function listForecast(value, allowedPlantIds = null) {
  const supplied = value !== null && value !== undefined && value !== '';
  if (supplied && (!/^\d{4}$/.test(String(value)) || Number(value) < 1000 || Number(value) > 9999)) {
    const error = new Error('Ano inválido. Informe um ano com quatro dígitos.');
    error.statusCode = 400;
    throw error;
  }
  const year = supplied ? Number(value) : null;
  const scope = allowedPlantIds === null ? null : [...new Set(allowedPlantIds.map(Number))].sort((a, b) => a - b);
  const data = scope?.length === 0 ? null : await getFidSimulatorData({
    allowedPlantIds: scope, includeSager: false, includeFinancial: false
  });
  const load = () => queryForecast(year, scope, data);
  if (!data?.sql_conectado) return load();
  if (!forecastRevisions.has(data)) forecastRevisions.set(data, ++nextRevision);
  return forecastCache.get(JSON.stringify([year, scope, forecastRevisions.get(data)]), load);
}

async function queryForecast(selectedYear, allowedPlantIds, data) {
  const pool = await getPool();
  const plantQuery = (kpi) => `SELECT [ORDEM], [UHE_ID], [UHE], [UHE_SIGLA],
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')},
    ${goals.map((goal) => `[${kpi} GOAL ${goal}] AS [${goal}]`).join(', ')}
    FROM #Annual WHERE UHE_ID > 0
      AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
    ORDER BY [ORDEM], [UHE_SIGLA], [UHE_ID];`;
  const canViewCtg = `(@allowedPlants IS NULL OR NOT EXISTS (SELECT 1 FROM #Annual other
    WHERE other.UHE_ID > 0 AND other.UHE_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))))`;
  const ctgQuery = (kpi) => `SELECT '${kpi}' AS KPI,
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')},
    ${goals.map((goal) => `[${kpi} GOAL ${goal}] AS [${goal}]`).join(', ')}
    FROM #Annual WHERE UHE_ID = 0 AND ${canViewCtg}`;
  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
    .input('year', sql.Int, selectedYear)
    .query(`
      DECLARE @selectedYear int = COALESCE(@year, YEAR(SYSDATETIME()));
      SELECT * INTO #Annual FROM dbo.vPERF_KPI_PARAMETROS_ANUAL WHERE ANO = @selectedYear;
      ${plantQuery('FID')}
      ${plantQuery('ID')}
      ${ctgQuery('FID')} UNION ${ctgQuery('ID')} ORDER BY KPI;
      SELECT DISTINCT ANO FROM dbo.PERF_KPI_PARAMETROS WHERE ANO BETWEEN 1000 AND 9999
        AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))) ORDER BY ANO DESC;
      SELECT @selectedYear AS year, YEAR(SYSDATETIME()) AS currentYear,
        CASE WHEN ${canViewCtg} THEN 1 ELSE 0 END AS canViewCtg;
      SELECT ORDEM, UP_COD AS UHE_ID, COALESCE(NOME_CURTO, NOME) AS UHE,
        SIGLA AS UHE_SIGLA, CAST(POTENCIA_ONS AS float) AS power
      FROM dbo.ENG_UHES WHERE ATIVO = 1 ORDER BY UP_COD;
      SELECT M.UHE_ID,
        CAST(M.[ID GOAL 80%] AS float) AS [ID_80%],
        CAST(M.[ID GOAL 100%] AS float) AS [ID_100%],
        CAST(M.[ID GOAL 120%] AS float) AS [ID_120%],
        CAST(M.[FID GOAL 80%] AS float) AS [FID_80%],
        CAST(M.[FID GOAL 100%] AS float) AS [FID_100%],
        CAST(M.[FID GOAL 120%] AS float) AS [FID_120%]
      FROM dbo.PERF_METAS_CTG AS M
      WHERE M.ANO = @selectedYear AND M.UHE_ID IS NOT NULL;
      DROP TABLE #Annual;
    `);
  const { year, currentYear, canViewCtg: canViewAnnualCtg } = result.recordsets[4][0];
  const forecast = {
    year,
    currentYear,
    years: result.recordsets[3].map((row) => row.ANO),
    projectedMonths: [],
    fid: result.recordsets[0],
    id: result.recordsets[1],
    ctg: result.recordsets[2]
  };
  if (allowedPlantIds?.length !== 0) {
    await applyOfficialPlan(forecast, result.recordsets[5], canViewAnnualCtg, allowedPlantIds, data);
    applySqlGoalsFallback(forecast, result.recordsets[5], result.recordsets[6]);
  }
  forecast.years = forecast.years.filter((year) => year >= FIRST_FORECAST_YEAR).sort((a, b) => b - a);
  return forecast;
}

module.exports = { listForecast };
