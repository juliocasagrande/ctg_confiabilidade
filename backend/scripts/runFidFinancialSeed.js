'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });
const { getPool, closePool } = require('../config/database');
const { parseFinancialWorkbookBuffer, importFinancialSeedToSql } = require('../services/fidFinancialImportService');

async function main(args = process.argv.slice(2)) {
  const dryRun = args.includes('--dry-run');
  const fileArg = args.find((arg) => !arg.startsWith('--'));
  const xlsxPath = fileArg
    ? path.resolve(fileArg)
    : path.join(__dirname, '..', '..', 'Ajustes', 'Base_Financeira_FID_Revisada_BD.xlsx');

  const buffer = await fs.readFile(xlsxPath);
  const parsed = await parseFinancialWorkbookBuffer(buffer);

  console.log('Arquivo:', xlsxPath);
  console.log('SHA-256:', parsed.hash_carga);
  console.log('Resumo:', parsed.summary);
  if (parsed.warnings.length) console.warn('Avisos:', parsed.warnings);
  if (!parsed.valid) {
    console.error('Erros de validação:', parsed.errors);
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    console.log('Dry-run concluído com sucesso. Nenhuma alteração gravada.');
    return;
  }

  try {
    const pool = await getPool();
    const result = await importFinancialSeedToSql(pool, parsed, {
      actor: process.env.USERNAME || 'SEED_CLI',
      motivo: `Seed AjI via CLI (${path.basename(xlsxPath)})`
    });
    console.log('Seed AjI aplicado com sucesso:', result.counts);
  } finally {
    await closePool();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Falha no seed AjI:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { main };
