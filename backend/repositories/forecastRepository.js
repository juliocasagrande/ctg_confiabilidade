const { sql, getPool } = require('../config/database');
const { getFidSimulatorData } = require('./fidSimulatorRepository');

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];

async function applyOfficialPlan(forecast, catalog, canViewAnnualCtg, allowedPlantIds) {
  const data = await getFidSimulatorData({ allowedPlantIds, includeSager: false });
  const [baseYear, baseMonth] = data.mes_base.split('-').map(Number);
  const horizon = (forecast.year - baseYear) * 12 + 12 - baseMonth;
  if (!data.sql_conectado) {
    if (horizon > 0) {
      throw Object.assign(new Error('Plano de manutenção indisponível para calcular o Forecast.'), { statusCode: 503 });
    }
    return;
  }

  const { idReferenciaPadraoPct, moverMes, projetarPlanoOficial } = await import('../../public/js/fid-engine.mjs');
  const {
    computeHistoricalWindowMetrics,
    evaluateAvailabilityTargetsForPlants,
    consolidateAvailabilityTargets
  } = await import('../../public/js/fid-plan-model.mjs');
  const lastComparisonYear = Number(moverMes(data.mes_base, 24).slice(0, 4));
  const comparisonYears = Array.from({ length: lastComparisonYear - baseYear + 1 }, (_, offset) => baseYear + offset);
  forecast.years = [...new Set([...forecast.years, ...comparisonYears])].sort((a, b) => b - a);
  if (!forecast.years.includes(forecast.year) && forecast.year !== forecast.currentYear) return;

  const firstMonth = forecast.year < baseYear ? 12 : forecast.year === baseYear ? baseMonth : 0;
  const projectedMonths = months.slice(firstMonth);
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
    if (horizon <= 0 && !annualId.has(plant.plantId) && !annualFid.has(plant.plantId)) continue;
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

  const targetPlants = data.usinas.filter((plant) => plants.has(plant.plantId));
  const targetsByPlant = evaluateAvailabilityTargetsForPlants(data, targetPlants, {
    year: forecast.year, chartStartYear: forecast.year
  });
  const targetsByCeg = new Map(targetsByPlant.map((entry) => [entry.codCeg, entry]));
  const writeTargets = (row, entry, field) => {
    if (!row || !entry) return;
    const december = entry.decembers.indexOf(`${forecast.year}-12`);
    for (const target of entry.targets) row[`${target.level}%`] = target[field][december];
  };
  for (const plant of targetPlants) {
    const entry = targetsByCeg.get(plant.cod_ceg);
    writeTargets(annualId.get(plant.plantId), entry, 'annual');
    writeTargets(annualFid.get(plant.plantId), entry, 'fidAnnual');
  }
  if (canViewCtg && targetsByPlant.length) {
    const entry = targetsByPlant.length > 1 ? consolidateAvailabilityTargets(targetsByPlant) : targetsByPlant[0];
    for (const row of forecast.ctg) writeTargets(row, entry, row.KPI === 'ID' ? 'annual' : 'fidAnnual');
  }
}

/** Usa a janela ONS e o plano oficial, com histórico legado da view anual. */
async function listForecast(value, allowedPlantIds = null) {
  const supplied = value !== null && value !== undefined && value !== '';
  if (supplied && (!/^\d{4}$/.test(String(value)) || Number(value) < 1000 || Number(value) > 9999)) {
    const error = new Error('Ano inválido. Informe um ano com quatro dígitos.');
    error.statusCode = 400;
    throw error;
  }
  const pool = await getPool();
  const plantQuery = (kpi) => `SELECT [ORDEM], [UHE_ID], [UHE], [UHE_SIGLA],
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')}
    FROM #Annual WHERE UHE_ID > 0
      AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
    ORDER BY [ORDEM], [UHE_SIGLA], [UHE_ID];`;
  const canViewCtg = `(@allowedPlants IS NULL OR NOT EXISTS (SELECT 1 FROM #Annual other
    WHERE other.UHE_ID > 0 AND other.UHE_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))))`;
  const ctgQuery = (kpi) => `SELECT '${kpi}' AS KPI,
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')}
    FROM #Annual WHERE UHE_ID = 0 AND ${canViewCtg}`;
  const result = await pool.request()
    .input('allowedPlants', sql.NVarChar(sql.MAX), allowedPlantIds == null ? null : JSON.stringify(allowedPlantIds))
    .input('year', sql.Int, supplied ? Number(value) : null)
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
      DROP TABLE #Annual;
    `);
  const { year, currentYear, canViewCtg: canViewAnnualCtg } = result.recordsets[4][0];
  const forecast = {
    year,
    currentYear,
    years: result.recordsets[3].map((row) => row.ANO),
    fid: result.recordsets[0],
    id: result.recordsets[1],
    ctg: result.recordsets[2]
  };
  if (allowedPlantIds?.length !== 0) {
    await applyOfficialPlan(forecast, result.recordsets[5], canViewAnnualCtg, allowedPlantIds);
  }
  return forecast;
}

module.exports = { listForecast };
