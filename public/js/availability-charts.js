const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const hoursFmt = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dec1Fmt = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const intFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const compactFmt = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

function escapeAvailHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function renderAvailTooltipCard({ title = '', subtitle = '', rows = [], summary = null }) {
  const dark = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark';
  const bg = dark ? '#132231' : '#ffffff';
  const hdr = dark ? 'rgba(62, 180, 228, 0.08)' : '#f4f8fc';
  const div = dark ? 'rgba(148, 173, 198, 0.2)' : '#e5eef6';
  const ttl = dark ? '#eaf2fa' : '#0f2940';
  const mut = dark ? '#9db4c8' : '#556e83';
  const val = dark ? '#ffffff' : '#0a2238';
  return `<div style="font-family:Inter,'Segoe UI',sans-serif;background:${bg};">
    <div style="padding:8px 11px 7px;background:${hdr};border-bottom:1px solid ${div};">
      <strong style="font-size:12px;font-weight:700;color:${ttl};">${escapeAvailHtml(title)}</strong>
      ${subtitle ? `<div style="margin-top:2px;font-size:11px;color:${mut};">${escapeAvailHtml(subtitle)}</div>` : ''}
    </div>
    <div style="padding:7px 11px;display:flex;flex-direction:column;gap:4px;">
      ${rows.map((r) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11.5px;">
        <span style="display:inline-flex;align-items:center;gap:6px;color:${ttl};">
          ${r.color ? `<span style="width:8px;height:8px;border-radius:50%;background:${escapeAvailHtml(r.color)};display:inline-block;flex:none;"></span>` : ''}
          <span>${escapeAvailHtml(r.label)}</span>
        </span>
        <strong style="font-weight:700;font-variant-numeric:tabular-nums;color:${val};">${escapeAvailHtml(r.value)}</strong>
      </div>`).join('')}
    </div>
    ${summary ? `<div style="padding:6px 11px;border-top:1px solid ${div};background:${hdr};display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:11.5px;">
      <span style="font-weight:600;color:${mut};">${escapeAvailHtml(summary.label)}</span>
      <strong style="font-weight:700;font-variant-numeric:tabular-nums;color:${ttl};">${escapeAvailHtml(summary.value)}</strong>
    </div>` : ''}
  </div>`;
}

function availTooltipOptions(colors, extra = {}) {
  const dark = typeof document !== 'undefined' && document.documentElement?.dataset?.theme === 'dark';
  return {
    trigger: 'axis',
    renderMode: 'html',
    confine: true,
    padding: 0,
    axisPointer: { type: 'shadow' },
    backgroundColor: dark ? '#132231' : colors.background,
    borderColor: dark ? '#2d465e' : colors.grid,
    borderWidth: 1,
    textStyle: { color: colors.text, fontSize: 11.5, fontFamily: 'Inter, sans-serif' },
    extraCssText: 'border-radius:10px;box-shadow:0 12px 28px rgba(6,36,61,0.16);overflow:hidden;min-width:195px;',
    ...extra
  };
}

function number(value) {
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}

/**
 * Mantido por compatibilidade com testes unitários existentes (tests/availability-charts.test.js).
 * Agrega somente horas de paradas; TotalHorasAno representa as horas possíveis das UGs.
 */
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

/** Constrói modelo de cascata unificado a partir do payload de Análise de Paradas. */
export function buildStoppageWaterfallModel(data, mode = 'month') {
  if (!data) return { labels: [], values: [], total: 0, totalLabel: 'Total', title: 'Composição', empty: true };
  let entries = [];
  let title = 'Composição mensal';
  let totalLabel = 'Total líquido';

  if (mode === 'nature') {
    const k = data.kpis || {};
    entries = [
      { label: 'Programada (DPR)', value: number(k.dprHours), color: '#005bac' },
      { label: 'Urgência (DUR)', value: number(k.durHours), color: '#f59721' },
      { label: 'DCA / HEDP', value: number(k.dcaHours) + number(k.hedpHours), color: '#3eb4e4' },
      { label: 'Forçada (DAU/DEM)', value: number(k.hdfHours), color: '#ec4023' },
      { label: 'Restr. Forç. (HEDF)', value: number(k.hedfHours), color: '#b91c1c' }
    ].filter((e) => e.value > 0);
    title = 'Composição por natureza das paradas';
  } else if (mode === 'plant') {
    entries = (data.byPlant || [])
      .filter((p) => number(p.totalLiquid) > 0)
      .slice(0, 12)
      .map((p) => ({ label: p.acronym || p.usina, value: number(p.totalLiquid), color: '#6ebe44' }));
    title = 'Composição por usina (Top 12)';
  } else {
    const ms = data.monthlySeries || [];
    const yrLabel = data.filters?.startYear === data.filters?.endYear
      ? String(data.filters?.startYear || '')
      : `${data.filters?.startYear}–${data.filters?.endYear}`;
    entries = ms.map((m) => ({ label: m.label, value: number(m.totalLiquid), color: '#6ebe44' }));
    title = `Composição mensal · ${yrLabel}`;
    totalLabel = `Total ${yrLabel}`;
  }

  const total = entries.reduce((s, e) => s + e.value, 0);
  return {
    labels: entries.map((e) => e.label),
    values: entries.map((e) => e.value),
    colors: entries.map((e) => e.color),
    total,
    totalLabel,
    title,
    empty: entries.length === 0 || total <= 0
  };
}

/**
 * Gerencia os 6 gráficos analíticos da página "Análise de Paradas".
 */
export function createStoppageCharts() {
  const ids = {
    monthly: '#ap-monthly-chart',
    waterfall: '#availability-waterfall',
    plant: '#availability-by-plant',
    emurg: '#ap-emurg-chart',
    adherence: '#ap-adherence-chart',
    profile: '#ap-profile-chart'
  };

  const elements = {};
  const instances = {};
  for (const [key, sel] of Object.entries(ids)) {
    const el = document.querySelector(sel);
    if (el && window.echarts) {
      elements[key] = el;
      instances[key] = window.echarts.init(el);
    }
  }

  let data = null;
  let message = 'Carregando gráficos...';
  const modes = {
    monthly: 'hours',
    waterfall: 'month',
    plant: 'hours',
    emurg: 'monthly',
    adherence: 'type',
    profile: 'state'
  };

  function palette() {
    const style = getComputedStyle(document.documentElement);
    const color = (name, fallback = '') => style.getPropertyValue(`--color-${name}`).trim() || fallback;
    return {
      text: color('on-surface-variant', '#64748b'),
      strong: color('on-surface', '#0f2940'),
      grid: color('outline-variant', '#cbd5e1'),
      background: color('surface-container-lowest', '#ffffff'),
      primary: color('primary', '#005bac'),
      dpr: '#005bac',
      dur: '#f59721',
      hedp: '#3eb4e4',
      hdf: '#ec4023',
      hedf: '#a82218',
      expurgo: '#2db5ac',
      green: '#6ebe44',
      purple: '#8875e5'
    };
  }

  function drawEmpty(key, text) {
    const chart = instances[key];
    const el = elements[key];
    if (!chart || !el) return;
    el.setAttribute('aria-label', text);
    chart.setOption({
      title: {
        text,
        left: 'center',
        top: 'middle',
        textStyle: { color: palette().text, fontSize: 12, fontWeight: 'normal' }
      }
    }, true);
  }

  function drawMonthly(colors) {
    const chart = instances.monthly;
    const el = elements.monthly;
    if (!chart || !el) return;
    const rows = data?.monthlySeries || [];
    if (!rows.length) return drawEmpty('monthly', message);

    const isMwh = modes.monthly === 'mwh';
    const titleEl = document.querySelector('#ap-monthly-title');
    if (titleEl) {
      titleEl.textContent = isMwh
        ? 'Indisponibilidade mensal ponderada (MW·h)'
        : 'Indisponibilidade mensal por natureza (h)';
    }

    const labels = rows.map((r) => r.label);
    const unitSuffix = isMwh ? 'MW·h' : 'h';
    const hasBaseline = !isMwh && rows.some((r) => number(r.plannedBaselineHours) > 0) && data?.filters?.source !== 'planned';

    const series = isMwh
      ? [
        { name: 'Programada + Urgência (MW·h)', type: 'bar', stack: 'm', barMaxWidth: 26, itemStyle: { color: colors.dpr }, data: rows.map((r) => r.mwhScheduled) },
        { name: 'Forçada (MW·h)', type: 'bar', stack: 'm', barMaxWidth: 26, itemStyle: { color: colors.hdf }, data: rows.map((r) => r.mwhForced) },
        { name: 'Expurgada ONS (MW·h)', type: 'bar', stack: 'm', barMaxWidth: 26, itemStyle: { color: colors.expurgo, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.mwhExpurgo) }
      ]
      : [
        { name: 'Programada (DPR)', type: 'bar', stack: 'h', barMaxWidth: 26, itemStyle: { color: colors.dpr }, data: rows.map((r) => r.dpr) },
        { name: 'Urgência (DUR)', type: 'bar', stack: 'h', barMaxWidth: 26, itemStyle: { color: colors.dur }, data: rows.map((r) => r.dur) },
        { name: 'DCA / HEDP', type: 'bar', stack: 'h', barMaxWidth: 26, itemStyle: { color: colors.hedp }, data: rows.map((r) => number(r.dca) + number(r.hedp)) },
        { name: 'Forçada (DAU/DEM)', type: 'bar', stack: 'h', barMaxWidth: 26, itemStyle: { color: colors.hdf }, data: rows.map((r) => number(r.hdfDau) + number(r.hdfDem)) },
        { name: 'Restr. Forç. (HEDF)', type: 'bar', stack: 'h', barMaxWidth: 26, itemStyle: { color: colors.hedf }, data: rows.map((r) => r.hedf) },
        { name: 'Expurgo ONS', type: 'bar', stack: 'h', barMaxWidth: 26, itemStyle: { color: colors.expurgo, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.expurgo) },
        ...(hasBaseline ? [{
          name: 'Planejado HDP (Cronograma)',
          type: 'line',
          smooth: 0.25,
          symbolSize: 5,
          lineStyle: { color: colors.purple, width: 2, type: 'dashed' },
          itemStyle: { color: colors.purple },
          data: rows.map((r) => r.plannedBaselineHours)
        }] : [])
      ];

    chart.setOption({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      tooltip: availTooltipOptions(colors, {
        formatter: (params) => {
          const list = (Array.isArray(params) ? params : [params]).filter((p) => number(p.value) > 0);
          const idx = (Array.isArray(params) ? params[0] : params)?.dataIndex ?? 0;
          const row = rows[idx];
          const bars = list.filter((p) => p.seriesType === 'bar');
          const sum = bars.reduce((s, p) => s + number(p.value), 0);
          return renderAvailTooltipCard({
            title: String(row?.label || ''),
            subtitle: row?.sourceTag === 'planned' ? 'Fonte: Planejado (Cronograma)' : 'Fonte: Realizado SAGER',
            rows: (list.length ? list : [params[0]]).filter(Boolean).map((p) => ({
              label: p.seriesName,
              value: `${hoursFmt.format(number(p.value))} ${unitSuffix}`,
              color: typeof p.color === 'string' ? p.color : ''
            })),
            summary: { label: `Total bruto (${unitSuffix})`, value: `${hoursFmt.format(sum)} ${unitSuffix}` }
          });
        }
      }),
      legend: { top: 8, left: 'center', type: 'scroll', textStyle: { color: colors.text, fontSize: 10 }, pageTextStyle: { color: colors.text } },
      grid: { top: 58, left: 12, right: 16, bottom: labels.length > 14 ? 42 : 12, containLabel: true },
      xAxis: {
        type: 'category',
        data: labels,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10, rotate: labels.length > 12 ? 35 : 0 }
      },
      yAxis: {
        type: 'value',
        name: unitSuffix,
        nameGap: 12,
        nameTextStyle: { color: colors.text, fontSize: 10 },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compactFmt.format(v) },
        splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
      },
      dataZoom: labels.length > 16 ? [{ type: 'inside', zoomOnMouseWheel: false }, { type: 'slider', height: 14, bottom: 4 }] : [],
      series
    }, true);
    el.setAttribute('aria-label', `Indisponibilidade mensal (${rows.length} meses).`);
  }

  function drawWaterfall(colors) {
    const chart = instances.waterfall;
    const el = elements.waterfall;
    if (!chart || !el) return;
    const model = buildStoppageWaterfallModel(data, modes.waterfall);
    const titleEl = document.querySelector('#availability-waterfall-title');
    const totalEl = document.querySelector('#availability-charts-total');
    if (titleEl) titleEl.textContent = model.title;
    if (totalEl) totalEl.textContent = model.empty ? '' : `${hoursFmt.format(model.total)} h`;
    if (model.empty) return drawEmpty('waterfall', data ? 'Sem horas líquidas no recorte.' : message);

    let cumulative = 0;
    const offsets = model.values.map((v) => {
      const prev = cumulative;
      cumulative += v;
      return prev;
    });
    offsets.push(0);
    const values = [...model.values, model.total];
    const labels = [...model.labels, model.totalLabel];

    chart.setOption({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      tooltip: availTooltipOptions(colors, {
        formatter: (params) => {
          const idx = (Array.isArray(params) ? params[0] : params)?.dataIndex ?? 0;
          const isTotal = idx === model.values.length;
          const acc = isTotal ? model.total : offsets[idx] + values[idx];
          const share = model.total > 0 ? (values[idx] / model.total) * 100 : 0;
          return renderAvailTooltipCard({
            title: labels[idx] || '',
            subtitle: 'Composição acumulada (horas líquidas)',
            rows: [
              { label: isTotal ? 'Total líquido' : 'Horas líquidas', value: `${hoursFmt.format(values[idx])} h`, color: isTotal ? colors.primary : (model.colors[idx] || colors.green) },
              { label: 'Participação', value: `${dec1Fmt.format(share)}%` },
              { label: 'Acumulado', value: `${hoursFmt.format(acc)} h` }
            ]
          });
        }
      }),
      grid: { top: 38, left: 12, right: 16, bottom: labels.length > 14 ? 44 : 14, containLabel: true },
      xAxis: {
        type: 'category',
        data: labels,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10, interval: 0, rotate: labels.length > 8 ? 32 : 0, width: 85, overflow: 'truncate' }
      },
      yAxis: {
        type: 'value',
        name: 'Horas (h)',
        nameGap: 12,
        nameTextStyle: { color: colors.text, fontSize: 10 },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compactFmt.format(v) },
        splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
      },
      dataZoom: labels.length > 16 ? [{ type: 'inside', zoomOnMouseWheel: false }, { type: 'slider', height: 14, bottom: 4 }] : [],
      series: [
        { name: 'Base', type: 'bar', stack: 'wf', silent: true, data: offsets, itemStyle: { color: 'transparent' }, tooltip: { show: false } },
        {
          name: 'Indisponibilidade líquida',
          type: 'bar',
          stack: 'wf',
          barMaxWidth: 30,
          data: values.map((v, i) => ({
            value: v,
            itemStyle: {
              color: i === values.length - 1 ? colors.primary : (model.colors[i] || colors.green),
              borderRadius: [3, 3, 0, 0]
            }
          })),
          label: {
            show: true,
            position: 'top',
            color: colors.text,
            fontSize: 10,
            formatter: ({ dataIndex }) => (labels.length > 10 && el.clientWidth < 480 && dataIndex < values.length - 1
              ? '' : compactFmt.format(values[dataIndex]))
          }
        }
      ]
    }, true);
  }

  function drawByPlant(colors) {
    const chart = instances.plant;
    const el = elements.plant;
    if (!chart || !el) return;
    const isUnitLevel = data?.matrix?.mode === 'units';
    const rawItems = isUnitLevel ? (data?.byUnit || []) : (data?.byPlant || []);
    const items = [...rawItems].filter((x) => number(x.totalBruto) > 0).slice(0, 14).reverse();

    const titleEl = document.querySelector('#availability-by-plant-title');
    if (titleEl) {
      titleEl.textContent = isUnitLevel
        ? 'Indisponibilidade por unidade geradora (UG)'
        : 'Indisponibilidade por usina (UHE)';
    }
    if (!items.length) return drawEmpty('plant', data ? 'Sem paradas no recorte.' : message);

    const names = items.map((x) => (isUnitLevel ? `${x.plantAcronym ? `${x.plantAcronym} · ` : ''}${x.unitName}` : x.usina));
    const mode = modes.plant;

    if (mode === 'pct') {
      const vals = items.map((x) => (x.availabilityPct != null ? Number((100 - x.availabilityPct).toFixed(2)) : 0));
      chart.setOption({
        animationDuration: 350,
        textStyle: { fontFamily: 'Inter, sans-serif' },
        tooltip: availTooltipOptions(colors, {
          formatter: (params) => {
            const p = Array.isArray(params) ? params[0] : params;
            const row = items[p?.dataIndex ?? 0];
            return renderAvailTooltipCard({
              title: names[p?.dataIndex ?? 0] || '',
              subtitle: 'Indisponibilidade líquida (%)',
              rows: [
                { label: '% Indisponibilidade', value: `${hoursFmt.format(number(p.value))}%`, color: colors.primary },
                { label: '% Disponibilidade', value: row?.availabilityPct != null ? `${hoursFmt.format(row.availabilityPct)}%` : '—' },
                { label: 'Horas líquidas', value: `${hoursFmt.format(number(row?.totalLiquid))} h` }
              ]
            });
          }
        }),
        grid: { top: 16, left: 12, right: 48, bottom: 12, containLabel: true },
        xAxis: {
          type: 'value',
          name: '%',
          nameTextStyle: { color: colors.text, fontSize: 10 },
          axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => `${v}%` },
          splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
        },
        yAxis: {
          type: 'category',
          data: names,
          axisLine: { lineStyle: { color: colors.grid } },
          axisLabel: { color: colors.text, fontSize: 10, width: 118, overflow: 'truncate' }
        },
        series: [{
          name: '% Indisponibilidade',
          type: 'bar',
          barMaxWidth: 18,
          data: vals,
          itemStyle: { color: colors.primary, borderRadius: [0, 4, 4, 0] },
          label: { show: true, position: 'right', color: colors.text, fontSize: 10, formatter: (p) => `${dec1Fmt.format(number(p.value))}%` }
        }]
      }, true);
      return;
    }

    const isMwh = mode === 'mwh';
    const unit = isMwh ? 'MW·h' : 'h';
    const series = isMwh
      ? [
        { name: 'Programada (MW·h)', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.dpr }, data: items.map((x) => (isUnitLevel ? number(x.scheduledHours) * number(x.powerMw) : number(x.mwhScheduled))) },
        { name: 'Forçada (MW·h)', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.hdf }, data: items.map((x) => (isUnitLevel ? number(x.forcedHours) * number(x.powerMw) : number(x.mwhForced))) },
        { name: 'Expurgo ONS (MW·h)', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.expurgo, borderRadius: [0, 3, 3, 0] }, data: items.map((x) => (isUnitLevel ? number(x.expurgo) * number(x.powerMw) : number(x.mwhExpurgo))) }
      ]
      : [
        { name: 'Programada (HDP)', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.dpr }, data: items.map((x) => Math.max(0, number(x.scheduledHours) - number(isUnitLevel ? x.durHours : x.dur))) },
        { name: 'Urgência (DUR)', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.dur }, data: items.map((x) => number(isUnitLevel ? x.durHours : x.dur)) },
        { name: 'Forçada (HDF+HEDF)', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.hdf }, data: items.map((x) => number(x.forcedHours)) },
        { name: 'Expurgo ONS', type: 'bar', stack: 'u', barMaxWidth: 18, itemStyle: { color: colors.expurgo, borderRadius: [0, 3, 3, 0] }, data: items.map((x) => number(x.expurgo)) }
      ];

    chart.setOption({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      tooltip: availTooltipOptions(colors, {
        formatter: (params) => {
          const list = (Array.isArray(params) ? params : [params]).filter((p) => number(p.value) > 0);
          const sum = list.reduce((s, p) => s + number(p.value), 0);
          return renderAvailTooltipCard({
            title: String((Array.isArray(params) ? params[0] : params)?.axisValue || ''),
            subtitle: `Programadas × Forçadas × Expurgo (${unit})`,
            rows: list.map((p) => ({
              label: p.seriesName,
              value: `${hoursFmt.format(number(p.value))} ${unit}`,
              color: typeof p.color === 'string' ? p.color : ''
            })),
            summary: { label: 'Total bruto', value: `${hoursFmt.format(sum)} ${unit}` }
          });
        }
      }),
      legend: { top: 8, left: 'center', type: 'scroll', textStyle: { color: colors.text, fontSize: 10 }, pageTextStyle: { color: colors.text } },
      grid: { top: 46, left: 12, right: 20, bottom: 10, containLabel: true },
      xAxis: {
        type: 'value',
        name: unit,
        nameTextStyle: { color: colors.text, fontSize: 10 },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compactFmt.format(v) },
        splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
      },
      yAxis: {
        type: 'category',
        data: names,
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10, width: 118, overflow: 'truncate' }
      },
      series
    }, true);
  }

  function drawEmergencyUrgency(colors) {
    const chart = instances.emurg;
    const el = elements.emurg;
    if (!chart || !el) return;
    const titleEl = document.querySelector('#ap-emurg-chart-title');

    if (modes.emurg === 'plant') {
      if (titleEl) titleEl.textContent = 'Emergência & Urgência por Usina (%)';
      const rows = (data?.byPlant || [])
        .filter((p) => p.emUrgDurationPct != null || p.emUrgCountPct != null)
        .sort((a, b) => number(b.emUrgCountPct) - number(a.emUrgCountPct));
      if (!rows.length) return drawEmpty('emurg', data ? 'Sem desligamentos SAGER no período selecionado.' : message);

      chart.setOption({
        animationDuration: 350,
        textStyle: { fontFamily: 'Inter, sans-serif' },
        tooltip: availTooltipOptions(colors, {
          formatter: (params) => {
            const list = Array.isArray(params) ? params : [params];
            return renderAvailTooltipCard({
              title: String(list[0]?.axisValue || ''),
              subtitle: '(DEM + DUR) ÷ Total de Desligamentos',
              rows: list.map((p) => ({
                label: p.seriesName,
                value: p.value != null ? `${dec1Fmt.format(number(p.value))}%` : '—',
                color: typeof p.color === 'string' ? p.color : ''
              }))
            });
          }
        }),
        legend: { top: 8, left: 'center', textStyle: { color: colors.text, fontSize: 10 } },
        grid: { top: 58, left: 12, right: 16, bottom: 18, containLabel: true },
        xAxis: {
          type: 'category',
          data: rows.map((r) => r.acronym || r.usina),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: colors.grid } },
          axisLabel: { color: colors.text, fontSize: 10, rotate: rows.length > 9 ? 30 : 0 }
        },
        yAxis: {
          type: 'value',
          max: 100,
          name: '%',
          nameGap: 12,
          nameTextStyle: { color: colors.text, fontSize: 10 },
          axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => `${v}%` },
          splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
        },
        series: [
          { name: 'Em duração (h)', type: 'bar', barMaxWidth: 16, itemStyle: { color: colors.dur, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.emUrgDurationPct ?? 0) },
          { name: 'Em quantidade', type: 'bar', barMaxWidth: 16, itemStyle: { color: colors.hdf, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.emUrgCountPct ?? 0) }
        ]
      }, true);
      return;
    }

    if (titleEl) titleEl.textContent = 'Evolução Mensal · Emergência & Urgência (%)';
    const rows = (data?.monthlySeries || []).filter((m) => m.emUrgDurationPct != null || m.emUrgCountPct != null);
    if (!rows.length) return drawEmpty('emurg', data ? 'Sem desligamentos SAGER no período selecionado.' : message);

    chart.setOption({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      tooltip: availTooltipOptions(colors, {
        axisPointer: { type: 'line' },
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params];
          return renderAvailTooltipCard({
            title: String(list[0]?.axisValue || ''),
            subtitle: '(DEM + DUR) ÷ Total de Desligamentos · Ref. menor possível',
            rows: list.map((p) => ({
              label: p.seriesName,
              value: p.value != null ? `${dec1Fmt.format(number(p.value))}%` : '—',
              color: typeof p.color === 'string' ? p.color : ''
            }))
          });
        }
      }),
      legend: { top: 8, left: 'center', textStyle: { color: colors.text, fontSize: 10 } },
      grid: { top: 58, left: 12, right: 16, bottom: rows.length > 14 ? 42 : 14, containLabel: true },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.label),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10, rotate: rows.length > 12 ? 35 : 0 }
      },
      yAxis: {
        type: 'value',
        name: '%',
        nameGap: 12,
        nameTextStyle: { color: colors.text, fontSize: 10 },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => `${v}%` },
        splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
      },
      dataZoom: rows.length > 16 ? [{ type: 'inside', zoomOnMouseWheel: false }, { type: 'slider', height: 14, bottom: 4 }] : [],
      series: [
        {
          name: 'Em duração (h)',
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          itemStyle: { color: colors.dur },
          lineStyle: { width: 2.4, color: colors.dur },
          areaStyle: { color: 'rgba(245, 151, 33, 0.12)' },
          data: rows.map((r) => r.emUrgDurationPct)
        },
        {
          name: 'Em quantidade',
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          itemStyle: { color: colors.hdf },
          lineStyle: { width: 2.4, color: colors.hdf },
          data: rows.map((r) => r.emUrgCountPct)
        }
      ]
    }, true);
  }

  function drawAdherence(colors) {
    const chart = instances.adherence;
    const el = elements.adherence;
    if (!chart || !el) return;
    const isPlant = modes.adherence === 'plant';
    const titleEl = document.querySelector('#ap-adherence-title');
    if (titleEl) {
      titleEl.textContent = isPlant
        ? 'Dias planejados vs. executados por usina'
        : 'Dias planejados vs. executados por tipo';
    }
    const raw = isPlant ? (data?.adherenceByPlant || []) : (data?.adherenceByType || []);
    const rows = raw.filter((r) => r.executedCount > 0).slice(0, 12);
    if (!rows.length) {
      return drawEmpty('adherence', data ? 'Nenhuma intervenção executada no cronograma para este recorte.' : message);
    }

    chart.setOption({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      tooltip: availTooltipOptions(colors, {
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params];
          const row = rows[list[0]?.dataIndex ?? 0];
          const dev = row?.deviationPct != null ? `${row.deviationPct > 0 ? '+' : ''}${dec1Fmt.format(row.deviationPct)}%` : '—';
          return renderAvailTooltipCard({
            title: row?.label || '',
            subtitle: `${intFmt.format(row?.executedCount || 0)} executada(s) · ${intFmt.format(row?.overrunCount || 0)} c/ estouro`,
            rows: [
              { label: 'Planejado inicial (IDX 1)', value: `${dec1Fmt.format(number(row?.plannedDaysBase))} dias`, color: colors.hedp },
              { label: 'Executado', value: `${dec1Fmt.format(number(row?.executedDays))} dias`, color: colors.dpr },
              { label: 'Reprogramação', value: row?.rescheduledPct != null ? `${dec1Fmt.format(row.rescheduledPct)}%` : '—' }
            ],
            summary: { label: 'Desvio de duração', value: `${row?.deviationDays > 0 ? '+' : ''}${dec1Fmt.format(number(row?.deviationDays))} d (${dev})` }
          });
        }
      }),
      legend: { top: 8, left: 'center', textStyle: { color: colors.text, fontSize: 10 } },
      grid: { top: 58, left: 12, right: 16, bottom: 16, containLabel: true },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.label),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10, rotate: rows.length > 7 ? 28 : 0, width: 80, overflow: 'truncate' }
      },
      yAxis: {
        type: 'value',
        name: 'Dias',
        nameGap: 12,
        nameTextStyle: { color: colors.text, fontSize: 10 },
        axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compactFmt.format(v) },
        splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
      },
      series: [
        { name: 'Planejado inicial', type: 'bar', barMaxWidth: 20, itemStyle: { color: colors.hedp, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.plannedDaysBase) },
        { name: 'Executado', type: 'bar', barMaxWidth: 20, itemStyle: { color: colors.dpr, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.executedDays) }
      ]
    }, true);
  }

  function drawProfile(colors) {
    const chart = instances.profile;
    const el = elements.profile;
    if (!chart || !el) return;
    const titleEl = document.querySelector('#ap-profile-title');

    if (modes.profile === 'simultaneity') {
      if (titleEl) titleEl.textContent = 'Pico mensal de simultaneidade (UGs & MW parados)';
      const rows = data?.monthlySeries || [];
      if (!rows.length || rows.every((r) => r.peakUnits === 0 && r.peakMw === 0)) {
        return drawEmpty('profile', data ? 'Sem sobreposição de paradas no recorte.' : message);
      }

      chart.setOption({
        animationDuration: 350,
        textStyle: { fontFamily: 'Inter, sans-serif' },
        tooltip: availTooltipOptions(colors, {
          formatter: (params) => {
            const list = Array.isArray(params) ? params : [params];
            const row = rows[list[0]?.dataIndex ?? 0];
            return renderAvailTooltipCard({
              title: row?.label || '',
              subtitle: 'Pico simultâneo de máquinas paradas no mês',
              rows: [
                { label: 'Pico MW indisponíveis', value: `${dec1Fmt.format(number(row?.peakMw))} MW`, color: colors.purple },
                { label: 'Pico UGs simultâneas', value: `${intFmt.format(number(row?.peakUnits))} UG(s)`, color: colors.dur }
              ]
            });
          }
        }),
        legend: { top: 8, left: 'center', textStyle: { color: colors.text, fontSize: 10 } },
        grid: { top: 58, left: 12, right: 16, bottom: rows.length > 14 ? 42 : 14, containLabel: true },
        xAxis: {
          type: 'category',
          data: rows.map((r) => r.label),
          axisTick: { show: false },
          axisLine: { lineStyle: { color: colors.grid } },
          axisLabel: { color: colors.text, fontSize: 10, rotate: rows.length > 12 ? 35 : 0 }
        },
        yAxis: [
          {
            type: 'value',
            name: 'MW',
            nameGap: 12,
            nameTextStyle: { color: colors.text, fontSize: 10 },
            axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compactFmt.format(v) },
            splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
          },
          {
            type: 'value',
            name: 'UGs',
            nameGap: 12,
            minInterval: 1,
            nameTextStyle: { color: colors.text, fontSize: 10 },
            axisLabel: { color: colors.text, fontSize: 10 },
            splitLine: { show: false }
          }
        ],
        dataZoom: rows.length > 16 ? [{ type: 'inside', zoomOnMouseWheel: false }, { type: 'slider', height: 14, bottom: 4 }] : [],
        series: [
          { name: 'Pico MW indisponíveis', type: 'bar', barMaxWidth: 24, itemStyle: { color: colors.purple, borderRadius: [3, 3, 0, 0] }, data: rows.map((r) => r.peakMw) },
          { name: 'Pico UGs simultâneas', type: 'line', yAxisIndex: 1, smooth: 0.25, symbolSize: 6, itemStyle: { color: colors.dur }, lineStyle: { width: 2.3, color: colors.dur }, data: rows.map((r) => r.peakUnits) }
        ]
      }, true);
      return;
    }

    if (titleEl) titleEl.textContent = 'Distribuição por estado SAGER (Horas × Eventos)';
    const rows = data?.byState || [];
    if (!rows.length) return drawEmpty('profile', data ? 'Sem registros por estado no recorte.' : message);

    const stateColors = {
      DPR: colors.dpr,
      DUR: colors.dur,
      DAU: colors.hdf,
      DEM: colors.hedf,
      DCA: colors.hedp,
      HEDF: '#b91c1c',
      HEDP: '#2db5ac'
    };

    chart.setOption({
      animationDuration: 350,
      textStyle: { fontFamily: 'Inter, sans-serif' },
      tooltip: availTooltipOptions(colors, {
        formatter: (params) => {
          const list = Array.isArray(params) ? params : [params];
          const row = rows[list[0]?.dataIndex ?? 0];
          return renderAvailTooltipCard({
            title: row?.label || '',
            subtitle: `Total bruto: ${hoursFmt.format(number(row?.hours))} h`,
            rows: [
              { label: 'Horas líquidas', value: `${hoursFmt.format(number(row?.liquidHours))} h`, color: stateColors[row?.code] || colors.primary },
              { label: 'Ocorrências', value: `${intFmt.format(number(row?.count))} evento(s)`, color: colors.purple },
              { label: 'Duração média', value: row?.avgHours != null ? `${hoursFmt.format(row.avgHours)} h` : '—' },
              { label: 'Mediana (P50)', value: row?.medianHours != null ? `${hoursFmt.format(row.medianHours)} h` : '—' }
            ]
          });
        }
      }),
      legend: { top: 8, left: 'center', textStyle: { color: colors.text, fontSize: 10 } },
      grid: { top: 58, left: 12, right: 16, bottom: 14, containLabel: true },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.code),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: colors.grid } },
        axisLabel: { color: colors.text, fontSize: 10.5 }
      },
      yAxis: [
        {
          type: 'value',
          name: 'Horas (h)',
          nameGap: 12,
          nameTextStyle: { color: colors.text, fontSize: 10 },
          axisLabel: { color: colors.text, fontSize: 10, formatter: (v) => compactFmt.format(v) },
          splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } }
        },
        {
          type: 'value',
          name: 'Eventos',
          nameGap: 12,
          minInterval: 1,
          nameTextStyle: { color: colors.text, fontSize: 10 },
          axisLabel: { color: colors.text, fontSize: 10 },
          splitLine: { show: false }
        }
      ],
      series: [
        {
          name: 'Horas líquidas',
          type: 'bar',
          barMaxWidth: 28,
          data: rows.map((r) => ({
            value: r.liquidHours,
            itemStyle: { color: stateColors[r.code] || colors.primary, borderRadius: [4, 4, 0, 0] }
          }))
        },
        {
          name: 'Qtd. eventos',
          type: 'line',
          yAxisIndex: 1,
          symbolSize: 7,
          itemStyle: { color: colors.purple },
          lineStyle: { width: 2.2, color: colors.purple },
          data: rows.map((r) => r.count)
        }
      ]
    }, true);
  }

  function drawAll() {
    const colors = palette();
    drawMonthly(colors);
    drawWaterfall(colors);
    drawByPlant(colors);
    drawEmergencyUrgency(colors);
    drawAdherence(colors);
    drawProfile(colors);
  }

  let resizeRaf = 0;
  function resize() {
    if (resizeRaf) return;
    resizeRaf = window.requestAnimationFrame(() => {
      resizeRaf = 0;
      for (const [key, chart] of Object.entries(instances)) {
        const el = elements[key];
        if (el && el.clientWidth && el.clientHeight && !chart.isDisposed()) chart.resize();
      }
    });
  }

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(resize);
    Object.values(elements).forEach((el) => observer.observe(el));
  } else {
    window.addEventListener('resize', resize, { passive: true });
  }
  window.addEventListener('themechange', drawAll);

  const setBusy = (busy) => {
    document.querySelectorAll('.availability-charts').forEach((s) => s.setAttribute('aria-busy', String(busy)));
  };

  return {
    resize,
    setMode(chartKey, mode) {
      if (!(chartKey in modes)) return;
      modes[chartKey] = mode;
      if (data) drawAll();
    },
    render(payload) {
      data = payload;
      message = 'Nenhum registro encontrado para os filtros selecionados.';
      setBusy(false);
      drawAll();
    },
    showLoading() {
      data = null;
      message = 'Carregando análise de paradas...';
      setBusy(true);
      Object.keys(instances).forEach((k) => drawEmpty(k, message));
    },
    showError() {
      data = null;
      message = 'Não foi possível carregar os gráficos.';
      setBusy(false);
      Object.keys(instances).forEach((k) => drawEmpty(k, message));
    }
  };
}
