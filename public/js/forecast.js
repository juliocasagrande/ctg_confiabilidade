import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const goals = ['80%', '100%', '120%'];
const yearSelect = document.querySelector('#forecast-year');
const formatter = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
let requestId = 0;

/** Formata o valor original da view, preservando zero e distinguindo valores ausentes. */
function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? formatter.format(number) : '—';
}

/** Exibe apenas sigla/KPI, meses e metas; ORDEM e IDs nunca são colunas visíveis. */
function renderCard(key, items, year) {
  const table = document.querySelector(`#forecast-${key}-table`);
  const columns = [key === 'ctg' ? 'KPI' : 'UHE_SIGLA', ...months, ...goals];
  const head = document.createElement('tr');
  columns.forEach((column, index) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = index === 0 ? (key === 'ctg' ? 'KPI' : 'UHE') : (goals.includes(column) ? `Meta ${column}` : column);
    if (goals.includes(column)) cell.className = `forecast-goal${column === '80%' ? ' forecast-first-goal' : ''}`;
    head.append(cell);
  });
  table.tHead.replaceChildren(head);
  table.tBodies[0].replaceChildren(...items.map((item) => {
    const row = document.createElement('tr');
    columns.forEach((column, index) => {
      const cell = document.createElement(index === 0 ? 'th' : 'td');
      if (index === 0) cell.scope = 'row';
      cell.textContent = index === 0 ? (item[column] ?? '—') : formatValue(item[column]);
      if (goals.includes(column)) cell.className = `forecast-goal${column === '80%' ? ' forecast-first-goal' : ''}`;
      row.append(cell);
    });
    return row;
  }));
  table.caption.textContent = `Ano ${year} · ${items.length} registro(s)`;
  document.querySelector(`#forecast-${key}-status`).textContent = items.length ? '' : 'Nenhum registro encontrado para este ano.';
}

/** Atualiza os três cards juntos; respostas antigas não sobrescrevem o ano selecionado. */
async function loadForecast() {
  const current = ++requestId;
  const cards = ['fid', 'id', 'ctg'];
  cards.forEach((key) => {
    document.querySelector(`#forecast-${key}-status`).textContent = 'Carregando dados...';
    const table = document.querySelector(`#forecast-${key}-table`);
    table.tBodies[0].replaceChildren();
    table.caption.textContent = '';
    table.setAttribute('aria-busy', 'true');
  });
  try {
    const query = yearSelect.value ? `?${new URLSearchParams({ year: yearSelect.value })}` : '';
    const data = await getJson(`/api/forecast${query}`);
    if (current !== requestId) return;
    const years = [...new Set([data.currentYear, data.year, ...data.years].map(Number))].sort((a, b) => b - a);
    yearSelect.replaceChildren(...years.map((year) => new Option(year, year)));
    yearSelect.value = String(data.year);
    cards.forEach((key) => renderCard(key, data[key], data.year));
    document.querySelector('#forecast-update').textContent = new Date().toLocaleString('pt-BR');
  } catch (error) {
    if (current === requestId) cards.forEach((key) => {
      document.querySelector(`#forecast-${key}-status`).textContent = error.message || 'Não foi possível carregar os dados.';
    });
  } finally {
    if (current === requestId) cards.forEach((key) => document.querySelector(`#forecast-${key}-table`).setAttribute('aria-busy', 'false'));
  }
}

/** Inicializa sessão, ícones, menu móvel, filtro anual e atualização manual. */
async function init() {
  replaceLocalIcons();
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelector('#forecast-filters').addEventListener('submit', (event) => event.preventDefault());
  yearSelect.addEventListener('change', loadForecast);
  document.querySelector('#forecast-refresh').addEventListener('click', loadForecast);
  try {
    await Promise.all([initializeAuthenticatedPage(), loadForecast()]);
  } catch (error) {
    ['fid', 'id', 'ctg'].forEach((key) => { document.querySelector(`#forecast-${key}-status`).textContent = error.message; });
  }
}

void init();
