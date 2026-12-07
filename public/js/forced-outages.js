import { getJson } from './api.js';
import { initializeAuthenticatedPage, canAccess } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';

const complex = document.querySelector('#outages-complex');
const plant = document.querySelector('#outages-plant');
const unit = document.querySelector('#outages-unit');
const state = document.querySelector('#outages-state');
const defectType = document.querySelector('#outages-defect-type');
const validated = document.querySelector('#outages-validated');
const countedCTG = document.querySelector('#outages-counted-ctg');
const status = document.querySelector('#outages-status');
let requestId = 0;
let editingEventId = null;
let openingId = 0;
let listYear = new Date().getFullYear();
const dialog = document.querySelector('#outage-dialog');
const form = document.querySelector('#outage-form');

/** Abre a edição com datas e NUMERO_ONS somente leitura e catálogos do banco. */
async function openEdit(event) {
  if (!canAccess('FORCED_OUTAGES','EDITAR',event.plantId)) return;
  const eventId = event.Id;
  const current = ++openingId;
  const feedback = document.querySelector('#outage-form-status');
  const save = document.querySelector('#outage-save');
  editingEventId = null;
  form.reset();
  form.elements.namedItem('started').value = formatDate(event.started);
  form.elements.namedItem('finished').value = formatDate(event.finished);
  form.elements.namedItem('sagerNumber').value = event.sagerNumber ?? '';
  form.elements.namedItem('CONTABILIZADO_CTG').value = Number(event.countedCTG) ? '1' : '0';
  document.querySelector('#outage-event-summary').textContent = `${event.plantShortName} · ${event.unitName}`;
  for (const field of ['ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'TIPO_DEFEITO']) {
    form.elements.namedItem(field).replaceChildren(new Option('Carregando...', ''));
  }
  feedback.textContent = 'Carregando dados do evento...';
  save.disabled = true;
  if (!dialog.open) dialog.showModal();
  try {
    const data = await getJson(`/api/forced-outages/${eventId}`);
    if (current !== openingId || !dialog.open) return;
    const item = data.item;
    for (const [field, catalog, required] of [
      ['ESTADO_ID', 'states', false], ['CAUSA_RAIZ_TIPO_ID', 'causes', true],
      ['SISTEMA_ID', 'systems', true], ['EQUIPAMENTO_ID', 'equipment', false], ['MODO_FALHA_ID', 'failureModes', false],
      ['TIPO_DEFEITO', 'defectTypes', false]
    ]) {
      const select = form.elements.namedItem(field);
      select.replaceChildren(new Option(required ? 'Selecione' : 'Não informado', ''), ...data.catalogs[catalog].map(option => new Option(
        catalog === 'defectTypes' ? `${option.id} - ${option.name}` : option.name,
        option.id
      )));
    }
    for (const field of ['ESTADO_ID', 'CAUSA_RAIZ_TIPO_ID', 'SISTEMA_ID', 'EQUIPAMENTO_ID', 'MODO_FALHA_ID', 'TIPO_DEFEITO', 'CHT_FALHA', 'OCORRENCIA', 'CAUSA_RAIZ', 'FATOR_CONTRIBUINTE', 'ROP_NUMERO', 'ROP_LINK']) {
      form.elements.namedItem(field).value = item[field] ?? '';
    }
    form.elements.namedItem('CONTABILIZADO_CTG').value = Number(item.CONTABILIZADO_CTG) ? '1' : '0';
    form.elements.namedItem('started').value = formatDate(item.started);
    form.elements.namedItem('finished').value = formatDate(item.finished);
    form.elements.namedItem('sagerNumber').value = item.sagerNumber ?? '';
    document.querySelector('#outage-event-summary').textContent = `${item.plantShortName} · ${item.unitName}`;
    editingEventId = eventId;
    feedback.textContent = item.ID ? '' : 'Preencha a classificação para cadastrar a análise deste evento.';
    save.disabled = false;
  } catch (error) {
    if (current === openingId) feedback.textContent = error.message;
  }
}

/** Salva somente campos editáveis; datas e vínculo são impostos pelo servidor. */
async function saveEdit(event) {
  event.preventDefault();
  if (!editingEventId) return;
  const button = document.querySelector('#outage-save');
  const feedback = document.querySelector('#outage-form-status');
  button.disabled = true;
  feedback.textContent = 'Salvando...';
  const payload = Object.fromEntries(new FormData(form));
  for (const field of ['started', 'finished', 'sagerNumber']) delete payload[field];
  try {
    const response = await fetch(`/api/forced-outages/${editingEventId}`, {
      method: 'PUT', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      window.location.replace(`/login.html?returnTo=${encodeURIComponent(window.location.pathname)}`);
      throw new Error('Sessão ausente ou expirada.');
    }
    if (!response.ok) throw new Error(data.error || 'Não foi possível salvar a parada forçada.');
    dialog.close();
    await loadOutages();
  } catch (error) { feedback.textContent = error.message; }
  finally { button.disabled = false; }
}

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

/** Exporta os registros exibidos com os filtros atuais, sem a coluna de ações. */
function exportOutagesCsv() {
  if (document.querySelector('#outages-export').disabled) return;
  const rows = Array.from(document.querySelectorAll('#outages-body tr'), row =>
    Array.from(row.cells).slice(0, -1).map(cell => cell.textContent));
  if (!rows.length) return;
  const headers = Array.from(document.querySelectorAll('.outages-table thead th')).slice(0, -1).map(cell => cell.textContent);
  const blob = new Blob([buildOutagesCsv(headers, rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `paradas-forcadas-${listYear}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Renderiza ocorrência, indicadores e ROP antes das ações; omite IDs, origem e condição. */
function render(data) {
  listYear = data.year;
  const fields = ['plantShortName', 'unitName', 'started', 'finished', 'unavailabilit', 'impactToAvailability', 'state', 'countedCTG', 'validated', 'occurrence', 'rootCause', 'equipment', 'defectTypeId', 'ropNumber'];
  const rows = data.items.map((item) => {
    const row = document.createElement('tr');
    fields.forEach((field) => {
      const cell = document.createElement('td');
      if (['started', 'finished'].includes(field)) {
        cell.textContent = formatDate(item[field]);
        cell.className = 'event-date';
      } else if (['countedCTG', 'validated'].includes(field)) {
        cell.textContent = Number(item[field]) ? 'Sim' : 'Não';
      } else if (['unavailabilit', 'impactToAvailability'].includes(field)) {
        cell.textContent = formatIndicator(item[field], field === 'unavailabilit' ? 2 : 8);
      } else if (field === 'ropNumber') {
        cell.textContent = item.ropNumber || '—';
        if (item.ropLink && item.ropNumber) {
          try {
            const url = new URL(item.ropLink, window.location.href);
            if (['http:', 'https:'].includes(url.protocol)) {
              const link = document.createElement('a');
              link.href = url.href;
              link.textContent = item.ropNumber;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              cell.replaceChildren(link);
            }
          } catch { /* Mantém o número como texto quando o link é inválido. */ }
        }
      } else {
        cell.textContent = item[field] ?? '—';
        if (field === 'occurrence') cell.className = 'event-comments';
        if (field === 'rootCause') cell.className = 'event-root-cause';
      }
      row.append(cell);
    });
    const actions = document.createElement('td');
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'secondary-action';
    edit.textContent = 'Editar';
    edit.setAttribute('aria-label', `Editar evento de ${item.unitName} em ${formatDate(item.started)}`);
    edit.addEventListener('click', () => void openEdit(item));
    if (canAccess('FORCED_OUTAGES','EDITAR',item.plantId)) actions.append(edit);
    row.append(actions);
    return row;
  });
  document.querySelector('#outages-body').replaceChildren(...rows);
  document.querySelector('#outages-title').textContent = `Paradas Forçadas · ${data.year}`;
  document.querySelector('#outages-count').textContent = `${rows.length} registro(s)`;
  document.querySelector('#outages-update').textContent = new Date().toLocaleString('pt-BR');
  status.textContent = rows.length ? '' : 'Nenhuma parada forçada encontrada para os filtros selecionados.';
}

function setLoading(loading) {
  document.querySelector('#outages-skeleton').hidden = !loading;
  document.querySelector('#outages-results').setAttribute('aria-busy', String(loading));
  document.querySelector('#outages-export').disabled = loading || !document.querySelector('#outages-body').children.length;
}

/** Consulta filtros dependentes e ignora respostas antigas durante mudanças rápidas. */
async function loadOutages() {
  const current = ++requestId;
  setLoading(true);
  const query = new URLSearchParams();
  for (const [name, select] of [['complex', complex], ['plant', plant], ['unit', unit], ['state', state], ['defectType', defectType], ['validated', validated], ['countedCTG', countedCTG]]) {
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
    setOptions(defectType, data.defectTypes.map(item => ({ id: item.id, name: `${item.id} - ${item.name}` })), 'Todos');
    render(data);
  } catch (error) {
    if (current === requestId) status.textContent = error.message;
  } finally {
    if (current === requestId) setLoading(false);
  }
}

/** Valida a sessão e associa menu, atualização e filtros em cascata. */
async function init() {
  form.addEventListener('submit', saveEdit);
  for (const selector of ['#outage-close', '#outage-cancel']) {
    document.querySelector(selector).addEventListener('click', () => dialog.close());
  }
  dialog.addEventListener('close', () => { openingId += 1; editingEventId = null; });
  replaceLocalIcons();
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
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
  try { await Promise.all([initializeAuthenticatedPage(), loadOutages()]); }
  catch (error) { status.textContent = error.message; setLoading(false); }
}

init();
