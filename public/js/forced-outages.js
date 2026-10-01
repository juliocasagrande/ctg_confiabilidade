import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';

const complex = document.querySelector('#outages-complex');
const plant = document.querySelector('#outages-plant');
const unit = document.querySelector('#outages-unit');
const status = document.querySelector('#outages-status');
let requestId = 0;

/** Reconstrói catálogos preservando escolhas válidas; UGs incluem a UHE no rótulo. */
function setOptions(select, items, allLabel) {
  const selected = select.value;
  select.replaceChildren(new Option(allLabel, ''), ...items.map((item) => new Option(
    item.plantShortName ? `${item.plantShortName} · ${item.name}` : item.name,
    item.id ?? item.name
  )));
  select.value = selected;
  if (select.selectedIndex < 0) select.value = '';
}

/** Preserva o horário operacional SQL, sem conversão para o fuso do navegador. */
function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toLocaleString('pt-BR', { timeZone: 'UTC' });
}

/** Renderiza apenas os campos de negócio da consulta, omitindo todos os IDs. */
function render(data) {
  const fields = ['complexName', 'plantShortName', 'unitName', 'started', 'finished', 'origin', 'condition', 'state', 'countedCTG', 'validated', 'comments'];
  const rows = data.items.map((item) => {
    const row = document.createElement('tr');
    fields.forEach((field) => {
      const cell = document.createElement('td');
      if (['started', 'finished'].includes(field)) {
        cell.textContent = formatDate(item[field]);
        cell.className = 'event-date';
      } else if (['countedCTG', 'validated'].includes(field)) {
        cell.textContent = Number(item[field]) ? 'Sim' : 'Não';
      } else {
        cell.textContent = item[field] ?? '—';
        if (field === 'comments') cell.className = 'event-comments';
      }
      row.append(cell);
    });
    return row;
  });
  document.querySelector('#outages-body').replaceChildren(...rows);
  document.querySelector('#outages-title').textContent = `Paradas Forçadas · ${data.year}`;
  document.querySelector('#outages-count').textContent = `${rows.length} registro(s)`;
  document.querySelector('#outages-update').textContent = new Date().toLocaleString('pt-BR');
  status.textContent = rows.length ? '' : 'Nenhuma parada forçada encontrada para os filtros selecionados.';
}

/** Consulta filtros dependentes e ignora respostas antigas durante mudanças rápidas. */
async function loadOutages() {
  const current = ++requestId;
  const query = new URLSearchParams();
  for (const [name, select] of [['complex', complex], ['plant', plant], ['unit', unit]]) {
    if (select.value) query.set(name, select.value);
  }
  status.textContent = 'Carregando paradas forçadas...';
  document.querySelector('#outages-body').replaceChildren();
  document.querySelector('#outages-count').textContent = '';
  try {
    const data = await getJson(`/api/forced-outages?${query}`);
    if (current !== requestId) return;
    setOptions(complex, data.complexes, 'Todos');
    setOptions(plant, data.plants, 'Todas');
    setOptions(unit, data.units, 'Todas');
    render(data);
  } catch (error) {
    if (current === requestId) status.textContent = error.message;
  }
}

/** Valida a sessão e associa menu, atualização e filtros em cascata. */
async function init() {
  replaceLocalIcons();
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelector('#outages-filters').addEventListener('submit', (event) => event.preventDefault());
  complex.addEventListener('change', () => { plant.value = ''; unit.value = ''; void loadOutages(); });
  plant.addEventListener('change', () => { unit.value = ''; void loadOutages(); });
  unit.addEventListener('change', loadOutages);
  document.querySelector('#outages-refresh').addEventListener('click', loadOutages);
  try { await initializeAuthenticatedPage(); await loadOutages(); }
  catch (error) { status.textContent = error.message; }
}

init();
