/**
 * Utilitário compartilhado de arraste e redimensionamento de barras no gráfico de Gantt.
 * Trabalha estritamente em datas civis UTC (AAAA-MM-DD) para evitar desvios de fuso horário
 * e exige confirmação explícita via callback `onDrop` antes de persistir qualquer alteração.
 */

const DRAG_THRESHOLD_PX = 5;
const RESIZE_EDGE_PX = 6;
const MIN_RESIZE_BAR_WIDTH_PX = 22;

/** Retorna a quantidade de dias nos anos civis exibidos, incluindo o último ano. */
export function daysInCalendarYear(year, endYear = year) {
  return (Date.UTC(endYear + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
}

/** Calcula o deslocamento em dias inteiros (UTC) de `isoDate` relativo a 01/01/`year`. */
export function dayOffsetInYear(isoDate, year) {
  const clean = String(isoDate || '').slice(0, 10);
  return Math.floor((Date.parse(`${clean}T00:00:00Z`) - Date.UTC(year, 0, 1)) / 86400000);
}

/** Desloca uma data ISO (AAAA-MM-DD) por `deltaDays` dias inteiros em UTC. */
export function shiftIsoDate(isoDate, deltaDays) {
  const clean = String(isoDate || '').slice(0, 10);
  const baseMs = Date.parse(`${clean}T00:00:00Z`);
  if (!Number.isFinite(baseMs)) return clean;
  const shifted = new Date(baseMs + Math.round(deltaDays) * 86400000);
  return shifted.toISOString().slice(0, 10);
}

/** Retorna a duração inclusiva em dias entre duas datas ISO (mínimo 1). */
export function diffIsoDays(startIso, endIso) {
  const s = Date.parse(`${String(startIso || '').slice(0, 10)}T00:00:00Z`);
  const e = Date.parse(`${String(endIso || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return 1;
  return Math.round((e - s) / 86400000) + 1;
}

/** Formata data ISO (AAAA-MM-DD) para DD/MM/AAAA. */
export function formatDatePtBr(isoDate) {
  const clean = String(isoDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean || '—';
  const [y, m, d] = clean.split('-');
  return `${d}/${m}/${y}`;
}

/** Converte deslocamento horizontal em pixels para dias inteiros na pista exibida. */
export function pixelsToDeltaDays(deltaPx, trackWidthPx, year, endYear = year) {
  if (!Number.isFinite(deltaPx) || !Number.isFinite(trackWidthPx) || trackWidthPx <= 0) return 0;
  const days = daysInCalendarYear(year, endYear);
  return Math.round((deltaPx / trackWidthPx) * days);
}

/** Calcula o novo período (início/término) após mover ou redimensionar uma barra por `deltaDays`. */
export function computeDraggedPeriod({ origStart, origEnd, mode = 'move', deltaDays = 0 }) {
  const cleanStart = String(origStart || '').slice(0, 10);
  const cleanEnd = String(origEnd || cleanStart).slice(0, 10);
  const shift = Math.round(Number(deltaDays) || 0);

  let start = cleanStart;
  let end = cleanEnd;

  if (mode === 'resize-start') {
    const candidate = shiftIsoDate(cleanStart, shift);
    start = candidate > cleanEnd ? cleanEnd : candidate;
  } else if (mode === 'resize-end') {
    const candidate = shiftIsoDate(cleanEnd, shift);
    end = candidate < cleanStart ? cleanStart : candidate;
  } else {
    start = shiftIsoDate(cleanStart, shift);
    end = shiftIsoDate(cleanEnd, shift);
  }

  const effectiveDelta = mode === 'resize-end'
    ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${cleanEnd}T00:00:00Z`)) / 86400000)
    : Math.round((Date.parse(`${start}T00:00:00Z`) - Date.parse(`${cleanStart}T00:00:00Z`)) / 86400000);

  return {
    start,
    end,
    deltaDays: effectiveDelta,
    durationDays: diffIsoDays(start, end),
    changed: start !== cleanStart || end !== cleanEnd
  };
}

/** Calcula as porcentagens `--start` e `--width` de uma barra no período exibido. */
export function computeBarGeometry(startIso, endIso, year, endYear = year) {
  const days = daysInCalendarYear(year, endYear);
  const startDay = Math.max(0, dayOffsetInYear(startIso, year));
  const endDay = Math.min(days - 1, dayOffsetInYear(endIso, year));
  const leftPct = (startDay / days) * 100;
  const widthPct = (Math.max(endDay - startDay + 1, 1) / days) * 100;
  return { leftPct, widthPct };
}

/**
 * Distribui barras sobrepostas em faixas verticais dentro da altura fixa da linha (`trackHeight = 52px`),
 * preservando tamanho integral para barras sem colisão e mantendo cada cluster sobreposto legível.
 */
export function assignGanttLanes(items, year, { endYear = year, trackHeight = 52, minVisualSpanDays = 2.5 } = {}) {
  const layout = new Map();
  if (!Array.isArray(items) || !items.length) return layout;

  const days = daysInCalendarYear(year, endYear);
  const entries = items.map((item) => {
    const startIso = item.start ?? item.data_inicio;
    const endIso = item.end ?? item.data_fim ?? startIso;
    const rawStart = dayOffsetInYear(startIso, year);
    const rawEnd = dayOffsetInYear(endIso, year);
    const startDay = Math.max(0, rawStart);
    const endDay = Math.min(days - 1, rawEnd);
    const leftPct = (startDay / days) * 100;
    const widthPct = (Math.max(endDay - startDay + 1, 1) / days) * 100;
    const effEnd = Math.max(endDay, startDay + minVisualSpanDays);
    return { item, startDay, endDay, effEnd, leftPct, widthPct };
  });

  // Ordena por início crescente e, em empate, barras mais longas primeiro para estabilidade visual
  entries.sort((a, b) => (
    a.startDay - b.startDay
    || (b.endDay - b.startDay) - (a.endDay - a.startDay)
  ));

  // Agrupa em componentes conectados de sobreposição para isolar clusters sem encolher barras livres
  const clusters = [];
  let currentCluster = [];
  let clusterMaxEnd = -Infinity;

  for (const entry of entries) {
    if (!currentCluster.length || entry.startDay <= clusterMaxEnd) {
      currentCluster.push(entry);
      clusterMaxEnd = Math.max(clusterMaxEnd, entry.effEnd);
    } else {
      clusters.push(currentCluster);
      currentCluster = [entry];
      clusterMaxEnd = entry.effEnd;
    }
  }
  if (currentCluster.length) clusters.push(currentCluster);

  for (const cluster of clusters) {
    const laneEnds = [];
    for (const entry of cluster) {
      let assigned = -1;
      for (let laneIdx = 0; laneIdx < laneEnds.length; laneIdx += 1) {
        if (laneEnds[laneIdx] < entry.startDay) {
          assigned = laneIdx;
          laneEnds[laneIdx] = entry.effEnd;
          break;
        }
      }
      if (assigned === -1) {
        assigned = laneEnds.length;
        laneEnds.push(entry.effEnd);
      }
      entry.lane = assigned;
    }

    const clusterLanes = laneEnds.length;
    let barHeight;
    let gap;
    let topStart;

    if (clusterLanes === 1) {
      barHeight = 18;
      gap = 0;
      topStart = Math.round((trackHeight - barHeight) / 2);
    } else if (clusterLanes === 2) {
      barHeight = 18;
      gap = 4;
      topStart = Math.round((trackHeight - (2 * barHeight + gap)) / 2);
    } else if (clusterLanes === 3) {
      barHeight = 12;
      gap = 3;
      topStart = Math.round((trackHeight - (3 * barHeight + 2 * gap)) / 2);
    } else {
      gap = 2;
      barHeight = Math.max(7, Math.floor((trackHeight - 6 - gap * (clusterLanes - 1)) / clusterLanes));
      const totalH = clusterLanes * barHeight + (clusterLanes - 1) * gap;
      topStart = Math.max(2, Math.round((trackHeight - totalH) / 2));
    }

    for (const entry of cluster) {
      const top = topStart + entry.lane * (barHeight + gap);
      layout.set(entry.item, {
        lane: entry.lane,
        clusterLanes,
        top,
        height: barHeight,
        leftPct: entry.leftPct,
        widthPct: entry.widthPct
      });
    }
  }

  return layout;
}

function detectDragMode(bar, clientX, item, year, endYear) {
  const rect = bar.getBoundingClientRect();
  if (rect.width < MIN_RESIZE_BAR_WIDTH_PX) return 'move';
  const offsetX = clientX - rect.left;
  const days = daysInCalendarYear(year, endYear);
  const origStart = item ? String(item.start ?? item.data_inicio ?? '').slice(0, 10) : '';
  const origEnd = item ? String(item.end ?? item.data_fim ?? origStart).slice(0, 10) : '';
  const allowResizeStart = !days || !origStart || dayOffsetInYear(origStart, Number(year)) >= 0;
  const allowResizeEnd = !days || !origEnd || dayOffsetInYear(origEnd, Number(year)) <= days - 1;
  if (allowResizeStart && offsetX <= RESIZE_EDGE_PX) return 'resize-start';
  if (allowResizeEnd && rect.width - offsetX <= RESIZE_EDGE_PX) return 'resize-end';
  return 'move';
}

function formatDragBadgeText(period, mode) {
  const range = `${formatDatePtBr(period.start)} → ${formatDatePtBr(period.end)}`;
  if (!period.changed) {
    return `${range} · ${period.durationDays} d`;
  }
  const sign = period.deltaDays > 0 ? '+' : '';
  if (mode === 'move') {
    return `${range} (${sign}${period.deltaDays} d)`;
  }
  return `${range} (${period.durationDays} d · ${sign}${period.deltaDays} d)`;
}

/**
 * Habilita arraste e redimensionamento nas barras `[data-gantt-draggable="1"]` dentro de `container`.
 * Sempre aciona `onDrop` apenas quando há mudança efetiva de datas; cliques simples permanecem intactos.
 */
export function attachGanttDrag({ container, year, endYear = year, getItem, onDrop }) {
  const root = container?.querySelector('.gantt');
  if (!root || typeof getItem !== 'function' || typeof onDrop !== 'function') return;

  root.addEventListener('dragstart', (event) => {
    if (event.target.closest?.('[data-gantt-draggable="1"]')) {
      event.preventDefault();
    }
  });

  root.addEventListener('pointermove', (event) => {
    const bar = event.target.closest('[data-gantt-draggable="1"]');
    if (!bar || bar.classList.contains('is-dragging')) return;
    const mode = detectDragMode(bar, event.clientX, getItem(bar), year, endYear);
    bar.classList.toggle('is-resize-edge', mode !== 'move');
  });

  root.addEventListener('pointerleave', (event) => {
    const bar = event.target.closest?.('[data-gantt-draggable="1"]');
    if (bar && !bar.classList.contains('is-dragging')) {
      bar.classList.remove('is-resize-edge');
    }
  }, true);

  root.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const bar = event.target.closest('[data-gantt-draggable="1"]');
    if (!bar) return;
    const item = getItem(bar);
    if (!item || !item.start || !item.end) return;
    const track = bar.closest('.gantt-track');
    if (!track) return;

    const pointerId = event.pointerId;
    const origStart = String(item.start).slice(0, 10);
    const origEnd = String(item.end).slice(0, 10);
    const origLeft = bar.style.getPropertyValue('--start');
    const origWidth = bar.style.getPropertyValue('--width');
    const origBarTop = bar.style.getPropertyValue('--bar-top');
    const origBarHeight = bar.style.getPropertyValue('--bar-height');
    const mode = detectDragMode(bar, event.clientX, item, year, endYear);
    const startX = event.clientX;
    const trackRect = track.getBoundingClientRect();

    let active = false;
    let ghost = null;
    let badge = null;
    let lastPeriod = { start: origStart, end: origEnd, deltaDays: 0, durationDays: diffIsoDays(origStart, origEnd), changed: false };

    const cleanupVisuals = () => {
      bar.classList.remove('is-dragging', 'is-resize-edge');
      document.body.classList.remove('is-gantt-dragging');
      try {
        if (bar.hasPointerCapture?.(pointerId)) bar.releasePointerCapture(pointerId);
      } catch {
        // Ignora caso o ponteiro já tenha sido liberado pelo navegador.
      }
      if (ghost) {
        ghost.remove();
        ghost = null;
      }
      if (badge) {
        badge.remove();
        badge = null;
      }
    };

    const restoreBarPosition = () => {
      bar.style.setProperty('--start', origLeft);
      bar.style.setProperty('--width', origWidth);
      bar.classList.remove('is-pending-confirm');
    };

    const suppressNextClick = () => {
      const stopper = (clickEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
      };
      container.addEventListener('click', stopper, { capture: true, once: true });
      window.setTimeout(() => {
        container.removeEventListener('click', stopper, { capture: true });
      }, 250);
    };

    const startDragVisuals = () => {
      active = true;
      document.body.classList.add('is-gantt-dragging');
      try {
        bar.setPointerCapture(pointerId);
      } catch {
        // Segue usando listeners em window se a captura falhar.
      }
      const tooltip = document.querySelector('#gantt-tooltip');
      if (tooltip) tooltip.classList.remove('visible');

      ghost = document.createElement('div');
      ghost.className = 'gantt-bar-ghost';
      ghost.style.setProperty('--start', origLeft);
      ghost.style.setProperty('--width', origWidth);
      if (origBarTop) ghost.style.setProperty('--bar-top', origBarTop);
      if (origBarHeight) ghost.style.setProperty('--bar-height', origBarHeight);
      track.appendChild(ghost);

      bar.classList.add('is-dragging');
      badge = document.createElement('div');
      badge.className = 'gantt-drag-badge';
      document.body.appendChild(badge);
    };

    const positionBadge = () => {
      if (!badge) return;
      const rect = bar.getBoundingClientRect();
      const top = Math.max(8, rect.top - 32);
      const center = Math.min(window.innerWidth - 130, Math.max(130, rect.left + rect.width / 2));
      badge.style.left = `${center}px`;
      badge.style.top = `${top}px`;
    };

    const handleMove = (moveEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!active) {
        if (Math.abs(dx) < DRAG_THRESHOLD_PX) return;
        moveEvent.preventDefault();
        startDragVisuals();
      } else {
        moveEvent.preventDefault();
      }

      const deltaDays = pixelsToDeltaDays(dx, trackRect.width, year, endYear);
      lastPeriod = computeDraggedPeriod({ origStart, origEnd, mode, deltaDays });
      const geo = computeBarGeometry(lastPeriod.start, lastPeriod.end, year, endYear);
      bar.style.setProperty('--start', `${geo.leftPct}%`);
      bar.style.setProperty('--width', `${geo.widthPct}%`);
      if (badge) {
        badge.textContent = formatDragBadgeText(lastPeriod, mode);
        positionBadge();
      }
    };

    const teardownListeners = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleCancel);
      window.removeEventListener('keydown', handleKeyDown);
    };

    const handleCancel = () => {
      teardownListeners();
      if (active) suppressNextClick();
      cleanupVisuals();
      restoreBarPosition();
    };

    const handleKeyDown = (keyEvent) => {
      if (keyEvent.key === 'Escape') {
        keyEvent.preventDefault();
        handleCancel();
      }
    };

    const handleUp = () => {
      teardownListeners();
      if (!active) {
        cleanupVisuals();
        return;
      }
      suppressNextClick();
      cleanupVisuals();
      if (!lastPeriod.changed) {
        restoreBarPosition();
        return;
      }
      bar.classList.add('is-pending-confirm');
      onDrop({
        item,
        origStart,
        origEnd,
        newStart: lastPeriod.start,
        newEnd: lastPeriod.end,
        mode,
        deltaDays: lastPeriod.deltaDays,
        durationDays: lastPeriod.durationDays,
        revert: restoreBarPosition
      });
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('keydown', handleKeyDown);
  });
}
