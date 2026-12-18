import { getJson } from './api.js';
import { updateScenarioLinks } from './fid-scenario-navigation.mjs';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261217-aji-page';
import { replaceLocalIcons } from './icons.js';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import { downloadComparisonChartPng } from './fid-compare-chart-export.mjs';
import { evaluateComparisonFinance } from './fid-compare-finance.mjs';
import {
  normalizeScenario,
  evaluateScenarioProjection,
  sliceScenarioMetrics,
  buildOfficialBaselineScenario,
  formatMonthBr
} from './fid-scenario-model.mjs?v=20261204-5';

const SERIES_COLORS = [
  '#0066b3',
  '#00a859',
  '#e07a16',
  '#8b5cf6',
  '#d13438',
  '#0d9488',
  '#db2777',
  '#475569'
];

const state = {
  dados: null,
  catalogScenarios: [],
  scenarioDetailsCache: new Map(),
  selectedItems: [],
  navigationScenarioId: '',
  hiddenKeys: new Set(),
  includeOfficial: false,
  filterPlant: '',
  windowStart: '',
  windowEnd: '',
  windowPreset: 'all',
  baselineKey: '',
  metric: 'id',
  tableMetric: 'id_verificado',
  importScope: 'all',
  importPlant: '',
  importSearch: '',
  importCheckedIds: new Set(),
  charts: {
    trajectory: null,
    hours: null,
    headroom: null
  }
};

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

const fmtPct = (v, d = 2) => (Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');

function showBanner(text, variant = 'warning') {
  const el = document.querySelector('#cmp-banner');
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

function getPalette() {
  const style = getComputedStyle(document.documentElement);
  const c = (name) => style.getPropertyValue(`--color-${name}`).trim();
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  return {
    dark,
    text: dark ? (c('on-surface-variant') || '#b6c6d6') : '#5a7184',
    legendText: dark ? (c('on-surface') || '#dce7f2') : '#3c566b',
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : '#e2e9f0',
    axisLine: dark ? 'rgba(148, 173, 198, 0.35)' : '#8da0b2',
    bg: dark ? (c('surface-container-low') || '#181c20') : '#ffffff',
    tooltipBorder: dark ? (c('outline-variant') || '#42474e') : '#dde6ee',
    tooltipText: dark ? (c('on-surface') || '#e0e3e6') : '#162e42',
    green: dark ? '#2fd180' : '#00a859',
    red: dark ? '#f0645a' : '#c9372c',
    zoomFiller: dark ? 'rgba(62, 180, 228, 0.22)' : 'rgba(167, 197, 232, 0.35)',
    zoomBorder: dark ? 'rgba(148, 173, 198, 0.35)' : '#cbd8e6',
    zoomBg: dark ? 'rgba(255, 255, 255, 0.04)' : '#f4f7fb'
  };
}

function scenarioKey(sc) {
  return sc.isOfficialBaseline ? `official:${sc.cod_ceg}` : `sc:${sc.id}`;
}

async function fetchScenarioDetails(id) {
  const key = Number(id);
  if (state.scenarioDetailsCache.has(key)) {
    return state.scenarioDetailsCache.get(key);
  }
  const res = await getJson(`/api/fid-simulator/scenarios/${key}`);
  const item = res?.item || res;
  state.scenarioDetailsCache.set(key, item);
  return item;
}

async function addScenariosByIds(ids) {
  const uniqueIds = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const toFetch = uniqueIds.filter((id) => !state.selectedItems.some((item) => !item.isOfficialBaseline && Number(item.id) === id));
  if (!toFetch.length) return;

  try {
    const details = await Promise.all(toFetch.map((id) => fetchScenarioDetails(id)));
    for (const raw of details) {
      const normalized = normalizeScenario(raw, state.dados);
      state.selectedItems.push(normalized);
    }
    syncComparisonUrl();
    renderAll();
  } catch (err) {
    showBanner(err?.message || 'Não foi possível importar os cenários selecionados.', 'error');
  }
}

function removeScenarioByKey(key) {
  state.selectedItems = state.selectedItems.filter((sc) => scenarioKey(sc) !== key);
  state.hiddenKeys.delete(key);
  if (state.baselineKey === key) state.baselineKey = '';
  syncComparisonUrl();
  renderAll();
}

function syncComparisonUrl() {
  const url = new URL(window.location.href);
  const scenarios = state.selectedItems.filter((s) => !s.isOfficialBaseline && s.id);
  const ids = scenarios.map((s) => String(s.id));
  if (!ids.includes(state.navigationScenarioId)) state.navigationScenarioId = ids[0] || '';
  const activeId = state.navigationScenarioId;
  if (activeId && activeId !== ids[0]) url.searchParams.set('scenario', activeId);
  else url.searchParams.delete('scenario');
  if (ids.length) url.searchParams.set('scenarios', ids.join(','));
  else url.searchParams.delete('scenarios');
  window.history.replaceState({}, '', url);

  const picker = document.querySelector('#cmp-navigation-scenario');
  picker.replaceChildren(...scenarios.map((sc) => new Option(sc.nome, String(sc.id))));
  picker.value = activeId;
  picker.closest('label').hidden = ids.length === 0;
  updateScenarioLinks({ ceg: scenarios.find((sc) => String(sc.id) === activeId)?.cod_ceg || url.searchParams.get('ceg'), id: activeId });
}

/** Retorna os cenários após filtro de UHE + eventual Plano Oficial virtual. */
function getActiveComparisonEntries() {
  const plantFiltered = state.filterPlant
    ? state.selectedItems.filter((sc) => sc.cod_ceg === state.filterPlant)
    : state.selectedItems.slice();

  const distinctCegs = [...new Set(plantFiltered.map((sc) => sc.cod_ceg).filter(Boolean))];
  const canIncludeOfficial = distinctCegs.length === 1;

  const list = plantFiltered.slice();
  if (state.includeOfficial && canIncludeOfficial) {
    const refSc = plantFiltered[0];
    const baseline = buildOfficialBaselineScenario(state.dados, distinctCegs[0], refSc.horizonte_meses, {
      idRefPct: refSc.idRefPct,
      periodosReferencia: refSc.periodosReferencia,
      aplicarExpurgos: refSc.aplicarExpurgos
    });
    list.unshift(baseline);
  }

  return list.map((sc, index) => {
    const key = scenarioKey(sc);
    const color = sc.isOfficialBaseline ? '#64748b' : SERIES_COLORS[index % SERIES_COLORS.length];
    return { key, sc, color, visible: !state.hiddenKeys.has(key) };
  });
}

function evaluateEntries(entries) {
  const evaluated = [];
  for (const entry of entries) {
    try {
      const evalRes = evaluateScenarioProjection(state.dados, entry.sc);
      evaluated.push({ ...entry, evalRes });
    } catch (err) {
      showBanner(err?.message || `Erro ao avaliar cenário "${entry.sc.nome}".`, 'error');
    }
  }
  return evaluated;
}

function collectAllMonths(evaluated) {
  const set = new Set();
  for (const item of evaluated) {
    for (const r of item.evalRes.resultados) {
      set.add(r.mes);
    }
  }
  return [...set].sort();
}

function syncFilterControls(allMonths, evaluated) {
  const plantSel = document.querySelector('#cmp-filter-plant');
  const currentPlant = state.filterPlant;
  const plantOptions = new Map();
  for (const sc of state.selectedItems) {
    if (sc.cod_ceg && !plantOptions.has(sc.cod_ceg)) {
      const usina = (state.dados?.usinas || []).find((u) => u.cod_ceg === sc.cod_ceg);
      plantOptions.set(sc.cod_ceg, usina?.usina || sc.uheNome || sc.cod_ceg);
    }
  }
  plantSel.replaceChildren(
    new Option('Todas as selecionadas', ''),
    ...[...plantOptions.entries()].map(([ceg, name]) => new Option(name, ceg))
  );
  if ([...plantSel.options].some((o) => o.value === currentPlant)) {
    plantSel.value = currentPlant;
  } else {
    state.filterPlant = '';
    plantSel.value = '';
  }

  const distinctFilteredCegs = [...new Set(
    (state.filterPlant
      ? state.selectedItems.filter((sc) => sc.cod_ceg === state.filterPlant)
      : state.selectedItems
    ).map((sc) => sc.cod_ceg).filter(Boolean)
  )];
  const officialWrap = document.querySelector('#cmp-official-toggle-wrap');
  const officialInput = document.querySelector('#cmp-include-official');
  const officialAllowed = distinctFilteredCegs.length === 1;
  officialInput.disabled = !officialAllowed;
  if (!officialAllowed) {
    officialInput.checked = false;
  } else {
    officialInput.checked = state.includeOfficial;
  }
  officialWrap.classList.toggle('is-disabled', !officialAllowed);
  officialWrap.title = officialAllowed
    ? 'Incluir o Plano Oficial da usina filtrada como referência na comparação'
    : 'Selecione cenários de uma única UHE (ou filtre por UHE) para incluir o Plano Oficial';

  const startSel = document.querySelector('#cmp-filter-start');
  const endSel = document.querySelector('#cmp-filter-end');
  if (!allMonths.length) {
    startSel.replaceChildren(new Option('—', ''));
    endSel.replaceChildren(new Option('—', ''));
    state.windowStart = '';
    state.windowEnd = '';
  } else {
    startSel.replaceChildren(...allMonths.map((m) => new Option(formatMonthBr(m), m)));
    endSel.replaceChildren(...allMonths.map((m) => new Option(formatMonthBr(m), m)));

    if (!state.windowStart || !allMonths.includes(state.windowStart)) {
      state.windowStart = allMonths[0];
    }
    if (!state.windowEnd || !allMonths.includes(state.windowEnd) || state.windowEnd < state.windowStart) {
      if (state.windowPreset !== 'all') {
        const count = Number(state.windowPreset);
        state.windowEnd = allMonths[Math.min(allMonths.length - 1, count - 1)];
      } else {
        state.windowEnd = allMonths[allMonths.length - 1];
      }
    }
    startSel.value = state.windowStart;
    endSel.value = state.windowEnd;
  }

  const baseSel = document.querySelector('#cmp-filter-baseline');
  const visibleItems = evaluated.filter((item) => item.visible);
  const options = [
    new Option('Sem referência (absoluto)', ''),
    ...visibleItems.map((item) => new Option(item.sc.nome, item.key))
  ];
  baseSel.replaceChildren(...options);
  if (state.baselineKey && visibleItems.some((item) => item.key === state.baselineKey)) {
    baseSel.value = state.baselineKey;
  } else {
    const defaultBase = visibleItems.find((item) => item.sc.isOfficialBaseline) || visibleItems[0] || null;
    state.baselineKey = visibleItems.length >= 2 && defaultBase ? defaultBase.key : '';
    baseSel.value = state.baselineKey;
  }
}

function renderScenarioChips(entries) {
  const container = document.querySelector('#cmp-scenario-chips');
  const pill = document.querySelector('#cmp-selected-pill');
  const clearBtn = document.querySelector('#btn-cmp-clear');
  const customCount = state.selectedItems.length;
  pill.textContent = `${customCount} cenário${customCount === 1 ? '' : 's'}`;
  clearBtn.disabled = customCount === 0;

  if (!entries.length) {
    container.innerHTML = '<span class="cmp-chips-empty">Nenhum cenário importado para comparação.</span>';
    return;
  }

  container.innerHTML = entries.map(({ key, sc, color, visible }) => `
    <div class="cmp-chip${visible ? '' : ' is-hidden'}" style="--chip-color:${escapeHtml(color)}">
      <button type="button" class="cmp-chip-toggle" data-chip-toggle="${escapeHtml(key)}" title="${visible ? 'Ocultar da comparação' : 'Mostrar na comparação'}">
        <span class="cmp-chip-dot"></span>
        <span>${escapeHtml(sc.nome)}</span>
        <span class="cmp-chip-uhe">${escapeHtml(sc.uheNome || '')}</span>
        ${sc.isOfficialBaseline ? '<span class="cmp-chip-badge">Oficial</span>' : (sc.compartilhado_comigo ? '<span class="cmp-chip-badge">Compartilhado</span>' : '')}
      </button>
      ${sc.isOfficialBaseline ? '' : `<button type="button" class="cmp-chip-remove" data-chip-remove="${escapeHtml(key)}" aria-label="Remover ${escapeHtml(sc.nome)}" title="Remover cenário">×</button>`}
    </div>
  `).join('');
}

function renderQuickScenarios() {
  const box = document.querySelector('#cmp-quick-scenarios');
  const chips = document.querySelector('#cmp-quick-chips');
  const recent = state.catalogScenarios.slice(0, 4);
  if (!recent.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  chips.innerHTML = recent.map((sc) => `
    <button type="button" class="sim-btn-mini sim-btn-soft-primary" data-quick-add="${sc.id}">
      + ${escapeHtml(sc.nome)} (${escapeHtml(sc.uheNome || 'UHE')})
    </button>
  `).join('');
}

function formatDeltaBadge(delta, unit = '', decimals = 2) {
  if (delta === null || delta === undefined || !Number.isFinite(delta)) return '';
  if (Math.abs(delta) < 1e-9) return `<span class="cmp-delta is-flat">(=)</span>`;
  const sign = delta > 0 ? '+' : '';
  const cls = delta > 0 ? 'is-pos' : 'is-neg';
  return `<span class="cmp-delta ${cls}">${sign}${fmtNum(delta, decimals)}${unit}</span>`;
}

function renderHighlightKpis(slicedItems, baselineItem) {
  const visible = slicedItems.filter((x) => x.visible && x.slice.lastRes);
  const finCard = document.querySelector('#cmp-kpi-finance');
  const finGrid = document.querySelector('.cmp-kpi-grid');
  const finTooltip = document.querySelector('#cmp-finance-tooltip');
  const finEyebrow = document.querySelector('#cmp-kpi-fin-eyebrow');
  const finVal = document.querySelector('#cmp-kpi-fin-val');
  const finSub = document.querySelector('#cmp-kpi-fin-sub');

  const fin = evaluateComparisonFinance({ slicedItems, baselineItem, dados: state.dados });
  const showFinanceCard = Boolean(fin.visible);
  state.financeTooltipHtml = showFinanceCard ? (fin.tooltipHtml || '') : '';
  if (finCard) {
    finCard.hidden = !showFinanceCard;
    finCard.classList.remove('sim-kpi-ok', 'sim-kpi-warn', 'sim-kpi-alert');
    if (showFinanceCard && fin.tone) finCard.classList.add(`sim-kpi-${fin.tone}`);
  }
  if (finGrid) finGrid.classList.toggle('is-no-finance', !showFinanceCard);
  if (!showFinanceCard && finTooltip) {
    finTooltip.classList.remove('visible');
    finTooltip.setAttribute('aria-hidden', 'true');
  }
  if (showFinanceCard) {
    if (finEyebrow) finEyebrow.textContent = fin.eyebrow || 'VARIAÇÃO FINANCEIRA · AjI (RAG)';
    if (finVal) finVal.textContent = fin.mainValue || '—';
    if (finSub) finSub.textContent = fin.subText || '—';
  }

  if (!visible.length) {
    ['#cmp-kpi-id-val', '#cmp-kpi-fid-val', '#cmp-kpi-risk-val', '#cmp-kpi-hours-val'].forEach((s) => {
      document.querySelector(s).textContent = '—';
    });
    ['#cmp-kpi-id-sub', '#cmp-kpi-fid-sub', '#cmp-kpi-risk-sub', '#cmp-kpi-hours-sub'].forEach((s) => {
      document.querySelector(s).textContent = '—';
    });
    return;
  }

  const withId = visible.filter((x) => x.slice.lastRes?.id_verificado != null);
  const bestId = withId.slice().sort((a, b) => b.slice.lastRes.id_verificado - a.slice.lastRes.id_verificado)[0];
  const worstId = withId.slice().sort((a, b) => a.slice.lastRes.id_verificado - b.slice.lastRes.id_verificado)[0];
  document.querySelector('#cmp-kpi-id-val').textContent = bestId ? fmtPct(bestId.slice.lastRes.id_verificado, 3) : '—';
  document.querySelector('#cmp-kpi-id-sub').textContent = bestId
    ? `${bestId.sc.nome}${withId.length > 1 ? ` · +${fmtNum((bestId.slice.lastRes.id_verificado - worstId.slice.lastRes.id_verificado) * 100, 3)} p.p. vs menor` : ''}`
    : '—';

  const withFid = visible.filter((x) => x.slice.lastRes?.fid_bruto != null);
  const bestFid = withFid.slice().sort((a, b) => b.slice.lastRes.fid_bruto - a.slice.lastRes.fid_bruto)[0];
  document.querySelector('#cmp-kpi-fid-val').textContent = bestFid ? fmtNum(bestFid.slice.lastRes.fid_bruto, 5) : '—';
  document.querySelector('#cmp-kpi-fid-sub').textContent = bestFid
    ? `${bestFid.sc.nome} · Fim ${formatMonthBr(bestFid.slice.lastRes.mes)}`
    : '—';

  const lowestRisk = visible.slice().sort((a, b) => a.slice.riskMonths - b.slice.riskMonths)[0];
  document.querySelector('#cmp-kpi-risk-val').textContent = `${lowestRisk.slice.riskMonths} ${lowestRisk.slice.riskMonths === 1 ? 'mês' : 'meses'}`;
  document.querySelector('#cmp-kpi-risk-sub').textContent = `${lowestRisk.sc.nome} (de ${lowestRisk.slice.rows.length} meses)`;

  const unavail = visible.map((x) => ({
    nome: x.sc.nome,
    hours: (x.slice.totals.HDP || 0) + (x.slice.totals.HDF || 0) + (x.slice.totals.HEDP || 0) + (x.slice.totals.HEDF || 0)
  })).sort((a, b) => a.hours - b.hours);
  const minH = unavail[0];
  const maxH = unavail[unavail.length - 1];
  const spread = maxH.hours - minH.hours;
  document.querySelector('#cmp-kpi-hours-val').textContent = `${fmtNum(minH.hours, 0)} – ${fmtNum(maxH.hours, 0)} h`;
  document.querySelector('#cmp-kpi-hours-sub').textContent = unavail.length > 1
    ? `Diferença de ${fmtNum(spread, 0)} h (${minH.nome} vs ${maxH.nome})`
    : minH.nome;
}

function renderKpiTable(slicedItems, baselineItem) {
  const tbody = document.querySelector('#cmp-kpi-tbody');
  const badge = document.querySelector('#cmp-window-badge');
  badge.textContent = state.windowStart && state.windowEnd
    ? `Janela ${formatMonthBr(state.windowStart)} a ${formatMonthBr(state.windowEnd)}`
    : '—';

  const visible = slicedItems.filter((x) => x.visible);
  if (!visible.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="sim-empty">Todos os cenários estão ocultos. Clique nos chips acima para exibir.</td></tr>';
    return;
  }

  const baseLast = baselineItem?.slice?.lastRes || null;

  tbody.innerHTML = visible.map((item) => {
    const { key, sc, color, evalRes, slice } = item;
    const isBase = baselineItem && baselineItem.key === key;
    const last = slice.lastRes;
    const deltaIdPp = (!isBase && baseLast?.id_verificado != null && last?.id_verificado != null)
      ? (last.id_verificado - baseLast.id_verificado) * 100
      : null;
    const deltaFid = (!isBase && baseLast?.fid_bruto != null && last?.fid_bruto != null)
      ? last.fid_bruto - baseLast.fid_bruto
      : null;

    const hr = evalRes.margem;
    const hrDays = hr ? `${hr.margem_dias_hdp_ug_media >= 0 ? '+' : ''}${fmtNum(hr.margem_dias_hdp_ug_media, 1)} d` : '—';
    const hrHours = hr ? `${hr.margem_horas_hdp_ug_media >= 0 ? '+' : ''}${fmtNum(hr.margem_horas_hdp_ug_media, 0)} h` : '—';
    const expHours = (slice.totals.HRD || 0) + (slice.totals.HDCE || 0);
    const hdpHours = (slice.totals.HDP || 0) + (slice.totals.HEDP || 0);
    const hdfHours = (slice.totals.HDF || 0) + (slice.totals.HEDF || 0);

    const actionsHtml = sc.isOfficialBaseline
      ? `<a class="cmp-row-link" href="/planning.html">Planejamento</a>`
      : `<div class="cmp-row-actions">
          <a class="cmp-row-link" href="/fid-simulator.html?scenario=${sc.id}" title="Abrir no Simulador ID">Simulador</a>
          <a class="cmp-row-link" href="/fid-scenario-planning.html?scenario=${sc.id}" title="Abrir Planejamento do Cenário">Gantt</a>
        </div>`;

    return `
      <tr>
        <td>
          <div class="cmp-scenario-cell">
            <span class="cmp-chip-dot" style="--chip-color:${escapeHtml(color)};margin-top:4px"></span>
            <div class="cmp-scenario-cell-copy">
              <strong>${escapeHtml(sc.nome)}${isBase ? ' <span class="sim-badge sim-badge-info">Base Δ</span>' : ''}</strong>
              <small>${escapeHtml(sc.uheNome || '—')} · ${sc.isOfficialBaseline ? 'Plano Oficial' : (sc.compartilhado_comigo ? `Compartilhado (${sc.criado_por || 'colega'})` : 'Meu cenário')}</small>
            </div>
          </div>
        </td>
        <td>
          <span>${evalRes.horizonte} meses · Ref ${fmtNum(sc.idRefPct, 2)}%</span><br />
          <small>${sc.incluirPlano ? 'C/ plano oficial' : 'Sem plano'} · ${sc.aplicarExpurgos ? 'C/ expurgos' : 'Sem expurgos'}</small>
        </td>
        <td>
          <strong>${fmtPct(last?.id_verificado, 3)}</strong>
          ${formatDeltaBadge(deltaIdPp, ' p.p.', 3)}
        </td>
        <td>
          <strong>${last?.fid_bruto != null ? fmtNum(last.fid_bruto, 5) : '—'}</strong>
          ${formatDeltaBadge(deltaFid, '', 4)}
        </td>
        <td>
          ${slice.minFidRes ? `<strong>${fmtNum(slice.minFidRes.fid_bruto, 4)}</strong><br /><small>${formatMonthBr(slice.minFidRes.mes)}</small>` : '—'}
        </td>
        <td>
          <span class="sim-badge ${slice.riskMonths ? 'sim-badge-danger' : 'sim-badge-ok'}">${slice.riskMonths} / ${slice.rows.length}</span>
        </td>
        <td>${fmtPct(last?.teifa, 2)} / ${fmtPct(last?.teip, 2)}</td>
        <td>
          <strong>${hrDays}</strong><br /><small>${hrHours}</small>
        </td>
        <td>
          <span>${fmtNum(hdpHours, 0)} / ${fmtNum(expHours, 0)} / ${fmtNum(hdfHours, 0)}</span>
        </td>
        <td>${sc.isOfficialBaseline ? 'Oficial' : `${sc.eventos.length}`}</td>
        <td>${actionsHtml}</td>
      </tr>
    `;
  }).join('');
}

function disposeCharts() {
  Object.keys(state.charts).forEach((k) => {
    if (state.charts[k]) {
      state.charts[k].dispose();
      state.charts[k] = null;
    }
  });
}

function getMetricConfig(metric) {
  switch (metric) {
    case 'fid':
      return { title: 'Trajetória Comparativa — FID Bruto', decimals: 4, unit: '', refLine: 1.0, refLabel: 'FID = 1,000' };
    case 'fid_mra':
      return { title: 'Trajetória Comparativa — FID MRA (limitado a 1,000)', decimals: 4, unit: '', refLine: 1.0, refLabel: 'Teto 1,000' };
    case 'teifa':
      return { title: 'Trajetória Comparativa — TEIFa (%)', decimals: 3, unit: '%', refLine: null };
    case 'teip':
      return { title: 'Trajetória Comparativa — TEIP (%)', decimals: 3, unit: '%', refLine: null };
    case 'delta':
      return { title: 'Diferença de ID Verificado vs Cenário Base (p.p.)', decimals: 3, unit: ' p.p.', refLine: 0, refLabel: 'Base (0 p.p.)' };
    case 'id':
    default:
      return { title: 'Trajetória Comparativa — ID Verificado (%)', decimals: 3, unit: '%', refLine: null };
  }
}

function extractTrajectoryPoint(row, baseRow, metric) {
  if (!row) return null;
  if (metric === 'id') return row.id_verificado != null ? Number((row.id_verificado * 100).toFixed(4)) : null;
  if (metric === 'fid') return row.fid_bruto != null ? Number(row.fid_bruto.toFixed(5)) : null;
  if (metric === 'fid_mra') return row.fid_mra != null ? Number(row.fid_mra.toFixed(5)) : null;
  if (metric === 'teifa') return row.teifa != null ? Number((row.teifa * 100).toFixed(4)) : null;
  if (metric === 'teip') return row.teip != null ? Number((row.teip * 100).toFixed(4)) : null;
  if (metric === 'delta') {
    if (row.id_verificado == null || baseRow?.id_verificado == null) return null;
    return Number(((row.id_verificado - baseRow.id_verificado) * 100).toFixed(4));
  }
  return null;
}

function renderTrajectoryChart(slicedItems, baselineItem) {
  const dom = document.querySelector('#cmp-chart-trajectory');
  if (!dom || !window.echarts) return;
  if (!state.charts.trajectory) {
    state.charts.trajectory = window.echarts.init(dom, null, { renderer: 'canvas' });
  }
  const p = getPalette();
  const visible = slicedItems.filter((x) => x.visible);
  const cfg = getMetricConfig(state.metric);
  document.querySelector('#cmp-trajectory-title').textContent = cfg.title;

  const monthsSet = new Set();
  visible.forEach((item) => item.slice.rows.forEach((r) => monthsSet.add(r.mes)));
  const months = [...monthsSet].sort();

  const baseByMonth = new Map((baselineItem?.slice?.rows || []).map((r) => [r.mes, r]));
  const rowMaps = visible.map((item) => new Map(item.slice.rows.map((r) => [r.mes, r])));

  const series = visible.map((item, idx) => {
    const map = rowMaps[idx];
    const data = months.map((m) => extractTrajectoryPoint(map.get(m), baseByMonth.get(m), state.metric));
    return {
      id: item.key,
      name: item.chartName,
      type: 'line',
      smooth: 0.15,
      showSymbol: months.length <= 24,
      symbolSize: 5,
      lineStyle: {
        width: item.sc.isOfficialBaseline ? 2 : 2.6,
        type: item.sc.isOfficialBaseline ? 'dashed' : 'solid',
        color: item.color
      },
      itemStyle: { color: item.color },
      data
    };
  });

  // Referência regulatória quando todos os cenários visíveis são da mesma UHE e métrica é ID
  const cegs = [...new Set(visible.map((v) => v.sc.cod_ceg).filter(Boolean))];
  if (state.metric === 'id' && cegs.length === 1 && visible.length) {
    const refMap = rowMaps[0];
    const referencesDiffer = rowMaps.slice(1).some((rows) => months.some((month) => {
      const reference = rows.get(month)?.id_referencia;
      const firstReference = refMap.get(month)?.id_referencia;
      return reference != null && firstReference != null && reference !== firstReference;
    }));
    series.push({
      id: 'id-reference',
      name: referencesDiffer ? `ID Referência · ${visible[0].chartName}` : 'ID Referência',
      type: 'line',
      showSymbol: false,
      lineStyle: { width: 1.6, type: 'dotted', color: p.text },
      itemStyle: { color: p.text },
      data: months.map((m) => {
        const r = refMap.get(m);
        return r?.id_referencia != null ? Number((r.id_referencia * 100).toFixed(4)) : null;
      })
    });
  }

  if (cfg.refLine !== null && series.length) {
    series[0].markLine = {
      symbol: 'none',
      silent: true,
      lineStyle: { type: 'dashed', width: 1.4, color: p.red },
      label: { formatter: cfg.refLabel, color: p.red, fontSize: 11 },
      data: [{ yAxis: cfg.refLine, name: state.metric === 'delta' && baselineItem
        ? `${cfg.refLabel} · ${baselineItem.chartName}`
        : cfg.refLabel }]
    };
  }

  state.charts.trajectory.setOption({
    backgroundColor: 'transparent',
    animationDuration: 280,
    grid: { left: 60, right: 24, top: 44, bottom: 58 },
    legend: {
      top: 4,
      type: 'scroll',
      textStyle: { color: p.legendText, fontSize: 11 }
    },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', confine: true, isDark: p.dark }),
      formatter: (params) => {
        const list = Array.isArray(params) ? params : [params];
        if (!list.length) return '';
        const axisMonth = list[0].axisValue;
        const basePt = baselineItem ? list.find((pt) => pt.seriesId === baselineItem.key) : null;
        const baseVal = basePt?.value != null ? Number(basePt.value) : null;
        const rows = list
          .filter((pt) => pt.value !== null && pt.value !== undefined)
          .sort((a, b) => Number(b.value) - Number(a.value))
          .map((pt) => {
            const num = Number(pt.value);
            let delta = '';
            let deltaTone = '';
            if (baseVal !== null && pt.seriesId !== baselineItem?.key && pt.seriesId !== 'id-reference' && state.metric !== 'delta') {
              const diff = num - baseVal;
              if (Math.abs(diff) >= 1e-9) {
                delta = `(${diff > 0 ? '+' : ''}${fmtNum(diff, cfg.decimals)})`;
                deltaTone = diff > 0 ? 'pos' : 'neg';
              }
            }
            return {
              label: pt.seriesName,
              value: `${fmtNum(num, cfg.decimals)}${cfg.unit}`,
              color: pt.color,
              delta,
              deltaTone
            };
          });
        return renderTooltipCard({
          title: formatMonthBr(axisMonth),
          badge: cfg.title.split('—').pop()?.trim() || '',
          rows,
          isDark: p.dark
        });
      }
    },
    xAxis: {
      type: 'category',
      data: months,
      axisLine: { lineStyle: { color: p.axisLine } },
      axisLabel: { color: p.text, fontSize: 11, formatter: (v) => formatMonthBr(v) }
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLine: { show: false },
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: {
        color: p.text,
        fontSize: 11,
        formatter: (val) => `${fmtNum(val, cfg.decimals === 4 ? 2 : 2)}${cfg.unit}`
      }
    },
    dataZoom: [
      { type: 'inside', start: 0, end: 100 },
      {
        type: 'slider',
        height: 20,
        bottom: 8,
        backgroundColor: p.zoomBg,
        borderColor: p.zoomBorder,
        fillerColor: p.zoomFiller,
        textStyle: { color: p.text, fontSize: 10 }
      }
    ],
    series
  }, true);
}

function renderHoursChart(slicedItems) {
  const dom = document.querySelector('#cmp-chart-hours');
  if (!dom || !window.echarts) return;
  if (!state.charts.hours) {
    state.charts.hours = window.echarts.init(dom, null, { renderer: 'canvas' });
  }
  const p = getPalette();
  const visible = slicedItems.filter((x) => x.visible);

  const monthsSet = new Set();
  visible.forEach((item) => item.slice.rows.forEach((r) => monthsSet.add(r.mes)));
  const months = [...monthsSet].sort();
  const byMonth = months.length <= 18;
  const buckets = byMonth ? months : [...new Set(months.map((m) => m.slice(0, 4)))].sort();

  const title = byMonth
    ? 'Indisponibilidade Programada + Forçada por Mês (h)'
    : 'Indisponibilidade Programada + Forçada por Ano (h)';
  document.querySelector('#cmp-hours-title').textContent = title;

  const series = visible.map((item) => {
    const agg = new Map();
    for (const r of item.slice.rows) {
      const key = byMonth ? r.mes : r.mes.slice(0, 4);
      const mh = item.evalRes.byMonthHours.get(r.mes);
      if (!mh) continue;
      const hrs = (mh.HDP || 0) + (mh.HDF || 0) + (mh.HEDP || 0) + (mh.HEDF || 0);
      agg.set(key, (agg.get(key) || 0) + hrs);
    }
    return {
      id: item.key,
      name: item.chartName,
      type: 'bar',
      barMaxWidth: 26,
      itemStyle: { color: item.color, borderRadius: [3, 3, 0, 0] },
      data: buckets.map((b) => Number((agg.get(b) || 0).toFixed(2)))
    };
  });

  state.charts.hours.setOption({
    backgroundColor: 'transparent',
    animationDuration: 260,
    grid: { left: 56, right: 16, top: 42, bottom: 32 },
    legend: { top: 4, type: 'scroll', textStyle: { color: p.legendText, fontSize: 11 } },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter: (params) => {
        const list = (Array.isArray(params) ? params : [params])
          .slice()
          .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
        if (!list.length) return '';
        return renderTooltipCard({
          title: String(list[0].axisValue || ''),
          subtitle: 'Indisponibilidade programada + forçada',
          rows: list.map((pt) => ({
            label: pt.seriesName,
            value: `${fmtNum(pt.value, 1)} h`,
            color: pt.color
          })),
          isDark: p.dark
        });
      }
    },
    xAxis: {
      type: 'category',
      data: buckets.map((b) => (byMonth ? formatMonthBr(b) : b)),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisLabel: { color: p.text, fontSize: 11 }
    },
    yAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11, formatter: (v) => `${fmtNum(v, 0)} h` }
    },
    series
  }, true);
}

function renderHeadroomChart(slicedItems) {
  const dom = document.querySelector('#cmp-chart-headroom');
  if (!dom || !window.echarts) return;
  if (!state.charts.headroom) {
    state.charts.headroom = window.echarts.init(dom, null, { renderer: 'canvas' });
  }
  const p = getPalette();
  const visible = slicedItems.filter((x) => x.visible && x.evalRes.margem);
  const ordered = visible.slice().reverse();

  state.charts.headroom.setOption({
    backgroundColor: 'transparent',
    animationDuration: 260,
    grid: { left: 150, right: 44, top: 20, bottom: 28 },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' }, confine: true, isDark: p.dark }),
      formatter: (params) => {
        const pt = Array.isArray(params) ? params[0] : params;
        if (!pt) return '';
        const item = ordered[pt.dataIndex];
        const hr = item?.evalRes?.margem;
        if (!hr) return '';
        const isPos = hr.margem_dias_hdp_ug_media >= 0;
        return renderTooltipCard({
          title: item.chartName,
          subtitle: `Margem regulatória (FID ≥ 1,000) · ${item.sc.uheNome || ''}`,
          badge: isPos ? 'Folga' : 'Déficit',
          accentColor: isPos ? p.green : p.red,
          rows: [
            { label: 'Margem (dias-UG média)', value: `${isPos ? '+' : ''}${fmtNum(hr.margem_dias_hdp_ug_media, 1)} d`, color: isPos ? p.green : p.red },
            { label: 'Margem (horas HDP)', value: `${isPos ? '+' : ''}${fmtNum(hr.margem_horas_hdp_ug_media, 0)} h` },
            { label: 'FID final', value: fmtNum(hr.fid_atual, 4), muted: true }
          ],
          isDark: p.dark
        });
      }
    },
    xAxis: {
      type: 'value',
      splitLine: { lineStyle: { color: p.grid } },
      axisLabel: { color: p.text, fontSize: 11, formatter: (v) => `${fmtNum(v, 0)} d` }
    },
    yAxis: {
      type: 'category',
      data: ordered.map((x) => x.chartName),
      axisLine: { lineStyle: { color: p.axisLine } },
      axisLabel: {
        color: p.text,
        fontSize: 11,
        width: 136,
        overflow: 'truncate'
      }
    },
    series: [{
      type: 'bar',
      barMaxWidth: 26,
      data: ordered.map((item) => {
        const val = item.evalRes.margem.margem_dias_hdp_ug_media || 0;
        return {
          value: val,
          itemStyle: {
            color: val >= 0 ? p.green : p.red,
            borderRadius: val >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4]
          }
        };
      }),
      label: {
        show: true,
        position: 'right',
        color: p.legendText,
        fontSize: 11,
        formatter: (pt) => `${pt.value >= 0 ? '+' : ''}${fmtNum(pt.value, 1)} d`
      }
    }]
  }, true);
}

function getMonthlyTableValue(item, mes, metric) {
  if (metric === 'hdp_mes') {
    const mh = item.evalRes.byMonthHours.get(mes);
    return mh ? (mh.HDP || 0) + (mh.HDF || 0) + (mh.HEDP || 0) + (mh.HEDF || 0) : null;
  }
  const row = item.slice.rows.find((r) => r.mes === mes);
  if (!row) return null;
  if (metric === 'id_verificado') return row.id_verificado != null ? row.id_verificado * 100 : null;
  if (metric === 'teifa') return row.teifa != null ? row.teifa * 100 : null;
  if (metric === 'teip') return row.teip != null ? row.teip * 100 : null;
  return row[metric] ?? null;
}

function renderMonthlyTable(slicedItems, baselineItem) {
  const thead = document.querySelector('#cmp-monthly-thead');
  const tbody = document.querySelector('#cmp-monthly-tbody');
  const visible = slicedItems.filter((x) => x.visible);

  if (!visible.length) {
    thead.innerHTML = '';
    tbody.innerHTML = '<tr><td class="sim-empty">Nenhum cenário visível.</td></tr>';
    return;
  }

  const monthsSet = new Set();
  visible.forEach((item) => item.slice.rows.forEach((r) => monthsSet.add(r.mes)));
  const months = [...monthsSet].sort();

  const decimals = state.tableMetric === 'fid_bruto' || state.tableMetric === 'fid_mra' ? 4
    : state.tableMetric === 'hdp_mes' ? 1 : 3;
  const unit = state.tableMetric === 'hdp_mes' ? ' h'
    : (state.tableMetric === 'fid_bruto' || state.tableMetric === 'fid_mra') ? '' : '%';

  thead.innerHTML = `<tr><th>Competência</th>${visible.map((item) => `<th>${escapeHtml(item.sc.nome)}</th>`).join('')}</tr>`;
  tbody.innerHTML = months.map((mes) => {
    const baseVal = baselineItem ? getMonthlyTableValue(baselineItem, mes, state.tableMetric) : null;
    const cells = visible.map((item) => {
      const val = getMonthlyTableValue(item, mes, state.tableMetric);
      if (val === null || val === undefined) return '<td>—</td>';
      const isBase = baselineItem && baselineItem.key === item.key;
      const delta = (!isBase && baseVal !== null && baseVal !== undefined) ? val - baseVal : null;
      const deltaHtml = delta !== null && Math.abs(delta) >= 1e-9
        ? ` <small class="cmp-delta ${delta > 0 ? 'is-pos' : 'is-neg'}">(${delta > 0 ? '+' : ''}${fmtNum(delta, decimals)})</small>`
        : '';
      return `<td>${fmtNum(val, decimals)}${unit}${deltaHtml}</td>`;
    }).join('');
    return `<tr><td><strong>${formatMonthBr(mes)}</strong></td>${cells}</tr>`;
  }).join('');
}

function exportComparisonCsv() {
  const entries = getActiveComparisonEntries();
  const evaluated = evaluateEntries(entries);
  const sliced = evaluated.map((item) => ({
    ...item,
    slice: sliceScenarioMetrics(item.evalRes, state.windowStart, state.windowEnd)
  }));
  const visible = sliced.filter((x) => x.visible);
  if (!visible.length) return;

  const monthsSet = new Set();
  visible.forEach((item) => item.slice.rows.forEach((r) => monthsSet.add(r.mes)));
  const months = [...monthsSet].sort();

  const header = ['Competencia', ...visible.map((v) => v.sc.nome)];
  const lines = [header.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(';')];
  for (const mes of months) {
    const row = [formatMonthBr(mes)];
    for (const item of visible) {
      const val = getMonthlyTableValue(item, mes, state.tableMetric);
      row.push(val != null ? String(Number(val.toFixed(6))).replace('.', ',') : '');
    }
    lines.push(row.join(';'));
  }

  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `comparacao-cenarios-${state.tableMetric}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function renderAll() {
  const entries = getActiveComparisonEntries();
  renderScenarioChips(entries);

  const emptyEl = document.querySelector('#cmp-empty-state');
  const contentEl = document.querySelector('#cmp-content');

  if (!state.selectedItems.length) {
    emptyEl.hidden = false;
    contentEl.hidden = true;
    showBanner('');
    renderQuickScenarios();
    syncFilterControls([], []);
    disposeCharts();
    return;
  }

  emptyEl.hidden = true;
  contentEl.hidden = false;

  const evaluated = evaluateEntries(entries);
  const allMonths = collectAllMonths(evaluated);
  syncFilterControls(allMonths, evaluated);

  const nameCounts = new Map([['ID Referência', 1]]);
  for (const { sc } of evaluated) nameCounts.set(sc.nome, (nameCounts.get(sc.nome) || 0) + 1);
  const slicedItems = evaluated.map((item) => {
    const { sc } = item;
    const suffix = sc.isOfficialBaseline ? 'Plano oficial' : `#${sc.id}`;
    return {
      ...item,
      chartName: nameCounts.get(sc.nome) > 1 ? `${sc.nome} · ${suffix}` : sc.nome,
      slice: sliceScenarioMetrics(item.evalRes, state.windowStart, state.windowEnd)
    };
  });

  const visibleItems = slicedItems.filter((item) => item.visible);
  if (visibleItems.length === 1) {
    showBanner('Você está visualizando 1 cenário. Clique em "+ Importar cenários" ou ative "Incluir Plano Oficial" para comparar dois ou mais cenários.', 'warning');
  } else {
    showBanner('');
  }

  const baselineItem = slicedItems.find((x) => x.visible && x.key === state.baselineKey) || null;
  renderHighlightKpis(slicedItems, baselineItem);
  renderKpiTable(slicedItems, baselineItem);
  renderTrajectoryChart(slicedItems, baselineItem);
  renderHoursChart(slicedItems);
  renderHeadroomChart(slicedItems);
  for (const button of document.querySelectorAll('[data-cmp-chart-export]')) {
    const key = button.dataset.cmpChartExport;
    button.disabled = !state.charts[key] || !visibleItems.some(({ slice, evalRes }) => (
      key === 'headroom' ? evalRes.margem : slice.rows.length
    ));
  }
  renderMonthlyTable(slicedItems, baselineItem);
}

function getFilteredImportScenarios() {
  const term = state.importSearch.trim().toLowerCase();
  return state.catalogScenarios.filter((sc) => {
    if (state.importScope === 'mine' && sc.compartilhado_comigo) return false;
    if (state.importScope === 'shared' && !sc.compartilhado_comigo) return false;
    if (state.importPlant && sc.cod_ceg !== state.importPlant) return false;
    if (!term) return true;
    const hay = `${sc.nome || ''} ${sc.uheNome || ''} ${sc.criado_por || ''} ${sc.descricao || ''}`.toLowerCase();
    return hay.includes(term);
  });
}

function renderImportModalList() {
  const allCount = state.catalogScenarios.length;
  const mineCount = state.catalogScenarios.filter((s) => !s.compartilhado_comigo).length;
  const sharedCount = allCount - mineCount;
  document.querySelector('#cmp-tab-all').textContent = String(allCount);
  document.querySelector('#cmp-tab-mine').textContent = String(mineCount);
  document.querySelector('#cmp-tab-shared').textContent = String(sharedCount);

  const filtered = getFilteredImportScenarios();
  const statusEl = document.querySelector('#cmp-import-status');
  const tbody = document.querySelector('#cmp-import-tbody');
  const alreadyIds = new Set(state.selectedItems.filter((s) => !s.isOfficialBaseline).map((s) => Number(s.id)));

  if (!filtered.length) {
    statusEl.textContent = allCount ? 'Nenhum cenário corresponde aos filtros.' : 'Nenhum cenário salvo ou compartilhado disponível.';
    tbody.innerHTML = '';
  } else {
    statusEl.textContent = `${filtered.length} cenário(s) disponível(is).`;
    tbody.innerHTML = filtered.map((sc) => {
      const id = Number(sc.id);
      const isAdded = alreadyIds.has(id);
      const checked = isAdded || state.importCheckedIds.has(id);
      const updated = sc.alterado_em || sc.criado_em;
      const updatedStr = updated ? new Date(updated).toLocaleDateString('pt-BR') : '—';
      const accessBadge = sc.compartilhado_comigo
        ? `<span class="sim-badge sim-badge-info">Compartilhado (${escapeHtml(sc.criado_por || 'colega')})</span>`
        : '<span class="sim-badge sim-badge-neutral">Meu cenário</span>';
      return `
        <tr data-import-row="${id}" class="${isAdded ? 'is-already-added' : ''}">
          <td class="cmp-col-check">
            <input type="checkbox" data-import-check="${id}" ${checked ? 'checked' : ''} ${isAdded ? 'disabled' : ''} aria-label="Selecionar ${escapeHtml(sc.nome)}" />
          </td>
          <td>
            <strong>${escapeHtml(sc.nome)}</strong>
            ${isAdded ? ' <span class="sim-badge sim-badge-ok">Já importado</span>' : ''}
            ${sc.descricao ? `<br /><small>${escapeHtml(sc.descricao)}</small>` : ''}
          </td>
          <td>${escapeHtml(sc.uheNome || '—')}</td>
          <td>${sc.horizonte_meses || 24}m</td>
          <td>${sc.eventos_count ?? 0}</td>
          <td>${accessBadge}</td>
          <td>${updatedStr}</td>
        </tr>
      `;
    }).join('');
  }

  const newCount = [...state.importCheckedIds].filter((id) => !alreadyIds.has(id)).length;
  document.querySelector('#cmp-import-count').textContent = `${newCount} novo(s) selecionado(s)`;
  document.querySelector('#btn-cmp-confirm-import').disabled = newCount === 0;
}

function openImportModal() {
  state.importCheckedIds.clear();
  const plantSel = document.querySelector('#cmp-import-plant');
  const usinas = [...new Map(
    state.catalogScenarios
      .filter((s) => s.cod_ceg)
      .map((s) => [s.cod_ceg, s.uheNome || s.cod_ceg])
  ).entries()].sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'));
  plantSel.replaceChildren(
    new Option('Todas as UHEs', ''),
    ...usinas.map(([ceg, name]) => new Option(name, ceg))
  );
  plantSel.value = state.importPlant;
  renderImportModalList();
  document.querySelector('#modal-import-scenarios').showModal();
}

async function loadInitialData() {
  const [dados, scenariosRes] = await Promise.all([
    getJson('/api/fid-simulator/data'),
    getJson('/api/fid-simulator/scenarios')
  ]);
  state.dados = dados;
  state.catalogScenarios = Array.isArray(scenariosRes?.items) ? scenariosRes.items : [];
  document.querySelector('#cmp-ons-base').textContent = dados.mes_base || '—';

  const params = new URLSearchParams(window.location.search);
  state.navigationScenarioId = params.get('scenario') || '';
  const rawScenarios = params.get('scenarios') || params.get('scenario') || '';
  const urlIds = rawScenarios
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const allowedIds = new Set(state.catalogScenarios.map((s) => Number(s.id)));
  const validUrlIds = urlIds.filter((id) => allowedIds.has(id));

  if (validUrlIds.length) {
    await addScenariosByIds(validUrlIds);
  } else {
    renderAll();
  }
}

function bindEvents() {

  document.querySelector('#cmp-refresh')?.addEventListener('click', () => {
    state.scenarioDetailsCache.clear();
    void loadInitialData();
  });

  // Tooltip de memória de cálculo no card financeiro (mesmo estilo e comportamento do Gantt)
  const finCard = document.querySelector('#cmp-kpi-finance');
  const finTooltip = document.querySelector('#cmp-finance-tooltip');
  if (finCard && finTooltip) {
    let hideTimer = null;
    const positionTip = (clientX, clientY) => {
      const margin = 12;
      const rect = finTooltip.getBoundingClientRect();
      const cardRect = finCard.getBoundingClientRect();
      const x = Number.isFinite(clientX) ? clientX + 14 : cardRect.left;
      const y = Number.isFinite(clientY) ? clientY + 14 : cardRect.bottom + 8;
      const left = Math.max(margin, Math.min(window.innerWidth - rect.width - margin, x));
      const top = Math.max(margin, Math.min(window.innerHeight - rect.height - margin, y));
      finTooltip.style.left = `${Math.round(left)}px`;
      finTooltip.style.top = `${Math.round(top)}px`;
    };
    const showTip = (event) => {
      if (!state.financeTooltipHtml) return;
      clearTimeout(hideTimer);
      finTooltip.innerHTML = state.financeTooltipHtml;
      finTooltip.classList.add('visible');
      finTooltip.setAttribute('aria-hidden', 'false');
      positionTip(event?.clientX, event?.clientY);
    };
    const scheduleHide = () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        finTooltip.classList.remove('visible');
        finTooltip.setAttribute('aria-hidden', 'true');
      }, 120);
    };
    finCard.addEventListener('mouseenter', showTip);
    finCard.addEventListener('mousemove', (e) => {
      if (finTooltip.classList.contains('visible')) positionTip(e.clientX, e.clientY);
    });
    finCard.addEventListener('mouseleave', scheduleHide);
    finCard.addEventListener('focus', () => showTip(null));
    finCard.addEventListener('blur', scheduleHide);
    finTooltip.addEventListener('mouseenter', () => clearTimeout(hideTimer));
    finTooltip.addEventListener('mouseleave', scheduleHide);
  }

  document.querySelector('#btn-cmp-import')?.addEventListener('click', openImportModal);
  document.querySelector('#btn-cmp-empty-import')?.addEventListener('click', openImportModal);
  document.querySelector('#cmp-navigation-scenario').addEventListener('change', (event) => {
    state.navigationScenarioId = event.target.value;
    syncComparisonUrl();
  });

  document.querySelector('#btn-cmp-clear')?.addEventListener('click', () => {
    state.selectedItems = [];
    state.hiddenKeys.clear();
    state.baselineKey = '';
    state.includeOfficial = false;
    syncComparisonUrl();
    renderAll();
  });

  document.querySelector('#cmp-quick-chips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick-add]');
    if (!btn) return;
    void addScenariosByIds([Number(btn.dataset.quickAdd)]);
  });

  document.querySelector('#cmp-scenario-chips')?.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('[data-chip-remove]');
    if (removeBtn) {
      removeScenarioByKey(removeBtn.dataset.chipRemove);
      return;
    }
    const toggleBtn = e.target.closest('[data-chip-toggle]');
    if (toggleBtn) {
      const key = toggleBtn.dataset.chipToggle;
      if (state.hiddenKeys.has(key)) state.hiddenKeys.delete(key);
      else state.hiddenKeys.add(key);
      renderAll();
    }
  });

  document.querySelector('#cmp-include-official')?.addEventListener('change', (e) => {
    state.includeOfficial = e.target.checked;
    renderAll();
  });

  document.querySelector('#cmp-filter-plant')?.addEventListener('change', (e) => {
    state.filterPlant = e.target.value;
    state.windowStart = '';
    state.windowEnd = '';
    renderAll();
  });

  document.querySelector('#cmp-filter-start')?.addEventListener('change', (e) => {
    state.windowStart = e.target.value;
    state.windowPreset = 'all';
    document.querySelectorAll('[data-window-preset]').forEach((b) => b.classList.remove('is-active'));
    renderAll();
  });

  document.querySelector('#cmp-filter-end')?.addEventListener('change', (e) => {
    state.windowEnd = e.target.value;
    state.windowPreset = 'all';
    document.querySelectorAll('[data-window-preset]').forEach((b) => b.classList.remove('is-active'));
    renderAll();
  });

  document.querySelectorAll('[data-window-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.windowPreset = btn.dataset.windowPreset;
      document.querySelectorAll('[data-window-preset]').forEach((b) => b.classList.toggle('is-active', b === btn));
      state.windowStart = '';
      state.windowEnd = '';
      renderAll();
    });
  });

  document.querySelector('#cmp-filter-baseline')?.addEventListener('change', (e) => {
    state.baselineKey = e.target.value;
    renderAll();
  });

  document.querySelector('#cmp-metric-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-metric]');
    if (!btn) return;
    state.metric = btn.dataset.metric;
    document.querySelectorAll('#cmp-metric-tabs .sim-seg').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderAll();
  });

  document.querySelector('#cmp-table-metric')?.addEventListener('change', (e) => {
    state.tableMetric = e.target.value;
    renderAll();
  });

  document.querySelector('#btn-cmp-export-csv')?.addEventListener('click', exportComparisonCsv);
  for (const button of document.querySelectorAll('[data-cmp-chart-export]')) {
    button.addEventListener('click', async () => {
      const key = button.dataset.cmpChartExport;
      const chart = state.charts[key];
      if (!chart) return;
      try {
        const title = button.closest('.sim-chart-panel').querySelector('h2').textContent;
        const exported = await downloadComparisonChartPng(chart, { title, palette: getPalette(), headroom: key === 'headroom' });
        if (!exported) showBanner('Exiba pelo menos um cenário com dados no gráfico para exportar o PNG.');
      } catch {
        showBanner('Não foi possível exportar o gráfico como PNG.', 'error');
      }
    });
  }

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  });

  document.querySelector('#cmp-import-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scope]');
    if (!btn) return;
    state.importScope = btn.dataset.scope;
    document.querySelectorAll('#cmp-import-tabs .sim-seg').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    renderImportModalList();
  });

  document.querySelector('#cmp-import-plant')?.addEventListener('change', (e) => {
    state.importPlant = e.target.value;
    renderImportModalList();
  });

  document.querySelector('#cmp-import-search')?.addEventListener('input', (e) => {
    state.importSearch = e.target.value;
    renderImportModalList();
  });

  document.querySelector('#cmp-import-check-all')?.addEventListener('change', (e) => {
    const alreadyIds = new Set(state.selectedItems.filter((s) => !s.isOfficialBaseline).map((s) => Number(s.id)));
    const filtered = getFilteredImportScenarios();
    for (const sc of filtered) {
      const id = Number(sc.id);
      if (alreadyIds.has(id)) continue;
      if (e.target.checked) state.importCheckedIds.add(id);
      else state.importCheckedIds.delete(id);
    }
    renderImportModalList();
  });

  document.querySelector('#cmp-import-tbody')?.addEventListener('click', (e) => {
    const chk = e.target.closest('input[data-import-check]');
    const row = e.target.closest('tr[data-import-row]');
    if (!row) return;
    const id = Number(row.dataset.importRow);
    const alreadyIds = new Set(state.selectedItems.filter((s) => !s.isOfficialBaseline).map((s) => Number(s.id)));
    if (alreadyIds.has(id)) return;
    if (chk) {
      if (chk.checked) state.importCheckedIds.add(id);
      else state.importCheckedIds.delete(id);
    } else {
      if (state.importCheckedIds.has(id)) state.importCheckedIds.delete(id);
      else state.importCheckedIds.add(id);
    }
    renderImportModalList();
  });

  document.querySelector('#btn-cmp-confirm-import')?.addEventListener('click', async () => {
    const ids = [...state.importCheckedIds];
    document.querySelector('#modal-import-scenarios').close();
    await addScenariosByIds(ids);
  });

  window.addEventListener('themechange', () => {
    if (state.selectedItems.length) renderAll();
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      Object.values(state.charts).forEach((ch) => ch?.resize?.());
    }, 120);
  }, { passive: true });
}

async function init() {
  replaceLocalIcons();
  bindEvents();
  try {
    await initializeAuthenticatedPage();
    const deadline = Date.now() + 8000;
    while (!window.echarts && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }
    await loadInitialData();
  } catch (err) {
    showBanner(err?.message || 'Não foi possível carregar o comparador de cenários.', 'error');
  }
}

void init();
