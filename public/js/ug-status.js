import { initializeAuthenticatedPage, redirectToLogin, canAccess } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';
import {
  STATUS,
  ISSUES,
  filteredUnits,
  metrics,
  plantsFrom,
  plantSummary,
  buildDonutSegments
} from './ug-status-model.mjs?v=20261204-1';

const $ = (selector) => document.querySelector(selector);
const fmt = (value, digits = 1) => (
  value == null || !Number.isFinite(Number(value))
    ? '—'
    : Number(value).toLocaleString('pt-BR', { maximumFractionDigits: digits, minimumFractionDigits: digits === 2 ? 2 : 0 })
);
const pct = (value, digits = 1) => (value == null || !Number.isFinite(Number(value)) ? '—' : `${fmt(value * 100, digits)}%`);
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
));
const formatDateTime = (value) => (
  value == null
    ? '—'
    : new Date(typeof value === 'number' ? value * 1000 : value)
        .toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
);

const STATUS_COLORS = {
  operacao: '#10b981',
  parada: '#64748b',
  indefinido: '#eab308',
  invalidos: '#ef4444',
  sem_dados: '#94a3b8'
};

let data = null;
let timer;
let controller;
let loading = false;
let failures = 0;
let disposed = false;
let selectedCompareIds = new Set();
let initializedSelection = false;
let selectedPlantId = null;
let editingUnit = null;
let savingHours = false;
let transientNotice = '';
let transientNoticeTimer = null;

function canEditPlant(plantId) {
  return canAccess('ENGENHARIA', 'EDITAR_HORAS', plantId, 'FATOR_UTILIZACAO_UGS');
}

function showTransientNotice(message) {
  transientNotice = message;
  clearTimeout(transientNoticeTimer);
  const fb = $('#ug-feedback');
  if (fb) {
    fb.textContent = message;
    fb.classList.add('is-success');
    fb.hidden = false;
  }
  transientNoticeTimer = setTimeout(() => {
    transientNotice = '';
    if (fb) fb.classList.remove('is-success');
    renderConnection();
  }, 5000);
}

function filters() {
  return {
    complex: $('#ug-complex').value,
    plant: $('#ug-plant').value,
    status: $('#ug-state').value,
    search: $('#ug-search').value.trim()
  };
}

function updateSelectOptions(select, rows, title) {
  const before = select.value;
  const signature = JSON.stringify(rows);
  if (select.dataset.options === signature) return;
  select.replaceChildren(new Option(title, ''), ...rows.map((row) => new Option(row.label, row.value)));
  if (rows.some((row) => String(row.value) === before)) select.value = before;
  select.dataset.options = signature;
}

function renderFilters() {
  const plants = plantsFrom(data.units);
  updateSelectOptions(
    $('#ug-complex'),
    [...new Set(plants.map((p) => p.complex))].map((value) => ({ value, label: value })),
    'Todos os polos'
  );
  updateSelectOptions(
    $('#ug-plant'),
    plants
      .filter((p) => !$('#ug-complex').value || p.complex === $('#ug-complex').value)
      .map((p) => ({ value: p.id, label: p.name })),
    'Visão consolidada por UHE'
  );
  if (!initializedSelection && plants.length) {
    selectedCompareIds = new Set(plants.slice(0, 3).map((p) => String(p.id)));
    initializedSelection = true;
  }
  const signature = JSON.stringify(plants.map((p) => [p.id, p.name]));
  if ($('#ug-compare-options').dataset.options !== signature) {
    $('#ug-compare-options').innerHTML = plants
      .map((p) => `
        <label class="ug-compare-choice">
          <input type="checkbox" value="${esc(p.id)}"${selectedCompareIds.has(String(p.id)) ? ' checked' : ''} />
          <span>${esc(p.name)}</span>
        </label>
      `)
      .join('');
    $('#ug-compare-options').dataset.options = signature;
  }
}

function renderConnection() {
  if (!data) return;
  const stale = data.coveredUntil == null || Date.now() / 1000 - data.coveredUntil > data.staleAfter;
  const fresh = data.connection === 'live' && !stale && !data.sourceError && !failures;
  $('#ug-connection').textContent = fresh
    ? 'Coleta PI ativa'
    : data.coveredUntil == null
      ? 'Aguardando coleta PI'
      : 'Coleta desatualizada';
  $('#ug-connection').className = `ug-connection ${fresh ? 'is-live' : 'is-stale'}`;
  $('#ug-update').textContent = formatDateTime(data.coveredUntil);
  $('#ug-refresh-note').textContent = `Consulta a cada ${data.refreshSeconds} s · horários de Brasília`;

  const msg = failures
    ? 'Não foi possível atualizar. Os últimos valores continuam visíveis.'
    : data.sourceError || (fresh ? '' : 'Valores preservados até a última cobertura confirmada.');
  const fb = $('#ug-feedback');
  if (transientNotice && !failures && !data.sourceError) {
    fb.textContent = transientNotice;
    fb.classList.add('is-success');
    fb.hidden = false;
    return;
  }
  fb.classList.remove('is-success');
  fb.textContent = msg;
  fb.hidden = !msg;
}

function renderDonutSvg({ segments = [], centerMain = '—', centerSub = '', sizeClass = '', strokeWidth = 4.6, ratioValue = null, ratioColor = '#0077c2' }) {
  const segList = ratioValue != null
    ? buildDonutSegments([
        { key: 'val', count: Math.max(0, Math.min(1, ratioValue)), color: ratioColor },
        { key: 'rest', count: Math.max(0, 1 - Math.max(0, Math.min(1, ratioValue))), color: 'transparent' }
      ])
    : segments;

  // svg viewBox 0..40 => r = 15.9155 garante circunferência exata = 100
  const circles = segList
    .filter((s) => s.color !== 'transparent')
    .map((s) => `<circle class="ug-donut-seg" cx="20" cy="20" r="15.9155" stroke="${esc(s.color)}" stroke-width="${strokeWidth}" stroke-dasharray="${s.dasharray}" stroke-dashoffset="${s.dashoffset}" />`)
    .join('');

  return `
    <div class="ug-donut-wrap ${sizeClass}">
      <svg class="ug-donut-svg" viewBox="0 0 40 40" aria-hidden="true">
        <circle class="ug-donut-track" cx="20" cy="20" r="15.9155" stroke-width="${strokeWidth}" />
        ${circles}
      </svg>
      <div class="ug-donut-center">
        <strong>${esc(centerMain)}</strong>
        ${centerSub ? `<span>${esc(centerSub)}</span>` : ''}
      </div>
    </div>
  `;
}

function renderHero(units, uheCount) {
  const kpi = metrics(units);
  const opShare = kpi.total > 0 ? kpi.operating / kpi.total : null;
  const statusItems = [
    { key: 'operacao', label: 'Em operação', count: kpi.operating, color: STATUS_COLORS.operacao },
    { key: 'parada', label: 'Paradas', count: kpi.stopped, color: STATUS_COLORS.parada },
    { key: 'indefinido', label: 'Indefinidas', count: kpi.indefinido, color: STATUS_COLORS.indefinido },
    { key: 'invalidos', label: 'Dados inválidos', count: kpi.invalidos, color: STATUS_COLORS.invalidos },
    ...(kpi.sem_dados > 0 ? [{ key: 'sem_dados', label: 'Sem dados PI', count: kpi.sem_dados, color: STATUS_COLORS.sem_dados }] : [])
  ];
  const segments = buildDonutSegments(statusItems);

  const heroDonutCard = `
    <article class="ug-gauge-card">
      <div class="ug-gauge-card-head">
        <h3>Situação atual</h3>
        <span>${kpi.total} UGs · ${uheCount} UHEs</span>
      </div>
      <div class="ug-gauge-card-body">
        ${renderDonutSvg({
          segments,
          centerMain: pct(opShare, 2),
          centerSub: 'Em operação',
          strokeWidth: 4.4
        })}
        <div class="ug-legend-rows">
          ${statusItems.map((item) => `
            <div class="ug-legend-row">
              <span class="ug-legend-label"><i class="ug-legend-dot" style="background:${esc(item.color)}"></i><span>${esc(item.label)}</span></span>
              <span class="ug-legend-val">${item.count}</span>
            </div>
          `).join('')}
        </div>
      </div>
      <div class="ug-gauge-card-foot">
        <span>Distribuição das UGs exibidas por estado atual</span>
        <span>${kpi.measured} com coleta ativa</span>
      </div>
    </article>
  `;

  const factorCard = `
    <article class="ug-kpi-card">
      <div class="ug-kpi-top">
        <span class="ug-kpi-title">Fator de utilização global</span>
      </div>
      <div class="ug-kpi-inline">
        ${renderDonutSvg({
          ratioValue: kpi.factor,
          ratioColor: '#0077c2',
          centerMain: pct(kpi.factor, 1),
          centerSub: 'Frota',
          sizeClass: 'is-compact',
          strokeWidth: 4.5
        })}
        <div>
          <div class="ug-kpi-sub">Ponderado pelas horas totais desde MPP2/Mod.</div>
          <div class="ug-kpi-sub" style="margin-top:6px;"><strong>${kpi.factorCount}</strong> / ${kpi.total} UGs com referência</div>
        </div>
      </div>
    </article>
  `;

  const hoursCard = `
    <article class="ug-kpi-card">
      <div class="ug-kpi-top">
        <span class="ug-kpi-title">Horímetro médio / PI</span>
      </div>
      <div>
        <div class="ug-kpi-big">${kpi.avgHorimeter != null ? `${fmt(kpi.avgHorimeter, 0)} h` : '—'}</div>
        <div class="ug-kpi-sub" style="margin-top:4px;">Operação monitorada PI na sessão: <strong>${fmt(kpi.hours, 1)} h</strong></div>
      </div>
      <div class="ug-kpi-sub">Média de CHT_ATUAL das ${kpi.total} UGs exibidas</div>
    </article>
  `;

  const autoCard = `
    <article class="ug-kpi-card">
      <div class="ug-kpi-top">
        <span class="ug-kpi-title">Automação PI &amp; Horímetro</span>
      </div>
      <div>
        <div class="ug-kpi-big">${kpi.piActiveCount}<span style="font-size:1.1rem;font-weight:600;opacity:.65;"> / ${kpi.total}</span></div>
        <div class="ug-kpi-sub" style="margin-top:4px;">UGs atualizando via PI System em tempo real</div>
      </div>
      <div class="ug-kpi-sub">${kpi.autoCount} via Horímetro · ${kpi.pending} pendência(s)</div>
    </article>
  `;

  $('#ug-hero').innerHTML = `${heroDonutCard}<div class="ug-kpi-grid">${factorCard}${hoursCard}${autoCard}</div>`;
}

function renderPlantGaugeCard(plant) {
  const s = plantSummary(plant);
  const isSelected = String(selectedPlantId) === String(plant.id);
  const factorColor = s.factor == null ? '#94a3b8' : s.factor >= 0.75 ? '#10b981' : s.factor >= 0.5 ? '#0077c2' : '#d97706';

  return `
    <button type="button" class="ug-plant-card${isSelected ? ' is-selected' : ''}" data-select-plant="${esc(plant.id)}" aria-pressed="${String(isSelected)}">
      <div class="ug-plant-card-head">
        <div>
          <strong>${esc(plant.name)}</strong>
          ${plant.acronym ? `<span class="ug-plant-sigla">${esc(plant.acronym)}</span>` : ''}
        </div>
        <span class="ug-ugs-pill">${s.total} UGs</span>
      </div>
      <div class="ug-gauge-card-body">
        ${renderDonutSvg({
          ratioValue: s.factor,
          ratioColor: factorColor,
          centerMain: pct(s.factor, 1),
          centerSub: 'Fator UHE',
          sizeClass: 'is-compact',
          strokeWidth: 4.8
        })}
        <div class="ug-legend-rows">
          <div class="ug-legend-row">
            <span class="ug-legend-label"><i class="ug-legend-dot" style="background:${STATUS_COLORS.operacao}"></i><span>Em operação</span></span>
            <span class="ug-legend-val">${s.operating} / ${s.total}</span>
          </div>
          <div class="ug-legend-row">
            <span class="ug-legend-label"><i class="ug-legend-dot" style="background:${STATUS_COLORS.parada}"></i><span>Paradas</span></span>
            <span class="ug-legend-val">${s.stopped}</span>
          </div>
          <div class="ug-legend-row">
            <span class="ug-legend-label"><i class="ug-legend-dot" style="background:${STATUS_COLORS.indefinido}"></i><span>Indef. / Invál.</span></span>
            <span class="ug-legend-val">${s.indefinido + s.invalidos + s.sem_dados}</span>
          </div>
          <div class="ug-legend-row">
            <span class="ug-legend-label"><i class="ug-legend-dot" style="background:#0077c2"></i><span>Horímetro médio</span></span>
            <span class="ug-legend-val">${s.avgHorimeter != null ? `${fmt(s.avgHorimeter, 0)} h` : '—'}</span>
          </div>
        </div>
      </div>
      <div class="ug-plant-card-foot">
        <span>Modo: <strong>${esc(s.primarySource)}</strong></span>
        <span class="ug-plant-cta">${isSelected ? 'UGs abertas abaixo' : `Ver ${s.total} UGs →`}</span>
      </div>
    </button>
  `;
}

function renderUnitGaugeCard(unit) {
  const statusColor = STATUS_COLORS[unit.status] || STATUS_COLORS.sem_dados;
  const issueHtml = unit.factorIssue
    ? `<p class="ug-factor-warning">${esc(ISSUES[unit.factorIssue] || 'Revise a configuração.')}</p>`
    : '';

  const canEdit = canEditPlant(unit.plantId);
  const editBtnHtml = canEdit
    ? `<button type="button" class="ug-unit-edit-btn" data-edit-unit="${esc(unit.unitId)}" title="Ajustar horímetro e horas em operação manualmente">Ajustar horas</button>`
    : '';

  return `
    <article data-unit-id="${esc(unit.unitId)}" class="ug-unit-card ${esc(unit.status)}">
      <div class="ug-unit-top">
        <div class="ug-unit-name">
          <strong>${esc(unit.unitName)}</strong>
          <small>${esc(unit.plantName)}${unit.raw ? ` · ${esc(unit.raw)}` : ''}</small>
        </div>
        <span class="ug-state-badge">${esc(STATUS[unit.status] || STATUS.sem_dados)}</span>
      </div>
      <div class="ug-unit-gauge-row">
        ${renderDonutSvg({
          ratioValue: unit.factor,
          ratioColor: statusColor,
          centerMain: pct(unit.factor, 1),
          centerSub: esc(unit.factorSource || 'Manual'),
          sizeClass: 'is-mini',
          strokeWidth: 4.8
        })}
        <div class="ug-legend-rows">
          <div class="ug-legend-row">
            <span class="ug-legend-label"><span>Horímetro</span></span>
            <span class="ug-legend-val">${unit.horimeter != null ? `${fmt(unit.horimeter, 1)} h` : '—'}</span>
          </div>
          <div class="ug-legend-row">
            <span class="ug-legend-label"><span>Op. desde Ref.</span></span>
            <span class="ug-legend-val">${unit.operatingHours != null ? `${fmt(unit.operatingHours, 1)} h` : '—'}</span>
          </div>
          <div class="ug-legend-row">
            <span class="ug-legend-label"><span>Modo</span></span>
            <span class="ug-legend-val">${esc(unit.mode || 'MANUAL')}</span>
          </div>
        </div>
      </div>
      ${issueHtml}
      <div class="ug-unit-foot">
        <details class="ug-unit-details" data-unit-id="${esc(unit.unitId)}">
          <summary>Detalhes técnicos e tag PI ▾</summary>
          <dl>
            <dt>Referência MPP2/Mod.</dt><dd>${esc(unit.reference ? unit.reference.split('-').reverse().join('/') : 'Não cadastrada')}</dd>
            <dt>Horas desde referência</dt><dd>${fmt(unit.totalHours)} h</dd>
            <dt>Sessão PI (operação)</dt><dd>${fmt(unit.seconds ? unit.seconds.operacao / 3600 : null)} h</dd>
            <dt>Estado desde</dt><dd>${esc(formatDateTime(unit.stateSince))}</dd>
            <dt>Cobertura coleta</dt><dd>${esc(formatDateTime(unit.coveredUntil))}</dd>
            <dt>Tag PI</dt><dd>${esc(unit.tag || 'Sem associação')}</dd>
          </dl>
        </details>
        ${editBtnHtml}
      </div>
    </article>
  `;
}

function renderDetailSection(allFilteredUnits) {
  const f = filters();
  const activePlantFilter = f.plant || (selectedPlantId != null ? String(selectedPlantId) : '');
  const hasExplicitTrigger = Boolean(activePlantFilter || f.search || f.status);
  const section = $('#ug-detail-section');

  if (!hasExplicitTrigger) {
    section.hidden = true;
    $('#ug-detail-units').innerHTML = '';
    return;
  }

  const unitsToShow = activePlantFilter && !f.plant
    ? allFilteredUnits.filter((u) => String(u.plantId) === activePlantFilter)
    : allFilteredUnits;

  if (!unitsToShow.length) {
    section.hidden = false;
    $('#ug-detail-eyebrow').textContent = 'DETALHAMENTO POR UNIDADE GERADORA';
    $('#ug-detail-title').textContent = 'Nenhuma UG encontrada';
    $('#ug-detail-count').textContent = '0 UGs';
    $('#ug-detail-units').innerHTML = '<p class="ug-empty">Nenhuma unidade geradora corresponde ao filtro selecionado.</p>';
    return;
  }

  const plants = plantsFrom(unitsToShow);
  const title = plants.length === 1
    ? `Unidades Geradoras — ${plants[0].name}`
    : 'Unidades Geradoras filtradas';

  section.hidden = false;
  $('#ug-detail-eyebrow').textContent = plants.length === 1
    ? `${plants[0].complex} · ${plants[0].acronym || 'UHE'}`
    : 'RESULTADO DA SELEÇÃO';
  $('#ug-detail-title').textContent = title;
  $('#ug-detail-count').textContent = `${unitsToShow.length} UGs`;

  const openIds = new Set([...$('#ug-detail-units').querySelectorAll('details[open]')].map((el) => el.dataset.unitId));
  $('#ug-detail-units').innerHTML = unitsToShow.map(renderUnitGaugeCard).join('');
  $('#ug-detail-units').querySelectorAll('details[data-unit-id]').forEach((el) => {
    el.open = openIds.has(el.dataset.unitId);
  });
}

function renderComparison() {
  const plants = plantsFrom(data.units).filter((p) => selectedCompareIds.has(String(p.id)));
  $('#ug-compare-result').innerHTML = plants.length
    ? `
      <div class="ug-table-scroll">
        <table class="ug-comparison-table">
          <thead>
            <tr>
              <th scope="col">Usina</th>
              <th scope="col">Em operação / UGs</th>
              <th scope="col">Horímetro médio (h)</th>
              <th scope="col">Fator de utilização</th>
              <th scope="col">Pendências PI</th>
            </tr>
          </thead>
          <tbody>
            ${plants.map((plant) => {
              const kpi = metrics(plant.units);
              const barPct = kpi.factor != null ? Math.max(0, Math.min(100, kpi.factor * 100)) : 0;
              return `
                <tr>
                  <th scope="row">${esc(plant.name)}<small>${esc(plant.complex)}</small></th>
                  <td>${kpi.operating} / ${kpi.total}</td>
                  <td>${kpi.avgHorimeter != null ? `${fmt(kpi.avgHorimeter, 1)} h` : '—'}</td>
                  <td>
                    <strong>${pct(kpi.factor, 1)}</strong>
                    <div class="ug-progress-bar" aria-hidden="true"><div class="ug-progress-fill" style="width:${barPct.toFixed(1)}%"></div></div>
                    <small>${kpi.factorCount} / ${kpi.total} UGs com referência</small>
                  </td>
                  <td>${kpi.pending}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `
    : '<p class="ug-empty">Selecione as usinas para comparar.</p>';
}

function render() {
  if (!data) return;
  renderFilters();
  renderConnection();

  const f = filters();
  // Cards por UHE mantêm seleção visível quando usuário clicou no card (sem filtrar as outras UHEs se #ug-plant estiver vazio)
  const units = filteredUnits(data.units, f);
  const plants = plantsFrom(units);

  renderHero(units, plants.length);
  $('#ug-count').textContent = `${plants.length} UHEs · ${units.length} UGs`;

  const grouped = new Map();
  for (const plant of plants) {
    if (!grouped.has(plant.complex)) grouped.set(plant.complex, []);
    grouped.get(plant.complex).push(plant);
  }

  $('#ug-polos').innerHTML = [...grouped]
    .map(([complex, poloPlants]) => {
      const spanClass = poloPlants.length >= 4 ? 'ug-polo--full' : `ug-polo--${poloPlants.length}`;
      return `
        <section class="ug-polo ${spanClass}" data-plant-count="${poloPlants.length}">
          <h3 class="ug-polo-title">${esc(complex)} <span>${poloPlants.length} ${poloPlants.length === 1 ? 'usina' : 'usinas'}</span></h3>
          <div class="ug-plants-grid">
            ${poloPlants.map(renderPlantGaugeCard).join('')}
          </div>
        </section>
      `;
    })
    .join('') || '<p class="ug-empty">Nenhuma usina encontrada para os filtros selecionados.</p>';

  renderDetailSection(units);
  renderComparison();
}

function schedule() {
  clearTimeout(timer);
  if (disposed || document.hidden) return;
  const seconds = data?.refreshSeconds || 30;
  timer = setTimeout(load, Math.min(300000, seconds * 1000 * Math.pow(2, Math.min(failures, 3))));
}

async function load() {
  if (loading || disposed || document.hidden) return;
  loading = true;
  controller = new AbortController();
  const timeout = setTimeout(() => controller?.abort(), 15000);
  $('#ug-refresh').disabled = true;
  try {
    const response = await fetch('/api/ug-realtime', {
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store'
    });
    if (response.status === 401) {
      disposed = true;
      redirectToLogin();
      return;
    }
    if (response.status === 403) {
      disposed = true;
      throw new Error('Você não possui acesso a esta página.');
    }
    if (!response.ok) throw new Error('Não foi possível consultar os indicadores das UGs.');
    data = await response.json();
    failures = 0;
    render();
  } catch (error) {
    if (document.hidden) return;
    if (disposed) {
      const fb = $('#ug-feedback');
      fb.textContent = error.message;
      fb.hidden = false;
      return;
    }
    failures += 1;
    if (data) renderConnection();
    else {
      const fb = $('#ug-feedback');
      fb.textContent = error.message;
      fb.hidden = false;
    }
  } finally {
    clearTimeout(timeout);
    loading = false;
    $('#ug-refresh').disabled = false;
    schedule();
  }
}

async function init() {
  replaceLocalIcons();
  $('#menu-button')?.addEventListener('click', () => $('#sidebar').classList.toggle('open'));

  const navToggle = $('#ug-nav-toggle');
  const sidebarFilters = $('#ug-sidebar-filters');
  const isCompactRail = () => window.innerWidth > 720 && window.innerWidth <= 1080;
  const setFiltersOpen = (open) => {
    if (!navToggle || !sidebarFilters) return;
    sidebarFilters.hidden = !open;
    navToggle.setAttribute('aria-expanded', String(open));
    if (open && isCompactRail()) {
      const rect = navToggle.getBoundingClientRect();
      const baseTop = Math.max(12, Math.min(Math.round(rect.top), window.innerHeight - 340));
      sidebarFilters.style.setProperty('--ug-filters-top', `${baseTop}px`);
    }
  };
  if (isCompactRail()) setFiltersOpen(false);
  navToggle?.addEventListener('click', (event) => {
    event.preventDefault();
    setFiltersOpen(sidebarFilters.hidden);
  });
  document.addEventListener('click', (event) => {
    if (!isCompactRail() || !sidebarFilters || sidebarFilters.hidden) return;
    if (!sidebarFilters.contains(event.target) && !navToggle?.contains(event.target)) {
      setFiltersOpen(false);
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isCompactRail() && sidebarFilters && !sidebarFilters.hidden) {
      setFiltersOpen(false);
    }
  });
  $('#ug-complex').addEventListener('change', () => {
    $('#ug-plant').value = '';
    selectedPlantId = null;
    render();
  });
  $('#ug-plant').addEventListener('change', (e) => {
    selectedPlantId = e.target.value ? Number(e.target.value) : null;
    render();
  });
  $('#ug-state').addEventListener('change', render);
  $('#ug-search').addEventListener('input', render);

  $('#btn-ug-clear').addEventListener('click', () => {
    $('#ug-complex').value = '';
    $('#ug-plant').value = '';
    $('#ug-state').value = '';
    $('#ug-search').value = '';
    selectedPlantId = null;
    render();
  });

  $('#btn-ug-close-detail').addEventListener('click', () => {
    selectedPlantId = null;
    $('#ug-plant').value = '';
    $('#ug-state').value = '';
    $('#ug-search').value = '';
    render();
  });

function updateHoursPreview() {
  const preview = $('#ug-edit-factor-preview');
  const opInput = $('#ug-edit-operating');
  if (!preview || !editingUnit) return;
  const total = Number(editingUnit.totalHours);
  if (!Number.isFinite(total) || total <= 0 || opInput.disabled || opInput.value.trim() === '') {
    preview.hidden = true;
    return;
  }
  const op = Number(opInput.value);
  if (!Number.isFinite(op) || op < 0) {
    preview.hidden = true;
    return;
  }
  const exceeded = op > total + 0.01;
  const ratio = Math.max(0.0001, Math.min(1, op / total));
  preview.hidden = false;
  preview.className = `ug-hours-preview${exceeded ? ' is-error' : ''}`;
  preview.textContent = exceeded
    ? `Valor acima das horas totais desde a referência (${fmt(total, 2)} h).`
    : `Fator de utilização resultante: ${pct(ratio, 2)} (${fmt(op, 2)} h ÷ ${fmt(total, 2)} h)`;
}

function openHoursDialog(unitId) {
  const unit = data?.units?.find((row) => String(row.unitId) === String(unitId));
  if (!unit || !canEditPlant(unit.plantId)) return;
  editingUnit = unit;
  const dialog = $('#ug-hours-dialog');
  const horInput = $('#ug-edit-horimeter');
  const opInput = $('#ug-edit-operating');
  const opHelp = $('#ug-edit-operating-help');
  const statusEl = $('#ug-hours-status');

  $('#ug-hours-dialog-title').textContent = `${unit.unitName} — ${unit.plantName}`;
  const refLabel = unit.reference ? unit.reference.split('-').reverse().join('/') : 'Não cadastrada';
  const totalLabel = unit.totalHours != null ? `${fmt(unit.totalHours, 2)} h` : '—';
  $('#ug-hours-meta').innerHTML = `
    <span><strong>Modo:</strong> ${esc(unit.mode || 'MANUAL')}</span>
    <span><strong>Ref. MPP2/Mod.:</strong> ${esc(refLabel)}</span>
    <span><strong>Horas totais:</strong> ${esc(totalLabel)}</span>
  `;

  horInput.value = unit.horimeter != null && Number.isFinite(Number(unit.horimeter))
    ? Number(unit.horimeter).toFixed(2)
    : '';

  const hasTotal = Number.isFinite(Number(unit.totalHours)) && Number(unit.totalHours) > 0;
  opInput.disabled = !hasTotal;
  if (hasTotal) {
    opInput.max = String(Number(unit.totalHours).toFixed(2));
    opInput.value = unit.operatingHours != null && Number.isFinite(Number(unit.operatingHours))
      ? Number(unit.operatingHours).toFixed(2)
      : '';
    opHelp.textContent = `Máximo permitido: ${fmt(unit.totalHours, 2)} h. Recalcula o fator de utilização automaticamente.`;
  } else {
    opInput.removeAttribute('max');
    opInput.value = '';
    opHelp.textContent = 'Cadastre uma data de referência MPP2/Modernização para ajustar horas em operação.';
  }

  statusEl.hidden = true;
  statusEl.textContent = '';
  updateHoursPreview();
  if (!dialog.open) dialog.showModal();
  horInput.focus();
}

function closeHoursDialog() {
  if (savingHours) return;
  const dialog = $('#ug-hours-dialog');
  if (dialog?.open) dialog.close();
  editingUnit = null;
}

async function submitHoursAdjustment(event) {
  event.preventDefault();
  if (savingHours || !editingUnit) return;
  const horInput = $('#ug-edit-horimeter');
  const opInput = $('#ug-edit-operating');
  const statusEl = $('#ug-hours-status');
  const saveBtn = $('#btn-ug-hours-save');

  const payload = {};
  if (horInput.value.trim() !== '') {
    const val = Number(horInput.value);
    if (!Number.isFinite(val) || val < 0 || val > 2000000) {
      statusEl.textContent = 'Informe um horímetro válido (entre 0 e 2.000.000 h).';
      statusEl.hidden = false;
      horInput.focus();
      return;
    }
    payload.horimeter = val;
  }
  if (!opInput.disabled && opInput.value.trim() !== '') {
    const val = Number(opInput.value);
    const maxHours = Number(editingUnit.totalHours);
    if (!Number.isFinite(val) || val < 0) {
      statusEl.textContent = 'Informe um valor válido de horas em operação (>= 0).';
      statusEl.hidden = false;
      opInput.focus();
      return;
    }
    if (Number.isFinite(maxHours) && val > maxHours + 0.01) {
      statusEl.textContent = `Horas em operação não podem ultrapassar ${fmt(maxHours, 2)} h.`;
      statusEl.hidden = false;
      opInput.focus();
      return;
    }
    payload.operatingHours = val;
  }
  if (payload.horimeter === undefined && payload.operatingHours === undefined) {
    statusEl.textContent = 'Informe ao menos um valor de horas para salvar.';
    statusEl.hidden = false;
    return;
  }

  savingHours = true;
  saveBtn.disabled = true;
  saveBtn.textContent = 'Salvando...';
  statusEl.hidden = true;
  try {
    const response = await fetch(`/api/ug-realtime/units/${encodeURIComponent(editingUnit.unitId)}/hours`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload)
    });
    if (response.status === 401) {
      disposed = true;
      redirectToLogin();
      return;
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.error || 'Não foi possível salvar o ajuste manual de horas.');
    }
    if (result.item && data?.units) {
      const idx = data.units.findIndex((row) => String(row.unitId) === String(result.item.unitId));
      if (idx >= 0) data.units[idx] = result.item;
    }
    const label = `${editingUnit.unitName} (${editingUnit.plantName})`;
    savingHours = false;
    closeHoursDialog();
    render();
    showTransientNotice(`Horas ajustadas manualmente para ${label}.`);
  } catch (error) {
    statusEl.textContent = error.message || 'Erro ao salvar ajuste.';
    statusEl.hidden = false;
  } finally {
    savingHours = false;
    saveBtn.disabled = false;
    saveBtn.textContent = 'Salvar ajuste';
  }
}

  $('#ug-polos').addEventListener('click', (event) => {
    const card = event.target.closest('[data-select-plant]');
    if (!card) return;
    const id = Number(card.dataset.selectPlant);
    if (String(selectedPlantId) === String(id)) {
      selectedPlantId = null;
    } else {
      selectedPlantId = id;
      setTimeout(() => {
        $('#ug-detail-section')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 30);
    }
    render();
  });

  $('#ug-detail-units').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-edit-unit]');
    if (!btn) return;
    openHoursDialog(btn.dataset.editUnit);
  });

  $('#btn-ug-hours-close')?.addEventListener('click', closeHoursDialog);
  $('#btn-ug-hours-cancel')?.addEventListener('click', closeHoursDialog);
  $('#ug-hours-dialog')?.addEventListener('cancel', (event) => {
    if (savingHours) event.preventDefault();
    else editingUnit = null;
  });
  $('#ug-edit-operating')?.addEventListener('input', updateHoursPreview);
  $('#ug-hours-form')?.addEventListener('submit', submitHoursAdjustment);

  $('#ug-refresh').addEventListener('click', () => {
    clearTimeout(timer);
    void load();
  });
  $('#ug-compare-options').addEventListener('change', (event) => {
    if (event.target.type !== 'checkbox') return;
    if (event.target.checked) selectedCompareIds.add(event.target.value);
    else selectedCompareIds.delete(event.target.value);
    renderComparison();
  });

  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    if (document.hidden) controller?.abort();
    else void load();
  });
  window.addEventListener('pagehide', () => {
    disposed = true;
    clearTimeout(timer);
    controller?.abort();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      disposed = false;
      void load();
    }
  });

  try {
    await initializeAuthenticatedPage();
    await load();
  } catch (error) {
    const fb = $('#ug-feedback');
    fb.textContent = error.message;
    fb.hidden = false;
  }
}

void init();
