const { getPool, closePool } = require('../config/database');

/** Exibe somente metadados de ENG_UHES para apoiar a configuração da integração. */
async function inspectUhesSchema() {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT TABLE_SCHEMA, COLUMN_NAME, DATA_TYPE
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'ENG_UHES'
      ORDER BY ORDINAL_POSITION
    `);
    console.table(result.recordset);

    const summary = await pool.request().query(`
      SELECT
        COUNT(*) AS activeUhes,
        SUM(CASE WHEN LATITUDE IS NULL OR LONGITUDE IS NULL THEN 1 ELSE 0 END) AS withoutCoordinates
      FROM dbo.ENG_UHES
      WHERE ATIVO = 1;

      SELECT DISTINCT LTRIM(RTRIM(POLO_NOME)) AS complexName
      FROM dbo.ENG_UHES
      WHERE ATIVO = 1 AND NULLIF(LTRIM(RTRIM(POLO_NOME)), '') IS NOT NULL
      ORDER BY complexName;

      SELECT COALESCE(NULLIF(LTRIM(RTRIM(PREFIXO)), ''), 'SEM PREFIXO') AS prefix, COUNT(*) AS quantity
      FROM dbo.ENG_UHES
      WHERE ATIVO = 1
      GROUP BY COALESCE(NULLIF(LTRIM(RTRIM(PREFIXO)), ''), 'SEM PREFIXO')
      ORDER BY prefix;
    `);
    console.table(summary.recordsets[0]);
    console.table(summary.recordsets[1]);
    console.table(summary.recordsets[2]);
  } finally {
    await closePool();
  }
}

inspectUhesSchema().catch((error) => {
  console.error(`Não foi possível consultar o esquema: ${error.message}`);
  process.exitCode = 1;
});
