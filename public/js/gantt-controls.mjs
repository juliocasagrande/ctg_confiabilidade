import { dayOffsetInYear, daysInCalendarYear } from './gantt-drag.mjs?v=20261208-1';

export function bindScrollableGanttTooltip(container, selector, getDetails) {
  const dialogHost = container?.closest?.('dialog') || null;
  let tooltip = dialogHost
    ? dialogHost.querySelector('.gantt-tooltip')
    : document.querySelector('#gantt-tooltip');
  if (!tooltip) {
    tooltip = document.createElement('div');
    tooltip.id = dialogHost ? `${dialogHost.id || 'dialog'}-gantt-tooltip` : 'gantt-tooltip';
    tooltip.className = 'gantt-tooltip';
    tooltip.tabIndex = -1;
    tooltip.setAttribute('role', 'tooltip');
    (dialogHost || document.body).appendChild(tooltip);
  }
  let activeBar = null;
  let closeTimer;
  let returningFocus = false;
  const cancelClose = () => clearTimeout(closeTimer);
  const hide = () => {
    cancelClose();
    activeBar?.removeAttribute('aria-describedby');
    activeBar = null;
    tooltip.classList.remove('visible');
  };
  const closeSoon = () => {
    cancelClose();
    closeTimer = setTimeout(hide, 220);
  };
  const returnFocus = () => {
    returningFocus = true;
    activeBar?.focus({ preventScroll: true });
    returningFocus = false;
    hide();
  };
  const show = (bar, details) => {
    cancelClose();
    if (activeBar !== bar) {
      hide();
      activeBar = bar;
      bar.setAttribute('aria-describedby', tooltip.id);
      tooltip.innerHTML = details.content();
      tooltip.style.setProperty('--tip-accent', details.accent);
      tooltip.scrollTop = 0;
    }
    const anchor = bar.getBoundingClientRect();
    const viewport = window.visualViewport;
    const leftEdge = viewport?.offsetLeft ?? 0;
    const topEdge = viewport?.offsetTop ?? 0;
    const right = leftEdge + (viewport?.width ?? window.innerWidth);
    const bottom = topEdge + (viewport?.height ?? window.innerHeight);
    const gap = 8;
    tooltip.style.maxHeight = `${Math.max(1, bottom - topEdge - 2 * gap)}px`;
    const below = Math.max(0, bottom - anchor.bottom - 2 * gap);
    const above = Math.max(0, anchor.top - topEdge - 2 * gap);
    const fitsBelow = tooltip.getBoundingClientRect().height <= below || below >= above;
    tooltip.style.maxHeight = `${Math.max(1, fitsBelow ? below : above)}px`;
    const { width, height } = tooltip.getBoundingClientRect();
    const left = Math.max(leftEdge + gap, Math.min(anchor.left, right - width - gap));
    const y = fitsBelow ? anchor.bottom + gap : anchor.top - height - gap;
    const top = Math.max(topEdge + gap, Math.min(y, bottom - height - gap));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
    tooltip.classList.add('visible');
  };
  tooltip.ontouchstart = cancelClose;
  tooltip.onmouseenter = cancelClose;
  tooltip.onmouseleave = () => {
    if (document.activeElement !== tooltip) closeSoon();
  };
  tooltip.onblur = closeSoon;
  tooltip.onkeydown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      returnFocus();
    } else if (event.key === 'Tab') {
      returnFocus();
    }
  };
  hide();
  container.querySelectorAll(selector).forEach((bar) => {
    const details = getDetails(bar);
    if (!details) return;
    bar.addEventListener('mouseenter', () => show(bar, details));
    bar.addEventListener('mouseleave', () => {
      if (document.activeElement !== bar) closeSoon();
    });
    bar.addEventListener('focus', () => {
      if (!returningFocus) show(bar, details);
    });
    bar.addEventListener('blur', (event) => {
      if (event.relatedTarget !== tooltip) closeSoon();
    });
    bar.addEventListener('keydown', (event) => {
      if (activeBar !== bar) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        hide();
      } else if (event.key === 'Tab' && !event.shiftKey && tooltip.scrollHeight > tooltip.clientHeight) {
        event.preventDefault();
        tooltip.focus({ preventScroll: true });
      }
    });
  });
  container.onscroll = hide;
}

const maintenanceTypes = new Map([
  ['MOD', ['Modernização', '#808080']],
  ['MPP2', ['MPP2', '#FF0000']],
  ['MPP1', ['MPP1', '#008000']],
  ['MPP0', ['MPP0', '#FFFF00']],
  ['MPAIE', ['Manutenção baseada na condição', '#ED7D31']],
  ['CPROG', ['Manutenção corretiva programada', '#F7C7AC']],
  ['CORR', ['Manutenção corretiva não programada', '#8F4B00']],
  ['CSEG', ['Condição de segurança', '#FF69B4']],
  ['BS', ['Ensaio de Black Start', 'var(--gantt-black-start)']],
  ['PRED', ['Manutenção preditiva', '#00B0F0']]
]);

function normalizeMaintenanceCode(code) {
  return String(code ?? '').trim().toUpperCase().replace(/[.\s]/g, '');
}

function maintenanceType(code) {
  return maintenanceTypes.get(normalizeMaintenanceCode(code));
}

export function isHdfMaintenanceType(code) {
  return normalizeMaintenanceCode(code) === 'HDF';
}

export function maintenanceBarColor(code) {
  return maintenanceType(code)?.[1] ?? 'var(--gantt-other-type)';
}

/** Retorna apenas as entradas de legenda cujos tipos estão presentes na lista exibida. */
export function maintenanceLegendEntries(types = []) {
  const present = new Set();
  let hasOther = false;
  for (const code of types) {
    const normalized = normalizeMaintenanceCode(code);
    if (maintenanceTypes.has(normalized)) present.add(normalized);
    else hasOther = true;
  }
  const entries = [...maintenanceTypes.entries()]
    .filter(([key]) => present.has(key))
    .map(([, entry]) => entry);
  if (hasOther) entries.push(['Outros tipos', 'var(--gantt-other-type)']);
  return entries;
}

export function renderMaintenanceLegend(container, types = []) {
  const entries = maintenanceLegendEntries(types);
  container.hidden = entries.length === 0;
  container.replaceChildren(...entries.map(([name, color]) => {
    const entry = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.className = 'type-sample';
    swatch.style.setProperty('--bar-color', color);
    swatch.setAttribute('aria-hidden', 'true');
    entry.append(swatch, name);
    return entry;
  }));
}

export function formatYearRange(startYear, endYear) {
  return startYear === endYear ? String(startYear) : `${startYear}–${endYear}`;
}

export function maintenanceSearch(query) {
  const normalize = (value) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return null;
  return (fields) => {
    const text = normalize(fields.join(' '));
    return terms.every((term) => text.includes(term));
  };
}

function calendarGridStyle(stops) {
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

export function ganttCalendar(startYear, endYear, today = new Date().toISOString().slice(0, 10)) {
  const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const totalDays = daysInCalendarYear(startYear, endYear);
  const yearCount = endYear - startYear + 1;
  const monthColumns = [];
  const monthLabels = [];
  const gridStops = [];
  const yearColumns = [];
  const yearLabels = [];
  const yearStops = [];
  const line = (left, right) =>
    `transparent ${left}% calc(${right}% - 1px), var(--color-outline-variant) calc(${right}% - 1px) ${right}%`;
  let elapsed = 0;
  for (let year = startYear; year <= endYear; year += 1) {
    const yearLeft = (elapsed / totalDays) * 100;
    yearColumns.push(`minmax(0, ${daysInCalendarYear(year)}fr)`);
    yearLabels.push(`<span>${year}</span>`);
    for (const [index, name] of monthNames.entries()) {
      const days = new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
      const left = (elapsed / totalDays) * 100;
      elapsed += days;
      const right = (elapsed / totalDays) * 100;
      monthColumns.push(`${days}fr`);
      monthLabels.push(`<span>${name}${index === 0 && yearCount > 1 ? ` ${year}` : ''}</span>`);
      gridStops.push(line(left, right));
    }
    yearStops.push(line(yearLeft, (elapsed / totalDays) * 100));
  }
  const todayOffset = dayOffsetInYear(today, startYear);
  return {
    monthLabels: monthLabels.join(''),
    yearLabels: yearLabels.join(''),
    style: [
      `--gantt-min-width:${220 + 780 * yearCount}px`,
      `--gantt-overview-width:${yearCount * 48}px`,
      `--gantt-month-columns:${monthColumns.join(' ')}`,
      `--gantt-year-columns:${yearColumns.join(' ')}`,
      `--gantt-grid:${calendarGridStyle(gridStops)}`,
      `--gantt-year-grid:${calendarGridStyle(yearStops)}`
    ].join(';'),
    todayLine: todayOffset >= 0 && todayOffset < totalDays
      ? `<i class="gantt-today" style="--today:${(todayOffset / totalDays) * 100}%" title="Hoje"></i>`
      : ''
  };
}

export function bindGanttScale(button, container) {
  let overview = true;
  const update = (canZoom) => {
    button.hidden = !canZoom;
    button.textContent = overview ? 'Mostrar meses' : 'Mostrar todo o período';
    container.classList.toggle('gantt-overview', canZoom && overview);
  };
  button.addEventListener('click', () => {
    overview = !overview;
    update(true);
    container.scrollLeft = 0;
  });
  return update;
}

export function createYearRange(container, { currentYear, minYear, maxYear, onChange }) {
  container.innerHTML = `
    <fieldset class="gantt-year-range">
      <legend>Período de análise</legend>
      <div class="gantt-year-values">
        <span>Início <output></output></span>
        <span>Fim <output></output></span>
      </div>
      <div class="gantt-year-track">
        <input type="range" step="1" aria-label="Ano inicial" />
        <input type="range" step="1" aria-label="Ano final" />
      </div>
    </fieldset>`;
  const [start, end] = container.querySelectorAll('input');
  const [startLabel, endLabel] = container.querySelectorAll('output');
  const track = container.querySelector('.gantt-year-track');

  const update = () => {
    startLabel.value = start.value;
    endLabel.value = end.value;
    const min = Number(start.min);
    const span = Number(start.max) - min;
    track.style.setProperty('--range-start', `${((start.valueAsNumber - min) / span) * 100}%`);
    track.style.setProperty('--range-end', `${((end.valueAsNumber - min) / span) * 100}%`);
  };
  start.addEventListener('input', () => {
    if (start.valueAsNumber > end.valueAsNumber) end.value = start.value;
    update();
  });
  end.addEventListener('input', () => {
    if (end.valueAsNumber < start.valueAsNumber) start.value = end.value;
    update();
  });
  const notify = () => onChange(start.valueAsNumber, end.valueAsNumber);
  start.addEventListener('change', notify);
  end.addEventListener('change', notify);

  const setBounds = (min, max) => {
    for (const input of [start, end]) {
      input.min = String(min);
      input.max = String(max);
    }
  };
  const setRange = (from, to) => {
    start.value = String(from);
    end.value = String(to);
    update();
  };
  setBounds(minYear, maxYear);
  setRange(currentYear, currentYear);
  return { setBounds, setRange, values: () => [start.valueAsNumber, end.valueAsNumber] };
}

export function poloNames(plants) {
  return [...new Set(plants.map((plant) => plant.complexName).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

export function renderPoloOptions(select, plants) {
  const selected = select.value;
  const polos = poloNames(plants);
  select.replaceChildren(new Option('Todos os polos', ''), ...polos.map((polo) => new Option(polo, polo)));
  if (polos.includes(selected)) select.value = selected;
}

const filterLabels = {
  polo: { label: 'Polo', allLabel: 'Todos os polos', selectedLabel: 'polos selecionados' },
  plant: { label: 'UHE', allLabel: 'Todas as UHEs', selectedLabel: 'UHEs selecionadas' },
  unit: { label: 'UG', allLabel: 'Todas as UGs', selectedLabel: 'UGs selecionadas' },
  type: { label: 'Tipo de manutenção', allLabel: 'Todos os tipos', selectedLabel: 'tipos selecionados' }
};

export function createMultiSelectFilter(container, kind, onChange, { selectAll = false, defaultUnchecked = null } = {}) {
  const { label, allLabel, selectedLabel } = filterLabels[kind];
  container.innerHTML = `
    <span class="gantt-filter-label">${label}</span>
    <details class="gantt-multi-filter">
      <summary></summary>
      <div class="gantt-multi-menu${selectAll ? ' gantt-multi-options' : ''}">
        ${selectAll ? '<label><input type="checkbox" checked /> <span>Selecionar todos</span></label>' : `<button type="button">${allLabel}</button>`}
        <div class="gantt-multi-options" role="group" aria-label="${label}"></div>
      </div>
    </details>`;
  const details = container.querySelector('details');
  const summary = details.querySelector('summary');
  const options = details.querySelector('[role="group"]');
  const all = details.querySelector(selectAll ? 'input' : 'button');
  let optionsKey;
  const knownIds = new Set();

  const values = () => Array.from(options.querySelectorAll('input:checked'), (input) => input.value);
  const updateSummary = () => {
    const labels = Array.from(options.querySelectorAll('input:checked'), (input) => input.nextElementSibling.textContent);
    let text = labels.length === 1 ? labels[0] : labels.length ? `${labels.length} ${selectedLabel}` : allLabel;
    if (selectAll) {
      const total = options.querySelectorAll('input').length;
      if (total) all.checked = labels.length === total;
      all.indeterminate = labels.length > 0 && !all.checked;
      all.disabled = total === 0;
      if (all.checked) text = allLabel;
      else if (!labels.length) text = 'Nenhum tipo selecionado';
    } else {
      all.disabled = labels.length === 0;
    }
    summary.textContent = text;
    summary.setAttribute('aria-label', `${label}: ${summary.textContent}`);
  };
  const clear = () => {
    if (selectAll) all.checked = false;
    options.querySelectorAll('input:checked').forEach((input) => { input.checked = false; });
    updateSummary();
    details.open = false;
  };
  const reset = () => {
    knownIds.clear();
    optionsKey = undefined;
    options.replaceChildren();
    if (selectAll) {
      all.checked = true;
      all.indeterminate = false;
    }
    updateSummary();
    details.open = false;
  };
  options.addEventListener('change', () => {
    updateSummary();
    onChange();
  });
  all.addEventListener(selectAll ? 'change' : 'click', () => {
    if (selectAll) {
      options.querySelectorAll('input').forEach((input) => { input.checked = all.checked; });
      updateSummary();
    } else {
      clear();
      summary.focus();
    }
    onChange();
  });
  document.addEventListener('click', (event) => {
    if (!details.contains(event.target)) details.open = false;
  });
  details.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !details.open) return;
    details.open = false;
    summary.focus();
  });

  const render = (items, selected) => {
    let selectedIds;
    if (selected !== undefined) {
      selectedIds = new Set(selected.map(String));
    } else if (!selectAll) {
      selectedIds = new Set(values());
    } else {
      const currentSelected = new Set(values());
      const initialRender = knownIds.size === 0;
      const autoCheckNew = initialRender || all.checked || currentSelected.size > 0;
      selectedIds = new Set();
      for (const item of items) {
        const id = String(item.id);
        if (knownIds.has(id)) {
          if (currentSelected.has(id)) selectedIds.add(id);
        } else if (autoCheckNew && !defaultUnchecked?.(item)) {
          selectedIds.add(id);
        }
      }
    }
    for (const item of items) knownIds.add(String(item.id));
    const key = JSON.stringify(items.map(({ id, label }) => [id, label]));
    if (key !== optionsKey) {
      optionsKey = key;
      options.replaceChildren(...items.map(({ id, label }) => {
        const option = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = String(id);
        const text = document.createElement('span');
        text.textContent = label;
        option.append(input, text);
        return option;
      }));
    }
    options.querySelectorAll('input').forEach((input) => { input.checked = selectedIds.has(input.value); });
    updateSummary();
  };
  render([]);
  return { values, render, clear, reset };
}

