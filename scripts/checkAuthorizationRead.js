// Verifica apenas compilação/consulta das regras e origens; não altera registros.
require('dotenv').config({ quiet:true });
const { listUserPermissions, getRecordPlant } = require('../backend/repositories/authorizationRepository');
const { closePool } = require('../backend/config/database');
async function run() {
  try {
    const rows = await listUserPermissions('9223372036854775807');
    if (rows.length) throw new Error('Usuário de teste reservado possui concessões.');
    for (const kind of ['planning','risk','unit','outage']) {
      try { await getRecordPlant(kind,2147483647); }
      catch(error) { if(error.statusCode!==404) throw error; }
    }
    const queries = [
      () => require('../backend/repositories/planningRepository').listPlannings({allowedPlantIds:[]}),
      () => require('../backend/repositories/riskRepository').listRisks({allowedPlantIds:[]}),
      () => require('../backend/repositories/availabilityRepository').listAvailability({allowedPlantIds:[]}),
      () => require('../backend/repositories/forcedOutagesRepository').listForcedOutages({allowedPlantIds:[]}),
      () => require('../backend/repositories/forecastRepository').listForecast(null,[])
    ];
    for (const query of queries) {
      const data = await query();
      for (const key of ['items','plants','units','complexes','fid','id','ctg','locations']) {
        if (Array.isArray(data[key]) && data[key].length) throw new Error(`Consulta sem UHE permitida retornou registros em ${key}.`);
      }
    }
    console.log('Consulta RBAC e resolução de UHEs compiladas no SQL Server, sem alterações.');
  } finally { await closePool(); }
}
run().catch(error=>{console.error(error.message);process.exitCode=1;});
