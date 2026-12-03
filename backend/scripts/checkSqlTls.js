'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { sql, createDatabaseConfig } = require('../config/database');

async function checkSqlTls({ enable = false } = {}) {
  const config = createDatabaseConfig();
  config.options = { ...config.options, encrypt: true, trustServerCertificate: false };
  config.pool = { max: 1, min: 0, idleTimeoutMillis: 1000 };
  config.connectionTimeout = 10000;
  config.requestTimeout = 10000;
  const pool = new sql.ConnectionPool(config);
  try {
    await pool.connect();
    const result = await pool.request().query('SELECT encrypt_option FROM sys.dm_exec_connections WHERE session_id = @@SPID;');
    if (result.recordset[0]?.encrypt_option !== 'TRUE') throw Object.assign(new Error('TLS não confirmado.'), { code: 'TLS_NOT_CONFIRMED' });
    if (enable) {
      const envPath = path.resolve(__dirname, '..', '..', '.env');
      let text = await fs.readFile(envPath, 'utf8');
      const newline = text.includes('\r\n') ? '\r\n' : '\n';
      for (const [name, value] of [['SQL_ENCRYPT', 'true'], ['SQL_TRUST_SERVER_CERTIFICATE', 'false']]) {
        const pattern = new RegExp('^\\s*' + name + '\\s*=.*$', 'gm');
        text = pattern.test(text) ? text.replace(pattern, name + '=' + value) : text + newline + name + '=' + value + newline;
      }
      const temporary = envPath + '.' + crypto.randomUUID() + '.tmp';
      try {
        await fs.writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, envPath);
      } finally { await fs.unlink(temporary).catch(() => {}); }
    }
    return { certificateValidated: true, encrypted: true, configurationUpdated: enable };
  } finally { await pool.close().catch(() => {}); }
}

if (require.main === module) checkSqlTls({ enable: process.argv.includes('--enable') })
  .then(result => console.log(JSON.stringify(result)))
  .catch(error => {
    const code = error.originalError?.cause?.code || error.originalError?.code || error.code || error.name;
    console.error('Não foi possível validar TLS do SQL Server. Configuração preservada. Código:', code);
    process.exitCode = 1;
  });
module.exports = { checkSqlTls };
