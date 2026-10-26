const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');
/** Acrescenta concessões por módulo sem converter concessões globais existentes. */
async function run() {
  try {
    const pool = await getPool();
    await pool.request().batch(await fs.readFile(path.join(__dirname, '../migrations/005_add_user_access_module.sql'), 'utf8'));
    console.log('Escopo por módulo atualizado.');
  } finally { await closePool(); }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
