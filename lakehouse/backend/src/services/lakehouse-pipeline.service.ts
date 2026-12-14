import { runDuckQuery, escapeSqlLiteral } from '../db/duckdb';
import { storageUri, toDuckPath } from '../db/storage';
import { materializeMedallionModel } from './lakehouse-models.service';
import { execDuckSql, invalidateDuckWorkspaceViews, writeDuckParquetAtomically } from './lakehouse-analytics.service';
import crypto from 'node:crypto';
import { queryLakehouseRows } from '../db/engineeringSql';

function isNativePipelineEngine(): boolean {
  const mode = String(process.env.PIPELINE_ENGINE || 'native').trim().toLowerCase();
  return mode !== 'dagster';
}

function getDagsterUrl(): string {
  return String(process.env.DAGSTER_URL || 'http://127.0.0.1:3030').trim().replace(/\/+$/, '');
}

async function queryDuckSafe(sql: string): Promise<Record<string, unknown>[]> {
  try {
    return await runDuckQuery<Record<string, unknown>>(sql);
  } catch {
    return [];
  }
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

/**
 * FinOps: o resumo Medallion faz varreduras completas (COUNT/DISTINCT/MIN/MAX) em todos os
 * Parquet de Bronze/Silver/Gold no object storage. Sem cache, cada abertura de painel ou
 * polling do frontend dispara 4 full scans no S3. Cache TTL + deduplicação de chamadas em voo.
 */
const MEDALLION_SUMMARY_TTL_MS = Math.max(0, Number(process.env.MEDALLION_SUMMARY_TTL_MS || 120000));

let medallionSummaryCache: { at: number; value: Awaited<ReturnType<typeof computeMedallionSummary>> } | null = null;

let medallionSummaryInFlight: Promise<Awaited<ReturnType<typeof computeMedallionSummary>>> | null = null;

export function invalidateMedallionSummaryCache() {
  medallionSummaryCache = null;
}

export async function getMedallionSummary() {
  if (medallionSummaryCache && Date.now() - medallionSummaryCache.at < MEDALLION_SUMMARY_TTL_MS) {
    return medallionSummaryCache.value;
  }
  if (!medallionSummaryInFlight) {
    medallionSummaryInFlight = computeMedallionSummary()
      .then((value) => {
        medallionSummaryCache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        medallionSummaryInFlight = null;
      });
  }
  return medallionSummaryInFlight;
}

async function computeMedallionSummary() {
  const nativePipeline = isNativePipelineEngine();
  const dagsterUrl = getDagsterUrl();
  const bronzeGlob = escapeSqlLiteral(storageUri('bronze', 'plant=*/unit=*/*/*/*/*.parquet'));
  const silverGlob = escapeSqlLiteral(storageUri('silver', 'plant=*/unit=*/*/*/*/telemetry.parquet'));
  const goldGlob = escapeSqlLiteral(storageUri('gold', 'plant=*/unit=*/*/*/*/hourly_kpis.parquet'));
  const [bronzeRows, silverRows, goldRows, goldSample, dagsterOnline] = await Promise.all([
    queryDuckSafe(`
    SELECT
      COUNT(*)::BIGINT AS total_rows,
      APPROX_COUNT_DISTINCT(tag_id)::BIGINT AS distinct_tags,
      MIN(event_time_utc) AS min_time,
      MAX(event_time_utc) AS max_time,
      ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS good_quality_pct
    FROM read_parquet('${bronzeGlob}', hive_partitioning = true);
    `),
    queryDuckSafe(`
    SELECT
      COUNT(*)::BIGINT AS total_rows,
      APPROX_COUNT_DISTINCT(tag_id)::BIGINT AS distinct_tags,
      MIN(event_time_utc) AS min_time,
      MAX(event_time_utc) AS max_time,
      ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS good_quality_pct
    FROM read_parquet('${silverGlob}', hive_partitioning = true);
    `),
    queryDuckSafe(`
    SELECT
      COUNT(*)::BIGINT AS total_rows,
      APPROX_COUNT_DISTINCT(tag_id)::BIGINT AS distinct_tags,
      MIN(bucket_hour_utc) AS min_time,
      MAX(bucket_hour_utc) AS max_time,
      ROUND(AVG(good_quality_pct), 2) AS good_quality_pct
    FROM read_parquet('${goldGlob}', hive_partitioning = true);
    `),
    queryDuckSafe(`
    SELECT
      tag_id,
      bucket_hour_utc,
      sample_count,
      ROUND(avg_value, 4) AS avg_value,
      ROUND(min_value, 4) AS min_value,
      ROUND(max_value, 4) AS max_value,
      ROUND(good_quality_pct, 2) AS good_quality_pct
    FROM read_parquet('${goldGlob}', hive_partitioning = true)
    ORDER BY bucket_hour_utc DESC, tag_id ASC
    LIMIT 15;
    `),
    nativePipeline
      ? Promise.resolve(true)
      : fetch(`${dagsterUrl}/server_info`, { signal: AbortSignal.timeout(2000) })
          .then((response) => response.ok)
          .catch(() => false),
  ]);

  const formatLayer = (r?: Record<string, unknown>) => ({
    total_rows: Number(r?.total_rows ?? 0),
    distinct_tags: Number(r?.distinct_tags ?? 0),
    min_time: toIsoOrNull(r?.min_time),
    max_time: toIsoOrNull(r?.max_time),
    good_quality_pct: r?.good_quality_pct != null ? Number(r.good_quality_pct) : null,
  });

  return {
    dagster_online: dagsterOnline,
    bronze: formatLayer(bronzeRows[0]),
    silver: formatLayer(silverRows[0]),
    gold: formatLayer(goldRows[0]),
    gold_preview: goldSample.map((row) => ({
      tag_id: String(row.tag_id),
      bucket_hour_utc: toIsoOrNull(row.bucket_hour_utc),
      sample_count: Number(row.sample_count),
      avg_value: Number(row.avg_value),
      min_value: Number(row.min_value),
      max_value: Number(row.max_value),
      good_quality_pct: Number(row.good_quality_pct),
    })),
  };
}

async function runNativeMedallionPartition(partitionDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(partitionDate)) {
    throw new Error('Data de partição inválida (esperado YYYY-MM-DD).');
  }
  const [year, month, day] = partitionDate.split('-');
  const runId = `native-${partitionDate}-${crypto.randomBytes(4).toString('hex')}`;
  const runStart = new Date();
  const steps: { step_key: string; status: string; start_time: string; end_time: string; duration_sec: number }[] = [];

  await queryLakehouseRows(
    `INSERT INTO lakehouse_pipeline_runs (run_id, status, pipeline_name, partition_date, start_time, steps)
     VALUES ($1, 'STARTED', 'native_medallion_pipeline', $2, $3, '[]'::jsonb)`,
    `INSERT dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE (RUN_ID, STATUS, PIPELINE_NAME, PARTITION_DATE, START_TIME, STEPS)
     VALUES (@p1, 'STARTED', 'native_medallion_pipeline', @p2, CONVERT(datetimeoffset(6), @p3, 127), '[]')`,
    [runId, partitionDate, runStart.toISOString()]
  );

  try {
    const [rules, activeModels] = await Promise.all([
      queryLakehouseRows(
        'SELECT * FROM medallion_rules WHERE enabled = true ORDER BY rule_id ASC',
        'SELECT * FROM dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION WHERE ENABLED = 1 ORDER BY RULE_ID ASC'
      ),
      queryLakehouseRows(
        'SELECT model_id, layer FROM medallion_models WHERE is_pipeline_active = true ORDER BY model_id ASC',
        'SELECT MODEL_ID, LAYER FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION WHERE IS_PIPELINE_ACTIVE = 1 ORDER BY MODEL_ID ASC'
      ),
    ]);

    const silverRule = rules.find((r) => r.layer === 'SILVER');
    const goldRule = rules.find((r) => r.layer === 'GOLD');

    // Step 1: Bronze -> Silver (particionado por plant=<UHE>/unit=<UG>/year=<ANO>/month=<MES>/day=<DIA>)
    const silverStart = Date.now();
    const bronzeDayPattern = storageUri('bronze', `plant=*/unit=*/year=${year}/month=${month}/day=${day}/*.parquet`);
    const bronzeFiles = await runDuckQuery<{ file: string }>(
      `SELECT file FROM glob('${escapeSqlLiteral(bronzeDayPattern)}')`
    ).catch(() => []);

    const partitionMap = new Map<string, { plant: string; unit: string }>();
    const partRe = /\/plant=([^/]+)\/unit=([^/]+)\/year=\d{4}\/month=\d{2}\/day=\d{2}\//;
    for (const row of bronzeFiles) {
      const m = partRe.exec(toDuckPath(row.file));
      if (m?.[1] && m?.[2] && /^[A-Za-z0-9_-]+$/.test(m[1]) && /^[A-Za-z0-9_-]+$/.test(m[2])) {
        partitionMap.set(`${m[1]}/${m[2]}`, { plant: m[1], unit: m[2] });
      }
    }

    const materializedPartitions: { plant: string; unit: string }[] = [];
    for (const part of partitionMap.values()) {
      const partBronze = escapeSqlLiteral(
        storageUri('bronze', `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/*.parquet`)
      );
      const silverTarget = storageUri(
        'silver',
        `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/telemetry.parquet`
      );
      const qualityWhere = silverRule?.only_good_quality ? 'AND quality_code = 192' : '';
      const silverSql = silverRule?.deduplicate === false
        ? `
          SELECT
            tag_id,
            CAST(event_time_utc AS TIMESTAMPTZ) AS event_time_utc,
            CAST(ingest_time_utc AS TIMESTAMPTZ) AS ingest_time_utc,
            CAST(value AS DOUBLE) AS value,
            value_type,
            CAST(quality_code AS BIGINT) AS quality_code,
            engineering_unit,
            source_system,
            CAST(config_version AS BIGINT) AS config_version
          FROM read_parquet('${partBronze}')
          WHERE tag_id IS NOT NULL AND value IS NOT NULL ${qualityWhere}
          ORDER BY tag_id, event_time_utc
        `
        : `
          SELECT
            tag_id,
            CAST(event_time_utc AS TIMESTAMPTZ) AS event_time_utc,
            CAST(ingest_time_utc AS TIMESTAMPTZ) AS ingest_time_utc,
            CAST(value AS DOUBLE) AS value,
            value_type,
            CAST(quality_code AS BIGINT) AS quality_code,
            engineering_unit,
            source_system,
            CAST(config_version AS BIGINT) AS config_version
          FROM (
            SELECT *,
              ROW_NUMBER() OVER (PARTITION BY tag_id, event_time_utc ORDER BY ingest_time_utc DESC) AS _rn
            FROM read_parquet('${partBronze}')
            WHERE tag_id IS NOT NULL AND value IS NOT NULL ${qualityWhere}
          )
          WHERE _rn = 1
          ORDER BY tag_id, event_time_utc
        `;
      await writeDuckParquetAtomically(silverSql, silverTarget);
      materializedPartitions.push(part);
    }

    for (const model of activeModels.filter((m) => m.layer === 'SILVER')) {
      await materializeMedallionModel(Number(model.model_id));
    }

    const silverEnd = Date.now();
    steps.push({
      step_key: 'silver_telemetry_partition',
      status: 'SUCCESS',
      start_time: new Date(silverStart).toISOString(),
      end_time: new Date(silverEnd).toISOString(),
      duration_sec: Math.max(0, Math.round((silverEnd - silverStart) / 100) / 10),
    });

    // Step 2: Silver -> Gold
    const goldStart = Date.now();
    const bucketUnit = goldRule?.aggregation_bucket === 'day'
      ? 'day'
      : goldRule?.aggregation_bucket === '15m'
        ? '15 minutes'
        : 'hour';
    const bucketExpr = bucketUnit === '15 minutes'
      ? `time_bucket(INTERVAL '15 minutes', event_time_utc)`
      : `date_trunc('${bucketUnit}', event_time_utc)`;
    const goldQualityWhere = goldRule?.only_good_quality ? 'WHERE quality_code = 192' : '';

    for (const part of materializedPartitions) {
      const silverFile = escapeSqlLiteral(
        storageUri('silver', `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/telemetry.parquet`)
      );
      const goldTarget = storageUri(
        'gold',
        `plant=${part.plant}/unit=${part.unit}/year=${year}/month=${month}/day=${day}/hourly_kpis.parquet`
      );
      const goldSql = `
        SELECT
          tag_id,
          ${bucketExpr} AS bucket_hour_utc,
          COUNT(*)::BIGINT AS sample_count,
          AVG(value) AS avg_value,
          MIN(value) AS min_value,
          MAX(value) AS max_value,
          COALESCE(STDDEV_SAMP(value), 0.0) AS stddev_value,
          ROUND(100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 2) AS good_quality_pct
        FROM read_parquet('${silverFile}')
        ${goldQualityWhere}
        GROUP BY tag_id, ${bucketExpr}
        ORDER BY bucket_hour_utc, tag_id
      `;
      await writeDuckParquetAtomically(goldSql, goldTarget);
    }

    for (const model of activeModels.filter((m) => m.layer === 'GOLD')) {
      await materializeMedallionModel(Number(model.model_id));
    }

    const goldEnd = Date.now();
    steps.push({
      step_key: 'gold_hourly_kpis_partition',
      status: 'SUCCESS',
      start_time: new Date(goldStart).toISOString(),
      end_time: new Date(goldEnd).toISOString(),
      duration_sec: Math.max(0, Math.round((goldEnd - goldStart) / 100) / 10),
    });

    await queryLakehouseRows(
      `UPDATE lakehouse_pipeline_runs
       SET status = 'SUCCESS', end_time = $1, steps = $2::jsonb
       WHERE run_id = $3`,
      `UPDATE dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE
       SET STATUS = 'SUCCESS', END_TIME = CONVERT(datetimeoffset(6), @p1, 127), STEPS = @p2
       WHERE RUN_ID = @p3`,
      [new Date().toISOString(), JSON.stringify(steps), runId]
    );
    invalidateMedallionSummaryCache();
    invalidateDuckWorkspaceViews();

    return {
      ok: true,
      run_id: runId,
      status: 'SUCCESS',
      partition: partitionDate,
      plants_materialized: new Set(materializedPartitions.map((p) => p.plant)).size,
      units_materialized: materializedPartitions.length,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await queryLakehouseRows(
      `UPDATE lakehouse_pipeline_runs
       SET status = 'FAILURE', end_time = $1, error_summary = $2, steps = $3::jsonb
       WHERE run_id = $4`,
      `UPDATE dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE
       SET STATUS = 'FAILURE', END_TIME = CONVERT(datetimeoffset(6), @p1, 127), ERROR_SUMMARY = @p2, STEPS = @p3
       WHERE RUN_ID = @p4`,
      [new Date().toISOString(), message.slice(0, 500), JSON.stringify(steps), runId]
    ).catch(() => {});
    throw err;
  }
}

export async function triggerDagsterPartition(partitionDate: string) {
  if (isNativePipelineEngine()) {
    return runNativeMedallionPartition(partitionDate);
  }
  const dagsterUrl = getDagsterUrl();

  const repoResp = await fetch(`${dagsterUrl}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: `{ repositoriesOrError { ... on RepositoryConnection { nodes { name location { name } pipelines { name } } } } }`,
    }),
    signal: AbortSignal.timeout(5000),
  });

  if (!repoResp.ok) {
    throw new Error(`Dagster respondeu HTTP ${repoResp.status} ao consultar pipelines`);
  }

  const repoJson = (await repoResp.json()) as {
    data?: {
      repositoriesOrError?: {
        nodes?: {
          name: string;
          location: { name: string };
          pipelines: { name: string }[];
        }[];
      };
    };
  };

  const repoNode = repoJson.data?.repositoriesOrError?.nodes?.[0];
  const repositoryLocationName = repoNode?.location?.name || 'repository.py';
  const repositoryName = repoNode?.name || '__repository__';
  const pipelineName =
    repoNode?.pipelines?.find((p) => p.name.startsWith('__ASSET_JOB'))?.name ||
    repoNode?.pipelines?.[0]?.name ||
    '__ASSET_JOB_0';

  const query = `
    mutation LaunchMedallion($executionParams: ExecutionParams!) {
      launchRun(executionParams: $executionParams) {
        __typename
        ... on LaunchRunSuccess {
          run {
            runId
            status
          }
        }
        ... on PythonError {
          message
        }
        ... on InvalidSubsetError {
          message
        }
        ... on RunConfigValidationInvalid {
          errors {
            message
          }
        }
      }
    }
  `;

  const variables = {
    executionParams: {
      selector: {
        repositoryLocationName,
        repositoryName,
        pipelineName,
        assetSelection: [
          { path: ['silver_telemetry_partition'] },
          { path: ['gold_hourly_kpis_partition'] },
        ],
      },
      executionMetadata: {
        tags: [{ key: 'dagster/partition', value: partitionDate }],
      },
    },
  };

  const resp = await fetch(`${dagsterUrl}/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(5000),
  });

  if (!resp.ok) {
    const bodyText = await resp.text().catch(() => '');
    throw new Error(`Dagster respondeu HTTP ${resp.status}${bodyText ? `: ${bodyText.slice(0, 160)}` : ''}`);
  }

  const json = (await resp.json()) as {
    data?: {
      launchRun?: {
        __typename?: string;
        run?: { runId: string; status: string };
        message?: string;
        errors?: { message: string }[];
      };
    };
    errors?: { message: string }[];
  };

  if (json.errors?.length) {
    throw new Error(json.errors.map((e) => e.message).join('; '));
  }

  const launch = json.data?.launchRun;
  if (launch?.__typename === 'LaunchRunSuccess' && launch.run) {
    return {
      ok: true,
      run_id: launch.run.runId,
      status: launch.run.status,
      partition: partitionDate,
    };
  }

  throw new Error(
    launch?.message ||
    launch?.errors?.map((e) => e.message).join('; ') ||
    'Não foi possível iniciar a materialização no Dagster.'
  );
}

interface DagsterRunNode {
  runId: string;
  status: string;
  pipelineName: string;
  startTime?: number | null;
  endTime?: number | null;
  tags?: { key: string; value: string }[];
  stepStats?: {
    stepKey: string;
    status: string;
    startTime?: number | null;
    endTime?: number | null;
  }[];
}

function epochSecToIso(sec?: number | null): string | null {
  if (sec == null || !Number.isFinite(sec)) return null;
  return new Date(sec * 1000).toISOString();
}

function calcLagMinutes(maxTimeIso: string | null): number | null {
  if (!maxTimeIso) return null;
  const ms = Date.now() - new Date(maxTimeIso).getTime();
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.round(ms / 60000));
}

async function fetchDagsterRunFailureReason(dagsterUrl: string, runId: string): Promise<string | null> {
  try {
    const resp = await fetch(`${dagsterUrl}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query RunFailure($runId: ID!) {
          runOrError(runId: $runId) {
            ... on Run {
              eventConnection(limit: 200) {
                events {
                  __typename
                  ... on ExecutionStepFailureEvent {
                    stepKey
                    error { message }
                  }
                  ... on RunFailureEvent {
                    error { message }
                  }
                }
              }
            }
          }
        }`,
        variables: { runId },
      }),
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: {
        runOrError?: {
          eventConnection?: {
            events?: { __typename: string; stepKey?: string; error?: { message?: string } }[];
          };
        };
      };
    };
    const events = json.data?.runOrError?.eventConnection?.events || [];
    const stepErr = events.find((e) => e.__typename === 'ExecutionStepFailureEvent' && e.error?.message);
    if (stepErr?.error?.message) {
      return `${stepErr.stepKey || 'step'}: ${stepErr.error.message.split('\n')[0]}`;
    }
    const runErr = events.find((e) => e.__typename === 'RunFailureEvent' && e.error?.message);
    return runErr?.error?.message?.split('\n')[0] || null;
  } catch {
    return null;
  }
}

export async function getPipelineAnalysis() {
  const [summary, rules, models, endpoints] = await Promise.all([
    getMedallionSummary(),
    queryLakehouseRows(`
      SELECT layer, COUNT(*) FILTER (WHERE enabled)::INT AS active_count, COUNT(*)::INT AS total_count
      FROM medallion_rules
      GROUP BY layer
    `, `
      SELECT LAYER, COUNT(CASE WHEN ENABLED = 1 THEN 1 END) AS active_count, COUNT(*) AS total_count
      FROM dbo.ENG_LAKEHOUSE_REGRAS_MEDALLION
      GROUP BY LAYER
    `),
    queryLakehouseRows(`
      SELECT model_id, model_name, layer, materialization, last_run_at, last_run_rows, last_publish_uri
      FROM medallion_models
      WHERE is_pipeline_active = true
      ORDER BY layer ASC, model_name ASC
    `, `
      SELECT MODEL_ID, MODEL_NAME, LAYER, MATERIALIZATION, LAST_RUN_AT, LAST_RUN_ROWS, LAST_PUBLISH_URI
      FROM dbo.ENG_LAKEHOUSE_MODELOS_MEDALLION
      WHERE IS_PIPELINE_ACTIVE = 1
      ORDER BY LAYER ASC, MODEL_NAME ASC
    `),
    queryLakehouseRows(`
      SELECT
        COUNT(*)::INT AS total,
        COUNT(*) FILTER (WHERE enabled)::INT AS enabled,
        COUNT(*) FILTER (WHERE NOT enabled)::INT AS disabled
      FROM acquisition_endpoints
    `, `
      SELECT COUNT(*) AS total, COUNT(CASE WHEN ENABLED = 1 THEN 1 END) AS enabled,
             COUNT(CASE WHEN ENABLED = 0 THEN 1 END) AS disabled
      FROM dbo.ENG_LAKEHOUSE_ENDPOINTS
    `),
  ]);

  const nativePipeline = isNativePipelineEngine();
  let formattedRuns: {
    run_id: string;
    status: string;
    pipeline_name: string;
    partition_date: string | null;
    start_time: string | null;
    end_time: string | null;
    duration_sec: number | null;
    error_summary: string | null;
    steps: { step_key: string; status: string; start_time: string | null; end_time: string | null; duration_sec: number | null }[];
  }[] = [];

  if (nativePipeline) {
    const nativeRuns = await queryLakehouseRows(
      `SELECT run_id, status, pipeline_name, partition_date, start_time, end_time, error_summary, steps
       FROM lakehouse_pipeline_runs
       ORDER BY start_time DESC
       LIMIT 15`,
      `SELECT TOP (15) RUN_ID, STATUS, PIPELINE_NAME, PARTITION_DATE, START_TIME, END_TIME, ERROR_SUMMARY,
              CASE WHEN ISJSON(STEPS) = 1 THEN STEPS ELSE '[]' END AS steps
       FROM dbo.ENG_LAKEHOUSE_EXECUCOES_PIPELINE
       ORDER BY START_TIME DESC`
    ).catch(() => []);

    formattedRuns = nativeRuns.map((r) => {
      const startIso = toIsoOrNull(r.start_time);
      const endIso = toIsoOrNull(r.end_time);
      const durationSec =
        startIso && endIso
          ? Math.max(0, Math.round((new Date(endIso).getTime() - new Date(startIso).getTime()) / 100) / 10)
          : null;
      const steps = typeof r.steps === 'string' ? JSON.parse(r.steps) : r.steps;
      return {
        run_id: String(r.run_id),
        status: String(r.status),
        pipeline_name: String(r.pipeline_name),
        partition_date: r.partition_date ? String(r.partition_date) : null,
        start_time: startIso,
        end_time: endIso,
        duration_sec: durationSec,
        error_summary: r.error_summary ? String(r.error_summary) : null,
        steps: Array.isArray(steps) ? steps : [],
      };
    });
  } else {
    const dagsterUrl = getDagsterUrl();
    let runs: DagsterRunNode[] = [];
    try {
      const resp = await fetch(`${dagsterUrl}/graphql`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `{
            runsOrError(limit: 15) {
              __typename
              ... on Runs {
                results {
                  runId
                  status
                  pipelineName
                  startTime
                  endTime
                  tags { key value }
                  stepStats {
                    stepKey
                    status
                    startTime
                    endTime
                  }
                }
              }
            }
          }`,
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          data?: { runsOrError?: { results?: DagsterRunNode[] } };
        };
        runs = json.data?.runsOrError?.results || [];
      }
    } catch {
      runs = [];
    }

    const failedIds = runs.filter((r) => r.status === 'FAILURE').slice(0, 3).map((r) => r.runId);
    const failureReasons = new Map<string, string | null>();
    await Promise.all(
      failedIds.map(async (id) => {
        failureReasons.set(id, await fetchDagsterRunFailureReason(dagsterUrl, id));
      })
    );

    formattedRuns = runs.map((r) => {
      const durationSec =
        r.startTime != null && r.endTime != null ? Math.max(0, Math.round((r.endTime - r.startTime) * 10) / 10) : null;
      const partitionTag = r.tags?.find((t) => t.key === 'dagster/partition')?.value ?? null;
      return {
        run_id: r.runId,
        status: r.status,
        pipeline_name: r.pipelineName,
        partition_date: partitionTag,
        start_time: epochSecToIso(r.startTime),
        end_time: epochSecToIso(r.endTime),
        duration_sec: durationSec,
        error_summary: failureReasons.get(r.runId) ?? null,
        steps: (r.stepStats || []).map((s) => ({
          step_key: s.stepKey,
          status: s.status,
          start_time: epochSecToIso(s.startTime),
          end_time: epochSecToIso(s.endTime),
          duration_sec:
            s.startTime != null && s.endTime != null ? Math.max(0, Math.round((s.endTime - s.startTime) * 10) / 10) : null,
        })),
      };
    });
  }

  const completedRuns = formattedRuns.filter((r) => r.status === 'SUCCESS' || r.status === 'FAILURE');
  const successCount = formattedRuns.filter((r) => r.status === 'SUCCESS').length;
  const failureCount = formattedRuns.filter((r) => r.status === 'FAILURE').length;
  const runningCount = formattedRuns.filter((r) => r.status === 'STARTED' || r.status === 'QUEUED').length;
  const durations = formattedRuns.map((r) => r.duration_sec).filter((d): d is number => d != null);
  const avgDurationSec =
    durations.length > 0 ? Math.round((durations.reduce((a, b) => a + b, 0) / durations.length) * 10) / 10 : null;

  const rulesByLayer: Record<string, { active: number; total: number }> = {
    SILVER: { active: 0, total: 0 },
    GOLD: { active: 0, total: 0 },
  };
  for (const row of rules) {
    rulesByLayer[String(row.layer)] = {
      active: Number(row.active_count ?? 0),
      total: Number(row.total_count ?? 0),
    };
  }

  const silverRetentionPct =
    summary.bronze.total_rows > 0
      ? Math.round((summary.silver.total_rows / summary.bronze.total_rows) * 1000) / 10
      : null;

  return {
    dagster_online: summary.dagster_online,
    layer_health: {
      bronze: { ...summary.bronze, lag_minutes: calcLagMinutes(summary.bronze.max_time) },
      silver: {
        ...summary.silver,
        lag_minutes: calcLagMinutes(summary.silver.max_time),
        retention_pct: silverRetentionPct,
      },
      gold: { ...summary.gold, lag_minutes: calcLagMinutes(summary.gold.max_time) },
    },
    run_stats: {
      total_runs: formattedRuns.length,
      success_count: successCount,
      failure_count: failureCount,
      running_count: runningCount,
      success_rate_pct:
        completedRuns.length > 0 ? Math.round((successCount / completedRuns.length) * 1000) / 10 : null,
      avg_duration_sec: avgDurationSec,
    },
    dagster_runs: formattedRuns,
    rules_summary: rulesByLayer,
    active_models: models,
    endpoints_health: endpoints[0] || { total: 0, enabled: 0, disabled: 0 },
  };
}
