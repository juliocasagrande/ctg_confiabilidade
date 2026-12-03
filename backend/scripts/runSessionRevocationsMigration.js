'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');
async function run() {
  try {
    const pool = await getPool();
    await pool.request().batch(await fs.readFile(path.join(__dirname, '../migrations/013_create_session_revocations.sql'), 'utf8'));
    console.log('Persistência de revogações de sessão preparada.');
  } finally { await closePool(); }
}
if (require.main === module) run().catch(error => {
  console.error('Falha ao preparar revogações de sessão:', error.code || error.name);
  process.exitCode = 1;
});
module.exports = { run };
