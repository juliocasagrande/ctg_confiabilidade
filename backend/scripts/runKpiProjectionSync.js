const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
const { closePool } = require('../config/database');
const { recalculateKpiProjections } = require('../services/kpiProjectionService');

async function runKpiProjectionSync({ plantIds = null, closeAfter = true } = {}) {
  try {
    const started = Date.now();
    const res = await recalculateKpiProjections({ plantIds });
    console.log(
      `Projeções PERF_KPI_PARAMETROS (ORIGEM='PROJ') recalculadas em ${Date.now() - started} ms: `
      + `${res.plantsProcessed} UHE(s), ${res.totalComputed || 0} meses avaliados, `
      + `${res.updated} atualizado(s), ${res.inserted} inserido(s).`
    );
    return res;
  } finally {
    if (closeAfter) await closePool();
  }
}

if (require.main === module) {
  runKpiProjectionSync().catch((error) => {
    console.error('Falha ao recalcular projeções KPI:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { runKpiProjectionSync };
