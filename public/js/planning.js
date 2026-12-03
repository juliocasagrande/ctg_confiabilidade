import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage, redirectToLogin, canAccess } from './auth-session.js';
import { openMppSchedulerModal } from './mpp-scheduler-modal.js';
import { attachGanttDrag, diffIsoDays, formatDatePtBr } from './gantt-drag.mjs?v=20261203-1';

const state = {
  items: [], plants: [], types: [], states: [], year: new Date().getFullYear(),
  editingId: null, activeView: 'gantt', toastTimer: null, pendingReschedule: null
};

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

/** Escolhe um padrão visual estável para distinguir tipos nas barras do Gantt. */
function typePattern(typeId) {
  const patterns = [
    'none',
    'repeating-linear-gradient(135deg, rgba(255,255,255,.26) 0 3px, transparent 3px 8px)',
    'repeating-linear-gradient(90deg, rgba(255,255,255,.22) 0 2px, transparent 2px 7px)',
    'radial-gradient(circle at 3px 3px, rgba(255,255,255,.32) 1px, transparent 1.5px)',
    'repeating-linear-gradient(45deg, transparent 0 5px, rgba(0,0,0,.16) 5px 7px)',
    'linear-gradient(90deg, rgba(255,255,255,.24) 50%, transparent 50%)'
  ];
  return patterns[Math.abs(Number(typeId) || 0) % patterns.length];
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

/** Arredonda horas para duas casas decimais evitando -0. */
function roundHours(value) {
  const rounded = Math.round(Number(value) * 100) / 100;
  return Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

/** Formata horas com até duas casas decimais, evitando -0 por ruído de ponto flutuante. */
function formatHours(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  const clean = Math.abs(number) < 1e-9 ? 0 : number;
  return `${clean.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} h`;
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
          warningMessage = `As horas não expurgadas excedem o total do período (${formatHours(totalHours)}).`;
        } else {
          expurgoField.value = String(roundHours(Math.max(0, totalHours - naoParsed)));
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
    naoExpurgoField.value = nonPurgedHours !== null ? String(roundHours(Math.max(0, nonPurgedHours))) : '';
  }

  const totalLabelEl = box.querySelector('[data-hours-total-label]');
  const totalEl = box.querySelector('[data-hours-total]');
  const metaEl = box.querySelector('[data-hours-meta]');
  const purgedEl = box.querySelector('[data-hours-purged]');
  const nonPurgedEl = box.querySelector('[data-hours-non-purged]');
  const warningEl = box.querySelector('[data-hours-warning]');

  if (totalLabelEl) totalLabelEl.textContent = executionMode ? 'Total real de execução' : 'Total do período';
  if (totalEl) totalEl.textContent = totalHours !== null ? formatHours(totalHours) : '—';
  if (metaEl) {
    if (!validPeriod) {
      metaEl.textContent = executionMode ? 'Término real deve ser após o início' : 'Período inválido';
    } else if (executionMode) {
      metaEl.textContent = `${formatHoursMinutes(elapsedHours)} · ${formatDuration(days)} dia${Math.abs(days - 1) < 1e-6 ? '' : 's'}${dailyReturn ? ' · 12h/dia' : ''}`;
    } else {
      metaEl.textContent = `${days} dia${days === 1 ? '' : 's'}${dailyReturn ? ' · 12h/dia' : ''}`;
    }
  }
  if (purgedEl) purgedEl.textContent = purgedHours !== null ? formatHours(purgedHours) : '—';
  if (nonPurgedEl) nonPurgedEl.textContent = nonPurgedHours !== null ? formatHours(nonPurgedHours) : '—';
  box.classList.toggle('is-exceeded', exceeded);
  if (warningEl) {
    if (!warningMessage && nonPurgedHours !== null && nonPurgedHours < -1e-9) {
      warningMessage = `As horas expurgadas excedem o total do período em ${formatHours(Math.abs(nonPurgedHours))}.`;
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

/** Exibe uma mensagem temporária e reinicia o temporizador do toast. */
function showToast(message) {
  const toast = document.querySelector('#planning-toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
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

/** Preenche o filtro anual, mantendo o ano corrente selecionado por padrão. */
function populateYears() {
  const current = new Date().getFullYear();
  const select = document.querySelector('#planning-year-filter');
  select.innerHTML = Array.from({ length: 36 }, (_, index) => current - 5 + index)
    .map((year) => `<option value="${year}"${year === current ? ' selected' : ''}>${year}</option>`).join('');
}

/** Resolve a UHE selecionada dentro do catálogo carregado pela API. */
function selectedPlant() {
  const id = Number(document.querySelector('#planning-plant-filter').value);
  return state.plants.find((plant) => plant.id === id) || null;
}

/** Reconstrói as opções de UHE sem perder uma seleção ainda válida. */
function renderPlantOptions() {
  const select = document.querySelector('#planning-plant-filter');
  const current = select.value;
  select.innerHTML = `<option value="">Todas</option>${state.plants.map((plant) =>
    `<option value="${plant.id}">${escapeHtml(plant.acronym || plant.name)} — ${escapeHtml(plant.name)}</option>`
  ).join('')}`;
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

/** Limita as UGs à UHE selecionada ou lista todas quando não há filtro. */
function renderUnitOptions() {
  const select = document.querySelector('#planning-unit-filter');
  const current = select.value;
  const plant = selectedPlant();
  const units = plant ? plant.units : state.plants.flatMap((item) => item.units);
  select.innerHTML = `<option value="">Todas</option>${units.map((unit) =>
    `<option value="${unit.id}">${escapeHtml(unit.name)}</option>`
  ).join('')}`;
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

/** Preenche o filtro de tipos de manutenção e preserva a seleção corrente. */
function renderTypeOptions() {
  const select = document.querySelector('#planning-type-filter');
  const current = select.value;
  select.innerHTML = `<option value="">Todos</option>${state.types.map((type) =>
    `<option value="${type.id}">${escapeHtml(type.code)} — ${escapeHtml(type.name)}</option>`
  ).join('')}`;
  if ([...select.options].some((option) => option.value === current)) select.value = current;
}

/** Renderiza as legendas de estados e padrões de tipos presentes no resultado. */
function renderLegends() {
  document.querySelector('#status-legend').innerHTML = state.states.map((item) =>
    `<span><i class="legend-color" style="--status-color:${statusColor(item.name)}"></i>${escapeHtml(item.name)}</span>`
  ).join('');
  const usedTypes = state.types.filter((type) => state.items.some((item) => item.typeId === type.id));
  document.querySelector('#type-legend').innerHTML = usedTypes.length
    ? usedTypes.map((type) => `<span title="${escapeHtml(type.name)}"><i class="type-sample" style="--type-pattern:${typePattern(type.id)}"></i>${escapeHtml(type.code)}</span>`).join('')
    : '<span>Os tipos de manutenção serão identificados por padrões diferentes nas barras.</span>';
}

/** Resume a quantidade total e a distribuição dos registros por estado. */
function renderSummary() {
  const counts = new Map();
  state.items.forEach((item) => counts.set(item.status, (counts.get(item.status) || 0) + 1));
  const details = [...counts.entries()].map(([name, count]) => `${escapeHtml(name)}: <strong>${count}</strong>`).join(' · ');
  document.querySelector('#planning-summary').innerHTML = `<strong>${state.items.length}</strong> planejamento${state.items.length === 1 ? '' : 's'}${details ? ` · ${details}` : ''}`;
}

/** Calcula o deslocamento, em dias, de uma data em relação ao início do ano. */
function dayOffset(date, year) {
  return Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.UTC(year, 0, 1)) / 86400000);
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
  const showHoursBreakdown = normalize(item.status) === 'executado' || Number(item.expurgoHoras) > 0 || item.hasRealTime;
  const canDrag = canAccess('PLANEJAMENTO', 'EDITAR', item.plantId) && normalize(item.status) !== 'executado';
  return `<strong>${escapeHtml(item.description)}${item.isAutoGenerated ? ' <span class="mpp-auto-tag">Auto</span>' : ''}</strong>
    <span><b>UHE / UG:</b> ${escapeHtml(item.plant)} / ${escapeHtml(item.unitName)}</span>
    <span><b>Tipo:</b> ${escapeHtml(item.typeCode)} — ${escapeHtml(item.typeName)}</span>
    <span><b>Classificação:</b> ${escapeHtml(item.classification || '—')}</span>
    <span><b>${item.hasRealTime ? 'Período real' : 'Período'}:</b> ${periodLabel}</span>
    <span><b>Duração:</b> ${formatDuration(item.durationDays)} dia${Number(item.durationDays) === 1 ? '' : 's'}${showHoursBreakdown ? ` (${formatHours(totalHours)})` : ''}</span>
    ${showHoursBreakdown ? `<span><b>Horas expurgadas:</b> ${formatHours(item.expurgoHoras)} · <b>Não expurgadas:</b> ${formatHours(item.indispHoras)}</span>` : ''}
    <span><b>Status:</b> ${escapeHtml(item.status)}</span>
    ${item.isAutoGenerated ? '<span><b>Origem:</b> Programada automaticamente (MPP)</span>' : ''}
    <span><b>Observação:</b> ${escapeHtml(item.observation || '—')}</span>
    <small>${canDrag ? 'Clique para editar ou arraste a barra para reprogramar as datas.' : 'Clique na barra para abrir o planejamento.'}</small>`;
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

/** Agrupa planejamentos por UHE/UG e desenha uma única faixa anual por máquina. */
function renderGantt() {
  const container = document.querySelector('#gantt-container');
  document.querySelector('#gantt-title').textContent = `Planejamento ${state.year}`;
  const ganttItems = state.items.filter((item) => normalize(item.status) !== 'cancelado');
  if (!ganttItems.length) {
    container.innerHTML = '<div class="view-message">Nenhum planejamento encontrado para os filtros selecionados.</div>';
    return;
  }
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const daysInYear = (Date.UTC(state.year + 1, 0, 1) - Date.UTC(state.year, 0, 1)) / 86400000;
  const now = new Date();
  const todayPercent = now.getUTCFullYear() === state.year
    ? Math.max(0, Math.min(100, (dayOffset(now.toISOString().slice(0, 10), state.year) / daysInYear) * 100))
    : -1;
  const groups = [...ganttItems.reduce((map, item) => {
    const key = `${item.plantId}:${item.unitId}`;
    if (!map.has(key)) map.set(key, { plant: item.plant, unitName: item.unitName, items: [] });
    map.get(key).items.push(item);
    return map;
  }, new Map()).values()];
  container.innerHTML = `<div class="gantt">
    <div class="gantt-head"><div class="gantt-label-head">UHE / UG</div><div class="gantt-months">${months.map((month) => `<span>${month}</span>`).join('')}</div></div>
    ${groups.map((group) => {
      const bars = [...group.items].sort((a, b) => Number(b.durationDays) - Number(a.durationDays)).map((item) => {
        const startDay = Math.max(0, dayOffset(item.start, state.year));
        const endDay = Math.min(daysInYear - 1, dayOffset(item.end, state.year));
        const left = (startDay / daysInYear) * 100;
        const width = ((Math.max(endDay - startDay + 1, 1)) / daysInYear) * 100;
        const canEdit = canAccess('PLANEJAMENTO', 'EDITAR', item.plantId);
        const canDrag = canEdit && normalize(item.status) !== 'executado';
        const accessibleLabel = `${item.description}${item.isAutoGenerated ? ' (Automática)' : ''} — ${formatDate(item.start)} a ${formatDate(item.end)} — ${item.status}`;
        return `<button class="gantt-bar gantt-grouped-bar${item.isAutoGenerated ? ' gantt-bar-auto' : ''}" type="button" ${canEdit ? `data-edit="${escapeHtml(item.id)}"` : ''} ${canDrag ? 'data-gantt-draggable="1"' : ''} data-gantt-item="${escapeHtml(item.id)}" style="--start:${left}%;--width:${width}%;--status-color:${statusColor(item.status)};--type-pattern:${typePattern(item.typeId)}" aria-label="${escapeHtml(accessibleLabel)}"></button>`;
      }).join('');
      return `<div class="gantt-row gantt-grouped-row">
        <div class="gantt-label"><strong>${escapeHtml(group.unitName)}</strong><span>${escapeHtml(group.plant)} · ${group.items.length} manutenç${group.items.length === 1 ? 'ão' : 'ões'}</span></div>
        <div class="gantt-track">${todayPercent >= 0 ? `<i class="gantt-today" style="--today:${todayPercent}%" title="Hoje"></i>` : ''}${bars}</div>
      </div>`;
    }).join('')}
  </div>`;
  const itemsById = new Map(ganttItems.map((entry) => [entry.id, entry]));
  bindItemActions(container);
  bindGanttTooltips(container);
  attachGanttDrag({
    container,
    year: state.year,
    getItem: (bar) => itemsById.get(Number(bar.dataset.ganttItem)),
    onDrop: openGanttRescheduleDialog
  });
}

/** Renderiza uma linha detalhada para cada planejamento filtrado. */
function renderTable() {
  const body = document.querySelector('#planning-table-body');
  body.innerHTML = state.items.length ? state.items.map((item) => {
    const startText = item.hasRealTime ? formatDateTime(item.startDateTime) : formatDate(item.start);
    const endText = item.hasRealTime ? formatDateTime(item.endDateTime) : formatDate(item.end);
    const totalHours = Number(item.durationDays) * (item.dailyReturn ? 12 : 24);
    const durationMeta = item.hasRealTime || Number(item.expurgoHoras) > 0
      ? `<small>${formatHours(totalHours)}</small>`
      : '';
    return `
    <tr>
      <td><span class="cell-stack"><strong>${escapeHtml(item.plant)} / ${escapeHtml(item.unitName)}</strong><small>#${escapeHtml(item.id)}</small></span></td>
      <td><span class="cell-stack"><strong>${escapeHtml(item.description)}${item.isAutoGenerated ? '<span class="mpp-auto-tag" title="Programada automaticamente (MPP)">Auto</span>' : ''}</strong><small>${escapeHtml(item.typeCode)} — ${escapeHtml(item.typeName)}</small></span></td>
      <td>${startText}<br />${endText}</td>
      <td><span class="cell-stack"><span>${formatDuration(item.durationDays)} dia${Number(item.durationDays) === 1 ? '' : 's'}</span>${durationMeta}</span></td>
      <td><span class="status-pill-planning" style="--status-color:${statusColor(item.status)}">${escapeHtml(item.status)}</span></td>
      <td><span class="planning-observation" title="${escapeHtml(item.observation || '—')}">${escapeHtml(item.observation || '—')}</span></td>
      <td><div class="table-actions">${actionButtons(item, true)}</div></td>
    </tr>`;
  }).join('') : '<tr><td colspan="7" class="view-message">Nenhum planejamento encontrado para os filtros selecionados.</td></tr>';
  bindItemActions(body);
}

/** Sincroniza as duas visualizações, legendas, resumo, ícones e atualização. */
function renderAll() {
  renderLegends();
  renderSummary();
  renderGantt();
  renderTable();
  replaceLocalIcons(document.querySelector('.planning-page'));
  document.querySelector('#planning-update').textContent = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date());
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
function buildPlanningSheetXml() {
  const headers = [
    'Polo', 'Unidade', 'Unid. Geradora', 'Tipo de manutenção', 'Descrição da manutenção',
    'Classificação', 'Início', 'Término', 'Duração da manutenção', 'Status da manutenção', 'Observação'
  ];
  const rows = [
    `<row r="1">${headers.map((header, index) => xlsxCell(header, 1, index + 1, 1)).join('')}</row>`,
    ...state.items.map((item, index) => {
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
  const lastRow = state.items.length + 1;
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
function buildPlanningWorkbook() {
  return createZip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Planejamento" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF005BAC"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': buildPlanningSheetXml()
  });
}

/** Baixa os registros filtrados como XLSX ou informa quando não existem dados. */
function exportPlanningToExcel() {
  if (!state.items.length) {
    showToast('Não há planejamentos para exportar com os filtros atuais.');
    return;
  }
  const blob = new Blob([buildPlanningWorkbook()], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `planejamento-${state.year}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  showToast('Dados do planejamento exportados para Excel.');
}

/** Consulta os filtros atuais, atualiza catálogos e redesenha toda a página. */
async function loadPlanning() {
  const filters = new URLSearchParams({ year: document.querySelector('#planning-year-filter').value });
  const plant = document.querySelector('#planning-plant-filter').value;
  const unit = document.querySelector('#planning-unit-filter').value;
  const type = document.querySelector('#planning-type-filter').value;
  if (plant) filters.set('plant', plant);
  if (unit) filters.set('unit', unit);
  if (type) filters.set('type', type);
  const data = await getJson(`/api/planning?${filters}`);
  state.items = Array.isArray(data.items) ? data.items : [];
  state.plants = Array.isArray(data.plants) ? data.plants : [];
  state.types = Array.isArray(data.types) ? data.types : [];
  state.states = Array.isArray(data.states) ? data.states : [];
  state.year = Number(data.year);
  renderPlantOptions();
  renderUnitOptions();
  renderTypeOptions();
  renderAll();
  const currentPlant = document.querySelector('#planning-plant-filter').value;
  const canEditAny = currentPlant ? canAccess('PLANEJAMENTO','EDITAR',currentPlant) : state.plants.some(plant=>canAccess('PLANEJAMENTO','EDITAR',plant.id));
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
  const editablePlants = state.plants.filter(plant=>canAccess('PLANEJAMENTO','EDITAR',plant.id));
  if (!editablePlants.length) return;
  const form = document.querySelector('#planning-form');
  state.editingId = null;
  form.reset();
  setFormOptions();
  const filterPlant = document.querySelector('#planning-plant-filter').value;
  const filterUnit = document.querySelector('#planning-unit-filter').value;
  setValue(form, 'plantId', canAccess('PLANEJAMENTO','EDITAR',filterPlant || null) && editablePlants.some(plant=>String(plant.id)===filterPlant) ? filterPlant : editablePlants[0].id);
  renderDialogUnits(filterUnit);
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
    showToast(state.editingId ? 'Planejamento atualizado e novo estado registrado.' : 'Planejamento inserido no estado Planejado.');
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
    showToast('Planejamento reprogramado com sucesso.');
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
    showToast(`Planejamento atualizado para ${target?.name || 'o novo estado'}.`);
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
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  document.querySelector('#new-planning-button').addEventListener('click', openNewDialog);
  document.querySelector('#recalc-mpp-button')?.addEventListener('click', () => {
    const plantId = Number(document.querySelector('#planning-plant-filter').value) || null;
    const unitId = Number(document.querySelector('#planning-unit-filter').value) || null;
    const year = Number(document.querySelector('#planning-year-filter').value) || new Date().getFullYear();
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
        showToast(`${res.createdCount} MPP(s) programada(s)${res.replacedCount ? ` (${res.replacedCount} substituída(s))` : ''}.`);
      }
    });
  });
  document.querySelector('#export-planning-button').addEventListener('click', exportPlanningToExcel);
  document.querySelector('#planning-refresh').addEventListener('click', async () => {
    try { await loadPlanning(); showToast('Planejamentos atualizados.'); } catch (error) { showToast(error.message); }
  });
  document.querySelector('#planning-plant-filter').addEventListener('change', async () => { renderUnitOptions(); await loadPlanning(); });
  document.querySelector('#planning-unit-filter').addEventListener('change', () => void loadPlanning());
  document.querySelector('#planning-type-filter').addEventListener('change', () => void loadPlanning());
  document.querySelector('#planning-year-filter').addEventListener('change', () => void loadPlanning());
  const planningForm = document.querySelector('#planning-form');
  const stateForm = document.querySelector('#state-form');
  planningForm.elements.namedItem('plantId').addEventListener('change', () => renderDialogUnits());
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
    populateYears();
    bindInteractions();
    replaceLocalIcons();
    await loadPlanning();
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o planejamento.');
  }
}

init();
