'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
if (!process.env.SQL_REQUEST_TIMEOUT_MS) process.env.SQL_REQUEST_TIMEOUT_MS = '180000';
const { getPool, closePool } = require('../config/database');
const { applyMigrations } = require('./schemaMigrations');

async function main(args = process.argv.slice(2)) {
  const versions = args.filter((value) => /^\d{3,}(?:\.\d+)?$/.test(value));
  const dryRun = args.includes('--dry-run');
  const rollback = args.includes('--rollback');
  const validFlags = ['--dry-run', '--rollback', '--confirm-prod'];
  if (versions.length + args.filter((value) => validFlags.includes(value)).length !== args.length || !versions.length) {
    throw new Error('Uso: npm run db:migrate -- <versão...> [--dry-run] [--rollback] [--confirm-prod]');
  }
  try {
    const pool = await getPool();
    const { recordset } = await pool.request().query('SELECT DB_NAME() AS name;');
    if (!dryRun && !/teste|homolog|dev|stage/i.test(recordset[0].name) && !args.includes('--confirm-prod')) {
      throw new Error('Confirme backup e janela de produção com --confirm-prod.');
    }
    console.table(await applyMigrations(pool, versions, { dryRun, rollback }));
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Falha na migração:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
