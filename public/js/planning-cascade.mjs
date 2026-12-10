/**
 * Gráfico de Cascata de Indisponibilidade (Planejamento) em ECharts.
 * Replica o layout executivo CTG com acabamento moderno: barras acumuladas por Legenda Gantt
 * (HDP + HDF sem expurgo), Total Planejado, Metas 120% / 100% / 80% do banco com linhas
 * tracejadas de ID, barra cinza única referente às horas saindo (ano - 5) e exportação PNG HiDPI.
 */

function formatHours(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  const clean = Math.abs(Number(value)) < 1e-9 ? 0 : Number(value);
  return clean.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function formatPct(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

function splitLabelLines(label) {
  return label.split(/\\n|\r?\n/);
}

function getCascadeAxisLayout(labels, chartWidth, Text) {
  const categoryWidth = (chartWidth - 48) / labels.length;
  const fontSize = categoryWidth < 44 ? 11 : 13;
  const axisLabel = {
    fontFamily: 'Inter, sans-serif',
    fontSize,
    lineHeight: fontSize + 3,
    fontWeight: 500,
    margin: 15,
    interval: 0,
    verticalAlign: 'top'
  };
  const measure = (text, style) => new Text({ style: { ...style, text } }).getBoundingRect();
  const maxWidth = Math.max(...labels.map((label) => measure(label, axisLabel).width));
  const rotate = maxWidth + 6 <= categoryWidth ? 0 : categoryWidth < 55 ? 65 : 45;
  const width = Math.max(72, Math.min(220, Math.floor(chartWidth / 2)));
  axisLabel.rotate = rotate;
  axisLabel.align = rotate ? 'right' : 'center';
  const wrap = maxWidth > width;
  // Clear the previous width when the chart grows and wrapping is no longer needed.
  axisLabel.width = wrap ? width : null;
  axisLabel.overflow = wrap ? 'break' : null;

  const bounds = labels.map((label) => measure(label, axisLabel));
  const angle = rotate * Math.PI / 180;
  const sin = Math.sin(angle);
  const cos = Math.cos(angle);
  const left = Math.max(...bounds.map((box) => rotate ? box.width * cos : box.width / 2));
  const right = Math.max(...bounds.map((box) => rotate ? box.height * sin : box.width / 2));
  const depth = Math.max(...bounds.map((box) => box.width * sin + box.height * cos));
  return {
    axisLabel,
    grid: {
      left: Math.max(24, Math.ceil(left) + 8),
      right: Math.max(24, Math.ceil(right) + 8),
      bottom: Math.ceil(depth) + axisLabel.margin + 16
    }
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function slugify(value) {
  return String(value || 'ctg')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'ctg';
}

function isDarkTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark') return true;
  if (attr === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

function makeVerticalGradient(topColor, bottomColor) {
  return {
    type: 'linear',
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: topColor },
      { offset: 1, color: bottomColor }
    ]
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/**
 * Monta os itens da cascata (base invisível, altura da barra, tipo e metadados para tooltip).
 */
export function buildCascadeBars(data) {
  const bars = [];
  const connectorPairs = [];
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const goals = Array.isArray(data?.goals) ? data.goals : [];
  const yearLabel = data.endYear && data.endYear !== data.year
    ? `${data.year}–${data.endYear}`
    : String(data.year);

  let cumulative = 0;

  // 1. Barras azuis escuras: agrupadas por Legenda Gantt (HDP + HDF sem expurgo)
  for (const group of groups) {
    const val = Math.max(0, Number(group.hours) || 0);
    const prevIdx = bars.length - 1;
    bars.push({
      kind: 'group',
      name: group.label,
      base: cumulative,
      value: val,
      top: cumulative + val,
      displayValue: val,
      hdp: Number(group.hdp) || 0,
      hdf: Number(group.hdf) || 0,
      expurgoHours: Number(group.expurgoHours) || 0,
      avgHours: Number(group.avgHours) || 0,
      maxHours: Number(group.maxHours) || 0,
      eventCount: Number(group.eventCount) || 0,
      unitCount: Number(group.unitCount) || 0,
      plantCount: Number(group.plantCount) || 0,
      isForced: Boolean(group.isForced)
    });
    if (prevIdx >= 0) {
      connectorPairs.push({ fromIdx: prevIdx, toIdx: bars.length - 1, y: cumulative });
    }
    cumulative += val;
  }

  // 2. Barra de Total Planejado do período (azul CTG)
  const totalPlanned = Math.max(0, Number(data?.totalPlannedHours) || 0);
  if (groups.length > 0 || totalPlanned > 0) {
    const prevIdx = bars.length - 1;
    bars.push({
      kind: 'planned_total',
      name: `Planejado ${yearLabel}`,
      base: 0,
      value: totalPlanned,
      top: totalPlanned,
      displayValue: totalPlanned,
      hdp: Number(data?.totalPlannedHdp) || 0,
      hdf: Number(data?.totalPlannedHdf) || 0,
      eventCount: Number(data?.totalPlannedStats?.eventCount) || groups.reduce((s, g) => s + (Number(g.eventCount) || 0), 0),
      groupCount: Number(data?.totalPlannedStats?.groupCount) || groups.length,
      unitCount: Number(data?.totalPlannedStats?.unitCount) || 0,
      plantCount: Number(data?.totalPlannedStats?.plantCount) || 0,
      avgHours: Number(data?.totalPlannedStats?.avgHours) || 0,
      maxHours: Number(data?.totalPlannedStats?.maxHours) || 0,
      expurgoHours: Number(data?.totalPlannedStats?.expurgoHours) || 0,
      idPct: data?.references?.targetDecIdPct ?? null
    });
    if (prevIdx >= 0) {
      connectorPairs.push({ fromIdx: prevIdx, toIdx: bars.length - 1, y: totalPlanned });
    }
  }

  // 3. Metas do banco (Goal 120%, Goal 100%, Goal 80%) com barras de margem intermediárias
  let prevGoalHours = totalPlanned;
  let prevGoalIdx = bars.length - 1;
  let prevGoalLabel = `Planejado ${yearLabel}`;

  for (let i = 0; i < goals.length; i += 1) {
    const goal = goals[i];
    const goalHours = Math.max(0, Number(goal.hours) || 0);
    const delta = goalHours - prevGoalHours;

    if (delta > 0.05 && prevGoalIdx >= 0) {
      const deltaLabel = i === 0
        ? `Margem ${goal.key}%`
        : `Margem ${goals[i - 1].key}→${goal.key}%`;
      bars.push({
        kind: 'goal_delta',
        name: deltaLabel,
        base: prevGoalHours,
        value: delta,
        top: goalHours,
        displayValue: delta,
        fromLabel: prevGoalLabel,
        toLabel: `${data.year} ${goal.label}`
      });
      connectorPairs.push({ fromIdx: prevGoalIdx, toIdx: bars.length - 1, y: prevGoalHours });
      prevGoalIdx = bars.length - 1;
    }

    const goalBarIdx = bars.length;
    bars.push({
      kind: 'goal',
      name: `${data.year} ${goal.label}`,
      shortGoalLabel: goal.label,
      goalKey: goal.key,
      base: 0,
      value: goalHours,
      top: goalHours,
      displayValue: goalHours,
      idPct: goal.idPct
    });
    if (prevGoalIdx >= 0 && delta > 0.05) {
      connectorPairs.push({ fromIdx: prevGoalIdx, toIdx: goalBarIdx, y: goalHours });
    }
    prevGoalHours = goalHours;
    prevGoalIdx = goalBarIdx;
    prevGoalLabel = `${data.year} ${goal.label}`;
  }

  // 4. Barras cinzas ao final: horas saindo da janela de 5 anos (ano - 5) e próximos 4 anos (ano - 4 .. ano - 1)
  const leavingList = Array.isArray(data?.leavingYears) && data.leavingYears.length
    ? data.leavingYears
    : (data?.leaving && data.leaving.hours !== null && data.leaving.hours !== undefined
      ? [{ ...data.leaving, exitYear: data.leaving.year + 5, isCurrent: true }]
      : []);

  for (const item of leavingList) {
    if (item.hours === null || item.hours === undefined) continue;
    const leavingHours = Math.max(0, Number(item.hours) || 0);
    const isCurrent = item.isCurrent !== undefined ? Boolean(item.isCurrent) : item.year === data.year - 5;
    bars.push({
      kind: isCurrent ? 'leaving' : 'leaving_future',
      name: isCurrent ? `${item.year} (Saindo)` : `${item.year}`,
      base: 0,
      value: leavingHours,
      top: leavingHours,
      displayValue: leavingHours,
      hdp: Number(item.hdp) || 0,
      hdf: Number(item.hdf) || 0,
      leavingYear: item.year,
      exitYear: item.exitYear ?? (item.year + 5),
      isCurrentLeaving: isCurrent
    });
  }

  return { bars, connectorPairs };
}

/**
 * Calcula posições verticais elevadas para os badges das metas (Goal 120%, 100%, 80%),
 * posicionando-os acima dos rótulos de valores das barras para evitar sobreposição.
 */
export function computeGoalCallouts(bars, maxTop) {
  if (!Array.isArray(bars) || !bars.length || !(maxTop > 0)) {
    return { callouts: [], yMax: maxTop > 0 ? Math.ceil((maxTop * 1.18) / 10) * 10 : 100 };
  }
  const labelClearance = maxTop * 0.065;
  const minStemHeight = maxTop * 0.075;
  const minStep = maxTop * 0.095;
  const callouts = [];
  let prevBadgeY = -Infinity;

  bars.forEach((bar, idx) => {
    if (bar.kind !== 'goal' || bar.idPct == null) return;
    const neighborTop = Math.max(
      bar.top,
      bars[idx - 1]?.top ?? 0,
      bars[idx + 1]?.top ?? 0
    );
    const badgeIdx = Math.max(0, idx - 1);
    const stemBottomY = bar.top + labelClearance;
    const clearTopY = neighborTop + labelClearance + minStemHeight;
    const badgeY = Math.max(clearTopY, prevBadgeY + minStep);
    callouts.push({
      idx,
      badgeIdx,
      bar,
      stemBottomY,
      badgeY
    });
    prevBadgeY = badgeY;
  });

  const highestBadgeY = callouts.length ? callouts[callouts.length - 1].badgeY : 0;
  const rawMax = Math.max(maxTop * 1.18, highestBadgeY * 1.08);
  const yMax = Math.ceil(rawMax / 10) * 10;
  return { callouts, yMax };
}

function getReferenceBadgeItems(data) {
  const refs = data?.references || {};
  const prevShortYear = String(refs.prevDecYear ?? (data.year - 1)).slice(-2);
  const items = [
    {
      label: 'ONS Ref.',
      value: formatPct(refs.onsRefPct),
      tone: 'ons',
      accent: '#005bac',
      title: 'ID de referência ONS registrado no banco de dados'
    },
    {
      label: `Dez/${prevShortYear}`,
      value: formatPct(refs.prevDecIdPct),
      tone: 'prev',
      accent: '#475569',
      title: `ID verificado em Dezembro de ${refs.prevDecYear ?? (data.year - 1)} (banco de dados)`
    }
  ];
  return items;
}

/**
 * Cria o controlador da aba Cascata na página de Planejamento.
 */
export function createPlanningCascadeController({
  chartEl,
  titleEl,
  subtitleEl,
  badgesEl,
  goalsLegendEl,
  statusEl,
  downloadBtnEl
}) {
  let chart = null;
  let lastData = null;
  let resizeObserver = null;
  let themeObserver = null;
  let axisLabels = [];
  let layoutWidth = 0;

  function layoutAxis() {
    layoutWidth = chartEl.clientWidth;
    const layout = getCascadeAxisLayout(axisLabels, layoutWidth, window.echarts.graphic.Text);
    chartEl.style.minHeight = `${layout.grid.bottom + 180}px`;
    return layout;
  }

  function resizeChart() {
    if (!chart || !chartEl.clientWidth || !chartEl.clientHeight) return;
    if (axisLabels.length && chartEl.clientWidth !== layoutWidth) {
      const { grid, axisLabel } = layoutAxis();
      chart.setOption({ grid, xAxis: { axisLabel } });
    }
    chart.resize();
  }

  function clearChart() {
    axisLabels = [];
    if (chart) {
      chartEl.style.minHeight = '';
      chart.clear();
    }
  }

  function ensureChart() {
    if (!chartEl || !window.echarts) return null;
    if (!chart) {
      chart = window.echarts.init(chartEl, null, { renderer: 'canvas' });
      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(resizeChart);
        resizeObserver.observe(chartEl);
      }
      themeObserver = new MutationObserver(() => {
        if (lastData) renderChart(lastData);
      });
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme']
      });
    }
    return chart;
  }

  function renderBadges(data) {
    if (!badgesEl) return;
    const items = getReferenceBadgeItems(data);
    badgesEl.innerHTML = items.map((item) => `
      <div class="cascade-ref-box is-${item.tone}" title="${escapeHtml(item.title)}">
        <span class="cascade-ref-label">${escapeHtml(item.label)}</span>
        <strong class="cascade-ref-value">${escapeHtml(item.value)}</strong>
      </div>
    `).join('');
  }

  function renderChart(data) {
    lastData = data;
    if (titleEl) {
      titleEl.textContent = data?.scopeLabel || 'Planejamento';
    }
    if (subtitleEl) {
      const yr = data?.endYear && data.endYear !== data.year
        ? `${data.year}–${data.endYear}`
        : String(data?.year ?? '');
      subtitleEl.textContent = `Índice de Disponibilidade ${yr} · Horas impactando ID (HDP e HDF sem expurgo)`;
    }
    if (goalsLegendEl) {
      goalsLegendEl.textContent = data?.goalsSource === 'forecast'
        ? 'Metas ID (Forecast)'
        : 'Metas ID (BD)';
    }
    renderBadges(data);

    const { bars, connectorPairs } = buildCascadeBars(data);
    if (downloadBtnEl) {
      downloadBtnEl.disabled = !bars.length;
    }

    if (!bars.length) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = 'Nenhum registro com impacto em ID ou histórico ONS encontrado para os filtros selecionados.';
      }
      clearChart();
      return;
    }

    if (statusEl) statusEl.hidden = true;
    const instance = ensureChart();
    if (!instance) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = 'Biblioteca de gráficos indisponível.';
      }
      return;
    }

    const dark = isDarkTheme();
    const palette = dark
      ? {
        groupGrad: makeVerticalGradient('#3b82f6', '#1e4b8f'),
        groupSolid: '#2b6cb0',
        plannedGrad: makeVerticalGradient('#38bdf8', '#0284c7'),
        plannedSolid: '#38bdf8',
        deltaFill: 'rgba(56, 189, 248, 0.20)',
        deltaBorder: 'rgba(96, 165, 250, 0.72)',
        goalGrad: makeVerticalGradient('#84d65a', '#4da629'),
        goalSolid: '#6ebe44',
        leavingGrad: makeVerticalGradient('#94a3b8', '#525d6e'),
        leavingSolid: '#7c8594',
        leavingFutureGrad: makeVerticalGradient('#64748b', '#3f4a5a'),
        leavingFutureSolid: '#64748b',
        shadowBlue: 'rgba(2, 6, 23, 0.42)',
        shadowGreen: 'rgba(22, 101, 52, 0.35)',
        text: '#e2e8f0',
        mutedText: '#94a3b8',
        axisLine: 'rgba(148, 163, 184, 0.32)',
        splitLine: 'rgba(148, 163, 184, 0.10)',
        connector: 'rgba(148, 163, 184, 0.38)',
        refLine: 'rgba(125, 211, 252, 0.72)',
        refLabelBg: 'rgba(15, 23, 42, 0.92)',
        refLabelBorder: 'rgba(125, 211, 252, 0.42)',
        refPctColor: '#84d65a',
        tooltipBg: 'rgba(15, 23, 42, 0.96)',
        tooltipBorder: 'rgba(148, 163, 184, 0.25)'
      }
      : {
        groupGrad: makeVerticalGradient('#165a9a', '#0b345e'),
        groupSolid: '#0d3b66',
        plannedGrad: makeVerticalGradient('#1e88e5', '#005bac'),
        plannedSolid: '#005bac',
        deltaFill: 'rgba(0, 91, 172, 0.16)',
        deltaBorder: 'rgba(13, 59, 102, 0.58)',
        goalGrad: makeVerticalGradient('#7fd24c', '#4ca324'),
        goalSolid: '#6ebe44',
        leavingGrad: makeVerticalGradient('#7b8494', '#4b5563'),
        leavingSolid: '#5f6368',
        leavingFutureGrad: makeVerticalGradient('#a5adb9', '#7b8494'),
        leavingFutureSolid: '#8b93a1',
        shadowBlue: 'rgba(13, 59, 102, 0.16)',
        shadowGreen: 'rgba(76, 163, 36, 0.22)',
        text: '#0f172a',
        mutedText: '#475569',
        axisLine: '#cbd5e1',
        splitLine: 'rgba(148, 163, 184, 0.18)',
        connector: '#cbd5e1',
        refLine: '#6ba0d6',
        refLabelBg: 'rgba(255, 255, 255, 0.95)',
        refLabelBorder: 'rgba(107, 160, 214, 0.55)',
        refPctColor: '#3f8f1e',
        tooltipBg: 'rgba(255, 255, 255, 0.98)',
        tooltipBorder: '#cbd5e1'
      };

    const itemStyleFor = (bar) => {
      if (bar.kind === 'goal') {
        return {
          color: palette.goalGrad,
          borderRadius: [5, 5, 0, 0],
          shadowBlur: 10,
          shadowColor: palette.shadowGreen,
          shadowOffsetY: 3
        };
      }
      if (bar.kind === 'leaving' || bar.kind === 'leaving_future') {
        return {
          color: bar.kind === 'leaving' ? palette.leavingGrad : palette.leavingFutureGrad,
          borderRadius: [5, 5, 0, 0],
          shadowBlur: 8,
          shadowColor: palette.shadowBlue,
          shadowOffsetY: 3
        };
      }
      if (bar.kind === 'planned_total') {
        return {
          color: palette.plannedGrad,
          borderRadius: [5, 5, 0, 0],
          shadowBlur: 10,
          shadowColor: palette.shadowBlue,
          shadowOffsetY: 3
        };
      }
      if (bar.kind === 'goal_delta') {
        return {
          color: palette.deltaFill,
          borderColor: palette.deltaBorder,
          borderWidth: 1.5,
          borderType: 'dashed',
          borderRadius: [4, 4, 2, 2]
        };
      }
      return {
        color: palette.groupGrad,
        borderRadius: [4, 4, 2, 2],
        borderColor: bar.value <= 0 ? palette.groupSolid : 'transparent',
        borderWidth: bar.value <= 0 ? 1.5 : 0,
        shadowBlur: bar.value > 0 ? 8 : 0,
        shadowColor: palette.shadowBlue,
        shadowOffsetY: 3
      };
    };

    const dotColorFor = (bar) => {
      if (bar.kind === 'goal') return palette.goalSolid;
      if (bar.kind === 'leaving') return palette.leavingSolid;
      if (bar.kind === 'leaving_future') return palette.leavingFutureSolid;
      if (bar.kind === 'planned_total') return palette.plannedSolid;
      if (bar.kind === 'goal_delta') return palette.deltaBorder;
      return palette.groupSolid;
    };

    const categories = bars.map((b) => b.name);
    axisLabels = categories.map((label) => splitLabelLines(label).join('\n'));
    const axisLayout = layoutAxis();
    const maxTop = bars.reduce((max, b) => Math.max(max, b.top), 0);
    const { callouts, yMax } = computeGoalCallouts(bars, maxTop);
    const totalPlannedRef = Math.max(0, Number(data?.totalPlannedHours) || 0);

    // Linhas tracejadas diagonais com badges deslocados acima e à esquerda das barras de meta (Goal 120%, Goal 100%, Goal 80%)
    const markLineData = callouts.map(({ idx, badgeIdx, bar, stemBottomY, badgeY }) => ([
      {
        coord: [idx, stemBottomY],
        symbol: 'circle',
        symbolSize: 5,
        itemStyle: { color: palette.goalSolid }
      },
      {
        coord: [badgeIdx, badgeY],
        symbol: 'none',
        label: {
          show: true,
          position: 'end',
          distance: 4,
          formatter: `{title|${bar.shortGoalLabel}}\n{pct|${formatPct(bar.idPct)}}`,
          backgroundColor: palette.refLabelBg,
          borderColor: palette.refLabelBorder,
          borderWidth: 1,
          borderRadius: 6,
          padding: [4, 8],
          shadowBlur: 6,
          shadowColor: palette.shadowBlue,
          shadowOffsetY: 2,
          rich: {
            title: {
              color: palette.mutedText,
              fontFamily: 'Inter, sans-serif',
              fontSize: 10,
              fontWeight: 600,
              lineHeight: 14,
              align: 'center'
            },
            pct: {
              color: palette.refPctColor,
              fontFamily: 'Inter, sans-serif',
              fontSize: 12,
              fontWeight: 700,
              lineHeight: 16,
              align: 'center'
            }
          }
        }
      }
    ]));

    const connectorLines = connectorPairs.map((pair) => ([
      { coord: [pair.fromIdx, pair.y] },
      { coord: [pair.toIdx, pair.y] }
    ]));

    const option = {
      animationDuration: 520,
      animationEasing: 'cubicOut',
      grid: {
        top: callouts.length ? 68 : 48,
        ...axisLayout.grid
      },
      tooltip: {
        trigger: 'axis',
        confine: true,
        transitionDuration: 0,
        axisPointer: {
          type: 'shadow',
          shadowStyle: { color: dark ? 'rgba(148, 163, 184, 0.06)' : 'rgba(15, 23, 42, 0.04)' }
        },
        backgroundColor: palette.tooltipBg,
        borderColor: palette.tooltipBorder,
        borderWidth: 1,
        padding: 0,
        extraCssText: 'border-radius: 10px; box-shadow: 0 14px 32px rgba(15, 23, 42, 0.18); overflow: hidden; min-width: 245px; max-width: 340px;',
        textStyle: { color: palette.text, fontFamily: 'Inter, sans-serif', fontSize: 11.5 },
        formatter: (params) => {
          const item = Array.isArray(params) ? params.find((p) => p.seriesName === 'Horas') || params[0] : params;
          if (!item) return '';
          const bar = bars[item.dataIndex];
          if (!bar) return '';

          const accent = dotColorFor(bar);
          const titleHtml = splitLabelLines(bar.name).map(escapeHtml).join('<br>');
          const kv = (label, value) => (
            `<div class="gantt-tip-kv"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`
          );
          const plural = (n, singular, pluralWord) => `${n} ${n === 1 ? singular : pluralWord}`;

          let badge = '';
          let subtitle = '';
          const cells = [];

          if (bar.kind === 'group') {
            const share = totalPlannedRef > 0 ? (bar.displayValue / totalPlannedRef) * 100 : 0;
            badge = `${share.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}% do plano`;
            const subParts = [plural(bar.eventCount, 'evento', 'eventos')];
            if (bar.unitCount > 0) subParts.push(plural(bar.unitCount, 'UG', 'UGs'));
            if (bar.plantCount > 1) subParts.push(plural(bar.plantCount, 'UHE', 'UHEs'));
            subtitle = subParts.join(' · ');

            cells.push(kv('Impacto ID', `${formatHours(bar.displayValue)} h`));
            cells.push(kv('Acumulado', `${formatHours(bar.top)} h`));
            cells.push(kv('HDP / HDF', `${formatHours(bar.hdp)} h / ${formatHours(bar.hdf)} h`));
            cells.push(kv('Média / evento', `${formatHours(bar.avgHours)} h`));
            if (bar.eventCount > 1) {
              cells.push(kv('Maior evento', `${formatHours(bar.maxHours)} h`));
            }
            if (bar.expurgoHours > 0) {
              cells.push(kv('Expurgadas', `${formatHours(bar.expurgoHours)} h`));
            }
          } else if (bar.kind === 'planned_total') {
            badge = plural(bar.eventCount, 'evento', 'eventos');
            const subParts = [plural(bar.groupCount, 'categoria', 'categorias')];
            if (bar.unitCount > 0) subParts.push(plural(bar.unitCount, 'UG', 'UGs'));
            if (bar.plantCount > 1) subParts.push(plural(bar.plantCount, 'UHE', 'UHEs'));
            subtitle = subParts.join(' · ');

            cells.push(kv('Total planejado', `${formatHours(bar.displayValue)} h`));
            cells.push(kv('Média / evento', `${formatHours(bar.avgHours)} h`));
            cells.push(kv('HDP (programada)', `${formatHours(bar.hdp)} h`));
            cells.push(kv('HDF (forçada)', `${formatHours(bar.hdf)} h`));
            if (bar.maxHours > 0) {
              cells.push(kv('Maior evento', `${formatHours(bar.maxHours)} h`));
            }
            if (bar.expurgoHours > 0) {
              cells.push(kv('Expurgadas', `${formatHours(bar.expurgoHours)} h`));
            }
          } else if (bar.kind === 'goal_delta') {
            badge = `+${formatHours(bar.displayValue)} h`;
            subtitle = `${bar.fromLabel} → ${bar.toLabel}`;
            cells.push(kv('De', `${formatHours(bar.base)} h`));
            cells.push(kv('Até', `${formatHours(bar.top)} h`));
          } else if (bar.kind === 'goal') {
            const origin = data?.goalsSource === 'forecast' ? 'Forecast' : 'BD';
            badge = formatPct(bar.idPct);
            subtitle = `Meta ID (${origin})`;
            cells.push(kv('Orçamento anual', `${formatHours(bar.displayValue)} h`));
            if (totalPlannedRef > 0) {
              const margin = bar.displayValue - totalPlannedRef;
              const sign = margin >= 0 ? '+' : '';
              const usage = bar.displayValue > 0 ? (totalPlannedRef / bar.displayValue) * 100 : 0;
              cells.push(kv('Saldo vs. planejado', `${sign}${formatHours(margin)} h`));
              cells.push(kv('Planejado', `${formatHours(totalPlannedRef)} h`));
              cells.push(kv('Consumo da meta', `${usage.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`));
            }
          } else if (bar.kind === 'leaving' || bar.kind === 'leaving_future') {
            badge = `Sai em ${bar.exitYear}`;
            subtitle = bar.kind === 'leaving'
              ? 'Saindo da janela móvel de 60 meses'
              : 'Sairá da janela móvel de 60 meses';
            cells.push(kv(bar.kind === 'leaving' ? 'Total saindo' : 'Total a sair', `${formatHours(bar.displayValue)} h`));
            cells.push(kv('HDP / HDF', `${formatHours(bar.hdp)} h / ${formatHours(bar.hdf)} h`));
          }

          return `
            <div class="cascade-tip" style="--tip-accent:${escapeHtml(accent)};">
              <div class="gantt-tip-head">
                <strong class="gantt-tip-title">${titleHtml}</strong>
                ${badge ? `<span class="gantt-tip-badge">${escapeHtml(badge)}</span>` : ''}
              </div>
              ${subtitle ? `<div class="gantt-tip-sub">${escapeHtml(subtitle)}</div>` : ''}
              ${cells.length ? `<div class="gantt-tip-grid">${cells.join('')}</div>` : ''}
            </div>
          `;
        }
      },
      xAxis: {
        type: 'category',
        data: categories,
        axisLine: { lineStyle: { color: palette.axisLine, width: 1.5 } },
        axisTick: { show: false },
        axisLabel: {
          ...axisLayout.axisLabel,
          color: palette.text,
          formatter: (label) => splitLabelLines(label).join('\n')
        }
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: yMax,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { show: false },
        splitLine: {
          show: true,
          lineStyle: { color: palette.splitLine, type: 'dashed' }
        }
      },
      series: [
        {
          name: 'Base',
          type: 'bar',
          stack: 'cascade',
          silent: true,
          itemStyle: { color: 'transparent', borderColor: 'transparent' },
          emphasis: { disabled: true },
          data: bars.map((b) => b.base)
        },
        {
          name: 'Horas',
          type: 'bar',
          stack: 'cascade',
          barMaxWidth: 50,
          barCategoryGap: '26%',
          emphasis: {
            itemStyle: {
              shadowBlur: 16,
              shadowColor: palette.shadowBlue
            }
          },
          data: bars.map((bar) => ({
            value: bar.value,
            itemStyle: itemStyleFor(bar),
            label: {
              show: true,
              position: 'top',
              distance: 7,
              color: bar.kind === 'goal_delta' ? palette.mutedText : palette.text,
              fontFamily: 'Inter, sans-serif',
              fontSize: bar.kind === 'goal' || bar.kind === 'planned_total' ? 13 : 12,
              fontWeight: bar.kind === 'goal' || bar.kind === 'planned_total' ? 700 : 600,
              formatter: () => (bar.kind === 'goal_delta' ? `+${formatHours(bar.displayValue)}` : formatHours(bar.displayValue))
            }
          })),
          markLine: markLineData.length
            ? {
              silent: true,
              animation: false,
              lineStyle: {
                color: palette.refLine,
                type: 'dashed',
                width: 1.5
              },
              data: markLineData
            }
            : undefined
        },
        ...(connectorLines.length
          ? [{
            name: 'Conectores',
            type: 'line',
            silent: true,
            symbol: 'none',
            data: [],
            markLine: {
              symbol: ['none', 'none'],
              silent: true,
              animation: false,
              lineStyle: {
                color: palette.connector,
                type: 'dotted',
                width: 1.2
              },
              label: { show: false },
              data: connectorLines
            }
          }]
          : [])
      ]
    };

    instance.setOption(option, true);
    resizeChart();
  }

  /**
   * Gera e baixa uma imagem PNG em alta resolução (2x) com cabeçalho, badges de referência e gráfico.
   */
  async function downloadImage() {
    if (!chart || !lastData) {
      throw new Error('Nenhum gráfico de cascata disponível para exportar.');
    }
    const dark = isDarkTheme();
    const bgColor = dark ? '#0b1623' : '#ffffff';
    const textColor = dark ? '#f1f5f9' : '#0f172a';
    const mutedColor = dark ? '#94a3b8' : '#475569';
    const borderColor = dark ? 'rgba(148, 163, 184, 0.25)' : '#cbd5e1';

    const chartUrl = chart.getDataURL({
      type: 'png',
      pixelRatio: 2,
      backgroundColor: bgColor
    });

    const chartImg = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Falha ao gerar imagem do gráfico.'));
      img.src = chartUrl;
    });

    const scale = 2;
    const padX = 28 * scale;
    const headerH = 92 * scale;
    const footerH = 32 * scale;
    const width = Math.max(chartImg.width + padX * 2, 960 * scale);
    const height = headerH + chartImg.height + footerH;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');

    // Fundo
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);

    // Faixa superior de acento CTG
    const topGrad = ctx.createLinearGradient(0, 0, width, 0);
    topGrad.addColorStop(0, '#005bac');
    topGrad.addColorStop(0.65, '#3eb4e4');
    topGrad.addColorStop(1, '#6ebe44');
    ctx.fillStyle = topGrad;
    ctx.fillRect(0, 0, width, 5 * scale);

    // Título e subtítulo
    const yr = lastData.endYear && lastData.endYear !== lastData.year
      ? `${lastData.year}–${lastData.endYear}`
      : String(lastData.year);
    ctx.fillStyle = '#005bac';
    if (dark) ctx.fillStyle = '#38bdf8';
    ctx.font = `700 ${10 * scale}px Inter, sans-serif`;
    ctx.fillText('ÍNDICE DE DISPONIBILIDADE · CASCATA', padX, 26 * scale);

    ctx.fillStyle = textColor;
    ctx.font = `700 ${22 * scale}px Inter, sans-serif`;
    ctx.fillText(lastData.scopeLabel || 'Planejamento', padX, 52 * scale);

    ctx.fillStyle = mutedColor;
    ctx.font = `500 ${12 * scale}px Inter, sans-serif`;
    ctx.fillText(`Índice de Disponibilidade ${yr} · Horas impactando ID (HDP e HDF sem expurgo)`, padX, 72 * scale);

    // Cards de referência (ONS Ref., Dez/ano-1, Dez/ano BD) no canto superior direito do cabeçalho
    const badges = getReferenceBadgeItems(lastData);
    const cardW = 136 * scale;
    const cardH = 46 * scale;
    const cardGap = 10 * scale;
    let bx = width - padX - (badges.length * cardW + (badges.length - 1) * cardGap);
    const by = 24 * scale;

    for (const badge of badges) {
      drawRoundedRect(ctx, bx, by, cardW, cardH, 6 * scale);
      ctx.fillStyle = dark ? '#112236' : '#f8fafc';
      ctx.fill();
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1.2 * scale;
      ctx.stroke();

      // Barra lateral de cor
      drawRoundedRect(ctx, bx, by, 4 * scale, cardH, 2 * scale);
      ctx.fillStyle = badge.accent;
      ctx.fill();

      ctx.fillStyle = mutedColor;
      ctx.font = `600 ${10 * scale}px Inter, sans-serif`;
      ctx.fillText(badge.label, bx + 12 * scale, by + 18 * scale);

      ctx.fillStyle = textColor;
      ctx.font = `700 ${15 * scale}px Inter, sans-serif`;
      ctx.fillText(badge.value, bx + 12 * scale, by + 37 * scale);

      bx += cardW + cardGap;
    }

    // Linha divisória sutil abaixo do cabeçalho
    ctx.strokeStyle = borderColor;
    ctx.lineWidth = 1 * scale;
    ctx.beginPath();
    ctx.moveTo(padX, headerH - 4 * scale);
    ctx.lineTo(width - padX, headerH - 4 * scale);
    ctx.stroke();

    // Imagem do gráfico centralizada
    const chartX = Math.round((width - chartImg.width) / 2);
    ctx.drawImage(chartImg, chartX, headerH);

    // Rodapé com legenda resumida e data
    const footerY = height - 12 * scale;
    ctx.fillStyle = mutedColor;
    ctx.font = `500 ${10 * scale}px Inter, sans-serif`;
    const stamp = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date());
    ctx.fillText(`CTG Brasil · Confiabilidade · Gerado em ${stamp}`, padX, footerY);

    const filename = `cascata-disponibilidade-${slugify(lastData.scopeLabel)}-${yr}.png`;
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return filename;
  }

  return {
    render: renderChart,
    downloadImage,
    setLoading(message = 'Carregando gráfico de cascata...') {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = message;
      }
      if (downloadBtnEl) downloadBtnEl.disabled = true;
    },
    setError(message) {
      if (statusEl) {
        statusEl.hidden = false;
        statusEl.textContent = message || 'Não foi possível carregar o gráfico de cascata.';
      }
      if (downloadBtnEl) downloadBtnEl.disabled = true;
      clearChart();
    },
    resize: resizeChart,
    dispose() {
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      chart?.dispose();
      chart = null;
    }
  };
}
