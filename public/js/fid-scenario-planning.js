import { getJson } from './api.js';
import { createFidCollaboration, renderFidCollaborationPresence } from './fid-collaboration.mjs?v=20261207-3';
import { initializeAuthenticatedPage, canAccess } from './auth-session.js?v=20261210-sidebar';
import { bindScenarioDraftLinks, readScenarioDraft, replaceScenarioUrl, scenarioContext, updateScenarioLinks } from './fid-scenario-navigation.mjs';
import { replaceLocalIcons } from './icons.js';
import { confirmAction, createToast } from './ui-feedback.mjs?v=20261210-1';
import { resumirManutencaoSimulada } from './fid-engine.mjs?v=20261204-5';
import { attachGanttClipboard, attachGanttDrag, assignGanttLanes, diffIsoDays, formatDatePtBr } from './gantt-drag.mjs?v=20261210-1';
import {
  bindGanttScale, bindScrollableGanttTooltip, createMultiSelectFilter, createYearRange, formatYearRange, ganttCalendar,
  isHdfMaintenanceType, maintenanceBarColor, maintenanceSearch, renderMaintenanceLegend, renderPoloOptions
} from './gantt-controls.mjs?v=20261208-5';
import {
  normalizeScenario,
  evaluateScenarioProjection,
  listScenarioVisibleMaintenances,
  buildScenarioSavePayload,
  getUgsForCeg,
  findUsinaInData,
  formatDateBr,
  formatMonthBr
} from './fid-scenario-model.mjs?v=20261207-3';
import {
  DEFAULT_PARTIAL_SCHEDULE,
  LEGACY_DAILY_RETURN_SCHEDULE,
  calculatePartialScheduleHours,
  formatPartialScheduleBadge,
  normalizePartialSchedule,
  timeRangeHours,
  validatePartialSchedule
} from './partial-schedule.mjs?v=20261209-1';

const currentYear = new Date().getFullYear();

const state = {
  dados: null,
  catalogScenarios: [],
  scenario: null,
  collaborationDetached: false,
  savedSignature: '',
  baselineEval: null,
  currentEval: null,
  activeView: 'gantt',
  year: currentYear,
  endYear: currentYear,
  filterOrigin: '',
  filterSearch: '',
  editingContext: null,
  pendingReschedule: null,
  editBase: null,
  undoStack: [],
  saving: false
};

const showToast = createToast('#sp-toast', 3000);
let yearRange;
let plantFilter;
let unitFilter;
let typeFilter;
let updateGanttScale;
let ganttClipboard = null;
let currentGanttItemsByKey = new Map();
let scenarioLoad = 0;

const collaboration = createFidCollaboration({
  clientId: globalThis.crypto?.randomUUID?.() || `sp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
  request: sendJson,
  readDraft: () => buildScenarioSavePayload(state.scenario, state.dados),
  readSignature: () => scenarioSignature(state.scenario),
  isEditing: () => document.body.classList.contains('is-gantt-dragging')
    || Boolean(document.querySelector('#modal-sp-event[open], #modal-sp-reschedule[open], #modal-sp-excluded[open]')),
  onSnapshot: applyCollaborationSnapshot,
  onChange: () => {
    const status = collaboration.getStatus();
    renderFidCollaborationPresence(document.querySelector('#sp-collab-presence'), status);
    updateHeaderAndButtons(status);
  },
  onDetach: (message) => {
    state.collaborationDetached = true;
    updateHeaderAndButtons();
    showBanner(message, 'error');
  }
});

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');

const fmtHours = (v) => (Number.isFinite(Number(v))
  ? `${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 2 })} h`
  : '—');

const fmtDurationDays = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (Math.abs(n - Math.round(n)) <= 1e-6) return String(Math.round(n));
  return n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
};

function showBanner(text, variant = 'warning') {
  const el = document.querySelector('#sp-banner');
  if (!el) return;
  el.classList.remove('is-error', 'is-warning', 'is-success');
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.classList.add(`is-${variant}`);
}

function scenarioSignature(sc) {
  if (!sc) return '';
  return JSON.stringify({
    eventos: sc.eventos.map((ev) => ({
      _uid: ev._uid,
      ug: ev.ug,
      ugs: ev.ugs,
      tipo_id: ev.tipo_id ?? null,
      tipo_codigo: ev.tipo_codigo,
      campo_impacto: ev.campo_impacto,
      data_inicio: ev.data_inicio,
      data_fim: ev.data_fim,
      classificacao: ev.classificacao,
      retorno_diario: Boolean(ev.retorno_diario),
      horas_brutas: ev.horas_brutas ?? null,
      expurgada: Boolean(ev.expurgada),
      expurgo_horas: ev.expurgo_horas ?? 0,
      destino_expurgo: ev.destino_expurgo || 'HRD',
      estagio: ev.estagio || 'Planejado',
      descricao: ev.descricao || ''
    })),
    oficialExclusoes: sc.oficialExclusoes || []
  });
}

function hasLocalChanges(status = collaboration.getStatus()) {
  if (status) return status.localChanges;
  return Boolean(state.scenario && scenarioSignature(state.scenario) !== state.savedSignature);
}

function isDirty(status = collaboration.getStatus()) {
  return status?.canEdit ? status.dirty : hasLocalChanges(status);
}

function hasEditsSinceSync() {
  return Boolean(state.editBase && scenarioSignature(state.scenario) !== scenarioSignature(state.editBase));
}

function canEditCurrentScenario() {
  return Boolean(state.scenario?.canEdit && !state.collaborationDetached && canSaveCopy());
}

function canSaveCopy() {
  if (!state.scenario) return false;
  return canAccess('ENGENHARIA', 'SALVAR_CENARIO', state.scenario.plantId, 'SIMULADOR_FID');
}

async function sendJson(url, method, body) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(data.error || `Falha HTTP ${response.status}`), { status: response.status });
  }
  return data;
}

function applyCollaborationSnapshot(data, replaceDraft) {
  const sc = state.scenario;
  if (Number(sc?.id) !== Number(data.scenarioId)) return;
  const metadata = {
    nome: data.nome ?? sc.nome,
    descricao: data.descricao ?? sc.descricao,
    alterado_em: data.version ?? sc.version,
    canEdit: data.canEdit
  };
  const renamed = sc.nome !== metadata.nome;
  if (replaceDraft) {
    const { cod_ceg, horizonte, eventosSimulados, ...config } = data.state;
    state.scenario = normalizeScenario({
      ...sc,
      ...metadata,
      cod_ceg: cod_ceg || sc.cod_ceg,
      horizonte_meses: horizonte,
      config,
      eventos: eventosSimulados
    }, state.dados);
    ganttClipboard?.clear();
    state.editBase = null;
    state.undoStack = [];
    if (data.rev === data.savedRev) {
      state.savedSignature = scenarioSignature(state.scenario);
      state.baselineEval = evaluateScenarioProjection(state.dados, state.scenario);
    }
  } else {
    Object.assign(sc, metadata, { version: metadata.alterado_em });
  }
  if (renamed) {
    const entry = state.catalogScenarios.find((item) => Number(item.id) === Number(sc.id));
    if (entry) entry.nome = metadata.nome;
    populateScenarioPicker();
  }
  if (replaceDraft || renamed) renderWorkspace();
}

function originColor(item) {
  if (item.origin === 'official') return '#64748b';
  if (item.origin === 'auto_mpp') return '#2db5ac';
  if (item.campo_impacto === 'HDF') return '#ec4023';
  if (item.campo_impacto === 'HEDP' || item.campo_impacto === 'HEDF') return '#f59721';
  return '#005bac';
}

function originLabel(item) {
  if (item.origin === 'official') return item.cod_ceg === state.scenario.cod_ceg ? 'Plano Oficial' : 'Plano Oficial · consulta';
  if (item.origin === 'auto_mpp') return 'Auto (MPP)';
  return 'Simulado';
}

function populateScenarioPicker() {
  const select = document.querySelector('#sp-scenario-select');
  const mine = state.catalogScenarios.filter((s) => !s.compartilhado_comigo);
  const shared = state.catalogScenarios.filter((s) => s.compartilhado_comigo);
  select.replaceChildren();

  if (mine.length) {
    const grp = document.createElement('optgroup');
    grp.label = 'Meus cenários';
    mine.forEach((sc) => grp.append(new Option(`${sc.nome} (${sc.uheNome || 'UHE'})`, String(sc.id))));
    select.append(grp);
  }
  if (shared.length) {
    const grp = document.createElement('optgroup');
    grp.label = 'Compartilhados comigo';
    shared.forEach((sc) => grp.append(new Option(`${sc.nome} (${sc.uheNome || 'UHE'})`, String(sc.id))));
    select.append(grp);
  }
  if (state.scenario?.id) {
    select.value = String(state.scenario.id);
  } else if (state.scenario) {
    select.prepend(new Option(`Rascunho · ${state.scenario.nome}`, 'draft', true, true));
  } else {
    select.prepend(new Option('Selecione um cenário', '', true, true));
  }
}

function scenarioPlants() {
  const plants = state.dados.usinas || [];
  const sc = state.scenario;
  return plants.some((plant) => plant.cod_ceg === sc.cod_ceg)
    ? plants
    : [{ cod_ceg: sc.cod_ceg, usina: sc.uheNome || 'UHE do cenário' }, ...plants];
}

function populatePlantFilters(selected) {
  const plants = scenarioPlants();
  const polo = document.querySelector('#sp-filter-polo');
  renderPoloOptions(polo, plants.map((plant) => ({ complexName: plant.polo })));
  plantFilter.render(plants.filter((plant) => !polo.value || plant.polo === polo.value).map((plant) => ({
    id: plant.cod_ceg,
    label: plant.sigla ? `${plant.sigla} — ${plant.usina}` : plant.usina
  })), selected);
}

function selectedPlants() {
  const polo = document.querySelector('#sp-filter-polo').value;
  const selected = plantFilter.values();
  return scenarioPlants().filter((plant) => (
    (!polo || plant.polo === polo) && (!selected.length || selected.includes(plant.cod_ceg))
  ));
}

function showEventPeriod(start, end) {
  const startYear = Number(start.slice(0, 4));
  const endYear = Number(end.slice(0, 4));
  if (endYear < state.year || startYear > state.endYear) {
    state.year = startYear;
    state.endYear = startYear;
  }
}

function unitFilterKey(ceg, unit) {
  return `${ceg}:${unit}`;
}

function populateFilterOptions(allItems, plants) {
  const sc = state.scenario;
  const baseYear = Number(String(sc.mes_base || state.dados.mes_base).slice(0, 4)) || currentYear;
  const horizonYears = Math.ceil((sc.horizonte_meses || 24) / 12) + 1;
  let minYear = Math.min(baseYear - 1, currentYear, state.year);
  let maxYear = Math.max(baseYear + Math.max(5, horizonYears), currentYear, state.endYear);
  for (const item of allItems) {
    const first = Number(item.data_inicio?.slice(0, 4));
    const last = Number(item.data_fim?.slice(0, 4));
    if (first > 0) minYear = Math.min(minYear, first);
    if (last > 0) maxYear = Math.max(maxYear, last);
  }
  yearRange.setBounds(minYear, maxYear);
  yearRange.setRange(state.year, state.endYear);

  unitFilter.render(plants.flatMap((plant) => {
    const ceg = plant.cod_ceg;
    const prefix = plants.length > 1 ? `${plant.sigla || plant.usina} — ` : '';
    const units = getUgsForCeg(state.dados, ceg).map((g) => ({
      id: unitFilterKey(ceg, g.ug),
      label: `${prefix}${g.unitName || `UG${String(g.ug).padStart(2, '0')}`}`
    }));
    if (ceg === sc.cod_ceg) {
      units.unshift({ id: unitFilterKey(ceg, 'ALL'), label: `${prefix}Todas UGs (evento global)` });
    }
    return units;
  }));

  const distinctTypes = [...new Set(allItems.map((it) => it.tipo_codigo).filter(Boolean))].sort();
  typeFilter.render(distinctTypes.map((code) => ({ id: code, label: code })));
}

function getFilteredMaintenances(allItems) {
  const yearStart = `${state.year}-01-01`;
  const yearEnd = `${state.endYear}-12-31`;
  const matches = maintenanceSearch(state.filterSearch);
  const selectedUnits = new Set(unitFilter.values());
  const selectedTypes = new Set(typeFilter.values());
  if (!selectedTypes.size) return [];

  return allItems.filter((item) => {
    if (!item.data_inicio || item.data_fim < yearStart || item.data_inicio > yearEnd) return false;
    if (selectedUnits.size && !selectedUnits.has(unitFilterKey(item.cod_ceg, item.ug))) return false;
    if (!selectedTypes.has(item.tipo_codigo)) return false;
    if (state.filterOrigin && item.origin !== state.filterOrigin) return false;
    return !matches || matches([
      item.plantLabel, item.ugLabel, item.tipo_codigo, item.campo_impacto,
      item.classificacao, item.descricao, item.descricao_breve, item.descricao_completa,
      item.observacao, item.estagio, originLabel(item)
    ]);
  });
}

function updateHeaderAndButtons(status = collaboration.getStatus()) {
  const sc = state.scenario;
  updateScenarioLinks({ ceg: sc?.cod_ceg, id: sc?.id, draft: state.draftToken });
  if (!sc) return;

  const usina = findUsinaInData(state.dados, { codCeg: sc.cod_ceg, plantId: sc.plantId });
  const sub = document.querySelector('#sp-scenario-subtitle');
  const canSave = canEditCurrentScenario();
  const accessLabel = sc.compartilhado_comigo
    ? `Compartilhado por ${sc.criado_por || 'colega'} · ${canSave ? 'Edição colaborativa' : 'Somente leitura'}`
    : 'Cenário próprio (edições isoladas do Plano Oficial)';
  const scenarioLabel = state.collaborationDetached ? 'Cópia de trabalho local' : accessLabel;
  sub.textContent = `${usina?.usina || sc.uheNome || 'UHE'} · Horizonte ${sc.horizonte_meses} meses · ${scenarioLabel}`;

  const dirty = isDirty(status);
  document.querySelector('#sp-dirty-pill').hidden = !dirty;
  const discardBtn = document.querySelector('#btn-sp-discard');
  discardBtn.hidden = !hasLocalChanges(status) && !hasEditsSinceSync();
  discardBtn.disabled = state.saving;

  const saveBtn = document.querySelector('#btn-sp-save');
  saveBtn.hidden = !canSave;
  saveBtn.disabled = !dirty || state.saving || !status?.ready;

  const copyBtn = document.querySelector('#btn-sp-save-as');
  copyBtn.hidden = !canSaveCopy();
  copyBtn.disabled = state.saving;
  document.querySelector('#sp-scenario-select').disabled = state.saving;
  document.querySelector('#sp-refresh').disabled = state.saving;

  const exclCount = (sc.oficialExclusoes || []).length;
  const exclBtn = document.querySelector('#btn-sp-excluded');
  exclBtn.hidden = exclCount === 0;
  exclBtn.textContent = `Restaurar oficiais (${exclCount})`;
}

function renderImpactKpis(filteredItems) {
  try {
    state.currentEval = evaluateScenarioProjection(state.dados, state.scenario);
  } catch (err) {
    showBanner(err?.message || 'Erro ao calcular projeção do cenário.', 'error');
    return;
  }

  const cur = state.currentEval;
  const base = state.baselineEval;
  const idCard = document.querySelector('#sp-kpi-id-card');
  const fidCard = document.querySelector('#sp-kpi-fid-card');
  const riskCard = document.querySelector('#sp-kpi-risk-card');
  [idCard, fidCard, riskCard].forEach((c) => c.classList.remove('sim-kpi-ok', 'sim-kpi-warn', 'sim-kpi-alert'));

  const idCur = cur.lastRes?.id_verificado;
  const idBase = base?.lastRes?.id_verificado;
  const deltaIdPp = (idCur != null && idBase != null) ? (idCur - idBase) * 100 : 0;
  const deltaIdHtml = Math.abs(deltaIdPp) >= 0.0005
    ? ` <span class="sp-delta-inline ${deltaIdPp > 0 ? 'is-pos' : 'is-neg'}">(${deltaIdPp > 0 ? '+' : ''}${fmtNum(deltaIdPp, 3)} p.p.)</span>`
    : '';
  document.querySelector('#sp-kpi-id-val').innerHTML = `${escapeHtml(fmtPct(idCur, 3))}${deltaIdHtml}`;
  document.querySelector('#sp-kpi-id-sub').textContent = `Fim ${formatMonthBr(cur.lastRes?.mes)} · Ref ${fmtPct(cur.lastRes?.id_referencia, 3)}`;
  if (cur.lastRes?.fid_bruto != null) {
    idCard.classList.add(cur.lastRes.fid_bruto >= 1 ? 'sim-kpi-ok' : 'sim-kpi-alert');
  }

  const fidBruto = cur.lastRes?.fid_bruto;
  document.querySelector('#sp-kpi-fid-val').textContent = fidBruto != null ? fmtNum(fidBruto, 5) : '—';
  document.querySelector('#sp-kpi-fid-sub').textContent = cur.minFidRes
    ? `Pior: ${fmtNum(cur.minFidRes.fid_bruto, 4)} (${formatMonthBr(cur.minFidRes.mes)})`
    : '—';
  if (fidBruto != null) {
    if (fidBruto >= 1) fidCard.classList.add('sim-kpi-ok');
    else if (fidBruto >= 0.99) fidCard.classList.add('sim-kpi-warn');
    else fidCard.classList.add('sim-kpi-alert');
  }

  document.querySelector('#sp-kpi-risk-val').textContent = `${cur.riskMonths} / ${cur.horizonte}`;
  document.querySelector('#sp-kpi-risk-sub').textContent = cur.riskMonths
    ? 'Atenção: risco de impacto no MRA'
    : 'Sem risco de penalização no horizonte';
  riskCard.classList.add(cur.riskMonths ? 'sim-kpi-alert' : 'sim-kpi-ok');

  const totalBruto = filteredItems.reduce((acc, it) => acc + (Number(it.horas_brutas) || 0), 0);
  const totalNet = filteredItems.reduce((acc, it) => acc + (Number(it.indisponibilidade_horas) || 0), 0);
  document.querySelector('#sp-kpi-events-val').textContent = `${filteredItems.length}`;
  document.querySelector('#sp-kpi-events-sub').textContent = `${fmtHours(totalBruto)} brutas · ${fmtHours(totalNet)} líquidas`;
}

function renderSummary(items) {
  const simCount = items.filter((i) => i.origin !== 'official').length;
  const offCount = items.filter((i) => i.origin === 'official').length;
  const totalHours = items.reduce((s, i) => s + (Number(i.horas_brutas) || 0), 0);
  document.querySelector('#sp-summary').innerHTML =
    `<strong>${items.length}</strong> manutenç${items.length === 1 ? 'ão' : 'ões'} em ${formatYearRange(state.year, state.endYear)} · Simulado: <strong>${simCount}</strong> · Plano oficial: <strong>${offCount}</strong> · Total: <strong>${fmtHours(totalHours)}</strong>`;
}

function ganttTooltipContent(item) {
  const durNum = Number(item.duracao_dias);
  const partialBadge = item.partial_schedule ? formatPartialScheduleBadge(item.partial_schedule) : '';
  const durationLabel = item.partial_schedule
    ? `${fmtHours(item.horas_brutas)} · ${partialBadge}`
    : `${fmtDurationDays(durNum)} dia${durNum === 1 ? '' : 's'}${item.retorno_diario ? ' · 12h/dia' : ''}`;
  const title = String(item.descricao_breve || item.descricao || item.tipo_codigo || '').trim();
  const fullDescription = String(item.descricao_completa || '').trim();
  const showFullDescription = Boolean(fullDescription && fullDescription !== title);
  return `
    <div class="gantt-tip-head">
      <strong class="gantt-tip-title">${escapeHtml(title || item.tipo_codigo)}</strong>
      <span class="gantt-tip-badge">${escapeHtml(originLabel(item))}</span>
    </div>
    <div class="gantt-tip-sub">${escapeHtml(item.plantLabel)} / ${escapeHtml(item.ugLabel)} · ${escapeHtml(item.tipo_codigo)} (${escapeHtml(item.campo_impacto)})</div>
    <div class="gantt-tip-grid">
      <div class="gantt-tip-kv">
        <span>Período</span>
        <strong>${formatDateBr(item.data_inicio)} a ${formatDateBr(item.data_fim)}</strong>
      </div>
      <div class="gantt-tip-kv">
        <span>Duração</span>
        <strong>${durationLabel}</strong>
      </div>
      <div class="gantt-tip-kv">
        <span>Classificador ONS</span>
        <strong>${escapeHtml(item.classificacao || 'GUM')}</strong>
      </div>
      <div class="gantt-tip-kv">
        <span>Estágio</span>
        <strong>${escapeHtml(item.estagio || 'Planejado')}</strong>
      </div>
    </div>
    <div class="gantt-tip-hours">
      <div class="gantt-tip-hour-pill"><span>Brutas</span><strong>${fmtHours(item.horas_brutas)}</strong></div>
      <div class="gantt-tip-hour-pill"><span>Expurgo</span><strong>${fmtHours(item.expurgo_horas)}</strong></div>
      <div class="gantt-tip-hour-pill"><span>Líquido</span><strong>${fmtHours(item.indisponibilidade_horas)}</strong></div>
    </div>
    ${showFullDescription ? `<div class="gantt-tip-desc"><strong>Descrição completa:</strong> ${escapeHtml(fullDescription)}</div>` : ''}
    ${item.observacao ? `<div class="gantt-tip-obs"><strong>Obs.:</strong> ${escapeHtml(item.observacao)}</div>` : ''}
    ${item.cod_ceg === state.scenario.cod_ceg ? '<div class="gantt-tip-hint">Clique para editar · arraste para reprogramar/trocar UG · Ctrl+C/X/V · Del · Ctrl+Z · Ctrl+S</div>' : ''}
  `;
}

function bindGanttTooltips(container, itemsByKey) {
  bindScrollableGanttTooltip(container, '[data-sp-item-key]', (bar) => {
    const item = itemsByKey.get(bar.dataset.spItemKey);
    return item && { accent: originColor(item), content: () => ganttTooltipContent(item) };
  });
}

function scenarioUgLabel(ug) {
  if (String(ug) === 'ALL') return 'Todas UGs';
  const ugs = state.scenario ? getUgsForCeg(state.dados, state.scenario.cod_ceg) : [];
  const meta = ugs.find((g) => String(g.ug) === String(ug));
  return meta?.unitName || `UG${String(ug).padStart(2, '0')}`;
}

function getScenarioRowTarget(rowEl) {
  if (!rowEl || !state.scenario) return null;
  if (rowEl.dataset.ceg !== state.scenario.cod_ceg || !rowEl.dataset.ug) return null;
  const ugLabel = rowEl.dataset.ugLabel || scenarioUgLabel(rowEl.dataset.ug);
  return {
    key: unitFilterKey(rowEl.dataset.ceg, rowEl.dataset.ug),
    cod_ceg: rowEl.dataset.ceg,
    ug: rowEl.dataset.ug,
    ugLabel,
    label: ugLabel,
    shortLabel: ugLabel
  };
}

function renderGantt(items) {
  const container = document.querySelector('#sp-gantt-container');
  document.querySelector('#sp-gantt-title').textContent = `${state.scenario.nome} — ${formatYearRange(state.year, state.endYear)}`;
  updateGanttScale(items.length > 0 && state.year < state.endYear);
  renderMaintenanceLegend(document.querySelector('#sp-type-legend'), items.map((item) => item.tipo_codigo));

  if (!items.length) {
    currentGanttItemsByKey = new Map();
    container.innerHTML = '<div class="view-message">Nenhuma manutenção encontrada para os filtros selecionados neste período.</div>';
    return;
  }

  const calendar = ganttCalendar(state.year, state.endYear);

  const groups = new Map();
  items.forEach((item) => {
    const key = unitFilterKey(item.cod_ceg, item.ug);
    if (!groups.has(key)) {
      groups.set(key, {
        cod_ceg: item.cod_ceg,
        ug: item.ug,
        plantLabel: item.plantLabel,
        ugLabel: item.ugLabel,
        ugOrder: item.ugOrder,
        items: []
      });
    }
    groups.get(key).items.push(item);
  });
  const sortedGroups = [...groups.values()].sort((a, b) => a.plantLabel.localeCompare(b.plantLabel, 'pt-BR') || a.ugOrder - b.ugOrder);

  container.innerHTML = `<div class="gantt" style="${calendar.style}">
    <div class="gantt-head">
      <div class="gantt-label-head">UHE / UG</div>
      <div class="gantt-months">${calendar.monthLabels}</div>
      <div class="gantt-years">${calendar.yearLabels}</div>
    </div>
    ${sortedGroups.map((group) => {
      const lanes = assignGanttLanes(group.items, state.year, { endYear: state.endYear });
      const bars = group.items.slice().sort((a, b) => b.duracao_dias - a.duracao_dias).map((item) => {
        const pos = lanes.get(item) || { top: 17, height: 18, leftPct: 0, widthPct: 1 };
        const canEdit = item.cod_ceg === state.scenario.cod_ceg;
        const label = `${item.plantLabel} / ${item.ugLabel} — ${item.tipo_codigo} — ${formatDateBr(item.data_inicio)} a ${formatDateBr(item.data_fim)} — ${originLabel(item)}`;
        return `<button class="gantt-bar gantt-grouped-bar${item.origin === 'auto_mpp' ? ' gantt-bar-auto' : ''}" type="button" ${canEdit ? `data-sp-edit="${escapeHtml(item.key)}" data-gantt-draggable="1"` : 'aria-disabled="true"'} data-sp-item-key="${escapeHtml(item.key)}" style="--start:${pos.leftPct}%;--width:${pos.widthPct}%;--bar-top:${pos.top}px;--bar-height:${pos.height}px;--bar-color:${maintenanceBarColor(item.tipo_codigo)}" aria-label="${escapeHtml(label)}"></button>`;
      }).join('');
      return `<div class="gantt-row gantt-grouped-row" data-gantt-row-key="${escapeHtml(unitFilterKey(group.cod_ceg, group.ug))}" data-ceg="${escapeHtml(group.cod_ceg)}" data-ug="${escapeHtml(group.ug)}" data-ug-label="${escapeHtml(group.ugLabel)}" data-plant-label="${escapeHtml(group.plantLabel)}">
        <div class="gantt-label"><strong>${escapeHtml(group.ugLabel)}</strong><span>${escapeHtml(group.plantLabel)} · ${group.items.length} manutenç${group.items.length === 1 ? 'ão' : 'ões'}</span></div>
        <div class="gantt-track">${calendar.todayLine}${bars}</div>
      </div>`;
    }).join('')}
  </div>`;

  const itemsByKey = new Map(items.map((it) => [it.key, it]));
  currentGanttItemsByKey = itemsByKey;
  bindGanttTooltips(container, itemsByKey);
  attachGanttDrag({
    container,
    year: state.year,
    endYear: state.endYear,
    getItem: (bar) => {
      const it = itemsByKey.get(bar.dataset.spItemKey);
      return it ? { ...it, start: it.data_inicio, end: it.data_fim } : null;
    },
    getRowTarget: getScenarioRowTarget,
    onDrop: openScenarioRescheduleModal
  });
  ganttClipboard?.syncHighlight();
}

function renderTable(items) {
  const tbody = document.querySelector('#sp-table-body');
  document.querySelector('#sp-table-title').textContent = `Manutenções em ${formatYearRange(state.year, state.endYear)}`;

  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="view-message">Nenhuma manutenção encontrada para os filtros selecionados neste período.</td></tr>';
    return;
  }

  tbody.innerHTML = items.map((item) => `
    <tr>
      <td><strong>${escapeHtml(item.ugLabel)}</strong><br /><small>${escapeHtml(item.plantLabel)}</small></td>
      <td><span class="status-pill-planning" style="--status-color:${originColor(item)}">${escapeHtml(originLabel(item))}</span></td>
      <td><strong>${escapeHtml(item.tipo_codigo)}</strong><br /><small>${escapeHtml(item.campo_impacto)}${item.retorno_diario ? ' · 12h/dia' : ''}</small></td>
      <td>${formatDateBr(item.data_inicio)}<br />${formatDateBr(item.data_fim)}</td>
      <td><span>${fmtDurationDays(item.duracao_dias)} dia${Number(item.duracao_dias) === 1 ? '' : 's'}</span><br /><small>${fmtHours(item.horas_brutas)} · Líq. ${fmtHours(item.indisponibilidade_horas)}</small></td>
      <td>${escapeHtml(item.classificacao || 'GUM')}${item.expurgo_horas > 0 ? `<br /><small>Exp: ${fmtHours(item.expurgo_horas)}</small>` : ''}</td>
      <td><span class="planning-observation" title="${escapeHtml(item.descricao || '—')}">${escapeHtml(item.descricao || '—')}</span></td>
      <td>
        ${item.cod_ceg === state.scenario.cod_ceg ? `<div class="table-actions">
          <button class="icon-action" type="button" data-sp-edit="${escapeHtml(item.key)}" title="Editar no cenário"><i data-local-icon="pencil-square"></i></button>
          <button class="icon-action" type="button" data-sp-dup="${escapeHtml(item.key)}" title="Duplicar no cenário"><i data-local-icon="plus"></i></button>
          <button class="icon-action danger" type="button" data-sp-remove="${escapeHtml(item.key)}" title="Remover deste cenário"><i data-local-icon="clock-alert"></i></button>
        </div>` : ''}
      </td>
    </tr>
  `).join('');
  replaceLocalIcons(tbody);
}

function renderWorkspace() {
  const sc = state.scenario;
  const emptyEl = document.querySelector('#sp-empty-state');
  const workspaceEl = document.querySelector('#sp-workspace');
  if (!sc) {
    emptyEl.hidden = false;
    workspaceEl.hidden = true;
    updateHeaderAndButtons();
    return;
  }
  emptyEl.hidden = true;
  workspaceEl.hidden = false;

  const plants = selectedPlants();
  const allItems = plants.flatMap((plant) => {
    const source = plant.cod_ceg === sc.cod_ceg
      ? sc
      : { cod_ceg: plant.cod_ceg, incluirPlano: true, aplicarExpurgos: true };
    return listScenarioVisibleMaintenances(state.dados, source).map((item) => ({ ...item, plantLabel: plant.usina }));
  }).sort((a, b) => a.data_inicio.localeCompare(b.data_inicio) || a.ugOrder - b.ugOrder);
  populateFilterOptions(allItems, plants);
  const filteredItems = getFilteredMaintenances(allItems);

  updateHeaderAndButtons();
  renderImpactKpis(filteredItems);
  renderSummary(filteredItems);
  renderGantt(filteredItems);
  renderTable(filteredItems);
}

function renderScenarioEdits() {
  collaboration.queue();
  renderWorkspace();
}

function readSpPartialScheduleFromForm(form) {
  if (!form?.elements.namedItem('retorno_diario')?.checked) return null;
  const includeWeekends = Boolean(form.elements.namedItem('partialIncludeWeekends')?.checked);
  const customWeekendHours = includeWeekends && Boolean(form.elements.namedItem('partialCustomWeekend')?.checked);
  return {
    enabled: true,
    weekdayStart: form.elements.namedItem('partialWeekdayStart')?.value || DEFAULT_PARTIAL_SCHEDULE.weekdayStart,
    weekdayEnd: form.elements.namedItem('partialWeekdayEnd')?.value || DEFAULT_PARTIAL_SCHEDULE.weekdayEnd,
    includeWeekends,
    customWeekendHours,
    saturdayEnabled: Boolean(form.elements.namedItem('partialSaturdayEnabled')?.checked),
    saturdayStart: form.elements.namedItem('partialSaturdayStart')?.value || DEFAULT_PARTIAL_SCHEDULE.saturdayStart,
    saturdayEnd: form.elements.namedItem('partialSaturdayEnd')?.value || DEFAULT_PARTIAL_SCHEDULE.saturdayEnd,
    sundayEnabled: Boolean(form.elements.namedItem('partialSundayEnabled')?.checked),
    sundayStart: form.elements.namedItem('partialSundayStart')?.value || DEFAULT_PARTIAL_SCHEDULE.sundayStart,
    sundayEnd: form.elements.namedItem('partialSundayEnd')?.value || DEFAULT_PARTIAL_SCHEDULE.sundayEnd
  };
}

function applySpPartialScheduleToForm(form, rawSchedule = null) {
  const schedule = normalizePartialSchedule(rawSchedule);
  const cfg = schedule || DEFAULT_PARTIAL_SCHEDULE;
  const retornoEl = form.elements.namedItem('retorno_diario');
  if (retornoEl) retornoEl.checked = Boolean(schedule);
  const set = (name, value) => {
    const el = form.elements.namedItem(name);
    if (el) el.value = value ?? '';
  };
  set('partialWeekdayStart', cfg.weekdayStart);
  set('partialWeekdayEnd', cfg.weekdayEnd);
  const incEl = form.elements.namedItem('partialIncludeWeekends');
  if (incEl) incEl.checked = Boolean(cfg.includeWeekends);
  const customEl = form.elements.namedItem('partialCustomWeekend');
  if (customEl) customEl.checked = Boolean(cfg.customWeekendHours);
  const satEnEl = form.elements.namedItem('partialSaturdayEnabled');
  if (satEnEl) satEnEl.checked = cfg.saturdayEnabled !== false;
  set('partialSaturdayStart', cfg.saturdayStart || cfg.weekdayStart);
  set('partialSaturdayEnd', cfg.saturdayEnd || cfg.weekdayEnd);
  const sunEnEl = form.elements.namedItem('partialSundayEnabled');
  if (sunEnEl) sunEnEl.checked = cfg.sundayEnabled !== false;
  set('partialSundayStart', cfg.sundayStart || cfg.weekdayStart);
  set('partialSundayEnd', cfg.sundayEnd || cfg.weekdayEnd);
}

function syncSpPartialSchedulePanelUI(form, inicio, fim) {
  const panel = document.querySelector('#sp-partial-schedule-panel');
  if (!panel) return { enabled: false, schedule: null, calc: null, error: '' };
  const enabled = Boolean(form.elements.namedItem('retorno_diario')?.checked);
  panel.hidden = !enabled;
  if (!enabled) return { enabled: false, schedule: null, calc: null, error: '' };

  const schedule = readSpPartialScheduleFromForm(form);
  const customWrap = panel.querySelector('[data-partial-custom-weekend-wrap]');
  const weekendDaysBox = panel.querySelector('[data-partial-weekend-days]');
  if (customWrap) customWrap.hidden = !schedule.includeWeekends;
  if (weekendDaysBox) weekendDaysBox.hidden = !(schedule.includeWeekends && schedule.customWeekendHours);

  const satStartEl = form.elements.namedItem('partialSaturdayStart');
  const satEndEl = form.elements.namedItem('partialSaturdayEnd');
  const sunStartEl = form.elements.namedItem('partialSundayStart');
  const sunEndEl = form.elements.namedItem('partialSundayEnd');
  if (satStartEl) satStartEl.disabled = !schedule.saturdayEnabled;
  if (satEndEl) satEndEl.disabled = !schedule.saturdayEnabled;
  if (sunStartEl) sunStartEl.disabled = !schedule.sundayEnabled;
  if (sunEndEl) sunEndEl.disabled = !schedule.sundayEnabled;

  const wdHours = timeRangeHours(schedule.weekdayStart, schedule.weekdayEnd);
  const satHours = schedule.saturdayEnabled ? timeRangeHours(schedule.saturdayStart, schedule.saturdayEnd) : 0;
  const sunHours = schedule.sundayEnabled ? timeRangeHours(schedule.sundayStart, schedule.sundayEnd) : 0;

  const wdBadge = panel.querySelector('[data-partial-weekday-badge]');
  const satBadge = panel.querySelector('[data-partial-sat-badge]');
  const sunBadge = panel.querySelector('[data-partial-sun-badge]');
  const summaryEl = panel.querySelector('[data-partial-summary]');

  if (wdBadge) wdBadge.textContent = Number.isFinite(wdHours) ? `${fmtHours(wdHours)}/dia` : 'Inválido';
  if (satBadge) satBadge.textContent = !schedule.saturdayEnabled ? 'Folga' : (Number.isFinite(satHours) ? fmtHours(satHours) : 'Inválido');
  if (sunBadge) sunBadge.textContent = !schedule.sundayEnabled ? 'Folga' : (Number.isFinite(sunHours) ? fmtHours(sunHours) : 'Inválido');

  try {
    validatePartialSchedule(schedule);
    if (inicio && fim && fim >= inicio) {
      const calc = calculatePartialScheduleHours(inicio, fim, schedule);
      if (summaryEl) {
        summaryEl.classList.remove('is-error');
        summaryEl.textContent = `${calc.summaryText} · Total: ${fmtHours(calc.totalHours)}`;
      }
      return { enabled: true, schedule, calc, error: '' };
    }
    if (summaryEl) {
      summaryEl.classList.remove('is-error');
      summaryEl.textContent = 'Informe um período válido para calcular o total de horas.';
    }
    return { enabled: true, schedule, calc: null, error: '' };
  } catch (err) {
    const message = err?.message || 'Configuração de horário parcial inválida.';
    if (summaryEl) {
      summaryEl.classList.add('is-error');
      summaryEl.textContent = message;
    }
    return { enabled: true, schedule, calc: null, error: message };
  }
}

function updateModalHoursControl() {
  const form = document.querySelector('#form-sp-event');
  const inicio = form.elements.namedItem('data_inicio').value;
  const fim = form.elements.namedItem('data_fim').value;
  const retorno = form.elements.namedItem('retorno_diario').checked;
  const horasRaw = form.elements.namedItem('horas_brutas').value;
  const expRaw = form.elements.namedItem('expurgo_horas').value;
  const partialState = syncSpPartialSchedulePanelUI(form, inicio, fim);

  const totalEl = document.querySelector('#sp-ctrl-total');
  const metaEl = document.querySelector('#sp-ctrl-meta');
  const purgedEl = document.querySelector('#sp-ctrl-purged');
  const netEl = document.querySelector('#sp-ctrl-net');
  const warnEl = document.querySelector('#sp-ctrl-warning');
  const box = document.querySelector('#sp-hours-control');

  if (!inicio || !fim || fim < inicio) {
    totalEl.textContent = '—';
    metaEl.textContent = 'Informe um período válido';
    purgedEl.textContent = '—';
    netEl.textContent = '—';
    warnEl.hidden = true;
    box.classList.remove('is-exceeded');
    return;
  }

  if (partialState.enabled && partialState.error) {
    totalEl.textContent = '—';
    metaEl.textContent = 'Horário parcial inválido';
    purgedEl.textContent = '—';
    netEl.textContent = '—';
    warnEl.hidden = false;
    warnEl.textContent = partialState.error;
    box.classList.add('is-exceeded');
    return;
  }

  try {
    const res = resumirManutencaoSimulada({
      data_inicio: inicio,
      data_fim: fim,
      retorno_diario: retorno,
      partial_schedule: partialState.enabled ? partialState.schedule : null,
      horas_brutas: horasRaw === '' ? undefined : Number(horasRaw),
      expurgada: Number(expRaw) > 0,
      expurgo_horas: Number(expRaw) || 0,
      destino_expurgo: form.elements.namedItem('destino_expurgo').value,
      campo_impacto: form.elements.namedItem('campo_impacto').value
    }, { aplicarExpurgos: true });

    totalEl.textContent = fmtHours(res.horas_brutas);
    metaEl.textContent = partialState.enabled && partialState.calc
      ? partialState.calc.summaryText
      : `${res.duracao_dias} dia${res.duracao_dias === 1 ? '' : 's'}${retorno ? ' · 12h/dia' : ''}`;
    purgedEl.textContent = fmtHours(res.expurgo_horas);
    netEl.textContent = fmtHours(res.indisponibilidade_horas);
    warnEl.hidden = true;
    box.classList.remove('is-exceeded');
  } catch (err) {
    totalEl.textContent = '—';
    metaEl.textContent = 'Verifique as horas';
    purgedEl.textContent = '—';
    netEl.textContent = '—';
    warnEl.hidden = false;
    warnEl.textContent = err?.message || 'Horas inválidas.';
    box.classList.add('is-exceeded');
  }
}

function updateModalEventDuration() {
  const form = document.querySelector('#form-sp-event');
  if (!form) return;
  const hoursInput = form.elements.namedItem('horas_brutas');
  const inicio = form.elements.namedItem('data_inicio')?.value || '';
  const fim = form.elements.namedItem('data_fim')?.value || '';
  const retorno = Boolean(form.elements.namedItem('retorno_diario')?.checked);
  const partialSchedule = retorno ? readSpPartialScheduleFromForm(form) : null;
  const campoImpacto = form.elements.namedItem('campo_impacto')?.value || 'HDP';
  try {
    const res = resumirManutencaoSimulada({
      data_inicio: inicio,
      data_fim: fim,
      retorno_diario: retorno,
      partial_schedule: partialSchedule,
      horas_brutas: undefined,
      expurgada: false,
      expurgo_horas: 0,
      campo_impacto: campoImpacto
    });
    if (hoursInput) hoursInput.value = String(res.horas_brutas);
  } catch {
    if (hoursInput) hoursInput.value = '';
  }
  updateModalHoursControl();
}

function computeRescheduledHours(item, newStart, newEnd) {
  const origDur = diffIsoDays(item.data_inicio, item.data_fim);
  const nextDur = diffIsoDays(newStart, newEnd);
  const rate = item.retorno_diario ? 12 : 24;
  let horasBrutas = Number(item.horas_brutas);
  if (item.partial_schedule) {
    try {
      horasBrutas = calculatePartialScheduleHours(newStart, newEnd, item.partial_schedule).totalHours;
    } catch {
      horasBrutas = nextDur * rate;
    }
  } else if (nextDur !== origDur || !Number.isFinite(horasBrutas) || horasBrutas > nextDur * 24) {
    horasBrutas = nextDur * rate;
  }
  const expurgoHoras = Math.min(horasBrutas, Math.max(0, Number(item.expurgo_horas) || 0));
  return { origDur, nextDur, horasBrutas, expurgoHoras };
}

function updateScenarioRescheduleCompare() {
  const drop = state.pendingReschedule;
  const form = document.querySelector('#form-sp-reschedule');
  const box = document.querySelector('#sp-reschedule-compare');
  const hoursNote = document.querySelector('#sp-reschedule-hours-note');
  const titleEl = document.querySelector('#sp-reschedule-title');
  if (!drop || !form || !box) return;

  const newStart = form.elements.namedItem('data_inicio').value || drop.newStart;
  const newEnd = form.elements.namedItem('data_fim').value || drop.newEnd;
  const selectedUg = form.elements.namedItem('ug')?.value || String(drop.item.ug);
  const ugChanged = String(selectedUg) !== String(drop.item.ug);
  const datesChanged = newStart !== drop.origStart || newEnd !== drop.origEnd;
  const origUgLabel = drop.item.ugLabel || scenarioUgLabel(drop.item.ug);
  const nextUgLabel = scenarioUgLabel(selectedUg);

  if (titleEl) {
    if (ugChanged && datesChanged) titleEl.textContent = 'Confirmar alteração de UG e datas no cenário';
    else if (ugChanged) titleEl.textContent = 'Confirmar transferência de UG no cenário';
    else titleEl.textContent = 'Confirmar alteração de datas no cenário';
  }

  const { origDur, nextDur, horasBrutas, expurgoHoras } = computeRescheduledHours(drop.item, newStart, newEnd);
  const shiftDays = Math.round((Date.parse(`${newStart}T00:00:00Z`) - Date.parse(`${drop.origStart}T00:00:00Z`)) / 86400000);
  const dateBadge = Number.isFinite(shiftDays) && shiftDays !== 0
    ? `${shiftDays > 0 ? '+' : ''}${shiftDays} d`
    : `${nextDur} d`;
  const deltaBadge = ugChanged && datesChanged
    ? `${dateBadge} · Troca de UG`
    : ugChanged
      ? 'Troca de UG'
      : dateBadge;

  box.innerHTML = `
    <div class="gantt-confirm-slot">
      <span>${ugChanged ? 'Origem atual' : 'Período atual'}</span>
      ${ugChanged ? `<em class="gantt-confirm-ug">${escapeHtml(origUgLabel)}</em>` : ''}
      <strong>${formatDatePtBr(drop.origStart)} a ${formatDatePtBr(drop.origEnd)}</strong>
      <small>${origDur} dia${origDur === 1 ? '' : 's'}</small>
    </div>
    <div class="gantt-confirm-arrow">${escapeHtml(deltaBadge)}</div>
    <div class="gantt-confirm-slot is-next">
      <span>${ugChanged ? 'Novo destino' : 'Novo período'}</span>
      ${ugChanged ? `<em class="gantt-confirm-ug">${escapeHtml(nextUgLabel)}</em>` : ''}
      <strong>${formatDatePtBr(newStart)} a ${formatDatePtBr(newEnd)}</strong>
      <small>${nextDur} dia${nextDur === 1 ? '' : 's'}</small>
    </div>
  `;

  if (hoursNote) {
    hoursNote.textContent = nextDur === origDur
      ? `Duração preservada (${nextDur} d): ${fmtHours(horasBrutas)} brutas${expurgoHoras > 0 ? ` (${fmtHours(expurgoHoras)} expurgadas)` : ''}.`
      : `Duração ajustada para ${nextDur} d: ${fmtHours(horasBrutas)} brutas${expurgoHoras > 0 ? ` (${fmtHours(expurgoHoras)} expurgadas)` : ''}.`;
  }
}

function openScenarioRescheduleModal(dropInfo) {
  state.pendingReschedule = dropInfo;
  const { item, newStart, newEnd, target } = dropInfo;
  const dialog = document.querySelector('#modal-sp-reschedule');
  const form = document.querySelector('#form-sp-reschedule');
  form.reset();

  const ugSelect = form.elements.namedItem('ug');
  if (ugSelect && state.scenario) {
    const ugs = getUgsForCeg(state.dados, state.scenario.cod_ceg);
    ugSelect.replaceChildren(
      ...ugs.map((g) => new Option(g.unitName || `UG${String(g.ug).padStart(2, '0')}`, String(g.ug))),
      new Option('Todas as UGs da UHE', 'ALL')
    );
    ugSelect.value = String(target?.ug || item.ug);
  }

  document.querySelector('#sp-reschedule-cow-notice').hidden = item.origin !== 'official';
  document.querySelector('#sp-reschedule-summary').textContent = `${item.ugLabel} · ${item.tipo_codigo}${item.descricao ? ` — ${item.descricao}` : ''}`;
  document.querySelector('#sp-reschedule-status').textContent = '';

  form.elements.namedItem('data_inicio').value = newStart;
  form.elements.namedItem('data_fim').value = newEnd;
  updateScenarioRescheduleCompare();
  dialog.showModal();
}

function openEventModal(mode, item = null) {
  const sc = state.scenario;
  if (!sc) return;
  const form = document.querySelector('#form-sp-event');
  form.reset();
  document.querySelector('#sp-event-status').textContent = '';

  const ugs = getUgsForCeg(state.dados, sc.cod_ceg);
  document.querySelector('#sp-ev-ug').replaceChildren(
    ...ugs.map((g) => new Option(g.unitName || `UG${String(g.ug).padStart(2, '0')}`, String(g.ug))),
    new Option('Todas as UGs da UHE', 'ALL')
  );

  const tipos = (state.dados?.tipos_manutencao || []).map((t) => t.code).filter(Boolean);
  const tipoOptions = [...new Set(['MPP0', 'MPP1', 'MPP2', 'MOD', 'MPAIE', 'C. PROG', ...tipos])];
  if (item?.tipo_codigo && !tipoOptions.includes(item.tipo_codigo)) tipoOptions.unshift(item.tipo_codigo);
  document.querySelector('#sp-ev-tipo').replaceChildren(
    ...tipoOptions.map((code) => new Option(code, code))
  );

  const clsList = (state.dados?.classificacoes_ons || []).filter((c) => c.aplica_uhe);
  document.querySelector('#sp-ev-classificacao').replaceChildren(
    ...clsList.map((c) => new Option(`${c.codigo} — ${c.nome}`, c.codigo))
  );

  const cowNotice = document.querySelector('#sp-event-cow-notice');
  const removeBtn = document.querySelector('#btn-sp-event-remove');

  if (mode === 'create') {
    state.editingContext = { mode: 'create' };
    document.querySelector('#sp-event-modal-mode').textContent = 'NOVA MANUTENÇÃO NO CENÁRIO';
    document.querySelector('#sp-event-modal-title').textContent = 'Programar manutenção';
    document.querySelector('#btn-sp-event-apply').textContent = 'Adicionar ao cenário';
    cowNotice.hidden = true;
    removeBtn.hidden = true;

    const defaultDate = `${state.year}-01-15`;
    const [selectedUg, ...otherUgs] = unitFilter.values();
    const defaultUg = [...ugs.map((g) => String(g.ug)), 'ALL'].find((ug) => (
      otherUgs.length === 0 && unitFilterKey(state.scenario.cod_ceg, ug) === selectedUg
    ));
    form.elements.namedItem('ug').value = defaultUg ?? (ugs[0] ? String(ugs[0].ug) : 'ALL');
    form.elements.namedItem('tipo_codigo').value = 'MPP1';
    form.elements.namedItem('campo_impacto').value = 'HDP';
    form.elements.namedItem('classificacao').value = 'GUM';
    form.elements.namedItem('data_inicio').value = defaultDate;
    form.elements.namedItem('data_fim').value = defaultDate;
    form.elements.namedItem('expurgo_horas').value = '0';
    form.elements.namedItem('destino_expurgo').value = 'HRD';
    form.elements.namedItem('estagio').value = 'Planejado';
    applySpPartialScheduleToForm(form, null);
    updateModalEventDuration();
  } else {
    state.editingContext = {
      mode: item.origin === 'official' ? 'override_official' : 'edit_sim',
      item
    };
    const isOfficial = item.origin === 'official';
    document.querySelector('#sp-event-modal-mode').textContent = isOfficial
      ? 'SOBRESCRITA NO CENÁRIO'
      : 'EDITAR MANUTENÇÃO SIMULADA';
    document.querySelector('#sp-event-modal-title').textContent = isOfficial
      ? 'Editar manutenção herdada no cenário'
      : 'Editar manutenção do cenário';
    document.querySelector('#btn-sp-event-apply').textContent = 'Aplicar ao cenário';
    cowNotice.hidden = !isOfficial;
    removeBtn.hidden = false;

    form.elements.namedItem('ug').value = item.ug;
    form.elements.namedItem('tipo_codigo').value = item.tipo_codigo;
    form.elements.namedItem('campo_impacto').value = item.campo_impacto || 'HDP';
    form.elements.namedItem('classificacao').value = item.classificacao || 'GUM';
    form.elements.namedItem('data_inicio').value = item.data_inicio;
    form.elements.namedItem('data_fim').value = item.data_fim;
    form.elements.namedItem('horas_brutas').value = item.horas_brutas != null ? String(item.horas_brutas) : '';
    form.elements.namedItem('expurgo_horas').value = String(item.expurgo_horas ?? 0);
    form.elements.namedItem('destino_expurgo').value = item.destino_expurgo === 'HDCE' ? 'HDCE' : 'HRD';
    form.elements.namedItem('estagio').value = item.auto_generated ? 'Auto (MPP)' : (item.estagio || 'Planejado');
    const initialPartial = item.partial_schedule
      ? item.partial_schedule
      : (item.retorno_diario ? LEGACY_DAILY_RETURN_SCHEDULE : null);
    applySpPartialScheduleToForm(form, initialPartial);
    form.elements.namedItem('descricao').value = item.descricao || '';
  }

  updateModalHoursControl();
  document.querySelector('#modal-sp-event').showModal();
}

function pushScenarioUndoSnapshot(label) {
  const sc = state.scenario;
  if (!sc) return;
  const snapshot = {
    label,
    eventos: JSON.parse(JSON.stringify(sc.eventos || [])),
    oficialExclusoes: [...(sc.oficialExclusoes || [])]
  };
  state.editBase ??= snapshot;
  state.undoStack.push(snapshot);
  if (state.undoStack.length > 40) state.undoStack.shift();
}

function undoLastScenarioAction() {
  const sc = state.scenario;
  if (!sc) return;
  if (!state.undoStack.length) {
    showToast('Nenhuma ação para desfazer neste cenário.');
    return;
  }
  const snap = state.undoStack.pop();
  sc.eventos = structuredClone(snap.eventos);
  sc.oficialExclusoes = [...snap.oficialExclusoes];
  ganttClipboard?.clear();
  renderScenarioEdits();
  showToast(`Ação desfeita: ${snap.label}.`);
}

function handleScenarioSaveShortcut() {
  if (!state.scenario || state.saving) return;
  if (canEditCurrentScenario()) {
    if (isDirty()) {
      void saveCurrentScenario();
    } else {
      showToast('Nenhuma alteração pendente para salvar no cenário.');
    }
    return;
  }
  if (canSaveCopy()) {
    openSaveAsModal();
    return;
  }
  showToast('Sem permissão para salvar alterações neste cenário.', 'warning');
}

function removeMaintenanceFromScenario(item) {
  const sc = state.scenario;
  if (!sc || !item) return;
  if (item.origin === 'official' && item.officialId != null) {
    pushScenarioUndoSnapshot(`ocultar ${item.tipo_codigo}`);
    const next = new Set(sc.oficialExclusoes || []);
    next.add(Number(item.officialId));
    sc.oficialExclusoes = [...next].sort((a, b) => a - b);
    showToast('Manutenção oficial ocultada apenas neste cenário.');
  } else if (item.eventUid) {
    pushScenarioUndoSnapshot(`remover ${item.tipo_codigo}`);
    sc.eventos = sc.eventos.filter((ev) => ev._uid !== item.eventUid);
    showToast('Manutenção removida do cenário.');
  }
  renderScenarioEdits();
}

function moveMaintenanceInScenario(item, { targetUg, targetUgLabel = null } = {}) {
  const sc = state.scenario;
  if (!sc || !item || !targetUg) return false;
  const destUg = String(targetUg);
  const destLabel = targetUgLabel || scenarioUgLabel(destUg);

  if (item.origin === 'official' && item.officialId != null) {
    pushScenarioUndoSnapshot(`mover ${item.tipo_codigo} para ${destLabel}`);
    const nextExcl = new Set(sc.oficialExclusoes || []);
    nextExcl.add(Number(item.officialId));
    sc.oficialExclusoes = [...nextExcl].sort((a, b) => a - b);
    sc.eventos.push({
      _uid: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      cod_ceg: sc.cod_ceg,
      ug: destUg,
      tipo_id: item.tipo_id ?? null,
      tipo_codigo: item.tipo_codigo,
      campo_impacto: item.campo_impacto || 'HDP',
      data_inicio: item.data_inicio,
      data_fim: item.data_fim,
      classificacao: item.classificacao || 'GUM',
      retorno_diario: Boolean(item.retorno_diario || item.partial_schedule),
      partial_schedule: item.partial_schedule ? structuredClone(item.partial_schedule) : null,
      horas_brutas: item.horas_brutas,
      expurgada: Boolean(item.expurgo_horas > 0),
      expurgo_horas: Number(item.expurgo_horas) || 0,
      destino_expurgo: item.destino_expurgo || 'HRD',
      estagio: 'Reprogramado',
      auto_generated: false,
      descricao: item.descricao || item.tipo_codigo
    });
  } else if (item.eventUid) {
    const targetEv = sc.eventos.find((ev) => ev._uid === item.eventUid);
    if (!targetEv) {
      showToast('A manutenção recortada não está mais disponível no cenário.', 'warning');
      return false;
    }
    pushScenarioUndoSnapshot(`mover ${item.tipo_codigo} para ${destLabel}`);
    targetEv.ug = destUg;
    delete targetEv.ugs;
  } else {
    return false;
  }

  renderScenarioEdits();
  showToast(`Manutenção movida para ${destLabel}. Pressione Ctrl+S para salvar o cenário.`);
  return true;
}

function duplicateMaintenanceInScenario(item, { targetUg = null, targetUgLabel = null } = {}) {
  const sc = state.scenario;
  if (!sc || !item) return;
  const destUg = targetUg || item.ug;
  const destLabel = targetUgLabel || scenarioUgLabel(destUg);
  pushScenarioUndoSnapshot(`duplicar ${item.tipo_codigo} em ${destLabel}`);
  const sameUg = String(destUg) === String(item.ug);
  const rawBaseDesc = String(item.descricao || item.tipo_codigo || '').trim().replace(/\s*\(cópia\)$/i, '').trim();
  const suffix = ' (cópia)';
  const descricao = sameUg
    ? (rawBaseDesc ? `${rawBaseDesc.slice(0, 200 - suffix.length)}${suffix}` : `${item.tipo_codigo}${suffix}`.slice(0, 200))
    : (rawBaseDesc || item.tipo_codigo || '').slice(0, 200);
  const copy = {
    _uid: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    cod_ceg: sc.cod_ceg,
    ug: destUg,
    tipo_id: item.tipo_id ?? null,
    tipo_codigo: item.tipo_codigo,
    campo_impacto: item.campo_impacto || 'HDP',
    data_inicio: item.data_inicio,
    data_fim: item.data_fim,
    classificacao: item.classificacao || 'GUM',
    retorno_diario: Boolean(item.retorno_diario || item.partial_schedule),
    partial_schedule: item.partial_schedule ? structuredClone(item.partial_schedule) : null,
    horas_brutas: item.horas_brutas,
    expurgada: Boolean(item.expurgo_horas > 0),
    expurgo_horas: Number(item.expurgo_horas) || 0,
    destino_expurgo: item.destino_expurgo || 'HRD',
    estagio: 'Planejado',
    descricao,
    auto_generated: false
  };
  sc.eventos.push(copy);
  renderScenarioEdits();
  showToast(`Manutenção duplicada em ${destLabel}. Clique em "Salvar cenário" para gravar.`);
}

function openExcludedModal() {
  const sc = state.scenario;
  if (!sc) return;
  const exclIds = new Set(sc.oficialExclusoes || []);
  const officialById = new Map(
    (state.dados?.manutencoes_eventos || []).map((ev) => [Number(ev.id_evento), ev])
  );
  const tbody = document.querySelector('#sp-excluded-tbody');
  const rows = [...exclIds].map((id) => {
    const ev = officialById.get(id);
    if (!ev) {
      return `<tr>
        <td>—</td><td>ID #${id}</td><td>—</td><td>—</td><td>Registro oficial não localizado</td>
        <td><button type="button" class="sim-btn-mini" data-restore-official="${id}">Restaurar</button></td>
      </tr>`;
    }
    return `<tr>
      <td>${escapeHtml(ev.ug_str || `UG${String(ev.numero_ug).padStart(2, '0')}`)}</td>
      <td>${escapeHtml(ev.tipo_manut || 'OUTROS')}</td>
      <td>${formatDateBr(ev.data_inicio)} a ${formatDateBr(ev.data_fim)}</td>
      <td>${fmtHours(ev.horas_brutas)}</td>
      <td>${escapeHtml(ev.descricao_completa || ev.descricao_breve || '—')}</td>
      <td><button type="button" class="sim-btn-mini sim-btn-soft-primary" data-restore-official="${id}">Restaurar</button></td>
    </tr>`;
  });
  tbody.innerHTML = rows.length ? rows.join('') : '<tr><td colspan="6" class="sim-empty">Nenhuma manutenção oficial ocultada.</td></tr>';
  document.querySelector('#modal-sp-excluded').showModal();
}

async function saveCurrentScenario() {
  const sc = state.scenario;
  if (!sc || !canEditCurrentScenario() || state.saving) return;
  state.saving = true;
  updateHeaderAndButtons();
  try {
    let savedDraft;
    const res = await collaboration.save(sc.id, () => {
      savedDraft = structuredClone(state.scenario);
      return buildScenarioSavePayload(savedDraft, state.dados);
    });
    const updated = res?.item;
    if (Number(updated?.id) !== sc.id || updated.persisted === false) {
      throw new Error('O servidor não confirmou a gravação do cenário.');
    }
    if (state.scenario?.id !== sc.id || state.collaborationDetached) return;
    state.scenario.version = updated.alterado_em ?? state.scenario.version;
    state.savedSignature = scenarioSignature(savedDraft);
    state.baselineEval = evaluateScenarioProjection(state.dados, savedDraft);
    state.editBase = state.savedSignature === scenarioSignature(state.scenario) ? null : savedDraft;
    state.undoStack = [];
    showBanner('');
    renderWorkspace();
    showToast('Alterações salvas no cenário (Plano Oficial preservado).', 'success');
  } catch (err) {
    if (!state.collaborationDetached) {
      showBanner(err?.message || 'Não foi possível salvar o cenário.', 'error');
    }
  } finally {
    state.saving = false;
    updateHeaderAndButtons();
  }
}

function suggestCopyName(name) {
  const base = String(name || 'Cenário').trim();
  const suffix = ' (cópia)';
  return `${base.slice(0, Math.max(1, 100 - suffix.length))}${suffix}`;
}

function openSaveAsModal() {
  if (!canSaveCopy()) return;
  document.querySelector('#sp-copy-name').value = suggestCopyName(state.scenario.nome);
  document.querySelector('#sp-copy-desc').value = state.scenario.descricao || '';
  document.querySelector('#sp-copy-feedback').textContent = '';
  document.querySelector('#modal-sp-save-as').showModal();
}

async function exportScenarioExcel() {
  const sc = state.scenario;
  if (!sc) return;
  const allItems = listScenarioVisibleMaintenances(state.dados, sc, { includeOfficial: true });
  const events = allItems.map((it) => ({
    ug: it.ug === 'ALL' ? 'ALL' : Number(it.ug),
    tipo_codigo: it.tipo_codigo,
    campo_impacto: it.campo_impacto,
    data_inicio: it.data_inicio,
    data_fim: it.data_fim,
    classificacao: it.classificacao || 'GUM',
    horas_brutas: it.horas_brutas,
    expurgo_horas: it.expurgo_horas,
    destino_expurgo: it.destino_expurgo || 'HRD',
    retorno_diario: Boolean(it.retorno_diario),
    descricao: it.descricao || it.tipo_codigo,
    origem: originLabel(it)
  }));
  if (!events.length) {
    showToast('Não há manutenções neste cenário para exportar.', 'warning');
    return;
  }

  const btn = document.querySelector('#btn-sp-export-excel');
  btn.disabled = true;
  try {
    const response = await fetch('/api/fid-simulator/export-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cod_ceg: sc.cod_ceg,
        includeOrigin: true,
        aplicarExpurgos: sc.aplicarExpurgos,
        subtitle: `Planejamento do Cenário: ${sc.nome}`,
        events
      })
    });
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      throw new Error(err.error || 'Falha ao exportar planilha.');
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `planejamento-cenario-${sc.id || 'simulado'}.xlsx`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    showToast('Planilha do cenário exportada para Excel.', 'success');
  } catch (err) {
    showBanner(err?.message || 'Erro ao exportar Excel.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function selectScenarioById(id, { discardConfirmed = false, draft = null, draftToken = null } = {}) {
  if ((!id && !draft) || state.saving) return;
  const load = ++scenarioLoad;
  if (!discardConfirmed && hasLocalChanges() && !await confirmAction({
    title: 'Trocar de cenário',
    message: 'As alterações locais do cenário atual serão descartadas.',
    confirmLabel: 'Trocar de cenário',
    variant: 'danger'
  })) {
    if (load === scenarioLoad) populateScenarioPicker();
    return;
  }
  if (load !== scenarioLoad) return;
  try {
    const res = draft ?? await getJson(`/api/fid-simulator/scenarios/${Number(id)}`);
    if (load !== scenarioLoad) return;
    if (state.saving) {
      populateScenarioPicker();
      return;
    }
    const raw = res?.item || res;
    const scenario = normalizeScenario(raw, state.dados);
    const baseline = evaluateScenarioProjection(state.dados, scenario);
    collaboration.close();
    ganttClipboard?.clear();
    state.editBase = null;
    state.undoStack = [];
    state.scenario = scenario;
    state.draftToken = draftToken;
    state.collaborationDetached = Boolean(draft);
    state.savedSignature = scenarioSignature(scenario);
    state.baselineEval = baseline;
    unitFilter.clear();
    typeFilter.reset();
    state.filterOrigin = '';
    state.filterSearch = '';
    document.querySelector('#sp-filter-polo').value = '';
    populatePlantFilters([state.scenario.cod_ceg]);
    document.querySelector('#sp-filter-origin').value = '';
    document.querySelector('#sp-filter-search').value = '';

    replaceScenarioUrl({ ceg: scenario.cod_ceg, id: scenario.id, draft: draftToken });

    populateScenarioPicker();
    showBanner('');
    renderWorkspace();
    if (scenario.id) collaboration.open({ id: scenario.id, version: scenario.version, canEdit: canEditCurrentScenario() });
  } catch (err) {
    if (load === scenarioLoad) {
      populateScenarioPicker();
      showBanner(err?.message || 'Não foi possível carregar o cenário selecionado.', 'error');
    }
  }
}

async function loadInitialData({ discardConfirmed = false } = {}) {
  const [dados, scenariosRes] = await Promise.all([
    getJson('/api/fid-simulator/data'),
    getJson('/api/fid-simulator/scenarios')
  ]);
  state.dados = dados;
  state.catalogScenarios = Array.isArray(scenariosRes?.items) ? scenariosRes.items : [];
  document.querySelector('#sp-ons-base').textContent = dados.mes_base || '—';

  const context = scenarioContext(new URLSearchParams(window.location.search));
  const draft = readScenarioDraft(context, dados);
  if (draft) {
    await selectScenarioById(null, { discardConfirmed, draft, draftToken: context.draft });
    return;
  }

  const target = state.catalogScenarios.find((s) => Number(s.id) === context.id)
    || state.catalogScenarios.find((s) => !context.ceg || s.cod_ceg === context.ceg);
  if (!target) {
    collaboration.close();
    state.scenario = null;
    state.draftToken = null;
    populateScenarioPicker();
    renderWorkspace();
    updateScenarioLinks(context);
    return;
  }
  await selectScenarioById(target.id, { discardConfirmed });
}

function bindEvents() {
  bindScenarioDraftLinks(
    () => ({ ceg: state.scenario?.cod_ceg, id: state.scenario?.id, draft: state.draftToken }),
    () => state.scenario && (hasLocalChanges() || (state.collaborationDetached && !state.draftToken))
      ? buildScenarioSavePayload(state.scenario, state.dados)
      : null
  );
  updateGanttScale = bindGanttScale(document.querySelector('#sp-gantt-scale'), document.querySelector('#sp-gantt-container'));
  yearRange = createYearRange(document.querySelector('#sp-filter-year'), {
    currentYear, minYear: currentYear - 1, maxYear: currentYear + 5,
    onChange: (year, endYear) => {
      state.year = year;
      state.endYear = endYear;
      renderWorkspace();
    }
  });
  plantFilter = createMultiSelectFilter(document.querySelector('#sp-filter-plant'), 'plant', renderWorkspace);
  unitFilter = createMultiSelectFilter(document.querySelector('#sp-filter-ug'), 'unit', renderWorkspace);
  typeFilter = createMultiSelectFilter(document.querySelector('#sp-filter-type'), 'type', renderWorkspace, {
    selectAll: true,
    defaultUnchecked: (item) => isHdfMaintenanceType(item.id)
  });
  document.querySelector('#sp-filter-polo').addEventListener('change', () => {
    populatePlantFilters();
    renderWorkspace();
  });

  document.querySelector('#sp-refresh')?.addEventListener('click', async () => {
    if (hasLocalChanges() && !await confirmAction({
      title: 'Recarregar dados',
      message: 'As alterações locais do cenário atual serão descartadas.',
      confirmLabel: 'Recarregar dados',
      variant: 'danger'
    })) return;
    void loadInitialData({ discardConfirmed: true });
  });

  document.querySelector('#sp-scenario-select')?.addEventListener('change', (e) => {
    void selectScenarioById(Number(e.target.value));
  });

  document.querySelector('#sp-filter-origin')?.addEventListener('change', (e) => {
    state.filterOrigin = e.target.value;
    renderWorkspace();
  });
  document.querySelector('#sp-filter-search')?.addEventListener('input', (e) => {
    state.filterSearch = e.target.value;
    renderWorkspace();
  });
  document.querySelector('#btn-sp-clear-filters')?.addEventListener('click', () => {
    state.year = currentYear;
    state.endYear = currentYear;
    unitFilter.clear();
    typeFilter.reset();
    state.filterOrigin = '';
    state.filterSearch = '';
    document.querySelector('#sp-filter-polo').value = '';
    populatePlantFilters([]);
    document.querySelector('#sp-filter-origin').value = '';
    document.querySelector('#sp-filter-search').value = '';
    renderWorkspace();
  });

  document.querySelectorAll('[data-sp-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeView = btn.dataset.spView;
      document.querySelectorAll('[data-sp-view]').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
      });
      document.querySelector('#sp-gantt-view').hidden = state.activeView !== 'gantt';
      document.querySelector('#sp-table-view').hidden = state.activeView !== 'table';
    });
  });

  document.querySelector('#btn-sp-new-event')?.addEventListener('click', () => openEventModal('create'));
  document.querySelector('#btn-sp-export-excel')?.addEventListener('click', () => void exportScenarioExcel());
  document.querySelector('#btn-sp-save')?.addEventListener('click', () => void saveCurrentScenario());
  document.querySelector('#btn-sp-save-as')?.addEventListener('click', openSaveAsModal);
  document.querySelector('#btn-sp-discard')?.addEventListener('click', async () => {
    const sc = state.scenario;
    const editBase = state.editBase;
    if (!sc || !await confirmAction({
      title: 'Descartar alterações locais',
      message: 'As alterações feitas por você desde a última gravação ou atualização recebida serão desfeitas.',
      confirmLabel: 'Descartar alterações',
      variant: 'danger'
    }) || state.scenario !== sc || state.editBase !== editBase || state.saving) return;
    if (canEditCurrentScenario() && editBase) {
      sc.eventos = editBase.eventos;
      sc.oficialExclusoes = editBase.oficialExclusoes;
      state.editBase = null;
      state.undoStack = [];
      ganttClipboard?.clear();
      renderScenarioEdits();
    } else {
      const draft = readScenarioDraft({ draft: state.draftToken }, state.dados);
      void selectScenarioById(sc.id, { discardConfirmed: true, draft, draftToken: state.draftToken });
    }
  });
  document.querySelector('#btn-sp-excluded')?.addEventListener('click', openExcludedModal);

  const handleMaintenanceClick = (e) => {
    const editBtn = e.target.closest('[data-sp-edit]');
    const dupBtn = e.target.closest('[data-sp-dup]');
    const removeBtn = e.target.closest('[data-sp-remove]');
    if (!editBtn && !dupBtn && !removeBtn) return;

    const allItems = listScenarioVisibleMaintenances(state.dados, state.scenario, { includeOfficial: true });
    const byKey = new Map(allItems.map((it) => [it.key, it]));
    if (editBtn) {
      const item = byKey.get(editBtn.dataset.spEdit);
      if (item) openEventModal('edit', item);
    } else if (dupBtn) {
      const item = byKey.get(dupBtn.dataset.spDup);
      if (item) duplicateMaintenanceInScenario(item);
    } else if (removeBtn) {
      const item = byKey.get(removeBtn.dataset.spRemove);
      if (item) removeMaintenanceFromScenario(item);
    }
  };
  document.querySelector('#sp-gantt-container')?.addEventListener('click', handleMaintenanceClick);
  document.querySelector('#sp-table-body')?.addEventListener('click', handleMaintenanceClick);

  const eventForm = document.querySelector('#form-sp-event');
  const handleEventFormChange = (e) => {
    const fieldName = e?.target?.name;
    if (fieldName === 'data_inicio') {
      const iniField = eventForm.elements.namedItem('data_inicio');
      const fimField = eventForm.elements.namedItem('data_fim');
      if (iniField?.value && fimField?.value && fimField.value < iniField.value) {
        fimField.value = iniField.value;
      }
    }
    if (fieldName === 'partialCustomWeekend' && e?.target?.checked) {
      const wdStart = eventForm.elements.namedItem('partialWeekdayStart')?.value || DEFAULT_PARTIAL_SCHEDULE.weekdayStart;
      const wdEnd = eventForm.elements.namedItem('partialWeekdayEnd')?.value || DEFAULT_PARTIAL_SCHEDULE.weekdayEnd;
      if (!eventForm.elements.namedItem('partialSaturdayStart')?.value) eventForm.elements.namedItem('partialSaturdayStart').value = wdStart;
      if (!eventForm.elements.namedItem('partialSaturdayEnd')?.value) eventForm.elements.namedItem('partialSaturdayEnd').value = wdEnd;
      if (!eventForm.elements.namedItem('partialSundayStart')?.value) eventForm.elements.namedItem('partialSundayStart').value = wdStart;
      if (!eventForm.elements.namedItem('partialSundayEnd')?.value) eventForm.elements.namedItem('partialSundayEnd').value = wdEnd;
    }
    if (fieldName === 'data_inicio' || fieldName === 'data_fim' || fieldName === 'retorno_diario') {
      updateModalEventDuration();
    } else if (fieldName && fieldName.startsWith('partial')) {
      updateModalEventDuration();
    } else {
      updateModalHoursControl();
    }
  };
  eventForm?.addEventListener('input', handleEventFormChange);
  eventForm?.addEventListener('change', handleEventFormChange);
  eventForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const sc = state.scenario;
    if (!sc) return;
    const statusEl = document.querySelector('#sp-event-status');
    statusEl.textContent = '';

    const dataInicio = eventForm.elements.namedItem('data_inicio').value;
    const dataFim = eventForm.elements.namedItem('data_fim').value;
    const horasRaw = eventForm.elements.namedItem('horas_brutas').value;
    const expRaw = eventForm.elements.namedItem('expurgo_horas').value;
    const retorno = eventForm.elements.namedItem('retorno_diario').checked;
    const partialSchedule = retorno ? readSpPartialScheduleFromForm(eventForm) : null;
    const campo = eventForm.elements.namedItem('campo_impacto').value;
    const destino = eventForm.elements.namedItem('destino_expurgo').value;

    let summary;
    try {
      if (partialSchedule) validatePartialSchedule(partialSchedule);
      summary = resumirManutencaoSimulada({
        data_inicio: dataInicio,
        data_fim: dataFim,
        retorno_diario: retorno,
        partial_schedule: partialSchedule,
        horas_brutas: horasRaw === '' ? undefined : Number(horasRaw),
        expurgada: Number(expRaw) > 0,
        expurgo_horas: Number(expRaw) || 0,
        destino_expurgo: destino,
        campo_impacto: campo
      }, { aplicarExpurgos: true });
    } catch (err) {
      statusEl.textContent = err?.message || 'Dados inválidos para a manutenção.';
      return;
    }

    const estagio = eventForm.elements.namedItem('estagio').value;
    const nextEvent = {
      _uid: state.editingContext?.mode === 'edit_sim'
        ? state.editingContext.item.eventUid
        : `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      cod_ceg: sc.cod_ceg,
      ug: eventForm.elements.namedItem('ug').value,
      tipo_id: null,
      tipo_codigo: eventForm.elements.namedItem('tipo_codigo').value || campo,
      campo_impacto: campo,
      data_inicio: dataInicio,
      data_fim: dataFim,
      classificacao: eventForm.elements.namedItem('classificacao').value || 'GUM',
      retorno_diario: retorno,
      partial_schedule: partialSchedule,
      horas_brutas: horasRaw === '' ? undefined : summary.horas_brutas,
      expurgada: summary.expurgo_horas > 0,
      expurgo_horas: summary.expurgo_horas,
      destino_expurgo: destino,
      estagio,
      auto_generated: estagio === 'Auto (MPP)',
      descricao: eventForm.elements.namedItem('descricao').value.trim()
    };

    if (state.editingContext?.mode === 'override_official') {
      pushScenarioUndoSnapshot(`substituir ${nextEvent.tipo_codigo}`);
      const officialId = Number(state.editingContext.item.officialId);
      const nextExcl = new Set(sc.oficialExclusoes || []);
      nextExcl.add(officialId);
      sc.oficialExclusoes = [...nextExcl].sort((a, b) => a - b);
      sc.eventos.push(nextEvent);
      showToast('Manutenção substituída apenas neste cenário.');
    } else if (state.editingContext?.mode === 'edit_sim') {
      pushScenarioUndoSnapshot(`editar ${nextEvent.tipo_codigo}`);
      const idx = sc.eventos.findIndex((ev) => ev._uid === nextEvent._uid);
      if (idx >= 0) {
        const previous = sc.eventos[idx];
        if (previous.ugs && previous.ug === nextEvent.ug) nextEvent.ugs = previous.ugs;
        if (previous.tipo_codigo === nextEvent.tipo_codigo) nextEvent.tipo_id = previous.tipo_id;
        sc.eventos[idx] = nextEvent;
      }
      else sc.eventos.push(nextEvent);
      showToast('Manutenção atualizada no cenário.');
    } else {
      pushScenarioUndoSnapshot(`adicionar ${nextEvent.tipo_codigo}`);
      sc.eventos.push(nextEvent);
      showToast('Manutenção adicionada ao cenário.');
    }

    showEventPeriod(dataInicio, dataFim);
    document.querySelector('#modal-sp-event').close();
    renderScenarioEdits();
  });

  document.querySelector('#btn-sp-event-remove')?.addEventListener('click', () => {
    const item = state.editingContext?.item;
    document.querySelector('#modal-sp-event').close();
    if (item) removeMaintenanceFromScenario(item);
  });

  document.querySelector('#sp-excluded-tbody')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-restore-official]');
    if (!btn || !state.scenario) return;
    pushScenarioUndoSnapshot('restaurar manutenção oficial');
    const id = Number(btn.dataset.restoreOfficial);
    state.scenario.oficialExclusoes = (state.scenario.oficialExclusoes || []).filter((x) => Number(x) !== id);
    openExcludedModal();
    renderScenarioEdits();
    showToast('Manutenção oficial restaurada neste cenário.');
  });

  document.querySelector('#btn-sp-restore-all')?.addEventListener('click', () => {
    if (!state.scenario) return;
    pushScenarioUndoSnapshot('restaurar todas as oficiais');
    state.scenario.oficialExclusoes = [];
    document.querySelector('#modal-sp-excluded').close();
    renderScenarioEdits();
    showToast('Todas as manutenções oficiais ocultadas foram restauradas.');
  });

  document.querySelector('#form-sp-save-as')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sc = state.scenario;
    if (!canSaveCopy()) return;
    const feedback = document.querySelector('#sp-copy-feedback');
    const name = document.querySelector('#sp-copy-name').value.trim();
    const desc = document.querySelector('#sp-copy-desc').value.trim();
    if (!name) {
      feedback.textContent = 'Informe o nome da nova cópia.';
      return;
    }
    feedback.textContent = '';
    try {
      const payload = buildScenarioSavePayload(sc, state.dados, { nomeOverride: name, descricaoOverride: desc });
      const res = await sendJson('/api/fid-simulator/scenarios', 'POST', payload);
      const created = res?.item;
      if (!created?.id) throw new Error('O servidor não retornou o cenário criado.');
      document.querySelector('#modal-sp-save-as').close();
      const scenariosRes = await getJson('/api/fid-simulator/scenarios');
      state.catalogScenarios = Array.isArray(scenariosRes?.items) ? scenariosRes.items : [];
      if (state.scenario === sc) await selectScenarioById(created.id, { discardConfirmed: true });
      showToast(`Cópia "${name}" criada com sucesso.`, 'success');
    } catch (err) {
      feedback.textContent = err?.message || 'Não foi possível salvar a cópia.';
    }
  });

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  });

  const spRescheduleDialog = document.querySelector('#modal-sp-reschedule');
  const spRescheduleForm = document.querySelector('#form-sp-reschedule');
  spRescheduleForm?.elements.namedItem('ug')?.addEventListener('change', updateScenarioRescheduleCompare);
  spRescheduleForm?.elements.namedItem('data_inicio')?.addEventListener('change', updateScenarioRescheduleCompare);
  spRescheduleForm?.elements.namedItem('data_fim')?.addEventListener('change', updateScenarioRescheduleCompare);
  spRescheduleForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const drop = state.pendingReschedule;
    const sc = state.scenario;
    if (!drop || !sc) return;

    const statusEl = document.querySelector('#sp-reschedule-status');
    const newUg = spRescheduleForm.elements.namedItem('ug')?.value || drop.item.ug;
    const newStart = spRescheduleForm.elements.namedItem('data_inicio').value;
    const newEnd = spRescheduleForm.elements.namedItem('data_fim').value;
    if (!newStart || !newEnd || newEnd < newStart) {
      statusEl.textContent = 'A data final não pode ser anterior à data inicial.';
      return;
    }

    const item = drop.item;
    const ugChanged = String(newUg) !== String(item.ug);
    const { horasBrutas, expurgoHoras } = computeRescheduledHours(item, newStart, newEnd);

    pushScenarioUndoSnapshot(ugChanged ? `mover ${item.tipo_codigo}` : `reprogramar ${item.tipo_codigo}`);

    if (item.origin === 'official' && item.officialId != null) {
      const nextExcl = new Set(sc.oficialExclusoes || []);
      nextExcl.add(Number(item.officialId));
      sc.oficialExclusoes = [...nextExcl].sort((a, b) => a - b);
      sc.eventos.push({
        _uid: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        cod_ceg: sc.cod_ceg,
        ug: newUg,
        tipo_id: item.tipo_id ?? null,
        tipo_codigo: item.tipo_codigo,
        campo_impacto: item.campo_impacto || 'HDP',
        data_inicio: newStart,
        data_fim: newEnd,
        classificacao: item.classificacao || 'GUM',
        retorno_diario: Boolean(item.retorno_diario || item.partial_schedule),
        partial_schedule: item.partial_schedule ? structuredClone(item.partial_schedule) : null,
        horas_brutas: horasBrutas,
        expurgada: expurgoHoras > 0,
        expurgo_horas: expurgoHoras,
        destino_expurgo: item.destino_expurgo || 'HRD',
        estagio: 'Reprogramado',
        auto_generated: false,
        descricao: item.descricao || item.tipo_codigo
      });
    } else if (item.eventUid) {
      const target = sc.eventos.find((ev) => ev._uid === item.eventUid);
      if (target) {
        target.ug = newUg;
        if (ugChanged) delete target.ugs;
        target.data_inicio = newStart;
        target.data_fim = newEnd;
        target.horas_brutas = horasBrutas;
        target.expurgada = expurgoHoras > 0;
        target.expurgo_horas = expurgoHoras;
      }
    }

    showEventPeriod(newStart, newEnd);

    state.pendingReschedule = null;
    spRescheduleDialog.close();
    renderScenarioEdits();
    showToast(
      ugChanged
        ? 'Manutenção movida de UG neste cenário. Clique em "Salvar cenário" para gravar.'
        : 'Datas reprogramadas neste cenário. Clique em "Salvar cenário" para gravar.'
    );
  });
  spRescheduleDialog?.addEventListener('close', () => {
    if (state.pendingReschedule) {
      state.pendingReschedule.revert();
      state.pendingReschedule = null;
    }
  });

  ganttClipboard = attachGanttClipboard({
    container: document.querySelector('#sp-gantt-container'),
    isActive: () => Boolean(state.scenario) && state.activeView === 'gantt',
    canUndo: () => Boolean(state.scenario) && state.activeView === 'gantt',
    canSave: () => Boolean(state.scenario),
    barSelector: '[data-sp-item-key]',
    getItemKey: (bar) => bar.dataset.spItemKey,
    getItem: (bar) => currentGanttItemsByKey.get(bar.dataset.spItemKey) || null,
    canCopy: (item) => item.cod_ceg === state.scenario?.cod_ceg,
    getRowTarget: getScenarioRowTarget,
    onCopy: ({ item, denied }) => {
      if (denied) {
        showToast('Só é possível copiar manutenções da UHE do cenário ativo.', 'warning');
        return;
      }
      showToast(`Evento "${item.descricao || item.tipo_codigo}" copiado. Posicione o cursor na UG desejada e pressione Ctrl+V.`);
    },
    onCut: ({ item, denied }) => {
      if (denied) {
        showToast('Só é possível recortar manutenções da UHE do cenário ativo.', 'warning');
        return;
      }
      showToast(`Evento "${item.descricao || item.tipo_codigo}" recortado. Posicione o cursor na UG de destino e pressione Ctrl+V para mover.`);
    },
    onPaste: ({ item, target, forbiddenRow, mode, clearClipboard }) => {
      if (mode === 'cut') {
        if (forbiddenRow) {
          showToast('Só é possível mover manutenções para UGs da UHE do cenário ativo.', 'warning');
          return;
        }
        if (!target || String(target.ug) === String(item.ug)) {
          showToast('Posicione o cursor sobre outra UG da UHE do cenário e pressione Ctrl+V para mover.');
          return;
        }
        if (moveMaintenanceInScenario(item, { targetUg: target.ug, targetUgLabel: target.ugLabel })) {
          clearClipboard();
        }
        return;
      }
      if (forbiddenRow) {
        showToast('Só é possível colar manutenções nas UGs da UHE do cenário ativo.', 'warning');
        return;
      }
      duplicateMaintenanceInScenario(item, {
        targetUg: target?.ug || null,
        targetUgLabel: target?.ugLabel || null
      });
    },
    onDelete: ({ item, denied, clearClipboardIfMatches }) => {
      if (denied) {
        showToast('Só é possível remover manutenções da UHE do cenário ativo.', 'warning');
        return;
      }
      clearClipboardIfMatches();
      removeMaintenanceFromScenario(item);
    },
    onUndo: undoLastScenarioAction,
    onSave: handleScenarioSaveShortcut
  });

  window.addEventListener('beforeunload', (e) => {
    if (hasLocalChanges() || hasEditsSinceSync()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

async function init() {
  replaceLocalIcons();
  bindEvents();
  try {
    await initializeAuthenticatedPage();
    await loadInitialData();
  } catch (err) {
    showBanner(err?.message || 'Não foi possível carregar o planejamento do cenário.', 'error');
  }
}

void init();
