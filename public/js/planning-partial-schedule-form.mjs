import {
  DEFAULT_PARTIAL_SCHEDULE, calculatePartialScheduleHours, normalizePartialSchedule,
  timeRangeHours, validatePartialSchedule
} from './partial-schedule.mjs?v=20261209-1';

/** Lê a configuração de horário parcial diretamente do formulário de planejamento. */
export function readPartialScheduleFromForm(form, checkbox = 'partialDayEnabled') {
  const enabled = Boolean(form?.elements.namedItem(checkbox)?.checked);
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
export function applyPartialScheduleToForm(form, rawSchedule = null, checkbox = 'partialDayEnabled') {
  const setValue = (name, value) => {
    const field = form.elements.namedItem(name);
    if (field) field.value = value ?? '';
  };
  const schedule = normalizePartialSchedule(rawSchedule);
  const cfg = schedule || DEFAULT_PARTIAL_SCHEDULE;
  const enabledField = form.elements.namedItem(checkbox);
  if (enabledField) enabledField.checked = Boolean(schedule);
  setValue('partialWeekdayStart', cfg.weekdayStart);
  setValue('partialWeekdayEnd', cfg.weekdayEnd);
  const incField = form.elements.namedItem('partialIncludeWeekends');
  if (incField) incField.checked = Boolean(cfg.includeWeekends);
  const customField = form.elements.namedItem('partialCustomWeekend');
  if (customField) customField.checked = Boolean(cfg.customWeekendHours);
  const satEnField = form.elements.namedItem('partialSaturdayEnabled');
  if (satEnField) satEnField.checked = cfg.saturdayEnabled !== false;
  setValue('partialSaturdayStart', cfg.saturdayStart || cfg.weekdayStart);
  setValue('partialSaturdayEnd', cfg.saturdayEnd || cfg.weekdayEnd);
  const sunEnField = form.elements.namedItem('partialSundayEnabled');
  if (sunEnField) sunEnField.checked = cfg.sundayEnabled !== false;
  setValue('partialSundayStart', cfg.sundayStart || cfg.weekdayStart);
  setValue('partialSundayEnd', cfg.sundayEnd || cfg.weekdayEnd);
}

/** Sincroniza visibilidade, badges e resumo do painel de horário parcial no modal. */
export function syncPartialSchedulePanel(form, panel, startValue, endValue, {
  checkbox = 'partialDayEnabled', enabled = Boolean(form.elements.namedItem(checkbox)?.checked), formatHours
}) {
  panel.hidden = !enabled;
  if (!enabled) return { enabled: false, calc: null, error: '' };

  const schedule = readPartialScheduleFromForm(form, checkbox);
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
