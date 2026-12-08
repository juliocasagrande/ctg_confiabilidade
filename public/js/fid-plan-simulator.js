import { getJson } from './api.js';
import { initializeAuthenticatedPage } from './auth-session.js';
import { replaceLocalIcons } from './icons.js';
import { tooltipChrome, renderTooltipCard } from './chart-tooltip.mjs?v=20261203-1';
import { flowTooltipChrome, renderFlowImpactTooltip } from './fid-flow-tooltip.mjs?v=20261204-5';
import { normalizeScenario, formatDateBr } from './fid-scenario-model.mjs?v=20261204-5';
import { exportTableToPng } from './table-to-png.mjs?v=20261208-1';
import { bindScrollableGanttTooltip } from './gantt-controls.mjs?v=20261208-5';
import {
  PLAN_POLOS,
  MONTH_LABELS,
  normalizePoloName,
  shortPoloLabel,
  getPolosCatalog,
  getPlantsByPolo,
  evaluatePlanPlant,
  evaluateAvailabilityTargets,
  consolidateAvailabilityTargets,
  buildHorimetroRows
} from './fid-plan-model.mjs?v=20261208-5';

const RESET_Y_ICON_PATH = 'path://M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z';
const TARGET_RULE_LABELS = { 120: 'Plano oficial', 100: 'HDP +10%', 80: 'HDP +20%' };
const chartEndYearSelect = document.querySelector('#ps-chart-end-year');
const projectionEndYear = Math.max(...Array.from(chartEndYearSelect.options, (option) => Number(option.value)));

const SERIES_COLORS_LIGHT = [
  '#6B9AC4',
  '#7BB698',
  '#E3A869',
  '#A68FD1',
  '#DF8689',
  '#6FB5B8',
  '#D48BB4',
  '#8EA96B',
  '#C99D7E',
  '#8D99AE',
  '#7CA5D8',
  '#B5A0C9'
];

const SERIES_COLORS_DARK = [
  '#8AB8E6',
  '#8FD3B0',
  '#F2BE86',
  '#BFA8E8',
  '#F09C9F',
  '#84CFD2',
  '#E6A1C8',
  '#A8C485',
  '#DFB597',
  '#A7B4C9',
  '#96BCEE',
  '#CCB8DF'
];

const state = {
  dados: null,
  mppConfig: null,
  catalogScenarios: [],
  scenarioDetailsCache: new Map(),
  selectedCegs: [],
  sourceByCeg: new Map(), // cod_ceg -> 'official' | scenarioId (number)
  selectedYear: null,
  chartEndYear: Number(chartEndYearSelect.value),
  hdfMode: 'teifa_reserve',
  idRefModeOfficial: 'mme2022',
  aplicarExpurgosOfficial: true,
  includePchs: true,
  horimetroSearch: '',
  hdpExpandedCegs: new Set(),
  hdfExpandedCegs: new Set(),
  matrixTab: 'hdp',
  chartMode: 'fid1',
  chartPlantCeg: '',
  targetsChartPlantCeg: '',
  chartGranularity: 'annual',
  chartLabels: true,
  targetsChartLabels: false,
  chartFid1: null,
  modalScope: 'all',
  modalPlant: '',
  modalSearch: '',
  modalCheckedIds: new Set(),
  evaluations: [],
  availabilityTargets: null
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
    amber: dark ? '#f2be86' : '#e3a869',
    barGreen: dark ? '#7fc4a2' : '#82bea0',
    barRed: dark ? '#ea9799' : '#e29093',
    lineBlue: dark ? '#8ab8e6' : '#6b9ac4'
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
  return {
    show: !mob,
    right: 12,
    iconStyle: { borderColor: p.text },
    emphasis: { iconStyle: { borderColor: p.blue } },
    feature: {
      saveAsImage: {
        title: 'Salvar PNG',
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
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const palette = dark ? SERIES_COLORS_DARK : SERIES_COLORS_LIGHT;
  const allIdx = (state.dados?.usinas || []).findIndex((u) => u.cod_ceg === codCeg);
  const index = allIdx >= 0 ? allIdx : idx;
  return palette[index % palette.length];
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

function setAllSourcesOfficial() {
  for (const ceg of state.selectedCegs) {
    state.sourceByCeg.set(ceg, 'official');
  }
  syncUrlAndRecompute();
}

async function setPlantSource(codCeg, value) {
  if (value === 'official' || !value) {
    state.sourceByCeg.set(codCeg, 'official');
    syncUrlAndRecompute();
    return;
  }
  const scId = Number(value);
  if (!Number.isInteger(scId) || scId <= 0) return;
  try {
    await fetchScenarioDetails(scId);
    state.sourceByCeg.set(codCeg, scId);
    syncUrlAndRecompute();
  } catch (err) {
    showBanner(err?.message || 'Não foi possível carregar o cenário selecionado.', 'error');
  }
}

function syncUrl() {
  const url = new URL(window.location.href);
  if (state.selectedYear) url.searchParams.set('year', String(state.selectedYear));
  const scenariosIds = [...new Set(
    state.selectedCegs
      .map((ceg) => state.sourceByCeg.get(ceg))
      .filter((v) => typeof v === 'number' && v > 0)
  )];
  if (scenariosIds.length) url.searchParams.set('scenarios', scenariosIds.join(','));
  else url.searchParams.delete('scenarios');
  window.history.replaceState({}, '', url);
}

function syncUrlAndRecompute() {
  syncUrl();
  evaluateAll();
  renderAll();
}

function getActiveScenariosMap() {
  const map = new Map();
  for (const ceg of state.selectedCegs) {
    const src = state.sourceByCeg.get(ceg);
    if (typeof src === 'number' && state.scenarioDetailsCache.has(src)) {
      map.set(ceg, normalizeScenario(state.scenarioDetailsCache.get(src), state.dados));
    }
  }
  return map;
}

function evaluateAll() {
  const results = [];
  const warnings = [];
  for (const ceg of state.selectedCegs) {
    const src = state.sourceByCeg.get(ceg);
    const rawScenario = (typeof src === 'number' && state.scenarioDetailsCache.has(src))
      ? state.scenarioDetailsCache.get(src)
      : null;
    try {
      const ev = evaluatePlanPlant(state.dados, {
        codCeg: ceg,
        scenario: rawScenario,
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
  state.availabilityTargets = null;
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

  // Selected plant cards with source selector
  const cardsEl = document.querySelector('#ps-plant-cards');
  if (!state.selectedCegs.length) {
    cardsEl.innerHTML = '<span class="ps-empty-inline">Selecione um polo acima ou adicione uma UHE para iniciar.</span>';
  } else {
    cardsEl.innerHTML = state.selectedCegs.map((ceg, idx) => {
      const u = (state.dados?.usinas || []).find((x) => x.cod_ceg === ceg);
      if (!u) return '';
      const color = getColorForCeg(ceg, idx);
      const plantScenarios = (state.catalogScenarios || []).filter(
        (sc) => sc.cod_ceg === ceg || (u.plantId != null && Number(sc.plantId) === Number(u.plantId))
      );
      const currentSource = state.sourceByCeg.get(ceg) || 'official';
      const isSim = typeof currentSource === 'number';
      return `
        <div class="ps-plant-card ${isSim ? 'is-simulated' : ''}" data-ceg="${escapeHtml(ceg)}" title="${escapeHtml(u.usina)} — ${escapeHtml(normalizePoloName(u.polo))}">
          <span class="ps-plant-dot" style="--plant-color:${escapeHtml(color)}"></span>
          <div class="ps-plant-copy">
            <span class="ps-plant-name">${escapeHtml(u.usina)}</span>
            <select class="ps-plant-source" data-source-ceg="${escapeHtml(ceg)}" aria-label="Origem dos dados de ${escapeHtml(u.usina)}">
              <option value="official" ${!isSim ? 'selected' : ''}>Plano Oficial</option>
              ${plantScenarios.map((sc) => `
                <option value="${escapeHtml(sc.id)}" ${Number(currentSource) === Number(sc.id) ? 'selected' : ''}>
                  Cenário: ${escapeHtml(sc.nome)}
                </option>
              `).join('')}
            </select>
          </div>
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
    ? 'Base TEIFa × HP (mín. 48 h/ano) ou eventos simulados'
    : 'Apenas eventos forçados realizados / simulados';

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

  const plannedSourceLabel = info.plannedSource === 'scenario'
    ? 'Cenário simulado'
    : info.plannedSource === 'official'
      ? 'Plano oficial'
      : 'Sem cadastro';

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
  const activeScenarios = getActiveScenariosMap();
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
    activeScenariosByCeg: activeScenarios,
    dados: state.dados,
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

function renderHoursMatrix({ tbodySelector, keyField, expandedSet }) {
  const tbody = document.querySelector(tbodySelector);

  const evals = state.evaluations;
  if (!evals.length) {
    tbody.innerHTML = '<tr><td colspan="14">Nenhuma UHE selecionada.</td></tr>';
    return;
  }

  const grandMonths = Array(12).fill(0);
  let grandTotal = 0;
  for (const ev of evals) {
    const tbl = ev[keyField];
    for (let i = 0; i < 12; i += 1) grandMonths[i] += tbl.months[i] || 0;
    grandTotal += tbl.total || 0;
  }

  const renderCells = (arr, total) => arr.map((v) => {
    const val = Number(v) || 0;
    return `<td class="${val === 0 ? 'ps-cell-zero' : 'ps-cell-nonzero'}">${fmtNum(val, 1)}</td>`;
  }).join('') + `<td class="ps-col-total"><strong>${fmtNum(total, 1)}</strong></td>`;

  const rowsHtml = [];
  rowsHtml.push(`
    <tr class="ps-row-year">
      <td>${escapeHtml(state.selectedYear)} (Total seleção)</td>
      ${renderCells(grandMonths, grandTotal)}
    </tr>
  `);

  for (const ev of evals) {
    const tbl = ev[keyField];
    const expanded = expandedSet.has(ev.cod_ceg);
    const sourceBadge = ev.isOfficialBaseline
      ? '<span class="ps-source-mini">Oficial</span>'
      : `<span class="ps-source-mini is-sim">${escapeHtml(ev.sourceLabel)}</span>`;
    rowsHtml.push(`
      <tr class="ps-row-plant">
        <td>
          <button type="button" class="ps-tree-toggle" data-toggle-tree="${escapeHtml(keyField)}" data-ceg="${escapeHtml(ev.cod_ceg)}" aria-expanded="${expanded}">
            <span class="ps-tree-caret" aria-hidden="true">${expanded ? '−' : '+'}</span>
            <span>${escapeHtml(ev.usina)}</span>
          </button>
          ${sourceBadge}
        </td>
        ${renderCells(tbl.months, tbl.total)}
      </tr>
    `);

    if (expanded) {
      for (const ug of tbl.units) {
        rowsHtml.push(`
          <tr class="ps-row-unit">
            <td>${escapeHtml(ug.unitName)}</td>
            ${renderCells(ug.months, ug.total)}
          </tr>
        `);
      }
    }
  }

  tbody.innerHTML = rowsHtml.join('');
}

function renderHdfMemoryTable() {
  const tbody = document.querySelector('#ps-hdf-memory-tbody');
  const evals = state.evaluations;
  if (!evals.length) {
    tbody.innerHTML = '<tr><td colspan="7">Nenhuma UHE selecionada.</td></tr>';
    return;
  }

  tbody.innerHTML = evals.map((ev) => {
    const ref = ev.hdfTable.reference;
    const teifaPct = ref.teifa !== null ? `${fmtNum(ref.teifa * 100, 6)}%` : '—';
    let originText = 'Sem reserva TEIFa (eventos do cenário)';
    if (state.hdfMode === 'teifa_reserve') {
      if (ev.hdfTable.usedReserve) {
        originText = ref.appliedFloor
          ? `Piso mínimo ${ref.minHours} h/ano aplicado (calculado ${fmtNum(ref.hdfCalculado, 1)} h)`
          : `Reserva TEIFa × HP (${ref.daysInYear} dias)`;
      } else {
        originText = 'Eventos HDF explícitos no cenário (preservados)';
      }
    }
    return `
      <tr>
        <td><strong>${escapeHtml(ev.usina)}</strong></td>
        <td>${escapeHtml(ref.numUgs)}</td>
        <td>${ref.hpAno.toLocaleString('pt-BR')} h</td>
        <td>${teifaPct}</td>
        <td>${fmtNum(ref.hdfCalculado, 1)} h</td>
        <td><strong>${fmtNum(ref.hdfAjustado, 1)} h</strong></td>
        <td>${escapeHtml(originText)}</td>
      </tr>
    `;
  }).join('');
}

function renderIdAndFidMatrices() {
  const idBadge = document.querySelector('#ps-id-badge');
  if (idBadge) idBadge.textContent = `Base ONS até ${state.dados?.mes_base || '—'}`;

  const idTbody = document.querySelector('#ps-id-tbody');
  const fidTbody = document.querySelector('#ps-fid-tbody');
  const evals = state.evaluations;

  if (!evals.length) {
    idTbody.innerHTML = '<tr><td colspan="13">Nenhuma UHE selecionada.</td></tr>';
    fidTbody.innerHTML = '<tr><td colspan="13">Nenhuma UHE selecionada.</td></tr>';
    return;
  }

  idTbody.innerHTML = evals.map((ev) => {
    const sourceBadge = ev.isOfficialBaseline
      ? '<span class="ps-source-mini">Oficial</span>'
      : `<span class="ps-source-mini is-sim">${escapeHtml(ev.sourceLabel)}</span>`;
    const cells = ev.monthlyMetrics.map((m) => {
      const risk = m.fid_bruto !== null && m.fid_bruto < 1;
      const cls = [risk ? 'ps-cell-risk' : '', m.isHistorical ? 'ps-cell-hist' : ''].filter(Boolean).join(' ');
      const title = `${m.isHistorical ? 'Realizado ONS' : 'Projetado'} · ID Ref: ${fmtPct(m.id_referencia, 2)}`;
      return `<td class="${cls}" title="${escapeHtml(title)}">${m.id_verificado !== null ? fmtPct(m.id_verificado, 2) : '—'}</td>`;
    }).join('');
    return `<tr><td><strong>${escapeHtml(ev.usina)}</strong> ${sourceBadge}</td>${cells}</tr>`;
  }).join('');

  fidTbody.innerHTML = evals.map((ev) => {
    const sourceBadge = ev.isOfficialBaseline
      ? '<span class="ps-source-mini">Oficial</span>'
      : `<span class="ps-source-mini is-sim">${escapeHtml(ev.sourceLabel)}</span>`;
    const cells = ev.monthlyMetrics.map((m) => {
      const risk = m.fid_bruto !== null && m.fid_bruto < 1;
      const cls = [risk ? 'ps-cell-risk' : '', m.isHistorical ? 'ps-cell-hist' : ''].filter(Boolean).join(' ');
      const title = `${m.isHistorical ? 'Realizado ONS' : 'Projetado'} · FID MRA: ${m.fid_mra !== null ? fmtNum(m.fid_mra, 4) : '—'}`;
      return `<td class="${cls}" title="${escapeHtml(title)}">${m.fid_bruto !== null ? fmtNum(m.fid_bruto, 4) : '—'}</td>`;
    }).join('');
    return `<tr><td><strong>${escapeHtml(ev.usina)}</strong> ${sourceBadge}</td>${cells}</tr>`;
  }).join('');
}

function getAvailabilityTargets() {
  if (state.dados?.sql_aviso) return [];
  if (!state.availabilityTargets) {
    const plants = state.evaluations.map((ev) => evaluateAvailabilityTargets(state.dados, {
      codCeg: ev.cod_ceg,
      year: state.selectedYear,
      chartEndYear: projectionEndYear,
      hdfMode: state.hdfMode,
      aplicarExpurgosOfficial: state.aplicarExpurgosOfficial
    }));
    state.availabilityTargets = plants.length > 1 ? [consolidateAvailabilityTargets(plants), ...plants] : plants;
  }
  return state.availabilityTargets;
}

function renderAvailabilityTargetsTable() {
  const tbody = document.querySelector('#ps-targets-tbody');
  const rows = getAvailabilityTargets();
  if (!rows.length) {
    const message = state.dados?.sql_aviso ? 'Plano oficial indisponível.' : 'Nenhuma UHE com projeção disponível.';
    tbody.innerHTML = `<tr><td colspan="13">${message}</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.flatMap(({ name, targets }) => targets.map(({ level, monthly }) => {
    const cells = monthly.map((value) => `<td>${value === null ? '—' : fmtPct(value)}</td>`).join('');
    return `<tr data-target-level="${level}"><th scope="row">${escapeHtml(name)} · ${level}% <span class="ps-source-mini">${TARGET_RULE_LABELS[level]}</span></th>${cells}</tr>`;
  })).join('');
}

function fmtMesLabel(ym) {
  const [y, m] = String(ym || '').split('-');
  if (!y || !m) return ym || '';
  const name = MONTH_LABELS[Number(m) - 1];
  return name ? `${name.slice(0, 3)}/${y.slice(-2)}` : ym;
}

function syncChartControlsState() {
  const evals = state.evaluations;
  document.querySelectorAll('#ps-chart-mode .sim-seg').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.chartMode === state.chartMode);
  });

  const granBtns = document.querySelectorAll('#ps-chart-granularity .sim-seg');
  if (granBtns.length >= 2) {
    if (state.chartMode === 'fid1' || state.chartMode === 'targets') {
      granBtns[0].textContent = 'Dezembro (anual)';
      granBtns[1].textContent = 'Mensal (ano)';
    } else {
      granBtns[0].textContent = 'Horizonte completo';
      granBtns[1].textContent = `Ano ${state.selectedYear}`;
    }
    granBtns.forEach((b) => {
      b.classList.toggle('is-active', b.dataset.granularity === state.chartGranularity);
    });
  }

  const labelsWrap = document.querySelector('#ps-chart-labels-wrap');
  const isTargets = state.chartMode === 'targets';
  labelsWrap.hidden = !isTargets && state.chartMode !== 'fid1';
  labelsWrap.querySelector('input').checked = isTargets ? state.targetsChartLabels : state.chartLabels;
  labelsWrap.querySelector('span').textContent = isTargets ? 'Rótulos (ID%)' : 'Rótulos (ID% / meses)';
  document.querySelector('#ps-chart-horizon-wrap').hidden = state.chartGranularity === 'monthly';

  const plantWrap = document.querySelector('#ps-chart-plant-wrap');
  const plantSel = document.querySelector('#ps-chart-plant-select');
  if (!plantWrap || !plantSel) return;

  if (state.chartMode === 'targets') {
    const rows = getAvailabilityTargets();
    plantWrap.hidden = rows.length <= 1;
    if (!rows.some((row) => row.codCeg === state.targetsChartPlantCeg)) state.targetsChartPlantCeg = '';
    plantSel.replaceChildren(...rows.map((row) => new Option(row.name, row.codCeg)));
    plantSel.value = state.targetsChartPlantCeg;
    return;
  }

  if (state.chartMode === 'fid1' || evals.length <= 1) {
    plantWrap.hidden = true;
    if (evals.length === 1) state.chartPlantCeg = evals[0].cod_ceg;
    return;
  }

  plantWrap.hidden = false;
  if (state.chartMode === 'taxas') {
    plantSel.replaceChildren(
      new Option('Todas as selecionadas', ''),
      ...evals.map((ev) => new Option(ev.usina, ev.cod_ceg))
    );
    if (state.chartPlantCeg && evals.some((ev) => ev.cod_ceg === state.chartPlantCeg)) {
      plantSel.value = state.chartPlantCeg;
    } else {
      state.chartPlantCeg = '';
      plantSel.value = '';
    }
  } else {
    plantSel.replaceChildren(
      ...evals.map((ev) => new Option(ev.usina, ev.cod_ceg))
    );
    if (!state.chartPlantCeg || !evals.some((ev) => ev.cod_ceg === state.chartPlantCeg)) {
      state.chartPlantCeg = evals[0].cod_ceg;
    }
    plantSel.value = state.chartPlantCeg;
  }
}

function isWithinChartHorizon({ mes }) {
  return mes <= `${state.chartEndYear}-12`;
}

function renderChartFid1(evals, p, mob) {
  const eyebrowEl = document.querySelector('#ps-chart-eyebrow');
  const titleEl = document.querySelector('#ps-chart-title');
  if (eyebrowEl) eyebrowEl.textContent = 'MARGEM DE SEGURANÇA EM MESES (ID% E MESES ATÉ FID = 1)';
  if (state.chartGranularity === 'annual') {
    const firstYear = evals[0]?.decemberSeries[0]?.year || 2024;
    titleEl.textContent = `Tempo para FID = 1 (Dez/${String(firstYear).slice(-2)} a Dez/${String(state.chartEndYear).slice(-2)})`;
  } else {
    titleEl.textContent = `Tempo para FID = 1 (Jan a Dez/${state.selectedYear})`;
  }

  const categories = state.chartGranularity === 'annual'
    ? evals[0].decemberSeries.filter(isWithinChartHorizon).map((pt) => pt.label)
    : MONTH_LABELS.map((m) => m.slice(0, 3));

  const series = evals.map((ev, idx) => {
    const color = getColorForCeg(ev.cod_ceg, idx);
    const points = state.chartGranularity === 'annual'
      ? ev.decemberSeries.filter(isWithinChartHorizon)
      : ev.monthlyMetrics;

    const data = points.map((pt) => ({
      value: pt.tempo_fid1_meses !== null ? Number(pt.tempo_fid1_meses.toFixed(2)) : null,
      idPct: pt.id_verificado !== null ? pt.id_verificado * 100 : null,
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
      symbolSize: 7,
      lineStyle: { width: 2.5, color },
      itemStyle: { color },
      label: {
        show: state.chartLabels,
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

  state.chartFid1.setOption({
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
        return renderTooltipCard({
          title: list[0].axisValueLabel,
          subtitle: 'Tempo para atingir FID = 1 (em meses de 1 UG média)',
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
      bottom: 40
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
    series
  }, true);
}

function renderChartTaxas(evals, p, mob) {
  const eyebrowEl = document.querySelector('#ps-chart-eyebrow');
  const titleEl = document.querySelector('#ps-chart-title');
  const targetEvals = state.chartPlantCeg
    ? evals.filter((ev) => ev.cod_ceg === state.chartPlantCeg)
    : evals;
  const activeEvals = targetEvals.length ? targetEvals : evals;
  const isSingle = activeEvals.length === 1;
  const onlySelectedYear = state.chartGranularity === 'monthly';

  if (eyebrowEl) eyebrowEl.textContent = 'TRAJETÓRIA REGULATÓRIA · JANELA MÓVEL 60 MESES · TEIFa & TEIP';
  titleEl.textContent = isSingle
    ? `TEIFa & TEIP — ${activeEvals[0].usina} (${onlySelectedYear ? state.selectedYear : 'Horizonte completo'})`
    : `TEIFa & TEIP (${activeEvals.length} UHEs · ${onlySelectedYear ? state.selectedYear : 'Horizonte completo'})`;

  const getPoints = (ev) => (onlySelectedYear
    ? ev.monthlyMetrics
    : ev.projectedSeries.filter(isWithinChartHorizon));

  const basePoints = getPoints(activeEvals[0]);
  const categories = basePoints.map((pt) => fmtMesLabel(pt.mes));
  const series = [];

  if (isSingle) {
    const ev = activeEvals[0];
    const pts = getPoints(ev);
    series.push(
      {
        name: 'TEIFa (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.red, width: 2.5 },
        itemStyle: { color: p.red },
        data: pts.map((pt) => (pt.teifa !== null ? Number((pt.teifa * 100).toFixed(4)) : null))
      },
      {
        name: 'TEIP (%)',
        type: 'line',
        smooth: 0.2,
        symbolSize: 5,
        lineStyle: { color: p.amber, width: 2.5 },
        itemStyle: { color: p.amber },
        data: pts.map((pt) => (pt.teip !== null ? Number((pt.teip * 100).toFixed(4)) : null))
      }
    );
  } else {
    activeEvals.forEach((ev, idx) => {
      const color = getColorForCeg(ev.cod_ceg, idx);
      const pts = getPoints(ev);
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
          data: pts.map((pt) => (pt.teifa !== null ? Number((pt.teifa * 100).toFixed(4)) : null))
        },
        {
          name: `${tag} · TEIP (%)`,
          type: 'line',
          smooth: 0.2,
          symbol: 'none',
          lineStyle: { color, type: 'dashed', width: 2 },
          itemStyle: { color },
          data: pts.map((pt) => (pt.teip !== null ? Number((pt.teip * 100).toFixed(4)) : null))
        }
      );
    });
  }

  state.chartFid1.setOption({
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
        return renderTooltipCard({
          title: items[0].axisValueLabel,
          badge: 'Taxas 60m',
          subtitle: isSingle ? `${activeEvals[0].usina} (${activeEvals[0].sourceLabel})` : 'Comparativo multi-UHE',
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
    series
  }, true);
}

function renderChartFluxo(evals, p, mob) {
  const eyebrowEl = document.querySelector('#ps-chart-eyebrow');
  const titleEl = document.querySelector('#ps-chart-title');
  const ev = evals.find((item) => item.cod_ceg === state.chartPlantCeg) || evals[0];
  if (!ev) return;

  const onlySelectedYear = state.chartGranularity === 'monthly';
  const rawFlow = ev.flowSeries || [];
  const flowSeries = onlySelectedYear
    ? rawFlow.filter((f) => String(f.mes).startsWith(`${state.selectedYear}-`))
    : rawFlow.filter(isWithinChartHorizon);

  if (eyebrowEl) eyebrowEl.textContent = 'TRAJETÓRIA REGULATÓRIA · JANELA MÓVEL 60 MESES · ENTRADA / SAÍDA (60M)';
  titleEl.textContent = `${ev.usina} — Entrada, Saída Mensal e Saldo Acumulado (FID = 1)`;

  const categories = flowSeries.map((f) => fmtMesLabel(f.mes));

  state.chartFid1.setOption({
    backgroundColor: 'transparent',
    tooltip: {
      ...flowTooltipChrome({
        mob,
        chartDom: state.chartFid1.getDom()
      }),
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params];
        const idx = items[0]?.dataIndex ?? 0;
        const f = flowSeries[idx];
        if (!f) return '';
        return renderFlowImpactTooltip({
          plantName: ev.usina,
          monthLabel: fmtMesLabel(f.mes),
          leavingMonthLabel: fmtMesLabel(f.mesSaindo),
          subtitle: `Fluxo na janela móvel de 60 meses · ${ev.sourceLabel}`,
          saindoTotal: f.saindoTotal,
          saindoProg: f.saindoProg,
          saindoForc: f.saindoForc,
          entrandoTotal: f.entrandoTotal,
          entrandoProg: f.entrandoProg,
          entrandoForc: f.entrandoForc,
          saldoMensal: f.saldoMensal,
          saldoAcumulado: f.saldoAcumulado,
          saldoAcumuladoDias: f.saldoAcumuladoDias,
          fidBruto: f.fidBruto,
          leavingEvents: f.leavingEvents || [],
          enteringEvents: f.enteringEvents || [],
          maxEventsPerSection: mob ? 4 : 6,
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
      left: 74,
      right: mob ? 56 : 82,
      bottom: 64
    },
    xAxis: {
      type: 'category',
      name: 'Mês de apuração (fim da janela)',
      nameLocation: 'middle',
      nameGap: 24,
      nameTextStyle: { color: p.text, fontSize: 11 },
      data: categories,
      axisLabel: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } }
    },
    yAxis: [
      {
        type: 'value',
        name: 'Entrada / Saída mensal (h·UG)',
        nameLocation: 'middle',
        nameGap: 54,
        nameTextStyle: { color: p.text, fontSize: 11, fontWeight: 600 },
        scale: false,
        axisLabel: { color: p.text, fontSize: 11, formatter: (v) => fmtNum(v, 0) },
        splitLine: { lineStyle: { color: p.grid } }
      },
      {
        type: 'value',
        name: 'Saldo acumulado FID = 1 (h·UG)',
        nameLocation: 'middle',
        nameGap: 62,
        nameTextStyle: { color: p.lineBlue, fontSize: 11, fontWeight: 600 },
        scale: false,
        axisLine: { show: true, lineStyle: { color: p.lineBlue } },
        axisLabel: { color: p.lineBlue, fontSize: 11, formatter: (v) => fmtNum(v, 0) },
        splitLine: { show: false }
      }
    ],
    dataZoom: buildPlanDataZoom(p),
    series: [
      {
        name: 'Saindo (-60m)',
        type: 'bar',
        yAxisIndex: 0,
        stack: 'fluxo60m',
        barMaxWidth: 36,
        itemStyle: { color: p.barGreen, borderRadius: [3, 3, 0, 0] },
        data: flowSeries.map((f) => f.saindoTotal),
        markLine: {
          silent: true,
          symbol: 'none',
          label: { show: false },
          lineStyle: { color: p.axisLine, width: 1 },
          data: [{ yAxis: 0 }]
        }
      },
      {
        name: 'Entrando (Mês)',
        type: 'bar',
        yAxisIndex: 0,
        stack: 'fluxo60m',
        barMaxWidth: 36,
        itemStyle: { color: p.barRed, borderRadius: [0, 0, 3, 3] },
        data: flowSeries.map((f) => f.entrandoNeg)
      },
      {
        name: 'Saldo acumulado FID = 1 (h·UG)',
        type: 'line',
        yAxisIndex: 1,
        smooth: 0.2,
        smoothMonotone: 'x',
        symbol: 'circle',
        symbolSize: 6,
        z: 5,
        lineStyle: { color: p.lineBlue, width: 2.5 },
        itemStyle: { color: p.lineBlue },
        data: flowSeries.map((f) => f.saldoAcumulado),
        markLine: {
          silent: true,
          symbol: 'none',
          lineStyle: { color: p.red, type: 'dashed', width: 1.5 },
          label: { formatter: 'FID = 1 (0 h)', position: 'insideEndTop', color: p.red, fontWeight: 600 },
          data: [{ yAxis: 0 }]
        }
      }
    ]
  }, true);
}

function renderChartAvailabilityTargets(p, mob) {
  const rows = getAvailabilityTargets();
  const row = rows.find((entry) => entry.codCeg === state.targetsChartPlantCeg) || rows[0];
  const annual = state.chartGranularity === 'annual';
  document.querySelector('#ps-chart-eyebrow').textContent = 'ÍNDICE DE DISPONIBILIDADE · JANELA MÓVEL DE 60 MESES';
  document.querySelector('#ps-chart-title').textContent = row && !annual
    ? `Metas de disponibilidade CTG Brasil — ${state.selectedYear}`
    : 'Metas de disponibilidade CTG Brasil';

  if (!row) {
    state.chartFid1.setOption({
      title: { text: 'Plano oficial indisponível.', left: 'center', top: 'middle', textStyle: { color: p.text, fontSize: 13 } }
    }, true);
    return;
  }

  const colors = [p.green, p.blue, p.amber];
  const months = annual ? row.decembers.filter((mes) => isWithinChartHorizon({ mes })) : row.months;
  const categories = months.map(fmtMesLabel);
  const series = row.targets.map(({ level, annual: decemberValues, monthly }, index) => ({
    name: `Meta ${level}%`,
    type: 'line',
    smooth: 0.2,
    smoothMonotone: 'x',
    symbol: ['circle', 'diamond', 'triangle'][index],
    symbolSize: [8, 7, 6][index],
    lineStyle: { width: 2.5, type: ['dotted', 'dashed', 'dotted'][index] },
    label: {
      show: state.targetsChartLabels,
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
    data: annual ? decemberValues.slice(0, months.length) : monthly
  }));

  state.chartFid1.setOption({
    color: colors,
    tooltip: {
      ...tooltipChrome({ trigger: 'axis', appendToBody: !mob, confine: mob, isDark: p.dark }),
      formatter: (items) => {
        if (!items?.length) return '';
        return renderTooltipCard({
          title: items[0].axisValueLabel,
          subtitle: row.name,
          rows: items.map((item) => ({
            label: `${item.seriesName} · ${TARGET_RULE_LABELS[row.targets[item.seriesIndex].level]}`,
            value: Number.isFinite(item.value) ? fmtPct(item.value) : '—',
            color: item.color
          })),
          isDark: p.dark
        });
      }
    },
    legend: { top: 4, textStyle: { color: p.legendText, fontSize: 12 } },
    toolbox: buildPlanToolbox(p, mob),
    grid: { top: 52, left: 64, right: 28, bottom: 40 },
    xAxis: {
      type: 'category',
      data: categories,
      axisLabel: { color: p.text, fontSize: 11 },
      axisLine: { lineStyle: { color: p.axisLine } }
    },
    yAxis: {
      type: 'value',
      scale: true,
      name: 'ID (%)',
      nameTextStyle: { color: p.text, fontSize: 11 },
      axisLabel: { color: p.text, fontSize: 11, formatter: (value) => fmtPct(value) },
      splitLine: { lineStyle: { color: p.grid } }
    },
    series
  }, true);
}

function renderChartSection() {
  const container = document.querySelector('#ps-chart-fid1');
  if (!container || typeof window.echarts === 'undefined') return;

  const evals = state.evaluations;
  if (!evals.length) {
    if (state.chartFid1) {
      state.chartFid1.clear();
    }
    return;
  }

  syncChartControlsState();
  if (!state.chartFid1) {
    state.chartFid1 = initEnhancedPlanChart(container);
  }

  const p = getPalette();
  const mob = window.innerWidth <= 860;

  if (state.chartMode === 'taxas') {
    renderChartTaxas(evals, p, mob);
  } else if (state.chartMode === 'fluxo') {
    renderChartFluxo(evals, p, mob);
  } else if (state.chartMode === 'targets') {
    renderChartAvailabilityTargets(p, mob);
  } else {
    renderChartFid1(evals, p, mob);
  }
}

function syncMatrixCardView() {
  const year = state.selectedYear ?? '—';

  const metaByTab = {
    hdp: {
      eyebrow: 'INDISPONIBILIDADE PROGRAMADA POR MÊS',
      title: `Horas de Desligamento Programado (HDP) — ${year}`
    },
    hdf: {
      eyebrow: 'RESERVA E EVENTOS DE INDISPONIBILIDADE FORÇADA',
      title: `Horas de Desligamento Forçado (HDF) — ${year}`
    },
    id: {
      eyebrow: 'JANELA MÓVEL 60 MESES',
      title: `Projeção do ID – Índice de Disponibilidade (60 meses) para ${year}`
    },
    fid: {
      eyebrow: 'FATOR DO ÍNDICE DE DISPONIBILIDADE (ID / ID REF)',
      title: `Projeção do FID para ${year}`
    },
    targets: {
      eyebrow: 'ÍNDICE DE DISPONIBILIDADE · JANELA MÓVEL DE 60 MESES',
      title: `Metas de disponibilidade CTG Brasil — ${year}`
    }
  };
  const tab = Object.hasOwn(metaByTab, state.matrixTab) ? state.matrixTab : 'hdp';
  state.matrixTab = tab;

  const eyebrowEl = document.querySelector('#ps-matrix-eyebrow');
  const titleEl = document.querySelector('#ps-matrix-title');
  if (eyebrowEl) eyebrowEl.textContent = metaByTab[tab].eyebrow;
  if (titleEl) titleEl.textContent = metaByTab[tab].title;

  document.querySelectorAll('#ps-matrix-tab .sim-seg').forEach((btn) => {
    const active = btn.dataset.matrixTab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  for (const key of Object.keys(metaByTab)) {
    const panel = document.querySelector(`#ps-panel-${key}`);
    if (panel) panel.hidden = key !== tab;
  }

  const treeActions = document.querySelector('#ps-matrix-tree-actions');
  if (treeActions) treeActions.hidden = !(tab === 'hdp' || tab === 'hdf');
  const idBadge = document.querySelector('#ps-id-badge');
  if (idBadge) idBadge.hidden = tab !== 'id';
  const fidBadge = document.querySelector('#ps-fid-badge');
  if (fidBadge) fidBadge.hidden = tab !== 'fid';
  if (tab === 'targets') renderAvailabilityTargetsTable();
}

function renderAll() {
  renderControls();
  const hasPlants = state.selectedCegs.length > 0;
  document.querySelector('#ps-empty-state').hidden = hasPlants;
  document.querySelector('#ps-workspace').hidden = !hasPlants;
  if (!hasPlants) {
    if (state.chartFid1) state.chartFid1.clear();
    return;
  }
  renderKpis();
  renderHorimetroTable();
  renderHoursMatrix({
    tbodySelector: '#ps-hdp-tbody',
    keyField: 'hdpTable',
    expandedSet: state.hdpExpandedCegs
  });
  renderHoursMatrix({
    tbodySelector: '#ps-hdf-tbody',
    keyField: 'hdfTable',
    expandedSet: state.hdfExpandedCegs
  });
  renderHdfMemoryTable();
  renderIdAndFidMatrices();
  syncMatrixCardView();
  renderChartSection();
}

function openScenariosModal() {
  const modal = document.querySelector('#modal-plan-scenarios');
  if (!modal) return;
  state.modalCheckedIds.clear();
  for (const src of state.sourceByCeg.values()) {
    if (typeof src === 'number') state.modalCheckedIds.add(src);
  }
  const plantSel = document.querySelector('#ps-modal-plant-filter');
  plantSel.replaceChildren(
    new Option('Todas as UHEs', ''),
    ...(state.dados?.usinas || []).map((u) => new Option(u.usina, u.cod_ceg))
  );
  plantSel.value = state.modalPlant;
  renderScenariosModalBody();
  if (typeof modal.showModal === 'function') modal.showModal();
  else modal.setAttribute('open', 'true');
}

function renderScenariosModalBody() {
  const all = state.catalogScenarios || [];
  const mine = all.filter((s) => s.isOwner !== false);
  const shared = all.filter((s) => s.compartilhado_comigo);
  document.querySelector('#ps-tab-all').textContent = String(all.length);
  document.querySelector('#ps-tab-mine').textContent = String(mine.length);
  document.querySelector('#ps-tab-shared').textContent = String(shared.length);

  const term = state.modalSearch.trim().toLowerCase();
  const filtered = all.filter((sc) => {
    if (state.modalScope === 'mine' && sc.isOwner === false) return false;
    if (state.modalScope === 'shared' && !sc.compartilhado_comigo) return false;
    if (state.modalPlant && sc.cod_ceg !== state.modalPlant) return false;
    if (term) {
      const text = `${sc.nome} ${sc.uheNome || ''} ${sc.criado_por || ''}`.toLowerCase();
      if (!text.includes(term)) return false;
    }
    return true;
  });

  const tbody = document.querySelector('#ps-modal-tbody');
  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7">Nenhum cenário encontrado para os filtros informados.</td></tr>';
  } else {
    tbody.innerHTML = filtered.map((sc) => {
      const checked = state.modalCheckedIds.has(Number(sc.id));
      const accessLabel = sc.isOwner !== false ? 'Próprio' : `Compartilhado (${sc.criado_por || 'equipe'})`;
      return `
        <tr data-modal-sc-id="${escapeHtml(sc.id)}">
          <td class="ps-col-check"><input type="checkbox" class="ps-modal-check" data-sc-id="${escapeHtml(sc.id)}" ${checked ? 'checked' : ''} aria-label="Selecionar ${escapeHtml(sc.nome)}" /></td>
          <td><strong>${escapeHtml(sc.nome)}</strong></td>
          <td>${escapeHtml(sc.uheNome || sc.cod_ceg || '—')}</td>
          <td>${escapeHtml(sc.horizonte_meses || 24)} m</td>
          <td>${escapeHtml(sc.total_eventos ?? (sc.eventos?.length ?? 0))}</td>
          <td>${escapeHtml(accessLabel)}</td>
          <td>${formatDateBr(sc.alterado_em || sc.criado_em)}</td>
        </tr>
      `;
    }).join('');
  }

  document.querySelector('#ps-modal-count').textContent = `${state.modalCheckedIds.size} selecionado(s)`;
  document.querySelector('#btn-ps-confirm-scenarios').disabled = state.modalCheckedIds.size === 0;
}

async function applySelectedScenariosFromModal() {
  const ids = [...state.modalCheckedIds];
  if (!ids.length) return;
  try {
    const details = await Promise.all(ids.map((id) => fetchScenarioDetails(id)));
    for (const raw of details) {
      const norm = normalizeScenario(raw, state.dados);
      if (!norm.cod_ceg) continue;
      if (!state.selectedCegs.includes(norm.cod_ceg)) {
        state.selectedCegs.push(norm.cod_ceg);
      }
      state.sourceByCeg.set(norm.cod_ceg, Number(norm.id));
    }
    const modal = document.querySelector('#modal-plan-scenarios');
    if (typeof modal?.close === 'function') modal.close();
    syncUrlAndRecompute();
  } catch (err) {
    showBanner(err?.message || 'Erro ao aplicar cenários selecionados.', 'error');
  }
}

function bindEvents() {
  document.querySelector('#ps-refresh')?.addEventListener('click', () => { void loadInitialData(true); });

  document.querySelector('#ps-polo-buttons')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.ps-polo-btn');
    if (!btn) return;
    togglePoloSelection(btn.dataset.polo);
  });

  document.querySelector('#btn-ps-select-all')?.addEventListener('click', selectAllPlants);
  document.querySelector('#btn-ps-clear-plants')?.addEventListener('click', clearAllPlants);
  document.querySelector('#btn-ps-all-official')?.addEventListener('click', setAllSourcesOfficial);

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

  document.querySelector('#ps-plant-cards')?.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-source-ceg]');
    if (sel) void setPlantSource(sel.dataset.sourceCeg, sel.value);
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
  chartEndYearSelect.addEventListener('change', () => {
    state.chartEndYear = Number(chartEndYearSelect.value);
    renderChartSection();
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

  const bindTreeClicks = (tbodySelector, expandedSet, keyField) => {
    document.querySelector(tbodySelector)?.addEventListener('click', (e) => {
      const btn = e.target.closest(`[data-toggle-tree="${keyField}"]`);
      if (!btn) return;
      const ceg = btn.dataset.ceg;
      if (expandedSet.has(ceg)) expandedSet.delete(ceg);
      else expandedSet.add(ceg);
      renderAll();
    });
  };
  bindTreeClicks('#ps-hdp-tbody', state.hdpExpandedCegs, 'hdpTable');
  bindTreeClicks('#ps-hdf-tbody', state.hdfExpandedCegs, 'hdfTable');

  document.querySelector('#ps-matrix-tab')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-matrix-tab]');
    if (!btn) return;
    state.matrixTab = btn.dataset.matrixTab;
    syncMatrixCardView();
  });
  document.querySelector('#btn-ps-matrix-expand')?.addEventListener('click', () => {
    const expandedSet = state.matrixTab === 'hdf' ? state.hdfExpandedCegs : state.hdpExpandedCegs;
    state.selectedCegs.forEach((c) => expandedSet.add(c));
    renderAll();
  });
  document.querySelector('#btn-ps-matrix-collapse')?.addEventListener('click', () => {
    const expandedSet = state.matrixTab === 'hdf' ? state.hdfExpandedCegs : state.hdpExpandedCegs;
    expandedSet.clear();
    renderAll();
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

  document.querySelector('#btn-ps-matrix-png')?.addEventListener('click', async () => {
    const btn = document.querySelector('#btn-ps-matrix-png');
    const tab = state.matrixTab || 'hdp';
    const tableEl = document.querySelector(`#ps-panel-${tab} .ps-matrix-table`);
    if (!tableEl) return;
    if (btn) btn.disabled = true;
    try {
      const badgeText = tab === 'id'
        ? (document.querySelector('#ps-id-badge')?.textContent?.trim() || '')
        : tab === 'fid'
          ? (document.querySelector('#ps-fid-badge')?.textContent?.trim() || '')
          : `Ano ${state.selectedYear || '—'} · Base ONS ${state.dados?.mes_base || '—'}`;
      await exportTableToPng({
        tableEl,
        subtitle: document.querySelector('#ps-matrix-eyebrow')?.textContent?.trim() || '',
        title: document.querySelector('#ps-matrix-title')?.textContent?.trim() || 'Quadro Mensal',
        badge: badgeText,
        filename: `simulador-plano-${tab}-${state.selectedYear || 'atual'}.png`
      });
    } catch (err) {
      showBanner(err?.message || 'Erro ao gerar imagem do quadro mensal.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.querySelector('#ps-chart-mode')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-chart-mode]');
    if (!btn) return;
    state.chartMode = btn.dataset.chartMode;
    renderChartSection();
  });
  document.querySelector('#ps-chart-plant-select')?.addEventListener('change', (e) => {
    if (state.chartMode === 'targets') state.targetsChartPlantCeg = e.target.value;
    else state.chartPlantCeg = e.target.value;
    renderChartSection();
  });
  document.querySelector('#ps-chart-granularity')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-granularity]');
    if (!btn) return;
    state.chartGranularity = btn.dataset.granularity;
    renderChartSection();
  });
  document.querySelector('#ps-chart-labels')?.addEventListener('change', (e) => {
    if (state.chartMode === 'targets') state.targetsChartLabels = e.target.checked;
    else state.chartLabels = e.target.checked;
    renderChartSection();
  });

  document.querySelector('#btn-ps-import-scenarios')?.addEventListener('click', openScenariosModal);
  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dlg = btn.closest('dialog');
      if (typeof dlg?.close === 'function') dlg.close();
      else dlg?.removeAttribute('open');
    });
  });

  document.querySelector('#ps-modal-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-scope]');
    if (!btn) return;
    state.modalScope = btn.dataset.scope;
    document.querySelectorAll('#ps-modal-tabs .sim-seg').forEach((b) => {
      const active = b.dataset.scope === state.modalScope;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    renderScenariosModalBody();
  });
  document.querySelector('#ps-modal-plant-filter')?.addEventListener('change', (e) => {
    state.modalPlant = e.target.value;
    renderScenariosModalBody();
  });
  document.querySelector('#ps-modal-search')?.addEventListener('input', (e) => {
    state.modalSearch = e.target.value;
    renderScenariosModalBody();
  });
  document.querySelector('#ps-modal-tbody')?.addEventListener('change', (e) => {
    const chk = e.target.closest('.ps-modal-check');
    if (!chk) return;
    const scId = Number(chk.dataset.scId);
    if (chk.checked) {
      // Garante um cenário por UHE dentro da seleção do modal
      const targetSc = state.catalogScenarios.find((s) => Number(s.id) === scId);
      if (targetSc?.cod_ceg) {
        for (const existingId of [...state.modalCheckedIds]) {
          const existing = state.catalogScenarios.find((s) => Number(s.id) === existingId);
          if (existing?.cod_ceg === targetSc.cod_ceg) state.modalCheckedIds.delete(existingId);
        }
      }
      state.modalCheckedIds.add(scId);
    } else {
      state.modalCheckedIds.delete(scId);
    }
    renderScenariosModalBody();
  });
  document.querySelector('#btn-ps-confirm-scenarios')?.addEventListener('click', () => {
    void applySelectedScenariosFromModal();
  });

  const chartContainer = document.querySelector('#ps-chart-fid1');
  const chartObserver = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (width > 0 && height > 0) state.chartFid1?.resize();
  });
  chartObserver.observe(chartContainer);

  const themeObserver = new MutationObserver(() => {
    renderControls();
    if (state.evaluations.length) renderChartSection();
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

async function applyInitialSelectionFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const yearParam = Number(params.get('year'));
  const availableYears = getAvailableYears();
  if (Number.isInteger(yearParam) && availableYears.includes(yearParam)) {
    state.selectedYear = yearParam;
  } else if (!state.selectedYear) {
    state.selectedYear = defaultYearFromDados(state.dados);
  }

  const scParams = [];
  if (params.get('scenario')) scParams.push(Number(params.get('scenario')));
  if (params.get('scenarios')) {
    params.get('scenarios').split(',').forEach((s) => scParams.push(Number(s.trim())));
  }
  const validScIds = [...new Set(scParams.filter((n) => Number.isInteger(n) && n > 0))];

  if (validScIds.length) {
    try {
      const loaded = await Promise.all(validScIds.map((id) => fetchScenarioDetails(id)));
      for (const raw of loaded) {
        const norm = normalizeScenario(raw, state.dados);
        if (norm.cod_ceg) {
          if (!state.selectedCegs.includes(norm.cod_ceg)) state.selectedCegs.push(norm.cod_ceg);
          state.sourceByCeg.set(norm.cod_ceg, Number(norm.id));
        }
      }
    } catch {
      // fallback abaixo
    }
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

async function loadInitialData(forceRefresh = false) {
  try {
    if (forceRefresh) state.scenarioDetailsCache.clear();
    const [dados, scenariosRes, mppRes] = await Promise.all([
      getJson('/api/fid-simulator/data'),
      getJson('/api/fid-simulator/scenarios').catch(() => ({ items: [] })),
      getJson('/api/mpp-scheduler/context').catch(() => null)
    ]);

    state.dados = dados;
    state.catalogScenarios = scenariosRes?.items || [];
    state.mppConfig = mppRes;

    document.querySelector('#ps-ons-base').textContent = dados?.mes_base || '—';

    await applyInitialSelectionFromUrl();
    evaluateAll();
    renderAll();
  } catch (err) {
    showBanner(err?.message || 'Erro ao carregar dados do Simulador Plano.', 'error');
  }
}

async function bootstrap() {
  replaceLocalIcons();
  await initializeAuthenticatedPage();
  bindEvents();
  await loadInitialData();
}

void bootstrap();
