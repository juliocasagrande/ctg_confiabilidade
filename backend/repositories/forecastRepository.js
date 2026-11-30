const { sql, getPool } = require('../config/database');

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const goals = ['80%', '100%', '120%'];

/** Consulta os três conjuntos anuais com o ano tipado, sem alterar a escala dos dados. */
async function listForecast(value, allowedPlantIds = null) {
  const supplied = value !== null && value !== undefined && value !== '';
  if (supplied && (!/^\d{4}$/.test(String(value)) || Number(value) < 1000 || Number(value) > 9999)) {
    const error = new Error('Ano inválido. Informe um ano com quatro dígitos.');
    error.statusCode = 400;
    throw error;
  }
  const pool = await getPool();
  const plantQuery = (kpi) => `SELECT [ORDEM], [UHE_ID], [UHE_SIGLA],
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')},
    ${goals.map((goal) => `[${kpi} GOAL ${goal}] AS [${goal}]`).join(', ')}
    FROM #Annual WHERE UHE_ID > 0
      AND (@allowedPlants IS NULL OR UHE_ID IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants)))
    ORDER BY [ORDEM], [UHE_SIGLA], [UHE_ID];`;
  const ctgQuery = (kpi) => `SELECT '${kpi}' AS KPI,
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')},
    ${goals.map((goal) => `[${kpi} GOAL ${goal}] AS [${goal}]`).join(', ')}
    FROM #Annual WHERE UHE_ID = 0
      AND (@allowedPlants IS NULL OR NOT EXISTS (SELECT 1 FROM #Annual other
        WHERE other.UHE_ID > 0 AND other.UHE_ID NOT IN (SELECT CONVERT(int,value) FROM OPENJSON(@allowedPlants))))`;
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
      SELECT @selectedYear AS year, YEAR(SYSDATETIME()) AS currentYear;
      DROP TABLE #Annual;
    `);
  return {
    ...result.recordsets[4][0],
    years: result.recordsets[3].map((row) => row.ANO),
    fid: result.recordsets[0],
    id: result.recordsets[1],
    ctg: result.recordsets[2]
  };
}

module.exports = { listForecast };
