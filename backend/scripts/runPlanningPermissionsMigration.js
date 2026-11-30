const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Cadastra as permissões granulares de cenários e gravação em produção em PLANEJAMENTO/GERAL. */
async function run() {
  try {
    const pool = await getPool();
    await pool.request().batch(
      await fs.readFile(path.join(__dirname, '../migrations/009_add_planning_granular_permissions.sql'), 'utf8')
    );
    console.log('Permissões granulares de PLANEJAMENTO atualizadas com sucesso.');
  } finally {
    await closePool();
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
