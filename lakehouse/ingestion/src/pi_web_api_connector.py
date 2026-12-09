"""Conector real para AVEVA / OSIsoft PI System via PI Web API (StreamSets em lote)."""

from __future__ import annotations

import datetime
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional

import requests

from connector_base import BaseTelemetryConnector, TagDefinition, TelemetryEvent


@dataclass
class PIWebAPIConfig:
    base_url: str
    data_server: str
    auth_type: str = "BASIC"  # BASIC | BEARER | ANONYMOUS
    username: str = ""
    password: str = ""
    bearer_token: str = ""
    verify_ssl: bool = True
    batch_size: int = 200
    timeout_sec: float = 15.0


class PIWebAPIConnector(BaseTelemetryConnector):
    """Conector FinOps-aware para PI Web API com cache de WebIds e polling por tier."""

    def __init__(self, config: PIWebAPIConfig) -> None:
        self.config = config
        self.base_url = config.base_url.rstrip("/")
        self.session = requests.Session()
        self.session.verify = config.verify_ssl

        if config.auth_type.upper() == "BASIC" and config.username:
            self.session.auth = (config.username, config.password)
        elif config.auth_type.upper() == "BEARER" and config.bearer_token:
            self.session.headers["Authorization"] = f"Bearer {config.bearer_token}"

        self.session.headers["Accept"] = "application/json"
        self.session.headers["X-Requested-With"] = "XMLHttpRequest"

        self.webid_cache: Dict[str, str] = {}
        self.last_sample_time: Dict[str, float] = {}
        self.last_published_values: Dict[str, float] = {}
        self._consecutive_errors = 0

    def connect(self) -> None:
        resp = self.session.get(f"{self.base_url}/system/versions", timeout=self.config.timeout_sec)
        resp.raise_for_status()
        print(f"Conectado ao PI Web API em {self.base_url}")

    def disconnect(self) -> None:
        self.session.close()
        print("Sessão PI Web API encerrada.")

    @staticmethod
    def should_publish_value(
        tag_type: str,
        new_value: float,
        prev_value: Optional[float],
        deadband_value: float,
    ) -> bool:
        """Retorna True somente se o valor mudou (DIGITAL) ou superou o deadband (ANALOG)."""
        if prev_value is None:
            return True
        if tag_type == "DIGITAL":
            return new_value != prev_value
        effective_deadband = max(float(deadband_value or 0.0), 1e-9)
        return abs(new_value - prev_value) > effective_deadband

    def seed_last_values(self, initial_values: Dict[str, float]) -> None:
        """Inicializa cache de últimos valores persistidos no banco para evitar regravação no boot."""
        self.last_published_values.update(initial_values)

    @staticmethod
    def extract_pi_point_name(source_node_id: str, fallback_tag_id: str) -> str:
        """Extrai o nome original do PI Point a partir de `pi://<pointsource>/<PI_NAME>`."""
        if source_node_id.startswith("pi://"):
            parts = source_node_id[5:].split("/", 1)
            if len(parts) == 2 and parts[1]:
                return parts[1]
        return fallback_tag_id

    def _resolve_webids(self, tags: List[TagDefinition]) -> None:
        missing = [t for t in tags if t.tag_id not in self.webid_cache]
        if not missing:
            return

        # Resolve em lotes usando /piwebapi/batch para evitar N roundtrips
        for i in range(0, len(missing), self.config.batch_size):
            chunk = missing[i : i + self.config.batch_size]
            batch_payload: Dict[str, Any] = {}
            for idx, tag in enumerate(chunk):
                pi_name = self.extract_pi_point_name(tag.source_node_id, tag.tag_id)
                path = f"\\\\{self.config.data_server}\\{pi_name}"
                batch_payload[f"p{idx}"] = {
                    "Method": "GET",
                    "Resource": f"{self.base_url}/points?path={requests.utils.quote(path)}",
                }

            resp = self.session.post(
                f"{self.base_url}/batch",
                json=batch_payload,
                timeout=self.config.timeout_sec,
            )
            resp.raise_for_status()
            body = resp.json()
            for idx, tag in enumerate(chunk):
                entry = body.get(f"p{idx}", {})
                if entry.get("Status") == 200:
                    web_id = (entry.get("Content") or {}).get("WebId")
                    if web_id:
                        self.webid_cache[tag.tag_id] = web_id

    @staticmethod
    def _parse_numeric_value(raw_val: Any) -> Optional[float]:
        if isinstance(raw_val, (int, float)):
            return float(raw_val)
        if isinstance(raw_val, dict):
            # Digital state no PI Web API vem como {"Name": "...", "Value": 0/1, "IsSystem": false}
            if "Value" in raw_val and isinstance(raw_val["Value"], (int, float)):
                return float(raw_val["Value"])
        return None

    def read_batch(self, tags: List[TagDefinition]) -> List[TelemetryEvent]:
        now_mono = time.monotonic()
        due_tags: List[TagDefinition] = []
        for tag in tags:
            last_t = self.last_sample_time.get(tag.tag_id, 0.0)
            if (now_mono - last_t) * 1000.0 >= tag.sampling_interval_ms:
                due_tags.append(tag)

        if not due_tags:
            return []

        self._resolve_webids(due_tags)
        resolvable = [t for t in due_tags if t.tag_id in self.webid_cache]
        if not resolvable:
            return []

        events: List[TelemetryEvent] = []
        now_ingest = datetime.datetime.now(datetime.timezone.utc)

        for i in range(0, len(resolvable), self.config.batch_size):
            chunk = resolvable[i : i + self.config.batch_size]
            webid_to_tag = {self.webid_cache[t.tag_id]: t for t in chunk}
            params = [("webId", wid) for wid in webid_to_tag]

            resp = self.session.get(
                f"{self.base_url}/streamsets/value",
                params=params,
                timeout=self.config.timeout_sec,
            )
            resp.raise_for_status()
            items = resp.json().get("Items", [])

            for item in items:
                wid = item.get("WebId")
                tag = webid_to_tag.get(wid)
                if not tag:
                    continue
                self.last_sample_time[tag.tag_id] = now_mono

                val_obj = item.get("Value") or {}
                num_val = self._parse_numeric_value(val_obj.get("Value"))
                if num_val is None:
                    continue

                prev = self.last_published_values.get(tag.tag_id)
                if not self.should_publish_value(tag.tag_type, num_val, prev, tag.deadband_value):
                    continue
                self.last_published_values[tag.tag_id] = num_val

                ts_str = val_obj.get("Timestamp")
                event_time = (
                    datetime.datetime.fromisoformat(ts_str.replace("Z", "+00:00"))
                    if ts_str
                    else now_ingest
                )
                quality_code = 192 if val_obj.get("Good", True) else 0

                events.append(
                    TelemetryEvent(
                        tag_id=tag.tag_id,
                        event_time_utc=event_time,
                        ingest_time_utc=now_ingest,
                        value=round(num_val, 4),
                        value_type=tag.tag_type,
                        quality_code=quality_code,
                        engineering_unit=tag.engineering_unit,
                        source_system=tag.source_system,
                        config_version=tag.config_version,
                        plant_id=tag.plant_id,
                        unit_id=tag.unit_id,
                    )
                )

        self._consecutive_errors = 0
        return events
