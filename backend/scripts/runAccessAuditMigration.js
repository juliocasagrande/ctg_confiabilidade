const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');
/** Complementa autoria e datas sem inventar auditoria histórica. */
async function run() {
  try {
    const pool = await getPool();
    await pool.request().batch(await fs.readFile(path.join(__dirname, '../migrations/004_add_access_audit.sql'), 'utf8'));
    console.log('Auditoria RBAC atualizada.');
  } finally { await closePool(); }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
