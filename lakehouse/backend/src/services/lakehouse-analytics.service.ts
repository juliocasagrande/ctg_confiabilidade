import fs from 'node:fs';
import { runDuckQuery, escapeSqlLiteral } from '../db/duckdb';
import { queryLakehouseRows } from '../db/engineeringSql';
import { storageUri, ensureStorageParentDir, isLocalStorage, isSafePublishedModelUri } from '../db/storage';
import { isSafeModelName, assertReadOnlyDuckSql } from '../utils/security';

export function execDuckSql(sql: string): Promise<Record<string, unknown>[]> {
  return runDuckQuery<Record<string, unknown>>(sql);
}

// Evita recriar todas as views (e consultar o catálogo de modelos) a cada preview do SQL Studio
const DUCK_VIEWS_TTL_MS = 30000;

let duckViewsRefreshedAt = 0;

let duckViewsInFlight: Promise<void> | null = null;

export function invalidateDuckWorkspaceViews() {
  duckViewsRefreshedAt = 0;
}

export async function ensureDuckWorkspaceViews(): Promise<void> {
  if (Date.now() - duckViewsRefreshedAt < DUCK_VIEWS_TTL_MS) return;
  if (!duckViewsInFlight) {
    duckViewsInFlight = refreshDuckWorkspaceViews()
      .then(() => {
        duckViewsRefreshedAt = Date.now();
      })
      .finally(() => {
        duckViewsInFlight = null;
      });
  }
  return duckViewsInFlight;
}

async function refreshDuckWorkspaceViews(): Promise<void> {
  const baseViews: [string, string][] = [
    ['bronze_raw', `SELECT * FROM read_parquet('${escapeSqlLiteral(storageUri('bronze', 'plant=*/unit=*/*/*/*/*.parquet'))}', hive_partitioning = true)`],
    ['silver_telemetry', `SELECT * FROM read_parquet('${escapeSqlLiteral(storageUri('silver', 'plant=*/unit=*/*/*/*/telemetry.parquet'))}', hive_partitioning = true)`],
    ['gold_hourly_kpis', `SELECT * FROM read_parquet('${escapeSqlLiteral(storageUri('gold', 'plant=*/unit=*/*/*/*/hourly_kpis.parquet'))}', hive_partitioning = true)`],
  ];

  for (const [viewName, selectSql] of baseViews) {
    try {
      await execDuckSql(`CREATE OR REPLACE VIEW ${viewName} AS ${selectSql};`);
    } catch {
      // Bucket ainda pode estar vazio (ex.: silver/gold antes da primeira materialização)
    }
  }

  const models = await queryLakehouseRows(
    'SELECT model_name, materialization, sql_query, last_publish_uri FROM medallion_models ORDER BY model_id ASC',
    'SELECT MODEL_NAME, MATERIALIZATION, SQL_QUERY, LAST_PUBLISH_URI FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION ORDER BY MODEL_ID ASC'
  );
  for (const m of models) {
    const safeName = String(m.model_name || '').trim();
    if (!isSafeModelName(safeName)) continue;
    try {
      if (
        m.materialization === 'TABLE' &&
        typeof m.last_publish_uri === 'string' &&
        isSafePublishedModelUri(m.last_publish_uri)
      ) {
        await execDuckSql(
          `CREATE OR REPLACE VIEW ${safeName} AS SELECT * FROM read_parquet('${escapeSqlLiteral(m.last_publish_uri)}');`
        );
      } else {
        const cleanSql = assertReadOnlyDuckSql(String(m.sql_query || ''));
        await execDuckSql(`CREATE OR REPLACE VIEW ${safeName} AS ${cleanSql};`);
      }
    } catch {
      // Ignora view dependente de camada ainda vazia ou inválida
    }
  }
}

export function assertReadOnlySelect(rawSql: string): string {
  return assertReadOnlyDuckSql(rawSql);
}

function serializeDuckValue(val: unknown): unknown {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'bigint') return Number(val);
  return val;
}

export async function previewDuckSql(rawSql: string) {
  const cleanSql = assertReadOnlySelect(rawSql);
  await ensureDuckWorkspaceViews();

  const limitedSql = /\bLIMIT\b/i.test(cleanSql)
    ? cleanSql
    : `SELECT * FROM (${cleanSql}) AS _preview LIMIT 200`;

  const t0 = Date.now();
  const rawRows = await execDuckSql(limitedSql);
  const durationMs = Date.now() - t0;

  const columns = rawRows.length > 0 ? Object.keys(rawRows[0]) : [];
  const rows = rawRows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const k of columns) {
      out[k] = serializeDuckValue(r[k]);
    }
    return out;
  });

  return {
    columns,
    rows,
    row_count: rows.length,
    duration_ms: durationMs,
  };
}

export async function writeDuckParquetAtomically(selectSql: string, targetUri: string): Promise<void> {
  ensureStorageParentDir(targetUri);
  if (isLocalStorage() && !targetUri.startsWith('s3://')) {
    const tmpUri = `${targetUri}.tmp.${process.pid}.${Date.now()}.parquet`;
    try {
      await execDuckSql(`COPY (${selectSql}) TO '${escapeSqlLiteral(tmpUri)}' (FORMAT PARQUET, CODEC 'ZSTD');`);
      fs.renameSync(tmpUri, targetUri);
    } catch (err) {
      try {
        if (fs.existsSync(tmpUri)) fs.unlinkSync(tmpUri);
      } catch {
        // Ignora falha ao limpar temporário
      }
      throw err;
    }
    return;
  }
  await execDuckSql(`COPY (${selectSql}) TO '${escapeSqlLiteral(targetUri)}' (FORMAT PARQUET, CODEC 'ZSTD');`);
}
