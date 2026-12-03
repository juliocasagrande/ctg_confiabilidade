const path = require('node:path');
const fs = require('node:fs');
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

  const parsedMax = Number(process.env.SQL_POOL_MAX);
  const parsedMin = Number(process.env.SQL_POOL_MIN);
  const parsedRequestTimeout = Number(process.env.SQL_REQUEST_TIMEOUT_MS);
  const poolMax = Number.isFinite(parsedMax) ? Math.min(100, Math.max(5, Math.trunc(parsedMax))) : 20;
  const poolMin = Number.isFinite(parsedMin) ? Math.min(poolMax, Math.max(0, Math.trunc(parsedMin))) : 2;
  const requestTimeout = Number.isFinite(parsedRequestTimeout)
    ? Math.min(300000, Math.max(5000, Math.trunc(parsedRequestTimeout)))
    : 30000;

  const address = parseServerAddress(process.env.SQL_SERVER);
  return {
    server: address.server,
    ...(address.port ? { port: address.port } : {}),
    database: process.env.SQL_DATABASE,
    user: process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    connectionTimeout: 15000,
    requestTimeout,
    pool: { max: poolMax, min: poolMin, idleTimeoutMillis: 30000 },
    options: {
      encrypt: process.env.SQL_ENCRYPT !== 'false',
      trustServerCertificate: process.env.SQL_TRUST_SERVER_CERTIFICATE === 'true',
      enableArithAbort: true,
      cryptoCredentialsDetails: {
        minVersion: 'TLSv1.2',
        ...(process.env.SQL_CA_CERT_PATH ? { ca: fs.readFileSync(path.resolve(__dirname, '..', '..', process.env.SQL_CA_CERT_PATH)) } : {})
      },
      ...(process.env.SQL_TLS_SERVER_NAME ? { serverName: process.env.SQL_TLS_SERVER_NAME } : {}),
      ...address.options
    }
  };
}

/** Retorna um pool compartilhado; conexões simultâneas reutilizam a mesma promessa. */
function getPool() {
  if (!poolPromise) {
    const pool = new sql.ConnectionPool(createDatabaseConfig());
    // O driver recupera conexões defeituosas no mesmo pool.
    pool.on('error', error => console.error('Erro no pool SQL:', error.code || 'SQL_ERROR'));
    const connection = pool.connect().catch(async (error) => {
      if (poolPromise === connection) poolPromise = null;
      await pool.close().catch(() => {});
      throw error;
    });
    poolPromise = connection;
  }
  return poolPromise;
}

/** Fecha o pool durante desligamentos controlados ou testes. */
async function closePool() {
  if (!poolPromise) return;
  const connection = poolPromise;
  poolPromise = null;
  const pool = await connection.catch(() => null);
  if (pool) await pool.close();
}

module.exports = { sql, getPool, closePool, createDatabaseConfig };
