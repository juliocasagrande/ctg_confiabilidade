import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261230-eng-rbac';
import { replaceLocalIcons } from './icons.js';
import { formatDateBr } from './fid-scenario-model.mjs?v=20261204-5';
import { exportTableToPng } from './table-to-png.mjs?v=20261208-1';
import { getPlantColor } from './plant-colors.mjs';
import { bindScrollableGanttTooltip } from './gantt-controls.mjs?v=20261208-5';
import {
  PLAN_POLOS,
  MONTH_LABELS,
  normalizePoloName,
  shortPoloLabel,
  evaluatePlanPlant,
  buildHorimetroPlantsCatalog,
  buildHorimetroRows
} from './fid-plan-model.mjs?v=20261229-1';

const projectionEndYear = 2036;

const state = {
  dados: null,
  mppConfig: null,
  plantsCatalog: [],
  selectedPlantKeys: [],
  selectedUgsByPlant: new Map(),
  openUgMenuPlantKey: null,
  selectedYear: null,
  hdfMode: 'teifa_reserve',
  idRefModeOfficial: 'mme2022',
  aplicarExpurgosOfficial: true,
  horimetroSearch: '',
  evaluations: []
};

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');

function showBanner(text, variant = 'warning') {
  const el = document.querySelector('#ps-banner');
  if (!el) return;
  el.classList.remove('is-error', 'is-warning', 'is-success');
  if (!text) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = text;
  el.classList.add(`is-${variant}`);
}

function getPlantByKey(plantKey) {
  return state.plantsCatalog.find((p) => p.key === plantKey) || null;
}

function getSelectedPlants() {
  return state.selectedPlantKeys.map(getPlantByKey).filter(Boolean);
}

function getCatalogByPolo(poloName) {
  const target = normalizePoloName(poloName);
  if (!target) return [];
  return state.plantsCatalog.filter((p) => p.polo === target);
}

function getUnifiedPolosCatalog() {
  const grouped = new Map();
  for (const polo of PLAN_POLOS) {
    grouped.set(polo, []);
  }
  for (const p of state.plantsCatalog) {
    if (!p.polo) continue;
    if (!grouped.has(p.polo)) grouped.set(p.polo, []);
    grouped.get(p.polo).push(p);
  }
  return [...grouped.entries()]
    .filter(([, list]) => list.length > 0)
    .map(([polo, list]) => ({
      polo,
      label: shortPoloLabel(polo),
      usinas: list,
      keys: list.map((p) => p.key)
    }));
}

function getColorForPlant(plantKey, idx = 0) {
  const pseudoList = state.plantsCatalog.map((p) => ({ cod_ceg: p.key }));
  return getPlantColor(pseudoList, plantKey, idx);
}

function getSelectedUnitIdsForPlant(plant) {
  if (!plant?.units?.length) return [];
  const validIds = plant.units.map((u) => u.unitId);
  if (!state.selectedUgsByPlant.has(plant.key)) {
    return validIds;
  }
  const chosen = state.selectedUgsByPlant.get(plant.key);
  return validIds.filter((id) => chosen.has(id));
}

function getAllSelectedUnitIds() {
  const result = new Set();
  for (const plant of getSelectedPlants()) {
    for (const id of getSelectedUnitIdsForPlant(plant)) {
      result.add(id);
    }
  }
  return result;
}

function formatUgTriggerInfo(plant, selectedIds) {
  const total = plant.units.length;
  const count = selectedIds.length;
  if (count === 0) {
    return {
      label: `0/${total} ${total === 1 ? 'UG' : 'UGs'}`,
      stateClass: 'is-empty',
      title: `Nenhuma UG selecionada em ${plant.usina}`
    };
  }
  if (count === 1) {
    const unit = plant.units.find((u) => u.unitId === selectedIds[0]);
    const label = unit?.unitName || '1 UG';
    return {
      label,
      stateClass: total > 1 ? 'is-filtered' : '',
      title: total > 1 ? `Exibindo apenas ${label} de ${total} UGs` : `${label} selecionada`
    };
  }
  if (count === total) {
    return {
      label: 'Todas',
      stateClass: '',
      title: `Todas as ${total} UGs selecionadas`
    };
  }
  return {
    label: `${count}/${total} UGs`,
    stateClass: 'is-filtered',
    title: `${count} de ${total} UGs selecionadas`
  };
}

function defaultYearFromDados(dados) {
  const base = String(dados?.mes_base || '2026-10');
  const y = Number(base.slice(0, 4)) || new Date().getFullYear();
  const m = Number(base.slice(5, 7)) || 1;
  return m >= 10 ? y + 1 : y;
}

function getAvailableYears() {
  const baseYear = Number(String(state.dados?.mes_base || '2026-10').slice(0, 4));
  const minYear = Math.max(2024, baseYear - 2);
  const maxYear = Math.max(2034, baseYear + 8);
  const years = [];
  for (let y = minYear; y <= maxYear; y += 1) years.push(y);
  return years;
}

function togglePoloSelection(poloName) {
  const poloPlants = getCatalogByPolo(poloName);
  if (!poloPlants.length) return;
  const poloKeys = poloPlants.map((p) => p.key);
  const allPresent = poloKeys.every((k) => state.selectedPlantKeys.includes(k));
  if (allPresent) {
    state.selectedPlantKeys = state.selectedPlantKeys.filter((k) => !poloKeys.includes(k));
    for (const k of poloKeys) {
      state.selectedUgsByPlant.delete(k);
      if (state.openUgMenuPlantKey === k) state.openUgMenuPlantKey = null;
    }
  } else {
    for (const k of poloKeys) {
      if (!state.selectedPlantKeys.includes(k)) state.selectedPlantKeys.push(k);
    }
  }
  syncUrlAndRecompute();
}

function addPlant(plantKey) {
  if (!plantKey || state.selectedPlantKeys.includes(plantKey)) return;
  state.selectedPlantKeys.push(plantKey);
  syncUrlAndRecompute();
}

function removePlant(plantKey) {
  state.selectedPlantKeys = state.selectedPlantKeys.filter((k) => k !== plantKey);
  state.selectedUgsByPlant.delete(plantKey);
  if (state.openUgMenuPlantKey === plantKey) state.openUgMenuPlantKey = null;
  syncUrlAndRecompute();
}

function selectAllPlants() {
  state.selectedPlantKeys = state.plantsCatalog.map((p) => p.key);
  syncUrlAndRecompute();
}

function clearAllPlants() {
  state.selectedPlantKeys = [];
  state.selectedUgsByPlant.clear();
  state.openUgMenuPlantKey = null;
  syncUrlAndRecompute();
}

function closeUgMenu() {
  if (!state.openUgMenuPlantKey) return;
  state.openUgMenuPlantKey = null;
  renderPlantCards();
}

function toggleUgMenu(plantKey) {
  state.openUgMenuPlantKey = state.openUgMenuPlantKey === plantKey ? null : plantKey;
  renderPlantCards();
  if (state.openUgMenuPlantKey) {
    adjustOpenPopoverPosition();
  }
}

function adjustOpenPopoverPosition() {
  const popover = document.querySelector('#ps-plant-cards .ps-ug-popover');
  if (!popover) return;
  popover.classList.remove('is-align-right');
  const rect = popover.getBoundingClientRect();
  if (rect.right > window.innerWidth - 12) {
    popover.classList.add('is-align-right');
  }
}

function updatePlantUgTriggerDom(plant) {
  const card = [...document.querySelectorAll('#ps-plant-cards .ps-plant-card')]
    .find((el) => el.dataset.plantKey === plant.key);
  if (!card) return;
  const trigger = card.querySelector('.ps-ug-trigger');
  if (!trigger) return;
  const selectedIds = getSelectedUnitIdsForPlant(plant);
  const info = formatUgTriggerInfo(plant, selectedIds);
  const labelEl = trigger.querySelector('.ps-ug-trigger-label');
  if (labelEl) labelEl.textContent = info.label;
  trigger.title = info.title;
  trigger.classList.toggle('is-filtered', info.stateClass === 'is-filtered');
  trigger.classList.toggle('is-empty', info.stateClass === 'is-empty');
}

function togglePlantUg(plantKey, unitId, checked) {
  const plant = getPlantByKey(plantKey);
  if (!plant?.units?.length) return;
  const numId = Number(unitId);
  const currentSet = new Set(getSelectedUnitIdsForPlant(plant));
  if (checked) currentSet.add(numId);
  else currentSet.delete(numId);

  if (currentSet.size === plant.units.length) {
    state.selectedUgsByPlant.delete(plantKey);
  } else {
    state.selectedUgsByPlant.set(plantKey, currentSet);
  }
  updatePlantUgTriggerDom(plant);
  renderHorimetroTable();
}

function setAllPlantUgs(plantKey, selectAll) {
  const plant = getPlantByKey(plantKey);
  if (!plant?.units?.length) return;
  if (selectAll) {
    state.selectedUgsByPlant.delete(plantKey);
  } else {
    state.selectedUgsByPlant.set(plantKey, new Set());
  }
  const card = [...document.querySelectorAll('#ps-plant-cards .ps-plant-card')]
    .find((el) => el.dataset.plantKey === plantKey);
  if (card) {
    card.querySelectorAll('input[data-ug-unit-id]').forEach((cb) => {
      cb.checked = selectAll;
    });
  }
  updatePlantUgTriggerDom(plant);
  renderHorimetroTable();
}

function syncUrl() {
  const url = new URL(window.location.href);
  if (state.selectedYear) url.searchParams.set('year', String(state.selectedYear));
  url.searchParams.delete('scenario');
  url.searchParams.delete('scenarios');
  url.searchParams.delete('draft');
  window.history.replaceState(window.history.state, '', url);
}

function syncUrlAndRecompute() {
  syncUrl();
  evaluateAll();
  renderAll();
}

function evaluateAll() {
  const results = [];
  const warnings = [];
  for (const plant of getSelectedPlants()) {
    if (plant.isPch || !plant.cod_ceg) continue;
    try {
      const ev = evaluatePlanPlant(state.dados, {
        codCeg: plant.cod_ceg,
        year: state.selectedYear,
        chartEndYear: projectionEndYear,
        hdfMode: state.hdfMode,
        aplicarExpurgosOfficial: state.aplicarExpurgosOfficial,
        idRefModeOfficial: state.idRefModeOfficial
      });
      results.push(ev);
    } catch (err) {
      warnings.push(err?.message || `Falha ao calcular projeção para ${plant.usina}.`);
    }
  }
  state.evaluations = results;
  if (warnings.length) {
    showBanner(warnings[0], 'error');
  } else if (state.dados?.sql_aviso) {
    showBanner(state.dados.sql_aviso, 'warning');
  } else {
    showBanner('');
  }
}

function renderPlantCards() {
  const cardsEl = document.querySelector('#ps-plant-cards');
  if (!cardsEl) return;
  if (!state.selectedPlantKeys.length) {
    cardsEl.innerHTML = '<span class="ps-empty-inline">Selecione um polo acima ou adicione uma usina para iniciar.</span>';
    return;
  }

  cardsEl.innerHTML = state.selectedPlantKeys.map((plantKey, idx) => {
    const plant = getPlantByKey(plantKey);
    if (!plant) return '';
    const color = getColorForPlant(plantKey, idx);
    const hasUnits = plant.units.length > 0;
    const isOpen = hasUnits && state.openUgMenuPlantKey === plantKey;
    const selectedIds = hasUnits ? getSelectedUnitIdsForPlant(plant) : [];
    const selectedSet = new Set(selectedIds);
    const triggerInfo = hasUnits ? formatUgTriggerInfo(plant, selectedIds) : null;

    const ugSelectorHtml = hasUnits
      ? `
        <div class="ps-ug-selector">
          <button
            type="button"
            class="ps-ug-trigger ${triggerInfo.stateClass}"
            data-ug-toggle="${escapeHtml(plantKey)}"
            aria-haspopup="true"
            aria-expanded="${isOpen ? 'true' : 'false'}"
            title="${escapeHtml(triggerInfo.title)}"
          >
            <span class="ps-ug-trigger-label">${escapeHtml(triggerInfo.label)}</span>
            <svg class="ps-ug-caret" viewBox="0 0 12 12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5 6 7.5 9 4.5"/></svg>
          </button>
          ${isOpen ? `
            <div class="ps-ug-popover" role="dialog" aria-label="Selecionar UGs de ${escapeHtml(plant.usina)}">
              <div class="ps-ug-popover-head">
                <span class="ps-ug-popover-title">UGs (${plant.units.length})</span>
                <div class="ps-ug-popover-actions">
                  <button type="button" class="ps-ug-action-btn" data-ug-all="${escapeHtml(plantKey)}">Todas</button>
                  <button type="button" class="ps-ug-action-btn" data-ug-none="${escapeHtml(plantKey)}">Nenhuma</button>
                </div>
              </div>
              <div class="ps-ug-popover-list ${plant.units.length > 6 ? 'is-multi-col' : ''}">
                ${plant.units.map((u) => `
                  <label class="ps-ug-option">
                    <input
                      type="checkbox"
                      data-ug-plant="${escapeHtml(plantKey)}"
                      data-ug-unit-id="${u.unitId}"
                      ${selectedSet.has(u.unitId) ? 'checked' : ''}
                    />
                    <span>${escapeHtml(u.unitName)}</span>
                  </label>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      `
      : '';

    return `
      <div class="ps-plant-card ${isOpen ? 'is-ug-open' : ''}" data-plant-key="${escapeHtml(plantKey)}" title="${escapeHtml(plant.usina)}${plant.isPch ? ' (PCH)' : ''} — ${escapeHtml(plant.polo)}">
        <span class="ps-plant-dot" style="--plant-color:${escapeHtml(color)}"></span>
        <span class="ps-plant-name">${escapeHtml(plant.usina)}</span>
        ${plant.isPch ? '<span class="ps-plant-pch-tag">PCH</span>' : ''}
        ${ugSelectorHtml}
        <button type="button" class="ps-plant-remove" data-remove-key="${escapeHtml(plantKey)}" title="Remover ${escapeHtml(plant.usina)}" aria-label="Remover ${escapeHtml(plant.usina)}">×</button>
      </div>
    `;
  }).join('');
}

function renderControls() {
  const yearSel = document.querySelector('#ps-year-select');
  const years = getAvailableYears();
  yearSel.replaceChildren(...years.map((y) => new Option(String(y), String(y))));
  yearSel.value = String(state.selectedYear);

  const countPill = document.querySelector('#ps-selected-pill');
  const n = state.selectedPlantKeys.length;
  countPill.textContent = `${n} ${n === 1 ? 'usina' : 'usinas'} · ${state.selectedYear}`;

  // Polo buttons
  const poloCatalog = getUnifiedPolosCatalog();
  const poloMap = new Map(poloCatalog.map((p) => [p.polo, p]));
  document.querySelectorAll('#ps-polo-buttons .ps-polo-btn').forEach((btn) => {
    const pName = normalizePoloName(btn.dataset.polo);
    const info = poloMap.get(pName);
    const keys = info?.keys || [];
    btn.hidden = keys.length === 0;
    const selectedCount = keys.filter((k) => state.selectedPlantKeys.includes(k)).length;
    btn.classList.toggle('is-active', keys.length > 0 && selectedCount === keys.length);
    btn.classList.toggle('is-partial', selectedCount > 0 && selectedCount < keys.length);
    btn.title = keys.length
      ? `${pName}: ${(info?.usinas || []).map((u) => (u.isPch ? `${u.usina} (PCH)` : u.usina)).join(', ')}`
      : pName;
  });

  // Add plant select
  const addSel = document.querySelector('#ps-add-plant-select');
  const remaining = state.plantsCatalog.filter((p) => !state.selectedPlantKeys.includes(p.key));
  addSel.replaceChildren(
    new Option(remaining.length ? '+ Adicionar usina...' : 'Todas adicionadas', ''),
    ...remaining.map((p) => new Option(
      `${p.usina}${p.isPch ? ' · PCH' : ''} (${shortPoloLabel(p.polo)})`,
      p.key
    ))
  );
  addSel.disabled = remaining.length === 0;

  renderPlantCards();

  document.querySelector('#ps-hdf-mode').value = state.hdfMode;
  document.querySelector('#ps-idref-mode').value = state.idRefModeOfficial;
  document.querySelector('#ps-official-expurgos').checked = state.aplicarExpurgosOfficial;
}

function renderKpis() {
  const evals = state.evaluations;
  const totalHdp = evals.reduce((acc, ev) => acc + ev.hdpTable.total, 0);
  const totalExpurgo = evals.reduce((acc, ev) => acc + ev.hdpTable.expurgoTotal, 0);
  const totalHdf = evals.reduce((acc, ev) => acc + ev.hdfTable.total, 0);

  document.querySelector('#ps-kpi-hdp').textContent = `${fmtNum(totalHdp, 1)} h`;
  document.querySelector('#ps-kpi-hdp-sub').textContent = totalExpurgo > 0
    ? `${fmtNum(totalExpurgo, 1)} h expurgadas no ano ${state.selectedYear}`
    : `Soma das paradas programadas em ${state.selectedYear}`;

  document.querySelector('#ps-kpi-hdf').textContent = `${fmtNum(totalHdf, 1)} h`;
  document.querySelector('#ps-kpi-hdf-sub').textContent = state.hdfMode === 'teifa_reserve'
    ? 'Reserva TEIFa × HP (mín. 48 h/ano)'
    : 'Eventos forçados realizados';

  let worstId = null;
  let worstFid1 = null;
  for (const ev of evals) {
    for (const m of ev.monthlyMetrics) {
      if (m.fid_bruto !== null && (worstId === null || m.fid_bruto < worstId.fid)) {
        worstId = { usina: ev.usina, mes: m.mes, id: m.id_verificado, fid: m.fid_bruto };
      }
      if (m.tempo_fid1_meses !== null && (worstFid1 === null || m.tempo_fid1_meses < worstFid1.meses)) {
        worstFid1 = { usina: ev.usina, mes: m.mes, meses: m.tempo_fid1_meses };
      }
    }
  }

  const idCard = document.querySelector('#ps-kpi-id-card');
  idCard.classList.remove('is-ok', 'is-risk');
  if (worstId) {
    document.querySelector('#ps-kpi-id').textContent = `${fmtPct(worstId.id, 2)} · ${fmtNum(worstId.fid, 4)}`;
    document.querySelector('#ps-kpi-id-sub').textContent = `${worstId.usina} em ${MONTH_LABELS[Number(worstId.mes.slice(5, 7)) - 1]}/${state.selectedYear}`;
    idCard.classList.add(worstId.fid < 1 ? 'is-risk' : 'is-ok');
  } else {
    document.querySelector('#ps-kpi-id').textContent = '—';
    document.querySelector('#ps-kpi-id-sub').textContent = 'Sem janela completa de 60 meses';
  }

  const fid1Card = document.querySelector('#ps-kpi-fid1-card');
  fid1Card.classList.remove('is-ok', 'is-risk');
  if (worstFid1) {
    document.querySelector('#ps-kpi-fid1').textContent = `${fmtNum(worstFid1.meses, 2)} meses`;
    document.querySelector('#ps-kpi-fid1-sub').textContent = `${worstFid1.usina} em ${MONTH_LABELS[Number(worstFid1.mes.slice(5, 7)) - 1]}/${state.selectedYear}`;
    fid1Card.classList.add(worstFid1.meses < 0 ? 'is-risk' : 'is-ok');
  } else {
    document.querySelector('#ps-kpi-fid1').textContent = '—';
    document.querySelector('#ps-kpi-fid1-sub').textContent = '—';
  }
}

const MPP_TOOLTIP_ACCENT = {
  mpp0: '#6b9ac4',
  mpp1: '#7bb698',
  mpp2: '#a68fd1'
};

function formatDeltaDaysLabel(deltaDays) {
  if (deltaDays === null || deltaDays === undefined || !Number.isFinite(Number(deltaDays))) return '—';
  const d = Math.round(Number(deltaDays));
  if (d === 0) return 'Na data sugerida (0 dias)';
  const abs = Math.abs(d);
  const approxMonths = abs >= 45 ? ` (~${fmtNum(abs / 30.4375, 1)} meses)` : '';
  return d < 0
    ? `${fmtNum(abs, 0)} dias antes da sugestão${approxMonths}`
    : `${fmtNum(abs, 0)} dias após a sugestão${approxMonths}`;
}

function buildHorimetroMppTooltipContent(row, kindKey) {
  const mppMeta = row?.mppMeta;
  const info = mppMeta?.[kindKey];
  if (!info) return '';

  const factorSourceLabel = row.fatorOrigem === 'PI'
    ? 'PI System'
    : row.fatorOrigem === 'HORIMETRO'
      ? 'Horímetro (CHT)'
      : row.modoCalculo === 'PI'
        ? 'Manual · PI pend.'
        : 'Manual';

  const plannedSourceLabel = info.plannedDate ? 'Plano oficial' : 'Sem cadastro';

  let statusBadge = 'No prazo';
  if (!info.plannedDate && info.suggestedDate) {
    statusBadge = info.overdueDays > 0 ? 'Vencida (sem plano)' : 'Sugerida (sem plano)';
  } else if (info.overdueDays > 0) {
    statusBadge = 'Sugestão vencida';
  } else if (info.deltaDays !== null) {
    if (info.deltaDays > 30) statusBadge = 'Após sugestão';
    else if (info.deltaDays < -30) statusBadge = 'Adiantada';
    else statusBadge = 'Alinhada';
  }

  const zeroLabel = mppMeta.zeroDate
    ? `Marco zero (MPP2/MOD): ${formatDateBr(mppMeta.zeroDate)}`
    : 'Marco zero (MPP2/MOD): não registrado';

  const intervalLabel = info.usesFactor
    ? `${fmtNum(info.intervalHours, 0)} h ÷ ${fmtPct(row.fatorUtilizacao, 2)} = ${fmtNum(info.calendarIntervalHours, 0)} h (~${fmtNum(info.calendarIntervalHours / 8760, 1)} anos)`
    : `${fmtNum(info.limit, 1)} anos (${fmtNum(info.intervalHours, 0)} h · calendário fixo)`;

  const factorLabel = info.usesFactor
    ? `${fmtPct(row.fatorUtilizacao, 2)} <small>(${escapeHtml(factorSourceLabel)})</small>`
    : `Calendário fixo <small>(sem fator)</small>`;

  const sinceZeroLabel = mppMeta.anosDesdeZero != null
    ? `${fmtNum(mppMeta.anosDesdeZero, 1)} anos <small>(${fmtNum(mppMeta.horasDesdeZeroComFator, 1)} h equiv.)</small>`
    : '—';

  const cycleNote = kindKey === 'mpp0' && info.cycleStep != null
    ? `Marco ${info.cycleStep}× (${fmtNum(info.cycleStep * info.limit, 1)} anos desde MPP2/MOD)`
    : kindKey === 'mpp1' && info.hasMpp1AfterZero
      ? `MPP1 intermediária em ${formatDateBr(row.ultimaMpp1)} · próx. marco em ${fmtNum(info.targetHoursFromZero, 0)} h equiv.`
      : mppMeta.zeroDate
        ? `Alvo em ${fmtNum(info.targetHoursFromZero, 0)} h equiv. desde a última MPP2/MOD`
        : 'Sem data de última MPP2/MOD para ancoragem';

  const fmtMetric = (val) => {
    if (val === null || val === undefined || !Number.isFinite(Number(val))) return '—';
    return info.unitLabel === 'anos' ? `${fmtNum(val, 2)} anos` : `${fmtNum(val, 1)} h`;
  };

  const remainingLabel = info.remaining == null
    ? '—'
    : info.remaining >= 0
      ? fmtMetric(info.remaining)
      : `+${fmtMetric(Math.abs(info.remaining))}`;
  const remainingTitle = info.remaining != null && info.remaining < 0 ? 'Excedido' : 'Saldo';

  const comparisonValue = info.plannedDate && info.suggestedDate
    ? formatDeltaDaysLabel(info.deltaDays)
    : info.overdueDays > 0
      ? `Vencida há ${fmtNum(info.overdueDays, 0)} dias (~${fmtNum(info.overdueDays / 30.4375, 1)} meses)`
      : '—';

  const suggestedSubtitle = info.usesFactor ? 'Pelo fator' : 'Calendário fixo';

  return `
    <div class="gantt-tip-head">
      <strong class="gantt-tip-title">Próxima ${escapeHtml(info.kind)}</strong>
      <span class="gantt-tip-badge">${escapeHtml(statusBadge)}</span>
    </div>
    <div class="gantt-tip-sub">${escapeHtml(row.plantName)} / ${escapeHtml(row.unitName)} · ${escapeHtml(zeroLabel)}</div>

    <div class="ps-mpp-tip-compare">
      <div class="ps-mpp-tip-date-box">
        <span>Cadastrada · ${escapeHtml(plannedSourceLabel)}</span>
        <strong>${escapeHtml(info.plannedDate ? formatDateBr(info.plannedDate) : 'Não cadastrada')}</strong>
      </div>
      <div class="ps-mpp-tip-date-box is-suggested">
        <span>Sugerida · ${escapeHtml(suggestedSubtitle)}</span>
        <strong>${escapeHtml(info.suggestedDate ? formatDateBr(info.suggestedDate) : '—')}</strong>
      </div>
      <div class="ps-mpp-tip-delta">
        <span>Desvio</span>
        <strong>${escapeHtml(comparisonValue)}</strong>
      </div>
    </div>

    <div class="ps-mpp-tip-section">
      <div class="ps-mpp-tip-section-title">Parâmetros do cálculo</div>
      <div class="ps-mpp-tip-params">
        <div class="gantt-tip-kv">
          <span>Fator de utilização</span>
          <strong>${factorLabel}</strong>
        </div>
        <div class="gantt-tip-kv">
          <span>Desde última MPP2/MOD</span>
          <strong>${sinceZeroLabel}</strong>
        </div>
        <div class="gantt-tip-kv ps-mpp-tip-full">
          <span>Intervalo efetivo</span>
          <strong>${escapeHtml(intervalLabel)}</strong>
        </div>
      </div>
    </div>

    <div class="ps-mpp-tip-section">
      <div class="ps-mpp-tip-section-title">Consumo do ciclo atual</div>
      <div class="gantt-tip-hours">
        <div class="gantt-tip-hour-pill"><span>Acumulado</span><strong>${escapeHtml(fmtMetric(info.elapsed))}</strong></div>
        <div class="gantt-tip-hour-pill"><span>Limite</span><strong>${escapeHtml(fmtMetric(info.limit))}</strong></div>
        <div class="gantt-tip-hour-pill"><span>${escapeHtml(remainingTitle)}</span><strong>${escapeHtml(remainingLabel)}</strong></div>
      </div>
    </div>

    <div class="gantt-tip-obs"><strong>Referência:</strong> ${escapeHtml(cycleNote)}</div>
  `;
}

function renderHorimetroTable() {
  const tbody = document.querySelector('#ps-horimetro-tbody');
  const tableWrap = document.querySelector('.ps-horimetro-wrap') || tbody;
  const piBadge = document.querySelector('#ps-pi-status-badge');

  if (!state.mppConfig) {
    piBadge.textContent = 'Horímetro SQL indisponível';
    tbody.innerHTML = '<tr><td colspan="14">Dados de horímetro (vPLAN_HORIMETROS) indisponíveis no momento.</td></tr>';
    return;
  }

  const selectedPlants = getSelectedPlants();
  const selectedCegs = selectedPlants.filter((p) => !p.isPch && p.cod_ceg).map((p) => p.cod_ceg);
  const selectedPchPlantIds = selectedPlants.filter((p) => p.isPch && p.plantId != null).map((p) => p.plantId);
  const selectedUnitIds = getAllSelectedUnitIds();

  const { rows, piStats } = buildHorimetroRows({
    mppConfig: state.mppConfig,
    selectedCegs,
    selectedPchPlantIds,
    selectedUnitIds
  });

  if (piStats.piConfigured > 0) {
    piBadge.textContent = `PI System: ${piStats.piSynced}/${piStats.piConfigured} UGs sincronizadas`;
  } else {
    piBadge.textContent = `Fator PI: preparado (${piStats.total} UGs · modo atual manual/horímetro)`;
  }

  const term = state.horimetroSearch.trim().toLowerCase();
  const filtered = term
    ? rows.filter((r) => [r.polo, r.plantName, r.unitName, r.piTag, r.fatorOrigem]
        .some((v) => String(v || '').toLowerCase().includes(term)))
    : rows;

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="14">Nenhuma unidade geradora encontrada para os filtros atuais.</td></tr>';
    return;
  }

  tbody.innerHTML = filtered.map((r, idx) => {
    const factorTag = r.fatorOrigem === 'PI'
      ? '<span class="ps-factor-tag is-pi" title="Lido do PI System">PI</span>'
      : r.fatorOrigem === 'HORIMETRO'
        ? '<span class="ps-factor-tag is-horimetro" title="Calculado via Horímetro">CHT</span>'
        : r.modoCalculo === 'PI'
          ? '<span class="ps-factor-tag is-pi" title="Modo PI configurado; usando fallback manual enquanto aguarda sincronização PI">PI (pend.)</span>'
          : '<span class="ps-factor-tag" title="Fator configurado manualmente (preparado para PI)">Manual</span>';

    const mpp0Class = r.mpp0Severity === 'danger' ? 'is-severity-danger' : r.mpp0Severity === 'warning' ? 'is-severity-warning' : '';
    const mpp1Class = r.mpp1Severity === 'danger' ? 'is-severity-danger' : r.mpp1Severity === 'warning' ? 'is-severity-warning' : '';
    const mpp2Class = r.mpp2Severity === 'danger' ? 'is-severity-danger' : r.mpp2Severity === 'warning' ? 'is-severity-warning' : '';

    return `
      <tr>
        <td>${escapeHtml(r.polo || '—')}</td>
        <td><strong>${escapeHtml(r.plantName)}</strong>${r.isPch ? '<span class="ps-pch-pill">PCH</span>' : ''}</td>
        <td>${escapeHtml(r.unitName)}</td>
        <td>${r.horimetroAtual != null ? fmtNum(r.horimetroAtual, 1) : '—'}</td>
        <td><span class="ps-factor-cell">${factorTag}<span>${fmtPct(r.fatorUtilizacao, 2)}</span></span></td>
        <td class="ps-col-mpp0 ps-col-group-start">${formatDateBr(r.ultimaMpp0)}</td>
        <td class="ps-col-mpp0 ${mpp0Class}">${r.periodoDesdeUltMppAnos != null ? `${fmtNum(r.periodoDesdeUltMppAnos, 1)} anos` : '—'}</td>
        <td class="ps-col-mpp0 ps-mpp-next-cell" data-mpp-tip="${idx}|mpp0" tabindex="0"><span class="ps-mpp-next-date">${formatDateBr(r.proximaMpp0)}</span></td>
        <td class="ps-col-mpp1 ps-col-group-start">${formatDateBr(r.ultimaMpp1)}</td>
        <td class="ps-col-mpp1 ${mpp1Class}">${r.horasDesdeMpp1 != null ? fmtNum(r.horasDesdeMpp1, 1) : '—'}</td>
        <td class="ps-col-mpp1 ps-mpp-next-cell" data-mpp-tip="${idx}|mpp1" tabindex="0"><span class="ps-mpp-next-date">${formatDateBr(r.proximaMpp1)}</span></td>
        <td class="ps-col-mpp2 ps-col-group-start">${formatDateBr(r.ultimaMpp2Mod)}</td>
        <td class="ps-col-mpp2 ${mpp2Class}">${r.horasDesdeMpp2Mod != null ? fmtNum(r.horasDesdeMpp2Mod, 1) : '—'}</td>
        <td class="ps-col-mpp2 ps-mpp-next-cell" data-mpp-tip="${idx}|mpp2" tabindex="0"><span class="ps-mpp-next-date">${formatDateBr(r.proximaMpp2Mod)}</span></td>
      </tr>
    `;
  }).join('');

  bindScrollableGanttTooltip(tableWrap, '[data-mpp-tip]', (cell) => {
    const [rawIdx, kindKey] = String(cell.dataset.mppTip || '').split('|');
    const row = filtered[Number(rawIdx)];
    if (!row || !row.mppMeta?.[kindKey]) return null;
    return {
      accent: MPP_TOOLTIP_ACCENT[kindKey] || '#0066b3',
      content: () => buildHorimetroMppTooltipContent(row, kindKey)
    };
  });
}

function renderAll() {
  renderControls();
  const hasPlants = state.selectedPlantKeys.length > 0;
  document.querySelector('#ps-empty-state').hidden = hasPlants;
  document.querySelector('#ps-workspace').hidden = !hasPlants;
  if (!hasPlants) {
    return;
  }
  renderKpis();
  renderHorimetroTable();
}

function bindEvents() {
  document.querySelector('#ps-refresh')?.addEventListener('click', () => { void loadInitialData(); });

  document.querySelector('#ps-polo-buttons')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.ps-polo-btn');
    if (!btn) return;
    togglePoloSelection(btn.dataset.polo);
  });

  document.querySelector('#btn-ps-select-all')?.addEventListener('click', selectAllPlants);
  document.querySelector('#btn-ps-clear-plants')?.addEventListener('click', clearAllPlants);

  document.querySelector('#ps-add-plant-select')?.addEventListener('change', (e) => {
    const val = e.target.value;
    if (val) {
      addPlant(val);
      e.target.value = '';
    }
  });

  document.querySelector('#ps-plant-cards')?.addEventListener('click', (e) => {
    const rmBtn = e.target.closest('[data-remove-key]');
    if (rmBtn) {
      removePlant(rmBtn.dataset.removeKey);
      return;
    }
    const toggleBtn = e.target.closest('[data-ug-toggle]');
    if (toggleBtn) {
      e.stopPropagation();
      toggleUgMenu(toggleBtn.dataset.ugToggle);
      return;
    }
    const allBtn = e.target.closest('[data-ug-all]');
    if (allBtn) {
      e.stopPropagation();
      setAllPlantUgs(allBtn.dataset.ugAll, true);
      return;
    }
    const noneBtn = e.target.closest('[data-ug-none]');
    if (noneBtn) {
      e.stopPropagation();
      setAllPlantUgs(noneBtn.dataset.ugNone, false);
    }
  });

  document.querySelector('#ps-plant-cards')?.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-ug-unit-id]');
    if (!cb) return;
    togglePlantUg(cb.dataset.ugPlant, cb.dataset.ugUnitId, cb.checked);
  });

  document.addEventListener('click', (e) => {
    if (!state.openUgMenuPlantKey) return;
    if (!e.target.closest('.ps-ug-selector')) {
      closeUgMenu();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.openUgMenuPlantKey) {
      closeUgMenu();
    }
  });

  document.querySelector('#ps-year-select')?.addEventListener('change', (e) => {
    state.selectedYear = Number(e.target.value);
    syncUrlAndRecompute();
  });
  document.querySelector('#btn-ps-year-prev')?.addEventListener('click', () => {
    const years = getAvailableYears();
    const idx = years.indexOf(state.selectedYear);
    if (idx > 0) {
      state.selectedYear = years[idx - 1];
      syncUrlAndRecompute();
    }
  });
  document.querySelector('#btn-ps-year-next')?.addEventListener('click', () => {
    const years = getAvailableYears();
    const idx = years.indexOf(state.selectedYear);
    if (idx >= 0 && idx < years.length - 1) {
      state.selectedYear = years[idx + 1];
      syncUrlAndRecompute();
    }
  });

  document.querySelector('#ps-hdf-mode')?.addEventListener('change', (e) => {
    state.hdfMode = e.target.value;
    evaluateAll();
    renderAll();
  });
  document.querySelector('#ps-idref-mode')?.addEventListener('change', (e) => {
    state.idRefModeOfficial = e.target.value;
    evaluateAll();
    renderAll();
  });
  document.querySelector('#ps-official-expurgos')?.addEventListener('change', (e) => {
    state.aplicarExpurgosOfficial = e.target.checked;
    evaluateAll();
    renderAll();
  });

  document.querySelector('#ps-horimetro-search')?.addEventListener('input', (e) => {
    state.horimetroSearch = e.target.value;
    renderHorimetroTable();
  });

  document.querySelector('#btn-ps-horimetro-png')?.addEventListener('click', async () => {
    const btn = document.querySelector('#btn-ps-horimetro-png');
    const tableEl = document.querySelector('.ps-horimetro-table');
    if (!tableEl) return;
    if (btn) btn.disabled = true;
    try {
      await exportTableToPng({
        tableEl,
        subtitle: 'CONTADOR DE HORAS TRABALHADAS (CHT)',
        title: `Horímetro das Unidades Geradoras${state.selectedYear ? ` — ${state.selectedYear}` : ''}`,
        badge: document.querySelector('#ps-pi-status-badge')?.textContent?.trim() || '',
        omitSelectors: ['.ps-factor-tag'],
        legendItems: [
          { color: '#dc2626', label: 'Intervalo atingido / vencido (100%+)' },
          { color: '#d97706', label: 'Alerta preventivo (80%–99%)' },
          { color: '#6b9ac4', label: 'Grupo MPP0' },
          { color: '#7bb698', label: 'Grupo MPP1' },
          { color: '#a68fd1', label: 'Grupo MPP2 / MOD' }
        ],
        filename: `horimetro-unidades-${state.selectedYear || 'atual'}.png`
      });
    } catch (err) {
      showBanner(err?.message || 'Erro ao gerar imagem da tabela de horímetro.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  const themeObserver = new MutationObserver(() => {
    renderControls();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

function applyInitialSelectionFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const yearParam = Number(params.get('year'));
  const availableYears = getAvailableYears();
  if (Number.isInteger(yearParam) && availableYears.includes(yearParam)) {
    state.selectedYear = yearParam;
  } else if (!state.selectedYear) {
    state.selectedYear = defaultYearFromDados(state.dados);
  }

  const cegParam = params.get('ceg');
  if (cegParam && !state.selectedPlantKeys.length && state.plantsCatalog.some((p) => p.key === cegParam)) {
    state.selectedPlantKeys = [cegParam];
  }
  const poloParam = params.get('polo');
  if (!state.selectedPlantKeys.length && poloParam) {
    const byPolo = getCatalogByPolo(poloParam);
    state.selectedPlantKeys = byPolo.map((p) => p.key);
  }

  if (!state.selectedPlantKeys.length) {
    // Carrega Polo Chavantes por padrão (ou o primeiro polo disponível no escopo RBAC)
    for (const p of PLAN_POLOS) {
      const list = getCatalogByPolo(p);
      if (p === 'Polo Chavantes' && list.length) {
        state.selectedPlantKeys = list.map((u) => u.key);
        break;
      }
    }
    if (!state.selectedPlantKeys.length) {
      const catalog = getUnifiedPolosCatalog();
      if (catalog.length) state.selectedPlantKeys = catalog[0].keys.slice();
      else state.selectedPlantKeys = state.plantsCatalog.slice(0, 4).map((p) => p.key);
    }
  }
}

async function loadInitialData() {
  try {
    const [dados, mppConfig] = await Promise.all([
      getJson('/api/planning/horimetro'),
      getJson('/api/mpp-scheduler/context').catch(() => null)
    ]);

    state.dados = dados;
    state.mppConfig = mppConfig;
    state.plantsCatalog = buildHorimetroPlantsCatalog(dados, mppConfig);

    document.querySelector('#ps-ons-base').textContent = dados?.mes_base || '—';

    applyInitialSelectionFromUrl();
    syncUrlAndRecompute();
  } catch (err) {
    showBanner(err?.message || 'Erro ao carregar dados do Horímetro UGs.', 'error');
  }
}

async function bootstrap() {
  replaceLocalIcons();
  await initializeAuthenticatedPage();
  bindEvents();
  await loadInitialData();
}

void bootstrap();
