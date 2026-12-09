import os
import re
from typing import Dict, Any

import duckdb
import psycopg2
import s3fs


_SAFE_MODEL_NAME_RE = re.compile(r"^[a-z][a-z0-9_]*$")
_PARTITION_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_FORBIDDEN_SQL_KEYWORDS_RE = re.compile(
    r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|COPY|ATTACH|DETACH|PRAGMA|CALL|EXPORT|IMPORT|SET|RESET|USE|LOAD|INSTALL|DESCRIBE|SUMMARIZE|EXPLAIN|VACUUM|CHECKPOINT|FORCE|PIVOT|UNPIVOT)\b",
    re.IGNORECASE,
)
_FORBIDDEN_SQL_FUNCS_RE = re.compile(
    r"\b(duckdb_[a-z0-9_]*|pragma_[a-z0-9_]*|current_setting|getenv|system|read_csv|read_csv_auto|read_text|read_blob|read_json|read_json_auto|read_ndjson|read_ndjson_auto|read_ndjson_objects|read_parquet|parquet_scan|parquet_metadata|parquet_schema|parquet_file_metadata|parquet_kv_metadata|glob|ls|http_get|http_post|iceberg_scan|delta_scan|sqlite_scan|postgres_scan|mysql_scan|excel_scan|st_read|read_xlsx)\b",
    re.IGNORECASE,
)
_URI_SCHEME_RE = re.compile(r"\b(s3|https?|file|hf|gs|az|abfss)://", re.IGNORECASE)


def _escape_sql_literal(value: str) -> str:
    return value.replace("'", "''")


def _validate_partition_date(partition_date: str) -> tuple[str, str, str]:
    if not _PARTITION_DATE_RE.match(partition_date):
        raise ValueError(f"partition_date inválida: {partition_date}")
    year, month, day = partition_date.split("-")
    return year, month, day


def _sanitize_plant(plant_id: str) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "", plant_id) or "ALL"


def _validate_model_name(model_name: str) -> str:
    clean = str(model_name or "").strip()
    if not _SAFE_MODEL_NAME_RE.match(clean):
        raise ValueError(f"Nome de modelo inválido: {model_name}")
    return clean


def _assert_safe_model_sql(raw_sql: str) -> str:
    trimmed = re.sub(r";+\s*$", "", str(raw_sql or "").strip())
    if not trimmed:
        raise ValueError("SQL do modelo vazio.")
    if "--" in trimmed or "/*" in trimmed or "*/" in trimmed or ";" in trimmed:
        raise ValueError("SQL do modelo contém comentários ou múltiplas instruções.")
    if not re.match(r"^(SELECT|WITH)\b", trimmed, re.IGNORECASE):
        raise ValueError("SQL do modelo deve iniciar com SELECT ou WITH.")
    if _FORBIDDEN_SQL_KEYWORDS_RE.search(trimmed):
        raise ValueError("SQL do modelo contém comando não permitido.")
    if _FORBIDDEN_SQL_FUNCS_RE.search(trimmed) or _URI_SCHEME_RE.search(trimmed):
        raise ValueError("SQL do modelo contém função ou URI externa não permitida.")
    return trimmed


def _load_medallion_rule(layer: str, plant_id: str) -> Dict[str, Any]:
    """Lê a regra ativa configurada pelo Superadmin no PostgreSQL (com fallback seguro)."""
    default_rule: Dict[str, Any] = {
        "deduplicate": True,
        "only_good_quality": False,
        "min_quality_pct": 0.0,
        "aggregation_bucket": "hour",
        "compute_avg": True,
        "compute_min_max": True,
        "compute_stddev": True,
    }
    dsn = os.getenv("DATABASE_URL")
    try:
        with psycopg2.connect(dsn or "", connect_timeout=3) as pg_conn:
            with pg_conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT deduplicate, only_good_quality, min_quality_pct,
                           aggregation_bucket, compute_avg, compute_min_max, compute_stddev
                    FROM medallion_rules
                    WHERE layer = %s AND enabled = true AND plant_id IN (%s, 'ALL')
                    ORDER BY CASE WHEN plant_id = %s THEN 0 ELSE 1 END, rule_id DESC
                    LIMIT 1;
                    """,
                    (layer, plant_id, plant_id),
                )
                row = cur.fetchone()
                if row:
                    return {
                        "deduplicate": bool(row[0]),
                        "only_good_quality": bool(row[1]),
                        "min_quality_pct": float(row[2] or 0),
                        "aggregation_bucket": str(row[3] or "hour"),
                        "compute_avg": bool(row[4]),
                        "compute_min_max": bool(row[5]),
                        "compute_stddev": bool(row[6]),
                    }
    except Exception:
        pass
    return default_rule


def _load_active_sql_models(layer: str):
    """Retorna modelos SQL (dbt-style) ativados para execução no pipeline Dagster."""
    dsn = os.getenv("DATABASE_URL")
    try:
        with psycopg2.connect(dsn or "", connect_timeout=3) as pg_conn:
            with pg_conn.cursor() as cur:
                cur.execute(
                    """
                    SELECT model_id, model_name, sql_query
                    FROM medallion_models
                    WHERE layer = %s AND is_pipeline_active = true
                    ORDER BY model_id ASC;
                    """,
                    (layer,),
                )
                return [
                    {"model_id": r[0], "model_name": r[1], "sql_query": r[2]}
                    for r in cur.fetchall()
                ]
    except Exception:
        return []


def _record_model_run(model_id: int, row_count: int, publish_uri: str):
    dsn = os.getenv("DATABASE_URL")
    try:
        with psycopg2.connect(dsn or "", connect_timeout=3) as pg_conn:
            with pg_conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE medallion_models
                    SET last_run_at = CURRENT_TIMESTAMP, last_run_rows = %s, last_publish_uri = %s
                    WHERE model_id = %s;
                    """,
                    (row_count, publish_uri, model_id),
                )
            pg_conn.commit()
    except Exception:
        pass


def _get_s3_fs() -> s3fs.S3FileSystem:
    endpoint = os.getenv("MINIO_ENDPOINT", "minio:9000")
    return s3fs.S3FileSystem(
        key=os.environ["MINIO_ACCESS_KEY"],
        secret=os.environ["MINIO_SECRET_KEY"],
        client_kwargs={"endpoint_url": f"http://{endpoint}"},
    )


def _get_duckdb_s3_conn() -> duckdb.DuckDBPyConnection:
    endpoint = os.getenv("MINIO_ENDPOINT", "minio:9000")
    access_key = os.environ["MINIO_ACCESS_KEY"]
    secret_key = os.environ["MINIO_SECRET_KEY"]
    use_ssl = os.getenv("MINIO_USE_SSL", "false").lower() == "true"
    threads = max(1, int(os.getenv("DUCKDB_THREADS", "4")))
    memory_limit = re.sub(r"[^0-9A-Za-z.]", "", os.getenv("DUCKDB_MEMORY_LIMIT", "1GB")) or "1GB"

    conn = duckdb.connect(":memory:")
    conn.execute("INSTALL httpfs; LOAD httpfs;")
    conn.execute(f"SET threads={threads};")
    conn.execute(f"SET memory_limit='{_escape_sql_literal(memory_limit)}';")
    conn.execute(f"SET s3_endpoint='{_escape_sql_literal(endpoint)}';")
    conn.execute(f"SET s3_access_key_id='{_escape_sql_literal(access_key)}';")
    conn.execute(f"SET s3_secret_access_key='{_escape_sql_literal(secret_key)}';")
    conn.execute(f"SET s3_use_ssl={'true' if use_ssl else 'false'};")
    conn.execute("SET s3_url_style='path';")
    conn.execute("SET enable_object_cache=true;")
    conn.execute("SET enable_http_metadata_cache=true;")
    conn.execute("SET http_keep_alive=false;")
    return conn


def _discover_plants_for_date(fs: s3fs.S3FileSystem, layer: str, year: str, month: str, day: str) -> list[str]:
    pattern = f"{layer}/plant=*/year={year}/month={month}/day={day}/*.parquet"
    files = fs.glob(pattern)
    plants = sorted({p.split("/")[1].replace("plant=", "") for p in files if len(p.split("/")) > 2 and p.split("/")[1].startswith("plant=")})
    return plants


def run_bronze_to_silver_wap(partition_date: str, plant_id: str = "ALL") -> Dict[str, Any]:
    """
    Executa transformação Bronze -> Silver com padrão Write-Audit-Publish (WAP)
    sobre todas as usinas com dados na partição incremental `partition_date` (YYYY-MM-DD).
    """
    year, month, day = _validate_partition_date(partition_date)
    plant_id = _sanitize_plant(plant_id)
    fs = _get_s3_fs()

    plants = _discover_plants_for_date(fs, "bronze", year, month, day) if plant_id == "ALL" else [plant_id]
    if not plants:
        return {
            "partition": partition_date,
            "status": "SKIPPED_EMPTY",
            "records_published": 0,
        }

    total_published = 0
    total_bad = 0
    last_uri = ""
    active_silver_models = _load_active_sql_models("SILVER")
    custom_models_ran = len(active_silver_models)

    conn = _get_duckdb_s3_conn()
    try:
        for current_plant in plants:
            bronze_prefix = f"bronze/plant={current_plant}/year={year}/month={month}/day={day}"
            bronze_files = fs.glob(f"{bronze_prefix}/*.parquet")
            if not bronze_files:
                continue

            staging_key = f"silver/_staging/plant={current_plant}/year={year}/month={month}/day={day}/telemetry.parquet"
            publish_key = f"silver/plant={current_plant}/year={year}/month={month}/day={day}/telemetry.parquet"
            quarantine_key = f"silver/_quarantine/plant={current_plant}/year={year}/month={month}/day={day}/quarantine.parquet"

            rule = _load_medallion_rule("SILVER", current_plant)
            select_kw = "SELECT DISTINCT" if rule["deduplicate"] else "SELECT"
            quality_filter = "AND quality_code = 192" if rule["only_good_quality"] else ""

            # FinOps: lê os arquivos Bronze do S3 apenas UMA vez por usina em TEMP TABLE,
            # evitando 3-4 full scans HTTP/S3 repetidos para quarentena, staging e views.
            conn.execute(
                f"CREATE OR REPLACE TEMP TABLE tmp_bronze_plant AS SELECT * FROM read_parquet('s3://{bronze_prefix}/*.parquet');"
            )
            conn.execute("CREATE OR REPLACE VIEW bronze_raw AS SELECT * FROM tmp_bronze_plant;")

            # DataOps Quarantine (DLQ): isola registros nulos ou de qualidade ruim para auditoria
            bad_cnt = conn.execute(
                """
                SELECT COUNT(*) FROM tmp_bronze_plant
                WHERE tag_id IS NULL OR value IS NULL OR quality_code != 192;
                """
            ).fetchone()[0]
            if int(bad_cnt or 0) > 0:
                conn.execute(
                    f"""
                    COPY (
                        SELECT *, CURRENT_TIMESTAMP AS quarantined_at_utc
                        FROM tmp_bronze_plant
                        WHERE tag_id IS NULL OR value IS NULL OR quality_code != 192
                    ) TO 's3://{quarantine_key}' (FORMAT PARQUET, CODEC 'ZSTD');
                    """
                )
            conn.execute(
                f"""
                COPY (
                    {select_kw}
                        tag_id,
                        event_time_utc,
                        ingest_time_utc,
                        CAST(value AS DOUBLE) AS value,
                        value_type,
                        quality_code,
                        engineering_unit,
                        source_system,
                        config_version
                    FROM tmp_bronze_plant
                    WHERE tag_id IS NOT NULL
                      AND value IS NOT NULL
                      {quality_filter}
                    ORDER BY tag_id, event_time_utc
                ) TO 's3://{staging_key}' (FORMAT PARQUET, CODEC 'ZSTD');
                """
            )

            audit_row = conn.execute(
                f"""
                SELECT
                    COUNT(*) AS total_rows,
                    SUM(CASE WHEN tag_id IS NULL OR value IS NULL THEN 1 ELSE 0 END) AS null_violations,
                    SUM(CASE WHEN quality_code != 192 THEN 1 ELSE 0 END) AS bad_quality_rows
                FROM read_parquet('s3://{staging_key}');
                """
            ).fetchone()

            total_rows, null_violations, bad_quality_rows = audit_row
            good_pct = (
                100.0 * (total_rows - bad_quality_rows) / total_rows if total_rows > 0 else 0.0
            )
            if total_rows == 0 or null_violations > 0 or good_pct < rule["min_quality_pct"]:
                fs.rm(staging_key)
                raise ValueError(
                    f"Falha na auditoria WAP Silver ({partition_date} / {current_plant}): "
                    f"total_rows={total_rows}, null_violations={null_violations}, "
                    f"good_pct={good_pct:.2f}% < min={rule['min_quality_pct']}%"
                )

            fs.copy(staging_key, publish_key)
            fs.rm(staging_key)

            total_published += int(total_rows)
            total_bad += int(bad_quality_rows)
            last_uri = f"s3://{publish_key}"

            for m in active_silver_models:
                m_name = _validate_model_name(m["model_name"])
                m_staging = f"silver/_staging/models/{m_name}.parquet"
                m_publish = f"silver/models/{m_name}.parquet"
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
        "status": "PUBLISHED" if total_published > 0 else "SKIPPED_EMPTY",
        "plants_processed": len(plants),
        "records_published": total_published,
        "bad_quality_rows": total_bad,
        "custom_models_executed": custom_models_ran,
        "target_uri": last_uri,
    }
