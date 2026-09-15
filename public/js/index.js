import { fetchExecutiveDashboard, fetchActiveUhes } from "./api.js";
import { replaceLocalIcons } from "./icons.js";
import { initializeAuthenticatedPage } from "./auth-session.js";

const charts = [];
let executiveData = null;
let uheData = { items: [], complexes: [] };
let toastTimer = null;
let plantMap = null;
let plantMarkerLayer = null;
let plantMarkers = new Map();
let plantLegendElement = null;
let executiveRequestId = 0;

const PREFIX_COLORS = {
  UHE: "#63b932",
  PCH: "#168fd1",
};
const FALLBACK_PREFIX_COLORS = [
  "#f0a916",
  "#8b5cf6",
  "#ef5da8",
  "#2dd4bf",
  "#f97316",
  "#94a3b8",
];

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
function showToast(message) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2500);
}

/** Aguarda a biblioteca de gráficos carregada por CDN. */
async function waitForLibraries() {
  const timeoutAt = Date.now() + 8000;
  while ((!window.echarts || !window.L) && Date.now() < timeoutAt) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error("Não foi possível carregar o ECharts.");
  if (!window.L) throw new Error("Não foi possível carregar o Leaflet.");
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

/** Normaliza o tipo cadastrado em PREFIXO para agrupamento e legenda. */
function normalizePrefix(prefix) {
  const value = String(prefix || "").trim();
  return value ? value.toUpperCase() : "SEM PREFIXO";
}

/** Retorna uma cor estável para cada PREFIXO, incluindo tipos futuros. */
function getPrefixColor(prefix) {
  const normalized = normalizePrefix(prefix);
  if (PREFIX_COLORS[normalized]) return PREFIX_COLORS[normalized];
  const hash = [...normalized].reduce(
    (total, character) => total + character.charCodeAt(0),
    0,
  );
  return FALLBACK_PREFIX_COLORS[hash % FALLBACK_PREFIX_COLORS.length];
}

/** Atualiza a legenda do mapa com uma esfera colorida para cada PREFIXO ativo. */
function renderMapLegend(plants) {
  const types = [
    ...new Set(plants.map((plant) => normalizePrefix(plant.prefix))),
  ].sort();
  plantLegendElement.innerHTML = `<strong>TIPO</strong>${types
    .map(
      (type) => `
    <span class="uhe-map-legend-item"><i style="background:${getPrefixColor(type)}"></i><b>${escapeHtml(type)}</b></span>
  `,
    )
    .join("")}`;
}

/** Inicializa uma única instância Leaflet com a camada pública do OpenStreetMap. */
function ensurePlantMap() {
  if (plantMap) return plantMap;

  plantMap = window.L.map("plant-map", {
    zoomControl: true,
    minZoom: 3,
    maxZoom: 18,
  }).setView([-22.4, -50.6], 5);
  window.L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(plantMap);
  plantMarkerLayer = window.L.layerGroup().addTo(plantMap);
  const legendControl = window.L.control({ position: "bottomright" });
  legendControl.onAdd = () => {
    plantLegendElement = window.L.DomUtil.create("div", "uhe-map-legend");
    window.L.DomEvent.disableClickPropagation(plantLegendElement);
    return plantLegendElement;
  };
  legendControl.addTo(plantMap);
  return plantMap;
}

/** Monta o conteúdo seguro exibido ao clicar em um marcador. */
function createPlantPopup(plant) {
  return `<div class="uhe-popup">
    <strong>${escapeHtml(plant.name || plant.shortName || plant.acronym || `UHE ${plant.id}`)}</strong>
    <span>${escapeHtml(plant.complexName || "Complexo não informado")}</span>
    <dl>
      <dt>Sigla</dt><dd>${escapeHtml(plant.acronym || "—")}</dd>
      <dt>Tipo</dt><dd>${escapeHtml(normalizePrefix(plant.prefix))}</dd>
      <dt>Rio</dt><dd>${escapeHtml(plant.river || "—")}</dd>
      <dt>Potência</dt><dd>${formatPower(plant.installedPower)} MW</dd>
      <dt>UGs</dt><dd>${escapeHtml(plant.generatingUnits ?? "—")}</dd>
    </dl>
  </div>`;
}

/** Atualiza os marcadores e a lista lateral com as UHEs filtradas. */
function renderUheMap(plants) {
  const map = ensurePlantMap();
  const mapList = document.querySelector("#map-list");
  const loading = document.querySelector("#map-loading");
  plantMarkerLayer.clearLayers();
  plantMarkers = new Map();
  renderMapLegend(plants);

  const bounds = window.L.latLngBounds();
  const locatedPlants = plants.filter(
    (plant) =>
      Number.isFinite(plant.latitude) && Number.isFinite(plant.longitude),
  );

  locatedPlants.forEach((plant, index) => {
    const markerColor = getPrefixColor(plant.prefix);
    const icon = window.L.divIcon({
      className: "uhe-marker-shell",
      html: `<span class="uhe-marker-pin" style="--marker-color:${markerColor}"><b>${index + 1}</b></span>`,
      iconSize: [28, 34],
      iconAnchor: [14, 31],
      popupAnchor: [0, -28],
    });
    const marker = window.L.marker([plant.latitude, plant.longitude], {
      icon,
      title: plant.name,
    })
      .bindPopup(createPlantPopup(plant), { maxWidth: 240 })
      .addTo(plantMarkerLayer);
    plantMarkers.set(String(plant.id), marker);
    bounds.extend([plant.latitude, plant.longitude]);
  });

  mapList.innerHTML =
    plants
      .map(
        (
          plant,
          index,
        ) => `<button class="map-plant-item" type="button" data-uhe-id="${escapeHtml(plant.id)}">
    <span class="rank-number" style="background:${getPrefixColor(plant.prefix)}">${index + 1}</span>
    <span><strong>${escapeHtml(plant.shortName || plant.name)}</strong><small>${escapeHtml(plant.complexName || "Sem complexo")}</small></span>
  </button>`,
      )
      .join("") ||
    '<p class="map-empty">Nenhuma UHE encontrada para este complexo.</p>';

  mapList.querySelectorAll("[data-uhe-id]").forEach((button) =>
    button.addEventListener("click", () => {
      const marker = plantMarkers.get(button.dataset.uheId);
      if (!marker) return;
      map.flyTo(marker.getLatLng(), Math.max(map.getZoom(), 8), {
        duration: 0.6,
      });
      marker.openPopup();
    }),
  );

  if (bounds.isValid()) {
    map.fitBounds(bounds, {
      padding: [28, 28],
      maxZoom: locatedPlants.length === 1 ? 9 : 7,
    });
  } else {
    map.setView([-22.4, -50.6], 5);
  }
  window.setTimeout(() => map.invalidateSize(), 0);
  loading.hidden = true;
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

/** Retorna as usinas pertencentes ao complexo atualmente selecionado. */
function getSelectedComplexPlants() {
  const complexName = document.querySelector("#complex-filter").value;
  return complexName
    ? uheData.items.filter((plant) => plant.complexName === complexName)
    : uheData.items;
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
  renderUheMap(getSelectedComplexPlants());
  select.disabled = true;
  try {
    const data = await fetchExecutiveDashboard(complexName);
    if (requestId !== executiveRequestId) return;
    executiveData = data;
    renderDashboard(executiveData);
    renderUheMap(getSelectedComplexPlants());
  } catch (error) {
    if (requestId === executiveRequestId) showToast(error.message);
  } finally {
    if (requestId === executiveRequestId) select.disabled = false;
  }
}

/** Consulta a lista atual no banco e atualiza mapa e opções de complexo. */
async function loadUhes() {
  const loading = document.querySelector("#map-loading");
  loading.hidden = false;
  loading.textContent = "Carregando usinas...";
  try {
    uheData = await fetchActiveUhes();
    renderPlantsMenu(uheData.items);
    renderComplexFilter(uheData.complexes);
    renderUheMap(getSelectedComplexPlants());
  } catch (error) {
    loading.hidden = false;
    loading.textContent = "Não foi possível consultar as UHEs.";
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
    devicePixelRatio: Math.max(window.devicePixelRatio || 1, 2),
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
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: theme.tooltip,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText, fontSize: 12 },
      formatter: (params) => {
        const item = items[params[0]?.dataIndex];
        if (!item) return "";
        return (
          `<strong>${escapeHtml(item.name)}</strong><br>` +
          `ID_DEZ: ${formatPercentage(item.value)}<br>` +
          `Goal 80: ${formatPercentage(item.goals.goal80)}<br>` +
          `Goal 100: ${formatPercentage(item.goals.goal100)}<br>` +
          `Goal 120: ${formatPercentage(item.goals.goal120)}`
        );
      },
    },
    legend: {
      top: 3,
      left: "center",
      itemWidth: 14,
      itemHeight: 7,
      itemGap: 8,
      textStyle: {
        color: theme.text,
        fontFamily: "Barlow Condensed",
        fontSize: 9,
      },
      data: ["ID_DEZ", "Goal 80", "Goal 100", "Goal 120"],
    },
    grid: { top: 38, left: 42, right: 10, bottom: 46 },
    xAxis: {
      type: "category",
      data: categories,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: {
        interval: 0,
        color: theme.text,
        fontSize: 9,
        formatter: (value) => (value === "CTG" ? `{ctg|${value}}` : value),
        rich: { ctg: { color: theme.blue, fontWeight: 700 } },
      },
    },
    yAxis: {
      type: "value",
      min: scaleMin,
      max: scaleMax,
      interval: 1,
      axisLabel: {
        color: theme.muted,
        fontSize: 9,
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
            offset: [0, index % 2 === 0 ? 0 : -8],
          },
        })),
        label: {
          show: true,
          position: "top",
          distance: 4,
          fontSize: 9,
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
    <td><a class="plant-cell" href="/uhe.html?plant=${encodeURIComponent(plant.slug)}"><span class="rank-number ${plant.type === "PCH" ? "pch" : ""}">${plant.rank}</span>${escapeHtml(plant.name || "NA")}</a></td>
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

/** Cria a evolução mensal do complexo sem remover a referência consolidada da CTG. */
function renderAvailabilityChart(data) {
  const theme = getChartTheme();
  const container = document.querySelector("#global-availability-chart");
  const hasComplexFilter = data.label && data.label !== "CTG";
  document.querySelector("#global-availability-title").textContent =
    `EVOLUÇÃO DA DISPONIBILIDADE GLOBAL (%) — ${hasComplexFilter ? `${data.label} + CTG` : "CTG"}/${data.year}`;
  const chart = window.echarts.init(container, null, {
    renderer: "canvas",
    devicePixelRatio: Math.max(window.devicePixelRatio || 1, 2),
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
  const scaleMin = Math.max(0, Math.floor(Math.min(...plottedValues)) - 1);
  const scaleMax = Math.min(100, Math.ceil(Math.max(...plottedValues)) + 1);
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
    tooltip: {
      trigger: "axis",
      backgroundColor: theme.tooltip,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
    },
    legend: {
      top: 8,
      left: "center",
      itemWidth: 22,
      itemHeight: 8,
      itemGap: 14,
      textStyle: {
        color: theme.text,
        fontFamily: "Barlow Condensed",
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
    grid: { top: 66, left: 52, right: 22, bottom: 42 },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: data.months,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: theme.axis } },
      axisLabel: { color: theme.muted, fontSize: 11, interval: 0, margin: 14 },
    },
    yAxis: {
      type: "value",
      min: scaleMin,
      max: scaleMax,
      interval: 1,
      axisLabel: {
        color: theme.text,
        formatter: "{value}%",
        fontSize: 11,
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
          distance: 8,
          color: theme.label,
          fontSize: 10,
          fontWeight: 600,
          formatter: ({ value }) =>
            Number.isFinite(value)
              ? `${Number(value).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
              : "",
        },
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
      textStyle: {
        color: theme.text,
        fontFamily: "Barlow Condensed",
      },

      data: [
        "FO ano anterior",
        "Meta 120%",
        "Meta 100%",
        "Meta 80%",
        "FO atual",
      ],
    },

    tooltip: {
      trigger: "axis",
      backgroundColor: theme.tooltip,
      borderColor: theme.tooltipBorder,
      textStyle: {
        color: theme.tooltipText,
      },

      axisPointer: {
        type: "shadow",
      },

      formatter(params) {
        const nomeUhe = params[0].axisValue;
        const d = dadosPorUhe[nomeUhe];

        if (!d) {
          return "";
        }

        return `
                        <strong>${escapeHtml(d.uhe)}</strong><br>
                        FO ano anterior: ${escapeHtml(d.foAnterior)}<br>
                        Meta 120%: ${escapeHtml(d.meta120)}<br>
                        Meta 100%: ${escapeHtml(d.meta100)}<br>
                        Meta 80%: ${escapeHtml(d.meta80)}<br>
                        FO atual: ${escapeHtml(d.foAtual ?? "-")}<br>
                        Referência anterior:
                        ${escapeHtml(d.referenciaAnterior)}
                    `;
      },
    },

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
    devicePixelRatio: Math.max(window.devicePixelRatio || 1, 2),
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
          color: "#176783",
          fontFamily: "Inter",
          fontSize: 10,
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
          fontFamily: "Inter",
          fontSize: 10,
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
          fontFamily: "Inter",
          fontSize: 10,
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
          fontFamily: "Inter",
          fontSize: 10,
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
          symbolSize: [24, 20],
          symbolOffset: [0, -18],

          itemStyle: {
            color: "#ffc000",
            borderColor: "#111",
            borderWidth: 2,
          },

          label: {
            show: true,
            color: "#000",
            fontFamily: "Inter",
            fontSize: 10,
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
          fontFamily: "Inter",
          fontSize: 10,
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

/** Cria a capacidade do complexo e, no anel externo, mantém o total CTG. */
function renderCapacity(capacity, ctgCapacity = capacity, activeComplex = null) {
  const theme = getChartTheme();
  const total = capacity.reduce((sum, item) => sum + item.value, 0);
  const ctgTotal = ctgCapacity.reduce((sum, item) => sum + item.value, 0);
  const hasComplexFilter = Boolean(activeComplex);
  const chartData = capacity.map((item) => ({
    name: item.name,
    value: item.value,
    itemStyle: { color: getPrefixColor(item.name) },
  }));
  const ctgChartData = ctgCapacity.map((item) => ({
    name: item.name,
    value: item.value,
    itemStyle: { color: getPrefixColor(item.name), opacity: 0.32 },
  }));
  const chart = window.echarts.init(document.querySelector("#capacity-chart"));
  chart.setOption({
    tooltip: {
      trigger: "item",
      formatter: (params) =>
        `${escapeHtml(params.seriesName)}<br>${escapeHtml(params.name)}: ${Number(params.value).toLocaleString("pt-BR")} MW (${params.percent}%)`,
      backgroundColor: theme.tooltip,
      borderColor: theme.tooltipBorder,
      textStyle: { color: theme.tooltipText },
    },
    graphic: [
      {
        type: "text",
        left: "42%",
        top: "43%",
        style: {
          text: total.toLocaleString("pt-BR"),
          fill: theme.label,
          font: "600 18px Barlow Condensed",
          textAlign: "center",
        },
      },
      {
        type: "text",
        left: "46%",
        top: "58%",
        style: {
          text: "MW",
          fill: theme.muted,
          font: "11px Barlow Condensed",
          textAlign: "center",
        },
      },
    ],
    series: [
      {
        name: activeComplex || "CTG Brasil",
        type: "pie",
        radius: hasComplexFilter ? ["43%", "64%"] : ["57%", "82%"],
        center: ["50%", "55%"],
        startAngle: 90,
        label: { show: false },
        data: chartData,
        itemStyle: { borderColor: theme.panel, borderWidth: 1 },
      },
      ...(hasComplexFilter
        ? [{
          name: "CTG Brasil",
          type: "pie",
          radius: ["70%", "86%"],
          center: ["50%", "55%"],
          startAngle: 90,
          label: { show: false },
          data: ctgChartData,
          itemStyle: { borderColor: theme.panel, borderWidth: 1 },
        }]
        : []),
    ],
  });
  charts.push(chart);
  document.querySelector("#capacity-legend").innerHTML = `${hasComplexFilter
    ? `<div class="capacity-context"><strong>${escapeHtml(activeComplex)}</strong><span>CTG Brasil: ${ctgTotal.toLocaleString("pt-BR", { maximumFractionDigits: 3 })} MW</span></div>`
    : ""}${capacity.map((item) => {
      const percentage =
        total > 0
          ? ((item.value / total) * 100).toFixed(1).replace(".", ",")
          : "0,0";
      const power = item.value.toLocaleString("pt-BR", {
        maximumFractionDigits: 3,
      });
      return `<div class="capacity-legend-row"><i style="background:${getPrefixColor(item.name)}"></i><strong>${escapeHtml(item.name)}</strong><span>${power} MW (${percentage}%)</span></div>`;
    })
    .join("")}`;

  const counts = document.querySelector("#capacity-counts");
  counts.style.setProperty("--capacity-groups", Math.max(capacity.length, 1));
  counts.innerHTML = capacity
    .map((item) => {
      const prefix = normalizePrefix(item.name);
      const icon =
        prefix === "UHE"
          ? "landmark"
          : prefix === "PCH"
            ? "warehouse"
            : "building-2";
      return `<div><i data-local-icon="${icon}"></i><strong>${item.quantity.toLocaleString("pt-BR")}</strong><span>${escapeHtml(prefix)}</span></div>`;
    })
    .join("");
}

/** Renderiza todos os componentes que dependem do payload executivo. */
function renderDashboard(data) {
  disposeCharts();
  renderHeader(data.meta);
  renderKpis(data.kpis);
  renderAvailabilityProjection(data.availabilityProjection);
  renderSummary(data.summary);
  renderFleet(data.plants);
  renderAvailabilityChart(data.availabilityHistory);
  renderOutageChart(data.outageHistory, data.activeComplex);
  renderCapacity(data.capacity, data.ctgCapacity, data.activeComplex);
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
        executiveData = await fetchExecutiveDashboard(complexName);
        renderDashboard(executiveData);
        await loadUhes();
        showToast("Painel e lista de UHEs atualizados.");
      } catch (error) {
        showToast(error.message);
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
  window.addEventListener("themechange", () => {
    if (executiveData) renderDashboard(executiveData);
    plantMap?.invalidateSize();
  });
  window.addEventListener(
    "resize",
    () => {
      charts.forEach((chart) => chart.resize());
      plantMap?.invalidateSize();
    },
    { passive: true },
  );
}

/** Ponto de entrada da visão executiva. */
async function init() {
  try {
    await initializeAuthenticatedPage();
    await waitForLibraries();
    executiveData = await fetchExecutiveDashboard();
    renderDashboard(executiveData);
    bindInteractions();
    await loadUhes();
  } catch (error) {
    console.error(error);
    showToast(error.message || "Não foi possível carregar o painel executivo.");
  }
}

init();
