import { getJson } from './api.js';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage, redirectToLogin, canAccess } from './auth-session.js?v=20261210-sidebar';
import { openMppSchedulerModal } from './mpp-scheduler-modal.js?v=20261208-8';
import { createToast } from './ui-feedback.mjs?v=20261210-1';
import { attachGanttClipboard, attachGanttDrag, assignGanttLanes, diffIsoDays, formatDatePtBr } from './gantt-drag.mjs?v=20261210-1';
import {
  bindGanttScale, bindScrollableGanttTooltip, createMultiSelectFilter, formatYearRange, ganttCalendar,
  isHdfMaintenanceType, maintenanceBarColor, maintenanceSearch, poloNames, renderMaintenanceLegend
} from './gantt-controls.mjs?v=20261208-5';
import {
  FALLBACK_ONS_CLASSIFICATIONS,
  classificationBadgeInfo,
  computeDefaultExpurgoHours,
  defaultClassificationForTypeCode,
  normalizeOnsClassificationCode
} from './planning-ons.mjs?v=20261208-1';
import {
  DEFAULT_PARTIAL_SCHEDULE,
  LEGACY_DAILY_RETURN_SCHEDULE,
  calculatePartialScheduleHours,
  formatPartialScheduleBadge,
  normalizePartialSchedule,
  timeRangeHours,
  validatePartialSchedule
} from './partial-schedule.mjs?v=20261209-1';
import { createPlanningCascadeController } from './planning-cascade.mjs?v=20261210-9';

const currentYear = new Date().getFullYear();

const state = {
  items: [], plants: [], types: [], states: [], classifications: [...FALLBACK_ONS_CLASSIFICATIONS],
  year: currentYear, endYear: currentYear,
  editingId: null, activeView: 'gantt', pendingReschedule: null, pendingDuplicate: null,
  undoStack: [], undoing: false, searchText: ''
};

const showToast = createToast('#planning-toast', 3200);
let readYearRange;
let poloFilter;
let plantFilter;
let unitFilter;
let typeFilter;
let updateGanttScale;
let ganttClipboard = null;
let planningRequest = 0;
let cascadeController = null;
let cascadeRequest = 0;
let cascadeDirty = true;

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

function hasCustomManualDuration(item) {
  if (!item || normalize(item.status) === 'executado' || item.hasRealTime || item.partialSchedule) return false;
  const durationDays = Number(item.durationDays);
  if (!Number.isFinite(durationDays) || durationDays < 0) return false;
  return Math.abs(durationDays - diffIsoDays(item.start, item.end)) > 1e-6;
}

function customDurationHours(item) {
  return hasCustomManualDuration(item)
    ? Number(item.durationDays) * (item.dailyReturn ? 12 : 24)
    : null;
}

function formatPlannedHdfHours(item) {
  if (item.plannedHdfDurationDays != null) {
    return formatHours(item.plannedHdfDurationDays * (item.dailyReturn ? 12 : 24), HDF_HOUR_PRECISION);
  }
  const manualHours = customDurationHours(item);
  return manualHours == null ? null : formatHours(manualHours, HDF_HOUR_PRECISION);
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

/** Lê a configuração de horário parcial diretamente do formulário de planejamento. */
function readPartialScheduleFromForm(form) {
  const enabled = Boolean(form.elements.namedItem('partialDayEnabled')?.checked);
  if (!enabled) return null;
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

/** Preenche os controles de horário parcial do formulário de planejamento. */
function applyPartialScheduleToForm(form, rawSchedule = null) {
  const schedule = normalizePartialSchedule(rawSchedule);
  const cfg = schedule || DEFAULT_PARTIAL_SCHEDULE;
  const enabledField = form.elements.namedItem('partialDayEnabled');
  if (enabledField) enabledField.checked = Boolean(schedule);
  setValue(form, 'partialWeekdayStart', cfg.weekdayStart);
  setValue(form, 'partialWeekdayEnd', cfg.weekdayEnd);
  const incField = form.elements.namedItem('partialIncludeWeekends');
  if (incField) incField.checked = Boolean(cfg.includeWeekends);
  const customField = form.elements.namedItem('partialCustomWeekend');
  if (customField) customField.checked = Boolean(cfg.customWeekendHours);
  const satEnField = form.elements.namedItem('partialSaturdayEnabled');
  if (satEnField) satEnField.checked = cfg.saturdayEnabled !== false;
  setValue(form, 'partialSaturdayStart', cfg.saturdayStart || cfg.weekdayStart);
  setValue(form, 'partialSaturdayEnd', cfg.saturdayEnd || cfg.weekdayEnd);
  const sunEnField = form.elements.namedItem('partialSundayEnabled');
  if (sunEnField) sunEnField.checked = cfg.sundayEnabled !== false;
  setValue(form, 'partialSundayStart', cfg.sundayStart || cfg.weekdayStart);
  setValue(form, 'partialSundayEnd', cfg.sundayEnd || cfg.weekdayEnd);
}

/** Sincroniza visibilidade, badges e resumo do painel de horário parcial no modal. */
function syncPartialSchedulePanelUI(form, startValue, endValue) {
  const panel = document.querySelector('#planning-partial-schedule-panel');
  if (!panel || form.id !== 'planning-form') return { enabled: false, calc: null, error: '' };
  const executionMode = form.dataset.executionMode === '1';
  const enabled = !executionMode && Boolean(form.elements.namedItem('partialDayEnabled')?.checked);
  panel.hidden = !enabled;
  if (!enabled) return { enabled: false, calc: null, error: '' };

  const schedule = readPartialScheduleFromForm(form);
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

  if (wdBadge) wdBadge.textContent = Number.isFinite(wdHours) ? `${formatHours(wdHours, 2)}/dia` : 'Inválido';
  if (satBadge) satBadge.textContent = !schedule.saturdayEnabled ? 'Folga' : (Number.isFinite(satHours) ? formatHours(satHours, 2) : 'Inválido');
  if (sunBadge) sunBadge.textContent = !schedule.sundayEnabled ? 'Folga' : (Number.isFinite(sunHours) ? formatHours(sunHours, 2) : 'Inválido');

  try {
    validatePartialSchedule(schedule);
    if (startValue && endValue && endValue >= startValue) {
      const calc = calculatePartialScheduleHours(startValue, endValue, schedule);
      if (summaryEl) {
        summaryEl.classList.remove('is-error');
        summaryEl.textContent = `${calc.summaryText} · Total: ${formatHours(calc.totalHours, 2)}`;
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

/** Atualiza o painel de controle e sincroniza horas expurgadas e não expurgadas do modal. */
function updateHoursControl(form, boxSelector, source = 'period') {
  const box = document.querySelector(boxSelector);
  if (!box) return;
  const executionMode = form.dataset.executionMode === '1';
  const startValue = form.elements.namedItem('start')?.value || '';
  const endValue = form.elements.namedItem('end')?.value || '';
  const expurgoField = form.elements.namedItem('expurgoHoras');
  const naoExpurgoField = form.elements.namedItem('naoExpurgoHoras');
  const manualCheckbox = form.elements.namedItem('manualHoursEnabled');
  const partialCheckbox = form.elements.namedItem('partialDayEnabled');

  if (source === 'partialToggle') {
    if (partialCheckbox?.checked && manualCheckbox?.checked) {
      manualCheckbox.checked = false;
    }
    delete form.dataset.plannedHdfDurationDays;
    delete form.dataset.plannedHdfTypeId;
    delete form.dataset.expurgoAutoComputed;
  }

  if (source === 'manualToggle') {
    delete form.dataset.expurgoAutoByClassification;
    if (manualCheckbox?.checked) {
      if (partialCheckbox?.checked) partialCheckbox.checked = false;
      if (form.dataset.expurgoAutoComputed === '1' && expurgoField) {
        expurgoField.value = '0';
      }
      delete form.dataset.expurgoAutoComputed;
    } else {
      delete form.dataset.plannedHdfDurationDays;
      delete form.dataset.plannedHdfTypeId;
      delete form.dataset.expurgoAutoComputed;
    }
  }

  const manualMode = !executionMode && Boolean(manualCheckbox?.checked);
  const partialState = syncPartialSchedulePanelUI(form, startValue, endValue);
  const partialMode = !executionMode && !manualMode && partialState.enabled;
  const dailyReturn = !partialMode && form.dataset.dailyReturn === '1';
  const hoursPerDay = dailyReturn ? 12 : 24;
  const typeField = form.elements.namedItem('typeId');
  const usePlannedHdfDuration = !executionMode && !manualMode && !partialMode && form.dataset.plannedHdfDurationDays !== undefined
    && (!typeField || typeField.value === form.dataset.plannedHdfTypeId);
  const fractionDigits = (usePlannedHdfDuration || manualMode) ? HDF_HOUR_PRECISION : 2;

  const startMs = parseInputDateTimeMs(startValue, executionMode);
  const endMs = parseInputDateTimeMs(endValue, executionMode);
  const validPeriod = Number.isFinite(startMs) && Number.isFinite(endMs)
    && (executionMode ? endMs > startMs : endMs >= startMs);

  const totalLabelEl = box.querySelector('[data-hours-total-label]');
  const totalEl = box.querySelector('[data-hours-total]');
  const metaEl = box.querySelector('[data-hours-meta]');
  const purgedEl = box.querySelector('[data-hours-purged]');
  const nonPurgedEl = box.querySelector('[data-hours-non-purged]');
  const warningEl = box.querySelector('[data-hours-warning]');

  if (manualMode) {
    const expurgoRaw = String(expurgoField?.value ?? '').trim().replace(',', '.');
    const expurgoParsed = expurgoRaw === '' ? 0 : Number(expurgoRaw);
    const validExpurgo = Number.isFinite(expurgoParsed) && expurgoParsed >= 0;

    const naoRaw = String(naoExpurgoField?.value ?? '').trim().replace(',', '.');
    const naoParsed = naoRaw === '' ? 0 : Number(naoRaw);
    const validNao = Number.isFinite(naoParsed) && naoParsed >= 0;

    const purgedHours = validExpurgo ? expurgoParsed : null;
    const nonPurgedHours = validNao ? naoParsed : null;
    const totalHours = purgedHours !== null && nonPurgedHours !== null ? purgedHours + nonPurgedHours : null;
    const days = validPeriod ? Math.floor((endMs - startMs) / 86400000) + 1 : null;
    const maxPeriodHours = days !== null ? days * hoursPerDay : null;

    let warningMessage = '';
    if (!validExpurgo || !validNao) {
      warningMessage = 'Informe valores válidos maiores ou iguais a zero para as horas.';
    } else if (totalHours !== null && maxPeriodHours !== null && totalHours > maxPeriodHours + 1e-7) {
      warningMessage = `O total manual (${formatHours(totalHours, fractionDigits)}) excede o limite de ${hoursPerDay} h/dia para ${days} dia${days === 1 ? '' : 's'} (máx. ${formatHours(maxPeriodHours, 2)}).`;
    }
    const exceeded = Boolean(warningMessage);

    if (totalLabelEl) totalLabelEl.textContent = 'Total manual';
    if (totalEl) totalEl.textContent = totalHours !== null ? formatHours(totalHours, fractionDigits) : '—';
    if (metaEl) {
      metaEl.textContent = validPeriod
        ? `Inserção manual · ${days} dia${days === 1 ? '' : 's'} (máx. ${formatHours(maxPeriodHours, 2)})`
        : 'Período inválido';
    }
    if (purgedEl) purgedEl.textContent = purgedHours !== null ? formatHours(purgedHours, fractionDigits) : '—';
    if (nonPurgedEl) nonPurgedEl.textContent = nonPurgedHours !== null ? formatHours(nonPurgedHours, fractionDigits) : '—';
    box.classList.toggle('is-exceeded', exceeded);
    if (warningEl) {
      warningEl.hidden = !warningMessage;
      warningEl.textContent = warningMessage;
    }
    return;
  }

  let days = null;
  let elapsedHours = null;
  let totalHours = null;
  if (validPeriod) {
    if (executionMode) {
      elapsedHours = (endMs - startMs) / 3600000;
      days = elapsedHours / 24;
      totalHours = dailyReturn ? elapsedHours / 2 : elapsedHours;
    } else if (partialMode) {
      days = Math.floor((endMs - startMs) / 86400000) + 1;
      totalHours = partialState.calc ? partialState.calc.totalHours : null;
    } else if (usePlannedHdfDuration) {
      totalHours = Number(form.dataset.plannedHdfDurationDays) * hoursPerDay;
    } else {
      days = Math.floor((endMs - startMs) / 86400000) + 1;
      totalHours = days * hoursPerDay;
    }
  }

  let warningMessage = partialMode && partialState.error ? partialState.error : '';
  if ((source === 'period' || source === 'partialToggle') && form.id === 'planning-form' && form.dataset.expurgoAutoByClassification === '1' && expurgoField && totalHours !== null) {
    const classCode = form.elements.namedItem('classification')?.value || 'GUM';
    const defaultExpurgo = computeDefaultExpurgoHours(classCode, totalHours, state.classifications);
    expurgoField.value = String(roundHours(defaultExpurgo, fractionDigits));
    delete form.dataset.expurgoAutoComputed;
  } else if (source === 'nonPurged' && naoExpurgoField && expurgoField && totalHours !== null) {
    delete form.dataset.expurgoAutoByClassification;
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
        form.dataset.expurgoAutoComputed = '1';
      }
    }
  } else if (source === 'purged') {
    delete form.dataset.expurgoAutoComputed;
    delete form.dataset.expurgoAutoByClassification;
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

  if (totalLabelEl) totalLabelEl.textContent = executionMode ? 'Total real de execução' : 'Total do período';
  if (totalEl) totalEl.textContent = totalHours !== null ? formatHours(totalHours, fractionDigits) : '—';
  if (metaEl) {
    if (!validPeriod) {
      metaEl.textContent = executionMode ? 'Término real deve ser após o início' : 'Período inválido';
    } else if (executionMode) {
      metaEl.textContent = `${formatHoursMinutes(elapsedHours)} · ${formatDuration(days)} dia${Math.abs(days - 1) < 1e-6 ? '' : 's'}${dailyReturn ? ' · 12h/dia' : ''}`;
    } else if (partialMode) {
      metaEl.textContent = partialState.calc ? partialState.calc.summaryText : 'Horário parcial inválido';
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
  const manualWrap = document.querySelector('#planning-manual-hours-wrap');
  if (manualWrap && form.id === 'planning-form') {
    manualWrap.hidden = isExecution;
  }
  const partialWrap = document.querySelector('#planning-partial-day-wrap');
  const partialPanel = document.querySelector('#planning-partial-schedule-panel');
  if (partialWrap && form.id === 'planning-form') {
    partialWrap.hidden = isExecution;
  }
  if (partialPanel && form.id === 'planning-form' && isExecution) {
    partialPanel.hidden = true;
  }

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

function plantsInPolos(polos = poloFilter.values()) {
  return polos.length ? state.plants.filter((plant) => polos.includes(plant.complexName)) : state.plants;
}

function renderPlantOptions() {
  plantFilter.render(plantsInPolos().map((plant) => ({
    id: plant.id,
    label: plant.acronym ? `${plant.acronym} — ${plant.name}` : plant.name
  })));
}

function selectedPlants() {
  const selected = plantFilter.values();
  const plants = plantsInPolos();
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
  typeFilter.render(state.types.map((type) => ({ id: type.id, code: type.code, label: `${type.code} — ${type.name}` })));
}

function filteredPlanningItems() {
  const selectedTypes = new Set(typeFilter.values());
  if (!selectedTypes.size) return [];
  const matches = maintenanceSearch(state.searchText);
  return state.items.filter((item) => {
    if (!selectedTypes.has(String(item.typeId))) return false;
    return !matches || matches([
      item.plant, item.complexName, item.unitName, item.typeCode, item.typeName,
      item.description, item.fullDescription, item.classification, item.status,
      item.legend, item.observation
    ]);
  });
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
  const showHoursBreakdown = normalize(item.status) === 'executado' || Number(item.expurgoHoras) > 0 || item.hasRealTime || hasCustomManualDuration(item) || Boolean(item.partialSchedule);
  const canDrag = canAccess('PLANEJAMENTO', 'EDITAR', item.plantId);
  const partialBadge = item.partialSchedule ? formatPartialScheduleBadge(item.partialSchedule) : '';
  const durationLabel = item.partialSchedule
    ? `${formatHours(totalHours, 2)} · ${partialBadge}`
    : (hdfHoursLabel ?? `${formatDuration(item.durationDays)} dia${Number(item.durationDays) === 1 ? '' : 's'}${item.dailyReturn ? ' · 12h/dia' : ''}`);
  const fullDescription = String(item.fullDescription || '').trim();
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
    ${fullDescription && fullDescription !== String(item.description || '').trim() ? `<div class="gantt-tip-desc"><strong>Observações Gerais:</strong> ${escapeHtml(fullDescription)}</div>` : ''}
    ${item.observation ? `<div class="gantt-tip-obs"><strong>Obs.:</strong> ${escapeHtml(item.observation)}</div>` : ''}
    <div class="gantt-tip-hint">${canDrag ? 'Clique para editar · arraste para reprogramar/trocar UG · Ctrl+C/X/V · Del · Ctrl+Z · Ctrl+S' : 'Clique na barra para visualizar detalhes'}</div>
  `;
}

/** Liga mouse, foco e rolagem ao tooltip único compartilhado pelo Gantt (sem layout thrashing no mousemove). */
function bindGanttTooltips(container) {
  const itemsById = new Map(state.items.map((item) => [item.id, item]));
  bindScrollableGanttTooltip(container, '[data-gantt-item]', (bar) => {
    const item = itemsById.get(Number(bar.dataset.ganttItem));
    return item && { accent: statusColor(item.status), content: () => ganttTooltipContent(item) };
  });
}

/** Localiza os metadados de UHE e UG a partir de `unitId`. */
function findUnitMeta(unitId) {
  const numId = Number(unitId);
  for (const plant of state.plants) {
    const unit = plant.units.find((entry) => Number(entry.id) === numId);
    if (unit) {
      return { plantId: plant.id, plant: plant.name, unitId: unit.id, unitName: unit.name };
    }
  }
  return null;
}

/** Resolve o alvo de linha/UG para arraste e Ctrl+V no Gantt, validando permissão de edição. */
function getPlanningRowTarget(rowEl) {
  if (!rowEl) return null;
  const plantId = Number(rowEl.dataset.plantId);
  const unitId = Number(rowEl.dataset.unitId);
  if (!Number.isInteger(plantId) || plantId <= 0 || !Number.isInteger(unitId) || unitId <= 0) return null;
  if (!canAccess('PLANEJAMENTO', 'EDITAR', plantId)) return null;
  const plant = rowEl.dataset.plantName || '';
  const unitName = rowEl.dataset.unitName || '';
  return {
    key: `${plantId}:${unitId}`,
    plantId,
    unitId,
    plant,
    unitName,
    label: plant ? `${plant} / ${unitName}` : unitName,
    shortLabel: unitName
  };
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
    if (!map.has(key)) map.set(key, { plantId: item.plantId, unitId: item.unitId, plant: item.plant, unitName: item.unitName, items: [] });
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
      return `<div class="gantt-row gantt-grouped-row" data-gantt-row-key="${group.plantId}:${group.unitId}" data-plant-id="${group.plantId}" data-unit-id="${group.unitId}" data-plant-name="${escapeHtml(group.plant)}" data-unit-name="${escapeHtml(group.unitName)}">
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
    getRowTarget: getPlanningRowTarget,
    onDrop: openGanttRescheduleDialog
  });
  ganttClipboard?.syncHighlight();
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

/** Gera a planilha com os itens filtrados e as observações de cada planejamento. */
function buildPlanningSheetXml(items, yearRange) {
  const headers = [
    'Polo', 'Unidade', 'Unid. Geradora', 'Tipo de manutenção', 'Descrição da manutenção',
    'Classificação', 'Início', 'Término', 'Duração da manutenção', 'Status da manutenção', 'Observação',
    'Observações Gerais'
  ];
  const headerRow = 4;
  const firstDataRow = headerRow + 1;
  const lastRow = headerRow + items.length;
  const lastColumn = excelColumnName(headers.length);
  const makeRow = (number, values, style, height) => (
    `<row r="${number}"${height ? ` ht="${height}" customHeight="1"` : ''}>${values.map((value, column) => xlsxCell(value, number, column + 1, style)).join('')}</row>`
  );
  const rows = [
    makeRow(1, ['Planejamento de Manutenções'], 1, 26),
    makeRow(2, [`Período de planejamento · ${yearRange}`], 2, 18),
    makeRow(headerRow, headers, 3, 26),
    ...items.map((item, index) => {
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
        item.observation,
        item.fullDescription
      ];
      return makeRow(firstDataRow + index, values, index % 2 === 0 ? 4 : 5);
    })
  ].join('');
  const widths = [18, 18, 18, 28, 38, 18, 13, 13, 24, 24, 45, 65];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastColumn}${lastRow}"/>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerRow}" topLeftCell="A${firstDataRow}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="16"/>
  <cols>${widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')}</cols>
  <sheetData>${rows}</sheetData>
  <autoFilter ref="A${headerRow}:${lastColumn}${lastRow}"/>
  <mergeCells count="2"><mergeCell ref="A1:${lastColumn}1"/><mergeCell ref="A2:${lastColumn}2"/></mergeCells>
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
function buildPlanningWorkbook(items, yearRange) {
  return createZip({
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Planejamento" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="10"/><color rgb="FF152D42"/><name val="Arial"/></font>
    <font><b/><sz val="16"/><color rgb="FF123A5A"/><name val="Arial"/></font>
    <font><sz val="10"/><color rgb="FF475B70"/><name val="Arial"/></font>
    <font><b/><sz val="10"/><color rgb="FF123A5A"/><name val="Arial"/></font>
  </fonts>
  <fills count="4">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEAF0F6"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF7FAFC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top style="thin"><color rgb="FFC8D6E5"/></top><bottom style="medium"><color rgb="FF123A5A"/></bottom><diagonal/></border>
    <border><left/><right/><top/><bottom style="hair"><color rgb="FFD9E2EC"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="2" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="3" borderId="2" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`,
    'xl/worksheets/sheet1.xml': buildPlanningSheetXml(items, yearRange)
  });
}

/** Baixa os registros filtrados como XLSX ou informa quando não existem dados. */
function exportPlanningToExcel() {
  const items = filteredPlanningItems();
  if (!items.length) {
    showToast('Não há planejamentos para exportar com os filtros atuais.', 'warning');
    return;
  }
  const yearRange = formatYearRange(state.year, state.endYear);
  const blob = new Blob([buildPlanningWorkbook(items, yearRange)], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `planejamento-${yearRange}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  showToast('Dados do planejamento exportados para Excel.', 'success');
}

/** Consulta os filtros atuais, atualiza catálogos e redesenha toda a página. */
async function loadPlanning() {
  const requestId = ++planningRequest;
  const [year, endYear] = readYearRange();
  const filters = new URLSearchParams({ year, endYear });
  const explicitPlants = plantFilter.values();
  const polos = poloFilter.values();
  const ids = explicitPlants.length ? explicitPlants : polos.length ? plantsInPolos(polos).map((plant) => plant.id) : [];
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
  if (Array.isArray(data.classifications) && data.classifications.length) {
    state.classifications = data.classifications;
  }
  state.year = year;
  state.endYear = endYear;
  poloFilter.render(poloNames(state.plants).map((name) => ({ id: name, label: name })));
  renderPlantOptions();
  renderUnitOptions();
  renderTypeOptions();
  renderAll();
  cascadeDirty = true;
  if (state.activeView === 'cascade') {
    void loadCascade();
  }
  document.querySelector('#planning-update').textContent = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date());
  const canEditAny = selectedPlants().some((plant) => canAccess('PLANEJAMENTO', 'EDITAR', plant.id));
  document.querySelector('#new-planning-button').hidden = !canEditAny;
  const recalcBtn = document.querySelector('#recalc-mpp-button');
  if (recalcBtn) recalcBtn.hidden = !canEditAny;
}

/** Preenche os catálogos do diálogo e lista todos os estados aceitos na edição. */
function setFormOptions(currentClassification = '') {
  const form = document.querySelector('#planning-form');
  const plantSelect = form.elements.namedItem('plantId');
  plantSelect.innerHTML = '<option value="">Selecione</option>' + state.plants.filter(plant=>canAccess('PLANEJAMENTO','EDITAR',plant.id)).map((plant) => `<option value="${plant.id}">${escapeHtml(plant.acronym)} — ${escapeHtml(plant.name)}</option>`).join('');
  form.elements.namedItem('typeId').innerHTML = '<option value="">Selecione</option>' + state.types.map((type) => `<option value="${type.id}">${escapeHtml(type.code)} — ${escapeHtml(type.name)}</option>`).join('');
  const classList = state.classifications.length ? state.classifications : FALLBACK_ONS_CLASSIFICATIONS;
  const classOptions = classList.map((entry) => `<option value="${escapeHtml(entry.codigo)}">${escapeHtml(entry.codigo)} — ${escapeHtml(entry.nome)}</option>`);
  const normalizedCurrent = currentClassification ? normalizeOnsClassificationCode(currentClassification) : '';
  if (normalizedCurrent && !classList.some((entry) => entry.codigo === normalizedCurrent)) {
    classOptions.push(`<option value="${escapeHtml(normalizedCurrent)}">${escapeHtml(normalizedCurrent)}</option>`);
  }
  form.elements.namedItem('classification').innerHTML = classOptions.join('');
  form.elements.namedItem('stateId').innerHTML = state.states
    .filter((item) => ['planejado', 'programado', 'reprogramado', 'executado', 'cancelado'].includes(normalize(item.name)))
    .map((item) => `<option value="${item.id}">${escapeHtml(item.name)}</option>`).join('');
  renderDialogUnits();
}

/** Atualiza as badges translúcidas dos seletores principais do modal de planejamento. */
function updatePlanningFieldBadges(form) {
  if (!form) return;
  const setBadge = (fieldName, text) => {
    const badge = form.querySelector(`[data-field-badge="${fieldName}"]`);
    if (!badge) return;
    const clean = String(text || '').trim();
    badge.textContent = clean;
    badge.hidden = !clean;
  };

  const plantId = Number(form.elements.namedItem('plantId')?.value);
  const plant = state.plants.find((entry) => entry.id === plantId);
  setBadge('plantId', plant ? (plant.acronym || plant.name) : '');

  const unitId = Number(form.elements.namedItem('unitId')?.value);
  const unit = plant?.units?.find((entry) => entry.id === unitId);
  setBadge('unitId', unit ? unit.name : '');

  const typeId = Number(form.elements.namedItem('typeId')?.value);
  const type = state.types.find((entry) => entry.id === typeId);
  setBadge('typeId', type ? type.code : '');

  const classCode = form.elements.namedItem('classification')?.value || '';
  const classInfo = classificationBadgeInfo(classCode, state.classifications);
  setBadge('classification', classInfo.label);
  const classLabel = form.querySelector('[data-pastel-tone="classification"]');
  if (classLabel) classLabel.dataset.classTone = classInfo.tone;
}

/** Calcula o total de horas atualmente configurado no modal de planejamento. */
function computePlanningFormTotalHours(form) {
  const executionMode = form.dataset.executionMode === '1';
  const manualCheckbox = form.elements.namedItem('manualHoursEnabled');
  const manualMode = !executionMode && Boolean(manualCheckbox?.checked);
  if (manualMode) {
    const expRaw = String(form.elements.namedItem('expurgoHoras')?.value ?? '').trim().replace(',', '.');
    const naoRaw = String(form.elements.namedItem('naoExpurgoHoras')?.value ?? '').trim().replace(',', '.');
    const expVal = expRaw === '' ? 0 : Number(expRaw);
    const naoVal = naoRaw === '' ? 0 : Number(naoRaw);
    return Number.isFinite(expVal) && Number.isFinite(naoVal) && expVal >= 0 && naoVal >= 0
      ? expVal + naoVal
      : null;
  }
  const startValue = form.elements.namedItem('start')?.value || '';
  const endValue = form.elements.namedItem('end')?.value || '';
  const startMs = parseInputDateTimeMs(startValue, executionMode);
  const endMs = parseInputDateTimeMs(endValue, executionMode);
  const validPeriod = Number.isFinite(startMs) && Number.isFinite(endMs)
    && (executionMode ? endMs > startMs : endMs >= startMs);
  if (!validPeriod) return null;
  const partialSchedule = !executionMode ? readPartialScheduleFromForm(form) : null;
  if (partialSchedule) {
    try {
      return calculatePartialScheduleHours(startValue, endValue, partialSchedule).totalHours;
    } catch {
      return null;
    }
  }
  const dailyReturn = form.dataset.dailyReturn === '1';
  const hoursPerDay = dailyReturn ? 12 : 24;
  const typeField = form.elements.namedItem('typeId');
  const usePlannedHdfDuration = !executionMode && form.dataset.plannedHdfDurationDays !== undefined
    && (!typeField || typeField.value === form.dataset.plannedHdfTypeId);
  if (executionMode) {
    const elapsedHours = (endMs - startMs) / 3600000;
    return dailyReturn ? elapsedHours / 2 : elapsedHours;
  }
  if (usePlannedHdfDuration) {
    return Number(form.dataset.plannedHdfDurationDays) * hoursPerDay;
  }
  const days = Math.floor((endMs - startMs) / 86400000) + 1;
  return days * hoursPerDay;
}

/** Aplica o expurgo padrão ONS correspondente à classificação selecionada no modal. */
function applyClassificationDefaultExpurgo(form) {
  const expurgoField = form.elements.namedItem('expurgoHoras');
  const naoExpurgoField = form.elements.namedItem('naoExpurgoHoras');
  const classCode = form.elements.namedItem('classification')?.value || 'GUM';
  const executionMode = form.dataset.executionMode === '1';
  const manualMode = !executionMode && Boolean(form.elements.namedItem('manualHoursEnabled')?.checked);
  const totalHours = computePlanningFormTotalHours(form);
  const typeField = form.elements.namedItem('typeId');
  const usePlannedHdfDuration = !executionMode && !manualMode && form.dataset.plannedHdfDurationDays !== undefined
    && (!typeField || typeField.value === form.dataset.plannedHdfTypeId);
  const fractionDigits = (usePlannedHdfDuration || manualMode) ? HDF_HOUR_PRECISION : 2;

  if (totalHours !== null && expurgoField) {
    const defaultExpurgo = computeDefaultExpurgoHours(classCode, totalHours, state.classifications);
    expurgoField.value = String(roundHours(defaultExpurgo, fractionDigits));
    if (manualMode && naoExpurgoField) {
      naoExpurgoField.value = String(roundHours(Math.max(0, totalHours - defaultExpurgo), fractionDigits));
    }
  }
  delete form.dataset.expurgoAutoComputed;
  if (!manualMode) {
    form.dataset.expurgoAutoByClassification = '1';
  }
  updateHoursControl(form, '#planning-hours-control');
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
  delete form.dataset.expurgoAutoComputed;
  delete form.dataset.expurgoAutoByClassification;
  form.dataset.dailyReturn = '0';
  applyPartialScheduleToForm(form, null);
  const manualCheckbox = form.elements.namedItem('manualHoursEnabled');
  if (manualCheckbox) manualCheckbox.checked = false;
  setExecutionMode(form, '#planning-hours-control', '#planning-execution-hint', false);
  setValue(form, 'start', `${state.year}-01-01`);
  setValue(form, 'end', `${state.year}-01-01`);
  setValue(form, 'expurgoHoras', 0);
  updateHoursControl(form, '#planning-hours-control');
  updatePlanningFieldBadges(form);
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
  const normalizedClassification = normalizeOnsClassificationCode(item.classification);
  setFormOptions(normalizedClassification);
  setValue(form, 'plantId', item.plantId);
  renderDialogUnits(item.unitId);
  delete form.dataset.savedStartTime;
  delete form.dataset.savedEndTime;
  delete form.dataset.expurgoAutoComputed;
  delete form.dataset.expurgoAutoByClassification;
  form.elements.namedItem('start').type = 'date';
  form.elements.namedItem('end').type = 'date';
  form.dataset.executionMode = '0';
  form.dataset.dailyReturn = item.dailyReturn ? '1' : '0';
  ['typeId', 'description', 'start', 'end', 'legend', 'fullDescription', 'observation'].forEach((name) => setValue(form, name, item[name]));
  setValue(form, 'classification', normalizedClassification);
  setValue(form, 'expurgoHoras', item.expurgoHoras ?? 0);
  const currentStatus = normalize(item.status);
  const preferredState = ['executado', 'cancelado'].includes(currentStatus)
    ? state.states.find((entry) => normalize(entry.name) === currentStatus)
    : state.states.find((entry) => normalize(entry.name) === 'reprogramado');
  setValue(form, 'stateId', preferredState?.id || '');
  const isExecution = isExecutedStateId(form.elements.namedItem('stateId')?.value);
  const initialPartial = item.partialSchedule
    ? item.partialSchedule
    : (item.dailyReturn && !isExecution ? LEGACY_DAILY_RETURN_SCHEDULE : null);
  applyPartialScheduleToForm(form, initialPartial);
  const isManual = !isExecution && !initialPartial && hasCustomManualDuration(item);
  const manualCheckbox = form.elements.namedItem('manualHoursEnabled');
  if (manualCheckbox) manualCheckbox.checked = isManual;
  if (isManual) {
    const manualTotalHours = customDurationHours(item);
    setValue(form, 'naoExpurgoHoras', roundHours(Math.max(0, manualTotalHours - (Number(item.expurgoHoras) || 0)), 10));
  }
  setExecutionMode(form, '#planning-hours-control', '#planning-execution-hint', isExecution, item);
  updatePlanningFieldBadges(form);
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
  delete payload.manualHoursEnabled;
  [
    'partialDayEnabled', 'partialWeekdayStart', 'partialWeekdayEnd',
    'partialIncludeWeekends', 'partialCustomWeekend',
    'partialSaturdayEnabled', 'partialSaturdayStart', 'partialSaturdayEnd',
    'partialSundayEnabled', 'partialSundayStart', 'partialSundayEnd'
  ].forEach((key) => { delete payload[key]; });
  return payload;
}

/** Captura um snapshot dos campos editáveis de um planejamento para desfazer via Ctrl+Z. */
function snapshotPlanningItem(item) {
  return {
    id: Number(item.id),
    plantId: Number(item.plantId),
    plant: item.plant,
    unitId: Number(item.unitId),
    unitName: item.unitName,
    typeId: Number(item.typeId),
    description: item.description,
    fullDescription: item.fullDescription || '',
    classification: item.classification || 'GUM',
    legend: item.legend || '',
    expurgoHoras: item.expurgoHoras ?? 0,
    dailyReturn: Boolean(item.dailyReturn),
    partialSchedule: item.partialSchedule ? structuredClone(item.partialSchedule) : null,
    start: item.start,
    end: item.end,
    durationDays: Number(item.durationDays),
    startDateTime: item.startDateTime,
    endDateTime: item.endDateTime,
    hasRealTime: Boolean(item.hasRealTime),
    status: item.status,
    observation: item.observation || ''
  };
}

/** Registra uma ação reversível na pilha de Ctrl+Z (máximo de 30 entradas). */
function pushPlanningUndo(entry) {
  state.undoStack.push(entry);
  if (state.undoStack.length > 30) state.undoStack.shift();
}

/** Desfaz a última alteração confirmada no Planejamento Oficial (Ctrl+Z). */
async function undoLastPlanningAction() {
  if (state.undoing) return;
  if (!state.undoStack.length) {
    showToast('Nenhuma ação recente para desfazer.', 'info');
    return;
  }

  const entry = state.undoStack.pop();
  state.undoing = true;
  try {
    if (entry.type === 'create') {
      const cancelado = state.states.find((s) => normalize(s.name) === 'cancelado');
      if (!cancelado) throw new Error('Estado Cancelado não encontrado para desfazer.');
      await requestJson(`/api/planning/${entry.createdId}/state`, {
        method: 'POST',
        body: JSON.stringify({
          start: entry.start,
          end: entry.end,
          stateId: cancelado.id,
          observation: 'Criação/duplicação desfeita via Ctrl+Z no Gantt.'
        })
      });
    } else if (entry.type === 'update' && entry.prev) {
      const prev = entry.prev;
      const exactState = state.states.find((s) => normalize(s.name) === normalize(prev.status));
      const useRealTime = Boolean(exactState && normalize(exactState.name) === 'executado' && prev.hasRealTime);
      const targetState = (!exactState || (normalize(exactState.name) === 'executado' && !prev.hasRealTime))
        ? (state.states.find((s) => normalize(s.name) === 'reprogramado')
          || state.states.find((s) => normalize(s.name) === 'planejado')
          || state.states[0])
        : exactState;
      if (!targetState) throw new Error('Estado de destino não encontrado para desfazer.');

      const prevManualHours = !useRealTime ? customDurationHours(prev) : null;
      await requestJson(`/api/planning/${prev.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          unitId: prev.unitId,
          typeId: prev.typeId,
          description: prev.description,
          fullDescription: prev.fullDescription || '',
          classification: prev.classification || 'GUM',
          legend: prev.legend || '',
          expurgoHoras: prev.expurgoHoras ?? 0,
          dailyReturn: Boolean(prev.dailyReturn),
          partialSchedule: prev.partialSchedule ?? null,
          ...(prevManualHours !== null ? { manualHours: prevManualHours } : (!useRealTime ? { clearManualHours: true } : {})),
          start: useRealTime ? prev.startDateTime : prev.start,
          end: useRealTime ? prev.endDateTime : prev.end,
          stateId: targetState.id,
          observation: 'Ação desfeita via Ctrl+Z no Gantt.'
        })
      });
    }

    ganttClipboard?.clear();
    await loadPlanning();
    showToast(`Ação desfeita: ${entry.label}.`, 'success');
  } catch (error) {
    state.undoStack.push(entry);
    showToast(error.message || 'Não foi possível desfazer a última ação.', 'error');
  } finally {
    state.undoing = false;
  }
}

/** Persiste inclusão ou edição e recarrega os dados após a confirmação. */
async function savePlanning(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = document.querySelector('#planning-save');
  const status = document.querySelector('#planning-form-status');
  const prevItem = state.editingId ? state.items.find((entry) => entry.id === Number(state.editingId)) : null;
  const payload = formPayload(form);
  const executionMode = form.dataset.executionMode === '1';
  const manualEnabled = !executionMode && Boolean(form.elements.namedItem('manualHoursEnabled')?.checked);
  const partialSchedule = !executionMode && !manualEnabled ? readPartialScheduleFromForm(form) : null;

  status.textContent = '';
  if (manualEnabled) {
    const expRaw = String(form.elements.namedItem('expurgoHoras')?.value ?? '').trim().replace(',', '.');
    const naoRaw = String(form.elements.namedItem('naoExpurgoHoras')?.value ?? '').trim().replace(',', '.');
    const expVal = expRaw === '' ? 0 : Number(expRaw);
    const naoVal = naoRaw === '' ? 0 : Number(naoRaw);
    if (!Number.isFinite(expVal) || expVal < 0 || !Number.isFinite(naoVal) || naoVal < 0) {
      status.textContent = 'Informe valores válidos maiores ou iguais a zero para as horas.';
      return;
    }
    const startMs = parseInputDateTimeMs(payload.start, false);
    const endMs = parseInputDateTimeMs(payload.end, false);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
      status.textContent = 'Informe um período válido.';
      return;
    }
    const calendarDays = Math.floor((endMs - startMs) / 86400000) + 1;
    const hoursPerDay = form.dataset.dailyReturn === '1' ? 12 : 24;
    const manualTotal = expVal + naoVal;
    if (manualTotal > (calendarDays * hoursPerDay) + 1e-7) {
      status.textContent = `O total manual (${formatHours(manualTotal, HDF_HOUR_PRECISION)}) excede o limite de ${hoursPerDay} h/dia para ${calendarDays} dia${calendarDays === 1 ? '' : 's'}.`;
      return;
    }
    payload.expurgoHoras = expVal;
    payload.manualHours = manualTotal;
    payload.partialSchedule = null;
  } else if (partialSchedule) {
    let calc;
    try {
      validatePartialSchedule(partialSchedule);
      calc = calculatePartialScheduleHours(payload.start, payload.end, partialSchedule);
    } catch (err) {
      status.textContent = err?.message || 'Configuração de horário parcial inválida.';
      return;
    }
    const expRaw = String(form.elements.namedItem('expurgoHoras')?.value ?? '').trim().replace(',', '.');
    const expVal = expRaw === '' ? 0 : Number(expRaw);
    if (!Number.isFinite(expVal) || expVal < 0) {
      status.textContent = 'Informe um valor válido maior ou igual a zero para horas expurgadas.';
      return;
    }
    if (expVal > calc.totalHours + 1e-7) {
      status.textContent = `As horas expurgadas excedem o total calculado do horário parcial (${formatHours(calc.totalHours, 2)}).`;
      return;
    }
    payload.expurgoHoras = expVal;
    payload.partialSchedule = partialSchedule;
    if (state.editingId) payload.clearManualHours = true;
  } else if (!executionMode) {
    payload.partialSchedule = null;
    if (state.editingId) payload.clearManualHours = true;
  }

  button.disabled = true;
  try {
    const endpoint = state.editingId ? `/api/planning/${state.editingId}` : '/api/planning';
    const res = await requestJson(endpoint, { method: state.editingId ? 'PUT' : 'POST', body: JSON.stringify(payload) });
    if (state.editingId && prevItem) {
      pushPlanningUndo({ type: 'update', label: `editar "${prevItem.description}"`, prev: snapshotPlanningItem(prevItem) });
    } else if (!state.editingId && res?.item?.id) {
      pushPlanningUndo({
        type: 'create',
        label: `criar "${payload.description}"`,
        createdId: Number(res.item.id),
        start: String(payload.start).slice(0, 10),
        end: String(payload.end).slice(0, 10)
      });
    }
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
  if (normalize(stateName) === 'cancelado') {
    save.focus();
  }
}

/** Preenche as UGs editáveis disponíveis no diálogo de reprogramação/transferência. */
function populateRescheduleUnits(selectedUnitId) {
  const form = document.querySelector('#gantt-reschedule-form');
  const unitSelect = form?.elements.namedItem('unitId');
  if (!unitSelect) return;

  const editablePlants = state.plants.filter((plant) => canAccess('PLANEJAMENTO', 'EDITAR', plant.id) && plant.units.length);
  unitSelect.replaceChildren();
  const multiPlant = editablePlants.length > 1;
  editablePlants.forEach((plant) => {
    const parent = multiPlant ? document.createElement('optgroup') : unitSelect;
    if (multiPlant) {
      parent.label = plant.acronym ? `${plant.acronym} — ${plant.name}` : plant.name;
    }
    plant.units.forEach((unit) => {
      parent.append(new Option(unit.name, String(unit.id)));
    });
    if (multiPlant) unitSelect.append(parent);
  });

  if (selectedUnitId != null && unitSelect.querySelector(`option[value="${CSS.escape(String(selectedUnitId))}"]`)) {
    unitSelect.value = String(selectedUnitId);
  }
}

/** Gera o texto padrão de observação conforme mudança de datas e/ou UG. */
function buildGanttRescheduleObservation(item, origStart, origEnd, newStart, newEnd, targetUnitId) {
  const targetMeta = findUnitMeta(targetUnitId);
  const unitChanged = Number(targetUnitId) !== Number(item.unitId);
  const datesChanged = newStart !== origStart || newEnd !== origEnd;
  const origLabel = `${item.plant} / ${item.unitName}`;
  const nextLabel = targetMeta ? `${targetMeta.plant} / ${targetMeta.unitName}` : origLabel;
  if (unitChanged && datesChanged) {
    return `Transferido via Gantt (de ${origLabel}, ${formatDatePtBr(origStart)} a ${formatDatePtBr(origEnd)} para ${nextLabel}, ${formatDatePtBr(newStart)} a ${formatDatePtBr(newEnd)}).`;
  }
  if (unitChanged) {
    return `Transferido via Gantt (de ${origLabel} para ${nextLabel}).`;
  }
  return `Reprogramado via Gantt (de ${formatDatePtBr(origStart)} a ${formatDatePtBr(origEnd)} para ${formatDatePtBr(newStart)} a ${formatDatePtBr(newEnd)}).`;
}

/** Atualiza a comparação visual Antes -> Depois no modal de confirmação de arraste. */
function updateGanttRescheduleCompare() {
  const drop = state.pendingReschedule;
  const form = document.querySelector('#gantt-reschedule-form');
  const box = document.querySelector('#gantt-reschedule-compare');
  const titleEl = document.querySelector('#gantt-reschedule-title');
  if (!drop || !form || !box) return;

  const newStart = form.elements.namedItem('start').value || drop.newStart;
  const newEnd = form.elements.namedItem('end').value || drop.newEnd;
  const selectedUnitId = Number(form.elements.namedItem('unitId')?.value || drop.item.unitId);
  const unitChanged = selectedUnitId !== Number(drop.item.unitId);
  const datesChanged = newStart !== drop.origStart || newEnd !== drop.origEnd;
  const nextMeta = findUnitMeta(selectedUnitId);
  const origLabel = `${drop.item.plant} / ${drop.item.unitName}`;
  const nextLabel = nextMeta ? `${nextMeta.plant} / ${nextMeta.unitName}` : origLabel;

  if (titleEl) {
    if (unitChanged && datesChanged) titleEl.textContent = 'Confirmar alteração de UG e datas';
    else if (unitChanged) titleEl.textContent = 'Confirmar transferência de UG';
    else titleEl.textContent = 'Confirmar alteração de datas';
  }

  const obsField = form.elements.namedItem('observation');
  if (obsField && obsField.value === form.dataset.autoObs) {
    const nextObs = buildGanttRescheduleObservation(drop.item, drop.origStart, drop.origEnd, newStart, newEnd, selectedUnitId);
    obsField.value = nextObs;
    form.dataset.autoObs = nextObs;
  }

  const origDur = diffIsoDays(drop.origStart, drop.origEnd);
  const nextDur = diffIsoDays(newStart, newEnd);
  const hdfHoursLabel = formatPlannedHdfHours(drop.item);
  const shiftDays = Math.round((Date.parse(`${newStart}T00:00:00Z`) - Date.parse(`${drop.origStart}T00:00:00Z`)) / 86400000);
  const dateBadge = Number.isFinite(shiftDays) && shiftDays !== 0
    ? `${shiftDays > 0 ? '+' : ''}${shiftDays} d`
    : (hdfHoursLabel ?? `${nextDur} d`);
  const deltaBadge = unitChanged && datesChanged
    ? `${dateBadge} · Troca de UG`
    : unitChanged
      ? 'Troca de UG'
      : dateBadge;

  box.innerHTML = `
    <div class="gantt-confirm-slot">
      <span>${unitChanged ? 'Origem atual' : 'Período atual'}</span>
      ${unitChanged ? `<em class="gantt-confirm-ug">${escapeHtml(origLabel)}</em>` : ''}
      <strong>${formatDatePtBr(drop.origStart)} a ${formatDatePtBr(drop.origEnd)}</strong>
      <small>${hdfHoursLabel ?? `${origDur} dia${origDur === 1 ? '' : 's'}`}</small>
    </div>
    <div class="gantt-confirm-arrow">${escapeHtml(deltaBadge)}</div>
    <div class="gantt-confirm-slot is-next">
      <span>${unitChanged ? 'Novo destino' : 'Novo período'}</span>
      ${unitChanged ? `<em class="gantt-confirm-ug">${escapeHtml(nextLabel)}</em>` : ''}
      <strong>${formatDatePtBr(newStart)} a ${formatDatePtBr(newEnd)}</strong>
      <small>${hdfHoursLabel ?? `${nextDur} dia${nextDur === 1 ? '' : 's'}`}</small>
    </div>
  `;
}

/** Abre o modal de confirmação antes de persistir a reprogramação/transferência feita via arraste no Gantt. */
function openGanttRescheduleDialog(dropInfo) {
  state.pendingReschedule = dropInfo;
  const { item, origStart, origEnd, newStart, newEnd, target } = dropInfo;
  const dialog = document.querySelector('#gantt-reschedule-dialog');
  const form = document.querySelector('#gantt-reschedule-form');
  form.reset();

  const targetUnitId = target?.unitId || item.unitId;
  populateRescheduleUnits(targetUnitId);

  const allowedStates = state.states.filter((entry) => ['planejado', 'programado', 'reprogramado'].includes(normalize(entry.name)));
  const stateSelect = form.elements.namedItem('stateId');
  stateSelect.replaceChildren(...allowedStates.map((entry) => new Option(entry.name, String(entry.id))));
  const reprogramado = allowedStates.find((entry) => normalize(entry.name) === 'reprogramado') || allowedStates[0];
  if (reprogramado) stateSelect.value = String(reprogramado.id);

  setValue(form, 'start', newStart);
  setValue(form, 'end', newEnd);
  const initialObs = buildGanttRescheduleObservation(item, origStart, origEnd, newStart, newEnd, targetUnitId);
  form.dataset.autoObs = initialObs;
  setValue(form, 'observation', initialObs);
  document.querySelector('#gantt-reschedule-summary').textContent = `${item.plant} / ${item.unitName} · ${item.description}`;
  const execNotice = document.querySelector('#gantt-reschedule-executed-notice');
  if (execNotice) execNotice.hidden = normalize(item.status) !== 'executado';
  document.querySelector('#gantt-reschedule-status').textContent = '';
  updateGanttRescheduleCompare();
  dialog.showModal();
  if (dropInfo.mode === 'cut') {
    document.querySelector('#gantt-reschedule-confirm')?.focus();
  }
}

/** Persiste a reprogramação ou troca de UG confirmada via arraste no Gantt. */
async function saveGanttReschedule(event) {
  event.preventDefault();
  const drop = state.pendingReschedule;
  if (!drop) return;
  const form = event.currentTarget;
  const status = document.querySelector('#gantt-reschedule-status');
  const button = document.querySelector('#gantt-reschedule-confirm');
  const targetUnitId = Number(form.elements.namedItem('unitId')?.value || drop.item.unitId);
  const start = form.elements.namedItem('start').value;
  const end = form.elements.namedItem('end').value;
  if (!Number.isInteger(targetUnitId) || targetUnitId <= 0) {
    status.textContent = 'Selecione uma UG de destino válida.';
    return;
  }
  if (!start || !end || end < start) {
    status.textContent = 'A data final não pode ser anterior à data inicial.';
    return;
  }

  const unitChanged = targetUnitId !== Number(drop.item.unitId);
  const stateId = form.elements.namedItem('stateId').value;
  const observation = form.elements.namedItem('observation').value.trim();
  const prevSnapshot = snapshotPlanningItem(drop.item);
  const sameDaySpan = diffIsoDays(start, end) === diffIsoDays(drop.origStart, drop.origEnd);
  const preservedManualHours = sameDaySpan ? customDurationHours(drop.item) : null;
  const manualPayload = preservedManualHours !== null
    ? { manualHours: preservedManualHours }
    : (hasCustomManualDuration(drop.item) ? { clearManualHours: true } : {});

  status.textContent = '';
  button.disabled = true;
  try {
    if (unitChanged) {
      await requestJson(`/api/planning/${drop.item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          unitId: targetUnitId,
          typeId: drop.item.typeId,
          description: drop.item.description,
          fullDescription: drop.item.fullDescription || '',
          classification: drop.item.classification || 'GUM',
          legend: drop.item.legend || '',
          expurgoHoras: drop.item.expurgoHoras ?? 0,
          ...manualPayload,
          start,
          end,
          stateId,
          observation
        })
      });
    } else {
      await requestJson(`/api/planning/${drop.item.id}/state`, {
        method: 'POST',
        body: JSON.stringify({ start, end, stateId, observation, ...manualPayload })
      });
    }
    pushPlanningUndo({
      type: 'update',
      label: unitChanged ? `mover "${drop.item.description}" para outra UG` : `reprogramar "${drop.item.description}"`,
      prev: prevSnapshot
    });
    drop.onConfirmed?.();
    state.pendingReschedule = null;
    document.querySelector('#gantt-reschedule-dialog').close();
    await loadPlanning();
    showToast(
      unitChanged ? 'Planejamento movido para outra UG com sucesso.' : 'Planejamento reprogramado com sucesso.',
      'success'
    );
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

/** Preenche as UGs da UHE selecionada no diálogo de duplicação (Ctrl+V). */
function populateDuplicateUnits(plantId, selectedUnitId = '') {
  const form = document.querySelector('#gantt-duplicate-form');
  const unitSelect = form?.elements.namedItem('unitId');
  if (!unitSelect) return;
  const plant = state.plants.find((item) => item.id === Number(plantId));
  const units = plant?.units || [];
  unitSelect.innerHTML = units.map((unit) => `<option value="${unit.id}">${escapeHtml(unit.name)}</option>`).join('');
  if (selectedUnitId && units.some((unit) => Number(unit.id) === Number(selectedUnitId))) {
    unitSelect.value = String(selectedUnitId);
  } else if (units[0]) {
    unitSelect.value = String(units[0].id);
  }
}

/** Abre o diálogo de confirmação para duplicar o evento copiado (Ctrl+C -> Ctrl+V). */
function openGanttDuplicateDialog(sourceItem, targetRow = null) {
  const editablePlants = state.plants.filter((plant) => canAccess('PLANEJAMENTO', 'EDITAR', plant.id) && plant.units.length);
  if (!sourceItem || !editablePlants.length) return;

  const dialog = document.querySelector('#gantt-duplicate-dialog');
  const form = document.querySelector('#gantt-duplicate-form');
  form.reset();
  state.pendingDuplicate = sourceItem;

  const plantSelect = form.elements.namedItem('plantId');
  plantSelect.innerHTML = editablePlants
    .map((plant) => `<option value="${plant.id}">${escapeHtml(plant.acronym ? `${plant.acronym} — ${plant.name}` : plant.name)}</option>`)
    .join('');

  const preferredPlantId = targetRow && editablePlants.some((p) => p.id === Number(targetRow.plantId))
    ? Number(targetRow.plantId)
    : (editablePlants.some((p) => p.id === Number(sourceItem.plantId)) ? Number(sourceItem.plantId) : editablePlants[0].id);
  plantSelect.value = String(preferredPlantId);

  const preferredUnitId = targetRow && Number(targetRow.plantId) === preferredPlantId
    ? targetRow.unitId
    : (Number(sourceItem.plantId) === preferredPlantId ? sourceItem.unitId : '');
  populateDuplicateUnits(preferredPlantId, preferredUnitId);

  setValue(form, 'description', String(sourceItem.description || '').slice(0, 150));
  setValue(form, 'start', sourceItem.start);
  setValue(form, 'end', sourceItem.end);
  setValue(
    form,
    'observation',
    `Duplicado via Gantt a partir de ${sourceItem.plant} / ${sourceItem.unitName} (#${sourceItem.id}).`
  );

  document.querySelector('#gantt-duplicate-summary').textContent =
    `Origem: ${sourceItem.plant} / ${sourceItem.unitName} · ${sourceItem.typeCode} — ${sourceItem.description}`;
  document.querySelector('#gantt-duplicate-status').textContent = '';
  dialog.showModal();
  document.querySelector('#gantt-duplicate-confirm')?.focus();
}

/** Persiste o planejamento duplicado via Ctrl+C + Ctrl+V no Gantt. */
async function saveGanttDuplicate(event) {
  event.preventDefault();
  const source = state.pendingDuplicate;
  if (!source) return;
  const form = event.currentTarget;
  const status = document.querySelector('#gantt-duplicate-status');
  const button = document.querySelector('#gantt-duplicate-confirm');

  const unitId = Number(form.elements.namedItem('unitId').value);
  const description = form.elements.namedItem('description').value.trim();
  const start = form.elements.namedItem('start').value;
  const end = form.elements.namedItem('end').value;
  const observation = form.elements.namedItem('observation').value.trim();

  if (!Number.isInteger(unitId) || unitId <= 0) {
    status.textContent = 'Selecione a UG de destino.';
    return;
  }
  if (!description) {
    status.textContent = 'Informe a descrição da manutenção.';
    return;
  }
  if (!start || !end || end < start) {
    status.textContent = 'A data final não pode ser anterior à data inicial.';
    return;
  }

  const maxHours = diffIsoDays(start, end) * (source.dailyReturn ? 12 : 24);
  const expurgoHoras = Math.min(Math.max(0, Number(source.expurgoHoras) || 0), maxHours);
  const sameDaySpan = diffIsoDays(start, end) === diffIsoDays(source.start, source.end);
  const manualHours = sameDaySpan ? customDurationHours(source) : null;

  status.textContent = '';
  button.disabled = true;
  try {
    const res = await requestJson('/api/planning', {
      method: 'POST',
      body: JSON.stringify({
        unitId,
        typeId: source.typeId,
        description,
        fullDescription: source.fullDescription || '',
        classification: source.classification || 'GUM',
        legend: source.legend || '',
        expurgoHoras,
        dailyReturn: Boolean(source.dailyReturn),
        ...(source.partialSchedule ? { partialSchedule: source.partialSchedule } : {}),
        ...(manualHours !== null ? { manualHours } : {}),
        start,
        end,
        observation
      })
    });
    if (res?.item?.id) {
      pushPlanningUndo({
        type: 'create',
        label: `duplicar "${description}"`,
        createdId: Number(res.item.id),
        start,
        end
      });
    }
    state.pendingDuplicate = null;
    document.querySelector('#gantt-duplicate-dialog').close();
    await loadPlanning();
    showToast('Planejamento duplicado no estado Planejado.', 'success');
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
  const prevItem = state.items.find((entry) => entry.id === Number(payload.planId));
  button.disabled = true;
  status.textContent = '';
  try {
    await requestJson(`/api/planning/${payload.planId}/state`, { method: 'POST', body: JSON.stringify(payload) });
    if (prevItem) {
      pushPlanningUndo({
        type: 'update',
        label: `alterar estado de "${prevItem.description}"`,
        prev: snapshotPlanningItem(prevItem)
      });
    }
    document.querySelector('#state-dialog').close();
    const target = state.states.find((entry) => entry.id === Number(payload.stateId));
    if (normalize(target?.name) === 'cancelado' && String(ganttClipboard?.getCopied()?.key) === String(payload.planId)) {
      ganttClipboard.clear();
    }
    await loadPlanning();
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

/** Carrega e renderiza o gráfico de cascata aplicando os seletores de ano e usina. */
async function loadCascade() {
  if (!cascadeController) return;
  const requestId = ++cascadeRequest;
  const [year, endYear] = readYearRange();
  const params = new URLSearchParams({ year, endYear });
  const explicitPlants = plantFilter.values();
  const polos = poloFilter.values();
  const ids = explicitPlants.length ? explicitPlants : polos.length ? plantsInPolos(polos).map((plant) => plant.id) : [];
  ids.forEach((id) => params.append('plant', id));
  cascadeController.setLoading('Carregando gráfico de cascata...');
  try {
    const data = await getJson(`/api/planning/cascade?${params}`);
    if (requestId !== cascadeRequest) return;
    cascadeDirty = false;
    cascadeController.render(data);
  } catch (error) {
    if (requestId !== cascadeRequest) return;
    cascadeController.setError(error.message || 'Não foi possível carregar o gráfico de cascata.');
  }
}

/** Alterna Gantt, Tabela e Cascata mantendo ARIA e o estado interno sincronizados. */
function setView(view) {
  state.activeView = view;
  document.querySelector('#gantt-view').hidden = view !== 'gantt';
  document.querySelector('#table-view').hidden = view !== 'table';
  const cascadeView = document.querySelector('#cascade-view');
  if (cascadeView) cascadeView.hidden = view !== 'cascade';
  document.querySelectorAll('[data-view]').forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  if (view === 'cascade') {
    if (cascadeDirty) {
      void loadCascade();
    } else {
      requestAnimationFrame(() => cascadeController?.resize());
    }
  }
}

function bindGanttExpansion() {
  const panel = document.querySelector('#gantt-view');
  const container = document.querySelector('#gantt-container');
  const dialog = document.querySelector('#gantt-expanded-dialog');
  const expandButton = document.querySelector('#planning-gantt-expand');
  const collapseButton = document.querySelector('#planning-gantt-collapse');
  const tooltip = document.querySelector('#gantt-tooltip');
  const toast = document.querySelector('#planning-toast');
  const nextPanel = panel.nextElementSibling;

  expandButton.addEventListener('click', () => {
    const { scrollLeft, scrollTop } = container;
    tooltip.classList.remove('visible');
    dialog.append(panel, toast);
    dialog.showModal();
    container.scrollTo(scrollLeft, scrollTop);
  });
  const close = () => {
    const { scrollLeft, scrollTop } = container;
    dialog.close();
    tooltip.classList.remove('visible');
    nextPanel.before(panel);
    dialog.after(toast);
    container.scrollTo(scrollLeft, scrollTop);
    expandButton.focus({ preventScroll: true });
  };
  collapseButton.addEventListener('click', close);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
}

/** Registra filtros, diálogos, atualização, exportação e navegação responsiva. */
function bindInteractions() {
  const reloadFilters = () => void loadPlanning().catch((error) => showToast(error.message, 'error'));
  updateGanttScale = bindGanttScale(document.querySelector('#planning-gantt-scale'), document.querySelector('#gantt-container'));
  bindGanttExpansion();
  document.querySelector('#planning-filters').addEventListener('submit', (event) => event.preventDefault());
  document.querySelector('#planning-search').addEventListener('input', (event) => {
    state.searchText = event.target.value;
    renderAll();
  });
  const startYear = document.querySelector('#planning-start-year');
  const endYear = document.querySelector('#planning-end-year');
  for (let year = currentYear - 5; year <= currentYear + 30; year += 1) {
    startYear.add(new Option(year, year));
    endYear.add(new Option(year, year));
  }
  startYear.value = endYear.value = String(currentYear);
  readYearRange = () => [Number(startYear.value), Number(endYear.value)];
  startYear.addEventListener('change', () => {
    if (Number(startYear.value) > Number(endYear.value)) endYear.value = startYear.value;
    reloadFilters();
  });
  endYear.addEventListener('change', () => {
    if (Number(endYear.value) < Number(startYear.value)) startYear.value = endYear.value;
    reloadFilters();
  });
  poloFilter = createMultiSelectFilter(document.querySelector('#planning-polo-filter'), 'polo', () => {
    renderPlantOptions();
    renderUnitOptions();
    reloadFilters();
  });
  plantFilter = createMultiSelectFilter(document.querySelector('#planning-plant-filter'), 'plant', () => {
    renderUnitOptions();
    reloadFilters();
  });
  unitFilter = createMultiSelectFilter(document.querySelector('#planning-unit-filter'), 'unit', reloadFilters);
  typeFilter = createMultiSelectFilter(document.querySelector('#planning-type-filter'), 'type', reloadFilters, {
    selectAll: true,
    defaultUnchecked: (item) => isHdfMaintenanceType(item.code ?? item.id)
  });
  cascadeController = createPlanningCascadeController({
    chartEl: document.querySelector('#cascade-chart'),
    titleEl: document.querySelector('#cascade-title'),
    subtitleEl: document.querySelector('#cascade-subtitle'),
    badgesEl: document.querySelector('#cascade-ref-badges'),
    goalsLegendEl: document.querySelector('#cascade-legend-goals-label'),
    statusEl: document.querySelector('#cascade-status'),
    downloadBtnEl: document.querySelector('#cascade-download-button')
  });
  document.querySelector('#cascade-download-button')?.addEventListener('click', async () => {
    try {
      await cascadeController?.downloadImage();
      showToast('Imagem do gráfico de cascata baixada.', 'success');
    } catch (error) {
      showToast(error.message || 'Não foi possível baixar a imagem.', 'error');
    }
  });
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => setView(button.dataset.view)));
  document.querySelector('#new-planning-button').addEventListener('click', openNewDialog);
  document.querySelector('#recalc-mpp-button')?.addEventListener('click', () => {
    const units = unitFilter.values();
    const unitId = units.length === 1 ? Number(units[0]) : null;
    const plants = selectedPlants();
    const plantId = plants.find((plant) => plant.units.some((unit) => unit.id === unitId))?.id
      ?? (plants.length === 1 ? plants[0].id : null);
    const [year] = readYearRange();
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
        const parts = [];
        if (res.createdCount) parts.push(`${res.createdCount} criada(s)`);
        if (res.updatedCount) parts.push(`${res.updatedCount} reagendada(s)`);
        if (res.replacedCount) parts.push(`${res.replacedCount} cancelada(s)`);
        showToast(parts.length ? `Planejamento atualizado: ${parts.join(', ')}.` : 'Planejamento atualizado.', 'success');
      }
    });
  });
  document.querySelector('#export-planning-button').addEventListener('click', exportPlanningToExcel);
  document.querySelector('#planning-refresh').addEventListener('click', async () => {
    try { await loadPlanning(); showToast('Planejamentos atualizados.', 'success'); } catch (error) { showToast(error.message, 'error'); }
  });
  const planningForm = document.querySelector('#planning-form');
  const stateForm = document.querySelector('#state-form');
  planningForm.elements.namedItem('plantId').addEventListener('change', () => {
    renderDialogUnits();
    updatePlanningFieldBadges(planningForm);
  });
  planningForm.elements.namedItem('unitId').addEventListener('change', () => {
    updatePlanningFieldBadges(planningForm);
  });
  planningForm.elements.namedItem('typeId').addEventListener('change', () => {
    const selectedTypeId = Number(planningForm.elements.namedItem('typeId').value);
    const selectedType = state.types.find((entry) => entry.id === selectedTypeId);
    if (selectedType) {
      setValue(planningForm, 'classification', defaultClassificationForTypeCode(selectedType.code));
      applyClassificationDefaultExpurgo(planningForm);
    } else {
      updateHoursControl(planningForm, '#planning-hours-control');
    }
    updatePlanningFieldBadges(planningForm);
  });
  planningForm.elements.namedItem('classification').addEventListener('change', () => {
    applyClassificationDefaultExpurgo(planningForm);
    updatePlanningFieldBadges(planningForm);
  });
  planningForm.elements.namedItem('manualHoursEnabled')?.addEventListener('change', () => updateHoursControl(planningForm, '#planning-hours-control', 'manualToggle'));
  planningForm.elements.namedItem('partialDayEnabled')?.addEventListener('change', () => updateHoursControl(planningForm, '#planning-hours-control', 'partialToggle'));
  planningForm.elements.namedItem('partialCustomWeekend')?.addEventListener('change', (event) => {
    if (event.currentTarget.checked) {
      const wdStart = planningForm.elements.namedItem('partialWeekdayStart')?.value || DEFAULT_PARTIAL_SCHEDULE.weekdayStart;
      const wdEnd = planningForm.elements.namedItem('partialWeekdayEnd')?.value || DEFAULT_PARTIAL_SCHEDULE.weekdayEnd;
      if (!planningForm.elements.namedItem('partialSaturdayStart')?.value) setValue(planningForm, 'partialSaturdayStart', wdStart);
      if (!planningForm.elements.namedItem('partialSaturdayEnd')?.value) setValue(planningForm, 'partialSaturdayEnd', wdEnd);
      if (!planningForm.elements.namedItem('partialSundayStart')?.value) setValue(planningForm, 'partialSundayStart', wdStart);
      if (!planningForm.elements.namedItem('partialSundayEnd')?.value) setValue(planningForm, 'partialSundayEnd', wdEnd);
    }
    updateHoursControl(planningForm, '#planning-hours-control', 'partialToggle');
  });
  [
    'partialWeekdayStart', 'partialWeekdayEnd', 'partialIncludeWeekends',
    'partialSaturdayEnabled', 'partialSaturdayStart', 'partialSaturdayEnd',
    'partialSundayEnabled', 'partialSundayStart', 'partialSundayEnd'
  ].forEach((fieldName) => {
    const field = planningForm.elements.namedItem(fieldName);
    if (!field) return;
    field.addEventListener('input', () => updateHoursControl(planningForm, '#planning-hours-control', 'partialToggle'));
    field.addEventListener('change', () => updateHoursControl(planningForm, '#planning-hours-control', 'partialToggle'));
  });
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
  rescheduleForm.elements.namedItem('unitId')?.addEventListener('change', updateGanttRescheduleCompare);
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

  const duplicateDialog = document.querySelector('#gantt-duplicate-dialog');
  const duplicateForm = document.querySelector('#gantt-duplicate-form');
  duplicateForm?.elements.namedItem('plantId')?.addEventListener('change', (event) => {
    populateDuplicateUnits(Number(event.currentTarget.value));
  });
  duplicateForm?.addEventListener('submit', saveGanttDuplicate);
  document.querySelector('#gantt-duplicate-close')?.addEventListener('click', () => duplicateDialog.close());
  document.querySelector('#gantt-duplicate-cancel')?.addEventListener('click', () => duplicateDialog.close());
  duplicateDialog?.addEventListener('close', () => {
    state.pendingDuplicate = null;
  });

  ganttClipboard = attachGanttClipboard({
    container: document.querySelector('#gantt-container'),
    hasOpenDialog: () => Boolean(document.querySelector('dialog[open]:not(#gantt-expanded-dialog)')),
    isActive: () => state.activeView === 'gantt',
    canUndo: () => state.activeView === 'gantt',
    canSave: () => true,
    barSelector: '[data-gantt-item]',
    getItemKey: (bar) => bar.dataset.ganttItem,
    getItem: (bar) => state.items.find((entry) => entry.id === Number(bar.dataset.ganttItem)) || null,
    canCopy: (item) => canAccess('PLANEJAMENTO', 'EDITAR', item.plantId),
    getRowTarget: getPlanningRowTarget,
    onCopy: ({ item, denied }) => {
      if (denied) {
        showToast('Sem permissão para duplicar planejamentos desta UHE.', 'warning');
        return;
      }
      showToast(`Evento "${item.description}" copiado. Posicione o cursor na UG desejada e pressione Ctrl+V.`, 'success');
    },
    onCut: ({ item, denied }) => {
      if (denied) {
        showToast('Sem permissão para mover planejamentos desta UHE.', 'warning');
        return;
      }
      showToast(`Evento "${item.description}" recortado. Posicione o cursor na UG de destino e pressione Ctrl+V para mover.`, 'success');
    },
    onPaste: ({ item, target, forbiddenRow, mode, clearClipboard }) => {
      if (mode === 'cut') {
        if (forbiddenRow) {
          showToast('Você não tem permissão para mover planejamentos para esta UG.', 'warning');
          return;
        }
        openGanttRescheduleDialog({
          item,
          origStart: item.start,
          origEnd: item.end,
          newStart: item.start,
          newEnd: item.end,
          mode: 'cut',
          deltaDays: 0,
          durationDays: diffIsoDays(item.start, item.end),
          origTarget: {
            key: `${item.plantId}:${item.unitId}`,
            plantId: item.plantId,
            unitId: item.unitId,
            plant: item.plant,
            unitName: item.unitName,
            label: `${item.plant} / ${item.unitName}`,
            shortLabel: item.unitName
          },
          target: target || null,
          targetChanged: Boolean(target && Number(target.unitId) !== Number(item.unitId)),
          onConfirmed: clearClipboard,
          revert: () => {}
        });
        return;
      }
      if (forbiddenRow) {
        showToast('Você não tem permissão para colar planejamentos nesta UG.', 'warning');
        return;
      }
      openGanttDuplicateDialog(item, target);
    },
    onDelete: ({ item, denied }) => {
      if (denied) {
        showToast('Sem permissão para cancelar planejamentos desta UHE.', 'warning');
        return;
      }
      openStateDialog(item.id, 'cancelado');
    },
    onUndo: () => {
      void undoLastPlanningAction();
    },
    onSave: () => {
      showToast('Todas as alterações confirmadas no Planejamento já estão salvas.', 'info');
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
