import { pgPool } from '../db/postgres';
import { queryEngineeringSql, queryLakehouseRows, usesEngineeringSql, withEngineeringSqlTransaction } from '../db/engineeringSql';

export async function ensureMLOpsSchemaAndSeed(): Promise<void> {
  if (usesEngineeringSql()) return;

  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS finops_lifecycle_policies (
      layer VARCHAR(20) PRIMARY KEY CHECK (layer IN ('BRONZE', 'SILVER', 'GOLD', 'ML_FEATURES', 'ML_ARTIFACTS')),
      retention_days INTEGER NOT NULL,
      compaction_enabled BOOLEAN DEFAULT true,
      target_file_size_mb INTEGER DEFAULT 128,
      storage_class VARCHAR(30) DEFAULT 'STANDARD_ZSTD',
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ml_feature_definitions (
      feature_group VARCHAR(80) PRIMARY KEY,
      description TEXT NOT NULL,
      source_layer VARCHAR(20) NOT NULL DEFAULT 'SILVER',
      window_granularity VARCHAR(20) NOT NULL DEFAULT '15m',
      target_scope VARCHAR(50) NOT NULL DEFAULT 'ALL',
      features_spec JSONB NOT NULL DEFAULT '[]'::jsonb,
      enabled BOOLEAN DEFAULT true,
      last_materialized_at TIMESTAMP WITH TIME ZONE,
      last_output_uri TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS ml_model_registry (
      model_id SERIAL PRIMARY KEY,
      model_name VARCHAR(80) NOT NULL,
      model_version VARCHAR(30) NOT NULL,
      use_case VARCHAR(40) NOT NULL CHECK (use_case IN ('ANOMALY_DETECTION', 'POWER_FORECAST', 'HYDRO_INFLOW', 'DRIFT_MONITOR')),
      algorithm VARCHAR(60) NOT NULL,
      feature_group VARCHAR(80) REFERENCES ml_feature_definitions(feature_group) ON DELETE SET NULL,
      stage VARCHAR(20) NOT NULL DEFAULT 'STAGING' CHECK (stage IN ('STAGING', 'PRODUCTION', 'ARCHIVED')),
      metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
      hyperparams JSONB NOT NULL DEFAULT '{}'::jsonb,
      artifact_uri TEXT,
      training_dataset_uri TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      promoted_at TIMESTAMP WITH TIME ZONE,
      UNIQUE (model_name, model_version)
    );

    CREATE TABLE IF NOT EXISTS ml_training_runs (
      run_id VARCHAR(64) PRIMARY KEY,
      model_name VARCHAR(80) NOT NULL,
      model_version VARCHAR(30) NOT NULL,
      status VARCHAR(20) NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
      rows_trained BIGINT DEFAULT 0,
      duration_sec NUMERIC(10, 2) DEFAULT 0,
      estimated_compute_cost_usd NUMERIC(10, 4) DEFAULT 0,
      data_drift_psi NUMERIC(8, 4) DEFAULT 0,
      metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
      started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      finished_at TIMESTAMP WITH TIME ZONE
    );

    CREATE TABLE IF NOT EXISTS ml_inference_predictions (
      prediction_id SERIAL PRIMARY KEY,
      model_name VARCHAR(80) NOT NULL,
      model_version VARCHAR(30) NOT NULL,
      entity_id VARCHAR(120) NOT NULL,
      event_time_utc TIMESTAMP WITH TIME ZONE NOT NULL,
      predicted_value NUMERIC(18, 6),
      actual_value NUMERIC(18, 6),
      anomaly_score NUMERIC(10, 4) NOT NULL DEFAULT 0,
      is_anomaly BOOLEAN DEFAULT false,
      drift_score NUMERIC(10, 4) DEFAULT 0,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (model_name, model_version, entity_id, event_time_utc)
    );
    -- FinOps: a constraint UNIQUE acima já cria um índice equivalente; o índice duplicado
    -- apenas dobrava o custo de escrita/armazenamento das predições.
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'ml_inference_predictions'::regclass AND contype = 'u'
      ) THEN
        DROP INDEX IF EXISTS idx_ml_predictions_uniq;
      END IF;
    END $$;
    CREATE INDEX IF NOT EXISTS idx_ml_predictions_time ON ml_inference_predictions(event_time_utc DESC);
    CREATE INDEX IF NOT EXISTS idx_ml_training_runs_started ON ml_training_runs(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ml_model_registry_stage ON ml_model_registry(use_case, stage);
  `);

  const lcCnt = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM finops_lifecycle_policies');
  if (lcCnt.rows[0].cnt === 0) {
    await pgPool.query(`
      INSERT INTO finops_lifecycle_policies (layer, retention_days, compaction_enabled, target_file_size_mb, storage_class)
      VALUES
        ('BRONZE', 90, true, 128, 'STANDARD_ZSTD'),
        ('SILVER', 1825, true, 128, 'STANDARD_ZSTD'),
        ('GOLD', 1825, true, 64, 'STANDARD_ZSTD'),
        ('ML_FEATURES', 730, true, 128, 'FEATURE_STORE_ZSTD'),
        ('ML_ARTIFACTS', 730, false, 64, 'S3_VERSIONED')
      ON CONFLICT (layer) DO NOTHING;
    `);
  }

  const fgCnt = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM ml_feature_definitions');
  if (fgCnt.rows[0].cnt === 0) {
    await pgPool.query(`
      INSERT INTO ml_feature_definitions (feature_group, description, source_layer, window_granularity, target_scope, features_spec, enabled)
      VALUES
        (
          'hydro_ug_telemetry_15m',
          'Estatísticas 15m (média, desvio, spread, lag-1, z-score) para Unidades Geradoras UHE/PCH',
          'SILVER',
          '15m',
          'HYDRO_UG',
          '["avg_15m", "std_15m", "spread_15m", "delta_15m", "zscore_15m", "good_quality_pct"]'::jsonb,
          true
        ),
        (
          'wind_turbine_power_curve_15m',
          'Curva de potência, velocidade do vento, pitch e temperatura por aerogerador SDP (SPE01..SPE23)',
          'SILVER',
          '15m',
          'WIND_AEG',
          '["avg_15m", "std_15m", "min_15m", "max_15m", "delta_15m", "zscore_15m"]'::jsonb,
          true
        ),
        (
          'hydrology_basin_rainfall_6h',
          'Acumulados pluviométricos de sub-bacias (SB_*) e vazões afluente/defluente (QAFL/QDEF)',
          'GOLD',
          '6h',
          'HYDROLOGY_BASIN',
          '["avg_15m", "lag_1_avg", "delta_15m"]'::jsonb,
          true
        )
      ON CONFLICT (feature_group) DO NOTHING;
    `);
  }

  const mrCnt = await pgPool.query('SELECT COUNT(*)::int AS cnt FROM ml_model_registry');
  if (mrCnt.rows[0].cnt === 0) {
    await pgPool.query(`
      INSERT INTO ml_model_registry (
        model_name, model_version, use_case, algorithm, feature_group, stage, metrics, hyperparams, artifact_uri
      ) VALUES
        (
          'hydro_wind_zscore_baseline',
          'v1.0.0',
          'ANOMALY_DETECTION',
          'RobustZScore + QualityDrift',
          'hydro_ug_telemetry_15m',
          'PRODUCTION',
          '{"f1_proxy": 0.91, "false_positive_rate": 0.02}'::jsonb,
          '{"z_threshold": 3.0, "window": "15m"}'::jsonb,
          's3://ml-artifacts/models/hydro_wind_zscore_baseline/v1.0.0/spec.json'
        ),
        (
          'sdp_wind_power_forecast_xgb',
          'v0.1.0-sim',
          'POWER_FORECAST',
          'XGBoostRegressor (Ready)',
          'wind_turbine_power_curve_15m',
          'STAGING',
          '{"rmse_kw": 42.5, "r2": 0.94}'::jsonb,
          '{"max_depth": 6, "n_estimators": 200, "learning_rate": 0.05}'::jsonb,
          's3://ml-artifacts/models/sdp_wind_power_forecast_xgb/v0.1.0-sim/model.json'
        ),
        (
          'hydro_inflow_lag_ridge',
          'v0.1.0-sim',
          'HYDRO_INFLOW',
          'RidgeLagForecaster (Ready)',
          'hydrology_basin_rainfall_6h',
          'STAGING',
          '{"mape_pct": 6.8, "mae_m3s": 18.4}'::jsonb,
          '{"alpha": 1.0, "lags": [1, 2, 4]}'::jsonb,
          's3://ml-artifacts/models/hydro_inflow_lag_ridge/v0.1.0-sim/model.json'
        )
      ON CONFLICT (model_name, model_version) DO NOTHING;
    `);
  }
}

export async function listLifecyclePolicies() {
  return queryLakehouseRows(
    'SELECT * FROM finops_lifecycle_policies ORDER BY retention_days ASC;',
    'SELECT * FROM dbo.ENG_LAKEHOUSE_POLITICAS_FINOPS ORDER BY RETENTION_DAYS ASC;'
  );
}

export async function updateLifecyclePolicy(layer: string, retentionDays: number, compactionEnabled: boolean) {
  const rows = await queryLakehouseRows(
    `
    UPDATE finops_lifecycle_policies
    SET retention_days = $2,
        compaction_enabled = $3,
        updated_at = CURRENT_TIMESTAMP
    WHERE layer = $1
    RETURNING *;
    `,
    `UPDATE dbo.ENG_LAKEHOUSE_POLITICAS_FINOPS
     SET RETENTION_DAYS = @p2, COMPACTION_ENABLED = @p3, UPDATED_AT = SYSUTCDATETIME()
     OUTPUT inserted.* WHERE LAYER = @p1;`,
    [layer.trim().toUpperCase(), retentionDays, compactionEnabled]
  );
  return rows[0] || null;
}

function decodeJson(value: unknown): unknown {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

export async function getMLOpsOverview() {
  const [features, models, runs, predictions] = await Promise.all([
    queryLakehouseRows('SELECT * FROM ml_feature_definitions ORDER BY feature_group ASC;',
      'SELECT * FROM dbo.ENG_LAKEHOUSE_ML_FEATURES ORDER BY FEATURE_GROUP ASC;'),
    queryLakehouseRows('SELECT * FROM ml_model_registry ORDER BY created_at DESC, model_id DESC;',
      'SELECT * FROM dbo.ENG_LAKEHOUSE_ML_MODELOS ORDER BY CREATED_AT DESC, MODEL_ID DESC;'),
    queryLakehouseRows('SELECT * FROM ml_training_runs ORDER BY started_at DESC LIMIT 20;',
      'SELECT TOP (20) * FROM dbo.ENG_LAKEHOUSE_ML_TREINAMENTOS ORDER BY STARTED_AT DESC;'),
    queryLakehouseRows('SELECT * FROM ml_inference_predictions ORDER BY event_time_utc DESC, anomaly_score DESC LIMIT 50;',
      'SELECT TOP (50) * FROM dbo.ENG_LAKEHOUSE_ML_PREDICOES ORDER BY EVENT_TIME_UTC DESC, ANOMALY_SCORE DESC;'),
  ]);

  return {
    feature_groups: features.map(row => ({ ...row, features_spec: decodeJson(row.features_spec) })),
    models: models.map(row => ({ ...row, metrics: decodeJson(row.metrics), hyperparams: decodeJson(row.hyperparams) })),
    training_runs: runs.map(row => ({ ...row, metrics: decodeJson(row.metrics) })),
    recent_anomalies: predictions,
  };
}

export async function updateModelStage(modelId: number, stage: 'STAGING' | 'PRODUCTION' | 'ARCHIVED') {
  if (usesEngineeringSql()) {
    return withEngineeringSqlTransaction(async (query) => {
      const [updated] = await query(`
        UPDATE dbo.ENG_LAKEHOUSE_ML_MODELOS
        SET STAGE = @stage, PROMOTED_AT = CASE WHEN @stage = 'PRODUCTION' THEN SYSUTCDATETIME() ELSE PROMOTED_AT END
        OUTPUT inserted.* WHERE MODEL_ID = @modelId
      `, { modelId, stage });
      if (!updated) return null;
      if (stage === 'PRODUCTION') {
        await query(`
          UPDATE dbo.ENG_LAKEHOUSE_ML_MODELOS SET STAGE = 'ARCHIVED'
          WHERE MODEL_NAME = @name AND MODEL_ID <> @modelId AND STAGE = 'PRODUCTION'
        `, { name: String(updated.model_name), modelId });
      }
      return { ...updated, metrics: decodeJson(updated.metrics), hyperparams: decodeJson(updated.hyperparams) };
    });
  }
  const client = await pgPool.connect();
  try {
    await client.query('BEGIN');
    const res = await client.query(
      `
      UPDATE ml_model_registry
      SET stage = $2,
          promoted_at = CASE WHEN $2 = 'PRODUCTION' THEN CURRENT_TIMESTAMP ELSE promoted_at END
      WHERE model_id = $1
      RETURNING *;
      `,
      [modelId, stage]
    );
    const updated = res.rows[0] || null;

    // MLOps (champion/challenger): apenas UMA versão de cada modelo em PRODUCTION.
    // Ao promover, as demais versões de produção do mesmo modelo são arquivadas.
    if (updated && stage === 'PRODUCTION') {
      await client.query(
        `UPDATE ml_model_registry
         SET stage = 'ARCHIVED'
         WHERE model_name = $1 AND model_id <> $2 AND stage = 'PRODUCTION'`,
        [updated.model_name, modelId]
      );
    }

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

const DEFAULT_ANOMALY_MODEL = { model_name: 'hydro_wind_zscore_baseline', model_version: 'v1.0.0', z_threshold: 3.0 };
const ML_PREDICTIONS_RETENTION_DAYS = Math.max(1, Number(process.env.ML_PREDICTIONS_RETENTION_DAYS || 90));
const AUDIT_RETENTION_DAYS = Math.max(7, Number(process.env.AUDIT_RETENTION_DAYS || 180));
const MAX_ANOMALIES_PER_RUN = 25;

/** MLOps: a inferência usa a versão promovida a PRODUCTION no Model Registry (e seus hiperparâmetros). */
async function resolveProductionAnomalyModel() {
  try {
    const rows = await queryLakehouseRows(
      `SELECT model_name, model_version, hyperparams
       FROM ml_model_registry
       WHERE use_case = 'ANOMALY_DETECTION' AND stage = 'PRODUCTION'
       ORDER BY promoted_at DESC NULLS LAST, model_id DESC
       LIMIT 1`,
      `SELECT TOP (1) MODEL_NAME, MODEL_VERSION, HYPERPARAMS
       FROM dbo.ENG_LAKEHOUSE_ML_MODELOS
       WHERE USE_CASE = 'ANOMALY_DETECTION' AND STAGE = 'PRODUCTION'
       ORDER BY PROMOTED_AT DESC, MODEL_ID DESC`
    );
    const row = rows[0];
    if (!row) return DEFAULT_ANOMALY_MODEL;
    const zThr = Number((decodeJson(row.hyperparams) as { z_threshold?: unknown } | null)?.z_threshold);
    return {
      model_name: String(row.model_name),
      model_version: String(row.model_version),
      z_threshold: Number.isFinite(zThr) && zThr > 0 ? zThr : DEFAULT_ANOMALY_MODEL.z_threshold,
    };
  } catch {
    return DEFAULT_ANOMALY_MODEL;
  }
}

export async function runBaselineEvaluationSnapshot() {
  const startedAt = Date.now();
  const runId = `sim_eval_${Date.now()}`;
  const model = await resolveProductionAnomalyModel();
  const zThreshold = model.z_threshold;

  // Avalia anomalias em tempo quase real sobre telemetry_latest vs limites operacionais do catálogo
  // + fallback estatístico Z-Score por grupo de unidade de engenharia (para tags do PI sem alarm_low/alarm_high)
  const rows = await queryLakehouseRows(`
    SELECT
      t.tag_id,
      l.value::float8 AS current_val,
      l.event_time_utc,
      l.quality_code,
      t.alarm_low::float8,
      t.alarm_high::float8,
      t.lower_limit::float8,
      t.upper_limit::float8,
      AVG(l.value::float8) OVER (PARTITION BY COALESCE(NULLIF(t.engineering_unit, ''), 'RAW')) AS peer_mean,
      STDDEV_SAMP(l.value::float8) OVER (PARTITION BY COALESCE(NULLIF(t.engineering_unit, ''), 'RAW')) AS peer_std
    FROM telemetry_latest l
    JOIN tag_catalog t ON t.tag_id = l.tag_id
    WHERE t.enabled = true AND t.tag_type = 'ANALOG';
  `, `
    WITH latest AS (
      SELECT t.TAG_ID, CONVERT(float, l.VALUE) AS current_val, l.EVENT_TIME_UTC, l.QUALITY_CODE,
             t.ALARM_LOW, t.ALARM_HIGH, t.LOWER_LIMIT, t.UPPER_LIMIT,
             COALESCE(NULLIF(t.ENGINEERING_UNIT, ''), 'RAW') COLLATE Latin1_General_100_BIN2 AS peer_group
      FROM dbo.ENG_LAKEHOUSE_ULTIMA_LEITURA l
      JOIN dbo.ENG_LAKEHOUSE_TAGS t ON t.TAG_ID = l.TAG_ID
      WHERE t.ENABLED = 1 AND t.TAG_TYPE = 'ANALOG'
    ), peers AS (
      SELECT peer_group, AVG(current_val) AS peer_mean, STDEV(current_val) AS peer_std
      FROM latest GROUP BY peer_group
    )
    SELECT latest.*, peers.peer_mean, peers.peer_std
    FROM latest JOIN peers ON peers.peer_group = latest.peer_group;
  `);

  let anomalies = 0;
  let badQuality = 0;
  const detected: { tag_id: string; event_time_utc: unknown; expected: number; actual: number; score: number }[] = [];

  for (const r of rows) {
    const val = Number(r.current_val);
    const low = r.alarm_low ?? r.lower_limit;
    const high = r.alarm_high ?? r.upper_limit;
    const peerMean = r.peer_mean !== null && r.peer_mean !== undefined ? Number(r.peer_mean) : null;
    const peerStd = r.peer_std !== null && r.peer_std !== undefined ? Number(r.peer_std) : null;
    const isBadQ = Number(r.quality_code) !== 192;
    if (isBadQ) badQuality += 1;

    let score = 0;
    let expectedVal = val;
    if (high !== null && high !== undefined && val > Number(high)) {
      score = Math.min(10, Math.abs(val - Number(high)) / Math.max(1, Math.abs(Number(high)) * 0.05) + 3.0);
      expectedVal = Number(high);
    } else if (low !== null && low !== undefined && val < Number(low)) {
      score = Math.min(10, Math.abs(Number(low) - val) / Math.max(1, Math.abs(Number(low)) * 0.05) + 3.0);
      expectedVal = Number(low);
    } else if (peerMean !== null && peerStd !== null && peerStd > 1e-6) {
      const zScore = Math.abs(val - peerMean) / peerStd;
      if (zScore >= zThreshold) {
        score = Math.min(10, zScore);
        expectedVal = Number(peerMean.toFixed(4));
      }
    }

    if (score >= 3.0 && anomalies < MAX_ANOMALIES_PER_RUN) {
      anomalies += 1;
      detected.push({
        tag_id: r.tag_id,
        event_time_utc: r.event_time_utc,
        expected: expectedVal,
        actual: val,
        score: Number(score.toFixed(4)),
      });
    }
  }

  const psiProxy = rows.length > 0 ? Number((badQuality / rows.length).toFixed(4)) : 0;

  // Gravação em lote (1 roundtrip) com drift final calculado sobre TODO o snapshot
  if (detected.length > 0 && usesEngineeringSql()) {
    await queryEngineeringSql(`
      MERGE dbo.ENG_LAKEHOUSE_ML_PREDICOES WITH (HOLDLOCK) AS target
      USING OPENJSON(@detected) WITH (
        TAG_ID nvarchar(140) '$.tag_id', EVENT_TIME_UTC datetimeoffset(6) '$.event_time_utc',
        PREDICTED_VALUE float '$.expected', ACTUAL_VALUE float '$.actual', ANOMALY_SCORE float '$.score'
      ) AS source
      ON target.MODEL_NAME = @modelName AND target.MODEL_VERSION = @modelVersion
        AND target.ENTITY_ID = source.TAG_ID COLLATE Latin1_General_100_BIN2
        AND target.EVENT_TIME_UTC = source.EVENT_TIME_UTC
      WHEN MATCHED THEN UPDATE SET PREDICTED_VALUE = source.PREDICTED_VALUE,
        ACTUAL_VALUE = source.ACTUAL_VALUE, ANOMALY_SCORE = source.ANOMALY_SCORE, DRIFT_SCORE = @drift
      WHEN NOT MATCHED THEN INSERT (MODEL_NAME, MODEL_VERSION, ENTITY_ID, EVENT_TIME_UTC,
        PREDICTED_VALUE, ACTUAL_VALUE, ANOMALY_SCORE, IS_ANOMALY, DRIFT_SCORE)
      VALUES (@modelName, @modelVersion, source.TAG_ID, source.EVENT_TIME_UTC,
        source.PREDICTED_VALUE, source.ACTUAL_VALUE, source.ANOMALY_SCORE, 1, @drift);
    `, {
      detected: JSON.stringify(detected), modelName: model.model_name,
      modelVersion: model.model_version, drift: psiProxy
    });
  } else if (detected.length > 0) {
    await pgPool.query(
      `
      INSERT INTO ml_inference_predictions (
        model_name, model_version, entity_id, event_time_utc,
        predicted_value, actual_value, anomaly_score, is_anomaly, drift_score
      )
      SELECT $1, $2, u.entity_id, u.event_time_utc, u.predicted_value, u.actual_value, u.anomaly_score, true, $3
      FROM UNNEST($4::varchar[], $5::timestamptz[], $6::float8[], $7::float8[], $8::float8[])
        AS u(entity_id, event_time_utc, predicted_value, actual_value, anomaly_score)
      ON CONFLICT (model_name, model_version, entity_id, event_time_utc) DO UPDATE SET
        predicted_value = EXCLUDED.predicted_value,
        actual_value = EXCLUDED.actual_value,
        anomaly_score = EXCLUDED.anomaly_score,
        drift_score = EXCLUDED.drift_score;
      `,
      [
        model.model_name,
        model.model_version,
        psiProxy,
        detected.map((d) => d.tag_id),
        detected.map((d) => d.event_time_utc),
        detected.map((d) => d.expected),
        detected.map((d) => d.actual),
        detected.map((d) => d.score),
      ]
    );
  }

  // FinOps: retenção das predições online, runs e auditoria antiga
  try {
    await Promise.all([
      queryLakehouseRows(
        `DELETE FROM ml_inference_predictions WHERE created_at < CURRENT_TIMESTAMP - ($1::int * INTERVAL '1 day')`,
        'DELETE dbo.ENG_LAKEHOUSE_ML_PREDICOES WHERE CREATED_AT < DATEADD(day, -@p1, SYSUTCDATETIME())',
        [ML_PREDICTIONS_RETENTION_DAYS]
      ),
      queryLakehouseRows(
        `DELETE FROM ml_training_runs WHERE started_at < CURRENT_TIMESTAMP - ($1::int * INTERVAL '1 day')`,
        'DELETE dbo.ENG_LAKEHOUSE_ML_TREINAMENTOS WHERE STARTED_AT < DATEADD(day, -@p1, SYSUTCDATETIME())',
        [AUDIT_RETENTION_DAYS]
      ),
      queryLakehouseRows(
        `DELETE FROM tag_config_audit WHERE changed_at < CURRENT_TIMESTAMP - ($1::int * INTERVAL '1 day')`,
        'DELETE dbo.ENG_LAKEHOUSE_TAGS_AUDITORIA WHERE CHANGED_AT < DATEADD(day, -@p1, SYSUTCDATETIME())',
        [AUDIT_RETENTION_DAYS]
      ),
    ]);
  } catch {
    // Retenção é best-effort
  }

  const durationSec = Number(((Date.now() - startedAt) / 1000).toFixed(2));

  await queryLakehouseRows(
    `
    INSERT INTO ml_training_runs (
      run_id, model_name, model_version, status, rows_trained,
      duration_sec, estimated_compute_cost_usd, data_drift_psi, metrics, finished_at
    ) VALUES ($1, $2, $3, 'SUCCEEDED', $4, $5, 0.0001, $6, $7::jsonb, CURRENT_TIMESTAMP);
    `,
    `INSERT dbo.ENG_LAKEHOUSE_ML_TREINAMENTOS (
      RUN_ID, MODEL_NAME, MODEL_VERSION, STATUS, ROWS_TRAINED,
      DURATION_SEC, ESTIMATED_COMPUTE_COST_USD, DATA_DRIFT_PSI, METRICS, FINISHED_AT
    ) VALUES (@p1, @p2, @p3, 'SUCCEEDED', @p4, @p5, 0.0001, @p6, @p7, SYSUTCDATETIME());`,
    [
      runId,
      model.model_name,
      model.model_version,
      rows.length,
      durationSec,
      psiProxy,
      JSON.stringify({
        anomalies_detected: anomalies,
        bad_quality_count: badQuality,
        z_threshold: zThreshold,
        mode: 'SIMULATION_SNAPSHOT',
      }),
    ]
  );

  return {
    run_id: runId,
    model_name: model.model_name,
    model_version: model.model_version,
    rows_evaluated: rows.length,
    anomalies_detected: anomalies,
    data_drift_psi: psiProxy,
    duration_sec: durationSec,
  };
}
