'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Aplica a correção de overflow de DATEADD na view dbo.vPLAN_HORIMETROS. */
async function runFixHorimetrosViewMigration() {
  try {
    const source = await fs.readFile(
      path.join(__dirname, '../migrations/016_fix_vplan_horimetros_dateadd_overflow.sql'),
      'utf8'
    );
    const batches = source
      .split(/^\s*GO\s*$/gim)
      .map((chunk) => chunk.trim())
      .filter(Boolean);
    const pool = await getPool();
    for (const batch of batches) {
      await pool.request().batch(batch);
    }
    const check = await pool.request().query(`
      SELECT COUNT(*) AS totalUgs,
        COUNT(EXPECTATIVA_PROXIMA_MPP1) AS withExp1,
        COUNT(EXPECTATIVA_PROXIMA_MPP2) AS withExp2
      FROM dbo.vPLAN_HORIMETROS;
    `);
    console.table(check.recordset);
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  runFixHorimetrosViewMigration().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { runFixHorimetrosViewMigration };
