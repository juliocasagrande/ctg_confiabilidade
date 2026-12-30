import { fetchExecutiveDashboard, fetchActiveUhes, getJson } from "./api.js";
import { replaceLocalIcons } from "./icons.js";
import { renderSidebarPlants } from "./sidebar.mjs?v=20261230-eng-rbac";
import { initializeAuthenticatedPage } from "./auth-session.js?v=20261230-eng-rbac";
import { createToast } from "./ui-feedback.mjs?v=20261207-3";
import { buildPlantRateReferenceSeries } from "./plant-rate-references.mjs?v=20261211-canoas-2";
import { evaluatePlanPlant } from "./fid-plan-model.mjs?v=20261215-1";

const charts = [];
let projectionChart = null;
let activeProjectionMode = "bars";
let fidTimeChart = null;
let fidTimeData = null;
let fidTimeRequestId = 0;
let activeFidTimeMode = "annual";
const fidTimeSeries = new Map();
const fidTimeMonthlySeries = new Map();
const fidTimeNumber = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const FID_TIME_MONTH_SHORT = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const FID_TIME_MONTH_FULL = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
let evolutionChart = null;
let activeEvolutionMode = "id";
let selectedEvolutionPlantId = "";
let outagesChart = null;
let activeOutagesMode = "forced";
let selectedOutageComplex = "";
let selectedTeifaPlantId = "";
let executiveData = null;
let uheData = { items: [], complexes: [] };
const showToast = createToast("#toast", 2500);
let executiveRequestId = 0;

/** Escapa conteúdo recebido pela API antes de montar HTML dinâmico. */
function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/** Exibe uma notificação curta sem interromper a navegação. */
/** Aguarda a biblioteca de gráficos carregada. */
async function waitForLibraries() {
  const timeoutAt = Date.now() + 8000;
  while (!window.echarts && Date.now() < timeoutAt) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error("Não foi possível carregar o ECharts.");
}

/** Atualiza o cabeçalho e os filtros com os metadados retornados pela API. */
function renderHeader(meta) {
  document.querySelector("#executive-title").textContent = meta.title;
  document.querySelector("#executive-subtitle").textContent = meta.subtitle;
  const legacyComplexLabel = document.querySelector("#complex");
  if (legacyComplexLabel) legacyComplexLabel.textContent = meta.complex;
  document.querySelector("#executive-update").textContent = meta.lastUpdate;
}

/** Destrói gráficos anteriores antes de uma atualização completa da tela. */
function disposeCharts() {
  charts.splice(0).forEach((chart) => chart.dispose());
  projectionChart = null;
  fidTimeChart = null;
  evolutionChart = null;
  outagesChart = null;
}

function execTooltipOptions(theme, extra = {}) {
  const dark = document.documentElement.dataset.theme !== 'light';
  return {
    trigger: 'axis',
    renderMode: 'html',
    confine: true,
    padding: 0,
    backgroundColor: theme.tooltip,
    borderColor: theme.tooltipBorder,
    borderWidth: 1,
    textStyle: { color: theme.tooltipText, fontSize: 12, fontFamily: 'Inter, sans-serif' },
    extraCssText: 'border-radius:10px;box-shadow:0 12px 28px rgba(6,36,61,0.18);overflow:hidden;min-width:205px;',
    ...extra
  };
}

function renderExecTooltipCard(theme, { title = '', subtitle = '', rows = [] }) {
  const dark = document.documentElement.dataset.theme !== 'light';
  const hdr = dark ? 'rgba(62, 180, 228, 0.08)' : '#f4f8fc';
  const div = dark ? 'rgba(148, 173, 198, 0.2)' : '#e5eef6';
  const mut = dark ? '#9db4c8' : '#556e83';
  return `<div style="font-family:Inter,'Segoe UI',sans-serif;">
    <div style="padding:8px 11px 7px;background:${hdr};border-bottom:1px solid ${div};">
      <strong style="font-size:12px;font-weight:700;color:${theme.tooltipText};">${escapeHtml(title)}</strong>
      ${subtitle ? `<div style="margin-top:2px;font-size:11px;color:${mut};">${escapeHtml(subtitle)}</div>` : ''}
    </div>
    <div style="padding:7px 11px;display:flex;flex-direction:column;gap:4px;">
      ${rows.map((r) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:11.5px;">
        <span style="display:inline-flex;align-items:center;gap:6px;color:${r.muted ? mut : theme.tooltipText};">
          ${r.color ? `<span style="width:8px;height:8px;border-radius:50%;background:${escapeHtml(r.color)};display:inline-block;flex:none;"></span>` : ''}
          <span>${escapeHtml(r.label)}</span>
        </span>
        <strong style="font-weight:700;font-variant-numeric:tabular-nums;color:${r.muted ? mut : theme.tooltipText};">${escapeHtml(r.value)}</strong>
      </div>`).join('')}
    </div>
  </div>`;
}

/** Centraliza as cores usadas pelo ECharts em cada modo de visualização. */
function getChartTheme() {
  const isLight = document.documentElement.dataset.theme === "light";
  return {
    text: isLight ? "#36556e" : "#d5e0e8",
    label: isLight ? "#124680" : "#eef2f4",
    muted: isLight ? "#526b7e" : "#c8d4dd",
    axis: isLight ? "#9fb6c7" : "#385569",
    grid: isLight ? "#d9e4ec" : "#15354a",
    tooltip: isLight ? "#ffffff" : "#09243a",
    tooltipBorder: isLight ? "#9fc4dc" : "#2b5067",
    tooltipText: isLight ? "#18364f" : "#ffffff",
    panel: isLight ? "#ffffff" : "#082033",
    green: isLight ? "#6ebe44" : "#63b62f",
    blue: isLight ? "#005bac" : "#167fbd",
    danger: isLight ? "#b42318" : "#ff8a80",
    attention: isLight ? "#94600b" : "#ffb95e",
    target: isLight ? "#626366" : "#d1d9df",
    greenArea: isLight ? "rgba(110,190,68,.18)" : "rgba(100,190,47,.16)",
    blueArea: isLight ? "rgba(0,91,172,.15)" : "rgba(20,132,205,.18)",
  };
}

/** Cria os seis cartões principais e seus minigráficos ECharts. */
function renderKpis(kpis) {
  const theme = getChartTheme();
  const container = document.querySelector("#executive-kpis");
  container.innerHTML = kpis
    .map(
      (kpi, index) => `
    <article class="executive-kpi tone-${escapeHtml(kpi.tone || "neutral")} ${kpi.featured ? "featured" : ""} ${kpi.spark?.length ? "" : "without-spark"} ${kpi.ctgValue ? "has-ctg-reference" : ""}">
      <h3>${escapeHtml(kpi.label)}</h3>
      <strong>${escapeHtml(kpi.value)}</strong>
      <div class="kpi-caption">${kpi.note ? `<span>${escapeHtml(kpi.note)}</span>` : ""}${kpi.variation ? `<span class="variation">${escapeHtml(kpi.variation)}</span>` : ""}${kpi.suffix ? `<span>${escapeHtml(kpi.suffix)}</span>` : ""}${kpi.ctgValue ? `<span class="ctg-reference">CTG: ${escapeHtml(kpi.ctgValue)}</span>` : ""}</div>
      <div class="sparkline" id="sparkline-${index}"></div>
    </article>`,
    )
    .join("");

  kpis.forEach((kpi, index) => {
    if (!kpi.spark?.length) return;
    const chart = window.echarts.init(
      document.querySelector(`#sparkline-${index}`),
    );
    const isBar = kpi.sparkType === "bar";
    const hasComparableCtgSpark = kpi.ctgSpark?.length
      && !/POTÊNCIA INSTALADA|GESTÃO DE RISCOS/.test(kpi.label);
    const color =
      kpi.tone === "red"
        ? theme.danger
        : kpi.tone === "neutral"
          ? theme.blue
          : theme.green;
    const areaColor = kpi.tone === "neutral" ? theme.blueArea : theme.greenArea;
    chart.setOption({
      animation: true,
      grid: { left: 2, right: 2, top: 2, bottom: 0 },
      xAxis: {
        type: "category",
        show: false,
        data: Array.from(
          { length: Math.max(kpi.spark.length, kpi.ctgSpark?.length || 0) },
          (_, itemIndex) => itemIndex,
        ),
      },
      yAxis: {
        type: "value",
        show: false,
        scale: !isBar,
        min: isBar ? 0 : "dataMin",
        max: isBar ? undefined : "dataMax",
      },
      series: [
        ...(hasComparableCtgSpark
          ? [{
            name: "CTG",
            type: isBar ? "bar" : "line",
            data: kpi.ctgSpark,
            symbol: "none",
            smooth: 0.28,
            barWidth: "34%",
            lineStyle: { width: 1, type: "dashed", color: theme.target },
            itemStyle: { color: theme.target, opacity: 0.5 },
            z: 1,
          }]
          : []),
        {
          name: kpi.ctgValue ? "Complexo" : "CTG",
          type: isBar ? "bar" : "line",
          data: kpi.spark,
          symbol: "none",
          smooth: 0.28,
          barWidth: hasComparableCtgSpark ? "34%" : "58%",
          lineStyle: { width: 1.2, color },
          itemStyle: { color },
          areaStyle: isBar ? undefined : { color: areaColor },
          z: 2,
        },
      ],
    });
    charts.push(chart);
  });
}

/** Formata potência para o padrão brasileiro sem impor casas decimais desnecessárias. */
function formatPower(value) {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
}

/** Preenche o filtro com os valores distintos de POLO_NOME. */
function renderComplexFilter(complexes) {
  const select = document.querySelector("#complex-filter");
  if (!select) return;
  const previousValue = select.value;
  select.innerHTML = `<option value="">Todos (${uheData.items.length})</option>${complexes
    .map((name) => {
      const count = uheData.items.filter(
        (plant) => plant.complexName === name,
      ).length;
      return `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${count})</option>`;
    })
    .join("")}`;
  select.value = complexes.includes(previousValue) ? previousValue : "";
}

/** Reconsulta todos os dados compatíveis e aplica o complexo selecionado. */
async function applyComplexFilter() {
  const select = document.querySelector("#complex-filter");
  const complexName = select ? select.value : "";
  const requestId = ++executiveRequestId;
  if (select) select.disabled = true;
  try {
    const data = await fetchExecutiveDashboard(complexName);
    if (requestId !== executiveRequestId) return;
    executiveData = data;
    renderDashboard(executiveData);
  } catch (error) {
    if (requestId === executiveRequestId) showToast(error.message, "error");
  } finally {
    if (requestId === executiveRequestId && select) select.disabled = false;
  }
}

/** Consulta a lista atual no banco e atualiza o menu de usinas e as opções de complexo. */
async function loadUhes() {
  uheData = await fetchActiveUhes();
  renderSidebarPlants(uheData.items);
  renderComplexFilter(uheData.complexes);
}

/** Formata índices percentuais com duas casas decimais. */
function formatPercentage(value) {
  return Number.isFinite(value)
    ? `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
    : "—";
}

/** Alinha as metas de cada usina às divisões do gráfico, nas posições 1, 2 e 3. */
function getProjectionGoalPosition(item) {
  const { value, goals } = item;
  const { goal80, goal100, goal120 } = goals || {};
  if (![value, goal80, goal100, goal120].every(Number.isFinite) || goal80 > goal100 || goal100 > goal120) {
    return null;
  }

  const lowerStep = goal100 - goal80;
  const upperStep = goal120 - goal100;
  // As faixas externas preservam a ordem mesmo quando há uma projeção muito distante das metas.
  if (value < goal80) return 1 / (1 + (goal80 - value) / (lowerStep || upperStep || 0.05));
  if (value < goal100) return 1 + (value - goal80) / lowerStep;
  if (value < goal120) return 2 + (value - goal100) / upperStep;
  return 4 - 1 / (1 + (value - goal120) / (upperStep || lowerStep || 0.05));
}

function getIdGoalColors() {
  const isLight = document.documentElement.dataset.theme === "light";
  return {
    below: isLight ? "#d9483b" : "#ef6c60",
    goal80: isLight ? "#e09124" : "#f2b350",
    goal100: isLight ? "#1b75bc" : "#3b9ae8",
    goal120: isLight ? "#3f9e42" : "#5cc964",
  };
}

/** Monta a projeção de dezembro nas quatro faixas de meta. */
function renderAvailabilityProjection(projection) {
  const items = projection?.items || [];
  const title = document.querySelector("#availability-projection-title");
  const container = document.querySelector("#ranking-list");
  title.textContent = `PROJEÇÃO DA DISPONIBILIDADE (%) - DEZ/${projection?.year || new Date().getFullYear()}${projection?.activeComplex ? ` — ${projection.activeComplex} + CTG` : ""}`;
  title.title = title.textContent;

  if (!items.length) {
    container.innerHTML =
      '<p class="projection-empty">Nenhuma projeção disponível para o ano atual.</p>';
    return;
  }

  container.innerHTML = "";
  const isLight = document.documentElement.dataset.theme === "light";
  const theme = getChartTheme();
  const colors = getIdGoalColors();
  const bands = [
    {
      label: "Abaixo de 80%",
      axisLabel: "< 80%",
      color: colors.below,
      barTop: isLight ? "#e05246" : "#f27468",
      barBottom: isLight ? "#c6372c" : "#cf4b3f",
      areaStart: isLight ? "rgba(217, 72, 59, 0.11)" : "rgba(239, 108, 96, 0.14)",
      areaEnd: isLight ? "rgba(217, 72, 59, 0.025)" : "rgba(239, 108, 96, 0.035)",
      pillBg: isLight ? "rgba(217, 72, 59, 0.10)" : "rgba(239, 108, 96, 0.16)",
      pillBorder: isLight ? "rgba(217, 72, 59, 0.28)" : "rgba(239, 108, 96, 0.34)",
      pillText: isLight ? "#b42318" : "#ff9b92",
    },
    {
      label: "80% a 100%",
      axisLabel: "80–100%",
      color: colors.goal80,
      barTop: isLight ? "#eaa032" : "#f6be62",
      barBottom: isLight ? "#cc7d14" : "#d89228",
      areaStart: isLight ? "rgba(224, 145, 36, 0.11)" : "rgba(242, 179, 80, 0.14)",
      areaEnd: isLight ? "rgba(224, 145, 36, 0.025)" : "rgba(242, 179, 80, 0.035)",
      pillBg: isLight ? "rgba(224, 145, 36, 0.11)" : "rgba(242, 179, 80, 0.16)",
      pillBorder: isLight ? "rgba(224, 145, 36, 0.30)" : "rgba(242, 179, 80, 0.34)",
      pillText: isLight ? "#9a5d07" : "#ffd082",
    },
    {
      label: "100% a 120%",
      axisLabel: "100–120%",
      color: colors.goal100,
      barTop: isLight ? "#2486d1" : "#4ea9f2",
      barBottom: isLight ? "#145fa0" : "#1f78c4",
      areaStart: isLight ? "rgba(27, 117, 188, 0.10)" : "rgba(59, 154, 232, 0.14)",
      areaEnd: isLight ? "rgba(27, 117, 188, 0.02)" : "rgba(59, 154, 232, 0.035)",
      pillBg: isLight ? "rgba(27, 117, 188, 0.10)" : "rgba(59, 154, 232, 0.16)",
      pillBorder: isLight ? "rgba(27, 117, 188, 0.28)" : "rgba(59, 154, 232, 0.34)",
      pillText: isLight ? "#0f5a97" : "#7ec4ff",
    },
    {
      label: "120% ou mais",
      axisLabel: "≥ 120%",
      color: colors.goal120,
      barTop: isLight ? "#38ad54" : "#5bd170",
      barBottom: isLight ? "#227f3c" : "#349c48",
      areaStart: isLight ? "rgba(56, 173, 84, 0.10)" : "rgba(92, 201, 100, 0.14)",
      areaEnd: isLight ? "rgba(56, 173, 84, 0.025)" : "rgba(92, 201, 100, 0.035)",
      pillBg: isLight ? "rgba(56, 173, 84, 0.11)" : "rgba(92, 201, 100, 0.16)",
      pillBorder: isLight ? "rgba(56, 173, 84, 0.30)" : "rgba(92, 201, 100, 0.34)",
      pillText: isLight ? "#1e7434" : "#80e28c",
    },
  ];
  const points = items.map((item) => {
    const position = getProjectionGoalPosition(item);
    return { item, position, band: position === null ? null : bands[Math.min(Math.floor(position), bands.length - 1)] };
  });
  points.sort((a, b) => Number(Boolean(a.item.isCtg)) - Number(Boolean(b.item.isCtg))
    || (a.position ?? bands.length) - (b.position ?? bands.length));
  const categories = points.map(({ item }) => String(item.acronym || item.name || "—").trim().toUpperCase());
  const ctgAccent = isLight ? "#005bac" : "#58b4ff";
  const ctgBarTop = isLight ? "#1a78c2" : "#4ea9f2";
  const ctgBarBottom = isLight ? "#00529b" : "#1674be";
  const ctgPillBg = isLight ? "rgba(0, 91, 172, 0.10)" : "rgba(88, 180, 255, 0.18)";
  const chart = window.echarts.init(container, null, {
    renderer: "canvas",
    devicePixelRatio: window.devicePixelRatio || 1,
  });
  chart.setOption({
    animation: true,
    animationDuration: 420,
    animationEasing: "cubicOut",
    tooltip: execTooltipOptions(theme, {
      axisPointer: {
        type: "shadow",
        shadowStyle: {
          color: isLight ? "rgba(0, 91, 172, 0.06)" : "rgba(88, 180, 255, 0.09)",
        },
      },
      formatter: (params) => {
        const point = points[params[0]?.dataIndex];
        if (!point) return "";
        const { item, band } = point;
        return renderExecTooltipCard(theme, {
          title: item.name || item.acronym,
          subtitle: band?.label || "Faixa da meta indisponível",
          rows: [
            { label: "ID projetado", value: formatPercentage(item.value), color: band?.color },
            { label: "Meta 80%", value: formatPercentage(item.goals?.goal80), color: colors.goal80 },
            { label: "Meta 100%", value: formatPercentage(item.goals?.goal100), color: colors.goal100 },
            { label: "Meta 120%", value: formatPercentage(item.goals?.goal120), color: colors.goal120 },
          ]
        });
      },
    }),
    grid: { top: 40, left: 86, right: 18, bottom: 38 },
    xAxis: {
      type: "category",
      data: categories,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: isLight ? "#cfdce7" : "#254358", width: 1 } },
      axisLabel: {
        interval: 0,
        margin: 10,
        color: theme.text,
        fontFamily: "Inter, sans-serif",
        fontSize: 11.5,
        fontWeight: 600,
        formatter: (value, index) => {
          const point = points[index];
          const label = point.item.isCtg ? `{ctg|${value}}` : value;
          return point.position === null ? `${label}\n{unavailable|sem faixa}` : label;
        },
        rich: {
          ctg: {
            color: ctgAccent,
            backgroundColor: ctgPillBg,
            borderRadius: 4,
            padding: [3, 7],
            fontFamily: "Inter, sans-serif",
            fontSize: 11.5,
            fontWeight: 700,
          },
          unavailable: { color: theme.muted, fontSize: 10, lineHeight: 13 },
        },
      },
    },
    yAxis: {
      type: "value",
      name: "Faixas da meta",
      nameGap: 14,
      nameTextStyle: {
        color: theme.muted,
        fontFamily: "Inter, sans-serif",
        fontSize: 10.5,
        fontWeight: 600,
        align: "left",
        padding: [0, 0, 0, -76],
      },
      min: 0,
      max: bands.length,
      interval: 1,
      axisLabel: { show: false },
      splitLine: {
        lineStyle: {
          color: isLight ? "rgba(18, 52, 86, 0.09)" : "rgba(186, 214, 236, 0.11)",
          type: "dashed",
          width: 1,
        },
      },
    },
    series: [
      {
        name: "ID_DEZ",
        type: "bar",
        barWidth: "50%",
        barMaxWidth: 26,
        barMinWidth: 12,
        data: points.map(({ item, position, band }) => ({
          value: position,
          itemStyle: {
            color: band
              ? {
                  type: "linear",
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: item.isCtg ? ctgBarTop : band.barTop },
                    { offset: 1, color: item.isCtg ? ctgBarBottom : band.barBottom },
                  ],
                }
              : "transparent",
            borderWidth: 0,
            borderRadius: [6, 6, 0, 0],
            shadowBlur: item.isCtg ? 10 : 6,
            shadowOffsetY: 2,
            shadowColor: item.isCtg
              ? (isLight ? "rgba(0, 91, 172, 0.24)" : "rgba(88, 180, 255, 0.28)")
              : (isLight ? "rgba(15, 35, 58, 0.10)" : "rgba(0, 0, 0, 0.26)"),
          },
          label: item.isCtg
            ? {
                color: ctgAccent,
                backgroundColor: ctgPillBg,
                borderRadius: 4,
                padding: [2, 5],
                fontWeight: 700,
              }
            : {
                color: isLight ? "#1b3a54" : "#e6eff7",
                fontWeight: 600,
              },
        })),
        emphasis: {
          itemStyle: {
            shadowBlur: 14,
            shadowOffsetY: 3,
            shadowColor: isLight ? "rgba(15, 35, 58, 0.22)" : "rgba(0, 0, 0, 0.42)",
          },
        },
        label: {
          show: true,
          position: "top",
          distance: 6,
          fontFamily: "Inter, sans-serif",
          fontSize: 11,
          fontWeight: 600,
          formatter: ({ dataIndex }) => formatPercentage(points[dataIndex].item.value),
        },
        labelLayout: { moveOverlap: "shiftY" },
        markArea: {
          silent: true,
          data: bands.map((band, index) => [
            {
              name: band.axisLabel,
              yAxis: index,
              itemStyle: {
                color: {
                  type: "linear",
                  x: 0,
                  y: 0,
                  x2: 1,
                  y2: 0,
                  colorStops: [
                    { offset: 0, color: band.areaStart },
                    { offset: 0.22, color: band.areaEnd },
                    { offset: 1, color: band.areaEnd },
                  ],
                },
              },
              label: {
                show: true,
                position: "left",
                distance: 8,
                color: band.pillText,
                backgroundColor: band.pillBg,
                borderColor: band.pillBorder,
                borderWidth: 1,
                borderRadius: 4,
                padding: [3, 6],
                fontFamily: "Inter, sans-serif",
                fontSize: 10.5,
                fontWeight: 600,
              },
            },
            { yAxis: index + 1 },
          ]),
        },
        z: 2,
      },
    ],
  });
  charts.push(chart);
  return chart;
}

/** Monta a tabela compacta e o período atual do resumo. */
function renderSummary(summary) {
  const periodEl = document.querySelector("#summary-period");
  const tableEl = document.querySelector("#summary-table");
  if (!periodEl || !tableEl) return;
  const items = Array.isArray(summary?.items) ? summary.items : [];
  periodEl.textContent = summary?.periodCurrent
    ? `(${summary.periodCurrent})`
    : "";
  const rows = items
    .map(
      (item) =>
        `<div class="summary-row"><span>${escapeHtml(item.indicator)}</span><span class="value">${escapeHtml(item.value)}</span><span class="${escapeHtml(item.tone)}">${escapeHtml(item.variation)}</span></div>`,
    )
    .join("");
  tableEl.innerHTML =
    `<div class="summary-row header"><span>Indicador</span><span>Valor</span><span>vs. Ano Anterior</span></div>${rows}`;
}

/** Formata um valor numérico da tabela ou exibe NA quando ele não se aplica. */
function formatFleetNumber(value, options = {}) {
  if (value === null || value === undefined || value === "") return "NA";
  const number = Number(value);
  if (!Number.isFinite(number)) return "NA";
  return number.toLocaleString("pt-BR", options);
}

/** Monta a tabela operacional; cada linha abre a visão detalhada da usina. */
function renderFleet(plants) {
  const body = document.querySelector("#fleet-body");
  if (!body) return;
  const rows = Array.isArray(plants) ? plants : [];
  body.innerHTML = rows.length
    ? rows
      .map(
        (plant) => `<tr>
    <td><a class="plant-cell" href="/uhe.html?plant=${encodeURIComponent(plant.slug)}"><span class="rank-number ${plant.type === "PCH" ? "pch" : ""}">${escapeHtml(plant.rank)}</span>${escapeHtml(plant.name || "NA")}</a></td>
    <td>${escapeHtml(plant.type || "NA")}</td>
    <td>${formatFleetNumber(plant.power, { maximumFractionDigits: 2 })}</td>
    <td>${plant.availability === null || plant.availability === undefined ? "NA" : `${formatFleetNumber(plant.availability, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`}</td>
    <td>${formatFleetNumber(plant.occurrences, { maximumFractionDigits: 0 })}</td>
    <td>${formatFleetNumber(plant.hours, { maximumFractionDigits: 2 })}</td>
    <td>${formatFleetNumber(plant.mtbf, { maximumFractionDigits: 2 })}</td>
    <td>${formatFleetNumber(plant.mttr, { maximumFractionDigits: 2 })}</td>
    <td>${formatFleetNumber(plant.manProg, { maximumFractionDigits: 0 })}</td>
    <td>${formatFleetNumber(plant.manExec, { maximumFractionDigits: 0 })}</td>
    <td>${formatFleetNumber(plant.modernization, { maximumFractionDigits: 0, useGrouping: false })}</td>
  </tr>`,
      )
      .join("")
    : '<tr><td colspan="11">Nenhum dado de desempenho encontrado.</td></tr>';
}

/** Cria as evoluções anuais com a mesma apresentação e referência CTG. */
function renderAnnualKpiChart(
  data,
  { id, title, isFid = false, isPlantSelected = false, containerSelector = null, titleSelector = null },
) {
  const theme = getChartTheme();
  const container = document.querySelector(
    containerSelector || `#global-${id}-chart`,
  );
  const titleEl = document.querySelector(
    titleSelector || `#global-${id}-title`,
  );
  const label = data.label || "CTG";
  const isCtg = label === "CTG";
  const showCtgReference = !isCtg && !isPlantSelected;
  if (titleEl) {
    titleEl.textContent = `${title} — ${showCtgReference ? `${label} + CTG` : label}/${data.year}`;
    titleEl.title = titleEl.textContent;
  }
  const formatValue = (value) => Number.isFinite(value)
    ? `${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: isFid ? 4 : 2, maximumFractionDigits: isFid ? 4 : 2 })}${isFid ? "" : "%"}`
    : "—";
  const chart = window.echarts.init(container, null, {
    renderer: "canvas",
    devicePixelRatio: window.devicePixelRatio || 1,
  });
  const goalValues = [
    data.goals.goal80,
    data.goals.goal100,
    data.goals.goal120,
  ];
  const plottedValues = [
    ...data.values,
    ...(showCtgReference ? data.ctgValues || [] : []),
    ...goalValues,
  ].filter(Number.isFinite);
  const minimum = plottedValues.length ? Math.min(...plottedValues) : (isFid ? 1 : 0);
  const maximum = plottedValues.length ? Math.max(...plottedValues) : (isFid ? 1 : 100);
  const fidPadding = Math.max((maximum - minimum) * 0.15, 0.0001);
  const scaleMin = isFid
    ? minimum - fidPadding
    : Math.max(0, Math.floor(minimum) - 1);
  const scaleMax = isFid
    ? maximum + fidPadding
    : Math.min(100, Math.ceil(maximum) + 1);
  const goalLine = (name, value, color, type = "dashed") => ({
    name,
    type: "line",
    data: Array(data.months.length).fill(value),
    symbol: "none",
    lineStyle: { type, width: 1.3, color },
    emphasis: { disabled: true },
    z: 2,
  });
  chart.setOption({
    color: [theme.green, theme.blue, theme.attention, theme.target],
    tooltip: execTooltipOptions(theme, {
      valueFormatter: formatValue,
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return "";
        return renderExecTooltipCard(theme, {
          title: String(list[0].axisValue || ""),
          subtitle: isFid ? "Evolução anual do FID" : "Evolução anual de disponibilidade",
          rows: list.map((pt) => ({
            label: pt.seriesName,
            value: formatValue(pt.value),
            color: typeof pt.color === "string" ? pt.color : ""
          }))
        });
      },
    }),
    legend: {
      top: 8,
      left: "center",
      itemWidth: 22,
      itemHeight: 8,
      itemGap: 14,
      textStyle: {
        color: theme.text,
        fontFamily: "Inter, sans-serif",
        fontSize: 12,
      },
      data: [
        label,
        ...(showCtgReference ? ["CTG"] : []),
        "Goal 80",
        "Goal 100",
        "Goal 120",
      ],
    },
    grid: { top: 66, left: isFid ? 76 : 56, right: 38, bottom: 42 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: data.months,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: {
        color: theme.muted,
        fontSize: 12,
        interval: isFid ? "auto" : 0,
        showMinLabel: true,
        showMaxLabel: true,
        hideOverlap: true,
        margin: 14,
      },
    },
    yAxis: {
      type: "value",
      min: scaleMin,
      max: scaleMax,
      ...(isFid || (scaleMax - scaleMin) > 15 ? { splitNumber: 5 } : { interval: 1 }),
      axisLabel: {
        color: theme.text,
        formatter: isFid ? formatValue : "{value}%",
        fontSize: 12,
        margin: 12,
      },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    series: [
      {
        name: label,
        type: "line",
        data: data.values,
        smooth: 0.18,
        symbol: "circle",
        symbolSize: 8,
        lineStyle: { width: 2.8, color: isCtg ? theme.blue : theme.green },
        itemStyle: { color: isCtg ? theme.blue : theme.green },
        areaStyle: { color: isCtg ? theme.blueArea : theme.greenArea },
        label: {
          show: true,
          position: "top",
          distance: 10,
          color: theme.label,
          fontFamily: "Inter, sans-serif",
          fontSize: 13,
          fontWeight: 600,
          formatter: ({ value }) => Number.isFinite(value) ? formatValue(value) : "",
        },
        // Alterna a altura dos valores quando o painel fica mais estreito.
        labelLayout: ({ dataIndex }) => ({
          dy: container.clientWidth < 700 && dataIndex % 2 ? -36 : 0,
        }),
        z: 4,
      },
      ...(showCtgReference
        ? [{
          name: "CTG",
          type: "line",
          data: data.ctgValues,
          smooth: 0.18,
          symbol: "circle",
          symbolSize: 5,
          lineStyle: { width: 2, type: "dashed", color: theme.blue },
          itemStyle: { color: theme.blue },
          emphasis: { focus: "series" },
          z: 3,
        }]
        : []),
      goalLine("Goal 80", data.goals.goal80, theme.attention),
      goalLine("Goal 100", data.goals.goal100, theme.target, "dotted"),
      goalLine("Goal 120", data.goals.goal120, theme.green),
    ],
  });
  charts.push(chart);
  return chart;
}

/** Renderiza o gráfico de evolução (ID ou FID) conforme a opção selecionada no toggle. */
function renderEvolutionChart(data) {
  if (!data) return;
  if (evolutionChart) {
    const idx = charts.indexOf(evolutionChart);
    if (idx !== -1) charts.splice(idx, 1);
    evolutionChart.dispose();
    evolutionChart = null;
  }
  const isFid = activeEvolutionMode === "fid";
  const history = isFid ? data.fidHistory : data.availabilityHistory;
  const selectedPlant = syncHistoryPlantSelect(
    document.querySelector("#evolution-plant-select"),
    history,
    selectedEvolutionPlantId,
  );
  selectedEvolutionPlantId = selectedPlant ? String(selectedPlant.id) : "";
  const chartContainer = document.querySelector("#global-evolution-chart");
  if (chartContainer) {
    chartContainer.setAttribute(
      "aria-label",
      isFid ? "Evolução do FID global" : "Evolução da disponibilidade global",
    );
  }
  document.querySelectorAll("#evolution-chart-toggle [data-evolution-mode]").forEach((btn) => {
    const active = btn.dataset.evolutionMode === activeEvolutionMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  evolutionChart = renderAnnualKpiChart(
    selectedPlant
      ? {
          ...history,
          label: selectedPlant.acronym || selectedPlant.name,
          values: selectedPlant.values,
          goals: selectedPlant.goals,
        }
      : history,
    {
      id: isFid ? "fid" : "availability",
      title: isFid
        ? "EVOLUÇÃO DO FID GLOBAL"
        : "EVOLUÇÃO DA DISPONIBILIDADE GLOBAL (%)",
      isFid,
      isPlantSelected: Boolean(selectedPlant),
      containerSelector: "#global-evolution-chart",
      titleSelector: "#global-evolution-title",
    },
  );
}

/** Avalia a posição do ponteiro e a faixa de meta (abaixo, 80%, 100%, 120%) de um item. */
function evaluateIdGoalStatus(item) {
  const value = Number(item?.value);
  const g80 = Number(item?.goals?.goal80);
  const g100 = Number(item?.goals?.goal100);
  const g120 = Number(item?.goals?.goal120);
  const hasGoals =
    Number.isFinite(g80) && Number.isFinite(g100) && Number.isFinite(g120);

  if (!Number.isFinite(value)) {
    return { t: 0.03, tone: "below", label: "SEM DADOS" };
  }
  if (!hasGoals) {
    const t = Math.max(0.03, Math.min(0.97, (value - 85) / 15));
    return {
      t,
      tone: value >= 95 ? "goal100" : "goal80",
      label: value >= 95 ? "META ATINGIDA" : "ATENÇÃO",
    };
  }
  const d1 = Math.max(g100 - g80, 0.05);
  const d2 = Math.max(g120 - g100, 0.05);
  const step = Math.max((g120 - g80) / 2, 0.2);

  if (value < g80) {
    const t = Math.max(
      0.03,
      Math.min(0.23, 0.25 * Math.max(0, 1 - (g80 - value) / (step * 2.5))),
    );
    return { t, tone: "below", label: "ABAIXO DA META" };
  }
  if (value < g100) {
    const t = 0.25 + 0.25 * ((value - g80) / d1);
    return { t, tone: "goal80", label: "META 80%" };
  }
  if (value < g120) {
    const t = 0.5 + 0.25 * ((value - g100) / d2);
    return { t, tone: "goal100", label: "META ATINGIDA" };
  }
  const t = Math.max(
    0.77,
    Math.min(0.97, 0.75 + 0.25 * Math.min(1, (value - g120) / (step * 2.5))),
  );
  return { t, tone: "goal120", label: "META 120%" };
}

/** Constrói o SVG de gauge semicircular com faixas bem definidas (<80%, 80%, 100%, 120%). */
function buildIdGaugeSvg(item, { hero = false } = {}) {
  const isLight = document.documentElement.dataset.theme === "light";
  const status = evaluateIdGoalStatus(item);
  const valueText = Number.isFinite(item?.value)
    ? `${Number(item.value).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
    : "—";

  const colors = {
    ...getIdGoalColors(),
    rim: isLight ? "#1c3b57" : "#6c8ba3",
    tick: isLight ? "#b4c5d4" : "#3e576b",
    divider: isLight ? "#ffffff" : "#0b0f12",
    needle: status.tone === "below"
      ? (isLight ? "#b42318" : "#ff8a80")
      : (isLight ? "#15395b" : "#e8f1f8"),
    value: status.tone === "below"
      ? (isLight ? "#b42318" : "#ff8a80")
      : (isLight ? "#132c44" : "#f0f4f8"),
    sub: isLight ? "#4b6276" : "#9cb2c5",
  };

  const w = hero ? 240 : 128;
  const h = hero ? 136 : 72;
  const cx = w / 2;
  const cy = hero ? 118 : 64;
  const r = hero ? 88 : 52;
  const sw = hero ? 17 : 11.5;
  const gap = hero ? 0.014 : 0.018;

  const polar = (radius, t) => {
    const angle = Math.PI * (1 - t);
    return {
      x: cx + radius * Math.cos(angle),
      y: cy - radius * Math.sin(angle),
    };
  };
  const arc = (radius, t1, t2) => {
    const p1 = polar(radius, t1);
    const p2 = polar(radius, t2);
    const large = t2 - t1 > 0.5 ? 1 : 0;
    return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${radius} ${radius} 0 ${large} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  };

  const segments = [
    { t1: 0, t2: 0.25 - gap / 2, color: colors.below },
    { t1: 0.25 + gap / 2, t2: 0.5 - gap / 2, color: colors.goal80 },
    { t1: 0.5 + gap / 2, t2: 0.75 - gap / 2, color: colors.goal100 },
    { t1: 0.75 + gap / 2, t2: 1, color: colors.goal120 },
  ];

  const outerR = r + sw / 2 + (hero ? 3.5 : 2.2);
  const innerTickOuter = r - sw / 2 - (hero ? 4 : 2.5);
  const innerTickInner = innerTickOuter - (hero ? 6 : 3.5);
  const tickCount = hero ? 24 : 12;

  const ticksSvg = Array.from({ length: tickCount + 1 }, (_, i) => {
    const t = i / tickCount;
    const isMajor = i % (tickCount / 4) === 0;
    const p1 = polar(innerTickOuter, t);
    const p2 = polar(isMajor ? innerTickInner - (hero ? 2.2 : 1.2) : innerTickInner, t);
    return `<line x1="${p1.x.toFixed(1)}" y1="${p1.y.toFixed(1)}" x2="${p2.x.toFixed(1)}" y2="${p2.y.toFixed(1)}" stroke="${isMajor ? colors.rim : colors.tick}" stroke-width="${isMajor ? (hero ? 1.6 : 1.15) : (hero ? 1 : 0.8)}" />`;
  }).join("");

  // Marcadores de divisão e rótulos 80%, 100%, 120% nas fronteiras
  const thresholdMarks = [
    { t: 0.25, label: "80%" },
    { t: 0.5, label: "100%" },
    { t: 0.75, label: "120%" },
  ];
  const thresholdsSvg = thresholdMarks
    .map(({ t, label }) => {
      const pOut = polar(outerR + (hero ? 2 : 1.2), t);
      const pIn = polar(r - sw / 2 - 1, t);
      const pTxt = polar(outerR + (hero ? 11.5 : 0), t);
      return `<line x1="${pIn.x.toFixed(1)}" y1="${pIn.y.toFixed(1)}" x2="${pOut.x.toFixed(1)}" y2="${pOut.y.toFixed(1)}" stroke="${colors.divider}" stroke-width="${hero ? 2.6 : 1.8}" />${
        hero
          ? `<text x="${pTxt.x.toFixed(1)}" y="${(pTxt.y + 3).toFixed(1)}" text-anchor="middle" font-family="Inter, sans-serif" font-size="9" font-weight="700" fill="${colors.sub}">${label}</text>`
          : ""
      }`;
    })
    .join("");

  // Ponteiro destacado atravessando toda a faixa de cor com marcador de ponta no arco
  const needleTip = polar(r + sw / 2 + (hero ? 2.5 : 2), status.t);
  const needleBaseR = hero ? r - sw / 2 - 22 : r - sw / 2 - 13.5;
  const needleAngle = Math.PI * (1 - status.t);
  const perpX = Math.sin(needleAngle);
  const perpY = Math.cos(needleAngle);
  const halfBase = hero ? 4.8 : 3.5;
  const baseCenter = polar(needleBaseR, status.t);
  const b1x = baseCenter.x + perpX * halfBase;
  const b1y = baseCenter.y + perpY * halfBase;
  const b2x = baseCenter.x - perpX * halfBase;
  const b2y = baseCenter.y - perpY * halfBase;
  const markerCenter = polar(r, status.t);
  const needleSvg = `<g>
    <polygon points="${needleTip.x.toFixed(1)},${needleTip.y.toFixed(1)} ${b1x.toFixed(1)},${b1y.toFixed(1)} ${b2x.toFixed(1)},${b2y.toFixed(1)}" fill="${colors.needle}" stroke="${colors.divider}" stroke-width="${hero ? 1.6 : 1.2}" stroke-linejoin="round" />
    <circle cx="${markerCenter.x.toFixed(1)}" cy="${markerCenter.y.toFixed(1)}" r="${hero ? 3.2 : 2.3}" fill="${colors.divider}" stroke="${colors.needle}" stroke-width="${hero ? 2 : 1.5}" />
  </g>`;

  return `<svg class="${hero ? "id-gauge-hero-svg" : "id-gauge-mini-svg"}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeHtml(item?.acronym || item?.name || "ID")}: ${escapeHtml(valueText)}">
    <path d="${arc(outerR, 0, 1)}" fill="none" stroke="${colors.rim}" stroke-width="${hero ? 2 : 1.4}" stroke-linecap="round" />
    ${segments.map((seg) => `<path d="${arc(r, seg.t1, seg.t2)}" fill="none" stroke="${seg.color}" stroke-width="${sw}" stroke-linecap="butt" />`).join("")}
    ${ticksSvg}
    ${thresholdsSvg}
    ${needleSvg}
    <text x="${cx}" y="${hero ? 102 : 60}" text-anchor="middle" font-family="Inter, sans-serif" font-size="${hero ? 29 : 15}" font-weight="700" fill="${colors.value}">${escapeHtml(valueText)}</text>
    ${hero ? `<text x="${cx}" y="119" text-anchor="middle" font-family="Inter, sans-serif" font-size="10.5" font-weight="600" letter-spacing="0.06em" fill="${colors.sub}">ID GLOBAL</text>` : ""}
  </svg>`;
}

/** Gerencia tooltip flutuante para os gauges de situação do ID. */
function getGaugeTooltipEl() {
  let el = document.querySelector("#id-gauge-tooltip");
  if (!el) {
    el = document.createElement("div");
    el.id = "id-gauge-tooltip";
    el.className = "id-gauge-tooltip";
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

/** Monta o card de gauges mostrando a situação do ID da CTG Brasil e de cada usina. */
function renderIdGauges(projection) {
  const titleEl = document.querySelector("#id-gauges-title");
  const container = document.querySelector("#id-gauges-body");
  if (!container) return;

  const year = projection?.year || new Date().getFullYear();
  if (titleEl) {
    titleEl.textContent = projection?.activeComplex
      ? `SITUAÇÃO DO ID (%) — ${projection.activeComplex.toUpperCase()} E CTG (DEZ/${year})`
      : `SITUAÇÃO DO ID (%) — CTG BRASIL E USINAS (DEZ/${year})`;
    titleEl.title = titleEl.textContent;
  }

  const items = Array.isArray(projection?.items) ? projection.items : [];
  if (!items.length) {
    container.innerHTML =
      '<p class="projection-empty">Nenhum dado de disponibilidade disponível para o ano atual.</p>';
    return;
  }

  const heroItem = items.find((item) => item.isCtg) || items[0];
  const plantItems = items.filter((item) => item !== heroItem);
  const finitePlantValues = plantItems
    .map((item) => Number(item.value))
    .filter(Number.isFinite);
  const avgPlants = finitePlantValues.length
    ? finitePlantValues.reduce((sum, val) => sum + val, 0) / finitePlantValues.length
    : null;
  const heroStatus = evaluateIdGoalStatus(heroItem);
  const colors = getIdGoalColors();
  const legendColors = {
    g80: colors.goal80,
    g100: colors.goal100,
    g120: colors.goal120,
  };

  const gridColsClass =
    plantItems.length <= 4
      ? "id-gauge-grid--cols-2"
      : plantItems.length <= 6
        ? "id-gauge-grid--cols-3"
        : "";

  container.innerHTML = `
    <div class="id-gauge-hero" data-gauge-index="-1">
      <div class="id-gauge-hero-title">${escapeHtml(heroItem.isCtg ? "CTG BRASIL" : heroItem.acronym || heroItem.name)}</div>
      <div class="id-gauge-hero-visual">
        ${buildIdGaugeSvg(heroItem, { hero: true })}
        <span class="id-gauge-status tone-${escapeHtml(heroStatus.tone)}">${escapeHtml(heroStatus.label)}</span>
      </div>
      <div class="id-gauge-summary">
        <div class="id-gauge-summary-avg">Média das Usinas: <strong>${avgPlants !== null ? `${avgPlants.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : "—"}</strong></div>
        <div class="id-gauge-summary-count">${plantItems.length} ${plantItems.length === 1 ? "Usina Monitorada" : "Usinas Monitoradas"}</div>
        <div class="id-gauge-legend" aria-label="Legenda de metas">
          <span class="id-gauge-legend-item"><i style="background:${legendColors.g80}"></i>Goal 80</span>
          <span class="id-gauge-legend-item"><i style="background:${legendColors.g100}"></i>Goal 100</span>
          <span class="id-gauge-legend-item"><i style="background:${legendColors.g120}"></i>Goal 120</span>
        </div>
      </div>
    </div>
    <div class="id-gauge-grid ${gridColsClass}">
      ${plantItems
        .map((item, idx) => {
          const code = String(item.acronym || item.name || "—").trim().toUpperCase();
          return `<div class="id-gauge-card" data-gauge-index="${idx}">
            ${buildIdGaugeSvg(item, { hero: false })}
            <span class="id-gauge-card-name">${escapeHtml(code)}</span>
          </div>`;
        })
        .join("")}
    </div>
  `;

  if (typeof document.createElement !== "function") return;
  const tooltip = getGaugeTooltipEl();
  const theme = getChartTheme();
  const showGaugeTooltip = (event, item) => {
    const st = evaluateIdGoalStatus(item);
    tooltip.innerHTML = renderExecTooltipCard(theme, {
      title: item.isCtg ? "CTG Brasil" : item.name || item.acronym,
      subtitle: `Situação: ${st.label}`,
      rows: [
        { label: "ID_DEZ", value: formatPercentage(item.value), color: theme.blue },
        { label: "Goal 80", value: formatPercentage(item.goals?.goal80), color: legendColors.g80 },
        { label: "Goal 100", value: formatPercentage(item.goals?.goal100), color: legendColors.g100 },
        { label: "Goal 120", value: formatPercentage(item.goals?.goal120), color: legendColors.g120 },
      ],
    });
    tooltip.hidden = false;
    const pad = 12;
    const rect = tooltip.getBoundingClientRect();
    let left = event.clientX + 14;
    let top = event.clientY - rect.height / 2;
    if (left + rect.width + pad > window.innerWidth) {
      left = event.clientX - rect.width - 14;
    }
    top = Math.max(pad, Math.min(window.innerHeight - rect.height - pad, top));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  };
  const hideGaugeTooltip = () => {
    tooltip.hidden = true;
  };

  container.querySelectorAll("[data-gauge-index]").forEach((node) => {
    const idx = Number(node.dataset.gaugeIndex);
    const item = idx === -1 ? heroItem : plantItems[idx];
    if (!item) return;
    node.addEventListener("mouseenter", (event) => showGaugeTooltip(event, item));
    node.addEventListener("mousemove", (event) => showGaugeTooltip(event, item));
    node.addEventListener("mouseleave", hideGaugeTooltip);
  });
}

function renderProjectionPanel(projection) {
  const showGauges = activeProjectionMode === "gauges";
  document.querySelector("#ranking-list").hidden = showGauges;
  document.querySelector("#availability-projection-title").hidden = showGauges;
  document.querySelector("#id-gauges-body").hidden = !showGauges;
  document.querySelector("#id-gauges-title").hidden = !showGauges;
  document.querySelectorAll("#availability-projection-toggle [data-projection-mode]").forEach((button) => {
    const active = button.dataset.projectionMode === activeProjectionMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });

  const tooltip = document.querySelector("#id-gauge-tooltip");
  if (tooltip) tooltip.hidden = true;
  if (showGauges) {
    if (projectionChart) {
      charts.splice(charts.indexOf(projectionChart), 1);
      projectionChart.dispose();
      projectionChart = null;
    }
    renderIdGauges(projection);
  } else {
    projectionChart = renderAvailabilityProjection(projection);
  }
}

function showFidTimeStatus(message = "") {
  const status = document.querySelector("#fid-time-status");
  status.textContent = message;
  status.hidden = !message;
  document.querySelector("#fid-time-chart").hidden = Boolean(message);
}

function syncFidTimeModeUi() {
  const isMonthly = activeFidTimeMode === "monthly";
  document.querySelectorAll("#fid-time-mode-toggle [data-fid-time-mode]").forEach((button) => {
    const active = button.dataset.fidTimeMode === activeFidTimeMode;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-fid-time-annual]").forEach((el) => {
    el.hidden = isMonthly;
  });
  const yearWrap = document.querySelector("#fid-time-year-wrap");
  if (yearWrap) yearWrap.hidden = !isMonthly;
}

function syncFidTimeYears() {
  const startSelect = document.querySelector("#fid-time-start");
  const endSelect = document.querySelector("#fid-time-end");
  const yearSelect = document.querySelector("#fid-time-year");
  const baseYear = Number(fidTimeData.mes_base.slice(0, 4));
  const firstYear = Math.min(2024, baseYear - 1);
  const lastYear = Math.max(2036, baseYear);
  const endYear = Math.max(firstYear, Math.min(lastYear, Number(endSelect.value) || Math.max(2032, baseYear)));
  const startYear = Math.max(firstYear, Math.min(endYear, Number(startSelect.value) || firstYear));
  const selectedYear = Math.max(firstYear, Math.min(lastYear, Number(yearSelect?.value) || baseYear));

  const selects = [
    [startSelect, firstYear, endYear, startYear],
    [endSelect, startYear, lastYear, endYear],
  ];
  if (yearSelect) selects.push([yearSelect, firstYear, lastYear, selectedYear]);

  for (const [select, min, max, value] of selects) {
    select.innerHTML = Array.from({ length: max - min + 1 }, (_, i) => `<option>${min + i}</option>`).join("");
    select.value = String(value);
    select.disabled = false;
  }
  return { baseYear, lastYear, startYear, endYear, selectedYear };
}

function renderFidTime() {
  syncFidTimeModeUi();
  if (!fidTimeData) return;
  const { baseYear, lastYear, startYear, endYear, selectedYear } = syncFidTimeYears();
  const codCeg = document.querySelector("#fid-time-plant").value;
  const isMonthly = activeFidTimeMode === "monthly";
  let points = [];

  if (isMonthly) {
    const monthlyKey = `${codCeg}:${selectedYear}`;
    if (!fidTimeMonthlySeries.has(monthlyKey)) {
      try {
        const evaluation = evaluatePlanPlant(fidTimeData, {
          codCeg,
          year: selectedYear,
          chartEndYear: Math.max(lastYear, selectedYear),
          hdfMode: "scenario_only",
        });
        const shortYear = String(selectedYear).slice(-2);
        fidTimeMonthlySeries.set(
          monthlyKey,
          (evaluation.monthlyMetrics || []).map((row) => ({
            ...row,
            year: selectedYear,
            label: `${FID_TIME_MONTH_SHORT[row.monthIndex]}/${shortYear}`,
            tooltipTitle: `${FID_TIME_MONTH_FULL[row.monthIndex]} de ${selectedYear}`,
          })),
        );
      } catch {
        fidTimeMonthlySeries.set(monthlyKey, []);
      }
    }
    points = fidTimeMonthlySeries.get(monthlyKey);
  } else {
    if (!fidTimeSeries.has(codCeg)) {
      try {
        const evaluation = evaluatePlanPlant(fidTimeData, {
          codCeg,
          year: baseYear,
          chartEndYear: lastYear,
          hdfMode: "scenario_only",
        });
        fidTimeSeries.set(codCeg, evaluation.decemberSeries);
      } catch {
        fidTimeSeries.set(codCeg, []);
      }
    }
    points = fidTimeSeries
      .get(codCeg)
      .filter(({ year }) => year >= startYear && year <= endYear)
      .map((point) => ({ ...point, tooltipTitle: `Dezembro de ${point.year}` }));
  }

  if (!points.some((point) => Number.isFinite(point.tempo_fid1_meses))) {
    showFidTimeStatus("Sem projeção para esta usina no período selecionado.");
    return;
  }

  showFidTimeStatus();
  const container = document.querySelector("#fid-time-chart");
  if (!fidTimeChart) {
    fidTimeChart = window.echarts.init(container);
    charts.push(fidTimeChart);
  } else {
    fidTimeChart.resize();
  }
  const theme = getChartTheme();
  const format = (value) => fidTimeNumber.format(value);
  fidTimeChart.setOption({
    animation: false,
    grid: { top: 44, left: 54, right: 22, bottom: 40 },
    tooltip: execTooltipOptions(theme, {
      formatter: (params) => {
        const point = points[params[0]?.dataIndex];
        if (!point) return "";
        return renderExecTooltipCard(theme, {
          title: point.tooltipTitle,
          subtitle: point.isHistorical ? "Histórico" : "Projeção do plano oficial",
          rows: [
            { label: "Tempo para FID = 1", value: Number.isFinite(point.tempo_fid1_meses) ? `${format(point.tempo_fid1_meses)} meses de uma UG média` : "—" },
            { label: "ID", value: formatPercentage(Number.isFinite(point.id_verificado) ? point.id_verificado * 100 : null) },
            { label: "FID", value: Number.isFinite(point.fid_bruto) ? point.fid_bruto.toLocaleString("pt-BR", { minimumFractionDigits: 4, maximumFractionDigits: 4 }) : "—" },
          ],
        });
      },
    }),
    xAxis: {
      type: "category",
      data: points.map(({ label }) => label),
      axisLabel: { color: theme.text, fontSize: 11, hideOverlap: true },
      axisLine: { lineStyle: { color: theme.axis } },
    },
    yAxis: {
      type: "value",
      name: "Meses",
      nameTextStyle: { color: theme.text },
      axisLabel: { color: theme.text, formatter: format },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    series: [{
      type: "line",
      data: points.map((point) => point.tempo_fid1_meses),
      smooth: 0.22,
      smoothMonotone: "x",
      symbol: "circle",
      symbolSize: 6,
      itemStyle: { color: theme.blue },
      lineStyle: { width: 2.5, color: theme.blue },
      areaStyle: { color: theme.blueArea, opacity: 1, origin: 0 },
      markLine: {
        silent: true,
        symbol: "none",
        lineStyle: { color: theme.danger, type: "dashed" },
        label: { formatter: "FID = 1", color: theme.danger, position: "insideEndTop" },
        data: [{ yAxis: 0 }],
      },
    }],
  }, true);
}

async function loadFidTime() {
  const requestId = ++fidTimeRequestId;
  const plantSelect = document.querySelector("#fid-time-plant");
  try {
    const data = await getJson("/api/forecast/chart-data", { dedupe: false });
    if (requestId !== fidTimeRequestId) return;
    if (!data.sql_conectado || !/^\d{4}-\d{2}$/.test(data.mes_base)) {
      throw new Error("Plano de manutenção indisponível.");
    }
    const plants = (data.usinas || []).filter((plant) => plant.cod_ceg);
    if (!plants.length) throw new Error("Nenhuma usina disponível para esta projeção.");

    const selectedPlant = plants.find(({ cod_ceg }) => cod_ceg === plantSelect.value)
      || plants.find(({ sigla }) => sigla === "ILS")
      || plants[0];
    plantSelect.innerHTML = plants.map(({ cod_ceg, sigla, usina }) => (
      `<option value="${escapeHtml(cod_ceg)}">${escapeHtml(sigla && sigla !== usina ? `${sigla} — ${usina}` : usina)}</option>`
    )).join("");
    plantSelect.value = selectedPlant.cod_ceg;
    plantSelect.disabled = false;
    fidTimeData = data;
    fidTimeSeries.clear();
    fidTimeMonthlySeries.clear();
    renderFidTime();
  } catch (error) {
    if (requestId !== fidTimeRequestId) return;
    fidTimeData = null;
    fidTimeSeries.clear();
    fidTimeMonthlySeries.clear();
    document.querySelectorAll(".fid-time-controls select").forEach((select) => { select.disabled = true; });
    showFidTimeStatus(error.message || "Não foi possível carregar a projeção.");
  }
}

/** Compara as paradas por usina e mantém o consolidado CTG após o filtro. */
function renderOutageChart(outageHistory, activeComplex = null) {
  const theme = getChartTheme();
  const isLight = document.documentElement.dataset.theme === "light";
  const refBadgeBg = isLight
    ? "rgba(255, 192, 0, 0.28)"
    : "rgba(255, 192, 0, 0.24)";
  const refBadgeText = isLight ? "#7a5200" : "#ffd866";
  const isCtg = (item) => ["CTG", "CTG BRASIL"].includes(item.uhe.toUpperCase());
  const ctg = outageHistory.filter(isCtg);
  const plantRows = outageHistory.filter(
    (item) => !isCtg(item) && (!activeComplex || item.complexName === activeComplex),
  );
  const grupos = activeComplex
    ? [plantRows]
    : [
      plantRows.filter((item) => ["ILS", "JUP"].includes(item.uhe)),
      plantRows.filter((item) => !["ILS", "JUP"].includes(item.uhe)),
    ];
  if (ctg.length) grupos.push(ctg);

  const sectionTitles = grupos.map(() => ({ text: "", left: "50%" }));
  const sectionGrids = activeComplex
    ? ctg.length
      ? [{ left: "2%", width: "78%" }, { left: "84%", right: "2%" }]
      : [{ left: "2%", right: "2%" }]
    : [
      { left: "2%", width: "16%" },
      ctg.length ? { left: "21%", width: "61%" } : { left: "21%", right: "2%" },
      ...(ctg.length ? [{ left: "86%", right: "2%" }] : []),
    ];
  const dadosPorUhe = Object.fromEntries(outageHistory.map((d) => [d.uhe, d]));

  const option = {
    animationDuration: 700,

    title: sectionTitles.map((title) => ({
      ...title,
      top: 5,
      textAlign: "center",
      textStyle: {
        fontSize: 13,
        color: theme.text,
      },
    })),

    grid: sectionGrids.map((grid) => ({
      ...grid,
      top: 55,
      bottom: 80,
      containLabel: true,
    })),

    legend: {
      bottom: 10,
      itemWidth: 20,
      itemHeight: 10,
      itemGap: 16,
      textStyle: {
        color: theme.text,
        fontFamily: "Inter, sans-serif",
        fontSize: 12,
      },

      data: [
        "FO ano anterior",
        "FO ano ant. (YTD)",
        "Meta 120%",
        "Meta 100%",
        "Meta 80%",
        "FO atual",
      ],
    },

    tooltip: execTooltipOptions(theme, {
      axisPointer: { type: "shadow" },
      formatter(params) {
        const nomeUhe = params[0]?.axisValue;
        const d = dadosPorUhe[nomeUhe];
        if (!d) return "";
        return renderExecTooltipCard(theme, {
          title: d.uhe,
          rows: [
            { label: "FO ano anterior", value: d.foAnterior, color: "#7f9bb3" },
            { label: "FO ano ant. (YTD)", value: d.referenciaAnterior, color: "#e6b800" },
            { label: "Meta 120%", value: d.meta120, color: theme.green },
            { label: "Meta 100%", value: d.meta100, color: theme.blue },
            { label: "Meta 80%", value: d.meta80, color: theme.attention },
            { label: "FO atual", value: d.foAtual ?? "—", color: theme.danger }
          ]
        });
      },
    }),

    xAxis: grupos.map((grupo, indice) => ({
      type: "category",
      gridIndex: indice,
      data: grupo.map((d) => d.uhe),

      axisTick: {
        show: false,
      },

      axisLine: {
        lineStyle: {
          color: theme.axis,
        },
      },

      axisLabel: {
        color: theme.text,
        fontWeight: 600,
        fontSize: 12,
        interval: 0,
      },
    })),

    yAxis: grupos.map((grupo, indice) => ({
      type: "value",
      gridIndex: indice,
      show: false,
      min: 0,

      max(value) {
        return Math.max(1, Math.ceil(value.max * 1.22));
      },
    })),

    series: grupos.flatMap((grupo, indice) => criarSeries(indice, grupo)),
  };

  const elementoGrafico = document.getElementById("outage-history-chart");

  const grafico = window.echarts.init(elementoGrafico, null, {
    renderer: "canvas",
    devicePixelRatio: window.devicePixelRatio || 1,
  });

  grafico.setOption(option);

  charts.push(grafico);
  return grafico;
  function criarSeries(indiceGrid, grupo) {
    const stackMetas = `metas-${indiceGrid}`;

    return [
      {
        name: "FO ano anterior",
        type: "bar",
        xAxisIndex: indiceGrid,
        yAxisIndex: indiceGrid,
        data: grupo.map((d) => d.foAnterior),
        barWidth: "22%",
        z: 2,

        itemStyle: {
          color: "#176783",
        },

        label: {
          show: true,
          position: "top",
          offset: [-4, 0],
          color: "#176783",
          fontFamily: "Inter, sans-serif",
          fontSize: 12,
          fontWeight: 600,

          formatter(params) {
            return params.value > 0 ? params.value : "";
          },
        },
      },

      {
        name: "Meta 120%",
        type: "bar",
        stack: stackMetas,
        xAxisIndex: indiceGrid,
        yAxisIndex: indiceGrid,
        data: grupo.map((d) => d.meta120),
        barWidth: "40%",
        barGap: "25%",

        itemStyle: {
          color: "#a9dc91",
        },

        label: {
          show: true,
          position: "inside",
          color: "#000",
          fontFamily: "Inter, sans-serif",
          fontSize: 12,
          fontWeight: 600,

          formatter(params) {
            return grupo[params.dataIndex].meta120;
          },
        },
      },

      {
        name: "Meta 100%",
        type: "bar",
        stack: stackMetas,
        xAxisIndex: indiceGrid,
        yAxisIndex: indiceGrid,

        data: grupo.map((d) => d.meta100 - d.meta120),

        barWidth: "40%",

        itemStyle: {
          color: "#98bee2",
        },

        label: {
          show: true,
          position: "inside",
          color: "#000",
          fontFamily: "Inter, sans-serif",
          fontSize: 12,
          fontWeight: 600,

          formatter(params) {
            return grupo[params.dataIndex].meta100;
          },
        },
      },

      {
        name: "Meta 80%",
        type: "bar",
        stack: stackMetas,
        xAxisIndex: indiceGrid,
        yAxisIndex: indiceGrid,

        data: grupo.map((d) => d.meta80 - d.meta100),

        barWidth: "40%",

        itemStyle: {
          color: "#aaaaaa",
        },

        label: {
          show: true,
          position: "inside",
          color: "#000",
          fontFamily: "Inter, sans-serif",
          fontSize: 12,
          fontWeight: 600,

          formatter(params) {
            return grupo[params.dataIndex].meta80;
          },
        },
      },

      {
        name: "FO ano ant. (YTD)",
        type: "bar",
        stack: stackMetas,
        xAxisIndex: indiceGrid,
        yAxisIndex: indiceGrid,
        data: grupo.map(() => 0),
        barWidth: "40%",
        silent: true,

        itemStyle: {
          color: refBadgeBg,
          borderWidth: 0,
        },

        markPoint: {
          silent: true,

          tooltip: {
            show: false,
          },

          symbol: "roundRect",
          symbolSize: [30, 24],
          symbolOffset: [0, -22],

          itemStyle: {
            color: refBadgeBg,
            borderWidth: 0,
          },

          label: {
            show: true,
            color: refBadgeText,
            fontFamily: "Inter, sans-serif",
            fontSize: 12,
            fontWeight: 600,

            formatter(params) {
              return params.value;
            },
          },

          data: grupo.map((d) => ({
            coord: [d.uhe, d.meta80],
            value: d.referenciaAnterior,
          })),
        },
      },

      {
        name: "FO atual",
        type: "scatter",
        xAxisIndex: indiceGrid,
        yAxisIndex: indiceGrid,

        data: grupo.map((d) => {
          if (d.foAtual === null) {
            return null;
          }

          return {
            value: [d.uhe, d.foAtual === 0 ? 0.001 : d.foAtual],

            valorReal: d.foAtual,
          };
        }),

        symbol: "rect",
        symbolSize: [14, 3],
        symbolOffset: [6, -3],

        itemStyle: {
          color: "#ff1010",
        },

        label: {
          show: true,
          position: "top",
          distance: 0,
          offset: [15, 4],

          color: "#ff0000",
          backgroundColor: "#fff",
          fontFamily: "Inter, sans-serif",
          fontSize: 12,
          fontWeight: 600,

          formatter(params) {
            return typeof params.data === "object" ? params.data.valorReal : "";
          },
        },

        z: 20,
      },
    ];
  }
}

/** Renderiza o gráfico anual de TEIFa e TEIP (%) da CTG Brasil, complexo ou usina selecionada. */
function renderTeifaTeipChart(data, selectedPlant = null) {
  const container = document.querySelector("#outage-history-chart");
  if (!container) return null;
  const theme = getChartTheme();
  const isLight = document.documentElement.dataset.theme === "light";
  const hasComplexFilter = Boolean(data?.label && data.label !== "CTG");
  const months = Array.isArray(data?.months) ? data.months : [];
  const ctgTeifa = Array.isArray(data?.ctgTeifa) ? data.ctgTeifa : [];
  const ctgTeip = Array.isArray(data?.ctgTeip) ? data.ctgTeip : [];
  const teifa = selectedPlant
    ? (Array.isArray(selectedPlant.teifa) ? selectedPlant.teifa : [])
    : (Array.isArray(data?.teifa) ? data.teifa : []);
  const teip = selectedPlant
    ? (Array.isArray(selectedPlant.teip) ? selectedPlant.teip : [])
    : (Array.isArray(data?.teip) ? data.teip : []);
  const showCtgReference = !selectedPlant && hasComplexFilter;
  const plantReferences = selectedPlant
    ? buildPlantRateReferenceSeries(selectedPlant.name, months.length, [theme.danger, theme.attention])
    : [];
  const scopeTag = selectedPlant
    ? (selectedPlant.acronym || selectedPlant.name)
    : (hasComplexFilter ? data.label : null);

  const formatRate = (value, digits = 2) =>
    Number.isFinite(value)
      ? `${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits })}%`
      : "—";

  const plotted = [
    ...teifa,
    ...teip,
    ...(showCtgReference ? [...ctgTeifa, ...ctgTeip] : []),
    ...plantReferences.flatMap(({ data }) => data),
  ].filter(Number.isFinite);
  const maxVal = plotted.length ? Math.max(...plotted) : 5;
  const scaleMax = Math.max(1, Math.ceil((maxVal * 1.18) * 2) / 2);

  const dangerArea = isLight ? "rgba(180,35,24,.10)" : "rgba(255,138,128,.12)";
  const attentionArea = isLight ? "rgba(148,96,11,.10)" : "rgba(255,185,94,.12)";
  const teifaSeriesName = scopeTag ? `TEIFa (${scopeTag})` : "TEIFa (%)";
  const teipSeriesName = scopeTag ? `TEIP (${scopeTag})` : "TEIP (%)";

  const chart = window.echarts.init(container, null, {
    renderer: "canvas",
    devicePixelRatio: window.devicePixelRatio || 1,
  });

  chart.setOption({
    animationDuration: 500,
    color: [theme.danger, theme.attention],
    tooltip: execTooltipOptions(theme, {
      valueFormatter: (value) => formatRate(value),
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return "";
        return renderExecTooltipCard(theme, {
          title: String(list[0].axisValue || ""),
          subtitle: `Taxas equivalentes de indisponibilidade — ${data?.year || new Date().getFullYear()}`,
          rows: list.map((pt) => ({
            label: pt.seriesName,
            value: formatRate(pt.value, plantReferences.some(({ name }) => name === pt.seriesName) ? 3 : 2),
            color: typeof pt.color === "string" ? pt.color : "",
          })),
        });
      },
    }),
    legend: {
      top: 8,
      left: "center",
      itemWidth: 20,
      itemHeight: 8,
      itemGap: 14,
      textStyle: {
        color: theme.text,
        fontFamily: "Inter, sans-serif",
        fontSize: 12,
      },
      data: [
        teifaSeriesName,
        teipSeriesName,
        ...(showCtgReference ? ["TEIFa (CTG)", "TEIP (CTG)"] : []),
        ...plantReferences.map(({ name }) => name),
      ],
    },
    grid: { top: 58, left: 54, right: 32, bottom: 42 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: months,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: {
        color: theme.muted,
        fontSize: 12,
        interval: 0,
        hideOverlap: true,
        margin: 12,
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: scaleMax,
      splitNumber: 5,
      axisLabel: {
        color: theme.text,
        fontSize: 12,
        margin: 10,
        formatter: (value) =>
          `${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`,
      },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    series: [
      {
        name: teifaSeriesName,
        type: "line",
        data: teifa,
        smooth: 0.2,
        symbol: "circle",
        symbolSize: 7,
        lineStyle: { width: 2.6, color: theme.danger },
        itemStyle: { color: theme.danger },
        areaStyle: { color: dangerArea },
        label: {
          show: true,
          position: "top",
          distance: 7,
          color: theme.danger,
          fontFamily: "Inter, sans-serif",
          fontSize: 11,
          fontWeight: 600,
          formatter: ({ value }) => (Number.isFinite(value) ? formatRate(value) : ""),
        },
        z: 4,
      },
      {
        name: teipSeriesName,
        type: "line",
        data: teip,
        smooth: 0.2,
        symbol: "circle",
        symbolSize: 7,
        lineStyle: { width: 2.6, color: theme.attention },
        itemStyle: { color: theme.attention },
        areaStyle: { color: attentionArea },
        label: {
          show: true,
          position: "top",
          distance: 7,
          color: theme.attention,
          fontFamily: "Inter, sans-serif",
          fontSize: 11,
          fontWeight: 600,
          formatter: ({ value }) => (Number.isFinite(value) ? formatRate(value) : ""),
        },
        z: 3,
      },
      ...(showCtgReference
        ? [
          {
            name: "TEIFa (CTG)",
            type: "line",
            data: ctgTeifa,
            smooth: 0.2,
            symbol: "none",
            lineStyle: { width: 1.7, type: "dashed", color: theme.danger },
            itemStyle: { color: theme.danger },
            z: 2,
          },
          {
            name: "TEIP (CTG)",
            type: "line",
            data: ctgTeip,
            smooth: 0.2,
            symbol: "none",
            lineStyle: { width: 1.7, type: "dashed", color: theme.attention },
            itemStyle: { color: theme.attention },
            z: 2,
          },
        ]
        : []),
      ...plantReferences,
    ],
  });
  charts.push(chart);
  return chart;
}

/** Preenche o seletor de usinas preservando a seleção válida. */
function syncHistoryPlantSelect(select, history, selectedId) {
  const plants = Array.isArray(history?.plants) ? history.plants : [];
  const selectedPlant = plants.find((plant) => String(plant.id) === selectedId);
  if (select) {
    const allLabel = `Todas (${history?.label || "CTG"})`;
    select.innerHTML = `<option value="">${escapeHtml(allLabel)}</option>${plants
      .map(
        (plant) =>
          `<option value="${escapeHtml(plant.id)}">${escapeHtml(plant.acronym ? `${plant.acronym} — ${plant.name}` : plant.name)}</option>`,
      )
      .join("")}`;
    select.value = selectedPlant ? String(selectedPlant.id) : "";
  }
  return selectedPlant;
}

/** Renderiza o card superior direito alternando entre Paradas Forçadas e TEIFa/TEIP. */
function renderOutagesPanel(data) {
  if (!data) return;
  if (outagesChart) {
    const idx = charts.indexOf(outagesChart);
    if (idx !== -1) charts.splice(idx, 1);
    outagesChart.dispose();
    outagesChart = null;
  }
  const isRates = activeOutagesMode === "rates";
  const titleEl = document.querySelector("#outages-panel-title");
  const container = document.querySelector("#outage-history-chart");
  const ratesData = data.teifaTeipHistory || {};
  const year = ratesData.year || data.availabilityProjection?.year || new Date().getFullYear();
  const hasComplexFilter = Boolean(ratesData.label && ratesData.label !== "CTG");
  const select = document.querySelector("#teifa-teip-plant-select");
  const selectedPlant = syncHistoryPlantSelect(select, ratesData, selectedTeifaPlantId);
  selectedTeifaPlantId = selectedPlant ? String(selectedPlant.id) : "";
  if (select) select.hidden = !isRates;

  const complexSelect = document.querySelector("#outage-complex-select");
  if (complexSelect) complexSelect.hidden = isRates;
  const outageHistory = data.outageHistory || [];
  if (!isRates) {
    const complexes = [...new Set(outageHistory.map((item) => item.complexName).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, "pt-BR"));
    if (!complexes.includes(selectedOutageComplex)) selectedOutageComplex = "";
    if (complexSelect) {
      complexSelect.innerHTML = `<option value="">Todas (${escapeHtml(data.activeComplex || "CTG")})</option>${complexes
        .map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`)
        .join("")}`;
      complexSelect.value = selectedOutageComplex;
    }
  }

  if (titleEl) {
    titleEl.textContent = isRates
      ? selectedPlant
        ? `TEIFa / TEIP — ${selectedPlant.name.toUpperCase()}/${year}`
        : `TEIFa / TEIP — ${hasComplexFilter ? `${ratesData.label} + CTG` : "CTG BRASIL"}/${year}`
      : "PARADAS FORÇADAS - HISTÓRICO";
  }
  if (container) {
    container.setAttribute(
      "aria-label",
      isRates
        ? "Evolução anual de TEIFa e TEIP"
        : "Histórico de paradas forçadas",
    );
  }
  document.querySelectorAll("#outages-chart-toggle [data-outages-mode]").forEach((btn) => {
    const active = btn.dataset.outagesMode === activeOutagesMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  outagesChart = isRates
    ? renderTeifaTeipChart(ratesData, selectedPlant)
    : renderOutageChart(outageHistory, selectedOutageComplex || data.activeComplex);
}

/** Renderiza todos os componentes que dependem do payload executivo. */
function renderDashboard(data) {
  disposeCharts();
  renderHeader(data.meta);
  renderKpis(data.kpis);
  renderProjectionPanel(data.availabilityProjection);
  renderSummary(data.summary);
  renderFleet(data.plants);
  renderEvolutionChart(data);
  renderFidTime();
  renderOutagesPanel(data);
  replaceLocalIcons();
}

/** Registra navegação responsiva, atualização e controles de filtro. */
function bindInteractions() {
  document
    .querySelector("#executive-refresh")
    .addEventListener("click", async () => {
      const button = document.querySelector("#executive-refresh");
      button.style.animation = "spin .7s linear infinite";
      try {
        const complexName = document.querySelector("#complex-filter")?.value || "";
        void loadFidTime();
        const [freshExecutive] = await Promise.all([
          fetchExecutiveDashboard(complexName),
          loadUhes(),
        ]);
        executiveData = freshExecutive;
        renderDashboard(executiveData);
        showToast("Painel e lista de UHEs atualizados.", "success");
      } catch (error) {
        showToast(error.message, "error");
      } finally {
        button.style.animation = "";
      }
    });
  document.querySelector("#clear-filters")?.addEventListener("click", async () => {
    const complexFilter = document.querySelector("#complex-filter");
    if (complexFilter) complexFilter.value = "";
    await applyComplexFilter();
    showToast("Filtros restaurados para o período padrão.");
  });
  document
    .querySelector("#system-settings-button")
    .addEventListener("click", () => window.location.assign("/settings.html"));
  document
    .querySelector("#complex-filter")
    ?.addEventListener("change", () => void applyComplexFilter());

  document.querySelector("#availability-projection-toggle").addEventListener("click", (event) => {
    const button = event.target.closest("[data-projection-mode]");
    if (!button || button.dataset.projectionMode === activeProjectionMode) return;
    activeProjectionMode = button.dataset.projectionMode;
    if (executiveData) renderProjectionPanel(executiveData.availabilityProjection);
  });
  document.querySelectorAll(".fid-time-controls select").forEach((select) => {
    select.addEventListener("change", renderFidTime);
  });
  document.querySelector("#fid-time-mode-toggle")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-fid-time-mode]");
    if (!button) return;
    const nextMode = button.dataset.fidTimeMode;
    if (nextMode !== "annual" && nextMode !== "monthly") return;
    if (nextMode === activeFidTimeMode) return;
    activeFidTimeMode = nextMode;
    renderFidTime();
  });

  document
    .querySelector("#evolution-chart-toggle")
    ?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-evolution-mode]");
      if (!button) return;
      const nextMode = button.dataset.evolutionMode;
      if (nextMode !== "id" && nextMode !== "fid") return;
      if (nextMode === activeEvolutionMode) return;
      activeEvolutionMode = nextMode;
      if (executiveData) renderEvolutionChart(executiveData);
    });

  document
    .querySelector("#evolution-plant-select")
    ?.addEventListener("change", (event) => {
      selectedEvolutionPlantId = event.target.value;
      if (executiveData) renderEvolutionChart(executiveData);
    });

  document
    .querySelector("#outages-chart-toggle")
    ?.addEventListener("click", (event) => {
      const button = event.target.closest("[data-outages-mode]");
      if (!button) return;
      const nextMode = button.dataset.outagesMode;
      if (nextMode !== "forced" && nextMode !== "rates") return;
      if (nextMode === activeOutagesMode) return;
      activeOutagesMode = nextMode;
      if (executiveData) renderOutagesPanel(executiveData);
    });

  document
    .querySelector("#outage-complex-select")
    ?.addEventListener("change", (event) => {
      selectedOutageComplex = event.target.value;
      if (executiveData && activeOutagesMode === "forced") {
        renderOutagesPanel(executiveData);
      }
    });

  document
    .querySelector("#teifa-teip-plant-select")
    ?.addEventListener("change", (event) => {
      selectedTeifaPlantId = String(event.target.value || "");
      if (executiveData && activeOutagesMode === "rates") {
        renderOutagesPanel(executiveData);
      }
    });

  const tableModal = document.querySelector("#table-expand-modal");
  const tableModalTitle = document.querySelector("#table-modal-title");
  const tableModalBody = document.querySelector("#table-modal-body");
  const tableModalClose = document.querySelector("#table-modal-close");

  function openTableModal(kind) {
    if (!tableModal || !tableModalTitle || !tableModalBody) return;
    tableModal.classList.toggle("table-modal--compact", kind === "summary");
    if (kind === "fleet") {
      tableModalTitle.textContent = "DESEMPENHO POR USINA";
      const source = document.querySelector("#performance .executive-table");
      if (!source) return;
      const clone = source.cloneNode(true);
      clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      tableModalBody.replaceChildren(clone);
    } else if (kind === "summary") {
      const period = document.querySelector("#summary-period")?.textContent?.trim();
      tableModalTitle.textContent = period ? `RESUMO DO PERÍODO ${period}` : "RESUMO DO PERÍODO";
      const source = document.querySelector("#summary-table");
      if (!source) return;
      const clone = source.cloneNode(true);
      clone.removeAttribute("id");
      clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
      tableModalBody.replaceChildren(clone);
    } else {
      return;
    }
    if (typeof tableModal.showModal === "function") {
      tableModal.showModal();
    } else {
      tableModal.setAttribute("open", "");
    }
  }

  function closeTableModal() {
    if (!tableModal) return;
    if (typeof tableModal.close === "function" && tableModal.open) {
      tableModal.close();
    } else {
      tableModal.removeAttribute("open");
    }
  }

  document.querySelectorAll("[data-expand-table]").forEach((button) => {
    button.addEventListener("click", () => openTableModal(button.dataset.expandTable));
  });
  tableModalClose?.addEventListener("click", closeTableModal);
  tableModal?.addEventListener("click", (event) => {
    if (event.target === tableModal) closeTableModal();
  });

  window.addEventListener("themechange", () => {
    if (executiveData) renderDashboard(executiveData);
  });
  let resizeTimer = null;
  window.addEventListener(
    "resize",
    () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        charts.forEach((chart) => chart.resize());
      }, 120);
    },
    { passive: true },
  );
}

/** Ponto de entrada da visão executiva. */
async function init() {
  try {
    const [, , fetchedExecutive] = await Promise.all([
      initializeAuthenticatedPage(),
      waitForLibraries(),
      fetchExecutiveDashboard(),
      loadUhes(),
    ]);
    executiveData = fetchedExecutive;
    renderDashboard(executiveData);
    bindInteractions();
    void loadFidTime();
  } catch (error) {
    console.error(error);
    showToast(error.message || "Não foi possível carregar o painel executivo.", "error");
  }
}

init();
