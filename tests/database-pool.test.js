const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const vm = require('node:vm');
function database({ fail = false } = {}) {
  const pools = []; const env = { SQL_SERVER: 'test.invalid,1433', SQL_DATABASE: 'test', SQL_USER: 'test', SQL_PASSWORD: 'fixture-only' };
  class Pool { constructor(config) { this.config = config; this.handlers = {}; this.closed = 0; pools.push(this); }
    on(name, fn) { this.handlers[name] = fn; } connect() { if (fail) { fail = false; return Promise.reject(Error('offline')); } return Promise.resolve(this); }
    async close() { this.closed++; }
  }
  const context = { module: { exports: {} }, __dirname, process: { env }, console: { error() {} }, require: name =>
    name === 'node:path' ? path : name === 'mssql' ? { ConnectionPool: Pool } : { config() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../backend/config/database.js'), 'utf8'), context);
  return { ...context.module.exports, pools, env };
}
test('padrão SQL valida certificado e mantém configuração explícita de ambiente legado', () => {
  const db = database(); let config = db.createDatabaseConfig();
  assert.equal(config.options.encrypt, true); assert.equal(config.options.trustServerCertificate, false); assert.equal(config.port, 1433);
  db.env.SQL_ENCRYPT = 'false'; db.env.SQL_TRUST_SERVER_CERTIFICATE = 'true'; config = db.createDatabaseConfig();
  assert.equal(config.options.encrypt, false); assert.equal(config.options.trustServerCertificate, true);
});
test('erros de conexão recuperáveis não criam pools extras e o desligamento fecha o pool', async () => {
  const db = database(); const [a, b] = await Promise.all([db.getPool(), db.getPool()]); assert.equal(a, b);
  a.handlers.error({ code: 'ESOCKET' }); assert.equal(await db.getPool(), a); assert.equal(db.pools.length, 1);
  await db.closePool(); assert.equal(a.closed, 1); assert.notEqual(await db.getPool(), a); await db.closePool();
});
test('falha inicial fecha o pool incompleto e permite uma nova tentativa', async () => {
  const db = database({ fail: true }); await assert.rejects(db.getPool()); assert.equal(db.pools[0].closed, 1);
  const pool = await db.getPool(); assert.equal(db.pools.length, 2); await db.closePool(); assert.equal(pool.closed, 1);
});
