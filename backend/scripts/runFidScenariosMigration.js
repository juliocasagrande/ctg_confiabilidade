const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Cria as tabelas de cenários simulados (e compartilhamento) do Simulador FID de forma idempotente. */
async function runFidScenariosMigration() {
  try {
    const baseSource = await fs.readFile(
      path.join(__dirname, '../migrations/006_create_fid_simulator_scenarios.sql'),
      'utf8'
    );
    const sharingSource = await fs.readFile(
      path.join(__dirname, '../migrations/012_create_fid_scenario_sharing.sql'),
      'utf8'
    );
    const sharePermSource = await fs.readFile(
      path.join(__dirname, '../migrations/017_add_fid_scenario_share_permission.sql'),
      'utf8'
    );
    const pool = await getPool();
    await pool.request().batch(baseSource);
    await pool.request().batch(sharingSource);
    await pool.request().batch(sharePermSource);
    const result = await pool.request().query(`
      SELECT TABLE_NAME AS tabela, COUNT(*) AS colunas
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_NAME IN ('PERF_SIMULACAO_CENARIO', 'PERF_SIMULACAO_CENARIO_EVENTO', 'PERF_SIMULACAO_CENARIO_COMPARTILHAMENTO')
      GROUP BY TABLE_NAME
      ORDER BY TABLE_NAME;
    `);
    console.table(result.recordset);
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  runFidScenariosMigration().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { runFidScenariosMigration };
