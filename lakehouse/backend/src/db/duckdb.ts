import { DuckDBConnection, DuckDBInstance, DuckDBValue } from '@duckdb/node-api';
import { ensureLocalBuckets, getLocalStorageRoot, isLocalStorage } from './storage';

const minioEndpoint = process.env.MINIO_ENDPOINT || '127.0.0.1:9000';
const minioPort = process.env.MINIO_PORT;
const resolvedEndpoint = minioEndpoint.includes(':') || !minioPort
  ? minioEndpoint
  : `${minioEndpoint}:${minioPort}`;

const accessKey = process.env.MINIO_ACCESS_KEY || '';
const secretKey = process.env.MINIO_SECRET_KEY || '';
const useSsl = (process.env.MINIO_USE_SSL || 'false').toLowerCase() === 'true';
const duckThreads = Math.max(1, Number(process.env.DUCKDB_THREADS || 4));
const duckMemoryLimit = (process.env.DUCKDB_MEMORY_LIMIT || '2GB').replace(/[^0-9A-Za-z.]/g, '');

const MAX_CONCURRENT = Math.max(1, Number(process.env.DUCKDB_MAX_CONCURRENT || 6));
const MAX_QUEUE = Math.max(1, Number(process.env.DUCKDB_QUEUE_LIMIT || 40));
const QUERY_TIMEOUT_MS = Math.max(1000, Number(process.env.DUCKDB_QUERY_TIMEOUT_MS || 25000));

export const escapeSqlLiteral = (v: string) => v.replace(/'/g, "''");

let duckInstance: DuckDBInstance | null = null;
let duckConn: DuckDBConnection | null = null;
let initPromise: Promise<DuckDBConnection> | null = null;

async function initDuckDb(): Promise<DuckDBConnection> {
  if (duckConn) return duckConn;
  if (!isLocalStorage() && (!accessKey || !secretKey)) {
    throw new Error('Configure MINIO_ACCESS_KEY e MINIO_SECRET_KEY para armazenamento S3.');
  }
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  duckInstance = instance;

  if (isLocalStorage()) {
    ensureLocalBuckets();
    await conn.run(`
      SET threads=${duckThreads};
      SET memory_limit='${duckMemoryLimit}';
      SET enable_object_cache=true;
    `);
    console.log(
      `DuckDB configurado em modo STORAGE_BACKEND=local (${getLocalStorageRoot()}, threads=${duckThreads}, memory=${duckMemoryLimit}, maxConcurrent=${MAX_CONCURRENT})`
    );
  } else {
    await conn.run(`
      INSTALL httpfs;
      LOAD httpfs;
      SET threads=${duckThreads};
      SET memory_limit='${duckMemoryLimit}';
      SET s3_endpoint='${escapeSqlLiteral(resolvedEndpoint)}';
      SET s3_access_key_id='${escapeSqlLiteral(accessKey)}';
      SET s3_secret_access_key='${escapeSqlLiteral(secretKey)}';
      SET s3_use_ssl=${useSsl ? 'true' : 'false'};
      SET s3_url_style='path';
      SET enable_object_cache=true;
      SET enable_http_metadata_cache=true;
    `);
    console.log(
      `DuckDB httpfs configurado para S3 endpoint ${resolvedEndpoint} (threads=${duckThreads}, memory=${duckMemoryLimit}, maxConcurrent=${MAX_CONCURRENT})`
    );
  }

  try {
    await conn.run('SET lock_configuration=true;');
  } catch (lockErr) {
    console.warn('Aviso ao bloquear configurações do DuckDB:', (lockErr as Error).message);
  }

  duckConn = conn;
  return conn;
}

function getDuckConnection(): Promise<DuckDBConnection> {
  if (!initPromise) {
    initPromise = initDuckDb().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

// Dispara inicialização antecipada no boot do processo
void getDuckConnection().catch((err) => {
  console.error('Aviso na inicialização do DuckDB:', (err as Error).message);
});

export class DuckBusyError extends Error {
  readonly statusCode = 503;
  constructor(message = 'Motor analítico temporariamente sobrecarregado. Tente novamente em instantes.') {
    super(message);
    this.name = 'DuckBusyError';
  }
}

let activeQueries = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (activeQueries < MAX_CONCURRENT) {
    activeQueries += 1;
    return Promise.resolve();
  }
  if (waitQueue.length >= MAX_QUEUE) {
    return Promise.reject(new DuckBusyError());
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeQueries += 1;
      resolve();
    });
  });
}

function releaseSlot() {
  activeQueries = Math.max(0, activeQueries - 1);
  const next = waitQueue.shift();
  if (next) next();
}

export function getDuckStats() {
  return {
    active_queries: activeQueries,
    queued_queries: waitQueue.length,
    max_concurrent: MAX_CONCURRENT,
  };
}

/**
 * Executa consulta no DuckDB com controle de concorrência (semáforo) e timeout,
 * evitando exaustão de memória sob dezenas de usuários simultâneos.
 */
export async function runDuckQuery<T = Record<string, unknown>>(
  sql: string,
  ...args: unknown[]
): Promise<T[]> {
  await acquireSlot();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const conn = await getDuckConnection();
    const queryPromise = (async () => {
      const reader = args.length > 0
        ? await conn.runAndReadAll(sql, args as DuckDBValue[])
        : await conn.runAndReadAll(sql);
      const rows = reader.getRowObjectsJS();
      return Array.isArray(rows) ? (rows as T[]) : [];
    })();

    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new DuckBusyError(`Timeout na consulta DuckDB (${QUERY_TIMEOUT_MS}ms)`));
      }, QUERY_TIMEOUT_MS);
    });

    return await Promise.race([queryPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    releaseSlot();
  }
}

export async function closeDuck(): Promise<void> {
  try {
    if (duckConn) {
      duckConn.closeSync();
      duckConn = null;
    }
    if (duckInstance) {
      duckInstance.closeSync();
      duckInstance = null;
    }
    initPromise = null;
  } catch {
    // Ignora falha no encerramento
  }
}
