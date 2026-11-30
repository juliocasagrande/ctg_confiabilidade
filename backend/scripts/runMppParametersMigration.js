const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Cria as tabelas de parâmetros e rastreio do cálculo automático de MPPs de forma idempotente. */
async function runMppParametersMigration() {
  try {
    const source = await fs.readFile(
      path.join(__dirname, '../migrations/008_create_mpp_parameters.sql'),
      'utf8'
    );
    const pool = await getPool();
    await pool.request().batch(source);
    const result = await pool.request().query(`
      SELECT TABLE_NAME AS tabela, COUNT(*) AS colunas
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME IN ('PLAN_MPP_CONFIG_UHE', 'PLAN_MPP_CONFIG_UG', 'PLAN_MPP_AUTO_ORIGEM')
      GROUP BY TABLE_NAME
      ORDER BY TABLE_NAME;
    `);
    console.table(result.recordset);
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  runMppParametersMigration().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { runMppParametersMigration };
