import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage, redirectToLogin, canAccess } from './auth-session.js';
import { openMppSchedulerModal } from './mpp-scheduler-modal.js?v=20261204-9';
import { createToast } from './ui-feedback.mjs?v=20261204-9';
import { attachGanttDrag, assignGanttLanes, diffIsoDays, formatDatePtBr } from './gantt-drag.mjs?v=20261204-6';
import {
  bindGanttScale, createMultiSelectFilter, createYearRange, formatYearRange, ganttCalendar,
  maintenanceBarColor, maintenanceSearch, renderMaintenanceLegend, renderPoloOptions
} from './gantt-controls.mjs?v=20261204-10';

const currentYear = new Date().getFullYear();

const state = {
  items: [], plants: [], types: [], states: [], year: currentYear, endYear: currentYear,
  editingId: null, activeView: 'gantt', pendingReschedule: null, searchText: ''
};

const showToast = createToast('#planning-toast', 3200);
let yearRange;
let plantFilter;
let unitFilter;
let typeFilter;
let updateGanttScale;
let planningRequest = 0;

const statusColors = {
  planejado: '#3eb4e4', programado: '#005bac', reprogramado: '#f59721',
  executado: '#6ebe44', cancelado: '#ec4023'
};
const fallbackColors = ['#94600b', '#7b61a8', '#247d78', '#626366'];

/** Normaliza textos para comparações de estado independentes de acentos e caixa. */
function normalize(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

/** Codifica conteúdo dinâmico antes de inseri-lo em templates HTML. */
function escapeHtml(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
}

/** Retorna a cor semântica do estado ou uma cor determinística de contingência. */
function statusColor(value) {
  const key = normalize(value);
  return statusColors[key] || fallbackColors[Math.abs([...key].reduce((sum, char) => sum + char.charCodeAt(0), 0)) % fallbackColors.length];
}

/** Formata uma data civil da API sem deslocamento de fuso horário. */
function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(new Date(`${value}T00:00:00Z`));
}

/** Formata data e hora real (AAAA-MM-DDTHH:mm) em UTC wall-clock sem deslocamento de fuso. */
function formatDateTime(value) {
  if (!value) return '—';
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(String(value).trim());
  if (!match) return formatDate(String(value).slice(0, 10));
  return `${formatDate(match[1])} ${match[2]}`;
}

/** Formata durações numéricas com a convenção decimal brasileira. */
function formatDuration(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return number.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
}

const HDF_HOUR_PRECISION = 6;

/** Arredonda horas na precisão exibida pelo formulário, evitando -0. */
function roundHours(value, fractionDigits) {
  const scale = 10 ** fractionDigits;
  const rounded = Math.round(Number(value) * scale) / scale;
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

/** Formata horas na precisão indicada, evitando -0 por ruído de ponto flutuante. */
function formatHours(value, fractionDigits = 2) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  const clean = Math.abs(number) < 1e-9 ? 0 : number;
  return `${clean.toLocaleString('pt-BR', { maximumFractionDigits: fractionDigits })} h`;
}

function formatPlannedHdfHours(item) {
  return item.plannedHdfDurationDays == null
    ? null
    : formatHours(item.plannedHdfDurationDays * (item.dailyReturn ? 12 : 24), HDF_HOUR_PRECISION);
}

/** Formata uma quantidade de horas como Xh YYmin. */
function formatHoursMinutes(hours) {
  const totalMinutes = Math.round(Number(hours) * 60);
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return '';
  const wholeHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${wholeHours}h ${String(minutes).padStart(2, '0')}min`;
}

/** Verifica se o ESTADO_ID informado corresponde ao estado Executado. */
function isExecutedStateId(stateId) {
  const target = state.states.find((entry) => entry.id === Number(stateId));
  return Boolean(target && normalize(target.name) === 'executado');
}

/** Interpreta um valor de input date ou datetime-local como timestamp UTC wall-clock. */
function parseInputDateTimeMs(value, executionMode) {
  const text = String(value || '').trim();
  if (executionMode) {
    const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(text);
    if (!match) return NaN;
    return Date.parse(`${match[1]}T${match[2]}:${match[3] || '00'}Z`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return NaN;
  return Date.parse(`${text}T00:00:00Z`);
}

/** Atualiza o painel de controle e sincroniza horas expurgadas e não expurgadas do modal. */
function updateHoursControl(form, boxSelector, source = 'period') {
  const box = document.querySelector(boxSelector);
  if (!box) return;
  const executionMode = form.dataset.executionMode === '1';
  const startValue = form.elements.namedItem('start')?.value || '';
  const endValue = form.elements.namedItem('end')?.value || '';
  const expurgoField = form.elements.namedItem('expurgoHoras');
  const naoExpurgoField = form.elements.namedItem('naoExpurgoHoras');
  const dailyReturn = form.dataset.dailyReturn === '1';
  const hoursPerDay = dailyReturn ? 12 : 24;
  const typeField = form.elements.namedItem('typeId');
  const usePlannedHdfDuration = !executionMode && form.dataset.plannedHdfDurationDays !== undefined
    && (!typeField || typeField.value === form.dataset.plannedHdfTypeId);
  const fractionDigits = usePlannedHdfDuration ? HDF_HOUR_PRECISION : 2;

  const startMs = parseInputDateTimeMs(startValue, executionMode);
  const endMs = parseInputDateTimeMs(endValue, executionMode);
  const validPeriod = Number.isFinite(startMs) && Number.isFinite(endMs)
    && (executionMode ? endMs > startMs : endMs >= startMs);

  let days = null;
  let elapsedHours = null;
  let totalHours = null;
  if (validPeriod) {
    if (executionMode) {
      elapsedHours = (endMs - startMs) / 3600000;
      days = elapsedHours / 24;
      totalHours = dailyReturn ? elapsedHours / 2 : elapsedHours;
    } else if (usePlannedHdfDuration) {
      totalHours = Number(form.dataset.plannedHdfDurationDays) * hoursPerDay;
    } else {
      days = Math.floor((endMs - startMs) / 86400000) + 1;
      totalHours = days * hoursPerDay;
    }
  }

  let warningMessage = '';
  if (source === 'nonPurged' && naoExpurgoField && expurgoField && totalHours !== null) {
    const naoRaw = String(naoExpurgoField.value ?? '').trim().replace(',', '.');
    if (naoRaw !== '') {
      const naoParsed = Number(naoRaw);
      if (Number.isFinite(naoParsed) && naoParsed >= 0) {
        if (naoParsed > totalHours + 1e-9) {
          expurgoField.value = '0';
          warningMessage = `As horas não expurgadas excedem o total do período (${formatHours(totalHours, fractionDigits)}).`;
        } else {
          expurgoField.value = String(roundHours(Math.max(0, totalHours - naoParsed), fractionDigits));
        }
      }
    }
  }

  const expurgoRaw = String(expurgoField?.value ?? '').trim().replace(',', '.');
  const expurgoParsed = expurgoRaw === '' ? 0 : Number(expurgoRaw);
  const validExpurgo = Number.isFinite(expurgoParsed) && expurgoParsed >= 0;
  const purgedHours = validExpurgo ? expurgoParsed : null;
  const nonPurgedHours = totalHours !== null && purgedHours !== null ? totalHours - purgedHours : null;
  const exceeded = (nonPurgedHours !== null && nonPurgedHours < -1e-9) || Boolean(warningMessage);

  if (source !== 'nonPurged' && naoExpurgoField) {
    naoExpurgoField.value = nonPurgedHours !== null ? String(roundHours(Math.max(0, nonPurgedHours), fractionDigits)) : '';
  }

  const totalLabelEl = box.querySelector('[data-hours-total-label]');
  const totalEl = box.querySelector('[data-hours-total]');
  const metaEl = box.querySelector('[data-hours-meta]');
  const purgedEl = box.querySelector('[data-hours-purged]');
  const nonPurgedEl = box.querySelector('[data-hours-non-purged]');
  const warningEl = box.querySelector('[data-hours-warning]');

  if (totalLabelEl) totalLabelEl.textContent = executionMode ? 'Total real de execução' : 'Total do período';
  if (totalEl) totalEl.textContent = totalHours !== null ? formatHours(totalHours, fractionDigits) : '—';
  if (metaEl) {
    if (!validPeriod) {
      metaEl.textContent = executionMode ? 'Término real deve ser após o início' : 'Período inválido';
    } else if (executionMode) {
      metaEl.textContent = `${formatHoursMinutes(elapsedHours)} · ${formatDuration(days)} dia${Math.abs(days - 1) < 1e-6 ? '' : 's'}${dailyReturn ? ' · 12h/dia' : ''}`;
    } else if (usePlannedHdfDuration) {
      metaEl.textContent = 'HDF planejada';
    } else {
      metaEl.textContent = `${days} dia${days === 1 ? '' : 's'}${dailyReturn ? ' · 12h/dia' : ''}`;
    }
  }
  if (purgedEl) purgedEl.textContent = purgedHours !== null ? formatHours(purgedHours, fractionDigits) : '—';
  if (nonPurgedEl) nonPurgedEl.textContent = nonPurgedHours !== null ? formatHours(nonPurgedHours, fractionDigits) : '—';
  box.classList.toggle('is-exceeded', exceeded);
  if (warningEl) {
    if (!warningMessage && nonPurgedHours !== null && nonPurgedHours < -1e-9) {
      warningMessage = `As horas expurgadas excedem o total do período em ${formatHours(Math.abs(nonPurgedHours), fractionDigits)}.`;
    }
    warningEl.hidden = !warningMessage;
    warningEl.textContent = warningMessage;
  }
}

/** Alterna os campos de data entre data civil e data/hora real de execução. */
function setExecutionMode(form, boxSelector, hintSelector, isExecution, item = null) {
  const startField = form.elements.namedItem('start');
  const endField = form.elements.namedItem('end');
  const startLabel = form.querySelector('[data-start-label]');
  const endLabel = form.querySelector('[data-end-label]');
  const hint = document.querySelector(hintSelector);
  const wasExecution = form.dataset.executionMode === '1';

  form.dataset.executionMode = isExecution ? '1' : '0';
  if (item?.plannedHdfDurationDays == null) {
    delete form.dataset.plannedHdfDurationDays;
    delete form.dataset.plannedHdfTypeId;
  } else {
    form.dataset.plannedHdfDurationDays = String(item.plannedHdfDurationDays);
    form.dataset.plannedHdfTypeId = String(item.typeId);
  }
  if (startLabel) startLabel.textContent = isExecution ? 'Início real (data e hora) *' : 'Início *';
  if (endLabel) endLabel.textContent = isExecution ? 'Término real (data e hora) *' : 'Término *';
  if (hint) hint.hidden = !isExecution;

  if (startField && endField) {
    const prevStart = String(startField.value || '');
    const prevEnd = String(endField.value || '');
    if (isExecution) {
      startField.type = 'datetime-local';
      endField.type = 'datetime-local';
      if (item && item.hasRealTime && !wasExecution) {
        startField.value = item.startDateTime;
        endField.value = item.endDateTime;
      } else {
        const startDate = prevStart.slice(0, 10) || item?.start || '';
        const endDate = prevEnd.slice(0, 10) || item?.end || '';
        const startTime = prevStart.length >= 16 ? prevStart.slice(11, 16) : (form.dataset.savedStartTime || '00:00');
        const endTime = prevEnd.length >= 16 ? prevEnd.slice(11, 16) : (form.dataset.savedEndTime || '23:59');
        startField.value = startDate ? `${startDate}T${startTime}` : '';
        endField.value = endDate ? `${endDate}T${endTime}` : '';
      }
    } else {
      if (wasExecution) {
        if (prevStart.length >= 16) form.dataset.savedStartTime = prevStart.slice(11, 16);
        if (prevEnd.length >= 16) form.dataset.savedEndTime = prevEnd.slice(11, 16);
      }
      startField.type = 'date';
      endField.type = 'date';
      startField.value = prevStart.slice(0, 10) || item?.start || '';
      endField.value = prevEnd.slice(0, 10) || item?.end || '';
    }
  }
  updateHoursControl(form, boxSelector);
}

/** Executa requisições mutáveis, trata expiração da sessão e padroniza erros. */
async function requestJson(endpoint, options) {
  const response = await fetch(endpoint, {
    ...options,
    credentials: 'same-origin',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    redirectToLogin();
    throw new Error('Sessão ausente ou expirada.');
  }
  if (!response.ok) throw new Error(data.error || `Falha HTTP ${response.status}.`);
  return data;
}

function plantsInPolo() {
  const polo = document.querySelector('#planning-polo-filter').value;
  return polo ? state.plants.filter((plant) => plant.complexName === polo) : state.plants;
}

function renderPlantOptions() {
  plantFilter.render(plantsInPolo().map((plant) => ({
    id: plant.id,
    label: plant.acronym ? `${plant.acronym} — ${plant.name}` : plant.name
  })));
}

function selectedPlants() {
  const selected = plantFilter.values();
  const plants = plantsInPolo();
  return selected.length ? plants.filter((plant) => selected.includes(String(plant.id))) : plants;
}

/** Limita as UGs às UHEs selecionadas, identificando a UHE quando houver mais de uma. */
function renderUnitOptions() {
  const plants = selectedPlants();
  unitFilter.render(plants.flatMap((plant) =>
    plant.units.map((unit) => ({
      id: unit.id,
      label: plants.length > 1 ? `${plant.acronym || plant.name} — ${unit.name}` : unit.name
    }))
  ));
}

/** Preenche o filtro de tipos de manutenção e preserva a seleção corrente. */
function renderTypeOptions() {
  typeFilter.render(state.types.map((type) => ({ id: type.id, label: `${type.code} — ${type.name}` })));
}

function filteredPlanningItems() {
  const matches = maintenanceSearch(state.searchText);
  if (!matches) return state.items;
  return state.items.filter((item) => matches([
    item.plant, item.complexName, item.unitName, item.typeCode, item.typeName,
    item.description, item.fullDescription, item.classification, item.status,
    item.legend, item.observation
  ]));
}

/** Resume a quantidade e a distribuição dos registros filtrados por estado. */
function renderSummary(items) {
  const counts = new Map();
  items.forEach((item) => counts.set(item.status, (counts.get(item.status) || 0) + 1));
  const details = [...counts.entries()].map(([name, count]) => `${escapeHtml(name)}: <strong>${count}</strong>`).join(' · ');
  document.querySelector('#planning-summary').innerHTML = `<strong>${items.length}</strong> planejamento${items.length === 1 ? '' : 's'}${details ? ` · ${details}` : ''}`;
}

/** Monta as ações de edição, execução e cancelamento permitidas para um item. */
function actionButtons(item, compact = false) {
  if (!canAccess('PLANEJAMENTO','EDITAR',item.plantId)) return '';
  const label = compact ? '' : '<span class="sr-only">Editar</span>';
  return `
    <button class="icon-action" type="button" data-edit="${item.id}" title="Editar e reprogramar"><i data-local-icon="pencil-square"></i>${label}</button>
    <button class="icon-action" type="button" data-state="executado" data-id="${item.id}" title="Marcar como executado"><i data-local-icon="circle-check-big"></i></button>
    <button class="icon-action danger" type="button" data-state="cancelado" data-id="${item.id}" title="Cancelar planejamento"><i data-local-icon="clock-alert"></i></button>`;
}

/** Monta o conteúdo detalhado e seguro exibido ao inspecionar uma barra. */
function ganttTooltipContent(item) {
  const periodLabel = item.hasRealTime
    ? `${formatDateTime(item.startDateTime)} a ${formatDateTime(item.endDateTime)}`
    : `${formatDate(item.start)} a ${formatDate(item.end)}`;
  const totalHours = Number(item.durationDays) * (item.dailyReturn ? 12 : 24);
  const hdfHoursLabel = formatPlannedHdfHours(item);
  const fractionDigits = hdfHoursLabel === null ? 2 : HDF_HOUR_PRECISION;
  const showHoursBreakdown = normalize(item.status) === 'executado' || Number(item.expurgoHoras) > 0 || item.hasRealTime;
  const canDrag = canAccess('PLANEJAMENTO', 'EDITAR', item.plantId);
  const durationLabel = hdfHoursLabel ?? `${formatDuration(item.durationDays)} dia${Number(item.durationDays) === 1 ? '' : 's'}${item.dailyReturn ? ' · 12h/dia' : ''}`;
  return `
    <div class="gantt-tip-head">
      <strong class="gantt-tip-title">${escapeHtml(item.description)}${item.isAutoGenerated ? ' <span class="mpp-auto-tag">Auto</span>' : ''}</strong>
      <span class="gantt-tip-badge">${escapeHtml(item.status)}</span>
    </div>
    <div class="gantt-tip-sub">${escapeHtml(item.plant)} / ${escapeHtml(item.unitName)} · ${escapeHtml(item.typeCode)} — ${escapeHtml(item.typeName)}</div>
    <div class="gantt-tip-grid">
      <div class="gantt-tip-kv">
        <span>${item.hasRealTime ? 'Período real' : 'Período'}</span>
        <strong>${periodLabel}</strong>
      </div>
      <div class="gantt-tip-kv">
        <span>Duração</span>
        <strong>${durationLabel}</strong>
      </div>
      <div class="gantt-tip-kv">
        <span>Classificação ONS</span>
        <strong>${escapeHtml(item.classification || '—')}</strong>
      </div>
      <div class="gantt-tip-kv">
        <span>Origem</span>
        <strong>${item.isAutoGenerated ? 'Automática (MPP)' : 'Manual / Plano'}</strong>
      </div>
    </div>
    ${showHoursBreakdown ? `
      <div class="gantt-tip-hours">
        <div class="gantt-tip-hour-pill"><span>Total bruto</span><strong>${formatHours(totalHours, fractionDigits)}</strong></div>
        <div class="gantt-tip-hour-pill"><span>Expurgado</span><strong>${formatHours(item.expurgoHoras, fractionDigits)}</strong></div>
        <div class="gantt-tip-hour-pill"><span>Líquido</span><strong>${formatHours(item.indispHoras, fractionDigits)}</strong></div>
      </div>` : ''}
    ${item.observation ? `<div class="gantt-tip-obs"><strong>Obs.:</strong> ${escapeHtml(item.observation)}</div>` : ''}
    <div class="gantt-tip-hint">${canDrag ? 'Clique para editar ou arraste a barra para reprogramar' : 'Clique na barra para visualizar detalhes'}</div>
  `;
}

/** Liga mouse, foco e rolagem ao tooltip único compartilhado pelo Gantt (sem layout thrashing no mousemove). */
function bindGanttTooltips(container) {
  let tooltip = document.querySelector('#gantt-tooltip');
  if (!tooltip) {
    tooltip = document.createElement('div');
    tooltip.id = 'gantt-tooltip';
    tooltip.className = 'gantt-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    document.body.appendChild(tooltip);
  }
  let activeId = null;
  let cachedWidth = 0;
  let cachedHeight = 0;
  let rafId = 0;
  let pendingX = 0;
  let pendingY = 0;

  const position = (clientX, clientY) => {
    const gap = 12;
    const left = clientX + gap + cachedWidth > window.innerWidth
      ? Math.max(8, clientX - cachedWidth - gap)
      : clientX + gap;
    const top = clientY + gap + cachedHeight > window.innerHeight
      ? Math.max(8, clientY - cachedHeight - gap)
      : clientY + gap;
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };

  const scheduleMove = (clientX, clientY) => {
    pendingX = clientX;
    pendingY = clientY;
    if (rafId) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      if (activeId !== null) position(pendingX, pendingY);
    });
  };

  const hide = () => {
    activeId = null;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    tooltip.classList.remove('visible');
  };

  const show = (item, clientX, clientY) => {
    if (activeId !== item.id) {
      activeId = item.id;
      tooltip.style.setProperty('--tip-accent', statusColor(item.status));
      tooltip.innerHTML = ganttTooltipContent(item);
      tooltip.classList.add('visible');
      const bounds = tooltip.getBoundingClientRect();
      cachedWidth = bounds.width;
      cachedHeight = bounds.height;
    }
    position(clientX, clientY);
  };

  const itemsById = new Map(state.items.map((entry) => [entry.id, entry]));
  container.querySelectorAll('[data-gantt-item]').forEach((bar) => {
    const item = itemsById.get(Number(bar.dataset.ganttItem));
    if (!item) return;
    bar.addEventListener('mouseenter', (event) => show(item, event.clientX, event.clientY));
    bar.addEventListener('mousemove', (event) => scheduleMove(event.clientX, event.clientY), { passive: true });
    bar.addEventListener('mouseleave', hide);
    bar.addEventListener('focus', () => {
      const bounds = bar.getBoundingClientRect();
      show(item, bounds.left + bounds.width / 2, bounds.bottom);
    });
    bar.addEventListener('blur', hide);
  });
  container.onscroll = hide;
}

/** Agrupa planejamentos por UHE/UG e desenha uma faixa por máquina. */
function renderGantt(items) {
  const container = document.querySelector('#gantt-container');
  document.querySelector('#gantt-title').textContent = `Planejamento ${formatYearRange(state.year, state.endYear)}`;
  const ganttItems = items.filter((item) => normalize(item.status) !== 'cancelado');
  updateGanttScale(ganttItems.length > 0 && state.year < state.endYear);
  renderMaintenanceLegend(document.querySelector('#type-legend'), ganttItems.map((item) => item.typeCode));
  if (!ganttItems.length) {
    container.innerHTML = '<div class="view-message">Nenhum planejamento encontrado para os filtros selecionados.</div>';
    return;
  }
  const calendar = ganttCalendar(state.year, state.endYear);
  const groups = [...ganttItems.reduce((map, item) => {
    const key = `${item.plantId}:${item.unitId}`;
    if (!map.has(key)) map.set(key, { plant: item.plant, unitName: item.unitName, items: [] });
    map.get(key).items.push(item);
    return map;
  }, new Map()).values()];
  container.innerHTML = `<div class="gantt" style="${calendar.style}">
    <div class="gantt-head">
      <div class="gantt-label-head">UHE / UG</div>
      <div class="gantt-months">${calendar.monthLabels}</div>
      <div class="gantt-years">${calendar.yearLabels}</div>
    </div>
    ${groups.map((group) => {
      const lanes = assignGanttLanes(group.items, state.year, { endYear: state.endYear });
      const bars = [...group.items].sort((a, b) => Number(b.durationDays) - Number(a.durationDays)).map((item) => {
        const pos = lanes.get(item) || { top: 17, height: 18, leftPct: 0, widthPct: 1 };
        const canEdit = canAccess('PLANEJAMENTO', 'EDITAR', item.plantId);
        const canDrag = canEdit;
        const accessibleLabel = `${item.description}${item.isAutoGenerated ? ' (Automática)' : ''} — ${formatDate(item.start)} a ${formatDate(item.end)} — ${item.status}`;
        return `<button class="gantt-bar gantt-grouped-bar${item.isAutoGenerated ? ' gantt-bar-auto' : ''}" type="button" ${canEdit ? `data-edit="${escapeHtml(item.id)}"` : ''} ${canDrag ? 'data-gantt-draggable="1"' : ''} data-gantt-item="${escapeHtml(item.id)}" style="--start:${pos.leftPct}%;--width:${pos.widthPct}%;--bar-top:${pos.top}px;--bar-height:${pos.height}px;--bar-color:${maintenanceBarColor(item.typeCode)}" aria-label="${escapeHtml(accessibleLabel)}"></button>`;
      }).join('');
      return `<div class="gantt-row gantt-grouped-row">
        <div class="gantt-label"><strong>${escapeHtml(group.unitName)}</strong><span>${escapeHtml(group.plant)} · ${group.items.length} manutenç${group.items.length === 1 ? 'ão' : 'ões'}</span></div>
        <div class="gantt-track">${calendar.todayLine}${bars}</div>
      </div>`;
    }).join('')}
  </div>`;
  const itemsById = new Map(ganttItems.map((entry) => [entry.id, entry]));
  bindItemActions(container);
  bindGanttTooltips(container);
  attachGanttDrag({
    container,
    year: state.year,
    endYear: state.endYear,
    getItem: (bar) => itemsById.get(Number(bar.dataset.ganttItem)),
    onDrop: openGanttRescheduleDialog
  });
}

/** Renderiza uma linha detalhada para cada planejamento filtrado. */
function renderTable(items) {
  const body = document.querySelector('#planning-table-body');
  body.innerHTML = items.length ? items.map((item) => {
    const startText = item.hasRealTime ? formatDateTime(item.startDateTime) : formatDate(item.start);
    const endText = item.hasRealTime ? formatDateTime(item.endDateTime) : formatDate(item.end);
    const totalHours = Number(item.durationDays) * (item.dailyReturn ? 12 : 24);
    const hdfHoursLabel = formatPlannedHdfHours(item);
    const durationLabel = hdfHoursLabel ?? `${formatDuration(item.durationDays)} dia${Number(item.durationDays) === 1 ? '' : 's'}`;
    const durationMeta = hdfHoursLabel === null && (item.hasRealTime || Number(item.expurgoHoras) > 0)
      ? `<small>${formatHours(totalHours)}</small>`
      : '';
    return `
    <tr>
      <td><span class="cell-stack"><strong>${escapeHtml(item.plant)} / ${escapeHtml(item.unitName)}</strong><small>#${escapeHtml(item.id)}</small></span></td>
      <td><span class="cell-stack"><strong>${escapeHtml(item.description)}${item.isAutoGenerated ? '<span class="mpp-auto-tag" title="Programada automaticamente (MPP)">Auto</span>' : ''}</strong><small>${escapeHtml(item.typeCode)} — ${escapeHtml(item.typeName)}</small></span></td>
      <td>${startText}<br />${endText}</td>
      <td><span class="cell-stack"><span>${durationLabel}</span>${durationMeta}</span></td>
      <td><span class="status-pill-planning" style="--status-color:${statusColor(item.status)}">${escapeHtml(item.status)}</span></td>
      <td><span class="planning-observation" title="${escapeHtml(item.observation || '—')}">${escapeHtml(item.observation || '—')}</span></td>
      <td><div class="table-actions">${actionButtons(item, true)}</div></td>
    </tr>`;
  }).join('') : '<tr><td colspan="7" class="view-message">Nenhum planejamento encontrado para os filtros selecionados.</td></tr>';
  bindItemActions(body);
}

/** Sincroniza as visualizações, o resumo e os ícones. */
function renderAll() {
  const items = filteredPlanningItems();
  renderSummary(items);
  renderGantt(items);
  renderTable(items);
  replaceLocalIcons(document.querySelector('.planning-page'));
}

/** Remove caracteres inválidos e codifica valores destinados aos XMLs do XLSX. */
function escapeXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/** Converte um índice de coluna baseado em 1 para a notação A, B, ..., AA. */
function excelColumnName(index) {
  let name = '';
  for (let value = index; value > 0; value = Math.floor((value - 1) / 26)) {
    name = String.fromCharCode(65 + ((value - 1) % 26)) + name;
  }
  return name;
}

/** Serializa uma célula numérica ou textual no formato OOXML da planilha. */
function xlsxCell(value, row, column, style = 0) {
  const reference = `${excelColumnName(column)}${row}`;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${reference}"${style ? ` s="${style}"` : ''}><v>${value}</v></c>`;
  }
  return `<c r="${reference}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

/** Gera a planilha com as onze colunas de negócio e apenas os itens filtrados. */
function buildPlanningSheetXml(items) {
  const headers = [
    'Polo', 'Unidade', 'Unid. Geradora', 'Tipo de manutenção', 'Descrição da manutenção',
    'Classificação', 'Início', 'Término', 'Duração da manutenção', 'Status da manutenção', 'Observação'
  ];
  const rows = [
    `<row r="1">${headers.map((header, index) => xlsxCell(header, 1, index + 1, 1)).join('')}</row>`,
    ...items.map((item, index) => {
      const row = index + 2;
      const values = [
        item.complexName || '',
        item.plant,
        item.unitName,
        `${item.typeCode} — ${item.typeName}`,
        item.description,
        item.classification,
        formatDate(item.start),
        formatDate(item.end),
        Number(item.durationDays),
        item.status,
        item.observation
      ];
      return `<row r="${row}">${values.map((value, column) => xlsxCell(value, row, column + 1)).join('')}</row>`;
    })
  ].join('');
  const lastRow = items.length + 1;
  const widths = [18, 18, 18, 28, 38, 18, 13, 13, 24, 24, 45];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:K${lastRow}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>
  <sheetData>${rows}</sheetData>
  <autoFilter ref="A1:K${lastRow}"/>
</worksheet>`;
}

/** Calcula o CRC-32 exigido para cada entrada armazenada no contêiner ZIP. */
function crc32(bytes) {
  let crc = 0xFFFFFFFF;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** Concatena blocos binários sem converter o conteúdo para texto. */
function joinByteArrays(parts) {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  parts.forEach((part) => {
    result.set(part, offset);
    offset += part.length;
  });
  return result;
}

/** Cria um ZIP sem compressão com cabeçalhos locais e diretório central válidos. */
function createZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  Object.entries(files).forEach(([name, content]) => {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(content);
    const checksum = crc32(data);
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034B50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true);
    localView.setUint16(8, 0, true);
    localView.setUint16(10, dosTime, true);
    localView.setUint16(12, dosDate, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, data.length, true);
    localView.setUint32(22, data.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localHeader.set(nameBytes, 30);
    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014B50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, dosTime, true);
    centralView.setUint16(14, dosDate, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, data.length, true);
    centralView.setUint32(24, data.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint32(42, localOffset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);
    localOffset += localHeader.length + data.length;
  });

  const centralDirectory = joinByteArrays(centralParts);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054B50, true);
  endView.setUint16(8, centralParts.length, true);
  endView.setUint16(10, centralParts.length, true);
  endView.setUint32(12, centralDirectory.length, true);
  endView.setUint32(16, localOffset, true);
  return joinByteArrays([...localParts, centralDirectory, end]);
}

/** Empacota worksheet, estilos e relacionamentos em um arquivo XLSX real. */
function buildPlanningWorkbook(items) {
  return createZip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Planejamento" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF005BAC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': buildPlanningSheetXml(items)
  });
}

/** Baixa os registros filtrados como XLSX ou informa quando não existem dados. */
function exportPlanningToExcel() {
  const items = filteredPlanningItems();
  if (!items.length) {
    showToast('Não há planejamentos para exportar com os filtros atuais.', 'warning');
    return;
  }
  const blob = new Blob([buildPlanningWorkbook(items)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `planejamento-${formatYearRange(state.year, state.endYear)}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  showToast('Dados do planejamento exportados para Excel.', 'success');
}

/** Consulta os filtros atuais, atualiza catálogos e redesenha toda a página. */
async function loadPlanning() {
  const requestId = ++planningRequest;
  const [year, endYear] = yearRange.values();
  const filters = new URLSearchParams({ year, endYear });
  const explicitPlants = plantFilter.values();
  const polo = document.querySelector('#planning-polo-filter').value;
  const ids = explicitPlants.length ? explicitPlants : polo ? plantsInPolo().map((plant) => plant.id) : [];
  ids.forEach((id) => filters.append('plant', id));
  unitFilter.values().forEach((id) => filters.append('unit', id));
  typeFilter.values().forEach((id) => filters.append('type', id));
  let data;
  try {
    data = await getJson(`/api/planning?${filters}`);
  } catch (error) {
    if (requestId === planningRequest) throw error;
    return;
  }
  if (requestId !== planningRequest) return;
  state.items = Array.isArray(data.items) ? data.items : [];
  state.plants = Array.isArray(data.plants) ? data.plants : [];
  state.types = Array.isArray(data.types) ? data.types : [];
  state.states = Array.isArray(data.states) ? data.states : [];
  state.year = year;
  state.endYear = endYear;
  renderPoloOptions(document.querySelector('#planning-polo-filter'), state.plants);
  renderPlantOptions();
  renderUnitOptions();
  renderTypeOptions();
  renderAll();
  document.querySelector('#planning-update').textContent = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  const canEditAny = selectedPlants().some((plant) => canAccess('PLANEJAMENTO', 'EDITAR', plant.id));
  document.querySelector('#new-planning-button').hidden = !canEditAny;
  const recalcBtn = document.querySelector('#recalc-mpp-button');
  if (recalcBtn) recalcBtn.hidden = !canEditAny;
}

/** Preenche os catálogos do diálogo e lista todos os estados aceitos na edição. */
function setFormOptions() {
  const form = document.querySelector('#planning-form');
  const plantSelect = form.elements.namedItem('plantId');
  plantSelect.innerHTML = '<option value="">Selecione</option>' + state.plants.filter(plant=>canAccess('PLANEJAMENTO','EDITAR',plant.id)).map((plant) => `<option value="${plant.id}">${escapeHtml(plant.acronym)} — ${escapeHtml(plant.name)}</option>`).join('');
  form.elements.namedItem('typeId').innerHTML = '<option value="">Selecione</option>' + state.types.map((type) => `<option value="${type.id}">${escapeHtml(type.code)} — ${escapeHtml(type.name)}</option>`).join('');
  form.elements.namedItem('stateId').innerHTML = state.states
    .filter((item) => ['planejado', 'programado', 'reprogramado', 'executado', 'cancelado'].includes(normalize(item.name)))
    .map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');
  renderDialogUnits();
}

/** Reconstrói as UGs do formulário conforme a UHE escolhida. */
function renderDialogUnits(selectedId = '') {
  const form = document.querySelector('#planning-form');
  const plant = state.plants.find((item) => item.id === Number(form.elements.namedItem('plantId').value));
  const units = plant?.units || [];
  form.elements.namedItem('unitId').innerHTML = '<option value="">Selecione</option>' + units.map((unit) => `<option value="${unit.id}">${escapeHtml(unit.name)}</option>`).join('');
  form.elements.namedItem('unitId').value = String(selectedId || '');
}

/** Define com segurança o valor de um campo quando ele existe no formulário. */
function setValue(form, name, value) {
  const field = form.elements.namedItem(name);
  if (field) field.value = value ?? '';
}

/** Inicializa e abre o diálogo centralizado para um novo planejamento. */
function openNewDialog() {
  const editablePlants = selectedPlants().filter((plant) => canAccess('PLANEJAMENTO', 'EDITAR', plant.id));
  if (!editablePlants.length) return;
  const form = document.querySelector('#planning-form');
  state.editingId = null;
  form.reset();
  setFormOptions();
  const units = unitFilter.values();
  const filterUnit = units.length === 1 ? units[0] : '';
  const formPlant = editablePlants.find((plant) => plant.units.some((unit) => String(unit.id) === filterUnit)) || editablePlants[0];
  setValue(form, 'plantId', formPlant.id);
  renderDialogUnits(formPlant.units.some((unit) => String(unit.id) === filterUnit) ? filterUnit : '');
  setValue(form, 'classification', 'GUM');
  delete form.dataset.savedStartTime;
  delete form.dataset.savedEndTime;
  form.dataset.dailyReturn = '0';
  setExecutionMode(form, '#planning-hours-control', '#planning-execution-hint', false);
  setValue(form, 'start', `${state.year}-01-01`);
  setValue(form, 'end', `${state.year}-01-01`);
  setValue(form, 'expurgoHoras', 0);
  updateHoursControl(form, '#planning-hours-control');
  document.querySelector('.edit-only').hidden = true;
  document.querySelector('#planning-dialog-mode').textContent = 'NOVO PLANEJAMENTO';
  document.querySelector('#planning-dialog-title').textContent = 'Planejar parada';
  document.querySelector('#planning-save span').textContent = 'Salvar planejamento';
  document.querySelector('#planning-form-status').textContent = '';
  document.querySelector('#planning-dialog').showModal();
}

/** Carrega um planejamento editável mantendo o estado atual quando encerrado ou sugerindo Reprogramado. */
function openEditDialog(id) {
  const item = state.items.find((entry) => entry.id === Number(id));
  if (!item || !canAccess('PLANEJAMENTO','EDITAR',item.plantId)) return;
  const form = document.querySelector('#planning-form');
  state.editingId = item.id;
  form.reset();
  setFormOptions();
  setValue(form, 'plantId', item.plantId);
  renderDialogUnits(item.unitId);
  delete form.dataset.savedStartTime;
  delete form.dataset.savedEndTime;
  form.elements.namedItem('start').type = 'date';
  form.elements.namedItem('end').type = 'date';
  form.dataset.executionMode = '0';
  form.dataset.dailyReturn = item.dailyReturn ? '1' : '0';
  ['typeId', 'classification', 'description', 'start', 'end', 'legend', 'fullDescription', 'observation'].forEach((name) => setValue(form, name, item[name]));
  setValue(form, 'expurgoHoras', item.expurgoHoras ?? 0);
  const currentStatus = normalize(item.status);
  const preferredState = ['executado', 'cancelado'].includes(currentStatus)
    ? state.states.find((entry) => normalize(entry.name) === currentStatus)
    : state.states.find((entry) => normalize(entry.name) === 'reprogramado');
  setValue(form, 'stateId', preferredState?.id || '');
  setExecutionMode(form, '#planning-hours-control', '#planning-execution-hint', isExecutedStateId(form.elements.namedItem('stateId')?.value), item);
  document.querySelector('.edit-only').hidden = false;
  document.querySelector('#planning-dialog-mode').textContent = 'EDIÇÃO E REPROGRAMAÇÃO';
  document.querySelector('#planning-dialog-title').textContent = `${item.unitName} · ${item.description}`;
  document.querySelector('#planning-save span').textContent = 'Salvar alteração';
  document.querySelector('#planning-form-status').textContent = '';
  document.querySelector('#planning-dialog').showModal();
}

/** Converte os campos do formulário em um objeto simples para a API. */
function formPayload(form) {
  const payload = Object.fromEntries(new FormData(form).entries());
  delete payload.naoExpurgoHoras;
  return payload;
}

/** Persiste inclusão ou edição e recarrega os dados após a confirmação. */
async function savePlanning(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = document.querySelector('#planning-save');
  const status = document.querySelector('#planning-form-status');
  status.textContent = '';
  button.disabled = true;
  try {
    const endpoint = state.editingId ? `/api/planning/${state.editingId}` : '/api/planning';
    await requestJson(endpoint, { method: state.editingId ? 'PUT' : 'POST', body: JSON.stringify(formPayload(form)) });
    document.querySelector('#planning-dialog').close();
    await loadPlanning();
    showToast(state.editingId ? 'Planejamento atualizado e novo estado registrado.' : 'Planejamento inserido no estado Planejado.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

/** Prepara o diálogo de transição rápida para Executado ou Cancelado. */
function openStateDialog(id, stateName) {
  const item = state.items.find((entry) => entry.id === Number(id));
  if (!item || !canAccess('PLANEJAMENTO','EDITAR',item.plantId)) return;
  const target = state.states.find((entry) => normalize(entry.name) === normalize(stateName));
  if (!item || !target) return;
  const form = document.querySelector('#state-form');
  const isExecution = normalize(stateName) === 'executado';
  form.reset();
  delete form.dataset.savedStartTime;
  delete form.dataset.savedEndTime;
  setValue(form, 'planId', item.id);
  setValue(form, 'stateId', target.id);
  form.dataset.dailyReturn = item.dailyReturn ? '1' : '0';
  form.elements.namedItem('start').type = 'date';
  form.elements.namedItem('end').type = 'date';
  form.dataset.executionMode = '0';
  setValue(form, 'start', item.start);
  setValue(form, 'end', item.end);
  setValue(form, 'expurgoHoras', item.expurgoHoras ?? 0);
  setExecutionMode(form, '#state-hours-control', '#state-execution-hint', isExecution, item);
  setValue(form, 'observation', normalize(stateName) === 'cancelado' ? 'Planejamento cancelado.' : 'Atividade executada.');
  document.querySelector('#state-dialog-title').textContent = normalize(stateName) === 'cancelado' ? 'Cancelar planejamento' : 'Confirmar execução';
  document.querySelector('#state-dialog-summary').textContent = `${item.plant} / ${item.unitName} · ${item.description} · ${formatDate(item.start)} a ${formatDate(item.end)}`;
  document.querySelector('#state-form-status').textContent = '';
  const save = document.querySelector('#state-save');
  save.textContent = normalize(stateName) === 'cancelado' ? 'Confirmar cancelamento' : 'Confirmar execução';
  save.classList.toggle('danger-action', normalize(stateName) === 'cancelado');
  document.querySelector('#state-dialog').showModal();
}

/** Atualiza a comparação visual Antes -> Depois no modal de confirmação de arraste. */
function updateGanttRescheduleCompare() {
  const drop = state.pendingReschedule;
  const form = document.querySelector('#gantt-reschedule-form');
  const box = document.querySelector('#gantt-reschedule-compare');
  if (!drop || !form || !box) return;

  const newStart = form.elements.namedItem('start').value || drop.newStart;
  const newEnd = form.elements.namedItem('end').value || drop.newEnd;
  const origDur = diffIsoDays(drop.origStart, drop.origEnd);
  const nextDur = diffIsoDays(newStart, newEnd);
  const hdfHoursLabel = formatPlannedHdfHours(drop.item);
  const shiftDays = Math.round((Date.parse(`${newStart}T00:00:00Z`) - Date.parse(`${drop.origStart}T00:00:00Z`)) / 86400000);
  const deltaBadge = Number.isFinite(shiftDays) && shiftDays !== 0
    ? `${shiftDays > 0 ? '+' : ''}${shiftDays} d`
    : (hdfHoursLabel ?? `${nextDur} d`);

  box.innerHTML = `
    <div class="gantt-confirm-slot">
      <span>Período atual</span>
      <strong>${formatDatePtBr(drop.origStart)} a ${formatDatePtBr(drop.origEnd)}</strong>
      <small>${hdfHoursLabel ?? `${origDur} dia${origDur === 1 ? '' : 's'}`}</small>
    </div>
    <div class="gantt-confirm-arrow">${escapeHtml(deltaBadge)}</div>
    <div class="gantt-confirm-slot is-next">
      <span>Novo período</span>
      <strong>${formatDatePtBr(newStart)} a ${formatDatePtBr(newEnd)}</strong>
      <small>${hdfHoursLabel ?? `${nextDur} dia${nextDur === 1 ? '' : 's'}`}</small>
    </div>
  `;
}

/** Abre o modal de confirmação antes de persistir a reprogramação feita via arraste no Gantt. */
function openGanttRescheduleDialog(dropInfo) {
  state.pendingReschedule = dropInfo;
  const { item, origStart, origEnd, newStart, newEnd } = dropInfo;
  const dialog = document.querySelector('#gantt-reschedule-dialog');
  const form = document.querySelector('#gantt-reschedule-form');
  form.reset();

  const allowedStates = state.states.filter((entry) => ['planejado', 'programado', 'reprogramado'].includes(normalize(entry.name)));
  const stateSelect = form.elements.namedItem('stateId');
  stateSelect.replaceChildren(...allowedStates.map((entry) => new Option(entry.name, String(entry.id))));
  const reprogramado = allowedStates.find((entry) => normalize(entry.name) === 'reprogramado') || allowedStates[0];
  if (reprogramado) stateSelect.value = String(reprogramado.id);

  setValue(form, 'start', newStart);
  setValue(form, 'end', newEnd);
  setValue(
    form,
    'observation',
    `Reprogramado via Gantt (de ${formatDatePtBr(origStart)} a ${formatDatePtBr(origEnd)} para ${formatDatePtBr(newStart)} a ${formatDatePtBr(newEnd)}).`
  );
  document.querySelector('#gantt-reschedule-summary').textContent = `${item.plant} / ${item.unitName} · ${item.description}`;
  const execNotice = document.querySelector('#gantt-reschedule-executed-notice');
  if (execNotice) execNotice.hidden = normalize(item.status) !== 'executado';
  document.querySelector('#gantt-reschedule-status').textContent = '';
  updateGanttRescheduleCompare();
  dialog.showModal();
}

/** Persiste a reprogramação confirmada via arraste no Gantt. */
async function saveGanttReschedule(event) {
  event.preventDefault();
  const drop = state.pendingReschedule;
  if (!drop) return;
  const form = event.currentTarget;
  const status = document.querySelector('#gantt-reschedule-status');
  const button = document.querySelector('#gantt-reschedule-confirm');
  const start = form.elements.namedItem('start').value;
  const end = form.elements.namedItem('end').value;
  if (!start || !end || end < start) {
    status.textContent = 'A data final não pode ser anterior à data inicial.';
    return;
  }

  status.textContent = '';
  button.disabled = true;
  try {
    await requestJson(`/api/planning/${drop.item.id}/state`, {
      method: 'POST',
      body: JSON.stringify({
        start,
        end,
        stateId: form.elements.namedItem('stateId').value,
        observation: form.elements.namedItem('observation').value.trim()
      })
    });
    state.pendingReschedule = null;
    document.querySelector('#gantt-reschedule-dialog').close();
    await loadPlanning();
    showToast('Planejamento reprogramado com sucesso.', 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

/** Registra uma transição rápida de estado e atualiza as visualizações. */
async function saveState(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = formPayload(form);
  const button = document.querySelector('#state-save');
  const status = document.querySelector('#state-form-status');
  button.disabled = true;
  status.textContent = '';
  try {
    await requestJson(`/api/planning/${payload.planId}/state`, { method: 'POST', body: JSON.stringify(payload) });
    document.querySelector('#state-dialog').close();
    await loadPlanning();
    const target = state.states.find((entry) => entry.id === Number(payload.stateId));
    showToast(`Planejamento atualizado para ${target?.name || 'o novo estado'}.`, 'success');
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

/** Associa os controles gerados dinamicamente aos diálogos correspondentes. */
function bindItemActions(root) {
  root.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => openEditDialog(button.dataset.edit)));
  root.querySelectorAll('[data-state]').forEach((button) => button.addEventListener('click', () => openStateDialog(button.dataset.id, button.dataset.state)));
}

/** Alterna Gantt e Tabela mantendo ARIA e o estado interno sincronizados. */
function setView(view) {
  state.activeView = view;
  document.querySelector('#gantt-view').hidden = view !== 'gantt';
  document.querySelector('#table-view').hidden = view !== 'table';
  document.querySelectorAll('[data-view]').forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

/** Registra filtros, diálogos, atualização, exportação e navegação responsiva. */
function bindInteractions() {
  const reloadFilters = () => void loadPlanning().catch((error) => showToast(error.message, 'error'));
  updateGanttScale = bindGanttScale(document.querySelector('#planning-gantt-scale'), document.querySelector('#gantt-container'));
  document.querySelector('#planning-filters').addEventListener('submit', (event) => event.preventDefault());
  document.querySelector('#planning-search').addEventListener('input', (event) => {
    state.searchText = event.target.value;
    renderAll();
  });
  yearRange = createYearRange(document.querySelector('#planning-year-filter'), {
    currentYear, minYear: currentYear - 5, maxYear: currentYear + 30, onChange: reloadFilters
  });
  plantFilter = createMultiSelectFilter(document.querySelector('#planning-plant-filter'), 'plant', () => {
    renderUnitOptions();
    reloadFilters();
  });
  unitFilter = createMultiSelectFilter(document.querySelector('#planning-unit-filter'), 'unit', reloadFilters);
  typeFilter = createMultiSelectFilter(document.querySelector('#planning-type-filter'), 'type', reloadFilters);
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  document.querySelector('#new-planning-button').addEventListener('click', openNewDialog);
  document.querySelector('#recalc-mpp-button')?.addEventListener('click', () => {
    const units = unitFilter.values();
    const unitId = units.length === 1 ? Number(units[0]) : null;
    const plants = selectedPlants();
    const plantId = plants.find((plant) => plant.units.some((unit) => unit.id === unitId))?.id
      ?? (plants.length === 1 ? plants[0].id : null);
    const [year] = yearRange.values();
    void openMppSchedulerModal({
      context: 'planning',
      activePlantId: plantId,
      activeUnitId: unitId,
      defaultStart: `${year}-01-01`,
      defaultEnd: `${year + 5}-12-31`,
      canEdit: true,
      filterPlant: (p) => canAccess('PLANEJAMENTO', 'EDITAR', p.plantId),
      onAppliedToPlanning: async (res) => {
        await loadPlanning();
        showToast(`${res.createdCount} MPP(s) programada(s)${res.replacedCount ? ` (${res.replacedCount} substituída(s))` : ''}.`, 'success');
      }
    });
  });
  document.querySelector('#export-planning-button').addEventListener('click', exportPlanningToExcel);
  document.querySelector('#planning-refresh').addEventListener('click', async () => {
    try { await loadPlanning(); showToast('Planejamentos atualizados.', 'success'); } catch (error) { showToast(error.message, 'error'); }
  });
  document.querySelector('#planning-polo-filter').addEventListener('change', () => {
    renderPlantOptions();
    renderUnitOptions();
    reloadFilters();
  });
  const planningForm = document.querySelector('#planning-form');
  const stateForm = document.querySelector('#state-form');
  planningForm.elements.namedItem('plantId').addEventListener('change', () => renderDialogUnits());
  planningForm.elements.namedItem('typeId').addEventListener('change', () => updateHoursControl(planningForm, '#planning-hours-control'));
  planningForm.elements.namedItem('stateId')?.addEventListener('change', (event) => {
    const currentItem = state.items.find((entry) => entry.id === Number(state.editingId)) || null;
    setExecutionMode(
      planningForm,
      '#planning-hours-control',
      '#planning-execution-hint',
      isExecutedStateId(event.currentTarget.value),
      currentItem
    );
  });
  [
    ['start', 'period'],
    ['end', 'period'],
    ['expurgoHoras', 'purged'],
    ['naoExpurgoHoras', 'nonPurged']
  ].forEach(([fieldName, source]) => {
    const planningField = planningForm.elements.namedItem(fieldName);
    const stateField = stateForm.elements.namedItem(fieldName);
    if (planningField) {
      planningField.addEventListener('input', () => updateHoursControl(planningForm, '#planning-hours-control', source));
      planningField.addEventListener('change', () => updateHoursControl(planningForm, '#planning-hours-control', source));
    }
    if (stateField) {
      stateField.addEventListener('input', () => updateHoursControl(stateForm, '#state-hours-control', source));
      stateField.addEventListener('change', () => updateHoursControl(stateForm, '#state-hours-control', source));
    }
  });
  planningForm.addEventListener('submit', savePlanning);
  stateForm.addEventListener('submit', saveState);
  document.querySelector('#planning-dialog-close').addEventListener('click', () => document.querySelector('#planning-dialog').close());
  document.querySelector('#planning-dialog-cancel').addEventListener('click', () => document.querySelector('#planning-dialog').close());
  document.querySelector('#state-dialog-close').addEventListener('click', () => document.querySelector('#state-dialog').close());
  document.querySelector('#state-dialog-cancel').addEventListener('click', () => document.querySelector('#state-dialog').close());

  const rescheduleDialog = document.querySelector('#gantt-reschedule-dialog');
  const rescheduleForm = document.querySelector('#gantt-reschedule-form');
  rescheduleForm.elements.namedItem('start').addEventListener('change', updateGanttRescheduleCompare);
  rescheduleForm.elements.namedItem('end').addEventListener('change', updateGanttRescheduleCompare);
  rescheduleForm.addEventListener('submit', saveGanttReschedule);
  document.querySelector('#gantt-reschedule-close').addEventListener('click', () => rescheduleDialog.close());
  document.querySelector('#gantt-reschedule-cancel').addEventListener('click', () => rescheduleDialog.close());
  rescheduleDialog.addEventListener('close', () => {
    if (state.pendingReschedule) {
      state.pendingReschedule.revert();
      state.pendingReschedule = null;
    }
  });
}

/** Valida a sessão, prepara controles e executa a primeira carga da página. */
async function init() {
  try {
    await initializeAuthenticatedPage();
    bindInteractions();
    replaceLocalIcons();
    await loadPlanning();
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o planejamento.', 'error');
  }
}

init();
