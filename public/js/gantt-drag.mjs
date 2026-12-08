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

/** Localiza a linha `.gantt-row` cujo retângulo vertical contém `clientY`. */
export function findRowAtClientY(rows, clientY) {
  if (!rows || !Number.isFinite(clientY)) return null;
  for (const row of rows) {
    const rect = typeof row?.getBoundingClientRect === 'function' ? row.getBoundingClientRect() : row;
    if (!rect || !Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) continue;
    if (clientY >= rect.top && clientY <= rect.bottom) return row;
  }
  return null;
}

/** Formata o texto do selo flutuante exibido durante o arraste de barra. */
export function formatDragBadgeText(period, mode, { origTarget = null, nextTarget = null } = {}) {
  const range = `${formatDatePtBr(period.start)} → ${formatDatePtBr(period.end)}`;
  const targetChanged = Boolean(origTarget && nextTarget && nextTarget.key !== origTarget.key);
  const sign = period.deltaDays > 0 ? '+' : '';

  if (targetChanged) {
    const crossPlant = origTarget.plantId != null && nextTarget.plantId != null && origTarget.plantId !== nextTarget.plantId;
    const ugTransition = crossPlant
      ? `${origTarget.label} → ${nextTarget.label}`
      : `${origTarget.shortLabel || origTarget.label} → ${nextTarget.shortLabel || nextTarget.label}`;
    return period.changed
      ? `${ugTransition} · ${range} (${sign}${period.deltaDays} d)`
      : `${ugTransition} · ${range} (mesmas datas)`;
  }

  if (!period.changed) {
    return `${range} · ${period.durationDays} d`;
  }
  if (mode === 'move') {
    return `${range} (${sign}${period.deltaDays} d)`;
  }
  return `${range} (${period.durationDays} d · ${sign}${period.deltaDays} d)`;
}

function isEditableElement(el) {
  if (!el) return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest?.('input, textarea, select, [contenteditable="true"]'));
}

/** Decide se um atalho Ctrl+C / Ctrl+V deve ser ignorado para não interferir em inputs, modais ou seleção textual. */
export function shouldIgnoreClipboardShortcut(
  event,
  { isActive = () => true, isCopy = false, hasOpenDialog = null, selectionText = null } = {}
) {
  if (!event || event.defaultPrevented || event.altKey || event.shiftKey) return true;
  if (!(event.ctrlKey || event.metaKey)) return true;
  if (typeof isActive === 'function' && !isActive()) return true;

  const dialogOpen = typeof hasOpenDialog === 'function'
    ? Boolean(hasOpenDialog())
    : Boolean(typeof document !== 'undefined' && document.querySelector?.('dialog[open]'));
  if (dialogOpen) return true;

  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  if (isEditableElement(event.target) || isEditableElement(activeEl)) return true;

  if (isCopy) {
    const selected = selectionText != null
      ? String(selectionText)
      : String(typeof window !== 'undefined' ? window.getSelection?.()?.toString() || '' : '');
    if (selected.trim().length > 0) return true;
  }

  return false;
}

/**
 * Habilita arraste e redimensionamento nas barras `[data-gantt-draggable="1"]` dentro de `container`.
 * Suporta troca de linha/UG quando `getRowTarget` é fornecido e aciona `onDrop` apenas quando há mudança efetiva.
 */
export function attachGanttDrag({ container, year, endYear = year, getItem, getRowTarget = null, onDrop }) {
  const root = container?.querySelector('.gantt');
  if (!root || typeof getItem !== 'function' || typeof onDrop !== 'function') return;

  root.addEventListener('dragstart', (event) => {
    if (event.target.closest?.('[data-gantt-draggable="1"]')) {
      event.preventDefault();
    }
  });

  root.addEventListener('pointermove', (event) => {
    const bar = event.target.closest?.('[data-gantt-draggable="1"]');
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
    const bar = event.target.closest?.('[data-gantt-draggable="1"]');
    if (!bar) return;
    const item = getItem(bar);
    if (!item || !item.start || !item.end) return;
    const track = bar.closest('.gantt-track');
    if (!track) return;

    const pointerId = event.pointerId;
    const origRow = bar.closest('.gantt-row');
    const supportsCrossRow = typeof getRowTarget === 'function';
    const origTarget = supportsCrossRow ? getRowTarget(origRow, item) : null;
    const origStart = String(item.start).slice(0, 10);
    const origEnd = String(item.end).slice(0, 10);
    const origLeft = bar.style.getPropertyValue('--start');
    const origWidth = bar.style.getPropertyValue('--width');
    const origBarTop = bar.style.getPropertyValue('--bar-top');
    const origBarHeight = bar.style.getPropertyValue('--bar-height');
    const mode = detectDragMode(bar, event.clientX, item, year, endYear);
    const allowCrossRow = mode === 'move' && supportsCrossRow && Boolean(origTarget);
    const startX = event.clientX;
    const startY = event.clientY;
    const trackRect = track.getBoundingClientRect();

    let active = false;
    let ghost = null;
    let badge = null;
    let proxyBar = null;
    let currentTargetRow = origRow;
    let currentTarget = origTarget;
    let forbiddenRow = null;
    let autoScrollRaf = 0;
    let lastClientY = startY;
    let lastPeriod = { start: origStart, end: origEnd, deltaDays: 0, durationDays: diffIsoDays(origStart, origEnd), changed: false };

    const stopAutoScroll = () => {
      if (autoScrollRaf && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(autoScrollRaf);
      }
      autoScrollRaf = 0;
    };

    const removeProxy = () => {
      if (proxyBar) {
        proxyBar.remove();
        proxyBar = null;
      }
    };

    const clearRowHighlights = () => {
      if (currentTargetRow && currentTargetRow !== origRow) {
        currentTargetRow.classList.remove('is-gantt-drop-target');
      }
      if (forbiddenRow) {
        forbiddenRow.classList.remove('is-gantt-drop-forbidden');
        forbiddenRow = null;
      }
    };

    const cleanupVisuals = ({ keepPendingCrossRow = false } = {}) => {
      stopAutoScroll();
      bar.classList.remove('is-dragging', 'is-resize-edge');
      document.body?.classList?.remove('is-gantt-dragging');
      try {
        if (bar.hasPointerCapture?.(pointerId)) bar.releasePointerCapture(pointerId);
      } catch {
        // Ignora caso o ponteiro já tenha sido liberado pelo navegador.
      }
      if (!keepPendingCrossRow) {
        bar.classList.remove('is-moved-away');
        removeProxy();
        clearRowHighlights();
        if (ghost) {
          ghost.remove();
          ghost = null;
        }
      } else if (forbiddenRow) {
        forbiddenRow.classList.remove('is-gantt-drop-forbidden');
        forbiddenRow = null;
      }
      if (badge) {
        badge.remove();
        badge = null;
      }
    };

    const restoreBarPosition = () => {
      bar.style.setProperty('--start', origLeft);
      bar.style.setProperty('--width', origWidth);
      bar.classList.remove('is-pending-confirm', 'is-moved-away', 'is-dragging', 'is-resize-edge');
      removeProxy();
      clearRowHighlights();
      currentTargetRow = origRow;
      currentTarget = origTarget;
      if (ghost) {
        ghost.remove();
        ghost = null;
      }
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
      document.body?.classList?.add('is-gantt-dragging');
      try {
        bar.setPointerCapture?.(pointerId);
      } catch {
        // Segue usando listeners em window se a captura falhar.
      }
      const dialogHost = container?.closest?.('dialog') || null;
      const tooltip = dialogHost
        ? dialogHost.querySelector?.('.gantt-tooltip')
        : document.querySelector?.('#gantt-tooltip');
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
      (dialogHost || document.body)?.appendChild(badge);
    };

    const positionBadge = () => {
      if (!badge) return;
      const anchor = proxyBar || bar;
      const rect = anchor.getBoundingClientRect();
      const top = Math.max(8, rect.top - 32);
      const center = Math.min(window.innerWidth - 130, Math.max(130, rect.left + rect.width / 2));
      badge.style.left = `${center}px`;
      badge.style.top = `${top}px`;
    };

    const ensureProxyInTrack = (targetTrack) => {
      if (!targetTrack) return null;
      if (!proxyBar) {
        proxyBar = document.createElement('div');
        proxyBar.className = 'gantt-bar gantt-grouped-bar is-dragging is-drag-proxy';
        const barColor = bar.style.getPropertyValue('--bar-color');
        if (barColor) proxyBar.style.setProperty('--bar-color', barColor);
        proxyBar.style.setProperty('--bar-top', '17px');
        proxyBar.style.setProperty('--bar-height', '18px');
      }
      if (proxyBar.parentNode !== targetTrack) {
        targetTrack.appendChild(proxyBar);
      }
      return proxyBar;
    };

    const updateTargetRow = (clientY) => {
      if (!allowCrossRow) return;
      const rows = root.querySelectorAll('.gantt-row');
      const hoveredRow = findRowAtClientY(rows, clientY);
      if (forbiddenRow && forbiddenRow !== hoveredRow) {
        forbiddenRow.classList.remove('is-gantt-drop-forbidden');
        forbiddenRow = null;
      }
      if (!hoveredRow) return;

      const candidate = getRowTarget(hoveredRow, item);
      if (!candidate) {
        if (currentTargetRow && currentTargetRow !== origRow) {
          currentTargetRow.classList.remove('is-gantt-drop-target');
        }
        removeProxy();
        bar.classList.remove('is-moved-away');
        currentTargetRow = origRow;
        currentTarget = origTarget;
        hoveredRow.classList.add('is-gantt-drop-forbidden');
        forbiddenRow = hoveredRow;
        return;
      }

      if (hoveredRow === origRow) {
        if (currentTargetRow && currentTargetRow !== origRow) {
          currentTargetRow.classList.remove('is-gantt-drop-target');
        }
        removeProxy();
        bar.classList.remove('is-moved-away');
        currentTargetRow = origRow;
        currentTarget = origTarget;
        return;
      }

      if (currentTargetRow && currentTargetRow !== hoveredRow && currentTargetRow !== origRow) {
        currentTargetRow.classList.remove('is-gantt-drop-target');
      }
      hoveredRow.classList.add('is-gantt-drop-target');
      bar.classList.add('is-moved-away');
      const targetTrack = hoveredRow.querySelector?.('.gantt-track');
      ensureProxyInTrack(targetTrack);
      currentTargetRow = hoveredRow;
      currentTarget = candidate;
    };

    const updateAutoScroll = () => {
      autoScrollRaf = 0;
      if (!active || !allowCrossRow || typeof container.getBoundingClientRect !== 'function') return;
      const rect = container.getBoundingClientRect();
      if (!rect || rect.height <= 0) return;
      const edgePx = 36;
      let deltaScroll = 0;
      if (lastClientY < rect.top + edgePx) {
        deltaScroll = -Math.max(4, Math.round((rect.top + edgePx - lastClientY) / 4));
      } else if (lastClientY > rect.bottom - edgePx) {
        deltaScroll = Math.max(4, Math.round((lastClientY - (rect.bottom - edgePx)) / 4));
      }
      if (deltaScroll !== 0 && container.scrollHeight > container.clientHeight) {
        const prevTop = container.scrollTop;
        container.scrollTop += deltaScroll;
        if (container.scrollTop !== prevTop) {
          updateTargetRow(lastClientY);
          if (badge) {
            badge.textContent = forbiddenRow
              ? 'UG não editável'
              : formatDragBadgeText(lastPeriod, mode, { origTarget, nextTarget: currentTarget });
            positionBadge();
          }
        }
        if (typeof window?.requestAnimationFrame === 'function') {
          autoScrollRaf = window.requestAnimationFrame(updateAutoScroll);
        }
      }
    };

    const handleMove = (moveEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      lastClientY = moveEvent.clientY;

      if (!active) {
        const distance = allowCrossRow ? Math.hypot(dx, dy) : Math.abs(dx);
        if (distance < DRAG_THRESHOLD_PX) return;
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

      updateTargetRow(moveEvent.clientY);
      if (proxyBar) {
        proxyBar.style.setProperty('--start', `${geo.leftPct}%`);
        proxyBar.style.setProperty('--width', `${geo.widthPct}%`);
      }

      if (allowCrossRow && !autoScrollRaf && typeof window?.requestAnimationFrame === 'function') {
        autoScrollRaf = window.requestAnimationFrame(updateAutoScroll);
      }

      if (badge) {
        badge.textContent = forbiddenRow
          ? 'UG não editável'
          : formatDragBadgeText(lastPeriod, mode, { origTarget, nextTarget: currentTarget });
        positionBadge();
      }
    };

    const teardownListeners = () => {
      stopAutoScroll();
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
      const targetChanged = Boolean(origTarget && currentTarget && currentTarget.key !== origTarget.key);
      if (forbiddenRow || (!lastPeriod.changed && !targetChanged)) {
        cleanupVisuals();
        restoreBarPosition();
        return;
      }
      if (targetChanged && proxyBar) {
        cleanupVisuals({ keepPendingCrossRow: true });
        proxyBar.classList.remove('is-dragging');
        proxyBar.classList.add('is-pending-confirm');
      } else {
        cleanupVisuals();
        bar.classList.add('is-pending-confirm');
      }
      onDrop({
        item,
        origStart,
        origEnd,
        newStart: lastPeriod.start,
        newEnd: lastPeriod.end,
        mode,
        deltaDays: lastPeriod.deltaDays,
        durationDays: lastPeriod.durationDays,
        origTarget,
        target: currentTarget || origTarget,
        targetChanged,
        revert: restoreBarPosition
      });
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleCancel);
    window.addEventListener('keydown', handleKeyDown);
  });
}

function cloneClipboardItem(item) {
  if (!item || typeof item !== 'object') return item;
  return { ...item };
}

/**
 * Habilita Ctrl+C / Ctrl+X / Ctrl+V / Delete / Ctrl+Z / Ctrl+S sobre barras e linhas do Gantt via delegação única no contêiner.
 * Deve ser inicializado uma única vez por página; chamar `syncHighlight()` após cada re-renderização.
 */
export function attachGanttClipboard({
  container,
  isActive = () => true,
  canUndo = isActive,
  canSave = () => true,
  barSelector = '.gantt-bar',
  getItemKey,
  getItem,
  canCopy = () => true,
  canCut = null,
  canDelete = null,
  getRowTarget = null,
  onCopy,
  onCut = null,
  onPaste,
  onDelete = null,
  onUndo = null,
  onSave = null
}) {
  if (!container || typeof getItemKey !== 'function' || typeof getItem !== 'function') {
    return { syncHighlight: () => {}, clear: () => {}, getCopied: () => null, destroy: () => {} };
  }

  let copied = null;
  let hoveredBar = null;
  let hoveredRow = null;
  let focusedBar = null;

  const isNodeConnected = (el) => Boolean(el && el.isConnected !== false);

  const syncHighlight = () => {
    container.querySelectorAll(barSelector).forEach((bar) => {
      const matched = Boolean(copied && String(getItemKey(bar)) === copied.key);
      bar.classList.toggle('is-gantt-copied', matched && copied.mode === 'copy');
      bar.classList.toggle('is-gantt-cut', matched && copied.mode === 'cut');
    });
  };

  const clear = () => {
    copied = null;
    container.querySelectorAll(barSelector).forEach((bar) => {
      bar.classList.remove('is-gantt-copied', 'is-gantt-cut');
    });
  };

  const handlePointerHover = (event) => {
    hoveredBar = event.target?.closest?.(barSelector) || null;
    hoveredRow = event.target?.closest?.('.gantt-row') || null;
  };

  const handlePointerLeave = () => {
    hoveredBar = null;
    hoveredRow = null;
  };

  const handleFocusIn = (event) => {
    const bar = event.target?.closest?.(barSelector) || null;
    if (bar) focusedBar = bar;
  };

  const handleFocusOut = (event) => {
    const bar = event.target?.closest?.(barSelector) || null;
    if (bar && focusedBar === bar) focusedBar = null;
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Escape') {
      const dialogOpen = Boolean(typeof document !== 'undefined' && document.querySelector?.('dialog[open]'));
      if (!dialogOpen && copied && isActive()) {
        clear();
      }
      return;
    }

    if (event.key === 'Delete') {
      if (typeof onDelete !== 'function') return;
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (!isActive()) return;
      const dialogOpen = Boolean(typeof document !== 'undefined' && document.querySelector?.('dialog[open]'));
      if (dialogOpen) return;
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (isEditableElement(event.target) || isEditableElement(activeEl)) return;

      const bar = (isNodeConnected(hoveredBar) ? hoveredBar : null)
        || (isNodeConnected(focusedBar) ? focusedBar : null);
      if (!bar) return;

      const item = getItem(bar);
      if (!item) return;

      event.preventDefault();
      const allowed = typeof canDelete === 'function' ? canDelete(item, bar) : canCopy(item, bar);
      if (!allowed) {
        onDelete({ item, key: null, bar, denied: true, clearClipboardIfMatches: () => {} });
        return;
      }

      const itemKey = String(getItemKey(bar));
      onDelete({
        item,
        key: itemKey,
        bar,
        denied: false,
        clearClipboardIfMatches: () => {
          if (copied && copied.key === itemKey) clear();
        }
      });
      return;
    }

    const key = String(event.key || '').toLowerCase();
    if (key === 'c' || key === 'x') {
      if (shouldIgnoreClipboardShortcut(event, { isActive, isCopy: true })) return;
      const bar = (isNodeConnected(hoveredBar) ? hoveredBar : null)
        || (isNodeConnected(focusedBar) ? focusedBar : null);
      if (!bar) return;

      const item = getItem(bar);
      if (!item) return;

      const mode = key === 'x' ? 'cut' : 'copy';
      const allowed = mode === 'cut'
        ? (typeof canCut === 'function' ? canCut(item, bar) : canCopy(item, bar))
        : canCopy(item, bar);
      const notify = mode === 'cut' ? (onCut || onCopy) : onCopy;

      event.preventDefault();
      if (!allowed) {
        notify?.({ item, key: null, bar, denied: true, mode });
        return;
      }

      const itemKey = String(getItemKey(bar));
      copied = { mode, key: itemKey, item: cloneClipboardItem(item) };
      syncHighlight();
      notify?.({ item: copied.item, key: copied.key, bar, denied: false, mode });
      return;
    }

    if (key === 'v') {
      if (!copied) return;
      if (shouldIgnoreClipboardShortcut(event, { isActive, isCopy: false })) return;
      event.preventDefault();

      const row = (isNodeConnected(hoveredRow) ? hoveredRow : null)
        || (isNodeConnected(focusedBar) ? focusedBar.closest?.('.gantt-row') : null);
      if (row && typeof getRowTarget === 'function') {
        const target = getRowTarget(row, copied.item);
        if (!target) {
          onPaste?.({ item: copied.item, target: null, hoveredRow: row, forbiddenRow: true, mode: copied.mode, clearClipboard: clear });
          return;
        }
        onPaste?.({ item: copied.item, target, hoveredRow: row, forbiddenRow: false, mode: copied.mode, clearClipboard: clear });
        return;
      }

      onPaste?.({ item: copied.item, target: null, hoveredRow: null, forbiddenRow: false, mode: copied.mode, clearClipboard: clear });
      return;
    }

    if (key === 'z') {
      if (typeof onUndo !== 'function') return;
      if (shouldIgnoreClipboardShortcut(event, { isActive: canUndo, isCopy: false })) return;
      event.preventDefault();
      onUndo();
      return;
    }

    if (key === 's') {
      if (typeof onSave !== 'function') return;
      if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
      if (typeof canSave === 'function' && !canSave()) return;
      const dialogOpen = Boolean(typeof document !== 'undefined' && document.querySelector?.('dialog[open]'));
      if (dialogOpen) return;
      event.preventDefault();
      onSave();
    }
  };

  container.addEventListener('pointermove', handlePointerHover);
  container.addEventListener('pointerover', handlePointerHover);
  container.addEventListener('pointerleave', handlePointerLeave);
  container.addEventListener('focusin', handleFocusIn);
  container.addEventListener('focusout', handleFocusOut);
  document.addEventListener('keydown', handleKeyDown);

  return {
    syncHighlight,
    clear,
    getCopied: () => (copied ? { ...copied, item: cloneClipboardItem(copied.item) } : null),
    destroy: () => {
      container.removeEventListener('pointermove', handlePointerHover);
      container.removeEventListener('pointerover', handlePointerHover);
      container.removeEventListener('pointerleave', handlePointerLeave);
      container.removeEventListener('focusin', handleFocusIn);
      container.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('keydown', handleKeyDown);
    }
  };
}
