const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
const { getPool, closePool } = require('../config/database');

/** Cria a aplicação raiz ENGENHARIA (módulos SIMULADOR_FID, LAKEHOUSE e FATOR_UTILIZACAO_UGS) e migra concessões existentes. */
async function run() {
  try {
    const pool = await getPool();
    await pool.request().batch(
      await fs.readFile(path.join(__dirname, '../migrations/021_create_engenharia_application.sql'), 'utf8')
    );
    await pool.request().batch(
      await fs.readFile(path.join(__dirname, '../migrations/022_add_fator_utilizacao_ugs_access.sql'), 'utf8')
    );
    console.log('Aplicação ENGENHARIA (Simulador FID, Lakehouse e Fator Utilização UGs) migrada com sucesso.');
  } finally {
    await closePool();
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
