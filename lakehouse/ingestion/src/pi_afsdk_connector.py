"""Conector nativo OSIsoft / AVEVA PI AF SDK (via pythonnet) para leitura real do PI Data Archive."""

from __future__ import annotations

import datetime
import importlib.util
import logging
import os
import site
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from connector_base import BaseTelemetryConnector, TagDefinition, TelemetryEvent

logger = logging.getLogger("lakehouse-ingestion.pi-afsdk")


@dataclass
class PIAFSDKConfig:
    server_name: str = "ILSVPPI01"
    afsdk_dir: str = r"C:\Program Files (x86)\PIPC\AF\PublicAssemblies\4.0"
    batch_size: int = 300
    heartbeat_sec: float = 300.0


def _ensure_pythonnet_importable() -> None:
    if importlib.util.find_spec("pythonnet") is not None:
        return
    repo_root = Path(__file__).resolve().parents[3]
    collector_dirs = [
        repo_root / "services" / "pi-ug-realtime",
        repo_root / "Ajustes" / "pi_ug_realtime",
    ]
    if configured_dir := os.getenv("PI_REALTIME_DIR"):
        collector_dirs.insert(0, Path(configured_dir))
    for directory in collector_dirs:
        packages = directory / ".venv" / "Lib" / "site-packages"
        if packages.exists():
            site.addsitedir(str(packages))
            if importlib.util.find_spec("pythonnet") is not None:
                return


def extract_pi_point_name(tag: TagDefinition) -> str:
    """Extrai o nome exato do PI Point a partir de source_node_id (pi://<pointsource>/<name>)."""
    raw = (tag.source_node_id or "").strip()
    if raw.lower().startswith("pi://"):
        rest = raw[5:]
        slash_idx = rest.find("/")
        if slash_idx >= 0 and slash_idx + 1 < len(rest):
            return rest[slash_idx + 1 :].strip()
        return rest.strip()
    return raw or tag.tag_id


def _coerce_numeric_value(raw_val: Any) -> Tuple[float, bool]:
    """Converte o valor retornado pelo AFValue para float (inclui estados digitais PI)."""
    if raw_val is None:
        return 0.0, False
    if isinstance(raw_val, bool):
        return (1.0 if raw_val else 0.0), True
    if isinstance(raw_val, (int, float)):
        return float(raw_val), True
    # AFEnumerationValue (estado digital PI): possui atributo .Value (int)
    enum_code = getattr(raw_val, "Value", None)
    if isinstance(enum_code, (int, float)):
        return float(enum_code), True
    try:
        return float(str(raw_val).replace(",", ".")), True
    except (ValueError, TypeError):
        return 0.0, False


class PIAFSDKConnector(BaseTelemetryConnector):
    """Conector de produção que lê snapshots em lote do PI Data Archive via OSIsoft.AFSDK."""

    def __init__(self, config: PIAFSDKConfig) -> None:
        self.config = config
        self._server: Any = None
        self._PIPoint: Any = None
        self._PIPointList: Any = None
        self._ListStr: Any = None
        self._point_cache: Dict[str, Any] = {}
        self._missing_tags: Set[str] = set()
        self._last_published: Dict[str, Tuple[float, int, float]] = {}
        self._last_sample_mono: Dict[str, float] = {}
        self._missing_retry_after: float = 0.0

    def connect(self) -> None:
        _ensure_pythonnet_importable()
        import pythonnet

        try:
            pythonnet.load("netfx")
        except Exception:
            # Runtime .NET já inicializado no processo
            pass
        import clr  # type: ignore

        afsdk_dir = self.config.afsdk_dir
        if afsdk_dir and afsdk_dir not in sys.path:
            sys.path.append(afsdk_dir)
        clr.AddReference("OSIsoft.AFSDK")

        from OSIsoft.AF.PI import PIPoint, PIPointList, PIServers  # type: ignore
        from System import String  # type: ignore
        from System.Collections.Generic import List  # type: ignore

        self._PIPoint = PIPoint
        self._PIPointList = PIPointList
        self._ListStr = List[String]

        servers = PIServers()
        server = servers[self.config.server_name]
        if server is None:
            raise RuntimeError(f"Servidor PI '{self.config.server_name}' não encontrado no PI SDK/AF SDK.")
        server.Connect()
        self._server = server
        logger.info(
            "Conectado ao PI Data Archive '%s' via PI AF SDK (IsConnected=%s).",
            server.Name,
            server.ConnectionInfo.IsConnected,
        )

    def disconnect(self) -> None:
        if self._server is not None:
            try:
                self._server.Disconnect()
            except Exception:
                pass
            self._server = None
        self._point_cache.clear()
        logger.info("Conexão PI AF SDK encerrada.")

    def seed_last_values(self, initial_values: Dict[str, float]) -> None:
        now_mono = time.monotonic()
        for tid, val in initial_values.items():
            self._last_published[tid] = (float(val), 192, now_mono)

    def _ensure_connected(self) -> None:
        if self._server is None:
            self.connect()
            return
        try:
            if not self._server.ConnectionInfo.IsConnected:
                logger.warning("Reconectando ao servidor PI '%s'...", self.config.server_name)
                self._server.Connect()
        except Exception:
            self.connect()

    def _resolve_points(self, tags: List[TagDefinition]) -> None:
        now_mono = time.monotonic()
        if now_mono > self._missing_retry_after:
            self._missing_tags.clear()
            self._missing_retry_after = now_mono + 600.0

        to_resolve: List[Tuple[str, str]] = []
        for t in tags:
            if t.tag_id not in self._point_cache and t.tag_id not in self._missing_tags:
                to_resolve.append((t.tag_id, extract_pi_point_name(t)))

        if not to_resolve:
            return

        batch_size = max(50, self.config.batch_size)
        resolved_count = 0
        for idx in range(0, len(to_resolve), batch_size):
            chunk = to_resolve[idx : idx + batch_size]
            pi_names = self._ListStr()
            by_lower_name: Dict[str, List[str]] = {}
            for tid, pname in chunk:
                pi_names.Add(pname)
                by_lower_name.setdefault(pname.lower(), []).append(tid)

            try:
                found = self._PIPoint.FindPIPoints(self._server, pi_names)
                matched_tids: Set[str] = set()
                for pt in found:
                    pt_name_lower = str(pt.Name).lower()
                    for tid in by_lower_name.get(pt_name_lower, []):
                        self._point_cache[tid] = pt
                        matched_tids.add(tid)
                        resolved_count += 1
                for tid, _ in chunk:
                    if tid not in matched_tids:
                        self._missing_tags.add(tid)
            except Exception as exc:
                logger.warning("Falha ao resolver lote de %d pontos no PI: %s", len(chunk), exc)

        if resolved_count or self._missing_tags:
            logger.info(
                "Pontos PI resolvidos no servidor %s: %d em cache, %d não encontrados.",
                self.config.server_name,
                len(self._point_cache),
                len(self._missing_tags),
            )

    def read_batch(self, tags: List[TagDefinition]) -> List[TelemetryEvent]:
        if not tags:
            return []

        self._ensure_connected()
        self._resolve_points(tags)

        now_mono = time.monotonic()
        now_utc = datetime.datetime.now(datetime.timezone.utc)
        due_tags: List[TagDefinition] = []
        for t in tags:
            if t.tag_id not in self._point_cache:
                continue
            interval_sec = max(1.0, float(t.sampling_interval_ms or 5000) / 1000.0)
            last_s = self._last_sample_mono.get(t.tag_id, 0.0)
            if (now_mono - last_s) >= interval_sec:
                due_tags.append(t)

        if not due_tags:
            return []

        events: List[TelemetryEvent] = []
        batch_size = max(50, self.config.batch_size)

        for idx in range(0, len(due_tags), batch_size):
            chunk = due_tags[idx : idx + batch_size]
            pt_list = self._PIPointList()
            for t in chunk:
                pt_list.Add(self._point_cache[t.tag_id])
                self._last_sample_mono[t.tag_id] = now_mono

            try:
                af_values = pt_list.CurrentValue()
            except Exception as exc:
                logger.error("Erro ao ler CurrentValue em lote no PI (%d tags): %s", len(chunk), exc)
                continue

            for t, af_val in zip(chunk, af_values):
                is_good = bool(af_val.IsGood)
                num_val, ok_num = _coerce_numeric_value(af_val.Value)
                quality_code = 192 if (is_good and ok_num) else 0

                try:
                    utc_secs = float(af_val.Timestamp.UtcSeconds)
                    event_ts = datetime.datetime.fromtimestamp(utc_secs, tz=datetime.timezone.utc)
                except Exception:
                    event_ts = now_utc

                prev = self._last_published.get(t.tag_id)
                should_emit = False
                if prev is None:
                    should_emit = True
                else:
                    prev_val, prev_q, prev_emit_mono = prev
                    if quality_code != prev_q:
                        should_emit = True
                    elif (now_mono - prev_emit_mono) >= self.config.heartbeat_sec:
                        should_emit = True
                    elif t.tag_type == "DIGITAL":
                        should_emit = num_val != prev_val
                    else:
                        deadband = max(0.0, float(t.deadband_value or 0.0))
                        should_emit = abs(num_val - prev_val) >= deadband if deadband > 0 else num_val != prev_val

                if should_emit:
                    self._last_published[t.tag_id] = (num_val, quality_code, now_mono)
                    events.append(
                        TelemetryEvent(
                            tag_id=t.tag_id,
                            event_time_utc=event_ts,
                            ingest_time_utc=now_utc,
                            value=round(num_val, 6),
                            value_type=t.tag_type,
                            quality_code=quality_code,
                            engineering_unit=t.engineering_unit,
                            source_system=t.source_system,
                            config_version=t.config_version,
                            plant_id=t.plant_id,
                            unit_id=t.unit_id,
                        )
                    )

        return events
