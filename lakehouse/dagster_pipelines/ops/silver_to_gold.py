import os
from typing import Dict, Any

from ops.bronze_to_silver import (
    _assert_safe_model_sql,
    _discover_plants_for_date,
    _get_duckdb_s3_conn,
    _get_s3_fs,
    _load_active_sql_models,
    _load_medallion_rule,
    _record_model_run,
    _sanitize_plant,
    _validate_model_name,
    _validate_partition_date,
)


def run_silver_to_gold_wap(partition_date: str, plant_id: str = "ALL") -> Dict[str, Any]:
    """
    Executa agregação Silver -> Gold (KPIs horários por tag) com padrão Write-Audit-Publish (WAP)
    para todas as usinas com partição Silver na data `partition_date` (YYYY-MM-DD).
    """
    year, month, day = _validate_partition_date(partition_date)
    plant_id = _sanitize_plant(plant_id)
    fs = _get_s3_fs()

    plants = _discover_plants_for_date(fs, "silver", year, month, day) if plant_id == "ALL" else [plant_id]
    if not plants:
        return {
            "partition": partition_date,
            "status": "SKIPPED_NO_SILVER",
            "kpi_rows_published": 0,
        }

    total_kpis = 0
    last_uri = ""
    active_gold_models = _load_active_sql_models("GOLD")
    custom_models_ran = len(active_gold_models)

    conn = _get_duckdb_s3_conn()
    try:
        for current_plant in plants:
            silver_key = f"silver/plant={current_plant}/year={year}/month={month}/day={day}/telemetry.parquet"
            if not fs.exists(silver_key):
                continue

            staging_key = f"gold/_staging/plant={current_plant}/year={year}/month={month}/day={day}/hourly_kpis.parquet"
            publish_key = f"gold/plant={current_plant}/year={year}/month={month}/day={day}/hourly_kpis.parquet"

            rule = _load_medallion_rule("GOLD", current_plant)
            bucket_expr = (
                "time_bucket(INTERVAL '15 minutes', event_time_utc)"
                if rule["aggregation_bucket"] == "15m"
                else "date_trunc('day', event_time_utc)"
                if rule["aggregation_bucket"] == "day"
                else "date_trunc('hour', event_time_utc)"
            )
            quality_where = "WHERE quality_code = 192" if rule["only_good_quality"] else ""
            avg_expr = "AVG(value)" if rule["compute_avg"] else "NULL::DOUBLE"
            min_expr = "MIN(value)" if rule["compute_min_max"] else "NULL::DOUBLE"
            max_expr = "MAX(value)" if rule["compute_min_max"] else "NULL::DOUBLE"
            std_expr = "COALESCE(STDDEV_SAMP(value), 0.0)" if rule["compute_stddev"] else "0.0"

            conn.execute(
                f"""
                COPY (
                    SELECT
                        tag_id,
                        {bucket_expr} AS bucket_hour_utc,
                        COUNT(*) AS sample_count,
                        {avg_expr} AS avg_value,
                        {min_expr} AS min_value,
                        {max_expr} AS max_value,
                        {std_expr} AS stddev_value,
                        100.0 * SUM(CASE WHEN quality_code = 192 THEN 1 ELSE 0 END) / COUNT(*) AS good_quality_pct
                    FROM read_parquet('s3://{silver_key}')
                    {quality_where}
                    GROUP BY tag_id, {bucket_expr}
                    ORDER BY tag_id, bucket_hour_utc
                ) TO 's3://{staging_key}' (FORMAT PARQUET, CODEC 'ZSTD');
                """
            )

            audit_row = conn.execute(
                f"""
                SELECT
                    COUNT(*) AS total_rows,
                    SUM(CASE WHEN sample_count <= 0 THEN 1 ELSE 0 END) AS invalid_kpis,
                    COALESCE(AVG(good_quality_pct), 0.0) AS avg_good_pct
                FROM read_parquet('s3://{staging_key}');
                """
            ).fetchone()

            total_rows, invalid_kpis, avg_good_pct = audit_row
            if total_rows == 0 or invalid_kpis > 0 or avg_good_pct < rule["min_quality_pct"]:
                fs.rm(staging_key)
                raise ValueError(
                    f"Falha na auditoria WAP Gold ({partition_date} / {current_plant}): "
                    f"total_rows={total_rows}, invalid_kpis={invalid_kpis}, "
                    f"avg_good_pct={avg_good_pct:.2f}% < min={rule['min_quality_pct']}%"
                )

            fs.copy(staging_key, publish_key)
            fs.rm(staging_key)

            total_kpis += int(total_rows)
            last_uri = f"s3://{publish_key}"

            if active_gold_models:
                bronze_prefix = f"bronze/plant={current_plant}/year={year}/month={month}/day={day}"
                if fs.glob(f"{bronze_prefix}/*.parquet"):
                    conn.execute(
                        f"CREATE OR REPLACE VIEW bronze_raw AS SELECT * FROM read_parquet('s3://{bronze_prefix}/*.parquet');"
                    )
                conn.execute(
                    f"CREATE OR REPLACE VIEW silver_telemetry AS SELECT * FROM read_parquet('s3://{silver_key}');"
                )
                conn.execute(
                    f"CREATE OR REPLACE VIEW gold_hourly_kpis AS SELECT * FROM read_parquet('s3://{publish_key}');"
                )

                for m in active_gold_models:
                    m_name = _validate_model_name(m["model_name"])
                    m_staging = f"gold/_staging/models/{m_name}.parquet"
                    m_publish = f"gold/models/{m_name}.parquet"
                    clean_sql = _assert_safe_model_sql(m["sql_query"])
                    conn.execute(f"COPY ({clean_sql}) TO 's3://{m_staging}' (FORMAT PARQUET, CODEC 'ZSTD');")
                    m_cnt = conn.execute(f"SELECT COUNT(*) FROM read_parquet('s3://{m_staging}');").fetchone()[0]
                    fs.copy(m_staging, m_publish)
                    fs.rm(m_staging)
                    _record_model_run(m["model_id"], int(m_cnt), f"s3://{m_publish}")
    finally:
        conn.close()

    return {
        "partition": partition_date,
        "status": "PUBLISHED" if total_kpis > 0 else "SKIPPED_NO_SILVER",
        "plants_processed": len(plants),
        "kpi_rows_published": total_kpis,
        "custom_models_executed": custom_models_ran,
        "target_uri": last_uri,
    }
