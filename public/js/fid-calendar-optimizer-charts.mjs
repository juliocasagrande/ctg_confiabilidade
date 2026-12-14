import { axes, chartOptions, hoursLabel, monthLabel, percent } from './fid-stochastic-charts.mjs?v=20261211-optimizer';
import { fidChartFilename } from './fid-chart-filename.mjs';

const ORIGINAL = '#a86c37';
const OPTIMIZED = '#2563eb';
const GREEN = '#10b981';
const REFERENCE = '#9f1239';
const FIXED = '#8899aa';
const UNCHANGED = '#667cb2';
const DAY = 86_400_000;
const axisTooltip = { trigger: 'axis', renderMode: 'richText' };
const zoom = [
  { type: 'inside', filterMode: 'weakFilter' },
  { type: 'slider', bottom: 8, height: 12, showDetail: false, filterMode: 'weakFilter' }
];
const marker = (name, color) => ({
  name, type: 'line', showSymbol: false, data: [], itemStyle: { color },
  lineStyle: { color, type: 'dashed' }
});

function groupCriticalMonths(series) {
  const ranges = [];
  series.forEach(({ critical, mes }, index) => {
    if (!critical) return;
    if (series[index - 1]?.critical) {
      ranges.at(-1)[1].xAxis = mes;
    } else {
      ranges.push([{ xAxis: mes }, { xAxis: mes }]);
    }
  });
  return ranges;
}

function bar(name, color, data) {
  return { type: 'bar', name, data, itemStyle: { color }, tooltip: { valueFormatter: hoursLabel } };
}

function loadOptions(result) {
  const { palette, ...base } = chartOptions();
  const { series, ceiling } = result;
  const labels = series.map(({ mes }) => mes);
  const original = bar('Original', ORIGINAL, series.map(({ hdpOriginal }) => hdpOriginal));
  original.markArea = {
    silent: true, itemStyle: { color: 'rgba(204, 153, 51, 0.12)' }, data: groupCriticalMonths(series)
  };
  const optimized = bar('Otimizado', OPTIMIZED, series.map(({ hdpOptimized }) => hdpOptimized));
  return {
    ...base, ...axes(palette, labels, hoursLabel, 0), grid: { ...base.grid, bottom: 58 },
    tooltip: { ...axisTooltip, axisPointer: { label: { formatter: ({ value }) => monthLabel(value) } } },
    xAxis: { ...axes(palette, labels, hoursLabel).xAxis, axisLabel: { color: palette.text, formatter: monthLabel } },
    dataZoom: zoom,
    series: [original, optimized, {
      ...marker('Teto de equipe', REFERENCE), data: labels.map(() => ceiling), tooltip: { valueFormatter: hoursLabel }
    }]
  };
}

function idvOptions(result) {
  const { palette, ...base } = chartOptions();
  const { series } = result;
  const labels = series.map(({ mes }) => mes);
  const cuts = series.flatMap(({ mes, cut }) => cut ? [{ name: 'Corte AjI', xAxis: mes }] : []);
  const values = series.flatMap(({ idvOriginal, idvOptimized, idr }) => [idvOriginal, idvOptimized, idr].filter((value) => value != null));
  const minimum = Math.floor(Math.min(...values) * 100) / 100;
  const maximum = Math.ceil(Math.max(...values) * 100) / 100;
  const axis = axes(palette, labels, (value) => percent(value * 100), minimum - 0.002, maximum + 0.002);
  return {
    ...base, ...axis, grid: { ...base.grid, bottom: 58, left: 70 }, dataZoom: zoom,
    tooltip: { ...axisTooltip, valueFormatter: (value) => percent(value == null ? null : value * 100) },
    xAxis: { ...axis.xAxis, axisLabel: { ...axis.xAxis.axisLabel, formatter: monthLabel } },
    series: [
      { ...marker('Original', ORIGINAL), data: series.map(({ idvOriginal }) => idvOriginal) },
      { ...marker('Otimizado', GREEN), lineStyle: { color: GREEN, width: 2 }, data: series.map(({ idvOptimized }) => idvOptimized) },
      {
        ...marker('IDr', REFERENCE), data: series.map(({ idr }) => idr),
        markLine: { symbol: 'none', silent: true, lineStyle: { color: palette.axisLine, type: 'dotted' },
          label: { color: palette.text, formatter: '{b}', position: 'insideEndTop' }, data: cuts }
      }
    ]
  };
}

const stamp = (date) => Date.parse(`${date}T00:00:00Z`);
const DATE = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });
const ugLabel = (ug) => `UG-${String(ug).padStart(2, '0')}`;

function ganttSeries(name, color, mode, data) {
  const original = mode === 'original';
  return {
    name, type: 'custom', coordinateSystem: 'cartesian2d', encode: { x: [1, 2], y: 0 },
    itemStyle: { color }, data,
    renderItem(params, api) {
      const from = api.coord([api.value(1), api.value(0)]);
      const to = api.coord([api.value(2), api.value(0)]);
      const height = Math.min(15, api.size([0, 1])[1] * 0.45);
      const shape = window.echarts.graphic.clipRectByRect({
        x: from[0], y: from[1] - height / 2 + (original ? -height / 3 : height / 4),
        width: Math.max(2, to[0] - from[0]), height
      }, params.coordSys);
      if (!shape) return null;
      const style = original ? { fill: 'transparent', stroke: color, lineDash: [4, 2], lineWidth: 1.2 } : { fill: color };
      return { type: 'rect', shape, style, emphasis: { style: { stroke: color, lineWidth: 2 } } };
    },
    tooltip: {
      formatter({ value }) {
        const [ug, start, end, type, hours] = value;
        return `${ugLabel(ug)} · ${type} · ${hoursLabel(hours)}\n${name}\n${DATE.format(start)} a ${DATE.format(end - DAY)}`;
      }
    }
  };
}

function ganttOptions(result) {
  const { palette, ...base } = chartOptions();
  const groups = { original: [], optimized: [], fixed: [], unchanged: [] };
  for (const task of result.timeline) {
    for (const ug of task.units) {
      const slot = (event) => [String(ug), stamp(event.inicio), stamp(event.termino) + DAY, event.tipo, event.hdp];
      if (task.moved) groups.original.push(slot(task.before));
      const mode = task.moved ? 'optimized' : task.fixed ? 'fixed' : 'unchanged';
      groups[mode].push(slot(task.after));
    }
  }
  const min = stamp(`${result.series[0].mes}-01`);
  const end = new Date(stamp(`${result.series.at(-1).mes}-01`));
  end.setUTCMonth(end.getUTCMonth() + 1);
  return {
    ...base, grid: { ...base.grid, bottom: 58, left: 72 },
    xAxis: { type: 'time', min, max: end.getTime(),
      axisLabel: { color: palette.text, formatter: (value) => monthLabel(new Date(value).toISOString().slice(0, 7)) },
      splitLine: { show: true, lineStyle: { color: palette.grid } } },
    yAxis: {
      type: 'category', inverse: true, data: result.units.map(String),
      axisLabel: { color: palette.text, formatter: ugLabel }, splitLine: { show: true, lineStyle: { color: palette.grid } }
    },
    tooltip: { trigger: 'item', renderMode: 'richText', confine: true },
    dataZoom: zoom,
    series: [
      ganttSeries('Fixas', FIXED, 'fixed', groups.fixed),
      ganttSeries('Datas mantidas', UNCHANGED, 'unchanged', groups.unchanged),
      ganttSeries('Posição original', ORIGINAL, 'original', groups.original),
      ganttSeries('Posição otimizada', OPTIMIZED, 'optimized', groups.optimized)
    ]
  };
}

export function renderCalendarCharts(charts, result, scenarioName) {
  const render = (chart, options) => {
    const title = chart.getDom().closest('section')?.querySelector('h2')?.textContent;
    options.toolbox.feature.saveAsImage.name = fidChartFilename('Otimizador Manut', title, scenarioName);
    chart.setOption(options, { notMerge: true });
  };
  render(charts.load, loadOptions(result));
  render(charts.idv, idvOptions(result));
  render(charts.gantt, ganttOptions(result));
}
