import { z } from 'zod';
import { queryLakehouseRows, usesEngineeringSql, withEngineeringSqlTransaction } from '../db/engineeringSql';
import { invalidateCatalogCache } from './catalog.service';
import { pgPool } from '../db/postgres';

const SECONDS_PER_MONTH = 30 * 24 * 3600;

const BYTES_PER_EVENT_ZSTD = 6;

// Média empírica Parquet ZSTD para telemetria colunar

export const FinOpsTierSchema = z.object({
  tier_code: z
    .string()
    .min(2)
    .max(50)
    .regex(/^[A-Za-z0-9_]+$/, 'Use apenas letras, números e _ (ex: TIER_2_CRITICO)'),
  label: z.string().min(2).max(120),
  description: z.string().max(400).nullable().optional(),
  default_ingestion_policy: z.string().min(2).max(40).default('POLL_OPERATIONAL'),
  default_sampling_ms: z.coerce.number().int().min(100).max(86400000).default(5000),
  default_enabled: z.boolean().default(true),
  apply_to_existing_tags: z.boolean().optional().default(false),
});

export async function listFinOpsTiers() {
  return queryLakehouseRows(`
    SELECT
      ft.*,
      COUNT(t.tag_id)::int AS tag_count
    FROM finops_tiers ft
    LEFT JOIN tag_catalog t ON t.finops_tier = ft.tier_code
    GROUP BY ft.tier_code
    ORDER BY ft.tier_code ASC;
  `, `
    SELECT ft.*, (
      SELECT COUNT(*) FROM dbo.ENG_LAKEHOUSE_TAGS t
      WHERE t.FINOPS_TIER COLLATE Latin1_General_100_BIN2 = ft.TIER_CODE
    ) AS tag_count
    FROM dbo.ENG_LAKEHOUSE_NIVEIS_FINOPS ft
    ORDER BY ft.TIER_CODE;
  `);
}

export async function upsertFinOpsTier(input: z.infer<typeof FinOpsTierSchema>) {
  const code = input.tier_code.trim().toUpperCase();
  if (usesEngineeringSql()) {
    const policy = input.default_ingestion_policy.trim().toUpperCase();
    const tier = await withEngineeringSqlTransaction(async (query) => {
      const rows = await query(`
        MERGE dbo.ENG_LAKEHOUSE_NIVEIS_FINOPS WITH (HOLDLOCK) AS target
        USING (VALUES (@code, @label, @description, @policy, @interval, @enabled))
          AS source (TIER_CODE, LABEL, DESCRIPTION, DEFAULT_INGESTION_POLICY, DEFAULT_SAMPLING_MS, DEFAULT_ENABLED)
        ON target.TIER_CODE = source.TIER_CODE COLLATE Latin1_General_100_BIN2
        WHEN MATCHED THEN UPDATE SET LABEL = source.LABEL, DESCRIPTION = source.DESCRIPTION,
          DEFAULT_INGESTION_POLICY = source.DEFAULT_INGESTION_POLICY,
          DEFAULT_SAMPLING_MS = source.DEFAULT_SAMPLING_MS, DEFAULT_ENABLED = source.DEFAULT_ENABLED,
          UPDATED_AT = SYSUTCDATETIME()
        WHEN NOT MATCHED THEN INSERT (
          TIER_CODE, LABEL, DESCRIPTION, DEFAULT_INGESTION_POLICY, DEFAULT_SAMPLING_MS, DEFAULT_ENABLED
        ) VALUES (
          source.TIER_CODE, source.LABEL, source.DESCRIPTION, source.DEFAULT_INGESTION_POLICY,
          source.DEFAULT_SAMPLING_MS, source.DEFAULT_ENABLED
        )
        OUTPUT inserted.*;
      `, {
        code, label: input.label.trim(), description: input.description?.trim() || null,
        policy, interval: input.default_sampling_ms, enabled: input.default_enabled
      });
      if (input.apply_to_existing_tags) {
        await query(`
          UPDATE dbo.ENG_LAKEHOUSE_TAGS
          SET ENABLED = @enabled, INGESTION_POLICY = @policy,
              SAMPLING_INTERVAL_MS = @interval, PUBLISHING_INTERVAL_MS = @interval,
              ESTIMATED_MONTHLY_EVENTS = CASE WHEN @enabled = 0 THEN 0 ELSE CONVERT(bigint, ROUND(
                (${SECONDS_PER_MONTH}.0 / CASE WHEN @interval < 1000 THEN 1000 ELSE @interval END * 1000.0) *
                CASE WHEN COALESCE(PI_COMPRESSING, 1) = 1 AND DEADBAND_VALUE > 0 THEN 0.35
                     WHEN DEADBAND_VALUE > 0 THEN 0.70 ELSE 1.0 END, 0)) END,
              CONFIG_VERSION = CONFIG_VERSION + 1, UPDATED_AT = SYSUTCDATETIME()
          WHERE FINOPS_TIER = @code;
        `, { code, policy, interval: input.default_sampling_ms, enabled: input.default_enabled });
      }
      return rows[0];
    });
    invalidateCatalogCache();
    return tier;
  }
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query(
      `INSERT INTO finops_tiers (
         tier_code, label, description, default_ingestion_policy, default_sampling_ms, default_enabled
       ) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tier_code) DO UPDATE SET
         label = EXCLUDED.label,
         description = EXCLUDED.description,
         default_ingestion_policy = EXCLUDED.default_ingestion_policy,
         default_sampling_ms = EXCLUDED.default_sampling_ms,
         default_enabled = EXCLUDED.default_enabled,
         updated_at = CURRENT_TIMESTAMP
       RETURNING *;`,
      [
        code,
        input.label.trim(),
        input.description?.trim() || null,
        input.default_ingestion_policy.trim().toUpperCase(),
        input.default_sampling_ms,
        input.default_enabled,
      ]
    );

    if (input.apply_to_existing_tags) {
      await client.query(
        `UPDATE tag_catalog
         SET
           enabled = $2,
           ingestion_policy = $3,
           sampling_interval_ms = $4,
           publishing_interval_ms = $4,
           estimated_monthly_events = CASE
             WHEN $2 = false THEN 0
             ELSE ROUND(
               (${SECONDS_PER_MONTH}::numeric / GREATEST($4, 1000) * 1000.0) *
               CASE WHEN COALESCE(pi_compressing, true) AND deadband_value > 0 THEN 0.35
                    WHEN deadband_value > 0 THEN 0.70
                    ELSE 1.0 END
             )::bigint
           END,
           config_version = config_version + 1,
           updated_at = CURRENT_TIMESTAMP
         WHERE finops_tier = $1;`,
        [code, input.default_enabled, input.default_ingestion_policy.trim().toUpperCase(), input.default_sampling_ms]
      );
    }

    await client.query('COMMIT');
    invalidateCatalogCache();
    return res.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteFinOpsTier(tierCode: string, reassignTo?: string) {
  const code = tierCode.trim().toUpperCase();
  const target = reassignTo?.trim().toUpperCase();
  if (usesEngineeringSql()) {
    const result = await withEngineeringSqlTransaction(async (query) => {
      const [count] = await query(`
        SELECT COUNT(*) AS cnt FROM dbo.ENG_LAKEHOUSE_TAGS WITH (UPDLOCK, HOLDLOCK)
        WHERE FINOPS_TIER = @code
      `, { code });
      const linked = Number(count.cnt);
      if (linked > 0) {
        if (!target || target === code) {
          throw new Error(
            `Existem ${linked} tags vinculadas ao tier ${code}. Informe um tier de destino para reatribuí-las antes de excluir.`
          );
        }
        await query(`
          UPDATE dbo.ENG_LAKEHOUSE_TAGS SET FINOPS_TIER = @target, CONFIG_VERSION = CONFIG_VERSION + 1,
              UPDATED_AT = SYSUTCDATETIME()
          WHERE FINOPS_TIER = @code
        `, { code, target });
      }
      const deleted = await query(`
        DELETE dbo.ENG_LAKEHOUSE_NIVEIS_FINOPS OUTPUT deleted.TIER_CODE WHERE TIER_CODE = @code
      `, { code });
      return { deleted: deleted.length > 0, reassigned_tags: linked };
    });
    invalidateCatalogCache();
    return result;
  }
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const countRes = await client.query(
      'SELECT COUNT(*)::int AS cnt FROM tag_catalog WHERE finops_tier = $1',
      [code]
    );
    const linked = Number(countRes.rows[0]?.cnt ?? 0);
    if (linked > 0) {
      if (!target || target === code) {
        await client.query('ROLLBACK');
        throw new Error(
          `Existem ${linked} tags vinculadas ao tier ${code}. Informe um tier de destino para reatribuí-las antes de excluir.`
        );
      }
      await client.query(
        `UPDATE tag_catalog
         SET finops_tier = $2, config_version = config_version + 1, updated_at = CURRENT_TIMESTAMP
         WHERE finops_tier = $1`,
        [code, target]
      );
    }

    const delRes = await client.query(
      'DELETE FROM finops_tiers WHERE tier_code = $1 RETURNING tier_code',
      [code]
    );
    await client.query('COMMIT');
    invalidateCatalogCache();
    return { deleted: delRes.rows.length > 0, reassigned_tags: linked };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getFinOpsSummary() {
  const [tiers, plants] = await Promise.all([
    queryLakehouseRows(`
      WITH tag_agg AS (
        SELECT
          COALESCE(finops_tier, 'TIER_2_OPERATIONAL') AS finops_tier,
          COUNT(*) FILTER (WHERE enabled)::int AS total_tags,
          COUNT(*) FILTER (WHERE enabled)::int AS enabled_tags,
          COUNT(*) FILTER (WHERE NOT enabled)::int AS disabled_tags,
          ROUND(AVG(sampling_interval_ms) FILTER (WHERE enabled))::bigint AS avg_sampling_ms,
          COALESCE(SUM(CASE WHEN enabled THEN estimated_monthly_events ELSE 0 END), 0)::bigint AS estimated_monthly_events
        FROM tag_catalog
        GROUP BY COALESCE(finops_tier, 'TIER_2_OPERATIONAL')
      )
      SELECT
        COALESCE(ft.tier_code, ta.finops_tier) AS finops_tier,
        COALESCE(ft.label, ta.finops_tier) AS label,
        ft.description,
        COALESCE(ft.default_ingestion_policy, 'POLL_OPERATIONAL') AS default_ingestion_policy,
        COALESCE(ft.default_sampling_ms, 5000) AS default_sampling_ms,
        COALESCE(ft.default_enabled, true) AS default_enabled,
        COALESCE(ta.total_tags, 0)::int AS total_tags,
        COALESCE(ta.enabled_tags, 0)::int AS enabled_tags,
        COALESCE(ta.disabled_tags, 0)::int AS disabled_tags,
        COALESCE(ta.avg_sampling_ms, ft.default_sampling_ms, 0)::bigint AS avg_sampling_ms,
        COALESCE(ta.estimated_monthly_events, 0)::bigint AS estimated_monthly_events
      FROM finops_tiers ft
      FULL OUTER JOIN tag_agg ta ON ta.finops_tier = ft.tier_code
      ORDER BY finops_tier ASC;
    `, `
      WITH tag_agg AS (
        SELECT COALESCE(FINOPS_TIER, 'TIER_2_OPERATIONAL') COLLATE Latin1_General_100_BIN2 AS finops_tier,
               COUNT(CASE WHEN ENABLED = 1 THEN 1 END) AS enabled_tags,
               COUNT(CASE WHEN ENABLED = 0 THEN 1 END) AS disabled_tags,
               CONVERT(bigint, ROUND(AVG(CASE WHEN ENABLED = 1 THEN CONVERT(decimal(19,6), SAMPLING_INTERVAL_MS) END), 0)) AS avg_sampling_ms,
               COALESCE(SUM(CASE WHEN ENABLED = 1 THEN ESTIMATED_MONTHLY_EVENTS ELSE 0 END), 0) AS estimated_monthly_events
        FROM dbo.ENG_LAKEHOUSE_TAGS
        GROUP BY COALESCE(FINOPS_TIER, 'TIER_2_OPERATIONAL')
      )
      SELECT COALESCE(ft.TIER_CODE, ta.finops_tier) AS finops_tier,
             COALESCE(ft.LABEL, ta.finops_tier) AS label, ft.DESCRIPTION,
             COALESCE(ft.DEFAULT_INGESTION_POLICY, 'POLL_OPERATIONAL') AS default_ingestion_policy,
             COALESCE(ft.DEFAULT_SAMPLING_MS, 5000) AS default_sampling_ms,
             COALESCE(ft.DEFAULT_ENABLED, CONVERT(bit, 1)) AS default_enabled,
             COALESCE(ta.enabled_tags, 0) AS total_tags, COALESCE(ta.enabled_tags, 0) AS enabled_tags,
             COALESCE(ta.disabled_tags, 0) AS disabled_tags,
             COALESCE(ta.avg_sampling_ms, ft.DEFAULT_SAMPLING_MS, 0) AS avg_sampling_ms,
             COALESCE(ta.estimated_monthly_events, 0) AS estimated_monthly_events
      FROM dbo.ENG_LAKEHOUSE_NIVEIS_FINOPS ft
      FULL OUTER JOIN tag_agg ta ON ta.finops_tier = ft.TIER_CODE
      ORDER BY finops_tier ASC;
    `),
    queryLakehouseRows(`
      SELECT
        COALESCE(p.plant_id, 'UNASSIGNED') AS plant_id,
        COALESCE(p.name, 'Sem Usina') AS plant_name,
        COUNT(t.tag_id) FILTER (WHERE t.enabled)::int AS total_tags,
        COUNT(t.tag_id) FILTER (WHERE t.enabled)::int AS enabled_tags,
        COALESCE(SUM(CASE WHEN t.enabled THEN t.estimated_monthly_events ELSE 0 END), 0)::bigint AS estimated_monthly_events
      FROM tag_catalog t
      LEFT JOIN equipment e ON e.equipment_id = t.equipment_id
      LEFT JOIN generation_unit u ON u.unit_id = e.unit_id
      LEFT JOIN plant p ON p.plant_id = u.plant_id
      WHERE t.enabled = true
      GROUP BY p.plant_id, p.name
      ORDER BY total_tags DESC;
    `, `
      SELECT COALESCE(p.PLANT_ID, 'UNASSIGNED') AS plant_id, COALESCE(p.NAME, N'Sem Usina') AS plant_name,
             COUNT(t.TAG_ID) AS total_tags, COUNT(t.TAG_ID) AS enabled_tags,
             COALESCE(SUM(t.ESTIMATED_MONTHLY_EVENTS), 0) AS estimated_monthly_events
      FROM dbo.ENG_LAKEHOUSE_TAGS t
      LEFT JOIN dbo.ENG_LAKEHOUSE_EQUIPAMENTOS e ON e.EQUIPMENT_ID = t.EQUIPMENT_ID
      LEFT JOIN dbo.ENG_LAKEHOUSE_UNIDADES u ON u.UNIT_ID = e.UNIT_ID
      LEFT JOIN dbo.ENG_LAKEHOUSE_USINAS p ON p.PLANT_ID = u.PLANT_ID
      WHERE t.ENABLED = 1
      GROUP BY p.PLANT_ID, p.NAME
      ORDER BY total_tags DESC;
    `),
  ]);

  // Totais derivados dos agregados por tier (evita uma 3ª varredura completa do tag_catalog)
  const totals = tiers.reduce(
    (acc, r) => {
      acc.total_tags += Number(r.total_tags || 0);
      acc.enabled_tags += Number(r.enabled_tags || 0);
      acc.disabled_tags += Number(r.disabled_tags || 0);
      acc.estimated_monthly_events += Number(r.estimated_monthly_events || 0);
      return acc;
    },
    { total_tags: 0, enabled_tags: 0, disabled_tags: 0, estimated_monthly_events: 0 }
  );
  const totalTags = Number(totals.total_tags || 0);
  const estMonthly = Number(totals.estimated_monthly_events || 0);
  const naive1HzMonthly = totalTags * SECONDS_PER_MONTH;
  const reductionPct =
    naive1HzMonthly > 0 ? Math.round((1 - estMonthly / naive1HzMonthly) * 10000) / 100 : 0;

  const estBronzeMb = Math.round((estMonthly * BYTES_PER_EVENT_ZSTD) / (1024 * 1024));
  const naiveBronzeMb = Math.round((naive1HzMonthly * BYTES_PER_EVENT_ZSTD) / (1024 * 1024));

  // Modelo de custo de referência cloud (S3 $0.023/GB-mês + Ingestão/Compute ~$0.40 por 1M eventos)
  const COST_PER_MILLION_EVENTS_USD = 0.4;
  const STORAGE_USD_PER_GB_MONTH = 0.023;
  const estMonthlyUsd =
    Math.round(((estMonthly / 1_000_000) * COST_PER_MILLION_EVENTS_USD + (estBronzeMb / 1024) * STORAGE_USD_PER_GB_MONTH) * 100) / 100;
  const naiveMonthlyUsd =
    Math.round(((naive1HzMonthly / 1_000_000) * COST_PER_MILLION_EVENTS_USD + (naiveBronzeMb / 1024) * STORAGE_USD_PER_GB_MONTH) * 100) / 100;

  let lifecyclePolicies: unknown[] = [];
  try {
    lifecyclePolicies = await queryLakehouseRows(
      'SELECT * FROM finops_lifecycle_policies ORDER BY retention_days ASC;',
      'SELECT * FROM dbo.ENG_LAKEHOUSE_POLITICAS_FINOPS ORDER BY RETENTION_DAYS ASC;'
    );
  } catch {
    lifecyclePolicies = [];
  }

  return {
    acquisition_mode: (process.env.ACQUISITION_MODE || 'SIMULATION').toUpperCase(),
    pi_web_api_configured: Boolean((process.env.PI_WEB_API_URL || '').trim()),
    pi_web_api_url: process.env.PI_WEB_API_URL || null,
    total_tags: totalTags,
    enabled_tags: Number(totals.enabled_tags || 0),
    disabled_tags: Number(totals.disabled_tags || 0),
    estimated_monthly_events: estMonthly,
    naive_1hz_monthly_events: naive1HzMonthly,
    finops_event_reduction_pct: reductionPct,
    estimated_monthly_bronze_mb: estBronzeMb,
    naive_1hz_monthly_bronze_mb: naiveBronzeMb,
    cost_model: {
      estimated_monthly_usd: estMonthlyUsd,
      naive_1hz_monthly_usd: naiveMonthlyUsd,
      monthly_savings_usd: Math.round((naiveMonthlyUsd - estMonthlyUsd) * 100) / 100,
    },
    lifecycle_policies: lifecyclePolicies,
    tiers: tiers.map((r) => ({
      ...r,
      estimated_monthly_events: Number(r.estimated_monthly_events || 0),
      avg_sampling_ms: Number(r.avg_sampling_ms || 0),
    })),
    by_plant: plants.map((r) => ({
      ...r,
      estimated_monthly_events: Number(r.estimated_monthly_events || 0),
    })),
  };
}

export async function applyFinOpsTierPolicy(
  finopsTier: string,
  enabled: boolean,
  samplingIntervalMs?: number
) {
  const rows = await queryLakehouseRows(
    `
    UPDATE tag_catalog
    SET
      enabled = $2,
      sampling_interval_ms = COALESCE($3, sampling_interval_ms),
      publishing_interval_ms = COALESCE($3, publishing_interval_ms),
      estimated_monthly_events = CASE
        WHEN $2 = false THEN 0
        ELSE ROUND(
          (${SECONDS_PER_MONTH}::numeric / GREATEST(COALESCE($3, sampling_interval_ms), 1000) * 1000.0) *
          CASE WHEN COALESCE(pi_compressing, true) AND deadband_value > 0 THEN 0.35
               WHEN deadband_value > 0 THEN 0.70
               ELSE 1.0 END
        )::bigint
      END,
      config_version = config_version + 1,
      updated_at = CURRENT_TIMESTAMP
    WHERE finops_tier = $1
    RETURNING tag_id;
    `,
    `UPDATE t SET ENABLED = @p2, SAMPLING_INTERVAL_MS = COALESCE(@p3, t.SAMPLING_INTERVAL_MS),
          PUBLISHING_INTERVAL_MS = COALESCE(@p3, t.PUBLISHING_INTERVAL_MS),
          ESTIMATED_MONTHLY_EVENTS = CASE WHEN @p2 = 0 THEN 0 ELSE CONVERT(bigint, ROUND(
            (${SECONDS_PER_MONTH}.0 / CASE WHEN sample.interval_ms < 1000 THEN 1000 ELSE sample.interval_ms END * 1000.0) *
            CASE WHEN COALESCE(t.PI_COMPRESSING, 1) = 1 AND t.DEADBAND_VALUE > 0 THEN 0.35
                 WHEN t.DEADBAND_VALUE > 0 THEN 0.70 ELSE 1.0 END, 0)) END,
          CONFIG_VERSION = t.CONFIG_VERSION + 1, UPDATED_AT = SYSUTCDATETIME()
    OUTPUT inserted.TAG_ID
    FROM dbo.ENG_LAKEHOUSE_TAGS t
    CROSS APPLY (VALUES (COALESCE(@p3, t.SAMPLING_INTERVAL_MS))) AS sample (interval_ms)
    WHERE t.FINOPS_TIER = @p1;`,
    [finopsTier, enabled, samplingIntervalMs ?? null]
  );

  invalidateCatalogCache();
  return {
    finops_tier: finopsTier,
    enabled,
    updated_tags: rows.length,
  };
}
