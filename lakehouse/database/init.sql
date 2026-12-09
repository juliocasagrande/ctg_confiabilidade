-- Extensões necessárias
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. HIERARQUIA DE ATIVOS (MODELO ISA-95)
CREATE TABLE IF NOT EXISTS enterprise (
    enterprise_id VARCHAR(50) PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    parent_enterprise_id VARCHAR(50) REFERENCES enterprise(enterprise_id),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS plant (
    plant_id VARCHAR(50) PRIMARY KEY,
    enterprise_id VARCHAR(50) REFERENCES enterprise(enterprise_id),
    name VARCHAR(100) NOT NULL,
    location VARCHAR(100),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS generation_unit (
    unit_id VARCHAR(50) PRIMARY KEY,
    plant_id VARCHAR(50) REFERENCES plant(plant_id),
    name VARCHAR(100) NOT NULL,
    nominal_power_mw NUMERIC(10, 2),
    status VARCHAR(30) DEFAULT 'OPERATIONAL'
);

CREATE TABLE IF NOT EXISTS equipment (
    equipment_id VARCHAR(50) PRIMARY KEY,
    unit_id VARCHAR(50) REFERENCES generation_unit(unit_id),
    name VARCHAR(100) NOT NULL,
    equipment_type VARCHAR(50) NOT NULL, -- Ex: 'TURBINE', 'GENERATOR', 'TRANSFORMER', 'WIND_TURBINE', 'SUBSTATION', 'SPILLWAY', 'HYDRO_STATION', 'IT_SERVER', 'NETWORK_LINK'
    parent_equipment_id VARCHAR(50) REFERENCES equipment(equipment_id)
);

-- 2. CATÁLOGO OPERACIONAL DE TAGS, METADADOS PI SYSTEM E POLÍTICAS FINOPS
CREATE TABLE IF NOT EXISTS tag_catalog (
    tag_id VARCHAR(100) PRIMARY KEY,
    equipment_id VARCHAR(50) REFERENCES equipment(equipment_id) ON DELETE CASCADE,
    source_system VARCHAR(50) NOT NULL, -- Ex: 'PI_WEB_API', 'PI_RDBMS', 'PI_PE_CALC', 'OPC_CLASSIC', 'SYNTHETIC_SIM'
    source_node_id VARCHAR(255) NOT NULL,
    description TEXT,
    tag_type VARCHAR(20) NOT NULL CHECK (tag_type IN ('ANALOG', 'DIGITAL')),
    engineering_unit VARCHAR(30), -- Ex: '°C', 'bar', 'RPM', 'MW', 'BOOL'
    enabled BOOLEAN DEFAULT true,

    -- Calibração e Parâmetros Operacionais
    sampling_interval_ms INTEGER NOT NULL DEFAULT 1000,
    publishing_interval_ms INTEGER NOT NULL DEFAULT 1000,
    deadband_value NUMERIC(18, 4) DEFAULT 0.0000,
    aggregation_mode VARCHAR(20) NOT NULL DEFAULT 'AVG',

    -- Limites Operacionais (Para Sinais Analógicos)
    lower_limit NUMERIC(15, 4),
    upper_limit NUMERIC(15, 4),
    alarm_low NUMERIC(15, 4),
    alarm_high NUMERIC(15, 4),

    -- Configurações para Sinais Digitais
    digital_zero_label VARCHAR(50) DEFAULT 'DESLIGADO/ABERTO',
    digital_one_label VARCHAR(50) DEFAULT 'LIGADO/FECHADO',

    -- Metadados PI System & FinOps
    finops_tier VARCHAR(30) NOT NULL DEFAULT 'TIER_2_OPERATIONAL',
    ingestion_policy VARCHAR(30) NOT NULL DEFAULT 'POLL_OPERATIONAL',
    pi_pointsource VARCHAR(50),
    pi_pointtype VARCHAR(20),
    pi_compdev NUMERIC(15, 6),
    pi_excdev NUMERIC(15, 6),
    pi_excmax_sec INTEGER,
    pi_compressing BOOLEAN DEFAULT true,
    pi_archiving BOOLEAN DEFAULT true,
    pi_scan BOOLEAN DEFAULT true,
    estimated_monthly_events BIGINT DEFAULT 0,
    exclusion_reason TEXT,

    -- Auditoria e Controle de Versão
    config_version INTEGER DEFAULT 1,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_tag_catalog_equipment ON tag_catalog(equipment_id);
CREATE INDEX IF NOT EXISTS idx_tag_catalog_finops_tier ON tag_catalog(finops_tier, enabled);
ALTER TABLE tag_catalog ALTER COLUMN deadband_value TYPE NUMERIC(18, 4);

-- Tabela de Auditoria de Alterações em Tags
CREATE TABLE IF NOT EXISTS tag_config_audit (
    audit_id SERIAL PRIMARY KEY,
    tag_id VARCHAR(100) NOT NULL,
    previous_config JSONB NOT NULL,
    new_config JSONB NOT NULL,
    changed_by VARCHAR(50) DEFAULT 'WEB_USER',
    changed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. BUFFER DE ÚLTIMO VALOR CONHECIDO (SUPERVISÃO NEAR-REAL-TIME)
CREATE TABLE IF NOT EXISTS telemetry_latest (
    tag_id VARCHAR(100) PRIMARY KEY REFERENCES tag_catalog(tag_id) ON DELETE CASCADE,
    event_time_utc TIMESTAMP WITH TIME ZONE NOT NULL,
    value NUMERIC(18, 6) NOT NULL,
    quality_code INTEGER NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 4. REFERÊNCIA DE OBJETOS BINÁRIOS PESADOS (FINOPS: BINÁRIOS NO MINIO, URIS NO POSTGRES)
CREATE TABLE IF NOT EXISTS asset_media_references (
    media_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    equipment_id VARCHAR(50) REFERENCES equipment(equipment_id) ON DELETE CASCADE,
    media_type VARCHAR(50) NOT NULL, -- Ex: 'THERMAL_IMAGE', 'INSPECTION_PHOTO', 'VIBRATION_SPECTRUM'
    minio_uri TEXT NOT NULL, -- Ex: 's3://raw-binaries/JUPIA/UG09/thermal_20261112.png'
    captured_at TIMESTAMP WITH TIME ZONE NOT NULL,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. CONTROLE DE ACESSO E USUÁRIOS DO SUPERVISÓRIO (ADMIN E VISUALIZADOR)
CREATE TABLE IF NOT EXISTS app_users (
    user_id SERIAL PRIMARY KEY,
    username VARCHAR(50) UNIQUE NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('SUPERADMIN', 'ADMIN', 'VIEWER')),
    password_hash TEXT NOT NULL,
    active BOOLEAN DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 6. FINOPS: POLÍTICAS DE CICLO DE VIDA, RETENÇÃO E COMPACTAÇÃO POR CAMADA
CREATE TABLE IF NOT EXISTS finops_lifecycle_policies (
    layer VARCHAR(20) PRIMARY KEY CHECK (layer IN ('BRONZE', 'SILVER', 'GOLD', 'ML_FEATURES', 'ML_ARTIFACTS')),
    retention_days INTEGER NOT NULL,
    compaction_enabled BOOLEAN DEFAULT true,
    target_file_size_mb INTEGER DEFAULT 128,
    storage_class VARCHAR(30) DEFAULT 'STANDARD_ZSTD',
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 7. MLOPS: FEATURE STORE, MODEL REGISTRY, TRAINING RUNS & INFERENCE ALERTS
CREATE TABLE IF NOT EXISTS ml_feature_definitions (
    feature_group VARCHAR(80) PRIMARY KEY,
    description TEXT NOT NULL,
    source_layer VARCHAR(20) NOT NULL DEFAULT 'SILVER',
    window_granularity VARCHAR(20) NOT NULL DEFAULT '15m',
    target_scope VARCHAR(50) NOT NULL DEFAULT 'ALL', -- Ex: 'HYDRO_UG', 'WIND_AEG', 'HYDROLOGY_BASIN'
    features_spec JSONB NOT NULL DEFAULT '[]'::jsonb,
    enabled BOOLEAN DEFAULT true,
    last_materialized_at TIMESTAMP WITH TIME ZONE,
    last_output_uri TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ml_model_registry (
    model_id SERIAL PRIMARY KEY,
    model_name VARCHAR(80) NOT NULL,
    model_version VARCHAR(30) NOT NULL,
    use_case VARCHAR(40) NOT NULL CHECK (use_case IN ('ANOMALY_DETECTION', 'POWER_FORECAST', 'HYDRO_INFLOW', 'DRIFT_MONITOR')),
    algorithm VARCHAR(60) NOT NULL,
    feature_group VARCHAR(80) REFERENCES ml_feature_definitions(feature_group) ON DELETE SET NULL,
    stage VARCHAR(20) NOT NULL DEFAULT 'STAGING' CHECK (stage IN ('STAGING', 'PRODUCTION', 'ARCHIVED')),
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    hyperparams JSONB NOT NULL DEFAULT '{}'::jsonb,
    artifact_uri TEXT,
    training_dataset_uri TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    promoted_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (model_name, model_version)
);

CREATE TABLE IF NOT EXISTS ml_training_runs (
    run_id VARCHAR(64) PRIMARY KEY,
    model_name VARCHAR(80) NOT NULL,
    model_version VARCHAR(30) NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED')),
    rows_trained BIGINT DEFAULT 0,
    duration_sec NUMERIC(10, 2) DEFAULT 0,
    estimated_compute_cost_usd NUMERIC(10, 4) DEFAULT 0,
    data_drift_psi NUMERIC(8, 4) DEFAULT 0,
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMP WITH TIME ZONE
);

CREATE TABLE IF NOT EXISTS ml_inference_predictions (
    prediction_id SERIAL PRIMARY KEY,
    model_name VARCHAR(80) NOT NULL,
    model_version VARCHAR(30) NOT NULL,
    entity_id VARCHAR(120) NOT NULL,
    event_time_utc TIMESTAMP WITH TIME ZONE NOT NULL,
    predicted_value NUMERIC(18, 6),
    actual_value NUMERIC(18, 6),
    anomaly_score NUMERIC(10, 4) NOT NULL DEFAULT 0,
    is_anomaly BOOLEAN DEFAULT false,
    drift_score NUMERIC(10, 4) DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (model_name, model_version, entity_id, event_time_utc)
);

CREATE INDEX IF NOT EXISTS idx_ml_predictions_time ON ml_inference_predictions(event_time_utc DESC);
CREATE INDEX IF NOT EXISTS idx_ml_predictions_anomaly ON ml_inference_predictions(is_anomaly, event_time_utc DESC);
