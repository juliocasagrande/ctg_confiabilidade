const { loadAuthorization, can, assertPermission, assertAnyModulePermission, assertRecord, allowedPlants, FID_VIEW_MODULES, withForcedOutageAccess } = require('../services/authorizationService');
const { listActiveUhes, listActiveCapacityByPrefix, toSlug } = require('../repositories/uheRepository');
const { getPlantDashboard } = require('../repositories/plantDashboardRepository');
const { listForecast } = require('../repositories/forecastRepository');
const { listRisks } = require('../repositories/riskRepository');
const { getExecutiveKpiData, listForcedOutageHistory, listPlantPerformance, listPeriodSummary, listExecutiveLastUpdate } = require('../repositories/performanceRepository');
const { listAvailability, listAvailabilitySchedules, listAvailabilityAnalytics } = require('../repositories/availabilityRepository');
const { getStoppageAnalysis } = require('../repositories/stoppageAnalysisRepository');
const { getMaintenanceIndicators } = require('../repositories/maintenanceIndicatorsRepository');
const { listForcedOutages } = require('../repositories/forcedOutagesRepository');
const { getFailureAnalysisData, getFailureEventDetail } = require('../repositories/failureAnalysisRepository');
const { getForcedOutageForm, saveForcedOutage } = require('../repositories/forcedOutageEditRepository');
const { readJsonBody } = require('./dashboardRequest');
const { getFidSimulatorData, listScenarios, getScenarioById } = require('../repositories/fidSimulatorRepository');
const { getIdRefProjectionData } = require('../repositories/idRefProjectionRepository');
const { getRealtimeStatus } = require('../services/ugRealtimeService');
const { executiveCache, catalogCache } = require('../services/readCache');

const { handleSettingsRequest } = require('./settingsController');
const { handlePlanningRequest } = require('./planningController');
const { handleRiskRequest } = require('./riskController');
const { handleFidRequest, FID_APP, FID_MODULE } = require('./fidController');
const { handleUgRealtimeRequest, FATOR_UG_APP, FATOR_UG_MODULE } = require('./ugRealtimeController');
const { handleSagerPreviewRequest } = require('./sagerPreviewController');

function getCachedActiveUhes() {
  if (catalogCache && typeof catalogCache.get === 'function') {
    return catalogCache.get('active-uhes', () => listActiveUhes());
  }
  return listActiveUhes();
}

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
      title: 'Portal da Confiabilidade',
      subtitle: 'Visão Geral - CTG Brasil',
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

async function handleApiRequest(request, response, url, sendJson) {
  if (url.pathname === '/api/forecast/sager/inspect' || url.pathname === '/api/forecast/sager/preview') {
    return handleSagerPreviewRequest(request, response, url, sendJson);
  }
  const isFidRoute = /^\/api\/fid-simulator(?:\/|$)/.test(url.pathname);
  const isAjiProjectionRoute = /^\/api\/aji-projection(?:\/|$)/.test(url.pathname);
  const isFatorUgRoute = /^\/api\/ug-realtime(?:\/|$)/.test(url.pathname);
  const isFailureAnalysisRoute = /^\/api\/failure-analysis(?:\/|$)/.test(url.pathname);
  const isFailureBankRoute = /^\/api\/failure-bank(?:\/|$)/.test(url.pathname);
  const isHorimetroRoute = url.pathname === '/api/planning/horimetro';
  const isPlanningRoute = !isHorimetroRoute && /^\/api\/planning(?:\/|$)|^\/api\/mpp-scheduler(?:\/|$)/.test(url.pathname);
  const isMaintenanceIndicatorsRoute = /^\/api\/maintenance-indicators(?:\/|$)/.test(url.pathname);
  const isAvailabilityRoute = /^\/api\/availability(?:\/|$)/.test(url.pathname);
  const isRisksRoute = /^\/api\/risks(?:\/|$)/.test(url.pathname);
  const isForecastRoute = url.pathname === '/api/forecast' || url.pathname === '/api/forecast/chart-data' || url.pathname === '/api/id-ref-projection';
  const isForcedOutagesRoute = /^\/api\/forced-outages(?:\/|$)/.test(url.pathname);
  const isCurrentYearOutages = /^\/api\/(?:failure-analysis|failure-bank)\/current-year(?:\/|$)/.test(url.pathname);
  const isLegacyAnnualRoute = isCurrentYearOutages && !isFailureBankRoute;
  const application = isForcedOutagesRoute ? 'FORCED_OUTAGES'
    : (isFidRoute || isFatorUgRoute || isFailureAnalysisRoute || isFailureBankRoute || isHorimetroRoute || isPlanningRoute || isMaintenanceIndicatorsRoute || isAvailabilityRoute || isRisksRoute || isForecastRoute || isAjiProjectionRoute)
      ? 'ENGENHARIA'
      : null;
  const moduleCode = isFidRoute ? FID_MODULE
    : isFatorUgRoute ? FATOR_UG_MODULE
      : isFailureBankRoute ? 'BANCO_FALHAS'
        : isFailureAnalysisRoute ? 'ANALISE_FALHAS'
          : isHorimetroRoute ? 'MANUTENCAO_HORIMETRO_UGS'
            : isPlanningRoute ? 'MANUTENCAO_CRONOGRAMA'
              : isMaintenanceIndicatorsRoute ? 'MANUTENCAO_INDICADORES'
                : isAvailabilityRoute ? 'ANALISE_PARADAS'
                  : isRisksRoute ? 'CONTROLE_RISCOS'
                    : isForecastRoute ? 'DESEMPENHO_DISPONIBILIDADE'
                      : isAjiProjectionRoute ? 'DESEMPENHO_PROJECAO_AJI'
                        : 'GERAL';
  let access = null;
  if (application) {
    access = await loadAuthorization(request.auth);
    if (isLegacyAnnualRoute) access = withForcedOutageAccess(access);
    if (isFidRoute) {
      assertAnyModulePermission(access, application, 'VISUALIZAR', null, FID_VIEW_MODULES);
      if (url.searchParams.get('plant')) assertAnyModulePermission(access, application, 'VISUALIZAR', url.searchParams.get('plant'), FID_VIEW_MODULES);
    } else {
      assertPermission(access, application, 'VISUALIZAR', null, moduleCode);
      if (url.searchParams.get('plant')) assertPermission(access, application, 'VISUALIZAR', url.searchParams.get('plant'), moduleCode);
    }
  }
  if (isRisksRoute || isForcedOutagesRoute) {
    if (await handleRiskRequest(request, response, url, sendJson, access, application, moduleCode)) return true;
  }
  if (url.pathname.startsWith('/api/settings/')) {
    return handleSettingsRequest(request, response, url, sendJson);
  }
  if ((isPlanningRoute || isHorimetroRoute) && await handlePlanningRequest(request, response, url, sendJson, access, application, moduleCode)) return true;

  if (url.pathname === '/api/forecast/chart-data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta dos gráficos do Forecast aceita apenas GET.' });
      return true;
    }
    const data = await getFidSimulatorData({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode), includeSager: false });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }
  if (isAjiProjectionRoute) {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta da Projeção de AjI aceita apenas GET.' });
      return true;
    }
    const ajiPlants = allowedPlants(access, application, 'VISUALIZAR', moduleCode);

    if (url.pathname === '/api/aji-projection/data') {
      const data = await getFidSimulatorData({ allowedPlantIds: ajiPlants, includeSager: false });
      sendJson(response, 200, data, { cacheable: true });
      return true;
    }
    if (url.pathname === '/api/aji-projection/scenarios') {
      const result = await listScenarios({
        authUser: request.auth,
        allowedPlantIds: ajiPlants,
        includeEvents: false
      });
      sendJson(response, 200, result);
      return true;
    }
    const ajiScenarioMatch = url.pathname.match(/^\/api\/aji-projection\/scenarios\/(\d+)$/);
    if (ajiScenarioMatch) {
      const item = await getScenarioById(Number(ajiScenarioMatch[1]), {
        authUser: request.auth,
        allowedPlantIds: ajiPlants
      });
      if (!item) {
        sendJson(response, 404, { error: 'Cenário de simulação não encontrado ou sem acesso.' });
        return true;
      }
      sendJson(response, 200, { item });
      return true;
    }
    return false;
  }
  if (isFidRoute && await handleFidRequest(request, response, url, sendJson, access, application)) return true;
  if (isFatorUgRoute && await handleUgRealtimeRequest(request, response, url, sendJson, access)) return true;

  // Rotas RBAC de Análise de Falhas (ENGENHARIA / ANALISE_FALHAS)
  const failureEventMatch = url.pathname.match(/^\/api\/(?:failure-analysis|failure-bank)\/(?:current-year\/)?event\/(\d+)$/);
  if (failureEventMatch) {
    const eventId = failureEventMatch[1];
    if (request.method === 'GET') {
      const permission = isLegacyAnnualRoute ? 'EDITAR' : 'VISUALIZAR';
      if (isCurrentYearOutages || isFailureBankRoute) await assertRecord(access, application, permission, 'outage', eventId, moduleCode);
      const detail = isCurrentYearOutages ? await getForcedOutageForm(eventId) : await getFailureEventDetail(eventId);
      assertPermission(access, application, permission, detail.item.plantId, moduleCode);
      const canEdit = can(access, application, 'EDITAR', detail.item.plantId, moduleCode);
      sendJson(response, 200, { ...detail, canEdit });
      return true;
    }
    if (request.method === 'PUT') {
      await assertRecord(access, application, 'EDITAR', 'outage', eventId, moduleCode);
      const payload = await readJsonBody(request);
      const saved = await saveForcedOutage(eventId, payload, allowedPlants(access, application, 'EDITAR', moduleCode));
      executiveCache.clear();
      sendJson(response, 200, { item: saved });
      return true;
    }
    sendJson(response, 405, { error: 'A edição de falhas aceita apenas GET e PUT.' });
    return true;
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'A API aceita apenas consultas GET.' });
    return true;
  }

  const getOutages = () => listForcedOutages({
    allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode),
    complex: url.searchParams.get('complex'),
    plant: url.searchParams.get('plant'),
    unit: url.searchParams.get('unit'),
    state: url.searchParams.get('state'),
    defectType: url.searchParams.get('defectType'),
    validated: url.searchParams.get('validated'),
    countedCTG: url.searchParams.get('countedCTG')
  });
  const failureFilters = () => ({
    period: url.searchParams.get('period'),
    scope: url.searchParams.get('scope'),
    complex: url.searchParams.get('complex'),
    plant: url.searchParams.get('plant'),
    unit: url.searchParams.get('unit'),
    system: url.searchParams.get('system')
  });
  const routes = {
    '/api/ug-realtime': () => getRealtimeStatus(allowedPlants(access, application, 'VISUALIZAR', FATOR_UG_MODULE)),
    '/api/risks': () => listRisks({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode), plant: url.searchParams.get('plant'), year: url.searchParams.get('year'), report: url.searchParams.get('report'), status: url.searchParams.get('status'), specialty: url.searchParams.get('specialty') }),
    '/api/forecast': () => listForecast(url.searchParams.get('year'), allowedPlants(access, application, 'VISUALIZAR', moduleCode)),
    '/api/id-ref-projection': () => getIdRefProjectionData({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode) }),
    '/api/maintenance-indicators': () => getMaintenanceIndicators({
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode),
      year: url.searchParams.get('year'),
      startYear: url.searchParams.get('startYear'),
      endYear: url.searchParams.get('endYear'),
      complexes: url.searchParams.getAll('complex'),
      plantIds: url.searchParams.getAll('plant'),
      team: url.searchParams.get('team')
    }),
    '/api/availability/analysis': () => getStoppageAnalysis({
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode),
      year: url.searchParams.get('year'),
      startYear: url.searchParams.get('startYear'),
      endYear: url.searchParams.get('endYear'),
      source: url.searchParams.get('source'),
      complexes: url.searchParams.getAll('complex'),
      plantIds: url.searchParams.getAll('plant'),
      unitIds: url.searchParams.getAll('unit'),
      types: url.searchParams.getAll('type'),
      typesFiltered: url.searchParams.get('typesFiltered'),
      search: url.searchParams.get('search')
    }),
    '/api/availability/analytics': () => listAvailabilityAnalytics({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), scope: url.searchParams.get('scope') }),
    '/api/availability/schedules': () => listAvailabilitySchedules({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), unit: url.searchParams.get('unit') }),
    '/api/forced-outages': getOutages,
    '/api/failure-analysis/current-year': getOutages,
    '/api/failure-bank/current-year': getOutages,
    '/api/failure-bank': async () => {
      const { catalogs, events, totalEventsCount } = await getFailureAnalysisData({
        ...failureFilters(),
        forBank: true,
        allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode)
      });
      return { catalogs, events, totalEventsCount };
    },
    '/api/failure-analysis': () => getFailureAnalysisData({
      ...failureFilters(),
      countedCTG: url.searchParams.get('countedCTG'),
      allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode)
    }),
    '/api/availability': () => listAvailability({ allowedPlantIds: allowedPlants(access, application, 'VISUALIZAR', moduleCode), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), byUnit: url.searchParams.get('byUnit') === 'true', includeUnits: url.searchParams.get('includeUnits') === 'true' }),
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

  const reuseSerialized = url.pathname === '/api/executive' || url.pathname === '/api/forecast';
  sendJson(response, 200, await resolver(), { reuseSerialized });
  return true;
}

module.exports = { handleApiRequest };
