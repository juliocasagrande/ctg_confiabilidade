import { fetchActiveUhes, fetchDashboard, getJson } from './api.js';
import { renderAvailabilityChart, renderSystemsChart, renderCausesChart, resizeCharts, disposeCharts } from './charts.js?v=20261228-uhe3';
import { bindScrollableGanttTooltip, maintenanceBarColor } from './gantt-controls.mjs?v=20261208-5';
import { replaceLocalIcons } from './icons.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261230-eng-rbac';
import { createToast } from './ui-feedback.mjs?v=20261207-3';

let dashboardData = null;
let activeAvailabilityMode = 'id';
let unitFilterQuery = '';
let loadedPhotoUrl = null;
const domTooltipRegistry = new Map();
const showToast = createToast('#toast', 2800);

/** Escapa texto antes de inseri-lo em templates HTML. */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

/** Constrói o conteúdo interno padrão do Gráfico de Gantt para uso no #gantt-tooltip. */
function renderGanttTooltipInner({
  title = '',
  badge = '',
  subtitle = '',
  pills = [],
  kv = [],
  description = '',
  note = '',
  hint = ''
} = {}) {
  const pillsHtml = pills.length
    ? `<div class="gantt-tip-hours" style="grid-template-columns:repeat(${Math.min(3, pills.length)}, minmax(0, 1fr));">
        ${pills.map((pill) => `<div class="gantt-tip-hour-pill"><span>${escapeHtml(pill.label)}</span><strong>${escapeHtml(pill.value)}</strong></div>`).join('')}
      </div>`
    : '';
  const kvHtml = kv.length
    ? `<div class="gantt-tip-grid">
        ${kv.map((item) => `<div class="gantt-tip-kv"><span>${escapeHtml(item.label)}</span><strong>${escapeHtml(item.value)}</strong></div>`).join('')}
      </div>`
    : '';
  const descHtml = description
    ? `<div class="gantt-tip-desc"><strong>Descrição:</strong> ${escapeHtml(description)}</div>`
    : '';
  const noteHtml = note
    ? `<div class="gantt-tip-obs"><strong>Nota:</strong> ${escapeHtml(note)}</div>`
    : '';
  const hintHtml = hint
    ? `<div class="gantt-tip-hint">${escapeHtml(hint)}</div>`
    : '';

  return `
    <div class="gantt-tip-head">
      <strong class="gantt-tip-title">${escapeHtml(title)}</strong>
      ${badge ? `<span class="gantt-tip-badge">${escapeHtml(badge)}</span>` : ''}
    </div>
    ${subtitle ? `<div class="gantt-tip-sub">${escapeHtml(subtitle)}</div>` : ''}
    ${pillsHtml}
    ${kvHtml}
    ${descHtml}
    ${noteHtml}
    ${hintHtml}
  `;
}

function accentColorForTone(tone) {
  if (tone === 'green' || tone === 'ok' || tone === 'down') return '#6ebe44';
  if (tone === 'red' || tone === 'err' || tone === 'up') return '#ec4023';
  if (tone === 'warn') return '#f59721';
  if (tone === 'blue' || tone === 'info') return '#005bac';
  return 'var(--color-primary)';
}

function registerDomTooltip(key, accent, payload) {
  domTooltipRegistry.set(key, {
    accent: accent || 'var(--color-primary)',
    content: () => renderGanttTooltipInner(payload)
  });
}

function bindPageGanttTooltips() {
  const overview = document.querySelector('#overview');
  if (!overview) return;
  bindScrollableGanttTooltip(overview, '[data-uhe-tip]', (element) => domTooltipRegistry.get(element.dataset.uheTip));
}

/** Mantém o seletor de usina sincronizado com o dashboard exibido. */
function syncPlantSelector() {
  const select = document.querySelector('#plant-select');
  if (!select) return;
  const selectedId = String(dashboardData?.meta?.id ?? '');
  if (selectedId && [...select.options].some((opt) => opt.value === selectedId)) {
    select.value = selectedId;
  }
}

/** Consulta as usinas ativas e popula o seletor padrão do cabeçalho. */
async function loadPlantSelector() {
  const select = document.querySelector('#plant-select');
  if (!select) return;
  try {
    const data = await fetchActiveUhes();
    select.innerHTML = data.items.length
      ? data.items.map((plant) => {
        const type = String(plant.prefix || 'UHE').trim().toUpperCase();
        const name = plant.shortName || plant.name;
        const complex = plant.complexName ? ` · ${plant.complexName}` : '';
        return `<option value="${escapeHtml(plant.id)}">${escapeHtml(`${type} ${name}${complex}`)}</option>`;
      }).join('')
      : '<option value="">Nenhuma usina ativa</option>';
    syncPlantSelector();
  } catch (error) {
    select.innerHTML = '<option value="">Erro ao carregar usinas</option>';
    console.error(error);
  }
}

/** Abre ou fecha o seletor da data final do período. */
function setPeriodSelectorOpen(open) {
  const toggle = document.querySelector('#period-selector-toggle');
  const menu = document.querySelector('#period-selector-menu');
  if (!toggle || !menu) return;
  toggle.setAttribute('aria-expanded', String(open));
  menu.hidden = !open;
}

/** Aguarda a carga da biblioteca ECharts. */
async function waitForLibraries() {
  const deadline = Date.now() + 8000;
  while (!window.echarts && Date.now() < deadline) {
    await new Promise((resolve) => window.setTimeout(resolve, 50));
  }
  if (!window.echarts) throw new Error('Não foi possível carregar a biblioteca ECharts.');
}

/** Preenche cabeçalho, metadados e links contextuais da usina. */
function renderMetadata(meta) {
  document.title = `Visão por Usina — ${meta.plant}`;
  const eyebrowParts = ['VISÃO POR USINA'];
  if (meta.complexName) eyebrowParts.push(meta.complexName.toUpperCase());
  if (meta.company) eyebrowParts.push(meta.company.toUpperCase());
  document.querySelector('#plant-eyebrow').textContent = eyebrowParts.join(' · ');
  document.querySelector('#plant-name').textContent = meta.plant;

  const statusPill = document.querySelector('#plant-status');
  statusPill.textContent = meta.status;
  statusPill.classList.toggle('is-standby', meta.status === 'RESERVA');
  statusPill.classList.toggle('offline', meta.status !== 'EM OPERAÇÃO' && meta.status !== 'ATIVA' && meta.status !== 'RESERVA');

  document.querySelector('#river').textContent = meta.river;
  document.querySelector('#city').textContent = `${meta.locationLabel || 'Localização'}: ${meta.city}`;
  document.querySelector('#ons-code').textContent = `${meta.onsLabel || 'ONS'}: ${meta.onsCode}`;
  document.querySelector('#last-update').textContent = meta.lastUpdate;
  document.querySelector('#reference-period').textContent = meta.referencePeriod;
  document.querySelector('#reference-date-input').value = meta.referenceDate;

  const ugDashboardLink = document.querySelector('#ug-dashboard-link');
  if (ugDashboardLink && meta.id != null) {
    ugDashboardLink.href = `/failure-analysis.html?plant=${encodeURIComponent(meta.id)}`;
  }
  syncPlantSelector();
}

/** Exibe a foto cadastrada da usina ou estado vazio elegante. */
async function renderPlantPhoto(meta) {
  const image = document.querySelector('#plant-photo');
  const placeholder = document.querySelector('#plant-photo-placeholder');
  const card = document.querySelector('#plant-photo-card');
  document.querySelector('#photo-plant-name').textContent = meta.plant;
  document.querySelector('#photo-plant-power').textContent = Number.isFinite(meta.installedPower)
    ? `${meta.installedPower.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MW`
    : 'NA';
  card.setAttribute('aria-label', `Fotografia de ${meta.plant}`);
  const nextPhotoUrl = meta.photoUrl && /^\/api\//.test(String(meta.photoUrl)) ? String(meta.photoUrl) : null;
  if (nextPhotoUrl && nextPhotoUrl === loadedPhotoUrl && !image.hidden) {
    image.alt = `Fotografia de ${meta.plant}`;
    return;
  }
  loadedPhotoUrl = null;
  image.hidden = true;
  image.removeAttribute('src');
  placeholder.hidden = false;
  if (!nextPhotoUrl) return;
  try {
    const photo = await getJson(nextPhotoUrl);
    if (typeof photo?.dataUrl !== 'string' || !/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(photo.dataUrl)) return;
    loadedPhotoUrl = nextPhotoUrl;
    image.src = photo.dataUrl;
    image.alt = `Fotografia de ${meta.plant}`;
    image.hidden = false;
    placeholder.hidden = true;
  } catch {
    // Ausência ou formato inválido mantém o placeholder cadastral.
  }
}

/** Monta os 8 KPIs principais com tooltips estilizados conforme o Gráfico de Gantt. */
function renderKpis(items) {
  const container = document.querySelector('#kpi-grid');
  container.innerHTML = items.map((item, idx) => {
    const tipKey = `kpi-${item.id || idx}`;
    if (item.tooltip) {
      registerDomTooltip(tipKey, accentColorForTone(item.tone || item.direction), item.tooltip);
    }
    const unit = item.unit ? `<small>${escapeHtml(item.unit)}</small>` : '';
    const toneClass = item.tone ? ` tone-${escapeHtml(item.tone)}` : '';
    const featuredClass = item.featured ? ' is-featured' : '';

    let footLeft = item.target || item.sub || '';
    let footRight = '';
    if (item.gap) {
      const gapClass = item.tone === 'green' ? 'is-good' : item.tone === 'warn' ? 'is-warn' : 'is-bad';
      footRight = `<span class="uhe-kpi-gap ${gapClass}">${escapeHtml(item.gap)}</span>`;
    } else if (item.trend) {
      const trendClass = item.direction === 'down' ? 'is-good' : 'is-bad';
      const arrow = item.direction === 'down' ? '▼ ' : '▲ ';
      footRight = `<span class="uhe-kpi-gap ${trendClass}">${arrow}${escapeHtml(item.trend)}</span>`;
    }

    return `
      <article class="uhe-kpi-card${featuredClass}${toneClass}" ${item.tooltip ? `data-uhe-tip="${escapeHtml(tipKey)}" tabindex="0"` : ''}>
        <div class="uhe-kpi-head">
          <span class="uhe-kpi-label">${escapeHtml(item.label)}</span>
          ${item.tooltip ? '<span class="uhe-kpi-info-dot" aria-hidden="true">i</span>' : ''}
        </div>
        <strong class="uhe-kpi-value">${escapeHtml(item.value)}${unit}</strong>
        <div class="uhe-kpi-foot">
          <span>${escapeHtml(footLeft)}</span>
          ${footRight}
        </div>
      </article>
    `;
  }).join('');
}

/** Monta as linhas do perfil técnico da usina. */
function renderProfile(items) {
  document.querySelector('#profile-list').innerHTML = items.map((item) => `
    <div class="profile-row">
      <i data-local-icon="${escapeHtml(item.icon)}"></i>
      <span>${escapeHtml(item.label)}</span>
      <strong>${escapeHtml(item.value)}</strong>
    </div>`).join('');
}

/** Monta os indicadores operacionais e de governança com barras funcionais e tooltips Gantt. */
function renderOperational(items) {
  document.querySelector('#operational-list').innerHTML = items.map((item, idx) => {
    const tipKey = `op-${item.id || idx}`;
    if (item.tooltip) {
      registerDomTooltip(tipKey, accentColorForTone(item.accent), item.tooltip);
    }
    const accentClass = item.accent ? ` accent-${escapeHtml(item.accent)}` : '';
    const hasPercent = Number.isFinite(Number(item.percent));
    const clampedPct = hasPercent ? Math.max(0, Math.min(100, Number(item.percent))) : 0;
    const tag = item.href ? 'a' : 'div';
    const hrefAttr = item.href ? ` href="${escapeHtml(item.href)}"` : '';
    const tipAttr = item.tooltip ? ` data-uhe-tip="${escapeHtml(tipKey)}"${item.href ? '' : ' tabindex="0"'}` : '';

    return `
      <${tag} class="operational-row"${hrefAttr}${tipAttr}>
        <div class="operational-row-top">
          <span class="label">${escapeHtml(item.label)}</span>
          <strong class="value${accentClass}">${escapeHtml(item.value)}</strong>
        </div>
        ${item.detail ? `<div class="operational-row-sub"><span>${escapeHtml(item.detail)}</span>${item.href ? '<span>Abrir ↗</span>' : ''}</div>` : ''}
        ${hasPercent ? `
          <div class="uhe-progress-wrap">
            <span class="uhe-progress-track"><i class="uhe-progress-fill${accentClass}" style="width:${clampedPct.toFixed(1)}%"></i></span>
            <small class="uhe-progress-pct">${clampedPct.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</small>
          </div>` : ''}
      </${tag}>`;
  }).join('');
}

function availabilityToneClass(availText) {
  const num = Number(String(availText || '').replace('%', '').replace(/\./g, '').replace(',', '.'));
  if (!Number.isFinite(num)) return '';
  if (num < 90) return ' is-bad';
  if (num < 95) return ' is-warn';
  return '';
}

/** Monta a tabela de unidades geradoras com filtro, badges e tooltip Gantt para próxima parada. */
function renderGenerators(rows, totals) {
  const query = unitFilterQuery.trim().toLowerCase();
  const filtered = query
    ? rows.filter((row) => `${row.unit} ${row.status} ${row.statusCode || ''} ${row.nextStopMeta?.type || ''}`.toLowerCase().includes(query))
    : rows;

  const countPill = document.querySelector('#generators-count-pill');
  if (countPill) {
    countPill.textContent = query
      ? `${filtered.length} / ${rows.length} UGs`
      : `${rows.length} ${rows.length === 1 ? 'UG' : 'UGs'}`;
  }

  document.querySelector('#generators-body').innerHTML = filtered.length
    ? filtered.map((row, idx) => {
      let nextStopHtml = escapeHtml(row.nextStop || '—');
      if (row.nextStopMeta) {
        const tipKey = `stop-${row.unit}-${idx}`;
        const accent = maintenanceBarColor(row.nextStopMeta.type);
        registerDomTooltip(tipKey, accent, {
          title: `${row.unit} · ${row.nextStopMeta.type}`,
          badge: row.nextStopMeta.status,
          subtitle: `Próxima Parada Programada · ${dashboardData?.meta?.plant || ''}`,
          kv: [
            { label: 'Início', value: row.nextStopMeta.start },
            { label: 'Término', value: row.nextStopMeta.end },
            { label: 'Tipo', value: row.nextStopMeta.type },
            { label: 'Status', value: row.nextStopMeta.status }
          ],
          description: row.nextStopMeta.description || '',
          hint: 'Dados sincronizados com o Cronograma de Manutenções (exclui provisões HDF)'
        });
        nextStopHtml = `
          <button type="button" class="uhe-next-stop-btn" data-uhe-tip="${escapeHtml(tipKey)}">
            <span>${escapeHtml(row.nextStop)}</span>
            <span class="uhe-next-stop-type">${escapeHtml(row.nextStopMeta.type)}</span>
          </button>`;
      }

      const tone = escapeHtml(row.statusTone || 'neutral');
      let stateBadgeHtml = `<span class="uhe-state-badge tone-${tone}" title="${escapeHtml(row.statusShortLabel || row.status)}">${escapeHtml(row.status)}</span>`;
      if (row.statusSource === 'PI') {
        const stateTipKey = `ug-state-${row.unit}-${idx}`;
        registerDomTooltip(stateTipKey, accentColorForTone(row.statusTone), {
          title: `${row.unit} · ${row.status}`,
          badge: 'PI System',
          subtitle: `${dashboardData?.meta?.plant || ''} · Monitoramento em tempo real`,
          kv: [
            { label: 'Estado bruto PI', value: row.piRaw || '—' },
            { label: 'Desde', value: row.piStateSince || '—' },
            { label: 'Fator de utilização', value: row.piFactor != null ? `${(row.piFactor * 100).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%` : '—' },
            { label: 'Horímetro atual', value: row.horimeter && row.horimeter !== 'NA' ? `${row.horimeter} h` : 'NA' }
          ],
          note: dashboardData?.meta?.piUpdatedAt ? `Leitura PI atualizada em ${dashboardData.meta.piUpdatedAt}.` : ''
        });
        stateBadgeHtml = `<span class="uhe-state-badge tone-${tone}" data-uhe-tip="${escapeHtml(stateTipKey)}" tabindex="0">${escapeHtml(row.status)}</span>`;
      }

      return `
        <tr>
          <td><span class="uhe-ug-cell">${escapeHtml(row.unit)}${row.modernized ? '<span class="uhe-mod-tag" title="Unidade modernizada">MOD</span>' : ''}</span></td>
          <td class="num">${escapeHtml(row.power)}</td>
          <td>${stateBadgeHtml}</td>
          <td class="num availability-cell${availabilityToneClass(row.availability)}">${escapeHtml(row.availability)}</td>
          <td class="num">${escapeHtml(row.hours)}</td>
          <td class="num">${escapeHtml(row.outages)}</td>
          <td class="num">${escapeHtml(row.outageHours)}</td>
          <td class="num">${escapeHtml(row.mtbf)}</td>
          <td class="num">${escapeHtml(row.mttr ?? 'NA')}</td>
          <td class="num">${escapeHtml(row.horimeter ?? 'NA')}</td>
          <td>${nextStopHtml}</td>
        </tr>`;
    }).join('')
    : '<tr><td colspan="11" class="empty-detail-message">Nenhuma unidade geradora encontrada para o filtro informado.</td></tr>';

  document.querySelector('#generators-foot').innerHTML = `<tr>
    <td>TOTAL / MÉDIA</td>
    <td class="num">${escapeHtml(totals.power)}</td>
    <td>—</td>
    <td class="num availability-cell${availabilityToneClass(totals.availability)}">${escapeHtml(totals.availability)}</td>
    <td class="num">${escapeHtml(totals.hours)}</td>
    <td class="num">${escapeHtml(totals.outages)}</td>
    <td class="num">${escapeHtml(totals.outageHours)}</td>
    <td class="num">${escapeHtml(totals.mtbf)}</td>
    <td class="num">${escapeHtml(totals.mttr ?? 'NA')}</td>
    <td class="num">—</td>
    <td>—</td>
  </tr>`;
}

/** Exibe a última modernização cadastrada de cada unidade geradora com tooltip Gantt. */
function renderModernizations(items) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const countPill = document.querySelector('#modernizations-count-pill');
  if (countPill) {
    countPill.textContent = `${items.length} ${items.length === 1 ? 'UG' : 'UGs'}`;
  }

  document.querySelector('#timeline').innerHTML = items.length
    ? items.map((item, idx) => {
      const isFuture = Boolean(item.endDate && item.endDate > today);
      const statusLabel = isFuture ? 'Em curso / Prevista' : 'Concluída';
      const tipKey = `mod-${idx}`;
      registerDomTooltip(tipKey, isFuture ? '#005bac' : '#6ebe44', {
        title: `${item.title} · ${item.type}`,
        badge: statusLabel,
        subtitle: `${dashboardData?.meta?.plant || ''} · Registro de Modernização`,
        kv: [
          { label: 'Início', value: item.start },
          { label: 'Término', value: item.end },
          { label: 'Horímetro', value: item.horimeter },
          { label: 'Ano conclusão', value: item.year }
        ]
      });
      return `
        <div class="timeline-item${isFuture ? ' timeline-item-future' : ''}" data-uhe-tip="${escapeHtml(tipKey)}" tabindex="0">
          <strong class="timeline-year">${escapeHtml(item.year)}</strong>
          <div class="timeline-copy">
            <div class="timeline-copy-head">
              <strong>${escapeHtml(item.title)}</strong>
              <span class="timeline-status-chip">${escapeHtml(statusLabel)}</span>
            </div>
            <small>Início: ${escapeHtml(item.start)} · Término: ${escapeHtml(item.end)}</small>
            <small>Horímetro: ${escapeHtml(item.horimeter)}</small>
          </div>
        </div>`;
    }).join('')
    : '<p class="empty-detail-message">Nenhuma modernização cadastrada encontrada.</p>';
}

/** Atualiza títulos, estado vazio de paradas e renderiza todos os gráficos ECharts. */
function renderCharts() {
  if (!dashboardData) return;
  disposeCharts();

  const isFid = activeAvailabilityMode === 'fid';
  const availTitle = document.querySelector('#availability-chart-title');
  const availEyebrow = document.querySelector('#availability-chart-eyebrow');
  if (availTitle) {
    availTitle.textContent = isFid ? 'Evolução do FID (Fator de Indisponibilidade)' : 'Evolução da Disponibilidade (%)';
  }
  if (availEyebrow) {
    const baseNote = dashboardData.availability?.mesBase ? ` · BASE ONS ${dashboardData.availability.mesBase}` : '';
    availEyebrow.textContent = `JANELA MÓVEL 60 MESES${baseNote}`;
  }

  renderAvailabilityChart(document.querySelector('#availability-chart'), dashboardData.availability, activeAvailabilityMode);

  const totalOutages = Number(dashboardData.outages?.total) || 0;
  const totalOutageHours = Number(dashboardData.outages?.totalHours) || 0;
  const outagePill = document.querySelector('#outages-count-pill');
  if (outagePill) {
    outagePill.textContent = totalOutages > 0
      ? `${totalOutages} ${totalOutages === 1 ? 'evento' : 'eventos'} · ${totalOutageHours.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} h`
      : '0 eventos';
  }

  const emptyEl = document.querySelector('#outages-empty');
  const chartsWrap = document.querySelector('#outages-charts-wrap');
  if (totalOutages === 0) {
    if (emptyEl) emptyEl.hidden = false;
    if (chartsWrap) chartsWrap.hidden = true;
  } else {
    if (emptyEl) emptyEl.hidden = true;
    if (chartsWrap) chartsWrap.hidden = false;
    renderSystemsChart(document.querySelector('#systems-chart'), dashboardData.outages.systems, totalOutages, totalOutageHours);
    renderCausesChart(document.querySelector('#causes-chart'), dashboardData.outages.causes, totalOutages, totalOutageHours);
  }
}

/** Registra eventos de navegação, filtros, alternância ID/FID e atualização. */
function bindInteractions(reload) {
  const plantSelect = document.querySelector('#plant-select');
  const periodSelector = document.querySelector('.uhe-period-selector');
  const periodToggle = document.querySelector('#period-selector-toggle');
  const periodInput = document.querySelector('#reference-date-input');
  const availabilityToggle = document.querySelector('#availability-mode-toggle');
  const generatorsSearch = document.querySelector('#generators-search');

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
      showToast(error.message || 'Não foi possível aplicar o período selecionado.', 'error');
    }
  };

  document.querySelector('#refresh-button').addEventListener('click', async () => {
    try { await reload(); }
    catch (error) { showToast(error.message || 'Não foi possível atualizar os dados.', 'error'); }
  });

  if (plantSelect) {
    plantSelect.addEventListener('change', async () => {
      const nextPlantId = plantSelect.value;
      if (!nextPlantId || nextPlantId === String(dashboardData?.meta?.id ?? '')) return;
      const previousUrl = window.location.href;
      const url = new URL(previousUrl);
      url.searchParams.set('plant', nextPlantId);
      window.history.pushState({}, '', url);
      setPeriodSelectorOpen(false);
      plantSelect.disabled = true;
      try {
        await reload();
      } catch (error) {
        window.history.replaceState({}, '', previousUrl);
        syncPlantSelector();
        showToast(error.message || 'Não foi possível carregar a usina selecionada.', 'error');
      } finally {
        plantSelect.disabled = false;
      }
    });
  }

  if (availabilityToggle) {
    availabilityToggle.addEventListener('click', (event) => {
      const button = event.target.closest('[data-mode]');
      if (!button) return;
      const mode = button.dataset.mode;
      if (mode === activeAvailabilityMode) return;
      activeAvailabilityMode = mode;
      availabilityToggle.querySelectorAll('[data-mode]').forEach((btn) => {
        const active = btn.dataset.mode === activeAvailabilityMode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
      renderCharts();
    });
  }

  if (generatorsSearch) {
    generatorsSearch.addEventListener('input', () => {
      unitFilterQuery = generatorsSearch.value;
      if (!dashboardData) return;
      renderGenerators(dashboardData.generators, dashboardData.generatorTotals);
      bindPageGanttTooltips();
    });
  }

  periodToggle.addEventListener('click', () => {
    setPeriodSelectorOpen(periodToggle.getAttribute('aria-expanded') !== 'true');
  });

  document.querySelector('#period-apply-button').addEventListener('click', async () => {
    if (!periodInput.value) {
      showToast('Selecione a data final do período.', 'warning');
      periodInput.focus();
      return;
    }
    if (periodInput.value > periodInput.max) {
      showToast('A data final não pode estar no futuro.', 'warning');
      periodInput.focus();
      return;
    }
    await changeReferenceDate(periodInput.value);
  });

  document.querySelector('#period-current-button').addEventListener('click', () => changeReferenceDate(null));

  document.addEventListener('click', (event) => {
    if (periodSelector && !periodSelector.contains(event.target)) setPeriodSelectorOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setPeriodSelectorOpen(false);
  });

  window.addEventListener('popstate', async () => {
    try { await reload(); }
    catch (error) { showToast(error.message || 'Não foi possível carregar a usina selecionada.', 'error'); }
  });

  window.addEventListener('themechange', renderCharts);

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(resizeCharts, 120);
  }, { passive: true });
}

/** Consulta a API, atualiza toda a interface e vincula os tooltips do padrão Gantt. */
async function loadDashboard() {
  const refreshIcon = document.querySelector('#refresh-button .local-icon, #refresh-button svg');
  if (refreshIcon) refreshIcon.style.animation = 'spin .8s linear infinite';
  try {
    dashboardData = await fetchDashboard();
    domTooltipRegistry.clear();
    renderMetadata(dashboardData.meta);
    void renderPlantPhoto(dashboardData.meta);
    renderKpis(dashboardData.kpis);
    renderProfile(dashboardData.profile);
    renderOperational(dashboardData.operational);
    renderGenerators(dashboardData.generators, dashboardData.generatorTotals);
    renderModernizations(dashboardData.modernizations);
    replaceLocalIcons();
    bindPageGanttTooltips();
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
      showToast('Dados atualizados.', 'success');
    });
  } catch (error) {
    console.error(error);
    showToast(error.message || 'Não foi possível carregar o dashboard.', 'error');
  }
}

init();
