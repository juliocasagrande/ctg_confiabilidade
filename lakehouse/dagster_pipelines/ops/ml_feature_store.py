"""Pipeline MLOps (Feature Store + Baseline Anomaly/Drift) e Compactação FinOps Bronze."""

from __future__ import annotations

import json
import os
import re
import time
import uuid
from typing import Any, Dict

import psycopg2
from psycopg2.extras import execute_values

from ops.bronze_to_silver import (
    _discover_plants_for_date,
    _get_duckdb_s3_conn,
    _get_s3_fs,
)


def _validate_partition_date(partition_date: str) -> tuple[str, str, str]:
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", partition_date):
        raise ValueError(f"partition_date inválida: {partition_date}")
    year, month, day = partition_date.split("-")
    return year, month, day


def _sanitize_plant(plant_id: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "", plant_id) or "ALL"


def _get_pg_dsn() -> str:
    return os.environ["DATABASE_URL"]


def run_bronze_compaction(partition_date: str, plant_id: str = "ALL", min_files: int = 10) -> Dict[str, Any]:
    """Compacta microbatches pequenos da camada Bronze em um único Parquet ZSTD por usina/dia (FinOps)."""
    year, month, day = _validate_partition_date(partition_date)
    plant_id = _sanitize_plant(plant_id)
    fs = _get_s3_fs()
    plants = _discover_plants_for_date(fs, "bronze", year, month, day) if plant_id == "ALL" else [plant_id]

    compacted_plants = 0
    files_removed = 0
    total_rows = 0

    conn = _get_duckdb_s3_conn()
    try:
        for current_plant in plants:
            prefix = f"bronze/plant={current_plant}/year={year}/month={month}/day={day}"
            files = sorted(fs.glob(f"{prefix}/*.parquet"))
            if len(files) < min_files:
                continue

            # Compacta em blocos de até 250 arquivos para não saturar conexões HTTP no MinIO
            # e usa lista explícita de arquivos para evitar race condition com ingestão ativa.
            batch_files = files[:250]
            staging_key = f"bronze/_staging/plant={current_plant}/year={year}/month={month}/day={day}/compacted.parquet"
            target_key = f"{prefix}/compacted_{year}{month}{day}_{int(time.time())}.parquet"

            files_sql_list = "[" + ", ".join(f"'s3://{p}'" for p in batch_files) + "]"
            src_cnt = conn.execute(
                f"SELECT COUNT(*) FROM read_parquet({files_sql_list});"
            ).fetchone()[0]
            conn.execute(
                f"""
                COPY (
                    SELECT * FROM read_parquet({files_sql_list})
                    ORDER BY tag_id, event_time_utc
                ) TO 's3://{staging_key}' (FORMAT PARQUET, CODEC 'ZSTD');
                """
            )
            dst_cnt = conn.execute(
                f"SELECT COUNT(*) FROM read_parquet('s3://{staging_key}');"
            ).fetchone()[0]
            if int(src_cnt) != int(dst_cnt) or int(dst_cnt) == 0:
                fs.rm(staging_key)
                raise ValueError(f"Auditoria de compactação falhou ({current_plant}): src={src_cnt}, dst={dst_cnt}")

            fs.copy(staging_key, target_key)
            fs.rm(staging_key)
            to_delete = [old_file for old_file in batch_files if old_file != target_key]
            for i in range(0, len(to_delete), 500):
                batch = to_delete[i : i + 500]
                fs.rm(batch)
                files_removed += len(batch)

            compacted_plants += 1
            total_rows += int(dst_cnt)
    finally:
        conn.close()

    return {
        "partition": partition_date,
        "status": "COMPACTED" if compacted_plants > 0 else "SKIPPED_BELOW_THRESHOLD",
        "compacted_plants": compacted_plants,
        "files_removed": files_removed,
        "rows_compacted": total_rows,
    }


def run_ml_feature_store_wap(partition_date: str, plant_id: str = "ALL") -> Dict[str, Any]:
    """
    Materializa Feature Store temporal alinhada (janelas de 15m + lags + z-score)
    a partir da camada Silver para consumo eficiente de treino e inferência ML (FinOps).
    """
    year, month, day = _validate_partition_date(partition_date)
    plant_id = _sanitize_plant(plant_id)
    fs = _get_s3_fs()
    plants = _discover_plants_for_date(fs, "silver", year, month, day) if plant_id == "ALL" else [plant_id]

    if not plants:
        return {"partition": partition_date, "status": "SKIPPED_NO_SILVER", "feature_rows": 0}

    total_features = 0
    last_uri = ""

    conn = _get_duckdb_s3_conn()
    try:
        for current_plant in plants:
            silver_key = f"silver/plant={current_plant}/year={year}/month={month}/day={day}/telemetry.parquet"
            if not fs.exists(silver_key):
                continue

            staging_key = f"gold/_staging/ml_features/plant={current_plant}/year={year}/month={month}/day={day}/features.parquet"
            publish_key = f"gold/ml_features/plant={current_plant}/year={year}/month={month}/day={day}/features.parquet"
            wide_staging_key = f"gold/_staging/ml_features_wide/plant={current_plant}/year={year}/month={month}/day={day}/wide_features.parquet"
            wide_publish_key = f"gold/ml_features_wide/plant={current_plant}/year={year}/month={month}/day={day}/wide_features.parquet"

            conn.execute(
                f"""
                COPY (
                    WITH bucketed AS (
                        SELECT
                            '{current_plant}' AS plant_id,
                            tag_id,
                            time_bucket(INTERVAL '15 minutes', event_time_utc) AS feature_ts_utc,
                            AVG(value) AS avg_15m,
                            COALESCE(STDDEV_SAMP(value), 0.0) AS std_15m,
                            MIN(value) AS min_15m,
                            MAX(value) AS max_15m,
                            MAX(value) - MIN(value) AS spread_15m,
                            COUNT(*) AS sample_count,
                            100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / COUNT(*) AS good_quality_pct
                        FROM read_parquet('s3://{silver_key}')
                        GROUP BY tag_id, time_bucket(INTERVAL '15 minutes', event_time_utc)
                    ),
                    tag_bounds AS (
                        SELECT
                            tag_id,
                            MIN(feature_ts_utc) AS min_ts,
                            MAX(feature_ts_utc) AS max_ts
                        FROM bucketed
                        GROUP BY tag_id
                    ),
                    spine AS (
                        SELECT
                            b.tag_id,
                            UNNEST(GENERATE_SERIES(b.min_ts, b.max_ts, INTERVAL '15 minutes')) AS feature_ts_utc
                        FROM tag_bounds b
                    ),
                    locf_grid AS (
                        SELECT
                            '{current_plant}' AS plant_id,
                            s.tag_id,
                            s.feature_ts_utc,
                            LAST_VALUE(bk.avg_15m IGNORE NULLS) OVER (
                                PARTITION BY s.tag_id ORDER BY s.feature_ts_utc
                                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                            ) AS avg_15m,
                            COALESCE(bk.std_15m, 0.0) AS std_15m,
                            LAST_VALUE(bk.min_15m IGNORE NULLS) OVER (
                                PARTITION BY s.tag_id ORDER BY s.feature_ts_utc
                                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                            ) AS min_15m,
                            LAST_VALUE(bk.max_15m IGNORE NULLS) OVER (
                                PARTITION BY s.tag_id ORDER BY s.feature_ts_utc
                                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                            ) AS max_15m,
                            COALESCE(bk.spread_15m, 0.0) AS spread_15m,
                            COALESCE(bk.sample_count, 0) AS sample_count,
                            COALESCE(bk.good_quality_pct, 100.0) AS good_quality_pct,
                            (bk.sample_count IS NULL) AS is_locf_filled
                        FROM spine s
                        LEFT JOIN bucketed bk
                          ON bk.tag_id = s.tag_id AND bk.feature_ts_utc = s.feature_ts_utc
                    ),
                    with_lags AS (
                        SELECT
                            *,
                            LAG(avg_15m, 1) OVER (PARTITION BY tag_id ORDER BY feature_ts_utc) AS lag_1_avg,
                            AVG(avg_15m) OVER (PARTITION BY tag_id) AS daily_baseline_mean,
                            COALESCE(STDDEV_SAMP(avg_15m) OVER (PARTITION BY tag_id), 0.0) AS daily_baseline_std
                        FROM locf_grid
                    )
                    SELECT
                        plant_id,
                        tag_id,
                        feature_ts_utc,
                        avg_15m,
                        std_15m,
                        min_15m,
                        max_15m,
                        spread_15m,
                        COALESCE(avg_15m - lag_1_avg, 0.0) AS delta_15m,
                        CASE
                            WHEN daily_baseline_std > 1e-6 THEN (avg_15m - daily_baseline_mean) / daily_baseline_std
                            ELSE 0.0
                        END AS zscore_15m,
                        sample_count,
                        good_quality_pct,
                        is_locf_filled
                    FROM with_lags
                    ORDER BY tag_id, feature_ts_utc
                ) TO 's3://{staging_key}' (FORMAT PARQUET, CODEC 'ZSTD');
                """
            )

            audit = conn.execute(
                f"""
                SELECT
                    COUNT(*) AS total_rows,
                    SUM(CASE WHEN tag_id IS NULL OR avg_15m IS NULL THEN 1 ELSE 0 END) AS null_rows
                FROM read_parquet('s3://{staging_key}');
                """
            ).fetchone()

            row_cnt, null_rows = int(audit[0]), int(audit[1])
            if row_cnt == 0 or null_rows > 0:
                fs.rm(staging_key)
                raise ValueError(f"Auditoria Feature Store falhou ({current_plant}): rows={row_cnt}, nulls={null_rows}")

            fs.copy(staging_key, publish_key)
            fs.rm(staging_key)

            # Materializa visão Multivariada Wide por Equipamento/Unidade para modelos XGBoost/Ridge
            conn.execute(
                f"""
                COPY (
                    SELECT
                        plant_id,
                        COALESCE(
                            NULLIF(REGEXP_EXTRACT(tag_id, '^([A-Z0-9_-]+_(?:UG\\d+|SPE\\d+_AEG\\d+|SE|HIDRO|USINA))', 1), ''),
                            plant_id
                        ) AS asset_group_id,
                        feature_ts_utc,
                        AVG(CASE WHEN tag_id ILIKE '%POTENCIA_ATIVA%' OR tag_id ILIKE '%GER%' THEN avg_15m END) AS active_power_avg,
                        AVG(CASE WHEN tag_id ILIKE '%POTENCIA_REATIVA%' OR tag_id ILIKE '%TENSAO%' THEN avg_15m END) AS reactive_or_voltage_avg,
                        AVG(CASE WHEN tag_id ILIKE '%VENTO%' OR tag_id ILIKE '%VELOC%' OR tag_id ILIKE '%ROTACAO%' OR tag_id ILIKE '%QAFL%' THEN avg_15m END) AS flow_or_speed_avg,
                        AVG(CASE WHEN tag_id ILIKE '%TEMP%' OR tag_id ILIKE '%INCLINACAO%' OR tag_id ILIKE '%CHUVA%' OR tag_id ILIKE '%HM%' THEN avg_15m END) AS env_or_temp_avg,
                        MAX(ABS(zscore_15m)) AS max_abs_zscore,
                        COUNT(DISTINCT tag_id) AS signals_count
                    FROM read_parquet('s3://{publish_key}')
                    GROUP BY 1, 2, 3
                    ORDER BY asset_group_id, feature_ts_utc
                ) TO 's3://{wide_staging_key}' (FORMAT PARQUET, CODEC 'ZSTD');
                """
            )
            fs.copy(wide_staging_key, wide_publish_key)
            fs.rm(wide_staging_key)

            total_features += row_cnt
            last_uri = f"s3://{publish_key}"
    finally:
        conn.close()

    if total_features > 0:
        try:
            with psycopg2.connect(_get_pg_dsn(), connect_timeout=3) as pg_conn:
                with pg_conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE ml_feature_definitions
                        SET last_materialized_at = CURRENT_TIMESTAMP,
                            last_output_uri = %s
                        WHERE enabled = true;
                        """,
                        (last_uri,),
                    )
        except Exception:
            pass

    return {
        "partition": partition_date,
        "status": "PUBLISHED" if total_features > 0 else "SKIPPED_NO_SILVER",
        "plants_processed": len(plants),
        "feature_rows": total_features,
        "target_uri": last_uri,
    }


def run_ml_baseline_anomaly_and_drift(partition_date: str, plant_id: str = "ALL") -> Dict[str, Any]:
    """Executa detecção estatística baseline (Z-Score + PSI proxy) sobre a Feature Store Gold."""
    started = time.monotonic()
    year, month, day = _validate_partition_date(partition_date)
    plant_id = _sanitize_plant(plant_id)
    fs = _get_s3_fs()

    pattern = (
        f"gold/ml_features/plant=*/year={year}/month={month}/day={day}/features.parquet"
        if plant_id == "ALL"
        else f"gold/ml_features/plant={plant_id}/year={year}/month={month}/day={day}/features.parquet"
    )
    feature_files = fs.glob(pattern)
    if not feature_files:
        return {"partition": partition_date, "status": "SKIPPED_NO_FEATURES", "anomalies_detected": 0}

    run_id = f"mlrun_{uuid.uuid4().hex[:12]}"
    conn = _get_duckdb_s3_conn()
    try:
        # Lê a Feature Store apenas uma vez em TEMP TABLE para estatísticas e top anomalias
        conn.execute(
            f"""
            CREATE OR REPLACE TEMP TABLE tmp_eval_features AS
            SELECT tag_id, feature_ts_utc, avg_15m, zscore_15m
            FROM read_parquet('s3://{pattern}');
            """
        )
        stats = conn.execute(
            """
            SELECT
                COUNT(*) AS total_rows,
                SUM(CASE WHEN ABS(zscore_15m) >= 3.0 THEN 1 ELSE 0 END) AS anomalies,
                COALESCE(AVG(ABS(zscore_15m)), 0.0) AS mean_abs_z
            FROM tmp_eval_features;
            """
        ).fetchone()

        top_anomalies = conn.execute(
            """
            SELECT tag_id, feature_ts_utc, avg_15m, ABS(zscore_15m) AS score
            FROM tmp_eval_features
            WHERE ABS(zscore_15m) >= 3.0
            ORDER BY ABS(zscore_15m) DESC
            LIMIT 50;
            """
        ).fetchall()
    finally:
        conn.close()

    total_rows = int(stats[0] or 0)
    anomalies_cnt = int(stats[1] or 0)
    psi_proxy = round(min(1.0, float(stats[2] or 0.0) * 0.12), 4)
    duration_sec = round(time.monotonic() - started, 2)
    est_cost = round(max(0.0001, (duration_sec / 3600.0) * 0.08), 4)

    try:
        with psycopg2.connect(_get_pg_dsn(), connect_timeout=3) as pg_conn:
            with pg_conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO ml_training_runs (
                        run_id, model_name, model_version, status, rows_trained,
                        duration_sec, estimated_compute_cost_usd, data_drift_psi, metrics, finished_at
                    ) VALUES (%s, %s, %s, 'SUCCEEDED', %s, %s, %s, %s, %s::jsonb, CURRENT_TIMESTAMP);
                    """,
                    (
                        run_id,
                        "hydro_wind_zscore_baseline",
                        "v1.0.0",
                        total_rows,
                        duration_sec,
                        est_cost,
                        psi_proxy,
                        json.dumps({"anomalies_detected": anomalies_cnt, "partition": partition_date}),
                    ),
                )
                if top_anomalies:
                    execute_values(
                        cur,
                        """
                        INSERT INTO ml_inference_predictions (
                            model_name, model_version, entity_id, event_time_utc,
                            predicted_value, actual_value, anomaly_score, is_anomaly, drift_score
                        ) VALUES %s
                        ON CONFLICT (model_name, model_version, entity_id, event_time_utc) DO UPDATE SET
                            actual_value = EXCLUDED.actual_value,
                            anomaly_score = EXCLUDED.anomaly_score,
                            drift_score = EXCLUDED.drift_score;
                        """,
                        [
                            ("hydro_wind_zscore_baseline", "v1.0.0", tag_id, ts_utc, float(val), float(val), round(float(score), 4), psi_proxy)
                            for tag_id, ts_utc, val, score in top_anomalies
                        ],
                        template="(%s, %s, %s, %s, %s, %s, %s, true, %s)",
                        page_size=100,
                    )
    except Exception:
        pass

    try:
        artifact_key = "ml-artifacts/models/hydro_wind_zscore_baseline/v1.0.0/spec.json"
        spec_payload = {
            "model_name": "hydro_wind_zscore_baseline",
            "model_version": "v1.0.0",
            "partition_evaluated": partition_date,
            "feature_rows_evaluated": total_rows,
            "anomalies_detected": anomalies_cnt,
            "data_drift_psi": psi_proxy,
        }
        with fs.open(artifact_key, "wb") as f:
            f.write(json.dumps(spec_payload, indent=2).encode("utf-8"))
    except Exception:
        pass

    return {
        "partition": partition_date,
        "status": "EVALUATED",
        "run_id": run_id,
        "feature_rows_evaluated": total_rows,
        "anomalies_detected": anomalies_cnt,
        "data_drift_psi": psi_proxy,
    }


def run_finops_retention_enforcer(reference_date: str) -> Dict[str, Any]:
    """
    Executa expurgo físico (TTL) das partições S3 vencidas segundo `finops_lifecycle_policies`
    e remove arquivos temporários órfãos em `_staging/`.
    """
    import datetime as dt

    year, month, day = _validate_partition_date(reference_date)
    ref_dt = dt.date(int(year), int(month), int(day))
    fs = _get_s3_fs()

    policies = {"BRONZE": 90, "SILVER": 1825, "GOLD": 1825, "ML_FEATURES": 730}
    try:
        with psycopg2.connect(_get_pg_dsn(), connect_timeout=3) as pg_conn:
            with pg_conn.cursor() as cur:
                cur.execute("SELECT layer, retention_days FROM finops_lifecycle_policies;")
                for layer, rdays in cur.fetchall():
                    policies[str(layer)] = int(rdays)
    except Exception:
        pass

    layer_globs = {
        "BRONZE": "bronze/plant=*/year=*/month=*/day=*/*.parquet",
        "SILVER": "silver/plant=*/year=*/month=*/day=*/*.parquet",
        "GOLD": "gold/plant=*/year=*/month=*/day=*/*.parquet",
        "ML_FEATURES": "gold/ml_features/plant=*/year=*/month=*/day=*/*.parquet",
    }

    expired_paths: list[str] = []
    for layer_name, glob_pat in layer_globs.items():
        retention_days = policies.get(layer_name, 365)
        cutoff = ref_dt - dt.timedelta(days=retention_days)
        for path in fs.glob(glob_pat):
            m = re.search(r"year=(\d{4})/month=(\d{2})/day=(\d{2})", path)
            if not m:
                continue
            try:
                file_date = dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
                if file_date < cutoff:
                    expired_paths.append(path)
            except ValueError:
                continue

    expired_removed = 0
    for i in range(0, len(expired_paths), 500):
        batch = expired_paths[i : i + 500]
        fs.rm(batch)
        expired_removed += len(batch)

    staging_paths: list[str] = []
    for stg_pat in ("bronze/_staging/**/*.parquet", "silver/_staging/**/*.parquet", "gold/_staging/**/*.parquet"):
        staging_paths.extend(fs.glob(stg_pat))

    staging_removed = 0
    for i in range(0, len(staging_paths), 500):
        batch = staging_paths[i : i + 500]
        fs.rm(batch)
        staging_removed += len(batch)

    return {
        "reference_date": reference_date,
        "expired_files_removed": expired_removed,
        "staging_files_cleaned": staging_removed,
    }
