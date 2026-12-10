const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const dotenv = require('dotenv');
const { sql, getPool, closePool } = require('../config/database');

const root = path.resolve(__dirname, '../..');
const lakehouseRequire = createRequire(path.join(root, 'lakehouse', 'backend', 'package.json'));
const { Client } = lakehouseRequire('pg');
const targetTables = require('../../lakehouse/database/sql-server-tables.json');
const tables = [
  'enterprise', 'plant', 'generation_unit', 'equipment', 'tag_catalog',
  'acquisition_endpoints', 'app_metadata',
  'finops_lifecycle_policies', 'finops_tiers', 'lakehouse_pipeline_runs',
  'medallion_models', 'medallion_rules', 'ml_feature_definitions', 'ml_model_registry',
  'ml_training_runs', 'ml_inference_predictions', 'tag_config_audit', 'telemetry_latest'
];

const jsonColumns = {
  tag_catalog: ['state_mapping'],
  lakehouse_pipeline_runs: ['steps'],
  ml_feature_definitions: ['features_spec'],
  ml_model_registry: ['metrics', 'hyperparams'],
  ml_training_runs: ['metrics'],
  tag_config_audit: ['previous_config', 'new_config']
};

function columnDefinition(column) {
  const name = column.name;
  if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
    throw new Error(`Nome de coluna inesperado: ${name}`);
  }
  if (column.type === 'nvarchar') {
    const size = column.max_length === -1 ? 'max' : column.max_length / 2;
    return `[${name}] nvarchar(${size}) '$.${name.toLowerCase()}'`;
  }
  if (column.type === 'decimal') {
    return `[${name}] decimal(${column.precision},${column.scale}) '$.${name.toLowerCase()}'`;
  }
  if (column.type === 'datetimeoffset') {
    return `[${name}] datetimeoffset(${column.scale}) '$.${name.toLowerCase()}'`;
  }
  if (['int', 'bigint', 'float', 'bit'].includes(column.type)) {
    return `[${name}] ${column.type} '$.${name.toLowerCase()}'`;
  }
  throw new Error(`Tipo SQL Server ainda sem conversão: ${column.type}`);
}

async function copyTable(source, transaction, sourceName, targetName) {
  const target = `dbo.[${targetName}]`;
  const json = jsonColumns[sourceName] ?? [];
  const encodedJson = json.map(name => `'${name}', t.${name}::text`).join(', ');
  const sourceRecord = json.length ? `to_jsonb(t) || jsonb_build_object(${encodedJson})` : 'to_jsonb(t)';
  const records = await source.query(`
    SELECT json_agg(record)::text AS data, COUNT(*)::int AS count
    FROM (
      SELECT ${sourceRecord} AS record, (ROW_NUMBER() OVER () - 1) / 500 AS page
      FROM public.${sourceName} AS t
    ) AS pages
    GROUP BY page
  `);
  const metadata = await transaction.request()
    .input('table', sql.NVarChar(128), `dbo.${targetName}`)
    .query(`
      SELECT c.name, TYPE_NAME(c.user_type_id) AS type, c.max_length, c.precision, c.scale, c.is_identity
      FROM sys.columns c
      WHERE c.object_id = OBJECT_ID(@table, 'U')
      ORDER BY c.column_id
    `);
  const definitions = metadata.recordset.map(columnDefinition).join(', ');
  const names = metadata.recordset.map(column => `[${column.name}]`).join(', ');
  const snapshotColumns = metadata.recordset.map(column => {
    const name = `[${column.name}]`;
    return column.is_identity ? `CONVERT(int, ${name}) AS ${name}` : name;
  }).join(', ');
  await transaction.request().batch(`
    SELECT TOP (0) ${snapshotColumns}
    INTO #LakehouseCatalogSnapshot
    FROM ${target};
  `);
  for (const page of records.rows) {
    await transaction.request()
      .input('rows', sql.NVarChar(sql.MAX), page.data)
      .query(`
        INSERT INTO #LakehouseCatalogSnapshot (${names})
        SELECT ${names} FROM OPENJSON(@rows) WITH (${definitions});
      `);
  }
  const inputRows = `SELECT ${names} FROM #LakehouseCatalogSnapshot`;
  const hasIdentity = metadata.recordset.some(column => column.is_identity);
  const insert = `INSERT INTO ${target} (${names}) ${inputRows};`;
  const loadRows = hasIdentity ? `
    SET IDENTITY_INSERT ${target} ON;
    BEGIN TRY
      ${insert}
    END TRY
    BEGIN CATCH
      SET IDENTITY_INSERT ${target} OFF;
      THROW;
    END CATCH;
    SET IDENTITY_INSERT ${target} OFF;
  ` : insert;
  const copied = await transaction.request()
    .batch(`
      IF NOT EXISTS (SELECT 1 FROM ${target} WITH (UPDLOCK, HOLDLOCK))
      BEGIN
          ${loadRows}
      END;

      SELECT COUNT(*) AS count
      FROM ${target};
      SELECT CASE WHEN EXISTS (${inputRows} EXCEPT SELECT ${names} FROM ${target})
                   OR EXISTS (SELECT ${names} FROM ${target} EXCEPT ${inputRows})
                  THEN 1 ELSE 0 END AS mismatch;
      DROP TABLE #LakehouseCatalogSnapshot;
    `);
  const snapshotCount = records.rows.reduce((count, page) => count + page.count, 0);
  if (copied.recordsets[0][0].count !== snapshotCount || copied.recordsets[1][0].mismatch !== 0) {
    throw new Error(`Divergência no catálogo ${sourceName} → ${targetName}`);
  }
  console.log(`${target}: ${snapshotCount} registros verificados`);
}

async function main() {
  const [mode, refresh, ...extra] = process.argv.slice(2);
  if (!['--dry-run', '--apply'].includes(mode) || (refresh && refresh !== '--refresh-staging') || extra.length) {
    throw new Error('Informe --dry-run ou --apply, com --refresh-staging para substituir a cópia de preparação.');
  }
  dotenv.config({ path: path.join(root, '.env'), quiet: true });
  const sourceConfig = dotenv.parse(fs.readFileSync(path.join(root, 'lakehouse', '.env')));
  if (!sourceConfig.DATABASE_URL) {
    throw new Error('DATABASE_URL não encontrado em lakehouse/.env.');
  }
  const migrations = ['023_create_lakehouse_catalog.sql', '024_create_lakehouse_operations.sql'];
  const source = new Client({ connectionString: sourceConfig.DATABASE_URL, statement_timeout: 30000 });
  try {
    await source.connect();
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const pool = await getPool();
    const transaction = pool.transaction();
    let rolledBack = false;
    transaction.on('rollback', () => { rolledBack = true; });
    await transaction.begin();
    try {
      for (const file of migrations) {
        const ddl = fs.readFileSync(path.join(__dirname, '..', 'migrations', file), 'utf8');
        await transaction.request().batch(ddl);
      }
      if (refresh) {
        for (const sourceName of [...tables].reverse()) {
          await transaction.request().batch(`DELETE FROM dbo.[${targetTables[sourceName]}];`);
        }
      }
      for (const sourceName of tables) {
        await copyTable(source, transaction, sourceName, targetTables[sourceName]);
      }
      if (mode === '--apply') {
        await transaction.commit();
        console.log('Cópia do Lakehouse confirmada no SQL Server.');
      } else {
        await transaction.rollback();
        console.log('Ensaio concluído. A transação no SQL Server foi revertida.');
      }
    } catch (error) {
      if (!rolledBack) await transaction.rollback();
      throw error;
    }
  } finally {
    await source.end();
    await closePool();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
