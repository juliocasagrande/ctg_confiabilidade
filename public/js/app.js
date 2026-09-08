import { fetchDashboard, getJson } from './api.js';
import { renderAvailabilityChart, renderSystemsChart, renderCausesChart, resizeCharts, disposeCharts } from './charts.js';
import { replaceLocalIcons } from './icons.js';

let dashboardData = null;
let toastTimer = null;

/** Escapa texto antes de inseri-lo em templates HTML. */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** Exibe uma mensagem temporária no canto inferior da tela. */
function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('visible'), 2800);
}

/** Aguarda a carga da biblioteca de gráficos fornecida por CDN. */
async function waitForLibraries() {
  const deadline = Date.now() + 8000;
  while (!window.echarts && Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error('Não foi possível carregar a biblioteca ECharts.');
}

/** Preenche título, períodos e identificação da usina. */
function renderMetadata(meta) {
  document.title = `Dashboard Executivo — ${meta.plant}`;
  document.querySelector('#plant-name').textContent = meta.plant.toUpperCase();
  document.querySelector('#selected-plant-breadcrumb').textContent = meta.plant;
  document.querySelector('#plant-status').textContent = meta.status;
  document.querySelector('#plant-status').classList.toggle('offline', meta.status !== 'EM OPERAÇÃO' && meta.status !== 'ATIVA');
  document.querySelector('#river').textContent = meta.river;
  document.querySelector('#city').textContent = `${meta.locationLabel || 'Localização'}: ${meta.city}`;
  document.querySelector('#ons-code').textContent = `${meta.onsLabel || 'ONS'}: ${meta.onsCode}`;
  document.querySelector('#last-update').textContent = meta.lastUpdate;
  document.querySelector('#reference-period').textContent = meta.referencePeriod;
  document.querySelector('#comparison-period').textContent = meta.comparisonPeriod;
}

/** Exibe a foto cadastrada da usina ou um estado vazio quando ela não existe. */
async function renderPlantPhoto(meta) {
  const image = document.querySelector('#plant-photo');
  const placeholder = document.querySelector('#plant-photo-placeholder');
  const card = document.querySelector('#plant-photo-card');
  document.querySelector('#photo-plant-name').textContent = meta.plant;
  document.querySelector('#photo-plant-power').textContent = Number.isFinite(meta.installedPower)
    ? `${meta.installedPower.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MW`
    : 'NA';
  card.setAttribute('aria-label', `Fotografia de ${meta.plant}`);
  image.hidden = true;
  image.removeAttribute('src');
  placeholder.hidden = false;
  if (!meta.photoUrl) return;
  try {
    const photo = await getJson(meta.photoUrl);
    image.src = photo.dataUrl;
    image.alt = `Fotografia de ${meta.plant}`;
    image.hidden = false;
    placeholder.hidden = true;
  } catch {
    // A ausência ou um formato desconhecido mantém o placeholder cadastral.
  }
}

/** Monta as linhas do perfil técnico. */
function renderProfile(items) {
  document.querySelector('#profile-list').innerHTML = items.map((item) => `
    <div class="profile-row">
      <i data-local-icon="${escapeHtml(item.icon)}"></i>
      <span>${escapeHtml(item.label)}</span>
      <strong>${escapeHtml(item.value)}</strong>
    </div>`).join('');
}

/** Monta os nove indicadores técnicos, incluindo metas e tendências. */
function renderKpis(items) {
  document.querySelector('#kpi-grid').innerHTML = items.map((item) => {
    const unit = item.unit ? `<small>${escapeHtml(item.unit)}</small>` : '';
    const footer = item.trend
      ? `<div class="kpi-trend ${escapeHtml(item.direction)}">${escapeHtml(item.trend)}<i></i></div>`
      : `<div class="kpi-target">${escapeHtml(item.target || '')}${item.gap ? `<span class="gap">${escapeHtml(item.gap)}</span>` : ''}</div>`;
    return `<div class="kpi-card"><div class="kpi-label">${escapeHtml(item.label)}</div><div class="kpi-value ${item.tone === 'green' ? 'green' : ''}">${escapeHtml(item.value)}${unit}</div>${footer}</div>`;
  }).join('');
}

/** Monta os indicadores operacionais e suas barras de progresso opcionais. */
function renderOperational(items) {
  document.querySelector('#operational-list').innerHTML = items.map((item) => `
    <div class="operational-row">
      <span class="label">${escapeHtml(item.label)}</span>
      <strong class="value ${item.accent === 'green' ? 'green' : ''}">${escapeHtml(item.value)}</strong>
      ${Number.isFinite(item.percent) ? `<span class="progress-track"><i style="width:${item.percent}%"></i></span><small class="progress-label">${String(item.percent.toFixed(2)).replace('.', ',')}%</small>` : ''}
    </div>`).join('');
}

/** Monta corpo e totalizadores da tabela de unidades geradoras. */
function renderGenerators(rows, totals) {
  document.querySelector('#generators-body').innerHTML = rows.length ? rows.map((row) => `
    <tr>
      <td>${escapeHtml(row.unit)}</td><td>${escapeHtml(row.power)}</td><td>${escapeHtml(row.type)}</td>
      <td><span class="unit-status">${escapeHtml(row.status)}</span></td><td class="availability">${escapeHtml(row.availability)}</td>
      <td>${escapeHtml(row.hours)}</td><td>${escapeHtml(row.outages)}</td><td>${escapeHtml(row.outageHours)}</td>
      <td>${escapeHtml(row.mtbf)}</td><td>${escapeHtml(row.nextStop)}</td>
    </tr>`).join('') : '<tr><td colspan="10" class="empty-detail-message">Nenhuma unidade geradora encontrada.</td></tr>';

  document.querySelector('#generators-foot').innerHTML = `<tr>
    <td>TOTAL /<br>MÉDIA</td><td>${escapeHtml(totals.power)}</td><td>—</td><td>—</td>
    <td class="availability">${escapeHtml(totals.availability)}</td><td>${escapeHtml(totals.hours)}</td>
    <td>${escapeHtml(totals.outages)}</td><td>${escapeHtml(totals.outageHours)}</td><td>${escapeHtml(totals.mtbf)}</td><td>—</td>
  </tr>`;
}

/** Monta a linha do tempo de modernizações concluídas. */
function renderModernizations(items) {
  document.querySelector('#timeline').innerHTML = items.length ? items.map((item) => `
    <div class="timeline-item">
      <strong class="timeline-year">${escapeHtml(item.year)}</strong>
      <div class="timeline-copy"><span>${escapeHtml(item.title)}</span><small>${escapeHtml(item.detail)}</small></div>
      <b class="done-pill">${escapeHtml(item.status)}</b>
    </div>`).join('') : '<p class="empty-detail-message">Nenhuma modernização concluída encontrada.</p>';
}

/** Recria os gráficos usando as cores correspondentes ao tema ativo. */
function renderCharts() {
  if (!dashboardData) return;
  disposeCharts();
  renderAvailabilityChart(document.querySelector('#availability-chart'), dashboardData.availability);
  renderSystemsChart(document.querySelector('#systems-chart'), dashboardData.outages.systems, dashboardData.outages.total);
  renderCausesChart(document.querySelector('#causes-chart'), dashboardData.outages.causes, dashboardData.outages.total);
}

/** Baixa uma cópia do payload dinâmico da UHE selecionada. */
function exportDashboard() {
  if (!dashboardData) return;
  const blob = new Blob([JSON.stringify(dashboardData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const plantId = dashboardData.meta.id || 'uhe';
  link.download = `dashboard-uhe-${plantId}.json`;
  link.click();
  URL.revokeObjectURL(url);
  showToast('Dados do dashboard exportados com sucesso.');
}

/** Registra eventos de navegação, atualização e ações da barra superior. */
function bindInteractions(reload) {
  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelectorAll('.nav-item').forEach((item) => item.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((link) => link.classList.remove('active'));
    item.classList.add('active');
    document.querySelector('#sidebar').classList.remove('open');
  }));
  document.querySelector('#refresh-button').addEventListener('click', reload);
  document.querySelector('#export-button').addEventListener('click', exportDashboard);
  document.querySelector('#filter-button').addEventListener('click', () => showToast('Os dados exibidos já correspondem ao período selecionado.'));
  window.addEventListener('themechange', renderCharts);
  window.addEventListener('resize', resizeCharts, { passive: true });
}

/** Consulta a API, atualiza toda a interface e cria os gráficos. */
async function loadDashboard() {
  const refreshIcon = document.querySelector('#refresh-button svg');
  if (refreshIcon) refreshIcon.style.animation = 'spin .8s linear infinite';
  dashboardData = await fetchDashboard();
  renderMetadata(dashboardData.meta);
  await renderPlantPhoto(dashboardData.meta);
  renderProfile(dashboardData.profile);
  renderKpis(dashboardData.kpis);
  renderOperational(dashboardData.operational);
  renderGenerators(dashboardData.generators, dashboardData.generatorTotals);
  renderModernizations(dashboardData.modernizations);
  replaceLocalIcons();
  if (refreshIcon) refreshIcon.style.animation = '';
}

/** Ponto de entrada da aplicação no navegador. */
async function init() {
  try {
    await waitForLibraries();
    await loadDashboard();
    renderCharts();
    bindInteractions(async () => {
      try { await loadDashboard(); renderCharts(); showToast('Dados atualizados.'); }
      catch (error) { showToast(error.message); }
    });
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o dashboard.');
  }
}

init();
