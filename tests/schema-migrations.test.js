'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { applyMigrations, loadMigrations } = require('../backend/scripts/schemaMigrations');

function fakePool({ exists = false, rows = [], failBatch = false } = {}) {
  const events = [];
  const request = {
    input(name, _type, value) { events.push([name, value]); return this; },
    async query(sql) {
      events.push(sql);
      if (sql.startsWith('SELECT OBJECT_ID')) return { recordset: [{ id: exists ? 1 : null }] };
      return { recordset: rows };
    },
    async batch(sql) {
      events.push(sql);
      if (failBatch && !sql.includes('sp_getapplock')) throw new Error('falha SQL');
    }
  };
  const transaction = {
    on() {},
    request: () => request,
    async begin() { events.push('begin'); },
    async commit() { events.push('commit'); },
    async rollback() { events.push('rollback'); }
  };
  return { request: () => request, transaction: () => transaction, events };
}

test('as versões 023 mantêm os nomes históricos e ordem determinística', async () => {
  const migrations = await loadMigrations();
  assert.deepEqual([...migrations.keys()].filter((version) => version.startsWith('023')), ['023.1', '023.2']);
  assert.equal(migrations.get('023.1').filename, '023_add_partial_schedule_json.sql');
  assert.equal(migrations.get('023.2').filename, '023_create_lakehouse_catalog.sql');
  assert.equal(migrations.get('018').down, '018_rollback_access_groups.sql');
});

test('consulta de migrações em banco sem histórico não grava a tabela de controle', async () => {
  const pool = fakePool();
  const result = await applyMigrations(pool, ['023.2', '023.1'], { dryRun: true });
  assert.deepEqual(result.map(({ status }) => status), ['pending', 'pending']);
  assert.equal(pool.events.length, 1);
  assert.match(pool.events[0], /^SELECT OBJECT_ID/);
});

test('checksum registrado impede reaplicação e rejeita alterações no arquivo', async () => {
  const migration = (await loadMigrations()).get('023.1');
  const row = { version: migration.version, filename: migration.filename, checksum_sha256: migration.checksum };
  const pool = fakePool({ rows: [row] });
  const [result] = await applyMigrations(pool, ['023.1']);
  assert.equal(result.status, 'skipped');
  assert.equal(pool.events.at(-1), 'commit');
  assert.ok(!pool.events.some((event) => String(event).startsWith('INSERT INTO')));

  const changed = fakePool({ rows: [{ ...row, checksum_sha256: 'alterado' }] });
  await assert.rejects(applyMigrations(changed, ['023.1']), /checksum diverge/);
  assert.equal(changed.events.at(-1), 'rollback');
});

test('erro no SQL reverte antes de registrar a versão', async () => {
  const pool = fakePool({ failBatch: true });
  await assert.rejects(applyMigrations(pool, ['023.1']), /falha SQL/);
  assert.equal(pool.events.at(-1), 'rollback');
  assert.ok(!pool.events.some((event) => String(event).startsWith('INSERT INTO')));
});
