import datetime as dt

from dagster import (
    AssetCheckExecutionContext,
    AssetCheckResult,
    AssetExecutionContext,
    AssetSelection,
    DailyPartitionsDefinition,
    Definitions,
    MaterializeResult,
    MetadataValue,
    RunRequest,
    ScheduleDefinition,
    asset,
    asset_check,
    build_schedule_from_partitioned_job,
    define_asset_job,
    schedule,
)

from ops.bronze_to_silver import _get_s3_fs, run_bronze_to_silver_wap
from ops.ml_feature_store import (
    run_bronze_compaction,
    run_finops_retention_enforcer,
    run_ml_baseline_anomaly_and_drift,
    run_ml_feature_store_wap,
)
from ops.silver_to_gold import run_silver_to_gold_wap

daily_partitions = DailyPartitionsDefinition(start_date="2026-01-01")


@asset(
    partitions_def=daily_partitions,
    group_name="medallion_lakehouse",
    description="Camada Bronze: arquivos Parquet ZSTD particionados gravados pelo worker de ingestão.",
)
def bronze_telemetry_partition(context: AssetExecutionContext) -> MaterializeResult:
    partition_date = context.partition_key
    year, month, day = partition_date.split("-")
    fs = _get_s3_fs()
    prefix = f"bronze/plant=*/year={year}/month={month}/day={day}"
    files = fs.glob(f"{prefix}/*.parquet")

    return MaterializeResult(
        metadata={
            "partition_date": partition_date,
            "parquet_files_count": len(files),
            "bronze_prefix": MetadataValue.text(f"s3://{prefix}"),
        }
    )


@asset(
    partitions_def=daily_partitions,
    deps=[bronze_telemetry_partition],
    group_name="medallion_lakehouse",
    description="Camada Silver (WAP): telemetria deduplicada e validada em Parquet ZSTD.",
)
def silver_telemetry_partition(context: AssetExecutionContext) -> MaterializeResult:
    result = run_bronze_to_silver_wap(context.partition_key)
    return MaterializeResult(
        metadata={
            "partition": result["partition"],
            "status": result["status"],
            "records_published": result.get("records_published", 0),
            "target_uri": MetadataValue.text(result.get("target_uri", "")),
        }
    )


@asset(
    partitions_def=daily_partitions,
    deps=[silver_telemetry_partition],
    group_name="medallion_lakehouse",
    description="Camada Gold (WAP): agregações horárias e KPIs industriais por tag.",
)
def gold_hourly_kpis_partition(context: AssetExecutionContext) -> MaterializeResult:
    result = run_silver_to_gold_wap(context.partition_key)
    return MaterializeResult(
        metadata={
            "partition": result["partition"],
            "status": result["status"],
            "kpi_rows_published": result.get("kpi_rows_published", 0),
            "target_uri": MetadataValue.text(result.get("target_uri", "")),
        }
    )


@asset(
    partitions_def=daily_partitions,
    deps=[silver_telemetry_partition],
    group_name="mlops_feature_store",
    description="Feature Store ML (WAP): janelas alinhadas de 15m, lags e z-score em Parquet ZSTD.",
)
def ml_feature_store_partition(context: AssetExecutionContext) -> MaterializeResult:
    result = run_ml_feature_store_wap(context.partition_key)
    return MaterializeResult(
        metadata={
            "partition": result["partition"],
            "status": result["status"],
            "feature_rows": result.get("feature_rows", 0),
            "target_uri": MetadataValue.text(result.get("target_uri", "")),
        }
    )


@asset(
    partitions_def=daily_partitions,
    deps=[ml_feature_store_partition],
    group_name="mlops_feature_store",
    description="Avaliação MLOps baseline de anomalias (Z-Score) e drift (PSI) sobre a Feature Store.",
)
def ml_baseline_evaluation_partition(context: AssetExecutionContext) -> MaterializeResult:
    result = run_ml_baseline_anomaly_and_drift(context.partition_key)
    return MaterializeResult(
        metadata={
            "partition": result["partition"],
            "status": result["status"],
            "feature_rows_evaluated": result.get("feature_rows_evaluated", 0),
            "anomalies_detected": result.get("anomalies_detected", 0),
            "data_drift_psi": result.get("data_drift_psi", 0.0),
        }
    )


@asset(
    partitions_def=daily_partitions,
    deps=[silver_telemetry_partition],
    group_name="finops_maintenance",
    description="Compactação FinOps de microbatches Bronze em Parquet ZSTD consolidado.",
)
def bronze_compaction_partition(context: AssetExecutionContext) -> MaterializeResult:
    result = run_bronze_compaction(context.partition_key)
    return MaterializeResult(
        metadata={
            "partition": result["partition"],
            "status": result["status"],
            "compacted_plants": result.get("compacted_plants", 0),
            "files_removed": result.get("files_removed", 0),
        }
    )


@asset(
    partitions_def=daily_partitions,
    deps=[bronze_compaction_partition],
    group_name="finops_maintenance",
    description="Expurgo físico (TTL) de partições S3 expiradas conforme finops_lifecycle_policies e limpeza de staging.",
)
def finops_retention_enforcer_partition(context: AssetExecutionContext) -> MaterializeResult:
    result = run_finops_retention_enforcer(context.partition_key)
    return MaterializeResult(
        metadata={
            "reference_date": result["reference_date"],
            "expired_files_removed": result["expired_files_removed"],
            "staging_files_cleaned": result["staging_files_cleaned"],
        }
    )


@asset_check(asset=silver_telemetry_partition, description="Verifica ausência de artefatos órfãos na área de staging WAP.")
def check_silver_no_orphaned_staging(context: AssetCheckExecutionContext) -> AssetCheckResult:
    fs = _get_s3_fs()
    orphans = fs.glob("silver/_staging/**/*.parquet")
    return AssetCheckResult(
        passed=len(orphans) == 0,
        metadata={"orphaned_staging_files": len(orphans)},
    )


medallion_mlops_daily_job = define_asset_job(
    name="medallion_mlops_daily_job",
    selection=AssetSelection.all(),
    partitions_def=daily_partitions,
)

daily_medallion_mlops_schedule = build_schedule_from_partitioned_job(
    job=medallion_mlops_daily_job,
    hour_of_day=1,
    minute_of_hour=30,
)

intraday_bronze_silver_job = define_asset_job(
    name="intraday_bronze_silver_job",
    selection=AssetSelection.assets(silver_telemetry_partition, bronze_compaction_partition),
    partitions_def=daily_partitions,
)


@schedule(
    job=intraday_bronze_silver_job,
    cron_schedule="0 */3 * * *",
    execution_timezone="UTC",
)
def intraday_compaction_silver_schedule():
    """Compacta a Bronze e atualiza a Silver a cada 3 horas para evitar small files sem competir com o horário de pico."""
    today_key = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d")
    return RunRequest(partition_key=today_key)


defs = Definitions(
    assets=[
        bronze_telemetry_partition,
        silver_telemetry_partition,
        gold_hourly_kpis_partition,
        ml_feature_store_partition,
        ml_baseline_evaluation_partition,
        bronze_compaction_partition,
        finops_retention_enforcer_partition,
    ],
    asset_checks=[check_silver_no_orphaned_staging],
    jobs=[medallion_mlops_daily_job, intraday_bronze_silver_job],
    schedules=[daily_medallion_mlops_schedule, intraday_compaction_silver_schedule],
)
