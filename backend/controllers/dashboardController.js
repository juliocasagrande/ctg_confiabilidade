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
