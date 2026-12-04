'use strict';
const { getPool, sql } = require('../config/database');
/** Comparação otimista impede que uma coleta sobrescreva uma edição administrativa. */
async function savePiReadings(items) {
  if (!items.length) return;
  const pool = await getPool();
  await pool.request().input('items', sql.NVarChar(sql.MAX), JSON.stringify(items)).query(`
    DECLARE @updated TABLE (unitId int NOT NULL, horimeter float NULL);

    UPDATE C SET
      FATOR_PI = CAST(CASE WHEN S.factor < 0.0001 THEN 0.0001 WHEN S.factor > 1.0000 THEN 1.0000 ELSE S.factor END AS decimal(6,4)),
      PI_ATUALIZADO_EM = S.coveredAt,
      PI_BASELINE_JSON = S.baseline
    OUTPUT inserted.UG_ID, S.horimeter INTO @updated (unitId, horimeter)
    FROM dbo.PLAN_MPP_CONFIG_UG C
    INNER JOIN OPENJSON(@items) WITH (
      unitId int '$.unitId', factor float '$.factor',
      horimeter float '$.horimeter',
      coveredAt datetime2 '$.coveredAt', configUpdatedAt datetime2 '$.configUpdatedAt',
      baseline nvarchar(max) '$.baseline'
    ) S ON S.unitId = C.UG_ID
    WHERE C.MODO_CALCULO = 'PI' AND C.ALTERADO_EM = S.configUpdatedAt
      AND (C.PI_ATUALIZADO_EM IS NULL OR C.PI_ATUALIZADO_EM <= S.coveredAt)
      AND (C.PI_BASELINE_JSON IS NULL OR C.PI_BASELINE_JSON = S.baseline);

    UPDATE G SET CHT_ATUAL = U.horimeter
    FROM dbo.ENG_UGS G
    INNER JOIN @updated U ON U.unitId = G.UG_COD
    WHERE U.horimeter IS NOT NULL
      AND (G.CHT_ATUAL IS NULL OR U.horimeter >= G.CHT_ATUAL);
  `);
}
module.exports = { savePiReadings };
