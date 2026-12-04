import { tooltipChrome, renderTooltipCard, buildAxisTooltipFormatter, buildItemTooltipFormatter } from './chart-tooltip.mjs?v=20261203-1';

/** Retorna cores adequadas ao tema ativo sem alterar a paleta original do dark. */
function getChartPalette() {
  const isLight = document.documentElement.dataset.theme === 'light';
  return {
    text: isLight ? '#36556e' : '#c7d3df',
    muted: isLight ? '#626366' : '#8fa2b3',
    grid: isLight ? '#d9e4ec' : '#173247',
    axis: isLight ? '#9fb6c7' : '#385065',
    tooltip: isLight ? '#ffffff' : '#0b2031',
    tooltipBorder: isLight ? '#9fc4dc' : '#2b506b',
    tooltipText: isLight ? '#18364f' : '#e7eff6',
    panel: isLight ? '#ffffff' : '#0a1b2a',
    blue: isLight ? '#005bac' : '#2d92ee',
    green: isLight ? '#6ebe44' : '#65b43d',
    purple: '#5949c8',
    amber: isLight ? '#f59721' : '#f0a916'
  };
}

const chartInstances = [];

/** Formata números decimais no padrão brasileiro. */
function percent(value) {
  return `${Number(value).toFixed(2).replace('.', ',')}%`;
}

/** Cria o gráfico de linhas de disponibilidade, meta e média CTG. */
export function renderAvailabilityChart(element, data) {
  const palette = getChartPalette();
  const plantLabel = data.label || 'Usina';
  const chart = window.echarts.init(element);
  chart.setOption({
    animationDuration: 650,
    color: [palette.blue, '#cad5df', palette.green],
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', confine: true, isDark: document.documentElement.dataset.theme !== 'light' }),
      formatter: buildAxisTooltipFormatter({
        formatTitle: (m) => `Competência ${m}`,
        formatValue: (v) => percent(v)
      })
    },
    legend: {
      top: 4,
      left: 8,
      itemWidth: 38,
      itemHeight: 2,
      itemGap: 22,
      textStyle: { color: palette.text, fontFamily: 'Barlow Condensed', fontSize: 12 },
      data: [plantLabel, 'Meta', 'Média CTG']
    },
    grid: { top: 62, right: 20, bottom: 28, left: 46 },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: data.months,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: palette.axis } },
      axisLabel: { color: palette.text, fontFamily: 'Barlow Condensed', fontSize: 12, interval: 0 }
    },
    yAxis: {
      type: 'value',
      min: 90,
      max: 100,
      interval: 2,
      axisLabel: { color: palette.text, formatter: '{value}%', fontSize: 11 },
      splitLine: { lineStyle: { color: palette.grid } }
    },
    series: [
      {
        name: plantLabel, type: 'line', data: data.plant, smooth: .18, symbol: 'circle', symbolSize: 7,
        lineStyle: { width: 2 }, itemStyle: { color: palette.blue },
        label: { show: true, position: 'top', distance: 6, color: '#3ca2ff', fontWeight: 600, fontSize: 11, formatter: ({ value }) => percent(value) }
      },
      {
        name: 'Meta', type: 'line', data: data.target, symbol: 'none',
        lineStyle: { width: 1.5, type: 'dashed', color: '#cad5df' }
      },
      {
        name: 'Média CTG', type: 'line', data: data.company, smooth: .18, symbol: 'circle', symbolSize: 6,
        lineStyle: { width: 1.7, color: palette.green }, itemStyle: { color: palette.green }
      }
    ]
  });
  chartInstances.push(chart);
  return chart;
}

/** Cria o gráfico de rosca que distribui paradas por sistema. */
export function renderSystemsChart(element, systems, total) {
  const palette = getChartPalette();
  const displayedSystems = systems.length ? systems : [{ name: 'Sem ocorrências', value: 0 }];
  const colors = [palette.blue, palette.purple, palette.amber, '#6551dc', palette.green];
  const chart = window.echarts.init(element);
  chart.setOption({
    color: colors,
    tooltip: {
      ...tooltipChrome({ trigger: 'item', confine: true, isDark: document.documentElement.dataset.theme !== 'light' }),
      formatter: buildItemTooltipFormatter({
        valueLabel: 'Ocorrências',
        formatValue: (pt) => `${pt.value} (${pt.percent != null ? `${Number(pt.percent).toFixed(1).replace('.', ',')}%` : '0%'})`
      })
    },
    legend: {
      orient: 'vertical', left: '44%', top: 43, itemWidth: 8, itemHeight: 8, itemGap: 12,
      textStyle: { color: palette.text, fontFamily: 'Barlow Condensed', fontSize: 10 },
      formatter: (name) => {
        const item = displayedSystems.find((entry) => entry.name === name);
        const pct = total ? ((item.value / total) * 100).toFixed(1).replace('.', ',') : '0,0';
        return `${name}       ${item.value} (${pct}%)`;
      }
    },
    graphic: [
      { type: 'text', left: '18.4%', top: '44%', style: { text: String(total), fill: palette.text, font: '600 22px Barlow Condensed', textAlign: 'center' } },
      { type: 'text', left: '16.8%', top: '56%', style: { text: 'Total', fill: palette.text, font: '12px Barlow Condensed', textAlign: 'center' } }
    ],
    series: [{
      name: 'Paradas', type: 'pie', radius: ['35%', '53%'], center: ['21%', '54%'], startAngle: 90,
      avoidLabelOverlap: true, label: { show: false }, labelLine: { show: false },
      itemStyle: { borderColor: palette.panel, borderWidth: 1 }, data: displayedSystems
    }]
  });
  chartInstances.push(chart);
  return chart;
}

/** Cria o gráfico horizontal de frequência das causas de parada. */
export function renderCausesChart(element, causes, total) {
  const palette = getChartPalette();
  const chart = window.echarts.init(element);
  const displayedCauses = causes.length ? causes : [{ name: 'Sem ocorrências', value: 0 }];
  const names = displayedCauses.map((item) => item.name);
  const values = displayedCauses.map((item) => item.value);
  chart.setOption({
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: document.documentElement.dataset.theme !== 'light' }),
      formatter: (params) => {
        const pt = Array.isArray(params) ? params[0] : params;
        if (!pt) return '';
        const val = Number(pt.value) || 0;
        const pct = total ? `${((val / total) * 100).toFixed(1).replace('.', ',')}%` : '0,0%';
        return renderTooltipCard({
          title: pt.name || pt.axisValue || '',
          badge: pct,
          rows: [{ label: 'Ocorrências', value: String(val), color: palette.blue }],
          isDark: document.documentElement.dataset.theme !== 'light'
        });
      }
    },
    grid: { top: 35, right: 43, bottom: 10, left: 128 },
    xAxis: { type: 'value', max: Math.max(4, ...values), show: false },
    yAxis: {
      type: 'category', inverse: true, data: names,
      axisTick: { show: false }, axisLine: { lineStyle: { color: palette.axis } },
      axisLabel: { color: palette.text, fontFamily: 'Barlow Condensed', fontSize: 12, margin: 9 }
    },
    series: [{
      type: 'bar', data: values, barWidth: 19,
      itemStyle: { color: palette.blue },
      label: {
        show: true, position: 'right', distance: 12, color: palette.text, fontSize: 11,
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
