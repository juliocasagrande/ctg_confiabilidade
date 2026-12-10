import crypto from 'node:crypto';
import fs from 'node:fs';
import { z } from 'zod';
import { escapeSqlLiteral, runDuckQuery } from '../db/duckdb';
import { pgPool } from '../db/postgres';
import { queryLakehouseRows, usesEngineeringSql, withEngineeringSqlTransaction } from '../db/engineeringSql';
import {
  ensureStorageParentDir,
  isLocalStorage,
  isSafePublishedModelUri,
  storageUri,
  toDuckPath,
} from '../db/storage';
import { invalidateCatalogCache } from './catalog.service';
import { standardizeCatalogAndSimulator } from './catalog-standardizer';
import {
  assertReadOnlyDuckSql,
  isSafeModelName,
  validateExternalHttpUrl,
} from '../utils/security';

function isNativePipelineEngine(): boolean {
  const mode = String(process.env.PIPELINE_ENGINE || 'native').trim().toLowerCase();
  return mode !== 'dagster';
}

function getDagsterUrl(): string {
  return String(process.env.DAGSTER_URL || 'http://127.0.0.1:3030').trim().replace(/\/+$/, '');
}

export const EndpointSchema = z.object({
  endpoint_id: z
    .string()
    .min(2)
    .max(50)
    .regex(/^[A-Za-z0-9_.-]+$/, 'Use apenas letras, números, _, . ou -'),
  name: z.string().min(2).max(120),
  protocol: z.enum(['PI_AFSDK', 'PI_WEB_API', 'PI_SQL_RDBMS', 'OPC_CLASSIC', 'OPC_UA', 'MODBUS_TCP', 'MODBUS_RTU']),
  host: z.string().min(1).max(150),
  port: z.coerce.number().int().positive().nullable().optional(),
  unit_id: z.coerce.number().int().nonnegative().nullable().optional(),
  polling_default_ms: z.coerce.number().int().positive().default(1000),
  enabled: z.boolean().default(true),
  notes: z.string().max(300).nullable().optional(),
});

export async function ensureLakehouseSchema(): Promise<void> {
  if (usesEngineeringSql()) return;

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS acquisition_endpoints (
      endpoint_id VARCHAR(50) PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      protocol VARCHAR(30) NOT NULL CHECK (protocol IN ('PI_AFSDK', 'PI_WEB_API', 'PI_SQL_RDBMS', 'OPC_CLASSIC', 'OPC_UA', 'MODBUS_TCP', 'MODBUS_RTU')),
      host VARCHAR(150) NOT NULL,
      port INTEGER,
      unit_id INTEGER,
      polling_default_ms INTEGER NOT NULL DEFAULT 1000,
      enabled BOOLEAN DEFAULT true,
      notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    DELETE FROM acquisition_endpoints WHERE endpoint_id = 'SIM_SYNTHETIC' OR protocol = 'SYNTHETIC_SIM';
    ALTER TABLE acquisition_endpoints DROP CONSTRAINT IF EXISTS acquisition_endpoints_protocol_check;
    ALTER TABLE acquisition_endpoints ADD CONSTRAINT acquisition_endpoints_protocol_check
      CHECK (protocol IN ('PI_AFSDK', 'PI_WEB_API', 'PI_SQL_RDBMS', 'OPC_CLASSIC', 'OPC_UA', 'MODBUS_TCP', 'MODBUS_RTU'));
  `);

  const countRes = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM acquisition_endpoints');
  if (countRes.rows[0].cnt === 0) {
    await pgPool.query(
      `INSERT INTO acquisition_endpoints (endpoint_id, name, protocol, host, port, unit_id, polling_default_ms, enabled, notes)
       VALUES
         ('PI_ILSVPPI01', 'Servidor PI Produção (ILSVPPI01)', 'PI_AFSDK', 'ILSVPPI01', 5450, NULL, 5000, true, 'Coleta real via OSIsoft PI AF SDK no servidor ILSVPPI01')
       ON CONFLICT (endpoint_id) DO NOTHING;`
    );
  }

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS medallion_rules (
      rule_id SERIAL PRIMARY KEY,
      layer VARCHAR(10) NOT NULL CHECK (layer IN ('SILVER', 'GOLD')),
      name VARCHAR(120) NOT NULL,
      plant_id VARCHAR(50) NOT NULL DEFAULT 'ALL',
      deduplicate BOOLEAN DEFAULT true,
      only_good_quality BOOLEAN DEFAULT false,
      min_quality_pct NUMERIC(5,2) DEFAULT 0,
      aggregation_bucket VARCHAR(20) DEFAULT 'hour' CHECK (aggregation_bucket IN ('15m', 'hour', 'day')),
      compute_avg BOOLEAN DEFAULT true,
      compute_min_max BOOLEAN DEFAULT true,
      compute_stddev BOOLEAN DEFAULT true,
      enabled BOOLEAN DEFAULT true,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const rulesCnt = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM medallion_rules');
  if (rulesCnt.rows[0].cnt === 0) {
    await pgPool.query(
      `INSERT INTO medallion_rules (
        layer, name, plant_id, deduplicate, only_good_quality, min_quality_pct,
        aggregation_bucket, compute_avg, compute_min_max, compute_stddev, enabled
      ) VALUES
        ('SILVER', 'Deduplicação & Tipagem Padrão (WAP)', 'ALL', true, false, 80.00, 'hour', true, true, true, true),
        ('GOLD', 'KPIs Horários Industriais (WAP)', 'ALL', true, false, 80.00, 'hour', true, true, true, true);`
    );
  }

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS medallion_models (
      model_id SERIAL PRIMARY KEY,
      model_name VARCHAR(80) UNIQUE NOT NULL,
      layer VARCHAR(10) NOT NULL CHECK (layer IN ('SILVER', 'GOLD')),
      materialization VARCHAR(10) NOT NULL CHECK (materialization IN ('VIEW', 'TABLE')),
      description TEXT,
      sql_query TEXT NOT NULL,
      is_pipeline_active BOOLEAN DEFAULT false,
      last_run_at TIMESTAMP WITH TIME ZONE,
      last_run_rows INTEGER,
      last_publish_uri TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE medallion_models
    ADD COLUMN IF NOT EXISTS is_pipeline_active BOOLEAN DEFAULT false;
  `);

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS finops_tiers (
      tier_code VARCHAR(50) PRIMARY KEY,
      label VARCHAR(120) NOT NULL,
      description TEXT,
      default_ingestion_policy VARCHAR(40) NOT NULL DEFAULT 'POLL_OPERATIONAL',
      default_sampling_ms INTEGER NOT NULL DEFAULT 5000,
      default_enabled BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pgPool.query(`
    INSERT INTO finops_tiers (tier_code, label, description, default_ingestion_policy, default_sampling_ms, default_enabled)
    VALUES
      ('TIER_1_CRITICAL_EVENT', 'Tier 1 · Evento Crítico (5s COV)', 'Proteção, Trip, Relés 86, Emergência e Disjuntores em Change-on-Value (5s).', 'CHANGE_ON_VALUE', 5000, true),
      ('TIER_2_SWITCHING', 'Tier 2 · Manobra & Equipamentos (10s COV)', 'Seccionadoras, Atuadores (Freio, Comporta, Válvula, Bomba, Excitação) e Sequências em Change-on-Value (10s).', 'CHANGE_ON_VALUE', 10000, true),
      ('TIER_2_OPERATIONAL', 'Tier 2 · Operacional (30s)', 'Variáveis-chave de geração e rede (MW, Hz, RPM) em 30s com Deadband.', 'DEADBAND_HYBRID', 30000, true),
      ('TIER_3_LOW_FREQ', 'Tier 3 · Baixa Frequência (60s)', 'Demais elétricas/mecânicas, Temperaturas (°C) em 60s com Deadband e Modos/Status em COV.', 'DEADBAND_HYBRID', 60000, true),
      ('TIER_3_BATCH', 'Tier 3 · Lote / Hidrologia (5 min)', 'Hidrologia, Reservatório, Sub-Bacias e Totalizadores (MWh) em janela de 5 minutos.', 'LOW_FREQ_POLL', 300000, true),
      ('TIER_4_DIAGNOSTIC', 'Tier 4 · Diagnóstico TI/PI (60s)', 'Infraestrutura PI, Ping ICMP, OPC Status e Watchdogs a 60s.', 'LOW_FREQ_POLL', 60000, true),
      ('TIER_4_EXCLUDED', 'Tier 4 · Excluído (FinOps)', 'Tags de teste, Scan=0, Archiving=0 ou internas do PI isoladas da ingestão.', 'DO_NOT_INGEST', 60000, false)
    ON CONFLICT (tier_code) DO UPDATE SET
      label = EXCLUDED.label,
      description = EXCLUDED.description,
      default_ingestion_policy = EXCLUDED.default_ingestion_policy,
      default_sampling_ms = EXCLUDED.default_sampling_ms,
      default_enabled = EXCLUDED.default_enabled,
      updated_at = CURRENT_TIMESTAMP;

    DELETE FROM finops_tiers
    WHERE tier_code = 'TIER_1_REALTIME'
      AND NOT EXISTS (SELECT 1 FROM tag_catalog WHERE finops_tier = 'TIER_1_REALTIME');
  `);

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS lakehouse_pipeline_runs (
      run_id VARCHAR(64) PRIMARY KEY,
      status VARCHAR(20) NOT NULL,
      pipeline_name VARCHAR(80) NOT NULL,
      partition_date VARCHAR(20),
      start_time TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
      end_time TIMESTAMP WITH TIME ZONE,
      error_summary TEXT,
      steps JSONB NOT NULL DEFAULT '[]'::jsonb
    );
  `);

  try {
    const stdResult = await standardizeCatalogAndSimulator();
    console.log(
      stdResult.skipped
        ? '[CatalogStandardizer] Catálogo ISA-95 já padronizado (seed inalterado); boot rápido sem reprocessar tags.'
        : `[CatalogStandardizer] Árvore ISA-95 padronizada: ${stdResult.plants} usinas, ${stdResult.units} áreas/UGs, ${stdResult.equipments} subsistemas, ${stdResult.tagsUpdated} tags.`
    );
  } catch (err) {
    console.error('[CatalogStandardizer] Erro ao padronizar catálogo na inicialização:', err);
  }
}

export async function listEndpoints() {
  return queryLakehouseRows(
    'SELECT * FROM acquisition_endpoints ORDER BY created_at DESC, endpoint_id ASC',
    'SELECT * FROM dbo.ENG_LAKEHOUSE_ENDPOINTS ORDER BY CREATED_AT DESC, ENDPOINT_ID ASC'
  );
}

export async function createEndpoint(input: z.infer<typeof EndpointSchema>) {
  const rows = await queryLakehouseRows(
    `INSERT INTO acquisition_endpoints (
      endpoint_id, name, protocol, host, port, unit_id, polling_default_ms, enabled, notes
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    RETURNING *`,
    `INSERT dbo.ENG_LAKEHOUSE_ENDPOINTS (
      ENDPOINT_ID, NAME, PROTOCOL, HOST, PORT, UNIT_ID, POLLING_DEFAULT_MS, ENABLED, NOTES
    )
    OUTPUT inserted.*
    VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9)`,
    [
      input.endpoint_id.trim().toUpperCase(),
      input.name.trim(),
      input.protocol,
      input.host.trim(),
      input.port ?? null,
      input.unit_id ?? null,
      input.polling_default_ms,
      input.enabled,
      input.notes?.trim() || null,
    ]
  );
  return rows[0];
}

export async function toggleEndpoint(endpointId: string, enabled: boolean) {
  const rows = await queryLakehouseRows(
    'UPDATE acquisition_endpoints SET enabled = $1 WHERE endpoint_id = $2 RETURNING *',
    'UPDATE dbo.ENG_LAKEHOUSE_ENDPOINTS SET ENABLED = @p1 OUTPUT inserted.* WHERE ENDPOINT_ID = @p2',
    [enabled, endpointId]
  );
  return rows[0] || null;
}

export async function deleteEndpoint(endpointId: string) {
  const rows = await queryLakehouseRows(
    'DELETE FROM acquisition_endpoints WHERE endpoint_id = $1 RETURNING endpoint_id',
    'DELETE dbo.ENG_LAKEHOUSE_ENDPOINTS OUTPUT deleted.ENDPOINT_ID WHERE ENDPOINT_ID = @p1',
    [endpointId]
  );
  return rows.length > 0;
}

export async function toggleCatalogScope(
  scope: 'TAG' | 'EQUIPMENT' | 'UNIT' | 'PLANT',
  id: string,
  enabled: boolean
) {
  if (usesEngineeringSql()) {
    const selection = {
      TAG: 'TAG_ID = @p2',
      EQUIPMENT: 'EQUIPMENT_ID IN (SELECT EQUIPMENT_ID FROM subtree)',
      UNIT: 'EQUIPMENT_ID IN (SELECT EQUIPMENT_ID FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE UNIT_ID = @p2)',
      PLANT: `EQUIPMENT_ID IN (
        SELECT e.EQUIPMENT_ID FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS e
        JOIN dbo.ENG_LAKEHOUSE_UNIDADES u ON u.UNIT_ID = e.UNIT_ID WHERE u.PLANT_ID = @p2
      )`
    };
    const subtree = scope === 'EQUIPMENT' ? `
      WITH subtree AS (
        SELECT EQUIPMENT_ID FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE EQUIPMENT_ID = @p2
        UNION ALL
        SELECT e.EQUIPMENT_ID FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS e
        JOIN subtree s ON e.PARENT_EQUIPMENT_ID = s.EQUIPMENT_ID
      )
    ` : '';
    const [result] = await queryLakehouseRows('', `
      ${subtree}
      UPDATE dbo.ENG_LAKEHOUSE_TAGS
      SET ENABLED = @p1, CONFIG_VERSION = CONFIG_VERSION + 1, UPDATED_AT = SYSUTCDATETIME()
      WHERE ${selection[scope]};
      SELECT @@ROWCOUNT AS updated_tags;
    `, [enabled, id]);
    invalidateCatalogCache();
    invalidateMedallionSummaryCache();
    return { scope, id, enabled, updated_tags: Number(result.updated_tags) };
  }
  let sql = '';
  if (scope === 'TAG') {
    sql = `
      UPDATE tag_catalog
      SET enabled = $1, config_version = config_version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE tag_id = $2
    `;
  } else if (scope === 'EQUIPMENT') {
    sql = `
      WITH RECURSIVE subtree AS (
        SELECT equipment_id FROM equipment WHERE equipment_id = $2
        UNION ALL
        SELECT e.equipment_id FROM equipment e JOIN subtree s ON e.parent_equipment_id = s.equipment_id
      )
      UPDATE tag_catalog
      SET enabled = $1, config_version = config_version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE equipment_id IN (SELECT equipment_id FROM subtree)
    `;
  } else if (scope === 'UNIT') {
    sql = `
      UPDATE tag_catalog
      SET enabled = $1, config_version = config_version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE equipment_id IN (SELECT equipment_id FROM equipment WHERE unit_id = $2)
    `;
  } else {
    sql = `
      UPDATE tag_catalog
      SET enabled = $1, config_version = config_version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE equipment_id IN (
        SELECT e.equipment_id
        FROM equipment e
        JOIN generation_unit u ON u.unit_id = e.unit_id
        WHERE u.plant_id = $2
      )
    `;
  }

  const res = await pgPool.query(sql, [enabled, id]);
  invalidateCatalogCache();
  invalidateMedallionSummaryCache();
  return {
    scope,
    id,
    enabled,
    updated_tags: res.rowCount ?? 0,
  };
}

export async function renameCatalogNode(
  scope: 'PLANT' | 'UNIT' | 'EQUIPMENT',
  id: string,
  name: string
) {
  const cleanName = name.trim();
  let rows;
  if (scope === 'PLANT') {
    rows = await queryLakehouseRows(
      'UPDATE plant SET name = $1 WHERE plant_id = $2 RETURNING plant_id AS id, name',
      'UPDATE dbo.ENG_LAKEHOUSE_USINAS SET NAME = @p1 OUTPUT inserted.PLANT_ID AS id, inserted.NAME WHERE PLANT_ID = @p2',
      [cleanName, id]
    );
  } else if (scope === 'UNIT') {
    rows = await queryLakehouseRows(
      'UPDATE generation_unit SET name = $1 WHERE unit_id = $2 RETURNING unit_id AS id, name',
      'UPDATE dbo.ENG_LAKEHOUSE_UNIDADES SET NAME = @p1 OUTPUT inserted.UNIT_ID AS id, inserted.NAME WHERE UNIT_ID = @p2',
      [cleanName, id]
    );
  } else {
    rows = await queryLakehouseRows(
      'UPDATE equipment SET name = $1 WHERE equipment_id = $2 RETURNING equipment_id AS id, name',
      'UPDATE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS SET NAME = @p1 OUTPUT inserted.EQUIPMENT_ID AS id, inserted.NAME WHERE EQUIPMENT_ID = @p2',
      [cleanName, id]
    );
  }
  if (rows.length === 0) return null;
  invalidateCatalogCache();
  return { scope, id: rows[0].id, name: rows[0].name };
}

export async function updateCatalogTagInline(
  tagId: string,
  payload: { description?: string; tag_type?: 'ANALOG' | 'DIGITAL'; enabled?: boolean }
) {
  const rows = await queryLakehouseRows(
    `UPDATE tag_catalog
     SET
       description = COALESCE($1, description),
       tag_type = COALESCE($2, tag_type),
       enabled = COALESCE($3, enabled),
       config_version = config_version + 1,
       updated_at = CURRENT_TIMESTAMP
     WHERE tag_id = $4
     RETURNING tag_id, description, tag_type, enabled, config_version`,
    `UPDATE dbo.ENG_LAKEHOUSE_TAGS
     SET DESCRIPTION = COALESCE(@p1, DESCRIPTION), TAG_TYPE = COALESCE(@p2, TAG_TYPE),
         ENABLED = COALESCE(@p3, ENABLED), CONFIG_VERSION = CONFIG_VERSION + 1, UPDATED_AT = SYSUTCDATETIME()
     OUTPUT inserted.TAG_ID, inserted.DESCRIPTION, inserted.TAG_TYPE, inserted.ENABLED, inserted.CONFIG_VERSION
     WHERE TAG_ID = @p4`,
    [
      payload.description !== undefined ? payload.description.trim() : null,
      payload.tag_type ?? null,
      payload.enabled ?? null,
      tagId,
    ]
  );
  if (rows.length === 0) return null;
  invalidateCatalogCache();
  invalidateMedallionSummaryCache();
  return rows[0];
}

export async function getAddressCatalog() {
  return queryLakehouseRows(`
    WITH RECURSIVE eq_paths AS (
      SELECT equipment_id, unit_id, name, parent_equipment_id, name::text AS equipment_path
      FROM equipment
      WHERE parent_equipment_id IS NULL
      UNION ALL
      SELECT e.equipment_id, e.unit_id, e.name, e.parent_equipment_id, ep.equipment_path || ' › ' || e.name
      FROM equipment e
      JOIN eq_paths ep ON ep.equipment_id = e.parent_equipment_id
    ),
    dup_counts AS (
      SELECT source_node_id, COUNT(*)::int AS addr_count
      FROM tag_catalog
      GROUP BY source_node_id
    )
    SELECT
      t.tag_id,
      t.description,
      t.source_system,
      t.source_node_id,
      t.tag_type,
      t.engineering_unit,
      t.sampling_interval_ms,
      t.enabled,
      t.config_version,
      p.plant_id,
      p.name AS plant_name,
      u.unit_id,
      u.name AS unit_name,
      eq.equipment_id,
      eq.name AS equipment_name,
      COALESCE(ep.equipment_path, eq.name) AS equipment_path,
      eq.parent_equipment_id,
      l.value AS latest_value,
      l.event_time_utc AS latest_timestamp,
      l.quality_code,
      (d.addr_count > 1) AS is_duplicate_address
    FROM tag_catalog t
    JOIN equipment eq ON eq.equipment_id = t.equipment_id
    LEFT JOIN eq_paths ep ON ep.equipment_id = eq.equipment_id
    JOIN generation_unit u ON u.unit_id = eq.unit_id
    JOIN plant p ON p.plant_id = u.plant_id
    LEFT JOIN telemetry_latest l ON l.tag_id = t.tag_id
    LEFT JOIN dup_counts d ON d.source_node_id = t.source_node_id
    ORDER BY p.name, u.name, COALESCE(ep.equipment_path, eq.name), t.description, t.tag_id;
  `, `
    WITH eq_paths AS (
      SELECT EQUIPMENT_ID, CONVERT(nvarchar(max), NAME) AS equipment_path
      FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE PARENT_EQUIPMENT_ID IS NULL
      UNION ALL
      SELECT e.EQUIPMENT_ID, ep.equipment_path + N' › ' + e.NAME
      FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS e
      JOIN eq_paths ep ON ep.EQUIPMENT_ID = e.PARENT_EQUIPMENT_ID
    ), dup_counts AS (
      SELECT SOURCE_NODE_ID COLLATE Latin1_General_100_BIN2 AS source_node_id, COUNT(*) AS addr_count
      FROM dbo.ENG_LAKEHOUSE_TAGS
      GROUP BY SOURCE_NODE_ID COLLATE Latin1_General_100_BIN2
    )
    SELECT t.TAG_ID, t.DESCRIPTION, t.SOURCE_SYSTEM, t.SOURCE_NODE_ID, t.TAG_TYPE, t.ENGINEERING_UNIT,
           t.SAMPLING_INTERVAL_MS, t.ENABLED, t.CONFIG_VERSION, p.PLANT_ID, p.NAME AS plant_name,
           u.UNIT_ID, u.NAME AS unit_name, eq.EQUIPMENT_ID, eq.NAME AS equipment_name,
           COALESCE(ep.equipment_path, eq.NAME) AS equipment_path, eq.PARENT_EQUIPMENT_ID,
           CONVERT(nvarchar(32), l.VALUE) AS latest_value, l.EVENT_TIME_UTC AS latest_timestamp, l.QUALITY_CODE,
           CONVERT(bit, CASE WHEN d.addr_count > 1 THEN 1 ELSE 0 END) AS is_duplicate_address
    FROM dbo.ENG_LAKEHOUSE_TAGS t
    JOIN dbo.ENG_LAKEHOUSE_EQUIPAMENTOS eq ON eq.EQUIPMENT_ID = t.EQUIPMENT_ID
    LEFT JOIN eq_paths ep ON ep.EQUIPMENT_ID = eq.EQUIPMENT_ID
    JOIN dbo.ENG_LAKEHOUSE_UNIDADES u ON u.UNIT_ID = eq.UNIT_ID
    JOIN dbo.ENG_LAKEHOUSE_USINAS p ON p.PLANT_ID = u.PLANT_ID
    LEFT JOIN dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA l ON l.TAG_ID = t.TAG_ID
    LEFT JOIN dup_counts d ON d.source_node_id = t.SOURCE_NODE_ID COLLATE Latin1_General_100_BIN2
    ORDER BY p.NAME, u.NAME, COALESCE(ep.equipment_path, eq.NAME),
             CASE WHEN t.DESCRIPTION IS NULL THEN 1 ELSE 0 END, t.DESCRIPTION, t.TAG_ID;
  `);
}

async function queryDuckSafe(sql: string): Promise<Record<string, unknown>[]> {
  try {
    return await runDuckQuery<Record<string, unknown>>(sql);
  } catch {
    return [];
  }
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

/**
 * FinOps: o resumo Medallion faz varreduras completas (COUNT/DISTINCT/MIN/MAX) em todos os
 * Parquet de Bronze/Silver/Gold no object storage. Sem cache, cada abertura de painel ou
 * polling do frontend dispara 4 full scans no S3. Cache TTL + deduplicação de chamadas em voo.
 */
const MEDALLION_SUMMARY_TTL_MS = Math.max(0, Number(process.env.MEDALLION_SUMMARY_TTL_MS || 120000));
let medallionSummaryCache: { at: number; value: Awaited<ReturnType<typeof computeMedallionSummary>> } | null = null;
let medallionSummaryInFlight: Promise<Awaited<ReturnType<typeof computeMedallionSummary>>> | null = null;

export function invalidateMedallionSummaryCache() {
  medallionSummaryCache = null;
}

export async function getMedallionSummary() {
  if (medallionSummaryCache && Date.now() - medallionSummaryCache.at < MEDALLION_SUMMARY_TTL_MS) {
    return medallionSummaryCache.value;
  }
  if (!medallionSummaryInFlight) {
    medallionSummaryInFlight = computeMedallionSummary()
      .then((value) => {
        medallionSummaryCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        medallionSummaryInFlight = null;
      });
  }
  return medallionSummaryInFlight;
}

async function computeMedallionSummary() {
  const nativePipeline = isNativePipelineEngine();
  const dagsterUrl = getDagsterUrl();
  const bronzeGlob = escapeSqlLiteral(storageUri('bronze', 'plant=*/unit=*/*/*/*/*.parquet'));
  const silverGlob = escapeSqlLiteral(storageUri('silver', 'plant=*/unit=*/*/*/*/telemetry.parquet'));
  const goldGlob = escapeSqlLiteral(storageUri('gold', 'plant=*/unit=*/*/*/*/hourly_kpis.parquet'));
  const [bronzeRows, silverRows, goldRows, goldSample, dagsterOnline] = await Promise.all([
    queryDuckSafe(`
    SELECT
      COUNT(*)::BIGINT AS total_rows,
      APPROX_COUNT_DISTINCT(tag_id)::BIGINT AS distinct_tags,
      MIN(event_time_utc) AS min_time,
      MAX(event_time_utc) AS max_time,
      ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS good_quality_pct
    FROM read_parquet('${bronzeGlob}', hive_partitioning = true);
    `),
    queryDuckSafe(`
    SELECT
      COUNT(*)::BIGINT AS total_rows,
      APPROX_COUNT_DISTINCT(tag_id)::BIGINT AS distinct_tags,
      MIN(event_time_utc) AS min_time,
      MAX(event_time_utc) AS max_time,
      ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS good_quality_pct
    FROM read_parquet('${silverGlob}', hive_partitioning = true);
    `),
    queryDuckSafe(`
    SELECT
      COUNT(*)::BIGINT AS total_rows,
      APPROX_COUNT_DISTINCT(tag_id)::BIGINT AS distinct_tags,
      MIN(bucket_hour_utc) AS min_time,
      MAX(bucket_hour_utc) AS max_time,
      ROUND(AVG(good_quality_pct), 2) AS good_quality_pct
    FROM read_parquet('${goldGlob}', hive_partitioning = true);
    `),
    queryDuckSafe(`
    SELECT
      tag_id,
      bucket_hour_utc,
      sample_count,
      ROUND(avg_value, 4) AS avg_value,
      ROUND(min_value, 4) AS min_value,
      ROUND(max_value, 4) AS max_value,
      ROUND(good_quality_pct, 2) AS good_quality_pct
    FROM read_parquet('${goldGlob}', hive_partitioning = true)
    ORDER BY bucket_hour_utc DESC, tag_id ASC
    LIMIT 15;
    `),
    nativePipeline
      ? Promise.resolve(true)
      : fetch(`${dagsterUrl}/server_info`, { signal: AbortSignal.timeout(2000) })
          .then((response) => response.ok)
          .catch(() => false),
  ]);

  const formatLayer = (r?: Record<string, unknown>) => ({
    total_rows: Number(r?.total_rows ?? 0),
    distinct_tags: Number(r?.distinct_tags ?? 0),
    min_time: toIsoOrNull(r?.min_time),
    max_time: toIsoOrNull(r?.max_time),
    good_quality_pct: r?.good_quality_pct != null ? Number(r.good_quality_pct) : null,
  });

  return {
    dagster_online: dagsterOnline,
    bronze: formatLayer(bronzeRows[0]),
    silver: formatLayer(silverRows[0]),
    gold: formatLayer(goldRows[0]),
    gold_preview: goldSample.map((row) => ({
      tag_id: String(row.tag_id),
      bucket_hour_utc: toIsoOrNull(row.bucket_hour_utc),
      sample_count: Number(row.sample_count),
      avg_value: Number(row.avg_value),
      min_value: Number(row.min_value),
      max_value: Number(row.max_value),
      good_quality_pct: Number(row.good_quality_pct),
    })),
  };
}

async function writeDuckParquetAtomically(selectSql: string, targetUri: string): Promise<void> {
  ensureStorageParentDir(targetUri);
  if (isLocalStorage() && !targetUri.startsWith('s3://')) {
    const tmpUri = `${targetUri}.tmp.${process.pid}.${Date.now()}.parquet`;
    try {
      await execDuckSql(`COPY (${selectSql}) TO '${escapeSqlLiteral(tmpUri)}' (FORMAT PARQUET, CODEC 'ZSTD');`);
      fs.renameSync(tmpUri, targetUri);
    } catch (err) {
      try {
        if (fs.existsSync(tmpUri)) fs.unlinkSync(tmpUri);
      } catch {
        // Ignora falha ao limpar temporário
      }
      throw err;
    }
    return;
  }
  await execDuckSql(`COPY (${selectSql}) TO '${escapeSqlLiteral(targetUri)}' (FORMAT PARQUET, CODEC 'ZSTD');`);
}

async function runNativeMedallionPartition(partitionDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(partitionDate)) {
    throw new Error('Data de partição inválida (esperado YYYY-MM-DD).');
  }
  const [year, month, day] = partitionDate.split('-');
  const runId = `native-${partitionDate}-${crypto.randomBytes(4).toString('hex')}`;
  const runStart = new Date();
  const steps: { step_key: string; status: string; start_time: string; end_time: string; duration_sec: number }[] = [];

  await queryLakehouseRows(
    `INSERT INTO lakehouse_pipeline_runs (run_id, status, pipeline_name, partition_date, start_time, steps)
     VALUES ($1, 'STARTED', 'native_medallion_pipeline', $2, $3, '[]'::jsonb)`,
    `INSERT dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE (RUN_ID, STATUS, PIPELINE_NAME, PARTITION_DATE, START_TIME, STEPS)
     VALUES (@p1, 'STARTED', 'native_medallion_pipeline', @p2, CONVERT(datetimeoffset(6), @p3, 127), '[]')`,
    [runId, partitionDate, runStart.toISOString()]
  );

  try {
    const [rules, activeModels] = await Promise.all([
      queryLakehouseRows(
        'SELECT * FROM medallion_rules WHERE enabled = true ORDER BY rule_id ASC',
        'SELECT * FROM dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION WHERE ENABLED = 1 ORDER BY RULE_ID ASC'
      ),
      queryLakehouseRows(
        'SELECT model_id, layer FROM medallion_models WHERE is_pipeline_active = true ORDER BY model_id ASC',
        'SELECT MODEL_ID, LAYER FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION WHERE IS_PIPELINE_ACTIVE = 1 ORDER BY MODEL_ID ASC'
      ),
    ]);

    const silverRule = rules.find((r) => r.layer === 'SILVER');
    const goldRule = rules.find((r) => r.layer === 'GOLD');

    // Step 1: Bronze -> Silver (particionado por plant=<UHE>/unit=<UG>/year=<ANO>/month=<MES>/day=<DIA>)
    const silverStart = Date.now();
    const bronzeDayPattern = storageUri('bronze', `plant=*/unit=*/year=${year}/month=${month}/day=${day}/*.parquet`);
    const bronzeFiles = await runDuckQuery<{ file: string }>(
      `SELECT file FROM glob('${escapeSqlLiteral(bronzeDayPattern)}')`
    ).catch(() => []);

    const partitionMap = new Map<string, { plant: string; unit: string }>();
    const partRe = /\/plant=([^/]+)\/unit=([^/]+)\/year=\d{4}\/month=\d{2}\/day=\d{2}\//;
    for (const row of bronzeFiles) {
      const m = partRe.exec(toDuckPath(row.file));
      if (m?.[1] && m?.[2] && /^[A-Za-z0-9_-]+$/.test(m[1]) && /^[A-Za-z0-9_-]+$/.test(m[2])) {
        partitionMap.set(`${m[1]}/${m[2]}`, { plant: m[1], unit: m[2] });
      }
    }

    const materializedPartitions: { plant: string; unit: string }[] = [];
    for (const part of partitionMap.values()) {
      const partBronze = escapeSqlLiteral(
        storageUri('bronze', `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/*.parquet`)
      );
      const silverTarget = storageUri(
        'silver',
        `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/telemetry.parquet`
      );
      const qualityWhere = silverRule?.only_good_quality ? 'AND quality_code = 192' : '';
      const silverSql = silverRule?.deduplicate === false
        ? `
          SELECT
            tag_id,
            CAST(event_time_utc AS TIMESTAMPTZ) AS event_time_utc,
            CAST(ingest_time_utc AS TIMESTAMPTZ) AS ingest_time_utc,
            CAST(value AS DOUBLE) AS value,
            value_type,
            CAST(quality_code AS BIGINT) AS quality_code,
            engineering_unit,
            source_system,
            CAST(config_version AS BIGINT) AS config_version
          FROM read_parquet('${partBronze}')
          WHERE tag_id IS NOT NULL AND value IS NOT NULL ${qualityWhere}
          ORDER BY tag_id, event_time_utc
        `
        : `
          SELECT
            tag_id,
            CAST(event_time_utc AS TIMESTAMPTZ) AS event_time_utc,
            CAST(ingest_time_utc AS TIMESTAMPTZ) AS ingest_time_utc,
            CAST(value AS DOUBLE) AS value,
            value_type,
            CAST(quality_code AS BIGINT) AS quality_code,
            engineering_unit,
            source_system,
            CAST(config_version AS BIGINT) AS config_version
          FROM (
            SELECT *,
              ROW_NUMBER() OVER (PARTITION BY tag_id, event_time_utc ORDER BY ingest_time_utc DESC) AS _rn
            FROM read_parquet('${partBronze}')
            WHERE tag_id IS NOT NULL AND value IS NOT NULL ${qualityWhere}
          )
          WHERE _rn = 1
          ORDER BY tag_id, event_time_utc
        `;
      await writeDuckParquetAtomically(silverSql, silverTarget);
      materializedPartitions.push(part);
    }

    for (const model of activeModels.filter((m) => m.layer === 'SILVER')) {
      await materializeMedallionModel(Number(model.model_id));
    }

    const silverEnd = Date.now();
    steps.push({
      step_key: 'silver_telemetry_partition',
      status: 'SUCCESS',
      start_time: new Date(silverStart).toISOString(),
      end_time: new Date(silverEnd).toISOString(),
      duration_sec: Math.max(0, Math.round((silverEnd - silverStart) / 100) / 10),
    });

    // Step 2: Silver -> Gold
    const goldStart = Date.now();
    const bucketUnit = goldRule?.aggregation_bucket === 'day'
      ? 'day'
      : goldRule?.aggregation_bucket === '15m'
        ? '15 minutes'
        : 'hour';
    const bucketExpr = bucketUnit === '15 minutes'
      ? `time_bucket(INTERVAL '15 minutes', event_time_utc)`
      : `date_trunc('${bucketUnit}', event_time_utc)`;
    const goldQualityWhere = goldRule?.only_good_quality ? 'WHERE quality_code = 192' : '';

    for (const part of materializedPartitions) {
      const silverFile = escapeSqlLiteral(
        storageUri('silver', `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/telemetry.parquet`)
      );
      const goldTarget = storageUri(
        'gold',
        `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/hourly_kpis.parquet`
      );
      const goldSql = `
        SELECT
          tag_id,
          ${bucketExpr} AS bucket_hour_utc,
          COUNT(*)::BIGINT AS sample_count,
          AVG(value) AS avg_value,
          MIN(value) AS min_value,
          MAX(value) AS max_value,
          COALESCE(STDDEV_SAMP(value), 0.0) AS stddev_value,
          ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS good_quality_pct
        FROM read_parquet('${silverFile}')
        ${goldQualityWhere}
        GROUP BY tag_id, ${bucketExpr}
        ORDER BY bucket_hour_utc, tag_id
      `;
      await writeDuckParquetAtomically(goldSql, goldTarget);
    }

    for (const model of activeModels.filter((m) => m.layer === 'GOLD')) {
      await materializeMedallionModel(Number(model.model_id));
    }

    const goldEnd = Date.now();
    steps.push({
      step_key: 'gold_hourly_kpis_partition',
      status: 'SUCCESS',
      start_time: new Date(goldStart).toISOString(),
      end_time: new Date(goldEnd).toISOString(),
      duration_sec: Math.max(0, Math.round((goldEnd - goldStart) / 100) / 10),
    });

    await queryLakehouseRows(
      `UPDATE lakehouse_pipeline_runs
       SET status = 'SUCCESS', end_time = $1, steps = $2::jsonb
       WHERE run_id = $3`,
      `UPDATE dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE
       SET STATUS = 'SUCCESS', END_TIME = CONVERT(datetimeoffset(6), @p1, 127), STEPS = @p2
       WHERE RUN_ID = @p3`,
      [new Date().toISOString(), JSON.stringify(steps), runId]
    );
    invalidateMedallionSummaryCache();
    invalidateDuckWorkspaceViews();

    return {
      ok: true,
      run_id: runId,
      status: 'SUCCESS',
      partition: partitionDate,
      plants_materialized: new Set(materializedPartitions.map((p) => p.plant)).size,
      units_materialized: materializedPartitions.length,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await queryLakehouseRows(
      `UPDATE lakehouse_pipeline_runs
       SET status = 'FAILURE', end_time = $1, error_summary = $2, steps = $3::jsonb
       WHERE run_id = $4`,
      `UPDATE dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE
       SET STATUS = 'FAILURE', END_TIME = CONVERT(datetimeoffset(6), @p1, 127), ERROR_SUMMARY = @p2, STEPS = @p3
       WHERE RUN_ID = @p4`,
      [new Date().toISOString(), message.slice(0, 500), JSON.stringify(steps), runId]
    ).catch(() => {});
    throw err;
  }
}

export async function triggerDagsterPartition(partitionDate: string) {
  if (isNativePipelineEngine()) {
    return runNativeMedallionPartition(partitionDate);
  }
  const dagsterUrl = getDagsterUrl();

  const repoResp = await fetch(`${dagsterUrl}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `{ repositoriesOrError { ... on RepositoryConnection { nodes { name location { name } pipelines { name } } } } }`,
    }),
    signal: AbortSignal.timeout(5000),
  });

  if (!repoResp.ok) {
    throw new Error(`Dagster respondeu HTTP ${repoResp.status} ao consultar pipelines`);
  }

  const repoJson = (await repoResp.json()) as {
    data?: {
      repositoriesOrError?: {
        nodes?: {
          name: string;
          location: { name: string };
          pipelines: { name: string }[];
        }[];
      };
    };
  };

  const repoNode = repoJson.data?.repositoriesOrError?.nodes?.[0];
  const repositoryLocationName = repoNode?.location?.name || 'repository.py';
  const repositoryName = repoNode?.name || '__repository__';
  const pipelineName =
    repoNode?.pipelines?.find((p) => p.name.startsWith('__ASSET_JOB'))?.name ||
    repoNode?.pipelines?.[0]?.name ||
    '__ASSET_JOB_0';

  const query = `
    mutation LaunchMedallion($executionParams: ExecutionParams!) {
      launchRun(executionParams: $executionParams) {
        __typename
        ... on LaunchRunSuccess {
          run {
            runId
            status
          }
        }
        ... on PythonError {
          message
        }
        ... on InvalidSubsetError {
          message
        }
        ... on RunConfigValidationInvalid {
          errors {
            message
          }
        }
      }
    }
  `;

  const variables = {
    executionParams: {
      selector: {
        repositoryLocationName,
        repositoryName,
        pipelineName,
        assetSelection: [
          { path: ['silver_telemetry_partition'] },
          { path: ['gold_hourly_kpis_partition'] },
        ],
      },
      executionMetadata: {
        tags: [{ key: 'dagster/partition', value: partitionDate }],
      },
    },
  };

  const resp = await fetch(`${dagsterUrl}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(5000),
  });

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new Error(`Dagster respondeu HTTP ${resp.status}${bodyText ? `: ${bodyText.slice(0, 160)}` : ''}`);
  }

  const json = (await resp.json()) as {
    data?: {
      launchRun?: {
        __typename?: string;
        run?: { runId: string; status: string };
        message?: string;
        errors?: { message: string }[];
      };
    };
    errors?: { message: string }[];
  };

  if (json.errors?.length) {
    throw new Error(json.errors.map((e) => e.message).join('; '));
  }

  const launch = json.data?.launchRun;
  if (launch?.__typename === 'LaunchRunSuccess' && launch.run) {
    return {
      ok: true,
      run_id: launch.run.runId,
      status: launch.run.status,
      partition: partitionDate,
    };
  }

  throw new Error(
    launch?.message ||
    launch?.errors?.map((e) => e.message).join('; ') ||
    'Não foi possível iniciar a materialização no Dagster.'
  );
}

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

function execDuckSql(sql: string): Promise<Record<string, unknown>[]> {
  return runDuckQuery<Record<string, unknown>>(sql);
}

// Evita recriar todas as views (e consultar o catálogo de modelos) a cada preview do SQL Studio
const DUCK_VIEWS_TTL_MS = 30000;
let duckViewsRefreshedAt = 0;
let duckViewsInFlight: Promise<void> | null = null;

function invalidateDuckWorkspaceViews() {
  duckViewsRefreshedAt = 0;
}

async function ensureDuckWorkspaceViews(): Promise<void> {
  if (Date.now() - duckViewsRefreshedAt < DUCK_VIEWS_TTL_MS) return;
  if (!duckViewsInFlight) {
    duckViewsInFlight = refreshDuckWorkspaceViews()
      .then(() => {
        duckViewsRefreshedAt = Date.now();
      })
      .finally(() => {
        duckViewsInFlight = null;
      });
  }
  return duckViewsInFlight;
}

async function refreshDuckWorkspaceViews(): Promise<void> {
  const baseViews: [string, string][] = [
    ['bronze_raw', `SELECT * FROM read_parquet('${escapeSqlLiteral(storageUri('bronze', 'plant=*/unit=*/*/*/*/*.parquet'))}', hive_partitioning = true)`],
    ['silver_telemetry', `SELECT * FROM read_parquet('${escapeSqlLiteral(storageUri('silver', 'plant=*/unit=*/*/*/*/telemetry.parquet'))}', hive_partitioning = true)`],
    ['gold_hourly_kpis', `SELECT * FROM read_parquet('${escapeSqlLiteral(storageUri('gold', 'plant=*/unit=*/*/*/*/hourly_kpis.parquet'))}', hive_partitioning = true)`],
  ];

  for (const [viewName, selectSql] of baseViews) {
    try {
      await execDuckSql(`CREATE OR REPLACE VIEW ${viewName} AS ${selectSql};`);
    } catch {
      // Bucket ainda pode estar vazio (ex.: silver/gold antes da primeira materialização)
    }
  }

  const models = await queryLakehouseRows(
    'SELECT model_name, materialization, sql_query, last_publish_uri FROM medallion_models ORDER BY model_id ASC',
    'SELECT MODEL_NAME, MATERIALIZATION, SQL_QUERY, LAST_PUBLISH_URI FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION ORDER BY MODEL_ID ASC'
  );
  for (const m of models) {
    const safeName = String(m.model_name || '').trim();
    if (!isSafeModelName(safeName)) continue;
    try {
      if (
        m.materialization === 'TABLE' &&
        typeof m.last_publish_uri === 'string' &&
        isSafePublishedModelUri(m.last_publish_uri)
      ) {
        await execDuckSql(
          `CREATE OR REPLACE VIEW ${safeName} AS SELECT * FROM read_parquet('${escapeSqlLiteral(m.last_publish_uri)}');`
        );
      } else {
        const cleanSql = assertReadOnlyDuckSql(String(m.sql_query || ''));
        await execDuckSql(`CREATE OR REPLACE VIEW ${safeName} AS ${cleanSql};`);
      }
    } catch {
      // Ignora view dependente de camada ainda vazia ou inválida
    }
  }
}

function assertReadOnlySelect(rawSql: string): string {
  return assertReadOnlyDuckSql(rawSql);
}

function serializeDuckValue(val: unknown): unknown {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') return Number(val);
  return val;
}

export async function previewDuckSql(rawSql: string) {
  const cleanSql = assertReadOnlySelect(rawSql);
  await ensureDuckWorkspaceViews();

  const limitedSql = /\bLIMIT\b/i.test(cleanSql)
    ? cleanSql
    : `SELECT * FROM (${cleanSql}) AS _preview LIMIT 200`;

  const t0 = Date.now();
  const rawRows = await execDuckSql(limitedSql);
  const durationMs = Date.now() - t0;

  const columns = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
  const rows = rawRows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const k of columns) {
      out[k] = serializeDuckValue(r[k]);
    }
    return out;
  });

  return {
    columns,
    rows,
    row_count: rows.length,
    duration_ms: durationMs,
  };
}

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

interface DagsterRunNode {
  runId: string;
  status: string;
  pipelineName: string;
  startTime?: number | null;
  endTime?: number | null;
  tags?: { key: string; value: string }[];
  stepStats?: {
    stepKey: string;
    status: string;
    startTime?: number | null;
    endTime?: number | null;
  }[];
}

function epochSecToIso(sec?: number | null): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  return new Date(sec * 1000).toISOString();
}

function calcLagMinutes(maxTimeIso: string | null): number | null {
  if (!maxTimeIso) return null;
  const ms = Date.now() - new Date(maxTimeIso).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round(ms / 60000));
}

async function fetchDagsterRunFailureReason(dagsterUrl: string, runId: string): Promise<string | null> {
  try {
    const resp = await fetch(`${dagsterUrl}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query RunFailure($runId: ID!) {
          runOrError(runId: $runId) {
            ... on Run {
              eventConnection(limit: 200) {
                events {
                  __typename
                  ... on ExecutionStepFailureEvent {
                    stepKey
                    error { message }
                  }
                  ... on RunFailureEvent {
                    error { message }
                  }
                }
              }
            }
          }
        }`,
        variables: { runId },
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: {
        runOrError?: {
          eventConnection?: {
            events?: { __typename: string; stepKey?: string; error?: { message?: string } }[];
          };
        };
      };
    };
    const events = json.data?.runOrError?.eventConnection?.events || [];
    const stepErr = events.find((e) => e.__typename === 'ExecutionStepFailureEvent' && e.error?.message);
    if (stepErr?.error?.message) {
      return `${stepErr.stepKey || 'step'}: ${stepErr.error.message.split('\n')[0]}`;
    }
    const runErr = events.find((e) => e.__typename === 'RunFailureEvent' && e.error?.message);
    return runErr?.error?.message?.split('\n')[0] || null;
  } catch {
    return null;
  }
}

export async function getPipelineAnalysis() {
  const [summary, rules, models, endpoints] = await Promise.all([
    getMedallionSummary(),
    queryLakehouseRows(`
      SELECT layer, COUNT(*) FILTER (WHERE enabled)::INT AS active_count, COUNT(*)::INT AS total_count
      FROM medallion_rules
      GROUP BY layer
    `, `
      SELECT LAYER, COUNT(CASE WHEN ENABLED = 1 THEN 1 END) AS active_count, COUNT(*) AS total_count
      FROM dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION
      GROUP BY LAYER
    `),
    queryLakehouseRows(`
      SELECT model_id, model_name, layer, materialization, last_run_at, last_run_rows, last_publish_uri
      FROM medallion_models
      WHERE is_pipeline_active = true
      ORDER BY layer ASC, model_name ASC
    `, `
      SELECT MODEL_ID, MODEL_NAME, LAYER, MATERIALIZATION, LAST_RUN_AT, LAST_RUN_ROWS, LAST_PUBLISH_URI
      FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION
      WHERE IS_PIPELINE_ACTIVE = 1
      ORDER BY LAYER ASC, MODEL_NAME ASC
    `),
    queryLakehouseRows(`
      SELECT
        COUNT(*)::INT AS total,
        COUNT(*) FILTER (WHERE enabled)::INT AS enabled,
        COUNT(*) FILTER (WHERE NOT enabled)::INT AS disabled
      FROM acquisition_endpoints
    `, `
      SELECT COUNT(*) AS total, COUNT(CASE WHEN ENABLED = 1 THEN 1 END) AS enabled,
             COUNT(CASE WHEN ENABLED = 0 THEN 1 END) AS disabled
      FROM dbo.ENG_LAKEHOUSE_ENDPOINTS
    `),
  ]);

  const nativePipeline = isNativePipelineEngine();
  let formattedRuns: {
    run_id: string;
    status: string;
    pipeline_name: string;
    partition_date: string | null;
    start_time: string | null;
    end_time: string | null;
    duration_sec: number | null;
    error_summary: string | null;
    steps: { step_key: string; status: string; start_time: string | null; end_time: string | null; duration_sec: number | null }[];
  }[] = [];

  if (nativePipeline) {
    const nativeRuns = await queryLakehouseRows(
      `SELECT run_id, status, pipeline_name, partition_date, start_time, end_time, error_summary, steps
       FROM lakehouse_pipeline_runs
       ORDER BY start_time DESC
       LIMIT 15`,
      `SELECT TOP (15) RUN_ID, STATUS, PIPELINE_NAME, PARTITION_DATE, START_TIME, END_TIME, ERROR_SUMMARY,
              CASE WHEN ISJSON(STEPS) = 1 THEN STEPS ELSE '[]' END AS steps
       FROM dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE
       ORDER BY START_TIME DESC`
    ).catch(() => []);

    formattedRuns = nativeRuns.map((r) => {
      const startIso = toIsoOrNull(r.start_time);
      const endIso = toIsoOrNull(r.end_time);
      const durationSec =
        startIso && endIso
          ? Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 100) / 10)
          : null;
      const steps = typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps;
      return {
        run_id: String(r.run_id),
        status: String(r.status),
        pipeline_name: String(r.pipeline_name),
        partition_date: r.partition_date ? String(r.partition_date) : null,
        start_time: startIso,
        end_time: endIso,
        duration_sec: durationSec,
        error_summary: r.error_summary ? String(r.error_summary) : null,
        steps: Array.isArray(steps) ? steps : [],
      };
    });
  } else {
    const dagsterUrl = getDagsterUrl();
    let runs: DagsterRunNode[] = [];
    try {
      const resp = await fetch(`${dagsterUrl}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `{
            runsOrError(limit: 15) {
              __typename
              ... on Runs {
                results {
                  runId
                  status
                  pipelineName
                  startTime
                  endTime
                  tags { key value }
                  stepStats {
                    stepKey
                    status
                    startTime
                    endTime
                  }
                }
              }
            }
          }`,
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: { runsOrError?: { results?: DagsterRunNode[] } };
        };
        runs = json.data?.runsOrError?.results || [];
      }
    } catch {
      runs = [];
    }

    const failedIds = runs.filter((r) => r.status === 'FAILURE').slice(0, 3).map((r) => r.runId);
    const failureReasons = new Map<string, string | null>();
    await Promise.all(
      failedIds.map(async (id) => {
        failureReasons.set(id, await fetchDagsterRunFailureReason(dagsterUrl, id));
      })
    );

    formattedRuns = runs.map((r) => {
      const durationSec =
        r.startTime != null && r.endTime != null ? Math.max(0, Math.round((r.endTime - r.startTime) * 10) / 10) : null;
      const partitionTag = r.tags?.find((t) => t.key === 'dagster/partition')?.value ?? null;
      return {
        run_id: r.runId,
        status: r.status,
        pipeline_name: r.pipelineName,
        partition_date: partitionTag,
        start_time: epochSecToIso(r.startTime),
        end_time: epochSecToIso(r.endTime),
        duration_sec: durationSec,
        error_summary: failureReasons.get(r.runId) ?? null,
        steps: (r.stepStats || []).map((s) => ({
          step_key: s.stepKey,
          status: s.status,
          start_time: epochSecToIso(s.startTime),
          end_time: epochSecToIso(s.endTime),
          duration_sec:
            s.startTime != null && s.endTime != null ? Math.max(0, Math.round((s.endTime - s.startTime) * 10) / 10) : null,
        })),
      };
    });
  }

  const completedRuns = formattedRuns.filter((r) => r.status === 'SUCCESS' || r.status === 'FAILURE');
  const successCount = formattedRuns.filter((r) => r.status === 'SUCCESS').length;
  const failureCount = formattedRuns.filter((r) => r.status === 'FAILURE').length;
  const runningCount = formattedRuns.filter((r) => r.status === 'STARTED' || r.status === 'QUEUED').length;
  const durations = formattedRuns.map((r) => r.duration_sec).filter((d): d is number => d != null);
  const avgDurationSec =
    durations.length > 0 ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10 : null;

  const rulesByLayer: Record<string, { active: number; total: number }> = {
    SILVER: { active: 0, total: 0 },
    GOLD: { active: 0, total: 0 },
  };
  for (const row of rules) {
    rulesByLayer[String(row.layer)] = {
      active: Number(row.active_count ?? 0),
      total: Number(row.total_count ?? 0),
    };
  }

  const silverRetentionPct =
    summary.bronze.total_rows > 0
      ? Math.round((summary.silver.total_rows / summary.bronze.total_rows) * 1000) / 10
      : null;

  return {
    dagster_online: summary.dagster_online,
    layer_health: {
      bronze: { ...summary.bronze, lag_minutes: calcLagMinutes(summary.bronze.max_time) },
      silver: {
        ...summary.silver,
        lag_minutes: calcLagMinutes(summary.silver.max_time),
        retention_pct: silverRetentionPct,
      },
      gold: { ...summary.gold, lag_minutes: calcLagMinutes(summary.gold.max_time) },
    },
    run_stats: {
      total_runs: formattedRuns.length,
      success_count: successCount,
      failure_count: failureCount,
      running_count: runningCount,
      success_rate_pct:
        completedRuns.length > 0 ? Math.round((successCount / completedRuns.length) * 1000) / 10 : null,
      avg_duration_sec: avgDurationSec,
    },
    dagster_runs: formattedRuns,
    rules_summary: rulesByLayer,
    active_models: models,
    endpoints_health: endpoints[0] || { total: 0, enabled: 0, disabled: 0 },
  };
}

const SECONDS_PER_MONTH = 30 * 24 * 3600;
const BYTES_PER_EVENT_ZSTD = 6; // Média empírica Parquet ZSTD para telemetria colunar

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

export async function testPiWebApiConnection(inputUrl?: string) {
  const configuredUrl = (process.env.PI_WEB_API_URL || '').trim().replace(/\/+$/, '');
  const targetUrl = (inputUrl || configuredUrl).trim().replace(/\/+$/, '');
  if (!targetUrl) {
    return {
      ok: false,
      configured: false,
      message: 'PI_WEB_API_URL não configurada no ambiente (.env). Sistema operando em modo SIMULATION.',
    };
  }
  if (!/^https?:\/\//i.test(targetUrl)) {
    return {
      ok: false,
      configured: Boolean(configuredUrl),
      message: 'URL inválida: utilize http:// ou https://',
    };
  }

  let validatedUrl: URL;
  try {
    validatedUrl = await validateExternalHttpUrl(targetUrl, configuredUrl || undefined);
  } catch (err: unknown) {
    return {
      ok: false,
      configured: Boolean(configuredUrl),
      message: err instanceof Error ? err.message : 'URL de destino bloqueada pela política de segurança.',
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
  };
  const authType = (process.env.PI_WEB_API_AUTH_TYPE || 'BASIC').toUpperCase();
  const username = process.env.PI_WEB_API_USERNAME || '';
  const password = process.env.PI_WEB_API_PASSWORD || '';
  // Segurança: só envia credenciais do serviço para a MESMA origem configurada no .env,
  // evitando vazamento de usuário/senha para URLs arbitrárias informadas na UI.
  let sameOriginAsConfigured = false;
  try {
    sameOriginAsConfigured = Boolean(configuredUrl) && validatedUrl.origin === new URL(configuredUrl).origin;
  } catch {
    sameOriginAsConfigured = false;
  }
  if (authType === 'BASIC' && username && sameOriginAsConfigured) {
    const token = Buffer.from(`${username}:${password}`).toString('base64');
    headers.Authorization = `Basic ${token}`;
  }

  const startedAt = Date.now();
  try {
    const resp = await fetch(`${validatedUrl.toString().replace(/\/+$/, '')}/system/versions`, {
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      return {
        ok: false,
        configured: true,
        status: resp.status,
        latency_ms: latencyMs,
        message: `PI Web API respondeu HTTP ${resp.status}`,
      };
    }
    const payload = await resp.json().catch(() => ({}));
    return {
      ok: true,
      configured: true,
      status: resp.status,
      latency_ms: latencyMs,
      versions: payload,
      message: 'Conexão com PI Web API validada com sucesso.',
    };
  } catch (err: unknown) {
    return {
      ok: false,
      configured: true,
      latency_ms: Date.now() - startedAt,
      message: err instanceof Error ? err.message : 'Falha ao conectar no PI Web API',
    };
  }
}
