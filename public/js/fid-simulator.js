import {
  BulkSpreadsheet,
  createMaintenanceColumns,
  buildBulkRowSearchText,
  matchesBulkSearch,
  normalizeBulkSearchText
} from './bulk-spreadsheet.mjs?v=20261204-1';
import { getJson } from './api.js';
import { bindScenarioDraftLinks, readScenarioDraft, replaceScenarioUrl, scenarioContext, updateScenarioLinks } from './fid-scenario-navigation.mjs';
import { createFidCollaboration, renderFidCollaborationPresence } from './fid-collaboration.mjs?v=20261207-3';
import { initializeAuthenticatedPage, canAccess } from './auth-session.js?v=20261210-sidebar';
import { replaceLocalIcons } from './icons.js';
import { confirmAction, createToast } from './ui-feedback.mjs?v=20261207-3';
import { fidChartFilename } from './fid-chart-filename.mjs';
import { normalizeScenario } from './fid-scenario-model.mjs';
import { buildFidScenarioExport, canExportFidScenario, downloadFidScenarioJson, projectionHourTotals } from './fid-scenario-export.mjs';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import { flowTooltipChrome, renderFlowImpactTooltip, buildMonthlyFlowEventsIndex } from './fid-flow-tooltip.mjs?v=20261204-5';
import {
  CAMPOS,
  mesDe,
  moverMes,
  horasMes,
  idReferenciaPadraoPct,
  projetarPlanoOficial,
  projetar,
  normalizarPeriodosReferencia,
  construirEdicoesPlano,
  resumirManutencaoSimulada,
  ratearManutencaoSimulada,
  buildEventDaySlices,
  resolveDayPriorityIntervals
} from './fid-engine.mjs?v=20261210-2';

const CEG_JUPIA = 'UHE.PH.SP.001282-3.01';
const CHART_TITLES = { id: 'ID(%)', fid: 'FID Bruto / MRA', taxas: 'TEIFa & TEIP', fluxo: 'Entrada / Saída (60m)' };
const showToast = createToast('#sim-toast', 3000);
const RESET_Y_ICON_PATH = 'path://M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z';

const state = {
  dados: null,
  polo: '',
  ceg: null,
  horizonte: 24,
  maxHorizonte: 120,
  maxPlanYear: null,
  idRefPct: null,
  periodosReferencia: [],
  referenceCeg: null,
  incluirPlano: true,
  aplicarExpurgos: true,
  metricaSim: 'id',
  mesEdicao: null,
  edicoesManuais: {},
  eventosSimulados: [],
  mppExclusoes: [],
  oficialExclusoes: [],
  editingEventUid: null,
  cenarioAtivo: null,
  cenariosCount: 0,
  cenariosCache: [],
  scenariosScope: 'all',
  scenariosSearch: '',
  scenariosViewMode: 'tree',
  scenariosCollapsedGroups: new Set(),
  saveModalMode: 'create',
  editingScenarioMeta: null,
  reopenScenariosAfterMeta: false,
  saveFlashTimer: null,
  savingScenario: false,
  saveErrorBannerActive: false,
  pendingScenarioUrlId: null,
  canSaveScenario: false,
  canExportScenario: false,
  canCommitProduction: false,
  chartFid: null,
  lastProjection: null,
  latestMerged: null,
  editorViolations: [],
  editorRecalcTimer: null,
  draftVersion: 0,
  lastRenderedMetric: null,
  projectionTableDirty: false,
  sagerLoadedCegs: new Set(),
  sagerLoadingCegs: new Set()
};

let cachedCollabSigVersion = -1;
let cachedCollabSigValue = '';

function bumpDraftVersion() {
  state.draftVersion += 1;
}

const shareState = {
  scenario: null,
  users: [],
  selectedPermissions: new Map(),
  selectedMeta: new Map(),
  savedIds: new Set(),
  search: '',
  reopenScenariosAfter: false
};

const collaboration = createFidCollaboration({
  clientId: typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
  request: sendJson,
  readDraft: () => buildCurrentScenarioPayload(state.cenarioAtivo.nome, state.cenarioAtivo.descricao),
  readSignature: collaborationSignature,
  isEditing: () => Boolean(document.querySelector('#modal-sim-event[open], #modal-bulk-events[open], #modal-reference-periods[open]')),
  onSnapshot: applyCollabSnapshot,
  onChange: renderCollabPresence,
  onDetach: (message) => {
    state.cenarioAtivo = null;
    updateButtonsState();
    showBanner(message, 'error');
    state.saveErrorBannerActive = true;
  }
});

function collaborationSignature() {
  if (cachedCollabSigVersion === state.draftVersion && cachedCollabSigValue) {
    return cachedCollabSigValue;
  }
  cachedCollabSigValue = JSON.stringify([
    state.ceg, state.horizonte, state.idRefPct, state.periodosReferencia, state.incluirPlano,
    state.aplicarExpurgos, state.edicoesManuais, state.eventosSimulados.filter((event) => !event.cod_ceg || event.cod_ceg === state.ceg),
    state.mppExclusoes.filter((item) => item.cod_ceg === state.ceg), state.oficialExclusoes
  ]);
  cachedCollabSigVersion = state.draftVersion;
  return cachedCollabSigValue;
}

function connectScenario(sc) {
  collaboration.open({
    id: sc.id,
    version: sc.alterado_em || sc.criado_em,
    canEdit: canEditActiveScenario(sc) && state.canSaveScenario
      && (!sc.plantId || canAccess('ENGENHARIA', 'SALVAR_CENARIO', sc.plantId, 'SIMULADOR_FID'))
  });
}

function detachScenario() {
  collaboration.close();
  state.cenarioAtivo = null;
  replaceScenarioUrl({ ceg: state.ceg });
}

function applyCollabSnapshot(data, replaceDraft) {
  const active = state.cenarioAtivo;
  if (!active || Number(active.id) !== Number(data.scenarioId)) return;
  const updated = {
    ...active,
    nome: data.nome ?? active.nome,
    descricao: data.descricao ?? active.descricao,
    alterado_em: data.version ?? active.alterado_em,
    canEdit: data.canEdit,
    compartilhado_permissao: active.isOwner ? null : data.role
  };
  if (replaceDraft) {
    const { cod_ceg, horizonte, eventosSimulados, ...config } = data.state;
    loadScenarioIntoState({
      ...updated,
      cod_ceg: cod_ceg || updated.cod_ceg,
      horizonte_meses: horizonte,
      config: { ...active.config, ...config },
      eventos: eventosSimulados
    }, { connect: false });
  } else {
    state.cenarioAtivo = updated;
    updateButtonsState();
  }
}

function renderCollabPresence() {
  renderFidCollaborationPresence(document.querySelector('#sim-collab-presence'), collaboration.getStatus());
}

function isScenarioOwner(sc = state.cenarioAtivo) {
  return Boolean(sc?.id && sc.isOwner !== false);
}

function isSharedEditorScenario(sc = state.cenarioAtivo) {
  return Boolean(
    sc?.id
    && sc.isOwner === false
    && (sc.canEdit ?? (sc.compartilhado_permissao === 'editor'))
  );
}

function canEditActiveScenario(sc = state.cenarioAtivo) {
  return Boolean(sc?.id && (isScenarioOwner(sc) || isSharedEditorScenario(sc)));
}

const HTML_ESCAPE_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);

const NUM_FMT_CACHE = new Map();
function getNumFmt(minD, maxD) {
  const key = `${minD}|${maxD}`;
  let fmt = NUM_FMT_CACHE.get(key);
  if (!fmt) {
    fmt = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: minD, maximumFractionDigits: maxD });
    NUM_FMT_CACHE.set(key, fmt);
  }
  return fmt;
}
const FMT_HOURS_6 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 });
const FMT_SHORT_DT = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? getNumFmt(d, d).format(Number(v))
  : '—');
const fmtHours = (v) => (Number.isFinite(Number(v))
  ? FMT_HOURS_6.format(Number(v))
  : '—');
const fmtHoursMin = (v, minDecimals = 2) => (Number.isFinite(Number(v))
  ? getNumFmt(minDecimals, 6).format(Number(v))
  : '—');
const fmtTooltipNum = (v) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v))
  ? FMT_HOURS_6.format(Number(v))
  : '—');
const optionalHours = (value) => (value === '' || value == null ? undefined : Number(value));
const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');
const fmtMes = (ym) => {
  if (!ym) return '—';
  const s = mesDe(ym);
  return `${s.slice(5, 7)}/${s.slice(0, 4)}`;
};
const fmtDia = (iso) => {
  if (!iso) return '—';
  const s = String(iso);
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
};

async function sendJson(url, method, body, { timeoutMs = 30000 } = {}) {
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `Falha HTTP ${response.status}`), { status: response.status });
  return data;
}

const bulkState = {
  ceg: null,
  tipoFiltro: '',
  ugFiltro: '',
  dataInicioFiltro: '',
  dataFimFiltro: '',
  searchFiltro: '',
  draftsByCeg: new Map(),
  touchedCegs: new Set()
};
let bulkSearchTimer = null;
const bulkSearchCache = new WeakMap();

let dataIndexCache = {
  dadosRef: null,
  usinasByCeg: new Map(),
  usinasByPlantId: new Map(),
  ugsByCeg: new Map(),
  clsByCode: new Map(),
  clsUhe: [],
  planEventsByCeg: new Map(),
  planMensalByCeg: new Map(),
  planMensalByCegMesUg: new Map(),
  horasByCeg: new Map()
};

function getDataIndex() {
  const dados = state.dados;
  if (dataIndexCache.dadosRef === dados) return dataIndexCache;
  const usinasByCeg = new Map();
  const usinasByPlantId = new Map();
  for (const u of (dados?.usinas || [])) {
    if (!u) continue;
    if (!usinasByCeg.has(u.cod_ceg)) usinasByCeg.set(u.cod_ceg, u);
    if (u.plantId != null && !usinasByPlantId.has(Number(u.plantId))) usinasByPlantId.set(Number(u.plantId), u);
  }
  const ugsByCeg = new Map();
  for (const g of (dados?.ugs || [])) {
    if (!g) continue;
    let list = ugsByCeg.get(g.cod_ceg);
    if (!list) { list = []; ugsByCeg.set(g.cod_ceg, list); }
    list.push(g);
  }
  for (const list of ugsByCeg.values()) {
    list.sort((a, b) => a.ug - b.ug);
  }
  const clsByCode = new Map();
  const clsUhe = [];
  for (const c of (dados?.classificacoes_ons || [])) {
    if (!c) continue;
    clsByCode.set(c.codigo, c);
    if (c.aplica_uhe) clsUhe.push(c);
  }
  const planEventsByCeg = new Map();
  for (const ev of (dados?.manutencoes_eventos || [])) {
    if (!ev) continue;
    let list = planEventsByCeg.get(ev.cod_ceg);
    if (!list) { list = []; planEventsByCeg.set(ev.cod_ceg, list); }
    list.push(ev);
  }
  const planMensalByCeg = new Map();
  const planMensalByCegMesUg = new Map();
  for (const item of (dados?.manutencoes_mensal || [])) {
    if (!item) continue;
    let list = planMensalByCeg.get(item.cod_ceg);
    if (!list) { list = []; planMensalByCeg.set(item.cod_ceg, list); }
    list.push(item);
    planMensalByCegMesUg.set(`${item.cod_ceg}|${mesDe(item.mes)}|${Number(item.ug)}`, item);
  }
  const horasByCeg = new Map();
  for (const h of (dados?.horas || [])) {
    if (!h) continue;
    let list = horasByCeg.get(h.cod_ceg);
    if (!list) { list = []; horasByCeg.set(h.cod_ceg, list); }
    list.push(h);
  }
  dataIndexCache = {
    dadosRef: dados,
    usinasByCeg,
    usinasByPlantId,
    ugsByCeg,
    clsByCode,
    clsUhe,
    planEventsByCeg,
    planMensalByCeg,
    planMensalByCegMesUg,
    horasByCeg
  };
  return dataIndexCache;
}

function getUsinaByCeg(codCeg) {
  return getDataIndex().usinasByCeg.get(codCeg) || null;
}

function getUgsForPlant(codCeg) {
  return getDataIndex().ugsByCeg.get(codCeg) || [];
}

function getClassificacaoByCode(codigo) {
  return getDataIndex().clsByCode.get(codigo) || null;
}

function getSelectedUsina() {
  return getUsinaByCeg(state.ceg);
}

function getSelectedUgs() {
  return getUgsForPlant(state.ceg);
}

function showBanner(text, variant = 'warning') {
  state.saveErrorBannerActive = false;
  const el = document.querySelector('#sim-banner');
  if (!el) return;
  el.classList.remove('is-error', 'is-warning', 'is-success', 'is-info');
  el.style.borderColor = '';
  if (!text) {
    el.hidden = true;
    el.replaceChildren();
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.classList.add(`is-${variant}`);
}

function renderScenarioBanner({ statusNotice = '', sqlAviso = '', avisos = [] } = {}) {
  state.saveErrorBannerActive = false;
  const el = document.querySelector('#sim-banner');
  if (!el) return;
  const list = Array.isArray(avisos) ? avisos : [];
  const messages = [statusNotice, sqlAviso].filter(Boolean);

  if (!list.length) {
    showBanner(messages.join(' '));
    return;
  }

  el.hidden = false;
  el.style.borderColor = '';
  el.classList.remove('is-error', 'is-warning', 'is-success', 'is-info');
  const projected = list.filter((a) => a.noHorizonte);
  const inHorizonCount = projected.length;
  const outHorizonCount = list.length - inHorizonCount;
  if (inHorizonCount) {
    const hasBlocking = projected.some((a) => a.severidade === 'error');
    el.classList.add(hasBlocking ? 'is-error' : 'is-warning');
  } else {
    el.classList.add('is-info');
  }

  const frag = document.createDocumentFragment();
  const head = document.createElement('div');
  head.className = 'sim-banner-head';
  const title = document.createElement('strong');
  const scopeParts = [];
  if (inHorizonCount > 0) scopeParts.push(`${inHorizonCount} no horizonte`);
  if (outHorizonCount > 0) scopeParts.push(`${outHorizonCount} fora do horizonte`);
  title.textContent = inHorizonCount
    ? `Inconsistências no cadastro de manutenções (${scopeParts.join(' · ')}).`
    : `${outHorizonCount} inconsistência(s) no cadastro histórico de manutenções, sem impacto na projeção.`;
  head.append(title);

  if (messages.length) {
    const sub = document.createElement('div');
    sub.className = 'sim-banner-sub';
    sub.textContent = messages.join(' ');
    head.append(sub);
  }
  frag.append(head);

  const buildItemsList = (items) => {
    const ul = document.createElement('ul');
    ul.className = 'sim-banner-list';
    for (const item of items) {
      const li = document.createElement('li');
      const strong = document.createElement('strong');
      strong.textContent = `${item.etiqueta}: `;
      li.append(strong, document.createTextNode(`${item.motivo}${item.acao ? ` ${item.acao}` : ''}`));
      ul.append(li);
    }
    return ul;
  };

  const visibleCount = Math.min(3, inHorizonCount);
  if (visibleCount) frag.append(buildItemsList(projected.slice(0, visibleCount)));
  if (list.length > visibleCount) {
    const details = document.createElement('details');
    details.className = 'sim-banner-details';
    const summary = document.createElement('summary');
    summary.textContent = visibleCount ? 'Ver demais inconsistências' : 'Ver registros históricos';
    details.append(summary, buildItemsList([...projected.slice(visibleCount), ...list.filter((a) => !a.noHorizonte)]));
    frag.append(details);
  }

  el.replaceChildren(frag);
}

function isDarkTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

let paletteCache = { dark: null, value: null };
function palette() {
  const dark = isDarkTheme();
  if (paletteCache.dark === dark && paletteCache.value) return paletteCache.value;
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  const value = {
    dark,
    text: dark ? (c('on-surface-variant') || '#b6c6d6') : '#5a7184',
    legendText: dark ? (c('on-surface') || '#dce7f2') : '#3c566b',
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : '#e2e9f0',
    axisLine: dark ? 'rgba(148, 173, 198, 0.35)' : '#8da0b2',
    bg: dark ? (c('surface-container-low') || '#181c20') : '#ffffff',
    exportBg: dark ? (c('surface-container-lowest') || '#0b0f12') : '#ffffff',
    tooltipBorder: dark ? (c('outline-variant') || '#42474e') : '#dde6ee',
    tooltipText: dark ? (c('on-surface') || '#e0e3e6') : '#162e42',
    green: dark ? '#2fd180' : '#00a859',
    blue: dark ? '#3eb4e4' : '#0066b3',
    amber: dark ? '#f59721' : '#e07a16',
    red: dark ? '#f0645a' : '#c9372c',
    navy: dark ? '#a7c8eb' : '#06243d',
    zoomFiller: dark ? 'rgba(62, 180, 228, 0.22)' : 'rgba(167, 197, 232, 0.35)',
    zoomBorder: dark ? 'rgba(148, 173, 198, 0.35)' : '#cbd8e6',
    zoomBg: dark ? 'rgba(255, 255, 255, 0.04)' : '#f4f7fb'
  };
  paletteCache = { dark, value };
  return value;
}

function arredondarEscalaY(valor, span) {
  if (!Number.isFinite(valor)) return valor;
  const mag = Math.abs(span || 1);
  const casas = mag >= 100 ? 0 : mag >= 10 ? 1 : mag >= 1 ? 2 : mag >= 0.1 ? 3 : 4;
  return Number(valor.toFixed(casas));
}

function limitesEixoYComRef(refVal, margem, casas = 2, teto = null) {
  return {
    min: (v) => {
      const refMin = refVal - margem;
      const base = Number.isFinite(v.min) ? Math.min(v.min - margem * 0.2, refMin) : refMin;
      return Number(base.toFixed(casas));
    },
    max: (v) => {
      const refMax = refVal + margem;
      let topo = Number.isFinite(v.max) ? Math.max(v.max + margem * 0.2, refMax) : refMax;
      if (teto !== null && topo > teto && (!Number.isFinite(v.max) || v.max <= teto)) {
        topo = teto;
      }
      return Number(topo.toFixed(casas));
    }
  };
}

function anexarAjusteEixoY(instance, dom, origSetOption) {
  const estado = {
    habilitado: false,
    baseYAxis: null,
    isArrayY: false,
    arrastando: null,
    badgeTimer: null
  };
  instance.__yScale = estado;

  function obterGeometriaY() {
    try {
      const model = instance.getModel();
      const gridComp = model?.getComponent('grid', 0);
      const yComp = model?.getComponent('yAxis', 0);
      const rect = gridComp?.coordinateSystem?.getRect();
      const extent = yComp?.axis?.scale?.getExtent();
      if (!rect || !extent || extent.length < 2) return null;
      if (!Number.isFinite(extent[0]) || !Number.isFinite(extent[1])) return null;
      return { rect, min: extent[0], max: extent[1] };
    } catch {
      return null;
    }
  }

  function mostrarPillY(texto, fixo = false) {
    let pill = dom.querySelector('.chart-yscale-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'chart-yscale-pill';
      dom.appendChild(pill);
    }
    pill.textContent = texto;
    pill.classList.add('visivel');
    clearTimeout(estado.badgeTimer);
    if (!fixo) {
      estado.badgeTimer = setTimeout(() => pill.classList.remove('visivel'), 1500);
    }
  }

  function aplicarEscalaY(minVal, maxVal, fixo = true) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || maxVal <= minVal) return;
    const span = maxVal - minVal;
    const rMin = arredondarEscalaY(minVal, span);
    const rMax = arredondarEscalaY(maxVal, span);
    if (rMax <= rMin) return;
    origSetOption({ yAxis: estado.isArrayY ? [{ min: rMin, max: rMax }] : { min: rMin, max: rMax } });
    const casas = span >= 100 ? 0 : span >= 10 ? 1 : span >= 1 ? 2 : 3;
    mostrarPillY(`Eixo Y: ${fmtNum(rMin, casas)} a ${fmtNum(rMax, casas)} · 2× clique p/ resetar`, fixo);
  }

  function resetarEscalaY() {
    if (!estado.habilitado || !estado.baseYAxis) return;
    const b = estado.baseYAxis;
    const resetCfg = {
      min: b.min !== undefined ? b.min : null,
      max: b.max !== undefined ? b.max : null,
      scale: b.scale !== undefined ? b.scale : false
    };
    origSetOption({ yAxis: estado.isArrayY ? [resetCfg] : resetCfg });
    mostrarPillY('Eixo Y restaurado para automático', false);
  }
  estado.resetar = resetarEscalaY;

  let cachedCanvasBox = null;
  let cachedGeo = null;
  let isHoveringY = false;
  let dragRaf = 0;
  let pendingDragRange = null;
  const invalidateYCache = () => {
    cachedCanvasBox = null;
    cachedGeo = null;
  };
  dom.addEventListener('pointerenter', invalidateYCache, { passive: true });
  window.addEventListener('resize', invalidateYCache, { passive: true });
  window.addEventListener('scroll', invalidateYCache, { passive: true, capture: true });

  function estaNaFaixaY(ev, { fresh = false } = {}) {
    if (!estado.habilitado) return null;
    const geo = (!fresh && cachedGeo) ? cachedGeo : obterGeometriaY();
    if (!geo) return null;
    cachedGeo = geo;
    if (fresh || !cachedCanvasBox) {
      const alvoBox = dom.querySelector('canvas') || dom;
      cachedCanvasBox = alvoBox.getBoundingClientRect();
    }
    const box = cachedCanvasBox;
    const relX = ev.clientX - box.left;
    const relY = ev.clientY - box.top;
    const { rect } = geo;
    if (relX >= -6 && relX <= rect.x + 12 && relY >= rect.y - 12 && relY <= rect.y + rect.height + 12) {
      const ratio = Math.max(0, Math.min(1, (relY - rect.y) / Math.max(1, rect.height)));
      return { geo, ratio };
    }
    return null;
  }

  dom.addEventListener('pointermove', (ev) => {
    if (estado.arrastando) {
      ev.preventDefault();
      const { startY, min0, max0, span0, height, mode } = estado.arrastando;
      const dy = ev.clientY - startY;
      const minSpan = Math.max(1e-4, span0 * 0.02);
      let novoMin = min0;
      let novoMax = max0;
      if (mode === 'pan' || ev.shiftKey) {
        const delta = (dy / Math.max(40, height)) * span0;
        novoMin = min0 + delta;
        novoMax = max0 + delta;
      } else if (mode === 'max') {
        const fator = Math.exp((dy / Math.max(40, height)) * 2.2);
        novoMax = min0 + Math.max(minSpan, span0 * fator);
      } else if (mode === 'min') {
        const fator = Math.exp((-dy / Math.max(40, height)) * 2.2);
        novoMin = max0 - Math.max(minSpan, span0 * fator);
      } else {
        const fator = Math.exp((dy / Math.max(40, height)) * 2.4);
        const meio = (min0 + max0) / 2;
        const meiaLarg = Math.max(minSpan / 2, (span0 / 2) * fator);
        novoMin = meio - meiaLarg;
        novoMax = meio + meiaLarg;
      }
      pendingDragRange = [novoMin, novoMax];
      if (!dragRaf) {
        dragRaf = window.requestAnimationFrame(() => {
          dragRaf = 0;
          if (!pendingDragRange) return;
          const [mn, mx] = pendingDragRange;
          pendingDragRange = null;
          aplicarEscalaY(mn, mx, true);
          cachedGeo = null;
        });
      }
      return;
    }
    const nextHover = Boolean(estaNaFaixaY(ev));
    if (nextHover !== isHoveringY) {
      isHoveringY = nextHover;
      dom.classList.toggle('chart-yscale-hover', nextHover);
    }
  });

  dom.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const hit = estaNaFaixaY(ev, { fresh: true });
    if (!hit) return;
    ev.preventDefault();
    ev.stopPropagation();
    const { geo, ratio } = hit;
    const span0 = Math.max(1e-6, geo.max - geo.min);
    const mode = ev.shiftKey ? 'pan' : ratio < 0.28 ? 'max' : ratio > 0.72 ? 'min' : 'scale';
    estado.arrastando = {
      pointerId: ev.pointerId,
      startY: ev.clientY,
      min0: geo.min,
      max0: geo.max,
      span0,
      height: geo.rect.height,
      mode
    };
    dom.classList.add('chart-yscale-dragging');
    try { dom.setPointerCapture(ev.pointerId); } catch {}
  });

  const encerrarArraste = () => {
    if (!estado.arrastando) return;
    const pid = estado.arrastando.pointerId;
    estado.arrastando = null;
    dom.classList.remove('chart-yscale-dragging');
    try { dom.releasePointerCapture(pid); } catch {}
    const pill = dom.querySelector('.chart-yscale-pill');
    if (pill) {
      clearTimeout(estado.badgeTimer);
      estado.badgeTimer = setTimeout(() => pill.classList.remove('visivel'), 1500);
    }
  };
  dom.addEventListener('pointerup', encerrarArraste);
  dom.addEventListener('pointercancel', encerrarArraste);

  dom.addEventListener('dblclick', (ev) => {
    if (!estaNaFaixaY(ev)) return;
    ev.preventDefault();
    resetarEscalaY();
  });

  dom.addEventListener('wheel', (ev) => {
    const hit = estaNaFaixaY(ev);
    if (!hit) return;
    ev.preventDefault();
    const { geo } = hit;
    const span0 = Math.max(1e-6, geo.max - geo.min);
    const meio = (geo.min + geo.max) / 2;
    const fator = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
    const meiaLarg = Math.max(1e-4, (span0 / 2) * fator);
    aplicarEscalaY(meio - meiaLarg, meio + meiaLarg, false);
  }, { passive: false });
}

function initEnhancedChart(selector) {
  const dom = document.querySelector(selector);
  const instance = window.echarts.init(dom, null, { renderer: 'canvas' });
  const origSetOption = instance.setOption.bind(instance);
  anexarAjusteEixoY(instance, dom, origSetOption);
  instance.setOption = (option, ...rest) => {
    if (option && typeof option === 'object') {
      const yCfg = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
      const temEixoYNumerico = Boolean(yCfg && (!yCfg.type || yCfg.type === 'value'));
      if (instance.__yScale && yCfg) {
        instance.__yScale.habilitado = temEixoYNumerico;
        instance.__yScale.isArrayY = Array.isArray(option.yAxis);
        instance.__yScale.baseYAxis = temEixoYNumerico
          ? { min: yCfg.min, max: yCfg.max, scale: yCfg.scale }
          : null;
      }
      if (option.toolbox && typeof option.toolbox === 'object') {
        const feat = { ...(option.toolbox.feature || {}) };
        if (temEixoYNumerico && !feat.myResetY) {
          feat.myResetY = {
            show: true,
            title: 'Restaurar escala Y',
            icon: RESET_Y_ICON_PATH,
            onclick: () => instance.__yScale?.resetar?.()
          };
        }
        option = { ...option, toolbox: { ...option.toolbox, feature: feat } };
      }
    }
    return origSetOption(option, ...rest);
  };
  return instance;
}

function badgeClass(grupo) {
  if (grupo === '7.1.3.1') return 'sim-badge sim-badge-warn';
  if (grupo === '7.1.3.2') return 'sim-badge sim-badge-ok';
  if (grupo === '7.1.3.3') return 'sim-badge sim-badge-info';
  return 'sim-badge sim-badge-neutral';
}

function destBadgeClass(dest) {
  if (!dest) return 'sim-badge sim-badge-neutral';
  if (dest === 'HRD') return 'sim-badge sim-badge-ok';
  if (dest === 'HDCE') return 'sim-badge sim-badge-info';
  if (dest === 'HDP') return 'sim-badge sim-badge-warn';
  if (dest.includes('HDF')) return 'sim-badge sim-badge-danger';
  return 'sim-badge sim-badge-neutral';
}

/** Reconstrói as edições do plano oficial excluindo apenas as MPPs substituídas (mantendo MOD, MPAIE, C. PROG e demais). */
const MPP_ONLY_TYPES = new Set(['MPP0', 'MPP1', 'MPP2']);

function formatOfficialEventLabel(ev, ugNum, evIni, evFim) {
  const ugLabel = `UG${String(ugNum).padStart(2, '0')}`;
  const tipo = String(ev.tipo_manut || '').trim().toUpperCase() || 'MANUT';
  const periodo = evIni && evFim && evIni !== evFim
    ? `${fmtDia(evIni)} a ${fmtDia(evFim)}`
    : fmtDia(evIni || evFim);
  const idPart = ev.id_evento ? ` [#${ev.id_evento}]` : '';
  const desc = String(ev.descricao_breve || ev.descricao_completa || '').trim();
  const descPart = desc && desc.toUpperCase() !== tipo ? ` — ${desc}` : '';
  return `${ugLabel} · ${tipo} (${periodo})${idPart}${descPart}`;
}

function formatSimulatedEventLabel(ev) {
  const ugLabel = ev.ug === 'ALL' ? 'Todas UGs' : `UG${String(ev.ug).padStart(2, '0')}`;
  const tipo = String(ev.tipo_codigo || ev.campo_impacto || 'SIM').trim().toUpperCase();
  const evIni = String(ev.data_inicio || '').slice(0, 10);
  const evFim = String(ev.data_fim || evIni).slice(0, 10);
  const periodo = evIni && evFim && evIni !== evFim
    ? `${fmtDia(evIni)} a ${fmtDia(evFim)}`
    : fmtDia(evIni || evFim);
  const desc = String(ev.descricao || '').trim();
  const descPart = desc && desc.toUpperCase() !== tipo ? ` — ${desc}` : '';
  return `Simulado · ${ugLabel} · ${tipo} (${periodo})${descPart}`;
}

const planMemoCache = {
  dadosRef: null,
  key: '',
  value: null
};

const staticProjMemoCache = {
  dadosRef: null,
  key: '',
  value: null
};

const eventRateioCache = new WeakMap();

function getEventRateioSignature(ev, aplicarExpurgos, mesMin, mesMax) {
  return `${aplicarExpurgos ? 1 : 0}|${mesMin}|${mesMax}|${ev.data_inicio}|${ev.data_fim}|${ev.campo_impacto}|${ev.retorno_diario ? 1 : 0}|${ev.horas_brutas ?? ''}|${ev.expurgada ? 1 : 0}|${ev.expurgo_horas ?? 0}|${ev.destino_expurgo || ''}`;
}

function getCachedEventRateio(ev, aplicarExpurgos, mesMin, mesMax) {
  const sig = getEventRateioSignature(ev, aplicarExpurgos, mesMin, mesMax);
  const cached = eventRateioCache.get(ev);
  if (cached && cached.sig === sig) {
    if (cached.error) throw cached.error;
    return cached.value;
  }
  try {
    const value = ratearManutencaoSimulada(ev, { aplicarExpurgos, mesMin, mesMax });
    eventRateioCache.set(ev, { sig, value, error: null });
    return value;
  } catch (error) {
    eventRateioCache.set(ev, { sig, value: null, error });
    throw error;
  }
}

function buildFilteredPlanEditions(aplicarExpurgos, precomputedPlanEditions = null) {
  const activeRules = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);
  const oficialExclusoesSet = new Set((state.oficialExclusoes || []).map(Number).filter(Number.isInteger));
  const hasAutoMppInPlant = (state.eventosSimulados || []).some(
    (ev) => (!ev.cod_ceg || ev.cod_ceg === state.ceg) && (ev.auto_generated || MPP_ONLY_TYPES.has(String(ev.tipo_codigo || '').trim().toUpperCase()))
  );
  const base = state.dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, state.horizonte);
  const ugsValidos = new Set(getSelectedUgs().map((g) => Number(g.ug)));
  const plantOfficialEvents = getDataIndex().planEventsByCeg.get(state.ceg) || [];
  const avisos = [];

  if (!activeRules.length && !oficialExclusoesSet.size) {
    const edicoes = precomputedPlanEditions || construirEdicoesPlano(state.dados, state.ceg, state.horizonte, { aplicarExpurgos });
    // Quando há MPPs carregadas no cenário (ex.: modo "Manter existentes"), audita inconsistências do plano oficial sem bloquear o cálculo.
    if (hasAutoMppInPlant) {
      for (const ev of plantOfficialEvents) {
        if (ev.ativa_no_plano === false) continue;
        const ugNum = Number(ev.numero_ug);
        if (!ugsValidos.has(ugNum)) continue;
        const evIni = String(ev.data_inicio || '').slice(0, 10);
        const evFim = String(ev.data_fim || evIni).slice(0, 10);
        const etiqueta = formatOfficialEventLabel(ev, ugNum, evIni, evFim);
        try {
          const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
          const campoImpacto = ['HDF', 'HEDP', 'HEDF'].includes(ev.campo_impacto)
            ? ev.campo_impacto
            : (['HDF', 'HEDP', 'HEDF'].includes(tipo) ? tipo : 'HDP');
          const r = ratearManutencaoSimulada({
            campo_impacto: campoImpacto,
            data_inicio: evIni,
            data_fim: evFim,
            data_inicio_ts: ev.data_inicio_ts || null,
            data_fim_ts: ev.data_fim_ts || null,
            retorno_diario: Boolean(ev.retorno_diario),
            horas_brutas: optionalHours(ev.horas_brutas),
            expurgada: Boolean((Number(ev.expurgo_horas) || 0) > 0),
            expurgo_horas: Number(ev.expurgo_horas) || 0,
            destino_expurgo: (ev.destino_expurgo === 'HDCE' || ev.destino_ons === 'HDCE') ? 'HDCE' : 'HRD'
          }, { aplicarExpurgos, mesMin, mesMax, expandirDuracaoFracionaria: true });
          if (r.inconsistencia) {
            const noHorizonte = r.dias_no_horizonte > 0;
            avisos.push({
              origem: 'Plano Oficial',
              severidade: 'warning',
              etiqueta,
              motivo: r.inconsistencia.mensagem,
              noHorizonte,
              acao: noHorizonte
                ? `Rateado em ${r.duracao_dias} dia(s) para manter paridade com o plano oficial.`
                : 'Fora do horizonte projetado (sem impacto no cálculo).'
            });
          }
        } catch (err) {
          const noHorizonte = Boolean(evFim && evFim >= `${mesMin}-01` && evIni && evIni <= `${mesMax}-31`);
          avisos.push({
            origem: 'Plano Oficial',
            severidade: 'error',
            etiqueta,
            motivo: err?.message || 'Evento oficial inválido.',
            noHorizonte,
            acao: 'Evento ignorado; demais manutenções mantidas.'
          });
        }
      }
      avisos.sort((a, b) => Number(b.noHorizonte) - Number(a.noHorizonte));
    }
    return { edicoes, avisos };
  }

  // Reagregação dia-a-dia com precedência HDCE > HRD > HDP e teto de 24 h/dia (paridade com onsMaintenanceEngine.js),
  // excluindo somente as MPPs substituídas na janela e apontando falhas sem interromper o carregamento.
  const dayIntervals = new Map();
  const extraPorMes = new Map();

  for (const ev of plantOfficialEvents) {
    if (ev.ativa_no_plano === false) continue;
    const ugNum = Number(ev.numero_ug);
    if (!ugsValidos.has(ugNum)) continue;

    const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
    const campoImpacto = ['HDF', 'HEDP', 'HEDF'].includes(ev.campo_impacto)
      ? ev.campo_impacto
      : (['HDF', 'HEDP', 'HEDF'].includes(tipo) ? tipo : 'HDP');
    const estagio = String(ev.estagio || '').trim().toLowerCase();
    const isTerminal = estagio === 'executado' || estagio === 'cancelado';
    const evIni = String(ev.data_inicio || '').slice(0, 10);
    const evFim = String(ev.data_fim || evIni).slice(0, 10);

    // Somente MPP0, MPP1 e MPP2 podem ser substituídas por regra MPP; exclusões pontuais via oficialExclusoes também são respeitadas.
    const excludedById = ev.id_evento != null && oficialExclusoesSet.has(Number(ev.id_evento));
    const excluded = excludedById || (MPP_ONLY_TYPES.has(tipo) && !isTerminal && activeRules.some((rule) => {
      if (!Array.isArray(rule.tipos) || !rule.tipos.includes(tipo)) return false;
      if (!Array.isArray(rule.ugs) || !rule.ugs.length || !rule.ugs.includes(ugNum)) return false;
      return evIni <= rule.fim && evFim >= rule.inicio;
    }));
    if (excluded) continue;

    const etiqueta = formatOfficialEventLabel(ev, ugNum, evIni, evFim);
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(evIni) || !/^\d{4}-\d{2}-\d{2}$/.test(evFim)) {
        throw new Error('Datas de início ou término inválidas.');
      }
      const dIni = new Date(`${evIni}T00:00:00Z`);
      const dFim = new Date(`${evFim}T00:00:00Z`);
      if (Number.isNaN(dIni.getTime()) || Number.isNaN(dFim.getTime()) || dFim < dIni) {
        throw new Error('A data de término é anterior à data de início.');
      }
      const durOriginal = Math.round((dFim.getTime() - dIni.getTime()) / 86400000) + 1;
      const taxaPadrao = Boolean(ev.retorno_diario) ? 12 : 24;
      const horasBrutasRaw =
        ev.horas_brutas !== undefined && ev.horas_brutas !== null && ev.horas_brutas !== ''
          ? Number(ev.horas_brutas)
          : durOriginal * taxaPadrao;
      if (!Number.isFinite(horasBrutasRaw) || horasBrutasRaw < 0) {
        throw new Error('Quantidade de horas brutas inválida.');
      }

      const maxBrutasOriginal = durOriginal * 24;
      const { slices, dur } = buildEventDaySlices(ev, horasBrutasRaw, { expandirDuracaoFracionaria: true });
      let inconsistenciaMsg = null;
      if (horasBrutasRaw > maxBrutasOriginal + 1e-6) {
        inconsistenciaMsg = `Horas brutas (${horasBrutasRaw.toFixed(1)} h) excedem o limite de 24 h/dia para ${durOriginal} dia(s) (máx. ${maxBrutasOriginal} h).`;
      }

      const lastSliceDia = slices.length ? slices[slices.length - 1].diaIso : evFim;
      const intersectsHorizon = lastSliceDia >= `${mesMin}-01` && evIni <= `${mesMax}-31`;
      let diasNoHorizonte = 0;
      if (intersectsHorizon && slices.length) {
        let expRestante = Math.min(horasBrutasRaw, Math.max(0, Number(ev.expurgo_horas) || 0));
        const destExp = (ev.destino_expurgo === 'HDCE' || ev.destino_ons === 'HDCE') ? 'HDCE' : 'HRD';
        const expPrio = destExp === 'HDCE' ? 3 : 2;

        for (let i = 0; i < slices.length; i += 1) {
          const { diaIso, startH, hours } = slices[i];
          const mes = diaIso.slice(0, 7);
          const expD = Math.min(hours, expRestante);
          const indD = Math.max(0, hours - expD);
          expRestante = Math.max(0, expRestante - expD);

          if (mes < mesMin || mes > mesMax) continue;
          diasNoHorizonte += 1;

          if (campoImpacto === 'HDP') {
            const chaveDia = `${ugNum}|${diaIso}`;
            let list = dayIntervals.get(chaveDia);
            if (!list) {
              list = [];
              dayIntervals.set(chaveDia, list);
            }
            if (aplicarExpurgos) {
              if (expD > 1e-9) list.push([startH, startH + expD, expPrio]);
              if (indD > 1e-9) list.push([startH + expD, startH + expD + indD, 1]);
            } else if (expD + indD > 1e-9) {
              list.push([startH, startH + expD + indD, 1]);
            }
          } else if (expD + indD > 0) {
            const mesKey = `${mes}|${ugNum}`;
            let extra = extraPorMes.get(mesKey);
            if (!extra) {
              extra = { HDF: 0, HEDF: 0, HEDP: 0, HRD: 0, HDCE: 0 };
              extraPorMes.set(mesKey, extra);
            }
            if (aplicarExpurgos) {
              if (expD > 0) extra[destExp] += expD;
              if (indD > 0) extra[campoImpacto] += indD;
            } else {
              extra[campoImpacto] += expD + indD;
            }
          }
        }
      }

      if (inconsistenciaMsg) {
        const noHorizonte = diasNoHorizonte > 0;
        avisos.push({
          origem: 'Plano Oficial',
          severidade: 'warning',
          etiqueta,
          motivo: inconsistenciaMsg,
          noHorizonte,
          acao: noHorizonte
            ? `Rateado em ${dur} dia(s) para manter paridade com o plano oficial.`
            : 'Fora do horizonte projetado (sem impacto no cálculo).'
        });
      }
    } catch (err) {
      const noHorizonte = Boolean(evFim && evFim >= `${mesMin}-01` && evIni && evIni <= `${mesMax}-31`);
      avisos.push({
        origem: 'Plano Oficial',
        severidade: 'error',
        etiqueta,
        motivo: err?.message || 'Evento oficial inválido.',
        noHorizonte,
        acao: 'Evento ignorado; demais manutenções mantidas.'
      });
    }
  }

  const acumuladoMes = new Map();
  for (const [chaveDia, intervals] of dayIntervals.entries()) {
    const [ugStr, diaIso] = chaveDia.split('|');
    const mes = diaIso.slice(0, 7);
    const key = `${mes}|${ugStr}`;
    let slot = acumuladoMes.get(key);
    if (!slot) {
      slot = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
      acumuladoMes.set(key, slot);
    }
    const { hdceD, hrdD, hdpD, bloqD } = resolveDayPriorityIntervals(intervals);
    if (aplicarExpurgos) {
      slot.HDCE += hdceD;
      slot.HRD += hrdD;
      slot.HDP += hdpD;
    } else {
      slot.HDP += bloqD;
    }
  }
  for (const [key, extra] of extraPorMes.entries()) {
    let slot = acumuladoMes.get(key);
    if (!slot) {
      slot = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
      acumuladoMes.set(key, slot);
    }
    slot.HDF += extra.HDF;
    slot.HEDF += extra.HEDF;
    slot.HEDP += extra.HEDP;
    slot.HRD += extra.HRD;
    slot.HDCE += extra.HDCE;
  }

  const edicoes = {};
  for (const [key, vals] of acumuladoMes.entries()) {
    const mes = key.split('|')[0];
    const hp = horasMes(mes);
    let rem = hp;
    const alloc = (raw) => {
      const val = Number(Math.min(rem, raw).toFixed(6));
      rem = Math.max(0, rem - val);
      return val;
    };
    const slot = {};
    if (aplicarExpurgos) {
      const hdce = alloc(vals.HDCE);
      const hrd = alloc(vals.HRD);
      const hdp = alloc(vals.HDP);
      const hedp = alloc(vals.HEDP);
      const hdf = alloc(vals.HDF);
      const hedf = alloc(vals.HEDF);
      if (hdp > 0) slot.HDP = hdp;
      if (hdf > 0) slot.HDF = hdf;
      if (hedp > 0) slot.HEDP = hedp;
      if (hedf > 0) slot.HEDF = hedf;
      if (hrd > 0) slot.HRD = hrd;
      if (hdce > 0) slot.HDCE = hdce;
    } else {
      const hdp = alloc(vals.HDP);
      const hedp = alloc(vals.HEDP);
      const hdf = alloc(vals.HDF);
      const hedf = alloc(vals.HEDF);
      if (hdp > 0) slot.HDP = hdp;
      if (hdf > 0) slot.HDF = hdf;
      if (hedp > 0) slot.HEDP = hedp;
      if (hedf > 0) slot.HEDF = hedf;
    }
    if (Object.keys(slot).length) edicoes[key] = slot;
  }

  avisos.sort((a, b) => Number(b.noHorizonte) - Number(a.noHorizonte));
  return { edicoes, avisos };
}

function getMemoizedPlanBundle() {
  const activeRules = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);
  const oficialExclusoesKey = JSON.stringify(state.oficialExclusoes || []);
  const hasAutoMppInPlant = (state.eventosSimulados || []).some(
    (ev) => (!ev.cod_ceg || ev.cod_ceg === state.ceg) && (ev.auto_generated || MPP_ONLY_TYPES.has(String(ev.tipo_codigo || '').trim().toUpperCase()))
  );
  const key = `${state.ceg}|${state.horizonte}|${state.incluirPlano ? 1 : 0}|${state.aplicarExpurgos ? 1 : 0}|${hasAutoMppInPlant ? 1 : 0}|${JSON.stringify(activeRules)}|${oficialExclusoesKey}`;
  if (planMemoCache.dadosRef === state.dados && planMemoCache.key === key && planMemoCache.value) {
    return planMemoCache.value;
  }
  const planEditions = state.incluirPlano
    ? construirEdicoesPlano(state.dados, state.ceg, state.horizonte, {
        aplicarExpurgos: state.aplicarExpurgos
      })
    : {};
  const filteredPlan = state.incluirPlano
    ? buildFilteredPlanEditions(state.aplicarExpurgos, planEditions)
    : { edicoes: {}, avisos: [] };
  const planEditionsNoExp = state.incluirPlano
    ? (state.aplicarExpurgos
        ? construirEdicoesPlano(state.dados, state.ceg, state.horizonte, { aplicarExpurgos: false })
        : planEditions)
    : {};
  const planHoursByMonth = {};
  for (const [k, slot] of Object.entries(planEditions)) {
    const mes = k.split('|')[0];
    planHoursByMonth[mes] = (planHoursByMonth[mes] || 0) + (slot.HDP || 0) + (slot.HEDP || 0);
  }
  const bundle = {
    planEditions,
    planEditionsNoExp,
    filteredPlan,
    planHoursByMonth
  };
  planMemoCache.dadosRef = state.dados;
  planMemoCache.key = key;
  planMemoCache.value = bundle;
  return bundle;
}

const STATIC_PROJ_OPTS = { includePlano: false, includeMargemPorMes: false, includeMargemFinal: false };

function getMemoizedStaticProjections(idRef, planEditions, planEditionsNoExp) {
  const key = `${state.ceg}|${state.horizonte}|${idRef}|${JSON.stringify(state.periodosReferencia)}|${state.incluirPlano ? 1 : 0}|${state.aplicarExpurgos ? 1 : 0}`;
  if (staticProjMemoCache.dadosRef === state.dados && staticProjMemoCache.key === key && staticProjMemoCache.value) {
    return staticProjMemoCache.value;
  }
  const baselineProj = projetar(state.dados, state.ceg, state.horizonte, {}, idRef, undefined, state.periodosReferencia, STATIC_PROJ_OPTS);
  const planProj = state.incluirPlano
    ? projetarPlanoOficial(state.dados, state.ceg, state.horizonte, {
        edicoes: planEditions, idRef, periodosReferencia: state.periodosReferencia
      })
    : baselineProj;
  const planNoExpProj = state.incluirPlano
    ? (state.aplicarExpurgos
        ? projetarPlanoOficial(state.dados, state.ceg, state.horizonte, {
            edicoes: planEditionsNoExp, idRef, periodosReferencia: state.periodosReferencia
          })
        : planProj)
    : baselineProj;
  const value = { baselineProj, planProj, planNoExpProj };
  staticProjMemoCache.dadosRef = state.dados;
  staticProjMemoCache.key = key;
  staticProjMemoCache.value = value;
  return value;
}

/** Mescla edições do plano oficial, eventos simulados e ajustes manuais por célula (UG/mês). */
function buildMergedEditions() {
  const base = state.dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, state.horizonte);
  const { planEditions, planEditionsNoExp, filteredPlan, planHoursByMonth } = getMemoizedPlanBundle();
  const planEditionsForSim = filteredPlan.edicoes;
  const avisos = [...filteredPlan.avisos];
  const invalidSimUids = new Set();

  if (planEditionsForSim === planEditions && !state.eventosSimulados.length && !Object.keys(state.edicoesManuais).length) {
    return { planEditions, planEditionsNoExp, merged: planEditions, planHoursByMonth, simHoursByMonth: {}, avisos, invalidSimUids };
  }

  const baseByKey = {};
  for (const [k, slot] of Object.entries(planEditionsForSim)) {
    baseByKey[k] = { ...slot };
  }
  const simByKey = {};
  const simHoursByMonth = {};
  const ordemCampos = ['HDCE', 'HRD', 'HDP', 'HEDP', 'HDF', 'HEDF'];
  const allPlantUgNums = getSelectedUgs().map((g) => g.ug);

  for (let idx = 0; idx < state.eventosSimulados.length; idx += 1) {
    const ev = state.eventosSimulados[idx];
    if (ev.cod_ceg && ev.cod_ceg !== state.ceg) continue;
    let rateio;
    try {
      rateio = getCachedEventRateio(ev, state.aplicarExpurgos, mesMin, mesMax);
    } catch (err) {
      if (ev._uid) invalidSimUids.add(ev._uid);
      avisos.push({
        origem: 'Cenário Simulado',
        severidade: 'error',
        etiqueta: formatSimulatedEventLabel(ev),
        motivo: err?.message || 'Evento simulado inválido.',
        noHorizonte: true,
        acao: 'Evento simulado ignorado no cálculo; corrija ou remova na tabela abaixo.'
      });
      continue;
    }
    const targetUgs = ev.ug === 'ALL' ? allPlantUgNums : [Number(ev.ug)];
    for (let uIdx = 0; uIdx < targetUgs.length; uIdx += 1) {
      const ugNum = targetUgs[uIdx];
      for (let mIdx = 0; mIdx < rateio.meses.length; mIdx += 1) {
        const m = rateio.meses[mIdx];
        const key = `${m.mes}|${ugNum}`;
        let simSlot = simByKey[key];
        if (!simSlot) {
          simSlot = { HDP: 0, HDF: 0, HEDP: 0, HEDF: 0, HRD: 0, HDCE: 0 };
          simByKey[key] = simSlot;
        }
        for (let cIdx = 0; cIdx < ordemCampos.length; cIdx += 1) {
          const campo = ordemCampos[cIdx];
          const add = Number(m[campo]) || 0;
          if (add > 0) simSlot[campo] += add;
        }
      }
    }
  }

  const merged = {};
  for (const key of new Set([...Object.keys(baseByKey), ...Object.keys(simByKey)])) {
    const mes = key.split('|')[0];
    const hp = horasMes(mes);
    let rem = hp;
    const baseSlot = baseByKey[key] || {};
    const simSlot = simByKey[key] || {};
    const slot = {};
    for (let cIdx = 0; cIdx < ordemCampos.length; cIdx += 1) {
      const campo = ordemCampos[cIdx];
      const baseVal = Math.max(0, Number(baseSlot[campo]) || 0);
      const simVal = Math.max(0, Number(simSlot[campo]) || 0);
      if (baseVal <= 0 && simVal <= 0) continue;
      const appliedBase = Number(Math.min(rem, baseVal).toFixed(6));
      rem = Math.max(0, rem - appliedBase);
      const appliedSim = Number(Math.min(rem, simVal).toFixed(6));
      rem = Math.max(0, rem - appliedSim);
      const totalField = Number((appliedBase + appliedSim).toFixed(6));
      if (totalField > 0) slot[campo] = totalField;
      if (appliedSim > 0 && (campo === 'HDP' || campo === 'HDF' || campo === 'HEDP' || campo === 'HEDF')) {
        simHoursByMonth[mes] = (simHoursByMonth[mes] || 0) + appliedSim;
      }
    }
    if (Object.keys(slot).length) merged[key] = slot;
  }

  // Sobrepõe edições manuais do Editor de Horas por UG
  for (const [key, manualSlot] of Object.entries(state.edicoesManuais || {})) {
    const mes = key.split('|')[0];
    if (mes < mesMin || mes > mesMax) continue;
    if (manualSlot === null) {
      delete merged[key];
      continue;
    }
    merged[key] = { ...(merged[key] || {}), ...manualSlot };
  }

  return { planEditions, planEditionsNoExp, merged, planHoursByMonth, simHoursByMonth, avisos, invalidSimUids };
}

function findHourLimitViolations(merged, ugs, mesMin, mesMax) {
  const validUgs = new Set((ugs || []).map((g) => Number(g.ug)));
  const violations = [];
  for (const [key, slot] of Object.entries(merged || {})) {
    if (!slot || typeof slot !== 'object') continue;
    const [mes, ugStr] = key.split('|');
    const ugNum = Number(ugStr);
    if (!mes || mes < mesMin || mes > mesMax || !validUgs.has(ugNum)) continue;
    const hp = horasMes(mes);
    let usadas = 0;
    let invalidField = null;
    for (let i = 0; i < CAMPOS.length; i += 1) {
      const campo = CAMPOS[i];
      const val = slot[campo] ?? 0;
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
        invalidField = campo;
        break;
      }
      usadas += val;
    }
    if (invalidField || usadas > hp + 1e-7) {
      violations.push({
        key,
        mes,
        ug: ugNum,
        hp,
        usadas,
        saldo: hp - usadas,
        invalidField
      });
    }
  }
  violations.sort((a, b) => a.mes.localeCompare(b.mes) || a.ug - b.ug);
  return violations;
}

function recalculateAndRender(statusNotice = '', { forceEventsTable = false } = {}) {
  state.projectionCurrent = false;
  if (state.editorRecalcTimer) {
    clearTimeout(state.editorRecalcTimer);
    state.editorRecalcTimer = null;
  }
  if (!state.dados || !state.ceg) return;
  const usina = getSelectedUsina();
  if (!usina) return;
  const idRef = Number(state.idRefPct) / 100;
  if (!Number.isFinite(idRef) || idRef <= 0 || idRef > 1) return;
  bumpDraftVersion();
  collaboration.queue();

  try {
    const {
      planEditions,
      planEditionsNoExp,
      merged,
      planHoursByMonth,
      simHoursByMonth,
      avisos,
      invalidSimUids
    } = buildMergedEditions();
    const base = state.dados.mes_base;
    const mesMin = moverMes(base, 1);
    const mesMax = moverMes(base, state.horizonte);
    state.latestMerged = merged;
    state.editorViolations = findHourLimitViolations(merged, getSelectedUgs(), mesMin, mesMax);

    const { baselineProj, planProj, planNoExpProj } = getMemoizedStaticProjections(idRef, planEditions, planEditionsNoExp);
    const simProj = projetar(state.dados, state.ceg, state.horizonte, merged, idRef, undefined, state.periodosReferencia);
    const lastRes = simProj.resultados[simProj.resultados.length - 1];
    const lastNoExp = planNoExpProj.resultados[planNoExpProj.resultados.length - 1];
    const minFidRes = simProj.resultados.reduce(
      (best, cur) => (cur.fid_bruto !== null && (best === null || cur.fid_bruto < best.fid_bruto) ? cur : best),
      null
    );
    const riskMonths = simProj.resultados.filter((r) => r.fid_bruto !== null && r.fid_bruto < 1).length;
    const margem = simProj.margem_final || null;

    state.lastProjection = {
      usina,
      idRef,
      baselineProj,
      planProj,
      simProj,
      lastRes,
      lastNoExp,
      minFidRes,
      riskMonths,
      margem,
      merged,
      planHoursByMonth,
      simHoursByMonth,
      avisos,
      invalidSimUids
    };
    state.projectionCurrent = true;
    renderScenarioBanner({
      statusNotice,
      sqlAviso: state.dados.sql_aviso || '',
      avisos
    });
    renderKpis();
    renderHeadroom();
    renderCharts();
    renderEditor();
    renderEventsTable({ force: forceEventsTable });
    renderProjectionTable();
    updateButtonsState();
  } catch (error) {
    showBanner(error.message || 'Erro ao calcular projeção FID.', 'error');
    renderEditor();
  }
}

function renderKpis() {
  const { lastRes, lastNoExp, minFidRes, riskMonths, simProj } = state.lastProjection;

  const idCard = document.querySelector('#kpi-card-id');
  const fidCard = document.querySelector('#kpi-card-fid');
  const riskCard = document.querySelector('#kpi-card-risk');
  [idCard, fidCard, riskCard].forEach((c) => c.classList.remove('sim-kpi-ok', 'sim-kpi-warn', 'sim-kpi-alert'));

  const idProj = lastRes?.id_verificado;
  const ganhoExpPp = state.aplicarExpurgos && idProj != null && lastNoExp?.id_verificado != null
    ? (idProj - lastNoExp.id_verificado) * 100
    : 0;
  document.querySelector('#kpi-id-proj').textContent = fmtPct(idProj, 3);
  document.querySelector('#kpi-id-delta').textContent =
    `Janela ${fmtMes(lastRes?.mes)} · Ref: ${fmtPct(lastRes?.id_referencia, 3)}`
    + (ganhoExpPp > 0.0005 ? ` · Expurgo ONS: +${fmtNum(ganhoExpPp, 2)} p.p.` : '');
  if (lastRes?.fid_bruto != null) {
    idCard.classList.add(lastRes.fid_bruto >= 1 ? 'sim-kpi-ok' : 'sim-kpi-alert');
  }

  const fidMra = lastRes?.fid_mra;
  const fidBruto = lastRes?.fid_bruto;
  document.querySelector('#kpi-fid-mra').textContent = fidBruto !== null ? fmtNum(fidBruto, 5) : '—';
  if (fidBruto !== null) {
    if (fidBruto >= 1.0) fidCard.classList.add('sim-kpi-ok');
    else if (fidBruto >= 0.99) fidCard.classList.add('sim-kpi-warn');
    else fidCard.classList.add('sim-kpi-alert');
  }
  document.querySelector('#kpi-fid-sub').textContent = minFidRes
    ? `FID MRA: ${fmtNum(fidMra, 5)} · Pior: ${fmtNum(minFidRes.fid_bruto, 4)} (${fmtMes(minFidRes.mes)})`
    : '—';

  const { hdp_total_h: totalHdp, hdf_total_h: totalHdf, expurgo_total_h: totalExp } = projectionHourTotals(simProj.plano);
  document.querySelector('#kpi-taxas').textContent = `${fmtPct(lastRes?.teifa, 2)} / ${fmtPct(lastRes?.teip, 2)}`;
  document.querySelector('#kpi-taxas-sub').textContent =
    `HDP: ${fmtNum(totalHdp, 0)} h · HDF: ${fmtNum(totalHdf, 0)} h · Expurgo: ${fmtNum(totalExp, 0)} h`;

  document.querySelector('#kpi-risk-months').textContent = `${riskMonths} / ${state.horizonte}`;
  document.querySelector('#kpi-risk-sub').textContent = riskMonths
    ? 'Atenção: risco de impacto no MRA'
    : 'Sem risco de penalização no horizonte';
  riskCard.classList.add(riskMonths ? 'sim-kpi-alert' : 'sim-kpi-ok');
}

function renderHeadroom() {
  const { margem } = state.lastProjection;
  const badge = document.querySelector('#headroom-badge');
  const box = document.querySelector('#sim-headroom-box');
  if (!margem) {
    badge.textContent = 'Janela incompleta';
    box.textContent = 'Janela incompleta para cálculo de margem de segurança.';
    return;
  }
  const posHdp = margem.margem_horas_hdp_ug_media >= 0;
  const posHdf = margem.margem_horas_hdf_ug_media >= 0;
  const deltaIdPp = (margem.id_atual - margem.id_ref) * 100;
  badge.textContent = `Fim ${fmtMes(margem.mes)} · FID ${fmtNum(margem.fid_atual, 3)}`;

  const grid = document.createElement('div');
  grid.className = 'sim-headroom-grid';

  const makeCard = (title, code, hours, days, isPos) => {
    const item = document.createElement('div');
    item.className = `sim-headroom-item ${isPos ? 'is-pos' : 'is-neg'}`;

    const top = document.createElement('div');
    top.className = 'sim-headroom-top';
    const lbl = document.createElement('span');
    lbl.textContent = title;
    const tag = document.createElement('span');
    tag.className = `sim-badge ${code === 'HDP' ? 'sim-badge-warn' : 'sim-badge-danger'}`;
    tag.textContent = code;
    top.append(lbl, tag);

    const val = document.createElement('strong');
    val.className = isPos ? 'is-ok' : 'is-bad';
    val.textContent = `${isPos ? '+' : ''}${fmtNum(hours, 0)} h`;

    const sub = document.createElement('div');
    sub.className = 'sim-headroom-sub';
    const statusBadge = document.createElement('span');
    statusBadge.className = `sim-badge ${isPos ? 'sim-badge-ok' : 'sim-badge-danger'}`;
    statusBadge.textContent = isPos ? 'Folga' : 'Déficit';
    const daysText = document.createElement('span');
    daysText.textContent = `${fmtNum(Math.abs(days), 1)} dias · 1 UG média`;
    sub.append(statusBadge, daysText);

    item.append(top, val, sub);
    return item;
  };

  grid.append(
    makeCard('Parada Programada', 'HDP', margem.margem_horas_hdp_ug_media, margem.margem_dias_hdp_ug_media, posHdp),
    makeCard('Parada Forçada', 'HDF', margem.margem_horas_hdf_ug_media, margem.margem_dias_hdf_ug_media, posHdf)
  );

  const foot = document.createElement('div');
  foot.className = 'sim-headroom-foot';
  [
    ['UG média', `${fmtNum(margem.pot_media_mw, 1)} MW`, ''],
    ['ID projetado', fmtPct(margem.id_atual, 2), ''],
    ['ID referência', fmtPct(margem.id_ref, 2), ''],
    ['Margem ID', `${deltaIdPp >= 0 ? '+' : ''}${fmtNum(deltaIdPp, 2)} p.p.`, deltaIdPp >= 0 ? 'is-ok' : 'is-bad']
  ].forEach(([label, value, cls]) => {
    const cell = document.createElement('div');
    const sp = document.createElement('span');
    sp.textContent = label;
    const st = document.createElement('strong');
    if (cls) st.className = cls;
    st.textContent = value;
    cell.append(sp, st);
    foot.append(cell);
  });

  box.replaceChildren(grid, foot);
}

/** Monta a série mês a mês de horas entrando/saindo da janela 60m e o saldo acumulado para FID = 1 (h·UG). */
function buildMonthlyFlowSeries(simProj, { includeEvents = true } = {}) {
  const horasPorMes = new Map();
  const addMes = (mes, prog, forc) => {
    const prev = horasPorMes.get(mes) || { prog: 0, forc: 0, total: 0 };
    prev.prog += prog;
    prev.forc += forc;
    prev.total = prev.prog + prev.forc;
    horasPorMes.set(mes, prev);
  };

  const base = mesDe(state.dados.mes_base);
  for (const h of (getDataIndex().horasByCeg.get(state.ceg) || [])) {
    const m = mesDe(h.data);
    if (m > base) continue;
    addMes(m, (Number(h.HDP) || 0) + (Number(h.HEDP) || 0), (Number(h.HDF) || 0) + (Number(h.HEDF) || 0));
  }
  for (const item of (simProj.plano || [])) {
    addMes(
      mesDe(item.mes),
      (Number(item.HDP) || 0) + (Number(item.HEDP) || 0),
      (Number(item.HDF) || 0) + (Number(item.HEDF) || 0)
    );
  }

  const eventsByMonth = includeEvents ? buildMonthlyFlowEventsIndex({
    dados: state.dados,
    codCeg: state.ceg,
    horizonte: state.horizonte,
    proj: simProj,
    incluirPlano: state.incluirPlano,
    aplicarExpurgos: state.aplicarExpurgos,
    mppExclusoes: state.mppExclusoes,
    oficialExclusoes: state.oficialExclusoes,
    eventosSimulados: state.eventosSimulados,
    edicoesManuais: state.edicoesManuais
  }) : null;

  return simProj.resultados.map((r) => {
    const mesEntrando = mesDe(r.mes);
    const mesSaindo = mesDe(r.mes_excluido || moverMes(r.mes, -60));
    const ent = horasPorMes.get(mesEntrando) || { prog: 0, forc: 0, total: 0 };
    const sai = horasPorMes.get(mesSaindo) || { prog: 0, forc: 0, total: 0 };
    const saindoTotal = Number(sai.total.toFixed(6));
    const entrandoTotal = Number(ent.total.toFixed(6));
    const saldoAcumulado = Number.isFinite(r.margem_horas_hdp_ug_media)
      ? Number(r.margem_horas_hdp_ug_media.toFixed(6))
      : null;
    return {
      mes: mesEntrando,
      mesSaindo,
      saindoTotal,
      saindoProg: Number(sai.prog.toFixed(6)),
      saindoForc: Number(sai.forc.toFixed(6)),
      entrandoTotal,
      entrandoNeg: Number((-entrandoTotal).toFixed(6)),
      entrandoProg: Number(ent.prog.toFixed(6)),
      entrandoForc: Number(ent.forc.toFixed(6)),
      saldoMensal: Number((sai.total - ent.total).toFixed(6)),
      saldoAcumulado,
      saldoAcumuladoDias: Number.isFinite(r.margem_horas_hdp_ug_media)
        ? Number((r.margem_horas_hdp_ug_media / 24).toFixed(6))
        : null,
      fidBruto: r.fid_bruto,
      leavingEvents: eventsByMonth?.get(mesSaindo) || [],
      enteringEvents: eventsByMonth?.get(mesEntrando) || []
    };
  });
}

let flowSeriesCache = { simProj: null, ceg: null, sagerCount: -1, value: null };

async function ensureSagerEventsForPlant(codCeg) {
  if (!codCeg || !state.dados?.sager_eventos_lazy) return;
  if (state.sagerLoadedCegs.has(codCeg) || state.sagerLoadingCegs.has(codCeg)) return;
  const usina = getUsinaByCeg(codCeg);
  if (!usina?.plantId) return;
  state.sagerLoadingCegs.add(codCeg);
  try {
    const res = await getJson(`/api/fid-simulator/sager-events?plant=${encodeURIComponent(usina.plantId)}`);
    const items = Array.isArray(res?.items) ? res.items : [];
    if (!Array.isArray(state.dados.sager_eventos)) state.dados.sager_eventos = [];
    if (items.length) state.dados.sager_eventos.push(...items);
    state.sagerLoadedCegs.add(codCeg);
    if (state.ceg === codCeg && state.metricaSim === 'fluxo') {
      flowSeriesCache.simProj = null;
      renderCharts();
    }
  } catch {
    // Fallback offline continua funcionando com dados.horas + plano oficial
  } finally {
    state.sagerLoadingCegs.delete(codCeg);
  }
}

function getCachedFlowSeries(simProj) {
  const sagerCount = Array.isArray(state.dados?.sager_eventos) ? state.dados.sager_eventos.length : 0;
  if (
    flowSeriesCache.simProj === simProj
    && flowSeriesCache.ceg === state.ceg
    && flowSeriesCache.sagerCount === sagerCount
    && flowSeriesCache.value
  ) {
    return flowSeriesCache.value;
  }
  const value = buildMonthlyFlowSeries(simProj);
  flowSeriesCache = { simProj, ceg: state.ceg, sagerCount, value };
  return value;
}

function chartImageName() {
  return fidChartFilename('Simulador FID', CHART_TITLES[state.metricaSim], state.cenarioAtivo?.nome);
}

function renderCharts() {
  if (!state.lastProjection || !state.chartFid) return;
  if (state.metricaSim === 'fluxo' && state.dados?.sager_eventos_lazy && !state.sagerLoadedCegs.has(state.ceg)) {
    void ensureSagerEventsForPlant(state.ceg);
  }
  const p = palette();
  const { usina, baselineProj, planProj, simProj } = state.lastProjection;
  const labels = simProj.resultados.map((r) => fmtMes(r.mes));
  const referencias = simProj.resultados.map((r) => Number((r.id_referencia * 100).toFixed(4)));
  const refPct = referencias[0];
  const mob = window.innerWidth <= 860;
  const flowSeries = state.metricaSim === 'fluxo' ? getCachedFlowSeries(simProj) : null;
  const tooltipHtmlCache = new Map();

  let series = [];
  let yAxis = {
    type: 'value',
    scale: true,
    axisLabel: { color: p.text, fontSize: 11 },
    splitLine: { lineStyle: { color: p.grid } }
  };

  if (state.metricaSim === 'id') {
    document.querySelector('#sim-chart-fid-title').textContent = 'Trajetória Projetada (60 Meses)';
    yAxis.axisLabel = { color: p.text, fontSize: 11, formatter: '{value}%' };
    Object.assign(yAxis, limitesEixoYComRef(refPct, 0.5, 2, 100));
    if (state.periodosReferencia.length) {
      const limites = limitesEixoYComRef(Math.min(...referencias), 0.5, 2, 100);
      const teto = limitesEixoYComRef(Math.max(...referencias), 0.5, 2, 100);
      yAxis.min = limites.min;
      yAxis.max = teto.max;
    }
    series = [
      {
        name: 'Sem novas indisponibilidades',
        type: 'line',
        smooth: 0.2,
        symbol: 'none',
        lineStyle: { color: p.green, type: 'dashed', width: 2 },
        itemStyle: { color: p.green },
        data: baselineProj.resultados.map((r) => (r.id_verificado !== null ? Number((r.id_verificado * 100).toFixed(6)) : null))
      },
      {
        name: 'Com Paradas Programadas (Plano)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.blue, width: 2.5 },
        itemStyle: { color: p.blue },
        data: planProj.resultados.map((r) => (r.id_verificado !== null ? Number((r.id_verificado * 100).toFixed(6)) : null))
      },
      {
        name: 'Cenário Simulado (Ativo)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 6,
        lineStyle: { color: p.amber, width: 3 },
        itemStyle: { color: p.amber },
        data: simProj.resultados.map((r) => (r.id_verificado !== null ? Number((r.id_verificado * 100).toFixed(6)) : null)),
      },
      {
        name: 'ID de referência',
        type: 'line',
        step: 'end',
        symbol: 'none',
        lineStyle: { color: p.red, type: 'dashed', width: 2 },
        itemStyle: { color: p.red },
        data: referencias,
        endLabel: { show: !mob, formatter: (p) => `Ref.: ${fmtNum(p.value, 2)}%`, color: p.red }
      }
    ];
  } else if (state.metricaSim === 'fid') {
    document.querySelector('#sim-chart-fid-title').textContent = 'Trajetória Projetada (60 Meses) · FID Bruto / MRA';
    Object.assign(yAxis, limitesEixoYComRef(1, 0.005, 4));
    series = [
      {
        name: 'FID Bruto · Sem paradas',
        type: 'line',
        symbol: 'none',
        lineStyle: { color: p.green, type: 'dashed', width: 2 },
        itemStyle: { color: p.green },
        data: baselineProj.resultados.map((r) => (r.fid_bruto !== null ? Number(r.fid_bruto.toFixed(6)) : null))
      },
      {
        name: 'FID Bruto · Plano Plurianual',
        type: 'line',
        symbolSize: 5,
        lineStyle: { color: p.blue, width: 2.5 },
        itemStyle: { color: p.blue },
        data: planProj.resultados.map((r) => (r.fid_bruto !== null ? Number(r.fid_bruto.toFixed(6)) : null))
      },
      {
        name: 'FID Bruto · Cenário Simulado',
        type: 'line',
        symbolSize: 6,
        lineStyle: { color: p.amber, width: 3 },
        itemStyle: { color: p.amber },
        data: simProj.resultados.map((r) => (r.fid_bruto !== null ? Number(r.fid_bruto.toFixed(6)) : null)),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.red, type: 'dashed', width: 2 },
          label: { formatter: 'Limite MRA = 1,000', position: 'insideEndTop', color: p.red, fontWeight: 600 },
          data: [{ yAxis: 1 }]
        }
      },
      {
        name: 'FID MRA · Simulado',
        type: 'line',
        symbol: 'none',
        lineStyle: { color: p.navy, type: 'dotted', width: 2 },
        itemStyle: { color: p.navy },
        data: simProj.resultados.map((r) => (r.fid_mra !== null ? Number(r.fid_mra.toFixed(6)) : null))
      }
    ];
  } else if (state.metricaSim === 'fluxo') {
    document.querySelector('#sim-chart-fid-title').textContent = `${usina.usina} — Entrada, Saída Mensal e Saldo Acumulado (FID = 1)`;
    const barGreen = p.dark ? '#2b8a57' : '#2e7d52';
    const barRed = p.dark ? '#d9534f' : '#c0504d';
    const lineBlue = p.dark ? '#4ea1ff' : '#3b82f6';
    yAxis = [
      {
        type: 'value',
        name: 'Entrada / Saída mensal (h·UG)',
        nameLocation: 'middle',
        nameGap: 54,
        nameTextStyle: { color: p.text, fontSize: 11, fontWeight: 600 },
        scale: false,
        axisLabel: { color: p.text, fontSize: 11, formatter: (v) => fmtNum(v, 0) },
        splitLine: { lineStyle: { color: p.grid } }
      },
      {
        type: 'value',
        name: 'Saldo acumulado FID = 1 (h·UG)',
        nameLocation: 'middle',
        nameGap: 62,
        nameTextStyle: { color: lineBlue, fontSize: 11, fontWeight: 600 },
        scale: false,
        axisLine: { show: true, lineStyle: { color: lineBlue } },
        axisLabel: { color: lineBlue, fontSize: 11, formatter: (v) => fmtNum(v, 0) },
        splitLine: { show: false }
      }
    ];
    series = [
      {
        name: 'Saindo (-60m)',
        type: 'bar',
        yAxisIndex: 0,
        stack: 'fluxo60m',
        barMaxWidth: 38,
        itemStyle: { color: barGreen, borderRadius: [3, 3, 0, 0] },
        data: flowSeries.map((f) => f.saindoTotal),
        markLine: {
          silent: true,
          symbol: 'none',
          label: { show: false },
          lineStyle: { color: p.axisLine, width: 1 },
          data: [{ yAxis: 0 }]
        }
      },
      {
        name: 'Entrando (Mês)',
        type: 'bar',
        yAxisIndex: 0,
        stack: 'fluxo60m',
        barMaxWidth: 38,
        itemStyle: { color: barRed, borderRadius: [0, 0, 3, 3] },
        data: flowSeries.map((f) => f.entrandoNeg)
      },
      {
        name: 'Saldo acumulado FID = 1 (h·UG)',
        type: 'line',
        yAxisIndex: 1,
        smooth: false,
        symbol: 'circle',
        symbolSize: 6,
        z: 5,
        lineStyle: { color: lineBlue, width: 2.5 },
        itemStyle: { color: lineBlue },
        data: flowSeries.map((f) => f.saldoAcumulado),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.red, type: 'dashed', width: 1.5 },
          label: { formatter: 'FID = 1 (0 h)', position: 'insideEndTop', color: p.red, fontWeight: 600 },
          data: [{ yAxis: 0 }]
        }
      }
    ];
  } else {
    document.querySelector('#sim-chart-fid-title').textContent = 'Trajetória Projetada (60 Meses) · TEIFa & TEIP';
    yAxis.axisLabel = { color: p.text, fontSize: 11, formatter: '{value}%' };
    yAxis.scale = false;
    series = [
      {
        name: 'TEIFa Simulada (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.red, width: 2.5 },
        itemStyle: { color: p.red },
        data: simProj.resultados.map((r) => (r.teifa !== null ? Number((r.teifa * 100).toFixed(6)) : null))
      },
      {
        name: 'TEIP Simulada (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.amber, width: 2.5 },
        itemStyle: { color: p.amber },
        data: simProj.resultados.map((r) => (r.teip !== null ? Number((r.teip * 100).toFixed(6)) : null))
      },
      {
        name: 'TEIP Plano (%)',
        type: 'line',
        smooth: 0.2,
        symbol: 'none',
        lineStyle: { type: 'dashed', color: p.blue, width: 2 },
        itemStyle: { color: p.blue },
        data: planProj.resultados.map((r) => (r.teip !== null ? Number((r.teip * 100).toFixed(6)) : null))
      }
    ];
  }

  const isFluxoMode = state.metricaSim === 'fluxo' && Boolean(flowSeries);
  const flowSubtitle = state.cenarioAtivo?.nome
    ? `Fluxo na janela móvel de 60 meses · ${state.cenarioAtivo.nome}`
    : 'Fluxo na janela móvel de 60 meses';
  const tooltipOption = isFluxoMode
    ? {
        ...flowTooltipChrome({
          mob,
          chartDom: state.chartFid.getDom()
        }),
        formatter: (params) => {
          const items = Array.isArray(params) ? params : [params];
          const idx = items[0]?.dataIndex ?? 0;
          const cached = tooltipHtmlCache.get(idx);
          if (cached !== undefined) return cached;
          const f = flowSeries[idx];
          if (!f) return '';
          const html = renderFlowImpactTooltip({
            plantName: usina.usina,
            monthLabel: fmtMes(f.mes),
            leavingMonthLabel: fmtMes(f.mesSaindo),
            subtitle: flowSubtitle,
            saindoTotal: f.saindoTotal,
            saindoProg: f.saindoProg,
            saindoForc: f.saindoForc,
            entrandoTotal: f.entrandoTotal,
            entrandoProg: f.entrandoProg,
            entrandoForc: f.entrandoForc,
            saldoMensal: f.saldoMensal,
            saldoAcumulado: f.saldoAcumulado,
            saldoAcumuladoDias: f.saldoAcumuladoDias,
            fidBruto: f.fidBruto,
            leavingEvents: f.leavingEvents || [],
            enteringEvents: f.enteringEvents || [],
            maxEventsPerSection: mob ? 4 : 6,
            isDark: p.dark
          });
          tooltipHtmlCache.set(idx, html);
          return html;
        }
      }
    : {
        ...tooltipChrome({
          trigger: 'axis',
          appendToBody: !mob,
          confine: mob,
          maxWidth: mob ? 275 : 410,
          isDark: p.dark
        }),
        formatter: (params) => {
          const items = Array.isArray(params) ? params : [params];
          const idx = items[0]?.dataIndex;
          const cacheKey = `${idx}|${items.length}`;
          const cached = tooltipHtmlCache.get(cacheKey);
          if (cached !== undefined) return cached;
          const badge = state.metricaSim === 'fid'
            ? 'FID'
            : (state.metricaSim === 'taxas' ? 'Taxas 60m' : 'ID Verif.');
          const rows = items.map((item) => {
            const hasValue = item.value !== null && item.value !== undefined && item.value !== '' && Number.isFinite(Number(item.value));
            const formatted = !hasValue
              ? '—'
              : (state.metricaSim === 'fid' ? fmtTooltipNum(item.value) : `${fmtTooltipNum(item.value)}%`);
            return {
              label: item.seriesName,
              value: formatted,
              color: typeof item.color === 'string' ? item.color : ''
            };
          });
          const notaJupia = usina.cod_ceg === CEG_JUPIA && state.metricaSim !== 'taxas'
            ? 'Ref. específica (Portaria MME 709/2022): Jupiá utiliza TEIF/IP individuais (3,190% / 5,923% → 91,076%), diferentes do padrão da Faixa 3 (94,761%).'
            : '';
          const html = renderTooltipCard({
            title: `${usina.usina} · ${items[0]?.axisValue || ''}`,
            badge,
            rows,
            note: notaJupia,
            isDark: p.dark
          });
          tooltipHtmlCache.set(cacheKey, html);
          return html;
        }
      };

  const metricChanged = state.lastRenderedMetric !== state.metricaSim;
  state.lastRenderedMetric = state.metricaSim;

  const legendOption = mob
    ? { top: 2, left: 6, right: 6, type: 'scroll', itemWidth: 14, itemHeight: 9, itemGap: 10, textStyle: { color: p.legendText, fontSize: 11 } }
    : { top: 4, left: 'center', textStyle: { color: p.legendText, fontSize: 12 } };
  if (metricChanged && state.metricaSim === 'id') {
    legendOption.selected = {
      'Sem novas indisponibilidades': false,
      'Com Paradas Programadas (Plano)': false
    };
  }

  state.chartImageName = chartImageName();
  const option = {
    animationDuration: metricChanged ? 240 : 120,
    animationDurationUpdate: 120,
    textStyle: { fontFamily: 'Inter, "Segoe UI", sans-serif' },
    tooltip: tooltipOption,
    legend: legendOption,
    toolbox: {
      show: !mob,
      right: 12,
      iconStyle: { borderColor: p.text },
      emphasis: { iconStyle: { borderColor: p.blue } },
      feature: {
        saveAsImage: {
          title: 'Salvar PNG',
          name: state.chartImageName,
          backgroundColor: p.exportBg,
          pixelRatio: 2
        }
      }
    },
    grid: {
      left: state.metricaSim === 'fluxo' ? 74 : 62,
      right: state.metricaSim === 'fluxo' ? (mob ? 56 : 82) : 24,
      top: 48,
      bottom: state.metricaSim === 'fluxo' ? 64 : 54
    },
    xAxis: {
      type: 'category',
      data: labels,
      name: state.metricaSim === 'fluxo' ? 'Mês de apuração (fim da janela)' : '',
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { lineStyle: { color: p.axisLine } },
      axisLabel: { color: p.text, fontSize: 11 }
    },
    yAxis,
    series
  };
  if (metricChanged) {
    option.dataZoom = [
      { type: 'inside' },
      {
        type: 'slider',
        height: 18,
        bottom: 8,
        backgroundColor: p.zoomBg,
        borderColor: p.zoomBorder,
        fillerColor: p.zoomFiller,
        textStyle: { color: p.text, fontSize: 10 }
      }
    ];
  }
  state.chartFid.setOption(option, metricChanged ? { notMerge: true } : { notMerge: false, replaceMerge: ['series'] });
}

function populateEditMonthSelect() {
  const sel = document.querySelector('#sim-edit-month');
  const prev = state.mesEdicao;
  const opts = Array.from({ length: state.horizonte }, (_, i) => {
    const m = moverMes(state.dados.mes_base, i + 1);
    return new Option(fmtMes(m), m);
  });
  sel.replaceChildren(...opts);
  const valid = opts.some((o) => o.value === prev);
  state.mesEdicao = valid ? prev : (opts[0]?.value || null);
  sel.value = state.mesEdicao || '';
}

function renderEditorAlert(mesAtual, hpAtual) {
  const alertEl = document.querySelector('#sim-editor-alert');
  if (!alertEl) return;
  const violations = state.editorViolations || [];
  if (!violations.length) {
    alertEl.hidden = true;
    alertEl.replaceChildren();
    return;
  }

  alertEl.hidden = false;
  const frag = document.createDocumentFragment();
  const inCurrentMonth = violations.filter((v) => v.mes === mesAtual);
  const inOtherMonths = violations.filter((v) => v.mes !== mesAtual);

  const msg = document.createElement('span');
  const strong = document.createElement('strong');
  strong.textContent = 'Limite mensal de horas excedido: ';
  msg.append(strong);

  const parts = [];
  if (inCurrentMonth.length) {
    const ugsText = inCurrentMonth
      .map((v) => `UG${String(v.ug).padStart(2, '0')} (${fmtHours(v.usadas)} h / ${v.hp} h)`)
      .join(', ');
    parts.push(`em ${fmtMes(mesAtual)}, a soma supera HP (${hpAtual} h) em ${ugsText}.`);
  }
  if (inOtherMonths.length) {
    const months = [...new Set(inOtherMonths.map((v) => v.mes))];
    const monthsText = months.map((mes) => fmtMes(mes)).join(', ');
    parts.push(`há excesso de horas em outro(s) mês(es): ${monthsText}.`);
  }
  parts.push('Ajuste os valores para até HP por UG para atualizar a projeção de ID/FID.');
  msg.append(document.createTextNode(parts.join(' ')));
  frag.append(msg);

  if (inOtherMonths.length) {
    const otherMonths = [...new Set(inOtherMonths.map((v) => v.mes))];
    const jumpWrap = document.createElement('span');
    jumpWrap.className = 'sim-editor-alert-jump';
    otherMonths.slice(0, 4).forEach((targetMes) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sim-btn-mini';
      btn.textContent = `Ir para ${fmtMes(targetMes)}`;
      btn.addEventListener('click', () => {
        state.mesEdicao = targetMes;
        const sel = document.querySelector('#sim-edit-month');
        if (sel) sel.value = targetMes;
        renderEditor();
      });
      jumpWrap.append(btn);
    });
    frag.append(jumpWrap);
  }

  alertEl.replaceChildren(frag);
}

function applyEditorInputClasses(input, campo, val, hp, pPlan, manualSlot) {
  const isPlanHdp = Boolean(
    state.incluirPlano && campo === 'HDP' && pPlan && (pPlan.hdp_programado || 0) > 0 && val > 0
  );
  const isPlanHdf = Boolean(
    state.incluirPlano && campo === 'HDF' && pPlan && (pPlan.hdf_forcado || 0) > 0 && val > 0
  );
  const isPlanHedp = Boolean(
    state.incluirPlano && campo === 'HEDP' && pPlan && (pPlan.hedp_programado || 0) > 0 && val > 0
  );
  const isPlanHedf = Boolean(
    state.incluirPlano && campo === 'HEDF' && pPlan && (pPlan.hedf_forcado || 0) > 0 && val > 0
  );
  const isPlanNonExp = isPlanHdp || isPlanHdf || isPlanHedp || isPlanHedf;
  const isPlanExp = Boolean(
    state.incluirPlano && state.aplicarExpurgos && pPlan && (
      (campo === 'HRD' && (pPlan.hrd_expurgado || 0) > 0 && val > 0)
      || (campo === 'HDCE' && (pPlan.hdce_expurgado || 0) > 0 && val > 0)
    )
  );
  input.classList.toggle('has-plan', isPlanNonExp);
  input.classList.toggle('has-expurgo', !isPlanNonExp && isPlanExp);
  input.classList.toggle('has-manual', Boolean(manualSlot && Object.prototype.hasOwnProperty.call(manualSlot, campo)));
  input.classList.toggle('is-invalid', !Number.isFinite(val) || val < 0 || val > hp + 1e-7);

  if (isPlanHdp) {
    input.title = `HDP líquido do plano: ${fmtNum(pPlan.hdp_programado, 1)} h (${pPlan.eventos_resumo || ''})`;
  } else if (isPlanHdf) {
    input.title = `HDF do plano: ${fmtNum(pPlan.hdf_forcado, 1)} h (${pPlan.eventos_resumo || ''})`;
  } else if (isPlanHedp) {
    input.title = `HEDP do plano: ${fmtNum(pPlan.hedp_programado, 1)} h (${pPlan.eventos_resumo || ''})`;
  } else if (isPlanHedf) {
    input.title = `HEDF do plano: ${fmtNum(pPlan.hedf_forcado, 1)} h (${pPlan.eventos_resumo || ''})`;
  } else if (isPlanExp) {
    input.title = `Expurgo ONS (${campo}): ${fmtNum(campo === 'HRD' ? pPlan.hrd_expurgado : pPlan.hdce_expurgado, 1)} h [${pPlan.classificadores || ''}]`;
  } else if (val > hp + 1e-7) {
    input.title = `Valor (${fmtHours(val)} h) excede HP (${hp} h).`;
  } else {
    input.title = '';
  }
}

function updateEditorRowSaldo(tr, hp, usadas) {
  const saldo = hp - usadas;
  const isInvalid = saldo < -1e-7;
  const tdSaldo = tr.querySelector('td[data-role="saldo"]');
  if (tdSaldo) {
    tdSaldo.textContent = fmtHoursMin(saldo, 2);
    tdSaldo.classList.toggle('sim-saldo-invalid', isInvalid);
    tdSaldo.title = isInvalid
      ? `Soma das horas (${fmtHours(usadas)} h) excede HP (${hp} h).`
      : '';
  }
  tr.classList.toggle('sim-editor-row-invalid', isInvalid);
}

function commitManualEditorCell(ugNum, campo, val, { immediate = false } = {}) {
  const m = state.mesEdicao;
  if (!m) return;
  const key = `${m}|${ugNum}`;
  const currentMerged = state.latestMerged || state.lastProjection?.merged || {};
  let currentSlot;
  if (state.edicoesManuais[key] === null) {
    currentSlot = Object.fromEntries(CAMPOS.map((c) => [c, 0]));
  } else {
    currentSlot = { ...(currentMerged[key] || {}), ...(state.edicoesManuais[key] || {}) };
  }
  const normalized = Number(val.toFixed(6));
  const prevVal = currentSlot[campo] ?? 0;
  const changed = prevVal !== normalized;
  currentSlot[campo] = normalized;
  state.edicoesManuais[key] = currentSlot;
  if (state.latestMerged) {
    state.latestMerged[key] = { ...currentSlot };
  }
  if (!changed && !state.editorRecalcTimer) {
    return;
  }

  if (state.editorRecalcTimer) {
    clearTimeout(state.editorRecalcTimer);
    state.editorRecalcTimer = null;
  }
  bumpDraftVersion();
  collaboration.queue();
  if (immediate) {
    recalculateAndRender();
  } else {
    state.editorRecalcTimer = setTimeout(() => {
      state.editorRecalcTimer = null;
      recalculateAndRender();
    }, 180);
  }
}

function renderEditor() {
  const merged = state.latestMerged || state.lastProjection?.merged;
  if (!merged || !state.mesEdicao) return;
  const m = state.mesEdicao;
  const hp = horasMes(m);
  const ugs = getSelectedUgs();

  const paradasMes = (getDataIndex().planMensalByCeg.get(state.ceg) || []).filter(
    (p) => mesDe(p.mes) === m
  );
  const mapaPlano = new Map(paradasMes.map((p) => [Number(p.ug), p]));
  const summaryEl = document.querySelector('#sim-plan-month-summary');

  if (paradasMes.length) {
    summaryEl.hidden = false;
    const parts = paradasMes.map((p) => {
      const metrics = [];
      if ((p.hdp_programado || 0) > 0) metrics.push(`HDP ${fmtNum(p.hdp_programado, 1)} h`);
      if ((p.hedp_programado || 0) > 0) metrics.push(`HEDP ${fmtNum(p.hedp_programado, 1)} h`);
      if ((p.hdf_forcado || 0) > 0) metrics.push(`HDF ${fmtNum(p.hdf_forcado, 1)} h`);
      if ((p.hedf_forcado || 0) > 0) metrics.push(`HEDF ${fmtNum(p.hedf_forcado, 1)} h`);
      const expH = (p.hrd_expurgado || 0) + (p.hdce_expurgado || 0);
      if (expH > 0) metrics.push(`Expurgo ONS: ${fmtNum(expH, 1)} h`);
      if (!metrics.length) metrics.push('HDP 0,0 h');
      return `UG${String(p.ug).padStart(2, '0')}: ${metrics.join(' · ')} (${p.eventos_resumo || ''})`;
    });
    summaryEl.textContent = `Plano plurianual (${fmtMes(m)}): ${parts.join('  ·  ')}`;
  } else {
    summaryEl.hidden = true;
    summaryEl.textContent = '';
  }

  renderEditorAlert(m, hp);

  const tbody = document.querySelector('#sim-editor-body');
  const editorKey = `${state.ceg}|${m}|${ugs.map((u) => u.ug).join(',')}`;
  const canReuseRows = tbody.dataset.editorKey === editorKey && tbody.children.length === ugs.length;

  if (canReuseRows) {
    ugs.forEach((ug, idx) => {
      const tr = tbody.children[idx];
      const key = `${m}|${ug.ug}`;
      const ent = merged[key] || {};
      const pPlan = mapaPlano.get(Number(ug.ug));
      const manualSlot = state.edicoesManuais[key];
      let usadas = 0;

      CAMPOS.forEach((campo) => {
        const input = tr._campoInputs?.[campo] || tr.querySelector(`input[data-campo="${campo}"]`);
        if (!input) return;
        const storedVal = Number(ent[campo]) || 0;
        let displayVal = storedVal;
        if (input === document.activeElement) {
          if (!input.validity?.badInput) {
            const parsed = input.value === '' ? 0 : Number(input.value);
            if (Number.isFinite(parsed) && parsed >= 0) displayVal = parsed;
          }
        } else {
          input.value = String(ent[campo] ?? 0);
        }
        usadas += displayVal;
        applyEditorInputClasses(input, campo, displayVal, hp, pPlan, manualSlot);
      });

      updateEditorRowSaldo(tr, hp, usadas);
    });
    return;
  }

  const rows = ugs.map((ug) => {
    const key = `${m}|${ug.ug}`;
    const ent = merged[key] || {};
    const pPlan = mapaPlano.get(Number(ug.ug));
    const manualSlot = state.edicoesManuais[key];
    const usadas = CAMPOS.reduce((s, c) => s + (Number(ent[c]) || 0), 0);

    const tr = document.createElement('tr');
    tr.dataset.ug = String(ug.ug);
    const campoInputs = {};
    tr._campoInputs = campoInputs;
    const tdUg = document.createElement('td');
    tdUg.textContent = `UG${String(ug.ug).padStart(2, '0')}`;
    const tdPot = document.createElement('td');
    tdPot.textContent = fmtNum(ug.potencia_mw, 2);
    const tdHp = document.createElement('td');
    tdHp.textContent = String(hp);
    tr.append(tdUg, tdPot, tdHp);

    const readRowSum = () => {
      let sum = 0;
      for (let i = 0; i < CAMPOS.length; i += 1) {
        const el = campoInputs[CAMPOS[i]];
        if (!el || el.validity?.badInput) continue;
        const n = el.value === '' ? 0 : Number(el.value);
        if (Number.isFinite(n) && n >= 0) sum += n;
      }
      return sum;
    };

    CAMPOS.forEach((campo) => {
      const td = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'number';
      input.min = '0';
      input.max = String(hp);
      input.step = '0.000001';
      input.dataset.ug = String(ug.ug);
      input.dataset.campo = campo;
      input.value = String(ent[campo] ?? 0);
      input.setAttribute('aria-label', `${campo} UG ${ug.ug}`);
      campoInputs[campo] = input;

      applyEditorInputClasses(input, campo, Number(ent[campo]) || 0, hp, pPlan, manualSlot);

      input.addEventListener('input', () => {
        if (input.validity?.badInput) return;
        const val = input.value === '' ? 0 : Number(input.value);
        if (!Number.isFinite(val) || val < 0) {
          input.classList.add('is-invalid');
          return;
        }
        const curM = state.mesEdicao;
        const curHp = horasMes(curM);
        const curKey = `${curM}|${ug.ug}`;
        const curPlan = getDataIndex().planMensalByCegMesUg.get(`${state.ceg}|${curM}|${Number(ug.ug)}`);
        const manualPreview = { ...(state.edicoesManuais[curKey] || {}), [campo]: val };
        applyEditorInputClasses(input, campo, val, curHp, curPlan, manualPreview);
        updateEditorRowSaldo(tr, curHp, readRowSum());
        commitManualEditorCell(ug.ug, campo, val, { immediate: false });
      });

      input.addEventListener('change', () => {
        const curM = state.mesEdicao;
        const curHp = horasMes(curM);
        const curKey = `${curM}|${ug.ug}`;
        const curMerged = state.latestMerged || state.lastProjection?.merged || {};
        const val = input.value === '' ? 0 : Number(input.value);
        if (input.validity?.badInput || !Number.isFinite(val) || val < 0) {
          const fallback = curMerged[curKey]?.[campo] ?? 0;
          input.value = String(fallback);
          const curPlan = getDataIndex().planMensalByCegMesUg.get(`${state.ceg}|${curM}|${Number(ug.ug)}`);
          applyEditorInputClasses(input, campo, Number(fallback) || 0, curHp, curPlan, state.edicoesManuais[curKey]);
          updateEditorRowSaldo(tr, curHp, readRowSum());
          return;
        }
        const normalized = Number(val.toFixed(6));
        if (input.value === '' || Number(input.value) !== normalized) {
          input.value = String(normalized);
        }
        updateEditorRowSaldo(tr, curHp, readRowSum());
        commitManualEditorCell(ug.ug, campo, normalized, { immediate: true });
      });

      input.addEventListener('blur', () => {
        if (!input.validity?.badInput && input.value === '') {
          input.value = '0';
        }
      });

      td.append(input);
      tr.append(td);
    });

    const tdSaldo = document.createElement('td');
    tdSaldo.dataset.role = 'saldo';
    tr.append(tdSaldo);
    updateEditorRowSaldo(tr, hp, usadas);
    return tr;
  });

  tbody.dataset.editorKey = editorKey;
  tbody.replaceChildren(...rows);
}

const EVENTS_VIRTUAL_THRESHOLD = 80;
const EVENTS_ROW_HEIGHT = 44;
const EVENTS_OVERSCAN = 10;

const eventsTableState = {
  search: '',
  lastKey: '',
  filtered: [],
  viewStart: 0,
  viewEnd: -1,
  scrollRaf: 0,
  dirtyToken: 0
};

function markEventsDirty() {
  eventsTableState.dirtyToken += 1;
}

function buildMainEventRow(ev) {
  const tr = document.createElement('tr');
  let preview = null;
  let rowError = null;
  try {
    preview = resumirManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
  } catch (err) {
    rowError = err?.message || 'Evento inválido.';
    tr.classList.add('is-invalid');
    tr.title = rowError;
  }
  const cells = [
    ev.ug === 'ALL' ? 'Todas UGs' : `UG${String(ev.ug).padStart(2, '0')}`,
    fmtDia(ev.data_inicio),
    fmtDia(ev.data_fim),
    ev.campo_impacto,
    ev.classificacao || 'GUM',
    ev.retorno_diario ? 'Sim (12h)' : 'Não (24h)',
    preview ? `${fmtHours(preview.horas_brutas)} h` : 'Erro',
    preview ? `${fmtHours(preview.expurgo_horas)} h` : '—',
    preview ? `${fmtHours(preview.indisponibilidade_horas)} h` : '—',
    ev.descricao || '—'
  ];
  for (let cellIdx = 0; cellIdx < cells.length; cellIdx += 1) {
    const td = document.createElement('td');
    td.textContent = cells[cellIdx];
    if (cellIdx === 6 && rowError) {
      td.className = 'sim-cell-error';
      td.title = rowError;
    }
    if (cellIdx === 9) {
      if (ev.descricao) td.title = ev.descricao;
      if (ev.auto_generated) {
        const tag = document.createElement('span');
        tag.className = 'mpp-auto-tag';
        tag.title = 'Calculada automaticamente (MPP)';
        tag.textContent = 'Auto';
        td.append(tag);
      }
    }
    tr.append(td);
  }
  const tdAct = document.createElement('td');
  const editBtn = document.createElement('button');
  editBtn.type = 'button';
  editBtn.className = 'sim-btn-mini';
  editBtn.dataset.eventAction = 'edit';
  editBtn.dataset.uid = String(ev._uid || '');
  editBtn.textContent = 'Editar';

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'sim-btn-mini sim-btn-danger';
  delBtn.style.marginLeft = '6px';
  delBtn.dataset.eventAction = 'delete';
  delBtn.dataset.uid = String(ev._uid || '');
  delBtn.textContent = 'Remover';

  tdAct.append(editBtn, delBtn);
  tr.append(tdAct);
  return tr;
}

function renderEventsVirtualWindow(force = false) {
  const tbody = document.querySelector('#sim-events-body');
  if (!tbody) return;
  const list = eventsTableState.filtered;
  const total = list.length;
  if (!total) return;

  const scrollEl = document.querySelector('#sim-events-scroll');
  let start = 0;
  let end = total - 1;
  if (scrollEl && total > EVENTS_VIRTUAL_THRESHOLD) {
    const scrollTop = Math.max(0, scrollEl.scrollTop || 0);
    const viewportH = scrollEl.clientHeight || 460;
    const first = Math.floor(Math.max(0, scrollTop - 40) / EVENTS_ROW_HEIGHT);
    const visibleCount = Math.max(10, Math.ceil(viewportH / EVENTS_ROW_HEIGHT));
    start = Math.max(0, first - EVENTS_OVERSCAN);
    end = Math.min(total - 1, first + visibleCount + EVENTS_OVERSCAN);
  }

  if (!force && start === eventsTableState.viewStart && end === eventsTableState.viewEnd) return;
  eventsTableState.viewStart = start;
  eventsTableState.viewEnd = end;

  const frag = document.createDocumentFragment();
  if (start > 0) {
    const topSpacer = document.createElement('tr');
    topSpacer.className = 'sim-virtual-spacer';
    topSpacer.setAttribute('aria-hidden', 'true');
    const td = document.createElement('td');
    td.colSpan = 11;
    td.style.height = `${start * EVENTS_ROW_HEIGHT}px`;
    topSpacer.append(td);
    frag.append(topSpacer);
  }

  for (let i = start; i <= end; i += 1) {
    frag.append(buildMainEventRow(list[i]));
  }

  const trailing = total - 1 - end;
  if (trailing > 0) {
    const bottomSpacer = document.createElement('tr');
    bottomSpacer.className = 'sim-virtual-spacer';
    bottomSpacer.setAttribute('aria-hidden', 'true');
    const td = document.createElement('td');
    td.colSpan = 11;
    td.style.height = `${trailing * EVENTS_ROW_HEIGHT}px`;
    bottomSpacer.append(td);
    frag.append(bottomSpacer);
  }

  tbody.replaceChildren(frag);
}

function renderEventsTable({ force = false } = {}) {
  const tbody = document.querySelector('#sim-events-body');
  if (!tbody) return;
  const term = normalizeSearchText(eventsTableState.search);
  const renderKey = `${state.ceg}|${state.aplicarExpurgos ? 1 : 0}|${eventsTableState.dirtyToken}|${state.eventosSimulados.length}|${state.mppExclusoes.length}|${term}`;
  if (!force && renderKey === eventsTableState.lastKey) return;
  eventsTableState.lastKey = renderKey;

  const activeEvents = state.eventosSimulados.filter((ev) => !ev.cod_ceg || ev.cod_ceg === state.ceg);
  const activeExclusions = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);
  const filtered = term
    ? activeEvents.filter((ev) => {
        const ugStr = ev.ug === 'ALL' ? 'todas ugs' : `ug${String(ev.ug).padStart(2, '0')} ug${ev.ug}`;
        const hay = normalizeSearchText(`${ugStr} ${fmtDia(ev.data_inicio)} ${fmtDia(ev.data_fim)} ${ev.campo_impacto} ${ev.classificacao || 'GUM'} ${ev.tipo_codigo || ''} ${ev.descricao || ''}`);
        return hay.includes(term);
      })
    : activeEvents;

  const countEl = document.querySelector('#sim-events-count');
  const countPrefix = term && filtered.length !== activeEvents.length
    ? `${filtered.length} de ${activeEvents.length} evento(s)`
    : `${activeEvents.length} evento(s)`;
  countEl.textContent = `${countPrefix}${activeExclusions.length ? ' · substituindo MPPs oficiais na janela' : ''}`;
  document.querySelector('#btn-clear-events').disabled = activeEvents.length === 0 && activeExclusions.length === 0;

  eventsTableState.filtered = filtered;
  eventsTableState.viewStart = 0;
  eventsTableState.viewEnd = -1;
  const scrollEl = document.querySelector('#sim-events-scroll');
  if (scrollEl) scrollEl.scrollTop = 0;

  if (!filtered.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 11;
    td.textContent = activeEvents.length
      ? 'Nenhum evento corresponde ao filtro digitado.'
      : 'Nenhum evento simulado adicionado. Clique em "+ Simular Parada / Estresse" ou "Recalcular MPPs" para testar cenários.';
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  renderEventsVirtualWindow(true);
}

function renderProjectionTable({ force = false } = {}) {
  if (!state.lastProjection) return;
  const { simProj, simHoursByMonth } = state.lastProjection;
  document.querySelector('#sim-table-count').textContent = `${simProj.resultados.length} ${simProj.resultados.length === 1 ? 'mês' : 'meses'}`;
  const panel = document.querySelector('.sim-projection-panel');
  if (!force && panel && !panel.open) {
    state.projectionTableDirty = true;
    return;
  }
  state.projectionTableDirty = false;
  const tbody = document.querySelector('#sim-projection-body');
  const planoByMes = new Map();
  for (const p of simProj.plano) {
    let acc = planoByMes.get(p.mes);
    if (!acc) {
      acc = { hdp: 0, exp: 0 };
      planoByMes.set(p.mes, acc);
    }
    acc.hdp += (p.HDP || 0) + (p.HEDP || 0);
    acc.exp += (p.HRD || 0) + (p.HDCE || 0);
  }
  const rows = simProj.resultados.map((r) => {
    const tr = document.createElement('tr');
    const isAlert = r.fid_bruto !== null && r.fid_bruto < 1;
    tr.className = isAlert ? 'sim-row-alert' : 'sim-row-ok';
    const mesTotals = planoByMes.get(r.mes);
    const hdpMes = mesTotals ? mesTotals.hdp : 0;
    const expMes = mesTotals ? mesTotals.exp : 0;

    const fidBadgeCls = r.fid_bruto === null
      ? 'sim-badge sim-badge-neutral'
      : r.fid_bruto >= 1
        ? 'sim-badge sim-badge-ok'
        : r.fid_bruto >= 0.99
          ? 'sim-badge sim-badge-warn'
          : 'sim-badge sim-badge-danger';

    const cols = [
      { strong: fmtMes(r.mes) },
      fmtMes(r.mes_referencia_contabil),
      `${fmtMes(r.mes_inicio_historico)}–${fmtMes(r.mes)}`,
      fmtMes(r.mes_excluido),
      fmtHoursMin(hdpMes, 1),
      expMes > 0 ? { span: fmtHoursMin(expMes, 1), cls: 'sim-num-pos' } : fmtHoursMin(0, 1),
      fmtHoursMin(simHoursByMonth[r.mes] || 0, 1),
      fmtPct(r.teifa, 3),
      fmtPct(r.teip, 3),
      { strong: fmtPct(r.id_verificado, 4) },
      fmtPct(r.id_referencia, 3),
      { badge: fmtNum(r.fid_bruto, 6), cls: fidBadgeCls },
      fmtNum(r.fid_mra, 5)
    ];
    cols.forEach((cell) => {
      const td = document.createElement('td');
      if (cell && typeof cell === 'object') {
        if ('strong' in cell) {
          const st = document.createElement('strong');
          st.textContent = cell.strong;
          td.append(st);
        } else if ('badge' in cell) {
          const sp = document.createElement('span');
          sp.className = cell.cls;
          sp.textContent = cell.badge;
          td.append(sp);
        } else if ('span' in cell) {
          const sp = document.createElement('span');
          sp.className = cell.cls;
          sp.textContent = cell.span;
          td.append(sp);
        }
      } else {
        td.textContent = String(cell);
      }
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
}

async function exportProjectionExcel(event) {
  if (event) {
    event.preventDefault();
    event.stopPropagation();
  }
  if (!state.lastProjection) return;
  const { usina, simProj, simHoursByMonth } = state.lastProjection;
  const resultados = simProj?.resultados || [];
  if (!resultados.length) return;

  const planoByMes = new Map();
  for (const p of (simProj.plano || [])) {
    let acc = planoByMes.get(p.mes);
    if (!acc) {
      acc = { hdp: 0, exp: 0 };
      planoByMes.set(p.mes, acc);
    }
    acc.hdp += (p.HDP || 0) + (p.HEDP || 0);
    acc.exp += (p.HRD || 0) + (p.HDCE || 0);
  }

  const rows = resultados.map((r) => {
    const mesTotals = planoByMes.get(r.mes);
    return {
      mes: r.mes,
      mes_referencia_contabil: r.mes_referencia_contabil,
      mes_inicio_historico: r.mes_inicio_historico,
      mes_excluido: r.mes_excluido,
      hdp_mes: mesTotals ? mesTotals.hdp : 0,
      expurgo_ons: mesTotals ? mesTotals.exp : 0,
      simulado: simHoursByMonth[r.mes] || 0,
      teifa: r.teifa,
      teip: r.teip,
      id_verificado: r.id_verificado,
      id_referencia: r.id_referencia,
      fid_bruto: r.fid_bruto,
      fid_mra: r.fid_mra
    };
  });

  const firstMes = resultados[0]?.mes;
  const lastMes = resultados[resultados.length - 1]?.mes;
  const scenarioLabel = state.cenarioAtivo?.nome ? ` · Cenário: ${state.cenarioAtivo.nome}` : '';
  const plantLabel = usina?.usina || usina?.sigla || state.ceg;
  const siglaSuffix = usina?.sigla && usina?.usina ? ` (${usina.sigla})` : '';
  const subtitle = `UHE ${plantLabel}${siglaSuffix} · ${resultados.length} ${resultados.length === 1 ? 'mês' : 'meses'} (${fmtMes(firstMes)} a ${fmtMes(lastMes)}) · ${state.incluirPlano ? 'Plano Oficial + Simulado' : 'Somente Simulado'} · ${state.aplicarExpurgos ? 'Com Expurgos ONS' : 'Sem Expurgos ONS'}${scenarioLabel}`;

  const btn = document.querySelector('#btn-export-projection-excel');
  if (btn) btn.disabled = true;
  try {
    const response = await fetch('/api/fid-simulator/export-projection-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cod_ceg: state.ceg,
        mes_base: state.dados?.mes_base || '',
        subtitle,
        rows
      })
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Falha HTTP ${response.status} ao exportar projeção em Excel.`);
    }
    const blob = await response.blob();
    const disp = response.headers.get('Content-Disposition') || '';
    const fnMatch = disp.match(/filename="([^"]+)"/i);
    const filename = fnMatch ? fnMatch[1] : `Projecao_FID_${usina?.sigla || usina?.cod_ceg || 'Usina'}_${state.dados?.mes_base || ''}.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showBanner(err.message || 'Erro ao exportar projeção mensal em Excel.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function closeAllHeaderMenus() {
  document.querySelectorAll('.sim-split-menu').forEach((wrap) => {
    const caret = wrap.querySelector('.sim-split-caret');
    const menu = wrap.querySelector('.sim-dropdown-menu');
    if (menu) menu.hidden = true;
    if (caret) caret.setAttribute('aria-expanded', 'false');
  });
}

function toggleHeaderMenu(menuId, caretId) {
  const menu = document.querySelector(menuId);
  const caret = document.querySelector(caretId);
  if (!menu || !caret) return;
  const willOpen = menu.hidden;
  closeAllHeaderMenus();
  menu.hidden = !willOpen;
  caret.setAttribute('aria-expanded', String(willOpen));
}

function updateActiveScenarioPill() {
  const imageName = chartImageName();
  if (state.chartImageName && state.chartImageName !== imageName) {
    state.chartImageName = imageName;
    state.chartFid.setOption({ toolbox: { feature: { saveAsImage: { name: imageName } } } });
  }
  const pill = document.querySelector('#sim-active-scenario-pill');
  const nameEl = document.querySelector('#sim-active-scenario-name');
  const tagBtn = document.querySelector('#sim-active-scenario-tag');
  if (!pill || !nameEl || !tagBtn) return;

  const sc = state.cenarioAtivo;
  if (!sc?.nome) {
    pill.hidden = true;
    pill.classList.remove('is-shared-with-me', 'is-shared-editor');
    renderCollabPresence();
    return;
  }

  const isOwner = isScenarioOwner(sc);
  const isEditor = isSharedEditorScenario(sc);
  const sharedList = Array.isArray(sc.compartilhado_com) ? sc.compartilhado_com : [];
  const sharedCount = Number(sc.compartilhado_com_count ?? sharedList.length ?? 0);
  const usina = getSelectedUsina();
  const canSavePlant = state.canSaveScenario && (!usina?.plantId || canAccess('ENGENHARIA', 'SALVAR_CENARIO', usina.plantId, 'SIMULADOR_FID'));

  nameEl.textContent = sc.nome;
  nameEl.title = sc.descricao ? `${sc.nome} — ${sc.descricao}` : sc.nome;
  pill.classList.toggle('is-shared-with-me', !isOwner && !isEditor);
  pill.classList.toggle('is-shared-editor', isEditor);

  if (isOwner) {
    tagBtn.textContent = sharedCount > 0 ? `Compartilhado (${sharedCount})` : 'Privado';
    tagBtn.classList.toggle('is-shared', sharedCount > 0);
    tagBtn.disabled = !canSavePlant || !sc.id;
    const editorCount = sharedList.filter((u) => u.permission === 'editor').length;
    const readerCount = Math.max(0, sharedCount - editorCount);
    tagBtn.title = sharedCount > 0
      ? `Compartilhado com ${sharedCount} pessoa(s) (${editorCount} editor(es), ${readerCount} leitura) — clique para gerenciar`
      : 'Visível apenas para você — clique para compartilhar';
  } else if (isEditor) {
    tagBtn.textContent = `Editor · De: ${sc.criado_por || 'Colega'}`;
    tagBtn.classList.add('is-shared');
    tagBtn.disabled = true;
    tagBtn.title = `Cenário compartilhado por ${sc.criado_por || 'outro usuário'} com permissão de edição em conjunto`;
  } else {
    tagBtn.textContent = `Leitura · De: ${sc.criado_por || 'Colega'}`;
    tagBtn.classList.add('is-shared');
    tagBtn.disabled = true;
    tagBtn.title = `Cenário compartilhado por ${sc.criado_por || 'outro usuário'} (somente leitura)`;
  }

  pill.hidden = false;
  renderCollabPresence();
}

function updateButtonsState() {
  const usina = getSelectedUsina();
  const canSavePlant = state.canSaveScenario && (!usina?.plantId || canAccess('ENGENHARIA', 'SALVAR_CENARIO', usina.plantId, 'SIMULADOR_FID'));
  const canCommitPlant = state.canCommitProduction && (!usina?.plantId || canAccess('ENGENHARIA', 'GRAVAR_PRODUCAO', usina.plantId, 'SIMULADOR_FID'));

  const saveMenuWrap = document.querySelector('#sim-menu-save');
  const saveBtn = document.querySelector('#btn-open-save');
  const exportBtn = document.querySelector('#btn-menu-export-json');
  if (exportBtn) {
    exportBtn.hidden = !state.canExportScenario;
    exportBtn.disabled = !state.lastProjection || state.lastProjection.usina.cod_ceg !== state.ceg;
  }
  if (saveMenuWrap) saveMenuWrap.hidden = !canSavePlant && !state.canExportScenario;
  if (saveBtn) {
    saveBtn.hidden = !canSavePlant && !state.canExportScenario;
    saveBtn.disabled = !canSavePlant || state.savingScenario;
    const sc = state.cenarioAtivo;
    const isOwnedActive = isScenarioOwner(sc);
    const isSharedEditor = isSharedEditorScenario(sc);
    const canSaveActive = isOwnedActive || isSharedEditor;
    const isSharedReadOnly = Boolean(sc?.id && !canSaveActive);
    if (!saveBtn.classList.contains('sim-btn-saved-flash')) {
      saveBtn.textContent = isSharedReadOnly ? 'Salvar como' : 'Salvar';
    }
    saveBtn.title = isOwnedActive
      ? `Salvar alterações em "${sc.nome}"`
      : (isSharedEditor
        ? `Salvar alterações no cenário compartilhado "${sc.nome}"`
        : (isSharedReadOnly
          ? `Cenário compartilhado por ${sc.criado_por || 'outro usuário'} — clique para salvar sua própria versão`
          : 'Salvar cenário atual'));

    const saveCurBtn = document.querySelector('#btn-menu-save-current');
    const saveCurTitle = document.querySelector('#menu-save-current-title');
    const saveCurSub = document.querySelector('#menu-save-current-sub');
    const saveMetaBtn = document.querySelector('#btn-menu-save-meta');
    const saveAsBtn = document.querySelector('#btn-menu-save-as');
    const shareActiveBtn = document.querySelector('#btn-menu-share-active');
    const shareActiveSub = document.querySelector('#menu-share-active-sub');
    const shareDivider = document.querySelector('#sim-share-divider');
    if (saveAsBtn) saveAsBtn.hidden = !canSavePlant;
    if (shareDivider) shareDivider.hidden = !canSavePlant;

    if (saveCurBtn && saveCurTitle && saveCurSub) {
      saveCurBtn.hidden = !canSavePlant;
      if (isSharedReadOnly) {
        saveCurBtn.disabled = true;
        saveCurTitle.textContent = 'Salvar cenário atual';
        saveCurSub.textContent = `Acesso somente leitura (autor: ${sc.criado_por || 'colega'})`;
      } else if (canSaveActive) {
        saveCurBtn.disabled = false;
        saveCurTitle.textContent = 'Salvar cenário atual';
        saveCurSub.textContent = isSharedEditor
          ? `Salva alterações diretamente em "${sc.nome}" (editor)`
          : `Atualiza diretamente "${sc.nome}"`;
      } else {
        saveCurBtn.disabled = false;
        saveCurTitle.textContent = 'Salvar cenário';
        saveCurSub.textContent = 'Dar nome e salvar o estudo atual';
      }
    }
    if (saveMetaBtn) {
      saveMetaBtn.hidden = !canSavePlant || !isOwnedActive;
    }
    if (shareActiveBtn && shareActiveSub) {
      shareActiveBtn.hidden = !canSavePlant;
      if (isOwnedActive) {
        const sharedCount = Number(sc.compartilhado_com_count ?? sc.compartilhado_com?.length ?? 0);
        shareActiveBtn.disabled = false;
        shareActiveSub.textContent = sharedCount > 0
          ? `Compartilhado com ${sharedCount} pessoa(s) — gerenciar`
          : 'Privado — escolha pessoas para visualizar ou editar';
      } else if (sc?.id) {
        shareActiveBtn.disabled = true;
        shareActiveSub.textContent = 'Somente o autor pode gerenciar o compartilhamento';
      } else {
        shareActiveBtn.disabled = true;
        shareActiveSub.textContent = 'Salve o cenário primeiro para poder compartilhar';
      }
    }
  }

  const commitBtn = document.querySelector('#btn-open-commit');
  const commitDivider = document.querySelector('#sim-commit-divider');
  if (commitBtn) {
    commitBtn.hidden = !canCommitPlant || !state.dados?.sql_conectado;
    const plantEvents = state.eventosSimulados.filter((ev) => !ev.cod_ceg || ev.cod_ceg === state.ceg);
    commitBtn.disabled = plantEvents.length === 0;
  }
  if (commitDivider && commitBtn) {
    commitDivider.hidden = commitBtn.hidden;
  }

  updateActiveScenarioPill();
}

function populatePoloAndPlantSelects() {
  const poloSel = document.querySelector('#sim-polo');
  const polos = [...new Set((state.dados.usinas || []).map((u) => u.polo).filter(Boolean))].sort();
  poloSel.replaceChildren(
    new Option('Todos os polos', ''),
    ...polos.map((p) => new Option(p, p))
  );
  if (!polos.includes(state.polo)) state.polo = '';
  poloSel.value = state.polo;
  populatePlantSelects();
}

function populatePlantSelects({ skipRecalculate = false } = {}) {
  const select = document.querySelector('#sim-usina');
  const filtered = (state.dados.usinas || []).filter((u) => !state.polo || u.polo === state.polo);
  select.replaceChildren(...filtered.map((u) => new Option(`${u.usina} (${u.sigla})`, u.cod_ceg)));
  if (!state.ceg || !filtered.some((u) => u.cod_ceg === state.ceg)) {
    state.ceg = filtered[0]?.cod_ceg || null;
  }
  select.value = state.ceg || '';
  onPlantChanged({ skipRecalculate });
}

function updateHeaderSubtitle() {
  updateScenarioLinks({ ceg: state.ceg, id: state.cenarioAtivo?.id });
  const sub = document.querySelector('#sim-subtitle');
  if (!sub) return;
  const usina = getSelectedUsina();
  if (!usina) {
    sub.textContent = '';
    sub.hidden = true;
    return;
  }
  const ugs = getSelectedUgs();
  const potTotal = ugs.reduce((s, g) => s + (Number(g.potencia_mw) || 0), 0);
  const parts = [
    `${usina.usina} (${usina.sigla})`,
    usina.polo,
    `${ugs.length} UGs (${fmtNum(potTotal, 1)} MW)`,
    `Faixa ${usina.faixa}`
  ].filter(Boolean);
  sub.textContent = parts.join(' · ');
  sub.hidden = false;
  updateActiveScenarioPill();
}

function setActiveScenarioSubtitle() {
  updateHeaderSubtitle();
  updateButtonsState();
}

function updateReferenceSummary() {
  const count = state.periodosReferencia.length;
  document.querySelector('#sim-reference-summary').textContent = count
    ? `${count + 1} períodos definidos` : 'Um valor em todo o horizonte';
  document.querySelector('#btn-reference-periods').classList.toggle('is-active', count > 0);
  document.querySelector('#sim-id-ref-label').textContent = count ? 'ID inicial (%)' : 'ID referência (%)';
}

function appendReferenceRow(periodo = {}) {
  const row = document.createElement('div');
  row.className = 'sim-reference-row';
  row.innerHTML = `<label>A partir de<input type="month" class="sim-reference-start" required aria-label="Mês de início da referência" /></label>
    <label>ID referência (%)<input type="number" class="sim-reference-value" required min="0.0001" max="100" step="0.0001" aria-label="ID de referência do período em porcentagem" /></label>
    <button type="button" class="sim-btn-mini" data-remove-reference aria-label="Remover período" title="Remover período">×</button>`;
  row.querySelector('input[type="month"]').value = periodo.inicio || '';
  row.querySelector('input[type="number"]').value = periodo.idRefPct ?? state.idRefPct;
  document.querySelector('#sim-reference-rows').append(row);
  return row;
}

function readReferencePeriods() {
  return normalizarPeriodosReferencia([...document.querySelectorAll('.sim-reference-row')].map((row) => ({
    inicio: row.querySelector('.sim-reference-start').value,
    idRefPct: Number(row.querySelector('.sim-reference-value').value)
  })));
}

function renderReferencePreview() {
  const preview = document.querySelector('#sim-reference-preview');
  try {
    const periodos = readReferencePeriods();
    const base = Number(document.querySelector('#sim-reference-base').value);
    if (!Number.isFinite(base) || base <= 0 || base > 100) throw new Error('Informe um ID inicial maior que 0 e até 100%.');
    const segments = [periodos.length
      ? `Até ${fmtMes(moverMes(periodos[0].inicio, -1))}: ${fmtNum(base, 4)}%`
      : `Todo o horizonte: ${fmtNum(base, 4)}%`];
    periodos.forEach((periodo, index) => {
      const next = periodos[index + 1];
      segments.push(`${fmtMes(periodo.inicio)}${next ? ' a ' + fmtMes(moverMes(next.inicio, -1)) : ' em diante'}: ${fmtNum(periodo.idRefPct, 4)}%`);
    });
    preview.replaceChildren(...segments.map((text) => {
      const item = document.createElement('div'); item.textContent = text; return item;
    }));
    document.querySelector('#sim-reference-feedback').textContent = '';
  } catch (error) {
    preview.textContent = error.message;
  }
}

function openReferencePeriods() {
  if (!state.dados || !state.ceg) return;
  document.querySelector('#sim-reference-base').value = state.idRefPct;
  document.querySelector('#sim-reference-rows').replaceChildren();
  state.periodosReferencia.forEach(appendReferenceRow);
  document.querySelector('#sim-reference-feedback').textContent = '';
  renderReferencePreview();
  document.querySelector('#modal-reference-periods').showModal();
}

function updateIdRefPresetChips() {
  updateReferenceSummary();
  const usina = getSelectedUsina();
  const btn22 = document.querySelector('#btn-reset-idref');
  const btn28 = document.querySelector('#btn-use-ref2028');
  if (!usina || !btn22 || !btn28) return;
  const ref22 = Number((usina.id_referencia * 100).toFixed(4));
  const fx = (state.dados?.projecao_faixas || []).find((f) => f.faixa === usina.faixa);
  const ref28 = fx?.id_proj_2028_pct ? Number(fx.id_proj_2028_pct.toFixed(4)) : null;
  const cur = Number(state.idRefPct);
  btn22.classList.toggle('is-active', Number.isFinite(cur) && Math.abs(cur - ref22) < 0.0005);
  btn28.disabled = ref28 === null;
  btn28.classList.toggle('is-active', ref28 !== null && Number.isFinite(cur) && Math.abs(cur - ref28) < 0.0005);
}

function onPlantChanged({ skipRecalculate = false } = {}) {
  const usina = getSelectedUsina();
  if (!usina) return;
  if (state.editorRecalcTimer) {
    clearTimeout(state.editorRecalcTimer);
    state.editorRecalcTimer = null;
  }
  if (state.referenceCeg !== state.ceg) {
    state.idRefPct = idReferenciaPadraoPct(usina.id_referencia);
    state.periodosReferencia = [];
    state.referenceCeg = state.ceg;
  }
  state.edicoesManuais = {};
  state.oficialExclusoes = [];
  state.latestMerged = null;
  state.editorViolations = [];
  document.querySelector('#sim-id-ref').value = state.idRefPct;
  updateIdRefPresetChips();
  updateHeaderSubtitle();
  const ugs = getSelectedUgs();

  const ugSel = document.querySelector('#ev-ug');
  ugSel.replaceChildren(
    ...ugs.map((g) => new Option(`UG${String(g.ug).padStart(2, '0')} (${fmtNum(g.potencia_mw, 1)} MW)`, String(g.ug))),
    new Option('Todas as UGs da UHE', 'ALL')
  );
  populateEditMonthSelect();
  if (!skipRecalculate) recalculateAndRender();
}

function updateEventPreview() {
  const previewEl = document.querySelector('#ev-preview');
  try {
    const ev = readEventForm();
    const r = ratearManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    previewEl.textContent = `${r.duracao_dias} dia(s) · Bruto: ${fmtHours(r.horas_brutas)} h · Expurgo: ${fmtHours(r.expurgo_horas)} h (${r.destino_ons}) · Impacto ${r.campo_impacto}: ${fmtHours(r.indisponibilidade_horas)} h · Meses: ${r.meses.map((m) => m.mes).join(', ')}`;
  } catch (err) {
    previewEl.textContent = err.message;
  }
}

function updateEventDuration() {
  const hoursInput = document.querySelector('#ev-horas-brutas');
  try {
    const event = { ...readEventForm(), horas_brutas: undefined };
    hoursInput.value = String(resumirManutencaoSimulada(event).horas_brutas);
  } catch {
    // Invalid or incomplete dates must not retain hours from the previous range.
    hoursInput.value = '';
  }
  updateEventPreview();
}

function openEventModal(existingEv = null) {
  state.editingEventUid = existingEv ? existingEv._uid : null;
  document.querySelector('#modal-event-title').textContent = existingEv
    ? 'Editar Manutenção ou Estresse Simulado'
    : 'Adicionar Manutenção ou Estresse';
  document.querySelector('#btn-submit-event').textContent = existingEv
    ? 'Salvar Alterações'
    : 'Adicionar ao Cenário';

  const nextMonth = moverMes(state.dados.mes_base, 1);
  document.querySelector('#ev-ug').value = existingEv ? String(existingEv.ug) : (getSelectedUgs()[0] ? String(getSelectedUgs()[0].ug) : 'ALL');
  document.querySelector('#ev-campo').value = existingEv?.campo_impacto || 'HDP';
  document.querySelector('#ev-inicio').value = existingEv?.data_inicio || `${nextMonth}-01`;
  document.querySelector('#ev-fim').value = existingEv?.data_fim || `${nextMonth}-10`;
  document.querySelector('#ev-classificacao').value = existingEv?.classificacao || 'GUM';
  document.querySelector('#ev-horas-brutas').value = existingEv?.horas_brutas != null ? String(existingEv.horas_brutas) : '';
  document.querySelector('#ev-expurgo').value = existingEv ? String(existingEv.expurgo_horas >= 99999 ? 0 : (existingEv.expurgo_horas || 0)) : '0';
  document.querySelector('#ev-retorno').checked = Boolean(existingEv?.retorno_diario);
  document.querySelector('#ev-descricao').value = existingEv?.descricao || '';
  if (!existingEv) {
    updateEventDuration();
  } else {
    updateEventPreview();
  }
  document.querySelector('#modal-sim-event').showModal();
}

function readEventForm() {
  const cls = document.querySelector('#ev-classificacao').value || 'GUM';
  const clsInfo = getClassificacaoByCode(cls);
  const expVal = Number(document.querySelector('#ev-expurgo').value) || 0;
  const retorno = document.querySelector('#ev-retorno').checked;
  const brutoRaw = document.querySelector('#ev-horas-brutas').value;
  return {
    _uid: state.editingEventUid || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    cod_ceg: state.ceg,
    ug: document.querySelector('#ev-ug').value,
    campo_impacto: document.querySelector('#ev-campo').value,
    data_inicio: document.querySelector('#ev-inicio').value,
    data_fim: document.querySelector('#ev-fim').value,
    classificacao: cls,
    retorno_diario: retorno,
    horas_brutas: brutoRaw === '' ? undefined : Number(brutoRaw),
    expurgada: expVal > 0 || Boolean(clsInfo?.expurgo_integral),
    expurgo_horas: clsInfo?.expurgo_integral && expVal === 0 ? 999999 : expVal,
    destino_expurgo: clsInfo?.destino_expurgo || 'HRD',
    descricao: document.querySelector('#ev-descricao').value.trim()
  };
}

function createBulkUid() {
  return `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function getMaintenanceTypeOptions(codCeg = null) {
  const map = new Map();
  for (const t of (state.dados?.tipos_manutencao || [])) {
    const code = String(t.code || '').trim().toUpperCase();
    if (code && !map.has(code)) {
      map.set(code, t.name && t.name !== code ? `${code} — ${t.name}` : code);
    }
  }
  const sourceEvents = codCeg
    ? (getDataIndex().planEventsByCeg.get(codCeg) || [])
    : (state.dados?.manutencoes_eventos || []);
  for (const ev of sourceEvents) {
    const code = String(ev.tipo_manut || '').trim().toUpperCase();
    if (code && !map.has(code)) {
      map.set(code, code);
    }
  }
  return [...map.entries()]
    .map(([code, label]) => ({ code, label }))
    .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR'));
}

function createDefaultBulkRow(codCeg, baseRow = null) {
  if (baseRow) {
    return {
      ...baseRow,
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false
    };
  }
  const ugs = getUgsForPlant(codCeg);
  const nextMonth = moverMes(state.dados.mes_base, 1);
  const inicio = bulkState.dataInicioFiltro || bulkState.dataFimFiltro || `${nextMonth}-01`;
  const fim = bulkState.dataFimFiltro || (bulkState.dataInicioFiltro ? inicio : `${nextMonth}-10`);
  return {
    _uid: createBulkUid(),
    _isDefaultPlaceholder: false,
    ug: bulkState.ugFiltro || (ugs[0] ? String(ugs[0].ug) : 'ALL'),
    tipo_codigo: bulkState.tipoFiltro || '',
    campo_impacto: 'HDP',
    data_inicio: inicio,
    data_fim: fim,
    classificacao: 'GUM',
    horas_brutas: '',
    expurgo_horas: 0,
    retorno_diario: false,
    descricao: ''
  };
}

function eventToBulkRow(ev) {
  return {
    _uid: ev._uid || createBulkUid(),
    _isDefaultPlaceholder: false,
    ug: ev.ug != null ? String(ev.ug) : 'ALL',
    tipo_codigo: String(ev.tipo_codigo || ev.tipo_manut || '').trim().toUpperCase(),
    campo_impacto: ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(ev.campo_impacto) ? ev.campo_impacto : 'HDP',
    data_inicio: String(ev.data_inicio || '').slice(0, 10),
    data_fim: String(ev.data_fim || '').slice(0, 10),
    classificacao: ev.classificacao || 'GUM',
    horas_brutas: ev.horas_brutas != null && ev.horas_brutas !== '' ? String(ev.horas_brutas) : '',
    expurgo_horas: ev.expurgo_horas >= 99999 ? 0 : (Number(ev.expurgo_horas) || 0),
    destino_expurgo: (ev.destino_expurgo === 'HDCE' || ev.destino_expurgo === 'HRD') ? ev.destino_expurgo : '',
    retorno_diario: Boolean(ev.retorno_diario),
    descricao: ev.descricao || ''
  };
}

function bulkRowToEvent(row, codCeg) {
  const cls = row.classificacao || 'GUM';
  const clsInfo = getClassificacaoByCode(cls);
  const expVal = Math.max(0, Number(row.expurgo_horas) || 0);
  const brutoRaw = row.horas_brutas === '' || row.horas_brutas === null || row.horas_brutas === undefined
    ? undefined
    : Number(row.horas_brutas);
  return {
    _uid: row._uid || createBulkUid(),
    cod_ceg: codCeg,
    ug: String(row.ug || 'ALL'),
    tipo_codigo: String(row.tipo_codigo || '').trim().toUpperCase(),
    campo_impacto: ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(row.campo_impacto) ? row.campo_impacto : 'HDP',
    data_inicio: String(row.data_inicio || '').slice(0, 10),
    data_fim: String(row.data_fim || '').slice(0, 10),
    classificacao: cls,
    retorno_diario: Boolean(row.retorno_diario),
    horas_brutas: brutoRaw,
    expurgada: expVal > 0 || Boolean(clsInfo?.expurgo_integral),
    expurgo_horas: clsInfo?.expurgo_integral && expVal === 0 ? 999999 : expVal,
    destino_expurgo: (row.destino_expurgo === 'HDCE' || row.destino_expurgo === 'HRD')
      ? row.destino_expurgo
      : (clsInfo?.destino_expurgo || 'HRD'),
    descricao: String(row.descricao || '').trim()
  };
}

function getBulkRows(codCeg = bulkState.ceg) {
  if (!codCeg) return [];
  if (!bulkState.draftsByCeg.has(codCeg)) {
    const existing = state.eventosSimulados
      .filter((ev) => (ev.cod_ceg ? ev.cod_ceg === codCeg : codCeg === state.ceg))
      .map(eventToBulkRow);
    if (existing.length) {
      bulkState.draftsByCeg.set(codCeg, existing);
    } else {
      const placeholder = createDefaultBulkRow(codCeg);
      placeholder._isDefaultPlaceholder = true;
      bulkState.draftsByCeg.set(codCeg, [placeholder]);
    }
  }
  return bulkState.draftsByCeg.get(codCeg);
}

function setBulkFeedback(text = '', type = '') {
  const el = document.querySelector('#bulk-feedback');
  if (!el) return;
  el.textContent = text;
  el.className = `sim-feedback${type ? ` is-${type}` : ''}`;
}

function getOfficialPlanEventsForPlant(codCeg, tipoFiltro = bulkState.tipoFiltro) {
  if (!codCeg || !state.dados) return [];
  const mesMin = moverMes(state.dados.mes_base, 1);
  const mesMax = moverMes(state.dados.mes_base, state.horizonte);
  const minDate = `${mesMin}-01`;
  const maxDate = `${mesMax}-31`;
  const tipoNorm = String(tipoFiltro || '').trim().toUpperCase();
  const plantEvents = getDataIndex().planEventsByCeg.get(codCeg) || [];
  return plantEvents.filter((ev) => (
    ev.ativa_no_plano !== false
    && ev.numero_ug != null
    && ev.data_inicio
    && ev.data_fim
    && ev.data_fim >= minDate
    && ev.data_inicio <= maxDate
    && (!tipoNorm || String(ev.tipo_manut || '').trim().toUpperCase() === tipoNorm)
  ));
}

function populateBulkTypeFilter(codCeg) {
  const sel = document.querySelector('#bulk-tipo-filtro');
  if (!sel) return;
  const opts = getMaintenanceTypeOptions(codCeg);
  sel.replaceChildren(
    new Option('Todos os tipos', ''),
    ...opts.map((t) => new Option(t.label, t.code))
  );
  if (bulkState.tipoFiltro && !opts.some((t) => t.code === bulkState.tipoFiltro)) {
    bulkState.tipoFiltro = '';
  }
  sel.value = bulkState.tipoFiltro;
}

function populateBulkUgFilter(codCeg) {
  const sel = document.querySelector('#bulk-ug-filtro');
  const ugs = getUgsForPlant(codCeg);
  sel.replaceChildren(
    new Option('Todas as UGs', ''),
    ...ugs.map((g) => new Option(`UG${String(g.ug).padStart(2, '0')} (${fmtNum(g.potencia_mw, 1)} MW)`, String(g.ug)))
  );
  if (!ugs.some((g) => String(g.ug) === bulkState.ugFiltro)) bulkState.ugFiltro = '';
  sel.value = bulkState.ugFiltro;
}

function resetBulkFilters() {
  clearTimeout(bulkSearchTimer);
  bulkSearchTimer = null;
  bulkState.tipoFiltro = '';
  bulkState.ugFiltro = '';
  bulkState.dataInicioFiltro = '';
  bulkState.dataFimFiltro = '';
  bulkState.searchFiltro = '';
  ['#bulk-tipo-filtro', '#bulk-ug-filtro', '#bulk-inicio-filtro', '#bulk-fim-filtro', '#bulk-search-filtro'].forEach((selector) => {
    const el = document.querySelector(selector);
    if (el) el.value = '';
  });
  document.querySelector('#bulk-inicio-filtro').max = '';
  document.querySelector('#bulk-fim-filtro').min = '';
}

function getBulkRowSearchLookups(codCeg) {
  const ugLabels = new Map();
  for (const g of getUgsForPlant(codCeg)) {
    const code = String(g.ug);
    ugLabels.set(code, `UG${code.padStart(2, '0')} (${fmtNum(g.potencia_mw, 1)} MW)`);
  }
  ugLabels.set('ALL', 'Todas as UGs');

  const tipoLabels = new Map();
  for (const t of getMaintenanceTypeOptions(codCeg)) {
    tipoLabels.set(t.code, t.label);
  }

  const clsLabels = new Map();
  for (const c of (state.dados?.classificacoes_ons || [])) {
    if (c) clsLabels.set(c.codigo, `${c.codigo} — ${c.nome}`);
  }
  return { ugLabels, tipoLabels, clsLabels };
}

function getBulkRowSearchHaystack(row, realIndex, codCeg, lookups) {
  const sig = `${codCeg}|${realIndex}|${state.aplicarExpurgos ? 1 : 0}|${row.ug ?? ''}|${row.tipo_codigo || ''}|${row.campo_impacto || ''}|${row.data_inicio || ''}|${row.data_fim || ''}|${row.classificacao || ''}|${row.horas_brutas ?? ''}|${row.expurgo_horas ?? 0}|${row.destino_expurgo || ''}|${row.retorno_diario ? 1 : 0}|${row.descricao || ''}`;
  const cached = bulkSearchCache.get(row);
  if (cached && cached.sig === sig) return cached.hay;

  const res = evaluateBulkRow(row, codCeg);
  const hasBrutas = row.horas_brutas !== '' && row.horas_brutas !== null && row.horas_brutas !== undefined;
  const tipoCode = String(row.tipo_codigo || '').trim().toUpperCase();
  const campo = row.campo_impacto || 'HDP';
  const cls = row.classificacao || 'GUM';
  const ugVal = String(row.ug ?? 'ALL');

  const hay = buildBulkRowSearchText(row, {
    rowNumber: realIndex + 1,
    ugLabel: lookups.ugLabels.get(ugVal) || (ugVal === 'ALL' ? 'Todas as UGs' : `UG${ugVal.padStart(2, '0')}`),
    tipoLabel: lookups.tipoLabels.get(tipoCode) || tipoCode,
    campoLabel: BULK_CAMPO_LABELS.get(campo) || campo,
    dataInicioDisplay: row.data_inicio ? fmtDia(row.data_inicio) : '—',
    dataFimDisplay: row.data_fim ? fmtDia(row.data_fim) : '—',
    classificacaoLabel: lookups.clsLabels.get(cls) || cls,
    horasBrutasDisplay: hasBrutas ? fmtHours(row.horas_brutas) : 'Auto',
    expurgoDisplay: fmtHours(row.expurgo_horas ?? 0),
    liquidoDisplay: res.ok ? `${fmtHours(res.preview.indisponibilidade_horas)} h` : 'Erro',
    liquidoRaw: res.ok ? res.preview.indisponibilidade_horas : '',
    liquidoError: res.ok ? '' : (res.error || '')
  });
  bulkSearchCache.set(row, { sig, hay });
  return hay;
}

function getVisibleBulkRows(codCeg = bulkState.ceg) {
  const all = getBulkRows(codCeg);
  const tipoNorm = String(bulkState.tipoFiltro || '').trim().toUpperCase();
  const searchQuery = normalizeBulkSearchText(bulkState.searchFiltro);
  const searchTerms = searchQuery ? searchQuery.split(/\s+/) : null;
  const lookups = searchTerms ? getBulkRowSearchLookups(codCeg) : null;
  const result = [];
  for (let i = 0; i < all.length; i += 1) {
    const r = all[i];
    if (r._isDefaultPlaceholder) {
      result.push(r);
      continue;
    }
    const matchesFilters = (!tipoNorm || String(r.tipo_codigo || '').trim().toUpperCase() === tipoNorm)
      && (!bulkState.ugFiltro || String(r.ug) === bulkState.ugFiltro || r.ug === 'ALL')
      && (!bulkState.dataInicioFiltro || r.data_fim >= bulkState.dataInicioFiltro)
      && (!bulkState.dataFimFiltro || r.data_inicio <= bulkState.dataFimFiltro);
    if (!matchesFilters) continue;
    if (searchTerms) {
      const hay = getBulkRowSearchHaystack(r, i, codCeg, lookups);
      if (!matchesBulkSearch(hay, searchTerms)) continue;
    }
    result.push(r);
  }
  return result;
}

function renderBulkPlantMeta(codCeg) {
  const metaEl = document.querySelector('#bulk-plant-meta');
  const usina = getUsinaByCeg(codCeg);
  if (!usina || !metaEl) return;
  const ugs = getUgsForPlant(codCeg);
  const potTotal = ugs.reduce((s, g) => s + (Number(g.potencia_mw) || 0), 0);
  const planEvents = getOfficialPlanEventsForPlant(codCeg);
  const pills = [
    usina.polo ? `Polo: ${usina.polo}` : null,
    `${ugs.length} UGs (${fmtNum(potTotal, 1)} MW)`,
    `ID Ref: ${fmtPct(usina.id_referencia, 2)}`,
    `Plano no horizonte: ${planEvents.length} evento(s)`
  ].filter(Boolean);
  metaEl.replaceChildren(...pills.map((txt) => {
    const sp = document.createElement('span');
    sp.className = 'sim-pill';
    sp.textContent = txt;
    return sp;
  }));

  const importBtn = document.querySelector('#btn-bulk-import-plan');
  if (importBtn) {
    importBtn.disabled = planEvents.length === 0;
    importBtn.textContent = planEvents.length > 0
      ? `Carregar Plano da Usina (${planEvents.length})`
      : 'Carregar Plano da Usina (0)';
  }

  const canSavePlant = state.canSaveScenario && (!usina.plantId || canAccess('ENGENHARIA', 'SALVAR_CENARIO', usina.plantId, 'SIMULADOR_FID'));
  const saveBtn = document.querySelector('#btn-bulk-apply-save');
  if (saveBtn) saveBtn.hidden = !canSavePlant;
}

const bulkEvalCache = new WeakMap();

function getBulkRowEvalSig(row, codCeg) {
  return `${codCeg}|${state.aplicarExpurgos ? 1 : 0}|${row.data_inicio}|${row.data_fim}|${row.campo_impacto}|${row.classificacao}|${row.horas_brutas ?? ''}|${row.expurgo_horas ?? 0}|${row.destino_expurgo || ''}|${row.retorno_diario ? 1 : 0}`;
}

function evaluateBulkRow(row, codCeg, { includeEvent = false } = {}) {
  const sig = getBulkRowEvalSig(row, codCeg);
  const cached = bulkEvalCache.get(row);
  if (cached && cached.sig === sig) {
    if (!includeEvent || !cached.res.ok) return cached.res;
    return { ok: true, ev: bulkRowToEvent(row, codCeg), preview: cached.res.preview };
  }
  try {
    const ev = bulkRowToEvent(row, codCeg);
    const preview = resumirManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    const res = { ok: true, preview };
    bulkEvalCache.set(row, { sig, res });
    return includeEvent ? { ok: true, ev, preview } : res;
  } catch (err) {
    const res = { ok: false, error: err.message || 'Linha inválida.' };
    bulkEvalCache.set(row, { sig, res });
    return res;
  }
}

function updateBulkSummary(visibleRowsOverride = null) {
  const visibleRows = visibleRowsOverride || getVisibleBulkRows(bulkState.ceg);
  const allRows = getBulkRows(bulkState.ceg);
  let validCount = 0;
  let invalidCount = 0;
  let totalBruto = 0;
  let totalExp = 0;
  let totalNet = 0;
  let activeVisibleCount = 0;
  for (let i = 0; i < visibleRows.length; i += 1) {
    const row = visibleRows[i];
    if (row._isDefaultPlaceholder) continue;
    activeVisibleCount += 1;
    const res = evaluateBulkRow(row, bulkState.ceg);
    if (res.ok) {
      validCount += 1;
      totalBruto += res.preview.horas_brutas;
      totalExp += res.preview.expurgo_horas;
      totalNet += res.preview.indisponibilidade_horas;
    } else {
      invalidCount += 1;
    }
  }
  let allActiveCount = 0;
  for (let i = 0; i < allRows.length; i += 1) {
    if (!allRows[i]._isDefaultPlaceholder) allActiveCount += 1;
  }
  const hiddenByFilter = allActiveCount - activeVisibleCount;
  const extraPlants = [...bulkState.touchedCegs].filter((c) => c !== bulkState.ceg).length;
  const parts = [
    `${validCount} linha(s) pronta(s)`,
    hiddenByFilter > 0 ? `${hiddenByFilter} oculta(s) pelo filtro` : null,
    invalidCount ? `${invalidCount} com erro` : null,
    `Bruto: ${fmtHours(totalBruto)} h`,
    `Expurgo: ${fmtHours(totalExp)} h`,
    `Líquido: ${fmtHours(totalNet)} h`,
    extraPlants ? `+${extraPlants} outra(s) usina(s) editada(s)` : null
  ].filter(Boolean);
  const summaryEl = document.querySelector('#bulk-summary');
  if (summaryEl) summaryEl.textContent = parts.join(' · ');
}

function updateBulkRowImpactCell(tr, row, codCeg) {
  const cell = tr.querySelector('.bulk-impact-cell');
  if (!cell) return;
  const res = evaluateBulkRow(row, codCeg);
  if (res.ok) {
    tr.classList.remove('is-invalid');
    cell.textContent = `${fmtHours(res.preview.indisponibilidade_horas)} h`;
    cell.title = `${res.preview.duracao_dias} dia(s) · Bruto: ${fmtHours(res.preview.horas_brutas)} h · Expurgo: ${fmtHours(res.preview.expurgo_horas)} h (${res.preview.destino_ons})`;
  } else {
    tr.classList.add('is-invalid');
    cell.textContent = 'Erro';
    cell.title = res.error;
  }
}

const BULK_CAMPO_OPTIONS = [
  ['HDP', 'HDP — Prog.'],
  ['HDF', 'HDF — Forçada'],
  ['HEDP', 'HEDP — Restr. P'],
  ['HEDF', 'HEDF — Restr. F']
];
const BULK_CAMPO_LABELS = new Map(BULK_CAMPO_OPTIONS);

let bulkSpreadsheet = null;
let bulkRenderContext = {
  codCeg: null,
  allRows: [],
  rowIndexMap: new Map(),
  ugLabels: new Map(),
  clsLabels: new Map(),
  templates: {}
};

function buildBulkSelectTemplate(className, options) {
  const sel = document.createElement('select');
  sel.className = className;
  for (let i = 0; i < options.length; i += 1) {
    sel.append(new Option(options[i][1], options[i][0]));
  }
  return sel;
}

function formatBulkCellVisual(colKey, row) {
  switch (colKey) {
    case 'ug': {
      const val = String(row.ug ?? 'ALL');
      return { text: bulkRenderContext.ugLabels.get(val) || (val === 'ALL' ? 'Todas as UGs' : `UG${val.padStart(2, '0')}`), cls: '' };
    }
    case 'tipo_codigo': {
      const val = String(row.tipo_codigo || '').trim().toUpperCase();
      return { text: val || '—', cls: val ? '' : 'is-placeholder' };
    }
    case 'campo_impacto': {
      const val = row.campo_impacto || 'HDP';
      return { text: BULK_CAMPO_LABELS.get(val) || val, cls: '' };
    }
    case 'data_inicio':
      return { text: row.data_inicio ? fmtDia(row.data_inicio) : '—', cls: row.data_inicio ? '' : 'is-placeholder' };
    case 'data_fim':
      return { text: row.data_fim ? fmtDia(row.data_fim) : '—', cls: row.data_fim ? '' : 'is-placeholder' };
    case 'classificacao': {
      const val = row.classificacao || 'GUM';
      return { text: bulkRenderContext.clsLabels.get(val) || val, cls: '' };
    }
    case 'horas_brutas': {
      const hasVal = row.horas_brutas !== '' && row.horas_brutas !== null && row.horas_brutas !== undefined;
      return { text: hasVal ? fmtHours(row.horas_brutas) : 'Auto', cls: hasVal ? 'is-num' : 'is-num is-placeholder' };
    }
    case 'expurgo_horas':
      return { text: fmtHours(row.expurgo_horas ?? 0), cls: 'is-num' };
    case 'retorno_diario':
      return { text: row.retorno_diario ? 'Sim' : 'Não', cls: row.retorno_diario ? 'is-check is-checked' : 'is-check' };
    case 'descricao': {
      const val = String(row.descricao || '');
      return { text: val || 'Opcional', cls: val ? '' : 'is-placeholder' };
    }
    default:
      return { text: String(row[colKey] ?? ''), cls: '' };
  }
}

function updateBulkCellDisplay(cell, col, row) {
  let span = cell.firstElementChild;
  if (!span || span.tagName !== 'SPAN' || !span.classList.contains('bulk-cell-text')) {
    span = document.createElement('span');
    cell.replaceChildren(span);
  }
  const { text, cls } = formatBulkCellVisual(col.key, row);
  span.className = cls ? `bulk-cell-text ${cls}` : 'bulk-cell-text';
  span.textContent = text;
  if (col.key === 'descricao' || col.key === 'classificacao' || col.key === 'ug') {
    span.title = text;
  }
}

function createBulkCellEditor(col, row) {
  const codCeg = bulkRenderContext.codCeg;
  const idx = (bulkRenderContext.rowIndexMap.get(row) ?? 0) + 1;
  const { templates } = bulkRenderContext;

  if (col.key === 'ug' || col.key === 'tipo_codigo' || col.key === 'campo_impacto' || col.key === 'classificacao') {
    const sel = templates[col.key].cloneNode(true);
    const val = col.key === 'tipo_codigo'
      ? String(row.tipo_codigo || '').trim().toUpperCase()
      : String(row[col.key] ?? '');
    if (val && !Array.from(sel.options).some((o) => o.value === val)) {
      sel.add(new Option(val, val));
    }
    sel.value = val;
    sel.setAttribute('aria-label', `${col.label} linha ${idx}`);
    sel.addEventListener('change', () => {
      row[col.key] = sel.value;
      if (col.key === 'classificacao') row.destino_expurgo = '';
    });
    return sel;
  }

  const input = document.createElement('input');
  input.setAttribute('aria-label', `${col.label} linha ${idx}`);
  if (col.key === 'data_inicio' || col.key === 'data_fim') {
    input.type = 'date';
    input.className = 'bulk-date';
    input.value = row[col.key] || '';
    input.addEventListener('change', () => {
      row[col.key] = input.value;
      if (col.key === 'data_inicio' && row.data_fim && row.data_inicio && row.data_fim < row.data_inicio) {
        row.data_fim = row.data_inicio;
      }
    });
  } else if (col.key === 'horas_brutas') {
    input.type = 'number';
    input.step = '0.000001';
    input.min = '0';
    input.placeholder = 'Auto';
    input.className = 'bulk-num';
    input.value = row.horas_brutas ?? '';
    const apply = () => { row.horas_brutas = input.value; };
    input.addEventListener('input', apply);
    input.addEventListener('change', apply);
  } else if (col.key === 'expurgo_horas') {
    input.type = 'number';
    input.step = '0.000001';
    input.min = '0';
    input.className = 'bulk-num';
    input.value = String(row.expurgo_horas ?? 0);
    const apply = () => { row.expurgo_horas = input.value === '' ? 0 : Number(input.value); };
    input.addEventListener('input', apply);
    input.addEventListener('change', apply);
  } else {
    input.type = 'text';
    input.maxLength = 200;
    input.placeholder = 'Opcional';
    input.className = 'bulk-desc';
    input.value = row.descricao || '';
    const apply = () => {
      row.descricao = input.value;
      row._isDefaultPlaceholder = false;
      bulkState.touchedCegs.add(codCeg);
    };
    input.addEventListener('input', apply);
    input.addEventListener('change', apply);
  }
  return input;
}

function renderBulkRowElement(row, visibleIdx, columns) {
  const codCeg = bulkRenderContext.codCeg;
  const realIndex = bulkRenderContext.rowIndexMap.get(row) ?? visibleIdx;
  const tr = document.createElement('tr');

  const tdIdx = document.createElement('td');
  tdIdx.textContent = String(realIndex + 1);
  tr.append(tdIdx);

  for (let c = 0; c < columns.length; c += 1) {
    const col = columns[c];
    const td = document.createElement('td');
    if (col.key === 'retorno_diario') td.className = 'bulk-ret-cell';
    updateBulkCellDisplay(td, col, row);
    tr.append(td);
  }

  const tdImpact = document.createElement('td');
  tdImpact.className = 'bulk-impact-cell';
  tr.append(tdImpact);
  updateBulkRowImpactCell(tr, row, codCeg);

  const tdAct = document.createElement('td');
  const actWrap = document.createElement('div');
  actWrap.className = 'sim-bulk-row-actions';

  const dupBtn = document.createElement('button');
  dupBtn.type = 'button';
  dupBtn.className = 'sim-btn-mini';
  dupBtn.dataset.bulkAction = 'dup';
  dupBtn.dataset.rowIndex = String(visibleIdx);
  dupBtn.textContent = 'Duplicar';
  dupBtn.title = 'Duplicar esta linha logo abaixo';

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'sim-btn-mini sim-btn-danger';
  delBtn.dataset.bulkAction = 'del';
  delBtn.dataset.rowIndex = String(visibleIdx);
  delBtn.textContent = '✕';
  delBtn.title = 'Remover linha';

  actWrap.append(dupBtn, delBtn);
  tdAct.append(actWrap);
  tr.append(tdAct);
  return tr;
}

function diffIsoInclusiveDays(startIso, endIso) {
  const s = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(startIso || '').slice(0, 10));
  const e = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(endIso || '').slice(0, 10));
  if (!s || !e) return null;
  const sDt = new Date(Date.UTC(Number(s[1]), Number(s[2]) - 1, Number(s[3])));
  const eDt = new Date(Date.UTC(Number(e[1]), Number(e[2]) - 1, Number(e[3])));
  if (
    sDt.getUTCFullYear() !== Number(s[1]) || sDt.getUTCMonth() + 1 !== Number(s[2]) || sDt.getUTCDate() !== Number(s[3])
    || eDt.getUTCFullYear() !== Number(e[1]) || eDt.getUTCMonth() + 1 !== Number(e[2]) || eDt.getUTCDate() !== Number(e[3])
    || eDt < sDt
  ) {
    return null;
  }
  return Math.round((eDt.getTime() - sDt.getTime()) / 86400000) + 1;
}

function prepareBulkDateChanges(changes, editedKeys) {
  // Explicit hours pasted with the dates take precedence over automatic duration.
  if (editedKeys.has('horas_brutas')) return changes;
  const dateChanges = changes.filter(
    (change) => change.key === 'data_inicio' || change.key === 'data_fim' || change.key === 'retorno_diario'
  );
  const dateRows = new Set(dateChanges.map((change) => change.row));
  const drafts = new Map([...dateRows].map((row) => [row, { ...row }]));
  const origBounds = new Map([...dateRows].map((row) => [row, { data_inicio: row.data_inicio, data_fim: row.data_fim }]));
  const retornoChangedRows = new Set();

  for (const change of dateChanges) {
    const draft = drafts.get(change.row);
    if (draft) draft[change.key] = change.after;
    const orig = origBounds.get(change.row);
    if (orig && (change.key === 'data_inicio' || change.key === 'data_fim')) {
      orig[change.key] = change.before;
    }
    if (change.key === 'retorno_diario') {
      retornoChangedRows.add(change.row);
    }
  }

  const result = [...changes];
  for (const [row, draft] of drafts) {
    const orig = origBounds.get(row);
    const origDur = diffIsoInclusiveDays(orig?.data_inicio, orig?.data_fim);
    const nextDur = diffIsoInclusiveDays(draft.data_inicio, draft.data_fim);
    const rawExisting = row.horas_brutas;
    const hasExplicitNum = rawExisting !== '' && rawExisting !== null && rawExisting !== undefined;
    const existingNum = hasExplicitNum ? Number(rawExisting) : NaN;
    if (
      !retornoChangedRows.has(row)
      && origDur !== null
      && nextDur !== null
      && origDur === nextDur
      && hasExplicitNum
      && Number.isFinite(existingNum)
      && existingNum >= 0
      && existingNum <= nextDur * 24 + 1e-7
    ) {
      continue;
    }

    let hours = '';
    try {
      hours = resumirManutencaoSimulada({ ...draft, horas_brutas: undefined }).horas_brutas;
    } catch {
      // Incomplete or inverted dates remain invalid without retaining stale hours.
    }
    if (String(row.horas_brutas ?? '') !== String(hours)) {
      result.push({ row, key: 'horas_brutas', before: row.horas_brutas, after: hours });
    }
  }
  return result;
}

function ensureBulkSpreadsheet() {
  if (!bulkSpreadsheet) {
    bulkSpreadsheet = new BulkSpreadsheet(document.querySelector('#bulk-events-table'), {
      renderRow: renderBulkRowElement,
      createCellEditor: createBulkCellEditor,
      updateCellDisplay: updateBulkCellDisplay,
      prepareChanges: prepareBulkDateChanges,
      rowHeight: 42,
      virtualThreshold: 80,
      overscan: 12,
      onCommit: (changedRows) => {
        bulkState.touchedCegs.add(bulkState.ceg);
        for (const [r, tr] of bulkSpreadsheet.renderedRows.entries()) {
          const row = bulkSpreadsheet.rows[r];
          if (!row) continue;
          if (changedRows && !changedRows.has(row)) continue;
          updateBulkRowImpactCell(tr, row, bulkState.ceg);
        }
        updateBulkSummary(bulkSpreadsheet.rows);
        setBulkFeedback('');
      },
      onError: (message) => setBulkFeedback(message + ' Nenhuma célula do bloco foi alterada.', 'error')
    });
  }
  return bulkSpreadsheet;
}

function renderBulkTable({ preserveScroll = false } = {}) {
  const tbody = document.querySelector('#bulk-events-body');
  if (!tbody || !bulkState.ceg) return;
  const codCeg = bulkState.ceg;
  const allRows = getBulkRows(codCeg);
  const rows = getVisibleBulkRows(codCeg);
  const ugs = getUgsForPlant(codCeg);
  const typeOpts = getMaintenanceTypeOptions(codCeg);
  const classificacoes = getDataIndex().clsUhe;

  const grid = ensureBulkSpreadsheet();

  if (!rows.length) {
    grid.setRows([], []);
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 13;
    td.textContent = bulkState.tipoFiltro || bulkState.ugFiltro || bulkState.dataInicioFiltro || bulkState.dataFimFiltro || bulkState.searchFiltro.trim()
      ? 'Nenhuma linha encontrada para os filtros selecionados. Ajuste os filtros ou clique em "Limpar filtros".'
      : 'Tabela vazia para esta usina. Clique em "+ Adicionar Linha", "Carregar Plano da Usina", "Importar Excel" ou "Colar do Excel / CSV".';
    tr.append(td);
    tbody.replaceChildren(tr);
    updateBulkSummary(rows);
    return;
  }

  const rowIndexMap = new Map();
  for (let i = 0; i < allRows.length; i += 1) {
    rowIndexMap.set(allRows[i], i);
  }

  const validUgValues = new Set();
  const ugLabels = new Map();
  const ugOptPairs = [];
  for (let i = 0; i < ugs.length; i += 1) {
    const g = ugs[i];
    const code = String(g.ug);
    const label = `UG${code.padStart(2, '0')} (${fmtNum(g.potencia_mw, 1)} MW)`;
    validUgValues.add(code);
    ugLabels.set(code, label);
    ugOptPairs.push([code, label]);
  }
  validUgValues.add('ALL');
  ugLabels.set('ALL', 'Todas as UGs');
  ugOptPairs.push(['ALL', 'Todas as UGs']);
  const defaultUg = ugs[0] ? String(ugs[0].ug) : 'ALL';

  const validClsSet = new Set();
  const clsLabels = new Map();
  const clsOptPairs = [];
  for (let i = 0; i < classificacoes.length; i += 1) {
    const c = classificacoes[i];
    const label = `${c.codigo} — ${c.nome}`;
    validClsSet.add(c.codigo);
    clsLabels.set(c.codigo, label);
    clsOptPairs.push([c.codigo, label]);
  }

  const types = typeOpts.slice();
  const seenTypes = new Set(types.map((t) => t.code));
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!validUgValues.has(String(row.ug))) row.ug = defaultUg;
    if (!validClsSet.has(row.classificacao)) row.classificacao = 'GUM';
    const rowTipo = String(row.tipo_codigo || '').trim().toUpperCase();
    if (rowTipo && !seenTypes.has(rowTipo)) {
      seenTypes.add(rowTipo);
      types.push({ code: rowTipo, label: rowTipo });
    }
  }

  const tipoOptPairs = [['', '—'], ...types.map((t) => [t.code, t.code])];

  bulkRenderContext = {
    codCeg,
    allRows,
    rowIndexMap,
    ugLabels,
    clsLabels,
    templates: {
      ug: buildBulkSelectTemplate('bulk-ug', ugOptPairs),
      tipo_codigo: buildBulkSelectTemplate('bulk-tipo', tipoOptPairs),
      campo_impacto: buildBulkSelectTemplate('bulk-campo', BULK_CAMPO_OPTIONS),
      classificacao: buildBulkSelectTemplate('bulk-cls', clsOptPairs)
    }
  };

  grid.setRows(
    rows,
    createMaintenanceColumns({ ugs, types, classifications: classificacoes }),
    { preserveScroll }
  );
  updateBulkSummary(rows);
}

function loadBulkPlant(codCeg) {
  if (!codCeg) return;
  if (bulkState.ceg !== codCeg) bulkState.ugFiltro = '';
  bulkState.ceg = codCeg;
  const sel = document.querySelector('#bulk-usina');
  if (sel) sel.value = codCeg;
  setBulkFeedback('');
  populateBulkTypeFilter(codCeg);
  populateBulkUgFilter(codCeg);
  renderBulkPlantMeta(codCeg);
  renderBulkTable();
}

function openBulkEventsModal() {
  if (!state.dados?.usinas?.length) return;
  bulkState.draftsByCeg = new Map();
  bulkState.touchedCegs = new Set();
  resetBulkFilters();

  const sel = document.querySelector('#bulk-usina');
  sel.replaceChildren(
    ...state.dados.usinas.map((u) => new Option(`${u.usina} (${u.sigla})`, u.cod_ceg))
  );
  const initialCeg = state.ceg || state.dados.usinas[0].cod_ceg;
  document.querySelector('#bulk-paste-box').hidden = true;
  document.querySelector('#bulk-paste-input').value = '';
  document.querySelector('#bulk-selection-value').value = '';
  loadBulkPlant(initialCeg);
  document.querySelector('#modal-bulk-events').showModal();
}

function parseFlexibleDate(raw) {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const br = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (br) {
    return `${br[3]}-${br[2].padStart(2, '0')}-${br[1].padStart(2, '0')}`;
  }
  return '';
}

function parseFlexibleNumber(raw) {
  const s = String(raw || '').trim().replace(/\s/g, '');
  if (!s) return null;
  const normalized = s.includes(',') && s.includes('.')
    ? s.replace(/\./g, '').replace(',', '.')
    : s.replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

function parsePastedBulkRows(text, codCeg) {
  const ugs = getUgsForPlant(codCeg);
  const validUgSet = new Set(ugs.map((g) => String(g.ug)));
  const validClsSet = new Set((state.dados?.classificacoes_ons || []).filter((c) => c.aplica_uhe).map((c) => c.codigo));
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const imported = [];
  const errors = [];

  lines.forEach((line, idx) => {
    const sep = line.includes('\t') ? '\t' : (line.includes(';') ? ';' : ',');
    const cols = line.split(sep).map((c) => c.trim());
    if (idx === 0 && /^(ug|unidade)/i.test(cols[0]) && /(in[ií]cio|data)/i.test(cols[1] || '')) {
      return;
    }
    const ugRaw = String(cols[0] || '').trim().toUpperCase();
    let ugVal = '';
    if (/^(ALL|TODAS?|TODAS\s+UGS?)$/i.test(ugRaw)) {
      ugVal = 'ALL';
    } else {
      const m = ugRaw.match(/(\d+)/);
      if (m && validUgSet.has(String(Number(m[1])))) {
        ugVal = String(Number(m[1]));
      }
    }
    if (!ugVal) {
      errors.push(`Linha ${idx + 1}: UG "${cols[0] || ''}" não encontrada nesta usina.`);
      return;
    }

    const dIni = parseFlexibleDate(cols[1]);
    const dFim = parseFlexibleDate(cols[2] || cols[1]);
    if (!dIni || !dFim) {
      errors.push(`Linha ${idx + 1}: datas inválidas ("${cols[1] || ''}" / "${cols[2] || ''}").`);
      return;
    }

    const campoRaw = String(cols[3] || 'HDP').trim().toUpperCase();
    const campo = ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(campoRaw) ? campoRaw : 'HDP';
    const clsRaw = String(cols[4] || 'GUM').trim().toUpperCase();
    const cls = validClsSet.has(clsRaw) ? clsRaw : 'GUM';
    const brutoNum = parseFlexibleNumber(cols[5]);
    const expNum = parseFlexibleNumber(cols[6]);
    const retRaw = String(cols[7] || '').trim().toLowerCase();
    const retorno = ['sim', 's', 'true', '1', '12h', 'x'].includes(retRaw);
    const descricao = cols.slice(8).join(' ').trim().slice(0, 200);

    imported.push({
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false,
      ug: ugVal,
      campo_impacto: campo,
      data_inicio: dIni,
      data_fim: dFim,
      classificacao: cls,
      horas_brutas: brutoNum != null ? String(brutoNum) : '',
      expurgo_horas: expNum != null && expNum >= 0 ? expNum : 0,
      retorno_diario: retorno,
      descricao
    });
  });

  return { imported, errors };
}

function importPlanIntoBulk() {
  const codCeg = bulkState.ceg;
  if (!codCeg) return;
  const planEvents = getOfficialPlanEventsForPlant(codCeg);
  if (!planEvents.length) {
    setBulkFeedback('Nenhuma manutenção oficial encontrada no horizonte para esta usina.', 'error');
    return;
  }
  const rows = getBulkRows(codCeg);
  if (rows.length === 1 && rows[0]._isDefaultPlaceholder) {
    rows.length = 0;
  }
  const existingKeys = new Set(rows.map((r) => `${r.ug}|${r.data_inicio}|${r.data_fim}|${r.descricao}`));
  let added = 0;
  for (const ev of planEvents) {
    const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
    const row = {
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false,
      ug: String(ev.numero_ug),
      tipo_codigo: tipo,
      campo_impacto: ['HDF', 'HEDP', 'HEDF'].includes(tipo) ? tipo : 'HDP',
      data_inicio: String(ev.data_inicio).slice(0, 10),
      data_fim: String(ev.data_fim).slice(0, 10),
      classificacao: ev.classificador || 'GUM',
      horas_brutas: optionalHours(ev.horas_brutas) != null ? String(ev.horas_brutas) : '',
      expurgo_horas: Number(ev.expurgo_planilha_horas) || 0,
      retorno_diario: Boolean(ev.retorno_diario),
      descricao: (ev.descricao_breve || ev.descricao_completa || '').slice(0, 200)
    };
    const key = `${row.ug}|${row.data_inicio}|${row.data_fim}|${row.descricao}`;
    if (!existingKeys.has(key)) {
      rows.push(row);
      existingKeys.add(key);
      added += 1;
    }
  }
  bulkState.touchedCegs.add(codCeg);
  renderBulkTable();
  setBulkFeedback(
    added > 0
      ? `${added} manutenção(ões) do plano oficial carregada(s) na tabela.`
      : 'Todas as manutenções do plano oficial já estão presentes na tabela.',
    'success'
  );
}

/** Monta e exporta em Excel (.xlsx) a lista completa de manutenções do plano oficial + cenário simulado no horizonte. */
async function exportCombinedMaintenancesExcel() {
  if (!state.dados || !state.ceg) return;
  const usina = getSelectedUsina();
  const base = state.dados.mes_base;
  const mesMin = moverMes(base, 1);
  const mesMax = moverMes(base, state.horizonte);
  const [maxY, maxM] = mesMax.split('-').map(Number);
  const lastDay = new Date(Date.UTC(maxY, maxM, 0)).getUTCDate();
  const horizonStart = `${mesMin}-01`;
  const horizonEnd = `${mesMax}-${String(lastDay).padStart(2, '0')}`;
  const ugsValidos = new Set(getSelectedUgs().map((g) => Number(g.ug)));
  const activeRules = (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg);
  const oficialExclusoesSet = new Set((state.oficialExclusoes || []).map(Number).filter(Number.isInteger));

  const combined = [];

  if (state.incluirPlano) {
    for (const ev of (state.dados.manutencoes_eventos || [])) {
      if (ev.cod_ceg !== state.ceg || ev.ativa_no_plano === false) continue;
      const ugNum = Number(ev.numero_ug);
      if (!ugsValidos.has(ugNum)) continue;

      const evIni = String(ev.data_inicio || '').slice(0, 10);
      const evFim = String(ev.data_fim || evIni).slice(0, 10);
      if (!evIni || evFim < horizonStart || evIni > horizonEnd) continue;

      const tipo = String(ev.tipo_manut || '').trim().toUpperCase();
      const estagio = String(ev.estagio || '').trim().toLowerCase();
      const isTerminal = estagio === 'executado' || estagio === 'cancelado';
      const excludedById = ev.id_evento != null && oficialExclusoesSet.has(Number(ev.id_evento));
      const excluded = excludedById || (MPP_ONLY_TYPES.has(tipo) && !isTerminal && activeRules.some((rule) => {
        if (!Array.isArray(rule.tipos) || !rule.tipos.includes(tipo)) return false;
        if (!Array.isArray(rule.ugs) || !rule.ugs.length || !rule.ugs.includes(ugNum)) return false;
        return evIni <= rule.fim && evFim >= rule.inicio;
      }));
      if (excluded) continue;

      combined.push({
        ug: ugNum,
        tipo_codigo: tipo || 'OUTROS',
        campo_impacto: ['HDF', 'HEDP', 'HEDF'].includes(tipo) ? tipo : 'HDP',
        data_inicio: evIni,
        data_fim: evFim,
        classificacao: ev.classificador || 'GUM',
        horas_brutas: optionalHours(ev.horas_brutas),
        expurgo_horas: state.aplicarExpurgos ? (Number(ev.expurgo_horas) || 0) : 0,
        destino_expurgo: ev.destino_expurgo || '',
        retorno_diario: Boolean(ev.retorno_diario),
        descricao: ev.descricao_completa || ev.descricao_breve || tipo || '',
        origem: 'Plano Oficial'
      });
    }
  }

  for (const ev of (state.eventosSimulados || [])) {
    if (ev.cod_ceg && ev.cod_ceg !== state.ceg) continue;
    const evIni = String(ev.data_inicio || '').slice(0, 10);
    const evFim = String(ev.data_fim || evIni).slice(0, 10);
    if (!evIni || evFim < horizonStart || evIni > horizonEnd) continue;
    let preview = null;
    try {
      preview = ratearManutencaoSimulada(ev, {
        aplicarExpurgos: state.aplicarExpurgos,
        expandirDuracaoFracionaria: true
      });
    } catch {
      continue;
    }
    combined.push({
      ug: ev.ug === 'ALL' ? 'ALL' : Number(ev.ug),
      tipo_codigo: String(ev.tipo_codigo || ev.campo_impacto || 'HDP').trim().toUpperCase(),
      campo_impacto: ev.campo_impacto || 'HDP',
      data_inicio: evIni,
      data_fim: evFim,
      classificacao: ev.classificacao || 'GUM',
      horas_brutas: preview.horas_brutas,
      expurgo_horas: state.aplicarExpurgos ? (preview.expurgo_horas || 0) : 0,
      destino_expurgo: preview.destino_expurgo || ev.destino_expurgo || '',
      retorno_diario: Boolean(ev.retorno_diario),
      descricao: ev.descricao || ev.tipo_codigo || '',
      origem: ev.auto_generated ? 'Simulado (Auto MPP)' : 'Simulado'
    });
  }

  combined.sort((a, b) => {
    const cmpDate = String(a.data_inicio || '').localeCompare(String(b.data_inicio || ''));
    if (cmpDate !== 0) return cmpDate;
    const ugA = a.ug === 'ALL' ? 0 : Number(a.ug) || 0;
    const ugB = b.ug === 'ALL' ? 0 : Number(b.ug) || 0;
    if (ugA !== ugB) return ugA - ugB;
    return String(a.tipo_codigo || '').localeCompare(String(b.tipo_codigo || ''));
  });

  if (!combined.length) {
    showBanner('Nenhuma manutenção encontrada no plano oficial ou no cenário simulado para o horizonte atual.', 'error');
    return;
  }

  const btn = document.querySelector('#btn-export-combined-excel');
  if (btn) btn.disabled = true;
  const scenarioLabel = state.cenarioAtivo?.nome ? ` · Cenário: ${state.cenarioAtivo.nome}` : '';
  const subtitle = `UHE ${usina?.usina || state.ceg} · Horizonte ${fmtMes(mesMin)} a ${fmtMes(mesMax)} (${state.incluirPlano ? 'Plano Oficial + Simulado' : 'Somente Simulado'})${scenarioLabel}`;

  try {
    const response = await fetch('/api/fid-simulator/export-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cod_ceg: state.ceg,
        includeOrigin: true,
        aplicarExpurgos: state.aplicarExpurgos,
        subtitle,
        events: combined
      })
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Falha HTTP ${response.status} ao exportar Excel.`);
    }
    const blob = await response.blob();
    const disp = response.headers.get('Content-Disposition') || '';
    const fnMatch = disp.match(/filename="([^"]+)"/i);
    const filename = fnMatch ? fnMatch[1] : 'Manutencoes_Completas_FID.xlsx';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showBanner(`Planilha "${filename}" exportada com ${combined.length} manutenção(ões) (Plano Oficial + Cenário Simulado).`);
  } catch (err) {
    showBanner(err.message || 'Erro ao exportar tabela completa de manutenções.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function exportBulkExcel() {
  if (!bulkState.ceg) return;
  const rows = getVisibleBulkRows(bulkState.ceg).filter((r) => !r._isDefaultPlaceholder);
  setBulkFeedback('Gerando planilha Excel (.xlsx) com seletores...', '');
  try {
    const response = await fetch('/api/fid-simulator/export-excel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        cod_ceg: bulkState.ceg,
        tipoFiltro: bulkState.tipoFiltro || '',
        aplicarExpurgos: state.aplicarExpurgos,
        events: rows.map((r) => {
          const evalRes = evaluateBulkRow(r, bulkState.ceg, { includeEvent: true });
          return {
            ug: r.ug,
            tipo_codigo: r.tipo_codigo || bulkState.tipoFiltro || '',
            campo_impacto: r.campo_impacto || 'HDP',
            data_inicio: r.data_inicio,
            data_fim: r.data_fim,
            classificacao: r.classificacao || 'GUM',
            horas_brutas: r.horas_brutas,
            expurgo_horas: evalRes.ok ? evalRes.preview.expurgo_horas : (Number(r.expurgo_horas) || 0),
            destino_expurgo: evalRes.ok
              ? (evalRes.preview.destino_expurgo || evalRes.ev?.destino_expurgo || r.destino_expurgo || '')
              : (r.destino_expurgo || ''),
            retorno_diario: Boolean(r.retorno_diario),
            descricao: r.descricao || ''
          };
        })
      })
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      throw new Error(errData.error || `Falha HTTP ${response.status} ao exportar Excel.`);
    }
    const blob = await response.blob();
    const disp = response.headers.get('Content-Disposition') || '';
    const fnMatch = disp.match(/filename="([^"]+)"/i);
    const filename = fnMatch ? fnMatch[1] : 'Catalogo_Manutencoes_FID.xlsx';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setBulkFeedback(`Planilha "${filename}" exportada (${rows.length} linha(s) + linhas modelo com seletores).`, 'success');
  } catch (err) {
    setBulkFeedback(err.message || 'Erro ao exportar Excel.', 'error');
  }
}

async function importBulkExcel(file) {
  if (!file || !bulkState.ceg) return;
  if (file.size > 8 * 1024 * 1024) {
    setBulkFeedback('A planilha excede o limite de 8 MB permitido para importação.', 'error');
    return;
  }
  setBulkFeedback(`Lendo planilha "${file.name}"...`, '');
  try {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const fileBase64 = btoa(binary);
    const res = await sendJson('/api/fid-simulator/import-excel', 'POST', {
      cod_ceg: bulkState.ceg,
      fileBase64
    });
    const imported = (res.items || []).map((item) => ({
      _uid: createBulkUid(),
      _isDefaultPlaceholder: false,
      ug: String(item.ug || 'ALL'),
      tipo_codigo: String(item.tipo_codigo || bulkState.tipoFiltro || '').trim().toUpperCase(),
      campo_impacto: item.campo_impacto || 'HDP',
      data_inicio: item.data_inicio,
      data_fim: item.data_fim,
      classificacao: item.classificacao || 'GUM',
      horas_brutas: item.horas_brutas ?? '',
      expurgo_horas: Number(item.expurgo_horas) || 0,
      destino_expurgo: (item.destino_expurgo === 'HDCE' || item.destino_expurgo === 'HRD') ? item.destino_expurgo : '',
      retorno_diario: Boolean(item.retorno_diario),
      descricao: item.descricao || ''
    }));

    if (imported.length) {
      const rows = getBulkRows(bulkState.ceg);
      if (rows.length === 1 && rows[0]._isDefaultPlaceholder) rows.length = 0;
      rows.push(...imported);
      bulkState.touchedCegs.add(bulkState.ceg);
      // Se o filtro de tipo atual ocultaria as linhas importadas, limpa o filtro para mostrar tudo
      if (bulkState.tipoFiltro && !imported.some((r) => r.tipo_codigo === bulkState.tipoFiltro)) {
        bulkState.tipoFiltro = '';
        const tipoSel = document.querySelector('#bulk-tipo-filtro');
        if (tipoSel) tipoSel.value = '';
        renderBulkPlantMeta(bulkState.ceg);
      }
      renderBulkTable();
    }

    const warnings = res.warnings || [];
    if (warnings.length) {
      setBulkFeedback(
        `${imported.length} linha(s) importada(s). Avisos: ${warnings.slice(0, 3).join(' ')}${warnings.length > 3 ? ` (+${warnings.length - 3})` : ''}`,
        imported.length ? '' : 'error'
      );
    } else if (imported.length) {
      setBulkFeedback(`${imported.length} linha(s) importada(s) de "${file.name}" com sucesso.`, 'success');
    } else {
      setBulkFeedback('Nenhuma linha válida encontrada na planilha.', 'error');
    }
  } catch (err) {
    setBulkFeedback(err.message || 'Erro ao importar planilha Excel.', 'error');
  }
}

function applyBulkEvents({ openSaveAfter = false } = {}) {
  bulkSpreadsheet?.finishEditing();
  const targetCegs = new Set(bulkState.touchedCegs);
  if (bulkState.ceg) {
    const curRows = getBulkRows(bulkState.ceg);
    const hasNonPlaceholder = curRows.some((r) => !r._isDefaultPlaceholder);
    if (hasNonPlaceholder) targetCegs.add(bulkState.ceg);
  }

  const validatedByCeg = new Map();
  for (const ceg of targetCegs) {
    const rows = (bulkState.draftsByCeg.get(ceg) || []).filter((r) => !r._isDefaultPlaceholder);
    const events = [];
    for (let i = 0; i < rows.length; i += 1) {
      const check = evaluateBulkRow(rows[i], ceg, { includeEvent: true });
      if (!check.ok) {
        resetBulkFilters();
        if (bulkState.ceg !== ceg) loadBulkPlant(ceg);
        else {
          renderBulkPlantMeta(ceg);
          renderBulkTable();
        }
        const usina = getUsinaByCeg(ceg);
        setBulkFeedback(`${usina?.usina || ceg} · Linha #${i + 1}: ${check.error}`, 'error');
        return;
      }
      events.push(check.ev);
    }
    validatedByCeg.set(ceg, events);
  }

  for (const [ceg, events] of validatedByCeg.entries()) {
    state.eventosSimulados = [
      ...state.eventosSimulados.filter((ev) => (ev.cod_ceg ? ev.cod_ceg !== ceg : ceg !== state.ceg)),
      ...events
    ];
  }
  markEventsDirty();

  document.querySelector('#modal-bulk-events').close();

  if (bulkState.ceg && bulkState.ceg !== state.ceg) {
    const nextUsina = getUsinaByCeg(bulkState.ceg);
    if (state.polo && nextUsina?.polo !== state.polo) {
      state.polo = '';
      document.querySelector('#sim-polo').value = '';
    }
    if (state.cenarioAtivo && state.cenarioAtivo.cod_ceg && state.cenarioAtivo.cod_ceg !== bulkState.ceg) {
      detachScenario();
    }
    state.ceg = bulkState.ceg;
    populatePlantSelects();
  } else {
    recalculateAndRender();
  }

  if (openSaveAfter) {
    const canUpdate = canEditActiveScenario();
    openSaveScenarioModal(canUpdate ? 'update' : (state.cenarioAtivo?.id ? 'save-as' : 'create'), {
      allowSwitchToCopy: canUpdate
    });
  }
}

function normalizeSearchText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function fmtShortDateTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return FMT_SHORT_DT.format(d);
}

function suggestSaveAsName(baseName) {
  const trimmed = String(baseName || '').trim();
  if (!trimmed) return '';
  const vMatch = trimmed.match(/^(.*?)\s*\(v(\d+)\)$/i);
  if (vMatch) {
    const nextNum = Number(vMatch[2]) + 1;
    const prefix = vMatch[1].trim();
    const suffix = ` (v${nextNum})`;
    return `${prefix.slice(0, Math.max(1, 100 - suffix.length))}${suffix}`;
  }
  const suffix = ' (v2)';
  return `${trimmed.slice(0, Math.max(1, 100 - suffix.length))}${suffix}`;
}

function buildCurrentScenarioPayload(nome, descricao) {
  const usina = getSelectedUsina();
  return {
    nome: String(nome || '').trim(),
    descricao: String(descricao || '').trim(),
    plantId: usina?.plantId || null,
    cod_ceg: state.ceg,
    mes_base: state.dados.mes_base,
    horizonte_meses: state.horizonte,
    id_referencia: Number(state.idRefPct) / 100,
    config: {
      cod_ceg: state.ceg,
      idRefPct: state.idRefPct,
      periodosReferencia: normalizarPeriodosReferencia(state.periodosReferencia),
      incluirPlano: state.incluirPlano,
      aplicarExpurgos: state.aplicarExpurgos,
      edicoesManuais: state.edicoesManuais,
      mppExclusoes: (state.mppExclusoes || []).filter((r) => r.cod_ceg === state.ceg),
      ...(Array.isArray(state.oficialExclusoes) && state.oficialExclusoes.length
        ? { oficialExclusoes: state.oficialExclusoes.map(Number).filter(Number.isInteger) }
        : {})
    },
    eventos: state.eventosSimulados
      .filter((ev) => !ev.cod_ceg || ev.cod_ceg === state.ceg)
      .map((ev) => {
        const preview = resumirManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
        return {
          _uid: ev._uid,
          ug: ev.ug,
          ugs: ev.ugs || (ev.ug === 'ALL' ? ['ALL'] : [Number(ev.ug)]),
          inicio: ev.data_inicio,
          termino: ev.data_fim,
          retorno_diario: Boolean(ev.retorno_diario),
          partial_schedule: ev.partial_schedule ?? null,
          horas_brutas: preview.horas_brutas,
          expurgada: Boolean(ev.expurgada || preview.expurgo_horas > 0),
          expurgo_horas: preview.expurgo_horas,
          destino_expurgo: ev.destino_expurgo || 'HRD',
          campo_impacto: ev.campo_impacto,
          tipo: ev.campo_impacto,
          tipo_id: ev.tipo_id ?? null,
          tipo_codigo: ev.tipo_codigo || ev.campo_impacto,
          estagio: ev.estagio || (ev.auto_generated ? 'Auto (MPP)' : 'Planejado'),
          classificacao: ev.classificacao,
          descricao: ev.descricao
        };
      })
  };
}

function exportCurrentScenarioJson() {
  if (!state.canExportScenario) return;
  closeAllHeaderMenus();
  try {
    if (state.editorRecalcTimer || !state.projectionCurrent
        || state.lastProjection?.usina.cod_ceg !== state.ceg
        || state.lastProjection.idRef !== Number(state.idRefPct) / 100) {
      recalculateAndRender();
    }
    if (!state.projectionCurrent) throw new Error('Revise as premissas para exportar a projeção atual.');
    const name = state.cenarioAtivo?.nome;
    const current = buildCurrentScenarioPayload(name, state.cenarioAtivo?.descricao);
    const scenarioId = state.cenarioAtivo?.id ?? state.cenarioAtivo?.exportSourceId;
    const scenario = normalizeScenario({ ...current, id: scenarioId }, state.dados);
    const projection = state.lastProjection;
    const file = buildFidScenarioExport({
      data: state.dados, scenario, name, projection,
      flow: buildMonthlyFlowSeries(projection.simProj, { includeEvents: false })
    });
    downloadFidScenarioJson(file);
    showToast('JSON do cenário exportado com sucesso.', 'success');
  } catch (error) {
    showToast(error.message || 'Não foi possível exportar o JSON do cenário.', 'error');
  }
}

function clearSaveButtonFlash() {
  clearTimeout(state.saveFlashTimer);
  state.saveFlashTimer = null;
  const saveBtn = document.querySelector('#btn-open-save');
  if (saveBtn) {
    saveBtn.classList.remove('sim-btn-saved-flash');
  }
}

function assertScenarioPersisted(res, expectedId = null) {
  const item = res?.item;
  const savedId = Number(item?.id);
  const idValid = Number.isSafeInteger(savedId) && savedId > 0;
  const idMatches = expectedId == null || savedId === Number(expectedId);
  if (!item || item.persisted === false || !idValid || !idMatches) {
    throw new Error('O servidor não confirmou a gravação do cenário no banco de dados.');
  }
  return item;
}

function flashSaveButton(label = 'Salvo ✓') {
  const saveBtn = document.querySelector('#btn-open-save');
  if (!saveBtn) return;
  clearTimeout(state.saveFlashTimer);
  saveBtn.textContent = label;
  saveBtn.classList.add('sim-btn-saved-flash');
  state.saveFlashTimer = setTimeout(() => {
    saveBtn.classList.remove('sim-btn-saved-flash');
    state.saveFlashTimer = null;
    updateButtonsState();
  }, 1800);
}

function openSaveScenarioModal(mode = 'create', { allowSwitchToCopy = false } = {}) {
  state.editingScenarioMeta = null;
  state.reopenScenariosAfterMeta = false;
  const sc = state.cenarioAtivo;
  const effectiveMode = mode === 'update' && !canEditActiveScenario(sc) ? (sc?.id ? 'save-as' : 'create') : mode;
  state.saveModalMode = effectiveMode;

  const eyebrow = document.querySelector('#modal-save-eyebrow');
  const title = document.querySelector('#modal-save-title');
  const ctx = document.querySelector('#sc-save-context');
  const nomeInput = document.querySelector('#sc-nome');
  const descInput = document.querySelector('#sc-descricao');
  const feedback = document.querySelector('#sc-save-feedback');
  const confirmBtn = document.querySelector('#btn-confirm-save');
  const saveAsCopyBtn = document.querySelector('#btn-save-as-copy');

  const editorUpdating = effectiveMode === 'update' && !isScenarioOwner(sc);
  nomeInput.readOnly = editorUpdating;
  descInput.readOnly = editorUpdating;
  feedback.className = 'sim-feedback';
  feedback.textContent = '';

  if (effectiveMode === 'save-as') {
    eyebrow.textContent = 'NOVA VERSÃO';
    title.textContent = 'Salvar Como Nova Versão';
    confirmBtn.textContent = 'Salvar Nova Versão';
    if (sc?.nome) {
      ctx.hidden = false;
      ctx.textContent = sc.isOwner === false
        ? `Você está salvando sua própria cópia independente do cenário compartilhado "${sc.nome}" (de ${sc.criado_por || 'colega'}). O novo cenário inicia privado.`
        : `Criando uma nova versão independente baseada em "${sc.nome}". O cenário original permanece intacto e a nova versão inicia privada.`;
    } else {
      ctx.hidden = true;
    }
    nomeInput.value = sc?.nome ? suggestSaveAsName(sc.nome) : '';
    descInput.value = sc?.descricao || '';
    saveAsCopyBtn.hidden = true;
  } else if (effectiveMode === 'update') {
    eyebrow.textContent = 'ATUALIZAR CENÁRIO';
    title.textContent = 'Atualizar Cenário Simulado';
    confirmBtn.textContent = 'Atualizar Cenário';
    ctx.hidden = false;
    ctx.textContent = editorUpdating
      ? `Atualizando "${sc.nome}". O autor gerencia o nome, a descrição e o compartilhamento.`
      : `Atualizando o cenário "${sc.nome}". O compartilhamento atual será preservado.`;
    nomeInput.value = sc.nome || '';
    descInput.value = sc.descricao || '';
    saveAsCopyBtn.hidden = !allowSwitchToCopy;
  } else {
    eyebrow.textContent = 'PERSISTÊNCIA EM BANCO';
    title.textContent = 'Salvar Cenário Simulado';
    confirmBtn.textContent = 'Salvar Cenário';
    ctx.hidden = false;
    ctx.textContent = 'O cenário será salvo inicialmente como privado. Depois você poderá compartilhá-lo com outras pessoas.';
    nomeInput.value = '';
    descInput.value = '';
    saveAsCopyBtn.hidden = true;
  }

  const dialog = document.querySelector('#modal-save-scenario');
  if (!dialog.open) dialog.showModal();
  (editorUpdating ? confirmBtn : nomeInput).focus();
  if (effectiveMode === 'save-as' && nomeInput.value) nomeInput.select();
}

function openEditScenarioMetaModal(sc, { reopenScenariosAfter = false } = {}) {
  if (!sc?.id || sc.isOwner === false) return;
  state.saveModalMode = 'edit-meta';
  state.editingScenarioMeta = sc;
  state.reopenScenariosAfterMeta = Boolean(reopenScenariosAfter);

  const eyebrow = document.querySelector('#modal-save-eyebrow');
  const title = document.querySelector('#modal-save-title');
  const ctx = document.querySelector('#sc-save-context');
  const nomeInput = document.querySelector('#sc-nome');
  const descInput = document.querySelector('#sc-descricao');
  const feedback = document.querySelector('#sc-save-feedback');
  const confirmBtn = document.querySelector('#btn-confirm-save');
  const saveAsCopyBtn = document.querySelector('#btn-save-as-copy');

  eyebrow.textContent = 'DETALHES DO CENÁRIO';
  title.textContent = 'Editar Nome e Descrição';
  confirmBtn.textContent = 'Salvar Alterações';
  ctx.hidden = false;
  ctx.textContent = `Editando nome e descrição de "${sc.nome}". Os eventos simulados, parâmetros e compartilhamentos permanecem inalterados.`;
  nomeInput.readOnly = false;
  descInput.readOnly = false;
  nomeInput.value = sc.nome || '';
  descInput.value = sc.descricao || '';
  saveAsCopyBtn.hidden = true;
  feedback.className = 'sim-feedback';
  feedback.textContent = '';

  const dialog = document.querySelector('#modal-save-scenario');
  if (!dialog.open) dialog.showModal();
  nomeInput.focus();
  if (nomeInput.value) nomeInput.select();
}

async function saveActiveScenarioDirectly() {
  if (state.savingScenario) return;
  const sc = state.cenarioAtivo;
  if (!sc?.id) {
    openSaveScenarioModal('create');
    return;
  }
  if (!canEditActiveScenario(sc)) {
    openSaveScenarioModal('save-as');
    return;
  }
  const saveBtn = document.querySelector('#btn-open-save');
  const saveCurBtn = document.querySelector('#btn-menu-save-current');
  state.savingScenario = true;
  clearSaveButtonFlash();
  updateButtonsState();
  if (saveBtn) saveBtn.disabled = true;
  if (saveCurBtn) saveCurBtn.disabled = true;
  try {
    const res = await collaboration.save(sc.id, () => buildCurrentScenarioPayload(sc.nome, sc.descricao || ''));
    const savedItem = assertScenarioPersisted(res, sc.id);
    if (Number(state.cenarioAtivo?.id) !== Number(sc.id)) return;
    state.cenarioAtivo = { ...state.cenarioAtivo, ...savedItem };
    setActiveScenarioSubtitle();
    if (state.saveErrorBannerActive) showBanner('');
    flashSaveButton('Salvo ✓');
    void refreshScenarioCount();
  } catch (err) {
    clearSaveButtonFlash();
    updateButtonsState();
    if (Number(state.cenarioAtivo?.id) === Number(sc.id) || !state.saveErrorBannerActive) {
      showBanner(err.message || 'Não foi possível salvar o cenário.', 'error');
    }
    state.saveErrorBannerActive = true;
  } finally {
    state.savingScenario = false;
    if (saveBtn) saveBtn.disabled = false;
    if (saveCurBtn) updateButtonsState();
  }
}

async function refreshScenarioCount() {
  try {
    const res = await getJson('/api/fid-simulator/scenarios');
    const items = res.items || [];
    state.cenariosCache = items;
    state.cenariosCount = Number(res.total ?? items.length ?? 0);
    document.querySelector('#sim-scenarios-badge').textContent = String(state.cenariosCount);
    if (state.cenarioAtivo?.id) {
      const fresh = items.find((item) => Number(item.id) === Number(state.cenarioAtivo.id));
      if (fresh) {
        state.cenarioAtivo = {
          ...state.cenarioAtivo,
          nome: fresh.nome,
          descricao: fresh.descricao || '',
          alterado_em: fresh.alterado_em ?? state.cenarioAtivo.alterado_em,
          isOwner: fresh.isOwner,
          canEdit: fresh.canEdit,
          compartilhado_permissao: fresh.compartilhado_permissao,
          criado_por: fresh.criado_por,
          compartilhado_com: fresh.compartilhado_com || [],
          compartilhado_com_count: fresh.compartilhado_com_count ?? (fresh.compartilhado_com?.length || 0),
          compartilhado_comigo: fresh.compartilhado_comigo
        };
        setActiveScenarioSubtitle();
      }
    }
    return items;
  } catch {
    document.querySelector('#sim-scenarios-badge').textContent = '0';
    return [];
  }
}

function updateScenarioTabCounts(items) {
  const allCount = items.length;
  const mineCount = items.filter((sc) => sc.isOwner !== false).length;
  const sharedCount = items.filter((sc) => sc.isOwner === false).length;
  const allEl = document.querySelector('#sc-tab-count-all');
  const mineEl = document.querySelector('#sc-tab-count-mine');
  const sharedEl = document.querySelector('#sc-tab-count-shared');
  if (allEl) allEl.textContent = String(allCount);
  if (mineEl) mineEl.textContent = String(mineCount);
  if (sharedEl) sharedEl.textContent = String(sharedCount);
}

function renderScenariosTable() {
  const dialog = document.querySelector('#modal-load-scenarios');
  const tableEl = document.querySelector('#sc-table');
  const statusEl = document.querySelector('#sc-list-status');
  const toggleAllBtn = document.querySelector('#btn-sc-toggle-all');
  const tbody = document.querySelector('#sc-list-body');
  const items = state.cenariosCache || [];
  updateScenarioTabCounts(items);

  const isTreeMode = state.scenariosViewMode !== 'list';
  if (tableEl) tableEl.classList.toggle('is-tree-mode', isTreeMode);

  const idxData = getDataIndex();
  const findUsinaForScenario = (sc) => (
    (sc.cod_ceg ? idxData.usinasByCeg.get(sc.cod_ceg) : null)
    || (sc.plantId != null ? idxData.usinasByPlantId.get(Number(sc.plantId)) : null)
    || null
  );
  const term = normalizeSearchText(state.scenariosSearch);
  const filtered = items.filter((sc) => {
    if (state.scenariosScope === 'mine' && sc.isOwner === false) return false;
    if (state.scenariosScope === 'shared' && sc.isOwner !== false) return false;
    if (!term) return true;
    const usina = findUsinaForScenario(sc);
    const haystack = normalizeSearchText([
      sc.nome,
      sc.descricao,
      usina?.usina,
      usina?.sigla,
      sc.uheNome,
      sc.criado_por,
      sc.alterado_por
    ].join(' '));
    return haystack.includes(term);
  });

  if (!items.length) {
    statusEl.className = 'sim-feedback';
    statusEl.textContent = 'Nenhum cenário disponível. Salve seu primeiro cenário ou peça para um colega compartilhar um com você.';
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    tbody.replaceChildren();
    return;
  }

  const buildScenarioRow = (sc, { usina, isTreeChild = false, isLastChild = false } = {}) => {
    const tr = document.createElement('tr');
    const isActive = Boolean(state.cenarioAtivo?.id && Number(state.cenarioAtivo.id) === Number(sc.id));
    if (isActive) tr.classList.add('is-active-scenario');
    if (isTreeChild) {
      tr.classList.add('sim-scenario-child-row');
      if (isLastChild) tr.classList.add('is-last-child');
    }
    const isOwner = sc.isOwner !== false;
    const sharedCount = Number(sc.compartilhado_com_count ?? sc.compartilhado_com?.length ?? 0);

    // Coluna Nome + descrição
    const tdName = document.createElement('td');
    const titleWrap = document.createElement('div');
    titleWrap.className = 'sim-scenario-title';
    const nameSpan = document.createElement('span');
    nameSpan.textContent = sc.nome;
    titleWrap.append(nameSpan);
    if (isActive) {
      const activeBadge = document.createElement('span');
      activeBadge.className = 'sim-badge sim-badge-info';
      activeBadge.textContent = 'Ativo';
      titleWrap.append(activeBadge);
    }
    tdName.append(titleWrap);
    if (sc.descricao) {
      const descEl = document.createElement('small');
      descEl.className = 'sim-scenario-desc';
      descEl.textContent = sc.descricao;
      tdName.append(descEl);
    }
    tr.append(tdName);

    // Usina (oculta em modo árvore), Horizonte, Eventos
    const tdUsina = document.createElement('td');
    tdUsina.className = 'sc-col-usina';
    tdUsina.textContent = usina ? `${usina.usina} (${usina.sigla})` : (sc.uheNome || 'Portfólio');
    tr.append(tdUsina);

    [
      `${sc.horizonte_meses} m`,
      String(sc.eventos_count ?? sc.eventos?.length ?? 0)
    ].forEach((val) => {
      const td = document.createElement('td');
      td.textContent = val;
      tr.append(td);
    });

    // Coluna Acesso / Visibilidade
    const tdAccess = document.createElement('td');
    const accessBadge = document.createElement('span');
    if (isOwner) {
      if (sharedCount > 0) {
        accessBadge.className = 'sim-badge sim-badge-info';
        accessBadge.textContent = `Compartilhado (${sharedCount})`;
        const names = (sc.compartilhado_com || []).map((u) => u.name).filter(Boolean);
        if (names.length) accessBadge.title = `Compartilhado com: ${names.join(', ')}`;
      } else {
        accessBadge.className = 'sim-badge sim-badge-neutral';
        accessBadge.textContent = 'Privado';
        accessBadge.title = 'Visível apenas para você';
      }
    } else {
      accessBadge.className = 'sim-badge sim-badge-ok';
      accessBadge.textContent = `De: ${sc.criado_por || 'Colega'}`;
      accessBadge.title = `Compartilhado por ${sc.criado_por || 'outro usuário'} para estudo (somente leitura)`;
    }
    tdAccess.append(accessBadge);
    tr.append(tdAccess);

    // Coluna Atualizado
    const tdUpdated = document.createElement('td');
    tdUpdated.textContent = fmtShortDateTime(sc.alterado_em || sc.criado_em);
    tr.append(tdUpdated);

    // Coluna Ações
    const tdAct = document.createElement('td');
    const actWrap = document.createElement('div');
    actWrap.className = 'sim-scenario-actions';

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'sim-btn-mini sim-btn-soft-primary';
    loadBtn.textContent = 'Carregar';
    loadBtn.addEventListener('click', async () => {
      loadBtn.disabled = true;
      const prevText = loadBtn.textContent;
      loadBtn.textContent = 'Carregando...';
      try {
        const fullScenario = await fetchScenarioDetailsIfNeeded(sc);
        loadScenarioIntoState(fullScenario);
        dialog.close();
        if (!canEditActiveScenario(fullScenario)) {
          showBanner(`Cenário compartilhado por ${fullScenario.criado_por || 'colega'}: "${fullScenario.nome}" (somente leitura — use "Salvar como" para criar sua cópia).`);
        }
      } catch (err) {
        statusEl.className = 'sim-feedback is-error';
        statusEl.textContent = err.message || 'Não foi possível carregar os eventos do cenário.';
      } finally {
        loadBtn.disabled = false;
        loadBtn.textContent = prevText;
      }
    });
    actWrap.append(loadBtn);

    const canManagePlant = state.canSaveScenario && (!sc.plantId || canAccess('ENGENHARIA', 'SALVAR_CENARIO', sc.plantId, 'SIMULADOR_FID'));
    if (isOwner && canManagePlant) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'sim-btn-mini';
      editBtn.textContent = 'Editar';
      editBtn.title = 'Editar nome e descrição do cenário';
      editBtn.addEventListener('click', () => {
        dialog.close();
        openEditScenarioMetaModal(sc, { reopenScenariosAfter: true });
      });
      actWrap.append(editBtn);

      const shareBtn = document.createElement('button');
      shareBtn.type = 'button';
      shareBtn.className = 'sim-btn-mini';
      shareBtn.textContent = sharedCount > 0 ? `Compartilhar (${sharedCount})` : 'Compartilhar';
      shareBtn.addEventListener('click', () => {
        dialog.close();
        void openShareModal(sc, { reopenScenariosAfter: true });
      });
      actWrap.append(shareBtn);

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'sim-btn-mini sim-btn-danger';
      delBtn.textContent = 'Excluir';
      delBtn.addEventListener('click', async () => {
        const confirmed = await confirmAction({
          title: 'Excluir cenário',
          message: `Deseja excluir o cenário "${sc.nome}"? Esta ação também remove o acesso de quem tinha compartilhamento.`,
          confirmLabel: 'Excluir cenário',
          variant: 'danger'
        });
        if (!confirmed) return;
        try {
          await sendJson(`/api/fid-simulator/scenarios/${sc.id}`, 'DELETE');
          if (state.cenarioAtivo?.id && Number(state.cenarioAtivo.id) === Number(sc.id)) {
            detachScenario();
            setActiveScenarioSubtitle();
          }
          await openScenariosModal();
        } catch (err) {
          statusEl.className = 'sim-feedback is-error';
          statusEl.textContent = err.message;
        }
      });
      actWrap.append(delBtn);
    }

    tdAct.append(actWrap);
    tr.append(tdAct);
    return tr;
  };

  if (!filtered.length) {
    statusEl.className = 'sim-feedback';
    statusEl.textContent = 'Nenhum cenário corresponde ao filtro selecionado.';
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    tbody.replaceChildren();
    return;
  }

  if (!isTreeMode) {
    statusEl.className = 'sim-feedback';
    statusEl.textContent = `Exibindo ${filtered.length} de ${items.length} cenário(s).`;
    if (toggleAllBtn) toggleAllBtn.hidden = true;
    const rows = filtered.map((sc) => buildScenarioRow(sc, { usina: findUsinaForScenario(sc) }));
    tbody.replaceChildren(...rows);
    return;
  }

  // Modo árvore: agrupa cenários por usina
  const groupsMap = new Map();
  filtered.forEach((sc) => {
    const usina = findUsinaForScenario(sc);
    const key = usina?.cod_ceg || sc.cod_ceg || (sc.plantId != null ? `plant:${sc.plantId}` : (sc.uheNome || '__portfolio__'));
    let group = groupsMap.get(key);
    if (!group) {
      group = {
        key,
        name: usina ? usina.usina : (sc.uheNome || 'Portfólio'),
        sigla: usina?.sigla || '',
        items: [],
        hasActive: false
      };
      groupsMap.set(key, group);
    }
    group.items.push({ sc, usina });
    if (state.cenarioAtivo?.id && Number(state.cenarioAtivo.id) === Number(sc.id)) {
      group.hasActive = true;
    }
  });

  const groups = [...groupsMap.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  statusEl.className = 'sim-feedback';
  statusEl.textContent = `Exibindo ${filtered.length} de ${items.length} cenário(s) em ${groups.length} usina(s).`;

  if (toggleAllBtn) {
    toggleAllBtn.hidden = groups.length <= 1 || Boolean(term);
    const allCollapsed = groups.every((g) => state.scenariosCollapsedGroups.has(g.key));
    toggleAllBtn.textContent = allCollapsed ? 'Expandir tudo' : 'Recolher tudo';
    toggleAllBtn.dataset.action = allCollapsed ? 'expand' : 'collapse';
  }

  const rows = [];
  groups.forEach((group) => {
    const isCollapsed = !term && state.scenariosCollapsedGroups.has(group.key);
    const groupTr = document.createElement('tr');
    groupTr.className = `sim-scenario-group-row${isCollapsed ? ' is-collapsed' : ''}`;
    const groupTd = document.createElement('td');
    groupTd.colSpan = 6;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sim-scenario-group-btn';
    btn.setAttribute('aria-expanded', String(!isCollapsed));

    const chev = document.createElement('span');
    chev.className = 'sim-scenario-group-chevron';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '▾';

    const nameEl = document.createElement('span');
    nameEl.className = 'sim-scenario-group-name';
    nameEl.textContent = group.name;

    btn.append(chev, nameEl);

    if (group.sigla) {
      const siglaEl = document.createElement('span');
      siglaEl.className = 'sim-scenario-group-sigla';
      siglaEl.textContent = group.sigla;
      btn.append(siglaEl);
    }

    const countEl = document.createElement('span');
    countEl.className = 'sim-scenario-group-count';
    countEl.textContent = `${group.items.length} ${group.items.length === 1 ? 'cenário' : 'cenários'}`;
    btn.append(countEl);

    if (group.hasActive && isCollapsed) {
      const activeHint = document.createElement('span');
      activeHint.className = 'sim-badge sim-badge-info';
      activeHint.textContent = 'Contém ativo';
      btn.append(activeHint);
    }

    btn.addEventListener('click', () => {
      if (state.scenariosCollapsedGroups.has(group.key)) {
        state.scenariosCollapsedGroups.delete(group.key);
      } else {
        state.scenariosCollapsedGroups.add(group.key);
      }
      renderScenariosTable();
    });

    groupTd.append(btn);
    groupTr.append(groupTd);
    rows.push(groupTr);

    if (!isCollapsed) {
      group.items.forEach(({ sc, usina }, idx) => {
        rows.push(buildScenarioRow(sc, {
          usina,
          isTreeChild: true,
          isLastChild: idx === group.items.length - 1
        }));
      });
    }
  });

  tbody.replaceChildren(...rows);
}

async function openScenariosModal() {
  const dialog = document.querySelector('#modal-load-scenarios');
  const statusEl = document.querySelector('#sc-list-status');
  const tbody = document.querySelector('#sc-list-body');
  statusEl.className = 'sim-feedback';
  statusEl.textContent = 'Carregando cenários...';
  tbody.replaceChildren();
  if (!dialog.open) dialog.showModal();
  try {
    const res = await getJson('/api/fid-simulator/scenarios');
    const items = res.items || [];
    state.cenariosCache = items;
    state.cenariosCount = items.length;
    document.querySelector('#sim-scenarios-badge').textContent = String(items.length);
    renderScenariosTable();
  } catch (err) {
    statusEl.className = 'sim-feedback is-error';
    statusEl.textContent = err.message;
  }
}

function getFilteredShareUsers() {
  const term = normalizeSearchText(shareState.search);
  return (shareState.users || []).filter((user) => {
    if (!term) return true;
    const hay = normalizeSearchText([user.name, user.email, user.area, user.jobTitle].join(' '));
    return hay.includes(term);
  });
}

function renderShareChipsAndLink() {
  const countEl = document.querySelector('#share-selected-count');
  const chipsEl = document.querySelector('#share-selected-chips');
  const clearBtn = document.querySelector('#btn-share-clear-all');
  const linkBox = document.querySelector('#share-link-box');
  const linkInput = document.querySelector('#share-direct-link');
  const selectedIds = [...shareState.selectedPermissions.keys()];

  if (countEl) countEl.textContent = String(selectedIds.length);
  if (clearBtn) clearBtn.disabled = selectedIds.length === 0;

  if (!selectedIds.length) {
    const empty = document.createElement('span');
    empty.className = 'sim-share-empty-chip';
    empty.textContent = 'Apenas você (cenário privado)';
    chipsEl.replaceChildren(empty);
  } else {
    const chips = selectedIds
      .map((uid) => shareState.selectedMeta.get(uid) || { id: uid, name: `Usuário #${uid}` })
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR'))
      .map((user) => {
        const chip = document.createElement('span');
        chip.className = 'sim-share-chip';
        const permission = shareState.selectedPermissions.get(user.id);
        chip.classList.toggle('is-editor', permission === 'editor');
        const txt = document.createElement('span');
        txt.textContent = `${user.name} · ${permission === 'editor' ? 'Editor' : 'Leitura'}`;
        const rm = document.createElement('button');
        rm.type = 'button';
        const saved = shareState.savedIds.has(user.id);
        rm.setAttribute('aria-label', `${saved ? 'Revogar acesso de' : 'Remover'} ${user.name}`);
        rm.textContent = saved ? 'Revogar' : '×';
        rm.classList.toggle('sim-share-chip-revoke', saved);
        rm.addEventListener('click', async () => {
          if (!saved) {
            shareState.selectedPermissions.delete(user.id);
            renderShareModalBody();
            return;
          }
          const sc = shareState.scenario;
          const confirmBtn = document.querySelector('#btn-confirm-share');
          if (confirmBtn.disabled) return;
          confirmBtn.disabled = true;
          rm.disabled = true;
          try {
            const res = await sendJson(`/api/fid-simulator/scenarios/${sc.id}/shares/${user.id}`, 'DELETE');
            if (shareState.scenario !== sc) return;
            shareState.selectedPermissions.delete(user.id);
            shareState.savedIds.delete(user.id);
            updateActiveShares(sc.id, res.item?.sharedWith || []);
            renderShareModalBody();
          } catch (error) {
            document.querySelector('#share-feedback').textContent = error.message;
          } finally {
            if (shareState.scenario === sc) {
              confirmBtn.disabled = false;
              rm.disabled = false;
            }
          }
        });
        chip.append(txt, rm);
        return chip;
      });
    chipsEl.replaceChildren(...chips);
  }

  if (linkBox && linkInput && shareState.scenario?.id) {
    linkBox.hidden = selectedIds.length === 0;
    linkInput.value = `${window.location.origin}/fid-simulator.html?scenario=${shareState.scenario.id}`;
  }
}

function updateActiveShares(id, sharedWith) {
  if (Number(state.cenarioAtivo?.id) !== Number(id)) return;
  state.cenarioAtivo = {
    ...state.cenarioAtivo,
    compartilhado_com: sharedWith,
    compartilhado_com_count: sharedWith.length
  };
  updateButtonsState();
}

function renderShareModalBody() {
  renderShareChipsAndLink();
  const listEl = document.querySelector('#share-user-list');
  const visible = getFilteredShareUsers();
  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'sim-note';
    empty.style.padding = '12px';
    empty.textContent = shareState.users.length
      ? 'Nenhuma pessoa encontrada com esse filtro.'
      : 'Nenhum outro usuário ativo com acesso a esta usina foi encontrado.';
    listEl.replaceChildren(empty);
    return;
  }

  const rows = visible.map((user) => {
    const row = document.createElement('div');
    row.className = 'sim-share-user-row';
    const label = document.createElement('label');
    label.className = 'sim-share-user-toggle';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = shareState.selectedPermissions.has(user.id);
    const select = document.createElement('select');
    select.className = 'sim-share-role-select';
    select.setAttribute('aria-label', `Permissão de ${user.name}`);
    const editorOption = new Option('Editor', 'editor');
    editorOption.disabled = !user.canSaveScenario;
    select.append(new Option('Leitura', 'leitura'), editorOption);
    select.value = shareState.selectedPermissions.get(user.id) || 'leitura';
    select.disabled = !chk.checked;
    if (!user.canSaveScenario) select.title = 'Este usuário precisa de permissão para salvar cenários nesta usina.';
    select.addEventListener('change', () => {
      shareState.selectedPermissions.set(user.id, select.value);
      renderShareChipsAndLink();
    });
    chk.addEventListener('change', () => {
      if (chk.checked) {
        shareState.selectedPermissions.set(user.id, 'leitura');
        shareState.selectedMeta.set(user.id, user);
      } else {
        shareState.selectedPermissions.delete(user.id);
      }
      select.disabled = !chk.checked;
      select.value = shareState.selectedPermissions.get(user.id) || 'leitura';
      renderShareChipsAndLink();
    });
    const info = document.createElement('div');
    info.className = 'sim-share-user-info';
    const strong = document.createElement('strong');
    strong.textContent = user.name;
    const small = document.createElement('small');
    small.textContent = [user.email, user.jobTitle].filter(Boolean).join(' · ') || 'Usuário cadastrado';
    info.append(strong, small);
    label.append(chk, info);
    if (user.area) {
      const area = document.createElement('span');
      area.className = 'sim-share-user-area';
      area.textContent = user.area;
      label.append(area);
    }
    row.append(label, select);
    return row;
  });
  listEl.replaceChildren(...rows);
}

async function openShareModal(scenario, { reopenScenariosAfter = false } = {}) {
  if (!scenario?.id || scenario.isOwner === false) return;
  const dialog = document.querySelector('#modal-share-scenario');
  const metaEl = document.querySelector('#share-scenario-meta');
  const searchInput = document.querySelector('#share-user-search');
  const listEl = document.querySelector('#share-user-list');
  const feedback = document.querySelector('#share-feedback');
  const confirmBtn = document.querySelector('#btn-confirm-share');

  shareState.scenario = scenario;
  shareState.users = [];
  shareState.selectedPermissions.clear();
  shareState.savedIds.clear();
  shareState.selectedMeta = new Map();
  shareState.search = '';
  shareState.reopenScenariosAfter = reopenScenariosAfter;

  const usina = state.dados?.usinas?.find((u) => u.cod_ceg === scenario.cod_ceg || u.plantId === scenario.plantId);
  const plantLabel = usina ? `${usina.usina} (${usina.sigla})` : (scenario.uheNome || '');
  metaEl.textContent = `Cenário "${scenario.nome}"${plantLabel ? ` · ${plantLabel}` : ''}`;
  searchInput.value = '';
  feedback.className = 'sim-feedback';
  feedback.textContent = 'Carregando usuários disponíveis...';
  confirmBtn.disabled = true;
  listEl.replaceChildren();
  renderShareChipsAndLink();
  dialog.showModal();

  try {
    const plantQuery = scenario.plantId ? `?plant=${encodeURIComponent(scenario.plantId)}` : '';
    const [usersRes, sharesRes] = await Promise.all([
      getJson(`/api/fid-simulator/share-users${plantQuery}`),
      getJson(`/api/fid-simulator/scenarios/${scenario.id}/shares`)
    ]);
    shareState.users = usersRes.items || [];
    for (const u of shareState.users) {
      shareState.selectedMeta.set(Number(u.id), { ...u, id: Number(u.id) });
    }
    for (const shared of (sharesRes.sharedWith || [])) {
      const uid = Number(shared.id);
      shareState.selectedPermissions.set(uid, shared.permission === 'editor' ? 'editor' : 'leitura');
      shareState.savedIds.add(uid);
      if (!shareState.selectedMeta.has(uid)) {
        shareState.selectedMeta.set(uid, { ...shared, id: uid });
      }
    }
    feedback.textContent = '';
    confirmBtn.disabled = false;
    renderShareModalBody();
  } catch (err) {
    feedback.className = 'sim-feedback is-error';
    feedback.textContent = err.message || 'Não foi possível carregar os dados de compartilhamento.';
  }
}

async function fetchScenarioDetailsIfNeeded(sc) {
  if (!sc?.id || Array.isArray(sc.eventos)) return sc;
  const res = await getJson(`/api/fid-simulator/scenarios/${sc.id}`);
  const full = res?.item || res;
  if (full && Array.isArray(full.eventos)) {
    Object.assign(sc, full);
    return sc;
  }
  return sc;
}

function loadScenarioIntoState(sc, { connect = true } = {}) {
  const periodos = normalizarPeriodosReferencia(sc.config?.periodosReferencia ?? []);
  if (connect) collaboration.close();
  state.cenarioAtivo = sc;
  if (sc.cod_ceg && (connect || state.ceg !== sc.cod_ceg) && state.dados.usinas.some((u) => u.cod_ceg === sc.cod_ceg)) {
    state.polo = '';
    document.querySelector('#sim-polo').value = '';
    state.ceg = sc.cod_ceg;
    populatePlantSelects({ skipRecalculate: true });
  }
  state.horizonte = Math.max(1, Number(sc.horizonte_meses) || 24);
  document.querySelector('#sim-horizonte').value = String(state.horizonte);
  if (sc.config?.idRefPct) {
    state.idRefPct = Number(sc.config.idRefPct);
    document.querySelector('#sim-id-ref').value = state.idRefPct;
    updateIdRefPresetChips();
  }
  state.periodosReferencia = periodos;
  updateReferenceSummary();
  if (sc.config?.incluirPlano !== undefined) {
    state.incluirPlano = Boolean(sc.config.incluirPlano);
    document.querySelector('#sim-incluir-plano').checked = state.incluirPlano;
  }
  if (sc.config?.aplicarExpurgos !== undefined) {
    state.aplicarExpurgos = Boolean(sc.config.aplicarExpurgos);
    document.querySelector('#sim-aplicar-expurgos').checked = state.aplicarExpurgos;
  }
  state.edicoesManuais = sc.config?.edicoesManuais && typeof sc.config.edicoesManuais === 'object'
    ? JSON.parse(JSON.stringify(sc.config.edicoesManuais))
    : {};
  state.mppExclusoes = Array.isArray(sc.config?.mppExclusoes)
    ? JSON.parse(JSON.stringify(sc.config.mppExclusoes))
    : [];
  state.oficialExclusoes = Array.isArray(sc.config?.oficialExclusoes)
    ? [...new Set(sc.config.oficialExclusoes.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const nextMonthFallback = moverMes(state.dados.mes_base, 1);
  state.eventosSimulados = (sc.eventos || []).map((ev, i) => {
    const cls = ev.classificacao || 'GUM';
    const clsInfo = getClassificacaoByCode(cls);
    const expHoras = Math.max(0, Number(ev.expurgo_horas) || 0);
    return {
      _uid: ev._uid || `sc-${sc.id}-${i}`,
      cod_ceg: ev.cod_ceg || sc.cod_ceg || state.ceg,
      ug: ev.ug != null ? String(ev.ug) : 'ALL',
      ...(ev.ugs ? { ugs: ev.ugs } : {}),
      tipo_id: ev.tipo_id ?? null,
      tipo_codigo: String(ev.tipo_codigo || '').trim().toUpperCase(),
      campo_impacto: ['HDP', 'HDF', 'HEDP', 'HEDF'].includes(ev.campo_impacto || ev.tipo)
        ? (ev.campo_impacto || ev.tipo)
        : 'HDP',
      data_inicio: ev.data_inicio || ev.inicio || `${ev.mes_referencia || nextMonthFallback}-01`,
      data_fim: ev.data_fim || ev.termino || `${ev.mes_referencia || nextMonthFallback}-05`,
      classificacao: cls,
      retorno_diario: Boolean(ev.retorno_diario),
      partial_schedule: ev.partial_schedule ?? null,
      horas_brutas: optionalHours(ev.horas_brutas ?? ev.horas),
      expurgada: Boolean(ev.expurgada || expHoras > 0 || clsInfo?.expurgo_integral),
      expurgo_horas: expHoras > 0 ? expHoras : (clsInfo?.expurgo_integral ? 999999 : 0),
      destino_expurgo: ev.destino_expurgo || clsInfo?.destino_expurgo || 'HRD',
      descricao: ev.descricao || '',
      estagio: ev.estagio,
      auto_generated: Boolean(ev.auto_generated || String(ev.estagio || '').trim() === 'Auto (MPP)')
    };
  });
  markEventsDirty();
  setActiveScenarioSubtitle(sc.nome);
  populateEditMonthSelect();
  recalculateAndRender();
  if (connect) {
    replaceScenarioUrl({ ceg: state.ceg, id: sc.id });
    connectScenario(sc);
  }
}

function openCommitModal() {
  const dialog = document.querySelector('#modal-commit-planning');
  const typeSelect = document.querySelector('#commit-type-id');
  const tbody = document.querySelector('#commit-events-body');
  const feedback = document.querySelector('#commit-feedback');
  feedback.textContent = '';
  feedback.className = 'sim-feedback';

  const tipos = state.dados?.tipos_manutencao || [];
  typeSelect.replaceChildren(...tipos.map((t) => new Option(`${t.code} — ${t.name}`, String(t.id))));

  const ugs = getSelectedUgs();
  const ugByStr = new Map(ugs.map((g) => [String(g.ug), g]));
  const events = state.eventosSimulados.filter((ev) => (!ev.cod_ceg || ev.cod_ceg === state.ceg) && ev.ug !== 'ALL');
  if (!events.length) {
    feedback.className = 'sim-feedback is-error';
    feedback.textContent = 'Selecione eventos vinculados a uma UG específica para gravar em PLAN_MANUTENCAO.';
  }

  const rows = events.map((ev, idx) => {
    const tr = document.createElement('tr');
    const matchedUg = ugByStr.get(String(ev.ug));
    let preview = null;
    let rowError = null;
    try {
      preview = resumirManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
    } catch (err) {
      rowError = err?.message || 'Evento inválido.';
      tr.classList.add('is-invalid');
      tr.title = rowError;
    }
    const tdChk = document.createElement('td');
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = Boolean(matchedUg?.unitId && !rowError);
    chk.disabled = !matchedUg?.unitId || Boolean(rowError);
    chk.dataset.eventIndex = String(idx);
    tdChk.append(chk);
    tr.append(tdChk);
    [
      matchedUg ? `${matchedUg.unitName}${matchedUg.unitId ? '' : ' (sem ID SQL)'}` : `UG${ev.ug}`,
      fmtDia(ev.data_inicio),
      fmtDia(ev.data_fim),
      ev.classificacao || 'GUM',
      preview ? fmtHours(preview.expurgo_horas) : 'Erro',
      ev.retorno_diario ? 'Sim (12h)' : 'Não (24h)',
      rowError ? `${ev.descricao || 'Manutenção simulada'} (${rowError})` : (ev.descricao || 'Manutenção simulada')
    ].forEach((val) => {
      const td = document.createElement('td');
      td.textContent = val;
      tr.append(td);
    });
    return tr;
  });
  tbody.replaceChildren(...rows);
  dialog.showModal();
}

function computePlanHorizonInfo(dados) {
  const base = dados?.mes_base ? mesDe(dados.mes_base) : null;
  if (!base || !/^\d{4}-\d{2}$/.test(base)) {
    return { planHorizonte: null, maxPlanYear: null };
  }
  const [baseYear, baseMonth] = base.split('-').map(Number);
  let maxYear = null;

  for (const ev of (dados.manutencoes_eventos || [])) {
    if (ev.ativa_no_plano === false) continue;
    const endYear = Number(String(ev.data_fim || ev.data_inicio || '').slice(0, 4));
    if (Number.isInteger(endYear) && (maxYear === null || endYear > maxYear)) maxYear = endYear;
  }
  for (const m of (dados.manutencoes_mensal || [])) {
    const y = Number(String(m.mes || '').slice(0, 4));
    if (Number.isInteger(y) && (maxYear === null || y > maxYear)) maxYear = y;
  }

  if (maxYear === null) return { planHorizonte: null, maxPlanYear: null };
  const monthsUntilEndOfMaxYear = Math.max(1, (maxYear - baseYear) * 12 + (12 - baseMonth));
  return { planHorizonte: monthsUntilEndOfMaxYear, maxPlanYear: maxYear };
}

async function loadData(prefetched = null, { prefetchedScenarios = null, prefetchedUrlScenario = null } = {}) {
  if (!prefetched) showBanner('Carregando base regulatória ONS e planejamento...');
  const dados = prefetched || await getJson('/api/fid-simulator/data?lazySager=1');
  state.dados = dados;
  state.sagerLoadedCegs.clear();
  state.sagerLoadingCegs.clear();
  flowSeriesCache.simProj = null;
  const { planHorizonte, maxPlanYear } = computePlanHorizonInfo(dados);
  state.maxHorizonte = planHorizonte;
  state.maxPlanYear = maxPlanYear;
  const horizInput = document.querySelector('#sim-horizonte');
  if (horizInput) {
    horizInput.removeAttribute('max');
    const titleText = maxPlanYear
      ? `Horizonte da projeção em meses (sem limite; plano oficial até 12/${maxPlanYear} = ${planHorizonte} meses)`
      : 'Horizonte da projeção em meses (sem limite)';
    horizInput.title = titleText;
    const horizLabel = horizInput.closest('label')?.querySelector('span');
    if (horizLabel) horizLabel.title = titleText;
  }
  document.querySelector('#sim-ons-base').textContent = dados.mes_base || '—';
  const conc = dados.conciliacao_resumo;
  document.querySelector('#sim-conc-badge').textContent = conc
    ? `Conciliação ONS: ${conc.ok}/${conc.total} OK (${conc.mes})`
    : 'Base ONS';
  showBanner(dados.sql_aviso || '');

  const clsSel = document.querySelector('#ev-classificacao');
  clsSel.replaceChildren(
    ...(dados.classificacoes_ons || [])
      .filter((c) => c.aplica_uhe)
      .map((c) => new Option(`${c.codigo} — ${c.nome}`, c.codigo))
  );
  const draftContext = state.pendingScenarioDraft;
  const draft = draftContext ? readScenarioDraft(draftContext, dados) : null;
  state.pendingScenarioDraft = null;
  const hasPendingUrlScenario = Boolean(state.pendingScenarioUrlId || draft);
  const poloSel = document.querySelector('#sim-polo');
  const polos = [...new Set((state.dados.usinas || []).map((u) => u.polo).filter(Boolean))].sort();
  poloSel.replaceChildren(
    new Option('Todos os polos', ''),
    ...polos.map((p) => new Option(p, p))
  );
  if (!polos.includes(state.polo)) state.polo = '';
  poloSel.value = state.polo;
  populatePlantSelects({ skipRecalculate: hasPendingUrlScenario });

  let scenarios;
  if (prefetchedScenarios) {
    const items = prefetchedScenarios.items || [];
    state.cenariosCache = items;
    state.cenariosCount = Number(prefetchedScenarios.total ?? items.length ?? 0);
    document.querySelector('#sim-scenarios-badge').textContent = String(state.cenariosCount);
    scenarios = items;
  } else {
    scenarios = await refreshScenarioCount();
  }
  if (draft) {
    state.pendingScenarioUrlId = null;
    collaboration.close();
    loadScenarioIntoState({ ...draft, id: null, exportSourceId: draftContext.id }, { connect: false });
    showBanner('Rascunho carregado. Salve para adicioná-lo ao catálogo de cenários.');
  } else if (state.pendingScenarioUrlId) {
    const targetId = Number(state.pendingScenarioUrlId);
    state.pendingScenarioUrlId = null;
    const found = scenarios.find((sc) => Number(sc.id) === targetId);
    if (found) {
      try {
        const prefetchedItem = prefetchedUrlScenario?.item || prefetchedUrlScenario;
        const fullScenario = prefetchedItem && Number(prefetchedItem.id) === targetId && Array.isArray(prefetchedItem.eventos)
          ? Object.assign(found, prefetchedItem)
          : await fetchScenarioDetailsIfNeeded(found);
        loadScenarioIntoState(fullScenario);
        if (!canEditActiveScenario(fullScenario)) {
          showBanner(`Cenário compartilhado por ${fullScenario.criado_por || 'colega'}: "${fullScenario.nome}" (somente leitura — use "Salvar como" para criar sua cópia).`);
        }
      } catch (err) {
        recalculateAndRender();
        showBanner(err.message || 'Não foi possível carregar o cenário solicitado.', 'error');
      }
    } else {
      recalculateAndRender();
      showBanner('Cenário não encontrado ou sem permissão de acesso (somente cenários próprios ou compartilhados com você podem ser abertos).', 'error');
    }
  }
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.sim-split-menu')) closeAllHeaderMenus();
  });
  bindScenarioDraftLinks(
    () => ({ ceg: state.ceg, id: state.cenarioAtivo?.id }),
    () => {
      if (!state.ceg || !state.dados) return null;
      const active = state.cenarioAtivo;
      if (active?.id && !collaboration.getStatus()?.dirty) return null;
      return buildCurrentScenarioPayload(active?.nome || 'Planejamento em edição', active?.descricao || '');
    }
  );
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllHeaderMenus();
  });

  document.querySelector('#btn-toggle-simulate-menu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleHeaderMenu('#menu-simulate', '#btn-toggle-simulate-menu');
  });
  document.querySelector('#btn-toggle-save-menu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleHeaderMenu('#menu-save', '#btn-toggle-save-menu');
  });
  document.querySelector('#sim-active-scenario-tag')?.addEventListener('click', () => {
    if (state.cenarioAtivo?.id && state.cenarioAtivo.isOwner !== false) {
      void openShareModal(state.cenarioAtivo, { reopenScenariosAfter: false });
    }
  });
  document.querySelector('#btn-detach-scenario')?.addEventListener('click', () => {
    detachScenario();
    setActiveScenarioSubtitle();
    showBanner('Cenário desvinculado. Os dados na tela foram mantidos para estudo livre.');
  });

  document.querySelector('#sim-refresh').addEventListener('click', () => void loadData());
  document.querySelector('#sim-polo').addEventListener('change', (e) => {
    state.polo = e.target.value;
    const prevCeg = state.ceg;
    populatePlantSelects();
    if (state.cenarioAtivo?.cod_ceg && state.ceg !== prevCeg && state.cenarioAtivo.cod_ceg !== state.ceg) {
      detachScenario();
      setActiveScenarioSubtitle();
    }
  });
  document.querySelector('#sim-usina').addEventListener('change', (e) => {
    state.ceg = e.target.value;
    if (state.cenarioAtivo?.cod_ceg && state.cenarioAtivo.cod_ceg !== state.ceg) {
      detachScenario();
    }
    onPlantChanged();
  });
  const horizonteInput = document.querySelector('#sim-horizonte');
  const applyHorizonte = () => {
    const raw = String(horizonteInput.value ?? '').trim();
    const val = Number(raw);
    if (!raw || !Number.isInteger(val) || val < 1) {
      horizonteInput.value = String(state.horizonte);
      return;
    }
    horizonteInput.value = String(val);
    if (val === state.horizonte) return;
    state.horizonte = val;
    if (state.dados) {
      populateEditMonthSelect();
      recalculateAndRender();
    }
  };
  horizonteInput.addEventListener('change', applyHorizonte);
  horizonteInput.addEventListener('blur', applyHorizonte);
  horizonteInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyHorizonte();
    }
  });
  document.querySelector('#btn-reference-periods').addEventListener('click', openReferencePeriods);
  document.querySelector('#btn-add-reference').addEventListener('click', () => {
    const starts = [...document.querySelectorAll('.sim-reference-start')].map((input) => input.value).filter(Boolean).sort();
    const last = starts.at(-1);
    const inicio = last ? moverMes(last, 12) : (state.dados?.mes_base < '2028-12' ? '2029-01' : moverMes(state.dados.mes_base, 1));
    const row = appendReferenceRow({ inicio });
    row.querySelector('input').focus();
    renderReferencePreview();
  });
  document.querySelector('#sim-reference-rows').addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove-reference]')) return;
    e.target.closest('.sim-reference-row').remove();
    renderReferencePreview();
  });
  document.querySelector('#form-reference-periods').addEventListener('input', renderReferencePreview);
  document.querySelector('#btn-clear-references').addEventListener('click', () => {
    document.querySelector('#sim-reference-rows').replaceChildren();
    renderReferencePreview();
  });
  document.querySelector('#form-reference-periods').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const periodos = readReferencePeriods();
      const base = Number(document.querySelector('#sim-reference-base').value);
      if (!Number.isFinite(base) || base <= 0 || base > 100) throw new Error('Informe um ID inicial maior que 0 e até 100%.');
      state.periodosReferencia = periodos;
      state.idRefPct = base;
      document.querySelector('#sim-id-ref').value = base;
      updateIdRefPresetChips();
      recalculateAndRender();
      document.querySelector('#modal-reference-periods').close();
    } catch (error) {
      document.querySelector('#sim-reference-feedback').textContent = error.message;
    }
  });
  let idRefTimer = null;
  const idRefInput = document.querySelector('#sim-id-ref');
  idRefInput.addEventListener('input', (e) => {
    state.idRefPct = Number(e.target.value);
    updateIdRefPresetChips();
    clearTimeout(idRefTimer);
    idRefTimer = setTimeout(() => recalculateAndRender(), 150);
  });
  idRefInput.addEventListener('change', (e) => {
    clearTimeout(idRefTimer);
    state.idRefPct = Number(e.target.value);
    updateIdRefPresetChips();
    recalculateAndRender();
  });
  document.querySelector('#btn-reset-idref').addEventListener('click', () => {
    const usina = getSelectedUsina();
    if (!usina) return;
    state.idRefPct = idReferenciaPadraoPct(usina.id_referencia);
    document.querySelector('#sim-id-ref').value = state.idRefPct;
    updateIdRefPresetChips();
    recalculateAndRender();
  });
  document.querySelector('#btn-use-ref2028').addEventListener('click', () => {
    const usina = getSelectedUsina();
    if (!usina) return;
    const fx = (state.dados?.projecao_faixas || []).find((f) => f.faixa === usina.faixa);
    if (!fx?.id_proj_2028_pct) return;
    state.idRefPct = Number(fx.id_proj_2028_pct.toFixed(4));
    document.querySelector('#sim-id-ref').value = state.idRefPct;
    updateIdRefPresetChips();
    recalculateAndRender();
  });
  document.querySelector('#btn-load-plan').addEventListener('click', () => {
    state.incluirPlano = true;
    document.querySelector('#sim-incluir-plano').checked = true;
    state.eventosSimulados = state.eventosSimulados.filter((ev) => ev.cod_ceg && ev.cod_ceg !== state.ceg);
    state.mppExclusoes = state.mppExclusoes.filter((r) => r.cod_ceg !== state.ceg);
    state.oficialExclusoes = [];
    state.edicoesManuais = {};
    detachScenario();
    markEventsDirty();
    setActiveScenarioSubtitle(null);
    recalculateAndRender();
  });
  document.querySelector('#btn-zero-horizon').addEventListener('click', () => {
    state.incluirPlano = false;
    document.querySelector('#sim-incluir-plano').checked = false;
    state.eventosSimulados = state.eventosSimulados.filter((ev) => ev.cod_ceg && ev.cod_ceg !== state.ceg);
    state.mppExclusoes = state.mppExclusoes.filter((r) => r.cod_ceg !== state.ceg);
    state.oficialExclusoes = [];
    state.edicoesManuais = {};
    detachScenario();
    markEventsDirty();
    setActiveScenarioSubtitle(null);
    recalculateAndRender();
  });
  document.querySelector('#sim-incluir-plano').addEventListener('change', (e) => {
    state.incluirPlano = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#sim-aplicar-expurgos').addEventListener('change', (e) => {
    state.aplicarExpurgos = e.target.checked;
    recalculateAndRender();
  });
  document.querySelector('#toggle-metrica-sim').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-metric]');
    if (!btn) return;
    state.metricaSim = btn.dataset.metric;
    document.querySelectorAll('#toggle-metrica-sim .sim-seg').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderCharts();
  });
  document.querySelector('#sim-edit-month').addEventListener('change', (e) => {
    state.mesEdicao = e.target.value;
    renderEditor();
  });
  document.querySelector('#btn-export-combined-excel')?.addEventListener('click', () => void exportCombinedMaintenancesExcel());
  document.querySelector('#btn-clear-month').addEventListener('click', () => {
    if (!state.mesEdicao) return;
    for (const ug of getSelectedUgs()) {
      state.edicoesManuais[`${state.mesEdicao}|${ug.ug}`] = null;
    }
    recalculateAndRender();
  });
  document.querySelector('#btn-export-projection-excel')?.addEventListener('click', (e) => void exportProjectionExcel(e));
  document.querySelector('#btn-clear-events').addEventListener('click', () => {
    state.eventosSimulados = state.eventosSimulados.filter((ev) => ev.cod_ceg && ev.cod_ceg !== state.ceg);
    state.mppExclusoes = state.mppExclusoes.filter((r) => r.cod_ceg !== state.ceg);
    state.oficialExclusoes = [];
    detachScenario();
    markEventsDirty();
    setActiveScenarioSubtitle(null);
    recalculateAndRender();
  });

  // Event delegation + virtualização + busca rápida na tabela principal de eventos simulados
  document.querySelector('#sim-events-body')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-event-action]');
    if (!btn) return;
    const uid = btn.dataset.uid;
    const action = btn.dataset.eventAction;
    if (action === 'edit') {
      const targetEv = state.eventosSimulados.find((item) => String(item._uid) === uid);
      if (targetEv) openEventModal(targetEv);
    } else if (action === 'delete') {
      state.eventosSimulados = state.eventosSimulados.filter((item) => String(item._uid) !== uid);
      markEventsDirty();
      recalculateAndRender();
    }
  });
  document.querySelector('#sim-events-scroll')?.addEventListener('scroll', () => {
    if (eventsTableState.filtered.length <= EVENTS_VIRTUAL_THRESHOLD) return;
    if (eventsTableState.scrollRaf) return;
    eventsTableState.scrollRaf = window.requestAnimationFrame(() => {
      eventsTableState.scrollRaf = 0;
      renderEventsVirtualWindow(false);
    });
  }, { passive: true });
  let eventsSearchTimer = null;
  document.querySelector('#sim-events-search')?.addEventListener('input', (e) => {
    eventsTableState.search = e.target.value;
    clearTimeout(eventsSearchTimer);
    eventsSearchTimer = setTimeout(() => renderEventsTable(), 120);
  });

  // Event delegation para Duplicar / Remover na Tabela em Lote
  document.querySelector('#bulk-events-body')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-bulk-action]');
    if (!btn || !bulkState.ceg || !bulkSpreadsheet) return;
    const visibleIdx = Number(btn.dataset.rowIndex);
    const row = bulkSpreadsheet.rows[visibleIdx];
    if (!row) return;
    bulkSpreadsheet.finishEditing();
    const codCeg = bulkState.ceg;
    const allRows = getBulkRows(codCeg);
    const realIndex = allRows.indexOf(row);
    if (btn.dataset.bulkAction === 'dup') {
      row._isDefaultPlaceholder = false;
      const copy = createDefaultBulkRow(codCeg, row);
      if (realIndex >= 0) allRows.splice(realIndex + 1, 0, copy);
      else allRows.push(copy);
    } else if (btn.dataset.bulkAction === 'del') {
      if (realIndex >= 0) allRows.splice(realIndex, 1);
    }
    bulkState.touchedCegs.add(codCeg);
    setBulkFeedback('');
    renderBulkTable({ preserveScroll: true });
  });

  document.querySelector('#btn-open-mpp-scheduler')?.addEventListener('click', async () => {
    closeAllHeaderMenus();
    if (!document.querySelector('link[href*="/css/mpp-scheduler.css"]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = '/css/mpp-scheduler.css?v=20261208-6';
      document.head.append(link);
    }
    const { openMppSchedulerModal } = await import('./mpp-scheduler-modal.js?v=20261208-8');
    const usina = getSelectedUsina();
    const base = state.dados?.mes_base || new Date().toISOString().slice(0, 7);
    const defaultStart = `${moverMes(base, 1)}-01`;
    const endYm = moverMes(base, Math.max(state.horizonte || 24, 60));
    const [ey, em] = endYm.split('-').map(Number);
    const lastDay = new Date(Date.UTC(ey, em, 0)).getUTCDate();
    const defaultEnd = `${endYm}-${String(lastDay).padStart(2, '0')}`;

    void openMppSchedulerModal({
      context: 'fid',
      activePlantId: usina?.plantId || null,
      defaultStart,
      defaultEnd,
      canEdit: state.canSaveScenario,
      canSavePlant: (plantId) => canAccess('ENGENHARIA', 'SALVAR_CENARIO', plantId, 'SIMULADOR_FID'),
      onApplyToSimulator: ({ windowStart, windowEnd, tipos, mode, unitIds, events }) => {
        const plantCeg = state.ceg;
        const mppTipos = (tipos || []).map((t) => String(t).toUpperCase()).filter((t) => MPP_ONLY_TYPES.has(t));
        const selectedUnitIdSet = new Set((unitIds || []).map(Number));
        const ugsFromSelection = getSelectedUgs()
          .filter((g) => selectedUnitIdSet.has(Number(g.unitId)))
          .map((g) => Number(g.ug))
          .filter((n) => Number.isFinite(n));
        const ugNumbers = [...new Set([
          ...ugsFromSelection,
          ...events.map((e) => Number(e.numeroUg)).filter((n) => Number.isFinite(n))
        ])];

        if (mode === 'replace' && mppTipos.length && ugNumbers.length) {
          state.mppExclusoes = [
            ...state.mppExclusoes,
            { cod_ceg: plantCeg, ugs: ugNumbers, tipos: mppTipos, inicio: windowStart, fim: windowEnd }
          ];
          // Remove apenas MPPs selecionadas (MPP0/MPP1/MPP2) na janela; mantém MOD, MPAIE, C. PROG e demais eventos intactos.
          state.eventosSimulados = state.eventosSimulados.filter((ev) => {
            if (ev.cod_ceg && ev.cod_ceg !== plantCeg) return true;
            const tipo = String(ev.tipo_codigo || '').trim().toUpperCase();
            if (!MPP_ONLY_TYPES.has(tipo) || !mppTipos.includes(tipo)) return true;
            if (!ugNumbers.includes(Number(ev.ug))) return true;
            return ev.data_fim < windowStart || ev.data_inicio > windowEnd;
          });
        }

        const stamp = Date.now();
        const mapped = events
          .filter((ev) => ev.numeroUg != null)
          .map((ev, idx) => ({
            _uid: `mpp-${stamp}-${idx}`,
            cod_ceg: plantCeg,
            ug: String(ev.numeroUg),
            tipo_codigo: ev.tipo,
            campo_impacto: 'HDP',
            data_inicio: ev.start,
            data_fim: ev.end,
            classificacao: 'GUM',
            retorno_diario: false,
            horas_brutas: ev.horasBrutas,
            expurgada: false,
            expurgo_horas: 0,
            destino_expurgo: 'HRD',
            descricao: ev.tipo,
            auto_generated: true,
            fator_utilizacao: ev.fatorUtilizacao
          }));

        state.eventosSimulados.push(...mapped);
        markEventsDirty();

        // Expande o horizonte automaticamente se a janela de recálculo ultrapassar o horizonte atual
        const [by, bm] = mesDe(state.dados.mes_base).split('-').map(Number);
        const [wy, wm] = String(windowEnd).slice(0, 7).split('-').map(Number);
        const monthsNeeded = Math.max(1, (wy - by) * 12 + (wm - bm));
        if (monthsNeeded > state.horizonte) {
          state.horizonte = monthsNeeded;
          document.querySelector('#sim-horizonte').value = String(state.horizonte);
          populateEditMonthSelect();
        }

        const statusNotice = `${mapped.length} MPP(s) automática(s) aplicada(s) ao cenário (${mode === 'replace' ? 'substituindo MPPs oficiais na janela e mantendo demais manutenções' : 'mantendo manutenções existentes'}). Clique em "Salvar" para guardar.`;
        recalculateAndRender(statusNotice);
      },
      onSaveScenariosBatch: async ({ baseName, windowStart, windowEnd, tipos, mode, events }) => {
        const grouped = new Map();
        for (const ev of events) {
          if (!grouped.has(ev.plantId)) grouped.set(ev.plantId, []);
          grouped.get(ev.plantId).push(ev);
        }
        const [by, bm] = mesDe(state.dados.mes_base).split('-').map(Number);
        const [wy, wm] = String(windowEnd).slice(0, 7).split('-').map(Number);
        const horizonteMeses = Math.max(state.horizonte || 24, (wy - by) * 12 + (wm - bm));
        let savedCount = 0;

        for (const [plantId, plantEvents] of grouped.entries()) {
          const usinaMeta = (state.dados.usinas || []).find((u) => Number(u.plantId) === Number(plantId));
          const codCeg = usinaMeta?.cod_ceg || plantEvents[0]?.codCeg || null;
          const plantName = usinaMeta?.usina || plantEvents[0]?.plantName || `UHE ${plantId}`;
          const idRef = Number(usinaMeta?.id_referencia) || 0.95;
          const ugNumbers = [...new Set(plantEvents.map((e) => Number(e.numeroUg)).filter((n) => Number.isFinite(n)))];
          const mppExclusoes = mode === 'replace' && codCeg
            ? [{ cod_ceg: codCeg, ugs: ugNumbers, tipos, inicio: windowStart, fim: windowEnd }]
            : [];
          const scenarioName = grouped.size > 1 ? `${baseName} — ${plantName}`.slice(0, 100) : baseName.slice(0, 100);
          const payload = {
            nome: scenarioName,
            descricao: `Recálculo automático MPP (${tipos.join(', ')}) de ${fmtDia(windowStart)} a ${fmtDia(windowEnd)} · Modo: ${mode === 'replace' ? 'Substituir' : 'Manter'}`,
            plantId: Number(plantId),
            cod_ceg: codCeg,
            mes_base: state.dados.mes_base,
            horizonte_meses: horizonteMeses,
            id_referencia: idRef,
            config: {
              cod_ceg: codCeg,
              idRefPct: Number((idRef * 100).toFixed(3)),
              incluirPlano: true,
              aplicarExpurgos: state.aplicarExpurgos,
              edicoesManuais: {},
              mppExclusoes
            },
            eventos: plantEvents
              .filter((ev) => ev.numeroUg != null)
              .map((ev) => ({
                ug: String(ev.numeroUg),
                ugs: [Number(ev.numeroUg)],
                inicio: ev.start,
                termino: ev.end,
                retorno_diario: false,
                horas_brutas: ev.horasBrutas,
                expurgada: false,
                expurgo_horas: 0,
                destino_expurgo: 'HRD',
                campo_impacto: 'HDP',
                tipo: 'HDP',
                tipo_id: ev.typeId || null,
                tipo_codigo: ev.tipo,
                estagio: 'Auto (MPP)',
                classificacao: 'GUM',
                descricao: ev.tipo
              }))
          };
          const res = await sendJson('/api/fid-simulator/scenarios', 'POST', payload);
          assertScenarioPersisted(res);
          savedCount += 1;
        }
        await refreshScenarioCount();
        return { savedCount };
      }
    });
  });

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  });

  document.querySelector('#btn-open-event').addEventListener('click', () => {
    closeAllHeaderMenus();
    openEventModal(null);
  });
  document.querySelector('#btn-menu-event')?.addEventListener('click', () => {
    closeAllHeaderMenus();
    openEventModal(null);
  });
  document.querySelector('#btn-open-bulk-events').addEventListener('click', () => {
    closeAllHeaderMenus();
    openBulkEventsModal();
  });
  document.querySelector('#btn-panel-bulk-events').addEventListener('click', openBulkEventsModal);

  document.querySelector('#bulk-usina').addEventListener('change', (e) => {
    loadBulkPlant(e.target.value);
  });
  document.querySelector('#bulk-tipo-filtro').addEventListener('change', (e) => {
    bulkState.tipoFiltro = e.target.value;
    setBulkFeedback('');
    renderBulkPlantMeta(bulkState.ceg);
    renderBulkTable();
  });
  document.querySelector('#bulk-ug-filtro').addEventListener('change', (e) => {
    bulkState.ugFiltro = e.target.value;
    setBulkFeedback('');
    renderBulkTable();
  });
  ['#bulk-inicio-filtro', '#bulk-fim-filtro'].forEach((selector) => {
    document.querySelector(selector).addEventListener('change', (e) => {
      const inicio = document.querySelector('#bulk-inicio-filtro');
      const fim = document.querySelector('#bulk-fim-filtro');
      if (inicio.value && fim.value && inicio.value > fim.value) {
        if (e.target === inicio) fim.value = inicio.value;
        else inicio.value = fim.value;
      }
      bulkState.dataInicioFiltro = inicio.value;
      bulkState.dataFimFiltro = fim.value;
      inicio.max = fim.value;
      fim.min = inicio.value;
      setBulkFeedback('');
      renderBulkTable();
    });
  });
  document.querySelector('#btn-bulk-clear-filters').addEventListener('click', () => {
    resetBulkFilters();
    setBulkFeedback('');
    renderBulkPlantMeta(bulkState.ceg);
    renderBulkTable();
  });
  const bulkSearchInput = document.querySelector('#bulk-search-filtro');
  if (bulkSearchInput) {
    bulkSearchInput.addEventListener('input', (e) => {
      bulkState.searchFiltro = e.target.value;
      clearTimeout(bulkSearchTimer);
      bulkSearchTimer = setTimeout(() => {
        bulkSpreadsheet?.finishEditing();
        setBulkFeedback('');
        renderBulkTable();
      }, 150);
    });
    bulkSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(bulkSearchTimer);
        bulkSearchTimer = null;
        bulkState.searchFiltro = e.target.value;
        bulkSpreadsheet?.finishEditing();
        setBulkFeedback('');
        renderBulkTable();
      } else if (e.key === 'Escape' && e.target.value) {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(bulkSearchTimer);
        bulkSearchTimer = null;
        e.target.value = '';
        bulkState.searchFiltro = '';
        bulkSpreadsheet?.finishEditing();
        setBulkFeedback('');
        renderBulkTable();
      }
    });
  }
  document.querySelector('#btn-bulk-add-row').addEventListener('click', () => {
    if (!bulkState.ceg) return;
    const rows = getBulkRows(bulkState.ceg);
    if (rows.length === 1 && rows[0]._isDefaultPlaceholder) {
      rows[0]._isDefaultPlaceholder = false;
    }
    const visible = getVisibleBulkRows(bulkState.ceg);
    const last = visible[visible.length - 1];
    rows.push(createDefaultBulkRow(
      bulkState.ceg,
      last ? { ...last, tipo_codigo: bulkState.tipoFiltro || last.tipo_codigo || '', descricao: '' } : null
    ));
    bulkState.touchedCegs.add(bulkState.ceg);
    setBulkFeedback('');
    renderBulkTable({ preserveScroll: true });
    if (bulkSpreadsheet?.rows.length) {
      bulkSpreadsheet.ensureRowVisible(bulkSpreadsheet.rows.length - 1);
    }
  });
  document.querySelector('#btn-bulk-import-plan').addEventListener('click', importPlanIntoBulk);
  document.querySelector('#btn-bulk-export-excel').addEventListener('click', () => void exportBulkExcel());
  document.querySelector('#btn-bulk-import-excel').addEventListener('click', () => {
    const fileInput = document.querySelector('#bulk-excel-file');
    fileInput.value = '';
    fileInput.click();
  });
  document.querySelector('#bulk-excel-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) void importBulkExcel(file);
  });
  document.querySelector('#btn-bulk-toggle-paste').addEventListener('click', () => {
    const box = document.querySelector('#bulk-paste-box');
    box.hidden = !box.hidden;
    if (!box.hidden) document.querySelector('#bulk-paste-input').focus();
  });
  document.querySelector('#btn-bulk-close-paste').addEventListener('click', () => {
    document.querySelector('#bulk-paste-box').hidden = true;
  });
  document.querySelector('#btn-bulk-parse-paste').addEventListener('click', () => {
    const raw = document.querySelector('#bulk-paste-input').value;
    if (!raw.trim()) {
      setBulkFeedback('Cole ao menos uma linha antes de importar.', 'error');
      return;
    }
    const { imported, errors } = parsePastedBulkRows(raw, bulkState.ceg);
    if (imported.length) {
      const rows = getBulkRows(bulkState.ceg);
      if (rows.length === 1 && rows[0]._isDefaultPlaceholder) rows.length = 0;
      rows.push(...imported);
      bulkState.touchedCegs.add(bulkState.ceg);
      renderBulkTable();
      document.querySelector('#bulk-paste-input').value = '';
      if (!errors.length) document.querySelector('#bulk-paste-box').hidden = true;
    }
    if (errors.length) {
      setBulkFeedback(
        `${imported.length} linha(s) importada(s). Avisos: ${errors.slice(0, 3).join(' ')}${errors.length > 3 ? ` (+${errors.length - 3})` : ''}`,
        'error'
      );
    } else {
      setBulkFeedback(`${imported.length} linha(s) importada(s) com sucesso.`, 'success');
    }
  });
  document.querySelector('#btn-bulk-clear').addEventListener('click', () => {
    if (!bulkState.ceg) return;
    bulkState.draftsByCeg.set(bulkState.ceg, []);
    bulkState.touchedCegs.add(bulkState.ceg);
    setBulkFeedback('');
    renderBulkTable();
  });
  document.querySelector('#btn-bulk-apply').addEventListener('click', () => applyBulkEvents({ openSaveAfter: false }));
  document.querySelector('#btn-bulk-apply-save').addEventListener('click', () => applyBulkEvents({ openSaveAfter: true }));

  const syncEventStartAndDuration = () => {
    const iniEl = document.querySelector('#ev-inicio');
    const fimEl = document.querySelector('#ev-fim');
    if (iniEl?.value && fimEl?.value && fimEl.value < iniEl.value) {
      fimEl.value = iniEl.value;
    }
    updateEventDuration();
  };
  ['#ev-inicio', '#ev-fim', '#ev-retorno'].forEach((sel) => {
    const handler = sel === '#ev-inicio' ? syncEventStartAndDuration : updateEventDuration;
    document.querySelector(sel).addEventListener('input', handler);
    document.querySelector(sel).addEventListener('change', handler);
  });
  ['#ev-campo', '#ev-classificacao', '#ev-horas-brutas', '#ev-expurgo'].forEach((sel) => {
    document.querySelector(sel).addEventListener('input', updateEventPreview);
    document.querySelector(sel).addEventListener('change', updateEventPreview);
  });

  document.querySelector('#form-sim-event').addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      const ev = readEventForm();
      resumirManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
      if (state.editingEventUid) {
        state.eventosSimulados = state.eventosSimulados.map((item) => (item._uid === state.editingEventUid ? ev : item));
      } else {
        state.eventosSimulados.push(ev);
      }
      state.editingEventUid = null;
      markEventsDirty();
      document.querySelector('#modal-sim-event').close();
      recalculateAndRender();
    } catch (err) {
      document.querySelector('#ev-preview').textContent = err.message;
    }
  });

  document.querySelector('#btn-open-scenarios').addEventListener('click', () => {
    closeAllHeaderMenus();
    void openScenariosModal();
  });

  document.querySelector('#sc-filter-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scope]');
    if (!btn) return;
    state.scenariosScope = btn.dataset.scope || 'all';
    document.querySelectorAll('#sc-filter-tabs .sim-seg').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    renderScenariosTable();
  });

  document.querySelector('#sc-view-mode')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-view]');
    if (!btn) return;
    state.scenariosViewMode = btn.dataset.view === 'list' ? 'list' : 'tree';
    document.querySelectorAll('#sc-view-mode .sim-seg').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    renderScenariosTable();
  });

  document.querySelector('#btn-sc-toggle-all')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    if (btn.dataset.action === 'expand') {
      state.scenariosCollapsedGroups.clear();
    } else {
      const idxData = getDataIndex();
      (state.cenariosCache || []).forEach((sc) => {
        const usina = (sc.cod_ceg ? idxData.usinasByCeg.get(sc.cod_ceg) : null)
          || (sc.plantId != null ? idxData.usinasByPlantId.get(Number(sc.plantId)) : null)
          || null;
        const key = usina?.cod_ceg || sc.cod_ceg || (sc.plantId != null ? `plant:${sc.plantId}` : (sc.uheNome || '__portfolio__'));
        state.scenariosCollapsedGroups.add(key);
      });
    }
    renderScenariosTable();
  });

  let scSearchTimer = null;
  document.querySelector('#sc-search')?.addEventListener('input', (e) => {
    state.scenariosSearch = e.target.value;
    clearTimeout(scSearchTimer);
    scSearchTimer = setTimeout(() => renderScenariosTable(), 120);
  });

  document.querySelector('#btn-open-save').addEventListener('click', () => {
    closeAllHeaderMenus();
    void saveActiveScenarioDirectly();
  });
  document.querySelector('#btn-menu-save-current')?.addEventListener('click', () => {
    closeAllHeaderMenus();
    void saveActiveScenarioDirectly();
  });
  document.querySelector('#btn-menu-save-as')?.addEventListener('click', () => {
    closeAllHeaderMenus();
    openSaveScenarioModal('save-as');
  });
  document.querySelector('#btn-menu-export-json')?.addEventListener('click', exportCurrentScenarioJson);
  document.querySelector('#btn-menu-save-meta')?.addEventListener('click', () => {
    closeAllHeaderMenus();
    if (state.cenarioAtivo?.id && state.cenarioAtivo.isOwner !== false) {
      openEditScenarioMetaModal(state.cenarioAtivo, { reopenScenariosAfter: false });
    }
  });
  document.querySelector('#btn-menu-share-active')?.addEventListener('click', () => {
    closeAllHeaderMenus();
    if (state.cenarioAtivo?.id && state.cenarioAtivo.isOwner !== false) {
      void openShareModal(state.cenarioAtivo, { reopenScenariosAfter: false });
    }
  });
  document.querySelector('#btn-save-as-copy')?.addEventListener('click', () => {
    openSaveScenarioModal('save-as');
  });

  document.querySelector('#modal-save-scenario')?.addEventListener('close', () => {
    const shouldReopen = state.saveModalMode === 'edit-meta' && state.reopenScenariosAfterMeta;
    state.reopenScenariosAfterMeta = false;
    state.editingScenarioMeta = null;
    if (shouldReopen) void openScenariosModal();
  });

  document.querySelector('#form-save-scenario').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.savingScenario) return;
    const feedback = document.querySelector('#sc-save-feedback');
    const confirmBtn = document.querySelector('#btn-confirm-save');

    if (state.saveModalMode === 'edit-meta') {
      const targetSc = state.editingScenarioMeta;
      if (!targetSc?.id) return;
      const nomeInput = document.querySelector('#sc-nome');
      const nome = nomeInput.value.trim();
      const descricao = document.querySelector('#sc-descricao').value.trim();
      if (!nome) {
        feedback.className = 'sim-feedback is-error';
        feedback.textContent = 'Informe o nome do cenário.';
        nomeInput.focus();
        return;
      }
      state.savingScenario = true;
      if (confirmBtn) confirmBtn.disabled = true;
      feedback.className = 'sim-feedback';
      feedback.textContent = 'Salvando alterações...';
      try {
        const res = await sendJson(`/api/fid-simulator/scenarios/${targetSc.id}/metadata`, 'PUT', { nome, descricao });
        const savedItem = assertScenarioPersisted(res, targetSc.id);
        const nextNome = savedItem.nome ?? nome;
        const nextDesc = savedItem.descricao ?? descricao;
        const nextAlt = savedItem.alterado_em ?? targetSc.alterado_em;

        state.cenariosCache = (state.cenariosCache || []).map((item) => (
          Number(item.id) === Number(targetSc.id)
            ? { ...item, nome: nextNome, descricao: nextDesc, alterado_em: nextAlt ?? item.alterado_em }
            : item
        ));
        if (state.cenarioAtivo?.id && Number(state.cenarioAtivo.id) === Number(targetSc.id)) {
          state.cenarioAtivo = {
            ...state.cenarioAtivo,
            nome: nextNome,
            descricao: nextDesc,
            alterado_em: nextAlt ?? state.cenarioAtivo.alterado_em
          };
          setActiveScenarioSubtitle();
        }
        if (!state.reopenScenariosAfterMeta) {
          void refreshScenarioCount();
        }
        feedback.className = 'sim-feedback is-success';
        feedback.textContent = 'Nome e descrição atualizados com sucesso.';
        setTimeout(() => {
          const dialog = document.querySelector('#modal-save-scenario');
          if (dialog?.open) dialog.close();
        }, 550);
      } catch (err) {
        feedback.className = 'sim-feedback is-error';
        feedback.textContent = err.message || 'Não foi possível atualizar o cenário.';
      } finally {
        state.savingScenario = false;
        if (confirmBtn) confirmBtn.disabled = false;
      }
      return;
    }

    state.savingScenario = true;
    clearSaveButtonFlash();
    updateButtonsState();
    if (confirmBtn) confirmBtn.disabled = true;
    feedback.className = 'sim-feedback';
    feedback.textContent = 'Salvando cenário...';
    try {
      const isUpdate = state.saveModalMode === 'update' && canEditActiveScenario();
      const expectedId = isUpdate ? state.cenarioAtivo.id : null;
      const nomeVal = document.querySelector('#sc-nome').value;
      const descVal = document.querySelector('#sc-descricao').value;
      const payload = isUpdate ? null : buildCurrentScenarioPayload(nomeVal, descVal);
      const res = isUpdate
        ? await collaboration.save(expectedId, () => buildCurrentScenarioPayload(nomeVal, descVal))
        : await sendJson('/api/fid-simulator/scenarios', 'POST', payload);
      const savedItem = assertScenarioPersisted(res, expectedId);
      if (isUpdate) {
        if (Number(state.cenarioAtivo?.id) !== Number(expectedId)) return;
        state.cenarioAtivo = { ...state.cenarioAtivo, ...savedItem };
      } else {
        state.cenarioAtivo = {
          ...payload,
          ...savedItem,
          isOwner: true,
          compartilhado_com: [],
          compartilhado_com_count: 0,
          compartilhado_comigo: false
        };
        connectScenario(state.cenarioAtivo);
      }
      setActiveScenarioSubtitle(isUpdate ? nomeVal.trim() : payload.nome);
      replaceScenarioUrl({ ceg: state.ceg, id: savedItem.id });
      if (state.saveErrorBannerActive) showBanner('');
      feedback.className = 'sim-feedback is-success';
      feedback.textContent = isUpdate
        ? 'Cenário atualizado com sucesso.'
        : 'Nova versão salva com sucesso (privada).';
      flashSaveButton('Salvo ✓');
      void refreshScenarioCount();
      setTimeout(() => document.querySelector('#modal-save-scenario').close(), 550);
    } catch (err) {
      clearSaveButtonFlash();
      updateButtonsState();
      feedback.className = 'sim-feedback is-error';
      feedback.textContent = err.message || 'Não foi possível salvar o cenário.';
    } finally {
      state.savingScenario = false;
      if (confirmBtn) confirmBtn.disabled = false;
    }
  });

  let shareSearchTimer = null;
  document.querySelector('#share-user-search')?.addEventListener('input', (e) => {
    shareState.search = e.target.value;
    clearTimeout(shareSearchTimer);
    shareSearchTimer = setTimeout(() => renderShareModalBody(), 120);
  });
  document.querySelector('#btn-share-select-visible')?.addEventListener('click', () => {
    for (const user of getFilteredShareUsers()) {
      if (!shareState.selectedPermissions.has(user.id)) shareState.selectedPermissions.set(user.id, 'leitura');
      shareState.selectedMeta.set(user.id, user);
    }
    renderShareModalBody();
  });
  document.querySelector('#btn-share-clear-all')?.addEventListener('click', () => {
    shareState.selectedPermissions.clear();
    renderShareModalBody();
  });
  document.querySelector('#btn-copy-share-link')?.addEventListener('click', async () => {
    const input = document.querySelector('#share-direct-link');
    const btn = document.querySelector('#btn-copy-share-link');
    if (!input?.value) return;
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      input.select();
      document.execCommand('copy');
    }
    if (btn) {
      const prev = btn.textContent;
      btn.textContent = 'Copiado ✓';
      setTimeout(() => { btn.textContent = prev; }, 1500);
    }
  });
  document.querySelector('#form-share-scenario')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sc = shareState.scenario;
    if (!sc?.id) return;
    const feedback = document.querySelector('#share-feedback');
    const confirmBtn = document.querySelector('#btn-confirm-share');
    feedback.className = 'sim-feedback';
    feedback.textContent = 'Salvando compartilhamento...';
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      const shares = [...shareState.selectedPermissions].map(([userId, permission]) => ({ userId, permission }));
      const res = await sendJson(`/api/fid-simulator/scenarios/${sc.id}/shares`, 'PUT', { shares });
      const updatedShares = res.item?.sharedWith || [];
      updateActiveShares(sc.id, updatedShares);
      await refreshScenarioCount();
      feedback.className = 'sim-feedback is-success';
      feedback.textContent = updatedShares.length
        ? `Compartilhado com ${updatedShares.length} pessoa(s).`
        : 'Cenário definido como privado (apenas você tem acesso).';
      setTimeout(() => {
        document.querySelector('#modal-share-scenario').close();
        if (shareState.reopenScenariosAfter) void openScenariosModal();
      }, 550);
    } catch (err) {
      feedback.className = 'sim-feedback is-error';
      feedback.textContent = err.message || 'Não foi possível salvar o compartilhamento.';
    } finally {
      if (confirmBtn) confirmBtn.disabled = false;
    }
  });

  document.querySelector('#btn-open-commit').addEventListener('click', () => {
    closeAllHeaderMenus();
    openCommitModal();
  });

  document.querySelector('#form-commit-planning').addEventListener('submit', async (e) => {
    e.preventDefault();
    const feedback = document.querySelector('#commit-feedback');
    const confirmBtn = document.querySelector('#btn-confirm-commit');
    const typeId = Number(document.querySelector('#commit-type-id').value);
    const tiposByCode = new Map((state.dados?.tipos_manutencao || []).map((t) => [String(t.code || '').trim().toUpperCase(), Number(t.id)]));
    const ugs = getSelectedUgs();
    const ugByStr = new Map(ugs.map((g) => [String(g.ug), g]));
    const events = state.eventosSimulados.filter((ev) => (!ev.cod_ceg || ev.cod_ceg === state.ceg) && ev.ug !== 'ALL');
    if (confirmBtn) confirmBtn.disabled = true;
    try {
      const selected = [...document.querySelectorAll('#commit-events-body input[type="checkbox"]:checked')]
        .map((chk) => events[Number(chk.dataset.eventIndex)])
        .filter(Boolean)
        .map((ev) => {
          const matchedUg = ugByStr.get(String(ev.ug));
          if (!matchedUg?.unitId) return null;
          const preview = resumirManutencaoSimulada(ev, { aplicarExpurgos: state.aplicarExpurgos });
          const explicitHoras = optionalHours(ev.horas_brutas);
          const horasBrutas = explicitHoras !== undefined ? explicitHoras : preview.horas_brutas;
          const resolvedTypeId = tiposByCode.get(String(ev.tipo_codigo || '').trim().toUpperCase()) || typeId;
          const desc = String(ev.descricao || 'Manutenção simulada (FID)').trim() || 'Manutenção simulada (FID)';
          return {
            unitId: matchedUg.unitId,
            typeId: resolvedTypeId,
            start: ev.data_inicio,
            end: ev.data_fim,
            classification: ev.classificacao || 'GUM',
            horasBrutas,
            expurgoHoras: preview.expurgo_horas,
            retornoDiario: Boolean(ev.retorno_diario),
            description: desc.slice(0, 150),
            fullDescription: desc,
            legend: ev.tipo_codigo || 'SIM-FID',
            autoGenerated: Boolean(ev.auto_generated),
            fatorUtilizacao: ev.fator_utilizacao ?? null
          };
        })
        .filter(Boolean);
      if (!selected.length) {
        feedback.className = 'sim-feedback is-error';
        feedback.textContent = 'Marque ao menos um evento válido com UG mapeada no SQL Server.';
        return;
      }
      feedback.className = 'sim-feedback';
      feedback.textContent = `Gravando ${selected.length} evento(s) em PLAN_MANUTENCAO...`;
      const res = await sendJson('/api/fid-simulator/commit-planning', 'POST', { events: selected });
      const ids = Array.isArray(res.createdIds) ? res.createdIds : [];
      const idsSummary = ids.length <= 10
        ? ids.join(', ')
        : `${ids[0]} a ${ids[ids.length - 1]}`;
      feedback.className = 'sim-feedback is-success';
      feedback.textContent = `${res.total} evento(s) gravado(s) no planejamento oficial${idsSummary ? ` (IDs: ${idsSummary})` : ''}.`;
      await loadData();
    } catch (err) {
      feedback.className = 'sim-feedback is-error';
      feedback.textContent = err.message;
    } finally {
      if (confirmBtn) confirmBtn.disabled = false;
    }
  });

  document.querySelector('.sim-projection-panel')?.addEventListener('toggle', (e) => {
    if (e.currentTarget?.open && state.projectionTableDirty) {
      renderProjectionTable({ force: true });
    }
  });

  window.addEventListener('themechange', () => {
    paletteCache = { dark: null, value: null };
    state.lastRenderedMetric = null;
    renderCharts();
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => state.chartFid?.resize(), 120);
  });
}

async function init() {
  replaceLocalIcons();
  const initialParams = new URLSearchParams(window.location.search);
  const initialContext = scenarioContext(initialParams);
  if (initialContext.draft) state.pendingScenarioDraft = initialContext;
  state.ceg = initialParams.get('ceg') || state.ceg;
  const urlScenario = initialParams.get('scenario');
  if (urlScenario && /^\d+$/.test(urlScenario.trim())) {
    state.pendingScenarioUrlId = Number(urlScenario.trim());
  }
  state.chartFid = initEnhancedChart('#sim-chart-fid');
  bindEvents();
  try {
    const dataPrefetch = getJson('/api/fid-simulator/data?lazySager=1').catch(() => null);
    const scenariosPrefetch = getJson('/api/fid-simulator/scenarios').catch(() => null);
    const urlScenarioPrefetch = state.pendingScenarioUrlId
      ? getJson(`/api/fid-simulator/scenarios/${state.pendingScenarioUrlId}`).catch(() => null)
      : Promise.resolve(null);
    state.canExportScenario = canExportFidScenario(await initializeAuthenticatedPage());
    state.canSaveScenario = canAccess('ENGENHARIA', 'SALVAR_CENARIO', null, 'SIMULADOR_FID');
    state.canCommitProduction = canAccess('ENGENHARIA', 'GRAVAR_PRODUCAO', null, 'SIMULADOR_FID');
    const [prefetched, prefetchedScenarios, prefetchedUrlScenario] = await Promise.all([
      dataPrefetch,
      scenariosPrefetch,
      urlScenarioPrefetch
    ]);
    if (prefetched) {
      state.dados = prefetched;
      await loadData(prefetched, { prefetchedScenarios, prefetchedUrlScenario });
    } else {
      await loadData(null, { prefetchedScenarios, prefetchedUrlScenario });
    }
  } catch (error) {
    showBanner(error.message || 'Não foi possível carregar o Simulador FID.', 'error');
  }
}

init();
