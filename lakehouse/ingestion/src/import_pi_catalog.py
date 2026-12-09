"""Importador e gerador de seed SQL para o catálogo PI System (ISA-95 + FinOps)."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
from typing import Dict, List

from pi_catalog_classifier import (
    ENTERPRISES,
    PLANT_METADATA,
    ClassifiedTag,
    classify_catalog,
    load_pi_export_rows,
)


def _sql_str(val: str | None) -> str:
    if val is None:
        return "NULL"
    return "'" + val.replace("'", "''") + "'"


def _sql_bool(val: bool) -> str:
    return "true" if val else "false"


def generate_seed_sql_text(tags: List[ClassifiedTag]) -> str:
    """Gera SQL idempotente com hierarquia ISA-95 e catálogo de tags."""
    plants: Dict[str, Dict[str, str]] = {}
    units: Dict[str, tuple[str, str]] = {}
    equipments: Dict[str, tuple[str, str, str]] = {}

    for t in tags:
        if t.plant_id not in plants:
            meta = PLANT_METADATA.get(t.plant_id, {"name": t.plant_id, "location": "", "enterprise": t.enterprise_id})
            plants[t.plant_id] = meta
        if t.unit_id not in units:
            units[t.unit_id] = (t.plant_id, t.unit_name)
        if t.equipment_id not in equipments:
            equipments[t.equipment_id] = (t.unit_id, t.equipment_name, t.equipment_type)

    lines: List[str] = [
        "-- Seed automático do catálogo PI System (ISA-95 + FinOps)",
        "BEGIN;",
        "",
        "-- 1. Enterprises",
    ]
    for ent in ENTERPRISES:
        lines.append(
            f"INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id) "
            f"VALUES ({_sql_str(ent['enterprise_id'])}, {_sql_str(ent['name'])}, {_sql_str(ent['parent_enterprise_id'])}) "
            f"ON CONFLICT (enterprise_id) DO UPDATE SET name = EXCLUDED.name, parent_enterprise_id = EXCLUDED.parent_enterprise_id;"
        )

    lines.append("\n-- 2. Plants")
    for pid, meta in sorted(plants.items()):
        lines.append(
            f"INSERT INTO plant (plant_id, enterprise_id, name, location) "
            f"VALUES ({_sql_str(pid)}, {_sql_str(meta['enterprise'])}, {_sql_str(meta['name'])}, {_sql_str(meta['location'])}) "
            f"ON CONFLICT (plant_id) DO UPDATE SET enterprise_id = EXCLUDED.enterprise_id, name = EXCLUDED.name, location = EXCLUDED.location;"
        )

    lines.append("\n-- 3. Generation Units / Areas")
    for uid, (pid, uname) in sorted(units.items()):
        lines.append(
            f"INSERT INTO generation_unit (unit_id, plant_id, name, nominal_power_mw) "
            f"VALUES ({_sql_str(uid)}, {_sql_str(pid)}, {_sql_str(uname)}, 100.0) "
            f"ON CONFLICT (unit_id) DO UPDATE SET plant_id = EXCLUDED.plant_id, name = EXCLUDED.name;"
        )

    lines.append("\n-- 4. Equipments")
    for eqid, (uid, eqname, eqtype) in sorted(equipments.items()):
        lines.append(
            f"INSERT INTO equipment (equipment_id, unit_id, name, equipment_type) "
            f"VALUES ({_sql_str(eqid)}, {_sql_str(uid)}, {_sql_str(eqname)}, {_sql_str(eqtype)}) "
            f"ON CONFLICT (equipment_id) DO UPDATE SET unit_id = EXCLUDED.unit_id, name = EXCLUDED.name, equipment_type = EXCLUDED.equipment_type;"
        )

    lines.append("\n-- 5. Tag Catalog (PI System + FinOps)")
    batch_size = 250
    for i in range(0, len(tags), batch_size):
        chunk = tags[i : i + batch_size]
        lines.append(
            "INSERT INTO tag_catalog ("
            "tag_id, equipment_id, source_system, source_node_id, description, tag_type, engineering_unit, "
            "enabled, sampling_interval_ms, publishing_interval_ms, deadband_value, "
            "digital_zero_label, digital_one_label, finops_tier, ingestion_policy, "
            "pi_pointsource, pi_pointtype, pi_compdev, pi_excdev, pi_excmax_sec, "
            "pi_compressing, pi_archiving, pi_scan, estimated_monthly_events, exclusion_reason"
            ") VALUES"
        )
        vals = []
        for t in chunk:
            vals.append(
                f"({_sql_str(t.tag_id)}, {_sql_str(t.equipment_id)}, {_sql_str(t.source_system)}, "
                f"{_sql_str(t.source_node_id)}, {_sql_str(t.description)}, {_sql_str(t.tag_type)}, "
                f"{_sql_str(t.engineering_unit)}, {_sql_bool(t.enabled)}, {t.sampling_interval_ms}, "
                f"{t.publishing_interval_ms}, {t.deadband_value}, {_sql_str(t.digital_zero_label)}, "
                f"{_sql_str(t.digital_one_label)}, {_sql_str(t.finops_tier)}, {_sql_str(t.ingestion_policy)}, "
                f"{_sql_str(t.pi_pointsource)}, {_sql_str(t.pi_pointtype)}, {t.pi_compdev}, {t.pi_excdev}, "
                f"{t.pi_excmax_sec}, {_sql_bool(t.pi_compressing)}, {_sql_bool(t.pi_archiving)}, "
                f"{_sql_bool(t.pi_scan)}, {t.estimated_monthly_events}, {_sql_str(t.exclusion_reason)})"
            )
        lines.append(",\n".join(vals))
        lines.append(
            "ON CONFLICT (tag_id) DO UPDATE SET "
            "equipment_id = EXCLUDED.equipment_id, "
            "source_system = EXCLUDED.source_system, "
            "source_node_id = EXCLUDED.source_node_id, "
            "finops_tier = EXCLUDED.finops_tier, "
            "ingestion_policy = EXCLUDED.ingestion_policy, "
            "pi_pointsource = EXCLUDED.pi_pointsource, "
            "pi_pointtype = EXCLUDED.pi_pointtype, "
            "pi_compdev = EXCLUDED.pi_compdev, "
            "pi_excdev = EXCLUDED.pi_excdev, "
            "pi_excmax_sec = EXCLUDED.pi_excmax_sec, "
            "pi_compressing = EXCLUDED.pi_compressing, "
            "pi_archiving = EXCLUDED.pi_archiving, "
            "pi_scan = EXCLUDED.pi_scan, "
            "estimated_monthly_events = EXCLUDED.estimated_monthly_events, "
            "exclusion_reason = EXCLUDED.exclusion_reason;"
        )

    lines.append("\nCOMMIT;")
    return "\n".join(lines)


def generate_seed_sql(tags: List[ClassifiedTag], output_path: Path) -> None:
    """Gera arquivo SQL idempotente com hierarquia ISA-95 e catálogo de tags."""
    output_path.write_text(generate_seed_sql_text(tags), encoding="utf-8")


def main() -> None:
    parser = argparse.ArgumentParser(description="Importa exportação do PI System para SQL ou PostgreSQL.")
    parser.add_argument("--input", required=True, help="Caminho para .xlsx ou .csv exportado do PI SMT/Builder")
    parser.add_argument("--sql-out", help="Gera arquivo SQL de seed em vez de conectar no Postgres")
    args = parser.parse_args()

    rows = load_pi_export_rows(args.input)
    tags, summary = classify_catalog(rows)
    print(json.dumps(summary, indent=2, ensure_ascii=False))

    if args.sql_out:
        out_path = Path(args.sql_out)
        generate_seed_sql(tags, out_path)
        print(f"Seed SQL gerado em {out_path} ({len(tags)} tags).")
        return

    import psycopg2

    db_url = os.environ["DATABASE_URL"]
    sql_text = generate_seed_sql_text(tags)
    conn = psycopg2.connect(db_url)
    try:
        with conn.cursor() as cur:
            cur.execute(sql_text)
        conn.commit()
        print("Catálogo PI System importado com sucesso no PostgreSQL.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
