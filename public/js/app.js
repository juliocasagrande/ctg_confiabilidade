import { startAutoRefresh } from './auto-refresh.mjs';
import { fetchActiveUhes, fetchDashboard, getJson } from './api.js';
import { renderAvailabilityChart, renderSystemsChart, renderCausesChart, resizeCharts, disposeCharts } from './charts.js';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage } from './auth-session.js';

let dashboardData = null;
let toastTimer = null;

/** Mantém o item selecionado do menu sincronizado com o dashboard exibido. */
function syncPlantSelector() {
  const selectedId = String(dashboardData?.meta?.id ?? '');
  document.querySelectorAll('.plant-selector-option').forEach((option) => {
    const selected = option.dataset.plantId === selectedId;
    option.classList.toggle('active', selected);
    option.setAttribute('aria-selected', String(selected));
  });
}

/** Consulta as usinas ativas e monta as opções do seletor do breadcrumb. */
async function loadPlantSelector() {
  const menu = document.querySelector('#plant-selector-menu');
  try {
    const data = await fetchActiveUhes();
    menu.innerHTML = data.items.length ? data.items.map((plant) => {
      const type = String(plant.prefix || 'UHE').trim().toUpperCase();
      const name = plant.shortName || plant.name;
      return `<button class="plant-selector-option" type="button" role="option" data-plant-id="${escapeHtml(plant.id)}" aria-selected="false">
        <span>${escapeHtml(`${type} ${name}`)}</span>
        <small>${escapeHtml(plant.complexName || plant.acronym || '')}</small>
      </button>`;
    }).join('') : '<span class="plant-selector-status">Nenhuma usina ativa encontrada.</span>';
    syncPlantSelector();
  } catch (error) {
    menu.innerHTML = '<span class="plant-selector-status">Não foi possível carregar as usinas.</span>';
    console.error(error);
  }
}

/** Abre ou fecha a lista de usinas mantendo os atributos de acessibilidade. */
function setPlantSelectorOpen(open) {
  const toggle = document.querySelector('#plant-selector-toggle');
  const menu = document.querySelector('#plant-selector-menu');
  toggle.setAttribute('aria-expanded', String(open));
  menu.hidden = !open;
}

/** Abre ou fecha o seletor da data final do período. */
function setPeriodSelectorOpen(open) {
  const toggle = document.querySelector('#period-selector-toggle');
  const menu = document.querySelector('#period-selector-menu');
  toggle.setAttribute('aria-expanded', String(open));
  menu.hidden = !open;
}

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
  document.querySelector('#reference-date-input').value = meta.referenceDate;
  const ugDashboardLink = document.querySelector('#ug-dashboard-link');
  if (ugDashboardLink) {
    const plantName = String(meta.plant || '').replace(/^(UHE|PCH)\s+/i, '');
    ugDashboardLink.href = `/UG.html?plant=${encodeURIComponent(plantName)}`;
  }
  syncPlantSelector();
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
  if (!meta.photoUrl || !/^\/api\//.test(String(meta.photoUrl))) return;
  try {
    const photo = await getJson(meta.photoUrl);
    if (typeof photo?.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(photo.dataUrl)) return;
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

/** Exibe a última modernização cadastrada de cada unidade geradora. */
function renderModernizations(items) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  document.querySelector('#timeline').innerHTML = items.length ? items.map((item) => `
    <div class="timeline-item${item.endDate && item.endDate > today ? ' timeline-item-future' : ''}">
      <strong class="timeline-year">${escapeHtml(item.year)}</strong>
      <div class="timeline-copy"><span>${escapeHtml(item.title)}</span>
        <small>Início: ${escapeHtml(item.start)}<br>Término: ${escapeHtml(item.end)}<br>Horímetro: ${escapeHtml(item.horimeter)}</small>
      </div>
    </div>`).join('') : '<p class="empty-detail-message">Nenhuma modernização cadastrada encontrada.</p>';
}

/** Recria os gráficos usando as cores correspondentes ao tema ativo. */
function renderCharts() {
  if (!dashboardData) return;
  disposeCharts();
  renderAvailabilityChart(document.querySelector('#availability-chart'), dashboardData.availability);
  renderSystemsChart(document.querySelector('#systems-chart'), dashboardData.outages.systems, dashboardData.outages.total);
  renderCausesChart(document.querySelector('#causes-chart'), dashboardData.outages.causes, dashboardData.outages.total);
}

/** Registra eventos de navegação, atualização e ações da barra superior. */
function bindInteractions(reload) {
  const plantSelector = document.querySelector('.plant-selector');
  const plantToggle = document.querySelector('#plant-selector-toggle');
  const plantMenu = document.querySelector('#plant-selector-menu');
  const periodSelector = document.querySelector('.period-selector');
  const periodToggle = document.querySelector('#period-selector-toggle');
  const periodInput = document.querySelector('#reference-date-input');
  const today = new Date();
  periodInput.max = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0')].join('-');

  const changeReferenceDate = async (referenceDate) => {
    const previousUrl = window.location.href;
    const url = new URL(previousUrl);
    if (referenceDate) url.searchParams.set('date', referenceDate);
    else url.searchParams.delete('date');
    window.history.pushState({}, '', url);
    setPeriodSelectorOpen(false);
    try {
      await reload();
    } catch (error) {
      window.history.replaceState({}, '', previousUrl);
      document.querySelector('#reference-date-input').value = dashboardData?.meta?.referenceDate || '';
      showToast(error.message || 'Não foi possível aplicar o período selecionado.');
    }
  };

  document.querySelector('#menu-button').addEventListener('click', () => document.querySelector('#sidebar').classList.toggle('open'));
  document.querySelectorAll('.nav-item').forEach((item) => item.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach((link) => link.classList.remove('active'));
    item.classList.add('active');
    document.querySelector('#sidebar').classList.remove('open');
  }));
  document.querySelector('#refresh-button').addEventListener('click', async () => {
    try { await reload(); }
    catch (error) { showToast(error.message || 'Não foi possível atualizar os dados.'); }
  });
  plantToggle.addEventListener('click', () => {
    setPeriodSelectorOpen(false);
    setPlantSelectorOpen(plantToggle.getAttribute('aria-expanded') !== 'true');
  });
  plantMenu.addEventListener('click', async (event) => {
    const option = event.target.closest('.plant-selector-option');
    if (!option || option.getAttribute('aria-selected') === 'true') {
      setPlantSelectorOpen(false);
      return;
    }

    const previousUrl = window.location.href;
    const url = new URL(previousUrl);
    url.searchParams.set('plant', option.dataset.plantId);
    window.history.pushState({}, '', url);
    setPlantSelectorOpen(false);
    plantMenu.setAttribute('aria-busy', 'true');
    try {
      await reload();
    } catch (error) {
      window.history.replaceState({}, '', previousUrl);
      syncPlantSelector();
      showToast(error.message || 'Não foi possível carregar a usina selecionada.');
    } finally {
      plantMenu.removeAttribute('aria-busy');
    }
  });
  periodToggle.addEventListener('click', () => {
    setPlantSelectorOpen(false);
    setPeriodSelectorOpen(periodToggle.getAttribute('aria-expanded') !== 'true');
  });
  document.querySelector('#period-apply-button').addEventListener('click', async () => {
    if (!periodInput.value) {
      showToast('Selecione a data final do período.');
      periodInput.focus();
      return;
    }
    if (periodInput.value > periodInput.max) {
      showToast('A data final não pode estar no futuro.');
      periodInput.focus();
      return;
    }
    await changeReferenceDate(periodInput.value);
  });
  document.querySelector('#period-current-button').addEventListener('click', () => changeReferenceDate(null));
  document.addEventListener('click', (event) => {
    if (!plantSelector.contains(event.target)) setPlantSelectorOpen(false);
    if (!periodSelector.contains(event.target)) setPeriodSelectorOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      setPlantSelectorOpen(false);
      setPeriodSelectorOpen(false);
    }
  });
  window.addEventListener('popstate', async () => {
    try { await reload(); }
    catch (error) { showToast(error.message || 'Não foi possível carregar a usina selecionada.'); }
  });
  window.addEventListener('themechange', renderCharts);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeCharts, 120);
  }, { passive: true });
}

/** Consulta a API, atualiza toda a interface e cria os gráficos. */
async function loadDashboard() {
  const refreshIcon = document.querySelector('#refresh-button svg');
  if (refreshIcon) refreshIcon.style.animation = 'spin .8s linear infinite';
  try {
    dashboardData = await fetchDashboard();
    renderMetadata(dashboardData.meta);
    void renderPlantPhoto(dashboardData.meta);
    renderProfile(dashboardData.profile);
    renderKpis(dashboardData.kpis);
    renderOperational(dashboardData.operational);
    renderGenerators(dashboardData.generators, dashboardData.generatorTotals);
    renderModernizations(dashboardData.modernizations);
    replaceLocalIcons();
  } finally {
    if (refreshIcon) refreshIcon.style.animation = '';
  }
}

/** Ponto de entrada da aplicação no navegador. */
async function init() {
  try {
    await Promise.all([
      initializeAuthenticatedPage(),
      waitForLibraries(),
      loadDashboard(),
      loadPlantSelector()
    ]);
    renderCharts();
    bindInteractions(async () => {
      await loadDashboard();
      renderCharts();
      showToast('Dados atualizados.');
    });
    startAutoRefresh(async () => {
      await loadDashboard();
      renderCharts();
    });
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o dashboard.');
  }
}

init();
