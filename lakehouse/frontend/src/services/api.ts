import axios from 'axios';
import {
  AcquisitionEndpoint,
  AddressCatalogEntry,
  AggregationMode,
  AppUserRow,
  AssetTreeRow,
  AuthUser,
  CtgHostSession,
  EndpointProtocol,
  FinOpsSummary,
  MedallionModel,
  MedallionRule,
  MedallionSummary,
  MLOpsOverview,
  PiConnectionTestResult,
  PipelineAnalysis,
  PointHealthDetail,
  SqlPreviewResult,
  TagCatalogItem,
  TelemetryPoint,
  UserRole,
} from '../types/industrial';

export const API_BASE_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';
export const IS_CTG_HOSTED_BUILD =
  import.meta.env.VITE_HOST_MODE === 'ctg' ||
  API_BASE_URL === '/lakehouse-api' ||
  (typeof window !== 'undefined' && /^\/lakehouse(?:-[a-z]+)?\.html$/i.test(window.location.pathname));

const TOKEN_STORAGE_KEY = 'lakehouse_auth_token';
const SAFE_IMAGE_DATA_URL = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null) {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 10000,
  withCredentials: true,
});

apiClient.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const reqUrl = String(error?.config?.url || '');
    if (status === 401 && !reqUrl.includes('/api/auth/login')) {
      setStoredToken(null);
      window.dispatchEvent(new CustomEvent('lakehouse:unauthorized'));
    }
    return Promise.reject(error);
  }
);

export interface AuthConfig {
  auth_mode: 'LOCAL' | 'HYBRID' | 'SSO';
  local_enabled: boolean;
  sso_enabled: boolean;
  sso_login_url: string | null;
}

export async function fetchAuthConfig(): Promise<AuthConfig> {
  const { data } = await apiClient.get<AuthConfig>('/api/auth/config');
  return data;
}

export async function login(username: string, password: string): Promise<{ user: AuthUser; token: string }> {
  const { data } = await apiClient.post<{ user: AuthUser; token: string }>('/api/auth/login', {
    username,
    password,
  });
  setStoredToken(data.token);
  return data;
}

export async function logout(): Promise<void> {
  try {
    await apiClient.post('/api/auth/logout');
  } finally {
    setStoredToken(null);
  }
}

export async function fetchMe(): Promise<AuthUser> {
  const { data } = await apiClient.get<{ user: AuthUser }>('/api/auth/me');
  return data.user;
}

/** Consulta a sessão SSO da aplicação hospedeira ctg_confiabilidade (quando embarcado). */
export async function fetchCtgHostSession(): Promise<CtgHostSession | null> {
  if (!IS_CTG_HOSTED_BUILD) return null;
  try {
    const resp = await fetch('/api/auth/session', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { authenticated?: boolean; user?: CtgHostSession };
    if (!data.authenticated || !data.user) return null;
    return data.user;
  } catch {
    return null;
  }
}

/** Carrega a foto do usuário da sessão ctg_confiabilidade (opcional). */
export async function fetchCtgUserPhoto(photoUrl: string | null): Promise<string | null> {
  if (!photoUrl || !/^\/api\//.test(photoUrl)) return null;
  try {
    const resp = await fetch(photoUrl, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { dataUrl?: string };
    if (typeof data?.dataUrl === 'string' && SAFE_IMAGE_DATA_URL.test(data.dataUrl)) {
      return data.dataUrl;
    }
    return null;
  } catch {
    return null;
  }
}

/** Encerra a sessão SSO na aplicação hospedeira ctg_confiabilidade. */
export async function logoutCtgHostSession(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: '{}',
    });
  } finally {
    setStoredToken(null);
    window.location.replace('/login.html');
  }
}

export async function fetchUsers(): Promise<AppUserRow[]> {
  const { data } = await apiClient.get<AppUserRow[]>('/api/auth/users');
  return data;
}

export async function createUser(payload: {
  username: string;
  full_name: string;
  role: UserRole;
  password: string;
}): Promise<AppUserRow> {
  const { data } = await apiClient.post<AppUserRow>('/api/auth/users', payload);
  return data;
}

export async function updateUserAccess(
  userId: number,
  payload: { active?: boolean; role?: UserRole }
): Promise<AppUserRow> {
  const { data } = await apiClient.patch<AppUserRow>(`/api/auth/users/${userId}`, payload);
  return data;
}

export async function fetchAssetTree(): Promise<AssetTreeRow[]> {
  const { data } = await apiClient.get<AssetTreeRow[]>('/api/assets/tree');
  return data;
}

export type CreateTargetLevel =
  | 'ROOT'
  | 'ABOVE_ROOT'
  | 'ENTERPRISE'
  | 'PLANT'
  | 'UNIT'
  | 'EQUIPMENT';

export async function createEnterprise(payload: {
  enterprise_id: string;
  name: string;
  parent_enterprise_id?: string | null;
  target_level?: CreateTargetLevel;
  target_id?: string;
  wrap_existing_roots?: boolean;
}) {
  const { data } = await apiClient.post('/api/assets/enterprises', payload);
  return data;
}

export async function createPlant(payload: {
  plant_id: string;
  enterprise_id?: string;
  target_level?: CreateTargetLevel;
  target_id?: string;
  name: string;
  location?: string;
}) {
  const { data } = await apiClient.post('/api/assets/plants', payload);
  return data;
}

export async function createUnit(payload: {
  unit_id: string;
  plant_id?: string;
  target_level?: CreateTargetLevel;
  target_id?: string;
  name: string;
  nominal_power_mw?: number;
}) {
  const { data } = await apiClient.post('/api/assets/units', payload);
  return data;
}

export async function createEquipment(payload: {
  equipment_id: string;
  unit_id?: string;
  target_level?: CreateTargetLevel;
  target_id?: string;
  name: string;
  equipment_type: 'GENERATOR' | 'TURBINE' | 'PANEL' | 'TRANSFORMER' | 'BEARING' | 'OTHER';
  parent_equipment_id?: string | null;
}) {
  const { data } = await apiClient.post('/api/assets/equipments', payload);
  return data;
}

export async function fetchTags(equipmentId?: string): Promise<TagCatalogItem[]> {
  const { data } = await apiClient.get<TagCatalogItem[]>('/api/tags', {
    params: equipmentId ? { equipment_id: equipmentId } : undefined,
  });
  return data;
}

export async function createTag(payload: {
  tag_id: string;
  equipment_id?: string;
  target_level?: CreateTargetLevel;
  target_id?: string;
  source_system: 'PI_AFSDK' | 'OPC_CLASSIC' | 'MODBUS_TCP' | 'MODBUS_RTU' | 'MDM' | 'PI_WEB_API';
  source_node_id: string;
  description: string;
  tag_type: 'ANALOG' | 'DIGITAL';
  engineering_unit: string;
  sampling_interval_ms: number;
  deadband_value: number;
  aggregation_mode?: AggregationMode;
  lower_limit?: number | '';
  upper_limit?: number | '';
  alarm_low?: number | '';
  alarm_high?: number | '';
  digital_zero_label?: string;
  digital_one_label?: string;
  enabled?: boolean;
}): Promise<TagCatalogItem> {
  const { data } = await apiClient.post<TagCatalogItem>('/api/tags', payload);
  return data;
}

export async function updateTagConfig(
  tagId: string,
  payload: Partial<TagCatalogItem>
): Promise<TagCatalogItem> {
  const { data } = await apiClient.put<TagCatalogItem>(`/api/tags/${encodeURIComponent(tagId)}`, payload);
  return data;
}

export async function fetchTelemetryHistory(
  tagId: string,
  limit = 100
): Promise<TelemetryPoint[]> {
  const { data } = await apiClient.get<TelemetryPoint[]>('/api/telemetry/history', {
    params: { tag_id: tagId, limit },
  });
  return data;
}

export async function fetchPointHealthDetail(tagId: string): Promise<PointHealthDetail> {
  const { data } = await apiClient.get<PointHealthDetail>('/api/telemetry/point-health', {
    params: { tag_id: tagId },
  });
  return data;
}

export async function fetchTelemetryExport(params: {
  tagIds: string[];
  start?: string;
  end?: string;
  limit?: number;
}): Promise<(TelemetryPoint & { tag_id: string })[]> {
  const { data } = await apiClient.get<(TelemetryPoint & { tag_id: string })[]>(
    '/api/telemetry/export',
    {
      timeout: 30000,
      params: {
        tag_ids: params.tagIds.join(','),
        start: params.start || undefined,
        end: params.end || undefined,
        limit: params.limit ?? 20000,
      },
    }
  );
  return data;
}

export function createTelemetryStream(onMessage: (rows: unknown[]) => void): EventSource {
  const token = getStoredToken() || '';
  // Em produção atrás do Nginx (same-origin), o cookie HttpOnly já autentica o SSE;
  // em dev cross-origin (5173 -> 4000), envia ?token= como fallback.
  const isSameOrigin = API_BASE_URL === '' || API_BASE_URL.startsWith('/');
  const streamUrl = isSameOrigin
    ? `${API_BASE_URL}/api/telemetry/stream`
    : `${API_BASE_URL}/api/telemetry/stream?token=${encodeURIComponent(token)}`;
  const source = new EventSource(streamUrl, { withCredentials: true });
  source.onmessage = (event) => {
    try {
      const parsed = JSON.parse(event.data);
      if (Array.isArray(parsed)) {
        onMessage(parsed);
      }
    } catch {
      // Ignora payloads malformados
    }
  };
  return source;
}

export type MacroNodeLevel = 'ENTERPRISE' | 'PLANT' | 'UNIT' | 'EQUIPMENT';

export async function updateMacroNode(payload: {
  level: MacroNodeLevel;
  id: string;
  name: string;
  location?: string | null;
  nominal_power_mw?: number;
  equipment_type?: string;
}): Promise<void> {
  await apiClient.put('/api/assets/node', payload);
}

export async function moveMacroNode(payload: {
  source_level: 'PLANT' | 'UNIT' | 'EQUIPMENT';
  source_id: string;
  target_level: MacroNodeLevel;
  target_id: string;
}): Promise<void> {
  await apiClient.patch('/api/assets/node/move', payload);
}

export async function deleteMacroNode(level: MacroNodeLevel, id: string): Promise<void> {
  await apiClient.delete(`/api/assets/node/${encodeURIComponent(level)}/${encodeURIComponent(id)}`);
}

export async function moveTagToNode(
  tagId: string,
  target_level: MacroNodeLevel,
  target_id: string
): Promise<void> {
  await apiClient.patch(`/api/tags/${encodeURIComponent(tagId)}/move`, {
    target_level,
    target_id,
  });
}

export async function deleteTagById(tagId: string): Promise<void> {
  await apiClient.delete(`/api/tags/${encodeURIComponent(tagId)}`);
}

// --- Lakehouse & Catálogo de Endereços (SUPERADMIN) ---

export async function fetchEndpoints(): Promise<AcquisitionEndpoint[]> {
  const { data } = await apiClient.get<AcquisitionEndpoint[]>('/api/lakehouse/endpoints');
  return data;
}

export async function createEndpoint(payload: {
  endpoint_id: string;
  name: string;
  protocol: EndpointProtocol;
  host: string;
  port?: number | null;
  unit_id?: number | null;
  polling_default_ms?: number;
  enabled?: boolean;
  notes?: string | null;
}): Promise<AcquisitionEndpoint> {
  const { data } = await apiClient.post<AcquisitionEndpoint>('/api/lakehouse/endpoints', payload);
  return data;
}

export async function toggleEndpoint(endpointId: string, enabled: boolean): Promise<AcquisitionEndpoint> {
  const { data } = await apiClient.patch<AcquisitionEndpoint>(
    `/api/lakehouse/endpoints/${encodeURIComponent(endpointId)}/toggle`,
    { enabled }
  );
  return data;
}

export async function deleteEndpoint(endpointId: string): Promise<void> {
  await apiClient.delete(`/api/lakehouse/endpoints/${encodeURIComponent(endpointId)}`);
}

export async function fetchAddressCatalog(): Promise<AddressCatalogEntry[]> {
  const { data } = await apiClient.get<AddressCatalogEntry[]>('/api/lakehouse/address-catalog', {
    timeout: 30000,
  });
  return data;
}

export async function toggleCatalogScope(
  scope: 'TAG' | 'EQUIPMENT' | 'UNIT' | 'PLANT',
  id: string,
  enabled: boolean
): Promise<{ scope: string; id: string; enabled: boolean; updated_tags: number }> {
  const { data } = await apiClient.patch<{
    scope: string;
    id: string;
    enabled: boolean;
    updated_tags: number;
  }>('/api/lakehouse/catalog/toggle-scope', { scope, id, enabled });
  return data;
}

export async function renameCatalogNode(
  scope: 'PLANT' | 'UNIT' | 'EQUIPMENT',
  id: string,
  name: string
): Promise<{ scope: string; id: string; name: string }> {
  const { data } = await apiClient.patch<{ scope: string; id: string; name: string }>(
    '/api/lakehouse/catalog/rename-node',
    { scope, id, name }
  );
  return data;
}

export async function updateCatalogTagInline(
  tagId: string,
  payload: { description?: string; tag_type?: 'ANALOG' | 'DIGITAL'; enabled?: boolean }
): Promise<{ tag_id: string; description: string; tag_type: 'ANALOG' | 'DIGITAL'; enabled: boolean }> {
  const { data } = await apiClient.patch<{
    tag_id: string;
    description: string;
    tag_type: 'ANALOG' | 'DIGITAL';
    enabled: boolean;
  }>(`/api/lakehouse/catalog/tag/${encodeURIComponent(tagId)}`, payload);
  return data;
}

export async function fetchMedallionSummary(): Promise<MedallionSummary> {
  const { data } = await apiClient.get<MedallionSummary>('/api/lakehouse/medallion-summary', {
    timeout: 30000,
  });
  return data;
}

export async function fetchPipelineAnalysis(): Promise<PipelineAnalysis> {
  const { data } = await apiClient.get<PipelineAnalysis>('/api/lakehouse/pipeline-analysis', {
    timeout: 30000,
  });
  return data;
}

export async function triggerMedallionMaterialization(partitionDate: string): Promise<{
  ok: boolean;
  run_id: string;
  status: string;
  partition: string;
}> {
  const { data } = await apiClient.post('/api/lakehouse/materialize', {
    partition_date: partitionDate,
  });
  return data;
}

export async function fetchMedallionRules(): Promise<MedallionRule[]> {
  const { data } = await apiClient.get<MedallionRule[]>('/api/lakehouse/rules');
  return data;
}

export async function createMedallionRule(
  payload: Omit<MedallionRule, 'rule_id' | 'updated_at'>
): Promise<MedallionRule> {
  const { data } = await apiClient.post<MedallionRule>('/api/lakehouse/rules', payload);
  return data;
}

export async function updateMedallionRule(
  ruleId: number,
  payload: Partial<Omit<MedallionRule, 'rule_id' | 'updated_at'>>
): Promise<MedallionRule> {
  const { data } = await apiClient.put<MedallionRule>(`/api/lakehouse/rules/${ruleId}`, payload);
  return data;
}

export async function deleteMedallionRule(ruleId: number): Promise<void> {
  await apiClient.delete(`/api/lakehouse/rules/${ruleId}`);
}

export async function previewDuckSql(sql: string): Promise<SqlPreviewResult> {
  const { data } = await apiClient.post<SqlPreviewResult>(
    '/api/lakehouse/sql/preview',
    { sql },
    { timeout: 30000 }
  );
  return data;
}

export async function fetchMedallionModels(): Promise<MedallionModel[]> {
  const { data } = await apiClient.get<MedallionModel[]>('/api/lakehouse/models');
  return data;
}

export async function saveMedallionModel(payload: {
  model_name: string;
  layer: 'SILVER' | 'GOLD';
  materialization: 'VIEW' | 'TABLE';
  description?: string | null;
  sql_query: string;
}): Promise<MedallionModel> {
  const { data } = await apiClient.post<MedallionModel>('/api/lakehouse/models', payload);
  return data;
}

export async function materializeMedallionModel(modelId: number): Promise<MedallionModel> {
  const { data } = await apiClient.post<MedallionModel>(
    `/api/lakehouse/models/${modelId}/materialize`,
    undefined,
    { timeout: 30000 }
  );
  return data;
}

export async function deleteMedallionModel(modelId: number): Promise<void> {
  await apiClient.delete(`/api/lakehouse/models/${modelId}`);
}

export async function toggleMedallionModelPipeline(
  modelId: number,
  active: boolean
): Promise<MedallionModel> {
  const { data } = await apiClient.post<MedallionModel>(
    `/api/lakehouse/models/${modelId}/toggle-pipeline`,
    { active }
  );
  return data;
}

export async function fetchFinOpsSummary(): Promise<FinOpsSummary> {
  const { data } = await apiClient.get<FinOpsSummary>('/api/lakehouse/finops');
  return data;
}

export async function applyFinOpsTierPolicy(payload: {
  finops_tier: string;
  enabled: boolean;
  sampling_interval_ms?: number;
}): Promise<{ finops_tier: string; enabled: boolean; updated_tags: number }> {
  const { data } = await apiClient.post<{ finops_tier: string; enabled: boolean; updated_tags: number }>(
    '/api/lakehouse/finops/apply-tier',
    payload
  );
  return data;
}

export interface FinOpsTierConfig {
  tier_code: string;
  label: string;
  description: string | null;
  default_ingestion_policy: string;
  default_sampling_ms: number;
  default_enabled: boolean;
  tag_count?: number;
}

export async function fetchFinOpsTiers(): Promise<FinOpsTierConfig[]> {
  const { data } = await apiClient.get<FinOpsTierConfig[]>('/api/tags/finops-tiers');
  return data;
}

export async function upsertFinOpsTier(payload: {
  tier_code: string;
  label: string;
  description?: string | null;
  default_ingestion_policy: string;
  default_sampling_ms: number;
  default_enabled: boolean;
  apply_to_existing_tags?: boolean;
}): Promise<FinOpsTierConfig> {
  const { data } = await apiClient.post<FinOpsTierConfig>('/api/lakehouse/finops/tiers', payload);
  return data;
}

export async function deleteFinOpsTier(
  tierCode: string,
  reassignTo?: string
): Promise<{ deleted: boolean; reassigned_tags: number }> {
  const { data } = await apiClient.delete<{ deleted: boolean; reassigned_tags: number }>(
    `/api/lakehouse/finops/tiers/${encodeURIComponent(tierCode)}`,
    { params: reassignTo ? { reassign_to: reassignTo } : undefined }
  );
  return data;
}

export async function testPiWebApiConnection(url?: string): Promise<PiConnectionTestResult> {
  const { data } = await apiClient.post<PiConnectionTestResult>('/api/lakehouse/pi/test-connection', {
    url,
  });
  return data;
}

export async function fetchMLOpsOverview(): Promise<MLOpsOverview> {
  const { data } = await apiClient.get<MLOpsOverview>('/api/lakehouse/mlops/overview');
  return data;
}

export async function updateMLModelStage(
  modelId: number,
  stage: 'STAGING' | 'PRODUCTION' | 'ARCHIVED'
): Promise<void> {
  await apiClient.patch(`/api/lakehouse/mlops/models/${modelId}/stage`, { stage });
}

export async function runMLBaselineEvaluation(): Promise<{
  run_id: string;
  rows_evaluated: number;
  anomalies_detected: number;
  data_drift_psi: number;
}> {
  const { data } = await apiClient.post('/api/lakehouse/mlops/run-baseline');
  return data;
}

export interface CatalogXlsxImportSummary {
  dry_run: boolean;
  enterprises_upserted: number;
  plants_upserted: number;
  units_upserted: number;
  equipments_upserted: number;
  tags_upserted: number;
  warnings: string[];
  errors: string[];
}

export async function exportCatalogXlsx(): Promise<Blob> {
  const { data } = await apiClient.get<Blob>('/api/lakehouse/catalog/export-xlsx', {
    responseType: 'blob',
    timeout: 30000,
  });
  return data;
}

export async function importCatalogXlsx(
  fileBase64: string,
  dryRun = false
): Promise<CatalogXlsxImportSummary> {
  const { data } = await apiClient.post<CatalogXlsxImportSummary>(
    '/api/lakehouse/catalog/import-xlsx',
    { file_base64: fileBase64, dry_run: dryRun },
    { timeout: 60000 }
  );
  return data;
}
