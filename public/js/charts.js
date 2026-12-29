/**
 * Gráficos ECharts da página Visão por Usina.
 * Todos os tooltips seguem exatamente a estilização do Gráfico de Gantt (.cascade-tip / .gantt-tip-*).
 */

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function getCssVar(name, fallback) {
  if (typeof window === 'undefined' || !window.getComputedStyle) return fallback;
  const val = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return val || fallback;
}

/** Retorna cores adequadas ao tema ativo, sincronizadas com themes-CTG e Gantt. */
function getChartPalette() {
  const isLight = document.documentElement.dataset.theme === 'light';
  return {
    isLight,
    text: isLight ? '#36556e' : '#c7d3df',
    muted: isLight ? '#556e83' : '#9db4c8',
    grid: isLight ? '#dce6ef' : '#263038',
    axis: isLight ? '#9fb6c7' : '#4a5560',
    tooltipBg: getCssVar('--color-surface-container-high', isLight ? '#e6e8eb' : '#272b2f'),
    tooltipBorder: getCssVar('--color-outline-variant', isLight ? '#c2c7cf' : '#42474e'),
    tooltipText: getCssVar('--color-on-surface', isLight ? '#191c1e' : '#e0e3e6'),
    tooltipShadow: isLight ? 'rgba(18, 70, 128, 0.18)' : 'rgba(0, 0, 0, 0.48)',
    panel: getCssVar('--uhe-card-bg', isLight ? '#ffffff' : '#181c20'),
    blue: isLight ? '#005bac' : '#3eb4e4',
    green: isLight ? '#3e7d24' : '#94d879',
    greenBright: isLight ? '#6ebe44' : '#65b43d',
    purple: isLight ? '#5949c8' : '#8b7cf6',
    amber: isLight ? '#d97706' : '#ffb95e',
    red: isLight ? '#ba1a1a' : '#ff8a80',
    target: isLight ? '#626366' : '#b7c4d0'
  };
}

/** Configuração base de tooltip ECharts no padrão visual do Gráfico de Gantt. */
function ganttEchartsTooltip(palette, extra = {}) {
  return {
    renderMode: 'html',
    transitionDuration: 0,
    confine: true,
    padding: 0,
    backgroundColor: palette.tooltipBg,
    borderColor: palette.tooltipBorder,
    borderWidth: 1,
    textStyle: {
      color: palette.tooltipText,
      fontFamily: 'Inter, sans-serif',
      fontSize: 11.5
    },
    extraCssText: `z-index: 9999; border-radius: 10px; box-shadow: 0 14px 32px ${palette.tooltipShadow}; overflow: hidden; min-width: 250px; max-width: 360px; white-space: normal;`,
    ...extra
  };
}

/** Renderiza o conteúdo HTML no padrão exato do tooltip do Gráfico de Gantt (.cascade-tip / .gantt-tip-*). */
export function buildGanttTooltipHtml({
  title = '',
  badge = '',
  subtitle = '',
  accent = '',
  pills = [],
  kv = [],
  note = '',
  hint = ''
} = {}) {
  const accentStyle = accent ? ` style="--tip-accent:${escapeHtml(accent)};"` : '';
  const pillsHtml = pills.length
    ? `<div class="gantt-tip-hours" style="grid-template-columns:repeat(${Math.min(3, pills.length)}, minmax(0, 1fr));">
        ${pills.map((pill) => `<div class="gantt-tip-hour-pill"><span>${escapeHtml(pill.label)}</span><strong>${escapeHtml(pill.value)}</strong></div>`).join('')}
      </div>`
    : '';
  const kvHtml = kv.length
    ? `<div class="gantt-tip-grid">
        ${kv.map((item) => `<div class="gantt-tip-kv"><span>${escapeHtml(item.label)}</span><strong>${escapeHtml(item.value)}</strong></div>`).join('')}
      </div>`
    : '';
  const noteHtml = note
    ? `<div class="gantt-tip-obs"><strong>Nota:</strong> ${escapeHtml(note)}</div>`
    : '';
  const hintHtml = hint
    ? `<div class="gantt-tip-hint">${escapeHtml(hint)}</div>`
    : '';

  return `
    <div class="cascade-tip"${accentStyle}>
      <div class="gantt-tip-head">
        <strong class="gantt-tip-title">${escapeHtml(title)}</strong>
        ${badge ? `<span class="gantt-tip-badge">${escapeHtml(badge)}</span>` : ''}
      </div>
      ${subtitle ? `<div class="gantt-tip-sub">${escapeHtml(subtitle)}</div>` : ''}
      ${pillsHtml}
      ${kvHtml}
      ${noteHtml}
      ${hintHtml}
    </div>
  `;
}

const chartInstances = [];

function formatPct(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`;
}

function formatRatio(value, digits = 4) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function formatHours(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—';
  return `${Number(value).toLocaleString('pt-BR', { minimumFractionDigits: digits, maximumFractionDigits: digits })} h`;
}

function finiteBounds(arrays, fallbackMin, fallbackMax, pad = 0.6) {
  const values = arrays.flat().map(Number).filter(Number.isFinite);
  if (!values.length) return { min: fallbackMin, max: fallbackMax };
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return { min: lo - pad, max: hi + pad };
}

/** Cria o gráfico de evolução mensal de ID (%) ou FID (janela móvel 60m). */
export function renderAvailabilityChart(element, data, mode = 'id') {
  const palette = getChartPalette();
  const plantLabel = data?.label || 'Usina';
  const isFid = mode === 'fid';
  const months = data?.months || [];
  const plantSeries = isFid ? (data?.fidPlant || []) : (data?.plant || []);
  const targetSeries = isFid ? (data?.fidTarget || []) : (data?.target || []);
  const target80Series = isFid ? (data?.fidTarget80 || []) : (data?.target80 || []);
  const target120Series = isFid ? (data?.fidTarget120 || []) : (data?.target120 || []);
  const companySeries = isFid ? (data?.fidCompany || []) : (data?.company || []);

  const hasTarget = targetSeries.some((v) => Number.isFinite(Number(v)));
  const fmtVal = (v) => (isFid ? formatRatio(v, 4) : formatPct(v, 2));

  let yMin;
  let yMax;
  if (isFid) {
    const b = finiteBounds([plantSeries, targetSeries, companySeries, [1.0]], 0.96, 1.04, 0.008);
    yMin = Number(Math.floor(b.min * 100) / 100);
    yMax = Number(Math.ceil(b.max * 100) / 100);
    if (yMax - yMin < 0.02) {
      yMin = Number((yMin - 0.01).toFixed(3));
      yMax = Number((yMax + 0.01).toFixed(3));
    }
  } else {
    const b = finiteBounds([plantSeries, targetSeries, companySeries], 90, 100, 1.0);
    yMin = Math.max(0, Math.min(90, Math.floor(b.min / 2) * 2));
    yMax = Math.min(100, Math.max(100, Math.ceil(b.max / 2) * 2));
  }

  const chart = window.echarts.init(element);
  chart.setOption({
    animationDuration: 450,
    color: [palette.blue, palette.target, palette.greenBright],
    tooltip: {
      ...ganttEchartsTooltip(palette, {
        trigger: 'axis',
        axisPointer: {
          type: 'line',
          lineStyle: { color: palette.blue, width: 1, type: 'dashed' }
        }
      }),
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        const idx = list[0]?.dataIndex;
        if (idx === undefined || idx === null) return '';
        const monthLabel = months[idx] || list[0]?.axisValue || '';
        const pVal = plantSeries[idx];
        const t100 = targetSeries[idx];
        const t120 = target120Series[idx];
        const t80 = target80Series[idx];
        const cVal = companySeries[idx];

        const hasP = pVal !== null && pVal !== undefined && Number.isFinite(Number(pVal));
        const hasT = t100 !== null && t100 !== undefined && Number.isFinite(Number(t100));
        const hasC = cVal !== null && cVal !== undefined && Number.isFinite(Number(cVal));
        const gap = hasP && hasT ? Number(pVal) - Number(t100) : null;
        const refBase = isFid ? (hasT ? Number(t100) : 1.0) : (hasT ? Number(t100) : null);

        let badge = isFid ? 'FID 60m' : 'ID 60m';
        let accent = palette.blue;
        if (hasP && refBase !== null) {
          if (Number(pVal) >= refBase) {
            badge = hasT ? 'Acima Meta 100%' : 'Prêmio (≥ 1,0)';
            accent = palette.greenBright;
          } else {
            badge = hasT ? 'Abaixo Meta 100%' : 'Penalidade (< 1,0)';
            accent = palette.amber;
          }
        }

        const kv = [];
        if (gap !== null) {
          kv.push({
            label: 'Gap vs Meta 100%',
            value: isFid
              ? `${gap >= 0 ? '+' : ''}${formatRatio(gap, 4)}`
              : `${gap >= 0 ? '+' : ''}${Number(gap).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} p.p.`
          });
        }
        if (hasP && hasC) {
          const diffCtg = Number(pVal) - Number(cVal);
          kv.push({
            label: 'vs Média CTG',
            value: isFid
              ? `${diffCtg >= 0 ? '+' : ''}${formatRatio(diffCtg, 4)}`
              : `${diffCtg >= 0 ? '+' : ''}${Number(diffCtg).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} p.p.`
          });
        }
        if (t120 !== null && t120 !== undefined && Number.isFinite(Number(t120))) {
          kv.push({ label: 'Meta 120%', value: fmtVal(t120) });
        }
        if (t80 !== null && t80 !== undefined && Number.isFinite(Number(t80))) {
          kv.push({ label: 'Meta 80%', value: fmtVal(t80) });
        }
        if (!isFid && data?.idRef != null && Number.isFinite(Number(data.idRef))) {
          kv.push({ label: 'ID Referência', value: formatPct(data.idRef, 2) });
        }

        return buildGanttTooltipHtml({
          title: `Competência ${monthLabel}`,
          badge,
          subtitle: `${plantLabel} · ${isFid ? 'Fator de Indisponibilidade (FID · 60m)' : 'Índice de Disponibilidade (ID · 60m)'}`,
          accent,
          pills: [
            { label: plantLabel, value: fmtVal(pVal) },
            { label: hasT ? 'Meta 100%' : (isFid ? 'Ref. FID' : 'Meta'), value: hasT ? fmtVal(t100) : (isFid ? '1,0000' : '—') },
            { label: 'Média CTG', value: fmtVal(cVal) }
          ],
          kv,
          note: data?.mesBase ? `Base oficial ONS até ${data.mesBase} + projeção do plano vigente.` : ''
        });
      }
    },
    legend: {
      top: 10,
      left: 16,
      itemWidth: 26,
      itemHeight: 3,
      itemGap: 18,
      textStyle: { color: palette.text, fontFamily: 'Inter, sans-serif', fontSize: 11.5, fontWeight: 500 },
      data: [plantLabel, ...(hasTarget ? ['Meta 100%'] : []), 'Média CTG']
    },
    grid: { top: 52, right: 24, bottom: 30, left: isFid ? 58 : 48 },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: months,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: palette.axis } },
      axisLabel: { color: palette.text, fontFamily: 'Inter, sans-serif', fontSize: 11, interval: 0 }
    },
    yAxis: {
      type: 'value',
      min: yMin,
      max: yMax,
      axisLabel: {
        color: palette.text,
        fontFamily: 'Inter, sans-serif',
        fontSize: 11,
        formatter: (val) => (isFid ? formatRatio(val, 2) : `${val}%`)
      },
      splitLine: { lineStyle: { color: palette.grid } }
    },
    series: [
      {
        name: plantLabel,
        type: 'line',
        data: plantSeries,
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 7,
        lineStyle: { width: 2.4, color: palette.blue },
        itemStyle: { color: palette.blue },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: palette.isLight ? 'rgba(0, 91, 172, 0.14)' : 'rgba(62, 180, 228, 0.18)' },
              { offset: 1, color: 'rgba(0, 91, 172, 0.01)' }
            ]
          }
        },
        label: {
          show: true,
          position: 'top',
          distance: 6,
          color: palette.blue,
          fontFamily: 'Inter, sans-serif',
          fontWeight: 700,
          fontSize: 10.5,
          formatter: ({ value }) => (value == null ? '' : (isFid ? formatRatio(value, 3) : formatPct(value, 2)))
        }
      },
      ...(hasTarget ? [{
        name: 'Meta 100%',
        type: 'line',
        data: targetSeries,
        symbol: 'none',
        lineStyle: { width: 1.5, type: 'dashed', color: palette.target }
      }] : []),
      {
        name: 'Média CTG',
        type: 'line',
        data: companySeries,
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 5,
        lineStyle: { width: 1.8, color: palette.greenBright },
        itemStyle: { color: palette.greenBright }
      }
    ]
  });
  chartInstances.push(chart);
  return chart;
}

/** Cria o gráfico de rosca que distribui paradas por sistema (tooltip padrão Gantt). */
export function renderSystemsChart(element, systems, total, totalHours = 0) {
  const palette = getChartPalette();
  const displayedSystems = systems.length ? systems : [{ name: 'Sem ocorrências', value: 0, hours: 0 }];
  const colors = [palette.blue, palette.purple, palette.amber, palette.greenBright, palette.red];
  const chart = window.echarts.init(element);
  chart.setOption({
    color: colors,
    tooltip: {
      ...ganttEchartsTooltip(palette, { trigger: 'item' }),
      formatter: (pt) => {
        if (!pt) return '';
        const item = displayedSystems[pt.dataIndex] || { name: pt.name, value: pt.value, hours: 0 };
        const pct = total > 0 ? `${((item.value / total) * 100).toFixed(1).replace('.', ',')}%` : '0,0%';
        const hrsPct = totalHours > 0 ? `${((item.hours / totalHours) * 100).toFixed(1).replace('.', ',')}%` : '—';
        const mttr = item.value > 0 ? item.hours / item.value : null;
        return buildGanttTooltipHtml({
          title: item.name,
          badge: pct,
          subtitle: 'Distribuição de Paradas Forçadas por Sistema (YTD)',
          accent: typeof pt.color === 'string' ? pt.color : palette.blue,
          pills: [
            { label: 'Ocorrências', value: `${item.value} / ${total}` },
            { label: 'Horas PF', value: formatHours(item.hours, 2) },
            { label: 'MTTR Médio', value: mttr !== null ? formatHours(mttr, 1) : '—' }
          ],
          kv: [
            { label: 'Part. em eventos', value: pct },
            { label: 'Part. em horas', value: hrsPct }
          ]
        });
      }
    },
    legend: {
      type: 'scroll',
      orient: 'horizontal',
      left: 'center',
      bottom: 8,
      padding: [0, 8],
      itemWidth: 9,
      itemHeight: 9,
      itemGap: 10,
      pageIconSize: 10,
      pageTextStyle: { color: palette.muted, fontSize: 10 },
      textStyle: { color: palette.text, fontFamily: 'Inter, sans-serif', fontSize: 11 },
      formatter: (name) => {
        const item = displayedSystems.find((entry) => entry.name === name);
        const pct = total ? ((item.value / total) * 100).toFixed(1).replace('.', ',') : '0,0';
        const shortName = name.length > 18 ? `${name.slice(0, 17)}…` : name;
        return `${shortName} ${item.value} (${pct}%)`;
      }
    },
    title: {
      text: String(total),
      subtext: total === 1 ? 'evento' : 'eventos',
      left: 'center',
      top: '31%',
      itemGap: 2,
      textStyle: {
        color: palette.tooltipText,
        fontFamily: '"Barlow Condensed", Inter, sans-serif',
        fontWeight: 700,
        fontSize: 22
      },
      subtextStyle: {
        color: palette.muted,
        fontFamily: 'Inter, sans-serif',
        fontWeight: 500,
        fontSize: 10.5
      }
    },
    series: [{
      name: 'Paradas',
      type: 'pie',
      radius: ['38%', '58%'],
      center: ['50%', '40%'],
      startAngle: 90,
      avoidLabelOverlap: true,
      label: { show: false },
      labelLine: { show: false },
      itemStyle: { borderColor: palette.panel, borderWidth: 2 },
      data: displayedSystems.map((item) => ({ name: item.name, value: item.value }))
    }]
  });
  chartInstances.push(chart);
  return chart;
}

/** Cria o gráfico horizontal de frequência das causas raiz (tooltip padrão Gantt). */
export function renderCausesChart(element, causes, total, totalHours = 0) {
  const palette = getChartPalette();
  const chart = window.echarts.init(element);
  const displayedCauses = causes.length ? causes : [{ name: 'Sem ocorrências', value: 0, hours: 0 }];
  const names = displayedCauses.map((item) => item.name);
  const values = displayedCauses.map((item) => item.value);
  chart.setOption({
    tooltip: {
      ...ganttEchartsTooltip(palette, {
        trigger: 'axis',
        axisPointer: { type: 'shadow' }
      }),
      formatter: (params) => {
        const pt = Array.isArray(params) ? params[0] : params;
        if (!pt) return '';
        const item = displayedCauses[pt.dataIndex] || { name: pt.name, value: pt.value, hours: 0 };
        const pct = total > 0 ? `${((item.value / total) * 100).toFixed(1).replace('.', ',')}%` : '0,0%';
        const hrsPct = totalHours > 0 ? `${((item.hours / totalHours) * 100).toFixed(1).replace('.', ',')}%` : '—';
        const mttr = item.value > 0 ? item.hours / item.value : null;
        return buildGanttTooltipHtml({
          title: item.name,
          badge: pct,
          subtitle: 'Distribuição de Paradas Forçadas por Causa Raiz (YTD)',
          accent: palette.blue,
          pills: [
            { label: 'Ocorrências', value: `${item.value} / ${total}` },
            { label: 'Horas PF', value: formatHours(item.hours, 2) },
            { label: 'MTTR Médio', value: mttr !== null ? formatHours(mttr, 1) : '—' }
          ],
          kv: [
            { label: 'Part. em eventos', value: pct },
            { label: 'Part. em horas', value: hrsPct }
          ]
        });
      }
    },
    grid: { top: 18, right: 86, bottom: 14, left: 108 },
    xAxis: { type: 'value', max: Math.max(4, ...values), show: false },
    yAxis: {
      type: 'category',
      inverse: true,
      data: names,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: palette.axis } },
      axisLabel: {
        color: palette.text,
        fontFamily: 'Inter, sans-serif',
        fontSize: 11,
        width: 96,
        overflow: 'truncate',
        margin: 8
      }
    },
    series: [{
      type: 'bar',
      data: values,
      barWidth: 18,
      itemStyle: { color: palette.blue, borderRadius: [0, 4, 4, 0] },
      label: {
        show: true,
        position: 'right',
        distance: 6,
        color: palette.text,
        fontFamily: 'Inter, sans-serif',
        fontWeight: 600,
        fontSize: 11,
        formatter: ({ value }) => `${value} (${total ? ((value / total) * 100).toFixed(1).replace('.', ',') : '0,0'}%)`
      }
    }]
  });
  chartInstances.push(chart);
  return chart;
}

/** Redimensiona todas as instâncias quando o layout muda. */
export function resizeCharts() {
  chartInstances.forEach((chart) => chart.resize());
}

/** Libera as instâncias antes de recriá-las com outra paleta. */
export function disposeCharts() {
  chartInstances.splice(0).forEach((chart) => chart.dispose());
}
