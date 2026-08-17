const path = require('node:path');
const sql = require('mssql');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env'), quiet: true });

let poolPromise = null;

/** Separa servidor, instância e porta aceitando os formatos usuais do SQL Server. */
function parseServerAddress(address) {
  const value = String(address || '').trim();
  const result = { server: value, options: {} };

  if (value.includes('\\')) {
    const [server, instanceName] = value.split('\\', 2);
    result.server = server;
    result.options.instanceName = instanceName;
    return result;
  }

  const portMatch = value.match(/^(.*?)[,:](\d+)$/);
  if (portMatch) {
    result.server = portMatch[1];
    result.port = Number(portMatch[2]);
  }

  return result;
}

/** Monta a configuração sem expor valores sensíveis fora deste módulo. */
function createDatabaseConfig() {
  const required = ['SQL_SERVER', 'SQL_DATABASE', 'SQL_USER', 'SQL_PASSWORD'];
  const missing = required.filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Configuração do banco incompleta: ${missing.join(', ')}`);

  const address = parseServerAddress(process.env.SQL_SERVER);
  return {
    server: address.server,
    ...(address.port ? { port: address.port } : {}),
    database: process.env.SQL_DATABASE,
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    connectionTimeout: 15000,
    requestTimeout: 30000,
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    options: {
      encrypt: process.env.SQL_ENCRYPT === 'true',
      trustServerCertificate: process.env.SQL_TRUST_SERVER_CERTIFICATE !== 'false',
      enableArithAbort: true,
      ...address.options
    }
  };
}

/** Retorna um pool compartilhado; conexões simultâneas reutilizam a mesma promessa. */
function getPool() {
  if (!poolPromise) {
    const pool = new sql.ConnectionPool(createDatabaseConfig());
    pool.on('error', () => { poolPromise = null; });
    poolPromise = pool.connect().catch((error) => {
      poolPromise = null;
      throw error;
    });
  }
  return poolPromise;
}

/** Fecha o pool durante desligamentos controlados ou testes. */
async function closePool() {
  if (!poolPromise) return;
  const pool = await poolPromise.catch(() => null);
  poolPromise = null;
  if (pool) await pool.close();
}

module.exports = { sql, getPool, closePool, createDatabaseConfig };
