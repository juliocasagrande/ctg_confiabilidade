"""Importa PICurrentValue.csv construindo a árvore ISA-95 diretamente pela coluna 'Name'
e classificando o tipo (ANALOG/DIGITAL) pela análise do nome do ponto.

Exemplo:
  Name = 'CHV_13.8 kV_UG1_CORRENTE_SETPOINT'
    Nível 1 (Plant)          : CHV (UHE Chavantes)
    Nível 2 (Generation Unit): 13.8 kV
    Nível 3 (Equipment pai)  : UG1
    Nível 4 (Equipment filho): CORRENTE
    Nível 5 (Tag)            : SETPOINT
"""

from __future__ import annotations

import hashlib
import os
import re
import sys
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import psycopg2
from psycopg2.extras import execute_values

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pi_catalog_classifier import (  # noqa: E402
    ENTERPRISES,
    PLANT_METADATA,
    _estimate_monthly_events,
    _resolve_source_system,
    _sanitize_id,
    load_pi_export_rows,
)


def _parse_bool(val, default: bool = True) -> bool:
    if val is None or str(val).strip() == "":
        return default
    return str(val).strip().lower() in {"1", "true", "yes", "sim", "on"}


def _parse_float(val, default: float = 0.0) -> float:
    if val is None or str(val).strip() == "":
        return default
    try:
        return float(str(val).strip().replace(",", "."))
    except ValueError:
        return default


def _parse_int(val, default: int = 0) -> int:
    return int(round(_parse_float(val, float(default))))


def _norm(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).upper().strip()


DIGITAL_NAME_RE = re.compile(
    r"(?:\b(?:ESTADO|STATUS|MODO|ALARM\w*|TRIP\w*|FALHA\w*|DEFEITO\w*|BLOQUEIO\w*|PROTECAO|ATUAD\w*|"
    r"APLICAD\w*|DESAPLICAD\w*|ABERT\w*|FECHAD\w*|LIGAD\w*|DESLIGAD\w*|OPERAND\w*|PARAD\w*|"
    r"DISJUNTOR\w*|CHAVE\w*|SECCIONAD\w*|RELE\w*|COMANDO\w*|SINAL\w*|CONTATO\w*|EMERGENCIA|"
    r"LOCAL|REMOTO|AUTO|MANUAL|INTERTRAV\w*|BYPASS|PERMISSAO|HABILITAD\w*|ATIV\w*|INATIV\w*|"
    r"PRESENCA|FALTA|SOBRECORRENTE|SOBRETENSAO|SUBTENSAO|DIFERENCIAL|FREIO\w*|BOMBA\w*|"
    r"VALVULA\w*|IHM|SINCRONIZ\w*|EXCITAD\w*|ACOPLAD\w*|PARTIDA|PARADA)\b|^S\s+)",
    re.IGNORECASE,
)

ANALOG_NAME_RE = re.compile(
    r"(?:\b(?:TEMP\w*|CORRENTE\w*|TENSAO|POTENCIA|POT|FREQUENCIA|FREQ|VAZAO|NIVEL|COTA|"
    r"PRESSAO|VIBRACAO|VELOCIDADE|ANGULO|ABERTURA|SETPOINT|FATOR|ENERGIA|HORIMETRO|"
    r"POSICAO|PERCENTUAL|MED|GERACAO|FOLGA|VOLUME|FLUXO|UMIDADE|VENTO|RADIACAO|PLU|"
    r"MW|MVAR|MVA|KV|HZ|RPM|BAR|MM|RAN\s*\d+|ENROL\w*|ROTOR|ESTATOR|MANCAL|OLEO|AGUA|"
    r"VF|IF|CAUDAL|DEFL\w*|AFLU\w*|VERT\w*|TURB\w*|DISP\w*|CARGA)\b)",
    re.IGNORECASE,
)


def infer_tag_type_from_name(full_name: str, point_label: str, engunits: str, pointtype: str) -> str:
    """Analisa o tipo (ANALOG / DIGITAL) prioritariamente pelo nome do ponto."""
    p_norm = _norm(point_label)
    f_norm = _norm(full_name)

    # 1. Verifica pistas explícitas no nome do ponto (último segmento)
    is_dig_pt = bool(DIGITAL_NAME_RE.search(p_norm))
    is_ana_pt = bool(ANALOG_NAME_RE.search(p_norm))

    if is_ana_pt and not is_dig_pt:
        return "ANALOG"
    if is_dig_pt and not is_ana_pt:
        return "DIGITAL"

    # 2. Se empatou ou não achou no ponto, analisa o nome completo
    is_dig_full = bool(DIGITAL_NAME_RE.search(f_norm))
    is_ana_full = bool(ANALOG_NAME_RE.search(f_norm))
    if is_ana_full and not is_dig_full:
        return "ANALOG"
    if is_dig_full and not is_ana_full:
        return "DIGITAL"

    # 3. Se ambos bateram (ex: "S FREIOS" vs "TEMP"), desempata pela unidade de engenharia
    if (engunits or "").strip():
        return "ANALOG"

    # 4. Fallback para o pointtype do PI
    if (pointtype or "").strip().lower() == "digital":
        return "DIGITAL"
    return "ANALOG"


def _make_stable_id(prefix: str, label: str, max_len: int = 50) -> str:
    clean = _sanitize_id(label, max_len=max_len)
    combined = f"{prefix}_{clean}" if prefix else clean
    if len(combined) <= max_len:
        return combined
    digest = hashlib.md5(combined.encode("utf-8")).hexdigest()[:6].upper()
    return f"{combined[: max_len - 7]}_{digest}"


def _resolve_plant(raw_prefix: str) -> Tuple[str, str, str, str]:
    """Retorna (plant_id, plant_name, location, enterprise_id)."""
    up = raw_prefix.strip().upper()
    if up.startswith("SDP"):
        meta = PLANT_METADATA["SDP"]
        return "SDP", meta["name"], meta["location"], meta["enterprise"]
    if up.startswith("GAR"):
        meta = PLANT_METADATA["GAR"]
        return "GAR", meta["name"], meta["location"], meta["enterprise"]
    if up in PLANT_METADATA:
        meta = PLANT_METADATA[up]
        return up, meta["name"], meta["location"], meta["enterprise"]
    pid = _sanitize_id(up, max_len=30)
    return pid, up, "", "CTG_HYDRO"


@dataclass
class EquipmentDef:
    equipment_id: str
    unit_id: str
    name: str
    equipment_type: str
    parent_equipment_id: Optional[str]


def _guess_equipment_type(name: str) -> str:
    n = _norm(name)
    if re.search(r"\bUG\d*\b|GERADOR", n):
        return "GENERATOR"
    if re.search(r"KV|SE|SUBESTACAO|BARRA|LINHA|BAY", n):
        return "SUBSTATION"
    if re.search(r"TRAFO|TR\d", n):
        return "TRANSFORMER"
    if re.search(r"VERTEDOURO|RESERV|HIDRO|COMPORTA", n):
        return "SPILLWAY"
    if re.search(r"AERO|WTG", n):
        return "WIND_TURBINE"
    return "GENERIC"


def build_name_based_catalog(csv_path: Path):
    rows = load_pi_export_rows(csv_path)

    plants: Dict[str, Tuple[str, str, str]] = {}  # plant_id -> (enterprise_id, name, location)
    units: Dict[str, Tuple[str, str]] = {}  # unit_id -> (plant_id, name)
    equipments: Dict[str, EquipmentDef] = {}
    tag_rows: List[Tuple] = []
    seen_tag_ids: Dict[str, int] = {}

    analog_count = 0
    digital_count = 0

    for r in rows:
        raw_name = str(r.get("Name") or "").strip()
        if not raw_name:
            continue

        parts = [p.strip() for p in raw_name.split("_") if p.strip()]
        if len(parts) == 1 and "." in raw_name:
            parts = [p.strip() for p in raw_name.split(".") if p.strip()]

        # Nível 1: Usina
        plant_id, plant_name, plant_loc, ent_id = _resolve_plant(parts[0])
        plants[plant_id] = (ent_id, plant_name, plant_loc)

        # Nível 2: Nível de tensão / Área
        if len(parts) >= 3:
            unit_label = parts[1]
            middle_segments = parts[2:-1]
            point_label = parts[-1]
        elif len(parts) == 2:
            unit_label = "Geral"
            middle_segments = []
            point_label = parts[1]
        else:
            unit_label = "Geral"
            middle_segments = []
            point_label = parts[0]

        unit_id = _make_stable_id(plant_id, unit_label, max_len=50)
        units[unit_id] = (plant_id, unit_label)

        # Níveis 3..N-1: Equipamentos encadeados por parent_equipment_id
        if not middle_segments:
            middle_segments = ["Geral"]

        parent_eq_id: Optional[str] = None
        path_prefix = unit_id
        for seg in middle_segments:
            eq_id = _make_stable_id(path_prefix, seg, max_len=50)
            if eq_id not in equipments:
                equipments[eq_id] = EquipmentDef(
                    equipment_id=eq_id,
                    unit_id=unit_id,
                    name=seg,
                    equipment_type=_guess_equipment_type(seg),
                    parent_equipment_id=parent_eq_id,
                )
            parent_eq_id = eq_id
            path_prefix = eq_id

        leaf_eq_id = parent_eq_id
        assert leaf_eq_id is not None

        # Metadados do PI
        pointsource = str(r.get("pointsource") or "").strip()
        pointtype = str(r.get("pointtype") or "").strip()
        engunits = str(r.get("engunits") or "").strip()[:30]
        digitalset = str(r.get("digitalset") or "").strip()
        archiving = _parse_bool(r.get("archiving"), True)
        compressing = _parse_bool(r.get("compressing"), True)
        scan = _parse_bool(r.get("scan"), True)
        compdev = _parse_float(r.get("compdev"), 0.0)
        excdev = _parse_float(r.get("excdev"), 0.0)
        excmax_sec = _parse_int(r.get("excmax"), 600)

        tag_type = infer_tag_type_from_name(raw_name, point_label, engunits, pointtype)
        if tag_type == "DIGITAL":
            digital_count += 1
            if not engunits:
                engunits = "BOOL"
        else:
            analog_count += 1

        deadband = max(compdev, excdev)
        if tag_type == "ANALOG" and deadband <= 0.0:
            deadband = 0.05

        enabled = bool(scan and archiving)
        if not enabled:
            finops_tier = "EXCLUDED"
            ingestion_policy = "DISABLED"
            sampling_ms = 60000
            exclusion_reason = "scan=0 ou archiving=0 no PI"
        elif any(k in _norm(raw_name) for k in ("POTENCIA", "TENSAO", "CORRENTE", "FREQUENCIA", "GERACAO")):
            finops_tier = "TIER_1_REALTIME"
            ingestion_policy = "POLL_FAST"
            sampling_ms = 5000
            exclusion_reason = None
        else:
            finops_tier = "TIER_2_OPERATIONAL"
            ingestion_policy = "POLL_OPERATIONAL"
            sampling_ms = 10000
            exclusion_reason = None

        tag_id = _sanitize_id(raw_name.replace(" ", "_"), max_len=100)
        if tag_id in seen_tag_ids:
            seen_tag_ids[tag_id] += 1
            suffix = f"_{seen_tag_ids[tag_id]}"
            tag_id = f"{tag_id[: 100 - len(suffix)]}{suffix}"
        else:
            seen_tag_ids[tag_id] = 1

        source_system = _resolve_source_system(pointsource)
        source_node_id = f"pi://{pointsource or 'default'}/{raw_name}"
        est_monthly = _estimate_monthly_events(enabled, sampling_ms, deadband, compressing)

        tag_rows.append(
            (
                tag_id,
                leaf_eq_id,
                source_system,
                source_node_id,
                point_label[:255],
                tag_type,
                engunits,
                enabled,
                sampling_ms,
                sampling_ms,
                round(deadband, 4),
                (f"{digitalset}:0"[:50] if digitalset else "DESLIGADO/ABERTO"),
                (f"{digitalset}:1"[:50] if digitalset else "LIGADO/FECHADO"),
                finops_tier,
                ingestion_policy,
                pointsource[:50],
                pointtype[:20],
                compdev,
                excdev,
                excmax_sec,
                compressing,
                archiving,
                scan,
                est_monthly,
                exclusion_reason,
            )
        )

    return plants, units, equipments, tag_rows, analog_count, digital_count


def apply_to_postgres(csv_path: Path, db_url: str) -> None:
    plants, units, equipments, tag_rows, analog_count, digital_count = build_name_based_catalog(csv_path)

    # Ordena equipamentos garantindo que pais sejam inseridos antes de filhos
    eq_list = list(equipments.values())
    ordered_eqs: List[EquipmentDef] = []
    inserted_ids = set()
    remaining = eq_list
    while remaining:
        next_rem = []
        progress = False
        for eq in remaining:
            if eq.parent_equipment_id is None or eq.parent_equipment_id in inserted_ids:
                ordered_eqs.append(eq)
                inserted_ids.add(eq.equipment_id)
                progress = True
            else:
                next_rem.append(eq)
        if not progress:
            ordered_eqs.extend(next_rem)
            break
        remaining = next_rem

    conn = psycopg2.connect(db_url)
    try:
        with conn.cursor() as cur:
            # 1. Enterprises
            for ent in ENTERPRISES:
                cur.execute(
                    """
                    INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id)
                    VALUES (%s, %s, %s)
                    ON CONFLICT (enterprise_id) DO UPDATE SET
                        name = EXCLUDED.name,
                        parent_enterprise_id = EXCLUDED.parent_enterprise_id
                    """,
                    (ent["enterprise_id"], ent["name"], ent["parent_enterprise_id"]),
                )

            # 2. Plants
            execute_values(
                cur,
                """
                INSERT INTO plant (plant_id, enterprise_id, name, location)
                VALUES %s
                ON CONFLICT (plant_id) DO UPDATE SET
                    enterprise_id = EXCLUDED.enterprise_id,
                    name = EXCLUDED.name,
                    location = EXCLUDED.location
                """,
                [(pid, ent_id, name, loc) for pid, (ent_id, name, loc) in plants.items()],
            )

            # 3. Generation Units (Nível 2: nível de tensão / área)
            execute_values(
                cur,
                """
                INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw)
                VALUES %s
                ON CONFLICT (unit_id) DO UPDATE SET
                    plant_id = EXCLUDED.plant_id,
                    name = EXCLUDED.name
                """,
                [(uid, pid, name, 100.0) for uid, (pid, name) in units.items()],
            )

            # 4. Equipments (Níveis 3..N-1 encadeados por parent_equipment_id)
            for eq in ordered_eqs:
                cur.execute(
                    """
                    INSERT INTO equipment (equipment_id, unit_id, name, equipment_type, parent_equipment_id)
                    VALUES (%s, %s, %s, %s, %s)
                    ON CONFLICT (equipment_id) DO UPDATE SET
                        unit_id = EXCLUDED.unit_id,
                        name = EXCLUDED.name,
                        equipment_type = EXCLUDED.equipment_type,
                        parent_equipment_id = EXCLUDED.parent_equipment_id
                    """,
                    (eq.equipment_id, eq.unit_id, eq.name, eq.equipment_type, eq.parent_equipment_id),
                )

            # 5. Tag Catalog (preserva enabled atual se já existir, atualiza hierarquia, description e tag_type)
            execute_values(
                cur,
                """
                INSERT INTO tag_catalog (
                    tag_id, equipment_id, source_system, source_node_id, description, tag_type,
                    engineering_unit, enabled, sampling_interval_ms, publishing_interval_ms,
                    deadband_value, digital_zero_label, digital_one_label, finops_tier,
                    ingestion_policy, pi_pointsource, pi_pointtype, pi_compdev, pi_excdev,
                    pi_excmax_sec, pi_compressing, pi_archiving, pi_scan,
                    estimated_monthly_events, exclusion_reason
                ) VALUES %s
                ON CONFLICT (tag_id) DO UPDATE SET
                    equipment_id = EXCLUDED.equipment_id,
                    source_system = EXCLUDED.source_system,
                    source_node_id = EXCLUDED.source_node_id,
                    description = EXCLUDED.description,
                    tag_type = EXCLUDED.tag_type,
                    engineering_unit = EXCLUDED.engineering_unit,
                    sampling_interval_ms = EXCLUDED.sampling_interval_ms,
                    publishing_interval_ms = EXCLUDED.publishing_interval_ms,
                    deadband_value = EXCLUDED.deadband_value,
                    finops_tier = EXCLUDED.finops_tier,
                    ingestion_policy = EXCLUDED.ingestion_policy,
                    pi_pointsource = EXCLUDED.pi_pointsource,
                    pi_pointtype = EXCLUDED.pi_pointtype,
                    pi_compdev = EXCLUDED.pi_compdev,
                    pi_excdev = EXCLUDED.pi_excdev,
                    pi_excmax_sec = EXCLUDED.pi_excmax_sec,
                    pi_compressing = EXCLUDED.pi_compressing,
                    pi_archiving = EXCLUDED.pi_archiving,
                    pi_scan = EXCLUDED.pi_scan,
                    estimated_monthly_events = EXCLUDED.estimated_monthly_events,
                    exclusion_reason = EXCLUDED.exclusion_reason,
                    updated_at = CURRENT_TIMESTAMP
                """,
                tag_rows,
                page_size=500,
            )

            # 6. Limpa equipamentos, unidades e usinas órfãos da estrutura antiga
            valid_eq_ids = list(equipments.keys())
            valid_unit_ids = list(units.keys())
            valid_plant_ids = list(plants.keys())
            cur.execute("UPDATE equipment SET parent_equipment_id = NULL WHERE NOT (equipment_id = ANY(%s))", (valid_eq_ids,))
            cur.execute("DELETE FROM equipment WHERE NOT (equipment_id = ANY(%s))", (valid_eq_ids,))
            cur.execute("DELETE FROM generation_unit WHERE NOT (unit_id = ANY(%s))", (valid_unit_ids,))
            cur.execute("DELETE FROM plant WHERE NOT (plant_id = ANY(%s))", (valid_plant_ids,))

        conn.commit()
        print(
            f"Árvore ISA-95 por 'Name' aplicada: {len(plants)} usinas, {len(units)} níveis/unidades, "
            f"{len(equipments)} nós de equipamento, {len(tag_rows)} pontos "
            f"(ANALOG={analog_count}, DIGITAL={digital_count})."
        )
    finally:
        conn.close()


if __name__ == "__main__":
    csv_file = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parents[3] / "Ajustes" / "PICurrentValue.csv"
    db = os.environ["DATABASE_URL"]
    apply_to_postgres(csv_file, db)
