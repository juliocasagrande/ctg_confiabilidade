import { fetchExecutiveDashboard } from './api.js';

const charts = [];
let executiveData = null;
let toastTimer = null;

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

/** Aguarda as bibliotecas globais carregadas por CDN. */
async function waitForLibraries() {
  const timeoutAt = Date.now() + 8000;
  while ((!window.echarts || !window.lucide) && Date.now() < timeoutAt) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error('Não foi possível carregar o ECharts.');
}

/** Atualiza o cabeçalho e os filtros com os metadados retornados pela API. */
function renderHeader(meta) {
  document.querySelector('#executive-title').textContent = meta.title;
  document.querySelector('#executive-subtitle').textContent = meta.subtitle;
  document.querySelector('#start-date').firstChild.textContent = meta.referenceStart;
  document.querySelector('#end-date').firstChild.textContent = `${meta.referenceEnd} `;
  document.querySelector('#comparison').textContent = meta.comparison;
  document.querySelector('#complex').textContent = meta.complex;
  document.querySelector('#executive-update').textContent = meta.lastUpdate;
}

/** Destrói gráficos anteriores antes de uma atualização completa da tela. */
function disposeCharts() {
  charts.splice(0).forEach((chart) => chart.dispose());
}

/** Cria os seis cartões principais e seus minigráficos ECharts. */
function renderKpis(kpis) {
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
        lineStyle: { width: 1.2, color: index === 2 ? '#168ed6' : '#68c72f' },
        itemStyle: { color: index === 2 ? '#168ed6' : '#63b72f' },
        areaStyle: isBar ? undefined : { color: index === 2 ? 'rgba(20,132,205,.18)' : 'rgba(100,190,47,.16)' }
      }]
    });
    charts.push(chart);
  });
}

/** Converte as posições percentuais das usinas em marcadores no SVG do mapa. */
function markerSvg(plant) {
  const x = (plant.marker[0] / 100) * 350;
  const y = (plant.marker[1] / 100) * 286;
  return `<a href="/index.html?plant=${encodeURIComponent(plant.slug)}" aria-label="Abrir ${escapeHtml(plant.name)}">
    <g class="map-marker ${plant.type === 'PCH' ? 'pch' : ''}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})">
      <path d="M0,-10 C-6,-10 -9,-5 -9,0 C-9,6 0,14 0,14 C0,14 9,6 9,0 C9,-5 6,-10 0,-10Z"></path><circle cx="0" cy="0" r="3"></circle>
      <title>${escapeHtml(plant.name)}</title>
    </g></a>`;
}

/** Monta o mapa vetorial, a legenda e a lista numerada de usinas. */
function renderMap(plants) {
  document.querySelector('#plant-map').innerHTML = `<svg viewBox="0 0 350 286" role="img" aria-label="Mapa das regiões Centro-Oeste, Sudeste e Sul">
    <path class="map-region" d="M0 22 L99 18 121 0 203 2 201 54 178 73 125 67 92 99 29 95 0 75Z"/>
    <path class="map-region" d="M0 76 L29 95 92 99 117 139 86 174 22 175 0 149Z"/>
    <path class="map-region" d="M92 99 L125 67 178 73 205 108 197 145 160 165 117 139Z"/>
    <path class="map-region" d="M178 73 L201 54 267 48 350 77 337 125 287 139 242 128 205 108Z"/>
    <path class="map-region" d="M117 139 L160 165 197 145 242 128 255 169 211 193 141 188 86 174Z"/>
    <path class="map-region" d="M86 174 L141 188 152 221 117 244 55 225 22 175Z"/>
    <path class="map-region" d="M55 225 L117 244 111 286 42 276 13 246Z"/>
    <path class="map-border" d="M267 48 L297 12 M337 125 L350 143 M255 169 L288 187 M211 193 L224 224"/>
    <path class="map-water" d="M128 60 C143 91 128 112 151 130 C166 143 154 164 177 184 C188 194 181 218 194 237"/>
    <text class="map-state-label" x="126" y="27">GO</text><text class="map-state-label" x="28" y="112">MS</text>
    <text class="map-state-label" x="245" y="91">MG</text><text class="map-state-label" x="146" y="130">SP</text>
    <text class="map-state-label" x="92" y="213">PR</text><text class="map-state-label" x="117" y="265">SC</text>
    ${plants.map(markerSvg).join('')}
  </svg><div class="map-legend"><span><i></i>UHE</span><span><i></i>PCH</span></div>`;

  document.querySelector('#map-list').innerHTML = plants.map((plant) => `<a href="/index.html?plant=${encodeURIComponent(plant.slug)}"><span class="rank-number ${plant.type === 'PCH' ? 'pch' : ''}">${plant.rank}</span><span>${escapeHtml(plant.name)}</span></a>`).join('');
}

/** Monta o ranking de disponibilidade com barras normalizadas. */
function renderRanking(plants) {
  document.querySelector('#ranking-list').innerHTML = plants.map((plant) => {
    const width = Math.max(55, ((plant.availability - 92) / 8) * 100);
    return `<a class="ranking-row ${plant.type === 'PCH' ? 'pch' : ''}" href="/index.html?plant=${encodeURIComponent(plant.slug)}">
      <span class="rank-number ${plant.type === 'PCH' ? 'pch' : ''}">${plant.rank}</span><span class="ranking-name">${escapeHtml(plant.name)}</span>
      <span class="ranking-track"><i style="width:${width.toFixed(1)}%"></i></span><strong class="ranking-value">${plant.availability.toFixed(2).replace('.', ',')}%</strong>
    </a>`;
  }).join('');
}

/** Monta os quatro destaques qualitativos do período. */
function renderHighlights(items) {
  document.querySelector('#highlights-list').innerHTML = items.map((item) => `<div class="highlight-item">
    <span class="highlight-icon ${escapeHtml(item.tone)}"><i data-lucide="${escapeHtml(item.icon)}"></i></span>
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
    <td><a class="plant-cell" href="/index.html?plant=${encodeURIComponent(plant.slug)}"><span class="rank-number ${plant.type === 'PCH' ? 'pch' : ''}">${plant.rank}</span>${escapeHtml(plant.name)}</a></td>
    <td>${escapeHtml(plant.type)}</td><td>${escapeHtml(plant.power)}</td><td>${plant.availability.toFixed(2).replace('.', ',')}%</td>
    <td>${escapeHtml(plant.energy)}</td><td>${escapeHtml(plant.capacity)}</td><td>${plant.occurrences}</td><td>${plant.hours}</td>
    <td>${escapeHtml(plant.lost)}</td><td>${escapeHtml(plant.mtbf)}</td><td>${escapeHtml(plant.mttr)}</td><td>${escapeHtml(plant.modernization)}</td>
  </tr>`).join('');
}

/** Cria o histórico de disponibilidade global. */
function renderAvailabilityChart(data) {
  const chart = window.echarts.init(document.querySelector('#global-availability-chart'));
  chart.setOption({
    color: ['#63b62f', '#c9d6df'],
    tooltip: { trigger: 'axis', backgroundColor: '#09243a', borderColor: '#2b5067', textStyle: { color: '#fff' } },
    legend: { top: 4, left: 8, itemWidth: 22, itemHeight: 6, textStyle: { color: '#d5e0e8', fontFamily: 'Barlow Condensed', fontSize: 11 }, data: ['Disponibilidade', 'Meta'] },
    grid: { top: 58, left: 42, right: 12, bottom: 28 },
    xAxis: { type: 'category', boundaryGap: false, data: data.months, axisTick: { show: false }, axisLine: { lineStyle: { color: '#385569' } }, axisLabel: { color: '#c8d4dd', fontSize: 10, interval: 1 } },
    yAxis: { type: 'value', min: 85, max: 100, interval: 5, axisLabel: { color: '#d5dfe6', formatter: '{value}%', fontSize: 10 }, splitLine: { lineStyle: { color: '#15354a' } } },
    series: [
      { name: 'Disponibilidade', type: 'line', data: data.values, smooth: .18, symbol: 'circle', symbolSize: 6, lineStyle: { width: 2 }, itemStyle: { color: '#65b832' }, label: { show: true, position: 'top', distance: 5, color: '#eef2f4', fontSize: 8, formatter: ({ value, dataIndex }) => dataIndex % 2 === 0 ? `${String(value).replace('.', ',')}%` : '' } },
      { name: 'Meta', type: 'line', data: data.target, symbol: 'none', lineStyle: { type: 'dashed', width: 1.2, color: '#d1d9df' } }
    ]
  });
  charts.push(chart);
}

/** Cria o histórico combinado de ocorrências e horas indisponíveis. */
function renderOutageChart(data) {
  const chart = window.echarts.init(document.querySelector('#outage-history-chart'));
  chart.setOption({
    color: ['#5aae2c', '#167fbd'],
    tooltip: { trigger: 'axis', backgroundColor: '#09243a', borderColor: '#2b5067', textStyle: { color: '#fff' } },
    legend: { top: 4, left: 8, itemWidth: 22, itemHeight: 7, textStyle: { color: '#d5e0e8', fontFamily: 'Barlow Condensed', fontSize: 11 }, data: ['Nº de Ocorrências', 'Horas de Indisponibilidade (h)'] },
    grid: { top: 56, left: 39, right: 40, bottom: 28 },
    xAxis: { type: 'category', data: data.months, axisTick: { show: false }, axisLine: { lineStyle: { color: '#385569' } }, axisLabel: { color: '#c8d4dd', fontSize: 10, interval: 1 } },
    yAxis: [
      { type: 'value', min: 0, max: 200, interval: 50, axisLabel: { color: '#d4dee5', fontSize: 9 }, splitLine: { lineStyle: { color: '#15354a' } } },
      { type: 'value', min: 0, max: 8000, interval: 2000, axisLabel: { color: '#d4dee5', fontSize: 9 }, splitLine: { show: false } }
    ],
    series: [
      { name: 'Nº de Ocorrências', type: 'bar', data: data.occurrences, barWidth: 15, itemStyle: { color: '#56a72b' }, label: { show: true, position: 'top', color: '#e7edf1', fontSize: 8 } },
      { name: 'Horas de Indisponibilidade (h)', type: 'line', yAxisIndex: 1, data: data.hours, symbol: 'circle', symbolSize: 4, lineStyle: { width: 2, color: '#167fbd' }, itemStyle: { color: '#167fbd' } }
    ]
  });
  charts.push(chart);
}

/** Cria a rosca de capacidade e sua legenda numérica. */
function renderCapacity(capacity) {
  const total = capacity.reduce((sum, item) => sum + item.value, 0);
  const chart = window.echarts.init(document.querySelector('#capacity-chart'));
  chart.setOption({
    color: ['#59a92c', '#147eb9'],
    tooltip: { trigger: 'item', formatter: '{b}: {c} MW ({d}%)', backgroundColor: '#09243a', borderColor: '#2b5067', textStyle: { color: '#fff' } },
    graphic: [
      { type: 'text', left: '42%', top: '43%', style: { text: total.toLocaleString('pt-BR'), fill: '#eef2f4', font: '600 18px Barlow Condensed', textAlign: 'center' } },
      { type: 'text', left: '46%', top: '58%', style: { text: 'MW', fill: '#c6d2da', font: '11px Barlow Condensed', textAlign: 'center' } }
    ],
    series: [{ type: 'pie', radius: ['57%', '82%'], center: ['50%', '55%'], startAngle: 90, label: { show: false }, data: capacity, itemStyle: { borderColor: '#082033', borderWidth: 1 } }]
  });
  charts.push(chart);
  document.querySelector('#capacity-legend').innerHTML = capacity.map((item) => {
    const percentage = ((item.value / total) * 100).toFixed(1).replace('.', ',');
    return `<div class="capacity-legend-row"><i></i><strong>${escapeHtml(item.name)}</strong><span>${item.value.toLocaleString('pt-BR')} MW (${percentage}%)</span></div>`;
  }).join('');
}

/** Renderiza todos os componentes que dependem do payload executivo. */
function renderDashboard(data) {
  disposeCharts();
  renderHeader(data.meta);
  renderKpis(data.kpis);
  renderMap(data.plants);
  renderRanking(data.plants);
  renderHighlights(data.highlights);
  renderSummary(data.summary);
  renderFleet(data.plants);
  renderAvailabilityChart(data.availabilityHistory);
  renderOutageChart(data.outageHistory);
  renderCapacity(data.capacity);
  window.lucide?.createIcons({ attrs: { 'stroke-width': 1.7 } });
}

/** Registra navegação responsiva, atualização e controles de filtro. */
function bindInteractions() {
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelectorAll('.nav-item').forEach((link) => link.addEventListener('click', () => document.querySelector('#sidebar').classList.remove('open')));
  document.querySelector('#executive-refresh').addEventListener('click', async () => {
    const button = document.querySelector('#executive-refresh');
    button.style.animation = 'spin .7s linear infinite';
    try { executiveData = await fetchExecutiveDashboard(); renderDashboard(executiveData); showToast('Painel atualizado.'); }
    catch (error) { showToast(error.message); }
    finally { button.style.animation = ''; }
  });
  document.querySelector('#clear-filters').addEventListener('click', () => {
    renderHeader(executiveData.meta);
    showToast('Filtros restaurados para o período padrão.');
  });
  document.querySelectorAll('.executive-filters button').forEach((button) => button.addEventListener('click', () => showToast('Filtro demonstrativo — dados fictícios do período selecionado.')));
  window.addEventListener('resize', () => charts.forEach((chart) => chart.resize()), { passive: true });
}

/** Ponto de entrada da visão executiva. */
async function init() {
  try {
    await waitForLibraries();
    executiveData = await fetchExecutiveDashboard();
    renderDashboard(executiveData);
    bindInteractions();
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o painel executivo.');
  }
}

init();
