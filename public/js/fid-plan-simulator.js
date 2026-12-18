import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261217-1';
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
  getPolosCatalog,
  getPlantsByPolo,
  evaluatePlanPlant,
  buildHorimetroRows
} from './fid-plan-model.mjs?v=20261217-2';

const projectionEndYear = 2036;

const state = {
  dados: null,
  mppConfig: null,
  selectedCegs: [],
  selectedYear: null,
  hdfMode: 'teifa_reserve',
  idRefModeOfficial: 'mme2022',
  aplicarExpurgosOfficial: true,
  includePchs: true,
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

function getColorForCeg(codCeg, idx = 0) {
  return getPlantColor(state.dados?.usinas || [], codCeg, idx);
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

function getSelectedPolos() {
  const set = new Set();
  for (const ceg of state.selectedCegs) {
    const u = (state.dados?.usinas || []).find((x) => x.cod_ceg === ceg);
    if (u?.polo) set.add(normalizePoloName(u.polo));
  }
  return [...set];
}

function togglePoloSelection(poloName) {
  const poloPlants = getPlantsByPolo(state.dados, poloName);
  if (!poloPlants.length) return;
  const poloCegs = poloPlants.map((u) => u.cod_ceg);
  const allPresent = poloCegs.every((c) => state.selectedCegs.includes(c));
  if (allPresent) {
    state.selectedCegs = state.selectedCegs.filter((c) => !poloCegs.includes(c));
  } else {
    for (const c of poloCegs) {
      if (!state.selectedCegs.includes(c)) state.selectedCegs.push(c);
    }
  }
  syncUrlAndRecompute();
}

function addPlant(codCeg) {
  if (!codCeg || state.selectedCegs.includes(codCeg)) return;
  state.selectedCegs.push(codCeg);
  syncUrlAndRecompute();
}

function removePlant(codCeg) {
  state.selectedCegs = state.selectedCegs.filter((c) => c !== codCeg);
  syncUrlAndRecompute();
}

function selectAllPlants() {
  state.selectedCegs = (state.dados?.usinas || []).map((u) => u.cod_ceg);
  syncUrlAndRecompute();
}

function clearAllPlants() {
  state.selectedCegs = [];
  syncUrlAndRecompute();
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
  for (const ceg of state.selectedCegs) {
    try {
      const ev = evaluatePlanPlant(state.dados, {
        codCeg: ceg,
        year: state.selectedYear,
        chartEndYear: projectionEndYear,
        hdfMode: state.hdfMode,
        aplicarExpurgosOfficial: state.aplicarExpurgosOfficial,
        idRefModeOfficial: state.idRefModeOfficial
      });
      results.push(ev);
    } catch (err) {
      warnings.push(err?.message || `Falha ao calcular projeção para ${ceg}.`);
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

function renderControls() {
  const yearSel = document.querySelector('#ps-year-select');
  const years = getAvailableYears();
  yearSel.replaceChildren(...years.map((y) => new Option(String(y), String(y))));
  yearSel.value = String(state.selectedYear);

  const countPill = document.querySelector('#ps-selected-pill');
  const n = state.selectedCegs.length;
  countPill.textContent = `${n} ${n === 1 ? 'UHE' : 'UHEs'} · ${state.selectedYear}`;

  // Polo buttons
  const poloCatalog = getPolosCatalog(state.dados);
  const poloMap = new Map(poloCatalog.map((p) => [p.polo, p]));
  document.querySelectorAll('#ps-polo-buttons .ps-polo-btn').forEach((btn) => {
    const pName = normalizePoloName(btn.dataset.polo);
    const info = poloMap.get(pName);
    const cegs = info?.cegs || [];
    btn.hidden = cegs.length === 0;
    const selectedCount = cegs.filter((c) => state.selectedCegs.includes(c)).length;
    btn.classList.toggle('is-active', cegs.length > 0 && selectedCount === cegs.length);
    btn.classList.toggle('is-partial', selectedCount > 0 && selectedCount < cegs.length);
    btn.title = cegs.length
      ? `${pName}: ${(info?.usinas || []).map((u) => u.usina).join(', ')}`
      : pName;
  });

  // Add plant select
  const addSel = document.querySelector('#ps-add-plant-select');
  const remaining = (state.dados?.usinas || []).filter((u) => !state.selectedCegs.includes(u.cod_ceg));
  addSel.replaceChildren(
    new Option(remaining.length ? '+ Adicionar UHE...' : 'Todas adicionadas', ''),
    ...remaining.map((u) => new Option(`${u.usina} (${shortPoloLabel(u.polo)})`, u.cod_ceg))
  );
  addSel.disabled = remaining.length === 0;

  // Selected plant cards
  const cardsEl = document.querySelector('#ps-plant-cards');
  if (!state.selectedCegs.length) {
    cardsEl.innerHTML = '<span class="ps-empty-inline">Selecione um polo acima ou adicione uma UHE para iniciar.</span>';
  } else {
    cardsEl.innerHTML = state.selectedCegs.map((ceg, idx) => {
      const u = (state.dados?.usinas || []).find((x) => x.cod_ceg === ceg);
      if (!u) return '';
      const color = getColorForCeg(ceg, idx);
      return `
        <div class="ps-plant-card" title="${escapeHtml(u.usina)} — ${escapeHtml(normalizePoloName(u.polo))}">
          <span class="ps-plant-dot" style="--plant-color:${escapeHtml(color)}"></span>
          <span class="ps-plant-name">${escapeHtml(u.usina)}</span>
          <button type="button" class="ps-plant-remove" data-remove-ceg="${escapeHtml(ceg)}" title="Remover ${escapeHtml(u.usina)}" aria-label="Remover ${escapeHtml(u.usina)}">×</button>
        </div>
      `;
    }).join('');
  }

  document.querySelector('#ps-hdf-mode').value = state.hdfMode;
  document.querySelector('#ps-idref-mode').value = state.idRefModeOfficial;
  document.querySelector('#ps-official-expurgos').checked = state.aplicarExpurgosOfficial;
  document.querySelector('#ps-include-pchs').checked = state.includePchs;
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
  const selectedPolos = getSelectedPolos();
  const pchToggleWrap = document.querySelector('#ps-pch-toggle-wrap');
  const hasChavantes = selectedPolos.includes('Polo Chavantes');
  if (pchToggleWrap) pchToggleWrap.hidden = !hasChavantes;

  if (!state.mppConfig) {
    piBadge.textContent = 'Horímetro SQL indisponível';
    tbody.innerHTML = '<tr><td colspan="14">Dados de horímetro (vPLAN_HORIMETROS) indisponíveis no momento.</td></tr>';
    return;
  }

  const { rows, piStats } = buildHorimetroRows({
    mppConfig: state.mppConfig,
    selectedCegs: state.selectedCegs,
    selectedPolos,
    includePchs: state.includePchs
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
  const hasPlants = state.selectedCegs.length > 0;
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
    const rmBtn = e.target.closest('[data-remove-ceg]');
    if (rmBtn) removePlant(rmBtn.dataset.removeCeg);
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

  document.querySelector('#ps-include-pchs')?.addEventListener('change', (e) => {
    state.includePchs = e.target.checked;
    renderHorimetroTable();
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
  if (cegParam && !state.selectedCegs.length && state.dados.usinas.some(({ cod_ceg }) => cod_ceg === cegParam)) {
    state.selectedCegs = [cegParam];
  }
  const poloParam = params.get('polo');
  if (!state.selectedCegs.length && poloParam) {
    const byPolo = getPlantsByPolo(state.dados, poloParam);
    state.selectedCegs = byPolo.map((u) => u.cod_ceg);
  }

  if (!state.selectedCegs.length) {
    // Carrega Polo Chavantes por padrão (ou o primeiro polo disponível no escopo RBAC)
    for (const p of PLAN_POLOS) {
      const list = getPlantsByPolo(state.dados, p);
      if (p === 'Polo Chavantes' && list.length) {
        state.selectedCegs = list.map((u) => u.cod_ceg);
        break;
      }
    }
    if (!state.selectedCegs.length) {
      const catalog = getPolosCatalog(state.dados);
      if (catalog.length) state.selectedCegs = catalog[0].cegs.slice();
      else state.selectedCegs = (state.dados?.usinas || []).slice(0, 4).map((u) => u.cod_ceg);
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
