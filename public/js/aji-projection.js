import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js?v=20261217-aji-page';
import { replaceLocalIcons } from './icons.js';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import { exportTableToPng } from './table-to-png.mjs?v=20261217-aji-page';
import {
  buildOfficialBaselineScenario,
  evaluateScenarioProjection,
  normalizeScenario
} from './fid-scenario-model.mjs?v=20261204-5';
import {
  AJI_CONCESSION_END_YEAR,
  AJI_ILS_CEG,
  AJI_JUP_CEG,
  DEFAULT_ID_REF_AJI,
  PLANT_SCOPE_LABELS,
  buildAjiPngFilename,
  buildAjiProjectionModel,
  buildCutoffIdMapFromResults,
  computeAjiKpis,
  monthsBetween,
  sliceProjectionRows
} from './aji-projection-model.mjs?v=20261217-aji-v2';

const state = {
  dados: null,
  scenariosCatalog: [],
  scenarioDetailsCache: new Map(),
  officialCutoffs: {
    ils: new Map(),
    jup: new Map()
  },
  selectedScenarioId: {
    ils: 'official',
    jup: 'official'
  },
  compareScenarioId: {
    ils: 'official',
    jup: 'official'
  },
  activeCutoffs: {
    ils: new Map(),
    jup: new Map()
  },
  compareCutoffs: {
    ils: new Map(),
    jup: new Map()
  },
  scope: 'both', // 'both' | 'ils' | 'jup'
  startCycle: '2026/27',
  endCycle: '2047/48',
  mainMetric: 'aji_annual', // 'aji_annual' | 'aji_cumulative' | 'idv' | 'gag' | 'ipca_gag' | 'delta_base'
  ipcaOverrides: {},
  idOverridesIls: {},
  idOverridesJup: {},
  model: null,
  slicedRows: [],
  kpis: null,
  chart: null
};

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

const fmtNum = (v, d = 2) => (v != null && Number.isFinite(Number(v))
  ? Number(v).toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d })
  : '—');

const IPCA_DECIMALS = 3;
const ID_DECIMALS = 4;

const fmtPct = (v, d) => (v != null && Number.isFinite(Number(v)) ? `${fmtNum(Number(v) * 100, d)}%` : '—');

const fmtSignedPctPoints = (v, d = 2) => {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const pts = Number(v) * 100;
  const sign = pts > 0 ? '+' : pts < 0 ? '−' : '';
  return `${sign}${fmtNum(Math.abs(pts), d)} p.p.`;
};

function fmtBrlCompact(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  const abs = Math.abs(n);
  const sign = n < 0 ? '−' : '';
  if (abs >= 1e9) return `${sign}R$ ${fmtNum(abs / 1e9, 2)} bi`;
  if (abs >= 1e6) return `${sign}R$ ${fmtNum(abs / 1e6, 2)} mi`;
  if (abs >= 1e3) return `${sign}R$ ${fmtNum(abs / 1e3, 1)} mil`;
  return `${sign}R$ ${fmtNum(abs, 2)}`;
}

function fmtSignedBrlCompact(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  if (Math.abs(n) < 0.01) return 'R$ 0,00';
  const sign = n > 0 ? '+' : '−';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${sign}R$ ${fmtNum(abs / 1e9, 2)} bi`;
  if (abs >= 1e6) return `${sign}R$ ${fmtNum(abs / 1e6, 2)} mi`;
  if (abs >= 1e3) return `${sign}R$ ${fmtNum(abs / 1e3, 1)} mil`;
  return `${sign}R$ ${fmtNum(abs, 2)}`;
}

function fmtBrlExact(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return Number(value).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function fmtCutoffShort(corteMes) {
  if (!corteMes || !/^\d{4}-\d{2}$/.test(corteMes)) return '—';
  const [y, m] = corteMes.split('-');
  const names = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  return `${names[Number(m) - 1] || m}/${y.slice(2)}`;
}

function showBanner(text) {
  const el = document.getElementById('aji-banner');
  if (!el) return;
  el.hidden = !text;
  el.textContent = text || '';
}

function showToast(message) {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('visible'), 2600);
}

function getPalette() {
  const s = getComputedStyle(document.documentElement);
  const c = (name, fb) => s.getPropertyValue(`--color-${name}`).trim() || fb;
  const dark = document.documentElement.dataset.theme === 'dark';
  return {
    dark,
    bg: dark ? c('surface-container-low', '#181c20') : '#ffffff',
    outerBg: dark ? c('background', '#101418') : '#eef2f6',
    text: c('on-surface-variant', dark ? '#b8c4d0' : '#4a6075'),
    title: c('on-surface', dark ? '#e4ebf2' : '#102438'),
    grid: dark ? 'rgba(148, 173, 198, 0.16)' : 'rgba(18, 70, 128, 0.10)',
    border: c('outline-variant', dark ? '#42474e' : '#c6d3e0'),
    ils: dark ? '#3eb4e4' : '#005bac',
    jup: dark ? '#4ade80' : '#00a859',
    total: dark ? '#fbbf24' : '#e07a16',
    base: dark ? '#94a3b8' : '#64748b',
    compare: dark ? '#f59e0b' : '#d97706',
    ipca: dark ? '#c084fc' : '#7c3aed',
    pos: dark ? '#4ade80' : '#15803d',
    neg: dark ? '#f87171' : '#c9372c'
  };
}

const resizeObserver = typeof ResizeObserver !== 'undefined'
  ? new ResizeObserver((entries) => {
    for (const entry of entries) {
      const inst = window.echarts?.getInstanceByDom(entry.target);
      if (inst) inst.resize();
    }
  })
  : null;

function getMainChart() {
  const el = document.getElementById('chart-aji-main');
  if (!el || typeof window.echarts === 'undefined') return null;
  if (state.chart && state.chart.getDom() !== el) {
    state.chart.dispose();
    state.chart = null;
  }
  if (!state.chart) {
    state.chart = window.echarts.init(el);
    resizeObserver?.observe(el);
  }
  return state.chart;
}

function normalizePlantText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function extractScenarioItems(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.items?.items)) return payload.items.items;
  return [];
}

async function fetchScenariosCatalog() {
  let lastError = null;
  for (const endpoint of ['/api/aji-projection/scenarios', '/api/fid-simulator/scenarios']) {
    try {
      const res = await getJson(endpoint, { dedupe: false });
      const items = extractScenarioItems(res);
      if (items.length > 0) return { items, error: null };
    } catch (err) {
      lastError = err;
    }
  }
  return { items: [], error: lastError };
}

async function fetchScenarioDetail(numId) {
  let lastError = null;
  for (const endpoint of [`/api/aji-projection/scenarios/${numId}`, `/api/fid-simulator/scenarios/${numId}`]) {
    try {
      const res = await getJson(endpoint, { dedupe: false });
      const item = res?.item || res;
      if (item && typeof item === 'object') return item;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error(`Não foi possível carregar o cenário #${numId}.`);
}

function getPlantIdByCeg(codCeg) {
  const usina = (state.dados?.usinas || []).find((u) => u.cod_ceg === codCeg);
  return usina?.plantId != null ? Number(usina.plantId) : null;
}

function listScenariosForPlant(plantKey) {
  const codCeg = plantKey === 'ils' ? AJI_ILS_CEG : AJI_JUP_CEG;
  const plantId = getPlantIdByCeg(codCeg);
  const nameTokens = plantKey === 'ils' ? ['ILHA SOLTEIRA', 'ILS'] : ['JUPIA', 'JUP'];
  return (state.scenariosCatalog || []).filter((sc) => {
    if (!sc || typeof sc !== 'object') return false;
    if (sc.cod_ceg && String(sc.cod_ceg).trim() === codCeg) return true;
    if (plantId != null && sc.plantId != null && Number(sc.plantId) === plantId) return true;
    const normName = normalizePlantText(sc.uheNome || sc.uheSigla);
    return normName ? nameTokens.some((tok) => normName === tok || normName.includes(tok)) : false;
  });
}

function getScenarioNameById(plantKey, id) {
  if (!id || id === 'official') {
    return plantKey === 'ils' ? 'Plano Oficial (ILS)' : 'Plano Oficial (JUP)';
  }
  const found = state.scenariosCatalog.find((s) => String(s.id) === String(id));
  return found?.nome || `Cenário #${id}`;
}

function getPrimaryScenarioName(plantKey) {
  return getScenarioNameById(plantKey, state.selectedScenarioId[plantKey]);
}

function getCompareScenarioName(plantKey) {
  return getScenarioNameById(plantKey, state.compareScenarioId[plantKey]);
}

function isCustomSingleCompare() {
  if (state.scope === 'both') return false;
  return state.compareScenarioId[state.scope] !== 'official';
}

function getScenarioSummarySubtitle() {
  if (state.scope === 'both') {
    return `ILS: ${getPrimaryScenarioName('ils')} · JUP: ${getPrimaryScenarioName('jup')}`;
  }
  const plantKey = state.scope;
  const nameA = getPrimaryScenarioName(plantKey);
  const nameB = getCompareScenarioName(plantKey);
  if (state.selectedScenarioId[plantKey] === state.compareScenarioId[plantKey]) {
    return `${PLANT_SCOPE_LABELS[plantKey]}: ${nameA}`;
  }
  return `${PLANT_SCOPE_LABELS[plantKey]}: ${nameA} vs. ${nameB}`;
}

function tagClassForGroup(group) {
  if (group === 'homologado') return 'aji-tag-hom';
  if (group === 'historico') return 'aji-tag-hist';
  if (group === 'fcst') return 'aji-tag-fcst';
  return 'aji-tag-ipca';
}

function computeHorizonToConcessionEnd(dados) {
  const mesBase = dados?.mes_base || new Date().toISOString().slice(0, 7);
  return Math.max(24, monthsBetween(mesBase, `${AJI_CONCESSION_END_YEAR - 1}-12`));
}

function evaluateOfficialCutoffsForPlant(dados, codCeg) {
  const usina = (dados?.usinas || []).find((u) => u.cod_ceg === codCeg);
  if (!usina) return new Map();
  const horizonte = computeHorizonToConcessionEnd(dados);
  const officialScenario = buildOfficialBaselineScenario(dados, codCeg, horizonte);
  const evaluated = evaluateScenarioProjection(dados, officialScenario, { horizonteOverride: horizonte });
  return buildCutoffIdMapFromResults(evaluated.resultados);
}

async function resolveCutoffsForScenarioId(plantKey, id) {
  if (!id || id === 'official') {
    return state.officialCutoffs[plantKey];
  }
  const numId = Number(id);
  let detail = state.scenarioDetailsCache.get(numId);
  if (!detail) {
    detail = await fetchScenarioDetail(numId);
    state.scenarioDetailsCache.set(numId, detail);
  }
  const normalized = normalizeScenario(detail, state.dados);
  const horizonte = computeHorizonToConcessionEnd(state.dados);
  const evaluated = evaluateScenarioProjection(state.dados, normalized, {
    horizonteOverride: Math.max(normalized.horizonte_meses || 24, horizonte)
  });
  return buildCutoffIdMapFromResults(evaluated.resultados);
}

function recomputeModel() {
  if (!state.dados) return;
  const ssot = state.dados.financeiro_ssot || {};
  const singlePlant = state.scope === 'ils' || state.scope === 'jup';
  const useSimGagForBase = singlePlant && isCustomSingleCompare();

  state.model = buildAjiProjectionModel({
    rawCycles: ssot.aji_ciclos || [],
    endCycleYear: ssot.fim_concessao_ano || AJI_CONCESSION_END_YEAR,
    ilsScenarioCutoffs: state.activeCutoffs.ils,
    jupScenarioCutoffs: state.activeCutoffs.jup,
    ilsOfficialCutoffs: state.officialCutoffs.ils,
    jupOfficialCutoffs: state.officialCutoffs.jup,
    ilsBaseCutoffs: state.scope === 'ils' ? state.compareCutoffs.ils : state.officialCutoffs.ils,
    jupBaseCutoffs: state.scope === 'jup' ? state.compareCutoffs.jup : state.officialCutoffs.jup,
    useSimGagForBase,
    ipcaOverrides: state.ipcaOverrides,
    idOverridesIls: state.idOverridesIls,
    idOverridesJup: state.idOverridesJup,
    fatorPrecisao: 4
  });
  state.slicedRows = sliceProjectionRows(state.model.rows, state.startCycle, state.endCycle);
  state.kpis = computeAjiKpis(state.slicedRows, {
    scope: state.scope,
    historicalIpcaRate: state.model.historicalIpcaRate
  });
}

function syncCycleSelects() {
  if (!state.model) return;
  const startSel = document.getElementById('aji-cycle-start');
  const endSel = document.getElementById('aji-cycle-end');
  const labels = state.model.rows.map((r) => r.cicloLabel);
  if (!labels.includes(state.startCycle)) state.startCycle = labels.includes('2026/27') ? '2026/27' : labels[0];
  if (!labels.includes(state.endCycle)) state.endCycle = labels[labels.length - 1];
  if (state.startCycle > state.endCycle) state.endCycle = state.startCycle;

  const fill = (sel, current) => {
    sel.replaceChildren(...labels.map((label) => {
      const opt = document.createElement('option');
      opt.value = label;
      opt.textContent = label;
      return opt;
    }));
    sel.value = current;
  };
  fill(startSel, state.startCycle);
  fill(endSel, state.endCycle);
}

function buildScenarioOptions(plantKey) {
  const defaultLabel = plantKey === 'ils' ? 'Plano Oficial — Ilha Solteira' : 'Plano Oficial — Jupiá';
  const list = listScenariosForPlant(plantKey);
  const options = [new Option(defaultLabel, 'official')];
  for (const sc of list) {
    const ownerTag = sc.isOwner ? '' : ` · ${sc.criado_por || 'Compartilhado'}`;
    options.push(new Option(`${sc.nome}${ownerTag}`, String(sc.id)));
  }
  return options;
}

function syncScenarioSelects() {
  const setSelect = (elId, plantKey, targetValue) => {
    const sel = document.getElementById(elId);
    if (!sel) return targetValue;
    sel.replaceChildren(...buildScenarioOptions(plantKey));
    const resolved = [...sel.options].some((o) => o.value === targetValue) ? targetValue : 'official';
    sel.value = resolved;
    return resolved;
  };

  state.selectedScenarioId.ils = setSelect('aji-scenario-ils', 'ils', state.selectedScenarioId.ils);
  state.selectedScenarioId.jup = setSelect('aji-scenario-jup', 'jup', state.selectedScenarioId.jup);

  const activeSingleKey = (state.scope === 'ils' || state.scope === 'jup') ? state.scope : 'ils';
  const plantName = PLANT_SCOPE_LABELS[activeSingleKey];
  const pLabel = document.getElementById('aji-scenario-primary-label');
  const cLabel = document.getElementById('aji-scenario-compare-label');
  if (pLabel) pLabel.textContent = `Cenário A — ${plantName}`;
  if (cLabel) cLabel.textContent = `Comparar com (Base B) — ${plantName}`;

  state.selectedScenarioId[activeSingleKey] = setSelect('aji-scenario-primary', activeSingleKey, state.selectedScenarioId[activeSingleKey]);
  state.compareScenarioId[activeSingleKey] = setSelect('aji-scenario-compare', activeSingleKey, state.compareScenarioId[activeSingleKey]);

  const hintEl = document.getElementById('aji-scenarios-count-hint');
  if (hintEl) {
    const ilsCount = listScenariosForPlant('ils').length;
    const jupCount = listScenariosForPlant('jup').length;
    if (state.scope === 'ils') {
      hintEl.textContent = ilsCount > 0
        ? `${ilsCount} ${ilsCount === 1 ? 'cenário salvo' : 'cenários salvos'} · Ilha Solteira`
        : 'Nenhum cenário salvo para Ilha Solteira';
    } else if (state.scope === 'jup') {
      hintEl.textContent = jupCount > 0
        ? `${jupCount} ${jupCount === 1 ? 'cenário salvo' : 'cenários salvos'} · Jupiá`
        : 'Nenhum cenário salvo para Jupiá';
    } else {
      const total = ilsCount + jupCount;
      hintEl.textContent = total > 0
        ? `${ilsCount} ILS · ${jupCount} JUP salvos no Simulador ID`
        : 'Nenhum cenário salvo encontrado';
    }
  }
}

function syncControlsVisibility() {
  const isBoth = state.scope === 'both';
  document.getElementById('aji-scenario-ils-wrap').hidden = !isBoth;
  document.getElementById('aji-scenario-jup-wrap').hidden = !isBoth;
  document.getElementById('aji-scenario-primary-wrap').hidden = isBoth;
  document.getElementById('aji-scenario-compare-wrap').hidden = isBoth;

  const totalEdits = Object.keys(state.ipcaOverrides).length
    + Object.keys(state.idOverridesIls).length
    + Object.keys(state.idOverridesJup).length;
  const resetBtn = document.getElementById('aji-reset-edits');
  const resetLabel = document.getElementById('aji-reset-label');
  const counterEl = document.getElementById('aji-edit-counter');
  if (resetBtn) resetBtn.hidden = totalEdits === 0;
  if (resetLabel) resetLabel.textContent = totalEdits > 0 ? `Restaurar (${totalEdits})` : 'Restaurar originais';
  if (counterEl) {
    counterEl.hidden = totalEdits === 0;
    counterEl.textContent = `${totalEdits} ${totalEdits === 1 ? 'alteração manual' : 'alterações manuais'}`;
  }

  const headerBadge = document.getElementById('aji-header-badge');
  if (headerBadge) {
    headerBadge.textContent = `${PLANT_SCOPE_LABELS[state.scope]} · ${state.startCycle} a ${state.endCycle}`;
  }

  const summaryEl = document.getElementById('aji-filters-summary');
  if (summaryEl) {
    const chips = [
      `<span class="aji-summary-chip">Usina: <strong>${esc(PLANT_SCOPE_LABELS[state.scope])}</strong></span>`,
      `<span class="aji-summary-chip">${esc(getScenarioSummarySubtitle())}</span>`,
      `<span class="aji-summary-chip">Período: <strong>${esc(state.startCycle)} → ${esc(state.endCycle)}</strong></span>`
    ];
    summaryEl.innerHTML = chips.join('');
  }
}

function renderKpis() {
  const k = state.kpis;
  if (!k) return;

  const isSingle = state.scope === 'ils' || state.scope === 'jup';
  const compareName = isSingle ? getCompareScenarioName(state.scope) : 'Plano Oficial';

  const totalLabel = document.getElementById('aji-kpi-total-label');
  if (totalLabel) {
    totalLabel.textContent = state.scope === 'ils'
      ? 'AjI ACUMULADO · ILHA SOLTEIRA'
      : state.scope === 'jup'
        ? 'AjI ACUMULADO · JUPIÁ'
        : 'AjI ACUMULADO · ILS + JUP';
  }
  document.getElementById('aji-kpi-cycles-badge').textContent = `${k.cyclesCount} ciclos`;
  document.getElementById('aji-kpi-total').textContent = fmtBrlCompact(k.totalAjiBrl);
  document.getElementById('aji-kpi-total-sub').textContent = state.scope === 'both'
    ? `ILS: ${fmtBrlCompact(k.totalIlsBrl)} · JUP: ${fmtBrlCompact(k.totalJupBrl)}`
    : `${compareName}: ${fmtBrlCompact(k.totalBaseBrl)}`;

  const deltaLabel = document.getElementById('aji-kpi-delta-label');
  if (deltaLabel) {
    deltaLabel.textContent = isSingle && isCustomSingleCompare()
      ? 'IMPACTO (CENÁRIO A − BASE B)'
      : 'IMPACTO VS. PLANO OFICIAL (Δ)';
  }
  const deltaCard = document.getElementById('aji-kpi-delta-card');
  deltaCard.classList.remove('aji-kpi-ok', 'aji-kpi-err', 'aji-kpi-warn');
  const hasDelta = Math.abs(k.deltaVsBaseBrl) >= 0.01;
  if (hasDelta) deltaCard.classList.add(k.deltaVsBaseBrl > 0 ? 'aji-kpi-ok' : 'aji-kpi-err');
  document.getElementById('aji-kpi-delta').textContent = hasDelta ? fmtSignedBrlCompact(k.deltaVsBaseBrl) : 'R$ 0,00';
  document.getElementById('aji-kpi-delta-sub').textContent = hasDelta
    ? `${k.deltaVsBasePct != null ? `${k.deltaVsBasePct >= 0 ? '+' : '−'}${fmtNum(Math.abs(k.deltaVsBasePct) * 100, 2)}% vs. ` : 'vs. '}${compareName} (${fmtBrlCompact(k.totalBaseBrl)})`
    : `Alinhado a ${compareName} (sem desvios)`;

  document.getElementById('aji-kpi-avg').textContent = k.avgAnnualAjiBrl != null
    ? `${fmtBrlCompact(k.avgAnnualAjiBrl)}/ciclo`
    : '—';
  document.getElementById('aji-kpi-avg-sub').textContent = (k.bestCycle && k.worstCycle)
    ? `Máx: ${fmtBrlCompact(k.bestCycle.ajiBrl)} (${k.bestCycle.cicloLabel}) · Mín: ${fmtBrlCompact(k.worstCycle.ajiBrl)} (${k.worstCycle.cicloLabel})`
    : 'Sem ciclos ativos no recorte';

  document.getElementById('aji-kpi-factor').textContent = fmtSignedPctPoints(k.avgFatorAji, 2);
  document.getElementById('aji-kpi-factor-sub').textContent = `IDv médio: ${fmtPct(k.avgIdv, ID_DECIMALS)} · Ref. AjI: ${fmtPct(DEFAULT_ID_REF_AJI, ID_DECIMALS)} (Port. 256/15)`;

  document.getElementById('aji-kpi-gag').textContent = fmtBrlCompact(k.endGagBrl);
  document.getElementById('aji-kpi-gag-sub').textContent = k.startCycleLabel && k.endCycleLabel
    ? `${k.startCycleLabel}: ${fmtBrlCompact(k.startGagBrl)} → ${k.endCycleLabel} (×${fmtNum(k.periodCumulativeIpcaFactor, 2)} IPCA)`
    : '—';

  const ipcaCard = document.getElementById('aji-kpi-ipca-card');
  ipcaCard.classList.toggle('aji-kpi-warn', k.editedTotalCount > 0);
  document.getElementById('aji-kpi-ipca').textContent = `${fmtPct(k.avgIpcaGeometric, IPCA_DECIMALS)} a.a.`;
  document.getElementById('aji-kpi-ipca-sub').textContent = k.editedTotalCount > 0
    ? `Base hist.: ${fmtPct(k.historicalIpcaRate, IPCA_DECIMALS)} · ${k.editedIpcaCount} IPCA e ${k.editedIdCount} ID editado(s)`
    : `Média geométrica no período · Base hist.: ${fmtPct(k.historicalIpcaRate, IPCA_DECIMALS)} a.a.`;
}

function renderMainChart() {
  const chart = getMainChart();
  if (!chart || !state.slicedRows.length) return;
  const pal = getPalette();
  const rows = state.slicedRows;
  const xLabels = rows.map((r) => r.cicloLabel);
  const ipcaStartIdx = rows.findIndex((r) => r.status === 'PROJETADO_IPCA');

  const titleEl = document.getElementById('aji-main-chart-title');
  const eyebrowEl = document.getElementById('aji-main-chart-eyebrow');
  const scopeLabel = PLANT_SCOPE_LABELS[state.scope];
  const isSingle = state.scope === 'ils' || state.scope === 'jup';
  const plantKey = isSingle ? state.scope : null;
  const nameA = isSingle ? getPrimaryScenarioName(plantKey) : '';
  const nameB = isSingle ? getCompareScenarioName(plantKey) : 'Plano Oficial (Base)';

  if (eyebrowEl) eyebrowEl.textContent = `${getScenarioSummarySubtitle()} · ${state.startCycle} a ${state.endCycle}`;

  // Visão 5: IPCA & GAG (migrada para dentro do card único)
  if (state.mainMetric === 'ipca_gag') {
    if (titleEl) titleEl.textContent = `Curva de IPCA (% a.a.) e GAG Atualizado — ${scopeLabel}`;
    const gagSeries = rows.map((r) => {
      const val = state.scope === 'ils' ? r.ils.gagBrl : (state.scope === 'jup' ? r.jup.gagBrl : r.gagTotalBrl);
      return val != null ? Number((val / 1e6).toFixed(2)) : null;
    });
    const ipcaSeries = rows.map((r) => Number((r.simIpcaRate * 100).toFixed(IPCA_DECIMALS)));
    const histLinePct = Number((state.model.historicalIpcaRate * 100).toFixed(IPCA_DECIMALS));

    chart.setOption({
      animationDuration: 260,
      legend: { top: 4, left: 'center', textStyle: { color: pal.text, fontSize: 11.5 } },
      grid: { top: 44, right: 24, bottom: 26, left: 22, containLabel: true },
      tooltip: {
        ...tooltipChrome({ trigger: 'axis' }),
        formatter: (params) => {
          const r = rows[params?.[0]?.dataIndex];
          if (!r) return '';
          const gagVal = state.scope === 'ils' ? r.ils.gagBrl : (state.scope === 'jup' ? r.jup.gagBrl : r.gagTotalBrl);
          return renderTooltipCard({
            title: `Ciclo ${r.cicloLabel}`,
            subtitle: r.statusLabel,
            badge: r.ipcaEdited ? 'IPCA EDITADO' : r.statusShort,
            accentColor: pal.ipca,
            rows: [
              { label: 'IPCA Aplicado', value: `${fmtPct(r.simIpcaRate, IPCA_DECIMALS)} a.a.`, color: pal.ipca },
              { label: 'IPCA Base', value: `${fmtPct(r.baseIpcaRate, IPCA_DECIMALS)} a.a.`, muted: true },
              { label: 'Fator Acumulado (2019/20→)', value: `×${fmtNum(r.cumIpcaSimFactor, 4)}` },
              { label: 'GAG Atualizado', value: fmtBrlCompact(gagVal), color: pal.ils }
            ]
          });
        }
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: pal.border } },
        axisLabel: { color: pal.text, fontSize: 10.5, rotate: xLabels.length > 14 ? 32 : 0 }
      },
      yAxis: [
        {
          type: 'value',
          name: 'GAG (R$ mi)',
          nameTextStyle: { color: pal.text, fontSize: 10.5 },
          splitLine: { lineStyle: { color: pal.grid } },
          axisLabel: { color: pal.text, fontSize: 10.5, formatter: (v) => `R$ ${fmtNum(v, 0)}` }
        },
        {
          type: 'value',
          name: 'IPCA (% a.a.)',
          nameTextStyle: { color: pal.text, fontSize: 10.5 },
          splitLine: { show: false },
          axisLabel: { color: pal.text, fontSize: 10.5, formatter: (v) => `${fmtNum(v, IPCA_DECIMALS)}%` }
        }
      ],
      series: [
        {
          name: 'GAG Atualizado (R$ mi)',
          type: 'bar',
          barMaxWidth: 26,
          itemStyle: { color: pal.ils, opacity: 0.72, borderRadius: [4, 4, 0, 0] },
          data: gagSeries
        },
        {
          name: 'IPCA Aplicado (% a.a.)',
          type: 'line',
          yAxisIndex: 1,
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.5, color: pal.ipca },
          itemStyle: { color: pal.ipca },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', color: pal.total, width: 1.5 },
            label: {
              formatter: `IPCA Hist. (${fmtNum(histLinePct, IPCA_DECIMALS)}%)`,
              position: 'insideEndTop',
              color: pal.total,
              fontSize: 10
            },
            data: [{ yAxis: histLinePct }]
          },
          data: ipcaSeries
        }
      ]
    }, true);
    return;
  }

  // Visão 6: Δ vs. Base (migrada para dentro do card único)
  if (state.mainMetric === 'delta_base') {
    if (titleEl) {
      titleEl.textContent = isSingle
        ? `Impacto Financeiro (${nameA} − ${nameB}) — ${scopeLabel}`
        : `Impacto Financeiro vs. Plano Oficial (Δ AjI) — ${scopeLabel}`;
    }
    let accDelta = 0;
    const deltaBars = [];
    const deltaAcc = [];
    for (const r of rows) {
      const d = state.scope === 'ils' ? (r.ils.deltaBrl || 0) : (state.scope === 'jup' ? (r.jup.deltaBrl || 0) : (r.deltaTotalBrl || 0));
      accDelta += d;
      deltaBars.push({
        value: Number((d / 1e6).toFixed(3)),
        itemStyle: {
          borderRadius: d >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4]
        }
      });
      deltaAcc.push(Number((accDelta / 1e6).toFixed(3)));
    }

    chart.setOption({
      animationDuration: 260,
      legend: { top: 4, left: 'center', textStyle: { color: pal.text, fontSize: 11.5 } },
      grid: { top: 44, right: 24, bottom: 26, left: 22, containLabel: true },
      tooltip: {
        ...tooltipChrome({ trigger: 'axis', axisPointer: { type: 'shadow' } }),
        formatter: (params) => {
          const idx = params?.[0]?.dataIndex;
          const r = rows[idx];
          if (!r) return '';
          const d = state.scope === 'ils' ? r.ils.deltaBrl : (state.scope === 'jup' ? r.jup.deltaBrl : r.deltaTotalBrl);
          return renderTooltipCard({
            title: `Ciclo ${r.cicloLabel}`,
            subtitle: getScenarioSummarySubtitle(),
            accentColor: (d || 0) >= 0 ? pal.pos : pal.neg,
            rows: [
              { label: 'Δ AjI no Ciclo', value: fmtSignedBrlCompact(d), color: (d || 0) >= 0 ? pal.pos : pal.neg },
              { label: 'Δ Acumulado até o Ciclo', value: fmtSignedBrlCompact(deltaAcc[idx] * 1e6), color: pal.total }
            ]
          });
        }
      },
      xAxis: {
        type: 'category',
        data: xLabels,
        axisLine: { lineStyle: { color: pal.border } },
        axisLabel: { color: pal.text, fontSize: 10.5, rotate: xLabels.length > 14 ? 32 : 0 }
      },
      yAxis: [
        {
          type: 'value',
          name: 'Δ Ciclo (R$ mi)',
          nameTextStyle: { color: pal.text, fontSize: 10.5 },
          splitLine: { lineStyle: { color: pal.grid } },
          axisLabel: { color: pal.text, fontSize: 10.5, formatter: (v) => `R$ ${fmtNum(v, 1)}` }
        },
        {
          type: 'value',
          name: 'Δ Acumulado (R$ mi)',
          nameTextStyle: { color: pal.text, fontSize: 10.5 },
          splitLine: { show: false },
          axisLabel: { color: pal.text, fontSize: 10.5, formatter: (v) => `R$ ${fmtNum(v, 0)}` }
        }
      ],
      series: [
        {
          name: 'Δ AjI no Ciclo (R$ mi)',
          type: 'bar',
          barMaxWidth: 26,
          itemStyle: { color: '#5470c6' },
          data: deltaBars
        },
        {
          name: 'Δ Acumulado (R$ mi)',
          type: 'line',
          yAxisIndex: 1,
          smooth: 0.2,
          symbolSize: 5,
          lineStyle: { width: 2.5, color: pal.total },
          itemStyle: { color: pal.total },
          data: deltaAcc
        }
      ]
    }, true);
    return;
  }

  // Visões 1–4: Gráficos de Linha (AjI Anual, AjI Acumulado, IDv vs. Ref., GAG Atualizado)
  const metricMeta = {
    aji_annual: { title: `Evolução do AjI Anual — ${scopeLabel}`, yName: 'AjI (R$ milhões)', unit: 'mi' },
    aji_cumulative: { title: `AjI Acumulado no Período — ${scopeLabel}`, yName: 'AjI Acumulado (R$ milhões)', unit: 'mi' },
    idv: { title: `IDv de Corte (Dezembro) vs. Referência AjI — ${scopeLabel}`, yName: 'Disponibilidade (%)', unit: '%' },
    gag: { title: `Evolução do GAG Atualizado (IPCA) — ${scopeLabel}`, yName: 'GAG Anual (R$ milhões)', unit: 'mi' }
  }[state.mainMetric];

  if (titleEl) titleEl.textContent = metricMeta.title;

  const toMi = (v) => (v != null ? Number((v / 1e6).toFixed(3)) : null);
  const toPct = (v) => (v != null ? Number((v * 100).toFixed(ID_DECIMALS)) : null);

  let runIls = 0;
  let runJup = 0;
  let runTot = 0;
  let runBaseIls = 0;
  let runBaseJup = 0;
  let runBaseTot = 0;

  const cumIls = [];
  const cumJup = [];
  const cumTot = [];
  const cumBaseIls = [];
  const cumBaseJup = [];
  const cumBaseTot = [];

  for (const r of rows) {
    runIls += r.ils.ajiBrl || 0;
    runJup += r.jup.ajiBrl || 0;
    runTot += r.ajiTotalBrl || 0;
    runBaseIls += r.ils.ajiBaseBrl || 0;
    runBaseJup += r.jup.ajiBaseBrl || 0;
    runBaseTot += r.ajiBaseTotalBrl || 0;
    cumIls.push(toMi(runIls));
    cumJup.push(toMi(runJup));
    cumTot.push(toMi(runTot));
    cumBaseIls.push(toMi(runBaseIls));
    cumBaseJup.push(toMi(runBaseJup));
    cumBaseTot.push(toMi(runBaseTot));
  }

  const hasScenarioDiff = Math.abs(state.kpis?.deltaVsBaseBrl || 0) >= 0.01
    || rows.some((r) => r.ipcaEdited || r.ils.idEdited || r.jup.idEdited)
    || (isSingle && state.selectedScenarioId[plantKey] !== state.compareScenarioId[plantKey]);

  const series = [];
  const markLineData = ipcaStartIdx > 0
    ? [{
      xAxis: xLabels[ipcaStartIdx],
      label: {
        formatter: 'Início Projeção IPCA',
        position: 'insideEndTop',
        color: pal.ipca,
        fontSize: 10.5,
        fontWeight: 600
      },
      lineStyle: { color: pal.ipca, type: 'dashed', width: 1.4, opacity: 0.7 }
    }]
    : [];

  if (state.mainMetric === 'aji_annual' || state.mainMetric === 'aji_cumulative') {
    const isCum = state.mainMetric === 'aji_cumulative';
    if (state.scope === 'both') {
      series.push(
        {
          name: 'Ilha Solteira',
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.5, color: pal.ils },
          itemStyle: { color: pal.ils },
          data: isCum ? cumIls : rows.map((r) => toMi(r.ils.ajiBrl))
        },
        {
          name: 'Jupiá',
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.5, color: pal.jup },
          itemStyle: { color: pal.jup },
          data: isCum ? cumJup : rows.map((r) => toMi(r.jup.ajiBrl))
        },
        {
          name: 'Total (ILS + JUP)',
          type: 'line',
          smooth: 0.2,
          symbol: 'diamond',
          symbolSize: 7,
          lineStyle: { width: 3, color: pal.total },
          itemStyle: { color: pal.total },
          areaStyle: { color: pal.total, opacity: 0.08 },
          data: isCum ? cumTot : rows.map((r) => toMi(r.ajiTotalBrl))
        }
      );
      if (hasScenarioDiff) {
        series.push({
          name: 'Plano Oficial (Base)',
          type: 'line',
          smooth: 0.2,
          symbol: 'none',
          lineStyle: { width: 2, type: 'dashed', color: pal.base },
          itemStyle: { color: pal.base },
          data: isCum ? cumBaseTot : rows.map((r) => toMi(r.ajiBaseTotalBrl))
        });
      }
    } else {
      const mainColor = plantKey === 'ils' ? pal.ils : pal.jup;
      series.push({
        name: `Cenário A · ${nameA}`,
        type: 'line',
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.8, color: mainColor },
        itemStyle: { color: mainColor },
        areaStyle: { color: mainColor, opacity: 0.11 },
        data: isCum
          ? (plantKey === 'ils' ? cumIls : cumJup)
          : rows.map((r) => toMi(r[plantKey].ajiBrl))
      });
      if (hasScenarioDiff) {
        series.push({
          name: `Base B · ${nameB}`,
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2.3, type: 'dashed', color: pal.compare },
          itemStyle: { color: pal.compare },
          data: isCum
            ? (plantKey === 'ils' ? cumBaseIls : cumBaseJup)
            : rows.map((r) => toMi(r[plantKey].ajiBaseBrl))
        });
      }
    }
  } else if (state.mainMetric === 'idv') {
    if (state.scope === 'both') {
      series.push(
        {
          name: 'IDv Ilha Solteira',
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.6, color: pal.ils },
          itemStyle: { color: pal.ils },
          data: rows.map((r) => toPct(r.ils.idv))
        },
        {
          name: 'IDv Jupiá',
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.6, color: pal.jup },
          itemStyle: { color: pal.jup },
          data: rows.map((r) => toPct(r.jup.idv))
        }
      );
    } else {
      const mainColor = plantKey === 'ils' ? pal.ils : pal.jup;
      series.push({
        name: `IDv A · ${nameA}`,
        type: 'line',
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.8, color: mainColor },
        itemStyle: { color: mainColor },
        data: rows.map((r) => toPct(r[plantKey].idv))
      });
      if (hasScenarioDiff) {
        series.push({
          name: `IDv B · ${nameB}`,
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 5,
          lineStyle: { width: 2.2, type: 'dashed', color: pal.compare },
          itemStyle: { color: pal.compare },
          data: rows.map((r) => toPct(r[plantKey].baseIdv))
        });
      }
    }
    series.push({
      name: `ID Ref. AjI (${fmtPct(DEFAULT_ID_REF_AJI, ID_DECIMALS)})`,
      type: 'line',
      symbol: 'none',
      lineStyle: { width: 1.8, type: 'dashed', color: pal.neg },
      itemStyle: { color: pal.neg },
      data: rows.map((r) => toPct(r.idRefAji))
    });
  } else {
    if (state.scope === 'both' || state.scope === 'ils') {
      series.push({
        name: 'GAG Ilha Solteira',
        type: 'line',
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.6, color: pal.ils },
        itemStyle: { color: pal.ils },
        data: rows.map((r) => toMi(r.ils.gagBrl))
      });
    }
    if (state.scope === 'both' || state.scope === 'jup') {
      series.push({
        name: 'GAG Jupiá',
        type: 'line',
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.6, color: pal.jup },
        itemStyle: { color: pal.jup },
        data: rows.map((r) => toMi(r.jup.gagBrl))
      });
    }
    if (state.scope === 'both') {
      series.push({
        name: 'GAG Total (ILS + JUP)',
        type: 'line',
        smooth: 0.2,
        symbol: 'diamond',
        symbolSize: 6,
        lineStyle: { width: 2.8, color: pal.total },
        itemStyle: { color: pal.total },
        data: rows.map((r) => toMi(r.gagTotalBrl))
      });
    }
  }

  if (series.length && markLineData.length) {
    series[0].markLine = {
      silent: true,
      symbol: 'none',
      data: markLineData
    };
  }

  chart.setOption({
    animationDuration: 280,
    legend: {
      top: 4,
      left: 'center',
      textStyle: { color: pal.text, fontSize: 11.5 },
      itemWidth: 16,
      itemHeight: 8
    },
    grid: { top: 44, right: 24, bottom: 26, left: 22, containLabel: true },
    tooltip: {
      ...tooltipChrome({ trigger: 'axis' }),
      formatter: (params) => {
        const idx = params?.[0]?.dataIndex;
        const r = rows[idx];
        if (!r) return '';
        const cardRows = [
          { label: 'IPCA Aplicado', value: `${fmtPct(r.simIpcaRate, IPCA_DECIMALS)}${r.ipcaEdited ? ' (editado)' : ''}`, color: pal.ipca }
        ];
        if (state.scope === 'both') {
          cardRows.push(
            {
              label: `Ilha Solteira (IDv ${fmtPct(r.ils.idv, ID_DECIMALS)})`,
              value: fmtBrlCompact(r.ils.ajiBrl),
              color: pal.ils,
              delta: r.ils.fatorAji != null ? fmtSignedPctPoints(r.ils.fatorAji, 2) : ''
            },
            {
              label: `Jupiá (IDv ${fmtPct(r.jup.idv, ID_DECIMALS)})`,
              value: fmtBrlCompact(r.jup.ajiBrl),
              color: pal.jup,
              delta: r.jup.fatorAji != null ? fmtSignedPctPoints(r.jup.fatorAji, 2) : ''
            },
            {
              label: 'Total Consolidado (ILS + JUP)',
              value: fmtBrlCompact(r.ajiTotalBrl),
              color: pal.total
            }
          );
        } else {
          const p = r[plantKey];
          cardRows.push(
            {
              label: `Cenário A (${fmtPct(p.idv, ID_DECIMALS)})`,
              value: fmtBrlCompact(p.ajiBrl),
              color: plantKey === 'ils' ? pal.ils : pal.jup,
              delta: p.fatorAji != null ? fmtSignedPctPoints(p.fatorAji, 2) : ''
            },
            {
              label: `Base B (${fmtPct(p.baseIdv, ID_DECIMALS)})`,
              value: fmtBrlCompact(p.ajiBaseBrl),
              color: pal.compare
            }
          );
        }
        const deltaVal = state.scope === 'ils' ? r.ils.deltaBrl : (state.scope === 'jup' ? r.jup.deltaBrl : r.deltaTotalBrl);
        if (deltaVal != null && Math.abs(deltaVal) >= 0.01) {
          cardRows.push({
            label: isSingle ? 'Δ (Cenário A − Base B)' : 'Δ vs. Plano Oficial',
            value: fmtSignedBrlCompact(deltaVal),
            color: deltaVal >= 0 ? pal.pos : pal.neg
          });
        }
        if (state.mainMetric === 'gag') {
          const gagVal = state.scope === 'ils' ? r.ils.gagBrl : (state.scope === 'jup' ? r.jup.gagBrl : r.gagTotalBrl);
          cardRows.push({ label: 'GAG Atualizado', value: fmtBrlCompact(gagVal), muted: true });
        }
        return renderTooltipCard({
          title: `Ciclo ${r.cicloLabel} · Corte ${fmtCutoffShort(r.corteMes)}`,
          subtitle: `${r.statusLabel} · ${r.fonteAto}`,
          badge: r.hasAnyManualEdit ? 'EDITADO' : r.statusShort,
          accentColor: pal.ils,
          rows: cardRows
        });
      }
    },
    xAxis: {
      type: 'category',
      data: xLabels,
      axisLine: { lineStyle: { color: pal.border } },
      axisLabel: {
        color: pal.text,
        fontSize: 10.5,
        rotate: xLabels.length > 14 ? 32 : 0
      }
    },
    yAxis: {
      type: 'value',
      name: metricMeta.yName,
      nameGap: 14,
      nameTextStyle: { color: pal.text, fontSize: 11 },
      scale: state.mainMetric === 'idv',
      splitLine: { lineStyle: { color: pal.grid } },
      axisLabel: {
        color: pal.text,
        fontSize: 10.5,
        formatter: (v) => (metricMeta.unit === '%' ? `${fmtNum(v, ID_DECIMALS)}%` : `R$ ${fmtNum(v, 0)} mi`)
      }
    },
    series
  }, true);
}

function renderEditableInput({ field, cicloLabel, valuePct, edited, origPct, min = 0, max = 100, ariaLabel }) {
  const decimals = field === 'ipca' ? IPCA_DECIMALS : ID_DECIMALS;
  const numStr = valuePct != null && Number.isFinite(valuePct) ? valuePct.toFixed(decimals) : '';
  const pngText = valuePct != null && Number.isFinite(valuePct) ? `${fmtNum(valuePct, decimals)}%` : '—';
  const tip = edited
    ? `Editado manualmente (original: ${origPct != null ? `${fmtNum(origPct, decimals)}%` : '—'}). Limpe para restaurar.`
    : 'Clique para simular outro valor.';
  return `<span class="aji-input-wrap" title="${esc(tip)}">
    <input
      type="number"
      class="aji-cell-input${edited ? ' is-edited' : ''}"
      data-edit-field="${esc(field)}"
      data-cycle="${esc(cicloLabel)}"
      data-png-value="${esc(pngText)}"
      step="${(10 ** -decimals).toFixed(decimals)}"
      min="${min}"
      max="${max}"
      value="${esc(numStr)}"
      aria-label="${esc(ariaLabel)}"
    />
    <span class="aji-cell-suffix" aria-hidden="true">%</span>
  </span>`;
}

function renderProjectionTable() {
  const thead = document.getElementById('aji-projection-thead');
  const tbody = document.getElementById('aji-projection-tbody');
  const tfoot = document.getElementById('aji-projection-tfoot');
  if (!thead || !tbody || !tfoot) return;

  const rows = state.slicedRows;
  const k = state.kpis;
  const isBoth = state.scope === 'both';

  if (isBoth) {
    thead.innerHTML = `
      <tr class="aji-group-head">
        <th colspan="3">Ciclo &amp; Inflação</th>
        <th colspan="4" class="aji-col-sep">UHE Ilha Solteira</th>
        <th colspan="4" class="aji-col-sep">UHE Jupiá</th>
        <th colspan="2" class="aji-col-sep">Consolidado (ILS + JUP)</th>
      </tr>
      <tr>
        <th>Ciclo</th>
        <th>Corte</th>
        <th class="num">IPCA (%)</th>
        <th class="num aji-col-sep">IDv (%)</th>
        <th class="num">Fator AjI</th>
        <th class="num">GAG (R$ mi)</th>
        <th class="num">AjI (R$ mi)</th>
        <th class="num aji-col-sep">IDv (%)</th>
        <th class="num">Fator AjI</th>
        <th class="num">GAG (R$ mi)</th>
        <th class="num">AjI (R$ mi)</th>
        <th class="num aji-col-sep">AjI Total</th>
        <th class="num">Δ vs. Base</th>
      </tr>
    `;

    tbody.innerHTML = rows.map((r) => {
      const deltaCls = r.deltaTotalBrl > 0.01 ? 'aji-val-pos' : (r.deltaTotalBrl < -0.01 ? 'aji-val-neg' : 'aji-val-muted');
      const ilsAjiCls = (r.ils.ajiBrl || 0) < 0 ? 'aji-val-neg' : '';
      const jupAjiCls = (r.jup.ajiBrl || 0) < 0 ? 'aji-val-neg' : '';
      const gagCls = r.ipcaCascaded ? ' aji-cell-cascaded' : '';
      return `<tr class="${r.hasAnyManualEdit ? 'is-row-edited' : ''}">
        <td>
          <span class="aji-cycle-cell">
            <span>${esc(r.cicloLabel)}</span>
            <span class="aji-tag ${tagClassForGroup(r.statusGroup)}">${esc(r.statusShort)}</span>
            ${r.hasAnyManualEdit ? '<span class="aji-tag aji-tag-edited">EDIT</span>' : ''}
          </span>
        </td>
        <td>${esc(fmtCutoffShort(r.corteMes))}</td>
        <td class="num">${renderEditableInput({
          field: 'ipca',
          cicloLabel: r.cicloLabel,
          valuePct: r.simIpcaRate * 100,
          edited: r.ipcaEdited,
          origPct: r.baseIpcaRate * 100,
          min: -10,
          max: 40,
          ariaLabel: `IPCA do ciclo ${r.cicloLabel}`
        })}</td>
        <td class="num aji-col-sep">${renderEditableInput({
          field: 'id_ils',
          cicloLabel: r.cicloLabel,
          valuePct: r.ils.idv != null ? r.ils.idv * 100 : null,
          edited: r.ils.idEdited,
          origPct: r.ils.scenarioIdv != null ? r.ils.scenarioIdv * 100 : null,
          min: 0,
          max: 100,
          ariaLabel: `IDv de Ilha Solteira no ciclo ${r.cicloLabel}`
        })}</td>
        <td class="num">${fmtSignedPctPoints(r.ils.fatorAji, 2)}</td>
        <td class="num${gagCls}" title="${esc(fmtBrlExact(r.ils.gagBrl))}">${fmtBrlCompact(r.ils.gagBrl)}</td>
        <td class="num aji-val-strong ${ilsAjiCls}" title="${esc(fmtBrlExact(r.ils.ajiBrl))}">${fmtBrlCompact(r.ils.ajiBrl)}</td>
        <td class="num aji-col-sep">${renderEditableInput({
          field: 'id_jup',
          cicloLabel: r.cicloLabel,
          valuePct: r.jup.idv != null ? r.jup.idv * 100 : null,
          edited: r.jup.idEdited,
          origPct: r.jup.scenarioIdv != null ? r.jup.scenarioIdv * 100 : null,
          min: 0,
          max: 100,
          ariaLabel: `IDv de Jupiá no ciclo ${r.cicloLabel}`
        })}</td>
        <td class="num">${fmtSignedPctPoints(r.jup.fatorAji, 2)}</td>
        <td class="num${gagCls}" title="${esc(fmtBrlExact(r.jup.gagBrl))}">${fmtBrlCompact(r.jup.gagBrl)}</td>
        <td class="num aji-val-strong ${jupAjiCls}" title="${esc(fmtBrlExact(r.jup.ajiBrl))}">${fmtBrlCompact(r.jup.ajiBrl)}</td>
        <td class="num aji-col-sep aji-val-strong" title="${esc(fmtBrlExact(r.ajiTotalBrl))}">${fmtBrlCompact(r.ajiTotalBrl)}</td>
        <td class="num ${deltaCls}" title="${esc(fmtBrlExact(r.deltaTotalBrl))}">${r.deltaTotalBrl != null && Math.abs(r.deltaTotalBrl) >= 0.01 ? fmtSignedBrlCompact(r.deltaTotalBrl) : '—'}</td>
      </tr>`;
    }).join('');

    const totalIlsGag = rows.reduce((s, r) => s + (r.ils.gagBrl || 0), 0);
    const totalJupGag = rows.reduce((s, r) => s + (r.jup.gagBrl || 0), 0);
    const deltaFootCls = k.deltaVsBaseBrl > 0.01 ? 'aji-val-pos' : (k.deltaVsBaseBrl < -0.01 ? 'aji-val-neg' : 'aji-val-muted');
    tfoot.innerHTML = `<tr>
      <td colspan="2">Total / Média (${k.cyclesCount} ciclos)</td>
      <td class="num">${fmtPct(k.avgIpcaGeometric, IPCA_DECIMALS)}</td>
      <td class="num aji-col-sep">—</td>
      <td class="num">—</td>
      <td class="num">${fmtBrlCompact(totalIlsGag)}</td>
      <td class="num">${fmtBrlCompact(k.totalIlsBrl)}</td>
      <td class="num aji-col-sep">—</td>
      <td class="num">—</td>
      <td class="num">${fmtBrlCompact(totalJupGag)}</td>
      <td class="num">${fmtBrlCompact(k.totalJupBrl)}</td>
      <td class="num aji-col-sep">${fmtBrlCompact(k.totalAjiBrl)}</td>
      <td class="num ${deltaFootCls}">${Math.abs(k.deltaVsBaseBrl) >= 0.01 ? fmtSignedBrlCompact(k.deltaVsBaseBrl) : 'R$ 0,00'}</td>
    </tr>`;
    return;
  }

  // Visão individual (Ilha Solteira OU Jupiá) com comparação Cenário A vs. Base B
  const plantKey = state.scope;
  const plantLabel = PLANT_SCOPE_LABELS[plantKey];
  const editField = plantKey === 'ils' ? 'id_ils' : 'id_jup';
  const baseLabel = getCompareScenarioName(plantKey);

  thead.innerHTML = `
    <tr>
      <th>Ciclo</th>
      <th>Corte</th>
      <th class="num">IPCA (%)</th>
      <th class="num">GAG Atualizado (R$)</th>
      <th class="num">ID Ref. AjI</th>
      <th class="num">IDv A (%)</th>
      <th class="num">Fator AjI A</th>
      <th class="num">AjI Cenário A (R$)</th>
      <th class="num">IDv B (%)</th>
      <th class="num" title="${esc(baseLabel)}">AjI Base B (R$)</th>
      <th class="num">Δ (A − B)</th>
    </tr>
  `;

  tbody.innerHTML = rows.map((r) => {
    const p = r[plantKey];
    const deltaCls = p.deltaBrl > 0.01 ? 'aji-val-pos' : (p.deltaBrl < -0.01 ? 'aji-val-neg' : 'aji-val-muted');
    const ajiCls = (p.ajiBrl || 0) < 0 ? 'aji-val-neg' : '';
    const gagCls = r.ipcaCascaded ? ' aji-cell-cascaded' : '';
    const rowEdited = r.ipcaEdited || p.idEdited;
    return `<tr class="${rowEdited ? 'is-row-edited' : ''}">
      <td>
        <span class="aji-cycle-cell">
          <span>${esc(r.cicloLabel)}</span>
          <span class="aji-tag ${tagClassForGroup(r.statusGroup)}">${esc(r.statusShort)}</span>
          ${rowEdited ? '<span class="aji-tag aji-tag-edited">EDIT</span>' : ''}
        </span>
      </td>
      <td>${esc(fmtCutoffShort(r.corteMes))}</td>
      <td class="num">${renderEditableInput({
        field: 'ipca',
        cicloLabel: r.cicloLabel,
        valuePct: r.simIpcaRate * 100,
        edited: r.ipcaEdited,
        origPct: r.baseIpcaRate * 100,
        min: -10,
        max: 40,
        ariaLabel: `IPCA do ciclo ${r.cicloLabel}`
      })}</td>
      <td class="num${gagCls}">${fmtBrlExact(p.gagBrl)}</td>
      <td class="num aji-val-muted">${fmtPct(r.idRefAji, ID_DECIMALS)}</td>
      <td class="num">${renderEditableInput({
        field: editField,
        cicloLabel: r.cicloLabel,
        valuePct: p.idv != null ? p.idv * 100 : null,
        edited: p.idEdited,
        origPct: p.scenarioIdv != null ? p.scenarioIdv * 100 : null,
        min: 0,
        max: 100,
        ariaLabel: `IDv de ${plantLabel} no ciclo ${r.cicloLabel}`
      })}</td>
      <td class="num">${fmtSignedPctPoints(p.fatorAji, 2)}</td>
      <td class="num aji-val-strong ${ajiCls}">${fmtBrlExact(p.ajiBrl)}</td>
      <td class="num aji-val-muted">${fmtPct(p.baseIdv, ID_DECIMALS)}</td>
      <td class="num aji-val-muted">${fmtBrlExact(p.ajiBaseBrl)}</td>
      <td class="num ${deltaCls}">${p.deltaBrl != null && Math.abs(p.deltaBrl) >= 0.01 ? fmtSignedBrlCompact(p.deltaBrl) : '—'}</td>
    </tr>`;
  }).join('');

  const baseIdvVals = rows.filter((r) => r.status !== 'HOMOLOGADO_CARENCIA' && r[plantKey].baseIdv != null).map((r) => r[plantKey].baseIdv);
  const avgBaseIdv = baseIdvVals.length ? baseIdvVals.reduce((s, v) => s + v, 0) / baseIdvVals.length : null;
  const deltaFootCls = k.deltaVsBaseBrl > 0.01 ? 'aji-val-pos' : (k.deltaVsBaseBrl < -0.01 ? 'aji-val-neg' : 'aji-val-muted');
  tfoot.innerHTML = `<tr>
    <td colspan="2">Total / Média (${k.cyclesCount} ciclos)</td>
    <td class="num">${fmtPct(k.avgIpcaGeometric, IPCA_DECIMALS)}</td>
    <td class="num">${fmtBrlCompact(k.totalGagBrl)}</td>
    <td class="num">${fmtPct(DEFAULT_ID_REF_AJI, ID_DECIMALS)}</td>
    <td class="num">${fmtPct(k.avgIdv, ID_DECIMALS)}</td>
    <td class="num">${fmtSignedPctPoints(k.avgFatorAji, 2)}</td>
    <td class="num">${fmtBrlExact(k.totalAjiBrl)}</td>
    <td class="num">${fmtPct(avgBaseIdv, ID_DECIMALS)}</td>
    <td class="num">${fmtBrlExact(k.totalBaseBrl)}</td>
    <td class="num ${deltaFootCls}">${Math.abs(k.deltaVsBaseBrl) >= 0.01 ? fmtSignedBrlCompact(k.deltaVsBaseBrl) : 'R$ 0,00'}</td>
  </tr>`;
}

function renderAll() {
  recomputeModel();
  syncControlsVisibility();
  renderKpis();
  renderMainChart();
  renderProjectionTable();
}

async function exportChartToPng(chart, { title, subtitle, filename }) {
  if (!chart) throw new Error('Gráfico indisponível para exportação.');
  const pal = getPalette();
  const scale = 2;
  const img = new Image();
  img.src = chart.getDataURL({
    type: 'png',
    pixelRatio: scale,
    backgroundColor: pal.bg
  });
  await img.decode();

  const pad = 24;
  const headH = 56;
  const footH = 26;
  const plotW = img.naturalWidth / scale;
  const plotH = img.naturalHeight / scale;
  const width = Math.ceil(Math.max(plotW, 680) + pad * 2);
  const height = Math.ceil(headH + plotH + footH + pad * 2);

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  ctx.fillStyle = pal.outerBg;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = pal.bg;
  ctx.fillRect(10, 10, width - 20, height - 20);
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(10, 10, width - 20, height - 20);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '700 10.5px Inter, sans-serif';
  ctx.fillStyle = pal.ils;
  ctx.fillText(String(subtitle || '').toUpperCase(), pad, pad);
  ctx.font = '700 17px Inter, sans-serif';
  ctx.fillStyle = pal.title;
  ctx.fillText(String(title || ''), pad, pad + 17);

  ctx.drawImage(img, (width - plotW) / 2, pad + headH, plotW, plotH);

  ctx.font = '500 10.5px Inter, sans-serif';
  ctx.fillStyle = pal.text;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`CTG Brasil · Confiabilidade · Projeção de AjI · ${new Date().toLocaleDateString('pt-BR')}`, width - pad, height - 14);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const url = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (blob) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function handleCellEdit(input) {
  const field = input.dataset.editField;
  const cycle = input.dataset.cycle;
  if (!field || !cycle) return;

  const raw = String(input.value ?? '').trim().replace(',', '.');
  const mapTarget = field === 'ipca'
    ? state.ipcaOverrides
    : field === 'id_ils'
      ? state.idOverridesIls
      : state.idOverridesJup;

  if (raw === '') {
    delete mapTarget[cycle];
    renderAll();
    return;
  }

  const parsedPct = Number(raw);
  if (!Number.isFinite(parsedPct)) {
    renderAll();
    return;
  }

  const clamped = field === 'ipca'
    ? Math.max(-10, Math.min(40, parsedPct))
    : Math.max(0, Math.min(100, parsedPct));

  mapTarget[cycle] = clamped / 100;
  renderAll();
}

function bindEvents() {
  // Escopo de usinas (Ambas | Ilha Solteira | Jupiá)
  document.getElementById('aji-plant-scope')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-scope]');
    if (!btn) return;
    state.scope = btn.dataset.scope;
    document.querySelectorAll('#aji-plant-scope button[data-scope]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    syncScenarioSelects();
    renderAll();
  });

  // Seleção de cenários (modo Ambas)
  const bindBothScenarioSelect = (elId, plantKey) => {
    document.getElementById(elId)?.addEventListener('change', async (event) => {
      state.selectedScenarioId[plantKey] = event.target.value;
      showBanner('');
      try {
        state.activeCutoffs[plantKey] = await resolveCutoffsForScenarioId(plantKey, event.target.value);
        renderAll();
      } catch (err) {
        showBanner(err?.message || 'Não foi possível carregar o cenário selecionado.');
      }
    });
  };
  bindBothScenarioSelect('aji-scenario-ils', 'ils');
  bindBothScenarioSelect('aji-scenario-jup', 'jup');

  // Seleção de cenários A e B (modo Usina Única — comparação entre 2 cenários da mesma usina)
  document.getElementById('aji-scenario-primary')?.addEventListener('change', async (event) => {
    if (state.scope !== 'ils' && state.scope !== 'jup') return;
    const plantKey = state.scope;
    state.selectedScenarioId[plantKey] = event.target.value;
    showBanner('');
    try {
      state.activeCutoffs[plantKey] = await resolveCutoffsForScenarioId(plantKey, event.target.value);
      syncScenarioSelects();
      renderAll();
    } catch (err) {
      showBanner(err?.message || 'Não foi possível carregar o cenário principal.');
    }
  });

  document.getElementById('aji-scenario-compare')?.addEventListener('change', async (event) => {
    if (state.scope !== 'ils' && state.scope !== 'jup') return;
    const plantKey = state.scope;
    state.compareScenarioId[plantKey] = event.target.value;
    showBanner('');
    try {
      state.compareCutoffs[plantKey] = await resolveCutoffsForScenarioId(plantKey, event.target.value);
      renderAll();
    } catch (err) {
      showBanner(err?.message || 'Não foi possível carregar o cenário de comparação.');
    }
  });

  // Seleção de período
  document.getElementById('aji-cycle-start')?.addEventListener('change', (e) => {
    state.startCycle = e.target.value;
    if (state.startCycle > state.endCycle) {
      state.endCycle = state.startCycle;
      document.getElementById('aji-cycle-end').value = state.endCycle;
    }
    renderAll();
  });
  document.getElementById('aji-cycle-end')?.addEventListener('change', (e) => {
    state.endCycle = e.target.value;
    if (state.endCycle < state.startCycle) {
      state.startCycle = state.endCycle;
      document.getElementById('aji-cycle-start').value = state.startCycle;
    }
    renderAll();
  });

  // Métrica do gráfico único (todas as 6 opções no toggle)
  document.getElementById('aji-chart-metric')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-metric]');
    if (!btn) return;
    state.mainMetric = btn.dataset.metric;
    document.querySelectorAll('#aji-chart-metric button[data-metric]').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-pressed', String(active));
    });
    renderMainChart();
  });

  // Restaurar edições manuais da tabela
  document.getElementById('aji-reset-edits')?.addEventListener('click', () => {
    state.ipcaOverrides = {};
    state.idOverridesIls = {};
    state.idOverridesJup = {};
    renderAll();
    showToast('Valores originais de IDv e IPCA restaurados.');
  });

  // Edição direta na tabela
  const tbody = document.getElementById('aji-projection-tbody');
  tbody?.addEventListener('change', (event) => {
    const input = event.target.closest('input.aji-cell-input');
    if (input) handleCellEdit(input);
  });
  tbody?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches('input.aji-cell-input')) {
      event.preventDefault();
      event.target.blur();
    }
  });

  // Exportação PNG do gráfico único
  document.getElementById('btn-aji-main-chart-png')?.addEventListener('click', async () => {
    const metricNames = {
      aji_annual: 'AjI_Anual',
      aji_cumulative: 'AjI_Acumulado',
      idv: 'IDv_vs_Ref_AjI',
      gag: 'GAG_Atualizado',
      ipca_gag: 'IPCA_e_GAG',
      delta_base: 'Desvio_vs_Base'
    };
    const filename = buildAjiPngFilename({
      prefix: 'Projecao_AjI',
      scope: state.scope,
      metricLabel: metricNames[state.mainMetric] || state.mainMetric,
      startCycle: state.startCycle,
      endCycle: state.endCycle,
      hasEdits: (state.kpis?.editedTotalCount || 0) > 0
    });
    try {
      await exportChartToPng(state.chart, {
        title: document.getElementById('aji-main-chart-title')?.textContent || 'Projeção de AjI',
        subtitle: `${getScenarioSummarySubtitle()} · ${state.startCycle} a ${state.endCycle}`,
        filename
      });
      showToast(`PNG exportado: ${filename}`);
    } catch (err) {
      showBanner(err?.message || 'Erro ao exportar gráfico em PNG.');
    }
  });

  // Exportação PNG da tabela (SEM badges de tipo de índice / status)
  document.getElementById('btn-aji-table-png')?.addEventListener('click', async () => {
    const filename = buildAjiPngFilename({
      prefix: 'Tabela_Projecao_AjI',
      scope: state.scope,
      metricLabel: 'Ciclos',
      startCycle: state.startCycle,
      endCycle: state.endCycle,
      hasEdits: (state.kpis?.editedTotalCount || 0) > 0
    });
    try {
      await exportTableToPng({
        tableEl: document.getElementById('aji-projection-table'),
        title: `Projeção de AjI — ${PLANT_SCOPE_LABELS[state.scope]}`,
        subtitle: `${getScenarioSummarySubtitle()} · ${state.startCycle} a ${state.endCycle}`,
        badge: `${state.slicedRows.length} ciclos`,
        omitSelectors: ['.aji-cell-suffix', '.aji-tag'],
        filename
      });
      showToast(`PNG exportado: ${filename}`);
    } catch (err) {
      showBanner(err?.message || 'Erro ao exportar tabela em PNG.');
    }
  });

  document.getElementById('aji-refresh')?.addEventListener('click', () => void loadData());
  window.addEventListener('themechange', () => {
    renderMainChart();
  });
}

async function loadData() {
  const page = document.getElementById('aji-page');
  page?.setAttribute('aria-busy', 'true');
  showBanner('');
  try {
    const [dados, scenariosResult] = await Promise.all([
      getJson('/api/aji-projection/data', { dedupe: false }),
      fetchScenariosCatalog()
    ]);
    state.dados = dados;
    state.scenariosCatalog = scenariosResult.items;
    state.scenarioDetailsCache.clear();

    const warnings = [];
    if (dados?.sql_aviso) warnings.push(dados.sql_aviso);
    if (scenariosResult.error && !scenariosResult.items.length) {
      warnings.push(`Cenários salvos indisponíveis no momento (${scenariosResult.error.message || 'falha de consulta'}).`);
    }
    if (warnings.length) showBanner(warnings.join(' '));

    const baseEl = document.getElementById('aji-meta-base');
    if (baseEl) {
      baseEl.textContent = dados?.mes_base ? dados.mes_base.split('-').reverse().join('/') : '—';
    }

    state.officialCutoffs.ils = evaluateOfficialCutoffsForPlant(dados, AJI_ILS_CEG);
    state.officialCutoffs.jup = evaluateOfficialCutoffsForPlant(dados, AJI_JUP_CEG);
    syncScenarioSelects();

    const [cutIls, cutJup, cmpIls, cmpJup] = await Promise.all([
      resolveCutoffsForScenarioId('ils', state.selectedScenarioId.ils),
      resolveCutoffsForScenarioId('jup', state.selectedScenarioId.jup),
      resolveCutoffsForScenarioId('ils', state.compareScenarioId.ils),
      resolveCutoffsForScenarioId('jup', state.compareScenarioId.jup)
    ]);
    state.activeCutoffs.ils = cutIls;
    state.activeCutoffs.jup = cutJup;
    state.compareCutoffs.ils = cmpIls;
    state.compareCutoffs.jup = cmpJup;

    recomputeModel();
    syncCycleSelects();
    renderAll();
  } catch (err) {
    showBanner(err?.message || 'Não foi possível carregar os dados da Projeção de AjI.');
  } finally {
    page?.removeAttribute('aria-busy');
  }
}

async function init() {
  replaceLocalIcons();
  await initializeAuthenticatedPage();
  bindEvents();
  await loadData();
}

init().catch((err) => {
  showBanner(err?.message || 'Erro ao inicializar a página de Projeção de AjI.');
});
