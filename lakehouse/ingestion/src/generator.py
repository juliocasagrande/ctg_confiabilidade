import logging
import os
import tempfile
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import psycopg2
from psycopg2.extras import RealDictCursor, execute_values

from connector_base import BaseTelemetryConnector, TagDefinition
from pi_afsdk_connector import PIAFSDKConfig, PIAFSDKConnector
from pi_web_api_connector import PIWebAPIConfig, PIWebAPIConnector
import sql_server_ingestion
from writer import ParquetSpoolWriter


def _load_lakehouse_dotenv() -> None:
    """Carrega lakehouse/.env sem sobrescrever variáveis já presentes no ambiente (modo nativo Windows/NSSM)."""
    env_path = Path(__file__).resolve().parents[2] / ".env"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_lakehouse_dotenv()

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger("lakehouse-ingestion")

_LAKEHOUSE_DATA_ROOT = Path(__file__).resolve().parents[2] / "data"
DATABASE_URL = os.getenv("DATABASE_URL")
USE_SQL_SERVER = os.getenv("LAKEHOUSE_DATABASE_ENGINE", "postgres").lower() == "sqlserver"
STORAGE_BACKEND = os.getenv("STORAGE_BACKEND", "local")
LAKEHOUSE_DATA_DIR = os.getenv("LAKEHOUSE_DATA_DIR", str(_LAKEHOUSE_DATA_ROOT / "storage"))
MINIO_ENDPOINT = os.getenv("MINIO_ENDPOINT", "127.0.0.1:9000")
MINIO_ACCESS_KEY = os.getenv("MINIO_ACCESS_KEY")
MINIO_SECRET_KEY = os.getenv("MINIO_SECRET_KEY")
MINIO_BUCKET = os.getenv("MINIO_BUCKET", "bronze")
SPOOL_DIR = os.getenv("SPOOL_DIR", str(_LAKEHOUSE_DATA_ROOT / "spool"))
HEARTBEAT_FILE = Path(
    os.getenv("INGESTION_HEARTBEAT_FILE", str(Path(tempfile.gettempdir()) / "lakehouse_ingestion_heartbeat"))
)
POLL_INTERVAL_SEC = float(os.getenv("POLL_INTERVAL_SEC", os.getenv("SIMULATION_INTERVAL_SEC", "5.0")))
BATCH_SIZE_EVENTS = int(os.getenv("BATCH_SIZE_EVENTS", "250"))


def get_db_connection():
    if USE_SQL_SERVER:
        return sql_server_ingestion.connect()
    if not DATABASE_URL:
        raise RuntimeError("Configure DATABASE_URL para iniciar a coleta.")
    return psycopg2.connect(
        DATABASE_URL,
        cursor_factory=RealDictCursor,
        connect_timeout=5,
        application_name="lakehouse-ingestion-worker",
        keepalives=1,
        keepalives_idle=30,
    )


def is_acquisition_enabled(cur) -> bool:
    if USE_SQL_SERVER:
        return sql_server_ingestion.acquisition_enabled(cur)
    """Verifica na tabela acquisition_endpoints se o endpoint PI ativo (PI_ILSVPPI01) está habilitado."""
    try:
        cur.execute(
            """
            SELECT enabled
            FROM acquisition_endpoints
            WHERE endpoint_id = 'PI_ILSVPPI01'
            LIMIT 1;
            """
        )
        row = cur.fetchone()
        if row is None:
            return True
        return bool(row["enabled"])
    except Exception:
        return True


def load_enabled_tags(cur) -> List[TagDefinition]:
    if USE_SQL_SERVER:
        rows = sql_server_ingestion.enabled_tags(cur)
    else:
        cur.execute(
            """
        SELECT t.tag_id, t.equipment_id, t.source_system, t.source_node_id,
               t.tag_type, t.engineering_unit, t.sampling_interval_ms, t.deadband_value,
               t.lower_limit, t.upper_limit, t.alarm_low, t.alarm_high, t.config_version,
               COALESCE(u.plant_id, 'GENERAL') AS plant_id,
               COALESCE(u.unit_id, 'GENERAL') AS unit_id
        FROM tag_catalog t
        LEFT JOIN equipment e ON e.equipment_id = t.equipment_id
        LEFT JOIN generation_unit u ON u.unit_id = e.unit_id
        WHERE t.enabled = true
        ORDER BY t.tag_id;
            """
        )
        rows = cur.fetchall()
    return [
        TagDefinition(
            tag_id=r["tag_id"],
            equipment_id=r["equipment_id"],
            source_system=r["source_system"],
            source_node_id=r["source_node_id"],
            tag_type=r["tag_type"],
            engineering_unit=r["engineering_unit"] or "",
            sampling_interval_ms=int(r["sampling_interval_ms"]),
            deadband_value=float(r["deadband_value"] or 0.0),
            lower_limit=float(r["lower_limit"]) if r["lower_limit"] is not None else None,
            upper_limit=float(r["upper_limit"]) if r["upper_limit"] is not None else None,
            alarm_low=float(r["alarm_low"]) if r["alarm_low"] is not None else None,
            alarm_high=float(r["alarm_high"]) if r["alarm_high"] is not None else None,
            config_version=int(r["config_version"]),
            plant_id=r["plant_id"],
            unit_id=r["unit_id"],
        )
        for r in rows
    ]


def build_connector() -> BaseTelemetryConnector:
    mode = os.getenv("ACQUISITION_MODE", "PI_AFSDK").upper()
    pi_url = os.getenv("PI_WEB_API_URL", "").strip()

    if mode == "PI_WEB_API" and pi_url:
        cfg = PIWebAPIConfig(
            base_url=pi_url,
            data_server=os.getenv("PI_WEB_API_DATA_SERVER", "ILSVPPI01"),
            auth_type=os.getenv("PI_WEB_API_AUTH_TYPE", "BASIC"),
            username=os.getenv("PI_WEB_API_USERNAME", ""),
            password=os.getenv("PI_WEB_API_PASSWORD", ""),
            verify_ssl=os.getenv("PI_WEB_API_VERIFY_SSL", "true").lower() != "false",
            batch_size=int(os.getenv("PI_WEB_API_BATCH_SIZE", "200")),
        )
        logger.info("Modo PI_WEB_API ativo: %s (Data Server: %s)", cfg.base_url, cfg.data_server)
        return PIWebAPIConnector(cfg)

    cfg = PIAFSDKConfig(
        server_name=os.getenv("PI_SERVER_NAME", "ILSVPPI01").strip() or "ILSVPPI01",
        afsdk_dir=os.getenv("PI_AFSDK_DIR", r"C:\Program Files (x86)\PIPC\AF\PublicAssemblies\4.0").strip(),
        batch_size=int(os.getenv("PI_BATCH_SIZE", "300")),
        heartbeat_sec=float(os.getenv("PI_HEARTBEAT_SEC", "300")),
    )
    logger.info("Modo PI_AFSDK ativo: coletando dados reais do servidor PI '%s'.", cfg.server_name)
    return PIAFSDKConnector(cfg)


def load_initial_latest_values(cur) -> Dict[str, float]:
    if USE_SQL_SERVER:
        return sql_server_ingestion.initial_values(cur)
    cur.execute("SELECT tag_id, value::float8 AS value FROM telemetry_latest;")
    return {r["tag_id"]: float(r["value"]) for r in cur.fetchall() if r["value"] is not None}


def get_catalog_signature(cur) -> Tuple[int, str]:
    if USE_SQL_SERVER:
        return sql_server_ingestion.catalog_signature(cur)
    cur.execute(
        """
        SELECT COUNT(*)::int AS cnt, COALESCE(MAX(updated_at)::text, '') AS max_ts
        FROM tag_catalog
        WHERE enabled = true;
        """
    )
    row = cur.fetchone()
    return (int(row["cnt"] or 0), str(row["max_ts"] or ""))


def run_acquisition_loop() -> None:
    logger.info("Iniciando worker de aquisição PI (FinOps + Change-on-Value + Deadband)...")
    connector = build_connector()
    connector.connect()
    writer = ParquetSpoolWriter(
        minio_endpoint=MINIO_ENDPOINT,
        minio_access_key=MINIO_ACCESS_KEY,
        minio_secret_key=MINIO_SECRET_KEY,
        minio_bucket=MINIO_BUCKET,
        spool_dir=SPOOL_DIR,
        storage_backend=STORAGE_BACKEND,
        local_data_dir=LAKEHOUSE_DATA_DIR,
    )

    cached_tags: List[TagDefinition] = []
    cached_sig: Optional[Tuple[int, str]] = None
    last_catalog_check = 0.0
    seeded_initial = False
    last_acq_enabled: Optional[bool] = None
    conn = None

    try:
        while True:
            try:
                now_mono = time.monotonic()
                if conn is None or getattr(conn, "closed", False):
                    conn = get_db_connection()
                cur = conn.cursor()

                acq_enabled = is_acquisition_enabled(cur)
                if acq_enabled != last_acq_enabled:
                    if acq_enabled:
                        logger.info("Coleta PI ATIVADA (endpoint PI_ILSVPPI01 = true).")
                    else:
                        logger.info("Coleta PI PAUSADA (endpoint PI_ILSVPPI01 = false).")
                        writer.flush_to_minio(force=True)
                    last_acq_enabled = acq_enabled

                if not acq_enabled:
                    cur.close()
                    conn.rollback()
                    time.sleep(1.0)
                    continue

                if not seeded_initial:
                    init_vals = load_initial_latest_values(cur)
                    if hasattr(connector, "seed_last_values"):
                        connector.seed_last_values(init_vals)
                    seeded_initial = True

                if cached_sig is None or (now_mono - last_catalog_check) >= 3.0:
                    sig = get_catalog_signature(cur)
                    if sig != cached_sig:
                        cached_tags = load_enabled_tags(cur)
                        cached_sig = sig
                        logger.info("Catálogo PI recarregado em memória: %d pontos habilitados.", len(cached_tags))
                    last_catalog_check = now_mono

                events = connector.read_batch(cached_tags)

                if events and USE_SQL_SERVER:
                    sql_server_ingestion.store_latest(cur, events)
                elif events:
                    execute_values(
                        cur,
                        """
                        INSERT INTO telemetry_latest (tag_id, event_time_utc, value, quality_code, updated_at)
                        VALUES %s
                        ON CONFLICT (tag_id) DO UPDATE SET
                            event_time_utc = EXCLUDED.event_time_utc,
                            value = EXCLUDED.value,
                            quality_code = EXCLUDED.quality_code,
                            updated_at = CURRENT_TIMESTAMP
                        WHERE telemetry_latest.value IS DISTINCT FROM EXCLUDED.value
                           OR telemetry_latest.quality_code IS DISTINCT FROM EXCLUDED.quality_code;
                        """,
                        [(ev.tag_id, ev.event_time_utc, ev.value, ev.quality_code) for ev in events],
                        template="(%s, %s, %s, %s, CURRENT_TIMESTAMP)",
                        page_size=500,
                    )

                conn.commit()
                cur.close()

                if events:
                    spooled_count = writer.append_to_spool(events)
                    aged = writer.should_flush_by_age()
                    if spooled_count >= BATCH_SIZE_EVENTS or aged:
                        writer.flush_to_minio(force=aged)
                elif writer.should_flush_by_age():
                    writer.flush_to_minio(force=True)

                try:
                    HEARTBEAT_FILE.write_text(str(int(time.time())), encoding="utf-8")
                except OSError:
                    pass

                time.sleep(POLL_INTERVAL_SEC)
            except Exception as exc:
                logger.error("Erro no ciclo de aquisição/ingestão PI: %s", exc)
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    conn = None
                time.sleep(2.0)
    finally:
        if conn is not None and not getattr(conn, "closed", False):
            conn.close()
        try:
            writer.flush_to_minio(force=True)
        except Exception as exc:
            logger.warning("Não foi possível descarregar o spool no encerramento: %s", exc)
        connector.disconnect()


if __name__ == "__main__":
    import signal

    def _handle_sigterm(signum, frame):  # noqa: ARG001
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _handle_sigterm)
    run_acquisition_loop()
