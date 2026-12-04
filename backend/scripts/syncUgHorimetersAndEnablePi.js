'use strict';
const { getPool, closePool, sql } = require('../config/database');
const { getMppConfiguration } = require('../repositories/mppSchedulerRepository');
const { readSnapshot, getRealtimeStatus, stopRealtimeUpdates } = require('../services/ugRealtimeService');
const { matchUnit } = require('../services/ugRealtimeModel');

function clampFactor(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return 1;
  return Number(Math.max(0.05, Math.min(1, num)).toFixed(4));
}

/**
 * Sincroniza a base inicial de fatores de utilização com dbo.vPLAN_HORIMETROS
 * e habilita modo automático ('PI' nas UGs com tag PI ativa; 'AUTO' nas demais).
 */
async function syncUgHorimetersAndEnablePi() {
  try {
    const [config, snapshot] = await Promise.all([
      getMppConfiguration({ allowedPlantIds: null }),
      readSnapshot().catch(() => ({ units: [], connection: 'waiting', covered_until: null }))
    ]);

    const rows = config.units.map((unit) => {
      const matched = matchUnit({ ...unit, piTag: null }, snapshot.units || []);
      const piTag = matched?.tag || unit.piTag || null;
      const modo = piTag ? 'PI' : 'AUTO';
      const fatorInicial = clampFactor(unit.fatorHorimetro ?? unit.fatorUtilizacao ?? 1);
      return {
        unitId: Number(unit.unitId),
        plantName: unit.plantName,
        unitName: unit.unitName,
        fatorInicial,
        modo,
        piTag
      };
    });

    const pool = await getPool();
    await pool.request()
      .input('itemsJson', sql.NVarChar(sql.MAX), JSON.stringify(rows))
      .query(`
        MERGE dbo.PLAN_MPP_CONFIG_UG WITH (HOLDLOCK) AS T
        USING (
          SELECT unitId, fatorInicial, modo, piTag
          FROM OPENJSON(@itemsJson) WITH (
            unitId int '$.unitId',
            fatorInicial decimal(6, 4) '$.fatorInicial',
            modo varchar(10) '$.modo',
            piTag nvarchar(200) '$.piTag'
          )
        ) AS S ON T.UG_ID = S.unitId
        WHEN MATCHED THEN
          UPDATE SET
            FATOR_UTILIZACAO = S.fatorInicial,
            MODO_CALCULO = S.modo,
            PI_TAG = S.piTag,
            FATOR_PI = NULL,
            PI_ATUALIZADO_EM = NULL,
            PI_BASELINE_JSON = NULL,
            ALTERADO_EM = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN
          INSERT (UG_ID, FATOR_UTILIZACAO, MODO_CALCULO, PI_TAG, ALTERADO_EM)
          VALUES (S.unitId, S.fatorInicial, S.modo, S.piTag, SYSUTCDATETIME());
      `);

    const piCount = rows.filter((r) => r.modo === 'PI').length;
    const autoCount = rows.filter((r) => r.modo === 'AUTO').length;
    console.log(`Configuração inicial sincronizada: ${rows.length} UGs (${piCount} em modo PI, ${autoCount} em modo AUTO).`);

    const live = await getRealtimeStatus(null);
    const activePi = live.units.filter((u) => u.mode === 'PI' && !u.factorIssue).length;
    const pendingIssues = live.units
      .filter((u) => u.factorIssue)
      .map((u) => `${u.plantAcronym} ${u.unitName}: ${u.factorIssue}`);
    console.log(`Coleta inicial concluída (${live.connection}): ${activePi}/${piCount} UGs PI ativas.`);
    if (pendingIssues.length) {
      console.log('Pendências PI:', pendingIssues);
    }
    console.table(
      live.units.slice(0, 10).map((u) => ({
        usina: u.plantName,
        ug: u.unitName,
        modo: u.mode,
        status: u.status,
        fatorPct: Number((u.factor * 100).toFixed(2)),
        origem: u.factorSource,
        horimetro: u.horimeter
      }))
    );
  } finally {
    stopRealtimeUpdates();
    await closePool();
  }
}

if (require.main === module) {
  syncUgHorimetersAndEnablePi().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { syncUgHorimetersAndEnablePi };
