const { listRbacStructure, saveRbacEntity } = require('../repositories/rbacSettingsRepository');
const { getUserAccess, saveUserGrant, saveUserAccount } = require('../repositories/userAccessRepository');
const { listAccessGroups, saveAccessGroup } = require('../repositories/accessGroupRepository');
const { loadAuthorization, can, assertPermission, assertRecord, allowedPlants } = require('../services/authorizationService');
const {
  listActiveUhes,
  listActiveCapacityByPrefix,
  toSlug
} = require('../repositories/uheRepository');
const { getPlantDashboard } = require('../repositories/plantDashboardRepository');
const { listForecast } = require('../repositories/forecastRepository');
const { listRisks } = require('../repositories/riskRepository');
const { getRiskForm, saveRisk } = require('../repositories/riskEditRepository');
const { getUgDashboard } = require('../data/UGData');
const { listUgFilterCatalog, getUgDynamicData } = require('../repositories/UGRepository');
const {
  getExecutiveKpiData,
  listForcedOutageHistory,
  listPlantPerformance,
  listPeriodSummary,
  listExecutiveLastUpdate
} = require('../repositories/performanceRepository');
const {
  listConfiguredUhes,
  listUheCompanies,
  getConfiguredUhePhoto,
  createConfiguredUhe,
  updateConfiguredUhe,
  listConfiguredAreas,
  listAreaUhes,
  createConfiguredArea,
  updateConfiguredArea,
  listConfiguredCompanies,
  createConfiguredCompany,
  updateConfiguredCompany
} = require('../repositories/settingsRepository');
const {
  listConfiguredEmployees,
  listEmployeeCatalogs,
  getConfiguredEmployeePhoto,
  createConfiguredEmployee,
  updateConfiguredEmployee
} = require('../repositories/employeeSettingsRepository');
const {
  listPlannings,
  createPlanning,
  updatePlanning,
  changePlanningState
} = require('../repositories/planningRepository');
const { getPlanningCascade } = require('../repositories/planningCascadeRepository');
const {
  listAssetCatalogs,
  listAssetTreeLevel,
  getConfiguredAsset,
  searchAssetParentOptions,
  createConfiguredAsset,
  updateConfiguredAsset
} = require('../repositories/assetSettingsRepository');

const {
  listAvailability,
  listAvailabilitySchedules,
  listAvailabilityAnalytics
} = require('../repositories/availabilityRepository');
const { listForcedOutages } = require('../repositories/forcedOutagesRepository');
const { getForcedOutageForm, saveForcedOutage } = require('../repositories/forcedOutageEditRepository');
const {
  getFidSimulatorData,
  getFidStochasticData,
  getFidCatalogData,
  getFidSagerEvents,
  listScenarios,
  getScenarioById,
  getScenarioAccess,
  createScenario,
  updateScenario,
  updateScenarioMetadata,
  deleteScenario,
  listShareableUsers,
  getScenarioShares,
  updateScenarioShares,
  revokeScenarioShare,
  parseScenarioPayload,
  commitSimulatedEventsToPlanning
} = require('../repositories/fidSimulatorRepository');
const fidCollabService = require('../services/fidCollabService');
const {
  buildFidEventsWorkbookBuffer,
  buildFidProjectionWorkbookBuffer,
  buildFidCalendarWorkbookBuffer,
  parseFidEventsWorkbookBuffer
} = require('../services/fidExcelService');
const { getIdRefProjectionData } = require('../repositories/idRefProjectionRepository');
const { getSyncStatus, triggerSync, getOnsDataset } = require('../services/onsSyncService');
const { getSqlOnsSyncSummary } = require('../repositories/onsSyncRepository');
const {
  getMppConfiguration,
  saveMppUheConfig,
  resetMppUheConfig,
  saveMppUgFactors,
  previewMppSchedule,
  applyMppScheduleToPlanning
} = require('../repositories/mppSchedulerRepository');

const { getRealtimeStatus, adjustUnitHours, invalidateMppConfigCache } = require('../services/ugRealtimeService');
const { executiveCache, catalogCache } = require('../services/readCache');
const DEFAULT_JSON_BODY_BYTES = 512 * 1024;
const MAX_JSON_BODY_BYTES = 14 * 1024 * 1024;

function getCachedActiveUhes() {
  if (catalogCache && typeof catalogCache.get === 'function') {
    return catalogCache.get('active-uhes', () => listActiveUhes());
  }
  return listActiveUhes();
}

/** Lê um corpo JSON com limite configurável por rota (padrão 512 KB; 14 MB para fotos/Excel/cenários). */
async function readJsonBody(request, maxBytes = DEFAULT_JSON_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const limitLabel = maxBytes >= 1024 * 1024 ? `${Math.round(maxBytes / (1024 * 1024))} MB` : `${Math.round(maxBytes / 1024)} KB`;
      const error = new Error(`O conteúdo enviado ultrapassa o limite de ${limitLabel}.`);
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Objeto JSON obrigatório.');
    return body;
  } catch {
    const error = new Error('O corpo da requisição deve conter um JSON válido.');
    error.statusCode = 400;
    throw error;
  }
}

/** Traduz erros esperados do cadastro para respostas HTTP legíveis. */
function sendSettingsError(response, sendJson, error, entity = 'UHE') {
  if ([2601, 2627].includes(error.number)) {
    sendJson(response, 409, { error: `Já existe um cadastro de ${entity} com esse código ou outra chave exclusiva.` });
    return;
  }
  if (error.number === 547) {
    sendJson(response, 400, { error: 'O cadastro possui uma referência inválida.' });
    return;
  }
  const statusCode = error.statusCode || 500;
  sendJson(response, statusCode, {
    error: statusCode < 500 ? error.message : `Não foi possível salvar a configuração de ${entity}.`
  });
}

/** Atende a listagem, inclusão e edição da configuração de UHEs. */
async function handleSettingsRequest(request, response, url, sendJson) {
  if (/^\/api\/settings\/mpp-config(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem alterar os parâmetros de MPP.' });
      return true;
    }
    try {
      if (url.pathname === '/api/settings/mpp-config' && request.method === 'GET') {
        sendJson(response, 200, await getMppConfiguration());
        return true;
      }
      if (url.pathname === '/api/settings/mpp-config/ugs' && request.method === 'PUT') {
        const body = await readJsonBody(request);
        const saved = await saveMppUgFactors(body.items, request.auth);
        if (typeof invalidateMppConfigCache === 'function') invalidateMppConfigCache();
        sendJson(response, 200, saved);
        return true;
      }
      const uheCfgMatch = url.pathname.match(/^\/api\/settings\/mpp-config\/uhe\/(\d+)$/);
      if (uheCfgMatch) {
        if (request.method === 'PUT') {
          const body = await readJsonBody(request);
          const saved = await saveMppUheConfig(uheCfgMatch[1], body, request.auth);
          if (typeof invalidateMppConfigCache === 'function') invalidateMppConfigCache();
          sendJson(response, 200, saved);
          return true;
        }
        if (request.method === 'DELETE') {
          const saved = await resetMppUheConfig(uheCfgMatch[1]);
          if (typeof invalidateMppConfigCache === 'function') invalidateMppConfigCache();
          sendJson(response, 200, saved);
          return true;
        }
      }
      sendJson(response, 405, { error: 'Método não permitido para parâmetros MPP.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'parâmetros MPP');
      return true;
    }
  }
  if (url.pathname === '/api/settings/ons-sync') {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem gerenciar a sincronização ONS.' });
      return true;
    }
    try {
      if (request.method === 'GET') {
        const status = getSyncStatus();
        const [datasetInfo, sqlSummary] = await Promise.all([
          getOnsDataset().then((ds) => ({
            mes_base: ds.mes_base,
            gerado_utc: ds.gerado_utc,
            conciliacao_resumo: ds.conciliacao_resumo,
            usinas: ds.usinas.length,
            sin_usinas: ds.sin_usinas.length
          })).catch((err) => {
            console.error('Falha ao carregar dataset ONS:', err.message);
            return { error: 'Não foi possível carregar o snapshot ONS local.' };
          }),
          getSqlOnsSyncSummary()
        ]);
        sendJson(response, 200, { status, dataset: datasetInfo, sqlSummary });
        return true;
      }
      if (request.method === 'POST') {
        const body = await readJsonBody(request);
        const status = triggerSync({
          action: body.action || 'atualizar_ons',
          yearStart: body.yearStart || 2020,
          yearEnd: body.yearEnd || new Date().getFullYear(),
          replaceParameters: Boolean(body.replaceParameters)
        });
        sendJson(response, 202, { status });
        return true;
      }
      sendJson(response, 405, { error: 'A sincronização ONS aceita apenas GET e POST.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'sincronização ONS');
      return true;
    }
  }
  if (/^\/api\/settings\/user-access(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) { sendJson(response, 403, { error: 'Somente administradores podem configurar acessos.' }); return true; }
    try {
      const accountMatch = url.pathname.match(/^\/api\/settings\/user-access\/(\d+)\/account$/);
      if (accountMatch) {
        if (!['POST', 'PUT'].includes(request.method)) sendJson(response, 405, { error: 'Método não permitido.' });
        else sendJson(response, request.method === 'POST' ? 201 : 200, {
          item: await saveUserAccount(accountMatch[1], await readJsonBody(request), request.auth.id, request.method === 'POST')
        });
        return true;
      }
      const match = url.pathname.match(/^\/api\/settings\/user-access\/(\d+)(?:\/grants(?:\/(\d+))?)?$/);
      if (!match) { sendJson(response, 404, { error: 'Rota inexistente.' }); return true; }
      const isGrant = url.pathname.includes('/grants');
      if (!isGrant && request.method === 'GET') sendJson(response, 200, await getUserAccess(match[1]));
      else if (isGrant && request.method === (match[2] ? 'PUT' : 'POST')) {
        sendJson(response, match[2] ? 200 : 201, { item: await saveUserGrant(match[1], match[2] || null, await readJsonBody(request), request.auth.id) });
      } else sendJson(response, 405, { error: 'Método não permitido.' });
    } catch (error) { sendSettingsError(response, sendJson, error, 'acesso do usuário'); }
    return true;
  }
  if (/^\/api\/settings\/access-groups(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem configurar grupos de usuários.' });
      return true;
    }
    try {
      const match = url.pathname.match(/^\/api\/settings\/access-groups(?:\/(\d+))?$/);
      if (!match) sendJson(response, 404, { error: 'Rota inexistente.' });
      else if (!match[1] && request.method === 'GET') sendJson(response, 200, await listAccessGroups());
      else if (request.method === (match[1] ? 'PUT' : 'POST')) {
        const item = await saveAccessGroup(match[1] || null, await readJsonBody(request), request.auth.id);
        sendJson(response, match[1] ? 200 : 201, { item });
      } else sendJson(response, 405, { error: 'Método não permitido.' });
    } catch (error) {
      if (error.statusCode === 503) sendJson(response, 503, { error: error.message });
      else sendSettingsError(response, sendJson, error, 'grupo de usuários');
    }
    return true;
  }
  if (/^\/api\/settings\/rbac(?:\/|$)/.test(url.pathname)) {
    if (!request.auth?.admin) {
      sendJson(response, 403, { error: 'Somente administradores podem configurar a estrutura de acesso.' });
      return true;
    }
    try {
      if (url.pathname === '/api/settings/rbac' && request.method === 'GET') {
        sendJson(response, 200, await listRbacStructure());
      } else {
        const match = url.pathname.match(/^\/api\/settings\/rbac\/(applications|modules|permissions|roles)(?:\/(\d+))?$/);
        if (!match) { sendJson(response, 404, { error: 'Cadastro não encontrado.' }); return true; }
        if (request.method !== (match[2] ? 'PUT' : 'POST')) {
          sendJson(response, 405, { error: 'Método não permitido.' }); return true;
        }
        const item = await saveRbacEntity(match[1], match[2] || null, await readJsonBody(request), request.auth.id);
        sendJson(response, match[2] ? 200 : 201, { item });
      }
    } catch (error) { sendSettingsError(response, sendJson, error, 'estrutura RBAC'); }
    return true;
  }
  if (url.pathname === '/api/settings/ativos/catalogos') {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Os catálogos de ativos aceitam apenas consulta GET.' });
        return true;
      }
      sendJson(response, 200, await listAssetCatalogs());
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  if (url.pathname === '/api/settings/ativos/arvore') {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A árvore de ativos aceita apenas consulta GET.' });
        return true;
      }
      const items = await listAssetTreeLevel(url.searchParams.get('uheId'), url.searchParams.get('parentId'));
      sendJson(response, 200, { items, total: items.length });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  if (url.pathname === '/api/settings/ativos/opcoes-pais') {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A busca de pais aceita apenas consulta GET.' });
        return true;
      }
      const items = await searchAssetParentOptions({
        uheId: url.searchParams.get('uheId'),
        search: url.searchParams.get('search'),
        excludeId: url.searchParams.get('excludeId')
      });
      sendJson(response, 200, { items, total: items.length });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  const assetMatch = url.pathname.match(/^\/api\/settings\/ativos(?:\/(\d+))?$/);
  if (assetMatch) {
    try {
      if (request.method === 'GET' && assetMatch[1]) {
        sendJson(response, 200, { item: await getConfiguredAsset(assetMatch[1]) });
        return true;
      }
      if (request.method === 'POST' && !assetMatch[1]) {
        const item = await createConfiguredAsset(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && assetMatch[1]) {
        const item = await updateConfiguredAsset(assetMatch[1], await readJsonBody(request));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de ativos.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'ativo');
      return true;
    }
  }

  const areaMatch = url.pathname.match(/^\/api\/settings\/areas(?:\/(\d+))?$/);
  if (areaMatch) {
    try {
      if (request.method === 'GET' && !areaMatch[1]) {
        const [items, uhes] = await Promise.all([listConfiguredAreas(), listAreaUhes()]);
        sendJson(response, 200, { items, uhes, total: items.length });
        return true;
      }
      if (request.method === 'POST' && !areaMatch[1]) {
        const item = await createConfiguredArea(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && areaMatch[1]) {
        const item = await updateConfiguredArea(areaMatch[1], await readJsonBody(request));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de áreas.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'área');
      return true;
    }
  }

  const companyMatch = url.pathname.match(/^\/api\/settings\/empresas(?:\/(\d+))?$/);
  if (companyMatch) {
    try {
      if (request.method === 'GET' && !companyMatch[1]) {
        const items = await listConfiguredCompanies();
        sendJson(response, 200, { items, total: items.length });
        return true;
      }
      if (request.method === 'POST' && !companyMatch[1]) {
        const item = await createConfiguredCompany(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && companyMatch[1]) {
        const item = await updateConfiguredCompany(companyMatch[1], await readJsonBody(request));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de empresas.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'empresa');
      return true;
    }
  }

  const employeePhotoMatch = url.pathname.match(/^\/api\/settings\/funcionarios\/(\d+)\/photo$/);
  if (employeePhotoMatch) {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A foto aceita apenas consulta GET.' });
        return true;
      }
      sendJson(response, 200, await getConfiguredEmployeePhoto(employeePhotoMatch[1]));
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'funcionário');
      return true;
    }
  }

  const employeeMatch = url.pathname.match(/^\/api\/settings\/funcionarios(?:\/(\d+))?$/);
  if (employeeMatch) {
    try {
      if (request.method === 'GET' && !employeeMatch[1]) {
        const includeInactive = ['1', 'true'].includes(String(url.searchParams.get('includeInactive')).toLowerCase());
        const [items, catalogs] = await Promise.all([
          listConfiguredEmployees(includeInactive),
          listEmployeeCatalogs()
        ]);
        sendJson(response, 200, { items, ...catalogs, total: items.length });
        return true;
      }
      if (request.method === 'POST' && !employeeMatch[1]) {
        const item = await createConfiguredEmployee(await readJsonBody(request, MAX_JSON_BODY_BYTES));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && employeeMatch[1]) {
        const item = await updateConfiguredEmployee(employeeMatch[1], await readJsonBody(request, MAX_JSON_BODY_BYTES));
        sendJson(response, 200, { item });
        return true;
      }
      sendJson(response, 405, { error: 'Método não permitido para configuração de funcionários.' });
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error, 'funcionário');
      return true;
    }
  }

  const photoMatch = url.pathname.match(/^\/api\/settings\/uhes\/(\d+)\/photo$/);
  if (photoMatch) {
    try {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A foto aceita apenas consulta GET.' });
        return true;
      }
      sendJson(response, 200, await getConfiguredUhePhoto(photoMatch[1]));
      return true;
    } catch (error) {
      sendSettingsError(response, sendJson, error);
      return true;
    }
  }

  const uheMatch = url.pathname.match(/^\/api\/settings\/uhes(?:\/(\d+))?$/);
  if (!uheMatch) return false;

  try {
    if (request.method === 'GET' && !uheMatch[1]) {
      const [items, companies] = await Promise.all([listConfiguredUhes(), listUheCompanies()]);
      sendJson(response, 200, { items, companies, total: items.length });
      return true;
    }
    if (request.method === 'POST' && !uheMatch[1]) {
      const item = await createConfiguredUhe(await readJsonBody(request, MAX_JSON_BODY_BYTES));
      if (catalogCache) catalogCache.clear();
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && uheMatch[1]) {
      const item = await updateConfiguredUhe(uheMatch[1], await readJsonBody(request, MAX_JSON_BODY_BYTES));
      if (catalogCache) catalogCache.clear();
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para configuração de UHEs.' });
    return true;
  } catch (error) {
    sendSettingsError(response, sendJson, error);
    return true;
  }
}

/** Valida a data final opcional usada como referência dos indicadores YTD. */
function parseReferenceDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const error = new Error('A data de referência deve usar o formato AAAA-MM-DD.');
    error.statusCode = 400;
    throw error;
  }

  const [year, month, day] = text.split('-').map(Number);
  const parsed = new Date(year, month - 1, day);
  const valid = parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
  const now = new Date();
  const today = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
  if (!valid || text > today) {
    const error = new Error('A data de referência é inválida ou está no futuro.');
    error.statusCode = 400;
    throw error;
  }
  return text;
}

/** Normaliza os filtros aceitos pelo dashboard de unidades geradoras. */
function parseUgFilters(url) {
  const now = new Date();
  const currentMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const period = String(url.searchParams.get('period') || currentMonth).trim();
  if (!/^\d{4}-\d{2}$/.test(period) || period > currentMonth) {
    const error = new Error('O período da tela de UGs é inválido ou está no futuro.');
    error.statusCode = 400;
    throw error;
  }

  const [year, month] = period.split('-').map(Number);
  if (month < 1 || month > 12) {
    const error = new Error('O período da tela de UGs é inválido.');
    error.statusCode = 400;
    throw error;
  }
  const lastDay = period === currentMonth
    ? now.getDate()
    : new Date(year, month, 0).getDate();

  const parseOptionalId = (name) => {
    const value = String(url.searchParams.get(name) || '').trim();
    if (!value) return null;
    const id = Number(value);
    if (!Number.isInteger(id) || id <= 0) {
      const error = new Error(`O filtro ${name} é inválido.`);
      error.statusCode = 400;
      throw error;
    }
    return id;
  };

  return {
    period,
    referenceDate: `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    plantId: parseOptionalId('plant'),
    unitId: parseOptionalId('unit'),
    system: String(url.searchParams.get('system') || '').trim().slice(0, 255) || null
  };
}

function normalizeUgLabel(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

/** Preserva os indicadores sem regra definida e substitui somente os dados consolidados. */
function mergeUgDashboard(dashboard, dynamic, catalogs, filters) {
  const metricByLabel = new Map([
    ['mtbf (h)', dynamic.metrics.mtbf],
    ['mttr (h)', dynamic.metrics.mttr],
    ['disponibilidade', dynamic.metrics.availability],
    ['horas indisponiveis', dynamic.metrics.unavailableHours]
  ]);
  const kpis = dashboard.kpis.map((item) => {
    const metric = metricByLabel.get(normalizeUgLabel(item.label));
    return metric ? { ...item, ...metric } : item;
  });

  const staticSystemData = new Map(dashboard.criticalSystems.map((item) => [normalizeUgLabel(item.system), item]));
  const criticalSystems = dynamic.systemHours.map((item) => {
    const fallback = staticSystemData.get(normalizeUgLabel(item.name));
    return {
      system: item.name,
      failureRate: fallback?.failureRate || '—',
      hours: item.hours,
      impact: fallback?.impact ?? null
    };
  });

  const rateByMonth = new Map(dashboard.failurePeriods.map((item) => [normalizeUgLabel(item.month), item.rate]));
  const maximumFailures = Math.max(...dynamic.failurePeriods.map((item) => item.failures), 1);
  const failurePeriods = dynamic.failurePeriods.map((item) => ({
    ...item,
    rate: rateByMonth.get(normalizeUgLabel(item.month)) || '—',
    level: Math.max(1, Math.min(4, Math.ceil((item.failures / maximumFailures) * 4)))
  }));

  return {
    ...dashboard,
    meta: { ...dashboard.meta, ...dynamic.meta },
    filters: { ...dashboard.filters, ...catalogs, periods: dynamic.periods, activePeriod: filters.period },
    kpis,
    reliabilityTrend: { ...dashboard.reliabilityTrend, ...dynamic.reliabilityTrend },
    criticalSystems,
    failureCauses: dynamic.failureCauses,
    failureTotals: { ...dashboard.failureTotals, ...dynamic.failureTotals },
    maintenance: { ...dashboard.maintenance, ...dynamic.maintenance },
    failurePeriods,
    availabilityByPlant: dynamic.availabilityByPlant,
    recentEvents: dynamic.recentEvents
  };
}

/** Resolve código, sigla ou slug e monta o detalhe inteiramente a partir do SQL Server. */
async function getSelectedDashboard(selector, referenceDate) {
  const parsedDate = parseReferenceDate(referenceDate);
  const plants = await getCachedActiveUhes();
  const requested = String(selector || '').trim().toLowerCase();
  const selected = plants.find((plant) =>
    String(plant.id) === requested
    || String(plant.acronym || '').trim().toLowerCase() === requested
    || plant.slug === requested
    || toSlug(plant.alias) === requested
  ) || (!requested ? plants.find((plant) => plant.slug === 'jupia') || plants[0] : null);

  if (!selected) {
    const error = new Error('A UHE solicitada não foi encontrada ou está inativa.');
    error.statusCode = 404;
    throw error;
  }
  return getPlantDashboard(selected, parsedDate);
}

/** Combina os indicadores executivos com a capacidade instalada atual do banco. */
async function getExecutiveDashboard(complexName = '') {
  const selectedComplex = String(complexName || '').trim() || null;
  const capacityPromise = listActiveCapacityByPrefix(selectedComplex);
  const [capacity, ctgCapacity, kpiData, outageHistory, plants, summary, lastUpdate] = await Promise.all([
    capacityPromise,
    selectedComplex ? listActiveCapacityByPrefix() : capacityPromise,
    getExecutiveKpiData(selectedComplex),
    listForcedOutageHistory(selectedComplex),
    listPlantPerformance(selectedComplex),
    listPeriodSummary(selectedComplex),
    listExecutiveLastUpdate(selectedComplex)
  ]);
  const { annualAvailability, kpis, ctgKpis, teifaTeipHistory } = kpiData;
  const contextualKpis = kpis.map((kpi, index) => ({
    ...kpi,
    ...(ctgKpis?.[index] ? {
      ctgValue: ctgKpis[index].value,
      ctgSpark: ctgKpis[index].spark
    } : {})
  }));
  return {
    meta: {
      title: 'Painel Executivo',
      subtitle: 'Visão Geral da Operação',
      complex: selectedComplex || 'Todos',
      lastUpdate
    },
    activeComplex: selectedComplex,
    kpis: contextualKpis,
    plants,
    capacity,
    ctgCapacity,
    availabilityProjection: {
      year: annualAvailability.year,
      items: annualAvailability.items,
      activeComplex: selectedComplex
    },
    availabilityHistory: annualAvailability.history,
    fidHistory: annualAvailability.fidHistory,
    teifaTeipHistory,
    outageHistory,
    summary
  };
}

/**
 * Roteia os endpoints de leitura do dashboard.
 * Retorna true quando a rota foi reconhecida.
 */
/** Aplicação e módulos RBAC de Engenharia (Simulador FID e Fator Utilização UGs). */
const FID_APP = 'ENGENHARIA';
const FID_MODULE = 'SIMULADOR_FID';
const FATOR_UG_APP = 'ENGENHARIA';
const FATOR_UG_MODULE = 'FATOR_UTILIZACAO_UGS';

async function handleApiRequest(request, response, url, sendJson) {
  const isFidRoute = /^\/api\/fid-simulator(?:\/|$)/.test(url.pathname);
  const isFatorUgRoute = /^\/api\/ug-realtime(?:\/|$)/.test(url.pathname);
  const application = isFidRoute ? FID_APP
    : isFatorUgRoute ? FATOR_UG_APP
      : /^\/api\/planning(?:\/|$)|^\/api\/availability(?:\/|$)|^\/api\/mpp-scheduler(?:\/|$)/.test(url.pathname) ? 'PLANEJAMENTO'
        : /^\/api\/forced-outages(?:\/|$)/.test(url.pathname) ? 'FORCED_OUTAGES'
          : /^\/api\/risks(?:\/|$)/.test(url.pathname) ? 'CONTROLE_RISCOS'
            : (url.pathname === '/api/forecast' || url.pathname === '/api/forecast/chart-data' || url.pathname === '/api/id-ref-projection') ? 'KPIS' : null;
  const moduleCode = isFidRoute ? FID_MODULE : isFatorUgRoute ? FATOR_UG_MODULE : 'GERAL';
  let access = null;
  if (application) {
    access = await loadAuthorization(request.auth);
    assertPermission(access, application, 'VISUALIZAR', null, moduleCode);
    if (url.searchParams.get('plant')) assertPermission(access, application, 'VISUALIZAR', url.searchParams.get('plant'), moduleCode);
  }
  if (url.pathname === '/api/risks/form') {
    if (request.method === 'GET') {
      const id = url.searchParams.get('id');
      if (id) await assertRecord(access,application,'EDITAR','risk',id);
      else assertPermission(access,application,'EDITAR');
      const data = await getRiskForm(id);
      if (data.item) assertPermission(access,application,'EDITAR',data.item.UHE_ID);
      const editable = allowedPlants(access,application,'EDITAR');
      if (editable) {
        data.catalogs.UHE_ID = data.catalogs.UHE_ID.filter(row => editable.includes(Number(row.ID)));
        data.catalogs.LOCALIZACAO_ID = data.catalogs.LOCALIZACAO_ID.filter(row => editable.includes(Number(row.UHE_ID)));
        const systems = new Set(data.catalogs.LOCALIZACAO_ID.map(row => row.SISTEMA_ID));
        data.catalogs.SISTEMA_ID = data.catalogs.SISTEMA_ID.filter(row=>systems.has(row.ID));
        data.catalogs.SUBSISTEMA_ID = data.catalogs.SUBSISTEMA_ID.filter(row=>systems.has(row.SISTEMA_ID));
      }
      sendJson(response,200,data);
    }
    else sendJson(response,405,{ error:'Método não permitido.' });
    return true;
  }
  const riskMatch = url.pathname.match(/^\/api\/risks(?:\/(\d+))?$/);
  if (riskMatch && request.method !== 'GET') {
    if ((request.method === 'POST' && !riskMatch[1]) || (request.method === 'PUT' && riskMatch[1])) {
      if (riskMatch[1]) await assertRecord(access,application,'EDITAR','risk',riskMatch[1]);
      const payload = await readJsonBody(request);
      assertPermission(access,application,'EDITAR',payload.UHE_ID);
      if (!payload.UHE_ID) throw Object.assign(new Error('Informe a UHE.'),{statusCode:400});
      sendJson(response,request.method === 'POST' ? 201 : 200,await saveRisk(riskMatch[1],payload,request.auth,allowedPlants(access,application,'EDITAR')));
    } else sendJson(response,405,{ error:'Método não permitido.' });
    return true;
  }
  const outageEditMatch = url.pathname.match(/^\/api\/forced-outages\/(\d+)$/);
  if (outageEditMatch) {
    await assertRecord(access,application,'EDITAR','outage',outageEditMatch[1]);
    if (request.method === 'GET') {
      const data = await getForcedOutageForm(outageEditMatch[1]);
      assertPermission(access,application,'EDITAR',data.item.plantId);
      sendJson(response, 200, data);
    }
    else if (request.method === 'PUT') sendJson(response, 200, { item: await saveForcedOutage(outageEditMatch[1], await readJsonBody(request),allowedPlants(access,application,'EDITAR')) });
    else sendJson(response, 405, { error: 'A edição de paradas aceita GET e PUT.' });
    return true;
  }
  if (url.pathname.startsWith('/api/settings/')) {
    return handleSettingsRequest(request, response, url, sendJson);
  }

  if (url.pathname === '/api/planning/cascade') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'O gráfico de cascata aceita apenas GET.' });
      return true;
    }
    const data = await getPlanningCascade({
      allowedPlantIds: allowedPlants(access, application),
      plantIds: url.searchParams.getAll('plant'),
      year: url.searchParams.get('year'),
      endYear: url.searchParams.get('endYear')
    });
    sendJson(response, 200, data);
    return true;
  }

  const planningStateMatch = url.pathname.match(/^\/api\/planning\/(\d+)\/state$/);
  const planningMatch = url.pathname.match(/^\/api\/planning(?:\/(\d+))?$/);
  if (planningStateMatch) {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A alteração de estado aceita apenas POST.' });
      return true;
    }
    await assertRecord(access,application,'EDITAR','planning',planningStateMatch[1]);
    const item = await changePlanningState(planningStateMatch[1], await readJsonBody(request),allowedPlants(access,application,'EDITAR'));
    sendJson(response, 201, { item });
    return true;
  }
  if (planningMatch) {
    if (request.method === 'GET' && !planningMatch[1]) {
      const data = await listPlannings({
        allowedPlantIds: allowedPlants(access,application),
        plantIds: url.searchParams.getAll('plant'),
        unitIds: url.searchParams.getAll('unit'),
        typeIds: url.searchParams.getAll('type'),
        year: url.searchParams.get('year'),
        endYear: url.searchParams.get('endYear')
      });
      sendJson(response, 200, data);
      return true;
    }
    if (request.method === 'POST' && !planningMatch[1]) {
      const payload = await readJsonBody(request);
      await assertRecord(access,application,'EDITAR','unit',payload.unitId);
      const item = await createPlanning(payload,allowedPlants(access,application,'EDITAR'));
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && planningMatch[1]) {
      const payload = await readJsonBody(request);
      await Promise.all([
        assertRecord(access, application, 'EDITAR', 'planning', planningMatch[1]),
        assertRecord(access, application, 'EDITAR', 'unit', payload.unitId)
      ]);
      const item = await updatePlanning(planningMatch[1], payload, allowedPlants(access, application, 'EDITAR'));
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para planejamentos.' });
    return true;
  }

  if (url.pathname === '/api/mpp-scheduler/context') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'O contexto do recalculador MPP aceita apenas GET.' });
      return true;
    }
    const data = await getMppConfiguration({ allowedPlantIds: allowedPlants(access, application) });
    sendJson(response, 200, data);
    return true;
  }

  if (url.pathname === '/api/mpp-scheduler/preview') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A prévia do recalculador MPP aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request);
    const data = await previewMppSchedule(payload, allowedPlants(access, application));
    sendJson(response, 200, data);
    return true;
  }

  if (url.pathname === '/api/mpp-scheduler/apply-planning') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A aplicação no planejamento aceita apenas POST.' });
      return true;
    }
    assertPermission(access, application, 'EDITAR');
    const payload = await readJsonBody(request);
    const result = await applyMppScheduleToPlanning(payload, request.auth, allowedPlants(access, application, 'EDITAR'));
    sendJson(response, 201, result);
    return true;
  }

  if (url.pathname === '/api/forecast/chart-data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta dos gráficos do Forecast aceita apenas GET.' });
      return true;
    }
    const data = await getFidSimulatorData({ allowedPlantIds: allowedPlants(access, application), includeSager: false });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta do Simulador FID aceita apenas GET.' });
      return true;
    }
    const lazySager = url.searchParams.get('lazySager') === '1';
    const opts = lazySager
      ? { allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE), includeSager: false }
      : { allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE) };
    const data = await getFidSimulatorData(opts);
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/stochastic-data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta da análise estocástica aceita apenas GET.' });
      return true;
    }
    const data = await getFidStochasticData({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE) });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/sager-events') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta de eventos SAGER aceita apenas GET.' });
      return true;
    }
    const data = await getFidSagerEvents({
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE),
      plantId: url.searchParams.get('plant')
    });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }

  if (url.pathname === '/api/fid-simulator/export-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A exportação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const loadCatalog = typeof getFidCatalogData === 'function' ? getFidCatalogData : getFidSimulatorData;
    const data = await loadCatalog({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE) });
    const usina = data.usinas.find((u) => u.cod_ceg === payload.cod_ceg) || data.usinas[0];
    if (!usina) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const ugs = data.ugs.filter((g) => g.cod_ceg === usina.cod_ceg).sort((a, b) => a.ug - b.ug);
    const tipoFiltro = String(payload.tipoFiltro || '').trim().toUpperCase();
    const includeOrigin = Boolean(payload.includeOrigin);
    const buffer = await buildFidEventsWorkbookBuffer({
      usina,
      ugs,
      tiposManutencao: data.tipos_manutencao || [],
      classificacoesOns: data.classificacoes_ons || [],
      tipoFiltro,
      events: Array.isArray(payload.events) ? payload.events : [],
      includeOrigin,
      aplicarExpurgos: payload.aplicarExpurgos !== false,
      subtitle: typeof payload.subtitle === 'string' ? payload.subtitle.slice(0, 220) : ''
    });
    const safePlant = String(usina.usina || usina.sigla || 'Usina')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const safeTipo = tipoFiltro.replace(/[^a-zA-Z0-9]+/g, '_');
    const filename = includeOrigin
      ? `Manutencoes_Completas_${safePlant}.xlsx`
      : (safeTipo ? `Catalogo_${safeTipo}_${safePlant}.xlsx` : `Catalogo_Manutencoes_${safePlant}.xlsx`);
    response.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/export-projection-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A exportação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const loadCatalog = typeof getFidCatalogData === 'function' ? getFidCatalogData : getFidSimulatorData;
    const data = await loadCatalog({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE) });
    const usina = data.usinas.find((u) => u.cod_ceg === payload.cod_ceg) || data.usinas[0];
    if (!usina) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const buffer = await buildFidProjectionWorkbookBuffer({
      usina,
      subtitle: typeof payload.subtitle === 'string' ? payload.subtitle.slice(0, 240) : '',
      rows: Array.isArray(payload.rows) ? payload.rows : []
    });
    const safePlant = String(usina.sigla || usina.usina || 'Usina')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const safeMesBase = String(payload.mes_base || '')
      .trim()
      .replace(/[^0-9-]/g, '')
      .slice(0, 7);
    const filename = safeMesBase
      ? `Projecao_FID_${safePlant}_${safeMesBase}.xlsx`
      : `Projecao_FID_${safePlant}.xlsx`;
    response.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/export-calendar-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A exportação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const data = await getFidCatalogData({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE) });
    if (!data.usinas.some(({ cod_ceg }) => cod_ceg === payload?.cod_ceg)) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const buffer = await buildFidCalendarWorkbookBuffer({ rows: payload.rows });
    response.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': 'attachment; filename="Realocacoes_Manutencoes_FID.xlsx"',
      'Cache-Control': 'no-store'
    });
    response.end(buffer);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/import-excel') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A importação Excel aceita apenas POST.' });
      return true;
    }
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    if (!payload.fileBase64 || typeof payload.fileBase64 !== 'string') {
      sendJson(response, 400, { error: 'Arquivo Excel (.xlsx) não enviado.' });
      return true;
    }
    const loadCatalog = typeof getFidCatalogData === 'function' ? getFidCatalogData : getFidSimulatorData;
    const data = await loadCatalog({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE) });
    const usina = data.usinas.find((u) => u.cod_ceg === payload.cod_ceg) || data.usinas[0];
    if (!usina) {
      sendJson(response, 404, { error: 'Usina não encontrada ou sem acesso.' });
      return true;
    }
    const ugs = data.ugs.filter((g) => g.cod_ceg === usina.cod_ceg).sort((a, b) => a.ug - b.ug);
    const buffer = Buffer.from(payload.fileBase64, 'base64');
    const parsed = await parseFidEventsWorkbookBuffer(buffer, {
      ugs,
      classificacoesOns: data.classificacoes_ons || []
    });
    sendJson(response, 200, parsed);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/commit-planning') {
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A gravação no planejamento aceita apenas POST.' });
      return true;
    }
    assertPermission(access, application, 'GRAVAR_PRODUCAO', null, FID_MODULE);
    const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
    const result = await commitSimulatedEventsToPlanning(payload, request.auth, allowedPlants(access, application, 'GRAVAR_PRODUCAO', FID_MODULE));
    sendJson(response, 201, result);
    return true;
  }

  if (url.pathname === '/api/fid-simulator/share-users') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta de usuários para compartilhamento aceita apenas GET.' });
      return true;
    }
    const data = await listShareableUsers({
      authUser: request.auth,
      plantId: url.searchParams.get('plant'),
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE)
    });
    sendJson(response, 200, data);
    return true;
  }

  const scenarioShareUserMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/shares\/(\d+)$/);
  if (scenarioShareUserMatch) {
    if (request.method === 'DELETE') {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const item = await revokeScenarioShare(
        scenarioShareUserMatch[1],
        scenarioShareUserMatch[2],
        request.auth,
        allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
      );
      fidCollabService?.notifySharesChanged?.(scenarioShareUserMatch[1], {
        sharedWith: item.sharedWith,
        revokedUserIds: Array.isArray(item?.revokedUserIds) ? item.revokedUserIds : [Number(scenarioShareUserMatch[2])],
        changedPermissions: item?.changedPermissions || [],
        by: request.auth
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'A revogação individual de compartilhamento aceita apenas DELETE.' });
    return true;
  }

  const scenarioSharesMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/shares$/);
  if (scenarioSharesMatch) {
    if (request.method === 'GET') {
      const data = await getScenarioShares(scenarioSharesMatch[1], request.auth, allowedPlants(access, application, 'VISUALIZAR', FID_MODULE));
      sendJson(response, 200, data);
      return true;
    }
    if (request.method === 'PUT') {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const payload = await readJsonBody(request);
      const item = await updateScenarioShares(
        scenarioSharesMatch[1],
        payload,
        request.auth,
        allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
      );
      fidCollabService?.notifySharesChanged?.(scenarioSharesMatch[1], {
        sharedWith: item.sharedWith,
        revokedUserIds: item.revokedUserIds,
        changedPermissions: item.changedPermissions,
        by: request.auth
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'O compartilhamento de cenários aceita apenas GET e PUT.' });
    return true;
  }

  const scenarioCollabMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/collab\/(stream|state|patch)$/);
  if (scenarioCollabMatch) {
    const scenarioIdParam = scenarioCollabMatch[1];
    const collabAction = scenarioCollabMatch[2];
    const viewPlants = allowedPlants(access, application, 'VISUALIZAR', FID_MODULE);
    const hasSaveRbacForPlant = (plantId) => {
      if (typeof can === 'function') {
        return can(access, application, 'SALVAR_CENARIO', plantId, FID_MODULE);
      }
      try {
        assertPermission(access, application, 'SALVAR_CENARIO', plantId, FID_MODULE);
        return true;
      } catch {
        return false;
      }
    };

    if (collabAction === 'stream') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'O stream colaborativo aceita apenas GET.' });
        return true;
      }
      const scAccess = await getScenarioAccess(scenarioIdParam, { authUser: request.auth, allowedPlantIds: viewPlants });
      const hasSaveRbac = hasSaveRbacForPlant(scAccess.plantId);
      const room = await fidCollabService.getOrCreateRoom(scenarioIdParam, () => getScenarioById(scenarioIdParam, {
        authUser: request.auth,
        allowedPlantIds: viewPlants
      }), scAccess.version);
      fidCollabService.attachSseClient(room, {
        clientId: url.searchParams.get('clientId'),
        user: request.auth,
        role: scAccess.role || scAccess.permission,
        canEdit: scAccess.canEdit && hasSaveRbac,
        hasSaveRbac,
        request,
        response
      });
      return true;
    }

    if (collabAction === 'state') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'A consulta de estado colaborativo aceita apenas GET.' });
        return true;
      }
      const scAccess = await getScenarioAccess(scenarioIdParam, { authUser: request.auth, allowedPlantIds: viewPlants });
      const hasSaveRbac = hasSaveRbacForPlant(scAccess.plantId);
      const room = await fidCollabService.getOrCreateRoom(scenarioIdParam, () => getScenarioById(scenarioIdParam, {
        authUser: request.auth,
        allowedPlantIds: viewPlants
      }), scAccess.version);
      const snapshot = fidCollabService.pollRoomState(room, {
        clientId: url.searchParams.get('clientId'),
        user: request.auth,
        role: scAccess.role || scAccess.permission,
        canEdit: scAccess.canEdit && hasSaveRbac,
        hasSaveRbac,
        sinceRev: url.searchParams.get('since'),
        epoch: url.searchParams.get('epoch')
      });
      sendJson(response, 200, snapshot);
      return true;
    }

    if (collabAction === 'patch') {
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'O envio de alterações colaborativas aceita apenas POST.' });
        return true;
      }
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const savePlants = allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE);
      const body = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      const scAccess = await getScenarioAccess(scenarioIdParam, { authUser: request.auth, allowedPlantIds: savePlants });
      if (!scAccess.canEdit) {
        sendJson(response, 403, { error: 'Você possui acesso apenas de leitura neste cenário.' });
        return true;
      }
      if (body?.draft) parseScenarioPayload(body.draft);
      const result = await fidCollabService.applyClientPatch(scenarioIdParam, {
        clientId: body?.clientId,
        user: request.auth,
        op: body?.op,
        draft: body?.draft,
        revision: body?.revision,
        version: scAccess.version,
        loadScenarioFn: () => getScenarioById(scenarioIdParam, { authUser: request.auth, allowedPlantIds: savePlants })
      });
      sendJson(response, 200, result);
      return true;
    }
  }

  const scenarioMetaMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios\/(\d+)\/metadata$/);
  if (scenarioMetaMatch) {
    if (request.method === 'PUT') {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const payload = await readJsonBody(request);
      const item = await updateScenarioMetadata(
        scenarioMetaMatch[1],
        payload,
        request.auth,
        allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
      );
      fidCollabService?.notifyMetadataUpdated?.(scenarioMetaMatch[1], {
        nome: item.nome,
        descricao: item.descricao,
        alterado_em: item.alterado_em,
        by: request.auth
      });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'A edição de nome e descrição do cenário aceita apenas PUT.' });
    return true;
  }

  const scenarioMatch = url.pathname.match(/^\/api\/fid-simulator\/scenarios(?:\/(\d+))?$/);
  if (scenarioMatch) {
    if (request.method === 'GET' && !scenarioMatch[1]) {
      const data = await listScenarios({
        authUser: request.auth,
        allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE),
        plantId: url.searchParams.get('plant'),
        includeEvents: url.searchParams.get('includeEvents') === '1'
      });
      sendJson(response, 200, data);
      return true;
    }
    if (request.method === 'GET' && scenarioMatch[1]) {
      const item = await getScenarioById(scenarioMatch[1], {
        authUser: request.auth,
        allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', FID_MODULE)
      });
      sendJson(response, 200, { item });
      return true;
    }
    if (request.method === 'POST' && !scenarioMatch[1]) {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      if (payload.plantId) assertPermission(access, application, 'SALVAR_CENARIO', payload.plantId, FID_MODULE);
      const item = await createScenario(payload, request.auth, allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE));
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && scenarioMatch[1]) {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const payload = await readJsonBody(request, MAX_JSON_BODY_BYTES);
      if (payload.plantId) assertPermission(access, application, 'SALVAR_CENARIO', payload.plantId, FID_MODULE);
      const item = await fidCollabService.saveScenario(scenarioMatch[1], {
        payload,
        by: request.auth,
        persist: (version) => updateScenario(
          scenarioMatch[1],
          { ...payload, version },
          request.auth,
          allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE)
        )
      });
      sendJson(response, 200, { item });
      return true;
    }
    if (request.method === 'DELETE' && scenarioMatch[1]) {
      assertPermission(access, application, 'SALVAR_CENARIO', null, FID_MODULE);
      const item = await deleteScenario(scenarioMatch[1], request.auth, allowedPlants(access, application, 'SALVAR_CENARIO', FID_MODULE));
      fidCollabService?.notifyDeleted?.(scenarioMatch[1], { by: request.auth });
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para cenários simulados.' });
    return true;
  }

  const ugHoursMatch = url.pathname.match(/^\/api\/ug-realtime\/units\/(\d+)\/hours$/);
  if (ugHoursMatch) {
    if (request.method !== 'PUT') {
      sendJson(response, 405, { error: 'O ajuste manual de horas aceita apenas PUT.' });
      return true;
    }
    const unitId = Number(ugHoursMatch[1]);
    await assertRecord(access, FATOR_UG_APP, 'EDITAR_HORAS', 'unit', unitId, FATOR_UG_MODULE);
    const payload = await readJsonBody(request);
    const result = await adjustUnitHours(unitId, payload, request.auth);
    sendJson(response, 200, result);
    return true;
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'A API aceita apenas consultas GET.' });
    return true;
  }

  const routes = {
    '/api/ug-realtime': () => getRealtimeStatus(allowedPlants(access, application, 'VISUALIZAR', FATOR_UG_MODULE)),
    '/api/risks': () => listRisks({ allowedPlantIds:allowedPlants(access,application), plant: url.searchParams.get('plant'), year: url.searchParams.get('year'), report: url.searchParams.get('report'), status: url.searchParams.get('status'), specialty: url.searchParams.get('specialty') }),
    '/api/forecast': () => listForecast(url.searchParams.get('year'),allowedPlants(access,application)),
    '/api/id-ref-projection': () => getIdRefProjectionData({ allowedPlantIds: allowedPlants(access, application) }),
    '/api/availability/analytics': () => listAvailabilityAnalytics({ allowedPlantIds: allowedPlants(access, application), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), scope: url.searchParams.get('scope') }),
    '/api/availability/schedules': () => listAvailabilitySchedules({ allowedPlantIds: allowedPlants(access, application), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), unit: url.searchParams.get('unit') }),
    '/api/forced-outages': () => listForcedOutages({ allowedPlantIds:allowedPlants(access,application), complex: url.searchParams.get('complex'), plant: url.searchParams.get('plant'), unit: url.searchParams.get('unit'), state: url.searchParams.get('state'), defectType: url.searchParams.get('defectType'), validated: url.searchParams.get('validated'), countedCTG: url.searchParams.get('countedCTG') }),
    '/api/availability': () => listAvailability({ allowedPlantIds:allowedPlants(access,application), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), byUnit: url.searchParams.get('byUnit') === 'true', includeUnits: url.searchParams.get('includeUnits') === 'true' }),
    '/api/dashboard': () => getSelectedDashboard(url.searchParams.get('plant'), url.searchParams.get('date')),
    '/api/executive': async () => {
      const complex = String(url.searchParams.get('complex') || '').trim();
      if (complex.length > 255) throw Object.assign(new Error('Complexo inválido.'), { statusCode: 400 });
      if (complex && typeof listActiveUhes === 'function') {
        const plants = await getCachedActiveUhes();
        const validComplexes = new Set(plants.map(item => String(item.complexName || '').trim()).filter(Boolean));
        if (validComplexes.size && !validComplexes.has(complex)) {
          throw Object.assign(new Error('Complexo não encontrado.'), { statusCode: 400 });
        }
      }
      return executiveCache.get('dashboard:executive:' + JSON.stringify(complex), () => getExecutiveDashboard(complex));
    },
    '/api/ug-dashboard': async () => {
      const filters = parseUgFilters(url);
      const [dashboard, catalogs, dynamic] = await Promise.all([
        getUgDashboard(),
        listUgFilterCatalog(),
        getUgDynamicData(filters)
      ]);
      return mergeUgDashboard(dashboard, dynamic, catalogs, filters);
    },
    '/api/uhes': async () => {
      const items = await getCachedActiveUhes();
      const complexes = [...new Set(items.map(item => String(item.complexName || '').trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));
      return { items, complexes, total: items.length };
    },
    '/api/health': () => ({ status: 'ok', timestamp: new Date().toISOString() })
  };

  const resolver = routes[url.pathname];
  if (!resolver) return false;

  sendJson(response, 200, await resolver());
  return true;
}

module.exports = { handleApiRequest };
