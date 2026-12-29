import fs from 'node:fs';
import path from 'node:path';
import express, { NextFunction, Request, Response } from 'express';
import compression from 'compression';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '..', '..', '.env') });
dotenv.config();

import { pgPool } from './db/postgres';
import { closeEngineeringSql, queryEngineeringSql, usesEngineeringSql } from './db/engineeringSql';
import { closeDuck, getDuckStats } from './db/duckdb';
import { getLocalStorageRoot, getStorageBackend, isLocalStorage } from './db/storage';
import { requireAuth } from './middleware/auth.middleware';
import { assetsRouter } from './routes/assets.routes';
import { authRouter } from './routes/auth.routes';
import { lakehouseRouter } from './routes/lakehouse.routes';
import { externalReadRouter } from './routes/external-read.routes';
import { tagsRouter } from './routes/tags.routes';
import { telemetryRouter } from './routes/telemetry.routes';
import { ensureAuthSchemaAndSeed, getAuthConfig } from './services/auth.service';
import { ensureCatalogSchema } from './services/catalog.service';
import { ensureLakehouseSchema } from './services/lakehouse.service';
import { ensureMLOpsSchemaAndSeed } from './services/mlops.service';
import { getTelemetryStreamStats, stopTelemetryBroadcaster } from './services/telemetry-broadcaster';
import { createRateLimiter } from './utils/security';

const app = express();
const port = Number(process.env.PORT || 4000);
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS || 1500);

app.disable('x-powered-by');
app.set('trust proxy', 1);

const corsOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const defaultDevOrigins =
  process.env.NODE_ENV === 'production' ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173'];
const allowedOrigins = corsOrigins.length > 0 ? corsOrigins : defaultDevOrigins;

app.use(
  cors(
    allowedOrigins.length > 0
      ? { origin: allowedOrigins, credentials: true }
      : { origin: false }
  )
);

app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// FinOps (egress): compressão gzip/deflate das respostas JSON (catálogo de ~4.4k tags, exports).
// SSE é excluído para não bufferizar o stream de telemetria em tempo real.
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.path.endsWith('/stream') || req.path.endsWith('/live')) return false;
      const accept = String(req.headers.accept || '');
      if (accept.includes('text/event-stream')) return false;
      return compression.filter(req, res);
    },
  })
);
app.use(express.json({ limit: '1mb' }));

let totalHttpRequests = 0;
let totalHttpDurationMs = 0;
let totalSlowRequests = 0;

// Observabilidade: métricas e log estruturado de requisições lentas (SLO de latência da API)
app.use((req: Request, res: Response, next: NextFunction) => {
  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (!req.path.endsWith('/stream') && !req.path.endsWith('/live') && req.path !== '/metrics') {
      totalHttpRequests += 1;
      totalHttpDurationMs += durationMs;
    }
    if (durationMs >= SLOW_REQUEST_MS && !req.path.endsWith('/stream') && !req.path.endsWith('/live')) {
      totalSlowRequests += 1;
      console.warn(
        JSON.stringify({
          level: 'warn',
          msg: 'slow_request',
          method: req.method,
          path: req.path,
          status: res.statusCode,
          duration_ms: Math.round(durationMs),
        })
      );
    }
  });
  next();
});

function isPrivateOrLoopbackIp(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/, '').toLowerCase();
  return (
    clean === '127.0.0.1' ||
    clean === '::1' ||
    clean.startsWith('10.') ||
    clean.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(clean)
  );
}

app.get('/metrics', (req: Request, res: Response) => {
  const metricsToken = (process.env.METRICS_TOKEN || '').trim();
  if (metricsToken) {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${metricsToken}`) {
      return res.status(401).json({ error: 'Não autorizado' });
    }
  } else if (!isPrivateOrLoopbackIp(req.ip || '')) {
    return res.status(403).json({ error: 'Acesso restrito à rede interna' });
  }
  const mem = process.memoryUsage();
  const sse = getTelemetryStreamStats();
  const duck = getDuckStats();
  res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
  res.send(
    [
      `# TYPE lakehouse_http_requests_total counter`,
      `lakehouse_http_requests_total ${totalHttpRequests}`,
      `# TYPE lakehouse_http_request_duration_ms_sum counter`,
      `lakehouse_http_request_duration_ms_sum ${Math.round(totalHttpDurationMs)}`,
      `# TYPE lakehouse_http_slow_requests_total counter`,
      `lakehouse_http_slow_requests_total ${totalSlowRequests}`,
      `# TYPE lakehouse_sse_subscribers gauge`,
      `lakehouse_sse_subscribers ${sse.subscribers}`,
      '# TYPE lakehouse_sse_slow_disconnects_total counter',
      `lakehouse_sse_slow_disconnects_total ${sse.slow_disconnects}`,
      ...(!usesEngineeringSql() ? [
      `# TYPE lakehouse_pg_pool_total gauge`,
      `lakehouse_pg_pool_total ${pgPool.totalCount}`,
      `# TYPE lakehouse_pg_pool_idle gauge`,
      `lakehouse_pg_pool_idle ${pgPool.idleCount}`,
      `# TYPE lakehouse_pg_pool_waiting gauge`,
      `lakehouse_pg_pool_waiting ${pgPool.waitingCount}`,
      ] : []),
      `# TYPE lakehouse_duckdb_active_queries gauge`,
      `lakehouse_duckdb_active_queries ${duck.active_queries}`,
      `# TYPE lakehouse_duckdb_queued_queries gauge`,
      `lakehouse_duckdb_queued_queries ${duck.queued_queries}`,
      `# TYPE process_resident_memory_bytes gauge`,
      `process_resident_memory_bytes ${mem.rss}`,
      `# TYPE process_uptime_seconds gauge`,
      `process_uptime_seconds ${Math.round(process.uptime())}`,
      '',
    ].join('\n')
  );
});

app.get('/health', async (_req: Request, res: Response) => {
  const sqlServer = usesEngineeringSql();
  let databaseOk = false;
  let minioOk = false;

  try {
    if (sqlServer) await queryEngineeringSql('SELECT TOP (1) TAG_ID FROM dbo.ENG_LAKEHOUSE_TAGS', {}, 3000);
    else await pgPool.query('SELECT 1');
    databaseOk = true;
  } catch {
    databaseOk = false;
  }

  if (isLocalStorage()) {
    try {
      minioOk = fs.existsSync(getLocalStorageRoot());
    } catch {
      minioOk = false;
    }
  } else {
    try {
      const minioEndpoint = process.env.MINIO_ENDPOINT || '127.0.0.1';
      const minioPort = process.env.MINIO_PORT || '9000';
      const target = minioEndpoint.includes(':') ? minioEndpoint : `${minioEndpoint}:${minioPort}`;
      const resp = await fetch(`http://${target}/minio/health/live`, {
        signal: AbortSignal.timeout(2000),
      });
      minioOk = resp.ok;
    } catch {
      minioOk = false;
    }
  }

  res.status(databaseOk ? 200 : 503).json({
    status: databaseOk ? 'ok' : 'degraded',
    service: 'lakehouse-backend-api',
    storage_backend: getStorageBackend(),
    uptime_sec: Math.round(process.uptime()),
    services: {
      api: true,
      [sqlServer ? 'sqlserver' : 'postgres']: databaseOk,
      minio: minioOk,
      storage: minioOk,
      duckdb: true,
    },
    ...(!sqlServer ? { pg_pool: {
      total: pgPool.totalCount,
      idle: pgPool.idleCount,
      waiting: pgPool.waitingCount,
    } } : {}),
    duckdb: getDuckStats(),
    sse: getTelemetryStreamStats(),
  });
});

const apiRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: Number(process.env.API_RATE_LIMIT_PER_MIN || 300),
  keyPrefix: 'api',
});

app.use('/internal/read-v1', externalReadRouter);
app.use('/api', apiRateLimiter);
app.use('/api/auth', authRouter);

// Rotas principais (Especificação v2)
app.use('/api/assets', assetsRouter);
app.use('/api/tags', tagsRouter);
app.use('/api/telemetry', requireAuth, telemetryRouter);
app.use('/api/lakehouse', lakehouseRouter);

// Aliases v1 para compatibilidade
app.use('/api/v1/plants', assetsRouter);
app.use('/api/v1/tags', tagsRouter);
app.use('/api/v1/telemetry', requireAuth, telemetryRouter);

// Handler final de erros não tratados (evita vazar stack traces)
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Erro não tratado na API:', err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Erro interno' });
});

async function bootstrap() {
  if (usesEngineeringSql()) {
    if (getAuthConfig().auth_mode !== 'CTG_PROXY') {
      throw new Error('A integração com o SQL Server da Engenharia exige AUTH_MODE=CTG_PROXY.');
    }
    const tables: Record<string, string> = require('../../database/sql-server-tables.json');
    const missing = await queryEngineeringSql<{ name: string }>(`
      SELECT [value] AS name FROM OPENJSON(@tables)
      WHERE OBJECT_ID(N'dbo.' + [value], N'U') IS NULL
    `, { tables: JSON.stringify(Object.values(tables)) });
    if (missing.length) throw new Error(`Tabelas do Lakehouse ausentes em dbo: ${missing.map(row => row.name).join(', ')}`);
  }
  // Executa as migrações de forma SEQUENCIAL: todas alteram tabelas compartilhadas
  // (tag_catalog, enterprise...) e rodá-las em paralelo pode gerar deadlocks de DDL.
  await ensureAuthSchemaAndSeed();
  await ensureCatalogSchema();
  await ensureLakehouseSchema();
  await ensureMLOpsSchemaAndSeed();

  const onListening = () => {
    console.log(`Backend API industrial rodando na porta ${port}`);
  };
  const bindHost = process.env.LAKEHOUSE_BIND_HOST;
  const server = bindHost ? app.listen(port, bindHost, onListening) : app.listen(port, onListening);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Recebido ${signal}; encerrando backend de forma graciosa...`);
    stopTelemetryBroadcaster();
    server.close(() => {
      Promise.allSettled([pgPool.end(), closeEngineeringSql(), closeDuck()]).finally(() => process.exit(0));
    });
    // Força saída se conexões SSE mantiverem o servidor aberto
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('Falha ao inicializar esquema do banco:', err);
  process.exit(1);
});
