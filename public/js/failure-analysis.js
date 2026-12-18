import { getJson } from './api.js';
import { canAccess, initializeAuthenticatedPage } from './auth-session.js?v=20261217-aji-page';
import { replaceLocalIcons } from './icons.js';
import { bindFilters, buildFilterParams, createFilterState, esc, fmt, showBanner, syncFilterCatalogs } from './failure-filters.js?v=20261217-ctg';
import {
  tooltipChrome,
  renderTooltipCard,
  buildAxisTooltipFormatter
} from './chart-tooltip.mjs?v=20261203-1';

const defaultFilters = { ctg: '1' };
const ctgDescriptions = {
  '1': 'Ocorrências contabilizadas para a CTG',
  '0': 'Ocorrências não contabilizadas para a CTG',
  all: 'Ocorrências contabilizadas e não contabilizadas para a CTG'
};

const state = {
  data: null,
  ...createFilterState(defaultFilters),
  paretoMode: 'failures',
  trendMode: 'mtbf_mttr',
  plantMode: 'teifa',
  detailMode: 'equipment',
  insightMode: 'pyramid',
  unitsViewMode: 'scatter',
  unitsBrushIds: null,
  unitsBrushActive: false,
  unitSortKey: 'failures',
  unitSortDir: 'desc',
  unitSearch: '',
  charts: {}
};

function fmtEnergy(mwh) {
  if (mwh === null || mwh === undefined || !Number.isFinite(Number(mwh))) return '—';
  const val = Number(mwh);
  if (Math.abs(val) >= 10000) return `${fmt(val / 1000, 1)} GWh`;
  return `${fmt(val, 0)} MWh`;
}

function fmtCurrency(brl) {
  if (brl === null || brl === undefined || !Number.isFinite(Number(brl))) return '—';
  const val = Number(brl);
  if (Math.abs(val) >= 1_000_000) return `R$ ${fmt(val / 1_000_000, 2)} mi`;
  if (Math.abs(val) >= 10_000) return `R$ ${fmt(val / 1_000, 1)} mil`;
  return `R$ ${fmt(val, 0)}`;
}

function fmtSignedCurrency(brl) {
  if (brl === null || brl === undefined || !Number.isFinite(Number(brl))) return '—';
  const val = Number(brl);
  const abs = Math.abs(val);
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}R$ ${fmt(abs / 1_000_000, 2)} mi`;
  if (abs >= 10_000) return `${sign}R$ ${fmt(abs / 1_000, 1)} mil`;
  return `${sign}R$ ${fmt(abs, 0)}`;
}

function getThemeColors() {
  const s = getComputedStyle(document.documentElement);
  const c = (name, fb) => s.getPropertyValue(`--color-${name}`).trim() || fb;
  const dark = document.documentElement.dataset.theme === 'dark';
  return {
    dark,
    text: c('on-surface-variant', dark ? '#c2c7cf' : '#42474e'),
    title: c('on-surface', dark ? '#e0e3e6' : '#191c1e'),
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : 'rgba(18, 70, 128, 0.10)',
    border: c('outline-variant', dark ? '#42474e' : '#c2c7cf'),
    primary: c('primary', dark ? '#3eb4e4' : '#005bac'),
    secondary: dark ? '#7dd3fc' : '#1e74bb',
    success: dark ? '#6ebe44' : '#3e7d24',
    warn: '#f59721',
    error: dark ? '#f0645a' : '#d93829',
    violet: dark ? '#a78bfa' : '#6d28d9'
  };
}

const chartResizeObserver = typeof ResizeObserver !== 'undefined'
  ? new ResizeObserver((entries) => {
    for (const entry of entries) {
      const inst = window.echarts?.getInstanceByDom(entry.target);
      if (inst) inst.resize();
    }
  })
  : null;

function getChart(key, elId) {
  const el = document.getElementById(elId);
  if (!el || typeof window.echarts === 'undefined') return null;
  let inst = state.charts[key];
  if (inst && inst.getDom() !== el) {
    inst.dispose();
    inst = null;
  }
  if (!inst) {
    inst = window.echarts.init(el);
    state.charts[key] = inst;
    chartResizeObserver?.observe(el);
  }
  return inst;
}

function renderSidebarMeta(data) {
  const { meta } = data;
  const el = document.getElementById('fa-ons-base');
  if (!el) return;
  el.textContent = meta.onsBaseMonth
    ? meta.onsBaseMonth.split('-').reverse().join('/')
    : '—';
}

function renderKpis(data) {
  const { kpis } = data;
  document.getElementById('kpi-failures').textContent = fmt(kpis.totalFailures);
  document.getElementById('kpi-failures-pills').innerHTML = [
    `<span class="fa-mini-tag dau">DAU ${fmt(kpis.dauCount)}</span>`,
    `<span class="fa-mini-tag dem">DEM ${fmt(kpis.demCount)}</span>`,
    `<span class="fa-mini-tag dur">DUR ${fmt(kpis.durCount)}</span>`,
    ...(kpis.energyNotAvailableMwh != null && kpis.energyNotAvailableMwh > 0
      ? [`<span class="fa-mini-tag" title="Energia nominal indisponível (Potência × Duração)">${fmtEnergy(kpis.energyNotAvailableMwh)}</span>`]
      : [])
  ].join('');

  document.getElementById('kpi-mtbf').textContent = kpis.mtbfOperatingHours != null ? `${fmt(kpis.mtbfOperatingHours)} h` : '—';
  document.getElementById('kpi-mtbf-sub').textContent =
    `Calendário: ${kpis.mtbfCalendarHours != null ? `${fmt(kpis.mtbfCalendarHours)} h` : '—'} · R(30d): ${kpis.reliability30dPct != null ? `${fmt(kpis.reliability30dPct, 1)}%` : '—'}`;

  document.getElementById('kpi-mttr').textContent = kpis.mttrMeanHours != null ? `${fmt(kpis.mttrMeanHours, 1)} h` : '—';
  document.getElementById('kpi-mttr-sub').textContent =
    `Mediana P50: ${kpis.mttrMedianHours != null ? `${fmt(kpis.mttrMedianHours, 1)} h` : '—'} · P90: ${kpis.mttrP90Hours != null ? `${fmt(kpis.mttrP90Hours, 1)} h` : '—'}`;

  document.getElementById('kpi-rate').textContent = kpis.failureRatePerUnitYear != null ? `${fmt(kpis.failureRatePerUnitYear, 2)} /UG·ano` : '—';
  document.getElementById('kpi-rate-sub').textContent =
    `λ operacional: ${kpis.failureRatePer1000h != null ? `${fmt(kpis.failureRatePer1000h, 3)} / 1.000 h HS` : '—'}`;

  const teifaCard = document.getElementById('kpi-teifa-card');
  teifaCard.classList.remove('fa-kpi-ok', 'fa-kpi-warn', 'fa-kpi-err');
  if (kpis.teifaPeriodPct != null && kpis.sinBenchmarkTeifaPct != null) {
    teifaCard.classList.add(kpis.teifaPeriodPct <= kpis.sinBenchmarkTeifaPct ? 'fa-kpi-ok' : 'fa-kpi-err');
  }
  document.getElementById('kpi-teifa').textContent = kpis.teifaPeriodPct != null ? `${fmt(kpis.teifaPeriodPct, 2)}%` : '—';
  const availPart = kpis.availabilityPeriodPct != null ? ` · Disp.: ${fmt(kpis.availabilityPeriodPct, 2)}%` : '';
  document.getElementById('kpi-teifa-sub').textContent =
    `Ref. SIN: ${kpis.sinBenchmarkTeifaPct != null ? `${fmt(kpis.sinBenchmarkTeifaPct, 2)}%` : '—'} · ${fmt(kpis.forcedHoursSager, 0)} h ONS${availPart}`;

  const kpiGrid = document.getElementById('fa-kpi-grid');
  const ajiCard = document.getElementById('kpi-aji-card');
  const ajiValueEl = document.getElementById('kpi-aji');
  const ajiSubEl = document.getElementById('kpi-aji-sub');
  const showAji = Boolean(kpis.hasAjiEligiblePlants);
  if (ajiCard) {
    ajiCard.hidden = !showAji;
    ajiCard.classList.remove('fa-kpi-ok', 'fa-kpi-warn', 'fa-kpi-err');
    if (showAji && kpis.ajiFinancialImpactBrl != null && kpis.ajiFinancialImpactBrl < 0) {
      ajiCard.classList.add('fa-kpi-err');
    }
  }
  if (kpiGrid) {
    kpiGrid.classList.toggle('fa-kpi-grid-5', !showAji);
  }
  if (showAji && ajiValueEl && ajiSubEl) {
    ajiValueEl.textContent = kpis.ajiFinancialImpactBrl != null ? fmtSignedCurrency(kpis.ajiFinancialImpactBrl) : '—';
    const cycleSuffix = kpis.ajiGagCycleLabel ? `GAG ${kpis.ajiGagCycleLabel}` : 'GAG atualizado';
    if (kpis.ajiDeltaIdPct != null && kpis.ajiGagUpdatedBrl != null) {
      ajiSubEl.textContent = `ΔID ${fmt(kpis.ajiDeltaIdPct, 4)} p.p. × ${cycleSuffix} (${fmtCurrency(kpis.ajiGagUpdatedBrl)})`;
    } else {
      const plantNames = (kpis.ajiEligiblePlants || []).join(' e ') || 'Ilha Solteira e Jupiá';
      ajiSubEl.textContent = `Apenas ${plantNames} · ΔID × ${cycleSuffix}`;
    }
  }
}

function renderParetoChart() {
  const chart = getChart('pareto', 'chart-pareto');
  if (!chart || !state.data) return;
  const pal = getThemeColors();
  const isHours = state.paretoMode === 'hours';
  const rows = isHours ? state.data.pareto.byHours : state.data.pareto.byFailures;

  if (!rows.length) {
    chart.clear();
    chart.setOption({
      title: {
        text: 'Nenhum sistema classificado neste recorte',
        left: 'center',
        top: 'middle',
        textStyle: { color: pal.text, fontSize: 13, fontWeight: 500 }
      }
    });
    return;
  }

  const names = rows.map((r) => r.name);
  const values = rows.map((r) => (isHours ? r.hours : r.failures));
  const cumPct = rows.map((r) => (isHours ? r.cumPctHours : r.cumPctFailures));

  chart.setOption({
    animationDuration: 320,
    grid: { top: 34, right: 18, bottom: 14, left: 46, containLabel: true },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' } }),
      formatter: (params) => {
        const idx = params?.[0]?.dataIndex;
        const item = rows[idx];
        if (!item) return '';
        return renderTooltipCard({
          title: item.name,
          subtitle: `DAU ${item.dau} · DEM ${item.dem} · DUR ${item.dur}`,
          badge: `${fmt(isHours ? item.cumPctHours : item.cumPctFailures, 1)}% acum.`,
          accentColor: pal.primary,
          rows: [
            { label: 'Ocorrências', value: `${fmt(item.failures)} (${fmt(item.pctFailures, 1)}%)`, color: pal.primary },
            { label: 'Horas Indisponíveis', value: `${fmt(item.hours, 1)} h (${fmt(item.pctHours, 1)}%)`, color: pal.warn },
            { label: 'MTTR do Sistema', value: item.mttr != null ? `${fmt(item.mttr, 1)} h` : '—' },
            { label: 'Energia Indisponível', value: fmtEnergy(item.energyMwh), muted: true },
            ...(item.ajiImpactBrl != null && item.ajiImpactBrl !== 0 ? [{ label: 'Impacto AjI (ΔID × GAG)', value: fmtSignedCurrency(item.ajiImpactBrl), color: pal.error }] : [])
          ],
          note: 'Clique na barra para filtrar toda a página por este sistema.'
        });
      }
    },
    xAxis: {
      type: 'category',
      data: names,
      axisLine: { lineStyle: { color: pal.border } },
      axisLabel: {
        color: pal.text,
        fontSize: 10.5,
        rotate: 30,
        interval: 0,
        margin: 10,
        formatter: (v) => (v.length > 18 ? `${v.slice(0, 17)}…` : v)
      }
    },
    yAxis: [
      {
        type: 'value',
        name: isHours ? 'Horas' : 'Falhas',
        nameGap: 12,
        nameTextStyle: { color: pal.text, fontSize: 10.5 },
        splitLine: { lineStyle: { color: pal.grid } },
        axisLabel: { color: pal.text, fontSize: 10.5 }
      },
      {
        type: 'value',
        min: 0,
        max: 100,
        splitLine: { show: false },
        axisLabel: { color: pal.text, fontSize: 10.5, formatter: '{value}%' }
      }
    ],
    series: [
      {
        name: isHours ? 'Horas Indisponíveis' : 'Falhas',
        type: 'bar',
        barMaxWidth: 30,
        data: values.map((v, idx) => ({
          value: v,
          itemStyle: {
            borderRadius: [4, 4, 0, 0],
            color: rows[idx].name === state.system
              ? pal.warn
              : (isHours ? pal.warn : pal.primary)
          }
        }))
      },
      {
        name: '% Acumulado',
        type: 'line',
        yAxisIndex: 1,
        smooth: 0.25,
        symbolSize: 6,
        lineStyle: { width: 2.2, color: pal.error },
        itemStyle: { color: pal.error },
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { type: 'dashed', color: pal.text, opacity: 0.5 },
          label: {
            position: 'insideMiddleTop',
            distance: 4,
            formatter: 'Corte 80%',
            color: pal.text,
            fontSize: 10
          },
          data: [{ yAxis: 80 }]
        },
        data: cumPct
      }
    ]
  }, true);

  chart.off('click');
  chart.on('click', (params) => {
    const clicked = rows[params.dataIndex]?.name;
    if (!clicked) return;
    state.system = state.system === clicked ? '' : clicked;
    document.getElementById('fa-system').value = state.system;
    loadData();
  });
}

function renderJackKnifeChart() {
  const chart = getChart('jackknife', 'chart-jackknife');
  if (!chart || !state.data) return;
  const pal = getThemeColors();
  const { systems, medianFailures, medianMttr } = state.data.jackKnife;
  const foot = document.getElementById('jackknife-foot');

  if (!systems.length) {
    foot.textContent = '';
    chart.clear();
    chart.setOption({
      title: {
        text: 'Sem dados classificados suficientes para a matriz',
        left: 'center',
        top: 'middle',
        textStyle: { color: pal.text, fontSize: 13, fontWeight: 500 }
      }
    });
    return;
  }

  const maxHours = Math.max(...systems.map((s) => s.hours), 1);
  const classifyQuad = (s) => {
    const hiFreq = medianFailures != null && s.failures >= medianFailures;
    const hiMttr = medianMttr != null && s.mttr >= medianMttr;
    if (hiFreq && hiMttr) return { label: 'Crítico', color: pal.error };
    if (hiFreq) return { label: 'Crônico', color: pal.warn };
    if (hiMttr) return { label: 'Agudo', color: pal.violet };
    return { label: 'Controlado', color: pal.success };
  };

  const criticalNames = systems.filter((s) => classifyQuad(s).label === 'Crítico').slice(0, 3).map((s) => s.name);
  foot.textContent = criticalNames.length
    ? `Sistemas no quadrante Crítico (alta frequência + alto MTTR): ${criticalNames.join(', ')}. Linhas tracejadas indicam a mediana do recorte.`
    : `Linhas tracejadas marcam a mediana de frequência (${fmt(medianFailures, 1)} falhas) e MTTR (${fmt(medianMttr, 1)} h).`;

  const points = systems.map((s) => {
    const q = classifyQuad(s);
    const size = 12 + Math.sqrt(s.hours / maxHours) * 30;
    return {
      value: [s.failures, s.mttr, s.hours],
      name: s.name,
      quad: q.label,
      energyMwh: s.energyMwh,
      ajiImpactBrl: s.ajiImpactBrl,
      symbolSize: size,
      itemStyle: {
        color: q.color,
        opacity: 0.84,
        borderColor: pal.dark ? '#0b0f12' : '#ffffff',
        borderWidth: 1.5
      }
    };
  });

  chart.setOption({
    animationDuration: 320,
    grid: { top: 38, right: 24, bottom: 42, left: 18, containLabel: true },
    tooltip: {
      ...tooltipChrome({ trigger: 'item' }),
      formatter: (pt) => {
        const d = pt.data;
        if (!d) return '';
        return renderTooltipCard({
          title: d.name,
          subtitle: 'Matriz de Criticidade Jack-Knife',
          badge: d.quad,
          accentColor: d.itemStyle?.color,
          rows: [
            { label: 'Frequência', value: `${fmt(d.value[0])} falhas`, color: d.itemStyle?.color },
            { label: 'MTTR Médio', value: `${fmt(d.value[1], 1)} h` },
            { label: 'Horas Indisponíveis', value: `${fmt(d.value[2], 1)} h` },
            { label: 'Energia Indisponível', value: fmtEnergy(d.energyMwh), muted: true },
            ...(d.ajiImpactBrl != null && d.ajiImpactBrl !== 0 ? [{ label: 'Impacto AjI (ΔID × GAG)', value: fmtSignedCurrency(d.ajiImpactBrl), color: pal.error }] : [])
          ],
          note: 'Clique na bolha para filtrar por este sistema.'
        });
      }
    },
    xAxis: {
      type: 'value',
      name: 'Nº de Falhas',
      nameLocation: 'middle',
      nameGap: 26,
      nameTextStyle: { color: pal.text, fontSize: 11 },
      max: (v) => Math.ceil(Math.max(v.max, 1) * 1.12),
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.text, fontSize: 10.5 }
    },
    yAxis: {
      type: 'value',
      name: 'MTTR (h)',
      nameGap: 14,
      nameTextStyle: { color: pal.text, fontSize: 11 },
      max: (v) => Math.ceil(Math.max(v.max, 1) * 1.18),
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.text, fontSize: 10.5 }
    },
    series: [{
      type: 'scatter',
      data: points,
      label: {
        show: true,
        position: 'top',
        distance: 4,
        color: pal.title,
        fontSize: 10,
        formatter: (p) => {
          const isTop = p.dataIndex < 5;
          if (!isTop) return '';
          const n = p.data.name;
          return n.length > 16 ? `${n.slice(0, 15)}…` : n;
        }
      },
      labelLayout: {
        hideOverlap: true,
        moveOverlap: 'shiftY'
      },
      markLine: {
        silent: true,
        symbol: 'none',
        lineStyle: { type: 'dashed', color: pal.text, opacity: 0.45 },
        label: { color: pal.text, fontSize: 10 },
        data: [
          ...(medianFailures != null ? [{
            xAxis: medianFailures,
            label: { position: 'insideEndTop', distance: 6, formatter: 'Mediana Freq.' }
          }] : []),
          ...(medianMttr != null ? [{
            yAxis: medianMttr,
            label: { position: 'insideMiddleTop', distance: 4, formatter: 'Mediana MTTR' }
          }] : [])
        ]
      }
    }]
  }, true);

  chart.off('click');
  chart.on('click', (params) => {
    const clicked = params.data?.name;
    if (!clicked) return;
    state.system = state.system === clicked ? '' : clicked;
    document.getElementById('fa-system').value = state.system;
    loadData();
  });
}

function renderTrendChart() {
  const chart = getChart('trend', 'chart-trend');
  if (!chart || !state.data) return;
  const pal = getThemeColors();
  const rows = state.data.trendSeries || [];
  const labels = rows.map((r) => r.label);
  const titleEl = document.getElementById('trend-title');

  let series = [];
  let yAxes = [];
  let formatter;

  if (state.trendMode === 'mtbf_mttr') {
    titleEl.textContent = 'Tendência de MTBF e MTTR';
    yAxes = [
      { type: 'value', name: 'MTBF (h)', nameTextStyle: { color: pal.text, fontSize: 10.5 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.text, fontSize: 10.5 } },
      { type: 'value', name: 'MTTR (h)', nameTextStyle: { color: pal.text, fontSize: 10.5 }, splitLine: { show: false }, axisLabel: { color: pal.text, fontSize: 10.5 } }
    ];
    series = [
      {
        name: 'MTBF (h)',
        type: 'line',
        smooth: 0.25,
        connectNulls: true,
        symbolSize: 5,
        lineStyle: { width: 2.4, color: pal.primary },
        itemStyle: { color: pal.primary },
        areaStyle: { color: pal.primary, opacity: 0.10 },
        data: rows.map((r) => r.mtbf)
      },
      {
        name: 'MTTR (h)',
        type: 'bar',
        yAxisIndex: 1,
        barMaxWidth: 16,
        itemStyle: { color: pal.warn, opacity: 0.78, borderRadius: [3, 3, 0, 0] },
        data: rows.map((r) => r.mttr)
      }
    ];
    formatter = buildAxisTooltipFormatter({
      formatValue: (v, pt) => (pt.seriesName.includes('MTBF') ? `${fmt(v, 0)} h` : `${fmt(v, 1)} h`),
      formatNote: (_, list) => {
        const r = rows[list[0]?.dataIndex];
        return r ? `${fmt(r.failures)} falhas · HS: ${fmt(r.hs, 0)} h` : '';
      }
    });
  } else if (state.trendMode === 'failures_hours') {
    titleEl.textContent = 'Evolução de Falhas e Horas Indisponíveis';
    yAxes = [
      { type: 'value', name: 'Falhas', nameTextStyle: { color: pal.text, fontSize: 10.5 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.text, fontSize: 10.5 } },
      { type: 'value', name: 'Horas', nameTextStyle: { color: pal.text, fontSize: 10.5 }, splitLine: { show: false }, axisLabel: { color: pal.text, fontSize: 10.5 } }
    ];
    series = [
      { name: 'DAU', type: 'bar', stack: 'f', barMaxWidth: 18, itemStyle: { color: pal.error }, data: rows.map((r) => r.dau) },
      { name: 'DEM', type: 'bar', stack: 'f', barMaxWidth: 18, itemStyle: { color: pal.warn }, data: rows.map((r) => r.dem) },
      { name: 'DUR', type: 'bar', stack: 'f', barMaxWidth: 18, itemStyle: { color: pal.primary }, data: rows.map((r) => r.dur) },
      {
        name: 'Horas Paradas',
        type: 'line',
        yAxisIndex: 1,
        smooth: 0.25,
        symbolSize: 5,
        lineStyle: { width: 2.2, color: pal.violet },
        itemStyle: { color: pal.violet },
        data: rows.map((r) => r.eventHours)
      }
    ];
    formatter = buildAxisTooltipFormatter({
      formatValue: (v, pt) => (pt.seriesName === 'Horas Paradas' ? `${fmt(v, 1)} h` : fmt(v, 0)),
      formatNote: (_, list) => {
        const r = rows[list[0]?.dataIndex];
        return r ? `Total de eventos: ${fmt(r.failures)} · HDF+HEDF ONS: ${fmt(r.forcedHoursSager, 1)} h` : '';
      }
    });
  } else {
    titleEl.textContent = 'Taxa de Falhas (λ) e TEIFa Mensal';
    yAxes = [
      { type: 'value', name: 'λ (/UG·ano)', nameTextStyle: { color: pal.text, fontSize: 10.5 }, splitLine: { lineStyle: { color: pal.grid } }, axisLabel: { color: pal.text, fontSize: 10.5 } },
      { type: 'value', name: 'TEIFa (%)', nameTextStyle: { color: pal.text, fontSize: 10.5 }, splitLine: { show: false }, axisLabel: { color: pal.text, fontSize: 10.5, formatter: '{value}%' } }
    ];
    series = [
      {
        name: 'Taxa λ (/UG·ano)',
        type: 'bar',
        barMaxWidth: 16,
        itemStyle: { color: pal.primary, opacity: 0.82, borderRadius: [3, 3, 0, 0] },
        data: rows.map((r) => r.failureRateYear)
      },
      {
        name: 'TEIFa (%)',
        type: 'line',
        yAxisIndex: 1,
        smooth: 0.25,
        connectNulls: true,
        symbolSize: 5,
        lineStyle: { width: 2.3, color: pal.error },
        itemStyle: { color: pal.error },
        data: rows.map((r) => r.teifaPct)
      }
    ];
    formatter = buildAxisTooltipFormatter({
      formatValue: (v, pt) => (pt.seriesName.includes('TEIFa') ? `${fmt(v, 2)}%` : `${fmt(v, 2)} /UG·ano`)
    });
  }

  chart.setOption({
    animationDuration: 320,
    legend: { top: 2, left: 'center', textStyle: { color: pal.text, fontSize: 11 }, itemWidth: 12, itemHeight: 8 },
    grid: { top: 44, right: 18, bottom: 16, left: 16, containLabel: true },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis' }),
      formatter
    },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: pal.border } },
      axisLabel: { color: pal.text, fontSize: 10.5, hideOverlap: true }
    },
    yAxis: yAxes.map((ax) => ({ ...ax, nameGap: 12 })),
    series
  }, true);
}

function renderPlantChart() {
  const chart = getChart('plants', 'chart-plants');
  if (!chart || !state.data) return;
  const pal = getThemeColors();
  const titleEl = document.getElementById('plant-chart-title');
  const rows = (state.data.plantComparison || []).filter((p) => p.hs > 0 || p.failures > 0 || p.teifa60mOnsPct != null);

  let ordered;
  let series;
  let yUnit = '';
  let formatter;

  if (state.plantMode === 'teifa') {
    titleEl.textContent = 'TEIFa por Usina vs. Referência da Faixa SIN (ONS)';
    yUnit = '%';
    ordered = [...rows].sort((a, b) => (b.teifaPeriodPct ?? -1) - (a.teifaPeriodPct ?? -1));
    series = [
      {
        name: 'TEIFa Recorte (%)',
        type: 'bar',
        barMaxWidth: 22,
        data: ordered.map((p) => ({
          value: p.teifaPeriodPct ?? 0,
          itemStyle: {
            borderRadius: [4, 4, 0, 0],
            color: p.sinBandTeifaPct != null && p.teifaPeriodPct > p.sinBandTeifaPct ? pal.error : pal.primary
          }
        }))
      },
      {
        name: 'Benchmark Faixa SIN (%)',
        type: 'scatter',
        symbol: 'diamond',
        symbolSize: 10,
        itemStyle: { color: pal.warn, borderColor: pal.dark ? '#0b0f12' : '#fff', borderWidth: 1 },
        data: ordered.map((p) => p.sinBandTeifaPct)
      }
    ];
    formatter = (params) => {
      const p = ordered[params?.[0]?.dataIndex];
      if (!p) return '';
      const delta = p.teifaPeriodPct != null && p.sinBandTeifaPct != null ? p.teifaPeriodPct - p.sinBandTeifaPct : null;
      return renderTooltipCard({
        title: `${p.name} (${p.acronym})`,
        subtitle: `${p.complex} · ${p.nrUgs} UGs (${p.turbine})${p.sinBandLabel ? ` · Faixa ${p.sinFaixa} (${p.sinBandLabel})` : ''}`,
        badge: p.teifaPeriodPct != null ? `${fmt(p.teifaPeriodPct, 2)}%` : '—',
        accentColor: delta != null && delta > 0 ? pal.error : pal.success,
        rows: [
          {
            label: 'TEIFa no Recorte',
            value: p.teifaPeriodPct != null ? `${fmt(p.teifaPeriodPct, 2)}%` : '—',
            color: pal.primary,
            delta: delta != null ? `${delta >= 0 ? '+' : ''}${fmt(delta, 2)} p.p.` : '',
            deltaTone: delta != null ? (delta <= 0 ? 'pos' : 'neg') : ''
          },
          { label: 'Benchmark Faixa SIN (ONS)', value: p.sinBandTeifaPct != null ? `${fmt(p.sinBandTeifaPct, 2)}%` : '—', color: pal.warn },
          { label: 'TEIFa 60m Oficial ONS', value: p.teifa60mOnsPct != null ? `${fmt(p.teifa60mOnsPct, 2)}%` : '—' },
          { label: 'Ocorrências / Horas ONS', value: `${fmt(p.failures)} falhas · ${fmt(p.forcedHoursSager, 0)} h`, muted: true },
          ...(p.ajiEligible && p.ajiImpactBrl != null && p.ajiImpactBrl !== 0 ? [{ label: 'Impacto AjI (ΔID × GAG)', value: fmtSignedCurrency(p.ajiImpactBrl), color: pal.error }] : [])
        ],
        note: 'Clique na barra para filtrar esta usina.'
      });
    };
  } else if (state.plantMode === 'rate') {
    titleEl.textContent = 'Taxa de Falhas por Usina (falhas / UG·ano)';
    ordered = [...rows].sort((a, b) => (b.failureRateYear ?? -1) - (a.failureRateYear ?? -1));
    series = [{
      name: 'Taxa λ (/UG·ano)',
      type: 'bar',
      barMaxWidth: 24,
      data: ordered.map((p) => ({
        value: p.failureRateYear ?? 0,
        itemStyle: { borderRadius: [4, 4, 0, 0], color: pal.primary }
      }))
    }];
    formatter = (params) => {
      const p = ordered[params?.[0]?.dataIndex];
      if (!p) return '';
      return renderTooltipCard({
        title: `${p.name} (${p.acronym})`,
        subtitle: `${p.nrUgs} UGs · ${fmt(p.powerMw, 0)} MW`,
        accentColor: pal.primary,
        rows: [
          { label: 'Taxa de Falhas (λ)', value: p.failureRateYear != null ? `${fmt(p.failureRateYear, 2)} /UG·ano` : '—', color: pal.primary },
          { label: 'Total de Falhas', value: `${fmt(p.failures)} (DAU ${p.dau} · DEM ${p.dem} · DUR ${p.dur})` },
          { label: 'Meta CTG (100%)', value: p.ctgGoal100 != null ? `${fmt(p.ctgGoal100)} falhas/ano` : '—' },
          { label: 'Riscos Abertos / Notas H2', value: `${fmt(p.openRisks)} riscos · ${fmt(p.sapH2)} H2`, muted: true }
        ]
      });
    };
  } else {
    titleEl.textContent = 'MTBF Operacional por Usina (horas)';
    ordered = [...rows].filter((p) => p.mtbf != null).sort((a, b) => a.mtbf - b.mtbf);
    series = [{
      name: 'MTBF (h)',
      type: 'bar',
      barMaxWidth: 24,
      data: ordered.map((p) => ({
        value: p.mtbf,
        itemStyle: { borderRadius: [4, 4, 0, 0], color: pal.success }
      }))
    }];
    formatter = (params) => {
      const p = ordered[params?.[0]?.dataIndex];
      if (!p) return '';
      return renderTooltipCard({
        title: `${p.name} (${p.acronym})`,
        subtitle: `Ordenado do menor (pior) ao maior MTBF`,
        accentColor: pal.success,
        rows: [
          { label: 'MTBF Operação', value: `${fmt(p.mtbf, 0)} h`, color: pal.success },
          { label: 'MTTR Médio', value: p.mttr != null ? `${fmt(p.mttr, 1)} h` : '—' },
          { label: 'Horas em Serviço (HS)', value: `${fmt(p.hs, 0)} h` },
          { label: 'Ocorrências', value: fmt(p.failures), muted: true }
        ]
      });
    };
  }

  chart.setOption({
    animationDuration: 320,
    legend: { top: 2, left: 'center', textStyle: { color: pal.text, fontSize: 11 } },
    grid: { top: 38, right: 16, bottom: 16, left: 16, containLabel: true },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' } }),
      formatter
    },
    xAxis: {
      type: 'category',
      data: ordered.map((p) => p.acronym),
      axisLine: { lineStyle: { color: pal.border } },
      axisLabel: {
        color: pal.text,
        fontSize: 11,
        fontWeight: 600,
        interval: 0,
        rotate: ordered.length > 11 ? 25 : 0
      }
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.text, fontSize: 10.5, formatter: yUnit ? `{value}${yUnit}` : '{value}' }
    },
    series
  }, true);

  chart.off('click');
  chart.on('click', (params) => {
    const clicked = ordered[params.dataIndex];
    if (!clicked) return;
    state.plant = String(state.plant) === String(clicked.plantId) ? '' : String(clicked.plantId);
    state.unit = '';
    loadData();
  });
}

function renderHorizontalBarChart(chartKey, elId, rows, accentColor, emptyText) {
  const chart = getChart(chartKey, elId);
  if (!chart) return;
  const pal = getThemeColors();
  const top = (rows || []).slice(0, 8).reverse();

  if (!top.length) {
    chart.clear();
    chart.setOption({
      title: {
        text: emptyText,
        left: 'center',
        top: 'middle',
        textStyle: { color: pal.text, fontSize: 12.5, fontWeight: 500 }
      }
    });
    return;
  }

  chart.setOption({
    animationDuration: 300,
    grid: { top: 10, right: 36, bottom: 16, left: 12, containLabel: true },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' } }),
      formatter: (params) => {
        const item = top[params?.[0]?.dataIndex];
        if (!item) return '';
        return renderTooltipCard({
          title: item.name,
          badge: `${fmt(item.pct, 1)}%`,
          accentColor,
          rows: [
            { label: 'Ocorrências', value: fmt(item.failures), color: accentColor },
            { label: 'Horas Indisponíveis', value: `${fmt(item.hours, 1)} h` },
            { label: 'MTTR Médio', value: item.mttr != null ? `${fmt(item.mttr, 1)} h` : '—' }
          ]
        });
      }
    },
    xAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: { color: pal.text, fontSize: 10 }
    },
    yAxis: {
      type: 'category',
      data: top.map((r) => r.name),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: pal.title,
        fontSize: 11,
        width: 136,
        overflow: 'truncate',
        ellipsis: '…'
      }
    },
    series: [{
      type: 'bar',
      barMaxWidth: 18,
      data: top.map((r) => r.failures),
      itemStyle: { color: accentColor, borderRadius: [0, 4, 4, 0] },
      label: { show: true, position: 'right', color: pal.text, fontSize: 10.5, formatter: '{c}' }
    }]
  }, true);
}

function renderCausesAndDetailCharts() {
  if (!state.data) return;
  const pal = getThemeColors();
  renderHorizontalBarChart(
    'causes',
    'chart-causes',
    state.data.topRootCauses,
    pal.primary,
    'Sem causas raiz classificadas neste recorte'
  );

  const isMode = state.detailMode === 'mode';
  document.getElementById('detail-chart-title').textContent = isMode
    ? 'Top Modos de Falha'
    : 'Top Equipamentos Ofensores';
  renderHorizontalBarChart(
    'detail',
    'chart-detail',
    isMode ? state.data.topFailureModes : state.data.topEquipments,
    isMode ? pal.error : pal.warn,
    isMode ? 'Sem modos de falha classificados neste recorte' : 'Sem equipamentos classificados neste recorte'
  );
}

function renderInsightCard() {
  if (!state.data) return;
  const container = document.getElementById('fa-insight-body');
  const titleEl = document.getElementById('insight-title');

  if (state.insightMode === 'pyramid') {
    titleEl.textContent = 'Pirâmide de Confiabilidade (SAP · Riscos · SAGER)';
    const p = state.data.reliabilityPyramid;
    const rows = [
      { label: 'Defeitos SAP (Notas H1)', sub: 'Sinais incipientes reportados em campo', val: p.sapDefectsH1, color: '#3eb4e4' },
      { label: 'Anormalidades Preditivas', sub: 'Relatórios de diagnóstico preditivo no período', val: p.predictiveAnomalies, color: '#a78bfa' },
      { label: 'Riscos Abertos (Controle de Riscos)', sub: `${fmt(p.criticalOpenRisks)} marcados para relatório crítico`, val: p.openRisks, color: '#f59721' },
      { label: 'Falhas SAP (Notas H2)', sub: 'Ordens/notas corretivas de falha funcional', val: p.sapFailuresH2, color: '#f97316' },
      { label: 'Paradas Forçadas (SAGER)', sub: `${fmt(p.intempestiveOutages)} intempestivas (DAU + DEM)`, val: p.forcedOutages, color: '#ec4023' }
    ];
    container.innerHTML = `<div class="fa-pyramid">${rows.map((r) => `
      <div class="fa-pyramid-row" style="--pyr-color:${r.color}">
        <div class="fa-pyramid-label">
          <strong>${esc(r.label)}</strong>
          <small>${esc(r.sub)}</small>
        </div>
        <span class="fa-pyramid-val">${fmt(r.val)}</span>
      </div>
    `).join('')}</div>`;
    return;
  }

  if (state.insightMode === 'modernization') {
    titleEl.textContent = 'UGs Modernizadas vs. Originais';
    const m = state.data.modernizationComparison;
    if (!m.available) {
      container.innerHTML = '<div class="fa-empty">Selecione Ilha Solteira, Jupiá ou todas as usinas para comparar UGs modernizadas × originais.</div>';
      return;
    }
    const renderCol = (g) => `
      <div class="fa-mod-card">
        <h3><span>${esc(g.label)}</span><span class="fa-mini-tag">${fmt(g.units)} UGs</span></h3>
        <div class="fa-mod-metrics">
          <span>Ocorrências</span><strong>${fmt(g.failures)}</strong>
          <span>Horas Totais</span><strong>${fmt(g.hours, 1)} h</strong>
          <span>MTBF Operação</span><strong>${g.mtbf != null ? `${fmt(g.mtbf)} h` : '—'}</strong>
          <span>MTTR Médio</span><strong>${g.mttr != null ? `${fmt(g.mttr, 1)} h` : '—'}</strong>
          <span>Taxa λ (/UG·ano)</span><strong>${g.failureRateYear != null ? fmt(g.failureRateYear, 2) : '—'}</strong>
          <span>TEIFa Recorte</span><strong>${g.teifaPct != null ? `${fmt(g.teifaPct, 2)}%` : '—'}</strong>
        </div>
      </div>
    `;
    container.innerHTML = `
      <div class="fa-mod-grid">${renderCol(m.modernized)}${renderCol(m.nonModernized)}</div>
      <p class="fa-mod-note">${esc(m.scopeNote)}.</p>
    `;
    return;
  }

  titleEl.textContent = 'Distribuição por Origem Regulatória (SAGER)';
  const origins = (state.data.originBreakdown || []).slice(0, 6);
  if (!origins.length) {
    container.innerHTML = '<div class="fa-empty">Nenhuma origem registrada neste recorte.</div>';
    return;
  }
  const maxPct = Math.max(...origins.map((o) => o.pct), 1);
  container.innerHTML = `<div class="fa-origin-list">${origins.map((o) => `
    <div class="fa-origin-item" title="${esc(o.label)}">
      <div class="fa-origin-top">
        <span>${esc(o.label)}</span>
        <strong>${fmt(o.failures)} (${fmt(o.pct, 1)}%) · ${fmt(o.hours, 0)} h</strong>
      </div>
      <div class="fa-bar-track"><div class="fa-bar-fill" style="width:${Math.max(3, (o.pct / maxPct) * 100)}%"></div></div>
    </div>
  `).join('')}</div>`;
}

const SCATTER_PLANT_PALETTE = [
  '#2563EB', '#F97316', '#10B981', '#EF4444', '#8B5CF6', '#06B6D4', '#EC4899',
  '#EAB308', '#3730A3', '#84CC16', '#9F1239', '#0F766E', '#B45309', '#64748B'
];

function getFilteredUnits() {
  if (!state.data) return [];
  const q = state.unitSearch.trim().toLowerCase();
  return (state.data.unitRanking || []).filter((u) => {
    if (!q) return true;
    return `${u.plantShortName} ${u.plantAcronym} ${u.unitName} ${u.turbine} ${u.topSystem}`.toLowerCase().includes(q);
  });
}

function buildUnitGanttTooltipHtml(u, accentColor, quadrantLabel = '') {
  const teifaText = u.teifaPct != null ? `${fmt(u.teifaPct, 2)}%` : '—';
  const rateText = u.failureRateYear != null ? `${fmt(u.failureRateYear, 2)} /ano` : '—';
  const hoursText = `${fmt(u.eventHours, 1)} h`;
  const badge = quadrantLabel || (u.modernized ? 'Modernizada · MOD' : `TEIFa ${teifaText}`);
  const kv = (label, value) => (
    `<div class="gantt-tip-kv"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`
  );
  return `
    <div class="cascade-tip" style="--tip-accent:${esc(accentColor)};">
      <div class="gantt-tip-head">
        <strong class="gantt-tip-title">${esc(u.plantShortName)} (${esc(u.plantAcronym)}) · ${esc(u.unitName)}${u.modernized ? ' · MOD' : ''}</strong>
        <span class="gantt-tip-badge">${esc(badge)}</span>
      </div>
      <div class="gantt-tip-sub">Turbina ${esc(u.turbine || '—')} · ${fmt(u.powerMw, 1)} MW</div>
      <div class="gantt-tip-hours">
        <div class="gantt-tip-hour-pill"><span>TEIFa (%)</span><strong>${esc(teifaText)}</strong></div>
        <div class="gantt-tip-hour-pill"><span>Horas Paradas</span><strong>${esc(hoursText)}</strong></div>
        <div class="gantt-tip-hour-pill"><span>Taxa λ (/ano)</span><strong>${esc(rateText)}</strong></div>
      </div>
      <div class="gantt-tip-grid">
        ${kv('Falhas', `${fmt(u.failures)}`)}
        ${kv('DAU / DEM / DUR', `${fmt(u.dau)} / ${fmt(u.dem)} / ${fmt(u.dur)}`)}
        ${kv('MTBF Operação', u.mtbf != null ? `${fmt(u.mtbf, 0)} h` : '—')}
        ${kv('MTTR Médio', u.mttr != null ? `${fmt(u.mttr, 1)} h` : '—')}
        ${kv('CHT Atual', u.chtAtual != null ? `${fmt(u.chtAtual, 0)} h` : '—')}
        ${kv('Principal Sistema', u.topSystem || '—')}
      </div>
      <div class="gantt-tip-hint">Clique no ponto para filtrar esta UG · Arraste para dar zoom por área</div>
    </div>
  `;
}

function updateUnitsCountPill() {
  const allFiltered = getFilteredUnits();
  const pill = document.getElementById('units-count');
  if (!pill) return;
  if (state.unitsBrushIds) {
    const selectedCount = allFiltered.filter((u) => state.unitsBrushIds.has(String(u.unitId))).length;
    pill.textContent = `${fmt(selectedCount)} / ${fmt(allFiltered.length)} UGs`;
  } else {
    pill.textContent = `${fmt(allFiltered.length)} UGs`;
  }
}

function renderUnitsBrushBar(selectedUnits) {
  const bar = document.getElementById('units-brush-bar');
  const metricsEl = document.getElementById('units-brush-metrics');
  const toListBtn = document.getElementById('units-brush-to-list');
  if (!bar || !metricsEl) return;

  if (!state.unitsBrushIds) {
    bar.hidden = true;
    metricsEl.innerHTML = '';
    updateUnitsCountPill();
    return;
  }

  const list = selectedUnits || getFilteredUnits().filter((u) => state.unitsBrushIds.has(String(u.unitId)));
  bar.hidden = false;
  updateUnitsCountPill();

  if (!list.length) {
    metricsEl.innerHTML = '<span class="fa-brush-chip"><strong>Nenhuma UG dentro da área selecionada.</strong></span>';
    if (toListBtn) toListBtn.hidden = true;
    return;
  }

  const plantsCount = new Set(list.map((u) => u.plantId)).size;
  const totalFailures = list.reduce((s, u) => s + (Number(u.failures) || 0), 0);
  const totalDau = list.reduce((s, u) => s + (Number(u.dau) || 0), 0);
  const totalDem = list.reduce((s, u) => s + (Number(u.dem) || 0), 0);
  const totalDur = list.reduce((s, u) => s + (Number(u.dur) || 0), 0);
  const totalHours = list.reduce((s, u) => s + (Number(u.eventHours) || 0), 0);
  const totalMw = list.reduce((s, u) => s + (Number(u.powerMw) || 0), 0);
  const teifaVals = list.map((u) => Number(u.teifaPct)).filter(Number.isFinite);
  const avgTeifa = teifaVals.length ? teifaVals.reduce((s, v) => s + v, 0) / teifaVals.length : null;
  const rateVals = list.map((u) => Number(u.failureRateYear)).filter(Number.isFinite);
  const avgRate = rateVals.length ? rateVals.reduce((s, v) => s + v, 0) / rateVals.length : null;

  const sysCount = new Map();
  for (const u of list) {
    const sys = String(u.topSystem || '').trim();
    if (!sys || sys === '—' || sys === 'Não classificado') continue;
    sysCount.set(sys, (sysCount.get(sys) || 0) + (Number(u.failures) || 1));
  }
  const topSys = [...sysCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '—';

  const chip = (label, value) => `<span class="fa-brush-chip"><span>${esc(label)}</span><strong>${esc(value)}</strong></span>`;
  metricsEl.innerHTML = [
    chip('Área', `${fmt(list.length)} UG(s) · ${fmt(plantsCount)} UHE(s)`),
    chip('Falhas', `${fmt(totalFailures)} (${fmt(totalDau)}/${fmt(totalDem)}/${fmt(totalDur)})`),
    chip('Horas Paradas', `${fmt(totalHours, 1)} h`),
    chip('TEIFa Média', avgTeifa != null ? `${fmt(avgTeifa, 2)}%` : '—'),
    chip('Taxa λ Média', avgRate != null ? `${fmt(avgRate, 2)} /ano` : '—'),
    chip('Potência', `${fmt(totalMw, 0)} MW`),
    chip('Top Sistema', topSys)
  ].join('');

  if (toListBtn) {
    toListBtn.hidden = false;
    toListBtn.textContent = state.unitsViewMode === 'list' ? 'Voltar ao Scatter' : `Ver na Lista (${fmt(list.length)})`;
  }
}

function activateScatterBoxZoom(chart) {
  if (!chart || chart.isDisposed()) return;
  chart.dispatchAction({
    type: 'takeGlobalCursor',
    key: 'dataZoomSelect',
    dataZoomSelectActive: true
  });
}

function setBrushCursorActive(active, { restoreZoom = true } = {}) {
  state.unitsBrushActive = Boolean(active);
  const btn = document.getElementById('units-brush-toggle');
  if (btn) {
    btn.classList.toggle('is-active', state.unitsBrushActive);
    btn.setAttribute('aria-pressed', String(state.unitsBrushActive));
  }
  const chart = state.charts.unitsScatter;
  if (chart && !chart.isDisposed()) {
    if (state.unitsBrushActive) {
      chart.dispatchAction({
        type: 'takeGlobalCursor',
        key: 'brush',
        brushOption: {
          brushType: 'rect',
          brushMode: 'single'
        }
      });
    } else if (restoreZoom && state.unitsViewMode === 'scatter') {
      activateScatterBoxZoom(chart);
    } else {
      chart.dispatchAction({
        type: 'takeGlobalCursor',
        key: 'brush',
        brushOption: { brushType: false }
      });
    }
  }
}

function clearUnitsBrush() {
  state.unitsBrushIds = null;
  setBrushCursorActive(false);
  const chart = state.charts.unitsScatter;
  if (chart && !chart.isDisposed()) {
    chart.dispatchAction({ type: 'brush', areas: [] });
  }
  renderUnitsBrushBar(null);
  renderUnitsTable();
}

function renderUnitsScatterChart() {
  if (!state.data) return;
  const rows = getFilteredUnits();
  updateUnitsCountPill();

  if (state.unitsViewMode !== 'scatter') return;
  const chart = getChart('unitsScatter', 'chart-units-scatter');
  if (!chart) return;
  const pal = getThemeColors();
  const footEl = document.getElementById('units-scatter-foot');

  const plotRows = rows.filter((u) => (
    Number.isFinite(Number(u.failureRateYear)) || Number.isFinite(Number(u.teifaPct)) || Number.isFinite(Number(u.eventHours))
  ));

  if (!plotRows.length) {
    chart.clear();
    chart.setOption({
      title: {
        text: 'Nenhuma unidade geradora encontrada para os filtros aplicados.',
        left: 'center',
        top: 'middle',
        textStyle: { color: pal.text, fontSize: 12.5, fontWeight: 500 }
      }
    });
    return;
  }

  const maxHours = Math.max(...plotRows.map((u) => Math.max(0, Number(u.eventHours) || 0)), 1);
  const bubbleSize = (hours) => {
    const h = Math.max(0, Number(hours) || 0);
    return Math.round(11 + 33 * Math.sqrt(h / maxHours));
  };

  const validRates = plotRows.map((u) => Number(u.failureRateYear) || 0);
  const validTeifas = plotRows.map((u) => Number(u.teifaPct) || 0);
  const avgRate = validRates.reduce((s, v) => s + v, 0) / validRates.length;
  const avgTeifa = validTeifas.reduce((s, v) => s + v, 0) / validTeifas.length;
  const xMaxBound = Number((Math.max(...validRates, 0.5) * 1.08).toFixed(2));
  const yMaxBound = Number((Math.max(...validTeifas, 0.5) * 1.1).toFixed(2));

  // Agrupa por Usina para legenda e cores consistentes
  const plantGroups = new Map();
  const plantOrder = [];
  for (const u of plotRows) {
    const key = String(u.plantAcronym || u.plantShortName);
    if (!plantGroups.has(key)) {
      const color = SCATTER_PLANT_PALETTE[plantOrder.length % SCATTER_PLANT_PALETTE.length];
      plantGroups.set(key, { name: u.plantShortName, acronym: key, color, items: [] });
      plantOrder.push(key);
    }
    plantGroups.get(key).items.push(u);
  }

  const tooltipBg = pal.dark ? '#172536' : '#ffffff';
  const tooltipBorder = pal.dark ? '#2d465e' : '#c2c7cf';

  const qColors = pal.dark
    ? {
      ok: 'rgba(34, 197, 94, 0.10)',
      chronic: 'rgba(245, 158, 11, 0.10)',
      acute: 'rgba(249, 115, 22, 0.11)',
      critical: 'rgba(239, 68, 68, 0.13)',
      acuteTxt: 'rgba(251, 146, 60, 0.72)',
      critTxt: 'rgba(248, 113, 113, 0.78)'
    }
    : {
      ok: 'rgba(34, 197, 94, 0.065)',
      chronic: 'rgba(245, 158, 11, 0.065)',
      acute: 'rgba(249, 115, 22, 0.065)',
      critical: 'rgba(239, 68, 68, 0.075)',
      acuteTxt: 'rgba(194, 65, 12, 0.58)',
      critTxt: 'rgba(185, 28, 28, 0.62)'
    };

  const quadrantBackdropSeries = {
    name: '_quadrants',
    type: 'scatter',
    silent: true,
    legendHoverLink: false,
    tooltip: { show: false },
    z: 0,
    data: [],
    markArea: {
      silent: true,
      z: 0,
      data: [
        [
          { xAxis: 0, yAxis: 0, itemStyle: { color: qColors.ok } },
          { xAxis: avgRate, yAxis: avgTeifa }
        ],
        [
          { xAxis: avgRate, yAxis: 0, itemStyle: { color: qColors.chronic } },
          { xAxis: xMaxBound, yAxis: avgTeifa }
        ],
        [
          {
            name: 'Agudo (TEIFa > média)',
            xAxis: 0,
            yAxis: avgTeifa,
            itemStyle: { color: qColors.acute },
            label: {
              show: true,
              position: 'insideTopLeft',
              distance: 8,
              color: qColors.acuteTxt,
              fontSize: 10.5,
              fontWeight: 600
            }
          },
          { xAxis: avgRate, yAxis: yMaxBound }
        ],
        [
          {
            name: 'Crítico · Bad Actors (λ e TEIFa > média)',
            xAxis: avgRate,
            yAxis: avgTeifa,
            itemStyle: { color: qColors.critical },
            label: {
              show: true,
              position: 'insideTopRight',
              distance: 8,
              color: qColors.critTxt,
              fontSize: 10.5,
              fontWeight: 600
            }
          },
          { xAxis: xMaxBound, yAxis: yMaxBound }
        ]
      ]
    },
    markLine: {
      silent: true,
      symbol: 'none',
      z: 1,
      lineStyle: { type: 'dashed', color: pal.border, width: 1.2 },
      label: {
        color: pal.text,
        fontSize: 10,
        backgroundColor: pal.dark ? 'rgba(13,27,42,0.85)' : 'rgba(255,255,255,0.88)',
        padding: [2, 5],
        borderRadius: 4
      },
      data: [
        { xAxis: avgRate, label: { formatter: `Média λ: ${fmt(avgRate, 2)}`, position: 'insideEndTop' } },
        { yAxis: avgTeifa, label: { formatter: `Média TEIFa: ${fmt(avgTeifa, 2)}%`, position: 'insideEndTop' } }
      ]
    }
  };

  const plantSeries = [...plantGroups.values()].map((grp) => ({
    name: grp.name,
    type: 'scatter',
    z: 3,
    emphasis: {
      focus: 'self',
      scale: 1.18,
      itemStyle: {
        opacity: 1,
        borderColor: pal.title,
        borderWidth: 2
      }
    },
    label: {
      show: true,
      position: 'top',
      distance: 4,
      color: pal.text,
      fontSize: 10,
      fontWeight: 600,
      formatter: (p) => {
        const u = p.data?.unit;
        return u ? `${u.plantAcronym} ${u.unitName}` : '';
      }
    },
    labelLayout: { hideOverlap: true },
    data: grp.items.map((u) => {
      const x = Number.isFinite(Number(u.failureRateYear)) ? Number(u.failureRateYear) : 0;
      const y = Number.isFinite(Number(u.teifaPct)) ? Number(u.teifaPct) : 0;
      const h = Math.max(0, Number(u.eventHours) || 0);
      const isSelected = String(state.unit) === String(u.unitId);
      return {
        value: [x, y, h],
        unit: u,
        plantColor: grp.color,
        symbolSize: bubbleSize(h),
        itemStyle: {
          color: grp.color,
          opacity: isSelected ? 0.98 : 0.82,
          borderColor: isSelected ? pal.title : (pal.dark ? '#0d1b2a' : '#ffffff'),
          borderWidth: isSelected ? 2.6 : 1.3
        }
      };
    })
  }));

  const series = [quadrantBackdropSeries, ...plantSeries];

  chart.setOption({
    animationDuration: 320,
    legend: {
      type: 'scroll',
      data: plantSeries.map((s) => s.name),
      top: 6,
      left: 'center',
      width: '72%',
      itemWidth: 10,
      itemHeight: 10,
      itemGap: 12,
      textStyle: { color: pal.text, fontSize: 11 },
      pageTextStyle: { color: pal.text }
    },
    brush: {
      toolbox: ['rect', 'polygon', 'clear'],
      xAxisIndex: 0,
      yAxisIndex: 0,
      throttleType: 'debounce',
      throttleDelay: 120,
      brushStyle: {
        borderWidth: 1.5,
        color: pal.dark ? 'rgba(62, 180, 228, 0.16)' : 'rgba(0, 91, 172, 0.12)',
        borderColor: pal.primary
      },
      outOfBrush: {
        colorAlpha: 0.18
      }
    },
    toolbox: {
      top: 4,
      right: 14,
      itemSize: 14,
      iconStyle: { borderColor: pal.text },
      emphasis: { iconStyle: { borderColor: pal.primary } },
      feature: {
        brush: {
          type: ['rect', 'polygon', 'clear'],
          title: {
            rect: 'Selecionar área (retângulo)',
            polygon: 'Selecionar área (laço livre)',
            clear: 'Limpar seleção de área'
          }
        },
        dataZoom: {
          title: { zoom: 'Zoom por área', back: 'Voltar zoom' }
        },
        restore: { title: 'Resetar zoom' }
      }
    },
    tooltip: {
      trigger: 'item',
      renderMode: 'html',
      confine: true,
      padding: 0,
      backgroundColor: tooltipBg,
      borderColor: tooltipBorder,
      borderWidth: 1,
      extraCssText: 'border-radius: 10px; box-shadow: 0 14px 32px rgba(15, 23, 42, 0.22); overflow: hidden; min-width: 280px; max-width: 350px;',
      textStyle: { color: pal.title, fontFamily: 'Inter, sans-serif', fontSize: 11.5 },
      formatter: (params) => {
        const u = params?.data?.unit;
        if (!u) return '';
        const x = Number(u.failureRateYear) || 0;
        const y = Number(u.teifaPct) || 0;
        let quadrantLabel = 'Controlado';
        let accent = pal.success;
        if (x > avgRate && y > avgTeifa) {
          quadrantLabel = 'Crítico · Bad Actor';
          accent = pal.error;
        } else if (y > avgTeifa) {
          quadrantLabel = 'Agudo (TEIFa > média)';
          accent = '#f97316';
        } else if (x > avgRate) {
          quadrantLabel = 'Crônico (λ > média)';
          accent = pal.warn;
        }
        return buildUnitGanttTooltipHtml(u, accent, quadrantLabel);
      }
    },
    grid: { top: 72, right: 24, bottom: 38, left: 20, containLabel: true },
    xAxis: {
      type: 'value',
      name: 'Taxa de Falhas λ (/ano)',
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: pal.text, fontSize: 11, fontWeight: 600 },
      scale: true,
      min: 0,
      max: xMaxBound,
      axisLine: { lineStyle: { color: pal.border } },
      splitLine: { lineStyle: { color: pal.grid, type: 'dashed' } },
      axisLabel: { color: pal.text, fontSize: 10.5 }
    },
    yAxis: {
      type: 'value',
      name: 'TEIFa (%)',
      nameGap: 14,
      nameTextStyle: { color: pal.text, fontSize: 11, fontWeight: 600 },
      scale: true,
      min: 0,
      max: yMaxBound,
      axisLine: { lineStyle: { color: pal.border } },
      splitLine: { lineStyle: { color: pal.grid, type: 'dashed' } },
      axisLabel: { color: pal.text, fontSize: 10.5, formatter: (v) => `${fmt(v, 1)}%` }
    },
    series
  }, true);

  chart.off('brushSelected');
  chart.on('brushSelected', (params) => {
    const batch = params?.batch?.[0];
    if (!batch) return;
    const hasArea = Array.isArray(batch.areas) && batch.areas.length > 0;
    if (!hasArea) {
      if (state.unitsBrushIds !== null) {
        state.unitsBrushIds = null;
        renderUnitsBrushBar(null);
        renderUnitsTable();
      }
      return;
    }
    const selectedUnits = [];
    const selectedIds = new Set();
    for (const sEntry of batch.selected || []) {
      const ser = series[sEntry.seriesIndex];
      if (!ser) continue;
      for (const idx of sEntry.dataIndex || []) {
        const u = ser.data?.[idx]?.unit;
        if (u && !selectedIds.has(String(u.unitId))) {
          selectedIds.add(String(u.unitId));
          selectedUnits.push(u);
        }
      }
    }
    state.unitsBrushIds = selectedIds;
    renderUnitsBrushBar(selectedUnits);
    renderUnitsTable();
  });

  if (state.unitsBrushActive) {
    chart.dispatchAction({
      type: 'takeGlobalCursor',
      key: 'brush',
      brushOption: { brushType: 'rect', brushMode: 'single' }
    });
  } else {
    activateScatterBoxZoom(chart);
  }

  chart.off('click');
  chart.on('click', (params) => {
    const u = params?.data?.unit;
    if (!u) return;
    if (String(state.unit) === String(u.unitId)) {
      state.unit = '';
    } else {
      state.plant = String(u.plantId);
      state.unit = String(u.unitId);
    }
    loadData();
  });

  if (footEl) {
    footEl.textContent = `Eixo X: Taxa λ (/ano) · Eixo Y: TEIFa (%) · Tamanho: Horas Paradas (máx. ${fmt(maxHours, 0)} h) · Médias: λ = ${fmt(avgRate, 2)} /ano e TEIFa = ${fmt(avgTeifa, 2)}% · Arraste no gráfico para zoom por área ou clique em "Selecionar área" para resumir um grupo.`;
  }
}

function setUnitsViewMode(mode) {
  state.unitsViewMode = mode === 'list' ? 'list' : 'scatter';
  const isScatter = state.unitsViewMode === 'scatter';
  document.getElementById('units-scatter-wrap').hidden = !isScatter;
  document.getElementById('units-list-wrap').hidden = isScatter;
  document.querySelectorAll('#units-view-mode button[data-mode]').forEach((b) => {
    const active = b.dataset.mode === state.unitsViewMode;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  if (isScatter) {
    renderUnitsScatterChart();
    window.requestAnimationFrame(() => state.charts.unitsScatter?.resize());
  } else {
    setBrushCursorActive(false, { restoreZoom: false });
    renderUnitsTable();
  }
  if (state.unitsBrushIds) renderUnitsBrushBar();
}

function renderUnitsTable() {
  if (!state.data) return;
  const allFiltered = getFilteredUnits();
  const rows = state.unitsBrushIds
    ? allFiltered.filter((u) => state.unitsBrushIds.has(String(u.unitId)))
    : allFiltered;

  const key = state.unitSortKey;
  const dir = state.unitSortDir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    const va = a[key];
    const vb = b[key];
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'string') return va.localeCompare(String(vb), 'pt-BR') * dir;
    return (Number(va) - Number(vb)) * dir;
  });

  updateUnitsCountPill();
  const tbody = document.getElementById('units-body');

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="14" class="fa-empty">Nenhuma unidade geradora encontrada para os filtros aplicados.</td></tr>';
    return;
  }

  tbody.innerHTML = rows.map((u) => {
    const selected = String(state.unit) === String(u.unitId);
    const teifaCls = u.teifaPct != null ? (u.teifaPct > 2.0 ? 'fa-val-err' : u.teifaPct > 1.2 ? 'fa-val-warn' : 'fa-val-ok') : '';
    return `<tr class="fa-unit-row${selected ? ' is-selected' : ''}" data-plant-id="${u.plantId}" data-unit-id="${u.unitId}" title="Clique para filtrar esta unidade geradora">
      <td><strong>${esc(u.plantShortName)}</strong> <small>(${esc(u.plantAcronym)})</small></td>
      <td>${esc(u.unitName)}${u.modernized ? '<span class="fa-badge-mod">MOD</span>' : ''}</td>
      <td>${esc(u.turbine)}</td>
      <td class="num">${fmt(u.powerMw, 1)}</td>
      <td class="num"><strong>${fmt(u.failures)}</strong></td>
      <td class="num">${fmt(u.dau)} / ${fmt(u.dem)} / ${fmt(u.dur)}</td>
      <td class="num">${fmt(u.eventHours, 1)}</td>
      <td class="num">${u.energyMwh != null ? fmt(u.energyMwh, 0) : '—'}</td>
      <td class="num">${u.mtbf != null ? fmt(u.mtbf, 0) : '—'}</td>
      <td class="num">${u.mttr != null ? fmt(u.mttr, 1) : '—'}</td>
      <td class="num">${u.failureRateYear != null ? fmt(u.failureRateYear, 2) : '—'}</td>
      <td class="num ${teifaCls}">${u.teifaPct != null ? `${fmt(u.teifaPct, 2)}%` : '—'}</td>
      <td class="num">${u.chtAtual != null ? fmt(u.chtAtual, 0) : '—'}</td>
      <td>${esc(u.topSystem)}</td>
    </tr>`;
  }).join('');
}

function syncBankLink() {
  const link = document.getElementById('fa-open-bank');
  if (!link) return;
  const hasBank = canAccess('ENGENHARIA', 'VISUALIZAR', null, 'BANCO_FALHAS');
  link.hidden = !hasBank;
  if (!hasBank) return;
  const params = new URLSearchParams();
  if (state.period) params.set('period', state.period);
  if (state.scope) params.set('scope', state.scope);
  if (state.complex) params.set('complex', state.complex);
  if (state.plant) params.set('plant', state.plant);
  if (state.unit) params.set('unit', state.unit);
  if (state.system) params.set('system', state.system);
  const qs = params.toString();
  link.href = qs ? `/failure-bank.html?${qs}` : '/failure-bank.html';
}

function renderAll() {
  if (!state.data) return;
  syncFilterCatalogs(state, state.data.catalogs);
  syncBankLink();
  document.getElementById('fa-dashboard-description').textContent = ctgDescriptions[state.ctg];
  renderSidebarMeta(state.data);
  renderKpis(state.data);
  renderParetoChart();
  renderJackKnifeChart();
  renderTrendChart();
  renderPlantChart();
  renderCausesAndDetailCharts();
  renderInsightCard();
  renderUnitsScatterChart();
  renderUnitsTable();
}

let activeRequestId = 0;

async function loadData() {
  const reqId = ++activeRequestId;
  showBanner('');
  const params = buildFilterParams(state);

  const page = document.getElementById('fa-page');
  page.setAttribute('aria-busy', 'true');
  try {
    const data = await getJson(`/api/failure-analysis?${params.toString()}`, { dedupe: false });
    if (reqId !== activeRequestId) return;
    state.data = data;
    state.unitsBrushIds = null;
    state.unitsBrushActive = false;
    const brushBtn = document.getElementById('units-brush-toggle');
    if (brushBtn) {
      brushBtn.classList.remove('is-active');
      brushBtn.setAttribute('aria-pressed', 'false');
    }
    const brushBar = document.getElementById('units-brush-bar');
    if (brushBar) brushBar.hidden = true;
    renderAll();
  } catch (error) {
    if (reqId !== activeRequestId) return;
    showBanner(error.message || 'Não foi possível carregar os dados de análise de falhas.');
  } finally {
    if (reqId === activeRequestId) page.removeAttribute('aria-busy');
  }
}

function bindSegmented(containerId, onSelect) {
  const group = document.getElementById(containerId);
  if (!group) return;
  group.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-mode]');
    if (!btn) return;
    group.querySelectorAll('button[data-mode]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    onSelect(btn.dataset.mode);
  });
}

function bindEvents() {
  bindSegmented('pareto-mode', (mode) => {
    state.paretoMode = mode;
    renderParetoChart();
  });
  bindSegmented('trend-mode', (mode) => {
    state.trendMode = mode;
    renderTrendChart();
  });
  bindSegmented('plant-mode', (mode) => {
    state.plantMode = mode;
    renderPlantChart();
  });
  bindSegmented('detail-mode', (mode) => {
    state.detailMode = mode;
    renderCausesAndDetailCharts();
  });
  bindSegmented('insight-mode', (mode) => {
    state.insightMode = mode;
    renderInsightCard();
  });
  bindSegmented('units-view-mode', (mode) => {
    setUnitsViewMode(mode);
  });
  document.getElementById('units-brush-toggle')?.addEventListener('click', () => {
    if (state.unitsViewMode !== 'scatter') {
      setUnitsViewMode('scatter');
      window.requestAnimationFrame(() => setBrushCursorActive(true));
    } else {
      setBrushCursorActive(!state.unitsBrushActive);
    }
  });
  document.getElementById('units-brush-to-list')?.addEventListener('click', () => {
    setUnitsViewMode(state.unitsViewMode === 'list' ? 'scatter' : 'list');
  });
  document.getElementById('units-brush-clear')?.addEventListener('click', () => {
    clearUnitsBrush();
  });

  // Ordenação da tabela de UGs
  document.querySelectorAll('#units-table th[data-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (state.unitSortKey === k) {
        state.unitSortDir = state.unitSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.unitSortKey = k;
        state.unitSortDir = ['plantShortName', 'unitName', 'turbine', 'topSystem'].includes(k) ? 'asc' : 'desc';
      }
      document.querySelectorAll('#units-table th[data-sort]').forEach((h) => {
        h.classList.remove('is-sorted-asc', 'is-sorted-desc');
      });
      th.classList.add(state.unitSortDir === 'asc' ? 'is-sorted-asc' : 'is-sorted-desc');
      renderUnitsTable();
    });
  });

  // Clique em uma linha da tabela de UGs filtra por aquela UG
  document.getElementById('units-body').addEventListener('click', (event) => {
    const tr = event.target.closest('tr[data-unit-id]');
    if (!tr) return;
    const clickedUnit = tr.dataset.unitId;
    const clickedPlant = tr.dataset.plantId;
    if (String(state.unit) === String(clickedUnit)) {
      state.unit = '';
    } else {
      state.plant = clickedPlant;
      state.unit = clickedUnit;
    }
    loadData();
  });

  document.getElementById('units-search').addEventListener('input', (e) => {
    state.unitSearch = e.target.value;
    renderUnitsScatterChart();
    renderUnitsTable();
  });
  window.addEventListener('themechange', () => {
    if (!state.data) return;
    renderParetoChart();
    renderJackKnifeChart();
    renderTrendChart();
    renderPlantChart();
    renderCausesAndDetailCharts();
    renderUnitsScatterChart();
  });

  window.addEventListener('resize', () => {
    Object.values(state.charts).forEach((ch) => ch?.resize());
  });
}

function applyUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const period = params.get('period');
  if (period && /^(60m|12m|all|current-year|\d{4})$/i.test(period)) {
    state.period = period.toLowerCase();
  }
  const scope = params.get('scope');
  if (scope && /^(all_forced|intempestivas|gum|ctg)$/i.test(scope)) {
    state.scope = scope.toLowerCase();
    const el = document.getElementById('fa-scope');
    if (el) el.value = state.scope;
  }
  const ctg = params.get('countedCTG') ?? params.get('ctg');
  if (ctg && ['0', '1', 'all'].includes(ctg)) {
    state.ctg = ctg;
    const el = document.getElementById('fa-ctg');
    if (el) el.value = state.ctg;
  }
  const complex = params.get('complex');
  if (complex) state.complex = complex;
  const plant = params.get('plant');
  if (plant && /^\d+$/.test(plant)) state.plant = plant;
  const unit = params.get('unit');
  if (unit && /^\d+$/.test(unit)) state.unit = unit;
  const system = params.get('system');
  if (system) state.system = system;
}

async function init() {
  replaceLocalIcons();
  await initializeAuthenticatedPage();
  if (!canAccess('ENGENHARIA', 'VISUALIZAR', null, 'ANALISE_FALHAS') && canAccess('FORCED_OUTAGES')) {
    window.location.replace('/failure-bank.html?view=current-year');
    return;
  }
  applyUrlParams();
  for (const id of ['fa-filters', 'fa-dashboard']) document.getElementById(id).hidden = false;
  document.getElementById('fa-refresh').addEventListener('click', loadData);
  bindFilters(state, loadData, { reset: () => createFilterState(defaultFilters) });
  bindEvents();
  await loadData();
}

init().catch((err) => {
  showBanner(err?.message || 'Erro ao inicializar a página.');
});
