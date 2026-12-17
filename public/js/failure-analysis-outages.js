import { getJson } from './api.js';
import { canAccess } from './auth-session.js?v=20261216-outages';

const complex = document.querySelector('#outages-complex');
const plant = document.querySelector('#outages-plant');
const unit = document.querySelector('#outages-unit');
const state = document.querySelector('#outages-state');
const defectType = document.querySelector('#outages-defect-type');
const validated = document.querySelector('#outages-validated');
const countedCTG = document.querySelector('#outages-counted-ctg');
const status = document.querySelector('#outages-status');
let requestId = 0;
let listYear;
let currentItems = [];
let openEvent;

const yesNo = (value) => Number(value) ? 'Sim' : 'Não';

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

/** Formata os indicadores SQL em pt-BR, preservando zeros e a precisão da consulta. */
function formatIndicator(value, decimals) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number)
    ? number.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : '—';
}

/** Gera CSV compatível com Excel em português, preservando acentos e textos multilinha. */
function buildOutagesCsv(headers, rows) {
  const cell = (value) => {
    let text = String(value ?? '');
    // Evita interpretar textos do cadastro como fórmulas em planilhas.
    if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  return '\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(';')).join('\r\n') + '\r\n';
}

function serializeOutagesCsv(items) {
  const headers = [
    'UHE', 'UG', 'Início', 'Término', 'Indisponibilidade (h)', 'Impacto na disponibilidade (%)',
    'Estado', 'Contabilizado CTG', 'Validado', 'Comentários', 'Causa Raiz', 'Equipamento', 'Tipo de defeito', 'ROP'
  ];
  const rows = items.map(item => [
    item.plantShortName ?? '—', item.unitName ?? '—', formatDate(item.started), formatDate(item.finished),
    formatIndicator(item.unavailabilit, 2), formatIndicator(item.impactToAvailability, 8), item.state ?? '—',
    yesNo(item.countedCTG), yesNo(item.validated), item.occurrence ?? '—', item.rootCause ?? '—',
    item.equipment ?? '—', item.defectTypeId ?? '—', item.ropNumber || '—'
  ]);
  return buildOutagesCsv(headers, rows);
}

/** Exporta os registros selecionados pelos filtros e preserva as colunas do CSV. */
function exportOutagesCsv() {
  if (!currentItems.length || document.querySelector('#outages-export').disabled) return;
  const blob = new Blob([serializeOutagesCsv(currentItems)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `paradas-forcadas-${listYear}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function textElement(tag, text, className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

function flagCell(value) {
  const cell = document.createElement('td');
  const label = yesNo(value);
  cell.append(textElement('span', label, label === 'Sim' ? 'fa-pill fa-pill-ok' : 'fa-mini-tag'));
  return cell;
}

function descriptionCell(item) {
  const cell = document.createElement('td');
  cell.className = 'fa-desc-cell';
  const description = textElement('div', item.occurrence || '—', 'fa-desc-clamp');
  description.title = description.textContent;
  cell.append(description);
  if (!item.ropNumber) return cell;

  if (item.ropLink) {
    try {
      const url = new URL(item.ropLink, window.location.href);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        const link = textElement('a', `${item.ropNumber} ↗`, 'fa-rop-link');
        link.href = url.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        cell.append(link);
        return cell;
      }
    } catch { /* Mostra o número quando o endereço do ROP é inválido. */ }
  }
  cell.append(textElement('span', item.ropNumber, 'fa-mini-tag'));
  return cell;
}

function render(data) {
  listYear = data.year;
  currentItems = data.items;
  const body = document.createDocumentFragment();
  for (const item of currentItems) {
    const row = document.createElement('tr');
    const unitCell = document.createElement('td');
    unitCell.append(textElement('strong', item.plantShortName ?? '—'), ` · ${item.unitName ?? '—'}`);
    const typeCell = document.createElement('td');
    const typeClass = ['DAU', 'DEM', 'DUR'].includes(item.state) ? item.state.toLowerCase() : '';
    typeCell.append(textElement('span', item.state ?? '—', `fa-mini-tag ${typeClass}`));
    row.append(
      textElement('td', formatDate(item.started)), unitCell, typeCell, textElement('td', formatDate(item.finished)),
      textElement('td', formatIndicator(item.unavailabilit, 2), 'num'),
      textElement('td', formatIndicator(item.impactToAvailability, 8), 'num'),
      textElement('td', item.equipment ?? '—'), textElement('td', item.defectTypeId ?? '—'),
      textElement('td', item.rootCause ?? '—'), flagCell(item.countedCTG), flagCell(item.validated), descriptionCell(item)
    );
    const actions = document.createElement('td');
    if (canAccess('FORCED_OUTAGES', 'EDITAR', item.plantId) || canAccess('ENGENHARIA', 'EDITAR', item.plantId, 'ANALISE_FALHAS')) {
      row.className = 'fa-event-row';
      row.title = 'Editar evento';
      row.addEventListener('click', event => {
        if (!event.target.closest('a[href]')) void openEvent(item);
      });
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'fa-row-action';
      edit.textContent = 'Editar';
      edit.setAttribute('aria-label', `Editar evento de ${item.unitName} em ${formatDate(item.started)}`);
      actions.append(edit);
    } else {
      actions.append(textElement('span', '—', 'fa-mini-tag'));
    }
    row.append(actions);
    body.append(row);
  }
  if (!currentItems.length) {
    const row = document.createElement('tr');
    const cell = textElement('td', 'Nenhuma parada forçada encontrada para os filtros selecionados.', 'fa-empty');
    cell.colSpan = document.querySelector('#outages-columns').cells.length;
    row.append(cell);
    body.append(row);
  }
  document.querySelector('#outages-body').replaceChildren(body);
  if (!document.querySelector('#outages-body').hidden) document.querySelector('#events-title').textContent = `Paradas Forçadas · ${data.year}`;
  document.querySelector('#outages-count').textContent = `${data.items.length} registro(s)`;
  document.querySelector('#outages-update').textContent = `Atualizado em ${new Date().toLocaleString('pt-BR')}`;
  status.textContent = '';
}

function setLoading(loading) {
  document.querySelector('#outages-results').setAttribute('aria-busy', String(loading));
  document.querySelector('#outages-export').disabled = loading || !currentItems.length;
}

/** Consulta filtros dependentes e ignora respostas antigas durante mudanças rápidas. */
export async function loadOutages() {
  const current = ++requestId;
  setLoading(true);
  const query = new URLSearchParams();
  for (const [name, select] of [['complex', complex], ['plant', plant], ['unit', unit], ['state', state], ['defectType', defectType], ['validated', validated], ['countedCTG', countedCTG]]) {
    if (select.value) query.set(name, select.value);
  }
  status.textContent = 'Carregando paradas forçadas...';
  currentItems = [];
  document.querySelector('#outages-body').replaceChildren();
  document.querySelector('#outages-count').textContent = '';
  document.querySelector('#outages-update').textContent = '';
  try {
    const data = await getJson(`/api/failure-analysis/current-year?${query}`, { dedupe: false });
    if (current !== requestId) return;
    setOptions(complex, data.complexes, 'Todos');
    setOptions(plant, data.plants, 'Todas');
    setOptions(unit, data.units, 'Todas');
    setOptions(defectType, data.defectTypes.map(item => ({ id: item.id, name: `${item.id} - ${item.name}` })), 'Todos');
    render(data);
  } catch (error) {
    if (current === requestId) status.textContent = error.message;
  } finally {
    if (current === requestId) setLoading(false);
  }
}

export function bindOutages(onOpenEvent) {
  openEvent = onOpenEvent;
  document.querySelector('#outages-filters').addEventListener('submit', (event) => event.preventDefault());
  complex.addEventListener('change', () => { plant.value = ''; unit.value = ''; void loadOutages(); });
  plant.addEventListener('change', () => { unit.value = ''; void loadOutages(); });
  unit.addEventListener('change', loadOutages);
  state.addEventListener('change', loadOutages);
  defectType.addEventListener('change', loadOutages);
  validated.addEventListener('change', loadOutages);
  countedCTG.addEventListener('change', loadOutages);
  document.querySelector('#outages-refresh').addEventListener('click', loadOutages);
  document.querySelector('#outages-export').addEventListener('click', exportOutagesCsv);
}
