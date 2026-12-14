import { getJson } from './api.js';
import { normalizeScenario } from './fid-scenario-model.mjs';
import { readScenarioDraft, replaceScenarioUrl, scenarioContext, scenarioId, scenarioPage, updateScenarioLinks } from './fid-scenario-navigation.mjs';

const OPTIMIZED_KEY = 'fid-optimized-calendar:';

export function calendarToken() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function initializeCalendarPicker({
  data,
  plantSelect,
  scenarioSelect,
  onSelect,
  onStart,
  onError,
  allowPreview,
  defaultScenarioLabel = 'Planejamento SGI'
}) {
  const params = new URLSearchParams(window.location.search);
  const requested = scenarioContext(params);
  let draft = readScenarioDraft(requested, data);
  let calendar = null;
  let scenario = null;
  let message = '';
  let catalog = [];
  try {
    const { items } = await getJson('/api/fid-simulator/scenarios', { dedupe: false });
    catalog = items || [];
  } catch (error) {
    message = `Não foi possível listar os cenários. ${error.message}`;
  }
  try {
    if (allowPreview) calendar = readOptimizedCalendar(params, data);
  } catch (error) {
    message = error.message;
  }

  async function loadSaved(id) {
    const response = await getJson(`/api/fid-simulator/scenarios/${id}`, { dedupe: false });
    const item = normalizeScenario(response.item ?? response, data);
    if (!data.usinas.some(({ cod_ceg }) => cod_ceg === item.cod_ceg)) throw new Error('A usina do cenário está indisponível.');
    return item;
  }

  try {
    scenario = draft ? normalizeScenario({ ...draft, id: requested.id }, data) : requested.id ? await loadSaved(requested.id) : null;
    if (requested.draft && !draft) message = 'Rascunho indisponível nesta aba. A fonte disponível foi carregada.';
  } catch (error) {
    message = `Cenário indisponível. ${error.message}`;
  }

  function show() {
    const ceg = plantSelect.value;
    const options = [new Option(defaultScenarioLabel, '')];
    if (draft?.cod_ceg === ceg) options.push(new Option(`Rascunho · ${draft.nome}`, 'draft'));
    if (calendar?.ceg === ceg) options.push(new Option(`Otimizado · ${calendar.name}`, 'optimized'));
    for (const item of catalog) {
      if ((item.cod_ceg || item.config?.cod_ceg) !== ceg
        && !data.usinas.some((plant) => plant.cod_ceg === ceg && Number(plant.plantId) === Number(item.plantId))) continue;
      if (scenarioId(item.id)) options.push(new Option(item.nome, String(item.id)));
    }
    if (scenario?.id && !options.some(({ value }) => value === String(scenario.id))) {
      options.push(new Option(scenario.nome, String(scenario.id)));
    }
    scenarioSelect.replaceChildren(...options);
    scenarioSelect.value = calendar ? 'optimized' : draft ? 'draft' : String(scenario?.id ?? '');
    const context = { ceg, id: scenario?.id, draft: draft ? requested.draft : null, optimized: calendar ? requested.optimized : null };
    replaceScenarioUrl(context);
    updateScenarioLinks(context);
    return onSelect({ scenario, context, calendar });
  }

  plantSelect.replaceChildren(...data.usinas.map((plant) => new Option(plant.usina, plant.cod_ceg)));
  plantSelect.value = calendar?.ceg || scenario?.cod_ceg
    || (data.usinas.some(({ cod_ceg }) => cod_ceg === requested.ceg) ? requested.ceg : data.usinas[0].cod_ceg);
  plantSelect.addEventListener('change', () => {
    draft = calendar = scenario = null;
    void show();
  });
  scenarioSelect.addEventListener('change', async () => {
    const selected = scenarioSelect.value;
    const id = scenarioId(selected);
    plantSelect.disabled = scenarioSelect.disabled = true;
    onStart();
    try {
      const next = selected === 'draft' && draft
        ? normalizeScenario({ ...draft, id: requested.id }, data)
        : id ? await loadSaved(id) : null;
      if (next && next.cod_ceg !== plantSelect.value) throw new Error('O cenário pertence a outra usina.');
      if (selected !== 'draft') draft = null;
      calendar = null;
      scenario = next;
      await show();
    } catch (error) {
      await show();
      onError(error.message);
    } finally {
      plantSelect.disabled = scenarioSelect.disabled = false;
    }
  });
  await show();
  if (message) onError(message);
}

export function storeOptimizedCalendar(payload) {
  const token = calendarToken();
  sessionStorage.setItem(`${OPTIMIZED_KEY}${token}`, JSON.stringify(payload));
  return scenarioPage('/fid-stochastic.html', { ...payload.context, ceg: payload.ceg, optimized: token });
}

export function readOptimizedCalendar(params, data) {
  const token = params.get('optimized');
  if (!token) return null;
  const calendar = JSON.parse(sessionStorage.getItem(`${OPTIMIZED_KEY}${token}`) || 'null');
  if (calendar?.ceg !== params.get('ceg')
      || !data.usinas.some(({ cod_ceg }) => cod_ceg === calendar.ceg)
      || !Array.isArray(calendar.original) || !Array.isArray(calendar.optimized)) {
    throw new Error('Rascunho do calendário otimizado indisponível nesta aba.');
  }
  return calendar;
}
