const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
const { getPool, closePool } = require('../config/database');

async function runOnsViewsMigration() {
  const sqlPath = path.resolve(__dirname, '..', 'migrations', '007_fix_ons_views_and_calculations.sql');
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
    console.log('Migration 007 (views ONS/ID/FID) concluída com sucesso.');
  } finally {
    await closePool();
  }
}

runOnsViewsMigration().catch((error) => {
  console.error('Falha na migration 007:', error.message);
  process.exitCode = 1;
});
