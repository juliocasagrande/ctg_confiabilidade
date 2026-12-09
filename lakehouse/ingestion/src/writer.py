import datetime
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Dict, List, Tuple

import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq

from connector_base import TelemetryEvent

logger = logging.getLogger("lakehouse-writer")
# Padrão de 4 GB para suportar ~3+ dias de queda de comunicação com a Azure (até 8.000 tags)
MAX_SPOOL_BYTES = int(os.getenv("MAX_SPOOL_BYTES", str(4 * 1024 * 1024 * 1024)))
MAX_SPOOL_SEGMENT_BYTES = int(os.getenv("MAX_SPOOL_SEGMENT_BYTES", str(16 * 1024 * 1024)))
MAX_SEGMENTS_PER_FLUSH = max(1, int(os.getenv("MAX_SEGMENTS_PER_FLUSH", "3")))

# DataOps: contrato de schema estável da camada Bronze. Sem ele, lotes compostos apenas por
# sinais digitais (0/1) eram inferidos pelo pandas como int64, gerando drift de tipo entre
# arquivos Parquet da mesma partição (problema para DuckDB/Silver).
BRONZE_SCHEMA = pa.schema(
    [
        pa.field("tag_id", pa.string()),
        pa.field("event_time_utc", pa.timestamp("ns", tz="UTC")),
        pa.field("ingest_time_utc", pa.timestamp("ns", tz="UTC")),
        pa.field("value", pa.float64()),
        pa.field("value_type", pa.string()),
        pa.field("quality_code", pa.int64()),
        pa.field("engineering_unit", pa.string()),
        pa.field("source_system", pa.string()),
        pa.field("config_version", pa.int64()),
    ]
)


class ParquetSpoolWriter:
    """Gerencia spool local persistente de microbatches e gravação colunar Parquet ZSTD (disco local ou S3/MinIO)."""

    def __init__(
        self,
        minio_endpoint: str = "127.0.0.1:9000",
        minio_access_key: str | None = None,
        minio_secret_key: str | None = None,
        minio_bucket: str = "bronze",
        spool_dir: str | None = None,
        plant_id: str = "JUPIA",
        unit_id: str = "GENERAL",
        max_flush_age_sec: float = float(os.getenv("SPOOL_FLUSH_AGE_SEC", "300.0")),
        min_events_per_plant: int = int(os.getenv("SPOOL_MIN_EVENTS_PER_PLANT", "50")),
        storage_backend: str | None = None,
        local_data_dir: str | None = None,
    ) -> None:
        self.minio_bucket = minio_bucket
        self.plant_id = plant_id
        self.unit_id = unit_id
        self.max_flush_age_sec = max_flush_age_sec
        self.min_events_per_plant = min_events_per_plant
        self.last_flush_mono = time.monotonic()

        default_lakehouse_data = Path(__file__).resolve().parents[2] / "data"
        resolved_spool = spool_dir or os.getenv("SPOOL_DIR") or str(default_lakehouse_data / "spool")
        self.spool_path = Path(resolved_spool)
        self.spool_path.mkdir(parents=True, exist_ok=True)
        self.spool_file = self.spool_path / "microbatch_spool.jsonl"
        self.segments_dir = self.spool_path / "spool_segments"
        self.segments_dir.mkdir(parents=True, exist_ok=True)
        self._segment_seq = 0

        raw_backend = (storage_backend or os.getenv("STORAGE_BACKEND") or "local").strip().lower()
        self.storage_backend = "s3" if raw_backend in ("s3", "minio") else "local"
        self.fs = None
        self.local_root: Path | None = None

        if self.storage_backend == "local":
            resolved_data = local_data_dir or os.getenv("LAKEHOUSE_DATA_DIR") or str(default_lakehouse_data / "storage")
            self.local_root = Path(resolved_data).resolve()
            (self.local_root / self.minio_bucket).mkdir(parents=True, exist_ok=True)
            logger.info("ParquetSpoolWriter em modo STORAGE_BACKEND=local (%s).", self.local_root / self.minio_bucket)
        else:
            import s3fs

            if not minio_access_key or not minio_secret_key:
                raise ValueError("Configure MINIO_ACCESS_KEY e MINIO_SECRET_KEY para armazenamento S3.")

            self.fs = s3fs.S3FileSystem(
                key=minio_access_key,
                secret=minio_secret_key,
                client_kwargs={"endpoint_url": f"http://{minio_endpoint}"},
            )
            logger.info("ParquetSpoolWriter em modo STORAGE_BACKEND=s3 (http://%s).", minio_endpoint)

        # Contador em memória: evita reler o spool inteiro (O(n)) a cada append
        self._spooled_count = self._count_spool_lines()
        if self._spooled_count:
            logger.info("Spool local recuperado após restart com %d eventos pendentes.", self._spooled_count)

    def _list_segments(self) -> List[Path]:
        return sorted(self.segments_dir.glob("seg_*.jsonl"))

    def _total_spool_bytes(self) -> int:
        total = self.spool_file.stat().st_size if self.spool_file.exists() else 0
        for seg in self._list_segments():
            try:
                total += seg.stat().st_size
            except OSError:
                pass
        return total

    def _count_file_lines(self, path: Path) -> int:
        if not path.exists():
            return 0
        with path.open("r", encoding="utf-8") as fh:
            return sum(1 for line in fh if line.strip())

    def _count_spool_lines(self) -> int:
        total = self._count_file_lines(self.spool_file)
        for seg in self._list_segments():
            total += self._count_file_lines(seg)
        return total

    def _rotate_active_spool_if_needed(self) -> None:
        """Sela o spool ativo em um segmento imutável ao atingir MAX_SPOOL_SEGMENT_BYTES."""
        if not self.spool_file.exists():
            return
        if self.spool_file.stat().st_size < MAX_SPOOL_SEGMENT_BYTES:
            return
        self._segment_seq = (self._segment_seq + 1) % 10000
        ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
        seg_path = self.segments_dir / f"seg_{ts}_{self._segment_seq:04d}.jsonl"
        os.replace(self.spool_file, seg_path)
        logger.info("Segmento de spool selado para buffer de contingência: %s", seg_path.name)

    def should_flush_by_age(self) -> bool:
        return (
            self._spooled_count > 0
            and (time.monotonic() - self.last_flush_mono) >= self.max_flush_age_sec
        )

    def append_to_spool(self, events: List[TelemetryEvent]) -> int:
        """Persiste eventos em disco local antes do flush para tolerância a falhas de rede."""
        if not events:
            return self._spooled_count
        if self._total_spool_bytes() >= MAX_SPOOL_BYTES:
            logger.warning("Spool local atingiu limite de %d bytes; descartando novos eventos até restauração do Storage.", MAX_SPOOL_BYTES)
            return self._spooled_count

        with self.spool_file.open("a", encoding="utf-8") as fh:
            lines = []
            for ev in events:
                payload = ev.to_dict()
                payload["event_time_utc"] = ev.event_time_utc.isoformat()
                payload["ingest_time_utc"] = ev.ingest_time_utc.isoformat()
                lines.append(json.dumps(payload, separators=(",", ":")))
            fh.write("\n".join(lines) + "\n")
        self._spooled_count += len(events)
        self._rotate_active_spool_if_needed()
        return self._spooled_count

    def count_spooled_events(self) -> int:
        return self._spooled_count

    def _rewrite_spool_atomically(self, rows: List[dict], target_file: Path | None = None) -> None:
        """Regrava o spool via arquivo temporário + os.replace (sem corromper em caso de crash)."""
        dest = target_file or self.spool_file
        if not rows:
            dest.unlink(missing_ok=True)
            return
        tmp_file = dest.with_suffix(".jsonl.tmp")
        with tmp_file.open("w", encoding="utf-8") as fh:
            fh.write("\n".join(json.dumps(r, separators=(",", ":")) for r in rows) + "\n")
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_file, dest)

    @staticmethod
    def _to_arrow_table(rows: List[dict]) -> pa.Table:
        df = pd.DataFrame(rows)
        df.drop(columns=["plant_id", "unit_id"], errors="ignore", inplace=True)
        # Conversão vetorizada (antes: pd.to_datetime linha a linha)
        df["event_time_utc"] = pd.to_datetime(df["event_time_utc"], utc=True, format="ISO8601")
        df["ingest_time_utc"] = pd.to_datetime(df["ingest_time_utc"], utc=True, format="ISO8601")
        df["value"] = pd.to_numeric(df["value"], errors="coerce").astype("float64")
        df.sort_values(["tag_id", "event_time_utc"], inplace=True, kind="stable")
        for field in BRONZE_SCHEMA:
            if field.name not in df.columns:
                df[field.name] = None
        df = df[[f.name for f in BRONZE_SCHEMA]]
        return pa.Table.from_pandas(df, schema=BRONZE_SCHEMA, preserve_index=False)

    def _flush_single_file(self, source_file: Path, force: bool, is_segment: bool) -> Tuple[int, int, str | None, bool]:
        """Descarrega um arquivo JSONL (segmento selado ou spool ativo). Retorna (flushed, files_written, last_path, had_upload_error)."""
        if not source_file.exists():
            return 0, 0, None, False

        raw_lines: List[dict] = []
        corrupted = 0
        with source_file.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    raw_lines.append(json.loads(line))
                except json.JSONDecodeError:
                    corrupted += 1
        if corrupted:
            logger.warning("Ignoradas %d linhas corrompidas em %s.", corrupted, source_file.name)

        if not raw_lines:
            source_file.unlink(missing_ok=True)
            self._spooled_count -= corrupted
            return 0, 0, None, False

        by_partition: Dict[Tuple[str, str], List[dict]] = {}
        for row in raw_lines:
            raw_plant = str(row.get("plant_id") or self.plant_id)
            raw_unit = str(row.get("unit_id") or self.unit_id)
            p_key = re.sub(r"[^A-Za-z0-9_-]", "", raw_plant) or self.plant_id
            u_key = re.sub(r"[^A-Za-z0-9_-]", "", raw_unit) or self.unit_id
            by_partition.setdefault((p_key, u_key), []).append(row)

        retained_rows: List[dict] = []
        flushed_count = 0
        files_written = 0
        last_path: str | None = None
        had_upload_error = False
        timestamp_str = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%d_%H%M%S_%f")

        for (plant_key, unit_key), part_rows in by_partition.items():
            # Segmentos selados de contingência são sempre enviados integralmente quando o link volta
            if not is_segment and not force and len(part_rows) < self.min_events_per_plant:
                retained_rows.extend(part_rows)
                continue

            by_day: Dict[Tuple[str, str, str], List[dict]] = {}
            for r in part_rows:
                ts = str(r.get("event_time_utc") or "")
                try:
                    d = datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(datetime.timezone.utc)
                    key = (f"{d.year:04d}", f"{d.month:02d}", f"{d.day:02d}")
                except ValueError:
                    now = datetime.datetime.now(datetime.timezone.utc)
                    key = (f"{now.year:04d}", f"{now.month:02d}", f"{now.day:02d}")
                by_day.setdefault(key, []).append(r)

            for (year, month, day), day_rows in by_day.items():
                parquet_path = (
                    f"{self.minio_bucket}/plant={plant_key}/unit={unit_key}/year={year}/month={month}/day={day}/"
                    f"telemetry_{timestamp_str}.parquet"
                )
                try:
                    table = self._to_arrow_table(day_rows)
                    if self.storage_backend == "local" and self.local_root is not None:
                        target_file = self.local_root / parquet_path
                        target_file.parent.mkdir(parents=True, exist_ok=True)
                        tmp_file = target_file.with_suffix(".parquet.tmp")
                        pq.write_table(table, tmp_file, compression="ZSTD", use_dictionary=True)
                        os.replace(tmp_file, target_file)
                        last_path = str(target_file)
                    else:
                        with self.fs.open(parquet_path, "wb") as f:
                            pq.write_table(table, f, compression="ZSTD", use_dictionary=True)
                        last_path = f"s3://{parquet_path}"
                    flushed_count += len(day_rows)
                    files_written += 1
                except Exception as exc:  # noqa: BLE001 - mantém lote no spool para retry
                    logger.error("Falha ao gravar lote %s (%d eventos mantidos no spool): %s", parquet_path, len(day_rows), exc)
                    retained_rows.extend(day_rows)
                    had_upload_error = True

        self._rewrite_spool_atomically(retained_rows, source_file)
        self._spooled_count -= flushed_count + corrupted
        return flushed_count, files_written, last_path, had_upload_error

    def flush_to_minio(self, force: bool = False) -> str | None:
        """
        Converte o spool local em Parquet ZSTD ordenado por (tag_id, event_time_utc).
        Em caso de falha com a Azure/Storage, o spool rotaciona em segmentos de 16 MB
        (até MAX_SPOOL_BYTES = 4 GB / ~3+ dias) e drena gradualmente em FIFO na retomada.
        """
        self._rotate_active_spool_if_needed()
        segments = self._list_segments()

        total_flushed = 0
        total_files = 0
        last_path: str | None = None
        had_error = False

        # 1. Drena segmentos selados antigos em FIFO (até MAX_SEGMENTS_PER_FLUSH por ciclo)
        for seg in segments[:MAX_SEGMENTS_PER_FLUSH]:
            flushed, written, path, err = self._flush_single_file(seg, force=True, is_segment=True)
            total_flushed += flushed
            total_files += written
            if path:
                last_path = path
            if err:
                had_error = True
                break  # Link indisponível: interrompe drenagem neste ciclo para não saturar retries

        # 2. Só descarrega o spool ativo se não houve falha nem backlog pendente
        if not had_error and not self._list_segments() and self.spool_file.exists():
            flushed, written, path, _ = self._flush_single_file(self.spool_file, force=force, is_segment=False)
            total_flushed += flushed
            total_files += written
            if path:
                last_path = path

        if force or total_flushed > 0:
            self.last_flush_mono = time.monotonic()
        if total_flushed > 0:
            logger.info(
                "Lote colunar ordenado de %d eventos gravado em %d arquivo(s), último %s (%d retidos em buffer, %d segmento(s) pendente(s))",
                total_flushed,
                total_files,
                last_path,
                self._spooled_count,
                len(self._list_segments()),
            )
        return last_path
