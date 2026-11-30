const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const hours = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

/** Agrega somente horas de paradas; TotalHorasAno representa as horas possíveis das UGs. */
export function buildAvailabilityChartData(items, { year = '', plant = '', plantName = '' } = {}) {
  let labels;
  let series;
  let contributions;
  let barsTitle;
  let waterfallTitle;
  if (year && !plant) {
    const plants = new Map();
    items.forEach((item) => {
      const key = String(item.UHE_ID ?? item.UHE);
      if (!plants.has(key)) plants.set(key, { name: item.UHE, values: months.map(() => 0) });
      const entry = plants.get(key);
      months.forEach((month, index) => { entry.values[index] += number(item[month]); });
    });
    labels = months;
    series = [...plants.values()];
    contributions = months.map((_, index) => series.reduce((sum, entry) => sum + entry.values[index], 0));
    barsTitle = `Horas por UHE e mês · ${year}`;
    waterfallTitle = `Composição mensal · ${year}`;
  } else {
    const totals = new Map();
    items.forEach((item) => {
      const key = year ? String(item.UG_ID ?? item.UG) : String(item.ANO);
      if (!totals.has(key)) totals.set(key, { label: year ? item.UG : String(item.ANO), value: 0 });
      totals.get(key).value += number(item.INDISPONIBILIDADE);
    });
    const entries = [...totals.values()];
    if (!year) entries.sort((a, b) => Number(a.label) - Number(b.label));
    labels = entries.map((entry) => entry.label);
    contributions = entries.map((entry) => entry.value);
    series = [{ name: 'Paradas programadas', values: contributions }];
    barsTitle = year ? `Horas por UG · ${plantName} · ${year}` : `Horas por ano · ${plant ? plantName : 'Todas as UHEs'}`;
    waterfallTitle = year ? `Composição por UG · ${year}` : 'Composição por ano · Todos os anos';
  }
  return {
    labels, series, contributions, barsTitle, waterfallTitle,
    totalLabel: year ? `Total ${year}` : 'Total geral',
    total: contributions.reduce((sum, value) => sum + value, 0),
    empty: items.length === 0
  };
}

/** Mantém as duas instâncias, acompanhando filtros, tema e tamanho dos painéis. */
export function createAvailabilityCharts() {
  const barsElement = document.querySelector('#availability-bars');
  const waterfallElement = document.querySelector('#availability-waterfall');
  const section = document.querySelector('.availability-charts');
  const bars = window.echarts.init(barsElement);
  const waterfall = window.echarts.init(waterfallElement);
  let model = null;
  let message = 'Carregando gráficos...';

  function palette() {
    const style = getComputedStyle(document.documentElement);
    const color = (name) => style.getPropertyValue(`--color-${name}`).trim();
    return {
      text: color('on-surface-variant'), grid: color('outline-variant'),
      background: color('surface-container-lowest'), primary: color('primary'),
      colors: [color('primary'), '#6ebe44', '#f59721', '#8875e5', '#2db5ac', '#e67399', '#7997ae', '#b7a34b']
    };
  }

  function draw() {
    const colors = palette();
    [bars, waterfall].forEach((chart) => chart.hideLoading());
    if (!model || model.empty) {
      [barsElement, waterfallElement].forEach((element) => element.setAttribute('aria-label', message));
      [bars, waterfall].forEach((chart) => chart.setOption({
        title: { text: message, left: 'center', top: 'middle', textStyle: { color: colors.text, fontSize: 12, fontWeight: 'normal' } }
      }, true));
      return;
    }
    const base = (labels, legend = false) => ({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      color: colors.colors,
      tooltip: {
        trigger: 'axis', renderMode: 'richText', confine: true,
        axisPointer: { type: 'shadow' }, backgroundColor: colors.background,
        borderColor: colors.grid, textStyle: { color: colors.text, fontSize: 11 },
        valueFormatter: (value) => `${hours.format(value)} h`
      },
      grid: { top: legend ? 52 : 30, left: 12, right: 18, bottom: labels.length > 16 ? 46 : 12, containLabel: true },
      xAxis: {
        type: 'category', data: labels,
        axisTick: { show: false }, axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10, interval: 0, rotate: labels.length > 8 ? 35 : 0, width: 85, overflow: 'truncate' }
      },
      yAxis: {
        type: 'value', name: 'Horas (h)', nameTextStyle: { color: colors.text, fontSize: 10 },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (value) => compact.format(value) },
        splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
      },
      dataZoom: labels.length > 16 ? [
        { type: 'inside', zoomOnMouseWheel: false },
        { type: 'slider', height: 14, bottom: 5, borderColor: colors.grid, textStyle: { color: colors.text } }
      ] : []
    });
    const grouped = model.series.length > 1;
    bars.setOption({
      ...base(model.labels, grouped),
      legend: { show: grouped, type: 'scroll', top: 2, left: 12, right: 12, textStyle: { color: colors.text, fontSize: 10 }, pageTextStyle: { color: colors.text } },
      series: model.series.map((entry) => ({
        name: entry.name, type: 'bar', barMaxWidth: grouped ? 16 : 32,
        data: entry.values, emphasis: { focus: 'series' },
        label: { show: !grouped, position: 'top', color: colors.text, fontSize: 10, formatter: ({ value }) => compact.format(value) },
        itemStyle: { borderRadius: [3, 3, 0, 0] }
      }))
    }, true);

    let cumulative = 0;
    const offsets = model.contributions.map((value) => {
      const previous = cumulative;
      cumulative += value;
      return Math.min(previous, cumulative);
    });
    offsets.push(Math.min(0, model.total));
    const contributions = [...model.contributions, model.total];
    const labels = [...model.labels, model.totalLabel];
    const waterfallOptions = base(labels);
    waterfallOptions.tooltip.formatter = (params) => {
      const index = params[0].dataIndex;
      const accumulated = index === model.contributions.length ? model.total : offsets[index] + Math.max(0, contributions[index]);
      return `${labels[index]}\nHoras: ${hours.format(contributions[index])} h\nAcumulado: ${hours.format(accumulated)} h`;
    };
    waterfall.setOption({
      ...waterfallOptions,
      series: [
        { name: 'Base', type: 'bar', stack: 'total', silent: true, data: offsets, itemStyle: { color: 'transparent' }, emphasis: { disabled: true }, tooltip: { show: false } },
        {
          name: 'Horas de paradas', type: 'bar', stack: 'total', barMaxWidth: 32,
          data: contributions.map((value, index) => ({ value: Math.abs(value), itemStyle: { color: index === contributions.length - 1 ? colors.primary : '#6ebe44' } })),
          label: {
            show: true, position: 'top', color: colors.text, fontSize: 10,
            formatter: ({ dataIndex }) => labels.length > 8 && waterfallElement.clientWidth < 480 && dataIndex < contributions.length - 1
              ? '' : compact.format(contributions[dataIndex])
          }
        }
      ]
    }, true);
    barsElement.setAttribute('aria-label', `${model.barsTitle}. Total: ${hours.format(model.total)} horas.`);
    waterfallElement.setAttribute('aria-label', `${model.waterfallTitle}. ${model.labels.map((label, index) => `${label}: ${hours.format(model.contributions[index])} h`).join('; ')}. Total: ${hours.format(model.total)} horas.`);
  }

  let resizeRaf = 0;
  function resize() {
    if (resizeRaf) return;
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      if (barsElement.clientWidth && barsElement.clientHeight) bars.resize();
      if (waterfallElement.clientWidth && waterfallElement.clientHeight) waterfall.resize();
    });
  }
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    observer.observe(barsElement);
    observer.observe(waterfallElement);
  } else {
    window.addEventListener('resize', resize, { passive: true });
  }
  window.addEventListener('themechange', draw);

  return {
    resize,
    render(data) {
      model = data;
      message = 'Nenhum registro para os filtros selecionados.';
      section.setAttribute('aria-busy', 'false');
      document.querySelector('#availability-bars-title').textContent = data.barsTitle;
      document.querySelector('#availability-waterfall-title').textContent = data.waterfallTitle;
      document.querySelector('#availability-charts-total').textContent = data.empty ? '' : `${hours.format(data.total)} h`;
      draw();
    },
    showLoading() {
      model = null;
      message = 'Carregando gráficos...';
      section.setAttribute('aria-busy', 'true');
      document.querySelector('#availability-charts-total').textContent = '';
      draw();
    },
    showError() {
      model = null;
      message = 'Não foi possível carregar os gráficos.';
      section.setAttribute('aria-busy', 'false');
      draw();
    }
  };
}

/**
 * Gráficos regulatórios ONS da tela Paradas Programadas:
 * 1) Horas programadas por mês e tipo (MOD / MPP / Outras / Expurgadas ONS)
 * 2) Horas por usina (HDP Líquido vs Expurgo ONS) em barras horizontais empilhadas
 */
export function createAvailabilityAnalyticsCharts() {
  const byTypeEl = document.querySelector('#availability-by-type');
  const byPlantEl = document.querySelector('#availability-by-plant');
  const section = document.querySelector('.availability-ons-charts');
  if (!byTypeEl || !byPlantEl) {
    return { render() {}, showLoading() {}, showError() {}, resize() {} };
  }
  const byType = window.echarts.init(byTypeEl);
  const byPlant = window.echarts.init(byPlantEl);
  let analytics = null;
  let message = 'Carregando análise ONS...';

  function palette() {
    const style = getComputedStyle(document.documentElement);
    const color = (name) => style.getPropertyValue(`--color-${name}`).trim();
    return {
      text: color('on-surface-variant'),
      grid: color('outline-variant'),
      background: color('surface-container-lowest'),
      primary: color('primary') || '#2989d8'
    };
  }

  function drawEmpty(chart, el, text) {
    el.setAttribute('aria-label', text);
    chart.setOption({
      title: { text, left: 'center', top: 'middle', textStyle: { color: palette().text, fontSize: 12, fontWeight: 'normal' } }
    }, true);
  }

  function draw() {
    const colors = palette();
    if (!analytics || (!analytics.porMes?.length && !analytics.porUsina?.length)) {
      drawEmpty(byType, byTypeEl, message);
      drawEmpty(byPlant, byPlantEl, message);
      return;
    }

    const meses = analytics.porMes || [];
    if (!meses.length) {
      drawEmpty(byType, byTypeEl, 'Sem eventos no período.');
    } else {
      byType.setOption({
        animationDuration: 350,
        textStyle: { fontFamily: 'Inter, sans-serif' },
        tooltip: {
          trigger: 'axis', confine: true, axisPointer: { type: 'shadow' },
          backgroundColor: colors.background, borderColor: colors.grid,
          textStyle: { color: colors.text, fontSize: 11 },
          valueFormatter: (v) => `${hours.format(v)} h`
        },
        legend: { top: 2, left: 10, right: 10, type: 'scroll', textStyle: { color: colors.text, fontSize: 10 } },
        grid: { top: 44, left: 12, right: 16, bottom: meses.length > 14 ? 42 : 12, containLabel: true },
        xAxis: {
          type: 'category',
          data: meses.map((m) => m.label),
          axisLine: { lineStyle: { color: colors.grid } },
          axisLabel: { color: colors.text, fontSize: 10, rotate: meses.length > 10 ? 35 : 0 }
        },
        yAxis: {
          type: 'value', name: 'Horas (h)', nameTextStyle: { color: colors.text, fontSize: 10 },
          axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compact.format(v) },
          splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
        },
        dataZoom: meses.length > 14 ? [{ type: 'inside', zoomOnMouseWheel: false }, { type: 'slider', height: 14, bottom: 4 }] : [],
        series: [
          { name: 'MOD (HDP)', type: 'bar', stack: 'ons', barMaxWidth: 26, itemStyle: { color: colors.primary }, data: meses.map((m) => m.mod) },
          { name: 'MPP (HDP)', type: 'bar', stack: 'ons', barMaxWidth: 26, itemStyle: { color: '#6ebe44' }, data: meses.map((m) => m.mpp) },
          { name: 'Outras (HDP)', type: 'bar', stack: 'ons', barMaxWidth: 26, itemStyle: { color: '#f59721' }, data: meses.map((m) => m.outras) },
          { name: 'Expurgadas ONS', type: 'bar', stack: 'ons', barMaxWidth: 26, itemStyle: { color: '#2db5ac', borderRadius: [3, 3, 0, 0] }, data: meses.map((m) => m.expurgo) }
        ]
      }, true);
      byTypeEl.setAttribute('aria-label', `Horas programadas por mês e tipo (${meses.length} meses).`);
    }

    const usinas = [...(analytics.porUsina || [])].slice(0, 14).reverse();
    if (!usinas.length) {
      drawEmpty(byPlant, byPlantEl, 'Sem horas por usina no período.');
    } else {
      byPlant.setOption({
        animationDuration: 350,
        textStyle: { fontFamily: 'Inter, sans-serif' },
        tooltip: {
          trigger: 'axis', confine: true, axisPointer: { type: 'shadow' },
          backgroundColor: colors.background, borderColor: colors.grid,
          textStyle: { color: colors.text, fontSize: 11 },
          valueFormatter: (v) => `${hours.format(v)} h`
        },
        legend: { top: 2, left: 10, right: 10, textStyle: { color: colors.text, fontSize: 10 } },
        grid: { top: 40, left: 12, right: 20, bottom: 10, containLabel: true },
        xAxis: {
          type: 'value', name: 'Horas (h)', nameTextStyle: { color: colors.text, fontSize: 10 },
          axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compact.format(v) },
          splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
        },
        yAxis: {
          type: 'category',
          data: usinas.map((u) => u.usina),
          axisLine: { lineStyle: { color: colors.grid } },
          axisLabel: { color: colors.text, fontSize: 10, width: 110, overflow: 'truncate' }
        },
        series: [
          { name: 'HDP Líquido', type: 'bar', stack: 'uhe', barMaxWidth: 18, itemStyle: { color: colors.primary }, data: usinas.map((u) => u.hdpLiquido) },
          { name: 'Expurgo ONS', type: 'bar', stack: 'uhe', barMaxWidth: 18, itemStyle: { color: '#2db5ac', borderRadius: [0, 3, 3, 0] }, data: usinas.map((u) => u.expurgo) }
        ]
      }, true);
      byPlantEl.setAttribute('aria-label', `Horas por usina: HDP líquido vs Expurgo ONS (${usinas.length} usinas).`);
    }
  }

  let resizeRaf = 0;
  function resize() {
    if (resizeRaf) return;
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      if (byTypeEl.clientWidth && byTypeEl.clientHeight) byType.resize();
      if (byPlantEl.clientWidth && byPlantEl.clientHeight) byPlant.resize();
    });
  }
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    observer.observe(byTypeEl);
    observer.observe(byPlantEl);
  } else {
    window.addEventListener('resize', resize, { passive: true });
  }
  window.addEventListener('themechange', draw);

  return {
    resize,
    render(data) {
      analytics = data;
      message = 'Nenhum evento programado encontrado para os filtros selecionados.';
      section?.setAttribute('aria-busy', 'false');
      draw();
    },
    showLoading() {
      analytics = null;
      message = 'Carregando análise ONS...';
      section?.setAttribute('aria-busy', 'true');
      draw();
    },
    showError() {
      analytics = null;
      message = 'Não foi possível carregar a análise ONS.';
      section?.setAttribute('aria-busy', 'false');
      draw();
    }
  };
}
