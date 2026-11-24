const { listRbacStructure, saveRbacEntity } = require('../repositories/rbacSettingsRepository');
const { getUserAccess, saveUserGrant, saveUserAccount } = require('../repositories/userAccessRepository');
const { loadAuthorization, assertPermission, assertRecord, allowedPlants } = require('../services/authorizationService');
const {
  listActiveUhes,
  listActiveComplexes,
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
  listCurrentYearAvailabilityProjection,
  listExecutiveKpis,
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
const {
  listAssetCatalogs,
  listAssetTreeLevel,
  getConfiguredAsset,
  searchAssetParentOptions,
  createConfiguredAsset,
  updateConfiguredAsset
} = require('../repositories/assetSettingsRepository');

const { listAvailability, listAvailabilitySchedules } = require('../repositories/availabilityRepository');
const { listForcedOutages } = require('../repositories/forcedOutagesRepository');
const { getForcedOutageForm, saveForcedOutage } = require('../repositories/forcedOutageEditRepository');

const MAX_JSON_BODY_BYTES = 7 * 1024 * 1024;

/** Lê um corpo JSON pequeno, incluindo uma eventual foto Base64 da UHE. */
async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_JSON_BODY_BYTES) {
      const error = new Error('O conteúdo enviado ultrapassa o limite de 7 MB.');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
        const item = await createConfiguredEmployee(await readJsonBody(request));
        sendJson(response, 201, { item });
        return true;
      }
      if (request.method === 'PUT' && employeeMatch[1]) {
        const item = await updateConfiguredEmployee(employeeMatch[1], await readJsonBody(request));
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
      const item = await createConfiguredUhe(await readJsonBody(request));
      sendJson(response, 201, { item });
      return true;
    }
    if (request.method === 'PUT' && uheMatch[1]) {
      const item = await updateConfiguredUhe(uheMatch[1], await readJsonBody(request));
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
  const plants = await listActiveUhes();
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
  return getPlantDashboard(selected, parseReferenceDate(referenceDate));
}

/** Combina os indicadores executivos com a capacidade instalada atual do banco. */
async function getExecutiveDashboard(complexName = '') {
  const selectedComplex = String(complexName || '').trim() || null;
  const [capacity, ctgCapacity, annualAvailability, kpis, ctgKpis, outageHistory, plants, summary, lastUpdate] = await Promise.all([
    listActiveCapacityByPrefix(selectedComplex),
    listActiveCapacityByPrefix(),
    listCurrentYearAvailabilityProjection(selectedComplex),
    listExecutiveKpis(selectedComplex),
    selectedComplex ? listExecutiveKpis() : Promise.resolve(null),
    listForcedOutageHistory(selectedComplex),
    listPlantPerformance(selectedComplex),
    listPeriodSummary(selectedComplex),
    listExecutiveLastUpdate(selectedComplex)
  ]);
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
    outageHistory,
    summary
  };
}

/**
 * Roteia os endpoints de leitura do dashboard.
 * Retorna true quando a rota foi reconhecida.
 */
async function handleApiRequest(request, response, url, sendJson) {
  const application = /^\/api\/planning(?:\/|$)|^\/api\/availability(?:\/|$)/.test(url.pathname) ? 'PLANEJAMENTO'
    : /^\/api\/forced-outages(?:\/|$)/.test(url.pathname) ? 'FORCED_OUTAGES'
      : /^\/api\/risks(?:\/|$)/.test(url.pathname) ? 'CONTROLE_RISCOS'
        : url.pathname==='/api/forecast' ? 'KPIS' : null;
  let access = null;
  if (application) {
    access = await loadAuthorization(request.auth);
    assertPermission(access,application);
    if (url.searchParams.get('plant')) assertPermission(access,application,'VISUALIZAR',url.searchParams.get('plant'));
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
        plantId: url.searchParams.get('plant'),
        unitId: url.searchParams.get('unit'),
        typeId: url.searchParams.get('type'),
        year: url.searchParams.get('year')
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
      await assertRecord(access,application,'EDITAR','planning',planningMatch[1]);
      const payload = await readJsonBody(request);
      await assertRecord(access,application,'EDITAR','unit',payload.unitId);
      const item = await updatePlanning(planningMatch[1], payload,allowedPlants(access,application,'EDITAR'));
      sendJson(response, 200, { item });
      return true;
    }
    sendJson(response, 405, { error: 'Método não permitido para planejamentos.' });
    return true;
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'A API aceita apenas consultas GET.' });
    return true;
  }

  const routes = {
    '/api/risks': () => listRisks({ allowedPlantIds:allowedPlants(access,application), plant: url.searchParams.get('plant'), year: url.searchParams.get('year'), report: url.searchParams.get('report'), status: url.searchParams.get('status'), specialty: url.searchParams.get('specialty') }),
    '/api/forecast': () => listForecast(url.searchParams.get('year'),allowedPlants(access,application)),
    '/api/availability/schedules': () => listAvailabilitySchedules({ year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), unit: url.searchParams.get('unit') }),
    '/api/forced-outages': () => listForcedOutages({ allowedPlantIds:allowedPlants(access,application), complex: url.searchParams.get('complex'), plant: url.searchParams.get('plant'), unit: url.searchParams.get('unit'), validated: url.searchParams.get('validated'), countedCTG: url.searchParams.get('countedCTG') }),
    '/api/availability': () => listAvailability({ allowedPlantIds:allowedPlants(access,application), year: url.searchParams.get('year'), plant: url.searchParams.get('plant'), byUnit: url.searchParams.get('byUnit') === 'true' }),
    '/api/dashboard': () => getSelectedDashboard(url.searchParams.get('plant'), url.searchParams.get('date')),
    '/api/executive': () => getExecutiveDashboard(url.searchParams.get('complex')),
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
      const [items, complexes] = await Promise.all([listActiveUhes(), listActiveComplexes()]);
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
