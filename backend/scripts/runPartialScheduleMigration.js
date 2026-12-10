const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env') });
const { getPool, closePool } = require('../config/database');

async function main() {
  const sqlPath = path.resolve(__dirname, '..', 'migrations', '023_add_partial_schedule_json.sql');
  const script = fs.readFileSync(sqlPath, 'utf8');
  const pool = await getPool();
  await pool.request().batch(script);
  console.log('Migration 023_add_partial_schedule_json.sql aplicada com sucesso.');
}

main()
  .catch((error) => {
    console.error('Falha ao aplicar migration 023:', error.message);
    process.exitCode = 1;
  })
  .finally(() => closePool().catch(() => {}));
