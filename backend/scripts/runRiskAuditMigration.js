const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Adiciona a auditoria dos riscos sem atribuir autoria retroativa aos registros antigos. */
async function runRiskAuditMigration() {
  try {
    const source = await fs.readFile(path.join(__dirname,'../migrations/003_add_risk_audit.sql'),'utf8');
    const pool = await getPool();
    await pool.request().batch(source);
    const result = await pool.request().query(`
      SELECT name AS campo,TYPE_NAME(user_type_id) AS tipo,is_nullable AS permiteNulo
      FROM sys.columns WHERE object_id=OBJECT_ID('dbo.PERF_CONTROLE_RISCO')
      AND name IN ('CRIADO_POR','CRIADO_EM','ALTERADO_POR','ALTERADO_EM');
    `);
    console.table(result.recordset);
  } finally { await closePool(); }
}
if (require.main === module) runRiskAuditMigration().catch(error => { console.error(error.message); process.exitCode=1; });
module.exports = { runRiskAuditMigration };
