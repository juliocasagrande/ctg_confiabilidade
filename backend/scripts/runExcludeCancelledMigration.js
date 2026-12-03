const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
const { getPool, closePool } = require('../config/database');

async function runExcludeCancelledMigration({ closeAfter = true } = {}) {
  const sqlPath = path.resolve(__dirname, '..', 'migrations', '011_exclude_cancelled_maintenances.sql');
  const script = fs.readFileSync(sqlPath, 'utf8');
  const batches = script
    .split(/^\s*GO\s*$/gim)
    .map((b) => b.trim())
    .filter(Boolean);

  const pool = await getPool();
  try {
    for (let i = 0; i < batches.length; i += 1) {
      await pool.request().query(batches[i]);
      console.log(`Batch ${i + 1}/${batches.length} aplicado com sucesso.`);
    }
    console.log('Migration 011 (exclusão de manutenções canceladas nas views) concluída com sucesso.');
    return { batches: batches.length };
  } finally {
    if (closeAfter) await closePool();
  }
}

if (require.main === module) {
  runExcludeCancelledMigration().catch((error) => {
    console.error('Falha na migration 011:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { runExcludeCancelledMigration };
