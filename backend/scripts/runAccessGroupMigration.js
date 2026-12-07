const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

async function run() {
  try {
    const rollback = process.argv.includes('--rollback');
    const filename = rollback ? '018_rollback_access_groups.sql' : '018_add_access_groups.sql';
    const migration = await fs.readFile(path.join(__dirname, '../migrations', filename), 'utf8');
    const pool = await getPool();
    const result = await pool.request().batch(migration);
    if (rollback) {
      console.log(result.recordset[0].groupsPreserved
        ? 'Grupos desativados. As configurações gravadas foram preservadas para reaplicação.'
        : 'Migração revertida. A estrutura vazia dos grupos foi removida.');
    } else console.log('Estrutura de grupos de usuários atualizada.');
  } finally {
    await closePool();
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
