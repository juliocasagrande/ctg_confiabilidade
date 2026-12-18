import { moverMes } from './fid-engine.mjs';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import { fidChartFilename } from './fid-chart-filename.mjs';

const BR2 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const BR1 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const BR0 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const FONT_FAMILY = 'Inter, "Segoe UI", sans-serif';
const DATA_LABEL_FONT_SIZE = 12;
const THEME = {
  base: '#2563EB', deterministic: '#F97316', alternative: '#10B981', cvar: '#EF4444',
  gsu: '#8B5CF6', hdp: '#06B6D4', idr: '#9F1239'
};

export const decimal = (value) => value == null ? '—' : BR2.format(value);
export const hoursLabel = (value) => `${BR1.format(value)} h`;
export const percent = (value) => value == null ? '—' : `${decimal(value)}%`;
export const money = (value) => value == null ? '—' : `R$ ${decimal(value)} mi`;
export const monthLabel = (mes) => MONTH.format(new Date(`${mes}-01T00:00:00Z`)).replace('.', '');

function getPalette() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  return {
    dark,
    text: dark ? (c('on-surface-variant') || '#b6c6d6') : '#5a7184',
    legendText: dark ? (c('on-surface') || '#dce7f2') : '#3c566b',
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : '#e2e9f0',
    axisLine: dark ? 'rgba(148, 173, 198, 0.35)' : '#8da0b2',
    exportBg: dark ? (c('surface-container-lowest') || '#0b0f12') : '#ffffff',
    history: dark ? '#dce7f2' : '#0f2940',
    zoomFiller: dark ? 'rgba(62, 180, 228, 0.22)' : 'rgba(167, 197, 232, 0.35)',
    zoomBorder: dark ? 'rgba(148, 173, 198, 0.35)' : '#cbd8e6',
    zoomBg: dark ? 'rgba(255, 255, 255, 0.04)' : '#f4f7fb'
  };
}

export function chartOptions() {
  const p = getPalette();
  return {
    backgroundColor: 'transparent',
    animation: false,
    aria: { enabled: true },
    textStyle: { color: p.text, fontFamily: FONT_FAMILY },
    legend: {
      type: 'scroll',
      top: 4,
      left: 'center',
      itemWidth: 14,
      itemHeight: 9,
      itemGap: 12,
      textStyle: { color: p.legendText, fontSize: 11.5, fontFamily: FONT_FAMILY },
      pageTextStyle: { color: p.text, fontSize: 11, fontFamily: FONT_FAMILY }
    },
    toolbox: {
      right: 10,
      top: 2,
      iconStyle: { borderColor: p.text },
      emphasis: { iconStyle: { borderColor: THEME.base } },
      feature: {
        saveAsImage: {
          title: 'Salvar PNG',
          backgroundColor: p.exportBg,
          pixelRatio: 2
        }
      }
    },
    grid: { top: 44, left: 60, right: 20, bottom: 34 },
    palette: p
  };
}

export function axes(p, labels, format, min = undefined, max = undefined) {
  const axisLabel = { color: p.text, fontSize: 11, fontFamily: FONT_FAMILY, hideOverlap: true };
  return {
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { lineStyle: { color: p.axisLine } },
      axisLabel
    },
    yAxis: {
      type: 'value',
      min,
      max,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { ...axisLabel, formatter: format },
      splitLine: { lineStyle: { color: p.grid } }
    }
  };
}

function line(name, data, color, extra = {}) {
  return {
    name, type: 'line', data, showSymbol: false, itemStyle: { color },
    lineStyle: { color, width: 2 }, ...extra
  };
}

function band(name, lower, upper, color) {
  return [
    line(`${name} · limite inferior`, lower, 'transparent', {
      stack: name, stackStrategy: 'all', silent: true, tooltip: { show: false }, lineStyle: { opacity: 0 }
    }),
    line(name, upper.map((value, i) => value == null ? null : value - lower[i]), color, {
      stack: name, stackStrategy: 'all', silent: true, tooltip: { show: false }, lineStyle: { opacity: 0 }, areaStyle: { color }
    })
  ];
}

function fan(suite, metric) {
  const { palette: p, ...options } = chartOptions();
  const base = suite.analyses[0];
  const alt = suite.analyses[suite.activeIndex];
  const hist = suite.historico_mensal;
  const idv = metric === 'idv';
  const metricBadge = metric === 'idv' ? 'IDv' : (metric === 'teip' ? 'TEIP' : 'TEIFa');
  const months = [];
  for (let mes = hist[0].mes; mes <= base.projecao.at(-1).mes; mes = moverMes(mes, 1)) months.push(mes);
  const baseRows = new Map(base.projecao.map((row) => [row.mes, row]));
  const reference = months.map((mes) => (baseRows.get(mes)?.idr ?? suite.idr) * 100);
  const real = new Map(hist.map((row) => [row.mes, row[metric] * 100]));
  const alternative = new Map(alt.projecao.map((row) => [row.mes, (idv ? row.p50 : row[metric].p50) * 100]));
  const originalCalendar = new Map((suite.calendarOriginal?.projecao ?? []).map((row) => [row.mes, (idv ? row.p50 : row[metric].p50) * 100]));
  const baseMetric = (key) => months.map((mes) => {
    const row = baseRows.get(mes);
    return row ? (idv ? row[key] : row[metric][key]) * 100 : null;
  });
  const p05 = baseMetric('p05');
  const p25 = baseMetric('p25');
  const p50 = baseMetric('p50');
  const p75 = baseMetric('p75');
  const p90 = baseMetric('p90');
  const cvar = baseMetric('cvar95');
  const det = months.map((mes) => baseRows.has(mes) ? baseRows.get(mes).det * 100 : null);
  const lastHistory = months.indexOf(suite.ultimo_mes_real);
  const joined = (data) => data.map((value, i) => i === lastHistory ? real.get(months[i]) : value);
  const markers = new Map(Object.entries(base.financeiro.aji).map(([cycle, { mes }]) => [mes, cycle]));
  const overlays = [
    line('Histórico ONS', months.map((mes) => real.get(mes) ?? null), p.history, { z: 5 }),
    line('P50 Base', joined(p50), THEME.base, { z: 5 }),
    line('CVaR 95% Base', cvar, THEME.cvar, { lineStyle: { color: THEME.cvar, type: 'dashed', width: 1.8 }, z: 5 })
  ];
  if (idv) {
    overlays.push(line('Catálogo Determinístico', joined(det), THEME.deterministic, { z: 5 }));
    overlays.push(line('IDr', reference, THEME.idr, {
      silent: true, lineStyle: { color: THEME.idr, type: 'dashed', width: 1.6 },
      endLabel: {
        show: true,
        formatter: `IDr ${percent(reference.at(-1))}`,
        color: THEME.idr,
        fontSize: DATA_LABEL_FONT_SIZE,
        fontWeight: 600,
        fontFamily: FONT_FAMILY,
        distance: 8
      },
      z: 6
    }));
    if (markers.size) {
      overlays.push({
        name: 'Corte AjI', type: 'scatter', symbol: 'diamond', symbolSize: 10,
        data: months.map((mes, index) => markers.has(mes) ? p50[index] : null), itemStyle: { color: THEME.gsu }, z: 7
      });
    }
  }
  if (suite.activeIndex !== 0) {
    overlays.push(line('P50 Contrafactual', joined(months.map((mes) => alternative.get(mes) ?? null)), THEME.alternative, { z: 6 }));
  }
  if (originalCalendar.size) {
    overlays.push(line('P50 Calendário Original', joined(months.map((mes) => originalCalendar.get(mes) ?? null)), '#a86c37', {
      lineStyle: { color: '#a86c37', type: 'dashed', width: 2 }, z: 6
    }));
  }
  const selected = [...p05, ...p90, ...cvar, ...real.values(), ...alternative.values(), ...originalCalendar.values()];
  if (idv) selected.push(...det, ...reference);
  const values = selected.filter((value) => Number.isFinite(value));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const step = Math.max((max - min) * 0.12, 0.1);
  return {
    ...options,
    grid: { top: 46, left: 62, right: idv ? 94 : 22, bottom: 58 },
    ...axes(p, months, percent, Math.max(0, min - step), Math.min(100, max + step)),
    xAxis: {
      type: 'category',
      data: months,
      boundaryGap: false,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { lineStyle: { color: p.axisLine } },
      axisLabel: { formatter: monthLabel, hideOverlap: true, color: p.text, fontSize: 11, fontFamily: FONT_FAMILY }
    },
    dataZoom: [
      { type: 'inside', filterMode: 'none', zoomOnMouseWheel: 'ctrl', moveOnMouseMove: true },
      {
        type: 'slider',
        height: 18,
        bottom: 8,
        filterMode: 'none',
        backgroundColor: p.zoomBg,
        borderColor: p.zoomBorder,
        fillerColor: p.zoomFiller,
        textStyle: { color: p.text, fontSize: 10, fontFamily: FONT_FAMILY }
      }
    ],
    legend: { ...options.legend, right: 42, data: ['P05–P90', 'P25–P75', ...overlays.map(({ name }) => name)] },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', confine: true, maxWidth: 340, isDark: p.dark }),
      formatter(items) {
        const list = Array.isArray(items) ? items : [items];
        const index = list[0]?.dataIndex;
        const mes = months[index];
        if (!mes) return '';
        const rows = [];
        if (real.has(mes)) {
          rows.push({ label: 'Histórico ONS', value: percent(real.get(mes)), color: p.history });
        }
        if (baseRows.has(mes)) {
          rows.push({ label: 'P50 Base', value: percent(p50[index]), color: THEME.base });
          if (suite.activeIndex) {
            rows.push({ label: 'P50 Contrafactual', value: percent(alternative.get(mes)), color: THEME.alternative });
          }
          if (originalCalendar.has(mes)) {
            rows.push({ label: 'P50 Calendário Original', value: percent(originalCalendar.get(mes)), color: '#a86c37' });
          }
          rows.push({ label: 'CVaR 95% Base', value: percent(cvar[index]), color: THEME.cvar });
          if (idv) {
            rows.push({ label: 'Catálogo Determinístico', value: percent(det[index]), color: THEME.deterministic });
          }
          rows.push(
            { label: 'Faixa P25–P75', value: `${percent(p25[index])} – ${percent(p75[index])}`, color: 'rgba(37,99,235,0.65)', muted: true },
            { label: 'Faixa P05–P90', value: `${percent(p05[index])} – ${percent(p90[index])}`, color: 'rgba(37,99,235,0.35)', muted: true }
          );
        }
        if (idv) {
          rows.push({ label: 'IDr (referência)', value: percent(reference[index]), color: THEME.idr, muted: true });
        }
        const note = idv && markers.has(mes) ? `Corte AjI · Ciclo ${markers.get(mes)}` : '';
        return renderTooltipCard({
          title: monthLabel(mes),
          badge: metricBadge,
          rows,
          note,
          isDark: p.dark
        });
      }
    },
    series: [
      ...band('P05–P90', p05, p90, 'rgba(37,99,235,0.14)'),
      ...band('P25–P75', p25, p75, 'rgba(37,99,235,0.25)'),
      ...overlays
    ]
  };
}

function annualHistory(suite) {
  const { palette: p, ...options } = chartOptions();
  const data = suite.historico_anual_forcadas.filter(({ ano }) => ano >= 2020);
  const sums = data.map(({ hdf, hedf }) => hdf + hedf);
  return {
    ...options,
    ...axes(p, data.map(({ ano }) => ano), (value) => `${BR0.format(value)} h`),
    grid: { top: 46, left: 68, right: 18, bottom: 32 },
    legend: { ...options.legend, right: 42, data: ['HDF', 'HEDF'] },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter(items) {
        const list = Array.isArray(items) ? items : [items];
        const year = data[list[0]?.dataIndex];
        if (!year) return '';
        const total = year.hdf + year.hedf;
        const hedfShare = total > 0 ? `(${BR0.format((year.hedf / total) * 100)}%)` : '';
        return renderTooltipCard({
          title: String(year.ano),
          badge: 'Horas forçadas',
          rows: [
            { label: 'HDF', value: hoursLabel(year.hdf), color: THEME.base },
            { label: 'HEDF', value: hoursLabel(year.hedf), delta: hedfShare, color: THEME.deterministic }
          ],
          summary: { label: 'Total anual', value: hoursLabel(total) },
          isDark: p.dark
        });
      }
    },
    series: [
      {
        name: 'HDF',
        type: 'bar',
        stack: 'forcadas',
        barMaxWidth: 42,
        data: data.map(({ hdf }) => hdf),
        itemStyle: { color: THEME.base }
      },
      {
        name: 'HEDF',
        type: 'bar',
        stack: 'forcadas',
        barMaxWidth: 42,
        data: data.map(({ hedf }) => hedf),
        itemStyle: { color: THEME.deterministic, borderRadius: [3, 3, 0, 0] },
        label: {
          show: true,
          position: 'inside',
          color: '#111827',
          fontSize: DATA_LABEL_FONT_SIZE,
          fontWeight: 600,
          fontFamily: FONT_FAMILY,
          formatter({ dataIndex, value }) {
            const share = sums[dataIndex] ? value / sums[dataIndex] : 0;
            return share > 0.15 ? `${BR0.format(share * 100)}%` : '';
          }
        }
      },
      {
        name: 'Total',
        type: 'scatter',
        data: sums,
        silent: true,
        symbolSize: 1,
        itemStyle: { color: 'transparent' },
        label: {
          show: true,
          position: 'top',
          color: p.legendText,
          fontSize: DATA_LABEL_FONT_SIZE,
          fontWeight: 600,
          fontFamily: FONT_FAMILY,
          formatter: ({ value }) => BR0.format(value)
        }
      }
    ]
  };
}

function driverColors(name) {
  if (name.startsWith('HEDF')) return THEME.deterministic;
  if (name.startsWith('Falhas Severas')) return THEME.cvar;
  if (name.startsWith('Falha GSU')) return THEME.gsu;
  return name.includes('HDP') ? THEME.hdp : THEME.base;
}

function drivers(current) {
  const { palette: p, ...options } = chartOptions();
  const rows = current.drivers_variancia;
  const labelWidth = 120;
  const labelMargin = 8;
  return {
    ...options,
    legend: { show: false },
    grid: { left: 10 + labelWidth + labelMargin, right: 54, top: 26, bottom: 28 },
    xAxis: {
      type: 'value',
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { lineStyle: { color: p.axisLine } },
      axisLabel: { formatter: '{value}%', hideOverlap: true, color: p.text, fontSize: 11, fontFamily: FONT_FAMILY },
      splitLine: { lineStyle: { color: p.grid } }
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: rows.map(({ fator }) => fator),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { show: false },
      axisLabel: {
        width: labelWidth, margin: labelMargin, overflow: 'break', lineHeight: 14,
        color: p.legendText, fontSize: 11, fontFamily: FONT_FAMILY
      }
    },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter(items) {
        const list = Array.isArray(items) ? items : [items];
        const item = rows[list[0]?.dataIndex];
        if (!item) return '';
        const color = driverColors(item.fator);
        return renderTooltipCard({
          title: item.fator,
          badge: 'Spearman',
          accentColor: color,
          rows: [
            { label: 'Peso na variância', value: percent(item.peso_pct), color },
            { label: 'Correlação (ρ)', value: decimal(item.spearman), muted: true }
          ],
          isDark: p.dark
        });
      }
    },
    series: [{
      type: 'bar',
      barMaxWidth: 20,
      data: rows.map(({ fator, peso_pct }) => ({
        value: peso_pct,
        itemStyle: { color: driverColors(fator), borderRadius: [0, 4, 4, 0] }
      })),
      label: {
        show: true,
        position: 'right',
        formatter: ({ value }) => `${BR1.format(value)}%`,
        color: p.legendText,
        fontSize: DATA_LABEL_FONT_SIZE,
        fontWeight: 600,
        fontFamily: FONT_FAMILY
      }
    }]
  };
}

function histogram(suite, selectedPeriod = null) {
  const { palette: p, ...options } = chartOptions();
  const base = suite.analyses[0].financeiro;
  const active = suite.analyses[suite.activeIndex || 2].financeiro;
  const allCycles = Object.keys(base.aji || {}).sort();
  const chosen = selectedPeriod && base.aji[selectedPeriod] ? selectedPeriod : allCycles.at(-1);
  const first = allCycles[0];
  const second = chosen;
  const tag = (key) => {
    const st = base.aji[key]?.status;
    if (st === 'PROJETADO_IPCA') return `${key} [IPCA]`;
    if (base.aji[key]?.flag_projetado) return `${key} [FCST]`;
    return key;
  };
  const series = [first && { name: `${tag(first)} Base`, chart: base.aji[first]?.histograma, color: THEME.base }];
  if (second && second !== first) series.push({ name: `${tag(second)} Base`, chart: base.aji[second]?.histograma, color: THEME.deterministic });
  if (second) series.push({ name: `${tag(second)} Contrafactual`, chart: active.aji[second]?.histograma, color: THEME.alternative });
  const usable = series.filter((item) => item?.chart);
  const empty = {
    ...options,
    legend: { show: false },
    toolbox: { show: false },
    title: {
      text: 'Sem ciclo completo no horizonte',
      left: 'center',
      top: 'middle',
      textStyle: { color: p.text, fontSize: 13, fontWeight: 500, fontFamily: FONT_FAMILY }
    }
  };
  if (!usable.length) return empty;
  const centers = usable[0].chart.centers;
  const width = centers[1] - centers[0];
  const colorByName = new Map(usable.map(({ name, color }) => [name, color]));
  const plot = usable.map(({ name, chart, color }) => ({
    name,
    type: 'custom',
    itemStyle: { color, opacity: 0.46 },
    encode: { x: 0, y: 1 },
    data: chart.centers.map((center, i) => [center, chart.probabilities[i]]),
    renderItem(params, api) {
      const left = api.coord([api.value(0) - width / 2, 0]);
      const right = api.coord([api.value(0) + width / 2, api.value(1)]);
      const shape = window.echarts.graphic.clipRectByRect({
        x: left[0], y: right[1], width: right[0] - left[0], height: left[1] - right[1]
      }, params.coordSys);
      return shape && { type: 'rect', shape, style: { fill: color, opacity: 0.46 } };
    }
  }));
  plot.push({
    type: 'scatter',
    data: [],
    silent: true,
    markLine: {
      symbol: 'none',
      lineStyle: { color: THEME.idr, type: 'dashed', width: 1.5 },
      label: {
        show: true,
        position: 'insideEndTop',
        distance: 5,
        formatter: 'Limite Ônus / Bônus',
        color: p.legendText,
        fontSize: DATA_LABEL_FONT_SIZE,
        fontWeight: 600,
        fontFamily: FONT_FAMILY
      },
      data: [{ xAxis: 0 }]
    }
  });
  return {
    ...options,
    grid: { top: 46, left: 56, right: 20, bottom: 48 },
    legend: { ...options.legend, right: 42, data: usable.map(({ name }) => name) },
    xAxis: {
      type: 'value',
      min: centers[0] - width / 2,
      max: centers.at(-1) + width / 2,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisTick: { lineStyle: { color: p.axisLine } },
      axisLabel: {
        hideOverlap: true,
        color: p.text,
        fontSize: 11,
        fontFamily: FONT_FAMILY,
        formatter: (value) => `${BR1.format(value)}%`
      },
      name: '% do GAG',
      nameLocation: 'middle',
      nameGap: 28,
      nameTextStyle: { color: p.text, fontSize: 11, fontWeight: 600, fontFamily: FONT_FAMILY }
    },
    yAxis: {
      type: 'value',
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { formatter: '{value}%', color: p.text, fontSize: 11, fontFamily: FONT_FAMILY },
      splitLine: { lineStyle: { color: p.grid } }
    },
    tooltip: {
      ...tooltipChrome({ trigger: 'item', confine: true, isDark: p.dark }),
      formatter({ value, seriesName }) {
        const color = colorByName.get(seriesName) || THEME.base;
        return renderTooltipCard({
          title: seriesName,
          badge: 'AjI (RAG)',
          accentColor: color,
          rows: [
            { label: 'Impacto no GAG', value: percent(value[0]), color },
            { label: 'Trajetórias', value: percent(value[1]), muted: true }
          ],
          isDark: p.dark
        });
      }
    },
    series: plot
  };
}

function comparison(suite, selectedPeriod = null) {
  const { palette: p, ...options } = chartOptions();
  const available = Object.keys(suite.analyses[0].financeiro.aji || {}).sort();
  const cycle = (selectedPeriod && suite.analyses[0].financeiro.aji[selectedPeriod]) ? selectedPeriod : available.at(-1);
  const entries = suite.analyses.slice(0, 3).map(({ financeiro }) => financeiro.aji[cycle]);
  const status = entries[0]?.status;
  const tag = status === 'PROJETADO_IPCA' ? ' [IPCA HIST.]' : (entries[0]?.flag_projetado ? ' [PROJETADO]' : '');
  const cycleBadge = cycle ? `${cycle}${tag} · R$ mi` : 'R$ mi';
  const first = 'Média esperada';
  const last = 'Proteção na cauda (CVaR 5%)';
  return {
    ...options,
    ...axes(p, ['Caso-Base', 'Ação A', 'Ação B'], (value) => BR1.format(value)),
    grid: { top: 46, left: 58, right: 20, bottom: 32 },
    legend: { ...options.legend, right: 42, data: [first, last] },
    title: cycle ? {
      text: cycleBadge,
      top: 7,
      left: 10,
      textStyle: { fontSize: 11, fontWeight: 600, color: p.text, fontFamily: FONT_FAMILY }
    } : undefined,
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter(items) {
        const list = Array.isArray(items) ? items : [items];
        if (!list.length) return '';
        const rows = list.map((pt) => ({
          label: pt.seriesName,
          value: money(pt.value),
          color: typeof pt.color === 'string' ? pt.color : ''
        }));
        return renderTooltipCard({
          title: list[0].axisValue || '',
          badge: cycle ? `${cycle} · R$ mi` : 'R$ mi',
          rows,
          isDark: p.dark
        });
      }
    },
    series: [
      {
        name: first,
        type: 'bar',
        barMaxWidth: 34,
        itemStyle: { color: THEME.base, borderRadius: [4, 4, 0, 0] },
        data: entries.map((entry) => entry?.receita_media_mi ?? null)
      },
      {
        name: last,
        type: 'bar',
        barMaxWidth: 34,
        itemStyle: { color: THEME.alternative, borderRadius: [4, 4, 0, 0] },
        data: entries.map((entry) => entry?.receita_cvar5_mi ?? null)
      }
    ]
  };
}

export function renderStochasticCharts(charts, suite, metric, eligibleAji, scenarioName, onlyFan = false, selectedPeriod = null) {
  const render = (chart, options, title) => {
    const download = options.toolbox?.feature?.saveAsImage;
    if (download) {
      const label = title ?? chart.getDom().closest('section')?.querySelector('h2')?.textContent;
      download.name = fidChartFilename('Análise Estocástica', label, scenarioName);
    }
    chart.setOption(options, { notMerge: true });
  };
  const metricName = { idv: 'IDv(%)', teip: 'TEIP(%)', teifa: 'TEIFa(%)' };
  render(charts.fan, fan(suite, metric), metricName[metric]);
  if (onlyFan) return;
  render(charts.history, annualHistory(suite));
  render(charts.drivers, drivers(suite.analyses[suite.activeIndex]));
  if (eligibleAji) {
    render(charts.distribution, histogram(suite, selectedPeriod));
    render(charts.comparison, comparison(suite, selectedPeriod));
  }
}
