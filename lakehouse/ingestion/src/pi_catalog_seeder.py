import base64
import datetime
import hashlib
import logging
import math
import re
import zlib
from typing import Dict, List, Tuple
from psycopg2.extras import execute_values

from pi_seed_data import PI_POINTS_SEED_B64

logger = logging.getLogger("lakehouse-ingestion")

ENTERPRISES: Dict[str, str] = {
    "CTG_HYDRO": "Geração Hidrelétrica (UHEs & PCHs)",
    "CTG_HYDROLOGY": "Hidrologia & Operação Corporativa",
    "CTG_IT_INFRA": "Infraestrutura PI, Rede & Diagnósticos",
}

PLANTS: Dict[str, Tuple[str, str]] = {
    "GAR": ("CTG_HYDRO", "UHE Garibaldi"),
    "SLT": ("CTG_HYDRO", "UHE Salto"),
    "JUR": ("CTG_HYDRO", "UHE Jurumirim"),
    "ROS": ("CTG_HYDRO", "UHE Rosana"),
    "TAQ": ("CTG_HYDRO", "UHE Taquaruçu"),
    " Barra_Bonita": ("CTG_HYDRO", "UHE Barra Bonita (Hidrologia)"),
    " Bariri": ("CTG_HYDRO", "UHE Bariri (Hidrologia)"),
    " Ibitinga": ("CTG_HYDRO", "UHE Ibitinga (Hidrologia)"),
    " Promissao": ("CTG_HYDRO", "UHE Promissão (Hidrologia)"),
    " N_Avanhandava": ("CTG_HYDRO", "UHE Nova Avanhandava (Hidrologia)"),
    " Tres_Irmaos": ("CTG_HYDRO", "UHE Três Irmãos (Hidrologia)"),
    " Jupia": ("CTG_HYDRO", "UHE Jupiá (Hidrologia)"),
    " P_Primavera": ("CTG_HYDRO", "UHE Porto Primavera (Hidrologia)"),
    " C_Dourada": ("CTG_HYDRO", "UHE Cachoeira Dourada (Hidrologia)"),
    " Salto_Grande": ("CTG_HYDRO", "UHE Salto Grande (Hidrologia)"),
    " Canoas_I": ("CTG_HYDRO", "UHE Canoas I (Hidrologia)"),
    " Canoas_II": ("CTG_HYDRO", "UHE Canoas II (Hidrologia)"),
    " Capivara": ("CTG_HYDRO", "UHE Capivara (Hidrologia)"),
    " Chavantes": ("CTG_HYDRO", "UHE Chavantes (Hidrologia)"),
    " I_Solteira": ("CTG_HYDRO", "UHE Ilha Solteira (Hidrologia)"),
    "HYDRO_CORP": ("CTG_HYDROLOGY", "Monitoramento Hidrológico Integrado"),
    "PI_INFRA": ("CTG_IT_INFRA", "Servidores PI, Interfaces & Redes"),
}

HYDRO_NAMES: Dict[str, str] = {
    "Barra_Bonita": "Barra Bonita",
    "Bariri": "Bariri",
    "Ibitinga": "Ibitinga",
    "Promissao": "Promissão",
    "N_Avanhandava": "Nova Avanhandava",
    "Tres_Irmaos": "Três Irmãos",
    "Jupia": "Jupiá",
    "P_Primavera": "Porto Primavera",
    "C_Dourada": "Cachoeira Dourada",
    "Salto_Grande": "Salto Grande",
    "Canoas_I": "Canoas I",
    "Canoas_II": "Canoas II",
    "Capivara": "Capivara",
    "Chavantes": "Chavantes",
    "I_Solteira": "Ilha Solteira",
}


def classify_pi_tag(tag_id: str) -> Tuple[str, str, str, str, str, str]:
    # 1. UHEs Automatizadas (GAR, SLT, JUR, ROS, TAQ)
    m_hydro = re.match(r"^(GAR|SLT|JUR|ROS|TAQ)_(.+)$", tag_id)
    if m_hydro:
        p_code, rest = m_hydro.group(1), m_hydro.group(2)
        m_ug = re.match(r"^UG(\d{2})_(.+)$", rest)
        if m_ug:
            ug_num, sig = m_ug.group(1), m_ug.group(2)
            uid = f"{p_code}_UG{ug_num}"
            uname = f"Unidade Geradora {ug_num}"
            if re.search(r"TEMPERATURA|MANCAL| ESTATOR| ROTOR|GERADOR|RESFRIADOR", sig, re.I):
                return p_code, uid, uname, f"{uid}_GER_TERM", "Gerador & Monitoramento Térmico", "GENERATOR"
            if re.search(r"POTENCIA|TENSAO|CORRENTE|FREQUENCIA|FATOR_POTENCIA|EXCITACAO", sig, re.I):
                return p_code, uid, uname, f"{uid}_ELETRICA", "Grandezas Elétricas & Excitação", "ELECTRICAL"
            if re.search(r"REGULADOR|TURBINA|DISTRIBUIDOR|camara|caixa_espiral|TUBO_SUCCAO", sig, re.I):
                return p_code, uid, uname, f"{uid}_TURB_REG", "Turbina & Regulador de Velocidade", "TURBINE"
            return p_code, uid, uname, f"{uid}_HIDR_AUX", "Sistemas Hidráulicos, Lubrificação & Proteção", "AUXILIARY"

        m_se = re.match(r"^SE_(.+)$", rest)
        if m_se:
            sig = m_se.group(1)
            uid = f"{p_code}_SE"
            uname = "Subestação & Alta Tensão"
            m_tr = re.match(r"^(TR\d+|TF\d+)_(.+)$", sig)
            if m_tr:
                tr = m_tr.group(1)
                return p_code, uid, uname, f"{uid}_{tr}", f"Transformador Principal {tr}", "TRANSFORMER"
            if re.search(r"LINHA|LT|52L|89L|BARRA|69KV|138KV|230KV|500KV", sig, re.I):
                return p_code, uid, uname, f"{uid}_VAO_LT", "Vãos de Linha & Barramentos", "SUBSTATION"
            return p_code, uid, uname, f"{uid}_PROT_MED", "Medição, Proteção & Manobra SE", "SUBSTATION"

        m_vt = re.match(r"^VT_(.+)$", rest)
        if m_vt:
            uid = f"{p_code}_VT"
            uname = "Vertedouro & Reservatório"
            m_cp = re.search(r"COMPORTA_(\d+)", m_vt.group(1), re.I)
            if m_cp:
                cp = m_cp.group(1).zfill(2)
                return p_code, uid, uname, f"{uid}_COMP_{cp}", f"Comporta do Vertedouro {cp}", "SPILLWAY"
            return p_code, uid, uname, f"{uid}_NIVEL_VAZAO", "Níveis de Montante/Jusante & Vazões", "HYDROLOGY"

        uid = f"{p_code}_BOP"
        uname = "Serviços Auxiliares & BOP"
        if re.search(r"CA|CC|QGBT|QD|UPS|BATERIA|RETIFICADOR|GERADOR_EMERGENCIA|DIESEL", rest, re.I):
            return p_code, uid, uname, f"{uid}_AUX_ELET", "Serviços Auxiliares Elétricos (CA/CC & Emergência)", "AUXILIARY"
        return p_code, uid, uname, f"{uid}_AUX_MEC", "Sistemas Mecânicos, Drenagem & Ar Comprimido", "AUXILIARY"

    # 2. Hidrologia das Usinas da Cascata (tags iniciadas com espaço)
    if tag_id.startswith(" "):
        for h_key, h_label in HYDRO_NAMES.items():
            prefix = f" {h_key}_"
            if tag_id.startswith(prefix):
                p_code = f" {h_key}"
                uid = f"HYD_{h_key.upper()}_RES"
                uname = f"Reservatório & Hidrologia ({h_label})"
                return p_code, uid, uname, f"{uid}_MED", "Cota, Afluência, Defluência & Volume Útil", "HYDROLOGY"
        return (
            "HYDRO_CORP",
            "HYDRO_CORP_BACIAS",
            "Bacias Hidrográficas & Balanço Hídrico",
            "HYDRO_CORP_GERAL",
            "Grandezas Hidrológicas Consolidadas",
            "HYDROLOGY",
        )

    # 3. Infraestrutura de TI, Servidores PI & Interfaces
    return (
        "PI_INFRA",
        "PI_INFRA_CORE",
        "Monitoramento de Servidores & Interfaces",
        "PI_INFRA_DIAG",
        "Diagnósticos de Sistema, Perfmon & Telemetria",
        "IT_INFRA",
    )


def ensure_pi_catalog_seeded(conn) -> None:
    """
    Garante que o banco PostgreSQL contenha todas as 4.420 tags PI não-eólicas
    (excluindo completamente Geração Eólica / SDP) e que estejam em modo de
    simulação local (SYNTHETIC_SIM) com valores iniciais em telemetry_latest.
    """
    cur = conn.cursor()

    # 1. Garantir colunas e larguras de VARCHAR para suportar todas as tags do PI
    cur.execute(
        """
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_point_id INTEGER;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_point_type VARCHAR(30) DEFAULT 'Float32';
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS pi_point_source VARCHAR(60) DEFAULT 'R';
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS digital_set VARCHAR(80) DEFAULT '';
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS compression_dev FLOAT DEFAULT 0.0;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS compression_percent FLOAT DEFAULT 0.0;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS compression_max_sec INTEGER DEFAULT 28800;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS exception_max_sec INTEGER DEFAULT 600;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS step_mode BOOLEAN DEFAULT FALSE;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS scan_mode BOOLEAN DEFAULT TRUE;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS archiving_enabled BOOLEAN DEFAULT TRUE;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS compression_enabled BOOLEAN DEFAULT TRUE;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS total_code INTEGER DEFAULT 0;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS typical_value FLOAT;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS location1 INTEGER DEFAULT 1;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS location2 INTEGER DEFAULT 0;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS location3 INTEGER DEFAULT 1;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS location4 INTEGER DEFAULT 1;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS location5 INTEGER DEFAULT 0;
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS instrument_tag VARCHAR(255) DEFAULT '';
        ALTER TABLE tag_catalog ADD COLUMN IF NOT EXISTS exdesc TEXT DEFAULT '';

        ALTER TABLE enterprise ALTER COLUMN enterprise_id TYPE VARCHAR(80);
        ALTER TABLE enterprise ALTER COLUMN name TYPE VARCHAR(160);
        ALTER TABLE plant ALTER COLUMN plant_id TYPE VARCHAR(80);
        ALTER TABLE plant ALTER COLUMN enterprise_id TYPE VARCHAR(80);
        ALTER TABLE plant ALTER COLUMN name TYPE VARCHAR(160);
        ALTER TABLE generation_unit ALTER COLUMN unit_id TYPE VARCHAR(100);
        ALTER TABLE generation_unit ALTER COLUMN plant_id TYPE VARCHAR(80);
        ALTER TABLE generation_unit ALTER COLUMN name TYPE VARCHAR(160);
        ALTER TABLE equipment ALTER COLUMN equipment_id TYPE VARCHAR(120);
        ALTER TABLE equipment ALTER COLUMN unit_id TYPE VARCHAR(100);
        ALTER TABLE equipment ALTER COLUMN name TYPE VARCHAR(160);
        ALTER TABLE tag_catalog ALTER COLUMN tag_id TYPE VARCHAR(140);
        ALTER TABLE tag_catalog ALTER COLUMN equipment_id TYPE VARCHAR(120);
        ALTER TABLE tag_catalog ALTER COLUMN source_node_id TYPE VARCHAR(180);
        ALTER TABLE telemetry_latest ALTER COLUMN tag_id TYPE VARCHAR(140);
        ALTER TABLE tag_config_audit ALTER COLUMN tag_id TYPE VARCHAR(140);
        """
    )

    # 2. Remover qualquer resíduo de Geração Eólica (CTG_WIND / SDP) ou tags legadas JUPIA.*
    cur.execute(
        """
        DELETE FROM telemetry_latest WHERE tag_id LIKE 'JUPIA.%' OR tag_id LIKE 'SDP%';
        DELETE FROM tag_config_audit WHERE tag_id LIKE 'JUPIA.%' OR tag_id LIKE 'SDP%';
        DELETE FROM tag_catalog WHERE tag_id LIKE 'JUPIA.%' OR tag_id LIKE 'SDP%' OR equipment_id LIKE 'SDP%';
        DELETE FROM equipment WHERE equipment_id LIKE 'SDP%' OR unit_id LIKE 'SDP%';
        DELETE FROM generation_unit WHERE unit_id LIKE 'SDP%' OR plant_id = 'SDP';
        DELETE FROM plant WHERE plant_id = 'SDP' OR enterprise_id = 'CTG_WIND';
        DELETE FROM enterprise WHERE enterprise_id = 'CTG_WIND';
        """
    )
    conn.commit()

    # Verificar se já temos as 4.420 tags PI semeadas e valores em telemetry_latest
    cur.execute("SELECT COUNT(*)::int AS cnt FROM tag_catalog;")
    tag_count = int(cur.fetchone()["cnt"] or 0)
    cur.execute("SELECT COUNT(*)::int AS cnt FROM telemetry_latest;")
    latest_count = int(cur.fetchone()["cnt"] or 0)

    if tag_count >= 4400 and latest_count >= 4400:
        cur.close()
        return

    logger.info(
        "Semeando catálogo PI System (4.420 pontos não-eólicos) e valores iniciais de simulação (atual: %d tags, %d latest)...",
        tag_count,
        latest_count,
    )

    raw_tsv = zlib.decompress(base64.b64decode(PI_POINTS_SEED_B64)).decode("utf-8")
    lines = [ln for ln in raw_tsv.splitlines() if ln.strip()]

    units_map: Dict[str, Tuple[str, str]] = {}
    equip_map: Dict[str, Tuple[str, str, str]] = {}
    tag_rows = []
    latest_rows = []
    now_utc = datetime.datetime.now(datetime.timezone.utc)

    for line in lines:
        parts = line.split("\t")
        if len(parts) < 33:
            continue
        tag_id = parts[0]
        if tag_id.startswith("SDP"):
            continue

        desc = parts[1]
        tag_type = parts[2]
        pi_point_type = parts[3]
        eng_unit = parts[4]
        samp_ms = int(float(parts[5] or 5000))
        deadband_val = float(parts[6] or 0.0)
        deadband_pct = float(parts[7] or 0.0)
        comp_dev = float(parts[8] or 0.0)
        comp_pct = float(parts[9] or 0.0)
        comp_max = int(float(parts[10] or 28800))
        exc_max = int(float(parts[11] or 600))
        lower_lim = float(parts[12] or 0.0)
        upper_lim = float(parts[13] or 100.0)
        typ_val = float(parts[14] or 50.0)
        alarm_low = float(parts[15]) if parts[15] != "" else None
        alarm_high = float(parts[16]) if parts[16] != "" else None
        dig_set = parts[17]
        pi_pt_id = int(float(parts[18] or 0))
        pi_pt_src = parts[19]
        loc1 = int(float(parts[20] or 1))
        loc2 = int(float(parts[21] or 0))
        loc3 = int(float(parts[22] or 1))
        loc4 = int(float(parts[23] or 1))
        loc5 = int(float(parts[24] or 0))
        inst_tag = parts[25]
        exdesc = parts[26]
        src_node = parts[27]
        arch_en = parts[28] == "1"
        comp_en = parts[29] == "1"
        step_md = parts[30] == "1"
        scan_md = parts[31] == "1"
        enabled = parts[32] == "1"

        p_code, uid, uname, eq_id, eq_name, eq_type = classify_pi_tag(tag_id)
        units_map[uid] = (p_code, uname)
        equip_map[eq_id] = (uid, eq_name, eq_type)

        tag_rows.append(
            (
                tag_id,
                eq_id,
                "SYNTHETIC_SIM",
                src_node,
                desc,
                tag_type,
                eng_unit,
                samp_ms,
                deadband_val,
                deadband_pct,
                lower_lim,
                upper_lim,
                alarm_low,
                alarm_high,
                enabled,
                1,
                pi_pt_id,
                pi_point_type,
                pi_pt_src,
                dig_set,
                comp_dev,
                comp_pct,
                comp_max,
                exc_max,
                step_md,
                scan_md,
                arch_en,
                comp_en,
                0,
                typ_val,
                loc1,
                loc2,
                loc3,
                loc4,
                loc5,
                inst_tag,
                exdesc,
            )
        )

        h = int(hashlib.md5(tag_id.encode("utf-8")).hexdigest()[:8], 16)
        phase = (h % 6283) / 1000.0
        if tag_type == "DIGITAL":
            init_val = 0.0 if (h % 5 == 0) else 1.0
        else:
            span = (upper_lim - lower_lim) if upper_lim > lower_lim else 100.0
            mid = (upper_lim + lower_lim) / 2.0
            base = typ_val if (lower_lim <= typ_val <= upper_lim) else mid
            init_val = round(max(lower_lim, min(upper_lim, base + math.sin(phase) * span * 0.12)), 4)

        latest_rows.append((tag_id, now_utc, init_val, 192))

    # Upsert Enterprises
    for eid, ename in ENTERPRISES.items():
        cur.execute(
            """
            INSERT INTO enterprise (enterprise_id, name)
            VALUES (%s, %s)
            ON CONFLICT (enterprise_id) DO UPDATE SET name = EXCLUDED.name;
            """,
            (eid, ename),
        )

    # Upsert Plants
    for pid, (eid, pname) in PLANTS.items():
        cur.execute(
            """
            INSERT INTO plant (plant_id, enterprise_id, name)
            VALUES (%s, %s, %s)
            ON CONFLICT (plant_id) DO UPDATE SET enterprise_id = EXCLUDED.enterprise_id, name = EXCLUDED.name;
            """,
            (pid, eid, pname),
        )

    # Upsert Units
    execute_values(
        cur,
        """
        INSERT INTO generation_unit (unit_id, plant_id, name)
        VALUES %s
        ON CONFLICT (unit_id) DO UPDATE SET plant_id = EXCLUDED.plant_id, name = EXCLUDED.name;
        """,
        [(uid, p_code, uname) for uid, (p_code, uname) in units_map.items()],
        page_size=200,
    )

    # Upsert Equipments
    execute_values(
        cur,
        """
        INSERT INTO equipment (equipment_id, unit_id, name, equipment_type)
        VALUES %s
        ON CONFLICT (equipment_id) DO UPDATE SET
            unit_id = EXCLUDED.unit_id,
            name = EXCLUDED.name,
            equipment_type = EXCLUDED.equipment_type;
        """,
        [(eq_id, uid, eq_name, eq_type) for eq_id, (uid, eq_name, eq_type) in equip_map.items()],
        page_size=200,
    )

    # Upsert Tag Catalog
    execute_values(
        cur,
        """
        INSERT INTO tag_catalog (
            tag_id, equipment_id, source_system, source_node_id, description,
            tag_type, engineering_unit, sampling_interval_ms, deadband_value, deadband_percent,
            lower_limit, upper_limit, alarm_low, alarm_high, enabled, config_version,
            pi_point_id, pi_point_type, pi_point_source, digital_set,
            compression_dev, compression_percent, compression_max_sec, exception_max_sec,
            step_mode, scan_mode, archiving_enabled, compression_enabled, total_code,
            typical_value, location1, location2, location3, location4, location5,
            instrument_tag, exdesc
        )
        VALUES %s
        ON CONFLICT (tag_id) DO UPDATE SET
            equipment_id = EXCLUDED.equipment_id,
            source_system = 'SYNTHETIC_SIM',
            source_node_id = EXCLUDED.source_node_id,
            description = EXCLUDED.description,
            tag_type = EXCLUDED.tag_type,
            engineering_unit = EXCLUDED.engineering_unit,
            sampling_interval_ms = EXCLUDED.sampling_interval_ms,
            deadband_value = EXCLUDED.deadband_value,
            deadband_percent = EXCLUDED.deadband_percent,
            lower_limit = EXCLUDED.lower_limit,
            upper_limit = EXCLUDED.upper_limit,
            alarm_low = EXCLUDED.alarm_low,
            alarm_high = EXCLUDED.alarm_high,
            enabled = EXCLUDED.enabled,
            pi_point_id = EXCLUDED.pi_point_id,
            pi_point_type = EXCLUDED.pi_point_type,
            pi_point_source = EXCLUDED.pi_point_source,
            digital_set = EXCLUDED.digital_set,
            compression_dev = EXCLUDED.compression_dev,
            compression_percent = EXCLUDED.compression_percent,
            compression_max_sec = EXCLUDED.compression_max_sec,
            exception_max_sec = EXCLUDED.exception_max_sec,
            step_mode = EXCLUDED.step_mode,
            scan_mode = EXCLUDED.scan_mode,
            archiving_enabled = EXCLUDED.archiving_enabled,
            compression_enabled = EXCLUDED.compression_enabled,
            typical_value = EXCLUDED.typical_value,
            location1 = EXCLUDED.location1,
            location2 = EXCLUDED.location2,
            location3 = EXCLUDED.location3,
            location4 = EXCLUDED.location4,
            location5 = EXCLUDED.location5,
            instrument_tag = EXCLUDED.instrument_tag,
            exdesc = EXCLUDED.exdesc,
            updated_at = CURRENT_TIMESTAMP;
        """,
        tag_rows,
        page_size=250,
    )

    # Upsert Telemetry Latest
    execute_values(
        cur,
        """
        INSERT INTO telemetry_latest (tag_id, event_time_utc, value, quality_code, updated_at)
        VALUES %s
        ON CONFLICT (tag_id) DO NOTHING;
        """,
        latest_rows,
        template="(%s, %s, %s, %s, CURRENT_TIMESTAMP)",
        page_size=500,
    )

    # Garantir que SIM_SYNTHETIC existe e está habilitado por padrão
    cur.execute(
        """
        INSERT INTO acquisition_endpoints (
            endpoint_id, name, protocol, host_url, data_server, auth_type,
            username, password_secret, poll_interval_ms, batch_size, verify_ssl,
            enabled, last_status, last_message
        ) VALUES (
            'SIM_SYNTHETIC',
            'Simulador Estocástico Multi-Planta (Catálogo PI)',
            'SYNTHETIC_SIM',
            'internal://synthetic-engine',
            'SIM_ENGINE_V2',
            'NONE',
            '',
            '',
            1000,
            250,
            false,
            true,
            'ONLINE',
            'Gerando sinais analógicos e digitais realistas localmente para todas as plantas do catálogo PI.'
        )
        ON CONFLICT (endpoint_id) DO NOTHING;
        """
    )

    conn.commit()
    cur.close()
    logger.info("Catálogo PI System semeado com sucesso: %d pontos ativos simulados localmente (Eólica removida).", len(tag_rows))
