'use strict';

const fs = require('node:fs');
const path = require('node:path');

require('dotenv').config({ path: path.resolve(__dirname, '..', '..', '.env'), quiet: true });
if (!process.env.SQL_REQUEST_TIMEOUT_MS) process.env.SQL_REQUEST_TIMEOUT_MS = '180000';

const { closePool } = require('../config/database');
const { runSapMaintenanceImport } = require('../services/sapMaintenanceSyncService');

const LOG_FILE = path.resolve(__dirname, '..', '..', 'logs', 'sap-maintenance-sync.log');

function createLogger() {
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const write = (level, message) => {
    const line = `${new Date().toISOString()} [${level}] ${message}`;
    if (level === 'ERROR') console.error(line);
    else if (level === 'WARN') console.warn(line);
    else console.log(line);
    try {
      fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf8');
    } catch (_) {
      // Ignora erro de escrita no arquivo de log para não abortar o sync
    }
  };
  return {
    log: (msg) => write('INFO', msg),
    warn: (msg) => write('WARN', msg),
    error: (msg) => write('ERROR', msg)
  };
}

function parseCliArgs(argv) {
  const opts = { importDir: null, downloadFromSap: false, headed: false, dryRun: false, deleteAfterSync: true };
  for (const arg of argv) {
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--keep-files') opts.deleteAfterSync = false;
    else if (arg === '--download') opts.downloadFromSap = true;
    else if (arg === '--headed') opts.headed = true;
    else if (arg.startsWith('--dir=')) opts.importDir = arg.slice('--dir='.length).replace(/^["']|["']$/g, '');
  }
  return opts;
}

if (require.main === module) {
  const logger = createLogger();
  const opts = parseCliArgs(process.argv.slice(2));

  runSapMaintenanceImport({ ...opts, logger })
    .then(async () => {
      await closePool();
    })
    .catch(async (err) => {
      logger.error(`[SAP Sync] Falha na atualização: ${err?.stack || err?.message || err}`);
      await closePool().catch(() => {});
      process.exitCode = 1;
    });
}

module.exports = { parseCliArgs };
