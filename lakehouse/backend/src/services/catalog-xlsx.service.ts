import ExcelJS from 'exceljs';
import { connectLakehouseTransaction, queryLakehouseRows, usesEngineeringSql, type LakehouseTransactionClient } from '../db/engineeringSql';
import { invalidateCatalogCache } from './catalog.service';
import { isSafeIdentifier, isSafeTagId } from '../utils/security';

const SECONDS_PER_MONTH = 30 * 24 * 3600;
const MAX_XLSX_BYTES = 15 * 1024 * 1024;
const MAX_XLSX_ROWS = 50000;

export interface ImportSummary {
  dry_run: boolean;
  enterprises_upserted: number;
  plants_upserted: number;
  units_upserted: number;
  equipments_upserted: number;
  tags_upserted: number;
  warnings: string[];
  errors: string[];
}

function cellStr(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object' && 'text' in val && typeof val.text === 'string') return val.text.trim();
  if (typeof val === 'object' && 'result' in val && val.result !== undefined) return String(val.result).trim();
  return String(val).trim();
}

function cellNum(val: ExcelJS.CellValue): number | null {
  const s = cellStr(val);
  if (!s) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function cellBool(val: ExcelJS.CellValue, fallback: boolean): boolean {
  const s = cellStr(val).toUpperCase();
  if (!s) return fallback;
  if (['TRUE', '1', 'SIM', 'YES', 'S', 'Y'].includes(s)) return true;
  if (['FALSE', '0', 'NAO', 'NÃO', 'NO', 'N'].includes(s)) return false;
  return fallback;
}

function styleHeaderRow(row: ExcelJS.Row, bgArgb = 'FF0F172A') {
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: bgArgb } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  row.height = 22;
}

export async function exportCatalogWorkbook(): Promise<Buffer> {
  const [enterprises, plants, units, equipment, tags, tiers] = await Promise.all([
    queryLakehouseRows('SELECT enterprise_id, name, parent_enterprise_id FROM enterprise ORDER BY enterprise_id',
      'SELECT ENTERPRISE_ID, NAME, PARENT_ENTERPRISE_ID FROM dbo.ENG_LAKEHOUSE_EMPRESAS ORDER BY ENTERPRISE_ID'),
    queryLakehouseRows('SELECT plant_id, enterprise_id, name, location FROM plant ORDER BY plant_id',
      'SELECT PLANT_ID, ENTERPRISE_ID, NAME, LOCATION FROM dbo.ENG_LAKEHOUSE_USINAS ORDER BY PLANT_ID'),
    queryLakehouseRows('SELECT unit_id, plant_id, name, nominal_power_mw, status FROM generation_unit ORDER BY unit_id',
      'SELECT UNIT_ID, PLANT_ID, NAME, NOMINAL_POWER_MW, STATUS FROM dbo.ENG_LAKEHOUSE_UNIDADES ORDER BY UNIT_ID'),
    queryLakehouseRows('SELECT equipment_id, unit_id, name, equipment_type, parent_equipment_id FROM equipment ORDER BY equipment_id',
      'SELECT EQUIPMENT_ID, UNIT_ID, NAME, EQUIPMENT_TYPE, PARENT_EQUIPMENT_ID FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS ORDER BY EQUIPMENT_ID'),
    queryLakehouseRows(`
      SELECT
        tag_id, equipment_id, description, source_system, source_node_id,
        tag_type, engineering_unit, enabled, sampling_interval_ms, publishing_interval_ms,
        deadband_value, COALESCE(aggregation_mode, 'AVG') AS aggregation_mode,
        lower_limit, upper_limit, alarm_low, alarm_high,
        digital_zero_label, digital_one_label,
        finops_tier, ingestion_policy, pi_pointsource, pi_pointtype,
        pi_compdev, pi_excdev, pi_excmax_sec, pi_compressing, pi_archiving, pi_scan,
        exclusion_reason
      FROM tag_catalog
      ORDER BY tag_id
    `, `
      SELECT TAG_ID, EQUIPMENT_ID, DESCRIPTION, SOURCE_SYSTEM, SOURCE_NODE_ID,
             TAG_TYPE, ENGINEERING_UNIT, ENABLED, SAMPLING_INTERVAL_MS, PUBLISHING_INTERVAL_MS,
             DEADBAND_VALUE, COALESCE(AGGREGATION_MODE, 'AVG') AS aggregation_mode,
             LOWER_LIMIT, UPPER_LIMIT, ALARM_LOW, ALARM_HIGH, DIGITAL_ZERO_LABEL, DIGITAL_ONE_LABEL,
             FINOPS_TIER, INGESTION_POLICY, PI_POINTSOURCE, PI_POINTTYPE, PI_COMPDEV, PI_EXCDEV,
             PI_EXCMAX_SEC, PI_COMPRESSING, PI_ARCHIVING, PI_SCAN, EXCLUSION_REASON
      FROM dbo.ENG_LAKEHOUSE_TAGS ORDER BY TAG_ID
    `),
    queryLakehouseRows(`
      SELECT tier_code, label, description, default_ingestion_policy, default_sampling_ms, default_enabled
      FROM finops_tiers
      ORDER BY tier_code
    `, `
      SELECT TIER_CODE, LABEL, DESCRIPTION, DEFAULT_INGESTION_POLICY, DEFAULT_SAMPLING_MS, DEFAULT_ENABLED
      FROM dbo.ENG_LAKEHOUSE_NIVEIS_FINOPS ORDER BY TIER_CODE
    `),
  ]);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Lakehouse Supervisory Superadmin';
  wb.created = new Date();

  // --- Aba 1: Hierarquia ISA-95 ---
  const wsTree = wb.addWorksheet('Hierarquia_Ativos', { views: [{ state: 'frozen', ySplit: 1 }] });
  wsTree.columns = [
    { header: 'level', key: 'level', width: 14 },
    { header: 'id', key: 'id', width: 28 },
    { header: 'name', key: 'name', width: 38 },
    { header: 'parent_id', key: 'parent_id', width: 28 },
    { header: 'parent_level', key: 'parent_level', width: 14 },
    { header: 'location_or_type', key: 'location_or_type', width: 24 },
    { header: 'nominal_power_mw', key: 'nominal_power_mw', width: 18 },
    { header: 'status', key: 'status', width: 16 },
  ];
  styleHeaderRow(wsTree.getRow(1));

  for (const r of enterprises) {
    wsTree.addRow({
      level: 'ENTERPRISE',
      id: r.enterprise_id,
      name: r.name,
      parent_id: r.parent_enterprise_id || '',
      parent_level: r.parent_enterprise_id ? 'ENTERPRISE' : '',
      location_or_type: '',
      nominal_power_mw: '',
      status: '',
    });
  }
  for (const r of plants) {
    wsTree.addRow({
      level: 'PLANT',
      id: r.plant_id,
      name: r.name,
      parent_id: r.enterprise_id || '',
      parent_level: 'ENTERPRISE',
      location_or_type: r.location || '',
      nominal_power_mw: '',
      status: '',
    });
  }
  for (const r of units) {
    wsTree.addRow({
      level: 'UNIT',
      id: r.unit_id,
      name: r.name,
      parent_id: r.plant_id || '',
      parent_level: 'PLANT',
      location_or_type: '',
      nominal_power_mw: r.nominal_power_mw !== null ? Number(r.nominal_power_mw) : '',
      status: r.status || 'OPERATIONAL',
    });
  }
  for (const r of equipment) {
    wsTree.addRow({
      level: 'EQUIPMENT',
      id: r.equipment_id,
      name: r.name,
      parent_id: r.parent_equipment_id || r.unit_id || '',
      parent_level: r.parent_equipment_id ? 'EQUIPMENT' : 'UNIT',
      location_or_type: r.equipment_type || 'OTHER',
      nominal_power_mw: '',
      status: '',
    });
  }

  // --- Aba 2: Pontos e Aquisição ---
  const wsTags = wb.addWorksheet('Pontos_Aquisicao', { views: [{ state: 'frozen', ySplit: 1 }] });
  wsTags.columns = [
    { header: 'tag_id', key: 'tag_id', width: 34 },
    { header: 'equipment_id', key: 'equipment_id', width: 28 },
    { header: 'description', key: 'description', width: 46 },
    { header: 'source_system', key: 'source_system', width: 16 },
    { header: 'source_node_id', key: 'source_node_id', width: 38 },
    { header: 'tag_type', key: 'tag_type', width: 11 },
    { header: 'engineering_unit', key: 'engineering_unit', width: 14 },
    { header: 'enabled', key: 'enabled', width: 10 },
    { header: 'sampling_interval_ms', key: 'sampling_interval_ms', width: 18 },
    { header: 'publishing_interval_ms', key: 'publishing_interval_ms', width: 19 },
    { header: 'deadband_value', key: 'deadband_value', width: 14 },
    { header: 'aggregation_mode', key: 'aggregation_mode', width: 16 },
    { header: 'lower_limit', key: 'lower_limit', width: 13 },
    { header: 'upper_limit', key: 'upper_limit', width: 13 },
    { header: 'alarm_low', key: 'alarm_low', width: 13 },
    { header: 'alarm_high', key: 'alarm_high', width: 13 },
    { header: 'digital_zero_label', key: 'digital_zero_label', width: 20 },
    { header: 'digital_one_label', key: 'digital_one_label', width: 20 },
    { header: 'finops_tier', key: 'finops_tier', width: 22 },
    { header: 'ingestion_policy', key: 'ingestion_policy', width: 20 },
    { header: 'pi_pointsource', key: 'pi_pointsource', width: 14 },
    { header: 'pi_pointtype', key: 'pi_pointtype', width: 12 },
    { header: 'pi_compdev', key: 'pi_compdev', width: 12 },
    { header: 'pi_excdev', key: 'pi_excdev', width: 12 },
    { header: 'pi_excmax_sec', key: 'pi_excmax_sec', width: 14 },
    { header: 'pi_compressing', key: 'pi_compressing', width: 14 },
    { header: 'pi_archiving', key: 'pi_archiving', width: 12 },
    { header: 'pi_scan', key: 'pi_scan', width: 10 },
    { header: 'exclusion_reason', key: 'exclusion_reason', width: 30 },
  ];
  styleHeaderRow(wsTags.getRow(1), 'FF1E3A8A');

  for (const t of tags) {
    wsTags.addRow({
      tag_id: t.tag_id,
      equipment_id: t.equipment_id,
      description: t.description || '',
      source_system: t.source_system,
      source_node_id: t.source_node_id,
      tag_type: t.tag_type,
      engineering_unit: t.engineering_unit || '',
      enabled: t.enabled ? 'TRUE' : 'FALSE',
      sampling_interval_ms: Number(t.sampling_interval_ms ?? 1000),
      publishing_interval_ms: Number(t.publishing_interval_ms ?? 1000),
      deadband_value: t.deadband_value !== null ? Number(t.deadband_value) : 0,
      aggregation_mode: t.aggregation_mode || 'AVG',
      lower_limit: t.lower_limit !== null ? Number(t.lower_limit) : '',
      upper_limit: t.upper_limit !== null ? Number(t.upper_limit) : '',
      alarm_low: t.alarm_low !== null ? Number(t.alarm_low) : '',
      alarm_high: t.alarm_high !== null ? Number(t.alarm_high) : '',
      digital_zero_label: t.digital_zero_label || '',
      digital_one_label: t.digital_one_label || '',
      finops_tier: t.finops_tier || 'TIER_2_OPERATIONAL',
      ingestion_policy: t.ingestion_policy || 'POLL_OPERATIONAL',
      pi_pointsource: t.pi_pointsource || '',
      pi_pointtype: t.pi_pointtype || '',
      pi_compdev: t.pi_compdev !== null ? Number(t.pi_compdev) : '',
      pi_excdev: t.pi_excdev !== null ? Number(t.pi_excdev) : '',
      pi_excmax_sec: t.pi_excmax_sec !== null ? Number(t.pi_excmax_sec) : '',
      pi_compressing: t.pi_compressing !== false ? 'TRUE' : 'FALSE',
      pi_archiving: t.pi_archiving !== false ? 'TRUE' : 'FALSE',
      pi_scan: t.pi_scan !== false ? 'TRUE' : 'FALSE',
      exclusion_reason: t.exclusion_reason || '',
    });
  }

  // --- Aba 3: Tiers de Aquisição ---
  const wsTiers = wb.addWorksheet('Tiers_Aquisicao', { views: [{ state: 'frozen', ySplit: 1 }] });
  wsTiers.columns = [
    { header: 'tier_code', key: 'tier_code', width: 26 },
    { header: 'label', key: 'label', width: 32 },
    { header: 'default_ingestion_policy', key: 'default_ingestion_policy', width: 24 },
    { header: 'default_sampling_ms', key: 'default_sampling_ms', width: 20 },
    { header: 'default_enabled', key: 'default_enabled', width: 16 },
    { header: 'description', key: 'description', width: 55 },
  ];
  styleHeaderRow(wsTiers.getRow(1), 'FF7C2D12');
  for (const ft of tiers) {
    wsTiers.addRow({
      tier_code: ft.tier_code,
      label: ft.label,
      default_ingestion_policy: ft.default_ingestion_policy,
      default_sampling_ms: Number(ft.default_sampling_ms ?? 5000),
      default_enabled: ft.default_enabled ? 'TRUE' : 'FALSE',
      description: ft.description || '',
    });
  }

  // Dropdown de validação na coluna finops_tier (coluna S = 19) de Pontos_Aquisicao
  if (tiers.length > 0 && tags.length > 0) {
    const maxTierRow = tiers.length + 1;
    const maxTagRow = tags.length + 1;
    for (let r = 2; r <= maxTagRow; r++) {
      wsTags.getCell(r, 19).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`Tiers_Aquisicao!$A$2:$A$${maxTierRow}`],
      };
    }
  }

  // --- Aba 4: Instruções ---
  const wsHelp = wb.addWorksheet('Instrucoes');
  wsHelp.columns = [
    { header: 'Campo / Aba', key: 'campo', width: 28 },
    { header: 'Regra / Valores Aceitos', key: 'regra', width: 92 },
  ];
  styleHeaderRow(wsHelp.getRow(1), 'FF065F46');
  const tierCodesList = tiers.map((r) => r.tier_code).join(' | ');
  wsHelp.addRows([
    { campo: 'REGRA ANTI-DUPLICIDADE', regra: 'Mantenha o campo tag_id (Pontos_Aquisicao) e id (Hierarquia_Ativos) iguais ao exportado para SOBRESCREVER o registro existente sem duplicar.' },
    { campo: 'Hierarquia_Ativos.level', regra: 'ENTERPRISE | PLANT | UNIT | EQUIPMENT. Novos IDs são criados automaticamente; IDs existentes têm nome, pai e atributos atualizados.' },
    { campo: 'Hierarquia_Ativos.parent_id', regra: 'ID do nó pai (ENTERPRISE -> opcional/ENTERPRISE; PLANT -> ENTERPRISE; UNIT -> PLANT; EQUIPMENT -> UNIT ou EQUIPMENT quando parent_level=EQUIPMENT).' },
    { campo: 'Hierarquia_Ativos.location_or_type', regra: 'Para PLANT: localização (ex: Três Lagoas/MS). Para EQUIPMENT: tipo (TURBINE, GENERATOR, TRANSFORMER, PANEL, BEARING, SUBSTATION, SPILLWAY, HYDRO_STATION, OTHER).' },
    { campo: 'Pontos_Aquisicao.equipment_id', regra: 'ID do EQUIPMENT ao qual o ponto pertence (pode ser movido para um equipamento existente ou criado nesta mesma planilha na aba Hierarquia_Ativos).' },
    { campo: 'Pontos_Aquisicao.source_system', regra: 'Tipo de aquisição: PI_WEB_API | PI_RDBMS | PI_PE_CALC | OPC_CLASSIC | OPC_UA | MODBUS_TCP | MODBUS_RTU | MDM | SYNTHETIC_SIM.' },
    { campo: 'Pontos_Aquisicao.source_node_id', regra: 'Endereço de coleta na origem (ex: //PISERVER/TAG, ns=2;s=UG01.Power, modbus://10.0.0.1:502/unit=1/hr=40001, mdm://medicao/TAG).' },
    { campo: 'Pontos_Aquisicao.tag_type', regra: 'ANALOG | DIGITAL.' },
    { campo: 'Pontos_Aquisicao.aggregation_mode', regra: 'AVG | MIN | MAX | SUM | LAST | RAW.' },
    { campo: 'Pontos_Aquisicao.finops_tier', regra: `Valores configurados na aba Tiers_Aquisicao: ${tierCodesList}` },
    { campo: 'Pontos_Aquisicao.ingestion_policy', regra: 'CHANGE_ON_VALUE | DEADBAND_HYBRID | POLL_OPERATIONAL | LOW_FREQ_POLL | DO_NOT_INGEST.' },
  ]);

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

interface HierarchyRow {
  rowNum: number;
  level: 'ENTERPRISE' | 'PLANT' | 'UNIT' | 'EQUIPMENT';
  id: string;
  name: string;
  parent_id: string | null;
  parent_level: string;
  location_or_type: string;
  nominal_power_mw: number | null;
  status: string;
}

interface TagRow {
  rowNum: number;
  tag_id: string;
  equipment_id: string;
  description: string;
  source_system: string;
  source_node_id: string;
  tag_type: 'ANALOG' | 'DIGITAL';
  engineering_unit: string;
  enabled: boolean;
  sampling_interval_ms: number;
  publishing_interval_ms: number;
  deadband_value: number;
  aggregation_mode: string;
  lower_limit: number | null;
  upper_limit: number | null;
  alarm_low: number | null;
  alarm_high: number | null;
  digital_zero_label: string;
  digital_one_label: string;
  finops_tier: string;
  ingestion_policy: string;
  pi_pointsource: string | null;
  pi_pointtype: string | null;
  pi_compdev: number | null;
  pi_excdev: number | null;
  pi_excmax_sec: number | null;
  pi_compressing: boolean;
  pi_archiving: boolean;
  pi_scan: boolean;
  exclusion_reason: string | null;
}

function readSheetRows(ws: ExcelJS.Worksheet): Record<string, ExcelJS.CellValue>[] {
  const headerRow = ws.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    headers[colNumber] = cellStr(cell.value).toLowerCase();
  });

  const rows: Record<string, ExcelJS.CellValue>[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    if (rows.length >= MAX_XLSX_ROWS) {
      throw new Error(`Planilha excede o limite de ${MAX_XLSX_ROWS} linhas por aba.`);
    }
    const obj: Record<string, ExcelJS.CellValue> = { __rowNum: rowNumber };
    let hasValue = false;
    for (let col = 1; col < headers.length; col++) {
      const key = headers[col];
      if (!key) continue;
      const v = row.getCell(col).value;
      if (v !== null && v !== undefined && cellStr(v) !== '') hasValue = true;
      obj[key] = v;
    }
    if (hasValue) rows.push(obj);
  });
  return rows;
}

const VALID_LEVELS = new Set(['ENTERPRISE', 'PLANT', 'UNIT', 'EQUIPMENT']);
const VALID_AGG = new Set(['AVG', 'MIN', 'MAX', 'SUM', 'LAST', 'RAW']);

const workbookTables = {
  ENG_LAKEHOUSE_EMPRESAS: 'enterprise_id',
  ENG_LAKEHOUSE_USINAS: 'plant_id',
  ENG_LAKEHOUSE_UNIDADES: 'unit_id',
  ENG_LAKEHOUSE_EQUIPAMENTOS: 'equipment_id',
  ENG_LAKEHOUSE_TAGS: 'tag_id'
} as const;

const workbookColumnTypes: Record<string, string> = {
  nominal_power_mw: 'decimal(10,2)',
  enabled: 'bit', pi_compressing: 'bit', pi_archiving: 'bit', pi_scan: 'bit',
  sampling_interval_ms: 'int', publishing_interval_ms: 'int', pi_excmax_sec: 'int',
  deadband_value: 'float', lower_limit: 'float', upper_limit: 'float',
  alarm_low: 'float', alarm_high: 'float', pi_compdev: 'float', pi_excdev: 'float',
  estimated_monthly_events: 'bigint'
};

async function upsertWorkbookRows(
  client: LakehouseTransactionClient,
  table: keyof typeof workbookTables,
  data: object[]
) {
  if (!data.length) return;
  const key = workbookTables[table];
  const columns = Object.keys(data[0]);
  if (!columns.includes(key) || columns.some(column => !/^[a-z_]+$/.test(column))) {
    throw new Error('Colunas inválidas para a importação do catálogo.');
  }
  const definitions = columns.map(column => `[${column}] ${workbookColumnTypes[column] ?? 'nvarchar(max)'} '$.${column}'`);
  const updates = columns.filter(column => column !== key).map(column => `[${column}] = source.[${column}]`);
  if (table === 'ENG_LAKEHOUSE_TAGS') {
    updates.push('CONFIG_VERSION = target.CONFIG_VERSION + 1', 'UPDATED_AT = SYSUTCDATETIME()');
  }
  await client.query('', [data], `
    MERGE dbo.${table} WITH (HOLDLOCK) AS target
    USING OPENJSON(@p1) WITH (${definitions.join(', ')}) AS source
    ON target.[${key}] = source.[${key}] COLLATE Latin1_General_100_BIN2
    WHEN MATCHED THEN UPDATE SET ${updates.join(', ')}
    WHEN NOT MATCHED THEN INSERT (${columns.map(column => `[${column}]`).join(', ')})
      VALUES (${columns.map(column => `source.[${column}]`).join(', ')});
  `);
}

function estimateWorkbookTagEvents(tag: TagRow) {
  if (!tag.enabled) return 0;
  if (tag.tag_type === 'DIGITAL') return 1800;
  const factor = tag.pi_compressing && tag.deadband_value > 0 ? 0.35 : tag.deadband_value > 0 ? 0.7 : 1.0;
  return Math.round((SECONDS_PER_MONTH / Math.max(1, tag.sampling_interval_ms / 1000)) * factor);
}

async function importEngineeringWorkbookRows(
  client: LakehouseTransactionClient,
  enterprises: HierarchyRow[],
  plants: HierarchyRow[],
  units: HierarchyRow[],
  equipment: HierarchyRow[],
  tags: TagRow[]
) {
  const rootsFirst = [...enterprises].sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0));
  for (const e of rootsFirst) {
    await upsertWorkbookRows(client, 'ENG_LAKEHOUSE_EMPRESAS', [
      { enterprise_id: e.id, name: e.name, parent_enterprise_id: e.parent_id }
    ]);
  }
  await upsertWorkbookRows(client, 'ENG_LAKEHOUSE_USINAS', plants.map(p => ({
    plant_id: p.id, enterprise_id: p.parent_id, name: p.name, location: p.location_or_type || null
  })));
  await upsertWorkbookRows(client, 'ENG_LAKEHOUSE_UNIDADES', units.map(u => ({
    unit_id: u.id, plant_id: u.parent_id, name: u.name, nominal_power_mw: u.nominal_power_mw, status: u.status
  })));
  await upsertWorkbookRows(client, 'ENG_LAKEHOUSE_EQUIPAMENTOS', equipment
    .filter(e => e.parent_level !== 'EQUIPMENT')
    .map(e => ({
      equipment_id: e.id, unit_id: e.parent_id, name: e.name,
      equipment_type: e.location_or_type || 'OTHER', parent_equipment_id: null
    })));
  for (const e of equipment.filter(e => e.parent_level === 'EQUIPMENT')) {
    const parent = await client.query('', [e.parent_id],
      'SELECT UNIT_ID FROM dbo.ENG_LAKEHOUSE_EQUIPAMENTOS WHERE EQUIPMENT_ID = @p1');
    await upsertWorkbookRows(client, 'ENG_LAKEHOUSE_EQUIPAMENTOS', [{
      equipment_id: e.id, unit_id: parent.rows[0]?.unit_id ?? null, name: e.name,
      equipment_type: e.location_or_type || 'OTHER', parent_equipment_id: e.parent_id
    }]);
  }
  for (let offset = 0; offset < tags.length; offset += 1000) {
    const batch = tags.slice(offset, offset + 1000).map(({ rowNum, ...tag }) => ({
      ...tag, estimated_monthly_events: estimateWorkbookTagEvents({ rowNum, ...tag })
    }));
    await upsertWorkbookRows(client, 'ENG_LAKEHOUSE_TAGS', batch);
  }
}

export async function importCatalogWorkbook(
  buffer: Buffer,
  options: { dryRun?: boolean; changedBy?: string } = {}
): Promise<ImportSummary> {
  const dryRun = Boolean(options.dryRun);
  const changedBy = options.changedBy || 'EXCEL_IMPORT';

  if (buffer.length < 4 || buffer.length > MAX_XLSX_BYTES) {
    throw new Error('Arquivo .xlsx inválido ou excede o limite máximo de 15 MB.');
  }
  // Valida assinatura ZIP (magic bytes PK\x03\x04) antes de enviar para parser XLSX
  if (buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
    throw new Error('Formato inválido: o arquivo enviado não é um .xlsx válido.');
  }

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);

  const wsTree = wb.getWorksheet('Hierarquia_Ativos');
  const wsTags = wb.getWorksheet('Pontos_Aquisicao');

  const errors: string[] = [];
  const warnings: string[] = [];

  if (!wsTree && !wsTags) {
    throw new Error('Planilha inválida: esperadas as abas "Hierarquia_Ativos" e/ou "Pontos_Aquisicao".');
  }

  const enterprises: HierarchyRow[] = [];
  const plants: HierarchyRow[] = [];
  const units: HierarchyRow[] = [];
  const equipments: HierarchyRow[] = [];

  if (wsTree) {
    for (const raw of readSheetRows(wsTree)) {
      const rowNum = Number(raw.__rowNum);
      const level = cellStr(raw.level).toUpperCase();
      const id = cellStr(raw.id);
      const name = cellStr(raw.name);
      if (!VALID_LEVELS.has(level)) {
        errors.push(`Hierarquia_Ativos linha ${rowNum}: level inválido "${level}"`);
        continue;
      }
      if (!id || !name) {
        errors.push(`Hierarquia_Ativos linha ${rowNum}: id e name são obrigatórios`);
        continue;
      }
      if (!isSafeIdentifier(id)) {
        errors.push(`Hierarquia_Ativos linha ${rowNum}: id inválido "${id}"`);
        continue;
      }
      const item: HierarchyRow = {
        rowNum,
        level: level as HierarchyRow['level'],
        id,
        name,
        parent_id: cellStr(raw.parent_id) || null,
        parent_level: cellStr(raw.parent_level).toUpperCase(),
        location_or_type: cellStr(raw.location_or_type),
        nominal_power_mw: cellNum(raw.nominal_power_mw),
        status: cellStr(raw.status) || 'OPERATIONAL',
      };
      if (level === 'ENTERPRISE') enterprises.push(item);
      else if (level === 'PLANT') plants.push(item);
      else if (level === 'UNIT') units.push(item);
      else equipments.push(item);
    }
  }

  const tagRows: TagRow[] = [];
  if (wsTags) {
    for (const raw of readSheetRows(wsTags)) {
      const rowNum = Number(raw.__rowNum);
      const tagId = cellStr(raw.tag_id);
      const eqId = cellStr(raw.equipment_id);
      const srcSys = cellStr(raw.source_system) || 'PI_WEB_API';
      const srcNode = cellStr(raw.source_node_id) || `//PISERVER/${tagId}`;
      const tagTypeRaw = cellStr(raw.tag_type).toUpperCase() || 'ANALOG';
      if (!tagId || !eqId) {
        errors.push(`Pontos_Aquisicao linha ${rowNum}: tag_id e equipment_id são obrigatórios`);
        continue;
      }
      if (!isSafeTagId(tagId) || !isSafeIdentifier(eqId)) {
        errors.push(`Pontos_Aquisicao linha ${rowNum}: tag_id ou equipment_id inválido`);
        continue;
      }
      if (tagTypeRaw !== 'ANALOG' && tagTypeRaw !== 'DIGITAL') {
        errors.push(`Pontos_Aquisicao linha ${rowNum}: tag_type inválido "${tagTypeRaw}"`);
        continue;
      }
      const aggRaw = (cellStr(raw.aggregation_mode) || 'AVG').toUpperCase();
      const aggMode = VALID_AGG.has(aggRaw) ? aggRaw : 'AVG';
      if (!VALID_AGG.has(aggRaw)) {
        warnings.push(`Pontos_Aquisicao linha ${rowNum}: aggregation_mode "${aggRaw}" ajustado para AVG`);
      }
      const samplingMs = Math.max(100, Math.round(cellNum(raw.sampling_interval_ms) ?? 5000));
      const publishingMs = Math.max(100, Math.round(cellNum(raw.publishing_interval_ms) ?? samplingMs));

      tagRows.push({
        rowNum,
        tag_id: tagId,
        equipment_id: eqId,
        description: cellStr(raw.description) || tagId,
        source_system: srcSys,
        source_node_id: srcNode,
        tag_type: tagTypeRaw,
        engineering_unit: cellStr(raw.engineering_unit),
        enabled: cellBool(raw.enabled, true),
        sampling_interval_ms: samplingMs,
        publishing_interval_ms: publishingMs,
        deadband_value: cellNum(raw.deadband_value) ?? 0,
        aggregation_mode: aggMode,
        lower_limit: cellNum(raw.lower_limit),
        upper_limit: cellNum(raw.upper_limit),
        alarm_low: cellNum(raw.alarm_low),
        alarm_high: cellNum(raw.alarm_high),
        digital_zero_label: cellStr(raw.digital_zero_label) || 'DESLIGADO/ABERTO',
        digital_one_label: cellStr(raw.digital_one_label) || 'LIGADO/FECHADO',
        finops_tier: cellStr(raw.finops_tier) || 'TIER_2_OPERATIONAL',
        ingestion_policy: cellStr(raw.ingestion_policy) || 'POLL_OPERATIONAL',
        pi_pointsource: cellStr(raw.pi_pointsource) || null,
        pi_pointtype: cellStr(raw.pi_pointtype) || null,
        pi_compdev: cellNum(raw.pi_compdev),
        pi_excdev: cellNum(raw.pi_excdev),
        pi_excmax_sec: cellNum(raw.pi_excmax_sec) !== null ? Math.round(cellNum(raw.pi_excmax_sec)!) : null,
        pi_compressing: cellBool(raw.pi_compressing, true),
        pi_archiving: cellBool(raw.pi_archiving, true),
        pi_scan: cellBool(raw.pi_scan, true),
        exclusion_reason: cellStr(raw.exclusion_reason) || null,
      });
    }
  }

  if (errors.length > 0 || dryRun) {
    return {
      dry_run: dryRun,
      enterprises_upserted: enterprises.length,
      plants_upserted: plants.length,
      units_upserted: units.length,
      equipments_upserted: equipments.length,
      tags_upserted: tagRows.length,
      warnings: warnings.slice(0, 50),
      errors: errors.slice(0, 50),
    };
  }

  const client = await connectLakehouseTransaction();
  try {
    await client.query('BEGIN');

    if (usesEngineeringSql()) {
      await importEngineeringWorkbookRows(client, enterprises, plants, units, equipments, tagRows);
    } else {
    // 1. Enterprises (top-down: raízes antes de filhas)
    if (enterprises.length > 0) {
      const sortedEnts = [...enterprises].sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0));
      for (const e of sortedEnts) {
        await client.query(
          `INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id)
           VALUES ($1, $2, $3)
           ON CONFLICT (enterprise_id) DO UPDATE
           SET name = EXCLUDED.name, parent_enterprise_id = EXCLUDED.parent_enterprise_id`,
          [e.id, e.name, e.parent_id]
        );
      }
    }

    // 2. Plants
    if (plants.length > 0) {
      await client.query(
        `INSERT INTO plant (plant_id, enterprise_id, name, location)
         SELECT * FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[], $4::varchar[])
         ON CONFLICT (plant_id) DO UPDATE
         SET enterprise_id = EXCLUDED.enterprise_id, name = EXCLUDED.name, location = EXCLUDED.location`,
        [
          plants.map((p) => p.id),
          plants.map((p) => p.parent_id),
          plants.map((p) => p.name),
          plants.map((p) => p.location_or_type || null),
        ]
      );
    }

    // 3. Units
    if (units.length > 0) {
      await client.query(
        `INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw, status)
         SELECT * FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[], $4::numeric[], $5::varchar[])
         ON CONFLICT (unit_id) DO UPDATE
         SET plant_id = EXCLUDED.plant_id, name = EXCLUDED.name,
             nominal_power_mw = EXCLUDED.nominal_power_mw, status = EXCLUDED.status`,
        [
          units.map((u) => u.id),
          units.map((u) => u.parent_id),
          units.map((u) => u.name),
          units.map((u) => u.nominal_power_mw),
          units.map((u) => u.status),
        ]
      );
    }

    // 4. Equipments (primeiro quem tem pai UNIT, depois sub-equipamentos)
    if (equipments.length > 0) {
      const unitEqs = equipments.filter((eq) => eq.parent_level !== 'EQUIPMENT');
      const childEqs = equipments.filter((eq) => eq.parent_level === 'EQUIPMENT');

      if (unitEqs.length > 0) {
        await client.query(
          `INSERT INTO equipment (equipment_id, unit_id, name, equipment_type, parent_equipment_id)
           SELECT u.id, u.parent_id, u.name, u.eq_type, NULL
           FROM UNNEST($1::varchar[], $2::varchar[], $3::varchar[], $4::varchar[])
             AS u(id, parent_id, name, eq_type)
           ON CONFLICT (equipment_id) DO UPDATE
           SET unit_id = EXCLUDED.unit_id, name = EXCLUDED.name,
               equipment_type = EXCLUDED.equipment_type, parent_equipment_id = NULL`,
          [
            unitEqs.map((e) => e.id),
            unitEqs.map((e) => e.parent_id),
            unitEqs.map((e) => e.name),
            unitEqs.map((e) => e.location_or_type || 'OTHER'),
          ]
        );
      }

      for (const child of childEqs) {
        const parentRes = await client.query(
          'SELECT unit_id FROM equipment WHERE equipment_id = $1',
          [child.parent_id]
        );
        const inheritedUnitId = parentRes.rows[0]?.unit_id || null;
        await client.query(
          `INSERT INTO equipment (equipment_id, unit_id, name, equipment_type, parent_equipment_id)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (equipment_id) DO UPDATE
           SET unit_id = EXCLUDED.unit_id, name = EXCLUDED.name,
               equipment_type = EXCLUDED.equipment_type, parent_equipment_id = EXCLUDED.parent_equipment_id`,
          [child.id, inheritedUnitId, child.name, child.location_or_type || 'OTHER', child.parent_id]
        );
      }
    }

    // 5. Tags (em lotes de 1000 via UNNEST)
    const chunkSize = 1000;
    for (let i = 0; i < tagRows.length; i += chunkSize) {
      const chunk = tagRows.slice(i, i + chunkSize);
      await client.query(
        `INSERT INTO tag_catalog (
           tag_id, equipment_id, source_system, source_node_id, description,
           tag_type, engineering_unit, enabled, sampling_interval_ms, publishing_interval_ms,
           deadband_value, aggregation_mode, lower_limit, upper_limit, alarm_low, alarm_high,
           digital_zero_label, digital_one_label, finops_tier, ingestion_policy,
           pi_pointsource, pi_pointtype, pi_compdev, pi_excdev, pi_excmax_sec,
           pi_compressing, pi_archiving, pi_scan, estimated_monthly_events, exclusion_reason
         )
         SELECT
           u.tag_id, u.equipment_id, u.source_system, u.source_node_id, u.description,
           u.tag_type, u.engineering_unit, u.enabled, u.sampling_interval_ms, u.publishing_interval_ms,
           u.deadband_value, u.aggregation_mode, u.lower_limit, u.upper_limit, u.alarm_low, u.alarm_high,
           u.digital_zero_label, u.digital_one_label, u.finops_tier, u.ingestion_policy,
           u.pi_pointsource, u.pi_pointtype, u.pi_compdev, u.pi_excdev, u.pi_excmax_sec,
           u.pi_compressing, u.pi_archiving, u.pi_scan, u.estimated_monthly_events, u.exclusion_reason
         FROM UNNEST(
           $1::varchar[], $2::varchar[], $3::varchar[], $4::varchar[], $5::text[],
           $6::varchar[], $7::varchar[], $8::boolean[], $9::int[], $10::int[],
           $11::double precision[], $12::varchar[], $13::double precision[], $14::double precision[],
           $15::double precision[], $16::double precision[], $17::varchar[], $18::varchar[],
           $19::varchar[], $20::varchar[], $21::varchar[], $22::varchar[],
           $23::double precision[], $24::double precision[], $25::int[],
           $26::boolean[], $27::boolean[], $28::boolean[], $29::bigint[], $30::text[]
         ) AS u(
           tag_id, equipment_id, source_system, source_node_id, description,
           tag_type, engineering_unit, enabled, sampling_interval_ms, publishing_interval_ms,
           deadband_value, aggregation_mode, lower_limit, upper_limit, alarm_low, alarm_high,
           digital_zero_label, digital_one_label, finops_tier, ingestion_policy,
           pi_pointsource, pi_pointtype, pi_compdev, pi_excdev, pi_excmax_sec,
           pi_compressing, pi_archiving, pi_scan, estimated_monthly_events, exclusion_reason
         )
         ON CONFLICT (tag_id) DO UPDATE SET
           equipment_id = EXCLUDED.equipment_id,
           source_system = EXCLUDED.source_system,
           source_node_id = EXCLUDED.source_node_id,
           description = EXCLUDED.description,
           tag_type = EXCLUDED.tag_type,
           engineering_unit = EXCLUDED.engineering_unit,
           enabled = EXCLUDED.enabled,
           sampling_interval_ms = EXCLUDED.sampling_interval_ms,
           publishing_interval_ms = EXCLUDED.publishing_interval_ms,
           deadband_value = EXCLUDED.deadband_value,
           aggregation_mode = EXCLUDED.aggregation_mode,
           lower_limit = EXCLUDED.lower_limit,
           upper_limit = EXCLUDED.upper_limit,
           alarm_low = EXCLUDED.alarm_low,
           alarm_high = EXCLUDED.alarm_high,
           digital_zero_label = EXCLUDED.digital_zero_label,
           digital_one_label = EXCLUDED.digital_one_label,
           finops_tier = EXCLUDED.finops_tier,
           ingestion_policy = EXCLUDED.ingestion_policy,
           pi_pointsource = EXCLUDED.pi_pointsource,
           pi_pointtype = EXCLUDED.pi_pointtype,
           pi_compdev = EXCLUDED.pi_compdev,
           pi_excdev = EXCLUDED.pi_excdev,
           pi_excmax_sec = EXCLUDED.pi_excmax_sec,
           pi_compressing = EXCLUDED.pi_compressing,
           pi_archiving = EXCLUDED.pi_archiving,
           pi_scan = EXCLUDED.pi_scan,
           estimated_monthly_events = EXCLUDED.estimated_monthly_events,
           exclusion_reason = EXCLUDED.exclusion_reason,
           config_version = tag_catalog.config_version + 1,
           updated_at = CURRENT_TIMESTAMP`,
        [
          chunk.map((t) => t.tag_id),
          chunk.map((t) => t.equipment_id),
          chunk.map((t) => t.source_system),
          chunk.map((t) => t.source_node_id),
          chunk.map((t) => t.description),
          chunk.map((t) => t.tag_type),
          chunk.map((t) => t.engineering_unit),
          chunk.map((t) => t.enabled),
          chunk.map((t) => t.sampling_interval_ms),
          chunk.map((t) => t.publishing_interval_ms),
          chunk.map((t) => t.deadband_value),
          chunk.map((t) => t.aggregation_mode),
          chunk.map((t) => t.lower_limit),
          chunk.map((t) => t.upper_limit),
          chunk.map((t) => t.alarm_low),
          chunk.map((t) => t.alarm_high),
          chunk.map((t) => t.digital_zero_label),
          chunk.map((t) => t.digital_one_label),
          chunk.map((t) => t.finops_tier),
          chunk.map((t) => t.ingestion_policy),
          chunk.map((t) => t.pi_pointsource),
          chunk.map((t) => t.pi_pointtype),
          chunk.map((t) => t.pi_compdev),
          chunk.map((t) => t.pi_excdev),
          chunk.map((t) => t.pi_excmax_sec),
          chunk.map((t) => t.pi_compressing),
          chunk.map((t) => t.pi_archiving),
          chunk.map((t) => t.pi_scan),
          chunk.map(estimateWorkbookTagEvents),
          chunk.map((t) => t.exclusion_reason),
        ]
      );
    }
    }

    // Garante registro de auditoria macro para rastreabilidade
    if (tagRows.length > 0) {
      await client.query(
        `INSERT INTO tag_config_audit (tag_id, previous_config, new_config, changed_by)
         VALUES ($1, '{}'::jsonb, $2::jsonb, $3)`,
        [
          '__BULK_EXCEL_IMPORT__',
          JSON.stringify({
            enterprises: enterprises.length,
            plants: plants.length,
            units: units.length,
            equipments: equipments.length,
            tags: tagRows.length,
          }),
          changedBy,
        ],
        `INSERT dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA (TAG_ID, PREVIOUS_CONFIG, NEW_CONFIG, CHANGED_BY)
         VALUES (@p1, '{}', @p2, @p3)`
      );
    }

    await client.query('COMMIT');
    invalidateCatalogCache();
    return {
      dry_run: false,
      enterprises_upserted: enterprises.length,
      plants_upserted: plants.length,
      units_upserted: units.length,
      equipments_upserted: equipments.length,
      tags_upserted: tagRows.length,
      warnings: warnings.slice(0, 50),
      errors: [],
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
