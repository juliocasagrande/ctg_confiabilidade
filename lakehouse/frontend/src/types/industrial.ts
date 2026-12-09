export type UserRole = 'SUPERADMIN' | 'ADMIN' | 'VIEWER';

export type SupervisoryTab =
  | 'SUPERVISION'
  | 'POINT_HEALTH'
  | 'STATIC_ANALYSIS'
  | 'LAKEHOUSE'
  | 'API_READ'
  | 'USERS';

export type AggregationMode = 'AVG' | 'MAX' | 'MIN' | 'SUM' | 'STDDEV' | 'LAST' | 'RAW';

export interface CtgPermissionRow {
  application: string;
  module: string;
  moduleId?: number;
  plantId: number | string;
  permission: string;
}

export interface CtgHostSession {
  id: string;
  name: string;
  email: string;
  photoUrl: string | null;
  admin: boolean;
  access?: {
    admin: boolean;
    permissions: CtgPermissionRow[];
  };
}

export interface AuthUser {
  user_id: number;
  username: string;
  full_name: string;
  role: UserRole;
  email?: string;
  auth_provider?: 'LOCAL' | 'SSO' | 'CTG_SSO';
  managed_externally?: boolean;
  ctg_admin?: boolean;
  permissions?: string[];
  allowed_plant_ids?: number[] | null;
}

export interface AppUserRow extends AuthUser {
  active: boolean;
  created_at: string;
}

export interface AssetTreeRow {
  enterprise_id: string;
  enterprise_name: string;
  parent_enterprise_id?: string | null;
  plant_id: string | null;
  plant_name: string | null;
  location: string | null;
  unit_id: string | null;
  unit_name: string | null;
  nominal_power_mw: number | string | null;
  unit_status: string | null;
  equipment_id: string | null;
  equipment_name: string | null;
  equipment_type: string | null;
  parent_equipment_id: string | null;
}

export type TreeNodeSelection =
  | { kind: 'ALL' }
  | { kind: 'ENTERPRISE'; id: string; label: string }
  | { kind: 'PLANT'; id: string; label: string }
  | { kind: 'UNIT'; id: string; label: string }
  | { kind: 'EQUIPMENT'; id: string; label: string }
  | { kind: 'TAG'; id: string; equipmentId: string; label: string };

export interface TagCatalogItem {
  tag_id: string;
  equipment_id: string;
  source_system: string;
  source_node_id: string;
  description: string;
  tag_type: 'ANALOG' | 'DIGITAL';
  engineering_unit: string;
  sampling_interval_ms: number;
  publishing_interval_ms: number;
  deadband_value: number | string;
  aggregation_mode?: AggregationMode;
  lower_limit: number | string | null;
  upper_limit: number | string | null;
  alarm_low: number | string | null;
  alarm_high: number | string | null;
  digital_zero_label: string;
  digital_one_label: string;
  state_mapping?: Record<string, string> | null;
  enabled: boolean;
  config_version: number;
  updated_at: string;
  latest_value: number | string | null;
  latest_timestamp: string | null;
  quality_code: number | null;
  finops_tier?: string;
  ingestion_policy?: string;
  pi_pointsource?: string | null;
  pi_scan?: boolean;
  pi_archiving?: boolean;
  pi_compressing?: boolean;
  pi_excmax_sec?: number | null;
  estimated_monthly_events?: number | string;
  exclusion_reason?: string | null;
}

export interface TelemetryPoint {
  event_time_utc: string;
  value: number | null;
  quality_code?: number;
}

export interface PointHealthIncident {
  timestamp: string;
  status: 'GOOD' | 'BAD' | 'STALE' | 'NOT_GOOD' | 'CONFIG';
  quality_code: number;
  value: number | null;
  title: string;
  detail: string;
  duration_label?: string;
}

export interface PointHealthDetail {
  tag_id: string;
  description: string;
  source_system: string;
  source_node_id: string;
  tag_type: 'ANALOG' | 'DIGITAL';
  engineering_unit: string;
  aggregation_mode: AggregationMode;
  plant_id: string;
  plant_name: string;
  unit_id: string;
  unit_name: string;
  equipment_id: string;
  equipment_name: string;
  equipment_path?: string;
  parent_equipment_id?: string | null;
  enabled: boolean;
  pi_scan: boolean;
  pi_archiving: boolean;
  pi_pointsource: string | null;
  pi_excmax_sec: number | null;
  sampling_interval_ms: number;
  exclusion_reason: string | null;
  health_status: 'GOOD' | 'BAD' | 'STALE' | 'NOT_GOOD';
  is_defective: boolean;
  quality_code: number;
  quality_label: string;
  latest_value: number | null;
  latest_timestamp: string | null;
  last_good_value: number | null;
  last_good_timestamp: string | null;
  stopped_working_at: string | null;
  downtime_minutes: number;
  availability_24h_pct: number;
  diagnostic_summary: string;
  root_cause: string;
  recommended_action: string;
  incidents: PointHealthIncident[];
  series: TelemetryPoint[];
}

export interface LiveTelemetryEvent {
  tag_id: string;
  value: number | string;
  quality_code: number;
  event_time_utc: string;
}

export type EndpointProtocol =
  | 'PI_WEB_API'
  | 'PI_SQL_RDBMS'
  | 'OPC_CLASSIC'
  | 'OPC_UA'
  | 'MODBUS_TCP'
  | 'MODBUS_RTU'
  | 'PI_AFSDK';

export interface FinOpsTierBreakdown {
  finops_tier: string;
  total_tags: number;
  enabled_tags: number;
  disabled_tags: number;
  avg_sampling_ms: number;
  estimated_monthly_events: number;
}

export interface FinOpsPlantBreakdown {
  plant_id: string;
  plant_name: string;
  total_tags: number;
  enabled_tags: number;
  estimated_monthly_events: number;
}

export interface FinOpsLifecyclePolicy {
  layer: string;
  retention_days: number;
  compaction_enabled: boolean;
  target_file_size_mb: number;
  storage_class: string;
}

export interface FinOpsSummary {
  acquisition_mode: string;
  pi_web_api_configured: boolean;
  pi_web_api_url: string | null;
  total_tags: number;
  enabled_tags: number;
  disabled_tags: number;
  estimated_monthly_events: number;
  naive_1hz_monthly_events: number;
  finops_event_reduction_pct: number;
  estimated_monthly_bronze_mb: number;
  naive_1hz_monthly_bronze_mb: number;
  cost_model?: {
    estimated_monthly_usd: number;
    naive_1hz_monthly_usd: number;
    monthly_savings_usd: number;
  };
  lifecycle_policies?: FinOpsLifecyclePolicy[];
  tiers: FinOpsTierBreakdown[];
  by_plant: FinOpsPlantBreakdown[];
}

export interface MLFeatureDefinition {
  feature_group: string;
  description: string;
  source_layer: string;
  window_granularity: string;
  target_scope: string;
  features_spec: string[];
  enabled: boolean;
  last_materialized_at: string | null;
  last_output_uri: string | null;
}

export interface MLModelRegistryItem {
  model_id: number;
  model_name: string;
  model_version: string;
  use_case: string;
  algorithm: string;
  feature_group: string | null;
  stage: 'STAGING' | 'PRODUCTION' | 'ARCHIVED';
  metrics: Record<string, number | string>;
  artifact_uri: string | null;
  promoted_at: string | null;
}

export interface MLTrainingRun {
  run_id: string;
  model_name: string;
  model_version: string;
  status: string;
  rows_trained: number | string;
  duration_sec: number | string;
  estimated_compute_cost_usd: number | string;
  data_drift_psi: number | string;
  started_at: string;
}

export interface MLInferencePrediction {
  prediction_id: number;
  model_name: string;
  model_version: string;
  entity_id: string;
  event_time_utc: string;
  actual_value: number | string | null;
  anomaly_score: number | string;
  is_anomaly: boolean;
  drift_score: number | string;
}

export interface MLOpsOverview {
  feature_groups: MLFeatureDefinition[];
  models: MLModelRegistryItem[];
  training_runs: MLTrainingRun[];
  recent_anomalies: MLInferencePrediction[];
}

export interface PiConnectionTestResult {
  ok: boolean;
  configured: boolean;
  status?: number;
  latency_ms?: number;
  message: string;
}

export interface AcquisitionEndpoint {
  endpoint_id: string;
  name: string;
  protocol: EndpointProtocol;
  host: string;
  port: number | null;
  unit_id: number | null;
  polling_default_ms: number;
  enabled: boolean;
  notes: string | null;
  created_at: string;
}

export interface AddressCatalogEntry {
  tag_id: string;
  description: string;
  source_system: string;
  source_node_id: string;
  tag_type: 'ANALOG' | 'DIGITAL';
  engineering_unit: string;
  sampling_interval_ms: number;
  enabled: boolean;
  config_version: number;
  plant_id: string;
  plant_name: string;
  unit_id: string;
  unit_name: string;
  equipment_id: string;
  equipment_name: string;
  equipment_path?: string;
  parent_equipment_id?: string | null;
  latest_value: number | string | null;
  latest_timestamp: string | null;
  quality_code: number | null;
  is_duplicate_address: boolean;
}

export interface MedallionLayerStats {
  total_rows: number;
  distinct_tags: number;
  min_time: string | null;
  max_time: string | null;
  good_quality_pct: number | null;
}

export interface GoldKpiPreviewRow {
  tag_id: string;
  bucket_hour_utc: string | null;
  sample_count: number;
  avg_value: number;
  min_value: number;
  max_value: number;
  good_quality_pct: number;
}

export interface MedallionSummary {
  dagster_online: boolean;
  bronze: MedallionLayerStats;
  silver: MedallionLayerStats;
  gold: MedallionLayerStats;
  gold_preview: GoldKpiPreviewRow[];
}

export interface MedallionRule {
  rule_id: number;
  layer: 'SILVER' | 'GOLD';
  name: string;
  plant_id: string;
  deduplicate: boolean;
  only_good_quality: boolean;
  min_quality_pct: number | string;
  aggregation_bucket: '15m' | 'hour' | 'day';
  compute_avg: boolean;
  compute_min_max: boolean;
  compute_stddev: boolean;
  enabled: boolean;
  updated_at: string;
}

export interface SqlPreviewResult {
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  duration_ms: number;
}

export interface MedallionModel {
  model_id: number;
  model_name: string;
  layer: 'SILVER' | 'GOLD';
  materialization: 'VIEW' | 'TABLE';
  description: string | null;
  sql_query: string;
  is_pipeline_active: boolean;
  last_run_at: string | null;
  last_run_rows: number | null;
  last_publish_uri: string | null;
  created_at: string;
}

export interface DagsterRunStep {
  step_key: string;
  status: string;
  start_time: string | null;
  end_time: string | null;
  duration_sec: number | null;
}

export interface DagsterRunInfo {
  run_id: string;
  status: string;
  pipeline_name: string;
  partition_date: string | null;
  start_time: string | null;
  end_time: string | null;
  duration_sec: number | null;
  error_summary: string | null;
  steps: DagsterRunStep[];
}

export interface PipelineAnalysis {
  dagster_online: boolean;
  layer_health: {
    bronze: MedallionLayerStats & { lag_minutes: number | null };
    silver: MedallionLayerStats & { lag_minutes: number | null; retention_pct: number | null };
    gold: MedallionLayerStats & { lag_minutes: number | null };
  };
  run_stats: {
    total_runs: number;
    success_count: number;
    failure_count: number;
    running_count: number;
    success_rate_pct: number | null;
    avg_duration_sec: number | null;
  };
  dagster_runs: DagsterRunInfo[];
  rules_summary: Record<string, { active: number; total: number }>;
  active_models: {
    model_id: number;
    model_name: string;
    layer: 'SILVER' | 'GOLD';
    materialization: 'VIEW' | 'TABLE';
    last_run_at: string | null;
    last_run_rows: number | null;
    last_publish_uri: string | null;
  }[];
  endpoints_health: {
    total: number;
    enabled: number;
    disabled: number;
  };
}
