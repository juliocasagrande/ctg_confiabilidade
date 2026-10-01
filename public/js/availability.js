import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const yearSelect = document.querySelector('#availability-year');
const plantSelect = document.querySelector('#availability-plant');
const byUnitCheckbox = document.querySelector('#availability-by-unit');
const status = document.querySelector('#availability-status');
let requestId = 0;

/** Exibe e habilita Listar por UG com UHE selecionada; em Todas, oculta e desmarca. */
function updateUnitToggle() {
  const hasPlant = Boolean(plantSelect.value);
  document.querySelector('#availability-unit-toggle').hidden = !hasPlant;
  byUnitCheckbox.disabled = !hasPlant;
  if (!hasPlant) byUnitCheckbox.checked = false;
}

/** Reconstrói um catálogo de opções com rótulos seguros e preserva a seleção atual. */
function setOptions(select, items, allLabel) {
  const selected = select.value;
  select.replaceChildren(new Option(allLabel, ''), ...items.map((item) => new Option(item.name, item.id)));
  select.value = selected;
}

/** Formata números em pt-BR com duas casas, sufixo percentual opcional e — para nulos. */
function formatNumber(value, percent = false) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (percent ? '%' : '');
}

/** Renderiza o consolidado ou as UGs conforme mode, contagem e horário da última carga. */
function render(data) {
  const byUnit = data.mode === 'units';
  const columns = [
    ['UHE', 'UHE'], ...(byUnit ? [['UG', 'UG']] : []), ['ANO', 'Ano'],
    ...months.map((month) => [month, month]),
    ['TotalHorasAno', 'Horas do ano'], ['INDISPONIBILIDADE', 'Indisponibilidade (h)'], ['DISPONIBILIDADE', 'Disponibilidade (%)']
  ];
  const headRow = document.createElement('tr');
  columns.forEach(([, label]) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    headRow.append(th);
  });
  document.querySelector('#availability-head').replaceChildren(headRow);
  const rows = data.items.map((item) => {
    const row = document.createElement('tr');
    columns.forEach(([key]) => {
      const cell = document.createElement('td');
      cell.textContent = ['UHE', 'UG', 'ANO'].includes(key) ? (item[key] ?? '—') : formatNumber(item[key], key === 'DISPONIBILIDADE');
      row.append(cell);
    });
    return row;
  });
  document.querySelector('#availability-body').replaceChildren(...rows);
  document.querySelector('#availability-title').textContent = byUnit ? `Disponibilidade por UG · ${plantSelect.selectedOptions[0].textContent}` : 'Consolidado por UHE';
  document.querySelector('#availability-count').textContent = `${rows.length} registro(s)`;
  status.textContent = rows.length ? '' : 'Nenhum registro encontrado para os filtros selecionados.';
  document.querySelector('#availability-update').textContent = new Date().toLocaleString('pt-BR');
}

/** Consulta os filtros atuais, atualiza catálogos e ignora respostas de cargas anteriores. */
async function loadAvailability() {
  const current = ++requestId;
  status.textContent = 'Carregando dados...';
  document.querySelector('#availability-body').replaceChildren();
  document.querySelector('#availability-count').textContent = '';
  const query = new URLSearchParams();
  if (yearSelect.value) query.set('year', yearSelect.value);
  if (plantSelect.value) query.set('plant', plantSelect.value);
  if (plantSelect.value && byUnitCheckbox.checked) query.set('byUnit', 'true');
  try {
    const data = await getJson(`/api/availability?${query}`);
    if (current !== requestId) return;
    setOptions(yearSelect, data.years.map((year) => ({ id: year, name: year })), 'Todos');
    setOptions(plantSelect, data.plants, 'Todas');
    updateUnitToggle();
    render(data);
  } catch (error) {
    if (current === requestId) status.textContent = error.message || 'Não foi possível carregar a disponibilidade.';
  }
}

/** Associa filtros, checkbox, atualização e menu; valida a sessão antes da primeira carga. */
async function init() {
  replaceLocalIcons();
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelector('#availability-filters').addEventListener('submit', (event) => event.preventDefault());
  yearSelect.addEventListener('change', loadAvailability);
  plantSelect.addEventListener('change', () => {
    updateUnitToggle();
    void loadAvailability();
  });
  byUnitCheckbox.addEventListener('change', loadAvailability);
  document.querySelector('#availability-refresh').addEventListener('click', loadAvailability);
  try {
    await initializeAuthenticatedPage();
    await loadAvailability();
  } catch (error) {
    status.textContent = error.message;
  }
}

init();
