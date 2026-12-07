const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
if (!process.env.SQL_REQUEST_TIMEOUT_MS) process.env.SQL_REQUEST_TIMEOUT_MS = '180000';
const { getPool, closePool } = require('../config/database');

const EXPECTED_FID_INDEXES = [
  'IX_PERF_ONS_SAGER_UG_NUMONS_DATA',
  'IX_PERF_DESLIG_FORCADO_SAGER_COV',
  'IX_PLAN_MANUTENCAO_PLANO_ATIVO_UHE',
  'IX_PERF_SIM_COMP_USUARIO_COV',
  'IX_ENG_ACESSO_U_APP_UHE_SPEC'
];

function splitSqlBatches(script) {
  return String(script)
    .split(/^\s*GO\s*$/gim)
    .map((b) => b.trim())
    .filter(Boolean);
}

/** Cria de forma idempotente os 5 índices de cobertura do Simulador FID (Migration 019). */
async function runFidPerformanceIndexesMigration({ closeAfter = true } = {}) {
  const sqlPath = path.resolve(__dirname, '..', 'migrations', '019_fid_simulator_performance_indexes.sql');
  const script = await fs.readFile(sqlPath, 'utf8');
  const batches = splitSqlBatches(script);
  const pool = await getPool();
  try {
    for (let i = 0; i < batches.length; i += 1) {
      await pool.request().batch(batches[i]);
    }
    const inList = EXPECTED_FID_INDEXES.map((name) => `'${name}'`).join(', ');
    const check = await pool.request().query(`
      SELECT OBJECT_NAME(i.object_id) AS tabela, i.name AS indice, i.type_desc AS tipo
      FROM sys.indexes AS i
      WHERE i.name IN (${inList})
      ORDER BY tabela, indice;
    `);
    const found = new Set(check.recordset.map((r) => r.indice));
    const missing = EXPECTED_FID_INDEXES.filter((name) => !found.has(name));
    if (missing.length) {
      throw new Error(`Índices ausentes após Migration 019: ${missing.join(', ')}`);
    }
    return { total: check.recordset.length, indexes: check.recordset };
  } finally {
    if (closeAfter) await closePool();
  }
}

if (require.main === module) {
  runFidPerformanceIndexesMigration({ closeAfter: true })
    .then((result) => {
      console.log(`Migration 019 concluída: ${result.total}/${EXPECTED_FID_INDEXES.length} índices presentes.`);
      console.table(result.indexes);
    })
    .catch((error) => {
      console.error('Falha na Migration 019:', error.message);
      process.exitCode = 1;
    });
}

module.exports = { runFidPerformanceIndexesMigration, EXPECTED_FID_INDEXES };
