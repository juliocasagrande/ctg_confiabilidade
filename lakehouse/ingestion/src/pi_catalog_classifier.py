"""Classificador e normalizador de catálogo PI System para ISA-95 + FinOps."""

from __future__ import annotations

import csv
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple


SECONDS_PER_MONTH = 30 * 24 * 3600  # 2.592.000 s


PLANT_METADATA: Dict[str, Dict[str, str]] = {
    "CHV": {"name": "UHE Chavantes", "location": "Chavantes/SP", "enterprise": "CTG_HYDRO"},
    "CN1": {"name": "UHE Canoas I", "location": "Cândido Mota/SP", "enterprise": "CTG_HYDRO"},
    "CN2": {"name": "UHE Canoas II", "location": "Palmital/SP", "enterprise": "CTG_HYDRO"},
    "CPV": {"name": "UHE Capivara", "location": "Taciba/SP", "enterprise": "CTG_HYDRO"},
    "GAR": {"name": "UHE/PCH Garibaldi", "location": "Abdon Batista/SC", "enterprise": "CTG_HYDRO"},
    "ILS": {"name": "UHE Ilha Solteira", "location": "Ilha Solteira/SP", "enterprise": "CTG_HYDRO"},
    "JUP": {"name": "UHE Jupiá", "location": "Castilho/SP", "enterprise": "CTG_HYDRO"},
    "JUR": {"name": "UHE Jurumirim", "location": "Cerqueira César/SP", "enterprise": "CTG_HYDRO"},
    "PLM": {"name": "PCH Palmeiras", "location": "São Joaquim da Barra/SP", "enterprise": "CTG_HYDRO"},
    "RET": {"name": "PCH Retiro", "location": "São Joaquim da Barra/SP", "enterprise": "CTG_HYDRO"},
    "ROS": {"name": "UHE Rosana", "location": "Rosana/SP", "enterprise": "CTG_HYDRO"},
    "SAG": {"name": "UHE Salto Grande", "location": "Salto Grande/SP", "enterprise": "CTG_HYDRO"},
    "STO": {"name": "UHE Salto (STO)", "location": "Bacia Paranapanema", "enterprise": "CTG_HYDRO"},
    "TAQ": {"name": "UHE Taquaruçu", "location": "Sandovalina/SP", "enterprise": "CTG_HYDRO"},
    "SDP": {"name": "Complexo Eólico Serra do Piauí (SDP)", "location": "Piauí", "enterprise": "CTG_WIND"},
    "BACIAS": {"name": "Rede Telemétrica de Sub-Bacias", "location": "Bacias Hidrográficas", "enterprise": "CTG_HYDROLOGY"},
    "CORP_OP": {"name": "Operação Corporativa (SISOP)", "location": "Corporativo", "enterprise": "CTG_HYDROLOGY"},
    "PI_CORE": {"name": "Servidores PI System & SCADA", "location": "Datacenter / Edge", "enterprise": "CTG_IT_INFRA"},
    "NET_MON": {"name": "Monitoramento de Rede (ICMP/Ping)", "location": "WAN / Telecom", "enterprise": "CTG_IT_INFRA"},
    "PI_EXCLUDED": {"name": "Tags Desativadas, Internas e Teste PI", "location": "PI Server", "enterprise": "CTG_IT_INFRA"},
}


ENTERPRISES = [
    {"enterprise_id": "CTG_BR", "name": "CTG Brasil", "parent_enterprise_id": None},
    {"enterprise_id": "CTG_HYDRO", "name": "Geração Hidrelétrica (UHEs & PCHs)", "parent_enterprise_id": "CTG_BR"},
    {"enterprise_id": "CTG_WIND", "name": "Geração Eólica (Complexo SDP)", "parent_enterprise_id": "CTG_BR"},
    {"enterprise_id": "CTG_HYDROLOGY", "name": "Hidrologia & Operação Corporativa", "parent_enterprise_id": "CTG_BR"},
    {"enterprise_id": "CTG_IT_INFRA", "name": "Infraestrutura PI, Rede & Excluídos (FinOps)", "parent_enterprise_id": "CTG_BR"},
]


@dataclass
class ClassifiedTag:
    tag_id: str
    pi_name: str
    enterprise_id: str
    plant_id: str
    unit_id: str
    unit_name: str
    equipment_id: str
    equipment_name: str
    equipment_type: str
    source_system: str
    source_node_id: str
    description: str
    tag_type: str
    engineering_unit: str
    enabled: bool
    sampling_interval_ms: int
    publishing_interval_ms: int
    deadband_value: float
    digital_zero_label: str
    digital_one_label: str
    finops_tier: str
    ingestion_policy: str
    pi_pointsource: str
    pi_pointtype: str
    pi_compdev: float
    pi_excdev: float
    pi_excmax_sec: int
    pi_compressing: bool
    pi_archiving: bool
    pi_scan: bool
    estimated_monthly_events: int
    exclusion_reason: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def _to_bool(val: Any, default: bool = True) -> bool:
    if val is None or val == "":
        return default
    if isinstance(val, bool):
        return val
    try:
        return int(float(val)) != 0
    except (TypeError, ValueError):
        return str(val).strip().lower() in ("1", "true", "yes", "sim")


def _to_float(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(str(val).replace(",", "."))
    except (TypeError, ValueError):
        return default


def _to_int(val: Any, default: int = 600) -> int:
    if val is None or val == "":
        return default
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return default


def _sanitize_id(raw: str, max_len: int = 50) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", raw.strip()).strip("_")
    return cleaned[:max_len] if len(cleaned) > max_len else cleaned


def _normalize_voltage(text: str) -> Optional[str]:
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*(kV|KV|Vcc|Vca|V)\b", text, re.IGNORECASE)
    if not m:
        return None
    num = m.group(1).replace(",", ".")
    unit = m.group(2)
    if unit.lower() == "kv":
        unit = "kV"
    elif unit.lower() == "vcc":
        unit = "Vcc"
    elif unit.lower() == "vca":
        unit = "Vca"
    else:
        unit = "V"
    return f"{num} {unit}"


def _classify_asset_location(name: str, pointsource: str) -> Tuple[str, str, str, str, str, str]:
    """Retorna (plant_id, unit_id, unit_name, equipment_id, equipment_name, equipment_type)."""
    upper = name.upper()

    # 1. Tags internos / teste / desativados
    if (
        name in {"CDT158", "SINUSOID", "SINUSOIDU"}
        or upper.startswith("RETIRED_")
        or pointsource in {"PICampaign-InternalUse-1", "PITransferRecords-InternalUse-1"}
        or re.match(r"^[0-9a-f]{8}-[0-9a-f]{4}-", name, re.IGNORECASE)
    ):
        return (
            "PI_EXCLUDED",
            "PI_LEGACY_TEST",
            "Tags Internas / Legado / Teste",
            "PI_EXCLUDED_TAGS",
            "Tags Excluídas da Ingestão",
            "OTHER",
        )

    # 2. Infraestrutura PI & Rede
    if pointsource == "#" or upper.startswith(("PICHV_", "SSC_")) or upper.startswith("POWERCC_"):
        if upper.startswith("PICHV_"):
            srv = "PICHV"
        elif upper.startswith("SSC_"):
            parts = name.split("_")
            srv = f"SSC_{parts[1]}" if len(parts) > 1 else "SSC"
        else:
            srv = "POWERCC_OPC"
        eq_id = _sanitize_id(f"PI_SRV_{srv}")
        return ("PI_CORE", "PI_SERVERS", "Servidores PI & SCADA", eq_id, f"Servidor {srv}", "IT_SERVER")

    if pointsource == "J" or upper.startswith("PING_"):
        parts = name.split("_")
        grp = parts[1] if len(parts) > 1 else "WAN"
        eq_id = _sanitize_id(f"NET_PING_{grp}")
        return ("NET_MON", "NET_LINKS", "Links de Rede & Telecom", eq_id, f"Monitoramento Ping ({grp})", "NETWORK_LINK")

    # 3. Hidrologia Sub-Bacias & Consultas Corporativas
    if upper.startswith("SB_"):
        sub = name.split(".")[0].replace("SB_", "")
        eq_id = _sanitize_id(f"SB_{sub}")
        return ("BACIAS", "BACIAS_PLU", "Estações Pluviométricas (Sub-Bacias)", eq_id, f"Sub-Bacia {sub}", "HYDRO_STATION")

    if upper.startswith(("QRY_", "DUKE-GP")):
        return ("CORP_OP", "CORP_SISOP", "Consultas Corporativas SISOP", "CORP_KPI_SQL", "Agregados Corporativos", "OTHER")

    # 4. Complexo Eólico SDP
    if upper.startswith("SDP"):
        m_spe = re.match(r"^SDP\s+AERO_(SPE\d+)_(AEG\d+)_", upper)
        if m_spe:
            spe, aeg = m_spe.group(1), m_spe.group(2)
            unit_id = f"SDP_{spe}"
            eq_id = f"SDP_{spe}_{aeg}"
            return ("SDP", unit_id, f"Parque Eólico {spe}", eq_id, f"Aerogerador {aeg} ({spe})", "WIND_TURBINE")

        if "CG3" in upper:
            return ("SDP", "SDP_SE", "Subestação Coletora & Interligação", "SDP_SE_CG3", "Subestação CG3 (500 kV / SAUX)", "SUBSTATION")
        volt = _normalize_voltage(name)
        if volt:
            eq_id = _sanitize_id(f"SDP_SE_{volt.replace(' ', '_')}")
            eq_type = "PANEL" if volt.endswith(("Vcc", "Vca")) else "SUBSTATION"
            return ("SDP", "SDP_SE", "Subestação Coletora & Auxiliares", eq_id, f"Setor {volt}", eq_type)
        return ("SDP", "SDP_GERAL", "Complexo Eólico (Geral)", "SDP_GERAL_EQ", "Sinais Gerais SDP", "OTHER")

    # 5. Usinas Hidrelétricas / PCHs
    plant_code = None
    if upper.startswith("GAR-PCH"):
        plant_code = "GAR"
    else:
        m_plant = re.match(r"^([A-Z0-9]{3})(?:[._\s]|$)", upper)
        if m_plant and m_plant.group(1) in PLANT_METADATA:
            plant_code = m_plant.group(1)

    if not plant_code:
        return ("PI_EXCLUDED", "PI_UNMAPPED", "Não Mapeado", "PI_UNMAPPED_EQ", "Tags Não Mapeadas", "OTHER")

    # 5a. Unidades Geradoras (UG1..UG20 ou U4)
    m_ug = re.search(r"(?:^|[_\s])U(?:G)?[-_]?0*(\d{1,2})(?:[_\s.]|$)", upper)
    # Se estiver em contexto de subestação de alta tensão (ex: 440 kV_UG1_DJ), ainda podemos separar pátio vs máquina ou agrupar por UG
    volt = _normalize_voltage(name)
    if m_ug and (not volt or volt in {"13.8 kV", "14.4 kV", "6.9 kV", "4.2 kV"}):
        ug_num = int(m_ug.group(1))
        ug_label = f"UG{ug_num:02d}"
        unit_id = f"{plant_code}_{ug_label}"
        if "SANGRIA" in upper or "TEMP" in upper or "TURB" in upper or "VELOC" in upper:
            eq_id = f"{unit_id}_TURB"
            eq_name = f"Turbina / Auxiliares ({ug_label})"
            eq_type = "TURBINE"
        else:
            eq_id = f"{unit_id}_GEN"
            eq_name = f"Gerador & Proteção ({ug_label})"
            eq_type = "GENERATOR"
        return (plant_code, unit_id, f"Unidade Geradora {ug_num:02d}", eq_id, eq_name, eq_type)

    # 5b. Vertedouro
    if any(k in upper for k in ("VERTEDOURO", "VERTDOURO", "_VERT_")):
        return (plant_code, f"{plant_code}_HIDRO", "Hidrologia & Vertedouro", f"{plant_code}_VERTEDOURO", "Vertedouro & Comportas", "SPILLWAY")

    # 5c. Hidrologia / Reservatório / Telemetria de Bacia (.HJ, .HM, .QAFL, .QDEF, .PVU, .TM., .SM., VOLUME UTIL)
    if (
        re.search(rf"^{plant_code}\.(HJ|HM|QAFL|QDEF|PVU|PVESP|PVCLEAR|TM\.|SM\.)", upper)
        or "VOLUME UTIL" in upper
        or "_HIDRO_" in upper
    ):
        return (plant_code, f"{plant_code}_HIDRO", "Hidrologia & Reservatório", f"{plant_code}_RESERVATORIO", "Estação Hidrométrica & Reservatório", "HYDRO_STATION")

    # 5d. Subestação / Pátio / Serviços Auxiliares por nível de tensão
    if volt:
        eq_id = _sanitize_id(f"{plant_code}_SE_{volt.replace(' ', '_')}")
        if "TR-" in upper or "TR " in upper or "_TR" in upper:
            eq_type = "TRANSFORMER"
        elif volt.endswith(("Vcc", "Vca", "V")):
            eq_type = "PANEL"
        else:
            eq_type = "SUBSTATION"
        return (plant_code, f"{plant_code}_SE", "Subestação & Pátio de Manobra", eq_id, f"Barramento / Setor {volt}", eq_type)

    # 5e. Geração Global / KPIs da Usina
    return (plant_code, f"{plant_code}_USINA", "Usina & Geração Global", f"{plant_code}_GERACAO", "Indicadores Globais da Usina", "OTHER")


def _classify_finops(
    name: str,
    pointsource: str,
    scan: bool,
    archiving: bool,
    compressing: bool,
    excdev: float,
    compdev: float,
    excmax_sec: int,
    plant_id: str,
) -> Tuple[str, str, bool, int, float, Optional[str]]:
    """Retorna (finops_tier, ingestion_policy, enabled, sampling_ms, deadband, exclusion_reason)."""
    upper = name.upper()

    if not scan:
        return ("EXCLUDED", "DISABLED", False, 0, 0.0, "RETIRED_SCAN_0")
    if not archiving:
        return ("EXCLUDED", "DISABLED", False, 0, 0.0, "ARCHIVING_DISABLED_IN_PI")
    if upper.startswith("RETIRED_"):
        return ("EXCLUDED", "DISABLED", False, 0, 0.0, "RETIRED_PREFIX")
    if name in {"CDT158", "SINUSOID", "SINUSOIDU"}:
        return ("EXCLUDED", "DISABLED", False, 0, 0.0, "PI_DEFAULT_TEST_TAG")
    if pointsource in {"PICampaign-InternalUse-1", "PITransferRecords-InternalUse-1"} or re.match(
        r"^[0-9a-f]{8}-[0-9a-f]{4}-", name, re.IGNORECASE
    ):
        return ("EXCLUDED", "DISABLED", False, 0, 0.0, "PI_INTERNAL_SYSTEM_TAG")

    # IT / Infraestrutura / Ping / Watchdog -> Tier 4 (desabilitado no Lakehouse cloud por padrão para FinOps)
    if plant_id in {"PI_CORE", "NET_MON"} or pointsource in {"#", "J", "Lab"}:
        return (
            "TIER_4_DIAGNOSTIC",
            "ON_DEMAND",
            False,
            max(excmax_sec, 60) * 1000,
            max(excdev, compdev, 0.0),
            "IT_INFRA_DIAGNOSTIC_OPTIONAL",
        )

    # RDBMS / SQL / Hidrologia / Cálculos PE -> Tier 3 Batch (15 min a 6h)
    if pointsource == "i" or plant_id in {"BACIAS", "CORP_OP"}:
        interval_sec = max(excmax_sec, 900)
        return ("TIER_3_BATCH", "BATCH_SQL", True, interval_sec * 1000, max(excdev, compdev, 0.0), None)

    if pointsource in {"C", "L"}:
        interval_sec = max(excmax_sec, 300)
        return (
            "TIER_3_BATCH",
            "BATCH_SQL",
            True,
            interval_sec * 1000,
            max(excdev, compdev, 0.0),
            "PI_CALCULATED_GOLD_CANDIDATE",
        )

    # Telemetria crítica de alta cadência (excmax <= 15s) -> Tier 1 Real-Time
    deadband = max(excdev, compdev, 0.0) if compressing else max(excdev, 0.0)
    if excmax_sec <= 15:
        interval_sec = max(excmax_sec, 10)
        return ("TIER_1_REALTIME", "STREAM_REALTIME", True, interval_sec * 1000, deadband, None)

    # Telemetria operacional padrão (30s a 600s+) -> Tier 2 Operational
    interval_sec = max(excmax_sec, 60)
    return ("TIER_2_OPERATIONAL", "POLL_OPERATIONAL", True, interval_sec * 1000, deadband, None)


def _estimate_monthly_events(enabled: bool, sampling_ms: int, deadband: float, compressing: bool) -> int:
    if not enabled or sampling_ms <= 0:
        return 0
    raw_events = SECONDS_PER_MONTH / (sampling_ms / 1000.0)
    # Fator conservador de redução por deadband/compressão Swinging Door do PI
    compression_factor = 0.35 if (compressing and deadband > 0) else 0.70 if deadband > 0 else 1.0
    return int(round(raw_events * compression_factor))


def _resolve_source_system(pointsource: str) -> str:
    if pointsource == "i":
        return "PI_RDBMS"
    if pointsource in {"C", "L"}:
        return "PI_PE_CALC"
    return "PI_WEB_API"


def classify_pi_row(row: Dict[str, Any]) -> ClassifiedTag:
    """Converte uma linha de exportação do PI System em uma tag ISA-95 + FinOps."""
    name = str(row.get("Name") or "").strip()
    pointsource = str(row.get("pointsource") or "").strip()
    pointtype = str(row.get("pointtype") or "Float32").strip()
    engunits = str(row.get("engunits") or "").strip()
    digitalset = str(row.get("digitalset") or "").strip()
    exdesc = str(row.get("exdesc") or "").strip()
    instrumenttag = str(row.get("instrumenttag") or "").strip()

    scan = _to_bool(row.get("scan"), True)
    archiving = _to_bool(row.get("archiving"), True)
    compressing = _to_bool(row.get("compressing"), True)
    compdev = _to_float(row.get("compdev"), 0.0)
    excdev = _to_float(row.get("excdev"), 0.0)
    excmax_sec = _to_int(row.get("excmax"), 600)

    plant_id, unit_id, unit_name, eq_id, eq_name, eq_type = _classify_asset_location(name, pointsource)
    enterprise_id = PLANT_METADATA.get(plant_id, {}).get("enterprise", "CTG_IT_INFRA")

    finops_tier, ingestion_policy, enabled, sampling_ms, deadband, excl_reason = _classify_finops(
        name=name,
        pointsource=pointsource,
        scan=scan,
        archiving=archiving,
        compressing=compressing,
        excdev=excdev,
        compdev=compdev,
        excmax_sec=excmax_sec,
        plant_id=plant_id,
    )

    tag_type = "DIGITAL" if pointtype.lower() == "digital" else "ANALOG"
    if tag_type == "DIGITAL" and not engunits:
        engunits = "BOOL"
    if tag_type == "ANALOG" and deadband <= 0.0:
        deadband = 0.05

    tag_id = _sanitize_id(name.replace(" ", "_"), max_len=100)
    source_system = _resolve_source_system(pointsource)
    source_node_id = f"pi://{pointsource or 'default'}/{name}"

    desc_parts = [name]
    if instrumenttag:
        desc_parts.append(f"Instr: {instrumenttag}")
    elif exdesc and not exdesc.upper().startswith("/SQL"):
        desc_parts.append(exdesc[:120])

    est_monthly = _estimate_monthly_events(enabled, sampling_ms, deadband, compressing)

    return ClassifiedTag(
        tag_id=tag_id,
        pi_name=name,
        enterprise_id=enterprise_id,
        plant_id=plant_id,
        unit_id=unit_id,
        unit_name=unit_name,
        equipment_id=eq_id,
        equipment_name=eq_name,
        equipment_type=eq_type,
        source_system=source_system,
        source_node_id=source_node_id,
        description=" | ".join(desc_parts),
        tag_type=tag_type,
        engineering_unit=engunits[:30],
        enabled=enabled,
        sampling_interval_ms=sampling_ms if sampling_ms > 0 else 60000,
        publishing_interval_ms=sampling_ms if sampling_ms > 0 else 60000,
        deadband_value=round(deadband, 4),
        digital_zero_label=f"{digitalset}:0"[:50] if digitalset else "DESLIGADO/ABERTO",
        digital_one_label=f"{digitalset}:1"[:50] if digitalset else "LIGADO/FECHADO",
        finops_tier=finops_tier,
        ingestion_policy=ingestion_policy,
        pi_pointsource=pointsource,
        pi_pointtype=pointtype,
        pi_compdev=compdev,
        pi_excdev=excdev,
        pi_excmax_sec=excmax_sec,
        pi_compressing=compressing,
        pi_archiving=archiving,
        pi_scan=scan,
        estimated_monthly_events=est_monthly,
        exclusion_reason=excl_reason,
    )


def load_pi_export_rows(file_path: str | Path) -> List[Dict[str, Any]]:
    """Lê exportação do PI System em formato .xlsx ou .csv."""
    path = Path(file_path)
    if path.suffix.lower() in {".xlsx", ".xlsm"}:
        import openpyxl

        wb = openpyxl.load_workbook(path, read_only=True)
        ws = wb.active
        raw_rows = list(ws.iter_rows(values_only=True))
        if not raw_rows:
            return []
        headers = [str(h).strip() if h is not None else "" for h in raw_rows[0]]
        result: List[Dict[str, Any]] = []
        for r in raw_rows[1:]:
            if not r or not r[1]:
                continue
            item = {headers[i]: r[i] for i in range(min(len(headers), len(r))) if headers[i]}
            if item.get("Name"):
                result.append(item)
        return result

    text = None
    for enc in ("utf-8-sig", "cp1252", "latin-1"):
        try:
            text = path.read_text(encoding=enc)
            break
        except UnicodeDecodeError:
            continue
    if text is None:
        text = path.read_text(encoding="latin-1", errors="replace")

    first_line = text.splitlines()[0] if text else ""
    delimiter = ";" if first_line.count(";") >= first_line.count(",") else ","
    reader = csv.DictReader(text.splitlines(), delimiter=delimiter)
    return [dict(r) for r in reader if r.get("Name")]


def classify_catalog(rows: Iterable[Dict[str, Any]]) -> Tuple[List[ClassifiedTag], Dict[str, Any]]:
    """Classifica todas as tags e gera sumário FinOps."""
    classified: List[ClassifiedTag] = []
    seen_ids: Dict[str, int] = {}

    for row in rows:
        tag = classify_pi_row(row)
        # Garante unicidade de tag_id caso dois nomes colidam após sanitização
        if tag.tag_id in seen_ids:
            seen_ids[tag.tag_id] += 1
            suffix = f"_{seen_ids[tag.tag_id]}"
            tag.tag_id = f"{tag.tag_id[:100 - len(suffix)]}{suffix}"
        else:
            seen_ids[tag.tag_id] = 1
        classified.append(tag)

    tier_counts: Dict[str, int] = {}
    plant_counts: Dict[str, int] = {}
    monthly_events = 0
    for t in classified:
        tier_counts[t.finops_tier] = tier_counts.get(t.finops_tier, 0) + 1
        plant_counts[t.plant_id] = plant_counts.get(t.plant_id, 0) + 1
        monthly_events += t.estimated_monthly_events

    naive_1s_monthly = len(classified) * SECONDS_PER_MONTH
    reduction_pct = round((1.0 - (monthly_events / naive_1s_monthly)) * 100.0, 2) if naive_1s_monthly else 0.0

    summary = {
        "total_tags": len(classified),
        "enabled_tags": sum(1 for t in classified if t.enabled),
        "disabled_tags": sum(1 for t in classified if not t.enabled),
        "tier_counts": tier_counts,
        "plant_counts": plant_counts,
        "estimated_monthly_events": monthly_events,
        "naive_1hz_monthly_events": naive_1s_monthly,
        "finops_event_reduction_pct": reduction_pct,
    }
    return classified, summary
