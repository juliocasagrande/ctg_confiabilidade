import { z } from 'zod';
import { connectLakehouseTransaction, queryEngineeringSql, queryLakehouseRows, usesEngineeringSql, type LakehouseTransactionClient } from '../db/engineeringSql';
import { pgPool } from '../db/postgres';
import { isSafeIdentifier, isSafeTagId } from '../utils/security';

const SafeIdSchema = z
  .string()
  .min(2)
  .max(50)
  .refine(isSafeIdentifier, 'ID inválido: use apenas letras, números, _, . ou -');

const SafeTagIdSchema = z
  .string()
  .min(2)
  .max(100)
  .refine(isSafeTagId, 'tag_id contém caracteres inválidos');

export const AggregationModeSchema = z.enum([
  'AVG',
  'MAX',
  'MIN',
  'SUM',
  'STDDEV',
  'LAST',
  'RAW',
]);

export const TagUpdateSchema = z.object({
  description: z.string().optional(),
  source_system: z.string().min(1).optional(),
  source_node_id: z.string().min(1).optional(),
  sampling_interval_ms: z.coerce.number().int().positive().optional(),
  deadband_value: z.coerce.number().nonnegative().optional(),
  aggregation_mode: AggregationModeSchema.optional(),
  lower_limit: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  upper_limit: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  alarm_low: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  alarm_high: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  digital_zero_label: z.string().optional(),
  digital_one_label: z.string().optional(),
  state_mapping: z.record(z.string(), z.string()).nullable().optional(),
  enabled: z.boolean().optional(),
  engineering_unit: z.string().max(30).optional(),
  finops_tier: z.string().max(30).optional(),
  ingestion_policy: z.string().max(30).optional(),
  pi_compressing: z.boolean().optional(),
  pi_archiving: z.boolean().optional(),
  pi_scan: z.boolean().optional(),
});

export const CreateTargetLevelSchema = z.enum([
  'ROOT',
  'ABOVE_ROOT',
  'ENTERPRISE',
  'PLANT',
  'UNIT',
  'EQUIPMENT',
]);

export const CreateEnterpriseSchema = z.object({
  enterprise_id: SafeIdSchema,
  name: z.string().min(2).max(100),
  parent_enterprise_id: z.string().nullable().optional(),
  target_level: CreateTargetLevelSchema.optional(),
  target_id: z.string().optional(),
  wrap_existing_roots: z.boolean().optional(),
});

export const CreatePlantSchema = z.object({
  plant_id: SafeIdSchema,
  enterprise_id: z.string().min(1).optional(),
  target_level: CreateTargetLevelSchema.optional(),
  target_id: z.string().optional(),
  name: z.string().min(2).max(100),
  location: z.string().max(100).optional(),
});

export const CreateEquipmentSchema = z.object({
  equipment_id: SafeIdSchema,
  unit_id: z.string().min(1).optional(),
  target_level: CreateTargetLevelSchema.optional(),
  target_id: z.string().optional(),
  name: z.string().min(2).max(100),
  equipment_type: z.enum([
    'GENERATOR',
    'TURBINE',
    'PANEL',
    'TRANSFORMER',
    'BEARING',
    'WIND_TURBINE',
    'SUBSTATION',
    'SPILLWAY',
    'HYDRO_STATION',
    'IT_SERVER',
    'NETWORK_LINK',
    'OTHER',
  ]),
  parent_equipment_id: z.string().nullable().optional(),
});

export const CreateUnitSchema = z.object({
  unit_id: SafeIdSchema,
  plant_id: z.string().min(1).optional(),
  target_level: CreateTargetLevelSchema.optional(),
  target_id: z.string().optional(),
  name: z.string().min(2).max(100),
  nominal_power_mw: z.coerce.number().positive().default(100),
});

export const NodeLevelSchema = z.enum(['ENTERPRISE', 'PLANT', 'UNIT', 'EQUIPMENT']);

export const UpdateNodeSchema = z.object({
  level: NodeLevelSchema,
  id: z.string().min(1),
  name: z.string().min(1).max(100),
  location: z.string().max(100).nullable().optional(),
  nominal_power_mw: z.coerce.number().positive().optional(),
  equipment_type: z
    .enum([
      'GENERATOR',
      'TURBINE',
      'PANEL',
      'TRANSFORMER',
      'BEARING',
      'WIND_TURBINE',
      'SUBSTATION',
      'SPILLWAY',
      'HYDRO_STATION',
      'IT_SERVER',
      'NETWORK_LINK',
      'OTHER',
    ])
    .optional(),
});

export const MoveNodeSchema = z.object({
  source_level: z.enum(['PLANT', 'UNIT', 'EQUIPMENT']),
  source_id: z.string().min(1),
  target_level: NodeLevelSchema,
  target_id: z.string().min(1),
});

export const MoveTagSchema = z.object({
  target_level: NodeLevelSchema,
  target_id: z.string().min(1),
});

export const CreateTagSchema = z.object({
  tag_id: SafeTagIdSchema,
  equipment_id: z.string().min(1).optional(),
  target_level: CreateTargetLevelSchema.optional(),
  target_id: z.string().optional(),
  source_system: z.enum([
    'PI_WEB_API',
    'PI_AF_SDK',
    'PI_RDBMS',
    'PI_PE_CALC',
    'OPC_CLASSIC',
    'MODBUS_TCP',
    'MODBUS_RTU',
    'SYNTHETIC_SIM',
    'MDM',
  ]),
  source_node_id: z.string().min(1).max(255),
  description: z.string().min(1),
  tag_type: z.enum(['ANALOG', 'DIGITAL']),
  engineering_unit: z.string().max(30).default(''),
  sampling_interval_ms: z.coerce.number().int().positive().default(1000),
  deadband_value: z.coerce.number().nonnegative().default(0),
  aggregation_mode: AggregationModeSchema.default('AVG'),
  lower_limit: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  upper_limit: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  alarm_low: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  alarm_high: z.union([z.coerce.number(), z.literal(''), z.null()]).optional(),
  digital_zero_label: z.string().default('DESLIGADO/ABERTO'),
  digital_one_label: z.string().default('LIGADO/FECHADO'),
  enabled: z.boolean().default(true),
});

export type TagUpdateInput = z.infer<typeof TagUpdateSchema>;

function normalizeNullableNumber(val: number | '' | null | undefined): number | null | undefined {
  if (val === '' || val === null) return null;
  return val;
}

export async function ensureCatalogSchema() {
  if (usesEngineeringSql()) return;

  await pgPool.query(`
    ALTER TABLE enterprise
    ADD COLUMN IF NOT EXISTS parent_enterprise_id VARCHAR(50) REFERENCES enterprise(enterprise_id);

    ALTER TABLE tag_catalog
      ADD COLUMN IF NOT EXISTS aggregation_mode VARCHAR(20) NOT NULL DEFAULT 'AVG',
      ADD COLUMN IF NOT EXISTS finops_tier VARCHAR(30) NOT NULL DEFAULT 'TIER_2_OPERATIONAL',
      ADD COLUMN IF NOT EXISTS ingestion_policy VARCHAR(30) NOT NULL DEFAULT 'POLL_OPERATIONAL',
      ADD COLUMN IF NOT EXISTS pi_pointsource VARCHAR(50),
      ADD COLUMN IF NOT EXISTS pi_pointtype VARCHAR(20),
      ADD COLUMN IF NOT EXISTS pi_compdev NUMERIC(15, 6),
      ADD COLUMN IF NOT EXISTS pi_excdev NUMERIC(15, 6),
      ADD COLUMN IF NOT EXISTS pi_excmax_sec INTEGER,
      ADD COLUMN IF NOT EXISTS pi_compressing BOOLEAN DEFAULT true,
      ADD COLUMN IF NOT EXISTS pi_archiving BOOLEAN DEFAULT true,
      ADD COLUMN IF NOT EXISTS pi_scan BOOLEAN DEFAULT true,
      ADD COLUMN IF NOT EXISTS estimated_monthly_events BIGINT DEFAULT 0,
      ADD COLUMN IF NOT EXISTS exclusion_reason TEXT,
      ADD COLUMN IF NOT EXISTS state_mapping JSONB DEFAULT NULL;

    CREATE INDEX IF NOT EXISTS idx_tag_catalog_equipment ON tag_catalog(equipment_id);
    CREATE INDEX IF NOT EXISTS idx_tag_catalog_finops_tier ON tag_catalog(finops_tier, enabled);
    -- Obs.: telemetry_latest(updated_at) propositalmente SEM índice: a tabela é pequena (~4.4k linhas)
    -- e muito atualizada; um índice em updated_at impediria HOT updates (mais WAL/bloat).
    -- fillfactor < 100 reserva espaço na página para HOT updates do último valor conhecido.
    ALTER TABLE telemetry_latest SET (fillfactor = 80, autovacuum_vacuum_scale_factor = 0.05);
    -- Timeline de auditoria do diagnóstico de pontos (WHERE tag_id = $1 ORDER BY changed_at DESC)
    CREATE INDEX IF NOT EXISTS idx_tag_config_audit_tag_time ON tag_config_audit(tag_id, changed_at DESC);
    -- Hierarquia ISA-95 (joins da árvore de ativos e resolução de plantas)
    CREATE INDEX IF NOT EXISTS idx_equipment_unit ON equipment(unit_id);
    CREATE INDEX IF NOT EXISTS idx_generation_unit_plant ON generation_unit(plant_id);
    CREATE INDEX IF NOT EXISTS idx_plant_enterprise ON plant(enterprise_id);
  `);
}

const CATALOG_CACHE_TTL_MS = Math.max(0, Number(process.env.CATALOG_CACHE_TTL_MS || 60000));
let assetTreeCache: { at: number; rows: unknown[] } | null = null;
let assetTreeInFlight: Promise<unknown[]> | null = null;
let tagListCache: { at: number; rows: unknown[] } | null = null;
let tagListInFlight: Promise<unknown[]> | null = null;

export function invalidateCatalogCache() {
  assetTreeCache = null;
  tagListCache = null;
}

type AssetTreeRecord = Record<string, unknown> & {
  equipment_id: string;
  parent_equipment_id: string | null;
  enterprise_id: string | null;
  has_enabled_tag: boolean;
};

async function readEngineeringAssetTree() {
  const rows = await queryEngineeringSql<AssetTreeRecord>(`
    SELECT e.ENTERPRISE_ID AS enterprise_id, e.NAME AS enterprise_name,
           e.PARENT_ENTERPRISE_ID AS parent_enterprise_id, p.PLANT_ID AS plant_id, p.NAME AS plant_name,
           p.LOCATION AS location, u.UNIT_ID AS unit_id, u.NAME AS unit_name, u.STATUS AS unit_status,
           CONVERT(nvarchar(20), u.NOMINAL_POWER_MW) AS nominal_power_mw,
           eq.EQUIPMENT_ID AS equipment_id, eq.NAME AS equipment_name,
           eq.EQUIPMENT_TYPE AS equipment_type, eq.PARENT_EQUIPMENT_ID AS parent_equipment_id,
           CONVERT(bit, CASE WHEN EXISTS (
             SELECT 1 FROM dbo.ENG_LAKEHOUSE_TAGS t WHERE t.EQUIPMENT_ID = eq.EQUIPMENT_ID AND t.ENABLED = 1
           ) THEN 1 ELSE 0 END) AS has_enabled_tag
    FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS eq
    LEFT JOIN dbo.ENG_LAKEHOUSE_UNIDADES u ON u.UNIT_ID = eq.UNIT_ID
    LEFT JOIN dbo.ENG_LAKEHOUSE_USINAS p ON p.PLANT_ID = u.PLANT_ID
    LEFT JOIN dbo.ENG_LAKEHOUSE_EMPRESAS e ON e.ENTERPRISE_ID = p.ENTERPRISE_ID
    ORDER BY e.NAME, p.NAME, u.NAME, eq.NAME
  `, {});
  const parents = new Map(rows.map(row => [row.equipment_id, row.parent_equipment_id]));
  const active = new Set<string>();
  for (const row of rows) {
    if (!row.has_enabled_tag) continue;
    let id: string | null | undefined = row.equipment_id;
    while (id && !active.has(id)) {
      active.add(id);
      id = parents.get(id);
    }
  }
  return rows.filter(row => row.enterprise_id !== null && active.has(row.equipment_id))
    .map(({ has_enabled_tag, ...row }) => row);
}

export async function getAssetTree() {
  if (assetTreeCache && Date.now() - assetTreeCache.at < CATALOG_CACHE_TTL_MS) {
    return assetTreeCache.rows;
  }
  if (!assetTreeInFlight) {
    const query = `
      WITH RECURSIVE active_eq AS (
        SELECT eq.equipment_id, eq.parent_equipment_id
        FROM equipment eq
        WHERE EXISTS (
          SELECT 1 FROM tag_catalog t
          WHERE t.equipment_id = eq.equipment_id AND t.enabled = true
        )
        UNION
        SELECT parent.equipment_id, parent.parent_equipment_id
        FROM equipment parent
        JOIN active_eq child ON child.parent_equipment_id = parent.equipment_id
      )
      SELECT
        e.enterprise_id, e.name AS enterprise_name, e.parent_enterprise_id,
        p.plant_id, p.name AS plant_name, p.location,
        u.unit_id, u.name AS unit_name, u.nominal_power_mw, u.status AS unit_status,
        eq.equipment_id, eq.name AS equipment_name, eq.equipment_type, eq.parent_equipment_id
      FROM enterprise e
      JOIN plant p ON p.enterprise_id = e.enterprise_id
      JOIN generation_unit u ON u.plant_id = p.plant_id
      JOIN equipment eq ON eq.unit_id = u.unit_id
      WHERE eq.equipment_id IN (SELECT equipment_id FROM active_eq)
      ORDER BY e.name, p.name, u.name, eq.name;
    `;
    const rowsPromise = usesEngineeringSql()
      ? readEngineeringAssetTree()
      : pgPool.query(query).then(result => result.rows);
    assetTreeInFlight = rowsPromise
      .then((rows) => {
        assetTreeCache = { at: Date.now(), rows };
        return rows;
      })
      .finally(() => {
        assetTreeInFlight = null;
      });
  }
  return assetTreeInFlight;
}

type CreateTargetLevel = z.infer<typeof CreateTargetLevelSchema>;

async function ensureRootEnterprise(
  client: LakehouseTransactionClient,
  fallbackId = 'ROOT_ORG',
  fallbackName = 'Organização Raiz',
  wrapExistingRoots = false
): Promise<string> {
  if (!wrapExistingRoots) {
    const existing = await client.query(
      'SELECT enterprise_id FROM enterprise WHERE parent_enterprise_id IS NULL ORDER BY created_at LIMIT 1', [],
      `SELECT TOP 1 enterprise_id
      FROM dbo.ENG_LAKEHOUSE_EMPRESAS
      WHERE parent_enterprise_id IS NULL
      ORDER BY CASE WHEN created_at IS NULL THEN 1 ELSE 0 END, created_at`
    );
    if (existing.rows.length > 0) return existing.rows[0].enterprise_id;
  }

  await client.query(
    `INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id)
     VALUES ($1, $2, NULL)
     ON CONFLICT (enterprise_id) DO NOTHING`,
    [fallbackId, fallbackName],
    `MERGE dbo.ENG_LAKEHOUSE_EMPRESAS WITH (HOLDLOCK) AS target
    USING (VALUES (@p1, @p2, NULL)) AS source (enterprise_id, name, parent_enterprise_id)
    ON target.enterprise_id = source.enterprise_id COLLATE Latin1_General_100_BIN2
    WHEN NOT MATCHED THEN INSERT (enterprise_id, name, parent_enterprise_id) VALUES (source.enterprise_id, source.name, source.parent_enterprise_id);`
  );
  if (wrapExistingRoots) {
    await client.query(
      `UPDATE enterprise SET parent_enterprise_id = $1
       WHERE parent_enterprise_id IS NULL AND enterprise_id <> $1`,
      [fallbackId],
      `UPDATE dbo.ENG_LAKEHOUSE_EMPRESAS SET parent_enterprise_id = @p1 WHERE parent_enterprise_id IS NULL AND enterprise_id <> @p1`
    );
  }
  return fallbackId;
}

async function ensurePlantForEnterprise(
  client: LakehouseTransactionClient,
  enterpriseId: string
): Promise<string> {
  const existing = await client.query(
    'SELECT plant_id FROM plant WHERE enterprise_id = $1 ORDER BY name LIMIT 1',
    [enterpriseId],
    `SELECT TOP 1 plant_id FROM dbo.ENG_LAKEHOUSE_USINAS WHERE enterprise_id = @p1 ORDER BY CASE WHEN name IS NULL THEN 1 ELSE 0 END, name`
  );
  if (existing.rows.length > 0) return existing.rows[0].plant_id;

  const plantId = `${enterpriseId}_PLANTA_01`.slice(0, 50);
  await client.query(
    `INSERT INTO plant (plant_id, enterprise_id, name)
     VALUES ($1, $2, 'Planta Principal')
     ON CONFLICT (plant_id) DO NOTHING`,
    [plantId, enterpriseId],
    `MERGE dbo.ENG_LAKEHOUSE_USINAS WITH (HOLDLOCK) AS target
    USING (VALUES (@p1, @p2, 'Planta Principal')) AS source (plant_id, enterprise_id, name)
    ON target.plant_id = source.plant_id COLLATE Latin1_General_100_BIN2
    WHEN NOT MATCHED THEN INSERT (plant_id, enterprise_id, name) VALUES (source.plant_id, source.enterprise_id, source.name);`
  );
  return plantId;
}

async function resolveEnterpriseForTarget(
  client: LakehouseTransactionClient,
  targetLevel: CreateTargetLevel,
  targetId?: string,
  fallbackId?: string,
  fallbackName?: string
): Promise<string> {
  if (targetLevel === 'ROOT') {
    return ensureRootEnterprise(client, fallbackId, fallbackName, false);
  }
  if (targetLevel === 'ABOVE_ROOT') {
    return ensureRootEnterprise(client, fallbackId, fallbackName, true);
  }
  if (targetLevel === 'ENTERPRISE' && targetId) {
    return targetId;
  }
  if (targetLevel === 'PLANT' && targetId) {
    const res = await client.query('SELECT enterprise_id FROM plant WHERE plant_id = $1', [targetId],
      `SELECT enterprise_id FROM dbo.ENG_LAKEHOUSE_USINAS WHERE plant_id = @p1`);
    if (res.rows[0]?.enterprise_id) return res.rows[0].enterprise_id;
  }
  if (targetLevel === 'UNIT' && targetId) {
    const res = await client.query(
      `SELECT p.enterprise_id FROM generation_unit u
       JOIN plant p ON p.plant_id = u.plant_id WHERE u.unit_id = $1`,
      [targetId],
      `SELECT p.enterprise_id FROM dbo.ENG_LAKEHOUSE_UNIDADES AS u JOIN dbo.ENG_LAKEHOUSE_USINAS AS p ON p.plant_id = u.plant_id WHERE u.unit_id = @p1`
    );
    if (res.rows[0]?.enterprise_id) return res.rows[0].enterprise_id;
  }
  if (targetLevel === 'EQUIPMENT' && targetId) {
    const res = await client.query(
      `SELECT p.enterprise_id FROM equipment eq
       JOIN generation_unit u ON u.unit_id = eq.unit_id
       JOIN plant p ON p.plant_id = u.plant_id WHERE eq.equipment_id = $1`,
      [targetId],
      `SELECT p.enterprise_id
      FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS AS eq
      JOIN dbo.ENG_LAKEHOUSE_UNIDADES AS u ON u.unit_id = eq.unit_id
      JOIN dbo.ENG_LAKEHOUSE_USINAS AS p ON p.plant_id = u.plant_id
      WHERE eq.equipment_id = @p1`
    );
    if (res.rows[0]?.enterprise_id) return res.rows[0].enterprise_id;
  }
  return ensureRootEnterprise(client);
}

async function resolvePlantForTarget(
  client: LakehouseTransactionClient,
  targetLevel: CreateTargetLevel,
  targetId?: string,
  fallbackRootId?: string,
  fallbackRootName?: string
): Promise<string> {
  if (targetLevel === 'PLANT' && targetId) return targetId;
  if (targetLevel === 'UNIT' && targetId) {
    const res = await client.query('SELECT plant_id FROM generation_unit WHERE unit_id = $1', [targetId],
      `SELECT plant_id FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE unit_id = @p1`);
    if (res.rows[0]?.plant_id) return res.rows[0].plant_id;
  }
  if (targetLevel === 'EQUIPMENT' && targetId) {
    const res = await client.query(
      `SELECT u.plant_id FROM equipment eq
       JOIN generation_unit u ON u.unit_id = eq.unit_id WHERE eq.equipment_id = $1`,
      [targetId],
      `SELECT u.plant_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS AS eq JOIN dbo.ENG_LAKEHOUSE_UNIDADES AS u ON u.unit_id = eq.unit_id WHERE eq.equipment_id = @p1`
    );
    if (res.rows[0]?.plant_id) return res.rows[0].plant_id;
  }
  const enterpriseId = await resolveEnterpriseForTarget(
    client,
    targetLevel,
    targetId,
    fallbackRootId,
    fallbackRootName
  );
  return ensurePlantForEnterprise(client, enterpriseId);
}

async function resolveUnitForTarget(
  client: LakehouseTransactionClient,
  targetLevel: CreateTargetLevel,
  targetId?: string
): Promise<string> {
  if (targetLevel === 'UNIT' && targetId) return targetId;
  if (targetLevel === 'EQUIPMENT' && targetId) {
    const res = await client.query('SELECT unit_id FROM equipment WHERE equipment_id = $1', [targetId],
      `SELECT unit_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE equipment_id = @p1`);
    if (res.rows[0]?.unit_id) return res.rows[0].unit_id;
  }
  const plantId = await resolvePlantForTarget(client, targetLevel, targetId);
  return ensureUnitForPlant(client, plantId);
}

export async function createEnterprise(input: z.infer<typeof CreateEnterpriseSchema>) {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    let parentId: string | null = input.parent_enterprise_id ?? null;
    if (!parentId && input.target_level === 'ENTERPRISE' && input.target_id) {
      parentId = input.target_id;
    } else if (!parentId && input.target_level && input.target_level !== 'ROOT' && input.target_level !== 'ABOVE_ROOT' && input.target_id) {
      parentId = await resolveEnterpriseForTarget(client, input.target_level, input.target_id);
    }

    const res = await client.query(
      `INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [input.enterprise_id, input.name, parentId],
      `INSERT INTO dbo.ENG_LAKEHOUSE_EMPRESAS (enterprise_id, name, parent_enterprise_id) OUTPUT inserted.* VALUES (@p1, @p2, @p3)`
    );

    if (input.wrap_existing_roots || input.target_level === 'ABOVE_ROOT') {
      await client.query(
        `UPDATE enterprise SET parent_enterprise_id = $1
         WHERE parent_enterprise_id IS NULL AND enterprise_id <> $1`,
        [input.enterprise_id],
        `UPDATE dbo.ENG_LAKEHOUSE_EMPRESAS SET parent_enterprise_id = @p1 WHERE parent_enterprise_id IS NULL AND enterprise_id <> @p1`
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

export async function createPlant(input: z.infer<typeof CreatePlantSchema>) {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    let enterpriseId = input.enterprise_id;
    if (!enterpriseId) {
      const targetLevel = input.target_level ?? 'ROOT';
      enterpriseId = await resolveEnterpriseForTarget(
        client,
        targetLevel,
        input.target_id,
        `ENT_${input.plant_id}`.slice(0, 50),
        input.name
      );
    }

    const plantRes = await client.query(
      `INSERT INTO plant (plant_id, enterprise_id, name, location)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.plant_id, enterpriseId, input.name, input.location ?? null],
      `INSERT INTO dbo.ENG_LAKEHOUSE_USINAS (plant_id, enterprise_id, name, location) OUTPUT inserted.* VALUES (@p1, @p2, @p3, @p4)`
    );

    const defaultUnitId = `${input.plant_id}_UG01`.slice(0, 50);
    await client.query(
      `INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw)
       VALUES ($1, $2, $3, 100.0)
       ON CONFLICT (unit_id) DO NOTHING`,
      [defaultUnitId, input.plant_id, 'Unidade Geradora 01'],
      `MERGE dbo.ENG_LAKEHOUSE_UNIDADES WITH (HOLDLOCK) AS target
      USING (VALUES (@p1, @p2, @p3, 100.0)) AS source (unit_id, plant_id, name, nominal_power_mw)
      ON target.unit_id = source.unit_id COLLATE Latin1_General_100_BIN2
      WHEN NOT MATCHED THEN INSERT (unit_id, plant_id, name, nominal_power_mw) VALUES (source.unit_id, source.plant_id, source.name, source.nominal_power_mw);`
    );

    await client.query('COMMIT');
    invalidateCatalogCache();
    return plantRes.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function createEquipment(input: z.infer<typeof CreateEquipmentSchema>) {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    let unitId = input.unit_id;
    let parentEquipmentId = input.parent_equipment_id ?? null;

    if (!unitId) {
      const targetLevel = input.target_level ?? 'ROOT';
      if (targetLevel === 'EQUIPMENT' && input.target_id) {
        parentEquipmentId = input.target_id;
      }
      unitId = await resolveUnitForTarget(client, targetLevel, input.target_id);
    }

    const res = await client.query(
      `INSERT INTO equipment (equipment_id, unit_id, name, equipment_type, parent_equipment_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.equipment_id, unitId, input.name, input.equipment_type, parentEquipmentId],
      `INSERT INTO dbo.ENG_LAKEHOUSE_EQUIPAMENTOS (equipment_id, unit_id, name, equipment_type, parent_equipment_id)
      OUTPUT inserted.*
      VALUES (@p1, @p2, @p3, @p4, @p5)`
    );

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

export async function createTag(input: z.infer<typeof CreateTagSchema>, changedBy = 'WEB_USER') {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    let equipmentId = input.equipment_id;
    if (!equipmentId) {
      const targetLevel = input.target_level ?? 'ROOT';
      if (targetLevel === 'ROOT' || targetLevel === 'ABOVE_ROOT') {
        const entId = await ensureRootEnterprise(
          client,
          'ROOT_ORG',
          'Organização Raiz',
          targetLevel === 'ABOVE_ROOT'
        );
        equipmentId = await ensureEquipmentForTarget(client, 'ENTERPRISE', entId);
      } else if (input.target_id) {
        equipmentId = await ensureEquipmentForTarget(client, targetLevel, input.target_id);
      } else {
        const entId = await ensureRootEnterprise(client);
        equipmentId = await ensureEquipmentForTarget(client, 'ENTERPRISE', entId);
      }
    }

    const res = await client.query(
      `INSERT INTO tag_catalog (
        tag_id, equipment_id, source_system, source_node_id, description, tag_type,
        engineering_unit, enabled, sampling_interval_ms, deadband_value, aggregation_mode,
        lower_limit, upper_limit, alarm_low, alarm_high,
        digital_zero_label, digital_one_label
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11,
        $12, $13, $14, $15,
        $16, $17
      ) RETURNING *`,
      [
        input.tag_id,
        equipmentId,
        input.source_system,
        input.source_node_id,
        input.description,
        input.tag_type,
        input.engineering_unit || (input.tag_type === 'DIGITAL' ? 'BOOL' : ''),
        input.enabled,
        input.sampling_interval_ms,
        input.deadband_value,
        input.aggregation_mode || 'AVG',
        normalizeNullableNumber(input.lower_limit) ?? null,
        normalizeNullableNumber(input.upper_limit) ?? null,
        normalizeNullableNumber(input.alarm_low) ?? null,
        normalizeNullableNumber(input.alarm_high) ?? null,
        input.digital_zero_label,
        input.digital_one_label,
      ],
      `INSERT INTO dbo.ENG_LAKEHOUSE_TAGS (tag_id, equipment_id, source_system, source_node_id, description, tag_type, engineering_unit, enabled, sampling_interval_ms, deadband_value, aggregation_mode, lower_limit, upper_limit, alarm_low, alarm_high, digital_zero_label, digital_one_label)
      OUTPUT inserted.*
      VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7, @p8, @p9, @p10, @p11, @p12, @p13, @p14, @p15, @p16, @p17)`
    );

    await client.query(
      'INSERT INTO tag_config_audit (tag_id, previous_config, new_config, changed_by) VALUES ($1, $2, $3, $4)',
      [input.tag_id, '{}', JSON.stringify(res.rows[0]), changedBy],
      `INSERT INTO dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA (tag_id, previous_config, new_config, changed_by) VALUES (@p1, @p2, @p3, @p4)`
    );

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

export async function listTags(equipmentId?: string) {
  if (!equipmentId && tagListCache && Date.now() - tagListCache.at < CATALOG_CACHE_TTL_MS) {
    return tagListCache.rows;
  }

  const runQuery = async () => {
    if (usesEngineeringSql()) {
      const rows = await queryEngineeringSql<{ state_mapping: string | null }>(`
        SELECT t.TAG_ID AS tag_id, t.EQUIPMENT_ID AS equipment_id, t.SOURCE_SYSTEM AS source_system,
               t.SOURCE_NODE_ID AS source_node_id, t.DESCRIPTION AS description, t.TAG_TYPE AS tag_type,
               t.ENGINEERING_UNIT AS engineering_unit, t.SAMPLING_INTERVAL_MS AS sampling_interval_ms,
               t.PUBLISHING_INTERVAL_MS AS publishing_interval_ms, t.DEADBAND_VALUE AS deadband_value,
               COALESCE(t.AGGREGATION_MODE, 'AVG') AS aggregation_mode, t.LOWER_LIMIT AS lower_limit,
               t.UPPER_LIMIT AS upper_limit, t.ALARM_LOW AS alarm_low, t.ALARM_HIGH AS alarm_high,
               t.DIGITAL_ZERO_LABEL AS digital_zero_label, t.DIGITAL_ONE_LABEL AS digital_one_label,
               t.STATE_MAPPING AS state_mapping, t.ENABLED AS enabled, t.CONFIG_VERSION AS config_version,
               t.UPDATED_AT AS updated_at, t.FINOPS_TIER AS finops_tier, t.INGESTION_POLICY AS ingestion_policy,
               t.PI_POINTSOURCE AS pi_pointsource, t.PI_SCAN AS pi_scan, t.PI_ARCHIVING AS pi_archiving,
               t.PI_COMPRESSING AS pi_compressing, t.PI_EXCMAX_SEC AS pi_excmax_sec,
               t.EXCLUSION_REASON AS exclusion_reason, CONVERT(nvarchar(32), l.VALUE) AS latest_value,
               l.EVENT_TIME_UTC AS latest_timestamp, l.QUALITY_CODE AS quality_code
        FROM dbo.ENG_LAKEHOUSE_TAGS t
        LEFT JOIN dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA l ON l.TAG_ID = t.TAG_ID
        WHERE t.ENABLED = 1 AND (@equipmentId IS NULL OR t.EQUIPMENT_ID = @equipmentId)
        ORDER BY t.TAG_ID;
      `, { equipmentId: equipmentId || null });
      return rows.map(row => ({
        ...row,
        state_mapping: row.state_mapping === null ? null : JSON.parse(row.state_mapping)
      }));
    }
    let query = `
      SELECT
        t.tag_id, t.equipment_id, t.source_system, t.source_node_id,
        t.description, t.tag_type, t.engineering_unit,
        t.sampling_interval_ms, t.publishing_interval_ms, t.deadband_value,
        COALESCE(t.aggregation_mode, 'AVG') AS aggregation_mode,
        t.lower_limit, t.upper_limit, t.alarm_low, t.alarm_high,
        t.digital_zero_label, t.digital_one_label, t.state_mapping,
        t.enabled, t.config_version, t.updated_at,
        t.finops_tier, t.ingestion_policy, t.pi_pointsource,
        t.pi_scan, t.pi_archiving, t.pi_compressing, t.pi_excmax_sec, t.exclusion_reason,
        l.value AS latest_value, l.event_time_utc AS latest_timestamp, l.quality_code
      FROM tag_catalog t
      LEFT JOIN telemetry_latest l ON l.tag_id = t.tag_id
      WHERE t.enabled = true
    `;
    const params: unknown[] = [];
    if (equipmentId) {
      query += ` AND t.equipment_id = $1`;
      params.push(equipmentId);
    }
    query += ` ORDER BY t.tag_id;`;

    const result = await pgPool.query(query, params);
    return result.rows;
  };

  if (equipmentId) {
    return runQuery();
  }
  if (!tagListInFlight) {
    tagListInFlight = runQuery()
      .then((rows) => {
        tagListCache = { at: Date.now(), rows };
        return rows;
      })
      .finally(() => {
        tagListInFlight = null;
      });
  }
  return tagListInFlight;
}

export async function updateTagConfig(tagId: string, payload: TagUpdateInput, changedBy = 'WEB_USER') {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    const currentRes = await client.query(
      'SELECT * FROM tag_catalog WHERE tag_id = $1 FOR UPDATE',
      [tagId],
      `SELECT * FROM dbo.ENG_LAKEHOUSE_TAGS WITH (UPDLOCK, HOLDLOCK) WHERE tag_id = @p1`
    );
    if (currentRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return null;
    }
    const oldConfig = currentRes.rows[0];

    const updateQuery = `
      UPDATE tag_catalog SET
        description = COALESCE($1, description),
        source_system = COALESCE($2, source_system),
        source_node_id = COALESCE($3, source_node_id),
        sampling_interval_ms = COALESCE($4, sampling_interval_ms),
        deadband_value = COALESCE($5, deadband_value),
        aggregation_mode = COALESCE($6, aggregation_mode, 'AVG'),
        lower_limit = COALESCE($7, lower_limit),
        upper_limit = COALESCE($8, upper_limit),
        alarm_low = COALESCE($9, alarm_low),
        alarm_high = COALESCE($10, alarm_high),
        digital_zero_label = COALESCE($11, digital_zero_label),
        digital_one_label = COALESCE($12, digital_one_label),
        enabled = COALESCE($13, enabled),
        engineering_unit = COALESCE($15, engineering_unit),
        finops_tier = COALESCE($16, finops_tier),
        ingestion_policy = COALESCE($17, ingestion_policy),
        pi_compressing = COALESCE($18, pi_compressing),
        pi_archiving = COALESCE($19, pi_archiving),
        pi_scan = COALESCE($20, pi_scan),
        state_mapping = CASE WHEN $21::boolean THEN $22::jsonb ELSE state_mapping END,
        config_version = config_version + 1,
        updated_at = CURRENT_TIMESTAMP
      WHERE tag_id = $14
      RETURNING *;
    `;

    const hasStateMapping = payload.state_mapping !== undefined;
    const serializedStateMapping =
      payload.state_mapping && Object.keys(payload.state_mapping).length > 0
        ? JSON.stringify(payload.state_mapping)
        : null;

    const updateRes = await client.query(updateQuery, [
      payload.description ?? null,
      payload.source_system ?? null,
      payload.source_node_id ?? null,
      payload.sampling_interval_ms ?? null,
      payload.deadband_value ?? null,
      payload.aggregation_mode ?? null,
      normalizeNullableNumber(payload.lower_limit) ?? null,
      normalizeNullableNumber(payload.upper_limit) ?? null,
      normalizeNullableNumber(payload.alarm_low) ?? null,
      normalizeNullableNumber(payload.alarm_high) ?? null,
      payload.digital_zero_label ?? null,
      payload.digital_one_label ?? null,
      payload.enabled ?? null,
      tagId,
      payload.engineering_unit ?? null,
      payload.finops_tier ?? null,
      payload.ingestion_policy ?? null,
      payload.pi_compressing ?? null,
      payload.pi_archiving ?? null,
      payload.pi_scan ?? null,
      hasStateMapping,
      serializedStateMapping,
    ],
      `UPDATE dbo.ENG_LAKEHOUSE_TAGS SET
      description = COALESCE(@p1, description),
      source_system = COALESCE(@p2, source_system),
      source_node_id = COALESCE(@p3, source_node_id),
      sampling_interval_ms = COALESCE(@p4, sampling_interval_ms),
      deadband_value = COALESCE(@p5, deadband_value),
      aggregation_mode = COALESCE(@p6, aggregation_mode, 'AVG'),
      lower_limit = COALESCE(@p7, lower_limit),
      upper_limit = COALESCE(@p8, upper_limit),
      alarm_low = COALESCE(@p9, alarm_low),
      alarm_high = COALESCE(@p10, alarm_high),
      digital_zero_label = COALESCE(@p11, digital_zero_label),
      digital_one_label = COALESCE(@p12, digital_one_label),
      enabled = COALESCE(@p13, enabled),
      engineering_unit = COALESCE(@p15, engineering_unit),
      finops_tier = COALESCE(@p16, finops_tier),
      ingestion_policy = COALESCE(@p17, ingestion_policy),
      pi_compressing = COALESCE(@p18, pi_compressing),
      pi_archiving = COALESCE(@p19, pi_archiving),
      pi_scan = COALESCE(@p20, pi_scan),
      state_mapping = CASE WHEN @p21 = 1 THEN @p22 ELSE state_mapping END,
      config_version = config_version + 1,
      updated_at = SYSUTCDATETIME()
      OUTPUT inserted.*
      WHERE tag_id = @p14;`);

    await client.query(
      'INSERT INTO tag_config_audit (tag_id, previous_config, new_config, changed_by) VALUES ($1, $2, $3, $4)',
      [tagId, JSON.stringify(oldConfig), JSON.stringify(updateRes.rows[0]), changedBy],
      `INSERT INTO dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA (tag_id, previous_config, new_config, changed_by) VALUES (@p1, @p2, @p3, @p4)`
    );

    await client.query('COMMIT');
    invalidateCatalogCache();
    return updateRes.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

type NodeLevel = z.infer<typeof NodeLevelSchema>;

async function ensureUnitForPlant(client: LakehouseTransactionClient, plantId: string): Promise<string> {
  const existing = await client.query(
    'SELECT unit_id FROM generation_unit WHERE plant_id = $1 ORDER BY name LIMIT 1',
    [plantId],
    `SELECT TOP 1 unit_id FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE plant_id = @p1 ORDER BY CASE WHEN name IS NULL THEN 1 ELSE 0 END, name`
  );
  if (existing.rows.length > 0) return existing.rows[0].unit_id;

  const unitId = `${plantId}_UG01`;
  await client.query(
    `INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw)
     VALUES ($1, $2, 'Unidade Geradora 01', 100.0)
     ON CONFLICT (unit_id) DO NOTHING`,
    [unitId, plantId],
    `MERGE dbo.ENG_LAKEHOUSE_UNIDADES WITH (HOLDLOCK) AS target
    USING (VALUES (@p1, @p2, 'Unidade Geradora 01', 100.0)) AS source (unit_id, plant_id, name, nominal_power_mw)
    ON target.unit_id = source.unit_id COLLATE Latin1_General_100_BIN2
    WHEN NOT MATCHED THEN INSERT (unit_id, plant_id, name, nominal_power_mw) VALUES (source.unit_id, source.plant_id, source.name, source.nominal_power_mw);`
  );
  return unitId;
}

async function ensureEquipmentForTarget(
  client: LakehouseTransactionClient,
  targetLevel: NodeLevel,
  targetId: string
): Promise<string> {
  if (targetLevel === 'EQUIPMENT') {
    const check = await client.query('SELECT equipment_id FROM equipment WHERE equipment_id = $1', [
      targetId,
    ],
      `SELECT equipment_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE equipment_id = @p1`);
    if (check.rows.length === 0) throw new Error('Equipamento de destino não encontrado');
    return targetId;
  }

  let unitId: string;
  if (targetLevel === 'UNIT') {
    unitId = targetId;
  } else if (targetLevel === 'PLANT') {
    unitId = await ensureUnitForPlant(client, targetId);
  } else {
    const plantRes = await client.query(
      'SELECT plant_id FROM plant WHERE enterprise_id = $1 ORDER BY name LIMIT 1',
      [targetId],
      `SELECT TOP 1 plant_id FROM dbo.ENG_LAKEHOUSE_USINAS WHERE enterprise_id = @p1 ORDER BY CASE WHEN name IS NULL THEN 1 ELSE 0 END, name`
    );
    if (plantRes.rows.length === 0) {
      throw new Error('Empresa de destino não possui usinas cadastradas');
    }
    unitId = await ensureUnitForPlant(client, plantRes.rows[0].plant_id);
  }

  const eqRes = await client.query(
    'SELECT equipment_id FROM equipment WHERE unit_id = $1 ORDER BY name LIMIT 1',
    [unitId],
    `SELECT TOP 1 equipment_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE unit_id = @p1 ORDER BY CASE WHEN name IS NULL THEN 1 ELSE 0 END, name`
  );
  if (eqRes.rows.length > 0) return eqRes.rows[0].equipment_id;

  const defaultEqId = `${unitId}_GERAL`;
  await client.query(
    `INSERT INTO equipment (equipment_id, unit_id, name, equipment_type)
     VALUES ($1, $2, 'Equipamento Geral', 'OTHER')
     ON CONFLICT (equipment_id) DO NOTHING`,
    [defaultEqId, unitId],
    `MERGE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WITH (HOLDLOCK) AS target
    USING (VALUES (@p1, @p2, 'Equipamento Geral', 'OTHER')) AS source (equipment_id, unit_id, name, equipment_type)
    ON target.equipment_id = source.equipment_id COLLATE Latin1_General_100_BIN2
    WHEN NOT MATCHED THEN INSERT (equipment_id, unit_id, name, equipment_type) VALUES (source.equipment_id, source.unit_id, source.name, source.equipment_type);`
  );
  return defaultEqId;
}

async function deleteEquipmentsCascade(client: LakehouseTransactionClient, equipmentIds: string[]) {
  if (equipmentIds.length === 0) return;

  const tagRows = await client.query(
    'SELECT tag_id FROM tag_catalog WHERE equipment_id = ANY($1::text[])',
    [equipmentIds],
    `SELECT tag_id FROM dbo.ENG_LAKEHOUSE_TAGS WHERE equipment_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`
  );
  const tagIds = tagRows.rows.map((r) => r.tag_id as string);

  if (tagIds.length > 0) {
    await client.query('DELETE FROM telemetry_latest WHERE tag_id = ANY($1::text[])', [tagIds],
      `DELETE FROM dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA WHERE tag_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
    await client.query('DELETE FROM tag_config_audit WHERE tag_id = ANY($1::text[])', [tagIds],
      `DELETE FROM dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA WHERE tag_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
    await client.query('DELETE FROM tag_catalog WHERE tag_id = ANY($1::text[])', [tagIds],
      `DELETE FROM dbo.ENG_LAKEHOUSE_TAGS WHERE tag_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
  }

  await client.query(
    'UPDATE equipment SET parent_equipment_id = NULL WHERE parent_equipment_id = ANY($1::text[])',
    [equipmentIds],
    `UPDATE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS SET parent_equipment_id = NULL
    WHERE parent_equipment_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2
    FROM OPENJSON(@p1))`
  );
  await client.query('DELETE FROM equipment WHERE equipment_id = ANY($1::text[])', [equipmentIds],
    `DELETE FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE equipment_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
}

export async function createUnit(input: z.infer<typeof CreateUnitSchema>) {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    let plantId = input.plant_id;
    if (!plantId) {
      const targetLevel = input.target_level ?? 'ROOT';
      plantId = await resolvePlantForTarget(
        client,
        targetLevel,
        input.target_id,
        `ENT_${input.unit_id}`.slice(0, 50),
        input.name
      );
    }

    const res = await client.query(
      `INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [input.unit_id, plantId, input.name, input.nominal_power_mw],
      `INSERT INTO dbo.ENG_LAKEHOUSE_UNIDADES (unit_id, plant_id, name, nominal_power_mw) OUTPUT inserted.* VALUES (@p1, @p2, @p3, @p4)`
    );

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

export async function updateMacroNode(input: z.infer<typeof UpdateNodeSchema>) {
  switch (input.level) {
    case 'ENTERPRISE': {
      const rows = await queryLakehouseRows(
        'UPDATE enterprise SET name = $1 WHERE enterprise_id = $2 RETURNING *',
        'UPDATE dbo.ENG_LAKEHOUSE_EMPRESAS SET NAME = @p1 OUTPUT inserted.* WHERE ENTERPRISE_ID = @p2',
        [input.name, input.id]
      );
      return rows[0] || null;
    }
    case 'PLANT': {
      const rows = await queryLakehouseRows(
        `UPDATE plant SET name = $1, location = COALESCE($2, location) WHERE plant_id = $3 RETURNING *`,
        'UPDATE dbo.ENG_LAKEHOUSE_USINAS SET NAME = @p1, LOCATION = COALESCE(@p2, LOCATION) OUTPUT inserted.* WHERE PLANT_ID = @p3',
        [input.name, input.location ?? null, input.id]
      );
      return rows[0] || null;
    }
    case 'UNIT': {
      const rows = await queryLakehouseRows(
        `UPDATE generation_unit SET name = $1, nominal_power_mw = COALESCE($2, nominal_power_mw) WHERE unit_id = $3 RETURNING *`,
        `UPDATE dbo.ENG_LAKEHOUSE_UNIDADES SET NAME = @p1, NOMINAL_POWER_MW = COALESCE(@p2, NOMINAL_POWER_MW)
         OUTPUT inserted.* WHERE UNIT_ID = @p3`,
        [input.name, input.nominal_power_mw ?? null, input.id]
      );
      return rows[0] || null;
    }
    case 'EQUIPMENT': {
      const rows = await queryLakehouseRows(
        `UPDATE equipment SET name = $1, equipment_type = COALESCE($2, equipment_type) WHERE equipment_id = $3 RETURNING *`,
        `UPDATE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS SET NAME = @p1, EQUIPMENT_TYPE = COALESCE(@p2, EQUIPMENT_TYPE)
         OUTPUT inserted.* WHERE EQUIPMENT_ID = @p3`,
        [input.name, input.equipment_type ?? null, input.id]
      );
      return rows[0] || null;
    }
  }
}

export async function moveMacroNode(input: z.infer<typeof MoveNodeSchema>) {
  if (input.source_level === input.target_level && input.source_id === input.target_id) {
    return { ok: true };
  }

  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    if (input.source_level === 'PLANT') {
      if (input.target_level !== 'ENTERPRISE') {
        throw new Error('Uma usina só pode ser movida para uma empresa');
      }
      await client.query('UPDATE plant SET enterprise_id = $1 WHERE plant_id = $2', [
        input.target_id,
        input.source_id,
      ],
        `UPDATE dbo.ENG_LAKEHOUSE_USINAS SET enterprise_id = @p1 WHERE plant_id = @p2`);
    } else if (input.source_level === 'UNIT') {
      let targetPlantId = input.target_id;
      if (input.target_level === 'ENTERPRISE') {
        const plantRes = await client.query(
          'SELECT plant_id FROM plant WHERE enterprise_id = $1 ORDER BY name LIMIT 1',
          [input.target_id],
          `SELECT TOP 1 plant_id FROM dbo.ENG_LAKEHOUSE_USINAS WHERE enterprise_id = @p1 ORDER BY CASE WHEN name IS NULL THEN 1 ELSE 0 END, name`
        );
        if (plantRes.rows.length === 0) throw new Error('Empresa de destino não possui usinas');
        targetPlantId = plantRes.rows[0].plant_id;
      } else if (input.target_level !== 'PLANT') {
        throw new Error('Unidade geradora deve ser movida para uma usina ou empresa');
      }
      await client.query('UPDATE generation_unit SET plant_id = $1 WHERE unit_id = $2', [
        targetPlantId,
        input.source_id,
      ],
        `UPDATE dbo.ENG_LAKEHOUSE_UNIDADES SET plant_id = @p1 WHERE unit_id = @p2`);
    } else if (input.source_level === 'EQUIPMENT') {
      if (input.target_level === 'EQUIPMENT') {
        const targetEq = await client.query(
          'SELECT unit_id FROM equipment WHERE equipment_id = $1',
          [input.target_id],
          `SELECT unit_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE equipment_id = @p1`
        );
        if (targetEq.rows.length === 0) throw new Error('Equipamento de destino não encontrado');
        await client.query(
          'UPDATE equipment SET parent_equipment_id = $1, unit_id = $2 WHERE equipment_id = $3',
          [input.target_id, targetEq.rows[0].unit_id, input.source_id],
          `UPDATE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS SET parent_equipment_id = @p1, unit_id = @p2 WHERE equipment_id = @p3`
        );
      } else if (input.target_level === 'UNIT') {
        await client.query(
          'UPDATE equipment SET unit_id = $1, parent_equipment_id = NULL WHERE equipment_id = $2',
          [input.target_id, input.source_id],
          `UPDATE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS SET unit_id = @p1, parent_equipment_id = NULL WHERE equipment_id = @p2`
        );
      } else {
        let plantId = input.target_id;
        if (input.target_level === 'ENTERPRISE') {
          const plantRes = await client.query(
            'SELECT plant_id FROM plant WHERE enterprise_id = $1 ORDER BY name LIMIT 1',
            [input.target_id],
            `SELECT TOP 1 plant_id FROM dbo.ENG_LAKEHOUSE_USINAS WHERE enterprise_id = @p1 ORDER BY CASE WHEN name IS NULL THEN 1 ELSE 0 END, name`
          );
          if (plantRes.rows.length === 0) throw new Error('Empresa de destino não possui usinas');
          plantId = plantRes.rows[0].plant_id;
        }
        const unitId = await ensureUnitForPlant(client, plantId);
        await client.query(
          'UPDATE equipment SET unit_id = $1, parent_equipment_id = NULL WHERE equipment_id = $2',
          [unitId, input.source_id],
          `UPDATE dbo.ENG_LAKEHOUSE_EQUIPAMENTOS SET unit_id = @p1, parent_equipment_id = NULL WHERE equipment_id = @p2`
        );
      }
    }

    await client.query('COMMIT');
    invalidateCatalogCache();
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteMacroNode(level: NodeLevel, id: string) {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    if (level === 'EQUIPMENT') {
      const childRes = await client.query(
        'SELECT equipment_id FROM equipment WHERE equipment_id = $1 OR parent_equipment_id = $1',
        [id],
        `SELECT equipment_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE equipment_id = @p1 OR parent_equipment_id = @p1`
      );
      await deleteEquipmentsCascade(
        client,
        childRes.rows.map((r) => r.equipment_id as string)
      );
    } else if (level === 'UNIT') {
      const eqRes = await client.query('SELECT equipment_id FROM equipment WHERE unit_id = $1', [
        id,
      ],
        `SELECT equipment_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE unit_id = @p1`);
      await deleteEquipmentsCascade(
        client,
        eqRes.rows.map((r) => r.equipment_id as string)
      );
      await client.query('DELETE FROM generation_unit WHERE unit_id = $1', [id],
        `DELETE FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE unit_id = @p1`);
    } else if (level === 'PLANT') {
      const unitRes = await client.query('SELECT unit_id FROM generation_unit WHERE plant_id = $1', [
        id,
      ],
        `SELECT unit_id FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE plant_id = @p1`);
      const unitIds = unitRes.rows.map((r) => r.unit_id as string);
      if (unitIds.length > 0) {
        const eqRes = await client.query(
          'SELECT equipment_id FROM equipment WHERE unit_id = ANY($1::text[])',
          [unitIds],
          `SELECT equipment_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE unit_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`
        );
        await deleteEquipmentsCascade(
          client,
          eqRes.rows.map((r) => r.equipment_id as string)
        );
        await client.query('DELETE FROM generation_unit WHERE unit_id = ANY($1::text[])', [
          unitIds,
        ],
          `DELETE FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE unit_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
      }
      await client.query('DELETE FROM plant WHERE plant_id = $1', [id],
        `DELETE FROM dbo.ENG_LAKEHOUSE_USINAS WHERE plant_id = @p1`);
    } else if (level === 'ENTERPRISE') {
      const plantRes = await client.query('SELECT plant_id FROM plant WHERE enterprise_id = $1', [
        id,
      ],
        `SELECT plant_id FROM dbo.ENG_LAKEHOUSE_USINAS WHERE enterprise_id = @p1`);
      const plantIds = plantRes.rows.map((r) => r.plant_id as string);
      if (plantIds.length > 0) {
        const unitRes = await client.query(
          'SELECT unit_id FROM generation_unit WHERE plant_id = ANY($1::text[])',
          [plantIds],
          `SELECT unit_id FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE plant_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`
        );
        const unitIds = unitRes.rows.map((r) => r.unit_id as string);
        if (unitIds.length > 0) {
          const eqRes = await client.query(
            'SELECT equipment_id FROM equipment WHERE unit_id = ANY($1::text[])',
            [unitIds],
            `SELECT equipment_id FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE unit_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`
          );
          await deleteEquipmentsCascade(
            client,
            eqRes.rows.map((r) => r.equipment_id as string)
          );
          await client.query('DELETE FROM generation_unit WHERE unit_id = ANY($1::text[])', [
            unitIds,
          ],
            `DELETE FROM dbo.ENG_LAKEHOUSE_UNIDADES WHERE unit_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
        }
        await client.query('DELETE FROM plant WHERE plant_id = ANY($1::text[])', [plantIds],
          `DELETE FROM dbo.ENG_LAKEHOUSE_USINAS WHERE plant_id IN (SELECT [value] COLLATE Latin1_General_100_BIN2 FROM OPENJSON(@p1))`);
      }
      await client.query(
        'UPDATE enterprise SET parent_enterprise_id = NULL WHERE parent_enterprise_id = $1',
        [id],
        `UPDATE dbo.ENG_LAKEHOUSE_EMPRESAS SET parent_enterprise_id = NULL WHERE parent_enterprise_id = @p1`
      );
      await client.query('DELETE FROM enterprise WHERE enterprise_id = $1', [id],
        `DELETE FROM dbo.ENG_LAKEHOUSE_EMPRESAS WHERE enterprise_id = @p1`);
    }

    await client.query('COMMIT');
    invalidateCatalogCache();
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function moveTag(tagId: string, targetLevel: NodeLevel, targetId: string, changedBy = 'WEB_USER') {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');
    const prevRes = await client.query('SELECT equipment_id FROM tag_catalog WHERE tag_id = $1 FOR UPDATE', [tagId],
      `SELECT equipment_id FROM dbo.ENG_LAKEHOUSE_TAGS WITH (UPDLOCK, HOLDLOCK) WHERE tag_id = @p1`);
    const equipmentId = await ensureEquipmentForTarget(client, targetLevel, targetId);
    const res = await client.query(
      `UPDATE tag_catalog
       SET equipment_id = $1, config_version = config_version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE tag_id = $2
       RETURNING *`,
      [equipmentId, tagId],
      `UPDATE dbo.ENG_LAKEHOUSE_TAGS SET equipment_id = @p1, config_version = config_version + 1, updated_at = SYSUTCDATETIME()
      OUTPUT inserted.*
      WHERE tag_id = @p2`
    );
    if (res.rows[0]) {
      await client.query(
        'INSERT INTO tag_config_audit (tag_id, previous_config, new_config, changed_by) VALUES ($1, $2, $3, $4)',
        [
          tagId,
          JSON.stringify({ equipment_id: prevRes.rows[0]?.equipment_id || null }),
          JSON.stringify({ equipment_id: equipmentId }),
          changedBy,
        ],
        `INSERT INTO dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA (tag_id, previous_config, new_config, changed_by) VALUES (@p1, @p2, @p3, @p4)`
      );
    }
    await client.query('COMMIT');
    invalidateCatalogCache();
    return res.rows[0] || null;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteTag(tagId: string, changedBy = 'WEB_USER') {
  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM telemetry_latest WHERE tag_id = $1', [tagId],
      `DELETE FROM dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA WHERE tag_id = @p1`);
    await client.query('DELETE FROM tag_config_audit WHERE tag_id = $1', [tagId],
      `DELETE FROM dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA WHERE tag_id = @p1`);
    const res = await client.query('DELETE FROM tag_catalog WHERE tag_id = $1 RETURNING *', [
      tagId,
    ],
      `DELETE dbo.ENG_LAKEHOUSE_TAGS OUTPUT deleted.* WHERE tag_id = @p1`);
    if (res.rows.length > 0) {
      await client.query(
        'INSERT INTO tag_config_audit (tag_id, previous_config, new_config, changed_by) VALUES ($1, $2, $3, $4)',
        [tagId, JSON.stringify(res.rows[0]), JSON.stringify({ deleted: true }), changedBy],
        `INSERT INTO dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA (tag_id, previous_config, new_config, changed_by) VALUES (@p1, @p2, @p3, @p4)`
      );
    }
    await client.query('COMMIT');
    invalidateCatalogCache();
    return res.rows.length > 0;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
