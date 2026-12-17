import { fetchWithRetry } from './http.js';

/**
 * Cliente HTTP do dashboard.
 * Mantém toda comunicação com o back-end isolada da camada de interface.
 */

const inFlightGets = new Map();

/** Busca um recurso JSON e converte falhas HTTP em erros legíveis (com deduplicação de GETs simultâneos). */
export async function getJson(endpoint, { signal, dedupe = true } = {}) {
  const canDedupe = dedupe && !signal;
  if (canDedupe && inFlightGets.has(endpoint)) {
    return inFlightGets.get(endpoint);
  }
  const reqPromise = (async () => {
    const response = await fetchWithRetry(endpoint, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      ...(signal ? { signal } : {})
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      const returnTo = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
      throw new Error('Sessão ausente ou expirada.');
    }
    if (!response.ok) throw new Error(data.error || `Falha ao consultar ${endpoint}: HTTP ${response.status}`);
    return data;
  })();
  if (canDedupe) {
    inFlightGets.set(endpoint, reqPromise);
    reqPromise.finally(() => {
      if (inFlightGets.get(endpoint) === reqPromise) inFlightGets.delete(endpoint);
    });
  }
  return reqPromise;
}

/** Retorna o conjunto completo de dados exibidos na visão geral. */
export function fetchDashboard() {
  const search = new URLSearchParams(window.location.search);
  const selectedPlant = search.get('plant') || 'jupia';
  const referenceDate = search.get('date');
  const query = new URLSearchParams({ plant: selectedPlant });
  if (referenceDate) query.set('date', referenceDate);
  return getJson(`/api/dashboard?${query}`);
}

/** Retorna os indicadores consolidados de todas as usinas. */
export function fetchExecutiveDashboard(complexName = '') {
  const query = complexName
    ? `?complex=${encodeURIComponent(complexName)}`
    : '';
  return getJson(`/api/executive${query}`);
}

/** Retorna as UHEs ativas e os complexos distintos consultados no SQL Server. */
export function fetchActiveUhes() {
  return getJson('/api/uhes');
}

/** Retorna os indicadores da visão de UGs no contexto dos filtros selecionados. */
export function fetchUgDashboard(filters = {}) {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([name, value]) => {
    if (value !== null && value !== undefined && value !== '') query.set(name, value);
  });
  const suffix = query.size ? `?${query}` : '';
  return getJson(`/api/ug-dashboard${suffix}`);
}

/** Retorna os indicadores de manutenção (MPPs, SAP e backlog). */
export function fetchMaintenanceIndicators(filters = {}) {
  const query = new URLSearchParams();
  Object.entries(filters).forEach(([name, value]) => {
    for (const option of Array.isArray(value) ? value : [value]) {
      if (option !== null && option !== undefined && option !== '') query.append(name, option);
    }
  });
  const suffix = query.size ? `?${query}` : '';
  return getJson(`/api/maintenance-indicators${suffix}`);
}
