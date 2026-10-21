const fs = require('node:fs/promises');
const path = require('node:path');
const { getPool, closePool } = require('../config/database');

/** Cria contador anual, inicializa pelo legado e garante unicidade dos códigos. */
async function runRiskNumberingMigration() {
  try {
    const source = await fs.readFile(path.join(__dirname,'../migrations/002_create_risk_numbering.sql'),'utf8');
    const pool = await getPool();
    await pool.request().batch(source);
    const result = await pool.request().query('SELECT ANO,ULTIMO_NUMERO FROM dbo.PERF_CONTROLE_RISCO_NUMERACAO ORDER BY ANO;');
    console.table(result.recordset);
  } finally { await closePool(); }
}
if (require.main === module) runRiskNumberingMigration().catch(error => { console.error(error.message); process.exitCode=1; });
module.exports = { runRiskNumberingMigration };
