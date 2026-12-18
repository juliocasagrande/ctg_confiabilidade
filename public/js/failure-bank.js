import { getJson } from './api.js';
import { canAccess, initializeAuthenticatedPage } from './auth-session.js?v=20261217-aji-page';
import { replaceLocalIcons } from './icons.js';
import { bindFilters, buildFilterParams, createFilterState, esc, fmt, showBanner, syncFilterCatalogs } from './failure-filters.js?v=20261217-excel-filters';
import { buildStyledWorkbook } from './styled-workbook.mjs';

const defaultFilters = { scope: 'all_forced' };
const pageSize = 150;
const localFilterIds = ['fa-classification', 'events-search'];
const yesNo = value => value ? 'Sim' : 'Não';
const columnValues = {
  'fa-plant': event => event.plantAcronym || event.plantShortName,
  'fa-unit': event => event.unitName,
  'fa-event-type': event => event.state,
  'fa-system': event => event.system,
  'fa-defect-type': defectTypeLabel,
  'fa-counted-ctg': event => yesNo(event.countedCTG),
  'fa-validated': event => yesNo(event.validated)
};

const state = {
  ...createFilterState(defaultFilters),
  data: null,
  defectTypes: new Map(),
  columnFilters: new Map(),
  page: 1,
  editingEventId: null,
  editingEventEndpoint: null,
  currentSuggestion: null
};

const fmtDateTime = (iso) => {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC'
  }).format(dt).replace(',', '');
};

const fmtDate = (iso) => {
  if (!iso) return '—';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return d && m && y ? `${d}/${m}/${y}` : iso;
};

function fmtCurrency(brl) {
  if (brl === null || brl === undefined || !Number.isFinite(Number(brl))) return '—';
  const val = Number(brl);
  if (Math.abs(val) >= 1_000_000) return `R$ ${fmt(val / 1_000_000, 2)} mi`;
  if (Math.abs(val) >= 10_000) return `R$ ${fmt(val / 1_000, 1)} mil`;
  return `R$ ${fmt(val, 0)}`;
}

function fmtSignedCurrency(brl) {
  if (brl === null || brl === undefined || !Number.isFinite(Number(brl))) return '—';
  const val = Number(brl);
  const abs = Math.abs(val);
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}R$ ${fmt(abs / 1_000_000, 2)} mi`;
  if (abs >= 10_000) return `${sign}R$ ${fmt(abs / 1_000, 1)} mil`;
  return `${sign}R$ ${fmt(abs, 0)}`;
}

async function sendJsonRequest(endpoint, method, payload = {}) {
  const response = await fetch(endpoint, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    window.location.replace(`/login.html?returnTo=${encodeURIComponent(returnTo)}`);
    throw new Error('Sessão ausente ou expirada.');
  }
  if (!response.ok) {
    throw Object.assign(new Error(data.error || `Falha HTTP ${response.status}`), { statusCode: response.status });
  }
  return data;
}

function showToast(message) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function getFilteredEvents() {
  const [classification, search] = localFilterIds.map(id => document.getElementById(id).value);
  const query = search.trim().toLowerCase();
  return (state.data?.events || []).filter((event) => {
    const classified = event.system !== 'Não classificado';
    for (const [key, selected] of state.columnFilters) {
      if (!selected.has(columnValue(key, event))) return false;
    }
    if (classification && classified !== (classification === 'classified')) return false;
    return !query || [event.plantShortName, event.plantAcronym, event.unitName, event.sagerNumber, event.system,
      event.equipment, event.failureMode, event.rootCauseType, event.occurrence, event.comments, event.ropNumber,
      defectTypeLabel(event)].join(' ').toLowerCase().includes(query);
  });
}

function defectTypeLabel(event) {
  return state.defectTypes.get(event.defectTypeId) ?? event.defectTypeId ?? '—';
}

function renderEventsTable() {
  const rows = getFilteredEvents();
  const tbody = document.getElementById('events-body');
  const foot = document.getElementById('events-foot');

  const pagination = document.getElementById('events-pagination');
  const totalPages = Math.ceil(rows.length / pageSize);
  document.getElementById('fa-export-xlsx').disabled = !rows.length;
  pagination.hidden = totalPages <= 1;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="17" class="fa-empty">Nenhum evento de falha corresponde aos filtros selecionados.</td></tr>';
    foot.textContent = '0 eventos';
    return;
  }

  state.page = Math.min(state.page, totalPages);
  const start = (state.page - 1) * pageSize;
  const visible = rows.slice(start, start + pageSize);
  document.getElementById('events-prev').disabled = state.page === 1;
  document.getElementById('events-next').disabled = state.page === totalPages;
  tbody.innerHTML = visible.map((e) => {
    const stateCls = e.state === 'DAU' ? 'dau' : e.state === 'DEM' ? 'dem' : 'dur';
    const desc = e.occurrence || e.comments || '—';
    const safeUrl = /^https?:\/\//i.test(e.ropLink) ? e.ropLink : '';
    const ropHtml = e.ropNumber
      ? (safeUrl
        ? `<a class="fa-rop-link" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">ROP ${esc(e.ropNumber)} ↗</a>`
        : `<span class="fa-mini-tag">ROP ${esc(e.ropNumber)}</span>`)
      : '';
    const equipMode = [e.equipment !== '—' ? e.equipment : '', e.failureMode !== '—' ? e.failureMode : ''].filter(Boolean).join(' · ') || '—';
    const canView = e.sagerId && canAccess('ENGENHARIA', 'VISUALIZAR', e.plantId, 'BANCO_FALHAS');
    const canEdit = canView && canAccess('ENGENHARIA', 'EDITAR', e.plantId, 'BANCO_FALHAS');
    const canClassify = canEdit && e.system === 'Não classificado';
    const actionLabel = canClassify ? 'Classificar' : canEdit ? 'Editar' : 'Visualizar';
    const actionHtml = canView
      ? `<button type="button" class="fa-row-action${canClassify ? ' is-pending' : ''}" data-open-event="${e.sagerId}">${actionLabel}</button>`
      : '<span class="fa-mini-tag">—</span>';
    const impactTitle = e.ajiEligible && e.ajiImpactBrl != null
      ? `AjI = ΔID (-${fmt(e.impactToAvailability, 6)} p.p.) × GAG ${e.ajiGagCycleLabel || 'atualizado'} (${fmtCurrency(e.ajiGagUpdatedBrl)})`
      : 'Não aplicável (cálculo financeiro AjI restrito a Ilha Solteira e Jupiá)';
    const rowAttrs = canView
      ? `class="fa-event-row" data-open-event="${e.sagerId}" title="${actionLabel} evento"`
      : '';
    return `<tr ${rowAttrs}>
      <td>${esc(fmtDateTime(e.started))}</td>
      <td><strong>${esc(e.plantAcronym)}</strong> · ${esc(e.unitName)}</td>
      <td><span class="fa-mini-tag ${stateCls}">${esc(e.state)}</span></td>
      <td>${esc(e.origin)}</td>
      <td>${esc(fmtDateTime(e.finished))}</td>
      <td class="num">${fmt(e.durationHours, 2)}</td>
      <td class="num">${e.energyMwh != null ? fmt(e.energyMwh, 1) : '—'}</td>
      <td class="num" title="${esc(impactTitle)}">${e.ajiImpactBrl != null ? fmtSignedCurrency(e.ajiImpactBrl) : '—'}</td>
      <td class="num">${fmt(e.impactToAvailability, 8)}</td>
      <td>${esc(e.system)}</td>
      <td>${esc(equipMode)}</td>
      <td>${esc(defectTypeLabel(e))}</td>
      <td>${esc(e.rootCauseType)}</td>
      <td>${e.countedCTG ? '<span class="fa-pill fa-pill-ok">Sim</span>' : '<span class="fa-mini-tag">Não</span>'}</td>
      <td>${e.validated ? '<span class="fa-pill fa-pill-ok">Sim</span>' : '<span class="fa-mini-tag">Não</span>'}</td>
      <td class="fa-desc-cell">
        <div class="fa-desc-clamp" title="${esc(desc)}">${esc(desc)}</div>
        ${ropHtml}
      </td>
      <td>${actionHtml}</td>
    </tr>`;
  }).join('');

  foot.textContent = `Exibindo ${fmt(start + 1)}–${fmt(start + visible.length)} de ${fmt(rows.length)} eventos filtrados.`;
}

function exportEventsXlsx() {
  const rows = getFilteredEvents();
  if (!rows.length) {
    showToast('Nenhum evento disponível para exportar.');
    return;
  }
  const headers = [
    'Início', 'Término', 'Duração (h)', 'Energia nominal (MWh)', 'Impacto AjI (R$)',
    'Impacto na disponibilidade (%)', 'UHE', 'UG', 'Tipo', 'Origem', 'Contabilizado CTG', 'Validado', 'Sistema',
    'Equipamento', 'Modo de falha', 'Tipo de defeito', 'Causa raiz', 'Número ONS', 'ROP', 'Ocorrência'
  ];
  const values = rows.map(event => [
    event.started ? new Date(event.started) : null, event.finished ? new Date(event.finished) : null,
    event.durationHours, event.energyMwh, event.ajiImpactBrl,
    event.impactToAvailability == null ? null : event.impactToAvailability / 100,
    event.plantShortName, event.unitName, event.state, event.origin, yesNo(event.countedCTG),
    yesNo(event.validated), event.system, event.equipment, event.failureMode, defectTypeLabel(event),
    event.rootCauseType, event.sagerNumber, event.ropNumber, event.occurrence || event.comments
  ]);
  const dateTimeFormat = 'dd/mm/yyyy hh:mm';
  const workbook = buildStyledWorkbook({
    sheetName: 'Banco de Falhas',
    title: 'Banco de Falhas',
    subtitle: `Eventos filtrados · ${fmt(rows.length)}`,
    headers,
    widths: [22, 22, 14, 26, 22, 30, 23, 13, 10, 11, 22, 12, 29, 32, 32, 24, 28, 18, 16, 65],
    columnFormats: [dateTimeFormat, dateTimeFormat, '#,##0.00', '#,##0.0', '"R$" #,##0.00', '0.00000000%'],
    rows: values
  });
  const blob = new Blob([workbook], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `banco-de-falhas-${state.period}-${state.scope}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`XLSX exportado (${fmt(rows.length)} eventos).`);
}

let activeRequestId = 0;

function renderPage() {
  document.getElementById('events-results').scrollTop = 0;
  if (state.data) renderEventsTable();
}

async function loadEvents() {
  const requestId = ++activeRequestId;
  const panel = document.getElementById('events-panel');
  const foot = document.getElementById('events-foot');
  panel.setAttribute('aria-busy', 'true');
  state.data = null;
  document.getElementById('events-body').replaceChildren();
  document.getElementById('events-pagination').hidden = true;
  document.getElementById('fa-export-xlsx').disabled = true;
  foot.textContent = 'Carregando eventos de falha...';
  try {
    const data = await getJson(`/api/failure-bank?${buildFilterParams(state)}`, { dedupe: false });
    if (requestId !== activeRequestId) return;
    state.data = data;
    syncFilterCatalogs(state, data.catalogs, { includeCurrentYear: true, includeColumnFilters: false });
    state.defectTypes = new Map((data.catalogs.defectTypes || []).map(({ id, name }) => [id, `${id} - ${name}`]));
    renderPage();
  } catch (error) {
    if (requestId === activeRequestId) foot.textContent = error.message || 'Não foi possível carregar os eventos.';
  } finally {
    if (requestId === activeRequestId) panel.removeAttribute('aria-busy');
  }
}

function columnValue(key, event) {
  return String(columnValues[key](event) ?? '').trim() || '—';
}

function syncColumnButtons() {
  document.querySelectorAll('[data-column-filter]').forEach(button => {
    button.classList.toggle('is-filtered', state.columnFilters.has(button.id));
  });
}

function bindColumnFilters() {
  const popup = document.getElementById('bank-column-filter');
  const search = document.getElementById('bank-column-search');
  const selectAll = document.getElementById('bank-column-select-all');
  const choices = document.getElementById('bank-column-values');
  const clear = document.getElementById('bank-column-clear');
  const apply = document.getElementById('bank-column-apply');
  const scroller = document.getElementById('events-results');
  const collator = new Intl.Collator('pt-BR', { numeric: true });
  let trigger;
  let options = [];
  let visible = [];
  let draft = new Set();

  function positionMenu() {
    if (!popup.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    if (anchor.right <= bounds.left || anchor.left >= bounds.right) {
      popup.hidePopover();
      return;
    }
    const gap = 6;
    const below = window.innerHeight - anchor.bottom;
    const above = anchor.top;
    const opensBelow = below >= 320 || below >= above;
    popup.style.left = `${Math.max(gap, Math.min(anchor.left, window.innerWidth - popup.offsetWidth - gap))}px`;
    popup.style.top = opensBelow ? `${anchor.bottom + gap}px` : 'auto';
    popup.style.bottom = opensBelow ? 'auto' : `${window.innerHeight - anchor.top + gap}px`;
    popup.style.maxHeight = `${Math.max(0, (opensBelow ? below : above) - 2 * gap)}px`;
  }

  function updateSelectionStatus() {
    const selectedCount = visible.filter(value => draft.has(value)).length;
    selectAll.checked = selectedCount > 0 && selectedCount === visible.length;
    selectAll.indeterminate = selectedCount > 0 && selectedCount < visible.length;
    selectAll.disabled = !visible.length;
    apply.disabled = !selectedCount;
  }

  function renderOptions() {
    const query = search.value.trim().toLocaleLowerCase('pt-BR');
    visible = options.filter(value => value.toLocaleLowerCase('pt-BR').includes(query));
    const items = visible.map(value => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = value;
      input.checked = draft.has(value);
      label.append(input, value === '—' ? '(Em branco)' : value);
      return label;
    });
    choices.replaceChildren(...(items.length ? items : ['Nenhum valor encontrado.']));
    updateSelectionStatus();
  }

  function applyFilter(selected) {
    if (selected && selected.size < options.length) state.columnFilters.set(trigger.id, selected);
    else state.columnFilters.delete(trigger.id);
    popup.hidePopover();
    trigger.focus({ preventScroll: true });
    syncColumnButtons();
    state.page = 1;
    renderPage();
  }

  document.querySelectorAll('[data-column-filter]').forEach(button => {
    button.addEventListener('click', () => {
      if (popup.matches(':popover-open')) {
        popup.hidePopover();
        if (trigger === button) return;
      }
      trigger?.setAttribute('aria-expanded', 'false');
      trigger = button;
      options = [...new Set((state.data?.events || []).map(event => columnValue(button.id, event)))].sort(collator.compare);
      draft = new Set(state.columnFilters.get(button.id) ?? options);
      search.value = '';
      document.getElementById('bank-column-filter-title').textContent = button.getAttribute('aria-label');
      clear.disabled = !state.columnFilters.has(button.id);
      renderOptions();
      popup.showPopover({ source: button });
      button.setAttribute('aria-expanded', 'true');
      positionMenu();
      search.focus({ preventScroll: true });
    });
  });
  popup.addEventListener('toggle', () => {
    if (!popup.matches(':popover-open')) trigger?.setAttribute('aria-expanded', 'false');
  });
  search.addEventListener('input', renderOptions);
  choices.addEventListener('change', ({ target }) => {
    if (target.checked) draft.add(target.value);
    else draft.delete(target.value);
    updateSelectionStatus();
  });
  selectAll.addEventListener('change', () => {
    for (const value of visible) {
      if (selectAll.checked) draft.add(value);
      else draft.delete(value);
    }
    renderOptions();
  });
  clear.addEventListener('click', () => applyFilter());
  document.getElementById('bank-column-cancel').addEventListener('click', () => {
    popup.hidePopover();
    trigger.focus({ preventScroll: true });
  });
  document.getElementById('bank-column-filter-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!apply.disabled) applyFilter(new Set(visible.filter(value => draft.has(value))));
  });
  scroller.addEventListener('scroll', positionMenu, { passive: true });
  window.addEventListener('resize', positionMenu);
}

function bindEvents() {
  for (const id of localFilterIds) {
    document.getElementById(id).addEventListener(id === 'events-search' ? 'input' : 'change', () => {
      state.page = 1;
      renderPage();
    });
  }
  document.getElementById('fa-export-xlsx').addEventListener('click', exportEventsXlsx);
  document.getElementById('events-prev').addEventListener('click', () => { state.page -= 1; renderPage(); });
  document.getElementById('events-next').addEventListener('click', () => { state.page += 1; renderPage(); });

  document.getElementById('events-body').addEventListener('click', (event) => {
    if (event.target.closest('a[href]')) return;
    const trigger = event.target.closest('[data-open-event]');
    if (trigger) void openEventDialog(trigger.dataset.openEvent);
  });

  const dialog = document.getElementById('fa-edit-dialog');
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  document.getElementById('fa-edit-close').addEventListener('click', () => dialog.close());
  document.getElementById('fa-edit-cancel').addEventListener('click', () => dialog.close());
  document.getElementById('fa-apply-suggestion').addEventListener('click', applyCurrentSuggestion);
  document.getElementById('fa-edit-form').addEventListener('submit', handleSaveClassification);

}

function fillDialogSelect(selectEl, items, selectedVal, emptyLabel = 'Selecione...') {
  const frag = document.createDocumentFragment();
  if (emptyLabel !== null) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = emptyLabel;
    frag.appendChild(opt);
  }
  for (const item of items || []) {
    const opt = document.createElement('option');
    opt.value = String(item.id);
    opt.textContent = item.name;
    frag.appendChild(opt);
  }
  selectEl.replaceChildren(frag);
  const strVal = selectedVal === null || selectedVal === undefined ? '' : String(selectedVal);
  selectEl.value = [...selectEl.options].some((o) => o.value === strVal) ? strVal : '';
}

function setClassificationEditable(editable) {
  document.getElementById('fa-classification-fields').disabled = !editable;
  document.getElementById('fa-edit-cancel').textContent = editable ? 'Cancelar' : 'Fechar';
  const saveBtn = document.getElementById('fa-edit-save');
  saveBtn.hidden = !editable;
  saveBtn.disabled = !editable;
}

let activeDetailRequestId = 0;

async function openEventDialog(sagerId) {
  const requestId = ++activeDetailRequestId;
  const dialog = document.getElementById('fa-edit-dialog');
  const form = document.getElementById('fa-edit-form');
  const fields = document.getElementById('fa-classification-fields');
  const statusEl = document.getElementById('fa-edit-status');
  const title = document.getElementById('fa-edit-title');
  const summary = document.getElementById('fa-edit-summary');

  state.editingEventId = null;
  state.editingEventEndpoint = null;
  state.currentSuggestion = null;
  setClassificationEditable(false);
  fields.hidden = true;
  title.textContent = 'Detalhes do evento de falha';
  summary.textContent = '';
  statusEl.textContent = 'Carregando evento, comentários SAGER e notas SAP...';
  document.getElementById('fa-sager-box').hidden = true;
  document.getElementById('fa-sap-box').hidden = true;
  document.getElementById('fa-suggest-box').hidden = true;
  dialog.showModal();

  const endpoint = `/api/failure-bank/event/${encodeURIComponent(sagerId)}`;
  try {
    const detail = await getJson(endpoint, { dedupe: false });
    if (!dialog.open || requestId !== activeDetailRequestId) return;
    const { item, catalogs, sagerContext, relatedSapNotes, suggestion } = detail;
    const editable = detail.canEdit === true;

    title.textContent = `${item.plantShortName} · ${item.unitName}`;
    summary.textContent =
      `Estado SAGER: ${sagerContext?.state || '—'} · Origem: ${sagerContext?.origin || '—'} · Condição: ${sagerContext?.condition || '—'}`;

    const sagerBox = document.getElementById('fa-sager-box');
    if (sagerContext?.comments) {
      document.getElementById('fa-sager-comments').textContent = sagerContext.comments;
      sagerBox.hidden = false;
    }

    const sapBox = document.getElementById('fa-sap-box');
    if (relatedSapNotes?.length) {
      document.getElementById('fa-sap-list').innerHTML = relatedSapNotes.map((n) => `
        <li>
          <span class="fa-mini-tag ${n.type === 'H2' ? 'dau' : 'dur'}">${esc(n.type)}</span>
          <strong>${esc(n.noteNumber)}</strong>
          <span>${esc(n.description)}</span>
          <small>(${esc(fmtDate(n.createdAt))}${n.object ? ` · ${esc(n.object)}` : ''})</small>
        </li>
      `).join('');
      sapBox.hidden = false;
    }

    const suggestBox = document.getElementById('fa-suggest-box');
    if (editable && suggestion) {
      state.currentSuggestion = suggestion;
      const parts = [
        suggestion.systemName ? `Sistema: ${suggestion.systemName}` : '',
        suggestion.equipmentName ? `Equip.: ${suggestion.equipmentName}` : '',
        suggestion.failureModeName ? `Modo: ${suggestion.failureModeName}` : '',
        suggestion.rootCauseTypeName ? `Causa: ${suggestion.rootCauseTypeName}` : ''
      ].filter(Boolean);
      document.getElementById('fa-suggest-conf').textContent = `Confiança ${suggestion.confidence}`;
      document.getElementById('fa-suggest-text').textContent = parts.join(' · ');
      document.getElementById('fa-suggest-reasons').textContent = (suggestion.reasons || []).join(' · ');
      suggestBox.hidden = false;
    }

    form.elements.started.value = fmtDateTime(item.started);
    form.elements.finished.value = fmtDateTime(item.finished);
    form.elements.sagerNumber.value = item.sagerNumber || '—';
    form.elements.CONTABILIZADO_CTG.value = item.CONTABILIZADO_CTG ? '1' : '0';
    fillDialogSelect(form.elements.ESTADO_ID, catalogs.states, item.ESTADO_ID, 'Não informado');
    fillDialogSelect(form.elements.SISTEMA_ID, catalogs.systems, item.SISTEMA_ID, 'Selecione o sistema...');
    fillDialogSelect(form.elements.CAUSA_RAIZ_TIPO_ID, catalogs.causes, item.CAUSA_RAIZ_TIPO_ID, 'Selecione a causa raiz...');
    fillDialogSelect(form.elements.EQUIPAMENTO_ID, catalogs.equipment, item.EQUIPAMENTO_ID, 'Não informado');
    fillDialogSelect(form.elements.MODO_FALHA_ID, catalogs.failureModes, item.MODO_FALHA_ID, 'Não informado');
    const defectTypes = catalogs.defectTypes.map(entry => ({ ...entry, name: `${entry.id} - ${entry.name}` }));
    fillDialogSelect(form.elements.TIPO_DEFEITO, defectTypes, item.TIPO_DEFEITO, 'Não informado');

    form.elements.CHT_FALHA.value = item.CHT_FALHA ?? '';
    form.elements.ROP_NUMERO.value = item.ROP_NUMERO || '';
    form.elements.ROP_LINK.value = item.ROP_LINK || '';
    form.elements.OCORRENCIA.value = item.OCORRENCIA || sagerContext?.comments || '';
    form.elements.CAUSA_RAIZ.value = item.CAUSA_RAIZ || '';
    form.elements.FATOR_CONTRIBUINTE.value = item.FATOR_CONTRIBUINTE || '';

    fields.hidden = false;
    state.editingEventId = editable ? sagerId : null;
    state.editingEventEndpoint = editable ? endpoint : null;
    setClassificationEditable(editable);
    statusEl.textContent = !editable ? 'Somente visualização.' : !item.ID
      ? 'Preencha a classificação para cadastrar a análise deste evento.' : '';
  } catch (error) {
    if (!dialog.open || requestId !== activeDetailRequestId) return;
    statusEl.textContent = error.message || 'Não foi possível carregar os dados do evento.';
  }
}

function applyCurrentSuggestion() {
  const s = state.currentSuggestion;
  if (!state.editingEventId || !s) return;
  const form = document.getElementById('fa-edit-form');
  if (s.systemId != null) form.elements.SISTEMA_ID.value = String(s.systemId);
  if (s.rootCauseTypeId != null) form.elements.CAUSA_RAIZ_TIPO_ID.value = String(s.rootCauseTypeId);
  if (s.equipmentId != null) form.elements.EQUIPAMENTO_ID.value = String(s.equipmentId);
  if (s.failureModeId != null) form.elements.MODO_FALHA_ID.value = String(s.failureModeId);
  document.getElementById('fa-edit-status').textContent = 'Sugestão aplicada aos campos. Revise e clique em Salvar.';
}

async function handleSaveClassification(event) {
  event.preventDefault();
  const sagerId = state.editingEventId;
  const dialog = document.getElementById('fa-edit-dialog');
  const saveBtn = document.getElementById('fa-edit-save');
  if (!dialog.open || !sagerId || saveBtn.disabled) return;

  const requestId = activeDetailRequestId;
  const form = event.currentTarget;
  const statusEl = document.getElementById('fa-edit-status');

  const payload = {
    ESTADO_ID: form.elements.ESTADO_ID.value || null,
    CONTABILIZADO_CTG: form.elements.CONTABILIZADO_CTG.value,
    CAUSA_RAIZ_TIPO_ID: form.elements.CAUSA_RAIZ_TIPO_ID.value,
    SISTEMA_ID: form.elements.SISTEMA_ID.value,
    EQUIPAMENTO_ID: form.elements.EQUIPAMENTO_ID.value || null,
    MODO_FALHA_ID: form.elements.MODO_FALHA_ID.value || null,
    TIPO_DEFEITO: form.elements.TIPO_DEFEITO.value || null,
    CHT_FALHA: form.elements.CHT_FALHA.value,
    ROP_NUMERO: form.elements.ROP_NUMERO.value,
    ROP_LINK: form.elements.ROP_LINK.value,
    OCORRENCIA: form.elements.OCORRENCIA.value,
    CAUSA_RAIZ: form.elements.CAUSA_RAIZ.value,
    FATOR_CONTRIBUINTE: form.elements.FATOR_CONTRIBUINTE.value
  };

  saveBtn.disabled = true;
  statusEl.textContent = 'Salvando classificação...';
  try {
    await sendJsonRequest(state.editingEventEndpoint, 'PUT', payload);
    if (dialog.open && requestId === activeDetailRequestId) dialog.close();
    showToast('Classificação salva com sucesso.');
    await loadEvents();
  } catch (error) {
    if (!dialog.open || requestId !== activeDetailRequestId) return;
    if (error.statusCode === 403) {
      state.editingEventId = null;
      setClassificationEditable(false);
      document.getElementById('fa-suggest-box').hidden = true;
    }
    statusEl.textContent = error.message || 'Falha ao salvar a classificação.';
  } finally {
    if (dialog.open && requestId === activeDetailRequestId && state.editingEventId) saveBtn.disabled = false;
  }
}

async function init() {
  replaceLocalIcons();
  await initializeAuthenticatedPage();
  const params = new URLSearchParams(window.location.search);
  if (params.get('view') === 'current-year') {
    state.period = 'current-year';
  } else {
    const period = params.get('period');
    if (period && /^(60m|12m|all|current-year|\d{4})$/i.test(period)) state.period = period.toLowerCase();
  }
  const scope = params.get('scope');
  if (scope && /^(all_forced|intempestivas|gum|ctg)$/i.test(scope)) {
    state.scope = scope.toLowerCase();
    document.getElementById('fa-scope').value = state.scope;
  }
  const complex = params.get('complex');
  if (complex) state.complex = complex;
  const plant = params.get('plant');
  if (plant && /^\d+$/.test(plant)) state.plant = plant;
  const unit = params.get('unit');
  if (unit && /^\d+$/.test(unit)) state.unit = unit;
  const system = params.get('system');
  if (system) state.system = system;
  document.getElementById('fa-period').value = state.period;
  bindFilters(state, () => {
    state.page = 1;
    void loadEvents();
  }, {
    includeColumnFilters: false,
    reset: () => {
      for (const id of localFilterIds) document.getElementById(id).value = '';
      state.columnFilters.clear();
      syncColumnButtons();
      return createFilterState(defaultFilters);
    }
  });
  bindColumnFilters();
  bindEvents();
  await loadEvents();
}

init().catch((err) => {
  showBanner(err?.message || 'Erro ao inicializar a página.');
});
