import { z } from 'zod';
import { queryLakehouseRows } from '../db/engineeringSql';
import { escapeSqlLiteral } from '../db/duckdb';
import { storageUri } from '../db/storage';
import { isSafeModelName } from '../utils/security';
import {
  assertReadOnlySelect, ensureDuckWorkspaceViews, execDuckSql,
  invalidateDuckWorkspaceViews, writeDuckParquetAtomically,
} from './lakehouse-analytics.service';

export const MedallionRuleSchema = z.object({
  layer: z.enum(['SILVER', 'GOLD']),
  name: z.string().min(2).max(120),
  plant_id: z.string().min(1).max(50).default('ALL'),
  deduplicate: z.boolean().default(true),
  only_good_quality: z.boolean().default(false),
  min_quality_pct: z.coerce.number().min(0).max(100).default(0),
  aggregation_bucket: z.enum(['15m', 'hour', 'day']).default('hour'),
  compute_avg: z.boolean().default(true),
  compute_min_max: z.boolean().default(true),
  compute_stddev: z.boolean().default(true),
  enabled: z.boolean().default(true),
});

export async function listMedallionRules() {
  return queryLakehouseRows(
    'SELECT * FROM medallion_rules ORDER BY layer DESC, rule_id ASC',
    'SELECT * FROM dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION ORDER BY LAYER DESC, RULE_ID ASC'
  );
}

export async function createMedallionRule(input: z.infer<typeof MedallionRuleSchema>) {
  const rows = await queryLakehouseRows(
    `INSERT INTO medallion_rules (
      layer, name, plant_id, deduplicate, only_good_quality, min_quality_pct,
      aggregation_bucket, compute_avg, compute_min_max, compute_stddev, enabled
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING *`,
    `INSERT dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION (
      LAYER, NAME, PLANT_ID, DEDUPLICATE, ONLY_GOOD_QUALITY, MIN_QUALITY_PCT, AGGREGATION_BUCKET,
      COMPUTE_AVG, COMPUTE_MIN_MAX, COMPUTE_STDDEV, ENABLED
    )
    OUTPUT inserted.*
    VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, @p11)`,
    [
      input.layer,
      input.name.trim(),
      input.plant_id.trim().toUpperCase(),
      input.deduplicate,
      input.only_good_quality,
      input.min_quality_pct,
      input.aggregation_bucket,
      input.compute_avg,
      input.compute_min_max,
      input.compute_stddev,
      input.enabled,
    ]
  );
  return rows[0];
}

export async function updateMedallionRule(
  ruleId: number,
  input: Partial<z.infer<typeof MedallionRuleSchema>>
) {
  const rows = await queryLakehouseRows(
    `UPDATE medallion_rules SET
      name = COALESCE($1, name),
      plant_id = COALESCE($2, plant_id),
      deduplicate = COALESCE($3, deduplicate),
      only_good_quality = COALESCE($4, only_good_quality),
      min_quality_pct = COALESCE($5, min_quality_pct),
      aggregation_bucket = COALESCE($6, aggregation_bucket),
      compute_avg = COALESCE($7, compute_avg),
      compute_min_max = COALESCE($8, compute_min_max),
      compute_stddev = COALESCE($9, compute_stddev),
      enabled = COALESCE($10, enabled),
      updated_at = CURRENT_TIMESTAMP
    WHERE rule_id = $11
    RETURNING *`,
    `UPDATE dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION SET
      NAME = COALESCE(@p1, NAME),
      PLANT_ID = COALESCE(@p2, PLANT_ID),
      DEDUPLICATE = COALESCE(@p3, DEDUPLICATE),
      ONLY_GOOD_QUALITY = COALESCE(@p4, ONLY_GOOD_QUALITY),
      MIN_QUALITY_PCT = COALESCE(@p5, MIN_QUALITY_PCT),
      AGGREGATION_BUCKET = COALESCE(@p6, AGGREGATION_BUCKET),
      COMPUTE_AVG = COALESCE(@p7, COMPUTE_AVG),
      COMPUTE_MIN_MAX = COALESCE(@p8, COMPUTE_MIN_MAX),
      COMPUTE_STDDEV = COALESCE(@p9, COMPUTE_STDDEV),
      ENABLED = COALESCE(@p10, ENABLED),
      UPDATED_AT = SYSUTCDATETIME()
    OUTPUT inserted.*
    WHERE RULE_ID = @p11`,
    [
      input.name?.trim() ?? null,
      input.plant_id?.trim().toUpperCase() ?? null,
      input.deduplicate ?? null,
      input.only_good_quality ?? null,
      input.min_quality_pct ?? null,
      input.aggregation_bucket ?? null,
      input.compute_avg ?? null,
      input.compute_min_max ?? null,
      input.compute_stddev ?? null,
      input.enabled ?? null,
      ruleId,
    ]
  );
  return rows[0] || null;
}

export async function deleteMedallionRule(ruleId: number) {
  const rows = await queryLakehouseRows(
    'DELETE FROM medallion_rules WHERE rule_id = $1 RETURNING rule_id',
    'DELETE dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION OUTPUT deleted.RULE_ID WHERE RULE_ID = @p1',
    [ruleId]
  );
  return rows.length > 0;
}

// --- DuckDB SQL Studio & Modelos dbt-style (Views / Tabelas Silver & Gold) ---

export const MedallionModelSchema = z.object({
  model_name: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z][a-z0-9_]*$/, 'Use apenas letras minúsculas, números e _ (ex: gold_eficiencia)'),
  layer: z.enum(['SILVER', 'GOLD']),
  materialization: z.enum(['VIEW', 'TABLE']),
  description: z.string().max(300).nullable().optional(),
  sql_query: z.string().min(6),
});

export async function listMedallionModels() {
  return queryLakehouseRows(
    'SELECT * FROM medallion_models ORDER BY layer DESC, model_id DESC',
    'SELECT * FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION ORDER BY LAYER DESC, MODEL_ID DESC'
  );
}

export async function createMedallionModel(input: z.infer<typeof MedallionModelSchema>) {
  const cleanSql = assertReadOnlySelect(input.sql_query);
  const rows = await queryLakehouseRows(
    `INSERT INTO medallion_models (model_name, layer, materialization, description, sql_query)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (model_name) DO UPDATE SET
       layer = EXCLUDED.layer,
       materialization = EXCLUDED.materialization,
       description = EXCLUDED.description,
       sql_query = EXCLUDED.sql_query
     RETURNING *`,
    `MERGE dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION WITH (HOLDLOCK) AS target
    USING (VALUES (@p1, @p2, @p3, @p4, @p5))
      AS source (MODEL_NAME, LAYER, MATERIALIZATION, DESCRIPTION, SQL_QUERY)
    ON target.MODEL_NAME = source.MODEL_NAME COLLATE Latin1_General_100_BIN2
    WHEN MATCHED THEN UPDATE SET
      LAYER = source.LAYER, MATERIALIZATION = source.MATERIALIZATION,
      DESCRIPTION = source.DESCRIPTION, SQL_QUERY = source.SQL_QUERY
    WHEN NOT MATCHED THEN INSERT (MODEL_NAME, LAYER, MATERIALIZATION, DESCRIPTION, SQL_QUERY)
      VALUES (source.MODEL_NAME, source.LAYER, source.MATERIALIZATION, source.DESCRIPTION, source.SQL_QUERY)
    OUTPUT inserted.*;`,
    [
      input.model_name,
      input.layer,
      input.materialization,
      input.description?.trim() || null,
      cleanSql,
    ]
  );
  invalidateDuckWorkspaceViews();
  return rows[0];
}

export async function deleteMedallionModel(modelId: number) {
  const rows = await queryLakehouseRows(
    'DELETE FROM medallion_models WHERE model_id = $1 RETURNING model_id',
    'DELETE dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION OUTPUT deleted.MODEL_ID WHERE MODEL_ID = @p1',
    [modelId]
  );
  invalidateDuckWorkspaceViews();
  return rows.length > 0;
}

export async function toggleMedallionModelPipeline(modelId: number, active: boolean) {
  const rows = await queryLakehouseRows(
    `UPDATE medallion_models
     SET is_pipeline_active = $1
     WHERE model_id = $2
     RETURNING *`,
    `UPDATE dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION
     SET IS_PIPELINE_ACTIVE = @p1
     OUTPUT inserted.*
     WHERE MODEL_ID = @p2`,
    [active, modelId]
  );
  return rows[0] || null;
}

export async function materializeMedallionModel(modelId: number) {
  const [model] = await queryLakehouseRows(
    'SELECT * FROM medallion_models WHERE model_id = $1',
    'SELECT * FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION WHERE MODEL_ID = @p1',
    [modelId]
  );
  if (!model) return null;
  const modelName = String(model.model_name || '');
  if (!isSafeModelName(modelName)) {
    throw new Error('Nome de modelo inválido para materialização.');
  }
  const cleanSql = assertReadOnlySelect(String(model.sql_query));
  await ensureDuckWorkspaceViews();

  const bucket = model.layer === 'SILVER' ? 'silver' : 'gold';
  const targetUri = storageUri(bucket, `models/${modelName}.parquet`);

  await writeDuckParquetAtomically(cleanSql, targetUri);
  const countRes = await execDuckSql(`SELECT COUNT(*)::BIGINT AS cnt FROM read_parquet('${escapeSqlLiteral(targetUri)}');`);
  const rowCount = Number(countRes[0]?.cnt ?? 0);

  const updated = await queryLakehouseRows(
    `UPDATE medallion_models
     SET last_run_at = CURRENT_TIMESTAMP, last_run_rows = $1, last_publish_uri = $2
     WHERE model_id = $3
     RETURNING *`,
    `UPDATE dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION
     SET LAST_RUN_AT = SYSUTCDATETIME(), LAST_RUN_ROWS = @p1, LAST_PUBLISH_URI = @p2
     OUTPUT inserted.*
     WHERE MODEL_ID = @p3`,
    [rowCount, targetUri, modelId]
  );
  invalidateDuckWorkspaceViews();
  return updated[0];
}
