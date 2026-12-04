import { fetchExecutiveDashboard, fetchActiveUhes } from "./api.js";
import { replaceLocalIcons } from "./icons.js";
import { initializeAuthenticatedPage } from "./auth-session.js";
import { createToast } from "./ui-feedback.mjs?v=20261204-9";

const charts = [];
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

/** Monta o segundo nível do menu Usinas somente com os cadastros ativos. */
function renderPlantsMenu(plants) {
  const submenu = document.querySelector("#plants-submenu");
  submenu.innerHTML = plants.length
    ? plants.map((plant) => `
      <a class="plants-submenu-link" href="/uhe.html?plant=${encodeURIComponent(plant.id)}" title="Abrir ${escapeHtml(plant.shortName || plant.name)}">
        ${escapeHtml(plant.shortName || plant.name || plant.acronym)}
      </a>`).join("")
    : '<span class="plants-submenu-status">Nenhuma usina ativa.</span>';
}

/** Reconsulta todos os dados compatíveis e aplica o complexo selecionado. */
async function applyComplexFilter() {
  const select = document.querySelector("#complex-filter");
  const complexName = select.value;
  const requestId = ++executiveRequestId;
  select.disabled = true;
  try {
    const data = await fetchExecutiveDashboard(complexName);
    if (requestId !== executiveRequestId) return;
    executiveData = data;
    renderDashboard(executiveData);
  } catch (error) {
    if (requestId === executiveRequestId) showToast(error.message, "error");
  } finally {
    if (requestId === executiveRequestId) select.disabled = false;
  }
}

/** Consulta a lista atual no banco e atualiza o menu de usinas e as opções de complexo. */
async function loadUhes() {
  try {
    uheData = await fetchActiveUhes();
    renderPlantsMenu(uheData.items);
    renderComplexFilter(uheData.complexes);
  } catch (error) {
    document.querySelector("#plants-submenu").innerHTML =
      '<span class="plants-submenu-status">Não foi possível carregar as usinas.</span>';
    throw error;
  }
}

/** Formata índices percentuais com duas casas decimais. */
function formatPercentage(value) {
  return Number.isFinite(value)
    ? `${value.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
    : "—";
}

/** Monta em ECharts a projeção de dezembro e os três goals de cada UHE. */
function renderAvailabilityProjection(projection) {
  const items = projection?.items || [];
  const title = document.querySelector("#availability-projection-title");
  const container = document.querySelector("#ranking-list");
  title.textContent = `PROJEÇÃO DA DISPONIBILIDADE (%) EM DEZ/${projection?.year || new Date().getFullYear()}${projection?.activeComplex ? ` — ${projection.activeComplex} + CTG` : ""}`;

  if (!items.length) {
    container.innerHTML =
      '<p class="projection-empty">Nenhuma projeção disponível para o ano atual.</p>';
    return;
  }

  container.innerHTML = "";
  const theme = getChartTheme();
  const values = items
    .flatMap((item) => [
      item.value,
      item.goals.goal80,
      item.goals.goal100,
      item.goals.goal120,
    ])
    .filter(Number.isFinite);
  let scaleMin = Math.max(0, Math.floor(Math.min(...values)) - 1);
  let scaleMax = Math.min(100, Math.ceil(Math.max(...values)) + 1);
  if (scaleMax - scaleMin < 2) {
    scaleMin = Math.max(0, scaleMin - 1);
    scaleMax = Math.min(100, scaleMax + 1);
  }
  const categories = items.map((item) =>
    String(item.acronym || item.name || "—")
      .trim()
      .toUpperCase(),
  );
  const chart = window.echarts.init(container, null, {
    renderer: "canvas",
    devicePixelRatio: window.devicePixelRatio || 1,
  });
  const goalSeries = (name, goalKey, color) => ({
    name,
    type: "scatter",
    data: items.map((item, index) => [categories[index], item.goals[goalKey]]),
    symbol: "circle",
    symbolSize: 8,
    itemStyle: { color, borderColor: theme.panel, borderWidth: 1 },
    emphasis: { scale: 1.25 },
    z: 5,
  });

  chart.setOption({
    animation: false,
    tooltip: execTooltipOptions(theme, {
      axisPointer: { type: "shadow" },
      formatter: (params) => {
        const item = items[params[0]?.dataIndex];
        if (!item) return "";
        return renderExecTooltipCard(theme, {
          title: item.name,
          subtitle: "Projeção de disponibilidade vs metas",
          rows: [
            { label: "ID_DEZ", value: formatPercentage(item.value), color: theme.blue },
            { label: "Goal 80", value: formatPercentage(item.goals.goal80), color: theme.attention },
            { label: "Goal 100", value: formatPercentage(item.goals.goal100), color: theme.green },
            { label: "Goal 120", value: formatPercentage(item.goals.goal120), color: theme.target }
          ]
        });
      },
    }),
    legend: {
      top: 3,
      left: "center",
      itemWidth: 14,
      itemHeight: 7,
      itemGap: 16,
      textStyle: {
        color: theme.text,
        fontFamily: "Inter, sans-serif",
        fontSize: 12,
      },
      data: ["ID_DEZ", "Goal 80", "Goal 100", "Goal 120"],
    },
    grid: { top: 48, left: 50, right: 24, bottom: 46 },
    xAxis: {
      type: "category",
      data: categories,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: {
        interval: 0,
        color: theme.text,
        fontSize: 12,
        formatter: (value) => (value === "CTG" ? `{ctg|${value}}` : value),
        rich: { ctg: { color: theme.blue, fontSize: 12, fontWeight: 700 } },
      },
    },
    yAxis: {
      type: "value",
      min: scaleMin,
      max: scaleMax,
      interval: 1,
      axisLabel: {
        color: theme.muted,
        fontSize: 12,
        formatter: "{value}%",
        margin: 10,
      },
      splitLine: { lineStyle: { color: theme.grid } },
    },
    series: [
      {
        name: "ID_DEZ",
        type: "bar",
        barMaxWidth: 18,
        data: items.map((item, index) => ({
          value: item.value,
          itemStyle: {
            color: item.isCtg ? theme.tooltipText : theme.blue,
            borderColor: item.isCtg ? theme.label : theme.blue,
            borderWidth: item.isCtg ? 2 : 0,
            borderRadius: [3, 3, 0, 0],
          },
          label: {
            color: item.isCtg ? theme.tooltipText : theme.label,
            fontWeight: item.isCtg ? 700 : 600,
            offset: [0, index % 2 === 0 ? 0 : -14],
          },
        })),
        label: {
          show: true,
          position: "top",
          distance: 7,
          fontFamily: "Inter, sans-serif",
          fontSize: 12,
          fontWeight: 600,
          formatter: ({ value }) =>
            `${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`,
        },
        z: 2,
      },
      goalSeries("Goal 80", "goal80", theme.attention),
      goalSeries("Goal 100", "goal100", theme.blue),
      goalSeries("Goal 120", "goal120", theme.green),
    ],
  });
  charts.push(chart);
}

/** Monta a tabela compacta e o período atual do resumo. */
function renderSummary(summary) {
  const items = Array.isArray(summary?.items) ? summary.items : [];
  document.querySelector("#summary-period").textContent = summary?.periodCurrent
    ? `(${summary.periodCurrent})`
    : "";
  const rows = items
    .map(
      (item) =>
        `<div class="summary-row"><span>${escapeHtml(item.indicator)}</span><span class="value">${escapeHtml(item.value)}</span><span class="${escapeHtml(item.tone)}">${escapeHtml(item.variation)}</span></div>`,
    )
    .join("");
  document.querySelector("#summary-table").innerHTML =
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
  const rows = Array.isArray(plants) ? plants : [];
  document.querySelector("#fleet-body").innerHTML = rows.length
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
function renderAnnualKpiChart(data, { id, title, isFid = false }) {
  const theme = getChartTheme();
  const container = document.querySelector(`#global-${id}-chart`);
  const hasComplexFilter = data.label && data.label !== "CTG";
  document.querySelector(`#global-${id}-title`).textContent =
    `${title} — ${hasComplexFilter ? `${data.label} + CTG` : "CTG"}/${data.year}`;
  const formatValue = (value) => Number.isFinite(value)
    ? `${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: isFid ? 4 : 1, maximumFractionDigits: isFid ? 4 : 1 })}${isFid ? "" : "%"}`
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
    ...(hasComplexFilter ? data.ctgValues || [] : []),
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
        ...(hasComplexFilter ? [data.label] : []),
        "CTG",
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
      ...(isFid ? { splitNumber: 5 } : { interval: 1 }),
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
        name: hasComplexFilter ? data.label : "CTG",
        type: "line",
        data: data.values,
        smooth: 0.18,
        symbol: "circle",
        symbolSize: 8,
        lineStyle: { width: 2.8, color: hasComplexFilter ? theme.green : theme.blue },
        itemStyle: { color: hasComplexFilter ? theme.green : theme.blue },
        areaStyle: { color: hasComplexFilter ? theme.greenArea : theme.blueArea },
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
      ...(hasComplexFilter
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
}

/** Compara as paradas por usina e mantém o consolidado CTG após o filtro. */
function renderOutageChart(outageHistory, activeComplex = null) {
  const theme = getChartTheme();
  const isCtg = (item) => ["CTG", "CTG BRASIL"].includes(item.uhe.toUpperCase());
  const ctg = outageHistory.filter(isCtg);
  const plantRows = outageHistory.filter((item) => !isCtg(item));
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
          subtitle: d.referenciaAnterior ? `Ref. anterior: ${d.referenciaAnterior}` : "",
          rows: [
            { label: "FO ano anterior", value: d.foAnterior, color: "#7f9bb3" },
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

        markPoint: {
          silent: true,

          tooltip: {
            show: false,
          },

          symbol: "rect",
          symbolSize: [30, 24],
          symbolOffset: [0, -22],

          itemStyle: {
            color: "#ffc000",
            borderColor: "#111",
            borderWidth: 2,
          },

          label: {
            show: true,
            color: "#000",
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

/** Renderiza todos os componentes que dependem do payload executivo. */
function renderDashboard(data) {
  disposeCharts();
  renderHeader(data.meta);
  renderKpis(data.kpis);
  renderAvailabilityProjection(data.availabilityProjection);
  renderSummary(data.summary);
  renderFleet(data.plants);
  renderAnnualKpiChart(data.availabilityHistory, { id: "availability", title: "EVOLUÇÃO DA DISPONIBILIDADE GLOBAL (%)" });
  renderAnnualKpiChart(data.fidHistory, { id: "fid", title: "EVOLUÇÃO DO FID GLOBAL", isFid: true });
  renderOutageChart(data.outageHistory, data.activeComplex);
  replaceLocalIcons();
}

/** Registra navegação responsiva, atualização e controles de filtro. */
function bindInteractions() {
  const plantsMenuToggle = document.querySelector("#plants-menu-toggle");
  const plantsSubmenu = document.querySelector("#plants-submenu");
  plantsMenuToggle.addEventListener("click", () => {
    const expanded = plantsMenuToggle.getAttribute("aria-expanded") === "true";
    plantsSubmenu.style.setProperty("--plants-menu-top", `${plantsMenuToggle.getBoundingClientRect().top}px`);
    plantsMenuToggle.setAttribute("aria-expanded", String(!expanded));
    plantsSubmenu.hidden = expanded;
  });
  document
    .querySelector("#menu-button")
    .addEventListener("click", () =>
      document.querySelector("#sidebar").classList.toggle("open"),
    );
  document
    .querySelectorAll(".nav-item")
    .forEach((link) =>
      link.addEventListener("click", () => {
        if (link === plantsMenuToggle) return;
        document.querySelector("#sidebar").classList.remove("open");
      }),
    );
  document
    .querySelector("#executive-refresh")
    .addEventListener("click", async () => {
      const button = document.querySelector("#executive-refresh");
      button.style.animation = "spin .7s linear infinite";
      try {
        const complexName = document.querySelector("#complex-filter").value;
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
    document.querySelector("#complex-filter").value = "";
    await applyComplexFilter();
    showToast("Filtros restaurados para o período padrão.");
  });
  document
    .querySelector("#system-settings-button")
    .addEventListener("click", () => window.location.assign("/settings.html"));
  document
    .querySelector("#complex-filter")
    .addEventListener("change", () => void applyComplexFilter());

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
  } catch (error) {
    console.error(error);
    showToast(error.message || "Não foi possível carregar o painel executivo.", "error");
  }
}

init();
