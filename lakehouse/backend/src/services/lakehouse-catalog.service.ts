import { usesEngineeringSql, queryLakehouseRows } from '../db/engineeringSql';
import { invalidateCatalogCache } from './catalog.service';
import { invalidateMedallionSummaryCache } from './lakehouse-pipeline.service';
import { pgPool } from '../db/postgres';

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
