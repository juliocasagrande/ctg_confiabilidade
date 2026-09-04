const dashboard = require('../data/uhe');
const executive = require('../data/index');
const {
  listActiveUhes,
  listActiveComplexes,
  listActiveCapacityByPrefix
} = require('../repositories/uheRepository');
const {
  listCurrentYearAvailabilityProjection,
  listExecutiveKpis,
  listForcedOutageHistory,
  listPlantPerformance,
  listPeriodSummary
} = require('../repositories/performanceRepository');
const {
  listConfiguredUhes,
  listUheCompanies,
  getConfiguredUhePhoto,
  createConfiguredUhe,
  updateConfiguredUhe
} = require('../repositories/settingsRepository');
const {
  listConfiguredEmployees,
  listEmployeeCatalogs,
  getConfiguredEmployeePhoto,
  createConfiguredEmployee,
  updateConfiguredEmployee
} = require('../repositories/employeeSettingsRepository');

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

/** Cria uma visão de detalhe coerente com a usina selecionada no painel. */
function getSelectedDashboard(slug) {
  const selected = executive.plants.find((plant) => plant.slug === slug);
  if (!selected || selected.slug === 'jupia') return dashboard;

  const result = structuredClone(dashboard);
  result.meta.plant = `${selected.type} ${selected.name}`;
  result.meta.onsCode = selected.slug.slice(0, 3).toUpperCase();
  result.meta.city = 'Complexo CTG Brasil';
  result.profile[1].value = `${selected.power} MW`;
  result.profile[0].value = selected.type;
  result.profile[4].value = selected.modernization;
  result.kpis[0].value = `${selected.availability.toFixed(2).replace('.', ',')}%`;
  result.kpis[2].value = selected.energy;
  result.operational[5].value = `${selected.power} MW`;
  return result;
}

/** Combina os indicadores executivos com a capacidade instalada atual do banco. */
async function getExecutiveDashboard(complexName = '') {
  const selectedComplex = String(complexName || '').trim() || null;
  const [capacity, ctgCapacity, annualAvailability, kpis, ctgKpis, outageHistory, plants, summary] = await Promise.all([
    listActiveCapacityByPrefix(selectedComplex),
    listActiveCapacityByPrefix(),
    listCurrentYearAvailabilityProjection(selectedComplex),
    listExecutiveKpis(selectedComplex),
    selectedComplex ? listExecutiveKpis() : Promise.resolve(null),
    listForcedOutageHistory(selectedComplex),
    listPlantPerformance(selectedComplex),
    listPeriodSummary(selectedComplex)
  ]);
  const contextualKpis = kpis.map((kpi, index) => ({
    ...kpi,
    ...(ctgKpis?.[index] ? {
      ctgValue: ctgKpis[index].value,
      ctgSpark: ctgKpis[index].spark
    } : {})
  }));
  return {
    ...executive,
    meta: { ...executive.meta, complex: selectedComplex || 'Todos' },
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
    outageHistory,
    summary
  };
}

/**
 * Roteia os endpoints de leitura do dashboard.
 * Retorna true quando a rota foi reconhecida.
 */
async function handleApiRequest(request, response, url, sendJson) {
  if (url.pathname.startsWith('/api/settings/')) {
    return handleSettingsRequest(request, response, url, sendJson);
  }

  if (request.method !== 'GET') {
    sendJson(response, 405, { error: 'A API aceita apenas consultas GET.' });
    return true;
  }

  const routes = {
    '/api/dashboard': () => getSelectedDashboard(url.searchParams.get('plant') || 'jupia'),
    '/api/executive': () => getExecutiveDashboard(url.searchParams.get('complex')),
    '/api/uhes': async () => {
      const [items, complexes] = await Promise.all([listActiveUhes(), listActiveComplexes()]);
      return { items, complexes, total: items.length };
    },
    '/api/availability': () => dashboard.availability,
    '/api/generators': () => dashboard.generators,
    '/api/modernizations': () => dashboard.modernizations,
    '/api/health': () => ({ status: 'ok', timestamp: new Date().toISOString() })
  };

  const resolver = routes[url.pathname];
  if (!resolver) return false;

  sendJson(response, 200, await resolver());
  return true;
}

module.exports = { handleApiRequest };
