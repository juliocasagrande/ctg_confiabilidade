'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { sql } = require('../config/database');

const directory = path.join(__dirname, '..', 'migrations');
const legacyOrder = new Map([
  ['023_add_partial_schedule_json.sql', '023.1'],
  ['023_create_lakehouse_catalog.sql', '023.2']
]);
const down018 = '018_rollback_access_groups.sql';

async function loadMigrations() {
  const filenames = await fs.readdir(directory);
  const migrations = new Map();
  for (const filename of filenames.sort()) {
    if (filename === down018 || filename.endsWith('.down.sql')) continue;
    const match = /^(\d{3,})_[a-z0-9_]+(?:\.up)?\.sql$/i.exec(filename);
    if (!match) continue;
    const version = legacyOrder.get(filename) || match[1];
    if (migrations.has(version)) throw new Error(`Versão de migração duplicada: ${version}.`);
    const content = (await fs.readFile(path.join(directory, filename), 'utf8')).replace(/\r\n/g, '\n');
    const down = version === '018' ? down018 : filename.replace(/\.up\.sql$/, '.down.sql');
    if (Number(match[1]) >= 27 && (down === filename || !filenames.includes(down))) {
      throw new Error(`A migração ${filename} requer arquivos .up.sql e .down.sql.`);
    }
    migrations.set(version, {
      version, filename, content,
      checksum: createHash('sha256').update(content).digest('hex'),
      down: down !== filename && filenames.includes(down) ? down : null
    });
  }
  return new Map([...migrations].sort(([left], [right]) => Number(left) - Number(right)));
}

async function inspectMigrations(pool) {
  const exists = await pool.request().query("SELECT OBJECT_ID(N'dbo.schema_migrations', N'U') AS id;");
  if (!exists.recordset[0].id) return new Map();
  const rows = await pool.request().query('SELECT version, filename, checksum_sha256 FROM dbo.schema_migrations;');
  return new Map(rows.recordset.map((row) => [row.version, row]));
}

function verifyRecord(migration, row) {
  if (row && (row.filename !== migration.filename || row.checksum_sha256 !== migration.checksum)) {
    throw new Error(`Arquivo ou checksum diverge da migração registrada ${migration.version}.`);
  }
}

async function applyMigrations(pool, versions, { dryRun = false, rollback = false } = {}) {
  const migrations = await loadMigrations();
  if (!versions.length || (rollback && versions.length !== 1)) {
    throw new Error('Informe as versões de migração. Rollback aceita uma única versão.');
  }
  for (const version of versions) {
    if (!migrations.has(version)) throw new Error(`Migração desconhecida: ${version}.`);
  }
  const selected = [...migrations.values()].filter(({ version }) => versions.includes(version));
  if (rollback && !selected[0].down) throw new Error('A migração selecionada não possui rollback.');

  if (dryRun) {
    const applied = await inspectMigrations(pool);
    return selected.map((migration) => {
      const row = applied.get(migration.version);
      verifyRecord(migration, row);
      return { step: migration.filename, status: row ? 'applied' : 'pending' };
    });
  }

  const transaction = pool.transaction();
  let rolledBack = false;
  transaction.on('rollback', () => { rolledBack = true; });
  await transaction.begin();
  try {
    await transaction.request().batch(`
      SET XACT_ABORT ON;
      DECLARE @lock int;
      EXEC @lock = sys.sp_getapplock @Resource = N'dbo.schema_migrations',
        @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000;
      IF @lock < 0 THROW 51000, 'Não foi possível bloquear as migrações.', 1;
      IF OBJECT_ID(N'dbo.schema_migrations', N'U') IS NULL
        CREATE TABLE dbo.schema_migrations (
          version varchar(20) NOT NULL PRIMARY KEY,
          filename nvarchar(260) NOT NULL,
          checksum_sha256 char(64) NOT NULL,
          applied_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
        );
    `);
    const rows = await transaction.request().query('SELECT version, filename, checksum_sha256 FROM dbo.schema_migrations;');
    const applied = new Map(rows.recordset.map((row) => [row.version, row]));
    const steps = [];
    for (const migration of selected) {
      const { version, filename, checksum, down } = migration;
      const row = applied.get(version);
      verifyRecord(migration, row);
      if (rollback && Number(version) >= 27 && [...applied.keys()].some((other) => Number(other) > Number(version))) {
        throw new Error('Reverta as versões posteriores antes desta migração.');
      }
      if (rollback ? !row && version !== '018' : row) {
        steps.push({ step: filename, status: 'skipped' });
        continue;
      }
      const content = rollback ? await fs.readFile(path.join(directory, down), 'utf8') : migration.content;
      const batches = content.split(/^\s*GO\s*$/gim).map((batch) => batch.trim()).filter(Boolean);
      for (const batch of batches) await transaction.request().batch(batch);
      const record = transaction.request().input('version', sql.VarChar(20), version);
      if (rollback) {
        await record.query('DELETE FROM dbo.schema_migrations WHERE version = @version;');
      } else {
        await record
          .input('filename', sql.NVarChar(260), filename)
          .input('checksum', sql.Char(64), checksum)
          .query('INSERT INTO dbo.schema_migrations (version, filename, checksum_sha256) VALUES (@version, @filename, @checksum);');
      }
      steps.push({ step: filename, status: rollback ? 'rolled-back' : 'ok', batches: batches.length });
    }
    await transaction.commit();
    return steps;
  } catch (error) {
    if (!rolledBack) await transaction.rollback().catch(() => {});
    throw error;
  }
}

module.exports = { applyMigrations, loadMigrations };
