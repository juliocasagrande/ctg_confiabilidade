const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
const { getPool, closePool } = require('../config/database');

/** Cadastra a aplicação LAKEHOUSE, módulos, permissões e perfis na estrutura RBAC de ctg_confiabilidade. */
async function run() {
  try {
    const pool = await getPool();
    await pool.request().batch(
      await fs.readFile(path.join(__dirname, '../migrations/020_add_lakehouse_access_control.sql'), 'utf8')
    );
    console.log('Estrutura RBAC da aplicação LAKEHOUSE atualizada com sucesso.');
  } finally {
    await closePool();
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
