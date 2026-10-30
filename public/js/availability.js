import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';
import { buildAvailabilityChartData, createAvailabilityCharts } from './availability-charts.js';

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const yearSelect = document.querySelector('#availability-year');
const currentYear = new Date().getFullYear();
const plantSelect = document.querySelector('#availability-plant');
const byUnitCheckbox = document.querySelector('#availability-by-unit');
const status = document.querySelector('#availability-status');
let requestId = 0;
let scheduleRequestId = 0;
let charts;
const schedulesPage = document.querySelector('#availability-schedules-page');
let overviewPosition = { x: 0, y: 0, focus: null };
const scheduleColumns = [
  ['UG', 'UG'], ['CLASSIFICACAO', 'Classificação'],
  ['TIPO', 'Tipo'], ['DESCRICAO_COMPLETA', 'Descrição'], ['STATUS', 'Status'],
  ['OBSERVACAO', 'Observação'], ['INICIO', 'Início'], ['TERMINO', 'Término'], 
  ['DURACAO_DIAS', 'Duração (dias)'], ['EXPURGO_HORAS', 'Expurgo (h)'], 
  ['INDISP_HORAS', 'Indisp. (h)']
];

/** Restaura a tela anterior sem consultar novamente nem reconstruir filtros e tabela. */
function returnToAvailability() {
  ++scheduleRequestId;
  schedulesPage.hidden = true;
  document.querySelector('#availability-header').hidden = false;
  document.querySelector('#availability-overview').hidden = false;
  charts?.resize();
  overviewPosition.focus?.focus({ preventScroll: true });
  window.scrollTo(overviewPosition.x, overviewPosition.y);
}

/** Formata datas SQL sem deslocar o dia por conversões de fuso horário. */
function formatScheduleValue(key, value) {
  if (value === null || value === undefined) return '—';
  if (['INICIO', 'TERMINO'].includes(key)) {
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  }
  if (['POTENCIA', 'DURACAO_DIAS', 'EXPURGO_HORAS', 'INDISP_HORAS'].includes(key)) return formatNumber(value);
  return String(value);
}

/** Abre tela de programações por UHE/UG e ano, preservando a tela anterior no DOM. */
async function openSchedules(item, byUnit) {
  const current = ++scheduleRequestId;
  const dialogStatus = document.querySelector('#availability-schedules-status');
  document.querySelector('#availability-schedules-title').textContent = `Programação · ${item.UHE}${byUnit ? ` / ${item.UG}` : ''} · ${item.ANO}`;
  document.querySelector('#availability-schedules-body').replaceChildren();
  const head = document.createElement('tr');
  scheduleColumns.forEach(([, label]) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    head.append(cell);
  });
  document.querySelector('#availability-schedules-head').replaceChildren(head);
  dialogStatus.textContent = 'Carregando Atividades Programadas...';
  overviewPosition = { x: window.scrollX, y: window.scrollY, focus: document.activeElement };
  document.querySelector('#availability-header').hidden = true;
  document.querySelector('#availability-overview').hidden = true;
  schedulesPage.hidden = false;
  document.querySelector('#availability-schedules-title').focus();
  window.scrollTo(0, 0);
  const query = new URLSearchParams({ year: item.ANO, plant: item.UHE_ID });
  if (byUnit) query.set('unit', item.UG_ID);
  try {
    const data = await getJson(`/api/availability/schedules?${query}`);
    if (current !== scheduleRequestId || schedulesPage.hidden) return;
    const rows = data.items.map((schedule) => {
      const row = document.createElement('tr');
      scheduleColumns.forEach(([key]) => {
        const cell = document.createElement('td');
        cell.textContent = formatScheduleValue(key, schedule[key]);
        row.append(cell);
      });
      return row;
    });
    document.querySelector('#availability-schedules-body').replaceChildren(...rows);
    dialogStatus.textContent = rows.length ? `${rows.length} atividade(s) programada(s)` : 'Nenhuma atividade programada encontrada para esta seleção.';
  } catch (error) {
    if (current === scheduleRequestId && !schedulesPage.hidden) dialogStatus.textContent = error.message || 'Não foi possível carregar as atividades programadas.';
  }
}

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

/** Exibe UHE no consolidado ou UG em seu lugar no detalhe; abre programações por clique/teclado. */
function render(data) {
  const byUnit = data.mode === 'units';
  const columns = [
    byUnit ? ['UG', 'UG'] : ['UHE', 'UHE'], ['ANO', 'Ano'],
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
    row.tabIndex = 0;
    row.title = 'Abrir Atividades programadas desta linha (clique ou Enter)';
    row.setAttribute('aria-label', `Ver programação de ${item.UHE}${byUnit ? ` / ${item.UG}` : ''}, ${item.ANO}`);
    row.addEventListener('click', () => void openSchedules(item, byUnit));
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void openSchedules(item, byUnit);
      }
    });
    columns.forEach(([key]) => {
      const cell = document.createElement('td');
      cell.textContent = ['UHE', 'UG', 'ANO'].includes(key) ? (item[key] ?? '—') : formatNumber(item[key], key === 'DISPONIBILIDADE');
      row.append(cell);
    });
    return row;
  });
  document.querySelector('#availability-body').replaceChildren(...rows);
  document.querySelector('#availability-title').textContent = byUnit ? `Paradas Programadas por UG · ${plantSelect.selectedOptions[0].textContent}` : 'Consolidado por UHE';
  document.querySelector('#availability-count').textContent = `${rows.length} registro(s)`;
  status.textContent = rows.length ? '' : 'Nenhum registro encontrado para os filtros selecionados.';
  document.querySelector('#availability-update').textContent = new Date().toLocaleString('pt-BR');
}

/** Consulta filtros e preserva o ano atual no catálogo; ignora cargas antigas. */
async function loadAvailability() {
  if (!schedulesPage.hidden) returnToAvailability();
  ++scheduleRequestId;
  const current = ++requestId;
  charts.showLoading();
  status.textContent = 'Carregando dados...';
  document.querySelector('#availability-body').replaceChildren();
  document.querySelector('#availability-count').textContent = '';
  const query = new URLSearchParams();
  if (yearSelect.value) query.set('year', yearSelect.value);
  if (plantSelect.value) query.set('plant', plantSelect.value);
  if (plantSelect.value && byUnitCheckbox.checked) query.set('byUnit', 'true');
  const selection = {
    year: yearSelect.value, plant: plantSelect.value,
    plantName: plantSelect.selectedOptions[0].textContent
  };
  const unitQuery = new URLSearchParams(query);
  unitQuery.set('byUnit', 'true');
  try {
    const tableRequest = getJson(`/api/availability?${query}`);
    // Os gráficos por UG independem do modo de exibição escolhido para a tabela.
    const chartRequest = selection.year && selection.plant && !byUnitCheckbox.checked
      ? getJson(`/api/availability?${unitQuery}`) : tableRequest;
    const [tableResult, chartResult] = await Promise.allSettled([tableRequest, chartRequest]);
    if (current !== requestId) return;
    if (tableResult.status === 'rejected') throw tableResult.reason;
    const data = tableResult.value;
    const years = [...new Set([currentYear, ...data.years.map(Number)])].sort((a, b) => b - a);
    setOptions(yearSelect, years.map((year) => ({ id: year, name: year })), 'Todos');
    setOptions(plantSelect, data.plants, 'Todas');
    updateUnitToggle();
    render(data);
    if (chartResult.status === 'fulfilled') charts.render(buildAvailabilityChartData(chartResult.value.items, selection));
    else charts.showError();
  } catch (error) {
    if (current === requestId) {
      charts.showError();
      status.textContent = error.message || 'Não foi possível carregar as paradas programadas.';
    }
  }
}

/** Seleciona o ano atual, associa filtros e navegação e valida a sessão antes da carga. */
async function init() {
  charts = createAvailabilityCharts();
  yearSelect.add(new Option(currentYear, currentYear));
  yearSelect.value = String(currentYear);
  replaceLocalIcons();
  document.querySelector('#availability-schedules-back').addEventListener('click', returnToAvailability);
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
    charts.showError();
    status.textContent = error.message;
  }
}

init();
