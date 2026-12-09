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

/** Persiste ajuste manual de horímetro (CHT_ATUAL) e/ou horas em operação (fator e baseline PI). */
async function saveManualHoursAdjustment({
  unitId,
  mode = 'MANUAL',
  hasHorimeter = false,
  horimeter = null,
  updateConfig = false,
  factor = null,
  piFactor = null,
  baseline = undefined,
  coveredAt = null,
  actorId = null
}) {
  const pool = await getPool();
  const transaction = new sql.Transaction(pool);
  await transaction.begin();
  try {
    if (hasHorimeter && horimeter != null) {
      await new sql.Request(transaction)
        .input('unitId', sql.Int, Number(unitId))
        .input('horimeter', sql.Float, Number(horimeter))
        .query(`
          UPDATE dbo.ENG_UGS
          SET CHT_ATUAL = @horimeter
          WHERE UG_COD = @unitId;
        `);
    }

    if (updateConfig) {
      const hasFactor = factor != null && Number.isFinite(Number(factor));
      const hasPiFactor = piFactor != null && Number.isFinite(Number(piFactor));
      const baselineProvided = baseline !== undefined;
      const baselineJson = baseline == null ? null : JSON.stringify(baseline);

      await new sql.Request(transaction)
        .input('unitId', sql.Int, Number(unitId))
        .input('mode', sql.VarChar(10), String(mode || 'MANUAL').toUpperCase())
        .input('hasFactor', sql.Bit, hasFactor ? 1 : 0)
        .input('factor', sql.Decimal(6, 4), hasFactor ? Number(factor) : 1.0)
        .input('hasPiFactor', sql.Bit, hasPiFactor ? 1 : 0)
        .input('piFactor', sql.Decimal(6, 4), hasPiFactor ? Number(piFactor) : null)
        .input('baselineProvided', sql.Bit, baselineProvided ? 1 : 0)
        .input('baselineJson', sql.NVarChar(sql.MAX), baselineJson)
        .input('coveredAt', sql.DateTime2, coveredAt ? new Date(coveredAt) : null)
        .input('actorId', sql.BigInt, actorId != null && Number.isFinite(Number(actorId)) ? Number(actorId) : null)
        .query(`
          MERGE dbo.PLAN_MPP_CONFIG_UG WITH (HOLDLOCK) AS T
          USING (SELECT @unitId AS UG_ID) AS S ON T.UG_ID = S.UG_ID
          WHEN MATCHED THEN
            UPDATE SET
              FATOR_UTILIZACAO = CASE WHEN @hasFactor = 1 THEN @factor ELSE T.FATOR_UTILIZACAO END,
              FATOR_PI = CASE WHEN @hasPiFactor = 1 THEN @piFactor ELSE T.FATOR_PI END,
              PI_BASELINE_JSON = CASE WHEN @baselineProvided = 1 THEN @baselineJson ELSE T.PI_BASELINE_JSON END,
              PI_ATUALIZADO_EM = CASE WHEN @coveredAt IS NOT NULL THEN @coveredAt ELSE T.PI_ATUALIZADO_EM END,
              ALTERADO_POR = @actorId,
              ALTERADO_EM = SYSUTCDATETIME()
          WHEN NOT MATCHED THEN
            INSERT (UG_ID, FATOR_UTILIZACAO, MODO_CALCULO, FATOR_PI, PI_ATUALIZADO_EM, PI_BASELINE_JSON, ALTERADO_POR)
            VALUES (
              @unitId,
              @factor,
              @mode,
              CASE WHEN @hasPiFactor = 1 THEN @piFactor ELSE NULL END,
              @coveredAt,
              CASE WHEN @baselineProvided = 1 THEN @baselineJson ELSE NULL END,
              @actorId
            );
        `);
    }

    await transaction.commit();
  } catch (error) {
    await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = { savePiReadings, saveManualHoursAdjustment };
