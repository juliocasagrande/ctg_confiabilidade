import { startAutoRefresh } from './auto-refresh.mjs';
import { fetchUgDashboard } from './api.js';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { createToast } from './ui-feedback.mjs?v=20261204-9';
import { tooltipChrome, buildAxisTooltipFormatter, buildItemTooltipFormatter } from './chart-tooltip.mjs?v=20261203-1';

let ugData = null;
let charts = [];
const showToast = createToast('#ug-toast', 2600);
let ugFilterPlants = [];
let dashboardRequest = 0;

/** Escapa conteúdo antes de inseri-lo em HTML dinâmico. */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** Aguarda o bundle local do ECharts ficar disponível. */
async function waitForEcharts() {
  const deadline = Date.now() + 8000;
  while (!window.echarts && Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error('Não foi possível carregar o ECharts.');
}

/** Obtém as cores dos gráficos para o tema ativo. */
function getChartPalette() {
  const light = document.documentElement.dataset.theme === 'light';
  return {
    text: light ? '#36556e' : '#d9e2e8',
    muted: light ? '#626f79' : '#aeb9c1',
    grid: light ? '#d7e2e9' : '#263b49',
    axis: light ? '#9cafbc' : '#465866',
    panel: light ? '#ffffff' : '#111f2b',
    tooltip: light ? '#ffffff' : '#102434',
    tooltipText: light ? '#18364f' : '#ffffff',
    blue: light ? '#005bac' : '#238bf2',
    blueDeep: light ? '#1e74bb' : '#1f6fc2',
    green: light ? '#4e9b31' : '#6fc45a',
    yellow: light ? '#c88a00' : '#f6bb21',
    orange: light ? '#d56e16' : '#f58b35',
    red: light ? '#d23825' : '#ef543f',
    purple: '#7568c8'
  };
}

/** Exibe uma mensagem não bloqueante no canto da tela. */
/** Libera instâncias antes de redesenhar ou trocar o tema. */
function disposeCharts() {
  charts.splice(0).forEach((chart) => chart.dispose());
}

/** Registra e configura uma nova instância ECharts. */
function createChart(selector, option) {
  const chart = window.echarts.init(document.querySelector(selector));
  chart.setOption(option);
  charts.push(chart);
  return chart;
}

/** Normaliza nomes para comparar cadastros reais com os dados demonstrativos. */
function normalizeFilterText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
}

/** Retorna um atributo da opção atualmente selecionada. */
function getSelectedOptionData(selector, attribute) {
  return document.querySelector(selector).selectedOptions[0]?.dataset[attribute] || '';
}

/** Preenche o dropdown de UGs apenas com as unidades da UHE selecionada. */
function renderUnitFilter(selectedPlantId = '') {
  const unitSelect = document.querySelector('#ug-unit-filter');
  const selectedPlant = ugFilterPlants.find((plant) => String(plant.id) === String(selectedPlantId));
  const units = selectedPlant
    ? selectedPlant.units.map((unit) => ({ ...unit, plantId: selectedPlant.id, plantName: selectedPlant.shortName, optionLabel: unit.label }))
    : ugFilterPlants.flatMap((plant) => plant.units.map((unit) => ({ ...unit, plantId: plant.id, plantName: plant.shortName, optionLabel: `${plant.shortName} — ${unit.label}` })));

  unitSelect.innerHTML = `<option value="">Todos</option>${units.map((unit) => `
    <option value="${escapeHtml(`${unit.plantId}:${unit.id}`)}" data-unit-name="${escapeHtml(unit.name)}" data-plant-id="${escapeHtml(unit.plantId)}">${escapeHtml(unit.optionLabel)}</option>`).join('')}`;
  unitSelect.disabled = units.length === 0;
}

/** Monta os filtros de UHE e UG com o catálogo proveniente do banco. */
function renderFilters(filters) {
  ugFilterPlants = Array.isArray(filters.plants) ? filters.plants : [];
  const plantSelect = document.querySelector('#ug-plant-filter');
  plantSelect.innerHTML = `<option value="">Todos</option>${ugFilterPlants.map((plant) => `
    <option value="${escapeHtml(plant.id)}" data-plant-name="${escapeHtml(plant.shortName)}">${escapeHtml(plant.label)}</option>`).join('')}`;
  document.querySelector('#ug-system-filter').innerHTML = `<option value="">Todos</option>${filters.systems.map((system) => `<option value="${escapeHtml(system)}">${escapeHtml(system)}</option>`).join('')}`;
  if (Array.isArray(filters.periods) && filters.periods.length) {
    document.querySelector('#ug-period-filter').innerHTML = filters.periods.map((period) => `
      <option value="${escapeHtml(period.value)}">${escapeHtml(period.label)}</option>`).join('');
    document.querySelector('#ug-period-filter').value = filters.activePeriod || filters.periods[0].value;
  }

  const requestedPlant = new URLSearchParams(window.location.search).get('plant');
  if (requestedPlant) {
    const normalized = normalizeFilterText(requestedPlant.replace(/^(UHE|PCH)\s+/i, ''));
    const match = ugFilterPlants.find((plant) =>
      String(plant.id) === requestedPlant
      || [plant.shortName, plant.name, plant.acronym, plant.label].some((value) => normalizeFilterText(value) === normalized)
    );
    if (match) plantSelect.value = String(match.id);
  }
  renderUnitFilter(plantSelect.value);
}

/** Renderiza os seis indicadores e os contêineres de suas tendências. */
function renderKpis(items) {
  document.querySelector('#ug-kpis').innerHTML = items.map((item, index) => `
    <article class="ug-kpi">
      <h2>${escapeHtml(item.label)}</h2>
      <strong>${escapeHtml(item.value)}</strong>
      <p class="${item.direction === 'down' ? 'down' : 'up'}">${escapeHtml(item.variation)}</p>
      <div class="ug-kpi-chart" id="ug-kpi-chart-${index}"></div>
    </article>`).join('');
}

/** Desenha os minigráficos azuis dos indicadores superiores. */
function renderKpiCharts(items, palette) {
  items.forEach((item, index) => createChart(`#ug-kpi-chart-${index}`, {
    animation: false,
    grid: { left: 0, right: 0, top: 3, bottom: 0 },
    xAxis: { type: 'category', show: false, data: item.spark.map((_, itemIndex) => itemIndex) },
    yAxis: { type: 'value', show: false, scale: true },
    series: [{ type: 'line', data: item.spark, symbol: 'none', smooth: 0.12, lineStyle: { width: 1.1, color: palette.blue }, areaStyle: { color: lightArea(palette.blue) } }]
  }));
}

/** Converte uma cor hexadecimal numa área translúcida. */
function lightArea(hexColor) {
  const value = hexColor.replace('#', '');
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${red},${green},${blue},.08)`;
}

/** Filtra e monta a tabela de Health Index. */
function renderHealthIndex(items) {
  const plant = getSelectedOptionData('#ug-plant-filter', 'plantName');
  const unit = getSelectedOptionData('#ug-unit-filter', 'unitName');
  const filtered = items.filter((item) =>
    (!plant || normalizeFilterText(item.plant) === normalizeFilterText(plant))
    && (!unit || normalizeFilterText(item.unit) === normalizeFilterText(unit))
  );
  document.querySelector('#ug-health-body').innerHTML = filtered.length ? filtered.map((item) => `
    <tr><td>${escapeHtml(item.plant)} - ${escapeHtml(item.unit)}</td><td>${escapeHtml(item.value)}</td>
    <td class="ug-status-${item.status === 'Bom' ? 'good' : item.status === 'Crítico' ? 'critical' : 'attention'}">${escapeHtml(item.status)}</td>
    <td><span class="ug-health-trend ug-trend-${escapeHtml(item.trendType)}">${escapeHtml(item.trend)}</span></td></tr>`).join('') : '<tr><td class="ug-empty" colspan="4">Nenhum ativo corresponde aos filtros.</td></tr>';
}

/** Monta o ranking e dimensiona a barra de impacto relativo. */
function renderCriticalSystems(items) {
  const system = document.querySelector('#ug-system-filter').value;
  const filtered = items.filter((item) => !system || item.system === system);
  const maximum = Math.max(...items.map((item) => Number(item.impact) || 0), 1);
  document.querySelector('#ug-critical-body').innerHTML = filtered.length ? filtered.map((item) => {
    const impactNum = item.impact == null ? null : Number(item.impact);
    const barWidth = Number.isFinite(impactNum) ? Math.min(100, Math.max((impactNum / maximum) * 100, 5)) : 0;
    const impactLabel = Number.isFinite(impactNum) ? impactNum.toLocaleString('pt-BR') : '—';
    return `
    <tr><td>${items.indexOf(item) + 1}</td><td>${escapeHtml(item.system)}</td><td>${escapeHtml(item.failureRate)}</td><td>${escapeHtml(item.hours || '-')}</td>
    <td><span class="ug-impact-cell"><i class="ug-impact-bar" style="width:${barWidth}%"></i><span>${impactLabel}</span></span></td></tr>`;
  }).join('') : '<tr><td class="ug-empty" colspan="5">Nenhum sistema corresponde ao filtro.</td></tr>';
}

/** Monta totalizadores exibidos ao lado dos gráficos. */
function renderTotals() {
  const totals = ugData.failureTotals;
  document.querySelector('#ug-failure-totals').innerHTML = [
    [totals.failures, 'Total de falhas'], [totals.stoppedHours, 'Horas de parada'], [totals.lostEnergy, 'MWh perdidos']
  ].map(([value, label]) => `<div class="ug-failure-total"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div>`).join('');

  const maintenance = ugData.maintenance;
  document.querySelector('#ug-maintenance-totals').innerHTML = [
    [maintenance.planned, 'Ordens Planejadas'], [maintenance.completed, 'Ordens Concluídas'], [maintenance.backlog, 'Backlog (h)']
  ].map(([value, label]) => `<div class="ug-maintenance-total"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`).join('');
}

/** Renderiza a matriz de falhas por período e seus totais. */
function renderFailurePeriods(items) {
  document.querySelector('#ug-period-body').innerHTML = items.length ? items.map((item) => {
    const level = Math.min(4, Math.max(0, Number.parseInt(item.level, 10) || 0));
    const failCount = Number.isFinite(Number(item.failures)) ? Number(item.failures) : 0;
    const hourVal = Number.isFinite(Number(item.hours)) ? Number(item.hours).toLocaleString('pt-BR') : '0';
    return `<tr><td>${escapeHtml(item.month)}</td><td class="heat level-${level}">${failCount}</td><td class="heat level-${level}">${hourVal}</td><td class="heat level-${level}">${escapeHtml(item.rate)}</td></tr>`;
  }).join('')
    : '<tr><td class="ug-empty" colspan="4">Nenhuma falha contabilizada no período.</td></tr>';
  const failures = items.reduce((sum, item) => sum + (Number(item.failures) || 0), 0);
  const hours = items.reduce((sum, item) => sum + (Number(item.hours) || 0), 0);
  document.querySelector('#ug-period-foot').innerHTML = `<tr><td>Total</td><td>${failures}</td><td>${hours.toLocaleString('pt-BR')}</td><td>—</td></tr>`;
}

/** Filtra e renderiza a tabela de eventos recentes. */
function renderEvents(items) {
  const plant = getSelectedOptionData('#ug-plant-filter', 'plantName');
  const unit = getSelectedOptionData('#ug-unit-filter', 'unitName');
  const system = document.querySelector('#ug-system-filter').value;
  const filtered = items.filter((item) =>
    (!plant || normalizeFilterText(item.plant) === normalizeFilterText(plant))
    && (!unit || normalizeFilterText(item.unit) === normalizeFilterText(unit))
    && (!system || item.system === system)
  );
  document.querySelector('#ug-events-body').innerHTML = filtered.length ? filtered.map((item) => `
    <tr><td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.plant)}</td><td>${escapeHtml(item.unit)}</td><td>${escapeHtml(item.system)}</td><td>${escapeHtml(item.description)}</td><td>${escapeHtml(item.duration)}</td><td>${escapeHtml(item.impact)}</td></tr>`).join('') : '<tr><td class="ug-empty" colspan="7">Nenhum evento corresponde aos filtros.</td></tr>';
}

/** Atualiza as tabelas que respondem aos filtros da barra superior. */
function renderFilteredContent() {
  renderHealthIndex(ugData.healthIndex);
  renderCriticalSystems(ugData.criticalSystems);
  renderEvents(ugData.recentEvents);
}

/** Desenha o histórico combinado de MTBF, MTTR e taxa de falha. */
function renderReliabilityChart(data, palette) {
  createChart('#ug-reliability-chart', {
    animationDuration: 500,
    color: [palette.blue, palette.yellow, palette.red],
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', confine: true }),
      formatter: buildAxisTooltipFormatter({
        formatValue: (v, pt) => (pt.seriesName === 'Taxa de Falha'
          ? `${Number(v).toFixed(3).replace('.', ',')}`
          : `${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h`)
      })
    },
    legend: { top: 6, left: 34, itemWidth: 18, itemHeight: 5, itemGap: 25, textStyle: { color: palette.text, fontSize: 10 }, data: ['MTBF (h)', 'MTTR (h)', 'Taxa de Falha'] },
    grid: { top: 61, right: 42, bottom: 30, left: 50 },
    xAxis: { type: 'category', boundaryGap: false, data: data.months, axisTick: { show: false }, axisLine: { lineStyle: { color: palette.axis } }, axisLabel: { color: palette.text, fontSize: 10, interval: 1 } },
    yAxis: [
      { type: 'value', min: 0, max: 25000, interval: 5000, axisLabel: { color: palette.text, fontSize: 10 }, splitLine: { lineStyle: { color: palette.grid } } },
      { type: 'value', min: 0, max: 1, interval: .25, axisLabel: { color: palette.text, fontSize: 10, formatter: (value) => value.toFixed(2).replace('.', ',') }, splitLine: { show: false } },
      { type: 'value', min: 0, max: 120, show: false }
    ],
    series: [
      { name: 'MTBF (h)', type: 'line', data: data.mtbf, symbol: 'none', lineStyle: { width: 1.8 } },
      { name: 'MTTR (h)', type: 'line', yAxisIndex: 2, data: data.mttr, symbol: 'none', lineStyle: { width: 2 } },
      { name: 'Taxa de Falha', type: 'line', yAxisIndex: 1, data: data.failureRate, symbol: 'none', lineStyle: { width: 2 } }
    ]
  });
}

/** Desenha a distribuição percentual das causas de falha. */
function renderCausesChart(items, palette) {
  createChart('#ug-causes-chart', {
    color: [palette.blueDeep, palette.blue, palette.red, '#4c78a8', palette.yellow, palette.purple],
    tooltip: {
      ...tooltipChrome({ trigger: 'item', confine: true }),
      formatter: buildItemTooltipFormatter({
        valueLabel: 'Participação',
        formatValue: (pt) => `${Number(pt.value).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`
      })
    },
    legend: { orient: 'vertical', left: '55%', top: 23, itemWidth: 8, itemHeight: 8, itemGap: 8, textStyle: { color: palette.text, fontSize: 10 } },
    series: [{ type: 'pie', radius: ['38%', '67%'], center: ['27%', '54%'], startAngle: 90, label: { show: true, position: 'inside', color: '#fff', fontSize: 9, formatter: '{c}%' }, labelLine: { show: false }, itemStyle: { borderColor: palette.panel, borderWidth: 1 }, data: items }]
  });
}

/** Desenha o medidor semicircular de cumprimento do plano. */
function renderMaintenanceChart(maintenance, palette) {
  createChart('#ug-maintenance-chart', {
    series: [{
      type: 'gauge', startAngle: 180, endAngle: 0, center: ['50%', '72%'], radius: '92%', min: 0, max: 100,
      progress: { show: true, width: 28, itemStyle: { color: palette.green } },
      axisLine: { lineStyle: { width: 28, color: [[.92, palette.green], [1, '#c6cad6']] } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false }, pointer: { show: false }, anchor: { show: false },
      title: { show: true, offsetCenter: [0, '18%'], color: palette.text, fontSize: 11 },
      detail: { valueAnimation: true, offsetCenter: [0, '-12%'], color: palette.text, fontSize: 25, formatter: (value) => `${value.toFixed(1).replace('.', ',')}%` },
      data: [{ value: maintenance.compliance, name: 'Cumprimento do Plano' }]
    }]
  });
}

/** Desenha o Pareto das horas indisponíveis e o percentual acumulado. */
function renderParetoChart(items, palette) {
  const ranked = [...items].sort((left, right) => right.hours - left.hours);
  const selected = ranked.slice(0, 6);
  const hours = selected.map((item) => item.hours);
  const total = hours.reduce((sum, value) => sum + value, 0);
  let accumulated = 0;
  const cumulative = hours.map((value) => {
    accumulated += value;
    return total ? Number(((accumulated * 100) / total).toFixed(1)) : 0;
  });
  createChart('#ug-pareto-chart', {
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true }),
      formatter: buildAxisTooltipFormatter({
        formatTitle: (name) => String(name || '').replace(/\n/g, ' '),
        formatValue: (v, pt) => (pt.seriesName === '% Acumulado'
          ? `${Number(v).toFixed(1).replace('.', ',')}%`
          : `${Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h`)
      })
    },
    legend: { bottom: 0, itemWidth: 18, itemHeight: 6, textStyle: { color: palette.text, fontSize: 10 }, data: ['Horas Indisponíveis', '% Acumulado'] },
    grid: { top: 38, right: 50, bottom: 43, left: 35 },
    xAxis: { type: 'category', data: selected.map((item) => item.system.replace('Sistema de ', 'Sistema de\n').replace(' / ', ' /\n')), axisTick: { show: false }, axisLine: { lineStyle: { color: palette.axis } }, axisLabel: { color: palette.text, fontSize: 9, interval: 0 } },
    yAxis: [
      { type: 'value', min: 0, max: 600, interval: 200, name: 'Horas (h)', nameTextStyle: { color: palette.text, fontSize: 10, align: 'left' }, axisLabel: { color: palette.text, fontSize: 9 }, splitLine: { lineStyle: { color: palette.grid } } },
      { type: 'value', min: 0, max: 100, interval: 20, name: '% Acumulado', nameTextStyle: { color: palette.text, fontSize: 9 }, axisLabel: { color: palette.text, fontSize: 9, formatter: '{value}%' }, splitLine: { show: false } }
    ],
    series: [
      { name: 'Horas Indisponíveis', type: 'bar', data: hours, barWidth: '55%', itemStyle: { color: palette.blueDeep }, label: { show: true, position: 'top', color: palette.text, fontSize: 9 } },
      { name: '% Acumulado', type: 'line', yAxisIndex: 1, data: cumulative, symbol: 'circle', symbolSize: 6, lineStyle: { color: palette.yellow, width: 1.8 }, itemStyle: { color: palette.yellow }, label: { show: true, position: 'top', color: palette.text, fontSize: 9, formatter: '{c}%' } }
    ]
  });
}

/** Desenha o ranking horizontal de disponibilidade por usina. */
function renderAvailabilityChart(items, palette) {
  const plant = getSelectedOptionData('#ug-plant-filter', 'plantName');
  const filtered = plant ? items.filter((item) => normalizeFilterText(item.name) === normalizeFilterText(plant)) : items;
  createChart('#ug-availability-chart', {
    grid: { top: 15, right: 45, bottom: 27, left: 98 },
    xAxis: { type: 'value', min: 90, max: 100, interval: 5, axisLine: { show: true, lineStyle: { color: palette.axis } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { color: palette.text, fontSize: 9, formatter: '{value}%' } },
    yAxis: { type: 'category', inverse: true, data: filtered.map((item) => item.name), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: palette.text, fontSize: 10 } },
    series: [{ type: 'bar', data: filtered.map((item) => item.value), barWidth: 18, itemStyle: { color: palette.blueDeep }, label: { show: true, position: 'right', color: palette.text, fontSize: 10, formatter: ({ value }) => `${value.toFixed(2).replace('.', ',')}%` } }]
  });
}

/** Recria todos os gráficos conforme dados, filtros e tema atuais. */
function renderCharts() {
  if (!ugData) return;
  disposeCharts();
  const palette = getChartPalette();
  renderKpiCharts(ugData.kpis, palette);
  renderReliabilityChart(ugData.reliabilityTrend, palette);
  renderCausesChart(ugData.failureCauses, palette);
  renderMaintenanceChart(ugData.maintenance, palette);
  renderParetoChart(ugData.criticalSystems, palette);
  renderAvailabilityChart(ugData.availabilityByPlant, palette);
}

/** Preenche toda a interface com o payload retornado pela API. */
function renderDashboard(data, initializeFilters = false) {
  ugData = data;
  document.querySelector('#ug-title').textContent = data.meta.title.toUpperCase();
  document.querySelector('#ug-subtitle').textContent = data.meta.subtitle;
  document.querySelector('#ug-last-update').textContent = data.meta.lastUpdate;
  if (initializeFilters) renderFilters(data.filters);
  renderKpis(data.kpis);
  renderFilteredContent();
  renderTotals();
  renderFailurePeriods(data.failurePeriods);
  renderCharts();
}

/** Lê os filtros visuais no formato aceito pelo endpoint. */
function getDashboardFilters() {
  const unitValue = document.querySelector('#ug-unit-filter').value;
  return {
    period: document.querySelector('#ug-period-filter').value,
    plant: document.querySelector('#ug-plant-filter').value,
    unit: unitValue ? unitValue.split(':').at(-1) : '',
    system: document.querySelector('#ug-system-filter').value
  };
}

/** Reconsulta os indicadores e ignora respostas antigas em trocas rápidas de filtro. */
async function reloadDashboard() {
  const requestId = ++dashboardRequest;
  const data = await fetchUgDashboard(getDashboardFilters());
  if (requestId !== dashboardRequest) return;
  renderDashboard(data);
}

/** Baixa um JSON com os dados e filtros atualmente selecionados. */
function exportReport() {
  if (!ugData) return;
  const filters = {
    period: document.querySelector('#ug-period-filter').value,
    plant: document.querySelector('#ug-plant-filter').value,
    unit: document.querySelector('#ug-unit-filter').value,
    system: document.querySelector('#ug-system-filter').value
  };
  const blob = new Blob([JSON.stringify({ filters, dashboard: ugData }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'relatorio-unidades-geradoras.json';
  link.click();
  URL.revokeObjectURL(url);
  showToast('Relatório exportado com sucesso.', 'success');
}

/** Registra filtros, navegação responsiva, tema, atualização e exportação. */
function bindInteractions() {
  document.querySelector('#ug-menu-button').addEventListener('click', () => document.querySelector('#ug-sidebar').classList.toggle('open'));
  document.querySelectorAll('.ug-navigation a').forEach((link) => link.addEventListener('click', () => document.querySelector('#ug-sidebar').classList.remove('open')));
  document.querySelector('#ug-plant-filter').addEventListener('change', async (event) => {
    renderUnitFilter(event.currentTarget.value);
    try {
      await reloadDashboard();
    } catch (error) {
      showToast(error.message || 'Não foi possível aplicar os filtros.', 'error');
    }
  });
  document.querySelectorAll('#ug-period-filter, #ug-unit-filter, #ug-system-filter').forEach((select) => select.addEventListener('change', async () => {
    try {
      await reloadDashboard();
    } catch (error) {
      showToast(error.message || 'Não foi possível aplicar os filtros.', 'error');
    }
  }));
  document.querySelector('#ug-clear-button').addEventListener('click', async () => {
    document.querySelector('#ug-filters').reset();
    renderUnitFilter();
    try {
      await reloadDashboard();
      showToast('Filtros restaurados.');
    } catch (error) {
      showToast(error.message || 'Não foi possível restaurar os filtros.', 'error');
    }
  });
  document.querySelector('#ug-refresh-button').addEventListener('click', async () => {
    const icon = document.querySelector('#ug-refresh-button .local-icon');
    if (icon) icon.style.animation = 'ug-spin .7s linear infinite';
    try {
      await reloadDashboard();
      showToast('Dashboard atualizado.', 'success');
    } catch (error) {
      showToast(error.message || 'Não foi possível atualizar os dados.', 'error');
    } finally {
      if (icon) icon.style.animation = '';
    }
  });
  document.querySelector('#ug-export-button').addEventListener('click', exportReport);
  window.addEventListener('themechange', renderCharts);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => charts.forEach((chart) => chart.resize()), 120);
  }, { passive: true });
}

/** Inicializa bibliotecas, consulta os dados da tela e ativa as interações. */
async function init() {
  try {
    replaceLocalIcons();
    const initialPlant = new URLSearchParams(window.location.search).get('plant');
    const initialFilters = initialPlant && /^\d+$/.test(initialPlant) ? { plant: initialPlant } : undefined;
    const [, , initialData] = await Promise.all([
      initializeAuthenticatedPage(),
      waitForEcharts(),
      fetchUgDashboard(initialFilters)
    ]);
    renderDashboard(initialData, true);
    if (!initialFilters && document.querySelector('#ug-plant-filter').value) await reloadDashboard();
    bindInteractions();
    startAutoRefresh(reloadDashboard);
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o dashboard de unidades geradoras.', 'error');
  }
}

init();
