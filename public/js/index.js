import { fetchExecutiveDashboard, fetchActiveUhes } from './api.js';
import { replaceLocalIcons } from './icons.js';

const charts = [];
let executiveData = null;
let uheData = { items: [], complexes: [] };
let toastTimer = null;
let plantMap = null;
let plantMarkerLayer = null;
let plantMarkers = new Map();
let plantLegendElement = null;

const PREFIX_COLORS = {
  UHE: '#63b932',
  PCH: '#168fd1'
};
const FALLBACK_PREFIX_COLORS = ['#f0a916', '#8b5cf6', '#ef5da8', '#2dd4bf', '#f97316', '#94a3b8'];

/** Escapa conteúdo recebido pela API antes de montar HTML dinâmico. */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#039;');
}

/** Exibe uma notificação curta sem interromper a navegação. */
function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2500);
}

/** Aguarda a biblioteca de gráficos carregada por CDN. */
async function waitForLibraries() {
  const timeoutAt = Date.now() + 8000;
  while ((!window.echarts || !window.L) && Date.now() < timeoutAt) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error('Não foi possível carregar o ECharts.');
  if (!window.L) throw new Error('Não foi possível carregar o Leaflet.');
}

/** Atualiza o cabeçalho e os filtros com os metadados retornados pela API. */
function renderHeader(meta) {
  document.querySelector('#executive-title').textContent = meta.title;
  document.querySelector('#executive-subtitle').textContent = meta.subtitle;
  document.querySelector('#start-date').firstChild.textContent = meta.referenceStart;
  document.querySelector('#end-date').firstChild.textContent = `${meta.referenceEnd} `;
  document.querySelector('#comparison').textContent = meta.comparison;
  const legacyComplexLabel = document.querySelector('#complex');
  if (legacyComplexLabel) legacyComplexLabel.textContent = meta.complex;
  document.querySelector('#executive-update').textContent = meta.lastUpdate;
}

/** Destrói gráficos anteriores antes de uma atualização completa da tela. */
function disposeCharts() {
  charts.splice(0).forEach((chart) => chart.dispose());
}

/** Centraliza as cores usadas pelo ECharts em cada modo de visualização. */
function getChartTheme() {
  const isLight = document.documentElement.dataset.theme === 'light';
  return {
    text: isLight ? '#36556e' : '#d5e0e8',
    label: isLight ? '#124680' : '#eef2f4',
    muted: isLight ? '#526b7e' : '#c8d4dd',
    axis: isLight ? '#9fb6c7' : '#385569',
    grid: isLight ? '#d9e4ec' : '#15354a',
    tooltip: isLight ? '#ffffff' : '#09243a',
    tooltipBorder: isLight ? '#9fc4dc' : '#2b5067',
    tooltipText: isLight ? '#18364f' : '#ffffff',
    panel: isLight ? '#ffffff' : '#082033',
    green: isLight ? '#6ebe44' : '#63b62f',
    blue: isLight ? '#005bac' : '#167fbd',
    target: isLight ? '#626366' : '#d1d9df',
    greenArea: isLight ? 'rgba(110,190,68,.18)' : 'rgba(100,190,47,.16)',
    blueArea: isLight ? 'rgba(0,91,172,.15)' : 'rgba(20,132,205,.18)'
  };
}

/** Cria os seis cartões principais e seus minigráficos ECharts. */
function renderKpis(kpis) {
  const theme = getChartTheme();
  const container = document.querySelector('#executive-kpis');
  container.innerHTML = kpis.map((kpi, index) => `
    <article class="executive-kpi ${kpi.featured ? 'featured' : ''}">
      <h3>${escapeHtml(kpi.label)}</h3>
      <strong>${escapeHtml(kpi.value)}</strong>
      <div class="kpi-caption">${kpi.note ? `<span>${escapeHtml(kpi.note)}</span>` : ''}${kpi.variation ? `<span class="variation">${escapeHtml(kpi.variation)}</span>` : ''}${kpi.suffix ? `<span>${escapeHtml(kpi.suffix)}</span>` : ''}</div>
      <div class="sparkline" id="sparkline-${index}"></div>
    </article>`).join('');

  kpis.forEach((kpi, index) => {
    const chart = window.echarts.init(document.querySelector(`#sparkline-${index}`));
    const isBar = kpi.sparkType === 'bar';
    chart.setOption({
      animation: false,
      grid: { left: 2, right: 2, top: 2, bottom: 0 },
      xAxis: { type: 'category', show: false, data: kpi.spark.map((_, itemIndex) => itemIndex) },
      yAxis: { type: 'value', show: false, scale: !isBar, min: isBar ? 0 : 'dataMin', max: isBar ? undefined : 'dataMax' },
      series: [{
        type: isBar ? 'bar' : 'line', data: kpi.spark, symbol: 'none', smooth: .28, barWidth: '58%',
        lineStyle: { width: 1.2, color: index === 2 ? theme.blue : theme.green },
        itemStyle: { color: index === 2 ? theme.blue : theme.green },
        areaStyle: isBar ? undefined : { color: index === 2 ? theme.blueArea : theme.greenArea }
      }]
    });
    charts.push(chart);
  });
}

/** Formata potência para o padrão brasileiro sem impor casas decimais desnecessárias. */
function formatPower(value) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
}

/** Normaliza o tipo cadastrado em PREFIXO para agrupamento e legenda. */
function normalizePrefix(prefix) {
  const value = String(prefix || '').trim();
  return value ? value.toUpperCase() : 'SEM PREFIXO';
}

/** Retorna uma cor estável para cada PREFIXO, incluindo tipos futuros. */
function getPrefixColor(prefix) {
  const normalized = normalizePrefix(prefix);
  if (PREFIX_COLORS[normalized]) return PREFIX_COLORS[normalized];
  const hash = [...normalized].reduce((total, character) => total + character.charCodeAt(0), 0);
  return FALLBACK_PREFIX_COLORS[hash % FALLBACK_PREFIX_COLORS.length];
}

/** Atualiza a legenda do mapa com uma esfera colorida para cada PREFIXO ativo. */
function renderMapLegend(plants) {
  const types = [...new Set(plants.map((plant) => normalizePrefix(plant.prefix)))].sort();
  plantLegendElement.innerHTML = `<strong>TIPO</strong>${types.map((type) => `
    <span class="uhe-map-legend-item"><i style="background:${getPrefixColor(type)}"></i><b>${escapeHtml(type)}</b></span>
  `).join('')}`;
}

/** Inicializa uma única instância Leaflet com a camada pública do OpenStreetMap. */
function ensurePlantMap() {
  if (plantMap) return plantMap;

  plantMap = window.L.map('plant-map', { zoomControl: true, minZoom: 3, maxZoom: 18 })
    .setView([-22.4, -50.6], 5);
  window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(plantMap);
  plantMarkerLayer = window.L.layerGroup().addTo(plantMap);
  const legendControl = window.L.control({ position: 'bottomright' });
  legendControl.onAdd = () => {
    plantLegendElement = window.L.DomUtil.create('div', 'uhe-map-legend');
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
    <span>${escapeHtml(plant.complexName || 'Complexo não informado')}</span>
    <dl>
      <dt>Sigla</dt><dd>${escapeHtml(plant.acronym || '—')}</dd>
      <dt>Tipo</dt><dd>${escapeHtml(normalizePrefix(plant.prefix))}</dd>
      <dt>Rio</dt><dd>${escapeHtml(plant.river || '—')}</dd>
      <dt>Potência</dt><dd>${formatPower(plant.installedPower)} MW</dd>
      <dt>UGs</dt><dd>${escapeHtml(plant.generatingUnits ?? '—')}</dd>
    </dl>
  </div>`;
}

/** Atualiza os marcadores e a lista lateral com as UHEs filtradas. */
function renderUheMap(plants) {
  const map = ensurePlantMap();
  const mapList = document.querySelector('#map-list');
  const loading = document.querySelector('#map-loading');
  plantMarkerLayer.clearLayers();
  plantMarkers = new Map();
  renderMapLegend(uheData.items);

  const bounds = window.L.latLngBounds();
  const locatedPlants = plants.filter((plant) => Number.isFinite(plant.latitude) && Number.isFinite(plant.longitude));

  locatedPlants.forEach((plant, index) => {
    const markerColor = getPrefixColor(plant.prefix);
    const icon = window.L.divIcon({
      className: 'uhe-marker-shell',
      html: `<span class="uhe-marker-pin" style="--marker-color:${markerColor}"><b>${index + 1}</b></span>`,
      iconSize: [28, 34],
      iconAnchor: [14, 31],
      popupAnchor: [0, -28]
    });
    const marker = window.L.marker([plant.latitude, plant.longitude], { icon, title: plant.name })
      .bindPopup(createPlantPopup(plant), { maxWidth: 240 })
      .addTo(plantMarkerLayer);
    plantMarkers.set(String(plant.id), marker);
    bounds.extend([plant.latitude, plant.longitude]);
  });

  mapList.innerHTML = plants.map((plant, index) => `<button class="map-plant-item" type="button" data-uhe-id="${escapeHtml(plant.id)}">
    <span class="rank-number" style="background:${getPrefixColor(plant.prefix)}">${index + 1}</span>
    <span><strong>${escapeHtml(plant.shortName || plant.name)}</strong><small>${escapeHtml(plant.complexName || 'Sem complexo')}</small></span>
  </button>`).join('') || '<p class="map-empty">Nenhuma UHE encontrada para este complexo.</p>';

  mapList.querySelectorAll('[data-uhe-id]').forEach((button) => button.addEventListener('click', () => {
    const marker = plantMarkers.get(button.dataset.uheId);
    if (!marker) return;
    map.flyTo(marker.getLatLng(), Math.max(map.getZoom(), 8), { duration: .6 });
    marker.openPopup();
  }));

  if (bounds.isValid()) {
    map.fitBounds(bounds, { padding: [28, 28], maxZoom: locatedPlants.length === 1 ? 9 : 7 });
  } else {
    map.setView([-22.4, -50.6], 5);
  }
  window.setTimeout(() => map.invalidateSize(), 0);
  loading.hidden = true;
}

/** Preenche o filtro com os valores distintos de POLO_NOME. */
function renderComplexFilter(complexes) {
  const select = document.querySelector('#complex-filter');
  const previousValue = select.value;
  select.innerHTML = `<option value="">Todos (${uheData.items.length})</option>${complexes.map((name) => {
    const count = uheData.items.filter((plant) => plant.complexName === name).length;
    return `<option value="${escapeHtml(name)}">${escapeHtml(name)} (${count})</option>`;
  }).join('')}`;
  select.value = complexes.includes(previousValue) ? previousValue : '';
}

/** Aplica o complexo selecionado sem realizar uma nova consulta ao banco. */
function applyComplexFilter() {
  const complexName = document.querySelector('#complex-filter').value;
  const filteredPlants = complexName
    ? uheData.items.filter((plant) => plant.complexName === complexName)
    : uheData.items;
  renderUheMap(filteredPlants);
}

/** Consulta a lista atual no banco e atualiza mapa e opções de complexo. */
async function loadUhes() {
  const loading = document.querySelector('#map-loading');
  loading.hidden = false;
  loading.textContent = 'Carregando usinas...';
  try {
    uheData = await fetchActiveUhes();
    renderComplexFilter(uheData.complexes);
    applyComplexFilter();
  } catch (error) {
    loading.hidden = false;
    loading.textContent = 'Não foi possível consultar as UHEs.';
    throw error;
  }
}

/** Monta o ranking de disponibilidade com barras normalizadas. */
function renderRanking(plants) {
  document.querySelector('#ranking-list').innerHTML = plants.map((plant) => {
    const width = Math.max(55, ((plant.availability - 92) / 8) * 100);
    return `<a class="ranking-row ${plant.type === 'PCH' ? 'pch' : ''}" href="/uhe.html?plant=${encodeURIComponent(plant.slug)}">
      <span class="rank-number ${plant.type === 'PCH' ? 'pch' : ''}">${plant.rank}</span><span class="ranking-name">${escapeHtml(plant.name)}</span>
      <span class="ranking-track"><i style="width:${width.toFixed(1)}%"></i></span><strong class="ranking-value">${plant.availability.toFixed(2).replace('.', ',')}%</strong>
    </a>`;
  }).join('');
}

/** Monta os quatro destaques qualitativos do período. */
function renderHighlights(items) {
  document.querySelector('#highlights-list').innerHTML = items.map((item) => `<div class="highlight-item">
    <span class="highlight-icon ${escapeHtml(item.tone)}"><i data-local-icon="${escapeHtml(item.icon)}"></i></span>
    <div class="highlight-copy"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.text)}</p></div>
  </div>`).join('');
}

/** Monta a tabela compacta de resumo do período. */
function renderSummary(items) {
  const rows = items.map((item) => `<div class="summary-row"><span>${escapeHtml(item.indicator)}</span><span class="value">${escapeHtml(item.value)}</span><span class="${escapeHtml(item.tone)}">${escapeHtml(item.variation)}</span></div>`).join('');
  document.querySelector('#summary-table').innerHTML = `<div class="summary-row header"><span>Indicador</span><span>Valor</span><span>vs. Ano Anterior</span></div>${rows}`;
}

/** Monta a tabela operacional; cada linha abre a visão detalhada da usina. */
function renderFleet(plants) {
  document.querySelector('#fleet-body').innerHTML = plants.map((plant) => `<tr>
    <td><a class="plant-cell" href="/uhe.html?plant=${encodeURIComponent(plant.slug)}"><span class="rank-number ${plant.type === 'PCH' ? 'pch' : ''}">${plant.rank}</span>${escapeHtml(plant.name)}</a></td>
    <td>${escapeHtml(plant.type)}</td><td>${escapeHtml(plant.power)}</td><td>${plant.availability.toFixed(2).replace('.', ',')}%</td>
    <td>${escapeHtml(plant.energy)}</td><td>${escapeHtml(plant.capacity)}</td><td>${plant.occurrences}</td><td>${plant.hours}</td>
    <td>${escapeHtml(plant.lost)}</td><td>${escapeHtml(plant.mtbf)}</td><td>${escapeHtml(plant.mttr)}</td><td>${escapeHtml(plant.modernization)}</td>
  </tr>`).join('');
}

/** Cria o histórico de disponibilidade global. */
function renderAvailabilityChart(data) {
  const theme = getChartTheme();
  const chart = window.echarts.init(document.querySelector('#global-availability-chart'));
  chart.setOption({
    color: [theme.green, theme.target],
    tooltip: { trigger: 'axis', backgroundColor: theme.tooltip, borderColor: theme.tooltipBorder, textStyle: { color: theme.tooltipText } },
    legend: { top: 4, left: 8, itemWidth: 22, itemHeight: 6, textStyle: { color: theme.text, fontFamily: 'Barlow Condensed', fontSize: 11 }, data: ['Disponibilidade', 'Meta'] },
    grid: { top: 58, left: 42, right: 12, bottom: 28 },
    xAxis: { type: 'category', boundaryGap: false, data: data.months, axisTick: { show: false }, axisLine: { lineStyle: { color: theme.axis } }, axisLabel: { color: theme.muted, fontSize: 10, interval: 1 } },
    yAxis: { type: 'value', min: 85, max: 100, interval: 5, axisLabel: { color: theme.text, formatter: '{value}%', fontSize: 10 }, splitLine: { lineStyle: { color: theme.grid } } },
    series: [
      { name: 'Disponibilidade', type: 'line', data: data.values, smooth: .18, symbol: 'circle', symbolSize: 6, lineStyle: { width: 2 }, itemStyle: { color: theme.green }, label: { show: true, position: 'top', distance: 5, color: theme.label, fontSize: 8, formatter: ({ value, dataIndex }) => dataIndex % 2 === 0 ? `${String(value).replace('.', ',')}%` : '' } },
      { name: 'Meta', type: 'line', data: data.target, symbol: 'none', lineStyle: { type: 'dashed', width: 1.2, color: theme.target } }
    ]
  });
  charts.push(chart);
}

/** Cria o histórico combinado de ocorrências e horas indisponíveis. */
function renderOutageChart(data) {
  const theme = getChartTheme();
  const chart = window.echarts.init(document.querySelector('#outage-history-chart'));
  chart.setOption({
    color: [theme.green, theme.blue],
    tooltip: { trigger: 'axis', backgroundColor: theme.tooltip, borderColor: theme.tooltipBorder, textStyle: { color: theme.tooltipText } },
    legend: { top: 4, left: 8, itemWidth: 22, itemHeight: 7, textStyle: { color: theme.text, fontFamily: 'Barlow Condensed', fontSize: 11 }, data: ['Nº de Ocorrências', 'Horas de Indisponibilidade (h)'] },
    grid: { top: 56, left: 39, right: 40, bottom: 28 },
    xAxis: { type: 'category', data: data.months, axisTick: { show: false }, axisLine: { lineStyle: { color: theme.axis } }, axisLabel: { color: theme.muted, fontSize: 10, interval: 1 } },
    yAxis: [
      { type: 'value', min: 0, max: 200, interval: 50, axisLabel: { color: theme.text, fontSize: 9 }, splitLine: { lineStyle: { color: theme.grid } } },
      { type: 'value', min: 0, max: 8000, interval: 2000, axisLabel: { color: theme.text, fontSize: 9 }, splitLine: { show: false } }
    ],
    series: [
      { name: 'Nº de Ocorrências', type: 'bar', data: data.occurrences, barWidth: 15, itemStyle: { color: theme.green }, label: { show: true, position: 'top', color: theme.label, fontSize: 8 } },
      { name: 'Horas de Indisponibilidade (h)', type: 'line', yAxisIndex: 1, data: data.hours, symbol: 'circle', symbolSize: 4, lineStyle: { width: 2, color: theme.blue }, itemStyle: { color: theme.blue } }
    ]
  });
  charts.push(chart);
}

/** Cria a rosca de capacidade e sua legenda numérica. */
function renderCapacity(capacity) {
  const theme = getChartTheme();
  const total = capacity.reduce((sum, item) => sum + item.value, 0);
  const chartData = capacity.map((item) => ({
    name: item.name,
    value: item.value,
    itemStyle: { color: getPrefixColor(item.name) }
  }));
  const chart = window.echarts.init(document.querySelector('#capacity-chart'));
  chart.setOption({
    tooltip: { trigger: 'item', formatter: '{b}: {c} MW ({d}%)', backgroundColor: theme.tooltip, borderColor: theme.tooltipBorder, textStyle: { color: theme.tooltipText } },
    graphic: [
      { type: 'text', left: '42%', top: '43%', style: { text: total.toLocaleString('pt-BR'), fill: theme.label, font: '600 18px Barlow Condensed', textAlign: 'center' } },
      { type: 'text', left: '46%', top: '58%', style: { text: 'MW', fill: theme.muted, font: '11px Barlow Condensed', textAlign: 'center' } }
    ],
    series: [{ type: 'pie', radius: ['57%', '82%'], center: ['50%', '55%'], startAngle: 90, label: { show: false }, data: chartData, itemStyle: { borderColor: theme.panel, borderWidth: 1 } }]
  });
  charts.push(chart);
  document.querySelector('#capacity-legend').innerHTML = capacity.map((item) => {
    const percentage = total > 0 ? ((item.value / total) * 100).toFixed(1).replace('.', ',') : '0,0';
    const power = item.value.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
    return `<div class="capacity-legend-row"><i style="background:${getPrefixColor(item.name)}"></i><strong>${escapeHtml(item.name)}</strong><span>${power} MW (${percentage}%)</span></div>`;
  }).join('');

  const counts = document.querySelector('#capacity-counts');
  counts.style.setProperty('--capacity-groups', Math.max(capacity.length, 1));
  counts.innerHTML = capacity.map((item) => {
    const prefix = normalizePrefix(item.name);
    const icon = prefix === 'UHE' ? 'landmark' : prefix === 'PCH' ? 'warehouse' : 'building-2';
    return `<div><i data-local-icon="${icon}"></i><strong>${item.quantity.toLocaleString('pt-BR')}</strong><span>${escapeHtml(prefix)}</span></div>`;
  }).join('');
}

/** Renderiza todos os componentes que dependem do payload executivo. */
function renderDashboard(data) {
  disposeCharts();
  renderHeader(data.meta);
  renderKpis(data.kpis);
  renderRanking(data.plants);
  renderHighlights(data.highlights);
  renderSummary(data.summary);
  renderFleet(data.plants);
  renderAvailabilityChart(data.availabilityHistory);
  renderOutageChart(data.outageHistory);
  renderCapacity(data.capacity);
  replaceLocalIcons();
}

/** Registra navegação responsiva, atualização e controles de filtro. */
function bindInteractions() {
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelectorAll('.nav-item').forEach((link) => link.addEventListener('click', () => document.querySelector('#sidebar').classList.remove('open')));
  document.querySelector('#executive-refresh').addEventListener('click', async () => {
    const button = document.querySelector('#executive-refresh');
    button.style.animation = 'spin .7s linear infinite';
    try {
      executiveData = await fetchExecutiveDashboard();
      renderDashboard(executiveData);
      await loadUhes();
      showToast('Painel e lista de UHEs atualizados.');
    }
    catch (error) { showToast(error.message); }
    finally { button.style.animation = ''; }
  });
  document.querySelector('#clear-filters')?.addEventListener('click', () => {
    renderHeader(executiveData.meta);
    showToast('Filtros restaurados para o período padrão.');
  });
  document.querySelectorAll('.executive-filters button').forEach((button) => button.addEventListener('click', () => showToast('Filtro demonstrativo — dados fictícios do período selecionado.')));
  document.querySelector('#complex-filter').addEventListener('change', applyComplexFilter);
  window.addEventListener('themechange', () => {
    if (executiveData) renderDashboard(executiveData);
    plantMap?.invalidateSize();
  });
  window.addEventListener('resize', () => {
    charts.forEach((chart) => chart.resize());
    plantMap?.invalidateSize();
  }, { passive: true });
}

/** Ponto de entrada da visão executiva. */
async function init() {
  try {
    await waitForLibraries();
    executiveData = await fetchExecutiveDashboard();
    renderDashboard(executiveData);
    bindInteractions();
    await loadUhes();
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o painel executivo.');
  }
}

init();
