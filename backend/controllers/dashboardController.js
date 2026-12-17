const { loadAuthorization, can, assertPermission, assertRecord, allowedPlants, withForcedOutageAccess } = require('../services/authorizationService');
const { listActiveUhes, listActiveCapacityByPrefix, toSlug } = require('../repositories/uheRepository');
const { getPlantDashboard } = require('../repositories/plantDashboardRepository');
const { listForecast } = require('../repositories/forecastRepository');
const { listRisks } = require('../repositories/riskRepository');
const { getUgDashboard } = require('../data/UGData');
const { listUgFilterCatalog, getUgDynamicData } = require('../repositories/UGRepository');
const { getExecutiveKpiData, listForcedOutageHistory, listPlantPerformance, listPeriodSummary, listExecutiveLastUpdate } = require('../repositories/performanceRepository');
const { listAvailability, listAvailabilitySchedules, listAvailabilityAnalytics } = require('../repositories/availabilityRepository');
const { getStoppageAnalysis } = require('../repositories/stoppageAnalysisRepository');
const { getMaintenanceIndicators } = require('../repositories/maintenanceIndicatorsRepository');
const { listForcedOutages } = require('../repositories/forcedOutagesRepository');
const { getFailureAnalysisData, getFailureEventDetail } = require('../repositories/failureAnalysisRepository');
const { getForcedOutageForm, saveForcedOutage } = require('../repositories/forcedOutageEditRepository');
const { syncMarketData } = require('../services/marketDataService');
const { readJsonBody } = require('./dashboardRequest');
const { getFidSimulatorData } = require('../repositories/fidSimulatorRepository');
const { getIdRefProjectionData } = require('../repositories/idRefProjectionRepository');
const { getRealtimeStatus } = require('../services/ugRealtimeService');
const { executiveCache, catalogCache } = require('../services/readCache');

const { handleSettingsRequest } = require('./settingsController');
const { handlePlanningRequest } = require('./planningController');
const { handleRiskRequest } = require('./riskController');
const { handleFidRequest, FID_APP, FID_MODULE } = require('./fidController');
const { handleUgRealtimeRequest, FATOR_UG_APP, FATOR_UG_MODULE } = require('./ugRealtimeController');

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
  const isFidRoute = /^\/api\/fid-simulator(?:\/|$)/.test(url.pathname);
  const isFatorUgRoute = /^\/api\/ug-realtime(?:\/|$)/.test(url.pathname);
  const isFailureAnalysisRoute = /^\/api\/failure-analysis(?:\/|$)/.test(url.pathname);
  const isFailureBankRoute = /^\/api\/failure-bank(?:\/|$)/.test(url.pathname);
  const isCurrentYearOutages = /^\/api\/(?:failure-analysis|failure-bank)\/current-year(?:\/|$)/.test(url.pathname);
  const isLegacyAnnualRoute = isCurrentYearOutages && !isFailureBankRoute;
  const application = isFidRoute ? FID_APP
    : isFatorUgRoute ? FATOR_UG_APP
      : (isFailureAnalysisRoute || isFailureBankRoute) ? 'ENGENHARIA'
        : /^\/api\/planning(?:\/|$)|^\/api\/availability(?:\/|$)|^\/api\/mpp-scheduler(?:\/|$)|^\/api\/maintenance-indicators(?:\/|$)/.test(url.pathname) ? 'PLANEJAMENTO'
          : /^\/api\/forced-outages(?:\/|$)/.test(url.pathname) ? 'FORCED_OUTAGES'
            : /^\/api\/risks(?:\/|$)/.test(url.pathname) ? 'CONTROLE_RISCOS'
              : (url.pathname === '/api/forecast' || url.pathname === '/api/forecast/chart-data' || url.pathname === '/api/id-ref-projection') ? 'KPIS' : null;
  const moduleCode = isFidRoute ? FID_MODULE : isFatorUgRoute ? FATOR_UG_MODULE : isFailureBankRoute ? 'BANCO_FALHAS' : isFailureAnalysisRoute ? 'ANALISE_FALHAS' : 'GERAL';
  let access = null;
  if (application) {
    access = await loadAuthorization(request.auth);
    if (isLegacyAnnualRoute) access = withForcedOutageAccess(access);
    assertPermission(access, application, 'VISUALIZAR', null, moduleCode);
    if (url.searchParams.get('plant')) assertPermission(access, application, 'VISUALIZAR', url.searchParams.get('plant'), moduleCode);
  }
  if (application === 'CONTROLE_RISCOS' || application === 'FORCED_OUTAGES') {
    if (await handleRiskRequest(request, response, url, sendJson, access, application)) return true;
  }
  if (url.pathname.startsWith('/api/settings/')) {
    return handleSettingsRequest(request, response, url, sendJson);
  }
  if (application === 'PLANEJAMENTO' && await handlePlanningRequest(request, response, url, sendJson, access, application)) return true;

  if (url.pathname === '/api/forecast/chart-data') {
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: 'A consulta dos gráficos do Forecast aceita apenas GET.' });
      return true;
    }
    const data = await getFidSimulatorData({ allowedPlantIds: allowedPlants(access, application), includeSager: false });
    sendJson(response, 200, data, { cacheable: true });
    return true;
  }
  if (isFidRoute && await handleFidRequest(request, response, url, sendJson, access, application)) return true;
  if (isFatorUgRoute && await handleUgRealtimeRequest(request, response, url, sendJson, access)) return true;

  // Rotas RBAC de Análise de Falhas (ENGENHARIA / ANALISE_FALHAS)
  if (url.pathname === '/api/failure-analysis/sync-market') {
    assertPermission(access, 'ENGENHARIA', 'SINCRONIZAR_MERCADO', null, 'ANALISE_FALHAS');
    if (request.method !== 'POST') {
      sendJson(response, 405, { error: 'A sincronização ONS/CCEE aceita apenas POST.' });
      return true;
    }
    const summary = await syncMarketData({ monthsBack: 24 });
    executiveCache.clear();
    sendJson(response, 200, { ok: true, summary });
    return true;
  }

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
    '/api/risks': () => listRisks({ allowedPlantIds:allowedPlants(access,application), plant: url.searchParams.get('plant'), year: url.searchParams.get('year'), report: url.searchParams.get('report'), status: url.searchParams.get('status'), specialty: url.searchParams.get('specialty') }),
    '/api/forecast': () => listForecast(url.searchParams.get('year'),allowedPlants(access,application)),
    '/api/id-ref-projection': () => getIdRefProjectionData({ allowedPlantIds: allowedPlants(access, application) }),
    '/api/maintenance-indicators': () => getMaintenanceIndicators({
      allowedPlantIds: allowedPlants(access, application),
      year: url.searchParams.get('year'),
      startYear: url.searchParams.get('startYear'),
      endYear: url.searchParams.get('endYear'),
      complexes: url.searchParams.getAll('complex'),
      plantIds: url.searchParams.getAll('plant'),
      team: url.searchParams.get('team')
    }),
    '/api/availability/analysis': () => getStoppageAnalysis({
      allowedPlantIds: allowedPlants(access, application),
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
    '/api/availability/analytics': () => listAvailabilityAnalytics({ allowedPlantIds: allowedPlants(access, application), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), scope: url.searchParams.get('scope') }),
    '/api/availability/schedules': () => listAvailabilitySchedules({ allowedPlantIds: allowedPlants(access, application), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), unit: url.searchParams.get('unit') }),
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
    '/api/failure-analysis': () => getFailureAnalysisData(failureFilters()),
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
