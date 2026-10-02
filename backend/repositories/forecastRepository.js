const { sql, getPool } = require('../config/database');

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const goals = ['80%', '100%', '120%'];

/** Consulta os três conjuntos anuais com o ano tipado, sem alterar a escala dos dados. */
async function listForecast(value) {
  const supplied = value !== null && value !== undefined && value !== '';
  if (supplied && (!/^\d{4}$/.test(String(value)) || Number(value) < 1000 || Number(value) > 9999)) {
    const error = new Error('Ano inválido. Informe um ano com quatro dígitos.');
    error.statusCode = 400;
    throw error;
  }
  const pool = await getPool();
  const source = '[Engenharia].[dbo].[vPERF_KPI_PARAMETROS_ANUAL]';
  const plantQuery = (kpi) => `SELECT [ORDEM], [UHE_ID], [UHE_SIGLA],
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')},
    ${goals.map((goal) => `[${kpi} GOAL ${goal}] AS [${goal}]`).join(', ')}
    FROM ${source} WHERE ANO = @selectedYear AND UHE_ID > 0
    ORDER BY [ORDEM], [UHE_SIGLA], [UHE_ID];`;
  const ctgQuery = (kpi) => `SELECT '${kpi}' AS KPI,
    ${months.map((month) => `[${kpi}_${month}] AS [${month}]`).join(', ')},
    ${goals.map((goal) => `[${kpi} GOAL ${goal}] AS [${goal}]`).join(', ')}
    FROM ${source} WHERE ANO = @selectedYear AND UHE_ID = 0`;
  const result = await pool.request().input('year', sql.Int, supplied ? Number(value) : null).query(`
    DECLARE @selectedYear int = COALESCE(@year, YEAR(SYSDATETIME()));
    ${plantQuery('FID')}
    ${plantQuery('ID')}
    ${ctgQuery('FID')} UNION ${ctgQuery('ID')} ORDER BY KPI;
    SELECT DISTINCT ANO FROM ${source} WHERE ANO BETWEEN 1000 AND 9999 ORDER BY ANO DESC;
    SELECT @selectedYear AS year, YEAR(SYSDATETIME()) AS currentYear;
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
