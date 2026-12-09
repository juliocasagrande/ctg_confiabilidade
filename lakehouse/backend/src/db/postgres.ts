import { Pool } from 'pg';

export const pgPool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 20),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS || 15000),
  // Observabilidade: identifica as conexões da API em pg_stat_activity
  application_name: 'lakehouse-backend-api',
  keepAlive: true,
});

pgPool.on('error', (err) => {
  console.error('Erro inesperado no pool do PostgreSQL:', err);
});
