const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
if (!process.env.SQL_REQUEST_TIMEOUT_MS) process.env.SQL_REQUEST_TIMEOUT_MS = '180000';
const { getPool, closePool } = require('../config/database');

const EXPECTED_INDEXES = [
  'IX_PERF_DESLIG_FORCADO_CTG_INICIO',
  'IX_PERF_DESLIG_FORCADO_ATIVO_CTG_INICIO',
  'IX_PERF_DESLIG_FORCADO_SAGER_ID',
  'IX_PERF_ONS_SAGER_UG_DATA_ID',
  'IX_PERF_ONS_SAGER_DATA_INICIO',
  'IX_PERF_ONS_SAGER_PARAM_ORIGEM_HRD',
  'IX_PERF_ONS_SAGER_PARAM_ATIVO_INICIO',
  'IX_PERF_KPI_PARAMETROS_ANO_MES',
  'IX_PLAN_MANUTENCAO_PERIODO_PLAN_IDX',
  'IX_PLAN_MANUTENCAO_PERIODO_DATAS',
  'IX_PLAN_HORIMETRO_MANUT_TIPO_ATIVO',
  'IX_PERF_CONTROLE_RISCO_UHE_ANO',
  'IX_ENG_ATIVOS_UHE_UHE_NOME',
  'IX_ENG_ACESSO_U_APP_UHE_USER'
];

/** Cria de forma idempotente os 14 índices não-redundantes de performance (Migration 010). */
async function runPerformanceIndexesMigration({ closeAfter = true } = {}) {
  const sqlPath = path.resolve(__dirname, '..', 'migrations', '010_performance_indexes_and_view_sargability.sql');
  const script = await fs.readFile(sqlPath, 'utf8');
  const pool = await getPool();
  try {
    await pool.request().batch(script);
    const inList = EXPECTED_INDEXES.map((name) => `'${name}'`).join(', ');
    const check = await pool.request().query(`
      SELECT OBJECT_NAME(i.object_id) AS tabela, i.name AS indice, i.type_desc AS tipo
      FROM sys.indexes AS i
      WHERE i.name IN (${inList})
      ORDER BY tabela, indice;
    `);
    const found = new Set(check.recordset.map((r) => r.indice));
    const missing = EXPECTED_INDEXES.filter((name) => !found.has(name));
    if (missing.length) {
      throw new Error(`Índices ausentes após Migration 010: ${missing.join(', ')}`);
    }
    return { total: check.recordset.length, indexes: check.recordset };
  } finally {
    if (closeAfter) await closePool();
  }
}

if (require.main === module) {
  runPerformanceIndexesMigration({ closeAfter: true })
    .then((result) => {
      console.log(`Migration 010 concluída: ${result.total}/${EXPECTED_INDEXES.length} índices presentes.`);
      console.table(result.indexes);
    })
    .catch((error) => {
      console.error('Falha na Migration 010:', error.message);
      process.exitCode = 1;
    });
}

module.exports = { runPerformanceIndexesMigration, EXPECTED_INDEXES };
