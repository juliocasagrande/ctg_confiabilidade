import { getJson } from './api.js';
import { initializeAuthenticatedPage, canAccess } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';
import { resumirManutencaoSimulada } from './fid-engine.mjs?v=20261202-4';
import { attachGanttDrag, diffIsoDays, formatDatePtBr } from './gantt-drag.mjs?v=20261203-1';
import {
  normalizeScenario,
  evaluateScenarioProjection,
  listScenarioVisibleMaintenances,
  buildScenarioSavePayload,
  getUgsForCeg,
  findUsinaInData,
  formatDateBr,
  formatMonthBr
} from './fid-scenario-model.mjs';

const state = {
  dados: null,
  catalogScenarios: [],
  scenario: null,
  savedSignature: '',
  baselineEval: null,
  currentEval: null,
  activeView: 'gantt',
  year: new Date().getFullYear(),
  filterUg: '',
  filterType: '',
  filterOrigin: '',
  filterSearch: '',
  editingContext: null,
  pendingReschedule: null,
  saving: false,
  toastTimer: null
};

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

function showToast(message) {
  const toast = document.querySelector('#sp-toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 3000);
}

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
      ug: ev.ug,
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

function isDirty() {
  return Boolean(state.scenario && scenarioSignature(state.scenario) !== state.savedSignature);
}

function canEditCurrentScenario() {
  if (!state.scenario) return false;
  return state.scenario.isOwner !== false
    && canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', state.scenario.plantId, 'SIMULADOR_FID');
}

function canSaveCopy() {
  if (!state.scenario) return false;
  return canAccess('PLANEJAMENTO', 'SALVAR_CENARIO', state.scenario.plantId, 'SIMULADOR_FID');
}

async function sendJson(url, method, body) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}`);
  return data;
}

function originColor(item) {
  if (item.origin === 'official') return '#64748b';
  if (item.origin === 'auto_mpp') return '#2db5ac';
  if (item.campo_impacto === 'HDF') return '#ec4023';
  if (item.campo_impacto === 'HEDP' || item.campo_impacto === 'HEDF') return '#f59721';
  return '#005bac';
}

function originLabel(item) {
  if (item.origin === 'official') return 'Plano Oficial';
  if (item.origin === 'auto_mpp') return 'Auto (MPP)';
  return 'Simulado';
}

function typePattern(code) {
  const sum = [...String(code || '')].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const patterns = [
    'none',
    'repeating-linear-gradient(135deg, rgba(255,255,255,.26) 0 3px, transparent 3px 8px)',
    'repeating-linear-gradient(90deg, rgba(255,255,255,.22) 0 2px, transparent 2px 7px)',
    'radial-gradient(circle at 3px 3px, rgba(255,255,255,.32) 1px, transparent 1.5px)',
    'repeating-linear-gradient(45deg, transparent 0 5px, rgba(0,0,0,.16) 5px 7px)'
  ];
  return patterns[sum % patterns.length];
}

function dayOffset(date, year) {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.UTC(year, 0, 1)) / 86400000);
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
  }
}

function populateFilterOptions(allItems) {
  const sc = state.scenario;
  if (!sc) return;

  // Anos disponíveis (base .. horizonte + anos dos eventos)
  const years = new Set();
  const baseYear = Number(String(state.dados?.mes_base || new Date().toISOString().slice(0, 7)).slice(0, 4));
  const horizYears = Math.ceil((sc.horizonte_meses || 24) / 12) + 1;
  for (let y = baseYear - 1; y <= baseYear + Math.max(5, horizYears); y += 1) {
    years.add(y);
  }
  allItems.forEach((it) => {
    if (it.data_inicio) years.add(Number(it.data_inicio.slice(0, 4)));
    if (it.data_fim) years.add(Number(it.data_fim.slice(0, 4)));
  });
  const sortedYears = [...years].filter(Number.isFinite).sort((a, b) => a - b);
  if (!sortedYears.includes(state.year)) {
    state.year = sortedYears.includes(new Date().getFullYear()) ? new Date().getFullYear() : sortedYears[0];
  }
  const yearSel = document.querySelector('#sp-filter-year');
  yearSel.replaceChildren(...sortedYears.map((y) => new Option(String(y), String(y))));
  yearSel.value = String(state.year);

  const ugs = getUgsForCeg(state.dados, sc.cod_ceg);
  const ugSel = document.querySelector('#sp-filter-ug');
  const prevUg = state.filterUg;
  ugSel.replaceChildren(
    new Option('Todas as UGs', ''),
    new Option('Todas UGs (evento global)', 'ALL'),
    ...ugs.map((g) => new Option(g.unitName || `UG${String(g.ug).padStart(2, '0')}`, String(g.ug)))
  );
  ugSel.value = [...ugSel.options].some((o) => o.value === prevUg) ? prevUg : '';
  state.filterUg = ugSel.value;

  const typeSel = document.querySelector('#sp-filter-type');
  const prevType = state.filterType;
  const distinctTypes = [...new Set(allItems.map((it) => it.tipo_codigo).filter(Boolean))].sort();
  typeSel.replaceChildren(
    new Option('Todos os tipos', ''),
    ...distinctTypes.map((t) => new Option(t, t))
  );
  typeSel.value = [...typeSel.options].some((o) => o.value === prevType) ? prevType : '';
  state.filterType = typeSel.value;
}

function getFilteredMaintenances(allItems) {
  const yearStart = `${state.year}-01-01`;
  const yearEnd = `${state.year}-12-31`;
  const term = state.filterSearch.trim().toLowerCase();

  return allItems.filter((item) => {
    if (!item.data_inicio || item.data_fim < yearStart || item.data_inicio > yearEnd) return false;
    if (state.filterUg && item.ug !== state.filterUg) return false;
    if (state.filterType && item.tipo_codigo !== state.filterType) return false;
    if (state.filterOrigin && item.origin !== state.filterOrigin) return false;
    if (term) {
      const hay = `${item.ugLabel} ${item.tipo_codigo} ${item.campo_impacto} ${item.classificacao} ${item.descricao} ${originLabel(item)}`.toLowerCase();
      if (!hay.includes(term)) return false;
    }
    return true;
  });
}

function updateHeaderAndButtons() {
  const sc = state.scenario;
  if (!sc) return;

  const usina = findUsinaInData(state.dados, { codCeg: sc.cod_ceg, plantId: sc.plantId });
  const sub = document.querySelector('#sp-scenario-subtitle');
  const accessLabel = sc.compartilhado_comigo
    ? `Compartilhado por ${sc.criado_por || 'colega'} (somente leitura — salve uma cópia para editar)`
    : 'Cenário próprio (edições isoladas do Plano Oficial)';
  sub.textContent = `${usina?.usina || sc.uheNome || 'UHE'} · Horizonte ${sc.horizonte_meses} meses · ${accessLabel}`;

  document.querySelector('#sp-link-simulator').href = `/fid-simulator.html?scenario=${sc.id}`;
  document.querySelector('#sp-link-compare').href = `/fid-compare.html?scenario=${sc.id}`;
  document.querySelector('#sp-nav-compare').href = `/fid-compare.html?scenario=${sc.id}`;

  const dirty = isDirty();
  document.querySelector('#sp-dirty-pill').hidden = !dirty;
  document.querySelector('#btn-sp-discard').hidden = !dirty;

  const canSave = canEditCurrentScenario();
  const saveBtn = document.querySelector('#btn-sp-save');
  saveBtn.hidden = !canSave;
  saveBtn.disabled = !dirty || state.saving;

  const copyBtn = document.querySelector('#btn-sp-save-as');
  copyBtn.hidden = !canSaveCopy();
  copyBtn.disabled = state.saving;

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

function renderLegends(items) {
  document.querySelector('#sp-origin-legend').innerHTML = [
    { label: 'Simulado HDP', color: '#005bac' },
    { label: 'Simulado HDF', color: '#ec4023' },
    { label: 'Restrição HEDP/HEDF', color: '#f59721' },
    { label: 'Auto MPP', color: '#2db5ac' },
    { label: 'Plano Oficial (herdado)', color: '#64748b' }
  ].map((s) => `<span><i class="legend-color" style="--status-color:${s.color}"></i>${s.label}</span>`).join('');

  const usedTypes = [...new Set(items.map((it) => it.tipo_codigo).filter(Boolean))].sort();
  document.querySelector('#sp-type-legend').innerHTML = usedTypes.length
    ? usedTypes.map((t) => `<span><i class="type-sample" style="--type-pattern:${typePattern(t)}"></i>${escapeHtml(t)}</span>`).join('')
    : '<span>Os tipos de manutenção são diferenciados por textura nas barras.</span>';
}

function renderSummary(items) {
  const simCount = items.filter((i) => i.origin !== 'official').length;
  const offCount = items.filter((i) => i.origin === 'official').length;
  const totalHours = items.reduce((s, i) => s + (Number(i.horas_brutas) || 0), 0);
  document.querySelector('#sp-summary').innerHTML =
    `<strong>${items.length}</strong> manutenç${items.length === 1 ? 'ão' : 'ões'} em ${state.year} · Simulado: <strong>${simCount}</strong> · Oficial herdado: <strong>${offCount}</strong> · Total: <strong>${fmtHours(totalHours)}</strong>`;
}

function ganttTooltipContent(item) {
  return `<strong>${escapeHtml(item.descricao || item.tipo_codigo)}</strong>
    <span><b>UG:</b> ${escapeHtml(item.ugLabel)}</span>
    <span><b>Origem:</b> ${escapeHtml(originLabel(item))}</span>
    <span><b>Tipo / Parâmetro:</b> ${escapeHtml(item.tipo_codigo)} (${escapeHtml(item.campo_impacto)})</span>
    <span><b>Classificador ONS:</b> ${escapeHtml(item.classificacao || 'GUM')}</span>
    <span><b>Período:</b> ${formatDateBr(item.data_inicio)} a ${formatDateBr(item.data_fim)} (${item.duracao_dias} d)</span>
    <span><b>Horas:</b> Brutas ${fmtHours(item.horas_brutas)} · Expurgo ${fmtHours(item.expurgo_horas)} · Líquido ${fmtHours(item.indisponibilidade_horas)}</span>
    <small>Clique para editar ou arraste a barra para reprogramar as datas neste cenário.</small>`;
}

function bindGanttTooltips(container, itemsByKey) {
  let tooltip = document.querySelector('#gantt-tooltip');
  if (!tooltip) {
    tooltip = document.createElement('div');
    tooltip.id = 'gantt-tooltip';
    tooltip.className = 'gantt-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    document.body.appendChild(tooltip);
  }
  let activeKey = null;
  let cachedW = 0;
  let cachedH = 0;

  const position = (x, y) => {
    const gap = 12;
    const left = x + gap + cachedW > window.innerWidth ? Math.max(8, x - cachedW - gap) : x + gap;
    const top = y + gap + cachedH > window.innerHeight ? Math.max(8, y - cachedH - gap) : y + gap;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  const hide = () => {
    activeKey = null;
    tooltip.classList.remove('visible');
  };

  const show = (item, x, y) => {
    if (activeKey !== item.key) {
      activeKey = item.key;
      tooltip.innerHTML = ganttTooltipContent(item);
      tooltip.classList.add('visible');
      const rect = tooltip.getBoundingClientRect();
      cachedW = rect.width;
      cachedH = rect.height;
    }
    position(x, y);
  };

  container.querySelectorAll('[data-sp-item-key]').forEach((bar) => {
    const item = itemsByKey.get(bar.dataset.spItemKey);
    if (!item) return;
    bar.addEventListener('mouseenter', (e) => show(item, e.clientX, e.clientY));
    bar.addEventListener('mousemove', (e) => position(e.clientX, e.clientY), { passive: true });
    bar.addEventListener('mouseleave', hide);
    bar.addEventListener('focus', () => {
      const r = bar.getBoundingClientRect();
      show(item, r.left + r.width / 2, r.bottom);
    });
    bar.addEventListener('blur', hide);
  });
  container.onscroll = hide;
}

function renderGantt(items) {
  const container = document.querySelector('#sp-gantt-container');
  document.querySelector('#sp-gantt-title').textContent = `${state.scenario.nome} — ${state.year}`;

  if (!items.length) {
    container.innerHTML = '<div class="view-message">Nenhuma manutenção encontrada para os filtros selecionados neste ano.</div>';
    return;
  }

  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const daysInYear = (Date.UTC(state.year + 1, 0, 1) - Date.UTC(state.year, 0, 1)) / 86400000;
  const now = new Date();
  const todayPercent = now.getUTCFullYear() === state.year
    ? Math.max(0, Math.min(100, (dayOffset(now.toISOString().slice(0, 10), state.year) / daysInYear) * 100))
    : -1;

  const groups = new Map();
  items.forEach((item) => {
    const key = item.ug === 'ALL' ? '0:ALL' : `${String(item.ugOrder).padStart(4, '0')}:${item.ug}`;
    if (!groups.has(key)) groups.set(key, { ugLabel: item.ugLabel, items: [] });
    groups.get(key).items.push(item);
  });
  const sortedGroups = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map((e) => e[1]);

  container.innerHTML = `<div class="gantt">
    <div class="gantt-head"><div class="gantt-label-head">Unidade Geradora</div><div class="gantt-months">${months.map((m) => `<span>${m}</span>`).join('')}</div></div>
    ${sortedGroups.map((group) => {
      const bars = group.items.slice().sort((a, b) => b.duracao_dias - a.duracao_dias).map((item) => {
        const startDay = Math.max(0, dayOffset(item.data_inicio, state.year));
        const endDay = Math.min(daysInYear - 1, dayOffset(item.data_fim, state.year));
        const left = (startDay / daysInYear) * 100;
        const width = ((Math.max(endDay - startDay + 1, 1)) / daysInYear) * 100;
        return `<button class="gantt-bar gantt-grouped-bar${item.origin === 'auto_mpp' ? ' gantt-bar-auto' : ''}" type="button" data-sp-edit="${escapeHtml(item.key)}" data-sp-item-key="${escapeHtml(item.key)}" data-gantt-draggable="1" style="--start:${left}%;--width:${width}%;--status-color:${originColor(item)};--type-pattern:${typePattern(item.tipo_codigo)}" aria-label="${escapeHtml(`${item.ugLabel} — ${item.tipo_codigo} — ${formatDateBr(item.data_inicio)} a ${formatDateBr(item.data_fim)}`)}"></button>`;
      }).join('');
      return `<div class="gantt-row gantt-grouped-row">
        <div class="gantt-label"><strong>${escapeHtml(group.ugLabel)}</strong><span>${group.items.length} manutenç${group.items.length === 1 ? 'ão' : 'ões'}</span></div>
        <div class="gantt-track">${todayPercent >= 0 ? `<i class="gantt-today" style="--today:${todayPercent}%" title="Hoje"></i>` : ''}${bars}</div>
      </div>`;
    }).join('')}
  </div>`;

  const itemsByKey = new Map(items.map((it) => [it.key, it]));
  bindGanttTooltips(container, itemsByKey);
  attachGanttDrag({
    container,
    year: state.year,
    getItem: (bar) => {
      const it = itemsByKey.get(bar.dataset.spItemKey);
      return it ? { ...it, start: it.data_inicio, end: it.data_fim } : null;
    },
    onDrop: openScenarioRescheduleModal
  });
}

function renderTable(items) {
  const tbody = document.querySelector('#sp-table-body');
  document.querySelector('#sp-table-title').textContent = `Manutenções de ${state.scenario.nome} em ${state.year}`;

  if (!items.length) {
    tbody.innerHTML = '<tr><td colspan="8" class="view-message">Nenhuma manutenção encontrada para os filtros selecionados neste ano.</td></tr>';
    return;
  }

  tbody.innerHTML = items.map((item) => `
    <tr>
      <td><strong>${escapeHtml(item.ugLabel)}</strong></td>
      <td><span class="status-pill-planning" style="--status-color:${originColor(item)}">${escapeHtml(originLabel(item))}</span></td>
      <td><strong>${escapeHtml(item.tipo_codigo)}</strong><br /><small>${escapeHtml(item.campo_impacto)}${item.retorno_diario ? ' · 12h/dia' : ''}</small></td>
      <td>${formatDateBr(item.data_inicio)}<br />${formatDateBr(item.data_fim)}</td>
      <td><span>${item.duracao_dias} dia${item.duracao_dias === 1 ? '' : 's'}</span><br /><small>${fmtHours(item.horas_brutas)} · Líq. ${fmtHours(item.indisponibilidade_horas)}</small></td>
      <td>${escapeHtml(item.classificacao || 'GUM')}${item.expurgo_horas > 0 ? `<br /><small>Exp: ${fmtHours(item.expurgo_horas)}</small>` : ''}</td>
      <td><span class="planning-observation" title="${escapeHtml(item.descricao || '—')}">${escapeHtml(item.descricao || '—')}</span></td>
      <td>
        <div class="table-actions">
          <button class="icon-action" type="button" data-sp-edit="${escapeHtml(item.key)}" title="Editar no cenário"><i data-local-icon="pencil-square"></i></button>
          <button class="icon-action" type="button" data-sp-dup="${escapeHtml(item.key)}" title="Duplicar no cenário"><i data-local-icon="plus"></i></button>
          <button class="icon-action danger" type="button" data-sp-remove="${escapeHtml(item.key)}" title="Remover deste cenário"><i data-local-icon="clock-alert"></i></button>
        </div>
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

  const allItems = listScenarioVisibleMaintenances(state.dados, sc, { includeOfficial: true });
  populateFilterOptions(allItems);
  const filteredItems = getFilteredMaintenances(allItems);

  updateHeaderAndButtons();
  renderImpactKpis(filteredItems);
  renderLegends(filteredItems);
  renderSummary(filteredItems);
  renderGantt(filteredItems);
  renderTable(filteredItems);

  if (sc.compartilhado_comigo) {
    showBanner(`Cenário compartilhado por ${sc.criado_por || 'colega'}. Você pode simular ajustes livremente e clicar em "Salvar como cópia" para guardar sua própria versão.`, 'warning');
  } else {
    showBanner('');
  }
}

function updateModalHoursControl() {
  const form = document.querySelector('#form-sp-event');
  const inicio = form.elements.namedItem('data_inicio').value;
  const fim = form.elements.namedItem('data_fim').value;
  const retorno = form.elements.namedItem('retorno_diario').checked;
  const horasRaw = form.elements.namedItem('horas_brutas').value;
  const expRaw = form.elements.namedItem('expurgo_horas').value;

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

  try {
    const res = resumirManutencaoSimulada({
      data_inicio: inicio,
      data_fim: fim,
      retorno_diario: retorno,
      horas_brutas: horasRaw === '' ? undefined : Number(horasRaw),
      expurgada: Number(expRaw) > 0,
      expurgo_horas: Number(expRaw) || 0,
      destino_expurgo: form.elements.namedItem('destino_expurgo').value,
      campo_impacto: form.elements.namedItem('campo_impacto').value
    }, { aplicarExpurgos: true });

    totalEl.textContent = fmtHours(res.horas_brutas);
    metaEl.textContent = `${res.duracao_dias} dia${res.duracao_dias === 1 ? '' : 's'}${retorno ? ' · 12h/dia' : ''}`;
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

function computeRescheduledHours(item, newStart, newEnd) {
  const origDur = diffIsoDays(item.data_inicio, item.data_fim);
  const nextDur = diffIsoDays(newStart, newEnd);
  const rate = item.retorno_diario ? 12 : 24;
  let horasBrutas = Number(item.horas_brutas);
  if (nextDur !== origDur || !Number.isFinite(horasBrutas) || horasBrutas > nextDur * 24) {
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
  if (!drop || !form || !box) return;

  const newStart = form.elements.namedItem('data_inicio').value || drop.newStart;
  const newEnd = form.elements.namedItem('data_fim').value || drop.newEnd;
  const { origDur, nextDur, horasBrutas, expurgoHoras } = computeRescheduledHours(drop.item, newStart, newEnd);
  const shiftDays = Math.round((Date.parse(`${newStart}T00:00:00Z`) - Date.parse(`${drop.origStart}T00:00:00Z`)) / 86400000);
  const deltaBadge = Number.isFinite(shiftDays) && shiftDays !== 0
    ? `${shiftDays > 0 ? '+' : ''}${shiftDays} d`
    : `${nextDur} d`;

  box.innerHTML = `
    <div class="gantt-confirm-slot">
      <span>Período atual</span>
      <strong>${formatDatePtBr(drop.origStart)} a ${formatDatePtBr(drop.origEnd)}</strong>
      <small>${origDur} dia${origDur === 1 ? '' : 's'}</small>
    </div>
    <div class="gantt-confirm-arrow">${escapeHtml(deltaBadge)}</div>
    <div class="gantt-confirm-slot is-next">
      <span>Novo período</span>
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
  const { item, newStart, newEnd } = dropInfo;
  const dialog = document.querySelector('#modal-sp-reschedule');
  const form = document.querySelector('#form-sp-reschedule');
  form.reset();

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
    form.elements.namedItem('ug').value = state.filterUg || (ugs[0] ? String(ugs[0].ug) : 'ALL');
    form.elements.namedItem('tipo_codigo').value = 'MPP1';
    form.elements.namedItem('campo_impacto').value = 'HDP';
    form.elements.namedItem('classificacao').value = 'GUM';
    form.elements.namedItem('data_inicio').value = defaultDate;
    form.elements.namedItem('data_fim').value = defaultDate;
    form.elements.namedItem('expurgo_horas').value = '0';
    form.elements.namedItem('destino_expurgo').value = 'HRD';
    form.elements.namedItem('estagio').value = 'Planejado';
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
    form.elements.namedItem('retorno_diario').checked = Boolean(item.retorno_diario);
    form.elements.namedItem('descricao').value = item.descricao || '';
  }

  updateModalHoursControl();
  document.querySelector('#modal-sp-event').showModal();
}

function removeMaintenanceFromScenario(item) {
  const sc = state.scenario;
  if (!sc || !item) return;
  if (item.origin === 'official' && item.officialId != null) {
    const next = new Set(sc.oficialExclusoes || []);
    next.add(Number(item.officialId));
    sc.oficialExclusoes = [...next].sort((a, b) => a - b);
    showToast('Manutenção oficial ocultada apenas neste cenário.');
  } else if (item.eventUid) {
    sc.eventos = sc.eventos.filter((ev) => ev._uid !== item.eventUid);
    showToast('Manutenção removida do cenário.');
  }
  renderWorkspace();
}

function duplicateMaintenanceInScenario(item) {
  const sc = state.scenario;
  if (!sc || !item) return;
  const copy = {
    _uid: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    cod_ceg: sc.cod_ceg,
    ug: item.ug,
    tipo_id: item.tipo_id ?? null,
    tipo_codigo: item.tipo_codigo,
    campo_impacto: item.campo_impacto || 'HDP',
    data_inicio: item.data_inicio,
    data_fim: item.data_fim,
    classificacao: item.classificacao || 'GUM',
    retorno_diario: Boolean(item.retorno_diario),
    horas_brutas: item.horas_brutas,
    expurgada: Boolean(item.expurgo_horas > 0),
    expurgo_horas: Number(item.expurgo_horas) || 0,
    destino_expurgo: item.destino_expurgo || 'HRD',
    estagio: 'Planejado',
    descricao: item.descricao ? `${item.descricao} (cópia)` : `${item.tipo_codigo} (cópia)`,
    auto_generated: false
  };
  sc.eventos.push(copy);
  renderWorkspace();
  showToast('Manutenção duplicada dentro do cenário.');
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
    const payload = buildScenarioSavePayload(sc, state.dados);
    const res = await sendJson(`/api/fid-simulator/scenarios/${sc.id}`, 'PUT', payload);
    const updated = res?.item || null;
    if (!updated || updated.persisted === false) {
      throw new Error('O servidor não confirmou a gravação do cenário.');
    }
    state.savedSignature = scenarioSignature(sc);
    state.baselineEval = evaluateScenarioProjection(state.dados, sc);
    renderWorkspace();
    showToast('Alterações salvas no cenário (Plano Oficial preservado).');
  } catch (err) {
    showBanner(err?.message || 'Não foi possível salvar o cenário.', 'error');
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
  if (!state.scenario) return;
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
    showToast('Não há manutenções neste cenário para exportar.');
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
    showToast('Planilha do cenário exportada para Excel.');
  } catch (err) {
    showBanner(err?.message || 'Erro ao exportar Excel.', 'error');
  } finally {
    btn.disabled = false;
  }
}

async function selectScenarioById(id) {
  if (!id) return;
  if (isDirty() && !window.confirm('Existem alterações não salvas neste cenário. Deseja descartá-las e trocar de cenário?')) {
    document.querySelector('#sp-scenario-select').value = String(state.scenario.id);
    return;
  }
  try {
    const res = await getJson(`/api/fid-simulator/scenarios/${Number(id)}`);
    const raw = res?.item || res;
    state.scenario = normalizeScenario(raw, state.dados);
    state.savedSignature = scenarioSignature(state.scenario);
    state.baselineEval = evaluateScenarioProjection(state.dados, state.scenario);
    state.filterUg = '';
    state.filterType = '';
    state.filterOrigin = '';
    state.filterSearch = '';
    document.querySelector('#sp-filter-origin').value = '';
    document.querySelector('#sp-filter-search').value = '';

    const url = new URL(window.location.href);
    url.searchParams.set('scenario', String(state.scenario.id));
    window.history.replaceState({}, '', url);

    populateScenarioPicker();
    renderWorkspace();
  } catch (err) {
    showBanner(err?.message || 'Não foi possível carregar o cenário selecionado.', 'error');
  }
}

async function loadInitialData() {
  const [dados, scenariosRes] = await Promise.all([
    getJson('/api/fid-simulator/data'),
    getJson('/api/fid-simulator/scenarios')
  ]);
  state.dados = dados;
  state.catalogScenarios = Array.isArray(scenariosRes?.items) ? scenariosRes.items : [];
  document.querySelector('#sp-ons-base').textContent = dados.mes_base || '—';

  if (!state.catalogScenarios.length) {
    state.scenario = null;
    populateScenarioPicker();
    renderWorkspace();
    return;
  }

  const urlId = Number(new URLSearchParams(window.location.search).get('scenario'));
  const target = state.catalogScenarios.find((s) => Number(s.id) === urlId) || state.catalogScenarios[0];
  await selectScenarioById(target.id);
}

function bindEvents() {
  document.querySelector('#menu-button')?.addEventListener('click', () => {
    document.querySelector('#sidebar')?.classList.toggle('open');
  });

  document.querySelector('#sp-refresh')?.addEventListener('click', () => {
    if (isDirty() && !window.confirm('Descartar alterações não salvas e recarregar dados?')) return;
    void loadInitialData();
  });

  document.querySelector('#sp-scenario-select')?.addEventListener('change', (e) => {
    void selectScenarioById(Number(e.target.value));
  });

  document.querySelector('#sp-filter-year')?.addEventListener('change', (e) => {
    state.year = Number(e.target.value);
    renderWorkspace();
  });
  document.querySelector('#btn-sp-year-prev')?.addEventListener('click', () => {
    const sel = document.querySelector('#sp-filter-year');
    if (sel.selectedIndex > 0) {
      sel.selectedIndex -= 1;
      state.year = Number(sel.value);
      renderWorkspace();
    }
  });
  document.querySelector('#btn-sp-year-next')?.addEventListener('click', () => {
    const sel = document.querySelector('#sp-filter-year');
    if (sel.selectedIndex < sel.options.length - 1) {
      sel.selectedIndex += 1;
      state.year = Number(sel.value);
      renderWorkspace();
    }
  });
  document.querySelector('#sp-filter-ug')?.addEventListener('change', (e) => {
    state.filterUg = e.target.value;
    renderWorkspace();
  });
  document.querySelector('#sp-filter-type')?.addEventListener('change', (e) => {
    state.filterType = e.target.value;
    renderWorkspace();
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
    state.filterUg = '';
    state.filterType = '';
    state.filterOrigin = '';
    state.filterSearch = '';
    document.querySelector('#sp-filter-ug').value = '';
    document.querySelector('#sp-filter-type').value = '';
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
  document.querySelector('#btn-sp-discard')?.addEventListener('click', () => {
    if (state.scenario?.id && window.confirm('Descartar todas as alterações não salvas deste cenário?')) {
      state.savedSignature = '';
      void selectScenarioById(state.scenario.id);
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
  eventForm?.addEventListener('input', updateModalHoursControl);
  eventForm?.addEventListener('change', updateModalHoursControl);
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
    const campo = eventForm.elements.namedItem('campo_impacto').value;
    const destino = eventForm.elements.namedItem('destino_expurgo').value;

    let summary;
    try {
      summary = resumirManutencaoSimulada({
        data_inicio: dataInicio,
        data_fim: dataFim,
        retorno_diario: retorno,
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
      horas_brutas: horasRaw === '' ? undefined : summary.horas_brutas,
      expurgada: summary.expurgo_horas > 0,
      expurgo_horas: summary.expurgo_horas,
      destino_expurgo: destino,
      estagio,
      auto_generated: estagio === 'Auto (MPP)',
      descricao: eventForm.elements.namedItem('descricao').value.trim()
    };

    if (state.editingContext?.mode === 'override_official') {
      const officialId = Number(state.editingContext.item.officialId);
      const nextExcl = new Set(sc.oficialExclusoes || []);
      nextExcl.add(officialId);
      sc.oficialExclusoes = [...nextExcl].sort((a, b) => a - b);
      sc.eventos.push(nextEvent);
      showToast('Manutenção substituída apenas neste cenário.');
    } else if (state.editingContext?.mode === 'edit_sim') {
      const idx = sc.eventos.findIndex((ev) => ev._uid === nextEvent._uid);
      if (idx >= 0) sc.eventos[idx] = nextEvent;
      else sc.eventos.push(nextEvent);
      showToast('Manutenção atualizada no cenário.');
    } else {
      sc.eventos.push(nextEvent);
      showToast('Manutenção adicionada ao cenário.');
    }

    state.year = Number(dataInicio.slice(0, 4)) || state.year;
    document.querySelector('#modal-sp-event').close();
    renderWorkspace();
  });

  document.querySelector('#btn-sp-event-remove')?.addEventListener('click', () => {
    const item = state.editingContext?.item;
    document.querySelector('#modal-sp-event').close();
    if (item) removeMaintenanceFromScenario(item);
  });

  document.querySelector('#sp-excluded-tbody')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-restore-official]');
    if (!btn || !state.scenario) return;
    const id = Number(btn.dataset.restoreOfficial);
    state.scenario.oficialExclusoes = (state.scenario.oficialExclusoes || []).filter((x) => Number(x) !== id);
    openExcludedModal();
    renderWorkspace();
    showToast('Manutenção oficial restaurada neste cenário.');
  });

  document.querySelector('#btn-sp-restore-all')?.addEventListener('click', () => {
    if (!state.scenario) return;
    state.scenario.oficialExclusoes = [];
    document.querySelector('#modal-sp-excluded').close();
    renderWorkspace();
    showToast('Todas as manutenções oficiais ocultadas foram restauradas.');
  });

  document.querySelector('#form-sp-save-as')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const sc = state.scenario;
    if (!sc) return;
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
      state.savedSignature = '';
      await selectScenarioById(created.id);
      showToast(`Cópia "${name}" criada com sucesso.`);
    } catch (err) {
      feedback.textContent = err?.message || 'Não foi possível salvar a cópia.';
    }
  });

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  });

  const spRescheduleDialog = document.querySelector('#modal-sp-reschedule');
  const spRescheduleForm = document.querySelector('#form-sp-reschedule');
  spRescheduleForm?.elements.namedItem('data_inicio')?.addEventListener('change', updateScenarioRescheduleCompare);
  spRescheduleForm?.elements.namedItem('data_fim')?.addEventListener('change', updateScenarioRescheduleCompare);
  spRescheduleForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const drop = state.pendingReschedule;
    const sc = state.scenario;
    if (!drop || !sc) return;

    const statusEl = document.querySelector('#sp-reschedule-status');
    const newStart = spRescheduleForm.elements.namedItem('data_inicio').value;
    const newEnd = spRescheduleForm.elements.namedItem('data_fim').value;
    if (!newStart || !newEnd || newEnd < newStart) {
      statusEl.textContent = 'A data final não pode ser anterior à data inicial.';
      return;
    }

    const item = drop.item;
    const { horasBrutas, expurgoHoras } = computeRescheduledHours(item, newStart, newEnd);

    if (item.origin === 'official' && item.officialId != null) {
      const nextExcl = new Set(sc.oficialExclusoes || []);
      nextExcl.add(Number(item.officialId));
      sc.oficialExclusoes = [...nextExcl].sort((a, b) => a - b);
      sc.eventos.push({
        _uid: `sp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        cod_ceg: sc.cod_ceg,
        ug: item.ug,
        tipo_id: item.tipo_id ?? null,
        tipo_codigo: item.tipo_codigo,
        campo_impacto: item.campo_impacto || 'HDP',
        data_inicio: newStart,
        data_fim: newEnd,
        classificacao: item.classificacao || 'GUM',
        retorno_diario: Boolean(item.retorno_diario),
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
        target.data_inicio = newStart;
        target.data_fim = newEnd;
        target.horas_brutas = horasBrutas;
        target.expurgada = expurgoHoras > 0;
        target.expurgo_horas = expurgoHoras;
      }
    }

    const startYear = Number(newStart.slice(0, 4));
    const endYear = Number(newEnd.slice(0, 4));
    if (Number.isFinite(startYear) && state.year !== startYear && state.year !== endYear) {
      state.year = startYear;
    }

    state.pendingReschedule = null;
    spRescheduleDialog.close();
    renderWorkspace();
    showToast('Datas reprogramadas neste cenário. Clique em "Salvar cenário" para gravar.');
  });
  spRescheduleDialog?.addEventListener('close', () => {
    if (state.pendingReschedule) {
      state.pendingReschedule.revert();
      state.pendingReschedule = null;
    }
  });

  window.addEventListener('beforeunload', (e) => {
    if (isDirty()) {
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
