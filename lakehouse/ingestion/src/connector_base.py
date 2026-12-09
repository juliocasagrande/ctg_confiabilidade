from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Dict, List


@dataclass
class TagDefinition:
    """Contrato de metadados de uma tag do catálogo ISA-95."""

    tag_id: str
    equipment_id: str
    source_system: str
    source_node_id: str
    tag_type: str  # 'ANALOG' | 'DIGITAL'
    engineering_unit: str
    sampling_interval_ms: int
    deadband_value: float
    lower_limit: float | None
    upper_limit: float | None
    alarm_low: float | None
    alarm_high: float | None
    config_version: int
    plant_id: str = "GENERAL"
    unit_id: str = "GENERAL"


@dataclass
class TelemetryEvent:
    """Evento normalizado de telemetria pronto para persistência colunar e supervisão."""

    tag_id: str
    event_time_utc: datetime
    ingest_time_utc: datetime
    value: float
    value_type: str
    quality_code: int
    engineering_unit: str
    source_system: str
    config_version: int
    plant_id: str = "GENERAL"
    unit_id: str = "GENERAL"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "tag_id": self.tag_id,
            "event_time_utc": self.event_time_utc,
            "ingest_time_utc": self.ingest_time_utc,
            "value": self.value,
            "value_type": self.value_type,
            "quality_code": self.quality_code,
            "engineering_unit": self.engineering_unit,
            "source_system": self.source_system,
            "config_version": self.config_version,
            "plant_id": self.plant_id,
            "unit_id": self.unit_id,
        }


class BaseTelemetryConnector(ABC):
    """Interface abstrata para conectores de aquisição (Simulador, OPC Classic, PI/MDM)."""

    @abstractmethod
    def connect(self) -> None:
        """Estabelece conexão com a fonte de dados."""

    @abstractmethod
    def read_batch(self, tags: List[TagDefinition]) -> List[TelemetryEvent]:
        """Lê um ciclo de medições para as tags habilitadas."""

    @abstractmethod
    def disconnect(self) -> None:
        """Encerra recursos de conexão."""
