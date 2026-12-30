import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261230-eng-rbac';
import { replaceLocalIcons } from './icons.js';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import { exportTableToPng } from './table-to-png.mjs?v=20261208-1';
import { getPlantColor } from './plant-colors.mjs';
import { moverMes } from './fid-engine.mjs?v=20261215-1';
import { buildPlantRateReferenceSeries, buildPlantIdReferenceSeries } from './plant-rate-references.mjs?v=20261218-3';
import { buildEffectiveForecastContext, isMonthAffectedBySnapshot } from './forecast-sager-overlay.mjs';
import { createForecastSagerController, formatCompetenceLabel, formatCutoffShort } from './forecast-sager.mjs?v=20261229-inspection';
import {
  MONTH_LABELS,
  getPolosCatalog,
  computeHistoricalWindowMetrics,
  evaluatePlanPlant,
  evaluateAvailabilityTargets,
  consolidateAvailabilityTargets
} from './fid-plan-model.mjs?v=20261218-3';

const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
const goals = ['80%', '100%', '120%'];
const GOAL_CLASS = { '80%': 'forecast-goal-80', '100%': 'forecast-goal-100', '120%': 'forecast-goal-120' };
const yearSelect = document.querySelector('#forecast-year');
const formatter = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 6, maximumFractionDigits: 6 });

const TABLE_TABS = {
  fid: {
    eyebrow: 'FATOR DO ÍNDICE DE DISPONIBILIDADE (ID / ID REF)',
    title: (year) => `FID — ${year}`
  },
  id: {
    eyebrow: 'JANELA MÓVEL 60 MESES',
    title: (year) => `ID — ${year}`
  },
  hdp: {
    eyebrow: 'INDISPONIBILIDADE PROGRAMADA POR MÊS',
    title: (year) => `Horas de Desligamento Programado (HDP) — ${year}`
  },
  hdf: {
    eyebrow: 'INDISPONIBILIDADE FORÇADA DO PLANO DE MANUTENÇÃO',
    title: (year) => `Horas de Desligamento Forçado (HDF) — ${year}`
  }
};

const RESET_Y_ICON_PATH = 'path://M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z';
const TARGET_RULE_LABELS = { 120: 'Plano oficial', 100: 'HDP +10%', 80: 'HDP +20%' };
const chartStartYearSelect = document.querySelector('#ps-chart-start-year');
const chartEndYearSelect = document.querySelector('#ps-chart-end-year');
const projectionEndYear = chartEndYearSelect
  ? Math.max(2036, ...Array.from(chartEndYearSelect.options, (option) => Number(option.value)).filter(Number.isFinite))
  : 2036;

const chartState = {
  dados: null,
  selectedYear: null,
  plantOrderIds: [],
  chartMinYear: 2006,
  chartMaxYear: projectionEndYear,
  chartStartYear: chartStartYearSelect ? Number(chartStartYearSelect.value) : null,
  chartEndYear: chartEndYearSelect ? Number(chartEndYearSelect.value) : 2032,
  chartRangeCustomized: false,
  hdfMode: 'scenario_only',
  idRefModeOfficial: 'mme2022',
  aplicarExpurgosOfficial: true,
  chartMode: 'id',
  chartPlantCegs: undefined,
  chartGranularity: 'monthly',
  chartLabels: true,
  targetsChartLabels: false,
  chartFid1: null,
  fidExpandedPlants: new Set(),
  idExpandedPlants: new Set(),
  hdpExpandedCegs: new Set(),
  hdfExpandedCegs: new Set(),
  evaluations: [],
  availabilityTargets: null,
  availabilityTargetsKey: null
};

const DEFAULT_TABLE_TAB = 'id';
let activeTableTab = DEFAULT_TABLE_TAB;
let lastForecastData = null;
let officialForecastData = null;
let officialChartData = null;
let activeSagerSnapshot = null;
let overlayRevision = 'official';
let isRecomputingOverlay = false;
let sagerController = null;
let requestId = 0;
let chartRequestId = 0;

function getSagerTooltipNote(ym) {
  if (!activeSagerSnapshot || !ym) return '';
  if (!isMonthAffectedBySnapshot(ym, activeSagerSnapshot.month)) return '';
  const comp = formatCompetenceLabel(activeSagerSnapshot.month);
  const cutoff = formatCutoffShort(activeSagerSnapshot.cutoff);
  return `SAGER — simulação (${comp} · corte ${cutoff})`;
}

function isPlantCoveredBySager(codCeg, plantId = null) {
  if (!activeSagerSnapshot) return false;
  if (codCeg && activeSagerSnapshot.mensal?.some((m) => m.cod_ceg === codCeg)) return true;
  if (plantId != null && activeSagerSnapshot.mensal?.some((m) => Number(m.plantId) === Number(plantId))) return true;
  return false;
}

function applyEffectiveStateAndRender() {
  isRecomputingOverlay = true;
  try {
    const ctx = buildEffectiveForecastContext({
      officialForecastData,
      officialChartData,
      snapshot: activeSagerSnapshot
    });
    overlayRevision = ctx.revision;
    chartState.dados = ctx.effectiveChartData;
    lastForecastData = ctx.effectiveForecastData;
    chartState.availabilityTargets = null;
    chartState.availabilityTargetsKey = null;

    if (chartState.dados) {
      evaluateCharts();
      syncDefaultChartYearRange();
      renderMatrixTables();
      syncTableCardView();
      renderChartSection();
    } else if (lastForecastData) {
      ['fid', 'id'].forEach((key) => renderCard(key, lastForecastData));
    }
  } finally {
    isRecomputingOverlay = false;
  }
}

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');

const METRIC_CHARTS = {
  id: {
    title: 'ID',
    eyebrow: 'ÍNDICE DE DISPONIBILIDADE · JANELA MÓVEL DE 60 MESES',
    field: 'id_verificado',
    axisName: 'ID (%)',
    format: (value) => fmtPct(value, 4)
  },
  fid: {
    title: 'FID',
    eyebrow: 'FATOR DO ÍNDICE DE DISPONIBILIDADE (ID / ID REF)',
    field: 'fid_bruto',
    axisName: 'FID',
    format: (value) => fmtNum(value, 6)
  }
};

/** Formata o valor na escala original, preservando zero e distinguindo valores ausentes. */
function formatValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  const number = Number(value);
  return Number.isFinite(number) ? formatter.format(number) : '—';
}

function formatAvailabilityValue(key, value, { isGoal = false } = {}) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  const numeric = Number(value);
  if (key === 'id') {
    return fmtPct(Math.abs(numeric) > 1.5 ? numeric / 100 : numeric, isGoal ? 2 : 4);
  }
  return formatValue(numeric);
}

function syncTableCardView() {
  const year = chartState.selectedYear || yearSelect?.value || '—';
  const tab = Object.hasOwn(TABLE_TABS, activeTableTab) ? activeTableTab : DEFAULT_TABLE_TAB;
  activeTableTab = tab;
  const meta = TABLE_TABS[tab];
  const eyebrow = document.querySelector('#forecast-table-eyebrow');
  const title = document.querySelector('#forecast-table-title');
  if (eyebrow) eyebrow.textContent = meta.eyebrow;
  if (title) title.textContent = meta.title(year);

  document.querySelectorAll('#forecast-table-tab .sim-seg').forEach((btn) => {
    const active = btn.dataset.forecastTab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  Object.keys(TABLE_TABS).forEach((key) => {
    const pane = document.querySelector(`#forecast-panel-${key}`);
    if (pane) pane.hidden = key !== tab;
  });
}

function renderHoursMatrix({ tbodySelector, keyField, expandedSet }) {
  const tbody = document.querySelector(tbodySelector);
  if (!tbody) return;

  const allEvaluations = chartState.evaluations;
  const selectedYear = chartState.selectedYear;
  const baseYear = Number(chartState.dados?.mes_base.slice(0, 4));
  const hasHistory = chartState.dados && selectedYear < baseYear;
  const historicalCegs = hasHistory
    ? new Set(chartState.dados.mensal.filter((row) => row.mes_valido && row.mes.startsWith(`${selectedYear}-`))
      .map((row) => row.cod_ceg))
    : null;
  const evals = historicalCegs
    ? allEvaluations.filter((ev) => historicalCegs.has(ev.cod_ceg))
    : allEvaluations;
  if (!evals.length) {
    const message = chartState.dados ? 'Nenhum registro encontrado para este ano.' : 'Carregando dados...';
    tbody.innerHTML = `<tr><td colspan="14">${message}</td></tr>`;
    return;
  }

  const projectedMonths = evals[0].monthlyMetrics.map((month) => !month.isHistorical);
  const projectedTotalClass = projectedMonths.some(Boolean) ? ' forecast-projected' : '';
  const grandMonths = Array(12).fill(0);
  let grandTotal = 0;
  for (const ev of evals) {
    const tbl = ev[keyField];
    for (let i = 0; i < 12; i += 1) grandMonths[i] += tbl.months[i] || 0;
    grandTotal += tbl.total || 0;
  }

  const renderCells = (arr, total, { codCeg = null, isCtg = false } = {}) => arr.map((v, index) => {
    const val = Number(v) || 0;
    const valueClass = val === 0 ? 'ps-cell-zero' : 'ps-cell-nonzero';
    const projectedClass = projectedMonths[index] ? ' forecast-projected' : '';
    const ym = `${selectedYear}-${String(index + 1).padStart(2, '0')}`;
    const isSagerMonth = Boolean(activeSagerSnapshot && ym === activeSagerSnapshot.month && (isCtg || isPlantCoveredBySager(codCeg)));
    const sagerClass = isSagerMonth ? ' forecast-sager-simulated' : '';
    const titleAttr = isSagerMonth ? ` title="${escapeHtml(getSagerTooltipNote(ym))}"` : '';
    return `<td class="${valueClass}${projectedClass}${sagerClass}"${titleAttr}>${fmtNum(val, 1)}</td>`;
  }).join('') + `<td class="ps-col-total${projectedTotalClass}"><strong>${fmtNum(total, 1)}</strong></td>`;

  const rowsHtml = [];
  for (const ev of evals) {
    const tbl = ev[keyField];
    const expanded = expandedSet.has(ev.cod_ceg);
    rowsHtml.push(`
      <tr class="ps-row-plant">
        <th scope="row">
          <button type="button" class="ps-tree-toggle" data-toggle-tree="${escapeHtml(keyField)}" data-ceg="${escapeHtml(ev.cod_ceg)}" aria-expanded="${expanded}">
            <span class="ps-tree-caret" aria-hidden="true">${expanded ? '−' : '+'}</span>
            <span>${escapeHtml(ev.usina)}</span>
          </button>
        </th>
        ${renderCells(tbl.months, tbl.total, { codCeg: ev.cod_ceg })}
      </tr>
    `);

    if (expanded) {
      for (const ug of tbl.units) {
        rowsHtml.push(`
          <tr class="ps-row-unit">
            <th scope="row">${escapeHtml(ug.unitName)}</th>
            ${renderCells(ug.months, ug.total, { codCeg: ev.cod_ceg })}
          </tr>
        `);
      }
    }
  }

  if (evals.length === allEvaluations.length) {
    rowsHtml.push(`
      <tr class="ps-row-year forecast-row-ctg">
        <th scope="row">CTG Brasil</th>
        ${renderCells(grandMonths, grandTotal, { isCtg: true })}
      </tr>
    `);
  }

  tbody.innerHTML = rowsHtml.join('');
}

function renderMatrixTables() {
  renderHoursMatrix({
    tbodySelector: '#ps-hdp-tbody',
    keyField: 'hdpTable',
    expandedSet: chartState.hdpExpandedCegs
  });
  renderHoursMatrix({
    tbodySelector: '#ps-hdf-tbody',
    keyField: 'hdfTable',
    expandedSet: chartState.hdfExpandedCegs
  });
  if (lastForecastData) {
    renderCard('fid', lastForecastData);
    renderCard('id', lastForecastData);
  }
}

function getGoalClassName(column) {
  if (!goals.includes(column)) return '';
  return `forecast-goal ${GOAL_CLASS[column]}${column === '80%' ? ' forecast-first-goal' : ''}`;
}

function setAvailabilityCell(cell, key, column, value, isProjected, sagerNote = '') {
  cell.textContent = formatAvailabilityValue(key, value, { isGoal: goals.includes(column) });
  cell.className = getGoalClassName(column);
  if (isProjected && cell.textContent !== '—') cell.classList.add('forecast-projected');
  if (sagerNote && cell.textContent !== '—') {
    cell.classList.add('forecast-sager-simulated');
    cell.title = sagerNote;
  }
}

function findEvaluationForForecastItem(item) {
  const plantId = Number(item?.UHE_ID);
  const sigla = String(item?.UHE_SIGLA || '').trim().toUpperCase();
  return chartState.evaluations.find((ev) => (
    (Number.isFinite(plantId) && Number(ev.plantId) === plantId)
    || (sigla && String(ev.sigla || '').trim().toUpperCase() === sigla)
  )) || null;
}

/** Exibe usinas, meses e metas com expansão por UG e linha consolidada CTG Brasil. */
function renderCard(key, data) {
  const table = document.querySelector(`#forecast-${key}-table`);
  if (!table) return;
  const expandedSet = key === 'id' ? chartState.idExpandedPlants : chartState.fidExpandedPlants;
  const projectedMonths = new Set(data.projectedMonths);
  const useProjectedGoals = Number(data.year) > Number(data.currentYear);
  const isProjectedColumn = (column) => goals.includes(column) ? useProjectedGoals : projectedMonths.has(column);
  const projectedGoals = useProjectedGoals && chartState.selectedYear === Number(data.year)
    ? new Map(getAvailabilityTargets().map((entry) => [entry.codCeg, entry.targets]))
    : new Map();
  const targetField = key === 'id' ? 'monthly' : 'fidMonthly';
  const cellValue = (item, column, codCeg) => {
    if (!useProjectedGoals || !goals.includes(column)) return item[column];
    const level = Number.parseInt(column, 10);
    const target = projectedGoals.get(codCeg)?.find((entry) => entry.level === level);
    return target?.[targetField]?.[11];
  };
  const columns = ['UHE', ...months, ...goals];
  const head = document.createElement('tr');
  columns.forEach((column, index) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = index === 0 ? 'UHE / UG' : (goals.includes(column) ? `Meta ${column}` : column);
    const goalCls = getGoalClassName(column);
    if (goalCls) {
      cell.className = goalCls;
      if (useProjectedGoals) cell.title = `Projeção de dezembro · ${TARGET_RULE_LABELS[Number.parseInt(column, 10)]}`;
    }
    head.append(cell);
  });
  table.tHead.replaceChildren(head);

  const rows = [];
  for (const item of (data[key] || [])) {
    const ev = findEvaluationForForecastItem(item);
    const units = ev?.unitMetrics || [];
    const plantName = ev?.usina || item.UHE?.trim() || item.UHE_SIGLA || '—';
    const plantKey = String(item.UHE_ID ?? item.UHE_SIGLA ?? '');
    const expanded = units.length > 0 && expandedSet.has(plantKey);

    const row = document.createElement('tr');
    row.className = 'ps-row-plant';
    columns.forEach((column, index) => {
      const cell = document.createElement(index === 0 ? 'th' : 'td');
      if (index === 0) {
        cell.scope = 'row';
        if (units.length) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ps-tree-toggle';
          btn.dataset.toggleForecastTree = key;
          btn.dataset.plantKey = plantKey;
          btn.setAttribute('aria-expanded', String(expanded));
          const caret = document.createElement('span');
          caret.className = 'ps-tree-caret';
          caret.setAttribute('aria-hidden', 'true');
          caret.textContent = expanded ? '−' : '+';
          const label = document.createElement('span');
          label.textContent = plantName;
          btn.append(caret, label);
          cell.append(btn);
        } else {
          cell.textContent = plantName;
        }
      } else {
        const monthIdx = months.indexOf(column);
        const ym = monthIdx >= 0 ? `${data.year}-${String(monthIdx + 1).padStart(2, '0')}` : '';
        const sagerNote = ym && isPlantCoveredBySager(ev?.cod_ceg, item.UHE_ID) ? getSagerTooltipNote(ym) : '';
        setAvailabilityCell(cell, key, column, cellValue(item, column, ev?.cod_ceg), isProjectedColumn(column), sagerNote);
      }
      row.append(cell);
    });
    rows.push(row);

    if (expanded) {
      for (const ug of units) {
        const ugRow = document.createElement('tr');
        ugRow.className = 'ps-row-unit';
        const metricMonths = key === 'id' ? ug.idMonths : ug.fidMonths;
        columns.forEach((column, index) => {
          const cell = document.createElement(index === 0 ? 'th' : 'td');
          if (index === 0) {
            cell.scope = 'row';
            cell.textContent = ug.unitName;
          } else {
            const isProjected = ev.monthlyMetrics?.[index - 1]?.isHistorical === false;
            const monthIdx = months.indexOf(column);
            const ym = monthIdx >= 0 ? `${data.year}-${String(monthIdx + 1).padStart(2, '0')}` : '';
            const sagerNote = ym && isPlantCoveredBySager(ev?.cod_ceg, item.UHE_ID) ? getSagerTooltipNote(ym) : '';
            setAvailabilityCell(cell, key, column, metricMonths[index - 1], isProjected, sagerNote);
          }
          ugRow.append(cell);
        });
        rows.push(ugRow);
      }
    }
  }

  const ctgRow = (data.ctg || []).find((entry) => String(entry.KPI || '').toUpperCase() === key.toUpperCase());
  if (ctgRow) {
    const row = document.createElement('tr');
    row.className = 'ps-row-year forecast-row-ctg';
    columns.forEach((column, index) => {
      const cell = document.createElement(index === 0 ? 'th' : 'td');
      if (index === 0) {
        cell.scope = 'row';
        cell.textContent = 'CTG Brasil';
      } else {
        const monthIdx = months.indexOf(column);
        const ym = monthIdx >= 0 ? `${data.year}-${String(monthIdx + 1).padStart(2, '0')}` : '';
        const sagerNote = ym && activeSagerSnapshot ? getSagerTooltipNote(ym) : '';
        setAvailabilityCell(cell, key, column, cellValue(ctgRow, column, ''), isProjectedColumn(column), sagerNote);
      }
      row.append(cell);
    });
    rows.push(row);
  }

  table.tBodies[0].replaceChildren(...rows);
  document.querySelector(`#forecast-${key}-status`).textContent = rows.length ? '' : 'Nenhum registro encontrado para este ano.';
}

function getPalette() {
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  return {
    dark,
    text: dark ? (c('on-surface-variant') || '#b6c6d6') : '#5a7184',
    legendText: dark ? (c('on-surface') || '#dce7f2') : '#3c566b',
    labelDark: dark ? '#f1f5f9' : '#1e293b',
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : '#e2e9f0',
    axisLine: dark ? 'rgba(148, 173, 198, 0.35)' : '#8da0b2',
    bg: dark ? (c('surface-container-low') || '#181c20') : '#ffffff',
    exportBg: dark ? '#11161c' : '#ffffff',
    tooltipBorder: dark ? (c('outline-variant') || '#42474e') : '#dde6ee',
    tooltipText: dark ? (c('on-surface') || '#e0e3e6') : '#162e42',
    zoomFiller: dark ? 'rgba(138, 184, 230, 0.20)' : 'rgba(107, 154, 196, 0.25)',
    zoomBorder: dark ? 'rgba(148, 173, 198, 0.35)' : '#cbd8e6',
    zoomBg: dark ? 'rgba(255, 255, 255, 0.04)' : '#f4f7fb',
    red: dark ? '#ef9a9a' : '#df8689',
    green: dark ? '#8fd3b0' : '#7bb698',
    blue: dark ? '#8ab8e6' : '#6b9ac4',
    amber: dark ? '#f2be86' : '#e3a869'
  };
}

function arredondarEscalaY(valor, span) {
  const casas = span >= 100 ? 0 : span >= 10 ? 1 : span >= 1 ? 2 : 3;
  return Number(valor.toFixed(casas));
}

function anexarAjusteEixoY(instance, dom, origSetOption) {
  const estado = {
    habilitado: false,
    baseYAxis: null,
    isArrayY: false,
    arrastando: null,
    badgeTimer: null
  };
  instance.__yScale = estado;

  function obterGeometriaY() {
    try {
      const model = instance.getModel();
      const gridComp = model?.getComponent('grid', 0);
      const yComp = model?.getComponent('yAxis', 0);
      const rect = gridComp?.coordinateSystem?.getRect();
      const extent = yComp?.axis?.scale?.getExtent();
      if (!rect || !extent || extent.length < 2) return null;
      if (!Number.isFinite(extent[0]) || !Number.isFinite(extent[1])) return null;
      return { rect, min: extent[0], max: extent[1] };
    } catch {
      return null;
    }
  }

  function mostrarPillY(texto, fixo = false) {
    let pill = dom.querySelector('.chart-yscale-pill');
    if (!pill) {
      pill = document.createElement('div');
      pill.className = 'chart-yscale-pill';
      dom.appendChild(pill);
    }
    pill.textContent = texto;
    pill.classList.add('visivel');
    clearTimeout(estado.badgeTimer);
    if (!fixo) {
      estado.badgeTimer = setTimeout(() => pill.classList.remove('visivel'), 1500);
    }
  }

  function aplicarEscalaY(minVal, maxVal, fixo = true) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal) || maxVal <= minVal) return;
    const span = maxVal - minVal;
    const rMin = arredondarEscalaY(minVal, span);
    const rMax = arredondarEscalaY(maxVal, span);
    if (rMax <= rMin) return;
    origSetOption({ yAxis: estado.isArrayY ? [{ min: rMin, max: rMax }] : { min: rMin, max: rMax } });
    const casas = span >= 100 ? 0 : span >= 10 ? 1 : span >= 1 ? 2 : 3;
    mostrarPillY(`Eixo Y: ${fmtNum(rMin, casas)} a ${fmtNum(rMax, casas)} · 2× clique p/ resetar`, fixo);
  }

  function resetarEscala() {
    if (!estado.habilitado || !estado.baseYAxis) return;
    const b = estado.baseYAxis;
    const resetCfg = {
      min: b.min !== undefined ? b.min : null,
      max: b.max !== undefined ? b.max : null,
      scale: b.scale !== undefined ? b.scale : false
    };
    origSetOption({ yAxis: estado.isArrayY ? [resetCfg] : resetCfg });
    try {
      instance.dispatchAction({ type: 'dataZoom', start: 0, end: 100 });
    } catch {
      // ignora quando dataZoom não estiver presente
    }
    mostrarPillY('Escala restaurada para automático', false);
  }
  estado.resetar = resetarEscala;

  function estaNaFaixaY(ev) {
    if (!estado.habilitado) return null;
    const geo = obterGeometriaY();
    if (!geo) return null;
    const alvoBox = dom.querySelector('canvas') || dom;
    const box = alvoBox.getBoundingClientRect();
    const relX = ev.clientX - box.left;
    const relY = ev.clientY - box.top;
    const { rect } = geo;
    if (relX >= -6 && relX <= rect.x + 12 && relY >= rect.y - 12 && relY <= rect.y + rect.height + 12) {
      const ratio = Math.max(0, Math.min(1, (relY - rect.y) / Math.max(1, rect.height)));
      return { geo, ratio };
    }
    return null;
  }

  dom.addEventListener('pointermove', (ev) => {
    if (estado.arrastando) {
      ev.preventDefault();
      const { startY, min0, max0, span0, height, mode } = estado.arrastando;
      const dy = ev.clientY - startY;
      const minSpan = Math.max(1e-4, span0 * 0.02);
      let novoMin = min0;
      let novoMax = max0;
      if (mode === 'pan' || ev.shiftKey) {
        const delta = (dy / Math.max(40, height)) * span0;
        novoMin = min0 + delta;
        novoMax = max0 + delta;
      } else if (mode === 'max') {
        const fator = Math.exp((dy / Math.max(40, height)) * 2.2);
        novoMax = min0 + Math.max(minSpan, span0 * fator);
      } else if (mode === 'min') {
        const fator = Math.exp((-dy / Math.max(40, height)) * 2.2);
        novoMin = max0 - Math.max(minSpan, span0 * fator);
      } else {
        const fator = Math.exp((dy / Math.max(40, height)) * 2.4);
        const meio = (min0 + max0) / 2;
        const meiaLarg = Math.max(minSpan / 2, (span0 / 2) * fator);
        novoMin = meio - meiaLarg;
        novoMax = meio + meiaLarg;
      }
      aplicarEscalaY(novoMin, novoMax, true);
      return;
    }
    dom.classList.toggle('chart-yscale-hover', Boolean(estaNaFaixaY(ev)));
  });

  dom.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const hit = estaNaFaixaY(ev);
    if (!hit) return;
    ev.preventDefault();
    ev.stopPropagation();
    const { geo, ratio } = hit;
    const span0 = Math.max(1e-6, geo.max - geo.min);
    const mode = ev.shiftKey ? 'pan' : ratio < 0.28 ? 'max' : ratio > 0.72 ? 'min' : 'scale';
    estado.arrastando = {
      pointerId: ev.pointerId,
      startY: ev.clientY,
      min0: geo.min,
      max0: geo.max,
      span0,
      height: geo.rect.height,
      mode
    };
    dom.classList.add('chart-yscale-dragging');
    try { dom.setPointerCapture(ev.pointerId); } catch {}
  });

  const encerrarArraste = () => {
    if (!estado.arrastando) return;
    const pid = estado.arrastando.pointerId;
    estado.arrastando = null;
    dom.classList.remove('chart-yscale-dragging');
    try { dom.releasePointerCapture(pid); } catch {}
    const pill = dom.querySelector('.chart-yscale-pill');
    if (pill) {
      clearTimeout(estado.badgeTimer);
      estado.badgeTimer = setTimeout(() => pill.classList.remove('visivel'), 1500);
    }
  };
  dom.addEventListener('pointerup', encerrarArraste);
  dom.addEventListener('pointercancel', encerrarArraste);

  dom.addEventListener('dblclick', (ev) => {
    if (!estaNaFaixaY(ev)) return;
    ev.preventDefault();
    resetarEscala();
  });

  dom.addEventListener('wheel', (ev) => {
    const hit = estaNaFaixaY(ev);
    if (!hit) return;
    ev.preventDefault();
    const { geo } = hit;
    const span0 = Math.max(1e-6, geo.max - geo.min);
    const meio = (geo.min + geo.max) / 2;
    const fator = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
    const meiaLarg = Math.max(1e-4, (span0 / 2) * fator);
    aplicarEscalaY(meio - meiaLarg, meio + meiaLarg, false);
  }, { passive: false });
}

function initEnhancedPlanChart(dom) {
  const instance = window.echarts.init(dom, null, { renderer: 'canvas' });
  const origSetOption = instance.setOption.bind(instance);
  anexarAjusteEixoY(instance, dom, origSetOption);
  instance.setOption = (option, ...rest) => {
    if (option && typeof option === 'object') {
      const yCfg = Array.isArray(option.yAxis) ? option.yAxis[0] : option.yAxis;
      const temEixoYNumerico = Boolean(yCfg && (!yCfg.type || yCfg.type === 'value'));
      if (instance.__yScale) {
        instance.__yScale.habilitado = temEixoYNumerico;
        instance.__yScale.isArrayY = Array.isArray(option.yAxis);
        instance.__yScale.baseYAxis = temEixoYNumerico
          ? { min: yCfg.min, max: yCfg.max, scale: yCfg.scale }
          : null;
      }
      if (option.toolbox && typeof option.toolbox === 'object') {
        const feat = { ...(option.toolbox.feature || {}) };
        if (temEixoYNumerico && !feat.myResetY) {
          feat.myResetY = {
            show: true,
            title: 'Restaurar escala',
            icon: RESET_Y_ICON_PATH,
            onclick: () => instance.__yScale?.resetar?.()
          };
        }
        option = { ...option, toolbox: { ...option.toolbox, feature: feat } };
      }
    }
    return origSetOption(option, ...rest);
  };
  return instance;
}

function buildPlanToolbox(p, mob) {
  const sagerTag = activeSagerSnapshot
    ? `_SAGER_Simulacao_${activeSagerSnapshot.month}`
    : '';
  return {
    show: !mob,
    right: 12,
    iconStyle: { borderColor: p.text },
    emphasis: { iconStyle: { borderColor: p.blue } },
    feature: {
      saveAsImage: {
        title: activeSagerSnapshot ? 'Salvar PNG (Simulação SAGER)' : 'Salvar PNG',
        name: `forecast_${chartState.chartMode}${sagerTag}`,
        backgroundColor: p.exportBg,
        pixelRatio: 2
      }
    }
  };
}

function buildPlanDataZoom(p) {
  return [
    { type: 'inside' },
    {
      type: 'slider',
      height: 18,
      bottom: 8,
      backgroundColor: p.zoomBg,
      borderColor: p.zoomBorder,
      fillerColor: p.zoomFiller,
      textStyle: { color: p.text, fontSize: 10 }
    }
  ];
}

function getColorForCeg(codCeg, idx = 0) {
  return getPlantColor(chartState.dados?.usinas || [], codCeg, idx);
}

function fmtMesLabel(ym) {
  const [y, m] = String(ym || '').split('-');
  if (!y || !m) return ym || '';
  const name = MONTH_LABELS[Number(m) - 1];
  return name ? `${name.slice(0, 3)}/${y.slice(-2)}` : ym;
}

function clampChartYear(year) {
  const numeric = Number(year);
  if (!Number.isFinite(numeric)) return chartState.chartMaxYear;
  return Math.max(chartState.chartMinYear, Math.min(chartState.chartMaxYear, numeric));
}

function resolveChartYearBounds(dados) {
  const baseYear = Number(String(dados?.mes_base || '').slice(0, 4)) || new Date().getFullYear();
  const maxYear = Math.max(projectionEndYear, baseYear + 10);
  const byPlant = new Map();
  for (const row of (dados?.mensal || [])) {
    if (!row?.mes_valido || !row.cod_ceg || !row.mes) continue;
    let list = byPlant.get(row.cod_ceg);
    if (!list) {
      list = [];
      byPlant.set(row.cod_ceg, list);
    }
    list.push(String(row.mes).slice(0, 7));
  }
  let earliest = Infinity;
  for (const monthsList of byPlant.values()) {
    if (monthsList.length < 60) continue;
    monthsList.sort();
    const y = Number(monthsList[59].slice(0, 4));
    if (Number.isFinite(y) && y < earliest) earliest = y;
  }
  const minYear = Number.isFinite(earliest) ? earliest : Math.min(2018, baseYear);
  return { minYear, maxYear };
}

function syncChartYearSelectValues() {
  if (chartStartYearSelect && Number.isFinite(chartState.chartStartYear)) {
    chartStartYearSelect.value = String(chartState.chartStartYear);
  }
  if (chartEndYearSelect && Number.isFinite(chartState.chartEndYear)) {
    chartEndYearSelect.value = String(chartState.chartEndYear);
  }
}

function populateChartYearSelectors() {
  const years = [];
  for (let y = chartState.chartMinYear; y <= chartState.chartMaxYear; y += 1) {
    years.push(y);
  }
  if (chartStartYearSelect) {
    chartStartYearSelect.replaceChildren(...years.map((y) => new Option(String(y), String(y))));
  }
  if (chartEndYearSelect) {
    chartEndYearSelect.replaceChildren(...years.map((y) => new Option(String(y), String(y))));
  }
  syncChartYearSelectValues();
}

function syncDefaultChartYearRange() {
  const refYear = chartState.selectedYear
    || Number(String(chartState.dados?.mes_base || '').slice(0, 4))
    || new Date().getFullYear();
  if (!chartState.chartRangeCustomized
    || !Number.isFinite(chartState.chartStartYear)
    || !Number.isFinite(chartState.chartEndYear)) {
    if (chartState.chartGranularity === 'monthly') {
      const y = clampChartYear(refYear);
      chartState.chartStartYear = y;
      chartState.chartEndYear = y;
    } else {
      chartState.chartStartYear = clampChartYear(Math.min(2024, refYear));
      chartState.chartEndYear = clampChartYear(Math.max(2032, refYear));
    }
  } else {
    chartState.chartStartYear = clampChartYear(chartState.chartStartYear);
    chartState.chartEndYear = clampChartYear(chartState.chartEndYear);
    if (chartState.chartStartYear > chartState.chartEndYear) {
      chartState.chartEndYear = chartState.chartStartYear;
    }
  }
  syncChartYearSelectValues();
}

function getChartYearRange() {
  const fallbackYear = chartState.selectedYear
    || Number(String(chartState.dados?.mes_base || '').slice(0, 4))
    || new Date().getFullYear();
  const start = Number.isFinite(chartState.chartStartYear) ? chartState.chartStartYear : fallbackYear;
  const end = Number.isFinite(chartState.chartEndYear) ? chartState.chartEndYear : fallbackYear;
  return start <= end ? { startYear: start, endYear: end } : { startYear: end, endYear: start };
}

function buildChartTimeline(annual) {
  const { startYear, endYear } = getChartYearRange();
  const timeline = [];
  if (annual) {
    for (let y = startYear; y <= endYear; y += 1) {
      timeline.push(`${y}-12`);
    }
  } else {
    for (let y = startYear; y <= endYear; y += 1) {
      for (let m = 1; m <= 12; m += 1) {
        timeline.push(`${y}-${String(m).padStart(2, '0')}`);
      }
    }
  }
  return timeline;
}

function formatChartPeriodLabel(annual, startYear, endYear) {
  if (annual) {
    return startYear === endYear
      ? `Dez/${String(startYear).slice(-2)}`
      : `Dez/${String(startYear).slice(-2)} a Dez/${String(endYear).slice(-2)}`;
  }
  return startYear === endYear
    ? `Jan a Dez/${startYear}`
    : `Jan/${startYear} a Dez/${endYear}`;
}

function getChartCategories(timeline, annual, startYear, endYear) {
  if (!annual && startYear === endYear) {
    return MONTH_LABELS.map((month) => month.slice(0, 3));
  }
  return timeline.map(fmtMesLabel);
}

function getPlantPointsForTimeline(ev, timeline) {
  const baseMonth = chartState.dados?.mes_base || '';
  const pointsByMonth = new Map();
  for (const pt of (ev.decemberSeries || [])) {
    if (pt?.mes) pointsByMonth.set(pt.mes, pt);
  }
  for (const pt of (ev.monthlyMetrics || [])) {
    if (pt?.mes) pointsByMonth.set(pt.mes, pt);
  }
  for (const pt of (ev.projectedSeries || [])) {
    if (pt?.mes) pointsByMonth.set(pt.mes, pt);
  }
  if (!ev._histPointCache) ev._histPointCache = new Map();
  return timeline.map((mes) => {
    const existing = pointsByMonth.get(mes);
    if (existing) return existing;
    if (baseMonth && mes <= baseMonth) {
      if (!ev._histPointCache.has(mes)) {
        ev._histPointCache.set(mes, computeHistoricalWindowMetrics(chartState.dados, ev.cod_ceg, mes));
      }
      return ev._histPointCache.get(mes);
    }
    return {
      mes,
      isHistorical: false,
      teifa: null,
      teip: null,
      id_verificado: null,
      fid_bruto: null,
      tempo_fid1_meses: null
    };
  });
}

function getAvailabilityTargets({ startYear, endYear } = {}) {
  if (chartState.dados?.sql_aviso) return [];
  const hasRange = startYear != null || endYear != null;
  if (!hasRange && chartState.availabilityTargets) {
    return chartState.availabilityTargets;
  }
  const neededStart = clampChartYear(Math.min(
    chartState.selectedYear || 2024,
    startYear ?? chartState.selectedYear ?? 2024,
    2024
  ));
  const neededEnd = Math.max(
    projectionEndYear,
    endYear ?? projectionEndYear,
    chartState.selectedYear || projectionEndYear
  );
  const cacheKey = `${overlayRevision}|${chartState.selectedYear}|${neededStart}|${neededEnd}`;
  if (!chartState.availabilityTargets || chartState.availabilityTargetsKey !== cacheKey) {
    const plants = chartState.evaluations.map((ev) => evaluateAvailabilityTargets(chartState.dados, {
      codCeg: ev.cod_ceg,
      year: chartState.selectedYear,
      chartStartYear: neededStart,
      chartEndYear: neededEnd,
      hdfMode: chartState.hdfMode,
      aplicarExpurgosOfficial: chartState.aplicarExpurgosOfficial
    }));
    chartState.availabilityTargets = plants.length > 1 ? [consolidateAvailabilityTargets(plants), ...plants] : plants;
    chartState.availabilityTargetsKey = cacheKey;
  }
  return chartState.availabilityTargets;
}

function getOrderedPlantCegs() {
  const usinas = chartState.dados?.usinas || [];
  if (!chartState.plantOrderIds.length) {
    return usinas.map((u) => u.cod_ceg);
  }
  const orderMap = new Map(chartState.plantOrderIds.map((id, idx) => [Number(id), idx]));
  return [...usinas]
    .sort((a, b) => {
      const ia = orderMap.has(Number(a.plantId)) ? orderMap.get(Number(a.plantId)) : Number.MAX_SAFE_INTEGER;
      const ib = orderMap.has(Number(b.plantId)) ? orderMap.get(Number(b.plantId)) : Number.MAX_SAFE_INTEGER;
      return ia - ib;
    })
    .map((u) => u.cod_ceg);
}

function renderChartPlantFilter() {
  const plants = chartState.dados.usinas || [];
  const allCegs = plants.map((plant) => plant.cod_ceg);
  const { chartPlantCegs } = chartState;
  const defaultPlant = chartPlantCegs === undefined
    ? plants.find((plant) => plant.sigla?.trim().toUpperCase() === 'ILS')
    : null;
  const selected = new Set(defaultPlant
    ? [defaultPlant.cod_ceg]
    : allCegs.filter((ceg) => !chartPlantCegs || chartPlantCegs.has(ceg)));
  const options = [];
  const button = document.querySelector('#forecast-chart-filter-button');
  const summary = document.querySelector('#forecast-chart-filter-summary');
  const count = document.querySelector('#forecast-chart-filter-count');

  const syncSelection = () => {
    if (allCegs.length) chartState.chartPlantCegs = selected.size === allCegs.length ? null : selected;
    button.disabled = !allCegs.length;
    const selectedNames = plants
      .filter((plant) => selected.has(plant.cod_ceg))
      .map((plant) => plant.usina || plant.sigla || plant.cod_ceg);
    const allSelected = selected.size > 1 && selected.size === allCegs.length;
    let selectionLabel = 'Nenhuma usina selecionada';
    if (!allCegs.length) selectionLabel = 'Nenhuma usina disponível';
    else if (allSelected) selectionLabel = 'Todas as usinas';
    else if (selectedNames.length) selectionLabel = selectedNames.join(', ');

    const extraCount = selectedNames.length - 2;
    summary.textContent = !allSelected && extraCount > 0
      ? selectedNames.slice(0, 2).join(', ')
      : selectionLabel;
    count.textContent = !allSelected && extraCount > 0 ? `+${extraCount}` : '';
    button.title = selectionLabel;
    button.setAttribute('aria-label', `Polos e usinas dos gráficos. ${selectionLabel}`);
    for (const { input, cegs } of options) {
      const checkedCount = cegs.filter((ceg) => selected.has(ceg)).length;
      input.checked = checkedCount === cegs.length;
      input.indeterminate = checkedCount > 0 && !input.checked;
    }
  };

  const createOption = (text, cegs) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    label.append(input, text);
    options.push({ input, cegs });
    input.addEventListener('change', () => {
      for (const ceg of cegs) {
        if (input.checked) selected.add(ceg);
        else selected.delete(ceg);
      }
      syncSelection();
      renderChartSection();
    });
    return label;
  };

  document.querySelector('#forecast-chart-filter-all').replaceChildren(createOption('Todas as usinas', allCegs));
  const polos = getPolosCatalog(chartState.dados);
  const poloOptions = document.querySelector('#forecast-chart-filter-polos');
  poloOptions.closest('fieldset').hidden = !polos.length;
  poloOptions.replaceChildren(...polos.map(({ label, cegs }) => createOption(label, cegs)));
  document.querySelector('#forecast-chart-filter-plants').replaceChildren(
    ...plants.map((plant) => createOption(plant.usina || plant.sigla || plant.cod_ceg, [plant.cod_ceg]))
  );
  syncSelection();
}

function evaluateCharts() {
  if (!chartState.dados) return;
  const year = chartState.selectedYear
    || Number(yearSelect.value)
    || Number(String(chartState.dados.mes_base || '').slice(0, 4))
    || new Date().getFullYear();
  chartState.selectedYear = year;

  const results = [];
  for (const ceg of getOrderedPlantCegs()) {
    try {
      const ev = evaluatePlanPlant(chartState.dados, {
        codCeg: ceg,
        scenario: null,
        year,
        chartEndYear: Math.max(projectionEndYear, year),
        hdfMode: chartState.hdfMode,
        aplicarExpurgosOfficial: chartState.aplicarExpurgosOfficial,
        idRefModeOfficial: chartState.idRefModeOfficial
      });
      results.push(ev);
    } catch {
      // ignora usina sem série histórica suficiente
    }
  }
  chartState.evaluations = results;
  chartState.availabilityTargets = null;
  chartState.availabilityTargetsKey = null;
}

function syncChartControlsState() {
  const { chartMode } = chartState;
  document.querySelectorAll('#ps-chart-mode .sim-seg').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.chartMode === chartMode);
  });

  const granBtns = document.querySelectorAll('#ps-chart-granularity .sim-seg');
  if (granBtns.length >= 2) {
    granBtns[0].textContent = 'Anual (Dez)';
    granBtns[1].textContent = 'Mensal';
    granBtns.forEach((b) => {
      b.classList.toggle('is-active', b.dataset.granularity === chartState.chartGranularity);
    });
  }

  const labelsWrap = document.querySelector('#ps-chart-labels-wrap');
  const isTargets = chartMode === 'targets';
  labelsWrap.querySelector('input').checked = isTargets ? chartState.targetsChartLabels : chartState.chartLabels;
  const units = { fid: 'FID', fid1: 'ID% / meses', taxas: '%' };
  labelsWrap.querySelector('span').textContent = `Rótulos (${units[chartMode] || 'ID%'})`;
  const horizonWrap = document.querySelector('#ps-chart-horizon-wrap');
  if (horizonWrap) horizonWrap.hidden = false;
  syncChartYearSelectValues();
}

function renderChartMetric(evals, metric, p, mob) {
  const annual = chartState.chartGranularity === 'annual';
  const { startYear, endYear } = getChartYearRange();
  const timeline = buildChartTimeline(annual);
  const categories = getChartCategories(timeline, annual, startYear, endYear);
  const period = formatChartPeriodLabel(annual, startYear, endYear);
  const isId = metric === METRIC_CHARTS.id;
  const isSingle = evals.length === 1;
  const useZoom = !annual && timeline.length > 12;

  document.querySelector('#ps-chart-eyebrow').textContent = metric.eyebrow;
  document.querySelector('#ps-chart-title').textContent = `${metric.title} (${period})`;

  const series = evals.map((ev, index) => {
    const color = getColorForCeg(ev.cod_ceg, index);
    return {
      name: ev.sigla || ev.usina,
      type: 'line',
      ...(isId ? { smooth: 0.12, smoothMonotone: 'x' } : {}),
      symbol: 'circle',
      symbolSize: timeline.length > 24 ? 4 : 7,
      lineStyle: { width: 2.5, color },
      itemStyle: { color },
      label: {
        show: chartState.chartLabels,
        position: 'top',
        distance: 8,
        fontSize: 12,
        fontWeight: 600,
        color: p.labelDark,
        textBorderColor: p.bg,
        textBorderWidth: 2.5,
        formatter: ({ value }) => Number.isFinite(value) ? metric.format(value) : ''
      },
      labelLayout: { hideOverlap: true },
      data: getPlantPointsForTimeline(ev, timeline).map((point) => point[metric.field] ?? null)
    };
  });

  const plantReferences = isId && isSingle
    ? buildPlantIdReferenceSeries(evals[0].usina || evals[0].sigla, timeline, getColorForCeg(evals[0].cod_ceg, 0))
    : [];

  chartState.chartFid1.setOption({
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', appendToBody: !mob, confine: mob, isDark: p.dark }),
      formatter: (items) => {
        if (!items.length) return '';
        const ym = timeline[items[0].dataIndex] || '';
        const sagerNote = getSagerTooltipNote(ym);
        return renderTooltipCard({
          title: items[0].axisValueLabel,
          subtitle: sagerNote ? `${metric.title} · ${sagerNote}` : metric.title,
          rows: items.map(({ seriesIndex, seriesName, value, color }) => ({
            label: evals[seriesIndex]?.usina || seriesName,
            value: Number.isFinite(value) ? metric.format(value) : '—',
            color
          })),
          isDark: p.dark
        });
      }
    },
    legend: { type: 'scroll', top: 4, textStyle: { color: p.legendText, fontSize: 12 } },
    toolbox: buildPlanToolbox(p, mob),
    grid: { top: 52, left: 64, right: 36, bottom: useZoom ? 54 : 40 },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } }
    },
    yAxis: {
      type: 'value',
      scale: true,
      name: metric.axisName,
      nameTextStyle: { color: p.text, fontSize: 11 },
      axisLabel: { color: p.text, fontSize: 11, formatter: (value) => metric.format(value) },
      splitLine: { lineStyle: { color: p.grid } }
    },
    ...(useZoom ? { dataZoom: buildPlanDataZoom(p) } : {}),
    series: series.concat(plantReferences)
  }, true);
}

function renderChartFid1(evals, p, mob) {
  const eyebrowEl = document.querySelector('#ps-chart-eyebrow');
  const titleEl = document.querySelector('#ps-chart-title');
  const annual = chartState.chartGranularity === 'annual';
  const { startYear, endYear } = getChartYearRange();
  const timeline = buildChartTimeline(annual);
  const categories = getChartCategories(timeline, annual, startYear, endYear);
  const period = formatChartPeriodLabel(annual, startYear, endYear);
  const useZoom = !annual && timeline.length > 12;

  if (eyebrowEl) eyebrowEl.textContent = 'MARGEM DE SEGURANÇA EM MESES (ID% E MESES ATÉ FID = 1)';
  titleEl.textContent = `Tempo para FID = 1 (${period})`;

  const series = evals.map((ev, idx) => {
    const color = getColorForCeg(ev.cod_ceg, idx);
    const points = getPlantPointsForTimeline(ev, timeline);

    const data = points.map((pt) => ({
      value: pt.tempo_fid1_meses !== null && pt.tempo_fid1_meses !== undefined
        ? Number(pt.tempo_fid1_meses.toFixed(2))
        : null,
      idPct: pt.id_verificado !== null && pt.id_verificado !== undefined ? pt.id_verificado * 100 : null,
      fidBruto: pt.fid_bruto,
      isHistorical: pt.isHistorical
    }));

    return {
      name: ev.sigla || ev.usina,
      fullName: `${ev.usina} (${ev.sourceLabel})`,
      type: 'line',
      smooth: 0.2,
      smoothMonotone: 'x',
      symbol: 'circle',
      symbolSize: timeline.length > 24 ? 4 : 7,
      lineStyle: { width: 2.5, color },
      itemStyle: { color },
      label: {
        show: chartState.chartLabels,
        position: 'top',
        distance: 8,
        fontSize: 12,
        fontWeight: 600,
        lineHeight: 16,
        color: p.labelDark,
        textBorderColor: p.bg,
        textBorderWidth: 2.5,
        formatter: (params) => {
          const d = params.data;
          if (!d || d.value === null || d.value === undefined) return '';
          const idStr = d.idPct !== null ? `${fmtNum(d.idPct, 2)}%` : '—';
          return `${idStr}\n${fmtNum(d.value, 2)}`;
        }
      },
      labelLayout: { hideOverlap: true },
      data
    };
  });

  if (series.length) {
    series[0].markLine = {
      silent: true,
      symbol: 'none',
      lineStyle: { color: p.red, type: 'dashed', width: 1.5 },
      label: { formatter: 'FID = 1,000 (0 meses)', color: p.red, position: 'insideEndTop' },
      data: [{ yAxis: 0 }]
    };
  }

  chartState.chartFid1.setOption({
    backgroundColor: 'transparent',
    color: evals.map((ev, idx) => getColorForCeg(ev.cod_ceg, idx)),
    tooltip: {
      ...tooltipChrome({
        trigger: 'axis',
        appendToBody: !mob,
        confine: mob,
        maxWidth: mob ? 275 : 410,
        isDark: p.dark
      }),
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return '';
        const rows = list.map((item) => {
          const d = item.data || {};
          const mesesStr = d.value !== null && d.value !== undefined ? `${fmtNum(d.value, 2)} meses` : '—';
          const idStr = d.idPct !== null ? `ID ${fmtNum(d.idPct, 2)}%` : 'ID —';
          const fidStr = d.fidBruto !== null && d.fidBruto !== undefined ? `FID ${fmtNum(d.fidBruto, 4)}` : '';
          return {
            label: item.seriesName,
            value: `${mesesStr} · ${idStr}${fidStr ? ` · ${fidStr}` : ''}`,
            color: item.color
          };
        });
        const ym = timeline[list[0].dataIndex] || '';
        const sagerNote = getSagerTooltipNote(ym);
        return renderTooltipCard({
          title: list[0].axisValueLabel,
          subtitle: sagerNote ? `Tempo para FID = 1 · ${sagerNote}` : 'Tempo para atingir FID = 1 (em meses de 1 UG média)',
          rows,
          isDark: p.dark
        });
      }
    },
    legend: {
      type: 'scroll',
      top: 4,
      textStyle: { color: p.legendText, fontSize: 12 }
    },
    toolbox: buildPlanToolbox(p, mob),
    grid: {
      top: 52,
      left: 58,
      right: 28,
      bottom: useZoom ? 54 : 40
    },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } }
    },
    yAxis: {
      type: 'value',
      name: 'Meses',
      nameTextStyle: { color: p.text, fontSize: 11 },
      axisLabel: { color: p.text, fontSize: 11, formatter: (v) => fmtNum(v, 1) },
      splitLine: { lineStyle: { color: p.grid } }
    },
    ...(useZoom ? { dataZoom: buildPlanDataZoom(p) } : {}),
    series
  }, true);
}

function renderChartTaxas(activeEvals, p, mob) {
  const eyebrowEl = document.querySelector('#ps-chart-eyebrow');
  const titleEl = document.querySelector('#ps-chart-title');
  const isSingle = activeEvals.length === 1;
  const annual = chartState.chartGranularity === 'annual';
  const { startYear, endYear } = getChartYearRange();
  const timeline = buildChartTimeline(annual);
  const period = formatChartPeriodLabel(annual, startYear, endYear);

  if (eyebrowEl) eyebrowEl.textContent = 'TRAJETÓRIA REGULATÓRIA · JANELA MÓVEL 60 MESES · TEIFa & TEIP';
  titleEl.textContent = isSingle
    ? `TEIFa & TEIP — ${activeEvals[0].usina} (${period})`
    : `TEIFa & TEIP (${activeEvals.length} UHEs · ${period})`;

  const categories = timeline.map(fmtMesLabel);
  const plantReferences = isSingle
    ? buildPlantRateReferenceSeries(activeEvals[0].usina || activeEvals[0].sigla, timeline, [p.red, p.amber])
    : [];
  const series = [];

  if (isSingle) {
    const ev = activeEvals[0];
    const pts = getPlantPointsForTimeline(ev, timeline);
    series.push(
      {
        name: 'TEIFa (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: timeline.length > 24 ? 4 : 5,
        lineStyle: { color: p.red, width: 2.5 },
        itemStyle: { color: p.red },
        data: pts.map((pt) => (pt.teifa !== null && pt.teifa !== undefined ? Number((pt.teifa * 100).toFixed(4)) : null))
      },
      {
        name: 'TEIP (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: timeline.length > 24 ? 4 : 5,
        lineStyle: { color: p.amber, width: 2.5 },
        itemStyle: { color: p.amber },
        data: pts.map((pt) => (pt.teip !== null && pt.teip !== undefined ? Number((pt.teip * 100).toFixed(4)) : null))
      }
    );
  } else {
    activeEvals.forEach((ev, idx) => {
      const color = getColorForCeg(ev.cod_ceg, idx);
      const pts = getPlantPointsForTimeline(ev, timeline);
      const tag = ev.sigla || ev.usina;
      series.push(
        {
          name: `${tag} · TEIFa (%)`,
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 4,
          lineStyle: { color, width: 2.2 },
          itemStyle: { color },
          data: pts.map((pt) => (pt.teifa !== null && pt.teifa !== undefined ? Number((pt.teifa * 100).toFixed(4)) : null))
        },
        {
          name: `${tag} · TEIP (%)`,
          type: 'line',
          smooth: 0.2,
          symbol: chartState.chartLabels ? 'circle' : 'none',
          symbolSize: 4,
          lineStyle: { color, type: 'dashed', width: 2 },
          itemStyle: { color },
          data: pts.map((pt) => (pt.teip !== null && pt.teip !== undefined ? Number((pt.teip * 100).toFixed(4)) : null))
        }
      );
    });
  }

  chartState.chartFid1.setOption({
    backgroundColor: 'transparent',
    tooltip: {
      ...tooltipChrome({
        trigger: 'axis',
        appendToBody: !mob,
        confine: mob,
        maxWidth: mob ? 275 : 410,
        isDark: p.dark
      }),
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params];
        if (!items.length) return '';
        const rows = items.map((item) => {
          const valid = item.value !== null && item.value !== undefined && Number.isFinite(Number(item.value));
          return {
            label: item.seriesName,
            value: valid ? `${fmtNum(item.value, 3)}%` : '—',
            color: typeof item.color === 'string' ? item.color : ''
          };
        });
        const ym = timeline[items[0].dataIndex] || '';
        const sagerNote = getSagerTooltipNote(ym);
        const baseSub = isSingle ? `${activeEvals[0].usina} (${activeEvals[0].sourceLabel})` : 'Comparativo multi-UHE';
        return renderTooltipCard({
          title: items[0].axisValueLabel,
          badge: sagerNote ? 'SAGER · 60m' : 'Taxas 60m',
          subtitle: sagerNote ? `${baseSub} · ${sagerNote}` : baseSub,
          rows,
          isDark: p.dark
        });
      }
    },
    legend: {
      type: 'scroll',
      top: 4,
      textStyle: { color: p.legendText, fontSize: 12 }
    },
    toolbox: buildPlanToolbox(p, mob),
    grid: {
      top: 48,
      left: 60,
      right: 26,
      bottom: 54
    },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } }
    },
    yAxis: {
      type: 'value',
      scale: false,
      axisLabel: { color: p.text, fontSize: 11, formatter: (v) => `${fmtNum(v, 2)}%` },
      splitLine: { lineStyle: { color: p.grid } }
    },
    dataZoom: buildPlanDataZoom(p),
    series: series.map((entry, index) => ({
      ...entry,
      label: {
        show: chartState.chartLabels,
        position: index % 2 === 0 ? 'top' : 'bottom',
        distance: 6,
        fontSize: 11,
        fontWeight: 600,
        color: p.labelDark,
        textBorderColor: p.bg,
        textBorderWidth: 2.5,
        formatter: ({ value }) => Number.isFinite(value) ? `${fmtNum(value, 3)}%` : ''
      },
      labelLayout: { hideOverlap: true }
    })).concat(plantReferences)
  }, true);
}

function resolveFixedAnnualGoalsForTargets(selectedEntries) {
  if (!lastForecastData) return null;
  if (Number(lastForecastData.year) !== Number(chartState.selectedYear)) return null;
  if (Number(chartState.selectedYear) > Number(lastForecastData.currentYear)) return null;

  const toFraction = (val) => {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 1.5 ? n / 100 : n;
  };

  if (!chartState.chartPlantCegs && selectedEntries.length > 1) {
    const ctgRow = (lastForecastData.ctg || []).find((r) => r.KPI === 'ID');
    if (ctgRow) {
      const g120 = toFraction(ctgRow['120%']);
      const g100 = toFraction(ctgRow['100%']);
      const g80 = toFraction(ctgRow['80%']);
      if (g120 != null && g100 != null && g80 != null) return { 120: g120, 100: g100, 80: g80 };
    }
  }

  const idRows = lastForecastData.id || [];
  const sums = { 120: 0, 100: 0, 80: 0 };
  const weights = { 120: 0, 100: 0, 80: 0 };
  for (const entry of selectedEntries) {
    const match = idRows.find((r) => (
      (entry.plantId != null && Number(r.UHE_ID) === Number(entry.plantId))
      || (entry.sigla && String(r.UHE_SIGLA || '').trim().toUpperCase() === String(entry.sigla).trim().toUpperCase())
    ));
    if (!match) continue;
    const w = Number(entry.weight) > 0 ? Number(entry.weight) : 1;
    for (const lvl of [120, 100, 80]) {
      const f = toFraction(match[`${lvl}%`]);
      if (f != null) {
        sums[lvl] += f * w;
        weights[lvl] += w;
      }
    }
  }
  if (weights[120] > 0 && weights[100] > 0 && weights[80] > 0) {
    return {
      120: sums[120] / weights[120],
      100: sums[100] / weights[100],
      80: sums[80] / weights[80]
    };
  }
  return null;
}

function renderChartAvailabilityTargets(evals, p, mob) {
  const annual = chartState.chartGranularity === 'annual';
  const { startYear, endYear } = getChartYearRange();
  const rows = getAvailabilityTargets({ startYear, endYear });
  const cegs = new Set(evals.map((ev) => ev.cod_ceg));
  const selected = rows.filter((entry) => cegs.has(entry.codCeg));
  const row = selected.length > 1
    ? (chartState.chartPlantCegs ? consolidateAvailabilityTargets(selected) : rows[0])
    : selected[0];
  const period = formatChartPeriodLabel(annual, startYear, endYear);
  document.querySelector('#ps-chart-eyebrow').textContent = 'ÍNDICE DE DISPONIBILIDADE · JANELA MÓVEL DE 60 MESES';
  const scope = row?.codCeg ? row.name : `${selected.length} usinas`;
  const title = row ? `Metas de disponibilidade — ${scope}` : 'Metas de disponibilidade';
  document.querySelector('#ps-chart-title').textContent = row ? `${title} (${period})` : title;

  if (!row) {
    chartState.chartFid1.setOption({
      title: { text: 'Plano oficial indisponível.', left: 'center', top: 'middle', textStyle: { color: p.text, fontSize: 13 } }
    }, true);
    return;
  }

  const actualColor = p.dark ? '#f8fafc' : '#0f3d6e';
  const targetColors = [p.green, p.blue, p.amber];
  const bandGreen = p.dark ? 'rgba(143, 211, 176, 0.14)' : 'rgba(22, 163, 74, 0.12)';
  const bandAmber = p.dark ? 'rgba(242, 190, 134, 0.14)' : 'rgba(245, 158, 11, 0.12)';
  const targetMonths = buildChartTimeline(annual);
  const categories = getChartCategories(targetMonths, annual, startYear, endYear);
  const useZoom = !annual && targetMonths.length > 12;
  const baseYm = String(chartState.dados?.mes_base || '').slice(0, 7);

  const sourceMonths = annual ? (row.decembers || []) : (row.allMonths?.length ? row.allMonths : (row.months || []));
  const monthIndexMap = new Map(sourceMonths.map((mes, idx) => [mes, idx]));
  const pickTargetSeries = (target) => {
    const arr = annual ? target.annual : (target.allMonthly?.length ? target.allMonthly : target.monthly);
    return targetMonths.map((mes) => {
      const idx = monthIndexMap.get(mes);
      return idx !== undefined ? (arr?.[idx] ?? null) : null;
    });
  };

  // Trajetória do ID atual (realizado) + projeção do plano oficial
  const planOfficialSeries = pickTargetSeries(row.targets[0]);
  const weightByCeg = new Map(selected.map((entry) => [entry.codCeg, Number(entry.weight) > 0 ? Number(entry.weight) : 1]));
  const histByPlant = evals.map((ev) => ({
    weight: weightByCeg.get(ev.cod_ceg) || 1,
    points: getPlantPointsForTimeline(ev, targetMonths)
  }));
  const actualIdValues = targetMonths.map((ym, idx) => {
    if (baseYm && ym <= baseYm) {
      let sum = 0;
      let totalWeight = 0;
      for (const entry of histByPlant) {
        const val = entry.points[idx]?.id_verificado;
        if (Number.isFinite(val)) {
          sum += val * entry.weight;
          totalWeight += entry.weight;
        }
      }
      if (totalWeight > 0) return sum / totalWeight;
    }
    return planOfficialSeries[idx];
  });

  // No ano único <= ano atual no modo mensal, usa as metas fixas do banco em bandas horizontais
  const fixedGoals = !annual
    && startYear === endYear
    && startYear === Number(lastForecastData?.year)
    && startYear <= Number(lastForecastData?.currentYear)
    ? resolveFixedAnnualGoalsForTargets(selected)
    : null;
  const useFixedBands = Boolean(fixedGoals);

  const metaDataByLevel = {};
  for (const target of row.targets) {
    metaDataByLevel[target.level] = useFixedBands
      ? Array(categories.length).fill(fixedGoals[target.level])
      : pickTargetSeries(target);
  }

  const allValues = [
    ...actualIdValues,
    ...metaDataByLevel[120],
    ...metaDataByLevel[100],
    ...metaDataByLevel[80]
  ].filter(Number.isFinite);
  const rawMin = allValues.length ? Math.min(...allValues) : 0.9;
  const rawMax = allValues.length ? Math.max(...allValues) : 1;
  const span = Math.max(rawMax - rawMin, 0.001);
  const yMin = Math.max(0, rawMin - span * 0.14);
  const yMax = Math.min(1, rawMax + span * 0.14);

  const metaSeries = row.targets.map(({ level }, index) => ({
    name: `Meta ${level}%`,
    type: 'line',
    smooth: useFixedBands ? false : 0.2,
    smoothMonotone: 'x',
    symbol: useFixedBands ? 'none' : ['circle', 'diamond', 'triangle'][index],
    symbolSize: [7, 6, 5][index],
    itemStyle: { color: targetColors[index] },
    lineStyle: {
      width: useFixedBands ? 2 : 2.2,
      type: useFixedBands ? ['dashed', 'dashed', 'dotted'][index] : ['dotted', 'dashed', 'dotted'][index],
      color: targetColors[index]
    },
    label: {
      show: !useFixedBands && chartState.targetsChartLabels,
      position: ['top', 'left', 'bottom'][index],
      distance: 6,
      fontSize: 11,
      fontWeight: 600,
      color: p.labelDark,
      textBorderColor: p.bg,
      textBorderWidth: 2.5,
      formatter: ({ value }) => Number.isFinite(value) ? fmtPct(value) : ''
    },
    labelLayout: { hideOverlap: true },
    z: 5,
    data: metaDataByLevel[level]
  }));

  const actualSeries = {
    name: 'ID Atual / Projeção',
    type: 'line',
    smooth: 0.2,
    smoothMonotone: 'x',
    symbol: 'circle',
    symbolSize: 7,
    itemStyle: { color: actualColor, borderColor: p.bg, borderWidth: 1.5 },
    lineStyle: { width: 3, type: 'solid', color: actualColor },
    label: {
      show: chartState.targetsChartLabels,
      position: 'top',
      distance: 8,
      fontSize: 11,
      fontWeight: 700,
      color: p.labelDark,
      textBorderColor: p.bg,
      textBorderWidth: 2.5,
      formatter: ({ value }) => Number.isFinite(value) ? fmtPct(value) : ''
    },
    labelLayout: { hideOverlap: true },
    z: 10,
    data: actualIdValues,
    ...(useFixedBands
      ? {
        markArea: {
          silent: true,
          data: [
            [
              {
                yAxis: fixedGoals[100],
                itemStyle: { color: bandGreen },
                label: {
                  show: true,
                  position: 'insideTopRight',
                  color: p.dark ? '#8fd3b0' : '#15803d',
                  fontSize: 11,
                  fontWeight: 600,
                  distance: 6,
                  formatter: 'Faixa 100%–120%'
                }
              },
              { yAxis: fixedGoals[120] }
            ],
            [
              {
                yAxis: fixedGoals[80],
                itemStyle: { color: bandAmber },
                label: {
                  show: true,
                  position: 'insideBottomRight',
                  color: p.dark ? '#f2be86' : '#b45309',
                  fontSize: 11,
                  fontWeight: 600,
                  distance: 6,
                  formatter: 'Faixa 80%–100%'
                }
              },
              { yAxis: fixedGoals[100] }
            ]
          ]
        }
      }
      : {})
  };

  // Bandas sombreadas entre Meta 80% -> 100% -> 120% também no modo futuro/anual
  const bandHelperSeries = !useFixedBands
    ? [
      {
        name: '__band_base__',
        type: 'line',
        stack: 'meta-band',
        silent: true,
        symbol: 'none',
        smooth: 0.2,
        smoothMonotone: 'x',
        lineStyle: { width: 0 },
        areaStyle: { color: 'transparent' },
        tooltip: { show: false },
        z: 1,
        data: metaDataByLevel[80]
      },
      {
        name: '__band_80_100__',
        type: 'line',
        stack: 'meta-band',
        silent: true,
        symbol: 'none',
        smooth: 0.2,
        smoothMonotone: 'x',
        lineStyle: { width: 0 },
        areaStyle: { color: bandAmber },
        tooltip: { show: false },
        z: 1,
        data: metaDataByLevel[100].map((v, i) => (
          Number.isFinite(v) && Number.isFinite(metaDataByLevel[80][i])
            ? Math.max(0, v - metaDataByLevel[80][i])
            : null
        ))
      },
      {
        name: '__band_100_120__',
        type: 'line',
        stack: 'meta-band',
        silent: true,
        symbol: 'none',
        smooth: 0.2,
        smoothMonotone: 'x',
        lineStyle: { width: 0 },
        areaStyle: { color: bandGreen },
        tooltip: { show: false },
        z: 1,
        data: metaDataByLevel[120].map((v, i) => (
          Number.isFinite(v) && Number.isFinite(metaDataByLevel[100][i])
            ? Math.max(0, v - metaDataByLevel[100][i])
            : null
        ))
      }
    ]
    : [];

  const series = [...bandHelperSeries, ...metaSeries, actualSeries];

  chartState.chartFid1.setOption({
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', appendToBody: !mob, confine: mob, isDark: p.dark }),
      formatter: (items) => {
        const visible = (items || []).filter((item) => !String(item.seriesName || '').startsWith('__band_'));
        if (!visible.length) return '';
        const idx = visible[0].dataIndex;
        const ym = targetMonths[idx] || '';
        const isActual = baseYm && ym && ym <= baseYm;
        const sagerNote = getSagerTooltipNote(ym);
        return renderTooltipCard({
          title: visible[0].axisValueLabel,
          subtitle: sagerNote ? `${row.name} · ${sagerNote}` : row.name,
          rows: visible.map((item) => {
            if (item.seriesName === 'ID Atual / Projeção') {
              const tag = sagerNote ? 'Simulação SAGER' : (isActual ? 'Realizado' : 'Projeção');
              return {
                label: `ID (${tag})`,
                value: Number.isFinite(item.value) ? fmtPct(item.value) : '—',
                color: actualColor
              };
            }
            const level = Number.parseInt(String(item.seriesName).replace(/\D+/g, ''), 10);
            const ruleLabel = useFixedBands ? 'Meta fixa anual' : (TARGET_RULE_LABELS[level] || '');
            return {
              label: ruleLabel ? `${item.seriesName} · ${ruleLabel}` : item.seriesName,
              value: Number.isFinite(item.value) ? fmtPct(item.value) : '—',
              color: item.color
            };
          }),
          isDark: p.dark
        });
      }
    },
    legend: {
      top: 4,
      data: ['ID Atual / Projeção', 'Meta 120%', 'Meta 100%', 'Meta 80%'],
      textStyle: { color: p.legendText, fontSize: 12 }
    },
    toolbox: buildPlanToolbox(p, mob),
    grid: { top: 52, left: 64, right: 28, bottom: useZoom ? 54 : 40 },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } }
    },
    yAxis: {
      type: 'value',
      min: yMin,
      max: yMax,
      name: 'ID (%)',
      nameTextStyle: { color: p.text, fontSize: 11 },
      axisLabel: { color: p.text, fontSize: 11, formatter: (value) => fmtPct(value) },
      splitLine: { lineStyle: { color: p.grid } }
    },
    ...(useZoom ? { dataZoom: buildPlanDataZoom(p) } : {}),
    series
  }, true);
}

function renderChartSection() {
  const container = document.querySelector('#ps-chart-fid1');
  if (!container || typeof window.echarts === 'undefined') return;

  if (!chartState.evaluations.length) {
    if (chartState.chartFid1) {
      chartState.chartFid1.clear();
    }
    return;
  }

  syncChartControlsState();
  if (!chartState.chartFid1) {
    chartState.chartFid1 = initEnhancedPlanChart(container);
  }

  const p = getPalette();
  const mob = window.innerWidth <= 860;
  const selection = chartState.chartPlantCegs;
  const evals = selection ? chartState.evaluations.filter((ev) => selection.has(ev.cod_ceg)) : chartState.evaluations;

  if (!evals.length) {
    document.querySelector('#ps-chart-eyebrow').textContent = '';
    document.querySelector('#ps-chart-title').textContent = 'Gráficos do Forecast';
    chartState.chartFid1.setOption({
      title: {
        text: selection.size ? 'Sem dados para as usinas selecionadas.' : 'Selecione um polo ou uma usina.',
        left: 'center',
        top: 'middle',
        textStyle: { color: p.text, fontSize: 13 }
      }
    }, true);
    return;
  }

  const metric = METRIC_CHARTS[chartState.chartMode];
  if (metric) {
    renderChartMetric(evals, metric, p, mob);
  } else if (chartState.chartMode === 'taxas') {
    renderChartTaxas(evals, p, mob);
  } else if (chartState.chartMode === 'targets') {
    renderChartAvailabilityTargets(evals, p, mob);
  } else {
    renderChartFid1(evals, p, mob);
  }
}

async function loadChartData() {
  const current = ++chartRequestId;
  try {
    const dados = await getJson('/api/forecast/chart-data');
    if (current !== chartRequestId) return;
    if (!dados.sql_conectado) throw new Error('Plano de manutenção indisponível para calcular os gráficos.');
    officialChartData = dados;
    const { minYear, maxYear } = resolveChartYearBounds(dados);
    chartState.chartMinYear = minYear;
    chartState.chartMaxYear = maxYear;
    populateChartYearSelectors();
    chartState.dados = dados;
    renderChartPlantFilter();
    await sagerController?.recheckOfficialBase?.();
    applyEffectiveStateAndRender();
  } catch (error) {
    if (current !== chartRequestId) return;
    const container = document.querySelector('#ps-chart-fid1');
    if (!container || typeof window.echarts === 'undefined') return;
    if (!chartState.chartFid1) {
      chartState.chartFid1 = initEnhancedPlanChart(container);
    }
    const p = getPalette();
    chartState.chartFid1.setOption({
      title: {
        text: error?.message || 'Não foi possível carregar os gráficos.',
        left: 'center',
        top: 'middle',
        textStyle: { color: p.text, fontSize: 13 }
      }
    }, true);
  }
}

/** Atualiza as tabelas de FID e ID; respostas antigas não sobrescrevem o ano selecionado. */
async function loadForecast() {
  const current = ++requestId;
  lastForecastData = null;
  const cards = ['fid', 'id'];
  cards.forEach((key) => {
    document.querySelector(`#forecast-${key}-status`).textContent = 'Carregando dados...';
    const table = document.querySelector(`#forecast-${key}-table`);
    table.tBodies[0].replaceChildren();
    table.setAttribute('aria-busy', 'true');
  });
  try {
    const query = yearSelect.value ? `?${new URLSearchParams({ year: yearSelect.value })}` : '';
    const data = await getJson(`/api/forecast${query}`);
    if (current !== requestId) return;
    officialForecastData = data;
    const years = [...new Set([data.currentYear, data.year, ...data.years].map(Number))].sort((a, b) => b - a);
    yearSelect.replaceChildren(...years.map((year) => new Option(year, year)));
    yearSelect.value = String(data.year);
    document.querySelector('#forecast-update').textContent = new Date().toLocaleString('pt-BR');

    const nextYear = Number(data.year);
    const nextOrder = (data.fid || []).map((row) => Number(row.UHE_ID)).filter(Number.isFinite);
    chartState.plantOrderIds = nextOrder;
    chartState.selectedYear = nextYear;
    applyEffectiveStateAndRender();
  } catch (error) {
    if (current === requestId) cards.forEach((key) => {
      document.querySelector(`#forecast-${key}-status`).textContent = error.message || 'Não foi possível carregar os dados.';
    });
  } finally {
    if (current === requestId) cards.forEach((key) => document.querySelector(`#forecast-${key}-table`).setAttribute('aria-busy', 'false'));
  }
}

function bindChartEvents() {
  const filterButton = document.querySelector('#forecast-chart-filter-button');
  const filter = document.querySelector('#forecast-chart-filter');
  const positionFilter = () => {
    const rect = filterButton.getBoundingClientRect();
    const gap = 6;
    const below = window.innerHeight - rect.bottom;
    const maxHeight = 340;
    const opensBelow = below >= maxHeight || below >= rect.top;
    filter.style.setProperty('--forecast-filter-left', `${rect.left}px`);
    filter.style.top = opensBelow ? `${rect.bottom + gap}px` : 'auto';
    filter.style.bottom = opensBelow ? 'auto' : `${window.innerHeight - rect.top + gap}px`;
    const space = opensBelow ? below : rect.top;
    filter.style.maxHeight = `${Math.max(0, Math.min(maxHeight, space - 2 * gap))}px`;
  };
  filter.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') positionFilter();
  });
  const onViewportChange = () => {
    if (filter.matches(':popover-open')) positionFilter();
  };
  window.addEventListener('resize', onViewportChange);
  document.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
  const filterButtonObserver = new ResizeObserver(onViewportChange);
  filterButtonObserver.observe(filterButton);

  chartStartYearSelect?.addEventListener('change', () => {
    const nextStart = Number(chartStartYearSelect.value);
    if (!Number.isFinite(nextStart)) return;
    chartState.chartStartYear = clampChartYear(nextStart);
    chartState.chartRangeCustomized = true;
    if (!Number.isFinite(chartState.chartEndYear) || chartState.chartEndYear < chartState.chartStartYear) {
      chartState.chartEndYear = chartState.chartStartYear;
    }
    syncChartYearSelectValues();
    renderChartSection();
  });
  chartEndYearSelect?.addEventListener('change', () => {
    const nextEnd = Number(chartEndYearSelect.value);
    if (!Number.isFinite(nextEnd)) return;
    chartState.chartEndYear = clampChartYear(nextEnd);
    chartState.chartRangeCustomized = true;
    if (!Number.isFinite(chartState.chartStartYear) || chartState.chartStartYear > chartState.chartEndYear) {
      chartState.chartStartYear = chartState.chartEndYear;
    }
    syncChartYearSelectValues();
    renderChartSection();
  });
  document.querySelector('#ps-chart-mode')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-chart-mode]');
    if (!btn) return;
    chartState.chartMode = btn.dataset.chartMode;
    renderChartSection();
  });
  document.querySelector('#ps-chart-granularity')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-granularity]');
    if (!btn) return;
    chartState.chartGranularity = btn.dataset.granularity;
    if (!chartState.chartRangeCustomized) syncDefaultChartYearRange();
    renderChartSection();
  });
  document.querySelector('#ps-chart-labels')?.addEventListener('change', (e) => {
    if (chartState.chartMode === 'targets') chartState.targetsChartLabels = e.target.checked;
    else chartState.chartLabels = e.target.checked;
    renderChartSection();
  });

  const chartContainer = document.querySelector('#ps-chart-fid1');
  if (chartContainer) {
    const chartObserver = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) chartState.chartFid1?.resize();
    });
    chartObserver.observe(chartContainer);
  }

  const themeObserver = new MutationObserver(() => {
    if (chartState.evaluations.length) renderChartSection();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/** Inicializa sessão, ícones, menu móvel, filtro anual, seletores e atualização manual. */
async function init() {
  replaceLocalIcons();
  syncTableCardView();
  document.querySelector('#forecast-filters').addEventListener('submit', (event) => event.preventDefault());
  document.querySelector('#forecast-table-tab')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-forecast-tab]');
    if (!btn) return;
    activeTableTab = btn.dataset.forecastTab;
    syncTableCardView();
  });

  const bindForecastTreeClicks = (tableSelector, key, expandedSet) => {
    document.querySelector(tableSelector)?.addEventListener('click', (e) => {
      const btn = e.target.closest(`[data-toggle-forecast-tree="${key}"]`);
      if (!btn) return;
      const plantKey = btn.dataset.plantKey;
      if (expandedSet.has(plantKey)) expandedSet.delete(plantKey);
      else expandedSet.add(plantKey);
      if (lastForecastData) renderCard(key, lastForecastData);
    });
  };
  bindForecastTreeClicks('#forecast-fid-table', 'fid', chartState.fidExpandedPlants);
  bindForecastTreeClicks('#forecast-id-table', 'id', chartState.idExpandedPlants);

  const bindTreeClicks = (tbodySelector, expandedSet, keyField) => {
    document.querySelector(tbodySelector)?.addEventListener('click', (e) => {
      const btn = e.target.closest(`[data-toggle-tree="${keyField}"]`);
      if (!btn) return;
      const ceg = btn.dataset.ceg;
      if (expandedSet.has(ceg)) expandedSet.delete(ceg);
      else expandedSet.add(ceg);
      renderMatrixTables();
    });
  };
  bindTreeClicks('#ps-hdp-tbody', chartState.hdpExpandedCegs, 'hdpTable');
  bindTreeClicks('#ps-hdf-tbody', chartState.hdfExpandedCegs, 'hdfTable');

  document.querySelector('#btn-ps-matrix-expand')?.addEventListener('click', () => {
    if (activeTableTab === 'fid' || activeTableTab === 'id') {
      const expandedSet = activeTableTab === 'id' ? chartState.idExpandedPlants : chartState.fidExpandedPlants;
      (lastForecastData?.[activeTableTab] || []).forEach((item) => {
        expandedSet.add(String(item.UHE_ID ?? item.UHE_SIGLA ?? ''));
      });
      if (lastForecastData) renderCard(activeTableTab, lastForecastData);
      return;
    }
    const expandedSet = activeTableTab === 'hdf' ? chartState.hdfExpandedCegs : chartState.hdpExpandedCegs;
    chartState.evaluations.forEach((ev) => expandedSet.add(ev.cod_ceg));
    renderMatrixTables();
  });
  document.querySelector('#btn-ps-matrix-collapse')?.addEventListener('click', () => {
    if (activeTableTab === 'fid' || activeTableTab === 'id') {
      const expandedSet = activeTableTab === 'id' ? chartState.idExpandedPlants : chartState.fidExpandedPlants;
      expandedSet.clear();
      if (lastForecastData) renderCard(activeTableTab, lastForecastData);
      return;
    }
    const expandedSet = activeTableTab === 'hdf' ? chartState.hdfExpandedCegs : chartState.hdpExpandedCegs;
    expandedSet.clear();
    renderMatrixTables();
  });
  document.querySelector('#btn-ps-matrix-png')?.addEventListener('click', async () => {
    if (isRecomputingOverlay) return;
    const btn = document.querySelector('#btn-ps-matrix-png');
    const tab = activeTableTab || DEFAULT_TABLE_TAB;
    const tableEl = document.querySelector(`#forecast-panel-${tab} .ps-matrix-table`);
    if (!tableEl) return;
    if (btn) btn.disabled = true;
    try {
      const sagerBadge = activeSagerSnapshot
        ? ` · Simulação SAGER ${formatCompetenceLabel(activeSagerSnapshot.month)} (corte ${formatCutoffShort(activeSagerSnapshot.cutoff)})`
        : '';
      const sagerFilePart = activeSagerSnapshot ? `-sager-${activeSagerSnapshot.month}` : '';
      await exportTableToPng({
        tableEl,
        subtitle: document.querySelector('#forecast-table-eyebrow')?.textContent?.trim() || '',
        title: document.querySelector('#forecast-table-title')?.textContent?.trim() || 'Desempenho - Forecast',
        badge: `Ano ${chartState.selectedYear || yearSelect?.value || '—'}${chartState.dados?.mes_base ? ` · Base ONS ${chartState.dados.mes_base}` : ''}${sagerBadge}`,
        filename: `forecast-${tab}-${chartState.selectedYear || yearSelect?.value || 'atual'}${sagerFilePart}.png`
      });
    } finally {
      if (btn) btn.disabled = false;
    }
  });
  const refreshForecast = () => {
    void Promise.all([
      sagerController?.revalidateAuthorization?.(),
      loadForecast(),
      loadChartData()
    ]);
  };
  yearSelect.addEventListener('change', refreshForecast);
  document.querySelector('#forecast-refresh').addEventListener('click', refreshForecast);
  sagerController = createForecastSagerController({
    getOfficialBaseMonth: () => officialChartData?.mes_base || null,
    getSelectedYear: () => chartState.selectedYear || Number(yearSelect?.value) || null,
    onSelectYear: (year) => {
      if (!yearSelect) return;
      const yearStr = String(year);
      if (![...yearSelect.options].some((opt) => opt.value === yearStr)) {
        yearSelect.add(new Option(yearStr, yearStr));
      }
      yearSelect.value = yearStr;
      refreshForecast();
    },
    onSnapshotChange: (snapshot) => {
      activeSagerSnapshot = snapshot || null;
      applyEffectiveStateAndRender();
    }
  });
  bindChartEvents();
  try {
    await Promise.all([
      initializeAuthenticatedPage().then(() => sagerController?.initAfterAuth?.()),
      loadForecast(),
      loadChartData()
    ]);
  } catch (error) {
    ['fid', 'id'].forEach((key) => { document.querySelector(`#forecast-${key}-status`).textContent = error.message; });
  }
}

void init();
