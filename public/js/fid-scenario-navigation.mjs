const DRAFT_PREFIX = 'fid-scenario-draft:';
const DRAFT_DESTINATIONS = new Set([
  '/fid-simulator.html', '/fid-scenario-planning.html', '/fid-stochastic.html', '/fid-calendar-optimizer.html'
]);

export function scenarioId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function scenarioPage(path, { ceg, id, draft, optimized } = {}) {
  const params = new URLSearchParams();
  if (ceg) params.set('ceg', ceg);
  if (scenarioId(id)) params.set('scenario', id);
  if (draft && DRAFT_DESTINATIONS.has(path)) params.set('draft', draft);
  if (optimized && path === '/fid-stochastic.html') params.set('optimized', optimized);
  return `${path}${params.size ? `?${params}` : ''}`;
}

export function scenarioContext(params) {
  return { ceg: params.get('ceg'), id: scenarioId(params.get('scenario')), draft: params.get('draft'), optimized: params.get('optimized') };
}

export function updateScenarioLinks(context = {}) {
  for (const link of document.querySelectorAll('a[data-fid-page], a[data-sim-scenario-link], a[data-fid-stochastic], a[data-fid-optimizer], .sim-nav-parent[href^="/fid-simulator.html"]')) {
    link.href = scenarioPage(link.pathname, context);
  }
}

export function replaceScenarioUrl(context) {
  window.history.replaceState(window.history.state, '', scenarioPage(window.location.pathname, context));
}

export function storeScenarioDraft(scenario) {
  const token = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  sessionStorage.setItem(`${DRAFT_PREFIX}${token}`, JSON.stringify(scenario));
  return token;
}

export function readScenarioDraft({ draft, ceg }, data) {
  if (!draft) return null;
  try {
    const scenario = JSON.parse(sessionStorage.getItem(`${DRAFT_PREFIX}${draft}`) || 'null');
    if (scenario && (!ceg || scenario.cod_ceg === ceg) && data.usinas.some((plant) => plant.cod_ceg === scenario.cod_ceg)) {
      return scenario;
    }
  } catch {
    // O cenário salvo ainda pode ser carregado pela URL.
  }
  return null;
}

export function bindScenarioDraftLinks(readContext, readDraft) {
  let cached;
  const prepare = (event) => {
    const link = event.target.closest('a[data-fid-page], a[data-sim-scenario-link], a[data-fid-stochastic], a[data-fid-optimizer], .sim-nav-parent');
    if (!link || !DRAFT_DESTINATIONS.has(link.pathname)) return;
    const context = readContext();
    try {
      const scenario = readDraft();
      if (scenario) {
        const signature = JSON.stringify(scenario);
        if (cached?.signature !== signature) cached = { signature, token: storeScenarioDraft(scenario) };
        context.draft = cached.token;
      }
    } catch {
      // Preserva o destino do cenário salvo caso o armazenamento esteja indisponível.
    }
    link.href = scenarioPage(link.pathname, context);
  };
  document.addEventListener('click', prepare);
  document.addEventListener('auxclick', prepare);
}
