const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Prepara colunas PI, restrições e base histórica durável em PLAN_MPP_CONFIG_UG. */
async function runMppPiFactorMigration() {
  try {
    const source = (await Promise.all([
      '014_prepare_mpp_pi_utilization_factor.sql',
      '015_ug_realtime_baseline.sql'
    ].map(filename => fs.readFile(path.join(__dirname, '../migrations', filename), 'utf8')))).join('\nGO\n');
    const batches = source
      .split(/^\s*GO\s*$/gim)
      .map((chunk) => chunk.trim())
      .filter(Boolean);
    const pool = await getPool();
    for (const batch of batches) {
      await pool.request().batch(batch);
    }
    const result = await pool.request().query(`
      SELECT COLUMN_NAME AS coluna, DATA_TYPE AS tipo, IS_NULLABLE AS anulavel
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME = 'PLAN_MPP_CONFIG_UG'
      ORDER BY ORDINAL_POSITION;
    `);
    console.table(result.recordset);
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  runMppPiFactorMigration().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { runMppPiFactorMigration };
